import type { PracticeItem } from './types';

/** Câu luyện tập bổ sung cho các bài chưa có câu nào (đợt F). */
export const ITEMS_F: PracticeItem[] = [
  /* ================= data: B+ tree ================= */
  {
    id: 'data.btree-page-reads',
    phase: 'data',
    lesson: 'btree',
    kind: 'predict',
    prompt:
      'Bảng orders có 50 triệu hàng, khoá chính id là B+ tree. Mỗi trang 8 KB chứa khoảng 300 khóa. Truy vấn WHERE id = 42 phải đọc khoảng bao nhiêu trang index?',
    options: [
      {
        text: 'Khoảng 26 trang, vì cây cân bằng có độ cao log2(50 triệu)',
        why: 'Đó là cây nhị phân, mỗi node chỉ có 2 nhánh. B+ tree có fanout hàng trăm nên log cơ số 300, không phải cơ số 2.',
      },
      {
        text: 'Khoảng 4 trang: gốc, 2 tầng node trong, rồi leaf',
        correct: true,
        why: '300^3 = 27 triệu chưa đủ, 300^4 đủ cho 50 triệu, nên cây cao 3–4 tầng. Số trang đọc bằng chiều cao cây, và các tầng trên thường đã nằm sẵn trong cache.',
      },
      {
        text: 'Đúng 1 trang, vì index tra theo hash của khóa',
        why: 'Hash index mới là O(1). B+ tree phải đi từ gốc xuống leaf, đổi lại nó hỗ trợ quét khoảng và ORDER BY.',
      },
      {
        text: 'Khoảng 166.000 trang, vì phải quét chuỗi leaf tới khi gặp id 42',
        why: 'Đi theo chuỗi leaf chỉ dùng cho quét khoảng sau khi đã xuống tới leaf đầu. Tra một điểm đi thẳng xuống theo khóa phân cách.',
      },
    ],
  },
  {
    id: 'data.btree-uuidv4-insert-slow',
    phase: 'data',
    lesson: 'btree',
    kind: 'debug',
    prompt:
      'Team đổi khoá chính bảng events từ bigserial sang UUIDv4. Lúc bảng nhỏ không sao. Khi index lên 40 GB (RAM 16 GB), tốc độ INSERT giảm 5 lần, đĩa đọc ngẫu nhiên tăng vọt. Bảng gần như không có DELETE. Nguyên nhân chính?',
    code: `SELECT tree_level, leaf_pages, avg_leaf_density
FROM pgstatindex('events_pkey');

 tree_level | leaf_pages | avg_leaf_density
------------+------------+------------------
          3 |    5120000 |            61.2`,
    options: [
      {
        text: 'Index bị bloat do xoá nhiều, cần REINDEX định kỳ',
        why: 'Bảng gần như không có DELETE. Độ đầy 61% ở đây do tách trang khắp nơi, không phải do xoá.',
      },
      {
        text: 'Mọi INSERT tranh nhau leaf ngoài cùng bên phải (hot page)',
        why: 'Hot page là vấn đề của khóa tăng dần. UUIDv4 thì ngược lại: chèn rải đều khắp cây.',
      },
      {
        text: 'Khóa ngẫu nhiên rơi vào leaf bất kỳ: tách trang khắp nơi, trang chỉ đầy ~60%, và mỗi INSERT cần một trang leaf khác không có trong RAM',
        correct: true,
        why: 'Khi index lớn hơn RAM, gần như mỗi lần chèn là một lần đọc đĩa ngẫu nhiên. Khóa tăng dần luôn chèn vào leaf phải cùng đang nóng trong cache. Cần ID khó đoán thì dùng UUIDv7 hoặc ULID.',
      },
      {
        text: 'Cây đã cao quá, cần tăng order của B+ tree để cây thấp lại',
        why: 'Cây chỉ cao 3 tầng. Vấn đề là các leaf cần ghi không nằm trong cache, không phải chiều cao. Order do kích thước trang quyết định, không chỉnh được.',
      },
    ],
  },
  {
    id: 'data.btree-why-indexes',
    phase: 'data',
    lesson: 'btree',
    kind: 'open',
    prompt:
      'Vì sao gần như mọi index trong Postgres và InnoDB là B+ tree, chứ không phải cây nhị phân hay hash? Index (city, age) được lưu thế nào trong B+ tree?',
    answer:
      'Mỗi node của B+ tree là một trang đĩa (8 KB ở Postgres, 16 KB ở InnoDB) chứa hàng trăm khóa, nên fanout lớn và cây chỉ cao 3–4 tầng cho hàng chục triệu hàng. Cây nhị phân thì cao khoảng 24 tầng, tức 24 lần đọc ngẫu nhiên. Dữ liệu chỉ nằm ở leaf, các leaf nối nhau bằng con trỏ next, nên quét khoảng và ORDER BY chỉ cần đi xuống một lần rồi chạy ngang; hash index nhanh cho tra điểm nhưng không làm được việc này. Khi leaf tràn thì tách đôi và đẩy khóa phân cách lên cha; gốc tách thì cây cao thêm một tầng. Index (city, age) là B+ tree với khóa là cặp, so sánh city trước rồi mới tới age, nên mọi hàng cùng city nằm liền nhau; đó là lý do của quy tắc tiền tố trái nhất.',
    points: [
      'Mỗi node là một trang đĩa, fanout hàng trăm, cây cao 3–4 tầng',
      'Số trang đọc khi tra điểm bằng chiều cao cây',
      'Leaf nối nhau nên quét khoảng/ORDER BY rẻ, hash không làm được',
      'Leaf tràn thì tách, gốc tách thì cây cao thêm',
      'Index tổng hợp so sánh theo thứ tự cột, sinh ra quy tắc tiền tố trái nhất',
    ],
  },

  /* ================= data: Window function ================= */
  {
    id: 'data.window-default-range-frame',
    phase: 'data',
    lesson: 'window-functions',
    kind: 'predict',
    prompt: 'Bảng có hai dòng cùng ngày 02. Cột running trả về gì?',
    code: `SELECT day, amount,
       SUM(amount) OVER (ORDER BY day) AS running
FROM payments;

 day | amount
-----+-------
 01  |   100
 02  |    50
 02  |    30
 03  |    20`,
    options: [
      {
        text: '100, 150, 180, 200',
        why: 'Đó là kết quả của ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW. Khung mặc định khi có ORDER BY lại là RANGE.',
      },
      {
        text: '200, 200, 200, 200',
        why: 'Chỉ xảy ra khi OVER không có ORDER BY: khung là cả partition. Ở đây có ORDER BY day.',
      },
      {
        text: 'Lỗi: SUM là hàm gộp nên phải có GROUP BY day',
        why: 'Có OVER thì SUM là window function, giữ nguyên từng hàng, không cần GROUP BY.',
      },
      {
        text: '100, 180, 180, 200',
        correct: true,
        why: 'Khung mặc định là RANGE BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW, theo giá trị nên gồm cả các hàng hoà cùng day. Muốn cộng dồn từng hàng thì ghi rõ ROWS (và thêm cột phá hoà).',
      },
    ],
  },
  {
    id: 'data.window-latest-per-user-sort',
    phase: 'data',
    lesson: 'window-functions',
    kind: 'debug',
    prompt:
      'Truy vấn lấy đơn mới nhất của mỗi user chạy 9 giây trên bảng 30 triệu đơn. EXPLAIN cho thấy kế hoạch dưới đây. Cách sửa hợp lý nhất?',
    code: `SELECT * FROM (
  SELECT o.*, ROW_NUMBER() OVER (
    PARTITION BY user_id ORDER BY created_at DESC, id DESC) AS rn
  FROM orders o
) t WHERE rn = 1;

WindowAgg
  -> Sort  Sort Key: user_id, created_at DESC, id DESC
           Sort Method: external merge  Disk: 2100MB
     -> Seq Scan on orders`,
    options: [
      {
        text: 'Tăng work_mem toàn cục lên 4 GB để sort nằm gọn trong RAM',
        why: 'work_mem áp dụng cho mỗi node sort/hash của mỗi kết nối. 100 kết nối cùng chạy có thể đòi hàng trăm GB. Nó chỉ che triệu chứng.',
      },
      {
        text: 'Tạo index (user_id, created_at DESC, id DESC) để database đọc sẵn theo thứ tự, bỏ bước Sort',
        correct: true,
        why: 'Window function cần dữ liệu đã sắp theo (PARTITION BY, ORDER BY). Có index đúng các cột đó thì bước Sort tràn đĩa biến mất. Với top-1 còn có DISTINCT ON hoặc LATERAL LIMIT 1.',
      },
      {
        text: 'Thêm ORDER BY created_at DESC ở cuối câu để sort được tối ưu',
        why: 'ORDER BY cuối câu chỉ sắp đầu ra, còn thêm một bước sort nữa. Nó không thay được việc sắp theo partition.',
      },
      {
        text: 'Đưa điều kiện vào WHERE ROW_NUMBER() OVER (...) = 1 để lọc sớm',
        why: 'Window chạy sau WHERE nên câu này báo lỗi. Lọc phải ở subquery/CTE (hoặc QUALIFY ở DB có hỗ trợ).',
      },
    ],
  },
  {
    id: 'data.window-vs-group-by',
    phase: 'data',
    lesson: 'window-functions',
    kind: 'open',
    prompt:
      'Window function khác GROUP BY thế nào? Kể các bẫy hay gặp khi dùng ROW_NUMBER, RANK và SUM OVER trong báo cáo.',
    answer:
      'GROUP BY gộp mỗi nhóm thành một hàng, còn window function giữ nguyên từng hàng và thêm một cột tính trên "cửa sổ" của hàng đó: PARTITION BY chia nhóm, ORDER BY sắp trong nhóm, frame chọn các hàng hàm nhìn thấy. Với dữ liệu hoà, ROW_NUMBER đánh số 1, 2, 3; RANK cho cùng hạng rồi nhảy cóc (1, 1, 3); DENSE_RANK không nhảy (1, 1, 2). Bẫy thứ nhất: có ORDER BY trong OVER thì khung mặc định là RANGE, nên SUM cộng dồn gộp luôn các hàng cùng giá trị; muốn từng hàng phải ghi ROWS. Bẫy thứ hai: không lọc được window function trong WHERE vì nó chạy sau WHERE, phải bọc subquery. Bẫy thứ ba: ROW_NUMBER không có cột phá hoà cho kết quả không ổn định giữa các lần chạy, và database phải sort theo (PARTITION BY, ORDER BY) nên cần index phù hợp.',
    points: [
      'GROUP BY gộp hàng, window giữ từng hàng',
      'ROW_NUMBER, RANK, DENSE_RANK khác nhau khi hoà',
      'Khung mặc định là RANGE: SUM cộng dồn gộp hàng hoà, dùng ROWS',
      'Window chạy sau WHERE, lọc bằng subquery/CTE',
      'Cần cột phá hoà và index theo (PARTITION BY, ORDER BY)',
    ],
  },

  /* ================= data-advanced: Full-text search ================= */
  {
    id: 'data-advanced.fts-analyzer-no-reindex',
    phase: 'data-advanced',
    lesson: 'full-text-search',
    kind: 'debug',
    prompt:
      'Team thêm filter asciifolding vào analyzer của field name trên index products đang chạy để người gõ không dấu tìm được. Sau khi deploy, gõ "điện thoại" thì vẫn ra, nhưng "dien thoai" vẫn không ra sản phẩm cũ nào; chỉ sản phẩm vừa thêm hôm nay mới khớp. Vì sao?',
    options: [
      {
        text: 'Elasticsearch near real-time, phải chờ refresh khoảng 1 giây',
        why: 'Refresh chỉ làm document mới hiện ra sau ~1s. Ở đây sản phẩm cũ đã ở đó nhiều ngày mà vẫn không khớp.',
      },
      {
        text: 'Document cũ được index bằng analyzer cũ nên inverted index chỉ có term có dấu; đổi analyzer phải reindex sang index mới rồi đổi alias',
        correct: true,
        why: 'Analyzer chạy lúc index và lúc query phải giống nhau. Term "dien" chưa từng được ghi cho document cũ. Reindex vào products_v2, chạy đồng bộ song song, rồi đổi alias products một cách nguyên tử.',
      },
      {
        text: 'BM25 chấm điểm quá thấp cho truy vấn không dấu nên kết quả bị cắt khỏi top-k',
        why: 'BM25 chỉ xếp hạng các document đã khớp term. Không có posting list cho "dien" thì không có gì để chấm.',
      },
      {
        text: 'Cần đổi field name sang kiểu keyword để so khớp chính xác',
        why: 'keyword không qua analyzer, chỉ hợp để lọc chính xác/sắp xếp. Nó làm tìm kiếm theo từ tệ hơn.',
      },
    ],
  },
  {
    id: 'data-advanced.fts-pg-or-elastic',
    phase: 'data-advanced',
    lesson: 'full-text-search',
    kind: 'tradeoff',
    prompt:
      'Shop có 200 nghìn sản phẩm trong PostgreSQL. Cần ô tìm kiếm theo tên, gõ không dấu vẫn ra. Admin sửa tên xong phải tìm thấy ngay. Không cần facet hay autocomplete. Team 3 người, không muốn vận hành thêm hệ thống. Chọn gì?',
    options: [
      {
        text: 'WHERE name ILIKE \'%dien thoai%\' kèm index B-tree trên name',
        why: 'B-tree chỉ giúp khi biết phần đầu chuỗi; %...% vẫn đọc mọi hàng. ILIKE cũng không bỏ dấu và không xếp hạng.',
      },
      {
        text: 'Elasticsearch, app ghi DB xong thì gọi thêm API index sang ES',
        why: 'Dual write: một bên lỗi là kết quả tìm kiếm lệch DB mãi. Lại thêm một cluster phải vận hành, và vẫn chỉ eventual.',
      },
      {
        text: 'PostgreSQL FTS: cột tsvector với config simple + unaccent, index GIN',
        correct: true,
        why: 'Dữ liệu vừa phải, nhu cầu cơ bản, cập nhật cùng transaction nên tìm thấy ngay, không thêm hệ thống. Bỏ dấu bằng unaccent bọc trong hàm IMMUTABLE vì Postgres không có config tiếng Việt.',
      },
      {
        text: 'Elasticsearch đồng bộ bằng CDC (Debezium)',
        why: 'Đúng cách đồng bộ khi cần ES, nhưng là eventual (refresh ~1s cộng lag pipeline) và thêm Kafka Connect lẫn cluster ES. Quá nặng so với yêu cầu này.',
      },
    ],
  },
  {
    id: 'data-advanced.fts-sync-to-elastic',
    phase: 'data-advanced',
    lesson: 'full-text-search',
    kind: 'open',
    prompt:
      'Dữ liệu sản phẩm nằm ở PostgreSQL, tìm kiếm dùng Elasticsearch. Bạn đồng bộ hai bên thế nào, và đổi analyzer mà không gián đoạn ra sao?',
    answer:
      'DB là nguồn sự thật, index tìm kiếm là dữ liệu dẫn xuất và phải dựng lại được từ đầu. Tôi không dual write từ app mà dùng CDC (Debezium đọc WAL) hoặc transactional outbox, có indexer đọc sự kiện và ghi vào ES. Indexer phải idempotent và dùng external version (ví dụ updated_at hoặc LSN) để sự kiện tới muộn không ghi đè bản mới hơn. Lag của pipeline được theo dõi như một SLO, vì ES vốn near real-time (refresh ~1s). Khi đổi analyzer hay mapping, tạo index mới products_v2, reindex toàn bộ trong khi CDC vẫn chạy song song, kiểm tra bằng bộ truy vấn mẫu, rồi đổi alias products sang v2 một cách nguyên tử.',
    points: [
      'DB là nguồn sự thật, ES dựng lại được',
      'Không dual write: dùng CDC hoặc outbox',
      'Indexer idempotent, dùng version chống ghi đè ngược thứ tự',
      'Theo dõi lag pipeline; ES near real-time',
      'Đổi analyzer: reindex sang index mới rồi đổi alias',
    ],
  },

  /* ================= data-advanced: JOIN algorithms ================= */
  {
    id: 'data-advanced.join-bad-estimate-nested-loop',
    phase: 'data-advanced',
    lesson: 'join-algorithms',
    kind: 'debug',
    prompt:
      'Sau một đợt import 10 triệu đơn, báo cáo từ 200 ms thành 15 phút. EXPLAIN ANALYZE cho thấy:',
    code: `Nested Loop  (rows=10) (actual rows=10000000 loops=1)
  -> Seq Scan on orders o  (rows=10) (actual rows=10000000 loops=1)
       Filter: (status = 'paid')
  -> Index Scan using customers_pkey on customers c
       (actual rows=1 loops=10000000)`,
    options: [
      {
        text: 'Nested loop luôn chậm; đặt SET enable_nestloop = off trong cấu hình production',
        why: 'Nested loop là kế hoạch tốt khi vòng ngoài nhỏ. Tắt toàn cục làm hỏng các truy vấn khác; enable_* chỉ để thử nghiệm.',
      },
      {
        text: 'Planner dùng thống kê cũ (ước 10 hàng, thực tế 10 triệu) nên chọn nested loop; chạy ANALYZE orders',
        correct: true,
        why: 'rows=10 so với actual rows=10000000 là dấu hiệu thống kê sai. Sau ANALYZE, planner thấy hai bảng lớn và chọn hash join. Cột tương quan nhau thì cân nhắc CREATE STATISTICS.',
      },
      {
        text: 'Thiếu index trên customers.id nên vòng trong phải quét cả bảng',
        why: 'Plan cho thấy vòng trong đã dùng Index Scan trên customers_pkey. Vấn đề là nó chạy 10 triệu lần.',
      },
      {
        text: 'work_mem quá nhỏ nên hash join phải chia batch ra đĩa',
        why: 'Kế hoạch này không có hash join nào. work_mem không phải lý do planner chọn nested loop ở đây.',
      },
    ],
  },
  {
    id: 'data-advanced.hash-join-batches',
    phase: 'data-advanced',
    lesson: 'join-algorithms',
    kind: 'predict',
    prompt:
      'EXPLAIN ANALYZE của một hash join giữa hai bảng lớn có dòng dưới đây. Điều gì đang xảy ra?',
    code: `Hash Join  (actual time=8400 rows=4200000)
  Hash Cond: (o.user_id = u.id)
  -> Seq Scan on orders o
  -> Hash  (Buckets: 262144  Batches: 16  Memory Usage: 8193kB)
        -> Seq Scan on users u`,
    options: [
      {
        text: 'Hash table không vừa work_mem × hash_mem_multiplier nên cả hai bảng được chia 16 phần theo hash, ghi tạm ra đĩa rồi join từng cặp',
        correct: true,
        why: 'Đây là grace hash join: kết quả vẫn đúng nhưng chậm hơn nhiều so với Batches: 1. Cân nhắc tăng work_mem cho riêng phiên đó, hoặc giảm số cột/hàng phía build.',
      },
      {
        text: 'Kết quả có thể bị trùng hoặc thiếu hàng vì hash table bị cắt',
        why: 'Chia batch không làm sai kết quả; mỗi cặp phần cùng hash được join đầy đủ. Chỉ tốn thêm I/O.',
      },
      {
        text: 'Postgres sẽ tự chuyển sang nested loop giữa chừng khi hết bộ nhớ',
        why: 'Planner chọn thuật toán trước khi chạy. Khi chạy thiếu bộ nhớ, hash join tăng số batch chứ không đổi thuật toán.',
      },
      {
        text: '16 batch nghĩa là join chạy song song trên 16 worker',
        why: 'Song song hiện bằng Gather và Workers Launched. Batches là số phần dữ liệu bị chia ra đĩa.',
      },
    ],
  },
  {
    id: 'data-advanced.join-three-algorithms',
    phase: 'data-advanced',
    lesson: 'join-algorithms',
    kind: 'open',
    prompt:
      'Database có những thuật toán JOIN nào? Mỗi cái thắng khi nào, và vì sao với MySQL index trên cột khoá ngoại gần như bắt buộc?',
    answer:
      'Nested loop duyệt từng hàng bảng ngoài và tìm trong bảng trong, chi phí N × M, hoặc N × log M nếu bảng trong có index; nó thắng khi vòng ngoài rất nhỏ (ví dụ WHERE u.id = 42) và dùng được cho điều kiện không phải dấu bằng. Hash join dựng hash table từ bảng nhỏ rồi dò bằng bảng lớn, chi phí N + M, thắng với hai bảng lớn JOIN bằng dấu =, nhưng cần bộ nhớ; không đủ thì chia batch ra đĩa và chậm đi. Sort-merge sắp cả hai theo khóa rồi trộn, thắng khi dữ liệu đã có thứ tự sẵn từ index hay bước trước. Planner chọn dựa trên ước lượng số hàng, nên thống kê sai là nguyên nhân hay gặp của kế hoạch tệ. MySQL chỉ có hash join từ 8.0.18 và không có merge join, nên phần lớn JOIN là nested loop và cần index trên cột JOIN.',
    points: [
      'Nested loop: N × M, hoặc N × log M với index; thắng khi vòng ngoài nhỏ',
      'Hash join: N + M, cần dấu = và bộ nhớ; tràn thì chia batch',
      'Sort-merge: thắng khi dữ liệu đã sắp sẵn',
      'Planner chọn theo ước lượng; thống kê sai dẫn tới kế hoạch sai',
      'MySQL thiếu merge join, hash join mới có từ 8.0.18 nên cần index cột JOIN',
    ],
  },

  /* ================= api-advanced: Congestion control ================= */
  {
    id: 'api-advanced.cc-window-limits-throughput',
    phase: 'api-advanced',
    lesson: 'congestion-control',
    kind: 'debug',
    prompt:
      'Sao lưu giữa hai DC qua link 1 Gbit/s, RTT 100 ms, tỉ lệ gửi lại gần 0. Tốc độ copy đứng yên ở khoảng 5 Mbit/s. Bên nhận chạy một hệ thống cũ không bật window scaling (rwnd tối đa 64 KB). Nguyên nhân?',
    options: [
      {
        text: 'Mạng bị nghẽn nên cwnd liên tục bị cắt nửa',
        why: 'Nghẽn thì phải có mất gói và gửi lại. Ở đây retrans gần 0, cwnd không bị cắt.',
      },
      {
        text: 'Link 1 Gbit/s thực tế chỉ đạt vài phần trăm vì overhead header TCP/IP',
        why: 'Header chỉ chiếm vài phần trăm băng thông, không thể làm tụt 200 lần.',
      },
      {
        text: 'Bên gửi kẹt ở slow start vì kết nối mới',
        why: 'Slow start tăng gấp đôi mỗi RTT, sau vài giây đã vượt xa 64 KB. Copy dài thì không còn ở slow start.',
      },
      {
        text: 'Băng thông bị chặn ở rwnd / RTT = 64 KB / 0,1 s ≈ 5 Mbit/s; cần window scaling và buffer cỡ BDP (~12,5 MB)',
        correct: true,
        why: 'Bên gửi chỉ được có min(rwnd, cwnd) byte chưa ACK. Lấp đầy 1 Gbit/s × 100 ms cần 12,5 MB đang bay, nên cả tcp_rmem bên nhận và tcp_wmem bên gửi phải đủ lớn.',
      },
    ],
  },
  {
    id: 'api-advanced.cc-reno-timeout',
    phase: 'api-advanced',
    lesson: 'congestion-control',
    kind: 'predict',
    prompt:
      'Một kết nối TCP Reno đang ở cwnd = 32 MSS, ssthresh = 64. Không nhận được ACK nào cho tới khi hết RTO (timeout). Sau đó cwnd và ssthresh thế nào?',
    options: [
      {
        text: 'ssthresh = 16, cwnd = 16, tiếp tục congestion avoidance',
        why: 'Đó là phản ứng với 3 ACK lặp (fast recovery). Timeout bị phạt nặng hơn.',
      },
      {
        text: 'ssthresh = 16, cwnd = 1, slow start lại: gấp đôi mỗi RTT tới 16 rồi +1 MSS mỗi RTT',
        correct: true,
        why: 'Im lặng hoàn toàn gợi ý nghẽn nặng nên Reno lùi về cwnd = 1. ACK lặp thì chứng tỏ các gói sau vẫn đi qua, nên chỉ cắt nửa.',
      },
      {
        text: 'ssthresh giữ 64, cwnd = 1',
        why: 'Mỗi lần mất gói, ssthresh được đặt bằng cwnd/2 để lần sau slow start dừng sớm hơn ở vùng an toàn.',
      },
      {
        text: 'cwnd = 22 (giảm còn 70%), tăng theo hàm bậc ba',
        why: 'Đó là CUBIC khi mất gói, không phải Reno khi timeout.',
      },
    ],
  },
  {
    id: 'api-advanced.cc-rwnd-vs-cwnd',
    phase: 'api-advanced',
    lesson: 'congestion-control',
    kind: 'open',
    prompt:
      'rwnd và cwnd khác nhau thế nào? Vì sao tải 1 MB qua kết nối TCP mới chậm hơn qua kết nối đã dùng lâu?',
    answer:
      'rwnd là flow control: bên nhận quảng cáo chỗ trống trong recv buffer qua mỗi ACK để bảo vệ chính nó. cwnd là congestion control: bên gửi tự ước lượng từ tín hiệu mất gói hoặc độ trễ để bảo vệ mạng. Bên gửi chỉ được có min(rwnd, cwnd) byte chưa ACK, nên băng thông tối đa xấp xỉ cửa sổ chia RTT. Kết nối mới phải bắt tay rồi slow start từ initcwnd = 10 (khoảng 14 KB), gấp đôi mỗi RTT, nên 1 MB cần thêm vài RTT để lấy đà. Kết nối keep-alive đã có cwnd lớn, trừ khi nghỉ lâu hơn RTO và bị slow start after idle hạ về initcwnd; vì vậy connection pool và HTTP/2 quan trọng.',
    points: [
      'rwnd do bên nhận quảng cáo, bảo vệ bên nhận',
      'cwnd do bên gửi tự tính, bảo vệ mạng',
      'Bên gửi dùng min(rwnd, cwnd); throughput ≈ cửa sổ / RTT',
      'Kết nối mới đi qua slow start từ initcwnd ~14 KB',
      'Keep-alive/pool giữ cwnd lớn (trừ slow start after idle)',
    ],
  },

  /* ================= api-advanced: Nagle & delayed ACK ================= */
  {
    id: 'api-advanced.nagle-40ms-write-write-read',
    phase: 'api-advanced',
    lesson: 'nagle-delayed-ack',
    kind: 'debug',
    prompt:
      'Client tự viết gọi một RPC nội bộ cùng data center (RTT 0,3 ms). Mỗi lời gọi tốn đều 40 ms, CPU hai bên rảnh. tcpdump -ttt:',
    code: `0.000000 c > s: Flags [P.], length 8     <- header
0.040121 s > c: Flags [.],  ack 9
0.000043 c > s: Flags [P.], length 40    <- body
0.000210 s > c: Flags [P.], length 16    <- response`,
    options: [
      {
        text: 'Server xử lý chậm 40 ms rồi mới trả lời',
        why: 'Response về chỉ 0,2 ms sau khi body tới. 40 ms nằm ở trước khi body được gửi.',
      },
      {
        text: 'Nagle giữ body vì header chưa được ACK; server hoãn ACK 40 ms vì chưa có gì để gửi kèm. Gộp header + body trong một write và bật TCP_NODELAY',
        correct: true,
        why: 'Mẫu write-write-read: hai tối ưu chờ nhau tới khi đồng hồ delayed ACK (40 ms trên Linux) hết. Gộp message trong app là cách sửa gốc; NODELAY là mặc định hợp lý cho giao thức request/response.',
      },
      {
        text: 'Mỗi lời gọi mở kết nối mới nên tốn thêm thời gian bắt tay TCP',
        why: 'Bắt tay chỉ tốn khoảng một RTT (0,3 ms), và trong log không có SYN.',
      },
      {
        text: 'Mạng nghẽn, cwnd bị cắt nên gói body phải chờ',
        why: 'Không có gửi lại, và một gói 40 byte nằm gọn trong cwnd ban đầu. Con số đều đặn 40 ms là dấu hiệu của bộ đếm giờ, không phải nghẽn.',
      },
    ],
  },
  {
    id: 'api-advanced.nagle-fix-priority',
    phase: 'api-advanced',
    lesson: 'nagle-delayed-ack',
    kind: 'tradeoff',
    prompt:
      'Thư viện client của bạn ghi protocol bằng nhiều write nhỏ: header, từng trường, rồi body, và bị trễ 40 ms mỗi request. Cách sửa nào tốt nhất?',
    options: [
      {
        text: 'Đặt TCP_QUICKACK một lần trên server khi accept kết nối',
        why: 'Trên Linux cờ này không cố định; kernel có thể quay lại delayed ACK, phải đặt lại sau mỗi lần đọc. Và nó không bớt được gói nhỏ.',
      },
      {
        text: 'Chỉ bật TCP_NODELAY, giữ nguyên các write nhỏ',
        why: 'Hết trễ, nhưng mỗi trường là một system call và một gói nhỏ: mạng ngập gói tí hon, CPU tốn cho header và ngắt. NODELAY không thay được việc gom.',
      },
      {
        text: 'Xây cả message trong một buffer (hoặc writev) rồi write một lần, kèm TCP_NODELAY',
        correct: true,
        why: 'Ít system call, ít gói, Nagle không còn gì để giữ. NODELAY bảo đảm message cuối cùng đi ngay. Đây là thứ tự ưu tiên của bài.',
      },
      {
        text: 'Tăng send buffer (SO_SNDBUF) để kernel giữ được nhiều dữ liệu hơn',
        why: 'Nagle giữ gói vì có dữ liệu chưa được ACK, không phải vì buffer đầy. Buffer to hơn không đổi gì.',
      },
    ],
  },
  {
    id: 'api-advanced.nagle-delayed-ack-explain',
    phase: 'api-advanced',
    lesson: 'nagle-delayed-ack',
    kind: 'open',
    prompt:
      'Vì sao gọi Redis trong cùng data center có thể mất đúng 40 ms? TCP_NODELAY làm gì, và có nên bật mọi nơi?',
    answer:
      'Nagle ở bên gửi giữ gói nhỏ lại khi còn dữ liệu chưa được ACK, để bớt gói tí hon. Delayed ACK ở bên nhận không ACK ngay mà chờ có dữ liệu để gửi kèm, tối đa 40 ms trên Linux (200 ms trên Windows). Với mẫu write-write-read, write thứ hai bị Nagle giữ chờ ACK, còn bên nhận chưa đủ request để trả lời nên hoãn ACK: hai bên chờ nhau đúng 40 ms. TCP_NODELAY tắt Nagle, mỗi write đi ngay; nên bật cho giao thức tương tác như RPC, DB, cache, HTTP, và Go hay nhiều driver đã bật sẵn. Nhưng vẫn phải gom message trong app, vì NODELAY với nhiều write nhỏ sẽ làm ngập gói; còn luồng dữ liệu lớn không cần trả lời ngay (log, telemetry) thì Nagle vẫn có ích.',
    points: [
      'Nagle giữ gói nhỏ khi còn dữ liệu chưa ACK',
      'Delayed ACK chờ tới 40 ms (Linux) để gửi kèm',
      'Mẫu write-write-read làm hai bên chờ nhau',
      'TCP_NODELAY tắt Nagle, nên bật cho request/response',
      'Vẫn phải gom write trong app; Nagle hợp với luồng lớn',
    ],
  },

  /* ================= container: Container networking ================= */
  {
    id: 'container.bind-loopback-in-netns',
    phase: 'container',
    lesson: 'container-networking',
    kind: 'debug',
    prompt:
      'Chạy docker run -p 8080:3000 api. Trên host, curl localhost:8080 báo "Connection reset by peer". Bên trong container mọi thứ vẫn chạy:',
    code: `$ docker exec api ss -ltn
State   Local Address:Port
LISTEN  127.0.0.1:3000

$ docker exec api curl -s localhost:3000/health
ok`,
    options: [
      {
        text: 'ufw trên host đang chặn cổng 8080',
        why: 'Gói tới container đã DNAT đi nhánh FORWARD, không qua INPUT, nên ufw thường không chặn được. Lỗi ở phía app.',
      },
      {
        text: 'App lắng nghe 127.0.0.1, là loopback của netns container; gói DNAT tới IP container:3000 không có ai nhận. App phải bind 0.0.0.0',
        correct: true,
        why: 'Mỗi container có ngăn xếp mạng riêng. Gói từ docker0 tới 172.17.0.x:3000 không tới được socket chỉ nghe trên lo của container.',
      },
      {
        text: 'Thiếu luật DNAT; phải thêm --network host',
        why: '-p đã tạo DNAT đúng. host network chỉ che lỗi bind và đánh đổi cô lập cùng nguy cơ xung đột cổng.',
      },
      {
        text: 'Cặp veth chưa được gắn vào bridge docker0',
        why: 'Khi đó container không ra được mạng và gói không tới được nó (timeout), chứ không bị reset ngay. Health check bên trong cũng không nói gì về veth.',
      },
    ],
  },
  {
    id: 'container.publish-bypasses-ufw',
    phase: 'container',
    lesson: 'container-networking',
    kind: 'predict',
    prompt:
      'Server có ufw chặn mọi cổng trừ 22 và 443. Ai đó chạy docker run -d -p 5432:5432 postgres. Từ Internet, kết nối tới IP-server:5432 thì sao?',
    options: [
      {
        text: 'Bị chặn, vì ufw chặn mọi cổng không được mở',
        why: 'ufw lọc ở chuỗi INPUT. Gói tới cổng publish bị DNAT ở PREROUTING rồi đi FORWARD, không qua INPUT.',
      },
      {
        text: 'Kết nối được, vì gói DNAT tới container đi nhánh FORWARD; cần bind 127.0.0.1:5432:5432, không publish, hoặc lọc ở DOCKER-USER',
        correct: true,
        why: 'Đây là lỗi hay gặp: DB bị lộ ra Internet dù tưởng firewall đã chặn. Luật lọc cho container đặt ở chuỗi DOCKER-USER.',
      },
      {
        text: 'Chỉ kết nối được từ các container khác trên cùng bridge',
        why: '-p 5432:5432 mặc định publish trên 0.0.0.0, tức mọi card mạng của host.',
      },
    ],
  },
  {
    id: 'container.port-publish-packet-path',
    phase: 'container',
    lesson: 'container-networking',
    kind: 'open',
    prompt:
      'Với docker run -p 8080:80 nginx, mô tả đường đi của một request từ máy ngoài tới container và chiều đi ra Internet của container.',
    answer:
      'Container có network namespace riêng, nối với host bằng một cặp veth: một đầu là eth0 trong container, đầu kia gắn vào bridge docker0 làm gateway. Request tới IP-host:8080 bị DNAT ở chuỗi PREROUTING, đổi đích thành 172.17.0.x:80, rồi đi nhánh FORWARD qua docker0 và veth vào container; vì không qua INPUT nên ufw không chặn được. Conntrack nhớ bản dịch để gói trả lời được đổi ngược lại địa chỉ nguồn. Chiều đi ra, gói từ container qua docker0 tới POSTROUTING và bị MASQUERADE thành IP của host. Khi debug, tôi đi theo lớp: app có bind 0.0.0.0 không, route và DNS, tcpdump trên veth, docker0, eth0, và bộ đếm của luật iptables.',
    points: [
      'Network namespace riêng, nối bằng cặp veth vào bridge docker0',
      'DNAT ở PREROUTING đổi đích sang IP:80 của container',
      'Gói đi FORWARD, không qua INPUT nên ufw không chặn',
      'Conntrack dịch ngược chiều về',
      'Đi ra thì MASQUERADE thành IP host',
    ],
  },

  /* ================= container: Kiến trúc Kubernetes ================= */
  {
    id: 'container.k8s-node-dies-timeline',
    phase: 'container',
    lesson: 'k8s-architecture',
    kind: 'predict',
    prompt:
      'Một worker node mất điện lúc 10:00:00. Trên đó có 2 pod của Deployment api (replicas: 6), cấu hình mặc định. Điều gì xảy ra?',
    options: [
      {
        text: 'kubelet trên node đó khởi động lại 2 pod ngay lập tức trên node khác',
        why: 'kubelet chỉ quản lý pod trên chính node của nó, và node đã mất điện. Việc tạo pod thay thế là của ReplicaSet controller và scheduler.',
      },
      {
        text: 'Scheduler chuyển (live migrate) 2 container đang chạy sang node khác',
        why: 'Kubernetes không di chuyển container. Nó xoá pod cũ và tạo pod mới, khởi động lại từ đầu.',
      },
      {
        text: 'Sau ~40–50 giây node thành NotReady, 2 pod bị đặt Ready=False và rời khỏi Service; khoảng 5 phút sau chúng bị evict và ReplicaSet tạo 2 pod mới trên node còn sống',
        correct: true,
        why: 'kubelet ngừng gia hạn Lease, hết node-monitor-grace-period thì node bị gắn taint unreachable:NoExecute; hết tolerationSeconds (300s) thì pod bị evict và vòng reconcile kéo số bản sao về 6.',
      },
      {
        text: 'Không có pod mới cho tới khi admin xoá Node object bằng tay',
        why: 'Đó là cách StatefulSet cư xử để tránh hai bản cùng ghi một volume. Deployment thì tự tạo pod thay thế.',
      },
    ],
  },
  {
    id: 'container.k8s-scheduler-down',
    phase: 'container',
    lesson: 'k8s-architecture',
    kind: 'debug',
    prompt:
      'Trong 15 phút: các pod đang chạy vẫn phục vụ traffic bình thường, kubectl get vẫn trả lời, nhưng mọi pod mới tạo đều kẹt Pending và describe pod không có event nào (kể cả FailedScheduling). Thành phần nào có khả năng hỏng nhất?',
    options: [
      {
        text: 'etcd mất dữ liệu',
        why: 'etcd hỏng thì API server không đọc/ghi được, kubectl get cũng lỗi. Ở đây API vẫn trả lời.',
      },
      {
        text: 'kube-scheduler: không ai chọn node và ghi binding cho pod Pending',
        correct: true,
        why: 'Các thành phần độc lập, chỉ nói chuyện qua API server. Scheduler chết thì pod mới chờ mãi, pod đang chạy không hề hấn gì. Không có cả event FailedScheduling vì chính scheduler mới sinh ra event đó.',
      },
      {
        text: 'Cluster hết CPU nên không còn node nào nhận pod',
        why: 'Khi đó scheduler vẫn chạy và ghi event FailedScheduling "Insufficient cpu". Ở đây không có event nào.',
      },
      {
        text: 'kubelet trên mọi node đã chết',
        why: 'Pod Pending là chưa được gán node, chưa tới phần việc của kubelet. Và kubelet chết thì các node sẽ NotReady sau ~40s.',
      },
    ],
  },
  {
    id: 'container.k8s-apply-to-running',
    phase: 'container',
    lesson: 'k8s-architecture',
    kind: 'open',
    prompt:
      'Từ lúc chạy kubectl apply một Deployment tới khi container chạy trên node, chuyện gì xảy ra? Vì sao mô hình watch + reconcile bền với lỗi?',
    answer:
      'kubectl gửi object tới kube-apiserver; API server xác thực, phân quyền, chạy admission rồi lưu vào etcd, và chỉ có nó đọc ghi etcd. Deployment controller đang watch thấy Deployment mới thì tạo ReplicaSet, ReplicaSet controller tạo các Pod chưa có node. Scheduler watch pod Pending, lọc và chấm điểm node rồi ghi binding. kubelet trên node đó thấy pod được giao, gọi container runtime qua CRI để tạo sandbox và chạy container, rồi báo status. Mỗi controller là level-triggered: nó so spec với thực tế và sửa phần chênh lệch, nên lỡ sự kiện hay khởi động lại vẫn đúng ở lần reconcile sau; một thành phần chết chỉ làm ngừng phần việc của nó. Lưu ý apply thành công chỉ nghĩa là object đã vào etcd, phải chờ bằng kubectl rollout status.',
    points: [
      'API server xác thực, admission, lưu etcd; chỉ nó ghi etcd',
      'Deployment → ReplicaSet → Pod qua các controller',
      'Scheduler lọc, chấm điểm, ghi binding',
      'kubelet gọi runtime qua CRI để chạy container',
      'Level-triggered reconcile: lỡ sự kiện vẫn đúng, thành phần độc lập',
    ],
  },

  /* ================= container: ConfigMap, Secret & Helm ================= */
  {
    id: 'container.configmap-env-no-reload',
    phase: 'container',
    lesson: 'k8s-config-helm',
    kind: 'debug',
    prompt:
      'Bạn đổi LOG_LEVEL từ info sang debug trong ConfigMap app-config và kubectl apply thành công. 20 phút sau, pod vẫn log ở mức info. Pod dùng cấu hình:',
    code: `envFrom:
  - configMapRef:
      name: app-config`,
    options: [
      {
        text: 'kubelet đồng bộ ConfigMap chậm, chờ thêm vài phút',
        why: 'Độ trễ ~1–2 phút chỉ áp dụng cho ConfigMap mount dạng volume. Biến môi trường được đọc một lần lúc container khởi động.',
      },
      {
        text: 'Env chỉ được nạp lúc container start; phải rollout lại, và nên dùng checksum annotation để đổi config tự kích hoạt rollout',
        correct: true,
        why: 'Đổi ConfigMap không đổi pod template nên Deployment không rollout. Checksum annotation (Helm) hoặc ConfigMap có hash trong tên (Kustomize) làm mỗi lần đổi config đi qua rollout và readiness.',
      },
      {
        text: 'ConfigMap phải đặt immutable: true thì thay đổi mới có hiệu lực',
        why: 'immutable: true là để không ai sửa được object cũ, ngược hẳn với việc nhận thay đổi.',
      },
      {
        text: 'Cần mount bằng subPath để file luôn được cập nhật',
        why: 'subPath là trường hợp không bao giờ được cập nhật. Và app này đọc env chứ không đọc file.',
      },
    ],
  },
  {
    id: 'container.secret-storage-choice',
    phase: 'container',
    lesson: 'k8s-config-helm',
    kind: 'tradeoff',
    prompt:
      'Service cần mật khẩu DB production. Toàn bộ manifest quản lý bằng Git và Argo CD. Cách nào an toàn nhất?',
    options: [
      {
        text: 'Commit secret.yaml vào Git, giá trị đã base64 nên không đọc được',
        why: 'Base64 không phải mã hoá: echo ... | base64 -d là ra. Mọi người có quyền đọc repo đều có mật khẩu.',
      },
      {
        text: 'Đặt mật khẩu trong values-prod.yaml của Helm chart, repo là private',
        why: 'Repo private vẫn là mật khẩu dạng rõ trong lịch sử Git, khó thu hồi và ai clone cũng có.',
      },
      {
        text: 'Build mật khẩu vào image production qua biến ENV trong Dockerfile',
        why: 'Mật khẩu nằm trong mọi registry và mọi máy đã pull image, và phải build image riêng cho từng môi trường.',
      },
      {
        text: 'Giá trị thật ở AWS Secrets Manager/Vault, External Secrets Operator đưa vào Secret; bật mã hoá etcd và giới hạn RBAC đọc secret',
        correct: true,
        why: 'Git chỉ chứa tham chiếu. Secret trong cluster vẫn chỉ là base64 nên phải dựa vào encryption at rest và RBAC (get/list/watch secrets, cả quyền tạo pod).',
      },
    ],
  },
  {
    id: 'container.helm-release-rollback',
    phase: 'container',
    lesson: 'k8s-config-helm',
    kind: 'open',
    prompt:
      'Giải thích chart, values và release trong Helm. helm rollback làm gì, có rollback được database không? Pipeline nên chạy helm upgrade thế nào?',
    answer:
      'Chart gồm Chart.yaml, values.yaml mặc định và thư mục templates dùng Go template; values được ghép theo thứ tự values.yaml, rồi -f values-prod.yaml, rồi --set (chỉ dùng cho thứ CI sinh ra như image tag). Release là một lần cài chart với tên, mỗi lần upgrade hay rollback tạo một revision mới, lưu trong Secret sh.helm.release.v1 ở namespace đó. helm rollback áp lại manifest của revision cũ thành revision mới; nó không đụng dữ liệu, nên migration DB đã chạy qua hook sẽ không bị hoàn tác, migration phải tương thích ngược. Trong CI tôi chạy helm lint và helm template để bắt lỗi YAML, rồi helm upgrade với --wait/--atomic để release không báo deployed khi pod đang crash. Không sửa tay bằng kubectl edit các resource do Helm quản lý.',
    points: [
      'Chart: Chart.yaml, values.yaml, templates',
      'Thứ tự ghép values: values.yaml < -f < --set',
      'Release có revision, lưu trong Secret của namespace',
      'Rollback áp lại manifest cũ, không rollback dữ liệu/migration',
      'upgrade với --wait/--atomic, lint/template trong CI',
    ],
  },

  /* ================= container: Terraform ================= */
  {
    id: 'container.terraform-rename-destroys',
    phase: 'container',
    lesson: 'terraform',
    kind: 'predict',
    prompt:
      'Bạn chuyển database vào một module cho gọn. Code cũ có aws_db_instance.main, code mới khai báo cùng cấu hình trong module "db" (địa chỉ module.db.aws_db_instance.this). Không thêm gì khác. terraform plan sẽ đề xuất gì?',
    options: [
      {
        text: 'No changes, vì cấu hình database giống hệt',
        why: 'State ánh xạ theo địa chỉ trong code. Địa chỉ cũ biến mất, địa chỉ mới chưa có trong state.',
      },
      {
        text: 'Update in-place (~) để đổi tên resource trong state',
        why: 'Terraform không tự đoán hai địa chỉ là một resource. Phải nói rõ bằng moved hoặc terraform state mv.',
      },
      {
        text: 'Destroy aws_db_instance.main và create module.db.aws_db_instance.this: một database mới, rỗng. Cần khối moved { from, to }',
        correct: true,
        why: 'Đổi địa chỉ nghĩa là xoá cái cũ, tạo cái mới. Một dòng destroy trên database dễ bị bỏ qua khi không đọc kỹ plan. Khối moved cập nhật state mà không đụng tới resource thật.',
      },
    ],
  },
  {
    id: 'container.terraform-count-shift',
    phase: 'container',
    lesson: 'terraform',
    kind: 'debug',
    prompt:
      'Bạn xoá "logs" khỏi danh sách bucket. Plan đề xuất thay thế (replace) bucket "backups" và xoá bucket thứ ba, trong khi bạn chỉ muốn xoá "logs". Vì sao, và sửa thế nào?',
    code: `variable "buckets" { default = ["assets", "logs", "backups"] }

resource "aws_s3_bucket" "b" {
  count  = length(var.buckets)
  bucket = "shop-\${var.buckets[count.index]}"
}

# plan sau khi xoá "logs":
#  -/+ aws_s3_bucket.b[1]  bucket: "shop-logs" -> "shop-backups"
#   -  aws_s3_bucket.b[2]`,
    options: [
      {
        text: 'Provider AWS bị nâng version nên tính lại mọi bucket; ghim version provider',
        why: 'Ghim version là việc nên làm, nhưng plan ở đây khớp hoàn toàn với việc index dịch: b[1] đổi tên, b[2] biến mất.',
      },
      {
        text: 'State bị drift do ai đó sửa tay; chạy terraform plan -refresh-only rồi apply',
        why: 'Drift thì thuộc tính thật khác state. Ở đây thay đổi đến từ chính code, không phải từ cloud.',
      },
      {
        text: 'count định danh theo vị trí: xoá phần tử giữa làm "backups" dịch từ index 2 về 1. Dùng for_each = toset(var.buckets) để địa chỉ theo key ổn định',
        correct: true,
        why: 'Với count, b[1] từng là logs giờ thành backups (đổi tên bucket buộc replace), còn b[2] thừa nên bị xoá. for_each cho địa chỉ b["backups"] không đổi khi danh sách thay đổi.',
      },
      {
        text: 'Thêm lifecycle { prevent_destroy = true } là giải quyết xong',
        why: 'prevent_destroy chỉ làm plan báo lỗi, chặn cả việc xoá "logs" bạn muốn. Gốc rễ là địa chỉ theo index.',
      },
    ],
  },
  {
    id: 'container.terraform-state-team',
    phase: 'container',
    lesson: 'terraform',
    kind: 'open',
    prompt:
      'State file của Terraform dùng để làm gì? Một team 8 người nên quản lý state thế nào, và nếu ai đó sửa tay trên console thì sao?',
    answer:
      'State ánh xạ địa chỉ trong code sang ID thật trên cloud, kèm thuộc tính lần cuối biết và thứ tự phụ thuộc khi xoá; mất state thì Terraform quên resource và sẽ tạo trùng. Với team, state phải ở remote backend như S3 hay GCS, bật mã hoá và versioning để khôi phục được, và có locking (DynamoDB hoặc use_lockfile) để hai người apply cùng lúc thì người sau bị từ chối thay vì ghi đè state. Không commit state vào Git vì nó chứa secret dạng rõ và Git không có khoá; không sửa tay mà dùng state mv/rm, moved, import. Nên chia state theo môi trường và tầng để giới hạn blast radius, và apply qua pipeline dùng đúng plan đã review. Nếu ai đó sửa tay, plan với refresh sẽ phát hiện drift và đề xuất đưa về code; khi đó chọn hoàn tác hay cập nhật code, và chạy plan -detailed-exitcode định kỳ để phát hiện sớm.',
    points: [
      'State ánh xạ địa chỉ code với ID thật; mất state thì tạo trùng',
      'Remote backend có mã hoá và versioning',
      'Locking để tránh hai người apply ghi đè nhau',
      'Không commit state (chứa secret), không sửa tay file state',
      'Drift: plan phát hiện, chọn hoàn tác hay cập nhật code',
    ],
  },

  /* ================= scale: CDN ================= */
  {
    id: 'scale.cdn-zero-hit-ratio',
    phase: 'scale',
    lesson: 'cdn',
    kind: 'debug',
    prompt:
      'Đặt CDN trước trang danh mục sản phẩm công khai, nhưng tải origin không giảm, hit ratio gần 0%. Lần nào cũng thấy:',
    code: `$ curl -sI https://shop.example.com/c/dien-thoai | grep -iE "cache-control|x-cache|age"
cache-control: private, no-cache, no-store, must-revalidate
x-cache: MISS`,
    options: [
      {
        text: 'Origin (framework mặc định) gửi private, no-store nên CDN không được lưu; trang công khai cần public, s-maxage=600 hoặc tương tự',
        correct: true,
        why: 'CDN tôn trọng Cache-Control của origin. Nhiều framework mặc định gửi private/no-store cho mọi trang, nên CDN đứng đó mà không cache gì.',
      },
      {
        text: 'Request đi tới PoP khác nhau mỗi lần do anycast nên luôn MISS',
        why: 'Anycast đưa người dùng tới PoP gần nhất một cách ổn định. Kể cả đổi PoP thì lần thứ hai ở cùng PoP vẫn phải HIT nếu được lưu.',
      },
      {
        text: 'TTL trên CDN quá ngắn, cần đặt TTL cạnh CDN lên 1 ngày',
        why: 'Không có TTL nào cả: no-store cấm lưu. Vấn đề là header, không phải độ dài TTL.',
      },
      {
        text: 'Team purge cache sau mỗi deploy nên cache luôn rỗng',
        why: 'Purge chỉ xoá một lần; các request sau phải HIT trở lại. MISS liên tục kèm no-store chỉ ra header.',
      },
    ],
  },
  {
    id: 'scale.cdn-spa-index-html-header',
    phase: 'scale',
    lesson: 'cdn',
    kind: 'tradeoff',
    prompt:
      'SPA deploy nhiều lần mỗi ngày. JS/CSS có hash trong tên (app.3f9a1c.js). Chọn Cache-Control cho index.html (file trỏ tới các bundle) để người dùng luôn nhận bản mới mà vẫn tiết kiệm băng thông.',
    options: [
      {
        text: 'public, max-age=31536000, immutable',
        why: 'Hợp với file có hash, không hợp với index.html: sau deploy người dùng giữ HTML cũ trỏ tới bundle cũ suốt một năm, và không ai purge được cache trình duyệt.',
      },
      {
        text: 'no-store',
        why: 'Luôn mới nhưng phải tải lại toàn bộ file mỗi lần, mất khả năng trả 304 khi không đổi.',
      },
      {
        text: 'no-cache kèm ETag',
        correct: true,
        why: 'no-cache nghĩa là được lưu nhưng mỗi lần dùng phải hỏi lại. Không đổi thì nhận 304 rất nhỏ; vừa deploy thì nhận ngay HTML mới.',
      },
      {
        text: 'private, max-age=3600',
        why: 'Trình duyệt dùng HTML cũ tới một giờ sau deploy mà không hỏi lại, và private làm CDN không giảm tải được.',
      },
    ],
  },
  {
    id: 'scale.cdn-cache-strategy',
    phase: 'scale',
    lesson: 'cdn',
    kind: 'open',
    prompt:
      'CDN giảm độ trễ và tải origin thế nào? Bạn đặt Cache-Control cho asset có hash, trang công khai và trang giỏ hàng ra sao, và cập nhật nội dung khi đổi bằng cách nào?',
    answer:
      'DNS trỏ CNAME sang CDN, người dùng bắt tay TCP và TLS với edge gần nhất qua anycast hoặc GeoDNS, nên kể cả khi miss thì các vòng bắt tay cũng ngắn; hit thì trả ngay từ PoP, hàng nghìn lượt xem chỉ thành một request về origin mỗi PoP. Asset có hash trong tên dùng public, max-age=31536000, immutable vì nội dung đổi thì tên đổi. Trang công khai dùng max-age ngắn cho trình duyệt và s-maxage dài hơn cho CDN, kèm stale-while-revalidate và stale-if-error để giấu độ trễ và chịu được origin sập; purge theo tag/surrogate key khi nội dung đổi. Giỏ hàng, tài khoản thì private hoặc no-store, nếu không người A có thể thấy dữ liệu của người B. Cần giữ cache key gọn: bỏ utm, fbclid và cookie khỏi key, nếu không hit ratio sụp.',
    points: [
      'Edge gần người dùng: hit trả ngay, miss vẫn bắt tay ở gần',
      'Asset có hash: max-age dài + immutable',
      'Trang công khai: s-maxage, stale-while-revalidate, purge theo tag',
      'Dữ liệu theo người dùng: private/no-store',
      'Cache key gọn, không chứa query rác hay cookie',
    ],
  },

  /* ================= scale: Redis cache ================= */
  {
    id: 'scale.redis-volatile-no-ttl-oom',
    phase: 'scale',
    lesson: 'redis-cache',
    kind: 'debug',
    prompt:
      'Redis làm cache, maxmemory 2gb. Khi RAM đầy, mọi lệnh SET lỗi và app ném exception hàng loạt, trong khi evicted_keys vẫn bằng 0. Code ghi cache bằng SET key value (không EX).',
    code: `$ redis-cli INFO memory | grep -E "used_memory_human|maxmemory_policy"
used_memory_human:2.00G
maxmemory_policy:volatile-lru
$ redis-cli INFO stats | grep evicted_keys
evicted_keys:0
# app log: OOM command not allowed when used memory > 'maxmemory'`,
    options: [
      {
        text: 'maxmemory-samples quá thấp nên LRU xấp xỉ không tìm được key để đuổi',
        why: 'samples chỉ ảnh hưởng độ chính xác khi chọn ứng viên. Ở đây không có ứng viên nào hợp lệ.',
      },
      {
        text: 'Redis rò rỉ bộ nhớ, cần restart',
        why: 'Bộ nhớ dùng đúng bằng maxmemory, tức là đầy dữ liệu thật. Restart chỉ làm mất cache và DB bị dồn tải.',
      },
      {
        text: 'volatile-lru chỉ đuổi key có TTL; mọi key đều không có TTL nên kết quả giống noeviction. Đổi sang allkeys-lru/allkeys-lfu hoặc luôn đặt TTL',
        correct: true,
        why: 'volatile-* hợp khi Redis vừa làm cache (có TTL) vừa lưu dữ liệu bền. Cache thuần thì dùng allkeys-*, và vẫn nên đặt TTL cho mọi key cache.',
      },
      {
        text: 'Cần đặt maxmemory cao hơn RAM máy để Redis dùng swap',
        why: 'Redis nhanh vì nằm trong RAM; swap làm mỗi lệnh chậm hàng nghìn lần, chặn cả thread. Không đặt giới hạn đúng thì còn bị OOM killer giết.',
      },
    ],
  },
  {
    id: 'scale.redis-set-clears-ttl',
    phase: 'scale',
    lesson: 'redis-cache',
    kind: 'predict',
    prompt: 'Sau chuỗi lệnh dưới đây, TTL product:1 trả về gì?',
    code: `SET product:1 '{"price":100}' EX 60
# 15 giây sau, admin đổi giá:
SET product:1 '{"price":90}'
TTL product:1`,
    options: [
      {
        text: '45: TTL cũ vẫn được giữ',
        why: 'SET ghi đè cả value lẫn thời hạn. Muốn giữ TTL cũ phải thêm KEEPTTL.',
      },
      {
        text: '60: TTL được đặt lại từ đầu',
        why: 'Lệnh SET thứ hai không có EX nên không đặt TTL mới nào.',
      },
      {
        text: '-2: key bị xoá vì ghi đè',
        why: '-2 nghĩa là key không tồn tại. Key vẫn còn với giá trị mới.',
      },
      {
        text: '-1: key không còn TTL, thành bất tử',
        correct: true,
        why: 'SET không kèm EX xoá TTL cũ. Key cache sẽ không bao giờ hết hạn; với noeviction hoặc volatile-* nó còn không bao giờ bị đuổi. Dùng SET ... EX hoặc KEEPTTL.',
      },
    ],
  },
  {
    id: 'scale.redis-eviction-and-single-thread',
    phase: 'scale',
    lesson: 'redis-cache',
    kind: 'open',
    prompt:
      'Vì sao Redis nhanh, và cái giá của thiết kế đó là gì? Bạn chọn maxmemory-policy thế nào cho một instance chỉ làm cache, và cho một instance chứa cả session lẫn cache?',
    answer:
      'Redis giữ mọi dữ liệu trong RAM và chạy lệnh trên một thread, không có đĩa trên đường đọc, không khoá giữa các thread, nên thường đạt trên 100 nghìn lệnh mỗi giây với độ trễ dưới mili giây. Cái giá là RAM có hạn, và một lệnh chậm như KEYS *, DEL key khổng lồ hay Lua chạy lâu sẽ chặn tất cả; dùng SCAN, UNLINK và chia nhỏ dữ liệu. Phải đặt maxmemory, nếu không Redis ăn hết RAM và bị OOM killer giết. Instance chỉ làm cache dùng allkeys-lru, hoặc allkeys-lfu khi có key nóng ổn định và job quét một lượt. Instance chứa cả session (không TTL, không được mất) và cache (có TTL) dùng volatile-lru để chỉ đuổi key cache, nhưng phải nhớ đặt TTL cho key cache; noeviction (mặc định) chỉ hợp khi Redis là kho chính như queue hay rate limit.',
    points: [
      'RAM + một thread: nhanh nhưng lệnh chậm chặn tất cả',
      'Phải đặt maxmemory',
      'Cache thuần: allkeys-lru hoặc allkeys-lfu',
      'Vừa cache vừa dữ liệu bền: volatile-*, key cache phải có TTL',
      'noeviction chỉ cho Redis làm kho chính',
    ],
  },

  /* ================= scale: Chiến lược ghi ================= */
  {
    id: 'scale.write-back-view-counter',
    phase: 'scale',
    lesson: 'write-strategies',
    kind: 'tradeoff',
    prompt:
      'Bộ đếm lượt xem bài viết nhận 20.000 lượt ghi/giây vào vài bài nóng. Mỗi UPDATE vào DB làm hàng đó thành điểm nóng. Chấp nhận mất tối đa 1 phút lượt xem khi sự cố. Chọn chiến lược ghi nào?',
    options: [
      {
        text: 'Write-through: UPDATE DB rồi SET cache, trả lời khi cả hai xong',
        why: 'Mỗi lượt xem vẫn là một UPDATE vào DB, đúng thứ đang quá tải. Write-through cho độ bền, không giảm tải ghi.',
      },
      {
        text: 'Write-back: INCR trong Redis, mỗi 60 s gộp lại một UPDATE cho mỗi bài',
        correct: true,
        why: 'Gộp hàng nghìn lần ghi thành một, độ trễ ghi chỉ bằng Redis. Đổi lại Redis sập giữa hai lần flush thì mất tối đa 60 s lượt xem, đúng mức yêu cầu chấp nhận.',
      },
      {
        text: 'Write-around: UPDATE DB và xoá key cache',
        why: 'Vẫn một lần ghi DB mỗi lượt xem, lại thêm cache miss liên tục cho bài nóng.',
      },
      {
        text: 'Giữ UPDATE trực tiếp nhưng tăng kích thước connection pool',
        why: 'Nhiều kết nối hơn chỉ làm nhiều transaction tranh khoá cùng một hàng hơn; nút nghẽn là hàng nóng, không phải số kết nối.',
      },
    ],
  },
  {
    id: 'scale.write-through-no-ttl-stale',
    phase: 'scale',
    lesson: 'write-strategies',
    kind: 'debug',
    prompt:
      'Dùng write-through cho giá sản phẩm: COMMIT DB rồi SET cache (không TTL). Một hôm Redis chập chờn vài giây. Ba ngày sau khách vẫn thấy giá cũ cho vài sản phẩm, dù DB đúng giá mới. Vì sao, và lưới an toàn cần thêm là gì?',
    code: `BEGIN; UPDATE products SET price = 90 WHERE id = 7; COMMIT;  -- OK
SET product:7 '{"price":90}'                                  -- timeout`,
    options: [
      {
        text: 'Lẽ ra phải SET cache trước rồi mới ghi DB',
        why: 'Ngược lại còn tệ hơn: DB lỗi thì cache chứa giá không tồn tại trong DB.',
      },
      {
        text: 'Replica của DB bị trễ nên cache đọc được giá cũ',
        why: 'Cache không đọc từ DB trong luồng này; nó giữ đúng giá trị cũ vì lần SET mới bị lỗi.',
      },
      {
        text: 'Redis mất dữ liệu khi chập chờn nên trả về giá trị cũ từ snapshot',
        why: 'Nếu mất dữ liệu thì key biến mất và lần đọc sau miss rồi nạp giá đúng từ DB. Giá cũ còn đó chính vì key vẫn còn.',
      },
      {
        text: 'SET sau COMMIT bị lỗi nên cache giữ giá cũ mãi vì không có TTL; luôn đặt TTL (và nên xoá key/thử lại khi lỗi)',
        correct: true,
        why: 'Write-through không có TTL biến một lần ghi cache thất bại thành dữ liệu sai vĩnh viễn. TTL giới hạn thời gian sai; cập nhật cache qua CDC còn loại bỏ được race giữa các instance.',
      },
    ],
  },
  {
    id: 'scale.write-strategies-compare',
    phase: 'scale',
    lesson: 'write-strategies',
    kind: 'open',
    prompt:
      'So sánh write-through, write-back và write-around. Khi cache sập thì mỗi chiến lược mất gì, và bạn chọn cho từng loại dữ liệu ra sao?',
    answer:
      'Write-through ghi cả DB và cache đồng bộ rồi mới trả lời: DB luôn có bản mới nhất, đọc ngay sau ghi là hit, nhưng độ trễ ghi bằng DB cộng cache. Write-back chỉ ghi cache rồi trả lời, flush xuống DB sau: ghi nhanh nhất và gộp được nhiều lần ghi, nhưng trong lúc chờ flush DB và những ai đọc thẳng DB (báo cáo, replica, CDC) đều thấy dữ liệu cũ. Write-around chỉ ghi DB và xoá key cache, gần như chính là cache-aside phía ghi; đọc ngay sau ghi sẽ miss. Cache sập thì through và around không mất dữ liệu, chỉ mất độ nóng nên DB chịu tải đọc tăng; write-back mất mọi lần ghi chưa flush, và AOF everysec vẫn có thể mất tới khoảng 1 giây. Vì vậy tôi chọn theo loại dữ liệu: write-back cho bộ đếm, metric; cache-aside/write-around cho đơn hàng, hồ sơ; không bao giờ để tiền hay tồn kho chỉ nằm trong RAM.',
    points: [
      'Through: ghi cả hai, bền, chậm hơn',
      'Back: ghi cache trước, flush sau, nhanh nhưng có thể mất',
      'Around: chỉ ghi DB, xoá cache, đọc sau ghi bị miss',
      'Cache sập: through/around chỉ mất độ nóng, back mất phần chưa flush',
      'Chọn theo loại dữ liệu; tiền/đơn hàng không dùng write-back',
    ],
  },

  /* ================= async: Backpressure ================= */
  {
    id: 'async.backpressure-ignored-write-false',
    phase: 'async',
    lesson: 'backpressure',
    kind: 'debug',
    prompt:
      'Endpoint xuất CSV chạy tốt khi test trên localhost. Trên production, khi khách tải qua mạng 3G, RSS của tiến trình Node tăng lên 3 GB rồi bị OOM kill. Code:',
    code: `app.get('/export', async (req, res) => {
  for await (const row of db.queryStream(sql)) {
    res.write(toCsvLine(row));
  }
  res.end();
});`,
    options: [
      {
        text: 'Driver DB rò rỉ bộ nhớ khi stream nhiều hàng',
        why: 'Bộ nhớ chỉ tăng khi client chậm, không tăng khi client nhanh. Đó là dấu hiệu dữ liệu dồn lại chờ gửi, không phải rò rỉ.',
      },
      {
        text: 'Bỏ qua giá trị false của res.write(): vòng lặp vẫn đọc DB với tốc độ tối đa, dữ liệu dồn trong buffer của stream. Dùng pipeline() hoặc await once(res, "drain")',
        correct: true,
        why: 'write() trả false là lời đề nghị dừng; chunk vẫn được giữ trong RAM. Không ai dừng nguồn thì chuỗi backpressure gãy ngay tại code của bạn. pipeline() tự pause/resume và tự huỷ khi client bỏ đi.',
      },
      {
        text: 'highWaterMark quá nhỏ; tăng lên vài trăm MB cho chắc',
        why: 'highWaterMark chỉ là ngưỡng báo hiệu, không phải giới hạn cứng. Tăng nó chỉ trì hoãn vấn đề và thêm độ trễ.',
      },
      {
        text: 'TCP flow control không hoạt động với client di động',
        why: 'TCP vẫn làm đúng việc: recv buffer của client đầy, window về 0, send buffer kernel đầy. Chỉ có app không nghe tín hiệu.',
      },
    ],
  },
  {
    id: 'async.backpressure-little-law',
    phase: 'async',
    lesson: 'backpressure',
    kind: 'predict',
    prompt:
      'Worker xử lý được 800 job/giây. Job đến đều 1.000 job/giây trong 1 giờ. Giữa hai bên là hàng đợi trong RAM không giới hạn. Điều gì xảy ra?',
    options: [
      {
        text: 'Hàng đợi tăng thêm khoảng 200 job mỗi giây suốt cả giờ (~720.000 job), độ trễ mỗi job tăng dần tới hàng phút, cuối cùng có thể hết RAM',
        correct: true,
        why: 'Theo định luật Little, khi tốc độ đến lớn hơn tốc độ xử lý lâu dài thì không buffer nào đủ. Chỉ có chặn producer, bỏ bớt (429/503), hoặc thêm consumer.',
      },
      {
        text: 'Hàng đợi tăng một lúc rồi ổn định khi đủ lớn để hấp thụ chênh lệch',
        why: 'Buffer chỉ hấp thụ được đột biến ngắn. Chênh lệch 200 job/giây kéo dài thì hàng đợi tăng tuyến tính mãi.',
      },
      {
        text: 'TCP tự làm producer chậm lại nên hàng đợi không tăng',
        why: 'Hàng đợi nằm trong RAM của app, sau khi dữ liệu đã đọc khỏi socket. TCP không biết gì về nó; app phải tự đặt giới hạn.',
      },
      {
        text: 'Worker tự tăng tốc lên 1.000 job/giây khi hàng đợi dài',
        why: 'Hàng đợi dài không làm consumer nhanh hơn; thường còn chậm hơn do GC và bộ nhớ.',
      },
    ],
  },
  {
    id: 'async.backpressure-options',
    phase: 'async',
    lesson: 'backpressure',
    kind: 'open',
    prompt:
      'Producer nhanh hơn consumer thì có những lựa chọn nào? Mô tả cách tín hiệu backpressure đi ngược từ một client đọc chậm về tới code server.',
    answer:
      'Phần chênh lệch phải nằm ở đâu đó, nên chỉ có buffer có giới hạn, drop (bỏ mới hoặc bỏ cũ), chặn producer (backpressure), hoặc thêm consumer; chọn theo việc dữ liệu có được phép mất không. Với TCP, khi app client đọc chậm, recv buffer của nó đầy và client gửi ACK với window = 0. Bên server không được gửi thêm nên send buffer kernel đầy, lúc đó write() ngủ (blocking) hoặc trả EAGAIN. Trong Node, buffer của stream vượt highWaterMark thì write() trả false và sau đó phát drain; code phải dừng nguồn (ngừng đọc DB, file) bằng await drain hoặc dùng pipeline(). Chỉ cần một tầng bỏ qua tín hiệu là dữ liệu dồn lại ở đó; giữa các service cũng vậy: giới hạn concurrency, hàng đợi ngắn, trả 429/503 kèm Retry-After, hoặc dùng Kafka cho consumer tự kéo theo tốc độ của mình.',
    points: [
      'Bốn lựa chọn: buffer có giới hạn, drop, chặn producer, thêm consumer',
      'Recv buffer đầy → window = 0',
      'Send buffer đầy → write() chặn hoặc EAGAIN',
      'Node: write() trả false, chờ drain hoặc dùng pipeline()',
      'Một tầng bỏ qua tín hiệu là dữ liệu dồn lại tại đó',
    ],
  },

  /* ================= async: CQRS & Event sourcing ================= */
  {
    id: 'async.cqrs-check-on-read-model',
    phase: 'async',
    lesson: 'cqrs-event-sourcing',
    kind: 'debug',
    prompt:
      'Hệ thống CQRS + event sourcing bán vé. Trong đợt mở bán, 120 vé được bán ra cho sự kiện chỉ có 100 chỗ. Lag projection lúc cao điểm khoảng 2 giây. Handler lệnh:',
    code: `handle(ReserveSeat cmd):
  avail = query("SELECT available FROM event_seats_view WHERE id = ?")
  if avail <= 0: reject("hết vé")
  append(stream = "event-" + cmd.eventId, SeatReserved{...})`,
    options: [
      {
        text: 'Projection chậm; cần tăng tốc projector để lag về dưới 100 ms',
        why: 'Lag nhỏ hơn chỉ thu hẹp cửa sổ lỗi, không đóng được nó. Read model luôn eventually consistent.',
      },
      {
        text: 'Luật kiểm tra trên read model đã cũ. Phải nạp aggregate từ stream (hoặc snapshot) và append với expectedVersion để lệnh đồng thời bị conflict',
        correct: true,
        why: 'Luật nghiệp vụ thuộc về aggregate phía ghi. UNIQUE(stream_id, version) cho optimistic concurrency: hai lệnh cùng đọc version N thì chỉ một bên ghi được N+1, bên kia nạp lại và quyết định lại.',
      },
      {
        text: 'Thiếu index trên event_seats_view nên query trả kết quả sai',
        why: 'Index ảnh hưởng tốc độ chứ không làm kết quả sai. Kết quả cũ là do projection chưa kịp cập nhật.',
      },
      {
        text: 'Projector không idempotent nên đếm vé hai lần',
        why: 'Đếm trùng làm available giảm nhanh hơn, tức là bán ít đi chứ không bán quá.',
      },
    ],
  },
  {
    id: 'async.es-concurrent-append',
    phase: 'async',
    lesson: 'cqrs-event-sourcing',
    kind: 'predict',
    prompt:
      'Hai lệnh đồng thời trên đơn order-1001: cả hai replay stream và thấy version 4, cả hai quyết định sinh một sự kiện mới. Event store là bảng Postgres có UNIQUE (stream_id, version). Điều gì xảy ra?',
    code: `-- Lệnh A và lệnh B cùng chạy:
INSERT INTO events (stream_id, version, type, data)
VALUES ('order-1001', 5, ..., ...);`,
    options: [
      {
        text: 'Cả hai thành công; sự kiện sau ghi đè sự kiện trước (last write wins)',
        why: 'Event store chỉ append, không ghi đè. Và UNIQUE không cho hai hàng cùng (stream_id, version).',
      },
      {
        text: 'Cả hai thành công với version 5 và 6 nhờ bigserial',
        why: 'bigserial cấp position toàn cục, không phải version trong stream. Version do handler tính từ expectedVersion.',
      },
      {
        text: 'Một lệnh ghi được version 5; lệnh kia vi phạm UNIQUE, nhận conflict, phải nạp lại aggregate (giờ ở version 5) và quyết định lại',
        correct: true,
        why: 'Đây là optimistic concurrency miễn phí của ràng buộc UNIQUE. Bên thua có thể thấy lệnh của mình không còn hợp lệ (ví dụ đơn đã bị huỷ) và từ chối.',
      },
      {
        text: 'Hai transaction deadlock và Postgres huỷ cả hai',
        why: 'Hai INSERT cùng khóa unique: bên sau chờ bên trước commit rồi báo lỗi duplicate key, không phải deadlock.',
      },
    ],
  },
  {
    id: 'async.es-projector-design',
    phase: 'async',
    lesson: 'cqrs-event-sourcing',
    kind: 'open',
    prompt:
      'Bạn thiết kế projector dựng read model từ event store thế nào để không cộng tiền hai lần khi restart, dựng lại được từ đầu, và người dùng vừa ghi xong vẫn thấy kết quả?',
    answer:
      'Projector đọc sự kiện theo thứ tự toàn cục, cập nhật read model và lưu checkpoint trong cùng một transaction, nên restart giữa chừng không áp một sự kiện hai lần; nếu read model ở nơi khác thì phải idempotent theo vị trí hoặc event id. Mỗi read model có một projector riêng và dựng lại được bằng cách xoá bảng, đặt checkpoint về 0 rồi replay. Cần cẩn thận khi đọc "position > checkpoint" với bigserial, vì số được cấp lúc INSERT chứ không phải lúc COMMIT; transaction commit muộn có thể bị bỏ sót, nên dùng high water mark hoặc event store tự sắp thứ tự. Read model là eventually consistent, nên đo lag bằng head_position trừ checkpoint và đặt SLO. Với đọc sau ghi, lệnh trả về version và query chờ tới version đó, hoặc dùng optimistic UI, hoặc đọc từ phía ghi cho màn hình xác nhận. Side effect như gửi email không đặt trong apply, vì replay sẽ gửi lại.',
    points: [
      'Checkpoint lưu cùng transaction với read model, hoặc projector idempotent',
      'Dựng lại read model bằng replay từ đầu',
      'Cẩn thận bigserial cấp số lúc INSERT: dùng high water mark',
      'Đo lag projection và đặt SLO',
      'Đọc sau ghi: chờ version, optimistic UI hoặc đọc phía ghi',
    ],
  },
];
