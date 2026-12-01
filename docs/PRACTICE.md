# Phòng luyện Backend

Vào `/practice` từ mục **Luyện tập** trên thanh điều hướng. Có thể luyện ngay mà chưa học xong chương và chưa đăng nhập. `/review` dùng cùng module với chế độ đến hạn; các link cũ có `?phase=` vẫn mở đúng bộ lọc chặng.

## Nội dung

Bản mở rộng thêm **7.192 mục** vào ngân hàng cũ:

- **6.912 bài có tham số**: 36 mô hình × 64 bộ dữ kiện × 3 mục tiêu (tính toán, quyết định, kiểm chứng). Đây là biến thể của mô hình có đáp án tính được, không phải 6.912 ca độc lập được biên soạn thủ công.
- **280 mục theo ca**: 40 ca biên soạn × 7 góc luyện (chẩn đoán, hành động, nhận định, ghép bằng chứng, điền bản vá, chuỗi quyết định, bảo vệ lựa chọn).

Các số liệu và log là dữ kiện giả lập để tái hiện cơ chế có thể gặp khi vận hành; không phải sự cố của khách hàng thật. Các giả định và đơn vị nằm ngay trong đề. Những mô hình đơn giản hóa không dùng để cam kết capacity hay chi phí của môi trường production.

36 mô hình gồm worker, pool DB, backlog, retry nhiều tầng, deadline, replica catch-up, cache, RAM, retention, băng thông, CPU, concurrency, hot shard, partition, quorum, backup, migration, phân trang, N+1, JOIN fanout, Bloom filter, hash table, Unicode, số có dấu, subnet, MTU, cửa sổ TCP, SLO, burn rate, rollout, chi phí origin, fanout feed và token bucket.

40 ca bao phủ checkout/idempotency, oversell, deadlock, ACK gap, outbox, stale cache, stampede, quyền đối tượng, tenant cache, SQL injection, reset token, CORS, leak pool, event loop, probe, schema rollout, webhook, event version, đối soát, fencing, DNS negative cache, container loopback, proxy trust, TCP framing, UTF-8, timezone, isolation, pagination drift, late events, poison message, shutdown, logging, integration test, canary, failover, pruning, cancellation, artifact promotion và streaming backpressure/file descriptor.

## 13 dạng câu

Giữ 8 dạng cũ: dự đoán, tìm lỗi, chọn phương án, chọn nhiều, thứ tự, ước lượng, review code, phỏng vấn mở.

Thêm 5 dạng với cách trả lời riêng:

| Dạng | Cách chấm |
|---|---|
| Đúng/sai từng nhận định | Chấm từng ý, không báo trước số ý đúng |
| Ghép cặp | Ghép từng bằng chứng với diễn giải; xáo thứ tự đích |
| Điền bản vá | Chọn từng chỗ trống trong SQL/code/config; không thực thi code người học |
| Tính ngân sách | Nhiều trường số; hỗ trợ số âm, 0, thập phân và scientific notation; công bố sai số từng trường |
| Xử lý sự cố | Chọn chẩn đoán, sửa, kiểm chứng rồi nộp cả ba trước khi xem giải thích |

Câu mở là **tự đối chiếu rubric**, không tuyên bố được AI chấm tự động. Các dạng mới chấm đúng hoàn toàn khi mọi mục đúng; đúng ít nhất một nửa được mức một phần. Câu chọn nhiều giữ cơ chế trừ chọn nhầm hiện có.

## Tổ chức phiên

- Chế độ tổng hợp, ca thực tế, điểm yếu, đến hạn, phỏng vấn.
- Lọc chủ đề, cấp độ, dạng, chặng, bài tham khảo, nguồn, trạng thái và tìm nội dung.
- Phiên 10/20/40 câu; số câu thực tế bằng số có sẵn nếu ít hơn.
- Trộn cân bằng các dạng, tránh cùng họ tình huống khi còn họ khác. Với bộ lọc chỉ còn một họ, cho phép nhiều biến thể sau một lượt.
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
- `src/pages/Practice.tsx`: module độc lập.
- `scripts/check-practice.mjs`: kiểm tra toàn ngân hàng, bao gồm 5 schema mới.
- `scripts/test-practice.mjs`: công thức với ví dụ độc lập, các biên, quyết định thay đổi theo dữ kiện, ID/nội dung trùng, chấm điểm, decimal, sampling và snapshot lỗi.
- `scripts/test-practice-ui.mjs`: trình duyệt Edge, DB tạm, cả guest và tài khoản; kiểm tra tương tác, resume và layout.

Chạy `npm run check:practice`, `npm run test:practice`, `npm run test:practice:ui`, `npm run build`.

Khi một task khác đang viết dở các bài trong `lessons/applied`, có thể chạy `node scripts/test-practice-ui.mjs --isolated` để kiểm tra phòng luyện với fixture bỏ phần catalog đó. Chế độ này không sửa dữ liệu dự án và không thay thế kiểm tra tích hợp hoặc build đầy đủ.

## Tài liệu đối chiếu cơ chế

- [Google SRE: Alerting on SLOs](https://sre.google/workbook/alerting-on-slos/): error budget và burn rate.
- [AWS Builders’ Library: Timeouts, retries, backoff and jitter](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/): deadline, retry và side effect bất định.
- [PostgreSQL 18: Transaction Isolation](https://www.postgresql.org/docs/18/transaction-iso.html): snapshot theo statement/transaction và giới hạn isolation.
- [Apache Kafka: Delivery semantics](https://kafka.apache.org/22/design/design/): phát lại và phạm vi phối hợp với hệ bên ngoài.
