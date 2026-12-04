import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x29). */
export const ITEMS_X29: PracticeItem[] = [
  /* ================= regex-redos ================= */
  {
    id: 'runtime-deep.redos-one-more-char',
    phase: 'runtime-deep',
    lesson: 'regex-redos',
    kind: 'predict',
    prompt:
      'API Node.js validate username bằng /^(\\w+\\s?)+$/. Một chuỗi 26 chữ "a" rồi dấu "!" làm request mất 0,4 giây. Chuỗi 28 chữ "a" rồi "!" sẽ mất khoảng bao lâu?',
    options: [
      {
        text: 'Khoảng 0,43 giây, vì chỉ dài thêm 2 ký tự (~8%)',
        why: 'Đó là trực giác tuyến tính. Mẫu lồng lượng từ trên engine backtracking có chi phí 2^n: mỗi ký tự thêm vào nhân đôi.',
      },
      {
        text: 'Khoảng 1,6 giây: thêm 2 ký tự là nhân 2² = 4 lần',
        correct: true,
        why: '(\\w+\\s?)+ với \\s? tuỳ chọn tương đương (\\w+)+: n ký tự có 2^(n−1) cách chia, tất cả phải thử khi chuỗi không khớp.',
      },
      {
        text: 'Gần như 0, vì V8 cache kết quả regex cho chuỗi giống nhau',
        why: 'V8 cache bản biên dịch của regex, không cache kết quả match theo input. Chuỗi khác nhau thì chạy lại từ đầu.',
      },
      {
        text: 'Khoảng 0,8 giây, vì số bước tỉ lệ n²',
        why: 'O(n²) là kiểu ReDoS đa thức (vd \\s*,\\s*$ không neo). Mẫu lồng lượng từ ở đây là mũ.',
      },
    ],
  },
  {
    id: 'runtime-deep.redos-incident-symptom',
    phase: 'runtime-deep',
    lesson: 'regex-redos',
    kind: 'debug',
    prompt:
      '14:05: mọi endpoint của API Node (4 pod) trả 504 rải rác, kể cả /healthz. Dashboard CPU trung bình mỗi pod chỉ 30% (máy 4 core), DB và Redis bình thường, không có lỗi nào trong log ứng dụng. Metric event loop lag p99 nhảy lên 6 giây. Giả thuyết nào hợp lý nhất và cần xem gì tiếp?',
    options: [
      {
        text: 'Pool kết nối DB cạn; tăng pool size',
        why: 'Cạn pool làm request chờ kết nối (async), event loop vẫn quay; lag 6 giây và /healthz (không chạm DB) cũng timeout thì không khớp.',
      },
      {
        text: 'Một đoạn code đồng bộ chiếm luồng JS nhiều giây (ứng viên số một: regex backtracking trên input người dùng); chụp CPU profile và tìm khung RegExp',
        correct: true,
        why: 'Event loop lag lớn + một core 100% (≈25–30% trên máy 4 core) + mọi endpoint chậm đều = luồng JS bị chặn. Flame graph sẽ chỉ ra hàm; log độ dài input giúp tìm request gây ra.',
      },
      {
        text: 'Thiếu CPU; tăng số pod gấp đôi',
        why: 'CPU trung bình 30% là vì chỉ một core bận. Thêm pod chỉ thêm event loop để kẻ tấn công chặn tiếp với vài request mỗi giây.',
      },
      {
        text: 'GC full pause do rò rỉ bộ nhớ',
        why: 'GC pause dài vài giây thường kèm heap tăng dần và log GC; nghi được, nhưng không phải giả thuyết đầu tiên khi không có dấu hiệu bộ nhớ.',
      },
    ],
  },
  {
    id: 'runtime-deep.redos-dangerous-patterns',
    phase: 'runtime-deep',
    lesson: 'regex-redos',
    kind: 'multi',
    prompt: 'Chạy trên engine backtracking (V8, java.util.regex), mẫu nào có thể tốn thời gian MŨ với một chuỗi độc không khớp?',
    options: [
      {
        text: '^(a+)+$',
        correct: true,
        why: 'Lượng từ lồng nhau khớp cùng ký tự: 2^(n−1) cách chia "aaa…".',
      },
      {
        text: '^(\\w|\\d)+$',
        correct: true,
        why: 'Hai nhánh chồng lấn: chữ số khớp cả \\w lẫn \\d, mỗi chữ số có 2 lựa chọn → 2^n trên chuỗi "111…!".',
      },
      {
        text: '^[a-z0-9]+(\\.[a-z0-9]+)*@',
        why: 'Dấu chấm bắt buộc giữa các cụm: mỗi ký tự chỉ có một chỗ thuộc về, không nhập nhằng.',
      },
      {
        text: '^(.*,)*$',
        correct: true,
        why: '.* cũng ăn được dấu phẩy, nên một chuỗi "a,a,a,…" chia theo rất nhiều cách. Sửa: ([^,]*,)*.',
      },
      {
        text: '^\\d{4}-\\d{2}-\\d{2}$',
        why: 'Không có lượng từ không giới hạn lồng nhau; số bước cố định theo độ dài mẫu.',
      },
      {
        text: '\\s*,\\s*$ (không neo đầu)',
        why: 'Đây là ReDoS đa thức O(n²) (thử từ mọi vị trí trên chuỗi toàn dấu cách), không phải mũ. Vẫn nguy hiểm với chuỗi dài, nên giới hạn độ dài.',
      },
    ],
  },
  {
    id: 'runtime-deep.redos-backtrack-order',
    phase: 'runtime-deep',
    lesson: 'regex-redos',
    kind: 'order',
    prompt:
      'Engine backtracking chạy ^(a+)+@ trên chuỗi "aaa!". Xếp các cách chia mà engine thử theo đúng thứ tự (lượng từ tham lam ăn nhiều nhất trước, sai thì quay lui điểm gần nhất).',
    steps: ['aaa', 'aa|a', 'a|aa', 'a|a|a'],
    explain:
      'a+ đầu tiên tham lam ăn cả 3 chữ (aaa), gặp "!" thay vì @ thì sai. Điểm quay lui gần nhất: nhóm đầu nhả 1 chữ → aa rồi nhóm sau ăn a (aa|a). Hết cách với nhóm đầu = aa, nó nhả tiếp → a, nhóm sau lại tham lam ăn aa (a|aa), rồi nhả → a|a|a. 4 = 2^(3−1) cách, mỗi ký tự thêm nhân đôi.',
  },
  {
    id: 'runtime-deep.redos-attacker-rate',
    phase: 'runtime-deep',
    lesson: 'regex-redos',
    kind: 'estimate',
    prompt:
      'Một chuỗi độc 31 byte làm regex trên Node chạy 5 giây. Dịch vụ có 12 pod, mỗi pod một tiến trình Node (một event loop). Kẻ tấn công cần gửi khoảng bao nhiêu request độc mỗi giây để giữ mọi event loop bận liên tục?',
    answer: 2.4,
    unit: 'request/giây',
    tolerance: 1.6,
    solution:
      'Mỗi request độc giữ một event loop 5 giây, tức một event loop "tiêu thụ" 1/5 = 0,2 request/giây. 12 event loop × 0,2 = 2,4 request/giây (cộng chút dư vì load balancer không chia đều tuyệt đối). Thấp hơn rất nhiều so với mọi ngưỡng rate limit thông thường: rate limit không phải lời giải, sửa mẫu hoặc dùng engine tuyến tính mới là lời giải.',
  },
  {
    id: 'runtime-deep.redos-review-handler',
    phase: 'runtime-deep',
    lesson: 'regex-redos',
    kind: 'review',
    prompt: 'Review handler đăng ký (Node + express). Đánh dấu các dòng gây rủi ro ReDoS hoặc làm phòng thủ vô hiệu.',
    lines: [
      'import express from "express";',
      'const app = express();',
      'app.use(express.json({ limit: "10mb" }));',
      'const EMAIL = /^([a-zA-Z0-9_]+[.-]?)+@[a-z0-9-]+(\\.[a-z0-9-]+)+$/;',
      'app.post("/signup", async (req, res) => {',
      '  const email = String(req.body.email ?? "");',
      '  const ok = await new Promise((r) => r(EMAIL.test(email)));',
      '  if (!ok) return res.status(400).json({ error: "invalid email" });',
      '  if (email.length > 254) return res.status(400).json({ error: "too long" });',
      '  await users.create(email.toLowerCase());',
      '  res.status(201).end();',
      '});',
    ],
    bugs: [
      {
        line: 3,
        why: 'Body tới 10 MB cho một form đăng ký: chuỗi dài làm cả mẫu đa thức thành treo. Giới hạn vài KB.',
      },
      {
        line: 4,
        why: '([a-zA-Z0-9_]+[.-]?)+ là lượng từ lồng nhau với phân cách tuỳ chọn: 2^n bước trên "aaaa…!". Sửa thành [a-zA-Z0-9_]+([.-][a-zA-Z0-9_]+)*.',
      },
      {
        line: 7,
        why: 'Bọc trong Promise không đưa regex ra khỏi event loop: executor của Promise chạy đồng bộ ngay trên luồng JS.',
      },
      {
        line: 9,
        why: 'Kiểm tra độ dài đặt SAU khi đã chạy regex nên không bảo vệ gì. Phải chặn độ dài trước khi match.',
      },
    ],
    explain:
      'Giới hạn body (vd 4 KB) → kiểm tra length > 254 trước → mẫu không nhập nhằng, hoặc dùng package re2. Promise/async không làm code CPU-bound thành không chặn; muốn tách hẳn thì dùng worker thread, nhưng sửa mẫu vẫn là việc chính.',
  },
  {
    id: 'runtime-deep.redos-platform-choice',
    phase: 'runtime-deep',
    lesson: 'regex-redos',
    kind: 'tradeoff',
    prompt:
      'Dịch vụ Java Spring cho khách hàng tự nhập regex để lọc log (tính năng "rule cảnh báo"). Regex chạy trên mỗi dòng log, khoảng 50.000 dòng/giây. Chọn cách an toàn nhất.',
    options: [
      {
        text: 'Dùng java.util.regex và đặt timeout 100 ms cho mỗi match',
        why: 'java.util.regex không có tham số timeout. Phải tự làm CharSequence kiểm tra hạn chót trong charAt hoặc chạy trong thread riêng rồi huỷ: phức tạp và vẫn đốt CPU tới lúc huỷ.',
      },
      {
        text: 'Dùng RE2/J (com.google.re2j) và từ chối mẫu có backreference/lookaround khi khách lưu rule',
        correct: true,
        why: 'Regex do người ngoài viết thì không thể review từng cái. RE2/J đảm bảo O(m·n) cho mọi mẫu; mất backreference/lookaround là chấp nhận được cho lọc log.',
      },
      {
        text: 'Giới hạn độ dài regex khách nhập tối đa 100 ký tự',
        why: '(a+)+$ chỉ dài 7 ký tự. Độ dài mẫu không liên quan tới độ phức tạp khi chạy.',
      },
      {
        text: 'Chạy thử regex với vài dòng log mẫu khi khách lưu, chậm thì từ chối',
        why: 'Dòng mẫu bình thường thường khớp nhanh; chuỗi gây bùng nổ xuất hiện sau đó trong log thật. Kiểm tra động không bao phủ được.',
      },
    ],
  },

  /* ================= merkle-tree ================= */
  {
    id: 'runtime-deep.merkle-hash-count',
    phase: 'runtime-deep',
    lesson: 'merkle-tree',
    kind: 'predict',
    prompt:
      'Cây Merkle 16 lá (độ sâu 4) trên hai bản sao, đúng 1 dòng lệch. Đi từ root xuống, mỗi tầng hỏi hai con của mọi nút đang khác. Tính cả root, A phải nhận bao nhiêu hash từ B?',
    options: [
      { text: '5: mỗi tầng một hash', why: 'Mỗi tầng phải hỏi CẢ HAI con của nút đang khác, vì chưa biết con nào lệch.' },
      { text: '9: root + 2 hash × 4 tầng', correct: true, why: '1 + 2·4 = 9. Tổng quát: 1 + 2·log₂L với một chỗ lệch.' },
      { text: '16: hash của mọi lá', why: 'Đó là so phẳng tầng lá; cây cho phép bỏ qua các nhánh giống nhau.' },
      { text: '31: toàn bộ cây', why: 'Chỉ gửi toàn bộ cây khi mọi nút đều khác (lệch rải khắp).' },
    ],
  },
  {
    id: 'runtime-deep.merkle-all-buckets-differ',
    phase: 'runtime-deep',
    lesson: 'merkle-tree',
    kind: 'debug',
    prompt:
      'Sau migration orders từ PostgreSQL cụm cũ sang cụm mới, job đối soát báo 1024/1024 bucket đều lệch. Lấy ngẫu nhiên 20 dòng so bằng mắt thì giống hệt. Câu SQL hai bên: md5(string_agg(id || \'|\' || status || \'|\' || created_at, \',\' ORDER BY id)). Nguyên nhân khả dĩ nhất?',
    options: [
      {
        text: 'Hai cụm đặt TimeZone session khác nhau nên created_at (timestamptz) in ra chuỗi khác',
        correct: true,
        why: 'Ép timestamptz sang text phụ thuộc tham số TimeZone của session. Lệch toàn bộ, đồng đều, mà dữ liệu giống nhau = lỗi chuẩn hoá. SET TIME ZONE \'UTC\' ở cả hai bên.',
      },
      {
        text: 'Migration hỏng toàn bộ, phải chạy lại',
        why: '20 dòng lấy ngẫu nhiên đều giống: dữ liệu khó mà hỏng ở mọi bucket. Nghi cách hash trước khi nghi dữ liệu.',
      },
      {
        text: 'md5 va chạm',
        why: 'Va chạm làm hai bucket KHÁC nhau ra cùng hash (bỏ sót), không làm bucket giống nhau ra hash khác.',
      },
      {
        text: 'Thiếu ORDER BY trong string_agg',
        why: 'Câu SQL đã có ORDER BY id. Đây là nguyên nhân hay gặp khác, nhưng không phải ở tình huống này.',
      },
    ],
  },
  {
    id: 'runtime-deep.merkle-false-diff-causes',
    phase: 'runtime-deep',
    lesson: 'merkle-tree',
    kind: 'multi',
    prompt: 'Dữ liệu hai bên thực sự giống nhau. Điều nào có thể làm hash bucket hai bên KHÁC nhau (báo lệch giả)?',
    options: [
      {
        text: 'string_agg không có ORDER BY',
        correct: true,
        why: 'Postgres nối theo thứ tự quét (phụ thuộc vị trí vật lý, plan song song), khác nhau giữa hai cụm.',
      },
      {
        text: 'Cột numeric bên này lưu 10.5, bên kia 10.50 (scale khác nhau)',
        correct: true,
        why: 'Giá trị bằng nhau nhưng in ra chuỗi khác. Chuẩn hoá về cùng scale trước khi hash.',
      },
      {
        text: 'Hai bên chọn bucket_size khác nhau',
        correct: true,
        why: 'Bucket i hai bên chứa dải khoá khác nhau nên hash không thể so được.',
      },
      {
        text: 'Dùng md5 thay cho SHA-256',
        why: 'Cả hai đều tất định: cùng đầu vào cùng hash. Chọn hàm chỉ ảnh hưởng xác suất va chạm và khả năng chống làm giả.',
      },
      {
        text: 'Bảng ở hai bên nằm trên đĩa với thứ tự vật lý khác nhau, nhưng câu hash có ORDER BY id',
        why: 'ORDER BY id khử đúng sự khác biệt này. Thứ tự vật lý chỉ gây hại khi không sắp.',
      },
    ],
  },
  {
    id: 'runtime-deep.merkle-repair-order',
    phase: 'runtime-deep',
    lesson: 'merkle-tree',
    kind: 'order',
    prompt: 'Xếp các bước một lần đối soát bằng Merkle tree giữa hai DB đang chạy production.',
    steps: [
      'Hai bên thống nhất bucket_size, hàm hash và định dạng chuẩn hoá',
      'Mỗi bên quét trong một snapshot và tính hash lá theo ORDER BY khoá',
      'Mỗi bên ghép cặp lên tới root',
      'So root rồi đi xuống, chỉ hỏi con của các nút khác hash',
      'Trong các bucket lệch, so hash từng dòng để ra danh sách khoá',
      'Chờ qua độ trễ replication, so lại các khoá đó; chỉ sửa khoá vẫn lệch',
    ],
    explain:
      'Cấu hình phải giống nhau trước khi hash, nếu không mọi bucket đều "lệch". Lá phải có trước tầng cha. Đi xuống chỉ có nghĩa khi cả hai cây đã xong. Danh sách khoá lệch đầu tiên có thể chứa lệch tạm thời do ghi đang chạy, nên so lại trước khi ghi đè.',
  },
  {
    id: 'runtime-deep.merkle-bandwidth',
    phase: 'runtime-deep',
    lesson: 'merkle-tree',
    kind: 'estimate',
    prompt:
      'Bảng 1.000.000 dòng, chia 1.024 bucket bằng nhau (cây độ sâu 10), hash 16 B, hash một dòng (id + md5) 24 B. Có đúng 1 dòng lệch. Ước lượng tổng số byte qua mạng để tìm ra dòng đó (hash cây + hash dòng của bucket lệch), bỏ qua overhead giao thức.',
    answer: 23_800,
    unit: 'byte',
    tolerance: 1.5,
    solution:
      'Hash cây: 1 + 2 × 10 = 21 hash × 16 B = 336 B. Bucket lệch có 1.000.000 / 1.024 ≈ 977 dòng × 24 B ≈ 23.400 B. Tổng ≈ 23.800 B (~23 KB), so với ~24 MB nếu gửi hash mọi dòng. Phần lớn chi phí nằm ở tầng hash dòng: tăng độ sâu sẽ giảm nó.',
  },
  {
    id: 'runtime-deep.merkle-review-sql',
    phase: 'runtime-deep',
    lesson: 'merkle-tree',
    kind: 'review',
    prompt:
      'Câu SQL tính hash lá chạy trên cả DB nguồn và DB đích (PostgreSQL) để đối soát bảng payments. Đánh dấu các dòng làm kết quả sai (báo lệch giả hoặc bỏ sót lệch thật).',
    lines: [
      'BEGIN ISOLATION LEVEL REPEATABLE READ;',
      'SELECT (id - 1) / 10000 AS bucket,',
      '       count(*) AS n,',
      '       md5(string_agg(',
      "         id || '|' || status || '|' || amount || '|' || note,",
      "         ','))  AS hash",
      'FROM payments',
      "WHERE created_at < now() - interval '10 minutes'",
      'GROUP BY 1',
      'ORDER BY 1;',
      'COMMIT;',
    ],
    bugs: [
      {
        line: 5,
        why: 'note thường NULL; id || … || NULL ra NULL và string_agg bỏ qua giá trị NULL: dòng đó biến mất khỏi hash, lệch thật ở dòng này bị bỏ sót. Dùng row(id, status, amount, note)::text hoặc coalesce.',
      },
      {
        line: 6,
        why: "string_agg thiếu ORDER BY id: thứ tự nối phụ thuộc cách quét, hai bên ra hash khác dù dữ liệu giống. Phải là string_agg(…, ',' ORDER BY id).",
      },
      {
        line: 8,
        why: 'now() là thời điểm bắt đầu transaction ở MỖI bên; chạy lệch nhau vài giây thì tập dòng được lọc khác nhau. Dùng một mốc thời gian cố định truyền vào làm tham số cho cả hai bên.',
      },
    ],
    explain:
      'Hash lá phải tất định trên cả hai bên: cùng tập dòng (mốc thời gian cố định), cùng thứ tự (ORDER BY khoá), cùng định dạng (row(...)::text, SET TIME ZONE, scale numeric). REPEATABLE READ và GROUP BY/ORDER BY bucket ở đây là đúng.',
  },
  {
    id: 'runtime-deep.merkle-when-not',
    phase: 'runtime-deep',
    lesson: 'merkle-tree',
    kind: 'tradeoff',
    prompt:
      'Một job ETL lỗi đã ghi sai cột currency cho khoảng 40% dòng trong bảng 5 triệu dòng ở DB đích, rải đều theo id. Bạn cần đưa đích khớp lại với nguồn. Cách nào hợp lý nhất?',
    options: [
      {
        text: 'Chạy đối soát Merkle độ sâu 15 rồi sửa từng dòng lệch',
        why: 'Lệch rải khắp nên gần như mọi bucket đều khác: cây không cắt tỉa được gì, vẫn phải so hash từng dòng của hầu hết bảng rồi upsert 2 triệu dòng từng cái.',
      },
      {
        text: 'Copy lại cả bảng (hoặc cả cột) từ nguồn bằng COPY vào bảng tạm rồi đổi tên/UPDATE … FROM, sau đó chạy Merkle một lần để xác nhận root khớp',
        correct: true,
        why: 'Khi tỉ lệ lệch lớn, copy toàn bộ rẻ và đơn giản hơn. Merkle vẫn hữu ích ở bước cuối: một lần so root để chứng minh đã khớp.',
      },
      {
        text: 'So count(*) và sum(amount) hai bên, khớp thì coi như xong',
        why: 'Cột currency sai không đổi count hay sum(amount). Tổng hợp thô không phát hiện lệch giá trị.',
      },
      {
        text: 'Giảm độ sâu cây xuống 2 để chạy nhanh hơn',
        why: 'Ít bucket hơn chỉ làm mỗi bucket lệch chứa nhiều dòng hơn; không giải quyết được việc gần như toàn bảng lệch.',
      },
    ],
  },
];
