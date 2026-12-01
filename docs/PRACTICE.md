# Phòng luyện Backend

Vào `/practice` từ mục **Luyện tập** trên thanh điều hướng. Có thể luyện ngay mà chưa học xong chương và chưa đăng nhập. `/review` dùng cùng module với chế độ đến hạn; các link cũ có `?phase=` vẫn mở đúng bộ lọc chặng.

## Kho chính sau rà soát ngày 01/12/2026

Kho chính có **1.914 bài: 1.723 bài suy luận và 191 bài tính toán (9,98%)**. Bài tính được giới hạn tối đa 10% cả khi chọn kho chính lẫn tạo quiz tổng hợp. Tỷ lệ áp dụng theo mục tiêu bài: mọi biến thể mô hình tính toán đều tính vào nhóm này, kể cả khi được trình bày bằng câu chọn phương án hoặc đúng/sai.

Bổ sung **208 bài biên soạn theo tình huống**, không nhân biến thể số:

- **32 ca độc lập × 5 mục tiêu = 160 bài**: chẩn đoán, chọn phương án xử lý, review code, bảo vệ kết luận và điều tra có bằng chứng. Có log, code lỗi, phương án nhiễu có lý do và phép thử tái hiện/kiểm chứng.
- **24 bài SQL**: từ dữ liệu nhỏ suy ra bảng kết quả, gồm NULL, outer join, fanout, grain tenant, window frame, tiebreaker, anti-join và tombstone. Đáp án ghi tay được đối chiếu bằng SQLite thật trong bộ kiểm thử.
- **24 bài thiết kế kiểm thử**: chọn bộ test phát hiện đủ lỗi trong ngân sách; chấp nhận mọi bộ đáp ứng ràng buộc, không yêu cầu một đáp án vị trí cố định.

Toàn bộ inventory là **8.806 ID**. **6.892 mục bổ trợ** được đưa ra khỏi kho chính nhưng vẫn tra cứu qua `itemById`; không xóa ID/kết quả cũ. Snapshot phiên cũ vẫn nhận diện được các ID này. Link `/practice?question=<id>` mở trực tiếp một câu đã phát hành, kể cả câu bổ trợ.

Các quiz mới dài 10/20/40 câu có tối đa 1/2/4 bài tính. Phiên dưới 10 câu không có bài tính. Nếu bộ lọc chỉ còn tính toán, module không tự tạo quiz vi phạm tỷ lệ: người học có thể mở câu lẻ hoặc chọn thêm dạng suy luận. Sân capacity chọn riêng là chế độ luyện có chủ đích; phiên arcade tổng hợp 6 lượt chỉ dùng flow và patch.

Báo cáo có thể tái tạo bằng `npm run audit:practice`: [practice-quality.json](practice-quality.json). Báo cáo kiểm tra tỷ lệ với 120 phiên mẫu, ID kho bổ trợ, snapshot cũ và điều kiện hoàn thành bài học.

## Nguồn nội dung trước đợt rà soát

Bản mở rộng ban đầu thêm **7.192 mục** vào inventory; hiện phần lớn biến thể tính toán thuộc kho bổ trợ:

- **6.912 bài có tham số**: 36 mô hình × 64 bộ dữ kiện × 3 mục tiêu (tính toán, quyết định, kiểm chứng). Đây là biến thể của mô hình có đáp án tính được, không phải 6.912 ca độc lập được biên soạn thủ công.
- **280 mục theo ca**: 40 ca biên soạn × 7 góc luyện (chẩn đoán, hành động, nhận định, ghép bằng chứng, điền bản vá, chuỗi quyết định, bảo vệ lựa chọn).

Các số liệu và log là dữ kiện giả lập để tái hiện cơ chế có thể gặp khi vận hành; không phải sự cố của khách hàng thật. Các giả định và đơn vị nằm ngay trong đề. Những mô hình đơn giản hóa không dùng để cam kết capacity hay chi phí của môi trường production.

36 mô hình gồm worker, pool DB, backlog, retry nhiều tầng, deadline, replica catch-up, cache, RAM, retention, băng thông, CPU, concurrency, hot shard, partition, quorum, backup, migration, phân trang, N+1, JOIN fanout, Bloom filter, hash table, Unicode, số có dấu, subnet, MTU, cửa sổ TCP, SLO, burn rate, rollout, chi phí origin, fanout feed và token bucket.

40 ca bao phủ checkout/idempotency, oversell, deadlock, ACK gap, outbox, stale cache, stampede, quyền đối tượng, tenant cache, SQL injection, reset token, CORS, leak pool, event loop, probe, schema rollout, webhook, event version, đối soát, fencing, DNS negative cache, container loopback, proxy trust, TCP framing, UTF-8, timezone, isolation, pagination drift, late events, poison message, shutdown, logging, integration test, canary, failover, pruning, cancellation, artifact promotion và streaming backpressure/file descriptor.

## 16 dạng câu

Giữ 8 dạng cũ: dự đoán, tìm lỗi, chọn phương án, chọn nhiều, thứ tự, ước lượng, review code, phỏng vấn mở.

Năm dạng tương tác đã có:

| Dạng | Cách chấm |
|---|---|
| Đúng/sai từng nhận định | Chấm từng ý, không báo trước số ý đúng |
| Ghép cặp | Ghép từng bằng chứng với diễn giải; xáo thứ tự đích |
| Điền bản vá | Chọn từng chỗ trống trong SQL/code/config; không thực thi code người học |
| Tính ngân sách | Nhiều trường số; hỗ trợ số âm, 0, thập phân và scientific notation; công bố sai số từng trường |
| Xử lý sự cố | Chọn chẩn đoán, sửa, kiểm chứng rồi nộp cả ba trước khi xem giải thích |

Ba dạng bổ sung trong đợt rà soát:

| Dạng | Tương tác và cách chấm |
|---|---|
| Đọc kết quả SQL | Tự thêm/bớt hàng, điền ô hoặc chọn tập rỗng; đối chiếu số hàng, thứ tự, giá trị và NULL. Không chạy SQL người học trên máy chủ. |
| Thiết kế kiểm thử | Chọn test trong budget để bao phủ các lớp lỗi; chọn hết vượt budget không được điểm. Có nhiều tập test đúng. |
| Điều tra bằng chứng | Mở phép đo có chi phí rồi chọn giả thuyết. Kết luận đúng nhưng thiếu chuỗi chứng cứ chỉ đạt một phần. Có thể bắt đầu lại điều tra trước khi nộp. |

Câu mở là **tự đối chiếu rubric**, không tuyên bố được AI chấm tự động. Các dạng mới chấm đúng hoàn toàn khi mọi mục đúng; đúng ít nhất một nửa được mức một phần. Câu chọn nhiều giữ cơ chế trừ chọn nhầm hiện có.

## Tổ chức phiên

- Chế độ tổng hợp, ca thực tế, điểm yếu, đến hạn, phỏng vấn.
- Lọc chủ đề, cấp độ, dạng, chặng, bài tham khảo, nguồn, trạng thái và tìm nội dung.
- Phiên 10/20/40 câu; số câu thực tế bằng số có sẵn nếu ít hơn.
- Trộn cân bằng các dạng, tránh cùng họ tình huống khi còn họ khác. Với bộ lọc chỉ còn một họ, cho phép nhiều biến thể sau một lượt.
- Nhóm theo `family` hoặc bài tham khảo cho dữ liệu cũ; không coi mỗi mục tiêu của cùng bài là một họ độc lập. Giữ mức tính toán tối đa 10% trên độ dài phiên thực tế, không chỉ độ dài yêu cầu.
- Ngân hàng phân trang 12 câu; không render hàng nghìn thẻ câu hỏi cùng lúc.
- Tạm dừng/tiếp tục sau refresh trên cùng trình duyệt, kết quả phiên, luyện lại câu sai hoặc đúng một phần, lịch sử 20 phiên.

## Tiến độ và tương thích

Khi chưa đăng nhập, kết quả và lịch ôn lưu trong `codetrace.practice.guest.v1`. Phiên quiz và lịch sử dùng key riêng theo guest hoặc account ID. Lịch sử phiên chỉ ở trình duyệt; kết quả từng câu của tài khoản dùng API `/api/me/practice/:id` hiện có. Không tự nhập điểm guest vào tài khoản và không làm lẫn điểm hai tài khoản. Lỗi ghi bộ nhớ hoặc API được hiển thị.

Các câu cũ giữ nguyên ID. Câu mới có `moduleOnly:true`; có bài tham khảo nhưng không bị nhét vào quiz cuối bài, không tăng điều kiện nắm vững bài và không làm thay đổi câu kiểm chứng của thử thách native. Sửa câu đã phát hành phải giữ ID; không đảo thứ tự các trục tham số vì ID dùng chỉ số trục.

## Tệp và kiểm tra

- `src/practice/models.ts`: mô hình, trục dữ kiện, công thức, giới hạn áp dụng.
- `src/practice/cases.ts`: ca, bằng chứng, phương án nhiễu có giải thích, bản vá và rubric.
- `src/practice/types.ts`, `grade.ts`: schema và cách chấm.
- `src/practice/session.ts`: trộn câu và kiểm tra snapshot phiên.
- `src/practice/curation.ts`: phân loại suy luận/tính toán và chọn kho chính theo tỷ lệ.
- `src/practice/fieldwork.ts`, `query-labs.ts`, `test-labs.ts`: 208 bài suy luận mới.
- `src/engine/FieldLabBody.tsx`: giao diện ba dạng mới, dùng chung lưu kết quả và lịch ôn hiện có.
- `src/pages/Practice.tsx`: module độc lập.
- `scripts/check-practice.mjs`: kiểm tra toàn ngân hàng, bao gồm 5 schema mới.
- `scripts/test-practice.mjs`: công thức với ví dụ độc lập, các biên, quyết định thay đổi theo dữ kiện, ID/nội dung trùng, chấm điểm, decimal, sampling và snapshot lỗi.
- `scripts/test-practice-ui.mjs`: trình duyệt Edge, DB tạm, cả guest và tài khoản; kiểm tra tương tác, resume và layout.

Chạy `npm run check:practice`, `npm run test:practice`, `npm run test:fieldwork`, `npm run audit:practice`, `npm run test:practice:ui`, `npm run test:arcade`, `npm run build`.

Rà soát nội dung cũ giữ nguyên ID: `foundation.process-vs-thread`, `foundation.lost-update-counter`, `foundation.write-vs-fsync`, `foundation.minus-one-and-float`. Sửa cách khẳng định về chi phí process/thread, mô hình read–modify–write/data race, độ bền buffered write và overflow theo ngôn ngữ. Bộ chấm không còn cho điểm đầy đủ với thứ tự/tập đáp án rỗng; trường số đếm rời rạc yêu cầu đáp án chính xác.

Khi một task khác đang viết dở các bài trong `lessons/applied`, có thể chạy `node scripts/test-practice-ui.mjs --isolated` để kiểm tra phòng luyện với fixture bỏ phần catalog đó. Chế độ này không sửa dữ liệu dự án và không thay thế kiểm tra tích hợp hoặc build đầy đủ.

## Tài liệu đối chiếu cơ chế

- [Google SRE: Alerting on SLOs](https://sre.google/workbook/alerting-on-slos/): error budget và burn rate.
- [AWS Builders’ Library: Timeouts, retries, backoff and jitter](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/): deadline, retry và side effect bất định.
- [PostgreSQL 18: Transaction Isolation](https://www.postgresql.org/docs/18/transaction-iso.html): snapshot theo statement/transaction và giới hạn isolation.
- [Apache Kafka: Delivery semantics](https://kafka.apache.org/22/design/design/): phát lại và phạm vi phối hợp với hệ bên ngoài.
- [SQLite SELECT](https://www.sqlite.org/lang_select.html): ngữ nghĩa tập kết quả, NULL, JOIN và aggregate.
- [RFC 9110 HTTP Semantics](https://www.rfc-editor.org/rfc/rfc9110.html): conditional request, If-Match và retry theo ngữ nghĩa HTTP.
- [Node.js: Don’t block the Event Loop](https://nodejs.org/learn/asynchronous-work/dont-block-the-event-loop): event loop, worker pool và tài nguyên dùng chung.
- [C++ draft: data races](https://eel.is/c++draft/intro.races): không suy kết quả data race như một lịch xen kẽ máy đơn giản.
