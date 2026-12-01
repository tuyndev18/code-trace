# Xưởng Backend cá nhân

Xưởng thực hành tại `/workshop` có 10 lab lưu theo tài khoản. Mỗi lab cung cấp yêu cầu, form cấu hình/SQL, kiểm chứng phía server và bằng chứng của từng lần thử. Phương án ban đầu có chủ đích chưa đạt; người học sửa, chạy lại và hoàn tất sau khi mọi kiểm chứng đạt. Không dùng nội dung tự viết dài/ngắn để chấm năng lực.

## Mười lab

| Lab | Người học thực hiện | Bằng chứng lưu lại |
|---|---|---|
| `sql` | Viết SELECT, tạo chỉ mục; chọn 30.000/100.000/200.000 đơn | Kết quả thật, EXPLAIN QUERY PLAN, thời gian query và SQL đã chạy |
| `partner` | Chọn kiểm tra HMAC, khóa chống lặp, transaction và xử lý sự kiện trễ | HTTP Request/Response fixture, số dư và ledger SQLite |
| `benchmark` | Đổi quét danh sách sang Map, kiểm tra cache khi giá thay đổi | 5 vòng đo, checksum, số phần tử duyệt, trung vị thời gian |
| `observability` | Bật log/metrics/trace, chọn nhãn route rồi chẩn đoán | 40 request, query_count, span duration, request lỗi và cardinality |
| `faults` | Chạy chuyển tiền với crash sau debit/commit và giao lặp | Ma trận lỗi, số dư, ledger và sự kiện/outbox |
| `migration` | Expand schema, backfill theo lô, phối hợp writer và thử rollback | Timeline migration, 1.225 đơn được đối chiếu và probe writer cũ |
| `recovery` | Restore snapshot, replay journal đến điểm mong muốn, đối soát | Backup/restore SQLite thực, journal hiện diện, số dư, integrity_check |
| `response` | Thu thập bằng chứng, giảm tác động rồi xác minh | Nguồn đã xem, cấu hình trước/sau, cùng 120 request và số lần retry |
| `security` | Chọn xác thực, scope tenant và vai trò; chạy request vượt quyền | Ma trận HTTP và dữ liệu đích trước/sau từng lần thử |
| `design` | Nộp cấu hình qua 3 vòng thay đổi tải/vùng/RPO | Ước lượng định lượng, critique theo ràng buộc và lập luận tự viết |

## Cách thực thi và giới hạn

Mỗi lần chạy khởi động một **tiến trình Node con**, giao tiếp IPC và không gọi shell. Tiến trình con không nhận đường dẫn database tài khoản, OAuth secret hay các biến môi trường ứng dụng. Chỉ nhận dữ liệu form đã kiểm tra, context riêng của phiên và đường dẫn thư mục tạm do server tạo khi cần restore.

- Tối đa **2 tiến trình fixture đồng thời**, mỗi tiến trình có ngân sách **2,5 giây**. Hết hạn, server dùng OS kill rồi chờ process thoát; điều này vẫn dừng được truy vấn SQLite đang chạy trong native code. V8 heap tối đa 96 MB; đây không phải giới hạn toàn bộ bộ nhớ native. Vì vậy SQL còn bị giới hạn hàm và cú pháp riêng.
- SQL chỉ có một `SELECT`/`WITH`, tối đa 12.000 ký tự; không có câu nối bằng `;`, nối chuỗi `||`, đọc/ghi tệp, ATTACH, PRAGMA, extension, blob generator hay hàm tạo chuỗi lớn. Tối đa ba `CREATE INDEX` được kiểm tra cấu trúc riêng trên cột của bảng `orders`. Khi Node hỗ trợ `setAuthorizer`, authorizer chỉ cho phép đọc/SELECT/recursive và danh sách hàm cơ bản; runtime cũ dùng bộ kiểm tra tên hàm chặt hơn nên một số CTE/cấu trúc nâng cao sẽ bị từ chối. Dữ liệu fixture nằm trong SQLite `:memory:`. Kết quả tối đa 1.000 dòng, hiển thị tối đa 40 dòng.
- Query planner và thời gian là kết quả SQLite thật. Seed và tạo chỉ mục không nằm trong thời gian query. Tiêu chí chấm dùng tính đúng và kế hoạch, không áp tốc độ giả định của production.
- Benchmark chạy JavaScript thật trên 12.000 sản phẩm, cùng request, có cập nhật giá, warm-up và đảo thứ tự đo qua 5 vòng. Không chấm bằng tỷ lệ thời gian vì wall-clock nhỏ có thể nhiễu.
- Partner/security dùng đối tượng HTTP `Request`/`Response` và SQLite thực trong tiến trình fixture. Không có request ra Internet hay kết nối đối tác thật.
- Observability tạo tín hiệu từ request và truy vấn thực thi cục bộ. Nhánh nhiều query và lỗi 503 được tiêm có chủ đích; duration không đại diện latency của một hệ thống mạng thật.
- Fault injection dùng exception tại ranh giới thực thi giao dịch và danh sách message gửi lại. Nó kiểm chứng bất biến SQLite của fixture; không chạy cluster hoặc phá tiến trình production.
- Migration dùng writer xen kẽ xác định trước để người học quan sát watermark/backfill. Không đo locking hay mức cô lập của PostgreSQL/MySQL. Rollback là probe writer phiên bản cũ trong savepoint, không phải quy trình deploy ứng dụng thật.
- Recovery tạo file backup SQLite bằng `VACUUM INTO`, copy snapshot để restore rồi replay **journal nghiệp vụ** trong transaction. Đây không phải WAL PITR của PostgreSQL. Thư mục tạm do process cha quản lý và được xóa sau khi process con thoát, kể cả lần chạy hết thời gian.
- Response dùng cùng 120 request qua mô hình batch có 8 slot database, đếm kết quả từng lần thử. Đây là fixture điều phối tải; không có endpoint production hay công cụ observability bên ngoài.
- Design kiểm tra ràng buộc công khai (500 request/s/instance, tải từng vòng, quorum ba vùng và năng lực sau mất một vùng). Đây là review theo mô hình, không triển khai hạ tầng. Nộp lại vòng cuối với cấu hình sai sẽ hủy trạng thái đạt của vòng đó.

## Lưu và tiếp tục

`workshop_runs` lưu theo `user_id` với khóa ngoại xóa dây chuyền. Phiên có revision, lịch sử, bằng chứng, form đã gửi gần nhất (`inputsByAction`) và báo cáo Markdown. Reload/máy khác mở lại được phiên đã gửi; form chưa gửi do giao diện tự giữ riêng. Mỗi phiên tối đa 200 thao tác và giữ 90 evidence gần nhất; báo cáo hoàn tất tổng hợp evidence hiện còn cùng toàn bộ timeline. Tối đa 500 phiên/tài khoản, danh sách trả 200 phiên cập nhật gần nhất; export tài khoản bao gồm toàn bộ phiên.

Mỗi action cần `actionId` để gửi lại an toàn. Cùng id/cùng nội dung không chạy lại; cùng id/khác nội dung trả 409. Revision cũ trả 409. Ghi kết quả bằng compare-and-swap trên revision, nên hai tab không ghi đè nhau dù fixture thực thi ngoài transaction database tài khoản. Một lần fixture chạy nhưng thua race ghi dữ liệu sẽ không được ghi nhận là kết quả mới.

Chỉ server được xác định checks và `completedAt`. Hành động `complete` bị từ chối nếu còn check chưa đạt; sau hoàn tất phiên được khóa. Người học có thể tạo phiên mới để tiếp tục thí nghiệm. Ghi chú/lập luận là tài liệu tự đối chiếu, không được tự chấm bằng độ dài hay từ khóa. Account export trả public Run gồm bằng chứng và nội dung người học; không trả context nội bộ, command hashes hay lời giải riêng.

## API

Tất cả endpoint yêu cầu đăng nhập; mutation giữ middleware CSRF hiện tại (`X-CodeTrace: 1`). Router được mount ở `/api/me/workshop`.

```text
GET  /                        -> { labs: Lab[], runs: RunSummary[] }
POST /runs { labId }           -> Run (201)
GET  /runs/:id                 -> Run
POST /runs/:id/actions         -> Run
     { revision, actionId, action, input: {} }
```

`Lab.actions[].fields` mô tả đầy đủ form (`text`, `textarea`, `number`, `select`, `checkbox`). `execution` là nhãn ngắn `sqlite`/`measured`/`fixture`/`review`; `executionNote` mô tả thực thi và giới hạn. Run trả `checks`, `evidence`, `feedback`, `history`, `inputsByAction`, và `artifact` khi hoàn tất. API trả lỗi 400/404/409/429 có thông điệp; lỗi bất ngờ 500 không lộ stack. Tài khoản khác nhận 404 khi đoán id phiên.

## Kiểm tra

```bash
npm run test:workshop
```

Bộ kiểm tra khởi động server với database tài khoản tạm, tạo hai phiên đăng nhập giả, chạy cả 10 lab từ phương án sai đến đúng và kiểm tra lưu/khôi phục báo cáo. Nó còn kiểm tra auth/CSRF, ownership, idempotency/revision, dữ liệu nhạy cảm không vào SQL fixture, query 200.000 dòng, từ chối hàm cấp phát blob/chuỗi, quá số dòng/ký tự, OS kill truy vấn recursive, endpoint health vẫn phản hồi, quota worker/action, export và xóa tài khoản dây chuyền. Không cần credentials hay dịch vụ ngoài.
