import type { PracticeItem } from './types';

/** Câu luyện tập Redis Cluster (nhóm x39). */
export const ITEMS_X39: PracticeItem[] = [
  /* ================= redis-cluster-slots ================= */
  {
    id: 'data-scale.redis-slots-same-node-crossslot',
    phase: 'data-scale',
    lesson: 'redis-cluster-slots',
    kind: 'predict',
    prompt:
      'Cluster 3 master: A giữ slot 0–5460, B giữ 5461–10922, C giữ 10923–16383. `user:42:profile` ở slot 9133, `product:991` ở slot 9866, cả hai đều trên B. Gửi lệnh dưới đây thẳng tới B. Kết quả?',
    code: '10.0.0.2:6379> MGET user:42:profile product:991',
    options: [
      {
        text: "(error) CROSSSLOT Keys in request don't hash to the same slot",
        correct: true,
        why: 'Redis kiểm "mọi key cùng slot", không kiểm "cùng node". Hai slot đó có thể bị chuyển sang hai node khác nhau bất cứ lúc nào, nên lệnh bị từ chối ngay cả khi hiện tại cùng nằm trên B.',
      },
      {
        text: 'Trả về 2 giá trị, vì B đang giữ cả hai slot',
        why: 'Đây là ngộ nhận hay gặp nhất. Cluster không cho lệnh nhiều key khác slot dù cùng node; code kiểu này chạy được trên staging một master rồi vỡ trên production.',
      },
      {
        text: '(error) MOVED 9866 10.0.0.2:6379',
        why: 'MOVED chỉ xuất hiện khi slot thuộc node khác. Ở đây B giữ cả hai slot; vấn đề là hai slot khác nhau.',
      },
      {
        text: 'Trả giá trị của key đầu, key thứ hai là (nil)',
        why: 'Redis không trả kết quả từng phần cho lệnh vi phạm luật slot: cả lệnh bị từ chối.',
      },
    ],
  },
  {
    id: 'data-scale.redis-slots-lb-moved',
    phase: 'data-scale',
    lesson: 'redis-cluster-slots',
    kind: 'debug',
    prompt:
      'Sau khi chuyển Redis sang cluster 3 master, khoảng 2/3 request đọc cache báo lỗi, 1/3 vẫn thành công, rất ngẫu nhiên. App dùng client Redis thường trỏ tới `redis-lb:6379` (load balancer TCP chia vòng tròn tới 3 node). Log có dòng dưới. Nguyên nhân?',
    code: `ERROR redis: MOVED 9133 10.0.0.2:6379
ERROR redis: MOVED 12984 10.0.0.3:6379`,
    options: [
      {
        text: 'Cluster đang failover nên một phần slot chưa có chủ',
        why: 'Slot không có chủ cho lỗi CLUSTERDOWN, không phải MOVED kèm địa chỉ node đang sống. Và failover không kéo dài liên tục với tỉ lệ ổn định 2/3.',
      },
      {
        text: 'Client không biết slot: LB đẩy lệnh tới node ngẫu nhiên, node không giữ slot trả MOVED và client thường coi đó là lỗi',
        correct: true,
        why: 'Node Redis Cluster không proxy hộ. Với 3 master, mỗi lệnh chỉ có 1/3 cơ hội đúng node. Sửa: dùng client chế độ cluster, nối thẳng các node, cache bảng slot.',
      },
      {
        text: 'Mạng chập chờn giữa LB và các node',
        why: 'Lỗi mạng cho timeout hoặc connection reset. MOVED là câu trả lời hợp lệ từ một node đang chạy tốt.',
      },
      {
        text: 'Thiếu hash tag nên các key không tìm thấy',
        why: 'Hash tag chỉ cần cho lệnh nhiều key. GET một key vẫn chạy bình thường nếu gửi tới đúng node.',
      },
    ],
  },
  {
    id: 'data-scale.redis-slots-hash-tag-rule',
    phase: 'data-scale',
    lesson: 'redis-cluster-slots',
    kind: 'multi',
    prompt:
      '`{user:42}:cart` ở slot 15880. Những key nào CHẮC CHẮN nằm cùng slot với nó (để dùng chung trong MULTI hoặc một script Lua)? Chọn TẤT CẢ.',
    options: [
      {
        text: '{user:42}:profile',
        correct: true,
        why: 'Có tag `{user:42}` không rỗng: chỉ "user:42" được băm, giống hệt `{user:42}:cart`.',
      },
      {
        text: 'user:42',
        correct: true,
        why: 'Không có ngoặc nên băm cả key "user:42", đúng bằng phần được băm của `{user:42}:cart`, nên cùng slot 15880.',
      },
      {
        text: '{user:42}{x}',
        correct: true,
        why: 'Chỉ cặp ngoặc đầu tiên được tính: băm "user:42".',
      },
      {
        text: 'user:{42}:cart',
        why: 'Tag là "42", không phải "user:42": băm ra slot khác (8000).',
      },
      {
        text: '{}user:42',
        why: 'Cặp ngoặc đầu tiên rỗng nên Redis băm cả chuỗi "{}user:42", ra slot khác (14080).',
      },
      {
        text: '{ user:42}',
        why: 'Khoảng trắng là một phần của tag: băm " user:42", khác "user:42".',
      },
    ],
  },
  {
    id: 'data-scale.redis-slots-tag-design',
    phase: 'data-scale',
    lesson: 'redis-cluster-slots',
    kind: 'tradeoff',
    prompt:
      'Hệ thống giỏ hàng trên Redis Cluster 6 master, 8 triệu user. Lúc thanh toán cần một script Lua đọc giỏ hàng, kiểm và trừ số lượng giữ chỗ của chính user đó, ghi dấu đã thanh toán, tất cả nguyên tử. Đặt tên key thế nào?',
    options: [
      {
        text: 'Tag theo loại: {cart}:<id>, {reserve}:<id>, {paid}:<id>',
        why: 'Mỗi loại dồn hết vào một slot: 8 triệu giỏ hàng trên một node, và giỏ với giữ chỗ của cùng user vẫn khác slot nên Lua vẫn CROSSSLOT.',
      },
      {
        text: 'Không tag, app gửi 3 lệnh riêng tới 3 node rồi tự xử lý',
        why: 'Mất tính nguyên tử: hai request thanh toán đồng thời có thể cùng đọc giỏ trước khi ai kịp ghi dấu, dẫn tới trừ giữ chỗ hai lần.',
      },
      {
        text: 'Tag theo user: {user:<id>}:cart, {user:<id>}:reserve, {user:<id>}:paid',
        correct: true,
        why: 'Các key của một user cùng slot nên Lua chạy nguyên tử trên một node; 8 triệu tag khác nhau vẫn rải đều 16384 slot, không tạo node nóng.',
      },
      {
        text: 'Một tag chung {checkout} cho mọi key liên quan thanh toán',
        why: 'Lua chạy được nhưng toàn bộ lưu lượng thanh toán dồn vào một slot trên một node, không thể mở rộng vì slot không bao giờ bị tách.',
      },
    ],
  },
  {
    id: 'data-scale.redis-slots-review-checkout',
    phase: 'data-scale',
    lesson: 'redis-cluster-slots',
    kind: 'review',
    prompt:
      'Review hàm thanh toán chạy trên Redis Cluster (ioredis). Yêu cầu: khoá theo user, đọc giỏ hàng và xoá giữ chỗ trong một script nguyên tử. Đánh dấu các dòng có lỗi.',
    lines: [
      'const redis = new Redis.Cluster([{ host: "10.0.0.1", port: 6379 }, { host: "10.0.0.2", port: 6379 }]);',
      'const cartKey = (uid: number) => `{user:${uid}}:cart`;',
      'const lockKey = (uid: number) => `lock:user:${uid}`;',
      'const CHECKOUT = `',
      "  if redis.call('SET', KEYS[1], ARGV[1], 'NX', 'PX', 5000) == false then return 0 end",
      "  local items = redis.call('HGETALL', KEYS[2])",
      "  redis.call('DEL', 'reserve:' .. ARGV[2])",
      '  return items`;',
      'export async function checkout(uid: number, token: string) {',
      '  await redis.select(1);',
      '  return redis.eval(CHECKOUT, 2, lockKey(uid), cartKey(uid), token, String(uid));',
      '}',
    ],
    bugs: [
      {
        line: 3,
        why: 'Khoá không có hash tag: `lock:user:42` ở slot 12270, giỏ `{user:42}:cart` ở slot 15880. EVAL với hai KEYS khác slot bị CROSSSLOT. Sửa: `{user:${uid}}:lock`.',
      },
      {
        line: 7,
        why: 'Script tự ghép tên key thay vì nhận qua KEYS[]: cluster không kiểm được, `reserve:42` ở slot 6730 (node khác) nên lệnh lỗi. Truyền `{user:${uid}}:reserve` như KEYS[3].',
      },
      {
        line: 10,
        why: 'Redis Cluster chỉ có database 0; SELECT 1 bị từ chối ("SELECT is not allowed in cluster mode").',
      },
    ],
    explain:
      'Mọi key mà script đụng tới phải được khai báo trong KEYS và cùng một slot: đặt cả lock, cart, reserve dưới tag {user:<id>}. Bỏ SELECT. Danh sách seed chỉ có 2 node là bình thường: client tự tải đủ topology.',
  },

  /* ================= redis-cluster-resharding ================= */
  {
    id: 'data-scale.redis-reshard-ask-reply',
    phase: 'data-scale',
    lesson: 'redis-cluster-resharding',
    kind: 'predict',
    prompt:
      'Slot 5543 đang chuyển từ B sang D (B: MIGRATING, D: IMPORTING). Key `cart:3715` đã được MIGRATE sang D. Một client cluster chuẩn gửi `GET cart:3715` tới B theo bảng slot của nó. Điều gì xảy ra?',
    options: [
      {
        text: 'B trả -ASK 5543 10.0.0.4:6379; client gửi ASKING rồi GET tới D, giữ nguyên bảng slot (slot 5543 vẫn → B)',
        correct: true,
        why: 'ASK là chuyển hướng một lần: phần lớn key của slot có thể vẫn ở B, nên client không được sửa bảng slot. ASKING cho phép D phục vụ dù chưa chính thức là chủ slot.',
      },
      {
        text: 'B trả -MOVED 5543 10.0.0.4:6379; client sửa bảng slot thành slot 5543 → D',
        why: 'MOVED chỉ có sau CLUSTER SETSLOT 5543 NODE <D>. Lúc này chủ chính thức vẫn là B.',
      },
      {
        text: 'B trả (nil) vì không còn key đó',
        why: 'Ở slot đang MIGRATING, key không có trên nguồn nghĩa là có thể đã sang đích: B chuyển hướng bằng ASK thay vì trả nil.',
      },
      {
        text: 'B tự chuyển tiếp lệnh sang D và trả kết quả cho client',
        why: 'Redis Cluster không bao giờ proxy lệnh giữa các node; mọi chuyển hướng đều do client thực hiện.',
      },
    ],
  },
  {
    id: 'data-scale.redis-reshard-slot-order',
    phase: 'data-scale',
    lesson: 'redis-cluster-resharding',
    kind: 'order',
    prompt: 'Chuyển slot 5543 từ B (nguồn) sang D (đích) bằng lệnh thủ công, đúng như redis-cli --cluster reshard làm. Xếp theo thứ tự.',
    steps: [
      'Trên D: CLUSTER SETSLOT 5543 IMPORTING <id B>',
      'Trên B: CLUSTER SETSLOT 5543 MIGRATING <id D>',
      'Lặp CLUSTER GETKEYSINSLOT 5543 10 rồi MIGRATE … KEYS … trên B tới khi slot rỗng',
      'Trên D: CLUSTER SETSLOT 5543 NODE <id D>',
      'Trên B rồi các master còn lại: CLUSTER SETSLOT 5543 NODE <id D>',
    ],
    explain:
      'Đích phải sẵn sàng nhận (IMPORTING) trước khi nguồn bắt đầu gửi client sang bằng ASK, nếu không D sẽ MOVED ngược về B. Chỉ chốt chủ mới khi slot trên nguồn đã rỗng. SETSLOT NODE gửi tới đích trước để D tăng config epoch và nhận slot, rồi mới tới nguồn để B bắt đầu trả MOVED.',
  },
  {
    id: 'data-scale.redis-reshard-bigkey-spike',
    phase: 'data-scale',
    lesson: 'redis-cluster-resharding',
    kind: 'debug',
    prompt:
      'Đang reshard 1366 slot từ B sang D lúc 14:20. p99 của toàn hệ thống bình thường 1,2 ms, đúng 14:31:05 nhảy lên 3,9 s trong khoảng 4 giây; mọi request tới các slot của B timeout, A và C không sao. SLOWLOG trên B như dưới. Nguyên nhân gốc?',
    code: `10.0.0.2:6379> SLOWLOG GET 1
1) 1) (integer) 1033
   2) (integer) 1796457605
   3) (integer) 3842117
   4) 1) "MIGRATE" 2) "10.0.0.4" 3) "6379" 4) "" ...`,
    options: [
      {
        text: 'Client không xử lý ASK nên bị vòng chuyển hướng',
        why: 'Vòng ASK/MOVED cho lỗi "too many redirects" ở các key đã chuyển, không làm toàn bộ slot của B timeout cùng lúc, và không để lại MIGRATE 3,8 s trong SLOWLOG.',
      },
      {
        text: 'cluster-node-timeout quá thấp nên B bị failover',
        why: 'Không có dấu hiệu failover (B vẫn là master, SLOWLOG vẫn trên B). Chặn dài mới là nguyên nhân; failover chỉ là hậu quả nếu chặn lâu hơn node timeout.',
      },
      {
        text: 'Lô MIGRATE chứa một big key (vd hash hàng triệu field): MIGRATE chặn B suốt lúc serialize, gửi và chờ D RESTORE xong',
        correct: true,
        why: 'MIGRATE chuyển nguyên key trong một lệnh và Redis đơn luồng: mọi slot của B đứng chờ ~3,8 s. Kiểm bằng --bigkeys/--memkeys hoặc MEMORY USAGE, chia nhỏ key trước khi reshard.',
      },
      {
        text: '--cluster-pipeline 10 quá nhỏ làm reshard chậm',
        why: 'Pipeline nhỏ làm tổng thời gian dài hơn nhưng mỗi lô ngắn hơn; nó không gây một lần chặn 3,8 s. Tăng pipeline còn làm mỗi lần chặn dài hơn.',
      },
    ],
  },
  {
    id: 'data-scale.redis-reshard-ask-vs-moved',
    phase: 'data-scale',
    lesson: 'redis-cluster-resharding',
    kind: 'multi',
    prompt: 'Trong lúc slot 5543 đang chuyển từ B sang D, những nhận định nào ĐÚNG? Chọn TẤT CẢ.',
    options: [
      {
        text: 'Ghi một key MỚI thuộc slot 5543 vào B sẽ nhận ASK và key được tạo ở D',
        correct: true,
        why: 'B không có key đó trong slot đang MIGRATING nên chuyển hướng sang D. Nhờ vậy slot trên B chỉ vơi dần và vòng MIGRATE chắc chắn kết thúc.',
      },
      {
        text: 'MGET hai key cùng slot 5543, một đã sang D, một còn ở B, nhận -TRYAGAIN',
        correct: true,
        why: 'Không node nào có đủ cả hai key; cluster trả TRYAGAIN để client chờ vài ms rồi thử lại.',
      },
      {
        text: 'Gửi GET tới D mà không kèm ASKING thì D trả MOVED về B',
        correct: true,
        why: 'D đang IMPORTING nhưng chưa là chủ slot; chỉ lệnh có cờ ASKING mới được phục vụ, còn lại bị chuyển về chủ chính thức là B.',
      },
      {
        text: 'Nhận ASK thì client nên cập nhật bảng slot sang D để tiết kiệm round-trip',
        why: 'Sai: đó chính là lỗi của client cũ. Key chưa chuyển vẫn ở B; sửa bảng slot theo ASK tạo vòng B ↔ D tới "too many redirects".',
      },
      {
        text: 'Key đã chuyển tồn tại ở cả B và D cho tới khi slot chuyển xong',
        why: 'MIGRATE chỉ xoá bản ở nguồn sau khi đích RESTORE thành công, nhưng xoá ngay trong cùng lệnh; không có giai đoạn hai bản cùng tồn tại.',
      },
    ],
  },
  {
    id: 'data-scale.redis-reshard-review-script',
    phase: 'data-scale',
    lesson: 'redis-cluster-resharding',
    kind: 'review',
    prompt:
      'Một kỹ sư viết script chuyển slot 5543 từ B (10.0.0.2, id b7e90a11) sang D (10.0.0.4, id d29c7b03) thay cho redis-cli --cluster reshard. Đánh dấu các dòng có lỗi.',
    lines: [
      'redis-cli --cluster add-node 10.0.0.4:6379 10.0.0.1:6379',
      'redis-cli -h 10.0.0.2 CLUSTER SETSLOT 5543 MIGRATING d29c7b03',
      'redis-cli -h 10.0.0.4 CLUSTER SETSLOT 5543 IMPORTING b7e90a11',
      'while true; do',
      '  keys=$(redis-cli -h 10.0.0.2 CLUSTER GETKEYSINSLOT 5543 10)',
      '  [ -z "$keys" ] && break',
      '  redis-cli -h 10.0.0.2 MIGRATE 10.0.0.4 6379 "" 3 60000 KEYS $keys',
      'done',
      'redis-cli -h 10.0.0.4 CLUSTER SETSLOT 5543 NODE d29c7b03',
      'redis-cli -h 10.0.0.2 CLUSTER SETSLOT 5543 NODE d29c7b03',
      'redis-cli --cluster check 10.0.0.1:6379',
    ],
    bugs: [
      {
        line: 2,
        why: 'MIGRATING đặt trước IMPORTING: trong khoảng giữa hai lệnh, B gửi ASK sang D nhưng D chưa nhận slot nên trả MOVED về B, client bị vòng chuyển hướng. Phải chạy dòng 3 trước.',
      },
      {
        line: 7,
        why: 'Tham số destination-db là 3, nhưng Redis Cluster chỉ có database 0: MIGRATE báo lỗi và vòng lặp không bao giờ thoát vì key vẫn còn ở B.',
      },
    ],
    explain:
      'Thứ tự đúng: IMPORTING ở đích, MIGRATING ở nguồn, MIGRATE với db 0 tới khi slot rỗng, rồi SETSLOT NODE ở đích, nguồn và các master khác. Trước khi chạy nên kiểm big key trong slot (MEMORY USAGE) và thêm replica cho D.',
  },
  {
    id: 'data-scale.redis-reshard-duration-estimate',
    phase: 'data-scale',
    lesson: 'redis-cluster-resharding',
    kind: 'estimate',
    prompt:
      'Reshard 1366 slot từ B sang D. Mỗi slot có trung bình 348 key, không có big key. redis-cli chuyển lô 10 key (--cluster-pipeline 10); mỗi vòng GETKEYSINSLOT + MIGRATE mất trung bình 2 ms. Bỏ qua thời gian SETSLOT. Toàn bộ mất khoảng bao nhiêu giây?',
    answer: 95,
    unit: 'giây',
    tolerance: 2,
    solution:
      'Tổng key: 1366 × 348 ≈ 475.000. Số lô: 475.000 / 10 ≈ 47.500 (cộng một vòng GETKEYSINSLOT rỗng mỗi slot, không đáng kể). Thời gian: 47.500 × 2 ms ≈ 95 s, tức khoảng một tới hai phút. Một big key duy nhất 290 MB có thể tự nó chặn B tới 4 giây, nhiều hơn mọi lô thường cộng lại trong cùng khoảng thời gian.',
  },
];
