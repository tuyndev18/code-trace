import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x19). */
export const ITEMS_X19: PracticeItem[] = [
  /* ================= api-versioning (Middle, api-advanced) ================= */
  {
    id: 'api-advanced.versioning-enum-crash',
    phase: 'api-advanced',
    lesson: 'api-versioning',
    kind: 'debug',
    prompt:
      'Sau khi deploy luồng hoàn tiền (thêm giá trị REFUNDING cho trường status), tỉ lệ 5xx của API không đổi, nhưng crash-free sessions của app 3.0 tụt từ 99.6% xuống 97.1%. App 3.2 không bị gì. Nguyên nhân hợp lý nhất?',
    code: `// App 3.0 (Kotlin)
val json = Json { ignoreUnknownKeys = true }
enum class Status { PAID, SHIPPED, CANCELLED }

// Crashlytics, app 3.0:
SerializationException: Status does not contain element with name 'REFUNDING'`,
    options: [
      {
        text: 'Server trả JSON lỗi với các đơn REFUNDING, nhưng lỗi bị nuốt nên không thành 5xx',
        why: 'Server trả 200 với JSON hợp lệ; nếu là lỗi server thì App 3.2 cũng phải bị. Stack trace nằm ở phía client khi decode.',
      },
      {
        text: 'ignoreUnknownKeys chỉ bỏ qua key lạ, không bỏ qua giá trị enum lạ; enum đóng của 3.0 ném lỗi khi gặp REFUNDING, làm hỏng cả response',
        correct: true,
        why: 'Thêm giá trị enum là "cộng thêm" về schema nhưng phá vỡ client coi enum là tập đóng. App 3.2 sống vì có UNKNOWN + coerceInputValues. Sửa phía server: ánh xạ REFUNDING về giá trị cũ ở /v1 hoặc chỉ trả giá trị mới ở /v2.',
      },
      {
        text: 'App 3.0 chưa cập nhật OpenAPI mới nên gửi request sai định dạng',
        why: 'Request không đổi gì. Vấn đề nằm ở response mà 3.0 không đọc được.',
      },
      {
        text: 'Cần bật ignoreUnknownKeys cho App 3.0 là xong',
        why: 'App 3.0 đã bật rồi, và nó không ảnh hưởng tới giá trị enum. Hơn nữa không thể sửa app đã cài trên máy người dùng: server phải thích nghi.',
      },
    ],
  },
  {
    id: 'api-advanced.versioning-safe-changes',
    phase: 'api-advanced',
    lesson: 'api-versioning',
    kind: 'multi',
    prompt:
      'API công khai đang có client mobile bạn không kiểm soát, một số client dùng bộ parse nghiêm ngặt (key lạ là lỗi). Những thay đổi nào có thể làm trực tiếp trên /v1 mà KHÔNG vỡ client nào?',
    options: [
      {
        text: 'Cho phép request POST /v1/orders nhận thêm trường tuỳ chọn giftNote',
        correct: true,
        why: 'Phía request, server kiểm soát cách đọc. Trường tuỳ chọn mới không bắt client cũ gửi gì thêm.',
      },
      {
        text: 'Thêm trường discount vào response GET /v1/orders/{id}',
        why: 'Với client nghiêm ngặt, key lạ là lỗi parse. "Thêm trường là an toàn" chỉ đúng khi mọi client đọc khoan dung.',
      },
      {
        text: 'Thêm endpoint mới GET /v1/orders/{id}/timeline',
        correct: true,
        why: 'Client cũ không gọi endpoint mới, nên không có gì để vỡ.',
      },
      {
        text: 'Đổi price từ "VND gồm VAT" sang "VND chưa VAT", giữ nguyên tên và kiểu',
        why: 'Thay đổi ngữ nghĩa: không client nào lỗi nhưng mọi client hiển thị sai. Đây là loại phá vỡ nguy hiểm nhất vì không công cụ nào báo.',
      },
      {
        text: 'Server chấp nhận thêm giá trị sortBy=popularity trong query (các giá trị cũ vẫn chạy)',
        correct: true,
        why: 'Mở rộng tập giá trị đầu vào là an toàn: request cũ vẫn hợp lệ y như trước.',
      },
      {
        text: 'Bỏ trường name khỏi response vì app mới đã chuyển sang fullName',
        why: 'App cũ vẫn đọc name. Chỉ được xoá (contract) khi số liệu theo phiên bản app cho thấy không còn ai cần nó.',
      },
    ],
  },
  {
    id: 'api-advanced.versioning-review-v1-handler',
    phase: 'api-advanced',
    lesson: 'api-versioning',
    kind: 'review',
    prompt: 'Đoạn code Node.js này thêm /v2 và khai tử /v1. Chọn những dòng có lỗi.',
    lines: [
      'const toV1 = (o: Order) => ({',
      '  id: o.id,',
      '  name: o.recipient,',
      '  price: o.priceExVat,',
      '  status: o.status,',
      '});',
      'const toV2 = (o: Order) => ({ id: o.id, fullName: o.recipient,',
      '  price: o.priceInclVat.toFixed(2), status: o.status });',
      'app.get("/v1/orders/:id", async (req, res) => {',
      '  res.set("Sunset", "Mon, 01 Mar 2027 00:00:00 GMT");',
      '  res.json(toV1(await orders.get(req.params.id)));',
      '});',
      'app.get("/v2/orders/:id", async (req, res) =>',
      '  res.json(toV2(await orders.get(req.params.id))));',
      'app.post("/v1/orders", async (req, res) => {',
      '  if (!req.body.addressId) return res.status(400).json({ error: "addressId is required" });',
      '  res.status(201).json(toV1(await orders.create(req.user.id, req.body)));',
      '});',
    ],
    bugs: [
      { line: 4, why: 'v1 trước đây trả giá gồm VAT. Đổi sang priceExVat là thay đổi ngữ nghĩa trên version đã đóng băng: mọi client cũ hiển thị sai giá mà không lỗi.' },
      { line: 5, why: 'Model mới có REFUNDING. Trả thẳng o.status ra v1 sẽ đưa giá trị lạ tới client có enum đóng; phải ánh xạ về tập giá trị cũ (vd. CANCELLED).' },
      { line: 16, why: 'Bắt buộc addressId trên /v1 phá vỡ các bản app chưa gửi trường này (400, không đặt hàng được). Ở v1 phải tuỳ chọn và điền địa chỉ mặc định.' },
    ],
    explain:
      'v1 là hợp đồng đóng băng: DTO v1 phải ánh xạ ngược từ model mới về đúng tên, kiểu, nghĩa và tập giá trị cũ; request v1 vẫn đọc khoan dung. Chỉ v2 mang hình dạng mới. Thêm cả header Deprecation và metric theo X-App-Version để biết khi nào được tắt v1.',
  },
  {
    id: 'api-advanced.versioning-sunset-order',
    phase: 'api-advanced',
    lesson: 'api-versioning',
    kind: 'order',
    prompt: 'Sắp xếp quy trình khai tử /v1 sau khi đã có /v2 cho app mobile.',
    steps: [
      'Phát hành bản app mới gọi /v2, /v1 vẫn chạy và đóng băng',
      'Gắn header Deprecation, Sunset và Link successor-version cho mọi response /v1',
      'Đo lưu lượng /v1 theo phiên bản app, thông báo cho người dùng và đối tác',
      'Đặt minSupportedVersion để ép các bản cũ cập nhật',
      'Brownout: tắt /v1 thử vài giờ để lộ diện những ai còn gọi',
      'Ngày Sunset: /v1 trả 410 Gone, sau đó xoá DTO và route v1',
    ],
    explain:
      'Phải có đường đi mới (app gọi /v2) trước khi báo khai tử; phải báo và đo trước khi ép; ép cập nhật để kéo đuôi dài xuống; brownout là bài thử có đường lui; chỉ tắt và xoá code khi số liệu cho phép.',
  },
  {
    id: 'api-advanced.versioning-long-tail-estimate',
    phase: 'api-advanced',
    lesson: 'api-versioning',
    kind: 'estimate',
    prompt:
      'App 2.8 chiếm 15% lưu lượng /v1. Người dùng 2.8 gần như không cập nhật: mỗi tuần chỉ 2% trong số còn lại tự lên bản mới. Nếu không ép cập nhật, sau khoảng bao nhiêu tuần lưu lượng của 2.8 mới xuống dưới 1% tổng lưu lượng ban đầu?',
    answer: 134,
    unit: 'tuần',
    tolerance: 1.5,
    solution:
      'Cần 15% × 0.98^w < 1% → 0.98^w < 1/15 ≈ 0.0667 → w > ln(0.0667) / ln(0.98) ≈ (−2.708) / (−0.0202) ≈ 134 tuần, tức hơn 2,5 năm. Đó là lý do chờ tự nhiên không bao giờ xong: cần minSupportedVersion hoặc chấp nhận một ngày Sunset có chủ đích.',
  },
  {
    id: 'api-advanced.versioning-pact-blindspots',
    phase: 'api-advanced',
    lesson: 'api-versioning',
    kind: 'multi',
    prompt:
      'Team đã có Pact (consumer-driven contract test) chạy trong CI và can-i-deploy chặn deploy khi pact fail. Thay đổi nào sau đây có thể vẫn lọt qua CI dù làm vỡ client thật?',
    options: [
      {
        text: 'Thêm trường mới vào response, trong khi một bản app dùng parser nghiêm ngặt với key lạ',
        correct: true,
        why: 'Pact mặc định cho phép trường thừa (giả định tolerant reader), nên verify vẫn pass.',
      },
      {
        text: 'Đổi tên trường mà consumer có ghi trong pact',
        why: 'Response thiếu trường consumer cần, provider verification fail, deploy bị chặn. Đây đúng là việc Pact làm tốt.',
      },
      {
        text: 'Đổi đơn vị của trường amount từ đồng sang nghìn đồng',
        correct: true,
        why: 'Kiểu và tên y hệt, type matcher vẫn khớp. Pact mù với ngữ nghĩa.',
      },
      {
        text: 'Thêm giá trị enum mới mà không provider state nào trả về giá trị đó',
        correct: true,
        why: 'Pact chỉ kiểm tra response sinh ra từ các provider state có sẵn. Không state nào sinh REFUNDING thì không có gì để fail.',
      },
      {
        text: 'Đổi kiểu price từ số sang chuỗi',
        why: 'Type matcher của consumer yêu cầu số, verify fail và chặn deploy.',
      },
    ],
  },
  {
    id: 'api-advanced.versioning-url-vs-date',
    phase: 'api-advanced',
    lesson: 'api-versioning',
    kind: 'tradeoff',
    prompt:
      'Bạn xây API thanh toán cho hàng nghìn doanh nghiệp tích hợp, mỗi bên nâng cấp theo tiến độ riêng, và team muốn ra thay đổi nhỏ hằng tháng mà không bắt ai chuyển cả "v2". Cách version nào phù hợp nhất?',
    options: [
      {
        text: 'Version trong URL (/v1, /v2), mỗi năm ra một bản lớn gom mọi thay đổi',
        why: 'Đơn giản và phổ biến, nhưng gom thay đổi thành đợt lớn khiến mỗi lần nâng cấp là một dự án cho đối tác; thay đổi nhỏ hằng tháng phải chờ.',
      },
      {
        text: 'Không version, chỉ thay đổi cộng thêm',
        why: 'Tốt khi làm được, nhưng sớm muộn cũng có thay đổi phá vỡ thật sự; không có cơ chế version thì không có đường thoát.',
      },
      {
        text: 'Version theo ngày ghim theo tài khoản (kiểu Stripe-Version), server giữ chuỗi bộ chuyển đổi về hình dạng cũ',
        correct: true,
        why: 'Mỗi đối tác ở yên trên ngày họ bắt đầu, chủ động nâng từng bước nhỏ khi sẵn sàng. Cái giá là server phải duy trì các bộ chuyển đổi response qua từng phiên bản.',
      },
    ],
  },
  {
    id: 'api-advanced.versioning-open-strategy',
    phase: 'api-advanced',
    lesson: 'api-versioning',
    kind: 'open',
    prompt:
      'Bạn cần đổi trường price của API đơn hàng từ số nguyên VND sang một object {amount: "129600.00", currency: "VND"} để hỗ trợ đa tiền tệ. Có app mobile 3 phiên bản đang chạy. Trình bày kế hoạch.',
    answer:
      'Đây là thay đổi phá vỡ (đổi kiểu) nên không sửa tại chỗ. Ưu tiên cộng thêm: giữ price số nguyên như cũ, thêm trường mới (vd. money) cạnh nó; nếu có bản app parse nghiêm ngặt với key lạ thì phải đóng băng hình dạng cũ bằng /v2 hoặc chọn DTO theo phiên bản app. Logic chỉ một bản, mỗi version là một DTO ánh xạ từ model decimal. Phát hành app mới đọc trường mới, gắn Deprecation/Sunset cho hình dạng cũ, đo lưu lượng theo X-App-Version, ép cập nhật bằng minSupportedVersion khi đuôi dài đứng yên, brownout rồi mới xoá. Trước deploy chạy oasdiff và Pact trong CI, deploy canary với alert theo phiên bản app.',
    points: [
      'Nhận ra đổi kiểu là phá vỡ, không sửa tại chỗ',
      'Expand: thêm trường mới cạnh trường cũ, hoặc /v2 nếu có client nghiêm ngặt',
      'Một service, nhiều DTO ánh xạ ngược từ model mới',
      'Đo lưu lượng theo phiên bản app, Deprecation/Sunset, ép cập nhật trước khi xoá',
      'Kiểm tra trong CI (oasdiff, Pact) và canary theo phiên bản',
    ],
  },

  /* ================= sse-long-polling (Junior, api) ================= */
  {
    id: 'api.sse-nginx-buffering',
    phase: 'api',
    lesson: 'sse-long-polling',
    kind: 'debug',
    prompt:
      'Endpoint SSE chạy tốt khi gọi thẳng app ở localhost:8080: curl -N thấy từng sự kiện ngay. Lên staging qua Nginx thì trình duyệt mở kết nối thành công (200, text/event-stream) nhưng sự kiện tới theo cục, có khi vài phút mới thấy một loạt. Nguyên nhân khả dĩ nhất?',
    options: [
      {
        text: 'Trình duyệt giới hạn 6 kết nối mỗi domain',
        why: 'Giới hạn đó làm request treo hẳn, không làm sự kiện tới theo cục trên một kết nối đã mở.',
      },
      {
        text: 'Load balancer cắt kết nối vì idle timeout',
        why: 'Bị cắt thì EventSource báo lỗi và nối lại, sự kiện không "dồn cục". Dấu hiệu ở đây là dữ liệu bị giữ lại rồi xả ra.',
      },
      {
        text: 'Nginx đang bật proxy_buffering (mặc định), gom response của app vào buffer rồi mới gửi; cần X-Accel-Buffering: no hoặc proxy_buffering off',
        correct: true,
        why: 'App đã flush nhưng Nginx giữ dữ liệu trong buffer vài KB. Local không có Nginx nên không thấy. Nén (gzip) cho text/event-stream cũng gây hiện tượng tương tự.',
      },
      {
        text: 'Server quên gửi dòng trống sau mỗi sự kiện',
        why: 'Thiếu dòng trống thì sự kiện không bao giờ được phát, kể cả khi gọi thẳng localhost. Ở đây localhost chạy đúng.',
      },
    ],
  },
  {
    id: 'api.sse-long-poll-gap',
    phase: 'api',
    lesson: 'sse-long-polling',
    kind: 'predict',
    prompt:
      'Long polling tự viết: client gọi GET /orders/1042/wait, server giữ request tới khi có sự kiện tiếp theo (không có tham số since). Sự kiện A tới lúc 241.0 s, sự kiện B tới lúc 241.2 s. Client nhận A lúc 241.05 s, xử lý 0.2 s rồi gửi request mới, tới server lúc 241.3 s. Chuyện gì xảy ra với B?',
    options: [
      {
        text: 'B được trả ngay khi request mới tới, trễ khoảng 0.15 s',
        why: 'Chỉ đúng khi request mang con trỏ since và server lưu sự kiện để trả bù. Endpoint /wait chỉ đợi sự kiện tiếp theo.',
      },
      {
        text: 'B gộp chung vào response của A',
        why: 'Response của A đã gửi lúc 241.0 s, trước khi B xảy ra.',
      },
      {
        text: 'Server trả lỗi 409 vì có hai sự kiện gần nhau',
        why: 'Không có cơ chế nào như vậy; server đơn giản là không biết B cần gửi cho ai.',
      },
      {
        text: 'B mất hẳn: lúc B xảy ra không có request nào đang treo, và request mới chỉ đợi sự kiện sau B',
        correct: true,
        why: 'Đây là khe hở giữa hai request của long polling. Sửa: sự kiện có id tăng dần, client gửi since=<id cuối>, server trả mọi sự kiện mới hơn ngay lập tức.',
      },
    ],
  },
  {
    id: 'api.sse-reconnect-facts',
    phase: 'api',
    lesson: 'sse-long-polling',
    kind: 'multi',
    prompt: 'Những phát biểu nào về EventSource / Server-Sent Events là ĐÚNG?',
    options: [
      {
        text: 'Khi mất mạng, trình duyệt tự nối lại và gửi header Last-Event-ID với id cuối cùng đã nhận',
        correct: true,
        why: 'Đây là tính năng có sẵn; server chỉ cần gửi dòng id: và biết phát bù theo header đó.',
      },
      {
        text: 'Nếu server trả 502 khi đang deploy, EventSource vẫn tự thử lại mãi mãi',
        why: 'Sai: response không phải 200 (hoặc sai Content-Type) làm EventSource chuyển sang CLOSED và dừng hẳn. Client phải tự tạo kết nối mới.',
      },
      {
        text: 'Dòng bắt đầu bằng dấu ":" là comment, client bỏ qua; hay dùng để gửi ping giữ kết nối',
        correct: true,
        why: 'Ping kiểu ": ping" giữ kết nối qua LB/proxy có idle timeout mà không kích hoạt handler nào.',
      },
      {
        text: 'Có thể đặt header Authorization: Bearer khi tạo new EventSource(url)',
        why: 'Sai: EventSource không cho đặt header tuỳ ý. Dùng cookie hoặc đọc stream bằng fetch().',
      },
      {
        text: 'SSE chở được dữ liệu nhị phân và cho client gửi dữ liệu lên trên cùng kết nối',
        why: 'Sai: SSE chỉ chở văn bản UTF-8, một chiều server → client. Cần hai chiều hoặc nhị phân thì dùng WebSocket.',
      },
      {
        text: 'Server gửi dòng retry: 5000 để bảo trình duyệt chờ 5 giây trước khi nối lại',
        correct: true,
        why: 'Giá trị retry tính bằng mili giây và được trình duyệt ghi nhớ cho các lần nối lại.',
      },
    ],
  },
  {
    id: 'api.sse-polling-load-estimate',
    phase: 'api',
    lesson: 'sse-long-polling',
    kind: 'estimate',
    prompt:
      'Trang theo dõi đơn hàng dùng short polling 2 giây một lần. Giờ cao điểm có 30.000 khách mở trang cùng lúc. API nhận khoảng bao nhiêu request/giây chỉ từ trang này?',
    answer: 15000,
    unit: 'req/s',
    solution:
      'Mỗi khách gửi 1 request mỗi 2 s = 0.5 req/s. 30.000 × 0.5 = 15.000 req/s, gần như tất cả trả về rỗng vì trạng thái đơn chỉ đổi vài phút một lần. Với SSE con số này gần 0 (chỉ có kết nối mở và sự kiện thật); cái giá chuyển thành 30.000 kết nối mở cần server bất đồng bộ.',
  },
  {
    id: 'api.sse-review-handler',
    phase: 'api',
    lesson: 'sse-long-polling',
    kind: 'review',
    prompt: 'Endpoint SSE viết bằng Express. Chọn những dòng gây lỗi khi chạy thật (sau Nginx, nhiều instance, mạng chập chờn).',
    lines: [
      'app.use(compression());',
      'app.get("/orders/:id/stream", async (req, res) => {',
      '  res.writeHead(200, {',
      '    "Content-Type": "text/event-stream",',
      '    "Cache-Control": "no-cache",',
      '  });',
      '  const send = (e) => res.write(`event: status\\ndata: ${JSON.stringify(e)}\\n\\n`);',
      '  for (const e of await history.since(req.params.id, req.get("Last-Event-ID"))) send(e);',
      '  const sub = redis.duplicate();',
      '  await sub.subscribe(`order:${req.params.id}`);',
      '  sub.on("message", (_ch, msg) => send(JSON.parse(msg)));',
      '  req.on("close", () => sub.quit());',
      '});',
    ],
    bugs: [
      { line: 1, why: 'Middleware nén gom dữ liệu theo khối trước khi gửi, làm sự kiện bị giữ lại. Tắt nén cho route SSE.' },
      { line: 7, why: 'Không gửi dòng id:, nên trình duyệt không có Last-Event-ID khi nối lại; dòng 8 không bao giờ nhận được con trỏ và sự kiện lúc mất mạng bị mất.' },
      { line: 8, why: 'Đọc lịch sử trước rồi mới đăng ký pub/sub: sự kiện xảy ra giữa hai bước bị lọt. Phải đăng ký trước, phát bù sau và bỏ trùng theo id.' },
    ],
    explain:
      'Sửa: bỏ compression cho route này (và gửi X-Accel-Buffering: no cho Nginx), mỗi sự kiện có id: tăng dần, subscribe trước rồi đọc lịch sử theo Last-Event-ID, bỏ bản trùng theo id, thêm ": ping" mỗi 15 s để qua idle timeout của load balancer.',
  },
  {
    id: 'api.sse-choose-technique',
    phase: 'api',
    lesson: 'sse-long-polling',
    kind: 'tradeoff',
    prompt:
      'Trang theo dõi đơn hàng: server cần báo thay đổi trạng thái (vài phút một lần) xuống trình duyệt; trình duyệt không cần gửi gì lên ngoài các request API bình thường. Hạ tầng có Nginx và hỗ trợ HTTP/2. Chọn cách nào?',
    options: [
      {
        text: 'WebSocket, vì nó nhanh nhất và hai chiều',
        why: 'Hai chiều là thừa ở đây; phải tự viết nối lại, phát bù và xử lý Upgrade qua proxy. Không có lợi gì thêm so với SSE cho luồng một chiều.',
      },
      {
        text: 'Server-Sent Events: một kết nối HTTP, tự nối lại, có Last-Event-ID để phát bù, đi qua HTTP/2 không lo giới hạn 6 kết nối',
        correct: true,
        why: 'Đúng hình dạng bài toán: đẩy một chiều, ít sự kiện. Nhớ tắt buffering ở Nginx, gửi ping, gửi id: cho từng sự kiện.',
      },
      {
        text: 'Short polling mỗi 1 giây cho độ trễ thấp',
        why: 'Mỗi khách 1 req/s, gần như tất cả rỗng; độ trễ vẫn khoảng 0.5 s. Tốn kém khi số khách lớn.',
      },
    ],
  },
  {
    id: 'api.sse-open-compare',
    phase: 'api',
    lesson: 'sse-long-polling',
    kind: 'open',
    prompt: 'So sánh short polling, long polling và Server-Sent Events. Khi chạy SSE trên production cần lưu ý gì?',
    answer:
      'Short polling hỏi định kỳ: đơn giản, không giữ kết nối, nhưng số request tỉ lệ với thời gian và trễ trung bình khoảng nửa chu kỳ. Long polling để server giữ request tới khi có sự kiện hoặc hết hạn (nhỏ hơn idle timeout), trễ thấp, nhưng có khe hở giữa hai request nên cần con trỏ since. SSE là một response HTTP không kết thúc, server ghi id/event/data rồi flush; trình duyệt tự nối lại và gửi Last-Event-ID; chỉ một chiều, chỉ văn bản. Production: tắt buffering/nén ở proxy, gửi ping định kỳ để qua idle timeout của LB, dùng HTTP/2 để tránh giới hạn 6 kết nối, server bất đồng bộ vì mỗi khách giữ một kết nối, và nhiều instance thì cần pub/sub cộng lịch sử sự kiện để phát bù.',
    points: [
      'Polling: chi phí theo thời gian, trễ ≈ nửa chu kỳ',
      'Long polling: trễ thấp nhưng có khe hở, cần con trỏ since',
      'SSE: một kết nối, flush từng sự kiện, tự nối lại với Last-Event-ID',
      'Proxy buffering, ping qua idle timeout, HTTP/2',
      'Server bất đồng bộ và pub/sub giữa các instance',
    ],
  },
];
