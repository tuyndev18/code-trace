import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Slots, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Style = 'orchestration' | 'choreography';
type Fail = 'none' | 'inventory' | 'payment';
type Pt = 'orch' | 'order' | 'inv' | 'pay' | 'user';

interface S {
  order: { text: string; tone: Tone };
  stock: number;
  hold: string;
  pay: { text: string; tone: Tone };
  saga: { text: string; tone: Tone };
  rows: { step: string; svc: string; act: string; res: string; tone: Tone }[];
  hlRow: number;
  msg: null | { key: string; from: Pt; to: Pt; text: string; tone: Tone };
  events: { id: string; text: string; tone: Tone }[];
  processed: { id: string; note: string }[];
  hlProc: number;
  user: { text: string; tone: Tone };
  active: Pt[];
}

const ORCH: CodeFile['variants'] = {
  go: {
    file: 'order_saga.go',
    source: `// order_saga.go: orchestrator điều phối, lưu trạng thái saga vào DB riêng
var steps = []Step{ «steps»
	{Name: "createOrder", Run: "order.create", Undo: "order.cancel"}, «steps»
	{Name: "reserveStock", Run: "inventory.reserve", Undo: "inventory.release"}, «steps»
	{Name: "chargeCard", Run: "payment.charge", Undo: "payment.refund"}, «steps»
}

func RunSaga(ctx context.Context, sagaID string, order Order) error { «run,start»
	var done []Step «run,start»
	for _, step := range steps { «run,start»
		sagaLog.Save(ctx, sagaID, step.Name, "STARTED") «run,start,started»
		res, err := bus.Send(ctx, step.Run, Msg{SagaID: sagaID, Order: order}) // command, chờ reply «run,start,send»
		if err != nil { return err } // kết quả CHƯA RÕ: giữ STARTED, đối soát/retry cùng command ID; không bù vội «run,fail»
		if !res.OK { // từ chối nghiệp vụ xác định, không phải timeout «run,fail»
			sagaLog.Save(ctx, sagaID, step.Name, "FAILED") «run,fail»
			return compensate(ctx, sagaID, order, done) «run,fail»
		} «run»
		sagaLog.Save(ctx, sagaID, step.Name, "DONE") «run,next»
		done = append(done, step) «run,next»
	} «run»
	bus.Send(ctx, "order.confirm", Msg{SagaID: sagaID}) «run,confirm»
	return sagaLog.Save(ctx, sagaID, "saga", "COMPLETED") «run,confirm»
} «run»

func compensate(ctx context.Context, sagaID string, order Order, done []Step) error { «comp»
	for i := len(done) - 1; i >= 0; i-- { // ngược thứ tự «comp,undo»
		sendWithRetry(ctx, done[i].Undo, Msg{SagaID: sagaID, Order: order}) // retry tới khi xong «comp,undo,retry»
		sagaLog.Save(ctx, sagaID, done[i].Name, "COMPENSATED") «comp,retry»
	} «comp»
	return sagaLog.Save(ctx, sagaID, "saga", "ABORTED") «aborted»
}
`,
  },
  node: {
    file: 'order-saga.ts',
    source: `// order-saga.ts: orchestrator điều phối, lưu trạng thái saga vào DB riêng
const steps: Step[] = [ «steps»
  { name: "createOrder",  run: "order.create",      undo: "order.cancel" }, «steps»
  { name: "reserveStock", run: "inventory.reserve", undo: "inventory.release" }, «steps»
  { name: "chargeCard",   run: "payment.charge",    undo: "payment.refund" }, «steps»
];

export async function runSaga(sagaId: string, order: Order) { «run,start»
  const done: Step[] = []; «run,start»
  for (const step of steps) { «run,start»
    await sagaLog.save(sagaId, step.name, "STARTED"); «run,start,started»
    const res = await send(step.run, { sagaId, order });  // command, chờ reply «run,start,send»
    if (!res.ok) { «run,fail»
      await sagaLog.save(sagaId, step.name, "FAILED"); «run,fail»
      return compensate(sagaId, order, done); «run,fail»
    } «run»
    await sagaLog.save(sagaId, step.name, "DONE"); «run,next»
    done.push(step); «run,next»
  } «run»
  await send("order.confirm", { sagaId }); «run,confirm»
  await sagaLog.save(sagaId, "saga", "COMPLETED"); «run,confirm»
} «run»

async function compensate(sagaId: string, order: Order, done: Step[]) { «comp»
  for (const step of done.reverse()) {                   // ngược thứ tự «comp,undo»
    await sendWithRetry(step.undo, { sagaId, order });    // retry tới khi xong «comp,undo,retry»
    await sagaLog.save(sagaId, step.name, "COMPENSATED"); «comp,retry»
  } «comp»
  await sagaLog.save(sagaId, "saga", "ABORTED"); «aborted»
}
`,
  },
  java: {
    file: 'OrderSaga.java',
    source: `// OrderSaga.java: orchestrator điều phối, lưu trạng thái saga vào DB riêng
@Service
@RequiredArgsConstructor
class OrderSaga {
  record Step(String name, String run, String undo) {}
  static final List<Step> STEPS = List.of( «steps»
      new Step("createOrder", "order.create", "order.cancel"), «steps»
      new Step("reserveStock", "inventory.reserve", "inventory.release"), «steps»
      new Step("chargeCard", "payment.charge", "payment.refund")); «steps»

  private final CommandBus bus;
  private final SagaLogRepository sagaLog;

  void run(String sagaId, Order order) { «run,start»
    Deque<Step> done = new ArrayDeque<>(); «run,start»
    for (Step step : STEPS) { «run,start»
      sagaLog.save(sagaId, step.name(), "STARTED"); «run,start,started»
      Reply res = bus.sendAndWait(step.run(), new Cmd(sagaId, order)); // command, chờ reply «run,start,send»
      if (!res.ok()) { «run,fail»
        sagaLog.save(sagaId, step.name(), "FAILED"); «run,fail»
        compensate(sagaId, order, done); return; «run,fail»
      } «run»
      sagaLog.save(sagaId, step.name(), "DONE"); «run,next»
      done.push(step); // push vào đầu deque «run,next»
    } «run»
    bus.send("order.confirm", new Cmd(sagaId, order)); «run,confirm»
    sagaLog.save(sagaId, "saga", "COMPLETED"); «run,confirm»
  } «run»

  void compensate(String sagaId, Order order, Deque<Step> done) { «comp»
    for (Step step : done) { // duyệt từ đầu deque = ngược thứ tự «comp,undo»
      bus.sendWithRetry(step.undo(), new Cmd(sagaId, order)); // Resilience4j Retry: tới khi xong «comp,undo,retry»
      sagaLog.save(sagaId, step.name(), "COMPENSATED"); «comp,retry»
    } «comp»
    sagaLog.save(sagaId, "saga", "ABORTED"); «aborted»
  }
}
`,
  },
  csharp: {
    file: 'OrderSaga.cs',
    source: `// OrderSaga.cs: orchestrator điều phối, lưu trạng thái saga vào DB riêng
public class OrderSaga(ICommandBus bus, ISagaLog sagaLog)
{
    record Step(string Name, string Run, string Undo);
    static readonly Step[] Steps = «steps»
    [ «steps»
        new("createOrder", "order.create", "order.cancel"), «steps»
        new("reserveStock", "inventory.reserve", "inventory.release"), «steps»
        new("chargeCard", "payment.charge", "payment.refund"), «steps»
    ];

    public async Task RunAsync(string sagaId, Order order) «run,start»
    { «run,start»
        var done = new Stack<Step>(); «run,start»
        foreach (var step in Steps) «run,start»
        { «run,start»
            await sagaLog.SaveAsync(sagaId, step.Name, "STARTED"); «run,start,started»
            var res = await bus.SendAsync(step.Run, new { sagaId, order }); // command, chờ reply «run,start,send»
            if (!res.Ok) «run,fail»
            { «run,fail»
                await sagaLog.SaveAsync(sagaId, step.Name, "FAILED"); «run,fail»
                await CompensateAsync(sagaId, order, done); return; «run,fail»
            } «run»
            await sagaLog.SaveAsync(sagaId, step.Name, "DONE"); «run,next»
            done.Push(step); «run,next»
        } «run»
        await bus.SendAsync("order.confirm", new { sagaId }); «run,confirm»
        await sagaLog.SaveAsync(sagaId, "saga", "COMPLETED"); «run,confirm»
    } «run»

    async Task CompensateAsync(string sagaId, Order order, Stack<Step> done) «comp»
    { «comp»
        foreach (var step in done) // Stack: bước làm sau được bù trước «comp,undo»
        { «comp,undo»
            await bus.SendWithRetryAsync(step.Undo, new { sagaId, order }); // Polly: retry tới khi xong «comp,undo,retry»
            await sagaLog.SaveAsync(sagaId, step.Name, "COMPENSATED"); «comp,retry»
        } «comp»
        await sagaLog.SaveAsync(sagaId, "saga", "ABORTED"); «aborted»
    }
}
`,
  },
  rust: {
    file: 'order_saga.rs',
    source: `// order_saga.rs: orchestrator điều phối, lưu trạng thái saga vào DB riêng
const STEPS: [Step; 3] = [ «steps»
    Step { name: "createOrder", run: "order.create", undo: "order.cancel" }, «steps»
    Step { name: "reserveStock", run: "inventory.reserve", undo: "inventory.release" }, «steps»
    Step { name: "chargeCard", run: "payment.charge", undo: "payment.refund" }, «steps»
];

pub async fn run_saga(ctx: &Ctx, saga_id: &str, order: &Order) -> anyhow::Result<()> { «run,start»
    let mut done = Vec::new(); «run,start»
    for step in &STEPS { «run,start»
        ctx.saga_log.save(saga_id, step.name, "STARTED").await?; «run,start,started»
        let res = ctx.bus.send(step.run, Cmd { saga_id, order }).await?; // command, chờ reply «run,start,send»
        if !res.ok { «run,fail»
            ctx.saga_log.save(saga_id, step.name, "FAILED").await?; «run,fail»
            return compensate(ctx, saga_id, order, done).await; «run,fail»
        } «run»
        ctx.saga_log.save(saga_id, step.name, "DONE").await?; «run,next»
        done.push(step); «run,next»
    } «run»
    ctx.bus.send("order.confirm", Cmd { saga_id, order }).await?; «run,confirm»
    ctx.saga_log.save(saga_id, "saga", "COMPLETED").await «run,confirm»
} «run»

async fn compensate(ctx: &Ctx, saga_id: &str, order: &Order, done: Vec<&Step>) -> anyhow::Result<()> { «comp»
    for step in done.iter().rev() { // ngược thứ tự «comp,undo»
        send_with_retry(ctx, step.undo, Cmd { saga_id, order }).await; // retry tới khi xong «comp,undo,retry»
        ctx.saga_log.save(saga_id, step.name, "COMPENSATED").await?; «comp,retry»
    } «comp»
    ctx.saga_log.save(saga_id, "saga", "ABORTED").await «aborted»
}
`,
  },
};

const CHOREO: CodeFile['variants'] = {
  go: {
    file: 'choreography.go',
    source: `// choreography.go: không ai điều phối, mỗi service nghe sự kiện và tự làm bước tiếp
// order-service «all»
bus.On("Checkout", func(e Event) error { «all,checkout»
	if err := createOrder(e, "PENDING"); err != nil { «all,checkout»
		return err «all,checkout»
	} «all,checkout»
	return bus.Publish("OrderCreated", e) «all,checkout»
}) «all,checkout»
// inventory-service «all»
bus.On("OrderCreated", func(e Event) error { «all,reserve»
	if reserve(e) { «all,reserve»
		return bus.Publish("StockReserved", e) «all,reserve»
	} «all,reserve»
	return bus.Publish("OutOfStock", e) «all,reserve»
}) «all,reserve»
bus.On("PaymentFailed", func(e Event) error { «all,release»
	release(e) «all,release»
	return bus.Publish("StockReleased", e) «all,release»
}) «all,release»
// payment-service «all»
bus.On("StockReserved", func(e Event) error { «all,charge»
	if charge(e) { «all,charge»
		return bus.Publish("PaymentDone", e) «all,charge»
	} «all,charge»
	return bus.Publish("PaymentFailed", e) «all,charge»
}) «all,charge»
// order-service «all»
bus.On("PaymentDone", func(e Event) error { return setStatus(e.OrderID, "CONFIRMED") }) «all,done»
bus.On("OutOfStock", func(e Event) error { return setStatus(e.OrderID, "CANCELLED") }) «all,outofstock»
bus.On("StockReleased", func(e Event) error { return setStatus(e.OrderID, "CANCELLED") }) «all,released»
`,
  },
  node: {
    file: 'choreography.ts',
    source: `// choreography.ts: không ai điều phối, mỗi service nghe sự kiện và tự làm bước tiếp
// order-service «all»
on("Checkout",      (e) => createOrder(e, "PENDING").then(() => publish("OrderCreated", e))); «all,checkout»
// inventory-service «all»
on("OrderCreated",  async (e) => (await reserve(e)) ? publish("StockReserved", e) «all,reserve»
                                                    : publish("OutOfStock", e)); «all,reserve»
on("PaymentFailed", (e) => release(e).then(() => publish("StockReleased", e))); «all,release»
// payment-service «all»
on("StockReserved", async (e) => (await charge(e)) ? publish("PaymentDone", e) «all,charge»
                                                   : publish("PaymentFailed", e)); «all,charge»
// order-service «all»
on("PaymentDone",   (e) => setStatus(e.orderId, "CONFIRMED")); «all,done»
on("OutOfStock",    (e) => setStatus(e.orderId, "CANCELLED")); «all,outofstock»
on("StockReleased", (e) => setStatus(e.orderId, "CANCELLED")); «all,released»
`,
  },
  java: {
    file: 'SagaListeners.java',
    source: `// SagaListeners.java: không ai điều phối, mỗi service nghe sự kiện và tự làm bước tiếp
// (spring-kafka; trong thực tế mỗi khối nằm trong service của nó)
// order-service «all»
@KafkaListener(topics = "Checkout") «all,checkout»
void onCheckout(OrderEvent e) { orders.create(e, "PENDING"); kafka.send("OrderCreated", e); } «all,checkout»
// inventory-service «all»
@KafkaListener(topics = "OrderCreated") «all,reserve»
void onOrderCreated(OrderEvent e) { kafka.send(stock.reserve(e) ? "StockReserved" : "OutOfStock", e); } «all,reserve»
@KafkaListener(topics = "PaymentFailed") «all,release»
void onPaymentFailed(OrderEvent e) { stock.release(e); kafka.send("StockReleased", e); } «all,release»
// payment-service «all»
@KafkaListener(topics = "StockReserved") «all,charge»
void onStockReserved(OrderEvent e) { kafka.send(payments.charge(e) ? "PaymentDone" : "PaymentFailed", e); } «all,charge»
// order-service «all»
@KafkaListener(topics = "PaymentDone") «all,done»
void onPaymentDone(OrderEvent e) { orders.setStatus(e.orderId(), "CONFIRMED"); } «all,done»
@KafkaListener(topics = "OutOfStock") «all,outofstock»
void onOutOfStock(OrderEvent e) { orders.setStatus(e.orderId(), "CANCELLED"); } «all,outofstock»
@KafkaListener(topics = "StockReleased") «all,released»
void onStockReleased(OrderEvent e) { orders.setStatus(e.orderId(), "CANCELLED"); } «all,released»
`,
  },
  csharp: {
    file: 'Choreography.cs',
    source: `// Choreography.cs: không ai điều phối, mỗi service nghe sự kiện và tự làm bước tiếp
// (bus bọc consumer/producer Confluent.Kafka; trong thực tế mỗi khối nằm trong service của nó)
// order-service «all»
bus.On("Checkout", async e => { await orders.CreateAsync(e, "PENDING"); await bus.PublishAsync("OrderCreated", e); }); «all,checkout»
// inventory-service «all»
bus.On("OrderCreated", async e => «all,reserve»
    await bus.PublishAsync(await stock.ReserveAsync(e) ? "StockReserved" : "OutOfStock", e)); «all,reserve»
bus.On("PaymentFailed", async e => { await stock.ReleaseAsync(e); await bus.PublishAsync("StockReleased", e); }); «all,release»
// payment-service «all»
bus.On("StockReserved", async e => «all,charge»
    await bus.PublishAsync(await payments.ChargeAsync(e) ? "PaymentDone" : "PaymentFailed", e)); «all,charge»
// order-service «all»
bus.On("PaymentDone", e => orders.SetStatusAsync(e.OrderId, "CONFIRMED")); «all,done»
bus.On("OutOfStock", e => orders.SetStatusAsync(e.OrderId, "CANCELLED")); «all,outofstock»
bus.On("StockReleased", e => orders.SetStatusAsync(e.OrderId, "CANCELLED")); «all,released»
`,
  },
  rust: {
    file: 'choreography.rs',
    source: `// choreography.rs: không ai điều phối, mỗi service nghe sự kiện và tự làm bước tiếp
// order-service «all»
bus.on("Checkout", |e| async move { «all,checkout»
    create_order(&e, "PENDING").await?; «all,checkout»
    bus.publish("OrderCreated", &e).await «all,checkout»
}); «all,checkout»
// inventory-service «all»
bus.on("OrderCreated", |e| async move { «all,reserve»
    let topic = if reserve(&e).await? { "StockReserved" } else { "OutOfStock" }; «all,reserve»
    bus.publish(topic, &e).await «all,reserve»
}); «all,reserve»
bus.on("PaymentFailed", |e| async move { «all,release»
    release(&e).await?; «all,release»
    bus.publish("StockReleased", &e).await «all,release»
}); «all,release»
// payment-service «all»
bus.on("StockReserved", |e| async move { «all,charge»
    let topic = if charge(&e).await? { "PaymentDone" } else { "PaymentFailed" }; «all,charge»
    bus.publish(topic, &e).await «all,charge»
}); «all,charge»
// order-service «all»
bus.on("PaymentDone", |e| async move { set_status(&e.order_id, "CONFIRMED").await }); «all,done»
bus.on("OutOfStock", |e| async move { set_status(&e.order_id, "CANCELLED").await }); «all,outofstock»
bus.on("StockReleased", |e| async move { set_status(&e.order_id, "CANCELLED").await }); «all,released»
`,
  },
};

const INV: CodeFile['variants'] = {
  go: {
    file: 'inventory.go',
    source: `// inventory.go: handler idempotent + local transaction + outbox (pgx)
func OnReserve(ctx context.Context, msg Msg) error { «reserve»
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error { «reserve»
		tag, err := tx.Exec(ctx, "INSERT INTO processed(msg_id) VALUES ($1) ON CONFLICT DO NOTHING", msg.ID) «reserve,dedup1»
		if err != nil || tag.RowsAffected() == 0 { «reserve,dedup1»
			return err // đã xử lý message này: bỏ qua «reserve,dedup1»
		} «reserve»
		tag, err = tx.Exec(ctx, "UPDATE stock SET qty = qty - 1 WHERE sku = $1 AND qty >= 1", msg.SKU) «reserve»
		if err != nil { «reserve»
			return err «reserve»
		} «reserve»
		event := "OutOfStock" «reserve»
		if tag.RowsAffected() == 1 { «reserve»
			event = "StockReserved" «reserve»
		} «reserve»
		return outbox(ctx, tx, event, msg.SagaID) «reserve»
	}) «reserve»
}

func OnRelease(ctx context.Context, msg Msg) error { // compensation «release»
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error { «release»
		tag, err := tx.Exec(ctx, "INSERT INTO processed(msg_id) VALUES ($1) ON CONFLICT DO NOTHING", msg.ID) «release,dedup2»
		if err != nil || tag.RowsAffected() == 0 { «release,dedup2»
			return err // chạy lại lần 2: không cộng kho nữa «release,dedup2»
		} «release»
		if _, err := tx.Exec(ctx, "UPDATE stock SET qty = qty + 1 WHERE sku = $1", msg.SKU); err != nil { «release»
			return err «release»
		} «release»
		return outbox(ctx, tx, "StockReleased", msg.SagaID) «release»
	}) «release»
}
`,
  },
  node: {
    file: 'inventory.ts',
    source: `// inventory.ts: handler idempotent + local transaction + outbox (pg-promise)
async function onReserve(msg: SagaMsg) { «reserve»
  await db.tx(async (tx) => { «reserve»
    const fresh = await tx.result( «reserve,dedup1»
      "INSERT INTO processed(msg_id) VALUES ($1) ON CONFLICT DO NOTHING", [msg.id]); «reserve,dedup1»
    if (fresh.rowCount === 0) return;          // đã xử lý message này: bỏ qua «reserve,dedup1»
    const r = await tx.result( «reserve»
      "UPDATE stock SET qty = qty - 1 WHERE sku = $1 AND qty >= 1", [msg.sku]); «reserve»
    await outbox(tx, r.rowCount ? "StockReserved" : "OutOfStock", msg.sagaId); «reserve»
  }); «reserve»
} «reserve»

async function onRelease(msg: SagaMsg) {      // compensation «release»
  await db.tx(async (tx) => { «release»
    const fresh = await tx.result( «release,dedup2»
      "INSERT INTO processed(msg_id) VALUES ($1) ON CONFLICT DO NOTHING", [msg.id]); «release,dedup2»
    if (fresh.rowCount === 0) return;          // chạy lại lần 2: không cộng kho nữa «release,dedup2»
    await tx.none("UPDATE stock SET qty = qty + 1 WHERE sku = $1", [msg.sku]); «release»
    await outbox(tx, "StockReleased", msg.sagaId); «release»
  }); «release»
} «release»
`,
  },
  java: {
    file: 'InventoryHandler.java',
    source: `// InventoryHandler.java: handler idempotent + local transaction + outbox
@Component
@RequiredArgsConstructor
class InventoryHandler {
  private final JdbcTemplate jdbc;
  private final Outbox outbox;

  @Transactional «reserve»
  @KafkaListener(topics = "inventory.reserve") «reserve»
  public void onReserve(SagaMsg msg) { «reserve»
    int fresh = jdbc.update("INSERT INTO processed(msg_id) VALUES (?) ON CONFLICT DO NOTHING", msg.id()); «reserve,dedup1»
    if (fresh == 0) return; // đã xử lý message này: bỏ qua «reserve,dedup1»
    int r = jdbc.update("UPDATE stock SET qty = qty - 1 WHERE sku = ? AND qty >= 1", msg.sku()); «reserve»
    outbox.add(r == 1 ? "StockReserved" : "OutOfStock", msg.sagaId()); // cùng transaction «reserve»
  } «reserve»

  @Transactional «release»
  @KafkaListener(topics = "inventory.release") «release»
  public void onRelease(SagaMsg msg) { // compensation «release»
    int fresh = jdbc.update("INSERT INTO processed(msg_id) VALUES (?) ON CONFLICT DO NOTHING", msg.id()); «release,dedup2»
    if (fresh == 0) return; // chạy lại lần 2: không cộng kho nữa «release,dedup2»
    jdbc.update("UPDATE stock SET qty = qty + 1 WHERE sku = ?", msg.sku()); «release»
    outbox.add("StockReleased", msg.sagaId()); «release»
  } «release»
}
`,
  },
  csharp: {
    file: 'InventoryHandler.cs',
    source: `// InventoryHandler.cs: handler idempotent + local transaction + outbox (Npgsql + Dapper)
public class InventoryHandler(NpgsqlDataSource db, Outbox outbox)
{
    public async Task OnReserve(SagaMsg msg) «reserve»
    { «reserve»
        await using var conn = await db.OpenConnectionAsync(); «reserve»
        await using var tx = await conn.BeginTransactionAsync(); «reserve»
        var fresh = await conn.ExecuteAsync("INSERT INTO processed(msg_id) VALUES (@Id) ON CONFLICT DO NOTHING", new { msg.Id }, tx); «reserve,dedup1»
        if (fresh == 0) return; // đã xử lý message này: bỏ qua «reserve,dedup1»
        var r = await conn.ExecuteAsync("UPDATE stock SET qty = qty - 1 WHERE sku = @Sku AND qty >= 1", new { msg.Sku }, tx); «reserve»
        await outbox.AddAsync(conn, tx, r == 1 ? "StockReserved" : "OutOfStock", msg.SagaId); «reserve»
        await tx.CommitAsync(); «reserve»
    } «reserve»

    public async Task OnRelease(SagaMsg msg) // compensation «release»
    { «release»
        await using var conn = await db.OpenConnectionAsync(); «release»
        await using var tx = await conn.BeginTransactionAsync(); «release»
        var fresh = await conn.ExecuteAsync("INSERT INTO processed(msg_id) VALUES (@Id) ON CONFLICT DO NOTHING", new { msg.Id }, tx); «release,dedup2»
        if (fresh == 0) return; // chạy lại lần 2: không cộng kho nữa «release,dedup2»
        await conn.ExecuteAsync("UPDATE stock SET qty = qty + 1 WHERE sku = @Sku", new { msg.Sku }, tx); «release»
        await outbox.AddAsync(conn, tx, "StockReleased", msg.SagaId); «release»
        await tx.CommitAsync(); «release»
    } «release»
}
`,
  },
  rust: {
    file: 'inventory.rs',
    source: `// inventory.rs: handler idempotent + local transaction + outbox (sqlx)
pub async fn on_reserve(db: &PgPool, msg: &SagaMsg) -> sqlx::Result<()> { «reserve»
    let mut tx = db.begin().await?; «reserve»
    let fresh = sqlx::query("INSERT INTO processed(msg_id) VALUES ($1) ON CONFLICT DO NOTHING") «reserve,dedup1»
        .bind(&msg.id).execute(&mut *tx).await?.rows_affected(); «reserve,dedup1»
    if fresh == 0 { return Ok(()); } // đã xử lý message này: bỏ qua «reserve,dedup1»
    let r = sqlx::query("UPDATE stock SET qty = qty - 1 WHERE sku = $1 AND qty >= 1") «reserve»
        .bind(&msg.sku).execute(&mut *tx).await?.rows_affected(); «reserve»
    outbox(&mut tx, if r == 1 { "StockReserved" } else { "OutOfStock" }, &msg.saga_id).await?; «reserve»
    tx.commit().await «reserve»
} «reserve»

pub async fn on_release(db: &PgPool, msg: &SagaMsg) -> sqlx::Result<()> { // compensation «release»
    let mut tx = db.begin().await?; «release»
    let fresh = sqlx::query("INSERT INTO processed(msg_id) VALUES ($1) ON CONFLICT DO NOTHING") «release,dedup2»
        .bind(&msg.id).execute(&mut *tx).await?.rows_affected(); «release,dedup2»
    if fresh == 0 { return Ok(()); } // chạy lại lần 2: không cộng kho nữa «release,dedup2»
    sqlx::query("UPDATE stock SET qty = qty + 1 WHERE sku = $1").bind(&msg.sku).execute(&mut *tx).await?; «release»
    outbox(&mut tx, "StockReleased", &msg.saga_id).await?; «release»
    tx.commit().await «release»
} «release»
`,
  },
};

const PT: Record<Pt, [number, number]> = {
  orch: [480, 124],
  order: [160, 196],
  inv: [480, 196],
  pay: [800, 196],
  user: [790, 338],
};

function build(inputs: Record<string, unknown>) {
  const style: Style = inputs.style === 'choreography' ? 'choreography' : 'orchestration';
  const fail: Fail = inputs.fail === 'none' || inputs.fail === 'inventory' ? (inputs.fail as Fail) : 'payment';
  const orch = style === 'orchestration';
  const startStock = fail === 'inventory' ? 0 : 5;

  const r = recorder<S>({
    order: { text: '(chưa có)', tone: 'muted' },
    stock: startStock,
    hold: '',
    pay: { text: '(chưa có)', tone: 'muted' },
    saga: { text: 'chưa bắt đầu', tone: 'muted' },
    rows: [],
    hlRow: -1,
    msg: null,
    events: [],
    processed: [],
    hlProc: -1,
    user: { text: 'bấm "Đặt hàng"', tone: 'app' },
    active: [],
  });
  const s = r.state;
  let evN = 0;
  const row = (step: string, svc: string, act: string, res: string, tone: Tone) => {
    s.rows.push({ step, svc, act, res, tone });
    s.hlRow = s.rows.length - 1;
  };
  /** Gửi message: orchestration thì đi giữa orchestrator và service; choreography thì qua topic. */
  const send = (key: string, from: Pt, to: Pt, text: string, tone: Tone) => {
    s.msg = { key, from, to, text, tone };
    s.active = [from, to];
  };
  const publish = (from: Pt, text: string, tone: Tone) => {
    s.events.push({ id: `e${evN++}`, text, tone });
    s.msg = { key: `ev-${text}`, from, to: 'orch', text, tone };
    s.active = [from];
  };
  const proc = (id: string, note: string) => {
    s.processed.push({ id, note });
    s.hlProc = s.processed.length - 1;
  };

  const code = {
    start: orch ? 'order-saga:@start' : 'choreography:@checkout',
    reserve: 'inventory:@reserve',
    dupCheck: (which: 'reserve' | 'release') =>
      which === 'reserve'
        ? 'inventory:@dedup1'
        : 'inventory:@dedup2',
    release: 'inventory:@release',
    orchFail: 'order-saga:@fail',
    orchComp: 'order-saga:@comp',
    orchNext: 'order-saga:@next',
  };

  /* ---------- Mở đầu ---------- */
  r.step({
    title: 'Một đơn hàng, ba service, ba database',
    note: (
      <>
        <p>
          User đặt mua 1 tai nghe giá 450.000đ. Hệ thống chia thành ba service, <b>mỗi service có database riêng</b>: <b>order</b> (đơn hàng),{' '}
          <b>inventory</b> (kho), <b>payment</b> (thanh toán). Ta muốn: tạo đơn, trừ kho, trừ tiền. Hoặc cả ba thành công, hoặc như chưa có
          gì xảy ra.
        </p>
        <p>
          Trong một database, việc này chỉ là một transaction <code>BEGIN … COMMIT</code>. Nhưng không có transaction nào trải qua ba database
          của ba service. <b>Saga</b> thay một transaction lớn bằng chuỗi <b>transaction cục bộ</b>, mỗi bước có một{' '}
          <b>compensation</b> (hành động bù) để huỷ tác dụng nếu bước sau thất bại.
        </p>
        <p>
          Kiểu điều phối đang xem: <b>{orch ? 'Orchestration' : 'Choreography'}</b>.{' '}
          {orch
            ? 'Một orchestrator ra lệnh cho từng service và ghi lại saga đang ở đâu.'
            : 'Không có ai chỉ huy: các service phát và nghe sự kiện trên một topic Kafka.'}
        </p>
      </>
    ),
    code: orch ? 'order-saga:@steps' : 'choreography:@all',
    log: log.app(`POST /checkout {sku: A, qty: 1, total: 450000} · ${style}`),
  });

  /* ---------- T1: tạo đơn ---------- */
  if (orch) {
    r.step(
      {
        title: 'T1: orchestrator ra lệnh order.create',
        note: (
          <p>
            Orchestrator tạo <code>sagaId = s-77</code>, ghi vào saga log <code>createOrder STARTED</code> rồi gửi command tới order-service. Saga
            log được lưu bền (DB của orchestrator): nếu orchestrator restart giữa chừng, nó đọc log và chạy tiếp từ đúng chỗ.
          </p>
        ),
        code: code.start,
        log: log.net('order-saga → order: create (sagaId=s-77)'),
      },
      () => {
        s.saga = { text: 's-77 · đang chạy', tone: 'app' };
        send('c-create', 'orch', 'order', 'create', 'app');
        s.user = { text: 'đang xử lý…', tone: 'app' };
      },
    );
  }
  r.step(
    {
      title: 'Order service: tạo đơn PENDING (transaction cục bộ)',
      note: (
        <>
          <p>
            Order service chạy một transaction trong DB của nó: <code>INSERT orders (#1042, status = PENDING)</code>. Đơn ở trạng thái{' '}
            <b>PENDING</b> chứ chưa CONFIRMED, vì các bước sau chưa xong. Trạng thái trung gian này là đặc trưng của saga.
          </p>
          <p className="muted">
            Ghi đơn và phát sự kiện/reply cùng một transaction nhờ <a href="#/lesson/transactional-outbox">transactional outbox</a>, để không
            có cảnh ghi DB xong mà message bị mất.
          </p>
        </>
      ),
      code: orch ? code.orchNext : 'choreography:@checkout',
      log: [log.os('order-db: INSERT orders #1042 PENDING'), log.net(orch ? 'order → order-saga: OK' : 'publish OrderCreated')],
    },
    () => {
      s.order = { text: '#1042 PENDING', tone: 'kernel' };
      row('T1', 'order', 'tạo đơn', 'PENDING ✓', 'ok');
      if (orch) send('r-create', 'order', 'orch', 'OK', 'ok');
      else publish('order', 'OrderCreated', 'app');
      s.active = ['order'];
    },
  );

  r.step(
    {
      title: 'Trả lời user ngay: 202 Accepted, đơn đang xử lý',
      note: (
        <>
          <p>
            Saga có thể mất vài trăm ms tới vài phút (cổng thanh toán chậm, service đang retry). Không nên giữ HTTP request chờ hết. API trả{' '}
            <code>202 Accepted</code> kèm <code>orderId = 1042</code> và trạng thái <b>PENDING</b>; app hiển thị "đang xử lý" rồi poll{' '}
            <code>GET /orders/1042</code> hoặc nhận push qua WebSocket khi có kết quả.
          </p>
          <p className="muted">
            Đây là hệ quả trực tiếp của việc bỏ transaction phân tán: kết quả cuối cùng đến <b>sau</b>, giao diện phải được thiết kế cho điều đó.
          </p>
        </>
      ),
      log: log.net('HTTP 202 {orderId: 1042, status: "PENDING"}'),
    },
    () => {
      s.msg = { key: 'http-202', from: 'order', to: 'user', text: '202 PENDING', tone: 'app' };
      s.active = ['user'];
      s.user = { text: 'Đơn #1042 đang xử lý…', tone: 'kernel' };
    },
  );

  /* ---------- T2: giữ kho ---------- */
  if (orch)
    r.step(
      {
        title: 'T2: orchestrator ra lệnh inventory.reserve',
        note: (
          <p>
            Bước 1 xong, orchestrator ghi <code>createOrder DONE</code>, thêm nó vào danh sách bước đã hoàn thành (để biết cần bù gì nếu có
            sự cố), rồi gửi command <code>reserve</code> tới inventory.
          </p>
        ),
        code: 'order-saga:@next,@send',
        log: log.net('order-saga → inventory: reserve sku A × 1'),
      },
      () => send('c-reserve', 'orch', 'inv', 'reserve', 'app'),
    );

  if (fail === 'inventory') {
    r.step(
      {
        title: 'Inventory: hết hàng, bước T2 thất bại',
        note: (
          <>
            <p>
              Inventory chạy transaction: <code>UPDATE stock SET qty = qty - 1 WHERE qty &gt;= 1</code> không khớp dòng nào vì kho còn 0. Không
              có gì thay đổi trong DB của inventory. Nó trả lời <b>OutOfStock</b>.
            </p>
            <p>
              Bước đầu tiên thất bại thì không cần bù gì cho chính nó (nó chưa làm gì). Chỉ cần bù các bước <b>trước</b> nó: ở đây là T1.
            </p>
          </>
        ),
        code: orch ? code.reserve : 'choreography:@reserve',
        log: [log.os('inventory-db: qty=0, 0 rows updated'), log.warn(orch ? 'inventory → order-saga: OutOfStock' : 'publish OutOfStock')],
      },
      () => {
        proc('m-reserve', 'reserve #1042 → hết hàng');
        row('T2', 'inventory', 'giữ 1 sản phẩm', 'hết hàng ✗', 'danger');
        if (orch) send('r-reserve', 'inv', 'orch', 'OutOfStock', 'danger');
        else publish('inv', 'OutOfStock', 'danger');
        s.active = ['inv'];
      },
    );
  } else {
    r.step(
      {
        title: 'Inventory: giữ 1 sản phẩm, kho 5 → 4',
        note: (
          <>
            <p>
              Inventory chạy một transaction cục bộ gồm ba việc: ghi <code>msg_id</code> vào bảng <code>processed</code>, trừ kho{' '}
              <code>qty = qty - 1 WHERE qty &gt;= 1</code>, và ghi sự kiện vào outbox. Kho còn <b>4</b>, đơn #1042 đang giữ 1 cái.
            </p>
            <p>
              Bảng <code>processed</code> (góc phải dưới) là chìa khoá cho <b>idempotency</b>: message có thể được giao hơn một lần (at-least-once),
              ta sẽ thấy nó cứu mình ở bước sau.
            </p>
          </>
        ),
        code: orch ? code.reserve : 'choreography:@reserve',
        log: [log.os('inventory-db: qty 5 → 4, processed += m-reserve'), log.net(orch ? 'inventory → order-saga: Reserved' : 'publish StockReserved')],
      },
      () => {
        s.stock = startStock - 1;
        s.hold = '#1042 giữ 1';
        proc('m-reserve', 'reserve #1042');
        row('T2', 'inventory', 'giữ 1 sản phẩm', 'kho 5→4 ✓', 'ok');
        if (orch) send('r-reserve', 'inv', 'orch', 'Reserved', 'ok');
        else publish('inv', 'StockReserved', 'app');
        s.active = ['inv'];
      },
    );

    /* ---------- T3: thanh toán ---------- */
    if (orch)
      r.step(
        {
          title: 'T3: orchestrator ra lệnh payment.charge',
          note: (
            <p>
              Orchestrator ghi <code>reserveStock DONE</code> và gửi <code>charge 450.000đ</code> tới payment. Danh sách đã hoàn thành giờ là{' '}
              [createOrder, reserveStock].
            </p>
          ),
          code: 'order-saga:@next,@send',
          log: log.net('order-saga → payment: charge 450000'),
        },
        () => send('c-charge', 'orch', 'pay', 'charge', 'app'),
      );

    if (fail === 'payment') {
      r.step(
        {
          title: 'Payment: thẻ bị từ chối, bước T3 thất bại',
          note: (
            <>
              <p>
                Ngân hàng từ chối thẻ (không đủ số dư). Payment ghi <code>#1042 DECLINED</code> trong DB của nó và trả lời <b>PaymentFailed</b>.
                Lúc này hệ thống đang <b>lệch</b>: đơn PENDING, kho đã bị trừ 1, nhưng không có tiền. Phải dọn lại.
              </p>
              <p className="muted">
                Đây là lỗi <b>nghiệp vụ</b>, không phải lỗi tạm thời: retry cũng vô ích. Lỗi tạm thời (timeout, 503) thì retry bước đó trước, chỉ
                bù khi chắc chắn bước đó không thể thành công.
              </p>
            </>
          ),
          code: orch ? code.orchFail : 'choreography:@charge',
          log: [log.os('payment-db: #1042 DECLINED'), log.warn(orch ? 'payment → order-saga: PaymentFailed' : 'publish PaymentFailed')],
        },
        () => {
          s.pay = { text: '#1042 DECLINED', tone: 'danger' };
          row('T3', 'payment', 'trừ 450.000đ', 'thẻ bị từ chối ✗', 'danger');
          if (orch) send('r-charge', 'pay', 'orch', 'PaymentFailed', 'danger');
          else publish('pay', 'PaymentFailed', 'danger');
          s.active = ['pay'];
        },
      );
    } else {
      r.step(
        {
          title: 'Payment: trừ tiền thành công',
          note: (
            <p>
              Payment gọi cổng thanh toán, trừ 450.000đ, ghi <code>#1042 CHARGED</code>. Lời gọi cổng thanh toán mang idempotency key ={' '}
              <code>sagaId</code>, để dù payment có bị gọi lại cũng không trừ tiền hai lần.
            </p>
          ),
          code: orch ? 'order-saga:@send' : 'choreography:@charge',
          log: [log.os('payment-db: #1042 CHARGED 450000'), log.net(orch ? 'payment → order-saga: Charged' : 'publish PaymentDone')],
        },
        () => {
          s.pay = { text: '#1042 CHARGED 450k', tone: 'ok' };
          row('T3', 'payment', 'trừ 450.000đ', 'CHARGED ✓', 'ok');
          if (orch) send('r-charge', 'pay', 'orch', 'Charged', 'ok');
          else publish('pay', 'PaymentDone', 'ok');
          s.active = ['pay'];
        },
      );
    }
  }

  /* ---------- Kết thúc: thành công ---------- */
  if (fail === 'none') {
    r.step(
      {
        title: 'Xác nhận đơn: CONFIRMED',
        note: (
          <p>
            {orch
              ? 'Mọi bước DONE. Orchestrator gửi order.confirm, order-service chuyển đơn sang CONFIRMED, saga log ghi COMPLETED.'
              : 'Order-service nghe PaymentDone và chuyển đơn sang CONFIRMED. Không có chỗ nào ghi "saga đã xong": trạng thái đơn chính là kết quả.'}{' '}
            User nhận "Đặt hàng thành công".
          </p>
        ),
        code: orch ? 'order-saga:@confirm' : 'choreography:@done',
        log: log.ok('order #1042 CONFIRMED'),
      },
      () => {
        s.order = { text: '#1042 CONFIRMED', tone: 'ok' };
        s.hold = '#1042 đã bán';
        row('T4', 'order', 'xác nhận đơn', 'CONFIRMED ✓', 'ok');
        s.saga = { text: 's-77 · COMPLETED', tone: 'ok' };
        if (orch) send('c-confirm', 'orch', 'order', 'confirm', 'app');
        else s.msg = { key: 'ev-PaymentDone', from: 'orch', to: 'order', text: 'PaymentDone', tone: 'ok' };
        s.active = ['order'];
        s.user = { text: 'Đặt hàng thành công ✓', tone: 'ok' };
      },
    );
    r.step(
      {
        title: 'Message bị giao lại: idempotency chặn trừ kho lần 2',
        note: (
          <>
            <p>
              Broker giao lại message <code>reserve</code> (consumer chết trước khi kịp ack, hoặc mạng chập chờn). Đây là chuyện bình thường với
              at-least-once delivery.
            </p>
            <p>
              Inventory thử <code>INSERT INTO processed</code> nhưng <code>m-reserve</code> đã có, số dòng được INSERT = 0, nên bỏ qua. Kho vẫn
              là {startStock - 1}. Không có bảng này, kho sẽ bị trừ hai lần cho một đơn.
            </p>
          </>
        ),
        code: code.dupCheck('reserve'),
        log: [log.warn('redelivery: m-reserve'), log.ok('inventory: đã xử lý, skip')],
      },
      () => {
        send('dup', orch ? 'orch' : 'orch', 'inv', 'reserve (lặp)', 'kernel');
        s.hlProc = s.processed.findIndex((p) => p.id === 'm-reserve');
        s.active = ['inv'];
      },
    );
  }

  /* ---------- Bù khi lỗi ---------- */
  if (fail !== 'none') {
    const failedAt = fail === 'payment' ? 'T3' : 'T2';
    if (orch) {
      r.step(
        {
          title: `Orchestrator bắt đầu bù, ngược thứ tự`,
          note: (
            <>
              <p>
                {failedAt} thất bại. Orchestrator ghi <code>FAILED</code> rồi gọi <code>compensate</code> với các bước đã hoàn thành theo{' '}
                <b>thứ tự ngược</b>: {fail === 'payment' ? 'reserveStock trước, rồi createOrder' : 'chỉ có createOrder'}.
              </p>
              <p>
                Vì sao ngược? Bước sau thường phụ thuộc bước trước (đã giữ hàng cho <i>đơn này</i>). Huỷ từ cuối về đầu giống như "rollback" từng
                lớp, không để lại trạng thái lạc (vd đơn đã huỷ nhưng hàng vẫn bị giữ cho nó).
              </p>
            </>
          ),
          code: code.orchFail,
          log: log.warn(`saga s-77: ${failedAt} FAILED → compensate`),
        },
        () => {
          s.saga = { text: 's-77 · đang bù', tone: 'danger' };
          s.msg = null;
          s.active = ['orch'];
        },
      );
    }

    if (fail === 'payment') {
      if (orch)
        r.step(
          {
            title: 'C2: lệnh inventory.release',
            note: (
              <p>
                Compensation của reserveStock là <code>release</code>: trả lại 1 sản phẩm vào kho. Lệnh bù được gửi bằng{' '}
                <code>sendWithRetry</code>: compensation <b>không được phép thất bại vĩnh viễn</b>, nó phải được retry tới khi thành công (nếu
                thật sự không được thì báo người xử lý tay).
              </p>
            ),
            code: 'order-saga:@undo',
            log: log.net('order-saga → inventory: release (sagaId=s-77)'),
          },
          () => send('c-release', 'orch', 'inv', 'release', 'kernel'),
        );
      r.step(
        {
          title: 'Inventory: trả hàng về kho, 4 → 5',
          note: (
            <>
              <p>
                {orch
                  ? 'Inventory nhận lệnh release'
                  : 'Inventory đang nghe PaymentFailed: nó biết đơn này không trả tiền được'}
                , chạy transaction cục bộ: ghi <code>m-release</code> vào <code>processed</code>, <code>qty = qty + 1</code>. Kho về lại{' '}
                <b>5</b>.
              </p>
              <p className="muted">
                Compensation không phải "xoá như chưa từng có": nó là một hành động nghiệp vụ mới, ngược nghĩa. Giống hoàn tiền là một giao dịch
                mới chứ không phải xoá giao dịch trừ tiền.
              </p>
            </>
          ),
          code: orch ? code.release : 'choreography:@release',
          log: [log.os('inventory-db: qty 4 → 5, processed += m-release'), log.net(orch ? 'inventory → order-saga: Released' : 'publish StockReleased')],
        },
        () => {
          s.stock = startStock;
          s.hold = '';
          proc('m-release', 'release #1042');
          row('C2', 'inventory', 'trả hàng về kho', 'kho 4→5 ✓', 'kernel');
          if (orch) send('r-release', 'inv', 'orch', 'Released', 'ok');
          else publish('inv', 'StockReleased', 'kernel');
          s.active = ['inv'];
        },
      );
      r.step(
        {
          title: 'Lệnh bù bị gửi lại: idempotency cứu kho',
          note: (
            <>
              <p>
                {orch
                  ? 'Reply "Released" đến chậm, orchestrator timeout và gửi lại release.'
                  : 'Consumer của inventory chết ngay sau khi xử lý nhưng trước khi commit offset, Kafka giao lại PaymentFailed.'}{' '}
                Nếu inventory cộng kho lần nữa, kho thành <b>6</b>: tự nhiên có thêm một tai nghe không tồn tại.
              </p>
              <p>
                Nhờ bảng <code>processed</code>, lần chạy thứ hai thấy <code>m-release</code> đã có và bỏ qua. Mọi bước và mọi compensation của
                saga đều phải <b>idempotent</b>, vì retry là cách duy nhất để chắc chắn chúng chạy xong.
              </p>
            </>
          ),
          code: code.dupCheck('release'),
          log: [log.warn('redelivery: m-release'), log.ok('inventory: đã xử lý, skip (kho vẫn 5)')],
        },
        () => {
          send('dup', 'orch', 'inv', orch ? 'release (lặp)' : 'PaymentFailed (lặp)', 'kernel');
          s.hlProc = s.processed.findIndex((p) => p.id === 'm-release');
          s.active = ['inv'];
        },
      );
    }

    if (fail === 'inventory') {
      r.step(
        {
          title: 'Message bị giao lại: không xử lý lần hai',
          note: (
            <p>
              {orch ? 'Lệnh reserve bị giao lại' : 'Sự kiện OrderCreated bị giao lại'} (at-least-once). Inventory thấy <code>m-reserve</code> đã có
              trong <code>processed</code> nên bỏ qua, không phát thêm OutOfStock thứ hai. Mọi handler trong saga đều phải chịu được message lặp.
            </p>
          ),
          code: code.dupCheck('reserve'),
          log: [log.warn('redelivery: m-reserve'), log.ok('inventory: đã xử lý, skip')],
        },
        () => {
          send('dup', 'orch', 'inv', orch ? 'reserve (lặp)' : 'OrderCreated (lặp)', 'kernel');
          s.hlProc = 0;
          s.active = ['inv'];
        },
      );
    }

    if (orch)
      r.step(
        {
          title: 'C1: lệnh order.cancel',
          note: (
            <p>
              Bù tiếp bước đầu tiên: huỷ đơn. Orchestrator ghi <code>reserveStock COMPENSATED</code>
              {fail === 'inventory' ? ' (không có: T2 chưa làm gì)' : ''} và gửi <code>cancel</code> tới order-service.
            </p>
          ),
          code: 'order-saga:@retry',
          log: log.net('order-saga → order: cancel #1042'),
        },
        () => send('c-cancel', 'orch', 'order', 'cancel', 'kernel'),
      );
    r.step(
      {
        title: 'Order: đơn chuyển sang CANCELLED',
        note: (
          <>
            <p>
              {orch
                ? 'Order-service đổi trạng thái đơn sang CANCELLED. Orchestrator ghi createOrder COMPENSATED và saga ABORTED.'
                : `Order-service nghe ${fail === 'payment' ? 'StockReleased' : 'OutOfStock'} và đổi đơn sang CANCELLED.`}{' '}
              Đơn không bị xoá: nó vẫn ở đó với trạng thái CANCELLED, để user và bộ phận CSKH thấy chuyện gì đã xảy ra.
            </p>
            <p>
              User nhận thông báo "{fail === 'payment' ? 'Thanh toán thất bại, đơn đã huỷ' : 'Sản phẩm đã hết hàng'}". Hệ thống trở về trạng thái
              nhất quán: kho {startStock}, không tiền nào bị trừ, đơn đã huỷ.
            </p>
          </>
        ),
        code: orch ? 'order-saga:@aborted' : fail === 'payment' ? 'choreography:@released' : 'choreography:@outofstock',
        log: [log.os('order-db: #1042 CANCELLED'), log.ok(orch ? 'saga s-77 ABORTED (đã bù xong)' : 'saga kết thúc: đơn CANCELLED')],
      },
      () => {
        s.order = { text: '#1042 CANCELLED', tone: 'danger' };
        row('C1', 'order', 'huỷ đơn', 'CANCELLED ✓', 'kernel');
        s.saga = { text: 's-77 · ABORTED', tone: 'danger' };
        if (orch) send('r-cancel', 'order', 'orch', 'Cancelled', 'ok');
        else {
          s.events.push({ id: `e${evN++}`, text: 'OrderCancelled', tone: 'kernel' });
          s.msg = { key: 'ev-OrderCancelled', from: 'order', to: 'orch', text: 'OrderCancelled', tone: 'kernel' };
        }
        s.active = ['order'];
        s.user = { text: fail === 'payment' ? 'Thanh toán thất bại, đơn đã huỷ' : 'Hết hàng, đơn đã huỷ', tone: 'danger' };
      },
    );
  }

  /* ---------- Bàn luận ---------- */
  r.step(
    {
      title: orch ? 'Nếu orchestrator chết giữa chừng?' : 'Ai biết đơn #1042 đang ở bước nào?',
      note: orch ? (
        <p>
          Mỗi lần chuyển bước, orchestrator ghi saga log <b>trước</b> khi gửi command. Restart xong, nó tìm các saga chưa kết thúc (status
          STARTED) và chạy tiếp: gửi lại command của bước đang dở. Command có thể bị gửi hai lần, nên một lần nữa: service nhận phải
          idempotent (dựa trên <code>sagaId + step</code>). Workflow engine như Temporal làm sẵn phần ghi log và chạy lại này.
        </p>
      ) : (
        <p>
          Không ai cả. Mỗi sự kiện mang <code>orderId</code> (correlation id); muốn xem toàn cảnh phải gom sự kiện từ topic hoặc xem trace
          trong Jaeger/Tempo. Nếu một service quên phát sự kiện, saga đứng im mãi ở PENDING mà không ai báo lỗi. Cần một job quét các đơn PENDING
          quá lâu (saga timeout) để cảnh báo hoặc tự huỷ.
        </p>
      ),
      code: orch ? 'order-saga:@started,@send' : 'choreography:@checkout',
      log: orch ? log.app('recovery: SELECT * FROM saga_log WHERE status=STARTED') : log.app('trace: orderId=1042 qua 3 service'),
    },
    (st) => {
      st.msg = null;
      st.active = orch ? ['orch'] : [];
    },
  );
  r.step(
    {
      title: 'Saga thiếu chữ I: người khác thấy trạng thái trung gian',
      note: (
        <>
          <p>
            Saga đảm bảo <b>A</b> (rốt cuộc tất cả hoặc không gì cả, nhờ bù), <b>C</b> và <b>D</b>, nhưng <b>không có I (isolation)</b>. Trong
            lúc saga chạy, mỗi bước đã commit thật: một khách khác xem trang sản phẩm có thể thấy "còn 4" dù đơn #1042 cuối cùng bị huỷ.
          </p>
          <p>
            Cách giảm thiểu: <b>semantic lock</b> (trạng thái PENDING/RESERVED để các thao tác khác biết bản ghi đang dở), xếp bước dễ thất bại
            lên trước, và các bước không thể bù (gửi email, giao hàng) để <b>cuối cùng</b>, sau bước "điểm không quay lại".
          </p>
        </>
      ),
      log: log.app('isolation: dùng trạng thái PENDING làm semantic lock'),
    },
    (st) => {
      st.msg = null;
      st.active = [];
      st.hlRow = -1;
      st.hlProc = -1;
    },
  );

  r.step(
    {
      title: 'So với two-phase commit (2PC)',
      note: (
        <>
          <p>
            <a href="#/lesson/two-phase-commit">2PC</a> cho atomic thật: coordinator hỏi "prepare" mọi bên, ai cũng khoá dữ liệu và chờ, rồi
            mới "commit". Cái giá: khoá giữ suốt thời gian chờ, coordinator chết thì các bên kẹt với khoá, và mọi DB/broker phải hỗ trợ XA. Hầu
            hết hệ thống microservice (và API bên thứ ba như cổng thanh toán) không hỗ trợ điều đó.
          </p>
          <p>
            Saga không khoá gì lâu, mỗi service tự do dùng DB của mình, chịu được service chậm. Đổi lại: nhất quán <b>cuối cùng</b>, phải viết
            compensation và xử lý trạng thái trung gian.
          </p>
        </>
      ),
      log: log.app('2PC: atomic + khoá · saga: eventual + compensation'),
    },
  );

  r.step(
    {
      title: orch ? 'Orchestration: dễ theo dõi, có một nơi biết toàn cảnh' : 'Choreography: lỏng lẻo, nhưng không ai biết toàn cảnh',
      note: orch ? (
        <p>
          Toàn bộ luồng nằm trong một file và một saga log: hỏi "đơn #1042 đang ở bước nào?" là có câu trả lời ngay. Thêm bước mới chỉ sửa
          orchestrator. Nhược điểm: orchestrator là một service nữa phải vận hành, và dễ phình thành "god service" ôm hết logic nghiệp vụ. Công cụ
          hay dùng: Temporal, Camunda, AWS Step Functions.
        </p>
      ) : (
        <p>
          Các service không biết nhau, chỉ biết sự kiện: thêm một service mới nghe <code>OrderCreated</code> không cần sửa ai. Nhược điểm: luồng
          nghiệp vụ bị rải khắp các service, muốn biết "đơn #1042 đang ở đâu" phải ghép sự kiện từ nhiều nơi (cần distributed tracing), và dễ
          sinh vòng lặp sự kiện khó debug khi có nhiều hơn 4–5 bước.
        </p>
      ),
      code: orch ? 'order-saga:@run' : 'choreography:@all',
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Saga = chuỗi transaction cục bộ + compensation chạy <b>ngược thứ tự</b> khi có bước thất bại. Mỗi bước phải <b>idempotent</b> (message
            có thể tới hai lần) và compensation phải được retry tới khi xong. Trạng thái trung gian (PENDING) là bình thường và cần được thiết kế.
          </p>
          <p>
            Thử đổi Inputs: chọn <b>Choreography</b> để thấy cùng luồng nhưng đi qua topic sự kiện, hoặc đổi <b>bước lỗi</b> sang inventory / không
            lỗi để xem số compensation thay đổi.
          </p>
        </>
      ),
      log: log.ok(`saga ${fail === 'none' ? 'COMPLETED' : 'ABORTED, mọi bước đã bù'}`),
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const orch = inputs.style !== 'choreography';
  const act = (p: Pt) => s.active.includes(p);
  const svcX: Record<'order' | 'inv' | 'pay', number> = { order: 20, inv: 340, pay: 660 };
  const msgPos = (): [number, number] => {
    if (!s.msg) return [0, 0];
    if (s.msg.to === 'user') return [560, 332];
    if (orch) {
      const a = PT[s.msg.from];
      const b = PT[s.msg.to];
      return [a[0] + (b[0] - a[0]) * 0.55, a[1] + (b[1] - a[1]) * 0.55];
    }
    // choreography: sự kiện nằm giữa service và topic
    const p = s.msg.from === 'orch' ? s.msg.to : s.msg.from;
    const x = PT[p][0];
    return [x, 158];
  };
  const [mx, my] = msgPos();

  return (
    <Stage label="Saga qua ba service">
      {orch ? (
        <>
          <Box x={300} y={14} w={360} h={110} title="order-saga (orchestrator)" sub="saga log trong DB riêng" tone="dns" active={act('orch')}>
            <Pill x={12} y={52} text={s.saga.text} tone={s.saga.tone} solid={s.saga.tone !== 'muted'} />
            <Label x={12} y={96} size={12} tone="muted" mono>
              đã xong: [{s.rows.filter((x) => x.step.startsWith('T') && x.tone === 'ok').map((x) => x.step).join(', ')}]
            </Label>
          </Box>
          {(['order', 'inv', 'pay'] as const).map((p) => (
            <Wire
              key={p}
              from={PT.orch}
              to={PT[p]}
              tone={s.msg && (s.msg.from === p || s.msg.to === p) ? s.msg.tone : 'dns'}
              active={!!s.msg && (s.msg.from === p || s.msg.to === p)}
              dashed={!(s.msg && (s.msg.from === p || s.msg.to === p))}
            />
          ))}
        </>
      ) : (
        <>
          <Box x={20} y={14} w={920} h={110} title="Kafka topic: order-events" sub="ai cần thì tự nghe" tone="dns" active={!!s.msg}>
            <Slots
              x={200}
              y={10}
              slotW={108}
              slotH={26}
              capacity={6}
              items={s.events.slice(-6).map((e) => ({ id: e.id, text: e.text, tone: e.tone }))}
            />
            <Label x={210} y={66} size={12} tone="muted">
              sự kiện mới nhất bên phải · không có thành phần nào giữ trạng thái của cả saga
            </Label>
          </Box>
          {(['order', 'inv', 'pay'] as const).map((p) => (
            <Wire
              key={p}
              from={[PT[p][0], 124]}
              to={PT[p]}
              tone={s.msg && (s.msg.from === p || s.msg.to === p) ? s.msg.tone : 'dns'}
              active={!!s.msg && (s.msg.from === p || s.msg.to === p)}
              dashed={!(s.msg && (s.msg.from === p || s.msg.to === p))}
              arrow="both"
            />
          ))}
        </>
      )}

      <Box x={svcX.order} y={196} w={280} h={130} title="order-service" sub="orders DB" tone="app" active={act('order')}>
        <Pill x={12} y={54} text={s.order.text} tone={s.order.tone} solid={s.order.tone !== 'muted'} />
        <Label x={12} y={94} size={12} tone="muted">
          bù (C1): huỷ đơn → CANCELLED
        </Label>
        <Label x={12} y={114} size={12} tone="muted">
          user chỉ đặt 1 đơn, giá 450.000đ
        </Label>
      </Box>
      <Box x={svcX.inv} y={196} w={280} h={130} title="inventory-service" sub="stock DB" tone="kernel" active={act('inv')}>
        <Label x={12} y={70} size={15} mono>
          sku A: còn {s.stock}
        </Label>
        <Label x={150} y={70} size={13} tone={s.hold ? 'kernel' : 'muted'}>
          {s.hold || '(không giữ)'}
        </Label>
        <Label x={12} y={94} size={12} tone="muted">
          bù (C2): trả hàng về kho
        </Label>
        <Label x={12} y={114} size={12} tone="muted">
          handler idempotent (bảng processed)
        </Label>
      </Box>
      <Box x={svcX.pay} y={196} w={280} h={130} title="payment-service" sub="payments DB" tone="net" active={act('pay')}>
        <Pill x={12} y={54} text={s.pay.text} tone={s.pay.tone} solid={s.pay.tone !== 'muted'} />
        <Label x={12} y={94} size={12} tone="muted">
          bù (C3): hoàn tiền (refund)
        </Label>
        <Label x={12} y={114} size={12} tone="muted">
          gọi cổng thanh toán với idempotency key
        </Label>
      </Box>

      <Html x={20} y={338} w={600} h={196}>
        <MiniTable
          title={orch ? 'Saga log (orchestrator lưu)' : 'Các bước đã chạy (ghép lại từ sự kiện, không ai lưu sẵn)'}
          head={['bước', 'service', 'hành động', 'kết quả']}
          rows={s.rows.map((x) => [
            <b key="s">{x.step}</b>,
            x.svc,
            x.act,
            <span key="r" style={{ color: `var(--c-${x.tone})` }}>
              {x.res}
            </span>,
          ])}
          highlight={[s.hlRow]}
          tone="dns"
          empty="(chưa có bước nào)"
        />
      </Html>

      <Box x={640} y={338} w={300} h={58} title="User thấy" tone={s.user.tone} active={act('user')}>
        <Label x={110} y={22} size={14} tone={s.user.tone}>
          {s.user.text}
        </Label>
      </Box>
      <Html x={640} y={404} w={300} h={130}>
        <MiniTable
          title="inventory: bảng processed"
          head={['msg_id', 'đã làm']}
          rows={s.processed.map((p) => [p.id, p.note])}
          highlight={[s.hlProc]}
          tone="kernel"
          empty="(trống)"
        />
      </Html>

      {s.msg && <Packet key={s.msg.key} x={mx} y={my} layers={[{ text: s.msg.text, tone: s.msg.tone }]} />}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần saga?</h2>
      <p>
        Khi tách monolith thành microservice, mỗi service giữ database riêng. Thao tác nghiệp vụ "đặt hàng" giờ chạm tới ba database, và không
        còn <code>BEGIN … COMMIT</code> nào bao trùm được cả ba. Nếu cứ gọi lần lượt rồi cầu may, một lỗi giữa chừng sẽ để lại kho bị trừ mà
        không có tiền, hoặc tiền bị trừ mà không có đơn.
      </p>
      <p>
        Saga chia thao tác lớn thành các bước T1, T2, …, Tn, mỗi bước là một transaction cục bộ trong một service. Mỗi bước Ti có một
        compensation Ci. Nếu Tk thất bại, ta chạy Ck-1, …, C1 (ngược thứ tự) để đưa hệ thống về trạng thái nhất quán.
      </p>

      <h2>Hai cách điều phối</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Orchestration</th>
            <th>Choreography</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Ai quyết định bước tiếp?</td>
            <td>Orchestrator gửi command, chờ reply</td>
            <td>Mỗi service nghe sự kiện và tự phản ứng</td>
          </tr>
          <tr>
            <td>Trạng thái saga</td>
            <td>Lưu tập trung (saga log)</td>
            <td>Rải rác, suy ra từ sự kiện</td>
          </tr>
          <tr>
            <td>Độ gắn kết</td>
            <td>Service phụ thuộc vào API command</td>
            <td>Service chỉ phụ thuộc vào schema sự kiện</td>
          </tr>
          <tr>
            <td>Debug, theo dõi</td>
            <td>Dễ: nhìn saga log</td>
            <td>Khó: cần tracing, correlation id</td>
          </tr>
          <tr>
            <td>Hợp với</td>
            <td>Luồng nhiều bước, có rẽ nhánh, cần timeout</td>
            <td>Luồng ngắn 2–4 bước, nhiều bên cùng quan tâm sự kiện</td>
          </tr>
        </tbody>
      </table>

      <h2>Thiết kế bước và compensation</h2>
      <ul>
        <li>
          <b>Compensatable</b>: bước có thể bù (giữ kho → trả kho, tạo đơn → huỷ đơn, trừ tiền → hoàn tiền).
        </li>
        <li>
          <b>Pivot</b>: bước "điểm không quay lại". Sau nó saga chỉ đi tới (vd đã trừ tiền thành công thì chắc chắn giao hàng).
        </li>
        <li>
          <b>Retriable</b>: bước sau pivot, phải thành công bằng cách retry (gửi email xác nhận, tạo vận đơn).
        </li>
        <li>Đặt bước dễ thất bại nhất (kiểm tra kho, kiểm tra hạn mức) lên trước để ít phải bù.</li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Handler không idempotent.</b> Broker giao at-least-once; message lặp làm trừ kho hai lần hoặc hoàn tiền hai lần. Dùng bảng{' '}
          <code>processed(msg_id)</code> hoặc khoá tự nhiên (<code>UNIQUE(saga_id, step)</code>).
        </li>
        <li>
          <b>Dual write</b>: ghi DB xong rồi mới publish, crash ở giữa là mất sự kiện. Dùng <a href="#/lesson/transactional-outbox">outbox</a>.
        </li>
        <li>
          <b>Compensation có thể thất bại vĩnh viễn</b> mà không ai biết. Cần retry vô hạn có backoff + cảnh báo + màn hình xử lý tay.
        </li>
        <li>
          <b>Bù sai thứ tự hoặc bù bước chưa làm.</b> Compensation phải chịu được trường hợp bước gốc chưa từng chạy (message bù tới trước
          message gốc).
        </li>
        <li>
          <b>Quên trạng thái trung gian</b>: UI hiện "đã đặt" khi đơn mới PENDING; báo cáo doanh thu đếm cả đơn sắp bị huỷ.
        </li>
      </ul>

      <h2>Trong thực tế</h2>
      <pre>
        <code>{`-- Bảng chống xử lý trùng
CREATE TABLE processed (msg_id text PRIMARY KEY, at timestamptz DEFAULT now());

-- Saga log của orchestrator
CREATE TABLE saga_log (saga_id text, step text, status text, at timestamptz,
                       PRIMARY KEY (saga_id, step));
SELECT * FROM saga_log WHERE status = 'STARTED' AND at < now() - interval '5 min';  -- saga treo

# Temporal Go SDK: compensation tự viết, không có temporal.NewSaga()
ctx = workflow.WithActivityOptions(ctx, workflow.ActivityOptions{
  StartToCloseTimeout: time.Minute,
})
err := workflow.ExecuteActivity(ctx, ReserveStock, order).Get(ctx, nil)
if err != nil {
  cleanup, _ := workflow.NewDisconnectedContext(ctx)
  // ReleaseStock phải xử lý được cả trường hợp reserve chưa chạy hoặc đã chạy rồi timeout.
  return workflow.ExecuteActivity(cleanup, ReleaseStock, order).Get(cleanup, nil)
}

# Xem sự kiện của một đơn trên Kafka
kcat -b kafka:9092 -t order-events -C -e | grep '"orderId":1042'`}</code>
      </pre>
      <p>
        Xem thêm: <a href="#/lesson/two-phase-commit">Two-phase commit</a>, <a href="#/lesson/transactional-outbox">Transactional outbox</a>,{' '}
        <a href="#/lesson/idempotency-key">Idempotency key</a>, <a href="#/lesson/kafka">Kafka</a>,{' '}
        <a href="#/lesson/message-queue">Message queue</a>, <a href="#/lesson/retry-backoff">Retry & backoff</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'saga',
  section: 'scale',
  order: 726,
  level: 'Senior',
  title: 'Saga: giao dịch xuyên nhiều service',
  short: 'Saga',
  summary: 'Đặt hàng, trừ kho, thanh toán ở ba service. Bước nào lỗi thì chạy bù (compensation) ngược lại.',
  code: [
    { name: 'order-saga', lang: 'go', source: '', variants: ORCH, caption: 'Orchestration: một coordinator điều khiển các bước' },
    { name: 'choreography', lang: 'go', source: '', variants: CHOREO, caption: 'Choreography: các service phản ứng với sự kiện' },
    { name: 'inventory', lang: 'go', source: '', variants: INV, caption: 'Handler idempotent của inventory' },
  ],
  inputs: [
    {
      key: 'style',
      label: 'Cách điều phối',
      type: 'select',
      options: [
        { value: 'orchestration', label: 'Orchestration (có coordinator)' },
        { value: 'choreography', label: 'Choreography (qua sự kiện)' },
      ],
    },
    {
      key: 'fail',
      label: 'Bước bị lỗi',
      type: 'select',
      options: [
        { value: 'payment', label: 'Payment: thẻ bị từ chối' },
        { value: 'inventory', label: 'Inventory: hết hàng' },
        { value: 'none', label: 'Không lỗi' },
      ],
      hint: 'Bước lỗi càng muộn, càng nhiều compensation',
    },
  ],
  defaults: { style: 'orchestration', fail: 'payment' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Order service · command' },
    { tone: 'kernel', label: 'Inventory · compensation' },
    { tone: 'net', label: 'Payment' },
    { tone: 'dns', label: 'Orchestrator / topic sự kiện' },
    { tone: 'ok', label: 'Bước thành công' },
    { tone: 'danger', label: 'Bước thất bại / đơn huỷ' },
  ],
};

export default lesson;
