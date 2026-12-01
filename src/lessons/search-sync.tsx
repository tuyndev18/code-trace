import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Mode = 'dual' | 'outbox' | 'cdc';
type Fault = 'none' | 'timeout' | 'reorder';
type At = 'api' | 'db' | 'kafka' | 'idx' | 'es' | 'bypass';

interface Doc {
  price: number;
  ver: number;
}
interface Line {
  text: string;
  tone: Tone;
}

interface S {
  db: Doc;
  /** Bản ghi sự kiện phía nguồn: dòng outbox hoặc bản ghi WAL. */
  src: { text: string; done: boolean }[];
  topic: { off: number; text: string; redo?: boolean }[];
  /** Offset đã commit (offset kế tiếp sẽ đọc nếu consumer khởi động lại). */
  committed: number;
  api: Line;
  idx: Line;
  reqs: string[];
  targets: string;
  v1: Doc | null;
  v2: Doc | null;
  v2on: boolean;
  alias: 'v1' | 'v2';
  pkt: { key: string; at: At; text: string; tone: Tone } | null;
  lag: number[];
  hl: string[];
  backfill: number | null;
  recon: { checked: number; bad: number; fixed: boolean } | null;
  verdict: Line | null;
}

const ID = 1042;
const P0 = 300000;
const P1 = 199000;
const P2 = 219000;
const P3 = 249000;

const vnd = (n: number) => n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.') + 'đ';
const k = (n: number) => `${n / 1000}k`;

/* ---------------- Code ---------------- */

const SYNC: CodeFile['variants'] = {
  go: {
    file: 'indexer.go',
    source: `// Cách ngây thơ: dual write trong handler (pgx + go-elasticsearch)
func UpdatePriceDual(ctx context.Context, id, price int64) error {
	_, err := db.Exec(ctx, "UPDATE products SET price=$1, version=version+1 WHERE id=$2", price, id) «dual-db»
	if err != nil { return err } // autocommit: tới đây DB đã đổi «dual-db»
	_, err = es.Index("products", esutil.NewJSONReader(map[string]int64{"price": price}), «dual-es»
		es.Index.WithDocumentID(strconv.FormatInt(id, 10))) // timeout ở đây: DB không quay lại được «dual-es»
	return err
}

// Cách đúng: indexer đọc Kafka (key = product_id), ghi ES theo version
func HandleEvent(ctx context.Context, m kafka.Message) error { «consume»
	var p Product // đọc bản MỚI NHẤT từ DB, không tin payload sự kiện «load»
	err := db.QueryRow(ctx, "SELECT id, name, price, version FROM products WHERE id=$1", string(m.Key)). «load»
		Scan(&p.ID, &p.Name, &p.Price, &p.Version) «load»
	if err != nil { return err }
	for _, idx := range writeIndices { // bình thường [products_v1]; lúc reindex [v1, v2] «index»
		res, err := es.Index(idx, esutil.NewJSONReader(p), es.Index.WithDocumentID(string(m.Key)), «index»
			es.Index.WithVersion(int(p.Version)), es.Index.WithVersionType("external")) «index»
		if err != nil || (res.IsError() && res.StatusCode != 409) { «fail»
			return fmt.Errorf("es %s: %v", idx, err) // timeout/429/5xx: KHÔNG commit, giao lại «fail»
		}
		res.Body.Close() // 409 version_conflict: ES đã có bản mới hơn hoặc bằng → bỏ qua «conflict»
	}
	return reader.CommitMessages(ctx, m) «commit»
}
`,
  },
  node: {
    file: 'indexer.ts',
    source: `// Cách ngây thơ: dual write trong handler (pg + @elastic/elasticsearch)
async function updatePriceDual(id: number, price: number) {
  await pool.query("UPDATE products SET price=$1, version=version+1 WHERE id=$2", [price, id]); «dual-db»
  // autocommit: tới đây DB đã đổi «dual-db»
  await es.index({ index: "products", id: String(id), document: { price } }); // timeout: DB không quay lại được «dual-es»
}

// Cách đúng: indexer đọc Kafka (key = product_id), ghi ES theo version
await consumer.run({ autoCommit: false, eachMessage: async ({ topic, partition, message }) => { «consume»
  const id = message.key!.toString();
  const { rows: [p] } = await pool.query( // đọc bản MỚI NHẤT từ DB, không tin payload «load»
    "SELECT id, name, price, version FROM products WHERE id=$1", [id]); «load»
  for (const index of writeIndices) { // bình thường [products_v1]; lúc reindex [v1, v2] «index»
    try {
      await es.index({ index, id, document: p, version: Number(p.version), version_type: "external" }); «index»
    } catch (e: any) {
      if (e.meta?.statusCode !== 409) throw e; // timeout/429/5xx: không commit, kafkajs giao lại «fail»
      // 409 version_conflict: ES đã có bản mới hơn hoặc bằng → bỏ qua «conflict»
    }
  }
  await consumer.commitOffsets([{ topic, partition, offset: (BigInt(message.offset) + 1n).toString() }]); «commit»
} });
`,
  },
  java: {
    file: 'SearchIndexer.java',
    source: `// Cách ngây thơ: dual write trong service (JdbcTemplate autocommit + ElasticsearchClient)
public void updatePriceDual(long id, long price) throws IOException {
    jdbc.update("UPDATE products SET price=?, version=version+1 WHERE id=?", price, id); «dual-db»
    // autocommit: tới đây DB đã đổi «dual-db»
    es.index(i -> i.index("products").id(String.valueOf(id)).document(Map.of("price", price))); // timeout? «dual-es»
}

// Cách đúng: indexer đọc Kafka (key = product_id), ghi ES theo version
@KafkaListener(topics = "product-changes", groupId = "search-indexer") // AckMode.MANUAL «consume»
public void onEvent(ConsumerRecord<String, String> rec, Acknowledgment ack) throws IOException { «consume»
    Product p = jdbc.queryForObject( // đọc bản MỚI NHẤT từ DB, không tin payload «load»
        "SELECT id, name, price, version FROM products WHERE id=?", PRODUCT, Long.parseLong(rec.key())); «load»
    for (String index : writeIndices) { // bình thường [products_v1]; lúc reindex [v1, v2] «index»
        try {
            es.index(i -> i.index(index).id(rec.key()).document(p) «index»
                .version(p.version()).versionType(VersionType.External)); «index»
        } catch (ElasticsearchException e) {
            if (e.status() != 409) throw e; // 429/5xx/timeout: không ack, container seek lại «fail»
            // 409 version_conflict: ES đã có bản mới hơn hoặc bằng → bỏ qua «conflict»
        }
    }
    ack.acknowledge(); «commit»
}
`,
  },
  csharp: {
    file: 'SearchIndexer.cs',
    source: `// Cách ngây thơ: dual write trong handler (Dapper + Elastic.Clients.Elasticsearch)
async Task UpdatePriceDual(long id, long price)
{
    await db.ExecuteAsync("UPDATE products SET price=@price, version=version+1 WHERE id=@id", new { id, price }); «dual-db»
    // autocommit: tới đây DB đã đổi «dual-db»
    await es.IndexAsync(new { price }, i => i.Index("products").Id(id)); // timeout: DB không quay lại được «dual-es»
}

// Cách đúng: indexer đọc Kafka (key = product_id), ghi ES theo version
while (!ct.IsCancellationRequested) «consume»
{
    var cr = consumer.Consume(ct); // EnableAutoCommit = false «consume»
    var p = await db.QuerySingleAsync<Product>( // đọc bản MỚI NHẤT từ DB, không tin payload «load»
        "SELECT id, name, price, version FROM products WHERE id=@id", new { id = long.Parse(cr.Message.Key) }); «load»
    foreach (var index in writeIndices) // bình thường [products_v1]; lúc reindex [v1, v2] «index»
    {
        var res = await es.IndexAsync(p, i => i.Index(index).Id(p.Id) «index»
            .Version(p.Version).VersionType(VersionType.External)); «index»
        if (res.ApiCallDetails.HttpStatusCode == 409) continue; // ES đã có bản mới hơn: bỏ qua «conflict»
        if (!res.IsValidResponse) throw new RetryLaterException(index); // không commit, chạy lại từ offset cũ «fail»
    }
    consumer.Commit(cr); «commit»
}
`,
  },
  rust: {
    file: 'indexer.rs',
    source: `// Cách ngây thơ: dual write trong handler (sqlx + elasticsearch crate)
async fn update_price_dual(db: &PgPool, es: &Elasticsearch, id: i64, price: i64) -> anyhow::Result<()> {
    sqlx::query("UPDATE products SET price=$1, version=version+1 WHERE id=$2") «dual-db»
        .bind(price).bind(id).execute(db).await?; // autocommit: tới đây DB đã đổi «dual-db»
    es.index(IndexParts::IndexId("products", &id.to_string())) «dual-es»
        .body(json!({ "price": price })).send().await?; // timeout: DB không quay lại được «dual-es»
    Ok(())
}

// Cách đúng: indexer đọc Kafka (key = product_id), ghi ES theo version
loop {
    let m = consumer.recv().await?; // enable.auto.commit=false «consume»
    let id: i64 = std::str::from_utf8(m.key().unwrap_or_default())?.parse()?; «consume»
    let p: Product = sqlx::query_as("SELECT id, name, price, version FROM products WHERE id=$1") «load»
        .bind(id).fetch_one(&db).await?; // bản MỚI NHẤT, không tin payload «load»
    for index in &write_indices { // bình thường [products_v1]; lúc reindex [v1, v2] «index»
        let res = es.index(IndexParts::IndexId(index, &id.to_string())).body(&p) «index»
            .version(p.version).version_type(VersionType::External).send().await?; «index»
        match res.status_code().as_u16() {
            409 => continue, // ES đã có bản mới hơn hoặc bằng: bỏ qua «conflict»
            s if s >= 300 => anyhow::bail!("es {index}: {s}"), // không commit, chạy lại từ offset cũ «fail»
            _ => {}
        }
    }
    consumer.commit_message(&m, CommitMode::Async)?; «commit»
}
`,
  },
};

const SQL = `-- Nguồn sự thật: version tăng mỗi lần sửa (dùng làm external version cho ES)
CREATE TABLE products (
  id bigint PRIMARY KEY, name text NOT NULL, price bigint NOT NULL,
  version bigint NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON products (updated_at);

-- Outbox: sự kiện ghi CÙNG transaction với dữ liệu
BEGIN;
UPDATE products SET price = 199000, version = version + 1, updated_at = now()
 WHERE id = 1042;
INSERT INTO outbox (aggregate_id, type) VALUES (1042, 'ProductChanged');
COMMIT;  -- cả hai cùng có, hoặc cùng không

-- CDC: Debezium đọc WAL qua publication + replication slot
ALTER SYSTEM SET wal_level = logical;          -- cần restart
CREATE PUBLICATION search_pub FOR TABLE products;
SELECT slot_name, active,
       pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)) AS wal_giu_lai
  FROM pg_replication_slots;

-- Backfill theo keyset, lô 5.000 dòng (không dùng OFFSET)
SELECT id, name, price, version FROM products
 WHERE id > $1 ORDER BY id LIMIT 5000;

-- Đối chiếu mỗi giờ: những gì vừa sửa, so version với ES (_mget)
SELECT id, version FROM products
 WHERE updated_at > now() - interval '2 hours';
`;

const ES = `# Ghi có version: ES chỉ nhận khi version mới > version đang có
PUT products_v1/_doc/1042?version=9&version_type=external
{ "name": "Áo thun basic", "price": 219000 }
# → 409 version_conflict_engine_exception nếu ES đã có version >= 9

# Đổi analyzer = index mới (không sửa được analyzer của field đã có)
PUT products_v2
{ "settings": { "number_of_replicas": 0, "refresh_interval": "-1",
    "analysis": { "analyzer": { "vi_fold": { "tokenizer": "standard",
      "filter": ["lowercase", "asciifolding"] } } } },
  "mappings": { "properties": {
    "name":  { "type": "text", "analyzer": "vi_fold" },
    "price": { "type": "long" } } } }

# Backfill xong: bật lại replica + refresh, so số lượng với DB
PUT products_v2/_settings
{ "index": { "number_of_replicas": 1, "refresh_interval": "1s" } }
GET products_v2/_count            # → 2000000 = SELECT count(*)

# Chuyển alias nguyên tử: một request, hai action
POST _aliases
{ "actions": [
  { "remove": { "index": "products_v1", "alias": "products" } },
  { "add":    { "index": "products_v2", "alias": "products" } } ] }

# Đo lag của indexer
kafka-consumer-groups.sh --describe --group search-indexer
# TOPIC            PARTITION  CURRENT-OFFSET  LOG-END-OFFSET  LAG
# product-changes  3          43              43              0
`;

/* ---------------- Build ---------------- */

const MODE_NAME: Record<Mode, string> = { dual: 'Dual write', outbox: 'Transactional outbox', cdc: 'CDC (Debezium)' };

function build(inputs: Record<string, unknown>) {
  const mode = (['dual', 'outbox', 'cdc'].includes(String(inputs.sync)) ? String(inputs.sync) : 'dual') as Mode;
  const fault = (['none', 'timeout', 'reorder'].includes(String(inputs.fault)) ? String(inputs.fault) : 'timeout') as Fault;
  const reindex = inputs.reindex === true || inputs.reindex === 'true';
  const dual = mode === 'dual';
  const cdc = mode === 'cdc';

  const r = recorder<S>({
    db: { price: P0, ver: 7 },
    src: [],
    topic: [],
    committed: 41,
    api: { text: 'rảnh', tone: 'muted' },
    idx: { text: dual ? 'không dùng' : 'chờ sự kiện', tone: 'muted' },
    reqs: [],
    targets: 'v1',
    v1: { price: P0, ver: 7 },
    v2: null,
    v2on: false,
    alias: 'v1',
    pkt: null,
    lag: dual ? [] : [0.5, 0.4, 0.6],
    hl: [],
    backfill: null,
    recon: null,
    verdict: null,
  });
  const s = r.state;
  const esDoc = () => (s.alias === 'v1' ? s.v1 : s.v2);
  const off = () => 41 + s.topic.length;
  let lsn = 0x3a2f1c8;

  /** Ghi sự kiện phía nguồn (outbox/WAL) cho version hiện tại của DB. */
  const record = (st: S) => {
    if (cdc) {
      lsn += 0x2b0;
      st.src.push({ text: `LSN 0/${lsn.toString(16).toUpperCase()} UPDATE ${ID}`, done: false });
    } else st.src.push({ text: `#${5000 + st.src.length + 1} ${ID} ProductChanged`, done: false });
  };
  /** Relay/Debezium đẩy sự kiện lên Kafka. */
  const publish = (st: S) => {
    const last = st.src[st.src.length - 1];
    if (last) last.done = true;
    st.topic.push({ off: off(), text: `${off()} · ${ID} v${st.db.ver}` });
  };
  const srcCode = cdc ? 'sync.sql:15-17' : 'sync.sql:8-13';
  const connector = cdc ? 'Debezium' : 'relay';

  /* 1 */
  r.step(
    {
      title: `Bối cảnh: 2 triệu sản phẩm, đồng bộ bằng ${MODE_NAME[mode]}`,
      note: (
        <>
          <p>
            Shop có <b>2 triệu sản phẩm</b> trong PostgreSQL. Ô tìm kiếm chạy trên Elasticsearch/OpenSearch qua alias <code>products</code>{' '}
            (đang trỏ vào index <code>products_v1</code>). PostgreSQL là <b>nguồn sự thật</b>; ES chỉ là một bản sao được tối ưu cho tìm kiếm.
          </p>
          <p>
            Sản phẩm #{ID} "Áo thun basic" đang giá <b>{vnd(P0)}</b>, cột <code>version = 7</code>. Mỗi ngày admin và job giá sửa khoảng{' '}
            <b>40.000 sản phẩm</b>. Câu hỏi của bài: sau mỗi lần sửa, bao lâu và chắc chắn tới đâu thì ô tìm kiếm hiện giá mới?
          </p>
        </>
      ),
      code: 'sync.sql:1-6',
      log: log.app(`sync=${mode} fault=${fault} reindex=${reindex ? 'on' : 'off'}`),
    },
    (st) => {
      st.hl = ['db', 'es'];
    },
  );

  /* 2 */
  r.step(
    {
      title: 'Khách tìm "áo thun": ES và DB khớp nhau',
      note: (
        <>
          <p>
            Trang kết quả tìm kiếm đọc giá từ ES (khoảng 1.200 request/giây, không thể bắt PostgreSQL làm full-text cho từng ấy). Trang chi tiết
            và giỏ hàng đọc từ PostgreSQL theo khoá chính, rẻ và luôn đúng.
          </p>
          <p>Hai nơi đang cùng hiện {vnd(P0)}. Nhìn ô "Khách hàng thấy gì" phía dưới bên trái: đây là chỗ sự cố sẽ lộ ra.</p>
        </>
      ),
      log: log.net('GET /search?q=áo+thun → products (alias) → 1042: 300000'),
    },
    (st) => {
      st.hl = ['cust'];
    },
  );

  /* 3 */
  r.step(
    {
      title: `Admin đổi giá ${k(P0)} → ${k(P1)} (flash sale)`,
      note: (
        <p>
          Request <code>PUT /admin/products/{ID}</code> với giá {vnd(P1)} rơi vào pod A của Catalog API.{' '}
          {dual
            ? 'Với dual write, chính handler này sẽ vừa ghi DB vừa gọi ES.'
            : cdc
              ? 'Với CDC, handler chỉ UPDATE như bình thường; nó không hề biết ES tồn tại.'
              : 'Với outbox, handler ghi dữ liệu và một dòng sự kiện vào DB, trong cùng một transaction; nó không gọi ES.'}
        </p>
      ),
      code: dual ? 'sync:@dual-db' : srcCode,
      log: log.app(`pod-a PUT /admin/products/${ID} price=${P1}`),
    },
    (st) => {
      st.reqs.push(`A: PUT ${k(P1)}`);
      st.api = { text: 'pod A xử lý', tone: 'app' };
      st.pkt = { key: 'e1', at: 'api', text: `${k(P1)}`, tone: 'app' };
      st.hl = ['api'];
    },
  );

  if (dual) {
    /* 4 */
    r.step(
      {
        title: 'UPDATE + COMMIT trong PostgreSQL',
        note: (
          <p>
            Câu UPDATE chạy ở chế độ autocommit: xong dòng này thì {vnd(P1)} và <code>version = 8</code> đã nằm bền trong WAL. Từ giây phút này,
            mọi lỗi phía sau không thể "huỷ" thay đổi trong DB nữa.
          </p>
        ),
        code: 'sync:@dual-db',
        log: log.ok('UPDATE 1 · COMMIT (version 8)'),
      },
      (st) => {
        st.db = { price: P1, ver: 8 };
        st.pkt = { key: 'e1', at: 'db', text: `${k(P1)}`, tone: 'app' };
        st.hl = ['db'];
      },
    );

    /* 5 */
    if (fault === 'reorder') {
      r.step(
        {
          title: 'Pod A gọi ES: 429, chờ retry 500 ms',
          note: (
            <>
              <p>
                ES đang bận merge segment và nhận bulk của job import giá: thread pool <code>write</code> đầy, nó trả{' '}
                <code>429 es_rejected_execution_exception</code>. Client của pod A tự retry sau 500 ms backoff.
              </p>
              <p>Trong lúc lời gọi này còn "bay", không ai khác biết nó đang chờ.</p>
            </>
          ),
          code: 'sync:@dual-es',
          log: log.warn('pod-a ES 429 es_rejected_execution_exception → retry in 500ms'),
        },
        (st) => {
          st.pkt = { key: 'e1', at: 'bypass', text: 'A: v8 chờ retry', tone: 'kernel' };
          st.api = { text: 'A chờ ES', tone: 'kernel' };
          st.hl = ['api', 'es'];
        },
      );
    } else {
      r.step(
        {
          title: 'Gọi ES sau khi commit: thành công',
          note: (
            <p>
              Lời gọi <code>PUT products/_doc/{ID}</code> trả 200 sau 18 ms. ES giờ cũng là {vnd(P1)}. Trường hợp này chiếm hơn 99,9% số lần, nên
              dual write qua được code review và chạy êm nhiều tháng.
            </p>
          ),
          code: 'sync:@dual-es',
          log: log.ok('pod-a ES index products/_doc/1042 → 200 (18ms)'),
        },
        (st) => {
          st.v1 = { price: P1, ver: 8 };
          st.pkt = { key: 'e1', at: 'es', text: `${k(P1)} ✓`, tone: 'ok' };
          st.api = { text: 'xong', tone: 'ok' };
          st.hl = ['es'];
        },
      );
    }
  } else {
    /* 4 */
    r.step(
      {
        title: cdc ? 'UPDATE + COMMIT; WAL ghi lại thay đổi' : 'Một transaction: UPDATE + INSERT outbox',
        note: cdc ? (
          <>
            <p>
              Handler chỉ chạy UPDATE. Mọi thay đổi trong PostgreSQL đều được ghi vào <b>WAL</b> trước khi COMMIT trả về; với{' '}
              <code>wal_level = logical</code>, bản ghi WAL đủ thông tin để giải mã thành "dòng 1042 đổi thành…".
            </p>
            <p>Không có bước thứ hai để quên, không có lời gọi mạng nào có thể timeout sau khi đã commit.</p>
          </>
        ) : (
          <>
            <p>
              UPDATE sản phẩm và INSERT một dòng vào bảng <code>outbox</code> nằm trong <b>cùng một transaction</b>. COMMIT thì cả hai cùng có,
              rollback thì cả hai cùng mất. Đây chính là thứ dual write thiếu: một ranh giới nguyên tử duy nhất.
            </p>
            <p>Sự kiện chỉ mang <code>aggregate_id = 1042</code>; giá trị thật sẽ được đọc lại sau. Lý do ở bước indexer.</p>
          </>
        ),
        code: srcCode,
        log: log.ok(cdc ? 'UPDATE 1 · COMMIT (version 8) · WAL 0/3A2F478' : 'BEGIN · UPDATE 1 · INSERT outbox · COMMIT'),
      },
      (st) => {
        st.db = { price: P1, ver: 8 };
        record(st);
        st.pkt = { key: 'e1', at: 'db', text: `${k(P1)}`, tone: 'app' };
        st.api = { text: 'xong (12 ms)', tone: 'ok' };
        st.hl = ['db'];
      },
    );

    /* 5 */
    r.step(
      {
        title: cdc ? 'Debezium đọc WAL qua replication slot → Kafka' : 'Relay đọc outbox → Kafka',
        note: cdc ? (
          <p>
            Debezium giữ một <b>logical replication slot</b> (plugin <code>pgoutput</code>), nhận thay đổi theo đúng thứ tự commit và đẩy lên topic{' '}
            <code>product-changes</code> với key = <code>{ID}</code>. Slot nhớ vị trí đã xác nhận (confirmed_flush_lsn), Debezium chết rồi chạy lại
            thì đọc tiếp từ đó: không mất, có thể trùng.
          </p>
        ) : (
          <p>
            Relay quét <code>outbox</code> (hoặc dùng chính CDC trên bảng outbox), gửi lên Kafka với key = <code>{ID}</code>, chờ{' '}
            <code>acks=all</code> rồi mới đánh dấu đã gửi. Sập giữa chừng thì lần sau gửi lại: <b>at-least-once</b>, nên phía nhận phải chịu được
            trùng.
          </p>
        ),
        code: srcCode,
        log: log.net(`${connector} → product-changes key=${ID} partition=3 offset=41`),
      },
      (st) => {
        publish(st);
        st.pkt = { key: 'e1', at: 'kafka', text: 'v8', tone: 'dns' };
        st.hl = ['kafka'];
      },
    );

    /* 6 */
    r.step(
      {
        title: 'Partition theo product_id: thứ tự được giữ',
        note: (
          <>
            <p>
              Topic có 12 partition. Partition chọn bằng hash(key) mod 12, nên <b>mọi</b> thay đổi của sản phẩm {ID} luôn vào partition 3, và mỗi
              partition chỉ do <b>một</b> consumer trong group <code>search-indexer</code> đọc tuần tự. Hai lần sửa liên tiếp không thể vượt nhau
              trong Kafka.
            </p>
            <p className="muted">
              Thứ tự chỉ được giữ <i>trong một key</i>. Sản phẩm khác nhau xử lý song song trên 12 partition, đó là cách indexer scale.
            </p>
          </>
        ),
        code: 'sync:@consume',
        log: log.os('murmur2("1042") % 12 = 3 · partition 3 → indexer-1'),
      },
      (st) => {
        st.hl = ['kafka', 'idx'];
      },
    );

    /* 7 */
    r.step(
      {
        title: 'Indexer nhận offset 41, đọc lại bản mới nhất từ DB',
        note: (
          <>
            <p>
              Indexer không tin giá trị trong sự kiện mà <b>SELECT lại dòng {ID}</b> theo khoá chính (0,2 ms). Nhận được {vnd(P1)}, version 8.
            </p>
            <p>
              Vì sao? Nếu sự kiện bị giao lại muộn, payload của nó là dữ liệu cũ; đọc lại DB luôn cho bản mới nhất. Cái giá là thêm một truy vấn
              point-lookup mỗi sự kiện, quá rẻ so với lợi ích.
            </p>
          </>
        ),
        code: 'sync:@consume,@load',
        log: log.app('indexer-1 offset=41 key=1042 → SELECT … version=8'),
      },
      (st) => {
        st.idx = { text: 'đọc lại DB', tone: 'app' };
        st.pkt = { key: 'e1', at: 'idx', text: 'SELECT 1042', tone: 'app' };
        st.hl = ['idx', 'db'];
      },
    );

    /* 8 */
    r.step(
      {
        title: 'Ghi ES với version_type=external, rồi commit offset',
        note: (
          <>
            <p>
              <code>PUT products_v1/_doc/1042?version=8&amp;version_type=external</code>: ES chỉ nhận nếu 8 lớn hơn version đang có (7). Nhận xong
              mới commit offset{fault === 'reorder' ? ' (indexer này commit theo lô mỗi 5 s, nên offset đã commit tạm vẫn là 41)' : ' 42'}. Nếu chết trước khi commit, Kafka giao lại sự kiện; ghi lại cùng version thì ES trả 409 và indexer bỏ qua, nên
              xử lý trùng là vô hại (<b>idempotent</b>).
            </p>
          </>
        ),
        code: 'sync:@index,@commit',
        log: [log.ok('ES index v1/_doc/1042 version=8 external → 200'), log.os('commit offset 42')],
      },
      (st) => {
        st.v1 = { price: P1, ver: 8 };
        st.committed = fault === 'reorder' ? 41 : 42;
        st.idx = fault === 'reorder' ? { text: 'ghi xong v8', tone: 'ok' } : { text: 'commit 42', tone: 'ok' };
        st.pkt = { key: 'e1', at: 'es', text: `v8 ✓`, tone: 'ok' };
        st.lag.push(0.8);
        st.hl = ['es'];
      },
    );
  }

  /* Khách tìm sau lần sửa 1 */
  const tmpBad = esDoc()!.price !== s.db.price;
  r.step(
    {
      title: tmpBad ? 'Khách tìm lại: tạm thời còn giá cũ' : `Khách tìm lại: ${k(P1)} ở cả hai nơi`,
      note: tmpBad ? (
        <p>
          Lời gọi ES của pod A còn đang chờ retry, nên ô tìm kiếm vẫn hiện {vnd(P0)} trong khi trang chi tiết đã là {vnd(P1)}. Nếu chuyện dừng ở
          đây thì chỉ là vài trăm mili giây trễ. Nhưng admin vừa nhận ra gõ nhầm…
        </p>
      ) : (
        <p>
          {dual
            ? 'Mọi thứ khớp. Độ trễ từ lúc admin bấm lưu tới lúc tìm thấy giá mới khoảng 1 giây (refresh_interval mặc định của ES là 1 s).'
            : 'Mọi thứ khớp. Độ trễ đầu-cuối (commit DB → tìm thấy trên ES) đo được 0,8 s: relay/Debezium vài trăm ms, cộng refresh_interval 1 s của ES.'}
        </p>
      ),
      log: log.net(`GET /search?q=áo+thun → ${esDoc()!.price} · GET /products/1042 → ${s.db.price}`),
    },
    (st) => {
      st.hl = ['cust'];
      if (!tmpBad && st.pkt?.at === 'es') st.pkt = null;
    },
  );

  /* Lần sửa 2 */
  r.step(
    {
      title: `300 ms sau: admin sửa lại ${k(P1)} → ${k(P2)}`,
      note: (
        <>
          <p>
            Admin gõ nhầm, sửa ngay thành {vnd(P2)}. Request thứ hai do load balancer chia sang <b>pod B</b>. DB nhận UPDATE thứ hai: version 9.
          </p>
          {dual ? (
            <p>Hai request song song trên hai pod, mỗi pod tự gọi ES. Không có gì bảo đảm lời gọi nào tới ES trước.</p>
          ) : (
            <p>
              {cdc ? 'WAL có thêm một bản ghi' : 'Outbox có thêm một dòng'}, {connector} đẩy lên Kafka thành offset 42, vẫn partition 3, nằm{' '}
              <b>sau</b> offset 41.
            </p>
          )}
        </>
      ),
      code: dual ? 'sync:@dual-db' : srcCode,
      log: [log.app(`pod-b PUT /admin/products/${ID} price=${P2}`), log.ok('UPDATE 1 · COMMIT (version 9)')],
    },
    (st) => {
      st.reqs.push(`B: PUT ${k(P2)}`);
      st.db = { price: P2, ver: 9 };
      if (!dual) {
        record(st);
        publish(st);
        st.pkt = { key: 'e2', at: 'kafka', text: 'v9', tone: 'dns' };
        st.hl = ['db', 'kafka'];
      } else {
        st.api = { text: 'pod B xử lý', tone: 'app' };
        if (st.pkt?.key !== 'e1') st.pkt = null;
        st.hl = ['api', 'db'];
      }
    },
  );

  if (dual) {
    if (fault === 'timeout') {
      r.step(
        {
          title: 'Pod B gọi ES: timeout sau 3 s',
          note: (
            <>
              <p>
                ES đang GC dài trên node chứa shard của {ID}. Client chờ đủ 3 s rồi bỏ: <code>context deadline exceeded</code>. DB đã commit {vnd(P2)}
                , ES vẫn {vnd(P1)}. Handler trả 500 cho admin, admin thấy lỗi nhưng mở lại trang thì giá đã là {k(P2)}, nên không ai bấm lại.
              </p>
              <p>
                Lệch này <b>không tự lành</b>: nó nằm đó tới lần sửa kế tiếp của chính sản phẩm này, có thể là vài tuần.
              </p>
            </>
          ),
          code: 'sync:@dual-es',
          log: log.warn('pod-b ES index products/_doc/1042: context deadline exceeded (3s)'),
        },
        (st) => {
          st.pkt = { key: 'e2', at: 'bypass', text: 'B: v9 timeout ✗', tone: 'danger' };
          st.api = { text: '500 cho admin', tone: 'danger' };
          st.hl = ['api', 'es'];
        },
      );
    } else {
      r.step(
        {
          title: fault === 'reorder' ? 'Pod B gọi ES trước: ES = 219k' : 'Pod B gọi ES: thành công',
          note:
            fault === 'reorder' ? (
              <p>
                Lời gọi của pod B tới lúc thread pool vừa rảnh: 200 OK, ES = {vnd(P2)}. Trong khi đó lời gọi retry của pod A (mang giá {k(P1)}) vẫn
                đang chờ backoff.
              </p>
            ) : (
              <p>
                200 OK, ES = {vnd(P2)}. Lần này may mắn. Chú ý: dual write không có gì <i>bảo đảm</i> kết quả này; nó chỉ đúng vì không có sự cố
                nào xảy ra giữa hai bước.
              </p>
            ),
          code: 'sync:@dual-es',
          log: log.ok('pod-b ES index products/_doc/1042 → 200'),
        },
        (st) => {
          st.v1 = { price: P2, ver: 9 };
          if (fault !== 'reorder') st.pkt = { key: 'e2', at: 'es', text: `${k(P2)} ✓`, tone: 'ok' };
          st.api = { text: fault === 'reorder' ? 'A vẫn chờ' : 'xong', tone: fault === 'reorder' ? 'kernel' : 'ok' };
          st.hl = ['es'];
        },
      );
      if (fault === 'reorder') {
        r.step(
          {
            title: 'Retry của pod A tới sau: giá cũ đè giá mới',
            note: (
              <>
                <p>
                  500 ms sau, retry của pod A tới ES và ghi {vnd(P1)}. ES ghi đè không hỏi gì (version nội bộ chỉ tăng 1), nên <b>ES = {k(P1)}</b>{' '}
                  trong khi DB = {k(P2)}. Không ai nhận lỗi, không có log cảnh báo nào.
                </p>
                <p className="muted">
                  Hai lần sửa cách nhau 300 ms là chuyện thường: admin sửa nhầm, job giá chạy song song với người, import CSV nhiều dòng cùng sản phẩm.
                </p>
              </>
            ),
            code: 'sync:@dual-es',
            log: log.warn('pod-a retry → ES index products/_doc/1042 price=199000 → 200 (ghi đè)'),
          },
          (st) => {
            st.v1 = { price: P1, ver: 8 };
            st.pkt = { key: 'e1', at: 'es', text: 'A: v8 đè', tone: 'danger' };
            st.api = { text: 'xong (sai)', tone: 'danger' };
            st.hl = ['es'];
          },
        );
      }
    }
  } else {
    /* outbox / cdc: indexer xử lý offset 42 */
    if (fault === 'timeout') {
      r.step(
        {
          title: 'Indexer ghi ES v9: timeout, KHÔNG commit offset',
          note: (
            <>
              <p>
                Indexer đọc lại DB (v9, {k(P2)}) rồi ghi ES: timeout 3 s vì ES đang GC. Indexer <b>không commit</b> offset 42; sự kiện vẫn nằm đó,
                sẽ được thử lại với backoff 1 s, 2 s, 4 s.
              </p>
              <p>
                Cái giá: partition 3 bị chặn đầu hàng (head-of-line), mọi sản phẩm khác trên partition này cũng chờ. Lag tăng từ 0,8 s lên 4 s.
              </p>
            </>
          ),
          code: 'sync:@load,@index,@fail',
          log: log.warn('indexer-1 ES v1/_doc/1042: timeout 3s → retry 1/5 in 1s (offset 42 chưa commit)'),
        },
        (st) => {
          st.idx = { text: 'retry 1/5', tone: 'danger' };
          st.pkt = { key: 'e2', at: 'idx', text: 'v9 timeout', tone: 'danger' };
          st.lag.push(4);
          st.hl = ['idx', 'es'];
        },
      );
      r.step(
        {
          title: 'Retry lần 3 thành công, commit offset 43',
          note: (
            <>
              <p>
                Sau 7 s, ES hồi lại. Lần thử thứ 3 ghi được v9 ({vnd(P2)}), indexer commit offset 43. Lag vọt lên 9 s rồi xả về dưới 1 s trong vài
                giây vì indexer bắt kịp bằng bulk.
              </p>
              <p>
                So với dual write: cùng một sự cố ES, nhưng kết quả là <b>chậm 9 giây</b> chứ không phải <b>sai vài tuần</b>. Lỗi biến thành độ trễ
                đo được.
              </p>
            </>
          ),
          code: 'sync:@index,@commit',
          log: [log.ok('ES index v1/_doc/1042 version=9 external → 200'), log.os('commit offset 43 · lag 9s → 0.9s')],
        },
        (st) => {
          st.v1 = { price: P2, ver: 9 };
          st.committed = 43;
          st.idx = { text: 'commit 43', tone: 'ok' };
          st.pkt = { key: 'e2', at: 'es', text: 'v9 ✓', tone: 'ok' };
          st.lag.push(9, 0.9);
          st.hl = ['es'];
        },
      );
    } else {
      r.step(
        {
          title: fault === 'reorder' ? 'Indexer ghi v9; offset chưa kịp commit' : 'Indexer ghi v9, commit offset 43',
          note:
            fault === 'reorder' ? (
              <p>
                Indexer đọc lại DB (v9) và ghi ES thành công: ES = {vnd(P2)}, version 9. Nhưng indexer này commit offset theo lô mỗi 5 s, và chưa tới
                lúc commit: offset đã commit vẫn là <b>41</b>, dù cả 41 và 42 đã xử lý xong.
              </p>
            ) : (
              <p>
                Indexer đọc lại DB (v9) rồi ghi ES với version 9 &gt; 8: 200 OK. Commit offset 43. Kafka giữ thứ tự trong partition, version giữ thứ tự
                trong ES: hai lớp bảo vệ.
              </p>
            ),
          code: 'sync:@load,@index',
          log: log.ok('ES index v1/_doc/1042 version=9 external → 200'),
        },
        (st) => {
          st.v1 = { price: P2, ver: 9 };
          if (fault === 'reorder') {
            st.committed = 41;
            st.idx = { text: 'chưa commit', tone: 'kernel' };
          } else {
            st.committed = 43;
            st.idx = { text: 'commit 43', tone: 'ok' };
          }
          st.pkt = { key: 'e2', at: 'es', text: 'v9 ✓', tone: 'ok' };
          st.lag.push(0.7);
          st.hl = ['es'];
        },
      );
      if (fault === 'reorder') {
        r.step(
          {
            title: 'Rebalance: indexer-2 đọc lại từ offset 41',
            note: (
              <>
                <p>
                  Đúng lúc đó có deploy: indexer-1 bị tắt trước khi commit. Group rebalance, partition 3 về <b>indexer-2</b>, và nó bắt đầu từ offset
                  đã commit là 41. Sự kiện cũ v8 được giao <b>lần nữa</b>, sau khi v9 đã nằm trong ES.
                </p>
                <p>Đây là "sai thứ tự" kiểu của hệ dựa trên log: không phải Kafka đảo thứ tự, mà là at-least-once giao lại thứ đã cũ.</p>
              </>
            ),
            code: 'sync:@consume',
            log: [log.warn('group search-indexer rebalance: partition 3 → indexer-2'), log.os('indexer-2 seek partition 3 offset 41')],
          },
          (st) => {
            st.topic[0].redo = true;
            st.idx = { text: 'indexer-2: 41', tone: 'kernel' };
            st.pkt = { key: 'e1r', at: 'idx', text: 'v8 (giao lại)', tone: 'kernel' };
            st.lag.push(2.1);
            st.hl = ['kafka', 'idx'];
          },
        );
        r.step(
          {
            title: '409 version_conflict: bản cũ bị từ chối',
            note: (
              <>
                <p>
                  Indexer-2 đọc lại DB cho sự kiện offset 41 và nhận <b>v9</b> (bản mới nhất), ghi ES với version 9: ES đã có 9, mà external yêu
                  cầu lớn hơn hẳn, nên trả <code>409</code>. Indexer coi 409 là "đã có bản mới hơn", bỏ qua, xử lý tiếp offset 42 (cũng 409) và
                  commit 43.
                </p>
                <p>
                  Giả sử indexer tin payload (version 8) thay vì đọc lại DB: ES vẫn từ chối vì 8 &lt; 9. Hai lớp bảo vệ độc lập; mất một vẫn
                  đúng.
                </p>
              </>
            ),
            code: 'sync:@load,@index,@conflict,@commit',
            log: [log.warn('ES v1/_doc/1042 version=9: 409 version_conflict_engine_exception → skip'), log.os('commit offset 43')],
          },
          (st) => {
            st.topic[0].redo = false;
            st.committed = 43;
            st.idx = { text: '409 bỏ qua', tone: 'ok' };
            st.pkt = { key: 'e1r', at: 'es', text: '409 bỏ qua', tone: 'ok' };
            st.lag.push(0.6);
            st.hl = ['es'];
          },
        );
      }
    }
  }

  /* Khách thấy gì */
  const bad1 = esDoc()!.price !== s.db.price;
  r.step(
    {
      title: bad1 ? `Khách thấy hai giá: tìm ${k(esDoc()!.price)}, giỏ ${k(s.db.price)}` : `Khách thấy ${k(P2)} ở mọi nơi`,
      note: bad1 ? (
        <>
          <p>
            Ô tìm kiếm quảng cáo <b>{vnd(esDoc()!.price)}</b>, bấm vào thì trang chi tiết và giỏ hàng tính <b>{vnd(s.db.price)}</b>. Khách thấy như bị
            lừa giá; CSKH nhận ticket; đội pháp chế hỏi về "niêm yết sai giá".
          </p>
          <p>
            Ở quy mô thật: {fault === 'timeout' ? 'ES timeout khoảng 0,1% số lời gọi' : 'cặp sửa sát nhau chiếm khoảng 0,03%'} × 40.000 lần sửa/ngày ≈{' '}
            <b>{fault === 'timeout' ? 40 : 12} sản phẩm lệch mỗi ngày</b>, cộng dồn qua từng ngày vì không tự lành.
          </p>
        </>
      ) : (
        <p>
          Ô tìm kiếm và trang chi tiết cùng hiện {vnd(P2)}.{' '}
          {dual
            ? 'Kết quả đúng, nhưng chỉ vì hôm nay không có sự cố. Đổi Inputs "Sự cố" để thấy cùng code này hỏng thế nào.'
            : fault === 'none'
              ? 'Không sự cố nào, và nếu có thì thiết kế này cũng chỉ chậm chứ không sai.'
              : 'Sự cố đã xảy ra, nhưng kết quả cuối vẫn đúng: lỗi chỉ thành độ trễ.'}
        </p>
      ),
      log: bad1 ? log.warn(`search=${esDoc()!.price} detail=${s.db.price} → LỆCH`) : log.ok(`search=${esDoc()!.price} detail=${s.db.price}`),
    },
    (st) => {
      st.pkt = null;
      st.hl = ['cust'];
      st.verdict = bad1 ? { text: 'ES lệch DB', tone: 'danger' } : { text: 'ES khớp DB', tone: 'ok' };
    },
  );

  if (dual) {
    r.step(
      {
        title: 'Đảo thứ tự cũng không cứu: ES trước, DB sau → dữ liệu ma',
        note: (
          <>
            <p>
              Ý tưởng "gọi ES trước rồi mới ghi DB": nếu ES lỗi thì không ghi DB. Nhưng nếu ES <b>thành công</b> mà transaction DB sau đó rollback
              (deadlock, vi phạm CHECK giá &gt; 0, pod bị kill) thì ES có giá chưa từng tồn tại trong DB: <b>dữ liệu ma</b>.
            </p>
            <p>
              Gốc rễ: PostgreSQL và ES là hai hệ độc lập, <b>không có transaction chung</b>. ES không hỗ trợ 2PC/XA, nên không có thứ tự nào của hai
              lời gọi làm chúng nguyên tử. Thêm nữa, timeout không có nghĩa là thất bại: ES có thể đã ghi xong mà client không kịp nghe.
            </p>
          </>
        ),
        code: 'sync:@dual-db,@dual-es',
        log: log.warn('dual write: không có ranh giới nguyên tử giữa PostgreSQL và ES'),
      },
      (st) => {
        st.hl = ['db', 'es'];
      },
    );
    r.step(
      {
        title: 'Vá 1: retry trong handler? Chỉ dời lỗi đi chỗ khác',
        note: (
          <>
            <p>
              Retry 3 lần × timeout 3 s làm request admin treo tới 9 s và giữ connection pool. Pod bị kill (deploy, OOM) giữa các lần retry thì
              lời gọi biến mất không dấu vết, vì "việc còn phải làm" chỉ nằm trong bộ nhớ.
            </p>
            <p>
              Đẩy sang goroutine/thread nền cũng vậy: hàng đợi trong RAM chết cùng tiến trình. Muốn không mất thì "việc còn phải làm" phải được ghi
              <b> bền vững, cùng lúc với dữ liệu</b>, tức là outbox hoặc WAL.
            </p>
          </>
        ),
        code: 'sync:@dual-es',
        log: log.warn('retry in-process: mất khi pod restart'),
      },
      (st) => {
        st.hl = ['api'];
      },
    );
    r.step(
      {
        title: 'Vá 2: thêm version vào dual write? Chữa được nửa bệnh',
        note: (
          <>
            <p>
              Gửi kèm <code>version=9&amp;version_type=external</code> từ handler thì retry muộn của pod A (version 8) sẽ bị 409: ca{' '}
              <i>sai thứ tự</i> được chữa.
            </p>
            <p>
              Nhưng ca <i>timeout rồi bỏ cuộc</i> vẫn còn nguyên: không ai ghi lại v9. Version chống ghi đè, không chống mất ghi. Cần cả hai thứ:
              nhật ký bền (outbox/CDC) để không mất, version để không đè.
            </p>
          </>
        ),
        code: 'es.txt:1-4',
        log: log.app('version chống "đè", không chống "mất"'),
      },
      (st) => {
        st.hl = ['es'];
      },
    );
    r.step(
      {
        title: 'Không đo được lệch: dual write không có lag',
        note: (
          <p>
            Không có hàng đợi nên không có "lag" để vẽ biểu đồ hay đặt cảnh báo. Dấu hiệu duy nhất là log lỗi rải rác ở từng pod, và ticket của
            khách. Đây là lý do dual write nguy hiểm hơn vẻ ngoài: nó <b>sai một cách im lặng</b>.
          </p>
        ),
        log: log.warn('no lag metric · chỉ có log lỗi rời rạc'),
      },
      (st) => {
        st.hl = ['lag'];
      },
    );
  } else {
    r.step(
      {
        title: 'Lag là số đo, eventual consistency là cam kết',
        note: (
          <>
            <p>
              Đồng bộ qua log là <b>eventual consistency</b>: luôn có một khoảng trễ. Thay vì giả vờ nó bằng 0, ta đo nó: (1) consumer lag theo
              offset (<code>kafka-consumer-groups --describe</code>), (2) độ trễ đầu-cuối <code>now() − updated_at</code> lúc ghi xong ES, xuất thành
              histogram.
            </p>
            <p>
              SLO ví dụ: 99% thay đổi lên search trong 5 s; cảnh báo khi lag &gt; 60 s trong 5 phút. Biểu đồ giữa dưới chính là metric này
              {fault === 'timeout' ? ': cột 9 s là sự cố ES vừa rồi' : ''}.
            </p>
          </>
        ),
        code: 'es.txt:26-29',
        log: log.os('search_sync_delay_seconds p99=1.2s · lag partition 3 = 0'),
      },
      (st) => {
        st.hl = ['lag'];
      },
    );
  }

  r.step(
    {
      title: 'Tiền luôn tính từ DB, không từ ES',
      note: (
        <>
          <p>
            Chấp nhận ô tìm kiếm có thể trễ vài giây, nhưng trang chi tiết, giỏ hàng và checkout <b>luôn</b> đọc giá từ PostgreSQL. Khách có thể thấy
            giá cũ trong danh sách 1 giây, nhưng không bao giờ <i>trả</i> giá cũ.
          </p>
          <p className="muted">
            Muốn giảm khó chịu thêm nữa: trang kết quả có thể lấy lại giá của 20 sản phẩm đang hiển thị từ DB/cache (một truy vấn <code>id = ANY</code>
            ), ES chỉ lo tìm và xếp hạng.
          </p>
        </>
      ),
      log: log.app('checkout: SELECT price FROM products WHERE id = ANY($1)'),
    },
    (st) => {
      st.hl = ['cust', 'db'];
    },
  );

  if (!dual) {
    r.step(
      {
        title: cdc ? 'Vận hành CDC: replication slot giữ WAL' : 'Vận hành outbox: dọn bảng và theo dõi tồn đọng',
        note: cdc ? (
          <p>
            Nếu Debezium chết, slot vẫn giữ WAL chưa đọc: 40.000 sửa/ngày cộng mọi bảng khác có thể là hàng chục GB, có thể làm đầy đĩa của
            primary. Theo dõi <code>pg_replication_slots</code> (WAL giữ lại), đặt <code>max_slot_wal_keep_size</code> và cảnh báo trước khi chạm
            ngưỡng.
          </p>
        ) : (
          <p>
            Outbox lớn thêm khoảng 40.000 dòng/ngày; xoá dòng đã gửi sau 3–7 ngày (hoặc partition theo ngày rồi DROP). Cảnh báo khi dòng chưa gửi
            cũ nhất &gt; 1 phút: relay chết thì lag tăng chứ không mất dữ liệu.
          </p>
        ),
        code: cdc ? 'sync.sql:15-20' : 'sync.sql:8-13',
        log: log.os(cdc ? 'slot debezium_search active=t wal_giu_lai=84 MB' : 'outbox pending=0 oldest_unsent=—'),
      },
      (st) => {
        st.hl = ['db'];
      },
    );
  }

  /* ---------- Reindex ---------- */
  if (reindex) {
    r.step(
      {
        title: 'Đổi analyzer tiếng Việt: phải tạo index mới',
        note: (
          <>
            <p>
              Khách gõ "ao thun" không dấu thì không ra "áo thun". Cần analyzer có <code>asciifolding</code>. Nhưng analyzer của một field đã có
              <b> không đổi được</b> trên index đang chạy: phải tạo <code>products_v2</code> rồi nạp lại toàn bộ 2 triệu sản phẩm.
            </p>
            <p>
              Tạo v2 với <code>number_of_replicas: 0</code> và <code>refresh_interval: -1</code> để nạp nhanh gấp vài lần. Search vẫn đọc v1 qua
              alias, khách không thấy gì.
            </p>
          </>
        ),
        code: 'es.txt:6-13',
        log: log.app('PUT products_v2 → acknowledged (replicas=0, refresh=-1)'),
      },
      (st) => {
        st.v2on = true;
        st.hl = ['es', 'alias'];
      },
    );
    r.step(
      {
        title: dual ? 'Sự kiện mới trong lúc backfill: chỉ vào v1' : 'Sự kiện mới ghi vào cả v1 và v2',
        note: dual ? (
          <p>
            Backfill sẽ mất vài phút; trong lúc đó vẫn có người sửa giá. Với dual write, handler ghi vào alias <code>products</code> nên mọi thay đổi
            chỉ tới v1. Muốn v2 cũng nhận thì phải sửa mọi chỗ ghi ES trong mọi service, deploy, rồi nhớ gỡ ra sau.
          </p>
        ) : (
          <p>
            Đổi cấu hình indexer: <code>writeIndices = [v1, v2]</code>. Từ giờ mỗi sự kiện ghi vào cả hai index, theo đúng thứ tự partition, với cùng
            version. Cách khác: ghi lại offset lúc bắt đầu backfill rồi cho một consumer group mới phát lại từ offset đó vào v2.
          </p>
        ),
        code: dual ? 'sync:@dual-es' : 'sync:@index',
        log: log.app(dual ? 'handler: index → alias products (= v1)' : 'indexer writeIndices=[products_v1, products_v2]'),
      },
      (st) => {
        st.targets = dual ? 'v1' : 'v1 + v2';
        st.hl = dual ? ['api'] : ['idx'];
      },
    );
    const snap = { ...s.db };
    r.step(
      {
        title: 'Backfill lô #1 đọc 1042 (v9), bulk gặp 429',
        note: (
          <>
            <p>
              Job backfill đọc DB theo keyset (<code>WHERE id &gt; $1 ORDER BY id LIMIT 5000</code>, không OFFSET), gửi bulk 5.000 doc, mỗi doc
              kèm version của dòng. Ở 10.000 doc/s, 2 triệu sản phẩm mất khoảng 200 s.
            </p>
            <p>
              Lô #1 chứa {ID} với ảnh chụp <b>v{snap.ver} ({k(snap.price)})</b>. Bulk bị 429 vì ES bận, job chờ 2 s rồi gửi lại. Ảnh chụp này sắp trở
              thành dữ liệu cũ.
            </p>
          </>
        ),
        code: 'sync.sql:22-24',
        log: log.warn('backfill batch#1 ids 1..5000 bulk → 429, retry in 2s'),
      },
      (st) => {
        st.backfill = 1;
        st.pkt = { key: 'bf', at: 'bypass', text: `lô #1: v${snap.ver} chờ`, tone: 'kernel' };
        st.hl = ['alias'];
      },
    );
    r.step(
      {
        title: `Trong 2 s đó: admin sửa ${k(P2)} → ${k(P3)} (v10)`,
        note: dual ? (
          <p>
            Handler UPDATE DB (v10) rồi ghi ES qua alias: v1 = {vnd(P3)}. v2 không biết gì về thay đổi này.
          </p>
        ) : (
          <p>
            Sự kiện offset {41 + s.topic.length} đi qua indexer, ghi v10 vào <b>cả v1 và v2</b>. Trong v2, doc {ID} xuất hiện lần đầu với version
            10, trước cả lô backfill chứa nó.
          </p>
        ),
        code: dual ? 'sync:@dual-db,@dual-es' : 'sync:@load,@index',
        log: log.ok(dual ? 'UPDATE v10 · ES products(v1)/_doc/1042 → 200' : 'ES v1/_doc/1042 v10 → 200 · ES v2/_doc/1042 v10 → 201'),
      },
      (st) => {
        st.db = { price: P3, ver: 10 };
        st.reqs.push(`A: PUT ${k(P3)}`);
        st.v1 = { price: P3, ver: 10 };
        if (!dual) {
          record(st);
          publish(st);
          st.v2 = { price: P3, ver: 10 };
          st.committed = 41 + st.topic.length;
          st.idx = { text: `commit ${st.committed}`, tone: 'ok' };
          st.lag.push(1.1);
        }
        st.backfill = 40;
        st.hl = ['db', 'es'];
      },
    );
    const rejected = !!s.v2 && s.v2.ver >= snap.ver;
    r.step(
      {
        title: rejected ? 'Lô #1 gửi lại: doc 1042 bị 409, v2 giữ v10' : 'Lô #1 gửi lại: v2 nhận ảnh chụp cũ v9',
        note: rejected ? (
          <>
            <p>
              Bulk lô #1 tới v2 với doc {ID} version {snap.ver}. v2 đã có version 10, nên doc này bị từ chối 409, 4.999 doc còn lại được nhận. v2 đúng
              là {vnd(P3)}.
            </p>
            <p>
              Đây là lý do backfill <b>phải</b> dùng cùng version với luồng sự kiện: backfill và sự kiện mới chạy đua nhau, và version là trọng tài
              quyết định ai thắng mà không cần khoá.
            </p>
          </>
        ) : (
          <>
            <p>
              Bulk lô #1 tới v2: doc {ID} chưa tồn tại trong v2 nên được nhận, mang <b>{vnd(snap.price)}</b> trong khi DB đã là {vnd(P3)}. Mọi sản phẩm
              được sửa trong 200 s backfill sau khi lô của nó đã đọc đều lệch như vậy: khoảng <b>37 sản phẩm</b>.
            </p>
          </>
        ),
        code: rejected ? 'es.txt:1-4' : 'sync.sql:22-24',
        log: rejected ? log.ok('bulk batch#1: 4999 created, 1 version_conflict (1042)') : log.warn('bulk batch#1: 5000 created (1042 = v9, cũ)'),
      },
      (st) => {
        if (!rejected) st.v2 = { ...snap };
        st.backfill = 100;
        st.pkt = { key: 'bf', at: 'es', text: rejected ? '1042: 409' : '1042: v9', tone: rejected ? 'ok' : 'danger' };
        st.hl = ['es', 'alias'];
      },
    );
    r.step(
      {
        title: 'Kiểm tra rồi chuyển alias nguyên tử sang v2',
        note: (
          <>
            <p>
              Bật lại replica 1 và refresh 1 s, chờ cluster xanh. So <code>_count</code> = 2.000.000 với <code>SELECT count(*)</code>, chạy thử 200
              truy vấn phổ biến trên v2. Rồi <code>POST _aliases</code> với hai action remove/add trong <b>một</b> request: search chuyển sang v2
              trong một bước, không có khoảnh khắc nào alias trỏ vào không đâu.
            </p>
            <p>
              Giữ v1 thêm 7 ngày{dual ? '' : ' và indexer vẫn ghi vào cả hai'}: nếu analyzer mới gây kết quả tệ, chuyển alias ngược lại trong 1 giây.
            </p>
          </>
        ),
        code: 'es.txt:15-24',
        log: log.ok('POST _aliases → acknowledged: products → products_v2'),
      },
      (st) => {
        st.alias = 'v2';
        st.pkt = null;
        st.hl = ['alias'];
        const bad = st.v2!.price !== st.db.price;
        st.verdict = bad ? { text: 'v2 lệch DB', tone: 'danger' } : { text: 'v2 khớp DB', tone: 'ok' };
      },
    );
  }

  /* ---------- Đối chiếu ---------- */
  const badNow = esDoc()!.price !== s.db.price;
  const badCount = badNow ? (dual && reindex ? 37 : fault === 'timeout' ? 40 : 12) : 0;
  r.step(
    {
      title: 'Job đối chiếu mỗi giờ: so version DB với ES',
      note: (
        <>
          <p>
            Lưới an toàn cuối cùng, cho mọi thiết kế: lấy các sản phẩm sửa trong 2 giờ qua (khoảng 3.400 dòng, có index trên{' '}
            <code>updated_at</code>), hỏi ES bằng <code>_mget</code> theo lô 1.000, so <code>version</code>. Mỗi đêm thêm một lượt toàn bộ: chia id
            thành dải 10.000, so số lượng và tổng version từng dải, chỉ đào sâu dải nào lệch.
          </p>
          <p>Job này không sửa trực tiếp ES; nó phát lại sự kiện cho id lệch để chúng đi đúng đường ống (và đúng version).</p>
        </>
      ),
      code: 'sync.sql:26-28',
      log: log.app('reconcile: 3400 ids updated in last 2h → _mget products'),
    },
    (st) => {
      st.recon = { checked: 3400, bad: badCount, fixed: false };
      st.hl = ['recon', 'db', 'es'];
    },
  );
  r.step(
    {
      title: badCount ? `Phát hiện ${badCount} sản phẩm lệch, đánh lại chỉ mục từ DB` : 'Đối chiếu: 0 lệch',
      note: badCount ? (
        <>
          <p>
            {ID} là một trong {badCount} sản phẩm lệch. Với mỗi id lệch, job đọc dòng mới nhất từ DB và ghi lại ES. Lệch được sửa trong vòng một giờ thay
            vì vài tuần, và quan trọng hơn: giờ có một con số <code>search_reconcile_mismatch</code> để vẽ và cảnh báo.
          </p>
          <p className="muted">Nhưng một hệ cần job đối chiếu sửa hàng chục lệch mỗi ngày là hệ đang có lỗi thiết kế, không chỉ thiếu lưới.</p>
        </>
      ) : (
        <p>
          3.400 id, 0 lệch. Ở thiết kế đúng, con số này gần như luôn là 0; khi nó khác 0 thì đó là bug thật (relay bỏ sót, indexer nuốt lỗi) cần điều
          tra, chứ không phải chuyện thường ngày.
        </p>
      ),
      code: badCount ? 'sync:@load,@index' : 'sync.sql:26-28',
      log: badCount ? log.warn(`reconcile: mismatch=${badCount} → reindex from DB`) : log.ok('reconcile: mismatch=0'),
    },
    (st) => {
      if (badCount) {
        const fix = { ...st.db };
        if (st.alias === 'v1') st.v1 = fix;
        else st.v2 = fix;
        if (st.v1 && st.alias === 'v2') st.v1 = { ...fix };
      }
      st.recon = { checked: 3400, bad: badCount, fixed: badCount > 0 };
      st.verdict = { text: badCount ? 'đã vá, còn lỗi gốc' : 'ES khớp DB', tone: badCount ? 'kernel' : 'ok' };
      st.hl = ['recon', 'cust'];
    },
  );

  if (dual) {
    r.step(
      {
        title: 'Lối ra: chuyển sang outbox hoặc CDC',
        note: (
          <>
            <p>
              Kế hoạch sửa tận gốc: (1) bỏ lời gọi ES khỏi handler; (2) chọn <b>outbox</b> nếu muốn sự kiện có nghĩa nghiệp vụ và không đụng cấu hình
              DB, hoặc <b>CDC</b> nếu muốn bắt mọi thay đổi kể cả từ script SQL tay; (3) indexer idempotent, đọc lại DB, ghi với external version;
              (4) đo lag, giữ job đối chiếu.
            </p>
          </>
        ),
        log: log.app('plan: dual write → outbox/CDC + versioned indexer'),
      },
      (st) => {
        st.hl = [];
      },
    );
  }

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            {dual
              ? 'Dual write đúng khi mọi thứ trơn tru và sai im lặng khi có sự cố: không transaction chung, không thứ tự, không số đo.'
              : `${MODE_NAME[mode]}: thay đổi được ghi bền cùng dữ liệu, Kafka giữ thứ tự theo product_id, indexer đọc lại DB và ghi với external version, lỗi biến thành độ trễ đo được.`}{' '}
            Reindex an toàn nhờ index mới, ghi kép từ luồng sự kiện, version làm trọng tài, và alias chuyển nguyên tử.
          </p>
          <p>
            Thử đổi Inputs: <b>Dual write + Sự kiện sai thứ tự</b> rồi <b>CDC + Sự kiện sai thứ tự</b> để so; bật <b>Reindex</b> với dual write để
            thấy backfill tạo lệch thế nào.
          </p>
        </>
      ),
      log: log.ok('done'),
    },
    (st) => {
      st.hl = [];
      st.pkt = null;
    },
  );

  return r.frames;
}

/* ---------------- View ---------------- */

const PKT: Record<At, [number, number]> = {
  api: [90, 256],
  db: [300, 256],
  kafka: [515, 256],
  idx: [675, 256],
  es: [850, 256],
  bypass: [470, 288],
};

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const mode = (String(inputs.sync ?? 'dual') as Mode) || 'dual';
  const dual = mode === 'dual';
  const cdc = mode === 'cdc';
  const h = (x: string) => s.hl.includes(x);
  const es = s.alias === 'v1' ? s.v1 : s.v2;
  const match = !!es && es.price === s.db.price;
  const maxLag = 12;

  return (
    <Stage label="Đồng bộ PostgreSQL sang Elasticsearch">
      <Label x={20} y={28} size={17} weight={700}>
        {MODE_NAME[mode]}: sản phẩm #{ID} "Áo thun basic"
      </Label>

      {/* Dây */}
      <Wire from={[160, 160]} to={[180, 160]} tone="app" arrow="end" />
      {!dual && (
        <>
          <Wire from={[420, 160]} to={[440, 160]} tone="dns" arrow="end" active={s.pkt?.at === 'kafka'} />
          <Wire from={[590, 160]} to={[610, 160]} tone="dns" arrow="end" active={s.pkt?.at === 'idx'} />
          <Wire from={[740, 160]} to={[760, 160]} tone="net" arrow="end" active={s.pkt?.at === 'es'} />
        </>
      )}
      {(dual || s.backfill !== null) && <Wire from={[90, 276]} to={[850, 276]} tone={dual ? 'app' : 'kernel'} arrow="end" dashed bend={20} />}

      {/* API */}
      <Box x={20} y={44} w={140} h={232} title="Catalog API" sub="pod A · pod B" tone="app" active={h('api')}>
        <Pill x={12} y={50} text={s.api.text} tone={s.api.tone} solid={s.api.tone !== 'muted'} />
        {s.reqs.map((q, i) => (
          <text key={i} x={12} y={100 + i * 18} className="mono" fontSize={11}>
            {q}
          </text>
        ))}
        <text x={12} y={180} className="label" fontSize={12} style={{ fill: 'var(--muted)' }}>
          {dual ? 'ghi DB rồi gọi ES' : 'chỉ ghi DB'}
        </text>
      </Box>

      {/* PostgreSQL */}
      <Box x={180} y={44} w={240} h={232} title="PostgreSQL" sub="nguồn sự thật" tone="hw" active={h('db')}>
        <text x={12} y={128} className="label" fontSize={13} fontWeight={600}>
          {dual ? 'sự kiện: (không ghi)' : cdc ? 'WAL (logical decoding)' : 'outbox'}
        </text>
        {s.src.map((x, i) => (
          <text key={i} x={12} y={148 + i * 17} className="mono" fontSize={11} style={{ fill: x.done ? 'var(--muted)' : 'var(--text)' }}>
            {x.text}
            {!cdc && x.done ? ' ✓' : ''}
          </text>
        ))}
      </Box>
      <Html x={192} y={66} w={216} h={56}>
        <MiniTable
          tone="hw"
          head={['id', 'price', 'version']}
          rows={[[ID, vnd(s.db.price), s.db.ver]]}
          highlight={h('db') ? [0] : []}
        />
      </Html>

      {/* Kafka */}
      <Box
        x={440}
        y={44}
        w={150}
        h={232}
        title="Kafka"
        sub={dual ? '(không dùng)' : `${cdc ? 'Debezium' : 'relay'} → p3`}
        tone="dns"
        active={h('kafka')}
        dim={dual}
        dashed={dual}
      >
        {s.topic.map((m, i) => (
          <g key={m.off} className={`tone-${m.redo ? 'kernel' : 'dns'}`}>
            <rect x={12} y={52 + i * 28} width={126} height={22} rx={6} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: m.redo ? 2.2 : 1.2 }} />
            <text x={75} y={67 + i * 28} textAnchor="middle" className="mono" fontSize={11}>
              {m.text}
            </text>
          </g>
        ))}
        {!dual && (
          <text x={12} y={188} className="mono" fontSize={11} style={{ fill: 'var(--muted)' }}>
            committed: {s.committed}
          </text>
        )}
      </Box>

      {/* Indexer */}
      <Box x={610} y={44} w={130} h={232} title="Indexer" sub="search-indexer" tone="kernel" active={h('idx')} dim={dual} dashed={dual}>
        <Pill x={10} y={50} text={s.idx.text} tone={s.idx.tone} solid={s.idx.tone !== 'muted'} />
        {!dual && (
          <>
            <text x={12} y={104} className="label" fontSize={12} style={{ fill: 'var(--muted)' }}>
              ghi vào:
            </text>
            <text x={12} y={122} className="mono" fontSize={11}>
              {s.targets}
            </text>
            <text x={12} y={146} className="label" fontSize={12} style={{ fill: 'var(--muted)' }}>
              version_type
            </text>
            <text x={12} y={164} className="mono" fontSize={11}>
              external
            </text>
          </>
        )}
      </Box>

      {/* ES */}
      <Box x={760} y={44} w={180} h={232} title="Elasticsearch" sub={`alias products → ${s.alias}`} tone="net" active={h('es')} />
      <Html x={770} y={92} w={160} h={84}>
        <MiniTable
          tone="net"
          head={['index', 'price', 'ver']}
          rows={[
            [s.alias === 'v1' ? <b key="a">v1 ★</b> : 'v1', s.v1 ? k(s.v1.price) : '-', s.v1 ? s.v1.ver : '-'],
            ...(s.v2on ? [[s.alias === 'v2' ? <b key="b">v2 ★</b> : 'v2', s.v2 ? k(s.v2.price) : '-', s.v2 ? s.v2.ver : '-']] : []),
          ]}
          highlight={[s.alias === 'v1' ? 0 : 1]}
        />
      </Html>
      <Label x={772} y={200} size={12} tone="muted">
        ★ = alias đang trỏ
      </Label>

      {/* Khách hàng */}
      <Box x={20} y={306} w={300} h={224} title="Khách hàng thấy gì" tone={match ? 'ok' : 'danger'} active={h('cust')} />
      <Pill x={200} y={314} text={match ? 'KHỚP' : 'LỆCH'} tone={match ? 'ok' : 'danger'} solid />
      <g className={`tone-net`}>
        <rect x={34} y={354} width={272} height={74} rx={8} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
      </g>
      <Label x={46} y={376} size={13} tone="muted">
        Ô tìm kiếm · đọc ES (alias)
      </Label>
      <Label x={46} y={412} size={24} weight={700} tone={match ? undefined : 'danger'}>
        {es ? vnd(es.price) : '-'}
      </Label>
      <g className={`tone-hw`}>
        <rect x={34} y={440} width={272} height={74} rx={8} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
      </g>
      <Label x={46} y={462} size={13} tone="muted">
        Chi tiết &amp; giỏ hàng · đọc DB
      </Label>
      <Label x={46} y={498} size={24} weight={700}>
        {vnd(s.db.price)}
      </Label>

      {/* Lag */}
      <Box x={340} y={306} w={290} h={224} title="Độ trễ đồng bộ (giây)" sub={dual ? 'không có hàng đợi' : 'commit DB → tìm thấy trên ES'} tone="kernel" active={h('lag')} />
      {dual ? (
        <>
          <Label x={485} y={420} anchor="middle" size={14} tone="muted">
            không có gì để đo
          </Label>
          <Label x={485} y={442} anchor="middle" size={13} tone="muted">
            lệch chỉ lộ ra qua ticket của khách
          </Label>
        </>
      ) : (
        <>
          <line x1={360} x2={610} y1={502} y2={502} style={{ stroke: 'var(--line-2)' }} />
          <line
            x1={360}
            x2={610}
            y1={502 - (5 / maxLag) * 140}
            y2={502 - (5 / maxLag) * 140}
            style={{ stroke: 'var(--c-danger)', strokeDasharray: '5 4' }}
          />
          <Label x={608} y={496 - (5 / maxLag) * 140} anchor="end" size={11} tone="danger" mono>
            SLO 5s
          </Label>
          {s.lag.map((v, i) => {
            const bh = Math.max(2, (Math.min(v, maxLag) / maxLag) * 140);
            const tone: Tone = v > 5 ? 'danger' : v > 2 ? 'kernel' : 'ok';
            return (
              <g key={i} className={`tone-${tone}`}>
                <rect x={366 + i * 20} y={502 - bh} width={14} height={bh} rx={2} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
              </g>
            );
          })}
          <Label x={360} y={520} size={11} tone="muted" mono>
            hiện tại: {s.lag.length ? s.lag[s.lag.length - 1] : 0}s
          </Label>
        </>
      )}

      {/* Alias & đối chiếu */}
      <Box x={650} y={306} w={290} h={224} title="Alias & đối chiếu" tone="dns" active={h('alias') || h('recon')} />
      <Pill x={664} y={352} text="products" tone="dns" solid />
      {(['v1', 'v2'] as const).map((n, i) => {
        const on = n === 'v1' || s.v2on;
        const cur = s.alias === n;
        return (
          <g key={n} className={`tone-${cur ? 'net' : 'muted'}`} opacity={on ? 1 : 0.35}>
            <rect x={790 + i * 76} y={348} width={64} height={28} rx={6} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: cur ? 2.4 : 1.2, strokeDasharray: on ? undefined : '4 3' }} />
            <text x={822 + i * 76} y={367} textAnchor="middle" className="mono" fontSize={11}>
              {n}
            </text>
          </g>
        );
      })}
      <Wire from={[748, 362]} to={[s.alias === 'v1' ? 788 : 864, 362]} tone="dns" arrow="end" bend={s.alias === 'v1' ? 0 : -16} />
      <Label x={664} y={404} size={12} tone="muted">
        backfill v2: {s.backfill === null ? 'chưa chạy' : `${s.backfill}%`}
      </Label>
      <rect x={664} y={412} width={262} height={10} rx={4} style={{ fill: 'none', stroke: 'var(--line-2)' }} />
      {s.backfill !== null && (
        <g className="tone-net">
          <rect x={664} y={412} width={(262 * s.backfill) / 100} height={10} rx={4} style={{ fill: 'var(--tone)', transition: 'width var(--dur)' }} />
        </g>
      )}
      <Label x={664} y={448} size={12} tone="muted">
        đối chiếu:{' '}
        {s.recon
          ? `${s.recon.checked.toLocaleString('vi-VN')} id · ${s.recon.bad} lệch${s.recon.fixed ? ' (đã vá)' : ''}`
          : 'chưa chạy'}
      </Label>
      {s.verdict && <Pill x={664} y={480} text={s.verdict.text} tone={s.verdict.tone} solid />}

      {s.pkt && <Packet key={s.pkt.key} x={PKT[s.pkt.at][0]} y={PKT[s.pkt.at][1]} layers={[{ text: s.pkt.text, tone: s.pkt.tone }]} />}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần</h2>
      <p>
        Gần như mọi shop đều có hai bản dữ liệu sản phẩm: PostgreSQL (nguồn sự thật, giao dịch, ràng buộc) và Elasticsearch/OpenSearch (tìm kiếm,
        xếp hạng, facet). Khi hai bản lệch nhau, khách thấy giá A trong danh sách và trả giá B ở giỏ hàng, sản phẩm đã ngừng bán vẫn hiện, hàng mới
        nhập không tìm ra. Đây không phải bài toán "chọn thư viện" mà là bài toán <b>nhất quán giữa hai hệ không có transaction chung</b>. Cơ chế
        nền xem ở <a href="#/lesson/transactional-outbox">Transactional outbox</a>, <a href="#/lesson/cdc">CDC</a> và{' '}
        <a href="#/lesson/full-text-search">Full-text search</a>; bài này ghép chúng thành một ca vận hành thật.
      </p>

      <h2>Cách hoạt động</h2>
      <ol>
        <li>
          <b>Ghi bền "việc phải làm" cùng dữ liệu</b>: dòng outbox trong cùng transaction, hoặc để PostgreSQL tự ghi vào WAL rồi Debezium đọc
          (CDC).
        </li>
        <li>
          <b>Giữ thứ tự theo thực thể</b>: Kafka key = product_id, nên mọi thay đổi của một sản phẩm vào cùng partition và được một consumer xử lý
          tuần tự (xem <a href="#/lesson/kafka">Kafka</a>).
        </li>
        <li>
          <b>Indexer idempotent</b>: đọc lại dòng mới nhất từ DB, ghi ES với <code>version_type=external</code> (version = cột version hoặc LSN), coi
          409 là thành công, chỉ commit offset sau khi ghi xong (xem <a href="#/lesson/idempotency-key">Idempotency</a>).
        </li>
        <li>
          <b>Đo lag</b>, chấp nhận eventual consistency cho trang tìm kiếm; tiền luôn tính từ DB.
        </li>
        <li>
          <b>Reindex</b> bằng index mới + backfill có version + ghi kép từ luồng sự kiện + alias chuyển nguyên tử (cùng tinh thần expand/contract
          của <a href="#/lesson/zero-downtime-migration">Zero-downtime migration</a>).
        </li>
        <li>
          <b>Đối chiếu</b> định kỳ làm lưới an toàn và làm số đo sức khoẻ của đường ống.
        </li>
      </ol>

      <h2>So sánh các cách đồng bộ</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Dual write</th>
            <th>Outbox</th>
            <th>CDC (Debezium)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>ES timeout</td>
            <td>Lệch vĩnh viễn tới lần sửa sau</td>
            <td>Retry, chỉ trễ</td>
            <td>Retry, chỉ trễ</td>
          </tr>
          <tr>
            <td>Hai lần sửa sát nhau</td>
            <td>Có thể đè sai thứ tự</td>
            <td>Đúng thứ tự (partition + version)</td>
            <td>Đúng thứ tự commit</td>
          </tr>
          <tr>
            <td>Sửa bằng SQL tay / migration</td>
            <td>Không đồng bộ</td>
            <td>Không đồng bộ (trừ khi ghi outbox)</td>
            <td>Bắt được hết</td>
          </tr>
          <tr>
            <td>Cái giá</td>
            <td>Rẻ lúc đầu, đắt lúc sự cố</td>
            <td>Bảng outbox, relay, dọn dẹp</td>
            <td>wal_level=logical, slot giữ WAL, vận hành Kafka Connect</td>
          </tr>
          <tr>
            <td>Đo được lệch</td>
            <td>Không</td>
            <td>Lag + dòng chưa gửi</td>
            <td>Lag + WAL giữ lại</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp & hiểu nhầm</h2>
      <ul>
        <li>
          <b>"Retry là đủ"</b>: retry trong RAM chết cùng pod. Không có bản ghi bền thì không có bảo đảm.
        </li>
        <li>
          <b>"Kafka giữ thứ tự"</b>: chỉ trong một partition và chỉ khi key đúng. Producer gửi không có key, hoặc đổi số partition, là mất thứ tự.
          Rebalance còn làm giao lại sự kiện cũ, nên vẫn cần version.
        </li>
        <li>
          <b>Tin payload sự kiện</b>: sự kiện giao lại muộn mang dữ liệu cũ. Đọc lại DB, hoặc ít nhất ghi kèm version.
        </li>
        <li>
          <b>Dùng version nội bộ của ES</b> (<code>if_seq_no</code>) cho đồng bộ: nó phản ánh thứ tự ghi vào ES, không phải thứ tự trong DB. Đồng bộ
          từ nguồn ngoài thì dùng <code>external</code>.
        </li>
        <li>
          <b>Xoá doc với external version</b>: ES chỉ giữ tombstone trong <code>index.gc_deletes</code> (mặc định 60 s); sự kiện cũ tới sau đó có
          thể "hồi sinh" doc. Dùng soft-delete (cờ <code>deleted</code>) cho chắc.
        </li>
        <li>
          <b>Reindex mà quên luồng sự kiện</b>: backfill là ảnh chụp; thay đổi trong lúc chạy phải được ghi kép hoặc phát lại, nếu không v2 sinh ra
          đã lệch.
        </li>
        <li>
          <b>Hiển thị giá trong giỏ từ ES</b>: biến độ trễ chấp nhận được thành sai tiền.
        </li>
      </ul>

      <h2>Liên hệ thực tế: tự quan sát</h2>
      <pre>
        <code>{`# Lag của indexer
kafka-consumer-groups.sh --bootstrap-server kafka:9092 --describe --group search-indexer
# WAL bị slot giữ lại (CDC)
psql -c "SELECT slot_name, active, pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)) FROM pg_replication_slots"
# Doc trong ES và version của nó
curl -s 'localhost:9200/products/_doc/1042?filter_path=_version,_source.price'
# Alias đang trỏ đâu
curl -s 'localhost:9200/_cat/aliases/products?v'
# Thử ghi version cũ để thấy 409
curl -s -XPUT 'localhost:9200/products_v1/_doc/1042?version=8&version_type=external' -H 'content-type: application/json' -d '{"price":199000}'
# Analyzer mới cắt gì
curl -s 'localhost:9200/products_v2/_analyze' -H 'content-type: application/json' -d '{"analyzer":"vi_fold","text":"Áo thun"}'`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'search-sync',
  section: 'capstone',
  order: 926,
  level: 'Middle',
  title: 'Đồng bộ PostgreSQL sang Elasticsearch không lệch dữ liệu',
  short: 'Đồng bộ search',
  summary:
    'Sửa giá sản phẩm mà ô tìm kiếm vẫn hiện giá cũ: dual write mất đồng bộ, chuyển sang outbox hoặc CDC, giữ thứ tự bằng version, và reindex toàn bộ không downtime bằng alias.',
  code: [
    { name: 'sync', lang: 'go', source: '', variants: SYNC, caption: 'Dual write (sai) và indexer tiêu thụ Kafka, ghi ES với external version' },
    { name: 'sync.sql', lang: 'sql', source: SQL, caption: 'Bảng nguồn, outbox, CDC, backfill, đối chiếu' },
    { name: 'es.txt', lang: 'text', source: ES, caption: 'Elasticsearch: version, mapping v2, alias, đo lag' },
  ],
  inputs: [
    {
      key: 'sync',
      label: 'Cách đồng bộ',
      type: 'select',
      options: [
        { value: 'dual', label: 'Dual write trong code' },
        { value: 'outbox', label: 'Transactional outbox' },
        { value: 'cdc', label: 'CDC (Debezium đọc WAL)' },
      ],
    },
    {
      key: 'fault',
      label: 'Sự cố',
      type: 'select',
      options: [
        { value: 'timeout', label: 'ES timeout ở lần sửa 2' },
        { value: 'reorder', label: 'Sự kiện đến sai thứ tự' },
        { value: 'none', label: 'Không sự cố' },
      ],
    },
    { key: 'reindex', label: 'Reindex toàn bộ (đổi analyzer)', type: 'toggle' },
  ],
  defaults: { sync: 'dual', fault: 'timeout', reindex: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'hw', label: 'PostgreSQL: nguồn sự thật' },
    { tone: 'dns', label: 'Sự kiện / Kafka / alias' },
    { tone: 'net', label: 'Elasticsearch' },
    { tone: 'danger', label: 'Lệch dữ liệu' },
  ],
};

export default lesson;
