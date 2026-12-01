# Thử thách vận dụng

`/challenges` là roadmap theo chặng: các mốc tròn nối bằng đường cong mảnh, chạy ngang rồi xuống hàng kế tiếp. Cỡ màn hình quyết định 2–6 mốc mỗi hàng; SVG bám theo vị trí thật của các mốc khi đổi kích thước. Mặc định mở chặng đang học; các chặng khác hiện thành mốc gọn có tiến độ và bấm để mở. Có chọn chặng trực tiếp, về bài đang học và mở/thu toàn bộ; mục tiêu mỗi chặng mở khi cần. Cả trang cuộn tự nhiên; phần giới thiệu không ghim và bản đồ không có chiều cao cố định hay vùng cuộn riêng. Nội dung chặng dựa trên `PHASES`, giữ thứ tự Fresher → Junior → Middle → Senior. Có hai loại hoạt động và cách kiểm chứng khác nhau.

## Thử thách theo bài học

Mỗi bài đã xuất bản có một route `/challenges/lab-<lesson-id>`. Danh mục lấy trực tiếp từ `LESSONS`, không tạo bản sao của mô phỏng:

- `NativeChallenge.tsx` dùng `Lesson.build`, `Lesson.View`, code, log và diễn giải từng frame của bài gốc.
- Đề lấy từ câu tình huống riêng của bài, ưu tiên debug, review code, trade-off hoặc predict; giữ nguyên dữ kiện và code trong đề.
- Người học nhận đề, tái hiện, lưu cấu hình hiện trạng, thay tham số và đối chiếu hai cấu hình. Các mô phỏng có thể sinh số bước khác nhau; màn hình so sánh dùng cùng chỉ số bước, chặn ở bước cuối của từng cấu hình. Đây không phải khẳng định hai frame có cùng thời gian vật lý.
- Tối đa bốn câu kiểm chứng riêng của bài được chọn theo thứ tự ngân hàng, ưu tiên các câu có đáp án khách quan. Câu mở được ghi rõ là tự đối chiếu theo rubric.
- Hoàn tất cần câu kiểm chứng đạt, giả thuyết và kết luận về bằng chứng / giới hạn. Việc này xác nhận hoàn thành hoạt động học, không chứng nhận mọi cấu hình người học chọn đều tối ưu hoặc đúng trong production.
- Server đối chiếu các ID kiểm chứng với kết quả luyện tập đã lưu, kiểm tra tham số theo `InputDef`, rồi lưu snapshot trước/sau và lời giải thích. Kết quả luyện tập sử dụng cơ chế chấm hiện có của ứng dụng.

`src/challenges/lesson-catalog.json` là manifest server, sinh từ nguồn bài học và ngân hàng câu hỏi. Sau khi thêm/sửa bài hoặc câu hỏi:

```powershell
npm run challenges:catalog
npm run check:challenges
```

Không sửa manifest bằng tay. Bài nháp không xuất hiện. Bài xuất bản phải có câu kiểm chứng gắn `lesson` đúng ID, có `level` và có vị trí trong roadmap. Kiểm tra độ phủ chạy cả cấu hình mặc định và một cấu hình thay thế cho từng tham số.

## Ca tối ưu tổng hợp

24 ca tại `/challenges/<case-id>` nằm trong chặng có kiến thức liên quan. Mỗi ca gồm:

1. Bản nhận bàn giao: bối cảnh sản phẩm, triệu chứng, dữ kiện, luồng code ban đầu, invariant nghiệp vụ.
2. Tái hiện bằng mô phỏng sự kiện rời rạc. Người học chọn thành phần đáng nghi và ghi bằng chứng trước khi xem cách sửa.
3. So sánh các cách xử lý, lợi ích, chi phí và trade-off trên cùng luồng request.
4. Tự cấu hình, dự đoán, chạy thử và đối chiếu kết quả. Chỉ ghi hoàn tất sau khi đạt các ràng buộc kỹ thuật và viết giải thích.

Nội dung nhận bàn giao nằm ở `briefs.ts`; tài nguyên, chi phí và các can thiệp ở `scenarios.mjs`. Bốn ca đầu giữ schema cấu hình riêng để không làm mất các thí nghiệm đã lưu.

`playback.mjs` mô hình hóa request đi qua các công đoạn FIFO với số vị trí hữu hạn, thời gian xử lý và timeout 2 giây. Request mới dừng sau 8 giây; mô phỏng chạy tiếp để giải phóng phần còn lại. Frame mỗi 250 ms chứa số đã gửi, hoàn tất, lỗi, đang chạy, hàng chờ và số tác vụ qua các cạnh. p95 tính từ request hoàn tất; luôn xem cùng tỷ lệ lỗi để tránh hiểu sai p95 khi nhiều request bị timeout.

Cache, Bloom filter và fallback dùng tỷ lệ hit/miss cố định để tái lập workload; không mô phỏng đầy đủ TTL, cache coherence hoặc tính nhất quán. Quota email dùng đợt burst giống nhau ở cả hai phía. Các giả định công khai trong từng ca. Chi phí là điểm so sánh trong bài, không phải giá cloud. Các invariant nghiệp vụ được nêu để phân tích; mô hình hiệu năng không tự chứng minh tính đúng của transaction hoặc độ mới dữ liệu.

## Dữ liệu và kiểm tra

Migration tạo `challenge_attempts` và `lesson_challenges`, có khóa ngoại xóa theo tài khoản. Snapshot native không lưu toàn bộ frame, nên có thể tái tạo từ bài gốc. Thí nghiệm tổng hợp lưu số liệu tại thời điểm chạy. Xuất dữ liệu tài khoản có cả hai loại.

Roadmap đánh dấu hoạt động đã giải và hiển thị ngày ôn sau 7 ngày; đây là lịch gợi ý trong ứng dụng, không tự gửi email hay thông báo bên ngoài.

```powershell
npm run typecheck
npm run check:practice
npm run check:challenges
npm run test:challenges
npm run test:server
npm run test:challenges:ui
npm run build
```

Browser test dùng Edge headless, API và SQLite tạm; không dùng tài khoản hay database thật. Kiểm tra roadmap ngang, khung toàn màn hình, luồng nhận ca → chẩn đoán → sửa → kiểm chứng, khôi phục snapshot, câu hỏi nhiều dạng và các kích thước màn hình. Ảnh QA được ghi trong thư mục tạm do script in ra.
