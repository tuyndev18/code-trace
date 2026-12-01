import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Label, Packet, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Node = 'w1' | 'w2' | 'redis' | 'store';

interface Wk {
  state: string;
  tone: Tone;
  owner: string;
  token: number | null;
}

interface Seg {
  lane: number;
  from: number;
  to: number;
  tone: Tone;
  text: string;
}

interface Mark {
  lane: number;
  t: number;
  text: string;
  tone: Tone;
}

interface S {
  t: number;
  w: Wk[];
  lock: { owner: string | null; exp: number | null };
  fence: number;
  store: { text: string; tone: Tone; fence: number };
  mails: number;
  segs: Seg[];
  marks: Mark[];
  msgs: { key: string; from: Node; to: Node; text: string; tone: Tone }[];
}

const TTL = 10;

const WORKER: CodeFile['variants'] = {
  go: {
    file: 'worker.go',
    source: `// worker.go: chạy trên cả 2 máy, cron "0 0 1 * *" (go-redis)
const lockKey, ttl = "lock:send-invoices", 10 * time.Second «lock»

func RunJob(ctx context.Context) error {
	owner := uuid.NewString() // định danh lần giữ khoá này
	for i := 0; i < 4; i++ {
		ok, err := rdb.SetNX(ctx, lockKey, owner, ttl).Result() // SET NX PX «acquire»
		if err == nil && ok {
			return doJob(ctx, owner) «dojob»
		}
		if db.IsDone(ctx, "invoices", month()) { // máy kia đã làm xong «isdone»
			return nil
		}
		time.Sleep(5 * time.Second) // máy kia có thể đã chết «sleep»
	}
	return nil
}

func doJob(ctx context.Context, owner string) error {
	token, err := rdb.Eval(ctx, "if redis.call('GET',KEYS[1]) ~= ARGV[1] then return -1 end; return redis.call('INCR',KEYS[2])", []string{lockKey, "fence:send-invoices"}, owner).Int64() // kiểm tra chủ khoá + cấp token nguyên tử «incr»
	if err != nil || token < 0 { return fmt.Errorf("không cấp được token: khoá đã mất hoặc Redis lỗi") }
	defer releaseLua.Run(ctx, rdb, []string{lockKey}, owner) // chỉ xoá nếu khoá còn là của mình «release»
	if db.IsDone(ctx, "invoices", month()) { «check»
		return nil
	}
	batch := db.Query(ctx, "SELECT * FROM invoices WHERE sent = false") «select»
	pdfs := renderAll(batch) // nặng: pause (GC, VM bị dừng…) có thể xảy ra ở đây «render»
	if err := storage.Write(ctx, "invoices/2024-06", pdfs, token); err != nil { «write»
		return err
	}
	mailer.SendAll(ctx, pdfs) «mail»
	return db.MarkDone(ctx, "invoices", month()) «done»
}
`,
  },
  node: {
    file: 'worker.ts',
    source: `// worker.ts: chạy trên cả 2 máy, cron "0 0 1 * *" (ioredis)
const LOCK = "lock:send-invoices", TTL_MS = 10_000; «lock»

export async function runJob() {
  const owner = randomUUID();                         // định danh lần giữ khoá này
  for (let i = 0; i < 4; i++) {
    const ok = await redis.set(LOCK, owner, "PX", TTL_MS, "NX"); «acquire»
    if (ok) return doJob(owner); «dojob»
    if (await db.isDone("invoices", month())) return; // máy kia đã làm xong «isdone»
    await sleep(5000);                                 // máy kia có thể đã chết «sleep»
  }
}

async function doJob(owner: string) {
  const token = await redis.eval("if redis.call('GET',KEYS[1]) ~= ARGV[1] then return -1 end; return redis.call('INCR',KEYS[2])", 2, LOCK, "fence:send-invoices", owner) as number; // nguyên tử «incr»
  if (token < 0) throw new Error("lease expired before token allocation");
  try {
    if (await db.isDone("invoices", month())) return; «check»
    const { rows: batch } = await db.query("SELECT * FROM invoices WHERE sent = false"); «select»
    const pdfs = await renderAll(batch);      // nặng: GC pause có thể xảy ra ở đây «render»
    await storage.write("invoices/2024-06", pdfs, { fence: token }); «write»
    await mailer.sendAll(pdfs); «mail»
    await db.markDone("invoices", month()); «done»
  } finally {
    await redis.eval(RELEASE_LUA, 1, LOCK, owner); // chỉ xoá nếu khoá còn là của mình «release»
  }
}
`,
  },
  java: {
    file: 'InvoiceJob.java',
    source: `// InvoiceJob.java: chạy trên cả 2 máy (Spring Boot + Spring Data Redis)
@Component
@RequiredArgsConstructor
class InvoiceJob {
  static final String LOCK = "lock:send-invoices"; static final Duration TTL = Duration.ofSeconds(10); «lock»
  private final StringRedisTemplate redis;
  private final RedisScript<Long> releaseLua; // release.lua
  private final InvoiceDb db; private final Storage storage; private final Mailer mailer;

  @Scheduled(cron = "0 0 0 1 * *")
  void runJob() throws InterruptedException {
    String owner = UUID.randomUUID().toString(); // định danh lần giữ khoá này
    for (int i = 0; i < 4; i++) {
      Boolean ok = redis.opsForValue().setIfAbsent(LOCK, owner, TTL); // SET NX PX «acquire»
      if (Boolean.TRUE.equals(ok)) { doJob(owner); return; } «dojob»
      if (db.isDone("invoices", month())) return; // máy kia đã làm xong «isdone»
      Thread.sleep(5000); // máy kia có thể đã chết «sleep»
    }
  }

  void doJob(String owner) {
    Long token = redis.execute(new DefaultRedisScript<>("if redis.call('GET',KEYS[1]) ~= ARGV[1] then return -1 end; return redis.call('INCR',KEYS[2])", Long.class), List.of(LOCK, "fence:send-invoices"), owner); // nguyên tử «incr»
    if (token == null || token < 0) throw new IllegalStateException("lease expired before token allocation");
    try {
      if (db.isDone("invoices", month())) return; «check»
      List<Invoice> batch = db.query("SELECT * FROM invoices WHERE sent = false"); «select»
      List<byte[]> pdfs = renderAll(batch); // nặng: GC pause có thể xảy ra ở đây «render»
      storage.write("invoices/2024-06", pdfs, token); «write»
      mailer.sendAll(pdfs); «mail»
      db.markDone("invoices", month()); «done»
    } finally {
      redis.execute(releaseLua, List.of(LOCK), owner); // chỉ xoá nếu khoá còn là của mình «release»
    }
  }
}
`,
  },
  csharp: {
    file: 'InvoiceJob.cs',
    source: `// InvoiceJob.cs: chạy trên cả 2 máy, cron "0 0 1 * *" (StackExchange.Redis)
public class InvoiceJob(IDatabase redis, InvoiceDb db, Storage storage, Mailer mailer)
{
    const string Lock = "lock:send-invoices"; static readonly TimeSpan Ttl = TimeSpan.FromSeconds(10); «lock»

    public async Task RunJob()
    {
        var owner = Guid.NewGuid().ToString(); // định danh lần giữ khoá này
        for (var i = 0; i < 4; i++)
        {
            var ok = await redis.StringSetAsync(Lock, owner, Ttl, When.NotExists); // SET NX PX «acquire»
            if (ok) { await DoJob(owner); return; } «dojob»
            if (await db.IsDone("invoices", Month())) return; // máy kia đã làm xong «isdone»
            await Task.Delay(5000); // máy kia có thể đã chết «sleep»
        }
    }

    async Task DoJob(string owner)
    {
        var token = (long)await redis.ScriptEvaluateAsync("if redis.call('GET',KEYS[1]) ~= ARGV[1] then return -1 end; return redis.call('INCR',KEYS[2])", [Lock, "fence:send-invoices"], [owner]); // nguyên tử «incr»
        if (token < 0) throw new InvalidOperationException("lease expired before token allocation");
        try
        {
            if (await db.IsDone("invoices", Month())) return; «check»
            var batch = await db.Query("SELECT * FROM invoices WHERE sent = false"); «select»
            var pdfs = await RenderAll(batch); // nặng: GC pause có thể xảy ra ở đây «render»
            await storage.Write("invoices/2024-06", pdfs, fence: token); «write»
            await mailer.SendAll(pdfs); «mail»
            await db.MarkDone("invoices", Month()); «done»
        }
        finally
        {
            await redis.ScriptEvaluateAsync(ReleaseLua, [Lock], [owner]); // chỉ xoá nếu khoá còn là của mình «release»
        }
    }
}
`,
  },
  rust: {
    file: 'worker.rs',
    source: `// worker.rs: chạy trên cả 2 máy, cron "0 0 1 * *" (redis-rs + tokio)
const LOCK: &str = "lock:send-invoices"; const TTL_MS: u64 = 10_000; «lock»

async fn run_job(rdb: &mut MultiplexedConnection, db: &Db) -> anyhow::Result<()> {
    let owner = Uuid::new_v4().to_string(); // định danh lần giữ khoá này
    for _ in 0..4 {
        let ok: Option<String> = redis::cmd("SET").arg(LOCK).arg(&owner) «acquire»
            .arg("NX").arg("PX").arg(TTL_MS).query_async(rdb).await?; «acquire»
        if ok.is_some() { return do_job(rdb, db, &owner).await; } «dojob»
        if db.is_done("invoices", month()).await? { return Ok(()); } // máy kia đã làm xong «isdone»
        tokio::time::sleep(Duration::from_secs(5)).await; // máy kia có thể đã chết «sleep»
    }
    Ok(())
}

async fn do_job(rdb: &mut MultiplexedConnection, db: &Db, owner: &str) -> anyhow::Result<()> {
    let token: i64 = Script::new("if redis.call('GET',KEYS[1]) ~= ARGV[1] then return -1 end; return redis.call('INCR',KEYS[2])").key(LOCK).key("fence:send-invoices").arg(owner).invoke_async(rdb).await?; // nguyên tử «incr»
    if token < 0 { anyhow::bail!("lease expired before token allocation"); }
    let res: anyhow::Result<()> = async {
        if db.is_done("invoices", month()).await? { return Ok(()); } «check»
        let batch = db.query("SELECT * FROM invoices WHERE sent = false").await?; «select»
        let pdfs = render_all(&batch).await; // nặng: pause (VM bị dừng, swap…) có thể xảy ra ở đây «render»
        storage::write("invoices/2024-06", &pdfs, token).await?; «write»
        mailer::send_all(&pdfs).await?; «mail»
        db.mark_done("invoices", month()).await «done»
    }.await;
    // không có finally: luôn nhả khoá sau khối trên, kể cả khi lỗi
    let _: i32 = Script::new(RELEASE_LUA).key(LOCK).arg(owner).invoke_async(rdb).await?; «release»
    res
}
`,
  },
};

const RELEASE = `-- release.lua: compare-and-delete, Redis chạy cả script nguyên khối
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
else
  return 0   -- khoá đã hết hạn và thuộc người khác: không đụng vào
end

-- SAI: DEL lock:send-invoices      (xoá luôn khoá của người khác)
-- SAI: if GET == me then DEL       (2 lệnh rời, khoá có thể đổi chủ ở giữa)
`;

const STORAGE: CodeFile['variants'] = {
  go: {
    file: 'storage.go',
    source: `// storage.go: dịch vụ lưu trữ tự kiểm tra fencing token (pgx)
func Write(ctx context.Context, key string, data []byte, fence int64) error {
	if !CheckFence { // không kiểm tra: ai ghi sau thắng «nocheck»
		return put(ctx, key, data) «nocheck»
	}
	tag, err := pool.Exec(ctx, «update»
		"UPDATE objects SET data = $1, fence = $2 WHERE key = $3 AND fence < $2", «update»
		data, fence, key) «update»
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 { «stale»
		return fmt.Errorf("stale fencing token %d", fence) «stale»
	}
	return nil
}
`,
  },
  node: {
    file: 'storage.ts',
    source: `// storage.ts: dịch vụ lưu trữ tự kiểm tra fencing token (pg)
export async function write(key: string, data: Buffer, opts: { fence: number }) {
  if (!CHECK_FENCE) return put(key, data);          // không kiểm tra: ai ghi sau thắng «nocheck»
  const r = await db.query( «update»
    "UPDATE objects SET data = $1, fence = $2 WHERE key = $3 AND fence < $2", «update»
    [data, opts.fence, key]); «update»
  if (r.rowCount === 0) throw new Error("stale fencing token " + opts.fence); «stale»
}
`,
  },
  java: {
    file: 'Storage.java',
    source: `// Storage.java: dịch vụ lưu trữ tự kiểm tra fencing token (JdbcTemplate)
@Service
@RequiredArgsConstructor
class Storage {
  static final boolean CHECK_FENCE = true;
  private final JdbcTemplate jdbc;

  void write(String key, byte[] data, long fence) {
    if (!CHECK_FENCE) { put(key, data); return; } // không kiểm tra: ai ghi sau thắng «nocheck»
    int n = jdbc.update( «update»
        "UPDATE objects SET data = ?, fence = ? WHERE key = ? AND fence < ?", «update»
        data, fence, key, fence); «update»
    if (n == 0) throw new IllegalStateException("stale fencing token " + fence); «stale»
  }
}
`,
  },
  csharp: {
    file: 'Storage.cs',
    source: `// Storage.cs: dịch vụ lưu trữ tự kiểm tra fencing token (Npgsql/Dapper)
public class Storage(NpgsqlDataSource db)
{
    static readonly bool CheckFence = true;

    public async Task Write(string key, byte[] data, long fence)
    {
        if (!CheckFence) { await Put(key, data); return; } // không kiểm tra: ai ghi sau thắng «nocheck»
        await using var conn = await db.OpenConnectionAsync();
        var n = await conn.ExecuteAsync( «update»
            "UPDATE objects SET data = @data, fence = @fence WHERE key = @key AND fence < @fence", «update»
            new { data, fence, key }); «update»
        if (n == 0) throw new InvalidOperationException($"stale fencing token {fence}"); «stale»
    }
}
`,
  },
  rust: {
    file: 'storage.rs',
    source: `// storage.rs: dịch vụ lưu trữ tự kiểm tra fencing token (sqlx)
pub async fn write(db: &PgPool, key: &str, data: &[u8], fence: i64) -> anyhow::Result<()> {
    if !CHECK_FENCE { return put(db, key, data).await; } // không kiểm tra: ai ghi sau thắng «nocheck»
    let r = sqlx::query( «update»
        "UPDATE objects SET data = $1, fence = $2 WHERE key = $3 AND fence < $2") «update»
        .bind(data).bind(fence).bind(key).execute(db).await?; «update»
    if r.rows_affected() == 0 { anyhow::bail!("stale fencing token {fence}"); } «stale»
    Ok(())
}
`,
  },
};

function build(inputs: Record<string, unknown>) {
  const gc = inputs.gc !== false;
  const fencing = inputs.fencing === true;

  const r = recorder<S>({
    t: 0,
    w: [
      { state: 'chờ cron', tone: 'muted', owner: 'uuid-a1', token: null },
      { state: 'chờ cron', tone: 'muted', owner: 'uuid-b7', token: null },
    ],
    lock: { owner: null, exp: null },
    fence: 32,
    store: { text: '(tháng 6 chưa có)', tone: 'muted', fence: 0 },
    mails: 0,
    segs: [],
    marks: [],
    msgs: [],
  });
  const s = r.state;
  const seg = (lane: number, from: number, to: number, tone: Tone, text: string) => s.segs.push({ lane, from, to, tone, text });
  const extend = (lane: number, to: number) => {
    const g = [...s.segs].reverse().find((x) => x.lane === lane);
    if (g) g.to = to;
  };
  const mark = (lane: number, t: number, text: string, tone: Tone) => s.marks.push({ lane, t, text, tone });
  const W1 = 0;
  const W2 = 1;
  const LOCKL = 2;
  const STOREL = 3;

  r.step({
    title: 'Hai worker cùng chạy một cron job',
    note: (
      <>
        <p>
          Job "gửi hoá đơn tháng" chạy lúc 00:00 ngày 1. Để chịu lỗi, ta deploy <b>2 instance</b> (W1, W2), cron trên cả hai cùng bắn. Job chỉ
          được chạy <b>một lần</b>: chạy hai lần là khách nhận hai email, file hoá đơn bị ghi đè lẫn nhau.
        </p>
        <p>
          Giải pháp quen thuộc: một <b>distributed lock</b> trên Redis. Ai đặt được khoá thì chạy, người kia bỏ qua. Khoá có <b>TTL {TTL} giây</b>{' '}
          để nếu người giữ khoá chết, khoá tự nhả. Mô phỏng: GC pause <b>{gc ? 'bật' : 'tắt'}</b>, fencing token <b>{fencing ? 'bật' : 'tắt'}</b>.
        </p>
      </>
    ),
    code: 'worker:@lock',
    log: log.app('cron 00:00 → W1, W2: runJob()'),
  });

  r.step(
    {
      title: 't=0: W1 đặt khoá: SET NX PX 10000 → OK',
      note: (
        <>
          <p>
            <code>SET lock:send-invoices uuid-a1 NX PX 10000</code>: <b>NX</b> chỉ đặt nếu khoá chưa tồn tại, <b>PX</b> tự xoá sau 10 000 ms. Cả
            hai làm trong <b>một lệnh nguyên tử</b>. (Cách cũ <code>SETNX</code> rồi <code>EXPIRE</code> là hai lệnh: crash ở giữa là khoá
            không bao giờ hết hạn.)
          </p>
          <p>
            Giá trị của khoá là <code>uuid-a1</code>, một chuỗi ngẫu nhiên riêng cho lần giữ khoá này, để lúc nhả khoá biết khoá còn là của mình
            không. Sau đó Lua kiểm tra khoá vẫn thuộc W1 rồi <code>INCR</code> nguyên tử để cấp <b>fencing token</b> = 33. Nếu TTL đã hết
            trước bước cấp token thì W1 phải dừng; không được cấp token mới cho chủ khoá cũ.
          </p>
        </>
      ),
      code: 'worker:@acquire,@dojob,@incr',
      log: [log.net('W1 → redis: SET lock NX PX 10000 → OK'), log.app('W1: INCR fence → 33')],
    },
    () => {
      s.lock = { owner: 'W1', exp: TTL };
      s.fence = 33;
      s.w[W1] = { ...s.w[W1], state: 'giữ khoá', tone: 'app', token: 33 };
      s.msgs = [{ key: 'set1', from: 'w1', to: 'redis', text: 'SET NX → OK', tone: 'ok' }];
      seg(LOCKL, 0, TTL, 'app', 'W1 (TTL 10s)');
      seg(W1, 0, 1, 'app', 'chạy');
    },
  );

  r.step(
    {
      title: 't=0: W2 đặt khoá → nil, chờ 5 giây rồi xem lại',
      note: (
        <p>
          Khoá đã tồn tại nên <code>SET … NX</code> trả <code>nil</code>. W2 hỏi DB "job tháng này xong chưa?" → chưa (W1 mới bắt đầu). W2 không
          bỏ đi hẳn: nếu W1 chết, phải có người làm thay. Nó ngủ 5 giây rồi thử lại.
        </p>
      ),
      code: 'worker:@acquire,@isdone,@sleep',
      log: log.net('W2 → redis: SET lock NX → nil · isDone=false · sleep 5s'),
    },
    () => {
      s.w[W2] = { ...s.w[W2], state: 'chờ (ngủ 5s)', tone: 'muted' };
      s.msgs = [{ key: 'set2', from: 'w2', to: 'redis', text: 'SET NX → nil', tone: 'danger' }];
      mark(W2, 0, 'nil', 'danger');
      seg(W2, 0, 5, 'muted', '');
    },
  );

  r.step(
    {
      title: 't=1: W1 đọc danh sách hoá đơn',
      note: (
        <p>
          W1 kiểm tra <code>isDone</code> (chưa), rồi lấy 1 200 hoá đơn chưa gửi. Bước kế tiếp là render PDF: nặng, tạo nhiều object, heap tăng
          nhanh.
        </p>
      ),
      code: 'worker:@check,@select',
      log: log.app('W1: SELECT invoices → 1200 rows'),
    },
    () => {
      s.t = 1;
      s.msgs = [];
      s.w[W1] = { ...s.w[W1], state: 'đang chạy job', tone: 'app' };
      extend(W1, 2);
    },
  );

  if (gc) {
    r.step(
      {
        title: 't=2: W1 bị GC pause (stop-the-world)',
        note: (
          <>
            <p>
              Render PDF làm heap đầy, JVM/V8 chạy full GC <b>stop-the-world</b>: mọi thread của W1 đứng im. Với heap vài chục GB, một lần pause
              10–20 giây không hiếm. Nguyên nhân khác cho cùng hiện tượng: máy ảo bị host tạm dừng để migrate, tiến trình bị swap, <code>SIGSTOP</code>,
              hay một lời gọi mạng treo lâu.
            </p>
            <p>
              Điểm mấu chốt: W1 <b>không biết</b> mình đã dừng. Từ góc nhìn của code, dòng tiếp theo chạy ngay sau dòng trước.
            </p>
          </>
        ),
        code: 'worker:@render',
        log: log.warn('W1: GC pause (stop-the-world)…'),
      },
      () => {
        s.t = 2;
        s.w[W1] = { ...s.w[W1], state: '⏸ GC pause', tone: 'danger' };
        seg(W1, 2, 2.2, 'danger', 'GC pause ⏸');
      },
    );
  } else {
    r.step(
      {
        title: 't=2–5: W1 render PDF',
        note: (
          <p>
            W1 render 1 200 PDF trong khoảng 3 giây, vẫn trong TTL 10 giây. GC có chạy nhưng chỉ dừng vài mili-giây, không đáng kể. Đây là đường
            "bình thường" mà đa số lần chạy đi qua.
          </p>
        ),
        code: 'worker:@render',
        log: log.app('W1: render 1200 PDF'),
      },
      () => {
        s.t = 2;
        extend(W1, 5);
      },
    );
  }

  r.step(
    {
      title: 't=5: W2 thử lại → vẫn nil',
      note: (
        <p>
          Khoá còn {TTL - 5} giây TTL, vẫn là của W1. <code>isDone</code> vẫn false. W2 ngủ thêm 5 giây.{' '}
          {gc ? 'Lúc này W1 đang đứng im vì GC, nhưng từ bên ngoài không ai phân biệt được "đang chạy chậm" và "đang bị dừng".' : ''}
        </p>
      ),
      code: 'worker:@acquire,@dojob,@isdone,@sleep',
      log: log.net('W2 → redis: SET lock NX → nil · sleep 5s'),
    },
    () => {
      s.t = 5;
      s.lock.exp = TTL - 5;
      s.msgs = [{ key: 'set3', from: 'w2', to: 'redis', text: 'SET NX → nil', tone: 'danger' }];
      mark(W2, 5, 'nil', 'danger');
      seg(W2, 5, 10, 'muted', '');
      if (gc) extend(W1, 5);
    },
  );

  if (!gc) {
    r.step(
      {
        title: `t=5: W1 ghi file hoá đơn (token 33)${fencing ? ', storage nhận' : ''}`,
        note: (
          <p>
            W1 ghi <code>invoices/2024-06</code> kèm <code>fence: 33</code>. {fencing ? 'Storage thấy 33 > 0 (token cuối cùng đã thấy), chấp nhận và nhớ lastFence = 33.' : 'Storage ghi luôn, không kiểm tra gì.'}{' '}
            Sau đó gửi 1 200 email và đánh dấu job xong.
          </p>
        ),
        code: 'worker:@write,@mail,@done',
        log: [log.app('W1 → storage: write (fence 33) → OK'), log.app('W1: gửi 1200 email · markDone')],
      },
      () => {
        s.msgs = [{ key: 'wr1', from: 'w1', to: 'store', text: 'write fence=33', tone: 'app' }];
        s.store = { text: 'bản của W1 (1200 hoá đơn)', tone: 'ok', fence: fencing ? 33 : 0 };
        s.mails = 1200;
        mark(STOREL, 5, 'W1 ✓', 'ok');
        extend(W1, 6);
      },
    );
    r.step(
      {
        title: 't=6: W1 nhả khoá bằng compare-and-delete',
        note: (
          <>
            <p>
              Trong khối dọn dẹp (<code>finally</code>; Go: <code>defer</code>), W1 chạy script Lua: nếu giá trị khoá đúng là <code>uuid-a1</code> thì mới <code>DEL</code>. Đúng là của
              nó, nên khoá bị xoá. Redis chạy cả script nguyên khối, không lệnh nào xen vào giữa GET và DEL.
            </p>
            <p className="muted">Vì sao không DEL thẳng? Bật GC pause trong Inputs để thấy lúc khoá đã đổi chủ.</p>
          </>
        ),
        code: 'release.lua:2-3',
        log: log.ok('W1 → redis: EVAL release (uuid-a1) → 1'),
      },
      () => {
        s.t = 6;
        s.lock = { owner: null, exp: null };
        s.w[W1] = { ...s.w[W1], state: 'xong ✓', tone: 'ok' };
        s.msgs = [{ key: 'rel1', from: 'w1', to: 'redis', text: 'EVAL release → 1', tone: 'ok' }];
        const g = s.segs.find((x) => x.lane === LOCKL);
        if (g) g.to = 6;
      },
    );
    r.step(
      {
        title: 't=10: W2 lấy được khoá, thấy job đã xong, bỏ qua',
        note: (
          <p>
            Khoá trống, W2 đặt được khoá (token 34) nhưng kiểm tra <code>isDone</code> ngay sau đó: tháng này đã làm. W2 nhả khoá và kết thúc.
            Mọi thứ đúng: job chạy đúng một lần, 1 200 email.
          </p>
        ),
        code: 'worker:@acquire,@incr,@check',
        log: log.ok('W2: SET NX → OK · isDone=true → release, skip'),
      },
      () => {
        s.t = 10;
        s.fence = 34;
        s.w[W2] = { ...s.w[W2], state: 'job đã xong, bỏ qua', tone: 'ok', token: 34 };
        s.msgs = [{ key: 'set4', from: 'w2', to: 'redis', text: 'SET NX → OK', tone: 'ok' }];
        mark(W2, 10, 'OK→skip', 'ok');
        seg(LOCKL, 10, 10.5, 'net', 'W2');
      },
    );
    r.step(
      {
        title: 'Vì sao khoá cần TTL?',
        note: (
          <p>
            Nếu W1 bị kill (OOM, deploy, mất điện) khi đang giữ khoá mà khoá không có TTL, khoá nằm đó mãi mãi và không ai chạy được job nữa. TTL
            là cách để hệ thống tự "tịch thu" khoá của tiến trình đã chết. Nhưng TTL dựa trên <b>thời gian</b>, mà một tiến trình còn sống vẫn có
            thể bị dừng lâu hơn TTL. Khi đó Redis tưởng nó đã chết.
          </p>
        ),
        code: 'worker:@acquire',
        log: log.app('TTL: chống khoá kẹt khi người giữ chết'),
      },
      (st) => {
        st.msgs = [];
      },
    );
    r.step(
      {
        title: 'Gia hạn khoá (watchdog) có cứu được không?',
        note: (
          <p>
            Thư viện như Redisson có <b>watchdog</b>: một thread nền cứ mỗi TTL/3 lại gia hạn khoá khi tiến trình còn sống. Nó giải quyết job
            chạy lâu hơn TTL. Nhưng khi GC pause stop-the-world, chính thread watchdog cũng bị dừng, nên khoá vẫn hết hạn. Gia hạn giảm xác suất,
            không loại bỏ được vấn đề.
          </p>
        ),
        log: log.app('watchdog: gia hạn mỗi TTL/3, nhưng cũng bị GC dừng'),
      },
    );
  } else {
    /* ---------- GC pause: khoá hết hạn ---------- */
    r.step(
      {
        title: 't=10: TTL hết, Redis xoá khoá. W1 vẫn đang dừng',
        note: (
          <>
            <p>
              Đủ 10 giây. Redis không biết W1 đang GC hay đã chết; nó chỉ biết TTL đã hết và xoá khoá. Từ giờ, <b>W1 không còn giữ khoá</b>, nhưng
              W1 không hề biết điều đó.
            </p>
          </>
        ),
        log: log.warn('redis: lock:send-invoices expired'),
      },
      () => {
        s.t = 10;
        s.lock = { owner: null, exp: null };
        s.msgs = [];
        extend(W1, 10);
      },
    );
    r.step(
      {
        title: 't=10: W2 đặt khoá → OK, token 34',
        note: (
          <p>
            W2 thử lại đúng lúc: khoá trống, <code>SET NX</code> thành công với <code>uuid-b7</code>. <code>INCR</code> trả <b>34</b>. DB nói job
            chưa xong (W1 chưa ghi gì), nên W2 hợp lý kết luận W1 đã chết và chạy thay. Giờ có <b>hai</b> tiến trình cùng tin mình đang giữ khoá.
          </p>
        ),
        code: 'worker:@acquire,@dojob,@incr,@check',
        log: [log.net('W2 → redis: SET lock NX PX 10000 → OK'), log.app('W2: INCR fence → 34')],
      },
      () => {
        s.lock = { owner: 'W2', exp: TTL };
        s.fence = 34;
        s.w[W2] = { ...s.w[W2], state: 'giữ khoá, chạy job', tone: 'net', token: 34 };
        s.msgs = [{ key: 'set4', from: 'w2', to: 'redis', text: 'SET NX → OK', tone: 'ok' }];
        mark(W2, 10, 'OK', 'ok');
        seg(LOCKL, 10, 13, 'net', 'W2');
        seg(W2, 10, 11, 'net', '');
      },
    );
    r.step(
      {
        title: `t=11: W2 ghi file hoá đơn (token 34) và gửi email`,
        note: (
          <p>
            W2 làm trọn job: ghi <code>invoices/2024-06</code> kèm <code>fence: 34</code>
            {fencing ? ', storage ghi nhớ lastFence = 34' : ''}, gửi 1 200 email, <code>markDone</code>. Tính tới đây kết quả vẫn đúng.
          </p>
        ),
        code: 'worker:@write,@mail,@done',
        log: [log.app('W2 → storage: write (fence 34) → OK'), log.app('W2: gửi 1200 email · markDone')],
      },
      () => {
        s.t = 11;
        s.msgs = [{ key: 'wr2', from: 'w2', to: 'store', text: 'write fence=34', tone: 'net' }];
        s.store = { text: 'bản của W2 (1200 hoá đơn)', tone: 'ok', fence: fencing ? 34 : 0 };
        s.mails = 1200;
        mark(STOREL, 11, 'W2 ✓', 'ok');
        extend(W2, 13);
      },
    );
    r.step(
      {
        title: 't=13: W2 xong, nhả khoá của chính nó',
        note: (
          <p>
            W2 chạy script release với <code>uuid-b7</code>: khoá đúng của nó, bị xoá. W2 kết thúc sạch sẽ.
          </p>
        ),
        code: 'release.lua:2-3',
        log: log.ok('W2 → redis: EVAL release (uuid-b7) → 1'),
      },
      () => {
        s.t = 13;
        s.lock = { owner: null, exp: null };
        s.w[W2] = { ...s.w[W2], state: 'xong ✓', tone: 'ok' };
        s.msgs = [{ key: 'rel2', from: 'w2', to: 'redis', text: 'EVAL release → 1', tone: 'ok' }];
      },
    );
    r.step(
      {
        title: 't=15: W1 tỉnh dậy, chạy tiếp như chưa có gì',
        note: (
          <p>
            GC xong sau 13 giây. W1 tiếp tục ngay dòng sau lệnh render PDF, trong tay vẫn là token 33 và niềm tin rằng mình đang giữ khoá.
            Nó không kiểm tra lại <code>isDone</code> (đã kiểm tra ở t=1). Bước tiếp theo: ghi file.
          </p>
        ),
        code: 'worker:@render,@write',
        log: log.warn('W1: GC pause kết thúc (13s), tiếp tục với token 33'),
      },
      () => {
        s.t = 15;
        s.msgs = [];
        s.w[W1] = { ...s.w[W1], state: 'tỉnh dậy, tưởng còn khoá', tone: 'kernel' };
        extend(W1, 15);
        seg(W1, 15, 16, 'kernel', 'chạy tiếp');
      },
    );
    if (fencing) {
      r.step(
        {
          title: 't=15: W1 ghi với token 33 → storage từ chối',
          note: (
            <>
              <p>
                Storage đã thấy token 34. Câu lệnh <code>UPDATE … WHERE fence &lt; 33</code> không khớp dòng nào, ném lỗi{' '}
                <code>stale fencing token 33</code>. Lần ghi muộn bị chặn ở chính nơi dữ liệu được lưu, nên W1 không gửi email nào. Dữ liệu an
                toàn.
              </p>
              <p>
                Đây là ý tưởng của <b>fencing token</b>: không tin tiến trình biết mình còn giữ khoá hay không, mà để <b>tài nguyên được bảo vệ</b>{' '}
                tự từ chối mọi token nhỏ hơn token lớn nhất nó từng thấy.
              </p>
            </>
          ),
          code: 'storage:@update,@stale',
          log: [log.net('W1 → storage: write (fence 33)'), log.ok('storage: 33 < 34 → reject (stale token)')],
        },
        () => {
          s.msgs = [{ key: 'wr3', from: 'w1', to: 'store', text: 'write fence=33 ✗', tone: 'danger' }];
          s.w[W1] = { ...s.w[W1], state: 'lỗi: token cũ, dừng', tone: 'danger' };
          mark(STOREL, 15, 'W1 (33) bị chặn', 'ok');
        },
      );
    } else {
      r.step(
        {
          title: 't=15: W1 ghi đè file và gửi email lần 2: hỏng dữ liệu',
          note: (
            <>
              <p>
                Storage không kiểm tra gì nên nhận bản của W1, <b>ghi đè</b> bản W2 vừa ghi. W1 tiếp tục gửi thêm 1 200 email: khách nhận hai hoá
                đơn. Nếu đây là trừ tiền hay cập nhật số dư, ta đã mất tiền thật.
              </p>
              <p>
                Không có dòng code nào sai rõ ràng, khoá Redis cũng hoạt động đúng mô tả. Lỗi nằm ở giả định: "đang giữ khoá" là thông tin có thể
                đã <b>hết hạn</b> ngay lúc ta dùng nó.
              </p>
            </>
          ),
          code: 'storage:@nocheck',
          log: [log.warn('W1 → storage: write (fence 33) → OK (ghi đè W2!)'), log.warn('W1: gửi thêm 1200 email (trùng)')],
        },
        () => {
          s.msgs = [{ key: 'wr3', from: 'w1', to: 'store', text: 'write (ghi đè)', tone: 'danger' }];
          s.store = { text: 'bị W1 ghi đè!', tone: 'danger', fence: 0 };
          s.mails = 2400;
          mark(STOREL, 15, 'W1 ghi đè', 'danger');
        },
      );
    }
    r.step(
      {
        title: 't=16: W1 nhả khoá: compare-and-delete không xoá gì',
        note: (
          <>
            <p>
              W1 chạy khối dọn dẹp (<code>finally</code>/<code>defer</code>), nhả khoá với <code>uuid-a1</code>. Script thấy khoá không còn là của nó (hoặc không còn tồn tại) nên
              trả 0, không đụng vào.
            </p>
            <p>
              Nếu W1 dùng <code>DEL</code> thẳng và W2 còn đang chạy (khoá của W2 vẫn sống), W1 sẽ xoá <b>khoá của W2</b>. Một worker thứ ba có thể
              lấy khoá và chạy song song với W2. Còn <code>GET</code> rồi <code>DEL</code> bằng hai lệnh rời cũng sai: khoá có thể đổi chủ giữa hai
              lệnh. Phải là một script Lua chạy nguyên khối.
            </p>
          </>
        ),
        code: 'release.lua:2,4-5,8-9',
        log: log.ok('W1 → redis: EVAL release (uuid-a1) → 0 (không phải của mình)'),
      },
      () => {
        s.t = 16;
        s.msgs = [{ key: 'rel3', from: 'w1', to: 'redis', text: 'EVAL release → 0', tone: 'kernel' }];
        s.w[W1] = { ...s.w[W1], state: fencing ? 'kết thúc (bị chặn)' : 'kết thúc', tone: fencing ? 'kernel' : 'danger' };
        extend(W1, 16);
      },
    );
    r.step(
      {
        title: 'Kiểm tra lại khoá trước khi ghi cũng không đủ',
        note: (
          <p>
            Ý tưởng tự nhiên: ngay trước lệnh ghi storage, gọi <code>GET lock</code> xem còn là của mình không. Nhưng GC pause có thể xảy
            ra <b>giữa</b> lúc kiểm tra và lúc ghi (check-then-act), hoặc gói tin ghi bị kẹt trong mạng vài giây rồi mới tới. Bất cứ kiểm tra nào
            nằm ở phía client đều có thể lỗi thời. Chỉ phía lưu trữ, lúc thực sự ghi, mới so được token một cách an toàn.
          </p>
        ),
        code: 'worker:@render,@write',
        log: log.app('check-then-act: vẫn có khoảng hở giữa kiểm tra và ghi'),
      },
      (st) => {
        st.msgs = [];
      },
    );
  }

  r.step(
    {
      title: 'Fencing token lấy từ đâu?',
      note: (
        <>
          <p>
            Token phải <b>tăng dần</b> và gắn chặt với mỗi lần cấp khoá. Code dùng Lua để kiểm tra owner và <code>INCR</code> nguyên tử:
            worker hết TTL không thể thức dậy rồi lấy token lớn hơn chủ mới. Ví dụ giả định một Redis không mất trạng thái; nếu dùng Redis
            Cluster thì hai key của script phải có cùng hash tag. Các hệ thống đồng thuận cho sẵn: <b>etcd</b> có <code>revision</code> của key khoá,{' '}
            <b>ZooKeeper</b> có <code>zxid</code> / số thứ tự của znode. Chúng cũng sống sót qua failover, còn Redis một node + replica bất đồng
            bộ có thể mất cả khoá lẫn bước tăng counter khi primary chết. Bài toán cần đúng qua failover nên lấy token từ hệ đồng thuận.
          </p>
          <p>
            Storage phải hỗ trợ kiểm tra token: một cột <code>fence</code> và câu <code>UPDATE … WHERE fence &lt; $token</code> là đủ với SQL. Nếu
            tài nguyên không kiểm tra được (API bên thứ ba, gửi email), hãy dùng thêm <a href="#/lesson/idempotency-key">idempotency key</a>.
          </p>
        </>
      ),
      code: 'worker:@incr',
      log: log.app('fencing: etcd revision / zk zxid / INCR'),
    },
    (st) => {
      st.msgs = [];
    },
  );

  const ok = !gc || fencing;
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Khoá phân tán có TTL chỉ là <b>gợi ý tốt</b>, không phải bảo đảm: tiến trình giữ khoá có thể bị dừng lâu hơn TTL mà không biết. Ba quy
            tắc: đặt khoá bằng <code>SET NX PX</code> một lệnh, nhả khoá bằng compare-and-delete, và nếu tính đúng đắn quan trọng thì dùng{' '}
            <b>fencing token</b> được kiểm tra ở nơi lưu dữ liệu.
          </p>
          <p>
            Lần chạy này: {ok ? 'dữ liệu đúng' : 'dữ liệu hỏng'}, {s.mails} email đã gửi. Thử bật/tắt <b>GC pause</b> và <b>fencing token</b>{' '}
            trong Inputs để xem bốn tổ hợp.
          </p>
        </>
      ),
      log: ok ? log.ok(`kết quả đúng · ${s.mails} email`) : log.warn(`dữ liệu hỏng · ${s.mails} email (trùng)`),
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const PT: Record<Node, [number, number]> = { w1: [150, 95], redis: [480, 95], w2: [810, 95], store: [480, 245] };
const LANES = ['W1', 'W2', 'khoá Redis', 'storage'];

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const fencing = inputs.fencing === true;
  const X0 = 110;
  const TW = 41;
  const Y0 = 360;
  const LH = 40;
  const tx = (t: number) => X0 + t * TW;
  const msgPos = (m: S['msgs'][number]): [number, number] => {
    const a = PT[m.from];
    const b = PT[m.to];
    if (m.to === 'redis' || m.from === 'redis') return [a[0] + (b[0] - a[0]) * 0.5, 62];
    return [a[0] + (b[0] - a[0]) * 0.5, a[1] + (b[1] - a[1]) * 0.5 + 13];
  };
  const wk = (i: number, x: number, name: string, tone: Tone) => {
    const w = s.w[i];
    return (
      <Box x={x} y={20} w={260} h={150} title={name} sub={`owner = ${w.owner}`} tone={tone} active={w.tone !== 'muted'} dim={w.tone === 'danger' && w.state.includes('GC')}>
        <Pill x={12} y={50} text={w.state} tone={w.tone} solid={w.tone !== 'muted'} />
        <Label x={12} y={102} size={13} mono>
          fencing token: {w.token ?? '-'}
        </Label>
        <Label x={12} y={126} size={12} tone="muted">
          {i === 0 ? 'heap lớn, render PDF nặng' : 'thử lại mỗi 5 giây'}
        </Label>
      </Box>
    );
  };
  return (
    <Stage label="Distributed lock với Redis">
      {wk(0, 20, 'Worker W1', 'app')}
      {wk(1, 680, 'Worker W2', 'net')}

      <Box x={350} y={20} w={260} h={150} title="Redis" sub="lock:send-invoices" tone="danger" active={!!s.lock.owner}>
        <Label x={12} y={66} size={14} mono>
          = {s.lock.owner ? (s.lock.owner === 'W1' ? 'uuid-a1 (W1)' : 'uuid-b7 (W2)') : '(trống)'}
        </Label>
        {s.lock.owner && s.lock.exp != null && (
          <g>
            <rect x={12} y={80} width={236} height={10} rx={5} style={{ fill: 'none', stroke: 'var(--line-2)' }} />
            <rect
              x={12}
              y={80}
              width={(236 * s.lock.exp) / TTL}
              height={10}
              rx={5}
              className={`tone-${s.lock.owner === 'W1' ? 'app' : 'net'}`}
              style={{ fill: 'var(--tone)', opacity: 0.8, transition: 'width var(--dur)' }}
            />
            <Label x={12} y={108} size={12} tone="muted">
              TTL còn {s.lock.exp}s
            </Label>
          </g>
        )}
        <Label x={12} y={136} size={13} mono>
          fence:send-invoices = {s.fence}
        </Label>
      </Box>

      <Box x={350} y={196} w={260} h={116} title="Storage" sub="invoices/2024-06" tone="hw" active={s.store.tone !== 'muted'}>
        <Label x={12} y={64} size={13} tone={s.store.tone}>
          {s.store.text}
        </Label>
        <Label x={12} y={86} size={12} mono tone={fencing ? 'ok' : 'muted'}>
          {fencing ? `kiểm tra fence · lastFence=${s.store.fence}` : 'không kiểm tra fence'}
        </Label>
        <Label x={12} y={106} size={12} tone={s.mails > 1200 ? 'danger' : 'muted'}>
          email đã gửi: {s.mails}
          {s.mails > 1200 ? ' (trùng!)' : ''}
        </Label>
      </Box>

      <Wire from={[280, 95]} to={[350, 95]} tone="app" active={s.msgs.some((m) => m.from === 'w1' && m.to === 'redis')} />
      <Wire from={[610, 95]} to={[680, 95]} tone="net" active={s.msgs.some((m) => m.from === 'w2' && m.to === 'redis')} />
      <Wire from={[150, 170]} to={[350, 254]} tone="app" active={s.msgs.some((m) => m.from === 'w1' && m.to === 'store')} />
      <Wire from={[810, 170]} to={[610, 254]} tone="net" active={s.msgs.some((m) => m.from === 'w2' && m.to === 'store')} />

      {/* Dòng thời gian */}
      <Label x={20} y={340} size={15} weight={700}>
        Dòng thời gian (giây)
      </Label>
      {LANES.map((name, i) => (
        <g key={name}>
          <Label x={X0 - 10} y={Y0 + i * LH + 20} size={13} anchor="end" tone="muted">
            {name}
          </Label>
          <line x1={X0} x2={tx(20)} y1={Y0 + i * LH + 15} y2={Y0 + i * LH + 15} style={{ stroke: 'var(--line)', strokeDasharray: '2 4' }} />
        </g>
      ))}
      {Array.from({ length: 11 }).map((_, k) => (
        <Label key={k} x={tx(k * 2)} y={Y0 + 4 * LH + 14} size={11} anchor="middle" mono tone="muted">
          {k * 2}
        </Label>
      ))}
      {s.segs.map((g, i) => {
        const w = Math.max(6, (g.to - g.from) * TW);
        const fits = w > g.text.length * 6.5 + 8;
        return (
          <g key={i} className={`tone-${g.tone}`}>
            <rect
              x={tx(g.from)}
              y={Y0 + g.lane * LH + 4}
              width={w}
              height={22}
              rx={5}
              style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.4, transition: 'width var(--dur)' }}
            />
            {fits && (
              <text x={tx(g.from) + 6} y={Y0 + g.lane * LH + 20} fontSize={12} className="label tone-text">
                {g.text}
              </text>
            )}
          </g>
        );
      })}
      {s.marks.map((m, i) => (
        <g key={`m${i}`}>
          <circle cx={tx(m.t)} cy={Y0 + m.lane * LH + 15} r={5} className={`tone-${m.tone}`} style={{ fill: 'var(--tone)' }} />
          <Label x={tx(m.t) + 9} y={Y0 + m.lane * LH + 20} size={12} tone={m.tone}>
            {m.text}
          </Label>
        </g>
      ))}
      <line
        x1={tx(s.t)}
        x2={tx(s.t)}
        y1={Y0 - 2}
        y2={Y0 + 4 * LH}
        className="tone-dns"
        style={{ stroke: 'var(--tone)', strokeWidth: 1.5, strokeDasharray: '4 3', transition: 'x1 var(--dur), x2 var(--dur)' }}
      />

      {s.msgs.map((m) => {
        const [x, y] = msgPos(m);
        return <Packet key={m.key} x={x} y={y} layers={[{ text: m.text, tone: m.tone }]} />;
      })}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần distributed lock?</h2>
      <p>
        Khi chạy nhiều instance của một service (để chịu lỗi, để scale), có những việc chỉ được làm <b>một lần</b> hoặc <b>một nơi tại một
        thời điểm</b>: cron job hằng ngày, xử lý một file upload, cập nhật một tài nguyên bên ngoài không có transaction. Mutex trong một tiến
        trình không giúp được vì các instance chạy trên máy khác nhau. Distributed lock là một mutex nằm ở dịch vụ chung (Redis, etcd, ZooKeeper,
        Postgres).
      </p>
      <p>
        Có hai mục đích khác nhau: <b>hiệu quả</b> (tránh làm trùng việc, trùng thì chỉ tốn tiền) và <b>đúng đắn</b> (trùng là hỏng dữ liệu).
        Với mục đích đầu, một khoá Redis đơn giản là đủ. Với mục đích sau, bạn cần fencing token hoặc hệ thống đồng thuận.
      </p>

      <h2>Cách làm đúng với Redis</h2>
      <pre>
        <code>{`# Đặt khoá: một lệnh, có giá trị ngẫu nhiên và TTL
SET lock:send-invoices 3f9c…a1 NX PX 10000

# Nhả khoá: compare-and-delete bằng Lua (nguyên khối)
EVAL "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) else return 0 end" 1 lock:send-invoices 3f9c…a1

# Xem ai đang giữ và TTL còn bao lâu
GET lock:send-invoices
PTTL lock:send-invoices`}</code>
      </pre>

      <h2>Vì sao khoá có TTL vẫn có thể bị hai bên cùng giữ?</h2>
      <ol>
        <li>Tiến trình A lấy khoá TTL 10 s.</li>
        <li>A bị dừng 15 s: GC stop-the-world, VM bị pause, swap, CPU throttle trong container, lời gọi mạng treo.</li>
        <li>Khoá hết hạn, B lấy khoá và làm việc.</li>
        <li>A chạy tiếp, vẫn tin mình giữ khoá, ghi đè kết quả của B.</li>
      </ol>
      <p>
        Thêm vào đó: Redis primary chết trước khi khoá kịp replicate sang replica, replica được đề bạt lên và không có khoá. Lại có hai người giữ.
        Thuật toán <b>Redlock</b> (khoá trên đa số 5 Redis độc lập) giảm rủi ro failover nhưng vẫn dựa vào thời gian, nên vẫn không chặn được
        trường hợp GC pause. Đây là trọng tâm của tranh luận nổi tiếng giữa Martin Kleppmann và tác giả Redis.
      </p>

      <h2>Fencing token</h2>
      <p>
        Mỗi lần cấp khoá đi kèm một số tăng dần. Mọi lần ghi vào tài nguyên được bảo vệ đều mang số đó, và tài nguyên từ chối số nhỏ hơn số lớn
        nhất nó đã thấy. Tiến trình "zombie" với token cũ không thể gây hại, dù nó tin gì về khoá.
      </p>
      <table>
        <thead>
          <tr>
            <th>Công cụ</th>
            <th>Token</th>
            <th>Ghi chú</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Redis (1 node)</td>
            <td>tự làm bằng INCR</td>
            <td>nhanh, mất khoá khi failover</td>
          </tr>
          <tr>
            <td>etcd</td>
            <td>revision của key</td>
            <td>Raft, lease + keepalive, <code>etcdctl lock</code></td>
          </tr>
          <tr>
            <td>ZooKeeper</td>
            <td>zxid / sequential znode</td>
            <td>ephemeral node tự xoá khi session mất</td>
          </tr>
          <tr>
            <td>Postgres</td>
            <td>cột version / fence</td>
            <td>
              <code>pg_try_advisory_lock</code>, hoặc <code>SELECT … FOR UPDATE SKIP LOCKED</code>
            </td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <code>SETNX</code> rồi <code>EXPIRE</code> hai lệnh: crash ở giữa, khoá kẹt mãi.
        </li>
        <li>
          Nhả khoá bằng <code>DEL</code>: xoá nhầm khoá của người khác sau khi khoá của mình đã hết hạn.
        </li>
        <li>TTL quá ngắn so với thời gian job (job 30 s, TTL 10 s) và không có gia hạn.</li>
        <li>Coi khoá là bảo đảm tuyệt đối cho thao tác trừ tiền, cập nhật số dư, mà không có fencing hay ràng buộc ở DB.</li>
        <li>
          Dùng khoá khi có cách đơn giản hơn: ràng buộc <code>UNIQUE</code>, <code>UPDATE … WHERE version = ?</code> (optimistic lock), hoặc
          một queue với một consumer.
        </li>
      </ul>
      <p>
        Xem thêm: <a href="#/lesson/raft">Raft</a> (nền tảng của etcd), <a href="#/lesson/garbage-collection">Garbage collection</a> (vì sao có
        pause), <a href="#/lesson/threads-sync">Thread & đồng bộ</a> (mutex trong một máy), <a href="#/lesson/cap-consistency">CAP</a>,{' '}
        <a href="#/lesson/idempotency-key">Idempotency key</a>, <a href="#/lesson/redis-cache">Redis</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'distributed-lock',
  section: 'dist',
  order: 608,
  level: 'Senior',
  title: 'Distributed lock',
  short: 'Distributed lock',
  summary: 'Khoá trên Redis hoặc etcd với TTL. Vì sao tiến trình bị dừng (GC pause) vẫn có thể ghi sai, và fencing token.',
  code: [
    { name: 'worker', lang: 'go', source: '', variants: WORKER, caption: 'Job chạy trên cả 2 worker, giữ khoá Redis' },
    { name: 'release.lua', lang: 'text', source: RELEASE, caption: 'Nhả khoá an toàn: compare-and-delete' },
    { name: 'storage', lang: 'go', source: '', variants: STORAGE, caption: 'Phía lưu trữ kiểm tra fencing token' },
  ],
  inputs: [
    { key: 'gc', label: 'W1 bị GC pause 13 giây', type: 'toggle', hint: 'Dừng lâu hơn TTL 10 giây của khoá' },
    { key: 'fencing', label: 'Storage kiểm tra fencing token', type: 'toggle', hint: 'Từ chối token nhỏ hơn token lớn nhất đã thấy' },
  ],
  defaults: { gc: true, fencing: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Worker W1 · khoá của W1' },
    { tone: 'net', label: 'Worker W2 · khoá của W2' },
    { tone: 'danger', label: 'GC pause · ghi đè · Redis' },
    { tone: 'kernel', label: 'Zombie: tưởng còn khoá' },
    { tone: 'ok', label: 'Ghi hợp lệ · nhả khoá đúng' },
    { tone: 'hw', label: 'Storage' },
  ],
};

export default lesson;
