# Phòng điều tra sự cố

`/incidents` dành cho người học đăng nhập. Có tám ca từ cơ bản đến nâng cao. Mỗi ca bắt đầu bằng bối cảnh, triệu chứng và invariant; người học tự mở công cụ, viện dẫn bằng chứng, chẩn đoán, thử cách sửa rồi viết báo cáo.

- Log, trace, code/EXPLAIN và cấu hình là bộ dữ kiện được biên soạn cho ca mô phỏng, không phải dữ liệu lấy từ hệ thống production của người học.
- Metrics và replay dùng mô hình hàng đợi hiện có trong `src/challenges`. Áp lực công đoạn là offered work/capacity, không phải số đo CPU. Thời gian điều tra là chi phí thao tác mô phỏng; người dùng không phải chờ các phút này trôi qua.
- Bằng chứng chưa mở, đáp án chẩn đoán, điều kiện nghiệp vụ đúng và lời giải nằm trong `server/incident-cases.mjs`. Client chỉ nhận dữ kiện đã mở. Các phương án sửa mở sau chẩn đoán phù hợp và ít nhất hai bằng chứng trọng tâm.
- Chấm thí nghiệm dựa trên metrics do server tính và lựa chọn bảo vệ nghiệp vụ. Mô hình không chứng minh mọi invariant của một implementation thực tế. Phần suy luận và báo cáo được lưu để tự đối chiếu, không được chấm chất lượng chỉ qua số ký tự.
- Lưu theo tài khoản trong `incident_runs`: công cụ đã mở, ghi chú, các chẩn đoán, snapshot mô phỏng trước/sau và báo cáo. Mỗi thao tác có ID để retry không bị ghi hai lần; revision ngăn tab cũ ghi đè dữ liệu mới. Báo cáo hoàn tất không được sửa; mở lượt mới để điều tra lại.
- Trang danh sách ưu tiên ca đang làm dở, sau đó các ca chưa hoàn tất liên quan câu luyện tập chưa đạt. Khi chưa có dữ liệu, đề xuất ca cơ bản theo thứ tự biên soạn; không giả định người mới yếu kỹ năng nào.
- API `/api/me/incidents` cần đăng nhập, ghi cần header CSRF hiện có. Dữ liệu được xuất cùng hồ sơ và xóa theo tài khoản bằng foreign key cascade. Không dùng localStorage chung để giữ ghi chú riêng.

Kiểm chứng: `npm run test:incidents` kiểm thử tám luồng API, giữ kín dữ kiện, cách ly tài khoản, idempotency, revision và cascade. `npm run test:incidents:ui` dùng Edge, API/DB tạm để kiểm tra luồng thực, lưu/khôi phục, lỗi mạng và desktop/mobile/dark.
