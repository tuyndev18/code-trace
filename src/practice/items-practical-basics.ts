import type { PracticeItem } from './types';

/** Concrete incident checks for lessons that previously only had self-assessed open answers. */
export const ITEMS_PRACTICAL_BASICS: PracticeItem[] = [
  { id:'net-basics.router-frame-addresses',phase:'net-basics',lesson:'lan-mac-ip',kind:'predict',prompt:'Laptop 192.168.1.10 gửi tới server 10.0.2.20 qua router, không có NAT hay tunnel. Ở Ethernet frame trên LAN của laptop, MAC đích là gì?',options:[
    {text:'MAC của default gateway trên LAN hiện tại',correct:true,why:'Ethernet chỉ chuyển frame trong liên kết hiện tại. Router tháo frame rồi đóng frame mới cho hop tiếp; IP đích vẫn là server nếu không có NAT.'},
    {text:'MAC của server ở mạng 10.0.2.0',why:'ARP của LAN hiện tại không hỏi trực tiếp MAC của server qua router.'},
    {text:'Luôn là broadcast cho tới tận server',why:'ARP có thể broadcast trong LAN, còn gói IP unicast được đóng vào frame tới next hop.'},
  ]},
  {id:'net-basics.router-address-invariants',phase:'net-basics',lesson:'lan-mac-ip',kind:'multi',prompt:'Packet đi qua hai router, không NAT/tunnel. Khi điều tra vì sao chỉ đổi gateway đã làm kết nối hoạt động, nhận định nào đúng?',options:[
    {text:'Frame MAC nguồn/đích thay đổi theo từng liên kết',correct:true,why:'Mỗi router tạo frame mới cho liên kết ra.'},
    {text:'IP nguồn/đích được giữ, còn TTL giảm qua router',correct:true,why:'Trong giả định không NAT, đích IP vẫn là endpoint; TTL/hop limit ngăn vòng lặp vô hạn.'},
    {text:'Gateway phải nằm trong mạng có thể tới trực tiếp theo cấu hình host',correct:true,why:'Host cần tìm được next hop ở liên kết phù hợp; route/gateway sai có thể làm frame không tới router.'},
    {text:'Đổi MAC tự động sửa mọi lỗi định tuyến IP',why:'MAC và route giải quyết hai lớp khác nhau; cần đọc bảng route và neighbor/ARP.'},
  ]},
  {id:'net-transport.blocking-read-starvation',phase:'net-transport',lesson:'io-models',kind:'debug',prompt:'Server một thread gọi blocking read() trên client A chưa gửi dữ liệu. Client B đã có request nhưng không được phục vụ. CPU gần 0%. Nút thắt là gì?',options:[
    {text:'Thread phục vụ bị giữ trong syscall chờ A; cần mô hình đồng thời hoặc I/O readiness phù hợp',correct:true,why:'Đây là chờ I/O, không phải thiếu CPU. Có thể tách worker hoặc dùng non-blocking/event loop với giới hạn tài nguyên.'},
    {text:'CPU không đủ mạnh để parse request của B',why:'CPU gần rảnh và thread đang chờ read; tăng CPU không làm A có dữ liệu.'},
    {text:'Bắt thread lặp read() liên tục mà không chờ readiness',why:'Có thể đổi chờ tiết kiệm tài nguyên thành busy-spin tốn CPU.'},
  ]},
  {id:'net-transport.nonblocking-read-contract',phase:'net-transport',lesson:'io-models',kind:'multi',prompt:'Đổi server sang non-blocking socket. Những điều kiện nào cần xử lý để không mất hoặc trộn dữ liệu request?',options:[
    {text:'read() có thể trả một phần message; cần buffer và framing theo connection',correct:true,why:'Readiness không bảo đảm nhận trọn application message.'},
    {text:'EAGAIN/EWOULDBLOCK cần quay lại cơ chế chờ phù hợp, không coi là toàn bộ request thất bại',correct:true,why:'Đó là trạng thái hiện chưa có thêm dữ liệu với non-blocking socket.'},
    {text:'Phân biệt EOF, lỗi thật và timeout; giải phóng state đúng vòng đời connection',correct:true,why:'Non-blocking không tự quản lý buffer hoặc đóng tài nguyên.'},
    {text:'Một lần readiness luôn tương ứng đúng một HTTP request đầy đủ',why:'TCP là byte stream; readiness và ranh giới HTTP không tương đương.'},
  ]},
  {id:'foundation.int8-temperature-overflow',phase:'foundation',lesson:'twos-complement',kind:'predict',prompt:'Gateway lưu nhiệt độ đã nhân hệ số vào int8 bù hai. Trong mô hình wrap 8 bit, giá trị 127 cộng 1 trở thành bao nhiêu? Vì sao dashboard có thể hiện số âm bất ngờ?',options:[
    {text:'-128: bit pattern 01111111 đổi thành 10000000, vượt miền int8 có dấu',correct:true,why:'Miền int8 là -128..127. Cần kiểm tra miền hoặc dùng kiểu rộng hơn; quy tắc overflow của ngôn ngữ phải được xét riêng.'},
    {text:'128, vì có tám bit nên luôn chứa được tới 255 kể cả có dấu',why:'255 là biên unsigned 8 bit; có dấu dùng một nửa miền cho giá trị âm.'},
    {text:'0, vì bit dấu luôn bị bỏ',why:'Trong mô hình wrap bù hai, 10000000 là -128 chứ không phải 0.'},
  ]},
  {id:'foundation.signed-byte-decoding',phase:'foundation',lesson:'twos-complement',kind:'multi',prompt:'Thiết bị gửi byte 11111111. Backend cần giải mã đúng telemetry có dấu và phát hiện tràn. Chọn nhận định đúng.',options:[
    {text:'Nếu diễn giải unsigned 8 bit thì là 255; signed bù hai 8 bit thì là -1',correct:true,why:'Cùng bit pattern nhưng khác hợp đồng kiểu dữ liệu sẽ cho giá trị khác.'},
    {text:'Đặc tả wire format phải nói rõ độ rộng, signedness và thứ tự byte cho giá trị nhiều byte',correct:true,why:'Không thể suy ra đầy đủ chỉ từ một chuỗi byte.'},
    {text:'Nên kiểm tra trước khi ép xuống kiểu hẹp nếu miền đầu vào rộng hơn',correct:true,why:'Ép kiểu rồi mới kiểm tra có thể đã làm mất thông tin.'},
    {text:'Carry bit luôn đủ để phát hiện overflow có dấu',why:'Carry unsigned và overflow signed là hai điều kiện khác nhau.'},
  ]},
  {id:'data-advanced.deadlock-wallet-order',phase:'data-advanced',lesson:'db-deadlock',kind:'debug',prompt:'T1 chuyển tiền A→B, khóa A rồi B. T2 chuyển B→A, khóa B rồi A. Cả hai chờ nhau. Cách sửa nào vừa giảm deadlock vừa giữ tính đúng?',options:[
    {text:'Khóa account theo cùng thứ tự ID trong mọi transaction, vẫn xử lý deadlock bằng rollback/retry toàn transaction',correct:true,why:'Thứ tự nhất quán phá vòng chờ trong mẫu này. Hệ thống thực tế vẫn cần xử lý deadlock và retry với idempotency phù hợp.'},
    {text:'Bỏ transaction để không có khóa',why:'Có thể làm tổng tiền hoặc số dư sai khi các bước không còn atomic.'},
    {text:'Chỉ retry câu UPDATE cuối trên transaction đã bị hủy',why:'Cần biết transaction state của DB và thường chạy lại toàn đơn vị công việc sau rollback, không tiếp tục một transaction đã abort.'},
  ]},
  {id:'data-advanced.deadlock-side-effects',phase:'data-advanced',lesson:'db-deadlock',kind:'multi',prompt:'Ứng dụng tự retry transaction chuyển tiền sau deadlock. Những việc nào cần kiểm tra để không gửi email hoặc trừ tiền trùng?',options:[
    {text:'Operation có business key/idempotency phù hợp và unique constraint bảo vệ',correct:true,why:'Retry không được tạo một giao dịch nghiệp vụ mới ngoài ý muốn.'},
    {text:'Không gửi side effect bên ngoài không thể rollback rồi giả định DB rollback sẽ thu hồi nó',correct:true,why:'Email hoặc lệnh gọi dịch vụ có thể đã thành công dù transaction DB abort.'},
    {text:'Retry có giới hạn và backoff, quan sát deadlock graph để sửa nguồn tranh chấp',correct:true,why:'Retry vô hạn che lỗi thiết kế và có thể tăng tải.'},
    {text:'Mọi timeout đều chứng minh transaction chưa commit',why:'Timeout có thể xảy ra khi commit đã bền nhưng client chưa nhận được ACK.'},
  ]},
  {id:'reliability.queue-ack-gap',phase:'reliability',lesson:'message-queue',kind:'debug',prompt:'Worker ghi thanh toán vào DB thành công rồi crash trước ACK broker. Message được phát lại. Thiết kế nào ngăn ghi nghiệp vụ hai lần?',options:[
    {text:'Dedupe theo event/business ID và cập nhật nghiệp vụ trong cùng transaction, ACK sau khi commit',correct:true,why:'Lần giao lại nhận ra kết quả đã áp dụng. Dedupe tách rời cập nhật vẫn có cửa sổ lỗi.'},
    {text:'ACK ngay khi nhận, trước khi cập nhật DB',why:'Có thể mất công việc nếu worker chết sau ACK nhưng trước commit.'},
    {text:'Cho mỗi lần retry một event ID ngẫu nhiên mới',why:'Làm mất khả năng nhận ra hai lần giao của cùng một sự kiện.'},
  ]},
  {id:'reliability.queue-delivery-boundaries',phase:'reliability',lesson:'message-queue',kind:'multi',prompt:'API hứa gửi hóa đơn qua queue. Các bảo đảm nào phải được định nghĩa theo từng ranh giới?',options:[
    {text:'Broker nhận bền không đồng nghĩa email đã được người nhận đọc',correct:true,why:'Publish, xử lý, gửi email và người nhận đọc là các sự kiện khác nhau.'},
    {text:'At-least-once cần consumer chịu được phát lại',correct:true,why:'Một message có thể được giao lại sau crash hoặc mất ACK.'},
    {text:'Exactly-once cần nói rõ phạm vi state/sink và giao thức phối hợp',correct:true,why:'Không có một cờ broker làm mọi side effect ngoài hệ thống tự xảy ra đúng một lần.'},
    {text:'Bật queue là tự động tránh trùng mọi lệnh gọi HTTP downstream',why:'Downstream vẫn cần idempotency và xác minh kết quả khi có timeout.'},
  ]},
  {id:'api.password-dump-fast-hash',phase:'api',lesson:'password-hashing',kind:'debug',prompt:'Database mật khẩu bị lộ. Hệ thống dùng SHA-256(password) không salt; các tài khoản dùng cùng mật khẩu có hash giống nhau. Việc sửa nào nhắm đúng hai vấn đề?',options:[
    {text:'Dùng hàm hash mật khẩu chậm phù hợp, salt ngẫu nhiên riêng và lưu tham số/phiên bản để nâng cấp',correct:true,why:'Salt ngăn tận dụng bảng tính sẵn và nhận diện hash trùng; chi phí tính toán/bộ nhớ làm đoán ngoại tuyến đắt hơn. Cần cấu hình theo ngân sách thực tế.'},
    {text:'Mã hóa Base64 hash để trông ngẫu nhiên hơn',why:'Base64 chỉ đổi biểu diễn, không thêm salt hay chi phí chống đoán.'},
    {text:'Dùng một salt cố định giống nhau cho mọi tài khoản',why:'Không tạo sự phân biệt theo tài khoản và vẫn hỗ trợ nhiều dạng tối ưu đoán theo lô.'},
  ]},
  {id:'api.password-migration-load',phase:'api',lesson:'password-hashing',kind:'multi',prompt:'Đội nâng chi phí hash mật khẩu và thấy login p99 tăng dưới tải. Điều nào cần đưa vào rollout?',options:[
    {text:'Đo CPU/bộ nhớ và concurrency, giới hạn tải để login không trở thành điểm DoS',correct:true,why:'Hash cố ý đắt; tổng concurrency cũng cần có ngân sách.'},
    {text:'Lưu tham số và phiên bản để xác minh hash cũ rồi rehash khi đăng nhập thành công',correct:true,why:'Cho phép nâng cấp dần mà không cần biết mật khẩu rõ của mọi người.'},
    {text:'Không ghi mật khẩu rõ vào log khi debug latency',correct:true,why:'Thông tin chẩn đoán không cần tiết lộ bí mật xác thực.'},
    {text:'Giảm bảo vệ về hash nhanh không salt và chỉ dựa vào rate limit online',why:'Rate limit online không bảo vệ khi hash đã bị lộ để đoán ngoại tuyến.'},
  ]},
  {id:'reliability.leveling-durable-202',phase:'reliability',lesson:'load-leveling',kind:'debug',prompt:'API trả 202 cho job resize rồi mới đưa job từ RAM lên queue. Pod chết giữa hai bước, người dùng có job ID nhưng job không bao giờ chạy. Cần sửa ranh giới nào?',options:[
    {text:'Chỉ xác nhận đã nhận sau khi công việc được ghi bền theo giao thức; có trạng thái job và cơ chế retry/resume',correct:true,why:'202 phải có ý nghĩa rõ: đã nhận bền, chưa phải đã hoàn tất. Không thể dựa vào RAM sau khi trả ACK.'},
    {text:'Tăng số worker resize',why:'Không khôi phục job chưa từng được ghi bền.'},
    {text:'Trả 200 thay cho 202 nhưng giữ nguyên luồng RAM',why:'Đổi mã HTTP không làm công việc bền.'},
  ]},
  {id:'reliability.leveling-overload-policy',phase:'reliability',lesson:'load-leveling',kind:'multi',prompt:'Queue nhận 1.000 job/s nhưng worker chỉ xử lý 600 job/s. Chọn điều cần có để hệ thống không tăng backlog vô hạn.',options:[
    {text:'Đo tuổi job và backlog, không chỉ số job hoàn tất mỗi giây',correct:true,why:'Throughput có thể ổn trong khi người dùng chờ ngày càng lâu.'},
    {text:'Admission control/backpressure và chính sách khi đầy phù hợp nghiệp vụ',correct:true,why:'Queue không tạo thêm năng lực xử lý; cần quyết định nhận/chờ/từ chối có chủ đích.'},
    {text:'Giới hạn tài nguyên giữ job, retry có budget và dead-letter/đối soát lỗi',correct:true,why:'Cần kiểm soát cả job mới và công việc phát lại.'},
    {text:'Queue bền cho phép nhận vô hạn và bảo đảm mọi deadline',why:'Độ bền không loại bỏ giới hạn dung lượng hay tốc độ.'},
  ]},
  {id:'docker.nginx-upstream-refused',phase:'docker',lesson:'nginx',kind:'debug',prompt:'Nginx trả 502. Error log có connect() failed (111: Connection refused) while connecting to upstream 127.0.0.1:8080. Trong cùng network namespace đó không có process listen cổng 8080. Bước chẩn đoán phù hợp nhất?',options:[
    {text:'Kiểm tra địa chỉ/cổng upstream, process listen, namespace và readiness; thử kết nối từ nơi Nginx đang chạy',correct:true,why:'Kết nối TCP bị từ chối trước khi tới handler. Phải kiểm tra đích thực của proxy_pass và đường mạng, không đoán từ mã HTTP ngoài.'},
    {text:'Tối ưu câu SELECT trong handler trước',why:'Chưa có kết nối tới handler nên query chưa giải thích được lỗi này.'},
    {text:'Tăng client_max_body_size cho mọi route',why:'Không sửa một cổng upstream không có process listen.'},
  ]},
  {id:'docker.nginx-client-ip-trust',phase:'docker',lesson:'nginx',kind:'multi',prompt:'API sau reverse proxy dùng IP để rate limit và audit. Điều nào cần kiểm tra khi xử lý X-Forwarded-For?',options:[
    {text:'Chỉ tin header từ proxy/chuỗi proxy được cấu hình tin cậy',correct:true,why:'Client có thể tự gửi header giả nếu ứng dụng tin mọi nguồn.'},
    {text:'Xác định rõ proxy thêm/ghi lại header và cách ứng dụng chọn địa chỉ trong chuỗi',correct:true,why:'Cấu hình hai đầu không khớp có thể gom mọi người thành một IP hoặc tin IP do client chèn.'},
    {text:'Kiểm tra đường truy cập trực tiếp bypass proxy',correct:true,why:'Nếu tồn tại đường bypass, giả định trust boundary phải vẫn đúng.'},
    {text:'Luôn lấy phần tử đầu tiên của mọi header do client gửi',why:'Không xác lập nguồn tin cậy và dễ bị spoofing.'},
  ]},
  {id:'design.notification-retry-dedupe',phase:'design',lesson:'notification-system',kind:'debug',prompt:'Consumer thông báo gửi cùng email đơn hàng hai lần sau khi mất ACK. Mỗi lần retry lại sinh notification_id mới. Khóa chống trùng nào có ý nghĩa nghiệp vụ hơn?',options:[
    {text:'Một định danh ổn định cho cùng sự kiện, người nhận và kênh, cùng cơ chế lưu kết quả gửi phù hợp',correct:true,why:'Hai lần giao cùng yêu cầu phải ánh xạ về cùng thông báo. Tuy vậy timeout ở provider vẫn cần idempotency hoặc tra cứu kết quả nếu provider hỗ trợ.'},
    {text:'UUID mới cho từng lần thử',why:'Làm mọi retry trông như thông báo mới.'},
    {text:'Dedupe chỉ theo user ID cho mọi email mãi mãi',why:'Có thể chặn cả thông báo hợp lệ khác của cùng người dùng.'},
  ]},
  {id:'design.notification-channel-policy',phase:'design',lesson:'notification-system',kind:'multi',prompt:'Thiết kế thông báo cho chiến dịch và email giao dịch. Chọn các ràng buộc cần kiểm chứng ngoài throughput.',options:[
    {text:'Sở thích/kênh nhận, opt-out và quy tắc loại thông báo cần được xác định ở điểm gửi phù hợp',correct:true,why:'Ngữ nghĩa gửi quan trọng như tốc độ; snapshot cũ có thể không còn hợp lệ.'},
    {text:'Quota nhà cung cấp, retry có giới hạn và thời hạn hữu ích của thông báo',correct:true,why:'Gửi nhanh hoặc retry mãi có thể spam và gửi tin đã hết giá trị.'},
    {text:'Trạng thái queued/sent/delivered phải phản ánh đúng xác nhận thực có',correct:true,why:'Provider nhận request không luôn đồng nghĩa người dùng đã nhận hoặc đọc.'},
    {text:'Một lần publish thành công chứng minh mọi kênh đã gửi xong',why:'Publish chỉ là một ranh giới trong pipeline.'},
  ]},
  {id:'design.request-trace-critical-path',phase:'design',lesson:'request-journey',kind:'debug',prompt:'Trace không chồng lấn cho một request: DNS 300 ms, TCP 30 ms, TLS 40 ms, handler 10 ms và DB 10 ms. Giảm handler còn 5 ms nhưng người dùng gần như không thấy cải thiện. Vì sao?',options:[
    {text:'DNS chiếm phần lớn critical path; chỉ giảm handler tiết kiệm 5 ms trên tổng 390 ms',correct:true,why:'Cần xác định đường đi và chi phí chi phối. Tối ưu thành phần nhỏ không thể xóa độ trễ lớn ở trước nó.'},
    {text:'Chắc chắn DB thiếu index vì mọi request chậm đều do SQL',why:'Dữ kiện cho thấy DB chỉ 10 ms; cần chẩn đoán theo bằng chứng.'},
    {text:'Trace chứng minh phải thêm CPU API ngay',why:'Không có bằng chứng CPU API là giới hạn trong lịch này.'},
  ]},
  {id:'design.request-trace-reading',phase:'design',lesson:'request-journey',kind:'multi',prompt:'Khi dùng distributed trace để tìm nút thắt, những nhận định nào đúng?',options:[
    {text:'Phân biệt thời gian chờ pool/queue, gọi downstream và CPU trong handler',correct:true,why:'Chờ đợi có thể làm latency cao trong khi CPU còn rảnh.'},
    {text:'Không cộng tùy tiện mọi span vì span cha/con và lời gọi song song có thể chồng nhau',correct:true,why:'Tổng thời gian span có thể lớn hơn latency của request.'},
    {text:'Dùng correlation/trace context qua ranh giới service và đối chiếu sampling',correct:true,why:'Thiếu ngữ cảnh hoặc sampling có thể làm hiểu sai luồng.'},
    {text:'Không có error span thì chắc chắn mọi dữ liệu nghiệp vụ đều đúng',why:'Trace quan sát thực thi, không tự chứng minh invariant nghiệp vụ.'},
  ]},
  {id:'middle-cases.like-read-modify-write',phase:'middle-cases',lesson:'like-counter',kind:'predict',prompt:'Counter đang là 100. Hai request cùng đọc 100 rồi mỗi request ghi 101 bằng read-modify-write không đồng bộ. Kết quả và lỗi có thể là gì?',options:[
    {text:'Counter cuối là 101, mất một increment',correct:true,why:'Hai lần ghi đè cùng kết quả, dù có hai lượt like hợp lệ.'},
    {text:'Counter cuối chắc chắn 102 vì hai request khác nhau',why:'Request độc lập không làm ba bước đọc/sửa/ghi trở thành atomic.'},
    {text:'DB luôn tự phát hiện và cộng lại mọi update bị ghi đè',why:'Cần isolation/locking hoặc phép update phù hợp; không có bảo đảm chung như vậy.'},
  ]},
  {id:'middle-cases.like-sharded-counter-tradeoff',phase:'middle-cases',lesson:'like-counter',kind:'multi',prompt:'Chia counter bài viết hot thành nhiều bucket để giảm tranh chấp. Cần tính những đánh đổi nào?',options:[
    {text:'Đọc tổng cần cộng nhiều bucket hoặc dùng snapshot có độ trễ',correct:true,why:'Chia lượt ghi chuyển một phần chi phí sang tổng hợp/đọc.'},
    {text:'Retry của cùng lượt like vẫn cần chống đếm trùng',correct:true,why:'Sharding không tạo idempotency.'},
    {text:'Nếu buffer tăng đếm trong RAM phải xác định cửa sổ mất dữ liệu và cách lưu bền',correct:true,why:'Thông lượng tăng không đồng nghĩa độ bền giữ nguyên.'},
    {text:'Chia bucket tự bảo đảm mọi lần đọc thấy ngay mọi increment',why:'Tính nhất quán của tổng phụ thuộc cách cập nhật và đọc các bucket.'},
  ]},
  {id:'middle-cases.checkout-ambiguous-payment',phase:'middle-cases',lesson:'order-checkout',kind:'debug',prompt:'Checkout gọi provider thanh toán bằng key order-42 rồi timeout. Provider có thể đã trừ tiền. Client bấm lại. Hành động nào an toàn hơn tạo key mới?',options:[
    {text:'Giữ định danh nghiệp vụ/idempotency key, tra cứu hoặc retry theo hợp đồng của provider và đối soát trạng thái',correct:true,why:'Timeout là kết quả chưa biết, không phải bằng chứng thất bại. Key mới có thể tạo lần thu tiền thứ hai.'},
    {text:'Tạo key ngẫu nhiên mới vì request HTTP là lần mới',why:'Tách cùng một giao dịch thành hai operation có thể cùng thu tiền.'},
    {text:'Đánh dấu thất bại và xóa mọi dấu vết request cũ',why:'Làm mất khả năng xác minh một khoản đã thu.'},
  ]},
  {id:'middle-cases.checkout-state-machine',phase:'middle-cases',lesson:'order-checkout',kind:'multi',prompt:'Checkout đi qua kho, thanh toán, đơn và thông báo. Những trạng thái/biện pháp nào cần có để phục hồi khi một service lỗi?',options:[
    {text:'Phân biệt failed với pending/unknown và có job đối soát',correct:true,why:'Một timeout có thể chưa biết kết quả; phải tiếp tục theo dõi thay vì kết luận tùy tiện.'},
    {text:'Operation bù và retry của nó cần idempotency, có log trạng thái bền',correct:true,why:'Bù cũng có thể timeout hoặc được phát lại.'},
    {text:'Có invariant tiền/tồn kho và cơ chế phát hiện đơn bị kẹt',correct:true,why:'Tối ưu p95 chưa đủ để đảm bảo luồng nghiệp vụ hoàn chỉnh.'},
    {text:'HTTP 200 từ service đầu tiên chứng minh mọi service đã commit',why:'Không có atomicity xuyên các ranh giới chỉ nhờ một mã trả lời.'},
  ]},
  {id:'senior-cases.dispatch-driver-race',phase:'senior-cases',lesson:'ride-dispatch',kind:'debug',prompt:'Hai dispatcher cùng đọc tài xế D đang available rồi cùng gán D cho hai chuyến khác nhau. Chặn race cần làm ở đâu?',options:[
    {text:'Ở thao tác nhận quyền gán bằng CAS/transaction có điều kiện trên state/version, không chỉ lúc đọc danh sách',correct:true,why:'Đọc vị trí/availability chỉ là gợi ý. Quyết định gán phải được xác nhận atomically với trạng thái hiện tại.'},
    {text:'Chỉ tăng tần suất refresh bản đồ',why:'Làm dữ liệu mới hơn nhưng không làm hai quyết định đồng thời thành atomic.'},
    {text:'Đảm bảo hai request HTTP có UUID khác nhau',why:'Định danh request khác nhau không ngăn cùng một tài nguyên bị gán hai lần.'},
  ]},
  {id:'senior-cases.dispatch-stale-accept',phase:'senior-cases',lesson:'ride-dispatch',kind:'multi',prompt:'Lời mời chuyến A hết hạn, tài xế đã nhận chuyến B, rồi ACK muộn của A tới server. Cần kiểm tra gì?',options:[
    {text:'Định danh lời mời/chuyến, version và trạng thái tài xế hiện tại',correct:true,why:'Không được áp ACK theo mỗi driver ID mà bỏ qua ngữ cảnh lời mời.'},
    {text:'TTL/lease không có nghĩa ACK mạng đã biến mất; phải từ chối kết quả cũ khi xử lý',correct:true,why:'Network delay có thể kéo operation qua thời điểm hết hạn.'},
    {text:'Retry ACK phải có ngữ nghĩa idempotent và kết quả cuối rõ ràng cho client',correct:true,why:'Reconnect hoặc mất ACK không nên tạo thêm chuyển trạng thái ngoài ý muốn.'},
    {text:'ACK đến sau luôn được ưu tiên vì timestamp nhận ở server lớn hơn',why:'Thứ tự đến không chứng minh operation vẫn còn quyền thay đổi tài nguyên.'},
  ]},
  {id:'senior-cases.scheduler-expired-owner',phase:'senior-cases',lesson:'distributed-scheduler',kind:'debug',prompt:'Worker A giữ lease một job rồi bị pause dài. Lease hết, B nhận job và chạy. A tỉnh lại cũng gọi side effect. Chỉ dùng TTL lease có đủ để ngăn trùng không?',options:[
    {text:'Không; cần ownership/fencing hoặc claim được kiểm tra tại tài nguyên, cùng idempotency theo lần thực thi nghiệp vụ',correct:true,why:'A có thể tiếp tục chạy sau khi mất lease. Lease không tự chặn mọi side effect bên ngoài.'},
    {text:'Có; TTL bảo đảm process cũ dừng đúng thời điểm',why:'TTL chỉ làm quyền sở hữu hết hiệu lực theo giao thức, không cưỡng bức CPU hay mạng dừng.'},
    {text:'Có nếu A và B đều ghi log bắt đầu job',why:'Log quan sát không thực thi quyền sở hữu.'},
  ]},
  {id:'senior-cases.scheduler-occurrence-id',phase:'senior-cases',lesson:'distributed-scheduler',kind:'multi',prompt:'Lịch chạy hằng ngày có retry, worker chết và đổi múi giờ. Chọn các yêu cầu cần định nghĩa.',options:[
    {text:'Phân biệt schedule ID với occurrence ID của từng lần chạy',correct:true,why:'Dedupe mọi ngày theo một schedule ID có thể chặn cả các lần chạy hợp lệ sau.'},
    {text:'Quy tắc missed run/catch-up và timezone của lịch phải rõ',correct:true,why:'Không thể suy ra ý nghĩa chạy bù hay thời gian local chỉ từ một interval.'},
    {text:'ACK hoàn tất cần gắn ownership/version hiện tại và kết quả bền',correct:true,why:'Worker cũ không được ghi đè kết quả của owner mới hoặc làm mất job sau crash.'},
    {text:'Chỉ tăng số worker là có exactly-once side effect cho mọi job',why:'Concurrency không thay thế giao thức claim, lưu bền và idempotency.'},
  ]},
];
