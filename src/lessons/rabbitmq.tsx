import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Mover, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type ExType = 'direct' | 'topic' | 'fanout';
type QId = 'email' | 'billing' | 'analytics';
const QS: QId[] = ['email', 'billing', 'analytics'];

interface Cons {
  status: string;
  tone: Tone;
}

interface S {
  /** Message đang ở producer / exchange. */
  prodMsg: number | null;
  ex: { id: number; match: QId[] } | null;
  /** Copy đang "đứng" ở exchange (chuẩn bị trượt sang queue). */
  atEx: { key: string; id: number }[];
  ready: Record<QId, number[]>;
  unacked: Record<QId, number[]>;
  dlq: number[];
  dropped: number[];
  tries: Record<number, number>;
  cons: Record<QId, Cons>;
  restarted: boolean;
  active: string[];
}

const MSGS: { id: number; rk: string }[] = [
  { id: 1, rk: 'order.created.vn' },
  { id: 2, rk: 'order.paid.vn' },
  { id: 3, rk: 'order.created.us' },
  { id: 4, rk: 'order.cancelled.vn' },
  { id: 5, rk: 'order.created.vn' },
];
const rkOf = (id: number) => MSGS.find((m) => m.id === id)!.rk;
const FAIL_ID = 3;
const LIMIT = 2; // x-delivery-limit
const QNAME: Record<QId, string> = { email: 'email.q', billing: 'billing.q', analytics: 'analytics.q' };
const CNAME: Record<QId, string> = { email: 'email-svc', billing: 'billing-svc', analytics: 'analytics' };

const BINDINGS: Record<ExType, { q: QId; key: string }[]> = {
  direct: [
    { q: 'email', key: 'order.created.vn' },
    { q: 'email', key: 'order.created.us' },
    { q: 'billing', key: 'order.paid.vn' },
    { q: 'analytics', key: 'order.paid.vn' },
  ],
  topic: [
    { q: 'email', key: 'order.created.*' },
    { q: 'billing', key: 'order.paid.*' },
    { q: 'analytics', key: 'order.#' },
  ],
  fanout: [
    { q: 'email', key: '(bỏ qua key)' },
    { q: 'billing', key: '(bỏ qua key)' },
    { q: 'analytics', key: '(bỏ qua key)' },
  ],
};

/** Khớp routing key với binding key của topic exchange: * = đúng 1 từ, # = 0 hoặc nhiều từ. */
function topicMatch(pattern: string, key: string): boolean {
  const p = pattern.split('.');
  const k = key.split('.');
  const go = (i: number, j: number): boolean => {
    if (i === p.length) return j === k.length;
    if (p[i] === '#') return go(i + 1, j) || (j < k.length && go(i, j + 1));
    if (j === k.length) return false;
    return (p[i] === '*' || p[i] === k[j]) && go(i + 1, j + 1);
  };
  return go(0, 0);
}

function bindMatch(type: ExType, bindKey: string, rk: string) {
  if (type === 'fanout') return true;
  if (type === 'direct') return bindKey === rk;
  return topicMatch(bindKey, rk);
}

function route(type: ExType, rk: string): QId[] {
  return QS.filter((q) => BINDINGS[type].some((b) => b.q === q && bindMatch(type, b.key, rk)));
}

/* ---------------- Code ---------------- */

const TOPOLOGY: CodeFile['variants'] = {
  go: {
    file: 'topology.go',
    source: `// topology.go: khai báo exchange, queue, binding và publish (amqp091-go)
conn, _ := amqp.Dial("amqp://app:secret@rabbitmq:5672") «conn»
ch, _ := conn.Channel() «conn»
ch.Confirm(false) // bật publisher confirms «conn»

ch.ExchangeDeclare("orders", "topic", true, false, false, false, nil) // durable; hoặc direct/fanout «exch»
ch.ExchangeDeclare("orders.dlx", "fanout", true, false, false, false, nil) «exch,dlx»
ch.QueueDeclare("email.dlq", true, false, false, false, nil) «exch,dlx»
ch.QueueBind("email.dlq", "", "orders.dlx", false, nil) «exch»

ch.QueueDeclare("email.q", true /* durable: sống qua restart */, false, false, false, amqp.Table{ «queue,durable»
	"x-queue-type":           "quorum", // nhân bản trên 3 node «queue»
	"x-delivery-limit":       2,        // giao lỗi quá 2 lần → DLX «queue,dlx»
	"x-dead-letter-exchange": "orders.dlx", «queue,dlx»
}) «queue»
ch.QueueDeclare("billing.q", true, false, false, false, nil) // analytics.q tương tự «queue»
ch.QueueBind("email.q", "order.created.*", "orders", false, nil) «bind»
ch.QueueBind("billing.q", "order.paid.*", "orders", false, nil) «bind»
ch.QueueBind("analytics.q", "order.#", "orders", false, nil) «bind»

// publish vào EXCHANGE kèm routing key, không bao giờ gửi thẳng vào queue «publish»
conf, _ := ch.PublishWithDeferredConfirmWithContext(ctx, "orders", "order.created.vn", false, false, amqp.Publishing{ «publish»
	DeliveryMode: amqp.Persistent, // 2: ghi đĩa «publish,persistent»
	ContentType:  "application/json", «publish»
	MessageId:    evt.EventID, «publish»
	Body:         body, «publish»
}) «publish»
conf.Wait() // broker đã nhận và lưu (basic.ack) «confirm»
`,
  },
  node: {
    file: 'topology.ts',
    source: `// topology.ts: khai báo exchange, queue, binding và publish (amqplib)
import amqp from "amqplib";
const conn = await amqp.connect("amqp://app:secret@rabbitmq:5672"); «conn»
const ch = await conn.createConfirmChannel();         // bật publisher confirms «conn»

await ch.assertExchange("orders", "topic", { durable: true }); // hoặc direct/fanout «exch»
await ch.assertExchange("orders.dlx", "fanout", { durable: true }); «exch,dlx»
await ch.assertQueue("email.dlq", { durable: true }); «exch,dlx»
await ch.bindQueue("email.dlq", "orders.dlx", ""); «exch»

await ch.assertQueue("email.q", { «queue»
  durable: true,                                     // queue sống qua restart «queue,durable»
  arguments: { «queue»
    "x-queue-type": "quorum",                        // nhân bản trên 3 node «queue»
    "x-delivery-limit": 2,                           // giao lỗi quá 2 lần → DLX «queue,dlx»
    "x-dead-letter-exchange": "orders.dlx", «queue,dlx»
  }, «queue»
}); «queue»
await ch.assertQueue("billing.q", { durable: true }); // analytics.q tương tự «queue»
await ch.bindQueue("email.q", "orders", "order.created.*"); «bind»
await ch.bindQueue("billing.q", "orders", "order.paid.*"); «bind»
await ch.bindQueue("analytics.q", "orders", "order.#"); «bind»

// publish vào EXCHANGE kèm routing key, không bao giờ gửi thẳng vào queue «publish»
ch.publish("orders", "order.created.vn", Buffer.from(JSON.stringify(evt)), { «publish»
  persistent: true,                                  // deliveryMode 2: ghi đĩa «publish,persistent»
  contentType: "application/json", «publish»
  messageId: evt.eventId, «publish»
}); «publish»
await ch.waitForConfirms();                          // broker đã nhận và lưu «confirm»
`,
  },
  java: {
    file: 'Topology.java',
    source: `// Topology.java: khai báo exchange, queue, binding và publish (spring-amqp)
// application.yml: spring.rabbitmq.addresses: amqp://app:secret@rabbitmq:5672 «conn»
//   spring.rabbitmq.publisher-confirm-type: correlated   # bật publisher confirms «conn»
@Configuration
class Topology {
  @Bean TopicExchange orders() { return new TopicExchange("orders", true, false); } // durable; hoặc Direct/Fanout «exch»
  @Bean FanoutExchange dlx() { return new FanoutExchange("orders.dlx"); } «exch,dlx»
  @Bean Queue emailDlq() { return QueueBuilder.durable("email.dlq").build(); } «exch,dlx»
  @Bean Binding dlqBinding() { return BindingBuilder.bind(emailDlq()).to(dlx()); } «exch»

  @Bean Queue emailQ() { «queue»
    return QueueBuilder.durable("email.q")   // queue sống qua restart «queue,durable»
        .quorum()                            // nhân bản trên 3 node «queue»
        .deliveryLimit(2)                    // giao lỗi quá 2 lần → DLX «queue,dlx»
        .deadLetterExchange("orders.dlx").build(); «queue,dlx»
  }
  @Bean Queue billingQ() { return QueueBuilder.durable("billing.q").build(); } // analytics.q tương tự «queue»
  @Bean Binding b1() { return BindingBuilder.bind(emailQ()).to(orders()).with("order.created.*"); } «bind»
  @Bean Binding b2() { return BindingBuilder.bind(billingQ()).to(orders()).with("order.paid.*"); } «bind»
  @Bean Binding b3() { return BindingBuilder.bind(analyticsQ()).to(orders()).with("order.#"); } «bind»
}

// publish vào EXCHANGE kèm routing key, không bao giờ gửi thẳng vào queue «publish»
var cd = new CorrelationData(evt.eventId()); «publish»
rabbit.convertAndSend("orders", "order.created.vn", evt, m -> { «publish»
  m.getMessageProperties().setDeliveryMode(MessageDeliveryMode.PERSISTENT); // ghi đĩa «publish,persistent»
  m.getMessageProperties().setMessageId(evt.eventId()); return m; «publish»
}, cd); «publish»
cd.getFuture().get(5, SECONDS); // broker đã nhận và lưu (ack) «confirm»
`,
  },
  csharp: {
    file: 'Topology.cs',
    source: `// Topology.cs: khai báo exchange, queue, binding và publish (RabbitMQ.Client 7)
var factory = new ConnectionFactory { Uri = new Uri("amqp://app:secret@rabbitmq:5672") }; «conn»
await using var conn = await factory.CreateConnectionAsync(); «conn»
await using var ch = await conn.CreateChannelAsync(new CreateChannelOptions( «conn»
    publisherConfirmationsEnabled: true, publisherConfirmationTrackingEnabled: true)); // bật publisher confirms «conn»

await ch.ExchangeDeclareAsync("orders", ExchangeType.Topic, durable: true); // hoặc Direct/Fanout «exch»
await ch.ExchangeDeclareAsync("orders.dlx", ExchangeType.Fanout, durable: true); «exch,dlx»
await ch.QueueDeclareAsync("email.dlq", durable: true, exclusive: false, autoDelete: false); «exch,dlx»
await ch.QueueBindAsync("email.dlq", "orders.dlx", ""); «exch»

await ch.QueueDeclareAsync("email.q", durable: true, exclusive: false, autoDelete: false, «queue,durable»
    arguments: new Dictionary<string, object?> { «queue»
        ["x-queue-type"] = "quorum",           // nhân bản trên 3 node «queue»
        ["x-delivery-limit"] = 2,              // giao lỗi quá 2 lần → DLX «queue,dlx»
        ["x-dead-letter-exchange"] = "orders.dlx", «queue,dlx»
    }); «queue»
await ch.QueueDeclareAsync("billing.q", durable: true, exclusive: false, autoDelete: false); // analytics.q tương tự «queue»
await ch.QueueBindAsync("email.q", "orders", "order.created.*"); «bind»
await ch.QueueBindAsync("billing.q", "orders", "order.paid.*"); «bind»
await ch.QueueBindAsync("analytics.q", "orders", "order.#"); «bind»

// publish vào EXCHANGE kèm routing key, không bao giờ gửi thẳng vào queue «publish»
var props = new BasicProperties { «publish»
    Persistent = true,                         // deliveryMode 2: ghi đĩa «publish,persistent»
    ContentType = "application/json", MessageId = evt.EventId }; «publish»
await ch.BasicPublishAsync("orders", "order.created.vn", false, props, JsonSerializer.SerializeToUtf8Bytes(evt)); «publish,confirm»
// có confirmation tracking: await trên chỉ xong khi broker đã nhận và lưu (basic.ack) «confirm»
`,
  },
  rust: {
    file: 'topology.rs',
    source: `// topology.rs: khai báo exchange, queue, binding và publish (lapin)
let conn = Connection::connect("amqp://app:secret@rabbitmq:5672", ConnectionProperties::default()).await?; «conn»
let ch = conn.create_channel().await?; «conn»
ch.confirm_select(ConfirmSelectOptions::default()).await?; // bật publisher confirms «conn»
let durable = ExchangeDeclareOptions { durable: true, ..Default::default() };
let dq = QueueDeclareOptions { durable: true, ..Default::default() }; // queue sống qua restart «durable»

ch.exchange_declare("orders", ExchangeKind::Topic, durable, FieldTable::default()).await?; // hoặc Direct/Fanout «exch»
ch.exchange_declare("orders.dlx", ExchangeKind::Fanout, durable, FieldTable::default()).await?; «exch,dlx»
ch.queue_declare("email.dlq", dq, FieldTable::default()).await?; «exch,dlx»
ch.queue_bind("email.dlq", "orders.dlx", "", QueueBindOptions::default(), FieldTable::default()).await?; «exch»

let mut args = FieldTable::default(); «queue»
args.insert("x-queue-type".into(), AMQPValue::LongString("quorum".into())); // nhân bản trên 3 node «queue»
args.insert("x-delivery-limit".into(), AMQPValue::LongInt(2));              // quá 2 lần → DLX «queue,dlx»
args.insert("x-dead-letter-exchange".into(), AMQPValue::LongString("orders.dlx".into())); «queue,dlx»
ch.queue_declare("email.q", dq, args).await?; // billing.q, analytics.q tương tự «queue»
for (q, key) in [("email.q", "order.created.*"), ("billing.q", "order.paid.*"), ("analytics.q", "order.#")] { «bind»
    ch.queue_bind(q, "orders", key, QueueBindOptions::default(), FieldTable::default()).await?; «bind»
} «bind»

// publish vào EXCHANGE kèm routing key, không bao giờ gửi thẳng vào queue «publish»
let confirm = ch.basic_publish("orders", "order.created.vn", BasicPublishOptions::default(), &body, «publish»
    BasicProperties::default().with_delivery_mode(2)   // ghi đĩa «publish,persistent»
        .with_content_type("application/json".into()).with_message_id(evt.event_id.clone().into())).await?; «publish»
confirm.await?; // broker đã nhận và lưu (basic.ack) «confirm»
`,
  },
};

const WORKER: CodeFile['variants'] = {
  go: {
    file: 'email_worker.go',
    source: `// email_worker.go: consumer của email.q (amqp091-go)
ch, _ := conn.Channel()
ch.Qos(prefetch, 0, false) // Inputs: tối đa N message chưa ack «prefetch»

msgs, _ := ch.Consume("email.q", "email-worker", «consume»
	false /* autoAck=false: manual ack */, false, false, false, nil) «consume,manual»
for msg := range msgs { «consume»
	var evt OrderEvent
	json.Unmarshal(msg.Body, &evt)
	if err := sendOrderEmail(evt); err == nil { // locale en-US thiếu template → lỗi «process»
		msg.Ack(false) // xong → broker xoá message «ack»
	} else { «nack»
		slog.Warn("email failed", "err", err, "redelivered", msg.Redelivered) «nack»
		msg.Nack(false, true) // requeue=true → giao lại «nack»
	} // quá x-delivery-limit → orders.dlx «nack»
}
`,
  },
  node: {
    file: 'email-worker.ts',
    source: `// email-worker.ts: consumer của email.q (amqplib)
const ch = await conn.createChannel();
await ch.prefetch(PREFETCH);           // Inputs: tối đa N message chưa ack «prefetch»

await ch.consume("email.q", async (msg) => { «consume»
  const evt = JSON.parse(msg!.content.toString());
  try {
    await sendOrderEmail(evt);         // locale en-US thiếu template → throw «process»
    ch.ack(msg!);                      // xong → broker xoá message «ack»
  } catch (err) { «nack»
    log.warn({ err, redelivered: msg!.fields.redelivered }, "email failed"); «nack»
    ch.nack(msg!, false, true);        // requeue=true → giao lại «nack»
  }                                    // quá x-delivery-limit → orders.dlx «nack»
}, { noAck: false });                 // manual ack «consume,manual»
`,
  },
  java: {
    file: 'EmailWorker.java',
    source: `// EmailWorker.java: consumer của email.q (spring-amqp)
// application.yml: spring.rabbitmq.listener.simple.prefetch: 10   # Inputs: tối đa N chưa ack «prefetch»
//                  spring.rabbitmq.listener.simple.acknowledge-mode: manual «manual»
@Component
class EmailWorker {
  @RabbitListener(queues = "email.q") «consume»
  void onMessage(OrderEvent evt, Channel ch, @Header(AmqpHeaders.DELIVERY_TAG) long tag, «consume»
                 @Header(AmqpHeaders.REDELIVERED) boolean redelivered) throws IOException { «consume»
    try {
      sendOrderEmail(evt);         // locale en-US thiếu template → throw «process»
      ch.basicAck(tag, false);     // xong → broker xoá message «ack»
    } catch (Exception e) { «nack»
      log.warn("email failed redelivered={}", redelivered, e); «nack»
      ch.basicNack(tag, false, true); // requeue=true → giao lại «nack»
    }                                 // quá x-delivery-limit → orders.dlx «nack»
  }
}
`,
  },
  csharp: {
    file: 'EmailWorker.cs',
    source: `// EmailWorker.cs: consumer của email.q (RabbitMQ.Client 7)
await using var ch = await conn.CreateChannelAsync();
await ch.BasicQosAsync(0, prefetchCount: Prefetch, global: false); // Inputs: tối đa N chưa ack «prefetch»

var consumer = new AsyncEventingBasicConsumer(ch); «consume»
consumer.ReceivedAsync += async (_, ea) => { «consume»
    var evt = JsonSerializer.Deserialize<OrderEvent>(ea.Body.Span)!;
    try {
        await SendOrderEmail(evt);                     // locale en-US thiếu template → throw «process»
        await ch.BasicAckAsync(ea.DeliveryTag, false); // xong → broker xoá message «ack»
    } catch (Exception err) { «nack»
        log.LogWarning(err, "email failed redelivered={R}", ea.Redelivered); «nack»
        await ch.BasicNackAsync(ea.DeliveryTag, false, requeue: true); // giao lại «nack»
    }                                                  // quá x-delivery-limit → orders.dlx «nack»
};
await ch.BasicConsumeAsync("email.q", autoAck: false, consumer); // manual ack «consume,manual»
`,
  },
  rust: {
    file: 'email_worker.rs',
    source: `// email_worker.rs: consumer của email.q (lapin)
let ch = conn.create_channel().await?;
ch.basic_qos(PREFETCH, BasicQosOptions::default()).await?; // Inputs: tối đa N chưa ack «prefetch»

let mut consumer = ch.basic_consume("email.q", "email-worker", «consume»
    BasicConsumeOptions { no_ack: false, ..Default::default() }, FieldTable::default()).await?; // manual ack «consume,manual»
while let Some(delivery) = consumer.next().await { «consume»
    let msg = delivery?;
    let evt: OrderEvent = serde_json::from_slice(&msg.data)?;
    match send_order_email(&evt).await {      // locale en-US thiếu template → Err «process»
        Ok(()) => msg.ack(BasicAckOptions::default()).await?, // xong → broker xoá message «ack»
        Err(err) => { «nack»
            tracing::warn!(%err, redelivered = msg.redelivered, "email failed"); «nack»
            msg.nack(BasicNackOptions { requeue: true, ..Default::default() }).await?; // giao lại «nack»
        } // quá x-delivery-limit → orders.dlx «nack»
    }
}
`,
  },
};

const CTL_SH = `# ready = chờ giao, unacked = đã giao nhưng chưa ack
rabbitmqctl list_queues name type messages_ready messages_unacknowledged consumers

# binding của exchange "orders"
rabbitmqctl list_bindings source_name destination_name routing_key

# prefetch và số unacked của từng channel
rabbitmqctl list_channels name prefetch_count messages_unacknowledged

# sửa bug xong: đẩy message từ DLQ về lại queue chính (shovel)
rabbitmqctl set_parameter shovel redrive-email \\
  '{"src-queue":"email.dlq","dest-queue":"email.q","src-delete-after":"queue-length"}'
`;

/* ---------------- Build ---------------- */

function build(inputs: Record<string, unknown>) {
  const type = (['direct', 'topic', 'fanout'].includes(String(inputs.exchange)) ? inputs.exchange : 'topic') as ExType;
  const fail = inputs.fail !== false;
  const prefetch = Math.max(1, Math.min(4, Number(inputs.prefetch) || 2));

  const empty = () => ({ email: [] as number[], billing: [] as number[], analytics: [] as number[] });
  const idle: Cons = { status: 'chưa consume', tone: 'muted' };
  const r = recorder<S>({
    prodMsg: null,
    ex: null,
    atEx: [],
    ready: empty(),
    unacked: empty(),
    dlq: [],
    dropped: [],
    tries: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
    cons: { email: { ...idle }, billing: { ...idle }, analytics: { ...idle } },
    restarted: false,
    active: [],
  });
  const s = r.state;
  const routes = Object.fromEntries(MSGS.map((m) => [m.id, route(type, m.rk)])) as Record<number, QId[]>;
  const list = (qs: QId[]) => (qs.length ? qs.map((q) => QNAME[q]).join(', ') : 'không queue nào');

  /* ---------- 1. Mô hình ---------- */
  r.step(
    {
      title: 'Producer → exchange → binding → queue → consumer',
      note: (
        <>
          <p>
            Trong RabbitMQ (giao thức AMQP 0-9-1), producer <b>không gửi thẳng vào queue</b>. Nó gửi message vào một <b>exchange</b>, kèm một{' '}
            <b>routing key</b> (ví dụ <code>order.created.vn</code>). Exchange tra các <b>binding</b> (quy tắc "queue X muốn nhận message có
            key khớp Y") rồi chép message vào mọi queue khớp. Consumer đọc từ queue.
          </p>
          <p>
            Nhờ vậy order-service không cần biết ai đang nghe: thêm một service mới chỉ là tạo queue mới và bind vào exchange, không sửa
            producer. Exchange đang chọn: <b>{type}</b>.
          </p>
        </>
      ),
      code: 'topology:@conn',
      log: log.os('rabbitmq: node rabbit@mq-0 up · AMQP 5672'),
    },
    () => {
      s.active = ['prod', 'ex', 'email', 'billing', 'analytics'];
    },
  );

  r.step(
    {
      title: `Khai báo topology: exchange ${type}, 3 queue, binding`,
      note: (
        <>
          {type === 'topic' && (
            <p>
              <b>Topic exchange</b> so khớp routing key theo từng từ (ngăn bởi dấu chấm): <code>*</code> thay đúng <b>một</b> từ,{' '}
              <code>#</code> thay <b>không hoặc nhiều</b> từ. <code>order.created.*</code> khớp <code>order.created.vn</code> nhưng không khớp{' '}
              <code>order.created</code>; <code>order.#</code> khớp mọi thứ bắt đầu bằng <code>order</code>.
            </p>
          )}
          {type === 'direct' && (
            <p>
              <b>Direct exchange</b> chỉ khớp <b>chính xác</b> từng ký tự. Muốn email.q nhận đơn tạo ở cả VN và US thì phải bind hai lần với hai
              key. Hai queue bind cùng một key (billing.q, analytics.q với <code>order.paid.vn</code>) thì cả hai đều nhận một bản copy.
            </p>
          )}
          {type === 'fanout' && (
            <p>
              <b>Fanout exchange</b> bỏ qua routing key: mọi queue bind vào nó đều nhận <b>mọi</b> message. Đây là kiểu pub/sub "phát loa": hợp
              cho sự kiện mà ai cũng cần (cache invalidation, thông báo cấu hình mới).
            </p>
          )}
          <p>
            Queue <code>email.q</code> là <b>quorum queue</b> (nhân bản Raft trên 3 node), <b>durable</b>, có <code>x-delivery-limit</code> và{' '}
            <code>x-dead-letter-exchange</code>. Bảng phía dưới là các binding hiện có.
          </p>
        </>
      ),
      code: 'topology:@exch,@queue,@bind',
      log: log.os(`declare exchange orders (${type}), orders.dlx, 4 queues, ${BINDINGS[type].length} bindings`),
    },
    () => {
      s.active = ['ex', 'bind'];
    },
  );

  /* ---------- 2. Publish ---------- */
  r.step(
    {
      title: `Publish #1 với routing key "${rkOf(1)}"`,
      note: (
        <>
          <p>
            order-service publish vào exchange <code>orders</code> với routing key <code>{rkOf(1)}</code>, đánh dấu <b>persistent</b>. Exchange không lưu message;
            nó chỉ là <b>bộ định tuyến</b>: so routing key với từng binding (cột cuối của bảng).
          </p>
          <p>
            Kết quả: <b>{list(routes[1])}</b>.
          </p>
        </>
      ),
      code: 'topology:@publish',
      log: log.net(`publish #1 rk=${rkOf(1)} → exchange orders`),
    },
    () => {
      s.prodMsg = 1;
      s.ex = { id: 1, match: routes[1] };
      s.atEx = routes[1].map((q) => ({ key: `${q}-1`, id: 1 }));
      s.active = ['prod', 'ex', 'bind'];
    },
  );

  r.step(
    {
      title: `Exchange chép #1 vào ${routes[1].length} queue`,
      note: (
        <>
          <p>
            Mỗi queue khớp nhận <b>một bản copy riêng</b>. Từ giờ các bản copy sống độc lập: email.q xử lý chậm hay lỗi cũng không ảnh hưởng
            tới bản ở queue khác.
          </p>
          <p>
            Vì đã bật <b>publisher confirms</b>, broker chỉ gửi <code>basic.ack</code> về producer sau khi mọi queue đích đã lưu message (với
            quorum queue: đa số node đã ghi). lời chờ confirm của producer (<code>waitForConfirms</code>, <code>conf.Wait()</code>…) trả về lúc đó.
          </p>
        </>
      ),
      code: 'topology:@confirm',
      log: log.ok(`#1 → ${list(routes[1])} · confirm`),
    },
    () => {
      s.atEx = [];
      routes[1].forEach((q) => s.ready[q].push(1));
      s.prodMsg = null;
      s.active = ['ex', ...routes[1]];
    },
  );

  r.step(
    {
      title: `Publish #2 "${rkOf(2)}"`,
      note: (
        <p>
          {type === 'fanout'
            ? 'Fanout không nhìn routing key: cả ba queue lại nhận một bản.'
            : type === 'topic'
              ? <>Key <code>order.paid.vn</code> khớp <code>order.paid.*</code> (billing) và <code>order.#</code> (analytics), không khớp{' '}
                  <code>order.created.*</code>.</>
              : <>Key <code>order.paid.vn</code> trùng khớp binding của billing.q và analytics.q: cả hai nhận một bản.</>}{' '}
          Kết quả: <b>{list(routes[2])}</b>.
        </p>
      ),
      code: 'topology:@publish,@confirm',
      log: log.net(`publish #2 rk=${rkOf(2)} → ${list(routes[2])}`),
    },
    () => {
      s.prodMsg = 2;
      s.ex = { id: 2, match: routes[2] };
      routes[2].forEach((q) => s.ready[q].push(2));
      s.active = ['prod', 'ex', 'bind', ...routes[2]];
    },
  );

  const dropped = MSGS.filter((m) => m.id >= 3 && routes[m.id].length === 0).map((m) => m.id);
  r.step(
    {
      title: dropped.length ? 'Publish #3, #4, #5: #4 không khớp binding nào' : 'Publish #3, #4, #5',
      note: (
        <>
          <p>
            #3 <code>{rkOf(3)}</code> → {list(routes[3])}. #4 <code>{rkOf(4)}</code> → {list(routes[4])}. #5 <code>{rkOf(5)}</code> →{' '}
            {list(routes[5])}.
          </p>
          {dropped.length ? (
            <p>
              Message #4 <b>không khớp</b> binding nào nên bị <b>bỏ âm thầm</b>: producer vẫn nhận confirm! Muốn biết thì publish với cờ{' '}
              <code>mandatory: true</code> (broker trả message về qua <code>basic.return</code>) hoặc cấu hình <b>alternate exchange</b> để
              hứng message không định tuyến được. Đây là cái bẫy kinh điển của direct exchange khi thêm loại sự kiện mới.
            </p>
          ) : (
            <p>
              {type === 'topic'
                ? <>Nhờ <code>order.#</code>, analytics nhận cả loại sự kiện mới <code>order.cancelled</code> mà không cần sửa binding.</>
                : 'Mọi queue đều nhận đủ 5 message: queue nào không cần thì consumer phải tự bỏ qua, tốn băng thông.'}
            </p>
          )}
        </>
      ),
      code: 'topology:@publish,@confirm',
      log: [
        log.net(`publish #3, #4, #5`),
        ...(dropped.length ? [log.warn(`#4 rk=${rkOf(4)}: unroutable → dropped`)] : []),
      ],
    },
    () => {
      s.prodMsg = 5;
      s.ex = { id: 4, match: routes[4] };
      for (const id of [3, 4, 5]) routes[id].forEach((q) => s.ready[q].push(id));
      s.dropped = dropped;
      s.active = ['prod', 'ex', 'bind', ...QS];
    },
  );

  r.step(
    {
      title: 'Nếu broker restart lúc này?',
      note: (
        <>
          <p>
            Message chỉ sống sót qua restart khi <b>cả hai</b> điều kiện đúng: queue <b>durable</b> (định nghĩa queue được lưu) và message{' '}
            <b>persistent</b> (nội dung được ghi đĩa). Queue durable mà message transient → queue còn, message mất. Quorum queue thì luôn lưu
            đĩa và nhân bản, nên còn chịu được mất hẳn một node.
          </p>
          <p>
            Ba lớp bảo vệ hay đi cùng nhau: <b>publisher confirms</b> (producer biết broker đã lưu) + <b>durable/persistent</b> (broker không
            làm mất) + <b>manual ack</b> (consumer không làm mất).
          </p>
        </>
      ),
      code: 'topology:@durable,@persistent',
      log: [log.warn('rabbitmq: node restart'), log.ok('recovered: email.q, billing.q, analytics.q (messages intact)')],
    },
    () => {
      s.prodMsg = null;
      s.ex = null;
      s.restarted = true;
      s.active = QS;
    },
  );

  /* ---------- 3. Consume ---------- */
  const deliver = (q: QId) => {
    const out: number[] = [];
    while (s.unacked[q].length < prefetch && s.ready[q].length) {
      const id = s.ready[q].shift()!;
      s.unacked[q].push(id);
      if (q === 'email') s.tries[id] += 1;
      out.push(id);
    }
    return out;
  };

  const first = s.ready.email.slice(0, prefetch);
  const firstFrames = Math.max(0, s.ready.email.length - prefetch);

  r.step(
    {
      title: `Consumer bắt đầu: prefetch = ${prefetch}`,
      note: (
        <>
          <p>
            RabbitMQ <b>đẩy</b> (push) message tới consumer, không đợi consumer hỏi. <code>basic.qos(prefetch = {prefetch})</code> giới hạn: mỗi consumer
            chỉ được giữ tối đa <b>{prefetch}</b> message <b>chưa ack</b>. email-svc nhận {first.map((i) => `#${i}`).join(', ') || 'không gì'}
            {firstFrames > 0 && (
              <>
                ; {firstFrames} message còn lại vẫn nằm ở trạng thái <b>ready</b> trong queue, chờ có chỗ trống
              </>
            )}
            .
          </p>
          <p>
            Message đã giao nhưng chưa ack ở trạng thái <b>unacked</b>: broker vẫn giữ nó. Nếu kết nối của consumer đứt, mọi message unacked
            tự quay về queue để giao cho consumer khác.
          </p>
        </>
      ),
      code: 'worker:@prefetch,@consume,@manual',
      log: log.net(`email.q → email-svc: ${first.map((i) => `#${i}`).join(', ')} (prefetch ${prefetch})`),
    },
    () => {
      deliver('email');
      deliver('billing');
      deliver('analytics');
      s.restarted = false;
      QS.forEach((q) => {
        s.cons[q] = s.unacked[q].length ? { status: `nhận ${s.unacked[q].map((i) => `#${i}`).join(' ')}`, tone: 'dns' } : { status: 'rảnh', tone: 'muted' };
      });
      s.active = ['email', 'billing', 'analytics', 'c-email', 'c-billing', 'c-analytics'];
    },
  );

  r.step(
    {
      title: 'billing-svc và analytics xử lý, ack',
      note: (
        <p>
          Hai consumer kia xử lý nhanh: mỗi message xong là <code>ack</code>, broker xoá nó và đẩy message kế tiếp vào chỗ trống, cho tới khi
          queue trống. Ack là <b>theo từng queue</b>: billing ack #2 không ảnh hưởng gì tới bản copy #2 trong analytics.q.
        </p>
      ),
      code: 'worker:@ack',
      log: log.ok(`billing ack ${routes[2].includes('billing') ? 'ok' : '—'} · analytics ack all`),
    },
    () => {
      (['billing', 'analytics'] as QId[]).forEach((q) => {
        const n = s.unacked[q].length + s.ready[q].length;
        s.unacked[q] = [];
        s.ready[q] = [];
        s.cons[q] = { status: n ? `đã ack ${n} message` : 'không có message', tone: n ? 'ok' : 'muted' };
      });
      s.active = ['billing', 'analytics', 'c-billing', 'c-analytics'];
    },
  );

  // email-svc: xử lý lần lượt message đầu tiên trong danh sách unacked
  let guard = 0;
  while ((s.unacked.email.length || s.ready.email.length) && guard++ < 20) {
    if (!s.unacked.email.length) deliver('email');
    const id = s.unacked.email[0];
    const bad = fail && id === FAIL_ID;
    const n = s.tries[id];
    if (!bad) {
      const before = s.ready.email.length;
      r.step(
        {
          title: `email-svc gửi mail cho #${id}, ack`,
          note: (
            <p>
              <code>sendOrderEmail()</code> thành công, consumer gọi <code>ch.ack(msg)</code>. Broker xoá #{id} khỏi email.q
              {before > 0 ? (
                <>
                  , và vì giờ đã có chỗ trống dưới mức prefetch, nó <b>đẩy ngay</b> message ready kế tiếp (#{s.ready.email[0]}) tới consumer
                </>
              ) : (
                ''
              )}
              .{n > 1 && ' Lưu ý message này từng bị giao lại: consumer phải idempotent (xem bài Idempotency key).'}
            </p>
          ),
          code: 'worker:@process,@ack',
          log: log.ok(`email-svc: ACK #${id}${before ? ` → deliver #${s.ready.email[0]}` : ''}`),
        },
        () => {
          s.unacked.email.shift();
          const got = deliver('email');
          s.cons.email = { status: `ack #${id}${got.length ? ` · nhận #${got[0]}` : ''}`, tone: 'ok' };
          s.active = ['email', 'c-email'];
        },
      );
    } else if (n <= LIMIT) {
      r.step(
        {
          title: `#${id} lỗi lần ${n}: nack, requeue`,
          note:
            n === 1 ? (
              <>
                <p>
                  Đơn #3 của khách ở Mỹ: template email <code>en-US</code> chưa có, <code>sendOrderEmail</code> ném lỗi. Consumer gọi{' '}
                  <code>basic.nack</code> với <b>requeue = true</b>, trả message về queue để thử lại. Lần giao sau, cờ{' '}
                  <code>redelivered</code> sẽ là <code>true</code>.
                </p>
                <p>
                  Requeue đặt message lại gần <b>đầu</b> queue và có chỗ trống ngay, nên nó được giao lại gần như tức thì. Lỗi vĩnh viễn sẽ
                  thành vòng lặp nóng: nack, giao lại, nack… ăn CPU và làm ngập log.
                </p>
              </>
            ) : (
              <p>
                Giao lại lần {n}, vẫn lỗi (lỗi này không tự hết). Quorum queue đếm <code>delivery-count = {n}</code>. Giới hạn là{' '}
                <code>x-delivery-limit: {LIMIT}</code>.
              </p>
            ),
          code: 'worker:@nack',
          log: log.warn(`email-svc: NACK #${id} requeue=true (delivery ${n})`),
        },
        () => {
          s.unacked.email.shift();
          s.ready.email.unshift(id);
          deliver('email');
          s.cons.email = { status: `lỗi #${id} → nack`, tone: 'danger' };
          s.active = ['email', 'c-email'];
        },
      );
    } else {
      r.step(
        {
          title: `#${id} lỗi lần ${n}: vượt delivery-limit → dead-letter`,
          note: (
            <>
              <p>
                Lần nack thứ {n} vượt <code>x-delivery-limit: {LIMIT}</code>. Thay vì requeue, broker chuyển message sang{' '}
                <b>dead-letter exchange</b> <code>orders.dlx</code> (fanout) → queue <code>email.dlq</code>, kèm header <code>x-death</code> ghi
                lý do, queue gốc, số lần. Queue chính thông thoáng trở lại.
              </p>
              <p>
                Với classic queue không có delivery-limit, bạn tự đếm (header retry) rồi <code>basic.nack</code> với requeue=false: khi đó
                message đi thẳng vào DLX. Một DLQ phải có alert và có người xem; sửa bug xong thì shovel message về lại queue chính.
              </p>
            </>
          ),
          code: 'topology:@dlx',
          log: log.warn(`#${id} delivery-count ${n} > ${LIMIT} → orders.dlx → email.dlq`),
        },
        () => {
          s.unacked.email.shift();
          s.dlq.push(id);
          deliver('email');
          s.cons.email = { status: `#${id} → DLQ`, tone: 'danger' };
          s.active = ['email', 'dlq', 'c-email'];
        },
      );
    }
  }

  r.step(
    {
      title: `Prefetch = ${prefetch}: đánh đổi thế nào?`,
      note: (
        <>
          <p>
            <b>Prefetch nhỏ (1)</b>: chia việc công bằng nhất giữa nhiều consumer (consumer chậm không ôm hàng), nhưng mỗi message tốn một vòng
            đi–về mạng giữa ack và lần giao tiếp, nên thông lượng thấp. <b>Prefetch lớn</b>: consumer luôn có sẵn việc trong bộ đệm, thông
            lượng cao, nhưng một consumer chậm có thể giữ hàng trăm message trong khi consumer khác rảnh, và tốn RAM ở cả hai phía.
          </p>
          <p>
            <b>Không đặt prefetch</b> (mặc định là không giới hạn) là lỗi phổ biến: broker dội cả triệu message vào một consumer, nó hết RAM và
            chết, mọi message unacked quay về queue và lại dội vào consumer tiếp theo. Giá trị thường gặp: 10–300 tuỳ thời gian xử lý.
          </p>
        </>
      ),
      code: 'worker:@prefetch',
      log: log.app(`email-svc prefetch=${prefetch}`),
    },
    () => {
      s.cons.email = { status: 'rảnh · queue trống', tone: 'muted' };
      s.active = ['c-email'];
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Producer publish vào <b>exchange</b> với routing key; <b>binding</b> quyết định queue nào nhận ({type}: {type === 'topic' ? 'khớp theo từ với * và #' : type === 'direct' ? 'khớp chính xác' : 'mọi queue'});
            broker <b>đẩy</b> message tới consumer trong giới hạn <b>prefetch</b>; consumer <b>ack</b> khi xong, <b>nack</b> khi lỗi; lỗi quá
            giới hạn thì vào <b>DLX/DLQ</b>. Durable + persistent + confirms + manual ack để không mất message.
          </p>
          <p>
            Thử đổi <b>Exchange</b> sang direct để thấy message #4 bị bỏ; đổi <b>prefetch</b> 1 ↔ 4; tắt <b>Consumer lỗi</b>. So sánh mô hình
            này với log của <a href="#/lesson/kafka">Kafka</a>.
          </p>
        </>
      ),
      log: log.ok(`done · dlq=${s.dlq.length} · dropped=${dropped.length}`),
    },
    () => {
      s.active = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const TW = 34;
const TH = 30;
const STEP = 38;
const QX = 505;
const CX = 770;
const QY: Record<QId, number> = { email: 66, billing: 236, analytics: 346 };
const QH: Record<QId, number> = { email: 150, billing: 90, analytics: 90 };
const TOK_Y: Record<QId, number> = { email: 66 + 88, billing: 236 + 64, analytics: 346 + 64 };
const EX_POS: [number, number] = [265, 322];

function Token({ id, tone, tries, dashed }: { id: number; tone: Tone; tries?: number; dashed?: boolean }) {
  return (
    <g className={`tone-${tone}`}>
      <rect
        x={-TW / 2}
        y={-TH / 2}
        width={TW}
        height={TH}
        rx={6}
        style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.7, strokeDasharray: dashed ? '4 3' : undefined }}
      />
      <text x={0} y={tries ? 0 : 5} textAnchor="middle" fontSize={13} fontWeight={700} className="mono">
        #{id}
      </text>
      {tries ? (
        <text x={0} y={11} textAnchor="middle" fontSize={9} className="mono" style={{ fill: 'var(--muted)' }}>
          lần {tries}
        </text>
      ) : null}
    </g>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const a = s.active;
  const type = (['direct', 'topic', 'fanout'].includes(String(inputs.exchange)) ? inputs.exchange : 'topic') as ExType;
  const prefetch = Math.max(1, Math.min(4, Number(inputs.prefetch) || 2));

  const tokens: { key: string; id: number; x: number; y: number; tone: Tone; tries?: number; dashed?: boolean; vis: boolean }[] = [];
  for (const q of QS) {
    s.ready[q].forEach((id, i) => tokens.push({ key: `${q}-${id}`, id, x: QX + 30 + i * STEP, y: TOK_Y[q], tone: 'kernel', tries: q === 'email' ? s.tries[id] : 0, vis: true }));
    s.unacked[q].forEach((id, i) =>
      tokens.push({ key: `${q}-${id}`, id, x: CX + 30 + i * STEP, y: TOK_Y[q], tone: 'dns', tries: q === 'email' ? s.tries[id] : 0, dashed: true, vis: true }),
    );
  }
  s.atEx.forEach((t, i) => tokens.push({ key: t.key, id: t.id, x: EX_POS[0] - (s.atEx.length - 1) * 19 + i * 38, y: EX_POS[1], tone: 'app', vis: true }));
  s.dlq.forEach((id, i) => tokens.push({ key: `email-${id}`, id, x: QX + 200 - i * STEP, y: 494, tone: 'danger', tries: s.tries[id], vis: true }));
  s.dropped.forEach((id) => tokens.push({ key: `drop-${id}`, id, x: EX_POS[0], y: EX_POS[1], tone: 'danger', vis: s.ex?.id === id }));

  const cur = s.ex ? MSGS.find((m) => m.id === s.ex!.id)! : null;
  const binds = BINDINGS[type];

  return (
    <Stage label="RabbitMQ: exchange, binding, queue, consumer">
      <Label x={20} y={30} size={16} weight={700}>
        RabbitMQ · exchange "orders" ({type})
      </Label>
      <Label x={20} y={52} size={13} tone="muted">
        message → exchange (định tuyến) → queue (lưu) → consumer (xử lý, ack)
      </Label>

      {/* Producer */}
      <Box x={20} y={200} w={140} h={130} title="order-service" sub="producer · confirms" tone="app" active={a.includes('prod')}>
        <text x={12} y={66} className="label" fontSize={13}>
          {s.prodMsg ? `publish #${s.prodMsg}` : 'chờ sự kiện'}
        </text>
        <text x={12} y={86} className="label mono" fontSize={10} style={{ fill: 'var(--muted)' }}>
          persistent: true
        </text>
      </Box>
      <Wire from={[160, 265]} to={[185, 265]} tone="app" arrow="end" active={a.includes('prod')} />

      {/* Exchange */}
      <Box x={185} y={170} w={160} h={190} title='exchange "orders"' sub="định tuyến, không lưu" tone="net" active={a.includes('ex')}>
        <Pill x={12} y={50} text={`type: ${type}`} tone="net" solid />
        {cur && (
          <>
            <text x={12} y={100} className="label mono" fontSize={10}>
              rk: {cur.rk}
            </text>
            <text
              x={12}
              y={120}
              className={`label ${s.ex!.match.length ? '' : 'tone-danger tone-text'}`}
              fontSize={13}
              fontWeight={s.ex!.match.length ? 400 : 700}
            >
              {s.ex!.match.length ? `→ ${s.ex!.match.length} queue khớp` : '→ không khớp: bỏ!'}
            </text>
          </>
        )}
      </Box>
      {QS.map((q) => {
        const on = !!cur && s.ex!.match.includes(q) && a.includes('ex');
        return <Wire key={q} from={[345, 265]} to={[QX, QY[q] + 40]} tone="net" arrow="end" active={on} dashed={!on} />;
      })}

      {/* Queues */}
      {QS.map((q) => (
        <Box
          key={q}
          x={QX}
          y={QY[q]}
          w={230}
          h={QH[q]}
          title={QNAME[q]}
          sub={q === 'email' ? `quorum · DLX · ready ${s.ready[q].length}` : `durable · ready ${s.ready[q].length}`}
          tone="kernel"
          active={a.includes(q)}
        >
          {q === 'email' && (
            <text x={12} y={130} className="label" fontSize={12} style={{ fill: 'var(--muted)' }}>
              unacked (đang ở consumer): {s.unacked.email.length}
            </text>
          )}
        </Box>
      ))}
      {s.restarted && (
        <Pill x={QX + 115} y={36} text="restart xong: message còn nguyên" tone="ok" anchor="middle" solid />
      )}

      {/* DLQ */}
      <Wire from={[QX, 200]} to={[QX, 492]} tone="danger" dashed bend={46} arrow="end" active={a.includes('dlq')} />
      <Box x={QX} y={456} w={230} h={72} title="email.dlq" sub="qua orders.dlx" tone="danger" dashed active={a.includes('dlq')} />

      {/* Consumers */}
      {QS.map((q) => {
        const c = s.cons[q];
        return (
          <g key={q}>
            <Wire from={[QX + 230, TOK_Y[q]]} to={[CX, TOK_Y[q]]} tone="dns" arrow="end" active={a.includes(`c-${q}`)} />
            <Box
              x={CX}
              y={QY[q]}
              w={170}
              h={QH[q]}
              title={CNAME[q]}
              sub={q === 'email' ? `prefetch ${prefetch} · unacked ${s.unacked[q].length}/${prefetch}` : c.status}
              tone={c.tone === 'danger' ? 'danger' : 'dns'}
              active={a.includes(`c-${q}`)}
            >
              {q === 'email' && (
                <>
                  {Array.from({ length: prefetch }).map((_, i) => (
                    <rect
                      key={i}
                      x={30 + i * STEP - TW / 2}
                      y={88 - TH / 2}
                      width={TW}
                      height={TH}
                      rx={6}
                      style={{ fill: 'none', stroke: 'var(--line-2)', strokeDasharray: '3 3' }}
                    />
                  ))}
                  <text x={12} y={132} className={`label tone-${c.tone} tone-text`} fontSize={13}>
                    {c.status}
                  </text>
                </>
              )}
            </Box>
          </g>
        );
      })}

      {/* Binding table */}
      <Label x={20} y={380} size={13} tone="muted">
        Bindings của exchange "orders"{cur ? ` · đang xét #${cur.id}` : ''}
      </Label>
      <Html x={20} y={388} w={460} h={142}>
        <MiniTable
          tone="net"
          head={['queue', 'binding key', cur ? `khớp "${cur.rk}"?` : 'khớp?']}
          rows={binds.map((b) => [
            QNAME[b.q],
            b.key,
            cur ? (bindMatch(type, b.key, cur.rk) ? <b style={{ color: 'var(--c-ok)' }}>✓ copy vào {QNAME[b.q]}</b> : <span style={{ color: 'var(--muted)' }}>✗</span>) : '—',
          ])}
          highlight={cur ? binds.map((b, i) => (bindMatch(type, b.key, cur.rk) ? i : -1)).filter((i) => i >= 0) : []}
        />
      </Html>

      {/* Message tokens */}
      {tokens.map((t) => (
        <Mover key={t.key} x={t.x} y={t.y} visible={t.vis}>
          <Token id={t.id} tone={t.tone} tries={t.tries} dashed={t.dashed} />
        </Mover>
      ))}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao có exchange?</h2>
      <p>
        Bài <a href="#/lesson/message-queue">Message queue</a> có một queue, một nhóm consumer. Thực tế một sự kiện "đơn hàng đã tạo" có nhiều
        bên quan tâm: gửi email, cộng điểm, cập nhật analytics, xoá cache. Nếu producer tự gửi vào từng queue, mỗi lần thêm bên nghe là phải sửa
        producer. RabbitMQ thêm một lớp <b>exchange</b>: producer chỉ nói "đây là sự kiện <code>order.created.vn</code>", còn ai nhận do{' '}
        <b>binding</b> quyết định, và binding có thể thêm/xoá lúc chạy.
      </p>

      <h2>Các loại exchange</h2>
      <table>
        <thead>
          <tr>
            <th>Loại</th>
            <th>Cách khớp</th>
            <th>Dùng khi</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>direct</td>
            <td>routing key == binding key</td>
            <td>Gửi việc theo loại cụ thể (resize-image, send-sms). Default exchange "" là direct với key = tên queue.</td>
          </tr>
          <tr>
            <td>topic</td>
            <td>
              Khớp theo từ: <code>*</code> = 1 từ, <code>#</code> = 0+ từ
            </td>
            <td>Sự kiện có cấu trúc phân cấp: <code>order.created.vn</code>, <code>log.error.payment</code></td>
          </tr>
          <tr>
            <td>fanout</td>
            <td>Bỏ qua key, mọi queue bind đều nhận</td>
            <td>Phát cho tất cả: cache invalidation, cấu hình mới</td>
          </tr>
          <tr>
            <td>headers</td>
            <td>Khớp theo header của message (x-match all/any)</td>
            <td>Hiếm dùng; khi điều kiện không gói gọn trong một chuỗi key</td>
          </tr>
        </tbody>
      </table>

      <h2>Ack, nack, prefetch</h2>
      <ul>
        <li>
          <b>Manual ack</b> (<code>noAck: false</code>): broker chỉ xoá message khi consumer ack. Consumer chết/đứt kết nối → mọi message unacked
          quay về queue. Đây là at-least-once, nên consumer phải idempotent (bài <a href="#/lesson/idempotency-key">Idempotency key</a>).
        </li>
        <li>
          <b>Auto ack</b> (<code>noAck: true</code>): broker coi như xong ngay khi gửi đi. Nhanh, nhưng consumer chết giữa chừng là mất: at-most-once.
        </li>
        <li>
          <b>nack/reject</b>: <code>requeue=true</code> trả về queue (cho lỗi tạm thời), <code>requeue=false</code> → dead-letter (nếu queue có
          DLX) hoặc bỏ.
        </li>
        <li>
          <b>prefetch</b> (<code>basic.qos</code>): số message unacked tối đa trên một consumer (hoặc channel). Là công cụ{' '}
          <a href="#/lesson/backpressure">backpressure</a> chính của RabbitMQ.
        </li>
      </ul>

      <h2>Retry có độ trễ</h2>
      <p>
        Requeue ngay lập tức không cho hệ thống phía sau thời gian hồi phục. Mẫu phổ biến: nack(requeue=false) → DLX → một queue "retry" có{' '}
        <code>x-message-ttl: 30000</code> và DLX trỏ ngược về exchange chính. Message nằm chờ 30 giây rồi tự quay lại. Dùng nhiều tầng (5s, 30s,
        5m) để có backoff (bài <a href="#/lesson/retry-backoff">Retry & backoff</a>). Đếm số lần thử bằng header <code>x-death</code>.
      </p>

      <h2>Không mất message: checklist</h2>
      <ol>
        <li>Publisher confirms (producer biết chắc broker đã lưu) và xử lý khi không nhận được confirm (gửi lại → có thể trùng).</li>
        <li>Exchange và queue durable, message persistent; ưu tiên quorum queue cho dữ liệu quan trọng.</li>
        <li>
          <code>mandatory</code> hoặc alternate exchange để không âm thầm mất message không định tuyến được.
        </li>
        <li>Manual ack sau khi xử lý xong; consumer idempotent.</li>
        <li>
          Ghi DB và publish là hai hệ thống khác nhau: dùng <a href="#/lesson/transactional-outbox">Transactional outbox</a>.
        </li>
      </ol>

      <h2>RabbitMQ hay Kafka?</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>RabbitMQ</th>
            <th>Kafka</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Mô hình</td>
            <td>Smart broker: định tuyến, theo dõi ack từng message, xoá khi xong</td>
            <td>Log chỉ ghi nối thêm; consumer tự giữ offset; message giữ theo thời gian</td>
          </tr>
          <tr>
            <td>Định tuyến</td>
            <td>Linh hoạt (direct/topic/fanout/headers)</td>
            <td>Chỉ theo topic + partition</td>
          </tr>
          <tr>
            <td>Đọc lại quá khứ</td>
            <td>Không (đã ack là mất; trừ stream queue)</td>
            <td>Có: tua offset về bất kỳ đâu</td>
          </tr>
          <tr>
            <td>Thứ tự</td>
            <td>Theo queue, dễ bị đảo khi requeue hoặc nhiều consumer</td>
            <td>Chặt chẽ trong một partition</td>
          </tr>
          <tr>
            <td>Hợp với</td>
            <td>Task queue, RPC, routing phức tạp, retry/DLQ từng message</td>
            <td>Event streaming, throughput rất cao, nhiều nhóm đọc cùng dữ liệu, replay</td>
          </tr>
        </tbody>
      </table>
      <p>
        Xem chi tiết ở bài <a href="#/lesson/kafka">Kafka</a>.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Không đặt prefetch</b>: consumer bị dội hết message, hết RAM.
        </li>
        <li>
          <b>Requeue vô hạn</b> poison message: vòng lặp nóng. Luôn có giới hạn số lần + DLQ.
        </li>
        <li>
          <b>Quên ack</b> (code nhánh lỗi không ack cũng không nack): message kẹt unacked tới khi kết nối đóng, prefetch đầy, consumer "đứng hình".
        </li>
        <li>
          <b>Mở connection mới cho mỗi lần publish</b>: connection AMQP đắt (TCP + handshake). Giữ một connection lâu dài, dùng nhiều channel.
        </li>
        <li>
          <b>Queue tồn đọng hàng triệu message</b>: RabbitMQ chạy tốt nhất khi queue ngắn. Theo dõi <code>messages_ready</code> và cảnh báo
          (bài <a href="#/lesson/prometheus-grafana">Prometheus & Grafana</a>).
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'rabbitmq',
  section: 'infra',
  level: 'Middle',
  order: 750,
  title: 'RabbitMQ: exchange, queue & routing',
  short: 'RabbitMQ',
  summary:
    'Producer gửi vào exchange, exchange định tuyến theo routing key tới queue. Direct, topic, fanout, ack, prefetch và dead-letter.',
  code: [
    { name: 'topology', lang: 'go', source: '', variants: TOPOLOGY, caption: 'Exchange, queue, binding, publish' },
    { name: 'worker', lang: 'go', source: '', variants: WORKER, caption: 'Consumer: prefetch, ack, nack' },
    { name: 'rabbitmqctl.sh', lang: 'shell', source: CTL_SH, caption: 'Quan sát trên broker' },
  ],
  inputs: [
    {
      key: 'exchange',
      label: 'Loại exchange',
      type: 'select',
      options: [
        { value: 'topic', label: 'topic (khớp * và #)' },
        { value: 'direct', label: 'direct (khớp chính xác)' },
        { value: 'fanout', label: 'fanout (gửi tất cả)' },
      ],
    },
    { key: 'fail', label: 'email-svc lỗi với đơn #3', type: 'toggle', hint: 'nack → requeue → DLQ' },
    { key: 'prefetch', label: 'Prefetch của email-svc', type: 'range', min: 1, max: 4, step: 1, hint: 'Số message chưa ack tối đa' },
  ],
  defaults: { exchange: 'topic', fail: true, prefetch: 2 },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Producer · message vừa publish' },
    { tone: 'net', label: 'Exchange · binding' },
    { tone: 'kernel', label: 'Queue · message ready' },
    { tone: 'dns', label: 'Consumer · message unacked (viền đứt)' },
    { tone: 'ok', label: 'Ack' },
    { tone: 'danger', label: 'Nack · DLQ · không định tuyến được' },
  ],
};

export default lesson;
