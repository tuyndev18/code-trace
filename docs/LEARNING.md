# Không gian học tập cá nhân

`/learn` yêu cầu đăng nhập và gồm ba tab: bản đồ kỹ năng, hành trình thực chiến, nhịp học của tôi. Có thể mở trực tiếp bằng `?tab=skills`, `?tab=stories`, `?tab=week`.

## Bằng chứng kỹ năng

Tám nhóm năng lực tổng hợp bài đã hoàn thành, kết quả câu luyện gần nhất, lịch ôn và hoạt động vận dụng đã được kiểm chứng. Không suy ra người học yếu khi chưa có kết quả.

- Chưa đủ dữ liệu: chưa có bằng chứng trong nhóm.
- Đang học: có hoạt động nhưng chưa đủ bằng chứng vững.
- Cần củng cố: có câu gần nhất sai hoặc đúng một phần.
- Có bằng chứng vững: hoàn thành các lab liên quan, có câu luyện đúng sau giãn lịch ôn và không có câu sai/đến hạn trong nhóm. Nhóm nền tảng dùng thử thách vận dụng theo bài khi không có lab tương ứng.

Trạng thái là tín hiệu học tập theo phạm vi dữ liệu đang có. Số bài đã xem không tự biến thành chứng nhận khả năng vận hành hệ thống.

## Hành trình theo câu chuyện

Ba hành trình nối các lab thành các chương: dữ liệu đơn hàng an toàn, ca trực đầu tiên, bảo vệ thiết kế. Người học lưu hành trình đang chọn vào tài khoản. Điều kiện mở chương và điều kiện nền tảng được tính ở server từ phiên lab có `completed_at`; gửi trạng thái hoàn thành từ client không mở được chương.

Mỗi lab vẫn có thể thực hành riêng tại `/workshop`. Sau khi hoàn tất lab, quay lại hành trình để xem chương kế tiếp.

## Tổng kết tuần và quay lại học

Tuần bắt đầu thứ Hai theo múi giờ được chọn trong hồ sơ. Báo cáo đối chiếu số bài hoàn thành, ngày hoạt động, lượt ôn ghi nhận và lab kiểm chứng giữa tuần hiện tại và tuần trước. Tuần hiện tại chưa đủ bảy ngày nên được ghi rõ. Lượt ôn từ dữ liệu cũ là hoạt động gộp theo chặng/ngày, không phải lịch sử mọi lần trả lời; không suy ra độ chính xác từng tuần.

Sau ít nhất bảy ngày không có hoạt động, giao diện gợi ý bắt nhịp bằng ba câu và một phần xem lại, khoảng sáu phút. Link `?quick=3` trong phòng luyện cung cấp nút bắt đầu phiên tối đa ba câu, ưu tiên câu cần củng cố và đến hạn. Phiên đang dở được giữ cho tới khi người học chọn tiếp tục hoặc bỏ phiên.

## Trợ giảng

`ContextTutor` đọc trực tiếp frame do `lesson.build(inputs)` tạo ra để hiển thị nội dung chính xác của bước đang xem. Bốn chế độ hỗ trợ lấy hướng dẫn biên soạn, tham số hợp lệ và câu hỏi phù hợp từ kết quả tài khoản. Đây là trợ giảng theo quy tắc; không có kết nối mô hình hội thoại bên ngoài.

## Lưu dữ liệu và kiểm tra

API nằm dưới `/api/me/learning`, dùng xác thực và header chống CSRF hiện có. Sở thích lưu ở `learning_preferences`, lựa chọn hành trình ở `learning_story_selections`; dữ liệu được xuất cùng tài khoản và xoá theo khóa ngoại. Giao diện bỏ kết quả yêu cầu cũ khi đổi tài khoản hoặc đổi ngữ cảnh bài học.

Chạy `npm run test:learning` cho API và `npm run test:workspace:ui` sau `npm run build` cho giao diện. Các bài kiểm tra dùng database tạm và phiên đăng nhập thử, không sử dụng tài khoản hay dữ liệu học thật.
