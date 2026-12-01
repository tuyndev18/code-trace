import type { CSSProperties } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Layout = 'single' | 'monthly';
type Query = 'range' | 'user';
type Cleanup = 'drop' | 'delete';

/** Trạng thái của một tháng: một partition (monthly) hoặc một vùng trang trong heap (single). */
type Band =
  | 'live'
  | 'hot'
  | 'scan'
  | 'pruned'
  | 'del'
  | 'dead'
  | 'free'
  | 'detach'
  | 'gone'
  | 'future'
  | 'ready'
  | 'missing'
  | 'new';

interface Line {
  t: string;
  tone?: Tone;
}

interface S {
  phase: string;
  clock: string;
  bands: Band[];
  /** Ghi chú cạnh khung bảng (vd "25 index scan"). */
  badge: { text: string; tone: Tone } | null;
  term: { title: string; lines: Line[] };
  metrics: { k: string; v: string; tone?: Tone }[];
  ins: { label: string; to: number; tone: Tone; visible: boolean };
}

/** 26 tháng: 2024-11 … 2026-11 (25 tháng có dữ liệu) + 2026-12 (tháng tới). */
const MONTHS = Array.from({ length: 26 }, (_, i) => {
  const m = 10 + i; // 0-based tháng tính từ 01/2024
  return `${2024 + Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, '0')}`;
});
const CUR = 24; // 2026-11
const NEXT = 25; // 2026-12

const SQL = `-- Cách 1: bảng đơn (25 tháng, 2 tỉ dòng, 260 GB heap)
CREATE TABLE events (
  id         bigserial PRIMARY KEY,
  user_id    bigint      NOT NULL,
  type       text        NOT NULL,
  payload    jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON events (created_at);
CREATE INDEX ON events (user_id, created_at);

-- Cách 2: partition theo tháng (declarative partitioning)
CREATE TABLE events (
  id         bigserial,
  user_id    bigint      NOT NULL,
  type       text        NOT NULL,
  payload    jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, created_at)       -- phải chứa khoá partition
) PARTITION BY RANGE (created_at);
CREATE INDEX ON events (user_id, created_at);   -- tạo trên mọi partition
CREATE TABLE events_2026_11 PARTITION OF events
  FOR VALUES FROM ('2026-11-01') TO ('2026-12-01');   -- [từ, đến)

-- Truy vấn của API
EXPLAIN (ANALYZE, BUFFERS) SELECT count(*) FROM events
 WHERE user_id = 42                                    -- có khoá partition
   AND created_at >= '2026-10-01' AND created_at < '2026-12-01';
EXPLAIN (ANALYZE, BUFFERS) SELECT count(*) FROM events
 WHERE user_id = 42;                                   -- không có

-- Dọn dữ liệu cũ hơn 12 tháng
DELETE FROM events WHERE created_at < '2024-12-01';   -- 80 triệu dòng
ALTER TABLE events DETACH PARTITION events_2024_11 CONCURRENTLY;
DROP TABLE events_2024_11;

-- Tạo trước partition tháng tới (job của bạn hoặc pg_partman)
CREATE TABLE events_2026_12 PARTITION OF events
  FOR VALUES FROM ('2026-12-01') TO ('2027-01-01');
`;

/** Số dòng (1-based) của dòng đầu tiên chứa `needle`, tìm từ dòng `from`. */
function ln(needle: string, from = 1) {
  const lines = SQL.split('\n');
  for (let i = from - 1; i < lines.length; i++) if (lines[i].includes(needle)) return i + 1;
  return 1;
}
function at(a: string, b?: string, from = 1) {
  const x = ln(a, from);
  return b ? `events.sql:${x}-${ln(b, x)}` : `events.sql:${x}`;
}
const PART_FROM = ln('-- Cách 2');

const JOB: CodeFile['variants'] = {
  go: {
    file: 'partman.go',
    source: `// partman.go: CronJob chạy mỗi ngày, chạy lại nhiều lần vẫn an toàn
func Maintain(ctx context.Context, db *pgxpool.Pool, now time.Time) error { «job»
	month := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC)
	for i := 0; i <= 3; i++ { // luôn có sẵn partition cho 3 tháng tới «ensure»
		from, to := month.AddDate(0, i, 0), month.AddDate(0, i+1, 0) «ensure»
		sql := fmt.Sprintf(\`CREATE TABLE IF NOT EXISTS events_%s PARTITION OF events «create»
			FOR VALUES FROM ('%s') TO ('%s')\`, from.Format("2006_01"), «create»
			from.Format(time.DateOnly), to.Format(time.DateOnly)) «create»
		if _, err := db.Exec(ctx, sql); err != nil { «create»
			return fmt.Errorf("tạo partition %s: %w", from.Format("2006-01"), err) «create»
		}
	}
	cutoff := month.AddDate(0, -12, 0) // giữ 12 tháng gần nhất «retention»
	old, err := partitionsOlderThan(ctx, db, "events", cutoff) // đọc pg_inherits «retention»
	if err != nil {
		return err
	}
	for _, p := range old {
		name := pgx.Identifier{p}.Sanitize()
		// CONCURRENTLY: không chặn bảng cha, nhưng không được chạy trong transaction «detach»
		if _, err := db.Exec(ctx, "ALTER TABLE events DETACH PARTITION "+name+" CONCURRENTLY"); err != nil { «detach»
			return err «detach»
		}
		if _, err := db.Exec(ctx, "DROP TABLE "+name); err != nil { // xoá file, tức thì «drop»
			return err «drop»
		}
	}
	return nil
}
`,
  },
  node: {
    file: 'partman.ts',
    source: `// partman.ts: CronJob chạy mỗi ngày, chạy lại nhiều lần vẫn an toàn
import { Pool } from "pg";

const addMonths = (d: Date, n: number) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
const ymd = (d: Date) => d.toISOString().slice(0, 10);

export async function maintain(db: Pool, now = new Date()) { «job»
  const month = addMonths(now, 0);
  for (let i = 0; i <= 3; i++) { // luôn có sẵn partition cho 3 tháng tới «ensure»
    const from = addMonths(month, i), to = addMonths(month, i + 1); «ensure»
    const name = "events_" + ymd(from).slice(0, 7).replace("-", "_"); «create»
    await db.query(\`CREATE TABLE IF NOT EXISTS \${name} PARTITION OF events «create»
      FOR VALUES FROM ('\${ymd(from)}') TO ('\${ymd(to)}')\`); «create»
  }
  const cutoff = addMonths(month, -12); // giữ 12 tháng gần nhất «retention»
  for (const p of await partitionsOlderThan(db, "events", cutoff)) { «retention»
    // pool.query tự commit từng lệnh: DETACH ... CONCURRENTLY không chạy trong transaction «detach»
    await db.query(\`ALTER TABLE events DETACH PARTITION "\${p}" CONCURRENTLY\`); «detach»
    await db.query(\`DROP TABLE "\${p}"\`); // xoá file, tức thì «drop»
  }
}
`,
  },
  java: {
    file: 'PartitionMaintenance.java',
    source: `// PartitionMaintenance.java: chạy mỗi ngày, chạy lại nhiều lần vẫn an toàn
@Component
class PartitionMaintenance {
    private final JdbcTemplate jdbc;
    PartitionMaintenance(JdbcTemplate jdbc) { this.jdbc = jdbc; }

    @Scheduled(cron = "0 15 3 * * *", zone = "UTC") «job»
    void maintain() { «job»
        YearMonth month = YearMonth.now(ZoneOffset.UTC);
        for (int i = 0; i <= 3; i++) { // luôn có sẵn partition cho 3 tháng tới «ensure»
            YearMonth m = month.plusMonths(i); «ensure»
            jdbc.execute("CREATE TABLE IF NOT EXISTS events_%d_%02d PARTITION OF events FOR VALUES FROM ('%s') TO ('%s')" «create»
                .formatted(m.getYear(), m.getMonthValue(), m.atDay(1), m.plusMonths(1).atDay(1))); «create»
        }
        YearMonth cutoff = month.minusMonths(12); // giữ 12 tháng gần nhất «retention»
        for (String p : partitionsOlderThan("events", cutoff)) { «retention»
            // Không @Transactional: DETACH ... CONCURRENTLY không chạy trong transaction «detach»
            jdbc.execute("ALTER TABLE events DETACH PARTITION \\"" + p + "\\" CONCURRENTLY"); «detach»
            jdbc.execute("DROP TABLE \\"" + p + "\\""); // xoá file, tức thì «drop»
        }
    }
}
`,
  },
  csharp: {
    file: 'PartitionJob.cs',
    source: `// PartitionJob.cs: chạy mỗi ngày, chạy lại nhiều lần vẫn an toàn
public sealed class PartitionJob(NpgsqlDataSource db) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromDays(1)); «job»
        do { await MaintainAsync(ct); } while (await timer.WaitForNextTickAsync(ct)); «job»
    }

    async Task MaintainAsync(CancellationToken ct)
    {
        var now = DateTime.UtcNow;
        var month = new DateOnly(now.Year, now.Month, 1);
        for (var i = 0; i <= 3; i++) // luôn có sẵn partition cho 3 tháng tới «ensure»
        {
            var from = month.AddMonths(i); var to = from.AddMonths(1); «ensure»
            await Exec($"CREATE TABLE IF NOT EXISTS events_{from:yyyy_MM} PARTITION OF events " + «create»
                       $"FOR VALUES FROM ('{from:yyyy-MM-dd}') TO ('{to:yyyy-MM-dd}')", ct); «create»
        }
        var cutoff = month.AddMonths(-12); // giữ 12 tháng gần nhất «retention»
        foreach (var p in await PartitionsOlderThan("events", cutoff, ct)) «retention»
        {
            // Mỗi lệnh tự commit: DETACH ... CONCURRENTLY không chạy trong transaction «detach»
            await Exec($"ALTER TABLE events DETACH PARTITION \\"{p}\\" CONCURRENTLY", ct); «detach»
            await Exec($"DROP TABLE \\"{p}\\"", ct); // xoá file, tức thì «drop»
        }
    }

    async Task Exec(string sql, CancellationToken ct)
    {
        await using var cmd = db.CreateCommand(sql);
        await cmd.ExecuteNonQueryAsync(ct);
    }
}
`,
  },
  rust: {
    file: 'partman.rs',
    source: `// partman.rs: tokio task chạy mỗi ngày, chạy lại nhiều lần vẫn an toàn
use chrono::{Datelike, Months, NaiveDate, Utc};
use sqlx::PgPool;

pub async fn maintain(db: &PgPool) -> sqlx::Result<()> { «job»
    let today = Utc::now().date_naive();
    let month = NaiveDate::from_ymd_opt(today.year(), today.month(), 1).unwrap();
    for i in 0..=3 { // luôn có sẵn partition cho 3 tháng tới «ensure»
        let (from, to) = (month + Months::new(i), month + Months::new(i + 1)); «ensure»
        let sql = format!( «create»
            "CREATE TABLE IF NOT EXISTS events_{} PARTITION OF events FOR VALUES FROM ('{from}') TO ('{to}')", «create»
            from.format("%Y_%m")); «create»
        sqlx::raw_sql(&sql).execute(db).await?; «create»
    }
    let cutoff = month - Months::new(12); // giữ 12 tháng gần nhất «retention»
    for p in partitions_older_than(db, "events", cutoff).await? { «retention»
        // raw_sql tự commit từng lệnh: DETACH ... CONCURRENTLY không chạy trong transaction «detach»
        sqlx::raw_sql(&format!("ALTER TABLE events DETACH PARTITION \\"{p}\\" CONCURRENTLY")).execute(db).await?; «detach»
        sqlx::raw_sql(&format!("DROP TABLE \\"{p}\\"")).execute(db).await?; // xoá file, tức thì «drop»
    }
    Ok(())
}
`,
  },
};

/* ---------------- Kịch bản ---------------- */

function build(inputs: Record<string, unknown>) {
  const layout: Layout = inputs.layout === 'single' ? 'single' : 'monthly';
  const query: Query = inputs.query === 'user' ? 'user' : 'range';
  const cleanupIn: Cleanup = inputs.cleanup === 'delete' ? 'delete' : 'drop';
  const forget = inputs.forget === true;
  const part = layout === 'monthly';
  const cleanup: Cleanup = part ? cleanupIn : 'delete';
  /** Số partition: 25 tháng có dữ liệu + 3 tháng tương lai do job tạo trước (nếu job còn chạy). */
  const nParts = 25 + (forget ? 0 : 3);
  const pruned = nParts - 2;

  const initBands: Band[] = MONTHS.map((_, i) => (i === NEXT ? (part && !forget ? 'ready' : 'future') : i === CUR ? 'hot' : 'live'));
  const r = recorder<S>({
    phase: 'Hiện trạng',
    clock: '30/11/2026 10:00 UTC',
    bands: initBands,
    badge: null,
    term: { title: 'psql', lines: [] },
    metrics: [],
    ins: { label: '2026-11-30 10:00:01', to: CUR, tone: 'app', visible: false },
  });

  const sizeMetrics = (): S['metrics'] =>
    part
      ? [
          { k: 'Số dòng', v: '2,0 tỉ (25 tháng)' },
          { k: 'Partition', v: forget ? '25 (đều có dữ liệu)' : '28 (3 tháng tới rỗng)' },
          { k: 'Heap mỗi partition', v: '10,4 GB' },
          { k: 'Index mỗi partition', v: '2 × 2,5 GB' },
          { k: 'Index đang ghi (RAM)', v: '5 GB: vừa cache', tone: 'ok' },
        ]
      : [
          { k: 'Số dòng', v: '2,0 tỉ (25 tháng)' },
          { k: 'Heap', v: '260 GB, 1 bảng' },
          { k: 'Index (user_id, …)', v: '62 GB' },
          { k: 'PK + created_at', v: '45 GB + 45 GB' },
          { k: 'Index đang ghi (RAM)', v: '62 GB: không vừa', tone: 'danger' },
        ];

  /* ---------- 1. Hiện trạng ---------- */
  r.step(
    {
      title: 'Bảng events: 2 tỉ dòng, mỗi tháng thêm 80 triệu',
      note: (
        <>
          <p>
            Bảng <code>events</code> ghi mọi hành động của người dùng (xem, bấm, mua). Sau 25 tháng nó có <b>2 tỉ dòng</b>, mỗi tháng
            thêm khoảng <b>80 triệu</b> (trung bình 31 dòng/giây, giờ cao điểm vài trăm). Mỗi dòng chiếm ~130 byte trên đĩa nên một tháng là
            ~10,4 GB heap, cả bảng ~260 GB chưa kể index.
          </p>
          <p>
            Ba việc làm bảng này đau: truy vấn của API phải nhanh, dữ liệu cũ hơn 12 tháng phải bỏ đi (chính sách lưu trữ), và đêm nay là
            30/11, sáng mai dữ liệu tháng 12 bắt đầu đổ về. Mô phỏng đang xem cấu trúc <b>{part ? 'partition theo tháng' : 'bảng đơn'}</b>.
          </p>
        </>
      ),
      code: part ? at('-- Cách 2', 'PARTITION BY RANGE') : at('-- Cách 1', ');'),
      log: log.app(`events: 2.0e9 rows, +80e6/tháng, layout=${layout}`),
    },
    (s) => {
      s.term = {
        title: 'psql: \\d+ events (rút gọn)',
        lines: part
          ? [
              { t: 'Partitioned table "public.events"' },
              { t: 'Partition key: RANGE (created_at)', tone: 'kernel' },
              { t: 'Indexes:' },
              { t: '    "events_pkey" PRIMARY KEY, btree (id, created_at)' },
              { t: '    "events_user_id_created_at_idx" btree (user_id, created_at)' },
              { t: 'Partitions: events_2024_11 FOR VALUES FROM (...) TO (...),' },
              { t: '            events_2024_12 FOR VALUES FROM (...) TO (...),' },
              { t: `            ... ${nParts - 3} partition nữa ...` },
              { t: `            ${forget ? 'events_2026_11' : 'events_2027_02'} FOR VALUES FROM (...) TO (...)` },
              { t: `Number of partitions: ${nParts}`, tone: 'kernel' },
            ]
          : [
              { t: 'Table "public.events"' },
              { t: 'Indexes:' },
              { t: '    "events_pkey" PRIMARY KEY, btree (id)' },
              { t: '    "events_created_at_idx" btree (created_at)' },
              { t: '    "events_user_id_created_at_idx" btree (user_id, created_at)' },
              { t: '' },
              { t: "SELECT pg_size_pretty(pg_table_size('events'));" },
              { t: ' 260 GB', tone: 'danger' },
            ],
      };
      s.metrics = sizeMetrics();
    },
  );

  /* ---------- 2. Cấu trúc ---------- */
  r.step(
    {
      title: part ? 'PARTITION BY RANGE: bảng cha rỗng, dữ liệu ở 25 bảng con' : 'Bảng đơn: một heap 260 GB, ba index khổng lồ',
      note: part ? (
        <>
          <p>
            Với <b>declarative partitioning</b>, <code>events</code> chỉ còn là bảng cha: nó không chứa dòng nào, chỉ có định nghĩa cột,
            khoá partition <code>created_at</code> và danh sách partition. Mỗi tháng là một bảng thật (<code>events_2026_11</code>…) với file
            heap riêng, index riêng, thống kê riêng, được VACUUM riêng.
          </p>
          <p>
            App vẫn <code>INSERT</code>/<code>SELECT</code> vào <code>events</code> như cũ. PostgreSQL tự chuyển dòng tới đúng partition
            (tuple routing) và tự bỏ partition không liên quan khi đọc (pruning). Không phải sửa code ứng dụng.
          </p>
        </>
      ) : (
        <>
          <p>
            Bảng đơn: mọi dòng trong một heap. Vì app chỉ INSERT và <code>created_at</code> = <code>now()</code>, dòng mới luôn nằm cuối
            file, nên các tháng xếp nối nhau như hình. Ba index phủ cả 2 tỉ dòng: B-tree sâu 4 tầng, index{' '}
            <code>(user_id, created_at)</code> 62 GB.
          </p>
          <p>
            Vấn đề ghi: mỗi INSERT phải chèn vào index <code>(user_id, created_at)</code> ở một vị trí <i>ngẫu nhiên</i> (theo user_id).
            Index 62 GB không vừa RAM, nên nhiều lần chèn phải đọc trang lá từ đĩa và ghi lại trang bẩn: chi phí ghi tăng dần theo kích
            thước bảng.
          </p>
        </>
      ),
      code: part ? at('PARTITION BY RANGE', undefined, PART_FROM) : at('CREATE INDEX ON events (created_at)', 'CREATE INDEX ON events (user_id'),
      log: part ? log.os('25 partitions, mỗi cái: heap 10.4GB + 2 index 2.5GB') : log.os('heap 260GB, idx 45GB+45GB+62GB'),
    },
    (s) => {
      s.badge = part ? { text: 'bảng cha không chứa dòng nào', tone: 'kernel' } : { text: 'một file heap, ba index 2 tỉ mục', tone: 'danger' };
    },
  );

  /* ---------- 3. Khoá chính ---------- */
  r.step(
    {
      title: part ? 'PRIMARY KEY phải chứa khoá partition' : 'PRIMARY KEY (id): bảng đơn thì không vướng gì',
      note: part ? (
        <>
          <p>
            PostgreSQL chỉ kiểm tra UNIQUE <b>trong từng partition</b> (mỗi partition có index riêng, không có index toàn cục). Muốn bảo đảm
            không trùng trên toàn bảng thì khoá phải chứa cột partition: khi đó hai dòng trùng khoá chắc chắn rơi vào cùng một partition. Vì
            vậy <code>PRIMARY KEY (id)</code> bị từ chối, phải là <code>(id, created_at)</code>.
          </p>
          <p>
            Hệ quả: database không còn cấm hai dòng cùng <code>id</code> khác <code>created_at</code>. Ở đây <code>id</code> lấy từ sequence
            nên vẫn không trùng, nhưng mọi ràng buộc kiểu "email là duy nhất" sẽ không còn được bảo vệ toàn bảng. Bảng khác muốn khoá ngoại
            trỏ vào <code>events</code> cũng phải trỏ cặp <code>(id, created_at)</code>.
          </p>
        </>
      ) : (
        <>
          <p>
            Bảng đơn giữ được <code>PRIMARY KEY (id)</code> và mọi UNIQUE tuỳ ý: một index phủ toàn bộ dòng. Đây là thứ bạn <b>mất</b> khi
            chuyển sang partition: ở đó UNIQUE/PRIMARY KEY bắt buộc chứa khoá partition, vì PostgreSQL không có index toàn cục.
          </p>
          <p>Nếu bảng của bạn cần UNIQUE trên một cột không phải thời gian (email, mã đơn), cân nhắc điều này trước khi partition.</p>
        </>
      ),
      code: part ? at('PRIMARY KEY (id, created_at)', undefined, PART_FROM) : at('bigserial PRIMARY KEY'),
      log: part
        ? [log.warn('ERROR: unique constraint on partitioned table must include all partitioning columns'), log.ok('PRIMARY KEY (id, created_at) → OK')]
        : log.ok('PRIMARY KEY (id) → OK'),
    },
    (s) => {
      s.badge = part ? { text: 'UNIQUE chỉ được kiểm tra trong từng partition', tone: 'dns' } : null;
      s.term = part
        ? {
            title: 'psql',
            lines: [
              { t: 'CREATE TABLE events (..., PRIMARY KEY (id))' },
              { t: '  PARTITION BY RANGE (created_at);' },
              { t: 'ERROR:  unique constraint on partitioned table must include', tone: 'danger' },
              { t: '        all partitioning columns', tone: 'danger' },
              { t: 'DETAIL:  PRIMARY KEY constraint on table "events" lacks column', tone: 'danger' },
              { t: '         "created_at" which is part of the partition key.', tone: 'danger' },
              { t: '' },
              { t: 'CREATE TABLE events (..., PRIMARY KEY (id, created_at))' },
              { t: '  PARTITION BY RANGE (created_at);' },
              { t: 'CREATE TABLE', tone: 'ok' },
            ],
          }
        : {
            title: 'psql',
            lines: [
              { t: 'CREATE TABLE events (id bigserial PRIMARY KEY, ...);' },
              { t: 'CREATE TABLE', tone: 'ok' },
              { t: '' },
              { t: '-- một index duy nhất phủ 2 tỉ dòng:' },
              { t: "SELECT pg_size_pretty(pg_relation_size('events_pkey'));" },
              { t: ' 45 GB' },
            ],
          };
    },
  );

  /* ---------- 4. Tuple routing ---------- */
  r.step(
    {
      title: part ? 'INSERT: PostgreSQL tự chuyển dòng vào đúng tháng' : 'INSERT: dòng mới nằm cuối heap',
      note: part ? (
        <>
          <p>
            Mỗi partition khai báo khoảng <code>FROM ('2026-11-01') TO ('2026-12-01')</code>: <b>gồm</b> cận dưới, <b>không gồm</b> cận
            trên, nên các tháng nối nhau không chồng lấn. Dòng có <code>created_at = 2026-11-30 10:00:01</code> đi thẳng vào{' '}
            <code>events_2026_11</code>.
          </p>
          <p>
            Lợi ích ít người để ý: mọi INSERT chỉ chạm index của <b>partition tháng này</b> (2 × 2,5 GB), luôn nằm trong RAM. Chèn vào index
            <code> (user_id, created_at)</code> vẫn ngẫu nhiên nhưng trong vùng 2,5 GB nóng, không phải 62 GB.
          </p>
        </>
      ) : (
        <>
          <p>
            Dòng mới vào trang cuối heap (hoặc trang còn chỗ trống mà Free Space Map chỉ tới). Ba index đều phải thêm một mục. Hai index theo
            <code> id</code> và <code>created_at</code> tăng dần nên luôn chèn vào trang lá ngoài cùng bên phải, rất rẻ. Index{' '}
            <code>(user_id, created_at)</code> thì chèn rải khắp 62 GB.
          </p>
        </>
      ),
      code: part ? at('CREATE TABLE events_2026_11', 'FOR VALUES FROM', PART_FROM) : at('CREATE TABLE events ('),
      log: log.app(part ? 'INSERT created_at=2026-11-30 10:00:01 → events_2026_11' : 'INSERT created_at=2026-11-30 10:00:01 → heap (trang cuối)'),
    },
    (s) => {
      s.badge = null;
      s.ins = { label: '2026-11-30 10:00:01', to: CUR, tone: 'app', visible: true };
      s.term = {
        title: 'psql',
        lines: [
          { t: "INSERT INTO events (user_id, type) VALUES (42, 'view')" },
          { t: '  RETURNING tableoid::regclass, id, created_at;' },
          { t: part ? '    tableoid    |     id     |       created_at' : ' tableoid |     id     |       created_at' },
          {
            t: part ? ' events_2026_11 | 2000000173 | 2026-11-30 10:00:01+00' : ' events   | 2000000173 | 2026-11-30 10:00:01+00',
            tone: part ? 'ok' : undefined,
          },
        ],
      };
    },
  );

  /* ---------- 4b. Index nóng ---------- */
  r.step(
    {
      title: part ? 'Index đang ghi chỉ 5 GB: nằm gọn trong RAM' : 'Index đang ghi 62 GB: không vừa RAM',
      note: part ? (
        <>
          <p>
            Máy có 128 GB RAM, <code>shared_buffers</code> 32 GB. Mọi INSERT chỉ chạm index của partition tháng này: 2 × 2,5 GB, luôn nằm
            trong cache. Tỉ lệ đọc từ cache của chúng gần 100%, INSERT ổn định dù bảng tổng đã 2 tỉ dòng.
          </p>
          <p>
            Index của các tháng cũ gần như không còn ai ghi; chúng chỉ được đọc khi có truy vấn cần tới, nên có thể nằm trên đĩa mà không
            ảnh hưởng gì tới tốc độ ghi.
          </p>
        </>
      ) : (
        <>
          <p>
            Máy có 128 GB RAM, <code>shared_buffers</code> 32 GB. Index <code>(user_id, created_at)</code> 62 GB, và INSERT chèn vào nó ở vị
            trí ngẫu nhiên theo user_id: trang lá cần sửa thường không có trong cache, phải đọc từ đĩa, rồi lại thành trang bẩn phải ghi ra.
          </p>
          <p>
            Bảng càng lớn, tỉ lệ trượt cache càng cao: INSERT chậm dần dù không ai đổi code. Đo bằng <code>pg_statio_user_indexes</code>.
          </p>
        </>
      ),
      code: part ? at('CREATE INDEX ON events (user_id, created_at);', undefined, PART_FROM) : at('CREATE INDEX ON events (user_id'),
      log: part ? log.ok('idx_blks_hit ratio (2026_11 indexes): 99.97%') : log.warn('idx_blks_hit ratio (events_user_id_created_at_idx): 81.4%'),
    },
    (s) => {
      s.ins.visible = false;
      s.badge = part ? { text: 'chỉ partition 2026-11 nhận INSERT', tone: 'app' } : { text: 'INSERT chạm khắp index 62 GB', tone: 'danger' };
      s.term = {
        title: 'psql: pg_statio_user_indexes',
        lines: [
          { t: 'SELECT indexrelname, idx_blks_read, idx_blks_hit' },
          { t: "  FROM pg_statio_user_indexes WHERE indexrelname LIKE '%user_id%';" },
          ...(part
            ? [
                { t: '             indexrelname              | idx_blks_read | idx_blks_hit' },
                { t: ' events_2026_11_user_id_created_at_idx |          1204 |      4210337', tone: 'ok' as Tone },
                { t: ' events_2026_10_user_id_created_at_idx |           388 |       120552' },
                { t: ' events_2024_11_user_id_created_at_idx |            97 |          211' },
              ]
            : [
                { t: '         indexrelname          | idx_blks_read | idx_blks_hit' },
                { t: ' events_user_id_created_at_idx |       9812440 |     43017990', tone: 'danger' as Tone },
              ]),
        ],
      };
    },
  );

  /* ---------- 5. Truy vấn ---------- */
  const qText =
    query === 'range'
      ? "SELECT count(*) FROM events WHERE user_id = 42 AND created_at >= '2026-10-01' AND created_at < '2026-12-01'"
      : 'SELECT count(*) FROM events WHERE user_id = 42';
  r.step(
    {
      title: query === 'range' ? 'API hỏi: user 42 có bao nhiêu event trong 2 tháng gần nhất?' : 'API hỏi: user 42 có bao nhiêu event từ trước tới nay?',
      note: (
        <>
          <p>
            Trang hồ sơ gọi truy vấn này cho mỗi lượt xem, khoảng 2.000 lần/giây.{' '}
            {query === 'range' ? (
              <>
                Điều kiện có <code>created_at</code> trong khoảng <code>[2026-10-01, 2026-12-01)</code>: chính là <b>khoá partition</b>.
              </>
            ) : (
              <>
                Điều kiện chỉ có <code>user_id</code>, <b>không có</b> <code>created_at</code>: planner không biết dòng nằm ở tháng nào.
              </>
            )}
          </p>
          <p>Cả hai cách đều có index (user_id, created_at), nên câu hỏi không phải "có index không" mà là "phải mở bao nhiêu index".</p>
        </>
      ),
      code: query === 'range' ? at('EXPLAIN (ANALYZE, BUFFERS)', 'AND created_at >=') : at('WHERE user_id = 42;'),
      log: log.app(qText),
    },
    (s) => {
      s.phase = 'Truy vấn';
      s.clock = '30/11/2026 10:05 UTC';
      s.ins.visible = false;
      s.term = {
        title: 'psql',
        lines: [
          { t: 'EXPLAIN (ANALYZE, BUFFERS)' },
          { t: 'SELECT count(*) FROM events' },
          ...(query === 'range'
            ? [
                { t: ' WHERE user_id = 42', tone: 'app' as Tone },
                { t: "   AND created_at >= '2026-10-01' AND created_at < '2026-12-01';", tone: 'app' as Tone },
              ]
            : [{ t: ' WHERE user_id = 42;', tone: 'app' as Tone }]),
        ],
      };
    },
  );

  /* ---------- 6. Planner ---------- */
  const pruneNote =
    !part ? (
      <>
        <p>
          Bảng đơn chỉ có một đường: index <code>events_user_id_created_at_idx</code>. Các mục của user 42 nằm liền nhau trong index (sắp
          theo user_id rồi created_at), nên dù chúng thuộc 25 tháng khác nhau, PostgreSQL chỉ cần <b>một</b> lần đi từ gốc xuống lá (4
          tầng) rồi đọc vài trang lá liên tiếp.
        </p>
        <p>Đây là điểm mạnh của bảng đơn mà partition không có: một index phủ hết, mọi truy vấn theo user đều rẻ.</p>
      </>
    ) : query === 'range' ? (
      <>
        <p>
          <b>Partition pruning</b>: planner so khoảng <code>[2026-10-01, 2026-12-01)</code> với cận của từng partition. {pruned} partition
          nằm ngoài khoảng{forget ? '' : ' (kể cả 3 partition tương lai rỗng)'} bị loại ngay: không mở file, không khoá, không lên kế hoạch.
          Chỉ còn <code>events_2026_10</code> và <code>events_2026_11</code>.
        </p>
        <p>
          Với hằng số, pruning xảy ra lúc lập kế hoạch: EXPLAIN chỉ liệt kê 2 nhánh. Với tham số <code>$1</code> dùng generic plan hoặc hàm
          như <code>now()</code>, pruning dời sang lúc bắt đầu thực thi và EXPLAIN in <code>Subplans Removed: {pruned}</code>. Quên cận trên (
          <code>{'>='} now() - interval '60 days'</code>) thì các partition tương lai rỗng cũng bị giữ lại: rẻ, nhưng vô ích.
        </p>
      </>
    ) : (
      <>
        <p>
          Không có điều kiện trên <code>created_at</code> nên <b>không pruning được</b>: user 42 có thể có event ở bất kỳ tháng nào. Planner
          phải lên kế hoạch cho cả {nParts} partition{forget ? '' : ' (gồm 3 partition tương lai rỗng)'} và nối kết quả bằng nút{' '}
          <code>Append</code>.
        </p>
        <p>
          Mỗi partition có index (user_id, created_at) riêng, nên thực thi là <b>{nParts} lần</b> đi từ gốc xuống lá của {nParts} index khác
          nhau, mỗi lần chỉ để lấy ~40 dòng. Còn phải khoá {nParts} bảng + {nParts * 2} index trong lúc lập kế hoạch.
        </p>
      </>
    );
  r.step(
    {
      title: !part
        ? 'Planner chọn một Index Only Scan'
        : query === 'range'
          ? `Partition pruning: loại ${pruned}/${nParts} partition`
          : `Không có khoá partition: giữ cả ${nParts}`,
      note: pruneNote,
      code: query === 'range' ? at('AND created_at >=') : at('WHERE user_id = 42;'),
      log: !part
        ? log.os('plan: Index Only Scan events_user_id_created_at_idx')
        : query === 'range'
          ? log.ok(`pruning: giữ events_2026_10, events_2026_11 (bỏ ${pruned})`)
          : log.warn(`pruning: không áp dụng, Append ${nParts} nhánh`),
    },
    (s) => {
      if (part) {
        s.bands = s.bands.map((b, i) =>
          i === NEXT ? (query === 'range' || forget ? (forget ? b : 'pruned') : 'scan') : query === 'range' ? (i >= CUR - 1 ? 'scan' : 'pruned') : 'scan',
        );
        s.badge =
          query === 'range'
            ? { text: `giữ 2 · bỏ ${pruned} (pruning)`, tone: 'ok' }
            : { text: `Append: ${nParts} nhánh, không bỏ được nhánh nào`, tone: 'danger' };
      } else {
        s.badge = { text: '1 index scan · đi 4 tầng B-tree', tone: 'ok' };
      }
    },
  );

  /* ---------- 7. EXPLAIN ---------- */
  type Ex = { lines: Line[]; plan: string; exec: string; buf: string; scanned: string };
  const ex: Ex = !part
    ? query === 'range'
      ? {
          lines: [
            { t: 'Aggregate (actual time=0.058..0.059 rows=1 loops=1)' },
            { t: '  Buffers: shared hit=6', tone: 'ok' },
            { t: '  ->  Index Only Scan using events_user_id_created_at_idx on events' },
            { t: '        (actual time=0.021..0.062 rows=78 loops=1)' },
            { t: '        Index Cond: ((user_id = 42) AND (created_at >= ...) AND (...))' },
            { t: '        Heap Fetches: 21' },
            { t: 'Planning Time: 0.118 ms' },
            { t: 'Execution Time: 0.081 ms', tone: 'ok' },
          ],
          plan: '0,12 ms',
          exec: '0,08 ms',
          buf: 'hit=6',
          scanned: '1 index',
        }
      : {
          lines: [
            { t: 'Aggregate (actual time=0.297..0.298 rows=1 loops=1)' },
            { t: '  Buffers: shared hit=9 read=2', tone: 'ok' },
            { t: '  ->  Index Only Scan using events_user_id_created_at_idx on events' },
            { t: '        (actual time=0.024..0.251 rows=1012 loops=1)' },
            { t: '        Index Cond: (user_id = 42)' },
            { t: '        Heap Fetches: 21' },
            { t: 'Planning Time: 0.121 ms' },
            { t: 'Execution Time: 0.322 ms', tone: 'ok' },
          ],
          plan: '0,12 ms',
          exec: '0,32 ms',
          buf: 'hit=9 read=2',
          scanned: '1 index',
        }
    : query === 'range'
      ? {
          lines: [
            { t: 'Aggregate (actual time=0.071..0.072 rows=1 loops=1)' },
            { t: '  Buffers: shared hit=9', tone: 'ok' },
            { t: '  ->  Append (actual time=0.019..0.081 rows=78 loops=1)' },
            { t: '        ->  Index Only Scan using events_2026_10_user_id_created_at_idx', tone: 'app' },
            { t: '              on events_2026_10 (actual rows=40 loops=1)' },
            { t: '              Index Cond: ((user_id = 42) AND (created_at >= ...) ...)' },
            { t: '        ->  Index Only Scan using events_2026_11_user_id_created_at_idx', tone: 'app' },
            { t: '              on events_2026_11 (actual rows=38 loops=1)' },
            { t: '              Heap Fetches: 21' },
            { t: 'Planning Time: 0.412 ms' },
            { t: 'Execution Time: 0.103 ms', tone: 'ok' },
          ],
          plan: '0,41 ms',
          exec: '0,10 ms',
          buf: 'hit=9',
          scanned: `2 / ${nParts} partition`,
        }
      : {
          lines: [
            { t: 'Aggregate (actual time=8.912..8.913 rows=1 loops=1)' },
            { t: '  Buffers: shared hit=31 read=73', tone: 'danger' },
            { t: '  ->  Append (actual time=0.415..8.860 rows=1012 loops=1)' },
            { t: '        ->  Index Only Scan using events_2024_11_user_id_created_at_idx', tone: 'app' },
            { t: '              on events_2024_11 (actual rows=37 loops=1)' },
            { t: '              Buffers: shared read=4' },
            { t: '        ->  Index Only Scan using events_2024_12_user_id_created_at_idx', tone: 'app' },
            { t: '              on events_2024_12 (actual rows=41 loops=1)' },
            { t: `        ... ${nParts - 3} nhánh nữa${forget ? '' : ' (3 nhánh cuối: partition tương lai rỗng)'} ...`, tone: 'danger' },
            { t: '        ->  Index Only Scan using events_2026_11_user_id_created_at_idx', tone: 'app' },
            { t: '              on events_2026_11 (actual rows=38 loops=1)' },
            { t: 'Planning Time: 1.874 ms', tone: 'danger' },
            { t: 'Execution Time: 9.105 ms', tone: 'danger' },
          ],
          plan: '1,87 ms',
          exec: '9,1 ms',
          buf: 'hit=31 read=73',
          scanned: `${nParts} / ${nParts} partition`,
        };
  r.step(
    {
      title: 'EXPLAIN (ANALYZE, BUFFERS): đọc con số',
      note: !part ? (
        <>
          <p>
            {query === 'range' ? '6' : '11'} trang 8 KB, dưới {query === 'range' ? '0,1' : '0,4'} ms. <code>Heap Fetches: 21</code> là các dòng
            mới trong tháng này: trang của chúng chưa được VACUUM đánh dấu all-visible nên phải ghé heap để kiểm tra MVCC.
          </p>
          <p>
            {query === 'range'
              ? 'Với truy vấn này bảng đơn nhanh ngang partition. Partition không làm truy vấn có index tốt nhanh hơn bao nhiêu; lợi ích thật của nó nằm ở chỗ khác, xem phần dọn dữ liệu.'
              : 'Truy vấn không có khoá thời gian là sân nhà của bảng đơn. Ghi nhớ con số 0,3 ms để so với cấu trúc partition.'}
          </p>
        </>
      ) : query === 'range' ? (
        <>
          <p>
            Chỉ 2 Index Only Scan, 9 trang, 0,1 ms. Planning 0,4 ms: nhỉnh hơn bảng đơn vì planner vẫn phải xét cận của {nParts} partition, nhưng
            không phải mở chúng.
          </p>
          <p>
            Chú ý: pruning chỉ hoạt động khi điều kiện so <b>trực tiếp</b> cột <code>created_at</code>. Viết{' '}
            <code>WHERE created_at::date = '2026-11-15'</code> hay <code>date_trunc('month', created_at) = …</code> là mất pruning, quay về
            quét {nParts} partition.
          </p>
        </>
      ) : (
        <>
          <p>
            {nParts} nhánh, 104 trang, <b>9 ms</b> so với 0,3 ms của bảng đơn: chậm khoảng 30 lần. Phần lớn là <code>read=73</code>: index của các
            tháng cũ ít được dùng nên không còn trong cache, mỗi nhánh phải đọc 3–4 trang từ đĩa. Planning cũng tăng lên 1,9 ms.
          </p>
          <p>
            Ở 2.000 truy vấn/giây, đó là 18 giây CPU+I/O mỗi giây thay vì 0,6 giây. Với partition theo <b>ngày</b> (750 partition) còn tệ hơn:
            planning hàng chục ms, và mỗi truy vấn khoá 750 bảng + 1.500 index, vượt 16 slot fast-path lock của mỗi backend (PostgreSQL ≤ 17)
            nên tranh chấp <code>LWLock:LockManager</code>.
          </p>
        </>
      ),
      code: query === 'range' ? at('EXPLAIN (ANALYZE, BUFFERS)', 'AND created_at >=') : at('EXPLAIN (ANALYZE, BUFFERS) SELECT count(*) FROM events', 'WHERE user_id = 42;', ln('AND created_at >=')),
      log: (part && query === 'user' ? log.warn : log.ok)(`Planning ${ex.plan}, Execution ${ex.exec}, Buffers ${ex.buf}`),
    },
    (s) => {
      s.term = { title: 'EXPLAIN (ANALYZE, BUFFERS) · rút gọn', lines: ex.lines };
      s.metrics = [
        { k: 'Phải đọc', v: ex.scanned, tone: part && query === 'user' ? 'danger' : 'ok' },
        { k: 'Planning time', v: ex.plan },
        { k: 'Execution time', v: ex.exec, tone: part && query === 'user' ? 'danger' : 'ok' },
        { k: 'Buffers', v: ex.buf },
        { k: 'Tải 2.000 truy vấn/s', v: part && query === 'user' ? '~18 s CPU+I/O mỗi s' : '< 1 s CPU mỗi s', tone: part && query === 'user' ? 'danger' : 'ok' },
      ];
    },
  );

  /* ---------- 8. Rút ra ---------- */
  r.step(
    {
      title: part ? (query === 'range' ? 'Bài học: điều kiện thời gian là vé vào cửa' : 'Bài học: chọn khoá partition theo truy vấn thật') : 'Bảng đơn đọc vẫn tốt: vấn đề nằm ở chỗ khác',
      note: part ? (
        query === 'range' ? (
          <>
            <p>
              Partition chỉ giúp đọc khi <b>gần như mọi truy vấn nóng</b> đều có điều kiện trên khoá partition. Hãy lấy top truy vấn trong{' '}
              <code>pg_stat_statements</code> trước khi quyết định khoá: nếu 30% truy vấn chỉ lọc theo user_id, bạn vừa làm chậm 30% đó.
            </p>
            <p>
              Thử đổi Inputs sang <i>"Chỉ theo user_id"</i> để thấy cái giá. Nếu API thật sự cần cả hai, thêm điều kiện thời gian vào truy vấn
              (vd lịch sử chỉ hiện 12 tháng), hoặc giữ một bảng tổng hợp theo user.
            </p>
          </>
        ) : (
          <>
            <p>
              Partition không miễn phí: mọi truy vấn thiếu khoá partition trả giá theo <b>số partition</b>. 25 partition tháng thì chịu được
              (9 ms); vài trăm partition ngày thì không. Quy tắc thực tế: giữ số partition ở mức vài chục tới vài trăm, chọn khoảng (ngày,
              tuần, tháng) sao cho mỗi partition cỡ 10–100 GB.
            </p>
            <p>
              Cách chữa: thêm điều kiện thời gian vào API (lịch sử 12 tháng gần nhất), giữ bảng đếm <code>user_event_counts</code> cập nhật
              theo lô, hoặc nếu truy vấn theo user là chủ yếu thì đó là dấu hiệu khoá partition sai.
            </p>
          </>
        )
      ) : (
        <>
          <p>
            Với index đúng, bảng 2 tỉ dòng vẫn trả lời truy vấn điểm trong dưới 1 ms: B-tree chỉ thêm một tầng khi dữ liệu tăng hàng trăm
            lần. "Bảng lớn thì chậm" là hiểu nhầm; cái thực sự đau của bảng đơn là <b>ghi</b> (index 62 GB không vừa RAM),{' '}
            <b>VACUUM</b> cả bảng 260 GB, và <b>xoá dữ liệu cũ</b>.
          </p>
          <p>Phần tiếp theo cho thấy cái đau lớn nhất.</p>
        </>
      ),
      code: query === 'range' ? at('AND created_at >=') : at('WHERE user_id = 42;'),
      log: log.app(part ? 'SELECT query, calls FROM pg_stat_statements ORDER BY calls DESC' : 'B-tree: 2e9 mục, sâu 4 tầng'),
    },
    (s) => {
      s.badge = null;
    },
  );

  /* ---------- 9. Chính sách lưu trữ ---------- */
  r.step(
    {
      title: 'Chính sách mới: chỉ giữ 12 tháng',
      note: (
        <>
          <p>
            Pháp chế yêu cầu xoá event cũ hơn 12 tháng. Lần dọn đầu tiên phải bỏ 13 tháng cũ; ta xem kỹ tháng cũ nhất,{' '}
            <b>2024-11: 80 triệu dòng, 10,4 GB heap</b>. Từ đó về sau, mỗi tháng job dọn một tháng.
          </p>
          <p>
            {part
              ? cleanup === 'drop'
                ? 'Với partition, "xoá một tháng" không cần xoá từng dòng: tháng đó là một bảng riêng, có thể tháo ra và xoá cả file.'
                : 'Bạn chọn DELETE dù đã partition: pruning sẽ chỉ chạm events_2024_11, nhưng vẫn phải xoá từng dòng trong đó.'
              : 'Bảng đơn không có đơn vị nào để bỏ cả khối: cách duy nhất là DELETE từng dòng có created_at < 2024-12-01.'}
          </p>
        </>
      ),
      code: cleanup === 'drop' ? at('-- Dọn dữ liệu', 'DROP TABLE events_2024_11') : at('-- Dọn dữ liệu', 'DELETE FROM events'),
      log: log.app(`retention 12 tháng: bỏ 13 tháng cũ, bắt đầu từ 2024-11 (${cleanup === 'drop' ? 'DETACH + DROP' : 'DELETE'})`),
    },
    (s) => {
      s.phase = 'Dọn dữ liệu cũ';
      s.clock = '30/11/2026 10:30 UTC';
      s.bands = s.bands.map((b, i) => (i === NEXT ? b : i === CUR ? 'hot' : 'live'));
      s.badge = { text: 'cần bỏ: 2024-11 · 80 triệu dòng', tone: 'danger' };
      s.term = {
        title: 'psql',
        lines: [
          { t: "SELECT count(*) FROM events WHERE created_at < '2024-12-01';" },
          { t: '  count' },
          { t: ' 80000000', tone: 'danger' },
        ],
      };
      s.metrics = [
        { k: 'Cần xoá', v: '80 triệu dòng' },
        { k: 'Heap tháng đó', v: '10,4 GB' },
        { k: 'Phương án', v: cleanup === 'drop' ? 'DETACH + DROP' : 'DELETE', tone: cleanup === 'drop' ? 'ok' : 'danger' },
      ];
    },
  );

  if (cleanup === 'delete') {
    if (!part && cleanupIn === 'drop') {
      r.step({
        title: 'Bảng đơn: không có partition để DROP',
        note: (
          <>
            <p>
              Bạn chọn DROP PARTITION, nhưng cấu trúc đang là bảng đơn: không có <code>events_2024_11</code> nào để tháo ra.{' '}
              <code>TRUNCATE</code> thì xoá cả bảng. Mô phỏng buộc phải đi đường DELETE.
            </p>
            <p>Muốn có lựa chọn DROP, phải chuyển sang partition trước (xem phần Giải thích: chuyển bảng đang chạy sang partition).</p>
          </>
        ),
        code: at('DELETE FROM events'),
        log: log.warn('ERROR: "events" is not a partitioned table'),
      });
    }
    /* ---------- DELETE ---------- */
    r.step(
      {
        title: 'DELETE 80 triệu dòng: đánh dấu từng dòng một',
        note: (
          <>
            <p>
              DELETE trong PostgreSQL không xoá dữ liệu khỏi file. Nó ghi <code>xmax</code> = mã giao dịch hiện tại vào header của{' '}
              <b>từng dòng</b> (MVCC: giao dịch khác vẫn có thể đang nhìn thấy dòng đó). 80 triệu dòng trên 1,3 triệu trang 8 KB: mọi trang
              đều bị sửa và thành trang bẩn.
            </p>
            <p>
              {part
                ? 'Nhờ pruning, lệnh chỉ quét events_2024_11 (10,4 GB) chứ không đụng 24 partition còn lại.'
                : 'Planner dùng index created_at để tìm 80 triệu dòng đầu bảng.'}{' '}
              Lệnh chạy khoảng 35 phút trong <b>một giao dịch</b>: suốt thời gian đó nó giữ xmin horizon, autovacuum của mọi bảng khác không
              dọn được dead tuple mới hơn nó.
            </p>
          </>
        ),
        code: at('DELETE FROM events'),
        log: log.os(`DELETE FROM events WHERE created_at < '2024-12-01'  (đang chạy…)`),
      },
      (s) => {
        s.bands[0] = 'del';
        s.badge = { text: 'ghi xmax vào 80 triệu dòng', tone: 'danger' };
        s.clock = '30/11/2026 10:47 UTC';
        s.term = {
          title: 'psql: theo dõi trong phiên khác',
          lines: [
            { t: 'SELECT now() - xact_start AS age, age(backend_xmin), left(query, 30)' },
            { t: "  FROM pg_stat_activity WHERE query LIKE 'DELETE%';" },
            { t: '   age    |   age   |              left' },
            { t: ' 00:17:02 | 1842210 | DELETE FROM events WHERE creat', tone: 'danger' },
            { t: '' },
            { t: '-- backend_xmin cũ: VACUUM của MỌI bảng không dọn được' },
            { t: '-- dead tuple sinh ra sau thời điểm lệnh này bắt đầu', tone: 'danger' },
          ],
        };
        s.metrics = [
          { k: 'Dòng đã đánh dấu', v: '~39 triệu / 80' },
          { k: 'Thời gian', v: '17 phút (dự kiến 35)' },
          { k: 'WAL đã sinh', v: '~7 GB', tone: 'danger' },
          { k: 'Giao dịch mở', v: '17 phút', tone: 'danger' },
        ];
      },
    );
    r.step(
      {
        title: 'WAL khổng lồ, replica tụt lại',
        note: (
          <>
            <p>
              Mỗi dòng xoá sinh một bản ghi WAL (~54 byte), và trang nào bị sửa lần đầu sau checkpoint còn phải ghi <b>nguyên trang 8 KB</b>{' '}
              (full-page write, chống ghi trang dở). 1,3 triệu trang × 8 KB + 80 triệu × 54 byte ≈ <b>14 GB WAL</b> cho một lệnh, nhiều hơn
              cả dung lượng dữ liệu bị xoá.
            </p>
            <p>
              14 GB đó phải gửi sang replica và được phát lại bằng <b>một tiến trình</b> startup. Replica tụt lại vài phút: đọc từ replica
              thấy dữ liệu cũ, failover lúc này mất dữ liệu nếu replica async. Kho WAL archive cũng phình thêm 14 GB, backup PITR dài hơn.
            </p>
          </>
        ),
        code: at('DELETE FROM events'),
        log: [log.warn('pg_stat_replication: replay_lag 00:04:12'), log.os('pg_wal: +14 GB, checkpoint do max_wal_size')],
      },
      (s) => {
        s.clock = '30/11/2026 11:05 UTC';
        s.term = {
          title: 'psql',
          lines: [
            { t: 'SELECT application_name, replay_lag FROM pg_stat_replication;' },
            { t: ' application_name | replay_lag' },
            { t: ' replica-a        | 00:04:12', tone: 'danger' },
            { t: '' },
            { t: 'SELECT pg_size_pretty(wal_bytes) FROM pg_stat_wal;  -- trước/sau' },
            { t: ' +14 GB trong 35 phút (bình thường: ~1 GB/giờ)', tone: 'danger' },
            { t: 'LOG:  checkpoints are occurring too frequently (29 seconds apart)', tone: 'danger' },
          ],
        };
        s.metrics = [
          { k: 'Dòng đã đánh dấu', v: '80 triệu' },
          { k: 'Thời gian', v: '35 phút' },
          { k: 'WAL sinh ra', v: '≈ 14 GB', tone: 'danger' },
          { k: 'Replica lag', v: 'đỉnh 4 phút', tone: 'danger' },
          { k: 'Dung lượng trả OS', v: '0 byte', tone: 'danger' },
        ];
      },
    );
    r.step(
      {
        title: 'COMMIT: 80 triệu dead tuple, file không nhỏ đi',
        note: (
          <>
            <p>
              <code>DELETE 80000000</code>. Dòng biến mất với truy vấn mới, nhưng 10,4 GB vẫn nằm nguyên trong file dưới dạng{' '}
              <b>dead tuple</b>. Index cũng vẫn trỏ tới chúng: DELETE không động vào index, mỗi lần index scan gặp mục chết phải ghé heap mới
              biết là chết (rồi đánh dấu LP_DEAD cho lần sau).
            </p>
            <p>Phải đợi VACUUM dọn thì chỗ này mới tái sử dụng được.</p>
          </>
        ),
        code: at('DELETE FROM events'),
        log: log.ok('DELETE 80000000  (Time: 2104331 ms)'),
      },
      (s) => {
        s.bands[0] = 'dead';
        s.badge = { text: '80 triệu dead tuple · 10,4 GB vẫn chiếm chỗ', tone: 'danger' };
        s.term = {
          title: 'psql',
          lines: [
            { t: 'DELETE 80000000', tone: 'ok' },
            { t: 'Time: 2104331 ms (35:04)' },
            { t: '' },
            { t: 'SELECT n_live_tup, n_dead_tup FROM pg_stat_user_tables' },
            { t: part ? " WHERE relname = 'events_2024_11';" : " WHERE relname = 'events';" },
            { t: part ? ' n_live_tup | n_dead_tup' : ' n_live_tup | n_dead_tup' },
            { t: part ? '          0 |   80000000' : ' 1920000000 |   80000000', tone: 'danger' },
          ],
        };
      },
    );
    r.step(
      {
        title: part ? 'Autovacuum dọn events_2024_11' : 'Autovacuum không chạy, VACUUM tay mất hàng giờ',
        note: part ? (
          <>
            <p>
              Autovacuum kích hoạt khi dead tuple vượt <code>50 + 0,2 × số dòng</code> = 16 triệu với partition 80 triệu dòng: chạy ngay. Nó
              quét 10,4 GB heap và 2 index 2,5 GB của riêng partition này, mất khoảng 20–40 phút vì bị điều tiết I/O (cost-based delay),
              và sinh thêm vài GB WAL nữa.
            </p>
            <p>
              Trang cuối file trống hết nên VACUUM cắt bớt (truncate) file, trả đĩa cho OS. Kết quả cuối: một partition rỗng. Bạn đã tốn 35
              phút, ~14 GB WAL, replica trễ 4 phút để đạt đúng thứ mà <code>DROP TABLE</code> làm trong 1 giây.
            </p>
          </>
        ) : (
          <>
            <p>
              Ngưỡng autovacuum là <code>50 + 0,2 × số dòng</code> = <b>400 triệu</b> dead tuple với bảng 2 tỉ dòng. 80 triệu chưa tới, nên
              autovacuum <b>không chạy</b>: phải đặt ngưỡng riêng cho bảng hoặc chạy <code>VACUUM events</code> bằng tay.
            </p>
            <p>
              VACUUM phải quét heap phần có dead tuple, rồi quét <b>toàn bộ</b> từng index (45 + 45 + 62 GB) để gỡ mục chết. PostgreSQL 16
              với <code>maintenance_work_mem</code> mặc định 64 MB chỉ nhớ ~11 triệu TID mỗi lượt, nên quét cả 3 index khoảng 8 lượt: hàng
              giờ I/O. PostgreSQL 17 lưu TID gọn hơn nhiều (TidStore) nên thường xong trong 1 lượt, nhưng vẫn phải đọc hết 152 GB index.
            </p>
          </>
        ),
        code: at('DELETE FROM events'),
        log: part
          ? log.os('autovacuum: VACUUM public.events_2024_11  removed 80000000 tuples, truncated 1269531 pages')
          : [log.warn('autovacuum: threshold 400000050, n_dead_tup 80000000 → chưa chạy'), log.os('VACUUM (VERBOSE) events: index scans: 8 …')],
      },
      (s) => {
        s.clock = part ? '30/11/2026 11:40 UTC' : '30/11/2026 15:20 UTC';
        s.badge = { text: part ? 'autovacuum: dọn xong sau ~30 phút' : 'VACUUM: quét 152 GB index × nhiều lượt', tone: part ? 'kernel' : 'danger' };
        s.term = {
          title: 'psql: SELECT relid::regclass, phase, … FROM pg_stat_progress_vacuum',
          lines: part
            ? [
                { t: '   relid        |        phase        | index_vacuum_count' },
                { t: ' events_2024_11 | vacuuming indexes   |                  1' },
                { t: ' events_2024_11 | truncating heap     |                  1', tone: 'ok' },
                { t: '' },
                { t: 'LOG:  automatic vacuum of table "app.public.events_2024_11":' },
                { t: '      tuples: 80000000 removed, 0 remain', tone: 'ok' },
                { t: '      pages: 1269531 removed, 0 remain' },
              ]
            : [
                { t: ' relid  |       phase        | index_vacuum_count | max_dead_tuples' },
                { t: ' events | vacuuming indexes  |                  5 |        11184810', tone: 'danger' },
                { t: '' },
                { t: 'INFO:  vacuuming "app.public.events"' },
                { t: 'INFO:  finished vacuuming "app.public.events": index scans: 8', tone: 'danger' },
                { t: '       tuples: 80000000 removed, 1920000000 remain' },
                { t: '       pages: 0 removed, 31738281 remain', tone: 'danger' },
                { t: 'elapsed: 14109 s  (PostgreSQL 16, maintenance_work_mem=64MB)' },
              ],
        };
        s.metrics = part
          ? [
              { k: 'Tổng thời gian', v: '35 + ~30 phút' },
              { k: 'WAL sinh ra', v: '≈ 14 GB + vài GB', tone: 'danger' },
              { k: 'Replica lag', v: 'đỉnh 4 phút', tone: 'danger' },
              { k: 'Trả OS', v: 'heap 10,4 GB; index giữ 5 GB' },
            ]
          : [
              { k: 'Tổng thời gian', v: '35 phút + ~4 giờ' },
              { k: 'WAL sinh ra', v: '≈ 14 GB + vacuum', tone: 'danger' },
              { k: 'Replica lag', v: 'đỉnh 4 phút', tone: 'danger' },
              { k: 'Index phải quét', v: '152 GB × 8 lượt', tone: 'danger' },
              { k: 'Dung lượng trả OS', v: '0 byte', tone: 'danger' },
            ];
      },
    );
    r.step(
      {
        title: part ? 'Kết quả: một partition rỗng, đắt hơn cần thiết' : 'Kết quả: 10,4 GB lỗ hổng giữa bảng (bloat)',
        note: part ? (
          <>
            <p>
              Dữ liệu đã đi, nhưng cái giá: 35 phút giao dịch dài, ~14 GB WAL, replica trễ, autovacuum thêm nửa giờ. Nhân 13 tháng của lần dọn
              đầu: ~180 GB WAL. Partition rỗng vẫn còn đó, vẫn được planner xét. Chuyển Inputs sang <i>DROP PARTITION</i> để so.
            </p>
          </>
        ) : (
          <>
            <p>
              VACUUM chỉ đánh dấu 1,3 triệu trang đầu file là "còn chỗ trống" trong Free Space Map. File vẫn 260 GB: VACUUM thường chỉ cắt
              được trang trống ở <b>cuối</b> file, còn lỗ hổng này nằm ở đầu. Muốn trả đĩa phải <code>VACUUM FULL</code> (khoá cả bảng, chép
              lại 250 GB) hoặc <code>pg_repack</code>.
            </p>
            <p>
              Tệ hơn: INSERT mới sẽ lấp vào lỗ hổng ở đầu file, nên thứ tự vật lý không còn theo thời gian. Truy vấn theo khoảng{' '}
              <code>created_at</code> mất tính tuần tự, đọc ngẫu nhiên nhiều hơn. Và tháng sau lại thêm một lần DELETE 80 triệu dòng.
            </p>
          </>
        ),
        code: at('DELETE FROM events'),
        log: part ? log.warn('retention bằng DELETE: ~14 GB WAL/tháng') : log.warn("pg_table_size('events') = 260 GB (không đổi)"),
      },
      (s) => {
        s.bands[0] = part ? 'gone' : 'free';
        s.badge = part ? { text: 'partition rỗng · vẫn còn trong cây partition', tone: 'muted' } : { text: 'lỗ hổng 10,4 GB · file vẫn 260 GB', tone: 'danger' };
        s.term = {
          title: 'psql',
          lines: part
            ? [
                { t: "SELECT pg_size_pretty(pg_table_size('events_2024_11')) AS heap," },
                { t: "       pg_size_pretty(pg_indexes_size('events_2024_11')) AS idx;" },
                { t: '  heap |  idx' },
                { t: ' 40 kB | 5 GB   ← file index không tự co lại' },
                { t: '' },
                { t: 'Tổng chi phí cho 1 tháng: 35 phút DELETE + ~30 phút vacuum,' },
                { t: '≈ 14 GB WAL, replica trễ 4 phút', tone: 'danger' },
              ]
            : [
                { t: "SELECT pg_size_pretty(pg_table_size('events'));" },
                { t: ' 260 GB', tone: 'danger' },
                { t: '' },
                { t: "SELECT correlation FROM pg_stats WHERE tablename = 'events'" },
                { t: "   AND attname = 'created_at';" },
                { t: ' 0.999 → giảm dần khi INSERT mới lấp vào lỗ hổng đầu file', tone: 'danger' },
              ],
        };
      },
    );
  } else {
    /* ---------- DETACH + DROP ---------- */
    r.step(
      {
        title: 'DETACH PARTITION … CONCURRENTLY',
        note: (
          <>
            <p>
              Tháo <code>events_2024_11</code> khỏi cây partition. Không có <code>CONCURRENTLY</code>, DETACH cần khoá ACCESS EXCLUSIVE trên
              bảng cha: nó xếp hàng sau truy vấn dài nhất đang chạy, và mọi INSERT/SELECT tới sau phải xếp hàng sau nó. Một báo cáo 10 phút là
              đủ làm API đứng 10 phút.
            </p>
            <p>
              Bản <code>CONCURRENTLY</code> (PostgreSQL 14+) chỉ khoá SHARE UPDATE EXCLUSIVE trên bảng cha, chạy hai giao dịch: đánh dấu
              "đang tháo", đợi mọi truy vấn có thể còn nhìn thấy partition này kết thúc, rồi hoàn tất. App vẫn đọc ghi bình thường. Hai giới
              hạn: không chạy được trong transaction block, và không dùng được khi bảng có partition <code>DEFAULT</code>.
            </p>
          </>
        ),
        code: at('DETACH PARTITION'),
        log: log.os('ALTER TABLE events DETACH PARTITION events_2024_11 CONCURRENTLY'),
      },
      (s) => {
        s.bands[0] = 'detach';
        s.badge = { text: 'đợi truy vấn cũ xong · INSERT vẫn chạy', tone: 'dns' };
        s.term = {
          title: 'psql',
          lines: [
            { t: 'ALTER TABLE events DETACH PARTITION events_2024_11 CONCURRENTLY;' },
            { t: 'ALTER TABLE', tone: 'ok' },
            { t: 'Time: 1843 ms   (đợi 1 báo cáo đang đọc events kết thúc)' },
            { t: '' },
            { t: '-- nếu lệnh bị ngắt giữa chừng, partition ở trạng thái "detach pending":' },
            { t: 'ALTER TABLE events DETACH PARTITION events_2024_11 FINALIZE;' },
          ],
        };
        s.metrics = [
          { k: 'Khoá bảng cha', v: 'SHARE UPDATE EXCLUSIVE', tone: 'ok' },
          { k: 'INSERT/SELECT bị chặn', v: 'không', tone: 'ok' },
          { k: 'Thời gian', v: '1,8 s' },
        ];
      },
    );
    r.step(
      {
        title: 'DROP TABLE: xoá file, không đụng từng dòng',
        note: (
          <>
            <p>
              Sau khi tháo, <code>events_2024_11</code> là bảng độc lập không ai dùng. <code>DROP TABLE</code> xoá catalog và{' '}
              <b>unlink các file</b> của heap và index lúc commit: 10,4 GB + 5 GB trả lại cho hệ điều hành ngay, không có dead tuple, không
              cần VACUUM.
            </p>
            <p>
              Chi phí không phụ thuộc số dòng: 80 nghìn hay 80 triệu dòng đều như nhau. WAL chỉ là vài bản ghi nhỏ (bản ghi commit liệt kê
              file cần xoá), cỡ vài KB.
            </p>
          </>
        ),
        code: at('DROP TABLE events_2024_11'),
        log: log.ok('DROP TABLE events_2024_11 (Time: 212 ms)'),
      },
      (s) => {
        s.bands[0] = 'gone';
        s.badge = { text: 'trả 15,4 GB cho OS trong 0,2 giây', tone: 'ok' };
        s.term = {
          title: 'psql',
          lines: [
            { t: 'DROP TABLE events_2024_11;' },
            { t: 'DROP TABLE', tone: 'ok' },
            { t: 'Time: 212 ms' },
            { t: '' },
            { t: 'SELECT pg_size_pretty(pg_database_size(current_database()));' },
            { t: ' 368 GB   (trước đó: 384 GB)', tone: 'ok' },
          ],
        };
        s.metrics = [
          { k: 'Thời gian', v: '1,8 s + 0,2 s', tone: 'ok' },
          { k: 'WAL sinh ra', v: 'vài KB', tone: 'ok' },
          { k: 'Dead tuple', v: '0', tone: 'ok' },
          { k: 'Dung lượng trả OS', v: '15,4 GB ngay', tone: 'ok' },
        ];
      },
    );
    r.step(
      {
        title: 'Replica: phát lại một bản ghi, xong',
        note: (
          <>
            <p>
              Replica nhận bản ghi commit của DROP và tự unlink file của nó: lag gần như bằng 0. Một chi tiết vận hành: để xoá file, replica
              cần khoá ACCESS EXCLUSIVE trên <code>events_2024_11</code>. Nếu trên replica đang có truy vấn dài đọc đúng bảng đó, replay phải
              đợi; quá <code>max_standby_streaming_delay</code> (mặc định 30 s) thì truy vấn bị huỷ với lỗi "canceling statement due to
              conflict with recovery".
            </p>
            <p>Đó là lý do job dọn thường chạy giờ thấp điểm, sau khi các báo cáo đêm đã xong.</p>
          </>
        ),
        code: 'partman:@detach,@drop',
        log: log.ok('replica-a: replay_lag 00:00:00.004'),
      },
      (s) => {
        s.term = {
          title: 'psql',
          lines: [
            { t: 'SELECT application_name, replay_lag FROM pg_stat_replication;' },
            { t: ' application_name | replay_lag' },
            { t: ' replica-a        | 00:00:00.004', tone: 'ok' },
          ],
        };
        s.metrics = [...s.metrics, { k: 'Replica lag', v: '≈ 0', tone: 'ok' }];
      },
    );
    r.step(
      {
        title: 'So sánh: DROP vs DELETE cho 80 triệu dòng',
        note: (
          <>
            <p>
              Đây là lý do số một để partition bảng theo thời gian: <b>dọn dữ liệu cũ thành thao tác trên metadata</b>. Lần dọn đầu 13 tháng
              chỉ là 13 cặp lệnh, vài giây. Với DELETE, 13 tháng là ~1 tỉ dòng, ~180 GB WAL và nhiều giờ VACUUM.
            </p>
            <p>
              Muốn giữ dữ liệu cũ ở nơi rẻ hơn thay vì xoá hẳn? Sau DETACH, <code>pg_dump -t events_2024_11</code> hoặc{' '}
              <code>COPY … TO</code> ra Parquet trên object storage, rồi mới DROP.
            </p>
          </>
        ),
        code: 'partman:@retention,@detach,@drop',
        log: log.ok('retention: 1 partition dropped, 0 rows touched'),
      },
      (s) => {
        s.badge = null;
        s.term = {
          title: 'Một tháng (80 triệu dòng, 10,4 GB)',
          lines: [
            { t: '                     DELETE                DETACH + DROP' },
            { t: 'Thời gian            35 phút + vacuum      ~2 giây', tone: 'ok' },
            { t: 'WAL                  ≈ 14 GB               vài KB', tone: 'ok' },
            { t: 'Replica lag          vài phút              ≈ 0', tone: 'ok' },
            { t: 'Dead tuple           80 triệu              0', tone: 'ok' },
            { t: 'Trả đĩa cho OS       không (bảng đơn)      ngay lập tức', tone: 'ok' },
            { t: 'Khoá chặn app        không                 không (CONCURRENTLY)' },
            { t: 'Chi phí theo         số dòng               hằng số' },
          ],
        };
      },
    );
  }

  /* ---------- Partition tương lai ---------- */
  if (part) {
    r.step(
      {
        title: forget ? 'Job tạo partition trước: đã ngừng chạy từ tháng 8' : 'Job tạo trước 3 tháng partition',
        note: forget ? (
          <>
            <p>
              Partition không tự sinh ra. Job tạo trước partition là CronJob trên Kubernetes; khi chuyển cluster hồi tháng 8, nó không được
              chuyển theo. Partition cuối cùng có sẵn là <code>events_2026_11</code> (job tạo trước 3 tháng nên 3 tháng vừa qua vẫn ổn, không
              ai để ý). <b>Không có</b> <code>events_2026_12</code>.
            </p>
            <p>Không có cảnh báo nào, vì chưa có lỗi nào. Lỗi chỉ xuất hiện khi dòng đầu tiên của tháng 12 tới.</p>
          </>
        ) : (
          <>
            <p>
              Mỗi ngày job đảm bảo luôn có sẵn partition cho tháng này và 3 tháng tới (<code>CREATE TABLE IF NOT EXISTS … PARTITION OF</code>
              , chạy lại bao nhiêu lần cũng an toàn). <code>events_2026_12</code> đã tồn tại từ đầu tháng 9, rỗng, chờ sẵn.
            </p>
            <p>
              Tạo trước nhiều tháng còn có lý do khác: tạo partition cần khoá trên bảng cha, làm ban ngày lúc ít tải và có người trực tốt hơn
              làm đúng nửa đêm. <code>pg_partman</code> làm việc này với tham số <code>p_premake</code> (mặc định 4).
            </p>
          </>
        ),
        code: 'partman:@ensure,@create',
        log: forget ? log.warn('cronjob/partman: không tìm thấy (lần chạy cuối 2026-08-14)') : log.ok('partman: events_2026_12 … events_2027_02 đã có'),
      },
      (s) => {
        s.phase = 'Sang tháng mới';
        s.clock = '30/11/2026 23:59:58 UTC';
        s.bands[NEXT] = forget ? 'missing' : 'ready';
        s.badge = forget ? { text: 'không có partition cho 2026-12', tone: 'danger' } : { text: 'events_2026_12 sẵn sàng, rỗng', tone: 'ok' };
        s.term = {
          title: 'psql',
          lines: [
            { t: 'SELECT relid, pg_get_expr(c.relpartbound, c.oid)' },
            { t: "  FROM pg_partition_tree('events') JOIN pg_class c ON c.oid = relid" },
            { t: '  WHERE isleaf ORDER BY relid::text DESC LIMIT 2;' },
            ...(forget
              ? [
                  { t: ' events_2026_11 | FOR VALUES FROM (2026-11-01) TO (2026-12-01)', tone: 'danger' as Tone },
                  { t: ' events_2026_10 | FOR VALUES FROM (2026-10-01) TO (2026-11-01)' },
                ]
              : [
                  { t: ' events_2027_02 | FOR VALUES FROM (2027-02-01) TO (2027-03-01)', tone: 'ok' as Tone },
                  { t: ' events_2027_01 | FOR VALUES FROM (2027-01-01) TO (2027-02-01)' },
                ]),
          ],
        };
        s.metrics = [
          { k: 'Partition tương lai', v: forget ? '0' : '3 (tới 2027-02)', tone: forget ? 'danger' : 'ok' },
          { k: 'Job lần chạy cuối', v: forget ? '14/08/2026' : 'hôm nay 03:15', tone: forget ? 'danger' : 'ok' },
        ];
      },
    );
    r.step(
      {
        title: '00:00:00: dòng đầu tiên của tháng 12',
        note: (
          <>
            <p>
              Đồng hồ qua nửa đêm UTC. INSERT đầu tiên mang <code>created_at = 2026-12-01 00:00:00.004+00</code>. Tuple routing tìm partition
              có khoảng chứa giá trị này.
            </p>
            <p>
              Chú ý "nửa đêm" là theo múi giờ lúc tạo partition: cận <code>'2026-12-01'</code> của cột timestamptz được hiểu theo{' '}
              <code>TimeZone</code> của phiên chạy lệnh CREATE. Job chạy UTC thì ranh giới là 07:00 sáng giờ Việt Nam.
            </p>
          </>
        ),
        code: forget ? at('-- Tạo trước partition', 'FOR VALUES FROM (\'2026-12-01\')', ln('-- Tạo trước partition')) : at("CREATE TABLE events_2026_12", "TO ('2027-01-01')"),
        log: log.app('INSERT INTO events … created_at=2026-12-01 00:00:00.004+00'),
      },
      (s) => {
        s.clock = '01/12/2026 00:00:00 UTC';
        s.ins = { label: '2026-12-01 00:00:00', to: NEXT, tone: 'app', visible: true };
      },
    );
    r.step(
      {
        title: forget ? 'ERROR: no partition of relation "events" found for row' : 'Dòng vào events_2026_12, không ai biết đã sang tháng',
        note: forget ? (
          <>
            <p>
              Không partition nào nhận giá trị này, INSERT <b>thất bại</b>. Không chỉ một dòng: <b>mọi</b> INSERT từ giây này đều lỗi, khoảng
              60 dòng/giây lúc nửa đêm. App trả 500, hoặc tệ hơn, nuốt lỗi và mất event. Người trực bị gọi dậy; tới khi tạo được partition
              (~20 phút) đã có hơn 70 nghìn event bị từ chối.
            </p>
            <p>
              Partition <code>DEFAULT</code> có đỡ được không? Có, dòng sẽ rơi vào đó thay vì lỗi. Nhưng sau đó muốn tạo{' '}
              <code>events_2026_12</code>, PostgreSQL phải quét partition DEFAULT và báo lỗi nếu nó chứa dòng thuộc tháng 12: phải chuyển dữ
              liệu ra trước. DEFAULT còn chặn <code>DETACH … CONCURRENTLY</code>. Nó che lỗi chứ không thay được job tạo trước.
            </p>
          </>
        ) : (
          <>
            <p>
              Dòng vào <code>events_2026_12</code>. Từ giờ index nóng là index của partition mới (gần như rỗng), partition tháng 11 thành dữ
              liệu "nguội": không còn INSERT, VACUUM xong một lần là các trang all-visible, Index Only Scan không còn Heap Fetches.
            </p>
            <p>Đây là trạng thái bạn muốn: sang tháng là sự kiện không ai phải nhớ.</p>
          </>
        ),
        code: forget ? at('-- Tạo trước partition') : at("CREATE TABLE events_2026_12", "TO ('2027-01-01')"),
        log: forget
          ? [
              log.warn('ERROR:  no partition of relation "events" found for row'),
              log.warn('DETAIL:  Partition key of the failing row contains (created_at) = (2026-12-01 00:00:00.004+00).'),
            ]
          : log.ok('INSERT 0 1 → events_2026_12'),
      },
      (s) => {
        s.clock = forget ? '01/12/2026 00:00:01 UTC' : '01/12/2026 00:00:00 UTC';
        s.ins.tone = forget ? 'danger' : 'ok';
        s.bands[CUR] = 'live';
        if (!forget) s.bands[NEXT] = 'new';
        s.badge = forget ? { text: 'mọi INSERT đều lỗi · ~60 dòng/s', tone: 'danger' } : { text: 'tháng 12 đang ghi vào partition mới', tone: 'ok' };
        s.term = forget
          ? {
              title: 'log ứng dụng',
              lines: [
                { t: '00:00:00.004 ERROR: no partition of relation "events" found for row', tone: 'danger' },
                { t: '00:00:00.004 DETAIL: Partition key of the failing row contains', tone: 'danger' },
                { t: '             (created_at) = (2026-12-01 00:00:00.004+00).', tone: 'danger' },
                { t: '00:00:00.019 ERROR: no partition of relation "events" found for row', tone: 'danger' },
                { t: '00:00:00.031 ERROR: no partition of relation "events" found for row', tone: 'danger' },
                { t: '... 3.600 lỗi/phút ...', tone: 'danger' },
                { t: '00:03:00 ALERT: events_insert_errors_total tăng vọt → gọi người trực' },
              ],
            }
          : {
              title: 'psql',
              lines: [
                { t: "INSERT INTO events (user_id, type) VALUES (7, 'login')" },
                { t: '  RETURNING tableoid::regclass, created_at;' },
                { t: '    tableoid    |       created_at' },
                { t: ' events_2026_12 | 2026-12-01 00:00:00.004+00', tone: 'ok' },
              ],
            };
        s.metrics = forget
          ? [
              { k: 'INSERT lỗi', v: '~60 / giây', tone: 'danger' },
              { k: 'Event bị từ chối', v: '> 70 nghìn (20 phút)', tone: 'danger' },
              { k: 'Partition tương lai', v: '0', tone: 'danger' },
            ]
          : [
              { k: 'INSERT lỗi', v: '0', tone: 'ok' },
              { k: 'Partition tương lai', v: '2 (tới 2027-02)', tone: 'ok' },
            ];
      },
    );
    r.step(
      {
        title: forget ? 'Chữa cháy và chặn tái diễn' : 'Giám sát: đừng tin job, hãy đếm partition',
        note: forget ? (
          <>
            <p>
              Chữa: tạo ngay <code>events_2026_12</code> (và vài tháng sau), INSERT chạy lại. Event bị từ chối chỉ cứu được nếu app ghi qua
              hàng đợi có retry (Kafka, outbox); ghi thẳng thì mất.
            </p>
            <p>
              Chặn tái diễn: (1) chạy lại job, tạo trước ít nhất 3 tháng; (2) <b>cảnh báo theo trạng thái</b>, không theo job: đếm số partition
              có cận trên ở tương lai, dưới 2 là báo động, cả tuần trước khi có lỗi; (3) cảnh báo khi job không chạy thành công quá 2 ngày.
            </p>
          </>
        ) : (
          <>
            <p>
              Job có thể chết lặng lẽ (cluster mới, secret hết hạn, ai đó tắt CronJob). Cảnh báo nên đo <b>trạng thái</b>: số partition có cận
              trên ở tương lai. Dưới 2 là báo động, còn cả tháng để sửa. Thêm cảnh báo khi job không thành công quá 2 ngày.
            </p>
            <p>Bật Inputs "Quên tạo partition tháng tới" để xem chuyện gì xảy ra khi thiếu lớp bảo vệ này.</p>
          </>
        ),
        code: at('-- Tạo trước partition', "TO ('2027-01-01')"),
        log: forget ? log.ok('CREATE TABLE events_2026_12 PARTITION OF events … → INSERT hoạt động lại') : log.ok('alert: future_partitions=2 (ngưỡng < 2)'),
      },
      (s) => {
        if (forget) {
          s.clock = '01/12/2026 00:21 UTC';
          s.bands[NEXT] = 'new';
          s.ins.tone = 'ok';
          s.badge = { text: 'đã tạo events_2026_12 · INSERT chạy lại', tone: 'ok' };
        } else s.ins.visible = false;
        s.term = {
          title: 'Truy vấn cho cảnh báo (Prometheus sql_exporter)',
          lines: [
            { t: 'SELECT count(*) AS future_partitions' },
            { t: "  FROM pg_partition_tree('events') t JOIN pg_class c ON c.oid = t.relid" },
            { t: '  WHERE t.isleaf' },
            { t: "    AND substring(pg_get_expr(c.relpartbound, c.oid)" },
            { t: "        FROM 'TO \\(''(.*)''\\)')::timestamptz > now();" },
            { t: forget ? ' future_partitions = 3 (sau khi sửa)' : ' future_partitions = 2', tone: 'ok' },
          ],
        };
      },
    );
  } else {
    r.step(
      {
        title: 'Bảng đơn: sang tháng không cần chuẩn bị gì',
        note: (
          <>
            <p>
              Đây là điểm cộng thật của bảng đơn: nửa đêm 30/11 không có gì phải tạo trước. INSERT tháng 12 vẫn vào cuối file (hoặc lấp vào lỗ
              hổng mà VACUUM để lại). Tuỳ chọn "Quên tạo partition" không có ý nghĩa ở đây.
            </p>
            <p>Partition đổi sự đơn giản này lấy một job phải chạy đều và phải được giám sát.</p>
          </>
        ),
        code: at('CREATE TABLE events ('),
        log: log.ok('INSERT 0 1 (created_at=2026-12-01 00:00:00.004+00)'),
      },
      (s) => {
        s.phase = 'Sang tháng mới';
        s.clock = '01/12/2026 00:00:00 UTC';
        s.bands[CUR] = 'live';
        s.bands[NEXT] = 'hot';
        s.badge = null;
        s.ins = { label: '2026-12-01 00:00:00', to: NEXT, tone: 'ok', visible: true };
        s.term = {
          title: 'psql',
          lines: [
            { t: "INSERT INTO events (user_id, type) VALUES (7, 'login');" },
            { t: 'INSERT 0 1', tone: 'ok' },
          ],
        };
        s.metrics = [
          { k: 'INSERT lỗi', v: '0', tone: 'ok' },
          { k: 'Việc phải nhớ', v: 'không' },
        ];
      },
    );
  }

  /* ---------- Partition ≠ sharding ---------- */
  r.step(
    {
      title: 'Partition không phải sharding',
      note: (
        <>
          <p>
            25 partition vẫn nằm trên <b>một máy</b>: chung CPU, RAM, đĩa, chung một luồng WAL và một primary nhận mọi lệnh ghi. Partition giúp{' '}
            <b>quản lý</b> bảng lớn (dọn dữ liệu, VACUUM, index vừa RAM, pruning), không tăng sức ghi vượt quá một máy.
          </p>
          <p>
            Khi một máy không gánh nổi lượng ghi hoặc dung lượng (vài TB trở lên, hàng chục nghìn ghi/giây), mới cần{' '}
            <a href="#/lesson/sharding">sharding</a>: chia dữ liệu sang nhiều máy theo shard key, kèm truy vấn xuyên shard, resharding và giao
            dịch phân tán. Hai kỹ thuật hay dùng cùng nhau: mỗi shard lại partition theo thời gian.
          </p>
        </>
      ),
      code: part ? at('PARTITION BY RANGE', undefined, PART_FROM) : at('CREATE TABLE events ('),
      log: log.os('1 primary · 1 WAL stream · 25 partition'),
    },
    (s) => {
      s.ins.visible = false;
      s.badge = { text: 'tất cả trên 1 máy, 1 luồng WAL', tone: 'muted' };
    },
  );

  /* ---------- Tổng kết ---------- */
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Cấu trúc <b>{part ? 'partition theo tháng' : 'bảng đơn'}</b>, truy vấn{' '}
            <b>{query === 'range' ? 'có điều kiện thời gian' : 'chỉ theo user_id'}</b>, dọn bằng <b>{cleanup === 'drop' ? 'DETACH + DROP' : 'DELETE'}</b>
            {part ? (forget ? ', quên tạo partition tháng 12' : ', partition tương lai được tạo trước') : ''}.
          </p>
          <ul>
            <li>Partition đáng làm khi bảng lớn (≥ 100 GB) và có vòng đời theo thời gian: dọn bằng DROP thay vì DELETE là lợi ích lớn nhất.</li>
            <li>Truy vấn có khoá partition được pruning; truy vấn thiếu khoá phải quét mọi partition và chậm hơn bảng đơn.</li>
            <li>PRIMARY KEY/UNIQUE phải chứa khoá partition. Partition phải được tạo trước và giám sát.</li>
          </ul>
          <p>
            Thử đổi Inputs: <i>bảng đơn + DELETE</i> để thấy WAL và VACUUM; <i>chỉ theo user_id</i> để thấy cái giá của partition;{' '}
            <i>quên tạo partition</i> để thấy sự cố nửa đêm.
          </p>
        </>
      ),
      code: part ? at('-- Cách 2', 'FOR VALUES FROM (\'2026-11-01\')') : at('-- Cách 1', ');'),
      log: log.ok('done'),
    },
    (s) => {
      s.badge = null;
      s.phase = 'Tổng kết';
      s.term = {
        title: 'Kết quả của lựa chọn này',
        lines: [
          { t: `Truy vấn:     ${ex.exec} (${ex.scanned})`, tone: part && query === 'user' ? 'danger' : 'ok' },
          { t: `Dọn 1 tháng:  ${cleanup === 'drop' ? '~2 giây, vài KB WAL' : '35 phút + vacuum, ~14 GB WAL'}`, tone: cleanup === 'drop' ? 'ok' : 'danger' },
          {
            t: `Sang tháng:   ${!part ? 'không cần làm gì' : forget ? 'INSERT lỗi ~20 phút' : 'êm, partition có sẵn'}`,
            tone: part && forget ? 'danger' : 'ok',
          },
        ],
      };
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const CELL_W = 64;
const CELL_H = 52;
const cellX = (i: number) => 34 + (i % 13) * 69;
const cellY = (i: number) => 94 + Math.floor(i / 13) * 58;

const BAND: Record<Band, { tone: Tone; text: string; dash?: boolean; dim?: boolean; bold?: boolean }> = {
  live: { tone: 'muted', text: '80 tr' },
  hot: { tone: 'app', text: 'đang ghi', bold: true },
  scan: { tone: 'app', text: 'quét', bold: true },
  pruned: { tone: 'muted', text: 'bỏ qua', dim: true },
  del: { tone: 'danger', text: 'DELETE…', bold: true },
  dead: { tone: 'danger', text: 'dead', dash: true },
  free: { tone: 'muted', text: 'lỗ hổng', dash: true },
  detach: { tone: 'dns', text: 'DETACH', bold: true },
  gone: { tone: 'muted', text: 'đã xoá', dash: true, dim: true },
  future: { tone: 'muted', text: 'tự lớn', dash: true },
  ready: { tone: 'ok', text: 'rỗng', dash: true },
  missing: { tone: 'danger', text: 'THIẾU', dash: true, bold: true },
  new: { tone: 'ok', text: 'đang ghi', bold: true },
};

const mono: CSSProperties = { fontFamily: 'var(--mono)', fontSize: 11, lineHeight: '15px', whiteSpace: 'pre', overflow: 'hidden' };

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const part = inputs.layout !== 'single';
  const ins = s.ins;
  const insX = Math.min(800, Math.max(250, cellX(ins.to) + CELL_W / 2));

  return (
    <Stage label="Mô phỏng partition bảng events">
      <Label x={20} y={30} size={18} weight={700}>
        {part ? 'events: partition theo tháng' : 'events: bảng đơn'}
      </Label>
      <Pill x={470} y={14} text={s.phase} tone="dns" anchor="middle" />
      <Label x={940} y={30} size={14} anchor="end" mono>
        {s.clock}
      </Label>

      <Box
        x={20}
        y={44}
        w={920}
        h={178}
        tone={part ? 'kernel' : 'hw'}
        title={part ? 'events (bảng cha) · PARTITION BY RANGE (created_at)' : 'events · một heap, các tháng nối đuôi nhau'}
        sub={part ? 'mỗi ô là một bảng thật: file heap + index riêng' : 'mỗi ô là vùng trang của một tháng trong cùng một file'}
      />
      {s.badge && <Pill x={760} y={52} text={s.badge.text} tone={s.badge.tone} anchor="middle" />}
      {!part && (
        <rect x={28} y={88} width={904} height={126} rx={8} className="tone-hw" style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.5 }} />
      )}

      {MONTHS.map((m, i) => {
        const st = BAND[s.bands[i]];
        const x = cellX(i);
        const y = cellY(i);
        return (
          <g key={m} className={`tone-${st.tone}`} opacity={st.dim ? 0.38 : 1}>
            <rect
              x={x}
              y={y}
              width={CELL_W}
              height={CELL_H}
              rx={part ? 7 : 2}
              style={{
                fill: st.tone === 'muted' && !st.bold ? 'var(--bg)' : 'var(--tone-bg)',
                stroke: 'var(--tone)',
                strokeWidth: st.bold ? 2.6 : 1.3,
                strokeDasharray: st.dash || (!part && st.tone === 'muted') ? '4 3' : undefined,
                transition: 'all var(--dur)',
              }}
            />
            {s.bands[i] === 'dead' && (
              <g style={{ stroke: 'var(--tone)', strokeWidth: 1, opacity: 0.45 }}>
                {[10, 24, 38, 52].map((d) => (
                  <line key={d} x1={x + d} y1={y + 2} x2={x + d - 10} y2={y + CELL_H - 2} />
                ))}
              </g>
            )}
            <text x={x + CELL_W / 2} y={y + 20} textAnchor="middle" fontSize={11.5} className="mono" fontWeight={i === CUR || i === NEXT ? 700 : 500}>
              {m}
            </text>
            <text x={x + CELL_W / 2} y={y + 39} textAnchor="middle" fontSize={10.5} className="mono" style={{ fill: 'var(--tone)' }}>
              {s.bands[i] === 'future' && part ? 'chưa có' : st.text}
            </text>
          </g>
        );
      })}

      <Label x={20} y={243} size={13} tone="muted">
        INSERT từ app
      </Label>
      {ins.visible && <Wire from={[insX, 226]} to={[cellX(ins.to) + CELL_W / 2, cellY(ins.to) + CELL_H]} tone={ins.tone} dashed />}
      <Packet
        key="ins"
        x={insX}
        y={238}
        visible={ins.visible}
        layers={[
          { text: 'INSERT', tone: ins.tone },
          { text: ins.label, tone: 'kernel' },
        ]}
      />

      <Html x={20} y={256} w={572} h={276}>
        <div
          style={{
            height: '100%',
            border: '1.5px solid var(--line-2)',
            borderRadius: 10,
            background: 'var(--panel-2)',
            padding: '5px 10px',
            overflow: 'hidden',
          }}
        >
          <div style={{ fontSize: 14, color: 'var(--muted)', marginBottom: 3 }}>{s.term.title}</div>
          {s.term.lines.map((l, i) => (
            <div key={i} style={{ ...mono, color: l.tone ? `var(--c-${l.tone})` : undefined, fontWeight: l.tone && l.tone !== 'muted' ? 600 : 400 }}>
              {l.t || ' '}
            </div>
          ))}
        </div>
      </Html>
      <Html x={606} y={256} w={334} h={276}>
        <MiniTable
          title="Số đo"
          tone="app"
          head={['Chỉ số', 'Giá trị']}
          rows={s.metrics.map((m) => [m.k, <b key="v" style={{ color: m.tone ? `var(--c-${m.tone})` : undefined }}>{m.v}</b>])}
          empty="(chưa có)"
        />
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần partition?</h2>
      <p>
        Bảng sự kiện, log, giao dịch, số đo… có chung một hình dạng: chỉ thêm vào, truy vấn chủ yếu dữ liệu gần đây, và dữ liệu cũ phải bị
        bỏ đi theo chính sách lưu trữ. Khi bảng như vậy lên tới vài trăm GB, ba thứ bắt đầu đau: <b>xoá dữ liệu cũ</b> bằng DELETE sinh WAL
        khổng lồ và bloat; <b>VACUUM</b> cả bảng mất hàng giờ; <b>index</b> quá lớn không vừa RAM làm INSERT chậm dần. Partition chia bảng
        thành nhiều bảng con theo thời gian để mỗi việc đó chỉ đụng tới phần cần đụng.
      </p>

      <h2>Cách hoạt động</h2>
      <ul>
        <li>
          <b>Bảng cha</b> khai báo <code>PARTITION BY RANGE (created_at)</code> và không chứa dòng nào. Mỗi partition là bảng thật với cận{' '}
          <code>FROM … TO …</code> (gồm cận dưới, không gồm cận trên). Ngoài RANGE còn có LIST (theo vùng, tenant) và HASH.
        </li>
        <li>
          <b>Tuple routing</b>: INSERT/COPY vào bảng cha được chuyển tới đúng partition. UPDATE đổi khoá partition sẽ chuyển dòng sang
          partition khác (thực chất là xoá + thêm).
        </li>
        <li>
          <b>Partition pruning</b>: planner loại partition không thể chứa kết quả. Với hằng số thì loại lúc lập kế hoạch; với tham số, hàm
          stable như <code>now()</code> hay generic plan thì loại lúc bắt đầu thực thi (EXPLAIN in <code>Subplans Removed: N</code>). Điều kiện
          phải so trực tiếp cột khoá.
        </li>
        <li>
          <b>Index</b> tạo trên bảng cha được tự tạo trên mọi partition hiện có và sau này. Không có index toàn cục, nên PRIMARY KEY/UNIQUE phải
          chứa khoá partition.
        </li>
        <li>
          <b>Vòng đời</b>: <code>DETACH PARTITION … CONCURRENTLY</code> (PostgreSQL 14+) tháo partition mà không chặn app, rồi{' '}
          <code>DROP TABLE</code> xoá file. <code>ATTACH PARTITION</code> gắn bảng có sẵn vào (khoá SHARE UPDATE EXCLUSIVE trên bảng cha; nếu
          bảng con đã có CHECK constraint khớp cận thì bỏ qua bước quét kiểm tra).
        </li>
      </ul>

      <h2>So sánh</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Bảng đơn</th>
            <th>Partition theo tháng</th>
            <th>Sharding</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Số máy</td>
            <td>1</td>
            <td>1</td>
            <td>nhiều</td>
          </tr>
          <tr>
            <td>Truy vấn có khoá</td>
            <td>nhanh (index)</td>
            <td>nhanh, pruning</td>
            <td>nhanh, đi 1 shard</td>
          </tr>
          <tr>
            <td>Truy vấn thiếu khoá</td>
            <td>nhanh (1 index)</td>
            <td>chậm hơn: N index</td>
            <td>scatter-gather qua mạng</td>
          </tr>
          <tr>
            <td>Bỏ dữ liệu cũ</td>
            <td>DELETE: WAL, bloat</td>
            <td>DROP: tức thì</td>
            <td>tuỳ từng shard</td>
          </tr>
          <tr>
            <td>UNIQUE tuỳ ý</td>
            <td>có</td>
            <td>phải chứa khoá partition</td>
            <td>phải chứa shard key</td>
          </tr>
          <tr>
            <td>Tăng sức ghi</td>
            <td>không</td>
            <td>không (chỉ index nhỏ hơn)</td>
            <td>có</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp & hiểu nhầm</h2>
      <ul>
        <li>
          <b>"Partition cho nhanh"</b>. Truy vấn có index tốt trên bảng đơn đã nhanh; partition chủ yếu giúp vòng đời dữ liệu và bảo trì. Truy
          vấn thiếu khoá partition còn chậm đi.
        </li>
        <li>
          <b>Quá nhiều partition</b>. Hàng nghìn partition (theo ngày, theo giờ) làm planning chậm, tốn bộ nhớ relcache mỗi backend, và tranh
          chấp lock manager. Giữ ở vài chục tới vài trăm.
        </li>
        <li>
          <b>Quên tạo partition tương lai</b>: INSERT lỗi đúng lúc sang kỳ. Tạo trước vài kỳ và cảnh báo theo số partition tương lai.
        </li>
        <li>
          <b>Dựa vào DEFAULT partition</b> để che lỗi: dữ liệu dồn vào đó, tạo partition mới bị chặn vì DEFAULT chứa dòng thuộc khoảng mới, và
          không dùng được DETACH CONCURRENTLY.
        </li>
        <li>
          <b>Hàm trên cột khoá</b> (<code>created_at::date = …</code>, <code>date_trunc(…)</code>) làm mất pruning.
        </li>
        <li>
          <b>Múi giờ</b>: cận của cột timestamptz hiểu theo TimeZone của phiên tạo partition. Job và người tạo tay dùng múi giờ khác nhau sẽ ra
          cận lệch và lỗi "would overlap partition".
        </li>
        <li>
          <b>Nhầm partition với sharding</b>: mọi partition vẫn ở một máy, chung một primary.
        </li>
      </ul>

      <h2>Chuyển bảng đang chạy sang partition</h2>
      <p>
        Không có lệnh "ALTER TABLE … PARTITION BY". Cách phổ biến: tạo bảng cha mới, gắn bảng cũ vào làm một partition lớn cho quá khứ (thêm
        CHECK constraint trước với <code>NOT VALID</code> rồi <code>VALIDATE</code> để ATTACH không phải quét dưới khoá), đổi tên trong một
        giao dịch ngắn, từ đó dữ liệu mới vào partition tháng. Phần cũ hết hạn dần rồi DROP cả khối. Xem thêm{' '}
        <a href="#/lesson/zero-downtime-migration">migration không downtime</a>.
      </p>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`\\d+ events                                    -- khoá partition, danh sách partition
SELECT * FROM pg_partition_tree('events');   -- cây partition, isleaf, level
EXPLAIN (ANALYZE, BUFFERS) SELECT ...;       -- partition nào bị quét, Subplans Removed
SELECT relname, n_live_tup, n_dead_tup, last_autovacuum
  FROM pg_stat_user_tables WHERE relname LIKE 'events%';
SELECT * FROM pg_stat_progress_vacuum;       -- VACUUM đang ở pha nào
SELECT application_name, replay_lag FROM pg_stat_replication;

-- pg_partman 5.x: tạo trước 4 kỳ, giữ 12 tháng
SELECT partman.create_parent(p_parent_table => 'public.events',
       p_control => 'created_at', p_interval => '1 month', p_premake => 4);
UPDATE partman.part_config SET retention = '12 months', retention_keep_table = false
 WHERE parent_table = 'public.events';`}</code>
      </pre>
      <p>
        Bài liên quan: <a href="#/lesson/query-planner">Query planner</a> (đọc EXPLAIN), <a href="#/lesson/indexing">Index</a>,{' '}
        <a href="#/lesson/mvcc">MVCC</a> (vì sao DELETE để lại dead tuple), <a href="#/lesson/replication">Replication</a> (replica lag),{' '}
        <a href="#/lesson/sharding">Sharding</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'table-partitioning',
  section: 'db',
  order: 525,
  level: 'Middle',
  title: 'Partition bảng: chia bảng lớn theo thời gian',
  short: 'Partitioning',
  summary:
    'Bảng sự kiện 2 tỉ dòng chia theo tháng: truy vấn chỉ quét partition cần (pruning), xoá dữ liệu cũ bằng DROP thay vì DELETE, và bẫy khi WHERE không có khoá partition.',
  code: [
    { name: 'events.sql', lang: 'sql', source: SQL, caption: 'Hai cách tổ chức bảng events, truy vấn và dọn dữ liệu (PostgreSQL 16–17)' },
    { name: 'partman', lang: 'go', source: '', variants: JOB, caption: 'Job hằng ngày: tạo trước partition, tháo và xoá partition cũ' },
  ],
  inputs: [
    {
      key: 'layout',
      label: 'Cấu trúc bảng',
      type: 'select',
      options: [
        { value: 'monthly', label: 'Partition theo tháng' },
        { value: 'single', label: 'Bảng đơn' },
      ],
    },
    {
      key: 'query',
      label: 'Truy vấn của API',
      type: 'select',
      options: [
        { value: 'range', label: 'Theo user + 30 ngày gần nhất' },
        { value: 'user', label: 'Chỉ theo user_id' },
      ],
    },
    {
      key: 'cleanup',
      label: 'Dọn tháng cũ nhất',
      type: 'select',
      options: [
        { value: 'drop', label: 'DETACH + DROP partition' },
        { value: 'delete', label: 'DELETE … WHERE created_at <' },
      ],
    },
    { key: 'forget', label: 'Quên tạo partition tháng tới', type: 'toggle', hint: 'Job tạo trước partition đã ngừng chạy' },
  ],
  defaults: { layout: 'monthly', query: 'range', cleanup: 'drop', forget: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'kernel', label: 'Bảng cha partition' },
    { tone: 'app', label: 'Đang ghi / đang quét' },
    { tone: 'ok', label: 'Partition tạo sẵn / thao tác rẻ' },
    { tone: 'danger', label: 'DELETE, dead tuple, lỗi' },
    { tone: 'dns', label: 'Đang DETACH' },
  ],
};

export default lesson;
