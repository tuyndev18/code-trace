import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x11). */
export const ITEMS_X11: PracticeItem[] = [
  /* ================= async: stream-processing ================= */
  {
    id: 'async.stream-watermark-idle-partition',
    phase: 'async',
    lesson: 'stream-processing',
    kind: 'debug',
    prompt:
      'Job Flink đếm đơn mỗi phút theo event time (forBoundedOutOfOrderness 10 s) đọc topic 12 partition. Ban ngày chạy tốt. Từ 2:00 sáng, dashboard đứng ở phút 01:58 dù consumer lag = 0 và job không có exception. Web UI cho thấy như dưới. Nguyên nhân chính?',
    code: `Source: orders  currentOutputWatermark = 01:58:07
partition  records-in (5 phút)  max event time
p0..p10    120 – 340            02:31:55
p11        0                    01:58:17`,
    options: [
      {
        text: 'Độ trễ 10 s quá nhỏ nên các đơn sau 01:58 đều bị coi là muộn và bị bỏ',
        why: 'Đơn muộn bị bỏ không làm watermark đứng yên; ngược lại, watermark vẫn tăng và cửa sổ vẫn chốt (với số thiếu). Ở đây không cửa sổ nào chốt.',
      },
      {
        text: 'Watermark của source là min qua mọi partition; p11 không có record từ 01:58 nên kéo watermark đứng ở 01:58:17 − 10 s. Cần withIdleness (hoặc table.exec.source.idle-timeout)',
        correct: true,
        why: 'Đúng: 01:58:17 − 10 s = 01:58:07 khớp watermark đang hiển thị. Partition không có dữ liệu không bao giờ tăng max của nó, nên phép min bị giữ lại. Idleness loại partition im lặng khỏi phép min; nên kèm cảnh báo watermark lag.',
      },
      {
        text: 'Checkpoint bị kẹt nên operator cửa sổ không xử lý tiếp',
        why: 'Checkpoint kẹt (vd do backpressure) không chặn xử lý record và không làm watermark của source đứng yên; lag = 0 cho thấy dữ liệu vẫn được đọc.',
      },
      {
        text: 'Đồng hồ máy chạy Flink bị lệch nên cửa sổ event time không đóng',
        why: 'Cửa sổ event time không dùng đồng hồ máy; nó chỉ phụ thuộc watermark tính từ dữ liệu. Lệch đồng hồ server không gây ra triệu chứng này.',
      },
    ],
  },
  {
    id: 'async.stream-late-data-facts',
    phase: 'async',
    lesson: 'stream-processing',
    kind: 'multi',
    prompt:
      'Job dùng TumblingEventTimeWindows 1 phút, forBoundedOutOfOrderness(10 s), allowedLateness(2 phút), sideOutputLateData(tooLate). Chọn TẤT CẢ phát biểu đúng.',
    options: [
      {
        text: 'Một đơn tới sau khi cửa sổ đã chốt nhưng watermark chưa vượt cuối cửa sổ + 2 phút sẽ làm cửa sổ phát kết quả lần nữa',
        correct: true,
        why: 'Trong allowed lateness, Flink còn giữ state; EventTimeTrigger fire lại ngay khi có phần tử muộn, nên cùng một cửa sổ được phát nhiều lần.',
      },
      {
        text: 'Sink kiểu "UPDATE ... SET n = n + ?" với giá trị cửa sổ phát ra vẫn đúng khi có phát lại',
        why: 'Mỗi lần phát lại mang giá trị tuyệt đối của cả cửa sổ; cộng dồn sẽ đếm đôi. Sink phải upsert/ghi đè theo khoá (city, minute).',
      },
      {
        text: 'Đơn muộn hơn cả allowed lateness đi vào side output thay vì bị bỏ im lặng',
        correct: true,
        why: 'sideOutputLateData nhận các phần tử mà cửa sổ của chúng đã bị dọn state. Không có nó, Flink chỉ tăng numLateRecordsDropped.',
      },
      {
        text: 'Đặt độ trễ watermark bằng độ trễ lớn nhất từng thấy (vài giờ) là cách an toàn nhất để không mất đơn',
        why: 'Mọi kết quả sẽ chậm vài giờ và state phình theo. Đuôi phân bố luôn dài hơn mọi ngưỡng; xử lý đuôi bằng allowed lateness + side output + đối soát batch.',
      },
      {
        text: 'Một điện thoại có đồng hồ chạy nhanh 1 ngày có thể làm watermark nhảy vọt và biến các đơn bình thường sau đó thành đơn muộn',
        correct: true,
        why: 'Watermark theo max event time của partition. Một event time ở tương lai đẩy max lên, mà watermark không bao giờ lùi. Cần chặn event time trong khoảng hợp lý quanh giờ server nhận.',
      },
    ],
  },
  {
    id: 'async.stream-state-size',
    phase: 'async',
    lesson: 'stream-processing',
    kind: 'estimate',
    prompt:
      'Job đếm theo cửa sổ tumbling 1 phút, độ trễ watermark 30 s, allowedLateness 2 phút, nhưng viết bằng ProcessWindowFunction thuần (giữ mọi sự kiện trong state tới khi cửa sổ bị dọn). Tải 5.000 sự kiện/s, mỗi sự kiện ~400 byte trong state. Ước lượng state của operator cửa sổ ở trạng thái ổn định (MB).',
    answer: 360,
    unit: 'MB',
    tolerance: 2,
    solution:
      'Cửa sổ [a, a+60) bị dọn khi watermark ≥ a + 60 + 120, tức khi đồng hồ ≈ a + 60 + 120 + 30 = a + 210 s. Sự kiện tới trung bình ở giữa cửa sổ (a + 30) nên nằm trong state ~180 s. State ≈ 5.000 × 180 × 400 B = 360 MB. Dùng aggregate (một bộ đếm mỗi khoá × cửa sổ) thì chỉ vài KB đến vài MB.',
  },
  {
    id: 'async.stream-review-flink-job',
    phase: 'async',
    lesson: 'stream-processing',
    kind: 'review',
    prompt:
      'Job Flink đếm đơn mỗi phút cho dashboard. Đơn đến từ app mobile qua API rồi vào Kafka; phải đúng phút đặt hàng và chịu được phát lại cửa sổ. Đánh dấu các dòng có lỗi.',
    lines: [
      'WatermarkStrategy<Order> wm = WatermarkStrategy',
      '    .<Order>forBoundedOutOfOrderness(Duration.ofSeconds(10))',
      '    .withTimestampAssigner((o, kafkaTs) -> kafkaTs)',
      '    .withIdleness(Duration.ofSeconds(30));',
      'env.enableCheckpointing(60_000, CheckpointingMode.EXACTLY_ONCE);',
      'env.fromSource(kafkaOrders, wm, "orders")',
      '    .keyBy(Order::city)',
      '    .window(TumblingEventTimeWindows.of(Duration.ofMinutes(1)))',
      '    .allowedLateness(Duration.ofMinutes(2))',
      '    .process(new CountAllInWindow())',
      '    .addSink(JdbcSink.sink(',
      '        "UPDATE orders_per_minute SET n = n + ? WHERE city = ? AND minute = ?",',
      '        (ps, c) -> { ps.setLong(1, c.n()); ps.setString(2, c.city()); ps.setTimestamp(3, c.minute()); },',
      '        jdbcOpts));',
    ],
    bugs: [
      {
        line: 3,
        why: 'Timestamp record Kafka là lúc API gửi record, không phải lúc khách đặt. Đơn nằm trong hàng đợi offline của app 3 phút sẽ bị đếm sai phút. Phải lấy placedAt trong payload.',
      },
      {
        line: 10,
        why: 'ProcessWindowFunction thuần giữ mọi sự kiện của cửa sổ trong state tới khi dọn (ở đây ~3 phút). Đếm chỉ cần aggregate với một bộ đếm.',
      },
      {
        line: 12,
        why: 'Với allowedLateness, cửa sổ phát lại giá trị tuyệt đối mỗi lần có đơn muộn; và sau khôi phục từ checkpoint kết quả cũng được phát lại. Cộng dồn n = n + ? sẽ đếm đôi. Phải upsert ghi đè (INSERT ... ON CONFLICT DO UPDATE SET n = EXCLUDED.n).',
      },
    ],
    explain:
      'Sửa: withTimestampAssigner((o, ts) -> o.placedAtMs()), .aggregate(new CountAgg(), new TagWindow()), và sink idempotent ghi đè theo (city, minute). Thêm sideOutputLateData để đơn quá muộn không mất im lặng.',
  },
  {
    id: 'async.stream-checkpoint-order',
    phase: 'async',
    lesson: 'stream-processing',
    kind: 'order',
    prompt: 'Sắp xếp các sự kiện của một checkpoint exactly-once trong Flink (aligned checkpoint, sink giao dịch), rồi một lần khôi phục.',
    steps: [
      'JobManager kích hoạt checkpoint 42; mỗi source ghi lại offset Kafka hiện tại và chèn barrier vào luồng',
      'Operator cửa sổ nhận barrier từ một kênh vào, tạm giữ kênh đó cho tới khi barrier từ mọi kênh vào tới',
      'Operator chụp state (RocksDB, incremental) lên checkpoint storage rồi chuyển barrier đi tiếp',
      'Sink nhận barrier, pre-commit giao dịch đang mở',
      'JobManager đánh dấu checkpoint 42 hoàn tất; sink commit giao dịch',
      'TaskManager chết; job khởi động lại, nạp state từ checkpoint 42 và tua source về offset đã lưu',
    ],
    explain:
      'Barrier chia luồng thành "trước" và "sau" checkpoint. Căn barrier bảo đảm state chụp không lẫn record của checkpoint sau. Sink chỉ commit khi cả checkpoint đã bền (two-phase commit), nên khi khôi phục, những gì phát sau checkpoint chưa từng được commit và được phát lại đúng một lần.',
  },
  {
    id: 'async.stream-choose-delay',
    phase: 'async',
    lesson: 'stream-processing',
    kind: 'tradeoff',
    prompt:
      'Đo một tuần: arrival − placed_at có p99 = 8 s, p99,9 = 45 s, vài đơn trễ tới 6 giờ (máy tắt). Dashboard điều phối cần số mỗi phút trong vòng 30 s sau khi phút kết thúc; báo cáo doanh thu cuối ngày phải đúng tuyệt đối. Chọn cấu hình nào?',
    options: [
      {
        text: 'Processing time window 1 phút, vì nhanh và đơn giản',
        why: 'Đếm theo lúc tới: đơn trễ bị xếp sai phút, kết quả thay đổi mỗi lần replay. Không đáp ứng yêu cầu "đúng phút".',
      },
      {
        text: 'Event time, độ trễ watermark 6 giờ để không bỏ sót đơn nào',
        why: 'Mọi cửa sổ chốt sau 6 giờ, vi phạm yêu cầu 30 s; state giữ 6 giờ dữ liệu.',
      },
      {
        text: 'Event time, độ trễ ~10 s, allowed lateness ~1 phút với sink upsert, side output cho phần muộn hơn; báo cáo cuối ngày lấy từ job batch đối soát trên dữ liệu thô',
        correct: true,
        why: 'Độ trễ phủ p99 nên kết quả đầu tới trong ~10–20 s và đã gần đủ; allowed lateness phủ p99,9 để sửa; phần đuôi không mất mà đi ra side output, và con số "đúng tuyệt đối" đến từ batch.',
      },
      {
        text: 'Event time, độ trễ 0 s và bỏ mọi đơn muộn để dashboard tươi nhất',
        why: 'Với độ trễ 0, gần như mọi đơn tới không đúng thứ tự đều thành đơn muộn; bỏ chúng làm số liệu thiếu đáng kể mà không ai biết.',
      },
    ],
  },
  {
    id: 'async.stream-processing-explain',
    phase: 'async',
    lesson: 'stream-processing',
    kind: 'open',
    prompt:
      'Giải thích event time, processing time và watermark. Watermark được tính thế nào trên topic nhiều partition, và bạn xử lý sự kiện đến muộn ra sao trong một job production?',
    answer:
      'Event time là lúc sự kiện xảy ra (ghi trong payload), processing time là lúc hệ thống xử lý nó. Gom theo processing time rẻ nhưng sai khi dữ liệu tới chậm và không tất định khi replay. Watermark là ước đoán "event time ≤ W đã tới đủ": với bounded out-of-orderness, mỗi partition lấy max event time trừ độ trễ cho phép, source lấy min qua các partition; cửa sổ chốt khi W vượt cuối cửa sổ. Partition im lặng giữ W lại nên cần idleness. Độ trễ đổi độ tươi lấy độ đủ, chọn theo phân vị đo được của arrival − event time. Đơn muộn: allowed lateness để phát lại (sink phải upsert), side output cho phần quá muộn, và đối soát batch cho con số tuyệt đối. Exactly-once cần source phát lại được, checkpoint state cùng offset, và sink giao dịch hoặc idempotent.',
    points: [
      'Phân biệt event time và processing time, hệ quả khi replay',
      'Watermark = max event time − độ trễ theo partition, lấy min; cửa sổ chốt khi W ≥ cuối cửa sổ',
      'Partition idle làm kẹt watermark: withIdleness và cảnh báo watermark lag',
      'Allowed lateness + sink upsert, side output, đối soát batch cho đuôi',
      'Checkpoint (barrier, state + offset) và sink idempotent/giao dịch cho exactly-once',
    ],
  },

  /* ================= distributed: quorum-replication ================= */
  {
    id: 'distributed.quorum-timeout-visible',
    phase: 'distributed',
    lesson: 'quorum-replication',
    kind: 'predict',
    prompt:
      'Cassandra RF = 3 (B, C, D). Client ghi v2 với CONSISTENCY ALL trong lúc D đang GC pause 5 s (gossip vẫn thấy D UP). Client nhận WriteTimeout (received 2, blockFor 3) và báo người dùng "lưu thất bại". Ngay sau đó một request khác đọc với QUORUM. Nó thấy gì?',
    options: [
      {
        text: 'v1, vì lệnh ghi thất bại đã được rollback trên B và C',
        why: 'Cassandra không rollback: timeout chỉ nói coordinator không nhận đủ ack trong hạn. B và C đã ghi v2.',
      },
      {
        text: 'v2, vì mọi tập 2 replica đều chứa B hoặc C, và đọc chọn timestamp mới nhất',
        correct: true,
        why: 'Đúng: v2 nằm trên B và C; QUORUM hỏi 2 trong 3 nên luôn chạm ít nhất một trong hai, và v2 có timestamp lớn hơn. Lệnh ghi "thất bại" vẫn hiện ra. Đó là lý do chỉ retry câu idempotent và không coi timeout là "chưa ghi".',
      },
      {
        text: 'UnavailableException, vì D không trả lời',
        why: 'Unavailable chỉ xảy ra khi coordinator biết trước không đủ replica sống. D vẫn UP theo gossip, và QUORUM chỉ cần 2.',
      },
      {
        text: 'Ngẫu nhiên v1 hoặc v2 tuỳ replica được hỏi',
        why: 'Chỉ đúng với đọc ONE (có thể rơi vào D). Với QUORUM, tập đọc luôn giao với {B, C}.',
      },
    ],
  },
  {
    id: 'distributed.quorum-facts',
    phase: 'distributed',
    lesson: 'quorum-replication',
    kind: 'multi',
    prompt: 'Kho kiểu Dynamo/Cassandra, N = 3. Chọn TẤT CẢ phát biểu đúng.',
    options: [
      {
        text: 'Với W = 1, coordinator vẫn gửi mutation tới cả 3 replica còn sống',
        correct: true,
        why: 'W chỉ là số ack phải chờ. Các replica còn lại vẫn nhận và ghi; client chỉ không đợi chúng.',
      },
      {
        text: 'Với R = 2, W = 2, đọc luôn thấy mọi lệnh ghi đã trả OK, kể cả khi hệ thống dùng sloppy quorum',
        why: 'Sloppy quorum cho phép ack từ node ngoài danh sách replica (giữ hint). Tập ghi và tập đọc khi đó có thể không giao nhau cho tới khi hint được trả.',
      },
      {
        text: 'Hai lệnh đọc-rồi-ghi đồng thời ở QUORUM có thể cùng thấy qty = 1 và cùng ghi qty = 0',
        correct: true,
        why: 'Quorum không cho compare-and-set. Cần lightweight transaction (Paxos, IF qty = 1) hoặc một hệ dùng đồng thuận.',
      },
      {
        text: 'Trong mô hình đọc chỉ hỏi 2 replica và chờ cả 2, ghi hỏi 3 và chờ 2, chưa bật speculative retry: một replica chậm có thể làm đọc QUORUM chậm hơn ghi',
        correct: true,
        why: 'Đây là kết luận theo mô hình fan-out đã nêu, không phải quy luật mọi triển khai Cassandra. Speculative retry, topology và cách chọn replica có thể thay đổi độ trễ đuôi.',
      },
      {
        text: 'Read repair đủ để giữ các replica khớp nhau, không cần chạy nodetool repair định kỳ',
        why: 'Read repair chỉ sửa key được đọc ở R ≥ 2. Key lạnh và tombstone vẫn lệch; quá gc_grace_seconds thì dữ liệu đã xoá có thể sống lại.',
      },
    ],
  },
  {
    id: 'distributed.quorum-merkle-overstream',
    phase: 'distributed',
    lesson: 'quorum-replication',
    kind: 'estimate',
    prompt:
      'Một node giữ 200 GB cho một dải token. nodetool repair dựng Merkle tree 2^15 lá cho dải đó. Sau sự cố, có 500 key lệch, rải ngẫu nhiên (coi như mỗi key ở một lá khác nhau). Ước lượng lượng dữ liệu phải stream để sửa (GB).',
    answer: 3,
    unit: 'GB',
    tolerance: 2,
    solution:
      'Mỗi lá phủ 200 GB / 32.768 ≈ 6,1 MB. Merkle tree chỉ biết lá nào lệch, không biết key nào, nên cả lá được stream: 500 × 6,1 MB ≈ 3 GB. Đó là overstreaming: 500 key nhỏ kéo theo 3 GB, nhưng vẫn rẻ hơn rất nhiều so với 200 GB.',
  },
  {
    id: 'distributed.quorum-review-stock',
    phase: 'distributed',
    lesson: 'quorum-replication',
    kind: 'review',
    prompt:
      'Service tồn kho trên Cassandra, cụm 2 DC (dc1 RF = 3, dc2 RF = 3), app chạy ở cả hai DC. Yêu cầu: không bán quá tồn kho, độ trễ thấp, đếm lượt xem không cần chính xác tuyệt đối nhưng không được thổi phồng. Đánh dấu các dòng có lỗi.',
    lines: [
      'CqlSession session = CqlSession.builder().withLocalDatacenter(localDc).build();',
      'PreparedStatement get = session.prepare("SELECT qty FROM stock WHERE sku = ?");',
      'PreparedStatement set = session.prepare("UPDATE stock SET qty = ? WHERE sku = ?");',
      'PreparedStatement inc = session.prepare("UPDATE views SET n = n + 1 WHERE sku = ?");',
      '',
      'boolean reserve(String sku) {',
      '  int qty = session.execute(get.bind(sku).setConsistencyLevel(QUORUM)).one().getInt("qty");',
      '  if (qty <= 0) return false;',
      '  session.execute(set.bind(qty - 1, sku).setConsistencyLevel(LOCAL_QUORUM));',
      '  return true;',
      '}',
      'void view(String sku) {',
      '  for (int i = 0; i < 3; i++) {',
      '    try { session.execute(inc.bind(sku).setConsistencyLevel(LOCAL_QUORUM)); return; }',
      '    catch (WriteTimeoutException e) { log.warn("retry", e); }',
      '  }',
      '}',
    ],
    bugs: [
      {
        line: 7,
        why: 'QUORUM trên 6 replica của 2 DC là 4, luôn phải chờ ít nhất một replica ở DC kia: thêm một chuyến liên DC mỗi lần đọc và chết khi đứt liên DC. Dùng LOCAL_QUORUM (hoặc LOCAL_SERIAL cho LWT).',
      },
      {
        line: 9,
        why: 'Đọc rồi ghi không có điều kiện: hai request cùng đọc qty = 1 rồi cùng ghi 0, bán một món hai lần. Phải dùng LWT: UPDATE stock SET qty = ? WHERE sku = ? IF qty = ? với serial consistency LOCAL_SERIAL.',
      },
      {
        line: 15,
        why: 'Counter không idempotent. WriteTimeout không có nghĩa là chưa ghi; thử lại có thể cộng 2–3 lần. Với counter, timeout thì bỏ qua (chấp nhận thiếu) chứ không retry.',
      },
    ],
    explain:
      'Đọc/ghi dùng LOCAL_QUORUM; giữ hàng bằng LWT có điều kiện IF qty = <giá trị đã đọc> (hoặc thiết kế lại bằng một hệ có đồng thuận); không retry counter khi WriteTimeout.',
  },
  {
    id: 'distributed.quorum-read-path-order',
    phase: 'distributed',
    lesson: 'quorum-replication',
    kind: 'order',
    prompt: 'Sắp xếp đường đi của một lệnh đọc QUORUM trong Cassandra 4.x khi một replica được hỏi đang giữ bản cũ.',
    steps: [
      'Coordinator chọn 2 replica gần nhất theo snitch: một nhận yêu cầu dữ liệu đầy đủ, một nhận yêu cầu digest',
      'Coordinator so hash dữ liệu với digest và thấy không khớp',
      'Coordinator gửi vòng hai lấy dữ liệu đầy đủ từ cả hai replica',
      'Gộp theo timestamp từng cell, chọn bản mới nhất',
      'Ghi bản mới nhất vào replica cũ và chờ ack (blocking read repair)',
      'Trả kết quả cho client',
    ],
    explain:
      'Digest giúp lần đọc bình thường chỉ tải dữ liệu từ một replica. Khi lệch mới cần vòng hai. Read repair chặn trước khi trả để lần đọc QUORUM tiếp theo không thể thấy bản cũ (đọc đơn điệu).',
  },
  {
    id: 'distributed.quorum-zombie-data',
    phase: 'distributed',
    lesson: 'quorum-replication',
    kind: 'debug',
    prompt:
      'Node D chết vì hỏng đĩa, sau 14 ngày được thay và khôi phục từ snapshot cũ rồi nhập lại cụm. Vài giờ sau, khách hàng báo những giỏ hàng đã xoá từ 2 tuần trước "sống lại". gc_grace_seconds = 864000, cụm chưa từng chạy nodetool repair. Nguyên nhân gốc?',
    options: [
      {
        text: 'Đồng hồ trên D lệch nên các bản ghi trên D có timestamp mới hơn tombstone',
        why: 'Không cần lệch đồng hồ: dữ liệu trên D là bản cũ, timestamp cũ. Vấn đề là đối thủ để so (tombstone) đã không còn.',
      },
      {
        text: 'Tombstone trên các replica khác đã bị compaction xoá hẳn sau 10 ngày gc_grace; D còn dữ liệu cũ, và đọc/repair chép nó ngược lại vì không còn gì phản bác',
        correct: true,
        why: 'Đúng: tombstone chỉ được giữ gc_grace_seconds để kịp lan tới mọi replica. Hết hạn thì bị xoá; replica nào còn bản cũ sẽ làm dữ liệu "sống lại" khi read repair hay anti-entropy chạy. Phải repair mọi node trong mỗi chu kỳ gc_grace, và node vắng lâu hơn gc_grace thì không được nhập lại với dữ liệu cũ (thay node, rebuild từ đầu).',
      },
      {
        text: 'Hinted handoff phát lại các lệnh ghi cũ lên các node khác',
        why: 'Hint chỉ được giữ tối đa max_hint_window (3 giờ) và chứa các lệnh ghi D bỏ lỡ, không phải dữ liệu cũ của D.',
      },
      {
        text: 'Ứng dụng đọc với ONE nên thấy bản cũ trên D; đổi sang QUORUM là hết',
        why: 'Đọc QUORUM chạm D vẫn chọn dữ liệu của D vì hai replica kia không còn tombstone, rồi read repair chép nó sang. Lỗi nằm ở việc không repair trong gc_grace.',
      },
    ],
  },
  {
    id: 'distributed.quorum-explain',
    phase: 'distributed',
    lesson: 'quorum-replication',
    kind: 'open',
    prompt:
      'Trong kho kiểu Dynamo với N replica, vì sao R + W > N cho phép đọc thấy bản mới? Bảo đảm đó hỏng trong những trường hợp nào, và hệ thống sửa lệch giữa các replica bằng cơ chế gì?',
    answer:
      'Ghi gửi tới mọi replica và trả OK khi đủ W ack; đọc hỏi R replica và chọn bản có timestamp mới nhất. R + W > N nghĩa là hai tập luôn chung ít nhất một replica, nên lệnh ghi đã xong luôn có mặt trong tập đọc. Bảo đảm hỏng khi dùng sloppy quorum (ack từ node ngoài danh sách), với lệnh ghi đang bay hay đã timeout (thấy rồi lại không thấy nếu không có blocking read repair), với LWW khi đồng hồ lệch làm mất ghi, và nó không bao giờ cho compare-and-set: cần Paxos/LWT hay Raft. Sửa lệch có ba lớp: hinted handoff (coordinator giữ hint, giới hạn vài giờ), read repair (chỉ key được đọc ở R ≥ 2), và anti-entropy bằng Merkle tree so hash theo dải token để chỉ stream phần lệch, phải chạy trong mỗi chu kỳ gc_grace để tránh dữ liệu đã xoá sống lại.',
    points: [
      'Tập đọc và tập ghi giao nhau khi R + W > N, đọc chọn timestamp mới nhất',
      'Ghi gửi tới mọi replica, W chỉ là số ack chờ; timeout không phải rollback',
      'Sloppy quorum, LWW + lệch đồng hồ, không có CAS: cần Paxos/Raft',
      'Hinted handoff, read repair, Merkle anti-entropy và vai trò của từng cái',
      'Repair trong gc_grace để tránh tombstone bị mất, dữ liệu sống lại',
    ],
  },
];
