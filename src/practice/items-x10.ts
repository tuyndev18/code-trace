import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x10). */
export const ITEMS_X10: PracticeItem[] = [
  /* ---------- olap-columnar ---------- */
  {
    id: 'analytics.olap-replica-cancel',
    phase: 'analytics',
    lesson: 'olap-columnar',
    kind: 'debug',
    prompt:
      'Để khỏi đè DB chính, team chuyển báo cáo doanh thu tháng (quét ~200 GB bảng orders) sang read replica PostgreSQL. Từ đó báo cáo thỉnh thoảng thất bại với lỗi dưới. Cách xử lý nào đúng hướng nhất?',
    code: `ERROR:  canceling statement due to conflict with recovery
DETAIL: User query might have needed to see row versions that must be removed.
-- replica: max_standby_streaming_delay = 30s, hot_standby_feedback = off`,
    options: [
      {
        text: 'Bật hot_standby_feedback = on là xong, không có tác dụng phụ',
        why: 'Truy vấn không bị huỷ nữa, nhưng primary phải giữ các phiên bản dòng chết mà replica còn cần: VACUUM bị chặn, bảng nóng trên primary phình ra. Vấn đề chỉ bị chuyển chỗ.',
      },
      {
        text: 'Tăng max_standby_streaming_delay lên -1 (chờ vô hạn)',
        why: 'Replica sẽ dừng áp WAL trong lúc báo cáo chạy: độ trễ replication tăng tới vài phút, các truy vấn OLTP đọc từ replica thấy dữ liệu cũ. Và báo cáo vẫn đọc 200 GB theo hàng.',
      },
      {
        text: 'Đưa dữ liệu sang kho phân tích lưu theo cột (CDC hoặc job theo lô → ClickHouse/BigQuery/Parquet) và chạy báo cáo ở đó',
        correct: true,
        why: 'Replica là bản sao vật lý của cùng heap: vẫn lưu theo hàng, vẫn đọc 200 GB, và luôn xung đột với việc áp WAL. Kho cột tách hẳn khỏi đường giao dịch, chỉ đọc 2 cột cần, bỏ khối theo zone map, nén mạnh: vài GB thay vì 200 GB.',
      },
      {
        text: 'Thêm index trên created_at ở primary để báo cáo dùng index',
        why: 'Báo cáo chạm 25% bảng: planner vẫn chọn quét tuần tự (và nên vậy). Index không giải quyết xung đột recovery trên replica.',
      },
    ],
  },
  {
    id: 'analytics.columnar-why-fast',
    phase: 'analytics',
    lesson: 'olap-columnar',
    kind: 'multi',
    prompt:
      'Câu SELECT toStartOfMonth(created_at), sum(amount) FROM orders WHERE created_at >= \'2026-01-01\' GROUP BY 1 chạy 0,5 s trên ClickHouse nhưng gần 3 phút trên PostgreSQL với cùng 1 tỉ dòng. Chọn TẤT CẢ lý do góp phần.',
    options: [
      { text: 'Chỉ đọc 2 file cột created_at và amount, 18 cột còn lại không chạm tới', correct: true, why: 'Lưu theo hàng phải đọc cả trang 8 KB chứa đủ 20 cột; lưu theo cột chỉ mở đúng file cần.' },
      { text: 'Min/max của từng part/granule cho phép bỏ qua các khối của 2022–2025 mà không đọc', correct: true, why: 'Zone map / partition pruning + sparse primary index trên ORDER BY (created_at, …) loại 75% dữ liệu trước khi đọc.' },
      { text: 'Cột created_at đã sắp nên Delta + ZSTD nén hàng chục lần; amount nén ~2–3 lần', correct: true, why: 'Giá trị cùng kiểu, đã sắp nằm cạnh nhau nén tốt hơn nhiều so với trang heap trộn mọi kiểu.' },
      { text: 'Xử lý theo block hàng chục nghìn giá trị bằng vòng lặp chặt/SIMD thay vì từng dòng', correct: true, why: 'Bỏ chi phí gọi hàm và kiểm tra visibility cho mỗi dòng như executor Volcano của PostgreSQL.' },
      { text: 'ClickHouse giữ toàn bộ bảng trong RAM nên không đọc đĩa', why: 'Sai: MergeTree lưu trên đĩa; con số 0,5 s là với đĩa lạnh. Nhanh là vì đọc ít byte, không phải vì mọi thứ nằm trong RAM.' },
      { text: 'ClickHouse bỏ qua MVCC nên kết quả có thể sai lệch', why: 'Part bất biến nên không cần kiểm tra visibility từng dòng, nhưng kết quả vẫn đúng với tập part tại thời điểm truy vấn.' },
    ],
  },
  {
    id: 'analytics.columnar-bytes-estimate',
    phase: 'analytics',
    lesson: 'olap-columnar',
    kind: 'estimate',
    prompt:
      'Bảng events trên ClickHouse: 3 tỉ dòng, 30 cột, dữ liệu đều trong 12 tháng, PARTITION BY toYYYYMM(ts), ORDER BY (ts). Truy vấn: SELECT sum(revenue) FROM events WHERE ts >= (3 tháng gần nhất). Cột revenue là Float64 (8 B), nén được 2 lần; cột ts là DateTime (4 B), nén 40 lần. Ước lượng số byte phải đọc từ đĩa (MB).',
    answer: 3075,
    unit: 'MB',
    tolerance: 2,
    solution:
      'Partition pruning: 3/12 tháng → còn 3 tỉ × 1/4 = 750 triệu dòng. Chỉ đọc 2 cột: revenue 750M × 8 B = 6.000 MB, nén ÷2 → 3.000 MB; ts 750M × 4 B = 3.000 MB, nén ÷40 → 75 MB. Tổng ≈ 3.075 MB ≈ 3 GB. So với lưu theo hàng: 3 tỉ dòng × ~30 cột, cỡ hàng trăm GB. Nhận xét: cột revenue chiếm gần hết byte đọc; cột thời gian đã sắp gần như miễn phí.',
  },
  {
    id: 'analytics.clickhouse-ingest-review',
    phase: 'analytics',
    lesson: 'olap-columnar',
    kind: 'review',
    prompt:
      'Thiết kế bảng ClickHouse và job đồng bộ từ PostgreSQL mỗi 5 phút. Báo cáo chủ yếu lọc theo khoảng ngày. Đánh dấu các dòng có lỗi thiết kế.',
    lines: [
      'CREATE TABLE orders (',
      '  id UUID, status LowCardinality(String), amount Decimal(18,2),',
      '  created_at DateTime CODEC(Delta, ZSTD(1)), updated_at DateTime',
      ') ENGINE = ReplacingMergeTree(updated_at)',
      'PARTITION BY toYYYYMM(created_at)',
      'ORDER BY (id, created_at);',
      '',
      '-- job, mỗi 5 phút:',
      'since := loadWatermark()',
      'rows := pg.Query("SELECT ... WHERE updated_at > $1", since)',
      'saveWatermark(now())',
      'for row in rows: ch.Exec("INSERT INTO orders VALUES (...)", row)',
    ],
    bugs: [
      { line: 6, why: 'ORDER BY bắt đầu bằng UUID ngẫu nhiên: mỗi granule có min/max created_at phủ gần hết dải, sparse index vô dụng cho lọc theo ngày. Nên ORDER BY (created_at, id).' },
      { line: 10, why: 'Không chồng lấn: now() của PostgreSQL là lúc transaction bắt đầu, giao dịch commit muộn có updated_at < watermark sẽ bị bỏ sót. Lùi mốc vài phút (ReplacingMergeTree gộp bản trùng).' },
      { line: 11, why: 'Lưu watermark TRƯỚC khi ghi xong: job chết giữa chừng là mất vĩnh viễn các dòng chưa chèn. Lưu sau khi mọi lô đã vào ClickHouse.' },
      { line: 12, why: 'INSERT từng dòng: mỗi INSERT tạo một part, nhanh chóng gặp Too many parts. Gom lô hàng chục nghìn dòng (hoặc async_insert).' },
    ],
    explain:
      'Khoá sắp xếp quyết định zone map có bỏ được khối hay không; cột lọc theo khoảng nên đứng đầu. Job đồng bộ cần: đọc với cửa sổ chồng lấn, chèn theo lô, lưu watermark sau cùng; trùng lặp được ReplacingMergeTree(updated_at) gộp khi merge (đọc bằng FINAL nếu cần chính xác ngay).',
  },
  {
    id: 'analytics.sync-job-order',
    phase: 'analytics',
    lesson: 'olap-columnar',
    kind: 'order',
    prompt: 'Xếp các bước của một lần chạy job đồng bộ PostgreSQL → ClickHouse theo thứ tự đúng để không mất dữ liệu.',
    steps: [
      'Đọc watermark của lần chạy trước',
      'Lùi mốc vài phút để chồng lấn với lần trước',
      'Stream các dòng có updated_at trong cửa sổ bằng cursor',
      'Gom 50.000 dòng thành một lô và INSERT vào ClickHouse',
      'Sau khi mọi lô đã được ClickHouse xác nhận, lưu watermark mới',
    ],
    explain:
      'Watermark luôn lưu cuối cùng để job chết giữa chừng chỉ gây trùng (được ReplacingMergeTree gộp), không gây mất. Chồng lấn bắt các transaction commit muộn. Stream + lô tránh nạp hết vào RAM và tránh Too many parts.',
  },
  {
    id: 'analytics.columnar-point-lookup',
    phase: 'analytics',
    lesson: 'olap-columnar',
    kind: 'tradeoff',
    prompt:
      'Đã có ClickHouse chạy dashboard rất nhanh. Một bạn đề xuất chuyển luôn API "chi tiết đơn hàng" (SELECT * theo id, ~3.000 req/s, p99 < 10 ms) sang ClickHouse để bỏ PostgreSQL. Bạn chọn gì?',
    options: [
      {
        text: 'Đồng ý: ClickHouse nhanh hơn PostgreSQL ở mọi truy vấn',
        why: 'Ngộ nhận phổ biến. SELECT * một dòng phải đọc 1 granule (8.192 dòng) từ ~20 file cột rồi ghép lại: ~10–20 ms mỗi truy vấn, cộng chi phí cố định; không hợp hàng nghìn truy vấn nhỏ mỗi giây.',
      },
      {
        text: 'Giữ API đọc từ PostgreSQL (B-tree, vài trang, ~0,1 ms); ClickHouse chỉ phục vụ phân tích',
        correct: true,
        why: 'Lưu theo hàng thắng truy vấn "một dòng, nhiều cột" và ghi lẻ; lưu theo cột thắng "nhiều dòng, ít cột". Mỗi hệ thống làm đúng việc của nó.',
      },
      {
        text: 'Chuyển sang ClickHouse nhưng đặt id đầu ORDER BY là đủ',
        why: 'Tìm được granule nhanh hơn, nhưng vẫn đọc/giải nén 20 file và vẫn là hệ tối ưu cho ít truy vấn lớn. Còn báo cáo theo ngày lại mất zone map trên created_at.',
      },
    ],
  },
  {
    id: 'analytics.oltp-olap-open',
    phase: 'analytics',
    lesson: 'olap-columnar',
    kind: 'open',
    prompt: 'Vì sao không nên chạy báo cáo tổng hợp nặng trên database giao dịch, và vì sao column store chạy chúng nhanh hơn nhiều?',
    answer:
      'Báo cáo quét hàng trăm triệu dòng; trên PostgreSQL lưu theo hàng nó phải đọc cả trang 8 KB chứa đủ mọi cột, kiểm tra visibility và deform từng dòng, nên đọc ~200 GB dù chỉ cần 2 cột. Trong lúc đó nó chiếm CPU, băng thông đĩa, đẩy page cache, giữ snapshot làm VACUUM không dọn được, khiến p99 giao dịch tăng. Read replica vẫn lưu theo hàng và còn bị huỷ truy vấn do xung đột recovery. Column store mỗi cột một file: chỉ đọc cột cần, dùng min/max theo khối để bỏ phần không thoả WHERE, nén mạnh vì giá trị cùng kiểu nằm liền (delta, dictionary, run-length), và xử lý vector hoá theo lô. Đổi lại nó kém ở tra một dòng và cập nhật lẻ, nên kiến trúc chuẩn là OLTP → CDC/ETL → kho phân tích.',
    points: [
      'Lưu theo hàng đọc cả cột không cần, CPU deform/visibility từng dòng',
      'Báo cáo nặng làm hại OLTP: IO, CPU, page cache, snapshot chặn VACUUM',
      'Column store: đọc cột cần + zone map + nén + vector hoá',
      'Column store kém ở point lookup và update/insert lẻ',
      'Tách OLTP → CDC/ETL → kho phân tích; replica không giải quyết hết',
    ],
  },

  /* ---------- batch-mapreduce ---------- */
  {
    id: 'analytics.mr-straggler-speculation',
    phase: 'analytics',
    lesson: 'batch-mapreduce',
    kind: 'debug',
    prompt:
      'Job Spark đếm lượt xem theo product_id chạy 40 phút. Spark UI stage 1 (200 task) cho số liệu dưới. Một đồng nghiệp đề xuất bật spark.speculation=true. Đánh giá nào đúng?',
    code: `Stage 1 · Summary Metrics for 200 tasks
               Min     Median   Max
Duration       45 s    1.2 min  38 min
Shuffle Read   210 MB  480 MB   41 GB
-- task 117: key product_id = p-777 (flash sale)`,
    options: [
      {
        text: 'Speculation sẽ chạy bản sao task 117 trên máy khác và rút ngắn job',
        why: 'Bản sao nhận đúng 41 GB như cũ: vẫn chậm y hệt. Speculation chỉ giúp khi máy chậm (đĩa hỏng, GC), không giúp khi dữ liệu lệch.',
      },
      {
        text: 'Tăng spark.sql.shuffle.partitions lên 2000 để chia nhỏ hơn',
        why: 'Mọi bản ghi cùng khoá p-777 vẫn về một partition; thêm partition không tách được một khoá.',
      },
      {
        text: 'Đây là data skew của một khoá: dùng gộp cục bộ (groupBy().count() đã có partial aggregation, kiểm tra xem có bị tắt/dùng collect_list không), hoặc salting khoá nóng rồi gộp hai bước',
        correct: true,
        why: 'Shuffle Read max gấp ~85 lần median chỉ ra một khoá nóng. Với phép cộng, gộp phía map làm khoá nóng chỉ còn một bản ghi mỗi task; với phép không gộp trước được thì muối khoá (hậu tố deterministic) rồi gộp lần hai.',
      },
      {
        text: 'Thêm executor để có nhiều RAM hơn',
        why: 'Thêm máy chỉ thêm máy rảnh chờ task 117; một khoá không chia được cho hai task.',
      },
    ],
  },
  {
    id: 'analytics.mr-combiner-skew-predict',
    phase: 'analytics',
    lesson: 'batch-mapreduce',
    kind: 'predict',
    prompt:
      'Job đếm lượt xem trên 10 tỉ dòng, 16.384 map task, một sản phẩm chiếm 40% lượt xem. Bật combiner (cộng dồn trong mỗi map task). Reducer nhận khoá nóng sẽ nhận khoảng bao nhiêu bản ghi của khoá đó?',
    options: [
      { text: 'Khoảng 4 tỉ bản ghi, combiner không đổi được skew', why: 'Combiner gộp mọi (p-777, 1) trong một map task thành một bản ghi trước khi ghi ra đĩa.' },
      { text: 'Khoảng 16 nghìn bản ghi: mỗi map task gửi đúng một (p-777, tổng cục bộ)', correct: true, why: 'Với phép cộng, combiner biến 4 tỉ bản ghi thành ≤ 16.384 bản ghi. Skew trong shuffle gần như biến mất; nó chỉ còn đau với phép không gộp trước được (join, COUNT DISTINCT, sort).' },
      { text: 'Đúng 1 bản ghi vì combiner chạy toàn cục', why: 'Combiner chạy cục bộ trong từng map task, không thấy dữ liệu của task khác; gộp toàn cục là việc của reducer.' },
    ],
  },
  {
    id: 'analytics.mr-skew-fixes-multi',
    phase: 'analytics',
    lesson: 'batch-mapreduce',
    kind: 'multi',
    prompt:
      'Job join bảng clicks (5 TB) với bảng ads (40 MB) theo ad_id, rồi đếm số user KHÁC NHAU mỗi ad. Một ad chiếm 35% click và task của nó chạy gấp 30 lần các task khác. Chọn TẤT CẢ biện pháp hợp lý.',
    options: [
      { text: 'Broadcast bảng ads (40 MB) để khỏi shuffle bảng clicks khi join', correct: true, why: 'Bảng nhỏ gửi tới mọi executor, bảng lớn đứng yên; join không còn partition lệch.' },
      { text: 'Đếm distinct hai bước: groupBy(ad_id, user_id) trước (dedupe, có partial aggregation), rồi groupBy(ad_id).count()', correct: true, why: 'Bước 1 phân vùng theo (ad_id, user_id) nên khoá nóng được rải ra; bước 2 chỉ còn một bản ghi mỗi cặp.' },
      { text: 'Salting ad_id nóng bằng pmod(xxhash64(user_id), 10) rồi gộp lần hai', correct: true, why: 'Muối theo user_id vẫn giữ đúng distinct (cùng user luôn cùng hậu tố), và deterministic khi task chạy lại.' },
      { text: 'Salting bằng floor(rand() * 10)', why: 'Không deterministic: task chạy lại (fetch failure, máy chết) phát khoá khác lần đầu, có thể đếm trùng hoặc mất. Với distinct, cùng user còn có thể rơi vào nhiều hậu tố → đếm sai.' },
      { text: 'Bật spark.speculation để chạy bản sao task chậm', why: 'Bản sao nhận cùng lượng dữ liệu lệch; không giúp.' },
    ],
  },
  {
    id: 'analytics.mr-shuffle-estimate',
    phase: 'analytics',
    lesson: 'batch-mapreduce',
    kind: 'estimate',
    prompt:
      'Job không có combiner: 6 tỉ bản ghi đầu ra map, mỗi bản ghi 25 B sau tuần tự hoá. Cụm 5 worker, reducer chia đều trên 5 máy, phần dữ liệu reducer đọc từ chính máy mình không qua mạng. Ước lượng tổng số GB đi qua mạng trong shuffle.',
    answer: 120,
    unit: 'GB',
    tolerance: 1.5,
    solution:
      'Đầu ra map = 6 × 10^9 × 25 B = 150 GB. Mỗi reducer kéo phần của mình từ mọi máy; trung bình 1/5 nằm trên chính máy đó, 4/5 phải qua mạng → 150 × 4/5 = 120 GB. Bật combiner (nếu ít khoá khác nhau mỗi task) có thể giảm con số này hàng chục lần.',
  },
  {
    id: 'analytics.mr-job-review',
    phase: 'analytics',
    lesson: 'batch-mapreduce',
    kind: 'review',
    prompt:
      'Job PySpark đếm lượt xem theo sản phẩm, có xử lý khoá nóng. Job chạy lại sau sự cố đôi khi ra số khác lần đầu, và khoá nóng vẫn dồn một task. Đánh dấu các dòng lỗi.',
    lines: [
      'logs = spark.read.json("s3a://logs/access/dt=2026-11-29/")',
      'views = logs.where(F.col("path") == "/product")',
      'salt = F.when(F.col("product_id").isin(HOT), F.floor(F.rand() * 10)).otherwise(0)',
      'rdd = views.withColumn("salt", salt).select("product_id", "salt").rdd',
      'pairs = rdd.map(lambda r: (f"{r.product_id}#{r.salt}", 1))',
      'def unsalt_sum(a, b): return a + b',
      'counts = pairs.reduceByKey(unsalt_sum)',
      'final = counts.map(lambda kv: (kv[0].split("#")[0], kv[1])).groupByKey().mapValues(list)',
      'final.saveAsTextFile("s3a://warehouse/product_views/dt=2026-11-29/")',
    ],
    bugs: [
      { line: 3, why: 'Muối bằng rand(): khi stage được tính lại một phần, bản ghi có thể nhận hậu tố khác lần đầu và đi về partition khác → đếm trùng hoặc mất. Dùng pmod(xxhash64(request_id), 10).' },
      { line: 8, why: 'Bước gộp thứ hai dùng groupByKey().mapValues(list) thay vì cộng: không ra tổng, lại kéo toàn bộ giá trị của khoá về một task (không có gộp phía map). Dùng reduceByKey(add) sau khi bỏ hậu tố.' },
    ],
    explain:
      'Salting chỉ đúng khi muối deterministic, và bước 2 phải là phép gộp có partial aggregation (reduceByKey/agg sum). Nếu dùng DataFrame: groupBy("product_id","salt").count() rồi groupBy("product_id").agg(sum) — Spark tự gộp phía map ở cả hai bước.',
  },
  {
    id: 'analytics.mr-phases-order',
    phase: 'analytics',
    lesson: 'batch-mapreduce',
    kind: 'order',
    prompt: 'Xếp các pha của một job MapReduce đếm lượt xem theo đúng thứ tự dữ liệu đi qua.',
    steps: [
      'Chia input thành block 128 MB, mỗi block một map task',
      'Map đọc từng dòng, phát (product_id, 1)',
      'Combiner cộng dồn các cặp cùng khoá trong map task',
      'Partition theo hash(key) % R, sort và spill ra đĩa cục bộ',
      'Reducer kéo đoạn của mình từ mọi map task qua mạng (shuffle)',
      'Merge-sort, gọi reduce cộng tổng cho từng khoá',
      'Ghi vào thư mục tạm rồi commit nguyên tử, tạo _SUCCESS',
    ],
    explain:
      'Combiner chạy trên đầu ra map trước khi ghi đĩa (và có thể khi merge spill). Shuffle chỉ bắt đầu sau khi map ghi xong đầu ra; reduce chỉ chạy khi đã nhận đủ đoạn từ mọi map task. Commit nguyên tử để job sau không đọc kết quả dở.',
  },
  {
    id: 'analytics.mr-fault-open',
    phase: 'analytics',
    lesson: 'batch-mapreduce',
    kind: 'open',
    prompt:
      'Trong MapReduce/Spark, khi một worker chết giữa chừng thì framework làm gì? Code của bạn cần thoả điều kiện gì để việc chạy lại không làm sai kết quả?',
    answer:
      'Driver phát hiện worker mất qua heartbeat timeout rồi xếp lại task của nó lên máy khác. Không chỉ task đang chạy: đầu ra của các map task đã xong nằm trên đĩa cục bộ của máy chết, nên chúng cũng phải chạy lại (Spark báo FetchFailed rồi tính lại stage cha). Input nằm trên HDFS/S3 có bản sao nên luôn đọc lại được. Để chạy lại an toàn, task phải deterministic: cùng input cho cùng output, kể cả hàm băm partition (không seed ngẫu nhiên theo process) và giá trị muối (hash chứ không rand()). Output phải ghi nguyên tử: file tạm rồi commit/rename, job sau chỉ đọc khi có _SUCCESS. Task không nên có side effect ra ngoài (gọi API, ghi DB) vì có thể chạy nhiều lần.',
    points: [
      'Phát hiện qua heartbeat, xếp lại task trên máy khác',
      'Map đã xong cũng chạy lại vì đầu ra nằm trên đĩa cục bộ máy chết',
      'Task deterministic: hash ổn định, muối không dùng rand()',
      'Ghi nguyên tử: thư mục tạm + commit, _SUCCESS',
      'Tránh side effect vì task có thể chạy nhiều lần',
    ],
  },
];
