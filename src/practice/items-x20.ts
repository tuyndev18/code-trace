import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x20). */
export const ITEMS_X20: PracticeItem[] = [
  /* ================= data: redis-data-structures ================= */
  {
    id: 'data.redis-get-set-lost-update',
    phase: 'data',
    lesson: 'redis-data-structures',
    kind: 'predict',
    prompt:
      'Bộ đếm lượt xem viết như dưới, chạy trên 4 app server sau load balancer. Bài viết đang có 1.000 lượt; trong 1 giây có 500 lượt xem mới, nhiều request rơi vào cùng một mili giây. Sau giây đó key có giá trị bao nhiêu?',
    code: `const n = Number(await redis.get("views:post:7"));
await redis.set("views:post:7", n + 1);`,
    options: [
      {
        text: 'Đúng 1.500, vì Redis chạy lệnh trên một thread nên không có race condition',
        why: 'Ngộ nhận phổ biến: từng LỆNH là nguyên tử, còn cặp GET → cộng trong app → SET là hai lệnh, lệnh của server khác chen vào giữa được.',
      },
      {
        text: 'Nhỏ hơn 1.500: hai request cùng GET một giá trị rồi cùng SET giá trị+1, một lượt bị ghi đè',
        correct: true,
        why: 'Lost update. Sửa bằng INCR views:post:7: đọc, cộng, ghi trong một lệnh trên server, không cần khoá.',
      },
      {
        text: 'Lớn hơn 1.500, vì mỗi server có thể cộng nhiều lần cho cùng một lượt xem',
        why: 'Mỗi request chỉ cộng 1 lần. Lỗi ở đây là các lần ghi đè nhau làm MẤT lượt, không làm thừa.',
      },
      {
        text: 'Redis báo lỗi WRONGTYPE vì value là chuỗi chứ không phải số',
        why: 'GET/SET làm việc với string bình thường; WRONGTYPE chỉ xảy ra khi dùng lệnh của kiểu khác (vd HINCRBY lên một key string).',
      },
    ],
  },
  {
    id: 'data.redis-keys-night-spike',
    phase: 'data',
    lesson: 'redis-data-structures',
    kind: 'debug',
    prompt:
      'Mỗi đêm lúc 03:00, API báo hàng loạt lỗi "redis: i/o timeout" trong khoảng 3 giây rồi tự hết. Redis có 14 triệu key, CPU trung bình 15%, không thiếu RAM. Bạn xem SLOWLOG như dưới. Nguyên nhân và cách sửa đúng nhất?',
    code: `127.0.0.1:6379> SLOWLOG GET 1
1) 1) (integer) 8841
   2) (integer) 1764471600     # 03:00:00
   3) (integer) 3120544        # micro giây
   4) 1) "KEYS"
      2) "cache:product:*"`,
    options: [
      {
        text: 'Redis thiếu CPU lúc 03:00; nâng cấp lên máy nhiều core hơn',
        why: 'Redis chạy lệnh trên một main thread, thêm core không giúp một lệnh chạy nhanh hơn. CPU trung bình 15% cũng cho thấy không thiếu tài nguyên.',
      },
      {
        text: 'Mạng chập chờn lúc chạy backup; tăng timeout của client lên 10 giây',
        why: 'SLOWLOG đo thời gian chạy lệnh BÊN TRONG Redis (3,1 s), không gồm mạng. Tăng timeout chỉ làm request treo lâu hơn.',
      },
      {
        text: 'Job dọn cache gọi KEYS duyệt cả 14 triệu key trong một lệnh, chặn main thread 3,1 s; đổi sang SCAN MATCH … COUNT 1000 và xoá bằng UNLINK',
        correct: true,
        why: 'KEYS là O(N) trên toàn keyspace và không thể ngắt giữa chừng; mọi lệnh khác xếp hàng phía sau. SCAN chia thành hàng nghìn lượt nhỏ để lệnh của người dùng chen vào giữa. Tốt hơn nữa: đặt TTL hoặc version trong tên key để khỏi phải xoá theo pattern.',
      },
    ],
  },
  {
    id: 'data.redis-cart-type',
    phase: 'data',
    lesson: 'redis-data-structures',
    kind: 'tradeoff',
    prompt:
      'Giỏ hàng lưu trong Redis, khách thường mở shop trên 2 thiết bị cùng lúc. Thao tác chính: thêm/bớt số lượng một món, xoá một món, hiện cả giỏ (thường dưới 30 món), giỏ bỏ quên 30 ngày thì xoá. Chọn cách lưu nào?',
    options: [
      {
        text: 'Một key string chứa JSON cả giỏ; GET, sửa trong app, SET lại kèm EX 2592000',
        why: 'Hai thiết bị cùng GET rồi cùng SET cả chuỗi thì bản ghi sau đè bản trước, mất món. Mỗi lần đổi một món còn phải gửi lại cả giỏ.',
      },
      {
        text: 'Mỗi món một key string riêng: cart:42:ao, cart:42:giay',
        why: 'Muốn hiện cả giỏ phải tìm key theo pattern (KEYS/SCAN), và mỗi key phải tự quản TTL riêng. Rất khó gom và dọn.',
      },
      {
        text: 'List: RPUSH cart:42 mỗi lần thêm một món',
        why: 'List không tra theo mã sản phẩm được: đổi số lượng hay xoá một món phải duyệt O(N) và dễ sinh phần tử trùng.',
      },
      {
        text: 'Hash cart:42 với field = mã sản phẩm, value = số lượng; HINCRBY/HDEL/HGETALL, EXPIRE cho cả key',
        correct: true,
        why: 'Mỗi lệnh chỉ sửa một field và nguyên tử, nên hai thiết bị sửa hai món khác nhau không đè nhau. HGETALL trên giỏ nhỏ rất rẻ; TTL đặt cho cả key.',
      },
    ],
  },
  {
    id: 'data.redis-restart-rdb-queue',
    phase: 'data',
    lesson: 'redis-data-structures',
    kind: 'predict',
    prompt:
      'Hàng đợi email dùng list Redis (LPUSH / BRPOP), Redis chạy cấu hình mặc định: RDB "save 3600 1 300 100 60 10000", AOF tắt. Lúc 10:04 Redis bị OOM kill rồi tự khởi động lại; ảnh chụp RDB cuối là lúc 10:01. Điều gì xảy ra với hàng đợi?',
    options: [
      {
        text: 'Không mất gì: Redis luôn ghi xuống đĩa trước khi trả OK',
        why: 'Chỉ đúng với AOF appendfsync always. Mặc định Redis trả OK khi dữ liệu mới nằm trong RAM.',
      },
      {
        text: 'Hàng đợi quay về trạng thái 10:01: job thêm sau 10:01 mất, còn job đã được lấy và gửi sau 10:01 lại xuất hiện và bị gửi lần nữa',
        correct: true,
        why: 'RDB là ảnh chụp định kỳ. Khôi phục ảnh cũ nghĩa là mất phần ghi mới VÀ "sống lại" phần đã xử lý. Cần AOF everysec (mất ≤ ~1 s), hoặc để hàng đợi quan trọng trong PostgreSQL.',
      },
      {
        text: 'Hàng đợi trống hoàn toàn vì RDB không lưu kiểu list',
        why: 'RDB lưu mọi kiểu dữ liệu. Vấn đề là ảnh chụp đã cũ 3 phút, không phải thiếu kiểu.',
      },
      {
        text: 'Replica tự động có đủ dữ liệu nên không mất gì',
        why: 'Đề bài không có replica; và kể cả có, replica nhận lệnh bất đồng bộ nên vẫn có thể thiếu phần ghi cuối.',
      },
    ],
  },
  {
    id: 'data.redis-blocking-commands',
    phase: 'data',
    lesson: 'redis-data-structures',
    kind: 'multi',
    prompt:
      'Redis production có 10 triệu key, trong đó có set seen:post:viral 2 triệu phần tử và hash scores 1 triệu field. Những lệnh nào có thể chặn main thread hàng trăm mili giây trở lên (nên tránh chạy trên đường đi của request)?',
    options: [
      { text: 'KEYS session:*', correct: true, why: 'Duyệt toàn bộ 10 triệu key trong một lệnh: cỡ giây.' },
      { text: 'DEL seen:post:viral', correct: true, why: 'Giải phóng 2 triệu phần tử trên main thread. Dùng UNLINK để giải phóng ở thread nền.' },
      { text: 'HGETALL scores', correct: true, why: 'O(N) với 1 triệu field: dựng reply hàng chục MB. Dùng HSCAN hoặc đổi thiết kế (vd sorted set + ZREVRANGE).' },
      { text: 'SISMEMBER seen:post:viral u42', why: 'O(1): tra một phần tử trong hash table, dù set lớn tới đâu.' },
      { text: 'ZREVRANK lb:week u42 trên sorted set 1 triệu phần tử', why: 'O(log N): khoảng 20 bước trên skip list, micro giây.' },
      { text: 'UNLINK seen:post:viral', why: 'Chỉ gỡ key khỏi keyspace trên main thread; phần giải phóng bộ nhớ chạy ở thread nền (lazyfree).' },
    ],
  },
  {
    id: 'data.redis-keys-queue-estimate',
    phase: 'data',
    lesson: 'redis-data-structures',
    kind: 'estimate',
    prompt:
      'Redis nhận đều khoảng 30.000 lệnh/giây từ các app server. Một job chạy KEYS trên 12 triệu key, mỗi key tốn khoảng 0,2 µs để duyệt và khớp pattern. Trong lúc KEYS chạy, khoảng bao nhiêu lệnh của người dùng bị dồn lại chờ?',
    answer: 72000,
    unit: 'lệnh',
    solution:
      'Thời gian chặn ≈ 12.000.000 key × 0,2 µs = 2.400.000 µs = 2,4 s. Trong 2,4 s đó lệnh vẫn đổ vào với 30.000 lệnh/giây nhưng không lệnh nào được chạy: 30.000 × 2,4 ≈ 72.000 lệnh chờ. Nếu client đặt timeout 1 s thì ~42.000 lệnh (những lệnh chờ quá 1 s) sẽ lỗi timeout.',
  },
  {
    id: 'data.redis-review-helpers',
    phase: 'data',
    lesson: 'redis-data-structures',
    kind: 'review',
    prompt: 'Review các hàm tiện ích Redis (ioredis) sắp lên production. Đánh dấu các dòng có lỗi.',
    lines: [
      'async function saveOtp(uid: string, code: string) {',
      '  await redis.set(`otp:${uid}`, code);',
      '  await redis.expire(`otp:${uid}`, 300);',
      '}',
      'async function myRank(uid: string) {',
      '  return redis.zrevrank("lb:week", uid); // UI hiện "Hạng của bạn: N"',
      '}',
      'async function addView(post: string) {',
      '  return redis.incr(`views:post:${post}`);',
      '}',
      'async function clearCartCache() {',
      '  const keys = await redis.keys("cart:*");',
      '  for (const k of keys) await redis.unlink(k);',
      '}',
      'async function markSeen(post: string, uid: string) {',
      '  return (await redis.sadd(`seen:post:${post}`, uid)) === 1; // true = lần đầu xem',
      '}',
    ],
    bugs: [
      {
        line: 2,
        why: 'SET không kèm EX: nếu app chết trước dòng EXPIRE, mã OTP sống mãi. Viết một lệnh SET otp:… code EX 300 NX.',
      },
      {
        line: 6,
        why: 'ZREVRANK đếm từ 0 nên người đứng đầu hiện "Hạng 0"; và trả null khi user chưa có điểm. Cần +1 và xử lý null.',
      },
      {
        line: 12,
        why: 'KEYS duyệt toàn bộ keyspace trong một lệnh, chặn Redis cả giây với hàng triệu key. Dùng SCAN (scanStream) với MATCH và COUNT.',
      },
    ],
    explain:
      'Dòng 9 (INCR) và 16 (SADD trả 1/0) là đúng cách. Sửa: SET … EX 300 NX trong một lệnh; rank = r === null ? null : r + 1; dọn key theo pattern bằng SCAN + UNLINK theo lô, hoặc tốt hơn là cho cache có TTL để khỏi phải dọn.',
  },
  {
    id: 'data.redis-single-thread-open',
    phase: 'data',
    lesson: 'redis-data-structures',
    kind: 'open',
    prompt: 'Redis chạy lệnh trên một thread. Vì sao nó vẫn nhanh, và điều đó ảnh hưởng thế nào tới cách bạn chọn kiểu dữ liệu và lệnh?',
    answer:
      'Dữ liệu nằm trong RAM, mỗi lệnh đơn giản chỉ tốn vài micro giây, không có khoá giữa các thread hay context switch, và event loop phục vụ hàng nghìn kết nối; nên một instance làm được cỡ 100.000 lệnh/giây, độ trễ chủ yếu là mạng. Hệ quả tốt: mỗi lệnh là nguyên tử, nên dùng INCR, HINCRBY, SADD, ZINCRBY, SET … EX NX thay cho đọc–sửa–ghi trong app là hết race mà không cần khoá. Hệ quả xấu: một lệnh O(N) trên dữ liệu lớn (KEYS, HGETALL/SMEMBERS key lớn, DEL big key) chặn mọi client. Vì vậy chọn kiểu dữ liệu sao cho thao tác thường xuyên là O(1)/O(log N), dùng SCAN/HSCAN thay cho quét một lần, UNLINK thay DEL với key lớn, và tránh để một key phình tới hàng triệu phần tử.',
    points: [
      'Dữ liệu trong RAM, lệnh vài µs, không khoá/context switch; độ trễ chủ yếu là mạng',
      'Mỗi lệnh nguyên tử → dùng lệnh như INCR/HINCRBY/SADD thay vì GET-sửa-SET',
      'Một lệnh O(N) chặn tất cả: KEYS, HGETALL/SMEMBERS lớn, DEL big key',
      'Dùng SCAN/HSCAN, UNLINK, chia nhỏ big key',
    ],
  },

  /* ================= data: job-queue-db ================= */
  {
    id: 'data.jobq-naive-claim',
    phase: 'data',
    lesson: 'job-queue-db',
    kind: 'predict',
    prompt:
      'Hai worker chạy đoạn dưới (PostgreSQL, READ COMMITTED, autocommit). Bảng jobs có một job pending id=7. Cả hai bắt đầu vòng lặp cùng một mili giây. Chuyện gì xảy ra?',
    code: `SELECT id FROM jobs WHERE status = 'pending' ORDER BY id LIMIT 1;   -- → 7
UPDATE jobs SET status = 'running' WHERE id = 7;
-- gửi email cho job 7`,
    options: [
      {
        text: 'Worker thứ hai bị lỗi serialization và phải thử lại',
        why: 'Lỗi serialization chỉ có ở REPEATABLE READ/SERIALIZABLE. Ở READ COMMITTED, UPDATE thứ hai chờ khoá hàng rồi ghi đè bình thường.',
      },
      {
        text: 'Chỉ một worker lấy được job 7 vì SELECT tự khoá hàng nó đọc',
        why: 'SELECT thường không khoá gì (MVCC đọc bản đã commit). Chỉ SELECT … FOR UPDATE mới khoá.',
      },
      {
        text: 'Cả hai cùng đọc được id 7, cả hai UPDATE đều trả "UPDATE 1", và email bị gửi hai lần',
        correct: true,
        why: 'Điều kiện UPDATE chỉ có id = 7 nên vẫn đúng sau khi worker kia đã đổi. Sửa: claim bằng một câu UPDATE … WHERE id = (SELECT … FOR UPDATE SKIP LOCKED), hoặc ít nhất thêm AND status = \'pending\' và kiểm tra số dòng.',
      },
    ],
  },
  {
    id: 'data.jobq-forupdate-serialized',
    phase: 'data',
    lesson: 'job-queue-db',
    kind: 'debug',
    prompt:
      'Đội bạn tăng worker gửi email từ 1 lên 8 nhưng tốc độ xử lý hàng đợi gần như không đổi (~0,5 job/s). Worker làm: BEGIN; SELECT … ORDER BY id LIMIT 1 FOR UPDATE; gửi email (~2 s); UPDATE … done; COMMIT. pg_stat_activity cho kết quả như dưới. Nguyên nhân?',
    code: `state                | wait_event_type | wait_event    | count
---------------------+-----------------+---------------+------
idle in transaction  |                 |               |   1
active               | Lock            | transactionid |   7`,
    options: [
      {
        text: 'Connection pool quá nhỏ nên 7 worker không lấy được kết nối',
        why: 'Cả 8 worker đều đã có kết nối và đang ở trong Postgres: 7 cái đang chờ khoá, không phải chờ pool.',
      },
      {
        text: 'Mọi worker cùng nhắm vào job pending đầu tiên và FOR UPDATE bắt chúng chờ khoá suốt 2 s gửi email; dùng FOR UPDATE SKIP LOCKED và gửi email ngoài transaction',
        correct: true,
        why: '1 session "idle in transaction" là worker đang giữ khoá trong lúc chờ SMTP, 7 session chờ đúng khoá đó. SKIP LOCKED bỏ qua hàng đang khoá nên mỗi worker lấy một job khác; claim trong transaction ngắn + lease để không giữ khoá khi gọi ra ngoài.',
      },
      {
        text: 'Deadlock giữa các worker; Postgres sẽ tự huỷ một transaction sau deadlock_timeout',
        why: 'Không có vòng chờ: 7 worker cùng chờ MỘT worker, worker đó không chờ ai. Đây là hàng đợi khoá, không phải deadlock.',
      },
      {
        text: 'Bảng jobs thiếu index nên mỗi câu SELECT mất 2 giây',
        why: 'Nếu chậm do quét bảng thì session sẽ active với wait_event IO/CPU, không phải chờ Lock transactionid.',
      },
    ],
  },
  {
    id: 'data.jobq-enqueue-where',
    phase: 'data',
    lesson: 'job-queue-db',
    kind: 'tradeoff',
    prompt:
      'API đăng ký dùng PostgreSQL. Sau khi tạo user cần gửi email chào mừng; tải khoảng 20 lượt đăng ký mỗi giây, đội chưa có message broker. Yêu cầu: đã có user thì chắc chắn sẽ có email (kể cả khi API bị kill giữa chừng), và đăng ký không được chậm hay lỗi vì SMTP. Chọn cách nào?',
    options: [
      {
        text: 'COMMIT user rồi gọi SMTP ngay trong request, lỗi thì trả 500 để người dùng thử lại',
        why: 'Người dùng chờ SMTP 1–3 s; SMTP lỗi thì đăng ký "lỗi" dù user đã tạo, bấm lại nhận 409 "email đã tồn tại".',
      },
      {
        text: 'COMMIT user rồi LPUSH job vào Redis',
        why: 'Hai bước ghi vào hai hệ thống: API chết giữa COMMIT và LPUSH thì có user mà không có job. Redis mặc định còn có thể mất job khi restart.',
      },
      {
        text: 'INSERT user và INSERT jobs trong cùng một transaction, worker lấy job bằng FOR UPDATE SKIP LOCKED',
        correct: true,
        why: 'Transaction đảm bảo có user thì có job; request chỉ tốn vài ms. 20 job/s là mức Postgres xử lý thoải mái, không cần thêm hạ tầng.',
      },
      {
        text: 'Chạy goroutine/thread nền trong chính API để gửi email sau khi trả 201',
        why: 'Nhanh nhưng job chỉ nằm trong RAM: API restart/deploy là mất, không retry, không ai biết email nào chưa gửi.',
      },
    ],
  },
  {
    id: 'data.jobq-worker-order',
    phase: 'data',
    lesson: 'job-queue-db',
    kind: 'order',
    prompt: 'Sắp xếp các bước của một vòng worker gửi email chào mừng theo thiết kế SKIP LOCKED + lease + handler idempotent.',
    steps: [
      "UPDATE jobs SET status='running', attempts=attempts+1, locked_by=$me, locked_until=now()+'30s' WHERE id = (SELECT … FOR UPDATE SKIP LOCKED) RETURNING … (tự commit)",
      "Kiểm tra sent_emails xem user này đã nhận email chào mừng chưa",
      'Gọi SMTP gửi email (ngoài transaction, không giữ khoá)',
      "INSERT INTO sent_emails (user_id, kind) … ON CONFLICT DO NOTHING",
      "UPDATE jobs SET status='done' WHERE id=$1 AND locked_by=$me",
    ],
    explain:
      'Claim trước và commit ngay để transaction chỉ sống vài ms. Kiểm tra sent_emails trước khi gửi để lần chạy lại (sau khi lease hết hạn) không gửi trùng. Ghi sent_emails ngay sau SMTP 250 để thu hẹp khe trùng. Đánh dấu done sau cùng, có điều kiện locked_by để không ghi đè khi job đã bị worker khác nhặt lại.',
  },
  {
    id: 'data.jobq-guarantees-multi',
    phase: 'data',
    lesson: 'job-queue-db',
    kind: 'multi',
    prompt: 'Với hàng đợi bảng jobs dùng FOR UPDATE SKIP LOCKED + lease (locked_until), những phát biểu nào đúng?',
    options: [
      { text: 'SKIP LOCKED bỏ qua các hàng đang bị transaction khác khoá thay vì đứng chờ', correct: true, why: 'Đó là ý nghĩa của SKIP LOCKED (PostgreSQL 9.5+), giúp nhiều worker lấy việc song song.' },
      {
        text: 'Lease phải dài hơn hẳn thời gian xử lý tối đa của một job',
        correct: true,
        why: 'Nếu ngắn hơn, job đang chạy bình thường bị worker khác nhặt lại và chạy song song hai bản.',
      },
      {
        text: 'Nhờ SKIP LOCKED và lease, mỗi job chắc chắn được thực hiện đúng một lần',
        why: 'Worker chết sau khi làm xong nhưng trước khi đánh dấu done thì job chạy lại: chỉ đảm bảo at-least-once, handler phải idempotent.',
      },
      {
        text: "Câu đánh dấu done nên có điều kiện AND locked_by = $me",
        correct: true,
        why: 'Worker chậm quá lease mà job đã thuộc người khác thì UPDATE trả 0 dòng thay vì ghi đè trạng thái.',
      },
      {
        text: 'Lỗi SMTP 550 (người nhận không tồn tại) nên được thử lại với exponential backoff',
        why: '5xx là lỗi vĩnh viễn: thử lại vô ích và làm xấu uy tín gửi mail. Đánh dấu dead ngay; chỉ retry lỗi tạm thời (4xx, timeout).',
      },
    ],
  },
  {
    id: 'data.jobq-review-worker',
    phase: 'data',
    lesson: 'job-queue-db',
    kind: 'review',
    prompt: 'Review vòng lặp worker (Node.js + pg) dưới đây. Đánh dấu các dòng có lỗi.',
    lines: [
      'for (;;) {',
      '  await db.query("BEGIN");',
      '  const { rows: [job] } = await db.query(',
      "    \"SELECT * FROM jobs WHERE status = 'pending' ORDER BY id LIMIT 1 FOR UPDATE\");",
      '  if (!job) { await db.query("COMMIT"); await sleep(1000); continue; }',
      '  try {',
      '    await mailer.sendWelcome(job.payload.user_id);',
      "    await db.query(\"UPDATE jobs SET status = 'done' WHERE id = $1\", [job.id]);",
      '  } catch (e) {',
      "    await db.query(\"UPDATE jobs SET attempts = attempts + 1 WHERE id = $1\", [job.id]);",
      '  }',
      '  await db.query("COMMIT");',
      '}',
    ],
    bugs: [
      {
        line: 4,
        why: 'FOR UPDATE không có SKIP LOCKED: mọi worker cùng chờ khoá của job pending đầu tiên, thêm worker không nhanh hơn. Cũng thiếu điều kiện run_at <= now() để hẹn giờ thử lại.',
      },
      {
        line: 7,
        why: 'Gọi SMTP (~2 s, có thể treo tới timeout) trong khi đang giữ transaction và khoá hàng: giữ kết nối, chặn worker khác, cản autovacuum.',
      },
      {
        line: 10,
        why: 'Lỗi chỉ tăng attempts, job vẫn pending với run_at cũ: vòng sau lấy lại ngay, thử lại liên tục không backoff, không giới hạn số lần, không phân biệt lỗi vĩnh viễn.',
      },
    ],
    explain:
      'Claim bằng một câu UPDATE … WHERE id = (SELECT … WHERE status=\'pending\' AND run_at <= now() … FOR UPDATE SKIP LOCKED) RETURNING, đặt locked_until làm lease, commit ngay. Gửi email ngoài transaction. Lỗi tạm thời: run_at = now() + backoff, quá N lần thì dead; lỗi vĩnh viễn: dead ngay. Done có điều kiện locked_by = $me.',
  },
  {
    id: 'data.jobq-workers-estimate',
    phase: 'data',
    lesson: 'job-queue-db',
    kind: 'estimate',
    prompt:
      'Một chiến dịch marketing đẩy 10.000 job gửi email vào bảng jobs cùng lúc. Mỗi email mất khoảng 2 giây (SMTP là phần chậm, database không phải nút cổ chai), worker lấy việc bằng SKIP LOCKED. Cần tối thiểu khoảng bao nhiêu worker để gửi hết trong 10 phút?',
    answer: 34,
    unit: 'worker',
    solution:
      'Tổng thời gian gửi = 10.000 × 2 s = 20.000 giây-worker. Muốn xong trong 10 phút = 600 s thì cần 20.000 / 600 ≈ 33,3 → khoảng 34 worker chạy song song. (Nếu dùng FOR UPDATE giữ khoá trong lúc gửi thì thêm worker vô ích: vẫn mất ~20.000 s ≈ 5,5 giờ. Cũng nên kiểm tra giới hạn gửi của nhà cung cấp email, vd vài chục email/giây.)',
  },
  {
    id: 'data.jobq-at-least-once-open',
    phase: 'data',
    lesson: 'job-queue-db',
    kind: 'open',
    prompt:
      'Vì sao một hàng đợi việc (bảng jobs với lease, hay RabbitMQ/Kafka) chỉ đảm bảo "ít nhất một lần"? Bạn thiết kế worker gửi email chào mừng thế nào để khách hầu như không nhận email trùng?',
    answer:
      'Worker có thể chết sau khi đã làm xong tác dụng phụ (email đã gửi) nhưng trước khi kịp báo done/ack. Hàng đợi không phân biệt được "chết trước khi làm" với "chết sau khi làm", nên để không mất việc nó phải cho chạy lại khi lease hết hạn: kết quả là at-least-once, không thể exactly-once với hệ thống bên ngoài. Vì vậy handler phải idempotent: trước khi gửi kiểm tra bảng sent_emails (khoá chính user_id + kind), gửi xong ghi ngay vào đó, rồi mới đánh dấu job done có điều kiện locked_by. Khe còn lại (chết đúng giữa SMTP 250 và INSERT) chỉ bịt được nếu nhà cung cấp nhận idempotency key (gửi kèm job id). Ngoài ra: claim bằng SKIP LOCKED để không có hai worker cùng lấy một job lúc bình thường, lease dài hơn thời gian xử lý tối đa.',
    points: [
      'Worker chết sau khi làm nhưng trước khi done/ack → phải chạy lại để không mất việc',
      'Không thể exactly-once với tác dụng phụ bên ngoài (email đã gửi không rollback được)',
      'Handler idempotent: kiểm tra và ghi sent_emails có khoá UNIQUE',
      'Idempotency key ở phía nhà cung cấp để bịt khe giữa gửi và ghi nhận',
      'Done có điều kiện locked_by; lease dài hơn thời gian xử lý',
    ],
  },
];
