import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x06). */
export const ITEMS_X06: PracticeItem[] = [
  /* ================= skip-list ================= */
  {
    id: 'runtime-deep.skiplist-p-quarter',
    phase: 'runtime-deep',
    lesson: 'skip-list',
    kind: 'predict',
    prompt:
      'Một đồng nghiệp đề xuất sửa ZSKIPLIST_P của Redis từ 0,25 lên 0,5 "để có nhiều tầng hơn, tìm nhanh hơn". Với ZSET 10 triệu phần tử, điều gì xảy ra là chính xác nhất?',
    options: [
      {
        text: 'Số lần so sánh kỳ vọng giảm khoảng một nửa vì có gấp đôi số tầng',
        why: 'Nhiều tầng hơn nhưng mỗi tầng đi ngang ít hơn: (1/p)·log_{1/p}n cho 2·log₂n ở cả p = 0,5 lẫn p = 0,25. Không giảm một nửa.',
      },
      {
        text: 'Chèn chậm hẳn vì phải cân bằng lại nhiều tầng hơn',
        why: 'Skip list không bao giờ cân bằng lại. Chèn chỉ nối con trỏ ở các tầng của nút mới, trung bình 1/(1−p) tầng.',
      },
      {
        text: 'ZSCORE nhanh hơn vì đường đi xuống ngắn hơn',
        why: 'ZSCORE tra dict member → điểm, O(1), không đi skiplist. Đổi p không ảnh hưởng ZSCORE.',
      },
      {
        text: 'Số lần so sánh kỳ vọng gần như không đổi, nhưng số con trỏ/nút tăng từ ~1,33 lên 2, tức thêm ~107 MB cho 10 triệu nút',
        correct: true,
        why: '1/(1−p): 1,33 → 2 con trỏ, mỗi tầng 16 byte (forward + span). 10 triệu × 0,67 × 16 B ≈ 107 MB, đổi lấy tốc độ gần như y nguyên. Đó là lý do Redis, LevelDB chọn 1/4.',
      },
    ],
  },
  {
    id: 'runtime-deep.skiplist-cost-independent-of-m',
    phase: 'runtime-deep',
    lesson: 'skip-list',
    kind: 'multi',
    prompt:
      'ZSET "lb" có 5 triệu phần tử, Redis 7.2. Chọn TẤT CẢ lệnh mà chi phí chỉ cỡ O(log n) hoặc O(1), không phụ thuộc số phần tử trong kết quả hay offset.',
    options: [
      { text: 'ZSCORE lb u:42', correct: true, why: 'Tra dict member → điểm: O(1).' },
      { text: 'ZREVRANK lb u:42', correct: true, why: 'Dict cho điểm, rồi đi xuống skiplist cộng span: O(log n).' },
      {
        text: 'ZCOUNT lb 1000 2000 (khoảng chứa 2 triệu người)',
        correct: true,
        why: 'Redis lấy hạng của phần tử đầu và cuối khoảng bằng span rồi trừ nhau: O(log n), không đi qua 2 triệu nút.',
      },
      {
        text: 'ZRANGE lb 1000 2000 BYSCORE LIMIT 1500000 50',
        why: 'Ở 7.0/7.2, sau khi tìm nút đầu tiên trong khoảng, Redis đi từng nút ở tầng 0 để bỏ qua offset: 1,5 triệu bước. Tài liệu ghi rõ offset lớn có thể thành O(n).',
      },
      {
        text: 'ZREVRANGE lb 1500000 1500049',
        correct: true,
        why: 'Theo chỉ số (hạng): zslGetElementByRank dùng span để nhảy thẳng tới hạng 1.500.000 trong O(log n), rồi đi thêm 50 nút. Khác hẳn LIMIT offset theo điểm.',
      },
      {
        text: 'ZRANGE lb 0 -1 WITHSCORES',
        why: 'Trả về cả 5 triệu phần tử: O(log n + M) với M = 5 triệu, chặn luồng chính Redis vài giây.',
      },
    ],
  },
  {
    id: 'runtime-deep.skiplist-insert-order',
    phase: 'runtime-deep',
    lesson: 'skip-list',
    kind: 'order',
    prompt: 'Sắp xếp các việc Redis 7 làm khi chạy ZADD lb 67 viet cho một member CHƯA có trong ZSET đã ở dạng skiplist.',
    steps: [
      'Tra dict: viet chưa có nên đây là phần tử mới',
      'Đi xuống từ header ở tầng cao nhất, ghi update[i] và rank[i] ở mỗi tầng',
      'zslRandomLevel() tung xu chọn chiều cao cho nút mới',
      'Ở mỗi tầng của nút mới: nút mới trỏ tới nơi update[i] đang trỏ, update[i] trỏ sang nút mới, tính lại span từ rank[]',
      'Các tầng cao hơn nút mới: span của update[i] tăng 1; gán backward, length++',
      'Thêm viet → 67 vào dict, trả (integer) 1',
    ],
    explain:
      'Dict được tra trước để biết thêm mới hay cập nhật. zslInsert đi xuống trước rồi mới tung xu (chiều cao không ảnh hưởng đường đi), nối con trỏ và tính span bằng rank[0] − rank[i], sửa span các tầng phía trên, rồi zsetAdd mới thêm vào dict.',
  },
  {
    id: 'runtime-deep.skiplist-node-memory',
    phase: 'runtime-deep',
    lesson: 'skip-list',
    kind: 'estimate',
    prompt:
      'Một ZSET có 10 triệu phần tử, p = 0,25. Ước lượng bộ nhớ CHỈ của các nút skiplist (không tính chuỗi member, không tính dict). Nút gồm ele (8 B), score (8 B), backward (8 B) và mỗi tầng 16 B (forward + span). Bỏ qua làm tròn của allocator.',
    answer: 450,
    unit: 'MB',
    solution:
      'Số tầng trung bình mỗi nút = 1/(1 − p) = 1/0,75 ≈ 1,33. Một nút ≈ 24 + 16 × 1,33 ≈ 45 byte. 10 triệu × 45 B ≈ 450 MB. Cộng thêm dict (~32 B/mục kể cả bucket) và chuỗi member, tổng thực tế cỡ 1 GB: đo bằng MEMORY USAGE.',
  },
  {
    id: 'runtime-deep.skiplist-review-api',
    phase: 'runtime-deep',
    lesson: 'skip-list',
    kind: 'review',
    prompt: 'Review API bảng xếp hạng (Node.js + ioredis, Redis 7.2, "lb" có 5 triệu người, mùa cũ 8 triệu). Đánh dấu các dòng gây sự cố khi chạy thật.',
    lines: [
      '// GET /leaderboard?page=N',
      'app.get("/leaderboard", async (req, res) => {',
      '  const page = Number(req.query.page ?? 0), size = 50;',
      '  const rows = await redis.zrevrange("lb", page * size, page * size + size - 1, "WITHSCORES");',
      '  res.json(rows);',
      '});',
      '// GET /leaderboard/band?min=&max=&page=N',
      'app.get("/leaderboard/band", async (req, res) => {',
      '  const { min, max } = req.query, page = Number(req.query.page ?? 0);',
      '  const rows = await redis.zrangebyscore("lb", min, max, "LIMIT", page * 50, 50);',
      '  res.json(rows);',
      '});',
      '// GET /leaderboard/count?min=&max=',
      'app.get("/leaderboard/count", async (req, res) => {',
      '  const all = await redis.zrangebyscore("lb", req.query.min, req.query.max);',
      '  res.json({ count: all.length });',
      '});',
      'cron("0 3 * * *", () => redis.del("lb:season:11")); // xoá mùa cũ',
    ],
    bugs: [
      {
        line: 10,
        why: 'LIMIT offset theo điểm: Redis 7.2 đi từng nút ở tầng 0 để bỏ qua offset, trang 20.000 là 1 triệu bước trên luồng chính. Phân trang bằng con trỏ điểm "(lastScore".',
      },
      {
        line: 15,
        why: 'Kéo cả khoảng (có thể hàng triệu phần tử) qua mạng chỉ để đếm. ZCOUNT trả cùng kết quả trong O(log n).',
      },
      {
        line: 18,
        why: 'DEL một ZSET 8 triệu phần tử giải phóng từng nút đồng bộ, chặn Redis vài giây. Dùng UNLINK (giải phóng ở luồng nền) hoặc bật lazyfree-lazy-user-del.',
      },
    ],
    explain:
      'Dòng 4 ổn: ZREVRANGE theo hạng dùng span nên trang sâu vẫn O(log n + 50). Sửa: dòng 10 phân trang bằng điểm cuối trang trước, dòng 15 dùng ZCOUNT, dòng 18 dùng UNLINK.',
  },
  {
    id: 'runtime-deep.skiplist-tie-order',
    phase: 'runtime-deep',
    lesson: 'skip-list',
    kind: 'debug',
    prompt:
      'Game ghi điểm bằng ZADD lb <điểm> <userId>. Người chơi phàn nàn: "tôi đạt 900 điểm trước, sao đứng dưới người đạt sau?". Hai người có userId "u10" và "u9", cùng 900 điểm, ZREVRANGE đặt u9 lên trên. Nguyên nhân?',
    options: [
      {
        text: 'Redis xếp theo thời điểm ZADD, người ghi sau được ưu tiên',
        why: 'Redis không lưu thời điểm ghi. Thứ tự chỉ phụ thuộc (điểm, member).',
      },
      {
        text: 'Bằng điểm thì skiplist so member theo thứ tự byte; ZREVRANGE đảo ngược nên "u9" > "u10" đứng trên. Muốn ai đạt trước đứng trên phải ghép thời gian vào điểm',
        correct: true,
        why: 'zslInsert so sdscmp(ele) khi score bằng nhau. "u9" lớn hơn "u10" theo byte nên đứng trên khi xếp giảm dần. Cách sửa: điểm = score·10¹⁰ + (MAX − epoch) như bài Bảng xếp hạng.',
      },
      {
        text: 'Chiều cao ngẫu nhiên của nút làm thứ tự các phần tử bằng điểm không xác định',
        why: 'Chiều cao chỉ ảnh hưởng tốc độ tìm, không ảnh hưởng thứ tự. Tầng 0 luôn sắp theo (điểm, member) xác định.',
      },
      {
        text: 'Điểm là double nên 900 của hai người khác nhau ở chữ số thập phân',
        why: '900 biểu diễn chính xác trong double. Sai số double chỉ xuất hiện với số nguyên lớn hơn 2⁵³ hoặc số thập phân.',
      },
    ],
  },
  {
    id: 'runtime-deep.skiplist-why-redis',
    phase: 'runtime-deep',
    lesson: 'skip-list',
    kind: 'open',
    prompt: 'Phỏng vấn: vì sao Redis dùng skip list (cộng dict) cho sorted set thay vì cây đỏ đen? Nhược điểm là gì?',
    answer:
      'Sorted set cần chèn/xoá, hỏi hạng, lấy theo hạng và lấy khoảng. Skip list làm được tất cả với O(log n) kỳ vọng, code ngắn: chèn chỉ nối con trỏ ở vài tầng, không xoay cây. Lưu span trên mỗi liên kết là có ZRANK/ZRANGE theo hạng O(log n), trong khi cây cân bằng phải duy trì kích thước cây con qua mỗi phép xoay. Lấy khoảng chỉ là đi tầng 0, có backward để đi ngược. Bộ nhớ chỉnh qua p (Redis 0,25: ~1,33 con trỏ/nút). Dict đi kèm cho ZSCORE O(1). Nhược điểm: chỉ là kỳ vọng, không bảo đảm cứng; nhảy con trỏ rải rác nên kém thân thiện cache; set nhỏ thì listpack quét tuần tự còn tốt hơn.',
    points: [
      'O(log n) kỳ vọng cho tìm/chèn/xoá, không cần cân bằng lại',
      'span cho hạng và lấy theo chỉ số O(log n)',
      'Lấy khoảng = tìm điểm đầu rồi đi tầng 0',
      'Kết hợp dict cho ZSCORE O(1); set nhỏ dùng listpack',
      'Nhược: xác suất chứ không bảo đảm, kém cache locality',
    ],
  },

  /* ================= bloom-hll ================= */
  {
    id: 'runtime-deep.bloom-false-negative-incident',
    phase: 'runtime-deep',
    lesson: 'bloom-hll',
    kind: 'debug',
    prompt:
      'Sau khi thêm Bloom filter chặn mã giảm giá rác, CSKH nhận phàn nàn: vài mã vừa tạo sáng nay bị báo "không tồn tại", dù có trong bảng coupons. Mã cũ vẫn dùng được. Nguyên nhân khả dĩ nhất?',
    code: `02:00  job: dựng bf:coupons từ SELECT code FROM coupons
09:15  admin: INSERT INTO coupons(code) VALUES ('FLASH50')
09:20  BF.EXISTS bf:coupons FLASH50 → (integer) 0  → 404`,
    options: [
      {
        text: 'Trang admin chỉ INSERT vào DB mà không BF.ADD, nên filter dựng lúc 02:00 không biết mã mới',
        correct: true,
        why: 'Filter thiếu phần tử thì trả "chắc chắn không có" cho mã thật. Mọi đường ghi phải BF.ADD (tốt nhất trước khi commit), và cần dựng lại định kỳ.',
      },
      {
        text: 'Bloom filter có tỉ lệ âm tính giả khoảng 1% như cấu hình',
        why: 'Bloom filter không có âm tính giả với phần tử đã được thêm. 0,01 là tỉ lệ dương tính giả.',
      },
      {
        text: 'Filter đã quá capacity nên bắt đầu trả 0 cho mã mới',
        why: 'Quá capacity làm tăng DƯƠNG tính giả (nói nhầm "có"), không làm phần tử đã thêm biến mất.',
      },
      {
        text: 'Hash của FLASH50 trùng với một mã đã xoá nên bị loại',
        why: 'Trùng bit chỉ làm kết quả nghiêng về "có thể có". Bloom filter thường còn không hỗ trợ xoá.',
      },
    ],
  },
  {
    id: 'runtime-deep.bloom-size-usernames',
    phase: 'runtime-deep',
    lesson: 'bloom-hll',
    kind: 'estimate',
    prompt:
      'Cần Bloom filter cho 50 triệu username để kiểm tra nhanh "đã có người dùng chưa", tỉ lệ dương tính giả 0,1%, k tối ưu. Filter tốn khoảng bao nhiêu MB?',
    answer: 90,
    unit: 'MB',
    solution:
      'm/n = −ln p / (ln2)² = −ln 0,001 / 0,48 ≈ 6,91 / 0,48 ≈ 14,4 bit/phần tử. 50 triệu × 14,4 = 720 triệu bit = 90 MB, k = (m/n)·ln2 ≈ 10. So với lưu chính các username trong SET (cỡ 3 GB) thì nhỏ hơn ~30 lần.',
  },
  {
    id: 'runtime-deep.hll-true-statements',
    phase: 'runtime-deep',
    lesson: 'bloom-hll',
    kind: 'multi',
    prompt: 'Về HyperLogLog trong Redis (PFADD/PFCOUNT/PFMERGE), chọn TẤT CẢ phát biểu đúng.',
    options: [
      {
        text: 'Số user khác nhau trong tuần = PFCOUNT của PFMERGE 7 key ngày, sai số vẫn cỡ 0,81%',
        correct: true,
        why: 'Gộp = max từng register, cho đúng HLL của hợp các tập, không mất độ chính xác.',
      },
      {
        text: 'Cộng PFCOUNT của 7 ngày cũng ra số user khác nhau trong tuần',
        why: 'User vào nhiều ngày bị đếm nhiều lần. Phải gộp trước rồi mới đếm.',
      },
      {
        text: 'Một key dense tốn khoảng 12 KB dù có 1 nghìn hay 1 tỉ user',
        correct: true,
        why: '16.384 register × 6 bit = 12.288 byte. Key ít user ở dạng sparse còn nhỏ hơn nhiều.',
      },
      {
        text: 'Khi user yêu cầu xoá dữ liệu, có thể gỡ đúng user đó khỏi HLL',
        why: 'Register chỉ giữ max, không biết phần tử nào đóng góp. Chỉ có thể xoá cả key.',
      },
      {
        text: 'Số user xem cả quảng cáo A lẫn B tính bằng |A| + |B| − |A∪B| luôn đủ chính xác',
        why: 'Sai số tuyệt đối của ba số lớn dồn vào một kết quả nhỏ. Khi giao chỉ vài % thì sai số có thể lớn hơn chính kết quả.',
      },
      {
        text: '"User@x.com" và "user@x.com" sẽ được đếm là hai người nếu không chuẩn hoá trước',
        correct: true,
        why: 'Hai chuỗi khác nhau cho hai hash khác nhau. Chuẩn hoá hoặc dùng id nội bộ trước khi PFADD.',
      },
    ],
  },
  {
    id: 'runtime-deep.bloom-review-coupons',
    phase: 'runtime-deep',
    lesson: 'bloom-hll',
    kind: 'review',
    prompt:
      'Review code chặn mã giảm giá rác bằng RedisBloom (Node.js). Hiện có 200.000 mã, dự kiến 2 triệu mã sau một năm. Đánh dấu các dòng có lỗi.',
    lines: [
      '// chạy lúc deploy',
      'await redis.call("BF.RESERVE", "bf:coupons", "0.01", "200000");',
      'for (const chunk of chunks(await allCodes(), 1000))',
      '  await redis.call("BF.MADD", "bf:coupons", ...chunk);',
      '',
      'async function createCoupon(code, pct) {',
      '  await pool.query("INSERT INTO coupons(code, pct) VALUES ($1, $2)", [code, pct]);',
      '  await redis.call("BF.ADD", "bf:coupons", code);',
      '}',
      'async function findCoupon(code) {',
      '  let ok;',
      '  try { ok = await redis.call("BF.EXISTS", "bf:coupons", code); }',
      '  catch { ok = 0; }',
      '  if (ok === 0) return null;',
      '  const { rows } = await pool.query("SELECT * FROM coupons WHERE code = $1", [code]);',
      '  return rows[0] ?? null;',
      '}',
    ],
    bugs: [
      {
        line: 2,
        why: 'Capacity 200.000 trong khi sẽ có 2 triệu mã: RedisBloom phải thêm nhiều lớp con, mỗi lần tra hỏi mọi lớp và tỉ lệ sai cộng dồn. Đặt capacity theo số tối đa (có dư).',
      },
      {
        line: 8,
        why: 'BF.ADD sau khi đã commit: tiến trình chết hoặc Redis timeout giữa hai dòng thì mã thật không có trong filter → âm tính giả. BF.ADD trước khi INSERT (thêm thừa chỉ gây dương tính giả, vô hại).',
      },
      {
        line: 13,
        why: 'Redis lỗi thì coi là "không có": mọi mã hợp lệ bị từ chối trong lúc Redis sự cố (fail-closed). Lớp lọc tối ưu phải fail-open: lỗi thì hỏi DB.',
      },
    ],
    explain:
      'Dòng 3–4 nạp theo lô bằng BF.MADD là đúng. Sửa: BF.RESERVE với capacity ~2,5 triệu; BF.ADD trước INSERT; catch thì đặt ok = 1 để đi tiếp xuống DB, kèm metric để biết Redis đang lỗi.',
  },
  {
    id: 'runtime-deep.hll-pfadd-order',
    phase: 'runtime-deep',
    lesson: 'bloom-hll',
    kind: 'order',
    prompt: 'Sắp xếp những gì xảy ra từ lúc PFADD uv u:42 tới lúc PFCOUNT uv trả về một con số.',
    steps: [
      'Băm u:42 thành một dãy bit trông như ngẫu nhiên',
      'Dùng một nhóm bit cố định của hash (Redis: 14 bit) để chọn register j',
      'Đếm số bit 0 liên tiếp ở phần còn lại, ρ = số đó + 1',
      'Nếu ρ lớn hơn M[j] thì ghi M[j] = ρ (PFADD trả 1), không thì giữ nguyên',
      'PFCOUNT tính trung bình điều hoà của 2^M[j] trên mọi register rồi nhân hằng số hiệu chỉnh',
    ],
    explain:
      'Mỗi phần tử chỉ chạm một register. Phần tử trùng cho cùng hash nên không đổi gì. Khi đếm, trung bình điều hoà giảm ảnh hưởng của vài register lớn bất thường.',
  },
  {
    id: 'runtime-deep.unique-viewers-choice',
    phase: 'runtime-deep',
    lesson: 'bloom-hll',
    kind: 'tradeoff',
    prompt:
      'Trang tin có 2 triệu bài viết, cần hiển thị "1,2K người đã xem" (số người KHÁC NHAU) cạnh mỗi bài, cập nhật gần thời gian thực. Phần lớn bài có ít hơn 500 người xem, vài bài hot có hàng triệu. Chọn cách nào?',
    options: [
      {
        text: 'Mỗi bài một Redis SET các userId, hiển thị SCARD',
        why: 'Chính xác nhưng bài hot vài triệu người là vài trăm MB mỗi bài; tổng bộ nhớ tăng theo tổng số lượt người–bài.',
      },
      {
        text: 'Mỗi bài một Bloom filter, đếm số lần BF.ADD trả 1',
        why: 'Gần đúng được nhưng phải cấp trước kích thước cho từng bài (bài hot cần MB), dương tính giả làm đếm thiếu khi filter đầy. HLL sinh ra đúng cho bài toán đếm.',
      },
      {
        text: 'Mỗi bài một HyperLogLog: PFADD khi xem, PFCOUNT khi hiển thị',
        correct: true,
        why: 'Bài ít người ở dạng sparse chỉ vài trăm byte, bài hot tối đa 12 KB; sai ~0,81% là vô hình với con số "1,2K". PFCOUNT một key có cache nên đọc rẻ.',
      },
      {
        text: 'SELECT COUNT(DISTINCT user_id) FROM views WHERE post_id = $1 mỗi lần hiển thị',
        why: 'Chính xác nhưng bài hot phải quét hàng triệu dòng cho mỗi lượt xem trang: không chịu được tải đọc.',
      },
    ],
  },
  {
    id: 'runtime-deep.bloom-explain-interview',
    phase: 'runtime-deep',
    lesson: 'bloom-hll',
    kind: 'open',
    prompt:
      'Phỏng vấn: giải thích vì sao Bloom filter có dương tính giả nhưng không có âm tính giả, cách chọn kích thước, và khi nào nó vẫn có thể "nói không" với phần tử có thật.',
    answer:
      'Thêm x bật k bit; kiểm tra x xem k bit đó. Nếu x đã được thêm thì cả k bit chắc chắn là 1, nên không thể trả "không có": không có âm tính giả. Nhưng k bit đó có thể do các phần tử khác bật, nên "có thể có" có xác suất sai p ≈ (1 − e^(−kn/m))^k. Chọn m theo số phần tử tối đa n và tỉ lệ sai mong muốn: m/n = −ln p/(ln2)², 1% → 9,6 bit/phần tử, k = (m/n)·ln2 ≈ 7. Thực tế vẫn có thể từ chối phần tử thật khi filter thiếu phần tử (dựng từ snapshot, quên BF.ADD ở một đường ghi, crash giữa ghi DB và ghi filter) hoặc khi ai đó "xoá" bằng cách tắt bit dùng chung. Cần xoá thì dùng counting Bloom hoặc cuckoo filter; lớp lọc nên fail-open khi Redis lỗi.',
    points: [
      'k bit của phần tử đã thêm luôn là 1 → không âm tính giả',
      'Bit dùng chung → dương tính giả, công thức (1 − e^(−kn/m))^k',
      'Kích thước: ~9,6 bit/phần tử cho 1%, k = (m/n)·ln2, theo n tối đa',
      'Âm tính giả trong hệ thống thật do filter thiếu phần tử hoặc xoá bit',
      'Xoá cần counting Bloom/cuckoo; fail-open khi lớp lọc lỗi',
    ],
  },
];
