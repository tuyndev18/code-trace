import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x05). */
export const ITEMS_X05: PracticeItem[] = [
  /* ================= craft: heap-topk ================= */
  {
    id: 'craft.heap-push-result',
    phase: 'craft',
    lesson: 'heap-topk',
    kind: 'predict',
    prompt: 'Min-heap đang được lưu trong mảng như dưới. Gọi push(2). Mảng sau khi push xong là gì?',
    code: `heap (mảng) = [3, 8, 5, 10, 9, 7]
push(2)`,
    options: [
      {
        text: '[2, 3, 5, 7, 8, 9, 10]',
        why: 'Đây là mảng đã sắp xếp. Heap không giữ mảng có thứ tự; push chỉ sửa đúng các ô trên đường từ lá mới lên gốc.',
      },
      {
        text: '[3, 8, 2, 10, 9, 7, 5]',
        why: 'Mới đổi một lần rồi dừng. Sau khi 2 lên ô [2], cha mới là ô [0] = 3, mà 2 < 3 nên phải đổi tiếp.',
      },
      {
        text: '[2, 8, 3, 10, 9, 7, 5]',
        correct: true,
        why: '2 vào ô [6], cha là ô [2] = 5 → đổi; 2 ở ô [2], cha là ô [0] = 3 → đổi; tới gốc thì dừng. Chỉ 2 phép so sánh, 2 lần đổi; các ô [1], [3], [4], [5] không bị đụng tới.',
      },
      {
        text: '[2, 3, 8, 5, 10, 9, 7]',
        why: 'Đây là chèn vào đầu mảng rồi dịch mọi phần tử sang phải: tốn O(n) và làm rối quan hệ cha–con. Push luôn đặt vào cuối rồi sift-up.',
      },
    ],
  },
  {
    id: 'craft.heap-topk-wrong-direction',
    phase: 'craft',
    lesson: 'heap-topk',
    kind: 'debug',
    prompt:
      'Endpoint "top 10 sản phẩm bán chạy" chạy nhanh, không lỗi, nhưng kết quả toàn là sản phẩm bán ít nhất. Nguyên nhân là gì?',
    code: `var pq = new PriorityQueue<Sale>(Comparator.comparingInt(Sale::sold).reversed());
for (Sale s : sales) {
    pq.offer(s);
    if (pq.size() > 10) pq.poll();
}
return new ArrayList<>(pq);`,
    options: [
      {
        text: 'reversed() biến hàng đợi thành max-heap: mỗi lần vượt 10, poll() vứt đi phần tử LỚN nhất, nên cuối cùng còn lại 10 cái nhỏ nhất',
        correct: true,
        why: 'Muốn giữ K lớn nhất thì đỉnh phải là kẻ yếu nhất trong top để loại nó: min-heap (bỏ reversed()). Đây là lỗi dùng nhầm chiều heap kinh điển.',
      },
      {
        text: 'new ArrayList<>(pq) làm mất thứ tự nên kết quả trông như sai',
        why: 'Đúng là danh sách tạo từ PriorityQueue không được sắp, nhưng đó chỉ là sai thứ tự. Ở đây sai cả tập phần tử: toàn sản phẩm bán ít.',
      },
      {
        text: 'offer() trước rồi mới poll() làm heap có lúc 11 phần tử, phần tử thứ 11 bị đếm nhầm',
        why: 'Vượt lên 11 rồi poll ngay là cách viết hợp lệ (tốn thêm một lần O(log K)). Vấn đề là poll đang bỏ nhầm phần tử.',
      },
      {
        text: 'PriorityQueue không thread-safe nên dữ liệu bị hỏng',
        why: 'Vòng lặp chạy trên một thread. Lỗi xảy ra đều đặn với cùng dữ liệu, không phải kiểu lỗi chạy đua ngẫu nhiên.',
      },
    ],
  },
  {
    id: 'craft.heap-slow-queries-topk',
    phase: 'craft',
    lesson: 'heap-topk',
    kind: 'tradeoff',
    prompt:
      'Mỗi 5 phút cần lấy 100 truy vấn chậm nhất từ file log 6 GB (khoảng 30 triệu dòng). Job chạy trong pod giới hạn 512 MB RAM. Chọn cách làm.',
    options: [
      {
        text: 'Đọc hết các dòng vào một List, sort giảm dần theo thời gian chạy, lấy 100 phần tử đầu',
        why: '30 triệu object không vừa 512 MB: pod bị OOM kill trước khi sort xong. Kể cả vừa RAM thì sort O(n log n) cũng là làm thừa.',
      },
      {
        text: 'Đọc file từng dòng, giữ min-heap 100 phần tử theo thời gian chạy; dòng nào chậm hơn đỉnh thì thay đỉnh',
        correct: true,
        why: 'Bộ nhớ O(100) bất kể file to bao nhiêu, đọc dữ liệu đúng một lần, O(n log 100). Cuối cùng chỉ cần sort 100 phần tử.',
      },
      {
        text: 'Đưa tất cả vào một max-heap rồi pop 100 lần',
        why: 'Pop 100 lần thì nhanh, nhưng max-heap phải chứa cả 30 triệu phần tử: bộ nhớ vẫn O(n), vẫn OOM.',
      },
      {
        text: 'ZADD từng dòng vào một Redis sorted set rồi ZREVRANGE 0 99',
        why: 'Chạy được nhưng đẩy 30 triệu phần tử qua mạng sang Redis mỗi 5 phút, tốn vài GB RAM của Redis cho một kết quả chỉ cần 100 phần tử.',
      },
    ],
  },
  {
    id: 'craft.heap-properties',
    phase: 'craft',
    lesson: 'heap-topk',
    kind: 'multi',
    prompt: 'Với một binary min-heap n phần tử lưu trong mảng, những phát biểu nào ĐÚNG?',
    options: [
      { text: 'Đọc phần tử nhỏ nhất tốn O(1)', correct: true, why: 'Phần tử nhỏ nhất luôn ở ô [0].' },
      {
        text: 'Kiểm tra một giá trị có nằm trong heap không tốn O(log n) vì cây luôn cân bằng',
        why: 'Cây cân bằng nhưng không có thứ tự trái/phải như cây tìm kiếm: không biết nên rẽ nhánh nào, phải duyệt cả mảng, O(n).',
      },
      {
        text: 'Duyệt mảng nền của heap (for-each trên PriorityQueue) cho ra thứ tự tăng dần',
        why: 'Duyệt theo thứ tự mảng, chỉ đảm bảo phần tử đầu là nhỏ nhất. Muốn có thứ tự phải pop dần hoặc tự sort.',
      },
      {
        text: 'Dựng heap từ n phần tử có sẵn (heapify) tốn O(n), nhanh hơn push lần lượt từng phần tử',
        correct: true,
        why: 'Sift-down từ ô giữa mảng về ô 0: phần lớn node ở gần đáy nên chỉ đi xuống vài tầng, tổng cộng O(n).',
      },
      {
        text: 'Cây cao ⌊log₂ n⌋ tầng nên một lần push hoặc pop đổi chỗ tối đa khoảng log₂ n lần',
        correct: true,
        why: 'Sift-up/sift-down mỗi lần đổi đi qua một tầng. 1 triệu phần tử chỉ khoảng 20 tầng.',
      },
      {
        text: 'Hai job cùng priority luôn được lấy ra theo đúng thứ tự đã thêm vào',
        why: 'Heap không ổn định (stable). Cần FIFO trong cùng mức priority thì so sánh thêm một số thứ tự tăng dần.',
      },
    ],
  },
  {
    id: 'craft.heap-topk-comparisons',
    phase: 'craft',
    lesson: 'heap-topk',
    kind: 'estimate',
    prompt:
      'Dùng min-heap K = 1.000 để lấy 1.000 đơn giá trị lớn nhất trong 10 triệu đơn hàng đến theo thứ tự ngẫu nhiên. Ước lượng tổng số phép so sánh (tính bằng triệu).',
    answer: 10,
    unit: 'triệu phép so sánh',
    tolerance: 2,
    solution:
      'Mỗi đơn ít nhất 1 phép so sánh với đỉnh: 10 triệu. Đơn thứ i lọt vào top với xác suất khoảng K/i, nên số lần thay đỉnh kỳ vọng ≈ K·ln(n/K) = 1.000 × ln(10.000) ≈ 9.200 lần. Mỗi lần sift-down ≈ 2·log₂(1.000) ≈ 20 so sánh → khoảng 0,18 triệu. Giai đoạn nạp 1.000 phần tử đầu không đáng kể. Tổng ≈ 10,2 triệu, tức gần bằng n. So với sort toàn bộ: n·log₂n ≈ 10 triệu × 23 ≈ 230 triệu. (Ca xấu nhất, dữ liệu tăng dần: lần nào cũng thay đỉnh, ≈ 10 triệu × 21 ≈ 210 triệu.)',
  },
  {
    id: 'craft.heap-timer-loop-order',
    phase: 'craft',
    lesson: 'heap-topk',
    kind: 'order',
    prompt: 'Một vòng của bộ hẹn giờ dùng min-heap theo thời điểm chạy at. Xếp các bước theo đúng thứ tự.',
    steps: [
      'Khoá heap và xem đỉnh: job có at nhỏ nhất',
      'Tính wait = at − now; còn dương thì nhả khoá và ngủ tối đa wait (hoặc tới khi có job mới đánh thức)',
      'Thức dậy, xem lại đỉnh và thấy at ≤ now',
      'Pop đỉnh: đưa phần tử cuối lên gốc rồi sift-down',
      'Kiểm tra cờ canceled của job vừa lấy ra',
      'Giao job cho worker chạy',
    ],
    explain:
      'Vòng lặp chỉ nhìn đỉnh (O(1)) để biết ngủ bao lâu, không quét danh sách. Thức dậy phải xem lại đỉnh vì trong lúc ngủ có thể đã có job sớm hơn được thêm. Chỉ pop khi đỉnh tới hạn; job huỷ kiểu lười vẫn bị pop như thường nhưng bị bỏ qua thay vì chạy.',
  },
  {
    id: 'craft.heap-topk-review',
    phase: 'craft',
    lesson: 'heap-topk',
    kind: 'review',
    prompt: 'Hàm Go trả về K item điểm cao nhất, xếp hạng từ cao xuống thấp. Đánh dấu các dòng có lỗi.',
    lines: [
      'type byScore []Item',
      'func (h byScore) Len() int           { return len(h) }',
      'func (h byScore) Less(i, j int) bool { return h[i].Score > h[j].Score }',
      'func (h byScore) Swap(i, j int)      { h[i], h[j] = h[j], h[i] }',
      'func (h *byScore) Push(x any)        { *h = append(*h, x.(Item)) }',
      'func (h *byScore) Pop() any          { o := *h; x := o[len(o)-1]; *h = o[:len(o)-1]; return x }',
      '',
      'func TopK(items []Item, k int) []Item {',
      '	h := &byScore{}',
      '	for _, it := range items {',
      '		if h.Len() < k {',
      '			heap.Push(h, it)',
      '		} else if it.Score > (*h)[0].Score {',
      '			(*h)[0] = it',
      '		}',
      '	}',
      '	return *h',
      '}',
    ],
    bugs: [
      {
        line: 3,
        why: 'Less dùng > tạo max-heap: đỉnh là item điểm cao nhất. Muốn giữ K cao nhất thì đỉnh phải là item thấp nhất trong top để so và loại, tức phải dùng <.',
      },
      {
        line: 14,
        why: 'Ghi đè ô [0] mà không gọi heap.Fix(h, 0): phần tử mới có thể lớn hơn các con, bất biến heap bị phá âm thầm và các lần so sánh sau dùng sai đỉnh.',
      },
      {
        line: 17,
        why: 'Trả thẳng mảng nền của heap: đúng tập phần tử nhưng không theo thứ tự xếp hạng. Phải pop dần (ra tăng dần) rồi đảo, hoặc sort K phần tử.',
      },
    ],
    explain:
      'Sửa: Less trả về h[i].Score < h[j].Score; sau khi gán (*h)[0] = it gọi heap.Fix(h, 0); cuối hàm pop k lần, điền từ cuối mảng kết quả về đầu để được thứ tự giảm dần.',
  },
  {
    id: 'craft.heap-vs-sort-vs-tree',
    phase: 'craft',
    lesson: 'heap-topk',
    kind: 'open',
    prompt:
      'Phỏng vấn: "Lấy top 10 sản phẩm bán chạy từ 1 triệu bản ghi, bạn dùng gì? Khi nào bạn chọn sort, heap, hay cây cân bằng / Redis sorted set?"',
    answer:
      'Nếu chỉ cần top-K một lần trên dữ liệu đang chảy qua, tôi dùng min-heap kích thước K: phần tử mới lớn hơn đỉnh thì thay đỉnh, không thì bỏ qua. O(n log K) thời gian, O(K) bộ nhớ, đọc dữ liệu một lần nên chạy được trên luồng hay file lớn hơn RAM. Nếu dữ liệu đã nằm trong PostgreSQL thì để DB làm với ORDER BY sold DESC LIMIT 10 (nó dùng top-N heapsort), có index thì còn khỏi quét. Sort toàn bộ chỉ hợp khi cần thứ tự của mọi phần tử và dữ liệu vừa RAM. Khi bảng xếp hạng cập nhật liên tục và cần cả thứ hạng của một phần tử bất kỳ, tôi dùng cấu trúc có thứ tự đầy đủ như Redis sorted set hay cây cân bằng, vì heap không tìm hay cập nhật phần tử bất kỳ nhanh được.',
    points: [
      'Min-heap kích thước K, so với đỉnh để thay hoặc bỏ qua',
      'O(n log K) thời gian, O(K) bộ nhớ, đọc dữ liệu một lần',
      'Dữ liệu trong DB: ORDER BY … LIMIT để DB tự làm top-N',
      'Sort toàn bộ chỉ khi cần thứ tự của tất cả',
      'Cần cập nhật liên tục và hỏi thứ hạng bất kỳ: sorted set / cây cân bằng',
    ],
  },

  /* ================= craft: lru-cache ================= */
  {
    id: 'craft.lru-evict-predict',
    phase: 'craft',
    lesson: 'lru-cache',
    kind: 'predict',
    prompt: 'LRU cache dung lượng 3, ban đầu rỗng. Mỗi lần get miss thì đọc DB rồi put vào cache. Sau chuỗi dưới đây, key nào đã bị đuổi?',
    code: `get A   get B   get C   get A   get D`,
    options: [
      {
        text: 'A',
        why: 'A vào cache sớm nhất, nhưng vừa được đọc lại ở lần thứ 4 nên đang là mới dùng nhất. Đuổi A là FIFO, không phải LRU.',
      },
      {
        text: 'C',
        why: 'C được dùng lần cuối ở lần thứ 3, gần hơn B. LRU đuổi node đứng trước TAIL, tức key lâu nhất chưa dùng.',
      },
      {
        text: 'Không ai bị đuổi: cache đầy nên D không được thêm vào',
        why: 'Cache không từ chối key mới (đó là kiểu noeviction của Redis cho lệnh ghi). LRU luôn đuổi một key cũ để lấy chỗ.',
      },
      {
        text: 'B',
        correct: true,
        why: 'Sau get A lần hai, thứ tự từ mới tới cũ là A, C, B. D miss khi cache đầy 3/3 nên B, lâu nhất chưa dùng, bị đuổi.',
      },
    ],
  },
  {
    id: 'craft.lru-linkedhashmap-fifo',
    phase: 'craft',
    lesson: 'lru-cache',
    kind: 'debug',
    prompt:
      'Cache cấu hình dùng lớp dưới đây với dung lượng 500. Key "config:global" được đọc 2.000 lần/giây nhưng dashboard vẫn thấy nó miss đều đặn vài phút một lần, mỗi lần kéo theo một truy vấn DB. Nguyên nhân?',
    code: `class LruCache<K, V> extends LinkedHashMap<K, V> {
    private final int cap;
    LruCache(int cap) { super(cap); this.cap = cap; }
    @Override
    protected boolean removeEldestEntry(Map.Entry<K, V> e) { return size() > cap; }
}`,
    options: [
      {
        text: 'removeEldestEntry phải trả về size() >= cap',
        why: 'Viết >= chỉ làm cache chứa ít hơn một phần tử. Nó không giải thích vì sao key đọc liên tục lại bị đuổi.',
      },
      {
        text: 'Capacity khởi tạo nhỏ nên HashMap rehash và làm rơi mất entry',
        why: 'Rehash chuyển toàn bộ entry sang bảng mới, không làm mất entry nào.',
      },
      {
        text: 'Thiếu accessOrder=true: LinkedHashMap mặc định giữ thứ tự chèn, nên đây là FIFO; key nóng vẫn bị đuổi khi tới lượt',
        correct: true,
        why: 'Phải gọi super(cap, 0.75f, true) để get() chuyển entry về cuối danh sách. Không có nó, một key được đọc liên tục vẫn trôi dần tới đầu và bị đuổi sau mỗi 500 key mới.',
      },
      {
        text: 'Thiếu synchronized nên hai thread chạy đua làm mất key',
        why: 'Không khoá đúng là một lỗi khác cần sửa, nhưng chạy đua gây lỗi ngẫu nhiên hoặc hỏng cấu trúc, không tạo ra kiểu miss đều đặn theo nhịp key mới như triệu chứng.',
      },
    ],
  },
  {
    id: 'craft.lru-scan-pollution',
    phase: 'craft',
    lesson: 'lru-cache',
    kind: 'tradeoff',
    prompt:
      'Service có LRU cache 50.000 sản phẩm, hit rate 97%. Mỗi đêm lúc 2:00, job xuất báo cáo đọc toàn bộ 2 triệu sản phẩm qua cùng hàm getProduct(). Từ 2:00 tới 2:30 hit rate tụt còn khoảng 40% và p99 của API tăng vọt. Chọn cách sửa.',
    options: [
      {
        text: 'Tăng dung lượng cache lên 200.000 phần tử',
        why: 'Lượt quét 2 triệu key vẫn đẩy hết 200.000 key nóng ra, chỉ tốn thêm RAM. Kích thước không chữa được bệnh quét.',
      },
      {
        text: 'Cho job báo cáo đọc thẳng DB (hoặc replica) không qua cache, hoặc đổi sang cache chống quét như W-TinyLFU (Caffeine)',
        correct: true,
        why: 'Gốc vấn đề là cache pollution: key chỉ đọc một lần chiếm chỗ của key nóng. Tách đường đọc của job quét, hoặc dùng chính sách chỉ nhận key mới khi tần suất của nó cao hơn nạn nhân.',
      },
      {
        text: 'Giảm TTL xuống 1 phút để key bẩn hết hạn nhanh',
        why: 'TTL ngắn làm cả key nóng hết hạn liên tục: hit rate giảm cả ngày, còn trong 30 phút quét thì key nóng vẫn bị đẩy ra như cũ.',
      },
      {
        text: 'Chuyển sang FIFO cho rẻ hơn',
        why: 'FIFO cũng bị quét đẩy hết key nóng, lại còn đuổi key nóng cả lúc bình thường.',
      },
    ],
  },
  {
    id: 'craft.lru-why-structure',
    phase: 'craft',
    lesson: 'lru-cache',
    kind: 'multi',
    prompt: 'Về LRU cache O(1) dựng từ hash map + danh sách liên kết đôi, những phát biểu nào ĐÚNG?',
    options: [
      {
        text: 'Map trả về con trỏ tới node nên không phải duyệt danh sách để tìm key',
        correct: true,
        why: 'Đây là lý do có map: tra O(1) ra đúng node cần chuyển lên đầu.',
      },
      {
        text: 'Danh sách phải liên kết đôi để tháo một node ở giữa trong O(1)',
        correct: true,
        why: 'Tháo node cần sửa con trỏ next của node đứng trước. Danh sách đơn phải đi từ đầu để tìm node đó, thành O(n).',
      },
      {
        text: 'Node phải lưu cả key để khi đuổi node cuối còn xoá được entry tương ứng trong map',
        correct: true,
        why: 'Lúc đuổi ta đi từ danh sách (node trước TAIL) ngược về map. Thiếu key thì map giữ mãi con trỏ tới node đã bỏ.',
      },
      {
        text: 'Danh sách liên kết giúp tra cứu key nhanh hơn so với mảng',
        why: 'Tra cứu trên danh sách liên kết là O(n). Việc tra cứu là của map; danh sách chỉ giữ thứ tự dùng.',
      },
      {
        text: 'Có thể thay danh sách bằng min-heap theo thời điểm dùng cuối mà vẫn giữ O(1)',
        why: 'Mỗi lần get đổi thời điểm dùng của một node ở giữa heap, phải sift lại: O(log n). Đuổi (pop) cũng O(log n).',
      },
      {
        text: 'Hai node canh HEAD/TAIL giúp bỏ các nhánh if cho danh sách rỗng hay node ở biên',
        correct: true,
        why: 'Có node canh thì node thật nào cũng có prev và next khác null, chèn hay tháo đều chỉ là vài phép gán cố định.',
      },
    ],
  },
  {
    id: 'craft.lru-put-evict-order',
    phase: 'craft',
    lesson: 'lru-cache',
    kind: 'order',
    prompt: 'put(k, v) vào LRU cache đang đầy, k chưa có trong cache. Xếp các bước theo đúng thứ tự.',
    steps: [
      'Tra map: không có k',
      'Thấy số phần tử đã bằng dung lượng, cần đuổi một node',
      'Lấy node ngay trước TAIL (lâu nhất chưa dùng) và đọc key của nó',
      'Tháo node đó khỏi danh sách rồi xoá key đó khỏi map',
      'Tạo node mới (k, v) và chèn ngay sau HEAD',
      'Ghi map[k] = con trỏ tới node mới',
    ],
    explain:
      'Phải biết k chưa có thì mới cần đuổi (có rồi thì chỉ ghi đè). Phải đọc key của nạn nhân trước khi tháo, vì map cần key đó để xoá entry. Map chỉ trỏ được tới node sau khi node đã được tạo.',
  },
  {
    id: 'craft.lru-hitrate-db-load',
    phase: 'craft',
    lesson: 'lru-cache',
    kind: 'estimate',
    prompt:
      'Mỗi request đọc 3 key qua cache. Lưu lượng 8.000 request/s. Bình thường hit rate là 96%; khi job quét chạy, hit rate tụt còn 75%. Lúc đó DB phải chịu khoảng bao nhiêu query/s (chỉ tính query do miss)?',
    answer: 6000,
    unit: 'query/s',
    tolerance: 1.5,
    solution:
      'Số lần đọc cache: 8.000 × 3 = 24.000 lần/s. Bình thường miss 4% → 960 query/s xuống DB. Khi quét, miss 25% → 24.000 × 0,25 = 6.000 query/s, gấp hơn 6 lần, dù hit rate "chỉ" giảm 21 điểm phần trăm. Vì vậy phải theo dõi tỉ lệ miss (và evicted_keys) chứ không chỉ nhìn hit rate thấy "vẫn trên 70%".',
  },
  {
    id: 'craft.lru-go-review',
    phase: 'craft',
    lesson: 'lru-cache',
    kind: 'review',
    prompt:
      'LRU cache Go dưới đây có struct LRU { mu sync.RWMutex; cap int; ll *list.List; items map[string]*list.Element }, Front của ll là mới dùng nhất. Cache được gọi từ nhiều goroutine. Đánh dấu các dòng có lỗi.',
    lines: [
      'func (c *LRU) Get(key string) ([]byte, bool) {',
      '	c.mu.RLock()',
      '	defer c.mu.RUnlock()',
      '	el, ok := c.items[key]',
      '	if !ok {',
      '		return nil, false',
      '	}',
      '	c.ll.MoveToFront(el)',
      '	return el.Value.(*entry).val, true',
      '}',
      '',
      'func (c *LRU) Put(key string, val []byte) {',
      '	c.mu.Lock()',
      '	defer c.mu.Unlock()',
      '	if c.ll.Len() >= c.cap {',
      '		c.ll.Remove(c.ll.Front())',
      '	}',
      '	c.items[key] = c.ll.PushFront(&entry{key, val})',
      '}',
    ],
    bugs: [
      {
        line: 2,
        why: 'Get gọi MoveToFront, tức là GHI vào danh sách. Nhiều goroutine giữ RLock cùng lúc sẽ sửa con trỏ song song: data race, có thể làm đứt danh sách. Phải dùng Lock.',
      },
      {
        line: 16,
        why: 'Front là node mới dùng nhất: đang đuổi nhầm key nóng nhất. Lại còn không xoá key của node bị đuổi khỏi map, map giữ con trỏ tới node đã bỏ. Phải lấy Back() và delete(c.items, key của nó).',
      },
      {
        line: 18,
        why: 'Không kiểm tra key đã có: put lần hai tạo thêm một node cho cùng key, node cũ mồ côi vẫn chiếm chỗ trong danh sách và sẽ bị đuổi sau này như một key riêng.',
      },
    ],
    explain:
      'Sửa: Get dùng c.mu.Lock(); Put kiểm tra if el, ok := c.items[key]; ok { ghi đè, MoveToFront, return }; khi đầy thì old := c.ll.Back(), c.ll.Remove(old), delete(c.items, old.Value.(*entry).key). Hoặc dùng hashicorp/golang-lru/v2 đã kiểm chứng.',
  },
  {
    id: 'craft.lru-design-interview',
    phase: 'craft',
    lesson: 'lru-cache',
    kind: 'open',
    prompt:
      'Phỏng vấn: "Thiết kế một LRU cache trong process cho service nhiều thread, get/put O(1). Ngoài cấu trúc dữ liệu, bạn còn lo những gì khi đưa lên production?"',
    answer:
      'Cấu trúc: hash map từ key tới node, cộng danh sách liên kết đôi có node canh HEAD/TAIL; get tra map rồi chuyển node lên đầu, put khi đầy thì đuổi node trước TAIL và xoá key của nó khỏi map, mọi thao tác O(1). Đồng thời: get cũng ghi vào danh sách nên cần một khoá ghi cho cả cấu trúc (không phải RLock); tải cao thì chia nhiều shard theo hash của key. Giới hạn nên tính theo byte chứ không chỉ số phần tử, thêm TTL để dữ liệu cũ tự hết hạn và xoá key khi dữ liệu nguồn đổi. Chọn chính sách theo traffic: LRU bị lượt quét đẩy hết key nóng, nên cân nhắc W-TinyLFU. Cuối cùng là đo hit rate, số lần đuổi, và dùng thư viện đã kiểm chứng như Caffeine, golang-lru, lru-cache thay vì tự viết.',
    points: [
      'Hash map key → node + danh sách liên kết đôi, get/put O(1)',
      'get cũng ghi nên cần khoá ghi hoặc chia shard',
      'Giới hạn theo byte và có TTL / xoá khi dữ liệu đổi',
      'LRU yếu trước lượt quét; cân nhắc LFU / W-TinyLFU',
      'Đo hit rate, eviction; ưu tiên thư viện đã kiểm chứng',
    ],
  },
];
