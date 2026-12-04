import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x26). */
export const ITEMS_X26: PracticeItem[] = [
  /* ================= etl-incremental ================= */
  {
    id: 'analytics.etl-late-commit',
    phase: 'analytics',
    lesson: 'etl-incremental',
    kind: 'predict',
    prompt:
      'Job đồng bộ mỗi 15 phút đọc WHERE updated_at > :wm rồi đặt wm = max(updated_at) vừa đọc. updated_at do trigger gán bằng now(). Lúc 10:12:30 một request mở transaction, INSERT đơn 107, rồi gọi cổng thanh toán và chỉ commit lúc 10:15:20. Đơn 108 commit lúc 10:14:10. Job chạy lúc 10:15:00 và 10:30:00. Đơn 107 sẽ thế nào trong kho?',
    options: [
      {
        text: 'Vào kho ở lần chạy 10:30 vì lúc đó đã commit',
        why: 'Lần 10:15 đã đặt wm = 10:14:10 (của đơn 108). Lần 10:30 đọc updated_at > 10:14:10, mà đơn 107 có updated_at = 10:12:30, nằm ngoài cửa sổ.',
      },
      {
        text: 'Không bao giờ vào kho, và không có lỗi nào được báo',
        correct: true,
        why: 'now() là lúc transaction bắt đầu. Lúc 10:15 snapshot không thấy dòng chưa commit; sau đó watermark đã vượt qua 10:12:30. Cần lùi cửa sổ một khoảng lớn hơn transaction dài nhất, hoặc dùng CDC.',
      },
      {
        text: 'Vào kho ở lần 10:15 vì job đọc được dòng chưa commit',
        why: 'PostgreSQL không có READ UNCOMMITTED thật: phiên khác không bao giờ thấy dữ liệu chưa commit.',
      },
      {
        text: 'Job 10:15 bị chặn chờ transaction của đơn 107 commit rồi mới đọc',
        why: 'Đọc trong PostgreSQL không chờ khoá ghi (MVCC). Job đọc snapshot hiện có và đi tiếp.',
      },
    ],
  },
  {
    id: 'analytics.etl-retry-duplicates',
    phase: 'analytics',
    lesson: 'etl-incremental',
    kind: 'debug',
    prompt:
      'Dashboard doanh thu ngày 28/11 cao hơn số kế toán chốt 3,2%. Log cho thấy hôm đó pod ETL bị OOMKilled 4 lần và được Kubernetes chạy lại. Job INSERT vào bảng kho, commit, rồi mới ghi watermark vào một file JSON trên S3. Nguyên nhân gốc là gì?',
    options: [
      {
        text: 'Replica trễ nên job đọc dữ liệu cũ',
        why: 'Đọc dữ liệu cũ làm thiếu, không làm thừa; và lần chạy sau sẽ bắt kịp.',
      },
      {
        text: 'Mỗi lần bị kill sau khi INSERT đã commit nhưng trước khi lưu watermark, lần chạy lại INSERT lại cùng cửa sổ',
        correct: true,
        why: 'Ghi dữ liệu và ghi watermark không nguyên tử, còn INSERT thì không idempotent. Sửa: MERGE/ON CONFLICT theo khoá chính và lưu watermark trong cùng transaction với lần ghi.',
      },
      {
        text: 'Đơn bị huỷ mềm vẫn được cộng vào doanh thu',
        why: 'Có thể là một lỗi khác, nhưng không liên quan tới các lần OOMKilled và không giải thích mức thừa trùng với số lần chạy lại.',
      },
      {
        text: 'Múi giờ: kho dùng UTC nên doanh thu bị dồn ngày',
        why: 'Lệch múi giờ dồn số sang ngày bên cạnh, tổng nhiều ngày vẫn khớp. Ở đây tổng thừa thật.',
      },
    ],
  },
  {
    id: 'analytics.etl-correct-practices',
    phase: 'analytics',
    lesson: 'etl-incremental',
    kind: 'multi',
    prompt: 'Job ETL tăng dần từ PostgreSQL sang kho phân tích mỗi 15 phút, chưa có CDC. Chọn TẤT CẢ cách làm đúng.',
    options: [
      {
        text: 'Đọc (updated_at, id) > (watermark − 5 phút, 0), phân trang bằng cặp (updated_at, id) của dòng cuối trang',
        correct: true,
        why: 'Khoảng lùi bắt transaction commit muộn; cặp (updated_at, id) cho thứ tự toàn phần nên không mất dòng cùng mốc ở ranh giới trang.',
      },
      {
        text: 'Ghi vào kho bằng MERGE theo khoá chính, chỉ cập nhật khi updated_at mới hơn',
        correct: true,
        why: 'Đọc trùng do khoảng lùi và chạy lại sau lỗi đều vô hại; điều kiện mới hơn chặn backfill ghi đè bản mới.',
      },
      {
        text: 'Đặt watermark = thời điểm job bắt đầu chạy (now() trên máy job)',
        why: 'Đồng hồ máy job lệch DB, và dòng commit muộn có updated_at nhỏ hơn mốc. Dùng max(updated_at) thật sự đã đọc.',
      },
      {
        text: 'Để app tự gán updated_at trong mọi câu UPDATE, không cần trigger',
        why: 'Script sửa dữ liệu, migration, UPDATE viết tay sẽ quên. Trigger bảo đảm mọi thay đổi chạm cột mốc.',
      },
      {
        text: 'Đặt idle_in_transaction_session_timeout nhỏ hơn khoảng lùi',
        correct: true,
        why: 'Khoảng lùi chỉ an toàn khi không transaction nào dài hơn nó. Timeout biến giả định đó thành ràng buộc.',
      },
      {
        text: 'Đối soát count(*) và sum(total) theo ngày giữa nguồn và kho',
        correct: true,
        why: 'Sót, nhân đôi, DELETE cứng đều không báo lỗi; chỉ đối soát mới lộ ra.',
      },
    ],
  },
  {
    id: 'analytics.etl-run-order',
    phase: 'analytics',
    lesson: 'etl-incremental',
    kind: 'order',
    prompt: 'Xếp các bước của một lần chạy ETL tăng dần (watermark + lùi 5 phút + MERGE) theo đúng thứ tự.',
    steps: [
      'Đọc watermark (wm_ts, wm_id) từ dw.etl_state',
      'Mở snapshot REPEATABLE READ trên replica, đọc (updated_at, id) > (wm_ts − 5 phút, 0) theo trang',
      'COPY từng trang vào bảng tạm staging',
      'MERGE staging vào dw.orders theo id, chỉ ghi khi updated_at mới hơn',
      'Cập nhật watermark bằng cặp (updated_at, id) lớn nhất đã đọc, trong cùng transaction',
      'COMMIT rồi đẩy metric độ tươi và số dòng',
    ],
    explain:
      'Phải biết mốc trước khi đọc; đọc xong mới nạp staging; MERGE từ staging vào bảng chính; watermark chỉ tiến sau khi dữ liệu đã ghi và nằm cùng transaction để crash ở giữa không làm lệch; metric chỉ đẩy khi lần chạy đã commit.',
  },
  {
    id: 'analytics.etl-backfill-time',
    phase: 'analytics',
    lesson: 'etl-incremental',
    kind: 'estimate',
    prompt:
      'Backfill bảng orders 12 triệu dòng sang kho, chia theo khoảng id 50.000 dòng mỗi lô. Mỗi lô đọc + COPY + MERGE mất khoảng 1,5 giây, nghỉ 0,5 giây giữa các lô để replica không trễ. Backfill mất khoảng bao nhiêu phút?',
    answer: 8,
    unit: 'phút',
    tolerance: 1.5,
    solution:
      'Số lô: 12.000.000 / 50.000 = 240. Mỗi lô 1,5 + 0,5 = 2 giây. Tổng 240 × 2 = 480 giây ≈ 8 phút. Mỗi snapshot chỉ dài 1–2 giây nên VACUUM trên primary không bị chặn; so với một câu SELECT * kéo dài hàng chục phút giữ snapshot suốt thời gian đó.',
  },
  {
    id: 'analytics.etl-review-job',
    phase: 'analytics',
    lesson: 'etl-incremental',
    kind: 'review',
    prompt:
      'Review job ETL tăng dần (Go, database/sql). dw.orders có khoá chính id; st là kho trạng thái riêng (Redis). Job chạy mỗi 15 phút và có thể bị kill bất cứ lúc nào. Đánh dấu các dòng có lỗi.',
    lines: [
      'func syncOrders(ctx context.Context, src, dw *sql.DB, st *State) error {',
      '\twm := st.Load(ctx, "orders") // time.Time',
      '\trunStart := time.Now()',
      '\trows, err := src.QueryContext(ctx, `SELECT id, status, total, updated_at, deleted_at',
      '\t\tFROM orders WHERE updated_at > $1 ORDER BY updated_at, id`, wm)',
      '\tif err != nil { return err }',
      '\tdefer rows.Close()',
      '\ttx, err := dw.BeginTx(ctx, nil)',
      '\tif err != nil { return err }',
      '\tdefer tx.Rollback()',
      '\tfor rows.Next() {',
      '\t\tvar o Order',
      '\t\tif err := rows.Scan(&o.ID, &o.Status, &o.Total, &o.UpdatedAt, &o.DeletedAt); err != nil { return err }',
      '\t\tif _, err := tx.ExecContext(ctx, `INSERT INTO dw.orders VALUES ($1,$2,$3,$4,$5)`, o.ID, o.Status, o.Total, o.UpdatedAt, o.DeletedAt); err != nil { return err }',
      '\t}',
      '\tif err := tx.Commit(); err != nil { return err }',
      '\treturn st.Save(ctx, "orders", runStart)',
      '}',
    ],
    bugs: [
      {
        line: 5,
        why: 'Không lùi khoảng an toàn: dòng có updated_at nhỏ hơn watermark nhưng commit sau lần chạy trước (transaction dài) bị bỏ qua vĩnh viễn. Đọc từ wm − 5 phút.',
      },
      {
        line: 14,
        why: 'INSERT thuần: đơn đã có trong kho mà được sửa sẽ vi phạm khoá chính và làm hỏng cả lần chạy; nếu bỏ khoá chính thì thành bản sao. Dùng INSERT … ON CONFLICT (id) DO UPDATE … WHERE excluded.updated_at >= dw.orders.updated_at.',
      },
      {
        line: 17,
        why: 'Watermark là đồng hồ máy job lúc bắt đầu chứ không phải max(updated_at) đã đọc, và được lưu ở nơi khác sau khi đã commit: bị kill giữa hai việc là lần sau đọc lại cùng cửa sổ. Lưu max đã đọc vào bảng trạng thái trong cùng transaction.',
      },
    ],
    explain:
      'Sửa: đọc (updated_at, id) > (wm − 5 phút, 0) theo trang, ghi bằng upsert idempotent có điều kiện mới hơn, và cập nhật watermark (cặp lớn nhất đã đọc) trong cùng transaction với dữ liệu.',
  },
  {
    id: 'analytics.etl-hard-delete-choice',
    phase: 'analytics',
    lesson: 'etl-incremental',
    kind: 'tradeoff',
    prompt:
      'Bảng customers (8 triệu dòng) được đồng bộ sang kho bằng watermark + MERGE. Bộ phận pháp chế yêu cầu: khi khách xoá tài khoản (DELETE cứng do luật bảo vệ dữ liệu), bản trong kho phải biến mất trong vòng 24 giờ. Đội không muốn vận hành thêm Kafka. Chọn cách nào?',
    options: [
      {
        text: 'Giữ nguyên job, vì MERGE tự xoá các dòng không còn ở nguồn',
        why: 'MERGE chỉ thấy các dòng có trong lô đọc được; dòng đã xoá không còn updated_at nên không bao giờ có trong lô.',
      },
      {
        text: 'Đổi sang full reload mỗi 15 phút',
        why: 'Đúng nhưng đọc 8 triệu dòng mỗi 15 phút để đáp ứng một yêu cầu 24 giờ: tốn gấp hàng trăm lần cần thiết.',
      },
      {
        text: 'Giữ job 15 phút, thêm job hằng đêm so theo khoảng id (count + tổng hash id hai bên), khoảng nào lệch thì xoá các id kho có mà nguồn không có',
        correct: true,
        why: 'Đáp ứng 24 giờ, không thêm hạ tầng, chi phí là một lần quét index id mỗi đêm. Nếu sau này cần trễ vài giây thì mới đáng chuyển sang CDC.',
      },
      {
        text: 'Thêm trigger ON DELETE ghi id vào bảng deleted_customers rồi đồng bộ bảng đó bằng watermark',
        why: 'Cũng chạy được, nhưng trigger thêm ghi vào mỗi lần xoá, và bảng tombstone phải được dọn; với yêu cầu 24 giờ thì so theo khoảng id đơn giản hơn. Phương án hợp lệ nhưng không phải lựa chọn tốt nhất ở đây.',
      },
    ],
  },

  /* ================= parquet-data-lake ================= */
  {
    id: 'analytics.parquet-expr-filter',
    phase: 'analytics',
    lesson: 'parquet-data-lake',
    kind: 'predict',
    prompt:
      'Bảng events trên S3 được phân vùng theo thư mục dt=YYYY-MM-DD/ (90 ngày). Một analyst viết: SELECT count(*) FROM events WHERE date(event_time) = DATE \'2026-11-30\' AND event_type = \'purchase\'. Engine (Athena/Trino) sẽ làm gì với 89 ngày còn lại?',
    options: [
      {
        text: 'Loại ngay ở bước LIST vì engine hiểu event_time và dt là một',
        why: 'Engine không biết dt được suy ra từ event_time. Pruning chỉ xảy ra khi điều kiện đặt trên đúng cột partition.',
      },
      {
        text: 'Vẫn liệt kê và mở footer mọi file của 90 ngày; chỉ có thể bỏ bớt row group nếu min/max của event_time hẹp',
        correct: true,
        why: 'Không có điều kiện trên dt nên không có partition pruning. Thêm AND dt = DATE \'2026-11-30\' (hoặc dùng hidden partitioning của Iceberg) để loại 89 thư mục.',
      },
      {
        text: 'Báo lỗi vì cột dt bắt buộc phải có trong WHERE',
        why: 'Chỉ khi bật chế độ bắt buộc lọc partition (vd Hive strict mode, BigQuery require_partition_filter) mới báo lỗi; mặc định engine vẫn chạy và quét hết.',
      },
      {
        text: 'Đọc toàn bộ byte của mọi cột vì có hàm date() trong WHERE',
        why: 'Column pruning vẫn hoạt động: engine chỉ đọc các cột được dùng (event_time, event_type). Cái mất là partition pruning.',
      },
    ],
  },
  {
    id: 'analytics.parquet-small-files-debug',
    phase: 'analytics',
    lesson: 'parquet-data-lake',
    kind: 'debug',
    prompt:
      'Từ khi chuyển từ job ghi theo lô hằng đêm sang Kafka Connect S3 sink (200 task, rotate mỗi 60 giây), câu báo cáo một ngày trên Athena tăng từ 2 giây lên gần 3 phút, dù dung lượng mỗi ngày gần như không đổi (~9–11 GB). Log có lỗi S3 "SlowDown: Please reduce your request rate". Nguyên nhân chính?',
    options: [
      {
        text: 'Parquet từ Kafka Connect nén kém nên số byte quét tăng gấp 100 lần',
        why: 'Nén kém hơn chỉ làm byte tăng vài chục phần trăm (9 → 11 GB), không giải thích được thời gian tăng 90 lần.',
      },
      {
        text: 'Mỗi ngày giờ có khoảng 288.000 file nhỏ: engine tốn LIST, GET footer và GET chunk cho từng file, nên bị giới hạn bởi số request chứ không bởi byte',
        correct: true,
        why: '200 × 1.440 = 288.000 file/ngày, mỗi file ~40 KB. Sửa: compaction định kỳ cho các partition đã đóng (gộp + sắp xếp thành file 128–512 MB), hoặc tăng flush.size/rotate interval.',
      },
      {
        text: 'Partition dt bị mất nên engine quét cả 90 ngày',
        why: 'Sink vẫn ghi theo dt; và nếu mất partition thì byte quét tăng gấp 90 chứ không phải số request.',
      },
      {
        text: 'Athena bị giới hạn số câu truy vấn đồng thời',
        why: 'Giới hạn đồng thời làm câu truy vấn xếp hàng (QUEUED), không sinh lỗi SlowDown từ S3.',
      },
    ],
  },
  {
    id: 'analytics.parquet-facts',
    phase: 'analytics',
    lesson: 'parquet-data-lake',
    kind: 'multi',
    prompt: 'Chọn TẤT CẢ phát biểu đúng về Parquet trên object storage.',
    options: [
      {
        text: 'Engine đọc footer ở cuối file trước để biết vị trí từng column chunk và min/max',
        correct: true,
        why: '8 byte cuối cho độ dài footer và chữ PAR1; footer chứa schema, offset, thống kê. Sau đó mới GET các dải byte cần.',
      },
      {
        text: 'Chọn 2 cột trong bảng 20 cột thì chỉ phải tải byte của 2 column chunk đó trong mỗi row group còn lại',
        correct: true,
        why: 'Mỗi cột nằm liền nhau trong row group nên GET theo byte range lấy đúng phần cần.',
      },
      {
        text: 'Min/max luôn loại được row group, bất kể dữ liệu trong file có sắp xếp hay không',
        why: 'Không sắp xếp thì mỗi row group chứa gần đủ miền giá trị, min/max trùm điều kiện và không loại được gì.',
      },
      {
        text: 'Partition theo user_id giúp truy vấn theo user nhanh hơn mà không có tác dụng phụ',
        why: 'Hàng triệu thư mục, file vài KB, metastore quá tải. Cột nhiều giá trị nên sắp xếp trong file hoặc dùng bloom filter.',
      },
      {
        text: 'File quá nhỏ làm row group nhỏ, dictionary kém hiệu quả và footer chiếm tỷ lệ lớn',
        correct: true,
        why: 'Footer vài KB trên file 40 KB là 10% chỉ để mô tả; nén theo cột cũng cần đủ nhiều giá trị mới hiệu quả.',
      },
    ],
  },
  {
    id: 'analytics.parquet-read-order',
    phase: 'analytics',
    lesson: 'parquet-data-lake',
    kind: 'order',
    prompt:
      "Câu SELECT country, count(*) FROM events WHERE dt = DATE '2026-11-30' AND event_type = 'purchase' GROUP BY country chạy trên lake Parquet phân vùng theo dt. Xếp các việc engine làm theo đúng thứ tự.",
    steps: [
      'Loại các partition dt khác 2026-11-30 dựa trên điều kiện WHERE',
      'LIST các file trong tiền tố dt=2026-11-30/',
      'GET 8 byte cuối mỗi file để biết độ dài footer',
      'GET footer: schema, offset từng column chunk, min/max',
      'So min/max của event_type với \'purchase\', bỏ các row group không khớp',
      'GET byte range của column chunk event_type và country trong các row group còn lại',
    ],
    explain:
      'Partition pruning xảy ra trước, chỉ dựa trên đường dẫn. Sau khi có danh sách file mới đọc tới footer (phải biết độ dài footer trước). Footer cho min/max để loại row group, và chỉ cuối cùng mới tải dữ liệu thật của đúng các cột cần.',
  },
  {
    id: 'analytics.parquet-small-files-requests',
    phase: 'analytics',
    lesson: 'parquet-data-lake',
    kind: 'estimate',
    prompt:
      'Streaming sink có 200 task, mỗi task ghi một file Parquet mỗi 60 giây vào partition của ngày. Một câu truy vấn chỉ một ngày phải, với mỗi file: 1 GET footer và 2 GET column chunk (event_type, country). Câu đó gửi khoảng bao nhiêu GET tới S3 (bỏ qua LIST)?',
    answer: 864_000,
    unit: 'request',
    solution:
      'Số file mỗi ngày: 200 × 1.440 phút = 288.000. Mỗi file 3 GET: 288.000 × 3 = 864.000 request. Với 200 luồng song song và 30 ms mỗi request: 864.000 × 0,03 / 200 ≈ 130 giây chỉ để chờ request. Sau compaction còn khoảng 36 file × (1 footer + vài chunk) ≈ vài trăm request.',
  },
  {
    id: 'analytics.parquet-review-stream',
    phase: 'analytics',
    lesson: 'parquet-data-lake',
    kind: 'review',
    prompt:
      'Review job Spark Structured Streaming ghi sự kiện (300 triệu/ngày, 8 triệu người dùng hoạt động mỗi ngày) vào lake, và câu báo cáo hằng ngày đọc lại. Đánh dấu các dòng có lỗi.',
    lines: [
      'events = spark.readStream.format("kafka").option("subscribe", "events").load()',
      'parsed = events.select(from_json(col("value").cast("string"), schema).alias("e")).select("e.*")',
      'out = parsed.withColumn("dt", to_date(col("event_time")))',
      '(out.writeStream',
      '    .format("parquet")',
      '    .partitionBy("dt", "user_id")',
      '    .option("path", "s3a://lake/events/")',
      '    .option("checkpointLocation", "s3a://lake/_checkpoints/events/")',
      '    .trigger(processingTime="10 seconds")',
      '    .start())',
      '',
      '# Báo cáo hằng ngày',
      'daily = (spark.read.parquet("s3a://lake/events/")',
      '    .where(to_date(col("event_time")) == "2026-11-30")',
      '    .where(col("event_type") == "purchase")',
      '    .groupBy("country").count())',
    ],
    bugs: [
      {
        line: 6,
        why: 'Partition theo user_id: hàng triệu thư mục mỗi ngày, mỗi file vài KB. Chỉ partition theo dt; user_id để sắp xếp trong file khi compaction.',
      },
      {
        line: 9,
        why: 'Trigger 10 giây: mỗi micro-batch ghi một file cho mỗi task và mỗi partition, tức hàng trăm nghìn file nhỏ mỗi ngày. Dùng trigger vài phút và có job compaction cho partition đã đóng.',
      },
      {
        line: 14,
        why: 'Lọc trên biểu thức của event_time thay vì cột partition dt: không có partition pruning, đọc cả 90 ngày. Viết .where(col("dt") == "2026-11-30").',
      },
    ],
    explain:
      'Partition theo cột ít giá trị và luôn được lọc (dt), ghi theo lô đủ lớn rồi compaction, và đặt điều kiện trực tiếp trên cột partition để engine loại thư mục trước khi mở file.',
  },
  {
    id: 'analytics.parquet-partition-key',
    phase: 'analytics',
    lesson: 'parquet-data-lake',
    kind: 'tradeoff',
    prompt:
      'Bảng logs của API gateway: 2 TB Parquet mỗi ngày, giữ 30 ngày. 90% câu truy vấn lọc theo một khoảng 1–3 giờ trong ngày, nhiều câu lọc thêm theo service (40 giá trị) hoặc request_id. Chọn layout nào?',
    options: [
      {
        text: 'PARTITION BY (dt), không gì thêm',
        why: 'Mỗi partition 2 TB: câu lọc 1 giờ vẫn phải mở footer của cả ngày, và nếu không sắp xếp thì min/max theo giờ không loại được gì.',
      },
      {
        text: 'PARTITION BY (dt, hour), trong file sắp xếp theo service, request_id',
        correct: true,
        why: 'Mỗi giờ ~80 GB, vẫn đủ lớn cho file 256 MB–1 GB; câu lọc 1–3 giờ chỉ mở 1–3 thư mục. Sắp xếp theo service giúp min/max loại row group; request_id dùng bloom filter hoặc min/max sau sắp xếp.',
      },
      {
        text: 'PARTITION BY (dt, hour, request_id)',
        why: 'request_id là duy nhất cho mỗi request: mỗi thư mục chứa một dòng. Bùng nổ số partition và file.',
      },
      {
        text: 'PARTITION BY (dt, hour, minute, service)',
        why: '1.440 × 40 = 57.600 partition mỗi ngày, mỗi partition ~35 MB chia cho nhiều writer: lại thành file nhỏ. Quá mịn.',
      },
    ],
  },
];
