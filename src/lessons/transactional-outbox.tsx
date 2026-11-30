import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type At = 'app-db' | 'app-broker' | 'relay-db' | 'relay-broker' | 'broker-consumer';

interface Actor {
  status: string;
  tone: Tone;
}

interface S {
  mode: 'dual' | 'outbox';
  app: Actor;
  relay: Actor;
  consumer: Actor;
  orders: { id: string; total: string; committed: boolean }[];
  outbox: { id: string; sent: boolean; committed: boolean }[];
  topic: { key: string; ev: string; dup: boolean }[];
  processed: string[];
  shipments: string[];
  pkt: { key: string; at: At; text: string; tone: Tone } | null;
  hl: string[];
  verdict: { text: string; tone: Tone } | null;
}

const DUAL: CodeFile['variants'] = {
  go: {
    file: 'dual.go',
    source: `// dual write: ghi vào hai hệ thống, lần lượt (pgx + kafka-go)
func PlaceOrder(ctx context.Context, cmd Cmd) error { «fn»
	_, err := db.Exec(ctx, "INSERT INTO orders(id, total) VALUES ($1, $2)", cmd.ID, cmd.Total) «tx»
	if err != nil { // autocommit: COMMIT xong, đơn đã tồn tại «commit»
		return err
	}
	ev, _ := json.Marshal(Event{ID: uuid.NewString(), Type: "OrderPlaced", OrderID: cmd.ID}) «send»
	return kw.WriteMessages(ctx, kafka.Message{Topic: "order-events", Value: ev}) // sập hoặc lỗi ở đây thì sao? «send»
}
`,
  },
  node: {
    file: 'dual.ts',
    source: `// dual write: ghi vào hai hệ thống, lần lượt (pg + kafkajs)
async function placeOrder(cmd: Cmd) { «fn»
  await pool.query("INSERT INTO orders(id, total) VALUES ($1, $2)", «tx»
    [cmd.id, cmd.total]);                // autocommit: COMMIT, đơn đã tồn tại «commit»
  await producer.send({ topic: "order-events", messages: [{ // sập hoặc lỗi ở đây thì sao? «send»
    value: JSON.stringify({ id: randomUUID(), type: "OrderPlaced", orderId: cmd.id }), «send»
  }] }); «send»
}
`,
  },
  java: {
    file: 'OrderService.java',
    source: `// dual write: ghi vào hai hệ thống, lần lượt (Spring Boot)
public void placeOrder(Cmd cmd) { «fn»
  tx.executeWithoutResult(st -> «tx»
      jdbc.update("INSERT INTO orders(id, total) VALUES (?, ?)", cmd.id(), cmd.total())); «tx»
  // COMMIT: đơn đã tồn tại «commit»
  kafka.send("order-events", cmd.id(), // sập hoặc lỗi ở đây thì sao? «send»
      new OrderPlaced(UUID.randomUUID(), cmd.id())).join(); «send»
}
`,
  },
  csharp: {
    file: 'OrderService.cs',
    source: `// dual write: ghi vào hai hệ thống, lần lượt (Npgsql + Dapper + Confluent.Kafka)
public async Task PlaceOrder(Cmd cmd) «fn»
{
    await db.ExecuteAsync("INSERT INTO orders(id, total) VALUES (@Id, @Total)", cmd); «tx»
    // autocommit: COMMIT xong, đơn đã tồn tại «commit»
    var ev = new OrderPlaced(Guid.NewGuid(), cmd.Id); // sập hoặc lỗi ở đây thì sao? «send»
    await producer.ProduceAsync("order-events", «send»
        new Message<string, string> { Key = cmd.Id, Value = JsonSerializer.Serialize(ev) }); «send»
}
`,
  },
  rust: {
    file: 'dual.rs',
    source: `// dual write: ghi vào hai hệ thống, lần lượt (sqlx + rdkafka)
async fn place_order(db: &PgPool, kafka: &FutureProducer, cmd: Cmd) -> anyhow::Result<()> { «fn»
    sqlx::query("INSERT INTO orders(id, total) VALUES ($1, $2)") «tx»
        .bind(&cmd.id).bind(cmd.total).execute(db).await?; // autocommit: COMMIT, đơn đã tồn tại «commit»
    let ev = serde_json::to_string(&OrderPlaced::new(&cmd.id))?; // sập hoặc lỗi ở đây thì sao? «send»
    kafka.send(FutureRecord::to("order-events").key(&cmd.id).payload(&ev), Timeout::Never) «send»
        .await.map_err(|(e, _)| e)?; «send»
    Ok(())
}
`,
  },
};

const OUTBOX: CodeFile['variants'] = {
  go: {
    file: 'outbox.go',
    source: `// outbox: sự kiện ghi cùng transaction với dữ liệu (pgx + kafka-go)
func PlaceOrder(ctx context.Context, cmd Cmd) error { «fn»
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error { «tx»
		if _, err := tx.Exec(ctx, "INSERT INTO orders(id, total) VALUES ($1, $2)", cmd.ID, cmd.Total); err != nil { «tx»
			return err
		}
		_, err := tx.Exec(ctx, "INSERT INTO outbox(id, type, order_id, sent) VALUES ($1, 'OrderPlaced', $2, false)", «outbox»
			uuid.NewString(), cmd.ID) «outbox»
		return err
	}) // COMMIT cả hai, hoặc không gì cả «commit»
}

// relay: goroutine riêng, chạy mỗi 500ms
func Relay(ctx context.Context) {
	for range time.Tick(500 * time.Millisecond) { «poll»
		rows, _ := db.Query(ctx, "SELECT id, payload FROM outbox WHERE sent = false ORDER BY seq LIMIT 100") «poll»
		evs, _ := pgx.CollectRows(rows, pgx.RowToStructByPos[OutboxRow]) «poll»
		for _, ev := range evs {
			if err := kw.WriteMessages(ctx, kafka.Message{Topic: "order-events", Value: ev.Payload}); err != nil { «publish»
				break // lỗi → lần sau gửi lại «publish»
			}
			db.Exec(ctx, "UPDATE outbox SET sent = true WHERE id = $1", ev.ID) «mark»
		}
	}
}
`,
  },
  node: {
    file: 'outbox.ts',
    source: `// outbox: sự kiện ghi cùng transaction với dữ liệu (pg + kafkajs)
async function placeOrder(cmd: Cmd) { «fn»
  const tx = await pool.connect();
  try {
    await tx.query("BEGIN"); «tx»
    await tx.query("INSERT INTO orders(id, total) VALUES ($1, $2)", [cmd.id, cmd.total]); «tx»
    await tx.query("INSERT INTO outbox(id, type, order_id, sent) VALUES ($1, 'OrderPlaced', $2, false)", «outbox»
      [randomUUID(), cmd.id]); «outbox»
    await tx.query("COMMIT");            // COMMIT cả hai, hoặc không gì cả «commit»
  } catch (e) { await tx.query("ROLLBACK"); throw e; } finally { tx.release(); }
}

// relay: tiến trình riêng, chạy mỗi 500ms
setInterval(async () => { «poll»
  const { rows } = await pool.query( «poll»
    "SELECT * FROM outbox WHERE sent = false ORDER BY seq LIMIT 100"); «poll»
  for (const ev of rows) {
    await producer.send({ topic: "order-events", messages: [{ value: JSON.stringify(ev) }] }); // lỗi → lần sau gửi lại «publish»
    await pool.query("UPDATE outbox SET sent = true WHERE id = $1", [ev.id]); «mark»
  }
}, 500);
`,
  },
  java: {
    file: 'OrderService.java',
    source: `// outbox: sự kiện ghi cùng transaction với dữ liệu (Spring Boot)
@Transactional «tx»
public void placeOrder(Cmd cmd) { «fn»
  jdbc.update("INSERT INTO orders(id, total) VALUES (?, ?)", cmd.id(), cmd.total()); «tx»
  jdbc.update("INSERT INTO outbox(id, type, order_id, sent) VALUES (?, 'OrderPlaced', ?, false)", «outbox»
      UUID.randomUUID(), cmd.id()); «outbox»
}                                        // COMMIT cả hai, hoặc không gì cả «commit»

// relay: bean riêng, chạy mỗi 500ms
@Scheduled(fixedDelay = 500) «poll»
public void relay() {
  var rows = jdbc.queryForList( «poll»
      "SELECT id, payload FROM outbox WHERE sent = false ORDER BY seq LIMIT 100"); «poll»
  for (var ev : rows) {
    kafka.send("order-events", (String) ev.get("payload")).join(); // lỗi → ném, lần sau gửi lại «publish»
    jdbc.update("UPDATE outbox SET sent = true WHERE id = ?", ev.get("id")); «mark»
  }
}
`,
  },
  csharp: {
    file: 'OrderService.cs',
    source: `// outbox: sự kiện ghi cùng transaction với dữ liệu (Npgsql + Dapper + Confluent.Kafka)
public async Task PlaceOrder(Cmd cmd) «fn»
{
    await using var tx = await db.BeginTransactionAsync(); «tx»
    await db.ExecuteAsync("INSERT INTO orders(id, total) VALUES (@Id, @Total)", cmd, tx); «tx»
    await db.ExecuteAsync("INSERT INTO outbox(id, type, order_id, sent) VALUES (@Id, 'OrderPlaced', @OrderId, false)", «outbox»
        new { Id = Guid.NewGuid(), OrderId = cmd.Id }, tx); «outbox»
    await tx.CommitAsync();              // COMMIT cả hai, hoặc không gì cả «commit»
}

// relay: BackgroundService riêng, chạy mỗi 500ms
protected override async Task ExecuteAsync(CancellationToken ct)
{
    var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(500)); «poll»
    while (await timer.WaitForNextTickAsync(ct))
        foreach (var ev in await db.QueryAsync<OutboxRow>( «poll»
            "SELECT id, payload FROM outbox WHERE sent = false ORDER BY seq LIMIT 100")) «poll»
        {
            await producer.ProduceAsync("order-events", new() { Value = ev.Payload }); // lỗi → ném, lần sau gửi lại «publish»
            await db.ExecuteAsync("UPDATE outbox SET sent = true WHERE id = @Id", new { ev.Id }); «mark»
        }
}
`,
  },
  rust: {
    file: 'outbox.rs',
    source: `// outbox: sự kiện ghi cùng transaction với dữ liệu (sqlx + rdkafka)
async fn place_order(db: &PgPool, cmd: Cmd) -> sqlx::Result<()> { «fn»
    let mut tx = db.begin().await?; «tx»
    sqlx::query("INSERT INTO orders(id, total) VALUES ($1, $2)") «tx»
        .bind(&cmd.id).bind(cmd.total).execute(&mut *tx).await?; «tx»
    sqlx::query("INSERT INTO outbox(id, type, order_id, sent) VALUES ($1, 'OrderPlaced', $2, false)") «outbox»
        .bind(Uuid::new_v4()).bind(&cmd.id).execute(&mut *tx).await?; «outbox»
    tx.commit().await                    // COMMIT cả hai, hoặc không gì cả «commit»
}

// relay: task tokio riêng, chạy mỗi 500ms
async fn relay(db: PgPool, kafka: FutureProducer) -> anyhow::Result<()> {
    let mut tick = tokio::time::interval(Duration::from_millis(500)); «poll»
    loop {
        tick.tick().await;
        let rows: Vec<OutboxRow> = sqlx::query_as( «poll»
            "SELECT id, payload FROM outbox WHERE sent = false ORDER BY seq LIMIT 100").fetch_all(&db).await?; «poll»
        for ev in rows {
            let rec = FutureRecord::<(), _>::to("order-events").payload(&ev.payload);
            if kafka.send(rec, Timeout::Never).await.is_err() { break } // lỗi → lần sau gửi lại «publish»
            sqlx::query("UPDATE outbox SET sent = true WHERE id = $1").bind(ev.id).execute(&db).await?; «mark»
        }
    }
}
`,
  },
};

const CONSUMER: CodeFile['variants'] = {
  go: {
    file: 'consumer.go',
    source: `// consumer.go: shipping-service (kafka-go + pgx)
for {
	m, _ := reader.FetchMessage(ctx) «recv»
	var ev Event
	json.Unmarshal(m.Value, &ev)
	err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error { «tx»
		tag, err := tx.Exec(ctx, "INSERT INTO processed_events(id) VALUES ($1) ON CONFLICT DO NOTHING", ev.ID) «dedup»
		if err != nil || tag.RowsAffected() == 0 { // sự kiện trùng → bỏ qua «dedup»
			return err «dedup»
		}
		_, err = tx.Exec(ctx, "INSERT INTO shipments(order_id) VALUES ($1)", ev.OrderID) «ship»
		return err
	}) «commit»
	if err == nil {
		reader.CommitMessages(ctx, m) // commit DB rồi mới commit offset «commit»
	}
}
`,
  },
  node: {
    file: 'consumer.ts',
    source: `// consumer.ts: shipping-service (kafkajs + pg)
await consumer.run({ eachMessage: async ({ message }) => { «recv»
  const ev = JSON.parse(message.value!.toString());
  const db = await pool.connect();
  try {
    await db.query("BEGIN"); «tx»
    const { rowCount } = await db.query( «dedup»
      "INSERT INTO processed_events(id) VALUES ($1) ON CONFLICT DO NOTHING", [ev.id]); «dedup»
    if (rowCount === 1)                   // 0: sự kiện trùng → bỏ qua «dedup»
      await db.query("INSERT INTO shipments(order_id) VALUES ($1)", [ev.orderId]); «ship»
    await db.query("COMMIT");             // commit DB; kafkajs commit offset sau khi hàm trả về «commit»
  } catch (e) { await db.query("ROLLBACK"); throw e; } finally { db.release(); }
} });
`,
  },
  java: {
    file: 'ShippingListener.java',
    source: `// ShippingListener.java: shipping-service (spring-kafka, ack mode RECORD)
@KafkaListener(topics = "order-events", groupId = "shipping") «recv»
@Transactional «tx»
public void on(OrderPlaced ev) {
  int fresh = jdbc.update( «dedup»
      "INSERT INTO processed_events(id) VALUES (?) ON CONFLICT DO NOTHING", ev.id()); «dedup»
  if (fresh == 0) return;                 // sự kiện trùng → bỏ qua «dedup»
  jdbc.update("INSERT INTO shipments(order_id) VALUES (?)", ev.orderId()); «ship»
}                                         // commit DB rồi container mới commit offset «commit»
`,
  },
  csharp: {
    file: 'ShippingWorker.cs',
    source: `// ShippingWorker.cs: shipping-service (Confluent.Kafka, EnableAutoCommit = false)
while (!ct.IsCancellationRequested)
{
    var cr = consumer.Consume(ct); «recv»
    var ev = JsonSerializer.Deserialize<OrderPlaced>(cr.Message.Value)!;
    await using (var tx = await db.BeginTransactionAsync()) «tx»
    {
        var fresh = await db.ExecuteAsync( «dedup»
            "INSERT INTO processed_events(id) VALUES (@Id) ON CONFLICT DO NOTHING", new { ev.Id }, tx); «dedup»
        if (fresh == 1)                   // 0: sự kiện trùng → bỏ qua «dedup»
            await db.ExecuteAsync("INSERT INTO shipments(order_id) VALUES (@OrderId)", ev, tx); «ship»
        await tx.CommitAsync(); «commit»
    }
    consumer.Commit(cr);                  // commit DB rồi mới commit offset «commit»
}
`,
  },
  rust: {
    file: 'consumer.rs',
    source: `// consumer.rs: shipping-service (rdkafka + sqlx, enable.auto.commit = false)
loop {
    let msg = consumer.recv().await?; «recv»
    let ev: OrderPlaced = serde_json::from_slice(msg.payload().unwrap_or_default())?;
    let mut tx = db.begin().await?; «tx»
    let fresh = sqlx::query("INSERT INTO processed_events(id) VALUES ($1) ON CONFLICT DO NOTHING") «dedup»
        .bind(&ev.id).execute(&mut *tx).await?.rows_affected() == 1; // false: sự kiện trùng → bỏ qua «dedup»
    if fresh {
        sqlx::query("INSERT INTO shipments(order_id) VALUES ($1)") «ship»
            .bind(&ev.order_id).execute(&mut *tx).await?; «ship»
    }
    tx.commit().await?; «commit»
    consumer.commit_message(&msg, CommitMode::Sync)?; // commit DB rồi mới commit offset «commit»
}
`,
  },
};

const IDLE: Actor = { status: 'rảnh', tone: 'muted' };
const EV = 'ev-7';
const ORDER = '1001';

function build(inputs: Record<string, unknown>) {
  const pattern = String(inputs.pattern ?? 'compare');
  const outbox = pattern === 'outbox';
  const crash = String(inputs.crash ?? 'app');

  const r = recorder<S>({
    mode: outbox ? 'outbox' : 'dual',
    app: { ...IDLE },
    relay: outbox ? { status: 'poll mỗi 500ms', tone: 'muted' } : { status: 'không dùng', tone: 'muted' },
    consumer: { status: 'chờ sự kiện', tone: 'muted' },
    orders: [],
    outbox: [],
    topic: [],
    processed: [],
    shipments: [],
    pkt: null,
    hl: [],
    verdict: null,
  });
  const s = r.state;
  const pk = (key: string, at: At, text: string, tone: Tone) => {
    s.pkt = { key, at, text, tone };
  };
  const consume = (dup: boolean) => {
    if (s.processed.includes(EV)) {
      s.consumer = { status: `${EV} trùng → bỏ qua`, tone: 'ok' };
    } else {
      s.processed.push(EV);
      s.shipments.push(`đơn ${ORDER}`);
      s.consumer = { status: `tạo shipment ${ORDER}`, tone: 'ok' };
    }
    pk(dup ? 'cons2' : 'cons1', 'broker-consumer', `${EV}${dup ? ' (lại)' : ''}`, dup ? 'kernel' : 'dns');
    s.hl = ['consumer', 'broker'];
  };

  r.step({
    title: 'Bài toán: lưu đơn VÀ phát sự kiện',
    note: (
      <>
        <p>
          Order service nhận đơn hàng. Nó phải làm <b>hai việc</b>: lưu đơn vào PostgreSQL, và phát sự kiện <code>OrderPlaced</code> lên Kafka
          để shipping-service tạo vận đơn. Hai việc này nằm ở <b>hai hệ thống khác nhau</b>, không có transaction chung.
        </p>
        <p>
          Yêu cầu: có đơn thì <b>phải</b> có sự kiện, không có đơn thì <b>không được</b> có sự kiện.{' '}
          {pattern === 'compare' ? (
            <>
              Ta sẽ thử cách tự nhiên là <b>dual write</b> trước, rồi xem <b>transactional outbox</b> sửa nó thế nào, với cùng một sự cố.
            </>
          ) : (
            <>
              Đang xem cách <b>{outbox ? 'transactional outbox' : 'dual write (ghi lần lượt)'}</b>.
            </>
          )}
        </p>
      </>
    ),
    code: outbox ? 'outbox:@fn' : 'dual:@fn',
    log: log.os(`pattern=${pattern}, crash=${crash}`),
  });

  r.step(
    {
      title: `Người dùng đặt đơn ${ORDER}`,
      note: (
        <p>
          Request <code>POST /orders</code> tới order service: đơn {ORDER}, tổng 450k. Hãy để ý cột <b>Kiểm tra nhất quán</b> bên trái: cuối
          cùng ba dấu phải cùng ✓ (hoặc cùng ✗).
        </p>
      ),
      code: outbox ? 'outbox:@fn' : 'dual:@fn',
      log: log.app(`POST /orders {id: ${ORDER}, total: 450k}`),
    },
    () => {
      s.app = { status: `placeOrder(${ORDER})`, tone: 'app' };
      s.hl = ['app'];
    },
  );

  const runDual = () => {
    /* ================= DUAL WRITE ================= */
    r.step(
      {
        title: `Ghi đơn ${ORDER} vào DB và COMMIT`,
        note: (
          <p>
            Transaction chỉ chứa lệnh INSERT vào <code>orders</code>. Sau COMMIT, đơn đã tồn tại vĩnh viễn. Phần phát sự kiện nằm{' '}
            <b>ngoài</b> transaction, ở dòng tiếp theo.
          </p>
        ),
        code: 'dual:@tx,@commit',
        log: log.ok(`postgres: INSERT orders(${ORDER}) COMMIT`),
      },
      () => {
        s.app = { status: `placeOrder(${ORDER})`, tone: 'app' };
        s.orders.push({ id: ORDER, total: '450k', committed: true });
        pk('ins', 'app-db', 'INSERT + COMMIT', 'hw');
        s.hl = ['app', 'db'];
      },
    );

    if (crash === 'app') {
      r.step(
        {
          title: 'App sập ngay sau COMMIT',
          note: (
            <>
              <p>
                Deploy mới làm pod bị kill, hoặc OOM, đúng lúc vừa COMMIT xong, trước lệnh gửi Kafka. Đơn đã commit, nhưng lệnh gửi sự kiện{' '}
                <b>chưa bao giờ chạy</b>.
              </p>
              <p>Khoảng hở chỉ vài mili giây, nhưng với hàng triệu đơn mỗi tháng thì gần như chắc chắn sẽ trúng.</p>
            </>
          ),
          code: 'dual:@commit,@send',
          log: log.warn('order-service: SIGKILL (giữa commit và send)'),
        },
        () => {
          s.app = { status: 'SẬP', tone: 'danger' };
          s.pkt = null;
          s.hl = ['app'];
        },
      );
      r.step(
        {
          title: 'Khởi động lại: không ai nhớ phải gửi sự kiện',
          note: (
            <>
              <p>
                App khởi động lại sạch sẽ. Ý định "phải gửi OrderPlaced cho đơn {ORDER}" chỉ nằm trong RAM của tiến trình cũ, giờ đã mất. DB có
                đơn, Kafka không có gì, shipping không bao giờ biết đơn này tồn tại.
              </p>
              <p>
                Đây là <b>mất sự kiện</b>, và tệ nhất là <b>không có lỗi nào được ghi lại</b>. Chỉ phát hiện khi khách hàng gọi hỏi vì sao chưa
                nhận hàng.
              </p>
            </>
          ),
          log: log.warn(`DB có đơn ${ORDER}, Kafka trống → mất sự kiện`),
        },
        () => {
          s.app = { status: 'đã khởi động lại', tone: 'muted' };
          s.hl = ['db', 'broker', 'consumer'];
          s.verdict = { text: 'MẤT SỰ KIỆN', tone: 'danger' };
        },
      );
    } else if (crash === 'broker') {
      r.step(
        {
          title: 'Gửi Kafka lỗi: broker không phản hồi',
          note: (
            <>
              <p>
                Broker giữ leader của partition vừa chết, controller đang chọn leader mới từ các replica in-sync. Client retry nội bộ rồi hết{' '}
                <code>delivery.timeout.ms</code>, <code>send</code> ném lỗi. Đơn đã commit; không thể "rollback" được nữa.
              </p>
              <p className="muted">
                Tệ hơn: timeout không có nghĩa là thất bại. Có thể broker đã ghi sự kiện nhưng ack bị mất trên đường về. App không biết sự kiện
                đã đi hay chưa.
              </p>
            </>
          ),
          code: 'dual:@send',
          log: log.warn('kafka produce: timeout sau khi retry (partition đang đổi leader)'),
        },
        () => {
          s.app = { status: 'send() lỗi', tone: 'danger' };
          pk('send', 'app-broker', '✗ OrderPlaced', 'danger');
          s.hl = ['app', 'broker'];
        },
      );
      r.step(
        {
          title: 'Lựa chọn nào cũng tệ',
          note: (
            <ul>
              <li>
                <b>Trả 500 cho người dùng</b>: nhưng đơn đã được lưu. Người dùng bấm đặt lại → <b>hai đơn</b>.
              </li>
              <li>
                <b>Thử lại trong bộ nhớ</b>: được vài lần, nhưng nếu app sập trong lúc thử lại thì quay về trường hợp mất sự kiện.
              </li>
              <li>
                <b>Xoá đơn vừa tạo</b>: lại là một lệnh ghi DB nữa, cũng có thể lỗi; và có thể ai đó đã đọc đơn đó rồi.
              </li>
            </ul>
          ),
          log: log.warn(`DB có đơn ${ORDER}, Kafka trống → không nhất quán`),
        },
        () => {
          s.app = { status: 'trả 500?', tone: 'danger' };
          s.pkt = null;
          s.hl = ['db', 'broker'];
          s.verdict = { text: 'MẤT SỰ KIỆN', tone: 'danger' };
        },
      );
    } else {
      r.step(
        {
          title: 'Gửi OrderPlaced lên Kafka: thành công',
          note: (
            <>
              <p>Hôm nay may mắn: app không sập, broker khoẻ. Sự kiện được gửi, Kafka xác nhận.</p>
              {crash === 'relay' && (
                <p className="muted">Dual write không có relay, nên điểm crash "relay sập" không áp dụng ở phần này.</p>
              )}
            </>
          ),
          code: 'dual:@send',
          log: log.net(`order-service → kafka: ${EV} OrderPlaced`),
        },
        () => {
          s.app = { status: 'send OK', tone: 'ok' };
          s.topic.push({ key: 't1', ev: EV, dup: false });
          pk('send', 'app-broker', `${EV} OrderPlaced`, 'dns');
          s.hl = ['app', 'broker'];
        },
      );
      r.step(
        {
          title: 'Shipping nhận sự kiện, tạo vận đơn',
          note: (
            <p>
              Mọi thứ khớp. Nhưng tính đúng đắn ở đây dựa vào <b>may mắn</b>: không có gì đảm bảo lệnh gửi Kafka chạy được sau khi COMMIT. Thử chọn
              điểm crash khác trong Inputs.
            </p>
          ),
          code: 'consumer:@recv,@tx,@dedup,@ship,@commit',
          log: log.ok(`shipping: shipment cho đơn ${ORDER}`),
        },
        () => {
          s.app = { ...IDLE };
          consume(false);
          s.verdict = { text: 'ỔN (nhờ may)', tone: 'kernel' };
        },
      );
    }
  };

  const runOutbox = () => {
    /* ================= OUTBOX ================= */
    r.step(
      {
        title: 'Một transaction: INSERT đơn + INSERT outbox',
        note: (
          <>
            <p>
              Thay vì gửi Kafka trực tiếp, order service ghi sự kiện thành một dòng trong bảng <code>outbox</code>, <b>trong cùng</b>{' '}
              transaction với đơn hàng. Hai dòng còn mờ vì chưa commit: transaction khác chưa thấy chúng.
            </p>
          </>
        ),
        code: 'outbox:@tx,@outbox',
        log: log.app(`tx: INSERT orders(${ORDER}); INSERT outbox(${EV})`),
      },
      () => {
        s.app = { status: `placeOrder(${ORDER})`, tone: 'app' };
        s.orders.push({ id: ORDER, total: '450k', committed: false });
        s.outbox.push({ id: EV, sent: false, committed: false });
        pk('ins', 'app-db', 'INSERT ×2', 'hw');
        s.hl = ['app', 'db'];
      },
    );
    r.step(
      {
        title: 'COMMIT: đơn và sự kiện cùng tồn tại',
        note: (
          <p>
            COMMIT là <b>nguyên tử</b>: hoặc cả đơn lẫn sự kiện cùng được lưu, hoặc không cái nào. Không còn trạng thái "có đơn mà không có
            sự kiện". Order service trả 201 cho người dùng ngay, không cần chờ Kafka.
          </p>
        ),
        code: 'outbox:@commit',
        log: log.ok('postgres: COMMIT (orders + outbox)'),
      },
      () => {
        s.orders[0].committed = true;
        s.outbox[0].committed = true;
        s.app = { status: '201 Created', tone: 'ok' };
        pk('commit', 'app-db', 'COMMIT', 'ok');
      },
    );
    if (crash === 'app') {
      r.step(
        {
          title: 'App sập ngay sau COMMIT: không sao cả',
          note: (
            <p>
              Cùng sự cố đã làm mất sự kiện trong mẫu dual write. Lần này app sập cũng chẳng mất gì: ý định "phải gửi OrderPlaced" đã nằm{' '}
              <b>trên đĩa</b>, trong bảng outbox, với <code>sent = false</code>.
            </p>
          ),
          log: log.warn('order-service: SIGKILL (sự kiện đã nằm trong outbox)'),
        },
        () => {
          s.app = { status: 'SẬP', tone: 'danger' };
          s.pkt = null;
          s.hl = ['app', 'db'];
        },
      );
    }
    r.step(
      {
        title: 'Relay quét outbox: thấy ev-7 chưa gửi',
        note: (
          <p>
            Relay là một tiến trình riêng (hoặc một worker trong cùng service). Mỗi 500 ms nó SELECT các dòng <code>sent = false</code> theo thứ
            tự. Nó không cần biết request nào đã tạo ra sự kiện.
          </p>
        ),
        code: 'outbox:@poll',
        log: log.net(`relay: SELECT outbox WHERE sent=false → ${EV}`),
      },
      () => {
        s.relay = { status: `đọc được ${EV}`, tone: 'kernel' };
        pk('poll', 'relay-db', `SELECT → ${EV}`, 'hw');
        s.hl = ['relay', 'db'];
      },
    );
    if (crash === 'broker') {
      r.step(
        {
          title: 'Kafka lỗi: relay gửi thất bại',
          note: (
            <p>
              Lệnh gửi Kafka timeout. Relay không UPDATE gì cả, dòng vẫn <code>sent = false</code>. Lỗi này chỉ làm sự kiện{' '}
              <b>đến muộn</b>, không làm nó mất. Người dùng không hề bị ảnh hưởng vì đơn đã được nhận từ trước.
            </p>
          ),
          code: 'outbox:@publish',
          log: log.warn('relay: kafka produce timeout → thử lại lần sau'),
        },
        () => {
          s.relay = { status: 'send lỗi, chờ thử lại', tone: 'danger' };
          pk('send-fail', 'relay-broker', `✗ ${EV}`, 'danger');
          s.hl = ['relay', 'broker'];
        },
      );
      r.step(
        {
          title: 'Vài giây sau: Kafka hồi phục, relay gửi lại',
          note: (
            <p>
              Lần quét tiếp theo vẫn thấy {EV} chưa gửi, nên gửi lại. Lần này thành công. Thử lại an toàn vì "việc cần làm" được lưu bền trong
              DB, không nằm trong RAM.
            </p>
          ),
          code: 'outbox:@poll,@publish',
          log: log.net(`relay → kafka: ${EV} OK`),
        },
        () => {
          s.relay = { status: `gửi ${EV} OK`, tone: 'kernel' };
          s.topic.push({ key: 't1', ev: EV, dup: false });
          pk('send', 'relay-broker', `${EV} OrderPlaced`, 'dns');
          s.hl = ['relay', 'broker'];
        },
      );
    } else {
      r.step(
        {
          title: 'Relay gửi ev-7 lên Kafka',
          note: <p>Kafka xác nhận đã lưu sự kiện vào topic <code>order-events</code>.</p>,
          code: 'outbox:@publish',
          log: log.net(`relay → kafka: ${EV} OK`),
        },
        () => {
          s.relay = { status: `gửi ${EV} OK`, tone: 'kernel' };
          s.topic.push({ key: 't1', ev: EV, dup: false });
          pk('send', 'relay-broker', `${EV} OrderPlaced`, 'dns');
          s.hl = ['relay', 'broker'];
        },
      );
    }
    if (crash === 'relay') {
      r.step(
        {
          title: 'Relay sập trước khi UPDATE sent = true',
          note: (
            <p>
              Sự kiện đã lên Kafka, nhưng relay chết trước lệnh <code>UPDATE outbox SET sent = true</code>. Trong DB, {EV} vẫn là <code>sent = false</code>. Đây là khoảng hở giống hệt
              dual write, chỉ là <b>ở chiều an toàn</b>: tệ nhất là gửi trùng, không bao giờ mất.
            </p>
          ),
          code: 'outbox:@publish,@mark',
          log: log.warn('relay: crashed (đã send, chưa mark sent)'),
        },
        () => {
          s.relay = { status: 'SẬP', tone: 'danger' };
          s.pkt = null;
          s.hl = ['relay'];
        },
      );
      r.step(
        {
          title: 'Relay khởi động lại, gửi ev-7 lần nữa',
          note: (
            <p>
              Relay mới quét outbox, thấy {EV} chưa gửi, nên gửi lại. Kafka giờ có <b>hai bản</b> của cùng sự kiện (cùng id {EV}). Đây là{' '}
              <b>at-least-once</b>: outbox đổi "có thể mất" thành "có thể trùng".
            </p>
          ),
          code: 'outbox:@poll,@publish,@mark',
          log: [log.net(`relay → kafka: ${EV} (lần 2)`), log.ok(`relay: UPDATE outbox SET sent=true (${EV})`)],
        },
        () => {
          s.relay = { status: `gửi lại ${EV}, mark sent`, tone: 'kernel' };
          s.topic.push({ key: 't2', ev: EV, dup: true });
          s.outbox[0].sent = true;
          pk('send2', 'relay-broker', `${EV} (lần 2)`, 'kernel');
          s.hl = ['relay', 'broker', 'db'];
        },
      );
    } else {
      r.step(
        {
          title: 'Relay đánh dấu sent = true',
          note: <p>Relay UPDATE dòng outbox thành đã gửi. Lần quét sau sẽ không gửi lại nữa.</p>,
          code: 'outbox:@mark',
          log: log.ok(`relay: UPDATE outbox SET sent=true (${EV})`),
        },
        () => {
          s.outbox[0].sent = true;
          s.relay = { status: 'poll mỗi 500ms', tone: 'muted' };
          pk('mark', 'relay-db', 'UPDATE sent=true', 'hw');
          s.hl = ['relay', 'db'];
        },
      );
    }
    r.step(
      {
        title: 'Shipping nhận ev-7, tạo vận đơn',
        note: (
          <p>
            Consumer ghi id sự kiện vào <code>processed_events</code> (khoá chính) rồi tạo shipment, cả hai trong <b>cùng một transaction</b>{' '}
            của shipping-service. Nếu tách rời, chết giữa hai lệnh sẽ để lại id "đã xử lý" mà không có vận đơn: lần giao lại bị bỏ qua, đơn
            mất vận đơn.
          </p>
        ),
        code: 'consumer:@recv,@tx,@dedup,@ship,@commit',
        log: log.ok(`shipping: shipment cho đơn ${ORDER}`),
      },
      () => {
        if (s.app.status === 'SẬP') s.app = { status: 'đã khởi động lại', tone: 'muted' };
        s.relay = { status: 'poll mỗi 500ms', tone: 'muted' };
        consume(false);
      },
    );
    if (crash === 'relay') {
      r.step(
        {
          title: 'Bản trùng tới: consumer idempotent bỏ qua',
          note: (
            <p>
              Bản thứ hai của {EV} tới. <code>INSERT … ON CONFLICT DO NOTHING</code> không chèn được dòng nào vì id đã có, consumer bỏ qua. Không có vận đơn thứ hai. Outbox và{' '}
              <b>consumer idempotent</b> luôn đi cùng nhau.
            </p>
          ),
          code: 'consumer:@dedup',
          log: log.ok(`shipping: ${EV} đã xử lý → skip`),
        },
        () => consume(true),
      );
    }
    r.step(
      {
        title: 'Kết quả: DB và Kafka nhất quán',
        note: (
          <p>
            Đơn tồn tại ⇔ sự kiện tồn tại. Độ trễ thêm vào là chu kỳ quét của relay (ở đây tối đa ~500 ms); dùng CDC đọc WAL thay cho
            polling thì thường còn vài chục tới vài trăm ms.
          </p>
        ),
        log: log.ok('orders ⇔ order-events: nhất quán'),
      },
      () => {
        s.pkt = null;
        s.hl = ['db', 'broker', 'consumer'];
        s.verdict = { text: 'NHẤT QUÁN', tone: 'ok' };
      },
    );
  };

  if (outbox) runOutbox();
  else runDual();
  const dualVerdict = s.verdict;
  if (pattern === 'compare') {
    r.step(
      {
        title: 'Cách sửa: transactional outbox',
        note: (
          <>
            <p>
              {dualVerdict?.tone === 'danger' ? (
                <>Dual write vừa làm mất sự kiện. </>
              ) : (
                <>Dual write lần này may mắn không sao. </>
              )}
              Giờ chạy lại <b>cùng đơn {ORDER}, cùng sự cố</b>, nhưng với outbox: thêm bảng <code>outbox</code> trong cùng DB và một tiến trình{' '}
              <b>relay</b> chuyển sự kiện từ bảng đó sang Kafka.
            </p>
            <p>Ý tưởng cốt lõi: biến "gửi message" thành "ghi một dòng vào DB", để nó được hưởng tính nguyên tử của transaction.</p>
          </>
        ),
        code: 'outbox:@fn,@tx,@outbox,@commit',
        log: log.os('--- chạy lại với transactional outbox ---'),
      },
      () => {
        s.mode = 'outbox';
        s.app = { status: `placeOrder(${ORDER})`, tone: 'app' };
        s.relay = { status: 'poll mỗi 500ms', tone: 'muted' };
        s.consumer = { status: 'chờ sự kiện', tone: 'muted' };
        s.orders = [];
        s.outbox = [];
        s.topic = [];
        s.processed = [];
        s.shipments = [];
        s.pkt = null;
        s.verdict = null;
        s.hl = ['app', 'db', 'relay'];
      },
    );
    runOutbox();
  }

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            <b>Dual write</b> (ghi DB rồi gửi broker) luôn có khoảng hở: sập hoặc lỗi ở giữa thì mất sự kiện, mà không ai biết.{' '}
            <b>Transactional outbox</b> biến việc gửi sự kiện thành một lệnh ghi DB trong cùng transaction, rồi để relay chuyển đi với cơ chế
            thử lại. Giá phải trả: sự kiện có thể trùng, nên consumer phải idempotent.
          </p>
          <p>
            Thử đổi <b>Mẫu</b> và <b>Điểm crash</b> trong Inputs. So sánh "App sập sau commit" giữa hai mẫu, và xem "Relay sập" sinh bản trùng
            như thế nào.
          </p>
        </>
      ),
      log: s.verdict?.tone === 'danger' ? log.warn('kết quả: mất sự kiện') : log.ok('kết quả: nhất quán'),
    },
    () => {
      s.pkt = null;
      s.hl = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const PKT: Record<At, [number, number]> = {
  'app-db': [245, 200],
  'app-broker': [420, 38],
  'relay-db': [410, 384],
  'relay-broker': [617, 410],
  'broker-consumer': [770, 150],
};

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const outbox = s.mode === 'outbox';
  const h = (k: string) => s.hl.includes(k);
  const evCount = s.topic.length;
  return (
    <Stage label="Transactional outbox">
      <Label x={20} y={30} size={16} weight={700}>
        {outbox ? 'Transactional outbox' : 'Dual write'}
      </Label>

      {/* Dây */}
      <Wire from={[230, 175]} to={[260, 175]} tone="hw" arrow="end" active={s.pkt?.at === 'app-db'} />
      {!outbox && <Wire from={[125, 80]} to={[675, 70]} tone="dns" arrow="end" bend={-80} active={s.pkt?.at === 'app-broker'} dashed />}
      {outbox && (
        <>
          <Wire from={[410, 360]} to={[410, 400]} tone="hw" arrow="both" active={s.pkt?.at === 'relay-db'} />
          <Wire from={[560, 455]} to={[650, 360]} tone="dns" arrow="end" active={s.pkt?.at === 'relay-broker'} />
        </>
      )}
      <Wire from={[750, 150]} to={[790, 150]} tone="dns" arrow="end" active={s.pkt?.at === 'broker-consumer'} />

      {/* App */}
      <Box x={20} y={80} w={210} h={180} title="Order service" sub="POST /orders" tone={s.app.tone === 'muted' ? 'app' : s.app.tone} active={h('app')} dashed={s.app.status === 'SẬP'}>
        <Pill x={12} y={54} text={s.app.status} tone={s.app.tone} solid={s.app.tone !== 'muted'} />
        <text x={12} y={112} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
          {outbox ? 'chỉ ghi DB, không gọi Kafka' : 'ghi DB, rồi gọi Kafka'}
        </text>
      </Box>

      {/* Kết quả */}
      <Box x={20} y={290} w={210} h={230} title="Kiểm tra nhất quán" tone={s.verdict?.tone ?? 'muted'} dashed={!s.verdict}>
        <CheckLine y={56} label="Đơn trong DB" ok={s.orders.some((o) => o.committed)} />
        <CheckLine y={86} label="Sự kiện trên Kafka" ok={evCount > 0} extra={evCount > 1 ? `×${evCount}` : undefined} />
        <CheckLine y={116} label="Vận đơn (shipment)" ok={s.shipments.length > 0} extra={s.shipments.length > 1 ? `×${s.shipments.length}` : undefined} />
        {s.verdict && <Pill x={12} y={160} text={s.verdict.text} tone={s.verdict.tone} solid />}
      </Box>

      {/* DB */}
      <Box x={260} y={80} w={300} h={280} title="PostgreSQL" sub="order-service DB" tone="hw" active={h('db')} />
      <Html x={274} y={132} w={272} h={84}>
        <MiniTable
          title="orders"
          tone="hw"
          head={['id', 'total', '']}
          rows={s.orders.map((o) => [o.id, o.total, o.committed ? 'committed' : 'chưa commit'])}
          highlight={h('db') ? [0] : []}
        />
      </Html>
      <Html x={274} y={228} w={272} h={110}>
        <div style={{ opacity: outbox ? 1 : 0.45 }}>
          <MiniTable
            title={outbox ? 'outbox' : 'outbox (dual write không dùng)'}
            tone="dns"
            head={['id', 'type', 'sent']}
            rows={s.outbox.map((o) => [
              <span key="i" style={{ opacity: o.committed ? 1 : 0.5 }}>
                {o.id}
              </span>,
              'OrderPlaced',
              o.sent ? 'true' : 'false',
            ])}
            highlight={h('db') && s.outbox.length ? [0] : []}
          />
        </div>
      </Html>

      {/* Relay */}
      <Box
        x={260}
        y={400}
        w={300}
        h={120}
        title="Relay (outbox poller)"
        sub={outbox ? 'SELECT … WHERE sent = false' : 'dual write không có relay'}
        tone={s.relay.tone === 'muted' ? 'kernel' : s.relay.tone}
        active={h('relay')}
        dim={!outbox}
        dashed={!outbox || s.relay.status === 'SẬP'}
      >
        <Pill x={12} y={60} text={s.relay.status} tone={s.relay.tone} solid={s.relay.tone !== 'muted'} />
      </Box>

      {/* Broker */}
      <Box x={600} y={80} w={150} h={280} title="Kafka" sub="order-events" tone="dns" active={h('broker')} />
      {s.topic.length === 0 && (
        <Label x={675} y={150} anchor="middle" size={13} tone="muted">
          (trống)
        </Label>
      )}
      {s.topic.map((t, i) => (
        <g key={t.key} className={`tone-${t.dup ? 'kernel' : 'dns'}`}>
          <rect x={614} y={136 + i * 44} width={122} height={32} rx={7} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.6 }} />
          <text x={675} y={157 + i * 44} textAnchor="middle" fontSize={12} fontWeight={700} className="mono">
            {t.ev}
            {t.dup ? ' (trùng)' : ''}
          </text>
        </g>
      ))}

      {/* Consumer */}
      <Box x={790} y={80} w={150} h={440} title="Shipping" sub="consumer" tone="ok" active={h('consumer')}>
        <Pill x={12} y={52} text={s.consumer.status.length > 15 ? s.consumer.status.slice(0, 15) + '…' : s.consumer.status} tone={s.consumer.tone} solid={s.consumer.tone !== 'muted'} />
        <text x={12} y={110} className="label" fontSize={13} fontWeight={600}>
          processed_events
        </text>
        {s.processed.length === 0 && (
          <text x={12} y={132} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
            (trống)
          </text>
        )}
        {s.processed.map((p, i) => (
          <text key={p} x={12} y={132 + i * 20} className="mono" fontSize={12}>
            {p}
          </text>
        ))}
        <text x={12} y={200} className="label" fontSize={13} fontWeight={600}>
          shipments
        </text>
        {s.shipments.length === 0 && (
          <text x={12} y={222} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
            (chưa có)
          </text>
        )}
        {s.shipments.map((p, i) => (
          <text key={i} x={12} y={222 + i * 20} className="mono" fontSize={12}>
            {p}
          </text>
        ))}
        {s.consumer.status.length > 15 && (
          <text x={12} y={290} className="label" fontSize={12} style={{ fill: 'var(--muted)' }}>
            {s.consumer.status}
          </text>
        )}
      </Box>

      {s.pkt && <Packet key={s.pkt.key} x={PKT[s.pkt.at][0]} y={PKT[s.pkt.at][1]} layers={[{ text: s.pkt.text, tone: s.pkt.tone }]} />}
    </Stage>
  );
}

function CheckLine({ y, label, ok, extra }: { y: number; label: string; ok: boolean; extra?: string }) {
  return (
    <g>
      <text x={12} y={y} className="label" fontSize={14}>
        {label}
      </text>
      <text x={198} y={y} textAnchor="end" fontSize={14} fontWeight={700} className={`label tone-text tone-${ok ? 'ok' : 'danger'}`}>
        {ok ? '✓' : '✗'}
        {extra ? ` ${extra}` : ''}
      </text>
    </g>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần outbox?</h2>
      <p>
        Trong kiến trúc microservice, một thay đổi dữ liệu thường kéo theo một sự kiện cho service khác: tạo đơn → giao hàng, đổi giá → xoá
        cache, đăng ký → gửi email. Cách viết tự nhiên là <b>dual write</b>: ghi DB, rồi gửi message. Nhưng DB và broker là hai hệ thống
        riêng, không có transaction chung, nên luôn có khoảng hở giữa hai lệnh ghi.
      </p>
      <table>
        <thead>
          <tr>
            <th>Thứ tự</th>
            <th>Sự cố ở giữa</th>
            <th>Hậu quả</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Commit DB → gửi broker</td>
            <td>App sập / broker lỗi</td>
            <td>Có dữ liệu, mất sự kiện</td>
          </tr>
          <tr>
            <td>Gửi broker → commit DB</td>
            <td>Commit lỗi (deadlock, mất kết nối)</td>
            <td>Sự kiện "ma": consumer xử lý một đơn không tồn tại</td>
          </tr>
          <tr>
            <td>Gửi broker bên trong transaction DB</td>
            <td>Transaction rollback sau khi đã gửi</td>
            <td>Vẫn là sự kiện ma; còn giữ transaction lâu trong lúc chờ mạng</td>
          </tr>
        </tbody>
      </table>

      <h2>Cách hoạt động</h2>
      <ol>
        <li>
          Trong <b>cùng một transaction</b>: ghi dữ liệu nghiệp vụ và chèn một dòng vào bảng <code>outbox</code> (id, type, payload, sent).
        </li>
        <li>
          Một <b>relay</b> đọc các dòng chưa gửi, gửi lên broker, rồi đánh dấu đã gửi (hoặc xoá).
        </li>
        <li>
          Relay sập giữa "gửi" và "đánh dấu" thì lần sau gửi lại → <b>at-least-once</b>. Consumer phải <b>idempotent</b>: dedup theo id sự
          kiện (xem <a href="#/lesson/message-queue">Message queue</a>).
        </li>
      </ol>
      <h2>Relay: polling hay CDC?</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Polling (như bài này)</th>
            <th>CDC (Debezium đọc WAL/binlog)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Độ trễ</td>
            <td>Bằng chu kỳ quét (100 ms – vài giây)</td>
            <td>Thường vài chục – vài trăm ms</td>
          </tr>
          <tr>
            <td>Tải lên DB</td>
            <td>SELECT + UPDATE liên tục; cần index trên cột chưa gửi</td>
            <td>Chỉ đọc log; không UPDATE (đọc tới đâu lưu offset tới đó)</td>
          </tr>
          <tr>
            <td>Vận hành</td>
            <td>Chỉ là code trong app, dễ hiểu, dễ debug</td>
            <td>
              Cần Kafka Connect, <code>wal_level=logical</code>, replication slot. Connector chết thì slot giữ WAL lại và <b>đầy đĩa DB</b>
            </td>
          </tr>
          <tr>
            <td>Thứ tự</td>
            <td>Theo cột seq, nhưng seq không phải thứ tự commit (xem dưới)</td>
            <td>Đúng thứ tự commit trong log</td>
          </tr>
        </tbody>
      </table>
      <p>
        Với CDC, app vẫn INSERT vào <code>outbox</code> trong transaction (có thể xoá ngay trong cùng transaction, WAL vẫn còn bản ghi). Debezium
        có sẵn <b>Outbox Event Router</b> để biến mỗi dòng thành một message, chọn topic theo loại aggregate và dùng aggregate id làm key:
      </p>
      <pre>
        <code>{`# Postgres: bật logical decoding (cần restart)
wal_level = logical

# Debezium connector (rút gọn)
connector.class = io.debezium.connector.postgresql.PostgresConnector
table.include.list = public.outbox
transforms = outbox
transforms.outbox.type = io.debezium.transforms.outbox.EventRouter
transforms.outbox.table.field.event.key = aggregate_id
transforms.outbox.route.by.field = aggregate_type`}</code>
      </pre>
      <p>
        Dùng <b>orderId làm message key</b> để mọi sự kiện của cùng một đơn vào cùng partition và giữ thứ tự (OrderPlaced trước OrderCancelled).
        Bảng outbox cần dọn định kỳ các dòng đã gửi (DELETE theo lô, hoặc partition theo ngày rồi DROP).
      </p>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"Retry khi gửi lỗi là đủ."</b> Retry trong RAM mất khi tiến trình chết. Outbox lưu ý định gửi xuống đĩa.
        </li>
        <li>
          <b>"Outbox cho exactly-once."</b> Không. Nó cho at-least-once và không mất; exactly-once về hiệu ứng là nhờ consumer idempotent.
        </li>
        <li>
          <b>"Dùng 2PC giữa DB và broker cho chắc."</b> Đa số broker hiện đại không hỗ trợ XA, và 2PC có thể khoá cả hai bên khi coordinator
          chết (bài <a href="#/lesson/two-phase-commit">Two-phase commit</a>).
        </li>
        <li>
          <b>Thứ tự sự kiện</b>: nhiều relay chạy song song (hoặc <code>SKIP LOCKED</code> chia lô) có thể gửi lệch thứ tự giữa các lô. Nếu
          cần thứ tự theo aggregate thì chỉ cho một relay chạy (leader election / advisory lock), hoặc chia relay theo hash của aggregate id.
        </li>
        <li>
          <b>"Đọc theo seq &gt; seq cuối đã gửi"</b>: seq (bigserial) cấp lúc INSERT, không phải lúc COMMIT. Transaction lấy seq 10 có thể commit
          sau transaction lấy seq 11; relay đã đi qua 11 sẽ bỏ sót 10 mãi mãi. Dùng cờ <code>sent</code> như bài này, hoặc CDC.
        </li>
        <li>
          <b>"Kafka có exactly-once rồi, khỏi cần outbox."</b> Kafka transactions chỉ nguyên tử giữa các topic Kafka, không bao được
          transaction PostgreSQL của bạn.
        </li>
        <li>
          <b>Consumer dedup ngoài transaction</b>: ghi <code>processed_events</code> rồi mới tạo shipment ở lệnh riêng thì chết ở giữa là mất
          việc. Hai lệnh phải chung một transaction (phía consumer gọi là <b>inbox pattern</b>).
        </li>
      </ul>

      <h2>Khi nào dùng outbox?</h2>
      <p>
        Khi một service vừa đổi dữ liệu của chính nó vừa phải báo cho service khác, và mất sự kiện là sai nghiệp vụ: đơn hàng → giao hàng,
        thanh toán → kế toán, bước trong <a href="#/lesson/saga">Saga</a>. Không cần outbox nếu sự kiện chỉ để thống kê (mất vài cái không
        sao), hoặc nếu chính DB đã là nguồn để service khác đọc trực tiếp qua CDC.
      </p>

      <h2>Quan sát trong thực tế</h2>
      <pre>
        <code>{`-- Bao nhiêu sự kiện đang tồn đọng, cũ nhất bao lâu?
SELECT count(*), now() - min(created_at) AS oldest
FROM outbox WHERE sent = false;

-- Index nhỏ chỉ chứa dòng chưa gửi, để relay quét nhanh
CREATE INDEX outbox_unsent ON outbox (seq) WHERE sent = false;

-- Relay nhiều instance: mỗi instance lấy một lô riêng (mất thứ tự giữa các lô)
SELECT * FROM outbox WHERE sent = false
ORDER BY seq LIMIT 100 FOR UPDATE SKIP LOCKED;

-- CDC: replication slot đang giữ lại bao nhiêu WAL?
SELECT slot_name, active,
  pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn))
FROM pg_replication_slots;`}</code>
      </pre>
      <p>
        Đặt cảnh báo khi <code>oldest</code> vượt vài phút (relay chết hoặc broker lỗi), và khi replication slot giữ WAL quá lớn (connector
        CDC chết). Xem thêm{' '}
        <a href="#/lesson/wal-recovery">WAL & recovery</a> để hiểu vì sao COMMIT là nguyên tử.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'transactional-outbox',
  section: 'dist',
  order: 604,
  title: 'Transactional outbox',
  short: 'Outbox',
  summary: 'Ghi dữ liệu và sự kiện trong cùng một transaction để không bao giờ mất sự kiện; consumer idempotent xử lý phần gửi trùng.',
  level: 'Senior',
  code: [
    { name: 'dual', lang: 'go', source: '', variants: DUAL, caption: 'Cách viết tự nhiên (có lỗi)' },
    { name: 'outbox', lang: 'go', source: '', variants: OUTBOX, caption: 'Outbox + relay' },
    { name: 'consumer', lang: 'go', source: '', variants: CONSUMER, caption: 'Consumer idempotent' },
  ],
  inputs: [
    {
      key: 'pattern',
      label: 'Mẫu',
      type: 'select',
      options: [
        { value: 'compare', label: 'So sánh: dual write rồi outbox' },
        { value: 'dual', label: 'Chỉ dual write: commit DB rồi gửi Kafka' },
        { value: 'outbox', label: 'Chỉ transactional outbox + relay' },
      ],
    },
    {
      key: 'crash',
      label: 'Điểm crash',
      type: 'select',
      options: [
        { value: 'none', label: 'Không có sự cố' },
        { value: 'app', label: 'App sập ngay sau COMMIT' },
        { value: 'broker', label: 'Kafka lỗi lúc gửi' },
        { value: 'relay', label: 'Relay sập sau khi gửi (chỉ outbox)' },
      ],
    },
  ],
  defaults: { pattern: 'compare', crash: 'app' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Order service' },
    { tone: 'hw', label: 'PostgreSQL / lệnh SQL' },
    { tone: 'dns', label: 'Kafka / sự kiện' },
    { tone: 'kernel', label: 'Relay · bản gửi trùng' },
    { tone: 'ok', label: 'Consumer · nhất quán' },
    { tone: 'danger', label: 'Sập · lỗi · mất sự kiện' },
  ],
};

export default lesson;
