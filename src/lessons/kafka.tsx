import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Mover, Pill, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type CellSt = 'new' | 'read' | 'done' | 'dup' | 'lost';
type Mode = 'after' | 'before';

interface Cell {
  id: number;
  key: string;
  st: CellSt;
}

interface Member {
  id: string;
  alive: boolean;
  joined: boolean;
  parts: number[];
  status: string;
  tone: Tone;
}

interface S {
  logs: Cell[][];
  sending: { id: number; key: string; p: number } | null;
  calc: string;
  committed: number[];
  members: Member[];
  brokerAlive: boolean[];
  leaders: number[];
  isr: number[][];
  hlPart: number[];
  hlBroker: number[];
  active: string[];
}

const P = 3;
/** "Hash" cố định cho từng key (minh hoạ murmur2(key) % 3). */
const PART_OF: Record<string, number> = { u1: 1, u2: 0, u3: 2, u4: 0, u5: 2 };
const HASH_OF: Record<string, string> = { u1: '0x5f1c3a07', u2: '0x2b9e44d1', u3: '0x7a04c1e8', u4: '0x1d6f0b93', u5: '0x6e21f7a2' };
const FIRST: string[] = ['u1', 'u2', 'u3', 'u1', 'u4', 'u2', 'u5', 'u1'];
const LATER: string[] = ['u2', 'u3', 'u1'];

/* ---------------- Code ---------------- */

const PRODUCER: CodeFile['variants'] = {
  go: {
    file: 'producer.go',
    source: `// producer.go: order-service (segmentio/kafka-go)
var w = &kafka.Writer{
	Addr:         kafka.TCP("kafka-1:9092", "kafka-2:9092", "kafka-3:9092"),
	Topic:        "orders",
	RequiredAcks: kafka.RequireAll,         // acks=all: chờ mọi replica trong ISR «acks»
	Balancer:     &kafka.Murmur2Balancer{}, // partition = murmur2(key) % số partition (giống Java) «part»
	// kafka-go chưa có idempotent producer: retry có thể ghi trùng, «idem»
	// cần thì dùng franz-go (idempotent mặc định) hoặc để consumer tự khử trùng «idem»
}

func publishOrder(ctx context.Context, order Order) error {
	value, _ := json.Marshal(order)
	return w.WriteMessages(ctx, kafka.Message{ «send»
		Key:   []byte(order.UserID), // cùng key → cùng partition → giữ thứ tự «send,key»
		Value: value, «send»
	}) «send»
}
`,
  },
  node: {
    file: 'producer.ts',
    source: `// producer.ts: order-service (kafkajs)
import { Kafka } from "kafkajs";
const kafka = new Kafka({ brokers: ["kafka-1:9092", "kafka-2:9092", "kafka-3:9092"] });
const producer = kafka.producer({ idempotent: true }); // retry không ghi trùng «idem»
await producer.connect();

export async function publishOrder(order: Order) {
  await producer.send({ «send»
    topic: "orders", «send»
    acks: -1,                        // acks=all: chờ mọi replica trong ISR «send,acks»
    messages: [{ «send»
      key: order.userId,             // cùng key → cùng partition → giữ thứ tự «send,key»
      value: JSON.stringify(order), «send»
    }], «send»
  }); «send»
}
// partition = murmur2(key) % số partition   (default partitioner) «part»
`,
  },
  java: {
    file: 'OrderPublisher.java',
    source: `// OrderPublisher.java: order-service (spring-kafka)
// application.yml (Kafka client 3.x mặc định đã bật cả hai):
//   spring.kafka.bootstrap-servers: kafka-1:9092,kafka-2:9092,kafka-3:9092
//   spring.kafka.producer.acks: all                        # chờ mọi replica trong ISR «acks»
//   spring.kafka.producer.properties.enable.idempotence: true  # retry không ghi trùng «idem»
@Service
class OrderPublisher {
  private final KafkaTemplate<String, String> kafka;
  private final ObjectMapper json;
  OrderPublisher(KafkaTemplate<String, String> kafka, ObjectMapper json) { this.kafka = kafka; this.json = json; }

  CompletableFuture<SendResult<String, String>> publishOrder(Order order) {
    return kafka.send("orders", «send»
        order.userId(),                  // key: cùng key → cùng partition → giữ thứ tự «send,key»
        json.writeValueAsString(order)); «send»
  }
}
// partition = murmur2(key) % số partition   (partitioner mặc định của Java client) «part»
`,
  },
  csharp: {
    file: 'Producer.cs',
    source: `// Producer.cs: order-service (Confluent.Kafka)
var config = new ProducerConfig {
    BootstrapServers = "kafka-1:9092,kafka-2:9092,kafka-3:9092",
    EnableIdempotence = true,                 // retry không ghi trùng «idem»
    Acks = Acks.All,                          // chờ mọi replica trong ISR «acks»
    // librdkafka mặc định dùng CRC32; chọn murmur2 để khớp producer Java: «part»
    Partitioner = Partitioner.Murmur2Random,  // partition = murmur2(key) % số partition «part»
};
using var producer = new ProducerBuilder<string, string>(config).Build();

async Task PublishOrder(Order order) =>
    await producer.ProduceAsync("orders", new Message<string, string> { «send»
        Key = order.UserId,                   // cùng key → cùng partition → giữ thứ tự «send,key»
        Value = JsonSerializer.Serialize(order), «send»
    }); «send»
`,
  },
  rust: {
    file: 'producer.rs',
    source: `// producer.rs: order-service (rdkafka)
fn new_producer() -> KafkaResult<FutureProducer> {
    ClientConfig::new()
        .set("bootstrap.servers", "kafka-1:9092,kafka-2:9092,kafka-3:9092")
        .set("enable.idempotence", "true")     // retry không ghi trùng «idem»
        .set("acks", "all")                    // chờ mọi replica trong ISR «acks»
        .set("partitioner", "murmur2_random")  // murmur2(key) % số partition, giống Java «part»
        .create()
}

async fn publish_order(producer: &FutureProducer, order: &Order) -> anyhow::Result<()> {
    let value = serde_json::to_string(order)?;
    producer.send( «send»
        FutureRecord::to("orders") «send»
            .key(&order.user_id)               // cùng key → cùng partition → giữ thứ tự «send,key»
            .payload(&value), «send»
        Duration::from_secs(5), «send»
    ).await.map_err(|(e, _)| e)?; «send»
    Ok(())
}
`,
  },
};

const CONSUMER: CodeFile['variants'] = {
  go: {
    file: 'consumer.go',
    source: `// consumer.go: email-svc, chạy N bản với CÙNG GroupID (segmentio/kafka-go)
r := kafka.NewReader(kafka.ReaderConfig{
	Brokers: []string{"kafka-1:9092", "kafka-2:9092", "kafka-3:9092"},
	GroupID: "email-svc", SessionTimeout: 45 * time.Second, «group»
	Topic:   "orders", StartOffset: kafka.FirstOffset, «sub»
})

for { «loop»
	msg, err := r.FetchMessage(ctx) // FetchMessage KHÔNG tự commit (khác ReadMessage) «poll»
	if err != nil { break }
	// r.CommitMessages(ctx, msg)    // commit TRƯỚC: crash → mất message «before»
	var order Order
	json.Unmarshal(msg.Value, &order)
	sendOrderEmail(order)            // có thể crash ở đây «process»
	r.CommitMessages(ctx, msg)       // commit SAU: crash → xử lý lại (trùng) «after»
}
`,
  },
  node: {
    file: 'consumer.ts',
    source: `// consumer.ts: email-svc, chạy N bản với CÙNG groupId (kafkajs)
const consumer = kafka.consumer({ groupId: "email-svc", sessionTimeout: 45000 }); «group»
await consumer.connect();
await consumer.subscribe({ topic: "orders", fromBeginning: true }); «sub»

await consumer.run({
  autoCommit: false,                 // tự quyết định thời điểm commit «poll»
  eachBatch: async ({ batch }) => { «poll»
    const next = String(Number(batch.lastOffset()) + 1);
    const commit = () => consumer.commitOffsets([{ topic: batch.topic, partition: batch.partition, offset: next }]); «before»
    // await commit();               // commit TRƯỚC: crash → mất message «before»
    for (const msg of batch.messages) { «loop»
      await sendOrderEmail(JSON.parse(msg.value!.toString()));  // có thể crash ở đây «process»
    }
    await commit();                  // commit SAU: crash → xử lý lại (trùng) «after»
  },
});
`,
  },
  java: {
    file: 'OrderEmailListener.java',
    source: `// OrderEmailListener.java: email-svc, chạy N bản với CÙNG groupId (spring-kafka)
// application.yml: consumer.enable-auto-commit=false, auto-offset-reset=earliest,
//   properties.session.timeout.ms=45000, listener.ack-mode=manual
@Component
class OrderEmailListener {
  @KafkaListener(topics = "orders", groupId = "email-svc", batch = "true") «group,sub»
  void onBatch(List<ConsumerRecord<String, String>> batch, Acknowledgment ack) { «poll»
    // ack.acknowledge();             // commit TRƯỚC: crash → mất message «before»
    for (var rec : batch) { «loop»
      sendOrderEmail(json.readValue(rec.value(), Order.class)); // có thể crash ở đây «process»
    }
    ack.acknowledge();                // commit SAU: crash → xử lý lại (trùng) «after»
  }
}
`,
  },
  csharp: {
    file: 'Consumer.cs',
    source: `// Consumer.cs: email-svc, chạy N bản với CÙNG GroupId (Confluent.Kafka)
var config = new ConsumerConfig {
    BootstrapServers = "kafka-1:9092,kafka-2:9092,kafka-3:9092",
    GroupId = "email-svc", SessionTimeoutMs = 45000, «group»
    AutoOffsetReset = AutoOffsetReset.Earliest,
    EnableAutoCommit = false,          // tự quyết định thời điểm commit «poll»
};
using var consumer = new ConsumerBuilder<string, string>(config).Build();
consumer.Subscribe("orders"); «sub»

while (!ct.IsCancellationRequested) { «loop»
    var cr = consumer.Consume(ct); «poll»
    // consumer.Commit(cr);            // commit TRƯỚC: crash → mất message «before»
    await SendOrderEmail(JsonSerializer.Deserialize<Order>(cr.Message.Value)!); // có thể crash «process»
    consumer.Commit(cr);               // commit SAU: crash → xử lý lại (trùng) «after»
}
`,
  },
  rust: {
    file: 'consumer.rs',
    source: `// consumer.rs: email-svc, chạy N bản với CÙNG group.id (rdkafka)
let consumer: StreamConsumer = ClientConfig::new()
    .set("bootstrap.servers", "kafka-1:9092,kafka-2:9092,kafka-3:9092")
    .set("group.id", "email-svc").set("session.timeout.ms", "45000") «group»
    .set("auto.offset.reset", "earliest")
    .set("enable.auto.commit", "false")   // tự quyết định thời điểm commit «poll»
    .create()?;
consumer.subscribe(&["orders"])?; «sub»

loop { «loop»
    let msg = consumer.recv().await?; «poll»
    // consumer.commit_message(&msg, CommitMode::Sync)?;  // commit TRƯỚC: crash → mất message «before»
    let order: Order = serde_json::from_slice(msg.payload().unwrap_or_default())?;
    send_order_email(order).await?;       // có thể crash ở đây «process»
    consumer.commit_message(&msg, CommitMode::Sync)?;     // commit SAU: crash → xử lý lại (trùng) «after»
}
`,
  },
};

const KAFKA_SH = `# Tạo topic: 3 partition, mỗi partition 3 bản sao
kafka-topics.sh --bootstrap-server kafka-1:9092 --create --topic orders \\
  --partitions 3 --replication-factor 3 --config min.insync.replicas=2

# Leader, replicas, ISR của từng partition
kafka-topics.sh --bootstrap-server kafka-1:9092 --describe --topic orders
# Partition: 1  Leader: 2  Replicas: 2,3,1  Isr: 2,3,1

# Consumer group: ai giữ partition nào, committed offset, lag
kafka-consumer-groups.sh --bootstrap-server kafka-1:9092 --describe --group email-svc

# Tua lại: đọc lại từ đầu (group phải đang dừng)
kafka-consumer-groups.sh --bootstrap-server kafka-1:9092 --group email-svc \\
  --topic orders --reset-offsets --to-earliest --execute
`;

/* ---------------- Build ---------------- */

/** Range assignor: chia 3 partition theo thứ tự cho các member đang sống. */
function assign(members: Member[]) {
  const live = members.filter((m) => m.alive && m.joined);
  members.forEach((m) => (m.parts = []));
  const n = live.length;
  if (!n) return;
  const per = Math.floor(P / n);
  const extra = P % n;
  let p = 0;
  live.forEach((m, i) => {
    const k = per + (i < extra ? 1 : 0);
    for (let j = 0; j < k; j++) m.parts.push(p++);
  });
}

function build(inputs: Record<string, unknown>) {
  const N = Math.max(2, Math.min(4, Number(inputs.consumers) || 4));
  const mode = (inputs.commit === 'before' ? 'before' : 'after') as Mode;

  const mem = (id: string): Member => ({ id, alive: true, joined: false, parts: [], status: 'chưa chạy', tone: 'muted' });
  const r = recorder<S>({
    logs: [[], [], []],
    sending: null,
    calc: '',
    committed: [0, 0, 0],
    members: ['C1', 'C2', 'C3', 'C4'].map(mem),
    brokerAlive: [true, true, true],
    leaders: [0, 1, 2],
    isr: [
      [0, 1, 2],
      [1, 2, 0],
      [2, 0, 1],
    ],
    hlPart: [],
    hlBroker: [],
    active: [],
  });
  const s = r.state;
  let nextId = 0;
  const append = (key: string) => {
    const p = PART_OF[key];
    s.logs[p].push({ id: nextId++, key, st: 'new' });
    return p;
  };
  const M = (id: string) => s.members.find((m) => m.id === id)!;
  const partsTxt = (m: Member) => (m.parts.length ? m.parts.map((p) => `P${p}`).join(', ') : 'không có (idle)');

  /* ---------- 1. Topic & partition ---------- */
  r.step(
    {
      title: 'Topic "orders": 3 partition, mỗi partition là một log',
      note: (
        <>
          <p>
            Kafka không có "queue" theo nghĩa RabbitMQ. Một <b>topic</b> được chia thành nhiều <b>partition</b>; mỗi partition là một{' '}
            <b>log chỉ ghi nối thêm</b> (append-only) trên đĩa. Mỗi message có một số thứ tự tăng dần trong partition của nó: <b>offset</b>.
          </p>
          <p>
            Topic này có 3 partition, <b>replication factor 3</b>: mỗi partition có 3 bản sao trên 3 broker, một bản là <b>leader</b> (nhận
            ghi và đọc), hai bản là <b>follower</b> (chép theo leader).
          </p>
        </>
      ),
      code: 'kafka.sh:1-3',
      log: log.os('kafka: topic orders created (partitions=3, rf=3, min.insync.replicas=2)'),
    },
    () => {
      s.active = ['topic', 'brokers'];
    },
  );

  /* ---------- 2. Produce ---------- */
  r.step(
    {
      title: 'Producer gửi message key "u1": hash → partition 1',
      note: (
        <>
          <p>
            Producer chọn partition từ <b>key</b> của message: <code>murmur2("u1") % 3 = 1</code>. Cùng một key luôn rơi vào cùng một
            partition, nên mọi sự kiện của user <code>u1</code> nằm trong <b>một log, đúng thứ tự</b>. Không có key thì producer rải đều
            (sticky/round-robin) và mất đảm bảo thứ tự theo user.
          </p>
          <p>Producer gửi thẳng tới broker đang là leader của partition 1 (kafka-2), không qua trung gian nào.</p>
        </>
      ),
      code: 'producer:@key,@part',
      log: log.app(`producer: key=u1 murmur2=${HASH_OF.u1} → partition 1`),
    },
    () => {
      s.sending = { id: 0, key: 'u1', p: 1 };
      s.calc = 'u1 → P1';
      s.hlPart = [1];
      s.active = ['prod'];
    },
  );

  r.step(
    {
      title: 'Leader ghi offset 0, follower chép, acks=all',
      note: (
        <>
          <p>
            Leader của P1 (kafka-2) nối message vào cuối log: <b>offset 0</b>. Hai follower (kafka-3, kafka-1) liên tục <b>fetch</b> từ leader
            để chép. Tập replica đang theo kịp leader gọi là <b>ISR</b> (in-sync replicas).
          </p>
          <p>
            Với <code>acks=all</code>, leader chỉ trả lời producer khi <b>mọi replica trong ISR</b> đã có message. Kết hợp với{' '}
            <code>min.insync.replicas=2</code>: nếu ISR co lại còn 1, broker từ chối ghi thay vì nhận một ghi chỉ nằm trên một máy.
          </p>
        </>
      ),
      code: 'producer:@acks',
      log: [log.net('kafka-2: P1 append offset 0'), log.net('kafka-3, kafka-1: fetch P1 → in sync'), log.ok('ack → producer (acks=all)')],
    },
    () => {
      s.sending = null;
      append('u1');
      s.hlBroker = [0, 1, 2];
      s.active = ['topic', 'brokers'];
    },
  );

  r.step(
    {
      title: 'u2 → P0, u3 → P2',
      note: (
        <p>
          Hai message tiếp theo có key khác, hash ra partition khác, nên được ghi <b>song song</b> trên hai leader khác nhau (kafka-1 cho P0,
          kafka-3 cho P2). Đây là cách Kafka mở rộng: thêm partition = thêm log ghi song song, trải trên nhiều broker.
        </p>
      ),
      code: 'producer:@send',
      log: log.net(`u2 → P0 (${HASH_OF.u2}), u3 → P2 (${HASH_OF.u3})`),
    },
    () => {
      append('u2');
      append('u3');
      s.calc = 'u2 → P0 · u3 → P2';
      s.hlBroker = [];
      s.hlPart = [0, 2];
      s.active = ['topic', 'prod'];
    },
  );

  r.step(
    {
      title: 'Thêm 5 message: thứ tự chỉ đúng trong từng partition',
      note: (
        <>
          <p>
            Ba sự kiện của <code>u1</code> nằm ở P1 offset 0, 1, 2 theo đúng thứ tự gửi. Nhưng giữa các partition <b>không có thứ tự chung</b>:
            không thể nói P0 offset 1 xảy ra trước hay sau P2 offset 1.
          </p>
          <p>
            Vì vậy chọn key là quyết định thiết kế: key theo <code>userId</code> hay <code>orderId</code> thì mọi sự kiện của đối tượng đó đúng
            thứ tự. Key quá "nóng" (một khách hàng khổng lồ) làm một partition quá tải: <b>hot partition</b>.
          </p>
        </>
      ),
      code: 'producer:@key',
      log: log.net('u1 → P1, u4 → P0, u2 → P0, u5 → P2, u1 → P1'),
    },
    () => {
      FIRST.slice(3).forEach(append);
      s.calc = 'u1→P1 u4→P0 u2→P0 u5→P2 u1→P1';
      s.hlPart = [1];
      s.active = ['topic'];
    },
  );

  r.step(
    {
      title: 'Đọc không xoá: message nằm đó theo retention',
      note: (
        <>
          <p>
            Khác hẳn queue truyền thống: consumer đọc xong, message <b>vẫn còn</b> trong log. Kafka chỉ xoá theo <b>retention</b> (mặc định 7
            ngày, hoặc theo dung lượng), hoặc giữ bản mới nhất mỗi key với <b>compaction</b>.
          </p>
          <p>
            Hệ quả: nhiều nhóm consumer độc lập (email-svc, analytics, search-indexer) đọc <b>cùng</b> dữ liệu, mỗi nhóm tự nhớ mình đã đọc tới
            đâu, và có thể <b>tua lại</b> đọc từ quá khứ.
          </p>
        </>
      ),
      code: 'kafka.sh:12-14',
      log: log.os('retention.ms=604800000 (7 ngày)'),
    },
    () => {
      s.hlPart = [];
      s.calc = '';
      s.active = ['topic'];
    },
  );

  /* ---------- 3. Consumer group ---------- */
  r.step(
    {
      title: 'Consumer group "email-svc": C1, C2 tham gia',
      note: (
        <>
          <p>
            Hai tiến trình chạy với cùng <code>groupId: "email-svc"</code>. Chúng gửi JoinGroup tới <b>group coordinator</b> (một broker), một
            member làm leader nhóm và tính phân công: <b>mỗi partition được giao cho đúng một consumer</b> trong nhóm.
          </p>
          <p>
            3 partition, 2 consumer: C1 nhận P0 và P1, C2 nhận P2. Nhờ quy tắc "một partition, một consumer", thứ tự trong partition được giữ
            nguyên khi xử lý.
          </p>
        </>
      ),
      code: 'consumer:@group,@sub',
      log: [log.net('C1, C2 → coordinator (kafka-1): JoinGroup'), log.ok('assignment: C1=[P0,P1] C2=[P2]')],
    },
    () => {
      M('C1').joined = true;
      M('C2').joined = true;
      assign(s.members);
      s.members.forEach((m) => {
        if (m.joined) {
          m.status = `giữ ${partsTxt(m)}`;
          m.tone = 'dns';
        }
      });
      s.active = ['group'];
    },
  );

  r.step(
    {
      title: 'Đọc, xử lý, commit offset',
      note: (
        <>
          <p>
            Consumer <b>kéo</b> (poll) dữ liệu theo lô từ leader. C1 xử lý P1 offset 0–2, C2 xử lý P2 offset 0–1. Xong, chúng <b>commit</b>{' '}
            offset: ghi vào topic nội bộ <code>__consumer_offsets</code> rằng "nhóm email-svc đã xong P1 tới trước offset 3".
          </p>
          <p>
            Offset được commit là vị trí <b>message tiếp theo cần đọc</b>, không phải message cuối cùng đã đọc. Đây là toàn bộ "trạng thái"
            của consumer: một con số cho mỗi partition.
          </p>
        </>
      ),
      code: 'consumer:@poll,@loop,@process,@after',
      log: log.ok('commit email-svc: P1=3, P2=2'),
    },
    () => {
      s.logs[1].forEach((c) => (c.st = 'done'));
      s.logs[2].forEach((c) => (c.st = 'done'));
      s.committed[1] = s.logs[1].length;
      s.committed[2] = s.logs[2].length;
      M('C1').status = 'xong P1 · commit 3';
      M('C2').status = 'xong P2 · commit 2';
      s.hlPart = [1, 2];
      s.active = ['group', 'table'];
    },
  );

  /* ---------- 4. Crash & reprocess ---------- */
  const p0len = s.logs[0].length;
  r.step(
    {
      title: mode === 'before' ? 'C1 lấy lô P0 [0..2] và commit NGAY (trước khi xử lý)' : 'C1 lấy lô P0 [0..2], định xử lý xong mới commit',
      note:
        mode === 'before' ? (
          <p>
            Ở chế độ <b>commit trước</b>, C1 ghi committed = 3 cho P0 ngay khi nhận lô, rồi mới gửi email. Nhìn thì "an toàn" vì không bao giờ
            xử lý trùng. Xem điều gì xảy ra nếu nó chết giữa chừng.
          </p>
        ) : (
          <p>
            Ở chế độ <b>commit sau</b>, C1 xử lý từng message trong lô, xong cả lô mới commit. Trong lúc xử lý, committed của P0 vẫn là 0.
          </p>
        ),
      code: mode === 'before' ? 'consumer:@before' : 'consumer:@poll,@loop',
      log: mode === 'before' ? log.warn('C1: commit P0=3 (chưa xử lý gì)') : log.app('C1: poll P0 offset 0..2'),
    },
    () => {
      s.logs[0].forEach((c) => (c.st = 'read'));
      if (mode === 'before') s.committed[0] = p0len;
      M('C1').status = mode === 'before' ? 'nhận P0[0..2] · đã commit 3' : 'nhận P0[0..2] · chưa commit';
      s.hlPart = [0];
      s.active = ['group', 'table', 'topic'];
    },
  );

  r.step(
    {
      title: 'Gửi email cho offset 0, 1, rồi C1 sập',
      note: (
        <>
          <p>
            Email cho offset 0 và 1 đã gửi đi thật. Đang xử lý offset 2 thì pod C1 bị OOM-kill.{' '}
            {mode === 'before'
              ? 'Committed của P0 đã là 3, dù offset 2 chưa bao giờ được xử lý xong.'
              : 'Committed của P0 vẫn là 0, dù hai email đã gửi.'}
          </p>
          <p>Không thể làm "gửi email" và "commit offset" trong một thao tác nguyên tử, nên luôn có một khe hở. Câu hỏi là khe hở nằm ở đâu.</p>
        </>
      ),
      code: 'consumer:@loop,@process',
      log: [log.app('C1: email sent for P0@0, P0@1'), log.warn('C1: OOMKilled while processing P0@2')],
    },
    () => {
      s.logs[0][0].st = 'done';
      s.logs[0][1].st = 'done';
      const c1 = M('C1');
      c1.alive = false;
      c1.status = 'mất heartbeat';
      c1.tone = 'danger';
      s.active = ['group'];
    },
  );

  r.step(
    {
      title: 'Hết session timeout: rebalance, C2 nhận cả 3 partition',
      note: (
        <>
          <p>
            Consumer gửi <b>heartbeat</b> đều đặn tới coordinator. Quá <code>session.timeout.ms</code> (45 giây) không nghe tiếng C1, coordinator
            loại nó khỏi nhóm và kích hoạt <b>rebalance</b>: tính lại phân công cho các member còn sống. C2 nhận cả P0, P1, P2.
          </p>
          <p>
            Trong lúc rebalance kiểu cũ (eager), <b>cả nhóm dừng đọc</b>. Assignor <code>cooperative-sticky</code> giảm điều này: chỉ partition
            phải đổi chủ mới tạm dừng.
          </p>
        </>
      ),
      code: 'consumer:@group',
      log: [log.warn('coordinator: C1 session timeout → rebalance'), log.ok('assignment: C2=[P0,P1,P2]')],
    },
    () => {
      assign(s.members);
      M('C2').status = `giữ ${partsTxt(M('C2'))}`;
      s.hlPart = [0];
      s.active = ['group'];
    },
  );

  r.step(
    {
      title: mode === 'before' ? 'C2 đọc P0 từ offset 3: offset 2 bị MẤT' : 'C2 đọc P0 từ offset 0: xử lý lại 0, 1 (TRÙNG)',
      note:
        mode === 'before' ? (
          <>
            <p>
              Chủ mới của P0 bắt đầu từ committed offset = 3. Offset 2 <b>không bao giờ được xử lý</b>: khách hàng không nhận email. Đây là{' '}
              <b>at-most-once</b>: không trùng nhưng có thể mất.
            </p>
            <p>Chỉ chấp nhận được cho dữ liệu mất vài bản ghi cũng không sao (metrics, log thô). Đổi Inputs → "commit sau xử lý" để so sánh.</p>
          </>
        ) : (
          <>
            <p>
              Chủ mới của P0 bắt đầu từ committed offset = 0, nên xử lý lại offset 0 và 1: hai khách hàng nhận email <b>hai lần</b>; offset 2 được
              xử lý lần đầu. Xong thì commit 3. Đây là <b>at-least-once</b>: không mất, nhưng có thể trùng.
            </p>
            <p>
              Cách chữa không phải là commit sớm hơn, mà là làm consumer <b>idempotent</b>: lưu <code>event_id</code> đã xử lý (bài{' '}
              <a href="#/lesson/idempotency-key">Idempotency key</a>), hoặc ghi kết quả và offset trong cùng một transaction DB.
            </p>
          </>
        ),
      code: 'consumer:@loop,@process,@after',
      log: mode === 'before' ? log.warn('C2: start P0@3 → P0@2 never processed') : log.warn('C2: start P0@0 → reprocess @0, @1 (duplicate emails)'),
    },
    () => {
      if (mode === 'before') s.logs[0][2].st = 'lost';
      else {
        s.logs[0][0].st = 'dup';
        s.logs[0][1].st = 'dup';
        s.logs[0][2].st = 'done';
        s.committed[0] = p0len;
      }
      M('C2').status = mode === 'before' ? 'P0 từ offset 3' : 'xử lý lại P0 · commit 3';
      s.active = ['group', 'table', 'topic'];
    },
  );

  /* ---------- 5. Scale the group ---------- */
  r.step(
    {
      title: 'C1 khởi động lại, rebalance về 2 consumer',
      note: (
        <p>
          Kubernetes khởi động lại pod C1, nó JoinGroup lần nữa. Lại rebalance: C1 = [P0, P1], C2 = [P2]. Consumer không mang trạng thái gì
          theo mình: chủ mới của partition chỉ cần đọc committed offset là biết đi tiếp từ đâu.
        </p>
      ),
      code: 'consumer:@group,@sub',
      log: log.ok('rebalance: C1=[P0,P1] C2=[P2]'),
    },
    () => {
      const c1 = M('C1');
      c1.alive = true;
      c1.tone = 'dns';
      assign(s.members);
      s.members.forEach((m) => m.joined && (m.status = `giữ ${partsTxt(m)}`));
      s.hlPart = [];
      s.active = ['group'];
    },
  );

  if (N >= 3) {
    r.step(
      {
        title: 'Thêm C3: mỗi consumer một partition',
        note: (
          <p>
            Traffic tăng, ta scale email-svc lên 3 bản. C3 join, rebalance (range assignor): C1 = P0, C2 = P1, C3 = P2. Giờ 3 partition được xử lý <b>song song</b> trên 3 tiến trình: thông lượng gấp ba so với một consumer.
          </p>
        ),
        code: 'consumer:@group',
        log: log.ok('rebalance: C1=[P0] C2=[P1] C3=[P2]'),
      },
      () => {
        M('C3').joined = true;
        M('C3').tone = 'dns';
        assign(s.members);
        s.members.forEach((m) => m.joined && (m.status = `giữ ${partsTxt(m)}`));
        s.active = ['group'];
      },
    );
  }
  if (N >= 4) {
    r.step(
      {
        title: 'Thêm C4: không còn partition nào, C4 ngồi chơi',
        note: (
          <>
            <p>
              C4 join, nhưng chỉ có 3 partition và mỗi partition chỉ thuộc một consumer trong nhóm. C4 <b>idle</b>: chạy, tốn tài nguyên,
              không nhận message nào (nó chỉ hữu ích như dự phòng khi ai đó chết).
            </p>
            <p>
              <b>Số partition là giới hạn trên của độ song song</b> trong một consumer group. Muốn 10 consumer chạy song song thì topic cần ít
              nhất 10 partition, nên thường tạo dư từ đầu (tăng partition sau này làm thay đổi key → partition).
            </p>
          </>
        ),
        code: 'kafka.sh:2-3',
        log: log.warn('rebalance: C4=[] (idle: consumers > partitions)'),
      },
      () => {
        M('C4').joined = true;
        assign(s.members);
        s.members.forEach((m) => m.joined && (m.status = m.parts.length ? `giữ ${partsTxt(m)}` : 'idle: không có partition'));
        M('C4').tone = 'muted';
        s.active = ['group'];
      },
    );
  }

  r.step(
    {
      title: 'Message mới tới: consumer lag',
      note: (
        <>
          <p>
            Thêm 3 message. Mỗi partition giờ có <b>log-end-offset</b> (LEO) lớn hơn committed offset của nhóm. Hiệu số là{' '}
            <b>consumer lag</b>: số message nhóm còn nợ. Lag là chỉ số sức khoẻ quan trọng nhất của consumer Kafka.
          </p>
          <p>
            Lag tăng đều nghĩa là consumer xử lý chậm hơn tốc độ ghi: thêm consumer (nếu còn partition trống), tối ưu xử lý, hoặc tăng
            partition. Đặt cảnh báo trên lag (bài <a href="#/lesson/prometheus-grafana">Prometheus & Grafana</a>).
          </p>
        </>
      ),
      code: 'kafka.sh:9-10',
      log: log.warn('lag email-svc: P0=1 P1=1 P2=1'),
    },
    () => {
      LATER.forEach(append);
      s.hlPart = [0, 1, 2];
      s.active = ['table', 'topic'];
    },
  );

  r.step(
    {
      title: 'Consumer đuổi kịp: lag = 0',
      note: (
        <p>
          Mỗi chủ partition đọc message mới, xử lý, commit. Lag về 0. Nhóm consumer khác (ví dụ analytics) có committed offset riêng, hoàn toàn
          không bị ảnh hưởng bởi tiến độ của email-svc.
        </p>
      ),
      code: 'consumer:@loop,@process,@after',
      log: log.ok('commit: P0=4 P1=4 P2=3 · lag 0'),
    },
    () => {
      s.logs.forEach((lg, p) => {
        lg.forEach((c) => c.st === 'new' && (c.st = 'done'));
        s.committed[p] = lg.length;
      });
      s.hlPart = [];
      s.active = ['table', 'group'];
    },
  );

  /* ---------- 6. Replication ---------- */
  r.step(
    {
      title: 'kafka-2 sập: P1 bầu leader mới từ ISR',
      note: (
        <>
          <p>
            Broker kafka-2, leader của P1, mất điện. Controller của cluster (KRaft) thấy nó mất, chọn leader mới cho P1 <b>chỉ trong ISR</b>:
            kafka-3. Vì với <code>acks=all</code> mọi message đã ack đều có trên kafka-3, <b>không mất message nào</b>. Producer và consumer
            nhận metadata mới và tự chuyển sang leader mới.
          </p>
          <p>
            ISR của mọi partition co lại còn 2 replica, vẫn đạt <code>min.insync.replicas=2</code> nên vẫn ghi được. Nếu thêm một broker nữa
            chết, partition sẽ từ chối ghi (an toàn hơn là mất dữ liệu).
          </p>
        </>
      ),
      code: 'kafka.sh:5-7',
      log: [log.warn('kafka-2 down'), log.ok('controller: P1 leader 2 → 3 · ISR [3,1]')],
    },
    () => {
      s.brokerAlive[1] = false;
      s.leaders[1] = 2;
      s.isr = s.isr.map((xs) => xs.filter((b) => b !== 1));
      s.hlBroker = [1, 2];
      s.hlPart = [1];
      s.active = ['brokers', 'topic'];
    },
  );

  r.step(
    {
      title: 'Nếu dùng acks=1 thì sao?',
      note: (
        <>
          <p>
            Với <code>acks=1</code>, leader trả lời ngay khi <b>chính nó</b> ghi xong, chưa chờ follower. Nhanh hơn, nhưng nếu leader chết ngay
            sau đó, message chưa kịp chép sang follower sẽ <b>mất</b> khi follower lên làm leader. <code>acks=0</code> thì producer không chờ gì
            cả: nhanh nhất, mất là chuyện bình thường.
          </p>
          <p>
            Bộ ba cho dữ liệu quan trọng: <code>acks=all</code> + <code>min.insync.replicas=2</code> + replication factor 3, cộng producer{' '}
            <code>idempotent</code> để retry không tạo bản ghi trùng.
          </p>
        </>
      ),
      code: 'producer:@idem,@acks',
      log: log.app('acks: 0 (fire & forget) · 1 (leader) · all (ISR)'),
    },
    () => {
      s.hlBroker = [];
      s.hlPart = [];
      s.active = ['brokers'];
    },
  );

  r.step(
    {
      title: 'Kafka khác RabbitMQ ở đâu?',
      note: (
        <>
          <p>
            <b>RabbitMQ</b> là "smart broker": định tuyến linh hoạt qua exchange, theo dõi ack từng message, xoá khi xong, retry/DLQ từng message.
            <b> Kafka</b> là "dumb broker, smart consumer": chỉ là log phân tán; consumer tự giữ offset; message giữ theo thời gian; đọc lại được;
            thứ tự chặt trong partition; throughput cực cao nhờ ghi tuần tự.
          </p>
          <p>
            Chọn RabbitMQ cho task queue, routing phức tạp, mỗi message cần retry riêng. Chọn Kafka cho event streaming, nhiều nhóm cùng đọc
            một luồng sự kiện, cần replay, hoặc khối lượng rất lớn. Xem bài <a href="#/lesson/rabbitmq">RabbitMQ</a>.
          </p>
        </>
      ),
      code: 'consumer:@group',
      log: log.app('compare: RabbitMQ (queue, push, ack) vs Kafka (log, pull, offset)'),
    },
    () => {
      s.active = ['topic', 'group'];
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Topic = nhiều partition, mỗi partition là log append-only có offset. Key → hash → partition giữ thứ tự theo key. Consumer group chia
            partition, <b>mỗi partition một consumer</b>, consumer dư thì idle. Committed offset là trạng thái của nhóm: commit sau xử lý =
            at-least-once (có thể trùng), commit trước = at-most-once (có thể mất). Replication với leader/follower, ISR và{' '}
            <code>acks=all</code> giữ dữ liệu khi broker chết.
          </p>
          <p>
            Thử: đổi <b>Commit</b> sang "trước khi xử lý" để thấy message bị mất; giảm <b>số consumer</b> xuống 2 hoặc 3.
          </p>
        </>
      ),
      log: log.ok('done'),
    },
    () => {
      s.active = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const TX = 215;
const TY = 66;
const ROW0 = TY + 50;
const ROW_STEP = 80;
const CELL_X0 = 265;
const CW = 40;
const CSTEP = 44;
const CH = 34;

const CELL_TONE: Record<CellSt, Tone> = { new: 'app', read: 'dns', done: 'ok', dup: 'danger', lost: 'danger' };
const CELL_LABEL: Record<CellSt, string> = { new: '', read: 'đang xử lý', done: '', dup: 'x2', lost: 'mất' };

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const a = s.active;
  const mode = (inputs.commit === 'before' ? 'before' : 'after') as Mode;

  const cells: { key: string; x: number; y: number; c: Cell }[] = [];
  s.logs.forEach((lg, p) => lg.forEach((c, o) => cells.push({ key: `m${c.id}`, x: CELL_X0 + o * CSTEP + CW / 2, y: ROW0 + p * ROW_STEP + CH / 2, c })));
  if (s.sending) cells.push({ key: `m${s.sending.id}`, x: 110, y: 318, c: { id: s.sending.id, key: s.sending.key, st: 'new' } });

  const lag = (p: number) => s.logs[p].length - s.committed[p];
  const ownerOf = (p: number) => s.members.find((m) => m.alive && m.joined && m.parts.includes(p))?.id ?? '—';

  return (
    <Stage label="Kafka: topic, partition, consumer group, offset, replication">
      <Label x={20} y={30} size={16} weight={700}>
        Kafka · topic "orders" · group "email-svc"
      </Label>
      <Label x={20} y={52} size={13} tone="muted">
        commit: {mode === 'after' ? 'sau khi xử lý (at-least-once)' : 'trước khi xử lý (at-most-once)'}
      </Label>

      {/* Producer */}
      <Box x={20} y={TY} w={180} h={290} title="order-service" sub="producer · acks=all" tone="app" active={a.includes('prod')}>
        <text x={12} y={62} className="label" fontSize={13}>
          partition = hash(key) % 3
        </text>
        <text x={12} y={84} className="label mono" fontSize={10} style={{ fill: 'var(--muted)' }}>
          key = order.userId
        </text>
        {s.calc && (
          <text x={12} y={120} className="label mono tone-app tone-text" fontSize={s.calc.length > 18 ? 10 : 13} fontWeight={700}>
            {s.calc}
          </text>
        )}
        <text x={12} y={150} className="label mono" fontSize={10} style={{ fill: 'var(--muted)' }}>
          idempotent: true
        </text>
        <text x={12} y={196} className="label" fontSize={13}>
          đã gửi: {s.logs.reduce((n, lg) => n + lg.length, 0)} message
        </text>
        <text x={12} y={216} className="label" fontSize={12} style={{ fill: 'var(--muted)' }}>
          cùng key → cùng partition
        </text>
      </Box>

      {/* Topic */}
      <Box x={TX} y={TY} w={445} h={290} title='topic "orders"' sub="3 partition · append-only · RF=3" tone="kernel" active={a.includes('topic')} />
      {[0, 1, 2].map((p) => {
        const y = ROW0 + p * ROW_STEP;
        const hl = s.hlPart.includes(p);
        const c = s.committed[p];
        const cx = CELL_X0 + c * CSTEP - 2;
        return (
          <g key={p}>
            <text x={TX + 12} y={y + 20} className={`label ${hl ? 'tone-kernel tone-text' : ''}`} fontSize={17} fontWeight={700}>
              P{p}
            </text>
            <text x={TX + 12} y={y + 38} className="label mono" fontSize={9} style={{ fill: 'var(--muted)' }}>
              L: k{s.leaders[p] + 1}
            </text>
            {Array.from({ length: 8 }).map((_, o) => (
              <g key={o}>
                <rect
                  x={CELL_X0 + o * CSTEP}
                  y={y}
                  width={CW}
                  height={CH}
                  rx={5}
                  style={{ fill: 'none', stroke: hl && o === s.logs[p].length ? 'var(--c-kernel)' : 'var(--line-2)', strokeDasharray: '3 3' }}
                />
                {o < s.logs[p].length && (
                  <text x={CELL_X0 + o * CSTEP + CW / 2} y={y + 49} textAnchor="middle" className="label mono" fontSize={9} style={{ fill: 'var(--muted)' }}>
                    {o}
                  </text>
                )}
              </g>
            ))}
            {s.members.some((m) => m.joined) && (
              <g>
                <line x1={cx} x2={cx} y1={y - 5} y2={y + CH + 5} style={{ stroke: 'var(--c-kernel)', strokeWidth: 2.5, transition: 'all .4s' }} />
                <text x={cx} y={y + 66} textAnchor="middle" className="label mono tone-kernel tone-text" fontSize={9}>
                  ▲ commit {c}
                </text>
              </g>
            )}
          </g>
        );
      })}

      {/* Consumer group */}
      <Box x={680} y={TY} w={260} h={290} title='group "email-svc"' sub="coordinator: kafka-1" tone="dns" active={a.includes('group')}>
        {s.members.map((m, i) => {
          const y = 66 + i * 56;
          const tone: Tone = !m.joined ? 'muted' : !m.alive ? 'danger' : m.parts.length ? 'dns' : 'muted';
          return (
            <g key={m.id} opacity={m.joined ? 1 : 0.45}>
              <text x={12} y={y} className={`label tone-${tone} tone-text`} fontSize={15} fontWeight={700}>
                {m.id}
              </text>
              {m.alive && m.joined
                ? m.parts.map((p, k) => <Pill key={p} x={44 + k * 40} y={y - 15} text={`P${p}`} tone="kernel" solid />)
                : null}
              {!m.alive && <Pill x={44} y={y - 15} text="SẬP" tone="danger" solid />}
              <text x={12} y={y + 20} className="label mono" fontSize={10} style={{ fill: m.tone === 'danger' ? 'var(--c-danger)' : 'var(--muted)' }}>
                {m.status}
              </text>
            </g>
          );
        })}
      </Box>

      {/* Brokers */}
      {[0, 1, 2].map((b) => {
        const alive = s.brokerAlive[b];
        return (
          <Box
            key={b}
            x={20 + b * 150}
            y={376}
            w={140}
            h={154}
            title={`kafka-${b + 1}`}
            sub={alive ? (b === 0 ? 'broker · coordinator' : 'broker') : 'đã sập'}
            tone={alive ? 'hw' : 'danger'}
            dashed={!alive}
            active={a.includes('brokers') && (s.hlBroker.length === 0 || s.hlBroker.includes(b))}
          >
            {[0, 1, 2].map((p) => {
              const leader = s.leaders[p] === b;
              const inIsr = s.isr[p].includes(b);
              return (
                <text
                  key={p}
                  x={12}
                  y={62 + p * 22}
                  className={`label mono ${!alive ? 'tone-danger tone-text' : leader ? 'tone-hw tone-text' : ''}`}
                  fontSize={11}
                  fontWeight={leader && alive ? 700 : 400}
                  style={!alive || leader ? undefined : { fill: 'var(--muted)' }}
                >
                  P{p} {leader ? 'leader' : 'follower'} {alive ? (inIsr ? `· ${s.logs[p].length}` : '') : '✗'}
                </text>
              );
            })}
            <text x={12} y={136} className="label" fontSize={12} style={{ fill: 'var(--muted)' }}>
              {alive ? 'số = log-end-offset' : 'ISR loại khỏi'}
            </text>
          </Box>
        );
      })}

      {/* Offsets table */}
      <Label x={490} y={386} size={13} tone="muted">
        __consumer_offsets của group "email-svc"
      </Label>
      <Html x={490} y={394} w={450} h={136}>
        <MiniTable
          tone="kernel"
          head={['partition', 'log-end', 'committed', 'lag', 'chủ', 'ISR']}
          rows={[0, 1, 2].map((p) => [
            `P${p}`,
            String(s.logs[p].length),
            String(s.committed[p]),
            <b style={{ color: lag(p) > 0 && s.members.some((m) => m.joined) ? 'var(--c-danger)' : undefined }}>{s.members.some((m) => m.joined) ? lag(p) : '—'}</b>,
            ownerOf(p),
            s.isr[p].map((b) => b + 1).join(','),
          ])}
          highlight={s.hlPart.filter(() => a.includes('table'))}
        />
      </Html>

      {/* Message cells */}
      {cells.map(({ key, x, y, c }) => {
        const tone = CELL_TONE[c.st];
        return (
          <Mover key={key} x={x} y={y}>
            <g className={`tone-${tone}`}>
              <rect
                x={-CW / 2}
                y={-CH / 2}
                width={CW}
                height={CH}
                rx={5}
                style={{ fill: c.st === 'dup' || c.st === 'lost' ? 'var(--tone)' : 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.6 }}
              />
              <text x={0} y={CELL_LABEL[c.st] ? -1 : 4} textAnchor="middle" fontSize={12} fontWeight={700} className="mono" style={c.st === 'dup' || c.st === 'lost' ? { fill: 'var(--bg)' } : undefined}>
                {c.key}
              </text>
              {CELL_LABEL[c.st] && (
                <text x={0} y={11} textAnchor="middle" fontSize={8} className="mono" style={{ fill: c.st === 'dup' || c.st === 'lost' ? 'var(--bg)' : 'var(--muted)' }}>
                  {c.st === 'read' ? '…' : CELL_LABEL[c.st]}
                </text>
              )}
            </g>
          </Mover>
        );
      })}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Kafka là một log phân tán</h2>
      <p>
        Hãy nghĩ về Kafka như một file log khổng lồ chỉ được ghi thêm vào cuối, chia thành nhiều mảnh (partition) để ghi và đọc song song, mỗi
        mảnh được nhân bản sang nhiều máy. Mọi thứ còn lại suy ra từ đó: thứ tự chỉ đúng trong một partition, đọc không làm mất dữ liệu, mỗi
        consumer group chỉ cần nhớ một con số (offset) cho mỗi partition. Ghi tuần tự vào cuối file và để OS page cache phục vụ việc đọc (zero-copy{' '}
        <code>sendfile</code>) là lý do Kafka đạt hàng trăm MB/s mỗi broker (xem <a href="#/lesson/file-system">File system</a>,{' '}
        <a href="#/lesson/lsm-tree">LSM tree</a> cho ý tưởng log append-only).
      </p>

      <h2>Thuật ngữ</h2>
      <table>
        <thead>
          <tr>
            <th>Khái niệm</th>
            <th>Ý nghĩa</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Topic / partition</td>
            <td>Luồng sự kiện cùng loại / một log có thứ tự bên trong topic</td>
          </tr>
          <tr>
            <td>Offset</td>
            <td>Vị trí của message trong partition, tăng dần, không bao giờ dùng lại</td>
          </tr>
          <tr>
            <td>Leader / follower</td>
            <td>Bản sao nhận ghi/đọc / bản sao chép theo leader để dự phòng</td>
          </tr>
          <tr>
            <td>ISR</td>
            <td>Các replica đang theo kịp leader; chỉ chúng mới được bầu làm leader</td>
          </tr>
          <tr>
            <td>Consumer group</td>
            <td>Nhóm consumer chia nhau partition; mỗi nhóm có offset riêng</td>
          </tr>
          <tr>
            <td>Lag</td>
            <td>log-end-offset − committed offset: số message nhóm còn chưa xử lý</td>
          </tr>
        </tbody>
      </table>

      <h2>Consumer group và partition</h2>
      <ul>
        <li>Mỗi partition thuộc đúng một consumer trong nhóm; một consumer có thể giữ nhiều partition.</li>
        <li>
          Consumer nhiều hơn partition → consumer dư <b>idle</b>. Độ song song tối đa = số partition.
        </li>
        <li>
          Rebalance xảy ra khi member vào/ra, chết (hết <code>session.timeout.ms</code>) hoặc xử lý quá lâu giữa hai lần poll (
          <code>max.poll.interval.ms</code>). Xử lý một lô quá chậm → bị đá khỏi nhóm → rebalance → lô đó bị xử lý lại bởi người khác.
        </li>
        <li>
          Dùng <code>cooperative-sticky</code> assignor và <code>group.instance.id</code> (static membership) để giảm rebalance khi deploy.
        </li>
        <li>Hai nhóm khác nhau (email-svc, analytics) đọc cùng topic hoàn toàn độc lập: đây là pub/sub của Kafka.</li>
      </ul>

      <h2>Khi nào commit</h2>
      <table>
        <thead>
          <tr>
            <th>Chiến lược</th>
            <th>Crash giữa chừng</th>
            <th>Đảm bảo</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Commit trước khi xử lý</td>
            <td>Phần chưa xử lý bị bỏ qua</td>
            <td>At-most-once (mất)</td>
          </tr>
          <tr>
            <td>Commit sau khi xử lý</td>
            <td>Phần đã xử lý nhưng chưa commit bị làm lại</td>
            <td>At-least-once (trùng) → consumer idempotent</td>
          </tr>
          <tr>
            <td>Auto commit (5s một lần)</td>
            <td>Tuỳ thời điểm: có thể mất hoặc trùng</td>
            <td>Không rõ ràng; tránh cho dữ liệu quan trọng</td>
          </tr>
          <tr>
            <td>Offset + kết quả trong cùng transaction</td>
            <td>Cả hai cùng còn hoặc cùng mất</td>
            <td>Exactly-once về hiệu quả (hoặc Kafka transactions cho read-process-write giữa các topic)</td>
          </tr>
        </tbody>
      </table>

      <h2>acks và độ bền</h2>
      <ul>
        <li>
          <code>acks=0</code>: không chờ gì. <code>acks=1</code>: chờ leader ghi. <code>acks=all</code>: chờ mọi replica trong ISR.
        </li>
        <li>
          <code>min.insync.replicas=2</code> với RF=3: chịu được một broker chết mà vẫn ghi an toàn.
        </li>
        <li>
          <code>enable.idempotence=true</code> (mặc định từ Kafka 3.0): producer gắn sequence number, broker loại bản ghi trùng do retry.
        </li>
        <li>
          <code>unclean.leader.election.enable=false</code>: không bao giờ bầu replica ngoài ISR (sẽ mất dữ liệu) làm leader.
        </li>
      </ul>

      <h2>Kafka hay RabbitMQ?</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Kafka</th>
            <th>RabbitMQ</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Lưu trữ</td>
            <td>Log giữ theo thời gian, đọc lại được</td>
            <td>Queue, ack xong là xoá</td>
          </tr>
          <tr>
            <td>Phân phối</td>
            <td>Consumer pull, tự giữ offset</td>
            <td>Broker push, theo dõi ack từng message</td>
          </tr>
          <tr>
            <td>Thứ tự</td>
            <td>Chặt trong partition</td>
            <td>Theo queue, dễ đảo khi requeue</td>
          </tr>
          <tr>
            <td>Retry một message lỗi</td>
            <td>Khó: không "nack" được, phải tự đẩy sang topic retry/DLQ, nếu không sẽ chặn cả partition</td>
            <td>Có sẵn: nack, delivery-limit, DLX</td>
          </tr>
          <tr>
            <td>Mạnh nhất ở</td>
            <td>Event streaming, CDC, log tập trung, nhiều nhóm đọc, throughput rất cao</td>
            <td>Task queue, routing phức tạp, RPC, khối lượng vừa phải</td>
          </tr>
        </tbody>
      </table>
      <p>
        Xem thêm <a href="#/lesson/rabbitmq">RabbitMQ</a>, <a href="#/lesson/message-queue">Message queue</a>,{' '}
        <a href="#/lesson/transactional-outbox">Transactional outbox</a> (ghi DB và đẩy sự kiện lên Kafka không mất), <a href="#/lesson/cdc">CDC</a>,{' '}
        <a href="#/lesson/replication">Replication</a>.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Không đặt key</b> rồi ngạc nhiên vì sự kiện "updated" được xử lý trước "created".
        </li>
        <li>
          <b>Quá ít partition</b>: không scale consumer được nữa. Tăng partition sau này làm đổi ánh xạ key → partition (mất thứ tự tạm thời).
        </li>
        <li>
          <b>Một message lỗi chặn cả partition</b>: consumer retry mãi, lag tăng. Đẩy message lỗi sang topic <code>orders.retry</code> /{' '}
          <code>orders.dlq</code> rồi đi tiếp.
        </li>
        <li>
          <b>Xử lý quá lâu trong một poll</b>: vượt <code>max.poll.interval.ms</code>, bị rebalance liên tục.
        </li>
        <li>
          <b>Tin rằng Kafka "exactly-once" nên consumer không cần idempotent</b>: exactly-once của Kafka chỉ áp dụng cho đọc-ghi giữa các topic
          Kafka, không cho việc gửi email hay ghi DB của bạn.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'kafka',
  section: 'infra',
  level: 'Senior',
  order: 751,
  title: 'Kafka: topic, partition & consumer group',
  short: 'Kafka',
  summary: 'Log chỉ ghi nối thêm, chia partition, consumer group chia nhau partition, offset, rebalance và replication.',
  code: [
    { name: 'producer', lang: 'go', source: '', variants: PRODUCER, caption: 'Producer: key, acks=all, idempotent' },
    { name: 'consumer', lang: 'go', source: '', variants: CONSUMER, caption: 'Consumer group, commit offset' },
    { name: 'kafka.sh', lang: 'shell', source: KAFKA_SH, caption: 'Tạo topic, xem ISR, lag, reset offset' },
  ],
  inputs: [
    { key: 'consumers', label: 'Số consumer trong group (cuối cùng)', type: 'range', min: 2, max: 4, step: 1, hint: '4 > 3 partition → 1 consumer idle' },
    {
      key: 'commit',
      label: 'Commit offset',
      type: 'select',
      options: [
        { value: 'after', label: 'Sau khi xử lý (at-least-once)' },
        { value: 'before', label: 'Trước khi xử lý (at-most-once)' },
      ],
    },
  ],
  defaults: { consumers: 4, commit: 'after' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Message mới / producer' },
    { tone: 'kernel', label: 'Partition · committed offset' },
    { tone: 'dns', label: 'Consumer · đang xử lý' },
    { tone: 'ok', label: 'Đã xử lý' },
    { tone: 'hw', label: 'Broker · leader' },
    { tone: 'danger', label: 'Xử lý trùng · mất · sập' },
  ],
};

export default lesson;
