import type { CSSProperties } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Mover, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Sig = 'valid' | 'tampered' | 'replay';
type Lane = 'X' | 'P' | 'E' | 'W' | 'D';

interface Msg {
  id: string;
  from: Lane;
  to: Lane;
  text: string;
  tone: Tone;
}
interface Line {
  t: string;
  tone?: Tone;
}
interface InboxRow {
  id: string;
  type: string;
  status: string;
  tone: Tone;
}
interface Delivery {
  ev: string;
  n: number;
  at: string;
  res: string;
  tone: Tone;
  next: string;
}
interface Check {
  t: string;
  ok: boolean;
}
interface S {
  msgs: Msg[];
  card: { title: string; tone: Tone; lines: Line[] } | null;
  inbox: InboxRow[];
  inboxHl: number[];
  order: { status: string; version: number; emails: number; points: number; tone: Tone };
  dels: Delivery[];
  checks: Check[];
  verdict: { text: string; tone: Tone } | null;
  clock: string;
  xOn: boolean;
}

/* Chữ ký THẬT: HMAC-SHA256("whsec_9fK2mQ7xT4bV1nR8", t + "." + body), tính bằng Node crypto. */
const T2 = 1795921261; // 10:01:01 (giờ VN)
const SIG2 = '722d35e0cf1f2ec1165a6b83f72cd678edd9e7f936edd43e82a8e74768c8ed1a';
const SIG2_RETRY = '6b6844f23e1c462d71e199e8ea0d00b2b9594f1151b50ac8e75d729b0f1ab43c';
const SIG1 = 'f30e46fd5a726c696e8760f4c1507f579eb67f05485912c3f7d809a4034ceb8f';
const SIG_TAMPER = 'd5a404e1b610c4c0da48a1235bc7ecc97ea48947cf0793a13c15e22eb9be0621';
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/* ---------------- Code ---------------- */

const WEBHOOK: CodeFile['variants'] = {
  go: {
    file: 'webhook.go',
    source: `// webhook.go: nhận webhook từ PayGate (cổng thanh toán), net/http + pgx
var secret = []byte(os.Getenv("PAYGATE_WEBHOOK_SECRET")) // whsec_… lấy lúc đăng ký endpoint «config»
const tolerance = 300                                     // chấp nhận lệch tối đa 5 phút «config»

func paygateWebhook(w http.ResponseWriter, r *http.Request) { «route»
	raw, _ := io.ReadAll(r.Body) // body THÔ: chữ ký tính trên đúng từng byte provider gửi «route»
	sig, ok := parseHeader(r.Header.Get("PayGate-Signature")) // {T: 1795921261, V1: "722d…"} «sig»
	if !ok { http.Error(w, "missing signature", 400); return } «sig»
	if math.Abs(float64(time.Now().Unix()-sig.T)) > tolerance { // chống phát lại request cũ «ts»
		http.Error(w, "timestamp outside tolerance", 400); return «ts»
	}

	mac := hmac.New(sha256.New, secret) «hmac»
	fmt.Fprintf(mac, "%d.", sig.T); mac.Write(raw) // HMAC(secret, t + "." + raw body) «hmac»
	given, _ := hex.DecodeString(sig.V1) «hmac»
	if !hmac.Equal(given, mac.Sum(nil)) { // so sánh thời gian hằng «hmac»
		http.Error(w, "bad signature", 400); return «hmac»
	}

	var ev Event
	if json.Unmarshal(raw, &ev) != nil || ev.ID == "" { http.Error(w, "invalid event", 400); return } // chỉ parse SAU khi kiểm chữ ký «parse»
	_, err := db.Exec(r.Context(), \`INSERT INTO webhook_inbox (event_id, type, payload, status) «insert»
		VALUES ($1, $2, $3, 'pending') ON CONFLICT (event_id) DO NOTHING\`, «insert»
		ev.ID, ev.Type, raw) // trùng event id → bỏ qua «insert»
	if err != nil { http.Error(w, "inbox unavailable", 503); return } // chưa lưu bền vững: để provider retry
	w.WriteHeader(200) // trả 2xx NGAY, dưới 1 giây «ack»
}

// ❌ Cách hay gặp: làm hết việc ngay trong request
func paygateSync(w http.ResponseWriter, r *http.Request) { «sync»
	ev := verifyAndParse(r) // (kiểm chữ ký như trên) «syncParse»
	db.Exec(r.Context(), "UPDATE orders SET status = $1 WHERE id = $2", ev.Data.Status, ev.Data.Order) «syncUpdate»
	mailer.Send(ev.Data.Order, "Cảm ơn bạn đã thanh toán") // ~3 giây «mail»
	erp.CreateInvoice(ev.Data)                            // ~9 giây… «erp»
	loyalty.AddPoints(ev.Data.Order, ev.Data.Amount/100) «loyalty»
	w.WriteHeader(200) // provider đã timeout từ lâu «syncAck»
}
`,
  },
  node: {
    file: 'webhook.ts',
    source: `// webhook.ts: nhận webhook từ PayGate (cổng thanh toán), Express
import crypto from "node:crypto";
const SECRET = process.env.PAYGATE_WEBHOOK_SECRET!;     // whsec_… lấy lúc đăng ký endpoint «config»
const TOLERANCE = 300;                                  // chấp nhận lệch tối đa 5 phút «config»

// Lấy body THÔ (Buffer): chữ ký được tính trên đúng từng byte provider gửi
app.post("/webhooks/paygate", express.raw({ type: "application/json" }), async (req, res) => { «route»
  const sig = parseHeader(req.get("PayGate-Signature"));  // { t: 1795921261, v1: "722d…" } «sig»
  if (!sig) return res.status(400).send("missing signature"); «sig»
  if (Math.abs(Date.now() / 1000 - sig.t) > TOLERANCE)    // chống phát lại request cũ «ts»
    return res.status(400).send("timestamp outside tolerance"); «ts»

  const expected = crypto.createHmac("sha256", SECRET) «hmac»
    .update(sig.t + ".").update(req.body).digest();        // HMAC(secret, t + "." + raw body) «hmac»
  const given = Buffer.from(sig.v1, "hex"); «hmac»
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) «hmac»
    return res.status(400).send("bad signature");          // so sánh thời gian hằng «hmac»

  const event = JSON.parse(req.body);                      // chỉ parse SAU khi kiểm chữ ký «parse»
  await db.query( «insert»
    \`INSERT INTO webhook_inbox (event_id, type, payload, status) «insert»
     VALUES ($1, $2, $3, 'pending') ON CONFLICT (event_id) DO NOTHING\`, «insert»
    [event.id, event.type, event]);                        // trùng event id → bỏ qua «insert»
  res.sendStatus(200);                                     // trả 2xx NGAY, dưới 1 giây «ack»
});

// ❌ Cách hay gặp: làm hết việc ngay trong request
app.post("/webhooks/paygate-sync", async (req, res) => { «sync»
  const event = verifyAndParse(req);                       // (kiểm chữ ký như trên) «syncParse»
  await db.query("UPDATE orders SET status = $1 WHERE id = $2", [event.data.status, event.data.order]); «syncUpdate»
  await mailer.send(event.data.order, "Cảm ơn bạn đã thanh toán");    // ~3 giây «mail»
  await erp.createInvoice(event.data);                                // ~9 giây… «erp»
  await loyalty.addPoints(event.data.order, event.data.amount / 100); «loyalty»
  res.sendStatus(200);                                     // provider đã timeout từ lâu «syncAck»
});
`,
  },
  java: {
    file: 'PaygateWebhook.java',
    source: `// PaygateWebhook.java: nhận webhook từ PayGate (cổng thanh toán), Spring Boot
@RestController
class PaygateWebhook {
  final byte[] secret = System.getenv("PAYGATE_WEBHOOK_SECRET").getBytes(UTF_8); // whsec_… lấy lúc đăng ký endpoint «config»
  static final long TOLERANCE = 300;                             // chấp nhận lệch tối đa 5 phút «config»

  // @RequestBody byte[]: body THÔ, chữ ký tính trên đúng từng byte provider gửi
  @PostMapping("/webhooks/paygate") «route»
  ResponseEntity<String> receive(@RequestHeader("PayGate-Signature") String header, @RequestBody byte[] raw) throws Exception { «route»
    Sig sig = Sig.parse(header);                                  // { t: 1795921261, v1: "722d…" } «sig»
    if (sig == null) return ResponseEntity.badRequest().body("missing signature"); «sig»
    if (Math.abs(Instant.now().getEpochSecond() - sig.t()) > TOLERANCE) // chống phát lại request cũ «ts»
      return ResponseEntity.badRequest().body("timestamp outside tolerance"); «ts»

    Mac mac = Mac.getInstance("HmacSHA256"); «hmac»
    mac.init(new SecretKeySpec(secret, "HmacSHA256")); «hmac»
    mac.update((sig.t() + ".").getBytes(UTF_8)); «hmac»
    byte[] expected = mac.doFinal(raw);                           // HMAC(secret, t + "." + raw body) «hmac»
    if (!MessageDigest.isEqual(HexFormat.of().parseHex(sig.v1()), expected)) // so sánh thời gian hằng «hmac»
      return ResponseEntity.badRequest().body("bad signature"); «hmac»

    JsonNode event = json.readTree(raw);                          // chỉ parse SAU khi kiểm chữ ký «parse»
    jdbc.update(""" «insert»
        INSERT INTO webhook_inbox (event_id, type, payload, status) «insert»
        VALUES (?, ?, ?::jsonb, 'pending') ON CONFLICT (event_id) DO NOTHING""", «insert»
        event.get("id").asText(), event.get("type").asText(), new String(raw, UTF_8)); // trùng event id → bỏ qua «insert»
    return ResponseEntity.ok().build();                           // trả 2xx NGAY, dưới 1 giây «ack»
  }

  // ❌ Cách hay gặp: làm hết việc ngay trong request
  @PostMapping("/webhooks/paygate-sync") «sync»
  ResponseEntity<Void> sync(HttpServletRequest req) throws Exception { «sync»
    Event e = verifyAndParse(req);                                // (kiểm chữ ký như trên) «syncParse»
    jdbc.update("UPDATE orders SET status = ? WHERE id = ?", e.data().status(), e.data().order()); «syncUpdate»
    mailer.send(e.data().order(), "Cảm ơn bạn đã thanh toán");    // ~3 giây «mail»
    erp.createInvoice(e.data());                                  // ~9 giây… «erp»
    loyalty.addPoints(e.data().order(), e.data().amount() / 100); «loyalty»
    return ResponseEntity.ok().build();                           // provider đã timeout từ lâu «syncAck»
  }
}
`,
  },
  csharp: {
    file: 'Webhook.cs',
    source: `// Webhook.cs: nhận webhook từ PayGate (cổng thanh toán), ASP.NET Core minimal API
var secret = Encoding.UTF8.GetBytes(builder.Configuration["PAYGATE_WEBHOOK_SECRET"]!); // whsec_… lấy lúc đăng ký endpoint «config»
const long Tolerance = 300;                                       // chấp nhận lệch tối đa 5 phút «config»

app.MapPost("/webhooks/paygate", async (HttpRequest req, NpgsqlConnection db) => { «route»
    using var ms = new MemoryStream(); await req.Body.CopyToAsync(ms); var raw = ms.ToArray(); // body THÔ «route»
    var sig = Sig.Parse(req.Headers["PayGate-Signature"]);        // { t: 1795921261, v1: "722d…" } «sig»
    if (sig is null) return Results.BadRequest("missing signature"); «sig»
    if (Math.Abs(DateTimeOffset.UtcNow.ToUnixTimeSeconds() - sig.T) > Tolerance) // chống phát lại request cũ «ts»
        return Results.BadRequest("timestamp outside tolerance"); «ts»

    var expected = HMACSHA256.HashData(secret, [.. Encoding.UTF8.GetBytes(sig.T + "."), .. raw]); // HMAC(secret, t + "." + raw body) «hmac»
    if (!CryptographicOperations.FixedTimeEquals(Convert.FromHexString(sig.V1), expected)) // so sánh thời gian hằng «hmac»
        return Results.BadRequest("bad signature"); «hmac»

    var ev = JsonSerializer.Deserialize<Event>(raw)!;             // chỉ parse SAU khi kiểm chữ ký «parse»
    await db.ExecuteAsync(""" «insert»
        INSERT INTO webhook_inbox (event_id, type, payload, status) «insert»
        VALUES (@Id, @Type, @raw::jsonb, 'pending') ON CONFLICT (event_id) DO NOTHING «insert»
        """, new { ev.Id, ev.Type, raw = Encoding.UTF8.GetString(raw) }); // trùng event id → bỏ qua «insert»
    return Results.Ok();                                          // trả 2xx NGAY, dưới 1 giây «ack»
});

// ❌ Cách hay gặp: làm hết việc ngay trong request
app.MapPost("/webhooks/paygate-sync", async (HttpRequest req, NpgsqlConnection db) => { «sync»
    var ev = await VerifyAndParse(req);                           // (kiểm chữ ký như trên) «syncParse»
    await db.ExecuteAsync("UPDATE orders SET status = @Status WHERE id = @Order", ev.Data); «syncUpdate»
    await mailer.SendAsync(ev.Data.Order, "Cảm ơn bạn đã thanh toán"); // ~3 giây «mail»
    await erp.CreateInvoiceAsync(ev.Data);                        // ~9 giây… «erp»
    await loyalty.AddPointsAsync(ev.Data.Order, ev.Data.Amount / 100); «loyalty»
    return Results.Ok();                                          // provider đã timeout từ lâu «syncAck»
});
`,
  },
  rust: {
    file: 'webhook.rs',
    source: `// webhook.rs: nhận webhook từ PayGate (cổng thanh toán), axum + sqlx
static SECRET: LazyLock<String> = LazyLock::new(|| env::var("PAYGATE_WEBHOOK_SECRET").unwrap()); // whsec_… «config»
const TOLERANCE: i64 = 300;                                      // chấp nhận lệch tối đa 5 phút «config»

// raw: Bytes = body THÔ, chữ ký tính trên đúng từng byte provider gửi
async fn paygate(State(db): State<PgPool>, headers: HeaderMap, raw: Bytes) -> (StatusCode, &'static str) { «route»
    let Some(sig) = parse_header(headers.get("PayGate-Signature")) else { // { t: 1795921261, v1: "722d…" } «sig»
        return (StatusCode::BAD_REQUEST, "missing signature"); «sig»
    };
    if (Utc::now().timestamp() - sig.t).abs() > TOLERANCE {      // chống phát lại request cũ «ts»
        return (StatusCode::BAD_REQUEST, "timestamp outside tolerance"); «ts»
    }
    let mut mac = Hmac::<Sha256>::new_from_slice(SECRET.as_bytes()).unwrap(); «hmac»
    mac.update(format!("{}.", sig.t).as_bytes()); mac.update(&raw); // HMAC(secret, t + "." + raw body) «hmac»
    if mac.verify_slice(&hex::decode(&sig.v1).unwrap_or_default()).is_err() { // so sánh thời gian hằng «hmac»
        return (StatusCode::BAD_REQUEST, "bad signature"); «hmac»
    }
    let ev: Event = serde_json::from_slice(&raw).unwrap();       // chỉ parse SAU khi kiểm chữ ký «parse»
    sqlx::query("INSERT INTO webhook_inbox (event_id, type, payload, status) \\ «insert»
        VALUES ($1, $2, $3, 'pending') ON CONFLICT (event_id) DO NOTHING") «insert»
        .bind(&ev.id).bind(&ev.kind).bind(Json(&ev)).execute(&db).await.unwrap(); // trùng event id → bỏ qua «insert»
    (StatusCode::OK, "")                                         // trả 2xx NGAY, dưới 1 giây «ack»
}

// ❌ Cách hay gặp: làm hết việc ngay trong request
async fn paygate_sync(State(db): State<PgPool>, headers: HeaderMap, raw: Bytes) -> StatusCode { «sync»
    let ev = verify_and_parse(&headers, &raw);                   // (kiểm chữ ký như trên) «syncParse»
    sqlx::query("UPDATE orders SET status = $1 WHERE id = $2").bind(&ev.data.status).bind(&ev.data.order).execute(&db).await.unwrap(); «syncUpdate»
    mailer.send(&ev.data.order, "Cảm ơn bạn đã thanh toán").await; // ~3 giây «mail»
    erp.create_invoice(&ev.data).await;                          // ~9 giây… «erp»
    loyalty.add_points(&ev.data.order, ev.data.amount / 100).await; «loyalty»
    StatusCode::OK                                               // provider đã timeout từ lâu «syncAck»
}
`,
  },
};

const WORKER: CodeFile['variants'] = {
  go: {
    file: 'worker.go',
    source: `// worker.go: xử lý inbox bất đồng bộ (chạy riêng, retry thoải mái), pgx
func processNext(ctx context.Context) error {
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		var ev InboxRow
		err := tx.QueryRow(ctx, \`SELECT event_id, payload FROM webhook_inbox WHERE status = 'pending' «pick»
			ORDER BY received_at LIMIT 1 FOR UPDATE SKIP LOCKED\`).Scan(&ev.ID, &ev.Payload) «pick»
		if errors.Is(err, pgx.ErrNoRows) { return nil } «pick»
		if err != nil { return err }
		p := ev.Payload.Data
		// Chỉ áp dụng khi sự kiện MỚI hơn trạng thái đang có (chống sai thứ tự)
		tag, err := tx.Exec(ctx, \`UPDATE orders SET status = $1, psp_version = $2 «apply»
			WHERE id = $3 AND psp_version < $2\`, p.Status, p.Version, p.Order) «apply»
		if err != nil { return err }
		applied := tag.RowsAffected() == 1
		if applied && p.Status == "succeeded" { // email, ERP, điểm: qua outbox «outbox»
			if _, err = tx.Exec(ctx, "INSERT INTO outbox (topic, payload) VALUES ('order.paid', $1)", p); err != nil { return err } «outbox»
		}
		status := map[bool]string{true: "done", false: "stale"}[applied] «mark»
		_, err = tx.Exec(ctx, "UPDATE webhook_inbox SET status = $1 WHERE event_id = $2", status, ev.ID) «mark»
		return err
	})
}
// Khi payload không có version: bỏ qua payload, hỏi API trạng thái MỚI NHẤT
//   fresh, _ := paygate.Payments.Get(ctx, p.ID)

// Lưới an toàn: mỗi giờ đối soát với API của provider, bù sự kiện bị lỡ (robfig/cron)
c.AddFunc("0 * * * *", func() { «reconcile»
	for ev := range paygate.Events.List(ctx, lastHour()) { insertInboxIfMissing(ev) } «reconcile»
}) «reconcile»
`,
  },
  node: {
    file: 'worker.ts',
    source: `// worker.ts: xử lý inbox bất đồng bộ (chạy riêng, retry thoải mái), pg-promise
async function processNext() {
  await db.tx(async (t) => {
    const ev = await t.oneOrNone( «pick»
      \`SELECT * FROM webhook_inbox WHERE status = 'pending' «pick»
       ORDER BY received_at LIMIT 1 FOR UPDATE SKIP LOCKED\`); «pick»
    if (!ev) return; «pick»
    const p = ev.payload.data;
    // Chỉ áp dụng khi sự kiện MỚI hơn trạng thái đang có (chống sai thứ tự)
    const upd = await t.result( «apply»
      \`UPDATE orders SET status = $1, psp_version = $2 «apply»
       WHERE id = $3 AND psp_version < $2\`, [p.status, p.version, p.order]); «apply»
    if (upd.rowCount === 1 && p.status === "succeeded")      // email, ERP, điểm: qua outbox «outbox»
      await t.none("INSERT INTO outbox (topic, payload) VALUES ('order.paid', $1)", [p]); «outbox»
    await t.none("UPDATE webhook_inbox SET status = $1 WHERE event_id = $2", «mark»
      [upd.rowCount ? "done" : "stale", ev.event_id]); «mark»
  });
}
// Khi payload không có version: bỏ qua payload, hỏi API trạng thái MỚI NHẤT
//   const fresh = await paygate.payments.retrieve(p.id);

// Lưới an toàn: mỗi giờ đối soát với API của provider, bù sự kiện bị lỡ (node-cron)
cron.schedule("0 * * * *", async () => { «reconcile»
  for await (const ev of paygate.events.list({ created_gte: lastHour() })) «reconcile»
    await insertInboxIfMissing(ev); «reconcile»
});
`,
  },
  java: {
    file: 'InboxWorker.java',
    source: `// InboxWorker.java: xử lý inbox bất đồng bộ (chạy riêng, retry thoải mái), Spring
@Component
class InboxWorker {
  @Scheduled(fixedDelay = 500) @Transactional
  public void processNext() {
    var evs = jdbc.query(""" «pick»
        SELECT * FROM webhook_inbox WHERE status = 'pending' «pick»
        ORDER BY received_at LIMIT 1 FOR UPDATE SKIP LOCKED""", INBOX_ROW); «pick»
    if (evs.isEmpty()) return; «pick»
    var ev = evs.get(0); var p = ev.payload().data();
    // Chỉ áp dụng khi sự kiện MỚI hơn trạng thái đang có (chống sai thứ tự)
    int upd = jdbc.update(""" «apply»
        UPDATE orders SET status = ?, psp_version = ? «apply»
        WHERE id = ? AND psp_version < ?""", p.status(), p.version(), p.order(), p.version()); «apply»
    if (upd == 1 && p.status().equals("succeeded"))             // email, ERP, điểm: qua outbox «outbox»
      jdbc.update("INSERT INTO outbox (topic, payload) VALUES ('order.paid', ?::jsonb)", toJson(p)); «outbox»
    jdbc.update("UPDATE webhook_inbox SET status = ? WHERE event_id = ?", «mark»
        upd == 1 ? "done" : "stale", ev.eventId()); «mark»
  }
  // Khi payload không có version: bỏ qua payload, hỏi API trạng thái MỚI NHẤT
  //   var fresh = paygate.payments().retrieve(p.id());

  // Lưới an toàn: mỗi giờ đối soát với API của provider, bù sự kiện bị lỡ
  @Scheduled(cron = "0 0 * * * *") «reconcile»
  public void reconcile() { paygate.events().list(lastHour()).forEach(this::insertInboxIfMissing); } «reconcile»
}
`,
  },
  csharp: {
    file: 'InboxWorker.cs',
    source: `// InboxWorker.cs: xử lý inbox bất đồng bộ (chạy riêng, retry thoải mái), Dapper
async Task ProcessNext(NpgsqlConnection db) {
    await using var tx = await db.BeginTransactionAsync();
    var ev = await db.QueryFirstOrDefaultAsync<InboxRow>(""" «pick»
        SELECT * FROM webhook_inbox WHERE status = 'pending' «pick»
        ORDER BY received_at LIMIT 1 FOR UPDATE SKIP LOCKED «pick»
        """, transaction: tx); «pick»
    if (ev is null) return; «pick»
    var p = ev.Payload.Data;
    // Chỉ áp dụng khi sự kiện MỚI hơn trạng thái đang có (chống sai thứ tự)
    var upd = await db.ExecuteAsync(""" «apply»
        UPDATE orders SET status = @Status, psp_version = @Version «apply»
        WHERE id = @Order AND psp_version < @Version «apply»
        """, p, tx); «apply»
    if (upd == 1 && p.Status == "succeeded")                      // email, ERP, điểm: qua outbox «outbox»
        await db.ExecuteAsync("INSERT INTO outbox (topic, payload) VALUES ('order.paid', @p::jsonb)", new { p = JsonSerializer.Serialize(p) }, tx); «outbox»
    await db.ExecuteAsync("UPDATE webhook_inbox SET status = @s WHERE event_id = @EventId", «mark»
        new { s = upd == 1 ? "done" : "stale", ev.EventId }, tx); «mark»
    await tx.CommitAsync();
}
// Khi payload không có version: bỏ qua payload, hỏi API trạng thái MỚI NHẤT
//   var fresh = await paygate.Payments.GetAsync(p.Id);

// Lưới an toàn: mỗi giờ đối soát với API của provider, bù sự kiện bị lỡ (Hangfire)
RecurringJob.AddOrUpdate("reconcile", async () => { «reconcile»
    await foreach (var ev in paygate.Events.ListAsync(createdGte: LastHour())) await InsertInboxIfMissing(ev); «reconcile»
}, Cron.Hourly); «reconcile»
`,
  },
  rust: {
    file: 'worker.rs',
    source: `// worker.rs: xử lý inbox bất đồng bộ (chạy riêng, retry thoải mái), sqlx
async fn process_next(db: &PgPool) -> sqlx::Result<()> {
    let mut tx = db.begin().await?;
    let Some(ev) = sqlx::query_as::<_, InboxRow>("SELECT * FROM webhook_inbox WHERE status = 'pending' \\ «pick»
        ORDER BY received_at LIMIT 1 FOR UPDATE SKIP LOCKED") «pick»
        .fetch_optional(&mut *tx).await? else { return Ok(()) }; «pick»
    let p = &ev.payload.data;
    // Chỉ áp dụng khi sự kiện MỚI hơn trạng thái đang có (chống sai thứ tự)
    let upd = sqlx::query("UPDATE orders SET status = $1, psp_version = $2 WHERE id = $3 AND psp_version < $2") «apply»
        .bind(&p.status).bind(p.version).bind(&p.order).execute(&mut *tx).await?.rows_affected(); «apply»
    if upd == 1 && p.status == "succeeded" {                     // email, ERP, điểm: qua outbox «outbox»
        sqlx::query("INSERT INTO outbox (topic, payload) VALUES ('order.paid', $1)").bind(Json(p)).execute(&mut *tx).await?; «outbox»
    }
    sqlx::query("UPDATE webhook_inbox SET status = $1 WHERE event_id = $2") «mark»
        .bind(if upd == 1 { "done" } else { "stale" }).bind(&ev.event_id).execute(&mut *tx).await?; «mark»
    tx.commit().await
}
// Khi payload không có version: bỏ qua payload, hỏi API trạng thái MỚI NHẤT
//   let fresh = paygate.payments().retrieve(&p.id).await?;

// Lưới an toàn: mỗi giờ đối soát với API của provider, bù sự kiện bị lỡ (tokio-cron-scheduler)
sched.add(Job::new_async("0 0 * * * *", |_, _| Box::pin(async { «reconcile»
    for ev in paygate.events().list(last_hour()).await.unwrap() { insert_inbox_if_missing(ev).await; } «reconcile»
}))?).await?; «reconcile»
`,
  },
};

const PROVIDER_TXT = `# provider.txt: PayGate gửi webhook thế nào (giả mã)
on event e:
  body = json(e)                                  # đúng các byte sẽ gửi đi
  for attempt in 1..N:
    t   = now_unix()                              # mỗi lần gửi: t mới, chữ ký mới
    sig = hex(HMAC_SHA256(endpoint.secret, t + "." + body))
    res = POST endpoint.url, timeout 10 s
            Content-Type: application/json
            PayGate-Signature: t=<t>,v1=<sig>
    if res.status in 200..299: mark delivered; stop
    sleep(backoff(attempt) + jitter)              # ~1m, 5m, 30m, 2h, 5h… trong ~3 ngày
  mark failed
  nhiều lần thất bại liên tiếp → tắt endpoint, email cho chủ endpoint

# Bảo đảm: AT-LEAST-ONCE (có thể gửi trùng), KHÔNG đảm bảo thứ tự
`;

const SRC: Record<string, string> = { 'provider.txt': PROVIDER_TXT };
function at(file: string, ...needles: string[]): string {
  const lines = SRC[file].split('\n');
  const nums = needles.map((n) => {
    const i = lines.findIndex((l) => l.includes(n));
    if (i < 0) throw new Error(`không thấy "${n}" trong ${file}`);
    return i + 1;
  });
  return `${file}:${nums.join(',')}`;
}
function span(file: string, a: string, b: string): string {
  const lines = SRC[file].split('\n');
  const i = lines.findIndex((l) => l.includes(a));
  const j = lines.findIndex((l, k) => k >= i && l.includes(b));
  if (i < 0 || j < 0) throw new Error(`không thấy "${a}".."${b}" trong ${file}`);
  return `${file}:${i + 1}-${j + 1}`;
}

const L = (t: string, tone?: Tone): Line => ({ t, tone });

function reqCard(title: string, ev: 'evt_1' | 'evt_2', t: number, sig: string, order = 'A17', tone: Tone = 'net'): S['card'] {
  const type = ev === 'evt_1' ? 'payment.created' : 'payment.succeeded';
  const ver = ev === 'evt_1' ? 1 : 2;
  return {
    title,
    tone,
    lines: [
      L('POST /webhooks/paygate', 'app'),
      L(`PayGate-Signature: t=${t},`, 'dns'),
      L(`  v1=${cut(sig, 38)}`, 'dns'),
      L(`body (${ev === 'evt_1' ? 143 : 147} byte):`, 'muted'),
      L(`{"id":"${ev}","type":"${type}",`),
      L(` "data":{"id":"pay_1","order":"${order}",`, order === 'A17' ? undefined : 'danger'),
      L(`  "amount":499000,"version":${ver},…}}`),
    ],
  };
}

/* ---------------- Kịch bản ---------------- */

function build(inputs: Record<string, unknown>) {
  const sigMode: Sig = inputs.sig === 'tampered' ? 'tampered' : inputs.sig === 'replay' ? 'replay' : 'valid';
  const slow = inputs.slow === true;

  const r = recorder<S>({
    msgs: [],
    card: null,
    inbox: [],
    inboxHl: [],
    order: { status: 'pending', version: 0, emails: 0, points: 0, tone: 'muted' },
    dels: [],
    checks: [],
    verdict: null,
    clock: '09:59',
    xOn: false,
  });
  const s = r.state;
  let mid = 0;
  const send = (from: Lane, to: Lane, text: string, tone: Tone) => {
    s.msgs.push({ id: `m${mid++}`, from, to, text, tone });
    if (from === 'X' || to === 'X') s.xOn = true;
  };

  /* ---------- 1. Vì sao webhook ---------- */
  r.step({
    title: 'Polling hay để provider gọi ngược?',
    note: (
      <>
        <p>
          Shop của bạn dùng cổng thanh toán PayGate. Khách trả tiền xong, bạn cần biết <b>ngay</b> để chuyển đơn A17 sang "đã thanh toán".
          Cách ngây thơ: mỗi 10 giây gọi <code>GET /payments/pay_1</code> hỏi "xong chưa?". Với 10.000 đơn đang chờ, đó là 1.000 request mỗi
          giây, gần như tất cả trả lời "chưa".
        </p>
        <p>
          <b>Webhook</b> đảo chiều: khi có sự kiện, <b>provider gọi HTTP POST vào endpoint của bạn</b>. Nhanh và rẻ, nhưng giờ bạn là server
          nhận request từ Internet, và phải trả lời ba câu: request này có thật từ PayGate không? Nếu nó tới hai lần thì sao? Nếu tới sai thứ
          tự thì sao?
        </p>
      </>
    ),
    code: at('provider.txt', '# Bảo đảm'),
    log: log.app('polling: 10.000 đơn × 1 req/10 s = 1.000 req/s, hầu hết vô ích'),
  });

  r.step(
    {
      title: 'Đăng ký endpoint, nhận secret riêng',
      note: (
        <p>
          Trong dashboard PayGate bạn khai báo URL <code>https://api.shop.vn/webhooks/paygate</code> (bắt buộc HTTPS) và chọn loại sự kiện
          muốn nhận. PayGate sinh một <b>signing secret</b> <code>whsec_…</code> riêng cho endpoint này. Chỉ PayGate và server của bạn biết nó;
          bạn cất vào secret manager, đọc qua biến môi trường. URL thì không bí mật: ai cũng có thể POST vào đó.
        </p>
      ),
      code: 'webhook:@config',
      log: log.app('endpoint đăng ký: /webhooks/paygate, secret whsec_9fK2…'),
    },
    () => {
      s.checks = [
        { t: 'HTTPS', ok: true },
        { t: 'secret riêng cho endpoint', ok: true },
      ];
    },
  );

  /* ---------- 3. evt_1 lần đầu hỏng ---------- */
  r.step(
    {
      title: '10:00:00 evt_1 payment.created → 502 (bạn đang deploy)',
      note: (
        <>
          <p>
            Khách bắt đầu thanh toán, PayGate phát sự kiện <code>evt_1 payment.created</code> (version 1). Đúng lúc đó bạn đang deploy,
            load balancer trả <b>502</b>. Với provider, mọi thứ không phải 2xx (kể cả timeout) đều là <b>thất bại</b>.
          </p>
          <p>
            Provider không bỏ cuộc: nó <b>hẹn gửi lại</b> theo lịch backoff tăng dần có jitter (~1 phút, 5 phút, 30 phút, 2 giờ… kéo dài vài
            ngày). Xem bảng "PayGate gửi" bên phải.
          </p>
        </>
      ),
      code: span('provider.txt', 'if res.status in 200..299', 'sleep(backoff(attempt)'),
      log: [log.net('PayGate → POST evt_1'), log.warn('← 502 Bad Gateway (deploy)'), log.app('PayGate: hẹn gửi lại evt_1 lúc 10:01:30')],
    },
    () => {
      s.clock = '10:00:00';
      s.checks = [];
      send('P', 'E', 'POST evt_1', 'net');
      send('E', 'P', '502 (deploy)', 'danger');
      s.dels = [{ ev: 'evt_1', n: 1, at: '10:00:00', res: '502', tone: 'danger', next: '10:01:30' }];
    },
  );

  /* ---------- 4-8. evt_2 ---------- */
  r.step(
    {
      title: '10:01:00 evt_2 payment.succeeded: PayGate ký request',
      note: (
        <>
          <p>
            Tiền đã trừ, PayGate tạo <code>evt_2 payment.succeeded</code> (version 2). Trước khi gửi, nó tính chữ ký:{' '}
            <code>HMAC-SHA256(secret, t + "." + body)</code> với <code>t</code> là thời điểm gửi (unix giây). Kết quả đặt trong header{' '}
            <code>PayGate-Signature: t=…,v1=…</code>.
          </p>
          <p>
            HMAC là "chữ ký" bằng khoá chung: không có secret thì không tính được, và đổi <b>một byte</b> của body hay của t là ra chuỗi hoàn
            toàn khác. Đưa <code>t</code> vào phần được ký là để kẻ khác không thể lấy một request cũ rồi sửa t cho "mới". (Giá trị trong bài
            là HMAC thật với secret demo.)
          </p>
        </>
      ),
      code: span('provider.txt', 'body = json(e)', 'sig = hex(HMAC_SHA256'),
      log: log.app(`PayGate: sig = HMAC(whsec, "${T2}." + body) = ${SIG2.slice(0, 12)}…`),
    },
    () => {
      s.clock = '10:01:01';
      s.card = reqCard('Request PayGate gửi (evt_2)', 'evt_2', T2, SIG2);
    },
  );

  r.step(
    {
      title: 'POST /webhooks/paygate: đọc body THÔ',
      note: (
        <>
          <p>
            Request tới endpoint. Handler đọc <b>body thô</b> (Express <code>express.raw</code> thay vì <code>express.json</code>, Go <code>io.ReadAll(r.Body)</code>, Spring <code>@RequestBody byte[]</code>, axum <code>Bytes</code>): chữ ký được tính trên{' '}
            <b>đúng chuỗi byte</b> PayGate gửi. Nếu parse JSON rồi serialize lại để kiểm, thứ tự khoá, khoảng trắng, cách
            viết số hay ký tự unicode có thể khác đi một byte, và chữ ký hợp lệ sẽ bị báo sai.
          </p>
          <p>Lỗi này rất hay gặp khi một middleware toàn cục đã parse body từ trước. Route webhook phải được đặt trước nó.</p>
        </>
      ),
      code: 'webhook:@route',
      log: log.net(`→ POST /webhooks/paygate (147 byte, t=${T2})`),
    },
    () => {
      send('P', 'E', 'POST evt_2 + chữ ký', 'net');
      s.dels.push({ ev: 'evt_2', n: 1, at: '10:01:01', res: '…', tone: 'muted', next: '' });
    },
  );

  r.step(
    {
      title: 'Kiểm timestamp: lệch quá 5 phút thì từ chối',
      note: (
        <p>
          Server so <code>t</code> trong header với đồng hồ của mình: lệch 0 giây, trong dung sai 300 giây. Bước này chặn <b>replay</b>: một
          request hợp lệ bị ai đó ghi lại (log proxy, công cụ debug) rồi gửi lại hàng giờ sau sẽ có <code>t</code> cũ. Vì <code>t</code>{' '}
          nằm trong phần được ký, kẻ đó không sửa được. Dung sai cần đủ rộng cho đồng hồ lệch nhẹ (hãy chạy NTP) và độ trễ mạng.
        </p>
      ),
      code: 'webhook:@ts',
      log: log.ok('|now − t| = 0 s ≤ 300 s'),
    },
    () => {
      s.checks = [{ t: '|now − t| = 0 s ≤ 300 s', ok: true }];
    },
  );

  r.step(
    {
      title: 'Tính lại HMAC, so bằng timingSafeEqual',
      note: (
        <>
          <p>
            Server tự tính <code>HMAC-SHA256(SECRET, "{T2}." + raw body)</code> rồi so với <code>v1</code> trong header. Khớp: request do
            người giữ secret tạo ra, và body không bị sửa một byte nào.
          </p>
          <p>
            So bằng hàm thời gian hằng (Go <code>hmac.Equal</code>, Node <code>crypto.timingSafeEqual</code>, Java <code>MessageDigest.isEqual</code>, .NET <code>FixedTimeEquals</code>), không dùng <code>==</code>: phép so chuỗi thường dừng ở byte sai đầu tiên, kẻ tấn
            công đo thời gian phản hồi có thể dò dần từng byte của chữ ký đúng. Bản Node phải kiểm độ dài trước vì <code>timingSafeEqual</code> ném lỗi khi
            hai buffer khác độ dài.
          </p>
        </>
      ),
      code: 'webhook:@hmac',
      log: log.ok(`HMAC tính lại = ${SIG2.slice(0, 12)}… == v1 ✓`),
    },
    () => {
      s.card = {
        title: 'Server kiểm chữ ký',
        tone: 'ok',
        lines: [
          L('signed = t + "." + raw body', 'muted'),
          L(`       = "${T2}.{"id":"evt_2",…}"`),
          L('expected = HMAC-SHA256(whsec_…, signed)', 'muted'),
          L(`  = ${cut(SIG2, 42)}`, 'kernel'),
          L(`v1 = ${cut(SIG2, 42)}`, 'dns'),
          L('timingSafeEqual(v1, expected) → true ✓', 'ok'),
        ],
      };
      s.checks = [
        { t: 'timestamp', ok: true },
        { t: 'HMAC khớp', ok: true },
      ];
    },
  );

  if (!slow) {
    /* ---------- Cách đúng: ghi inbox, trả 200 ngay ---------- */
    r.step(
      {
        title: 'Ghi vào inbox (UNIQUE event_id) rồi trả 200 ngay',
        note: (
          <>
            <p>
              Chỉ sau khi chữ ký đúng mới parse JSON. Endpoint <b>không xử lý nghiệp vụ</b>: nó chỉ chèn sự kiện vào bảng{' '}
              <code>webhook_inbox</code> (khoá chính <code>event_id</code>) với trạng thái pending, rồi trả <b>200</b>. Tổng cộng vài chục ms.
            </p>
            <p>
              Hai lợi ích. Provider có timeout ngắn (ở đây 10 giây): trả nhanh thì không bị coi là thất bại. Và sự kiện đã nằm an toàn trong DB
              của bạn trước khi nói "đã nhận", nên worker có lỗi cũng không mất. <code>ON CONFLICT DO NOTHING</code> lo phần gửi trùng.
            </p>
          </>
        ),
        code: 'webhook:@parse,@insert,@ack',
        log: [log.app("INSERT webhook_inbox (evt_2, pending) → 1 dòng"), log.ok('← 200 (38 ms)')],
      },
      () => {
        send('E', 'D', 'INSERT inbox evt_2', 'hw');
        send('E', 'P', '200 (38 ms)', 'ok');
        s.inbox = [{ id: 'evt_2', type: 'payment.succeeded', status: 'pending', tone: 'kernel' }];
        s.inboxHl = [0];
        s.dels[1] = { ev: 'evt_2', n: 1, at: '10:01:01', res: '200', tone: 'ok', next: '' };
        s.card = null;
        s.checks = [
          { t: 'chữ ký', ok: true },
          { t: 'đã lưu bền', ok: true },
          { t: 'trả lời < 1 s', ok: true },
        ];
      },
    );
    r.step(
      {
        title: '…nhưng response 200 rơi mất trên đường về',
        note: (
          <p>
            Kết nối giữa PayGate và load balancer bị reset ngay sau khi bạn gửi 200. Bạn đã xử lý, nhưng PayGate <b>không nhận được</b> xác
            nhận, nên với nó lần gửi này thất bại, hẹn gửi lại lúc 10:02:01. Đây là lý do mọi provider chỉ hứa <b>at-least-once</b>: trong một
            mạng có thể mất gói, không ai bảo đảm được "đúng một lần" cho việc gửi.
          </p>
        ),
        code: at('provider.txt', '# Bảo đảm'),
        log: log.warn('PayGate: không nhận được 2xx cho evt_2 → gửi lại lúc 10:02:01'),
      },
      () => {
        s.inboxHl = [];
        send('P', 'P', '✗ reset: không thấy 200', 'danger');
        s.dels[1] = { ev: 'evt_2', n: 1, at: '10:01:01', res: '200 (mất)', tone: 'danger', next: '10:02:01' };
      },
    );
    r.step(
      {
        title: 'Worker xử lý evt_2: đơn A17 → succeeded (v2)',
        note: (
          <>
            <p>
              Worker chạy riêng, lấy sự kiện pending bằng <code>FOR UPDATE SKIP LOCKED</code> (nhiều worker không giành nhau một dòng). Nó cập
              nhật đơn <b>có điều kiện</b>: <code>WHERE psp_version &lt; 2</code>. Đơn đang ở version 0, nên cập nhật thành công: status
              succeeded, version 2.
            </p>
            <p>
              Việc phụ (email cảm ơn, hoá đơn ERP, cộng điểm) không gọi trực tiếp mà ghi vào <b>outbox</b> trong cùng transaction (bài{' '}
              <a href="#/lesson/transactional-outbox">Transactional outbox</a>). Worker lỗi giữa chừng thì transaction rollback, sự kiện vẫn
              pending, lần sau làm lại từ đầu.
            </p>
          </>
        ),
        code: 'worker:@pick,@apply,@outbox,@mark',
        log: [log.app('UPDATE orders SET status=succeeded, psp_version=2 WHERE id=A17 AND psp_version < 2 → 1'), log.ok('outbox: order.paid (email, ERP, điểm)')],
      },
      () => {
        s.clock = '10:01:02';
        send('W', 'D', 'UPDATE A17 (v<2) → 1', 'hw');
        s.order = { status: 'succeeded', version: 2, emails: 1, points: 4990, tone: 'ok' };
        s.inbox[0] = { ...s.inbox[0], status: 'done', tone: 'ok' };
        s.inboxHl = [0];
        s.checks = [{ t: 'psp_version 0 < 2 → áp dụng', ok: true }];
      },
    );
  } else {
    /* ---------- Cách sai: xử lý đồng bộ ---------- */
    r.step(
      {
        title: 'Handler làm hết việc ngay trong request (12 giây)',
        note: (
          <>
            <p>
              Phiên bản này xử lý <b>đồng bộ</b>: cập nhật đơn, gửi email cảm ơn (~3 s), tạo hoá đơn trên ERP (~9 s), cộng điểm thưởng, rồi mới
              trả 200. Viết thế rất tự nhiên, và chạy tốt trên máy dev.
            </p>
            <p>Vấn đề: PayGate chỉ chờ 10 giây. Và handler này không ghi nhận event id nào, cũng không xem version.</p>
          </>
        ),
        code: 'webhook:@sync,@syncParse,@syncUpdate,@mail,@erp',
        log: [log.app('UPDATE orders SET status=succeeded WHERE id=A17'), log.app('mailer.send … (3 s), erp.createInvoice … (9 s)')],
      },
      () => {
        send('E', 'D', 'UPDATE A17 succeeded', 'hw');
        send('E', 'E', 'email + ERP… 12 s', 'muted');
        s.order = { status: 'succeeded', version: 0, emails: 1, points: 0, tone: 'ok' };
        s.card = null;
      },
    );
    r.step(
      {
        title: '10:01:11 PayGate timeout 10 s → đánh dấu thất bại',
        note: (
          <p>
            Sau 10 giây không có phản hồi, PayGate đóng kết nối và ghi lần gửi #1 của evt_2 là <b>thất bại (timeout)</b>, hẹn gửi lại lúc
            10:02:11. Nó không biết bạn đang xử lý dở. Endpoint chậm liên tục còn khiến provider <b>tắt hẳn endpoint</b> sau nhiều lần thất
            bại, và bạn mất mọi sự kiện cho tới khi bật lại.
          </p>
        ),
        code: at('provider.txt', 'res = POST endpoint.url, timeout 10 s'),
        log: log.warn('PayGate: evt_2 #1 timeout sau 10 s → gửi lại lúc 10:02:11'),
      },
      () => {
        s.clock = '10:01:11';
        send('P', 'P', '⏱ timeout 10 s', 'danger');
        s.dels[1] = { ev: 'evt_2', n: 1, at: '10:01:01', res: 'timeout', tone: 'danger', next: '10:02:11' };
      },
    );
    r.step(
      {
        title: '10:01:13 handler xong: email đã gửi, điểm đã cộng, 200 vô ích',
        note: (
          <p>
            Handler chạy tiếp tới cuối: email #1 đã đi, điểm +4.990 đã cộng, và gửi 200 vào một kết nối PayGate đã bỏ. Tất cả tác dụng phụ{' '}
            <b>đã xảy ra</b>, nhưng provider vẫn tin là chưa giao được.
          </p>
        ),
        code: 'webhook:@loyalty,@syncAck',
        log: [log.ok('email #1, điểm +4.990'), log.warn('← 200 vào kết nối đã đóng')],
      },
      () => {
        s.clock = '10:01:13';
        send('E', 'P', '200 (quá muộn)', 'danger');
        s.order = { status: 'succeeded', version: 0, emails: 1, points: 4990, tone: 'ok' };
      },
    );
  }

  /* ---------- Sai thứ tự: evt_1 tới muộn ---------- */
  r.step(
    {
      title: '10:01:30 evt_1 payment.created tới SAU evt_2',
      note: (
        <>
          <p>
            Lần gửi lại của <code>evt_1</code> (bị 502 lúc deploy) giờ mới tới. Nó mô tả trạng thái <b>cũ hơn</b>: pending, version 1. Thứ tự
            thực tế: created → succeeded; thứ tự bạn nhận: succeeded → created. Provider gửi song song và retry độc lập từng sự kiện, nên{' '}
            <b>không bảo đảm thứ tự</b>.
          </p>
          <p>
            Lưu ý chữ ký mới: mỗi lần gửi có <code>t</code> riêng nên <code>v1</code> khác (<code>{SIG1.slice(0, 10)}…</code>). Chữ ký đúng,
            timestamp đúng.
          </p>
        </>
      ),
      code: slow ? 'webhook:@syncParse' : 'webhook:@parse,@insert,@ack',
      log: [log.net('PayGate → POST evt_1 (lần 2)'), log.ok('chữ ký ✓ timestamp ✓')],
    },
    () => {
      s.clock = '10:01:30';
      send('P', 'E', 'POST evt_1 (lần 2)', 'net');
      s.dels[0] = { ...s.dels[0], next: '' };
      s.dels.push({ ev: 'evt_1', n: 2, at: '10:01:30', res: '200', tone: 'ok', next: '' });
      s.card = reqCard('Request evt_1 (lần gửi thứ 2)', 'evt_1', 1795921290, SIG1);
      s.checks = [
        { t: 'chữ ký', ok: true },
        { t: 'timestamp', ok: true },
      ];
      if (!slow) {
        send('E', 'D', 'INSERT inbox evt_1', 'hw');
        send('E', 'P', '200', 'ok');
        s.inbox.push({ id: 'evt_1', type: 'payment.created', status: 'pending', tone: 'kernel' });
        s.inboxHl = [1];
      }
    },
  );

  if (!slow) {
    r.step(
      {
        title: 'Worker: psp_version 2 không nhỏ hơn 1 → bỏ qua (stale)',
        note: (
          <>
            <p>
              Worker chạy câu UPDATE có điều kiện <code>WHERE psp_version &lt; 1</code>. Đơn đang ở version 2, nên <b>0 dòng</b> được cập
              nhật: sự kiện cũ không thể kéo đơn từ succeeded lùi về pending. Inbox ghi <code>stale</code> để còn tra cứu.
            </p>
            <p>
              PayGate trong bài giả định có version tăng theo từng payment. Nếu provider không có version, đừng dùng timestamp sự kiện như số thứ tự: nhiều sự kiện có thể cùng timestamp. Coi webhook là <b>tín hiệu có thay đổi</b>, gọi API lấy trạng thái hiện tại và tuần tự hoá hoặc kiểm trạng thái chuyển tiếp khi cập nhật. Hai worker đọc API ở hai thời điểm vẫn có thể ghi ngược nếu thiếu kiểm soát đồng thời.
            </p>
          </>
        ),
        code: 'worker:@apply',
        log: [log.app('UPDATE orders … WHERE id=A17 AND psp_version < 1 → 0 dòng'), log.ok('evt_1 → stale, đơn vẫn succeeded')],
      },
      () => {
        send('W', 'D', 'UPDATE A17 (v<1) → 0', 'hw');
        s.inbox[1] = { ...s.inbox[1], status: 'stale', tone: 'muted' };
        s.checks = [{ t: 'psp_version 2 < 1 ? không → bỏ qua', ok: true }];
        s.card = null;
      },
    );
  } else {
    r.step(
      {
        title: 'Handler đồng bộ ghi đè: đơn A17 lùi về pending!',
        note: (
          <p>
            Handler đồng bộ chạy <code>UPDATE orders SET status = 'pending'</code> không điều kiện. Đơn đã trả tiền bị kéo lùi về "chờ thanh
            toán". Khách thấy đơn chưa thanh toán, kho không xuất hàng, và có thể bị nhắc thanh toán lần nữa.
          </p>
        ),
        code: 'webhook:@syncUpdate',
        log: log.warn('UPDATE orders SET status=pending WHERE id=A17 (ghi đè trạng thái mới hơn!)'),
      },
      () => {
        send('E', 'D', 'UPDATE A17 pending ✗', 'danger');
        send('E', 'P', '200', 'ok');
        s.order = { ...s.order, status: 'pending', tone: 'danger' };
        s.card = null;
        s.checks = [{ t: 'kiểm thứ tự / version', ok: false }];
      },
    );
  }

  /* ---------- Gửi trùng ---------- */
  const retryAt = slow ? '10:02:11' : '10:02:01';
  r.step(
    {
      title: `${retryAt} PayGate gửi lại evt_2 (trùng)`,
      note: slow ? (
        <p>
          Đến hẹn, PayGate gửi lại evt_2. Handler đồng bộ không nhớ đã xử lý evt_2: nó cập nhật đơn (lần này may mắn kéo về succeeded), gửi{' '}
          <b>email cảm ơn lần 2</b>, tạo <b>hoá đơn ERP thứ 2</b>, cộng điểm <b>lần 2</b>. Lần này nó trả 200 trong 12 giây… lại timeout, và
          vòng lặp có thể tiếp diễn tới khi provider bỏ cuộc.
        </p>
      ) : (
        <>
          <p>
            Đến hẹn, PayGate gửi lại evt_2 với <code>t</code> mới và chữ ký mới (<code>{SIG2_RETRY.slice(0, 10)}…</code>): hoàn toàn hợp lệ.
            Endpoint chèn vào inbox nhưng <code>ON CONFLICT (event_id) DO NOTHING</code> kích hoạt: 0 dòng. Không có gì mới để worker làm.
          </p>
          <p>
            Endpoint vẫn trả <b>200</b>: với provider, "đã nhận rồi" cũng là thành công. Trả 409 hay 500 cho sự kiện trùng chỉ khiến nó gửi lại
            mãi.
          </p>
        </>
      ),
      code: slow ? 'webhook:@mail,@erp,@loyalty' : 'webhook:@insert',
      log: slow
        ? [log.net('PayGate → POST evt_2 (lần 2)'), log.warn('email #2, hoá đơn ERP #2, điểm +4.990 lần nữa')]
        : [log.net('PayGate → POST evt_2 (lần 2)'), log.app('INSERT inbox evt_2 → 0 dòng (đã có)'), log.ok('← 200, không xử lý lại')],
    },
    () => {
      s.clock = retryAt;
      send('P', 'E', 'POST evt_2 (lần 2)', 'net');
      s.dels[1] = { ...s.dels[1], next: '' };
      s.dels.push({ ev: 'evt_2', n: 2, at: retryAt, res: slow ? 'timeout' : '200', tone: slow ? 'danger' : 'ok', next: slow ? '10:07:11' : '' });
      if (slow) {
        send('E', 'D', 'UPDATE + email + ERP', 'danger');
        s.order = { status: 'succeeded', version: 0, emails: 2, points: 9980, tone: 'danger' };
        s.verdict = { text: 'xử lý 2 lần: email, hoá đơn, điểm trùng', tone: 'danger' };
        s.checks = [{ t: 'chống trùng theo event id', ok: false }];
      } else {
        send('E', 'D', 'INSERT evt_2 → 0 dòng', 'hw');
        send('E', 'P', '200 (trùng, bỏ qua)', 'ok');
        s.inboxHl = [0];
        s.verdict = { text: 'gửi trùng → xử lý đúng 1 lần', tone: 'ok' };
        s.checks = [{ t: 'event_id đã có → bỏ qua', ok: true }];
      }
    },
  );

  if (slow) {
    r.step(
      {
        title: 'Cách chữa: xác nhận nhanh, xử lý sau, nhớ event id',
        note: (
          <>
            <p>Ba sửa đổi, đúng như route <code>/webhooks/paygate</code> và worker:</p>
            <ul>
              <li>
                Endpoint chỉ kiểm chữ ký, <b>chèn vào inbox</b> (UNIQUE event_id) và trả 200 trong vài chục ms. Không bao giờ chạm timeout.
              </li>
              <li>Worker xử lý bất đồng bộ; sự kiện trùng bị UNIQUE chặn từ cửa.</li>
              <li>
                Cập nhật có điều kiện theo version (<code>WHERE psp_version &lt; $2</code>) để sự kiện cũ tới muộn không ghi đè. Email/ERP qua
                outbox, mỗi việc idempotent theo khoá riêng.
              </li>
            </ul>
            <p>Tắt "Endpoint xử lý đồng bộ" trong Inputs để xem phiên bản này chạy.</p>
          </>
        ),
        code: 'webhook:@parse,@insert,@ack',
        log: log.ok('sửa: ack nhanh + inbox UNIQUE(event_id) + UPDATE theo version'),
      },
      () => {
        s.checks = [
          { t: 'trả 2xx < 1 s', ok: true },
          { t: 'UNIQUE(event_id)', ok: true },
          { t: 'version guard', ok: true },
        ];
      },
    );
  }

  /* ---------- Tấn công ---------- */
  if (sigMode === 'tampered') {
    r.step(
      {
        title: '10:03 kẻ giả mạo gửi "payment.succeeded" cho đơn A99',
        note: (
          <>
            <p>
              URL webhook không bí mật (lộ trong tài liệu, JS, log). Kẻ gian có đơn A99 chưa trả tiền. Hắn lấy được một request thật (evt_2)
              và <b>sửa body</b>: <code>"order":"A17"</code> → <code>"A99"</code>, giữ nguyên header chữ ký. Timestamp vẫn trong 5 phút.
            </p>
            <p>Nếu endpoint tin body mà không kiểm chữ ký, đơn A99 sẽ được giao miễn phí.</p>
          </>
        ),
        code: 'webhook:@sig',
        log: log.warn('kẻ lạ → POST /webhooks/paygate {order: A99} + chữ ký cũ'),
      },
      () => {
        s.clock = '10:03:00';
        send('X', 'E', 'POST evt_2 (A99, sửa)', 'danger');
        s.card = reqCard('Request giả (body đã sửa)', 'evt_2', T2, SIG2, 'A99', 'danger');
        s.verdict = null;
        s.inboxHl = [];
        s.checks = [{ t: '|now − t| = 119 s ≤ 300 s', ok: true }];
      },
    );
    r.step(
      {
        title: 'HMAC tính lại khác chữ ký → 400, không có gì được ghi',
        note: (
          <>
            <p>
              Server tính HMAC trên body <b>đã sửa</b>: ra <code>{SIG_TAMPER.slice(0, 12)}…</code>, khác hẳn <code>{SIG2.slice(0, 12)}…</code>{' '}
              trong header. Đổi 2 ký tự trong body là đổi toàn bộ chữ ký; muốn có chữ ký đúng cho body mới thì phải có secret. Trả{' '}
              <b>400</b>, không parse, không ghi inbox.
            </p>
            <p>
              Cũng vì thế: kiểm chữ ký <b>trước</b> mọi thứ khác (parse JSON, tra DB), và đừng log nội dung request chưa xác thực ở mức chi
              tiết. Nhiều provider còn công bố dải IP gửi webhook; lọc IP là lớp phụ, không thay được chữ ký.
            </p>
          </>
        ),
        code: 'webhook:@hmac',
        log: [log.warn(`expected ${SIG_TAMPER.slice(0, 12)}… ≠ v1 ${SIG2.slice(0, 12)}…`), log.ok('← 400 bad signature')],
      },
      () => {
        send('E', 'X', '400 bad signature', 'ok');
        s.card = {
          title: 'Server kiểm chữ ký (body đã bị sửa)',
          tone: 'danger',
          lines: [
            L(`signed = "${T2}.{…"order":"A99",…}"`, 'muted'),
            L('expected = HMAC-SHA256(whsec_…, signed)', 'muted'),
            L(`  = ${cut(SIG_TAMPER, 42)}`, 'kernel'),
            L(`v1 = ${cut(SIG2, 42)}`, 'dns'),
            L('timingSafeEqual → false ✗', 'danger'),
            L('→ 400, không JSON.parse, không INSERT', 'ok'),
          ],
        };
        s.checks = [
          { t: 'timestamp', ok: true },
          { t: 'HMAC khớp', ok: false },
        ];
        s.verdict = { text: 'giả mạo bị chặn', tone: 'ok' };
      },
    );
  }

  if (sigMode === 'replay') {
    r.step(
      {
        title: '11:01 kẻ lạ phát lại nguyên request evt_2 đã ghi được',
        note: (
          <>
            <p>
              Request evt_2 lúc 10:01:01 bị ghi lại nguyên vẹn (một proxy debug, một dịch vụ "request bin" dùng lúc test). Một giờ sau kẻ lạ
              gửi lại <b>y hệt từng byte</b>: body, header, chữ ký. Chữ ký này là <b>thật</b>: HMAC tính lại sẽ khớp.
            </p>
            <p>Nếu chỉ kiểm HMAC, server sẽ chấp nhận. Với sự kiện kiểu "nạp tiền vào ví", mỗi lần phát lại là một lần cộng tiền.</p>
          </>
        ),
        code: 'webhook:@sig',
        log: log.warn(`kẻ lạ → POST evt_2, t=${T2} (cũ 1 giờ), chữ ký thật`),
      },
      () => {
        s.clock = '11:01:01';
        send('X', 'E', 'POST evt_2 (phát lại)', 'danger');
        s.card = reqCard('Request phát lại (giống hệt bản gốc)', 'evt_2', T2, SIG2, 'A17', 'danger');
        s.verdict = null;
        s.inboxHl = [];
        s.checks = [];
      },
    );
    r.step(
      {
        title: 'Timestamp lệch 3.600 s > 300 s → 400',
        note: (
          <>
            <p>
              Bước kiểm timestamp chặn ngay: <code>t</code> cách hiện tại 3.600 giây. Kẻ lạ không thể sửa <code>t</code> vì nó nằm trong phần
              được ký. Trả <b>400</b>.
            </p>
            <p>
              Nếu hắn phát lại <b>trong vòng 5 phút</b>? Khi đó timestamp và chữ ký đều qua, và lớp bảo vệ cuối là <b>event_id</b>:{' '}
              {slow ? (
                <>handler đồng bộ không có lớp này, nên sẽ xử lý lại. Đó là thêm một lý do để dùng inbox.</>
              ) : (
                <>
                  <code>evt_2</code> đã có trong inbox, <code>ON CONFLICT DO NOTHING</code>, không có gì xảy ra.
                </>
              )}{' '}
              Timestamp giới hạn cửa sổ, event id đóng nốt cửa sổ đó.
            </p>
          </>
        ),
        code: 'webhook:@ts',
        log: [log.warn('|now − t| = 3600 s > 300 s'), log.ok('← 400 timestamp outside tolerance')],
      },
      () => {
        send('E', 'X', '400 timestamp cũ', 'ok');
        s.checks = [
          { t: '|now − t| = 3600 s ≤ 300 s', ok: false },
          { t: 'HMAC (không cần kiểm nữa)', ok: true },
        ];
        if (!slow) s.inboxHl = [0];
        s.verdict = { text: 'phát lại bị chặn', tone: 'ok' };
      },
    );
  }

  /* ---------- Đối soát ---------- */
  r.step(
    {
      title: 'Lưới an toàn: đối soát định kỳ với API của provider',
      note: (
        <>
          <p>
            Webhook là đường <b>nhanh</b>, không phải đường <b>duy nhất</b>. Endpoint có thể tắt lâu hơn thời gian retry của provider, secret
            bị cấu hình sai sau một lần deploy, provider tắt endpoint vì lỗi liên tục. Một cron mỗi giờ gọi <code>GET /events?created_gte=…</code>{' '}
            và chèn vào inbox những sự kiện còn thiếu (UNIQUE lo trùng).
          </p>
          <p>
            Theo dõi thêm: tỉ lệ 4xx/5xx ở endpoint webhook, số sự kiện pending lâu trong inbox, và trang "deliveries" trên dashboard provider.
          </p>
        </>
      ),
      code: 'worker:@reconcile',
      log: log.app('cron: paygate.events.list(created_gte: 10:00) → 2 sự kiện, 0 thiếu'),
    },
    () => {
      s.clock = sigMode === 'replay' ? '11:00 → 12:00' : '11:00:00';
      send('W', 'P', 'GET /events (đối soát)', 'kernel');
      s.card = null;
      s.checks = [];
      s.inboxHl = [];
    },
  );

  /* ---------- Tổng kết ---------- */
  r.step(
    {
      title: slow ? 'Tổng kết: endpoint chậm biến retry thành xử lý trùng' : 'Tổng kết: webhook an toàn, trùng và sai thứ tự đều vô hại',
      note: (
        <>
          <p>
            Năm quy tắc: kiểm <b>HMAC trên raw body</b> bằng so sánh thời gian hằng; kiểm <b>timestamp</b> trong dung sai để chống phát lại;{' '}
            <b>trả 2xx nhanh</b> và xử lý bất đồng bộ; <b>chống trùng bằng event id</b> vì provider chỉ hứa at-least-once; và{' '}
            <b>không tin thứ tự</b>: so version hoặc hỏi lại API.
            {slow && ' Ở lần chạy này: đơn bị kéo lùi về pending một lúc, email và điểm thưởng bị nhân đôi.'}
          </p>
          <p>
            Thử đổi <b>Chữ ký</b> (hợp lệ / body bị sửa / phát lại) và bật/tắt <b>Endpoint xử lý đồng bộ</b> trong Inputs. Liên hệ câu hỏi của
            chặng: "Client timeout rồi gửi lại, server làm sao để không xử lý hai lần?" Ở webhook, provider chính là client đó.
          </p>
        </>
      ),
      log: slow ? log.warn(`kết quả: ${s.order.emails} email, ${s.order.points} điểm (lẽ ra 1 và 4990)`) : log.ok('kết quả: 1 email, 4990 điểm, đơn succeeded'),
    },
    () => {
      s.checks = [];
      if (!slow) s.verdict = { text: 'mỗi sự kiện có tác dụng đúng 1 lần', tone: 'ok' };
      else s.verdict = { text: 'trùng email, hoá đơn, điểm', tone: 'danger' };
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const LX: Record<Lane, number> = { X: 55, P: 168, E: 288, W: 404, D: 520 };
const TOP = 112;
const ROW = 31;
const WIN = 10;
const mono11: CSSProperties = { fontFamily: 'var(--mono)', fontSize: 11, lineHeight: 1.45, whiteSpace: 'pre', overflow: 'hidden' };

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const slow = inputs.slow === true;
  const vis = s.msgs.slice(-WIN);
  const last = s.msgs[s.msgs.length - 1]?.id;
  const cell: CSSProperties = { padding: '1px 6px', whiteSpace: 'nowrap' };
  const heads: { l: Lane; title: string; sub: string; tone: Tone }[] = [
    { l: 'X', title: 'Kẻ lạ', sub: 'biết URL', tone: 'danger' },
    { l: 'P', title: 'PayGate', sub: 'provider', tone: 'net' },
    { l: 'E', title: 'Endpoint', sub: slow ? 'xử lý đồng bộ' : 'POST /webhooks', tone: 'app' },
    { l: 'W', title: 'Worker', sub: slow ? '(không có)' : 'đọc inbox', tone: 'kernel' },
    { l: 'D', title: 'Postgres', sub: 'orders, inbox', tone: 'hw' },
  ];
  return (
    <Stage label="Webhook: chữ ký HMAC, retry, chống trùng">
      {heads.map((h) => (
        <g key={h.l}>
          <Box
            x={LX[h.l] - 50}
            y={14}
            w={100}
            h={50}
            title={h.title}
            sub={h.sub}
            tone={h.tone}
            dim={(h.l === 'X' && !s.xOn) || (h.l === 'W' && slow)}
            dashed={h.l === 'X'}
          />
          <line
            x1={LX[h.l]}
            x2={LX[h.l]}
            y1={66}
            y2={434}
            style={{ stroke: 'var(--line-2)', strokeDasharray: '4 5', opacity: (h.l === 'X' && !s.xOn) || (h.l === 'W' && slow) ? 0.35 : 1 }}
          />
        </g>
      ))}
      {vis.map((m, i) => {
        if (m.from === m.to) {
          const right = m.from !== 'D';
          return (
            <Mover key={m.id} x={0} y={TOP + i * ROW}>
              <circle cx={LX[m.from]} cy={6} r={4} className={`tone-${m.tone}`} style={{ fill: 'var(--tone)' }} />
              <text x={LX[m.from] + (right ? 10 : -10)} y={11} textAnchor={right ? 'start' : 'end'} className={`label tone-${m.tone} tone-text`} fontSize={13}>
                {m.text}
              </text>
            </Mover>
          );
        }
        const dir = LX[m.to] > LX[m.from] ? 1 : -1;
        return (
          <Mover key={m.id} x={0} y={TOP + i * ROW}>
            <Wire from={[LX[m.from] + 4 * dir, 0]} to={[LX[m.to] - 4 * dir, 12]} arrow="end" tone={m.tone} label={m.text} active={m.id === last} />
          </Mover>
        );
      })}

      {/* Request / chữ ký */}
      <Html x={598} y={14} w={346} h={150}>
        {s.card ? (
          <div className={`minitable tone-${s.card.tone}`} style={{ height: '100%', boxSizing: 'border-box' }}>
            <div className="minitable-title">{s.card.title}</div>
            <div style={{ padding: '3px 8px' }}>
              {s.card.lines.map((l, i) => (
                <div key={i} style={{ ...mono11, minHeight: 15, color: l.tone ? `var(--c-${l.tone})` : undefined }}>
                  {l.t}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="minitable tone-muted" style={{ height: '100%', boxSizing: 'border-box' }}>
            <div className="minitable-title">Request &amp; chữ ký</div>
            <div style={{ padding: '6px 8px', color: 'var(--muted)' }}>(không có request nào đang xét)</div>
          </div>
        )}
      </Html>

      {/* DB */}
      <Html x={598} y={172} w={346} h={176}>
        <div className="minitable tone-hw" style={{ height: '100%', boxSizing: 'border-box' }}>
          <div className="minitable-title">{slow ? 'webhook_inbox (không dùng)' : 'webhook_inbox · PRIMARY KEY (event_id)'}</div>
          <table>
            <thead>
              <tr>
                <th style={cell}>event_id</th>
                <th style={cell}>type</th>
                <th style={cell}>status</th>
              </tr>
            </thead>
            <tbody>
              {s.inbox.length === 0 ? (
                <tr>
                  <td colSpan={3} className="minitable-empty">
                    {slow ? '(handler đồng bộ không ghi lại gì)' : '(trống)'}
                  </td>
                </tr>
              ) : (
                s.inbox.map((x, i) => (
                  <tr key={x.id} className={s.inboxHl.includes(i) ? 'is-hl' : undefined}>
                    <td style={{ ...cell, fontFamily: 'var(--mono)', fontSize: 11 }}>{x.id}</td>
                    <td style={{ ...cell, fontFamily: 'var(--mono)', fontSize: 11 }}>{x.type}</td>
                    <td style={{ ...cell, fontWeight: 700, color: `var(--c-${x.tone})` }}>{x.status}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
          <div className="minitable-title" style={{ borderTop: '1px solid var(--line-2)', marginTop: 4 }}>
            orders · đơn A17 (499.000 ₫)
          </div>
          <div style={{ padding: '3px 8px', display: 'flex', gap: 12, fontSize: 13.5, whiteSpace: 'nowrap' }}>
            <span>
              status <b style={{ color: `var(--c-${s.order.tone})` }}>{s.order.status}</b>
            </span>
            <span>v{s.order.version}</span>
            <span style={{ color: s.order.emails > 1 ? 'var(--c-danger)' : undefined }}>email: {s.order.emails}</span>
            <span style={{ color: s.order.points > 4990 ? 'var(--c-danger)' : undefined }}>điểm: {s.order.points}</span>
          </div>
        </div>
      </Html>

      {/* Lịch gửi của provider */}
      <Html x={598} y={356} w={346} h={176}>
        <div className="minitable tone-net" style={{ height: '100%', boxSizing: 'border-box' }}>
          <div className="minitable-title">PayGate gửi (at-least-once, timeout 10 s)</div>
          <table>
            <thead>
              <tr>
                <th style={cell}>sự kiện</th>
                <th style={cell}>lần</th>
                <th style={cell}>lúc</th>
                <th style={cell}>kết quả</th>
                <th style={cell}>gửi lại lúc</th>
              </tr>
            </thead>
            <tbody>
              {s.dels.length === 0 ? (
                <tr>
                  <td colSpan={5} className="minitable-empty">
                    (chưa gửi gì)
                  </td>
                </tr>
              ) : (
                s.dels.slice(-5).map((d, i) => (
                  <tr key={i}>
                    <td style={{ ...cell, fontFamily: 'var(--mono)', fontSize: 11 }}>{d.ev}</td>
                    <td style={cell}>#{d.n}</td>
                    <td style={{ ...cell, fontFamily: 'var(--mono)', fontSize: 11 }}>{d.at}</td>
                    <td style={{ ...cell, fontWeight: 700, color: `var(--c-${d.tone})` }}>{d.res}</td>
                    <td style={{ ...cell, fontFamily: 'var(--mono)', fontSize: 11, color: 'var(--c-dns)' }}>{d.next || '–'}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Html>

      {/* Trạng thái */}
      <Html x={14} y={442} w={570} h={90}>
        <div className={`minitable tone-${s.verdict?.tone ?? 'muted'}`} style={{ height: '100%', boxSizing: 'border-box', padding: '5px 10px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontFamily: 'var(--mono)', fontSize: 13, fontWeight: 700, whiteSpace: 'nowrap' }}>⏱ {s.clock}</span>
            <span style={{ color: 'var(--muted)', whiteSpace: 'nowrap' }}>dung sai timestamp 300 s</span>
            {s.verdict && <span style={{ marginLeft: 'auto', fontWeight: 700, color: `var(--c-${s.verdict.tone})`, whiteSpace: 'nowrap' }}>{s.verdict.text}</span>}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6, alignItems: 'center' }}>
            <span style={{ color: 'var(--muted)' }}>Kiểm tra:</span>
            {s.checks.length === 0 && <span style={{ color: 'var(--muted)' }}>(không có)</span>}
            {s.checks.map((c, i) => (
              <span
                key={i}
                style={{
                  fontFamily: 'var(--mono)',
                  fontSize: 11.5,
                  padding: '1px 8px',
                  borderRadius: 9,
                  border: `1.5px solid var(--c-${c.ok ? 'ok' : 'danger'})`,
                  color: `var(--c-${c.ok ? 'ok' : 'danger'})`,
                }}
              >
                {c.ok ? '✓' : '✗'} {c.t}
              </span>
            ))}
          </div>
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Webhook là gì, vì sao cần</h2>
      <p>
        Webhook là một HTTP POST mà <b>hệ thống khác gọi vào server của bạn</b> khi có sự kiện: thanh toán thành công (Stripe, VNPay, MoMo),
        có commit mới (GitHub), tin nhắn mới (Slack, Zalo OA). Thay vì bạn hỏi liên tục "có gì mới không?" (polling), bên kia báo khi có
        chuyện. Nhanh hơn, rẻ hơn cho cả hai bên.
      </p>
      <p>
        Cái giá: endpoint webhook là một cửa <b>công khai</b> nhận dữ liệu làm thay đổi trạng thái nghiệp vụ (đơn đã trả tiền!). Mạng giữa hai
        bên không tin cậy, nên provider gửi lại khi không chắc, và bạn nhận sự kiện trùng, trễ, sai thứ tự.
      </p>

      <h2>Chữ ký HMAC hoạt động thế nào</h2>
      <pre>
        <code>{`PayGate-Signature: t=1795921261,v1=722d35e0cf1f2ec1…

signed_payload = "1795921261" + "." + <raw body đúng từng byte>
v1             = hex( HMAC-SHA256(key = whsec_…, signed_payload) )`}</code>
      </pre>
      <ul>
        <li>
          <b>HMAC</b> là mã xác thực dùng khoá chung: chỉ ai có secret mới tạo được giá trị đúng; đổi một byte bất kỳ là ra kết quả khác hoàn toàn.
          Nó xác thực <b>nguồn gốc</b> và <b>toàn vẹn</b>, không mã hoá (body vẫn đọc được, nên luôn dùng HTTPS).
        </li>
        <li>
          Ký cả <b>timestamp</b> để chống phát lại: request cũ có t cũ, không sửa được t mà không làm hỏng chữ ký.
        </li>
        <li>
          Kiểm trên <b>raw body</b>: parse rồi stringify lại có thể đổi byte. Express: <code>express.raw</code> cho riêng route webhook; Next.js
          / framework khác: tắt body parser cho route đó.
        </li>
        <li>
          So sánh <b>thời gian hằng</b> (<code>crypto.timingSafeEqual</code>, Python <code>hmac.compare_digest</code>, Go{' '}
          <code>hmac.Equal</code>).
        </li>
        <li>
          Hỗ trợ <b>nhiều chữ ký</b> trong header (v1=…,v1=…) để xoay secret không gián đoạn: thời gian chuyển giao, provider ký bằng cả secret
          cũ và mới.
        </li>
      </ul>
      <p>
        Một số provider dùng chữ ký <b>bất đối xứng</b> (Ed25519/RSA): bạn kiểm bằng public key, không có secret chung để lộ. Ý tưởng kiểm
        timestamp và raw body vẫn y nguyên.
      </p>

      <h2>Bốn thuộc tính phải giả định</h2>
      <table>
        <thead>
          <tr>
            <th>Thực tế</th>
            <th>Hệ quả nếu bỏ qua</th>
            <th>Cách xử lý</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>URL công khai, ai cũng POST được</td>
            <td>đơn được "thanh toán" bằng request giả</td>
            <td>kiểm HMAC trước mọi thứ</td>
          </tr>
          <tr>
            <td>Request có thể bị ghi lại rồi phát lại</td>
            <td>cộng tiền / giao hàng nhiều lần</td>
            <td>timestamp trong dung sai + event id</td>
          </tr>
          <tr>
            <td>At-least-once: có gửi trùng</td>
            <td>email, hoá đơn, điểm bị nhân đôi</td>
            <td>UNIQUE(event_id), handler idempotent</td>
          </tr>
          <tr>
            <td>Không bảo đảm thứ tự</td>
            <td>trạng thái mới bị sự kiện cũ ghi đè</td>
            <td>so version của tài nguyên; hoặc lấy trạng thái hiện tại và kiểm soát cập nhật đồng thời</td>
          </tr>
        </tbody>
      </table>

      <h2>Kiến trúc nhận webhook nên dùng</h2>
      <ol>
        <li>Route riêng, raw body, kiểm chữ ký + timestamp. Sai → 400 (hoặc 401), không làm gì thêm.</li>
        <li>
          Ghi sự kiện vào <b>inbox bền vững</b> (bảng có PRIMARY KEY event_id), commit thành công rồi trả <b>2xx</b>. DB lỗi thì trả 5xx để provider gửi lại. Nếu chuyển sang queue, dùng outbox hoặc cơ chế publish bền vững; dedup xong rồi crash trước enqueue có thể làm mất sự kiện.
        </li>
        <li>
          Worker xử lý bất đồng bộ (bài <a href="#/lesson/message-queue">Message queue</a>), cập nhật có điều kiện theo version, tác dụng phụ qua{' '}
          <a href="#/lesson/transactional-outbox">outbox</a>.
        </li>
        <li>Cron đối soát với API của provider để bù sự kiện bị lỡ.</li>
      </ol>
      <pre>
        <code>{`-- Postgres
CREATE TABLE webhook_inbox (
  event_id    text PRIMARY KEY,           -- chống trùng
  type        text NOT NULL,
  payload     jsonb NOT NULL,
  status      text NOT NULL DEFAULT 'pending',  -- pending | done | stale | failed
  received_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE orders ADD COLUMN psp_version int NOT NULL DEFAULT 0;

# Python (Flask): kiểm chữ ký
signed = f"{t}.".encode() + request.get_data()          # raw bytes
expected = hmac.new(SECRET, signed, hashlib.sha256).hexdigest()
if abs(time.time() - int(t)) > 300 or not hmac.compare_digest(expected, v1):
    abort(400)`}</code>
      </pre>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Không kiểm chữ ký "vì URL khó đoán". URL nằm trong log, tài liệu nội bộ, lịch sử chat.</li>
        <li>Kiểm chữ ký trên body đã parse lại: chữ ký đúng bị báo sai, rồi ai đó "tạm tắt" kiểm tra cho chạy được.</li>
        <li>So chữ ký bằng <code>===</code>; hoặc quên kiểm độ dài làm <code>timingSafeEqual</code> ném lỗi thành 500.</li>
        <li>Làm việc nặng trong request, provider timeout và gửi lại, xử lý chồng chéo.</li>
        <li>Trả 4xx/5xx cho sự kiện trùng hay sự kiện không quan tâm: provider retry mãi rồi tắt endpoint. Không quan tâm thì vẫn trả 200.</li>
        <li>Tin vào thứ tự đến, hoặc tin payload là trạng thái mới nhất.</li>
        <li>Dùng chung một secret cho mọi môi trường (dev/staging/prod), hoặc commit secret vào repo.</li>
      </ul>

      <h2>Góc senior</h2>
      <ul>
        <li>
          <b>Khi bạn là provider</b>: gửi từ hàng đợi riêng cho từng khách hàng (một endpoint chậm không làm nghẽn người khác), timeout ngắn,
          backoff + jitter, giới hạn số request đồng thời mỗi endpoint, tự tắt endpoint hỏng và báo chủ, có trang "deliveries" và nút "gửi lại",
          cho phép xoay secret, ghi rõ "at-least-once, không bảo đảm thứ tự" trong tài liệu.
        </li>
        <li>
          <b>SSRF</b>: khi cho khách khai báo URL webhook, server của bạn sẽ gọi tới URL tuỳ ý. Chặn địa chỉ nội bộ (169.254.169.254,
          10.0.0.0/8, localhost), kiểm lại sau khi resolve DNS, gửi qua egress proxy riêng.
        </li>
        <li>
          <b>Thin vs fat event</b>: payload "mỏng" (chỉ id + loại, người nhận gọi API lấy chi tiết) giảm phụ thuộc snapshot cũ, nhưng vẫn cần kiểm soát thứ tự ghi giữa các worker; đổi
          lại thêm một lần gọi. Payload "dày" tiện nhưng có thể đã cũ khi tới nơi.
        </li>
        <li>
          Chuẩn <b>Standard Webhooks</b> (header <code>webhook-id</code>, <code>webhook-timestamp</code>, <code>webhook-signature</code>) gom
          các quy ước trên thành một đặc tả chung: id để dedup, timestamp để chống replay, chữ ký trên <code>id.timestamp.body</code>.
        </li>
        <li>
          Đặt endpoint webhook trên một deployment riêng hoặc ít nhất một pool riêng: một đợt sự kiện dồn (provider gửi bù sau sự cố) không được
          làm chậm API chính. Inbox giúp san tải (bài <a href="#/lesson/load-leveling">Load leveling</a>).
        </li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>Làm sao chắc webhook đến từ provider thật?</b> Kiểm HMAC (hoặc chữ ký bất đối xứng) trên raw body với secret riêng, so sánh thời
          gian hằng; IP allowlist chỉ là lớp phụ.
        </li>
        <li>
          <b>Chữ ký đúng có đủ không?</b> Không: request hợp lệ có thể bị phát lại. Cần timestamp trong dung sai và chống trùng bằng event id.
        </li>
        <li>
          <b>Vì sao phải trả 200 nhanh?</b> Provider có timeout; quá hạn là coi như thất bại và gửi lại, dẫn tới xử lý trùng và có thể bị tắt
          endpoint. Lưu bền rồi xử lý bất đồng bộ.
        </li>
        <li>
          <b>Hai sự kiện tới sai thứ tự thì sao?</b> Cập nhật có điều kiện theo version tài nguyên, hoặc coi webhook là tín hiệu và gọi API lấy
          trạng thái mới nhất.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Tự tính chữ ký giống provider rồi gửi thử vào endpoint local
BODY='{"id":"evt_2","type":"payment.succeeded","data":{"order":"A17","version":2}}'
T=$(date +%s)
SIG=$(printf '%s' "$T.$BODY" | openssl dgst -sha256 -hmac "$WHSEC" | awk '{print $2}')
curl -i localhost:3000/webhooks/paygate -H 'Content-Type: application/json' \\
     -H "PayGate-Signature: t=$T,v1=$SIG" --data-raw "$BODY"

# Gửi lại đúng request đó lần nữa: phải 200 nhưng không xử lý lại
# Sửa 1 ký tự trong BODY mà giữ SIG: phải 400

# Stripe CLI: chuyển webhook thật về máy dev và bắn sự kiện thử
stripe listen --forward-to localhost:3000/webhooks/stripe
stripe trigger payment_intent.succeeded

-- Sự kiện kẹt lâu trong inbox
SELECT status, count(*), min(received_at) FROM webhook_inbox GROUP BY status;`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/idempotency-key">Idempotency key</a>, <a href="#/lesson/retry-backoff">Retry &amp; backoff</a>,{' '}
        <a href="#/lesson/transactional-outbox">Transactional outbox</a>, <a href="#/lesson/message-queue">Message queue</a>,{' '}
        <a href="#/lesson/web-security">Bảo mật web</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'webhooks',
  section: 'api',
  order: 709,
  level: 'Middle',
  title: 'Webhook: ký HMAC, retry & chống gửi trùng',
  short: 'Webhook',
  summary: 'Server gọi ngược sang hệ thống khác khi có sự kiện: chữ ký HMAC, retry có backoff, idempotency và thứ tự sự kiện.',
  code: [
    { name: 'webhook', lang: 'go', source: '', variants: WEBHOOK, caption: 'Endpoint: raw body, timestamp, HMAC, inbox, trả 200 nhanh' },
    { name: 'worker', lang: 'go', source: '', variants: WORKER, caption: 'Worker: xử lý bất đồng bộ, chống sai thứ tự, đối soát' },
    { name: 'provider.txt', lang: 'text', source: PROVIDER_TXT, caption: 'Phía provider: ký, gửi, retry có backoff' },
  ],
  inputs: [
    {
      key: 'sig',
      label: 'Chữ ký',
      type: 'select',
      options: [
        { value: 'valid', label: 'Chỉ request hợp lệ' },
        { value: 'tampered', label: 'Kẻ lạ sửa body (giữ chữ ký cũ)' },
        { value: 'replay', label: 'Kẻ lạ phát lại request cũ' },
      ],
    },
    { key: 'slow', label: 'Endpoint xử lý đồng bộ (chậm 12 s)', type: 'toggle', hint: 'Bật để xem timeout → retry → xử lý trùng' },
  ],
  defaults: { sig: 'valid', slow: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'net', label: 'PayGate gửi webhook' },
    { tone: 'app', label: 'Endpoint của bạn' },
    { tone: 'kernel', label: 'Worker, giá trị HMAC' },
    { tone: 'hw', label: 'Postgres' },
    { tone: 'dns', label: 'Header chữ ký, lịch gửi lại' },
    { tone: 'ok', label: 'Hợp lệ / xử lý đúng 1 lần' },
    { tone: 'danger', label: 'Lỗi, timeout, giả mạo, xử lý trùng' },
  ],
};

export default lesson;
