import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Strategy = 'sync' | 'orch' | 'chor';
type Failure = 'psp-timeout' | 'declined' | 'crash' | 'notify-slow';

interface Span {
  k: string;
  s: number; // ms bắt đầu
  d: number; // ms kéo dài
  tone: Tone;
  t: string;
}
interface Mark {
  at: number;
  t: string;
  tone: Tone;
}
interface Ev {
  t: string;
  w: string;
  e: string;
  tone: Tone;
  n: number; // thứ tự thêm vào, để tô sự kiện mới nhất
}
interface Stat {
  v: string;
  tone: Tone;
}
interface Gauge {
  label: string;
  used: number;
  max: number;
  text: string;
  tone: Tone;
}
interface S {
  phase: string;
  mode: 'sim' | 'compare';
  traceTitle: string;
  scale: number;
  spans: Span[];
  marks: Mark[];
  rows: Ev[];
  orders: { id: string; st: string; ch: string; tone?: Tone }[];
  side: { w: string; v: string; tone?: Tone }[];
  gauges: Gauge[];
  stats: { p99: Stat; pool: Stat; dbl: Stat; orphan: Stat; stuck: Stat; queue: Stat };
}

const INST = 4; // instance checkout-api
const POOL = 160; // 4 × 40 kết nối Postgres
const THREADS = 800; // 4 × 200 worker thread
const AMT = 1_250_000; // giá trị đơn trung bình
const T_INV = 30;
const T_PSP = 420;
const T_ORD = 25;
const T_NOTI = 150;
const HAPPY = T_INV + T_PSP + T_ORD + T_NOTI; // 625 ms
const SLOW = T_INV + T_PSP + T_ORD + 3000; // 3.475 ms khi email chậm
const CAP_SLOW = Math.floor(POOL / (SLOW / 1000)); // 46 req/s
const NOTI_RATE = 40 / 3; // 40 consumer × 1 email / 3 s

const fmt = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const dec = (n: number, d = 1) => n.toFixed(d).replace('.', ',');
const money = (v: number) => (v >= 1e9 ? `${dec(v / 1e9)} tỷ ₫` : v >= 1e6 ? `${dec(v / 1e6)} triệu ₫` : `${fmt(v)} ₫`);
const st = (v: string, tone: Tone = 'muted'): Stat => ({ v, tone });

function nums(rps: number) {
  const charges5m = rps * 300;
  const timeouts = Math.round(charges5m * 0.1);
  const dbl = Math.round(timeouts * 0.95);
  const orphan = Math.round(rps * (T_PSP / 1000));
  const unknown = Math.round(charges5m * 0.01);
  const unknownLeft = Math.round(unknown * 0.05);
  const declined = Math.round(charges5m * 0.03);
  const backlog = Math.max(0, Math.round((rps - NOTI_RATE) * 600));
  const emailDelay = backlog / NOTI_RATE;
  return {
    naiveConn: Math.round(rps * (HAPPY / 1000)),
    needSlow: Math.round(rps * (SLOW / 1000)),
    pending30: Math.max(0, (rps - CAP_SLOW) * 30),
    timeouts,
    dbl,
    orphan,
    unknown,
    unknownLeft,
    declined,
    backlog,
    emailDelay,
    fixConn: Math.max(1, Math.ceil(rps * 0.015)),
  };
}

/* ---------------- Code ---------------- */

const CHECKOUT: CodeFile['variants'] = {
  go: {
    file: 'checkout.go',
    source: `// checkout.go: checkout qua 4 service (pgx, net/http, amqp091-go)

// ❌ Ngây thơ: một transaction ôm cả chuỗi lời gọi mạng
func checkoutNaive(ctx context.Context, req CheckoutReq) error {
	tx, err := db.Begin(ctx) // giữ 1 connection suốt request «nBegin»
	if err != nil { return err }
	defer tx.Rollback(ctx)
	if err := inventory.Reserve(ctx, req.Items); err != nil { return err } // rollback không trả hàng! «nInv»
	var ch psp.Charge
	err = retry(3, func() (e error) { // client timeout 2 s, thử lại KHÔNG có key «nRetry»
		ch, e = pspClient.Charge(ctx, req.Card, req.Total) «nPay»
		return e
	})
	if err != nil { return err } // timeout ≠ thất bại: PSP có thể đã trừ tiền «nPay»
	_, err = tx.Exec(ctx, "INSERT INTO orders (user_id, total, charge_id, state) VALUES ($1, $2, $3, 'PAID')", req.UserID, req.Total, ch.ID) «nOrder»
	if err != nil { return err }
	mailer.Send(ctx, req.Email, "Đặt hàng thành công") // 150 ms… hoặc 3 s «nNotify»
	return tx.Commit(ctx) «nCommit»
}

// ✅ Cổng vào: Idempotency-Key → đơn PENDING (+ outbox) trong 1 transaction ngắn
func startCheckout(ctx context.Context, key string, req CheckoutReq) (int64, error) {
	tx, err := db.Begin(ctx)
	if err != nil { return 0, err }
	defer tx.Rollback(ctx)
	var id int64
	err = tx.QueryRow(ctx, "INSERT INTO orders (idempotency_key, user_id, total) VALUES ($1, $2, $3) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id", key, req.UserID, req.Total).Scan(&id) «idem»
	if errors.Is(err, pgx.ErrNoRows) { return orderIDByKey(ctx, key) } // bấm 2 lần → vẫn đơn cũ «idem»
	if err != nil { return 0, err }
	// cách 2, 3: sự kiện khởi động saga, ghi CÙNG transaction với đơn
	if _, err = tx.Exec(ctx, "INSERT INTO outbox (aggregate_id, type) VALUES ($1, 'OrderCreated')", id); err != nil { return 0, err } «outbox»
	return id, tx.Commit(ctx)
}

// Chuyển trạng thái có điều kiện + outbox, cùng một transaction
func transition(ctx context.Context, id int64, from []string, to, event string) (bool, error) {
	tx, err := db.Begin(ctx)
	if err != nil { return false, err }
	defer tx.Rollback(ctx)
	tag, err := tx.Exec(ctx, "UPDATE orders SET state = $2, version = version + 1, updated_at = now() WHERE id = $1 AND state = ANY($3)", id, to, from) «transition»
	if err != nil || tag.RowsAffected() == 0 { return false, err } // người khác đã chuyển trước «transition»
	if event != "" {
		if _, err = tx.Exec(ctx, "INSERT INTO outbox (aggregate_id, type) VALUES ($1, $2)", id, event); err != nil { return false, err } «outbox»
	}
	return true, tx.Commit(ctx)
}

// Bước thanh toán: ghi ý định trước, key cố định theo đơn, timeout rõ ràng
func chargeStep(ctx context.Context, o Order) error {
	transition(ctx, o.ID, []string{"STOCK_RESERVED"}, "PAYMENT_PENDING", "") // ghi ý định TRƯỚC khi gọi «payKey»
	cctx, cancel := context.WithTimeout(ctx, 3*time.Second) // dài hơn p99 của PSP «timeout»
	defer cancel()
	_, err := pspClient.Charge(cctx, o.Card, o.Total, fmt.Sprintf("order-%d-charge", o.ID)) // Idempotency-Key «payKey»
	switch {
	case errors.Is(err, context.DeadlineExceeded): // không biết PSP đã trừ chưa «unknown»
		transition(ctx, o.ID, []string{"PAYMENT_PENDING"}, "PAYMENT_UNKNOWN", "") «unknown»
		return errRetryLater // thử lại cùng key, hoặc để sweeper hỏi PSP; KHÔNG huỷ đơn «unknown»
	case errors.Is(err, psp.ErrDeclined):
		return compensate(ctx, o, "card_declined") «compensate»
	case err != nil:
		return err // lỗi tạm thời: retry có backoff + jitter, trong retry budget «timeout»
	}
	_, err = transition(ctx, o.ID, []string{"PAYMENT_PENDING", "PAYMENT_UNKNOWN"}, "PAID", "OrderPaid") «transition»
	return err
}

// Bù trừ: làm ngược các bước đã xong; mỗi lệnh bù cũng idempotent
func compensate(ctx context.Context, o Order, reason string) error {
	if err := inventory.Release(ctx, fmt.Sprintf("order-%d", o.ID)); err != nil { return err } // gọi 2 lần vô hại «compensate»
	if o.ChargeID != "" { // bước sau thanh toán hỏng → hoàn tiền «compensate»
		if err := pspClient.Refund(ctx, o.ChargeID, fmt.Sprintf("order-%d-refund", o.ID)); err != nil { return err } «compensate»
	}
	_, err := transition(ctx, o.ID, []string{o.State}, "CANCELLED", "OrderCancelled") «compensate»
	return err
}

// Cách 1: vẫn đồng bộ, nhưng từng bước ngắn, có key, có trạng thái
func checkoutSync(ctx context.Context, key string, req CheckoutReq) (Order, error) {
	id, err := startCheckout(ctx, key, req) «sync»
	if err != nil { return Order{}, err }
	o, _ := loadOrder(ctx, id)
	if err := reserveStep(ctx, o); err == nil { «sync»
		chargeStep(ctx, o) // UNKNOWN → trả 202 "đang xác nhận thanh toán" «sync»
	}
	return loadOrder(ctx, id) // client đọc state, không đoán từ mã lỗi «sync»
}

// Cách 2: orchestrator, một consumer điều phối theo state của đơn
func onSagaMessage(ctx context.Context, m amqp.Delivery) {
	o, err := loadOrder(ctx, orderID(m)) «orch»
	if err == nil {
		switch o.State { «orch»
		case "PENDING": err = reserveStep(ctx, o) // → STOCK_RESERVED + outbox «orch»
		case "STOCK_RESERVED", "PAYMENT_PENDING", "PAYMENT_UNKNOWN": err = chargeStep(ctx, o) «orch»
		case "PAID": _, err = transition(ctx, o.ID, []string{"PAID"}, "CONFIRMED", "OrderConfirmed") «orch»
		}
	}
	if err != nil { m.Nack(false, true); return } // giao lại → chạy lại bước, cùng key «orch»
	m.Ack(false) «orch»
}

// Cách 3: choreography, mỗi service tự nghe sự kiện của service khác
func onStockReserved(ctx context.Context, e StockReserved) error { // payment-service «chor»
	return chargeStep(ctx, e.Order) // → outbox PaymentSucceeded / PaymentFailed «chor»
}
func onPaymentFailed(ctx context.Context, e PaymentFailed) error { // inventory-service «chor»
	return releaseLocal(ctx, fmt.Sprintf("order-%d", e.OrderID)) // tự bù phần của mình «chor»
}

// Relay outbox → RabbitMQ (at-least-once)
func relayOnce(ctx context.Context) error {
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		rows, _ := tx.Query(ctx, "SELECT id, type, aggregate_id FROM outbox WHERE published_at IS NULL ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED") «relay»
		evts, err := pgx.CollectRows(rows, pgx.RowToStructByName[OutboxRow])
		if err != nil { return err }
		for _, e := range evts { if err := publishConfirm(ctx, e); err != nil { return err } } // chờ publisher confirm «relay»
		_, err = tx.Exec(ctx, "UPDATE outbox SET published_at = now() WHERE id = ANY($1)", ids(evts)) «relay»
		return err
	})
}

// Notification: consumer riêng, chống gửi trùng bằng bảng sent_notifications
func onOrderConfirmed(ctx context.Context, e OrderConfirmed) error {
	tag, err := db.Exec(ctx, "INSERT INTO sent_notifications (order_id, kind) VALUES ($1, 'confirmed') ON CONFLICT DO NOTHING", e.OrderID) «notify»
	if err != nil || tag.RowsAffected() == 0 { return err } // đã gửi rồi «notify»
	return mailer.Send(ctx, e.Email, "Đặt hàng thành công") // chậm 3 s cũng không chặn checkout «notify»
}

// Job dọn đơn kẹt (mỗi phút): hỏi lại PSP theo key, không đoán
func sweepStuck(ctx context.Context) error {
	rows, _ := db.Query(ctx, "SELECT id, state FROM orders WHERE state IN ('PAYMENT_PENDING', 'PAYMENT_UNKNOWN') AND updated_at < now() - interval '2 minutes' ORDER BY updated_at LIMIT 100") «sweeper»
	stuck, err := pgx.CollectRows(rows, pgx.RowToStructByName[Order])
	if err != nil { return err }
	for _, o := range stuck {
		res, err := pspClient.GetByIdempotencyKey(ctx, fmt.Sprintf("order-%d-charge", o.ID)) «sweeper»
		if err != nil { continue } // PSP vẫn lỗi: lần quét sau «sweeper»
		if res.Status == psp.Succeeded { transition(ctx, o.ID, []string{o.State}, "PAID", "OrderPaid") } else { compensate(ctx, o, "payment_not_found") } «sweeper»
	}
	return nil
}
`,
  },
  node: {
    file: 'checkout.ts',
    source: `// checkout.ts: checkout qua 4 service (pg, fetch, amqplib)

// ❌ Ngây thơ: một transaction ôm cả chuỗi lời gọi mạng
export async function checkoutNaive(req: CheckoutReq) {
  const client = await pool.connect(); // giữ 1 connection suốt request «nBegin»
  try {
    await client.query('BEGIN'); «nBegin»
    await inventory.reserve(req.items); // ROLLBACK không trả hàng! «nInv»
    const ch = await retry(3, () => // timeout 2 s, thử lại KHÔNG có key «nRetry»
      psp.charge(req.card, req.total, { signal: AbortSignal.timeout(2000) })); «nPay»
    await client.query("INSERT INTO orders (user_id, total, charge_id, state) VALUES ($1, $2, $3, 'PAID')", [req.userId, req.total, ch.id]); «nOrder»
    await mailer.send(req.email, 'Đặt hàng thành công'); // 150 ms… hoặc 3 s «nNotify»
    await client.query('COMMIT'); «nCommit»
  } catch (e) {
    await client.query('ROLLBACK'); // timeout ≠ thất bại: PSP có thể đã trừ tiền «nPay»
    throw e;
  } finally {
    client.release();
  }
}

// ✅ Cổng vào: Idempotency-Key → đơn PENDING (+ outbox) trong 1 transaction ngắn
export async function startCheckout(key: string, req: CheckoutReq): Promise<number> {
  return withTx(async (c) => {
    const r = await c.query('INSERT INTO orders (idempotency_key, user_id, total) VALUES ($1, $2, $3) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id', [key, req.userId, req.total]); «idem»
    if (r.rowCount === 0) return orderIdByKey(key); // bấm 2 lần → vẫn đơn cũ «idem»
    // cách 2, 3: sự kiện khởi động saga, ghi CÙNG transaction với đơn
    await c.query("INSERT INTO outbox (aggregate_id, type) VALUES ($1, 'OrderCreated')", [r.rows[0].id]); «outbox»
    return r.rows[0].id;
  });
}

// Chuyển trạng thái có điều kiện + outbox, cùng một transaction
export async function transition(id: number, from: string[], to: string, event?: string) {
  return withTx(async (c) => {
    const r = await c.query('UPDATE orders SET state = $2, version = version + 1, updated_at = now() WHERE id = $1 AND state = ANY($3)', [id, to, from]); «transition»
    if (r.rowCount === 0) return false; // người khác đã chuyển trước «transition»
    if (event) await c.query('INSERT INTO outbox (aggregate_id, type) VALUES ($1, $2)', [id, event]); «outbox»
    return true;
  });
}

// Bước thanh toán: ghi ý định trước, key cố định theo đơn, timeout rõ ràng
export async function chargeStep(o: Order) {
  await transition(o.id, ['STOCK_RESERVED'], 'PAYMENT_PENDING'); // ghi ý định TRƯỚC khi gọi «payKey»
  try {
    await psp.charge(o.card, o.total, {
      idempotencyKey: 'order-' + o.id + '-charge', «payKey»
      signal: AbortSignal.timeout(3000), // dài hơn p99 của PSP «timeout»
    });
  } catch (e) {
    if ((e as Error).name === 'TimeoutError') { // không biết PSP đã trừ chưa «unknown»
      await transition(o.id, ['PAYMENT_PENDING'], 'PAYMENT_UNKNOWN'); «unknown»
      throw new RetryLater(); // thử lại cùng key, hoặc để sweeper hỏi PSP; KHÔNG huỷ đơn «unknown»
    }
    if (e instanceof CardDeclined) return compensate(o, 'card_declined'); «compensate»
    throw e; // lỗi tạm thời: retry có backoff + jitter, trong retry budget «timeout»
  }
  await transition(o.id, ['PAYMENT_PENDING', 'PAYMENT_UNKNOWN'], 'PAID', 'OrderPaid'); «transition»
}

// Bù trừ: làm ngược các bước đã xong; mỗi lệnh bù cũng idempotent
export async function compensate(o: Order, reason: string) {
  await inventory.release('order-' + o.id); // gọi 2 lần vô hại «compensate»
  if (o.chargeId) await psp.refund(o.chargeId, { idempotencyKey: 'order-' + o.id + '-refund' }); // hoàn tiền «compensate»
  await transition(o.id, [o.state], 'CANCELLED', 'OrderCancelled'); «compensate»
}

// Cách 1: vẫn đồng bộ, nhưng từng bước ngắn, có key, có trạng thái
export async function checkoutSync(key: string, req: CheckoutReq) {
  const id = await startCheckout(key, req); «sync»
  const o = await loadOrder(id);
  if (await reserveStep(o)) { «sync»
    await chargeStep(o).catch(() => {}); // UNKNOWN → trả 202 "đang xác nhận thanh toán" «sync»
  }
  return loadOrder(id); // client đọc state, không đoán từ mã lỗi «sync»
}

// Cách 2: orchestrator, một consumer điều phối theo state của đơn
channel.consume('saga.order', async (m) => {
  try {
    const o = await loadOrder(orderId(m!)); «orch»
    switch (o.state) { «orch»
      case 'PENDING': await reserveStep(o); break; // → STOCK_RESERVED + outbox «orch»
      case 'STOCK_RESERVED': case 'PAYMENT_PENDING': case 'PAYMENT_UNKNOWN': await chargeStep(o); break; «orch»
      case 'PAID': await transition(o.id, ['PAID'], 'CONFIRMED', 'OrderConfirmed'); break; «orch»
    }
    channel.ack(m!); «orch»
  } catch {
    channel.nack(m!, false, true); // giao lại → chạy lại bước, cùng key «orch»
  }
});

// Cách 3: choreography, mỗi service tự nghe sự kiện của service khác
on('StockReserved', (e) => chargeStep(e.order)); // payment-service → PaymentSucceeded / PaymentFailed «chor»
on('PaymentFailed', (e) => releaseLocal('order-' + e.orderId)); // inventory-service tự bù phần của mình «chor»

// Relay outbox → RabbitMQ (at-least-once)
export async function relayOnce() {
  await withTx(async (c) => {
    const { rows } = await c.query('SELECT id, type, aggregate_id FROM outbox WHERE published_at IS NULL ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED'); «relay»
    for (const e of rows) await publishConfirm(e); // confirm channel: chờ broker xác nhận «relay»
    await c.query('UPDATE outbox SET published_at = now() WHERE id = ANY($1)', [rows.map((e) => e.id)]); «relay»
  });
}

// Notification: consumer riêng, chống gửi trùng bằng bảng sent_notifications
export async function onOrderConfirmed(e: OrderConfirmed) {
  const r = await pool.query("INSERT INTO sent_notifications (order_id, kind) VALUES ($1, 'confirmed') ON CONFLICT DO NOTHING", [e.orderId]); «notify»
  if (r.rowCount === 0) return; // đã gửi rồi «notify»
  await mailer.send(e.email, 'Đặt hàng thành công'); // chậm 3 s cũng không chặn checkout «notify»
}

// Job dọn đơn kẹt (mỗi phút): hỏi lại PSP theo key, không đoán
export async function sweepStuck() {
  const { rows } = await pool.query("SELECT id, state FROM orders WHERE state IN ('PAYMENT_PENDING', 'PAYMENT_UNKNOWN') AND updated_at < now() - interval '2 minutes' ORDER BY updated_at LIMIT 100"); «sweeper»
  for (const o of rows) {
    const res = await psp.getByIdempotencyKey('order-' + o.id + '-charge').catch(() => null); «sweeper»
    if (!res) continue; // PSP vẫn lỗi: lần quét sau «sweeper»
    if (res.status === 'succeeded') await transition(o.id, [o.state], 'PAID', 'OrderPaid'); else await compensate(o, 'payment_not_found'); «sweeper»
  }
}
`,
  },
  java: {
    file: 'CheckoutService.java',
    source: `// CheckoutService.java: checkout qua 4 service (Spring Boot, JdbcTemplate, spring-amqp)
@Service
@RequiredArgsConstructor
class CheckoutService {
  private final JdbcTemplate jdbc;
  private final TransactionTemplate tx;
  private final InventoryClient inventory;
  private final PspClient psp;
  private final Mailer mailer;

  // ❌ Ngây thơ: @Transactional ôm cả chuỗi lời gọi mạng
  @Transactional // giữ 1 connection Hikari suốt request «nBegin»
  public void checkoutNaive(CheckoutReq req) {
    inventory.reserve(req.items()); // rollback không trả hàng! «nInv»
    Charge ch = retryTemplate.execute(c -> // 3 lần, timeout 2 s, KHÔNG có key «nRetry»
        psp.charge(req.card(), req.total())); // timeout ≠ thất bại: PSP có thể đã trừ «nPay»
    jdbc.update("INSERT INTO orders (user_id, total, charge_id, state) VALUES (?, ?, ?, 'PAID')", req.userId(), req.total(), ch.id()); «nOrder»
    mailer.send(req.email(), "Đặt hàng thành công"); // 150 ms… hoặc 3 s «nNotify»
  } // commit ở đây, sau 4 lời gọi mạng «nCommit»

  // ✅ Cổng vào: Idempotency-Key → đơn PENDING (+ outbox) trong 1 transaction ngắn
  public long startCheckout(String key, CheckoutReq req) {
    return tx.execute(s -> {
      List<Long> ids = jdbc.queryForList("INSERT INTO orders (idempotency_key, user_id, total) VALUES (?, ?, ?) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id", Long.class, key, req.userId(), req.total()); «idem»
      if (ids.isEmpty()) return orderIdByKey(key); // bấm 2 lần → vẫn đơn cũ «idem»
      // cách 2, 3: sự kiện khởi động saga, ghi CÙNG transaction với đơn
      jdbc.update("INSERT INTO outbox (aggregate_id, type) VALUES (?, 'OrderCreated')", ids.get(0)); «outbox»
      return ids.get(0);
    });
  }

  // Chuyển trạng thái có điều kiện + outbox, cùng một transaction
  public boolean transition(long id, List<String> from, String to, String event) {
    return tx.execute(s -> {
      int n = jdbc.update("UPDATE orders SET state = ?, version = version + 1, updated_at = now() WHERE id = ? AND state = ANY(?)", to, id, from.toArray(String[]::new)); «transition»
      if (n == 0) return false; // người khác đã chuyển trước «transition»
      if (event != null) jdbc.update("INSERT INTO outbox (aggregate_id, type) VALUES (?, ?)", id, event); «outbox»
      return true;
    });
  }

  // Bước thanh toán: ghi ý định trước, key cố định theo đơn, timeout rõ ràng
  public void chargeStep(Order o) {
    transition(o.id(), List.of("STOCK_RESERVED"), "PAYMENT_PENDING", null); // ghi ý định TRƯỚC khi gọi «payKey»
    try {
      psp.charge(o.card(), o.total(), "order-" + o.id() + "-charge", Duration.ofSeconds(3)); // Idempotency-Key, timeout > p99 PSP «payKey,timeout»
    } catch (PspTimeoutException e) { // không biết PSP đã trừ chưa «unknown»
      transition(o.id(), List.of("PAYMENT_PENDING"), "PAYMENT_UNKNOWN", null); «unknown»
      throw new RetryLaterException(); // thử lại cùng key, hoặc để sweeper hỏi PSP; KHÔNG huỷ đơn «unknown»
    } catch (CardDeclinedException e) {
      compensate(o, "card_declined"); return; «compensate»
    } // lỗi tạm thời khác: ném lên, retry có backoff + jitter, trong retry budget «timeout»
    transition(o.id(), List.of("PAYMENT_PENDING", "PAYMENT_UNKNOWN"), "PAID", "OrderPaid"); «transition»
  }

  // Bù trừ: làm ngược các bước đã xong; mỗi lệnh bù cũng idempotent
  public void compensate(Order o, String reason) {
    inventory.release("order-" + o.id()); // gọi 2 lần vô hại «compensate»
    if (o.chargeId() != null) psp.refund(o.chargeId(), "order-" + o.id() + "-refund"); // hoàn tiền «compensate»
    transition(o.id(), List.of(o.state()), "CANCELLED", "OrderCancelled"); «compensate»
  }

  // Cách 1: vẫn đồng bộ, nhưng từng bước ngắn, có key, có trạng thái
  public Order checkoutSync(String key, CheckoutReq req) {
    long id = startCheckout(key, req); «sync»
    Order o = loadOrder(id);
    if (reserveStep(o)) { «sync»
      try { chargeStep(o); } catch (RetryLaterException e) { /* trả 202 "đang xác nhận thanh toán" */ } «sync»
    }
    return loadOrder(id); // client đọc state, không đoán từ mã lỗi «sync»
  }

  // Cách 2: orchestrator, một consumer điều phối theo state của đơn (lỗi → requeue)
  @RabbitListener(queues = "saga.order")
  public void onSagaMessage(SagaMsg m) {
    Order o = loadOrder(m.orderId()); «orch»
    switch (o.state()) { «orch»
      case "PENDING" -> reserveStep(o); // → STOCK_RESERVED + outbox «orch»
      case "STOCK_RESERVED", "PAYMENT_PENDING", "PAYMENT_UNKNOWN" -> chargeStep(o); «orch»
      case "PAID" -> transition(o.id(), List.of("PAID"), "CONFIRMED", "OrderConfirmed"); «orch»
      default -> {}
    } // ném lỗi → Spring nack + requeue → chạy lại bước, cùng key «orch»
  }

  // Cách 3: choreography, mỗi service tự nghe sự kiện của service khác
  @RabbitListener(queues = "payment.stock-reserved") // payment-service «chor»
  public void onStockReserved(StockReserved e) { chargeStep(e.order()); } // → PaymentSucceeded / PaymentFailed «chor»
  @RabbitListener(queues = "inventory.payment-failed") // inventory-service tự bù phần của mình «chor»
  public void onPaymentFailed(PaymentFailed e) { inventoryLocal.release("order-" + e.orderId()); } «chor»

  // Relay outbox → RabbitMQ (at-least-once)
  @Scheduled(fixedDelay = 100)
  public void relayOnce() {
    tx.executeWithoutResult(s -> {
      List<OutboxRow> rows = jdbc.query("SELECT id, type, aggregate_id FROM outbox WHERE published_at IS NULL ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED", OUTBOX_MAPPER); «relay»
      rows.forEach(this::publishConfirm); // publisher confirms: chờ broker xác nhận «relay»
      jdbc.update("UPDATE outbox SET published_at = now() WHERE id = ANY(?)", (Object) ids(rows)); «relay»
    });
  }

  // Notification: consumer riêng, chống gửi trùng bằng bảng sent_notifications
  @RabbitListener(queues = "notify.order-confirmed")
  public void onOrderConfirmed(OrderConfirmed e) {
    int n = jdbc.update("INSERT INTO sent_notifications (order_id, kind) VALUES (?, 'confirmed') ON CONFLICT DO NOTHING", e.orderId()); «notify»
    if (n == 0) return; // đã gửi rồi «notify»
    mailer.send(e.email(), "Đặt hàng thành công"); // chậm 3 s cũng không chặn checkout «notify»
  }

  // Job dọn đơn kẹt (mỗi phút): hỏi lại PSP theo key, không đoán
  @Scheduled(fixedDelay = 60_000)
  public void sweepStuck() {
    List<Order> stuck = jdbc.query("SELECT id, state FROM orders WHERE state IN ('PAYMENT_PENDING', 'PAYMENT_UNKNOWN') AND updated_at < now() - interval '2 minutes' ORDER BY updated_at LIMIT 100", ORDER_MAPPER); «sweeper»
    for (Order o : stuck) {
      Optional<PspStatus> res = psp.findByIdempotencyKey("order-" + o.id() + "-charge"); «sweeper»
      if (res.isEmpty()) continue; // PSP vẫn lỗi: lần quét sau «sweeper»
      if (res.get() == PspStatus.SUCCEEDED) transition(o.id(), List.of(o.state()), "PAID", "OrderPaid"); else compensate(o, "payment_not_found"); «sweeper»
    }
  }
}
`,
  },
  csharp: {
    file: 'Checkout.cs',
    source: `// Checkout.cs: checkout qua 4 service (ASP.NET Core, Npgsql + Dapper, RabbitMQ.Client)

// ❌ Ngây thơ: một transaction ôm cả chuỗi lời gọi mạng
public async Task CheckoutNaive(CheckoutReq req)
{
    await using var conn = await ds.OpenConnectionAsync(); // giữ 1 connection suốt request «nBegin»
    await using var tx = await conn.BeginTransactionAsync(); «nBegin»
    await inventory.ReserveAsync(req.Items); // rollback không trả hàng! «nInv»
    var ch = await retry.ExecuteAsync(() => // Polly: 3 lần, timeout 2 s, KHÔNG có key «nRetry»
        psp.ChargeAsync(req.Card, req.Total)); // timeout ≠ thất bại: PSP có thể đã trừ «nPay»
    await conn.ExecuteAsync("INSERT INTO orders (user_id, total, charge_id, state) VALUES (@UserId, @Total, @Id, 'PAID')", new { req.UserId, req.Total, ch.Id }, tx); «nOrder»
    await mailer.SendAsync(req.Email, "Đặt hàng thành công"); // 150 ms… hoặc 3 s «nNotify»
    await tx.CommitAsync(); «nCommit»
}

// ✅ Cổng vào: Idempotency-Key → đơn PENDING (+ outbox) trong 1 transaction ngắn
public async Task<long> StartCheckout(string key, CheckoutReq req) => await InTx(async (conn, tx) =>
{
    var id = await conn.QuerySingleOrDefaultAsync<long?>("INSERT INTO orders (idempotency_key, user_id, total) VALUES (@key, @UserId, @Total) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id", new { key, req.UserId, req.Total }, tx); «idem»
    if (id is null) return await OrderIdByKey(key); // bấm 2 lần → vẫn đơn cũ «idem»
    // cách 2, 3: sự kiện khởi động saga, ghi CÙNG transaction với đơn
    await conn.ExecuteAsync("INSERT INTO outbox (aggregate_id, type) VALUES (@id, 'OrderCreated')", new { id }, tx); «outbox»
    return id.Value;
});

// Chuyển trạng thái có điều kiện + outbox, cùng một transaction
public async Task<bool> Transition(long id, string[] from, string to, string? evt = null) => await InTx(async (conn, tx) =>
{
    var n = await conn.ExecuteAsync("UPDATE orders SET state = @to, version = version + 1, updated_at = now() WHERE id = @id AND state = ANY(@from)", new { id, to, from }, tx); «transition»
    if (n == 0) return false; // người khác đã chuyển trước «transition»
    if (evt != null) await conn.ExecuteAsync("INSERT INTO outbox (aggregate_id, type) VALUES (@id, @evt)", new { id, evt }, tx); «outbox»
    return true;
});

// Bước thanh toán: ghi ý định trước, key cố định theo đơn, timeout rõ ràng
public async Task ChargeStep(Order o)
{
    await Transition(o.Id, ["STOCK_RESERVED"], "PAYMENT_PENDING"); // ghi ý định TRƯỚC khi gọi «payKey»
    using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(3)); // dài hơn p99 của PSP «timeout»
    try
    {
        await psp.ChargeAsync(o.Card, o.Total, idempotencyKey: $"order-{o.Id}-charge", cts.Token); «payKey»
    }
    catch (OperationCanceledException) // không biết PSP đã trừ chưa «unknown»
    {
        await Transition(o.Id, ["PAYMENT_PENDING"], "PAYMENT_UNKNOWN"); «unknown»
        throw new RetryLaterException(); // thử lại cùng key, hoặc để sweeper hỏi PSP; KHÔNG huỷ đơn «unknown»
    }
    catch (CardDeclinedException) { await Compensate(o, "card_declined"); return; } «compensate»
    // lỗi tạm thời khác: ném lên, retry có backoff + jitter, trong retry budget «timeout»
    await Transition(o.Id, ["PAYMENT_PENDING", "PAYMENT_UNKNOWN"], "PAID", "OrderPaid"); «transition»
}

// Bù trừ: làm ngược các bước đã xong; mỗi lệnh bù cũng idempotent
public async Task Compensate(Order o, string reason)
{
    await inventory.ReleaseAsync($"order-{o.Id}"); // gọi 2 lần vô hại «compensate»
    if (o.ChargeId != null) await psp.RefundAsync(o.ChargeId, idempotencyKey: $"order-{o.Id}-refund"); // hoàn tiền «compensate»
    await Transition(o.Id, [o.State], "CANCELLED", "OrderCancelled"); «compensate»
}

// Cách 1: vẫn đồng bộ, nhưng từng bước ngắn, có key, có trạng thái
public async Task<Order> CheckoutSync(string key, CheckoutReq req)
{
    var id = await StartCheckout(key, req); «sync»
    var o = await LoadOrder(id);
    if (await ReserveStep(o)) «sync»
        try { await ChargeStep(o); } catch (RetryLaterException) { /* trả 202 "đang xác nhận thanh toán" */ } «sync»
    return await LoadOrder(id); // client đọc state, không đoán từ mã lỗi «sync»
}

// Cách 2: orchestrator, một consumer điều phối theo state của đơn
consumer.ReceivedAsync += async (_, ea) =>
{
    try
    {
        var o = await LoadOrder(OrderId(ea)); «orch»
        switch (o.State) «orch»
        {
            case "PENDING": await ReserveStep(o); break; // → STOCK_RESERVED + outbox «orch»
            case "STOCK_RESERVED" or "PAYMENT_PENDING" or "PAYMENT_UNKNOWN": await ChargeStep(o); break; «orch»
            case "PAID": await Transition(o.Id, ["PAID"], "CONFIRMED", "OrderConfirmed"); break; «orch»
        }
        await channel.BasicAckAsync(ea.DeliveryTag, false); «orch»
    }
    catch { await channel.BasicNackAsync(ea.DeliveryTag, false, requeue: true); } // giao lại, cùng key «orch»
};

// Cách 3: choreography, mỗi service tự nghe sự kiện của service khác
bus.On<StockReserved>(e => ChargeStep(e.Order)); // payment-service → PaymentSucceeded / PaymentFailed «chor»
bus.On<PaymentFailed>(e => ReleaseLocal($"order-{e.OrderId}")); // inventory-service tự bù phần của mình «chor»

// Relay outbox → RabbitMQ (at-least-once)
public Task RelayOnce() => InTx(async (conn, tx) =>
{
    var rows = (await conn.QueryAsync<OutboxRow>("SELECT id, type, aggregate_id FROM outbox WHERE published_at IS NULL ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED", transaction: tx)).ToList(); «relay»
    foreach (var e in rows) await PublishConfirmed(e); // publisher confirms «relay»
    await conn.ExecuteAsync("UPDATE outbox SET published_at = now() WHERE id = ANY(@ids)", new { ids = rows.Select(r => r.Id).ToArray() }, tx); «relay»
    return true;
});

// Notification: consumer riêng, chống gửi trùng bằng bảng sent_notifications
public async Task OnOrderConfirmed(OrderConfirmed e)
{
    var n = await db.ExecuteAsync("INSERT INTO sent_notifications (order_id, kind) VALUES (@OrderId, 'confirmed') ON CONFLICT DO NOTHING", new { e.OrderId }); «notify»
    if (n == 0) return; // đã gửi rồi «notify»
    await mailer.SendAsync(e.Email, "Đặt hàng thành công"); // chậm 3 s cũng không chặn checkout «notify»
}

// Job dọn đơn kẹt (BackgroundService, mỗi phút): hỏi lại PSP theo key, không đoán
public async Task SweepStuck()
{
    var stuck = await db.QueryAsync<Order>("SELECT id, state FROM orders WHERE state IN ('PAYMENT_PENDING', 'PAYMENT_UNKNOWN') AND updated_at < now() - interval '2 minutes' ORDER BY updated_at LIMIT 100"); «sweeper»
    foreach (var o in stuck)
    {
        var res = await psp.TryGetByIdempotencyKeyAsync($"order-{o.Id}-charge"); «sweeper»
        if (res is null) continue; // PSP vẫn lỗi: lần quét sau «sweeper»
        if (res.Status == PspStatus.Succeeded) await Transition(o.Id, [o.State], "PAID", "OrderPaid"); else await Compensate(o, "payment_not_found"); «sweeper»
    }
}
`,
  },
  rust: {
    file: 'checkout.rs',
    source: `// checkout.rs: checkout qua 4 service (tokio, sqlx, reqwest, lapin)

// ❌ Ngây thơ: một transaction ôm cả chuỗi lời gọi mạng
async fn checkout_naive(db: &PgPool, req: CheckoutReq) -> anyhow::Result<()> {
    let mut tx = db.begin().await?; // giữ 1 connection suốt request «nBegin»
    inventory::reserve(&req.items).await?; // rollback không trả hàng! «nInv»
    let ch = retry(3, || psp::charge(&req.card, req.total)) // timeout 2 s, thử lại KHÔNG có key «nRetry»
        .await?; // timeout ≠ thất bại: PSP có thể đã trừ tiền «nPay»
    sqlx::query("INSERT INTO orders (user_id, total, charge_id, state) VALUES ($1, $2, $3, 'PAID')") «nOrder»
        .bind(req.user_id).bind(req.total).bind(&ch.id).execute(&mut *tx).await?; «nOrder»
    mailer::send(&req.email, "Đặt hàng thành công").await?; // 150 ms… hoặc 3 s «nNotify»
    tx.commit().await?; «nCommit»
    Ok(())
}

// ✅ Cổng vào: Idempotency-Key → đơn PENDING (+ outbox) trong 1 transaction ngắn
async fn start_checkout(db: &PgPool, key: &str, req: &CheckoutReq) -> anyhow::Result<i64> {
    let mut tx = db.begin().await?;
    let id: Option<i64> = sqlx::query_scalar("INSERT INTO orders (idempotency_key, user_id, total) VALUES ($1, $2, $3) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id") «idem»
        .bind(key).bind(req.user_id).bind(req.total).fetch_optional(&mut *tx).await?; «idem»
    let Some(id) = id else { return order_id_by_key(db, key).await }; // bấm 2 lần → vẫn đơn cũ «idem»
    // cách 2, 3: sự kiện khởi động saga, ghi CÙNG transaction với đơn
    sqlx::query("INSERT INTO outbox (aggregate_id, type) VALUES ($1, 'OrderCreated')").bind(id).execute(&mut *tx).await?; «outbox»
    tx.commit().await?;
    Ok(id)
}

// Chuyển trạng thái có điều kiện + outbox, cùng một transaction
async fn transition(db: &PgPool, id: i64, from: &[&str], to: &str, event: Option<&str>) -> anyhow::Result<bool> {
    let mut tx = db.begin().await?;
    let n = sqlx::query("UPDATE orders SET state = $2, version = version + 1, updated_at = now() WHERE id = $1 AND state = ANY($3)") «transition»
        .bind(id).bind(to).bind(from).execute(&mut *tx).await?.rows_affected();
    if n == 0 { return Ok(false); } // người khác đã chuyển trước «transition»
    if let Some(e) = event {
        sqlx::query("INSERT INTO outbox (aggregate_id, type) VALUES ($1, $2)").bind(id).bind(e).execute(&mut *tx).await?; «outbox»
    }
    tx.commit().await?;
    Ok(true)
}

// Bước thanh toán: ghi ý định trước, key cố định theo đơn, timeout rõ ràng
async fn charge_step(db: &PgPool, o: &Order) -> anyhow::Result<()> {
    transition(db, o.id, &["STOCK_RESERVED"], "PAYMENT_PENDING", None).await?; // ghi ý định TRƯỚC khi gọi «payKey»
    let call = psp::charge_with_key(&o.card, o.total, &format!("order-{}-charge", o.id)); // Idempotency-Key «payKey»
    match tokio::time::timeout(Duration::from_secs(3), call).await { // dài hơn p99 của PSP «timeout»
        Err(_elapsed) => { // không biết PSP đã trừ chưa «unknown»
            transition(db, o.id, &["PAYMENT_PENDING"], "PAYMENT_UNKNOWN", None).await?; «unknown»
            Err(RetryLater.into()) // thử lại cùng key, hoặc để sweeper hỏi PSP; KHÔNG huỷ đơn «unknown»
        }
        Ok(Err(PspError::Declined)) => compensate(db, o, "card_declined").await, «compensate»
        Ok(Err(e)) => Err(e.into()), // lỗi tạm thời: retry có backoff + jitter, trong retry budget «timeout»
        Ok(Ok(_)) => transition(db, o.id, &["PAYMENT_PENDING", "PAYMENT_UNKNOWN"], "PAID", Some("OrderPaid")).await.map(|_| ()), «transition»
    }
}

// Bù trừ: làm ngược các bước đã xong; mỗi lệnh bù cũng idempotent
async fn compensate(db: &PgPool, o: &Order, _reason: &str) -> anyhow::Result<()> {
    inventory::release(&format!("order-{}", o.id)).await?; // gọi 2 lần vô hại «compensate»
    if let Some(ch) = &o.charge_id { psp::refund(ch, &format!("order-{}-refund", o.id)).await?; } // hoàn tiền «compensate»
    transition(db, o.id, &[o.state.as_str()], "CANCELLED", Some("OrderCancelled")).await.map(|_| ()) «compensate»
}

// Cách 1: vẫn đồng bộ, nhưng từng bước ngắn, có key, có trạng thái
async fn checkout_sync(db: &PgPool, key: &str, req: CheckoutReq) -> anyhow::Result<Order> {
    let id = start_checkout(db, key, &req).await?; «sync»
    let o = load_order(db, id).await?;
    if reserve_step(db, &o).await.is_ok() { «sync»
        let _ = charge_step(db, &o).await; // UNKNOWN → trả 202 "đang xác nhận thanh toán" «sync»
    }
    load_order(db, id).await // client đọc state, không đoán từ mã lỗi «sync»
}

// Cách 2: orchestrator, một consumer điều phối theo state của đơn
async fn on_saga_message(db: &PgPool, d: Delivery) -> anyhow::Result<()> {
    let o = load_order(db, order_id(&d)).await?; «orch»
    let res = match o.state.as_str() { «orch»
        "PENDING" => reserve_step(db, &o).await, // → STOCK_RESERVED + outbox «orch»
        "STOCK_RESERVED" | "PAYMENT_PENDING" | "PAYMENT_UNKNOWN" => charge_step(db, &o).await, «orch»
        "PAID" => transition(db, o.id, &["PAID"], "CONFIRMED", Some("OrderConfirmed")).await.map(|_| ()), «orch»
        _ => Ok(()),
    };
    match res { «orch»
        Ok(()) => d.ack(BasicAckOptions::default()).await?, «orch»
        Err(_) => d.nack(BasicNackOptions { requeue: true, ..Default::default() }).await?, // giao lại, cùng key «orch»
    }
    Ok(())
}

// Cách 3: choreography, mỗi service tự nghe sự kiện của service khác
async fn on_stock_reserved(db: &PgPool, e: StockReserved) -> anyhow::Result<()> { // payment-service «chor»
    charge_step(db, &e.order).await // → outbox PaymentSucceeded / PaymentFailed «chor»
}
async fn on_payment_failed(db: &PgPool, e: PaymentFailed) -> anyhow::Result<()> { // inventory-service «chor»
    release_local(db, &format!("order-{}", e.order_id)).await // tự bù phần của mình «chor»
}

// Relay outbox → RabbitMQ (at-least-once)
async fn relay_once(db: &PgPool, ch: &Channel) -> anyhow::Result<()> {
    let mut tx = db.begin().await?;
    let rows: Vec<OutboxRow> = sqlx::query_as("SELECT id, type, aggregate_id FROM outbox WHERE published_at IS NULL ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED").fetch_all(&mut *tx).await?; «relay»
    for e in &rows { publish_confirmed(ch, e).await?; } // publisher confirms «relay»
    let ids: Vec<i64> = rows.iter().map(|r| r.id).collect();
    sqlx::query("UPDATE outbox SET published_at = now() WHERE id = ANY($1)").bind(&ids).execute(&mut *tx).await?; «relay»
    tx.commit().await?;
    Ok(())
}

// Notification: consumer riêng, chống gửi trùng bằng bảng sent_notifications
async fn on_order_confirmed(db: &PgPool, e: OrderConfirmed) -> anyhow::Result<()> {
    let n = sqlx::query("INSERT INTO sent_notifications (order_id, kind) VALUES ($1, 'confirmed') ON CONFLICT DO NOTHING").bind(e.order_id).execute(db).await?.rows_affected(); «notify»
    if n == 0 { return Ok(()); } // đã gửi rồi «notify»
    mailer::send(&e.email, "Đặt hàng thành công").await // chậm 3 s cũng không chặn checkout «notify»
}

// Job dọn đơn kẹt (mỗi phút): hỏi lại PSP theo key, không đoán
async fn sweep_stuck(db: &PgPool) -> anyhow::Result<()> {
    let stuck: Vec<Order> = sqlx::query_as("SELECT id, state FROM orders WHERE state IN ('PAYMENT_PENDING', 'PAYMENT_UNKNOWN') AND updated_at < now() - interval '2 minutes' ORDER BY updated_at LIMIT 100").fetch_all(db).await?; «sweeper»
    for o in stuck {
        let Ok(res) = psp::get_by_idempotency_key(&format!("order-{}-charge", o.id)).await else { continue }; // PSP vẫn lỗi: lần quét sau «sweeper»
        if res.status == PspStatus::Succeeded { transition(db, o.id, &[o.state.as_str()], "PAID", Some("OrderPaid")).await?; } else { compensate(db, &o, "payment_not_found").await?; } «sweeper»
    }
    Ok(())
}
`,
  },
};

const SQL = `-- checkout.sql (PostgreSQL 16)
-- Trạng thái đơn:
--   PENDING → STOCK_RESERVED → PAYMENT_PENDING → PAID → CONFIRMED
--   PAYMENT_PENDING → PAYMENT_UNKNOWN (timeout) → PAID | CANCELLED
--   lỗi ở bất kỳ bước nào → CANCELLED (+ trả hàng, hoàn tiền nếu đã trừ)
CREATE TABLE orders (
  id              bigserial PRIMARY KEY,
  idempotency_key text NOT NULL UNIQUE,          -- header Idempotency-Key
  user_id         bigint NOT NULL,
  total           bigint NOT NULL,               -- VND
  state           text NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING', 'STOCK_RESERVED',
                    'PAYMENT_PENDING', 'PAYMENT_UNKNOWN', 'PAID', 'CONFIRMED', 'CANCELLED')),
  charge_id       text,
  version         int NOT NULL DEFAULT 0,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX orders_stuck ON orders (updated_at)
  WHERE state IN ('STOCK_RESERVED', 'PAYMENT_PENDING', 'PAYMENT_UNKNOWN');

-- Outbox: ghi CÙNG transaction với orders; relay đẩy lên RabbitMQ sau
CREATE TABLE outbox (
  id           bigserial PRIMARY KEY,
  aggregate_id bigint NOT NULL,
  type         text NOT NULL,                  -- OrderCreated, OrderPaid, OrderConfirmed…
  payload      jsonb NOT NULL DEFAULT '{}',
  created_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);
CREATE INDEX outbox_pending ON outbox (id) WHERE published_at IS NULL;

-- Cổng vào: bấm 2 lần cùng key → 0 dòng mới, trả lại đơn cũ
INSERT INTO orders (idempotency_key, user_id, total) VALUES ($1, $2, $3)
ON CONFLICT (idempotency_key) DO NOTHING RETURNING id;

-- Inventory service (DB riêng): giữ hàng theo order, gọi lại vô hại
INSERT INTO reservations (order_key, sku, qty, expires_at)
VALUES ($1, $2, $3, now() + interval '15 minutes')
ON CONFLICT (order_key, sku) DO NOTHING;

-- Chuyển trạng thái có điều kiện: 0 dòng = người khác đã chuyển rồi
UPDATE orders SET state = 'PAID', charge_id = $2, version = version + 1, updated_at = now()
WHERE id = $1 AND state IN ('PAYMENT_PENDING', 'PAYMENT_UNKNOWN');

-- Relay outbox (mỗi 100 ms; chạy nhiều bản song song vẫn an toàn)
BEGIN;
SELECT id, type, aggregate_id, payload FROM outbox
WHERE published_at IS NULL ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED;
-- … publish lên RabbitMQ, chờ publisher confirm …
UPDATE outbox SET published_at = now() WHERE id = ANY($1);
COMMIT;

-- Sweeper (mỗi phút): đơn kẹt quá 2 phút → hỏi PSP theo idempotency key
SELECT id, state FROM orders
WHERE state IN ('PAYMENT_PENDING', 'PAYMENT_UNKNOWN')
  AND updated_at < now() - interval '2 minutes'
ORDER BY updated_at LIMIT 100;

-- Grafana: số đơn theo trạng thái và đơn kẹt lâu nhất
SELECT state, count(*), max(now() - updated_at) AS oldest
FROM orders WHERE updated_at > now() - interval '1 day' GROUP BY state;
SELECT now() - min(created_at) AS outbox_lag FROM outbox WHERE published_at IS NULL;
`;

/* ---------------- Mô phỏng ---------------- */

const STRAT_NAME: Record<Strategy, string> = {
  sync: 'Đồng bộ + key + sweeper',
  orch: 'Saga orchestration',
  chor: 'Saga choreography',
};
const FAIL_NAME: Record<Failure, string> = {
  'psp-timeout': 'PSP timeout',
  declined: 'thẻ bị từ chối',
  crash: 'pod chết',
  'notify-slow': 'email chậm',
};
const parseStrat = (v: unknown): Strategy => (v === 'sync' || v === 'chor' ? v : 'orch');
const parseFail = (v: unknown): Failure => (v === 'declined' || v === 'crash' || v === 'notify-slow' ? v : 'psp-timeout');
const parseRps = (v: unknown) => Math.max(50, Math.min(400, Number(v ?? 200) || 200));

const HAPPY_SPANS: Span[] = [
  { k: 'POST /checkout', s: 0, d: HAPPY, tone: 'app', t: `${HAPPY} ms` },
  { k: 'inventory.reserve', s: 0, d: T_INV, tone: 'hw', t: `${T_INV} ms` },
  { k: 'psp.charge', s: T_INV, d: T_PSP, tone: 'net', t: `${T_PSP} ms` },
  { k: 'orders INSERT', s: T_INV + T_PSP, d: T_ORD, tone: 'kernel', t: `${T_ORD} ms` },
  { k: 'notify.email', s: T_INV + T_PSP + T_ORD, d: T_NOTI, tone: 'dns', t: `${T_NOTI} ms` },
];

function build(inputs: Record<string, unknown>) {
  const strat = parseStrat(inputs.strategy);
  const fail = parseFail(inputs.failure);
  const rps = parseRps(inputs.rps);
  const n = nums(rps);
  const saga = strat !== 'sync';

  const r = recorder<S>({
    phase: '① Bài toán',
    mode: 'sim',
    traceTitle: 'Trace (Jaeger)',
    scale: 1000,
    spans: [],
    marks: [],
    rows: [],
    orders: [],
    side: [
      { w: 'kho', v: 'SKU-42 (laptop): còn 120' },
      { w: 'PSP', v: '(chưa có giao dịch)' },
    ],
    gauges: [
      { label: 'DB pool', used: 0, max: POOL, text: `0 / ${POOL}`, tone: 'kernel' },
      { label: 'Worker thread', used: 0, max: THREADS, text: `0 / ${THREADS}`, tone: 'app' },
    ],
    stats: {
      p99: st('–'),
      pool: st(`0 / ${POOL}`),
      dbl: st('0'),
      orphan: st('0'),
      stuck: st('–'),
      queue: st('–'),
    },
  });
  // chèn theo thứ tự thời gian (chuỗi giờ cùng định dạng so sánh được theo từ điển)
  let seq = 0;
  const ev = (t: string, w: string, e: string, tone: Tone = 'muted') => {
    const rows = r.state.rows;
    const i = rows.findIndex((x) => x.t > t);
    rows.splice(i < 0 ? rows.length : i, 0, { t, w, e, tone, n: ++seq });
  };
  const gauge = (s: S, i: number, used: number, tone: Tone) => {
    const g = s.gauges[i];
    g.used = Math.min(used, g.max);
    g.text = used > g.max ? `đầy · chờ ${fmt(used - g.max)}` : `${fmt(used)} / ${fmt(g.max)}`;
    g.tone = tone;
  };
  const trace = (s: S, title: string, scale: number, spans: Span[], marks: Mark[] = []) => {
    s.traceTitle = title;
    s.scale = scale;
    s.spans = spans;
    s.marks = marks;
  };

  /* ---------- ① Bài toán ---------- */
  r.step(
    {
      title: `Giờ vàng: ${fmt(rps)} checkout mỗi giây`,
      note: (
        <>
          <p>
            Shop đồ điện tử, flash deal 20:00. Checkout đi qua <b>4 service</b>: <b>inventory</b> (giữ hàng, DB riêng), <b>payment</b> (gọi
            cổng thanh toán PSP bên ngoài), <b>order</b> (bảng <code>orders</code> trên Postgres primary + 1 replica) và <b>notification</b>{' '}
            (email/SMS qua provider). <code>checkout-api</code> chạy {INST} instance sau load balancer, mỗi instance 200 worker thread và pool{' '}
            {POOL / INST} kết nối Postgres. Có Redis, RabbitMQ, Prometheus/Grafana và Jaeger.
          </p>
          <p>
            Đỉnh {fmt(rps)} checkout/giây, đơn trung bình {money(AMT)}. Yêu cầu: p99 &lt; 1,5 s; <b>không bao giờ trừ tiền 2 lần</b>; mọi
            khoản đã trừ phải có đơn (hoặc được hoàn); <b>không đơn nào kẹt</b> quá 5 phút mà không ai biết.
          </p>
        </>
      ),
      log: log.app(`${fmt(rps)} checkout/s · ${INST} instance · pool ${POOL} · 4 service`),
    },
    (s) => {
      s.stats.p99 = st('SLO < 1,5 s', 'app');
    },
  );

  r.step(
    {
      title: `Một checkout bình thường: ${HAPPY} ms`,
      note: (
        <>
          <p>
            Trace trong Jaeger: giữ hàng {T_INV} ms, PSP {T_PSP} ms, ghi đơn {T_ORD} ms, gửi email {T_NOTI} ms. Gọi nối tiếp nên{' '}
            <b>độ trễ = tổng</b> các chặng: {HAPPY} ms.
          </p>
          <p>
            Độ sẵn sàng thì ngược lại: <b>nhân</b> với nhau. Mỗi service 99,9% thì cả chuỗi còn 0,999⁴ ≈ 99,6%: cứ 1.000 checkout có khoảng 4
            cái hỏng, chỉ vì chuỗi dài. Đó là cái giá đầu tiên của chuỗi gọi đồng bộ.
          </p>
        </>
      ),
      log: log.app(`trace: reserve ${T_INV} + charge ${T_PSP} + insert ${T_ORD} + email ${T_NOTI} = ${HAPPY} ms`),
    },
    (s) => {
      s.phase = '① Đường đi bình thường';
      trace(s, 'Trace POST /checkout (Jaeger)', 1000, HAPPY_SPANS);
      ev('20:00:00.000', 'checkout', 'POST /checkout · chị Lan', 'app');
      ev('20:00:00.030', 'inventory', 'giữ 1 × SKU-42', 'hw');
      ev('20:00:00.450', 'psp', 'charge OK ch_91', 'net');
      ev('20:00:00.625', 'notify', 'email gửi xong → 200 OK', 'dns');
      s.orders = [{ id: '#1001', st: 'PAID', ch: 'ch_91', tone: 'ok' }];
      s.side = [
        { w: 'kho', v: 'SKU-42: còn 119 (giữ 1)' },
        { w: 'PSP', v: `ch_91 SUCCEEDED ${dec(AMT / 1e6, 2)} tr`, tone: 'ok' },
      ];
      s.stats.p99 = st('1,3 s', 'ok');
    },
  );

  /* ---------- ② Ngây thơ ---------- */
  r.step(
    {
      title: 'Code ngây thơ: một transaction ôm 4 lời gọi mạng',
      note: (
        <>
          <p>
            Bản đầu tiên rất "gọn": mở transaction, gọi inventory, gọi PSP (bọc <code>retry(3)</code> cho chắc), INSERT đơn, gửi email, rồi
            COMMIT. Nếu có lỗi thì rollback, coi như chưa có gì.
          </p>
          <p>
            Ba giả định ngầm đều sai: (1) connection DB rảnh trong lúc chờ mạng; (2) rollback DB "huỷ" được việc đã làm ở service khác; (3)
            timeout nghĩa là thất bại. Theo định luật Little, số connection bị giữ = {fmt(rps)}/s × {dec(HAPPY / 1000, 3)} s ≈{' '}
            <b>{fmt(n.naiveConn)}</b> trên {POOL}
            {n.naiveConn > POOL ? ': ngay lúc bình thường pool đã không đủ!' : '. Lúc bình thường vẫn chạy.'}
          </p>
        </>
      ),
      code: 'checkout:@nBegin,@nInv,@nRetry,@nPay,@nOrder,@nNotify,@nCommit',
      log: log.app(`pool đang dùng ≈ ${fmt(rps)} × ${dec(HAPPY / 1000, 3)} s = ${fmt(n.naiveConn)} / ${POOL}`),
    },
    (s) => {
      s.phase = '② Code ngây thơ: chuỗi đồng bộ';
      gauge(s, 0, n.naiveConn, n.naiveConn > POOL ? 'danger' : n.naiveConn > POOL * 0.7 ? 'kernel' : 'ok');
      gauge(s, 1, n.naiveConn, 'ok');
      s.stats.pool = st(`${fmt(Math.min(n.naiveConn, POOL))} / ${POOL}`, n.naiveConn > POOL ? 'danger' : 'kernel');
    },
  );

  r.step(
    {
      title: '20:05: provider email chậm, 150 ms → 3 s',
      note: (
        <>
          <p>
            Provider email bị quá tải, mỗi lần gửi mất <b>3 giây</b>. Email là việc phụ, nhưng nó nằm <b>giữa</b> transaction và response: cả
            checkout giờ mất {fmt(SLOW)} ms. Khách đã bị trừ tiền nhưng vẫn nhìn vòng quay.
          </p>
          <p>Một service chậm, cả chuỗi chậm theo. Service đứng sau cùng, ít quan trọng nhất, lại quyết định trải nghiệm của checkout.</p>
        </>
      ),
      code: 'checkout:@nNotify,@nCommit',
      log: log.warn(`notify.email p99 = 3.000 ms → checkout = ${fmt(SLOW)} ms`),
    },
    (s) => {
      trace(s, 'Trace POST /checkout lúc 20:05', 4000, [
        { k: 'POST /checkout', s: 0, d: SLOW, tone: 'danger', t: `${fmt(SLOW)} ms` },
        { k: 'inventory.reserve', s: 0, d: T_INV, tone: 'hw', t: `${T_INV} ms` },
        { k: 'psp.charge', s: T_INV, d: T_PSP, tone: 'net', t: `${T_PSP} ms` },
        { k: 'orders INSERT', s: T_INV + T_PSP, d: T_ORD, tone: 'kernel', t: `${T_ORD} ms` },
        { k: 'notify.email', s: T_INV + T_PSP + T_ORD, d: 3000, tone: 'danger', t: '3.000 ms' },
      ]);
      s.rows = [];
      ev('20:05:00.000', 'checkout', 'POST /checkout · anh Minh', 'app');
      ev('20:05:00.475', 'checkout', 'INSERT xong, tx vẫn mở', 'kernel');
      ev('20:05:03.475', 'notify', 'email xong sau 3 s', 'danger');
      ev('20:05:03.476', 'checkout', 'COMMIT → 200 OK', 'app');
      s.orders = [{ id: '#1002', st: '(chưa commit)', ch: 'ch_93', tone: 'kernel' }];
      s.stats.p99 = st(`${dec(SLOW / 1000)} s`, 'danger');
    },
  );

  r.step(
    {
      title: `Pool cạn: cần ${fmt(n.needSlow)} kết nối, chỉ có ${POOL}`,
      note: (
        <>
          <p>
            Mỗi request giữ connection {dec(SLOW / 1000)} s. Định luật Little: cần {fmt(rps)} × {dec(SLOW / 1000)} ≈ <b>{fmt(n.needSlow)}</b>{' '}
            kết nối. Pool chỉ có {POOL}, nên trần thông lượng tụt xuống {POOL} / {dec(SLOW / 1000)} ≈ <b>{CAP_SLOW} checkout/s</b>. Mỗi giây
            có thêm {fmt(rps - CAP_SLOW)} request phải xếp hàng chờ connection.
          </p>
          <p>
            Sau 30 giây (connectionTimeout của HikariCP / pool) hàng chờ đã dài khoảng {fmt(n.pending30)} request, và chúng bắt đầu nhận lỗi{' '}
            <code>Connection is not available, request timed out after 30000ms</code>. p99 = 30 s. Grafana:{' '}
            <code>hikaricp_connections_pending</code> dựng đứng, CPU của Postgres lại thấp: DB không bận, connection chỉ bị giữ để chờ email.
          </p>
        </>
      ),
      code: 'checkout:@nBegin,@nCommit',
      log: [log.warn(`cần ${fmt(n.needSlow)} conn / có ${POOL} → tối đa ${CAP_SLOW} req/s`), log.warn('HikariPool: Connection is not available (30000 ms)')],
    },
    (s) => {
      trace(s, 'Trace một request lúc 20:05:40', 32000, [
        { k: 'POST /checkout', s: 0, d: 30000, tone: 'danger', t: '500 sau 30 s' },
        { k: 'pool.getConnection', s: 0, d: 30000, tone: 'muted', t: 'chờ 30.000 ms' },
      ], [{ at: 30000, t: 'connectionTimeout', tone: 'danger' }]);
      ev('20:05:30', 'checkout', `pool ${POOL}/${POOL}, chờ ${fmt(n.pending30)}`, 'danger');
      ev('20:05:40', 'checkout', 'HikariPool timeout → 500', 'danger');
      gauge(s, 0, POOL + n.pending30, 'danger');
      gauge(s, 1, Math.min(THREADS, CAP_SLOW * 3.5 + n.pending30), 'danger');
      s.stats.p99 = st('30 s (timeout)', 'danger');
      s.stats.pool = st(`${POOL} / ${POOL} · chờ ${fmt(n.pending30)}`, 'danger');
    },
  );

  r.step(
    {
      title: 'Sự cố lan: trang sản phẩm cũng chết, khách bấm lại',
      note: (
        <>
          <p>
            Các request chờ connection vẫn chiếm <b>worker thread</b>. {THREADS} thread của {INST} instance đầy sau vài giây, nên cả{' '}
            <code>GET /products</code> (không liên quan gì tới email) cũng không còn thread để chạy: load balancer trả 503. Health check{' '}
            <code>/healthz</code> chậm, Kubernetes restart pod, pod mới vào là đầy ngay.
          </p>
          <p>
            Khách thấy vòng quay 10 giây thì bấm "Đặt hàng" lần nữa; app mobile cũng tự retry. Tải gấp đôi đổ vào hệ thống đang nghẹt:{' '}
            <b>retry storm</b>. Đây là cascading failure kinh điển: một phụ thuộc chậm, không có timeout ngắn và không có vách ngăn (bulkhead).
          </p>
        </>
      ),
      log: [log.warn(`worker thread ${THREADS}/${THREADS} · GET /products 503`), log.warn(`tải vào ≈ ${fmt(rps * 2)} req/s (khách + app retry)`)],
    },
    (s) => {
      ev('20:05:45', 'LB', 'GET /products → 503', 'danger');
      ev('20:05:50', 'client', `bấm lại: ${fmt(rps * 2)} req/s`, 'danger');
      gauge(s, 1, THREADS + rps * 2, 'danger');
      s.stats.queue = st('không có hàng đợi', 'danger');
    },
  );

  r.step(
    {
      title: '21:00: PSP chậm, có lần mất 2,3 s; timeout 2 s',
      note: (
        <>
          <p>
            Email đã ổn. Giờ tới lượt PSP: p99 tăng lên 2,5 s trong 5 phút. Client gọi PSP timeout 2 s. Request của chị Lan: PSP{' '}
            <b>trừ tiền thành công ở giây 2,3</b>, nhưng ta đã bỏ cuộc ở giây 2,0.
          </p>
          <p>
            Timeout không phải thất bại. Một lời gọi qua mạng có <b>3 kết cục</b>: thành công, thất bại, và <b>không biết</b>. Code ngây thơ chỉ
            có 2 nhánh, nên nó coi "không biết" là "thất bại".
          </p>
        </>
      ),
      code: 'checkout:@nRetry,@nPay',
      log: log.warn('psp.charge: context deadline exceeded (2 s) · PSP: ch_91 SUCCEEDED lúc 2,3 s'),
    },
    (s) => {
      s.phase = '② PSP chậm: timeout ≠ thất bại';
      trace(s, 'Trace POST /checkout lúc 21:00', 3000, [
        { k: 'POST /checkout', s: 0, d: 2030, tone: 'app', t: 'đang chạy…' },
        { k: 'inventory.reserve', s: 0, d: T_INV, tone: 'hw', t: `${T_INV} ms` },
        { k: 'psp.charge #1', s: T_INV, d: 2000, tone: 'danger', t: 'timeout 2 s' },
        { k: 'PSP (phía họ)', s: T_INV, d: 2300, tone: 'muted', t: 'SUCCEEDED 2,3 s' },
      ], [{ at: 2030, t: 'timeout 2 s', tone: 'danger' }]);
      s.rows = [];
      ev('21:00:00.000', 'checkout', 'POST /checkout · chị Lan', 'app');
      ev('21:00:02.030', 'checkout', 'psp.charge timeout', 'danger');
      ev('21:00:02.330', 'psp', 'ch_91 SUCCEEDED (ta không biết)', 'net');
      s.orders = [];
      s.side = [
        { w: 'kho', v: 'SKU-42: giữ 1' },
        { w: 'PSP', v: 'ch_91 SUCCEEDED 1,25 tr', tone: 'net' },
      ];
      gauge(s, 0, Math.round(rps * 1.2), rps * 1.2 > POOL ? 'danger' : 'kernel');
      gauge(s, 1, Math.round(rps * 1.2), 'ok');
      s.stats.p99 = st('2,5 s', 'danger');
      s.stats.pool = st(`${fmt(Math.min(POOL, rps * 1.2))} / ${POOL}`, rps * 1.2 > POOL ? 'danger' : 'kernel');
      s.stats.queue = st('–');
    },
  );

  r.step(
    {
      title: 'retry(3) không key: chị Lan bị trừ tiền 2 lần',
      note: (
        <>
          <p>
            <code>retry</code> gửi lại y nguyên yêu cầu charge. Với PSP, đây là một giao dịch <b>mới</b>: ch_92, thêm {money(AMT)}. Đơn
            #1003 được ghi với ch_92; ch_91 trôi nổi, không ai biết.
          </p>
          <p>
            Trong 5 phút sự cố có {fmt(rps * 300)} lần charge, khoảng 10% chạm timeout 2 s, và phần lớn trong số đó thật ra đã thành công: ước
            tính <b>{fmt(n.dbl)} khách bị trừ 2 lần</b>, {money(n.dbl * AMT)} phải hoàn tay, kèm cả nghìn cuộc gọi tổng đài.
          </p>
        </>
      ),
      code: 'checkout:@nRetry,@nPay,@nOrder',
      log: [log.warn('retry #2 → PSP tạo ch_92 (giao dịch mới)'), log.warn(`≈ ${fmt(n.dbl)} khách bị trừ 2 lần · ${money(n.dbl * AMT)}`)],
    },
    (s) => {
      trace(s, 'Trace POST /checkout lúc 21:00', 3000, [
        { k: 'POST /checkout', s: 0, d: 2560, tone: 'app', t: '200 OK · 2,56 s' },
        { k: 'inventory.reserve', s: 0, d: T_INV, tone: 'hw', t: `${T_INV} ms` },
        { k: 'psp.charge #1', s: T_INV, d: 2000, tone: 'danger', t: 'timeout 2 s' },
        { k: 'PSP (phía họ)', s: T_INV, d: 2300, tone: 'muted', t: 'ch_91 2,3 s' },
        { k: 'psp.charge #2', s: 2030, d: 480, tone: 'danger', t: 'ch_92' },
      ], [{ at: 2030, t: 'timeout 2 s', tone: 'danger' }]);
      ev('21:00:02.510', 'psp', 'retry → ch_92 SUCCEEDED', 'danger');
      ev('21:00:02.560', 'checkout', '#1003 PAID (ch_92)', 'app');
      s.orders = [{ id: '#1003', st: 'PAID', ch: 'ch_92', tone: 'danger' }];
      s.side = [
        { w: 'kho', v: 'SKU-42: giữ 1' },
        { w: 'PSP', v: 'ch_91 SUCCEEDED 1,25 tr', tone: 'danger' },
        { w: 'PSP', v: 'ch_92 SUCCEEDED 1,25 tr', tone: 'danger' },
      ];
      s.stats.dbl = st(`≈ ${fmt(n.dbl)}`, 'danger');
    },
  );

  r.step(
    {
      title: 'Deploy giữa sự cố: tiền đã trừ, đơn không có',
      note: (
        <>
          <p>
            21:02, rolling restart {INST} pod để "chữa cháy". Request nào đang chờ PSP thì bị giết: transaction rollback, <b>không có dòng
            orders nào</b>, nhưng PSP vẫn hoàn tất lệnh trừ tiền. Mỗi lúc có khoảng {fmt(rps)} × {dec(T_PSP / 1000, 2)} s ≈{' '}
            <b>{fmt(n.orphan)}</b> lời gọi PSP đang bay, nên khoảng {fmt(n.orphan)} khách mất tiền mà không có đơn.
          </p>
          <p>
            Thêm một lỗ nữa: khi PSP từ chối thẻ, rollback chỉ huỷ phần trong Postgres. Hàng đã giữ ở <b>inventory</b> (DB khác) không ai
            trả: kho "rò" dần, sản phẩm báo hết trong khi vẫn còn.
          </p>
        </>
      ),
      code: 'checkout:@nBegin,@nInv,@nCommit',
      log: [log.warn(`SIGTERM giữa lời gọi PSP → ${fmt(n.orphan)} khoản trừ không có đơn`), log.warn('card_declined → rollback, inventory vẫn giữ hàng')],
    },
    (s) => {
      ev('21:02:00', 'k8s', 'rolling restart, giết request', 'danger');
      ev('21:02:00', 'psp', `${fmt(n.orphan)} charge vẫn SUCCEEDED`, 'danger');
      s.orders = [
        { id: '#1003', st: 'PAID', ch: 'ch_92', tone: 'danger' },
        { id: '(không có)', st: '–', ch: 'ch_97', tone: 'danger' },
      ];
      s.side = [
        { w: 'kho', v: 'SKU-42: giữ 1 cho đơn không tồn tại', tone: 'danger' },
        { w: 'PSP', v: 'ch_97 SUCCEEDED, không có đơn', tone: 'danger' },
      ];
      s.stats.orphan = st(`≈ ${fmt(n.orphan)}`, 'danger');
      s.stats.stuck = st('không đo được', 'danger');
    },
  );

  r.step(
    {
      title: 'Gốc rễ: 5 thứ code ngây thơ thiếu',
      note: (
        <>
          <ol>
            <li>Giữ transaction và connection trong lúc chờ mạng: pool cạn theo service chậm nhất.</li>
            <li>Không có <b>idempotency key</b> cho từng chặng: retry thành lệnh mới.</li>
            <li>Không có <b>trạng thái trung gian</b> (PAYMENT_PENDING, UNKNOWN): crash hay timeout là mất dấu.</li>
            <li>Rollback DB không huỷ được việc ở service khác: cần <b>bù trừ</b> (trả hàng, hoàn tiền).</li>
            <li>Việc phụ (email) nằm trên đường đi đồng bộ: nên đẩy qua <b>outbox + hàng đợi</b>.</li>
          </ol>
          <p>
            Không có transaction nào bao được cả Postgres, inventory và PSP. 2PC thì PSP không hỗ trợ. Hướng đúng là <b>saga</b>: chuỗi
            bước cục bộ, mỗi bước có lệnh bù, và một state machine ghi lại mình đang ở đâu.
          </p>
        </>
      ),
      code: 'checkout.sql:2-5',
      log: log.app(`chọn cách sửa: ${STRAT_NAME[strat]}`),
    },
    (s) => {
      s.phase = '② Gốc rễ';
    },
  );

  /* ---------- ③ Cách sửa ---------- */
  const reset = (s: S) => {
    s.phase = `③ ${STRAT_NAME[strat]}`;
    s.rows = [];
    s.orders = [];
    s.side = [
      { w: 'kho', v: 'SKU-42 (laptop): còn 120' },
      { w: 'PSP', v: '(chưa có giao dịch)' },
    ];
    s.spans = [];
    s.marks = [];
    gauge(s, 0, n.fixConn, 'ok');
    gauge(s, 1, saga ? Math.ceil(rps * 0.012) : Math.ceil(rps * 0.5), 'ok');
    s.stats = {
      p99: st('–'),
      pool: st(`≈ ${n.fixConn} / ${POOL}`, 'ok'),
      dbl: st('0', 'ok'),
      orphan: st('0', 'ok'),
      stuck: st('0', 'ok'),
      queue: st('≈ 0', 'ok'),
    };
  };
  const sideSet = (s: S, w: string, v: string, tone?: Tone) => {
    const i = s.side.findIndex((x) => x.w === w);
    if (i >= 0) s.side[i] = { w, v, tone };
    else s.side.push({ w, v, tone });
  };
  const ord = (s: S, stt: string, ch = '–', tone: Tone = 'kernel') => {
    s.orders = [{ id: '#1001', st: stt, ch, tone }];
  };
  const B = fail === 'crash' ? '21:02:00' : '21:00:00';
  const TD = fail === 'psp-timeout' ? '21:00:04' : fail === 'crash' ? (strat === 'sync' ? '21:04:00' : '21:02:05') : B;
  const W1 = strat === 'sync' ? 'checkout' : strat === 'orch' ? 'saga' : 'payment';

  // F1: giới thiệu cách sửa
  r.step(
    {
      title:
        strat === 'sync'
          ? 'Cách 1: vẫn đồng bộ, nhưng mỗi bước có key và trạng thái'
          : strat === 'orch'
            ? 'Cách 2: Saga orchestration, trả 202 rồi điều phối'
            : 'Cách 3: Saga choreography, các service nghe sự kiện',
      note:
        strat === 'sync' ? (
          <>
            <p>
              Khách vẫn chờ tới khi PSP trả lời, nhưng: mỗi bước là một <b>transaction ngắn</b> (vài ms), không giữ connection khi gọi mạng;
              mỗi lời gọi có <b>idempotency key</b> và <b>timeout</b> riêng; đơn có <b>state machine</b>; email đi qua <b>outbox</b>; một{' '}
              <b>sweeper</b> dọn đơn kẹt.
            </p>
            <p>Ít hạ tầng mới nhất. Nhưng độ trễ của khách vẫn = inventory + PSP + ghi đơn, và thread vẫn bị giữ khi PSP chậm.</p>
          </>
        ) : strat === 'orch' ? (
          <>
            <p>
              API chỉ ghi đơn <code>PENDING</code> + sự kiện vào outbox rồi trả <b>202 Accepted</b> kèm order id. Một <b>orchestrator</b>{' '}
              (consumer RabbitMQ) đọc state của đơn và quyết định bước kế tiếp: giữ hàng → thanh toán → xác nhận, hoặc bù trừ. Client xem kết
              quả bằng polling/WebSocket.
            </p>
            <p>Toàn bộ luồng nằm ở một chỗ, dễ đọc, dễ trả lời "đơn #1001 đang kẹt ở đâu".</p>
          </>
        ) : (
          <>
            <p>
              Không ai điều phối. Order ghi <code>OrderCreated</code>; inventory nghe và phát <code>StockReserved</code>; payment nghe và phát{' '}
              <code>PaymentSucceeded</code>/<code>PaymentFailed</code>; order và notification nghe tiếp. Mỗi service có outbox riêng.
            </p>
            <p>
              Các service lỏng lẻo với nhau, thêm bên nghe mới (analytics, loyalty) không phải sửa ai. Cái giá: luồng nằm rải rác ở 4 codebase,
              muốn biết đơn đang ở đâu phải ghép trace.
            </p>
          </>
        ),
      code: strat === 'sync' ? 'checkout:@sync' : strat === 'orch' ? 'checkout:@orch' : 'checkout:@chor',
      log: log.ok(`${STRAT_NAME[strat]} · kịch bản: ${FAIL_NAME[fail]}`),
    },
    (s) => {
      reset(s);
      trace(s, 'Trace sẽ hiện từng bước bên dưới', 1000, []);
    },
  );

  // F2: Idempotency key ở cổng vào
  r.step(
    {
      title: 'Idempotency-Key ở cổng vào: bấm 2 lần vẫn 1 đơn',
      note: (
        <>
          <p>
            Client sinh <code>Idempotency-Key: chk_7f3a…</code> khi mở trang thanh toán và gửi kèm mọi lần bấm. Cột{' '}
            <code>idempotency_key</code> có UNIQUE: <code>INSERT … ON CONFLICT DO NOTHING RETURNING id</code>. Lần bấm thứ hai nhận 0 dòng, trả
            lại đơn #1001 có sẵn.
          </p>
          <p>
            {saga
              ? 'Cùng transaction đó ghi một dòng outbox OrderCreated. Đơn và sự kiện cùng commit hoặc cùng mất: không bao giờ có đơn mà saga không chạy. API trả 202 sau khoảng 12 ms.'
              : 'Transaction này chỉ vài ms; connection trả về pool ngay, không chờ ai.'}
          </p>
        </>
      ),
      code: saga ? 'checkout:@idem,@outbox' : 'checkout:@idem',
      log: [log.app('INSERT orders … ON CONFLICT (idempotency_key) → id 1001'), log.ok('bấm lần 2 → 0 dòng → trả #1001')],
    },
    (s) => {
      ev(`${B}.000`, 'checkout', 'POST key=chk_7f3a → #1001', 'app');
      s.stats.p99 = saga ? st('25 ms (202)', 'ok') : st('–');
      ev(`${B}.400`, 'checkout', 'bấm lại, cùng key → #1001', 'ok');
      ord(s, 'PENDING');
      if (saga) {
        sideSet(s, 'outbox', '#501 OrderCreated', 'dns');
        trace(s, 'Trace POST /checkout', 1000, [{ k: 'POST /checkout', s: 0, d: 12, tone: 'ok', t: '202 · 12 ms' }]);
      } else {
        trace(s, 'Trace POST /checkout', 1000, [
          { k: 'POST /checkout', s: 0, d: 6, tone: 'app', t: 'đang chạy…' },
          { k: 'INSERT orders', s: 0, d: 5, tone: 'kernel', t: '5 ms' },
        ]);
      }
    },
  );

  // F3: giữ hàng
  r.step(
    {
      title: 'Giữ hàng với key order-1001',
      note: (
        <>
          <p>
            {strat === 'sync'
              ? 'Checkout gọi inventory với timeout 300 ms và key order-1001. '
              : strat === 'orch'
                ? 'Relay đẩy OrderCreated lên RabbitMQ; orchestrator nhận, thấy đơn PENDING, gọi inventory với key order-1001. '
                : 'Inventory-service nghe OrderCreated, tự giữ hàng trong DB của nó và ghi StockReserved vào outbox của nó. '}
            Bên inventory: <code>INSERT INTO reservations … ON CONFLICT (order_key, sku) DO NOTHING</code>, hết hạn sau 15 phút. Gọi lại 5
            lần vẫn chỉ giữ 1 cái.
          </p>
          <p>
            Đơn chuyển <code>PENDING → STOCK_RESERVED</code> bằng UPDATE có điều kiện <code>WHERE state = 'PENDING'</code>: hai worker cùng xử
            lý một message thì chỉ một người đi tiếp.
          </p>
        </>
      ),
      code: strat === 'chor' ? 'checkout.sql:36-38' : 'checkout:@transition',
      log: log.app('reservations ON CONFLICT DO NOTHING · PENDING → STOCK_RESERVED'),
    },
    (s) => {
      ev(`${B}.030`, strat === 'chor' ? 'inventory' : W1 === 'saga' ? 'saga' : 'checkout', 'reserve key=order-1001', 'hw');
      ord(s, 'STOCK_RESERVED');
      sideSet(s, 'kho', 'SKU-42: giữ 1 · order-1001 · 15 phút', 'hw');
      if (saga) sideSet(s, 'outbox', '#502 StockReserved', 'dns');
      s.spans = [...s.spans, { k: 'inventory.reserve', s: saga ? 20 : 6, d: T_INV, tone: 'hw', t: `${T_INV} ms` }];
    },
  );

  // F4: ghi ý định + gọi PSP
  const pspStart = saga ? 60 : 40;
  r.step(
    {
      title: 'Ghi PAYMENT_PENDING trước, rồi gọi PSP với key cố định',
      note: (
        <>
          <p>
            Trước khi gọi PSP, đơn chuyển sang <code>PAYMENT_PENDING</code> và commit. Đây là "ghi ý định": nếu pod chết ngay sau đó, DB vẫn
            biết có một lệnh trừ tiền <i>có thể</i> đã đi.
          </p>
          <p>
            Lời gọi mang <code>Idempotency-Key: order-1001-charge</code> (key theo <b>đơn</b>, không sinh mới mỗi lần thử) và timeout <b>3 s</b>,
            dài hơn p99 của PSP (2,5 s lúc sự cố) để không tự cắt các lệnh sắp thành công. PSP lưu key: cùng key thì trả lại kết quả cũ, không
            trừ lần nữa.
          </p>
        </>
      ),
      code: 'checkout:@payKey,@timeout',
      log: log.app('STOCK_RESERVED → PAYMENT_PENDING · charge key=order-1001-charge timeout=3s'),
    },
    (s) => {
      ev(`${B}.060`, W1, 'PAYMENT_PENDING → psp.charge', 'net');
      ord(s, 'PAYMENT_PENDING');
    },
  );

  const finalSpans = (s: S, pspD: number, extra: Span[] = []) => {
    const pEnd = pspStart + pspD;
    const user: Span = saga
      ? { k: 'POST /checkout', s: 0, d: 12, tone: 'ok', t: '202 · 12 ms' }
      : { k: 'POST /checkout', s: 0, d: pEnd + 15, tone: 'app', t: `${fmt(pEnd + 15)} ms` };
    s.spans = [
      user,
      { k: 'inventory.reserve', s: saga ? 20 : 6, d: T_INV, tone: 'hw', t: `${T_INV} ms` },
      ...extra,
      { k: 'PAID → CONFIRMED', s: pEnd + (saga ? 10 : 2), d: 12, tone: 'kernel', t: '+ outbox' },
    ];
  };

  /* ---- kịch bản sự cố ---- */
  if (fail === 'psp-timeout') {
    r.step(
      {
        title: 'PSP trừ tiền ở 3,2 s, ta đã timeout ở 3 s',
        note: (
          <>
            <p>
              Lần này PSP còn chậm hơn: trừ tiền xong ở giây 3,2. Timeout 3 s bắn trước. Thay vì báo lỗi hay huỷ đơn, code chuyển đơn sang{' '}
              <code>PAYMENT_UNKNOWN</code>: "có thể đã trừ, chưa biết".
            </p>
            <p>
              {strat === 'sync'
                ? 'Khách nhận 202 "Đang xác nhận thanh toán" kèm link theo dõi đơn, không phải 500. Màn hình không mời khách bấm lại.'
                : 'Message được nack và giao lại sau backoff. Khách vẫn đang nhìn trang "Đang xử lý" từ lúc nhận 202.'}{' '}
              Trong 5 phút sự cố có khoảng <b>{fmt(n.unknown)}</b> đơn rơi vào UNKNOWN (1% số charge, nhờ timeout 3 s thay vì 2 s).
            </p>
          </>
        ),
        code: 'checkout:@unknown',
        log: [log.warn('psp.charge: timeout 3 s'), log.app('PAYMENT_PENDING → PAYMENT_UNKNOWN (không huỷ)')],
      },
      (s) => {
        s.traceTitle = 'Trace của đơn #1001';
        s.scale = 4500;
        s.spans = [
          ...s.spans.filter((x) => x.k !== 'POST /checkout'),
          { k: 'psp.charge #1', s: pspStart, d: 3000, tone: 'danger', t: 'timeout 3 s' },
          { k: 'PSP (phía họ)', s: pspStart, d: 3200, tone: 'muted', t: 'ch_91 lúc 3,2 s' },
        ];
        s.marks = [{ at: pspStart + 3000, t: 'timeout 3 s', tone: 'danger' }];
        ev('21:00:03.060', W1, 'timeout → PAYMENT_UNKNOWN', 'kernel');
        ev('21:00:03.260', 'psp', 'ch_91 SUCCEEDED', 'net');
        ord(s, 'PAYMENT_UNKNOWN', '?', 'kernel');
        sideSet(s, 'PSP', 'key order-1001-charge → ch_91 SUCCEEDED', 'net');
        s.stats.p99 = strat === 'sync' ? st('3,1 s → 202', 'kernel') : st('25 ms (202)', 'ok');
        s.stats.stuck = st(`${fmt(n.unknown)} UNKNOWN`, 'kernel');
      },
    );
    r.step(
      {
        title: 'Thử lại cùng key: PSP trả lại ch_91, không trừ lần 2',
        note: (
          <>
            <p>
              Sau 1 s backoff (có jitter), {strat === 'sync' ? 'checkout' : strat === 'orch' ? 'orchestrator' : 'payment-service'} gọi lại với{' '}
              <b>cùng</b> key <code>order-1001-charge</code>. PSP tra key, thấy ch_91 đã SUCCEEDED, trả lại đúng kết quả đó (header kiểu{' '}
              <code>Idempotent-Replayed: true</code>). Đơn chuyển <code>PAYMENT_UNKNOWN → PAID</code>, ghi kèm outbox <code>OrderPaid</code>.
            </p>
            <p>
              Retry chỉ an toàn khi có key. Và retry phải có <b>budget</b>: tối đa 2 lần mỗi request, tổng retry không quá 10% lưu lượng, nếu không
              PSP đang yếu sẽ bị đè chết bởi chính ta. Khoảng 95% đơn UNKNOWN được gỡ ở bước này.
            </p>
          </>
        ),
        code: 'checkout:@payKey,@transition',
        log: [log.ok('retry key=order-1001-charge → ch_91 (replayed)'), log.ok('PAYMENT_UNKNOWN → PAID')],
      },
      (s) => {
        s.spans = [...s.spans, { k: 'psp.charge #2', s: pspStart + 4000, d: 120, tone: 'ok', t: 'replay ch_91' }];
        s.marks = [{ at: pspStart + 3000, t: 'timeout 3 s', tone: 'danger' }];
        ev('21:00:04.180', W1, 'retry cùng key → ch_91', 'ok');
        ord(s, 'PAID', 'ch_91', 'ok');
        sideSet(s, 'PSP', 'ch_91 SUCCEEDED (1 lần duy nhất)', 'ok');
        if (saga) sideSet(s, 'outbox', '#503 OrderPaid', 'dns');
        s.stats.stuck = st(`${fmt(n.unknownLeft)} còn UNKNOWN`, 'kernel');
      },
    );
    r.step(
      {
        title: 'PSP sập hẳn? Sweeper hỏi lại sau 2 phút',
        note: (
          <>
            <p>
              Còn khoảng {fmt(n.unknownLeft)} đơn mà cả 2 lần retry đều lỗi. Không đoán. Mỗi phút một job quét{' '}
              <code>state IN ('PAYMENT_PENDING','PAYMENT_UNKNOWN') AND updated_at &lt; now() - 2 phút</code> (có partial index), gọi API tra cứu của
              PSP theo idempotency key: SUCCEEDED → <code>PAID</code> và đi tiếp; không có giao dịch → bù trừ (trả hàng) và <code>CANCELLED</code>.
            </p>
            <p>
              UPDATE có điều kiện nên sweeper chạy trùng với retry muộn cũng không sao: chỉ một bên chuyển được trạng thái. Sau 2–3 phút số đơn
              kẹt về 0, và Grafana có đồ thị để chứng minh điều đó.
            </p>
          </>
        ),
        code: 'checkout:@sweeper',
        log: log.ok(`sweeper: ${fmt(n.unknownLeft)} đơn → hỏi PSP → PAID / CANCELLED`),
      },
      (s) => {
        ev('21:03:00', 'sweeper', `${fmt(n.unknownLeft)} đơn kẹt → hỏi PSP`, 'ok');
        s.stats.stuck = st(`${fmt(n.unknown)} → 0`, 'ok');
        s.stats.dbl = st('0', 'ok');
      },
    );
  } else if (fail === 'declined') {
    r.step(
      {
        title: 'PSP từ chối thẻ: 402 card_declined',
        note: (
          <>
            <p>
              Thẻ của chị Lan hết hạn mức. PSP trả <code>card_declined</code>: đây là thất bại <b>chắc chắn</b>, khác hẳn timeout. Khoảng 3% lệnh
              charge bị từ chối: {fmt(n.declined)} đơn trong 5 phút.
            </p>
            <p>
              Hàng đã giữ ở inventory (DB khác). Rollback Postgres không chạm tới được, nên saga phải <b>chủ động bù trừ</b>: làm ngược các bước đã
              xong, theo thứ tự ngược.
            </p>
          </>
        ),
        code: 'checkout:@compensate',
        log: log.warn('psp.charge → 402 card_declined'),
      },
      (s) => {
        s.traceTitle = 'Trace của đơn #1001';
        s.spans = [...s.spans, { k: 'psp.charge', s: pspStart, d: 380, tone: 'danger', t: 'declined' }];
        ev(`${B}.440`, 'psp', 'card_declined', 'danger');
        ord(s, 'PAYMENT_PENDING', 'declined', 'danger');
        sideSet(s, 'PSP', 'key order-1001-charge → DECLINED', 'danger');
      },
    );
    r.step(
      {
        title: 'Bù trừ: trả hàng về kho, đơn CANCELLED',
        note: (
          <>
            <p>
              {strat === 'chor'
                ? 'Payment-service ghi PaymentFailed vào outbox. Inventory-service nghe và tự xoá reservation của order-1001; order-service nghe và chuyển đơn sang CANCELLED. Không ai ra lệnh cho ai.'
                : 'Lệnh bù: inventory.release(order-1001). Bên inventory xoá reservation theo key, gọi lần 2 thì không còn gì để xoá: vô hại. Sau đó đơn chuyển CANCELLED kèm outbox OrderCancelled để gửi email "thanh toán không thành công".'}
            </p>
            <p>
              Lệnh bù cũng có thể lỗi (inventory đang deploy). Nó được retry như mọi bước khác, vì idempotent. Lưới an toàn cuối cùng:
              reservation tự hết hạn sau 15 phút.
            </p>
          </>
        ),
        code: strat === 'chor' ? 'checkout:@chor,@compensate' : 'checkout:@compensate',
        log: [log.ok('inventory.release(order-1001) → SKU-42 còn 120'), log.ok('PAYMENT_PENDING → CANCELLED · outbox OrderCancelled')],
      },
      (s) => {
        s.spans = [...s.spans, { k: 'inventory.release', s: pspStart + 400, d: 25, tone: 'hw', t: 'bù trừ' }];
        ev(`${B}.470`, strat === 'chor' ? 'inventory' : W1, 'release order-1001', 'hw');
        ev(`${B}.490`, 'order', 'CANCELLED + OrderCancelled', 'kernel');
        ord(s, 'CANCELLED', '–', 'muted');
        sideSet(s, 'kho', 'SKU-42: còn 120 (đã trả)', 'ok');
        if (saga) sideSet(s, 'outbox', '#503 OrderCancelled', 'dns');
        s.stats.p99 = strat === 'sync' ? st('0,5 s', 'ok') : st('25 ms (202)', 'ok');
      },
    );
    r.step(
      {
        title: 'Khi bước SAU thanh toán hỏng: hoàn tiền, cũng có key',
        note: (
          <>
            <p>
              Ngược lại: tiền đã trừ nhưng bước sau hỏng (ví dụ reservation đã hết hạn và hàng vừa bán cho người khác). Lệnh bù lúc này là{' '}
              <code>refund</code> với key <code>order-1001-refund</code>, rồi trả hàng, rồi CANCELLED.
            </p>
            <p>
              Bù trừ không phải "undo": khách vẫn thấy một lệnh trừ và một lệnh hoàn trên sao kê. Đó là bản chất của saga: nhất quán <b>cuối
              cùng</b>, không phải nguyên tử. Vì vậy bước hay lỗi và khó bù nhất (trừ tiền) nên đặt <b>sau</b> các bước dễ bù (giữ hàng).
            </p>
          </>
        ),
        code: 'checkout:@compensate',
        log: log.app('refund key=order-1001-refund (idempotent)'),
      },
      (s) => {
        s.stats.stuck = st('0', 'ok');
        s.stats.orphan = st('0', 'ok');
      },
    );
  } else if (fail === 'crash') {
    r.step(
      {
        title: `PSP trừ xong, ${strat === 'sync' ? 'pod checkout' : strat === 'orch' ? 'pod orchestrator' : 'pod payment'} chết trước khi ghi PAID`,
        note: (
          <>
            <p>
              21:02 rolling deploy. PSP trả <code>ch_91 SUCCEEDED</code> đúng lúc pod nhận SIGKILL (hết grace period). Dòng UPDATE sang PAID không bao
              giờ chạy. Như code ngây thơ, có khoảng {fmt(n.orphan)} lệnh trừ tiền đang bay như vậy.
            </p>
            <p>
              Khác biệt: đơn đã được ghi <code>PAYMENT_PENDING</code> <b>trước</b> khi gọi PSP. Nó không biến mất, nó <b>kẹt</b>, và kẹt thì tìm
              được.
            </p>
          </>
        ),
        code: 'checkout:@payKey',
        log: [log.ok('PSP: ch_91 SUCCEEDED'), log.warn(`${strat === 'sync' ? 'checkout' : strat === 'orch' ? 'orchestrator' : 'payment'} pod SIGKILL trước UPDATE`)],
      },
      (s) => {
        s.traceTitle = 'Trace của đơn #1001';
        s.spans = [...s.spans, { k: 'psp.charge', s: pspStart, d: T_PSP, tone: 'net', t: 'ch_91' }];
        s.marks = [{ at: pspStart + T_PSP + 5, t: 'SIGKILL', tone: 'danger' }];
        ev('21:02:00.480', 'psp', 'ch_91 SUCCEEDED', 'net');
        ev('21:02:00.485', W1, 'SIGKILL, chưa ghi PAID', 'danger');
        ord(s, 'PAYMENT_PENDING', '?', 'danger');
        sideSet(s, 'PSP', 'key order-1001-charge → ch_91 SUCCEEDED', 'net');
        s.stats.stuck = st(`${fmt(n.orphan)} PENDING`, 'kernel');
        if (strat === 'sync') s.stats.p99 = st('client: lỗi mạng', 'danger');
      },
    );
    r.step(
      {
        title: strat === 'sync' ? 'Sweeper: đơn kẹt 2 phút → hỏi PSP theo key' : 'Message chưa ack: RabbitMQ giao lại cho pod khác',
        note:
          strat === 'sync' ? (
            <>
              <p>
                Không ai còn nhớ request đó, nhưng DB nhớ. 21:04, sweeper thấy #1001 ở <code>PAYMENT_PENDING</code> quá 2 phút, gọi PSP{' '}
                <code>GET /charges?idempotency_key=order-1001-charge</code> → SUCCEEDED. Đơn chuyển <code>PAID</code>, rồi{' '}
                <code>CONFIRMED</code>, outbox gửi email.
              </p>
              <p>
                Khách nhận lỗi mạng lúc pod chết; app mở lại trang đơn và thấy "Đã thanh toán" vài phút sau. Nếu khách bấm "Đặt lại" với cùng
                Idempotency-Key thì nhận đúng đơn #1001.
              </p>
            </>
          ) : (
            <>
              <p>
                Pod chết khi chưa ack, nên RabbitMQ đưa message về hàng đợi ngay khi kết nối đứt. Vài giây sau, pod khác nhận, đọc đơn: vẫn{' '}
                <code>PAYMENT_PENDING</code>, gọi lại <code>chargeStep</code>. Cùng key → PSP trả lại ch_91, không trừ lần 2. Đơn chuyển{' '}
                <code>PAID</code>.
              </p>
              <p>
                At-least-once delivery + bước idempotent = hiệu ứng đúng một lần. Sweeper vẫn chạy, làm lưới an toàn khi message vào DLQ hoặc PSP
                lỗi kéo dài.
              </p>
            </>
          ),
        code: strat === 'sync' ? 'checkout:@sweeper' : strat === 'orch' ? 'checkout:@orch,@payKey' : 'checkout:@chor,@payKey',
        log: strat === 'sync' ? log.ok('sweeper: #1001 → PSP SUCCEEDED → PAID') : log.ok('redeliver → charge cùng key → ch_91 replayed → PAID'),
      },
      (s) => {
        const t = strat === 'sync' ? '21:04:00' : '21:02:05';
        ev(t, strat === 'sync' ? 'sweeper' : W1, strat === 'sync' ? 'hỏi PSP theo key → PAID' : 'redeliver → replay ch_91', 'ok');
        ord(s, 'PAID', 'ch_91', 'ok');
        sideSet(s, 'PSP', 'ch_91 SUCCEEDED (1 lần duy nhất)', 'ok');
        s.stats.stuck = st(`${fmt(n.orphan)} → 0`, 'ok');
        s.stats.orphan = st('0', 'ok');
        if (saga) s.stats.p99 = st('25 ms (202)', 'ok');
      },
    );
    r.step(
      {
        title: 'Vì sao phải ghi trạng thái TRƯỚC khi gọi ra ngoài',
        note: (
          <>
            <p>
              Quy tắc: <b>ghi ý định → làm việc bên ngoài → ghi kết quả</b>. Nếu chết giữa chừng, bước "ghi ý định" để lại dấu vết cho retry hoặc
              sweeper. Nếu đảo thứ tự (gọi PSP trước, ghi sau), một cú crash xoá sạch dấu vết.
            </p>
            <p>
              Thêm graceful shutdown: khi nhận SIGTERM, pod ngừng nhận việc mới, chờ các lời gọi PSP đang dở xong (terminationGracePeriodSeconds
              ≥ timeout PSP + vài giây). Nó giảm số đơn kẹt, nhưng không thay được sweeper: OOMKill hay mất điện thì không có SIGTERM.
            </p>
          </>
        ),
        code: 'checkout:@payKey,@transition',
        log: log.app('intent → side effect → result'),
      },
      () => {},
    );
  } else {
    r.step(
      {
        title: 'Thanh toán OK, đơn PAID',
        note: (
          <>
            <p>
              PSP trả ch_91 sau {T_PSP} ms. <code>PAYMENT_PENDING → PAID</code> cùng dòng outbox <code>OrderPaid</code>, trong một transaction.
            </p>
            <p>Kịch bản này không hỏng ở thanh toán. Hỏng ở bước sau cùng: email. Xem điều gì xảy ra khi email không còn nằm trên đường đi đồng bộ.</p>
          </>
        ),
        code: 'checkout:@transition,@outbox',
        log: log.ok('ch_91 SUCCEEDED → PAID'),
      },
      (s) => {
        s.traceTitle = 'Trace của đơn #1001';
        s.spans = [...s.spans, { k: 'psp.charge', s: pspStart, d: T_PSP, tone: 'net', t: `${T_PSP} ms` }];
        ev(`${B}.480`, 'psp', 'ch_91 SUCCEEDED', 'net');
        ord(s, 'PAID', 'ch_91', 'ok');
        sideSet(s, 'PSP', 'ch_91 SUCCEEDED', 'ok');
        if (saga) sideSet(s, 'outbox', '#503 OrderPaid', 'dns');
      },
    );
  }

  // F: xác nhận + outbox (trừ declined)
  if (fail !== 'declined') {
    r.step(
      {
        title: 'PAID → CONFIRMED, sự kiện vào outbox cùng transaction',
        note: (
          <>
            <p>
              {strat === 'sync'
                ? 'Checkout chuyển đơn sang CONFIRMED và trả 200 cho khách.'
                : strat === 'orch'
                  ? 'Orchestrator nhận OrderPaid, chuyển đơn sang CONFIRMED.'
                  : 'Order-service nghe PaymentSucceeded, chuyển đơn sang CONFIRMED.'}{' '}
              Cùng transaction là <code>INSERT INTO outbox (…'OrderConfirmed')</code>. Không gọi email ở đây.
            </p>
            <p>
              Vì sao không "commit rồi publish lên RabbitMQ"? Vì pod có thể chết giữa hai việc đó: đơn CONFIRMED mà không ai biết để gửi email.
              Ngược lại, "publish rồi commit" thì có email cho đơn bị rollback. Outbox biến hai việc thành <b>một</b> commit.
            </p>
          </>
        ),
        code: 'checkout:@transition,@outbox',
        log: log.ok('PAID → CONFIRMED · outbox #504 OrderConfirmed'),
      },
      (s) => {
        finalSpans(s, fail === 'psp-timeout' ? 4120 : T_PSP, [
          fail === 'psp-timeout'
            ? { k: 'psp.charge (2 lần)', s: pspStart, d: 4120, tone: 'kernel', t: 'timeout + replay' }
            : { k: 'psp.charge', s: pspStart, d: T_PSP, tone: 'net', t: `${T_PSP} ms` },
        ]);
        s.scale = fail === 'psp-timeout' ? 4500 : 1000;
        s.marks = [];
        ev(`${TD}.495`, strat === 'chor' ? 'order' : W1, 'CONFIRMED + OrderConfirmed', 'kernel');
        ord(s, 'CONFIRMED', 'ch_91', 'ok');
        sideSet(s, 'outbox', '#504 OrderConfirmed · chưa gửi', 'dns');
        if (strat === 'sync') s.stats.p99 = fail === 'psp-timeout' ? st('3,1 s → 202', 'kernel') : st('1,3 s', 'ok');
        else s.stats.p99 = st('25 ms (202)', 'ok');
      },
    );
  }

  // F: relay + notification
  if (fail === 'notify-slow') {
    r.step(
      {
        title: 'Email chậm 3 s: hàng đợi phình, checkout không hề hấn',
        note: (
          <>
            <p>
              Relay đẩy <code>OrderConfirmed</code> lên RabbitMQ. Notification-service có 40 consumer, mỗi email 3 s: chỉ gửi được{' '}
              {dec(NOTI_RATE)} email/s trong khi có {fmt(rps)} đơn/s. Sau 10 phút hàng đợi có <b>{fmt(n.backlog)}</b> message, email cuối trễ
              khoảng {fmt(n.emailDelay / 60)} phút.
            </p>
            <p>
              Nhưng p99 checkout vẫn {strat === 'sync' ? '1,3 s' : '25 ms'}, pool DB vẫn ≈ {n.fixConn}/{POOL}. Sự cố bị <b>nhốt</b> trong
              notification. Chữa: tăng concurrency của consumer (I/O bất đồng bộ, 800 lời gọi song song ≈ 267 email/s), circuit breaker khi provider
              lỗi, và cảnh báo theo <b>tuổi message cũ nhất</b>, không chỉ độ dài hàng đợi.
            </p>
          </>
        ),
        code: 'checkout:@relay,@notify',
        log: [log.warn(`notify.order-confirmed: ${fmt(n.backlog)} message chờ`), log.ok(`checkout p99 không đổi`)],
      },
      (s) => {
        s.spans = [...s.spans, { k: 'email (async)', s: 700, d: 3000, tone: 'danger', t: '3 s, ngoài request' }];
        s.scale = 4000;
        ev(`${TD}.600`, 'relay', 'publish OrderConfirmed', 'dns');
        ev('21:10:00', 'notify', `hàng đợi ${fmt(n.backlog)} message`, 'danger');
        sideSet(s, 'outbox', '#504 đã publish', 'ok');
        sideSet(s, 'RabbitMQ', `notify: ${fmt(n.backlog)} chờ`, 'danger');
        s.stats.queue = st(`${fmt(n.backlog)} · trễ ${fmt(n.emailDelay / 60)} ph`, 'danger');
      },
    );
  } else if (fail !== 'declined') {
    r.step(
      {
        title: 'Relay đẩy outbox lên RabbitMQ, notification gửi email',
        note: (
          <>
            <p>
              Relay chạy mỗi 100 ms: <code>SELECT … WHERE published_at IS NULL … FOR UPDATE SKIP LOCKED</code>, publish với publisher confirm, rồi
              đánh dấu <code>published_at</code>. Chết giữa publish và đánh dấu thì lần sau publish lại: <b>at-least-once</b>.
            </p>
            <p>
              Vì có thể nhận trùng, notification ghi <code>sent_notifications (order_id, kind)</code> với <code>ON CONFLICT DO NOTHING</code> trước
              khi gửi. Email chậm hay lỗi chỉ làm hàng đợi dài ra, không chạm tới checkout.
            </p>
          </>
        ),
        code: 'checkout:@relay,@notify',
        log: [log.app('relay: publish #504 → confirm → published_at = now()'), log.ok('notify: email gửi 1 lần')],
      },
      (s) => {
        const pEnd = pspStart + (fail === 'psp-timeout' ? 4120 : T_PSP);
        s.spans = [...s.spans, { k: 'email (async)', s: pEnd + 120, d: T_NOTI, tone: 'dns', t: 'ngoài request' }];
        if (fail !== 'psp-timeout') s.scale = 1000;
        ev(`${TD}.600`, 'relay', 'publish OrderConfirmed', 'dns');
        ev(`${TD}.760`, 'notify', 'email → chị Lan (1 lần)', 'ok');
        sideSet(s, 'outbox', '#504 đã publish', 'ok');
        sideSet(s, 'RabbitMQ', 'notify: 0 chờ', 'ok');
      },
    );
  } else {
    r.step(
      {
        title: 'Email "thanh toán không thành công" đi qua outbox',
        note: (
          <>
            <p>
              <code>OrderCancelled</code> trong outbox được relay publish; notification gửi email mời khách thử thẻ khác. Ngay cả khi provider email
              chậm, thao tác huỷ và trả hàng đã xong từ trước.
            </p>
            <p>Mọi thông báo ra ngoài đều đi đường này: ghi sự kiện cùng transaction, gửi sau, chống trùng ở phía nhận.</p>
          </>
        ),
        code: 'checkout:@relay,@notify',
        log: log.ok('notify: email "thanh toán không thành công"'),
      },
      (s) => {
        ev(`${B}.600`, 'notify', 'email thất bại → chị Lan', 'dns');
        sideSet(s, 'outbox', '#503 đã publish', 'ok');
      },
    );
  }

  // F: timeout + retry budget
  r.step(
    {
      title: 'Timeout và retry budget cho từng chặng',
      note: (
        <>
          <p>
            Mỗi chặng một timeout theo p99 của chính nó: inventory 300 ms, PSP 3 s, ghi DB 1 s (<code>statement_timeout</code>), và một{' '}
            <b>deadline</b> chung truyền theo context. Retry: tối đa 2 lần, exponential backoff + jitter, chỉ với lỗi tạm thời và chỉ khi có key.
            Retry budget: tổng retry ≤ 10% số request, vượt là fail fast.
          </p>
          <p>
            Không còn transaction nào ôm lời gọi mạng: connection chỉ bị giữ vài ms mỗi bước. Little: {fmt(rps)}/s × ~15 ms ≈ <b>{n.fixConn}</b>{' '}
            connection thay vì {fmt(n.naiveConn)} (bình thường) hay {fmt(n.needSlow)} (lúc email chậm).
          </p>
        </>
      ),
      code: 'checkout:@timeout',
      log: log.app(`pool ≈ ${n.fixConn}/${POOL} · retry ≤ 2 lần, budget 10%`),
    },
    (s) => {
      gauge(s, 0, n.fixConn, 'ok');
      s.stats.pool = st(`≈ ${n.fixConn} / ${POOL}`, 'ok');
    },
  );

  // F: cái giá
  r.step(
    {
      title: `Cái giá của ${STRAT_NAME[strat]}`,
      note:
        strat === 'sync' ? (
          <>
            <p>
              Đúng về tiền: không trừ 2 lần, không mất dấu. Nhưng khách vẫn chờ PSP: lúc PSP chậm, mỗi request giữ một worker thread tới 3 s.{' '}
              {fmt(rps)}/s × 3 s = {fmt(rps * 3)} thread {rps * 3 > THREADS ? `> ${THREADS}: lại nghẹt, cần bulkhead (giới hạn số lời gọi PSP đồng thời) và trả 202 sớm hơn.` : `< ${THREADS}, còn chịu được; tải cao hơn thì cần bulkhead.`}
            </p>
            <p>Hợp với: lưu lượng vừa phải, team nhỏ, sản phẩm cần trả lời "đã thanh toán" ngay trong một request.</p>
          </>
        ) : strat === 'orch' ? (
          <>
            <p>
              Khách nhận 202 trong ~25 ms; PSP chậm chỉ làm saga chậm. Orchestrator giới hạn số lời gọi PSP đồng thời (ví dụ 200): lúc PSP 2,5 s thì
              thông lượng thanh toán còn 200 / 2,5 = 80 đơn/s, phần còn lại <b>xếp hàng</b> trong RabbitMQ thay vì đè PSP. Hết sự cố thì hàng đợi tự
              rút.
            </p>
            <p>
              Cái giá: thêm hàng đợi, relay, trạng thái, UI phải hiển thị "đang xử lý". Orchestrator là điểm tập trung logic, cần viết test cho từng
              chuyển trạng thái.
            </p>
          </>
        ) : (
          <>
            <p>
              Độ trễ giống orchestration, mỗi service độc lập hơn. Nhưng luồng checkout không nằm ở file nào cả: muốn biết bước kế tiếp phải đọc 4
              repo. Dễ sinh vòng sự kiện, khó đổi thứ tự bước, khó trả lời "đơn #1001 đang ở đâu" nếu không có tracing (correlation id = order id)
              và một bảng trạng thái tổng hợp.
            </p>
            <p>Hợp với: luồng ngắn, ổn định, nhiều bên nghe cùng một sự kiện. Luồng có tiền và bù trừ phức tạp thường dễ sống hơn với orchestration.</p>
          </>
        ),
      log: log.app(STRAT_NAME[strat]),
    },
    (s) => {
      s.phase = `③ Cái giá: ${STRAT_NAME[strat]}`;
    },
  );

  /* ---------- ④ So sánh ---------- */
  r.step(
    {
      title: 'So sánh với cùng tải và cùng sự cố',
      note: (
        <>
          <p>
            Bảng tính với {fmt(rps)} checkout/s. "Trừ 2 lần" và "trừ không đơn" là của sự cố PSP chậm 5 phút và một lần rolling deploy. Đổi
            "Checkout mỗi giây" để thấy chuỗi đồng bộ gãy ở đâu.
          </p>
        </>
      ),
      log: log.app('so sánh 4 cách'),
    },
    (s) => {
      s.mode = 'compare';
      s.phase = '④ So sánh';
    },
  );

  r.step(
    {
      title: 'Chọn cách nào khi nào',
      note: (
        <>
          <ul>
            <li>
              <b>Luôn làm</b>, bất kể cách nào: idempotency key ở cổng vào và ở mỗi lời gọi ra ngoài; state machine với UPDATE có điều kiện; ghi ý
              định trước khi gọi PSP; timeout + retry budget; outbox cho mọi sự kiện; sweeper; email ra khỏi đường đồng bộ.
            </li>
            <li>
              <b>Đồng bộ + key</b>: vài chục đơn/giây, team nhỏ, cần trả kết quả ngay.
            </li>
            <li>
              <b>Orchestration</b>: mặc định cho checkout có tiền, nhiều bước bù trừ, cần biết đơn đang ở đâu (Temporal, Step Functions hay tự viết
              bằng bảng state + RabbitMQ).
            </li>
            <li>
              <b>Choreography</b>: luồng ngắn, nhiều bên chỉ cần "nghe" (loyalty, analytics, search index).
            </li>
          </ul>
        </>
      ),
      log: log.ok(`đã chọn: ${STRAT_NAME[strat]} · thử đổi "Điểm hỏng" và "Cách tổ chức"`),
    },
    () => {},
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const TL_MAX = 6;
const TR = { x: 20, y: 44, w: 560, h: 176 };
const BAR_X0 = 160;
const BAR_X1 = 568;

function Tile({ label, s }: { label: string; s: Stat }) {
  return (
    <div
      style={{
        flex: 1,
        minWidth: 0,
        border: `1.5px solid var(--c-${s.tone})`,
        background: `color-mix(in srgb, var(--c-${s.tone}) 10%, transparent)`,
        borderRadius: 10,
        padding: '4px 8px',
      }}
    >
      <div style={{ fontSize: 12.5, color: 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</div>
      <div style={{ fontSize: 15, fontWeight: 700, color: `var(--c-${s.tone})`, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
        {s.v}
      </div>
    </div>
  );
}

function Trace({ s }: { s: S }) {
  const px = (ms: number) => BAR_X0 + (Math.min(ms, s.scale) / s.scale) * (BAR_X1 - BAR_X0);
  const scaleTxt = s.scale >= 10000 ? `${fmt(s.scale / 1000)} s` : `${fmt(s.scale)} ms`;
  return (
    <g>
      <Box x={TR.x} y={TR.y} w={TR.w} h={TR.h} title={s.traceTitle} sub={`trục thời gian: 0 → ${scaleTxt}`} tone="muted" />
      {s.spans.length === 0 && (
        <text x={TR.x + 16} y={TR.y + 70} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
          (chưa có span)
        </text>
      )}
      {s.spans.slice(0, 5).map((sp, i) => {
        const y = TR.y + 50 + i * 22;
        const x0 = px(sp.s);
        const x1 = Math.max(x0 + 3, px(sp.s + sp.d));
        const tw = sp.t.length * 6.4;
        let tx = x1 + 5;
        let anchor: 'start' | 'end' = 'start';
        if (x1 + 5 + tw > BAR_X1 + 4) {
          if (x1 - x0 >= tw + 10) {
            tx = x1 - 5;
            anchor = 'end';
          } else {
            tx = x0 - 5;
            anchor = 'end';
          }
        }
        return (
          <g key={sp.k + i}>
            <text x={TR.x + 12} y={y + 11} className="label mono" fontSize={11}>
              {sp.k}
            </text>
            <rect
              x={x0}
              y={y}
              width={x1 - x0}
              height={14}
              rx={3}
              className={`tone-${sp.tone}`}
              style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.3, strokeDasharray: sp.k.includes('async') || sp.k.includes('phía họ') ? '4 3' : undefined }}
            />
            <text x={tx} y={y + 11} textAnchor={anchor} className={`label mono tone-${sp.tone} tone-text`} fontSize={10.5}>
              {sp.t}
            </text>
          </g>
        );
      })}
      {s.marks.map((m, i) => {
        const x = px(m.at);
        const tw = m.t.length * 6.4;
        const right = x + 4 + tw <= BAR_X1;
        return (
          <g key={'m' + i}>
            <line x1={x} y1={TR.y + 46} x2={x} y2={TR.y + 160} className={`tone-${m.tone}`} style={{ stroke: 'var(--tone)', strokeDasharray: '3 3', strokeWidth: 1.2 }} />
            <text x={right ? x + 4 : x - 4} y={TR.y + 168} textAnchor={right ? 'start' : 'end'} className={`label mono tone-${m.tone} tone-text`} fontSize={10.5}>
              {m.t}
            </text>
          </g>
        );
      })}
    </g>
  );
}

function Gauges({ s }: { s: S }) {
  return (
    <div className="minitable tone-muted" style={{ padding: '4px 10px 6px', height: '100%', boxSizing: 'border-box' }}>
      <div style={{ fontSize: 15 }}>Grafana · checkout-api</div>
      {s.gauges.map((g) => (
        <div key={g.label} style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 5 }}>
          <div style={{ width: 92, fontSize: 13, color: 'var(--muted)', whiteSpace: 'nowrap' }}>{g.label}</div>
          <div style={{ flex: 1, height: 10, borderRadius: 5, background: 'var(--line-2)', overflow: 'hidden' }}>
            <div style={{ width: `${(g.used / g.max) * 100}%`, height: '100%', background: `var(--c-${g.tone})` }} />
          </div>
          <div style={{ width: 120, fontFamily: 'var(--mono)', fontSize: 11, color: `var(--c-${g.tone})`, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', textAlign: 'right' }}>
            {g.text}
          </div>
        </div>
      ))}
    </div>
  );
}

function Compare({ rps }: { rps: number }) {
  const n = nums(rps);
  const rows: { name: string; lat: string; pool: string; dbl: string; orphan: string; email: string; cx: string; tone: Tone }[] = [
    {
      name: 'Ngây thơ (1 tx, đồng bộ)',
      lat: `${HAPPY} ms → 30 s`,
      pool: `${fmt(Math.min(n.naiveConn, POOL))} → cạn`,
      dbl: `≈ ${fmt(n.dbl)}`,
      orphan: `≈ ${fmt(n.orphan)}`,
      email: 'sập checkout',
      cx: 'thấp',
      tone: 'danger',
    },
    {
      name: '1 · Đồng bộ + key',
      lat: '~0,5 s → 3 s',
      pool: `≈ ${n.fixConn}`,
      dbl: '0',
      orphan: '0 · sweeper',
      email: 'hàng đợi dài',
      cx: 'vừa',
      tone: 'app',
    },
    {
      name: '2 · Orchestration',
      lat: '202 ngay · ~0,5 s',
      pool: `≈ ${n.fixConn}`,
      dbl: '0',
      orphan: '0 · redeliver',
      email: 'hàng đợi dài',
      cx: 'vừa – cao',
      tone: 'ok',
    },
    {
      name: '3 · Choreography',
      lat: '202 ngay · ~0,55 s',
      pool: `≈ ${n.fixConn}`,
      dbl: '0',
      orphan: '0 · redeliver',
      email: 'hàng đợi dài',
      cx: 'cao',
      tone: 'dns',
    },
  ];
  const th = { textAlign: 'left' as const, padding: '4px 6px', fontWeight: 400, color: 'var(--muted)', fontSize: 13.5, whiteSpace: 'nowrap' as const };
  const td = { padding: '6px 6px', whiteSpace: 'nowrap' as const, borderTop: '1px solid color-mix(in srgb, var(--c-dns) 25%, transparent)' };
  return (
    <div className="minitable tone-dns" style={{ padding: '4px 8px 8px' }}>
      <div style={{ fontSize: 15.5, padding: '2px 2px 6px' }}>
        {fmt(rps)} checkout/s · {INST} instance · pool {POOL} · PSP chậm 5 phút + 1 lần rolling deploy
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
        <thead>
          <tr>
            <th style={th}>Cách</th>
            <th style={th}>Khách chờ (thường → sự cố)</th>
            <th style={th}>DB conn</th>
            <th style={th}>Trừ 2 lần</th>
            <th style={th}>Trừ, không đơn</th>
            <th style={th}>Email chậm 3 s</th>
            <th style={th}>Phức tạp</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name}>
              <td style={{ ...td, fontWeight: 700, color: `var(--c-${r.tone})` }}>{r.name}</td>
              <td style={td}>{r.lat}</td>
              <td style={td}>{r.pool}</td>
              <td style={td}>{r.dbl}</td>
              <td style={td}>{r.orphan}</td>
              <td style={td}>{r.email}</td>
              <td style={td}>{r.cx}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ fontSize: 13.5, color: 'var(--muted)', padding: '8px 2px 0', lineHeight: 1.4 }}>
        Cả 3 cách sửa đều dùng chung: Idempotency-Key, key theo đơn cho PSP, state machine, outbox, timeout + retry budget, sweeper. Khác nhau ở
        chỗ khách có phải chờ PSP không, và luồng nằm ở một chỗ hay rải rác.
      </div>
    </div>
  );
}


function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const strat = parseStrat(inputs.strategy);
  const fail = parseFail(inputs.failure);
  const rps = parseRps(inputs.rps);
  const tag = `${STRAT_NAME[strat]} · ${FAIL_NAME[fail]}`;
  const rows = s.rows.slice(-TL_MAX);
  return (
    <Stage label="Checkout qua 4 service">
      <Label x={20} y={30} size={18} weight={700}>
        {s.phase}
      </Label>
      <Pill x={940 - (tag.length * 6.7 + 14)} y={14} text={tag} tone="dns" />

      {s.mode === 'compare' ? (
        <Html x={20} y={44} w={920} h={396}>
          <Compare rps={rps} />
        </Html>
      ) : (
        <>
          <Trace s={s} />
          <Html x={20} y={228} w={560} h={214}>
            <MiniTable
              title="Dòng thời gian"
              head={['giờ', 'ở đâu', 'sự kiện']}
              rows={rows.map((r) => [
                r.t,
                r.w,
                <span style={{ color: `var(--c-${r.tone})` }}>{r.e}</span>,
              ])}
              highlight={rows.length ? [rows.reduce((b, x, i) => (x.n > rows[b].n ? i : b), 0)] : []}
              tone="app"
              empty="(chưa có sự kiện)"
            />
          </Html>
          <Html x={596} y={44} w={344} h={112}>
            <MiniTable
              title="orders (Postgres primary)"
              head={['id', 'state', 'charge']}
              rows={s.orders.map((o) => [o.id, <span style={{ color: o.tone ? `var(--c-${o.tone})` : undefined }}>{o.st}</span>, o.ch])}
              tone="kernel"
              empty="(chưa có đơn)"
            />
          </Html>
          <Html x={596} y={164} w={344} h={190}>
            <MiniTable
              title="Kho · PSP · outbox · RabbitMQ"
              head={['nơi', 'trạng thái']}
              rows={s.side.map((x) => [<span style={{ whiteSpace: 'nowrap' }}>{x.w}</span>, <span style={{ color: x.tone ? `var(--c-${x.tone})` : undefined }}>{x.v}</span>])}
              tone="hw"
            />
          </Html>
          <Html x={596} y={362} w={344} h={80}>
            <Gauges s={s} />
          </Html>
        </>
      )}

      <Html x={20} y={452} w={920} h={76}>
        <div style={{ display: 'flex', gap: 8, height: '100%' }}>
          <Tile label="p99 checkout" s={s.stats.p99} />
          <Tile label="DB pool" s={s.stats.pool} />
          <Tile label="Trừ tiền 2 lần" s={s.stats.dbl} />
          <Tile label="Trừ tiền, không đơn" s={s.stats.orphan} />
          <Tile label="Đơn kẹt" s={s.stats.stuck} />
          <Tile label="Hàng đợi email" s={s.stats.queue} />
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Bài toán &amp; con số</h2>
      <p>
        Checkout của một shop điện tử đi qua 4 service: inventory (giữ hàng, DB riêng), payment (gọi cổng thanh toán PSP bên ngoài), order (bảng{' '}
        <code>orders</code> trên Postgres) và notification (email/SMS). <code>checkout-api</code> chạy 4 instance, mỗi instance 200 worker thread và
        40 kết nối Postgres (tổng 160). Giờ cao điểm 200 checkout/giây, đơn trung bình 1,25 triệu ₫.
      </p>
      <p>
        Độ trễ bình thường: inventory 30 ms, PSP 420 ms (p99 1,2 s), ghi đơn 25 ms, email 150 ms. SLO: p99 &lt; 1,5 s, không trừ tiền 2 lần, mọi
        khoản trừ đều có đơn hoặc được hoàn, không đơn nào kẹt quá 5 phút mà không ai biết.
      </p>

      <h2>Vì sao code ngây thơ hỏng</h2>
      <ul>
        <li>
          <b>Độ trễ cộng, độ sẵn sàng nhân</b>: chuỗi đồng bộ 4 chặng chậm bằng tổng các chặng, và 0,999⁴ ≈ 99,6%.
        </li>
        <li>
          <b>Transaction ôm lời gọi mạng</b>: connection bị giữ suốt thời gian chờ. Little: 200/s × 3,475 s ≈ 695 connection cần, chỉ có 160 → trần
          46 req/s, phần còn lại chờ 30 s rồi lỗi. Thread cũng cạn theo, kéo sập cả endpoint không liên quan.
        </li>
        <li>
          <b>Timeout bị coi là thất bại</b>: PSP có thể đã trừ tiền. Retry không key tạo giao dịch mới: trừ 2 lần.
        </li>
        <li>
          <b>Rollback không với tới service khác</b>: pod chết giữa chừng thì tiền đã trừ mà không có đơn; thẻ bị từ chối thì hàng đã giữ không ai
          trả.
        </li>
        <li>
          <b>Không có trạng thái trung gian</b>: không có gì để retry, không có gì để quét, không có gì để vẽ lên Grafana.
        </li>
      </ul>

      <h2>Các cách giải</h2>
      <table>
        <thead>
          <tr>
            <th>Cách</th>
            <th>Đúng về tiền</th>
            <th>Độ trễ khách thấy</th>
            <th>Độ phức tạp</th>
            <th>Khi nào dùng</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Ngây thơ: 1 transaction + retry không key</td>
            <td>trừ 2 lần, trừ không đơn, rò kho</td>
            <td>tổng 4 chặng; một chặng chậm là sập</td>
            <td>thấp</td>
            <td>không bao giờ với tiền thật</td>
          </tr>
          <tr>
            <td>1 · Đồng bộ + key + state machine + outbox + sweeper</td>
            <td>đúng (nhất quán cuối cùng qua sweeper)</td>
            <td>inventory + PSP + ghi DB; giữ thread khi PSP chậm</td>
            <td>vừa</td>
            <td>tải vừa, cần trả kết quả ngay, team nhỏ</td>
          </tr>
          <tr>
            <td>2 · Saga orchestration (202 + orchestrator)</td>
            <td>đúng; redeliver + key tự gỡ crash</td>
            <td>202 ngay; PSP chậm chỉ làm hàng đợi dài</td>
            <td>vừa – cao</td>
            <td>mặc định cho checkout có tiền, nhiều bước bù trừ</td>
          </tr>
          <tr>
            <td>3 · Saga choreography (sự kiện)</td>
            <td>đúng nếu mọi bên idempotent</td>
            <td>như orchestration</td>
            <td>cao: luồng rải rác nhiều repo</td>
            <td>luồng ngắn, nhiều bên chỉ cần nghe sự kiện</td>
          </tr>
        </tbody>
      </table>
      <p>
        <b>Phần dùng chung cho cả 3 cách</b>: (1) <code>Idempotency-Key</code> từ client, UNIQUE trong <code>orders</code>; (2) key cố định theo
        đơn cho mỗi lời gọi ra ngoài (<code>order-1001-charge</code>, <code>order-1001-refund</code>); (3) state machine với{' '}
        <code>UPDATE … WHERE state = ANY(expected)</code>, 0 dòng nghĩa là người khác đã chuyển; (4) ghi ý định (<code>PAYMENT_PENDING</code>)
        trước khi gọi PSP; (5) outbox cùng transaction; (6) timeout theo p99 từng chặng + retry budget; (7) sweeper hỏi PSP theo key.
      </p>
      <p>
        Đơn giản hoá trong mô phỏng: tỷ lệ timeout (10% với 2 s, 1% với 3 s), 95% lệnh timeout thật ra đã thành công, 3% thẻ bị từ chối, số lệnh
        đang bay lúc deploy = tải × độ trễ PSP. Thực tế phụ thuộc PSP; sweeper chỉ huỷ đơn khi PSP xác nhận không có giao dịch cho key đó (và
        lệnh gốc không thể tới muộn, ví dụ PSP cho phép huỷ theo key, hoặc chờ quá thời hạn của key).
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Sinh idempotency key mới mỗi lần retry (UUID trong vòng lặp): key vô dụng. Key phải gắn với đơn, không gắn với lần gọi.</li>
        <li>Timeout ngắn hơn p99 của phụ thuộc: tự cắt các lệnh sắp thành công, đẩy nhiều đơn vào UNKNOWN.</li>
        <li>Không có timeout (mặc định của nhiều HTTP client là vô hạn): một phụ thuộc treo giữ thread mãi mãi.</li>
        <li>Retry ở mọi tầng (client, gateway, service, SDK): 3 × 3 × 3 = 27 lần gọi cho một request khi phụ thuộc đang yếu.</li>
        <li>Huỷ đơn khi PSP timeout: khách bị trừ tiền cho đơn đã huỷ. UNKNOWN phải được giải bằng tra cứu, không bằng đoán.</li>
        <li>Publish sự kiện ngoài transaction ("commit rồi publish"): crash giữa hai việc là mất sự kiện. Dùng outbox (hoặc CDC đọc WAL).</li>
        <li>Consumer không idempotent: outbox và RabbitMQ là at-least-once, email sẽ đến 2 lần.</li>
        <li>Lệnh bù không idempotent, hoặc không retry: đơn kẹt ở CANCELLING. Lệnh bù cũng là một bước của saga.</li>
        <li>Đặt bước khó bù (trừ tiền) trước bước dễ bù (giữ hàng): lỗi ở bước sau phải hoàn tiền thay vì chỉ trả hàng.</li>
      </ul>

      <h2>Vận hành</h2>
      <p>Metric và cảnh báo nên có (Prometheus/Grafana + Jaeger, correlation id = order id trong mọi log và span):</p>
      <ul>
        <li>
          Số đơn theo state và <b>tuổi đơn cũ nhất</b> ở mỗi state trung gian (<code>STOCK_RESERVED</code>, <code>PAYMENT_PENDING</code>,{' '}
          <code>PAYMENT_UNKNOWN</code>). Cảnh báo: có đơn ở UNKNOWN quá 10 phút.
        </li>
        <li>
          Outbox lag: <code>now() - min(created_at) WHERE published_at IS NULL</code>. Cảnh báo &gt; 30 s.
        </li>
        <li>RabbitMQ: số message ready/unacked và tuổi message cũ nhất mỗi queue; DLQ &gt; 0.</li>
        <li>Latency và tỷ lệ lỗi theo từng chặng (inventory, PSP, DB), tỷ lệ timeout PSP, tỷ lệ retry so với budget.</li>
        <li>
          Pool: <code>hikaricp_connections_active / pending</code> (hoặc <code>pg_stat_activity</code>), thread đang bận.
        </li>
        <li>Đối soát hằng ngày: file settlement của PSP so với bảng orders. Lệch là có bug.</li>
      </ul>
      <p>
        <b>Runbook "đơn kẹt / khách báo bị trừ tiền"</b>: (1) tra đơn theo order id hoặc idempotency key, xem state và <code>updated_at</code>;
        (2) mở trace theo order id trong Jaeger, xem bước cuối cùng; (3) gọi API tra cứu PSP theo <code>order-&lt;id&gt;-charge</code>; (4) nếu
        sweeper không chạy hoặc đang lỗi: xem log job, chạy tay một lần; (5) PSP sập lâu: bật trang "thanh toán đang bảo trì" thay vì để đơn đổ
        vào UNKNOWN; (6) không bao giờ sửa state bằng UPDATE tay mà không qua hàm chuyển trạng thái (mất outbox, mất audit).
      </p>

      <h2>Kiểm tra bằng tay</h2>
      <pre>
        <code>{`-- Bấm 2 lần cùng key: lần 2 trả 0 dòng
INSERT INTO orders (idempotency_key, user_id, total) VALUES ('chk_7f3a', 42, 1250000)
ON CONFLICT (idempotency_key) DO NOTHING RETURNING id;

-- Hai worker cùng chuyển trạng thái: chỉ một UPDATE trả 1 dòng
UPDATE orders SET state = 'PAID' WHERE id = 1001 AND state IN ('PAYMENT_PENDING', 'PAYMENT_UNKNOWN');

-- Đơn kẹt và outbox lag
SELECT state, count(*), max(now() - updated_at) FROM orders GROUP BY state;
SELECT count(*), now() - min(created_at) FROM outbox WHERE published_at IS NULL;

-- Ai đang giữ connection và đang chờ gì (thấy "idle in transaction" là có tx ôm lời gọi mạng)
SELECT state, wait_event, now() - xact_start AS tx_age, left(query, 60)
FROM pg_stat_activity WHERE datname = 'shop' ORDER BY tx_age DESC NULLS LAST LIMIT 20;`}</code>
      </pre>
      <pre>
        <code>{`# PSP giả: chậm ngẫu nhiên, nhớ idempotency key (WireMock / một server nhỏ)
docker compose up -d postgres rabbitmq fake-psp fake-mailer

# Làm email chậm 3 s rồi bắn tải: so p99 và pool giữa bản ngây thơ và bản outbox
curl -X POST localhost:9090/__admin/delay -d '{"ms":3000}'      # fake-mailer
k6 run -e RATE=200 -e DURATION=2m checkout.js

# Bấm đúp: cùng Idempotency-Key, phải ra cùng order id
for i in 1 2; do curl -s -X POST localhost:8080/checkout \\
  -H 'Idempotency-Key: chk_7f3a' -H 'Content-Type: application/json' -d '{"sku":"SKU-42","qty":1}'; done

# Giết pod giữa lời gọi PSP, xem đơn kẹt rồi được sweeper gỡ
docker kill -s KILL checkout-api-1
watch -n 5 "psql -c \\"SELECT state, count(*) FROM orders GROUP BY 1\\""

# RabbitMQ: hàng đợi notification và DLQ
rabbitmqctl list_queues name messages_ready messages_unacknowledged`}</code>
      </pre>

      <h2>Câu hỏi phỏng vấn</h2>
      <ol>
        <li>Gọi PSP bị timeout. Đơn nên ở trạng thái nào, và hệ thống làm gì tiếp theo?</li>
        <li>Idempotency key cho lời gọi PSP nên sinh từ đâu? Vì sao không sinh mới mỗi lần retry?</li>
        <li>Vì sao không giữ transaction DB trong lúc gọi service khác? Tính số connection cần bằng định luật Little.</li>
        <li>Transactional outbox giải quyết vấn đề gì mà "commit rồi publish" không giải được? Nó đảm bảo exactly-once không?</li>
        <li>Saga orchestration và choreography khác nhau thế nào? Bạn chọn cái nào cho checkout, vì sao?</li>
        <li>Lệnh bù trừ khác rollback ở đâu? Thứ tự các bước trong saga nên sắp thế nào?</li>
        <li>Thiết kế job dọn đơn kẹt: quét gì, hỏi ai, tránh chạy trùng thế nào?</li>
        <li>Retry budget là gì, và vì sao retry ở nhiều tầng nguy hiểm?</li>
      </ol>

      <h2>Bài tập tự làm</h2>
      <ol>
        <li>Dựng docker compose: Postgres, RabbitMQ, một fake-psp (nhớ idempotency key, chậm/lỗi theo cấu hình) và fake-mailer.</li>
        <li>Viết bản ngây thơ; dùng k6 bắn 200 req/s, làm mailer chậm 3 s, ghi lại p99 và <code>pg_stat_activity</code>.</li>
        <li>Viết bản đồng bộ có key + state machine + outbox; lặp lại phép đo.</li>
        <li>Cho fake-psp timeout 10% (nhưng vẫn ghi nhận giao dịch); kiểm chứng: số giao dịch ở PSP = số đơn PAID, không key nào bị trừ 2 lần.</li>
        <li>Viết sweeper và giết pod giữa lời gọi PSP; đo thời gian tới khi không còn đơn kẹt.</li>
        <li>Chuyển sang orchestration với RabbitMQ; thêm thẻ bị từ chối và kiểm tra kho được trả đúng.</li>
        <li>Dựng dashboard Grafana: đơn theo state, tuổi đơn kẹt cũ nhất, outbox lag, hàng đợi notification.</li>
      </ol>

      <h2>Liên kết bài khác</h2>
      <ul>
        <li>
          <a href="/courses/scalability-reliability/saga">Saga</a>: chuỗi bước cục bộ và lệnh bù.
        </li>
        <li>
          <a href="/courses/distributed-systems/transactional-outbox">Transactional outbox</a>: ghi sự kiện cùng transaction.
        </li>
        <li>
          <a href="/courses/api-security/idempotency-key">Idempotency key</a>: làm cho lần gửi lại vô hại.
        </li>
        <li>
          <a href="/courses/scalability-reliability/retry-backoff">Retry &amp; backoff</a>: backoff, jitter, retry budget.
        </li>
        <li>
          <a href="/courses/scalability-reliability/circuit-breaker">Circuit breaker</a>: ngừng gọi phụ thuộc đang hỏng.
        </li>
        <li>
          <a href="/courses/database/connection-pool">Connection pool</a>: vì sao pool cạn khi giữ connection quá lâu.
        </li>
        <li>
          <a href="/courses/distributed-systems/message-queue">Message queue</a>: ack, redelivery, DLQ.
        </li>
        <li>
          <a href="/courses/distributed-systems/two-phase-commit">Two-phase commit</a>: vì sao không dùng được với PSP.
        </li>
        <li>
          <a href="/courses/capstone/scheduled-jobs">Job định kỳ khi chạy nhiều instance</a>: nền tảng cho sweeper.
        </li>
        <li>
          <a href="/courses/capstone/slow-api-incident">Điều tra API chậm</a>: đọc trace và metric khi p99 tăng vọt.
        </li>
        <li>
          <a href="/courses/system-design/payment-system">Thiết kế hệ thống thanh toán</a>: phiên bản Senior của bài này.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'order-checkout',
  section: 'capstone',
  order: 925,
  level: 'Middle',
  title: 'Checkout đơn hàng qua 4 service: kho, thanh toán, đơn, thông báo',
  short: 'Timeout giữa chừng, retry, outbox và trạng thái đơn không bao giờ kẹt',
  summary:
    'Gọi đồng bộ chuỗi 4 service: một service chậm làm cả checkout chậm, timeout không biết đã trừ tiền chưa; sửa bằng idempotency key, state machine, outbox, saga bù trừ và job dọn đơn kẹt.',
  code: [
    { name: 'checkout', lang: 'go', source: '', variants: CHECKOUT, caption: 'Bản ngây thơ, cổng vào có key, state machine, thanh toán, bù trừ, saga, relay, sweeper' },
    { name: 'checkout.sql', lang: 'sql', source: SQL, caption: 'Bảng orders (state machine), outbox, reservations, relay, sweeper, giám sát' },
  ],
  inputs: [
    {
      key: 'strategy',
      label: 'Cách tổ chức',
      type: 'select',
      options: [
        { value: 'sync', label: '1 · Đồng bộ + key + sweeper' },
        { value: 'orch', label: '2 · Saga orchestration' },
        { value: 'chor', label: '3 · Saga choreography' },
      ],
    },
    {
      key: 'failure',
      label: 'Điểm hỏng',
      type: 'select',
      options: [
        { value: 'psp-timeout', label: 'PSP timeout sau khi đã trừ tiền' },
        { value: 'declined', label: 'Thẻ bị từ chối (cần bù trừ)' },
        { value: 'crash', label: 'Pod chết ngay sau khi PSP trừ tiền' },
        { value: 'notify-slow', label: 'Provider email chậm 3 s' },
      ],
    },
    { key: 'rps', label: 'Checkout mỗi giây', type: 'range', min: 50, max: 400, step: 50, hint: 'Từ 300/s bản ngây thơ cạn pool ngay cả lúc bình thường' },
  ],
  defaults: { strategy: 'orch', failure: 'psp-timeout', rps: 200 },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Checkout API, khách' },
    { tone: 'hw', label: 'Inventory, kho' },
    { tone: 'net', label: 'PSP (cổng thanh toán)' },
    { tone: 'kernel', label: 'Postgres, trạng thái đơn' },
    { tone: 'dns', label: 'Outbox, RabbitMQ, email' },
    { tone: 'ok', label: 'Đúng, đã gỡ' },
    { tone: 'danger', label: 'Lỗi, trừ sai, timeout' },
  ],
};

export default lesson;
