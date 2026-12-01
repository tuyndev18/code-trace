# Phòng phân tích BE

Mở `/analysis`, hoặc chọn **Luyện tập → Phòng phân tích BE**. Có thể tìm bằng `Ctrl K` với từ khóa `bieu do`, `sequence`, `use case` hoặc `state machine`.

Phòng luyện dùng các hồ sơ giả lập thực tế để rèn cách chuyển yêu cầu, log và quy tắc nghiệp vụ thành mô hình. Ngân hàng có **160 tình huống, 640 bài biểu đồ**, chia đều **80 Middle và 80 Senior**. Mỗi tình huống có bốn bài: biểu đồ tuần tự, use-case, state machine và activity. Dữ kiện được biên soạn phục vụ luyện tập, không phải chính sách áp dụng cho một tổ chức thực.

Nội dung gồm **16 họ quy trình nền và 144 tình huống chính sách bổ sung**, mỗi họ có chín tình huống mới. Các họ bao phủ payment, đặt ghế, phê duyệt theo tenant, import, phiên đăng nhập, ledger ví, webhook, thuê bao, upload/quét tệp, giao hàng, thông báo, support ticket, lịch hẹn, kiểm duyệt nội dung, review danh tính và tồn kho. Các tình huống bổ sung dùng lại nền quy trình, nhưng có sự cố, chứng cứ, guard, hiệu ứng và câu hỏi review riêng; chúng không phải 144 kiến trúc hoàn toàn độc lập hoặc các bộ số thay thế.

Trong từng tình huống bổ sung, sequence có bước xác minh trước hiệu ứng; use-case có mục tiêu và include/extend tương ứng; state machine có trạng thái trung gian; activity có quyết định với cả đường cho phép và từ chối. Các đường nền còn giữ ở điểm mở nhánh được ghi rõ điều kiện bổ sung không xảy ra, để tránh tạo lối bỏ qua kiểm tra chính sách bắt buộc.

Danh sách hiển thị **12 thẻ mỗi trang**, có nhóm nghiệp vụ, tìm kiếm không phân biệt dấu, cấp độ và lựa chọn dạng biểu đồ. Dùng Trang trước / Trang sau để duyệt toàn ngân hàng; thẻ đang làm gần nhất có đường dẫn tiếp tục riêng.

## Cách luyện

Chọn **Hướng dẫn cách phân tích** ở danh sách hoặc **Định hướng** trong bàn dựng để mở hướng dẫn tương tác năm bước:

1. **Câu hỏi**: chọn góc nhìn đúng của dạng biểu đồ, sau đó đối chiếu bối cảnh và bằng chứng.
2. **Thành phần**: chọn actor, bên tham gia, trạng thái hoặc công việc từ hồ sơ và đưa lên bàn vẽ.
3. **Luồng chính**: dựng một đường đi trước; phần nhớ nhanh giải thích ký pháp và có thể mở gợi ý liên kết đầu tiên.
4. **Ngoại lệ**: đối chiếu nhánh lỗi/ràng buộc và viết một ca kiểm thử Given / When / Then vào ghi chú đã lưu.
5. **Tự review**: đánh dấu các câu hỏi đã có lập luận, rồi kiểm tra sơ đồ để nhận góp ý cụ thể. Các dấu tự review không cộng điểm biểu đồ.

Có thể chuyển trực tiếp giữa các bước; hướng dẫn không khóa thao tác hoặc yêu cầu hoàn thành một quiz trước khi vẽ.

Thanh công cụ luôn có **Xem trước**, **Xem đáp án** và **So sánh đáp án**, kể cả trước khi nộp hoặc khi chưa nối liên kết. Xem trước mở bản chỉ đọc với ba chế độ Bài làm / Đáp án / So sánh; Escape đóng cửa sổ và trả focus về nút đã mở. So sánh trên bàn dựng đặt bài làm cạnh mô hình tham khảo và giữ nguyên bản nháp.

1. Đọc bối cảnh, bằng chứng và các ràng buộc. Ghi lại giả định cùng câu hỏi cần hỏi Product/đối tác trước khi dựng mô hình.
2. Kéo thành phần từ hồ sơ vào bàn dựng, di chuyển để bố trí mô hình và nối các đầu mút. Chọn hành động, loại quan hệ và nhánh cho liên kết; có thể dùng các điều khiển bàn phím thay cho kéo thả. Với sequence, sắp thứ tự thông điệp để thể hiện ranh giới transaction và thứ tự side effect. Các nhánh mô tả kịch bản/điều kiện cần phân tích.
3. Kiểm tra biểu đồ và xem các phần còn thiếu hoặc đang sai ngay trên mô hình. Phản hồi chỉ rõ liên kết cần sửa, thuộc tính đang chọn và thuộc tính theo hồ sơ. Nếu muốn tự giải trước, mở gợi ý theo từng bước: mức đầu đặt câu hỏi về trách nhiệm, điều kiện hoặc thứ tự; mức tiếp theo nêu đầu mút, loại quan hệ, nhánh hoặc mốc cần sắp lại.
4. Đối chiếu trực tiếp với mô hình tham khảo, đọc diễn giải và tự review các câu hỏi mở. Việc đã mở tham khảo được ghi trong bản nháp và lịch sử kiểm tra.
5. Ghi quyết định thiết kế, đánh đổi và ca kiểm thử có thể chứng minh các invariant. Xuất SVG để trao đổi trực quan, PlantUML để tiếp tục chỉnh ở công cụ UML hoặc báo cáo Markdown để review lập luận.

Đây là trình dựng có hướng dẫn: thành phần và hành động lấy từ hồ sơ, liên kết do người học lắp ghép. Nó không phải canvas UML tổng quát hoặc trình phân tích mã PlantUML. Các phương án tham khảo là một cách giải theo giả định của hồ sơ; câu hỏi mở giúp người học mở rộng tới yêu cầu chưa được mô hình hóa.

## Ý nghĩa kết quả

Điểm số đến từ các quy tắc cụ thể đã biên soạn cho từng bài: có đúng tương tác, chiều liên kết, loại quan hệ, nhánh và thứ tự bắt buộc hay không; có vẽ chuyển trạng thái hoặc chọn hành động mâu thuẫn với ràng buộc hay không. Liên kết tham gia actor–use-case không phân biệt chiều; include/extend có chiều. Bộ kiểm tra còn phát hiện thành phần/liên kết không hợp lệ, liên kết trùng, thành phần bị cô lập, actor nối sai trong use-case và luồng ra khỏi điểm kết thúc.

Một hành động đã có nhưng sai đầu mút, loại quan hệ hoặc nhánh được báo là **cần sửa**, kèm ID đúng của liên kết để đánh dấu trên canvas. Hành động chưa xuất hiện được báo là **còn thiếu**, kèm liên kết gợi ý để đối chiếu. Thứ tự chỉ xét trong cùng nhánh của sequence; không dùng thứ tự mảng để chấm state machine/activity. Khi cùng một lỗi đã có phản hồi cụ thể, giao diện không lặp nó thành một lỗi cấu trúc chung.

Điểm 100 nghĩa là mô hình đáp ứng các quy tắc có sẵn và không có lỗi cấu trúc được phát hiện. Nó không chứng minh thiết kế đúng trong mọi trường hợp hoặc implementation đã an toàn. Ghi chú tự do và chất lượng lập luận không được AI chấm; người học hoặc reviewer tự đối chiếu các câu hỏi review. Những dấu tự review không cộng điểm vào kiểm tra biểu đồ.

## Lưu và xuất

Bản nháp, vị trí thành phần trên bàn dựng, ghi chú, trạng thái tự review và tối đa 12 lần kiểm tra gần nhất lưu bằng `localStorage`, riêng theo khách/tài khoản, hồ sơ và dạng biểu đồ. Không đồng bộ lên server; chuyển máy hoặc xóa dữ liệu trình duyệt sẽ không mang theo bản nháp. Khi trình duyệt chặn lưu, giao diện thông báo để người học xuất kết quả trước khi rời trang. Bản nháp cũ chưa có tọa độ vẫn tải được; dữ liệu tọa độ lạ hoặc không hợp lệ bị từ chối.

SVG và PlantUML phản ánh mô hình đang dựng. Báo cáo Markdown kèm mô hình, kết quả từng quy tắc, ghi chú, dấu đã xem tham khảo và danh sách tự review. Việc xuất không gửi dữ liệu tới dịch vụ UML bên ngoài.

Mỗi biểu đồ có nội dung dạng danh sách để đọc bằng công nghệ hỗ trợ. Có thể thêm, xóa và đổi thứ tự liên kết bằng bàn phím qua các điều khiển có nhãn; không bắt buộc kéo thả. Vùng xem biểu đồ cuộn riêng trên màn hình nhỏ.

## Cấu trúc và kiểm chứng

- `src/analysis/types.ts`: kiểu hồ sơ, biểu đồ và quy tắc.
- `src/analysis/catalog.ts`: dữ kiện, mô hình tham khảo, rubric và câu hỏi review.
- `src/analysis/catalog-expanded.ts`, `catalog-operations.ts`: các họ quy trình bổ sung.
- `src/analysis/builder.ts`: tạo mô hình nền và quy tắc loại các hành động mâu thuẫn với hồ sơ.
- `src/analysis/variants-*.ts`: 144 tình huống chính sách có dữ kiện và nhánh phân tích riêng.
- `src/analysis/variant-factory.ts`: ghép nhánh trọng tâm vào họ quy trình, bổ sung guard và tiêu chí theo tình huống.
- `src/analysis/AnalysisCatalog.tsx`, `AnalysisGuide.tsx`: phân trang/lọc ngân hàng và hướng dẫn tương tác năm bước.
- `src/analysis/model.ts`: kiểm tra cấu trúc, tính điểm, xác thực bản nháp và xuất báo cáo.
- `src/analysis/feedback.ts`: phân biệt phần thiếu/phần sai, xác định phần tử cần đánh dấu và gợi ý theo mức.
- `src/analysis/DiagramCanvas.tsx`: hiển thị SVG và nội dung hỗ trợ đọc biểu đồ.
- `src/analysis/export.ts`: xuất mã PlantUML tương ứng từng dạng biểu đồ.
- `src/pages/Analysis.tsx`: danh sách hồ sơ và không gian luyện.

Chạy `npm run test:analysis` để kiểm tra đúng 160 tình huống / 640 bài / 16 họ, chín tình huống bổ sung mỗi họ, phân bổ Middle/Senior, tính duy nhất của ID/tên/dữ kiện trọng tâm và render SVG của toàn bộ 640 mô hình tham khảo với tọa độ hữu hạn. Bộ kiểm tra vẫn thử đột biến chiều/nhánh/quan hệ/thứ tự, các hành động và chuyển trạng thái bị cấm, guard của nhánh trọng tâm, phản hồi/gợi ý cụ thể, dữ liệu lưu/tọa độ không hợp lệ và xuất mô hình. Kiểm thử tải các module bằng Vite SSR, không mở cổng mạng và không cần đăng nhập. Khi lỗi, kết quả chỉ in tối đa mười mẫu để giữ log dễ đọc; tổng số lỗi vẫn được báo đầy đủ.

Chạy `npm run test:analysis:ui` để thử bốn dạng trình dựng, 80 mô hình đại diện (64 mô hình nền và một mô hình mở rộng cho mỗi họ), năm bước định hướng, phân trang/bộ lọc, lưu/khôi phục, xuất tệp và giao diện điện thoại trên Edge headless. Toàn bộ 640 mô hình được kiểm tra bằng bộ SSR ở trên. Bản `npm run test:analysis:ui -- --quick` giới hạn vòng kiểm mô hình vào họ đầu tiên. Script tự mở Vite ở cổng 5198, giả lập trạng thái chưa đăng nhập và đóng trình duyệt/server sau khi chạy. Cờ `--analysis-only` chỉ dùng khi cần tách catalog curriculum ngoài phạm vi analysis đang được viết dở; kết quả có cờ này không đại diện cho kiểm tra toàn ứng dụng.

## Tài liệu đối chiếu

Tham khảo các ví dụ tương tác [kéo thả](https://reactflow.dev/examples/interaction/drag-and-drop) và [thiết bị cảm ứng](https://reactflow.dev/examples/interaction/touch-device) của React Flow. Bàn dựng hiện dùng SVG và Pointer Events trong ứng dụng; các liên kết này là tài liệu tham khảo tương tác, không phải dependency của sản phẩm.

Ký pháp và ví dụ nguồn: [Mermaid sequence](https://mermaid.js.org/syntax/sequenceDiagram.html), [Mermaid state](https://mermaid.js.org/syntax/stateDiagram), [PlantUML use case](https://plantuml.com/use-case-diagram) và [PlantUML activity](https://plantuml.com/activity-diagram-beta). Mã PlantUML xuất ra dùng dạng biểu đồ gốc tương ứng; biểu đồ activity hiện dùng cú pháp activity legacy để giữ các cạnh, vòng lặp và nhánh đã dựng.
