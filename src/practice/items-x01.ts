import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x01). */
export const ITEMS_X01: PracticeItem[] = [
  /* ---------- compile-interpret ---------- */
  {
    id: 'dev-tools.jit-naive-benchmark',
    phase: 'dev-tools',
    lesson: 'compile-interpret',
    kind: 'debug',
    prompt:
      'Bạn đo hàm tính tổng giỏ hàng trong một app Java bằng cách gọi nó 20 lần ngay sau khi app khởi động rồi lấy trung bình: 28 µs/lần. Đồng nghiệp đo cùng hàm bằng JMH, ra 1,1 µs/lần. Không ai đo sai đồng hồ. Vì sao chênh 25 lần?',
    code: `// cách của bạn
long t0 = System.nanoTime();
for (int i = 0; i < 20; i++) cartTotal(items);
System.out.println((System.nanoTime() - t0) / 20 / 1000 + " µs");

// JMH: @Warmup(iterations = 5) @Measurement(iterations = 10)`,
    options: [
      {
        text: 'JMH tắt garbage collector trong lúc đo nên nhanh hơn',
        why: 'JMH không tắt GC. Hàm này gần như không cấp phát gì, GC không phải nguyên nhân chênh 25 lần.',
      },
      {
        text: 'System.nanoTime() quá thô, sai số lớn hơn thời gian của hàm',
        why: 'nanoTime có độ phân giải cỡ chục ns, đủ để đo khối 20 lần gọi tốn hơn nửa ms. Sai số đồng hồ không tạo ra chênh lệch ổn định 25 lần.',
      },
      {
        text: '20 lần gọi đầu chạy ở tầng thông dịch của JVM; JMH warm-up hàng nghìn lần cho tới khi C2 dịch xong rồi mới đo',
        correct: true,
        why: 'Hàm chỉ lên C1 sau ~200 lần gọi và lên C2 sau ~5 000 lần (vòng lặp dài còn được dịch sớm hơn nhờ đếm back-edge). Đo 20 lần đầu là đo bộ thông dịch. Benchmark trên JIT luôn phải warm-up, và JMH còn chống được việc JIT xoá mất code không dùng kết quả.',
      },
      {
        text: 'JMH chạy trên nhiều thread nên chia nhỏ được thời gian',
        why: 'Mặc định JMH đo trên một thread và báo thời gian mỗi lần gọi. Chạy song song không làm một lần gọi nhanh hơn.',
      },
    ],
  },
  {
    id: 'dev-tools.compile-cold-start-choice',
    phase: 'dev-tools',
    lesson: 'compile-interpret',
    kind: 'tradeoff',
    prompt:
      'Bạn viết một function serverless resize ảnh đại diện: mỗi lần được gọi chạy khoảng 150 ms rồi thường bị nền tảng tắt sau vài phút rảnh, nên phần lớn request gặp cold start. Team đang phân vân giữa Spring Boot chạy JVM thông thường và các lựa chọn khác. Chọn gì hợp lý nhất?',
    options: [
      {
        text: 'Runtime khởi động nhanh: Go/Rust, hoặc Java build thành native image (GraalVM) / dùng SnapStart',
        correct: true,
        why: 'Với tiến trình sống ngắn, thời gian khởi động và vài lần gọi đầu chiếm gần hết. JVM + Spring cần vài giây để khởi động và JIT không kịp trả lại "học phí" warm-up. AOT hoặc snapshot sau khởi tạo giải quyết đúng vấn đề.',
      },
      {
        text: 'Spring Boot trên JVM, vì C2 sinh mã máy nhanh ngang Go',
        why: 'Đúng là C2 nhanh, nhưng chỉ sau hàng nghìn lần gọi. Function bị tắt sau vài phút nên hầu hết request chạy ở tầng thông dịch và phải chịu khởi động JVM + Spring.',
      },
      {
        text: 'Spring Boot trên JVM với -Xmx thật lớn để GC ít chạy',
        why: 'Heap lớn không rút ngắn thời gian nạp class, khởi tạo bean hay warm-up JIT. Cold start gần như không đổi, còn tốn tiền RAM hơn.',
      },
      {
        text: 'Viết bằng Python vì không cần biên dịch nên khởi động tức thì',
        why: 'CPython vẫn phải khởi động trình thông dịch và import thư viện (xử lý ảnh như Pillow), thường vài trăm ms. Hơn nữa phần resize viết thuần Python sẽ chậm; nhanh là nhờ thư viện C bên dưới.',
      },
    ],
  },
  {
    id: 'dev-tools.python-bytecode-truth',
    phase: 'dev-tools',
    lesson: 'compile-interpret',
    kind: 'predict',
    prompt:
      'Chạy `python3 app.py` (CPython 3.12) trên server. Phát biểu nào mô tả đúng chuyện xảy ra với hàm `cart_total` viết thuần Python trong app?',
    options: [
      {
        text: 'CPython đọc từng dòng mã nguồn dạng chữ và thực thi trực tiếp, không có bước biên dịch nào',
        why: 'CPython có bước biên dịch: mã nguồn → token → AST → bytecode, cache ở __pycache__/*.pyc. Eval loop chạy bytecode chứ không đọc lại chữ.',
      },
      {
        text: 'CPython biên dịch hàm ra mã máy ở lần gọi đầu rồi cache lại, giống JIT của JVM',
        why: 'CPython mặc định không sinh mã máy cho code của bạn. JIT thử nghiệm của 3.13 vẫn tắt mặc định; PyPy mới là bản Python có JIT.',
      },
      {
        text: 'Kiểu dữ liệu được kiểm tra hết lúc biên dịch ra .pyc nên lúc chạy không cần kiểm kiểu nữa',
        why: 'Bytecode như BINARY_OP không biết kiểu toán hạng. Mỗi lần chạy, CPython phải xem kiểu object rồi mới chọn phép tính (3.11+ có specialize theo kiểu hay gặp nhưng vẫn kiểm bằng guard).',
      },
      {
        text: 'Mã nguồn được biên dịch ra bytecode, rồi eval loop viết bằng C đọc và xử lý từng lệnh bytecode; không có mã máy riêng cho hàm của bạn',
        correct: true,
        why: 'Đó là lý do vòng lặp Python thuần chậm hơn mã máy hàng chục lần: mỗi bytecode tốn công dispatch, kiểm kiểu, đếm tham chiếu. Code gọi thư viện viết bằng C (numpy, driver DB) thì chạy ở tốc độ C.',
      },
    ],
  },
  {
    id: 'dev-tools.jvm-cold-pod-p99',
    phase: 'dev-tools',
    lesson: 'compile-interpret',
    kind: 'multi',
    prompt:
      'HPA vừa thêm 3 pod Spring Boot lúc cao điểm. Trong 2 phút đầu, p99 của các pod mới là 900 ms trong khi pod cũ chỉ 80 ms, dù cùng image và cùng lượng request mỗi pod. Những nguyên nhân nào có thể góp phần? (chọn tất cả)',
    options: [
      {
        text: 'Code nóng vẫn chạy ở tầng thông dịch/C1, chưa được C2 tối ưu',
        correct: true,
        why: 'JIT chỉ dịch hàm sau hàng trăm đến hàng nghìn lần gọi; trong lúc đó request chạy chậm hơn nhiều lần.',
      },
      {
        text: 'Luồng biên dịch JIT (và GC) tranh CPU với luồng xử lý request, càng tệ nếu CPU limit thấp làm pod bị throttle',
        correct: true,
        why: 'C2 tốn CPU đáng kể lúc warm-up. Với limits.cpu nhỏ, CFS quota hết sớm và mọi thread bị treo tới chu kỳ sau, p99 tăng vọt.',
      },
      {
        text: 'Nạp class và khởi tạo lười (lazy init): lần đầu chạm tới một đường code mới nạp class, tạo bean, kết nối pool',
        correct: true,
        why: 'Nhiều thứ chỉ khởi tạo ở request đầu tiên đi qua: class, proxy, prepared statement, kết nối DB/Redis trong pool.',
      },
      {
        text: 'javac phải biên dịch lại mã nguồn Java khi pod mới khởi động',
        why: 'javac chạy lúc build; image chỉ chứa bytecode trong .jar. Pod mới không biên dịch lại mã nguồn.',
      },
      {
        text: 'Bytecode của pod mới khác pod cũ nên chạy chậm hơn',
        why: 'Cùng image nên bytecode giống hệt. Khác biệt là mã máy do JIT sinh ra lúc chạy, thứ pod mới chưa có.',
      },
    ],
  },
  {
    id: 'dev-tools.java-source-to-machine-order',
    phase: 'dev-tools',
    lesson: 'compile-interpret',
    kind: 'order',
    prompt: 'Sắp xếp hành trình của một hàm Java từ mã nguồn tới khi chạy bằng mã máy tối ưu trên server (JVM HotSpot).',
    steps: [
      'Lexer cắt mã nguồn thành token',
      'Parser dựng AST, javac kiểm tra kiểu',
      'javac ghi bytecode vào .class, đóng gói thành .jar',
      'JVM nạp class, thông dịch bytecode và đếm số lần gọi',
      'Hàm vượt ngưỡng: C1 dịch nhanh ra mã máy, vẫn ghi profile',
      'Hàm rất nóng: C2 dịch lại theo profile; giả định sai thì deopt về thông dịch',
    ],
    explain:
      'Ba bước đầu xảy ra lúc build trên máy dev/CI; ba bước sau xảy ra lúc chạy trên server. Bytecode là ranh giới: trung lập với CPU, nên một .jar chạy được mọi nơi có JVM. Mã máy chỉ được tạo cho hàm nóng, theo từng tầng, và có thể bị bỏ (deopt) khi dữ liệu thật phá vỡ giả định.',
  },
  {
    id: 'dev-tools.python-loop-seconds',
    phase: 'dev-tools',
    lesson: 'compile-interpret',
    kind: 'estimate',
    prompt:
      'Job đối soát viết bằng Python thuần duyệt 50 triệu dòng giao dịch, mỗi dòng chỉ cộng/so sánh vài trường. Đo thử thấy thân vòng lặp khoảng 10 bytecode, mỗi bytecode trung bình ~6 ns trên CPython. Ước lượng thời gian chạy vòng lặp (bỏ qua đọc file).',
    answer: 3,
    unit: 'giây',
    solution:
      'Mỗi dòng ≈ 10 bytecode × 6 ns = 60 ns. 50 triệu dòng × 60 ns = 3 × 10⁹ ns = 3 giây. Cùng vòng lặp ở dạng mã máy (Go/Rust hoặc JIT đã nóng) cỡ 1–2 ns/dòng, tức 0,05–0,1 giây: chênh 30–60 lần. Muốn nhanh trong Python thì đẩy vòng lặp xuống code C (numpy, pandas, polars) hoặc để database làm phép tổng.',
  },
  {
    id: 'dev-tools.jvm-deployment-probes-review',
    phase: 'dev-tools',
    lesson: 'compile-interpret',
    kind: 'review',
    prompt:
      'Deployment của một service Spring Boot (khởi động ~4 s trên 2 CPU, cần warm-up). Sau khi deploy, pod liên tục restart, và lúc chạy được thì các request đầu rất chậm. Đánh dấu các dòng cấu hình có vấn đề.',
    lines: [
      'containers:',
      '  - name: cart-api',
      '    image: registry.local/cart-api:2.3.0   # Spring Boot, JDK 21',
      '    resources:',
      '      requests: { cpu: 250m, memory: 768Mi }',
      '      limits:   { cpu: 250m, memory: 768Mi }',
      '    readinessProbe:',
      '      tcpSocket: { port: 8080 }',
      '      periodSeconds: 5',
      '    livenessProbe:',
      '      httpGet: { path: /actuator/health/liveness, port: 8080 }',
      '      initialDelaySeconds: 5',
      '      failureThreshold: 1',
    ],
    bugs: [
      {
        line: 6,
        why: 'CPU limit 250m: luồng JIT, GC và khởi tạo Spring bị throttle; app cần ~4 s trên 2 CPU có thể mất hàng chục giây để lên và warm-up rất chậm.',
      },
      {
        line: 8,
        why: 'Cổng TCP mở không có nghĩa app đã nóng: pod nhận traffic thật khi code còn chạy ở tầng thông dịch. Readiness nên là endpoint báo sẵn sàng sau khi warm-up (vd /actuator/health/readiness).',
      },
      {
        line: 13,
        why: 'Liveness bắt đầu sau 5 s và chỉ cần 1 lần thất bại là kill: app chưa khởi động xong đã bị giết, rơi vào vòng restart. Dùng startupProbe để chờ khởi động, và failureThreshold lớn hơn cho liveness.',
      },
    ],
    explain:
      'Sửa: bỏ hoặc nới CPU limit (hoặc requests.cpu đủ lớn, ví dụ 1–2 CPU); thêm startupProbe (periodSeconds 2, failureThreshold 30) để chờ JVM + Spring lên; readinessProbe dùng endpoint readiness và chỉ báo sẵn sàng sau khi app tự gọi các đường nóng vài nghìn lần; liveness failureThreshold 3 trở lên.',
  },
  {
    id: 'dev-tools.aot-interp-jit-explain',
    phase: 'dev-tools',
    lesson: 'compile-interpret',
    kind: 'open',
    prompt: 'Giải thích sự khác nhau giữa biên dịch trước (AOT), thông dịch và JIT. Với backend, mỗi cách ảnh hưởng gì tới khởi động, hiệu năng và cách deploy?',
    answer:
      'Cả ba đều bắt đầu bằng lexer → parser → AST; khác nhau ở thời điểm tạo mã máy. AOT (Go, Rust) tạo hết mã máy lúc build: binary nhỏ, khởi động vài ms, hiệu năng ổn định ngay từ request đầu, nhưng phải build riêng cho từng hệ điều hành/CPU. Thông dịch (CPython) dịch ra bytecode rồi eval loop chạy từng lệnh, kiểm kiểu lúc chạy: linh hoạt, không cần build, nhưng code tính toán thuần chậm hơn hàng chục lần. JIT (JVM, V8, .NET) bắt đầu bằng thông dịch, đếm và ghi profile, rồi dịch hàm nóng ra mã máy tối ưu theo dữ liệu thật: nhanh ngang AOT khi đã nóng, nhưng cần warm-up, tốn CPU cho luồng biên dịch và có thể deopt khi giả định sai. Vì vậy service JVM cần readiness sau warm-up và đủ CPU lúc khởi động, còn serverless/CLI hợp với AOT hoặc native image.',
    points: [
      'Chung lexer → parser → AST; khác ở lúc nào tạo mã máy',
      'AOT: mã máy lúc build, khởi động nhanh, hiệu năng phẳng',
      'Thông dịch: bytecode + eval loop, kiểm kiểu lúc chạy, chậm với code tính toán',
      'JIT: dịch hàm nóng lúc chạy theo profile, cần warm-up, có deopt',
      'Hệ quả vận hành: cold start, readiness/warm-up, CPU lúc khởi động, kích thước image',
    ],
  },

  /* ---------- call-stack ---------- */
  {
    id: 'dev-tools.stack-trace-read-top',
    phase: 'dev-tools',
    lesson: 'call-stack',
    kind: 'predict',
    prompt: 'Log production có stack trace dưới đây. Lỗi xảy ra ở đâu, và nên mở dòng code nào kế tiếp để tìm vì sao addr bị null?',
    code: `java.lang.NullPointerException: Cannot invoke "Address.city()" because "addr" is null
    at com.shop.ShippingService.fee(ShippingService.java:42)
    at com.shop.CheckoutService.quote(CheckoutService.java:88)
    at com.shop.CheckoutController.checkout(CheckoutController.java:31)
    at java.base/jdk.internal.reflect.DirectMethodHandleAccessor.invoke(...)
    at org.springframework.web.servlet.FrameworkServlet.service(FrameworkServlet.java:885)
    ... 87 more`,
    options: [
      {
        text: 'Lỗi xảy ra ở CheckoutController.java:31 vì đó là dòng code của mình gần đáy nhất',
        why: 'Đáy stack là nơi bắt đầu chuỗi gọi, không phải nơi lỗi. Dòng at đầu tiên (đỉnh) mới là nơi exception được ném.',
      },
      {
        text: 'Lỗi xảy ra ở ShippingService.java:42; mở tiếp CheckoutService.java:88, nơi đã gọi fee() và truyền addr vào',
        correct: true,
        why: 'Dòng at đầu tiên là đỉnh stack: nơi lỗi nổ. Dòng ngay dưới là hàm gọi nó, chỗ giá trị null được truyền vào. Đi dần xuống để tìm nguồn gốc dữ liệu.',
      },
      {
        text: 'Lỗi nằm trong Spring (FrameworkServlet), code của mình không có vấn đề',
        why: 'Các frame của framework chỉ là đường đi tới controller. Exception được ném trong ShippingService, code của bạn.',
      },
      {
        text: 'Nguyên nhân nằm trong phần "... 87 more" bị ẩn, cần bật log đầy đủ',
        why: '"... 87 more" là các frame phía dưới (framework, Tomcat) trùng với trace bao ngoài; với lỗi này chúng không chứa nguyên nhân.',
      },
    ],
  },
  {
    id: 'dev-tools.go-stack-overflow-crashloop',
    phase: 'dev-tools',
    lesson: 'call-stack',
    kind: 'debug',
    prompt:
      'Service Go bị CrashLoopBackOff sau khi admin "chuyển" một danh mục sang danh mục cha mới. Log trước khi chết như dưới. Nguyên nhân gốc và cách sửa đúng là gì?',
    code: `runtime: goroutine stack exceeds 1000000000-byte limit
fatal error: stack overflow

goroutine 77 [running]:
main.buildPath(0xc0004a1e00)
        /app/category.go:31 +0x8c
main.buildPath(0xc0004a1e40)
        /app/category.go:31 +0x8c
...additional frames elided...`,
    options: [
      {
        text: 'Pod thiếu RAM; tăng limits.memory lên 2Gi là hết',
        why: 'Đệ quy vô hạn sẽ ăn hết mọi giới hạn: 2Gi chỉ làm pod chết chậm hơn và tốn RAM hơn.',
      },
      {
        text: 'Thêm middleware recover() để bắt panic và trả 500',
        why: '"fatal error: stack overflow" không phải panic thường: recover() không bắt được, tiến trình vẫn thoát.',
      },
      {
        text: 'Tăng giới hạn bằng debug.SetMaxStack(4 << 30)',
        why: 'Chỉ dời điểm chết ra xa. Dữ liệu vòng lặp làm đệ quy không bao giờ dừng.',
      },
      {
        text: 'Dữ liệu có vòng cha ↔ con làm buildPath đệ quy vô hạn; viết lại bằng vòng lặp có tập visited/giới hạn độ sâu và chặn thao tác chuyển danh mục tạo vòng',
        correct: true,
        why: 'Cùng một dòng lặp lại liên tục là dấu hiệu đệ quy không dừng. Sửa cả code (phát hiện vòng, trả lỗi 4xx) lẫn dữ liệu/ràng buộc lúc ghi; nếu không, một request độc có thể hạ mọi pod.',
      },
    ],
  },
  {
    id: 'dev-tools.deep-comments-fix',
    phase: 'dev-tools',
    lesson: 'call-stack',
    kind: 'tradeoff',
    prompt:
      'API trả cây bình luận lồng nhau dùng hàm đệ quy render(comment). Một bot tạo chuỗi trả lời sâu 40 000 tầng và API ném StackOverflowError (JVM, -Xss1m mặc định, 200 thread Tomcat). Cách xử lý nào hợp lý nhất?',
    options: [
      {
        text: 'Đặt -Xss64m cho JVM để đủ chỗ cho 40 000 tầng',
        why: '-Xss áp dụng cho mọi thread: 200 thread × 64 MB = 12,8 GB địa chỉ ảo dành sẵn, và bot chỉ cần tạo chuỗi sâu hơn là sập lại.',
      },
      {
        text: 'Bắt StackOverflowError trong controller và trả danh sách rỗng',
        why: 'Che lỗi chứ không sửa: mỗi request vẫn đốt CPU đi hết 1 MB stack rồi mới thất bại, người dùng thật nhận dữ liệu sai mà không ai biết.',
      },
      {
        text: 'Duyệt cây bằng vòng lặp với stack tự quản trên heap, giới hạn độ sâu hiển thị (vd 10 tầng, sâu hơn thì "xem tiếp"), và giới hạn độ sâu khi tạo trả lời',
        correct: true,
        why: 'Vòng lặp + stack tự quản không phụ thuộc kích thước call stack; giới hạn độ sâu chặn dữ liệu xấu từ lúc ghi và giữ response nhỏ. Các diễn đàn lớn đều giới hạn độ sâu hiển thị, vd Reddit hiện "Continue this thread".',
      },
    ],
  },
  {
    id: 'dev-tools.what-lives-in-frame',
    phase: 'dev-tools',
    lesson: 'call-stack',
    kind: 'multi',
    prompt:
      'Trong Java, hàm `long calcTotal(Order o) { long total = 0; List<Item> items = o.items(); ... }` đang chạy. Những thứ nào nằm trong stack frame của calcTotal? (chọn tất cả)',
    options: [
      {
        text: 'Địa chỉ trả về: chỗ trong hàm gọi cần chạy tiếp khi calcTotal return',
        correct: true,
        why: 'Mỗi frame giữ chỗ quay về (cùng frame pointer cũ) để return biết nhảy về đâu.',
      },
      {
        text: 'Biến cục bộ total kiểu long',
        correct: true,
        why: 'Kiểu nguyên thuỷ cục bộ nằm trong frame (hoặc được JIT giữ trong thanh ghi), mất khi hàm return.',
      },
      {
        text: 'Tham chiếu o và tham chiếu items (mỗi cái cỡ 4–8 byte)',
        correct: true,
        why: 'Frame chỉ chứa tham chiếu, không chứa object mà chúng trỏ tới.',
      },
      {
        text: 'Object Order mà o trỏ tới',
        why: 'Object nằm trên heap; nó có thể sống lâu hơn frame và được nhiều frame cùng trỏ tới.',
      },
      {
        text: 'Các phần tử Item trong danh sách',
        why: 'List và các Item đều là object trên heap. JIT đôi khi tối ưu (escape analysis) nhưng về mặt ngôn ngữ chúng thuộc heap.',
      },
    ],
  },
  {
    id: 'dev-tools.exception-unwind-order',
    phase: 'dev-tools',
    lesson: 'call-stack',
    kind: 'order',
    prompt:
      'handleOrder → calcTotal → applyDiscount; applyDiscount đọc v.percent với v = null. Không hàm nào của bạn có catch, framework có bộ bắt lỗi. Sắp xếp các sự kiện theo đúng thứ tự.',
    steps: [
      'applyDiscount đọc v.percent, runtime tạo exception và chụp stack trace',
      'Không có catch trong applyDiscount: chạy finally (nếu có) rồi gỡ frame',
      'Không có catch trong calcTotal: gỡ frame, biến total mất theo',
      'Không có catch trong handleOrder: gỡ frame',
      'Bộ bắt lỗi của framework khớp: trả 500 và ghi stack trace vào log',
      'Thread quay lại phục vụ request khác',
    ],
    explain:
      'Stack trace được chụp ngay lúc tạo exception, khi stack còn đầy đủ, nên nó luôn chỉ ra nơi lỗi xảy ra dù sau đó frame bị gỡ hết. Unwind đi từ đỉnh xuống, mỗi frame không có catch thì bị gỡ (finally/defer vẫn chạy). Framework luôn có một lớp bắt lỗi ở tầng dưới nên process sống tiếp; chỉ request đó hỏng.',
  },
  {
    id: 'dev-tools.max-recursion-depth',
    phase: 'dev-tools',
    lesson: 'call-stack',
    kind: 'estimate',
    prompt:
      'Thread Java có stack 1 MB (-Xss1m). Hàm đệ quy duyệt cây của bạn tốn khoảng 160 byte mỗi frame; framework đã dùng sẵn ~20 KB stack trước khi vào hàm. Ước lượng độ sâu đệ quy tối đa trước khi StackOverflowError.',
    answer: 6400,
    unit: 'tầng',
    solution:
      'Còn trống ≈ 1 048 576 − 20 480 ≈ 1 028 000 byte. Chia cho 160 byte/frame ≈ 6 400 tầng. Trong thực tế số này dao động (frame thông dịch lớn hơn frame đã JIT, có biến tạm), nên chỉ dùng như bậc độ lớn: vài nghìn tầng là an toàn, vài chục nghìn thì không. Dữ liệu do người dùng kiểm soát độ sâu thì phải viết bằng vòng lặp hoặc giới hạn độ sâu.',
  },
  {
    id: 'dev-tools.category-path-review',
    phase: 'dev-tools',
    lesson: 'call-stack',
    kind: 'review',
    prompt:
      'Code Spring trả đường dẫn danh mục. Thỉnh thoảng API trả về chuỗi rỗng với status 200 và log không có lỗi gì, CPU của pod nhảy vọt mỗi lần như vậy. Đánh dấu các dòng gây ra vấn đề.',
    lines: [
      'String path(long id) {',
      '    Category c = repo.findById(id);',
      '    if (c.getParentId() == null) return c.getName();',
      '    return path(c.getParentId()) + " > " + c.getName();',
      '}',
      '',
      '@GetMapping("/categories/{id}/path")',
      'String handlePath(@PathVariable long id) {',
      '    try {',
      '        return path(id);',
      '    } catch (Throwable t) {',
      '        return "";',
      '    }',
      '}',
      '',
      '@PutMapping("/categories/{id}/parent")',
      'void move(@PathVariable long id, @RequestParam long parentId) {',
      '    repo.updateParent(id, parentId);',
      '}',
    ],
    bugs: [
      {
        line: 4,
        why: 'Đệ quy theo dữ liệu không có tập visited hay giới hạn độ sâu: gặp vòng cha ↔ con là đệ quy vô hạn tới StackOverflowError (kèm hàng nghìn query DB).',
      },
      {
        line: 11,
        why: 'Bắt cả Throwable (gồm StackOverflowError) rồi trả "" với 200 và không log: lỗi bị nuốt, không ai biết dữ liệu đang hỏng.',
      },
      {
        line: 18,
        why: 'Cập nhật parent mà không kiểm tra parentId có phải chính nó hoặc nằm trong cây con của nó: đây là chỗ tạo ra vòng lặp trong dữ liệu.',
      },
    ],
    explain:
      'Viết path bằng vòng lặp có tập visited và giới hạn độ sâu, trả 422 khi phát hiện vòng; chỉ bắt lỗi cụ thể và luôn log kèm stack trace; trong move kiểm tra parentId không thuộc cây con của id (WITH RECURSIVE, hoặc ltree) trong cùng transaction. Thêm: path gọi DB một lần mỗi tầng, nên nạp cả chuỗi cha bằng một câu WITH RECURSIVE.',
  },
  {
    id: 'dev-tools.stack-vs-heap-explain',
    phase: 'dev-tools',
    lesson: 'call-stack',
    kind: 'open',
    prompt: 'Call stack là gì? Một stack frame chứa gì, vì sao cấp phát trên stack nhanh hơn heap, và khi nào xảy ra stack overflow?',
    answer:
      'Mỗi thread có một vùng stack riêng, kích thước cố định lúc tạo (thread Java 1 MB, main thread Linux 8 MB, goroutine bắt đầu 2 KB và tự lớn). Mỗi lời gọi hàm đẩy một frame chứa tham số, biến cục bộ, địa chỉ trả về và thanh ghi cần khôi phục; return thì gỡ frame và nhảy về địa chỉ trả về. Cấp phát và giải phóng chỉ là dịch con trỏ SP nên gần như miễn phí, không cần GC; object có kích thước động hoặc sống lâu hơn hàm thì nằm trên heap, frame chỉ giữ tham chiếu. Stack overflow xảy ra khi tổng các frame vượt giới hạn, thường do đệ quy quá sâu hoặc không dừng (dữ liệu vòng lặp), hoặc biến cục bộ quá lớn. Stack trace trong log là ảnh chụp stack lúc lỗi: dòng trên cùng là nơi lỗi, các dòng dưới là ai đã gọi.',
    points: [
      'Mỗi thread một stack, kích thước giới hạn',
      'Frame: tham số, biến cục bộ, địa chỉ trả về',
      'Push/pop chỉ là dịch SP nên rất rẻ; object sống lâu nằm trên heap',
      'Overflow do đệ quy sâu/vô hạn hoặc biến cục bộ quá lớn',
      'Stack trace = ảnh chụp stack, đỉnh là nơi lỗi',
    ],
  },
];
