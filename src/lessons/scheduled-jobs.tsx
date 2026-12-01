import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Strategy = 'leader' | 'skip';
type CellS = 'p' | 'r' | 'd' | 'dup' | 'k' | 'f';
interface Cell {
  s: CellS;
  w: number; // instance đang giữ (1..3), 0 = không ai
  n: number; // số lần đã gọi provider cho job này
}
interface TCell {
  t: string;
  tone?: Tone;
}
interface Row {
  t: string;
  c: (TCell | null)[];
}
interface Stat {
  v: string;
  tone: Tone;
}
interface S {
  phase: string;
  mode: 'sim' | 'compare';
  rows: Row[];
  grid: Cell[];
  gridNote: string;
  lock: { k: string; v: string; ttl: string; hl?: boolean }[];
  jobs: { id: string; st: string; by: string; until: string; att: string; tone?: Tone }[];
  jobsTitle: string;
  phone: string[];
  stats: { due: Stat; calls: Stat; dup: Stat; done: Stat; workers: Stat; waste: Stat };
}

const R = 100; // tin/giây mỗi instance: 10 lời gọi song song × 100 ms
const SMS = 800;
const GRID = 30;
const W_TONE: Tone[] = ['muted', 'app', 'net', 'dns'];

const fmt = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const money = (vnd: number) => (vnd >= 1e6 ? `${(vnd / 1e6).toFixed(1).replace('.', ',')} triệu ₫` : `${fmt(vnd)} ₫`);
function clock(sec: number) {
  const s = Math.round(sec);
  const m = Math.floor(s / 60);
  return `09:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** Ngây thơ: mỗi tick (mỗi phút) cả 3 instance nhặt lại mọi dòng chưa đánh dấu. */
function naiveTotal(n: number) {
  let t = 0;
  for (let i = 0; i < n; i++) t += 3 * (1 + Math.floor(i / (60 * R)));
  return t;
}
/** Cách 1: leader chết hoặc bị treo ở giây tc. */
function leaderFail(n: number, crash: boolean) {
  const tc = Math.min(50, Math.floor(n / R / 2));
  const lastRenew = Math.floor(tc / 10) * 10;
  const exp = lastRenew + 30;
  const ts = Math.ceil(exp / 60) * 60;
  const sentBefore = tc * R;
  if (crash) {
    return { tc, exp, ts, dup: 10, finish: ts + (n - sentBefore) / R, start: sentBefore };
  }
  const resume = tc + 40;
  const start = ts < resume ? sentBefore : sentBefore + (ts - resume) * R;
  const dup = Math.max(0, n - start);
  const finish = Math.max(resume + (n - sentBefore) / R, ts + Math.max(0, n - start) / R);
  return { tc, exp, ts, dup, finish, start, resume };
}
/** Cách 2: 3 worker; API-3 chết ở giây 1 khi đang gửi lô đầu (4/10 đã gửi), lease 5 phút tính từ 09:00:00. */
function skipCrash(n: number) {
  const tc = 1;
  const rest = Math.max(0, n - 3 * R * tc);
  return { tc, finishMain: tc + rest / (2 * R), reclaim: 301, sentInFlight: 4 };
}

/* ---------------- Code ---------------- */

const JOBS: CodeFile['variants'] = {
  go: {
    file: 'jobs.go',
    source: `// jobs.go: gửi nhắc lịch đúng giờ khi chạy 3 instance (pgx + go-redis + robfig/cron)

// ❌ Ngây thơ: instance nào cũng tự chạy cron mỗi phút
func startNaive(ctx context.Context) {
	c := cron.New()
	c.AddFunc("* * * * *", func() { sendDueNaive(ctx) }) // 3 instance = 3 cron cùng chạy «nCron»
	c.Start()
}

func sendDueNaive(ctx context.Context) {
	rows, _ := db.Query(ctx, "SELECT id, user_id, message FROM reminders WHERE sent = false AND remind_at <= now() ORDER BY id") «nSelect»
	list, _ := pgx.CollectRows(rows, pgx.RowToStructByName[Reminder]) «nSelect»
	for _, r := range list {
		notifier.Send(ctx, r.UserID, r.Message, "") // ~100 ms mỗi tin «nSend»
		db.Exec(ctx, "UPDATE reminders SET sent = true WHERE id = $1", r.ID) // đánh dấu SAU khi gửi «nMark»
	}
}

// Cách 1: bầu leader bằng Redis, chỉ leader chạy tick
var unlock = redis.NewScript(\`if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0\`) «leaderRelease»
var renew = redis.NewScript(\`if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) end return 0\`) «leaderRenew»

func tickLeader(ctx context.Context) {
	ok, _ := rdb.SetNX(ctx, "lock:cron:reminders", instanceID, 30*time.Second).Result() «leaderLock»
	if !ok { return } // instance khác đang là leader «leaderLock»
	t := time.NewTicker(10 * time.Second) // gia hạn mỗi 10 s, chỉ khi lock vẫn là của mình «leaderRenew»
	go func() { for range t.C { renew.Run(ctx, rdb, []string{"lock:cron:reminders"}, instanceID, 30000) } }() «leaderRenew»
	defer func() { t.Stop(); unlock.Run(ctx, rdb, []string{"lock:cron:reminders"}, instanceID) }() «leaderRelease»
	rows, _ := db.Query(ctx, "SELECT id, user_id, payload FROM jobs WHERE status = 'pending' AND run_at <= now() ORDER BY run_at") «leaderSelect»
	jobs, _ := pgx.CollectRows(rows, pgx.RowToStructByName[Job]) «leaderSelect»
	for _, j := range jobs { // (thực tế: 10 lời gọi song song bằng errgroup)
		notifier.Send(ctx, j.UserID, j.Payload.Text, fmt.Sprintf("job-%d", j.ID)) «leaderSend»
		db.Exec(ctx, "UPDATE jobs SET status = 'done' WHERE id = $1", j.ID) «leaderSend»
	}
}

// Cách 2: instance nào cũng làm, mỗi worker giành job bằng SKIP LOCKED
const claimSQL = \`UPDATE jobs SET status = 'running', locked_by = $1, attempts = attempts + 1, «claim»
       locked_until = now() + interval '5 minutes' «claim»
 WHERE id IN (SELECT id FROM jobs «claim»
               WHERE (status = 'pending' AND run_at <= now()) «claim»
                  OR (status = 'running' AND locked_until < now()) «lease»
               ORDER BY run_at LIMIT 10 FOR UPDATE SKIP LOCKED) «claim»
RETURNING id, user_id, payload, attempts\` «claim»

func worker(ctx context.Context) {
	for ctx.Err() == nil {
		rows, _ := db.Query(ctx, claimSQL, instanceID) // một câu, một transaction ngắn «claim»
		jobs, _ := pgx.CollectRows(rows, pgx.RowToStructByName[Job]) «claim»
		if len(jobs) == 0 { time.Sleep(time.Second); continue } // hết việc: nghỉ 1 s «poll»
		for _, j := range jobs { // (thực tế: 10 lời gọi song song bằng errgroup)
			err := notifier.Send(ctx, j.UserID, j.Payload.Text, fmt.Sprintf("job-%d", j.ID)) // dedup key theo job «idemSend»
			if err == nil {
				db.Exec(ctx, "UPDATE jobs SET status = 'done', locked_until = NULL WHERE id = $1 AND locked_by = $2 AND attempts = $3 AND status = 'running' AND locked_until > now()", j.ID, instanceID, j.Attempts) «done»
				continue
			}
			db.Exec(ctx, retrySQL, j.ID, instanceID, err.Error(), j.Attempts) // pending + backoff, hoặc dead sau 5 lần «retry»
		}
	}
}
`,
  },
  node: {
    file: 'jobs.ts',
    source: `// jobs.ts: gửi nhắc lịch đúng giờ khi chạy 3 instance (pg + ioredis + node-cron)

// ❌ Ngây thơ: instance nào cũng tự chạy cron mỗi phút
cron.schedule("* * * * *", sendDueNaive); // 3 instance = 3 cron cùng chạy «nCron»

async function sendDueNaive() {
  const { rows } = await pool.query( «nSelect»
    "SELECT id, user_id, message FROM reminders WHERE sent = false AND remind_at <= now() ORDER BY id"); «nSelect»
  for (const r of rows) {
    await notifier.send(r.user_id, r.message); // ~100 ms mỗi tin «nSend»
    await pool.query("UPDATE reminders SET sent = true WHERE id = $1", [r.id]); // đánh dấu SAU khi gửi «nMark»
  }
}

// Cách 1: bầu leader bằng Redis, chỉ leader chạy tick
const UNLOCK = \`if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0\`; «leaderRelease»
const RENEW = \`if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) end return 0\`; «leaderRenew»

async function tickLeader() {
  const ok = await redis.set("lock:cron:reminders", INSTANCE_ID, "PX", 30_000, "NX"); «leaderLock»
  if (ok !== "OK") return; // instance khác đang là leader «leaderLock»
  const timer = setInterval(() => redis.eval(RENEW, 1, "lock:cron:reminders", INSTANCE_ID, 30_000), 10_000); // gia hạn «leaderRenew»
  try {
    const { rows } = await pool.query( «leaderSelect»
      "SELECT id, user_id, payload FROM jobs WHERE status = 'pending' AND run_at <= now() ORDER BY run_at"); «leaderSelect»
    for (const j of rows) { // (thực tế: 10 lời gọi song song, p-limit)
      await notifier.send(j.user_id, j.payload.text, \`job-\${j.id}\`); «leaderSend»
      await pool.query("UPDATE jobs SET status = 'done' WHERE id = $1", [j.id]); «leaderSend»
    }
  } finally {
    clearInterval(timer);
    await redis.eval(UNLOCK, 1, "lock:cron:reminders", INSTANCE_ID); // chỉ xoá lock của mình «leaderRelease»
  }
}
cron.schedule("* * * * *", tickLeader);

// Cách 2: instance nào cũng làm, mỗi worker giành job bằng SKIP LOCKED
const CLAIM = \`UPDATE jobs SET status = 'running', locked_by = $1, attempts = attempts + 1, «claim»
       locked_until = now() + interval '5 minutes' «claim»
 WHERE id IN (SELECT id FROM jobs «claim»
               WHERE (status = 'pending' AND run_at <= now()) «claim»
                  OR (status = 'running' AND locked_until < now()) «lease»
               ORDER BY run_at LIMIT 10 FOR UPDATE SKIP LOCKED) «claim»
RETURNING id, user_id, payload, attempts\`; «claim»

async function worker() {
  while (!stopping) {
    const { rows: jobs } = await pool.query(CLAIM, [INSTANCE_ID]); // một câu, một transaction ngắn «claim»
    if (jobs.length === 0) { await sleep(1000); continue; } // hết việc: nghỉ 1 s «poll»
    await Promise.all(jobs.map(async (j) => { // 10 lời gọi song song
      try {
        await notifier.send(j.user_id, j.payload.text, \`job-\${j.id}\`); // dedup key theo job «idemSend»
        await pool.query("UPDATE jobs SET status = 'done', locked_until = NULL WHERE id = $1 AND locked_by = $2 AND attempts = $3 AND status = 'running' AND locked_until > now()", «done»
          [j.id, INSTANCE_ID, j.attempts]); «done»
      } catch (e) {
        await pool.query(RETRY_SQL, [j.id, INSTANCE_ID, String(e), j.attempts]); // pending + backoff, hoặc dead sau 5 lần «retry»
      }
    }));
  }
}
`,
  },
  java: {
    file: 'ReminderJobs.java',
    source: `// ReminderJobs.java: gửi nhắc lịch đúng giờ khi chạy 3 instance (Spring Boot + JdbcTemplate + Spring Data Redis)
@Component
@RequiredArgsConstructor
class ReminderJobs {
  private final JdbcTemplate jdbc;
  private final StringRedisTemplate redis;
  private final Notifier notifier;

  // ❌ Ngây thơ: instance nào cũng có @Scheduled → 3 instance = 3 lần chạy
  @Scheduled(cron = "0 * * * * *") «nCron»
  void sendDueNaive() {
    var list = jdbc.query("SELECT id, user_id, message FROM reminders WHERE sent = false AND remind_at <= now() ORDER BY id", «nSelect»
        REMINDER_ROW); «nSelect»
    for (var r : list) {
      notifier.send(r.userId(), r.message(), null); // ~100 ms mỗi tin «nSend»
      jdbc.update("UPDATE reminders SET sent = true WHERE id = ?", r.id()); // đánh dấu SAU khi gửi «nMark»
    }
  }

  // Cách 1: bầu leader bằng Redis, chỉ leader chạy tick
  static final RedisScript<Long> UNLOCK = RedisScript.of( «leaderRelease»
      "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0", Long.class); «leaderRelease»
  static final RedisScript<Long> RENEW = RedisScript.of( «leaderRenew»
      "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) end return 0", Long.class); «leaderRenew»

  @Scheduled(cron = "0 * * * * *")
  void tickLeader() {
    Boolean ok = redis.opsForValue().setIfAbsent("lock:cron:reminders", INSTANCE_ID, Duration.ofSeconds(30)); «leaderLock»
    if (!Boolean.TRUE.equals(ok)) return; // instance khác đang là leader «leaderLock»
    var renewal = scheduler.scheduleAtFixedRate(() -> «leaderRenew»
        redis.execute(RENEW, List.of("lock:cron:reminders"), INSTANCE_ID, "30000"), Duration.ofSeconds(10)); // gia hạn «leaderRenew»
    try {
      var jobs = jdbc.query("SELECT * FROM jobs WHERE status = 'pending' AND run_at <= now() ORDER BY run_at", JOB_ROW); «leaderSelect»
      for (var j : jobs) { // (thực tế: 10 lời gọi song song)
        notifier.send(j.userId(), j.text(), "job-" + j.id()); «leaderSend»
        jdbc.update("UPDATE jobs SET status = 'done' WHERE id = ?", j.id()); «leaderSend»
      }
    } finally {
      renewal.cancel(false);
      redis.execute(UNLOCK, List.of("lock:cron:reminders"), INSTANCE_ID); // chỉ xoá lock của mình «leaderRelease»
    }
  }

  // Cách 2: instance nào cũng làm, mỗi worker giành job bằng SKIP LOCKED
  static final String CLAIM = """ «claim»
      UPDATE jobs SET status = 'running', locked_by = ?, attempts = attempts + 1,
             locked_until = now() + interval '5 minutes'
       WHERE id IN (SELECT id FROM jobs
                     WHERE (status = 'pending' AND run_at <= now())
                        OR (status = 'running' AND locked_until < now()) «lease»
                     ORDER BY run_at LIMIT 10 FOR UPDATE SKIP LOCKED)
      RETURNING id, user_id, payload, attempts"""; «claim»

  @Scheduled(fixedDelay = 1000) // hết việc thì 1 s sau hỏi lại «poll»
  void worker() {
    List<Job> jobs;
    while (!(jobs = jdbc.query(CLAIM, JOB_ROW, INSTANCE_ID)).isEmpty()) { // một câu, một transaction ngắn «claim»
      for (var j : jobs) { // (thực tế: 10 lời gọi song song)
        try {
          notifier.send(j.userId(), j.text(), "job-" + j.id()); // dedup key theo job «idemSend»
          jdbc.update("UPDATE jobs SET status = 'done', locked_until = NULL WHERE id = ? AND locked_by = ? AND attempts = ? AND status = 'running' AND locked_until > now()", j.id(), INSTANCE_ID, j.attempts()); «done»
        } catch (Exception e) {
          jdbc.update(RETRY_SQL, j.id(), INSTANCE_ID, e.getMessage(), j.attempts()); // pending + backoff, hoặc dead sau 5 lần «retry»
        }
      }
    }
  }
}
`,
  },
  csharp: {
    file: 'ReminderJobs.cs',
    source: `// ReminderJobs.cs: gửi nhắc lịch đúng giờ khi chạy 3 instance (BackgroundService + Npgsql/Dapper + StackExchange.Redis)

// ❌ Ngây thơ: mỗi instance có một BackgroundService tick mỗi phút
public class NaiveCron(NpgsqlDataSource ds, INotifier notifier) : BackgroundService {
    protected override async Task ExecuteAsync(CancellationToken ct) {
        using var timer = new PeriodicTimer(TimeSpan.FromMinutes(1)); // 3 instance = 3 timer «nCron»
        while (await timer.WaitForNextTickAsync(ct)) {
            await using var db = await ds.OpenConnectionAsync(ct);
            var list = await db.QueryAsync<Reminder>( «nSelect»
                "SELECT id, user_id, message FROM reminders WHERE sent = false AND remind_at <= now() ORDER BY id"); «nSelect»
            foreach (var r in list) {
                await notifier.Send(r.UserId, r.Message, null); // ~100 ms mỗi tin «nSend»
                await db.ExecuteAsync("UPDATE reminders SET sent = true WHERE id = @Id", new { r.Id }); // đánh dấu SAU khi gửi «nMark»
            }
        }
    }
}

// Cách 1: bầu leader bằng Redis. LockTake/LockExtend/LockRelease = SET NX PX + so giá trị trước khi gia hạn/xoá
public async Task TickLeader(CancellationToken ct) {
    if (!await redis.LockTakeAsync("lock:cron:reminders", InstanceId, TimeSpan.FromSeconds(30))) return; // không phải leader «leaderLock»
    using var renew = new Timer(_ => redis.LockExtend("lock:cron:reminders", InstanceId, TimeSpan.FromSeconds(30)), «leaderRenew»
        null, TimeSpan.FromSeconds(10), TimeSpan.FromSeconds(10)); // gia hạn mỗi 10 s «leaderRenew»
    try {
        await using var db = await ds.OpenConnectionAsync(ct);
        var jobs = await db.QueryAsync<Job>( «leaderSelect»
            "SELECT id, user_id, payload FROM jobs WHERE status = 'pending' AND run_at <= now() ORDER BY run_at"); «leaderSelect»
        foreach (var j in jobs) { // (thực tế: 10 lời gọi song song)
            await notifier.Send(j.UserId, j.Text, $"job-{j.Id}"); «leaderSend»
            await db.ExecuteAsync("UPDATE jobs SET status = 'done' WHERE id = @Id", new { j.Id }); «leaderSend»
        }
    } finally {
        await redis.LockReleaseAsync("lock:cron:reminders", InstanceId); // chỉ xoá nếu lock vẫn là của mình «leaderRelease»
    }
}

// Cách 2: instance nào cũng làm, mỗi worker giành job bằng SKIP LOCKED
const string Claim = """ «claim»
    UPDATE jobs SET status = 'running', locked_by = @me, attempts = attempts + 1,
           locked_until = now() + interval '5 minutes'
     WHERE id IN (SELECT id FROM jobs
                   WHERE (status = 'pending' AND run_at <= now())
                      OR (status = 'running' AND locked_until < now()) «lease»
                   ORDER BY run_at LIMIT 10 FOR UPDATE SKIP LOCKED)
    RETURNING id, user_id, payload, attempts """; «claim»

public async Task Worker(CancellationToken ct) {
    while (!ct.IsCancellationRequested) {
        await using var db = await ds.OpenConnectionAsync(ct);
        var jobs = (await db.QueryAsync<Job>(Claim, new { me = InstanceId })).ToList(); // một transaction ngắn «claim»
        if (jobs.Count == 0) { await Task.Delay(1000, ct); continue; } // hết việc: nghỉ 1 s «poll»
        await Parallel.ForEachAsync(jobs, ct, async (j, _) => {
            try {
                await notifier.Send(j.UserId, j.Text, $"job-{j.Id}"); // dedup key theo job «idemSend»
                await using var c = await ds.OpenConnectionAsync();
                await c.ExecuteAsync("UPDATE jobs SET status = 'done', locked_until = NULL WHERE id = @Id AND locked_by = @me AND attempts = @Attempts AND status = 'running' AND locked_until > now()", «done»
                    new { j.Id, me = InstanceId, j.Attempts }); «done»
            } catch (Exception e) {
                await using var c = await ds.OpenConnectionAsync();
                await c.ExecuteAsync(RetrySql, new { j.Id, me = InstanceId, err = e.Message, j.Attempts }); // backoff hoặc dead «retry»
            }
        });
    }
}
`,
  },
  rust: {
    file: 'jobs.rs',
    source: `// jobs.rs: gửi nhắc lịch đúng giờ khi chạy 3 instance (tokio + sqlx + redis-rs)

// ❌ Ngây thơ: instance nào cũng tự tick mỗi phút
async fn naive_cron(db: PgPool) {
    let mut every = tokio::time::interval(Duration::from_secs(60)); // 3 instance = 3 vòng lặp «nCron»
    loop {
        every.tick().await;
        let list: Vec<Reminder> = sqlx::query_as( «nSelect»
            "SELECT id, user_id, message FROM reminders WHERE sent = false AND remind_at <= now() ORDER BY id") «nSelect»
            .fetch_all(&db).await.unwrap_or_default(); «nSelect»
        for r in list {
            let _ = notifier::send(r.user_id, &r.message, None).await; // ~100 ms mỗi tin «nSend»
            let _ = sqlx::query("UPDATE reminders SET sent = true WHERE id = $1").bind(r.id).execute(&db).await; // đánh dấu SAU «nMark»
        }
    }
}

// Cách 1: bầu leader bằng Redis, chỉ leader chạy tick
static UNLOCK: LazyLock<Script> = LazyLock::new(|| Script::new( «leaderRelease»
    "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0")); «leaderRelease»
static RENEW: LazyLock<Script> = LazyLock::new(|| Script::new( «leaderRenew»
    "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) end return 0")); «leaderRenew»

async fn tick_leader(db: &PgPool, r: &mut ConnectionManager) -> Result<()> {
    let ok: Option<String> = redis::cmd("SET").arg("lock:cron:reminders").arg(INSTANCE_ID) «leaderLock»
        .arg("NX").arg("PX").arg(30_000).query_async(r).await?; «leaderLock»
    if ok.is_none() { return Ok(()); } // instance khác đang là leader «leaderLock»
    let mut rr = r.clone(); // gia hạn mỗi 10 s, chỉ khi lock vẫn là của mình «leaderRenew»
    let renewal = tokio::spawn(async move { loop { sleep(Duration::from_secs(10)).await; «leaderRenew»
        let _: Result<i64, _> = RENEW.key("lock:cron:reminders").arg(INSTANCE_ID).arg(30_000).invoke_async(&mut rr).await; } }); «leaderRenew»
    let jobs: Vec<Job> = sqlx::query_as( «leaderSelect»
        "SELECT id, user_id, payload FROM jobs WHERE status = 'pending' AND run_at <= now() ORDER BY run_at").fetch_all(db).await?; «leaderSelect»
    for j in jobs { // (thực tế: 10 lời gọi song song, buffer_unordered(10))
        notifier::send(j.user_id, &j.text(), Some(&format!("job-{}", j.id))).await?; «leaderSend»
        sqlx::query("UPDATE jobs SET status = 'done' WHERE id = $1").bind(j.id).execute(db).await?; «leaderSend»
    }
    renewal.abort();
    let _: i64 = UNLOCK.key("lock:cron:reminders").arg(INSTANCE_ID).invoke_async(r).await?; // chỉ xoá lock của mình «leaderRelease»
    Ok(())
}

// Cách 2: instance nào cũng làm, mỗi worker giành job bằng SKIP LOCKED
const CLAIM: &str = "UPDATE jobs SET status = 'running', locked_by = $1, attempts = attempts + 1, «claim»
       locked_until = now() + interval '5 minutes' «claim»
 WHERE id IN (SELECT id FROM jobs «claim»
               WHERE (status = 'pending' AND run_at <= now()) «claim»
                  OR (status = 'running' AND locked_until < now()) «lease»
               ORDER BY run_at LIMIT 10 FOR UPDATE SKIP LOCKED) «claim»
RETURNING id, user_id, payload, attempts"; «claim»

async fn worker(db: PgPool) -> Result<()> {
    loop {
        let jobs: Vec<Job> = sqlx::query_as(CLAIM).bind(INSTANCE_ID).fetch_all(&db).await?; // transaction ngắn «claim»
        if jobs.is_empty() { sleep(Duration::from_secs(1)).await; continue; } // hết việc: nghỉ 1 s «poll»
        for j in jobs { // (thực tế: 10 lời gọi song song)
            match notifier::send(j.user_id, &j.text(), Some(&format!("job-{}", j.id))).await { // dedup key theo job «idemSend»
                Ok(_) => { sqlx::query("UPDATE jobs SET status = 'done', locked_until = NULL WHERE id = $1 AND locked_by = $2 AND attempts = $3 AND status = 'running' AND locked_until > now()") «done»
                    .bind(j.id).bind(INSTANCE_ID).bind(j.attempts).execute(&db).await?; } «done»
                Err(e) => { sqlx::query(RETRY_SQL).bind(j.id).bind(INSTANCE_ID).bind(e.to_string()).bind(j.attempts).execute(&db).await?; } // backoff / dead «retry»
            }
        }
    }
}
`,
  },
};

const SQL = `-- jobs.sql (PostgreSQL)
-- ❌ Bảng ngây thơ: chỉ có cờ sent
CREATE TABLE reminders (
  id         bigserial   PRIMARY KEY,
  user_id    bigint      NOT NULL,
  message    text        NOT NULL,
  remind_at  timestamptz NOT NULL,
  sent       boolean     NOT NULL DEFAULT false
);

-- ✅ Bảng jobs: trạng thái, lease, số lần thử
CREATE TABLE jobs (
  id            bigserial   PRIMARY KEY,
  kind          text        NOT NULL,                    -- 'reminder'
  payload       jsonb       NOT NULL,
  run_at        timestamptz NOT NULL,
  status        text        NOT NULL DEFAULT 'pending',  -- pending | running | done | dead
  attempts      int         NOT NULL DEFAULT 0,
  locked_by     text,                                    -- instance đang giữ
  locked_until  timestamptz,                             -- lease: quá hạn = coi như worker đã chết
  last_error    text
);
CREATE INDEX jobs_due ON jobs (run_at) WHERE status IN ('pending', 'running');

-- Giành tối đa 10 job. Dòng đang bị worker khác khoá thì BỎ QUA, không đứng chờ.
UPDATE jobs SET status = 'running', locked_by = 'api-1', attempts = attempts + 1,
       locked_until = now() + interval '5 minutes'
 WHERE id IN (SELECT id FROM jobs
               WHERE (status = 'pending' AND run_at <= now())
                  OR (status = 'running' AND locked_until < now())
               ORDER BY run_at
               LIMIT 10
               FOR UPDATE SKIP LOCKED)
RETURNING id, payload, attempts;

-- Gửi xong (chỉ khi mình vẫn là người giữ)
UPDATE jobs SET status = 'done', locked_until = NULL WHERE id = $1 AND locked_by = $2 AND attempts = $3
  AND status = 'running' AND locked_until > now();

-- RETRY_SQL: lỗi tạm thời → thử lại sau 30 s, 60 s, 120 s, 240 s; quá 5 lần → dead
UPDATE jobs SET status = CASE WHEN attempts >= 5 THEN 'dead' ELSE 'pending' END,
       run_at = now() + interval '30 seconds' * power(2, attempts - 1),
       locked_until = NULL, last_error = $3
 WHERE id = $1 AND locked_by = $2 AND attempts = $4
   AND status = 'running' AND locked_until > now();

-- Giám sát: bao nhiêu job mỗi trạng thái, job trễ nhất, job kẹt
SELECT status, count(*), max(now() - run_at) AS tre_nhat FROM jobs GROUP BY status;
SELECT id, locked_by, locked_until FROM jobs WHERE status = 'running' AND locked_until < now();
`;

/* ---------------- Kịch bản ---------------- */

const STRAT_NAME: Record<Strategy, string> = {
  leader: 'Cách 1: leader qua Redis lock',
  skip: 'Cách 2: SKIP LOCKED + lease',
};
const parseStrat = (v: unknown): Strategy => (v === 'leader' ? 'leader' : 'skip');
const st = (v: string, tone: Tone = 'muted'): Stat => ({ v, tone });
const emptyGrid = (): Cell[] => Array.from({ length: GRID }, () => ({ s: 'p' as CellS, w: 0, n: 0 }));

function build(inputs: Record<string, unknown>) {
  const strat = parseStrat(inputs.strategy);
  const N = Math.max(1000, Math.min(30000, Number(inputs.count ?? 12000) || 12000));
  const crash = inputs.crash !== false;
  const idem = inputs.idem !== false;
  const tNaive = N / R;
  const naive = naiveTotal(N);

  const r = recorder<S>({
    phase: '① Bài toán',
    mode: 'sim',
    rows: [],
    grid: emptyGrid(),
    gridNote: '',
    lock: [],
    jobs: [],
    jobsTitle: 'reminders',
    phone: [],
    stats: {
      due: st(fmt(N), 'app'),
      calls: st('0'),
      dup: st('0'),
      done: st('–'),
      workers: st('–'),
      waste: st('0 ₫'),
    },
  });
  const row = (t: string, ...c: (TCell | null)[]) => r.state.rows.push({ t, c });
  const C = (t: string, tone?: Tone): TCell => ({ t, tone });
  const setCells = (s: S, from: number, to: number, f: (c: Cell, i: number) => void) => {
    for (let i = from; i <= to && i < GRID; i++) f(s.grid[i], i);
  };

  /* ---------- ① Bài toán ---------- */
  r.step(
    {
      title: `${fmt(N)} lời nhắc phải gửi lúc 09:00`,
      note: (
        <>
          <p>
            Chuỗi phòng khám nha khoa nhắc khách lịch hẹn bằng SMS: mỗi sáng có <b>{fmt(N)} lời nhắc</b> hẹn giờ 09:00. App chạy{' '}
            <b>3 instance</b> (Kubernetes replicas: 3) sau load balancer, một Postgres, một Redis. Nhà cung cấp SMS mất khoảng 100 ms mỗi tin;
            mỗi instance gửi song song 10 tin, tức khoảng <b>{R} tin/giây</b>. Mỗi tin {SMS} ₫.
          </p>
          <p>
            Yêu cầu: gửi <b>đúng giờ</b> (chậm vài phút còn chấp nhận được), <b>không gửi trùng</b> (khách nhận 3 tin giống nhau sẽ gọi tổng
            đài), và không mất lời nhắc nào khi một instance chết hay đang deploy.
          </p>
        </>
      ),
      log: log.app(`${fmt(N)} reminders @ 09:00 · 3 instance · ${R} tin/s mỗi instance`),
    },
    () => {},
  );

  r.step(
    {
      title: 'Thiết kế đầu tiên: bảng reminders có cờ sent',
      note: (
        <>
          <p>
            Bảng <code>reminders</code> lưu nội dung, giờ nhắc và cờ <code>sent</code>. Mỗi instance khởi động một cron trong process (robfig/cron,
            node-cron, <code>@Scheduled</code>, <code>PeriodicTimer</code>, <code>tokio::time::interval</code>) chạy <b>mỗi phút</b>.
          </p>
          <p>
            Chạy local một instance: hoàn hảo. Lỗi chỉ lộ ra khi deploy với <code>replicas: 3</code>, vì cron là code của app, và giờ có 3 bản app.
          </p>
        </>
      ),
      code: 'jobs.sql:3-9',
      log: log.app('CREATE TABLE reminders (… sent boolean DEFAULT false)'),
    },
    (s) => {
      s.jobsTitle = 'reminders (ngây thơ)';
      s.jobs = [
        { id: '#1', st: 'sent=false', by: '–', until: '09:00', att: '–' },
        { id: '#2', st: 'sent=false', by: '–', until: '09:00', att: '–' },
        { id: '#3', st: 'sent=false', by: '–', until: '09:00', att: '–' },
      ];
    },
  );

  /* ---------- ② Ngây thơ ---------- */
  r.step(
    {
      title: 'Code ngây thơ: SELECT chưa gửi, gửi, đánh dấu',
      note: (
        <>
          <p>
            Mỗi phút: <code>SELECT … WHERE sent = false AND remind_at &lt;= now()</code>, lặp qua từng dòng, gọi nhà cung cấp SMS, rồi{' '}
            <code>UPDATE sent = true</code>. Đọc thì rất hợp lý.
          </p>
          <p>
            Hai giả định ngầm: (1) chỉ có <b>một</b> bản cron chạy, (2) mỗi lần chạy <b>xong trước</b> lần chạy kế tiếp. Ta sẽ phá cả hai.
          </p>
        </>
      ),
      code: 'jobs:@nCron,@nSelect,@nSend,@nMark',
      log: log.app('cron "* * * * *" → sendDueNaive()'),
    },
    (s) => {
      s.phase = '② Code ngây thơ: cron ở mọi instance';
    },
  );

  r.step(
    {
      title: '09:00:00: cả 3 instance cùng thức dậy',
      note: (
        <>
          <p>
            Ba instance dùng cùng giờ hệ thống (NTP) nên cron của cả ba bắn cùng một giây. Cả ba chạy cùng câu SELECT và nhận về{' '}
            <b>cùng {fmt(N)} dòng</b>. SELECT thường không khoá gì: ở READ COMMITTED, ba người đọc cùng một dữ liệu là chuyện hoàn toàn hợp lệ.
          </p>
        </>
      ),
      code: 'jobs:@nSelect',
      log: [log.app(`API-1: SELECT → ${fmt(N)} dòng`), log.app(`API-2: SELECT → ${fmt(N)} dòng`), log.app(`API-3: SELECT → ${fmt(N)} dòng`)],
    },
    (s) => {
      row('09:00:00', C(`SELECT → ${fmt(N)}`, 'app'), C(`SELECT → ${fmt(N)}`, 'net'), C(`SELECT → ${fmt(N)}`, 'dns'));
      s.gridNote = 'cả 3 instance cầm cùng một danh sách';
      s.stats.workers = st('3 (cùng việc)', 'danger');
    },
  );

  r.step(
    {
      title: 'Cả 3 cùng gửi job #1: bà Hoa nhận 3 tin',
      note: (
        <>
          <p>
            Cả ba lặp theo cùng thứ tự và cùng tốc độ, nên cùng gửi #1, rồi #2… gần như đồng thời. Câu <code>UPDATE sent = true</code> tới{' '}
            <b>sau</b> khi gửi, nên lúc instance thứ hai đọc dòng #1 thì nó vẫn là false. Bà Hoa (job #1) nhận ba tin nhắn giống hệt nhau trong
            cùng một giây.
          </p>
          <p>Ba câu UPDATE sau đó đều "thành công": đặt true thành true. Không có lỗi nào trong log.</p>
        </>
      ),
      code: 'jobs:@nSend,@nMark',
      log: log.warn('job #1: 3 lần gọi provider (API-1, API-2, API-3)'),
    },
    (s) => {
      row('09:00:01', C('send #1…#10', 'app'), C('send #1…#10', 'net'), C('send #1…#10', 'dns'));
      setCells(s, 0, 9, (c) => {
        c.s = 'dup';
        c.n = 3;
      });
      s.phone = ['09:00:00 Nhắc lịch: 9:30 hôm nay…', '09:00:00 Nhắc lịch: 9:30 hôm nay…', '09:00:00 Nhắc lịch: 9:30 hôm nay…'];
      s.jobs[0] = { id: '#1', st: 'sent=true (×3)', by: '–', until: '09:00', att: '–', tone: 'danger' };
      s.stats.calls = st('30', 'danger');
      s.stats.dup = st('20', 'danger');
    },
  );

  const overrun = tNaive > 60;
  r.step(
    {
      title: overrun ? 'Chạy quá 1 phút: tick 09:01 nhặt lại hàng chưa đánh dấu' : `Mỗi instance chạy ${Math.round(tNaive)} s rồi xong`,
      note: overrun ? (
        <>
          <p>
            {fmt(N)} tin với {R} tin/giây mất <b>{Math.round(tNaive)} giây</b>, dài hơn chu kỳ cron 60 giây. Lúc 09:01:00, cron của cả ba instance
            lại bắn: mỗi bản chạy mới SELECT ra <b>những dòng chưa kịp đánh dấu</b> (khoảng {fmt(Math.max(0, N - 60 * R))} dòng) và gửi thêm
            một lượt nữa, song song với lượt cũ còn đang chạy.
          </p>
          <p>Những khách ở cuối danh sách nhận 6, thậm chí 9 tin. Tải lên nhà cung cấp và DB cũng nhân lên theo.</p>
        </>
      ) : (
        <>
          <p>
            {fmt(N)} tin với {R} tin/giây mất <b>{Math.round(tNaive)} giây</b>, xong trước tick 09:01. Lần này không có lượt chồng lượt, nhưng
            mỗi tin vẫn đi <b>3 lần</b>.
          </p>
          <p>Kéo "Số lời nhắc lúc 09:00" lên trên 6.000 để thấy lượt chạy chồng lên nhau.</p>
        </>
      ),
      code: 'jobs:@nCron,@nSelect',
      log: overrun
        ? log.warn(`09:01: 3 tick mới nhặt ${fmt(Math.max(0, N - 60 * R))} dòng chưa đánh dấu`)
        : log.warn(`${Math.round(tNaive)} s: xong, nhưng mỗi tin gửi 3 lần`),
    },
    (s) => {
      if (overrun) row('09:01:00', C('tick mới: SELECT', 'app'), C('tick mới: SELECT', 'net'), C('tick mới: SELECT', 'dns'));
      else row(clock(tNaive), C('xong', 'app'), C('xong', 'net'), C('xong', 'dns'));
      setCells(s, 10, GRID - 1, (c) => {
        c.s = 'dup';
        c.n = 3;
      });
      s.gridNote = overrun ? 'cuối danh sách: 6 lần trở lên' : 'mọi job: 3 lần';
      s.stats.done = st(clock(tNaive), overrun ? 'danger' : 'app');
    },
  );

  r.step(
    {
      title: `Kết quả: ${fmt(naive)} tin thay vì ${fmt(N)}`,
      note: (
        <>
          <p>
            Nhà cung cấp nhận <b>{fmt(naive)}</b> lời gọi cho {fmt(N)} lời nhắc. Tiền SMS thừa khoảng <b>{money((naive - N) * SMS)}</b> mỗi
            sáng, và tổng đài nhận cuộc gọi phàn nàn. Thêm instance để "chịu tải" thì còn tệ hơn: 5 replicas là 5 lần.
          </p>
          <p>
            Gốc rễ: <b>"đã có ai nhận việc này chưa"</b> không được ghi ở chỗ chung trước khi làm. Mỗi instance tự quyết trong RAM của mình.
          </p>
        </>
      ),
      code: 'jobs:@nSelect,@nSend,@nMark',
      log: log.warn(`${fmt(naive)} lời gọi provider · thừa ${fmt(naive - N)} · ${money((naive - N) * SMS)}`),
    },
    (s) => {
      s.stats.calls = st(fmt(naive), 'danger');
      s.stats.dup = st(fmt(naive - N), 'danger');
      s.stats.waste = st(money((naive - N) * SMS), 'danger');
    },
  );

  r.step(
    {
      title: 'Vá vội: chỉ bật cron ở một instance?',
      note: (
        <>
          <p>
            Cách vá hay gặp: biến môi trường <code>CRON_ENABLED=true</code> chỉ cho một pod. Hết trùng, nhưng: pod đó chết hoặc đang rolling deploy
            đúng 09:00 là <b>không ai gửi</b>; một pod gửi {fmt(N)} tin mất {Math.round(tNaive)} s trong khi hai pod kia ngồi chơi; và cấu hình
            "pod đặc biệt" rất dễ sai khi autoscale.
          </p>
          <p>Ta cần cơ chế để các instance <b>tự phối hợp</b> qua một chỗ chung. Có hai hướng: bầu một leader (Redis lock), hoặc chia việc theo từng job (Postgres SKIP LOCKED).</p>
        </>
      ),
      log: log.app('CRON_ENABLED chỉ ở api-1 → điểm chết duy nhất'),
    },
    () => {},
  );

  /* ---------- ③ Cách sửa ---------- */
  const reset = (s: S) => {
    s.phase = `③ ${STRAT_NAME[strat]}`;
    s.rows = [];
    s.grid = emptyGrid();
    s.phone = [];
    s.jobsTitle = 'jobs';
    s.jobs = [
      { id: '#1', st: 'pending', by: '–', until: '–', att: '0' },
      { id: '#11', st: 'pending', by: '–', until: '–', att: '0' },
      { id: '#21', st: 'pending', by: '–', until: '–', att: '0' },
    ];
    s.stats = { due: st(fmt(N), 'app'), calls: st('0'), dup: st('0'), done: st('–'), workers: st('–'), waste: st('0 ₫') };
  };

  if (strat === 'leader') {
    const lf = leaderFail(N, crash);
    r.step(
      {
        title: 'Cách 1: bầu leader bằng Redis SET NX PX',
        note: (
          <>
            <p>
              Cron vẫn chạy ở cả 3 instance, nhưng việc đầu tiên là <code>SET lock:cron:reminders &lt;instance-id&gt; NX PX 30000</code>. NX chỉ
              đặt khi key chưa có, và Redis chạy từng lệnh một, nên đúng <b>một</b> instance nhận OK. Hai instance còn lại nhận nil và bỏ qua
              tick này.
            </p>
            <p>
              Giá trị là id của instance (để sau này chỉ chính nó được gia hạn/xoá). PX 30000 là "bảo hiểm": leader chết thì lock tự hết sau 30
              giây.
            </p>
          </>
        ),
        code: 'jobs:@leaderLock',
        log: [log.ok('API-2: SET NX → OK (leader)'), log.app('API-1, API-3: SET NX → nil → bỏ qua')],
      },
      (s) => {
        reset(s);
        row('09:00:00', C('SET NX → nil, nghỉ', 'muted'), C('SET NX → OK 👑', 'net'), C('SET NX → nil, nghỉ', 'muted'));
        s.lock = [{ k: 'lock:cron:reminders', v: 'api-2', ttl: 'PX 30.000', hl: true }];
        s.stats.workers = st('1 / 3', 'app');
      },
    );
    r.step(
      {
        title: `Leader gửi một mình: ${fmt(N)} tin mất ${Math.round(tNaive)} giây`,
        note: (
          <>
            <p>
              API-2 SELECT các job pending, gửi lần lượt và đánh dấu <code>done</code>. Hết trùng. Nhưng chỉ <b>một</b> instance làm việc:{' '}
              {fmt(N)} tin ở {R} tin/giây xong lúc <b>{clock(tNaive)}</b>. Khách cuối danh sách nhận tin trễ {Math.round(tNaive)} giây, trong
              khi API-1 và API-3 ngồi chơi.
            </p>
            <p>Muốn nhanh hơn thì phải tăng song song trong chính leader, và leader thành nút thắt (CPU, kết nối, giới hạn của provider).</p>
          </>
        ),
        code: 'jobs:@leaderSelect,@leaderSend',
        log: log.app(`API-2: ${fmt(N)} job → xong lúc ${clock(tNaive)}`),
      },
      (s) => {
        row('09:00:01', null, C('send #1…#10', 'net'), null);
        setCells(s, 0, 19, (c) => {
          c.s = 'd';
          c.w = 2;
          c.n = 1;
        });
        setCells(s, 20, 29, (c) => {
          c.s = 'r';
          c.w = 2;
          c.n = 0;
        });
        s.gridNote = 'chỉ API-2 làm, lần lượt từ đầu danh sách';
        s.jobs[0] = { id: '#1', st: 'done', by: 'api-2', until: '–', att: '1', tone: 'ok' };
        s.jobs[1] = { id: '#11', st: 'done', by: 'api-2', until: '–', att: '1', tone: 'ok' };
        s.phone = ['09:00:01 Nhắc lịch: 9:30 hôm nay…'];
        s.stats.calls = st(fmt(N), 'ok');
        s.stats.done = st(clock(tNaive), tNaive > 60 ? 'danger' : 'app');
      },
    );
    r.step(
      {
        title: 'Lượt chạy dài hơn TTL: phải gia hạn, và nhả lock đúng cách',
        note: (
          <>
            <p>
              Lượt chạy kéo dài {Math.round(tNaive)} giây, dài hơn PX 30 giây. Nếu không làm gì, lock tự hết giữa chừng và tick 09:01 của instance
              khác thành leader thứ hai. Vì vậy leader <b>gia hạn mỗi 10 giây</b> bằng script Lua: chỉ <code>PEXPIRE</code> khi giá trị vẫn là id
              của mình.
            </p>
            <p>
              Lúc xong cũng vậy: không <code>DEL</code> thẳng tay (có thể xoá nhầm lock của leader mới), mà <code>GET</code> so id rồi mới{' '}
              <code>DEL</code>, trong cùng một script để không ai chen vào giữa.
            </p>
          </>
        ),
        code: 'jobs:@leaderRenew,@leaderRelease',
        log: [log.app('mỗi 10 s: EVAL renew → PEXPIRE 30000 (nếu vẫn là api-2)'), log.app('09:01:00: API-1, API-3 SET NX → nil (lock còn)')],
      },
      (s) => {
        row('09:00:10', null, C('renew → 30 s', 'net'), null);
        row('09:01:00', C('SET NX → nil', 'muted'), C('vẫn đang gửi', 'net'), C('SET NX → nil', 'muted'));
        s.lock = [{ k: 'lock:cron:reminders', v: 'api-2', ttl: 'còn ~30 s (gia hạn)', hl: true }];
      },
    );
    r.step(
      {
        title: crash ? `Giây ${lf.tc}: API-2 chết giữa chừng` : `Giây ${lf.tc}: API-2 bị treo 40 giây`,
        note: crash ? (
          <>
            <p>
              Ở giây {lf.tc}, pod API-2 bị OOMKilled. Nó vừa gửi xong 10 tin (#{fmt(lf.tc * R + 1)}…#{fmt(lf.tc * R + 10)}) nhưng{' '}
              <b>chưa kịp UPDATE done</b>. Không còn ai gia hạn lock: lock hết hạn lúc {clock(lf.exp)}.
            </p>
            <p>
              Trong lúc đó không ai gửi gì. Tick kế tiếp có lock trống là <b>{clock(lf.ts)}</b>: lời nhắc của {fmt(N - lf.tc * R)} khách còn lại
              bị trễ thêm.
            </p>
          </>
        ) : (
          <>
            <p>
              Ở giây {lf.tc}, API-2 bị treo 40 giây (GC pause dài, node quá tải, mất mạng tới Redis). Nó <b>không chết</b>, chỉ đứng hình. Không
              gia hạn được, lock hết hạn lúc {clock(lf.exp)}.
            </p>
            <p>
              Điều nguy hiểm: API-2 không biết mình đã mất lock. Khi tỉnh lại lúc {clock(lf.resume ?? 0)}, nó tiếp tục gửi danh sách đang cầm trong
              RAM.
            </p>
          </>
        ),
        code: 'jobs:@leaderRenew',
        log: crash
          ? [log.warn(`${clock(lf.tc)} API-2 OOMKilled, 10 tin đã gửi chưa đánh dấu`), log.warn(`${clock(lf.exp)} lock hết hạn`)]
          : [log.warn(`${clock(lf.tc)} API-2 treo (stop-the-world)`), log.warn(`${clock(lf.exp)} lock hết hạn, API-2 không biết`)],
      },
      (s) => {
        row(clock(lf.tc), null, C(crash ? 'OOMKilled ✗' : 'treo 40 s ⏸', 'danger'), null);
        row(clock(lf.exp), null, C('lock hết hạn', 'danger'), null);
        setCells(s, 20, 29, (c) => {
          c.s = crash ? 'k' : 'r';
        });
        s.gridNote = crash ? '#21–#30: đã gửi, chưa đánh dấu done' : 'API-2 đứng hình, vẫn cầm danh sách';
        s.lock = [{ k: 'lock:cron:reminders', v: '(hết hạn)', ttl: '–', hl: true }];
        s.stats.workers = st('0 / 3', 'danger');
      },
    );
    const dupDelivered = idem ? 0 : lf.dup;
    r.step(
      {
        title: crash ? `${clock(lf.ts)}: API-1 thành leader mới, gửi lại 10 tin` : `${clock(lf.ts)}: hai leader cùng gửi`,
        note: crash ? (
          <>
            <p>
              Tick {clock(lf.ts)}: API-1 lấy được lock, SELECT các job còn <code>pending</code>. 10 job API-2 đã gửi mà chưa đánh dấu vẫn là
              pending, nên bị <b>gửi lần hai</b>. Phần còn lại xong lúc <b>{clock(lf.finish)}</b>.
            </p>
            <p>
              {idem
                ? 'Nhờ dedup key "job-<id>" gửi kèm, nhà cung cấp nhận ra 10 lời gọi trùng và không gửi lại cho khách.'
                : 'Không có dedup key: 10 khách nhận 2 tin.'}
            </p>
          </>
        ) : (
          <>
            <p>
              {(lf.resume ?? 0) < lf.ts ? `API-2 tỉnh lại lúc ${clock(lf.resume ?? 0)} và gửi tiếp. ` : ''}Tick {clock(lf.ts)}: API-1 lấy được lock
              (lock cũ đã hết), SELECT các job chưa done và cũng gửi. Hai "leader" chạy song song trên cùng phần cuối danh sách: khoảng{' '}
              <b>{fmt(lf.dup)} job</b> bị gửi hai lần.
            </p>
            <p>
              Lock có TTL không ngăn được chuyện này: nó chỉ đảm bảo "tối đa một người <i>giữ</i> lock", không đảm bảo "tối đa một người <i>đang
              làm</i>". Muốn chặn hẳn phải kiểm tra lại quyền ở chỗ ghi (fencing token), hoặc mỗi job tự có khoá riêng: cách 2.{' '}
              {idem ? 'Ở đây dedup key cứu khách hàng khỏi tin trùng.' : 'Không có dedup key, khách nhận trùng.'}
            </p>
          </>
        ),
        code: 'jobs:@leaderLock,@leaderSelect,@leaderSend',
        log: idem
          ? [log.warn(`${fmt(lf.dup)} lời gọi trùng tới provider`), log.ok('dedup key job-<id>: provider bỏ qua, khách nhận 1 tin')]
          : log.warn(`${fmt(lf.dup)} khách nhận 2 tin`),
      },
      (s) => {
        row(clock(lf.ts), C('SET NX → OK 👑', 'app'), crash ? C('(đã chết)', 'muted') : C('vẫn gửi (tưởng leader)', 'danger'), null);
        if (crash) {
          setCells(s, 20, 29, (c) => {
            c.s = idem ? 'd' : 'dup';
            c.w = 1;
            c.n = 2;
          });
        } else {
          setCells(s, 20, 29, (c) => {
            c.s = idem ? 'd' : 'dup';
            c.w = 1;
            c.n = 2;
          });
        }
        s.gridNote = idem ? 'gọi 2 lần, provider bỏ bản trùng' : 'gửi 2 lần tới khách';
        s.lock = [{ k: 'lock:cron:reminders', v: 'api-1', ttl: 'PX 30.000', hl: true }];
        s.jobs[2] = { id: '#21', st: 'done', by: 'api-1', until: '–', att: '2', tone: idem ? 'ok' : 'danger' };
        s.stats.calls = st(fmt(N + lf.dup), 'app');
        s.stats.dup = st(fmt(dupDelivered), dupDelivered ? 'danger' : 'ok');
        s.stats.done = st(clock(lf.finish), 'danger');
        s.stats.workers = st(crash ? '1 / 3' : '2 / 3 (cùng việc)', crash ? 'app' : 'danger');
        s.stats.waste = st(money(dupDelivered * SMS), dupDelivered ? 'danger' : 'ok');
      },
    );
    r.step(
      {
        title: idem ? 'Dedup key: exactly-once là không thể, nên làm cho trùng vô hại' : 'Không có dedup key: trùng tới tận tay khách',
        note: (
          <>
            <p>
              Gửi tin và đánh dấu done là <b>hai hệ thống khác nhau</b> (nhà cung cấp SMS và Postgres). Không có transaction nào bao cả hai: chết
              giữa "đã gửi" và "đã ghi done" là chắc chắn sẽ gửi lại. "Gửi đúng một lần" (exactly-once delivery) qua mạng là không thể; thứ làm
              được là <b>at-least-once + xử lý trùng</b>.
            </p>
            <p>
              {idem
                ? 'Mỗi lời gọi kèm một khoá cố định theo job ("job-21"). Nhà cung cấp trong mô phỏng hỗ trợ idempotency bền theo key trong toàn cửa sổ retry và sẽ bỏ lần gọi thứ hai. Một bảng UNIQUE trong service trung gian chỉ chống trùng ở DB đó; nó không bao trùm lần gọi SMS bên ngoài.'
                : 'Bật "Gửi kèm dedup key" để xem cách làm cho lần gửi lại trở nên vô hại.'}
            </p>
          </>
        ),
        code: 'jobs:@leaderSend',
        log: idem ? log.ok('send(..., "job-21") lần 2 → provider: duplicate, bỏ qua') : log.warn('send(...) lần 2 → khách nhận 2 tin'),
      },
      (s) => {
        s.phone = idem ? [`${clock(lf.tc)} Nhắc lịch: 9:30 hôm nay…`] : [`${clock(lf.tc)} Nhắc lịch: 9:30 hôm nay…`, `${clock(lf.ts)} Nhắc lịch: 9:30 hôm nay…`];
      },
    );
    r.step(
      {
        title: 'Cái giá của cách 1',
        note: (
          <>
            <p>
              <b>Được:</b> dễ hiểu, sửa ít code (bọc tick hiện có trong một lock), hợp với job nhỏ chạy nhanh: dọn dữ liệu, tổng hợp báo cáo, gọi
              một API mỗi 5 phút.
            </p>
            <p>
              <b>Mất:</b> chỉ một instance làm việc ({Math.round(tNaive)} s cho {fmt(N)} tin); phải chọn TTL và gia hạn đúng; leader treo hoặc chết
              thì vừa trễ vừa có thể trùng. Thêm một phụ thuộc (Redis) cho tính đúng của job.
            </p>
          </>
        ),
        log: log.app('cách 1: đơn giản, 1 worker, cửa sổ trùng khi lock hết hạn'),
      },
      () => {},
    );
  } else {
    const sc = skipCrash(N);
    const t3 = N / (3 * R);
    r.step(
      {
        title: 'Cách 2: bảng jobs có trạng thái và lease',
        note: (
          <>
            <p>
              Mỗi lời nhắc là một dòng trong bảng <code>jobs</code> với vòng đời <code>pending → running → done</code> (hoặc{' '}
              <code>dead</code> khi thử mãi không được). Hai cột quan trọng: <code>locked_by</code> (instance nào đang giữ) và{' '}
              <code>locked_until</code> (<b>lease</b>: giữ tới lúc nào; quá hạn thì coi như người giữ đã chết).
            </p>
            <p>
              Partial index trên <code>run_at</code> chỉ cho các job còn việc, để câu "tìm job tới hạn" luôn nhanh dù bảng có hàng triệu job done.
            </p>
          </>
        ),
        code: 'jobs.sql:12-23',
        log: log.app('CREATE TABLE jobs (status, attempts, locked_by, locked_until …)'),
      },
      (s) => {
        reset(s);
        s.lock = [];
        s.gridNote = '30 job đầu tiên tới hạn lúc 09:00';
      },
    );
    r.step(
      {
        title: 'Mỗi worker giành 10 job: FOR UPDATE SKIP LOCKED',
        note: (
          <>
            <p>
              Cả 3 instance cùng chạy câu claim. Subquery <code>SELECT … FOR UPDATE SKIP LOCKED LIMIT 10</code> khoá 10 dòng tới hạn sớm nhất,
              và <b>bỏ qua</b> những dòng đang bị transaction khác khoá thay vì đứng chờ. API-1 khoá #1–#10; API-2 chạy cùng lúc, thấy #1–#10 đang
              bị khoá nên lấy #11–#20; API-3 lấy #21–#30.
            </p>
            <p>
              Không có SKIP LOCKED: API-2 sẽ <b>chờ</b> khoá của API-1, rồi (ở READ COMMITTED) thấy các dòng đó không còn pending nữa và nhận về
              ít dòng hơn: chậm và lãng phí. Với SKIP LOCKED, mỗi worker có ngay phần việc riêng.
            </p>
          </>
        ),
        code: 'jobs:@claim',
        log: [log.ok('API-1 → #1–#10'), log.ok('API-2 → #11–#20 (bỏ qua #1–#10)'), log.ok('API-3 → #21–#30')],
      },
      (s) => {
        row('09:00:00', C('claim → #1–#10', 'app'), C('claim → #11–#20', 'net'), C('claim → #21–#30', 'dns'));
        setCells(s, 0, 29, (c, i) => {
          c.s = 'r';
          c.w = Math.floor(i / 10) + 1;
        });
        s.gridNote = 'mỗi màu một instance, không ô nào hai màu';
        s.jobs = [
          { id: '#1', st: 'running', by: 'api-1', until: '09:05:00', att: '1', tone: 'app' },
          { id: '#11', st: 'running', by: 'api-2', until: '09:05:00', att: '1', tone: 'net' },
          { id: '#21', st: 'running', by: 'api-3', until: '09:05:00', att: '1', tone: 'dns' },
        ];
        s.stats.workers = st('3 / 3', 'ok');
      },
    );
    r.step(
      {
        title: 'Một câu UPDATE … RETURNING: transaction ngắn, gửi ở ngoài',
        note: (
          <>
            <p>
              Câu claim là <b>một</b> câu UPDATE chạy autocommit: khoá dòng, đổi sang <code>running</code>, đặt lease 5 phút, tăng{' '}
              <code>attempts</code>, trả về job, rồi commit ngay. Khoá dòng chỉ giữ vài mili giây.
            </p>
            <p>
              Sai lầm hay gặp: mở transaction, <code>SELECT … FOR UPDATE SKIP LOCKED</code>, gọi nhà cung cấp SMS (100 ms × 10), rồi mới commit.
              Transaction treo lâu, giữ kết nối pool, và crash giữa chừng thì rollback làm "quên" mất là đã gửi. Từ lúc commit, trạng thái{' '}
              <code>running</code> + lease mới là thứ bảo vệ job.
            </p>
          </>
        ),
        code: 'jobs.sql:26-34',
        log: log.app('UPDATE … WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED) RETURNING … (~2 ms)'),
      },
      () => {},
    );
    r.step(
      {
        title: 'Gửi xong: done, có kiểm tra locked_by',
        note: (
          <>
            <p>
              Gửi thành công thì <code>UPDATE … SET status = 'done' WHERE id = $1 AND locked_by = $2 AND attempts = $3 AND locked_until &gt; now()</code>. Điều kiện <code>locked_by</code>{' '}
              đảm bảo một worker "tỉnh dậy muộn" (lease của nó đã hết và job đã thuộc người khác) không ghi đè trạng thái của người đang giữ. Cần so cả <code>attempts</code> trả về khi claim: cùng một instance có thể nhận lại job sau khi lease hết hạn, nên chỉ so tên instance vẫn để lọt lượt cũ. UPDATE done/retry trả 0 dòng thì dừng lượt đó.
            </p>
            <p>Xong lô 10 job, worker claim lô tiếp theo. Hết job tới hạn thì nghỉ 1 giây rồi hỏi lại (polling).</p>
          </>
        ),
        code: 'jobs:@idemSend,@done,@poll',
        log: log.ok('#1–#30 done; claim lô tiếp theo'),
      },
      (s) => {
        row('09:00:01', C('#1–#10 done', 'ok'), C('#11–#20 done', 'ok'), C('#21–#30 gửi…', 'dns'));
        setCells(s, 0, 19, (c) => {
          c.s = 'd';
          c.n = 1;
        });
        s.jobs[0] = { id: '#1', st: 'done', by: 'api-1', until: '–', att: '1', tone: 'ok' };
        s.jobs[1] = { id: '#11', st: 'done', by: 'api-2', until: '–', att: '1', tone: 'ok' };
        s.phone = ['09:00:00 Nhắc lịch: 9:30 hôm nay…'];
        s.stats.calls = st('20', 'ok');
      },
    );
    r.step(
      {
        title: 'Lỗi tạm thời: thử lại với backoff, tối đa 5 lần',
        note: (
          <>
            <p>
              Job #17: nhà cung cấp trả <code>503</code>. Worker không vứt job đi, cũng không thử lại ngay lập tức (dồn thêm tải vào một hệ thống
              đang quá tải). RETRY_SQL đưa job về <code>pending</code> với <code>run_at = now() + 30 s × 2^(attempts−1)</code>: 30 s, 60 s, 120 s,
              240 s. Quá 5 lần thì <code>dead</code> để người xem xét, thay vì thử mãi.
            </p>
          </>
        ),
        code: 'jobs.sql:40-43',
        log: [log.warn('#17: provider 503'), log.app('#17 → pending, run_at = +30 s, attempts = 1')],
      },
      (s) => {
        row('09:00:01', null, C('#17: 503 → +30 s', 'kernel'), null);
        s.grid[16] = { s: 'f', w: 0, n: 1 };
        s.jobs[1] = { id: '#17', st: 'pending', by: '–', until: '09:00:30', att: '1', tone: 'kernel' };
        s.gridNote = '#17 chờ thử lại sau 30 s';
      },
    );
    if (crash) {
      r.step(
        {
          title: '09:00:01: API-3 chết khi đang gửi lô #21–#30',
          note: (
            <>
              <p>
                Pod API-3 bị kill (OOMKilled, node bị thu hồi) giữa lúc gửi lô #21–#30. Nó đã gửi xong 4 tin (#21–#24) nhưng chưa kịp ghi done.
                Trong DB, 10 job này vẫn là <code>running, locked_by = api-3, locked_until = 09:05:00</code>: <b>job kẹt</b>.
              </p>
              <p>
                API-1 và API-2 không bị ảnh hưởng: câu claim chỉ nhặt job <code>running</code> khi lease đã quá hạn, nên chúng bỏ qua lô này và
                làm tiếp phần còn lại.
              </p>
            </>
          ),
          code: 'jobs:@claim',
          log: [log.warn('09:00:01 API-3 SIGKILL: #21–#24 đã gửi, chưa done'), log.app('#21–#30: running, locked_until 09:05:00')],
        },
        (s) => {
          row('09:00:01', null, null, C('SIGKILL ✗ (#21–30)', 'danger'));
          setCells(s, 20, 29, (c, i) => {
            c.s = 'k';
            c.w = 3;
            c.n = i < 24 ? 1 : 0;
          });
          s.gridNote = '#21–#30 kẹt ở running (4 tin đã đi)';
          s.jobs[2] = { id: '#21', st: 'running ⚠', by: 'api-3', until: '09:05:00', att: '1', tone: 'danger' };
          s.phone = ['09:00:01 Nhắc lịch: 9:30 hôm nay…'];
          s.stats.workers = st('2 / 3', 'app');
        },
      );
    }
    r.step(
      {
        title: crash ? `2 worker còn lại: xong lúc ${clock(sc.finishMain)} (trừ 10 job kẹt)` : `3 worker song song: ${fmt(N)} tin trong ${Math.round(t3)} giây`,
        note: (
          <>
            <p>
              {crash ? (
                <>
                  API-1 và API-2 chia nhau phần còn lại: xong lúc <b>{clock(sc.finishMain)}</b>, chậm hơn một chút vì mất một worker, nhưng không
                  ai phải làm gì bằng tay. Với 3 worker thì sẽ là {clock(t3)}.
                </>
              ) : (
                <>
                  Ba instance chia nhau làm, mỗi job đúng một chủ: <b>{fmt(N)}</b> lời gọi, không trùng, xong lúc <b>{clock(t3)}</b> thay vì{' '}
                  {clock(tNaive)}. Cần nhanh hơn nữa thì thêm instance: không phải sửa gì.
                </>
              )}
            </p>
            <p>
              Chi phí DB: khoảng {fmt(N / 10)} câu claim + {fmt(N)} câu UPDATE done, tức vài trăm câu/giây trên một index nhỏ. Postgres chịu thoải
              mái. Đến cỡ hàng nghìn job/giây liên tục thì nên chuyển sang message queue chuyên dụng.
            </p>
          </>
        ),
        code: 'jobs:@claim,@done',
        log: log.ok(crash ? `2 worker: xong ${clock(sc.finishMain)}, còn 10 job kẹt` : `${fmt(N)} job · 0 trùng · xong ${clock(t3)}`),
      },
      (s) => {
        const per = fmt(Math.min(R * 5, N / 3));
        row('09:00:05', C(`${per} done`, 'app'), C(`${per} done`, 'net'), crash ? C('(đã chết)', 'muted') : C(`${per} done`, 'dns'));
        s.stats.done = st(crash ? `${clock(sc.finishMain)} (trừ 10 job)` : clock(t3), crash ? 'app' : 'ok');
        s.stats.calls = st(fmt(crash ? N - 6 : N), 'ok');
        if (!crash) {
          setCells(s, 20, 29, (c) => {
            c.s = 'd';
            c.n = 1;
          });
          s.jobs[2] = { id: '#21', st: 'done', by: 'api-3', until: '–', att: '1', tone: 'ok' };
        }
      },
    );
    if (crash) {
      const dupDelivered = idem ? 0 : sc.sentInFlight;
      r.step(
        {
          title: '09:05:01: lease hết hạn, API-1 nhặt lại #21–#30',
          note: (
            <>
              <p>
                Điều kiện <code>OR (status = 'running' AND locked_until &lt; now())</code> trong câu claim chính là "cứu hộ": sau 09:05:00, lô
                #21–#30 được coi như pending. API-1 claim lại, <code>attempts</code> thành 2, gửi lại cả 10.
              </p>
              <p>
                Lease là một đánh đổi: dài quá (5 phút) thì job kẹt trễ lâu; ngắn quá (5 giây) thì job chạy chậm hợp lệ cũng bị nhặt lại và chạy
                hai nơi. Chọn lease dài hơn hẳn thời gian xử lý thật (ở đây ~1 s cho 10 tin), hoặc gia hạn định kỳ như cách 1.
              </p>
            </>
          ),
          code: 'jobs:@lease,@claim',
          log: [log.ok('09:05:01 API-1 claim → #21–#30 (lease quá hạn), attempts = 2'), log.ok('#21–#30 done')],
        },
        (s) => {
          row('09:05:01', C('claim lại #21–#30', 'app'), null, null);
          setCells(s, 20, 29, (c, i) => {
            c.s = i < 24 && !idem ? 'dup' : 'd';
            c.w = 1;
            c.n = i < 24 ? 2 : 1;
          });
          s.gridNote = idem ? '#21–#24 gọi 2 lần, provider bỏ bản trùng' : '#21–#24 tới khách 2 lần';
          s.jobs[2] = { id: '#21', st: 'done', by: 'api-1', until: '–', att: '2', tone: idem ? 'ok' : 'danger' };
          s.stats.calls = st(fmt(N + sc.sentInFlight + 1), 'app');
          s.stats.dup = st(fmt(dupDelivered), dupDelivered ? 'danger' : 'ok');
          s.stats.done = st(clock(sc.reclaim), 'app');
          s.stats.workers = st('2 / 3', 'app');
          s.stats.waste = st(money(dupDelivered * SMS), dupDelivered ? 'danger' : 'ok');
        },
      );
    } else {
      r.step(
        {
          title: 'Job #17 thử lại thành công; job hỏng hẳn thì thành dead',
          note: (
            <>
              <p>
                09:00:31, #17 tới hạn lại, worker nào rảnh thì claim (<code>attempts = 2</code>), lần này provider trả 200 → done. Nếu số điện
                thoại sai định dạng, cả 5 lần đều lỗi và job thành <code>dead</code>: có dashboard đếm job dead để người xử lý.
              </p>
              <p>Bật "Sự cố giữa chừng" để xem lease cứu job kẹt thế nào.</p>
            </>
          ),
          code: 'jobs:@claim,@retry',
          log: log.ok('09:00:31 #17 → claim (attempts 2) → done'),
        },
        (s) => {
          row('09:00:31', C('claim #17 → done', 'app'), null, null);
          s.grid[16] = { s: 'd', w: 1, n: 2 };
          s.jobs[1] = { id: '#17', st: 'done', by: 'api-1', until: '–', att: '2', tone: 'ok' };
          s.gridNote = 'mọi job done, đúng một chủ';
          s.stats.calls = st(fmt(N + 1), 'ok');
        },
      );
    }
    r.step(
      {
        title: idem ? 'Exactly-once là không thể: làm cho lần gửi lại vô hại' : 'Không có dedup key: lần gửi lại tới tay khách',
        note: (
          <>
            <p>
              SKIP LOCKED đảm bảo <b>một job chỉ có một chủ tại một thời điểm</b>. Nó không đảm bảo "gửi đúng một lần": gửi SMS và ghi done là hai
              hệ thống khác nhau, chết ở giữa là chắc chắn gửi lại. Đó là at-least-once.
            </p>
            <p>
              {idem
                ? 'Vì vậy mỗi lời gọi kèm dedup key cố định theo job ("job-21"). Nhà cung cấp trong mô phỏng ghi nhận idempotency key bền trong toàn cửa sổ retry, nên bỏ lần thứ hai. Nếu provider không hỗ trợ, UNIQUE ở service trung gian không xoá được khe hở gửi xong rồi crash; phải chấp nhận khả năng tin trùng và theo dõi nó.'
                : `Không có dedup key: ${crash ? '4 khách (#21–#24) nhận 2 tin' : 'mỗi lần retry sau timeout (provider đã gửi nhưng trả lỗi muộn) cũng thành tin trùng'}. Bật "Gửi kèm dedup key" để sửa.`}
            </p>
          </>
        ),
        code: 'jobs:@idemSend',
        log: idem ? log.ok('send(…, "job-21") lần 2 → duplicate, bỏ qua') : log.warn('send(…) lần 2 → khách nhận 2 tin'),
      },
      (s) => {
        s.phone =
          crash && !idem
            ? ['09:00:01 Nhắc lịch: 9:30 hôm nay…', '09:05:01 Nhắc lịch: 9:30 hôm nay…']
            : [crash ? '09:00:01 Nhắc lịch: 9:30 hôm nay…' : '09:00:00 Nhắc lịch: 9:30 hôm nay…'];
        s.gridNote = crash ? (idem ? 'khách #21–#24 nhận 1 tin' : 'khách #21–#24 nhận 2 tin') : s.gridNote;
      },
    );
  }

  /* ---------- ④ So sánh ---------- */
  r.step(
    {
      title: 'So sánh các cách',
      note: (
        <>
          <p>
            Bảng tính cho {fmt(N)} lời nhắc, {R} tin/giây mỗi instance. Thời gian và số trùng khi có sự cố lấy từ đúng các kịch bản ở trên (leader
            chết/treo ở giây {leaderFail(N, crash).tc}; worker chết ở giây 1 với lease 5 phút).
          </p>
          <p>
            Hai cách đúng đều cần <b>dedup key</b> khi gửi ra ngoài: không có cách nào loại hẳn khả năng gửi lại, chỉ có cách làm cho nó vô hại.
          </p>
        </>
      ),
      log: log.app('so sánh: ngây thơ, 1 instance, leader, SKIP LOCKED'),
    },
    (s) => {
      s.phase = '④ So sánh và chọn';
      s.mode = 'compare';
    },
  );
  r.step(
    {
      title: 'Chọn cái nào khi nào?',
      note: (
        <ul>
          <li>
            <b>Job nhỏ, định kỳ, làm một lần là xong</b> (dọn bảng, tổng hợp báo cáo đêm): leader qua Redis lock, hoặc đơn giản hơn là{' '}
            <code>pg_try_advisory_lock</code> của Postgres, hoặc Kubernetes CronJob (chạy một pod riêng).
          </li>
          <li>
            <b>Nhiều việc nhỏ độc lập</b> (gửi tin, gọi webhook, xử lý ảnh): bảng jobs + <code>FOR UPDATE SKIP LOCKED</code> + lease + retry. Thư
            viện có sẵn: River (Go), Graphile Worker / pg-boss (Node), JobRunr / db-scheduler (Java), Hangfire (.NET).
          </li>
          <li>
            <b>Luôn luôn</b>: dedup key khi gọi ra ngoài, giới hạn số lần thử, trạng thái dead và dashboard job kẹt.
          </li>
          <li>Hàng nghìn job/giây liên tục, nhiều team dùng chung: chuyển sang message queue (RabbitMQ, SQS, Kafka).</li>
        </ul>
      ),
      log: log.ok(`đã chọn: ${STRAT_NAME[strat]}`),
    },
    () => {},
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const TL_MAX = 5;
const LANES = ['API-1', 'API-2', 'API-3'];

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
      <div style={{ fontSize: 16, fontWeight: 700, color: `var(--c-${s.tone})`, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
        {s.v}
      </div>
    </div>
  );
}

const cellEl = (c: TCell | null) => (c ? <span style={{ color: c.tone ? `var(--c-${c.tone})` : undefined }}>{c.t}</span> : '');

function Compare({ n, crash }: { n: number; crash: boolean }) {
  const lf = leaderFail(n, crash);
  const sc = skipCrash(n);
  const rows: { name: string; dup: string; done: string; work: string; fail: string; cx: string; tone: Tone }[] = [
    {
      name: 'Ngây thơ: cron ở 3 instance',
      dup: `${fmt(naiveTotal(n) - n)} tin trùng`,
      done: clock(n / R),
      work: '3 (cùng việc)',
      fail: 'luôn trùng',
      cx: 'thấp',
      tone: 'danger',
    },
    { name: 'Cron chỉ ở 1 instance', dup: '0', done: clock(n / R), work: '1', fail: 'pod đó chết → không ai gửi', cx: 'thấp', tone: 'app' },
    {
      name: '1 · Leader qua Redis lock',
      dup: `0 · sự cố: ${fmt(lf.dup)}`,
      done: `${clock(n / R)} · sự cố: ${clock(lf.finish)}`,
      work: '1',
      fail: 'lock hết hạn khi leader treo',
      cx: 'vừa',
      tone: 'app',
    },
    {
      name: '2 · SKIP LOCKED + lease',
      dup: `0 · sự cố: ${sc.sentInFlight}`,
      done: `${clock(n / (3 * R))} · kẹt tới ${clock(sc.reclaim)}`,
      work: '3 (chia việc)',
      fail: 'crash sau khi gửi, trước khi done',
      cx: 'vừa',
      tone: 'ok',
    },
  ];
  const th = { textAlign: 'left' as const, padding: '4px 6px', fontWeight: 400, color: 'var(--muted)', fontSize: 13.5, whiteSpace: 'nowrap' as const };
  const td = { padding: '6px 6px', borderTop: '1px solid color-mix(in srgb, var(--c-dns) 25%, transparent)' };
  return (
    <div className="minitable tone-dns" style={{ padding: '4px 8px 8px' }}>
      <div style={{ fontSize: 15.5, padding: '2px 2px 6px' }}>
        {fmt(n)} lời nhắc lúc 09:00 · 3 instance · {R} tin/giây mỗi instance · trùng tính khi KHÔNG có dedup key
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
        <thead>
          <tr>
            <th style={th}>Cách</th>
            <th style={th}>Gửi trùng</th>
            <th style={th}>Xong lúc</th>
            <th style={th}>Instance làm</th>
            <th style={th}>Hỏng khi</th>
            <th style={th}>Phức tạp</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name}>
              <td style={{ ...td, fontWeight: 700, color: `var(--c-${r.tone})` }}>{r.name}</td>
              <td style={td}>{r.dup}</td>
              <td style={td}>{r.done}</td>
              <td style={td}>{r.work}</td>
              <td style={td}>{r.fail}</td>
              <td style={td}>{r.cx}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ fontSize: 13.5, color: 'var(--muted)', padding: '8px 2px 0', lineHeight: 1.4 }}>
        Có dedup key: số tin trùng tới khách ở cách 1 và 2 về 0 (provider bỏ lời gọi trùng). Lời gọi trùng vẫn tốn một request, không tốn một tin.
      </div>
    </div>
  );
}

const CELL_TONE: Record<CellS, Tone> = { p: 'muted', r: 'app', d: 'ok', dup: 'danger', k: 'hw', f: 'kernel' };

function Grid({ s }: { s: S }) {
  const X = 20;
  const Y = 290;
  const cw = 32;
  const ch = 40;
  return (
    <g>
      <Box x={X} y={Y} w={540} h={148} title="30 job đầu tiên (#1 … #30)" sub={s.gridNote || 'xám = pending · màu = instance đang giữ'} tone="muted" />
      {s.grid.map((c, i) => {
        const tone: Tone = c.s === 'r' ? W_TONE[c.w] : CELL_TONE[c.s];
        const x = X + 16 + (i % 15) * (cw + 2);
        const y = Y + 52 + Math.floor(i / 15) * (ch + 4);
        const sub = c.s === 'dup' ? `×${c.n}` : c.s === 'k' ? 'kẹt' : c.s === 'f' ? 'retry' : c.w ? `api${c.w}` : '';
        return (
          <g key={i}>
            <rect
              x={x}
              y={y}
              width={cw}
              height={ch}
              rx={5}
              className={`tone-${tone}`}
              style={{ fill: c.s === 'p' ? 'none' : 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: c.s === 'dup' || c.s === 'k' ? 2 : 1.2 }}
            />
            <text x={x + cw / 2} y={y + 16} textAnchor="middle" className="label mono" fontSize={10}>
              {i + 1}
            </text>
            {sub && (
              <text x={x + cw / 2} y={y + 32} textAnchor="middle" className={`label tone-${tone} tone-text`} fontSize={9.5}>
                {sub}
              </text>
            )}
          </g>
        );
      })}
    </g>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const strat = parseStrat(inputs.strategy);
  const n = Math.max(1000, Math.min(30000, Number(inputs.count ?? 12000) || 12000));
  const crash = inputs.crash !== false;
  const tag = STRAT_NAME[strat];
  const rows = s.rows.slice(-TL_MAX);
  return (
    <Stage label="Gửi nhắc lịch khi chạy 3 instance">
      <Label x={20} y={30} size={18} weight={700}>
        {s.phase}
      </Label>
      <Pill x={940 - (tag.length * 6.7 + 14)} y={14} text={tag} tone="dns" />

      {s.mode === 'compare' ? (
        <Html x={20} y={44} w={920} h={396}>
          <Compare n={n} crash={crash} />
        </Html>
      ) : (
        <>
          <Html x={20} y={44} w={540} h={238}>
            <MiniTable
              title="Dòng thời gian"
              head={['giờ', ...LANES]}
              rows={rows.map((r) => [r.t, ...r.c.map(cellEl)])}
              highlight={rows.length ? [rows.length - 1] : []}
              tone="app"
              empty="(chưa tới 09:00)"
            />
          </Html>
          <Grid s={s} />

          <Html x={576} y={44} w={364} h={84}>
            <MiniTable
              title="Redis"
              head={['key', 'giá trị', 'TTL']}
              rows={s.lock.map((k) => [k.k, k.v, k.ttl])}
              highlight={s.lock.map((k, i) => (k.hl ? i : -1)).filter((i) => i >= 0)}
              tone={s.lock.length ? 'hw' : 'muted'}
              empty={strat === 'skip' && s.phase.startsWith('③') ? '(cách 2 không cần Redis)' : '(không dùng)'}
            />
          </Html>
          <Html x={576} y={136} w={364} h={176}>
            <MiniTable
              title={s.jobsTitle}
              head={['id', 'status', 'giữ', 'hạn', 'thử']}
              rows={s.jobs.map((j) => [j.id, <span style={{ color: j.tone ? `var(--c-${j.tone})` : undefined }}>{j.st}</span>, j.by, j.until, j.att])}
              tone="kernel"
              empty="(trống)"
            />
          </Html>
          <Html x={576} y={320} w={364} h={118}>
            <div className={`minitable tone-${s.phone.length > 1 ? 'danger' : 'app'}`} style={{ padding: '4px 10px', height: '100%' }}>
              <div style={{ fontSize: 15 }}>Điện thoại bà Hoa (job #1 hoặc #21)</div>
              <div style={{ fontFamily: 'var(--mono)', fontSize: 12, lineHeight: 1.55, paddingTop: 2 }}>
                {s.phone.length === 0 ? (
                  <span style={{ color: 'var(--muted)' }}>(chưa có tin)</span>
                ) : (
                  s.phone.slice(0, 3).map((p, i) => (
                    <div key={i} style={{ color: i > 0 ? 'var(--c-danger)' : undefined, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {p}
                    </div>
                  ))
                )}
              </div>
            </div>
          </Html>
        </>
      )}

      <Html x={20} y={452} w={920} h={76}>
        <div style={{ display: 'flex', gap: 8, height: '100%' }}>
          <Tile label="Lời nhắc cần gửi" s={s.stats.due} />
          <Tile label="Lời gọi provider" s={s.stats.calls} />
          <Tile label="Tin trùng tới khách" s={s.stats.dup} />
          <Tile label="Gửi xong lúc" s={s.stats.done} />
          <Tile label="Instance làm việc" s={s.stats.workers} />
          <Tile label="Tiền SMS thừa" s={s.stats.waste} />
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
        Mỗi sáng có 12.000 lời nhắc lịch hẹn cần gửi lúc 09:00. App chạy 3 instance, một Postgres, một Redis. Nhà cung cấp SMS mất khoảng 100 ms
        mỗi tin; mỗi instance gửi song song 10 tin nên đạt khoảng 100 tin/giây. Mỗi tin 800 ₫. Yêu cầu: đúng giờ (trễ vài phút được), không gửi
        trùng, không mất lời nhắc khi một instance chết hay đang deploy.
      </p>

      <h2>Vì sao code ngây thơ hỏng</h2>
      <ul>
        <li>
          <b>Cron là code của app</b>: 3 replicas là 3 cron. Cả ba SELECT cùng danh sách (SELECT không khoá gì ở READ COMMITTED) và cùng gửi.
        </li>
        <li>
          <b>Đánh dấu sau khi gửi</b>: trong lúc gửi, dòng vẫn là <code>sent = false</code>, ai đọc cũng thấy là việc chưa làm.
        </li>
        <li>
          <b>Lượt chạy dài hơn chu kỳ</b>: 12.000 tin ở 100 tin/giây mất 120 giây; tick 09:01 nhặt lại những dòng chưa kịp đánh dấu. Kết quả mô
          phỏng: khoảng 54.000 lời gọi cho 12.000 lời nhắc.
        </li>
        <li>
          <b>"Đã gửi" và "đã ghi done" là hai hệ thống</b>: không transaction nào bao được cả nhà cung cấp SMS lẫn Postgres. Exactly-once delivery
          qua mạng là không thể; cái đạt được là at-least-once cộng xử lý trùng.
        </li>
      </ul>

      <h2>Các cách giải</h2>
      <table>
        <thead>
          <tr>
            <th>Cách</th>
            <th>Đúng</th>
            <th>Thông lượng</th>
            <th>Độ phức tạp</th>
            <th>Khi nào dùng</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Cron chỉ bật ở 1 instance</td>
            <td>không trùng, nhưng pod đó chết là mất lượt</td>
            <td>1 instance</td>
            <td>thấp</td>
            <td>prototype, job không quan trọng</td>
          </tr>
          <tr>
            <td>1 · Leader qua Redis <code>SET NX PX</code> + gia hạn + nhả bằng Lua</td>
            <td>không trùng khi bình thường; có cửa sổ trùng khi leader treo quá TTL</td>
            <td>1 instance</td>
            <td>vừa</td>
            <td>job định kỳ nhỏ, chạy nhanh, làm một lần</td>
          </tr>
          <tr>
            <td>2 · Bảng jobs + <code>FOR UPDATE SKIP LOCKED</code> + lease + retry</td>
            <td>mỗi job một chủ; trùng chỉ khi chết sau khi gửi, trước khi done</td>
            <td>mọi instance (tăng tuyến tính)</td>
            <td>vừa</td>
            <td>nhiều việc nhỏ độc lập: gửi tin, webhook, xử lý file</td>
          </tr>
          <tr>
            <td>Message queue (RabbitMQ, SQS)</td>
            <td>at-least-once, ack/visibility timeout tương tự lease</td>
            <td>rất cao</td>
            <td>cao (thêm hạ tầng)</td>
            <td>hàng nghìn job/giây, nhiều service</td>
          </tr>
        </tbody>
      </table>
      <p>
        <b>SKIP LOCKED làm gì chính xác?</b> <code>SELECT … FOR UPDATE</code> khoá các dòng nó trả về; dòng nào đang bị transaction khác khoá thì
        bình thường nó đứng chờ. Thêm <code>SKIP LOCKED</code> thì nó bỏ qua dòng đó và lấy dòng kế tiếp. Kết hợp <code>ORDER BY run_at LIMIT 10</code>
        , mỗi worker nhận một lô riêng ngay lập tức. Bọc trong <code>UPDATE … WHERE id IN (subquery) RETURNING</code> để giành và đánh dấu trong
        một transaction ngắn. Kết quả của SKIP LOCKED cố ý "không nhất quán" (bỏ qua dòng đang bận), nên nó hợp cho hàng đợi, không hợp cho báo
        cáo.
      </p>
      <p>
        <b>Lease</b> (<code>locked_until</code>) thay cho "worker còn sống không": quá hạn thì job được claim lại. Message queue gọi đây là
        visibility timeout (SQS) hay ack timeout. Lease dài thì job kẹt trễ lâu; lease ngắn thì job chạy chậm hợp lệ bị chạy hai nơi.
      </p>
      <p>
        Đơn giản hoá trong mô phỏng: tốc độ gửi cố định 100 tin/giây mỗi instance, các lượt chạy ngây thơ đi cùng tốc độ, leader chết/treo ở giây
        50, worker chết ở giây 1 khi đã gửi 4/10 tin của lô.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Giữ transaction mở trong lúc gọi API bên ngoài: khoá dòng và kết nối pool bị giữ hàng trăm ms, crash thì rollback "quên" là đã gửi.</li>
        <li>Quên <code>SKIP LOCKED</code>: các worker xếp hàng chờ nhau, thông lượng như một worker.</li>
        <li>
          Quên điều kiện lease trong câu claim: worker chết là job <code>running</code> mãi mãi.
        </li>
        <li>
          Nhả Redis lock bằng <code>DEL</code> trần: leader cũ (vừa tỉnh dậy) xoá mất lock của leader mới. Luôn so giá trị trong Lua.
        </li>
        <li>Retry ngay lập tức, không giới hạn: dồn thêm tải vào provider đang lỗi, job lỗi vĩnh viễn chạy mãi. Dùng backoff + tối đa N lần + dead.</li>
        <li>
          Không có index cho câu claim: mỗi lần claim quét cả bảng hàng triệu job done. Partial index <code>WHERE status IN ('pending','running')</code>.
        </li>
        <li>
          Không dọn job done: bảng phình, VACUUM vất vả. Xoá hoặc chuyển sang bảng lưu trữ sau N ngày (hoặc partition theo ngày).
        </li>
        <li>Dùng giờ local của server cho <code>run_at</code>: lệch múi giờ, đổi giờ mùa hè. Lưu <code>timestamptz</code>, so với <code>now()</code> của DB.</li>
      </ul>

      <h2>Kiểm tra bằng tay</h2>
      <p>Tái hiện SKIP LOCKED bằng 2 cửa sổ psql:</p>
      <pre>
        <code>{`-- cửa sổ 1
BEGIN;
SELECT id FROM jobs WHERE status = 'pending' ORDER BY run_at LIMIT 3 FOR UPDATE SKIP LOCKED;   -- 1, 2, 3
-- (chưa COMMIT)

-- cửa sổ 2
SELECT id FROM jobs WHERE status = 'pending' ORDER BY run_at LIMIT 3 FOR UPDATE SKIP LOCKED;   -- 4, 5, 6 ngay lập tức
SELECT id FROM jobs WHERE status = 'pending' ORDER BY run_at LIMIT 3 FOR UPDATE;               -- đứng chờ cửa sổ 1!

-- Xem ai đang chờ khoá
SELECT pid, wait_event_type, wait_event, left(query, 60) FROM pg_stat_activity WHERE wait_event_type = 'Lock';`}</code>
      </pre>
      <pre>
        <code>{`# Tạo 12.000 job tới hạn ngay
psql -c "INSERT INTO jobs (kind, payload, run_at)
         SELECT 'reminder', jsonb_build_object('user_id', g, 'text', 'Nhắc lịch'), now()
         FROM generate_series(1, 12000) g;"

# Chạy 3 worker (3 process) với provider giả ghi log từng lời gọi, rồi đếm trùng:
docker compose up --scale worker=3
psql -c "SELECT dedup_key, count(*) FROM fake_provider_log GROUP BY 1 HAVING count(*) > 1;"   -- phải rỗng

# Giết một worker giữa chừng, xem job kẹt rồi được nhặt lại sau lease
docker kill \$(docker ps -q -f name=worker | head -1)
watch -n 5 "psql -c \\"SELECT status, count(*) FROM jobs GROUP BY 1\\""

# Redis lock của cách 1
redis-cli SET lock:cron:reminders api-2 NX PX 30000     # OK
redis-cli SET lock:cron:reminders api-1 NX PX 30000     # (nil)
redis-cli PTTL lock:cron:reminders`}</code>
      </pre>

      <h2>Câu hỏi phỏng vấn</h2>
      <ol>
        <li>App có 3 replicas, mỗi replica chạy một cron gửi email lúc 9 giờ. Chuyện gì xảy ra, và bạn sửa thế nào?</li>
        <li>
          <code>FOR UPDATE SKIP LOCKED</code> khác <code>FOR UPDATE</code> thế nào? Vì sao nó hợp làm hàng đợi?
        </li>
        <li>Worker chết khi đang giữ job. Làm sao hệ thống tự phục hồi? Lease dài hay ngắn thì tốt hơn?</li>
        <li>Có đảm bảo "gửi đúng một lần" được không? Nếu không, bạn làm gì để khách không nhận trùng?</li>
        <li>Leader election bằng Redis <code>SET NX PX</code>: vì sao phải gia hạn, vì sao nhả lock phải dùng Lua, và vẫn trùng khi nào?</li>
        <li>Khi nào bạn bỏ bảng jobs trong Postgres để chuyển sang RabbitMQ/SQS?</li>
      </ol>

      <h2>Bài tập tự làm</h2>
      <ol>
        <li>Dựng Postgres bằng docker compose, tạo bảng jobs, viết worker theo cách 2 với provider giả (sleep 100 ms, ghi log dedup_key).</li>
        <li>Chạy 1, 3, 5 worker với 12.000 job; ghi lại thời gian xong và kiểm tra không có dedup_key nào xuất hiện hai lần.</li>
        <li>Bỏ <code>SKIP LOCKED</code> đi, đo lại thông lượng. Bỏ luôn <code>FOR UPDATE</code>, đếm số job trùng.</li>
        <li>Cho provider giả trả lỗi 10% ngẫu nhiên; cài retry backoff, tối đa 5 lần, trạng thái dead.</li>
        <li>Thêm endpoint <code>/admin/jobs/stats</code> (đếm theo status, job trễ nhất, job kẹt) và một cảnh báo khi có job dead.</li>
        <li>Cài thêm cách 1 bằng Redis lock; giả lập leader treo (sleep 40 s giữa vòng lặp) và quan sát hai leader cùng chạy.</li>
      </ol>

      <h2>Liên kết bài khác</h2>
      <ul>
        <li>
          <a href="/courses/distributed-systems/distributed-lock">Distributed lock</a>: SET NX PX, fencing token, vì sao lock có TTL vẫn có thể
          có hai người giữ.
        </li>
        <li>
          <a href="/courses/database/isolation-levels">Mức cô lập transaction</a>: vì sao ba SELECT cùng thấy một danh sách.
        </li>
        <li>
          <a href="/courses/database/db-deadlock">Deadlock trong DB</a>: khoá dòng, chờ khoá và cách tránh.
        </li>
        <li>
          <a href="/courses/distributed-systems/message-queue">Message queue</a>: ack, visibility timeout, at-least-once.
        </li>
        <li>
          <a href="/courses/scalability-reliability/retry-backoff">Retry &amp; backoff</a>: vì sao thử lại phải giãn cách.
        </li>
        <li>
          <a href="/courses/api-security/idempotency-key">Idempotency key</a>: làm cho lần gửi lại vô hại.
        </li>
        <li>
          <a href="/courses/database/connection-pool">Connection pool</a>: vì sao không giữ transaction trong lúc gọi mạng.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'scheduled-jobs',
  section: 'capstone',
  order: 918,
  level: 'Middle',
  title: 'Gửi nhắc lịch đúng giờ khi chạy 3 server',
  short: 'Cron chạy trùng 3 lần: SKIP LOCKED, khoá job và retry',
  summary:
    'Bảng jobs, SELECT ... FOR UPDATE SKIP LOCKED, job chạy trùng khi nhiều instance, retry có giới hạn, job kẹt và đảm bảo gửi đúng một lần với người dùng.',
  code: [
    { name: 'jobs', lang: 'go', source: '', variants: JOBS, caption: 'Cron ngây thơ, leader qua Redis, worker SKIP LOCKED' },
    { name: 'jobs.sql', lang: 'sql', source: SQL, caption: 'Bảng reminders, jobs; claim, done, retry, giám sát' },
  ],
  inputs: [
    {
      key: 'strategy',
      label: 'Cách sửa',
      type: 'select',
      options: [
        { value: 'leader', label: '1 · Bầu leader bằng Redis lock' },
        { value: 'skip', label: '2 · Bảng jobs + SKIP LOCKED + lease' },
      ],
    },
    { key: 'count', label: 'Số lời nhắc lúc 09:00', type: 'range', min: 1000, max: 30000, step: 1000, hint: 'Trên 6.000 thì một lượt chạy dài hơn 1 phút' },
    { key: 'crash', label: 'Sự cố giữa chừng (worker chết / treo)', type: 'toggle' },
    { key: 'idem', label: 'Gửi kèm dedup key theo job', type: 'toggle', hint: 'Tắt để thấy tin trùng tới tay khách' },
  ],
  defaults: { strategy: 'skip', count: 12000, crash: true, idem: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'API-1' },
    { tone: 'net', label: 'API-2' },
    { tone: 'dns', label: 'API-3 / cách sửa đang chọn' },
    { tone: 'ok', label: 'Done, đúng một lần' },
    { tone: 'danger', label: 'Gửi trùng, chết' },
    { tone: 'hw', label: 'Redis lock, job kẹt' },
    { tone: 'kernel', label: 'Postgres, chờ thử lại' },
  ],
};

export default lesson;
