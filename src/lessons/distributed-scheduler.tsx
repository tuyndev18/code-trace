import type { CSSProperties, ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Packet, Stage, Wire, textWidth, type PacketLayer } from '../viz/primitives';

/* ================================================================
   Code hiển thị
   ================================================================ */

const SCHED: CodeFile['variants'] = {
  go: {
    file: 'scheduler.go',
    source: `// scheduler.go: một scheduler node: etcd lease + timer wheel + Kafka (lõi logic)
func (n *Node) OwnShard(ctx context.Context, shard int) error { «lease»
	lease, err := n.etcd.Grant(ctx, 10) // TTL 10 s, đếm ở phía etcd «lease»
	if err != nil {
		return err
	}
	key := fmt.Sprintf("/sched/shards/%03d", shard)
	resp, err := n.etcd.Txn(ctx). «lease»
		If(clientv3.Compare(clientv3.CreateRevision(key), "=", 0)). // chưa ai giữ «lease»
		Then(clientv3.OpPut(key, n.id, clientv3.WithLease(lease.ID))).Commit() «lease»
	if err != nil || !resp.Succeeded {
		return errTaken
	}
	epoch := resp.Header.Revision // fencing token: tăng mỗi lần đổi chủ «fence»
	n.db(shard).Exec(ctx, "UPDATE shard_owner SET epoch = $2 WHERE shard = $1 AND epoch < $2", shard, epoch) «fence»
	ka, _ := n.etcd.KeepAlive(ctx, lease.ID) // gia hạn mỗi ~3 s; kênh đóng = mất lease «lease»
	go n.loadLoop(ctx, shard, epoch, ka)
	return nil
}

func (n *Node) loadLoop(ctx context.Context, shard int, epoch int64, ka <-chan *clientv3.LeaseKeepAliveResponse) { «load»
	for m := minuteNow().Add(-time.Hour); ; m = m.Add(time.Minute) { // bắt đầu từ quá khứ: bù job lỡ «load»
		waitUntil(ctx, m.Add(-5*time.Minute))           // nạp trước 5 phút «load»
		rows := n.db(shard).Query(ctx, loadSQL, shard, m) // 1 bucket = 1 khoảng khoá chính «load»
		for _, j := range rows {
			n.wheel.Add(j.RunAt, func() { n.fire(ctx, shard, epoch, j) }) // O(1) «wheel»
		}
		if _, ok := <-ka; !ok { // mất lease: buông shard ngay «lease»
			n.wheel.DropShard(shard)
			return
		}
	}
}

func (n *Node) fire(ctx context.Context, shard int, epoch int64, j Job) { «fire»
	rec := &kgo.Record{Topic: j.Topic(), Key: []byte(j.TenantID), Value: j.Payload, «fire»
		Headers: []kgo.RecordHeader{{Key: "idem", Value: []byte(j.ID + ":" + j.RunAt.Format(time.RFC3339))}}} «fire,exec»
	if err := n.kafka.ProduceSync(ctx, rec).FirstErr(); err != nil { // chưa ack: lần nạp sau phát lại «fire»
		return
	}
	tx, _ := n.db(shard).Begin(ctx) // Kafka ack RỒI mới đánh dấu: chết giữa chừng = phát lại «next»
	defer tx.Rollback(ctx)
	tx.Exec(ctx, markFiredSQL, shard, j.Minute, epoch, j.ID) // WHERE epoch còn hợp lệ «next,fence»
	if j.Cron != "" { «next»
		next := cronexpr.MustParse(j.Cron).Next(j.RunAt) // tính từ run_at, KHÔNG từ now() «next»
		tx.Exec(ctx, insertNextSQL, shard, next, j.ID, j.TenantID, j.Cron, j.Payload) // ON CONFLICT DO NOTHING «next»
	}
	tx.Commit(ctx)
}

// Executor: Kafka giao at-least-once → chặn trùng bằng idempotency key «exec»
func (e *Executor) Handle(ctx context.Context, r *kgo.Record) error { «exec»
	key := header(r, "idem")
	if e.rdb.Exists(ctx, "done:"+key).Val() == 1 { // đã chạy xong «exec»
		return nil
	}
	if err := e.call(ctx, r.Value, key); err != nil { // webhook kèm Idempotency-Key «exec»
		return err
	}
	return e.rdb.Set(ctx, "done:"+key, 1, 48*time.Hour).Err() «exec»
}

// SAI: mọi worker cùng quét một bảng jobs mỗi giây «naive»
func naivePoll(ctx context.Context, db *pgxpool.Pool) { «naive»
	for range time.Tick(time.Second) { «naive»
		tx, _ := db.Begin(ctx) «naive»
		rows, _ := tx.Query(ctx, "SELECT id, payload FROM jobs WHERE status = 'pending' AND run_at <= now() ORDER BY run_at LIMIT 500 FOR UPDATE SKIP LOCKED") «naive»
		runAndMark(ctx, tx, rows) // UPDATE status từng job: ≥ 2 lần ghi mỗi job «naive»
		tx.Commit(ctx)
	}
}
`,
  },
  node: {
    file: 'scheduler.ts',
    source: `// scheduler.ts: một scheduler node: etcd lease + timer wheel + Kafka (etcd3, pg, kafkajs)
export async function ownShard(n: SchedNode, shard: number) { «lease»
  const lease = n.etcd.lease(10);                        // TTL 10 s, đếm ở phía etcd «lease»
  const key = \`/sched/shards/\${String(shard).padStart(3, "0")}\`;
  const res = await n.etcd.if(key, "Create", "==", 0)    // chưa ai giữ «lease»
    .then(lease.put(key).value(n.id)).commit(); «lease»
  if (!res.succeeded) throw new Error("taken");
  const epoch = Number(res.header.revision);             // fencing token: tăng mỗi lần đổi chủ «fence»
  await n.db(shard).query("UPDATE shard_owner SET epoch = $2 WHERE shard = $1 AND epoch < $2", [shard, epoch]); «fence»
  lease.on("lost", () => n.wheel.dropShard(shard));      // mất lease: buông shard ngay «lease»
  void loadLoop(n, shard, epoch);
}

async function loadLoop(n: SchedNode, shard: number, epoch: number) { «load»
  for (let m = minuteNow() - 3_600_000; n.owns(shard); m += 60_000) { // bắt đầu từ quá khứ: bù job lỡ «load»
    await sleepUntil(m - 5 * 60_000);                    // nạp trước 5 phút «load»
    const { rows } = await n.db(shard).query(LOAD_SQL, [shard, new Date(m)]); // 1 bucket «load»
    for (const j of rows) n.wheel.add(j.run_at, () => fire(n, shard, epoch, j)); // O(1) «wheel»
  }
}

async function fire(n: SchedNode, shard: number, epoch: number, j: Job) { «fire»
  await n.producer.send({ «fire»
    topic: j.priority > 1 ? "due-high" : "due-normal", acks: -1,
    messages: [{ key: j.tenant_id, value: j.payload, headers: { idem: \`\${j.job_id}:\${j.run_at.toISOString()}\` } }], «fire,exec»
  });                                                    // Kafka ack RỒI mới đánh dấu «fire»
  const c = await n.db(shard).connect(); «next»
  try {
    await c.query("BEGIN");
    await c.query(MARK_FIRED_SQL, [shard, j.run_minute, epoch, j.job_id]); // WHERE epoch còn hợp lệ «next,fence»
    if (j.cron) { «next»
      const next = CronExpressionParser.parse(j.cron, { currentDate: j.run_at }).next().toDate(); // từ run_at «next»
      await c.query(INSERT_NEXT_SQL, [shard, next, j.job_id, j.tenant_id, j.cron, j.payload]); // ON CONFLICT DO NOTHING «next»
    }
    await c.query("COMMIT");
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}

// Executor: Kafka giao at-least-once → chặn trùng bằng idempotency key «exec»
export async function handle(e: Executor, m: KafkaMessage) { «exec»
  const key = m.headers!.idem!.toString();
  if (await e.redis.exists("done:" + key)) return;       // đã chạy xong «exec»
  await e.call(m.value!, key);                           // webhook kèm Idempotency-Key «exec»
  await e.redis.set("done:" + key, "1", "EX", 172_800); «exec»
}

// SAI: mọi worker cùng quét một bảng jobs mỗi giây «naive»
setInterval(async () => { «naive»
  const c = await pool.connect(); «naive»
  await c.query("BEGIN"); «naive»
  const { rows } = await c.query("SELECT id, payload FROM jobs WHERE status = 'pending' AND run_at <= now() ORDER BY run_at LIMIT 500 FOR UPDATE SKIP LOCKED"); «naive»
  await runAndMark(c, rows);                             // UPDATE status từng job: ≥ 2 lần ghi «naive»
  await c.query("COMMIT");
  c.release();
}, 1000);
`,
  },
  java: {
    file: 'SchedulerNode.java',
    source: `// SchedulerNode.java: một scheduler node: etcd lease (jetcd) + timer wheel + spring-kafka
void ownShard(int shard) throws Exception { «lease»
  long leaseId = etcd.getLeaseClient().grant(10).get().getID(); // TTL 10 s, đếm ở phía etcd «lease»
  ByteSequence key = bs("/sched/shards/%03d".formatted(shard));
  TxnResponse r = etcd.getKVClient().txn() «lease»
      .If(new Cmp(key, Cmp.Op.EQUAL, CmpTarget.createRevision(0)))      // chưa ai giữ «lease»
      .Then(Op.put(key, bs(nodeId), PutOption.builder().withLeaseId(leaseId).build())).commit().get(); «lease»
  if (!r.isSucceeded()) throw new IllegalStateException("taken");
  long epoch = r.getHeader().getRevision();               // fencing token: tăng mỗi lần đổi chủ «fence»
  jdbc(shard).update("UPDATE shard_owner SET epoch = ? WHERE shard = ? AND epoch < ?", epoch, shard, epoch); «fence»
  etcd.getLeaseClient().keepAlive(leaseId, onLost(() -> wheel.dropShard(shard))); // mất lease: buông ngay «lease»
  loader.submit(() -> loadLoop(shard, epoch));
}

void loadLoop(int shard, long epoch) { «load»
  for (Instant m = minuteNow().minus(1, HOURS); owns(shard); m = m.plus(1, MINUTES)) { // từ quá khứ: bù job lỡ «load»
    sleepUntil(m.minus(5, MINUTES));                      // nạp trước 5 phút «load»
    for (Job j : jdbc(shard).query(LOAD_SQL, JOB_MAPPER, shard, Timestamp.from(m))) // 1 bucket «load»
      wheel.add(j.runAt(), () -> fire(shard, epoch, j));  // O(1) «wheel»
  }
}

void fire(int shard, long epoch, Job j) { «fire»
  var rec = new ProducerRecord<>(j.topic(), j.tenantId(), j.payload()); «fire»
  rec.headers().add("idem", (j.id() + ":" + j.runAt()).getBytes(UTF_8)); «fire,exec»
  kafka.send(rec).join();                                 // Kafka ack RỒI mới đánh dấu «fire»
  tx(shard).executeWithoutResult(s -> { «next»
    jdbc(shard).update(MARK_FIRED_SQL, shard, j.minute(), epoch, j.id()); // WHERE epoch còn hợp lệ «next,fence»
    if (j.cron() != null) { «next»
      Instant next = CronExpression.parse(j.cron()).next(j.runAt().atZone(UTC)).toInstant(); // từ run_at «next»
      jdbc(shard).update(INSERT_NEXT_SQL, shard, next, j.id(), j.tenantId(), j.cron(), j.payload()); // ON CONFLICT DO NOTHING «next»
    }
  });
}

// Executor: Kafka giao at-least-once → chặn trùng bằng idempotency key «exec»
@KafkaListener(topics = {"due-high", "due-normal"}) «exec»
void handle(ConsumerRecord<String, byte[]> r) { «exec»
  String key = new String(r.headers().lastHeader("idem").value(), UTF_8);
  if (Boolean.TRUE.equals(redis.hasKey("done:" + key))) return; // đã chạy xong «exec»
  client.call(r.value(), key);                            // webhook kèm Idempotency-Key «exec»
  redis.opsForValue().set("done:" + key, "1", Duration.ofHours(48)); «exec»
}

// SAI: mọi worker cùng quét một bảng jobs mỗi giây «naive»
@Scheduled(fixedRate = 1000) @Transactional «naive»
void naivePoll() { «naive»
  var rows = jdbc.queryForList("SELECT id, payload FROM jobs WHERE status = 'pending' AND run_at <= now() ORDER BY run_at LIMIT 500 FOR UPDATE SKIP LOCKED"); «naive»
  runAndMark(rows);                                       // UPDATE status từng job: ≥ 2 lần ghi «naive»
}
`,
  },
  csharp: {
    file: 'SchedulerNode.cs',
    source: `// SchedulerNode.cs: một scheduler node: etcd lease (dotnet-etcd) + timer wheel + Confluent.Kafka
async Task OwnShard(int shard) «lease»
{
    var lease = await etcd.LeaseGrantAsync(new() { TTL = 10 });  // TTL 10 s, đếm ở phía etcd «lease»
    var key = ByteString.CopyFromUtf8($"/sched/shards/{shard:D3}");
    var r = await etcd.TransactionAsync(new TxnRequest «lease»
    {
        Compare = { new Compare { Key = key, Target = Compare.Types.CompareTarget.Create, CreateRevision = 0 } }, // chưa ai giữ «lease»
        Success = { new RequestOp { RequestPut = new() { Key = key, Value = ByteString.CopyFromUtf8(nodeId), Lease = lease.ID } } }, «lease»
    });
    if (!r.Succeeded) throw new InvalidOperationException("taken");
    var epoch = r.Header.Revision;                               // fencing token: tăng mỗi lần đổi chủ «fence»
    await Db(shard).ExecuteAsync("UPDATE shard_owner SET epoch = @epoch WHERE shard = @shard AND epoch < @epoch", new { shard, epoch }); «fence»
    _ = KeepAliveOrDrop(lease.ID, () => wheel.DropShard(shard)); // mất lease: buông ngay «lease»
    _ = LoadLoop(shard, epoch);
}

async Task LoadLoop(int shard, long epoch) «load»
{
    for (var m = MinuteNow().AddHours(-1); Owns(shard); m = m.AddMinutes(1)) // từ quá khứ: bù job lỡ «load»
    {
        await SleepUntil(m.AddMinutes(-5));                      // nạp trước 5 phút «load»
        foreach (var j in await Db(shard).QueryAsync<Job>(LoadSql, new { shard, minute = m })) // 1 bucket «load»
            wheel.Add(j.RunAt, () => Fire(shard, epoch, j));     // O(1) «wheel»
    }
}

async Task Fire(int shard, long epoch, Job j) «fire»
{
    var msg = new Message<string, byte[]> { Key = j.TenantId, Value = j.Payload, Headers = new() }; «fire»
    msg.Headers.Add("idem", Encoding.UTF8.GetBytes($"{j.Id}:{j.RunAt:O}")); «fire,exec»
    await producer.ProduceAsync(j.Topic, msg);                   // Kafka ack RỒI mới đánh dấu «fire»
    await using var tx = await Db(shard).BeginTransactionAsync(); «next»
    await tx.Connection!.ExecuteAsync(MarkFiredSql, new { shard, j.Minute, epoch, j.Id }, tx); // WHERE epoch hợp lệ «next,fence»
    if (j.Cron is not null) «next»
    {
        var next = CronExpression.Parse(j.Cron).GetNextOccurrence(j.RunAt)!.Value; // từ run_at, KHÔNG từ now «next»
        await tx.Connection!.ExecuteAsync(InsertNextSql, new { shard, next, j.Id, j.TenantId, j.Cron, j.Payload }, tx); // ON CONFLICT DO NOTHING «next»
    }
    await tx.CommitAsync();
}

// Executor: Kafka giao at-least-once → chặn trùng bằng idempotency key «exec»
async Task Handle(ConsumeResult<string, byte[]> r) «exec»
{
    var key = Encoding.UTF8.GetString(r.Message.Headers.GetLastBytes("idem"));
    if (await redis.KeyExistsAsync("done:" + key)) return;       // đã chạy xong «exec»
    await client.Call(r.Message.Value, key);                     // webhook kèm Idempotency-Key «exec»
    await redis.StringSetAsync("done:" + key, 1, TimeSpan.FromHours(48)); «exec»
}

// SAI: mọi worker cùng quét một bảng jobs mỗi giây «naive»
async Task NaivePoll(NpgsqlDataSource db) «naive»
{
    await using var c = await db.OpenConnectionAsync(); «naive»
    await using var tx = await c.BeginTransactionAsync(); «naive»
    var rows = await c.QueryAsync<Job>("SELECT id, payload FROM jobs WHERE status = 'pending' AND run_at <= now() ORDER BY run_at LIMIT 500 FOR UPDATE SKIP LOCKED", transaction: tx); «naive»
    await RunAndMark(c, tx, rows);                               // UPDATE status từng job: ≥ 2 lần ghi «naive»
    await tx.CommitAsync();
}
`,
  },
  rust: {
    file: 'scheduler.rs',
    source: `// scheduler.rs: một scheduler node: etcd lease (etcd-client) + timer wheel + rdkafka + sqlx
async fn own_shard(n: Arc<Node>, shard: i16) -> anyhow::Result<()> { «lease»
    let mut etcd = n.etcd.clone();
    let lease = etcd.lease_grant(10, None).await?;              // TTL 10 s, đếm ở phía etcd «lease»
    let key = format!("/sched/shards/{shard:03}");
    let r = etcd.txn(Txn::new() «lease»
        .when([Compare::create_revision(key.as_str(), CompareOp::Equal, 0)]) // chưa ai giữ «lease»
        .and_then([TxnOp::put(key.as_str(), n.id.as_str(), Some(PutOptions::new().with_lease(lease.id())))])).await?; «lease»
    anyhow::ensure!(r.succeeded(), "taken");
    let epoch = r.header().unwrap().revision();                 // fencing token: tăng mỗi lần đổi chủ «fence»
    sqlx::query("UPDATE shard_owner SET epoch = $2 WHERE shard = $1 AND epoch < $2") «fence»
        .bind(shard).bind(epoch).execute(n.db(shard)).await?; «fence»
    tokio::spawn(keep_alive_or_drop(n.clone(), lease.id(), shard)); // mất lease: buông ngay «lease»
    tokio::spawn(load_loop(n, shard, epoch));
    Ok(())
}

async fn load_loop(n: Arc<Node>, shard: i16, epoch: i64) { «load»
    let mut m = minute_now() - chrono::Duration::hours(1);       // từ quá khứ: bù job lỡ «load»
    while n.owns(shard) {
        sleep_until(m - chrono::Duration::minutes(5)).await;     // nạp trước 5 phút «load»
        let jobs: Vec<Job> = sqlx::query_as(LOAD_SQL).bind(shard).bind(m).fetch_all(n.db(shard)).await.unwrap_or_default(); // 1 bucket «load»
        for j in jobs {
            let n2 = n.clone();
            n.wheel.add(j.run_at, move || tokio::spawn(fire(n2, shard, epoch, j))); // O(1) «wheel»
        }
        m += chrono::Duration::minutes(1);
    }
}

async fn fire(n: Arc<Node>, shard: i16, epoch: i64, j: Job) -> anyhow::Result<()> { «fire»
    let idem = format!("{}:{}", j.id, j.run_at.to_rfc3339()); «fire,exec»
    let rec = FutureRecord::to(j.topic()).key(&j.tenant_id).payload(&j.payload) «fire»
        .headers(OwnedHeaders::new().insert(Header { key: "idem", value: Some(&idem) })); «fire»
    n.kafka.send(rec, Timeout::After(Duration::from_secs(5))).await.map_err(|(e, _)| e)?; // ack RỒI mới đánh dấu «fire»
    let mut tx = n.db(shard).begin().await?; «next»
    sqlx::query(MARK_FIRED_SQL).bind(shard).bind(j.minute).bind(epoch).bind(j.id).execute(&mut *tx).await?; // epoch hợp lệ «next,fence»
    if let Some(cron) = &j.cron { «next»
        let next = Schedule::from_str(cron)?.after(&j.run_at).next().unwrap(); // từ run_at, KHÔNG từ now «next»
        sqlx::query(INSERT_NEXT_SQL).bind(shard).bind(next).bind(j.id).bind(&j.tenant_id).bind(cron).bind(&j.payload) «next»
            .execute(&mut *tx).await?;                           // ON CONFLICT DO NOTHING «next»
    }
    tx.commit().await?;
    Ok(())
}

// Executor: Kafka giao at-least-once → chặn trùng bằng idempotency key «exec»
async fn handle(e: &Executor, key: String, payload: &[u8]) -> anyhow::Result<()> { «exec»
    let mut r = e.redis.clone();
    if r.exists::<_, bool>(format!("done:{key}")).await? { return Ok(()); } // đã chạy xong «exec»
    e.call(payload, &key).await?;                                // webhook kèm Idempotency-Key «exec»
    r.set_ex::<_, _, ()>(format!("done:{key}"), 1, 172_800).await?; «exec»
    Ok(())
}

// SAI: mọi worker cùng quét một bảng jobs mỗi giây «naive»
async fn naive_poll(db: &PgPool) -> sqlx::Result<()> { «naive»
    let mut tx = db.begin().await?; «naive»
    let rows: Vec<Job> = sqlx::query_as("SELECT id, payload FROM jobs WHERE status = 'pending' AND run_at <= now() ORDER BY run_at LIMIT 500 FOR UPDATE SKIP LOCKED").fetch_all(&mut *tx).await?; «naive»
    run_and_mark(&mut tx, rows).await?;                          // UPDATE status từng job: ≥ 2 lần ghi «naive»
    tx.commit().await
}
`,
  },
};

const SQL = `-- scheduler.sql (PostgreSQL). 16 cluster, mỗi cluster giữ 16 trong 256 shard logic
-- (1) NGÂY THƠ: một bảng 100 triệu hàng, mọi worker cùng quét mỗi giây
CREATE TABLE jobs (id bigint PRIMARY KEY, run_at timestamptz, status text, payload jsonb);
CREATE INDEX ON jobs (status, run_at);
SELECT id, payload FROM jobs
 WHERE status = 'pending' AND run_at <= now()
 ORDER BY run_at LIMIT 500
 FOR UPDATE SKIP LOCKED;                 -- rồi UPDATE status = 'running' / 'done'

-- (2) Chia theo shard + bucket phút; partition theo giờ để dọn rẻ
CREATE TABLE job_buckets (
  shard        smallint    NOT NULL,     -- hash(job_id) % 256
  run_minute   timestamptz NOT NULL,     -- date_trunc('minute', run_at)
  run_at       timestamptz NOT NULL,
  job_id       uuid        NOT NULL,
  tenant_id    bigint      NOT NULL,
  priority     smallint    NOT NULL DEFAULT 1,
  cron         text,                     -- NULL = chạy một lần
  payload      jsonb       NOT NULL,
  state        text        NOT NULL DEFAULT 'scheduled',  -- scheduled | fired | cancelled
  fired_epoch  bigint,                   -- fencing token của chủ shard lúc phát
  PRIMARY KEY (shard, run_minute, job_id)
) PARTITION BY RANGE (run_minute);
CREATE TABLE job_buckets_2026113009 PARTITION OF job_buckets
  FOR VALUES FROM ('2026-11-30 09:00+00') TO ('2026-11-30 10:00+00');
CREATE TABLE shard_owner (shard smallint PRIMARY KEY, epoch bigint NOT NULL);

-- (3) Loader: nạp trước 1 bucket = 1 partition, 1 khoảng khoá chính
SELECT job_id, run_at, tenant_id, priority, cron, payload FROM job_buckets
 WHERE shard = $1 AND run_minute = $2 AND state = 'scheduled';

-- (4) Bù khi nhận shard của node chết: mọi job quá hạn chưa phát
SELECT job_id, run_at, payload FROM job_buckets
 WHERE shard = $1 AND state = 'scheduled'
   AND run_minute BETWEEN now() - interval '1 hour' AND now();

-- (5) Sau khi Kafka ack: đánh dấu + tạo lần chạy kế, cùng shard → 1 transaction
BEGIN;
UPDATE job_buckets SET state = 'fired', fired_epoch = $3
 WHERE shard = $1 AND run_minute = $2 AND job_id = $4 AND state = 'scheduled'
   AND $3 >= (SELECT epoch FROM shard_owner WHERE shard = $1);  -- fencing
INSERT INTO job_buckets (shard, run_minute, run_at, job_id, tenant_id, cron, payload)
VALUES ($1, date_trunc('minute', $5), $5, $4, $6, $7, $8)       -- $5 = lần kế từ cron
ON CONFLICT DO NOTHING;                  -- phát lại không đẻ chuỗi trùng
COMMIT;

-- (6) Dọn: bỏ cả partition cũ thay vì DELETE từng hàng (không bloat, không vacuum)
DROP TABLE job_buckets_2026112909;
`;

const SRC: Record<string, string> = { 'scheduler.sql': SQL };

function at(file: string, ...needles: string[]): string {
  const lines = SRC[file].split('\n');
  const find = (n: string, from = 0) => {
    const i = lines.findIndex((l, kk) => kk >= from && l.includes(n));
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

/* ================================================================
   Số liệu (tính thật)
   ================================================================ */

const fmt = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const k = (n: number) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1).replace('.', ',')}M` : n >= 1000 ? `${(n / 1000).toFixed(n >= 1e4 ? 0 : 1).replace('.', ',')}k` : String(Math.round(n));

const E = (() => {
  const jobs = 100e6;
  const rowB = 400;
  const storeGB = (jobs * rowB * 2) / 1e9;
  const createPerS = 50e6 / 86_400;
  const execPerDay = 150e6;
  const execAvg = execPerDay / 86_400;
  const peakHour = 12e6;
  const atZero = peakHour * 0.3;
  const drainS = 60;
  const need = atZero / drainS;
  const dbWrites = 10_000;
  const naiveJobsPerS = dbWrites / 2;
  const naiveDrain = atZero / naiveJobsPerS;
  const execCap = 1000 / 0.1;
  const execNodes = Math.ceil(need / execCap) * 2;
  const schedNodes = 8;
  const shards = 256;
  const perNode = atZero / schedNodes;
  const produceS = perNode / 100_000;
  const otherMin = (peakHour * 0.7) / 59;
  const timersPerNode = (atZero + 4 * otherMin) / schedNodes;
  const ramMB = (timersPerNode * 120) / 1e6;
  const clusters = 16;
  return {
    jobs, rowB, storeGB, createPerS, execPerDay, execAvg, peakHour, atZero, drainS, need, dbWrites, naiveJobsPerS, naiveDrain,
    execCap, execNodes, schedNodes, shards, perNode, produceS, otherMin, timersPerNode, ramMB, clusters,
  };
})();

const EST_ROWS = [
  { what: 'Lưu trữ', calc: `100 triệu × ${E.rowB} B × 2 (index)`, val: `≈ ${E.storeGB} GB`, so: 'Vừa một máy về dung lượng; cái khó là số lần ghi' },
  { what: 'Tạo job', calc: '50 triệu/ngày ÷ 86.400 s', val: `≈ ${fmt(E.createPerS)}/s`, so: 'Nhẹ' },
  { what: 'Chạy trung bình', calc: '150 triệu lần/ngày ÷ 86.400 s', val: `≈ ${k(E.execAvg)}/s`, so: 'Nhẹ: trung bình đánh lừa' },
  { what: 'Đỉnh :00', calc: `${k(E.peakHour)} lần giờ 9h × 30% đúng 09:00:00`, val: `${k(E.atZero)} job cùng 1 giây`, so: 'Người dùng thích giờ tròn: đây mới là bài toán' },
  { what: 'Xả đỉnh trong 60 s', calc: `${k(E.atZero)} ÷ 60 s`, val: `${k(E.need)} job/s`, so: 'Một DB: × 2 lần ghi = 120k ghi/s, không nổi' },
  { what: 'Executor', calc: '1.000 lời gọi song song ÷ 100 ms', val: `${k(E.execCap)}/s mỗi node`, so: `${E.execNodes / 2} node cho đỉnh, ×2 dự phòng = ${E.execNodes}` },
  { what: 'Timer trong RAM', calc: `(${k(E.atZero)} + 4 × ${k(E.otherMin)}) ÷ ${E.schedNodes} × 120 B`, val: `≈ ${Math.round(E.ramMB)} MB mỗi node`, so: 'Nạp trước 5 phút vào RAM thoải mái' },
];

/* ================================================================
   Mô hình
   ================================================================ */

type Assign = 'lease' | 'static' | 'skip';
type Timer = 'wheel' | 'heap' | 'poll';
type Node = 'svc' | 'api' | 'store' | 'etcd' | 'sched' | 'kafka' | 'exec' | 'target';
type View = 'req' | 'est' | 'naive' | 'arch' | 'shards' | 'timer' | 'herd' | 'cost' | 'pv';

interface Stat {
  v: string;
  tone: Tone;
}
interface Pk {
  key: string;
  at: Node;
  layers: PacketLayer[];
  caption?: string;
  dy?: number;
}
interface NodeRow {
  id: string;
  shards: string;
  tone: Tone;
  note: string;
}
interface S {
  phase: number;
  view: View;
  req: number;
  est: number;
  naive: number;
  shown: Node[];
  hl: Node[];
  pkts: Pk[];
  rows: NodeRow[];
  bucket: string[][];
  owner: number[];
  dead: number;
  slow: number;
  shardTitle: string;
  shardNote: string;
  shardTone: Tone;
  timerStep: number;
  herdT: number;
  herdFair: boolean;
  cost: number;
  tiles: { due: Stat; backlog: Stat; delay: Stat; dup: Stat; writes: Stat };
  status: Stat;
}

const st = (v: string, tone: Tone = 'muted'): Stat => ({ v, tone });
const PHASES = ['Yêu cầu', 'Ước lượng', 'Ngây thơ', 'Kiến trúc', 'Chia việc', 'Đồng hồ', 'Đỉnh :00', 'Sự cố', 'Chi phí'];
const NODE_IDS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
const NODE_COLOR = ['var(--c-app)', 'var(--c-kernel)', 'var(--c-net)', 'var(--c-dns)', 'var(--c-hw)', 'var(--c-ok)', 'var(--c-pink)', 'var(--c-senior)'];

const ASSIGN_NAME: Record<Assign, string> = {
  lease: 'Lease theo shard (etcd) + fencing',
  static: 'Chia tĩnh: shard % số node',
  skip: 'Không chủ: mọi node SKIP LOCKED',
};
const TIMER_NAME: Record<Timer, string> = {
  wheel: 'Nạp trước 5′ + timer wheel',
  heap: 'Nạp trước 5′ + min-heap',
  poll: 'Poll DB mỗi giây',
};
const parseAssign = (v: unknown): Assign => (v === 'static' || v === 'skip' ? v : 'lease');
const parseTimer = (v: unknown): Timer => (v === 'heap' || v === 'poll' ? v : 'wheel');

/** Chủ mới của shard s sau khi node `dead` chết: rendezvous hashing đơn giản (bỏ node chết). */
function rehome(s: number, dead: number) {
  let best = -1;
  let bestW = -1;
  for (let n = 0; n < 8; n++) {
    if (n === dead) continue;
    const w = ((s + 1) * 2654435761 + (n + 1) * 40503) % 1000003;
    if (w > bestW) {
      bestW = w;
      best = n;
    }
  }
  return best;
}
const baseOwner = () => Array.from({ length: 256 }, (_, i) => i % 8);

function baseRows(assign: Assign): NodeRow[] {
  return NODE_IDS.map((id, i) => ({
    id: `node-${id}`,
    shards: assign === 'skip' ? 'quét cả 256' : `${i}, ${i + 8}, ${i + 16} … (32)`,
    tone: 'app' as Tone,
    note: assign === 'lease' ? 'lease ✓ epoch 41' : assign === 'static' ? 'cấu hình tĩnh' : 'poll + SKIP LOCKED',
  }));
}

function build(inputs: Record<string, unknown>) {
  const assign = parseAssign(inputs.assign);
  const timerIn = parseTimer(inputs.timer);
  const timer: Timer = assign === 'skip' ? 'poll' : timerIn;
  const crash = inputs.crash === true;
  const skew = inputs.skew === true;

  const r = recorder<S>({
    phase: 0,
    view: 'req',
    req: 0,
    est: 0,
    naive: 0,
    shown: [],
    hl: [],
    pkts: [],
    rows: baseRows(assign),
    bucket: [],
    owner: baseOwner(),
    dead: -1,
    slow: -1,
    shardTitle: '',
    shardNote: '',
    shardTone: 'muted',
    timerStep: 0,
    herdT: 0,
    herdFair: false,
    cost: 0,
    tiles: { due: st('—'), backlog: st('—'), delay: st('—'), dup: st('—'), writes: st('—') },
    status: st('Đề bài: hẹn giờ chạy 100 triệu job'),
  });
  const s = r.state;
  const say = (v: string, tone: Tone = 'muted') => {
    s.status = { v, tone };
  };

  /* ---------------- 1. Yêu cầu ---------------- */
  r.step({
    title: 'Đề bài: bộ lập lịch cho 100 triệu job hẹn giờ',
    note: (
      <>
        <p>
          Công ty có hàng chục dịch vụ cần "chạy việc này vào lúc kia": nhắc lịch hẹn, gia hạn gói tháng, gửi email marketing lúc 9h, thử lại
          webhook sau 5 phút, huỷ đơn chưa thanh toán sau 30 phút. Thay vì mỗi đội tự viết cron, ta xây <b>một dịch vụ lập lịch chung</b>.
        </p>
        <p>
          Đang giữ <b>100 triệu job</b>, mỗi ngày chạy 150 triệu lần. Bạn đang xem: chia việc = <b>{ASSIGN_NAME[assign]}</b>, đồng hồ ={' '}
          <b>{TIMER_NAME[timer]}</b>
          {assign === 'skip' && timerIn !== 'poll' ? ' (SKIP LOCKED buộc phải poll)' : ''}
          {crash ? ', có node chết lúc 08:59:58' : ''}
          {skew ? ', có node lệch đồng hồ' : ''}.
        </p>
      </>
    ),
    log: log.app('đề bài: distributed scheduler, 100M job'),
  });

  r.step(
    {
      title: 'Yêu cầu chức năng',
      note: (
        <>
          <p>
            API: tạo job (chạy một lần lúc <code>run_at</code>, hoặc lặp theo <code>cron</code>), huỷ, xem trạng thái. Đến giờ thì gọi đích
            (webhook HTTP hoặc message vào queue của dịch vụ) với payload đã lưu, thử lại khi lỗi.
          </p>
          <p>
            Ngữ nghĩa giao: <b>at-least-once</b>. Exactly-once giữa hai hệ thống qua mạng là không thể; ta hứa "ít nhất một lần" và đưa kèm{' '}
            <b>idempotency key</b> để phía nhận khử trùng.
          </p>
        </>
      ),
      log: log.app('chức năng: tạo/huỷ, một lần + cron, gọi đích, at-least-once'),
    },
    () => {
      s.req = 1;
    },
  );

  r.step(
    {
      title: 'Yêu cầu phi chức năng: SLO về độ đúng giờ',
      note: (
        <>
          <p>
            Không job nào được chạy <b>trước</b> run_at. Lúc bình thường, p99 trễ ≤ 2 s. Đợt :00 (hàng triệu job cùng giây) phải xả xong trong{' '}
            <b>60 s</b>, nhưng job ưu tiên cao (hết hạn OTP, thử lại thanh toán) vẫn ≤ 2 s. Không mất job đã ack, kể cả khi node chết.
          </p>
          <p>Một tenant đặt 2 triệu job lúc 9h không được làm trễ job của tenant khác: cần công bằng giữa các tenant.</p>
        </>
      ),
      log: log.app('SLO: không sớm · p99 ≤ 2 s · đỉnh :00 xả ≤ 60 s · không mất'),
    },
    () => {
      s.req = 2;
      say('Đúng giờ, không sớm, không mất, công bằng giữa các tenant', 'app');
    },
  );

  /* ---------------- 2. Ước lượng ---------------- */
  r.step(
    {
      title: `Ước lượng: ${E.storeGB} GB, ${k(E.execAvg)} lần chạy/s trung bình`,
      note: (
        <>
          <p>
            100 triệu hàng × {E.rowB} B, gấp đôi cho index: ~{E.storeGB} GB. Tạo ~{fmt(E.createPerS)} job/s, chạy ~{fmt(E.execAvg)} lần/s. Nhìn
            trung bình thì một Postgres là đủ.
          </p>
          <p>Nhưng lịch hẹn không rải đều: con người đặt giờ tròn. Trung bình ở đây là con số đánh lừa.</p>
        </>
      ),
      log: log.app(`${E.storeGB} GB · tạo ${fmt(E.createPerS)}/s · chạy ${fmt(E.execAvg)}/s TB`),
    },
    () => {
      s.phase = 1;
      s.view = 'est';
      s.est = 3;
      s.tiles.due = st(`${k(E.execAvg)}/s TB`, 'app');
    },
  );

  r.step(
    {
      title: `Đỉnh :00: ${k(E.atZero)} job đến hạn đúng 09:00:00`,
      note: (
        <>
          <p>
            Giờ cao điểm 9h có ~{k(E.peakHour)} lần chạy; khoảng 30% rơi đúng giây 09:00:00 (email marketing, báo cáo sáng, nhắc lịch "9 giờ").
            Tức <b>{fmt(E.atZero)} job cùng một giây</b>, cứ mỗi giờ tròn.
          </p>
          <p>
            Xả trong 60 s cần <b>{fmt(E.need)} job/s</b>. Nếu mỗi job cần 2 lần ghi DB (nhận việc, xong việc) thì là 120.000 ghi/s vào một chỗ.
            Đây là con số quyết định kiến trúc.
          </p>
        </>
      ),
      log: log.warn(`09:00:00 → ${fmt(E.atZero)} job · cần ${fmt(E.need)}/s`),
    },
    () => {
      s.est = 5;
      s.tiles.due = st(`${k(E.atZero)} lúc 09:00`, 'danger');
      s.tiles.writes = st('cần 120k/s', 'danger');
    },
  );

  r.step(
    {
      title: `Ước lượng máy: ${E.execNodes} executor, ${E.schedNodes} scheduler`,
      note: (
        <>
          <p>
            Executor gọi đích mất ~100 ms; mỗi node giữ 1.000 lời gọi song song (async I/O) → {k(E.execCap)}/s. Đỉnh cần {E.execNodes / 2}{' '}
            node, gấp đôi để dư cho lúc thử lại và node chết: <b>{E.execNodes}</b>.
          </p>
          <p>
            Scheduler: {E.shards} shard logic chia cho {E.schedNodes} node, mỗi node 32 shard. Giữ trong RAM mọi job của 5 phút tới chỉ tốn ~
            {Math.round(E.ramMB)} MB mỗi node.
          </p>
        </>
      ),
      log: log.ok(`executor ${E.execNodes} · scheduler ${E.schedNodes} × 32 shard · RAM ${Math.round(E.ramMB)} MB`),
    },
    () => {
      s.est = 7;
      say('Trung bình nhẹ, đỉnh :00 nặng gấp 35 lần: thiết kế cho đỉnh', 'ok');
    },
  );

  /* ---------------- 3. Ngây thơ ---------------- */
  r.step(
    {
      title: 'Thiết kế ngây thơ: một bảng jobs, 20 worker cùng quét',
      note: (
        <>
          <p>
            Bảng <code>jobs</code> có index <code>(status, run_at)</code>. 20 worker mỗi giây chạy{' '}
            <code>SELECT … WHERE status='pending' AND run_at &lt;= now() … FOR UPDATE SKIP LOCKED</code>, lấy 500 job, chạy, rồi UPDATE
            status. Ở 1.000 job/ngày đây là thiết kế tốt (xem bài <a href="/courses/capstone/scheduled-jobs">Gửi nhắc lịch</a>).
          </p>
          <p>Ở 100 triệu job và đỉnh 3,6 triệu/giây, cùng câu SQL đó gãy ở ba chỗ.</p>
        </>
      ),
      code: 'sched:@naive',
      log: log.app('20 worker × SELECT … SKIP LOCKED LIMIT 500 mỗi giây'),
    },
    () => {
      s.phase = 2;
      s.view = 'naive';
      s.naive = 1;
      say('Đúng ở quy mô nhỏ; giờ xem nó ở 09:00:00', 'muted');
    },
  );

  r.step(
    {
      title: `Gãy ①: xả 3,6 triệu job mất ${Math.round(E.naiveDrain / 60)} phút`,
      note: (
        <>
          <p>
            Một primary chịu ~{fmt(E.dbWrites)} lần ghi nhỏ/s. Mỗi job tốn ≥ 2 lần ghi (claim, done) → trần ~{fmt(E.naiveJobsPerS)} job/s, bất kể
            thêm bao nhiêu worker. {fmt(E.atZero)} job ÷ {fmt(E.naiveJobsPerS)}/s = <b>{fmt(E.naiveDrain)} s</b>: job 09:00 cuối cùng chạy lúc{' '}
            <b>09:12</b>. SLO 60 s vỡ gấp 12 lần.
          </p>
          <p>Thêm worker chỉ làm thêm người tranh nhau cùng một đầu index.</p>
        </>
      ),
      code: at('scheduler.sql', 'SELECT id, payload FROM jobs..FOR UPDATE SKIP LOCKED'),
      log: log.warn(`trần ${fmt(E.naiveJobsPerS)} job/s → job cuối chạy 09:12`),
    },
    () => {
      s.naive = 2;
      s.tiles.backlog = st(`${k(E.atZero)} → 12 phút`, 'danger');
      s.tiles.delay = st('p99 ≈ 11 phút', 'danger');
      s.tiles.writes = st('10k/s (trần)', 'danger');
      say('Trần ghi của một primary quyết định tốc độ xả, không phải số worker', 'danger');
    },
  );

  r.step(
    {
      title: 'Gãy ②: MVCC bloat, vacuum đuổi không kịp, query chậm dần',
      note: (
        <>
          <p>
            Mỗi UPDATE status trong Postgres tạo một phiên bản hàng mới; bản cũ thành dead tuple chờ vacuum. 7,2 triệu dead tuple trong 12 phút,
            index <code>(status, run_at)</code> phình, câu poll phải bước qua hàng nghìn mục đã chết trước khi gặp hàng sống: mỗi lần poll chậm
            từ 5 ms lên 800 ms.
          </p>
          <p>
            Gãy ③: xoá job cũ bằng <code>DELETE</code> lại thêm dead tuple. Và mọi thứ nằm trên <b>một</b> máy: primary chết là không job nào
            chạy.
          </p>
        </>
      ),
      code: at('scheduler.sql', 'CREATE INDEX ON jobs'),
      log: log.warn('dead tuples 7,2M · poll 5 ms → 800 ms · 1 điểm chết'),
    },
    () => {
      s.naive = 3;
      say('Một bảng, một index nóng, một máy: cả ba phải tách ra', 'danger');
    },
  );

  /* ---------------- 4. Kiến trúc ---------------- */
  r.step(
    {
      title: `Kiến trúc ①: chia ${E.shards} shard × bucket phút`,
      note: (
        <>
          <p>
            Khoá chính mới: <code>(shard, run_minute, job_id)</code> với <code>shard = hash(job_id) % 256</code>. 256 shard logic nằm trên{' '}
            {E.clusters} cluster Postgres (16 shard mỗi cluster); dời shard sang cluster khác khi cần mà không đổi hash.
          </p>
          <p>
            Câu hỏi "job nào đến hạn phút 09:00 của shard 37" giờ là <b>một khoảng khoá chính liền nhau</b>, không quét index toàn cục. Bảng
            partition theo giờ: dọn dữ liệu cũ là <code>DROP</code> cả partition, không DELETE, không bloat.
          </p>
        </>
      ),
      code: at('scheduler.sql', 'CREATE TABLE job_buckets (..PARTITION BY RANGE'),
      log: log.app(`+ job store: ${E.clusters} cluster PG · ${E.shards} shard · partition theo giờ`),
    },
    () => {
      s.phase = 3;
      s.view = 'arch';
      s.shown = ['svc', 'api', 'store'];
      s.hl = ['api', 'store'];
      s.bucket = [
        ['37', '09:00', 'j-9f1', 'scheduled'],
        ['37', '09:00', 'j-a07', 'scheduled'],
        ['37', '09:01', 'j-c3e', 'scheduled'],
      ];
      s.tiles = { due: st(`${k(E.atZero)} lúc 09:00`, 'app'), backlog: st('—'), delay: st('—'), dup: st('—'), writes: st(`${E.clusters} cluster`, 'ok') };
      say('Bucket theo phút: mỗi lần đọc là một khoảng khoá chính nhỏ', 'app');
    },
  );

  r.step(
    {
      title: `Kiến trúc ②: scheduler node ${assign === 'skip' ? 'cùng quét mọi shard' : 'giữ shard riêng'}`,
      note:
        assign === 'skip' ? (
          <>
            <p>
              Bạn chọn <b>không có chủ</b>: 8 node đều quét mọi shard bằng <code>SKIP LOCKED</code>. Không cần dịch vụ điều phối, node chết thì
              node khác tự nhặt việc. Cái giá sẽ lộ ra ở phần "Chia việc": 8 × 256 câu poll mỗi giây và không thể giữ timer trong RAM.
            </p>
          </>
        ) : assign === 'static' ? (
          <>
            <p>
              Bạn chọn <b>chia tĩnh</b>: node i giữ các shard có <code>shard % 8 = i</code>, ghi trong cấu hình. Không cần etcd. Mỗi node một
              mình phát job của shard mình, nên giữ timer trong RAM được.
            </p>
            <p className="muted">Câu hỏi để dành: node-c chết thì ai phát job của shard 2, 10, 18…?</p>
          </>
        ) : (
          <>
            <p>
              Mỗi shard có đúng <b>một chủ</b> tại một thời điểm, giữ bằng <b>lease trong etcd</b> (TTL 10 s, gia hạn mỗi 3 s). Chủ duy nhất
              nghĩa là chỉ một node phát job của shard đó: giữ timer trong RAM được, không ai tranh khoá trong DB.
            </p>
            <p>
              Lấy lease bằng transaction "tạo key nếu chưa có". Revision của etcd lúc đó là <b>epoch</b> (fencing token), tăng mỗi lần đổi
              chủ; DB từ chối mọi lần ghi mang epoch cũ.
            </p>
          </>
        ),
      code: assign === 'lease' ? 'sched:@lease,@fence' : 'sched:@load',
      log: log.app(assign === 'lease' ? '+ etcd 3 node · lease/shard TTL 10 s · epoch' : assign === 'static' ? '+ 8 node · shard % 8' : '+ 8 node · mọi node quét mọi shard'),
    },
    () => {
      s.shown.push('sched');
      if (assign === 'lease') s.shown.push('etcd');
      s.hl = assign === 'lease' ? ['etcd', 'sched', 'store'] : ['sched', 'store'];
      s.rows = baseRows(assign);
      say(assign === 'lease' ? 'Một shard, một chủ, có epoch' : assign === 'static' ? 'Một shard, một chủ, nhưng chủ cố định' : 'Không ai là chủ: ai rảnh thì nhặt', assign === 'skip' ? 'kernel' : 'app');
    },
  );

  r.step(
    {
      title: timer === 'poll' ? 'Kiến trúc ③: poll DB mỗi giây' : `Kiến trúc ③: nạp trước 5 phút vào ${timer === 'wheel' ? 'timer wheel' : 'min-heap'}`,
      note:
        timer === 'poll' ? (
          <>
            <p>
              Mỗi giây, với mỗi shard {assign === 'skip' ? '(cả 256)' : 'mình giữ'}, chạy câu lấy job đến hạn của bucket phút hiện tại rồi phát.
              Không giữ gì trong RAM. Độ chính xác ~1 s cộng thời gian query.
            </p>
            {assign === 'skip' && timerIn !== 'poll' && (
              <p className="muted">
                Bạn chọn {TIMER_NAME[timerIn]}, nhưng không có chủ shard thì hai node có thể cùng nạp một job vào RAM và cùng phát. Muốn giữ
                timer trong RAM phải có chủ duy nhất.
              </p>
            )}
          </>
        ) : (
          <>
            <p>
              Mỗi phút, loader đọc bucket <b>5 phút sau</b> của từng shard mình giữ (câu (3) trong SQL), thả từng job vào{' '}
              {timer === 'wheel' ? (
                <>
                  <b>timer wheel phân tầng</b>: vòng giây 60 ô, vòng phút vài ô. Thêm, huỷ là O(1); mỗi tick chỉ lấy ra ô hiện tại.
                </>
              ) : (
                <>
                  <b>min-heap</b> theo run_at: lấy job sớm nhất O(1), thêm O(log n).
                </>
              )}
            </p>
            <p>
              Hệ quả lớn nhất không phải CPU mà là <b>đọc DB được rải đều</b>: 3,6 triệu job của 09:00 được đọc dần từ 08:55, không dồn vào đúng
              giây 09:00:00.
            </p>
          </>
        ),
      code: timer === 'poll' ? at('scheduler.sql', '(3) Loader..state = \'scheduled\';') : 'sched:@load,@wheel',
      log: log.app(timer === 'poll' ? 'poll mỗi 1 s / shard' : `loader: bucket +5′ → ${timer}`),
    },
    () => {
      s.hl = ['sched', 'store'];
      s.rows = s.rows.map((x) => ({ ...x, note: timer === 'poll' ? (assign === 'skip' ? 'poll 256 shard/s' : 'poll 32 shard/s') : `${k(E.timersPerNode)} timer · ${Math.round(E.ramMB)} MB` }));
      s.pkts = [{ key: 'ld', at: 'sched', layers: [{ text: '08:55 nạp', tone: 'kernel' }, { text: '09:00 · shard 37', tone: 'app' }], dy: 40 }];
    },
  );

  r.step(
    {
      title: 'Kiến trúc ④: phát vào Kafka, executor gọi đích',
      note: (
        <>
          <p>
            Đến giờ, scheduler không tự gọi webhook (chậm, lỗi, thử lại sẽ làm nghẽn vòng timer). Nó chỉ <b>produce</b> một message vào Kafka
            (<code>due-high</code> hoặc <code>due-normal</code>, key = tenant) và chờ ack. {E.execNodes} executor tiêu thụ, gọi đích với timeout,
            thử lại có backoff.
          </p>
          <p>
            Kafka là bộ giảm xóc: 3,6 triệu message được ghi trong ~{E.produceS.toFixed(1).replace('.', ',')} s, executor xả với tốc độ của
            mình. Tách "đúng giờ" (scheduler) khỏi "chạy xong" (executor).
          </p>
        </>
      ),
      code: 'sched:@fire',
      log: log.app(`+ kafka due-high/due-normal · + executor ×${E.execNodes}`),
    },
    () => {
      s.shown.push('kafka', 'exec', 'target');
      s.hl = ['sched', 'kafka', 'exec', 'target'];
      s.pkts = [{ key: 'j1', at: 'kafka', layers: [{ text: 'due-normal', tone: 'kernel' }, { text: 'j-9f1', tone: 'app' }], caption: 'key = tenant' }];
      say('Scheduler lo đúng giờ, executor lo chạy xong; Kafka đứng giữa làm giảm xóc', 'ok');
    },
  );

  r.step(
    {
      title: 'Kafka ack rồi mới đánh dấu; job lặp tính lần kế trong cùng transaction',
      note: (
        <>
          <p>
            Thứ tự quan trọng: <b>produce → chờ ack → UPDATE state='fired'</b>. Chết giữa hai bước thì job vẫn 'scheduled', lần nạp sau phát lại:
            trùng chứ không mất. Làm ngược lại (đánh dấu rồi mới produce) thì chết giữa chừng là <b>mất job</b>.
          </p>
          <p>
            Job cron: lần chạy kế được tính từ <code>run_at</code> (không từ <code>now()</code>, kẻo trôi dần) và chèn trong <b>cùng
            transaction</b>, cùng shard nên cùng một DB. ON CONFLICT DO NOTHING: phát lại không đẻ ra hai chuỗi lặp.
          </p>
        </>
      ),
      code: at('scheduler.sql', '(5) Sau khi Kafka ack..COMMIT;'),
      log: log.ok('produce ✓ → mark fired + insert next (1 tx)'),
    },
    () => {
      s.hl = ['sched', 'store', 'kafka'];
      s.bucket = [
        ['37', '09:00', 'j-9f1', 'fired'],
        ['37', '09:00', 'j-a07', 'scheduled'],
        ['37', '10:00', 'j-9f1', 'scheduled ↺'],
      ];
      s.pkts = [{ key: 'j1', at: 'store', layers: [{ text: 'fired', tone: 'ok' }, { text: '+ 10:00', tone: 'dns' }], caption: '1 transaction' }];
      s.tiles.writes = st('~3,8k/s mỗi cluster', 'ok');
    },
  );

  r.step(
    {
      title: 'Executor: chặn trùng bằng idempotency key',
      note: (
        <>
          <p>
            Kafka giao at-least-once, scheduler có thể phát lại: executor sẽ thấy trùng. Mỗi message mang <code>idem = job_id:run_at</code>.
            Executor bỏ qua key đã có <code>done:…</code> trong Redis, và gửi key đó trong header <code>Idempotency-Key</code> tới đích, để phía
            nhận khử nốt những trùng lọt qua (chết sau khi gọi, trước khi ghi done).
          </p>
          <p className="muted">
            Key gồm cả run_at: lần chạy 09:00 và 10:00 của cùng job cron là hai việc khác nhau.
          </p>
        </>
      ),
      code: 'sched:@exec',
      log: log.ok('idem = j-9f1:2026-11-30T09:00:00Z'),
    },
    () => {
      s.hl = ['kafka', 'exec', 'target'];
      s.pkts = [{ key: 'j1', at: 'target', layers: [{ text: 'POST', tone: 'app' }, { text: 'Idempotency-Key', tone: 'dns' }], caption: '200 · 09:00:00.4' }];
      s.tiles.dup = st('0 tới đích', 'ok');
      s.tiles.delay = st('~0,4 s', 'ok');
      say('At-least-once + idempotency key = hiệu quả như exactly-once ở phía nhận', 'ok');
    },
  );

  /* ---------------- 5. Chia việc ---------------- */
  const shardBase: Record<Assign, { title: string; note: string; tone: Tone }> = {
    lease: { title: 'Mỗi shard một chủ, giữ bằng lease', note: '8 node × 32 shard. Lease TTL 10 s, gia hạn 3 s. Epoch = revision etcd lúc nhận.', tone: 'app' },
    static: { title: 'Chia tĩnh: shard % 8', note: 'Không cần etcd. Đổi số node phải sửa cấu hình và khởi động lại cả cụm.', tone: 'kernel' },
    skip: { title: 'Không chủ: ai cũng quét', note: 'Mỗi giây 8 node × 256 shard = 2.048 câu poll, cùng tranh khoá hàng ở đầu mỗi bucket.', tone: 'kernel' },
  };
  r.step(
    {
      title: `Đi sâu ①: chia shard cho node: ${ASSIGN_NAME[assign]}`,
      note:
        assign === 'lease' ? (
          <>
            <p>
              Lưới 256 ô là 256 shard, màu là chủ. Mỗi node giữ lease cho 32 shard. Thêm node thứ 9: nó lấy lease của những shard mà rendezvous
              hashing chỉ về nó (các node cũ nhả ra khi thấy key đổi), chỉ ~1/9 số shard phải chuyển.
            </p>
            <p>
              Etcd chỉ chứa 256 key và vài nghìn lần gia hạn mỗi phút: rất nhẹ. Nó không nằm trên đường phát job, chỉ trên đường đổi chủ.
            </p>
          </>
        ) : assign === 'static' ? (
          <>
            <p>
              Node i giữ shard i, i+8, i+16… Đơn giản, không phụ thuộc thêm hệ thống nào. Nhưng "chủ" ở đây là một dòng cấu hình, không phải
              một sự thật được kiểm tra: không ai biết node-c còn sống hay không, và không ai được phép lấy shard của nó.
            </p>
          </>
        ) : (
          <>
            <p>
              Không ai là chủ: mọi node quét mọi bucket và giành hàng bằng <code>FOR UPDATE SKIP LOCKED</code>. Tự cân tải, tự chịu lỗi. Nhưng
              mỗi lần giành là một lần ghi (claim) và một lần nữa khi xong, đúng thứ ta muốn bớt; 2.048 câu poll/s chen nhau ở đầu bucket 09:00.
            </p>
            <p>Và vì ai cũng có thể phát bất kỳ job nào, không ai giữ được timer trong RAM.</p>
          </>
        ),
      code: assign === 'lease' ? 'sched:@lease' : assign === 'skip' ? at('scheduler.sql', 'FOR UPDATE SKIP LOCKED') : 'sched:@load',
      log: log.app(assign === 'lease' ? '256 lease · 8 node · epoch 41' : assign === 'static' ? 'shard % 8 (cấu hình)' : '2.048 poll/s · claim + done'),
    },
    () => {
      s.phase = 4;
      s.view = 'shards';
      s.owner = assign === 'skip' ? Array.from({ length: 256 }, () => -1) : baseOwner();
      s.shardTitle = shardBase[assign].title;
      s.shardNote = shardBase[assign].note;
      s.shardTone = shardBase[assign].tone;
      s.pkts = [];
      s.tiles.writes = st(assign === 'skip' ? '2 ghi/job + claim' : '1 ghi/job', assign === 'skip' ? 'kernel' : 'ok');
    },
  );

  const scaleNote: Record<Assign, ReactNode> = {
    lease: (
      <>
        <p>
          Bật thêm <b>node-i</b>: rendezvous hashing chỉ ~28 shard về nó. Chủ cũ của từng shard nhả lease khi đã phát xong tick hiện tại; node-i
          lấy lease (epoch mới), chạy câu bù (4) để nạp job quá hạn chưa phát, rồi nạp trước 5 phút. Không cần khởi động lại ai.
        </p>
        <p className="muted">Lưới đang vẽ cho 8 node; con số 28 ≈ 256 / 9.</p>
      </>
    ),
    static: (
      <>
        <p>
          Muốn thêm node thứ 9: đổi <code>% 8</code> thành <code>% 9</code> làm <b>gần như mọi shard đổi chủ</b> cùng lúc, và phải khởi động lại
          đồng bộ cả cụm. Lệch nhau vài giây là có lúc hai node cùng nghĩ mình giữ một shard (phát trùng), hoặc không ai giữ (phát trễ).
        </p>
      </>
    ),
    skip: (
      <>
        <p>
          Thêm node rất dễ: chỉ cần chạy thêm. Nhưng thêm node là thêm 256 câu poll/s và thêm người tranh đầu bucket. Lúc :00, mỗi câu{' '}
          <code>LIMIT 500</code> phải bước qua các hàng đã bị node khác khoá: tải đọc tăng theo số node, thông lượng thì không.
        </p>
      </>
    ),
  };
  r.step(
    {
      title: assign === 'lease' ? 'Thêm node: chỉ ~1/9 shard đổi chủ' : assign === 'static' ? 'Thêm node: đổi % 8 thành % 9' : 'Thêm node: thêm 256 câu poll mỗi giây',
      note: scaleNote[assign],
      code: assign === 'lease' ? 'sched:@lease,@fence' : assign === 'static' ? 'sched:@load' : 'sched:@naive',
      log: log.app(assign === 'lease' ? '+node-i: ~28 shard chuyển' : assign === 'static' ? '% 9: ~89% shard đổi chủ' : '+256 poll/s'),
    },
    () => {
      say(assign === 'lease' ? 'Lease + rendezvous: đổi chủ từng phần, có epoch' : assign === 'static' ? 'Chia tĩnh: đơn giản tới lúc phải đổi' : 'Không chủ: dễ thêm máy, khó lên quy mô', assign === 'lease' ? 'ok' : 'kernel');
    },
  );

  /* ---------------- 6. Đồng hồ ---------------- */
  r.step(
    {
      title: `Đi sâu ②: đồng hồ trong scheduler: ${TIMER_NAME[timer]}`,
      note:
        timer === 'wheel' ? (
          <>
            <p>
              <b>Hierarchical timing wheel</b> (Kafka, Netty dùng cách này): vòng trong 60 ô = 60 giây của phút hiện tại; vòng ngoài là các phút
              tới. Job 09:03:17 nằm ở ô phút "03"; khi kim phút tới 03, cả ô được đổ xuống vòng giây theo giây 17.
            </p>
            <p>Thêm và huỷ O(1). Mỗi tick (10 ms) chỉ xử lý ô hiện tại, không cần sắp xếp gì.</p>
          </>
        ) : timer === 'heap' ? (
          <>
            <p>
              <b>Min-heap</b> theo run_at (như <code>DelayQueue</code> của Java, <code>container/heap</code> của Go): luồng phát ngủ tới đỉnh
              heap, lấy ra, ngủ tiếp. Đơn giản, chính xác tới ms.
            </p>
            <p>Thêm và lấy ra là O(log n). Huỷ job phải tìm trong heap, thường làm "lười": đánh dấu huỷ và bỏ qua khi lấy ra.</p>
          </>
        ) : (
          <>
            <p>
              <b>Poll</b>: mỗi giây, mỗi shard một câu "job nào đến hạn". Không có state trong RAM, node chết không mất gì. Độ chính xác tối đa 1
              s, cộng thời gian query.
            </p>
            <p>Điểm yếu lộ ra đúng lúc :00: mọi node cùng đọc 3,6 triệu hàng trong cùng một giây.</p>
          </>
        ),
      code: timer === 'poll' ? at('scheduler.sql', '(3) Loader..state = \'scheduled\';') : 'sched:@wheel',
      log: log.app(`timer = ${timer}`),
    },
    () => {
      s.phase = 5;
      s.view = 'timer';
      s.timerStep = 1;
    },
  );

  r.step(
    {
      title: 'So ba cách ở 09:00:00 (mỗi node 450k job)',
      note: (
        <>
          <p>
            Bảng so cùng một node với ~{k(E.perNode)} job đến hạn lúc 09:00:00. Wheel và heap đều đã nạp trước nên <b>không đọc DB lúc :00</b>;
            khác nhau ở CPU khi phát ({timer === 'heap' ? 'heap ~20 phép so mỗi job' : 'wheel O(1) mỗi job'}). Poll không tốn RAM nhưng dồn{' '}
            {k(E.atZero)} hàng vào 16 cluster trong cùng vài giây: ~225k hàng/s mỗi cluster.
          </p>
          <p>
            Ở quy mô này wheel và heap đều ổn; wheel thắng khi số timer lên hàng chục triệu hoặc huỷ nhiều. Poll hợp khi số job nhỏ, hoặc khi
            không có chủ shard.
          </p>
        </>
      ),
      code: timer === 'poll' ? at('scheduler.sql', '(3) Loader..state = \'scheduled\';') : 'sched:@load,@wheel',
      log: log.app(timer === 'poll' ? 'poll: đọc 3,6M hàng lúc :00' : `nạp trước: 0 đọc DB lúc :00 · ${timer}`),
    },
    () => {
      s.timerStep = 2;
      s.tiles.delay = st(timer === 'poll' ? '≤ 1 s + query' : '~10 ms', timer === 'poll' ? 'kernel' : 'ok');
      say(timer === 'poll' ? 'Poll: đơn giản, nhưng đọc dồn đúng lúc :00' : 'Nạp trước: biến đỉnh đọc thành đường phẳng', timer === 'poll' ? 'kernel' : 'ok');
    },
  );

  /* ---------------- 7. Đỉnh :00 ---------------- */
  r.step(
    {
      title: `Đi sâu ③: 09:00:00: ${k(E.atZero)} job cùng lúc`,
      note: (
        <>
          <p>
            Biểu đồ: số job đã đến hạn mà chưa chạy, tính từ 09:00:00. Đường đỏ là thiết kế ngây thơ: trần {fmt(E.naiveJobsPerS)}/s, sau 3 phút
            vẫn còn {k(E.atZero - E.naiveJobsPerS * 180)}. Đường xanh: scheduler đẩy hết vào Kafka trong ~{E.produceS.toFixed(1).replace('.', ',')} s,{' '}
            {E.execNodes} executor xả {k(E.need)}/s → <b>xong trong ~60 s</b>, đúng SLO.
          </p>
          <p>
            Ghi DB lúc :00 chỉ còn một lần mỗi job (đánh dấu fired), rải trên {E.clusters} cluster: ~{k(E.need / E.clusters)}/s mỗi cluster.
          </p>
        </>
      ),
      log: log.ok(`xả ${k(E.atZero)} trong ~60 s (ngây thơ: 12 phút)`),
    },
    () => {
      s.phase = 6;
      s.view = 'herd';
      s.herdT = 180;
      s.herdFair = false;
      s.tiles.backlog = st(`${k(E.atZero)} → 0 trong 60 s`, 'ok');
      s.tiles.delay = st('p99 ≈ 59 s', 'kernel');
      s.tiles.writes = st(`${k(E.need / E.clusters)}/s/cluster`, 'ok');
      say('Kafka hấp thụ đỉnh, executor xả theo sức mình', 'ok');
    },
  );

  r.step(
    {
      title: 'Công bằng: một tenant đặt 2 triệu job lúc 9h',
      note: (
        <>
          <p>
            MegaShop đặt <b>2 triệu</b> email marketing lúc 9h, chiếm 55% đỉnh. Xếp chung một hàng FIFO, job nhắc OTP của tenant nhỏ phải chờ sau
            hàng triệu email: p99 ~59 s cho tất cả.
          </p>
          <p>
            Sửa: (1) làn <b>due-high</b> riêng (1% job, ~36k) với executor dành sẵn 20k/s → xong trong ~1,8 s; (2) <b>hạn mức theo tenant</b>{' '}
            (MegaShop gói "bulk" 10k/s) → tenant nhỏ xong trong ~32 s, MegaShop tự xả trong ~200 s đúng như gói đã mua; (3) API cho phép job
            "khoảng 9h" khai <code>window=5m</code> để scheduler rải đều, đỉnh giảm thẳng.
          </p>
        </>
      ),
      code: 'sched:@fire',
      log: log.ok('due-high ~1,8 s · tenant nhỏ ~32 s · MegaShop 10k/s (bulk)'),
    },
    () => {
      s.herdFair = true;
      s.tiles.delay = st('high 1,8 s · thường 32 s', 'ok');
      say('Làn ưu tiên + hạn mức tenant: người đặt nhiều không làm trễ người khác', 'ok');
    },
  );

  /* ---------------- 8. Sự cố ---------------- */
  if (crash) {
    r.step(
      {
        title: '08:59:58: node-c chết, đang giữ 32 shard',
        note: (
          <>
            <p>
              Hai giây trước giờ G, máy của node-c mất (kernel panic). Nó giữ 32 shard, tức ~{k(E.perNode)} job của 09:00:00 đang nằm trong RAM của
              một máy đã chết. Job không mất (vẫn 'scheduled' trong DB), nhưng không ai phát.
            </p>
            <p>Câu hỏi: bao lâu thì có người khác phát, và có phát trùng không?</p>
          </>
        ),
        log: log.warn('node-c down · 32 shard · ~450k job 09:00 mồ côi'),
      },
      () => {
        s.phase = 7;
        s.view = 'shards';
        s.owner = assign === 'skip' ? Array.from({ length: 256 }, () => -1) : baseOwner();
        s.dead = 2;
        s.shardTitle = 'node-c chết lúc 08:59:58';
        s.shardNote = assign === 'skip' ? 'Không chủ. Hàng node-c đang claim (~16k) bị kẹt tới khi hết hạn claim.' : '32 ô viền đỏ: shard của node-c, chưa ai phát.';
        s.shardTone = 'danger';
        s.tiles.backlog = st(`${k(E.perNode)} mồ côi`, 'danger');
        s.tiles.delay = st('đang tăng', 'danger');
        s.rows = baseRows(assign).map((x, i) => (i === 2 ? { ...x, tone: 'danger' as Tone, note: 'chết' } : x));
        say('Node chết: job còn trong DB, nhưng không ai phát', 'danger');
      },
    );

    const take: Record<Assign, { title: string; note: ReactNode; delay: string; tone: Tone }> = {
      lease: {
        title: '09:00:08: lease hết hạn, 7 node chia nhau 32 shard',
        note: (
          <>
            <p>
              Etcd không nhận gia hạn, lease hết TTL lúc 08:59:58 + 10 s. Các node đang <code>watch</code> thấy 32 key biến mất; rendezvous hashing
              chỉ mỗi shard về một node còn sống (~4–5 shard mỗi node). Mỗi node lấy lease (epoch mới, ví dụ 41 → 57), chạy câu bù (4): nạp mọi job
              quá hạn chưa phát, phát ngay.
            </p>
            <p>
              450k job của node-c chạy trễ <b>~10–15 s</b>. Muốn nhanh hơn thì TTL ngắn hơn, đổi lại dễ mất lease oan khi mạng chập chờn hoặc GC
              dừng lâu.
            </p>
          </>
        ),
        delay: '+10–15 s (12,5% job)',
        tone: 'kernel',
      },
      static: {
        title: '09:15: on-call sửa cấu hình bằng tay',
        note: (
          <>
            <p>
              Không có gì tự phát hiện "node-c chết thì shard của nó thuộc về ai". Alert "shard 2 không phát job" kêu lúc 09:02, on-call dậy, xác
              nhận, sửa cấu hình, rolling restart: <b>09:15</b> mới có node nhận 32 shard.
            </p>
            <p>
              450k job của 12,5% người dùng trễ <b>15 phút</b>: vỡ SLO, và vì thế chia tĩnh gần như luôn phải được thay bằng lease khi hệ thống
              lớn.
            </p>
          </>
        ),
        delay: '+15 phút (12,5% job)',
        tone: 'danger',
      },
      skip: {
        title: '09:01:00: claim của node-c hết hạn, node khác nhặt lại',
        note: (
          <>
            <p>
              Không ai cần nhận shard: các node khác vẫn quét mọi bucket và phát phần chưa ai claim. Chỉ ~16k hàng node-c đã claim (32 câu ×{' '}
              <code>LIMIT 500</code>) bị kẹt tới khi hết hạn claim (60 s, so bằng <code>now()</code> của DB) rồi được nhặt lại.
            </p>
            <p>Chịu lỗi tốt nhất trong ba cách. Cái giá vẫn là tải DB lúc :00 và không có timer trong RAM.</p>
          </>
        ),
        delay: '+60 s (16k job)',
        tone: 'kernel',
      },
    };
    r.step(
      {
        title: take[assign].title,
        note: take[assign].note,
        code: assign === 'lease' ? at('scheduler.sql', '(4) Bù khi nhận..now();') : assign === 'skip' ? at('scheduler.sql', 'FOR UPDATE SKIP LOCKED') : 'sched:@load',
        log: assign === 'static' ? log.warn('09:15 on-call reassign · trễ 15 phút') : log.ok(`bù xong · trễ ${take[assign].delay}`),
      },
      () => {
        if (assign !== 'skip') s.owner = s.owner.map((o, i) => (o === 2 ? (assign === 'lease' ? rehome(i, 2) : 3) : o));
        s.shardTitle = take[assign].title;
        s.shardNote =
          assign === 'lease'
            ? '32 shard của node-c đã có chủ mới (màu khác), epoch mới, đã bù job quá hạn.'
            : assign === 'static'
              ? 'Sau khi sửa tay: node-d giữ cả 64 shard của mình và của node-c.'
              : 'Hàng kẹt được nhặt sau 60 s; các hàng khác không bị ảnh hưởng.';
        s.shardTone = take[assign].tone;
        s.rows = baseRows(assign).map((x, i) => (i === 2 ? { ...x, tone: 'danger' as Tone, note: 'chết' } : x));
        s.tiles.backlog = st(assign === 'static' ? '450k chờ 15 phút' : '→ 0', take[assign].tone);
        s.tiles.delay = st(take[assign].delay, take[assign].tone);
        say(assign === 'static' ? 'Chia tĩnh: phát hiện và chuyển giao bằng tay = 15 phút' : 'Tự chuyển giao: trễ vài giây tới một phút', take[assign].tone);
      },
    );

    r.step(
      {
        title: 'Phát trùng ~3.000 job: idempotency key chặn hết',
        note: (
          <>
            <p>
              Trước khi chết, node-c đã produce ~3.000 job 09:00 vào Kafka nhưng chưa kịp đánh dấu 'fired'. Chủ mới thấy chúng vẫn 'scheduled' nên
              phát lại. Executor nhận 2 bản: bản thứ hai gặp <code>done:j-…:09:00</code> và bị bỏ; nếu bản đầu còn đang chạy, đích nhận
              Idempotency-Key trùng và trả kết quả cũ.
            </p>
            <p>Đây là lý do chọn "produce rồi mới đánh dấu": trùng thì chặn được, mất thì không lấy lại được.</p>
          </>
        ),
        code: 'sched:@fire,@exec',
        log: log.ok('3.000 bản phát lại → 3.000 bị bỏ ở executor'),
      },
      () => {
        s.tiles.dup = st('3k phát lại · 0 tới đích', 'ok');
      },
    );
  } else {
    r.step(
      {
        title: 'Câu hỏi bắt buộc: node chết lúc 08:59:58 thì sao?',
        note: (
          <>
            <p>
              Node chết là chuyện hằng tuần. Câu trả lời phụ thuộc cách chia việc: lease tự chuyển giao sau TTL, chia tĩnh phải chờ người, không
              chủ thì chờ claim hết hạn. Và luôn có phát trùng: idempotency key lo phần đó.
            </p>
            <p>
              Bật <b>Node chết trước giờ G</b> trong Inputs để xem từng cách.
            </p>
          </>
        ),
        code: 'sched:@lease',
        log: log.app('bật "node chết" để xem chuyển giao'),
      },
      () => {
        s.phase = 7;
        say('Bật "Node chết trước giờ G" để xem chuyển giao shard', 'app');
      },
    );
  }

  if (skew) {
    r.step(
      {
        title: 'node-b nhanh 3 giây: job chạy SỚM',
        note: (
          <>
            <p>
              NTP trên node-b hỏng, đồng hồ nhanh 3 s. Wheel của nó tick theo giờ máy: job "mở bán lúc 09:00:00" của 32 shard được phát lúc{' '}
              <b>08:59:57</b> giờ thật. Khách bấm thông báo, thấy "chưa mở bán". Vi phạm điều SLO cấm nhất: không bao giờ chạy sớm.
            </p>
            <p>
              Sửa: chrony + cảnh báo khi lệch &gt; 50 ms, node lệch nhiều tự rút khỏi cụm. Executor kiểm tra thêm <code>now() ≥ run_at</code>{' '}
              bằng đồng hồ <b>của nó</b>: phải hai máy cùng sai thì mới chạy sớm. Thời gian lease thì không bị ảnh hưởng: TTL được đếm ở etcd, không
              ở node.
            </p>
          </>
        ),
        log: log.warn('node-b offset +3,0 s · phát job 09:00 lúc 08:59:57'),
      },
      () => {
        s.view = 'shards';
        s.owner = assign === 'skip' ? Array.from({ length: 256 }, () => -1) : baseOwner();
        s.dead = -1;
        s.slow = 1;
        s.rows = baseRows(assign).map((x, i) => (i === 1 ? { ...x, tone: 'kernel' as Tone, note: 'đồng hồ +3 s' } : x));
        s.shardTitle = 'node-b lệch đồng hồ +3 s';
        s.shardNote = assign === 'skip' ? 'Không chủ: node-b quét bucket sớm 3 s và giành job của mọi shard.' : 'Shard của node-b (viền cam) phát sớm 3 s.';
        s.shardTone = 'kernel';
        s.tiles.delay = st('−3 s (sớm!)', 'danger');
        say('Đồng hồ nhanh: chạy sớm, lỗi tệ hơn chạy muộn', 'danger');
      },
    );

    r.step(
      {
        title: assign === 'lease' ? 'node-b dừng 12 s (GC): hai chủ cùng một shard, epoch cứu' : 'Dừng 12 s (GC): không có epoch thì sao?',
        note:
          assign === 'lease' ? (
            <>
              <p>
                node-b bị dừng 12 s (stop-the-world GC, VM bị treo). Lease hết hạn, node-d nhận shard 33, epoch 41 → 57. node-b tỉnh dậy,{' '}
                <b>vẫn tưởng mình là chủ</b>, phát tiếp các timer cũ.
              </p>
              <p>
                Bản phát trùng bị executor chặn bằng idempotency key. Lần ghi DB mang epoch 41 bị câu fencing từ chối (
                <code>$3 &gt;= epoch hiện tại</code> sai), nên node-b không thể đánh dấu hay chèn lần cron kế lên dữ liệu của chủ mới. Ngay sau
                đó KeepAlive báo mất lease, node-b buông shard.
              </p>
            </>
          ) : (
            <>
              <p>
                {assign === 'static'
                  ? 'Chia tĩnh không có lease nên GC dừng 12 s chỉ làm job của node-b trễ 12 s. Không có hai chủ, nhưng cũng không có ai thay.'
                  : 'Không chủ: node-b dừng giữa chừng với các hàng đã claim; khi tỉnh dậy nó phát chúng dù claim có thể đã hết hạn và node khác đã nhặt.'}
              </p>
              <p>
                Không có epoch, DB không phân biệt được lần ghi của "chủ cũ tỉnh dậy" với lần ghi hợp lệ. Bài học: mọi cơ chế chuyển giao tự động
                cần một <b>fencing token</b> đi kèm lần ghi.
              </p>
            </>
          ),
        code: assign === 'lease' ? at('scheduler.sql', '$3 >= (SELECT epoch') : 'sched:@fence',
        log: assign === 'lease' ? log.ok('ghi epoch 41 < 57 → từ chối · node-b buông shard 33') : log.warn('GC 12 s · không có fencing'),
      },
      () => {
        s.slow = -1;
        say(assign === 'lease' ? 'Fencing token: chủ cũ tỉnh dậy cũng không ghi đè được chủ mới' : assign === 'static' ? 'Chia tĩnh: GC dừng chỉ làm trễ, nhưng cũng không ai thay' : 'Không có fencing: chủ cũ tỉnh dậy vẫn ghi được', assign === 'lease' ? 'ok' : 'danger');
        if (assign === 'lease') s.owner = s.owner.map((o, i) => (i === 33 ? 3 : o));
        s.rows = baseRows(assign).map((x, i) => (i === 1 ? { ...x, tone: 'kernel' as Tone, note: assign === 'lease' ? 'epoch 41: bị từ chối' : 'GC 12 s' } : i === 3 && assign === 'lease' ? { ...x, note: 'shard 33 · epoch 57' } : x));
        s.shardTitle = assign === 'lease' ? 'shard 33: node-d (epoch 57) thay node-b (epoch 41)' : 'GC dừng 12 s';
        s.shardNote = assign === 'lease' ? 'Lần ghi mang epoch cũ bị DB từ chối; bản Kafka trùng bị executor bỏ.' : 'Không có epoch: chủ cũ tỉnh dậy vẫn ghi được.';
        s.shardTone = assign === 'lease' ? 'ok' : 'danger';
        s.tiles.dup = st(assign === 'lease' ? 'trùng bị chặn' : 'có thể ghi chồng', assign === 'lease' ? 'ok' : 'danger');
        s.tiles.delay = st('≤ 2 s', 'ok');
      },
    );
  } else {
    r.step(
      {
        title: 'Câu hỏi tiếp: đồng hồ lệch thì sao?',
        note: (
          <>
            <p>
              Scheduler là hệ thống sống bằng đồng hồ. Một node nhanh 3 s phát job sớm; một node bị GC dừng 12 s tỉnh dậy vẫn tưởng mình là chủ.
              Hai lỗi khác nhau, hai cách chữa khác nhau (theo dõi NTP; fencing token).
            </p>
            <p>
              Bật <b>Lệch đồng hồ</b> trong Inputs để xem.
            </p>
          </>
        ),
        code: 'sched:@fence',
        log: log.app('bật "lệch đồng hồ" để xem fencing'),
      },
      () => {
        say('Bật "Lệch đồng hồ" để xem chạy sớm và fencing', 'app');
      },
    );
  }

  /* ---------------- 9. Chi phí ---------------- */
  r.step(
    {
      title: 'Chi phí: ~$11.000 mỗi tháng',
      note: (
        <>
          <p>
            Phần lớn là {E.clusters} cluster Postgres (primary + replica, ổ NVMe cho WAL). Scheduler và etcd rẻ. Kafka nhỏ vì message sống ngắn.
            Executor là phần co giãn: có thể autoscale theo lag, tắt bớt ngoài giờ cao điểm.
          </p>
          <p>Nếu dùng DynamoDB/Cassandra thay Postgres: bỏ được vận hành shard, đổi lại mất transaction "đánh dấu + chèn lần kế".</p>
        </>
      ),
      log: log.app('≈ $11k/tháng'),
    },
    () => {
      s.phase = 8;
      s.view = 'cost';
      s.cost = 1;
    },
  );

  r.step(
    {
      title: 'Bảng đánh đổi',
      note: (
        <p>
          Mỗi núm vặn là một cặp "đúng giờ ↔ đơn giản" hoặc "chịu lỗi ↔ tải DB". Lựa chọn mặc định cho quy mô này: bucket + lease + nạp trước +
          Kafka + idempotency key.
        </p>
      ),
      log: log.app('bucket · lease · wheel · produce-then-mark · fairness'),
    },
    () => {
      s.cost = 2;
    },
  );

  r.step(
    {
      title: 'Nếu phỏng vấn: những điểm phải nói',
      note: (
        <p>
          Bắt đầu bằng con số đỉnh :00 (không phải trung bình), giải thích vì sao bảng jobs đơn gãy, rồi đi qua bucket → chủ shard → nạp trước →
          Kafka → idempotency → node chết → đồng hồ. Câu kết: "đúng giờ là việc của scheduler, chạy xong là việc của executor, không trùng là việc
          của idempotency key".
        </p>
      ),
      log: log.app('talking points'),
    },
    () => {
      s.view = 'pv';
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            100 triệu job, đỉnh {k(E.atZero)} lúc :00 → bảng đơn gãy (trần ghi, bloat, một máy). Thiết kế: {E.shards} shard × bucket phút trên{' '}
            {E.clusters} cluster → mỗi shard một chủ bằng lease etcd + epoch → nạp trước 5 phút vào timer wheel → produce Kafka rồi mới đánh dấu →
            executor với idempotency key → làn ưu tiên và hạn mức tenant.
          </p>
          <p>
            Bạn vừa xem: {ASSIGN_NAME[assign]} · {TIMER_NAME[timer]}
            {crash ? ' · node chết' : ''}
            {skew ? ' · lệch đồng hồ' : ''}. Đổi Inputs, nhất là "Chia tĩnh" + "Node chết".
          </p>
        </>
      ),
      log: log.ok('thiết kế xong: distributed scheduler'),
    },
    () => {
      s.view = 'arch';
      s.hl = [];
      s.pkts = [];
      s.rows = baseRows(assign);
      say(`Đang xem: ${ASSIGN_NAME[assign]} · ${TIMER_NAME[timer]}`, 'ok');
    },
  );

  return r.frames;
}

/* ================================================================
   Hiển thị
   ================================================================ */

const card = (tone: Tone, on = true): CSSProperties => ({
  border: `${on ? 2 : 1.5}px solid var(--c-${tone})`,
  borderRadius: 12,
  padding: '6px 12px',
  background: 'var(--panel)',
  opacity: on ? 1 : 0.35,
});
const mono: CSSProperties = { fontFamily: 'var(--mono)', fontSize: 12 };
const ul: CSSProperties = { margin: '4px 0 0', paddingLeft: 18 };

function PhaseBar({ phase }: { phase: number }) {
  return (
    <Html x={10} y={6} w={940} h={36}>
      <div style={{ display: 'flex', gap: 4, alignItems: 'center', whiteSpace: 'nowrap' }}>
        {PHASES.map((ph, i) => {
          const done = i < phase;
          const now = i === phase;
          return (
            <span
              key={ph}
              style={{
                padding: '2px 8px',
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

function Tile({ label, s }: { label: string; s: Stat }) {
  return (
    <div
      style={{
        flex: 1,
        minWidth: 0,
        border: `1.5px solid var(--c-${s.tone})`,
        background: `color-mix(in srgb, var(--c-${s.tone}) 10%, transparent)`,
        borderRadius: 10,
        padding: '2px 8px',
      }}
    >
      <div style={{ fontSize: 12.5, color: 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</div>
      <div style={{ fontSize: 15.5, fontWeight: 700, color: `var(--c-${s.tone})`, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
        {s.v}
      </div>
    </div>
  );
}

function ReqView({ req }: { req: number }) {
  return (
    <Html x={15} y={50} w={930} h={392}>
      <div style={{ display: 'grid', gap: 10 }}>
        <div style={card('dns')}>
          <b>Đề bài:</b> "Thiết kế dịch vụ lập lịch dùng chung: các dịch vụ khác đặt job chạy một lần hoặc theo cron. Đang có 100 triệu job, mỗi
          ngày chạy 150 triệu lần. Job phải chạy đúng giờ, kể cả khi máy chết."
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 0.75fr', gap: 10 }}>
          <div style={card('app', req >= 1)}>
            <b>Chức năng</b>
            <ul style={ul}>
              <li>Tạo job: run_at hoặc cron, payload, đích</li>
              <li>Huỷ, sửa, xem trạng thái và lịch sử</li>
              <li>Gọi đích (webhook / queue), thử lại có backoff</li>
              <li>Ưu tiên: high / normal / bulk</li>
              <li>At-least-once + idempotency key</li>
            </ul>
          </div>
          <div style={card('kernel', req >= 2)}>
            <b>Phi chức năng (SLO)</b>
            <ul style={ul}>
              <li>Không bao giờ chạy trước run_at</li>
              <li>Bình thường: p99 trễ ≤ 2 s</li>
              <li>Đỉnh :00: xả hết ≤ 60 s; high ≤ 2 s</li>
              <li>Không mất job đã ack, kể cả node chết</li>
              <li>Công bằng giữa các tenant</li>
            </ul>
          </div>
          <div style={card('muted', req >= 1)}>
            <b>Ngoài phạm vi</b>
            <ul style={ul}>
              <li>Workflow nhiều bước (DAG)</li>
              <li>Chạy code người dùng</li>
              <li>Độ chính xác dưới 10 ms</li>
            </ul>
          </div>
        </div>
        <div style={{ ...card('ok', req >= 2), fontSize: 14 }}>
          <b>Câu hỏi nên hỏi lại:</b> lịch hẹn phân bố thế nào (giờ tròn?) · trễ bao nhiêu là chấp nhận được · job dài bao lâu, ai chạy nó · có cần
          thứ tự giữa các job không · tenant lớn nhất chiếm bao nhiêu?
        </div>
      </div>
    </Html>
  );
}

function EstView({ n }: { n: number }) {
  const th: CSSProperties = { textAlign: 'left', padding: '3px 8px', color: 'var(--muted)', fontWeight: 400 };
  const td: CSSProperties = { padding: '4px 8px', borderTop: '1px solid var(--line-2)', verticalAlign: 'top' };
  return (
    <Html x={15} y={50} w={930} h={392}>
      <div style={{ ...card('dns'), padding: '6px 10px' }}>
        <div style={{ marginBottom: 4 }}>
          <b>Giả định:</b> 100 triệu job · 150 triệu lần chạy/ngày · 30% lần chạy giờ cao điểm rơi đúng giây :00 · gọi đích ~100 ms
        </div>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5 }}>
          <thead>
            <tr>
              <th style={{ ...th, width: 130 }}>Đại lượng</th>
              <th style={{ ...th, width: 270 }}>Phép tính</th>
              <th style={{ ...th, width: 170 }}>Kết quả</th>
              <th style={th}>→ Hệ quả thiết kế</th>
            </tr>
          </thead>
          <tbody>
            {EST_ROWS.map((row, i) => (
              <tr
                key={row.what}
                style={{
                  opacity: i < n ? 1 : 0.15,
                  background: i >= n - 2 && i < n ? 'color-mix(in srgb, var(--c-dns) 12%, transparent)' : undefined,
                }}
              >
                <td style={td}>{row.what}</td>
                <td style={{ ...td, fontFamily: 'var(--mono)', fontSize: 11.5 }}>{row.calc}</td>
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

function Bar({ label, value, max, cap, tone, note }: { label: string; value: number; max: number; cap?: number; tone: Tone; note: string }) {
  return (
    <div style={{ marginTop: 8 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13.5 }}>
        <span>{label}</span>
        <b style={{ color: `var(--c-${tone})` }}>{note}</b>
      </div>
      <div style={{ position: 'relative', height: 14, borderRadius: 7, background: 'var(--panel-2)', border: '1px solid var(--line-2)' }}>
        <div style={{ width: `${Math.min(100, (value / max) * 100)}%`, height: '100%', borderRadius: 7, background: `var(--c-${tone})`, opacity: 0.75 }} />
        {cap != null && <div style={{ position: 'absolute', left: `${(cap / max) * 100}%`, top: -3, bottom: -3, borderLeft: '2px dashed var(--text)' }} />}
      </div>
    </div>
  );
}

function NaiveView({ n }: { n: number }) {
  return (
    <Html x={15} y={50} w={930} h={392}>
      <div style={{ display: 'grid', gridTemplateColumns: '0.95fr 1.05fr', gap: 12 }}>
        <div style={card('app')}>
          <b>20 worker</b> <span style={{ color: 'var(--muted)' }}>mỗi giây, mỗi worker:</span>
          <div style={{ ...mono, whiteSpace: 'pre', marginTop: 4, lineHeight: 1.5 }}>
            {`SELECT id, payload FROM jobs
 WHERE status = 'pending'
   AND run_at <= now()
 ORDER BY run_at LIMIT 500
 FOR UPDATE SKIP LOCKED;
-- chạy, rồi UPDATE status`}
          </div>
          <div style={{ marginTop: 8, fontSize: 14 }}>
            Bảng <code>jobs</code>: 100 triệu hàng, index <code>(status, run_at)</code>, một primary.
          </div>
        </div>
        <div style={card(n >= 2 ? 'danger' : 'muted')}>
          <b>Lúc 09:00:00</b> <span style={{ color: 'var(--muted)' }}>{fmt(E.atZero)} job đến hạn</span>
          <Bar label="Ghi cần (xả trong 60 s) / primary chịu" value={120} max={130} cap={10} tone={n >= 2 ? 'danger' : 'muted'} note="120k/s ≫ ~10k/s" />
          <Bar label="Thời gian xả hết đợt :00 / SLO 60 s" value={n >= 2 ? 720 : 0} max={760} cap={60} tone="danger" note={n >= 2 ? `${Math.round(E.naiveDrain / 60)} phút` : '…'} />
          {n >= 3 && (
            <>
              <Bar label="Dead tuple sau 12 phút" value={7.2} max={8} tone="danger" note="7,2 triệu" />
              <Bar label="Một lần poll" value={800} max={850} cap={5} tone="danger" note="5 ms → 800 ms" />
              <div style={{ marginTop: 8, fontSize: 14, color: 'var(--c-danger)' }}>
                DELETE job cũ = thêm dead tuple · primary chết = không job nào chạy
              </div>
            </>
          )}
        </div>
      </div>
    </Html>
  );
}

/* --- Sơ đồ kiến trúc --- */
const G: Record<Node, [number, number, number, number]> = {
  svc: [15, 62, 110, 84],
  api: [140, 62, 140, 84],
  store: [296, 54, 216, 196],
  etcd: [296, 268, 216, 96],
  sched: [528, 54, 214, 310],
  kafka: [758, 54, 188, 84],
  exec: [758, 156, 188, 112],
  target: [758, 286, 188, 78],
};
const AT: Record<Node, [number, number]> = {
  svc: [70, 180],
  api: [210, 180],
  store: [404, 222],
  etcd: [404, 395],
  sched: [635, 330],
  kafka: [852, 395],
  exec: [852, 395],
  target: [852, 395],
};
const WIRES: [Node, Node, [number, number], [number, number]][] = [
  ['svc', 'api', [125, 104], [140, 104]],
  ['api', 'store', [280, 104], [296, 104]],
  ['store', 'sched', [512, 130], [528, 130]],
  ['etcd', 'sched', [512, 316], [528, 316]],
  ['sched', 'kafka', [742, 96], [758, 96]],
  ['kafka', 'exec', [852, 138], [852, 156]],
  ['exec', 'target', [852, 268], [852, 286]],
];

function clampX(x: number, layers: PacketLayer[], caption?: string) {
  const w = Math.max(layers.reduce((a, l) => a + textWidth(typeof l === 'string' ? l : l.text) + 12, 0) + 6, caption ? textWidth(caption) + 12 : 0);
  return Math.min(Math.max(x, w / 2 + 6), 954 - w / 2);
}

function ArchView({ s }: { s: S }) {
  const on = (n: Node) => s.shown.includes(n);
  const h = (n: Node) => s.hl.includes(n);
  const box = (n: Node, title: string, sub: string, tone: Tone, children?: ReactNode) => {
    if (!on(n)) return null;
    const [x, y, w, hh] = G[n];
    return (
      <Box key={n} x={x} y={y} w={w} h={hh} title={title} sub={sub} tone={tone} active={h(n)}>
        {children}
      </Box>
    );
  };
  return (
    <>
      {WIRES.map(([a, b, f, t]) => (on(a) && on(b) ? <Wire key={a + b} from={f} to={t} tone={a === 'etcd' ? 'dns' : 'net'} arrow="end" active={h(a) && h(b)} /> : null))}
      {box('svc', 'Dịch vụ khác', 'tạo / huỷ job', 'app')}
      {box('api', 'Scheduler API', 'ghi vào đúng shard', 'app')}
      {box(
        'store',
        'Job store',
        `${E.clusters} cluster PG · ${E.shards} shard`,
        'kernel',
        <Html x={8} y={46} w={200} h={144}>
          <table style={{ width: '100%', borderCollapse: 'collapse', ...mono, fontSize: 11, whiteSpace: 'nowrap' }}>
            <thead>
              <tr style={{ color: 'var(--muted)', fontFamily: 'var(--hand)', fontSize: 13, textAlign: 'left' }}>
                <th style={{ fontWeight: 400, padding: '1px 3px' }}>shard·phút</th>
                <th style={{ fontWeight: 400, padding: '1px 3px' }}>job</th>
                <th style={{ fontWeight: 400, padding: '1px 3px' }}>state</th>
              </tr>
            </thead>
            <tbody>
              {s.bucket.map((b, i) => (
                <tr key={i} style={{ borderTop: '1px solid var(--line-2)', color: b[3] === 'fired' ? 'var(--c-ok)' : undefined }}>
                  <td style={{ padding: '3px 3px' }}>
                    {b[0]}·{b[1]}
                  </td>
                  <td style={{ padding: '3px 3px' }}>{b[2]}</td>
                  <td style={{ padding: '3px 3px' }}>{b[3]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Html>,
      )}
      {box(
        'etcd',
        'etcd (3 node)',
        'lease mỗi shard · epoch',
        'dns',
        <>
          <text x={12} y={62} className="label mono" fontSize={11}>
            /sched/shards/037 → node-f
          </text>
          <text x={12} y={80} className="label mono" fontSize={11}>
            TTL 10 s · rev 41
          </text>
        </>,
      )}
      {box(
        'sched',
        `Scheduler ×${E.schedNodes}`,
        'chủ shard · timer trong RAM',
        'app',
        <Html x={8} y={46} w={198} h={258}>
          <table style={{ width: '100%', borderCollapse: 'collapse', ...mono, fontSize: 11 }}>
            <tbody>
              {s.rows.map((rw, i) => (
                <tr key={rw.id} style={{ borderTop: '1px solid var(--line-2)', color: rw.tone === 'app' ? undefined : `var(--c-${rw.tone})` }}>
                  <td style={{ padding: '3px 2px', whiteSpace: 'nowrap' }}>
                    <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 4, background: NODE_COLOR[i], marginRight: 4 }} />
                    {rw.id}
                  </td>
                  <td style={{ padding: '3px 2px', color: 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 104 }}>{rw.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Html>,
      )}
      {box('kafka', 'Kafka', 'due-high · due-normal', 'kernel')}
      {box('exec', `Executor ×${E.execNodes}`, 'idempotency key', 'ok', <Html x={8} y={46} w={172} h={60}><div style={{ ...mono, fontSize: 11, lineHeight: 1.5 }}>done:j-9f1:09:00 ✓<br />timeout 5 s · backoff</div></Html>)}
      {box('target', 'Đích', 'webhook / queue dịch vụ', 'app')}
      {s.pkts.map((p) => (
        <Packet key={p.key} x={clampX(AT[p.at][0], p.layers, p.caption)} y={AT[p.at][1] + (p.dy ?? 0)} layers={p.layers} caption={p.caption} />
      ))}
    </>
  );
}

/* --- Lưới shard --- */
function ShardView({ s, assign }: { s: S; assign: Assign }) {
  const cell = 17;
  const x0 = 24;
  const y0 = 62;
  const owners = new Map<number, number>();
  s.owner.forEach((o) => owners.set(o, (owners.get(o) ?? 0) + 1));
  return (
    <>
      {s.owner.map((o, i) => {
        const cx = x0 + (i % 16) * cell;
        const cy = y0 + Math.floor(i / 16) * cell;
        const wasDead = s.dead >= 0 && i % 8 === s.dead;
        const isSlow = s.slow >= 0 && i % 8 === s.slow;
        const fill = o < 0 ? 'var(--line-2)' : wasDead && o === s.dead ? 'var(--panel-2)' : NODE_COLOR[o];
        return (
          <rect
            key={i}
            x={cx}
            y={cy}
            width={cell - 3}
            height={cell - 3}
            rx={3}
            style={{
              fill,
              opacity: o < 0 ? 0.6 : 0.75,
              stroke: wasDead ? 'var(--c-danger)' : isSlow ? 'var(--c-kernel)' : 'none',
              strokeWidth: wasDead || isSlow ? 2.2 : 0,
            }}
          />
        );
      })}
      <text x={x0} y={y0 + 16 * cell + 16} className="label" fontSize={12.5} style={{ fill: 'var(--muted)' }}>
        256 shard (16 × 16) · màu = node chủ
      </text>
      <Html x={316} y={56} w={300} h={300}>
        <div style={{ ...card('app'), padding: '4px 8px' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', ...mono, fontSize: 11.5 }}>
            <thead>
              <tr style={{ color: 'var(--muted)', fontFamily: 'var(--hand)', fontSize: 13.5 }}>
                <th style={{ textAlign: 'left', fontWeight: 400 }}>node</th>
                <th style={{ textAlign: 'left', fontWeight: 400 }}>shard</th>
                <th style={{ textAlign: 'left', fontWeight: 400 }}>ghi chú</th>
              </tr>
            </thead>
            <tbody>
              {s.rows.map((rw, i) => (
                <tr key={rw.id} style={{ borderTop: '1px solid var(--line-2)', color: rw.tone === 'app' ? undefined : `var(--c-${rw.tone})` }}>
                  <td style={{ padding: '3px 2px', whiteSpace: 'nowrap' }}>
                    <span style={{ display: 'inline-block', width: 9, height: 9, borderRadius: 5, background: NODE_COLOR[i], marginRight: 4 }} />
                    {rw.id}
                  </td>
                  <td style={{ padding: '3px 2px' }}>{assign === 'skip' ? '—' : i === s.dead && s.owner.every((o) => o !== s.dead) ? 0 : (owners.get(i) ?? 0)}</td>
                  <td style={{ padding: '3px 2px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 150 }}>{rw.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Html>
      <Html x={630} y={56} w={316} h={300}>
        <div style={{ ...card(s.shardTone), fontSize: 14 }}>
          <b>{s.shardTitle}</b>
          <div style={{ marginTop: 4 }}>{s.shardNote}</div>
          <div style={{ marginTop: 8, color: 'var(--muted)' }}>{ASSIGN_NAME[assign]}</div>
        </div>
      </Html>
      <Html x={316} y={364} w={630} h={78}>
        <div style={{ ...card('muted'), fontSize: 13.5, padding: '4px 10px' }}>
          {assign === 'lease'
            ? 'Lease: TTL 10 s đếm ở etcd. Chủ mới nhận shard → epoch mới → câu bù nạp job quá hạn → nạp trước 5 phút.'
            : assign === 'static'
              ? 'Chia tĩnh: không có ai kiểm tra chủ còn sống. Đổi chủ = sửa cấu hình + khởi động lại.'
              : 'Không chủ: SKIP LOCKED giành từng hàng; chịu lỗi tốt, nhưng mỗi job tốn thêm một lần ghi claim.'}
        </div>
      </Html>
    </>
  );
}

/* --- Đồng hồ --- */
const TIMER_ROWS: [Timer, string, string, string, string, string][] = [
  ['wheel', '~10 ms (tick)', '0 (đã nạp)', '~50 ms', '~62 MB', 'O(1)'],
  ['heap', '~1 ms', '0 (đã nạp)', '~0,5 s', '~70 MB', 'O(log n) / lười'],
  ['poll', '≤ 1 s + query', '3,6M hàng trong vài giây', 'không đáng kể', '0', 'không cần'],
];

function TimerView({ timer, assign, n }: { timer: Timer; assign: Assign; n: number }) {
  const cx = 170;
  const cy = 210;
  return (
    <>
      {timer === 'wheel' && (
        <g>
          {Array.from({ length: 60 }).map((_, i) => {
            const a = (i / 60) * Math.PI * 2 - Math.PI / 2;
            const r1 = 70;
            const r2 = 100;
            const hot = i === 0;
            return (
              <line
                key={i}
                x1={cx + Math.cos(a) * r1}
                y1={cy + Math.sin(a) * r1}
                x2={cx + Math.cos(a) * r2}
                y2={cy + Math.sin(a) * r2}
                style={{ stroke: hot ? 'var(--c-danger)' : i === 17 ? 'var(--c-dns)' : 'var(--line-2)', strokeWidth: hot ? 7 : i === 17 ? 5 : 3 }}
              />
            );
          })}
          {Array.from({ length: 8 }).map((_, i) => {
            const a = (i / 8) * Math.PI * 2 - Math.PI / 2;
            return (
              <g key={i}>
                <circle cx={cx + Math.cos(a) * 128} cy={cy + Math.sin(a) * 128} r={15} style={{ fill: 'color-mix(in srgb, var(--c-app) 14%, transparent)', stroke: 'var(--c-app)' }} />
                <text x={cx + Math.cos(a) * 128} y={cy + Math.sin(a) * 128 + 4} textAnchor="middle" className="label mono" fontSize={10}>
                  +{i}′
                </text>
              </g>
            );
          })}
          <line x1={cx} y1={cy} x2={cx} y2={cy - 66} style={{ stroke: 'var(--c-danger)', strokeWidth: 2.5 }} />
          <circle cx={cx} cy={cy} r={4} style={{ fill: 'var(--c-danger)' }} />
          <text x={cx} y={cy + 24} textAnchor="middle" className="label" fontSize={12.5}>
            09:00:00
          </text>
          <text x={cx} y={cy + 40} textAnchor="middle" className="label" fontSize={12} style={{ fill: 'var(--c-danger)' }}>
            ô 0: 450k job
          </text>
        </g>
      )}
      {timer === 'heap' && (
        <g>
          {[
            [170, 100, '09:00:00'],
            [100, 170, '09:00:00'],
            [240, 170, '09:00:01'],
            [60, 240, '09:00:00'],
            [140, 240, '09:00:03'],
            [200, 240, '09:00:02'],
            [280, 240, '09:01:10'],
          ].map(([x, y, t], i) => (
            <g key={i}>
              {i > 0 && (
                <line
                  x1={x as number}
                  y1={y as number}
                  x2={i <= 2 ? 170 : i <= 4 ? 100 : 240}
                  y2={i <= 2 ? 100 : 170}
                  style={{ stroke: 'var(--line-2)', strokeWidth: 1.5 }}
                />
              )}
              <rect x={(x as number) - 34} y={(y as number) - 13} width={68} height={26} rx={8} style={{ fill: 'var(--panel)', stroke: i === 0 ? 'var(--c-danger)' : 'var(--c-app)', strokeWidth: i === 0 ? 2.2 : 1.3 }} />
              <text x={x as number} y={(y as number) + 4} textAnchor="middle" className="label mono" fontSize={10.5}>
                {t}
              </text>
            </g>
          ))}
          <text x={170} y={296} textAnchor="middle" className="label" fontSize={12.5}>
            đỉnh heap = job sớm nhất · lấy ra O(log n)
          </text>
          <text x={170} y={316} textAnchor="middle" className="label" fontSize={12} style={{ fill: 'var(--c-danger)' }}>
            09:00:00 → 450k lần pop
          </text>
        </g>
      )}
      {timer === 'poll' && (
        <g>
          {Array.from({ length: 6 }).map((_, i) => (
            <g key={i}>
              <line x1={40 + i * 55} y1={120} x2={40 + i * 55} y2={300} style={{ stroke: 'var(--line-2)', strokeDasharray: '4 4' }} />
              <text x={40 + i * 55} y={112} textAnchor="middle" className="label mono" fontSize={10}>
                :0{i}
              </text>
              <rect x={40 + i * 55 - 4} y={i === 0 ? 140 : 280 - 8} width={8} height={i === 0 ? 150 : 8} rx={3} style={{ fill: `var(--c-${i === 0 ? 'danger' : 'kernel'})`, opacity: 0.75 }} />
            </g>
          ))}
          <text x={40} y={322} className="label" fontSize={12.5}>
            rows đọc mỗi giây (cột): dồn hết vào giây :00
          </text>
          <text x={40} y={340} className="label" fontSize={12} style={{ fill: 'var(--c-danger)' }}>
            {assign === 'skip' ? '8 node × 256 shard poll cùng lúc' : '8 node × 32 shard poll cùng lúc'}
          </text>
        </g>
      )}
      <Html x={350} y={56} w={596} h={300}>
        <div style={{ ...card('dns'), padding: '4px 10px', opacity: n >= 2 ? 1 : 0.9 }}>
          <b>Cùng một node, ~{k(E.perNode)} job lúc 09:00:00</b>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5, marginTop: 4 }}>
            <thead>
              <tr style={{ color: 'var(--muted)', textAlign: 'left' }}>
                <th style={{ fontWeight: 400, padding: '2px 4px' }}>Cách</th>
                <th style={{ fontWeight: 400, padding: '2px 4px' }}>Chính xác</th>
                <th style={{ fontWeight: 400, padding: '2px 4px' }}>Đọc DB lúc :00</th>
                <th style={{ fontWeight: 400, padding: '2px 4px' }}>CPU phát</th>
                <th style={{ fontWeight: 400, padding: '2px 4px' }}>RAM</th>
                <th style={{ fontWeight: 400, padding: '2px 4px' }}>Huỷ job</th>
              </tr>
            </thead>
            <tbody>
              {TIMER_ROWS.map((r) => (
                <tr
                  key={r[0]}
                  style={{
                    borderTop: '1px solid var(--line-2)',
                    fontWeight: r[0] === timer ? 700 : 400,
                    background: r[0] === timer ? 'color-mix(in srgb, var(--c-dns) 14%, transparent)' : undefined,
                    opacity: n >= 2 || r[0] === timer ? 1 : 0.35,
                  }}
                >
                  <td style={{ padding: '3px 4px' }}>{TIMER_NAME[r[0]]}</td>
                  {r.slice(1).map((c, i) => (
                    <td key={i} style={{ padding: '3px 4px', color: i === 1 && r[0] === 'poll' ? 'var(--c-danger)' : undefined }}>
                      {c}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {assign === 'skip' && <div style={{ marginTop: 6, fontSize: 13.5, color: 'var(--c-kernel)' }}>Không chủ shard → chỉ poll được.</div>}
        </div>
      </Html>
      <Html x={350} y={364} w={596} h={78}>
        <div style={{ ...card('muted'), fontSize: 13.5, padding: '4px 10px' }}>
          Nạp trước 5 phút rải {k(E.atZero)} lần đọc của 09:00 ra 08:55–09:00 (~{k(E.atZero / 300)} hàng/s), thay vì dồn vào đúng một giây.
        </div>
      </Html>
    </>
  );
}

/* --- Đỉnh :00 --- */
function HerdView({ s }: { s: S }) {
  const X0 = 70;
  const X1 = 560;
  const Y0 = 330;
  const Y1 = 80;
  const tx = (t: number) => X0 + ((X1 - X0) * t) / 180;
  const ty = (v: number) => Y0 - ((Y0 - Y1) * v) / E.atZero;
  const ts = Array.from({ length: 37 }, (_, i) => i * 5);
  const naive = ts.map((t) => Math.max(0, E.atZero - E.naiveJobsPerS * t));
  const good = ts.map((t) => Math.max(0, E.atZero - E.need * t));
  const path = (vals: number[]) => vals.map((v, i) => `${i ? 'L' : 'M'}${tx(ts[i]).toFixed(1)},${ty(v).toFixed(1)}`).join(' ');
  return (
    <>
      <text x={X0} y={68} className="label" fontSize={13.5}>
        Job đã đến hạn mà chưa chạy, tính từ 09:00:00
      </text>
      <line x1={X0} y1={Y0} x2={X1} y2={Y0} style={{ stroke: 'var(--text)', strokeWidth: 1.3 }} />
      <line x1={X0} y1={Y0} x2={X0} y2={Y1} style={{ stroke: 'var(--text)', strokeWidth: 1.3 }} />
      {[0, 60, 120, 180].map((t) => (
        <text key={t} x={tx(t)} y={Y0 + 16} textAnchor="middle" className="label mono" fontSize={10.5} style={{ fill: 'var(--muted)' }}>
          +{t}s
        </text>
      ))}
      {[0, 0.5, 1].map((f) => (
        <text key={f} x={X0 - 6} y={ty(E.atZero * f) + 4} textAnchor="end" className="label mono" fontSize={10.5} style={{ fill: 'var(--muted)' }}>
          {k(E.atZero * f)}
        </text>
      ))}
      <line x1={tx(60)} y1={Y1} x2={tx(60)} y2={Y0} style={{ stroke: 'var(--c-ok)', strokeDasharray: '5 4' }} />
      <text x={tx(60) + 5} y={Y1 + 12} className="label" fontSize={12} style={{ fill: 'var(--c-ok)' }}>
        SLO 60 s
      </text>
      <path d={path(naive)} style={{ fill: 'none', stroke: 'var(--c-danger)', strokeWidth: 2.5 }} />
      <path d={path(good)} style={{ fill: 'none', stroke: 'var(--c-ok)', strokeWidth: 2.5 }} />
      <text x={tx(120)} y={ty(naive[24]) - 10} className="label" fontSize={12.5} style={{ fill: 'var(--c-danger)' }}>
        ngây thơ: 5k/s → 12 phút
      </text>
      <text x={tx(64)} y={Y0 - 14} className="label" fontSize={12.5} style={{ fill: 'var(--c-ok)' }}>
        Kafka + {E.execNodes} executor: 60k/s
      </text>
      <Html x={590} y={56} w={356} h={386}>
        <div style={{ ...card(s.herdFair ? 'ok' : 'muted'), fontSize: 14, padding: '6px 10px' }}>
          <b>{s.herdFair ? 'Có làn ưu tiên + hạn mức tenant' : 'Một hàng FIFO cho mọi tenant'}</b>
          {(
            [
              ['due-high (1%)', s.herdFair ? 1.8 : 59, 'ok'],
              ['tenant nhỏ (45%)', s.herdFair ? 32 : 59, 'app'],
              ['MegaShop bulk (55%)', s.herdFair ? 200 : 60, 'kernel'],
            ] as [string, number, Tone][]
          ).map(([name, sec, tone]) => (
            <div key={name} style={{ marginTop: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>{name}</span>
                <b style={{ color: `var(--c-${tone})` }}>xong sau {String(sec).replace('.', ',')} s</b>
              </div>
              <div style={{ height: 12, borderRadius: 6, background: 'var(--panel-2)', border: '1px solid var(--line-2)' }}>
                <div style={{ width: `${Math.min(100, (sec / 200) * 100)}%`, height: '100%', borderRadius: 6, background: `var(--c-${tone})`, opacity: 0.75 }} />
              </div>
            </div>
          ))}
          <div style={{ marginTop: 10, color: 'var(--muted)' }}>
            {s.herdFair
              ? 'High có executor dành riêng 20k/s. MegaShop bị giới hạn 10k/s theo gói bulk; phần còn lại cho tenant khác.'
              : 'MegaShop đặt 2 triệu job lúc 9h: job OTP của tenant nhỏ xếp sau hàng triệu email.'}
          </div>
        </div>
      </Html>
    </>
  );
}

const COST = [
  ['Job store', `${E.clusters} cluster Postgres (primary + replica)`, 6400],
  ['Scheduler', `${E.schedNodes} node vừa (RAM 4 GB)`, 600],
  ['etcd', '3 node nhỏ, 3 AZ', 150],
  ['Kafka', '3 broker, message sống 1 ngày', 900],
  ['Executor', `${E.execNodes} node, autoscale theo lag`, 1800],
  ['Redis (done:key)', '~300 triệu key × 48 h', 1200],
] as const;
const COST_SUM = COST.reduce((a, c) => a + c[2], 0);

const TRADE = [
  ['Bucket phút + 256 shard', 'Đọc theo khoảng khoá nhỏ, chia nhiều cluster', 'Đổi số shard phải dời dữ liệu', 'Khi bảng đơn vượt sức một primary'],
  ['Lease etcd + epoch', 'Tự chuyển giao trong ~TTL, có fencing', 'Thêm một hệ thống (etcd) phải vận hành', 'Mặc định ở quy mô này'],
  ['Chia tĩnh', 'Không phụ thuộc gì', 'Node chết = chờ người', 'Cụm nhỏ, ít khi đổi'],
  ['Không chủ (SKIP LOCKED)', 'Chịu lỗi tự nhiên', 'Thêm lần ghi claim, poll tốn DB', 'Dưới ~1k job/s'],
  ['Nạp trước + wheel', 'Không đọc DB lúc :00, chính xác ~10 ms', 'Job tạo trong 5 phút tới phải đẩy thẳng vào node chủ', 'Khi có đỉnh giờ tròn'],
  ['Produce rồi mới đánh dấu', 'Không mất job', 'Có phát trùng → cần idempotency key', 'Luôn'],
  ['Làn ưu tiên + hạn mức tenant', 'Job gấp không chờ job bulk', 'Thêm topic, thêm cấu hình gói', 'Khi có tenant lớn'],
];

function CostView({ n }: { n: number }) {
  const th: CSSProperties = { textAlign: 'left', padding: '2px 8px', color: 'var(--muted)', fontWeight: 400 };
  const td: CSSProperties = { padding: '3px 8px', borderTop: '1px solid var(--line-2)', verticalAlign: 'top' };
  return (
    <Html x={15} y={50} w={930} h={392}>
      {n === 1 ? (
        <div style={card('dns')}>
          <b>Chi phí ước tính mỗi tháng</b> <span style={{ color: 'var(--muted)' }}>(on-demand, số tròn để so sánh)</span>
          <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 4, fontSize: 14 }}>
            <tbody>
              {COST.map((c) => (
                <tr key={c[0]}>
                  <td style={{ ...td, width: 150 }}>{c[0]}</td>
                  <td style={td}>{c[1]}</td>
                  <td style={{ ...td, textAlign: 'right', fontFamily: 'var(--mono)', fontSize: 12.5 }}>${fmt(c[2])}</td>
                  <td style={{ ...td, width: 220 }}>
                    <div style={{ height: 10, width: `${(c[2] / 6400) * 100}%`, background: 'var(--c-dns)', opacity: 0.6, borderRadius: 5, marginTop: 4 }} />
                  </td>
                </tr>
              ))}
              <tr>
                <td style={{ ...td, fontWeight: 700 }}>Tổng</td>
                <td style={td}>4,5 tỷ lần chạy/tháng</td>
                <td style={{ ...td, textAlign: 'right', fontFamily: 'var(--mono)', fontSize: 12.5, fontWeight: 700 }}>${fmt(COST_SUM)}</td>
                <td style={{ ...td, fontWeight: 700 }}>≈ ${((COST_SUM / 4.5e9) * 1e6).toFixed(1)} / triệu lần</td>
              </tr>
            </tbody>
          </table>
        </div>
      ) : (
        <div style={{ ...card('dns'), padding: '4px 10px' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5 }}>
            <thead>
              <tr>
                <th style={th}>Lựa chọn</th>
                <th style={th}>Được</th>
                <th style={th}>Mất</th>
                <th style={th}>Khi nào</th>
              </tr>
            </thead>
            <tbody>
              {TRADE.map((t) => (
                <tr key={t[0]}>
                  <td style={{ ...td, fontWeight: 700 }}>{t[0]}</td>
                  <td style={td}>{t[1]}</td>
                  <td style={td}>{t[2]}</td>
                  <td style={td}>{t[3]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Html>
  );
}

const PV = [
  ['Con số đỉnh, không phải trung bình', `TB ${k(E.execAvg)}/s, nhưng ${k(E.atZero)} job đúng 09:00:00 → cần ${k(E.need)}/s.`],
  ['Vì sao bảng đơn gãy', 'Trần ghi một primary, MVCC bloat do UPDATE status, một điểm chết.'],
  ['Bucket + shard', '(shard, run_minute, job_id), 256 shard trên 16 cluster, partition theo giờ, DROP để dọn.'],
  ['Một shard một chủ', 'Lease etcd TTL 10 s, epoch = revision làm fencing token; rendezvous khi đổi node.'],
  ['Nạp trước + timer wheel', 'Đọc bucket +5 phút, O(1) thêm/huỷ, không đọc DB lúc :00.'],
  ['Không mất, không trùng tới đích', 'Produce → ack → đánh dấu; executor + Idempotency-Key job_id:run_at.'],
  ['Công bằng', 'Làn due-high riêng, hạn mức theo tenant, cho phép window để rải đỉnh.'],
  ['Đồng hồ', 'Không chạy sớm: NTP + kiểm tra ở executor. GC dừng: fencing chặn chủ cũ.'],
];

function PvView() {
  return (
    <Html x={15} y={50} w={930} h={392}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        {PV.map((p, i) => (
          <div key={p[0]} style={{ ...card('dns'), fontSize: 14, padding: '4px 10px' }}>
            <b>
              {i + 1}. {p[0]}
            </b>
            <div>{p[1]}</div>
          </div>
        ))}
      </div>
    </Html>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const assign = parseAssign(inputs.assign);
  const timer: Timer = assign === 'skip' ? 'poll' : parseTimer(inputs.timer);
  return (
    <Stage label="Bộ lập lịch phân tán">
      <PhaseBar phase={s.phase} />
      {s.view === 'req' && <ReqView req={s.req} />}
      {s.view === 'est' && <EstView n={s.est} />}
      {s.view === 'naive' && <NaiveView n={s.naive} />}
      {s.view === 'arch' && <ArchView s={s} />}
      {s.view === 'shards' && <ShardView s={s} assign={assign} />}
      {s.view === 'timer' && <TimerView timer={timer} assign={assign} n={s.timerStep} />}
      {s.view === 'herd' && <HerdView s={s} />}
      {s.view === 'cost' && <CostView n={s.cost} />}
      {s.view === 'pv' && <PvView />}
      <Html x={10} y={448} w={940} h={50}>
        <div style={{ display: 'flex', gap: 8, height: '100%' }}>
          <Tile label="Job đến hạn" s={s.tiles.due} />
          <Tile label="Tồn chưa chạy" s={s.tiles.backlog} />
          <Tile label="Trễ so với run_at" s={s.tiles.delay} />
          <Tile label="Phát trùng" s={s.tiles.dup} />
          <Tile label="Ghi DB" s={s.tiles.writes} />
        </div>
      </Html>
      <Html x={10} y={502} w={940} h={34}>
        <div
          style={{
            borderTop: '1.5px dashed var(--line-2)',
            paddingTop: 4,
            fontSize: 15,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            color: s.status.tone === 'muted' ? 'var(--text)' : `var(--c-${s.status.tone})`,
          }}
        >
          {s.status.v}
        </div>
      </Html>
    </Stage>
  );
}

/* ================================================================
   Giải thích
   ================================================================ */

function Explain() {
  return (
    <>
      <h2>Yêu cầu &amp; SLO</h2>
      <p>
        Dịch vụ lập lịch dùng chung cho cả công ty: job chạy một lần (<code>run_at</code>) hoặc theo <code>cron</code>, gọi webhook hoặc đẩy vào
        queue của dịch vụ đích. 100 triệu job đang chờ, 150 triệu lần chạy mỗi ngày.
      </p>
      <ul>
        <li>Không bao giờ chạy trước run_at. Bình thường p99 trễ ≤ 2 s.</li>
        <li>Đỉnh giờ tròn xả hết ≤ 60 s; job ưu tiên cao vẫn ≤ 2 s.</li>
        <li>At-least-once, không mất job đã ack, kể cả khi node chết; mỗi lần chạy mang idempotency key.</li>
        <li>Một tenant lớn không làm trễ tenant khác.</li>
      </ul>

      <h2>Ước lượng</h2>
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
      <p>
        Bài học ước lượng: với scheduler, <b>phân bố</b> quan trọng hơn trung bình. Hãy hỏi "có bao nhiêu job cùng một giây" trước khi hỏi "bao
        nhiêu job mỗi ngày".
      </p>

      <h2>Thiết kế ngây thơ và chỗ gãy</h2>
      <p>
        Một bảng <code>jobs</code>, index <code>(status, run_at)</code>, worker poll bằng <code>FOR UPDATE SKIP LOCKED</code>. Rất tốt tới vài
        trăm job/s (bài <a href="/courses/capstone/scheduled-jobs">Gửi nhắc lịch khi chạy 3 server</a>). Ở đỉnh 3,6 triệu job: trần ghi của một
        primary cho ~5k job/s → 12 phút; mỗi UPDATE status để lại dead tuple, index phình, poll chậm dần; DELETE dọn dẹp làm bloat thêm; một máy
        chết là dừng tất cả.
      </p>

      <h2>Kiến trúc</h2>
      <ol>
        <li>
          <b>Scheduler API</b> ghi job vào shard <code>hash(job_id) % 256</code>, bucket <code>date_trunc('minute', run_at)</code>. Job tạo cho 5
          phút tới được đẩy thẳng tới node chủ để vào timer ngay.
        </li>
        <li>
          <b>Job store</b>: 16 cluster Postgres, khoá chính <code>(shard, run_minute, job_id)</code>, partition theo giờ, dọn bằng{' '}
          <code>DROP</code>.
        </li>
        <li>
          <b>etcd</b>: mỗi shard một key có lease TTL 10 s; revision lúc nhận là epoch (fencing token).
        </li>
        <li>
          <b>Scheduler node</b>: với mỗi shard mình giữ, nạp trước bucket 5 phút tới vào timer wheel; đến giờ thì produce vào Kafka, ack rồi mới
          đánh dấu fired và chèn lần cron kế trong cùng transaction.
        </li>
        <li>
          <b>Kafka</b> <code>due-high</code> / <code>due-normal</code> (key = tenant) và <b>executor</b> gọi đích với{' '}
          <code>Idempotency-Key: job_id:run_at</code>, ghi <code>done:…</code> vào Redis.
        </li>
      </ol>

      <h2>Đi sâu 1: chia việc cho node</h2>
      <table>
        <thead>
          <tr>
            <th>Cách</th>
            <th>Node chết</th>
            <th>Thêm node</th>
            <th>Tải DB</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Lease etcd + epoch</td>
            <td>Tự chuyển giao sau TTL (~10–15 s)</td>
            <td>~1/N shard đổi chủ (rendezvous)</td>
            <td>1 ghi/job</td>
          </tr>
          <tr>
            <td>Chia tĩnh shard % N</td>
            <td>Chờ người (~15 phút)</td>
            <td>Gần như mọi shard đổi chủ, restart cả cụm</td>
            <td>1 ghi/job</td>
          </tr>
          <tr>
            <td>Không chủ, SKIP LOCKED</td>
            <td>Chờ claim hết hạn (60 s) cho phần đã claim</td>
            <td>Chạy thêm là xong</td>
            <td>Thêm claim; N × 256 poll/s</td>
          </tr>
        </tbody>
      </table>

      <h2>Đi sâu 2: đồng hồ trong node</h2>
      <p>
        <b>Timer wheel phân tầng</b>: thêm/huỷ O(1), tick xử lý một ô. <b>Min-heap</b>: O(log n), huỷ lười. <b>Poll</b>: không state, nhưng đọc
        DB dồn vào giây :00 và độ chính xác ~1 s. Điểm then chốt chung của wheel và heap: <b>nạp trước</b> biến đỉnh đọc 3,6 triệu hàng thành
        một dòng đều ~12k hàng/s trong 5 phút trước đó.
      </p>

      <h2>Đi sâu 3: đỉnh giờ tròn và công bằng</h2>
      <ul>
        <li>Kafka hấp thụ đỉnh trong vài giây; executor xả theo sức (60k/s); autoscale executor theo lag.</li>
        <li>Làn <code>due-high</code> với executor dành riêng: job gấp không xếp sau job bulk.</li>
        <li>Hạn mức theo tenant (token bucket mỗi tenant ở executor), và tham số <code>window</code> để rải các job "khoảng 9h".</li>
      </ul>

      <h2>Kịch bản lỗi</h2>
      <ul>
        <li>
          <b>Node chết</b>: lease hết hạn → node khác nhận shard, chạy câu bù cho job quá hạn. Phát trùng phần đã produce mà chưa đánh dấu →
          idempotency key.
        </li>
        <li>
          <b>Đồng hồ nhanh</b>: chạy sớm. NTP/chrony + cảnh báo lệch; executor kiểm tra <code>now() ≥ run_at</code> bằng đồng hồ của nó. TTL lease
          đếm ở etcd nên không bị lệch offset ảnh hưởng.
        </li>
        <li>
          <b>GC dừng / VM treo</b>: chủ cũ tỉnh dậy sau khi mất lease. Fencing: mọi lần ghi mang epoch, DB từ chối epoch cũ.
        </li>
        <li>
          <b>Một AZ mất</b>: etcd 3 node ở 3 AZ còn quorum; scheduler ở AZ còn lại nhận shard sau TTL; Postgres failover sang replica (vài chục
          giây) → job trễ, không mất.
        </li>
        <li>
          <b>Retry storm</b>: đích lỗi hàng loạt → executor thử lại có backoff + jitter, circuit breaker theo đích, giới hạn số lần thử rồi đưa
          vào dead-letter.
        </li>
      </ul>

      <h2>Chi phí &amp; đánh đổi</h2>
      <p>
        ≈ ${fmt(COST_SUM)}/tháng cho ~4,5 tỷ lần chạy (≈ ${((COST_SUM / 4.5e9) * 1e6).toFixed(1)} mỗi triệu lần). Job store chiếm hơn nửa.
      </p>
      <table>
        <thead>
          <tr>
            <th>Lựa chọn</th>
            <th>Được</th>
            <th>Mất</th>
            <th>Khi nào</th>
          </tr>
        </thead>
        <tbody>
          {TRADE.map((t) => (
            <tr key={t[0]}>
              <td>{t[0]}</td>
              <td>{t[1]}</td>
              <td>{t[2]}</td>
              <td>{t[3]}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Đánh dấu 'fired' rồi mới produce: chết giữa chừng là mất job vĩnh viễn.</li>
        <li>Tính lần cron kế từ <code>now()</code>: lịch trôi dần vài giây mỗi lần, và hai lần phát ra hai chuỗi khác nhau.</li>
        <li>Idempotency key chỉ có job_id: lần chạy 10:00 bị coi là trùng với lần 09:00.</li>
        <li>Tin vào thời gian lease theo đồng hồ của node mà không có fencing token.</li>
        <li>Partition theo ngày nhưng dọn bằng DELETE: vẫn bloat. Dùng DROP partition.</li>
        <li>Scheduler tự gọi webhook trong vòng timer: một đích chậm làm trễ mọi job khác.</li>
      </ul>

      <h2>Kiểm tra bằng tay</h2>
      <pre>
        <code>{`# Ai đang giữ shard 37, lease còn bao lâu
etcdctl get /sched/shards/037 -w json | jq '.kvs[0].lease, .header.revision'
etcdctl lease timetolive <lease-id>

# Bucket 09:00 của shard 37 có bao nhiêu job chưa phát
psql -c "SELECT count(*) FROM job_buckets WHERE shard = 37 AND run_minute = '2026-11-30 09:00+00' AND state = 'scheduled';"

# Dead tuple của bảng ngây thơ sau một đợt :00
psql -c "SELECT n_live_tup, n_dead_tup, last_autovacuum FROM pg_stat_user_tables WHERE relname = 'jobs';"

# Lag của executor
kafka-consumer-groups.sh --bootstrap-server kafka:9092 --describe --group executor

# Độ lệch đồng hồ của node
chronyc tracking | grep -E 'System time|Last offset'

# Mô phỏng node chết và GC dừng
kill -9 $(pgrep -f scheduler-node-c)
kill -STOP $(pgrep -f scheduler-node-b); sleep 12; kill -CONT $(pgrep -f scheduler-node-b)`}</code>
      </pre>

      <h2>Nếu phỏng vấn</h2>
      <ul>
        {PV.map((p) => (
          <li key={p[0]}>
            <b>{p[0]}</b>: {p[1]}
          </li>
        ))}
      </ul>

      <h2>Bài tập tự làm</h2>
      <p>
        Dựng etcd (1 node), Postgres, Kafka, Redis bằng Docker Compose. Viết 3 scheduler node với 16 shard: lease TTL 5 s, nạp trước 1 phút vào
        min-heap, produce rồi mới đánh dấu. Sinh 200.000 job cùng một giây. Đo: thời gian xả, số job phát trùng, trễ p99. Sau đó{' '}
        <code>kill -9</code> một node 2 giây trước giờ G và <code>kill -STOP</code> một node 10 giây: chứng minh không job nào mất, không job nào
        chạy hai lần ở đích, và lần ghi của node bị dừng bị fencing từ chối.
      </p>

      <h2>Liên kết bài khác</h2>
      <ul>
        <li>
          <a href="/courses/capstone/scheduled-jobs">Gửi nhắc lịch khi chạy 3 server</a> (phiên bản Junior của bài này),{' '}
          <a href="/courses/distributed-systems/distributed-lock">Distributed lock</a>, <a href="/courses/distributed-systems/raft">Raft</a>.
        </li>
        <li>
          <a href="/courses/database/sharding">Sharding</a>, <a href="/courses/distributed-systems/consistent-hashing">Consistent hashing</a>,{' '}
          <a href="/courses/database/mvcc">MVCC</a>.
        </li>
        <li>
          <a href="/courses/infrastructure-devops/kafka">Kafka</a>, <a href="/courses/api-security/idempotency-key">Idempotency key</a>,{' '}
          <a href="/courses/scalability-reliability/retry-backoff">Retry &amp; backoff</a>,{' '}
          <a href="/courses/distributed-systems/clocks-ordering">Đồng hồ và thứ tự</a>.
        </li>
        <li>
          Cùng chặng: <a href="/courses/capstone/ad-click-aggregation">Đếm click quảng cáo</a>,{' '}
          <a href="/courses/capstone/multi-region-failover">Chạy hai region</a>.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'distributed-scheduler',
  section: 'capstone',
  order: 934,
  level: 'Senior',
  title: 'Bộ lập lịch cho 100 triệu job hẹn giờ',
  short: 'Chia job theo bucket thời gian, lease, timer wheel và chạy đúng giờ khi node chết',
  summary:
    'Bảng jobs khổng lồ không quét nổi: chia theo bucket phút và shard, worker nhận lease, timer wheel trong bộ nhớ, bù khi node chết, job lặp, độ trễ đúng giờ và thứ tự ưu tiên.',
  code: [
    { name: 'sched', lang: 'go', source: '', variants: SCHED, caption: 'Scheduler node: lease, nạp trước, phát, job lặp; executor' },
    { name: 'scheduler.sql', lang: 'sql', source: SQL, caption: 'PostgreSQL: bảng ngây thơ, bucket theo shard + phút, fencing' },
  ],
  inputs: [
    {
      key: 'assign',
      label: 'Đi sâu 1: chia shard',
      type: 'select',
      options: [
        { value: 'lease', label: 'Lease etcd + fencing' },
        { value: 'static', label: 'Chia tĩnh shard % N' },
        { value: 'skip', label: 'Không chủ, SKIP LOCKED' },
      ],
    },
    {
      key: 'timer',
      label: 'Đi sâu 2: đồng hồ',
      type: 'select',
      options: [
        { value: 'wheel', label: 'Nạp trước + timer wheel' },
        { value: 'heap', label: 'Nạp trước + min-heap' },
        { value: 'poll', label: 'Poll DB mỗi giây' },
      ],
    },
    { key: 'crash', label: 'Node chết trước giờ G', type: 'toggle', hint: 'node-c chết lúc 08:59:58, giữ 32 shard' },
    { key: 'skew', label: 'Lệch đồng hồ / GC dừng', type: 'toggle', hint: 'node-b nhanh 3 s, rồi dừng 12 s' },
  ],
  defaults: { assign: 'lease', timer: 'wheel', crash: false, skew: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Dịch vụ / scheduler / job' },
    { tone: 'kernel', label: 'Job store / Kafka / cảnh báo' },
    { tone: 'dns', label: 'etcd lease / bước hiện tại' },
    { tone: 'ok', label: 'Executor / đã xử lý đúng' },
    { tone: 'danger', label: 'Node chết, trễ, chạy sớm' },
  ],
};

export default lesson;
