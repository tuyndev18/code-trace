import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Mover, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Lane = 'c' | 'api' | 'db' | 'psp';
type Retry = 'after' | 'inflight';

interface Msg {
  id: string;
  from: Lane;
  to: Lane;
  text: string;
  tone: Tone;
  lost?: boolean;
}
interface KeyRow {
  status: 'processing' | 'completed';
  code: string;
  hash: string;
  age: string;
}
interface PayRow {
  id: string;
  charge: string;
}
interface S {
  msgs: Msg[];
  keys: KeyRow[];
  keysHl: boolean;
  pays: PayRow[];
  paysHl: number[];
  charges: string[];
  pill: Record<Lane, { text: string; tone: Tone }>;
  clock: number;
  verdict: { text: string; tone: Tone } | null;
  screen: { text: string; tone: Tone };
}

const AMOUNT = 499_000;
const START = 10_000_000;
const KEY = '7f3a…c21';
const HASH = 'a91e…';
const vnd = (n: number) => `${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.')} ₫`;

/* ---------------- Code ---------------- */

const CLIENT: CodeFile['variants'] = {
  go: {
    file: 'client.go',
    source: `// client.go: app gọi API thanh toán (net/http)
func Pay(order *Order) (*Payment, error) { «pay»
	if order.IdempotencyKey == "" { // tạo key MỘT lần cho thao tác, lưu cùng đơn
		order.IdempotencyKey = uuid.NewString() «key»
	}
	body, _ := json.Marshal(map[string]any{"order_id": order.ID, "amount": 499000, "card": order.Card})
	client := &http.Client{Timeout: 5 * time.Second} // chờ tối đa 5 giây «timeout»
	for attempt := 1; attempt <= 4; attempt++ {
		req, _ := http.NewRequest("POST", "https://api.shop.vn/payments", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json") «header»
		req.Header.Set("Idempotency-Key", order.IdempotencyKey) // CÙNG key mọi lần thử «header»
		res, err := client.Do(req) «send»
		if err != nil { // timeout / rớt mạng: «retry»
			time.Sleep(backoff(attempt)) // KHÔNG biết tiền đã trừ chưa «retry»
			continue
		}
		if res.StatusCode == 409 { // lần trước đang chạy
			res.Body.Close() // trả connection về pool trước khi chờ retry
			sec, _ := strconv.Atoi(res.Header.Get("Retry-After"))
			time.Sleep(time.Duration(sec) * time.Second)
			continue
		}
		var p Payment // 201: mới hoặc replay
		err = json.NewDecoder(res.Body).Decode(&p); res.Body.Close()
		return &p, err
	}
	return nil, errors.New("hết lượt thử")
}
`,
  },
  node: {
    file: 'client.ts',
    source: `// client.ts: app gọi API thanh toán (fetch)
async function pay(order: Order): Promise<Payment | undefined> { «pay»
  // Tạo key MỘT lần cho thao tác "thanh toán đơn này", lưu cùng đơn
  const key = (order.idempotencyKey ??= crypto.randomUUID()); «key»
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch("https://api.shop.vn/payments", { «send»
        method: "POST",
        headers: { "Content-Type": "application/json", «header»
                   "Idempotency-Key": key },          // CÙNG key mọi lần thử «header»
        body: JSON.stringify({ order_id: order.id, amount: 499000, card: order.card }),
        signal: AbortSignal.timeout(5000),            // chờ tối đa 5 giây «timeout»
      });
      if (res.status === 409) {                       // lần trước đang chạy
        await sleep(Number(res.headers.get("Retry-After")) * 1000);
        continue;
      }
      return (await res.json()) as Payment;           // 201: mới hoặc replay
    } catch (e) {                                     // timeout / rớt mạng: «retry»
      await sleep(backoff(attempt));                  // KHÔNG biết tiền đã trừ chưa «retry»
    }
  }
}
`,
  },
  java: {
    file: 'PaymentClient.java',
    source: `// PaymentClient.java: gọi API thanh toán (Spring RestClient)
private final RestClient http = RestClient.builder()
    .requestFactory(new SimpleClientHttpRequestFactory() {{ setReadTimeout(5000); }}) // chờ tối đa 5 giây «timeout»
    .build();

Payment pay(Order order) throws InterruptedException { «pay»
  if (order.getIdempotencyKey() == null)                 // tạo key MỘT lần, lưu cùng đơn
    order.setIdempotencyKey(UUID.randomUUID().toString()); «key»
  for (int attempt = 1; attempt <= 4; attempt++) {
    try {
      return http.post().uri("https://api.shop.vn/payments") «send»
          .contentType(MediaType.APPLICATION_JSON) «header»
          .header("Idempotency-Key", order.getIdempotencyKey()) // CÙNG key mọi lần thử «header»
          .body(Map.of("order_id", order.getId(), "amount", 499000, "card", order.getCard()))
          .retrieve().body(Payment.class);                // 201: mới hoặc replay
    } catch (HttpClientErrorException.Conflict e) {       // 409: lần trước đang chạy
      Thread.sleep(1000L * Long.parseLong(e.getResponseHeaders().getFirst("Retry-After")));
    } catch (ResourceAccessException e) {                 // timeout / rớt mạng: «retry»
      Thread.sleep(backoff(attempt));                     // KHÔNG biết tiền đã trừ chưa «retry»
    }
  }
  throw new IllegalStateException("hết lượt thử");
}
`,
  },
  csharp: {
    file: 'PaymentClient.cs',
    source: `// PaymentClient.cs: gọi API thanh toán (HttpClient)
static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(5) }; // chờ tối đa 5 giây «timeout»

static async Task<Payment?> Pay(Order order) { «pay»
    order.IdempotencyKey ??= Guid.NewGuid().ToString(); // tạo key MỘT lần, lưu cùng đơn «key»
    for (var attempt = 1; attempt <= 4; attempt++) {
        try {
            var req = new HttpRequestMessage(HttpMethod.Post, "https://api.shop.vn/payments") {
                Content = JsonContent.Create(new { order_id = order.Id, amount = 499000, card = order.Card }), «header»
            };
            req.Headers.Add("Idempotency-Key", order.IdempotencyKey); // CÙNG key mọi lần thử «header»
            var res = await Http.SendAsync(req); «send»
            if ((int)res.StatusCode == 409) {               // lần trước đang chạy
                await Task.Delay(res.Headers.RetryAfter!.Delta!.Value);
                continue;
            }
            return await res.Content.ReadFromJsonAsync<Payment>(); // 201: mới hoặc replay
        } catch (Exception e) when (e is TaskCanceledException or HttpRequestException) { // timeout / rớt mạng «retry»
            await Task.Delay(Backoff(attempt));             // KHÔNG biết tiền đã trừ chưa «retry»
        }
    }
    return null;
}
`,
  },
  rust: {
    file: 'client.rs',
    source: `// client.rs: gọi API thanh toán (reqwest)
async fn pay(order: &mut Order) -> Option<Payment> { «pay»
    // Tạo key MỘT lần cho thao tác "thanh toán đơn này", lưu cùng đơn
    let key = order.idempotency_key.get_or_insert_with(|| Uuid::new_v4().to_string()).clone(); «key»
    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(5)).build().ok()?; // chờ tối đa 5 giây «timeout»
    for attempt in 1..=4 {
        let res = http.post("https://api.shop.vn/payments") «send»
            .header("Idempotency-Key", &key) // CÙNG key mọi lần thử «header»
            .json(&json!({ "order_id": order.id, "amount": 499000, "card": order.card })) «header»
            .send().await;
        match res {
            Ok(r) if r.status() == 409 => {       // lần trước đang chạy
                let s: u64 = r.headers()["retry-after"].to_str().ok()?.parse().ok()?;
                sleep(Duration::from_secs(s)).await;
            }
            Ok(r) => return r.json().await.ok(), // 201: mới hoặc replay
            Err(_) => sleep(backoff(attempt)).await, // timeout / rớt mạng: chưa biết tiền đã trừ chưa «retry»
        }
    }
    None
}
`,
  },
};

const PAYMENTS: CodeFile['variants'] = {
  go: {
    file: 'payments.go',
    source: `// payments.go: POST /payments, chống trừ tiền hai lần bằng Idempotency-Key (pgx)
func createPayment(w http.ResponseWriter, r *http.Request) {
	key := r.Header.Get("Idempotency-Key")
	if key == "" { legacyPayment(w, r); return } // ❌ không key: không biết là retry «noKey»
	ctx := r.Context()
	raw, err := io.ReadAll(r.Body)
	if err != nil { http.Error(w, "invalid body", 400); return }
	hash := fmt.Sprintf("%x", sha256.Sum256(raw)) «hash»
	var req PayReq
	if json.Unmarshal(raw, &req) != nil { http.Error(w, "invalid JSON", 400); return }
	uid := userID(r) // trước bước này: xác thực, kiểm sở hữu đơn và giá từ server

	// 1) Giành quyền xử lý: UNIQUE (user_id, key) → chỉ MỘT request chèn được
	tag, err := db.Exec(ctx, \`INSERT INTO idempotency_keys (user_id, key, request_hash, status) «claim»
		VALUES ($1, $2, $3, 'processing') ON CONFLICT (user_id, key) DO NOTHING\`, uid, key, hash) «claim»
	if err != nil { http.Error(w, "database unavailable", 503); return }
	if tag.RowsAffected() == 0 { // 2) key đã tồn tại «exists»
		var k KeyRow
		err = db.QueryRow(ctx, "SELECT request_hash, status, response_code, response_body FROM idempotency_keys WHERE user_id = $1 AND key = $2", uid, key). «exists»
			Scan(&k.Hash, &k.Status, &k.Code, &k.Body) «exists»
		if err != nil { http.Error(w, "lookup failed", 503); return }
		switch {
		case k.Hash != hash: // cùng key, khác nội dung «mismatch»
			writeJSON(w, 422, map[string]string{"error": "key_reused"}) «mismatch»
		case k.Status == "processing": // lần trước chưa xong «inflight»
			w.Header().Set("Retry-After", "1"); writeJSON(w, 409, map[string]string{"error": "in_progress"}) «inflight»
		default: // lần trước đã xong: trả lại y hệt
			w.Header().Set("Idempotent-Replayed", "true") «replay»
			w.WriteHeader(*k.Code); w.Write(k.Body) «replay»
		}
		return
	}
	// 3) Lần đầu tiên: làm thật, và chuyển key cho cả PSP
	pspKey := fmt.Sprintf("pay:%d:%s", uid, key) // scope giống (user_id, key), key đầu vào là UUID
	charge, err := psp.Charges.Create(req.Amount, req.Card, pspKey) // idempotency key của PSP «charge»
	if err != nil { http.Error(w, "payment pending reconciliation", 503); return } // giữ key khi chưa rõ kết quả
	tx, err := db.Begin(ctx) // kết quả + response lưu trong CÙNG transaction «tx»
	if err != nil { http.Error(w, "payment pending reconciliation", 503); return }
	defer tx.Rollback(ctx)
	var p Payment
	err = tx.QueryRow(ctx, "INSERT INTO payments (user_id, order_id, amount, psp_charge) VALUES ($1, $2, $3, $4) RETURNING id, order_id, amount", «tx»
		uid, req.OrderID, req.Amount, charge.ID).Scan(&p.ID, &p.OrderID, &p.Amount) «tx»
	if err != nil { http.Error(w, "payment pending reconciliation", 503); return }
	_, err = tx.Exec(ctx, "UPDATE idempotency_keys SET status = 'completed', response_code = 201, response_body = $3 WHERE user_id = $1 AND key = $2", uid, key, p) «tx»
	if err != nil { http.Error(w, "payment pending reconciliation", 503); return }
	if tx.Commit(ctx) != nil { http.Error(w, "commit outcome unknown", 503); return } «tx»
	writeJSON(w, 201, p) «respond»
}

// ❌ Không có key: mỗi request tới là một lần trừ tiền
func legacyPayment(w http.ResponseWriter, r *http.Request) { «legacy»
	var req PayReq; json.NewDecoder(r.Body).Decode(&req)
	charge, _ := psp.Charges.Create(req.Amount, req.Card, "") «legacyCharge»
	var p Payment
	db.QueryRow(ctx, "INSERT INTO payments (user_id, order_id, amount, psp_charge) VALUES ($1, $2, $3, $4) RETURNING id, order_id, amount", «legacyInsert»
		userID(r), req.OrderID, req.Amount, charge.ID).Scan(&p.ID, &p.OrderID, &p.Amount) «legacyInsert»
	writeJSON(w, 201, p) «legacyRespond»
}
`,
  },
  node: {
    file: 'payments.ts',
    source: `// payments.ts: POST /payments, chống trừ tiền hai lần bằng Idempotency-Key (express + pg-promise)
import { createHash } from "node:crypto";

app.post("/payments", async (req, res) => {
  const key = req.get("Idempotency-Key");
  if (!key) return createPayment(req, res);         // ❌ không key: không biết là retry «noKey»
  const hash = createHash("sha256") «hash»
    .update(JSON.stringify(req.body)).digest("hex"); «hash»

  // 1) Giành quyền xử lý: UNIQUE (user_id, key) → chỉ MỘT request chèn được
  const ins = await db.result( «claim»
    \`INSERT INTO idempotency_keys (user_id, key, request_hash, status) «claim»
     VALUES ($1, $2, $3, 'processing') ON CONFLICT (user_id, key) DO NOTHING\`, «claim»
    [req.user.id, key, hash]); «claim»

  if (ins.rowCount === 0) {                          // 2) key đã tồn tại «exists»
    const k = await db.one("SELECT * FROM idempotency_keys WHERE user_id = $1 AND key = $2", «exists»
      [req.user.id, key]); «exists»
    if (k.request_hash !== hash)                     // cùng key, khác nội dung «mismatch»
      return res.status(422).json({ error: "key_reused" }); «mismatch»
    if (k.status === "processing")                   // lần trước chưa xong «inflight»
      return res.status(409).set("Retry-After", "1").json({ error: "in_progress" }); «inflight»
    res.set("Idempotent-Replayed", "true");          // lần trước đã xong: «replay»
    return res.status(k.response_code).json(k.response_body); // trả lại y hệt «replay»
  }

  // 3) Lần đầu tiên: làm thật, và chuyển key cho cả PSP
  const charge = await psp.charges.create( «charge»
    { amount: req.body.amount, source: req.body.card }, «charge»
    { idempotencyKey: \`pay:\${req.user.id}:\${key}\` }); «charge»
  const payment = await db.tx(async (t) => {         // kết quả + response lưu «tx»
    const p = await t.one(                            // trong CÙNG transaction «tx»
      "INSERT INTO payments (user_id, order_id, amount, psp_charge) VALUES ($1, $2, $3, $4) RETURNING *", «tx»
      [req.user.id, req.body.order_id, req.body.amount, charge.id]); «tx»
    await t.none("UPDATE idempotency_keys SET status = 'completed', response_code = 201," + «tx»
      " response_body = $3 WHERE user_id = $1 AND key = $2", [req.user.id, key, p]); «tx»
    return p; «tx»
  });
  res.status(201).json(payment); «respond»
});

// ❌ Không có key: mỗi request tới là một lần trừ tiền
async function createPayment(req: Request, res: Response) { «legacy»
  const charge = await psp.charges.create({ amount: req.body.amount, source: req.body.card }); «legacyCharge»
  const p = await db.one( «legacyInsert»
    "INSERT INTO payments (user_id, order_id, amount, psp_charge) VALUES ($1, $2, $3, $4) RETURNING *", «legacyInsert»
    [req.user.id, req.body.order_id, req.body.amount, charge.id]); «legacyInsert»
  res.status(201).json(p); «legacyRespond»
}
`,
  },
  java: {
    file: 'PaymentController.java',
    source: `// PaymentController.java: POST /payments, chống trừ tiền hai lần (Spring Boot + JdbcTemplate)
@PostMapping("/payments")
ResponseEntity<?> create(@RequestHeader(value = "Idempotency-Key", required = false) String key,
                         @RequestBody String raw, @AuthenticationPrincipal User user) throws Exception {
  if (key == null) return legacy(user, json.readValue(raw, PayReq.class)); // ❌ không key: không biết là retry «noKey»
  String hash = DigestUtils.sha256Hex(raw); «hash»
  PayReq req = json.readValue(raw, PayReq.class);

  // 1) Giành quyền xử lý: UNIQUE (user_id, key) → chỉ MỘT request chèn được
  int ins = jdbc.update(""" «claim»
      INSERT INTO idempotency_keys (user_id, key, request_hash, status) VALUES (?, ?, ?, 'processing')
      ON CONFLICT (user_id, key) DO NOTHING""", user.id(), key, hash); «claim»
  if (ins == 0) {                                     // 2) key đã tồn tại «exists»
    var k = jdbc.queryForMap("SELECT * FROM idempotency_keys WHERE user_id = ? AND key = ?", user.id(), key); «exists»
    if (!hash.equals(k.get("request_hash")))          // cùng key, khác nội dung «mismatch»
      return ResponseEntity.status(422).body(Map.of("error", "key_reused")); «mismatch»
    if ("processing".equals(k.get("status")))         // lần trước chưa xong «inflight»
      return ResponseEntity.status(409).header("Retry-After", "1").body(Map.of("error", "in_progress")); «inflight»
    return ResponseEntity.status((Integer) k.get("response_code")) // lần trước đã xong: trả lại y hệt «replay»
        .header("Idempotent-Replayed", "true").body(k.get("response_body").toString()); «replay»
  }
  // 3) Lần đầu tiên: làm thật, và chuyển key cho cả PSP (Stripe-java: RequestOptions)
  Charge charge = psp.charges().create(req.amount(), req.card(), RequestOptions.builder() «charge»
      .setIdempotencyKey("pay:" + user.id() + ":" + key).build()); «charge»
  Payment payment = txTemplate.execute(st -> {        // kết quả + response lưu trong CÙNG transaction «tx»
    Payment p = jdbc.queryForObject("INSERT INTO payments (user_id, order_id, amount, psp_charge) VALUES (?, ?, ?, ?) RETURNING *", «tx»
        PAYMENT_ROW, user.id(), req.orderId(), req.amount(), charge.getId()); «tx»
    jdbc.update("UPDATE idempotency_keys SET status = 'completed', response_code = 201, response_body = ?::jsonb WHERE user_id = ? AND key = ?", «tx»
        toJson(p), user.id(), key); «tx»
    return p; «tx»
  });
  return ResponseEntity.status(201).body(payment); «respond»
}

// ❌ Không có key: mỗi request tới là một lần trừ tiền
ResponseEntity<Payment> legacy(User user, PayReq req) { «legacy»
  Charge charge = psp.charges().create(req.amount(), req.card()); «legacyCharge»
  Payment p = jdbc.queryForObject("INSERT INTO payments (user_id, order_id, amount, psp_charge) VALUES (?, ?, ?, ?) RETURNING *", «legacyInsert»
      PAYMENT_ROW, user.id(), req.orderId(), req.amount(), charge.getId()); «legacyInsert»
  return ResponseEntity.status(201).body(p); «legacyRespond»
}
`,
  },
  csharp: {
    file: 'Payments.cs',
    source: `// Payments.cs: POST /payments, chống trừ tiền hai lần (ASP.NET Core minimal API + Dapper/Npgsql)
app.MapPost("/payments", async (HttpRequest http, NpgsqlConnection db, ClaimsPrincipal user) => {
    var key = http.Headers["Idempotency-Key"].FirstOrDefault();
    var raw = await new StreamReader(http.Body).ReadToEndAsync();
    var req = JsonSerializer.Deserialize<PayReq>(raw)!; var uid = user.Id();
    if (key is null) return await Legacy(db, uid, req);     // ❌ không key: không biết là retry «noKey»
    var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(raw))); «hash»

    // 1) Giành quyền xử lý: UNIQUE (user_id, key) → chỉ MỘT request chèn được
    var ins = await db.ExecuteAsync(""" «claim»
        INSERT INTO idempotency_keys (user_id, key, request_hash, status) VALUES (@uid, @key, @hash, 'processing')
        ON CONFLICT (user_id, key) DO NOTHING """, new { uid, key, hash }); «claim»
    if (ins == 0) {                                          // 2) key đã tồn tại «exists»
        var k = await db.QuerySingleAsync<KeyRow>( «exists»
            "SELECT * FROM idempotency_keys WHERE user_id = @uid AND key = @key", new { uid, key }); «exists»
        if (k.RequestHash != hash)                           // cùng key, khác nội dung «mismatch»
            return Results.Json(new { error = "key_reused" }, statusCode: 422); «mismatch»
        if (k.Status == "processing") {                       // lần trước chưa xong «inflight»
            http.HttpContext.Response.Headers.RetryAfter = "1"; return Results.Json(new { error = "in_progress" }, statusCode: 409); } «inflight»
        http.HttpContext.Response.Headers["Idempotent-Replayed"] = "true"; // lần trước đã xong: «replay»
        return Results.Content(k.ResponseBody, "application/json", statusCode: k.ResponseCode); // trả lại y hệt «replay»
    }
    // 3) Lần đầu tiên: làm thật, và chuyển key cho cả PSP (Stripe.net: RequestOptions)
    var charge = await psp.CreateAsync(new ChargeCreateOptions { Amount = req.Amount, Source = req.Card }, «charge»
        new RequestOptions { IdempotencyKey = $"pay:{uid}:{key}" }); «charge»
    await using var tx = await db.BeginTransactionAsync();   // kết quả + response lưu trong CÙNG transaction «tx»
    var p = await db.QuerySingleAsync<Payment>("INSERT INTO payments (user_id, order_id, amount, psp_charge) VALUES (@uid, @OrderId, @Amount, @cid) RETURNING *", «tx»
        new { uid, req.OrderId, req.Amount, cid = charge.Id }, tx); «tx»
    await db.ExecuteAsync("UPDATE idempotency_keys SET status = 'completed', response_code = 201, response_body = @body::jsonb WHERE user_id = @uid AND key = @key", «tx»
        new { uid, key, body = JsonSerializer.Serialize(p) }, tx); «tx»
    await tx.CommitAsync(); «tx»
    return Results.Json(p, statusCode: 201); «respond»
});

// ❌ Không có key: mỗi request tới là một lần trừ tiền
static async Task<IResult> Legacy(NpgsqlConnection db, long uid, PayReq req) { «legacy»
    var charge = await psp.CreateAsync(new ChargeCreateOptions { Amount = req.Amount, Source = req.Card }); «legacyCharge»
    var p = await db.QuerySingleAsync<Payment>("INSERT INTO payments (user_id, order_id, amount, psp_charge) VALUES (@uid, @OrderId, @Amount, @cid) RETURNING *", «legacyInsert»
        new { uid, req.OrderId, req.Amount, cid = charge.Id }); «legacyInsert»
    return Results.Json(p, statusCode: 201); «legacyRespond»
}
`,
  },
  rust: {
    file: 'payments.rs',
    source: `// payments.rs: POST /payments, chống trừ tiền hai lần bằng Idempotency-Key (axum + sqlx)
async fn create_payment(State(st): State<App>, user: User, headers: HeaderMap, raw: Bytes) -> Response {
    let req: PayReq = serde_json::from_slice(&raw).unwrap();
    let Some(key) = headers.get("Idempotency-Key").and_then(|v| v.to_str().ok()) else {
        return legacy(&st, &user, req).await; // ❌ không key: không biết là retry «noKey»
    };
    let hash = hex::encode(Sha256::digest(&raw)); «hash»

    // 1) Giành quyền xử lý: UNIQUE (user_id, key) → chỉ MỘT request chèn được
    let ins = sqlx::query("INSERT INTO idempotency_keys (user_id, key, request_hash, status) \\ «claim»
        VALUES ($1, $2, $3, 'processing') ON CONFLICT (user_id, key) DO NOTHING") «claim»
        .bind(user.id).bind(key).bind(&hash).execute(&st.db).await.unwrap(); «claim»
    if ins.rows_affected() == 0 { // 2) key đã tồn tại «exists»
        let k: KeyRow = sqlx::query_as("SELECT * FROM idempotency_keys WHERE user_id = $1 AND key = $2") «exists»
            .bind(user.id).bind(key).fetch_one(&st.db).await.unwrap(); «exists»
        if k.request_hash != hash { // cùng key, khác nội dung «mismatch»
            return (StatusCode::UNPROCESSABLE_ENTITY, Json(json!({ "error": "key_reused" }))).into_response(); «mismatch»
        }
        if k.status == "processing" { // lần trước chưa xong «inflight»
            return (StatusCode::CONFLICT, [("Retry-After", "1")], Json(json!({ "error": "in_progress" }))).into_response(); «inflight»
        }
        let code = StatusCode::from_u16(k.response_code.unwrap() as u16).unwrap(); // lần trước đã xong: «replay»
        return (code, [("Idempotent-Replayed", "true")], Json(k.response_body)).into_response(); // trả lại y hệt «replay»
    }
    // 3) Lần đầu tiên: làm thật, và chuyển key cho cả PSP
    let psp_key = format!("pay:{}:{}", user.id, key); // scope giống kho key của API
    let charge = st.psp.create_charge(req.amount, &req.card, Some(&psp_key)).await.unwrap(); «charge»
    let mut tx = st.db.begin().await.unwrap(); // kết quả + response lưu trong CÙNG transaction «tx»
    let p: Payment = sqlx::query_as("INSERT INTO payments (user_id, order_id, amount, psp_charge) VALUES ($1, $2, $3, $4) RETURNING *") «tx»
        .bind(user.id).bind(&req.order_id).bind(req.amount).bind(&charge.id).fetch_one(&mut *tx).await.unwrap(); «tx»
    sqlx::query("UPDATE idempotency_keys SET status = 'completed', response_code = 201, response_body = $3 WHERE user_id = $1 AND key = $2") «tx»
        .bind(user.id).bind(key).bind(Json(&p)).execute(&mut *tx).await.unwrap(); «tx»
    tx.commit().await.unwrap(); «tx»
    (StatusCode::CREATED, Json(p)).into_response() «respond»
}

// ❌ Không có key: mỗi request tới là một lần trừ tiền
async fn legacy(st: &App, user: &User, req: PayReq) -> Response { «legacy»
    let charge = st.psp.create_charge(req.amount, &req.card, None).await.unwrap(); «legacyCharge»
    let p: Payment = sqlx::query_as("INSERT INTO payments (user_id, order_id, amount, psp_charge) VALUES ($1, $2, $3, $4) RETURNING *") «legacyInsert»
        .bind(user.id).bind(&req.order_id).bind(req.amount).bind(&charge.id).fetch_one(&st.db).await.unwrap(); «legacyInsert»
    (StatusCode::CREATED, Json(p)).into_response() «legacyRespond»
}
`,
  },
};

const SCHEMA = `-- schema.sql (Postgres)
CREATE TABLE idempotency_keys (
  user_id       bigint      NOT NULL,
  key           text        NOT NULL,
  request_hash  text        NOT NULL,   -- sha256 của body
  status        text        NOT NULL,   -- processing | completed
  response_code int,
  response_body jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)            -- UNIQUE: mỗi key đúng một dòng
);

CREATE TABLE payments (
  id          bigserial PRIMARY KEY,
  user_id     bigint NOT NULL,
  order_id    text   NOT NULL,
  amount      bigint NOT NULL,
  psp_charge  text   NOT NULL UNIQUE
);

-- TTL ví dụ: chỉ dọn key hoàn tất; processing cần worker đối soát riêng
DELETE FROM idempotency_keys WHERE status = 'completed' AND created_at < now() - interval '24 hours';
`;

/* ---------------- Kịch bản ---------------- */

function build(inputs: Record<string, unknown>) {
  const useKey = inputs.useKey !== false;
  const retry = (inputs.retry === 'inflight' ? 'inflight' : 'after') as Retry;
  const r = recorder<S>({
    msgs: [],
    keys: [],
    keysHl: false,
    pays: [],
    paysHl: [],
    charges: [],
    pill: {
      c: { text: 'đơn A17', tone: 'app' },
      api: { text: 'rảnh', tone: 'muted' },
      db: { text: 'sẵn sàng', tone: 'muted' },
      psp: { text: 'rảnh', tone: 'muted' },
    },
    clock: 0,
    verdict: null,
    screen: { text: 'Đơn A17 · 499.000 ₫ · [Thanh toán]', tone: 'app' },
  });
  const s = r.state;
  let mid = 0;
  const send = (from: Lane, to: Lane, text: string, tone: Tone, lost = false) => s.msgs.push({ id: `m${mid++}`, from, to, text, tone, lost });
  const charge = (id: string) => s.charges.push(id);

  /* ---------- Mở đầu ---------- */
  r.step(
    {
      title: 'Khách bấm "Thanh toán 499.000 ₫"',
      note: (
        <>
          <p>
            Đơn A17, thẻ còn {vnd(START)}. Ta muốn thao tác này có tác dụng <b>đúng một lần</b>, dù mạng có chập chờn và client có gửi lại
            bao nhiêu lần đi nữa. Đó là ý nghĩa của <b>idempotent</b>: làm 1 lần hay N lần thì kết quả như nhau.
          </p>
          <p>
            {useKey ? (
              <>
                Trước khi gửi, app sinh một <b>Idempotency-Key</b> (UUID v4, ở đây rút gọn là <code>{KEY}</code>) và lưu cùng đơn. Mọi lần
                thử lại cho <b>cùng thao tác này</b> đều dùng lại đúng key đó.
              </>
            ) : (
              <>Phiên bản này client không gửi Idempotency-Key: server không có cách nào phân biệt "request mới" với "gửi lại".</>
            )}
          </p>
        </>
      ),
      code: useKey ? 'client:@key' : 'client:@pay',
      log: log.app(useKey ? `idempotencyKey = ${KEY} (UUID v4)` : 'pay(A17), không có key'),
    },
    (s) => {
      if (useKey) s.pill.c = { text: `key ${KEY}`, tone: 'dns' };
    },
  );

  r.step(
    {
      title: 'POST /payments (lần 1), timeout 5 giây',
      note: (
        <p>
          App gửi <code>POST /payments</code> với body <code>{'{ order_id: "A17", amount: 499000 }'}</code>
          {useKey && (
            <>
              {' '}
              và header <code>Idempotency-Key: {KEY}</code>
            </>
          )}
          . Nó chỉ chờ tối đa 5 giây: một app tử tế không bắt người dùng nhìn vòng xoay vô hạn.
        </p>
      ),
      code: 'client:@send,@header,@timeout',
      log: log.net(`t=0.0s POST /payments${useKey ? ` (Idempotency-Key: ${KEY})` : ''}`),
    },
    (s) => {
      send('c', 'api', useKey ? 'POST + key 7f3a' : 'POST /payments', 'app');
      s.pill.c = { text: 'đang chờ…', tone: 'app' };
      s.pill.api = { text: 'worker 1', tone: 'app' };
      s.screen = { text: 'Đang thanh toán…', tone: 'app' };
    },
  );

  if (useKey) {
    r.step(
      {
        title: 'Giành quyền xử lý: INSERT … ON CONFLICT DO NOTHING',
        note: (
          <>
            <p>
              Việc đầu tiên server làm là chèn một dòng <code>(user_id, key)</code> với trạng thái <b>processing</b>. Bảng có{' '}
              <code>PRIMARY KEY (user_id, key)</code>, nên dù bao nhiêu request cùng key tới cùng lúc, ở bao nhiêu instance, Postgres chỉ
              cho <b>đúng một</b> câu INSERT thành công. Đó là "khoá" chống trùng, và nó nằm trong DB chứ không trong RAM của một process.
            </p>
            <p>
              INSERT chèn được 1 dòng (số dòng bị ảnh hưởng = 1): request này là người đầu tiên, được phép làm thật. Server cũng lưu{' '}
              <code>request_hash</code> = sha256(body) để sau này phát hiện key bị dùng sai.
            </p>
          </>
        ),
        code: 'payments:@claim',
        log: [log.app(`INSERT idempotency_keys (${KEY}, processing) ON CONFLICT DO NOTHING`), log.ok('rowCount = 1 → xử lý tiếp')],
      },
      (s) => {
        s.clock = 0.05;
        send('api', 'db', 'INSERT key', 'kernel');
        send('db', 'api', '1 dòng → làm tiếp', 'ok');
        s.keys = [{ status: 'processing', code: '', hash: HASH, age: '0 s' }];
        s.keysHl = true;
        s.pill.db = { text: 'key: processing', tone: 'kernel' };
      },
    );
  }

  r.step(
    {
      title: 'Gọi cổng thanh toán (PSP) để trừ tiền thẻ',
      note: (
        <>
          <p>
            Server gọi PSP (cổng thanh toán, kiểu Stripe/VNPay) để trừ {vnd(AMOUNT)}. Hôm nay ngân hàng phát hành thẻ phản hồi chậm: PSP
            mất <b>6 giây</b>.
          </p>
          {useKey ? (
            <p>
              Chú ý server chuyển <b>luôn key</b> sang PSP (tham số idempotency key của SDK PSP, vd Stripe <code>RequestOptions.IdempotencyKey</code>). Nếu server chết giữa chừng và phải gọi lại
              PSP, PSP cũng sẽ nhận ra và không trừ lần hai. Chống trùng phải đi suốt chuỗi, không chỉ ở cửa API.
            </p>
          ) : (
            <p>Lời gọi này không kèm key nào: với PSP, mỗi lời gọi là một lần trừ tiền mới.</p>
          )}
        </>
      ),
      code: useKey ? 'payments:@charge' : 'payments:@legacyCharge',
      log: log.net(`t=0.1s → PSP charge ${vnd(AMOUNT)}${useKey ? ` (key ${KEY})` : ''}`),
    },
    (s) => {
      s.clock = 0.1;
      send('api', 'psp', useKey ? 'charge 499k, key 7f3a' : 'charge 499k', 'kernel');
      send('psp', 'psp', '⏳ ngân hàng chậm', 'muted');
      s.pill.psp = { text: 'đang trừ tiền…', tone: 'kernel' };
      s.pill.api = { text: 'w1: chờ PSP', tone: 'app' };
    },
  );

  r.step(
    {
      title: 't = 5 s: client timeout. Tiền đã bị trừ chưa?',
      note: (
        <>
          <p>
            Sau 5 giây không có response, timeout của HTTP client (<code>AbortSignal.timeout</code> trong Node, <code>http.Client.Timeout</code> trong Go, <code>HttpClient.Timeout</code> trong .NET…) huỷ request. Đây là điểm mấu chốt: <b>timeout không có nghĩa
            là thất bại</b>. Client không phân biệt được ba khả năng:
          </p>
          <ul>
            <li>request mất trên đường, server chưa từng nhận (an toàn để gửi lại);</li>
            <li>server đang xử lý (trường hợp này: đang chờ PSP);</li>
            <li>server làm xong rồi, response mất trên đường về.</li>
          </ul>
          <p>Mà đây là POST, không idempotent theo định nghĩa HTTP. Gửi lại hay không đều có rủi ro, trừ khi server chống trùng được.</p>
        </>
      ),
      code: 'client:@retry',
      log: log.warn('t=5.0s client: TimeoutError, không biết kết quả'),
    },
    (s) => {
      s.clock = 5;
      send('c', 'c', '⏱ timeout 5 s', 'danger');
      s.pill.c = { text: 'timeout!', tone: 'danger' };
      s.screen = { text: 'Lỗi mạng. Đang thử lại…', tone: 'danger' };
    },
  );

  /* ---------- Gửi lại ---------- */
  if (retry === 'after') {
    r.step(
      {
        title: 't = 6 s: PSP trừ tiền thành công (ch_1)',
        note: (
          <p>
            Phía sau, ngân hàng cuối cùng cũng trả lời: PSP trừ {vnd(AMOUNT)}, mã giao dịch <code>ch_1</code>. Thẻ của khách còn{' '}
            {vnd(START - AMOUNT)}. Client không hề biết điều này: nó đã bỏ đi từ giây thứ 5.
          </p>
        ),
        code: useKey ? 'payments:@charge' : 'payments:@legacyCharge',
        log: log.ok(`t=6.0s PSP: ch_1 −${vnd(AMOUNT)}`),
      },
      (s) => {
        s.clock = 6;
        send('psp', 'api', 'ok ch_1 −499k', 'ok');
        charge('ch_1');
        s.pill.psp = { text: '1 lần trừ', tone: 'ok' };
      },
    );

    r.step(
      {
        title: useKey ? 'Lưu payment và response trong một transaction' : 'Lưu payment pay_1',
        note: useKey ? (
          <>
            <p>
              Trong <b>cùng một transaction</b>: chèn <code>payments</code> (pay_1) và cập nhật dòng key thành <b>completed</b>, kèm{' '}
              <code>response_code = 201</code> và nguyên <code>response_body</code>. Hai việc cùng commit hoặc cùng rollback: không bao giờ
              có chuyện payment đã lưu mà key vẫn "processing", hoặc ngược lại.
            </p>
          </>
        ) : (
          <p>Server chèn dòng pay_1 vào bảng payments với mã giao dịch ch_1.</p>
        ),
        code: useKey ? 'payments:@tx' : 'payments:@legacyInsert',
        log: useKey ? log.app('BEGIN; INSERT payments; UPDATE idempotency_keys SET completed; COMMIT') : log.app('INSERT payments → pay_1'),
      },
      (s) => {
        s.clock = 6.05;
        send('api', 'db', useKey ? 'tx: pay + key done' : 'INSERT payment', 'kernel');
        s.pays = [{ id: 'pay_1', charge: 'ch_1' }];
        s.paysHl = [0];
        if (useKey) {
          s.keys = [{ status: 'completed', code: '201', hash: HASH, age: '6 s' }];
          s.pill.db = { text: 'key: completed', tone: 'ok' };
        }
      },
    );

    r.step(
      {
        title: 'Response 201 gửi về… nhưng client đã đi rồi',
        note: (
          <p>
            Server trả <code>201 Created {'{ id: "pay_1" }'}</code>, nhưng kết nối phía client đã bị huỷ lúc timeout. Response rơi vào hư
            không. Server làm đúng hết, client vẫn không biết gì.
          </p>
        ),
        code: useKey ? 'payments:@respond' : 'payments:@legacyRespond',
        log: log.warn('201 pay_1 → kết nối đã đóng, response mất'),
      },
      (s) => {
        send('api', 'c', '201 pay_1 (mất)', 'danger', true);
        s.pill.api = { text: 'w1: xong', tone: 'muted' };
        s.pill.psp = { text: '1 lần trừ', tone: 'ok' };
      },
    );

    r.step(
      {
        title: 't = 7 s: client gửi lại (lần 2)',
        note: (
          <p>
            Sau backoff 2 giây, app gửi lại đúng request đó
            {useKey ? (
              <>
                , <b>cùng key {KEY}</b>, cùng body.
              </>
            ) : (
              <>. Không có key: với server đây là một request hoàn toàn mới, y hệt lần khách bấm nút lần đầu.</>
            )}
          </p>
        ),
        code: useKey ? 'client:@header' : 'client:@send',
        log: log.net(`t=7.0s POST /payments (lần 2)${useKey ? ` key ${KEY}` : ''}`),
      },
      (s) => {
        s.clock = 7;
        send('c', 'api', useKey ? 'POST + key 7f3a (2)' : 'POST (lần 2)', 'app');
        s.pill.c = { text: 'thử lại lần 2', tone: 'app' };
        s.pill.api = { text: 'worker 2', tone: 'app' };
      },
    );

    if (useKey) {
      r.step(
        {
          title: 'INSERT đụng UNIQUE: key đã tồn tại',
          note: (
            <p>
              Câu INSERT y hệt lần đầu, nhưng lần này <code>ON CONFLICT DO NOTHING</code> kích hoạt: 0 dòng được chèn. Server biết ngay
              đây là <b>request lặp</b>, và đọc dòng key hiện có ra để quyết định trả gì.
            </p>
          ),
          code: 'payments:@exists',
          log: [log.app(`INSERT ${KEY} → rowCount = 0 (đã có)`), log.app('SELECT * FROM idempotency_keys WHERE key = …')],
        },
        (s) => {
          s.clock = 7.05;
          send('api', 'db', 'INSERT key', 'kernel');
          send('db', 'api', '0 dòng: đã có', 'dns');
          send('api', 'db', 'SELECT key', 'kernel');
          send('db', 'api', 'completed, 201', 'ok');
          s.keysHl = true;
        },
      );
      r.step(
        {
          title: 'Trả lại response đã lưu: 201 pay_1, không trừ tiền nữa',
          note: (
            <>
              <p>
                <code>request_hash</code> khớp (cùng body), trạng thái <b>completed</b>: server trả lại đúng <code>201</code> và đúng body
                đã lưu, thêm header <code>Idempotent-Replayed: true</code>. Không gọi PSP, không chèn payment mới.
              </p>
              <p>
                Với client, kết quả giống hệt như lần đầu thành công trót lọt. Đó là "exactly-once effect": request có thể tới nhiều lần,
                nhưng tác dụng chỉ xảy ra một lần.
              </p>
            </>
          ),
          code: 'payments:@replay',
          log: log.ok('201 pay_1 (Idempotent-Replayed: true)'),
        },
        (s) => {
          send('api', 'c', '201 pay_1 (replay)', 'ok');
          s.keysHl = false;
          s.pill.c = { text: 'đã thanh toán', tone: 'ok' };
          s.pill.api = { text: 'w2: replay', tone: 'ok' };
          s.screen = { text: 'Thanh toán thành công · pay_1', tone: 'ok' };
          s.verdict = { text: 'trừ tiền 1 lần ✓', tone: 'ok' };
        },
      );
    } else {
      r.step(
        {
          title: 'Server gọi PSP lần nữa: ch_2',
          note: (
            <p>
              Không có gì để tra cứu, server làm lại từ đầu: gọi PSP trừ thêm {vnd(AMOUNT)}. Lần này ngân hàng nhanh, PSP trả ngay{' '}
              <code>ch_2</code>. Thẻ của khách giờ còn {vnd(START - 2 * AMOUNT)}.
            </p>
          ),
          code: 'payments:@legacyCharge',
          log: log.warn(`t=7.5s PSP: ch_2 −${vnd(AMOUNT)} (lần thứ hai!)`),
        },
        (s) => {
          s.clock = 7.5;
          send('api', 'psp', 'charge 499k', 'kernel');
          send('psp', 'api', 'ok ch_2 −499k', 'danger');
          charge('ch_2');
          s.pill.psp = { text: '2 lần trừ!', tone: 'danger' };
        },
      );
      r.step(
        {
          title: 'pay_2 được lưu, client nhận 201: "thành công"',
          note: (
            <p>
              Server chèn pay_2 và trả <code>201 pay_2</code>. Màn hình báo thành công, khách yên tâm. Hai tuần sau, sao kê thẻ có hai dòng
              499.000 ₫ cho cùng một đơn, và đội support nhận ticket "bị trừ tiền hai lần".
            </p>
          ),
          code: 'payments:@legacyInsert,@legacyRespond',
          log: [log.app('INSERT payments → pay_2'), log.warn('201 pay_2: khách bị trừ 2 lần')],
        },
        (s) => {
          s.clock = 7.6;
          send('api', 'db', 'INSERT payment', 'kernel');
          send('api', 'c', '201 pay_2', 'app');
          s.pays.push({ id: 'pay_2', charge: 'ch_2' });
          s.paysHl = [0, 1];
          s.pill.c = { text: '"thành công"', tone: 'app' };
          s.pill.api = { text: 'w2: xong', tone: 'muted' };
          s.screen = { text: 'Thanh toán thành công · pay_2', tone: 'app' };
          s.verdict = { text: 'trừ tiền 2 lần ✗', tone: 'danger' };
        },
      );
    }
  } else {
    /* ---------- Gửi lại khi lần 1 còn đang chạy ---------- */
    r.step(
      {
        title: 't = 5.2 s: client gửi lại ngay, lần 1 vẫn đang chạy',
        note: (
          <p>
            App retry gần như ngay sau timeout (backoff ngắn, hoặc khách sốt ruột bấm lại). Request lần 1 vẫn đang treo ở server, chờ PSP.
            Giờ có <b>hai request cùng thao tác chạy song song</b>, rất có thể ở hai worker hoặc hai instance khác nhau sau load balancer.
          </p>
        ),
        code: useKey ? 'client:@header' : 'client:@send',
        log: log.net(`t=5.2s POST /payments (lần 2)${useKey ? ` key ${KEY}` : ''}`),
      },
      (s) => {
        s.clock = 5.2;
        send('c', 'api', useKey ? 'POST + key 7f3a (2)' : 'POST (lần 2)', 'app');
        s.pill.c = { text: 'thử lại lần 2', tone: 'app' };
        s.pill.api = { text: 'w1 chờ · w2 mới', tone: 'kernel' };
      },
    );

    if (useKey) {
      r.step(
        {
          title: 'Worker 2: INSERT thua, key đang "processing"',
          note: (
            <p>
              Worker 2 chạy cùng câu INSERT. Dòng của worker 1 đã có, UNIQUE chặn lại: 0 dòng. Đọc ra thấy <b>status = processing</b>: lần
              đầu chưa xong, chưa có response nào để trả lại. Tuyệt đối không được gọi PSP lần nữa.
            </p>
          ),
          code: 'payments:@exists',
          log: [log.app(`w2: INSERT ${KEY} → rowCount = 0`), log.app('w2: SELECT → status = processing')],
        },
        (s) => {
          s.clock = 5.25;
          send('api', 'db', 'w2: INSERT key', 'kernel');
          send('db', 'api', '0 dòng: processing', 'dns');
          s.keysHl = true;
        },
      );
      r.step(
        {
          title: '409 Conflict + Retry-After: 1',
          note: (
            <>
              <p>
                Worker 2 trả <code>409 Conflict</code> với <code>Retry-After: 1</code>: "một request cùng key đang chạy, hỏi lại sau 1
                giây". Client hiểu 409 nghĩa là chờ rồi gửi lại cùng key, không phải lỗi.
              </p>
              <p className="muted">
                Cách khác: worker 2 <b>giữ request lại</b> và poll dòng key (hoặc chờ khoá <code>SELECT … FOR UPDATE</code>) cho tới khi
                completed rồi trả kết quả luôn. Dễ chịu hơn cho client, nhưng chiếm một worker/connection trong lúc chờ và cần timeout.
              </p>
            </>
          ),
          code: 'payments:@inflight',
          log: log.warn('w2 → 409 in_progress (Retry-After: 1)'),
        },
        (s) => {
          send('api', 'c', '409 Retry-After: 1', 'dns');
          s.pill.c = { text: 'chờ 1 s', tone: 'dns' };
          s.pill.api = { text: 'w1 chờ PSP', tone: 'app' };
          s.keysHl = false;
        },
      );
      r.step(
        {
          title: 't = 6 s: PSP trả ch_1, worker 1 lưu kết quả',
          note: (
            <p>
              PSP trừ tiền thành công (<code>ch_1</code>). Worker 1 chèn pay_1 và đánh dấu key <b>completed</b> kèm response 201 trong cùng
              một transaction. Response của worker 1 gửi về kết nối đầu tiên, nhưng client đã huỷ kết nối đó lúc timeout: mất.
            </p>
          ),
          code: 'payments:@tx,@respond',
          log: [log.ok(`t=6.0s PSP: ch_1 −${vnd(AMOUNT)}`), log.app('w1: COMMIT payment + key completed'), log.warn('w1: 201 → kết nối cũ đã đóng')],
        },
        (s) => {
          s.clock = 6;
          send('psp', 'api', 'ok ch_1 −499k', 'ok');
          charge('ch_1');
          send('api', 'db', 'tx: pay + key done', 'kernel');
          send('api', 'c', 'w1: 201 (mất)', 'danger', true);
          s.pays = [{ id: 'pay_1', charge: 'ch_1' }];
          s.paysHl = [0];
          s.keys = [{ status: 'completed', code: '201', hash: HASH, age: '6 s' }];
          s.pill.db = { text: 'key: completed', tone: 'ok' };
          s.pill.psp = { text: '1 lần trừ', tone: 'ok' };
          s.pill.api = { text: 'w1: xong', tone: 'muted' };
        },
      );
      r.step(
        {
          title: 't = 6.3 s: client hỏi lại (lần 3), nhận 201 replay',
          note: (
            <p>
              Chờ đủ Retry-After, app gửi lần 3, vẫn cùng key. Lần này dòng key đã <b>completed</b>: server trả lại đúng{' '}
              <code>201 pay_1</code> đã lưu, kèm <code>Idempotent-Replayed: true</code>. Ba request, một lần trừ tiền.
            </p>
          ),
          code: 'payments:@replay',
          log: [log.net(`t=6.3s POST /payments (lần 3) key ${KEY}`), log.ok('201 pay_1 (Idempotent-Replayed: true)')],
        },
        (s) => {
          s.clock = 6.3;
          send('c', 'api', 'POST + key 7f3a (3)', 'app');
          send('api', 'db', 'INSERT / SELECT key', 'kernel');
          send('db', 'api', 'completed, 201', 'ok');
          send('api', 'c', '201 pay_1 (replay)', 'ok');
          s.keysHl = true;
          s.pill.c = { text: 'đã thanh toán', tone: 'ok' };
          s.pill.api = { text: 'w3: replay', tone: 'ok' };
          s.screen = { text: 'Thanh toán thành công · pay_1', tone: 'ok' };
          s.verdict = { text: 'trừ tiền 1 lần ✓', tone: 'ok' };
        },
      );
    } else {
      r.step(
        {
          title: 'Worker 2 cũng gọi PSP: hai lần trừ chạy song song',
          note: (
            <p>
              Worker 2 không biết worker 1 đang làm cùng việc. Nó gọi PSP trừ thêm {vnd(AMOUNT)}. Một biến <code>Set</code> trong RAM để
              "đánh dấu đang xử lý" cũng không cứu được: worker 2 có thể nằm ở process hoặc máy khác.
            </p>
          ),
          code: 'payments:@legacyCharge',
          log: log.warn('t=5.2s w2 → PSP charge 499.000 ₫ (song song với w1)'),
        },
        (s) => {
          s.clock = 5.25;
          send('api', 'psp', 'w2: charge 499k', 'danger');
          s.pill.psp = { text: '2 lệnh trừ!', tone: 'danger' };
          s.pill.api = { text: 'w1, w2 chờ PSP', tone: 'danger' };
        },
      );
      r.step(
        {
          title: 'PSP trừ cả hai: ch_1 và ch_2',
          note: (
            <p>
              Ở giây 6, PSP trả <code>ch_1</code> cho worker 1; ngay sau đó trả <code>ch_2</code> cho worker 2. Hai giao dịch hợp lệ, hai lần
              trừ tiền. Thẻ của khách còn {vnd(START - 2 * AMOUNT)}.
            </p>
          ),
          code: 'payments:@legacyCharge',
          log: [log.ok('t=6.0s PSP → w1: ch_1'), log.warn('t=6.3s PSP → w2: ch_2')],
        },
        (s) => {
          s.clock = 6.3;
          send('psp', 'api', 'w1: ok ch_1', 'ok');
          send('psp', 'api', 'w2: ok ch_2', 'danger');
          charge('ch_1');
          charge('ch_2');
          s.pill.psp = { text: '2 lần trừ!', tone: 'danger' };
        },
      );
      r.step(
        {
          title: 'Hai payment, client nhận 201 pay_2',
          note: (
            <p>
              Cả hai worker chèn payment. Response của worker 1 mất (kết nối đã huỷ), response của worker 2 về tới app:{' '}
              <code>201 pay_2</code>. Màn hình báo thành công, còn khách thì bị trừ 998.000 ₫.
            </p>
          ),
          code: 'payments:@legacyInsert,@legacyRespond',
          log: [log.app('INSERT payments → pay_1, pay_2'), log.warn('khách bị trừ 2 lần')],
        },
        (s) => {
          s.clock = 6.4;
          send('api', 'db', 'INSERT pay_1, pay_2', 'kernel');
          send('api', 'c', 'w1: 201 (mất)', 'danger', true);
          send('api', 'c', 'w2: 201 pay_2', 'app');
          s.pays = [
            { id: 'pay_1', charge: 'ch_1' },
            { id: 'pay_2', charge: 'ch_2' },
          ];
          s.paysHl = [0, 1];
          s.pill.c = { text: '"thành công"', tone: 'app' };
          s.pill.api = { text: 'xong', tone: 'muted' };
          s.screen = { text: 'Thanh toán thành công · pay_2', tone: 'app' };
          s.verdict = { text: 'trừ tiền 2 lần ✗', tone: 'danger' };
        },
      );
    }
  }

  /* ---------- Phần kết ---------- */
  if (useKey) {
    r.step(
      {
        title: 'Dùng lại key cho nội dung khác → 422',
        note: (
          <>
            <p>
              Một lỗi lập trình hay gặp: app dùng lại key cũ cho một thao tác khác (ví dụ đổi số tiền thành 999.000 ₫). Hash của body mới
              khác <code>request_hash</code> đã lưu, server trả <code>422</code>. Nếu không kiểm, server sẽ âm thầm trả lại kết quả của{' '}
              <b>thao tác cũ</b> và client tưởng đã trả 999.000 ₫.
            </p>
            <p>Quy tắc: một key cho đúng một thao tác logic. Thao tác mới (đơn khác, số tiền khác) thì sinh key mới.</p>
          </>
        ),
        code: 'payments:@mismatch',
        log: log.warn('POST key 7f3a, amount=999000 → 422 key_reused'),
      },
      (s) => {
        s.clock = 30;
        send('c', 'api', 'key 7f3a, 999k ?!', 'danger');
        send('api', 'c', '422 key_reused', 'dns');
        s.keysHl = true;
      },
    );
    r.step(
      {
        title: 'Key sống bao lâu? TTL 24 giờ',
        note: (
          <>
            <p>
              Bảng key không thể phình mãi. Trong ví dụ, job dọn key <b>đã hoàn tất</b> sau 24 giờ; key processing được giữ để đối soát. Stripe API v1 cho phép dọn key sau ít nhất 24 giờ. Sau khi bị xoá, cùng key được coi
              như request mới. Vì vậy retry phải xảy ra trong khoảng TTL; quá hạn thì client nên hỏi trạng thái đơn (
              <code>GET /orders/A17</code>) thay vì gửi lại POST mù quáng.
            </p>
            <p>
              Key <b>processing</b> quá lâu cần worker giành lease bằng cập nhật có điều kiện, rồi tra kết quả PSP. Chỉ gọi lại bằng cùng PSP key khi còn trong cửa sổ chống trùng của PSP; quá cửa sổ đó phải đối soát trước. Hết lease không chứng minh PSP chưa trừ tiền.
            </p>
          </>
        ),
        code: 'schema.sql:22',
        log: log.app("DELETE completed keys older than 24h; keep processing for reconciliation"),
      },
      (s) => {
        s.clock = 86400;
        s.keys = s.keys.map((k) => ({ ...k, age: '24 h → xoá' }));
        s.keysHl = true;
        send('db', 'db', '🧹 cron: xoá key > 24h', 'muted');
      },
    );
  } else {
    r.step(
      {
        title: 'UNIQUE(order_id) trên payments có cứu được không?',
        note: (
          <>
            <p>
              Thêm <code>UNIQUE (order_id)</code> vào payments thì lần INSERT thứ hai sẽ lỗi. Nhưng nhìn thứ tự trong{' '}
              hàm xử lý khi không có key: PSP được gọi <b>trước</b> khi INSERT. Tới lúc INSERT lỗi thì tiền đã bị trừ lần hai rồi.
            </p>
            <p>
              Chống trùng phải xảy ra <b>trước tác dụng phụ</b>: giành quyền (INSERT key) trước, gọi PSP sau. Bật "Gửi Idempotency-Key" để
              xem cách làm đúng.
            </p>
          </>
        ),
        code: 'payments:@legacy,@legacyCharge,@legacyInsert,@legacyRespond',
        log: log.warn('UNIQUE(order_id) chặn INSERT, nhưng PSP đã trừ tiền'),
      },
      (s) => {
        s.paysHl = [1];
      },
    );
  }

  const twice = !useKey;
  r.step(
    {
      title: twice ? 'Tổng kết: retry + POST không idempotent = trừ tiền 2 lần' : 'Tổng kết: retry an toàn nhờ idempotency key',
      note: (
        <p>
          {twice
            ? 'Timeout là chuyện bình thường của mạng, và retry là phản xạ đúng của client. Nhưng retry chỉ an toàn khi server biết nhận ra request lặp. '
            : 'Client sinh key một lần, gửi lại bao nhiêu lần cũng cùng key. Server giành quyền bằng UNIQUE trong DB, lưu response cùng transaction với kết quả, trả lại response cũ cho request lặp, 409 cho request trùng đang chạy, 422 khi key bị dùng sai. '}
          Thử đổi "Thời điểm gửi lại" và bật/tắt "Gửi Idempotency-Key" để so sánh bốn trường hợp. Câu hỏi tự kiểm tra của chặng: "Client
          timeout rồi gửi lại request thanh toán, server làm sao để không trừ tiền hai lần?"
        </p>
      ),
      log: twice ? log.warn(`kết quả: ${s.charges.length} lần trừ tiền`) : log.ok('kết quả: 1 lần trừ tiền'),
    },
    (s) => {
      s.keysHl = false;
      s.paysHl = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const LX: Record<Lane, number> = { c: 72, api: 214, db: 356, psp: 482 };
const TOP = 128;
const ROW = 30;
const WIN = 11;

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const useKey = inputs.useKey !== false;
  const vis = s.msgs.slice(-WIN);
  const last = s.msgs[s.msgs.length - 1]?.id;
  const heads: { lane: Lane; title: string; sub: string; tone: Tone }[] = [
    { lane: 'c', title: 'Client', sub: 'app di động', tone: 'app' },
    { lane: 'api', title: 'API', sub: 'Express', tone: 'app' },
    { lane: 'db', title: 'Postgres', sub: 'payments', tone: 'kernel' },
    { lane: 'psp', title: 'PSP', sub: 'cổng thanh toán', tone: 'net' },
  ];
  const balance = START - s.charges.length * AMOUNT;
  return (
    <Stage label="Idempotency key cho thanh toán">
      {heads.map((h) => (
        <g key={h.lane}>
          <Box x={LX[h.lane] - 58} y={14} w={116} h={50} title={h.title} sub={h.sub} tone={h.tone} />
          <line x1={LX[h.lane]} x2={LX[h.lane]} y1={66} y2={462} style={{ stroke: 'var(--line-2)', strokeDasharray: '4 5' }} />
        </g>
      ))}
      {heads.map((h, i) => (
        <g key={`p-${h.lane}`}>
          <Pill x={LX[h.lane]} y={i % 2 === 0 ? 74 : 98} anchor="middle" text={s.pill[h.lane].text} tone={s.pill[h.lane].tone} solid={s.pill[h.lane].tone === 'ok' || s.pill[h.lane].tone === 'danger'} />
        </g>
      ))}

      {vis.map((m, i) => {
        const y = TOP + i * ROW;
        if (m.from === m.to) {
          const right = m.from !== 'psp';
          return (
            <Mover key={m.id} x={0} y={y}>
              <circle cx={LX[m.from]} cy={8} r={4} className={`tone-${m.tone}`} style={{ fill: 'var(--tone)' }} />
              <text
                x={LX[m.from] + (right ? 10 : -10)}
                y={13}
                textAnchor={right ? 'start' : 'end'}
                className={`label tone-${m.tone} tone-text`}
                fontSize={13}
              >
                {m.text}
              </text>
            </Mover>
          );
        }
        const dir = LX[m.to] > LX[m.from] ? 1 : -1;
        return (
          <Mover key={m.id} x={0} y={y}>
            <Wire
              from={[LX[m.from] + dir * 4, 2]}
              to={[LX[m.to] - dir * 4, 14]}
              arrow="end"
              tone={m.tone}
              label={m.text}
              dashed={m.lost}
              active={m.id === last}
            />
            {m.lost && (
              <text x={LX[m.to] - dir * 18} y={20} textAnchor="middle" className="label tone-danger tone-text" fontSize={15} fontWeight={700}>
                ✗
              </text>
            )}
          </Mover>
        );
      })}

      {/* Bảng idempotency_keys */}
      <Html x={556} y={14} w={384} h={128}>
        <MiniTable
          title={useKey ? 'idempotency_keys · PRIMARY KEY (user_id, key)' : 'idempotency_keys (không dùng)'}
          head={['key', 'status', 'code', 'hash', 'tuổi']}
          rows={s.keys.map((k) => [KEY, <b key="s" style={{ color: k.status === 'completed' ? 'var(--c-ok)' : 'var(--c-kernel)' }}>{k.status}</b>, k.code || '–', k.hash, k.age])}
          highlight={s.keysHl ? [0] : []}
          tone={useKey ? 'dns' : 'muted'}
          empty={useKey ? '(chưa có key nào)' : '(client không gửi key)'}
        />
      </Html>

      {/* Bảng payments */}
      <Html x={556} y={150} w={384} h={122}>
        <MiniTable
          title="payments"
          head={['id', 'order', 'amount', 'psp_charge']}
          rows={s.pays.map((p) => [p.id, 'A17', '499000', p.charge])}
          highlight={s.paysHl}
          tone={s.pays.length > 1 ? 'danger' : 'kernel'}
          empty="(chưa có payment)"
        />
      </Html>

      {/* Thẻ của khách */}
      <Html x={556} y={280} w={384} h={110}>
        <div className={`minitable tone-${s.charges.length > 1 ? 'danger' : s.charges.length ? 'ok' : 'net'}`} style={{ height: '100%', boxSizing: 'border-box' }}>
          <div className="minitable-title">Thẻ của khách (sao kê PSP)</div>
          <div style={{ padding: '4px 10px', fontSize: 15 }}>
            Số dư: <b>{vnd(balance)}</b>
            <span style={{ color: 'var(--muted)', fontSize: 13 }}> (ban đầu {vnd(START)})</span>
          </div>
          <div style={{ padding: '0 10px', fontFamily: 'var(--mono)', fontSize: 12, lineHeight: 1.6 }}>
            {s.charges.length === 0 ? (
              <span style={{ color: 'var(--muted)' }}>(chưa có giao dịch)</span>
            ) : (
              s.charges.map((c, i) => (
                <div key={c} style={{ color: i > 0 ? 'var(--c-danger)' : undefined }}>
                  {c} · đơn A17 · −{vnd(AMOUNT)}
                  {i > 0 ? '  ← trùng!' : ''}
                </div>
              ))
            )}
          </div>
        </div>
      </Html>

      {/* Màn hình app */}
      <Html x={556} y={398} w={384} h={64}>
        <div className={`minitable tone-${s.screen.tone}`} style={{ height: '100%', boxSizing: 'border-box' }}>
          <div className="minitable-title">Màn hình app</div>
          <div style={{ padding: '3px 10px', fontSize: 15 }}>{s.screen.text}</div>
        </div>
      </Html>

      <Label x={20} y={500} size={16} weight={600}>
        t = {s.clock >= 3600 ? `${Math.round(s.clock / 3600)} giờ` : `${s.clock.toFixed(1)} s`}
      </Label>
      <Pill x={150} y={486} text={`số lần trừ tiền: ${s.charges.length}`} tone={s.charges.length > 1 ? 'danger' : s.charges.length ? 'ok' : 'muted'} solid={s.charges.length > 0} />
      <Pill x={340} y={486} text={useKey ? 'Idempotency-Key: BẬT' : 'Idempotency-Key: TẮT'} tone={useKey ? 'dns' : 'muted'} />
      {s.verdict && <Pill x={940 - (s.verdict.text.length * 6.7 + 14)} y={486} text={s.verdict.text} tone={s.verdict.tone} solid />}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần idempotency key?</h2>
      <p>
        Mạng không đảm bảo gì cả: request có thể mất, response có thể mất, server có thể chậm hơn timeout của client. Khi gặp timeout,
        client <b>không biết</b> thao tác đã xảy ra hay chưa. Nó chỉ có hai lựa chọn: bỏ cuộc (có thể mất đơn hàng) hoặc gửi lại (có thể làm
        hai lần). GET, PUT, DELETE có ngữ nghĩa idempotent theo HTTP: tác dụng dự kiến của request lặp như một lần, nhưng response có thể khác và server phải cài đặt đúng ngữ nghĩa. Với POST tạo thanh toán, tạo đơn, gửi tiền
        thì không. Idempotency key biến POST thành thao tác <b>an toàn để retry</b>.
      </p>

      <h2>Cách hoạt động</h2>
      <ol>
        <li>Client sinh một key ngẫu nhiên (UUID v4) cho mỗi thao tác logic, lưu lại, và gửi trong header <code>Idempotency-Key</code> ở mọi lần thử.</li>
        <li>
          Server <code>INSERT</code> key với trạng thái <code>processing</code>; ràng buộc <b>UNIQUE</b> đảm bảo chỉ một request giành được
          quyền, kể cả khi nhiều instance chạy song song.
        </li>
        <li>Người thắng làm việc thật, rồi lưu kết quả nghiệp vụ và response (code + body) trong <b>cùng một transaction</b>.</li>
        <li>
          Request lặp: key <code>completed</code> → trả lại response đã lưu; key <code>processing</code> → 409 (hoặc chờ); body khác hash →
          422.
        </li>
        <li>Key hết hạn sau một khoảng (thường 24 giờ) để bảng không phình mãi.</li>
      </ol>

      <h2>Bốn trường hợp trong bài</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Gửi lại sau khi lần 1 xong</th>
            <th>Gửi lại khi lần 1 còn chạy</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Không key</td>
            <td>Trừ 2 lần, nối tiếp</td>
            <td>Trừ 2 lần, song song</td>
          </tr>
          <tr>
            <td>Có key</td>
            <td>Replay 201 đã lưu</td>
            <td>409 + Retry-After, lần sau replay 201</td>
          </tr>
        </tbody>
      </table>

      <h2>Những chỗ dễ làm sai</h2>
      <ul>
        <li>
          <b>Kiểm tra rồi mới chèn</b> (<code>SELECT</code> không thấy → <code>INSERT</code>): hai request song song cùng thấy "chưa có". Phải
          dựa vào UNIQUE constraint (hoặc <code>SET key NX</code> trên Redis), không dựa vào một lần đọc.
        </li>
        <li>
          <b>Lưu key trong RAM</b> của một process: vô dụng khi có nhiều instance hoặc khi restart. Xem{' '}
          <a href="#/lesson/stateless-scaling">Scale ngang stateless</a>.
        </li>
        <li>
          <b>Sinh key mới mỗi lần retry</b>: thường do sinh key bên trong hàm gửi request. Key phải gắn với thao tác (đơn A17), không gắn với
          lần gửi.
        </li>
        <li>
          <b>Lưu response không cùng transaction</b> với kết quả nghiệp vụ: crash ở giữa là trạng thái lệch nhau.
        </li>
        <li>
          <b>Quên chuỗi phía sau</b>: API của bạn idempotent nhưng gọi PSP / service khác không kèm key; crash và gọi lại vẫn trừ hai lần.
          Truyền key (hoặc key dẫn xuất) xuống dưới.
        </li>
        <li>
          <b>Xoá key khi nhận 5xx</b>: PSP có thể đã trừ tiền trước khi DB hoặc response lỗi. Giữ trạng thái chưa rõ kết quả và đối soát bằng cùng PSP key. Chính sách replay lỗi phải được công bố; Stripe API v1 lưu cả response 500 sau khi bắt đầu thực thi, nên không thể coi 5xx là quyền tạo giao dịch mới.
        </li>
        <li>
          Key gắn với <b>user và loại thao tác</b>; PSP key cũng phải có cùng phạm vi. Ví dụ này có một endpoint, dùng <code>pay:user_id:key</code> và nhận UUID để không vượt giới hạn độ dài của PSP. Kiểm quyền trên đơn và lấy số tiền từ server trước khi thực hiện thanh toán.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <ul>
        <li>
          Stripe và Adyen có header <code>Idempotency-Key</code>; PayPal dùng <code>PayPal-Request-Id</code>. Phạm vi key, TTL, replay response và endpoint hỗ trợ phụ thuộc nhà cung cấp; kiểm hợp đồng API trước khi tích hợp.
        </li>
        <li>
          Cùng ý tưởng ở consumer message queue: lưu <code>message_id</code> đã xử lý để at-least-once thành "hiệu quả exactly-once" (bài{' '}
          <a href="#/lesson/transactional-outbox">Transactional outbox</a>, <a href="#/lesson/kafka">Kafka</a>).
        </li>
        <li>
          Retry phía client nên có backoff + jitter (bài <a href="#/lesson/retry-backoff">Retry &amp; backoff</a>). API trong bài trả Retry-After cho 409 đang xử lý; với 429 (bài <a href="#/lesson/rate-limiting">Rate limiting</a>), dùng header này nếu server cung cấp.
        </li>
        <li>
          PUT/DELETE yêu cầu server giữ tác dụng dự kiến ổn định khi gọi lặp; tác dụng phụ nghiệp vụ vẫn cần kiểm soát. Xem bài{' '}
          <a href="#/lesson/rest-api-design">Thiết kế REST API</a> để phân biệt PUT và PATCH.
        </li>
      </ul>
      <pre>
        <code>{`# Thử bằng curl: gửi 2 lần cùng key, lần 2 phải có Idempotent-Replayed
KEY=$(uuidgen)
curl -i -X POST localhost:3000/payments -H "Idempotency-Key: $KEY" \\
     -H 'Content-Type: application/json' -d '{"order_id":"A17","amount":499000}'
curl -i -X POST localhost:3000/payments -H "Idempotency-Key: $KEY" \\
     -H 'Content-Type: application/json' -d '{"order_id":"A17","amount":499000}'

# Gửi 5 request song song cùng key: đúng 1 lần gọi PSP, còn lại 409 hoặc replay
seq 5 | xargs -P5 -I{} curl -s -o /dev/null -w "%{http_code}\\n" -X POST \\
     localhost:3000/payments -H "Idempotency-Key: $KEY" -H 'Content-Type: application/json' \\
     -d '{"order_id":"A17","amount":499000}'

-- Kiểm tra trong Postgres
SELECT key, status, response_code, now() - created_at AS age FROM idempotency_keys ORDER BY created_at DESC LIMIT 5;
SELECT order_id, count(*) FROM payments GROUP BY order_id HAVING count(*) > 1;  -- phát hiện trùng`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'idempotency-key',
  section: 'api',
  order: 706,
  level: 'Middle',
  title: 'Idempotency key: bấm thanh toán hai lần không bị trừ tiền hai lần',
  short: 'Idempotency key',
  summary: 'Client gửi lại request khi timeout. Server dùng idempotency key để trả lại kết quả cũ thay vì xử lý lần nữa.',
  code: [
    { name: 'payments', lang: 'go', source: '', variants: PAYMENTS, caption: 'Server: chống trùng bằng bảng idempotency_keys' },
    { name: 'client', lang: 'go', source: '', variants: CLIENT, caption: 'Client: timeout 5 s, retry cùng key' },
    { name: 'schema.sql', lang: 'text', source: SCHEMA, caption: 'Bảng key (UNIQUE) và payments, dọn TTL' },
  ],
  inputs: [
    { key: 'useKey', label: 'Gửi Idempotency-Key', type: 'toggle', hint: 'Tắt để xem khách bị trừ tiền hai lần' },
    {
      key: 'retry',
      label: 'Thời điểm gửi lại',
      type: 'select',
      options: [
        { value: 'after', label: 'Sau khi lần 1 đã xử lý xong' },
        { value: 'inflight', label: 'Khi lần 1 còn đang xử lý' },
      ],
    },
  ],
  defaults: { useKey: true, retry: 'after' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Request của client / API' },
    { tone: 'kernel', label: 'Postgres / lời gọi PSP' },
    { tone: 'dns', label: 'Idempotency key, 409 / 422' },
    { tone: 'net', label: 'PSP (cổng thanh toán)' },
    { tone: 'ok', label: 'Thành công, trừ tiền đúng 1 lần' },
    { tone: 'danger', label: 'Timeout, response mất, trừ trùng' },
  ],
};

export default lesson;
