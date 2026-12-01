import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x02). */
export const ITEMS_X02: PracticeItem[] = [
  /* ---------- async-await ---------- */
  {
    id: 'craft.async-three-awaits',
    phase: 'craft',
    lesson: 'async-await',
    kind: 'predict',
    prompt:
      'Handler Node.js gọi ba nguồn độc lập: DB 50 ms, API đối tác 80 ms, Redis 10 ms. Code viết như dưới. Request mất khoảng bao lâu, và thread JS làm gì trong lúc chờ?',
    code: `const orders = await db.query(SQL, [uid]);   // 50 ms
const offers = await partner.getOffers(uid);  // 80 ms
const badge  = await redis.get(\`badge:\${uid}\`); // 10 ms`,
    options: [
      {
        text: 'Khoảng 140 ms; trong lúc chờ, call stack trống và event loop phục vụ request khác',
        correct: true,
        why: 'Ba await nối tiếp cộng dồn độ trễ 50 + 80 + 10. Nhưng mỗi await nhả thread: phần còn lại của hàm được lưu trên heap và chạy tiếp qua microtask khi Promise xong. Muốn ~80 ms phải bắt đầu cả ba rồi Promise.all.',
      },
      {
        text: 'Khoảng 80 ms, vì async/await tự chạy các lời gọi song song',
        why: 'Ngộ nhận phổ biến nhất. Mỗi await chờ Promise xong mới chạy dòng tiếp theo, nên lời gọi thứ hai chỉ được BẮT ĐẦU sau khi lời gọi thứ nhất xong.',
      },
      {
        text: 'Khoảng 140 ms, và thread JS bị chặn suốt 140 ms nên không phục vụ được ai khác',
        why: 'Đúng 140 ms nhưng sai nửa sau: await không chặn thread. Hàm bị cắt tại await, call stack trống, event loop phục vụ request khác trong lúc chờ.',
      },
      {
        text: 'Khoảng 140 ms, mỗi await tạo một thread mới để chờ I/O',
        why: 'Không có thread nào được tạo. Việc chờ do kernel/libuv giữ (epoll); JS vẫn chạy trên một thread duy nhất.',
      },
    ],
  },
  {
    id: 'craft.async-forgot-await-crash',
    phase: 'craft',
    lesson: 'async-await',
    kind: 'debug',
    prompt:
      'Sau khi thêm ghi audit log vào checkout, service Node 20 thỉnh thoảng restart; mỗi lần restart vài request khác nhận 502 từ load balancer. Client gọi checkout luôn nhận 200. Log trước khi chết như dưới. Nguyên nhân gốc là gì?',
    code: `async function checkout(order) {
  await orders.save(order);
  audit.save(order);
  return { ok: true };
}
---
[UnhandledPromiseRejection] error: value too long for type character varying(64)
process exited with code 1`,
    options: [
      {
        text: 'Thiếu try/catch quanh audit.save(order); bọc lại là hết',
        why: 'try/catch chỉ bắt lỗi xảy ra trong lúc khối try đang chạy. audit.save trả Promise ngay rồi khối try kết thúc; lỗi tới sau 40 ms khi checkout đã return, nên catch không bao giờ thấy.',
      },
      {
        text: 'Pool kết nối PostgreSQL bị cạn nên INSERT lỗi và kéo sập process',
        why: 'Thông báo lỗi là 22001 (chuỗi quá dài), không phải timeout lấy kết nối. Process chết vì lỗi không có ai xử lý, không vì pool.',
      },
      {
        text: 'audit.save không được await: Promise reject không có handler, Node ≥15 mặc định coi unhandled rejection là lỗi chết và thoát process',
        correct: true,
        why: 'Floating promise: không await, không .catch. Từ Node 15 chế độ mặc định là --unhandled-rejections=throw. Sửa: await audit.save (lỗi về đúng handler → 500) hoặc ghi outbox trong cùng transaction; bật lint no-floating-promises.',
      },
      {
        text: 'Express không hỗ trợ handler async nên lỗi bị ném ra ngoài',
        why: 'Express 5 xử lý Promise reject của handler; Express 4 cần wrapper. Nhưng ở đây lỗi không đi qua handler vì chẳng ai chờ Promise của audit.save.',
      },
    ],
  },
  {
    id: 'craft.async-loop-limit',
    phase: 'craft',
    lesson: 'async-await',
    kind: 'tradeoff',
    prompt:
      'Trang giỏ hàng gọi partner.price(sku) cho từng sản phẩm (80 ms/lời gọi, tối đa 50 sản phẩm). Đối tác cho tối đa 200 request đồng thời mỗi API key; giờ cao điểm có khoảng 40 giỏ được mở cùng lúc trên toàn hệ thống. Đối tác KHÔNG có API theo lô. Bạn chọn cách nào?',
    options: [
      {
        text: 'Giữ for + await: an toàn cho đối tác vì chỉ một request bay mỗi giỏ',
        why: 'An toàn nhưng giỏ 50 sản phẩm mất 4 giây. Độ trễ tăng tuyến tính theo số sản phẩm.',
      },
      {
        text: 'Promise.all(products.map(...)): 80 ms là nhanh nhất',
        why: '40 giỏ × 50 = 2.000 request đồng thời, gấp 10 lần giới hạn: phần lớn nhận 429, socket và file descriptor phía ta cũng phình ra.',
      },
      {
        text: 'Đẩy từng lời gọi sang worker_threads để chạy song song thật',
        why: 'Việc ở đây là chờ mạng, không phải tính toán. Worker không làm đối tác chịu được nhiều hơn, chỉ thêm chi phí; giới hạn đồng thời mới là vấn đề.',
      },
      {
        text: 'Song song có giới hạn (p-limit/semaphore) khoảng 5 mỗi giỏ, cộng một giới hạn chung cho cả process',
        correct: true,
        why: '200 / 40 giỏ = 5 mỗi giỏ: 50 sản phẩm mất 10 đợt × 80 = 800 ms, không vượt giới hạn đối tác. Giới hạn chung (pLimit dùng chung, agent maxSockets) chặn trường hợp nhiều giỏ hơn dự tính.',
      },
    ],
  },
  {
    id: 'craft.async-blocks-event-loop',
    phase: 'craft',
    lesson: 'async-await',
    kind: 'multi',
    prompt:
      'Service Node.js có p99 tăng vọt mỗi khi có người dùng tải lên file lớn, dù CPU trung bình chỉ 15%. Monitor cho thấy eventLoopDelay p99 = 400 ms. Những đoạn code nào dưới đây CÓ THỂ là thủ phạm chặn event loop?',
    options: [
      {
        text: 'const rows = JSON.parse(body) với body 50 MB',
        correct: true,
        why: 'Parse là việc CPU đồng bộ, không có await ở giữa: vài trăm ms thread bị giữ, mọi request khác chờ.',
      },
      {
        text: 'const hash = bcrypt.hashSync(password, 12)',
        correct: true,
        why: 'Bản sync với cost 12 tốn khoảng 250 ms CPU trên thread chính. Dùng bản async (chạy trên thread pool của libuv) hoặc worker.',
      },
      {
        text: 'const rows = await db.query("SELECT ... LIMIT 50000")',
        why: 'Việc chờ DB không chặn event loop vì await nhả thread. (Tuy vậy parse 50.000 dòng khi kết quả về vẫn tốn CPU, nhưng phần chờ thì không.)',
      },
      {
        text: '/^(a+)+$/.test(userInput) với input dài do người dùng gửi',
        correct: true,
        why: 'Regex backtracking thảm hoạ (ReDoS) có thể chạy hàng giây trên một chuỗi ngắn, hoàn toàn đồng bộ.',
      },
      {
        text: 'await fetch(url) tới một API chậm 2 giây',
        why: 'Request chậm làm chính request đó chậm, nhưng thread được nhả trong 2 giây chờ; các request khác không bị ảnh hưởng.',
      },
    ],
  },
  {
    id: 'craft.async-event-order',
    phase: 'craft',
    lesson: 'async-await',
    kind: 'order',
    prompt:
      'Handler async gọi await db.query(...). Sắp xếp các sự kiện theo đúng thứ tự từ lúc gọi tới lúc dòng sau await chạy.',
    steps: [
      'db.query gửi câu SQL qua socket và trả về một Promise đang pending',
      'await thấy Promise chưa xong: lưu trạng thái hàm lên heap và return, call stack trống',
      'Event loop ngủ trong epoll_wait hoặc phục vụ request khác',
      'Kernel báo socket DB đọc được; callback của driver (macrotask) parse kết quả và resolve Promise',
      'Phần còn lại của hàm được xếp vào hàng microtask',
      'Event loop rút cạn microtask: hàm chạy tiếp từ dòng sau await',
    ],
    explain:
      'await không chặn: hàm bị cắt và return ngay khi gặp Promise pending. Kết quả về qua một callback I/O (macrotask); resolve chỉ xếp phần tiếp theo vào microtask, và event loop chạy hết microtask sau mỗi macrotask, trước khi lấy macrotask kế tiếp (vì vậy Promise.then chạy trước setTimeout(0)).',
  },
  {
    id: 'craft.async-loop-estimate',
    phase: 'craft',
    lesson: 'async-await',
    kind: 'estimate',
    prompt:
      'Một endpoint lấy giá 60 sản phẩm, mỗi lời gọi tới đối tác mất 80 ms, dùng p-limit(8). Mọi lời gọi mất đúng 80 ms. Endpoint mất khoảng bao nhiêu ms (bỏ qua CPU)? Nếu viết for + await thì mất bao nhiêu? Nhập con số cho bản p-limit(8).',
    answer: 640,
    unit: 'ms',
    tolerance: 1.5,
    solution:
      'p-limit(8) cho tối đa 8 lời gọi bay cùng lúc; thời gian đều nhau nên chạy theo đợt: ⌈60 / 8⌉ = 8 đợt × 80 ms = 640 ms. Bản for + await: 60 × 80 = 4.800 ms. Promise.all không giới hạn: 80 ms nhưng 60 request đồng thời mỗi người dùng.',
  },
  {
    id: 'craft.async-await-explain',
    phase: 'craft',
    lesson: 'async-await',
    kind: 'open',
    prompt:
      'Giải thích await hoạt động thế nào và vì sao nó giúp một server Node.js phục vụ nhiều request bằng một thread. Có những trường hợp nào async/await KHÔNG giúp được?',
    answer:
      'Hàm async chạy đồng bộ tới await đầu tiên. Khi gặp Promise chưa xong, await lưu trạng thái hàm (vị trí, biến cục bộ) vào một đối tượng trên heap, đăng ký continuation rồi return; call stack trống nên event loop đi phục vụ việc khác. Khi I/O xong, callback resolve Promise, continuation vào hàng microtask và hàm chạy tiếp. Vì phần lớn thời gian của request là chờ I/O, một thread phục vụ được hàng nghìn request. async/await không giúp khi: các await viết nối tiếp nhau (độ trễ cộng dồn, cần Promise.all hoặc giới hạn song song), việc là tính toán CPU đồng bộ (không có await thì không nhả thread, cần worker), và khi quên await (lỗi mất dấu, việc chưa xong đã trả lời).',
    points: [
      'await cắt hàm thành khúc, lưu trạng thái trên heap, return và nhả thread',
      'Không tạo thread mới; continuation chạy qua microtask khi Promise xong',
      'Throughput tăng vì chờ I/O không giữ thread, nhưng độ trễ một request không tự giảm',
      'Await tuần tự cộng dồn độ trễ: dùng Promise.all hoặc song song có giới hạn',
      'Việc CPU đồng bộ vẫn chặn event loop; quên await làm mất lỗi',
    ],
  },

  /* ---------- serialization ---------- */
  {
    id: 'craft.serial-bigint-js',
    phase: 'craft',
    lesson: 'serialization',
    kind: 'predict',
    prompt:
      'API Go trả đơn hàng với ID kiểu Snowflake. Trình duyệt chạy đoạn dưới. Console in ra gì?',
    code: `// response body: {"id":9007199254740993,"status":"PAID"}
const o = await res.json();
console.log(o.id);`,
    options: [
      {
        text: '9007199254740993',
        why: 'Chữ số trên dây đúng, nhưng JSON.parse đổi mọi number thành float64; 2^53 + 1 không biểu diễn được.',
      },
      {
        text: 'Ném lỗi RangeError vì số vượt Number.MAX_SAFE_INTEGER',
        why: 'JSON.parse không kiểm tra MAX_SAFE_INTEGER. Không lỗi, không cảnh báo: số bị làm tròn lặng lẽ.',
      },
      {
        text: '9007199254740993n (BigInt)',
        why: 'JSON.parse không bao giờ sinh BigInt. Muốn giữ số lớn phải gửi chuỗi hoặc dùng parser riêng như lossless-json.',
      },
      {
        text: '9007199254740992',
        correct: true,
        why: 'float64 có 53 bit cho phần số. Trên 2^53 khoảng cách giữa hai số float liền nhau là 2, nên …993 được làm tròn về …992. Sửa ở server: ghi id dạng chuỗi (Go tag json:"id,string").',
      },
    ],
  },
  {
    id: 'craft.serial-time-offset',
    phase: 'craft',
    lesson: 'serialization',
    kind: 'debug',
    prompt:
      'Khách ở Việt Nam đặt hàng lúc 16:15 nhưng app hiện "Đặt lúc 09:15". Server chạy UTC, API trả như dưới, cột DB là timestamp without time zone. Sửa ở đâu là đúng gốc?',
    code: `{"id":1042,"created_at":"2026-11-30T09:15:00"}
// client
new Date(o.created_at).toLocaleTimeString("vi-VN")  // "09:15:00"`,
    options: [
      {
        text: 'Client cộng 7 giờ trước khi hiển thị',
        why: 'Chỉ đúng cho người ở UTC+7 và chỉ khi server đúng là đang ghi UTC. Người dùng ở múi khác thấy sai, và mọi client đều phải lặp lại mẹo này.',
      },
      {
        text: 'Đổi múi giờ của server và DB sang Asia/Ho_Chi_Minh cho khớp người dùng',
        why: 'Che lỗi cho người Việt Nam nhưng chuỗi vẫn mơ hồ: người dùng ở múi khác vẫn thấy sai, và dữ liệu cũ (đã ghi UTC) giờ bị hiểu lệch.',
      },
      {
        text: 'Server gửi thời điểm có offset theo RFC 3339 ("…T09:15:00Z"), lưu bằng timestamptz/Instant; client chỉ đổi sang giờ địa phương khi hiển thị',
        correct: true,
        why: 'Chuỗi ISO không offset bị new Date() hiểu là giờ ĐỊA PHƯƠNG của máy client. Có Z hoặc +07:00 thì mọi client hiểu cùng một thời điểm. Gốc lỗi là kiểu "không múi giờ" ở server (timestamp, LocalDateTime, DateTime Unspecified).',
      },
    ],
  },
  {
    id: 'craft.serial-money-type',
    phase: 'craft',
    lesson: 'serialization',
    kind: 'tradeoff',
    prompt:
      'Bạn thiết kế field số tiền cho API thanh toán phục vụ cả web (JavaScript) và app mobile, hỗ trợ USD và VND, chỉ cần chính xác tới đơn vị nhỏ nhất của tiền. Chọn biểu diễn nào trên JSON?',
    options: [
      {
        text: '"total": 30.3 (number) và "currency": "USD"',
        why: 'Server cộng bằng float ra 30.299999999999997; dù server dùng decimal, mọi client JSON.parse lại thành float64 rồi tự làm toán.',
      },
      {
        text: '"total_minor": 3030 (số nguyên theo đơn vị nhỏ nhất) và "currency": "USD"; client chia theo số lẻ ISO 4217 chỉ khi hiển thị',
        correct: true,
        why: 'Số nguyên cộng trừ chính xác, an toàn trong JS tới 2^53, không bị nối chuỗi. Số lẻ lấy theo currency (USD 2, VND 0), không viết cứng /100. Đây là cách Stripe, Adyen làm.',
      },
      {
        text: '"total": "30.30 USD" trong một chuỗi',
        why: 'Gộp số và đơn vị vào một chuỗi tự chế buộc client phải parse, dễ sai dấu phân cách (30.30 hay 30,30) và không cộng trừ được an toàn.',
      },
    ],
  },
  {
    id: 'craft.serial-evolve-safe',
    phase: 'craft',
    lesson: 'serialization',
    kind: 'multi',
    prompt:
      'API đơn hàng (JSON) đang được dùng bởi web và app mobile cũ (người dùng chưa cập nhật). Những thay đổi nào dưới đây có thể làm vỡ client cũ?',
    options: [
      {
        text: 'Thêm field mới "coupon" vào response',
        why: 'Thường an toàn: client dễ tính bỏ qua field lạ. (Chỉ vỡ với client cấu hình chặt như Jackson FAIL_ON_UNKNOWN_PROPERTIES, nên vẫn cần biết client của mình.)',
      },
      {
        text: 'Thêm giá trị "PARTIALLY_REFUNDED" vào enum status',
        correct: true,
        why: 'Swift Codable, kotlinx.serialization mặc định ném lỗi khi gặp giá trị enum lạ, làm hỏng decode cả danh sách; web cũ hiện undefined.',
      },
      {
        text: 'Đổi tên "total_minor" thành "amount_minor"',
        correct: true,
        why: 'Với JSON, tên field là hợp đồng. Client cũ đọc undefined → NaN.',
      },
      {
        text: 'Đổi "total_minor" từ số 3030 sang chuỗi "3030"',
        correct: true,
        why: 'Client JS cũ làm o.total_minor + shipping thành nối chuỗi "3030500"; client có kiểu chặt báo lỗi kiểu.',
      },
      {
        text: 'Bắt buộc field mới "delivery_slot" trong body của POST /orders',
        correct: true,
        why: 'App cũ không gửi field này nên nhận 400. Field mới trong request phải tuỳ chọn, có mặc định ở server.',
      },
    ],
  },
  {
    id: 'craft.serial-review-proto',
    phase: 'craft',
    lesson: 'serialization',
    kind: 'review',
    prompt:
      'Review thay đổi file order.proto (đã phát hành, có app mobile cũ đang dùng). Bản trước có enum Status { STATUS_UNSPECIFIED = 0; STATUS_PAID = 1; STATUS_SHIPPED = 2; } và message có: int64 id = 1; double total = 2; string currency = 3; int32 discount = 4; Timestamp created_at = 5; Status status = 6. Đánh dấu các dòng gây lỗi cho client cũ hoặc sai dữ liệu.',
    lines: [
      'syntax = "proto3";',
      'enum Status {',
      '  STATUS_UNSPECIFIED = 0;',
      '  STATUS_PAID = 1;',
      '  STATUS_PARTIALLY_REFUNDED = 2;',
      '}',
      'message Order {',
      '  int64 id = 1 [jstype = JS_STRING];',
      '  int64 total = 2;',
      '  string currency = 3;',
      '  int32 points = 4;',
      '  google.protobuf.Timestamp created_at = 5;',
      '  Status status = 6;',
      '  string coupon = 9;',
      '}',
    ],
    bugs: [
      {
        line: 5,
        why: 'Số 2 vốn là STATUS_SHIPPED: client cũ sẽ hiển thị đơn hoàn tiền một phần thành "Đang giao". Không xoá rồi gán lại số của giá trị enum; giá trị mới dùng số mới (3) và giữ SHIPPED = 2.',
      },
      {
        line: 9,
        why: 'Đổi kiểu field 2 từ double (wire type 1) sang int64 (wire type 0): client cũ coi là field lạ, total thành 0. Phải dùng field số mới (vd total_minor = 10) và reserved 2.',
      },
      {
        line: 11,
        why: 'Dùng lại số 4 của discount đã xoá: client cũ đọc points thành discount, sai tiền lặng lẽ. Phải reserved 4; reserved "discount"; và chọn số mới.',
      },
    ],
    explain:
      'Luật tiến hoá Protobuf: số field (và số của giá trị enum) là hợp đồng vĩnh viễn trên dây. Thêm field mới với số mới (coupon = 9) là an toàn; [jstype = JS_STRING] chỉ đổi kiểu trong code JS sinh ra, không đổi dây. Xoá field thì reserved cả số lẫn tên; đổi kiểu thì thêm field mới. Chạy buf breaking trong CI để bắt các lỗi này tự động.',
  },
  {
    id: 'craft.serial-size-estimate',
    phase: 'craft',
    lesson: 'serialization',
    kind: 'estimate',
    prompt:
      'Một message Protobuf có 3 field: id = 1 (int64, giá trị 1042), currency = 3 (string "USD"), total_minor = 10 (int64, giá trị 3030). Message dài bao nhiêu byte? (Gợi ý: tag là varint của (số field << 3 | wire type); varint 7 bit mỗi byte.)',
    answer: 11,
    unit: 'byte',
    tolerance: 1.25,
    solution:
      'id: tag (1<<3|0) = 08 (1 byte) + varint 1042 = 92 08 (2 byte) → 3 byte. currency: tag (3<<3|2) = 1a + độ dài 03 + "USD" 3 byte → 5 byte. total_minor: tag (10<<3|0) = 80 = 0x50 (1 byte) + varint 3030 = d6 17 (2 byte) → 3 byte. Tổng: 08 92 08 | 1a 03 55 53 44 | 50 d6 17 = 11 byte. JSON tương đương {"id":1042,"currency":"USD","total_minor":3030} khoảng 46 byte.',
  },
  {
    id: 'craft.serial-explain',
    phase: 'craft',
    lesson: 'serialization',
    kind: 'open',
    prompt:
      'Khi thiết kế một JSON API mới cho web và mobile, bạn quy ước kiểu dữ liệu cho ID, số tiền, thời gian và enum như thế nào để tránh lỗi serialization? Và nói thêm một điều cần cấm tuyệt đối khi đọc dữ liệu từ bên ngoài.',
    answer:
      'ID 64 bit gửi dạng chuỗi mờ, vì JavaScript đọc number thành float64 và làm tròn số trên 2^53. Số tiền gửi số nguyên theo đơn vị nhỏ nhất kèm currency ISO 4217 (hoặc decimal dạng chuỗi khi cần phần lẻ nhỏ), không bao giờ dùng float; server tính tổng, client chỉ định dạng khi hiển thị. Thời điểm gửi theo RFC 3339 có offset (Z), lưu bằng timestamptz/Instant; ngày thuần gửi "YYYY-MM-DD" và client không đổi sang Date. Enum gửi tên dạng chuỗi, client luôn có nhánh unknown, và server coi việc thêm giá trị là thay đổi có rủi ro. Tiến hoá API theo expand–contract, không đổi tên/kiểu field đã phát hành, field mới trong request phải tuỳ chọn. Không bao giờ deserialize kiểu tuỳ ý từ input (Java ObjectInputStream, pickle, BinaryFormatter, Jackson default typing) vì dẫn tới RCE.',
    points: [
      'ID int64 gửi dạng chuỗi vì JS chỉ chính xác tới 2^53',
      'Tiền: số nguyên đơn vị nhỏ nhất + currency hoặc decimal chuỗi, không float',
      'Thời gian: RFC 3339 có offset, lưu UTC; ngày thuần giữ dạng ngày',
      'Enum gửi tên, client có nhánh unknown; không đổi tên/kiểu field đã phát hành',
      'Cấm deserialize kiểu tuỳ ý (ObjectInputStream, pickle…) với input ngoài',
    ],
  },
];
