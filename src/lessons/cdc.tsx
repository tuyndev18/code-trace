import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Slots, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type At = 'app-db' | 'db-dbz' | 'dbz-db' | 'dbz-kafka' | 'dbz-reg' | 'k-cache' | 'k-search' | 'k-dw';

interface Actor {
  status: string;
  tone: Tone;
}

interface WalRec {
  lsn: number;
  text: string;
}

interface Msg {
  key: string;
  text: string;
  tone: Tone;
}

interface Sink {
  status: string;
  tone: Tone;
  lines: string[];
}

interface S {
  app: Actor;
  dbz: Actor;
  orders: { id: string; status: string; total: string; coupon: string }[];
  coupon: boolean;
  wal: WalRec[];
  /** Vị trí slot đã được xác nhận (confirmed_flush_lsn). */
  confirmed: number;
  slotActive: boolean;
  slotCreated: boolean;
  retained: string;
  disk: number;
  topics: { orders: Msg[]; products: Msg[] };
  schema: string;
  cache: Sink;
  search: Sink;
  dw: Sink;
  pkts: { key: string; at: At; text: string; tone: Tone }[];
  hl: string[];
}

/** Tìm số dòng (tính từ 1) chứa đoạn chữ; "a..b" là một khoảng. */
function ln(src: string, needle: string, from = 0) {
  return src.split('\n').findIndex((l, k) => k >= from && l.includes(needle)) + 1;
}
const ref =
  (file: string, src: string) =>
  (...parts: string[]) =>
    `${file}:${parts
      .map((p) => {
        const [a, b] = p.split('..');
        return b ? `${ln(src, a)}-${ln(src, b, ln(src, a) - 1)}` : String(ln(src, a));
      })
      .join(',')}`;

const SQL = `-- postgresql.conf (đổi wal_level cần restart)
wal_level = logical
max_replication_slots = 10
max_wal_senders = 10
# max_slot_wal_keep_size = 100GB   -- PG13+: giới hạn WAL slot được giữ

-- user riêng cho CDC, chỉ đọc
CREATE ROLE cdc WITH REPLICATION LOGIN PASSWORD '***';
GRANT SELECT ON orders, products TO cdc;
CREATE PUBLICATION dbz_pub FOR TABLE orders, products;
SELECT pg_create_logical_replication_slot('debezium', 'pgoutput');

-- app ghi như bình thường, không hề biết CDC tồn tại
UPDATE orders SET status = 'paid' WHERE id = 1001;
INSERT INTO products (id, name) VALUES (77, 'Ban phim');
DELETE FROM orders WHERE id = 1002;
ALTER TABLE orders ADD COLUMN coupon text;
UPDATE orders SET coupon = 'SALE10' WHERE id = 1001;

-- slot đang giữ lại bao nhiêu WAL?
SELECT slot_name, active, confirmed_flush_lsn,
  pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn))
FROM pg_replication_slots;
`;

const CONN = `{
  "name": "shop-cdc",
  "config": {
    "connector.class": "io.debezium.connector.postgresql.PostgresConnector",
    "plugin.name": "pgoutput",
    "database.hostname": "pg-primary",
    "database.dbname": "shop",
    "database.user": "cdc",
    "slot.name": "debezium",
    "publication.name": "dbz_pub",
    "publication.autocreate.mode": "disabled",
    "table.include.list": "public.orders,public.products",
    "topic.prefix": "shop",
    "snapshot.mode": "initial",
    "tombstones.on.delete": "true",
    "heartbeat.interval.ms": "10000",
    "value.converter": "io.confluent.connect.avro.AvroConverter",
    "value.converter.schema.registry.url": "http://schema-registry:8081"
  }
}
`;

const CONSUMER: CodeFile['variants'] = {
  go: {
    file: 'indexer.go',
    source: `// indexer.go: search-indexer, mỗi đích là một consumer group riêng (kafka-go)
r := kafka.NewReader(kafka.ReaderConfig{Brokers: []string{"kafka:9092"},
	GroupID: "search-indexer", Topic: "shop.public.orders"}) «sub»
for {
	m, err := r.FetchMessage(ctx) «run»
	if err != nil {
		return err
	}
	if m.Value == nil { // tombstone: dành cho compaction «tomb»
		r.CommitMessages(ctx, m)
		continue
	}
	var ev ChangeEvent // Op: r | c | u | d; Before, After, Source.LSN
	json.Unmarshal(m.Value, &ev) «op»
	if ev.Op == "d" { «del»
		es.Delete("orders", ev.Before.ID) «del»
	} else {
		// upsert idempotent: nhận trùng hay nhận lại vẫn ra cùng kết quả
		es.Index("orders", bytes.NewReader(ev.AfterRaw), es.Index.WithDocumentID(ev.After.ID), «index»
			es.Index.WithVersion(ev.Source.LSN), es.Index.WithVersionType("external")) // bản cũ hơn bị từ chối (409) «index»
	}
	r.CommitMessages(ctx, m) // commit offset sau khi đích đã ghi xong
}

// cache-updater (group riêng): d → DEL key, còn lại → SET key
// warehouse: Kafka Connect sink, gom lô rồi MERGE theo khoá chính
`,
  },
  node: {
    file: 'indexer.ts',
    source: `// indexer.ts: search-indexer, mỗi đích là một consumer group riêng (kafkajs)
const consumer = kafka.consumer({ groupId: "search-indexer" });
await consumer.subscribe({ topics: ["shop.public.orders"] }); «sub»
await consumer.run({ «run»
  eachMessage: async ({ message }) => {
    if (message.value === null) return;          // tombstone: dành cho compaction «tomb»
    const { op, before, after, source } = decode(message.value); // op: r | c | u | d «op»
    if (op === "d") { «del»
      await es.delete({ index: "orders", id: before.id }); «del»
      return; «del»
    }
    // upsert idempotent: nhận trùng hay nhận lại vẫn ra cùng kết quả
    await es.index({ «index»
      index: "orders", id: after.id, document: after, «index»
      version: source.lsn, version_type: "external", // bản cũ hơn bị từ chối «index»
    }).catch(ignoreVersionConflict); «index»
  },
});

// cache-updater (group riêng): d → DEL key, còn lại → SET key
// warehouse: Kafka Connect sink, gom lô rồi MERGE theo khoá chính
`,
  },
  java: {
    file: 'SearchIndexer.java',
    source: `// SearchIndexer.java: mỗi đích là một consumer group riêng (spring-kafka)
@Component
class SearchIndexer {
  private final ElasticsearchClient es;
  SearchIndexer(ElasticsearchClient es) { this.es = es; }

  @KafkaListener(topics = "shop.public.orders", groupId = "search-indexer") «sub»
  void onChange(@Payload(required = false) ChangeEvent ev) throws IOException { «run»
    if (ev == null) return;                      // tombstone: dành cho compaction «tomb»
    String op = ev.op();                         // op: r | c | u | d «op»
    if (op.equals("d")) { «del»
      es.delete(d -> d.index("orders").id(ev.before().id())); «del»
      return; «del»
    }
    // upsert idempotent: nhận trùng hay nhận lại vẫn ra cùng kết quả
    try {
      es.index(i -> i.index("orders").id(ev.after().id()).document(ev.after()) «index»
          .version(ev.source().lsn()).versionType(VersionType.External)); «index»
    } catch (ElasticsearchException e) {         // 409: bản cũ hơn bị từ chối «index»
      if (e.status() != 409) throw e;
    }
  }
}
`,
  },
  csharp: {
    file: 'Indexer.cs',
    source: `// Indexer.cs: search-indexer, mỗi đích là một consumer group riêng (Confluent.Kafka)
var cfg = new ConsumerConfig { BootstrapServers = "kafka:9092", GroupId = "search-indexer" };
using var consumer = new ConsumerBuilder<string, string?>(cfg).Build();
consumer.Subscribe("shop.public.orders"); «sub»
while (true)
{
    var msg = consumer.Consume(ct).Message; «run»
    if (msg.Value is null) continue;             // tombstone: dành cho compaction «tomb»
    var ev = JsonSerializer.Deserialize<ChangeEvent>(msg.Value)!; // Op: r | c | u | d «op»
    if (ev.Op == "d") { «del»
        await es.DeleteAsync("orders", ev.Before!.Id); «del»
        continue; «del»
    }
    // upsert idempotent: nhận trùng hay nhận lại vẫn ra cùng kết quả
    var res = await es.IndexAsync(ev.After!, i => i.Index("orders").Id(ev.After!.Id) «index»
        .Version(ev.Source.Lsn).VersionType(VersionType.External)); «index»
    if (!res.IsValidResponse && res.ApiCallDetails.HttpStatusCode != 409) // 409: bản cũ hơn bị từ chối «index»
        throw new Exception("index lỗi");
}

// cache-updater (group riêng): d → DEL key, còn lại → SET key
// warehouse: Kafka Connect sink, gom lô rồi MERGE theo khoá chính
`,
  },
  rust: {
    file: 'indexer.rs',
    source: `// indexer.rs: search-indexer, mỗi đích là một consumer group riêng (rdkafka)
let consumer: StreamConsumer = ClientConfig::new()
    .set("bootstrap.servers", "kafka:9092").set("group.id", "search-indexer").create()?;
consumer.subscribe(&["shop.public.orders"])?; «sub»
loop {
    let msg = consumer.recv().await?; «run»
    let Some(payload) = msg.payload() else { continue }; // tombstone: dành cho compaction «tomb»
    let ev: ChangeEvent = serde_json::from_slice(payload)?; // op: r | c | u | d «op»
    if ev.op == "d" { «del»
        es.delete(DeleteParts::IndexId("orders", &ev.before.id)).send().await?; «del»
        continue; «del»
    }
    // upsert idempotent: nhận trùng hay nhận lại vẫn ra cùng kết quả
    let res = es.index(IndexParts::IndexId("orders", &ev.after.id)) «index»
        .version(ev.source.lsn).version_type(VersionType::External) «index»
        .body(&ev.after).send().await?; «index»
    if !res.status_code().is_success() && res.status_code() != 409 { // 409: bản cũ hơn bị từ chối «index»
        anyhow::bail!("index lỗi");
    }
}
`,
  },
};

const sql = ref('setup.sql', SQL);
const conn = ref('connector.json', CONN);

const hex = (n: number) => `0/${n.toString(16).toUpperCase()}`;

function build(inputs: Record<string, unknown>) {
  const down = inputs.down !== false;
  const schemaChange = inputs.schema !== false;

  const r = recorder<S>({
    app: { status: 'đang chạy', tone: 'app' },
    dbz: { status: 'chưa cài', tone: 'muted' },
    orders: [
      { id: '1001', status: 'new', total: '450k', coupon: '' },
      { id: '1002', status: 'new', total: '90k', coupon: '' },
    ],
    coupon: false,
    wal: [],
    confirmed: 0,
    slotActive: false,
    slotCreated: false,
    retained: '0 MB',
    disk: 38,
    topics: { orders: [], products: [] },
    schema: '',
    cache: { status: 'trống', tone: 'muted', lines: [] },
    search: { status: 'trống', tone: 'muted', lines: [] },
    dw: { status: 'trống', tone: 'muted', lines: [] },
    pkts: [],
    hl: [],
  });
  const s = r.state;
  let lsn = 0x1a0;
  const wal = (text: string) => {
    lsn += 0x18;
    s.wal.push({ lsn, text });
    return lsn;
  };
  const emit = (topic: 'orders' | 'products', text: string, tone: Tone = 'dns') => {
    const list = s.topics[topic];
    list.push({ key: `${topic}-${list.length}-${text}`, text, tone });
  };
  const setLines = (sink: Sink, lines: string[], status: string, tone: Tone = 'ok') => {
    sink.lines = lines;
    sink.status = status;
    sink.tone = tone;
  };
  const orderLines = () => ({
    cache: s.orders.map((o) => `order:${o.id}=${o.status}`),
    search: s.orders.map((o) => `orders/${o.id} ${o.status}${o.coupon ? ' +cp' : ''}`),
  });
  const fanOut = (text: string) => {
    s.pkts = [
      { key: `c-${text}`, at: 'k-cache', text, tone: 'dns' },
      { key: `s-${text}`, at: 'k-search', text, tone: 'dns' },
      { key: `w-${text}`, at: 'k-dw', text, tone: 'dns' },
    ];
  };

  /* ---------- 1. Bài toán ---------- */
  r.step({
    title: 'Bài toán: một DB, ba nơi cần dữ liệu',
    note: (
      <>
        <p>
          Shop lưu đơn hàng trong PostgreSQL. Ba hệ thống khác cũng cần dữ liệu đó: <b>Redis</b> (cache trang đơn hàng),{' '}
          <b>Elasticsearch</b> (ô tìm kiếm của nhân viên CSKH) và <b>data warehouse</b> (báo cáo doanh thu).
        </p>
        <p>
          Cách tự nhiên là sửa code app: ghi DB xong thì ghi tiếp Redis, Elasticsearch, warehouse. Đó là <b>dual write</b> (ở đây là
          quadruple write): chỉ cần một lệnh ghi phụ lỗi, hoặc app sập ở giữa, là ba bản sao lệch DB mà không ai biết. Ngoài ra còn những
          thay đổi không đi qua app: script migrate, admin sửa tay bằng psql.
        </p>
        <p>
          <b>Change Data Capture</b> đi đường khác: đọc chính <b>nhật ký ghi (WAL)</b> của database. Mọi thay đổi đã commit, từ bất kỳ đâu,
          đều nằm trong WAL theo đúng thứ tự commit.
        </p>
      </>
    ),
    log: log.os(`down=${down}, schema=${schemaChange}`),
  });

  r.step(
    {
      title: 'Bật logical decoding, tạo publication và replication slot',
      note: (
        <>
          <p>
            WAL bình thường chứa thay đổi ở mức trang đĩa (byte nào trong block nào), chỉ Postgres hiểu. Đặt <code>wal_level = logical</code>{' '}
            để Postgres ghi thêm đủ thông tin cho việc <b>giải mã ngược</b> thành "dòng nào của bảng nào đổi từ gì thành gì".
          </p>
          <p>
            <b>Publication</b> chọn bảng nào được phát. <b>Replication slot</b> là "dấu trang" của người đọc trên server: Postgres nhớ người
            đọc này đã xác nhận tới vị trí (LSN) nào, và <b>không xoá WAL</b> phía sau vị trí đó. Nhờ vậy người đọc tắt đi bật lại vẫn đọc
            tiếp đúng chỗ. Ghi nhớ chi tiết này, nó quay lại ở cuối bài.
          </p>
        </>
      ),
      code: sql('wal_level', 'CREATE ROLE..pg_create_logical'),
      log: [log.os('postgres: wal_level=logical (restart)'), log.ok(`slot "debezium" tạo tại LSN ${hex(lsn)}`)],
    },
    () => {
      s.slotCreated = true;
      s.confirmed = lsn;
      s.hl = ['db'];
    },
  );

  /* ---------- 2. Snapshot ---------- */
  r.step(
    {
      title: 'Debezium khởi động: snapshot ban đầu',
      note: (
        <>
          <p>
            Ta đăng ký connector Debezium vào Kafka Connect. Slot chỉ chứa thay đổi <b>từ bây giờ</b>, còn hai đơn 1001, 1002 đã có từ trước.
            Vì vậy với <code>snapshot.mode = initial</code>, Debezium đọc toàn bộ bảng trước (<code>SELECT *</code> trong một transaction{' '}
            <code>REPEATABLE READ</code>, dùng đúng snapshot của thời điểm tạo slot).
          </p>
          <p>
            Mỗi dòng đọc được thành một sự kiện <code>op = r</code> (read). Snapshot và slot cùng một mốc LSN nên không có khe hở: thay đổi
            nào xảy ra trong lúc snapshot chạy đều nằm trong slot, sẽ được phát sau.
          </p>
        </>
      ),
      code: conn('connector.class', 'slot.name', 'snapshot.mode'),
      log: [log.app('POST /connectors shop-cdc'), log.net('dbz: snapshot orders (2 dòng)')],
    },
    () => {
      s.dbz = { status: 'snapshot', tone: 'kernel' };
      s.slotActive = true;
      s.pkts = [{ key: 'snap', at: 'db-dbz', text: 'SELECT *', tone: 'hw' }];
      s.hl = ['db', 'dbz'];
    },
  );

  r.step(
    {
      title: 'Sự kiện snapshot lên topic shop.public.orders',
      note: (
        <>
          <p>
            Debezium tạo <b>một topic cho mỗi bảng</b>, tên là <code>prefix.schema.table</code>. Message key là khoá chính (<code>
              {'{'}id: 1001{'}'}
            </code>
            ), nên mọi thay đổi của cùng một đơn vào cùng partition và giữ đúng thứ tự.
          </p>
          <p>
            Value là một "phong bì": <code>before</code>, <code>after</code>, <code>op</code>, và <code>source</code> (LSN, transaction id,
            thời điểm commit). Schema của value được đăng ký vào Schema Registry (Avro), lần đầu là v1.
          </p>
        </>
      ),
      code: conn('topic.prefix', 'value.converter..schema.registry'),
      log: log.net('dbz → kafka: r 1001, r 1002'),
    },
    () => {
      emit('orders', 'r 1001 new', 'kernel');
      emit('orders', 'r 1002 new', 'kernel');
      s.schema = 'orders-value v1';
      s.pkts = [
        { key: 'snap2', at: 'dbz-kafka', text: 'r ×2', tone: 'kernel' },
        { key: 'reg1', at: 'dbz-reg', text: 'schema v1', tone: 'dns' },
      ];
      s.hl = ['dbz', 'kafka', 'reg'];
    },
  );

  r.step(
    {
      title: 'Ba consumer dựng trạng thái ban đầu',
      note: (
        <>
          <p>
            Mỗi đích là một <b>consumer group riêng</b>, có offset riêng: cache-updater, search-indexer, warehouse sink. Chúng đọc cùng topic
            nhưng độc lập, một đích chậm không kéo các đích khác chậm theo.
          </p>
          <p>
            Sau snapshot, cả ba đã có bản sao của 2 đơn. Muốn thêm đích thứ tư (ví dụ service gợi ý sản phẩm), chỉ cần thêm consumer group
            mới đọc từ đầu topic, không phải sửa app.
          </p>
        </>
      ),
      code: 'consumer:@sub,@run,@index',
      log: log.ok('cache, search, warehouse: 2 đơn'),
    },
    () => {
      fanOut('r');
      const l = orderLines();
      setLines(s.cache, l.cache, 'đồng bộ');
      setLines(s.search, l.search, 'đồng bộ');
      setLines(s.dw, ['1001 r new', '1002 r new'], 'đồng bộ');
      s.hl = ['kafka', 'cache', 'search', 'dw'];
    },
  );

  r.step(
    {
      title: 'Snapshot xong: chuyển sang streaming từ slot',
      note: (
        <p>
          Debezium chuyển sang chế độ <b>streaming</b>: mở kết nối replication tới Postgres và đọc slot từ LSN {hex(s.confirmed)}. Từ đây nó
          không SELECT bảng nữa, chỉ nhận thay đổi do Postgres đẩy sang. Tải lên DB rất nhẹ: một tiến trình walsender giải mã WAL.
        </p>
      ),
      code: conn('plugin.name', 'publication.autocreate'),
      log: log.os(`dbz: streaming từ slot debezium @ ${hex(s.confirmed)}`),
    },
    () => {
      s.dbz = { status: 'streaming', tone: 'ok' };
      s.pkts = [];
      s.hl = ['dbz', 'db'];
    },
  );

  /* ---------- 3. Streaming ---------- */
  const lUpd = lsn + 0x18;
  r.step(
    {
      title: 'App cập nhật đơn 1001 → paid và COMMIT',
      note: (
        <>
          <p>
            Người dùng thanh toán. App chạy đúng một câu <code>UPDATE</code>, không gọi Redis, không gọi Elasticsearch. Như mọi lệnh ghi, thay
            đổi được ghi vào WAL trước (bản ghi tại LSN {hex(lUpd)}) rồi mới COMMIT.
          </p>
          <p className="muted">
            Logical decoding chỉ phát transaction <b>đã commit</b>, theo thứ tự commit. Transaction bị rollback không bao giờ thành sự kiện.
          </p>
        </>
      ),
      code: sql('UPDATE orders SET status'),
      log: log.app(`UPDATE orders 1001 → paid; COMMIT @ ${hex(lUpd)}`),
    },
    () => {
      s.orders[0].status = 'paid';
      wal('U 1001');
      s.pkts = [{ key: 'upd', at: 'app-db', text: 'UPDATE + COMMIT', tone: 'app' }];
      s.hl = ['app', 'db'];
    },
  );

  r.step(
    {
      title: 'pgoutput giải mã WAL thành change event',
      note: (
        <>
          <p>
            Tiến trình <b>walsender</b> của Postgres đọc WAL, dùng plugin <code>pgoutput</code> (có sẵn từ PG10) giải mã bản ghi thành: bảng{' '}
            <code>orders</code>, khoá 1001, giá trị mới. Mặc định <code>before</code> chỉ có khoá chính; muốn có đủ cột cũ phải đặt{' '}
            <code>ALTER TABLE orders REPLICA IDENTITY FULL</code> (WAL to hơn).
          </p>
        </>
      ),
      code: conn('plugin.name'),
      log: log.net(`walsender → dbz: orders U {id:1001, status:paid} @ ${hex(lUpd)}`),
    },
    () => {
      s.pkts = [{ key: 'dec1', at: 'db-dbz', text: 'U 1001', tone: 'hw' }];
      s.hl = ['db', 'dbz'];
    },
  );

  r.step(
    {
      title: 'Debezium gửi op=u lên Kafka',
      note: (
        <p>
          Sự kiện <code>{'{op: "u", after: {id: 1001, status: "paid"}, source: {lsn: ...}}'}</code> vào topic <code>shop.public.orders</code>{' '}
          với key 1001. Kafka lưu nó bền vững; từ đây việc phát cho các đích là chuyện của Kafka, Postgres không bị ảnh hưởng.
        </p>
      ),
      log: log.net('dbz → kafka: u 1001 paid'),
    },
    () => {
      emit('orders', 'u 1001 paid');
      s.pkts = [{ key: 'k1', at: 'dbz-kafka', text: 'u 1001', tone: 'dns' }];
      s.hl = ['dbz', 'kafka'];
    },
  );

  r.step(
    {
      title: 'Ba đích cập nhật: cache, search, warehouse',
      note: (
        <>
          <p>
            Cache-updater SET <code>order:1001</code>, search-indexer index lại document, warehouse sink gom vào lô kế tiếp. Thường toàn bộ
            đường đi từ COMMIT tới đích mất vài chục tới vài trăm ms: các đích là <b>nhất quán sau (eventually consistent)</b>.
          </p>
          <p>
            Code indexer dùng <code>source.lsn</code> làm version: nếu vì lý do nào đó một bản cũ hơn tới sau, Elasticsearch từ chối nó. Đây
            là cách làm consumer <b>idempotent và chịu được đảo thứ tự</b>.
          </p>
        </>
      ),
      code: 'consumer:@op,@index',
      log: log.ok('cache/search/warehouse: 1001 = paid'),
    },
    () => {
      fanOut('u 1001');
      const l = orderLines();
      setLines(s.cache, l.cache, 'đồng bộ');
      setLines(s.search, l.search, 'đồng bộ');
      setLines(s.dw, ['1001 r new', '1002 r new', '1001 u paid'], 'đồng bộ');
      s.hl = ['kafka', 'cache', 'search', 'dw'];
    },
  );

  r.step(
    {
      title: 'Debezium xác nhận LSN: Postgres được phép dọn WAL',
      note: (
        <>
          <p>
            Sau khi Kafka xác nhận đã lưu, Debezium ghi offset (LSN đã xử lý) và báo lại cho Postgres qua kết nối replication. Postgres cập
            nhật <code>confirmed_flush_lsn</code> của slot thành {hex(lUpd)}. WAL phía trước vị trí này không còn ai cần, checkpoint tiếp theo
            được phép tái sử dụng file.
          </p>
          <p className="muted">Ô WAL màu xanh = đã được slot xác nhận, có thể dọn.</p>
        </>
      ),
      code: sql('SELECT slot_name..FROM pg_replication_slots'),
      log: log.ok(`slot debezium: confirmed_flush_lsn = ${hex(lUpd)}`),
    },
    () => {
      s.confirmed = lUpd;
      s.pkts = [{ key: 'ack1', at: 'dbz-db', text: `ack ${hex(lUpd)}`, tone: 'ok' }];
      s.hl = ['dbz', 'db'];
    },
  );

  const lIns = lsn + 0x18;
  r.step(
    {
      title: 'INSERT sản phẩm: sang topic của bảng products',
      note: (
        <p>
          Một admin thêm sản phẩm 77 bằng psql, không qua app. CDC vẫn thấy vì nó đọc WAL, không đọc code. Sự kiện <code>op = c</code> (create)
          vào topic <b>riêng</b> <code>shop.public.products</code>. Search-indexer có thể đăng ký thêm topic này để index sản phẩm.
        </p>
      ),
      code: sql('INSERT INTO products'),
      log: [log.app('psql: INSERT products 77'), log.net('dbz → kafka: c 77 (shop.public.products)')],
    },
    () => {
      wal('I p77');
      emit('products', 'c 77 Ban phim');
      s.confirmed = lIns;
      s.search.lines = [...s.search.lines, 'products/77'];
      s.pkts = [
        { key: 'ins', at: 'dbz-kafka', text: 'c 77', tone: 'dns' },
        { key: 'ins-s', at: 'k-search', text: 'c 77', tone: 'dns' },
      ];
      s.hl = ['db', 'kafka', 'search'];
    },
  );

  const lDel = lsn + 0x18;
  r.step(
    {
      title: 'DELETE đơn 1002: op=d rồi tombstone',
      note: (
        <>
          <p>
            Xoá một dòng sinh ra <b>hai</b> message: sự kiện <code>op = d</code> (có <code>before</code> để consumer biết xoá gì), rồi một{' '}
            <b>tombstone</b>: cùng key 1002, value <code>null</code>. Tombstone báo cho Kafka log compaction rằng có thể xoá hẳn mọi message cũ
            của key này.
          </p>
          <p>
            Cache DEL key, search xoá document. Warehouse thì thường <b>không xoá</b>: nó ghi một dòng đánh dấu đã xoá (soft delete) để báo
            cáo lịch sử vẫn đúng.
          </p>
        </>
      ),
      code: 'consumer:@tomb,@del',
      log: [log.app('DELETE orders 1002'), log.net('dbz → kafka: d 1002, tombstone 1002')],
    },
    () => {
      s.orders = s.orders.filter((o) => o.id !== '1002');
      wal('D 1002');
      emit('orders', 'd 1002', 'danger');
      emit('orders', '1002 → null', 'muted');
      s.confirmed = lDel;
      const l = orderLines();
      setLines(s.cache, l.cache, 'đồng bộ');
      setLines(s.search, [...l.search, 'products/77'], 'đồng bộ');
      setLines(s.dw, ['1002 r new', '1001 u paid', '1002 d (giữ lịch sử)'], 'đồng bộ');
      fanOut('d 1002');
      s.hl = ['db', 'kafka', 'cache', 'search', 'dw'];
    },
  );

  /* ---------- 4. Đổi schema ---------- */
  if (schemaChange) {
    const lAlt = lsn + 0x30;
    r.step(
      {
        title: 'ALTER TABLE: thêm cột coupon',
        note: (
          <>
            <p>
              Team thêm cột <code>coupon</code> rồi cập nhật đơn 1001. DDL không được logical decoding phát ra như một sự kiện. Nhưng khi
              thay đổi đầu tiên của bảng sau DDL tới, pgoutput gửi kèm một message <b>Relation</b> mô tả cấu trúc cột mới. Debezium thấy cấu
              trúc đổi, sinh schema Avro mới (v2) và đăng ký với Schema Registry.
            </p>
            <p>
              Thêm cột <b>nullable</b> là thay đổi tương thích ngược (BACKWARD): consumer cũ dùng schema v1 vẫn đọc được message v2, chỉ bỏ qua
              trường lạ.
            </p>
          </>
        ),
        code: sql('ALTER TABLE orders', "coupon = 'SALE10'"),
        log: [log.app('ALTER TABLE orders ADD COLUMN coupon'), log.os('dbz: schema orders đổi → đăng ký v2')],
      },
      () => {
        s.coupon = true;
        s.orders[0].coupon = 'SALE10';
        wal('DDL');
        wal('U 1001');
        emit('orders', 'u 1001 +coupon');
        s.schema = 'orders-value v2';
        s.pkts = [
          { key: 'v2k', at: 'dbz-kafka', text: 'u 1001 (v2)', tone: 'dns' },
          { key: 'reg2', at: 'dbz-reg', text: 'schema v2', tone: 'dns' },
        ];
        s.hl = ['db', 'dbz', 'reg', 'kafka'];
        s.confirmed = lAlt;
      },
    );
    r.step(
      {
        title: 'Consumer cũ vẫn chạy, warehouse tự thêm cột',
        note: (
          <>
            <p>
              Cache-updater chưa biết <code>coupon</code>: nó vẫn chạy, chỉ không dùng trường mới. Search-indexer lưu cả document nên có luôn
              trường mới. Warehouse sink bật <code>auto.evolve</code> thì tự chạy <code>ALTER TABLE</code> bên đích.
            </p>
            <p>
              Thay đổi <b>phá vỡ</b> mới nguy hiểm: đổi tên cột, đổi kiểu, xoá cột NOT NULL. Với CDC, schema của bảng đã trở thành{' '}
              <b>API công khai</b> cho mọi consumer. Đổi theo kiểu expand/contract: thêm cột mới, ghi cả hai, chuyển consumer, rồi mới xoá cột
              cũ. Đặt Schema Registry ở chế độ <code>BACKWARD</code> để nó từ chối schema phá vỡ ngay lúc đăng ký.
            </p>
          </>
        ),
        log: log.ok('consumers: đọc v2 không lỗi'),
      },
      () => {
        fanOut('u 1001');
        const l = orderLines();
        setLines(s.cache, l.cache, 'đồng bộ');
        setLines(s.search, [...l.search, 'products/77'], 'đồng bộ');
        setLines(s.dw, ['1001 u paid', '1002 d (giữ lịch sử)', '1001 coupon=SALE10'], 'đồng bộ');
        s.hl = ['kafka', 'cache', 'search', 'dw'];
      },
    );
  }

  /* ---------- 5. Connector chết ---------- */
  if (down) {
    r.step(
      {
        title: 'Kafka Connect worker chết: slot không còn ai đọc',
        note: (
          <>
            <p>
              Thứ Sáu 18h, worker Kafka Connect bị OOM, task của connector chuyển sang <code>FAILED</code> và không ai để ý. Kết nối
              replication đóng: slot chuyển <code>active = false</code>.
            </p>
            <p>
              App <b>không hề bị ảnh hưởng</b>, vẫn ghi DB bình thường. Đó vừa là ưu điểm (tách rời) vừa là cái bẫy: không có lỗi nào hiện ra
              ở phía app.
            </p>
          </>
        ),
        log: log.warn('kafka-connect: task shop-cdc-0 FAILED (OutOfMemoryError)'),
      },
      () => {
        s.dbz = { status: 'FAILED', tone: 'danger' };
        s.slotActive = false;
        s.pkts = [];
        s.hl = ['dbz'];
      },
    );

    r.step(
      {
        title: 'App vẫn ghi: các đích bắt đầu cũ đi',
        note: (
          <>
            <p>
              Đơn 1001 được giao (<code>shipped</code>), có đơn mới 1003. Postgres vẫn ghi WAL như thường, nhưng slot đứng yên ở{' '}
              {hex(s.confirmed)}: không ai xác nhận nên <b>mọi WAL từ đó trở đi phải giữ lại</b>.
            </p>
            <p>
              Cache vẫn nói 1001 là <code>paid</code>, nhân viên CSKH tìm không ra đơn 1003. Dữ liệu ở các đích <b>cũ (stale)</b> nhưng không
              sai thứ tự: khi connector chạy lại, mọi thay đổi vẫn còn đó, chờ được đọc.
            </p>
          </>
        ),
        code: sql('UPDATE orders SET status'),
        log: [log.app('UPDATE 1001 → shipped; INSERT 1003'), log.warn('slot debezium: active=false, WAL giữ lại 2 GB')],
      },
      () => {
        s.orders[0].status = 'shipped';
        s.orders.push({ id: '1003', status: 'new', total: '1.2tr', coupon: '' });
        wal('U 1001');
        wal('I 1003');
        s.retained = '2 GB';
        s.disk = 46;
        s.cache.status = 'cũ (stale)';
        s.cache.tone = 'danger';
        s.search.status = 'cũ (stale)';
        s.search.tone = 'danger';
        s.dw.status = 'cũ (stale)';
        s.dw.tone = 'danger';
        s.pkts = [{ key: 'w1', at: 'app-db', text: 'UPDATE, INSERT', tone: 'app' }];
        s.hl = ['app', 'db'];
      },
    );

    r.step(
      {
        title: 'Hết cuối tuần: WAL bị giữ lại 180 GB, đĩa 93%',
        note: (
          <>
            <p>
              Hai ngày ghi liên tục, mỗi giờ vài GB WAL. Checkpoint chạy nhưng <b>không được xoá</b> file WAL nào sau{' '}
              <code>restart_lsn</code> của slot. Thư mục <code>pg_wal</code> phình lên 180 GB.
            </p>
            <p>
              Nếu đĩa đầy, Postgres không ghi được WAL thì <b>dừng nhận mọi lệnh ghi</b> (PANIC, tắt). Một connector báo cáo chết đã kéo sập
              cả hệ thống bán hàng. Đây là sự cố CDC kinh điển nhất. Mặc định <code>max_slot_wal_keep_size = -1</code>: không giới hạn.
            </p>
          </>
        ),
        code: sql('max_slot_wal_keep_size'),
        log: log.warn('disk /var/lib/postgresql: 93% (pg_wal 180 GB)'),
      },
      () => {
        for (let i = 0; i < 3; i++) wal('…');
        s.retained = '180 GB';
        s.disk = 93;
        s.pkts = [];
        s.hl = ['db', 'disk'];
      },
    );

    r.step(
      {
        title: 'Cảnh báo kêu: chọn cách xử lý',
        note: (
          <>
            <p>Truy vấn <code>pg_replication_slots</code> cho thấy slot <code>debezium</code> không active và giữ 180 GB. Ba lựa chọn:</p>
            <ul>
              <li>
                <b>Khởi động lại connector</b> (đúng nhất): nó đọc tiếp từ LSN đã xác nhận, không mất gì.
              </li>
              <li>
                <b>Xoá slot</b> (<code>pg_drop_replication_slot</code>): đĩa được giải phóng ngay, nhưng mọi thay đổi chưa đọc{' '}
                <b>mất vĩnh viễn</b> với CDC. Phải snapshot lại từ đầu.
              </li>
              <li>
                Phòng trước: đặt <code>max_slot_wal_keep_size</code>. Vượt ngưỡng thì Postgres <b>vô hiệu hoá slot</b> thay vì để đầy đĩa: DB
                sống, CDC phải snapshot lại. Đổi một sự cố toàn hệ thống lấy một sự cố của riêng pipeline.
              </li>
            </ul>
          </>
        ),
        code: sql('SELECT slot_name..FROM pg_replication_slots', 'max_slot_wal_keep_size'),
        log: log.warn('ALERT: replication slot debezium retained WAL > 50 GB'),
      },
      () => {
        s.hl = ['db', 'disk'];
      },
    );

    r.step(
      {
        title: 'Connector chạy lại: đọc bù từ LSN đã xác nhận',
        note: (
          <>
            <p>
              Sửa cấu hình RAM của worker, restart task. Debezium đọc offset đã lưu trong Kafka, mở lại slot và nhận toàn bộ thay đổi tồn đọng{' '}
              <b>đúng thứ tự commit</b>: <code>u 1001 shipped</code>, <code>c 1003</code>.
            </p>
            <p>
              Lần xác nhận LSN cuối trước khi chết có thể trễ hơn lần gửi Kafka cuối, nên vài sự kiện cũ được <b>gửi lại</b>: CDC là{' '}
              <b>at-least-once</b>. Consumer upsert theo khoá và so LSN nên nhận trùng cũng không sao.
            </p>
          </>
        ),
        code: 'consumer:@index',
        log: [log.ok('kafka-connect: task shop-cdc-0 RUNNING'), log.net('dbz → kafka: u 1001 shipped, c 1003 (+1 bản trùng)')],
      },
      () => {
        s.dbz = { status: 'đọc bù', tone: 'kernel' };
        s.slotActive = true;
        emit('orders', 'u 1001 (trùng)', 'kernel');
        emit('orders', 'u 1001 shipped');
        emit('orders', 'c 1003 new');
        s.pkts = [{ key: 'catch', at: 'dbz-kafka', text: 'đọc bù ×3', tone: 'kernel' }];
        s.hl = ['dbz', 'kafka', 'db'];
      },
    );

    r.step(
      {
        title: 'Bắt kịp: slot tiến lên, WAL được dọn',
        note: (
          <p>
            Các đích nhận <code>shipped</code> và đơn 1003, bản trùng bị bỏ qua. Debezium xác nhận LSN mới nhất, checkpoint kế tiếp xoá 180
            GB WAL cũ. Đĩa về 41%. Bài học vận hành: <b>giám sát slot quan trọng ngang giám sát DB</b>, vì slot nằm trên DB.
          </p>
        ),
        log: [log.ok(`slot debezium: confirmed_flush_lsn = ${hex(lsn)}`), log.ok('pg_wal: 180 GB → 1 GB')],
      },
      () => {
        s.dbz = { status: 'streaming', tone: 'ok' };
        s.confirmed = lsn;
        s.retained = '1 GB';
        s.disk = 41;
        const l = orderLines();
        setLines(s.cache, l.cache, 'đồng bộ');
        setLines(s.search, [...l.search, 'products/77'], 'đồng bộ');
        setLines(s.dw, ['1001 u shipped', '1003 c new', '(bản trùng: MERGE bỏ qua)'], 'đồng bộ');
        fanOut('u, c');
        s.hl = ['cache', 'search', 'dw', 'db'];
      },
    );
  } else {
    r.step(
      {
        title: 'Vận hành ổn định: theo dõi độ trễ và slot',
        note: (
          <>
            <p>
              Connector khoẻ, slot luôn được xác nhận gần đầu WAL, lượng WAL giữ lại chỉ vài MB. Hai chỉ số cần vẽ trên dashboard: độ trễ
              end-to-end (thời điểm commit trong <code>source.ts_ms</code> so với lúc đích áp dụng) và dung lượng WAL slot giữ lại.
            </p>
            <p>
              Một bẫy ít người biết: nếu bảng được theo dõi ít thay đổi nhưng DB có bảng khác ghi nhiều, slot vẫn đứng yên và giữ WAL. Bật{' '}
              <code>heartbeat.interval.ms</code> (có thể kèm <code>heartbeat.action.query</code>) để connector định kỳ xác nhận LSN mới.
            </p>
            <p className="muted">Bật "Connector chết" trong Inputs để xem chuyện gì xảy ra khi slot không có người đọc.</p>
          </>
        ),
        code: conn('heartbeat.interval.ms'),
        log: log.ok('lag p99 = 180 ms, slot giữ 16 MB WAL'),
      },
      () => {
        s.pkts = [];
        s.retained = '16 MB';
        s.hl = ['db', 'dbz'];
      },
    );
  }

  r.step(
    {
      title: 'So với dual write và polling',
      note: (
        <ul>
          <li>
            <b>Dual write</b> (app tự ghi mọi nơi): không nguyên tử, bỏ sót thay đổi không đi qua app, mỗi đích mới là một lần sửa code.
          </li>
          <li>
            <b>Polling</b> (<code>SELECT … WHERE updated_at &gt; ?</code> mỗi phút): đơn giản, nhưng không thấy DELETE, bỏ sót các lần đổi
            giữa hai lần quét, tốn tải DB, và <code>updated_at</code> lệch thứ tự commit có thể làm sót dòng.
          </li>
          <li>
            <b>CDC</b>: thấy mọi thay đổi đã commit, đúng thứ tự, độ trễ thấp, không sửa app. Đổi lại: thêm Kafka Connect, slot phải giám
            sát, schema bảng thành hợp đồng với bên ngoài.
          </li>
        </ul>
      ),
      log: log.os('CDC = đọc WAL, không sửa app'),
    },
    () => {
      s.pkts = [];
      s.hl = [];
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            CDC biến WAL của Postgres thành luồng sự kiện: <b>slot</b> nhớ vị trí đọc, <b>pgoutput</b> giải mã, <b>Debezium</b> đẩy lên{' '}
            <b>một topic mỗi bảng</b>, mỗi đích là một consumer group idempotent. Bắt đầu bằng snapshot, rồi streaming liên tục.
          </p>
          <p>
            Thử tắt <b>Connector chết</b> và <b>Đổi schema</b> trong Inputs. Nhớ kỹ: slot không có người đọc thì WAL bị giữ mãi, và đĩa DB đầy
            là sự cố của <b>cả hệ thống</b>.
          </p>
        </>
      ),
      log: log.ok('Postgres → Kafka → cache, search, warehouse'),
    },
    () => {
      s.pkts = [];
      s.hl = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const PKT: Record<At, [number, number]> = {
  'app-db': [120, 152],
  'db-dbz': [355, 250],
  'dbz-db': [355, 318],
  'dbz-kafka': [555, 236],
  'dbz-reg': [455, 362],
  'k-cache': [780, 112],
  'k-search': [780, 272],
  'k-dw': [780, 432],
};

function SinkBox({ x, y, title, sub, sink, active }: { x: number; y: number; title: string; sub: string; sink: Sink; active: boolean }) {
  return (
    <Box x={x} y={y} w={150} h={150} title={title} sub={sub} tone="ok" active={active}>
      <Pill x={12} y={48} text={sink.status} tone={sink.tone} solid={sink.tone === 'danger'} />
      {sink.lines.length === 0 && (
        <text x={12} y={92} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
          (chưa có dữ liệu)
        </text>
      )}
      {sink.lines.slice(-3).map((l, i) => (
        <text key={i} x={12} y={92 + i * 18} className="mono" fontSize={10.5}>
          {l}
        </text>
      ))}
    </Box>
  );
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const h = (k: string) => s.hl.includes(k);
  const has = (a: At) => s.pkts.some((p) => p.at === a);
  const walShown = s.wal.slice(-5);
  const hidden = s.wal.length - walShown.length;
  const diskTone: Tone = s.disk >= 85 ? 'danger' : s.disk >= 60 ? 'kernel' : 'ok';
  const msgs = (list: Msg[], max: number) => list.slice(-max);
  return (
    <Stage label="Change Data Capture từ Postgres qua Debezium vào Kafka">
      <Label x={20} y={30} size={16} weight={700}>
        CDC: Postgres WAL → Debezium → Kafka → các đích
      </Label>

      {/* Dây */}
      <Wire from={[120, 130]} to={[120, 172]} tone="app" arrow="end" active={has('app-db')} />
      <Wire from={[340, 262]} to={[372, 262]} tone="hw" arrow="end" active={has('db-dbz')} />
      <Wire from={[372, 306]} to={[340, 306]} tone="ok" arrow="end" active={has('dbz-db')} />
      <Wire from={[540, 236]} to={[572, 236]} tone="dns" arrow="end" active={has('dbz-kafka')} />
      <Wire from={[455, 340]} to={[455, 385]} tone="dns" arrow="end" active={has('dbz-reg')} />
      <Wire from={[768, 112]} to={[792, 112]} tone="dns" arrow="end" active={has('k-cache')} />
      <Wire from={[768, 272]} to={[792, 272]} tone="dns" arrow="end" active={has('k-search')} />
      <Wire from={[768, 432]} to={[792, 432]} tone="dns" arrow="end" active={has('k-dw')} />

      {/* App */}
      <Box x={20} y={45} w={320} h={85} title="Order service" sub="chỉ ghi Postgres" tone="app" active={h('app')}>
        <Pill x={190} y={10} text={s.app.status} tone={s.app.tone} />
      </Box>

      {/* Postgres */}
      <Box x={20} y={172} w={320} h={350} title="PostgreSQL" sub="primary · wal_level=logical" tone="hw" active={h('db')} />
      <Html x={32} y={222} w={296} h={124}>
        <MiniTable
          title="orders"
          tone="hw"
          head={s.coupon ? ['id', 'status', 'total', 'coupon'] : ['id', 'status', 'total']}
          rows={s.orders.map((o) => (s.coupon ? [o.id, o.status, o.total, o.coupon || '-'] : [o.id, o.status, o.total]))}
        />
      </Html>
      <Label x={32} y={366} size={14} weight={600}>
        WAL {hidden > 0 ? `(+${hidden} bản ghi trước)` : ''}
      </Label>
      <Slots
        x={32}
        y={374}
        slotW={54}
        slotH={26}
        capacity={5}
        items={walShown.map((w) => ({
          id: `w${w.lsn}`,
          text: w.text,
          tone: w.lsn <= s.confirmed ? 'ok' : s.slotActive ? 'muted' : 'danger',
        }))}
      />
      <Label x={32} y={422} size={13} mono>
        slot debezium: {s.slotCreated ? (s.slotActive ? 'active' : 'INACTIVE') : 'chưa tạo'}
      </Label>
      <Label x={32} y={441} size={13} mono tone={s.disk >= 85 ? 'danger' : undefined}>
        confirmed {hex(s.confirmed || 0x1a0)} · giữ {s.retained}
      </Label>
      <Label x={32} y={470} size={13} weight={600}>
        Đĩa DB
      </Label>
      <g className={`tone-${diskTone}`}>
        <rect x={90} y={458} width={236} height={16} rx={5} style={{ fill: 'none', stroke: 'var(--line-2)' }} />
        <rect
          x={90}
          y={458}
          width={(236 * s.disk) / 100}
          height={16}
          rx={5}
          style={{ fill: 'var(--tone)', opacity: h('disk') ? 1 : 0.75, transition: 'width var(--dur)' }}
        />
      </g>
      <Label x={326} y={496} size={13} anchor="end" tone={diskTone} weight={700}>
        {s.disk}%{s.disk >= 85 ? ' · sắp đầy!' : ''}
      </Label>

      {/* Debezium */}
      <Box x={372} y={172} w={168} h={168} title="Debezium" sub="trong Kafka Connect" tone="kernel" active={h('dbz')}>
        <Pill x={12} y={50} text={s.dbz.status} tone={s.dbz.tone} solid={s.dbz.tone !== 'muted'} />
        <text x={12} y={102} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
          snapshot → streaming
        </text>
        <text x={12} y={122} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
          offset = LSN đã gửi
        </text>
      </Box>
      <Box x={372} y={385} w={168} h={100} title="Schema Registry" tone="dns" active={h('reg')} dashed={!s.schema}>
        <text x={12} y={58} className="mono" fontSize={11}>
          {s.schema || '(trống)'}
        </text>
        <text x={12} y={80} className="label" fontSize={12} style={{ fill: 'var(--muted)' }}>
          compat: BACKWARD
        </text>
      </Box>

      {/* Kafka */}
      <Box x={572} y={45} w={196} h={477} title="Kafka" sub="topic theo bảng" tone="dns" active={h('kafka')} />
      <Label x={584} y={104} size={13} weight={600} mono>
        shop.public.orders
      </Label>
      {s.topics.orders.length === 0 && (
        <Label x={584} y={128} size={13} tone="muted">
          (trống)
        </Label>
      )}
      {msgs(s.topics.orders, 7).map((m, i) => (
        <g key={m.key} className={`tone-${m.tone}`}>
          <rect x={584} y={114 + i * 30} width={172} height={24} rx={6} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.4 }} />
          <text x={594} y={131 + i * 30} fontSize={11.5} fontWeight={600} className="mono">
            {m.text}
          </text>
        </g>
      ))}
      <Label x={584} y={350 + 70} size={13} weight={600} mono>
        shop.public.products
      </Label>
      {s.topics.products.length === 0 && (
        <Label x={584} y={444} size={13} tone="muted">
          (trống)
        </Label>
      )}
      {msgs(s.topics.products, 2).map((m, i) => (
        <g key={m.key} className={`tone-${m.tone}`}>
          <rect x={584} y={430 + i * 30} width={172} height={24} rx={6} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.4 }} />
          <text x={594} y={447 + i * 30} fontSize={11.5} fontWeight={600} className="mono">
            {m.text}
          </text>
        </g>
      ))}

      {/* Đích */}
      <SinkBox x={792} y={45} title="Redis" sub="cache-updater" sink={s.cache} active={h('cache')} />
      <SinkBox x={792} y={208} title="Elasticsearch" sub="search-indexer" sink={s.search} active={h('search')} />
      <SinkBox x={792} y={372} title="Warehouse" sub="sink connector" sink={s.dw} active={h('dw')} />

      {s.pkts.map((p) => (
        <Packet key={p.key} x={PKT[p.at][0]} y={PKT[p.at][1]} layers={[{ text: p.text, tone: p.tone }]} />
      ))}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần CDC?</h2>
      <p>
        Hệ thống thật hiếm khi chỉ có một chỗ lưu dữ liệu. Cùng một đơn hàng cần nằm trong DB chính, trong cache, trong search index, trong
        data warehouse, và đôi khi trong DB của service khác. Câu hỏi là: <b>làm sao để các bản sao đó đi theo DB chính</b>, không sót, không
        sai thứ tự, mà không biến code app thành một mớ lệnh ghi song song?
      </p>
      <p>
        Database vốn đã có câu trả lời bên trong: <b>write-ahead log</b>. WAL ghi thay đổi trước khi commit; record của các transaction có thể
        xen kẽ nhau. Logical decoding gom và phát các transaction đã commit theo thứ tự commit
        (xem <a href="#/lesson/wal-recovery">WAL & recovery</a>). Replica dùng chính WAL để sao chép (
        <a href="#/lesson/replication">Replication</a>). CDC dùng nó cho mục đích khác: <b>biến WAL thành luồng sự kiện</b> mà hệ thống nào
        cũng đọc được.
      </p>

      <h2>Cách hoạt động (Postgres + Debezium)</h2>
      <ol>
        <li>
          <b>
            <code>wal_level = logical</code>
          </b>
          : Postgres ghi thêm thông tin để giải mã WAL thành thay đổi ở mức dòng.
        </li>
        <li>
          <b>Publication</b>: chọn bảng được phát. <b>Replication slot</b>: lưu trên server vị trí (LSN) người đọc đã xác nhận, và giữ WAL
          từ đó trở đi.
        </li>
        <li>
          <b>Output plugin</b> (<code>pgoutput</code> có sẵn, hoặc <code>wal2json</code>, <code>decoderbufs</code>): tiến trình walsender giải
          mã WAL đã commit thành INSERT/UPDATE/DELETE theo dòng.
        </li>
        <li>
          <b>Debezium</b> (chạy trong Kafka Connect, hoặc Debezium Server/embedded): snapshot ban đầu, sau đó streaming; mỗi thay đổi thành
          một message vào topic <code>prefix.schema.table</code>, key là khoá chính.
        </li>
        <li>
          Debezium lưu offset (LSN) trong Kafka và định kỳ xác nhận LSN với Postgres để slot tiến lên, WAL cũ được dọn.
        </li>
        <li>Mỗi đích là một consumer group: cache, search, warehouse, service khác. Thêm đích không cần đụng app.</li>
      </ol>
      <p>Một message của Debezium (đã rút gọn):</p>
      <pre>
        <code>{`key:   { "id": 1001 }
value: {
  "op": "u",                       // c=create, u=update, d=delete, r=read (snapshot)
  "before": { "id": 1001 },        // đủ cột cũ nếu REPLICA IDENTITY FULL
  "after":  { "id": 1001, "status": "paid", "total": 450000 },
  "source": { "lsn": 24023128, "txId": 771, "ts_ms": 1764380000123, "table": "orders" },
  "ts_ms": 1764380000180           // lúc Debezium xử lý → lag = 57 ms
}`}</code>
      </pre>

      <h2>Snapshot rồi streaming</h2>
      <p>
        Slot chỉ chứa thay đổi kể từ lúc tạo. Dữ liệu cũ phải được đọc bằng snapshot. Debezium tạo slot, lấy snapshot nhất quán đúng tại LSN
        của slot, đọc từng bảng (phát <code>op = r</code>), rồi stream từ LSN đó. Kết quả: không khe hở, không trùng (trong điều kiện bình
        thường).
      </p>
      <ul>
        <li>
          Bảng lớn (hàng trăm GB) làm snapshot chạy hàng giờ, và trong lúc đó slot giữ WAL. Debezium có <b>incremental snapshot</b> (gửi tín
          hiệu qua bảng signal) để snapshot từng khúc xen kẽ với streaming, có thể chạy lại cho một bảng mà không dừng connector.
        </li>
        <li>
          <code>snapshot.mode</code>: <code>initial</code> (mặc định), <code>no_data</code> (chỉ stream, bỏ dữ liệu cũ), <code>when_needed</code>{' '}
          (snapshot lại nếu offset không còn hợp lệ, ví dụ slot đã bị xoá).
        </li>
      </ul>

      <h2>So sánh các cách đồng bộ</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Dual write</th>
            <th>Polling theo updated_at</th>
            <th>Outbox</th>
            <th>CDC</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Mất thay đổi khi sập giữa chừng</td>
            <td>Có</td>
            <td>Có thể (commit muộn vượt watermark)</td>
            <td>Không</td>
            <td>Không</td>
          </tr>
          <tr>
            <td>Thấy DELETE</td>
            <td>Nếu app nhớ</td>
            <td>Không (trừ soft delete)</td>
            <td>Nếu app ghi sự kiện</td>
            <td>Có</td>
          </tr>
          <tr>
            <td>Thấy thay đổi ngoài app (psql, migration)</td>
            <td>Không</td>
            <td>Có, nếu cập nhật updated_at</td>
            <td>Không</td>
            <td>Có</td>
          </tr>
          <tr>
            <td>Độ trễ</td>
            <td>Thấp</td>
            <td>Bằng chu kỳ quét</td>
            <td>Chu kỳ relay hoặc CDC</td>
            <td>Thấp (ms – giây)</td>
          </tr>
          <tr>
            <td>Sự kiện mang ý nghĩa nghiệp vụ</td>
            <td>Có</td>
            <td>Không</td>
            <td>Có (OrderPlaced)</td>
            <td>Không: chỉ là "dòng đổi"</td>
          </tr>
        </tbody>
      </table>
      <p>
        Điểm cuối rất quan trọng. CDC trên bảng nghiệp vụ phát ra <b>chi tiết lưu trữ</b>: tên cột, cách chuẩn hoá bảng. Muốn phát sự kiện
        nghiệp vụ cho service khác, kết hợp: app ghi bảng <code>outbox</code> trong transaction, CDC đọc bảng outbox (Debezium Outbox Event
        Router). Xem <a href="#/lesson/transactional-outbox">Transactional outbox</a>. CDC thô trên bảng nghiệp vụ hợp nhất cho dữ liệu "của
        chính mình": cache, search, warehouse.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Slot mồ côi làm đầy đĩa.</b> Connector chết, thử nghiệm xong quên xoá slot, môi trường staging bị tắt: WAL giữ mãi. Đặt{' '}
          <code>max_slot_wal_keep_size</code> (PG13+) và cảnh báo trên dung lượng WAL slot giữ. Khi slot bị vô hiệu hoá (
          <code>wal_status = lost</code>), connector phải snapshot lại.
        </li>
        <li>
          <b>Failover mất slot.</b> Trước PG17, logical slot không được sao chép sang standby: sau failover, slot không còn, connector không
          biết đọc tiếp từ đâu. PG17 có <b>failover slots</b> (<code>failover = true</code> + <code>sync_replication_slots</code>); bản cũ hơn
          dùng extension như pg_failover_slots, hoặc chấp nhận snapshot lại.
        </li>
        <li>
          <b>Coi CDC là exactly-once.</b> Nó là at-least-once: connector restart có thể phát lại vài sự kiện. Consumer phải idempotent (upsert
          theo khoá, so version/LSN).
        </li>
        <li>
          <b>Transaction lớn.</b> Một <code>UPDATE</code> 10 triệu dòng sinh 10 triệu sự kiện, cùng lúc. Kafka, consumer và đích phải chịu
          được đợt dồn này; nếu được, cập nhật theo lô nhỏ.
        </li>
        <li>
          <b>Thiếu khoá chính.</b> Bảng không có PK thì UPDATE/DELETE không biết dòng nào (và message không có key). Đặt PK hoặc REPLICA
          IDENTITY phù hợp.
        </li>
        <li>
          <b>TOAST.</b> Cột lớn (text/jsonb dài) không đổi trong UPDATE sẽ không có trong WAL; Debezium điền giá trị giữ chỗ{' '}
          <code>__debezium_unavailable_value</code>. Consumer ghi đè nguyên document sẽ làm hỏng dữ liệu, trừ khi dùng REPLICA IDENTITY FULL
          hoặc xử lý giá trị giữ chỗ.
        </li>
        <li>
          <b>Đổi schema phá vỡ.</b> Đổi tên cột là đổi API của mọi consumer. Áp dụng expand/contract như{' '}
          <a href="#/lesson/zero-downtime-migration">Zero-downtime migration</a>.
        </li>
      </ul>

      <h2>Góc senior</h2>
      <ul>
        <li>
          <b>Thứ tự chỉ được đảm bảo theo key.</b> Kafka giữ thứ tự trong một partition; Debezium dùng PK làm key nên mọi thay đổi của đơn 1001
          có thứ tự. Thay đổi của hai bảng (orders và order_items) nằm ở hai topic, consumer không thấy chúng như một transaction. Cần ranh
          giới transaction thì bật <code>provide.transaction.metadata</code>, hoặc dùng outbox với một sự kiện gói cả aggregate.
        </li>
        <li>
          <b>Cache qua CDC</b>: SET từ <code>after</code> cần xử lý tuần tự theo key và kiểm tra version khi replay hoặc retry; consumer chạy
          song song vẫn có thể hoàn tất ngược thứ tự. DEL key để lần đọc sau nạp lại từ DB giúp giảm việc quản lý bản sao, nhưng vẫn còn
          race reader nạp dữ liệu cũ sau DEL (xem <a href="#/lesson/cache-aside">cache-aside</a>).
        </li>
        <li>
          <b>Chi phí trên primary</b>: walsender giải mã tốn CPU, slot giữ WAL tốn đĩa. Với nhiều connector, mỗi cái một slot. Postgres 16+
          cho phép logical decoding trên standby, giảm tải cho primary.
        </li>
        <li>
          <b>Backfill và tái xử lý</b>: topic có compaction (giữ bản mới nhất mỗi key) trở thành "bảng" có thể đọc lại từ đầu để dựng đích mới,
          gần giống <a href="#/lesson/cqrs-event-sourcing">projection</a> trong event sourcing.
        </li>
        <li>
          <b>Dữ liệu nhạy cảm</b>: CDC chép mọi cột ra Kafka. Dùng <code>column.exclude.list</code> hoặc mask/hash cột (email, số điện thoại)
          ngay ở connector, đừng để PII rải khắp các topic.
        </li>
      </ul>

      <h2>Thực hành: tự quan sát</h2>
      <pre>
        <code>{`-- Postgres: thử logical decoding không cần Debezium
SELECT pg_create_logical_replication_slot('demo', 'test_decoding');
UPDATE orders SET status = 'paid' WHERE id = 1001;
SELECT * FROM pg_logical_slot_peek_changes('demo', NULL, NULL);
--  table public.orders: UPDATE: id[integer]:1001 status[text]:'paid' ...
SELECT pg_drop_replication_slot('demo');   -- NHỚ xoá slot thử nghiệm!

-- Slot nào đang giữ WAL, còn active không, trạng thái WAL?
SELECT slot_name, plugin, active, wal_status, safe_wal_size,
  pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)) AS retained
FROM pg_replication_slots;`}</code>
      </pre>
      <pre>
        <code>{`# Kafka Connect REST API
curl -s localhost:8083/connectors/shop-cdc/status | jq   # RUNNING / FAILED + stacktrace
curl -X POST localhost:8083/connectors/shop-cdc/tasks/0/restart

# Xem sự kiện trên topic
kafka-console-consumer --bootstrap-server kafka:9092 \\
  --topic shop.public.orders --from-beginning --property print.key=true`}</code>
      </pre>
      <p>
        Cảnh báo nên có: task connector không RUNNING; WAL slot giữ &gt; ngưỡng (vd 20% dung lượng đĩa); độ trễ end-to-end (
        <code>ts_ms</code> - <code>source.ts_ms</code>) vượt SLO; consumer lag trên từng topic.
      </p>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>CDC khác polling theo updated_at thế nào?</b> CDC đọc log nên thấy mọi thay đổi đã commit, cả DELETE, đúng thứ tự, không bỏ sót
          lần đổi trung gian, tải DB thấp. Polling bỏ sót DELETE và các lần đổi giữa hai lần quét, còn có thể sót dòng do updated_at không
          trùng thứ tự commit.
        </li>
        <li>
          <b>Connector CDC chết cả cuối tuần thì chuyện gì xảy ra?</b> Replication slot giữ toàn bộ WAL kể từ LSN đã xác nhận, đĩa DB đầy
          dần; đầy hẳn thì Postgres ngừng ghi. Phòng bằng cảnh báo slot và <code>max_slot_wal_keep_size</code>.
        </li>
        <li>
          <b>CDC có cho exactly-once không?</b> Không, at-least-once. Consumer idempotent theo khoá chính và LSN.
        </li>
        <li>
          <b>Khi nào dùng outbox thay vì CDC trực tiếp trên bảng?</b> Khi phát sự kiện nghiệp vụ cho service khác: tránh lộ schema nội bộ và
          có sự kiện mang ý nghĩa. Thường kết hợp cả hai: CDC đọc bảng outbox.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'cdc',
  section: 'dist',
  order: 609,
  level: 'Senior',
  title: 'Change Data Capture (CDC)',
  short: 'CDC',
  summary: 'Đọc WAL của database để phát sự kiện mỗi khi dữ liệu thay đổi, đồng bộ sang cache, search và data warehouse.',
  code: [
    { name: 'setup.sql', lang: 'text', source: SQL, caption: 'Cấu hình Postgres và lệnh app chạy' },
    { name: 'connector.json', lang: 'text', source: CONN, caption: 'Debezium connector (Kafka Connect)' },
    { name: 'consumer', lang: 'go', source: '', variants: CONSUMER, caption: 'Một consumer idempotent' },
  ],
  inputs: [
    { key: 'down', label: 'Connector chết (slot không ai đọc)', type: 'toggle', hint: 'Kafka Connect sập cả cuối tuần: WAL bị giữ lại' },
    { key: 'schema', label: 'Đổi schema (ADD COLUMN)', type: 'toggle', hint: 'Debezium đăng ký schema mới với Schema Registry' },
  ],
  defaults: { down: true, schema: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'App ghi DB' },
    { tone: 'hw', label: 'PostgreSQL · WAL' },
    { tone: 'kernel', label: 'Debezium · snapshot · đọc bù' },
    { tone: 'dns', label: 'Kafka · sự kiện thay đổi' },
    { tone: 'ok', label: 'Đích đồng bộ · WAL đã xác nhận' },
    { tone: 'danger', label: 'Connector chết · WAL bị giữ · dữ liệu cũ' },
  ],
};

export default lesson;
