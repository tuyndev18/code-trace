import type { PracticeItem } from './types';

export const ITEMS_D: PracticeItem[] = [
  /* ================= async: Messaging & nhất quán dữ liệu ================= */
  {
    id: 'async.rabbitmq-vs-kafka',
    phase: 'async',
    lesson: 'kafka',
    kind: 'open',
    prompt: 'RabbitMQ và Kafka khác nhau ở đâu? Khi nào chọn cái nào?',
    answer:
      'RabbitMQ là broker kiểu hàng đợi: broker đẩy message tới consumer, consumer ack thì message bị xoá khỏi queue, định tuyến linh hoạt qua exchange (direct, topic, fanout), có retry và dead-letter theo từng message. Kafka là log phân tán chỉ ghi nối thêm: message nằm lại theo retention (ví dụ 7 ngày), consumer tự giữ offset nên nhiều consumer group đọc cùng dữ liệu độc lập và có thể đọc lại từ đầu. Kafka chỉ giữ thứ tự trong từng partition và đạt thông lượng hàng trăm nghìn tới hàng triệu message/giây nhờ ghi tuần tự và gom batch. Chọn RabbitMQ cho job nền cần routing, ưu tiên, ack từng message; chọn Kafka cho event streaming, nhiều bên cùng tiêu thụ một luồng sự kiện, cần replay, CDC hoặc thông lượng lớn.',
    points: [
      'RabbitMQ: consumer ack xong thì message bị xoá',
      'Kafka: log giữ theo retention, consumer tự quản offset',
      'Kafka cho nhiều consumer group đọc lại (replay) độc lập',
      'Thứ tự trong Kafka chỉ đảm bảo trong một partition',
      'RabbitMQ cho task queue/routing, Kafka cho event streaming thông lượng lớn',
    ],
  },
  {
    id: 'async.consumer-group-partitions',
    phase: 'async',
    lesson: 'kafka',
    kind: 'open',
    prompt: 'Consumer group trong Kafka chia partition thế nào? Thêm consumer nhiều hơn partition thì sao?',
    answer:
      'Trong một consumer group, mỗi partition được gán cho đúng một consumer, còn một consumer có thể giữ nhiều partition; việc chia lại (rebalance) xảy ra mỗi khi có consumer vào, ra hoặc hết session timeout. Vì vậy mức song song tối đa của một group bằng số partition: topic 3 partition mà có 4 consumer thì consumer thứ tư không nhận partition nào và chỉ ngồi chờ làm dự phòng. Muốn tăng song song phải tăng số partition, nhưng việc này đổi kết quả hash(key) % N nên key có thể sang partition khác và thứ tự theo key bị phá tạm thời. Các group khác nhau thì độc lập: mỗi group đọc toàn bộ topic với offset riêng.',
    points: [
      'Mỗi partition chỉ gán cho một consumer trong group',
      'Rebalance khi consumer vào, ra hoặc hết session timeout',
      'Consumer nhiều hơn partition thì consumer dư ngồi chơi',
      'Song song tối đa của group bằng số partition',
      'Group khác nhau đọc độc lập, offset riêng',
    ],
  },
  {
    id: 'async.dual-write-lost-event',
    phase: 'async',
    lesson: 'transactional-outbox',
    kind: 'open',
    prompt: 'Vì sao ghi DB rồi publish message (dual write) có thể mất sự kiện?',
    answer:
      'DB và broker là hai hệ thống riêng, không có transaction chung bao cả hai. Nếu COMMIT DB xong rồi app sập, hoặc broker lỗi, trước khi publish thì đơn đã tồn tại nhưng sự kiện mất vĩnh viễn vì không còn ai nhớ phải gửi lại. Đảo thứ tự cũng hỏng: publish trước rồi DB rollback thì consumer xử lý một đơn không tồn tại. Cách sửa là transactional outbox: INSERT đơn và INSERT bản ghi outbox trong cùng một transaction, một relay (hoặc CDC đọc WAL) đẩy outbox lên broker và retry tới khi thành công. Relay có thể gửi trùng nếu sập trước khi đánh dấu sent, nên consumer phải idempotent, khử trùng theo event id.',
    points: [
      'DB và broker không có transaction chung',
      'Sập giữa COMMIT và publish thì sự kiện mất',
      'Outbox: ghi dữ liệu và sự kiện trong cùng transaction',
      'Relay hoặc CDC đẩy outbox, retry tới khi thành công',
      'Relay có thể gửi trùng nên consumer khử trùng theo event id',
    ],
  },
  {
    id: 'async.saga-vs-2pc',
    phase: 'async',
    lesson: 'saga',
    kind: 'open',
    prompt: 'Saga khác two-phase commit thế nào? Bước thứ 3 lỗi thì các bước trước được bù trừ ra sao?',
    answer:
      '2PC dùng coordinator hỏi PREPARE rồi mới COMMIT, các bên giữ khoá suốt hai pha; nó cho tính nguyên tử thật nhưng bị kẹt nếu coordinator chết và không dùng được với service bên ngoài như cổng thanh toán. Saga chia thành chuỗi transaction cục bộ, mỗi bước commit ngay và có một hành động bù (compensation) tương ứng. Nếu bước 3 (trừ tiền) lỗi, orchestrator chạy bù ngược thứ tự: C2 trả hàng về kho, rồi C1 chuyển đơn sang CANCELLED. Lệnh bù cũng có thể bị giao lại nên phải idempotent, và phải retry tới khi thành công chứ không được bỏ dở. Đánh đổi: saga thiếu chữ I của ACID, người khác có thể thấy trạng thái trung gian (đơn PENDING, kho đã giữ), nên cần trạng thái rõ ràng trong nghiệp vụ.',
    points: [
      '2PC giữ khoá qua hai pha, kẹt khi coordinator chết',
      'Saga: chuỗi transaction cục bộ, mỗi bước có bước bù',
      'Bù chạy ngược thứ tự: trả kho rồi huỷ đơn',
      'Lệnh bù idempotent và retry tới khi thành công',
      'Saga thiếu isolation: lộ trạng thái trung gian',
    ],
  },
  {
    id: 'async.crash-before-commit',
    phase: 'async',
    lesson: 'kafka',
    kind: 'predict',
    prompt:
      'Consumer Kafka tắt auto-commit, xử lý cả lô rồi mới commitSync. Nó gửi email cho offset 10, 11, 12 thì bị kill trước khi commit. Rebalance xong, một consumer khác trong group nhận partition này. Chuyện gì xảy ra?',
    code: `poll()          -> offsets [10, 11, 12]
sendEmail(10)   ok
sendEmail(11)   ok
sendEmail(12)   ok
-- SIGKILL trước commitSync --
committed offset của partition: 10`,
    options: [
      {
        text: 'Consumer mới đọc từ offset 13, vì Kafka ghi nhận các message đã được poll',
        why: 'Kafka không biết consumer đã xử lý gì, nó chỉ biết offset đã commit. Poll không làm offset tiến lên phía broker.',
      },
      {
        text: 'Consumer mới đọc lại từ offset 10, ba email bị gửi lần hai',
        correct: true,
        why: 'Committed offset là 10 nên consumer mới bắt đầu từ đó. Xử lý trước, commit sau cho at-least-once: không mất nhưng có thể trùng, nên việc gửi email phải khử trùng theo message id.',
      },
      {
        text: 'Ba message bị mất vì consumer cũ đã lấy chúng ra khỏi topic',
        why: 'Đọc Kafka không xoá message, chúng nằm lại theo retention. Mất chỉ xảy ra khi commit offset trước rồi mới xử lý.',
      },
      {
        text: 'Partition bị treo cho tới khi đúng consumer cũ khởi động lại và commit',
        why: 'Hết session timeout, coordinator rebalance và giao partition cho consumer khác trong group, không chờ consumer cũ.',
      },
    ],
  },
  {
    id: 'async.add-partitions-ordering',
    phase: 'async',
    lesson: 'kafka',
    kind: 'predict',
    prompt:
      'Topic order-events có 6 partition, key = order_id để giữ thứ tự sự kiện của từng đơn. Vì lag cao, team tăng lên 12 partition khi hệ thống đang chạy. Đơn 8812 đã có OrderCreated, sắp phát OrderPaid và OrderShipped. Điều gì có thể xảy ra?',
    options: [
      {
        text: 'Không sao: Kafka tự chuyển các message cũ của đơn sang partition mới tương ứng',
        why: 'Kafka không di chuyển dữ liệu đã ghi. Message cũ nằm nguyên ở partition cũ, chỉ message mới được hash theo số partition mới.',
      },
      {
        text: 'Producer bị từ chối ghi cho tới khi consumer group rebalance xong',
        why: 'Producer chỉ cần metadata mới rồi ghi tiếp; rebalance của consumer không chặn producer.',
      },
      {
        text: 'Không sao: Kafka đảm bảo thứ tự theo key trên toàn topic',
        why: 'Kafka chỉ đảm bảo thứ tự trong một partition. Thứ tự "theo key" chỉ đúng khi key luôn rơi vào cùng partition.',
      },
      {
        text: 'OrderPaid có thể vào partition khác OrderCreated, và được consumer khác xử lý trước',
        correct: true,
        why: 'Partition = murmur2(key) % N; đổi N từ 6 sang 12 làm khoảng một nửa số key đổi partition. Hai sự kiện của cùng đơn nằm ở hai partition nên không còn thứ tự.',
      },
    ],
  },
  {
    id: 'async.cdc-slot-wal-disk',
    phase: 'async',
    lesson: 'cdc',
    kind: 'debug',
    prompt:
      'Sáng thứ Hai, đĩa của Postgres primary lên 93% dù dữ liệu bảng gần như không tăng. Kafka Connect (Debezium) chết từ tối thứ Sáu và chưa ai bật lại. Nguyên nhân hợp lý nhất?',
    code: `SELECT slot_name, active,
  pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), confirmed_flush_lsn)) AS retained
FROM pg_replication_slots;

   slot_name   | active | retained
---------------+--------+----------
 debezium_shop | f      | 180 GB`,
    options: [
      {
        text: 'Replication slot không có ai đọc nên Postgres phải giữ toàn bộ WAL kể từ LSN đã xác nhận cuối cùng',
        correct: true,
        why: 'Slot hứa giữ WAL cho tới khi consumer xác nhận. Bật lại connector để đọc bù; nếu đĩa sắp đầy thì drop slot và snapshot lại. Về lâu dài đặt max_slot_wal_keep_size và cảnh báo theo retained WAL.',
      },
      {
        text: 'Bảng phình vì MVCC: Debezium giữ một transaction mở nên VACUUM không dọn được dead tuple',
        why: 'Connector đã chết thì không giữ transaction nào. Con số 180 GB nằm ở cột retained WAL của slot, không phải ở kích thước bảng.',
      },
      {
        text: 'Topic Kafka đầy nên Postgres phải giữ các thay đổi chờ Kafka nhận',
        why: 'Postgres không biết gì về Kafka; nó chỉ giữ WAL vì slot chưa được xác nhận tiến lên.',
      },
      {
        text: 'WAL bị dọn quá sớm, cần tăng wal_keep_size để Debezium đọc bù được',
        why: 'Ngược lại: WAL đang không được dọn. Tăng wal_keep_size chỉ giữ thêm WAL và làm đĩa đầy nhanh hơn.',
      },
    ],
  },
  {
    id: 'async.saga-external-psp',
    phase: 'async',
    lesson: 'saga',
    kind: 'tradeoff',
    prompt:
      'Đặt hàng gồm 3 bước ở 3 nơi: tạo đơn (Order DB), giữ kho (Inventory DB), trừ tiền qua cổng thanh toán bên ngoài (PSP, REST API). Yêu cầu: bước trừ tiền lỗi thì kho phải được trả lại và đơn bị huỷ. Chọn cách nào?',
    options: [
      {
        text: '2PC (XA transaction) trải qua cả Order DB, Inventory DB và PSP',
        why: 'PSP không hỗ trợ PREPARE/COMMIT. Kể cả nếu có, khoá kho bị giữ suốt cuộc gọi PSP chậm và kẹt hẳn khi coordinator chết.',
      },
      {
        text: 'Gộp Order và Inventory về chung một database để dùng một transaction',
        why: 'Phá ranh giới giữa các service mà vẫn không bao được PSP, vì gọi API bên ngoài không nằm trong transaction DB.',
      },
      {
        text: 'Saga có orchestrator: mỗi bước là transaction cục bộ, PSP lỗi thì chạy inventory.release rồi order.cancel',
        correct: true,
        why: 'Mỗi bước commit cục bộ và có bước bù chạy ngược thứ tự. Trạng thái saga được lưu bền nên orchestrator chết vẫn chạy tiếp được; lệnh bù phải idempotent.',
      },
      {
        text: 'Gọi tuần tự 3 API trong request; lỗi thì ghi log để vận hành xử lý tay',
        why: 'App sập giữa chừng là mất dấu đơn nào đang dở, không có gì tự hồi phục; xử lý tay không chịu được khi có hàng nghìn đơn lỗi.',
      },
    ],
  },

  /* ================= data-scale: Dữ liệu quy mô lớn ================= */
  {
    id: 'data-scale.orders-shard-key',
    phase: 'data-scale',
    lesson: 'sharding',
    kind: 'open',
    prompt: 'Chọn shard key cho bảng đơn hàng thế nào để tránh hot shard?',
    answer:
      'Shard key phải khớp truy vấn chính và có nhiều giá trị phân bố đều. Với đơn hàng, truy vấn phổ biến nhất là "đơn của user X", nên hash(user_id) hợp lý: đơn của một user nằm cùng shard, còn tải chia đều vì có hàng triệu user. Tránh range theo created_at hay order_id tăng dần vì mọi ghi mới dồn vào shard cuối, và tránh key ít giá trị như country hay status. Nếu có một seller hoặc tenant khổng lồ, dùng key ghép (seller_id, bucket) hoặc bảng directory để tách họ ra shard riêng. Truy vấn theo chiều khác (đơn của seller, theo trạng thái) thì dựng bảng hoặc index phụ chia theo key đó, thay vì scatter-gather mọi shard.',
    points: [
      'Shard key khớp truy vấn thường xuyên nhất',
      'hash(user_id): phân đều, đơn một user nằm cùng shard',
      'Tránh key tăng dần hoặc ít giá trị (created_at, status)',
      'Tenant lớn: key ghép thêm bucket hoặc directory riêng',
      'Truy vấn chiều khác dùng bảng/index phụ, tránh scatter-gather',
    ],
  },
  {
    id: 'data-scale.mod-n-vs-consistent-hashing',
    phase: 'data-scale',
    lesson: 'consistent-hashing',
    kind: 'open',
    prompt: 'Thêm một node vào cụm cache: hash mod N và consistent hashing khác nhau bao nhiêu key phải di chuyển?',
    answer:
      'Với hash mod N, đổi N từ 3 lên 4 thì một key chỉ giữ chỗ khi h mod 3 = h mod 4, tức khoảng 1/4 số key; khoảng 75% key phải chuyển (tổng quát N/(N+1)), cache gần như bị xoá sạch và DB lãnh toàn bộ miss. Với consistent hashing, node và key cùng nằm trên vòng hash, key thuộc node đầu tiên theo chiều kim đồng hồ; thêm node chỉ lấy đi cung ngay trước nó, nên chỉ khoảng 1/(N+1) key (25% khi lên 4 node) di chuyển và tất cả đều sang node mới. Khi một node chết, chỉ key của node đó chuyển sang node kế tiếp. Virtual node (mỗi node 100-200 điểm trên vòng) giúp tải đều và chia phần của node chết cho nhiều node thay vì dồn vào một.',
    points: [
      'mod N: từ 3 lên 4 node, khoảng 75% key đổi chỗ',
      'Consistent hashing: chỉ khoảng 1/(N+1) key di chuyển',
      'Key di chuyển đều sang node mới thêm',
      'Node chết: chỉ key của nó chuyển sang node kế',
      'Virtual node để phân tải đều',
    ],
  },
  {
    id: 'data-scale.lsm-vs-btree',
    phase: 'data-scale',
    lesson: 'lsm-tree',
    kind: 'open',
    prompt: 'LSM-tree và B-tree đánh đổi gì giữa tốc độ ghi, tốc độ đọc và dung lượng?',
    answer:
      'LSM-tree ghi vào WAL rồi memtable trong RAM, đầy thì flush thành SSTable bất biến, nên mọi ghi là ghi tuần tự và rất nhanh (Cassandra, RocksDB). Cái giá ở phía đọc: một key có thể nằm ở memtable và nhiều SSTable, nên cần bloom filter để bỏ qua file không chứa key và compaction để gộp file; đọc vẫn chậm hơn và độ trễ đuôi kém ổn định. Compaction ghi lại dữ liệu nhiều lần (write amplification) và tốn I/O nền; bản cũ và tombstone chiếm chỗ tới khi được compact, bù lại SSTable nén tốt. B-tree cập nhật tại chỗ trên page 4-16 KB: đọc một key chỉ tốn vài page theo chiều cao cây, ổn định, nhưng mỗi ghi ngẫu nhiên phải ghi cả page cộng WAL. Chọn LSM cho tải ghi nhiều (log, metrics, IoT), B-tree cho tải đọc nhiều, cần truy vấn khoảng và giao dịch.',
    points: [
      'LSM: WAL + memtable, flush SSTable, ghi tuần tự nhanh',
      'Đọc LSM qua nhiều tầng, cần bloom filter',
      'Compaction gây write amplification, tombstone chiếm chỗ',
      'B-tree: cập nhật tại chỗ, đọc ổn định, ghi ngẫu nhiên',
      'LSM cho ghi nhiều, B-tree cho đọc nhiều',
    ],
  },
  {
    id: 'data-scale.query-driven-modeling',
    phase: 'data-scale',
    lesson: 'nosql-modeling',
    kind: 'open',
    prompt: 'Thiết kế bảng Cassandra/DynamoDB "theo truy vấn" nghĩa là gì? Khác thiết kế chuẩn hoá ở đâu?',
    answer:
      'Thiết kế chuẩn hoá bắt đầu từ thực thể, mỗi dữ kiện lưu một chỗ, rồi dùng JOIN và index để trả lời cả những truy vấn chưa nghĩ tới. Cassandra/DynamoDB không có JOIN và chỉ truy vấn hiệu quả theo khoá, nên phải liệt kê truy vấn trước rồi làm mỗi truy vấn một bảng: partition key chọn node chứa dữ liệu, clustering key chọn thứ tự trong partition. Ví dụ "10 đơn mới nhất của user" là bảng orders_by_user với partition user_id, clustering created_at DESC, đọc một partition và dừng ở 10 dòng. Hệ quả là dữ liệu bị chép (denormalize) sang nhiều bảng, ứng dụng ghi nhiều nơi và chấp nhận lệch tạm thời; thêm truy vấn mới thường nghĩa là thêm bảng và backfill. Cần tránh partition quá lớn hoặc nóng, ví dụ thêm bucket thời gian vào partition key.',
    points: [
      'Liệt kê truy vấn trước, mỗi truy vấn một bảng',
      'Partition key chọn node, clustering key chọn thứ tự',
      'Không JOIN nên denormalize, chép dữ liệu sang nhiều bảng',
      'Truy vấn mới cần bảng mới và backfill',
      'Chuẩn hoá: lưu một chỗ, JOIN cho truy vấn bất kỳ',
    ],
  },
  {
    id: 'data-scale.hot-tenant-shard-key',
    phase: 'data-scale',
    lesson: 'sharding',
    kind: 'tradeoff',
    prompt:
      'SaaS bán hàng đa tenant có 5.000 shop, chạy trên 8 shard. Truy vấn chính là "đơn của một shop, mới nhất trước". Một shop lớn chiếm 35% tổng số đơn. Chọn shard key thế nào?',
    options: [
      {
        text: 'hash(shop_id): mọi đơn của một shop nằm trên một shard, truy vấn chính chỉ chạm một shard',
        why: 'Truy vấn thì gọn, nhưng shard chứa shop lớn gánh ít nhất 35% tải trong khi mức đều chỉ là 12,5%: đúng kiểu hot shard.',
      },
      {
        text: 'Range theo created_at để đơn mới nhất luôn nằm cùng chỗ',
        why: 'Mọi ghi mới dồn vào shard chứa khoảng thời gian hiện tại, các shard khác ngồi chơi.',
      },
      {
        text: 'hash(order_id): tải chia đều tuyệt đối giữa 8 shard',
        why: 'Tải đều nhưng "đơn của shop X" phải scatter-gather cả 8 shard cho mọi shop, kể cả 4.999 shop nhỏ.',
      },
      {
        text: 'hash(shop_id) cho shop thường; shop lớn dùng key ghép (shop_id, order_id % 8) hoặc directory đưa sang shard riêng',
        correct: true,
        why: 'Shop nhỏ vẫn chỉ chạm một shard, còn tải của shop lớn được rải ra; chỉ truy vấn của riêng shop lớn phải gộp nhiều bucket.',
      },
    ],
  },
  {
    id: 'data-scale.add-node-keys-moved',
    phase: 'data-scale',
    lesson: 'consistent-hashing',
    kind: 'predict',
    prompt:
      'Cụm cache có 10 triệu key phân trên 4 node. Thêm node thứ 5. Ước lượng số key phải đổi node với (1) hash(key) mod N và (2) consistent hashing có virtual node.',
    options: [
      {
        text: '(1) khoảng 2 triệu, (2) khoảng 2 triệu: cả hai chỉ chuyển phần dành cho node mới',
        why: 'Với mod N, key chỉ giữ chỗ khi h mod 4 = h mod 5, tức h mod 20 thuộc {0, 1, 2, 3}: chỉ 20% giữ chỗ, không phải 80%.',
      },
      {
        text: '(1) khoảng 8 triệu, (2) khoảng 2 triệu',
        correct: true,
        why: 'mod N làm khoảng 80% key đổi chỗ (cache gần như trống). Consistent hashing chỉ chuyển khoảng 1/5 số key, và tất cả đều sang node mới.',
      },
      {
        text: '(1) khoảng 2,5 triệu (1/4 số key), (2) gần như 0 vì virtual node hấp thụ thay đổi',
        why: 'Node mới phải nhận phần của nó, nên consistent hashing vẫn chuyển khoảng 1/5 key. Virtual node chỉ làm phần chuyển đó được lấy đều từ mọi node cũ.',
      },
      {
        text: '(1) và (2) đều khoảng 8 triệu, nhưng consistent hashing chuyển từ từ nên không gây miss',
        why: 'Consistent hashing giảm hẳn số key phải chuyển chứ không chỉ làm chậm việc chuyển.',
      },
    ],
  },
  {
    id: 'data-scale.cassandra-tombstones',
    phase: 'data-scale',
    lesson: 'lsm-tree',
    kind: 'debug',
    prompt:
      'Team dùng một bảng Cassandra làm hàng đợi: worker đọc job trong partition queue_id = "emails" rồi DELETE sau khi xử lý. Sau vài ngày, lệnh lấy job tiếp theo chậm dần từ 2 ms lên 800 ms dù bảng chỉ còn vài chục job. Log:',
    code: `WARN ReadCommandVerbHandler - Read 12 live rows and 186403 tombstone cells
     for query SELECT * FROM jobs WHERE queue_id = 'emails' LIMIT 20
     (see tombstone_warn_threshold)`,
    options: [
      {
        text: 'DELETE chỉ ghi tombstone; mỗi lần đọc phải quét qua chúng cho tới khi compaction dọn sau gc_grace_seconds. Đừng dùng Cassandra làm queue, hoặc chia partition theo bucket thời gian',
        correct: true,
        why: 'Trong LSM, xoá cũng là một lần ghi. Một partition liên tục bị xoá đầu hàng tích tụ hàng trăm nghìn tombstone; chia theo bucket thì bỏ được cả partition cũ thay vì đọc qua nó.',
      },
      {
        text: 'Bloom filter bị tắt nên mỗi lần đọc phải mở mọi SSTable',
        why: 'Bloom filter giúp bỏ qua file khi key không tồn tại. Ở đây partition có thật trong nhiều file, và log chỉ rõ chi phí nằm ở tombstone.',
      },
      {
        text: 'Memtable quá nhỏ, tăng memtable để dữ liệu đọc được từ RAM',
        why: 'Tombstone vẫn phải được đọc và so khớp dù nằm ở RAM hay SSTable; memtable lớn hơn không làm chúng biến mất.',
      },
      {
        text: 'Partition quá nặng về dung lượng, thêm node để chia tải',
        why: 'Chỉ có 12 dòng sống. Một partition luôn nằm trọn trên cùng nhóm replica nên thêm node không giúp.',
      },
    ],
  },
  {
    id: 'data-scale.cassandra-new-query',
    phase: 'data-scale',
    lesson: 'nosql-modeling',
    kind: 'tradeoff',
    prompt:
      'Bảng Cassandra dưới đây phục vụ trang "đơn của tôi". Yêu cầu mới: trang quản trị của mỗi shop cần "các đơn đang chờ xử lý của shop, mới nhất trước". Làm thế nào?',
    code: `CREATE TABLE orders_by_user (
  user_id uuid, created_at timestamp, order_id uuid,
  shop_id uuid, status text, total bigint,
  PRIMARY KEY ((user_id), created_at)
) WITH CLUSTERING ORDER BY (created_at DESC);`,
    options: [
      {
        text: "SELECT ... WHERE shop_id = ? AND status = 'pending' ALLOW FILTERING",
        why: 'Không có partition key nên Cassandra quét mọi partition trên mọi node rồi lọc; chậm dần theo lượng dữ liệu và dễ timeout.',
      },
      {
        text: 'Tạo secondary index trên cột status',
        why: 'Index cục bộ trên từng node nên truy vấn vẫn hỏi mọi node; status chỉ vài giá trị nên mỗi mục index chứa hàng triệu dòng.',
      },
      {
        text: 'Bảng mới orders_by_shop_status, PRIMARY KEY ((shop_id, status), created_at, order_id); ghi đơn vào cả hai bảng',
        correct: true,
        why: 'Đúng kiểu mỗi truy vấn một bảng: đọc đúng một partition đã sắp sẵn. Cái giá là ghi hai nơi và khi đổi trạng thái phải xoá dòng cũ, thêm dòng mới.',
      },
      {
        text: 'Bảng mới partition theo status: PRIMARY KEY ((status), created_at)',
        why: 'Chỉ có vài partition khổng lồ; "pending" của mọi shop dồn vào một partition, trở thành hot partition trên một nhóm replica.',
      },
    ],
  },

  /* ================= distributed: Hệ phân tán ================= */
  {
    id: 'distributed.partition-cp-or-ap',
    phase: 'distributed',
    lesson: 'cap-consistency',
    kind: 'open',
    prompt: 'Khi mạng bị chia cắt, hệ thống của bạn chọn nhất quán hay sẵn sàng? Vì sao?',
    answer:
      'Khi có partition, node không liên lạc được với đa số chỉ có hai lựa chọn: từ chối request để giữ nhất quán (CP), hoặc vẫn trả lời bằng dữ liệu có thể cũ và nhận ghi có thể xung đột (AP). Chọn theo nghiệp vụ, thậm chí theo từng chức năng: số dư ví, tồn kho, đặt ghế chọn CP vì đọc cũ dẫn tới trừ tiền hai lần hay bán quá; giỏ hàng, lượt like, feed chọn AP vì sai lệch tạm thời rẻ hơn báo lỗi cho người dùng. Với quorum N=3, W=2, R=2, phía thiểu số không đủ quorum nên từ chối cả ghi lẫn đọc, phía đa số vẫn chạy. Điều kiện quorum giao nhau một mình chưa bảo đảm linearizability: còn cần giao thức version, concurrent write và read repair phù hợp. Khi không có partition vẫn phải đánh đổi độ trễ lấy nhất quán (PACELC): chờ nhiều replica xác nhận thì chậm hơn.',
    points: [
      'Partition: từ chối (CP) hoặc trả dữ liệu có thể cũ (AP)',
      'Chọn theo nghiệp vụ: tiền, tồn kho CP; like, feed AP',
      'W + R > N: phía thiểu số mất quorum, bị từ chối',
      'PACELC: không partition vẫn đổi độ trễ lấy nhất quán',
    ],
  },
  {
    id: 'distributed.2pc-blocking',
    phase: 'distributed',
    lesson: 'two-phase-commit',
    kind: 'open',
    prompt: 'Two-phase commit bị kẹt khi nào?',
    answer:
      '2PC bị kẹt khi coordinator chết sau khi các participant đã bỏ phiếu YES ở pha PREPARE nhưng trước khi họ nhận được quyết định COMMIT hoặc ABORT. Participant đã hứa làm theo quyết định nên không được tự commit hay tự abort: coordinator có thể đã ghi COMMIT vào log và gửi cho một bên khác. Trong lúc chờ, nó giữ nguyên khoá trên các dòng liên quan, mọi request khác đụng vào các dòng đó bị chặn cho tới khi coordinator khởi động lại, đọc log và gửi lại quyết định. Hỏi các participant khác chỉ giúp được khi có bên đã nhận quyết định hoặc đã vote NO; nếu tất cả đều YES và chưa ai nhận gì thì không ai biết. Cách giảm rủi ro là chạy coordinator trên một nhóm đồng thuận (Raft/Paxos) để quyết định không mất theo một máy.',
    points: [
      'Coordinator chết sau khi participant đã vote YES',
      'Participant đã prepare không được tự commit hay abort',
      'Khoá bị giữ, request khác bị chặn',
      'Chỉ hết kẹt khi coordinator đọc log, gửi lại quyết định',
      'Giảm rủi ro: coordinator chạy trên nhóm Raft/Paxos',
    ],
  },
  {
    id: 'distributed.raft-one-leader-per-term',
    phase: 'distributed',
    lesson: 'raft',
    kind: 'open',
    prompt: 'Raft đảm bảo chỉ có một leader trong một term bằng cách nào?',
    answer:
      'Mỗi node chỉ bỏ tối đa một phiếu trong một term và lưu votedFor xuống đĩa trước khi trả lời, nên khởi động lại cũng không bầu lần hai. Candidate cần đa số phiếu (3/5), mà hai đa số bất kỳ luôn có ít nhất một node chung, nên hai candidate không thể cùng thắng một term. Nếu phiếu bị chia và không ai đủ đa số, election timeout ngẫu nhiên (ví dụ 150-300 ms) khiến một node ứng cử term mới trước các node khác và thường thắng. Leader cũ bị tách mạng có thể vẫn tưởng mình là leader nhưng là leader của term cũ: nó không commit được gì vì thiếu đa số, và lùi về follower ngay khi thấy term cao hơn. Ngoài ra node chỉ bầu cho candidate có log ít nhất mới bằng mình, nên leader mới luôn có đủ các entry đã commit.',
    points: [
      'Mỗi node một phiếu mỗi term, votedFor lưu xuống đĩa',
      'Cần đa số; hai đa số luôn giao nhau',
      'Election timeout ngẫu nhiên tránh chia phiếu mãi',
      'Leader cũ thấy term cao hơn thì lùi về follower',
      'Chỉ bầu candidate có log mới bằng hoặc hơn mình',
    ],
  },
  {
    id: 'distributed.redis-lock-fencing',
    phase: 'distributed',
    lesson: 'distributed-lock',
    kind: 'open',
    prompt: 'Vì sao khoá Redis có TTL vẫn có thể bị hai tiến trình cùng giữ? Fencing token giải quyết ra sao?',
    answer:
      'TTL là bắt buộc để khoá không bị giữ mãi khi tiến trình chết, nhưng tiến trình đang giữ khoá có thể bị dừng lâu hơn TTL (GC stop-the-world, swap, VM bị tạm dừng, mạng chậm). Trong lúc đó Redis xoá khoá, tiến trình thứ hai lấy được khoá và ghi; tiến trình đầu tỉnh dậy vẫn tin mình giữ khoá và ghi đè. Kiểm tra lại khoá ngay trước khi ghi hay gia hạn bằng watchdog đều không đủ, vì pause có thể xảy ra đúng giữa lúc kiểm tra và lúc ghi. Fencing token là số tăng dần được cấp gắn nguyên tử với quyền sở hữu hiện tại (revision khi nhận lease ở authority bền, hoặc script kiểm owner rồi cấp token). Không SETNX rồi INCR rời: worker đã hết lease có thể tỉnh lại và nhận token lớn hơn chủ mới; failover authority cũng không được làm bộ đếm quay lui. mọi lần ghi gửi kèm token và storage từ chối token nhỏ hơn token lớn nhất đã thấy. Nhờ đó tiến trình cũ với token 33 bị từ chối sau khi tiến trình mới đã ghi với token 34.',
    points: [
      'Tiến trình bị pause (GC) lâu hơn TTL',
      'Khoá hết hạn, tiến trình khác lấy khoá và ghi',
      'Kiểm tra lại trước khi ghi vẫn không an toàn',
      'Fencing token tăng dần, cấp mỗi lần lấy khoá',
      'Storage từ chối ghi mang token cũ hơn',
    ],
  },
  {
    id: 'distributed.quorum-partition',
    phase: 'distributed',
    lesson: 'cap-consistency',
    kind: 'predict',
    prompt:
      'Cụm 3 replica A, B, C cấu hình N=3, W=2, R=2, không bật sloppy quorum. Mạng chia cắt thành {A, B} | {C}. Client 1 kết nối vào A, client 2 kết nối vào C. Điều gì xảy ra?',
    options: [
      {
        text: 'Cả hai client ghi được; khi mạng nối lại thì bản có timestamp mới hơn thắng',
        why: 'Phía C chỉ liên lạc được 1 replica, không đủ W=2 nên ghi qua C không thể thành công.',
      },
      {
        text: 'Ghi và đọc qua A thành công; ghi và đọc qua C trả lỗi hoặc timeout',
        correct: true,
        why: '{A, B} vẫn đủ 2 replica cho cả W và R. C chỉ có chính nó nên không đạt quorum: hệ thống chọn nhất quán, hy sinh sẵn sàng ở phía thiểu số.',
      },
      {
        text: 'Cả hai bị từ chối vì mất một replica thì không còn đủ N=3',
        why: 'Quorum cần W=2 và R=2 chứ không cần cả N=3; phía {A, B} vẫn đủ.',
      },
      {
        text: 'Ghi qua C thành công, nhưng đọc qua C có thể trả giá trị cũ',
        why: 'Đó là hành vi của W=1 hoặc sloppy quorum (ghi tạm vào node khác). Với W=2 nghiêm ngặt, C không ghi được gì.',
      },
    ],
  },
  {
    id: 'distributed.2pc-participant-timeout',
    phase: 'distributed',
    lesson: 'two-phase-commit',
    kind: 'predict',
    prompt:
      '2PC giữa 3 database. P1 đã trả lời PREPARE: YES và đang giữ khoá. Sau đó coordinator im lặng; P1 chờ 30 giây không thấy COMMIT hay ABORT. P1 nên làm gì?',
    options: [
      {
        text: 'Giữ khoá và chờ: hỏi P2, P3 xem có ai biết quyết định; không ai biết thì chờ coordinator khởi động lại đọc log',
        correct: true,
        why: 'Đã vote YES là đã hứa. Chỉ khi biết chắc quyết định (từ coordinator, hoặc từ một bên đã nhận quyết định hay đã vote NO) P1 mới được commit hoặc abort. Đây chính là điểm blocking của 2PC.',
      },
      {
        text: 'Tự ABORT sau timeout để thả khoá cho request khác',
        why: 'Coordinator có thể đã ghi COMMIT vào log và gửi cho P2; P1 tự abort thì một bên commit, một bên rollback, giao dịch không còn nguyên tử.',
      },
      {
        text: 'Tự COMMIT vì mình đã vote YES nên kết quả chắc chắn là COMMIT',
        why: 'P1 không biết các bên khác vote gì; chỉ cần một bên vote NO hoặc coordinator hết giờ chờ phiếu là quyết định thành ABORT.',
      },
      {
        text: 'Rollback phần việc của mình rồi PREPARE lại khi coordinator quay về',
        why: 'Rollback chính là tự abort, với cùng rủi ro mất nguyên tử nếu quyết định thật là COMMIT.',
      },
    ],
  },
  {
    id: 'distributed.lock-gc-pause',
    phase: 'distributed',
    lesson: 'distributed-lock',
    kind: 'debug',
    prompt:
      'Job xuất hoá đơn dùng khoá Redis SET NX PX 10000 để chỉ một worker chạy. Sáng nay khách nhận 2 email cho cùng hoá đơn và file PDF bị ghi đè. Log:',
    code: `10:00:00.000 W1 SET lock:invoice NX PX 10000 -> OK
10:00:02.100 W1 GC pause start
10:00:10.000 [redis] lock:invoice expired
10:00:10.050 W2 SET lock:invoice NX PX 10000 -> OK
10:00:11.300 W2 write invoice-881.pdf, send email
10:00:14.900 W1 GC pause end (12.8s)
10:00:15.000 W1 write invoice-881.pdf, send email`,
    options: [
      {
        text: 'Tăng TTL lên 60 giây để dư thời gian cho GC',
        why: 'Chỉ đẩy ngưỡng xa hơn: swap hay VM bị tạm dừng vẫn có thể dài hơn 60 giây, và khi worker chết thật thì job phải chờ cả phút.',
      },
      {
        text: 'W1 GET lock:invoice ngay trước khi ghi để chắc mình còn giữ khoá',
        why: 'Pause có thể xảy ra ngay sau lần kiểm tra và trước lần ghi; kiểm tra rồi hành động vẫn là hai bước tách rời.',
      },
      {
        text: 'Thêm watchdog gia hạn khoá mỗi 3 giây',
        why: 'GC stop-the-world dừng cả thread watchdog, nên khoá vẫn hết hạn đúng lúc W1 đang dừng.',
      },
      {
        text: 'Cấp fencing token tăng dần khi lấy khoá; storage chỉ nhận ghi có token lớn hơn token đã thấy, và gửi email khử trùng theo invoice id',
        correct: true,
        why: 'Bên nhận ghi mới là nơi chặn được lần ghi muộn: W2 ghi với token 34 thì lần ghi token 33 của W1 bị từ chối, bất kể W1 dừng bao lâu.',
      },
    ],
  },
  {
    id: 'distributed.cart-concurrent-writes',
    phase: 'distributed',
    lesson: 'clocks-ordering',
    kind: 'tradeoff',
    prompt:
      'Giỏ hàng lưu trên kho multi-leader. Laptop thêm "áo" qua replica A, điện thoại thêm "mũ" qua replica B gần như cùng lúc, chưa bên nào thấy ghi của bên kia. Đồng hồ máy A nhanh 2 giây. Cách giải quyết xung đột nào giữ được cả hai món?',
    options: [
      {
        text: 'Last-write-wins theo timestamp của server',
        why: 'LWW giữ một bản và vứt bản kia; lệch đồng hồ còn làm bản "mới hơn" theo timestamp có thể là bản ghi trước.',
      },
      {
        text: 'Siết đồng bộ NTP rồi dùng last-write-wins',
        why: 'NTP vẫn lệch vài ms tới vài trăm ms; quan trọng hơn, hai ghi đồng thời thật thì LWW vẫn bỏ một bản.',
      },
      {
        text: 'Vector clock phát hiện hai bản là đồng thời, giữ cả hai làm siblings rồi gộp (hợp tập hợp)',
        correct: true,
        why: 'Không bản nào happened-before bản kia nên vector clock nhận ra xung đột thay vì tự chọn; gộp theo nghiệp vụ giỏ hàng cho {áo, mũ}. Cái giá là metadata lớn dần và client phải tự gộp.',
      },
      {
        text: 'Lamport clock: bản có số Lamport lớn hơn thắng',
        why: 'Lamport cho một thứ tự toàn phần nhưng không phân biệt được "đồng thời" với "xảy ra sau", nên vẫn vứt một món.',
      },
    ],
  },

  /* ================= platform: Nền tảng & SLO ================= */
  {
    id: 'platform.alert-without-noise',
    phase: 'platform',
    lesson: 'slo-alerting',
    kind: 'open',
    prompt: 'Đặt cảnh báo thế nào để không bị báo động giả liên tục?',
    answer:
      'Cảnh báo theo triệu chứng người dùng thấy (SLI: tỉ lệ lỗi, p99 latency) thay vì theo nguyên nhân như CPU 90%, và chỉ page khi cần người hành động ngay. Thay ngưỡng cứng kiểu "lỗi > 1% trong 1 phút" bằng burn rate của error budget trên nhiều cửa sổ: page khi cả cửa sổ 1h và 5m vượt 14.4× (tiêu 2% budget trong 1 giờ), mở ticket khi cả 6h và 30m vượt 6×. Cửa sổ dài lọc các đợt lỗi thoáng qua, cửa sổ ngắn giúp alert tắt nhanh khi sự cố đã hết. Một alert tốt cân bằng precision, recall, thời gian phát hiện và thời gian reset; alert nào kêu mà không ai cần làm gì thì xoá hoặc hạ xuống ticket, và mỗi alert gắn một runbook.',
    points: [
      'Alert theo triệu chứng (SLI), không theo CPU',
      'Dùng burn rate của error budget thay ngưỡng cứng',
      'Nhiều cửa sổ: page khi 1h và 5m cùng > 14.4×',
      'Cửa sổ ngắn giúp alert tự tắt nhanh',
      'Không cần hành động thì hạ thành ticket hoặc xoá',
    ],
  },
  {
    id: 'platform.slo-error-budget',
    phase: 'platform',
    lesson: 'slo-alerting',
    kind: 'open',
    prompt: 'SLO 99.9% cho phép bao nhiêu phút lỗi mỗi tháng? Error budget dùng để quyết định việc gì?',
    answer:
      '99.9% nghĩa là được phép 0.1% không tốt: 30 ngày × 24 × 60 = 43.200 phút, nhân 0.1% là khoảng 43 phút mỗi tháng (99.99% chỉ còn khoảng 4,3 phút). Nếu đo theo request thì budget là 0.1% số request, ví dụ 1 tỉ request/tháng thì được 1 triệu request lỗi. Error budget là công cụ ra quyết định giữa tốc độ và độ ổn định: còn budget thì team được deploy nhanh, thử nghiệm, chấp nhận rủi ro; budget gần hết hoặc âm thì đóng băng tính năng, chỉ deploy bản sửa lỗi và dồn sức cho độ tin cậy. Burn rate cho biết budget đang bị tiêu nhanh cỡ nào: burn 1× là hết đúng cuối kỳ, sập hoàn toàn (1000×) thì hết sau 43 phút.',
    points: [
      '43.200 phút × 0.1% ≈ 43 phút mỗi tháng',
      'Đo theo request: 0.1% số request được phép lỗi',
      'Còn budget: tiếp tục ra tính năng, chấp nhận rủi ro',
      'Hết budget: đóng băng tính năng, ưu tiên độ tin cậy',
    ],
  },
  {
    id: 'platform.gateway-vs-mesh',
    phase: 'platform',
    lesson: 'api-gateway',
    kind: 'open',
    prompt: 'API gateway và service mesh khác nhau thế nào? Mỗi cái lo việc gì?',
    answer:
      'API gateway đứng ở biên và xử lý traffic north-south từ client bên ngoài: kết thúc TLS, xác thực JWT, rate limit theo user hoặc API key, định tuyến theo path, canary, gộp response cho từng loại client (BFF). Service mesh xử lý traffic east-west giữa các service nội bộ: mỗi pod có một sidecar (Envoy) chặn mọi traffic để thêm mTLS, retry, timeout, outlier detection, chia traffic và metrics, trace mà không sửa code, cấu hình đẩy xuống từ control plane (istiod). Gateway là một tầng tập trung; mesh là proxy phân tán ở mọi lời gọi nên mỗi lời gọi đi qua thêm hai proxy và mỗi pod tốn thêm RAM. Hai thứ bổ sung nhau: hệ thống vừa có client bên ngoài vừa có hàng chục service nhiều ngôn ngữ thường dùng cả hai.',
    points: [
      'Gateway: ở biên, traffic north-south từ client ngoài',
      'Gateway lo TLS, xác thực JWT, rate limit, routing',
      'Mesh: east-west, sidecar ở mọi pod',
      'Mesh lo mTLS, retry, timeout, quan sát mà không sửa code',
      'Hai thứ bổ sung nhau, thường dùng cả hai',
    ],
  },
  {
    id: 'platform.mtls-vs-tls',
    phase: 'platform',
    lesson: 'mtls',
    kind: 'open',
    prompt: 'mTLS giữa các service giải quyết vấn đề gì mà TLS thông thường không giải quyết?',
    answer:
      'TLS thường chỉ cho client xác thực server và mã hoá đường truyền; server không biết ai đang gọi, phải dựa vào IP hay token ở tầng ứng dụng. Với mTLS, server gửi CertificateRequest, client phải trình chứng chỉ do CA nội bộ cấp và ký CertificateVerify bằng private key, nên server biết chắc danh tính của service gọi (ví dụ SAN spiffe://cluster/ns/shop/sa/orders). Nhờ đó có thể áp chính sách "chỉ orders được gọi payments /charge" theo kiểu zero trust, không tin một request chỉ vì nó đến từ mạng nội bộ. Chứng chỉ ngắn hạn (vài giờ tới 24 giờ) và tự xoay vòng, nên lộ cert cũng chỉ dùng được trong thời gian ngắn. mTLS chỉ xác thực danh tính; phân quyền vẫn cần policy dựa trên danh tính đó.',
    points: [
      'TLS thường chỉ xác thực server',
      'mTLS: client trình cert và ký CertificateVerify',
      'Server lấy danh tính service từ SAN của cert',
      'Cho phép zero trust, phân quyền theo danh tính',
      'Cert ngắn hạn, tự xoay vòng',
    ],
  },
  {
    id: 'platform.burn-rate-budget-exhaustion',
    phase: 'platform',
    lesson: 'slo-alerting',
    kind: 'predict',
    prompt:
      'SLO availability 99.9% trong 30 ngày, đầu kỳ budget còn nguyên. Một bản deploy lỗi làm 2% request thất bại và không ai phát hiện. Nếu cứ để vậy, error budget của cả tháng hết sau bao lâu?',
    options: [
      {
        text: 'Khoảng 43 phút',
        why: '43 phút là khi hỏng 100% request (burn 1000×). Ở đây chỉ 2% request lỗi.',
      },
      {
        text: 'Khoảng 15 ngày',
        why: 'Đây là kết quả khi nhầm burn rate thành 2× (so 2% với 1%). Burn rate phải so với ngân sách 0.1%.',
      },
      {
        text: 'Khoảng 36 giờ',
        correct: true,
        why: 'Burn rate = 2% / 0.1% = 20×, nên budget 30 ngày hết sau 30 / 20 = 1,5 ngày. Alert fast burn 14.4× phải kêu trong vài phút.',
      },
      {
        text: 'Không hết, vì 98% request thành công vẫn là con số tốt',
        why: '98% thấp hơn nhiều so với mục tiêu 99.9%; mỗi giờ như vậy tiêu gần 3% budget của cả tháng.',
      },
    ],
  },
  {
    id: 'platform.noisy-threshold-alert',
    phase: 'platform',
    lesson: 'slo-alerting',
    kind: 'debug',
    prompt:
      'SLO 99.9%. Tuần qua alert dưới đây page on-call 25 lần, 22 lần tự hết sau 1-2 phút và không ai làm gì. Trong khi đó một sự cố 0,8% lỗi kéo dài 3 ngày lại không hề kêu. Sửa thế nào?',
    code: `- alert: HighErrorRate
  expr: |
    sum(rate(http_requests_total{code=~"5.."}[1m]))
      / sum(rate(http_requests_total[1m])) > 0.01
  for: 0m`,
    options: [
      {
        text: 'Chuyển sang burn rate nhiều cửa sổ: page khi 1h và 5m cùng > 14.4×, ticket khi 6h và 30m cùng > 6×',
        correct: true,
        why: 'Cửa sổ 1h lọc các đợt lỗi 1-2 phút, cửa sổ 6h bắt được lỗi rỉ rả 0,8% (burn 8×, ba ngày đốt khoảng 80% budget).',
      },
      {
        text: 'Tăng ngưỡng lên 5% để giảm số lần kêu',
        why: 'Bớt nhiễu nhưng càng bỏ sót lỗi rỉ rả; sự cố 0,8% vẫn im lặng.',
      },
      {
        text: 'Giữ biểu thức, thêm for: 10m',
        why: 'Giảm nhiễu nhưng sự cố lớn bị báo chậm thêm 10 phút, và 0,8% vẫn dưới ngưỡng 1% nên không bao giờ kêu.',
      },
      {
        text: 'Thêm alert CPU > 80% để phát hiện sớm hơn',
        why: 'CPU là nguyên nhân chứ không phải triệu chứng người dùng thấy; thêm alert theo nguyên nhân chỉ tăng nhiễu.',
      },
    ],
  },
  {
    id: 'platform.gateway-or-mesh-choice',
    phase: 'platform',
    lesson: 'service-mesh',
    kind: 'tradeoff',
    prompt:
      'Hệ thống có app mobile gọi vào và 30 service nội bộ viết bằng Go, Java, Node, Python. Yêu cầu: (1) kiểm JWT và rate limit theo user cho request từ app; (2) mã hoá, xác thực mọi lời gọi giữa các service, retry và timeout thống nhất mà không sửa code từng service. Kiến trúc nào hợp lý?',
    options: [
      {
        text: 'Chỉ API gateway, cấu hình nó lo luôn mTLS và retry giữa các service',
        why: 'Lời gọi service với service không đi qua gateway; ép mọi lời gọi nội bộ vòng qua gateway thì thêm hop và biến nó thành nút cổ chai.',
      },
      {
        text: 'Viết một thư viện chung lo JWT, mTLS, retry rồi nhúng vào cả 30 service',
        why: 'Phải duy trì 4 bản cho 4 ngôn ngữ và cập nhật đồng loạt 30 service; trái yêu cầu không sửa code.',
      },
      {
        text: 'Chỉ service mesh: sidecar ở mỗi pod tự kiểm JWT và rate limit theo user',
        why: 'Rate limit theo user cần một bộ đếm chung ở điểm vào; mỗi sidecar đếm riêng thì user được nhân hạn mức theo số pod.',
      },
      {
        text: 'API gateway ở biên cho (1), service mesh với sidecar cho (2)',
        correct: true,
        why: 'Gateway lo traffic north-south và các chính sách theo người dùng; mesh lo east-west đồng nhất cho mọi ngôn ngữ mà không sửa code.',
      },
    ],
  },
  {
    id: 'platform.mtls-missing-authz',
    phase: 'platform',
    lesson: 'mtls',
    kind: 'debug',
    prompt:
      'Mesh đã bật mTLS STRICT cho namespace shop. Kiểm tra bảo mật phát hiện service reporting (không liên quan gì tới thanh toán) vẫn gọi POST payments/charge thành công. Vì sao?',
    options: [
      {
        text: 'mTLS chưa hoạt động, traffic giữa hai pod vẫn là plaintext',
        why: 'STRICT từ chối mọi kết nối plaintext; reporting có sidecar và cert hợp lệ nên bắt tay mTLS thành công thật.',
      },
      {
        text: 'mTLS chỉ xác thực danh tính; thiếu AuthorizationPolicy chỉ cho phép danh tính (SAN) của orders gọi /charge',
        correct: true,
        why: 'Mọi service trong mesh đều có cert từ cùng CA nên đều qua được bước xác thực. Phân quyền theo danh tính là một lớp riêng phải cấu hình.',
      },
      {
        text: 'Cert của reporting đã hết hạn nhưng Envoy bỏ qua kiểm tra hạn',
        why: 'Cert hết hạn bị từ chối với alert certificate_expired; hơn nữa cert trong mesh tự xoay vòng.',
      },
      {
        text: 'Phải nâng lên TLS 1.3 vì TLS 1.2 không kiểm tra chứng chỉ client',
        why: 'TLS 1.2 cũng hỗ trợ xác thực client bằng chứng chỉ; phiên bản TLS không liên quan tới việc phân quyền.',
      },
    ],
  },

  /* ================= design: System design ================= */
  {
    id: 'design.url-shortener-estimate',
    phase: 'design',
    lesson: 'url-shortener',
    kind: 'open',
    prompt: 'Ước lượng QPS và dung lượng lưu trữ cho dịch vụ rút gọn link 100 triệu link/tháng.',
    answer:
      'Ghi: 100 triệu link chia cho khoảng 2,6 triệu giây mỗi tháng là xấp xỉ 40 link/giây, đỉnh nhân 2-3 thành khoảng 100/giây. Đọc giả sử gấp 100 lần ghi: khoảng 4.000 redirect/giây, đỉnh cỡ 10.000/giây, nên đường đọc phải có cache. Lưu 5 năm: 100 triệu × 12 × 5 = 6 tỉ link, mỗi bản ghi khoảng 500 byte (URL dài, mã, thời gian, chủ sở hữu) là khoảng 3 TB, chưa tính bản sao. Mã base62 dài 7 ký tự cho 62^7 ≈ 3,5 nghìn tỉ tổ hợp, dư cho 6 tỉ link. Mỗi ngày khoảng 350 triệu lượt đọc; cache 20% số đó với 500 byte mỗi mục cần cỡ 35 GB RAM, vừa một cụm Redis nhỏ.',
    points: [
      'Ghi ≈ 100 triệu / 2,6 triệu giây ≈ 40/giây',
      'Đọc gấp ~100 lần: ≈ 4.000 redirect/giây',
      '5 năm: 6 tỉ link × 500 B ≈ 3 TB',
      'Base62 7 ký tự ≈ 3,5 nghìn tỉ mã, đủ dùng',
      'Cache link nóng: vài chục GB RAM',
    ],
  },
  {
    id: 'design.feed-fanout-celebrity',
    phase: 'design',
    lesson: 'news-feed',
    kind: 'open',
    prompt: 'News feed: fan-out khi ghi hay khi đọc? Người có 10 triệu follower thì sao?',
    answer:
      'Fan-out khi ghi (push): khi đăng bài, worker chèn post id vào feed cache (Redis sorted set) của từng follower, nên đọc feed chỉ là một lệnh ZREVRANGE rất nhanh; cái giá là ghi khuếch đại theo số follower và tốn RAM cho cả người không mở app. Fan-out khi đọc (pull): bài chỉ lưu một chỗ, lúc đọc mới hỏi bài mới của từng người mình theo dõi rồi trộn; ghi rẻ nhưng đọc chậm khi theo dõi vài trăm người. Người có 10 triệu follower mà push thì một bài thành 10 triệu lệnh ghi, với 100 nghìn ghi/giây mất khoảng 100 giây và chặn hàng đợi của mọi bài khác. Giải pháp hybrid: user thường dùng push, tài khoản vượt ngưỡng (ví dụ 100.000 follower) thì không fan-out, lúc đọc feed mới kéo bài mới của các tài khoản đó rồi trộn vào. Có thể chỉ push cho follower còn hoạt động để giảm thêm chi phí.',
    points: [
      'Push: đọc nhanh, ghi khuếch đại theo số follower',
      'Pull: ghi rẻ, đọc phải gộp từ nhiều nguồn',
      '10 triệu follower push: ~100 giây, chặn hàng đợi',
      'Hybrid: tài khoản vượt ngưỡng thì kéo lúc đọc',
      'Chỉ push cho follower còn hoạt động',
    ],
  },
  {
    id: 'design.notification-dedup-spam',
    phase: 'design',
    lesson: 'notification-system',
    kind: 'open',
    prompt: 'Hệ thống thông báo đảm bảo không gửi trùng và không spam người dùng thế nào?',
    answer:
      'Sự kiện vào qua Kafka theo kiểu at-least-once: ghi inbox bền theo event id trước khi commit offset; router ghi trạng thái đã xử lý, notification và outbox trong cùng transaction. Không SETNX rồi bỏ event nếu key đã có, vì crash sau SETNX nhưng trước enqueue sẽ làm mất tin. Worker lưu trạng thái và truyền operation id cố định xuống provider nếu có hỗ trợ idempotency; kiểm tra sent không xoá được khe hở gửi thành công rồi crash trước khi ghi log. Collapse key chỉ gộp tin còn chờ, không bảo đảm chống trùng mọi tin đã giao. Retry có backoff/jitter và DLQ; tôn trọng tuỳ chọn kênh, giờ yên lặng, hạn mức theo user/loại và digest. Phải công bố khả năng tin trùng khi provider không có giao thức khử trùng phù hợp.',
    points: [
      'Inbox bền theo event id; router/outbox và trạng thái xử lý cùng transaction',
      'Log trạng thái notification, đã sent thì không gửi lại',
      'Retry có backoff + jitter, hết lượt vào DLQ',
      'Tôn trọng tuỳ chọn kênh, rate limit theo user',
      'Nêu rõ khe hở gửi/log và phạm vi idempotency của provider',
    ],
  },
  {
    id: 'design.request-journey',
    phase: 'design',
    lesson: 'request-journey',
    kind: 'open',
    prompt: 'Trình bày lại toàn bộ hành trình một request từ trình duyệt tới DB và quay về.',
    answer:
      'Trình duyệt tra DNS (cache trình duyệt, cache OS, rồi recursive resolver hỏi root, TLD, authoritative) để lấy IP, thường là IP của CDN hoặc load balancer. Nó mở kết nối TCP (SYN, SYN-ACK, ACK, mất 1 RTT, đi qua NAT của router nhà), bắt tay TLS (thêm 1 RTT với TLS 1.3) rồi ghi HTTP request vào send buffer của kernel. Load balancer hoặc Nginx kết thúc TLS và chọn một instance app; kernel phía server nhận frame, bóc lần lượt Ethernet, IP, TCP, đưa dữ liệu vào đúng socket, event loop gọi handler. Handler mượn kết nối từ connection pool, hỏi cache (Redis), trượt thì query DB (đi qua index, có thể đọc replica), rồi serialize JSON. Phản hồi đi ngược cùng đường, NAT dịch ngược, kernel client đánh thức tiến trình, trình duyệt parse và render; kết nối được giữ keep-alive cho request sau.',
    points: [
      'DNS: cache rồi resolver hỏi root, TLD, authoritative',
      'TCP 3 bước rồi TLS, khoảng 2 RTT trước request',
      'Load balancer kết thúc TLS, chọn instance',
      'App: connection pool, cache, query DB qua index',
      'Phản hồi đi ngược, giữ keep-alive cho request sau',
    ],
  },
  {
    id: 'design.rate-limiter-race',
    phase: 'design',
    lesson: 'rate-limiter-design',
    kind: 'debug',
    prompt:
      'Giới hạn 5 request/phút cho mỗi client. Nhiều gateway chạy đoạn code dưới đây trên cùng một Redis. Load test bắn song song thì client vượt giới hạn. Nguyên nhân và cách sửa?',
    code: `count = redis.GET(key) or 0
if count >= 5:
    return 429
redis.SET(key, count + 1, EX=60)
forward(request)`,
    options: [
      {
        text: 'Redis xử lý lệnh đa luồng nên GET có thể trả giá trị sai',
        why: 'Redis thực thi từng lệnh tuần tự và mỗi lệnh đều đúng; lỗi nằm ở chỗ GET và SET là hai lệnh tách rời.',
      },
      {
        text: 'Đồng hồ các gateway lệch nhau nên mỗi gateway thấy một cửa sổ khác',
        why: 'Thời hạn EX được tính trên đồng hồ của Redis, không phụ thuộc đồng hồ gateway.',
      },
      {
        text: 'Đọc, kiểm, ghi là ba bước tách rời: hai gateway cùng đọc 4 và cùng cho qua. Gộp thành một thao tác nguyên tử: INCR rồi so kết quả, hoặc script Lua',
        correct: true,
        why: 'INCR trả về giá trị sau khi tăng nên mỗi request nhận một số khác nhau; Lua cho phép gộp cả logic phức tạp hơn (sliding window, token bucket) trong một round trip.',
      },
      {
        text: 'Đổi SET thành SETNX để không ghi đè giá trị của gateway khác',
        why: 'SETNX chỉ ghi khi key chưa tồn tại: sau request đầu tiên counter kẹt ở 1 và không bao giờ chặn được ai.',
      },
    ],
  },
  {
    id: 'design.redirect-301-vs-302',
    phase: 'design',
    lesson: 'url-shortener',
    kind: 'tradeoff',
    prompt:
      'Dịch vụ rút gọn link bán gói phân tích: chủ link xem số click theo ngày và theo quốc gia, và có thể đổi đích của link. Redirect nên trả mã nào?',
    options: [
      {
        text: '302 (hoặc 307): mỗi lần bấm đều đi qua server, đếm được click và đổi đích được; tải đọc cao hơn thì bù bằng cache',
        correct: true,
        why: 'Trình duyệt không cache vĩnh viễn redirect tạm thời, nên mọi click đều tới server và được ghi nhận.',
      },
      {
        text: '301: trình duyệt cache redirect nên giảm mạnh tải cho server',
        why: 'Sau lần đầu trình duyệt tự chuyển mà không hỏi server: click bị đếm thiếu và đổi đích không có tác dụng với người đã bấm.',
      },
      {
        text: '200 kèm trang HTML có JavaScript chuyển trang, để chạy mã phân tích phía client',
        why: 'Thêm một lần tải và render trang, hỏng với client không chạy JavaScript (bot, app), và vẫn không chính xác hơn đếm ở server.',
      },
    ],
  },
  {
    id: 'design.payment-retry-new-key',
    phase: 'design',
    lesson: 'payment-system',
    kind: 'debug',
    prompt:
      'Gọi PSP authorize 1.250.000đ bị timeout sau 10 giây, code retry ngay. Đối soát cuối ngày thấy khách bị authorize hai lần cho cùng một đơn. Lỗi nằm ở đâu?',
    code: `try {
  psp.authorize(amount, { idempotencyKey: uuid() })
} catch (TimeoutError) {
  psp.authorize(amount, { idempotencyKey: uuid() })  // thử lại
}`,
    options: [
      {
        text: 'Timeout 10 giây quá ngắn; tăng lên 60 giây là hết trùng',
        why: 'Timeout luôn có thể xảy ra (mạng, PSP chậm); tăng thời gian chỉ làm hiếm hơn và giữ người dùng chờ lâu hơn.',
      },
      {
        text: 'Không bao giờ retry thanh toán; timeout thì báo khách thanh toán thất bại',
        why: 'Tiền có thể đã được authorize; báo thất bại khiến khách trả lại lần nữa. Đúng ra phải để trạng thái chưa rõ rồi hỏi lại PSP.',
      },
      {
        text: 'PSP có lỗi vì đã xử lý một request bị timeout; cần khiếu nại PSP',
        why: 'Timeout phía client không có nghĩa phía PSP thất bại; PSP xử lý xong nhưng phản hồi không về kịp là chuyện bình thường.',
      },
      {
        text: 'Mỗi lần gọi sinh khoá mới nên PSP coi là giao dịch mới; phải sinh khoá một lần, lưu cùng payment CREATED, rồi retry hoặc hỏi trạng thái bằng đúng khoá đó',
        correct: true,
        why: 'Idempotency key chỉ có tác dụng khi lần thử lại mang cùng khoá: PSP nhận ra request cũ và trả lại kết quả đã có thay vì authorize lần hai.',
      },
    ],
  },
  {
    id: 'design.geohash-cell-boundary',
    phase: 'design',
    lesson: 'proximity-service',
    kind: 'predict',
    prompt:
      'Tìm tài xế trong bán kính 500 m. Vị trí tài xế được đánh chỉ mục theo geohash 6 ký tự (ô khoảng 1,2 km × 0,6 km). Code chỉ lấy tài xế có cùng geohash 6 ký tự với khách. Khách đứng sát mép đông của ô; một tài xế rảnh đứng cách 80 m nhưng ở ô bên cạnh. Kết quả?',
    options: [
      {
        text: 'Tìm thấy, vì hai điểm gần nhau luôn có chung tiền tố geohash',
        why: 'Chiều ngược lại mới đúng: chung tiền tố thì gần nhau. Hai điểm sát nhau nhưng ở hai bên ranh giới ô có thể khác tiền tố hoàn toàn.',
      },
      {
        text: 'Không tìm thấy tài xế đó; phải lấy ô của khách cộng 8 ô lân cận rồi lọc theo khoảng cách thật',
        correct: true,
        why: 'Ô lớn hơn bán kính tìm nên 9 ô bao trọn vòng tròn 500 m dù khách đứng ở đâu; lọc khoảng cách loại các tài xế ở góc xa.',
      },
      {
        text: 'Tìm thấy nếu rút geohash xuống 5 ký tự cho ô to hơn',
        why: 'Ô to hơn chỉ làm trường hợp sát biên hiếm hơn chứ vẫn còn ranh giới, lại phải quét nhiều tài xế hơn.',
      },
      {
        text: 'Không tìm thấy; phải tăng lên 7 ký tự để chính xác hơn',
        why: 'Ô 7 ký tự (khoảng 150 m) nhỏ hơn bán kính 500 m, nên càng phải gộp nhiều ô hơn và càng dễ sót nếu chỉ lấy một ô.',
      },
    ],
  },

  /* ================= senior-cases: Bài toán thực chiến quy mô lớn ================= */
  {
    id: 'senior-cases.ticket-waiting-room',
    phase: 'senior-cases',
    lesson: 'ticket-surge',
    kind: 'open',
    prompt:
      '2 triệu người vào mua vé cùng một phút, backend chịu 20.000: thiết kế phòng chờ và cấp token thế nào cho công bằng và không sập?',
    answer:
      'Không để 2 triệu request chạm backend: phòng chờ là trang tĩnh trên CDN, client giữ một vé xếp hàng có ký số (HMAC của user id, thời điểm vào, vị trí). Ai vào trước giờ mở bán được xếp vị trí ngẫu nhiên (xổ số) để không thưởng cho bot và người F5 sớm, ai vào sau thì xếp theo thời điểm đến. Token service cấp token vào cửa đúng theo tốc độ backend chịu được, giữ khoảng 20.000 người đang mua và cấp thêm khi có người mua xong hoặc token hết hạn (5-10 phút); backend kiểm token bằng chữ ký nên không cần gọi DB. Kho chia theo khu và shard, giữ ghế có TTL; chống bot bằng CAPTCHA, giới hạn theo tài khoản và thiết bị. Khi quá tải thì giảm tốc độ cấp token chứ không để backend trả lỗi.',
    points: [
      'Phòng chờ tĩnh trên CDN, backend không bị chạm',
      'Vào trước giờ mở: xếp vị trí ngẫu nhiên',
      'Cấp token theo đúng sức chịu của backend',
      'Token ký số, có hạn, kiểm không cần DB',
      'Chống bot: CAPTCHA, giới hạn tài khoản và thiết bị',
    ],
  },
  {
    id: 'senior-cases.ride-dispatch-locations',
    phase: 'senior-cases',
    lesson: 'ride-dispatch',
    kind: 'open',
    prompt:
      'Điều phối xe: lưu và truy vấn 1 triệu cập nhật vị trí mỗi giây thế nào? Gửi lời mời tuần tự hay song song cho tài xế?',
    answer:
      '1 triệu cập nhật mỗi giây không ghi vào DB quan hệ: chỉ giữ vị trí mới nhất trong RAM (Redis hoặc service in-memory), đánh chỉ mục theo cell (geohash hoặc H3) và shard theo thành phố hoặc cell, còn lịch sử vị trí đẩy vào Kafka bất đồng bộ cho phân tích. Mỗi cập nhật ghi đè vị trí cũ, chuyển tài xế sang cell mới khi cần và có TTL để tài xế mất kết nối tự biến mất. Truy vấn lấy cell của khách và các cell lân cận, lọc tài xế rảnh, rồi xếp hạng theo ETA trên đường thật chứ không theo khoảng cách chim bay. Mời tuần tự (mỗi người 10-15 giây) công bằng và ít tranh chấp nhưng chậm; mời song song nhanh nhưng nhiều tài xế bấm nhận rồi bị từ chối. Thực tế hay dùng tuần tự với timeout ngắn hoặc song song một nhóm nhỏ, và luôn khoá tài xế và chuyến một cách nguyên tử (SET NX) để không ai nhận hai chuyến.',
    points: [
      'Vị trí mới nhất trong RAM, chia theo cell và shard',
      'Lịch sử vị trí đẩy Kafka bất đồng bộ',
      'Tìm cell của khách và lân cận, xếp theo ETA',
      'Tuần tự công bằng nhưng chậm; song song nhanh nhưng tranh nhau',
      'Khoá tài xế và chuyến nguyên tử',
    ],
  },
  {
    id: 'senior-cases.live-comments-fanout',
    phase: 'senior-cases',
    lesson: 'live-comments',
    kind: 'open',
    prompt: 'Một bình luận phải tới 1 triệu người xem: chia tầng fan-out thế nào, và khi quá tải thì bỏ bớt cái gì?',
    answer:
      'Một server WebSocket giữ được khoảng 50.000-100.000 kết nối, nên 1 triệu người xem cần khoảng 10-20 gateway. Bình luận đi vào comment service rồi được publish một lần lên pub/sub theo phòng (Redis pub/sub, Kafka hoặc NATS); mỗi gateway chỉ subscribe các phòng có người xem đang nối vào nó, nhận một bản rồi tự fan-out xuống hàng chục nghìn socket cục bộ. Như vậy fan-out ở tầng pub/sub chỉ bằng số gateway (hàng chục), không phải số người xem. Gateway gom tin thành lô mỗi 100-200 ms để giảm số frame. Khi quá tải thì giữ tin của streamer, quà tặng, người nổi tiếng, còn bình luận thường thì lấy mẫu (mỗi người xem chỉ nhận vài chục bình luận mỗi giây) và bỏ phần dư, vì không ai đọc nổi hàng nghìn bình luận mỗi giây.',
    points: [
      'Nhiều gateway WebSocket, mỗi cái ~50-100 nghìn kết nối',
      'Pub/sub theo phòng; gateway nhận một bản rồi fan-out cục bộ',
      'Gom lô gửi mỗi 100-200 ms',
      'Quá tải: lấy mẫu bình luận thường',
      'Ưu tiên tin streamer, quà tặng, người nổi tiếng',
    ],
  },
  {
    id: 'senior-cases.ad-click-exact-count',
    phase: 'senior-cases',
    lesson: 'ad-click-aggregation',
    kind: 'open',
    prompt: 'Đếm click để tính tiền: làm sao không đếm thiếu, không đếm trùng khi có sự kiện đến muộn và consumer chạy lại?',
    answer:
      'Mỗi click mang một click_id duy nhất (sinh khi phục vụ quảng cáo hoặc khi nhận), nên khử trùng theo click_id trong một khoảng thời gian, loại cả bản gửi lại lẫn double click. Gộp theo cửa sổ 1 phút theo event time chứ không theo processing time, dùng watermark (ví dụ chờ thêm 2 phút); sự kiện đến sau watermark không vứt mà đưa vào luồng hiệu chỉnh để cập nhật lại kết quả. Để consumer chạy lại không đếm trùng, ghi kết quả kiểu idempotent (upsert giá trị tính lại cho khoá (ad_id, window)) hoặc commit offset trong cùng transaction với kết quả (Flink checkpoint, Kafka transactions), chứ không làm clicks = clicks + n rồi mới commit offset. Cuối cùng job batch hằng ngày đếm lại từ raw log và đối soát với kết quả stream; nếu lệch thì số tính tiền lấy theo batch.',
    points: [
      'Khử trùng theo click_id duy nhất',
      'Cửa sổ theo event time, watermark cho sự kiện muộn',
      'Sự kiện quá muộn vào luồng hiệu chỉnh, không vứt',
      'Ghi idempotent hoặc offset cùng transaction với kết quả',
      'Batch đối soát lại từ raw log',
    ],
  },
  {
    id: 'senior-cases.scheduler-100m-jobs',
    phase: 'senior-cases',
    lesson: 'distributed-scheduler',
    kind: 'open',
    prompt:
      'Lập lịch 100 triệu job: vì sao không quét một bảng jobs được nữa, và chia việc cho worker thế nào để đúng giờ khi node chết?',
    answer:
      'Mỗi giây quét WHERE run_at <= now() trên bảng 100 triệu dòng tốn I/O, index run_at thành điểm nóng vì vừa bị chèn vừa bị xoá liên tục, và một máy quét không chia việc ra nhiều worker được (nhiều máy quét cùng lúc thì tranh nhau). Thay vào đó chia job theo bucket thời gian (ví dụ theo phút) và shard: khoá (minute, shard), mỗi bucket chỉ vài nghìn job. Worker giữ lease trên từng shard (qua etcd, ZooKeeper hoặc bảng lease có TTL), nạp trước các bucket sắp tới vào timer wheel trong RAM và bắn đúng giờ. Khi node chết, lease hết hạn sau vài giây, worker khác nhận shard, đọc lại các bucket chưa xong từ checkpoint và chạy bù job trễ. Vì node cũ có thể chỉ chậm chứ chưa chết, job có thể chạy hai lần nên phải idempotent hoặc mang fencing token; job lặp thì chạy xong mới tính và ghi lần chạy kế vào bucket tương ứng.',
    points: [
      'Quét bảng lớn mỗi giây tốn I/O, khó chia việc',
      'Chia job theo bucket thời gian và shard',
      'Worker giữ lease theo shard, timer wheel trong RAM',
      'Lease hết hạn thì worker khác nhận và chạy bù',
      'Job idempotent hoặc fencing vì có thể chạy hai lần',
    ],
  },
  {
    id: 'senior-cases.region-failover-rpo-rto',
    phase: 'senior-cases',
    lesson: 'multi-region-failover',
    kind: 'open',
    prompt: 'Region chính mất điện: RPO và RTO của bạn là bao nhiêu, ai quyết định failover, và tránh split-brain thế nào?',
    answer:
      'RPO là lượng dữ liệu chấp nhận mất, RTO là thời gian chấp nhận ngừng dịch vụ. Với replication bất đồng bộ sang region phụ, RPO bằng độ trễ replication lúc sập (ví dụ 2 giây × 5.000 ghi/giây là khoảng 10.000 ghi có thể mất); RTO thường 5-15 phút gồm phát hiện, promote replica và đổi DNS (TTL ngắn, khoảng 60 giây). Muốn RPO = 0 phải ghi đồng bộ sang region khác và trả thêm vài chục ms cho mỗi lần ghi. Failover hoàn toàn tự động nhanh nhưng dễ nhầm khi chỉ là đường mạng chập chờn, nên nhiều nơi phát hiện tự động rồi để on-call xác nhận theo runbook. Tránh split-brain bằng fencing: chặn hẳn ghi vào primary cũ (tắt endpoint, thu hồi quyền, tăng epoch) trước khi promote, và khi region cũ quay lại nó chỉ được về làm replica; diễn tập failover định kỳ để biết con số thật.',
    points: [
      'RPO bằng độ trễ replication bất đồng bộ lúc sập',
      'RTO gồm phát hiện, promote, đổi DNS',
      'RPO = 0 cần ghi đồng bộ, tăng độ trễ ghi',
      'Phát hiện tự động, người xác nhận failover',
      'Fencing primary cũ; quay lại chỉ làm replica',
    ],
  },
  {
    id: 'senior-cases.waiting-room-fairness',
    phase: 'senior-cases',
    lesson: 'ticket-surge',
    kind: 'tradeoff',
    prompt:
      'Mở bán lúc 10:00, 2 triệu người truy cập trong phút đầu, backend chỉ phục vụ được 20.000 người mua cùng lúc. Từ 9:30 đã có rất nhiều người (và bot) ngồi F5. Cách xếp hàng nào vừa không sập vừa công bằng?',
    options: [
      {
        text: 'Hàng đợi FIFO theo thời điểm request đầu tiên tới server',
        why: 'Thưởng cho bot và người có mạng nhanh; 2 triệu request cùng lúc ghi vào hàng đợi cũng là một điểm nghẽn mới.',
      },
      {
        text: 'Phòng chờ tĩnh trên CDN; ai vào trước 10:00 nhận vị trí ngẫu nhiên, sau đó theo giờ đến; cấp token ký số theo tốc độ người mua rời đi',
        correct: true,
        why: 'CDN chịu tải đọc, xổ số xoá lợi thế F5 sớm, còn tốc độ cấp token giữ đúng 20.000 người hoạt động trong backend.',
      },
      {
        text: 'Rate limit ở gateway, trả 429 kèm Retry-After để client tự thử lại',
        why: 'Không có thứ tự: ai retry nhanh và nhiều (thường là bot) thắng; hàng triệu client retry cùng lúc tạo thêm sóng tải.',
      },
      {
        text: 'Autoscale backend lên gấp 100 lần trong vài phút đầu',
        why: 'Autoscale chậm hơn đợt tăng tính bằng giây, và kho ghế, DB không scale theo; điểm nghẽn chỉ dời xuống tầng dưới.',
      },
    ],
  },
  {
    id: 'senior-cases.click-replay-double-count',
    phase: 'senior-cases',
    lesson: 'ad-click-aggregation',
    kind: 'debug',
    prompt:
      'Consumer gộp click theo phút, ghi Postgres rồi mới commit offset Kafka. Sau một lần deploy (consumer bị restart), số click của phút 10:41 cao gần gấp đôi bình thường. Vì sao và sửa thế nào?',
    code: `for batch in consumer.poll():
    for (ad_id, minute), n in aggregate(batch):
        db.execute("UPDATE ad_clicks SET clicks = clicks + %s "
                   "WHERE ad_id = %s AND minute = %s", (n, ad_id, minute))
    db.commit()
    consumer.commit()   # commit offset`,
    options: [
      {
        text: 'Producer Kafka không bật idempotent nên ghi trùng message',
        why: 'Producer retry gây trùng lẻ tẻ, không gắn với lúc deploy consumer; dấu hiệu cả một phút gấp đôi khớp với việc một lô bị xử lý lại.',
      },
      {
        text: 'Đổi thứ tự: commit offset trước rồi mới ghi DB',
        why: 'Thành at-most-once: restart giữa hai bước thì lô đó mất hẳn và click bị đếm thiếu, cũng sai tiền.',
      },
      {
        text: 'Restart rơi vào giữa db.commit() và consumer.commit(): lô được đọc lại và cộng thêm lần nữa. Lưu offset cùng transaction DB, hoặc ghi idempotent theo click_id',
        correct: true,
        why: 'clicks = clicks + n không idempotent nên mỗi lần replay là một lần cộng. Khi offset và kết quả commit cùng một transaction, replay sẽ bắt đầu đúng chỗ đã ghi.',
      },
      {
        text: 'Dùng isolation Serializable cho câu UPDATE',
        why: 'Vấn đề không phải hai transaction chạy chồng lên nhau mà là cùng dữ liệu được xử lý hai lần tuần tự; isolation không chặn được.',
      },
    ],
  },
  {
    id: 'senior-cases.async-replication-loss',
    phase: 'senior-cases',
    lesson: 'multi-region-failover',
    kind: 'predict',
    prompt:
      'Primary ở region A replicate bất đồng bộ sang region B; lúc cao điểm độ trễ replication đo được 2-3 giây với 4.000 ghi/giây. Region A mất điện giữa cao điểm, team promote B lên primary. Điều nào đúng?',
    options: [
      {
        text: 'Không mất gì vì replica nhận WAL liên tục',
        why: 'Bất đồng bộ nghĩa là primary trả COMMIT cho client trước khi B nhận WAL; phần chưa kịp gửi mất cùng region A.',
      },
      {
        text: 'Mất khoảng 4.000 ghi, tức đúng một giây cuối',
        why: 'Lượng mất bằng độ trễ replication lúc sập (2-3 giây) nhân tốc độ ghi, không phải cố định một giây.',
      },
      {
        text: 'B tự chờ A gửi nốt WAL còn thiếu rồi mới nhận ghi, nên không mất',
        why: 'A đã chết nên không còn ai gửi; chờ thì RTO kéo dài vô hạn.',
      },
      {
        text: 'Khoảng 8.000-12.000 ghi đã commit có thể mất; khi A sống lại phải fence nó và đồng bộ lại làm replica, không để A tự nhận lại vai primary',
        correct: true,
        why: 'RPO xấp xỉ độ trễ replication × tốc độ ghi. Nếu A quay lại và tiếp tục nhận ghi thì có hai primary (split-brain) với dữ liệu phân nhánh.',
      },
    ],
  },
  {
    id: 'senior-cases.live-comments-output-math',
    phase: 'senior-cases',
    lesson: 'live-comments',
    kind: 'predict',
    prompt:
      'Phòng livestream có 1 triệu người xem, lúc cao điểm có 5.000 bình luận mỗi giây. Nếu đẩy mọi bình luận tới mọi người xem thì sao?',
    options: [
      {
        text: 'Đầu ra là 5 tỉ tin mỗi giây và mỗi người xem phải nhận 5.000 tin/giây; phải lấy mẫu xuống vài chục tin/giây/người, gom lô và ưu tiên tin quan trọng',
        correct: true,
        why: '5.000 × 1.000.000 = 5 × 10^9 tin/giây: không cụm gateway nào gửi nổi, điện thoại không render nổi và không ai đọc nổi. Lấy mẫu giảm đầu ra hàng trăm lần mà trải nghiệm gần như không đổi.',
      },
      {
        text: 'Ổn nếu dùng Kafka, vì Kafka chịu được hàng triệu message mỗi giây',
        why: 'Đầu vào Kafka chỉ 5.000 message/giây; nút thắt là đầu ra tới 1 triệu kết nối, không phải broker.',
      },
      {
        text: 'Chỉ cần thêm gateway WebSocket tới khi đủ băng thông',
        why: 'Phía server có thể mua thêm máy, nhưng mạng di động và CPU điện thoại của người xem không nhận và render nổi 5.000 tin mỗi giây.',
      },
      {
        text: 'Pub/sub phải fan-out 1 triệu lần cho mỗi bình luận, nên chuyển sang polling mỗi giây',
        why: 'Pub/sub chỉ fan-out tới các gateway (hàng chục); polling của 1 triệu client là 1 triệu request/giây, tệ hơn nhiều.',
      },
    ],
  },
];
