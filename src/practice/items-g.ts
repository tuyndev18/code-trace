import type { PracticeItem } from './types';

/** Câu luyện tập bổ sung cho các bài chưa có câu nào (đợt G). */
export const ITEMS_G: PracticeItem[] = [
  /* ================= observability: CPU, bộ nhớ, hệ điều hành ================= */

  /* ---------- branch-prediction ---------- */
  {
    id: 'observability.branch-bench-vs-prod',
    phase: 'observability',
    lesson: 'branch-prediction',
    kind: 'debug',
    prompt:
      'Hàm lọc giao dịch chạy 2 ns/bản ghi trong micro-benchmark, nhưng trên production cùng binary, cùng máy lại tốn 8 ns/bản ghi. Benchmark dùng mảng 1 triệu giá trị đã sắp xếp. perf stat cho kết quả như dưới. Nguyên nhân chính là gì?',
    code: `for x in records:
    if x.amount >= 128:      # điều kiện phụ thuộc dữ liệu
        sum += x.amount

# benchmark (mảng đã sắp xếp)
  branch-misses   0.4% of all branches
# production (dữ liệu thật, ngẫu nhiên)
  branch-misses  18.7% of all branches`,
    options: [
      {
        text: 'Dữ liệu production lớn hơn nên tràn cache L1/L2',
        why: 'Cả hai đều duyệt tuần tự một mảng, prefetcher xử lý tốt. Số liệu perf chỉ thẳng vào branch-miss chứ không phải cache-miss.',
      },
      {
        text: 'Benchmark có dữ liệu sắp xếp nên bộ dự đoán học thuộc mẫu; dữ liệu thật ngẫu nhiên làm nhánh đoán sai gần 1/5 lần, mỗi lần xả pipeline mất ~15–20 chu kỳ',
        correct: true,
        why: 'Nhánh đoán đúng gần như miễn phí, nhánh khó đoán mới đắt. Tỉ lệ miss 10–20% trong vòng lặp nóng là dấu hiệu nhánh phụ thuộc dữ liệu. Benchmark phải dùng dữ liệu giống thật; có thể thử dạng không nhánh (sum += x * (x >= 128)) rồi đo lại.',
      },
      {
        text: 'JIT/compiler chưa tối ưu xong trên production nên chạy chậm hơn',
        why: 'Đây là cùng một binary, và khác biệt nằm đúng ở tỉ lệ đoán nhánh sai. Warm-up không làm branch-miss tăng từ 0.4% lên 18.7%.',
      },
      {
        text: 'Lệnh if luôn đắt, cần bỏ hết if khỏi vòng lặp nóng',
        why: 'Hiểu nhầm phổ biến: benchmark có cùng lệnh if mà vẫn nhanh. Chỉ nhánh khó đoán mới tốn, nhánh dễ đoán gần như miễn phí.',
      },
    ],
  },
  {
    id: 'observability.branch-sort-before-filter',
    phase: 'observability',
    lesson: 'branch-prediction',
    kind: 'tradeoff',
    prompt:
      'Job đối soát chạy một lần mỗi đêm: đọc 5 triệu bản ghi theo thứ tự ngẫu nhiên, lọc một lượt theo ngưỡng số tiền rồi tổng hợp. Đồng nghiệp đọc được rằng "vòng lọc trên mảng đã sắp xếp nhanh hơn vài lần" và đề xuất sắp xếp trước. Bạn chọn gì?',
    options: [
      {
        text: 'Sắp xếp trước, vì vòng lọc sau đó nhanh hơn vài lần nhờ nhánh dễ đoán',
        why: 'Vòng lọc nhanh hơn thật, nhưng sắp xếp tốn O(n log n), đắt hơn nhiều so với một lượt lọc O(n). Chỉ đáng khi lọc nhiều lần trên cùng dữ liệu.',
      },
      {
        text: 'Thêm gợi ý [[likely]] / __builtin_expect cho nhánh if',
        why: 'Gợi ý chỉ giúp compiler xếp đường hay đi liền mạch khi một hướng thật sự chiếm đa số. Với điều kiện ngẫu nhiên khoảng 50/50, nó không làm nhánh dễ đoán hơn.',
      },
      {
        text: 'Không sắp xếp; nếu đo thấy branch-miss cao thì viết dạng không nhánh hoặc để compiler sinh cmov/SIMD, và đo trước khi sửa',
        correct: true,
        why: 'Một lượt lọc thì chi phí sắp xếp lớn hơn phần lợi. Cách hợp lý là đo perf stat -e branches,branch-misses, rồi mới chuyển sang code không nhánh nếu cần. Compiler/JIT thường đã tự làm việc này.',
      },
    ],
  },
  {
    id: 'observability.branch-prediction-explain',
    phase: 'observability',
    lesson: 'branch-prediction',
    kind: 'open',
    prompt:
      'Dự đoán rẽ nhánh là gì, vì sao CPU cần nó, và khi nào một backend engineer cần quan tâm tới nó?',
    answer:
      'CPU có pipeline dài 15–20 tầng và nạp nhiều lệnh mỗi chu kỳ, nhưng hướng của một lệnh if chỉ biết sau vài tầng; chờ thì phí hàng chục lệnh. Bộ dự đoán đoán trước hướng và CPU chạy suy đoán theo hướng đó; đoán sai thì xả pipeline, mất khoảng 15–20 chu kỳ. Bộ đếm 2-bit phải sai hai lần liên tiếp mới đổi ý, bộ dự đoán có lịch sử (gshare, TAGE) học được cả mẫu xen kẽ, nhưng không ai đoán được dữ liệu ngẫu nhiên. Phần lớn backend chờ mạng và DB nên hiếm khi bị giới hạn ở đây; nó đáng lo trong vòng lặp nóng như parse JSON/CSV, nén, lọc hàng triệu bản ghi. Khi đó đo bằng perf stat branch-misses, tỉ lệ 10–20% là dấu hiệu, và cách sửa là code không nhánh hoặc xử lý theo lô.',
    points: [
      'Pipeline dài cần biết lệnh kế tiếp trước khi nhánh được tính xong',
      'Đoán sai phải xả pipeline, mất khoảng 15–20 chu kỳ',
      'Nhánh đoán đúng gần như miễn phí; dữ liệu ngẫu nhiên mới đắt',
      'Chỉ đáng lo trong vòng lặp nóng xử lý nhiều dữ liệu',
      'Đo bằng perf stat branch-misses trước khi sửa',
    ],
  },

  /* ---------- cache-hierarchy ---------- */
  {
    id: 'observability.cache-row-vs-column',
    phase: 'observability',
    lesson: 'cache-hierarchy',
    kind: 'predict',
    prompt:
      'Ma trận int 4096×4096 lưu theo hàng (row-major). Hai hàm cùng tính tổng, cùng O(n²), chỉ khác thứ tự vòng lặp. Kết quả đo sẽ thế nào?',
    code: `# A: duyệt theo hàng
for i in 0..4095: for j in 0..4095: s += a[i][j]
# B: duyệt theo cột
for j in 0..4095: for i in 0..4095: s += a[i][j]`,
    options: [
      {
        text: 'Như nhau, vì cùng độ phức tạp và cùng số phép cộng',
        why: 'Hiểu nhầm hay gặp: O(n) giống nhau không có nghĩa tốc độ giống nhau. Phần lớn thời gian ở đây là chờ bộ nhớ, và thứ tự truy cập quyết định số cache miss.',
      },
      {
        text: 'B nhanh hơn vì CPU prefetch được cả cột',
        why: 'Phần tử cùng cột cách nhau 16 KB trong RAM, mỗi lần đọc rơi vào một cache line khác. Các line này còn tranh nhau cùng set nên bị đuổi trước khi cột kế tiếp dùng lại.',
      },
      {
        text: 'A nhanh hơn nhiều lần: mỗi cache line 64 B nạp 16 int liền nhau, A dùng hết cả 16 còn B gần như mỗi lần đọc là một miss',
        correct: true,
        why: 'Duyệt theo hàng tận dụng tính cục bộ không gian: 1 miss rồi 15 hit, prefetcher còn đoán trước được. Duyệt theo cột nhảy qua từng hàng, mỗi lần đọc kéo về 64 B mà chỉ dùng 4 B.',
      },
    ],
  },
  {
    id: 'observability.cache-false-sharing-counters',
    phase: 'observability',
    lesson: 'cache-hierarchy',
    kind: 'debug',
    prompt:
      'Mỗi worker thread tăng bộ đếm riêng của nó trong một mảng, không có khoá, không thread nào đụng ô của thread khác. Nhưng thêm thread thì throughput gần như không tăng, có lúc còn giảm. perf c2c báo nhiều HITM trên cùng một địa chỉ. Nguyên nhân?',
    code: `counters = new long[8]      # 8 ô × 8 B = 64 B
worker(k):                   # k = 0..7, mỗi thread một ô
    loop: counters[k] += 1

threads  1     2     4     8
Mops/s   410   380   300   260`,
    options: [
      {
        text: 'Cần khoá vì các thread đang ghi đè lên nhau',
        why: 'Mỗi thread chỉ ghi ô của mình nên không có race về dữ liệu. Thêm khoá chỉ làm chậm thêm, không chạm tới gốc vấn đề.',
      },
      {
        text: 'False sharing: 8 bộ đếm nằm chung một cache line 64 B, mỗi lần một lõi ghi thì coherence (MESI) huỷ bản ở các lõi khác; sửa bằng padding để mỗi bộ đếm một line riêng',
        correct: true,
        why: 'Phần cứng giữ nhất quán theo đơn vị cache line chứ không theo biến. Các lõi giành line qua lại liên tục. Đệm mỗi biến ra 64 B (hoặc @Contended trong Java) là cách sửa chuẩn.',
      },
      {
        text: 'Mảng quá lớn, không vừa L1 nên mỗi lần ghi là một lần đọc RAM',
        why: 'Mảng chỉ 64 B, vừa một cache line. Vấn đề không phải dung lượng mà là nhiều lõi cùng ghi vào một line.',
      },
      {
        text: 'Hệ điều hành lập lịch không đều, vài thread không được chạy',
        why: 'Lập lịch không giải thích được việc throughput giảm khi thêm thread, cũng không sinh ra HITM. HITM là dấu hiệu line bị sửa ở lõi khác.',
      },
    ],
  },
  {
    id: 'observability.cache-locality-backend',
    phase: 'observability',
    lesson: 'cache-hierarchy',
    kind: 'open',
    prompt:
      'Vì sao hai đoạn code cùng độ phức tạp có thể chênh nhau nhiều lần về tốc độ? Hiểu biết về cache CPU ảnh hưởng thế nào tới cách bạn chọn cấu trúc dữ liệu ở backend?',
    answer:
      'CPU nhanh hơn RAM rất nhiều: đọc L1 khoảng 1 ns, đọc RAM khoảng 60–100 ns, nên chương trình chậm thường vì chờ bộ nhớ chứ không vì tính toán. Cache nạp theo cache line 64 B, nên truy cập liền nhau (tính cục bộ) được nhiều hit, còn nhảy lung tung thì mỗi lần là một miss. Vì vậy mảng liền nhau thường thắng linked list, int[] thắng danh sách các object boxing, struct-of-arrays và database dạng cột thắng khi chỉ quét vài trường. B-tree dùng node rộng cũng vì lý do này. Khi nhiều thread ghi các biến chung một line thì bị false sharing, sửa bằng padding. Cùng tư duy hit/miss/working set áp dụng cho page cache, buffer pool và Redis.',
    points: [
      'RAM chậm hơn L1 khoảng trăm lần, chương trình hay chờ bộ nhớ',
      'Cache nạp theo line 64 B, truy cập liền nhau được nhiều hit',
      'Mảng liền nhau thắng linked list và object boxing',
      'False sharing khi nhiều thread ghi chung một line',
      'Cùng tư duy với page cache, buffer pool, Redis',
    ],
  },

  /* ---------- cas-lockfree ---------- */
  {
    id: 'observability.cas-version-rowcount',
    phase: 'observability',
    lesson: 'cas-lockfree',
    kind: 'debug',
    prompt:
      'Team đã thêm cột version để chống bán vượt tồn kho. Sản phẩm còn 1 cái, hai request đồng thời vẫn tạo ra 2 đơn. Lỗi nằm ở đâu?',
    code: `BEGIN;
SELECT stock, version FROM products WHERE id = 1;   -- stock = 1, version = 7
-- app: if stock > 0 ...
UPDATE products SET stock = stock - 1, version = version + 1
 WHERE id = 1 AND version = 7;
INSERT INTO orders (...) VALUES (...);
COMMIT;`,
    options: [
      {
        text: 'Phải nâng isolation lên SERIALIZABLE thì version mới có tác dụng',
        why: 'Optimistic locking không cần nâng isolation: điều kiện WHERE version = 7 đã đóng vai trò CAS. Vấn đề là kết quả của "CAS" đó bị bỏ qua.',
      },
      {
        text: 'Thiếu FOR UPDATE ở câu SELECT',
        why: 'FOR UPDATE là cách pessimistic, cũng sửa được, nhưng không phải lỗi của thiết kế này. Với version, không cần khoá dòng khi đọc.',
      },
      {
        text: 'Version tăng sai, phải đặt version = 8 cố định',
        why: 'version = version + 1 là đúng. Gán hằng số không đổi gì, request thứ hai vẫn không bị chặn nếu app không kiểm tra kết quả.',
      },
      {
        text: 'App không kiểm tra số dòng bị ảnh hưởng: UPDATE của request thứ hai trả về 0 dòng nhưng code vẫn INSERT đơn và COMMIT',
        correct: true,
        why: 'Số dòng bị ảnh hưởng chính là kết quả thành công/thất bại của CAS. 0 dòng nghĩa là xung đột: phải ROLLBACK rồi thử lại (đọc lại thấy stock = 0, trả 409). Quên kiểm tra thì có version cũng như không.',
      },
    ],
  },
  {
    id: 'observability.cas-hot-counter-contention',
    phase: 'observability',
    lesson: 'cas-lockfree',
    kind: 'tradeoff',
    prompt:
      'Service Java chạy 64 thread, mỗi request tăng một AtomicLong đếm tổng request. Profiling dưới tải cao cho thấy nhiều thời gian tốn vào chính phép tăng đó, perf c2c báo một cache line bị giành liên tục. Metric chỉ cần đọc mỗi 10 giây. Bạn chọn cách nào?',
    options: [
      {
        text: 'Thay bằng synchronized để thread ngủ thay vì quay CAS',
        why: 'Mutex dưới tranh chấp cao còn tốn context switch, và vẫn phải giành cùng một line. Không giải quyết điểm nóng.',
      },
      {
        text: 'Dùng bộ đếm chia nhỏ (LongAdder hoặc mỗi thread một ô có padding), cộng các ô lại khi đọc',
        correct: true,
        why: 'Gốc vấn đề là một biến nóng bị nhiều lõi ghi: line chạy qua lại giữa các lõi. Chia thành nhiều ô thì mỗi lõi ghi line riêng, đọc thì cộng lại. Đọc mỗi 10 giây nên chi phí cộng không đáng kể.',
      },
      {
        text: 'Giữ AtomicLong nhưng chuyển sang vòng CAS tự viết với get() rồi compareAndSet()',
        why: 'incrementAndGet bên dưới đã là một lệnh atomic. Vòng CAS tự viết còn tệ hơn vì thất bại và thử lại, vẫn tranh cùng một line.',
      },
      {
        text: 'Dùng biến long thường có volatile vì chỉ là số liệu thống kê',
        why: 'volatile chỉ đảm bảo nhìn thấy giá trị mới, không làm phép += nguyên tử: các lượt tăng bị mất. Và vẫn chung một line.',
      },
    ],
  },
  {
    id: 'observability.cas-aba-problem',
    phase: 'observability',
    lesson: 'cas-lockfree',
    kind: 'open',
    prompt:
      'Vấn đề ABA với CAS là gì? Cho ví dụ nó làm hỏng một stack lock-free và nêu các cách sửa.',
    answer:
      'CAS chỉ so sánh giá trị hiện tại, không biết lịch sử, nên nếu giá trị đi A → B → A trong lúc thread của mình đang chuẩn bị thì CAS vẫn thành công dựa trên giả định đã cũ. Ví dụ stack: T1 đọc top = A và next = B rồi bị preempt; T2 pop A, pop B, free B, rồi push A lại. T1 chạy tiếp, CAS(top, A, B) thành công vì top vẫn là A, nhưng B đã bị free nên top trỏ vào vùng nhớ rác và C bị mất. Cách sửa là gắn tag/version tăng mỗi lần đổi và CAS cả cặp (con trỏ, tag) 16 byte, hoặc dùng hazard pointers, epoch-based reclamation, RCU. Ở Java/Go thì GC đã chặn phần lớn trường hợp con trỏ; ABA về giá trị thì dùng AtomicStampedReference hoặc version, giống cột version trong optimistic locking.',
    points: [
      'CAS so sánh giá trị, không so sánh lịch sử',
      'Ví dụ: node bị pop, free rồi push lại đúng địa chỉ cũ',
      'Sửa bằng tag/version đi kèm, CAS cả cặp',
      'Hazard pointers, epoch-based reclamation hoặc GC',
    ],
  },

  /* ---------- cpu-pipeline ---------- */
  {
    id: 'observability.pipeline-load-use-stall',
    phase: 'observability',
    lesson: 'cpu-pipeline',
    kind: 'predict',
    prompt:
      'Pipeline 5 tầng (IF, ID, EX, MEM, WB) đã bật forwarding. Lệnh thứ hai dùng ngay giá trị mà lệnh thứ nhất vừa load từ bộ nhớ. Điều gì xảy ra?',
    code: `I1: LOAD R1, [R2]      # dữ liệu chỉ có sau tầng MEM
I2: ADD  R3, R1, R4    # cần R1 ở tầng EX`,
    options: [
      {
        text: 'Không stall: forwarding chuyển kết quả sang ngay nên I2 chạy liền sau I1',
        why: 'Forwarding chỉ cứu được khi kết quả đã có. Với LOAD, dữ liệu chỉ có sau tầng MEM, muộn hơn lúc I2 cần ở EX.',
      },
      {
        text: 'Vẫn stall 1 chu kỳ (load-use hazard); compiler thường chèn một lệnh độc lập vào giữa để lấp chỗ trống',
        correct: true,
        why: 'Load-use là dạng RAW mà forwarding không xoá hết được. Compiler sắp xếp lại lệnh, hoặc CPU out-of-order chạy lệnh độc lập phía sau, để không phí chu kỳ đó.',
      },
      {
        text: 'Stall cho tới khi I1 qua hết WB, giống như không có forwarding',
        why: 'Đó là trường hợp không có forwarding. Có forwarding thì kết quả từ MEM được chuyển thẳng vào EX, chỉ cần chờ 1 chu kỳ.',
      },
      {
        text: 'CPU báo lỗi vì hai lệnh dùng chung thanh ghi R1',
        why: 'Phụ thuộc dữ liệu giữa các lệnh là chuyện bình thường; phần cứng tự phát hiện hazard và chèn bubble, không có lỗi nào.',
      },
    ],
  },
  {
    id: 'observability.pipeline-low-ipc',
    phase: 'observability',
    lesson: 'cpu-pipeline',
    kind: 'debug',
    prompt:
      'Service tổng hợp số liệu báo CPU 100% liên tục. Đồng nghiệp muốn tối ưu các phép tính số học trong vòng lặp. Bạn đo được như sau. Kết luận nào đúng?',
    code: `$ perf stat -p 4121 sleep 10
  31,204,551,880  cycles
  12,481,820,752  instructions   #  0.40 insn per cycle
$ perf stat --topdown -p 4121 sleep 10
  retiring 18%  bad speculation 4%  frontend 6%  backend bound 72%`,
    options: [
      {
        text: 'CPU đang tính toán hết công suất, cần giảm số phép tính',
        why: 'Hiểu nhầm hay gặp: "CPU 100%" chỉ là OS thấy lõi bận. IPC 0.4 nghĩa là phần lớn chu kỳ lõi không hoàn thành lệnh nào.',
      },
      {
        text: 'Đoán nhánh sai là nút thắt chính, cần viết code không nhánh',
        why: 'Bad speculation chỉ 4%. Đọc số đo trước rồi mới chọn cách sửa.',
      },
      {
        text: 'Lõi phần lớn thời gian đứng chờ bộ nhớ (backend bound, IPC thấp); nên xem lại cách truy cập dữ liệu: cache miss, nhảy con trỏ, chuỗi load-use dài',
        correct: true,
        why: 'IPC dưới ~1 cùng backend bound 72% cho thấy pipeline bị stall chờ dữ liệu. Thứ làm CPU chờ lâu nhất thường là cache miss (hàng trăm chu kỳ), không phải hazard 1 chu kỳ. Tối ưu số học sẽ không đổi được gì.',
      },
    ],
  },
  {
    id: 'observability.pipeline-throughput-latency',
    phase: 'observability',
    lesson: 'cpu-pipeline',
    kind: 'open',
    prompt:
      'Pipeline làm CPU nhanh hơn bằng cách nào? Vì sao nó không làm từng lệnh nhanh hơn, và vì sao pipeline dài hơn không phải lúc nào cũng tốt hơn?',
    answer:
      'Pipeline chia việc xử lý một lệnh thành nhiều tầng ngắn và cho các lệnh liên tiếp chồng lên nhau, nên mỗi chu kỳ có thể hoàn thành một lệnh dù mỗi lệnh vẫn mất 5 chu kỳ: 5 lệnh × 5 tầng từ 25 chu kỳ còn 9 nếu không có hazard. Nó tăng thông lượng chứ không giảm độ trễ của từng lệnh, độ trễ còn hơi tăng vì thêm thanh ghi đệm giữa các tầng. Hazard làm ống phải chờ: data hazard (sửa bằng forwarding, nhưng load-use vẫn stall), control hazard (sửa bằng dự đoán rẽ nhánh). Ống càng dài thì mỗi lần đoán nhánh sai càng phải xả nhiều lệnh, Pentium 4 là ví dụ. Ở backend, cách đọc đúng là đo IPC: cao (2–4) là ống được tận dụng, thấp là đang chờ bộ nhớ hoặc đoán sai.',
    points: [
      'Chồng các tầng của nhiều lệnh để tăng thông lượng',
      'Độ trễ mỗi lệnh không giảm, thậm chí hơi tăng',
      'Hazard: forwarding giảm stall nhưng load-use vẫn phải chờ',
      'Ống dài hơn thì đoán nhánh sai tốn hơn',
      'Đo IPC để biết pipeline có được tận dụng',
    ],
  },

  /* ---------- garbage-collection ---------- */
  {
    id: 'observability.gc-old-gen-pause-p99',
    phase: 'observability',
    lesson: 'garbage-collection',
    kind: 'debug',
    prompt:
      'API Node.js có latency trung bình 20 ms nhưng p99 nhảy lên ~800 ms đều đặn mỗi khoảng 40 giây. Service giữ một cache trong process vài triệu object. Chạy với --trace-gc thấy log như dưới. Nguyên nhân hợp lý nhất?',
    code: `[1] Scavenge 48.1 (52.3) -> 41.0 (52.3) MB, 1.2 ms
[1] Scavenge 49.0 (53.1) -> 41.7 (53.1) MB, 1.4 ms
[1] Mark-Compact 1402.6 (1450.1) -> 1388.9 (1449.6) MB, 712.4 ms
[1] Scavenge 47.6 (52.0) -> 40.9 (52.0) MB, 1.1 ms`,
    options: [
      {
        text: 'Scavenger chạy quá thường xuyên, cần tăng kích thước vùng trẻ',
        why: 'Mỗi lần Scavenge chỉ 1–2 ms, không gây đỉnh 800 ms. Thủ phạm nằm ở dòng Mark-Compact.',
      },
      {
        text: 'Có đoạn code đồng bộ chặn event loop mỗi 40 giây',
        why: 'Có thể gây triệu chứng giống, nhưng log GC đã chỉ ra một lần dừng 712 ms trùng với đỉnh latency. Xem log GC trước khi đi tìm chỗ khác.',
      },
      {
        text: 'Mark-Compact của vùng già phải đánh dấu ~1,4 GB object còn sống trong cache, dừng ~700 ms; cần giảm số object sống (giới hạn cache, LRU, chuyển ra Redis)',
        correct: true,
        why: 'Chi phí GC tỉ lệ với số object sống, và Mark-Compact chỉ thu được ~14 MB nghĩa là gần như mọi thứ vẫn còn đi tới được từ root. Heap già lớn đầy object sống làm mỗi lần thu gom vùng già dừng lâu.',
      },
      {
        text: 'Rò rỉ bộ nhớ, sắp bị OOMKilled',
        why: 'Heap sau GC đứng quanh 1,39 GB chứ không tăng mãi. Đây là heap lớn ổn định gây pause dài, chưa phải rò rỉ.',
      },
    ],
  },
  {
    id: 'observability.gc-refcount-cycle',
    phase: 'observability',
    lesson: 'garbage-collection',
    kind: 'predict',
    prompt:
      'Một service dùng reference counting thuần (không có cycle collector), như Rust Rc hoặc shared_ptr trong C++. Mỗi request tạo một cặp Session và Connection trỏ mạnh vào nhau, cuối request biến cục bộ ra khỏi scope. Sau vài giờ điều gì xảy ra?',
    code: `handle(req):
    s = Session()
    c = Connection()
    s.conn = c        # rc(c) = 2
    c.session = s     # rc(s) = 2
    ...
    return            # s, c ra khỏi scope: rc(s) = 1, rc(c) = 1`,
    options: [
      {
        text: 'Bộ nhớ tăng mãi: rc của cả hai dừng ở 1 vì chúng giữ nhau, không bao giờ về 0 nên không bao giờ được thu hồi',
        correct: true,
        why: 'Reference counting không thu hồi được vòng tham chiếu. Sửa bằng tham chiếu yếu cho một chiều (Weak, weak_ptr) hoặc chủ động cắt vòng. Tracing GC (JVM, V8, Go) thì thu hồi được vì cả vòng không còn đi tới được từ root.',
      },
      {
        text: 'Hai object được thu hồi ngay khi hàm return, vì không còn biến nào trỏ tới',
        why: 'Đó là cách tracing GC nhìn: không đi tới được từ root. Reference counting chỉ nhìn bộ đếm, mà mỗi object vẫn còn một tham chiếu từ object kia.',
      },
      {
        text: 'Hai object được thu hồi ở lần GC kế tiếp khi heap đầy',
        why: 'Reference counting thuần không có pha thu gom theo đợt nào để cứu. Không có cycle collector thì vòng này nằm đó mãi.',
      },
    ],
  },
  {
    id: 'observability.gc-tracing-vs-refcount',
    phase: 'observability',
    lesson: 'garbage-collection',
    kind: 'open',
    prompt:
      'GC dạng mark & sweep quyết định object nào là rác thế nào? So sánh với reference counting, và giải thích vì sao ngôn ngữ có GC vẫn bị rò rỉ bộ nhớ.',
    answer:
      'Runtime không biết tương lai nên dùng một xấp xỉ an toàn: bắt đầu từ root (biến global, stack, thanh ghi), đánh dấu mọi object đi tới được, phần còn lại là rác và bị quét dọn. Reference counting thì thu hồi ngay khi bộ đếm về 0, khoảng dừng ngắn, nhưng tốn rc++/rc-- mỗi lần gán và rò rỉ với vòng tham chiếu; tracing thu được vòng nhưng chạy theo đợt và có thể stop-the-world. GC thật phân thế hệ vì hầu hết object chết trẻ, nén heap và chạy mark song song để pause chỉ còn vài ms. Rò rỉ trong ngôn ngữ có GC xảy ra vì object vẫn đi tới được từ root dù code không dùng nữa: Map cache không giới hạn, listener quên gỡ, setInterval không clear. Cách tìm là so sánh 2–3 heap snapshot dưới tải và xem ai đang giữ object.',
    points: [
      'Mark từ root, cái gì không đi tới được là rác',
      'Reference counting thu hồi ngay nhưng rò rỉ với vòng tham chiếu',
      'Tracing GC có pause; GC thế hệ dựa trên việc object chết trẻ',
      'Rò rỉ khi object vẫn đi tới được: cache không giới hạn, listener',
      'Tìm rò rỉ bằng so sánh heap snapshot',
    ],
  },

  /* ---------- mlfq ---------- */
  {
    id: 'observability.mlfq-gaming-quantum',
    phase: 'observability',
    lesson: 'mlfq',
    kind: 'predict',
    prompt:
      'Scheduler MLFQ áp dụng luật "nhả CPU trước khi hết quantum thì giữ mức". Một chương trình CPU-bound được sửa để cứ chạy 1,9 ms trong quantum 2 ms thì gọi một lệnh I/O vô nghĩa rồi chạy tiếp. Chuyện gì xảy ra?',
    options: [
      {
        text: 'Nó vẫn bị hạ xuống mức thấp vì scheduler nhận ra nó là job dài',
        why: 'Với luật 4b như vậy, scheduler chỉ nhìn từng lượt: lượt nào cũng nhả CPU trước khi hết quantum nên bộ đếm bị reset. MLFQ không thật sự biết job dài hay ngắn.',
      },
      {
        text: 'Nó chạy chậm hơn vì mỗi lần I/O phải chờ đĩa',
        why: 'I/O vô nghĩa có thể xong gần như tức thì. Cái lợi là giữ được mức ưu tiên cao, lớn hơn nhiều so với chút thời gian mất đi.',
      },
      {
        text: 'Priority boost định kỳ sẽ sửa được việc này',
        why: 'Boost đưa mọi job lên mức cao nhất, tức là giúp job khác thoát đói chứ không hạ được kẻ lừa. Kẻ lừa vốn đã ở mức cao nhất.',
      },
      {
        text: 'Nó ở mãi Q0 và chiếm gần hết CPU, job khác bị đói; cách vá là tính tổng thời gian đã dùng ở mỗi mức (allotment), hết allotment thì hạ dù nhả CPU sớm',
        correct: true,
        why: 'Đây là lỗ hổng "lừa scheduler". Đếm thời gian theo allotment bất kể chia thành bao nhiêu lượt thì nhả CPU sớm cũng không thoát bị hạ.',
      },
    ],
  },
  {
    id: 'observability.mlfq-batch-nice',
    phase: 'observability',
    lesson: 'mlfq',
    kind: 'tradeoff',
    prompt:
      'Mỗi đêm một job backup (tar + gzip toàn bộ /data) chạy chung VM với API. Trong lúc backup, p99 của API tăng từ 40 ms lên 300 ms; iostat cho thấy đĩa bận gần 100%, CPU cũng cao. Cách xử lý phù hợp nhất trên máy đó?',
    options: [
      {
        text: 'Chạy backup bằng nice -n 19 và ionice -c3 (hoặc SCHED_BATCH/SCHED_IDLE) để nó chỉ dùng CPU và đĩa khi rảnh',
        correct: true,
        why: 'Đây chính là nói cho scheduler biết job nào là batch thay vì để nó tự đoán. API chờ mạng phần lớn thời gian nên vẫn được chạy sớm; ionice -c3 giải quyết phần tranh đĩa mà nice không chạm tới.',
      },
      {
        text: 'Đặt API sang lớp real-time SCHED_FIFO để luôn chạy trước',
        why: 'Real-time luôn chạy trước mọi task thường; một vòng lặp bug ở lớp này có thể bỏ đói cả máy. Gần như không dùng cho app backend, và nó cũng không giải quyết tranh đĩa.',
      },
      {
        text: 'Không cần làm gì, scheduler sẽ tự học job backup là CPU-bound và hạ nó xuống',
        why: 'Scheduler có ưu đãi thread I/O-bound, nhưng không chia ưu tiên đĩa theo cách đó, và số đo cho thấy API đang chậm thật. Nói rõ ý định bằng nice/ionice thì chắc chắn hơn đoán.',
      },
      {
        text: 'Tăng số thread của API để có thêm lượt chạy',
        why: 'Thêm thread không làm đĩa rảnh hơn, còn tăng context switch. Vấn đề là ưu tiên giữa hai loại việc.',
      },
    ],
  },
  {
    id: 'observability.mlfq-rules-starvation',
    phase: 'observability',
    lesson: 'mlfq',
    kind: 'open',
    prompt:
      'MLFQ giải quyết bài toán gì của bộ lập lịch? Trình bày các luật chính, và giải thích lỗ hổng đói CPU cùng cách vá.',
    answer:
      'Scheduler muốn cả turnaround thấp như SJF lẫn response time thấp như Round Robin, nhưng OS không biết trước job dài bao lâu. MLFQ học từ hành vi: job mới vào mức cao nhất, mức cao chạy trước, cùng mức thì Round Robin; dùng hết quantum thì bị hạ một mức, nhả CPU sớm để chờ I/O thì giữ mức. Mức thấp có quantum dài hơn để job CPU-bound ít bị context switch. Nếu luôn có job tương tác ở mức trên, job ở mức dưới bị đói; priority boost định kỳ đưa mọi job về mức cao nhất để chống đói và cho job đổi tính cơ hội lên lại. Linux dùng CFS/EEVDF theo vruntime nhưng kết quả tương tự: job ngủ nhiều được chạy sớm khi thức dậy, nên API chờ mạng vẫn phản hồi nhanh.',
    points: [
      'Không biết trước độ dài job nên học từ hành vi',
      'Hết quantum thì hạ mức, nhả CPU sớm thì giữ mức',
      'Mức cao quantum ngắn, mức thấp quantum dài',
      'Đói CPU ở mức thấp, vá bằng priority boost định kỳ',
    ],
  },

  /* ---------- page-replacement ---------- */
  {
    id: 'observability.page-scan-flushes-lru',
    phase: 'observability',
    lesson: 'page-replacement',
    kind: 'debug',
    prompt:
      'Redis làm cache với maxmemory-policy allkeys-lru. Mỗi đêm 2:00 một job báo cáo đọc lần lượt toàn bộ 20 triệu key lịch sử (mỗi key một lần). Sáng ra hit rate tụt từ 95% xuống 40%, DB quá tải tới khoảng 9:00. Nguyên nhân và cách sửa?',
    code: `02:00  report-job: GET order:* (20M key, đọc 1 lần)
02:40  INFO stats  evicted_keys: +6,100,000
08:00  keyspace_hits/(hits+misses) = 0.40`,
    options: [
      {
        text: 'Job quét một lượt làm mọi key lịch sử thành "vừa dùng gần đây", LRU đuổi các key nóng ra; chuyển sang allkeys-lfu hoặc cho job đọc thẳng DB/replica thay vì qua cache',
        correct: true,
        why: 'Full scan "xả" sạch cache LRU: key chỉ dùng một lần lại đẩy key dùng thường xuyên ra ngoài. LFU nhớ tần suất nên key dùng một lần không thắng key nóng; cùng ý tưởng với midpoint insertion của InnoDB và ring buffer cho seq scan của PostgreSQL.',
      },
      {
        text: 'Redis không chạy LRU chính xác mà chỉ lấy mẫu, cần tăng maxmemory-samples lên 50',
        why: 'Lấy mẫu chính xác hơn cũng không cứu được: với LRU chính xác, key vừa bị quét vẫn là key mới dùng nhất. Vấn đề là chính sách LRU, không phải độ chính xác.',
      },
      {
        text: 'Các key nóng hết TTL đúng lúc đêm, cần tăng TTL',
        why: 'evicted_keys tăng 6,1 triệu ngay lúc job chạy: key bị đuổi vì thiếu bộ nhớ, không phải hết hạn.',
      },
    ],
  },
  {
    id: 'observability.page-thrashing',
    phase: 'observability',
    lesson: 'page-replacement',
    kind: 'debug',
    prompt:
      'Máy 8 GB chạy thêm một service mới. Từ đó mọi request chậm gấp chục lần, nhưng CPU lại chủ yếu nằm ở trạng thái chờ. vmstat như dưới. Chẩn đoán nào đúng?',
    code: `$ vmstat 1
 r  b   swpd   free  cache   si    so   us sy id wa
 1  9  3.1G    90M   120M  4200  3900  4  6 22 68
$ sar -B 1
 majflt/s 2850   pgscank/s 91000`,
    options: [
      {
        text: 'CPU không đủ, cần thêm core',
        why: 'us chỉ 4%, phần lớn thời gian là wa (chờ I/O). Thêm core không giúp gì.',
      },
      {
        text: 'Thrashing: working set của các tiến trình lớn hơn RAM, gần như mọi truy cập là page fault phải đọc từ swap; cần giảm bộ nhớ dùng hoặc thêm RAM/tách service',
        correct: true,
        why: 'si/so hàng nghìn mỗi giây, majflt cao, kernel quét trang liên tục, page cache chỉ còn 120 MB. Đây là dấu hiệu kinh điển: CPU rảnh mà mọi thứ cực chậm vì chờ đĩa.',
      },
      {
        text: 'Đĩa sắp hỏng nên I/O chậm',
        why: 'Đĩa bận vì swap-in/swap-out, không phải vì chậm bất thường. Triệu chứng bắt đầu đúng lúc thêm service ăn RAM.',
      },
      {
        text: 'Page cache chiếm hết RAM, cần drop_caches',
        why: 'Page cache chỉ còn 120 MB: kernel đã đuổi gần hết trang sạch rồi. Cái thiếu là RAM cho heap/stack (trang anonymous) của các tiến trình.',
      },
    ],
  },
  {
    id: 'observability.page-replacement-os-reality',
    phase: 'observability',
    lesson: 'page-replacement',
    kind: 'open',
    prompt:
      'So sánh FIFO, LRU và OPT trong thay trang. Vì sao hệ điều hành thật không cài LRU chính xác, và điều này liên quan gì tới cache ở backend?',
    answer:
      'Khi RAM đầy, kernel phải chọn một trang để đuổi; chọn sai thì vài lệnh sau lại page fault, mỗi lần tốn cỡ mili giây. FIFO đuổi trang vào sớm nhất, đơn giản nhưng đuổi cả trang đang dùng liên tục và bị dị thường Belady (thêm frame mà lỗi nhiều hơn). LRU đuổi trang lâu nhất chưa dùng, gần với OPT khi chương trình có tính cục bộ; OPT đuổi trang lâu nhất nữa mới dùng nhưng cần biết tương lai nên chỉ là mốc so sánh. LRU chính xác phải cập nhật thứ tự ở mỗi lần truy cập bộ nhớ, quá đắt, nên OS dùng Clock: phần cứng bật bit accessed, kernel quét vòng và cho trang có bit = 1 cơ hội thứ hai. Cùng bài toán xuất hiện ở Redis (LRU xấp xỉ bằng lấy mẫu), clock sweep của PostgreSQL shared_buffers và CDN; full scan có thể xả sạch cache LRU.',
    points: [
      'FIFO đơn giản nhưng đuổi trang nóng, bị Belady',
      'LRU gần OPT nhờ tính cục bộ; OPT cần biết tương lai',
      'LRU chính xác quá đắt, OS dùng Clock với bit accessed',
      'Redis, PostgreSQL, CDN dùng xấp xỉ tương tự',
      'Full scan có thể xả sạch cache LRU',
    ],
  },

  /* ---------- zero-copy ---------- */
  {
    id: 'observability.zero-copy-https-cpu',
    phase: 'observability',
    lesson: 'zero-copy',
    kind: 'debug',
    prompt:
      'nginx phục vụ file video tĩnh với sendfile on;, CPU khoảng 15% ở 8 Gbps. Sau khi chuyển toàn bộ sang HTTPS (không đổi gì khác), CPU lên 60% ở cùng lưu lượng. perf top như dưới. Vì sao?',
    code: `$ perf top -p <nginx worker>
  22.1%  [kernel]  copy_user_enhanced_fast_string
  19.4%  libcrypto aes_gcm_encrypt_avx512
   6.0%  [kernel]  memcpy`,
    options: [
      {
        text: 'Handshake TLS tốn CPU cho mỗi kết nối',
        why: 'Handshake tốn CPU một lần mỗi kết nối, còn ở đây là tải file lớn liên tục. perf top cho thấy thời gian nằm ở chép bộ nhớ và mã hoá dữ liệu, không phải handshake.',
      },
      {
        text: 'Khoá TLS nằm ở user space nên nginx phải read() dữ liệu lên, mã hoá rồi write() xuống: sendfile mất tác dụng; bật kTLS (hoặc NIC TLS offload), hoặc kết thúc TLS ở load balancer',
        correct: true,
        why: 'Không có kTLS thì nginx vẫn read + SSL_write: quay lại 2 lần CPU chép cộng 1 lượt mã hoá. kTLS giao khoá cho kernel để sendfile mã hoá ngay trong kernel, chỉ còn 1 lượt.',
      },
      {
        text: 'sendfile bị tắt tự động vì HTTPS dùng cổng 443',
        why: 'Cổng không liên quan. Lý do là dữ liệu phải được mã hoá bằng khoá mà kernel không có.',
      },
      {
        text: 'Nên chuyển sang mmap để tránh chép',
        why: 'mmap vẫn phải đưa dữ liệu qua user space để mã hoá, chỉ bỏ được một lần chép và thêm rủi ro page fault, SIGBUS. Gốc vấn đề là mã hoá ở user space.',
      },
    ],
  },
  {
    id: 'observability.zero-copy-node-proxy-files',
    phase: 'observability',
    lesson: 'zero-copy',
    kind: 'tradeoff',
    prompt:
      'Service Node.js cho người dùng tải báo cáo PDF/ZIP 200 MB–1 GB: đọc file từ đĩa rồi pipe ra response. Giờ cao điểm CPU của service lên 90%, các API JSON khác cùng process chậm theo. File nằm sẵn trên object storage. Bạn chọn hướng nào?',
    options: [
      {
        text: 'Tăng kích thước buffer đọc lên 1 MB để bớt syscall',
        why: 'Bớt số lần chuyển mode, nhưng mỗi byte vẫn được CPU chép lên user space rồi chép xuống. Chi phí chép tỉ lệ với số byte, không đổi.',
      },
      {
        text: 'Chuyển sang mmap file rồi write ra socket',
        why: 'Bỏ được một lần chép nhưng vẫn còn một, đọc tuần tự file lớn bằng mmap còn có thể chậm hơn read vì page fault từng trang; file bị truncate thì SIGBUS làm chết service.',
      },
      {
        text: 'Viết lại service bằng ngôn ngữ nhanh hơn',
        why: 'Ngôn ngữ không đổi được việc dữ liệu đi qua user space. Kiến trúc mới quyết định, không phải ngôn ngữ.',
      },
      {
        text: 'Không cho byte đi qua app: trả presigned URL để client tải thẳng từ object storage (hoặc để nginx/CDN phục vụ file bằng sendfile)',
        correct: true,
        why: 'App không cần nhìn dữ liệu nên không có lý do chép nó. Kiến trúc quyết định chứ không phải syscall: đưa file ra khỏi đường đi của app, để hệ thống chuyên dụng phục vụ.',
      },
    ],
  },
  {
    id: 'observability.zero-copy-sendfile-kafka',
    phase: 'observability',
    lesson: 'zero-copy',
    kind: 'open',
    prompt:
      'Gửi một file qua socket bằng read() + write() tốn những lần chép nào? sendfile cải thiện gì, và vì sao Kafka broker được hưởng lợi từ nó?',
    answer:
      'Với read + write, mỗi khối đi đĩa → page cache bằng DMA, CPU chép page cache → buffer của app, CPU chép buffer → socket buffer, rồi DMA ra card mạng: 2 lần CPU chép, 2 lần DMA và 4 lần chuyển user ⇄ kernel. sendfile làm tất cả trong kernel bằng một syscall: socket buffer chỉ nhận mô tả trang, card mạng có scatter-gather đọc thẳng từ page cache, nên CPU không chép byte nào và chỉ còn 2 lần chuyển mode. Đổi lại app không chạm được dữ liệu. Kafka lưu log segment đúng định dạng gửi qua mạng (batch đã nén), nên broker dùng transferTo → sendfile, không giải nén, không chép vào heap JVM; consumer đọc gần đuôi log thì dữ liệu còn trong page cache. Bật TLS ở user space làm mất lợi ích này, trừ khi dùng kTLS.',
    points: [
      'read + write: 2 CPU copy, 2 DMA, 4 lần chuyển mode',
      'sendfile: dữ liệu ở lại kernel, NIC đọc thẳng page cache',
      'App không chạm được dữ liệu khi dùng sendfile',
      'Kafka lưu đúng định dạng gửi đi và dựa vào page cache',
      'TLS ở user space phá zero-copy, cần kTLS',
    ],
  },

  /* ================= middle-cases ================= */

  /* ---------- data-export ---------- */
  {
    id: 'middle-cases.export-keyset-non-unique',
    phase: 'middle-cases',
    lesson: 'data-export',
    kind: 'debug',
    prompt:
      'Export 5 triệu đơn đã chuyển từ OFFSET sang keyset, mỗi lô 10.000 dòng. File xuất ra luôn thiếu vài chục đơn so với COUNT(*), và các đơn thiếu đều có created_at trùng với dòng cuối của một lô. Lỗi ở đâu?',
    code: `SELECT * FROM orders
 WHERE tenant_id = 42 AND created_at > $last_created_at
 ORDER BY created_at
 LIMIT 10000;
-- $last_created_at = created_at của dòng cuối lô trước`,
    options: [
      {
        text: 'Đơn mới được tạo trong lúc export nên COUNT(*) lệch',
        why: 'Dòng mới chỉ làm COUNT lớn hơn, không giải thích được vì sao dòng thiếu luôn nằm đúng ranh giới lô.',
      },
      {
        text: 'Keyset trên cột không duy nhất: các dòng cùng created_at với dòng cuối lô nhưng chưa được lấy bị điều kiện > bỏ qua; dùng cặp (created_at, id) và index tương ứng',
        correct: true,
        why: 'Keyset cần một thứ tự toàn phần. Với WHERE (created_at, id) > ($last_ts, $last_id) ORDER BY created_at, id, mỗi dòng có đúng một vị trí nên không sót ở ranh giới.',
      },
      {
        text: 'Phải đổi > thành >= để lấy cả dòng ranh giới',
        why: '>= lấy lại cả các dòng đã xuất ở lô trước, gây trùng. Sửa đúng là thêm cột duy nhất vào khoá phân trang.',
      },
      {
        text: 'LIMIT 10.000 quá lớn, cần giảm xuống 1.000',
        why: 'Lô nhỏ hơn chỉ tạo nhiều ranh giới hơn, sót nhiều hơn. Kích thước lô không phải nguyên nhân.',
      },
    ],
  },
  {
    id: 'middle-cases.export-replica-conflict',
    phase: 'middle-cases',
    lesson: 'data-export',
    kind: 'debug',
    prompt:
      'Worker export mở một server-side cursor trên replica và đọc 5 triệu dòng trong khoảng 40 giây. Đôi khi job hỏng giữa chừng với lỗi dưới, và retry lại chạy từ đầu. Primary đang có nhiều UPDATE và autovacuum. Giải thích nào đúng?',
    code: `ERROR: canceling statement due to conflict with recovery
DETAIL: User query might have needed to see row versions that must be removed.
-- pg_stat_database_conflicts.confl_snapshot tăng dần`,
    options: [
      {
        text: 'Replica hết dung lượng đĩa khi giữ cursor',
        why: 'Lỗi nói rõ là xung đột với recovery, không phải thiếu đĩa. confl_snapshot là bộ đếm cho đúng loại xung đột snapshot.',
      },
      {
        text: 'Kết nối tới replica bị ingress cắt sau 60 giây',
        why: 'Worker nói chuyện thẳng với DB, không qua ingress, và lỗi đến từ Postgres chứ không phải mạng.',
      },
      {
        text: 'statement_timeout trên replica quá thấp',
        why: 'Timeout sẽ báo "canceling statement due to statement timeout". Thông báo ở đây nói về row versions bị xoá.',
      },
      {
        text: 'VACUUM trên primary xoá phiên bản dòng cũ mà snapshot của cursor còn cần; replica chờ max_standby_streaming_delay (mặc định 30 s) rồi huỷ query. Sửa bằng keyset (mỗi lô một query ngắn) hoặc hot_standby_feedback, chấp nhận bảng primary phình',
        correct: true,
        why: 'Replica áp WAL từ primary; WAL chứa lệnh dọn dòng cũ xung đột với snapshot dài. Keyset làm mỗi query vài chục ms nên không chạm ngưỡng; hot_standby_feedback báo xmin về primary để primary không xoá, đổi lại VACUUM bị giữ.',
      },
    ],
  },
  {
    id: 'middle-cases.export-5m-rows-design',
    phase: 'middle-cases',
    lesson: 'data-export',
    kind: 'open',
    prompt:
      'Tenant lớn muốn xuất 5 triệu đơn hàng ra CSV. Code hiện tại SELECT tất cả rồi dựng chuỗi trả về, và pod 1 GiB bị OOMKilled. Thiết kế của bạn từ query tới lúc người dùng tải được file thế nào?',
    answer:
      'Nạp hết thì RAM tỉ lệ với số dòng: khoảng 1,1 KB mỗi dòng trong bộ nhớ, tức 5,5 GB, trong khi pod chỉ còn ~744 MB, và việc dài hàng phút còn nằm trong request. Tôi bỏ việc này khỏi request: POST /exports ghi một dòng vào bảng exports, đẩy job vào hàng đợi và trả 202 ngay. Worker đọc theo keyset trên index (tenant_id, id) từ replica, mỗi lô 10.000 dòng có chi phí như nhau, chặn trên bằng max(id) lúc bắt đầu; stream qua CSV encoder và gzip thẳng lên S3 bằng multipart, RAM đứng yên. Tiến độ cập nhật theo lô chứ không theo dòng; xong thì trả presigned URL hạn ngắn, khoảng 15 phút. Giới hạn số worker để 30 tenant cùng bấm cuối tháng chỉ làm hàng đợi dài ra chứ không làm replica quá tải, và có metric thời gian export, độ sâu hàng đợi, replica lag.',
    points: [
      'Không nạp hết vào RAM: stream với keyset hoặc cursor',
      'Keyset trên index để mỗi lô có chi phí như nhau, không dùng OFFSET',
      'Job nền trả 202, có tiến độ, không chạy trong request',
      'Đọc từ replica, ghi gzip lên S3 multipart, trả presigned URL hạn ngắn',
      'Giới hạn số export đồng thời và theo dõi replica lag',
    ],
  },

  /* ---------- matchmaking ---------- */
  {
    id: 'middle-cases.matchmaking-zrem-chain',
    phase: 'middle-cases',
    lesson: 'matchmaking',
    kind: 'debug',
    prompt:
      'Ghép trận dùng Redis ZSET: mỗi API tìm đối thủ trong khoảng ±50 rồi ZREM đối thủ; ZREM trả 1 thì "đối thủ là của mình". Vẫn có người bị ghép hai trận. Log như dưới. Lỗi thật sự là gì?',
    code: `t=1 ms  api-1 (Bình 1520) chọn An    api-2 (Chi 1490) chọn An
t=2 ms  api-1: ZREM An   -> 1   (tạo trận An – Bình)
        api-2: ZREM An   -> 0   (thử lại)
t=3 ms  api-2: chọn Bình, ZREM Bình -> 1   (tạo trận Chi – Bình)
t=4 ms  api-1: ZREM Bình (xoá chính mình) -> 0, code bỏ qua`,
    options: [
      {
        text: 'ZREM không nguyên tử khi hai client gọi cùng lúc',
        why: 'ZREM nguyên tử: An chỉ trả 1 cho một bên, đúng như log. Lỗi nằm ở chỗ chỉ giành một người trong khi cần giành hai.',
      },
      {
        text: 'Mình cũng có thể bị người khác giành; phải kiểm mình còn trong hàng, chọn đối thủ và ZREM cả hai trong một bước nguyên tử (một Lua script), hoặc để một worker ghép cho cả hàng',
        correct: true,
        why: 'Hai thao tác nguyên tử riêng lẻ không làm cả cụm nguyên tử. Lua script chạy trọn trong Redis đơn luồng nên không ai chen giữa; ZREM chính mình trả 0 là tín hiệu "ai thắng" duy nhất mà code lại bỏ qua.',
      },
      {
        text: 'Cần thêm sleep ngẫu nhiên trước khi chọn đối thủ để giảm va chạm',
        why: 'Chỉ làm race hiếm đi, không loại bỏ được. Còn làm tăng thời gian chờ ghép.',
      },
      {
        text: 'Hai instance API phải dùng hai ZSET riêng',
        why: 'Hàng riêng thì người ở api-1 không bao giờ gặp người ở api-2, ghép kém đi mà vẫn không giải quyết được nguyên tắc nguyên tử.',
      },
    ],
  },
  {
    id: 'middle-cases.matchmaking-window-widen',
    phase: 'middle-cases',
    lesson: 'matchmaking',
    kind: 'tradeoff',
    prompt:
      'Khoảng MMR cố định ±50. Phần lớn người chơi ở 1.300–1.700 được ghép trong 2–3 giây, nhưng Dũng (2.350) chờ 90 giây rồi thoát game vì người gần nhất đang trong hàng là Giang (2.210). Cách sửa nào hợp lý nhất?',
    options: [
      {
        text: 'Nới khoảng MMR theo thời gian chờ, ví dụ ±50 lúc đầu, +5 mỗi giây, tối đa ±200, và đo p95 thời gian chờ cùng chênh MMR trung bình',
        correct: true,
        why: 'Người ở giữa bảng vẫn được cặp chặt, còn người ở hai đầu bảng sau vài giây có khoảng đủ rộng để tìm ra đối thủ. Đánh đổi công bằng lấy thời gian chờ, và phải đo cả hai chỉ số để chỉnh công thức.',
      },
      {
        text: 'Mở rộng khoảng lên ±400 cho mọi người ngay từ đầu',
        why: 'Người ở giữa bảng, vốn có rất nhiều đối thủ gần, sẽ bị ghép lệch không cần thiết. Chất lượng trận đông người nhất bị hy sinh vì số ít.',
      },
      {
        text: 'Giữ ±50 vì công bằng quan trọng hơn thời gian chờ',
        why: 'Với khoảng cố định, người ở hai đầu bảng không bao giờ được ghép. Họ bỏ game thì chẳng còn trận nào để công bằng.',
      },
    ],
  },
  {
    id: 'middle-cases.matchmaking-double-match-fix',
    phase: 'middle-cases',
    lesson: 'matchmaking',
    kind: 'open',
    prompt:
      'Ba instance API cùng ghép trận từ một bảng queue trong Postgres. Bình và Chi vào hàng cùng lúc và cả hai đều được ghép với An. Vì sao? Bạn sửa bằng Postgres thế nào, bằng Redis thế nào?',
    answer:
      'Đây là check-then-act: SELECT tìm thấy An và DELETE An là hai bước rời, SELECT ở READ COMMITTED không khoá dòng, nên hai instance cùng thấy An và cùng tạo trận với An. Code còn không kiểm rowsAffected của DELETE, bỏ qua dấu hiệu duy nhất của race. Với Postgres: SELECT … FOR UPDATE SKIP LOCKED để mỗi instance khoá được người khác nhau, rồi DELETE … RETURNING và chỉ tạo trận khi xoá đủ 2 dòng. Với Redis: một Lua script kiểm mình còn trong hàng, chọn đối thủ gần MMR nhất trong khoảng, ZREM cả hai và ghi trận trong một bước; Redis chạy script trọn vẹn nên không ai chen giữa. Script phải ngắn, không quét cả hàng, và khai báo đủ KEYS để chạy được trên Redis Cluster.',
    points: [
      'Check-then-act: tìm và xoá là hai bước rời',
      'Phải kiểm số dòng/giá trị trả về của DELETE hoặc ZREM',
      'Postgres: FOR UPDATE SKIP LOCKED và DELETE RETURNING đủ 2 dòng',
      'Redis: Lua script lấy cả hai người trong một bước nguyên tử',
      'Script phải ngắn và khai báo KEYS cho Redis Cluster',
    ],
  },

  /* ================= distributed ================= */

  /* ---------- gossip ---------- */
  {
    id: 'distributed.gossip-udp-blocked-flapping',
    phase: 'distributed',
    lesson: 'gossip',
    kind: 'debug',
    prompt:
      'Cụm Consul 5 node mới dựng trên cloud. consul members cho thấy các node liên tục chuyển alive → failed → alive, dù máy không quá tải và ping ICMP bình thường. Security group như dưới. Nguyên nhân?',
    code: `inbound: tcp 8300   from 10.0.0.0/16
inbound: tcp 8301   from 10.0.0.0/16
# log: memberlist: Suspect node-3 has failed, no acks received
#      memberlist: Refuting a suspect message (from: node-3)`,
    options: [
      {
        text: 'Timeout phát hiện quá chặt, cần tăng ProbeTimeout',
        why: 'Tăng timeout chỉ che triệu chứng: ping không bao giờ tới được, chỉ có fallback qua TCP thỉnh thoảng cứu. Nguyên nhân là đường mạng bị chặn.',
      },
      {
        text: 'Thiếu seed node nên cụm bị tách đôi',
        why: 'Các node vẫn thấy nhau và tự bác bỏ được nghi ngờ, nghĩa là cùng một cụm. Cụm tách đôi sẽ thấy hai danh sách thành viên khác nhau ổn định.',
      },
      {
        text: 'memberlist dùng UDP cho ping và gossip, TCP chỉ cho push-pull và fallback; security group chỉ mở TCP nên probe thất bại, node bị nghi rồi tự bác bỏ liên tục. Mở cả UDP lẫn TCP cổng 8301 (và 8302 cho WAN)',
        correct: true,
        why: 'Đây là lỗi hay gặp: cụm "nhấp nháy" thành viên. Ping UDP mất hết nên SWIM đánh dấu suspect; tin qua TCP vẫn tới được nên node bị nghi nhận ra và tăng incarnation để bác bỏ.',
      },
    ],
  },
  {
    id: 'distributed.gossip-not-for-leader',
    phase: 'distributed',
    lesson: 'gossip',
    kind: 'tradeoff',
    prompt:
      'Cụm 200 node đã dùng gossip (memberlist) cho membership. Cần chọn đúng một node chạy job tính phí hằng đêm. Đề xuất: "node alive có tên nhỏ nhất theo bảng membership của mình thì chạy job". Bạn chọn gì?',
    options: [
      {
        text: 'Dùng đề xuất đó, vì gossip đảm bảo mọi node có cùng bảng membership',
        why: 'Gossip chỉ hội tụ sau cùng: hai node có thể tạm thời thấy membership khác nhau. Lúc đó hai node cùng nghĩ mình nhỏ nhất và cùng tính phí.',
      },
      {
        text: 'Dùng lease/khoá trên một hệ đồng thuận như etcd/Consul KV (Raft), kèm fencing token cho thao tác ghi',
        correct: true,
        why: 'Thứ cần một quyết định duy nhất (leader, khoá) phải dùng đồng thuận, như Consul: gossip cho membership, Raft cho KV. Fencing chặn node "zombie" bị coi là chết nhưng vẫn chạy.',
      },
      {
        text: 'Giữ đề xuất nhưng giảm chu kỳ gossip xuống 50 ms để hội tụ nhanh hơn',
        why: 'Nhanh hơn chỉ thu hẹp cửa sổ chứ không xoá được nó; mất gói hoặc phân vùng mạng vẫn cho hai góc nhìn khác nhau, và tải mạng tăng.',
      },
      {
        text: 'Cho mọi node cùng chạy, job tự khử trùng ở cuối',
        why: 'Tính phí 200 lần rồi khử trùng là tốn kém và rủi ro; khử trùng cũng cần một điểm quyết định duy nhất, quay lại đúng bài toán ban đầu.',
      },
    ],
  },
  {
    id: 'distributed.gossip-swim-detection',
    phase: 'distributed',
    lesson: 'gossip',
    kind: 'open',
    prompt:
      'Gossip lan trạng thái trong cụm thế nào, vì sao hội tụ nhanh? SWIM phát hiện node chết ra sao mà tránh được báo nhầm?',
    answer:
      'Mỗi chu kỳ (200 ms – 1 s), mỗi node chọn ngẫu nhiên vài node (fanout 2–4) để trao đổi, thường kiểu push-pull bằng digest để chỉ gửi phần bên kia thiếu. Số node biết tin nhân lên mỗi vòng như dịch bệnh, nên tin tới cả cụm sau khoảng O(log N) vòng, ví dụ 8 node khoảng 3 vòng, trong khi mỗi node chỉ gửi fanout message mỗi vòng. SWIM chọn một node để ping; không có ack thì gửi ping-req nhờ K node khác hỏi giùm, để loại trừ lỗi một đường mạng hoặc lỗi của chính node đo. Vẫn không liên lạc được thì đánh dấu suspect và lan tin; hết suspicion timeout mà không ai bác bỏ thì mới dead. Node bị nghi oan tự tăng incarnation và phát alive; timeout nên đặt theo p99.9 của độ trễ và GC pause chứ không theo trung bình.',
    points: [
      'Chọn ngẫu nhiên vài node mỗi chu kỳ, push-pull bằng digest',
      'Hội tụ sau O(log N) vòng, tải mỗi node không đổi',
      'SWIM: ping trực tiếp rồi ping-req gián tiếp qua K node',
      'Suspect có thời hạn trước khi tuyên bố dead',
      'Incarnation để node bị nghi oan tự bác bỏ',
    ],
  },

  /* ================= design ================= */

  /* ---------- chat-realtime ---------- */
  {
    id: 'design.chat-resend-duplicate',
    phase: 'design',
    lesson: 'chat-realtime',
    kind: 'debug',
    prompt:
      'Người dùng trên 4G chập chờn gửi tin; client không nhận được ack trong 5 giây nên gửi lại. Bên nhận thấy cùng một tin hiện hai lần. Server xử lý như dưới. Cách sửa đúng?',
    code: `on frame {type: "send", conv, text}:
    seq = nextSeq(conv)
    INSERT messages(conv, seq, text)
    push to recipient
    ack sender`,
    options: [
      {
        text: 'Tăng timeout gửi lại của client lên 30 giây',
        why: 'Chỉ làm trùng hiếm đi và làm người dùng chờ lâu hơn khi tin thật sự mất. Mạng có thể chậm hơn bất kỳ timeout nào.',
      },
      {
        text: 'Bỏ gửi lại ở client để không bao giờ trùng',
        why: 'Ack có thể mất trên đường về dù server đã lưu; không gửi lại thì tin mất hẳn khi chính tin gửi đi bị mất. Muốn không mất thì phải at-least-once.',
      },
      {
        text: 'Client tạo id cho mỗi tin và giữ nguyên khi gửi lại; server có unique key (conv, client_msg_id), gặp lại thì không lưu lần hai mà chỉ ack lại; lưu xong mới ack',
        correct: true,
        why: 'At-least-once cộng khử trùng: không có exactly-once qua mạng. Id do client tạo giúp server và các thiết bị nhận ra bản lặp, còn seq theo cuộc trò chuyện giúp phát hiện lỗ hổng để kéo lại.',
      },
      {
        text: 'Đổi sang HTTP long polling vì WebSocket không đảm bảo giao đúng một lần',
        why: 'Không giao thức nào qua mạng đảm bảo exactly-once. Long polling vẫn gặp cùng vấn đề gửi lại khi mất ack.',
      },
    ],
  },
  {
    id: 'design.chat-symmetric-nat-turn',
    phase: 'design',
    lesson: 'chat-realtime',
    kind: 'predict',
    prompt:
      'Gọi video WebRTC. A ở nhà sau router thường (cone NAT). B dùng mạng di động có carrier-grade NAT kiểu symmetric. Signaling qua WebSocket và STUN đều chạy bình thường. Kết nối sẽ thế nào?',
    options: [
      {
        text: 'Hole punching thành công vì cả hai đã biết địa chỉ public của nhau từ STUN',
        why: 'Với NAT symmetric, mỗi đích một cổng ngoài khác: cổng mà STUN thấy không phải cổng B dùng khi gửi tới A, nên lỗ đục ra không khớp.',
      },
      {
        text: 'Hole punching thất bại; ICE dùng candidate relay trên TURN, media đi qua server TURN và tốn băng thông của server',
        correct: true,
        why: 'Đây là lúc TURN cần thiết. TURN chở toàn bộ dữ liệu nên là chi phí băng thông lớn nhất của hệ thống gọi video; nếu UDP bị chặn còn phải chạy TURN qua TCP/TLS 443.',
      },
      {
        text: 'Không gọi được, vì P2P không chạy với mạng di động',
        why: 'P2P thẳng thì thất bại, nhưng WebRTC có đường dự phòng qua TURN. Ứng dụng thật luôn cấu hình TURN cho các trường hợp này.',
      },
      {
        text: 'Cuộc gọi tự chuyển sang đi qua WebSocket của chat server',
        why: 'WebSocket chỉ làm kênh signaling, không tự chở media. Đường dự phòng của ICE là candidate relay trên TURN.',
      },
    ],
  },
  {
    id: 'design.chat-scale-design',
    phase: 'design',
    lesson: 'chat-realtime',
    kind: 'open',
    prompt:
      'Thiết kế hệ thống chat cho 2 triệu người online cùng lúc, nhiều chat server. Tin đi từ A tới B thế nào khi cả hai sau NAT và có thể nối vào hai server khác nhau? Làm sao để không mất, không trùng và đúng thứ tự?',
    answer:
      'Hai máy sau NAT không nhận được kết nối vào, nên cả hai tự mở WebSocket ra gateway; server đẩy tin xuống trên chính luồng client đã mở. Mỗi gateway giữ khoảng 100.000 kết nối nên cần khoảng 20 gateway, gateway chỉ giữ socket không chứa logic, và cần heartbeat (ví dụ 30 s) vì kết nối im lặng bị NAT hoặc load balancer cắt. Registry trong Redis lưu user → gateway, cùng pub/sub hoặc gọi thẳng để chuyển tin sang gateway của B. Server lưu tin trước rồi mới ack; client gửi lại tới khi có ack và kèm id do client tạo để khử trùng. Thứ tự dùng seq tăng dần theo từng cuộc trò chuyện chứ không dùng đồng hồ client; mỗi thiết bị nhớ last_seq để reconnect thì kéo phần còn thiếu. Tin lưu theo conversation_id sắp theo seq, presence là key Redis có TTL gia hạn theo heartbeat.',
    points: [
      'Client tự mở WebSocket ra gateway vì NAT chặn chiều vào',
      'Registry user → gateway và pub/sub giữa các gateway',
      'Lưu rồi mới ack, client gửi lại kèm id để khử trùng',
      'Seq theo cuộc trò chuyện, thiết bị nhớ last_seq để kéo bù',
      'Heartbeat giữ kết nối và làm presence có TTL',
    ],
  },

  /* ---------- file-storage ---------- */
  {
    id: 'design.storage-replica-vs-ec',
    phase: 'design',
    lesson: 'file-storage',
    kind: 'tradeoff',
    prompt:
      'Object storage chứa ~100 PB dữ liệu logic, phần lớn là video và backup lớn ít khi đọc lại. Với ổ 20 TB: 3 bản sao cần ~300 PB thô (~15.000 ổ), RS(6,3) cần ~150 PB (~7.500 ổ). Cách bố trí nào hợp lý nhất?',
    options: [
      {
        text: '3 bản sao cho mọi thứ, vì đơn giản và đọc nhanh nhất',
        why: 'Đúng là đơn giản, nhưng trả gấp đôi tiền đĩa so với EC cho phần dữ liệu lạnh chiếm gần hết dung lượng. Ở quy mô trăm PB đó là hàng nghìn ổ.',
      },
      {
        text: 'Erasure coding RS(6,3) cho mọi thứ, kể cả metadata và object nhỏ nóng',
        why: 'EC rẻ đĩa nhưng đọc khi thiếu phải giải mã k mảnh, sửa chữa tốn mạng gấp k lần, và không hợp với object nhỏ đọc nhiều hay metadata.',
      },
      {
        text: 'Erasure coding cho dữ liệu lớn, lạnh; bản sao cho dữ liệu nóng, object nhỏ và metadata; mảnh và bản sao rải qua rack/zone khác nhau',
        correct: true,
        why: 'RS(6,3) chỉ ×1,5 dung lượng mà chịu được 3 mảnh mất, hợp với phần lớn dung lượng lạnh. Bản sao đọc từ 1 node, đổi sang bản khác khi lỗi, hợp với dữ liệu nóng. Rải qua miền lỗi khác nhau thì mới bền thật.',
      },
      {
        text: '2 bản sao để cân bằng giữa chi phí và độ bền',
        why: 'Với ~0,6 ổ chết mỗi ngày, 2 bản sao chỉ chịu được 1 lỗi: một ổ nữa hỏng trước khi sửa xong là mất dữ liệu. Tốn ×2 mà kém bền hơn RS(6,3) ×1,5.',
      },
    ],
  },
  {
    id: 'design.storage-same-rack-loss',
    phase: 'design',
    lesson: 'file-storage',
    kind: 'debug',
    prompt:
      'Cluster lưu trữ tự viết giữ 3 bản sao mỗi chunk. Một rack mất điện 20 phút; khi rack chưa lên lại, một số object GET thất bại hoàn toàn dù các rack khác vẫn chạy. Truy bảng placement như dưới. Gốc vấn đề?',
    code: `SELECT chunk_id, node_id, rack FROM placement WHERE chunk_id = 'c-88f1';
 c-88f1 | n11 | A
 c-88f1 | n12 | A
 c-88f1 | n14 | A
-- placement: chọn 3 node còn trống nhiều nhất, không xét rack`,
    options: [
      {
        text: 'Placement không xét miền lỗi: cả 3 bản nằm trên rack A nên một sự cố nguồn giết hết; chỗ đặt phải rải các bản qua rack/zone khác nhau',
        correct: true,
        why: '"3 bản sao là đủ bền" chỉ đúng khi chúng ở các miền lỗi khác nhau. Một sự cố chung (nguồn, switch) không được giết nhiều bản cùng lúc.',
      },
      {
        text: 'Metadata service bị lỗi nên không tra được chunk',
        why: 'Tra được bảng placement nghĩa là metadata vẫn chạy. Vấn đề là cả ba chỗ đặt đều nằm trên rack đang tắt.',
      },
      {
        text: 'Cần tăng lên 5 bản sao',
        why: 'Thêm bản sao mà vẫn đặt chung rack thì vẫn chết cùng nhau. Độ bền đến từ việc rải qua miền lỗi và sửa chữa nhanh, không chỉ từ số bản.',
      },
    ],
  },
  {
    id: 'design.storage-s3-design',
    phase: 'design',
    lesson: 'file-storage',
    kind: 'open',
    prompt:
      'Thiết kế hệ thống lưu trữ object kiểu S3: 50 tỉ object, trung bình 2 MB. Các thành phần chính là gì, đường đi của một PUT, và làm sao đạt độ bền rất cao?',
    answer:
      'Dữ liệu khoảng 100 PB nên phải tách metadata khỏi byte: front-end stateless lo xác thực và chia chunk, metadata service (DB chia shard theo bucket/key, khoảng 50 TB) lưu object → chunk → node, data node lưu byte và gửi heartbeat. App backend chỉ ký presigned URL; client PUT thẳng lên storage, front-end kiểm chữ ký, chia chunk, hỏi metadata chỗ đặt, ghi các chunk, rồi commit metadata thì object mới xuất hiện. File lớn dùng multipart: part song song, lỗi part nào làm lại part đó, có lifecycle rule dọn upload bỏ dở. Độ bền đến từ bản sao hoặc erasure coding rải qua rack/zone khác nhau, checksum và scrubbing chống bit rot, và quan trọng không kém là sửa chữa tự động, song song: với ~15.000 ổ, mỗi ngày đều có ổ chết, nên phát hiện qua heartbeat và dựng lại từ hàng trăm node trong vài phút.',
    points: [
      'Tách metadata service khỏi data node',
      'Presigned URL để byte không đi qua app; multipart cho file lớn',
      'Commit metadata sau khi ghi xong chunk',
      'Bản sao hoặc erasure coding rải qua miền lỗi khác nhau',
      'Sửa chữa tự động, nhanh; checksum chống bit rot',
    ],
  },

  /* ---------- search-autocomplete ---------- */
  {
    id: 'design.autocomplete-like-sort',
    phase: 'design',
    lesson: 'search-autocomplete',
    kind: 'debug',
    prompt:
      'Gợi ý tìm kiếm dùng bảng query_freq 10 triệu dòng, đã có index text_pattern_ops. Tiền tố dài như "iphone 15 pro" trả về trong 2 ms, nhưng tiền tố ngắn như "i" mất 200–300 ms. Vì sao?',
    code: `EXPLAIN ANALYZE SELECT query FROM query_freq
 WHERE query LIKE 'i%' ORDER BY freq DESC LIMIT 5;
 Limit
   -> Sort (top-N heapsort)  rows=5
        -> Index Scan using query_freq_query_idx  rows=412000`,
    options: [
      {
        text: 'Index không được dùng, cần tạo thêm index',
        why: 'Plan cho thấy Index Scan đã được dùng. Index chỉ giúp tìm khoảng khớp, không giúp lấy top theo freq.',
      },
      {
        text: 'Index tìm được khoảng khớp nhưng phải đọc và sort cả 412.000 dòng để lấy top-5 theo freq; tiền tố càng ngắn khoảng càng lớn. Tính trước top-k cho mỗi tiền tố (trie có top-5 ở mỗi nút)',
        correct: true,
        why: 'Thứ tự trong index là theo chữ, không theo độ phổ biến. Trie lưu sẵn top-k ở mỗi nút lúc build nên tra chỉ tốn O(độ dài tiền tố), không sort; độ tươi theo ngày là đủ.',
      },
      {
        text: 'LIKE luôn chậm, cần đổi sang ILIKE',
        why: 'ILIKE không giúp gì về hiệu năng, thường còn khó dùng index hơn. Vấn đề là sort cả khoảng khớp.',
      },
      {
        text: 'Cache DB lạnh, chạy lại sẽ nhanh',
        why: 'Cache nóng chỉ bớt đọc đĩa; vẫn phải duyệt và sort hàng trăm nghìn dòng mỗi lần, ngân sách server dưới 10 ms vẫn bị vượt.',
      },
    ],
  },
  {
    id: 'design.autocomplete-banned-term-cdn',
    phase: 'design',
    lesson: 'search-autocomplete',
    kind: 'predict',
    prompt:
      'Lúc 10:00 team thêm "iphone hack icloud" vào blocklist khẩn cấp ở suggest service. Response gợi ý có Cache-Control: public, max-age=3600 và được CDN cache theo tiền tố. Chuyện gì xảy ra với người dùng gõ "ip" lúc 10:20?',
    options: [
      {
        text: 'Không còn thấy từ đó, vì blocklist áp dụng ngay khi lưu',
        why: 'Blocklist ở suggest service chỉ áp dụng cho request về tới server. Response cũ đang nằm ở CDN và trình duyệt không đi qua đó.',
      },
      {
        text: 'Chỉ người chưa từng gõ "ip" mới còn thấy',
        why: 'Ngược lại: người dùng mới vẫn được CDN trả bản cũ, còn trình duyệt từng gõ cũng có bản cache riêng. Ai cũng có thể thấy tới khi hết hạn.',
      },
      {
        text: 'Nhiều người vẫn thấy từ đó tới khi bản cache hết hạn (có thể tới 11:00) vì CDN và trình duyệt giữ response cũ; khi chặn khẩn cấp phải purge CDN cho các tiền tố liên quan',
        correct: true,
        why: 'max-age dài giúp giảm tải rất nhiều nhưng đổi lại thay đổi chậm lan tới người dùng. Lọc từ cấm hai lớp (build và lúc phục vụ) phải kèm purge CDN; cache trình duyệt thì chỉ chờ hết hạn được.',
      },
    ],
  },
  {
    id: 'design.autocomplete-design',
    phase: 'design',
    lesson: 'search-autocomplete',
    kind: 'open',
    prompt:
      'Thiết kế gợi ý tìm kiếm cho 50 triệu người dùng/ngày, mỗi người 10 lượt tìm, yêu cầu ~100 ms từ lúc ngừng gõ. Ước lượng tải, cấu trúc dữ liệu và cách cập nhật?',
    answer:
      '500 triệu lượt tìm, mỗi lượt ~15 ký tự; mỗi phím một request là khoảng 87k req/s. Debounce và chỉ gọi khi có từ 2 ký tự còn ~23k req/s, cache trình duyệt và CDN trúng khoảng một nửa thì về server ~12k req/s. Ngân sách 100 ms trừ RTT còn dưới 10 ms ở server, nên không dùng DB với LIKE + ORDER BY freq mà dùng trie trong RAM, mỗi nút lưu sẵn top-5; 10 triệu truy vấn khoảng 10 GB, vừa RAM một máy, nhân bản để chịu tải và shard theo tiền tố khi lớn. API GET /suggest?q= trả Cache-Control public để CDN cache. Offline: log các truy vấn đã gửi (không log từng phím) qua Kafka, gộp 7 ngày cộng bù theo ngày cho xu hướng mới, lọc từ cấm, build snapshot bất biến lên S3, server nạp và đổi nguyên khối. Blocklist lúc phục vụ cho trường hợp khẩn cấp, kèm purge CDN.',
    points: [
      'Ước lượng: debounce và cache cắt phần lớn tải',
      'Trie trong RAM với top-k tính sẵn ở mỗi nút',
      'Response cache được ở CDN và trình duyệt',
      'Pipeline offline: log → gộp → build snapshot, đổi nguyên khối',
      'Lọc từ cấm lúc build và blocklist khẩn cấp lúc phục vụ',
    ],
  },
];
