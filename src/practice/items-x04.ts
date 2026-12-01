import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x04). */
export const ITEMS_X04: PracticeItem[] = [
  /* ================= dev-tools: Big-O ================= */
  {
    id: 'dev-tools.bigo-import-scale',
    phase: 'dev-tools',
    lesson: 'big-o',
    kind: 'predict',
    prompt:
      'API nhập đơn kiểm tra mã trùng bằng code dưới. Trên staging, lô 2.000 mã (so với 2.000 mã đã có) chạy hết 40 ms. Đối tác lớn gửi lô 200.000 mã, hệ thống cũng đã có khoảng 200.000 đơn. Request này sẽ mất khoảng bao lâu?',
    code: `const existing: string[] = await loadAllCodes();   // n mã
const dup = incoming.filter((x) => existing.includes(x)); // n mã`,
    options: [
      {
        text: 'Khoảng 4 giây: n tăng 100 lần thì thời gian tăng 100 lần',
        why: 'Đây là cách nghĩ tuyến tính. includes() là một vòng lặp ẩn bên trong filter(), nên việc tăng theo n × n: n gấp 100 thì việc gấp 10.000.',
      },
      {
        text: 'Vẫn cỡ 40 ms vì includes() của V8 đã được tối ưu',
        why: 'V8 tối ưu hằng số (so sánh nhanh hơn), không đổi được độ phức tạp. Array.includes vẫn phải quét tuần tự tới khi thấy.',
      },
      {
        text: 'Khoảng 400 giây: n gấp 100 nên số phép so sánh gấp 100² = 10.000 lần, vượt xa mọi timeout',
        correct: true,
        why: '40 ms × 10.000 = 400 s. Gateway cắt ở 30–60 s, client nhận 504 rồi retry, làm server càng quá tải. Sửa bằng new Set(existing) để còn O(n): vài chục ms.',
      },
      {
        text: 'Khoảng 0,3 giây vì tăng theo n log n',
        why: 'n log n là độ phức tạp của sắp xếp hoặc tìm nhị phân trong vòng lặp. Ở đây không có sắp xếp hay chia đôi nào, mỗi includes() quét tuyến tính.',
      },
    ],
  },
  {
    id: 'dev-tools.bigo-blocklist-cpu',
    phase: 'dev-tools',
    lesson: 'big-o',
    kind: 'debug',
    prompt:
      'Job lọc đơn hàng mỗi đêm chạy 3 phút. Sau khi danh sách user bị chặn tăng từ 500 lên 50.000, job chạy hơn 5 giờ, CPU 100% một lõi, DB gần như rảnh. Số đơn mỗi đêm vẫn khoảng 2 triệu. Nguyên nhân và cách sửa đúng nhất?',
    code: `List<Long> blocked = blockRepo.findAllUserIds();   // 50.000 id
for (Order o : orders) {                           // 2.000.000 đơn
    if (blocked.contains(o.getUserId())) continue;
    process(o);
}`,
    options: [
      {
        text: 'DB chậm khi trả 50.000 id; cần thêm index cho bảng block',
        why: 'Truy vấn lấy danh sách chạy một lần và DB đang rảnh. Thời gian nằm ở CPU của job, không phải ở DB.',
      },
      {
        text: 'Thiếu song song: chia 2 triệu đơn cho 8 thread là đủ',
        why: 'Chia 8 thread chỉ giảm thời gian tối đa 8 lần (5 giờ còn ~40 phút) và tốn 8 lõi. Gốc vấn đề là thuật toán O(n × m) vẫn còn nguyên.',
      },
      {
        text: 'Cần tăng heap cho JVM vì List 50.000 phần tử quá lớn',
        why: '50.000 Long chỉ cỡ vài MB. Không có dấu hiệu GC hay thiếu bộ nhớ; CPU bận vì phép so sánh.',
      },
      {
        text: 'ArrayList.contains quét tuyến tính: 2 triệu × 50.000 = 10¹¹ phép so sánh. Đổi blocked thành HashSet để mỗi lần tra O(1)',
        correct: true,
        why: 'Trước đây 2 triệu × 500 = 10⁹ phép (vài phút). Danh sách tăng 100 lần nên thời gian tăng 100 lần. Với new HashSet<>(blocked), tổng chỉ còn ~2 triệu lần tra, chạy trong vài giây.',
      },
    ],
  },
  {
    id: 'dev-tools.bigo-one-off-search',
    phase: 'dev-tools',
    lesson: 'big-o',
    kind: 'tradeoff',
    prompt:
      'Script hỗ trợ vận hành nhận một mảng 1 triệu mã đơn (chưa sắp xếp, đọc từ file) và cần kiểm tra đúng MỘT mã có trong đó không, rồi thoát. Cách nào hợp lý nhất?',
    options: [
      {
        text: 'Quét tuyến tính một lượt: O(n), khoảng 1 triệu phép so sánh, xong trong vài ms',
        correct: true,
        why: 'Chỉ tra một lần thì mọi cách "chuẩn bị trước" đều tốn ít nhất O(n) rồi mới tra. Quét thẳng là ít việc nhất.',
      },
      {
        text: 'Sắp xếp rồi tìm nhị phân vì O(log n) nhanh hơn O(n)',
        why: 'Tìm nhị phân chỉ O(log n) khi mảng đã sắp. Sắp xếp tốn O(n log n) ≈ 20 triệu phép, đắt hơn quét thẳng. Chỉ đáng khi sắp một lần, tra nhiều lần.',
      },
      {
        text: 'Đưa vào hash set rồi tra O(1)',
        why: 'Dựng set phải băm cả 1 triệu mã (O(n)) và tốn thêm hàng chục MB RAM, rồi mới tra một lần. Đáng khi tra nhiều lần, không phải một lần.',
      },
    ],
  },
  {
    id: 'dev-tools.bigo-hidden-quadratic',
    phase: 'dev-tools',
    lesson: 'big-o',
    kind: 'multi',
    prompt: 'Với n là số phần tử, những đoạn code nào có tổng độ phức tạp O(n²)?',
    options: [
      {
        text: 'Go: for _, x := range a { if slices.Contains(b, x) { … } } với len(a) ≈ len(b) ≈ n',
        correct: true,
        why: 'slices.Contains quét tuyến tính b, nằm trong vòng lặp n lần: n × n.',
      },
      {
        text: 'Node: while (queue.length) { const job = queue.shift(); handle(job); } với mảng n phần tử',
        correct: true,
        why: 'Array.shift() phải dời mọi phần tử còn lại về trước một ô, O(n) mỗi lần; gọi n lần thành O(n²). Dùng chỉ số đầu hàng hoặc một queue thật.',
      },
      {
        text: 'Java: String s = ""; for (String line : lines) s += line; với n dòng',
        correct: true,
        why: 'String bất biến: mỗi lần += tạo chuỗi mới và chép toàn bộ nội dung cũ, tổng ký tự chép tăng theo n². Dùng StringBuilder hoặc String.join.',
      },
      {
        text: 'Sắp xếp n phần tử rồi duyệt một lượt để tìm phần tử trùng kề nhau',
        why: 'Sắp xếp O(n log n) + duyệt O(n) = O(n log n), không phải O(n²).',
      },
      {
        text: 'Trong vòng lặp n lần, mỗi lần tìm nhị phân trên mảng đã sắp n phần tử',
        why: 'n lần × O(log n) = O(n log n). Ví dụ: n = 1 triệu chỉ ~20 triệu phép so sánh.',
      },
      {
        text: 'Dựng HashSet từ n phần tử rồi tra n lần',
        why: 'n lần chèn + n lần tra, mỗi lần O(1) trung bình: tổng O(n).',
      },
    ],
  },
  {
    id: 'dev-tools.bigo-growth-order',
    phase: 'dev-tools',
    lesson: 'big-o',
    kind: 'order',
    prompt: 'Sắp xếp các thao tác sau theo số bước khi n = 1 triệu, từ ÍT nhất tới NHIỀU nhất.',
    steps: [
      'Lấy giá trị theo khoá trong hash map: O(1)',
      'Tìm một khoá trong B-tree index: O(log n)',
      'Quét toàn bảng không có index: O(n)',
      'Sắp xếp toàn bộ bản ghi: O(n log n)',
      'So từng cặp bản ghi để tìm trùng: O(n²)',
      'Thử mọi tập con của n bản ghi: O(2ⁿ)',
    ],
    explain:
      'Với n = 10⁶: O(1) ≈ 1 bước, O(log n) ≈ 20, O(n) = 10⁶, O(n log n) ≈ 2×10⁷, O(n²) = 10¹², còn O(2ⁿ) là con số không bao giờ chạy xong. Ở ~10⁸ thao tác/giây, O(n²) đã là khoảng 3 giờ.',
  },
  {
    id: 'dev-tools.bigo-nested-seconds',
    phase: 'dev-tools',
    lesson: 'big-o',
    kind: 'estimate',
    prompt:
      'Hai vòng lặp lồng nhau so mọi mã trong lô 50.000 mã với 50.000 mã đã có (không dừng sớm). Giả định máy làm khoảng 10⁸ phép so sánh chuỗi mỗi giây. Request mất bao nhiêu giây?',
    answer: 25,
    unit: 'giây',
    solution:
      'Số phép so sánh = 50.000 × 50.000 = 2,5 × 10⁹. Chia cho 10⁸ phép/giây = 25 giây: sát timeout 30 s của gateway. Lô 60.000 mã là vượt (36 s). Đổi sang hash set: 100.000 thao tác ≈ 1 ms.',
  },
  {
    id: 'dev-tools.bigo-review-import',
    phase: 'dev-tools',
    lesson: 'big-o',
    kind: 'review',
    prompt:
      'Review hàm nhập đơn (Node.js + pg). Bảng orders có 3 triệu dòng, mỗi lô nhập 5.000–20.000 dòng, có index trên orders.code và users.id. Đánh dấu các dòng gây vấn đề hiệu năng nghiêm trọng khi dữ liệu lớn.',
    lines: [
      'async function importOrders(rows: Row[]) {',
      '  const all = await db.query("SELECT code FROM orders");',
      '  const codes: string[] = all.rows.map((r) => r.code);',
      '  const result = [];',
      '  for (const row of rows) {',
      '    if (codes.includes(row.code)) continue;',
      '    const u = await db.query("SELECT * FROM users WHERE id = $1", [row.userId]);',
      '    result.push({ ...row, user: u.rows[0] });',
      '  }',
      '  result.sort((a, b) => a.createdAt - b.createdAt);',
      '  return result;',
      '}',
    ],
    bugs: [
      { line: 2, why: 'Kéo cả 3 triệu mã về RAM ở mỗi lần nhập, dù chỉ cần biết 5.000–20.000 mã của lô. Tốn mạng, RAM, và chậm dần khi bảng lớn lên.' },
      { line: 6, why: 'codes.includes quét mảng 3 triệu phần tử cho mỗi dòng: 20.000 × 3 triệu = 6 × 10¹⁰ phép so sánh, chạy nhiều phút.' },
      { line: 7, why: 'N+1 query: mỗi dòng một round-trip DB (~1 ms), 20.000 dòng là ~20 s chỉ để chờ mạng, dù mỗi query đều dùng index.' },
    ],
    explain:
      'Gom thành truy vấn theo lô: SELECT code FROM orders WHERE code = ANY($1) với mảng mã của lô rồi đưa kết quả vào một Set; lấy user bằng SELECT * FROM users WHERE id = ANY($1) rồi dựng Map theo id. Tổng còn 2 round-trip và O(n) trong RAM. Dòng sort là O(n log n), không đáng lo.',
  },
  {
    id: 'dev-tools.bigo-explain-open',
    phase: 'dev-tools',
    lesson: 'big-o',
    kind: 'open',
    prompt: 'Big-O là gì? Vì sao khi tính Big-O ta bỏ hằng số, và khi nào hằng số lại là thứ quyết định trong backend?',
    answer:
      'Big-O mô tả số thao tác (hoặc bộ nhớ) tăng thế nào khi kích thước đầu vào n tăng, thường xét trường hợp xấu nhất. Ta đếm thao tác thành f(n) rồi chỉ giữ số hạng tăng nhanh nhất và bỏ hằng số, vì khi n lớn số hạng đó lấn át tất cả và hằng số phụ thuộc máy, ngôn ngữ. Ví dụ 3n² + 50n thành O(n²): n gấp 10 thì việc gấp 100. Nhưng Big-O không cho thời gian tuyệt đối: ở n nhỏ, hoặc khi hằng số chênh rất lớn thì hằng số quyết định. Điển hình là N+1 query: O(n) nhưng mỗi bước là một round-trip DB ~1 ms, chậm hơn cả vòng lồng nhau O(n²) trong RAM (~10 ns mỗi bước) cho tới khi n cỡ 100.000. Vì vậy vừa phân tích Big-O, vừa đo ở hai cỡ n để kiểm chứng.',
    points: [
      'Big-O đo tốc độ tăng của số thao tác/bộ nhớ theo n, thường là trường hợp xấu nhất',
      'Giữ số hạng tăng nhanh nhất, bỏ hằng số vì chúng không đổi khi n tăng',
      'Hằng số quyết định ở n nhỏ hoặc khi chênh lệch lớn, vd I/O (1 ms) so với thao tác RAM (10 ns)',
      'N+1 query là O(n) nhưng có thể chậm hơn O(n²) trong RAM',
      'Kiểm chứng bằng đo ở 2–3 cỡ n và xem tỉ lệ thời gian',
    ],
  },

  /* ================= dev-tools: Hash table ================= */
  {
    id: 'dev-tools.hash-java-resize-point',
    phase: 'dev-tools',
    lesson: 'hash-table',
    kind: 'predict',
    prompt:
      'new HashMap<String, User>() rồi put lần lượt 13 khoá khác nhau. Java HashMap mặc định có 16 bucket, load factor 0,75. Lần put nào làm bảng mở rộng, và mở rộng thành bao nhiêu bucket?',
    options: [
      {
        text: 'Lần put thứ 12, lên 32 bucket',
        why: 'Ngưỡng là 16 × 0,75 = 12 và HashMap chỉ resize khi size VƯỢT ngưỡng (++size > threshold). Sau lần put thứ 12 size = 12, chưa vượt.',
      },
      {
        text: 'Lần put thứ 17, khi 16 bucket đã đầy, lên 32 bucket',
        why: 'Hash table không đợi đầy mới mở rộng: load factor cao thì chuỗi va chạm dài. HashMap mở rộng ngay khi size vượt 75% số bucket.',
      },
      {
        text: 'Lần put thứ 13, lên 32 bucket và mọi khoá được rehash',
        correct: true,
        why: 'Sau put thứ 13, size = 13 > 12 nên resize() gấp đôi lên 32 và chia lại các khoá (mỗi khoá ở chỗ cũ i hoặc chuyển sang i + 16). Biết trước số khoá thì dùng HashMap.newHashMap(n) (Java 19+) để tránh resize.',
      },
      {
        text: 'Lần put thứ 13, lên 17 bucket (thêm một bucket mỗi lần)',
        why: 'Tăng từng chút làm mỗi lần resize vẫn phải rehash toàn bộ, tổng chi phí thành O(n²). Gấp đôi mới giữ chi phí chèn O(1) amortized; Java còn cần số bucket là lũy thừa của 2 để dùng h & (n − 1).',
      },
    ],
  },
  {
    id: 'dev-tools.hash-bad-hashcode',
    phase: 'dev-tools',
    lesson: 'hash-table',
    kind: 'debug',
    prompt:
      'Cache trong RAM dùng HashMap<CartKey, Cart> với khoảng 200.000 giỏ hàng. Sau một lần refactor CartKey, p99 của API giỏ hàng tăng từ 3 ms lên 400 ms, profiler chỉ vào HashMap.get và CartKey.equals. Nguyên nhân khả dĩ nhất?',
    code: `record CartKey(long userId, String status) {
    @Override public int hashCode() { return status.hashCode(); }
}`,
    options: [
      {
        text: 'hashCode chỉ dựa vào status (vài giá trị như ACTIVE, CHECKOUT), nên 200.000 khoá dồn vào vài bucket; mỗi get phải gọi equals dọc chuỗi/cây rất dài',
        correct: true,
        why: 'Hàm băm có ít giá trị khác nhau thì bảng băm thành vài danh sách khổng lồ. Java đổi bucket dài thành cây nên mỗi get còn O(log n), nhưng với khoá không Comparable vẫn rất chậm. Sửa: bỏ hashCode tự viết để record tự sinh từ cả userId và status, hoặc Objects.hash(userId, status).',
      },
      {
        text: 'Map quá lớn, cần tăng initial capacity',
        why: 'Thêm bucket không giúp gì khi mọi khoá cho cùng vài giá trị hash: chúng vẫn rơi vào cùng vài bucket sau mỗi lần resize.',
      },
      {
        text: 'Record trong Java chậm hơn class thường khi làm khoá',
        why: 'Record chỉ là class bất biến được sinh sẵn equals/hashCode. Vấn đề là hashCode bị ghi đè bằng phiên bản tồi.',
      },
      {
        text: 'GC chạy nhiều do 200.000 object',
        why: 'Profiler chỉ vào get/equals chứ không phải GC. 200.000 object nhỏ là bình thường với JVM.',
      },
    ],
  },
  {
    id: 'dev-tools.hash-pick-structure',
    phase: 'dev-tools',
    lesson: 'hash-table',
    kind: 'tradeoff',
    prompt:
      'Rate limiter trong RAM: mỗi request phải tăng bộ đếm theo IP và kiểm tra vượt ngưỡng chưa. Có khoảng 100.000 IP đang hoạt động, không cần duyệt theo thứ tự. Chọn cấu trúc dữ liệu nào?',
    options: [
      {
        text: 'Mảng đã sắp xếp theo IP, tra bằng tìm nhị phân',
        why: 'Tra O(log n) ổn, nhưng thêm IP mới phải chèn giữa mảng và dời phần tử: O(n) mỗi lần, quá đắt khi IP mới xuất hiện liên tục.',
      },
      {
        text: 'Cây cân bằng (TreeMap / BTreeMap) theo IP',
        why: 'Đúng và O(log n), nhưng ta không cần thứ tự hay truy vấn khoảng. Trả giá log n so sánh và nhiều con trỏ cho tính năng không dùng.',
      },
      {
        text: 'Hash map IP → bộ đếm (trong Go/Java có khoá hoặc bản concurrent)',
        correct: true,
        why: 'Chỉ cần tra/cập nhật đúng khoá: O(1) trung bình, đúng thứ hash table giỏi nhất. Nhớ dùng bản an toàn khi nhiều thread (ConcurrentHashMap, sync.Map hoặc mutex) và hash có seed (mặc định của Go, Rust, .NET) để chống HashDoS.',
      },
      {
        text: 'Danh sách liên kết các cặp (IP, đếm)',
        why: 'Mỗi request phải quét O(n): 100.000 IP × hàng nghìn request/giây là hàng trăm triệu phép so sánh mỗi giây.',
      },
    ],
  },
  {
    id: 'dev-tools.hash-truths',
    phase: 'dev-tools',
    lesson: 'hash-table',
    kind: 'multi',
    prompt: 'Những phát biểu nào về hash table là ĐÚNG?',
    options: [
      {
        text: 'Gấp đôi capacity mỗi lần resize giữ chi phí chèn O(1) amortized, dù riêng lần chèn kích hoạt resize tốn O(n)',
        correct: true,
        why: 'Tổng công rehash 8 + 16 + 32 + … luôn nhỏ hơn 2n, chia đều cho n lần chèn chỉ còn hằng số.',
      },
      {
        text: 'Khi resize chỉ cần chép mảng cũ vào nửa đầu mảng mới, không phải tính lại chỉ số',
        why: 'Chỉ số = h mod capacity; capacity đổi thì chỉ số đổi. Mỗi khoá phải được đặt lại (trong bảng lũy thừa 2: ở lại i hoặc sang i + capacity cũ).',
      },
      {
        text: 'Với linear probing, xoá một khoá phải để lại tombstone (hoặc dời các khoá phía sau), không được xoá trắng ô',
        correct: true,
        why: 'Ô trống làm Get dừng sớm và trả sai "không có" cho các khoá từng dò qua ô đó.',
      },
      {
        text: 'Kể cả với hàm băm tốt, tra cứu xấu nhất vẫn là O(n); O(1) là trung bình',
        correct: true,
        why: 'Về lý thuyết mọi khoá vẫn có thể va chạm. Hàm băm tốt (có seed) làm điều đó cực kỳ khó xảy ra, kể cả khi bị tấn công.',
      },
      {
        text: 'Hàm băm tồi đẩy mọi khoá vào một bucket thì chỉ cần tăng capacity là hết',
        why: 'Nếu mọi khoá cùng h thì h mod capacity cũng giống nhau với mọi capacity. Phải sửa hàm băm.',
      },
      {
        text: 'Duyệt map luôn trả khoá theo thứ tự chèn ở mọi ngôn ngữ',
        why: 'JS Map và Python dict giữ thứ tự chèn, nhưng Go cố tình xáo ngẫu nhiên, Java HashMap và Rust HashMap không đảm bảo thứ tự nào.',
      },
    ],
  },
  {
    id: 'dev-tools.hash-put-order',
    phase: 'dev-tools',
    lesson: 'hash-table',
    kind: 'order',
    prompt: 'Sắp xếp các bước bên trong map.put(key, value) của một hash table chaining (kiểu Java HashMap) theo đúng thứ tự.',
    steps: [
      'Tính hash của key (hashCode)',
      'Trộn bit cao xuống bit thấp: h ^ (h >>> 16)',
      'Lấy chỉ số bucket: h & (capacity − 1)',
      'Đi dọc chuỗi trong bucket, so equals với từng khoá; khoá đã có thì ghi đè value và dừng',
      'Nối node mới vào cuối chuỗi, tăng size',
      'Nếu size > capacity × 0,75: cấp mảng gấp đôi và rehash mọi khoá',
    ],
    explain:
      'Phải có hash trước mới tính được chỉ số; trộn bit trước khi lấy bit thấp để bit cao cũng có ảnh hưởng. Phải đi hết chuỗi để chắc khoá chưa tồn tại (map không chứa khoá trùng) rồi mới thêm. Kiểm tra load factor sau khi thêm, vì chính lần thêm đó có thể đẩy size vượt ngưỡng.',
  },
  {
    id: 'dev-tools.hash-dos-seconds',
    phase: 'dev-tools',
    lesson: 'hash-table',
    kind: 'estimate',
    prompt:
      'Kẻ tấn công gửi một body JSON có 40.000 khoá được chọn sao cho cùng hash với hàm băm cố định của server. Parser chèn từng khoá vào hash table chaining; mỗi lần chèn phải so với mọi khoá đã có trong chuỗi. Giả định ~10⁸ phép so sánh chuỗi mỗi giây. Một request như vậy chiếm CPU khoảng bao nhiêu giây?',
    answer: 8,
    unit: 'giây',
    tolerance: 3,
    solution:
      'Lần chèn thứ i so với i − 1 khoá trước: tổng ≈ n²/2 = 40.000² / 2 = 8 × 10⁸ phép so sánh. Chia 10⁸ phép/giây ≈ 8 giây CPU cho MỘT request vài trăm KB. Vài chục request đồng thời là đủ làm treo server. Cách chống: hash có seed ngẫu nhiên (SipHash…), giới hạn số khoá/kích thước body, Java đổi bucket dài thành cây.',
  },
  {
    id: 'dev-tools.hash-review-key',
    phase: 'dev-tools',
    lesson: 'hash-table',
    kind: 'review',
    prompt:
      'Review đoạn Java Spring dưới: một bean singleton cache đơn hàng trong RAM, nhận request từ nhiều thread của Tomcat. Đánh dấu các dòng sai.',
    lines: [
      'public final class OrderKey {',
      '  private String shopId;',
      '  private final long orderNo;',
      '  public OrderKey(String shopId, long orderNo) { this.shopId = shopId; this.orderNo = orderNo; }',
      '  public String getShopId() { return shopId; }',
      '  public void setShopId(String s) { this.shopId = s; }',
      '  @Override public boolean equals(Object o) {',
      '    return o instanceof OrderKey k && k.shopId.equals(shopId) && k.orderNo == orderNo;',
      '  }',
      '  @Override public int hashCode() { return shopId.length(); }',
      '}',
      '',
      'private final Map<OrderKey, Order> cache = new HashMap<>();',
      '',
      'Order find(OrderKey key) {',
      '  Order o = cache.get(key);',
      '  if (o == null) { o = repo.load(key); cache.put(key, o); }',
      '  key.setShopId(key.getShopId().toLowerCase());',
      '  return o;',
      '}',
    ],
    bugs: [
      { line: 10, why: 'hashCode chỉ dựa vào độ dài shopId: mọi shop có id cùng độ dài và mọi orderNo của cùng shop đều chung bucket. Phải băm cả shopId và orderNo: Objects.hash(shopId, orderNo).' },
      { line: 13, why: 'HashMap không an toàn khi nhiều thread cùng put: resize đồng thời làm mất dữ liệu hoặc hỏng cấu trúc. Dùng ConcurrentHashMap (và computeIfAbsent).' },
      { line: 18, why: 'Sửa trường tham gia hash/equals của khoá SAU khi đã put: khoá nằm ở bucket tính theo giá trị cũ, các lần get sau không tìm thấy và cache bị nạp lặp, rò bộ nhớ. Chuẩn hoá trước khi tạo khoá và để khoá bất biến.' },
    ],
    explain:
      'Khoá của hash map phải bất biến và có equals/hashCode nhất quán, băm đủ các trường: biến OrderKey thành record OrderKey(String shopId, long orderNo) với shopId đã chuẩn hoá từ đầu. Cache dùng chung giữa các thread thì dùng ConcurrentHashMap.computeIfAbsent(key, repo::load), hoặc Caffeine nếu cần giới hạn kích thước.',
  },
  {
    id: 'dev-tools.hash-explain-open',
    phase: 'dev-tools',
    lesson: 'hash-table',
    kind: 'open',
    prompt: 'Hash table hoạt động thế nào để tra cứu O(1)? Khi nào nó không còn O(1)?',
    answer:
      'Hash table là một mảng bucket cộng một hàm băm. Hàm băm biến khoá thành một số, lấy số đó mod số bucket (thường là h & (cap − 1)) ra chỉ số, rồi nhảy thẳng tới ô đó trong O(1). Va chạm là chắc chắn có, xử lý bằng chaining (mỗi bucket là một chuỗi) hoặc open addressing (dò ô khác, vd linear probing). Khi load factor vượt ngưỡng (Java 0,75) bảng gấp đôi và rehash mọi khoá; một lần chèn đắt O(n) nhưng trung bình vẫn O(1) amortized. Nó mất O(1) khi hàm băm tồi hoặc bị tấn công HashDoS làm mọi khoá dồn một bucket (tra thành O(n)), khi load factor quá cao hoặc nhiều tombstone, và ngay lúc resize. Vì vậy các runtime dùng hash có seed ngẫu nhiên và Java đổi bucket dài thành cây.',
    points: [
      'Mảng + hàm băm: khoá → h → chỉ số bucket (mod / AND), truy cập mảng O(1)',
      'Va chạm xử lý bằng chaining hoặc open addressing (probing)',
      'Load factor vượt ngưỡng thì gấp đôi và rehash; chèn O(1) amortized',
      'Hàm băm tồi hoặc HashDoS làm tra cứu thành O(n)',
      'Chống bằng hash có seed ngẫu nhiên, Java đổi bucket dài thành cây',
    ],
  },
];
