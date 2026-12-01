import type { CSSProperties, ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, MiniTable, Packet, Pill, Stage, Wire, textWidth, type PacketLayer } from '../viz/primitives';

/* ---------------- Code hiển thị ---------------- */



const API_TXT = `# ---------- API (payment service) ----------
POST /v1/payments
  Idempotency-Key: ord_8812:pay:1        sinh MỘT lần cho mỗi lần thử thanh toán
  body { "order_id": 8812, "amount": 1250000, "currency": "VND",
         "method": "tok_visa_4242" }      token thẻ, KHÔNG phải số thẻ (PCI)
  201 { "payment_id": "pay_501", "status": "AUTHORIZED" }
  202 { "payment_id": "pay_501", "status": "PENDING" }   chưa rõ kết quả
  409 cùng key nhưng body khác · 402 thẻ bị từ chối

POST /v1/payments/{id}/capture           trừ tiền thật (khi đơn được xác nhận)
GET  /v1/payments/{id}                   client hỏi lại khi nhận 202
POST /webhooks/psp                       PSP báo kết quả, có chữ ký HMAC

# ---------- Dữ liệu (SQL, có transaction) ----------
payments(id PK, order_id, idem_key UNIQUE, amount BIGINT, currency,
         status, psp_ref, version, created_at, updated_at)
payment_events(payment_id, from_status, to_status, source, at)
ledger_entries(id, txn_id, account, debit BIGINT, credit BIGINT, at)
  -- chỉ INSERT; mỗi txn: SUM(debit) = SUM(credit)
outbox(id, topic, payload, sent_at)      -- sự kiện cho order service
payment_webhook_inbox(event_id PRIMARY KEY, payload, processed_at)
  -- worker xử lý cùng transaction trạng thái + ledger + outbox; chỉ sau đó đánh dấu processed
`;

const EST: CodeFile['variants'] = {
  go: {
    file: 'estimate.go',
    source: `// estimate.go: ước lượng cho hệ thống thanh toán của một sàn TMĐT
package main

import "fmt"

func main() {
	const ordersPerDay = 2_000_000              // đơn thanh toán online mỗi ngày «tps»
	avgTPS := ordersPerDay / 86_400.0           // ≈ 23 giao dịch/s «tps»
	peakTPS := avgTPS * 20                      // flash sale 11.11 ≈ 460/s «tps»
	const pspCalls = 2                          // authorize + capture mỗi đơn «tps»

	const entries = 3 + 3                       // bút toán khi capture + khi quyết toán «ledger»
	ledgerRowsYear := ordersPerDay * 365 * entries // ≈ 4.4 tỉ dòng/năm «ledger»
	const rowBytes = 200 «ledger»
	ledgerYear := ledgerRowsYear * rowBytes     // ≈ 0.9 TB/năm, thời hạn lưu theo loại chứng từ và quy định áp dụng «ledger»

	const avgAmount = 450_000                   // VND mỗi đơn «risk»
	gmvDay := ordersPerDay * avgAmount          // ≈ 900 tỉ VND/ngày «risk»
	const timeoutRate = 0.001                   // 0.1% lần authorize không có trả lời «risk»
	unknownDay := ordersPerDay * timeoutRate    // ≈ 2,000 giao dịch "treo"/ngày «risk»
	atRisk := unknownDay * avgAmount            // ≈ 900 triệu VND/ngày cần làm rõ «risk»
	fmt.Println(peakTPS, pspCalls, ledgerYear, gmvDay, atRisk)
}
`,
  },
  node: {
    file: 'estimate.ts',
    source: `// estimate.ts: ước lượng cho hệ thống thanh toán của một sàn TMĐT
const ordersPerDay = 2_000_000;               // đơn thanh toán online mỗi ngày «tps»
const avgTps = ordersPerDay / 86_400;         // ≈ 23 giao dịch/s «tps»
const peakTps = avgTps * 20;                  // flash sale 11.11 ≈ 460/s «tps»
const pspCalls = 2;                           // authorize + capture mỗi đơn «tps»

const entries = 3 + 3;                        // bút toán khi capture + khi quyết toán «ledger»
const ledgerRowsYear = ordersPerDay * 365 * entries; // ≈ 4.4 tỉ dòng/năm «ledger»
const rowBytes = 200; «ledger»
const ledgerYear = ledgerRowsYear * rowBytes; // ≈ 0.9 TB/năm, thời hạn lưu theo loại chứng từ và quy định áp dụng «ledger»

const avgAmount = 450_000;                    // VND mỗi đơn «risk»
const gmvDay = ordersPerDay * avgAmount;      // ≈ 900 tỉ VND/ngày «risk»
const timeoutRate = 0.001;                    // 0.1% lần authorize không có trả lời «risk»
const unknownDay = ordersPerDay * timeoutRate; // ≈ 2,000 giao dịch "treo"/ngày «risk»
const atRisk = unknownDay * avgAmount;        // ≈ 900 triệu VND/ngày cần làm rõ «risk»
console.log({ peakTps, pspCalls, ledgerYear, gmvDay, atRisk });
`,
  },
  java: {
    file: 'Estimate.java',
    source: `// Estimate.java: ước lượng cho hệ thống thanh toán của một sàn TMĐT
public class Estimate {
  public static void main(String[] args) {
    double ordersPerDay = 2_000_000;            // đơn thanh toán online mỗi ngày «tps»
    double avgTps = ordersPerDay / 86_400;      // ≈ 23 giao dịch/s «tps»
    double peakTps = avgTps * 20;               // flash sale 11.11 ≈ 460/s «tps»
    int pspCalls = 2;                           // authorize + capture mỗi đơn «tps»

    int entries = 3 + 3;                        // bút toán khi capture + khi quyết toán «ledger»
    double ledgerRowsYear = ordersPerDay * 365 * entries; // ≈ 4.4 tỉ dòng/năm «ledger»
    int rowBytes = 200; «ledger»
    double ledgerYear = ledgerRowsYear * rowBytes; // ≈ 0.9 TB/năm, thời hạn lưu theo loại chứng từ và quy định áp dụng «ledger»

    double avgAmount = 450_000;                 // VND mỗi đơn «risk»
    double gmvDay = ordersPerDay * avgAmount;   // ≈ 900 tỉ VND/ngày «risk»
    double timeoutRate = 0.001;                 // 0.1% lần authorize không có trả lời «risk»
    double unknownDay = ordersPerDay * timeoutRate; // ≈ 2,000 giao dịch "treo"/ngày «risk»
    double atRisk = unknownDay * avgAmount;     // ≈ 900 triệu VND/ngày cần làm rõ «risk»
    System.out.printf("%.0f TPS, %d lời gọi, %.1e B, %.1e VND, %.1e VND%n", peakTps, pspCalls, ledgerYear, gmvDay, atRisk);
  }
}
`,
  },
  csharp: {
    file: 'Estimate.cs',
    source: `// Estimate.cs: ước lượng cho hệ thống thanh toán của một sàn TMĐT
double ordersPerDay = 2_000_000;              // đơn thanh toán online mỗi ngày «tps»
double avgTps = ordersPerDay / 86_400;        // ≈ 23 giao dịch/s «tps»
double peakTps = avgTps * 20;                 // flash sale 11.11 ≈ 460/s «tps»
int pspCalls = 2;                             // authorize + capture mỗi đơn «tps»

int entries = 3 + 3;                          // bút toán khi capture + khi quyết toán «ledger»
double ledgerRowsYear = ordersPerDay * 365 * entries; // ≈ 4.4 tỉ dòng/năm «ledger»
int rowBytes = 200; «ledger»
double ledgerYear = ledgerRowsYear * rowBytes; // ≈ 0.9 TB/năm, thời hạn lưu theo loại chứng từ và quy định áp dụng «ledger»

double avgAmount = 450_000;                   // VND mỗi đơn «risk»
double gmvDay = ordersPerDay * avgAmount;     // ≈ 900 tỉ VND/ngày «risk»
double timeoutRate = 0.001;                   // 0.1% lần authorize không có trả lời «risk»
double unknownDay = ordersPerDay * timeoutRate; // ≈ 2,000 giao dịch "treo"/ngày «risk»
double atRisk = unknownDay * avgAmount;       // ≈ 900 triệu VND/ngày cần làm rõ «risk»
Console.WriteLine($"{peakTps:N0} TPS, {pspCalls} lời gọi, {ledgerYear:E1} B, {gmvDay:E1} VND, {atRisk:E1} VND");
`,
  },
  rust: {
    file: 'estimate.rs',
    source: `// estimate.rs: ước lượng cho hệ thống thanh toán của một sàn TMĐT
fn main() {
    let orders_per_day = 2_000_000f64;          // đơn thanh toán online mỗi ngày «tps»
    let avg_tps = orders_per_day / 86_400.0;    // ≈ 23 giao dịch/s «tps»
    let peak_tps = avg_tps * 20.0;              // flash sale 11.11 ≈ 460/s «tps»
    let psp_calls = 2;                          // authorize + capture mỗi đơn «tps»

    let entries = 3.0 + 3.0;                    // bút toán khi capture + khi quyết toán «ledger»
    let ledger_rows_year = orders_per_day * 365.0 * entries; // ≈ 4.4 tỉ dòng/năm «ledger»
    let row_bytes = 200.0; «ledger»
    let ledger_year = ledger_rows_year * row_bytes; // ≈ 0.9 TB/năm, thời hạn lưu theo loại chứng từ và quy định áp dụng «ledger»

    let avg_amount = 450_000.0;                 // VND mỗi đơn «risk»
    let gmv_day = orders_per_day * avg_amount;  // ≈ 900 tỉ VND/ngày «risk»
    let timeout_rate = 0.001;                   // 0.1% lần authorize không có trả lời «risk»
    let unknown_day = orders_per_day * timeout_rate; // ≈ 2,000 giao dịch "treo"/ngày «risk»
    let at_risk = unknown_day * avg_amount;     // ≈ 900 triệu VND/ngày cần làm rõ «risk»
    println!("{peak_tps:.0} TPS, {psp_calls} lời gọi, {ledger_year:.1e} B, {gmv_day:.1e} VND, {at_risk:.1e} VND");
}
`,
  },
};

const PAY: CodeFile['variants'] = {
  go: {
    file: 'payment.go',
    source: `// payment.go: payment service (pgx, đã đơn giản hoá)
// POST /v1/payments, key = header Idempotency-Key
func (s *Svc) CreatePayment(ctx context.Context, key string, req PayReq) (int, any) { «createfn,idem»
	if prev, err := s.repo.FindByIdemKey(ctx, key); err == nil { // đã thấy key này? «idem,prev»
		return replayOr409(prev, req) // cùng body → response cũ, khác body → 409 «idem,prev»
	}
	p, _ := s.repo.Insert(ctx, key, req, "CREATED") «idem,insert»
	// UNIQUE(idem_key): 2 request trùng chạy song song → 1 cái lỗi, đọc lại bản kia «idem»
	r, err := s.psp.Authorize(ctx, AuthReq{Amount: p.Amount, Token: req.Method}, «auth,authorize»
		WithIdempotencyKey(key), WithTimeout(10*time.Second)) «auth»
	if err == nil {
		to := okOr(r, "AUTHORIZED", "FAILED") «authok»
		s.transition(ctx, s.db, p, to) «authok»
		return 201, Status{PaymentID: p.ID, Status: to} «authok»
	}
	if !errors.Is(err, context.DeadlineExceeded) { // chỉ xử lý timeout ở đây «timeout»
		return 502, err.Error() «timeout»
	}
	s.transition(ctx, s.db, p, "PENDING")        // KHÔNG biết PSP đã giữ tiền chưa «timeout»
	s.checker.Schedule(p.ID, 30*time.Second)     // hỏi lại bằng CÙNG key «timeout»
	return 202, Status{PaymentID: p.ID, Status: "PENDING"} «timeout»
}
// SAI: thử lại bằng key MỚI → PSP coi là giao dịch mới → giữ tiền 2 lần «wrong»
//   s.psp.Authorize(ctx, req, WithIdempotencyKey(uuid.NewString())) «wrong»

func (s *Svc) CheckPending(ctx context.Context, id int64) error { // worker, backoff 30s, 2m, 10m… «check»
	p, _ := s.repo.Get(ctx, id) «check»
	r, err := s.psp.Authorize(ctx, p.AuthReq(), WithIdempotencyKey(p.IdemKey)) // PSP trả lại kết quả cũ «check»
	if err != nil {
		return err
	}
	return s.transition(ctx, s.db, p, okOr(r, "AUTHORIZED", "FAILED")) «check»
}

func (s *Svc) transition(ctx context.Context, q DBTX, p *Payment, to string) error { // máy trạng thái «transition»
	if !slices.Contains(allowed[p.Status], to) { «transition»
		return fmt.Errorf("%s → %s", p.Status, to) «transition»
	}
	tag, err := q.Exec(ctx, "UPDATE payments SET status=$1, version=version+1 "+ «transition»
		"WHERE id=$2 AND status=$3", to, p.ID, p.Status) // CAS «transition»
	if err != nil { return err }
	if tag.RowsAffected() != 1 { return errors.New("payment changed: reload before retry") } «transition»
	return nil
}

var allowed = map[string][]string{"CREATED": {"AUTHORIZED", "FAILED", "PENDING"},
	"PENDING": {"AUTHORIZED", "FAILED"}, "AUTHORIZED": {"CAPTURED", "VOIDED"}}

func (s *Svc) Capture(ctx context.Context, p *Payment) error { «capture»
	if _, err := s.psp.Capture(ctx, p.PSPRef, WithIdempotencyKey(p.IdemKey+":capture")); err != nil { «capture»
		return err
	}
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error { // MỘT transaction «tx»
		if err := s.transition(ctx, tx, p, "CAPTURED"); err != nil { «tx»
			return err
		}
		fee := feeOf(p) «tx»
		_, err := tx.Exec(ctx, "INSERT INTO ledger_entries(txn_id, account, debit, credit) VALUES "+ // sổ kép: Nợ = Có «tx»
			"($1,'psp_receivable',$2,0), ($1,'merchant_payable',0,$2-$3), ($1,'revenue_fee',0,$3)", p.ID, p.Amount, fee) «tx»
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, "INSERT INTO outbox(topic, payload) VALUES ('payment.captured', $1)", Order{p.OrderID}) «tx,outbox»
		return err «tx»
	})
}

func (s *Svc) OnWebhook(w http.ResponseWriter, r *http.Request) { // POST /webhooks/psp «webhook»
	raw, _ := io.ReadAll(r.Body) «webhook»
	if !verifyHMAC(raw, r.Header.Get("PSP-Signature")) { «webhook»
		http.Error(w, "bad signature", http.StatusUnauthorized) «webhook»
		return
	}
	var ev PSPEvent «webhook»
	if json.Unmarshal(raw, &ev) != nil { http.Error(w, "bad event", 400); return } «webhook»
	_, err := s.db.Exec(r.Context(), "INSERT INTO payment_webhook_inbox(event_id,payload) VALUES ($1,$2) ON CONFLICT DO NOTHING", ev.ID, raw) «webhook»
	if err != nil { http.Error(w, "retry later", 503); return } «webhook»
	w.WriteHeader(http.StatusOK) // đã ghi bền; worker dùng chung luồng ledger/outbox, không chỉ UPDATE status «webhook»
}

// recon (cron mỗi đêm): so báo cáo quyết toán của PSP với dữ liệu của mình «reconhead,recon»
func (s *Svc) Reconcile(ctx context.Context, day time.Time) { «recon»
	for _, row := range s.psp.SettlementReport(ctx, day) { // psp_ref, amount, fee «recon»
		p, err := s.repo.FindByPSPRef(ctx, row.PSPRef) «reconfind»
		switch {
		case err != nil: «reconcheck»
			s.exceptions.Add("orphan", row)      // PSP trừ tiền, mình không có «reconcheck»
		case p.Status != "CAPTURED" || p.Amount != row.Amount: «reconcheck»
			s.exceptions.Add("mismatch", row) «reconcheck»
		default:
			s.ledger.Settle(ctx, p, row.Fee)     // tiền về ngân hàng «settle»
		}
	}
}
`,
  },
  node: {
    file: 'payment.ts',
    source: `// payment.ts: payment service (express + pg, đã đơn giản hoá)
export async function createPayment(req: Request, res: Response) { // POST /v1/payments «createfn»
  const key = req.header("Idempotency-Key")!; «idem»
  const prev = await payments.findByIdemKey(key);             // đã thấy key này? «idem,prev»
  if (prev) return sameBody(prev, req.body) ? res.status(prev.code).json(prev.body) : res.sendStatus(409); «idem,prev»
  const p = await payments.insert({ idemKey: key, ...req.body, status: "CREATED" }); «idem,insert»
  // UNIQUE(idem_key): 2 request trùng chạy song song → 1 cái lỗi, đọc lại bản kia «idem»
  try {
    const r = await psp.authorize({ amount: p.amount, token: req.body.method }, «auth,authorize»
                                  { idempotencyKey: key, timeout: 10_000 }); «auth»
    const to = r.ok ? "AUTHORIZED" : "FAILED"; «authok»
    await transition(p, to); «authok»
    return res.status(201).json({ payment_id: p.id, status: to }); «authok»
  } catch (e) { «timeout»
    if (!isTimeout(e)) throw e; «timeout»
    await transition(p, "PENDING");                           // KHÔNG biết PSP đã giữ tiền chưa «timeout»
    statusChecker.schedule(p.id, { after: "30s" });           // hỏi lại bằng CÙNG key «timeout»
    return res.status(202).json({ payment_id: p.id, status: "PENDING" }); «timeout»
  }
}
// SAI: thử lại bằng key MỚI → PSP coi là giao dịch mới → giữ tiền 2 lần «wrong»
//   await psp.authorize(body, { idempotencyKey: randomUUID() }); «wrong»

async function checkPending(id: string) {                     // worker, backoff 30s, 2m, 10m… «check»
  const p = await payments.get(id); «check»
  const r = await psp.authorize(p.body, { idempotencyKey: p.idemKey }); // PSP trả lại kết quả cũ «check»
  await transition(p, r.ok ? "AUTHORIZED" : "FAILED"); «check»
}

async function transition(p: Payment, to: Status, db: Queryable = pool) { // máy trạng thái «transition»
  if (!ALLOWED[p.status].includes(to)) throw new Error(p.status + " → " + to); «transition»
  const changed = await db.query("UPDATE payments SET status=$1, version=version+1 " + «transition»
                 "WHERE id=$2 AND status=$3", [to, p.id, p.status]);  // CAS «transition»
  if (changed.rowCount !== 1) throw new Error("payment changed: reload before retry"); «transition»
}
const ALLOWED = { CREATED: ["AUTHORIZED", "FAILED", "PENDING"],
                  PENDING: ["AUTHORIZED", "FAILED"], AUTHORIZED: ["CAPTURED", "VOIDED"] };

async function capture(p: Payment) { «capture»
  await psp.capture(p.pspRef, { idempotencyKey: p.idemKey + ":capture" }); «capture»
  const tx = await pool.connect(); «tx»
  try {
    await tx.query("BEGIN");                                  // MỘT transaction «tx»
    await transition(p, "CAPTURED", tx); «tx»
    await tx.query("INSERT INTO ledger_entries(txn_id, account, debit, credit) VALUES " + // sổ kép: Nợ = Có «tx»
      "($1,'psp_receivable',$2,0), ($1,'merchant_payable',0,$2-$3), ($1,'revenue_fee',0,$3)", [p.id, p.amount, fee(p)]); «tx»
    await tx.query("INSERT INTO outbox(topic, payload) VALUES ('payment.captured', $1)", [{ orderId: p.orderId }]); «tx,outbox»
    await tx.query("COMMIT"); «tx»
  } catch (e) { await tx.query("ROLLBACK"); throw e; } finally { tx.release(); }
}

export async function onWebhook(req: Request, res: Response) { // POST /webhooks/psp «webhook»
  if (!verifyHmac(req.rawBody, req.header("PSP-Signature"))) return res.sendStatus(401); «webhook»
  const ev = JSON.parse(req.rawBody.toString()); // có thể trùng, trễ, sai thứ tự «webhook»
  await pool.query("INSERT INTO payment_webhook_inbox(event_id,payload) VALUES ($1,$2) ON CONFLICT DO NOTHING", [ev.id, ev]); «webhook»
  res.sendStatus(200); // lỗi DB phải trả 5xx; worker dùng chung transaction ledger/outbox «webhook»
}

// recon.ts (mỗi đêm): so báo cáo quyết toán của PSP với dữ liệu của mình «reconhead,recon»
for (const row of await psp.settlementReport(yesterday())) {  // psp_ref, amount, fee «recon»
  const p = await payments.findByPspRef(row.pspRef); «reconfind»
  if (!p) exceptions.add("orphan", row);                      // PSP trừ tiền, mình không có «reconcheck»
  else if (p.status !== "CAPTURED" || p.amount !== row.amount) exceptions.add("mismatch", row); «reconcheck»
  else await ledger.settle(p, row.fee);                       // tiền về ngân hàng «settle»
}
`,
  },
  java: {
    file: 'PaymentService.java',
    source: `// PaymentService.java: payment service (Spring Boot + JdbcTemplate, đã đơn giản hoá)
@PostMapping("/v1/payments")
ResponseEntity<?> createPayment(@RequestHeader("Idempotency-Key") String key, @RequestBody PayReq req) { «createfn,idem»
  Optional<Payment> prev = payments.findByIdemKey(key);          // đã thấy key này? «idem,prev»
  if (prev.isPresent()) return sameBody(prev.get(), req) ? prev.get().response() : ResponseEntity.status(409).build(); «idem,prev»
  Payment p = payments.insert(key, req, "CREATED"); «idem,insert»
  // UNIQUE(idem_key): 2 request trùng chạy song song → 1 cái lỗi, đọc lại bản kia «idem»
  try {
    AuthResult r = psp.authorize(new AuthReq(p.amount(), req.method()), «auth,authorize»
        RequestOptions.idempotencyKey(key).timeout(Duration.ofSeconds(10))); «auth»
    String to = r.ok() ? "AUTHORIZED" : "FAILED"; «authok»
    transition(p, to); «authok»
    return ResponseEntity.status(201).body(Map.of("payment_id", p.id(), "status", to)); «authok»
  } catch (PspTimeoutException e) {                               // chỉ bắt timeout «timeout»
    transition(p, "PENDING");                                     // KHÔNG biết PSP đã giữ tiền chưa «timeout»
    statusChecker.schedule(p.id(), Duration.ofSeconds(30));       // hỏi lại bằng CÙNG key «timeout»
    return ResponseEntity.status(202).body(Map.of("payment_id", p.id(), "status", "PENDING")); «timeout»
  }
}
// SAI: thử lại bằng key MỚI → PSP coi là giao dịch mới → giữ tiền 2 lần «wrong»
//   psp.authorize(req, RequestOptions.idempotencyKey(UUID.randomUUID().toString())); «wrong»

void checkPending(long id) {                                     // worker, backoff 30s, 2m, 10m… «check»
  Payment p = payments.get(id); «check»
  AuthResult r = psp.authorize(p.authReq(), RequestOptions.idempotencyKey(p.idemKey())); // PSP trả lại kết quả cũ «check»
  transition(p, r.ok() ? "AUTHORIZED" : "FAILED"); «check»
}

void transition(Payment p, String to) {                          // máy trạng thái «transition»
  if (!ALLOWED.get(p.status()).contains(to)) throw new IllegalStateException(p.status() + " → " + to); «transition»
  int changed = jdbc.update("UPDATE payments SET status=?, version=version+1 " + «transition»
              "WHERE id=? AND status=?", to, p.id(), p.status());  // CAS «transition»
  if (changed != 1) throw new IllegalStateException("payment changed: reload before retry"); «transition»
}
static final Map<String, List<String>> ALLOWED = Map.of("CREATED", List.of("AUTHORIZED", "FAILED", "PENDING"),
    "PENDING", List.of("AUTHORIZED", "FAILED"), "AUTHORIZED", List.of("CAPTURED", "VOIDED"));

void capture(Payment p) { «capture»
  psp.capture(p.pspRef(), RequestOptions.idempotencyKey(p.idemKey() + ":capture")); «capture»
  txTemplate.executeWithoutResult(status -> {                    // MỘT transaction «tx»
    transition(p, "CAPTURED"); «tx»
    long fee = fee(p); «tx»
    jdbc.batchUpdate("INSERT INTO ledger_entries(txn_id, account, debit, credit) VALUES (?, ?, ?, ?)", List.of( // sổ kép: Nợ = Có «tx»
        new Object[] { p.id(), "psp_receivable", p.amount(), 0 }, «tx»
        new Object[] { p.id(), "merchant_payable", 0, p.amount() - fee }, «tx»
        new Object[] { p.id(), "revenue_fee", 0, fee })); «tx»
    jdbc.update("INSERT INTO outbox(topic, payload) VALUES ('payment.captured', ?::jsonb)", toJson(p.orderId())); «tx,outbox»
  }); «tx»
}

@PostMapping("/webhooks/psp") «webhook»
ResponseEntity<Void> onWebhook(@RequestBody byte[] raw, @RequestHeader("PSP-Signature") String sig) throws IOException { «webhook»
  if (!verifyHmac(raw, sig)) return ResponseEntity.status(401).build(); «webhook»
  PspEvent ev = json.readValue(raw, PspEvent.class);              // có thể trùng, trễ, sai thứ tự «webhook»
  jdbc.update("INSERT INTO payment_webhook_inbox(event_id,payload) VALUES (?,?::jsonb) ON CONFLICT DO NOTHING", ev.id(), new String(raw, StandardCharsets.UTF_8)); «webhook»
  return ResponseEntity.ok().build(); // DB lỗi → 5xx; worker xử lý cùng transaction ledger/outbox «webhook»
}

// Recon (mỗi đêm): so báo cáo quyết toán của PSP với dữ liệu của mình «reconhead,recon»
@Scheduled(cron = "0 0 2 * * *") «recon»
void reconcile() {
  for (SettlementRow row : psp.settlementReport(LocalDate.now().minusDays(1))) { // psp_ref, amount, fee «recon»
    Payment p = payments.findByPspRef(row.pspRef()).orElse(null); «reconfind»
    if (p == null) exceptions.add("orphan", row);                // PSP trừ tiền, mình không có «reconcheck»
    else if (!p.status().equals("CAPTURED") || p.amount() != row.amount()) exceptions.add("mismatch", row); «reconcheck»
    else ledger.settle(p, row.fee());                            // tiền về ngân hàng «settle»
  }
}
`,
  },
  csharp: {
    file: 'Payments.cs',
    source: `// Payments.cs: payment service (ASP.NET Core minimal API + Npgsql/Dapper, đã đơn giản hoá)
app.MapPost("/v1/payments", async ([FromHeader(Name = "Idempotency-Key")] string key, PayReq req) => «createfn,idem»
{
    var prev = await payments.FindByIdemKeyAsync(key);           // đã thấy key này? «idem,prev»
    if (prev is not null) return SameBody(prev, req) ? prev.Response : Results.Conflict(); «idem,prev»
    var p = await payments.InsertAsync(key, req, "CREATED"); «idem,insert»
    // UNIQUE(idem_key): 2 request trùng chạy song song → 1 cái lỗi, đọc lại bản kia «idem»
    try
    {
        var r = await psp.AuthorizeAsync(new(p.Amount, req.Method), «auth,authorize»
            new() { IdempotencyKey = key, Timeout = TimeSpan.FromSeconds(10) }); «auth»
        var to = r.Ok ? "AUTHORIZED" : "FAILED"; «authok»
        await TransitionAsync(p, to); «authok»
        return Results.Json(new { payment_id = p.Id, status = to }, statusCode: 201); «authok»
    }
    catch (TimeoutException)                                      // chỉ bắt timeout «timeout»
    {
        await TransitionAsync(p, "PENDING");                      // KHÔNG biết PSP đã giữ tiền chưa «timeout»
        statusChecker.Schedule(p.Id, after: TimeSpan.FromSeconds(30)); // hỏi lại bằng CÙNG key «timeout»
        return Results.Json(new { payment_id = p.Id, status = "PENDING" }, statusCode: 202); «timeout»
    }
});
// SAI: thử lại bằng key MỚI → PSP coi là giao dịch mới → giữ tiền 2 lần «wrong»
//   await psp.AuthorizeAsync(req, new() { IdempotencyKey = Guid.NewGuid().ToString() }); «wrong»

async Task CheckPendingAsync(long id)                             // worker, backoff 30s, 2m, 10m… «check»
{
    var p = await payments.GetAsync(id); «check»
    var r = await psp.AuthorizeAsync(p.AuthReq, new() { IdempotencyKey = p.IdemKey }); // PSP trả lại kết quả cũ «check»
    await TransitionAsync(p, r.Ok ? "AUTHORIZED" : "FAILED"); «check»
}

async Task TransitionAsync(Payment p, string to, IDbTransaction? tx = null) // máy trạng thái «transition»
{
    if (!Allowed[p.Status].Contains(to)) throw new InvalidOperationException($"{p.Status} → {to}"); «transition»
    var changed = await db.ExecuteAsync("UPDATE payments SET status=@to, version=version+1 " + «transition»
                          "WHERE id=@Id AND status=@Status", new { to, p.Id, p.Status }, tx); // CAS «transition»
    if (changed != 1) throw new InvalidOperationException("payment changed: reload before retry"); «transition»
}
var Allowed = new Dictionary<string, string[]> { ["CREATED"] = ["AUTHORIZED", "FAILED", "PENDING"],
    ["PENDING"] = ["AUTHORIZED", "FAILED"], ["AUTHORIZED"] = ["CAPTURED", "VOIDED"] };

async Task CaptureAsync(Payment p) «capture»
{
    await psp.CaptureAsync(p.PspRef, new() { IdempotencyKey = p.IdemKey + ":capture" }); «capture»
    await using var tx = await db.BeginTransactionAsync();        // MỘT transaction «tx»
    await TransitionAsync(p, "CAPTURED", tx); «tx»
    var fee = Fee(p); «tx»
    await db.ExecuteAsync("INSERT INTO ledger_entries(txn_id, account, debit, credit) VALUES " + // sổ kép: Nợ = Có «tx»
        "(@Id,'psp_receivable',@Amount,0), (@Id,'merchant_payable',0,@Amount-@fee), (@Id,'revenue_fee',0,@fee)", new { p.Id, p.Amount, fee }, tx); «tx»
    await db.ExecuteAsync("INSERT INTO outbox(topic, payload) VALUES ('payment.captured', @payload::jsonb)", «tx,outbox»
        new { payload = JsonSerializer.Serialize(new { p.OrderId }) }, tx); «tx,outbox»
    await tx.CommitAsync(); «tx»
}

app.MapPost("/webhooks/psp", async (HttpRequest req) => «webhook»
{
    var raw = await new StreamReader(req.Body).ReadToEndAsync(); «webhook»
    if (!VerifyHmac(raw, req.Headers["PSP-Signature"])) return Results.Unauthorized(); «webhook»
    var ev = JsonSerializer.Deserialize<PspEvent>(raw)!;          // có thể trùng, trễ, sai thứ tự «webhook»
    await db.ExecuteAsync("INSERT INTO payment_webhook_inbox(event_id,payload) VALUES (@Id,@raw::jsonb) ON CONFLICT DO NOTHING", new { ev.Id, raw }); «webhook»
    return Results.Ok(); // DB lỗi → 5xx; worker dùng chung transaction ledger/outbox «webhook»
});

// Recon (job mỗi đêm): so báo cáo quyết toán của PSP với dữ liệu của mình «reconhead,recon»
foreach (var row in await psp.SettlementReportAsync(Yesterday())) // psp_ref, amount, fee «recon»
{
    var p = await payments.FindByPspRefAsync(row.PspRef); «reconfind»
    if (p is null) exceptions.Add("orphan", row);                // PSP trừ tiền, mình không có «reconcheck»
    else if (p.Status != "CAPTURED" || p.Amount != row.Amount) exceptions.Add("mismatch", row); «reconcheck»
    else await ledger.SettleAsync(p, row.Fee);                   // tiền về ngân hàng «settle»
}
`,
  },
  rust: {
    file: 'payment.rs',
    source: `// payment.rs: payment service (axum + sqlx, đã đơn giản hoá)
async fn create_payment(State(s): State<Svc>, headers: HeaderMap, Json(req): Json<PayReq>) -> Response { «createfn»
    let key = headers["idempotency-key"].to_str().unwrap().to_owned(); «idem»
    if let Some(prev) = s.payments.find_by_idem_key(&key).await { // đã thấy key này? «idem,prev»
        return if same_body(&prev, &req) { prev.response() } else { StatusCode::CONFLICT.into_response() }; «idem,prev»
    }
    let p = s.payments.insert(&key, &req, "CREATED").await.unwrap(); «idem,insert»
    // UNIQUE(idem_key): 2 request trùng chạy song song → 1 cái lỗi, đọc lại bản kia «idem»
    let opts = AuthOpts { idempotency_key: key.clone(), timeout: Duration::from_secs(10) }; «auth»
    match s.psp.authorize(AuthReq { amount: p.amount, token: req.method }, opts).await { «auth,authorize»
        Ok(r) => {
            let to = if r.ok { "AUTHORIZED" } else { "FAILED" }; «authok»
            transition(&s.db, &p, to).await.unwrap(); «authok»
            (StatusCode::CREATED, Json(json!({ "payment_id": p.id, "status": to }))).into_response() «authok»
        }
        Err(e) if e.is_timeout() => { «timeout»
            transition(&s.db, &p, "PENDING").await.unwrap();      // KHÔNG biết PSP đã giữ tiền chưa «timeout»
            s.checker.schedule(p.id, Duration::from_secs(30));    // hỏi lại bằng CÙNG key «timeout»
            (StatusCode::ACCEPTED, Json(json!({ "payment_id": p.id, "status": "PENDING" }))).into_response() «timeout»
        }
        Err(e) => (StatusCode::BAD_GATEWAY, e.to_string()).into_response(),
    }
}
// SAI: thử lại bằng key MỚI → PSP coi là giao dịch mới → giữ tiền 2 lần «wrong»
//   s.psp.authorize(req, AuthOpts::key(&Uuid::new_v4().to_string())).await «wrong»

async fn check_pending(s: &Svc, id: i64) -> anyhow::Result<()> { // worker, backoff 30s, 2m, 10m… «check»
    let p = s.payments.get(id).await?; «check»
    let r = s.psp.authorize(p.auth_req(), AuthOpts::key(&p.idem_key)).await?; // PSP trả lại kết quả cũ «check»
    transition(&s.db, &p, if r.ok { "AUTHORIZED" } else { "FAILED" }).await «check»
}

async fn transition<'e>(db: impl PgExecutor<'e>, p: &Payment, to: &str) -> anyhow::Result<()> { // máy trạng thái «transition»
    anyhow::ensure!(allowed(&p.status).contains(&to), "{} → {}", p.status, to); «transition»
    let changed = sqlx::query("UPDATE payments SET status=$1, version=version+1 WHERE id=$2 AND status=$3") «transition»
        .bind(to).bind(p.id).bind(&p.status).execute(db).await?; // CAS «transition»
    anyhow::ensure!(changed.rows_affected() == 1, "payment changed: reload before retry"); «transition»
    Ok(())
}
fn allowed(s: &str) -> &'static [&'static str] {
    match s { "CREATED" => &["AUTHORIZED", "FAILED", "PENDING"], "PENDING" => &["AUTHORIZED", "FAILED"],
              "AUTHORIZED" => &["CAPTURED", "VOIDED"], _ => &[] }
}

async fn capture(s: &Svc, p: &Payment) -> anyhow::Result<()> { «capture»
    s.psp.capture(&p.psp_ref, AuthOpts::key(&format!("{}:capture", p.idem_key))).await?; «capture»
    let mut tx = s.db.begin().await?;                             // MỘT transaction «tx»
    transition(&mut *tx, p, "CAPTURED").await?; «tx»
    let fee = fee(p); «tx»
    sqlx::query(concat!("INSERT INTO ledger_entries(txn_id, account, debit, credit) VALUES ", // sổ kép: Nợ = Có «tx»
        "($1,'psp_receivable',$2,0), ($1,'merchant_payable',0,$2-$3), ($1,'revenue_fee',0,$3)")) «tx»
        .bind(p.id).bind(p.amount).bind(fee).execute(&mut *tx).await?; «tx»
    sqlx::query("INSERT INTO outbox(topic, payload) VALUES ('payment.captured', $1)") «tx,outbox»
        .bind(json!({ "order_id": p.order_id })).execute(&mut *tx).await?; «tx,outbox»
    tx.commit().await?; «tx»
    Ok(())
}

async fn on_webhook(State(s): State<Svc>, headers: HeaderMap, raw: Bytes) -> StatusCode { // POST /webhooks/psp «webhook»
    if !verify_hmac(&raw, &headers["psp-signature"]) { return StatusCode::UNAUTHORIZED; } «webhook»
    let Ok(ev) = serde_json::from_slice::<PspEvent>(&raw) else { return StatusCode::BAD_REQUEST; }; «webhook»
    let stored = sqlx::query("INSERT INTO payment_webhook_inbox(event_id,payload) VALUES ($1,$2) ON CONFLICT DO NOTHING") «webhook»
        .bind(&ev.id).bind(serde_json::to_value(&ev).unwrap()).execute(&s.db).await; «webhook»
    if stored.is_err() { return StatusCode::SERVICE_UNAVAILABLE; } «webhook»
    StatusCode::OK // đã ghi bền; worker dùng chung transaction ledger/outbox «webhook»
}

// recon (cron mỗi đêm): so báo cáo quyết toán của PSP với dữ liệu của mình «reconhead,recon»
for row in s.psp.settlement_report(yesterday()).await? {          // psp_ref, amount, fee «recon»
    match s.payments.find_by_psp_ref(&row.psp_ref).await { «reconfind»
        None => s.exceptions.add("orphan", &row),                 // PSP trừ tiền, mình không có «reconcheck»
        Some(p) if p.status != "CAPTURED" || p.amount != row.amount => s.exceptions.add("mismatch", &row), «reconcheck»
        Some(p) => s.ledger.settle(&p, row.fee).await?,           // tiền về ngân hàng «settle»
    }
}
`,
  },
};

const SRC: Record<string, string> = { 'api.txt': API_TXT };

/** Tìm số dòng theo nội dung. 'a..b' = khoảng từ dòng chứa a tới dòng chứa b. */
function at(file: string, ...needles: string[]): string {
  const lines = SRC[file].split('\n');
  const find = (n: string, from = 0) => {
    const i = lines.findIndex((l, k) => k >= from && l.includes(n));
    if (i < 0) throw new Error(`${file}: không thấy "${n}"`);
    return i + 1;
  };
  const parts = needles.map((n) => {
    if (!n.includes('..')) return String(find(n));
    const [a, b] = n.split('..');
    const x = find(a);
    return `${x}-${find(b, x - 1)}`;
  });
  return `${file}:${parts.join(',')}`;
}

/* ---------------- Số liệu (tính thật) ---------------- */

const E = (() => {
  const perDay = 2e6;
  const avg = perDay / 86400;
  const peak = avg * 20;
  const rowsYear = perDay * 365 * 6;
  const ledgerYear = rowsYear * 200;
  const gmv = perDay * 450_000;
  const unknown = perDay * 0.001;
  const atRisk = unknown * 450_000;
  return { avg, peak, rowsYear, ledgerYear, gmv, unknown, atRisk };
})();
const vnd = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

const EST_ROWS = [
  { what: 'TPS', calc: '2 triệu đơn / 86 400 s', val: `≈ ${Math.round(E.avg)}/s, đỉnh ~${Math.round(E.peak)}/s`, so: 'Không lớn: một cụm SQL chịu được. Cái khó là ĐÚNG, không phải nhanh' },
  { what: 'Lời gọi PSP', calc: '2 lời gọi / đơn (authorize + capture)', val: `≈ ${Math.round(E.peak * 2)}/s lúc đỉnh`, so: 'PSP chậm 1–3 s: gọi bất đồng bộ, timeout rõ ràng, pool kết nối riêng' },
  { what: 'Sổ cái', calc: '2 triệu × 365 × 6 bút toán × 200 B', val: `≈ ${(E.rowsYear / 1e9).toFixed(1)} tỉ dòng, ${(E.ledgerYear / 1e12).toFixed(1)} TB/năm`, so: 'Append-only, partition theo tháng, thời hạn lưu là yêu cầu riêng cần xác định' },
  { what: 'Dòng tiền', calc: '2 triệu × 450.000 VND', val: `≈ ${Math.round(E.gmv / 1e9)} tỉ VND/ngày`, so: 'Sai 0.01% = 90 triệu/ngày: phải đối soát tới từng đồng' },
  { what: 'Giao dịch treo', calc: '0.1% lần authorize timeout', val: `≈ ${vnd(E.unknown)} giao dịch/ngày`, so: 'Không thể xử lý tay: cần worker hỏi lại + job đối soát tự động' },
  { what: 'Tiền chưa rõ', calc: `${vnd(E.unknown)} × 450.000`, val: `≈ ${Math.round(E.atRisk / 1e6)} triệu VND/ngày`, so: 'Mỗi đồng phải về đúng trạng thái trong vòng 24 h' },
];

const AMT = 1_250_000;
const FEE = 31_250; // phí sàn 2.5%
const PSP_FEE = 18_750; // phí PSP 1.5%

/* ---------------- Mô hình ---------------- */

type Node = 'client' | 'order' | 'pay' | 'psp' | 'db' | 'ledger' | 'recon';
type PState = 'CREATED' | 'PENDING' | 'AUTHORIZED' | 'CAPTURED' | 'FAILED';

interface Stat {
  text: string;
  tone: Tone;
}
interface Entry {
  txn: string;
  acc: string;
  d: number;
  c: number;
}

interface S {
  phase: number;
  view: 'req' | 'est' | 'api' | 'arch';
  req: number;
  est: number;
  apiHl: 'api' | 'data' | 'ledger';
  shown: Node[];
  hl: Node[];
  pkt: null | { key: string; at: Node; layers: PacketLayer[]; caption?: string };
  pay: Stat[];
  psp: Stat[];
  client: Stat[];
  order: string;
  row: null | { status: PState; ref: string; ver: number };
  idemHits: number;
  ledger: Entry[];
  ledgerHl: number;
  cur: PState | '';
  visited: PState[];
  charges: number;
  recon: Stat[];
  status: Stat;
}

const PHASES = ['Yêu cầu', 'Ước lượng', 'API & dữ liệu', 'Kiến trúc', 'Thanh toán', 'Capture', 'Đối soát', 'Scale'];

function build(inputs: Record<string, unknown>) {
  const timeout = inputs.timeout === true;

  const r = recorder<S>({
    phase: 0,
    view: 'req',
    req: 0,
    est: 0,
    apiHl: 'api',
    shown: [],
    hl: [],
    pkt: null,
    pay: [],
    psp: [],
    client: [],
    order: '—',
    row: null,
    idemHits: 0,
    ledger: [],
    ledgerHl: -1,
    cur: '',
    visited: [],
    charges: 0,
    recon: [],
    status: { text: 'Bắt đầu: tiền là thứ không được sai, kể cả khi mạng sai', tone: 'muted' },
  });
  const s = r.state;
  const go = (at: Node, key: string, layers: PacketLayer[], caption?: string) => {
    s.pkt = { key, at, layers, caption };
  };
  const st = (text: string, tone: Tone = 'muted') => {
    s.status = { text, tone };
  };
  const to = (x: PState, ref?: string) => {
    s.cur = x;
    if (!s.visited.includes(x)) s.visited.push(x);
    if (s.row) {
      s.row.status = x;
      s.row.ver += 1;
      if (ref) s.row.ref = ref;
    }
  };

  /* ================= 1. Yêu cầu ================= */
  r.step({
    title: 'Đề bài: hệ thống thanh toán cho sàn thương mại điện tử',
    note: (
      <>
        <p>
          <i>"Thiết kế hệ thống nhận thanh toán thẻ/ví cho một sàn TMĐT, đi qua cổng thanh toán (PSP) bên ngoài."</i> Khác hẳn mọi bài trước:
          ở đây <b>đúng quan trọng hơn nhanh</b>. Feed chậm 1 giây không ai kiện; trừ tiền hai lần thì có.
        </p>
        <p>
          Bạn đang xem với PSP {timeout ? <b>bị timeout ở lần gọi đầu</b> : <b>trả lời bình thường</b>}. Đổi trong Inputs.
        </p>
      </>
    ),
    log: log.app('đề bài: payment system'),
  });

  r.step(
    {
      title: 'Yêu cầu chức năng',
      note: (
        <>
          <p>
            Khách thanh toán đơn hàng bằng thẻ/ví qua PSP (Stripe, Adyen, VNPay…). Hai bước: <b>authorize</b> (giữ tiền trên thẻ) rồi{' '}
            <b>capture</b> (trừ thật khi đơn được xác nhận). Ghi nhận mọi đồng tiền vào <b>sổ cái</b>, nhận kết quả bất đồng bộ qua webhook, đối
            soát với báo cáo của PSP, hoàn tiền.
          </p>
          <p>
            Ngoài phạm vi: tự xây PSP, chống gian lận (fraud scoring), chuyển đổi ngoại tệ, chi trả cho người bán (payout).
          </p>
        </>
      ),
      log: log.app('chức năng: authorize, capture, ledger, webhook, recon, refund'),
    },
    () => {
      s.req = 1;
    },
  );

  r.step(
    {
      title: 'Yêu cầu phi chức năng: không bao giờ trừ hai lần',
      note: (
        <>
          <p>
            <b>Không trừ tiền hai lần</b>, <b>không mất dấu đồng nào</b> (mọi đồng đều có bút toán), và khi không chắc chắn thì{' '}
            <b>dừng lại hỏi</b> chứ không đoán. Trong CAP, ở phần lõi ta chọn nhất quán thay vì sẵn sàng: thà báo "đang xử lý" còn hơn báo sai.
          </p>
          <p>
            Thêm: lưu lịch sử để kiểm toán, không bao giờ chạm vào số thẻ (dùng token của PSP, giảm phạm vi PCI DSS). Độ trễ vài giây chấp nhận
            được.
          </p>
        </>
      ),
      log: log.app('phi chức năng: exactly-once về tiền, audit, PCI'),
    },
    () => {
      s.req = 2;
      st('Đúng > nhanh. Không chắc → không đoán', 'app');
    },
  );

  /* ================= 2. Ước lượng ================= */
  r.step(
    {
      title: `Ước lượng: chỉ ~${Math.round(E.avg)} giao dịch/s`,
      note: (
        <>
          <p>
            2 triệu đơn/ngày là ~{Math.round(E.avg)}/s, flash sale gấp 20 lần ~{Math.round(E.peak)}/s. So với feed hay rate limiter thì rất nhỏ:
            một cụm PostgreSQL có transaction là đủ. <b>Không cần NoSQL hay sharding vội</b>; cần ACID.
          </p>
          <p>
            Điều đáng lo là PSP: mỗi lời gọi mất 1–3 giây và thỉnh thoảng không trả lời. Thiết kế xoay quanh chuyện đó.
          </p>
        </>
      ),
      code: 'estimate:@tps',
      log: log.app(`tps ≈ ${Math.round(E.avg)}, đỉnh ≈ ${Math.round(E.peak)}`),
    },
    () => {
      s.phase = 1;
      s.view = 'est';
      s.est = 2;
    },
  );

  r.step(
    {
      title: 'Ước lượng: sổ cái lớn dần mãi',
      note: (
        <p>
          Mỗi đơn sinh ~6 bút toán (3 khi capture, 3 khi tiền về): ~{(E.rowsYear / 1e9).toFixed(1)} tỉ dòng, ~
          {(E.ledgerYear / 1e12).toFixed(1)} TB mỗi năm, và luật kế toán bắt giữ nhiều năm. Sổ cái chỉ thêm, không sửa: partition theo tháng,
          tháng cũ chuyển sang lưu trữ rẻ nhưng vẫn truy vấn được.
        </p>
      ),
      code: 'estimate:@ledger',
      log: log.app(`ledger ≈ ${(E.ledgerYear / 1e12).toFixed(1)} TB/năm`),
    },
    () => {
      s.est = 3;
    },
  );

  r.step(
    {
      title: `Ước lượng: ~${vnd(E.unknown)} giao dịch "treo" mỗi ngày`,
      note: (
        <>
          <p>
            Nếu chỉ 0.1% lần authorize không có trả lời, mỗi ngày có ~{vnd(E.unknown)} giao dịch mà ta <b>không biết</b> khách đã bị trừ tiền
            hay chưa, tương đương ~{Math.round(E.atRisk / 1e6)} triệu VND. Con số này quá lớn để xử lý tay.
          </p>
          <p>Kết luận: cần cơ chế tự động đưa mọi giao dịch về trạng thái chắc chắn: hỏi lại PSP, nhận webhook, và đối soát hằng đêm.</p>
        </>
      ),
      code: 'estimate:@risk',
      log: log.warn(`unknown ≈ ${vnd(E.unknown)}/ngày ≈ ${Math.round(E.atRisk / 1e6)} triệu VND`),
    },
    () => {
      s.est = 6;
      st('Cái khó là trạng thái "không biết", không phải tải', 'app');
    },
  );

  /* ================= 3. API & dữ liệu ================= */
  r.step(
    {
      title: 'API: Idempotency-Key ngay từ đầu',
      note: (
        <>
          <p>
            <code>POST /v1/payments</code> bắt buộc có <code>Idempotency-Key</code>. Key được sinh <b>một lần cho mỗi lần thử thanh toán</b>{' '}
            (vd <code>ord_8812:pay:1</code>) và lưu cùng đơn hàng, nên mọi lần gửi lại (bấm đúp, app retry, gateway retry) đều mang cùng key.
            Xem bài <a href="#/lesson/idempotency-key">Idempotency key</a>.
          </p>
          <p>
            Hai mã trả về đáng chú ý: <code>202 PENDING</code> nghĩa là "chưa biết kết quả, hãy hỏi lại", và <code>409</code> khi cùng key mà
            body khác (dấu hiệu bug ở client).
          </p>
        </>
      ),
      code: at('api.txt', 'POST /v1/payments..POST /webhooks/psp'),
      log: log.app('POST /v1/payments + Idempotency-Key'),
    },
    () => {
      s.phase = 2;
      s.view = 'api';
      s.apiHl = 'api';
    },
  );

  r.step(
    {
      title: 'Dữ liệu: payments và máy trạng thái',
      note: (
        <>
          <p>
            Bảng <code>payments</code> có <code>idem_key UNIQUE</code>: hai request trùng chạy song song thì DB chỉ cho một cái INSERT thành
            công. Cột <code>status</code> chỉ đổi theo các mũi tên của máy trạng thái, bằng <code>UPDATE … WHERE status = &lt;cũ&gt;</code>{' '}
            (compare-and-set): hai tiến trình cùng đổi thì chỉ một cái thắng. Phải kiểm số dòng cập nhật bằng 1; 0 dòng phải dừng và đọc lại, không tiếp tục ghi ledger/outbox.
          </p>
          <p>
            Tiền lưu bằng <b>số nguyên</b> theo đơn vị nhỏ nhất (VND, hoặc cent), không bao giờ dùng float. Mỗi lần đổi trạng thái ghi thêm một
            dòng <code>payment_events</code> để kiểm toán.
          </p>
        </>
      ),
      code: at('api.txt', 'payments(id PK..payment_events'),
      log: log.app('payments(idem_key UNIQUE, status, version)'),
    },
    () => {
      s.apiHl = 'data';
    },
  );

  r.step(
    {
      title: 'Sổ kép: mỗi giao dịch Nợ = Có',
      note: (
        <>
          <p>
            Sổ cái theo <b>kế toán kép</b>: mỗi giao dịch gồm nhiều bút toán, tổng bên Nợ luôn bằng tổng bên Có. Tiền không tự sinh ra hay mất
            đi, nó chỉ chuyển giữa các tài khoản. Nếu một ngày tổng hai bên lệch nhau, ta biết ngay có bug.
          </p>
          <p>
            Sổ cái <b>chỉ INSERT</b>. Sai thì ghi bút toán đảo ngược (reversal), không bao giờ UPDATE hay DELETE: lịch sử là bằng chứng.
          </p>
        </>
      ),
      code: at('api.txt', 'ledger_entries..SUM(debit)'),
      log: log.app('ledger: append-only, SUM(debit) = SUM(credit)'),
    },
    () => {
      s.apiHl = 'ledger';
      st('Ba lớp an toàn: khoá idempotency, máy trạng thái, sổ kép', 'app');
    },
  );

  /* ================= 4. Kiến trúc ================= */
  r.step(
    {
      title: 'Kiến trúc: client → order service → payment service',
      note: (
        <p>
          Order service lo giỏ hàng và đơn; payment service lo tiền và là nơi <b>duy nhất</b> nói chuyện với PSP. Tách ra để phần đụng tới
          tiền nhỏ, được review kỹ, deploy cẩn thận, và có quyền truy cập hạn chế.
        </p>
      ),
      code: 'payment:@createfn',
      log: log.app('+ client, order service, payment service'),
    },
    () => {
      s.phase = 3;
      s.view = 'arch';
      s.shown = ['client', 'order', 'pay'];
      s.hl = ['client', 'order', 'pay'];
      st('Payment service: nơi duy nhất chạm vào tiền');
    },
  );

  r.step(
    {
      title: 'Thêm payments DB (SQL, ACID)',
      note: (
        <p>
          Một DB quan hệ với transaction thật (PostgreSQL/MySQL), có replica đồng bộ để không mất dữ liệu khi primary chết. Với ~
          {Math.round(E.peak)} giao dịch/s, không cần sharding. Đây là chỗ chọn <b>nhất quán</b>: nếu DB không ghi được, ta từ chối thanh toán
          chứ không "ghi sau".
        </p>
      ),
      code: 'payment:@insert',
      log: log.app('+ payments DB (SQL, sync replica)'),
    },
    () => {
      s.shown.push('db');
      s.hl = ['pay', 'db'];
    },
  );

  r.step(
    {
      title: 'Thêm PSP: bên ngoài, chậm, đôi khi im lặng',
      note: (
        <>
          <p>
            PSP nói chuyện với ngân hàng và tổ chức thẻ. Thẻ được nhập trên form/SDK của PSP, ta chỉ nhận về <b>token</b>{' '}
            (<code>tok_visa_4242</code>), nên hệ thống không bao giờ thấy số thẻ.
          </p>
          <p>
            PSP trả lời theo hai đường: <b>đồng bộ</b> (response của lời gọi API) và <b>bất đồng bộ</b> (webhook, mũi tên cong). Cả hai đường
            đều có thể chậm, trùng, hoặc mất.
          </p>
        </>
      ),
      code: 'payment:@authorize',
      log: log.app('+ PSP (API + webhook)'),
    },
    () => {
      s.shown.push('psp');
      s.hl = ['pay', 'psp'];
    },
  );

  r.step(
    {
      title: 'Thêm sổ cái và job đối soát',
      note: (
        <>
          <p>
            <code>ledger_entries</code> ở ngay trong payments DB để ghi <b>cùng một transaction</b> với việc đổi trạng thái. Job đối soát chạy
            hằng đêm: tải báo cáo quyết toán của PSP và so từng dòng với dữ liệu của mình.
          </p>
          <p className="muted">
            Bảng bên phải là máy trạng thái của một payment. Ô dưới cùng đếm số lần khách bị giữ/trừ tiền: mục tiêu là con số đó luôn bằng 1.
          </p>
        </>
      ),
      code: 'payment:@reconhead',
      log: log.app('+ ledger, reconciliation job'),
    },
    () => {
      s.shown.push('ledger', 'recon');
      s.hl = ['ledger', 'recon'];
      st('Đủ thành phần. Chạy thử một lần thanh toán', 'ok');
    },
  );

  /* ================= 5. Thanh toán ================= */
  r.step(
    {
      title: 'Khách bấm "Thanh toán" 1.250.000đ',
      note: (
        <p>
          Order service tạo đơn #8812 (chờ thanh toán) và sinh khoá <code>ord_8812:pay:1</code>, lưu ngay vào đơn. Từ giờ, bất kỳ ai gửi lại
          yêu cầu thanh toán cho lần thử này đều dùng đúng khoá đó. Khoá được sinh <b>trước</b> lời gọi đầu tiên, không phải lúc retry.
        </p>
      ),
      code: at('api.txt', 'Idempotency-Key: ord_8812'),
      log: log.net('POST /checkout order=8812 amount=1.250.000'),
    },
    () => {
      s.phase = 4;
      s.hl = ['client', 'order'];
      s.order = 'chờ trả tiền';
      s.client = [{ text: 'bấm Thanh toán', tone: 'app' }];
      go('order', 'p', [{ text: 'POST', tone: 'app' }, { text: '/checkout', tone: 'net' }], '1.250.000đ');
      st('Luồng chính: authorize', 'app');
    },
  );

  r.step(
    {
      title: 'Ghi payment CREATED trước khi gọi PSP',
      note: (
        <>
          <p>
            Payment service kiểm tra khoá (chưa thấy), rồi INSERT <code>pay_501</code> với trạng thái <b>CREATED</b>. Ghi <b>trước</b> khi gọi
            PSP: nếu service chết ngay sau khi PSP đã giữ tiền, ta vẫn còn một dòng để lần theo. Gọi PSP trước rồi mới ghi thì có thể có tiền bị
            giữ mà không ai biết.
          </p>
        </>
      ),
      code: 'payment:@idem',
      log: log.app('INSERT payments(pay_501, idem=ord_8812:pay:1, CREATED)'),
    },
    () => {
      s.hl = ['order', 'pay', 'db'];
      s.row = { status: 'CREATED', ref: '—', ver: 1 };
      s.cur = 'CREATED';
      s.visited = ['CREATED'];
      s.pay = [{ text: 'idem key: mới', tone: 'app' }];
      go('db', 'p', [{ text: 'INSERT', tone: 'kernel' }, { text: 'CREATED', tone: 'app' }], 'pay_501');
    },
  );

  r.step(
    {
      title: 'Gọi PSP authorize, mang theo cùng khoá',
      note: (
        <>
          <p>
            Payment service gọi <code>authorize</code> với header <code>Idempotency-Key: ord_8812:pay:1</code>. PSP nghiêm túc đều hỗ trợ
            header này: họ nhớ khoá trong một thời gian (thường 24 h) và trả lại <b>đúng kết quả cũ</b> nếu thấy lại khoá.
          </p>
          <p>
            Đây là ý "idempotency <b>từ đầu tới cuối</b>": client → payment service → PSP đều dùng chung một khoá, nên lặp lại ở bất kỳ chặng
            nào cũng không sinh ra giao dịch mới.
          </p>
        </>
      ),
      code: 'payment:@auth',
      log: log.net('PSP POST /authorize Idempotency-Key: ord_8812:pay:1'),
    },
    () => {
      s.hl = ['pay', 'psp'];
      s.psp = [{ text: 'giữ 1.250.000đ', tone: 'kernel' }];
      s.charges = 1;
      go('psp', 'p', [{ text: 'authorize', tone: 'dns' }, { text: 'ord_8812:pay:1', tone: 'app' }]);
    },
  );

  if (!timeout) {
    r.step(
      {
        title: 'PSP trả authorized: CREATED → AUTHORIZED',
        note: (
          <p>
            Sau ~1.5 s PSP trả <code>{'{ ok, id: "ch_501" }'}</code>. Payment service chuyển trạng thái bằng{' '}
            <code>UPDATE … WHERE id = 'pay_501' AND status = 'CREATED'</code> và lưu <code>psp_ref = ch_501</code>. Client nhận{' '}
            <code>201 AUTHORIZED</code>. Tiền mới được <b>giữ</b> trên thẻ, chưa chuyển đi.
          </p>
        ),
        code: 'payment:@authok,@transition',
        log: log.ok('authorize ok ch_501 → AUTHORIZED'),
      },
      () => {
        s.hl = ['psp', 'pay', 'db', 'client'];
        to('AUTHORIZED', 'ch_501');
        s.pay = [{ text: 'PSP: ok ch_501', tone: 'ok' }];
        s.client = [{ text: '201 AUTHORIZED', tone: 'ok' }];
        go('pay', 'p', [{ text: '200', tone: 'ok' }, { text: 'ch_501', tone: 'app' }], '~1.5 s');
        st('Authorize xong: tiền đang được giữ', 'ok');
      },
    );
  } else {
    r.step(
      {
        title: 'PSP im lặng: timeout sau 10 giây',
        note: (
          <>
            <p>
              10 giây trôi qua, không có response. Có thể request chưa tới PSP; có thể PSP đã giữ tiền nhưng response bị mất trên đường về; có
              thể PSP vẫn đang xử lý. <b>Ta không biết</b>, và đó là trạng thái nguy hiểm nhất trong hệ thống thanh toán.
            </p>
            <p>
              Payment service ghi <b>PENDING</b> (không phải FAILED: báo thất bại trong khi tiền đã bị giữ còn tệ hơn), trả{' '}
              <code>202 PENDING</code>, và hẹn worker hỏi lại sau 30 giây.
            </p>
          </>
        ),
        code: 'payment:@timeout',
        log: log.warn('PSP timeout 10s → PENDING (không rõ đã giữ tiền chưa)'),
      },
      () => {
        s.hl = ['pay', 'psp', 'db', 'client'];
        to('PENDING');
        s.pay = [
          { text: 'PSP: timeout 10 s ✗', tone: 'danger' },
          { text: 'hẹn kiểm tra sau 30 s', tone: 'kernel' },
        ];
        s.psp = [
          { text: 'giữ 1.250.000đ', tone: 'kernel' },
          { text: 'response bị mất', tone: 'danger' },
        ];
        s.client = [{ text: '202 đang xử lý…', tone: 'kernel' }];
        go('pay', 'p', [{ text: '???', tone: 'danger' }, { text: 'timeout', tone: 'danger' }], 'response bị mất');
        st('Không biết = không được đoán. Ghi PENDING', 'danger');
      },
    );

    r.step(
      {
        title: 'Sai lầm chết người: thử lại bằng khoá mới',
        note: (
          <>
            <p>
              Phản xạ tự nhiên là "lỗi thì gọi lại". Nhưng nếu gọi lại với khoá <b>mới</b> (một UUID mới), PSP thấy một giao dịch hoàn
              toàn mới và giữ tiền <b>lần thứ hai</b>. Khách thấy hai dòng trừ tiền trên app ngân hàng.
            </p>
            <p>
              Cũng sai: đánh dấu FAILED rồi để khách bấm thanh toán lại với lần thử mới. Lần thử cũ có thể đã thành công. Quy tắc:{' '}
              <b>timeout không phải là thất bại</b>.
            </p>
          </>
        ),
        code: 'payment:@wrong',
        log: log.warn('KHÔNG: authorize với key mới → giữ tiền 2 lần'),
      },
      () => {
        s.hl = ['pay', 'psp'];
        s.pkt = null;
        s.psp = [
          { text: 'giữ 1.250.000đ', tone: 'kernel' },
          { text: 'key mới → giữ lần 2 ✗', tone: 'danger' },
        ];
        st('Timeout ≠ thất bại. Retry phải dùng CÙNG khoá', 'danger');
      },
    );

    r.step(
      {
        title: 'Worker hỏi lại PSP bằng cùng khoá: đã authorized',
        note: (
          <>
            <p>
              30 giây sau, worker gọi lại <code>authorize</code> với <b>cùng</b> khoá <code>ord_8812:pay:1</code>. PSP nhận ra khoá, không giữ
              tiền thêm, trả lại kết quả của lần đầu: <code>ok, ch_501</code>. Hoá ra lần đầu đã thành công, chỉ response bị mất.
            </p>
            <p>
              PENDING → AUTHORIZED. Nếu PSP chưa từng thấy khoá thì lần gọi này chính là lần authorize đầu tiên: cũng an toàn. Nếu PSP vẫn không
              trả lời, worker thử lại theo backoff (30 s, 2 phút, 10 phút…), và đối soát đêm là lưới an toàn cuối cùng.
            </p>
          </>
        ),
        code: 'payment:@check',
        log: log.ok('retry cùng key → PSP trả kết quả cũ ch_501 → AUTHORIZED'),
      },
      () => {
        s.hl = ['pay', 'psp', 'db'];
        to('AUTHORIZED', 'ch_501');
        s.pay = [{ text: 'retry cùng key → ch_501', tone: 'ok' }];
        s.psp = [
          { text: 'giữ 1.250.000đ', tone: 'kernel' },
          { text: 'thấy lại key → kết quả cũ', tone: 'ok' },
        ];
        go('pay', 'p', [{ text: '200', tone: 'ok' }, { text: 'ch_501 (cũ)', tone: 'app' }]);
        st('Cùng khoá → PSP trả kết quả cũ, không giữ tiền thêm', 'ok');
      },
    );
  }

  r.step(
    {
      title: timeout ? 'Khách sốt ruột bấm lại "Thanh toán"' : 'Khách bấm đúp "Thanh toán"',
      note: (
        <>
          <p>
            {timeout
              ? 'Màn hình quay "đang xử lý" lâu quá, khách bấm lại.'
              : 'Mạng chập chờn, khách bấm hai lần liên tiếp (hoặc app tự retry).'}{' '}
            Request mới mang <b>cùng khoá</b> <code>ord_8812:pay:1</code>. Payment service tìm thấy khoá, so body (giống hệt), trả lại response
            đã lưu. <b>Không gọi PSP.</b>
          </p>
          <p className="muted">
            Nếu hai request tới cùng lúc và cả hai cùng không thấy khoá, ràng buộc <code>UNIQUE(idem_key)</code> làm một INSERT thất bại; request
            đó đọc lại dòng của request kia. Không cần lock phân tán.
          </p>
        </>
      ),
      code: 'payment:@prev',
      log: log.ok('idempotency hit: trả response cũ, không gọi PSP'),
    },
    () => {
      s.hl = ['client', 'order', 'pay', 'db'];
      s.idemHits = 1;
      s.client = [
        { text: 'bấm lần 2', tone: 'app' },
        { text: '→ AUTHORIZED (cũ)', tone: 'ok' },
      ];
      s.pay = [{ text: 'idem key: đã có → trả lại', tone: 'ok' }];
      s.psp = [{ text: 'giữ 1.250.000đ', tone: 'kernel' }];
      go('pay', 'p2', [{ text: 'POST', tone: 'app' }, { text: 'ord_8812:pay:1', tone: 'ok' }], 'khoá đã thấy');
      st('Bấm bao nhiêu lần cũng chỉ một giao dịch', 'ok');
    },
  );

  /* ================= 6. Capture ================= */
  r.step(
    {
      title: 'Shop xác nhận đơn: capture',
      note: (
        <>
          <p>
            Hàng còn, shop xác nhận. Payment service gọi <code>capture(ch_501)</code> với khoá riêng <code>ord_8812:pay:1:capture</code>: mỗi{' '}
            <b>thao tác</b> có khoá của nó, nhưng suy ra được từ khoá gốc nên retry vẫn trùng khoá.
          </p>
          <p className="muted">
            Tách authorize/capture để không trừ tiền cho đơn hết hàng: nếu shop huỷ, ta <b>void</b> lệnh giữ tiền thay vì hoàn tiền (rẻ hơn,
            nhanh hơn với khách). Hàng số (vé, nạp tiền) thường capture ngay.
          </p>
        </>
      ),
      code: 'payment:@capture',
      log: log.net('PSP POST /capture ch_501 key=ord_8812:pay:1:capture'),
    },
    () => {
      s.phase = 5;
      s.hl = ['order', 'pay', 'psp'];
      s.client = [];
      s.pay = [{ text: 'capture ch_501', tone: 'app' }];
      s.psp = [{ text: 'trừ 1.250.000đ', tone: 'ok' }];
      go('psp', 'p3', [{ text: 'capture', tone: 'dns' }, { text: 'ch_501', tone: 'app' }]);
      st('Capture: tiền thật sự rời thẻ của khách', 'app');
    },
  );

  r.step(
    {
      title: 'Một transaction: CAPTURED + bút toán + outbox',
      note: (
        <>
          <p>
            Trong <b>một</b> transaction: đổi AUTHORIZED → CAPTURED, ghi 3 bút toán, và ghi một dòng outbox. Nợ{' '}
            <code>psp_receivable</code> {vnd(AMT)} (PSP đang nợ ta khoản này); Có <code>merchant_payable</code> {vnd(AMT - FEE)} (ta nợ người
            bán); Có <code>revenue_fee</code> {vnd(FEE)} (phí sàn 2.5%). Tổng Nợ = tổng Có = {vnd(AMT)}.
          </p>
          <p>
            Hoặc cả ba cùng có, hoặc không có gì: không bao giờ có payment CAPTURED mà thiếu bút toán. Dòng outbox được relay gửi đi sau (bài{' '}
            <a href="#/lesson/transactional-outbox">Transactional outbox</a>).
          </p>
        </>
      ),
      code: 'payment:@tx',
      log: [log.ok('CAPTURED · ledger +3 dòng · outbox +1'), log.app(`Nợ ${vnd(AMT)} = Có ${vnd(AMT - FEE)} + ${vnd(FEE)}`)],
    },
    () => {
      s.hl = ['pay', 'db', 'ledger'];
      to('CAPTURED');
      s.ledger = [
        { txn: 'cap', acc: 'psp_receivable', d: AMT, c: 0 },
        { txn: 'cap', acc: 'merchant_payable', d: 0, c: AMT - FEE },
        { txn: 'cap', acc: 'revenue_fee', d: 0, c: FEE },
      ];
      s.ledgerHl = 0;
      s.pay = [{ text: 'tx: status+ledger+outbox', tone: 'ok' }];
      go('ledger', 'p3', [{ text: 'INSERT ×3', tone: 'kernel' }, { text: 'Nợ = Có', tone: 'ok' }]);
      st('Trạng thái và sổ cái đổi cùng nhau, nguyên tử', 'ok');
    },
  );

  r.step(
    {
      title: 'Outbox → order service: đơn #8812 đã thanh toán',
      note: (
        <p>
          Relay đọc outbox, đẩy <code>payment.captured</code> sang order service (qua Kafka). Order service xử lý idempotent theo{' '}
          <code>payment_id</code> (nhận trùng thì bỏ qua) và chuyển đơn sang "đã thanh toán", kích hoạt giao hàng và thông báo cho khách (bài{' '}
          <a href="#/lesson/notification-system">Hệ thống thông báo</a>).
        </p>
      ),
      code: 'payment:@outbox',
      log: log.ok('event payment.captured → order 8812 = PAID'),
    },
    () => {
      s.hl = ['pay', 'order'];
      s.ledgerHl = -1;
      s.order = 'đã trả ✓';
      go('order', 'p4', [{ text: 'event', tone: 'dns' }, { text: 'payment.captured', tone: 'ok' }]);
    },
  );

  r.step(
    {
      title: 'Webhook từ PSP tới muộn: kiểm chữ ký, rồi bỏ qua',
      note: (
        <>
          <p>
            PSP gửi webhook <code>charge.captured ch_501</code>. Việc đầu tiên: <b>kiểm chữ ký HMAC</b> trên raw body, nếu không ai cũng có thể
            POST "đã thanh toán" vào endpoint của bạn. Sau đó tra payment: đã CAPTURED rồi, nên không làm gì, trả <code>200</code>.
          </p>
          <p>
            Webhook có thể tới trước response, sau response, trùng nhiều lần, hoặc sai thứ tự (captured tới trước authorized). Xử lý phải dựa
            trên máy trạng thái chứ không dựa trên thứ tự tới (bài <a href="#/lesson/webhooks">Webhooks</a>).
          </p>
        </>
      ),
      code: 'payment:@webhook',
      log: log.ok('webhook ch_501 captured: HMAC ✓, đã CAPTURED → no-op, 200'),
    },
    () => {
      s.hl = ['psp', 'pay'];
      s.pay = [{ text: 'webhook: HMAC ✓, no-op', tone: 'ok' }];
      go('pay', 'wh', [{ text: 'webhook', tone: 'dns' }, { text: 'captured', tone: 'ok' }], 'trùng, tới muộn');
      st('Webhook trùng → bỏ qua; chỉ máy trạng thái quyết định', 'ok');
    },
  );

  /* ================= 7. Đối soát ================= */
  r.step(
    {
      title: 'Nửa đêm: job đối soát tải báo cáo quyết toán',
      note: (
        <>
          <p>
            Mỗi ngày PSP xuất <b>báo cáo quyết toán</b> (settlement report): danh sách mọi giao dịch họ đã trừ tiền, số tiền, phí, và khoản sẽ
            chuyển vào tài khoản ngân hàng của ta. Đây là "sự thật" từ phía bên kia.
          </p>
          <p>
            Webhook và retry xử lý 99.9% trường hợp; đối soát là lưới an toàn cho phần còn lại: webhook bị mất, bug trong code, sự cố giữa
            chừng.
          </p>
        </>
      ),
      code: 'payment:@recon',
      log: log.net('GET settlement_2024-12-12.csv (3 dòng)'),
    },
    () => {
      s.phase = 6;
      s.hl = ['psp', 'recon'];
      s.pay = [];
      s.psp = [{ text: 'báo cáo: 3 giao dịch', tone: 'dns' }];
      go('recon', 'rc', [{ text: 'CSV', tone: 'dns' }, { text: 'settlement', tone: 'app' }]);
      st('Đối soát: so dữ liệu của mình với sự thật của PSP', 'app');
    },
  );

  r.step(
    {
      title: 'So khớp từng dòng: 2 khớp, 1 "mồ côi"',
      note: (
        <>
          <p>
            <code>ch_501</code> (đơn #8812) và <code>ch_377</code> khớp cả trạng thái lẫn số tiền. Nhưng <code>ch_9</code> 350.000đ có trong
            báo cáo mà <b>không có payment nào</b> của ta trỏ tới: PSP đã trừ tiền một khách mà hệ thống không ghi nhận (vd một lần thử từ tuần
            trước bị treo, worker hết lượt hỏi lại do bug).
          </p>
          <p>
            Các loại lệch hay gặp: mồ côi (PSP có, ta không), thiếu (ta CAPTURED, PSP không có), lệch số tiền, lệch trạng thái. Mỗi loại có quy
            trình xử lý riêng.
          </p>
        </>
      ),
      code: 'payment:@reconfind,@reconcheck',
      log: [log.ok('ch_501 ✓ · ch_377 ✓'), log.warn('ch_9 350.000đ: orphan → exception')],
    },
    () => {
      s.hl = ['recon', 'db'];
      s.recon = [
        { text: 'ch_501 ✓ khớp', tone: 'ok' },
        { text: 'ch_377 ✓ khớp', tone: 'ok' },
        { text: 'ch_9 ✗ mồ côi', tone: 'danger' },
      ];
      go('db', 'rc', [{ text: 'tra', tone: 'kernel' }, { text: 'psp_ref', tone: 'app' }]);
      st('Phát hiện 1 giao dịch PSP đã trừ tiền mà ta không biết', 'danger');
    },
  );

  r.step(
    {
      title: 'Ghi bút toán quyết toán, đẩy ngoại lệ đi xử lý',
      note: (
        <>
          <p>
            Với dòng khớp: tiền về ngân hàng, ghi bút toán quyết toán. Nợ <code>bank_cash</code> {vnd(AMT - PSP_FEE)}, Nợ{' '}
            <code>psp_fee</code> {vnd(PSP_FEE)} (phí PSP 1.5%), Có <code>psp_receivable</code> {vnd(AMT)}. Khoản PSP nợ ta về 0: sổ cái cân.
          </p>
          <p>
            Với <code>ch_9</code>: tạo ngoại lệ. Quy tắc tự động có thể hoàn tiền ngay cho khách (vì không có đơn nào tương ứng), hoặc chuyển
            cho đội vận hành xem xét. Mục tiêu: mọi ngoại lệ được đóng trong 24–48 h, và số ngoại lệ mỗi ngày là một metric được cảnh báo.
          </p>
        </>
      ),
      code: 'payment:@settle',
      log: [log.ok(`settle pay_501: bank_cash +${vnd(AMT - PSP_FEE)}, fee ${vnd(PSP_FEE)}`), log.warn('exception ch_9 → auto-refund / review')],
    },
    () => {
      s.hl = ['recon', 'ledger'];
      s.ledger.push(
        { txn: 'stl', acc: 'bank_cash', d: AMT - PSP_FEE, c: 0 },
        { txn: 'stl', acc: 'psp_fee', d: PSP_FEE, c: 0 },
        { txn: 'stl', acc: 'psp_receivable', d: 0, c: AMT },
      );
      s.ledgerHl = 3;
      s.recon = [
        { text: 'ch_501 ✓ ghi sổ', tone: 'ok' },
        { text: 'ch_377 ✓ ghi sổ', tone: 'ok' },
        { text: 'ch_9 → hoàn tiền', tone: 'kernel' },
      ];
      go('ledger', 'rc', [{ text: 'INSERT ×3', tone: 'kernel' }, { text: 'settle', tone: 'ok' }]);
      st('Sổ cái cân, ngoại lệ có chủ', 'ok');
    },
  );

  /* ================= 8. Scale ================= */
  r.step(
    {
      title: 'Đi sâu: điểm nghẽn và rủi ro',
      note: (
        <ul>
          <li>
            <b>PSP sập</b>: một PSP là một điểm chết. Dùng 2 PSP và định tuyến theo sức khoẻ (circuit breaker), nhưng mỗi lần thử phải gắn chặt
            với một PSP: không bao giờ "thử PSP A, timeout, chuyển sang PSP B" cho cùng lần thử, vì A có thể đã trừ tiền.
          </li>
          <li>
            <b>Hot account</b>: mọi giao dịch đều ghi vào <code>revenue_fee</code>. Nếu sổ cái giữ số dư bằng UPDATE một dòng, dòng đó thành
            điểm tranh chấp lock. Chỉ INSERT bút toán, tính số dư bằng tổng hợp định kỳ hoặc chia tài khoản thành nhiều "bucket".
          </li>
          <li>
            <b>Exactly-once không có thật</b> trên mạng: ta có at-least-once + idempotency ở mọi tầng (client, service, PSP, consumer).
          </li>
          <li>
            <b>Hoàn tiền</b> là một payment ngược chiều với khoá riêng và bút toán đảo, không phải xoá payment cũ.
          </li>
        </ul>
      ),
      log: log.app('deep dive: multi-PSP, hot account, refund'),
    },
    () => {
      s.phase = 7;
      s.pkt = null;
      s.hl = ['psp', 'ledger'];
      st('Mỗi rủi ro một cơ chế: đó là cách nói chuyện của senior', 'app');
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Yêu cầu (không trừ hai lần, mọi đồng có sổ) → ước lượng (~{Math.round(E.avg)} TPS nhỏ, nhưng ~{vnd(E.unknown)} giao dịch treo/ngày)
            → API có Idempotency-Key, payments với máy trạng thái, sổ kép → ghi CREATED trước khi gọi PSP → authorize → capture + bút toán +
            outbox trong một transaction → webhook idempotent → đối soát hằng đêm.
          </p>
          <p>
            Bạn đã xem PSP {timeout ? 'bị timeout: PENDING, rồi hỏi lại bằng cùng khoá' : 'trả lời bình thường'}. Khách bị trừ tiền đúng{' '}
            <b>1 lần</b>. Đổi Inputs để so sánh.
          </p>
        </>
      ),
      log: log.ok('thiết kế xong: payment system'),
    },
    () => {
      s.hl = [];
      st(`Đang xem: PSP ${timeout ? 'timeout' : 'bình thường'}. Khách bị trừ đúng 1 lần`, 'ok');
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const G: Record<Node, [number, number, number, number]> = {
  client: [15, 60, 115, 85],
  order: [15, 165, 115, 80],
  pay: [150, 60, 185, 180],
  psp: [355, 60, 145, 180],
  recon: [520, 60, 120, 180],
  db: [150, 260, 185, 200],
  ledger: [350, 260, 290, 200],
};
const AT: Record<Node, [number, number]> = {
  client: [72, 128],
  order: [72, 228],
  pay: [242, 222],
  psp: [427, 222],
  recon: [580, 222],
  db: [242, 440],
  ledger: [495, 440],
};
const WIRES: [Node, Node, [number, number], [number, number], number, Tone][] = [
  ['client', 'order', [72, 145], [72, 165], 0, 'app'],
  ['order', 'pay', [130, 205], [150, 205], 0, 'app'],
  ['pay', 'psp', [335, 100], [355, 100], 0, 'dns'],
  ['pay', 'db', [242, 240], [242, 260], 0, 'kernel'],
  ['pay', 'ledger', [320, 240], [370, 260], 0, 'kernel'],
  ['recon', 'psp', [520, 110], [500, 110], 0, 'dns'],
  ['recon', 'ledger', [580, 240], [580, 260], 0, 'kernel'],
];

function clampX(x: number, layers: PacketLayer[], caption?: string) {
  const w = Math.max(
    layers.reduce((a, l) => a + textWidth(typeof l === 'string' ? l : l.text) + 12, 0) + 6,
    caption ? textWidth(caption) + 12 : 0,
  );
  return Math.min(Math.max(x, w / 2 + 6), 954 - w / 2);
}

function PhaseBar({ phase }: { phase: number }) {
  return (
    <Html x={10} y={6} w={940} h={36}>
      <div style={{ display: 'flex', gap: 5, alignItems: 'center', whiteSpace: 'nowrap' }}>
        {PHASES.map((ph, i) => {
          const done = i < phase;
          const now = i === phase;
          return (
            <span
              key={ph}
              style={{
                padding: '2px 9px',
                borderRadius: 999,
                fontSize: 13.5,
                border: `1.5px solid ${now ? 'var(--c-dns)' : done ? 'var(--c-ok)' : 'var(--line-2)'}`,
                background: now ? 'var(--c-dns)' : 'transparent',
                color: now ? 'var(--bg)' : done ? 'var(--c-ok)' : 'var(--muted)',
              }}
            >
              {done ? '✓ ' : ''}
              {i + 1}. {ph}
            </span>
          );
        })}
      </div>
    </Html>
  );
}

const card = (tone: Tone, on = true): CSSProperties => ({
  border: `${on ? 2 : 1.5}px solid var(--c-${tone})`,
  borderRadius: 12,
  padding: '6px 12px',
  background: 'var(--panel)',
  opacity: on ? 1 : 0.35,
});
const mono: CSSProperties = { fontFamily: 'var(--mono)', fontSize: 11.5 };

function ReqView({ req }: { req: number }) {
  const ul: CSSProperties = { margin: '4px 0 0', paddingLeft: 18 };
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gap: 10 }}>
        <div style={card('dns')}>
          <b>Đề bài:</b> "Thiết kế hệ thống thanh toán cho một sàn TMĐT: khách trả bằng thẻ/ví qua cổng thanh toán (PSP) bên ngoài. Không bao
          giờ được trừ tiền hai lần."
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 0.8fr', gap: 10 }}>
          <div style={card('app', req >= 1)}>
            <b>Chức năng</b>
            <ul style={ul}>
              <li>Authorize (giữ tiền) → capture (trừ)</li>
              <li>Void / hoàn tiền</li>
              <li>Nhận kết quả qua webhook</li>
              <li>Sổ cái cho mọi đồng tiền</li>
              <li>Đối soát với báo cáo PSP</li>
            </ul>
          </div>
          <div style={card('kernel', req >= 2)}>
            <b>Phi chức năng</b>
            <ul style={ul}>
              <li>Không bao giờ trừ hai lần</li>
              <li>Không mất dấu đồng nào</li>
              <li>Không chắc → PENDING, không đoán</li>
              <li>Lịch sử kiểm toán, không xoá</li>
              <li>Không chạm số thẻ (PCI DSS)</li>
            </ul>
          </div>
          <div style={card('muted', req >= 1)}>
            <b>Ngoài phạm vi</b>
            <ul style={ul}>
              <li>Tự xây PSP / kết nối ngân hàng</li>
              <li>Chấm điểm gian lận</li>
              <li>Đổi ngoại tệ, payout</li>
            </ul>
          </div>
        </div>
        <div style={{ ...card('ok', req >= 2), fontSize: 14 }}>
          <b>Câu hỏi nên hỏi lại:</b> bao nhiêu đơn/ngày, đỉnh flash sale? tách authorize/capture hay trừ ngay? dùng mấy PSP? PSP có hỗ trợ
          idempotency key và báo cáo quyết toán không? ai xử lý ngoại lệ đối soát?
        </div>
      </div>
    </Html>
  );
}

function EstView({ n }: { n: number }) {
  const th: CSSProperties = { textAlign: 'left', padding: '4px 8px', color: 'var(--muted)', fontWeight: 400 };
  const td: CSSProperties = { padding: '5px 8px', borderTop: '1px solid var(--line-2)', verticalAlign: 'top' };
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ ...card('dns'), padding: '6px 10px' }}>
        <div style={{ marginBottom: 4 }}>
          <b>Giả định:</b> 2 triệu đơn trả online/ngày · đơn trung bình 450.000đ · đỉnh = 20 × trung bình · 0.1% lần authorize timeout
        </div>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
          <thead>
            <tr>
              <th style={{ ...th, width: 115 }}>Đại lượng</th>
              <th style={{ ...th, width: 245 }}>Phép tính</th>
              <th style={{ ...th, width: 215 }}>Kết quả</th>
              <th style={th}>→ Hệ quả thiết kế</th>
            </tr>
          </thead>
          <tbody>
            {EST_ROWS.map((row, i) => (
              <tr
                key={row.what}
                style={{
                  opacity: i < n ? 1 : 0.15,
                  background: i >= (n === 6 ? 4 : n - 1) && i < n ? 'color-mix(in srgb, var(--c-dns) 14%, transparent)' : undefined,
                }}
              >
                <td style={td}>{row.what}</td>
                <td style={{ ...td, fontFamily: 'var(--mono)', fontSize: 12 }}>{row.calc}</td>
                <td style={{ ...td, fontWeight: 700 }}>{row.val}</td>
                <td style={td}>{row.so}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Html>
  );
}

function ApiView({ hl }: { hl: 'api' | 'data' | 'ledger' }) {
  const m = (method: string, tone: Tone) => (
    <span style={{ fontFamily: 'var(--mono)', fontSize: 11.5, padding: '0 6px', borderRadius: 5, background: `var(--c-${tone})`, color: 'var(--bg)', marginRight: 6 }}>
      {method}
    </span>
  );
  const row: CSSProperties = { ...mono, margin: '2px 0 0 10px' };
  const td: CSSProperties = { padding: '1px 6px', fontFamily: 'var(--mono)', fontSize: 11.5 };
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <div style={card('app', hl === 'api')}>
          <b>API</b>
          <div style={{ marginTop: 6 }}>
            {m('POST', 'app')}
            <span style={mono}>/v1/payments</span>
          </div>
          <div style={{ ...row, color: 'var(--c-dns)' }}>Idempotency-Key: ord_8812:pay:1</div>
          <div style={{ ...row, color: 'var(--muted)' }}>{'{ order_id, amount: 1250000, currency, method: tok_… }'}</div>
          <div style={row}>→ 201 AUTHORIZED · 202 PENDING (chưa rõ)</div>
          <div style={{ ...row, color: 'var(--c-danger)', marginBottom: 8 }}>409 khoá trùng, body khác · 402 bị từ chối</div>
          <div>
            {m('POST', 'app')}
            <span style={mono}>/v1/payments/{'{id}'}/capture</span>
          </div>
          <div style={{ marginTop: 4 }}>
            {m('GET', 'ok')}
            <span style={mono}>/v1/payments/{'{id}'}</span> <i style={{ color: 'var(--muted)' }}>(hỏi lại khi 202)</i>
          </div>
          <div style={{ marginTop: 4 }}>
            {m('POST', 'dns')}
            <span style={mono}>/webhooks/psp</span> <i style={{ color: 'var(--muted)' }}>(chữ ký HMAC)</i>
          </div>
          <div style={{ marginTop: 10, fontSize: 14, color: 'var(--muted)' }}>
            Khoá sinh một lần cho mỗi lần thử, lưu cùng đơn hàng; mọi retry dùng lại đúng khoá đó.
          </div>
        </div>
        <div style={{ display: 'grid', gap: 10 }}>
          <div style={card('kernel', hl === 'data')}>
            <b>payments</b> <span style={{ color: 'var(--muted)' }}>+ máy trạng thái</span>
            <div style={{ ...mono, marginTop: 4, lineHeight: 1.5 }}>
              id · order_id · <b>idem_key UNIQUE</b> · amount BIGINT
              <br />
              status · psp_ref · version · created_at
            </div>
            <div style={{ ...mono, marginTop: 4, color: 'var(--c-dns)' }}>CREATED → AUTHORIZED → CAPTURED</div>
            <div style={{ ...mono, color: 'var(--c-dns)' }}>CREATED → PENDING → AUTHORIZED | FAILED</div>
            <div style={{ fontSize: 13.5, marginTop: 4, color: 'var(--muted)' }}>UPDATE … WHERE status = &lt;cũ&gt; (compare-and-set)</div>
          </div>
          <div style={card('ok', hl === 'ledger')}>
            <b>ledger_entries</b> <span style={{ color: 'var(--muted)' }}>(chỉ INSERT)</span>
            <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 4 }}>
              <thead>
                <tr style={{ color: 'var(--muted)' }}>
                  <td style={td}>tài khoản</td>
                  <td style={{ ...td, textAlign: 'right' }}>Nợ</td>
                  <td style={{ ...td, textAlign: 'right' }}>Có</td>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td style={td}>psp_receivable</td>
                  <td style={{ ...td, textAlign: 'right' }}>{vnd(AMT)}</td>
                  <td style={td} />
                </tr>
                <tr>
                  <td style={td}>merchant_payable</td>
                  <td style={td} />
                  <td style={{ ...td, textAlign: 'right' }}>{vnd(AMT - FEE)}</td>
                </tr>
                <tr>
                  <td style={td}>revenue_fee</td>
                  <td style={td} />
                  <td style={{ ...td, textAlign: 'right' }}>{vnd(FEE)}</td>
                </tr>
                <tr style={{ borderTop: '1px solid var(--line-2)', fontWeight: 700 }}>
                  <td style={td}>tổng</td>
                  <td style={{ ...td, textAlign: 'right' }}>{vnd(AMT)}</td>
                  <td style={{ ...td, textAlign: 'right' }}>{vnd(AMT)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </Html>
  );
}

/* --- Máy trạng thái --- */
const SM: Record<PState, [number, number]> = {
  CREATED: [662, 80],
  AUTHORIZED: [812, 80],
  PENDING: [662, 150],
  CAPTURED: [812, 150],
  FAILED: [662, 220],
};
const SM_W = 128;
const SM_H = 32;
const SM_EDGES: [PState, PState][] = [
  ['CREATED', 'AUTHORIZED'],
  ['AUTHORIZED', 'CAPTURED'],
  ['CREATED', 'PENDING'],
  ['PENDING', 'AUTHORIZED'],
  ['PENDING', 'FAILED'],
];

function StateMachine({ cur, visited }: { cur: PState | ''; visited: PState[] }) {
  const edgePts = (a: PState, b: PState): [[number, number], [number, number]] => {
    const [ax, ay] = SM[a];
    const [bx, by] = SM[b];
    if (ay === by) return [[ax + SM_W, ay + SM_H / 2], [bx, by + SM_H / 2]];
    if (ax === bx) return [[ax + SM_W / 2, ay + SM_H], [bx + SM_W / 2, by]];
    return [[ax + SM_W, ay + 6], [bx + 10, by + SM_H]];
  };
  return (
    <g>
      <text x={660} y={66} className="label" fontSize={14} style={{ fill: 'var(--muted)' }}>
        Máy trạng thái của pay_501
      </text>
      {SM_EDGES.map(([a, b]) => {
        const [f, t] = edgePts(a, b);
        const on = visited.includes(a) && visited.includes(b);
        return <Wire key={a + b} from={f} to={t} arrow="end" tone={on ? 'ok' : 'muted'} active={on} />;
      })}
      {(Object.keys(SM) as PState[]).map((p) => {
        const [x, y] = SM[p];
        const tone: Tone = p === cur ? (p === 'PENDING' || p === 'FAILED' ? 'danger' : 'dns') : visited.includes(p) ? 'ok' : 'muted';
        return <Box key={p} x={x} y={y} w={SM_W} h={SM_H} title={p} tone={tone} active={p === cur} dim={!visited.includes(p) && p !== cur} rx={8} />;
      })}
    </g>
  );
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const on = (n: Node) => s.shown.includes(n);
  const h = (n: Node) => s.hl.includes(n);
  const p = s.pkt;
  const box = (n: Node, title: string, sub: string, tone: Tone, children?: ReactNode, dashed?: boolean) => {
    if (!on(n)) return null;
    const [x, y, w, hh] = G[n];
    return (
      <Box key={n} x={x} y={y} w={w} h={hh} title={title} sub={sub} tone={tone} active={h(n)} dashed={dashed}>
        {children}
      </Box>
    );
  };
  const pills = (arr: Stat[], y0 = 50) => arr.map((pl, i) => <Pill key={i} x={10} y={y0 + i * 26} text={pl.text} tone={pl.tone} />);
  const sumD = s.ledger.reduce((a, e) => a + e.d, 0);
  const sumC = s.ledger.reduce((a, e) => a + e.c, 0);

  return (
    <Stage label="Thiết kế hệ thống thanh toán">
      <PhaseBar phase={s.phase} />
      {s.view === 'req' && <ReqView req={s.req} />}
      {s.view === 'est' && <EstView n={s.est} />}
      {s.view === 'api' && <ApiView hl={s.apiHl} />}
      {s.view === 'arch' && (
        <>
          {WIRES.map(([a, b, f, t, bend, tone]) =>
            on(a) && on(b) ? <Wire key={a + b} from={f} to={t} bend={bend} tone={tone} active={h(a) && h(b)} /> : null,
          )}
          {on('psp') && <Wire from={[355, 170]} to={[335, 170]} tone="dns" arrow="end" dashed active={h('psp') && h('pay')} />}
          {box('client', 'Khách', 'web / app', 'app', pills(s.client, 46))}
          {box('order', 'Order service', 'đơn #8812', 'app', s.order !== '—' ? <Pill x={10} y={48} text={s.order} tone={s.order === 'đã trả ✓' ? 'ok' : 'kernel'} /> : null)}
          {box('pay', 'Payment service', 'nơi duy nhất gọi PSP', 'app', pills(s.pay))}
          {box('psp', 'PSP', 'bên ngoài · API + webhook', 'dns', pills(s.psp), true)}
          {box(
            'recon',
            'Đối soát',
            'job hằng đêm',
            'dns',
            <Html x={6} y={46} w={108} h={74}>
              <div style={{ ...mono, fontSize: 10.5, lineHeight: 1.6 }}>
                {s.recon.length ? (
                  s.recon.map((x, i) => (
                    <div key={i} style={{ color: `var(--c-${x.tone})`, whiteSpace: 'nowrap' }}>
                      {x.text}
                    </div>
                  ))
                ) : (
                  <i style={{ color: 'var(--muted)' }}>(chưa chạy)</i>
                )}
              </div>
            </Html>,
          )}
          {box(
            'db',
            'Payments DB',
            'SQL · ACID · sync replica',
            'kernel',
            <Html x={8} y={46} w={169} h={148}>
              {s.row ? (
                <table style={{ width: '100%', borderCollapse: 'collapse', ...mono, whiteSpace: 'nowrap' }}>
                  <tbody>
                    {[
                      ['id', 'pay_501'],
                      ['idem', 'ord_8812:pay:1'],
                      ['status', s.row.status],
                      ['psp_ref', s.row.ref],
                      ['version', String(s.row.ver)],
                      ['idem hit', String(s.idemHits)],
                    ].map(([a, b]) => (
                      <tr key={a} style={{ borderTop: '1px solid color-mix(in srgb, var(--c-kernel) 30%, transparent)' }}>
                        <td style={{ padding: '2px 3px', color: 'var(--muted)' }}>{a}</td>
                        <td
                          style={{
                            padding: '2px 3px',
                            fontWeight: a === 'status' ? 700 : 400,
                            color: a === 'status' ? (b === 'PENDING' ? 'var(--c-danger)' : 'var(--c-ok)') : undefined,
                          }}
                        >
                          {b}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <i style={{ ...mono, color: 'var(--muted)' }}>(chưa có payment)</i>
              )}
            </Html>,
          )}
          {box(
            'ledger',
            'Sổ cái (ledger_entries)',
            'chỉ INSERT · cùng DB, cùng transaction',
            'ok',
            <Html x={8} y={46} w={274} h={148}>
              <table style={{ width: '100%', borderCollapse: 'collapse', ...mono, fontSize: 10.5, whiteSpace: 'nowrap' }}>
                <thead>
                  <tr style={{ color: 'var(--muted)' }}>
                    <td style={{ padding: '1px 3px' }}>txn</td>
                    <td style={{ padding: '1px 3px' }}>tài khoản</td>
                    <td style={{ padding: '1px 3px', textAlign: 'right' }}>Nợ</td>
                    <td style={{ padding: '1px 3px', textAlign: 'right' }}>Có</td>
                  </tr>
                </thead>
                <tbody>
                  {s.ledger.map((e, i) => (
                    <tr
                      key={i}
                      style={{
                        borderTop: '1px solid color-mix(in srgb, var(--c-ok) 30%, transparent)',
                        background: s.ledgerHl >= 0 && i >= s.ledgerHl && i < s.ledgerHl + 3 ? 'color-mix(in srgb, var(--c-ok) 18%, transparent)' : undefined,
                      }}
                    >
                      <td style={{ padding: '1px 3px' }}>{e.txn}</td>
                      <td style={{ padding: '1px 3px' }}>{e.acc}</td>
                      <td style={{ padding: '1px 3px', textAlign: 'right' }}>{e.d ? vnd(e.d) : ''}</td>
                      <td style={{ padding: '1px 3px', textAlign: 'right' }}>{e.c ? vnd(e.c) : ''}</td>
                    </tr>
                  ))}
                  {s.ledger.length > 0 && (
                    <tr style={{ borderTop: '1.5px solid var(--c-ok)', fontWeight: 700 }}>
                      <td style={{ padding: '1px 3px' }} />
                      <td style={{ padding: '1px 3px' }}>tổng</td>
                      <td style={{ padding: '1px 3px', textAlign: 'right' }}>{vnd(sumD)}</td>
                      <td style={{ padding: '1px 3px', textAlign: 'right' }}>{vnd(sumC)}</td>
                    </tr>
                  )}
                </tbody>
              </table>
              {s.ledger.length === 0 && <i style={{ ...mono, color: 'var(--muted)' }}>(chưa có bút toán)</i>}
            </Html>,
          )}
          <StateMachine cur={s.cur} visited={s.visited} />
          <Html x={655} y={266} w={290} h={194}>
            <div style={{ display: 'grid', gap: 8 }}>
              <MiniTable
                title="Khách bị giữ / trừ tiền"
                tone={s.charges > 1 ? 'danger' : 'ok'}
                head={[]}
                rows={[
                  ['số lần', String(s.charges)],
                  ['mục tiêu', '1'],
                ]}
              />
              <MiniTable
                title="Sổ cái"
                tone={sumD === sumC ? 'ok' : 'danger'}
                head={[]}
                rows={[[s.ledger.length ? (sumD === sumC ? `Nợ = Có = ${vnd(sumD)} ✓` : 'LỆCH ✗') : '(trống)']]}
              />
            </div>
          </Html>
          {p && <Packet key={p.key} x={clampX(AT[p.at][0], p.layers, p.caption)} y={AT[p.at][1]} layers={p.layers} caption={p.caption} />}
        </>
      )}
      <Html x={10} y={466} w={940} h={70}>
        <div
          style={{
            borderTop: '1.5px dashed var(--line-2)',
            paddingTop: 6,
            fontSize: 15,
            color: s.status.tone === 'muted' ? 'var(--text)' : `var(--c-${s.status.tone})`,
          }}
        >
          {s.status.text}
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>1. Làm rõ yêu cầu</h2>
      <p>
        Thanh toán là bài system design mà <b>tính đúng</b> quan trọng hơn mọi thứ khác. Tải thường không lớn; cái khó là mạng không đáng tin,
        PSP bên ngoài có thể im lặng, và mọi sai sót đều là tiền thật của người thật. Chốt với người phỏng vấn:
      </p>
      <ul>
        <li>
          <b>Chức năng</b>: authorize/capture qua PSP, void/hoàn tiền, webhook, sổ cái, đối soát.
        </li>
        <li>
          <b>Phi chức năng</b>: không trừ hai lần; không mất dấu đồng nào; không chắc thì không đoán (PENDING); lịch sử bất biến; không chạm số
          thẻ.
        </li>
        <li>
          <b>Ngoài phạm vi</b>: tự xây PSP, chống gian lận, ngoại tệ, payout cho người bán.
        </li>
      </ul>

      <h2>2. Ước lượng</h2>
      <table>
        <thead>
          <tr>
            <th>Đại lượng</th>
            <th>Phép tính</th>
            <th>Kết quả</th>
          </tr>
        </thead>
        <tbody>
          {EST_ROWS.map((r) => (
            <tr key={r.what}>
              <td>{r.what}</td>
              <td>
                <code>{r.calc}</code>
              </td>
              <td>{r.val}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        Bài học từ ước lượng: hệ thống thanh toán <b>không cần</b> kiến trúc chịu tải khủng; nó cần ACID, idempotency và quy trình xử lý trạng
        thái không chắc chắn ở quy mô hàng nghìn giao dịch/ngày.
      </p>

      <h2>3. API và dữ liệu</h2>
      <pre>
        <code>{`POST /v1/payments   Idempotency-Key: ord_8812:pay:1
     { order_id, amount: 1250000, currency: "VND", method: "tok_…" }
  → 201 AUTHORIZED | 202 PENDING | 402 declined | 409 key reuse
POST /v1/payments/{id}/capture
POST /webhooks/psp            (HMAC signature)

payments(id, order_id, idem_key UNIQUE, amount BIGINT, status, psp_ref, version)
payment_events(payment_id, from_status, to_status, source, at)
ledger_entries(txn_id, account, debit, credit)   -- append-only
outbox(topic, payload, sent_at)`}</code>
      </pre>

      <h2>4. Kiến trúc</h2>
      <p>
        Client → order service → <b>payment service</b> (nơi duy nhất gọi PSP) → PSP. Payment service ghi vào một DB quan hệ chứa payments,
        sổ cái và outbox. PSP trả kết quả đồng bộ và qua webhook. Worker hỏi lại các payment PENDING; job đối soát chạy hằng đêm. Sự kiện{' '}
        <code>payment.captured</code> đi qua outbox tới order service.
      </p>

      <h2>5. Đi sâu: idempotency từ đầu tới cuối</h2>
      <table>
        <thead>
          <tr>
            <th>Tầng</th>
            <th>Lặp lại vì</th>
            <th>Chống bằng</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Client → payment service</td>
            <td>Bấm đúp, app retry, gateway retry</td>
            <td>Idempotency-Key sinh một lần mỗi lần thử, UNIQUE trong DB, trả lại response cũ</td>
          </tr>
          <tr>
            <td>Payment service → PSP</td>
            <td>Timeout, worker hỏi lại</td>
            <td>Truyền cùng khoá sang PSP; mỗi thao tác (authorize, capture, refund) một khoá suy ra từ khoá gốc</td>
          </tr>
          <tr>
            <td>PSP → webhook</td>
            <td>PSP gửi lại khi không nhận 200</td>
            <td>Máy trạng thái: đã ở trạng thái đó thì bỏ qua</td>
          </tr>
          <tr>
            <td>Outbox → order service</td>
            <td>At-least-once của queue</td>
            <td>Consumer bỏ qua payment_id đã xử lý</td>
          </tr>
        </tbody>
      </table>
      <p>
        Xem <a href="#/lesson/idempotency-key">Idempotency key</a>, <a href="#/lesson/webhooks">Webhooks</a>,{' '}
        <a href="#/lesson/transactional-outbox">Transactional outbox</a>.
      </p>

      <h2>6. Đi sâu: trạng thái không chắc chắn</h2>
      <ul>
        <li>
          <b>Ghi trước, gọi sau</b>: INSERT payment CREATED trước khi gọi PSP, để mọi lời gọi ra ngoài đều có dấu vết.
        </li>
        <li>
          <b>Timeout ≠ thất bại</b>: ghi PENDING, trả 202, không bao giờ tự đánh FAILED.
        </li>
        <li>
          <b>Hỏi lại bằng cùng khoá</b>, theo backoff (<a href="#/lesson/retry-backoff">Retry & backoff</a>); PSP trả lại kết quả cũ nếu đã
          xử lý.
        </li>
        <li>
          <b>Đối soát</b> là lưới an toàn cuối: so báo cáo quyết toán với dữ liệu của mình, mọi lệch thành ngoại lệ có người chịu trách nhiệm.
        </li>
      </ul>

      <h2>7. Đi sâu: sổ kép</h2>
      <p>
        Mỗi giao dịch là một nhóm bút toán có tổng Nợ bằng tổng Có. Khi capture 1.250.000đ với phí sàn 2.5%: Nợ <code>psp_receivable</code>{' '}
        1.250.000; Có <code>merchant_payable</code> 1.218.750; Có <code>revenue_fee</code> 31.250. Khi tiền về (phí PSP 1.5%): Nợ{' '}
        <code>bank_cash</code> 1.231.250; Nợ <code>psp_fee</code> 18.750; Có <code>psp_receivable</code> 1.250.000. Số dư một tài khoản là
        tổng các bút toán của nó; không có cột "số dư" bị UPDATE.
      </p>
      <p>
        Lợi ích: phát hiện bug ngay (tổng lệch), lịch sử đầy đủ cho kiểm toán, và sửa sai bằng bút toán đảo thay vì sửa dữ liệu.
      </p>

      <h2>8. Đánh đổi</h2>
      <ul>
        <li>
          <b>Nhất quán hay sẵn sàng</b>: ở lõi thanh toán chọn nhất quán (DB không ghi được thì từ chối). Phần xung quanh (thông báo, thống kê)
          thì bất đồng bộ.
        </li>
        <li>
          <b>Một DB hay tách ledger service</b>: cùng DB cho phép một transaction ACID; tách ra thì cần <a href="#/lesson/saga">saga</a> hoặc
          outbox, phức tạp hơn nhiều. Bắt đầu bằng một DB.
        </li>
        <li>
          <b>Authorize + capture hay trừ ngay</b>: tách bước cho phép void khi hết hàng, nhưng lệnh giữ tiền hết hạn sau vài ngày.
        </li>
        <li>
          <b>Nhiều PSP</b>: chịu lỗi tốt hơn, nhưng mỗi lần thử phải gắn với một PSP và đối soát với từng PSP.
        </li>
      </ul>

      <h2>Đơn giản hoá trong mô phỏng</h2>
      <ul>
        <li>Một payment, một PSP, một loại tiền (VND). Phí và tài khoản kế toán được rút gọn để minh hoạ.</li>
        <li>
          Worker hỏi lại bằng cách gọi lại <code>authorize</code> với cùng khoá; nhiều PSP còn có API tra cứu theo khoá hoặc theo mã tham chiếu.
        </li>
        <li>Báo cáo quyết toán, 3D Secure, chargeback (khách khiếu nại ngân hàng) không được mô phỏng.</li>
      </ul>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"Timeout thì coi như thất bại, cho khách thử lại."</b> Lần đầu có thể đã thành công: khách bị trừ hai lần.
        </li>
        <li>
          <b>"Retry thì sinh khoá mới cho chắc."</b> Khoá mới = giao dịch mới. Retry phải dùng lại đúng khoá.
        </li>
        <li>
          <b>"Webhook là nguồn sự thật."</b> Webhook có thể mất, trùng, sai thứ tự, hoặc giả mạo. Nó chỉ là một tín hiệu; máy trạng thái và đối
          soát mới quyết định.
        </li>
        <li>
          <b>"Lưu số tiền bằng float."</b> 0.1 + 0.2 ≠ 0.3. Dùng số nguyên đơn vị nhỏ nhất hoặc DECIMAL.
        </li>
        <li>
          <b>"Exactly-once là tính năng của Kafka/DB."</b> Trên ranh giới với hệ thống bên ngoài, chỉ có at-least-once + idempotency.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`-- Sổ cái có cân không? (phải trả về 0 dòng)
SELECT txn_id, SUM(debit) - SUM(credit) AS diff
FROM ledger_entries GROUP BY txn_id HAVING SUM(debit) <> SUM(credit);

-- Payment treo quá 1 giờ
SELECT id, idem_key, created_at FROM payments
WHERE status = 'PENDING' AND updated_at < now() - interval '1 hour';

-- Thử idempotency với Stripe (test mode): gửi 2 lần cùng khoá → cùng kết quả
curl https://api.stripe.com/v1/payment_intents -u sk_test_xxx: \\
  -H "Idempotency-Key: ord_8812:pay:1" -d amount=1250000 -d currency=vnd`}</code>
      </pre>
      <p>
        Bài liên quan: <a href="#/lesson/isolation-levels">Isolation levels</a>, <a href="#/lesson/saga">Saga</a>,{' '}
        <a href="#/lesson/rate-limiter-design">Rate limiter</a>, <a href="#/lesson/notification-system">Hệ thống thông báo</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'payment-system',
  section: 'design',
  level: 'Senior',
  order: 765,
  title: 'System design: hệ thống thanh toán',
  short: 'Thanh toán',
  summary: 'Ghi sổ kép, idempotency, đối soát với cổng thanh toán, xử lý trạng thái treo và không bao giờ trừ tiền hai lần.',
  code: [
    { name: 'estimate', lang: 'go', source: '', variants: EST, caption: 'Ước lượng tải, sổ cái, giao dịch treo' },
    { name: 'api.txt', lang: 'text', source: API_TXT, caption: 'API và schema' },
    { name: 'payment', lang: 'go', source: '', variants: PAY, caption: 'Payment service, webhook, đối soát' },
  ],
  inputs: [{ key: 'timeout', label: 'PSP timeout ở lần gọi đầu', type: 'toggle', hint: 'Response của PSP bị mất: trạng thái không rõ' }],
  defaults: { timeout: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Khách / service / request' },
    { tone: 'dns', label: 'PSP, đối soát / trạng thái hiện tại' },
    { tone: 'kernel', label: 'Payments DB' },
    { tone: 'ok', label: 'Sổ cái / thành công' },
    { tone: 'danger', label: 'Timeout / không rõ / lệch' },
  ],
};

export default lesson;
