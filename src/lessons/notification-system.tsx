import type { CSSProperties, ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, MiniTable, Packet, Slots, Stage, Wire, textWidth, type PacketLayer } from '../viz/primitives';

/* ---------------- Code hiển thị ---------------- */



const API_TXT = `# ---------- API nội bộ (các service gọi) ----------
POST /v1/notifications
  Idempotency-Key: order.shipped:8812       trùng key → bỏ qua
  body { "user_id": "lan", "type": "order_shipped", "priority": "high",
         "data": { "order_id": 8812, "eta": "15/12" } }
  202 Accepted { "notification_id": "n_501" }   xếp hàng, chưa gửi

GET  /v1/users/{id}/preferences             tuỳ chọn của người dùng
PUT  /v1/users/{id}/preferences  { "sms": false, "quiet": "22:00-07:00" }
POST /v1/providers/{name}/callback          webhook: delivered / bounced / opened

# ---------- Dữ liệu ----------
user_prefs(user_id, channel, category, enabled, quiet_from, quiet_to)
devices(user_id, platform, token, last_seen)      -- một người nhiều máy
templates(type, channel, locale, title, body)     -- order_shipped/push/vi
notification_log(id, user_id, type, channel, status, attempts,
                 provider_msg_id, created_at)     -- chia theo ngày, TTL 90 ngày
-- status: queued → sent → delivered → opened  |  retrying → failed (DLQ)

-- SQL triển khai inbox/outbox (PostgreSQL); event_id do producer cấp, ổn định khi retry.
CREATE TABLE notification_inbox (
  event_id text, user_id text, payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending', run_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, user_id)
);
CREATE TABLE notification_outbox (
  job_id text PRIMARY KEY, topic text NOT NULL, payload jsonb NOT NULL, published_at timestamptz
);
-- inboxSQL / INBOX_SQL: autocommit xong trước khi commit offset Kafka
INSERT INTO notification_inbox(event_id,user_id,payload) VALUES ($1,$2,$3)
ON CONFLICT (event_id,user_id) DO NOTHING;
-- pickPendingInbox: chạy bên trong transaction router
SELECT * FROM notification_inbox WHERE status='pending' AND run_at<=now()
ORDER BY run_at LIMIT 1 FOR UPDATE SKIP LOCKED;
-- insertLogAndOutbox: notification_log.id là job_id tất định; thêm device ID khi cần
INSERT INTO notification_log(id,user_id,type,channel,status,attempts)
VALUES ($1,$2,$3,$4,'queued',0) ON CONFLICT (id) DO NOTHING;
INSERT INTO notification_outbox(job_id,topic,payload) VALUES ($1,$2,$3)
ON CONFLICT (job_id) DO NOTHING;
-- markInboxRouted cùng transaction với log/outbox và bộ đếm quota
UPDATE notification_inbox SET status='routed' WHERE event_id=$1 AND user_id=$2;
`;

const EST: CodeFile['variants'] = {
  go: {
    file: 'estimate.go',
    source: `// estimate.go: ước lượng cho hệ thống thông báo
package main

import "fmt"

func main() {
	const perDay = 50e6                       // thông báo/ngày (giao dịch + xã hội) «qps»
	avgQPS := perDay / 86_400                 // ≈ 580/s «qps»
	const push, email, sms = 0.80, 0.18, 0.02 // tỉ lệ theo kênh «qps»

	const campaign = 20e6                     // marketing gửi 20 triệu push «peak»
	campaignQPS := campaign / (10 * 60)       // trong 10 phút ≈ 33,000/s «peak»
	const perWorker = 1_000                   // 1 worker push ~1k/s (HTTP/2 tới APNs) «peak»
	workers := campaignQPS / perWorker        // ≈ 34 worker lúc cao điểm «peak»

	smsPerDay := perDay * sms                 // 1 triệu SMS «cost»
	smsCost := smsPerDay * 0.01               // ≈ $10,000/ngày → chỉ cho OTP, bảo mật «cost»

	logPerDay := perDay * 500                 // 500 B/bản ghi ≈ 25 GB/ngày «cost»
	log90d := logPerDay * 90                  // ≈ 2.3 TB, TTL 90 ngày «cost»
	dedupeRAM := perDay * 100                 // metadata inbox ≈ 5 GB/ngày, chưa tính index/payload «cost»
	fmt.Println(avgQPS, push, email, workers, smsCost, log90d, dedupeRAM)
}
`,
  },
  node: {
    file: 'estimate.ts',
    source: `// estimate.ts: ước lượng cho hệ thống thông báo
const perDay = 50_000_000;                  // thông báo/ngày (giao dịch + xã hội) «qps»
const avgQps = perDay / 86_400;             // ≈ 580/s «qps»
const [push, email, sms] = [0.8, 0.18, 0.02]; // tỉ lệ theo kênh «qps»

const campaign = 20_000_000;                // marketing gửi 20 triệu push «peak»
const campaignQps = campaign / (10 * 60);   // trong 10 phút ≈ 33,000/s «peak»
const perWorker = 1_000;                    // 1 worker push ~1k/s (HTTP/2 tới APNs) «peak»
const workers = campaignQps / perWorker;    // ≈ 34 worker lúc cao điểm «peak»

const smsPerDay = perDay * sms;             // 1 triệu SMS «cost»
const smsCost = smsPerDay * 0.01;           // ≈ $10,000/ngày → chỉ cho OTP, bảo mật «cost»

const logPerDay = perDay * 500;             // 500 B/bản ghi ≈ 25 GB/ngày «cost»
const log90d = logPerDay * 90;              // ≈ 2.3 TB, TTL 90 ngày «cost»
const dedupeRam = perDay * 100;             // metadata inbox ≈ 5 GB/ngày, chưa tính index/payload «cost»
console.log({ avgQps, push, email, workers, smsCost, log90d, dedupeRam });
`,
  },
  java: {
    file: 'Estimate.java',
    source: `// Estimate.java: ước lượng cho hệ thống thông báo
public class Estimate {
  public static void main(String[] args) {
    double perDay = 50_000_000;               // thông báo/ngày (giao dịch + xã hội) «qps»
    double avgQps = perDay / 86_400;          // ≈ 580/s «qps»
    double push = 0.80, email = 0.18, sms = 0.02; // tỉ lệ theo kênh «qps»

    double campaign = 20_000_000;             // marketing gửi 20 triệu push «peak»
    double campaignQps = campaign / (10 * 60); // trong 10 phút ≈ 33,000/s «peak»
    double perWorker = 1_000;                 // 1 worker push ~1k/s (HTTP/2 tới APNs) «peak»
    double workers = campaignQps / perWorker; // ≈ 34 worker lúc cao điểm «peak»

    double smsPerDay = perDay * sms;          // 1 triệu SMS «cost»
    double smsCost = smsPerDay * 0.01;        // ≈ $10,000/ngày → chỉ cho OTP, bảo mật «cost»

    double logPerDay = perDay * 500;          // 500 B/bản ghi ≈ 25 GB/ngày «cost»
    double log90d = logPerDay * 90;           // ≈ 2.3 TB, TTL 90 ngày «cost»
    double dedupeRam = perDay * 100;          // metadata inbox ≈ 5 GB/ngày, chưa tính index/payload «cost»
    System.out.printf("%.0f/s %.0f worker $%.0f %.1e %.1e%n", avgQps, workers, smsCost, log90d, dedupeRam);
  }
}
`,
  },
  csharp: {
    file: 'Estimate.cs',
    source: `// Estimate.cs: ước lượng cho hệ thống thông báo
double perDay = 50_000_000;                 // thông báo/ngày (giao dịch + xã hội) «qps»
double avgQps = perDay / 86_400;            // ≈ 580/s «qps»
var (push, email, sms) = (0.80, 0.18, 0.02); // tỉ lệ theo kênh «qps»

double campaign = 20_000_000;               // marketing gửi 20 triệu push «peak»
double campaignQps = campaign / (10 * 60);  // trong 10 phút ≈ 33,000/s «peak»
double perWorker = 1_000;                   // 1 worker push ~1k/s (HTTP/2 tới APNs) «peak»
double workers = campaignQps / perWorker;   // ≈ 34 worker lúc cao điểm «peak»

double smsPerDay = perDay * sms;            // 1 triệu SMS «cost»
double smsCost = smsPerDay * 0.01;          // ≈ $10,000/ngày → chỉ cho OTP, bảo mật «cost»

double logPerDay = perDay * 500;            // 500 B/bản ghi ≈ 25 GB/ngày «cost»
double log90d = logPerDay * 90;             // ≈ 2.3 TB, TTL 90 ngày «cost»
double dedupeRam = perDay * 100;            // metadata inbox ≈ 5 GB/ngày, chưa tính index/payload «cost»
Console.WriteLine($"{avgQps:N0}/s, push {push:P0}, {workers:N0} worker, {smsCost:C0}, {log90d:E1} B, {dedupeRam:E1} B");
`,
  },
  rust: {
    file: 'estimate.rs',
    source: `// estimate.rs: ước lượng cho hệ thống thông báo
fn main() {
    let per_day = 50_000_000f64;              // thông báo/ngày (giao dịch + xã hội) «qps»
    let avg_qps = per_day / 86_400.0;         // ≈ 580/s «qps»
    let (push, email, sms) = (0.80, 0.18, 0.02); // tỉ lệ theo kênh «qps»

    let campaign = 20_000_000.0;              // marketing gửi 20 triệu push «peak»
    let campaign_qps = campaign / (10.0 * 60.0); // trong 10 phút ≈ 33,000/s «peak»
    let per_worker = 1_000.0;                 // 1 worker push ~1k/s (HTTP/2 tới APNs) «peak»
    let workers = campaign_qps / per_worker;  // ≈ 34 worker lúc cao điểm «peak»

    let sms_per_day = per_day * sms;          // 1 triệu SMS «cost»
    let sms_cost = sms_per_day * 0.01;        // ≈ $10,000/ngày → chỉ cho OTP, bảo mật «cost»

    let log_per_day = per_day * 500.0;        // 500 B/bản ghi ≈ 25 GB/ngày «cost»
    let log_90d = log_per_day * 90.0;         // ≈ 2.3 TB, TTL 90 ngày «cost»
    let dedupe_ram = per_day * 100.0;         // metadata inbox ≈ 5 GB/ngày, chưa tính index/payload «cost»
    println!("{avg_qps:.0}/s {push} {email} {workers:.0} {sms_cost:.0} {log_90d:.1e} {dedupe_ram:.1e}");
}
`,
  },
};

const NOTIFY: CodeFile['variants'] = {
  go: {
    file: 'notify.go',
    source: `// notify.go: inbox durable trước commit Kafka; router chạy độc lập, pgx
func (s *Svc) Accept(ctx context.Context, m kafka.Message) error { «consume»
  ev := decode(m) // event_id ổn định do producer cấp, scope theo người nhận
  _, err := s.db.Exec(ctx, inboxSQL, ev.ID, ev.UserID, ev) // INSERT ... ON CONFLICT DO NOTHING «dedupe,setnx,dup»
  if err != nil { return err } // chưa lưu: KHÔNG commit Kafka
  return s.events.CommitMessages(ctx, m) // crash sau INSERT: bản giao lại vẫn có inbox pending
}

// Gọi lặp trong background; transaction giữ lock chỉ lúc dựng job, không gọi provider.
func (s *Svc) RouteNext(ctx context.Context) error {
  return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
    ev, err := pickPendingInbox(ctx, tx) // SELECT ... FOR UPDATE SKIP LOCKED, run_at <= now()
    if errors.Is(err, pgx.ErrNoRows) { return nil }; if err != nil { return err }
    prefs, err := prefsInTx(ctx, tx, ev.UserID); if err != nil { return err } «prefs,pref»
    if inQuietHours(prefs) && ev.Priority != "high" { return deferInbox(ctx, tx, ev, nextAllowed(prefs)) } «pref»
    allowed, err := takeQuotaInTx(ctx, tx, ev); if err != nil { return err } // bộ đếm cùng transaction «limit»
    if allowed { for _, ch := range enabledChannels(ev, prefs) { «fan»
      id := ev.ID + ":" + ev.UserID + ":" + ch // thêm device ID nếu fan-out nhiều thiết bị «fan»
      job := renderJob(id, ev, ch, prefs)
      if err := insertLogAndOutbox(ctx, tx, job); err != nil { return err } // UNIQUE job_id, hai INSERT cùng tx «fan,enqueue»
    } }
    return markInboxRouted(ctx, tx, ev) // cùng COMMIT với log/outbox/quota; lỗi -> rollback toàn bộ
  })
}
// Relay outbox: publish có broker confirm rồi mark published; có thể publish trùng.

// push-worker (email-worker, sms-worker cùng khuôn) «workerhead»
func (w *PushWorker) Run(ctx context.Context) {
	for job := range w.jobs(ctx, "push-queue") { «pull»
		if st, _ := w.log.Status(ctx, job.ID); st == "sent" { // đã gửi ở lần chạy trước «idem»
			continue
		}
		res, err := w.apns.Push(ctx, job.Token, job.Msg) // HTTP/2 tới APNs / FCM «send»
		switch {
		case err == nil && res.OK(): «ok»
			w.log.Update(ctx, job.ID, "sent") «ok»
		case err == nil && res.StatusCode == 410:    // đã gỡ app
			w.userDB.RemoveToken(ctx, job.Token)
		case job.Attempts < 3:                       // 5xx, 429: lỗi tạm thời «retry»
			next := job.WithAttempts(job.Attempts + 1) «retry»
			w.retryQueue.Send(ctx, next, backoff(job.Attempts)) // 1s, 2s, 4s + jitter «retry,requeue»
		default:
			w.produce(ctx, "dlq", job)               // hết lượt → DLQ «dlq»
			w.log.Update(ctx, job.ID, "failed") «dlq»
		}
	}
}
`,
  },
  node: {
    file: 'notify.ts',
    source: `// notify.ts: KafkaJS + pg-promise; accept và router là hai vòng lặp độc lập
await consumer.run({ autoCommit: false, eachMessage: async ({ topic, partition, message }) => { «consume»
  const ev: Event = JSON.parse(message.value!.toString());
  await db.none(INBOX_SQL, [ev.id, ev.userId, ev]); // INSERT ... ON CONFLICT DO NOTHING «dedupe,setnx,dup»
  await consumer.commitOffsets([{ topic, partition, offset: String(BigInt(message.offset) + 1n) }]);
} }); // DB lỗi -> throw; offset chưa commit, event sẽ được giao lại

async function routeNext() {
  await db.tx(async tx => {
    const ev = await pickPendingInbox(tx); // SELECT ... FOR UPDATE SKIP LOCKED, run_at <= now()
    if (!ev) return;
    const prefs = await prefsInTx(tx, ev.userId); «prefs,pref»
    if (inQuietHours(prefs) && ev.priority !== "high") return deferInbox(tx, ev, nextAllowed(prefs)); «pref»
    const allowed = await takeQuotaInTx(tx, ev); // bộ đếm cùng transaction, retry không tính lại «limit»
    if (allowed) for (const ch of enabledChannels(ev, prefs)) { «fan»
      const id = [ev.id, ev.userId, ch].join(":"); // thêm device ID nếu có nhiều thiết bị «fan»
      await insertLogAndOutbox(tx, renderJob(id, ev, ch, prefs)); // UNIQUE job_id; không publish ở đây «fan,enqueue»
    }
    await markInboxRouted(tx, ev); // COMMIT inbox/log/outbox/quota cùng nhau
  });
}
// Relay outbox publish có broker confirm, sau đó mark published; consumer phải chịu trùng.

// push-worker.ts (email-worker, sms-worker cùng khuôn) «workerhead»
await pushConsumer.run({ eachMessage: async ({ message }) => { «pull»
  const job: Job = JSON.parse(message.value!.toString());
  if ((await log.status(job.id)) === "sent") return;    // đã gửi ở lần chạy trước «idem»
  const res = await apns.send(job.token, job.msg);      // HTTP/2 tới APNs / FCM «send»
  if (res.ok) await log.update(job.id, { status: "sent" }); «ok»
  else if (res.status === 410) await userDb.removeToken(job.token); // đã gỡ app
  else if (job.attempts < 3)                            // 5xx, 429: lỗi tạm thời «retry»
    await retryQueue.send({ ...job, attempts: job.attempts + 1 }, «retry,requeue»
                          { delay: backoff(job.attempts) }); // 1s, 2s, 4s + jitter «retry»
  else {
    await producer.send({ topic: "dlq", messages: [{ value: JSON.stringify(job) }] }); // hết lượt → DLQ «dlq»
    await log.update(job.id, { status: "failed" }); «dlq»
  }
} });
`,
  },
  java: {
    file: 'NotificationService.java',
    source: `// NotificationService.java: Spring Kafka MANUAL ack + JdbcTemplate
@KafkaListener(topics = "events") «consume»
void onEvent(Event ev, Acknowledgment ack) {
  jdbc.update(INBOX_SQL, ev.id(), ev.userId(), toJson(ev)); // INSERT ... ON CONFLICT DO NOTHING «dedupe,setnx,dup»
  ack.acknowledge(); // chỉ sau autocommit inbox; DB lỗi thì listener ném exception
}

// Method được gọi qua Spring proxy bởi scheduler riêng; không self-invocation.
@Transactional
public void routeNext() {
  Event ev = pickPendingInbox(); // FOR UPDATE SKIP LOCKED, run_at <= now(), cùng transaction
  if (ev == null) return;
  Prefs prefs = prefsInTx(ev.userId()); «prefs,pref»
  if (inQuietHours(prefs) && !"high".equals(ev.priority())) { deferInbox(ev, nextAllowed(prefs)); return; } «pref»
  boolean allowed = takeQuotaInTx(ev); // bộ đếm cùng transaction «limit»
  if (allowed) for (String ch : enabledChannels(ev, prefs)) { «fan»
    String id = ev.id() + ":" + ev.userId() + ":" + ch; // thêm device ID khi cần «fan»
    insertLogAndOutbox(renderJob(id, ev, ch, prefs)); // UNIQUE job_id; cùng transaction «fan,enqueue»
  }
  markInboxRouted(ev); // rollback log/outbox/quota nếu bất kỳ bước nào lỗi
}
// Relay outbox chờ broker confirm trước khi mark published; không dựa vào Redis dedup.

// PushWorker.java (EmailWorker, SmsWorker cùng khuôn) «workerhead»
@KafkaListener(topics = "push-queue") «pull»
void onJob(Job job) {
  if ("sent".equals(notificationLog.status(job.id()))) return; // đã gửi ở lần chạy trước «idem»
  PushResult res = apns.send(job.token(), job.msg());    // HTTP/2 tới APNs / FCM «send»
  if (res.ok()) notificationLog.update(job.id(), "sent"); «ok»
  else if (res.status() == 410) userDb.removeToken(job.token()); // đã gỡ app
  else if (job.attempts() < 3)                           // 5xx, 429: lỗi tạm thời «retry»
    retryQueue.send(job.withAttempts(job.attempts() + 1), «retry,requeue»
                    backoff(job.attempts()));            // 1s, 2s, 4s + jitter «retry»
  else {
    kafka.send("dlq", job);                              // hết lượt → DLQ «dlq»
    notificationLog.update(job.id(), "failed"); «dlq»
  }
}
`,
  },
  csharp: {
    file: 'NotificationService.cs',
    source: `// NotificationService.cs: Confluent.Kafka EnableAutoCommit=false; Npgsql/Dapper
while (!ct.IsCancellationRequested) { «consume»
    var cr = consumer.Consume(ct);
    var ev = cr.Message.Value;
    await sql.ExecuteAsync(InboxSql, new { ev.Id, ev.UserId, Payload = JsonSerializer.Serialize(ev) }); // autocommit «dedupe,setnx,dup»
    consumer.Commit(cr); // chỉ sau inbox durable; lỗi -> dừng/retry, không commit offset cao hơn
}

async Task RouteNext(NpgsqlConnection sql) {
    await using var tx = await sql.BeginTransactionAsync();
    var ev = await PickPendingInbox(sql, tx); // FOR UPDATE SKIP LOCKED, run_at <= now()
    if (ev is null) return;
    var prefs = await PrefsInTx(sql, tx, ev.UserId); «prefs,pref»
    if (InQuietHours(prefs) && ev.Priority != "high") { await DeferInbox(sql, tx, ev, NextAllowed(prefs)); await tx.CommitAsync(); return; } «pref»
    var allowed = await TakeQuotaInTx(sql, tx, ev); // cùng transaction «limit»
    if (allowed) foreach (var ch in EnabledChannels(ev, prefs)) { «fan»
        var id = $"{ev.Id}:{ev.UserId}:{ch}"; // thêm device ID khi fan-out nhiều thiết bị «fan»
        await InsertLogAndOutbox(sql, tx, RenderJob(id, ev, ch, prefs)); // UNIQUE job_id «fan,enqueue»
    }
    await MarkInboxRouted(sql, tx, ev);
    await tx.CommitAsync(); // inbox/log/outbox/quota cùng commit
}
// Relay outbox publish có broker confirm rồi mark published; có thể publish trùng.

// PushWorker.cs (EmailWorker, SmsWorker cùng khuôn) «workerhead»
while (!ct.IsCancellationRequested) «pull»
{
    var job = pushConsumer.Consume(ct).Message.Value; «pull»
    if (await log.StatusAsync(job.Id) == "sent") continue; // đã gửi ở lần chạy trước «idem»
    var res = await apns.SendAsync(job.Token, job.Msg);  // HTTP/2 tới APNs / FCM «send»
    if (res.IsSuccessStatusCode) await log.UpdateAsync(job.Id, "sent"); «ok»
    else if ((int)res.StatusCode == 410) await userDb.RemoveTokenAsync(job.Token); // đã gỡ app
    else if (job.Attempts < 3)                           // 5xx, 429: lỗi tạm thời «retry»
        await retryQueue.SendAsync(job with { Attempts = job.Attempts + 1 }, «retry,requeue»
                                   delay: Backoff(job.Attempts)); // 1s, 2s, 4s + jitter «retry»
    else
    {
        await producer.ProduceAsync("dlq", new() { Value = job }); // hết lượt → DLQ «dlq»
        await log.UpdateAsync(job.Id, "failed"); «dlq»
    }
}
`,
  },
  rust: {
    file: 'notify.rs',
    source: `// notify.rs: rdkafka auto commit tắt + sqlx
loop { «consume»
    let m = consumer.recv().await?;
    let ev: Event = serde_json::from_slice(m.payload().unwrap_or_default())?;
    sqlx::query(INBOX_SQL).bind(&ev.id).bind(&ev.user_id).bind(sqlx::types::Json(&ev)).execute(&db).await?; «dedupe,setnx,dup»
    consumer.commit_message(&m, CommitMode::Sync)?; // chỉ sau inbox durable
}

async fn route_next(db: &PgPool) -> anyhow::Result<()> {
    let mut tx = db.begin().await?;
    let Some(ev) = pick_pending_inbox(&mut tx).await? else { return Ok(()) }; // FOR UPDATE SKIP LOCKED, run_at <= now()
    let prefs = prefs_in_tx(&mut tx, &ev.user_id).await?; «prefs,pref»
    if in_quiet_hours(&prefs) && ev.priority != "high" { «pref»
        defer_inbox(&mut tx, &ev, next_allowed(&prefs)).await?; tx.commit().await?; return Ok(());
    }
    let allowed = take_quota_in_tx(&mut tx, &ev).await?; // bộ đếm cùng transaction «limit»
    if allowed { for ch in enabled_channels(&ev, &prefs) { «fan»
        let id = format!("{}:{}:{}", ev.id, ev.user_id, ch); // thêm device ID khi cần «fan»
        insert_log_and_outbox(&mut tx, render_job(id, &ev, ch, &prefs)).await?; // UNIQUE job_id «fan,enqueue»
    } }
    mark_inbox_routed(&mut tx, &ev).await?;
    tx.commit().await?; Ok(()) // log/outbox/quota/inbox cùng transaction
}
// Relay outbox chờ broker confirm rồi mark published; publish lại có thể trùng.

// push_worker.rs (email_worker, sms_worker cùng khuôn) «workerhead»
while let Ok(m) = push_consumer.recv().await { «pull»
    let job: Job = serde_json::from_slice(m.payload().unwrap_or_default())?;
    if log.status(job.id).await? == "sent" { continue; } // đã gửi ở lần chạy trước «idem»
    let res = apns.send(&job.token, &job.msg).await?;    // HTTP/2 tới APNs / FCM «send»
    if res.ok() { «ok»
        log.update(job.id, "sent").await?; «ok»
    } else if res.status() == 410 {                      // đã gỡ app
        user_db.remove_token(&job.token).await?;
    } else if job.attempts < 3 {                         // 5xx, 429: lỗi tạm thời «retry»
        let delay = backoff(job.attempts);               // 1s, 2s, 4s + jitter «retry»
        retry_queue.send(Job { attempts: job.attempts + 1, ..job }, delay).await?; «retry,requeue»
    } else {
        produce(&producer, "dlq", &job).await?;          // hết lượt → DLQ «dlq»
        log.update(job.id, "failed").await?; «dlq»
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

/* ---------------- Số liệu ---------------- */

const E = (() => {
  const perDay = 50e6;
  const avg = perDay / 86400;
  const camp = 20e6 / 600;
  const workers = Math.ceil(camp / 1000);
  const smsCost = perDay * 0.02 * 0.01;
  const log90 = perDay * 500 * 90;
  const dedupe = perDay * 100;
  return { avg, camp, workers, smsCost, log90, dedupe };
})();
const qps = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)));

const EST_ROWS = [
  { what: 'Trung bình', calc: '50 triệu / 86 400', val: `≈ ${qps(E.avg)}/s`, so: 'Lúc bình thường vài server là đủ' },
  { what: 'Theo kênh', calc: '80% push · 18% email · 2% SMS', val: '40M · 9M · 1M /ngày', so: 'Mỗi kênh một queue + worker riêng, scale riêng' },
  { what: 'Đợt campaign', calc: '20 triệu push / 600 s', val: `≈ ${qps(E.camp)}/s (×${Math.round(E.camp / E.avg)})`, so: `Queue hấp thụ đỉnh; ~${E.workers} worker; tin giao dịch không được chờ sau` },
  { what: 'Chi phí SMS', calc: '1 triệu × $0.01', val: `≈ $${Math.round(E.smsCost).toLocaleString('en-US')}/ngày`, so: 'SMS chỉ cho OTP/bảo mật; rate limit chặt' },
  { what: 'Log 90 ngày', calc: '50 triệu × 500 B × 90', val: `≈ ${(E.log90 / 1e12).toFixed(1)} TB`, so: 'Kho ghi nhiều (Cassandra), chia theo ngày, TTL' },
  { what: 'Metadata inbox', calc: '50 triệu × 100 B/ngày, chưa tính payload/index', val: `≈ ${Math.round(E.dedupe / 1e9)} GB/ngày`, so: 'Lưu DB; retention theo cửa sổ replay' },
];

/* ---------------- Mô hình ---------------- */

type Node =
  | 'order'
  | 'events'
  | 'prefs'
  | 'notif'
  | 'redis'
  | 'pushq'
  | 'emailq'
  | 'smsq'
  | 'retry'
  | 'dlq'
  | 'pushw'
  | 'emailw'
  | 'smsw'
  | 'apns'
  | 'smtp'
  | 'smsgw'
  | 'track';

interface Stat {
  text: string;
  tone: Tone;
}
interface LogRow {
  id: string;
  ch: string;
  status: string;
  tries: number;
  tone: Tone;
}

interface S {
  phase: number;
  view: 'req' | 'est' | 'api' | 'arch';
  req: number;
  est: number;
  apiHl: 'api' | 'schema';
  shown: Node[];
  hl: Node[];
  pkt: null | { key: string; at: Node; layers: PacketLayer[]; caption?: string };
  events: string[];
  stage: number;
  stageBad: number;
  detail: string;
  redis: string[];
  redisHl: number;
  prefs: string[];
  qs: { push: string[]; email: string[]; sms: string[]; retry: string[]; dlq: string[] };
  work: { push: string; email: string; sms: string };
  prov: { apns: Stat; smtp: Stat; smsgw: Stat };
  rows: LogRow[];
  rowHl: number;
  phone: { push: string[]; email: string[] };
  stats: { recv: number; dup: number; sent: number; retry: number; dlq: number };
  status: Stat;
}

const PHASES = ['Yêu cầu', 'Ước lượng', 'API & dữ liệu', 'Kiến trúc', 'Nhận sự kiện', 'Lọc & định tuyến', 'Gửi', 'Scale'];
const STAGES = ['chống trùng', 'tuỳ chọn', 'rate limit', 'template', 'xếp hàng'];
const PUSH_TEXT = 'Đơn #8812 đang được giao, dự kiến 15/12';

function build(inputs: Record<string, unknown>) {
  const fail = inputs.fail === true;
  const dup = inputs.dup === true;

  const r = recorder<S>({
    phase: 0,
    view: 'req',
    req: 0,
    est: 0,
    apiHl: 'api',
    shown: [],
    hl: [],
    pkt: null,
    events: [],
    stage: -1,
    stageBad: -1,
    detail: '',
    redis: ['rl:lan:12-12 = 2'],
    redisHl: -1,
    prefs: ['push ✓', 'email ✓', 'sms ✗', 'yên: 22h–7h', '1 iPhone'],
    qs: { push: [], email: [], sms: [], retry: [], dlq: [] },
    work: { push: 'rảnh', email: 'rảnh', sms: 'rảnh' },
    prov: { apns: { text: '', tone: 'muted' }, smtp: { text: '', tone: 'muted' }, smsgw: { text: '', tone: 'muted' } },
    rows: [],
    rowHl: -1,
    phone: { push: [], email: [] },
    stats: { recv: 0, dup: 0, sent: 0, retry: 0, dlq: 0 },
    status: { text: 'Bắt đầu: hỏi rõ thông báo gì, cho ai, qua kênh nào', tone: 'muted' },
  });
  const s = r.state;
  const go = (at: Node, key: string, layers: PacketLayer[], caption?: string) => {
    s.pkt = { key, at, layers, caption };
  };
  const st = (text: string, tone: Tone = 'muted') => {
    s.status = { text, tone };
  };

  /* ================= 1. Yêu cầu ================= */
  r.step({
    title: 'Đề bài: hệ thống gửi thông báo',
    note: (
      <>
        <p>
          <i>"Thiết kế hệ thống gửi push, email, SMS cho một sàn thương mại điện tử có hàng chục triệu người dùng."</i> Đây là bài về{' '}
          <b>độ tin cậy</b>: gửi được trong khi các nhà cung cấp bên ngoài (Apple, Google, nhà mạng) có thể chậm hoặc lỗi, không gửi trùng,
          không spam.
        </p>
        <p>
          Bạn đang xem với provider push {fail ? <b>bị lỗi (503)</b> : <b>hoạt động bình thường</b>} và sự kiện{' '}
          {dup ? <b>bị gửi trùng</b> : <b>chỉ đến một lần</b>}. Đổi trong Inputs.
        </p>
      </>
    ),
    log: log.app('đề bài: notification system'),
  });

  r.step(
    {
      title: 'Yêu cầu chức năng',
      note: (
        <p>
          Các service khác (đơn hàng, thanh toán, marketing) gửi yêu cầu "báo cho user X chuyện Y". Hệ thống chọn kênh theo tuỳ chọn của
          người dùng, dựng nội dung từ template theo ngôn ngữ, gửi qua provider, và theo dõi trạng thái từng thông báo. Ngoài phạm vi: soạn
          campaign, A/B test nội dung.
        </p>
      ),
      log: log.app('chức năng: nhận sự kiện, tuỳ chọn, template, 3 kênh, tracking'),
    },
    () => {
      s.req = 1;
    },
  );

  r.step(
    {
      title: 'Yêu cầu phi chức năng: không mất, không trùng, không spam',
      note: (
        <>
          <p>
            Thông báo giao dịch (OTP, đơn hàng) <b>không được mất</b> và nên tới trong vài giây; marketing trễ vài phút không sao. Gửi trùng
            hai lần một tin "đã trừ tiền" làm người dùng hoảng; gửi 10 tin quảng cáo một ngày khiến họ tắt thông báo vĩnh viễn.
          </p>
          <p>
            Mạng và provider đều có thể lỗi, nên thực tế chỉ có <b>at-least-once</b>. "Gửi đúng một lần" mà người dùng thấy là kết quả của
            at-least-once <b>cộng với chống trùng</b> ở từng tầng.
          </p>
        </>
      ),
      log: log.app('phi chức năng: at-least-once + dedupe, không spam, tôn trọng tuỳ chọn'),
    },
    () => {
      s.req = 2;
      st('"Đúng một lần" = at-least-once + chống trùng', 'app');
    },
  );

  /* ================= 2. Ước lượng ================= */
  r.step(
    {
      title: 'Ước lượng: lưu lượng trung bình và theo kênh',
      note: (
        <p>
          50 triệu thông báo/ngày chỉ là ~{qps(E.avg)}/s trung bình, nhỏ. Nhưng ba kênh khác nhau hoàn toàn về tốc độ, chi phí và kiểu lỗi:
          push qua HTTP/2 tới APNs/FCM rất nhanh, email qua SMTP chậm hơn, SMS tính tiền từng tin. Đó là lý do mỗi kênh có{' '}
          <b>queue và worker riêng</b>: kênh này nghẽn không kéo kênh kia.
        </p>
      ),
      code: 'estimate:@qps',
      log: log.app(`avg ≈ ${qps(E.avg)}/s · push 80%, email 18%, SMS 2%`),
    },
    () => {
      s.phase = 1;
      s.view = 'est';
      s.est = 2;
    },
  );

  r.step(
    {
      title: `Ước lượng: đợt campaign gấp ~${Math.round(E.camp / E.avg)} lần trung bình`,
      note: (
        <>
          <p>
            Marketing bấm nút gửi 20 triệu push, muốn xong trong 10 phút: <b>~{qps(E.camp)}/s</b>. Một worker gửi ~1000/s, vậy cần ~
            {E.workers} worker trong 10 phút đó, rồi gần như không cần.
          </p>
          <p>
            Queue là thứ làm phẳng đỉnh này: nhận hết ngay, worker tiêu dần và tự scale theo độ dài queue. Và tin OTP của người khác{' '}
            <b>không được xếp sau</b> 20 triệu tin quảng cáo: cần tách độ ưu tiên.
          </p>
        </>
      ),
      code: 'estimate:@peak',
      log: log.warn(`campaign ≈ ${qps(E.camp)}/s → ~${E.workers} worker`),
    },
    () => {
      s.est = 3;
      st('Đỉnh đến từ campaign: cần queue + autoscale + tách ưu tiên', 'app');
    },
  );

  r.step(
    {
      title: 'Ước lượng: tiền SMS, log và bộ nhớ chống trùng',
      note: (
        <p>
          1 triệu SMS × ~$0.01 = <b>~${Math.round(E.smsCost).toLocaleString('en-US')}/ngày</b>: SMS chỉ dành cho OTP và cảnh báo bảo mật, và
          một bug gửi trùng ở kênh này tốn tiền thật. Log trạng thái ~{(E.log90 / 1e12).toFixed(1)} TB cho 90 ngày, ghi nhiều đọc ít: hợp với
          Cassandra hoặc bảng chia theo ngày. Metadata inbox giả định 100 B/sự kiện thêm khoảng {Math.round(E.dedupe / 1e9)} GB/ngày, chưa tính payload và index. Dọn theo cửa sổ replay đã công bố; không xoá dòng pending theo TTL mù quáng.
        </p>
      ),
      code: 'estimate:@cost',
      log: log.ok(`SMS ≈ $${Math.round(E.smsCost)}/ngày · log ≈ ${(E.log90 / 1e12).toFixed(1)} TB · dedupe ≈ 5 GB`),
    },
    () => {
      s.est = 6;
      st('Đủ số liệu. Mỗi dòng đều dẫn tới một quyết định thiết kế', 'ok');
    },
  );

  /* ================= 3. API & dữ liệu ================= */
  r.step(
    {
      title: 'API: 202 Accepted và Idempotency-Key',
      note: (
        <>
          <p>
            <code>POST /v1/notifications</code> trả <b>202 Accepted</b>, không phải 200: yêu cầu đã được nhận và xếp hàng, chưa gửi. Service
            gọi không phải chờ Apple trả lời.
          </p>
          <p>
            Header <code>Idempotency-Key</code> do bên gọi đặt, gắn với <b>sự kiện nghiệp vụ</b> (<code>order.shipped:8812</code>), không
            phải ngẫu nhiên mỗi lần gọi. Gọi lại bao nhiêu lần với cùng key cũng chỉ một thông báo (bài{' '}
            <a href="#/lesson/idempotency-key">Idempotency key</a>).
          </p>
        </>
      ),
      code: at('api.txt', 'POST /v1/notifications..POST /v1/providers'),
      log: log.app('POST /v1/notifications → 202, Idempotency-Key'),
    },
    () => {
      s.phase = 2;
      s.view = 'api';
      s.apiHl = 'api';
    },
  );

  r.step(
    {
      title: 'Dữ liệu: tuỳ chọn, thiết bị, template, log trạng thái',
      note: (
        <p>
          Tuỳ chọn lưu theo (kênh, loại): người dùng có thể tắt email quảng cáo nhưng vẫn nhận email đơn hàng. Một người nhiều thiết bị, mỗi
          máy một token. Template tách khỏi code để đổi nội dung, thêm ngôn ngữ không cần deploy. Log ghi vòng đời từng thông báo:{' '}
          <code>queued → sent → delivered → opened</code> hoặc <code>retrying → failed</code>.
        </p>
      ),
      code: at('api.txt', 'user_prefs(..-- status:'),
      log: log.app('user_prefs, devices, templates, notification_log'),
    },
    () => {
      s.apiHl = 'schema';
    },
  );

  /* ================= 4. Kiến trúc ================= */
  r.step(
    {
      title: 'Kiến trúc: sự kiện đi qua Kafka vào Notification service',
      note: (
        <p>
          Service đơn hàng không gọi thẳng APNs. Nó chỉ phát sự kiện <code>order.shipped</code> vào Kafka (tốt nhất qua{' '}
          <a href="#/lesson/transactional-outbox">transactional outbox</a> để sự kiện không mất khi DB commit xong mà app sập). Notification
          service đọc sự kiện và quyết định gửi gì, cho ai, qua đâu. Các service nghiệp vụ không cần biết gì về push hay email.
        </p>
      ),
      code: 'notify:@consume',
      log: log.app('+ Order service → Kafka events → Notification service'),
    },
    () => {
      s.phase = 3;
      s.view = 'arch';
      s.shown = ['order', 'events', 'notif'];
      s.hl = ['order', 'events', 'notif'];
    },
  );

  r.step(
    {
      title: 'Thêm inbox, outbox, quota và User DB',
      note: (
        <p>
          Inbox giữ sự kiện chưa định tuyến; router ghi notification_log, outbox và quota trong một transaction. User DB giữ tuỳ chọn, token thiết bị và template. Redis có thể hỗ trợ cache hoặc giới hạn tải sơ bộ, nhưng không thay thế bản ghi công việc bền vững. Quota theo loại/ngày được tính đúng một lần khi router commit.
        </p>
      ),
      code: 'notify:@setnx,@prefs',
      log: log.app('+ DB inbox/outbox/quota + User DB'),
    },
    () => {
      s.shown.push('redis', 'prefs');
      s.hl = ['notif', 'redis', 'prefs'];
    },
  );

  r.step(
    {
      title: 'Mỗi kênh một queue, mỗi queue một nhóm worker',
      note: (
        <>
          <p>
            Ba queue riêng: <code>push</code>, <code>email</code>, <code>sms</code>. Khi nhà cung cấp email chậm, queue email dài ra nhưng push
            vẫn chạy bình thường (cách ly sự cố, kiểu bulkhead). Mỗi nhóm worker scale theo độ dài queue của nó (bài{' '}
            <a href="#/lesson/message-queue">Message queue</a>).
          </p>
          <p className="muted">
            Thực tế còn tách theo ưu tiên: <code>push-high</code> cho OTP, đơn hàng; <code>push-low</code> cho marketing.
          </p>
        </>
      ),
      code: 'notify:@enqueue',
      log: log.app('+ push / email / sms queue + worker'),
    },
    () => {
      s.shown.push('pushq', 'emailq', 'smsq', 'pushw', 'emailw', 'smsw');
      s.hl = ['notif', 'pushq', 'emailq', 'smsq', 'pushw', 'emailw', 'smsw'];
    },
  );

  r.step(
    {
      title: 'Provider bên ngoài, retry, DLQ và log trạng thái',
      note: (
        <p>
          Worker gọi provider: APNs/FCM cho push, SMTP hoặc dịch vụ email (SES…), SMS gateway của nhà mạng. Lỗi tạm thời đi vào{' '}
          <b>retry queue</b> có độ trễ tăng dần; quá số lần thì vào <b>DLQ</b> (dead letter queue) để người xem xét. Mọi thay đổi trạng thái
          ghi vào <code>notification_log</code>, provider báo "đã nhận/đã mở" qua webhook.
        </p>
      ),
      code: 'notify:@workerhead',
      log: log.app('+ APNs/FCM, SMTP, SMS gateway, retry, DLQ, notification_log'),
    },
    () => {
      s.shown.push('apns', 'smtp', 'smsgw', 'retry', 'dlq', 'track');
      s.hl = ['apns', 'smtp', 'smsgw', 'retry', 'dlq', 'track'];
      st('Kiến trúc đủ. Giờ theo một sự kiện từ đầu tới cuối', 'ok');
    },
  );

  /* ================= 5. Nhận sự kiện ================= */
  r.step(
    {
      title: 'Đơn #8812 được giao cho đơn vị vận chuyển',
      note: (
        <p>
          Order service cập nhật đơn và phát sự kiện <code>{'{id: "evt-8812-shipped-1", type: "order.shipped", entityId: 8812, userId: "lan"}'}</code> qua transactional outbox vào topic{' '}
          <code>events</code>. Việc của nó kết thúc ở đây, kể cả khi APNs đang sập.
        </p>
      ),
      log: log.app('order-service: publish order.shipped (8812, lan)'),
    },
    () => {
      s.phase = 4;
      s.hl = ['order', 'events'];
      s.events = ['8812'];
      go('events', 'ev', [{ text: 'order.shipped', tone: 'app' }, { text: '8812', tone: 'dns' }]);
      st('Một sự kiện nghiệp vụ, chưa phải thông báo', 'app');
    },
  );

  r.step(
    {
      title: 'Ghi inbox bền vững trước khi commit Kafka',
      note: (
        <>
          <p>
            Producer cấp event_id ổn định, ví dụ <code>evt-8812-shipped-1</code>. Consumer INSERT inbox với khoá chính <code>(event_id,user_id)</code> rồi mới commit Kafka. Bản giao lại không tạo thêm inbox; nếu router chưa xong, dòng pending vẫn còn để xử lý. Không dùng type + entityId cho mọi lần cập nhật vì có thể gộp nhầm các sự kiện khác nhau.
          </p>
          <p className="muted">
            Redis SET NX rồi enqueue là hai hệ thống khác nhau: crash sau SET sẽ khiến lần giao lại bị bỏ qua dù chưa có job nào. Inbox bền vững giữ được việc chưa hoàn tất.
          </p>
        </>
      ),
      code: 'notify:@dedupe',
      log: log.ok('INSERT inbox(evt-8812-shipped-1, lan, pending) → COMMIT; commit Kafka offset'),
    },
    () => {
      s.hl = ['events', 'notif', 'redis'];
      s.events = [];
      s.stats.recv = 1;
      s.stage = 0;
      s.detail = 'inbox evt-8812-shipped-1 → pending';
      s.redis = ['inbox evt-8812…: pending', ...s.redis];
      s.redisHl = 0;
      go('redis', 'ev', [{ text: 'INSERT inbox', tone: 'kernel' }, { text: 'COMMIT', tone: 'ok' }]);
    },
  );

  if (dup) {
    r.step(
      {
        title: 'Cùng sự kiện tới lần nữa → bị chặn',
        note: (
          <>
            <p>
              Sự kiện trùng là chuyện bình thường, không phải lỗi hiếm: producer gửi lại vì không nhận được ack; consumer xử lý xong nhưng chết
              trước khi commit offset nên đọc lại; service đơn hàng retry sau timeout. Kafka chỉ hứa at-least-once.
            </p>
            <p>
              Lần này INSERT đụng PRIMARY KEY và không tạo thêm dòng. Consumer được commit offset vì inbox đã tồn tại bền vững. Router độc lập tiếp tục dòng pending hoặc bỏ qua dòng routed; không bỏ mất công việc mới làm nửa chừng.
            </p>
          </>
        ),
        code: 'notify:@dup',
        log: [log.warn('events: evt-8812-shipped-1 (bản giao lại)'), log.ok('INSERT inbox ON CONFLICT → 0; pending vẫn được router xử lý')],
      },
      () => {
        s.stats.recv = 2;
        s.events = ["8812"];
        s.stats.dup = 1;
        s.stageBad = 0;
        s.detail = 'bản trùng → bỏ qua';
        s.redisHl = 0;
        s.hl = ['events', 'notif', 'redis'];
        go('redis', 'dup', [{ text: 'UNIQUE inbox', tone: 'kernel' }, { text: 'đã có', tone: 'ok' }], 'không thêm dòng');
        st('Bản trùng bị chặn ở cửa: chỉ một thông báo đi tiếp', 'ok');
      },
    );
  }

  /* ================= 6. Lọc & định tuyến ================= */
  r.step(
    {
      title: 'Đọc tuỳ chọn của Lan: push ✓ email ✓ SMS ✗',
      note: (
        <p>
          <code>order_shipped</code> được định tuyến tới push, email và SMS, rồi lọc theo tuỳ chọn: Lan đã tắt SMS, còn lại push và email. Giờ
          là 14:05, ngoài khung giờ yên lặng 22h–7h. Nếu là 23h, tin quảng cáo sẽ bị hoãn tới sáng; tin ưu tiên cao như OTP vẫn đi ngay.
        </p>
      ),
      code: 'notify:@pref',
      log: log.app('prefs(lan): push ✓ email ✓ sms ✗ · 14:05 ngoài giờ yên lặng'),
    },
    () => {
      s.phase = 5;
      s.events = [];
      s.stage = 1;
      s.stageBad = -1;
      s.redisHl = -1;
      s.detail = 'kênh: push, email';
      s.hl = ['notif', 'prefs'];
      go('prefs', 'ev', [{ text: 'prefs', tone: 'net' }, { text: 'push email', tone: 'app' }]);
    },
  );

  r.step(
    {
      title: 'Rate limit: thông báo thứ 3 hôm nay, dưới hạn mức',
      note: (
        <>
          <p>
            Router tăng bộ đếm <code>(lan, order, ngày địa phương)</code> trong cùng transaction định tuyến → 3. Hạn mức loại "đơn hàng" là 10/ngày, marketing 2/ngày. Retry transaction không tính quota hai lần. Đây là lớp bảo vệ người dùng khỏi
            chính hệ thống của mình: một bug vòng lặp ở service khác cũng không thể bắn 500 push vào máy Lan.
          </p>
          <p className="muted">Vượt hạn mức thì không gửi (hoặc gộp thành một tin tóm tắt "Bạn có 5 cập nhật mới").</p>
        </>
      ),
      code: 'notify:@limit',
      log: log.ok('quota transaction (lan, order, local-day): 3 ≤ 10'),
    },
    () => {
      s.stage = 2;
      s.detail = 'hôm nay: 3/10';
      s.redis = s.redis.map((x) => (x.startsWith('rl:') ? 'rl:lan:12-12 = 3' : x));
      s.redisHl = 1;
      s.hl = ['notif', 'redis'];
      go('redis', 'ev', [{ text: 'quota tx', tone: 'kernel' }, { text: '3/10', tone: 'ok' }]);
    },
  );

  r.step(
    {
      title: 'Dựng nội dung từ template, ghi log "queued", đẩy vào queue',
      note: (
        <>
          <p>
            Template <code>order_shipped/push/vi</code> và <code>order_shipped/email/vi</code> được điền dữ liệu: push là một dòng ngắn, email
            là HTML đầy đủ. Mỗi kênh một bản ghi log (<code>n_501</code>, <code>n_502</code>, trạng thái <code>queued</code>) rồi một message
            vào queue tương ứng.
          </p>
          <p>
            Offset đã commit sau khi lưu inbox. Router khoá dòng pending, ghi log và outbox có notification_id tất định rồi đổi inbox sang routed trong <b>cùng transaction</b>. Crash trước commit thì rollback và chạy lại toàn bộ; crash sau commit thì job vẫn ở outbox. Relay chỉ đánh dấu published sau broker confirm; publish lại có thể trùng nhưng không mất job giữa DB và broker. Job giờ yên lặng vẫn pending với run_at ở thời điểm cho phép.
          </p>
        </>
      ),
      code: 'notify:@fan',
      log: [log.app('render order_shipped/{push,email}/vi'), log.app('log n_501 push queued · n_502 email queued')],
    },
    () => {
      s.stage = 4;
      s.detail = 'n_501 → push · n_502 → email';
      s.redisHl = -1;
      s.qs.push = ['501'];
      s.qs.email = ['502'];
      s.rows = [
        { id: 'n_501', ch: 'push', status: 'queued', tries: 0, tone: 'muted' },
        { id: 'n_502', ch: 'email', status: 'queued', tries: 0, tone: 'muted' },
      ];
      s.hl = ['notif', 'pushq', 'emailq', 'track'];
      go('pushq', 'push', [{ text: 'push', tone: 'app' }, { text: 'n_501', tone: 'dns' }]);
      st('Đã xếp hàng 2 kênh. SMS không có gì vì Lan đã tắt', 'app');
    },
  );

  /* ================= 7. Gửi ================= */
  r.step(
    {
      title: 'Push worker lấy n_501, kiểm tra đã gửi chưa',
      note: (
        <p>
          Trước khi gọi APNs, worker xem <code>n_501</code> đã ở trạng thái <code>sent</code> chưa. Đây là lớp chống trùng thứ hai: nếu lần
          trước worker gửi thành công nhưng chết trước khi ack message, message được giao lại và lần này sẽ bị bỏ qua. Vẫn còn một khe nhỏ
          (provider nhận rồi, worker chết trước khi ghi log). Collapse key chỉ thay thế thông báo còn chờ phù hợp, không xoá thông báo đã giao và không bảo đảm đúng một lần. Dùng provider idempotency nếu có; với push cần chấp nhận khả năng trùng hoặc app dedup theo notification_id.
        </p>
      ),
      code: 'notify:@pull,@idem',
      log: log.app('push-worker: n_501 status = queued → gửi'),
    },
    () => {
      s.phase = 6;
      s.stage = 5;
      s.detail = '';
      s.qs.push = [];
      s.work.push = 'n_501…';
      s.hl = ['pushq', 'pushw', 'track'];
      s.rowHl = 0;
      go('pushw', 'push', [{ text: 'job', tone: 'app' }, { text: 'n_501', tone: 'dns' }]);
    },
  );

  if (!fail) {
    r.step(
      {
        title: 'APNs trả 200: push tới máy Lan',
        note: (
          <p>
            Worker gửi qua kết nối HTTP/2 giữ sẵn tới APNs (một kết nối chở hàng nghìn request song song). APNs trả <code>200</code> và lo phần
            còn lại: đẩy xuống iPhone qua kết nối lâu dài mà máy luôn giữ với Apple. Worker ghi <code>sent</code>.
          </p>
        ),
        code: 'notify:@send,@ok',
        log: [log.net('POST api.push.apple.com/3/device/<token> → 200'), log.ok('n_501 → sent')],
      },
      () => {
        s.hl = ['pushw', 'apns', 'track'];
        s.prov.apns = { text: '200 OK', tone: 'ok' };
        s.work.push = 'rảnh';
        s.rows[0] = { ...s.rows[0], status: 'sent', tries: 1, tone: 'ok' };
        s.phone.push = [PUSH_TEXT];
        s.stats.sent = 1;
        go('apns', 'push', [{ text: 'HTTP/2', tone: 'net' }, { text: '200', tone: 'ok' }]);
        st('Push đã tới máy Lan', 'ok');
      },
    );
  } else {
    r.step(
      {
        title: 'APNs trả 503: lỗi tạm thời → retry sau 1 giây',
        note: (
          <>
            <p>
              APNs đang quá tải, trả <code>503</code>. Đây là lỗi <b>tạm thời</b>: thử lại có thể thành công. Worker không thử lại ngay trong
              vòng lặp (sẽ dồn tải lên provider đang yếu), mà đẩy job vào <b>retry queue</b> với độ trễ 1 giây, <code>attempts = 1</code>, rồi
              rảnh tay xử lý job khác.
            </p>
            <p className="muted">
              Phân biệt với lỗi <b>vĩnh viễn</b>: <code>410 Unregistered</code> (Lan đã gỡ app) thì xoá token, không retry; <code>400</code>{' '}
              (payload sai) thì retry bao nhiêu cũng vô ích.
            </p>
          </>
        ),
        code: 'notify:@retry',
        log: [log.warn('APNs → 503 Service Unavailable'), log.app('retry n_501 attempts=1 delay=1s')],
      },
      () => {
        s.hl = ['pushw', 'apns', 'retry', 'track'];
        s.prov.apns = { text: '503 ✗', tone: 'danger' };
        s.work.push = 'rảnh';
        s.qs.retry = ['501'];
        s.rows[0] = { ...s.rows[0], status: 'retrying', tries: 1, tone: 'kernel' };
        s.stats.retry = 1;
        go('retry', 'push', [{ text: 'retry', tone: 'kernel' }, { text: 'n_501 · 1s', tone: 'dns' }]);
        st('Lỗi tạm thời: retry có độ trễ, không thử dồn dập', 'danger');
      },
    );
    r.step(
      {
        title: 'Lần 2 và lần 3: vẫn 503, chờ 2s rồi 4s (+ jitter)',
        note: (
          <p>
            Sau 1 giây job quay lại push queue, gửi lại, vẫn <code>503</code>. Lần tiếp theo chờ 2 giây, rồi 4 giây: <b>exponential backoff</b>,
            cộng thêm một chút ngẫu nhiên (jitter) để hàng nghìn job lỗi cùng lúc không quay lại cùng một giây và đè sập provider lần nữa (bài{' '}
            <a href="#/lesson/retry-backoff">Retry & backoff</a>). Khi tỉ lệ lỗi cao, nên ngắt hẳn bằng{' '}
            <a href="#/lesson/circuit-breaker">circuit breaker</a> thay vì để từng job tự thử.
          </p>
        ),
        code: 'notify:@requeue',
        log: [log.warn('n_501 attempt 2 → 503, delay 2s'), log.warn('n_501 attempt 3 → 503, delay 4s')],
      },
      () => {
        s.hl = ['retry', 'pushq', 'pushw', 'apns'];
        s.qs.retry = ['501'];
        s.rows[0] = { ...s.rows[0], tries: 3 };
        s.stats.retry = 3;
        go('apns', 'push', [{ text: 'try 3', tone: 'kernel' }, { text: '503', tone: 'danger' }]);
      },
    );
    r.step(
      {
        title: 'Hết lượt: vào DLQ, đánh dấu failed',
        note: (
          <>
            <p>
              <code>attempts</code> đã đạt 3. Job vào <b>DLQ</b> và log ghi <code>failed</code>. DLQ không phải thùng rác: có cảnh báo khi nó dài
              ra, người trực xem nguyên nhân, và khi APNs ổn định lại có thể <b>phát lại</b> (replay) toàn bộ DLQ vào push queue.
            </p>
            <p>
              Lan vẫn được báo nhờ <b>email</b> đi trên đường riêng, không bị kéo theo. Với tin quan trọng, có thể cấu hình kênh dự phòng: push
              thất bại thì gửi SMS.
            </p>
          </>
        ),
        code: 'notify:@dlq',
        log: [log.warn('n_501 → DLQ (3/3 lần thất bại)'), log.warn('alert: dlq.push.size > 0')],
      },
      () => {
        s.hl = ['retry', 'dlq', 'track'];
        s.qs.retry = [];
        s.qs.dlq = ['501'];
        s.rows[0] = { ...s.rows[0], status: 'failed', tone: 'danger' };
        s.stats.dlq = 1;
        go('dlq', 'push', [{ text: 'DLQ', tone: 'danger' }, { text: 'n_501', tone: 'dns' }]);
        st('Push thất bại có kiểm soát: không mất dấu, có thể phát lại', 'danger');
      },
    );
  }

  r.step(
    {
      title: 'Email worker gửi n_502 qua SMTP',
      note: (
        <p>
          Song song, email worker lấy <code>n_502</code> và gửi qua dịch vụ email (SMTP/SES): <code>250 OK</code> nghĩa là máy chủ nhận đã
          chấp nhận thư, <b>chưa</b> có nghĩa là thư vào hộp Inbox (có thể vào spam, có thể bị trả lại sau). Vì vậy trạng thái chỉ là{' '}
          <code>sent</code>; <code>delivered</code> phải đợi provider báo lại.
        </p>
      ),
      code: 'notify:@workerhead',
      log: [log.net('SMTP RCPT TO:<lan@…> → 250 OK'), log.ok('n_502 → sent')],
    },
    () => {
      s.hl = ['emailq', 'emailw', 'smtp', 'track'];
      s.qs.email = [];
      s.prov.smtp = { text: '250 OK', tone: 'ok' };
      s.rows[1] = { ...s.rows[1], status: 'sent', tries: 1, tone: 'ok' };
      s.rowHl = 1;
      s.phone.email = ['Đơn hàng #8812 đã được giao cho đơn vị vận chuyển'];
      s.stats.sent += 1;
      go('smtp', 'email', [{ text: 'SMTP', tone: 'net' }, { text: '250', tone: 'ok' }]);
      st(fail ? 'Email tới nơi dù push đang lỗi: mỗi kênh một đường riêng' : 'Cả push và email đã gửi', 'ok');
    },
  );

  r.step(
    {
      title: 'Theo dõi giao nhận: webhook delivered / opened',
      note: (
        <>
          <p>
            Provider gọi webhook <code>POST /v1/providers/ses/callback</code>: thư đã tới (<code>delivered</code>), sau đó Lan mở thư (
            <code>opened</code>, nhờ pixel theo dõi hoặc link có mã). Push thì app tự báo "đã mở" khi Lan bấm vào. Log cập nhật trạng thái.
          </p>
          <p className="muted">
            Webhook cũng có thể đến trùng hoặc sai thứ tự (opened trước delivered): chỉ cho trạng thái <b>tiến lên</b>, không lùi.
          </p>
        </>
      ),
      code: at('api.txt', 'POST /v1/providers/{name}/callback', '-- status:'),
      log: log.ok('webhook ses: n_502 delivered → opened'),
    },
    () => {
      s.hl = ['smtp', 'track'];
      s.rows[1] = { ...s.rows[1], status: 'opened', tone: 'ok' };
      if (!fail) s.rows[0] = { ...s.rows[0], status: 'delivered' };
      s.rowHl = 1;
      go('track', 'email', [{ text: 'webhook', tone: 'net' }, { text: 'opened', tone: 'ok' }]);
    },
  );

  /* ================= 8. Scale ================= */
  r.step(
    {
      title: 'Đi sâu: điểm nghẽn và cách gỡ',
      note: (
        <ul>
          <li>
            <b>Campaign 20 triệu tin</b>: tách topic ưu tiên cao/thấp; worker marketing autoscale theo lag; tin giao dịch có worker riêng không
            bao giờ bị chiếm.
          </li>
          <li>
            <b>Provider giới hạn tốc độ</b> (SES vài trăm thư/s, nhà mạng giới hạn SMS): token bucket theo provider ở worker; vượt thì để queue
            dài ra (<a href="#/lesson/backpressure">backpressure</a>), đừng để provider trả 429 hàng loạt.
          </li>
          <li>
            <b>Provider sập lâu</b>: circuit breaker mở, job vào DLQ hoặc chuyển provider dự phòng (FCM ↔ provider SMS thứ hai).
          </li>
          <li>
            <b>Token chết</b>: xoá khi nhận 410; dọn token không thấy máy online sau 60 ngày.
          </li>
          <li>
            <b>Notification service</b> stateless, scale theo số partition của topic <code>events</code> (bài <a href="#/lesson/kafka">Kafka</a>).
          </li>
        </ul>
      ),
      log: log.app('deep dive: ưu tiên, rate limit provider, failover, token'),
    },
    () => {
      s.phase = 7;
      s.pkt = null;
      s.rowHl = -1;
      s.hl = ['pushq', 'emailq', 'smsq', 'pushw', 'emailw', 'smsw'];
      st('Cách ly theo kênh và theo ưu tiên là chìa khoá để chịu đỉnh', 'app');
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Sự kiện nghiệp vụ → Kafka → Notification service (chống trùng bằng key nguyên tử, tuỳ chọn, giờ yên lặng, rate limit, template) →
            queue riêng từng kênh → worker gọi provider, retry có backoff, DLQ khi hết lượt → log trạng thái và webhook.
          </p>
          <p>
            Lần chạy này: nhận {s.stats.recv} sự kiện, chặn {s.stats.dup} bản trùng, gửi thành công {s.stats.sent} kênh, retry {s.stats.retry}{' '}
            lần, DLQ {s.stats.dlq}. Bật/tắt "provider lỗi" và "sự kiện trùng" trong Inputs để xem các nhánh còn lại.
          </p>
        </>
      ),
      log: log.ok(`xong: sent ${s.stats.sent}, dup chặn ${s.stats.dup}, dlq ${s.stats.dlq}`),
    },
    () => {
      s.hl = [];
      st(`Đang xem: provider ${fail ? 'lỗi' : 'ổn'}, sự kiện ${dup ? 'trùng' : 'một lần'}. Đổi Inputs để so sánh`, 'ok');
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const G: Record<Node, [number, number, number, number]> = {
  order: [15, 55, 110, 95],
  events: [15, 180, 110, 95],
  prefs: [15, 300, 110, 155],
  notif: [145, 55, 155, 220],
  redis: [145, 300, 155, 155],
  pushq: [320, 55, 120, 70],
  emailq: [320, 135, 120, 70],
  smsq: [320, 215, 120, 70],
  retry: [320, 300, 120, 70],
  dlq: [320, 385, 120, 70],
  pushw: [460, 55, 120, 70],
  emailw: [460, 135, 120, 70],
  smsw: [460, 215, 120, 70],
  apns: [600, 55, 145, 70],
  smtp: [600, 135, 145, 70],
  smsgw: [600, 215, 145, 70],
  track: [460, 300, 285, 155],
};
const AT: Record<Node, [number, number]> = {
  order: [70, 130],
  events: [70, 255],
  prefs: [70, 440],
  notif: [222, 255],
  redis: [222, 440],
  pushq: [380, 110],
  emailq: [380, 190],
  smsq: [380, 270],
  retry: [380, 355],
  dlq: [380, 440],
  pushw: [520, 110],
  emailw: [520, 190],
  smsw: [520, 270],
  apns: [672, 110],
  smtp: [672, 190],
  smsgw: [672, 270],
  track: [600, 440],
};
const WIRES: [Node, Node, [number, number], [number, number], Tone][] = [
  ['order', 'events', [70, 150], [70, 180], 'dns'],
  ['events', 'notif', [125, 228], [145, 228], 'dns'],
  ['notif', 'redis', [222, 275], [222, 300], 'kernel'],
  ['notif', 'prefs', [150, 275], [112, 300], 'net'],
  ['notif', 'pushq', [300, 90], [320, 90], 'app'],
  ['notif', 'emailq', [300, 170], [320, 170], 'app'],
  ['notif', 'smsq', [300, 250], [320, 250], 'app'],
  ['pushq', 'pushw', [440, 90], [460, 90], 'app'],
  ['emailq', 'emailw', [440, 170], [460, 170], 'app'],
  ['smsq', 'smsw', [440, 250], [460, 250], 'app'],
  ['pushw', 'apns', [580, 90], [600, 90], 'net'],
  ['emailw', 'smtp', [580, 170], [600, 170], 'net'],
  ['smsw', 'smsgw', [580, 250], [600, 250], 'net'],
  ['pushw', 'retry', [450, 125], [442, 330], 'kernel'],
  ['retry', 'dlq', [380, 370], [380, 385], 'danger'],
  ['smsw', 'track', [520, 285], [520, 300], 'muted'],
  ['smsgw', 'track', [672, 285], [672, 300], 'muted'],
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

function ReqView({ req }: { req: number }) {
  const ul: CSSProperties = { margin: '4px 0 0', paddingLeft: 18 };
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gap: 10 }}>
        <div style={card('dns')}>
          <b>Đề bài:</b> "Thiết kế hệ thống gửi push, email, SMS cho một sàn thương mại điện tử." Các service khác chỉ cần nói "báo cho Lan
          rằng đơn #8812 đang giao".
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 0.8fr', gap: 10 }}>
          <div style={card('app', req >= 1)}>
            <b>Chức năng</b>
            <ul style={ul}>
              <li>Nhận yêu cầu/sự kiện từ các service</li>
              <li>3 kênh: push (iOS/Android), email, SMS</li>
              <li>Tôn trọng tuỳ chọn: tắt kênh, giờ yên lặng</li>
              <li>Template theo loại, kênh, ngôn ngữ</li>
              <li>Theo dõi: đã gửi, đã nhận, đã mở</li>
            </ul>
          </div>
          <div style={card('kernel', req >= 2)}>
            <b>Phi chức năng</b>
            <ul style={ul}>
              <li>Tin giao dịch không mất, tới trong vài giây</li>
              <li>Không gửi trùng</li>
              <li>Không spam: giới hạn số tin mỗi người</li>
              <li>Chịu được provider chậm/lỗi</li>
              <li>Chịu đỉnh campaign hàng chục triệu tin</li>
            </ul>
          </div>
          <div style={card('muted', req >= 1)}>
            <b>Ngoài phạm vi</b>
            <ul style={ul}>
              <li>Công cụ soạn campaign</li>
              <li>A/B test nội dung</li>
              <li>Chat trong app</li>
            </ul>
          </div>
        </div>
        <div style={{ ...card('ok', req >= 2), fontSize: 14 }}>
          <b>Câu hỏi nên hỏi lại:</b> bao nhiêu tin mỗi ngày, đỉnh bao nhiêu? tin nào bắt buộc tới (OTP) và tin nào bỏ được? được phép trễ bao
          lâu? có phải hỗ trợ nhiều ngôn ngữ không?
        </div>
      </div>
    </Html>
  );
}

function EstView({ n }: { n: number }) {
  const th: CSSProperties = { textAlign: 'left', padding: '4px 8px', color: 'var(--muted)', fontWeight: 400 };
  const td: CSSProperties = { padding: '5px 8px', borderTop: '1px solid var(--line-2)', verticalAlign: 'top' };
  const fresh = n === 2 ? [0, 1] : n === 3 ? [2] : [3, 4, 5];
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ ...card('dns'), padding: '6px 10px' }}>
        <div style={{ marginBottom: 4 }}>
          <b>Giả định:</b> 50 triệu thông báo/ngày · campaign 20 triệu push trong 10 phút · SMS ~$0.01/tin · giữ log 90 ngày
        </div>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
          <thead>
            <tr>
              <th style={{ ...th, width: 125 }}>Đại lượng</th>
              <th style={{ ...th, width: 230 }}>Phép tính</th>
              <th style={{ ...th, width: 180 }}>Kết quả</th>
              <th style={th}>→ Hệ quả thiết kế</th>
            </tr>
          </thead>
          <tbody>
            {EST_ROWS.map((row, i) => (
              <tr
                key={row.what}
                style={{
                  opacity: i < n ? 1 : 0.15,
                  background: fresh.includes(i) ? 'color-mix(in srgb, var(--c-dns) 14%, transparent)' : undefined,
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
      <div style={{ ...card('muted'), marginTop: 10, fontSize: 14 }}>
        <b>Trung bình nói dối:</b> ~{qps(E.avg)}/s nghe nhỏ, nhưng hệ thống phải được thiết kế cho đỉnh 33k/s và cho ngày provider sập. Hỏi luôn: "đỉnh
        lớn nhất là bao nhiêu, và đến từ đâu?"
      </div>
    </Html>
  );
}

function ApiView({ hl }: { hl: 'api' | 'schema' }) {
  const m = (method: string, tone: Tone) => (
    <span
      style={{
        fontFamily: 'var(--mono)',
        fontSize: 11.5,
        padding: '0 6px',
        borderRadius: 5,
        background: `var(--c-${tone})`,
        color: 'var(--bg)',
        marginRight: 6,
      }}
    >
      {method}
    </span>
  );
  const mono: CSSProperties = { fontFamily: 'var(--mono)', fontSize: 12 };
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <div style={card('app', hl === 'api')}>
          <b>API</b>
          <div style={{ marginTop: 6 }}>
            {m('POST', 'app')}
            <span style={mono}>/v1/notifications</span>
          </div>
          <div style={{ ...mono, color: 'var(--c-dns)', margin: '2px 0 0 10px' }}>Idempotency-Key: order.shipped:8812</div>
          <div style={{ ...mono, color: 'var(--muted)', margin: '2px 0 0 10px' }}>{'{ user_id, type, priority, data }'}</div>
          <div style={{ ...mono, margin: '2px 0 8px 10px' }}>→ 202 Accepted {'{ notification_id }'}</div>
          <div>
            {m('GET', 'ok')}
            {m('PUT', 'kernel')}
            <span style={mono}>/v1/users/{'{id}'}/preferences</span>
          </div>
          <div style={{ marginTop: 8 }}>
            {m('POST', 'app')}
            <span style={mono}>/v1/providers/{'{name}'}/callback</span>
          </div>
          <div style={{ ...mono, color: 'var(--muted)', margin: '2px 0 0 10px' }}>delivered · bounced · opened</div>
          <div style={{ marginTop: 10, fontSize: 14 }}>
            <b>202</b> = đã nhận và xếp hàng, chưa gửi. Bên gọi không phải chờ Apple hay nhà mạng.
          </div>
        </div>
        <div style={card('kernel', hl === 'schema')}>
          <b>Dữ liệu</b>
          <div style={{ ...mono, marginTop: 6, lineHeight: 1.55 }}>
            <div>
              <b>user_prefs</b>(user, channel, category, enabled, quiet)
            </div>
            <div>
              <b>devices</b>(user, platform, token, last_seen)
            </div>
            <div>
              <b>templates</b>(type, channel, locale, title, body)
            </div>
            <div>
              <b>notification_log</b>(id, user, channel, status, attempts)
            </div>
            <div style={{ color: 'var(--muted)' }}>&nbsp; chia theo ngày, TTL 90 ngày</div>
          </div>
          <div style={{ marginTop: 8, fontSize: 14 }}>
            Vòng đời: <span style={mono}>queued → sent → delivered → opened</span>
            <br />
            hoặc <span style={mono}>retrying → failed (DLQ)</span>
          </div>
        </div>
      </div>
    </Html>
  );
}

function SidePanel({ s }: { s: S }) {
  const note: CSSProperties = {
    border: '1.5px solid var(--c-app)',
    borderRadius: 8,
    padding: '2px 6px',
    background: 'var(--panel)',
    fontSize: 13,
    lineHeight: 1.3,
    marginTop: 4,
  };
  return (
    <Html x={760} y={52} w={190} h={408}>
      <div style={{ display: 'grid', gap: 8 }}>
        <div style={{ border: '2px solid var(--c-hw)', borderRadius: 18, padding: '6px 8px', background: 'var(--panel-2)', minHeight: 196 }}>
          <div style={{ textAlign: 'center', color: 'var(--muted)', fontSize: 13 }}>Điện thoại của Lan · 14:05</div>
          <div style={{ fontSize: 13, marginTop: 4, color: 'var(--muted)' }}>Push</div>
          {s.phone.push.length ? (
            s.phone.push.map((t, i) => (
              <div key={i} style={note}>
                <b>Shop</b> {t}
              </div>
            ))
          ) : (
            <div style={{ fontSize: 13, fontStyle: 'italic', color: 'var(--muted)' }}>(chưa có)</div>
          )}
          <div style={{ fontSize: 13, marginTop: 6, color: 'var(--muted)' }}>Email</div>
          {s.phone.email.length ? (
            s.phone.email.map((t, i) => (
              <div key={i} style={{ ...note, borderColor: 'var(--c-net)' }}>
                {t}
              </div>
            ))
          ) : (
            <div style={{ fontSize: 13, fontStyle: 'italic', color: 'var(--muted)' }}>(chưa có)</div>
          )}
          <div style={{ fontSize: 13, marginTop: 6, color: 'var(--muted)' }}>SMS: đã tắt</div>
        </div>
        <MiniTable
          title="Đếm"
          tone={s.stats.dlq ? 'danger' : 'ok'}
          head={[]}
          rows={[
            ['sự kiện nhận', String(s.stats.recv)],
            ['chặn trùng', String(s.stats.dup)],
            ['đã gửi', String(s.stats.sent)],
            ['retry / DLQ', `${s.stats.retry} / ${s.stats.dlq}`],
          ]}
        />
      </div>
    </Html>
  );
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const on = (n: Node) => s.shown.includes(n);
  const h = (n: Node) => s.hl.includes(n);
  const p = s.pkt;
  const mono: CSSProperties = { fontFamily: 'var(--mono)', fontSize: 11, lineHeight: 1.45 };
  const box = (n: Node, title: string, sub: string | undefined, tone: Tone, children?: ReactNode, dim?: boolean) => {
    if (!on(n)) return null;
    const [x, y, w, hh] = G[n];
    return (
      <Box key={n} x={x} y={y} w={w} h={hh} title={title} sub={sub} tone={tone} active={h(n)} dim={dim}>
        {children}
      </Box>
    );
  };
  const slots = (items: string[], tone: Tone) => (
    <Slots x={10} y={34} items={items.map((t) => ({ id: t, text: t, tone }))} capacity={3} slotW={32} slotH={24} />
  );
  const lines = (arr: string[], w: number, hh: number, hl = -1, tone: Tone = 'kernel') => (
    <Html x={8} y={46} w={w} h={hh}>
      <div style={mono}>
        {arr.map((t, i) => (
          <div
            key={i}
            style={{
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              background: i === hl ? `color-mix(in srgb, var(--c-${tone}) 25%, transparent)` : undefined,
            }}
          >
            {t}
          </div>
        ))}
      </div>
    </Html>
  );

  return (
    <Stage label="Thiết kế hệ thống thông báo">
      <PhaseBar phase={s.phase} />
      {s.view === 'req' && <ReqView req={s.req} />}
      {s.view === 'est' && <EstView n={s.est} />}
      {s.view === 'api' && <ApiView hl={s.apiHl} />}
      {s.view === 'arch' && (
        <>
          {WIRES.map(([a, b, f, t, tone]) =>
            on(a) && on(b) ? <Wire key={a + b} from={f} to={t} tone={tone} active={h(a) && h(b)} dashed={b === 'smsq' || a === 'smsq'} /> : null,
          )}
          {box('order', 'Order svc', 'phát sự kiện', 'app')}
          {box('events', 'Kafka', 'topic events', 'dns', <Slots x={10} y={52} items={s.events.map((e) => ({ id: e, text: e, tone: 'dns' as Tone }))} capacity={2} slotW={42} slotH={26} />)}
          {box('prefs', 'User DB', 'prefs · devices', 'net', lines(s.prefs, 94, 100, -1, 'net'))}
          {box(
            'notif',
            'Notify service',
            'stateless × N',
            'app',
            <Html x={8} y={46} w={139} h={166}>
              <div style={{ fontSize: 14, lineHeight: 1.45 }}>
                {STAGES.map((stg, i) => {
                  const bad = i === s.stageBad;
                  const done = i < s.stage || (i === s.stage && i === STAGES.length - 1);
                  const now = i === s.stage && !done;
                  return (
                    <div
                      key={stg}
                      style={{
                        color: bad ? 'var(--c-danger)' : done ? 'var(--c-ok)' : now ? 'var(--c-dns)' : 'var(--muted)',
                        fontWeight: now || bad ? 700 : 400,
                      }}
                    >
                      {bad ? '✗' : done ? '✓' : now ? '▶' : '·'} {i + 1}. {stg}
                    </div>
                  );
                })}
                {s.detail && (
                  <div style={{ ...mono, marginTop: 4, padding: '2px 4px', borderTop: '1px dashed var(--line-2)', whiteSpace: 'normal' }}>
                    {s.detail}
                  </div>
                )}
              </div>
            </Html>,
          )}
          {box('redis', 'DB', 'inbox · quota', 'kernel', lines(s.redis, 139, 100, s.redisHl))}
          {box('pushq', 'push queue', undefined, 'app', slots(s.qs.push, 'app'))}
          {box('emailq', 'email queue', undefined, 'app', slots(s.qs.email, 'app'))}
          {box('smsq', 'sms queue', undefined, 'app', slots(s.qs.sms, 'app'), true)}
          {box('retry', 'retry (delay)', undefined, 'kernel', slots(s.qs.retry, 'kernel'))}
          {box('dlq', 'DLQ', undefined, 'danger', slots(s.qs.dlq, 'danger'))}
          {box('pushw', 'push worker', s.work.push, 'dns')}
          {box('emailw', 'email worker', s.work.email, 'dns')}
          {box('smsw', 'sms worker', s.work.sms, 'dns', undefined, true)}
          {box('apns', 'APNs / FCM', s.prov.apns.text || 'push provider', s.prov.apns.tone === 'danger' ? 'danger' : 'net')}
          {box('smtp', 'SMTP / SES', s.prov.smtp.text || 'email provider', 'net')}
          {box('smsgw', 'SMS gateway', 'nhà mạng', 'net', undefined, true)}
          {box(
            'track',
            'notification_log',
            'trạng thái từng kênh',
            'muted',
            <Html x={8} y={46} w={269} h={100}>
              <table style={{ width: '100%', borderCollapse: 'collapse', ...mono, fontSize: 11.5 }}>
                <thead>
                  <tr style={{ color: 'var(--muted)', fontFamily: 'var(--hand)', fontSize: 13 }}>
                    <td style={{ padding: '1px 4px' }}>id</td>
                    <td style={{ padding: '1px 4px' }}>kênh</td>
                    <td style={{ padding: '1px 4px' }}>trạng thái</td>
                    <td style={{ padding: '1px 4px' }}>lần</td>
                  </tr>
                </thead>
                <tbody>
                  {s.rows.length === 0 ? (
                    <tr>
                      <td colSpan={4} style={{ padding: '2px 4px', color: 'var(--muted)', fontStyle: 'italic', fontFamily: 'var(--hand)' }}>
                        (trống)
                      </td>
                    </tr>
                  ) : (
                    s.rows.map((rw, i) => (
                      <tr
                        key={rw.id}
                        style={{
                          borderTop: '1px solid var(--line-2)',
                          background: i === s.rowHl ? 'color-mix(in srgb, var(--c-dns) 18%, transparent)' : undefined,
                        }}
                      >
                        <td style={{ padding: '2px 4px' }}>{rw.id}</td>
                        <td style={{ padding: '2px 4px' }}>{rw.ch}</td>
                        <td style={{ padding: '2px 4px', color: `var(--c-${rw.tone})`, fontWeight: 700 }}>{rw.status}</td>
                        <td style={{ padding: '2px 4px' }}>{rw.tries}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </Html>,
          )}
          {p && <Packet key={p.key} x={clampX(AT[p.at][0], p.layers, p.caption)} y={AT[p.at][1]} layers={p.layers} caption={p.caption} />}
          <SidePanel s={s} />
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
      <h2>1. Yêu cầu</h2>
      <ul>
        <li>
          <b>Chức năng</b>: nhận yêu cầu từ các service; gửi push (APNs/FCM), email, SMS; tôn trọng tuỳ chọn và giờ yên lặng; template theo
          loại/kênh/ngôn ngữ; theo dõi trạng thái.
        </li>
        <li>
          <b>Phi chức năng</b>: tin giao dịch không mất và nhanh; không gửi trùng; không spam; chịu được provider lỗi và đỉnh campaign.
        </li>
      </ul>

      <h2>2. Ước lượng</h2>
      <table>
        <thead>
          <tr>
            <th>Đại lượng</th>
            <th>Phép tính</th>
            <th>Kết quả</th>
            <th>Hệ quả</th>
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
              <td>{r.so}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>3. API và dữ liệu</h2>
      <pre>
        <code>{`POST /v1/notifications   Idempotency-Key: order.shipped:8812
     { user_id, type, priority, data }            → 202 Accepted { notification_id }
GET/PUT /v1/users/{id}/preferences
POST /v1/providers/{name}/callback                 ← webhook delivered/bounced/opened

user_prefs · devices · templates · notification_log (chia theo ngày, TTL 90 ngày)`}</code>
      </pre>

      <h2>4. Kiến trúc tổng thể</h2>
      <p>
        Service nghiệp vụ → Kafka <code>events</code> → Notification service (chống trùng → tuỳ chọn → rate limit → template → định tuyến) →
        queue riêng từng kênh → worker → provider. Lỗi tạm thời → retry queue có backoff; hết lượt → DLQ. Log trạng thái + webhook từ
        provider.
      </p>

      <h2>5. Đi sâu: không gửi trùng</h2>
      <p>Trùng có thể sinh ra ở mọi chặng, nên chống trùng cũng phải ở nhiều chặng:</p>
      <table>
        <thead>
          <tr>
            <th>Nguồn trùng</th>
            <th>Cách chặn</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Service gọi API retry sau timeout</td>
            <td>
              <code>Idempotency-Key</code> theo sự kiện nghiệp vụ
            </td>
          </tr>
          <tr>
            <td>Kafka giao lại (producer retry, consumer chết trước commit)</td>
            <td>
              Inbox PRIMARY KEY (event_id,user_id); chỉ commit offset sau khi INSERT bền vững; router ghi outbox và routed cùng transaction
            </td>
          </tr>
          <tr>
            <td>Worker gửi xong nhưng chết trước khi ack</td>
            <td>
              Kiểm tra <code>notification_log.status</code> theo <code>notification_id</code> trước khi gửi
            </td>
          </tr>
          <tr>
            <td>Khe nhỏ còn lại (gửi xong, chết trước khi ghi log)</td>
            <td>
              Provider idempotency nếu hỗ trợ, hoặc client dedup notification_id; collapse key chỉ gộp thông báo còn chờ, không chống trùng đã giao
            </td>
          </tr>
        </tbody>
      </table>
      <p>
        Kết luận: không có exactly-once xuyên qua hệ thống bên ngoài. Có at-least-once + idempotency ở từng chặng (bài{' '}
        <a href="#/lesson/idempotency-key">Idempotency key</a>, <a href="#/lesson/transactional-outbox">Transactional outbox</a>).
      </p>

      <h2>6. Đi sâu: không spam người dùng</h2>
      <ul>
        <li>Tuỳ chọn theo (kênh, loại): tắt email marketing vẫn nhận email đơn hàng.</li>
        <li>Giờ yên lặng theo múi giờ người dùng; tin ưu tiên cao (OTP, bảo mật) được miễn.</li>
        <li>
          Rate limit theo người dùng và theo loại (vd marketing 2/ngày), đếm bằng Redis <code>INCR</code> + TTL (bài{' '}
          <a href="#/lesson/rate-limiting">Rate limiting</a>).
        </li>
        <li>Gộp (digest): 20 lượt thích trong 10 phút thành một tin "An và 19 người khác…".</li>
      </ul>

      <h2>7. Đi sâu: retry, backoff, DLQ</h2>
      <ul>
        <li>
          Phân loại lỗi: tạm thời (5xx, 429, timeout) → retry; vĩnh viễn (410 token chết, 400 payload sai, email không tồn tại) → không retry.
        </li>
        <li>
          Retry qua <b>queue có độ trễ</b>, không ngủ trong worker; backoff mũ + jitter (bài <a href="#/lesson/retry-backoff">Retry & backoff</a>
          ).
        </li>
        <li>
          Quá số lần → DLQ + cảnh báo; có công cụ phát lại. Provider lỗi diện rộng → <a href="#/lesson/circuit-breaker">circuit breaker</a>,
          chuyển provider dự phòng.
        </li>
      </ul>

      <h2>8. Đánh đổi, điểm nghẽn</h2>
      <ul>
        <li>Một queue chung đơn giản hơn, nhưng một kênh chậm sẽ chặn mọi kênh: tách theo kênh và theo ưu tiên.</li>
        <li>Trạng thái "delivered" phụ thuộc provider: push chỉ biết "APNs đã nhận", email chỉ biết "máy chủ nhận đã chấp nhận".</li>
        <li>
          Đỉnh campaign: queue hấp thụ, worker autoscale theo lag (bài <a href="#/lesson/kafka">Kafka</a>,{' '}
          <a href="#/lesson/backpressure">Backpressure</a>), token bucket theo giới hạn của từng provider.
        </li>
        <li>Notification service là điểm tập trung: giữ nó stateless, scale theo số partition.</li>
      </ul>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"Kafka có exactly-once nên không cần chống trùng."</b> Exactly-once của Kafka chỉ trong phạm vi Kafka; gọi APNs là thế giới bên
          ngoài.
        </li>
        <li>
          <b>"Idempotency key = UUID ngẫu nhiên mỗi request."</b> Retry sẽ sinh UUID mới và lọt qua. Key phải gắn với sự kiện nghiệp vụ.
        </li>
        <li>
          <b>"Lỗi thì thử lại ngay vài lần."</b> Dồn tải vào provider đang yếu và chặn worker. Dùng retry queue có độ trễ.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`-- Kiểm tra inbox và công việc chưa publish (PostgreSQL)
SELECT event_id,user_id,status,run_at FROM notification_inbox WHERE status='pending';
SELECT job_id,topic FROM notification_outbox WHERE published_at IS NULL;

# Rate limit theo ngày
redis-cli INCR rl:lan:2026-12-12 && redis-cli EXPIRE rl:lan:2026-12-12 86400

# Độ trễ (lag) của consumer group: queue có đang dài ra không
kafka-consumer-groups.sh --bootstrap-server localhost:9092 --describe --group push-worker`}</code>
      </pre>
      <p>
        Cùng chặng: <a href="#/lesson/url-shortener">URL shortener</a>, <a href="#/lesson/news-feed">News feed</a>. Nền tảng:{' '}
        <a href="#/lesson/message-queue">Message queue</a>, <a href="#/lesson/rabbitmq">RabbitMQ</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'notification-system',
  section: 'design',
  level: 'Senior',
  order: 763,
  title: 'System design: hệ thống thông báo',
  short: 'Notification system',
  summary: 'Gửi push, email, SMS cho hàng triệu người: queue, worker, retry, chống gửi trùng và tôn trọng tuỳ chọn người dùng.',
  code: [
    { name: 'estimate', lang: 'go', source: '', variants: EST, caption: 'Ước lượng lưu lượng, đỉnh, chi phí' },
    { name: 'api.txt', lang: 'text', source: API_TXT, caption: 'API và mô hình dữ liệu' },
    { name: 'notify', lang: 'go', source: '', variants: NOTIFY, caption: 'Notification service và push worker (đã đơn giản hoá)' },
  ],
  inputs: [
    { key: 'fail', label: 'Provider push lỗi (APNs trả 503)', type: 'toggle', hint: 'Xem retry có backoff và DLQ' },
    { key: 'dup', label: 'Sự kiện bị gửi trùng', type: 'toggle', hint: 'Kafka giao lại cùng một sự kiện' },
  ],
  defaults: { fail: false, dup: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Service / queue theo kênh' },
    { tone: 'dns', label: 'Kafka / worker / bước hiện tại' },
    { tone: 'kernel', label: 'DB inbox, quota / retry' },
    { tone: 'net', label: 'Provider bên ngoài / User DB' },
    { tone: 'ok', label: 'Gửi thành công' },
    { tone: 'danger', label: 'Lỗi / trùng / DLQ' },
  ],
};

export default lesson;
