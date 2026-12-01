import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Storage = 'row' | 'column';
type Query = 'report' | 'point' | 'update';
type Panel = 'cols' | 'metrics' | 'oltp' | 'codec' | 'vector' | 'mut' | 'matrix' | 'plan';
type ArchFocus = 'two' | 'replica' | 'cdc' | 'batch' | 'insert' | 'save' | 'lake' | 'all';

interface Metric {
  label: string;
  bytes: number;
  bytesText: string;
  time: string;
  tone: Tone;
}

interface S {
  view: 'store' | 'arch';
  panel: Panel;
  /** Làm nổi các cột câu truy vấn cần. */
  needed: boolean;
  /** Lưu theo hàng: số trang (trong 6 trang vẽ) đã quét. */
  pagesRead: number;
  /** Lưu theo hàng: hiện 4 worker của Parallel Seq Scan. */
  workers: boolean;
  /** Lưu theo hàng: đã đi xuống B-tree tới tầng nào (0 = không hiện). */
  btree: number;
  /** Lưu theo hàng: tô trang heap chứa dòng cần tìm. */
  targetPage: boolean;
  /** Lưu theo hàng: đã ghi phiên bản mới của dòng (UPDATE). */
  newVersion: boolean;
  /** Lưu theo cột: bỏ qua khối không thoả WHERE. */
  pruned: boolean;
  compressed: boolean;
  vector: boolean;
  /** Lưu theo cột: một granule cắt ngang 20 file (tra một đơn). */
  band: boolean;
  rewrite: 'none' | 'mutation' | 'insert';
  scan: number;
  scanMax: number;
  scanText: string;
  metrics: Metric[];
  /** Các ô đã lộ trong bảng so sánh 3 truy vấn × 2 cách lưu. */
  matrix: string[];
  arch: ArchFocus;
  msg: string;
  msgTone: Tone;
}

const ID = '912345678';
const PAGE_OF_ID = '22.808.641';

/* ---- Chi phí ước lượng cho từng tổ hợp (máy 16 core, NVMe, đĩa lạnh) ---- */
interface Cost {
  bytes: number;
  bytesText: string;
  time: string;
  short: string;
}
function cost(st: Storage, q: Query, z: boolean): Cost {
  if (q === 'report') {
    if (st === 'row')
      return z
        ? { bytes: 100e9, bytesText: '100 GB từ đĩa (200 GB sau giải nén)', time: '≈ 2 phút 50 giây', short: '100 GB · 2 ph 50 s' }
        : { bytes: 200e9, bytesText: '200 GB', time: '≈ 2 phút 47 giây', short: '200 GB · 2 ph 47 s' };
    return z
      ? { bytes: 0.8e9, bytesText: '≈ 0,8 GB (3 GB trước nén)', time: '≈ 0,5 giây', short: '0,8 GB · 0,5 s' }
      : { bytes: 3e9, bytesText: '3 GB', time: '≈ 1,6 giây', short: '3 GB · 1,6 s' };
  }
  if (q === 'point') {
    if (st === 'row') return { bytes: 40e3, bytesText: '5 trang = 40 KB', time: '≈ 0,1 ms', short: '40 KB · 0,1 ms' };
    return z
      ? { bytes: 0.4e6, bytesText: '≈ 0,4 MB (20 khối nén)', time: '≈ 15 ms', short: '0,4 MB · 15 ms' }
      : { bytes: 1.2e6, bytesText: '≈ 1,2 MB', time: '≈ 15 ms', short: '1,2 MB · 15 ms' };
  }
  if (st === 'row') return { bytes: 25e3, bytesText: '3 trang bẩn + 0,5 KB WAL', time: '≈ 1 ms', short: '3 trang · 1 ms' };
  return z
    ? { bytes: 4e6, bytesText: 'ghi lại ≈ 4 MB (23 MB trước nén)', time: 'vài giây, chạy nền', short: 'ghi 4 MB · vài s' }
    : { bytes: 23e6, bytesText: 'ghi lại 23 MB', time: 'vài giây, chạy nền', short: 'ghi 23 MB · vài s' };
}

const ST_NAME: Record<Storage, string> = { row: 'Theo hàng (PostgreSQL)', column: 'Theo cột (ClickHouse)' };
const Q_NAME: Record<Query, string> = { report: 'Báo cáo tổng hợp', point: 'Tra một đơn theo id', update: 'Cập nhật một dòng' };

/* ---------------- Code ---------------- */

const PG_SQL = `-- PostgreSQL 17: DB giao dịch (OLTP), lưu theo hàng (heap, trang 8 KB)
CREATE TABLE orders (
  id           bigint PRIMARY KEY,               -- B-tree orders_pkey
  customer_id  bigint NOT NULL,
  status       text NOT NULL,                    -- 'paid', 'shipped', 'refunded'…
  amount       numeric(12,2) NOT NULL,
  created_at   timestamptz NOT NULL,
  updated_at   timestamptz NOT NULL
  -- … 14 cột nữa: địa chỉ giao, phí ship, mã giảm giá, kênh bán…
);
CREATE INDEX orders_updated_at_idx ON orders (updated_at);

-- (1) Báo cáo doanh thu theo tháng: dashboard tài chính
SET max_parallel_workers_per_gather = 4;
EXPLAIN (ANALYZE, BUFFERS)
SELECT date_trunc('month', created_at) AS month, sum(amount)
FROM orders
WHERE created_at >= '2026-01-01'
GROUP BY 1;
-- Finalize HashAggregate
--   ->  Gather  (Workers Launched: 4)
--         ->  Partial HashAggregate
--               ->  Parallel Seq Scan on orders
--                     Filter: (created_at >= '2026-01-01 00:00:00+07')
--                     Buffers: read ≈ 26,2 triệu trang (≈ 200 GB)

-- (2) Tra một đơn: app khách hàng, ~3.000 lần/giây
SELECT * FROM orders WHERE id = ${ID};

-- (3) Hoàn tiền một đơn
UPDATE orders SET status = 'refunded', updated_at = now()
WHERE id = ${ID};
`;

const CH_SQL = `-- ClickHouse: kho phân tích (OLAP), lưu theo cột (MergeTree)
CREATE TABLE orders
(
    id           UInt64,
    customer_id  UInt64,
    status       LowCardinality(String),           -- dictionary: 1 byte/dòng
    amount       Decimal(18, 2) CODEC(ZSTD(1)),
    created_at   DateTime CODEC(Delta, ZSTD(1)),   -- lưu hiệu số giữa 2 dòng
    updated_at   DateTime,
    -- … 14 cột nữa
    INDEX idx_id id TYPE minmax GRANULARITY 1      -- min/max id của từng granule
)
ENGINE = ReplacingMergeTree(updated_at)            -- trùng khoá: giữ bản mới nhất
PARTITION BY toYYYYMM(created_at)                  -- mỗi tháng một nhóm part
ORDER BY (created_at, id);                         -- sắp theo khoá; 1 mốc / 8.192 dòng

-- (1) Cùng câu báo cáo
SELECT toStartOfMonth(created_at) AS month, sum(amount)
FROM orders
WHERE created_at >= '2026-01-01'
GROUP BY month;
-- Read 250000000 rows, 2.79 GiB in 0.52 sec.

-- (2) Tra một đơn
SELECT * FROM orders WHERE id = ${ID};

-- (3a) UPDATE kiểu mutation: viết lại file cột của cả part
ALTER TABLE orders UPDATE status = 'refunded'
WHERE id = ${ID};

-- (3b) Cách hợp với column store: chèn phiên bản mới, merge giữ bản mới nhất
INSERT INTO orders SELECT * REPLACE ('refunded' AS status, now() AS updated_at)
FROM orders FINAL WHERE id = ${ID};
SELECT status FROM orders FINAL WHERE id = ${ID};
`;

const SYNC: CodeFile['variants'] = {
  go: {
    file: 'sync.go',
    source: `// sync.go: mỗi 5 phút đẩy đơn mới/đã sửa từ PostgreSQL (pgx) sang ClickHouse (clickhouse-go v2)
func syncOnce(ctx context.Context, pg *pgxpool.Pool, ch driver.Conn) error {
	since, err := loadWatermark(ctx, pg) «watermark»
	if err != nil { return err }
	until := time.Now().Add(-time.Second)
	rows, err := pg.Query(ctx, \`SELECT id, customer_id, status, amount, created_at, updated_at
		FROM orders WHERE updated_at >= $1 AND updated_at < $2\`, «fetch»
		since.Add(-5*time.Minute), until) // chồng lấn 5 phút: giao dịch commit muộn «watermark»
	if err != nil { return err }
	defer rows.Close()
	batch, err := ch.PrepareBatch(ctx, "INSERT INTO orders") «batch»
	if err != nil { return err }
	for rows.Next() { // đọc dần từng dòng, không nạp cả kết quả vào RAM «fetch»
		var o Order «batch»
		if err := rows.Scan(&o.ID, &o.CustomerID, &o.Status, &o.Amount, &o.CreatedAt, &o.UpdatedAt); err != nil { return err }
		if err := batch.AppendStruct(&o); err != nil { return err } «batch»
		if batch.Rows() >= 50_000 { // 1 lô = 1 INSERT = 1 part mới «insert»
			if err := batch.Send(); err != nil { return err } «insert»
			if batch, err = ch.PrepareBatch(ctx, "INSERT INTO orders"); err != nil { return err } «insert»
		}
	}
	if err := rows.Err(); err != nil { return err }
	if err := batch.Send(); err != nil { return err } «insert»
	return saveWatermark(ctx, pg, until) // chỉ lưu khi mọi lô đã vào ClickHouse «save»
}
`,
  },
  node: {
    file: 'sync.ts',
    source: `// sync.ts: mỗi 5 phút đẩy đơn mới/đã sửa từ PostgreSQL (pg) sang ClickHouse (@clickhouse/client)
import Cursor from "pg-cursor";

export async function syncOnce(pg: Pool, ch: ClickHouseClient) {
  const since = await loadWatermark(pg); «watermark»
  const until = new Date(Date.now() - 1000);
  const conn = await pg.connect();
  try {
    const cursor = conn.query(new Cursor( «fetch»
      \`SELECT id, customer_id, status, amount, created_at, updated_at FROM orders
       WHERE updated_at >= $1 AND updated_at < $2\`, «fetch»
      [new Date(since.getTime() - 5 * 60_000), until])); // chồng lấn 5 phút «watermark»
    for (;;) {
      const rows = await cursor.read(50_000); // 1 lô 50.000 dòng «batch»
      if (rows.length === 0) break; «batch»
      await ch.insert({ «insert»
        table: "orders", values: rows, format: "JSONEachRow", // 1 INSERT = 1 part mới «insert»
        clickhouse_settings: { date_time_input_format: "best_effort" },
      });
    }
    await cursor.close();
  } finally {
    conn.release();
  }
  await saveWatermark(pg, until); // chỉ lưu khi mọi lô đã vào ClickHouse «save»
}
`,
  },
  java: {
    file: 'OrderSync.java',
    source: `// OrderSync.java: mỗi 5 phút đẩy đơn mới/đã sửa từ PostgreSQL sang ClickHouse (JDBC)
@Scheduled(fixedDelay = 300_000)
public void syncOnce() throws SQLException {
    Instant since = loadWatermark(); «watermark»
    Instant until = Instant.now().minusSeconds(1);
    try (Connection pgc = pgDataSource.getConnection(); Connection chc = chDataSource.getConnection()) {
        pgc.setAutoCommit(false); // pgJDBC chỉ đọc dần theo fetchSize khi tắt autocommit «fetch»
        PreparedStatement sel = pgc.prepareStatement("""
            SELECT id, customer_id, status, amount, created_at, updated_at FROM orders
            WHERE updated_at >= ? AND updated_at < ?"""); «fetch»
        sel.setFetchSize(10_000); «fetch»
        sel.setTimestamp(1, Timestamp.from(since.minus(Duration.ofMinutes(5)))); // chồng lấn 5 phút «watermark»
        sel.setTimestamp(2, Timestamp.from(until));
        PreparedStatement ins = chc.prepareStatement(
            "INSERT INTO orders (id, customer_id, status, amount, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)"); «batch»
        int n = 0;
        try (ResultSet rs = sel.executeQuery()) {
            while (rs.next()) { «batch»
                for (int i = 1; i <= 6; i++) ins.setObject(i, rs.getObject(i)); «batch»
                ins.addBatch(); «batch»
                if (++n % 50_000 == 0) ins.executeBatch(); // 1 lô = 1 INSERT = 1 part mới «insert»
            }
        }
        ins.executeBatch(); «insert»
    }
    saveWatermark(until); // chỉ lưu khi mọi lô đã vào ClickHouse «save»
}
`,
  },
  csharp: {
    file: 'OrderSync.cs',
    source: `// OrderSync.cs: mỗi 5 phút đẩy đơn mới/đã sửa từ PostgreSQL (Npgsql) sang ClickHouse (ClickHouse.Client)
public async Task SyncOnceAsync(NpgsqlDataSource pg, ClickHouseConnection ch, CancellationToken ct)
{
    var since = await LoadWatermarkAsync(pg, ct); «watermark»
    var until = DateTime.UtcNow.AddSeconds(-1);
    await using var cmd = pg.CreateCommand(
        "SELECT id, customer_id, status, amount, created_at, updated_at FROM orders " +
        "WHERE updated_at >= $1 AND updated_at < $2"); «fetch»
    cmd.Parameters.Add(new() { Value = since.AddMinutes(-5) }); // chồng lấn 5 phút «watermark»
    cmd.Parameters.Add(new() { Value = until });
    await using var reader = await cmd.ExecuteReaderAsync(ct); // đọc dần, không nạp hết vào RAM «fetch»
    using var bulk = new ClickHouseBulkCopy(ch) { DestinationTableName = "orders", BatchSize = 50_000 }; «batch»
    await bulk.InitAsync(); «batch»
    await bulk.WriteToServerAsync(ReadRows(reader), ct); // mỗi 50.000 dòng = 1 INSERT = 1 part mới «insert»
    await SaveWatermarkAsync(pg, until, ct); // chỉ lưu khi mọi lô đã vào ClickHouse «save»
}

static IEnumerable<object[]> ReadRows(NpgsqlDataReader r)
{
    while (r.Read()) «batch»
        yield return [r.GetInt64(0), r.GetInt64(1), r.GetString(2), r.GetDecimal(3), r.GetDateTime(4), r.GetDateTime(5)]; «batch»
}
`,
  },
  rust: {
    file: 'sync.rs',
    source: `// sync.rs: mỗi 5 phút đẩy đơn mới/đã sửa từ PostgreSQL (sqlx) sang ClickHouse (crate clickhouse)
async fn sync_once(pg: &PgPool, ch: &clickhouse::Client) -> anyhow::Result<()> {
    let since = load_watermark(pg).await?; «watermark»
    let until = OffsetDateTime::now_utc() - Duration::seconds(1);
    let mut rows = sqlx::query_as::<_, Order>( «fetch»
        "SELECT id, customer_id, status, amount, created_at, updated_at FROM orders
         WHERE updated_at >= $1 AND updated_at < $2") «fetch»
        .bind(since - Duration::minutes(5)) // chồng lấn 5 phút: giao dịch commit muộn «watermark»
        .bind(until)
        .fetch(pg); // stream, không nạp hết vào RAM «fetch»
    let mut insert = ch.insert("orders")?; «batch»
    let mut n = 0u64;
    while let Some(o) = rows.try_next().await? { «batch»
        insert.write(&o).await?; «batch»
        n += 1;
        if n % 50_000 == 0 { // 1 lô = 1 INSERT = 1 part mới «insert»
            insert.end().await?; «insert»
            insert = ch.insert("orders")?; «insert»
        }
    }
    insert.end().await?; «insert»
    save_watermark(pg, until).await // chỉ lưu khi mọi lô đã vào ClickHouse «save»
}
`,
  },
};

function lineIn(src: string, needle: string, from = 1): number {
  const lines = src.split('\n');
  for (let i = from - 1; i < lines.length; i++) if (lines[i].includes(needle)) return i + 1;
  return 1;
}
const ref = (file: string, src: string) => (a: string, b?: string) =>
  b ? `${file}:${lineIn(src, a)}-${lineIn(src, b, lineIn(src, a))}` : `${file}:${lineIn(src, a)}`;
const pg = ref('postgres.sql', PG_SQL);
const chq = ref('clickhouse.sql', CH_SQL);

/* ---------------- Kịch bản ---------------- */

function parse(inputs: Record<string, unknown>) {
  const storage: Storage = inputs.storage === 'column' ? 'column' : 'row';
  const q = String(inputs.query ?? 'report');
  const query: Query = q === 'point' || q === 'update' ? q : 'report';
  const compress = inputs.compress !== false;
  return { storage, query, compress };
}

function build(inputs: Record<string, unknown>) {
  const { storage, query, compress } = parse(inputs);
  const col = storage === 'column';
  const c = cost(storage, query, compress);
  const other: Storage = col ? 'row' : 'column';
  const co = cost(other, query, compress);

  const r = recorder<S>({
    view: 'store',
    panel: 'cols',
    needed: false,
    pagesRead: 0,
    workers: false,
    btree: 0,
    targetPage: false,
    newVersion: false,
    pruned: false,
    compressed: false,
    vector: false,
    band: false,
    rewrite: 'none',
    scan: 0,
    scanMax: 1,
    scanText: '',
    metrics: [],
    matrix: [],
    arch: 'two',
    msg: '',
    msgTone: 'muted',
  });
  const say = (s: S, msg: string, tone: Tone = 'muted') => {
    s.msg = msg;
    s.msgTone = tone;
  };
  const metric = (st: Storage, q: Query): Metric => {
    const k = cost(st, q, compress);
    return { label: ST_NAME[st], bytes: k.bytes, bytesText: k.bytesText, time: k.time, tone: st === 'row' ? 'kernel' : 'net' };
  };

  /* ---- 1. Bối cảnh ---- */
  r.step(
    {
      title: 'Bảng orders: 1 tỉ dòng × 20 cột ≈ 200 GB',
      note: (
        <>
          <p>
            Một sàn thương mại điện tử chạy được 5 năm. Bảng <code>orders</code> có <b>1 tỉ dòng</b>, 20 cột. Mỗi dòng khoảng{' '}
            <b>200 B</b> (gồm 23 B header của tuple và 4 B line pointer), nên phần heap nặng khoảng <b>200 GB</b>, tức{' '}
            <b>26,2 triệu trang 8 KB</b>. Cùng database này đang phục vụ khoảng 3.000 giao dịch/giây: tạo đơn, thanh toán, tra đơn.
          </p>
          <p>
            Có hai kiểu truy vấn rất khác nhau. <b>OLTP</b> (giao dịch) chạm vài dòng, chạy hàng nghìn lần mỗi giây, cần vài ms.{' '}
            <b>OLAP</b> (phân tích) quét hàng trăm triệu dòng nhưng chỉ cần vài cột, chạy vài lần mỗi giờ, chấp nhận vài giây. Bài này
            cho thấy cách dữ liệu nằm trên đĩa quyết định kiểu nào nhanh.
          </p>
        </>
      ),
      code: pg('CREATE TABLE orders', ');'),
      log: log.app('orders: 1.000.000.000 rows, 20 cols, heap 200 GB (26.214.400 pages)'),
    },
    (s) => say(s, 'Bảng orders: 1 tỉ dòng, 200 B/dòng. Bảng bên phải là kích thước từng cột của một dòng.'),
  );

  /* ---- 2. Truy vấn ---- */
  const qNote: Record<Query, ReactNode> = {
    report: (
      <>
        <p>
          Dashboard tài chính hỏi: <i>doanh thu từng tháng kể từ đầu 2026</i>. Câu SQL chỉ cần <b>2 trong 20 cột</b>:{' '}
          <code>created_at</code> và <code>amount</code>. Đơn năm 2026 là khoảng <b>250 triệu dòng</b> (25% bảng, vì shop tăng trưởng
          nên năm gần nhất nhiều đơn nhất).
        </p>
        <p>
          Đây là truy vấn OLAP điển hình: đọc rất nhiều dòng, rất ít cột, kết quả chỉ 11 dòng. Truy vấn này chạy vài lần mỗi giờ, nhưng mỗi
          lần có thể đè lên cả hệ thống.
        </p>
      </>
    ),
    point: (
      <>
        <p>
          Trang “Đơn hàng của tôi” gọi <code>SELECT * FROM orders WHERE id = {ID}</code> khoảng <b>3.000 lần/giây</b>. Mỗi lần cần{' '}
          <b>1 dòng</b> nhưng <b>đủ 20 cột</b>, p99 mục tiêu dưới 10 ms.
        </p>
        <p>Đây là truy vấn OLTP điển hình: chạm rất ít dữ liệu, chạy rất nhiều lần.</p>
      </>
    ),
    update: (
      <>
        <p>
          Khách được hoàn tiền: đổi <code>status</code> của đơn {ID} thành <code>refunded</code>. Một dòng, một hai cột, nhưng phải thấy
          ngay (khách F5 lại trang) và hệ thống có thể nhận vài trăm lệnh như vậy mỗi giây.
        </p>
        <p>Ghi lẻ từng dòng là việc hằng ngày của DB giao dịch. Xem cách mỗi kiểu lưu xử lý nó.</p>
      </>
    ),
  };
  const qCode: Record<Query, string> = col
    ? { report: chq('-- (1)', 'GROUP BY month;'), point: chq('-- (2)', 'SELECT * FROM orders'), update: chq('-- (3a)', `WHERE id = ${ID};`) }
    : { report: pg('-- (1)', 'GROUP BY 1;'), point: pg('-- (2)', 'SELECT * FROM orders'), update: pg('-- (3)', `WHERE id = ${ID};`) };
  r.step(
    {
      title: `Truy vấn: ${Q_NAME[query].toLowerCase()}`,
      note: qNote[query],
      code: qCode[query],
      log: log.app(
        query === 'report'
          ? 'dashboard: revenue_by_month (refresh 1 lần/giờ)'
          : query === 'point'
            ? 'GET /orders/912345678  (~3.000 req/s)'
            : 'POST /orders/912345678/refund',
      ),
    },
    (s) => {
      s.needed = true;
      say(
        s,
        query === 'report'
          ? 'Cần 2 cột (created_at, amount) của 250 triệu dòng.'
          : query === 'point'
            ? 'Cần 1 dòng, đủ cả 20 cột.'
            : 'Cần sửa 1 giá trị (status) của 1 dòng.',
        'app',
      );
    },
  );

  /* ---- 3. Cách lưu ---- */
  r.step(
    col
      ? {
          title: 'Lưu theo cột: mỗi cột một file, chia granule 8.192 dòng',
          note: (
            <>
              <p>
                ClickHouse (MergeTree) chia bảng thành các <b>part</b> bất biến. Trong một part, <b>mỗi cột là một file</b>{' '}
                <code>.bin</code> riêng: 1 tỉ giá trị <code>created_at</code> nằm liền nhau, rồi tới 1 tỉ giá trị <code>amount</code>… Dữ liệu
                được sắp theo <code>ORDER BY (created_at, id)</code> và chia thành <b>granule</b> 8.192 dòng. File{' '}
                <code>primary.idx</code> giữ một mốc cho mỗi granule, file <code>.mrk</code> chỉ vị trí granule trong từng file cột.
              </p>
              <p>
                Trong hình, mỗi ô là một nhóm 125 triệu dòng. Cột bên trái là <b>min…max</b> của <code>created_at</code> trong nhóm đó
                (zone map). Đây là thông tin sẽ cho phép bỏ qua cả khối mà không cần đọc.
              </p>
            </>
          ),
          code: chq('CREATE TABLE orders', 'ORDER BY (created_at, id);'),
          log: log.os('part 202611_1_9876_5: created_at.bin, amount.bin, status.bin … (20 file .bin + .mrk)'),
        }
      : {
          title: 'Lưu theo hàng: một trang 8 KB chứa ~40 dòng đủ 20 cột',
          note: (
            <>
              <p>
                PostgreSQL lưu bảng thành file heap chia <b>trang 8 KB</b>. Mỗi trang chứa khoảng <b>40 dòng</b>, và mỗi dòng nằm{' '}
                <b>liền một khối</b>: header (xmin, xmax…), rồi 20 cột nối tiếp nhau. Trong hình, mỗi vạch nhỏ là một cột: xanh dương là{' '}
                <code>created_at</code>, xanh lá là <code>amount</code>, tím là <code>status</code>.
              </p>
              <p>
                Cách lưu này rất hợp khi cần <b>cả dòng</b>: một lần đọc 8 KB là có đủ 20 cột của đơn. Nhưng muốn lấy <b>một cột của mọi
                dòng</b> thì phải đọc qua tất cả các cột còn lại, vì chúng nằm xen kẽ trong cùng trang.
              </p>
            </>
          ),
          code: pg('CREATE TABLE orders', ');'),
          log: log.os('base/16384/24576: 200 GB = 200 segment × 1 GB, 26.214.400 pages × 8 KB'),
        },
    (s) => say(s, col ? 'Mỗi cột một file; giá trị cùng cột nằm liền nhau và đã sắp theo created_at.' : 'Mỗi trang 8 KB: ~40 dòng, mỗi dòng đủ 20 cột liền nhau.'),
  );

  /* ---- 4. Nhánh theo truy vấn × kiểu lưu ---- */
  if (query === 'report' && !col) reportRow();
  else if (query === 'report') reportCol();
  else if (query === 'point' && !col) pointRow();
  else if (query === 'point') pointCol();
  else if (!col) updateRow();
  else updateCol();

  function reportRow() {
    r.step(
      {
        title: 'Planner chọn Parallel Seq Scan',
        note: (
          <>
            <p>
              WHERE giữ lại 25% bảng. Kể cả có index trên <code>created_at</code>, đi qua index nghĩa là hàng chục triệu lần đọc trang heap
              rải rác; planner tính ra quét tuần tự cả bảng còn rẻ hơn. Với <code>max_parallel_workers_per_gather = 4</code>, PostgreSQL chia
              bảng thành các khối trang, 4 worker cùng tiến trình leader mỗi bên nhận một khối, cộng dồn cục bộ (Partial HashAggregate), rồi
              Gather gộp lại.
            </p>
            <p className="muted">Song song giúp nhanh hơn chừng 4–5 lần, nhưng không giảm một byte nào phải đọc.</p>
          </>
        ),
        code: pg('-- Finalize HashAggregate', '--                     Filter'),
        log: log.os('Parallel Seq Scan on orders (Workers Launched: 4)'),
      },
      (s) => {
        s.workers = true;
        s.scanMax = 200;
        s.scanText = '0 / 200 GB';
        say(s, 'Kế hoạch: 4 worker + leader cùng quét tuần tự toàn bộ heap.', 'kernel');
      },
    );
    r.step(
      {
        title: 'Trang đầu: 8 KB, chỉ ~8% là dữ liệu cần',
        note: (
          <>
            <p>
              Ổ đĩa và kernel đọc nguyên trang 8 KB. Trong mỗi dòng 200 B, câu báo cáo chỉ cần <code>created_at</code> (8 B) và{' '}
              <code>amount</code> (~8 B): khoảng <b>8%</b>. 92% còn lại vẫn phải đi qua đĩa, RAM và cache CPU.
            </p>
            <p>
              CPU cũng tốn công với từng dòng: kiểm tra <b>visibility</b> (xmin/xmax so với snapshot) rồi <b>deform</b> tuple, tức đi lần
              lượt từ cột đầu tới cột cần. Cột <code>text</code> và <code>numeric</code> có độ dài thay đổi nên không thể nhảy thẳng tới vị
              trí của <code>amount</code>.
            </p>
          </>
        ),
        code: pg('->  Parallel Seq Scan', 'Filter:'),
        log: log.os('read page 0..3 → 40 tuples/page, check xmin/xmax, deform 4 → 6 cols'),
      },
      (s) => {
        s.pagesRead = 2;
        s.scan = 0.00002;
        s.scanText = '16 KB / 200 GB';
        say(s, 'Mỗi trang 8 KB đọc lên chỉ có ~8% byte là created_at và amount.', 'kernel');
      },
    );
    r.step(
      {
        title: 'Quét hết 26,2 triệu trang, bỏ 75% dòng',
        note: (
          <>
            <p>
              Worker đi qua toàn bộ heap. 750 triệu dòng của 2022–2025 bị bỏ <b>sau khi đã đọc</b> (Filter). Tổng cộng 200 GB đi qua đĩa để
              lấy khoảng 4 GB giá trị thật sự cần.
            </p>
            <p>
              Có <b>partition theo tháng</b> hoặc <b>BRIN index</b> trên <code>created_at</code> thì sao? PostgreSQL bỏ được các tháng cũ,
              còn khoảng 50 GB. Đó là cải thiện 4 lần, nhưng mỗi trang của 2026 vẫn chứa đủ 20 cột, nên vẫn đọc nhiều hơn lưu theo cột cả chục
              lần. Xem thêm <a href="#/lesson/table-partitioning">Partition bảng</a>.
            </p>
          </>
        ),
        code: pg('--                     Filter', '--                     Buffers'),
        log: [log.os('shared read=26214400 (≈ 200 GB), Rows Removed by Filter ≈ 750M'), log.warn('iostat nvme0n1: 1,2 GB/s read, %util 96')],
      },
      (s) => {
        s.pagesRead = 6;
        s.scan = 200;
        s.scanText = '200 / 200 GB';
        say(s, 'Đọc 200 GB để dùng khoảng 4 GB. 75% dòng bị lọc bỏ sau khi đã đọc.', 'danger');
      },
    );
    r.step(
      compress
        ? {
            title: 'Nén ở tầng đĩa: đọc 100 GB nhưng không nhanh hơn',
            note: (
              <>
                <p>
                  Giả sử heap nằm trên file system có nén (ZFS lz4). Trong một trang, các giá trị khác kiểu nằm xen kẽ nhau (số, chuỗi, ngày
                  giờ), nên nén chỉ được khoảng <b>2 lần</b>: đĩa đọc 100 GB thay vì 200 GB.
                </p>
                <p>
                  Nhưng nút thắt lúc này là <b>CPU</b>: vẫn phải giải nén rồi kiểm tra visibility và deform đủ 1 tỉ dòng. Thời gian gần như
                  không đổi, khoảng 2 phút 50 giây. Nén theo hàng tiết kiệm dung lượng đĩa, nhưng không đổi bản chất “đọc cả 20 cột”.
                </p>
              </>
            ),
            code: pg('--                     Buffers'),
            log: log.os('zfs: compressratio 2.03x; CPU 5 core ~100% (deform + visibility)'),
          }
        : {
            title: 'PostgreSQL không nén dòng nhỏ',
            note: (
              <>
                <p>
                  PostgreSQL chỉ nén một giá trị khi dòng vượt khoảng <b>2 KB</b> (cơ chế TOAST), dành cho văn bản hay JSON dài. Dòng 200 B
                  của <code>orders</code> nằm nguyên trên đĩa, không nén.
                </p>
                <p>
                  Bật tuỳ chọn <b>Nén</b> để xem: nén ở tầng file system (ZFS lz4) giảm byte đọc từ đĩa còn một nửa, nhưng không làm truy vấn
                  nhanh hơn bao nhiêu.
                </p>
              </>
            ),
            code: pg('--                     Buffers'),
            log: log.os('pg_column_compression(amount) = NULL (không nén)'),
          },
      (s) => {
        s.scan = compress ? 100 : 200;
        s.scanText = compress ? '100 GB từ đĩa (200 GB sau giải nén)' : '200 / 200 GB';
        s.panel = 'metrics';
        s.metrics = [metric('row', 'report')];
        say(s, compress ? 'Nén theo hàng chỉ ~2×, và CPU vẫn phải xử lý đủ 20 cột.' : 'Không nén: 200 GB nằm nguyên trên đĩa.', 'kernel');
      },
    );
    r.step(
      {
        title: 'Trong 3 phút đó, DB giao dịch chịu gì?',
        note: (
          <>
            <p>
              Câu báo cáo chạy trên <b>cùng máy</b> đang phục vụ 3.000 giao dịch/giây. 5 tiến trình chiếm 5 core; đĩa bị kéo 1,2 GB/s nên
              mỗi lần đọc trang của checkout phải xếp hàng lâu hơn. PostgreSQL dùng <b>ring buffer</b> nhỏ cho seq scan bảng lớn nên{' '}
              <code>shared_buffers</code> không bị xoá sạch, nhưng 200 GB đi qua <b>page cache</b> của hệ điều hành vẫn đẩy các trang nóng
              ra khỏi RAM.
            </p>
            <p>
              Nguy hiểm âm thầm hơn: câu truy vấn giữ <b>snapshot</b> suốt 3 phút, nên VACUUM không được dọn những phiên bản dòng chết sinh
              ra sau thời điểm đó (bảng nóng như <code>carts</code> phình ra). Dashboard tự làm mới mỗi phút với 10 người đang xem là đủ
              cho các truy vấn chồng lên nhau tới khi DB quá tải.
            </p>
          </>
        ),
        code: pg('SET max_parallel_workers_per_gather'),
        log: [log.warn('checkout p99: 35 ms → 180 ms trong lúc báo cáo chạy'), log.warn('pg_stat_activity: backend_xmin giữ 167 s, n_dead_tup(carts) tăng')],
      },
      (s) => {
        s.panel = 'oltp';
        say(s, 'Báo cáo nặng chạy chung máy với giao dịch: p99 checkout tăng, VACUUM bị chặn.', 'danger');
      },
    );
    r.step(
      {
        title: `Kết quả: ${c.time.replace('≈ ', '')}`,
        note: (
          <>
            <p>
              Đọc <b>{c.bytesText}</b>, mất <b>{c.time}</b>. Thời gian tăng tuyến tính theo kích thước bảng: năm sau 2 tỉ dòng thì gần 6
              phút, dù kết quả vẫn chỉ là 12 dòng.
            </p>
            <p className="muted">
              Thêm RAM để cả bảng nằm trong cache sẽ nhanh hơn, nhưng 200 GB RAM chỉ để phục vụ vài truy vấn mỗi giờ là đắt, và vẫn phải
              deform 1 tỉ dòng.
            </p>
          </>
        ),
        code: pg('EXPLAIN (ANALYZE, BUFFERS)', 'GROUP BY 1;'),
        log: log.app(`LOG:  duration: ${compress ? '170412.8' : '167038.5'} ms  statement: SELECT date_trunc('month', created_at)…`),
      },
      (s) => {
        s.panel = 'metrics';
        say(s, `Theo hàng: ${c.short}.`, 'kernel');
      },
    );
  }

  function reportCol() {
    r.step(
      {
        title: 'Chỉ mở 2 file: created_at.bin và amount.bin',
        note: (
          <>
            <p>
              ClickHouse đọc danh sách cột câu SQL dùng tới và <b>chỉ mở đúng 2 file</b>. 18 cột còn lại không bị chạm tới, dù chúng chiếm
              phần lớn dung lượng (địa chỉ giao, ghi chú…).
            </p>
            <p>
              Ngay cả khi chưa có gì khác, số byte cần đọc đã giảm: 1 tỉ × (4 B <code>DateTime</code> + 8 B <code>Decimal</code>) ={' '}
              <b>12 GB</b>, so với 200 GB của lưu theo hàng.
            </p>
          </>
        ),
        code: chq('SELECT toStartOfMonth', 'WHERE created_at'),
        log: log.os('open created_at.bin, amount.bin (+ .mrk); 18 cột khác: không đọc'),
      },
      (s) => {
        s.scanMax = 12;
        s.scan = 12;
        s.scanText = 'cần đọc 12 GB (chưa lọc, chưa nén)';
        say(s, 'Chỉ 2 trong 20 cột: 12 GB thay vì 200 GB.', 'net');
      },
    );
    r.step(
      {
        title: 'Partition + sparse index: bỏ 75% khối mà không đọc',
        note: (
          <>
            <p>
              <code>PARTITION BY toYYYYMM(created_at)</code>: mỗi part ghi sẵn min/max của khoá partition. Part của 2022–2025 có max{' '}
              <code>created_at</code> nhỏ hơn 2026-01-01 nên bị loại <b>trước khi mở file</b>. Bên trong các part còn lại,{' '}
              <code>primary.idx</code> (một mốc mỗi 8.192 dòng) cho phép tìm nhị phân tới granule đầu tiên thoả WHERE.
            </p>
            <p>
              Còn 250 triệu dòng × 12 B = <b>3 GB</b>. Đây là ý tưởng <b>zone map</b>: lưu min/max cho từng khối để bỏ qua cả khối. Parquet
              cũng làm vậy với thống kê của row group và page.
            </p>
          </>
        ),
        code: chq('PARTITION BY', 'ORDER BY (created_at, id);'),
        log: log.os('Selected 11/59 partitions, 30518/122071 granules by primary key'),
      },
      (s) => {
        s.pruned = true;
        s.scan = 3;
        s.scanText = 'cần đọc 3 GB (250 triệu dòng × 12 B)';
        say(s, 'Zone map: các khối có max(created_at) < 2026-01-01 bị bỏ qua, còn 3 GB.', 'net');
      },
    );
    r.step(
      compress
        ? {
            title: 'Nén theo cột: 3 GB còn ~0,8 GB',
            note: (
              <>
                <p>
                  Trong một file cột, các giá trị <b>cùng kiểu</b> và thường <b>giống nhau</b> nằm cạnh nhau, nên nén rất tốt.{' '}
                  <code>created_at</code> đã sắp tăng dần: codec <b>Delta</b> chỉ lưu hiệu số giữa hai dòng liên tiếp (hầu hết là 0 hoặc 1
                  giây), ZSTD nén tiếp còn không tới 1/30. <code>status</code> chỉ có vài giá trị: <b>dictionary</b> (
                  <code>LowCardinality</code>) thay chuỗi bằng số 1 byte. Cột đã sắp còn hợp với <b>run-length</b>: “paid × 812 lần” thay vì
                  812 chữ “paid” (Parquet dùng kiểu mã hoá này).
                </p>
                <p>
                  <code>amount</code> ít lặp hơn, ZSTD giảm khoảng 2,5 lần. Tổng cộng còn <b>~0,8 GB</b> phải đọc từ đĩa. Giải nén LZ4/ZSTD
                  đạt vài GB/s mỗi core, nên đổi một ít CPU lấy ít byte đọc hơn gần như luôn có lời.
                </p>
              </>
            ),
            code: chq('    status', '    created_at'),
            log: log.os('created_at.bin: 1.00 GiB → 31 MiB (Delta+ZSTD), amount.bin: 1.86 GiB → 0.75 GiB'),
          }
        : {
            title: 'Không nén: đọc nguyên 3 GB',
            note: (
              <>
                <p>
                  Với <code>CODEC(NONE)</code>, 250 triệu giá trị được đọc nguyên: <b>3 GB</b>. Vẫn ít hơn 200 GB rất nhiều, nhưng gần gấp 4
                  lần so với khi nén, và thời gian đọc đĩa lạnh tăng theo.
                </p>
                <p>
                  Bật lại <b>Nén</b> để xem vì sao column store nén tốt hơn hẳn row store: Delta cho thời gian đã sắp, dictionary cho cột ít
                  giá trị, run-length cho các giá trị lặp liền nhau.
                </p>
              </>
            ),
            code: chq('    amount', '    created_at'),
            log: log.os('CODEC(NONE): created_at.bin 1.00 GiB, amount.bin 1.86 GiB'),
          },
      (s) => {
        s.compressed = compress;
        s.panel = 'codec';
        s.scan = compress ? 0.8 : 3;
        s.scanText = compress ? '≈ 0,8 GB từ đĩa (3 GB sau giải nén)' : '3 GB từ đĩa';
        say(s, compress ? 'Delta, dictionary, ZSTD: 3 GB còn khoảng 0,8 GB phải đọc.' : 'Không nén: đọc nguyên 3 GB.', 'net');
      },
    );
    r.step(
      {
        title: 'Xử lý vector hoá: cộng theo lô hàng chục nghìn giá trị',
        note: (
          <>
            <p>
              ClickHouse đọc dữ liệu thành <b>block</b> khoảng 65 nghìn dòng; mỗi cột trong block là một <b>mảng liền nhau</b>. Hàm{' '}
              <code>sum</code> chạy một vòng lặp chặt trên mảng <code>Decimal64</code>: compiler sinh lệnh <b>SIMD</b> (AVX2 cộng 4 số 64-bit
              mỗi lệnh), dữ liệu đi tuần tự nên cache và prefetcher làm việc hết công suất.
            </p>
            <p>
              Executor của PostgreSQL theo mô hình Volcano: <b>mỗi dòng</b> đi qua một chuỗi lời gọi hàm (scan → filter → aggregate), kèm
              kiểm tra visibility. Với 1 tỉ dòng, chi phí cố định trên mỗi dòng ấy là phần lớn thời gian. Part của ClickHouse bất biến nên
              không cần kiểm tra visibility từng dòng.
            </p>
          </>
        ),
        code: chq('SELECT toStartOfMonth', 'GROUP BY month;'),
        log: log.os('16 threads, max_block_size=65409, AVX2 vectorized sum'),
      },
      (s) => {
        s.vector = true;
        s.panel = 'vector';
        say(s, 'Mỗi lần xử lý cả một mảng giá trị cùng cột, không phải từng dòng.', 'net');
      },
    );
    r.step(
      {
        title: 'GROUP BY song song: mỗi thread một bảng băm 11 khoá',
        note: (
          <>
            <p>
              16 thread chia nhau các granule. Mỗi thread giữ một <b>bảng băm</b> riêng với khoá là tháng (chỉ 11 khoá, nằm gọn trong cache
              L1), cộng dồn <code>amount</code> vào đó. Xong thì gộp 16 bảng nhỏ thành kết quả.
            </p>
            <p className="muted">
              Không thread nào phải khoá hay chờ nhau trong lúc quét. Cách làm “gộp cục bộ rồi gộp toàn cục” này giống combiner của
              MapReduce, xem bài <a href="#/lesson/batch-mapreduce">Xử lý lô</a>.
            </p>
          </>
        ),
        code: chq('GROUP BY month;'),
        log: log.os('Aggregator: 16 partial states × 11 keys → merge'),
      },
      (s) => {
        s.vector = false;
        s.panel = 'metrics';
        s.metrics = [metric('column', 'report')];
        say(s, 'Cộng dồn cục bộ theo thread, rồi gộp 16 bảng băm nhỏ.', 'net');
      },
    );
    r.step(
      {
        title: `Kết quả: ${c.time.replace('≈ ', '')}`,
        note: (
          <>
            <p>
              Đọc <b>{c.bytesText}</b>, mất <b>{c.time}</b> trên một máy 16 core với đĩa lạnh. Chênh với PostgreSQL hơn trăm lần đến từ{' '}
              <b>bốn thứ cộng lại</b>: chỉ đọc cột cần (÷17), bỏ khối theo zone map (÷4), nén (÷4), xử lý vector hoá.
            </p>
            <p className="muted">
              Và vì kho phân tích nằm trên máy khác, dashboard có làm mới bao nhiêu lần cũng không chạm tới DB giao dịch.
            </p>
          </>
        ),
        code: chq('-- Read 250000000 rows'),
        log: log.ok(`executeQuery: Read 250000000 rows, 2.79 GiB in ${compress ? '0.52' : '1.61'} sec.`),
      },
      (s) => say(s, `Theo cột: ${c.short}.`, 'ok'),
    );
  }

  function pointRow() {
    r.step(
      {
        title: 'Planner chọn Index Scan trên orders_pkey',
        note: (
          <>
            <p>
              Khoá chính là một <b>B-tree</b>. Một trang lá chứa khoảng 360 cặp (id → vị trí dòng), nên 1 tỉ khoá cần khoảng 2,8 triệu trang
              lá, và cây chỉ cao <b>4 tầng</b>: gốc → 2 tầng trong → lá.
            </p>
            <p>
              WHERE <code>id = …</code> chỉ khớp tối đa 1 dòng, nên planner chọn Index Scan ngay. Xem cách B-tree tách nút trong bài{' '}
              <a href="#/lesson/btree">B-tree</a>.
            </p>
          </>
        ),
        code: pg('-- (2)', 'SELECT * FROM orders'),
        log: log.os('Index Scan using orders_pkey on orders (rows=1)'),
      },
      (s) => {
        s.btree = 1;
        say(s, 'B-tree 4 tầng trên id, gốc luôn nằm trong shared_buffers.', 'kernel');
      },
    );
    r.step(
      {
        title: 'Đi xuống 2 tầng trong: so khoá, chọn nhánh',
        note: (
          <>
            <p>
              Ở mỗi nút, PostgreSQL tìm nhị phân trong vài trăm khoá để chọn nhánh con chứa {ID}. Gốc và hai tầng trong chỉ có vài nghìn
              trang, được truy cập liên tục nên gần như <b>luôn nằm trong cache</b>: mỗi bước chỉ tốn vài trăm nano giây.
            </p>
          </>
        ),
        code: pg('SELECT * FROM orders'),
        log: log.os('_bt_search: root → level 2 → level 1 (shared hit)'),
      },
      (s) => {
        s.btree = 3;
        say(s, 'Gốc và tầng trong: cache hit, rất nhanh.', 'kernel');
      },
    );
    r.step(
      {
        title: 'Trang lá: id → TID (trang, vị trí)',
        note: (
          <>
            <p>
              Trang lá chứa cặp <code>({ID}, (22808641,18))</code>: dòng nằm ở trang heap số 22.808.641, ô thứ 18. Địa chỉ này gọi là{' '}
              <b>TID</b> (<code>ctid</code>). Trang lá ít được dùng hơn nên có thể là lần đọc đĩa đầu tiên.
            </p>
          </>
        ),
        code: pg('SELECT * FROM orders'),
        log: log.os('leaf: key 912345678 → ctid (22808641,18)'),
      },
      (s) => {
        s.btree = 4;
        say(s, `Lá trả về TID: trang ${PAGE_OF_ID}, ô 18.`, 'kernel');
      },
    );
    r.step(
      {
        title: 'Đọc đúng 1 trang heap: đủ 20 cột trong một lần',
        note: (
          <>
            <p>
              Đọc trang 22.808.641 (8 KB), kiểm tra visibility của dòng ở ô 18, rồi trả về <b>cả 20 cột</b> vì chúng nằm liền nhau ngay
              trong trang. Đây chính là điểm mạnh của lưu theo hàng: dữ liệu của một thực thể nằm cùng một chỗ.
            </p>
          </>
        ),
        code: pg('SELECT * FROM orders'),
        log: log.os('heap_fetch page 22808641 item 18 → 1 row, 20 cols'),
      },
      (s) => {
        s.targetPage = true;
        s.scanMax = 40;
        s.scan = 40;
        s.scanText = '5 trang = 40 KB (phần lớn là cache hit)';
        say(s, 'Một trang heap chứa trọn dòng: không cần ghép từ nhiều nơi.', 'ok');
      },
    );
    r.step(
      {
        title: 'Kết quả: 5 trang, khoảng 0,1 ms',
        note: (
          <>
            <p>
              5 trang (4 index + 1 heap), phần lớn là cache hit, nên mỗi truy vấn khoảng <b>0,1 ms</b> thời gian thực thi. 3.000 truy vấn
              mỗi giây chỉ tốn một phần nhỏ của một core. Nút thắt thật lúc này là số kết nối và vòng mạng, không phải đĩa.
            </p>
            <p className="muted">
              Tuỳ chọn Nén không đổi gì ở đây: dòng nhỏ không được nén, và chỉ đọc vài trang.
            </p>
          </>
        ),
        code: pg('SELECT * FROM orders'),
        log: log.ok('Index Scan using orders_pkey  Buffers: shared hit=4 read=1  Execution Time: 0.093 ms'),
      },
      (s) => {
        s.panel = 'metrics';
        s.metrics = [metric('row', 'point')];
        say(s, `Theo hàng: ${c.short}.`, 'ok');
      },
    );
  }

  function pointCol() {
    r.step(
      {
        title: 'Sparse index không giúp: id không đứng đầu ORDER BY',
        note: (
          <>
            <p>
              <code>primary.idx</code> được sắp theo <code>(created_at, id)</code>. Biết <code>id</code> mà không biết{' '}
              <code>created_at</code> thì không tìm nhị phân được, giống tra danh bạ sắp theo họ khi chỉ biết tên.
            </p>
            <p>
              Không có gì khác, ClickHouse phải đọc <b>cả cột id</b>: 1 tỉ × 8 B = 8 GB trước nén, chỉ để tìm một dòng.
            </p>
          </>
        ),
        code: chq('ORDER BY (created_at, id);'),
        log: log.warn('Key condition: unknown (id không thuộc tiền tố của primary key)'),
      },
      (s) => say(s, 'Primary key sắp theo created_at: tra theo id không tìm nhị phân được.', 'kernel'),
    );
    r.step(
      {
        title: 'Skip index minmax: thu hẹp về 1 granule',
        note: (
          <>
            <p>
              Bảng có <code>INDEX idx_id id TYPE minmax</code>: mỗi granule ghi min/max của <code>id</code>. Vì id tăng dần theo thời gian
              tạo đơn, khoảng min/max của các granule hầu như không chồng nhau, nên ClickHouse loại được gần hết và còn <b>1 granule</b>{' '}
              (8.192 dòng).
            </p>
            <p className="muted">
              Nếu id là UUID ngẫu nhiên, mọi granule đều có min/max phủ gần hết dải giá trị và skip index này vô dụng.
            </p>
          </>
        ),
        code: chq('INDEX idx_id'),
        log: log.os('Index `idx_id` has dropped 122070/122071 granules'),
      },
      (s) => {
        s.band = true;
        say(s, 'Skip index minmax: còn 1 granule 8.192 dòng có thể chứa id này.', 'kernel');
      },
    );
    r.step(
      {
        title: 'Đọc granule đó trong 20 file khác nhau',
        note: (
          <>
            <p>
              <code>SELECT *</code> cần cả 20 cột, và mỗi cột nằm ở <b>một file riêng</b>. Với từng file: đọc <code>.mrk</code> để biết vị
              trí, đọc khối nén chứa granule (khối nén tối thiểu 64 KB trước nén), giải nén. Tức là <b>20 lần đọc ngẫu nhiên</b> và 20 lần
              giải nén.
            </p>
          </>
        ),
        code: chq('-- (2)', 'SELECT * FROM orders'),
        log: log.os(`read 20 × (mark + compressed block), ${compress ? '≈ 0,4 MB' : '≈ 1,2 MB'}`),
      },
      (s) => {
        s.scanMax = 1.2;
        s.scan = compress ? 0.4 : 1.2;
        s.scanText = c.bytesText;
        say(s, '20 file, mỗi file một khối: 20 lần đọc ngẫu nhiên cho một dòng.', 'danger');
      },
    );
    r.step(
      {
        title: 'Giải mã 163.840 giá trị để lấy 20',
        note: (
          <>
            <p>
              Mỗi cột phải giải nén nguyên granule 8.192 giá trị, rồi lọc <code>id = {ID}</code>, rồi ghép 20 giá trị ở cùng vị trí thành
              một dòng. 8.192 × 20 = <b>163.840</b> giá trị được giải mã cho 20 giá trị dùng tới.
            </p>
            <p className="muted">
              Lưu theo cột tối ưu cho “ít cột, nhiều dòng”. Truy vấn này là “nhiều cột, một dòng”: đúng chiều ngược lại.
            </p>
          </>
        ),
        code: chq('SELECT * FROM orders'),
        log: log.os('decompress 20 granules × 8192 rows → filter → 1 row'),
      },
      (s) => say(s, 'Ghép một dòng từ 20 mảnh: tốn công giải mã cả granule.', 'danger'),
    );
    r.step(
      {
        title: 'Kết quả: ~15 ms mỗi lần, không hợp cho 3.000 lần/giây',
        note: (
          <>
            <p>
              Khoảng <b>{c.time}</b> và <b>{c.bytesText}</b> cho một dòng, so với 0,1 ms của B-tree. Mỗi truy vấn ClickHouse còn có chi
              phí cố định: phân tích, lập kế hoạch, cấp thread. Hệ thống được thiết kế cho <b>ít truy vấn lớn</b>, không phải hàng nghìn truy
              vấn nhỏ mỗi giây.
            </p>
            <p className="muted">Nén hay không gần như không đổi thời gian: chi phí nằm ở 20 lần đọc và chi phí cố định của truy vấn.</p>
          </>
        ),
        code: chq('SELECT * FROM orders'),
        log: log.warn(`executeQuery: Read 8192 rows, ${compress ? '1.21 MiB' : '1.21 MiB'} in 0.015 sec.`),
      },
      (s) => {
        s.panel = 'metrics';
        s.metrics = [metric('column', 'point')];
        say(s, `Theo cột: ${c.short}. Gấp ~150 lần B-tree.`, 'danger');
      },
    );
  }

  function updateRow() {
    r.step(
      {
        title: 'Tìm dòng qua orders_pkey và khoá dòng',
        note: (
          <>
            <p>
              Giống tra một đơn: đi 4 tầng B-tree tới TID <code>(22808641,18)</code>. UPDATE ghi transaction ID của mình vào{' '}
              <code>xmax</code> của dòng: đó là <b>khoá dòng</b>, transaction khác muốn sửa cùng đơn phải chờ.
            </p>
          </>
        ),
        code: pg('-- (3)', `WHERE id = ${ID};`),
        log: log.os('Index Scan orders_pkey → ctid (22808641,18), lock tuple'),
      },
      (s) => {
        s.btree = 4;
        s.targetPage = true;
        say(s, 'Tìm dòng qua B-tree, khoá đúng một dòng.', 'kernel');
      },
    );
    r.step(
      {
        title: 'Ghi phiên bản mới của dòng (MVCC)',
        note: (
          <>
            <p>
              PostgreSQL <b>không sửa tại chỗ</b>: bản cũ được đánh dấu hết hạn (xmax), bản mới 200 B được ghi vào chỗ trống của{' '}
              <b>cùng trang</b>. Người đang đọc với snapshot cũ vẫn thấy bản cũ. Xem <a href="#/lesson/mvcc">MVCC</a>.
            </p>
            <p>
              Lưu ý: <code>updated_at</code> có index, nên đây <b>không phải HOT update</b>. Ngoài trang heap, PostgreSQL còn phải thêm
              entry mới vào <code>orders_pkey</code> và <code>orders_updated_at_idx</code>: 3 trang bị sửa. Nếu không đổi cột nào có index,
              HOT update chỉ sửa 1 trang heap.
            </p>
          </>
        ),
        code: pg('UPDATE orders SET status'),
        log: log.os('heap_update: new tuple (22808641,41), non-HOT: +2 index entries'),
      },
      (s) => {
        s.newVersion = true;
        say(s, 'Bản cũ hết hạn, bản mới nằm ngay trong trang. 3 trang bẩn.', 'kernel');
      },
    );
    r.step(
      {
        title: 'Ghi WAL, COMMIT: khoảng 1 ms',
        note: (
          <>
            <p>
              Thay đổi được ghi vào WAL (vài trăm byte; lần sửa đầu tiên sau checkpoint thì kèm thêm ảnh nguyên trang 8 KB). COMMIT chờ WAL
              được <code>fsync</code>: khoảng 0,5–2 ms trên SSD. Các trang bẩn nằm trong <code>shared_buffers</code>, checkpointer ghi
              xuống đĩa sau. Xem <a href="#/lesson/wal-recovery">WAL & phục hồi</a>.
            </p>
          </>
        ),
        code: pg('UPDATE orders SET status', `WHERE id = ${ID};`),
        log: log.os('XLogInsert 412 B → XLogFlush (fsync) → COMMIT'),
      },
      (s) => {
        s.scanMax = 25;
        s.scan = 25;
        s.scanText = '3 trang bẩn (24 KB) + ~0,5 KB WAL';
        say(s, 'WAL đã fsync: thay đổi bền vững, khách thấy ngay ở lần F5 tiếp theo.', 'ok');
      },
    );
    r.step(
      {
        title: 'Bản cũ để lại cho autovacuum dọn',
        note: (
          <>
            <p>
              Bản cũ thành <b>dead tuple</b>. Autovacuum sẽ thu hồi chỗ trống sau, khi không còn snapshot nào cần nó. Chính vì vậy một câu
              báo cáo chạy 3 phút trên cùng DB (giữ snapshot cũ) làm dead tuple ứ lại.
            </p>
          </>
        ),
        code: pg('UPDATE orders SET status'),
        log: log.os('n_dead_tup(orders) +1 → autovacuum sau'),
      },
      (s) => say(s, 'Dead tuple chờ autovacuum. Chi phí ghi lẻ: rất nhỏ.', 'kernel'),
    );
    r.step(
      {
        title: 'Kết quả: một UPDATE khoảng 1 ms',
        note: (
          <>
            <p>
              Sửa <b>3 trang</b>, ghi <b>~0,5 KB WAL</b>, xong trong khoảng <b>1 ms</b>, phần lớn là chờ fsync. Vài trăm lệnh mỗi giây không
              thành vấn đề (nhiều commit cùng lúc còn được gom chung một lần fsync).
            </p>
            <p className="muted">Nén không liên quan: PostgreSQL không nén dòng nhỏ, và chỉ chạm vài trang.</p>
          </>
        ),
        code: pg('-- (3)', `WHERE id = ${ID};`),
        log: log.ok('UPDATE 1  (Execution Time: 0.21 ms, commit 0.8 ms)'),
      },
      (s) => {
        s.panel = 'metrics';
        s.metrics = [metric('row', 'update')];
        say(s, `Theo hàng: ${c.short}.`, 'ok');
      },
    );
  }

  function updateCol() {
    r.step(
      {
        title: 'Part bất biến: không có chỗ để sửa tại chỗ',
        note: (
          <>
            <p>
              Trong file <code>status.bin</code>, giá trị của đơn {ID} nằm giữa một khối nén cùng hàng nghìn giá trị khác. Đổi một giá trị
              nghĩa là giải nén, sửa, nén lại cả khối, và vị trí mọi khối sau đó trong file đều lệch. Vì vậy MergeTree <b>không bao giờ sửa
              một part</b>: chỉ tạo part mới rồi gộp (merge) ở nền.
            </p>
          </>
        ),
        code: chq('ENGINE = ReplacingMergeTree'),
        log: log.os('part 202611_1_9876_5: immutable (23.040.000 rows)'),
      },
      (s) => {
        s.band = true;
        say(s, 'Part bất biến: muốn đổi một giá trị phải tạo dữ liệu mới.', 'kernel');
      },
    );
    r.step(
      {
        title: 'ALTER TABLE … UPDATE là một mutation chạy nền',
        note: (
          <>
            <p>
              Lệnh trả về ngay, nhưng chỉ là <b>xếp hàng</b> một mutation vào <code>system.mutations</code>. Khách F5 lại trang có thể vẫn
              thấy <code>paid</code> trong vài giây. Mutation chạy tuần tự trên từng part và xếp hàng sau các mutation khác.
            </p>
          </>
        ),
        code: chq('-- (3a)', `WHERE id = ${ID};`),
        log: log.os('system.mutations: mutation_0000000042.txt, is_done = 0, parts_to_do = 1'),
      },
      (s) => {
        s.rewrite = 'mutation';
        s.panel = 'mut';
        say(s, 'Mutation đã xếp hàng; dữ liệu chưa đổi.', 'kernel');
      },
    );
    r.step(
      {
        title: 'Viết lại cả file status của part 23 triệu dòng',
        note: (
          <>
            <p>
              ClickHouse đọc cột <code>id</code> để tìm dòng khớp, rồi ghi một part mới với <b>toàn bộ</b> <code>status.bin</code> được viết
              lại: 23 triệu giá trị 1 byte ={' '}
              <b>{compress ? '23 MB trước nén, khoảng 4 MB sau nén' : '23 MB'}</b>. Các cột không đổi được hard link sang, không chép.
            </p>
            <p>
              Để đổi 1 byte phải ghi hàng triệu byte. 300 lệnh hoàn tiền mỗi giờ là 300 mutation viết lại cùng một part: hàng đợi mutation
              dài ra, merge bị nghẽn.
            </p>
          </>
        ),
        code: chq('ALTER TABLE orders UPDATE'),
        log: [log.os(`mutate part 202611_1_9876_5 → 202611_1_9876_5_42: status.bin ${compress ? '3.9 MiB' : '22 MiB'}`), log.warn('mutation 42 done after 4.8 s')],
      },
      (s) => {
        s.scanMax = 23;
        s.scan = compress ? 4 : 23;
        s.scanText = c.bytesText;
        say(s, 'Ghi lại cả cột của part để đổi một giá trị.', 'danger');
      },
    );
    r.step(
      {
        title: 'Cách hợp với column store: chèn phiên bản mới',
        note: (
          <>
            <p>
              Bảng dùng <code>ReplacingMergeTree(updated_at)</code>: cứ <b>INSERT</b> bản mới của dòng (cùng khoá sắp xếp, updated_at lớn
              hơn). Khi merge nền gộp part, chỉ giữ bản mới nhất. Lúc đọc, <code>FINAL</code> (hoặc <code>argMax</code>) loại bản cũ nếu merge
              chưa chạy tới.
            </p>
            <p>
              Đây cũng là cách dữ liệu đi từ OLTP sang: mỗi thay đổi thành một dòng mới, <b>ghi theo lô</b>. ClickHouse bản mới có thêm
              “lightweight update” bằng part vá nhỏ, nhưng vẫn là ghi rồi gộp sau, không thay được DB giao dịch.
            </p>
          </>
        ),
        code: chq('-- (3b)', `SELECT status FROM orders FINAL`),
        log: log.os('INSERT 1 row → part 202611_9877_9877_0; SELECT … FINAL → refunded'),
      },
      (s) => {
        s.rewrite = 'insert';
        say(s, 'Chèn bản mới; merge giữ bản có updated_at lớn nhất.', 'net');
      },
    );
    r.step(
      {
        title: 'Kết quả: cập nhật lẻ là điểm yếu của column store',
        note: (
          <>
            <p>
              Mutation: <b>{c.bytesText}</b>, <b>{c.time}</b>, không thấy ngay. Chèn bản mới thì nhẹ, nhưng đọc phải kèm FINAL và vẫn nên
              gom theo lô. So với ~1 ms và 3 trang của PostgreSQL, rõ ràng không nên dùng kho phân tích làm DB giao dịch.
            </p>
          </>
        ),
        code: chq('-- (3a)', `SELECT status FROM orders FINAL`),
        log: log.warn('system.mutations: 1 mutation/lệnh hoàn tiền → không chịu được tải ghi lẻ'),
      },
      (s) => {
        s.panel = 'metrics';
        s.metrics = [metric('column', 'update')];
        say(s, `Theo cột: ${c.short}.`, 'danger');
      },
    );
  }

  /* ---- 5. Đối chiếu ---- */
  const key = (st: Storage, q: Query) => `${q}-${st}`;
  r.step(
    {
      title: `Đối chiếu: cùng truy vấn, lưu ${col ? 'theo hàng' : 'theo cột'}`,
      note: (
        <>
          <p>
            Cùng “{Q_NAME[query].toLowerCase()}” trên {ST_NAME[other]}: <b>{co.bytesText}</b>, <b>{co.time}</b>.{' '}
            {query === 'report'
              ? 'Chênh nhau hơn trăm lần, vì truy vấn chỉ dùng 2 cột của rất nhiều dòng.'
              : query === 'point'
                ? 'Lần này lưu theo hàng thắng: một dòng nằm trọn trong một trang.'
                : 'Ghi lẻ một dòng là việc của DB giao dịch: lưu theo hàng nhanh và thấy ngay.'}
          </p>
          <p className="muted">Bảng bên phải điền dần ba truy vấn × hai cách lưu. Chọn Inputs khác để tự kiểm chứng từng ô.</p>
        </>
      ),
      code: col ? pg('CREATE TABLE orders', ');') : chq('CREATE TABLE orders', 'ORDER BY (created_at, id);'),
      log: log.app(`${ST_NAME[other]}: ${co.short}`),
    },
    (s) => {
      s.panel = 'matrix';
      s.matrix = [key(storage, query), key(other, query)];
      s.metrics = [metric(storage, query), metric(other, query)];
      say(s, `${Q_NAME[query]}: ${c.short} (${col ? 'cột' : 'hàng'}) so với ${co.short} (${col ? 'hàng' : 'cột'}).`, 'app');
    },
  );
  r.step(
    {
      title: 'Không có kiểu lưu nào thắng mọi truy vấn',
      note: (
        <>
          <p>
            Bảng đủ 6 ô: lưu theo hàng thắng tra một dòng và ghi lẻ; lưu theo cột thắng quét tổng hợp. Đây là lý do hệ thống thật dùng{' '}
            <b>hai database</b>: PostgreSQL/MySQL cho giao dịch, ClickHouse/BigQuery/Snowflake/DuckDB cho phân tích, và một đường ống đưa dữ
            liệu từ bên này sang bên kia.
          </p>
          <p className="muted">
            Có các hệ HTAP cố làm cả hai (TiDB có TiFlash, SQL Server có columnstore index, PostgreSQL có extension lưu theo cột), nhưng bên
            dưới chúng vẫn giữ hai bản dữ liệu: một theo hàng, một theo cột.
          </p>
        </>
      ),
      code: chq('CREATE TABLE orders', 'ORDER BY (created_at, id);'),
      log: log.app('OLTP: nhiều truy vấn nhỏ, ghi lẻ · OLAP: ít truy vấn lớn, ghi theo lô'),
    },
    (s) => {
      s.matrix = ['report-row', 'report-column', 'point-row', 'point-column', 'update-row', 'update-column'];
      say(s, 'Theo hàng cho OLTP, theo cột cho OLAP: dùng cả hai, mỗi bên một việc.', 'app');
    },
  );

  /* ---- 6. Kiến trúc ---- */
  r.step(
    {
      title: 'Tách hai thế giới: OLTP và OLAP',
      note: (
        <>
          <p>
            Ứng dụng ghi vào PostgreSQL như cũ. Dữ liệu được <b>sao chép</b> sang kho phân tích, nơi dashboard và các nhóm dữ liệu truy vấn
            thoải mái. Báo cáo chậm vài phút so với thực tế là chấp nhận được; đổi lại DB giao dịch không bao giờ bị báo cáo đè.
          </p>
        </>
      ),
      code: chq('ENGINE = ReplacingMergeTree'),
      log: log.app('primary: OLTP only · ClickHouse: dashboard, ad-hoc, ML features'),
    },
    (s) => {
      s.view = 'arch';
      s.arch = 'two';
      say(s, 'Giao dịch ở PostgreSQL, phân tích ở ClickHouse. Câu hỏi còn lại: đưa dữ liệu sang bằng cách nào?', 'app');
    },
  );
  r.step(
    {
      title: 'Read replica có đủ không?',
      note: (
        <>
          <p>
            Replica giảm tải cho primary, nhưng nó là bản sao <b>vật lý</b> của cùng heap: vẫn lưu theo hàng, vẫn 200 GB, vẫn gần 3 phút.
            Còn thêm một rắc rối: khi WAL từ primary cần xoá phiên bản dòng mà truy vấn dài trên replica còn đang thấy, replica chờ tối đa{' '}
            <code>max_standby_streaming_delay</code> (mặc định 30 s) rồi <b>huỷ truy vấn</b>.
          </p>
          <p>
            Bật <code>hot_standby_feedback</code> thì truy vấn không bị huỷ, nhưng primary không được dọn các dòng chết đó: bloat chuyển
            ngược về primary. Replica hợp cho đọc kiểu OLTP và báo cáo nhẹ. Xem <a href="#/lesson/replication">Replication</a>.
          </p>
        </>
      ),
      code: pg('EXPLAIN (ANALYZE, BUFFERS)', 'GROUP BY 1;'),
      log: log.warn('ERROR: canceling statement due to conflict with recovery'),
    },
    (s) => {
      s.arch = 'replica';
      say(s, 'Replica vẫn lưu theo hàng: báo cáo vẫn chậm, còn bị huỷ giữa chừng.', 'danger');
    },
  );
  r.step(
    {
      title: 'Đường 1: CDC đọc WAL, đẩy qua Kafka',
      note: (
        <>
          <p>
            Debezium đọc WAL qua <b>logical replication slot</b>, biến mỗi INSERT/UPDATE/DELETE thành một sự kiện Kafka. ClickHouse tiêu thụ
            topic (Kafka engine hoặc connector) và <b>chèn theo lô</b>. Độ trễ vài giây, không quét bảng, bắt được cả DELETE.
          </p>
          <p>
            Rủi ro vận hành: slot giữ WAL cho tới khi consumer xác nhận. Debezium chết một ngày là WAL ứ lại trên đĩa primary; đặt{' '}
            <code>max_slot_wal_keep_size</code> và cảnh báo độ trễ của slot. Chi tiết ở bài <a href="#/lesson/cdc">CDC</a>.
          </p>
        </>
      ),
      code: chq('ENGINE = ReplacingMergeTree'),
      log: log.net('debezium: slot orders_cdc, lag 1.8 s, 3.1k events/s → kafka orders'),
    },
    (s) => {
      s.arch = 'cdc';
      say(s, 'CDC: WAL → Debezium → Kafka → ClickHouse, trễ vài giây.', 'net');
    },
  );
  r.step(
    {
      title: 'Đường 2: job theo lô với watermark',
      note: (
        <>
          <p>
            Đơn giản hơn CDC: mỗi 5 phút, job đọc các đơn có <code>updated_at</code> từ watermark lần trước. Cột này cần index. Điểm tinh tế:{' '}
            <code>now()</code> trong PostgreSQL là thời điểm <b>bắt đầu transaction</b>. Một transaction bắt đầu lúc 10:04:59 nhưng commit lúc
            10:05:02 sẽ có <code>updated_at</code> nhỏ hơn mốc 10:05:00 của lần chạy trước và bị bỏ sót.
          </p>
          <p>
            Vì vậy job lùi mốc đọc lại <b>5 phút (chồng lấn)</b>. Đọc trùng thì không sao, vì ReplacingMergeTree giữ bản mới nhất. Cách này
            không bắt được DELETE (cần xoá mềm), và mỗi lần chạy là một lần quét index trên DB giao dịch.
          </p>
        </>
      ),
      code: 'sync:@watermark',
      log: log.app('sync: watermark=10:05:00 → đọc từ 10:00:00 (chồng lấn 5 phút)'),
    },
    (s) => {
      s.arch = 'batch';
      say(s, 'Watermark + chồng lấn 5 phút: không sót giao dịch commit muộn.', 'app');
    },
  );
  r.step(
    {
      title: 'Đọc dần, gom lô 50.000 dòng',
      note: (
        <>
          <p>
            Một lần chạy có thể chạm cả triệu dòng (3.000 giao dịch/giây × 10 phút cửa sổ). Job đọc dần bằng cursor/stream thay vì nạp hết
            vào RAM, và gom thành lô 50.000 dòng. Kỹ thuật đọc dữ liệu lớn không làm nghẽn DB có ở bài{' '}
            <a href="#/lesson/data-export">Xuất dữ liệu lớn</a>.
          </p>
        </>
      ),
      code: 'sync:@fetch,@batch',
      log: log.app('sync: 1.812.400 rows trong cửa sổ, 37 lô × 50.000'),
    },
    (s) => {
      s.arch = 'batch';
      say(s, 'Stream từ PostgreSQL, gom thành lô 50.000 dòng.', 'app');
    },
  );
  r.step(
    {
      title: 'Mỗi INSERT là một part: đừng chèn từng dòng',
      note: (
        <>
          <p>
            Mỗi INSERT vào MergeTree tạo <b>một part mới</b> trên đĩa: 20 file cột, index, checksum. Merge nền gộp dần các part nhỏ. Chèn
            từng dòng 3.000 lần/giây là 3.000 part/giây: merge không đuổi kịp, số part vượt <code>parts_to_throw_insert</code> và INSERT bị
            từ chối với lỗi <b>Too many parts</b>.
          </p>
          <p>
            Quy tắc: mỗi INSERT từ vài chục nghìn dòng trở lên, khoảng một INSERT mỗi giây cho mỗi bảng. Nguồn chỉ gửi được từng dòng thì bật{' '}
            <code>async_insert</code> để server tự gom.
          </p>
        </>
      ),
      code: 'sync:@insert',
      log: [log.os('INSERT 50000 rows → part 202611_9878_9878_0 (merge nền gộp dần)'), log.warn('nếu chèn lẻ: DB::Exception: Too many parts (300). Merges are processing significantly slower than inserts')],
    },
    (s) => {
      s.arch = 'insert';
      say(s, '37 INSERT × 50.000 dòng = 37 part, merge nền gộp lại sau.', 'net');
    },
  );
  r.step(
    {
      title: 'Lưu watermark sau cùng: chạy lại thì trùng, không mất',
      note: (
        <>
          <p>
            Watermark chỉ được lưu <b>sau khi mọi lô đã vào ClickHouse</b>. Job chết giữa chừng thì lần sau đọc lại từ mốc cũ: một số dòng
            được chèn hai lần (at-least-once), nhưng không dòng nào bị mất. ReplacingMergeTree với cùng khoá <code>(created_at, id)</code>{' '}
            gộp bản trùng. Lưu watermark trước khi chèn thì ngược lại: chết giữa chừng là mất dữ liệu vĩnh viễn.
          </p>
        </>
      ),
      code: 'sync:@save',
      log: log.ok('sync: watermark := 10:09:59, 1.812.400 rows, 37 parts, 41 s'),
    },
    (s) => {
      s.arch = 'save';
      say(s, 'Ghi dữ liệu trước, lưu watermark sau: trùng thì gộp được, mất thì không lấy lại được.', 'ok');
    },
  );
  r.step(
    {
      title: 'Không cần server: Parquet trên S3 + DuckDB',
      note: (
        <>
          <p>
            Cũng có thể xuất mỗi ngày một file <b>Parquet</b> lên object storage. Parquet cũng lưu theo cột: chia <b>row group</b> (~128 MB),
            trong đó mỗi cột một <b>column chunk</b>, có min/max cho từng chunk/page, mã hoá dictionary và RLE. DuckDB, Trino, Spark hay
            BigQuery đọc thẳng các file này, chỉ lấy đúng byte của cột cần bằng HTTP range request.
          </p>
          <p className="muted">
            Kiểu ELT: nạp dữ liệu thô trước, biến đổi sau ngay trong kho (dbt). Muốn tổng hợp trên nhiều TB bằng nhiều máy thì xem bài{' '}
            <a href="#/lesson/batch-mapreduce">MapReduce</a>.
          </p>
        </>
      ),
      code: 'sync:@fetch',
      log: log.os("duckdb> SELECT … FROM 's3://lake/orders/dt=2026-*/*.parquet' → đọc 2/20 column chunk"),
    },
    (s) => {
      s.arch = 'lake';
      say(s, 'Parquet + DuckDB: kho phân tích không cần chạy server riêng.', 'dns');
    },
  );

  /* ---- 7. Tổng kết ---- */
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Bạn vừa chạy <b>{Q_NAME[query].toLowerCase()}</b> trên <b>{ST_NAME[storage].toLowerCase()}</b>
            {query === 'report' ? (compress ? ', có nén' : ', không nén') : ''}: {c.bytesText}, {c.time}. Lưu theo hàng tối ưu cho “một
            dòng, nhiều cột”; lưu theo cột tối ưu cho “nhiều dòng, ít cột”, nhờ chỉ đọc cột cần, zone map, nén theo cột và xử lý vector hoá.
            Đổi lại column store ghét ghi lẻ và cập nhật.
          </p>
          <p>
            Thử đổi Inputs: <b>Kiểu lưu</b> giữ nguyên truy vấn để so từng ô của bảng; <b>Truy vấn = tra một đơn</b> trên lưu theo cột để
            thấy 20 lần đọc cho một dòng; tắt <b>Nén</b> với báo cáo theo cột để thấy 0,8 GB thành 3 GB.
          </p>
        </>
      ),
      code: col ? chq('CREATE TABLE orders', 'ORDER BY (created_at, id);') : pg('CREATE TABLE orders', ');'),
      log: log.ok('OLTP → CDC/ETL → OLAP: mỗi database làm đúng việc của nó'),
    },
    (s) => {
      s.arch = 'all';
      say(s, `${Q_NAME[query]} · ${ST_NAME[storage]}: ${c.short}.`, 'ok');
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const COLS = [
  { name: 'id', tone: 'kernel' as Tone },
  { name: 'created_at', tone: 'app' as Tone },
  { name: 'status', tone: 'dns' as Tone },
  { name: 'amount', tone: 'net' as Tone },
];
/** Vị trí 4 cột trong 20 cột của một dòng heap (theo thứ tự CREATE TABLE). */
const ROW_IDX: Record<number, Tone> = { 0: 'kernel', 2: 'dns', 3: 'net', 4: 'app' };
const BLOCKS = ['22-01…22-12', '23-01…23-09', '23-09…24-05', '24-05…24-12', '25-01…25-06', '25-07…25-12', '26-01…26-06', '26-06…26-11'];

function neededCols(q: Query): number[] {
  // chỉ số trong COLS (vẽ lưu theo cột) và vị trí trong dòng heap
  return q === 'report' ? [1, 3] : q === 'update' ? [0, 2] : [0, 1, 2, 3];
}
function neededRowIdx(q: Query): number[] {
  return q === 'report' ? [3, 4] : q === 'update' ? [0, 2] : [];
}

function RowStore({ s, q }: { s: S; q: Query }) {
  const pages =
    q === 'report'
      ? ['trang 0', 'trang 1', 'trang 2', 'trang 3', '…', 'trang cuối']
      : ['trang 0', 'trang 1', '…', `#${PAGE_OF_ID}`, '…', 'trang cuối'];
  const target = 3;
  const need = neededRowIdx(q);
  return (
    <g>
      {/* Tầng trên: worker của Parallel Seq Scan hoặc B-tree */}
      {q === 'report' ? (
        <g opacity={s.workers ? 1 : 0.35}>
          <Box x={230} y={76} w={150} h={44} title="Gather" tone={s.workers ? 'kernel' : 'muted'} />
          {[0, 1, 2, 3].map((i) => (
            <g key={i}>
              <Box x={28 + i * 145} y={148} w={125} h={44} title={`worker ${i + 1}`} tone={s.workers ? 'kernel' : 'muted'} active={s.workers && s.pagesRead > 0} />
              <Wire from={[90 + i * 145, 148]} to={[305, 121]} tone={s.workers ? 'kernel' : 'muted'} arrow="end" />
            </g>
          ))}
        </g>
      ) : (
        <BTree level={s.btree} />
      )}
      {/* Các trang heap */}
      {pages.map((p, i) => {
        const x = 28 + i * 96;
        const y = 210;
        const read = q === 'report' ? i < s.pagesRead && p !== '…' : s.targetPage && i === target;
        const ellipsis = p === '…';
        return (
          <g key={i} className={`tone-${read ? (q === 'report' ? 'kernel' : 'ok') : 'muted'}`}>
            <rect
              x={x}
              y={y}
              width={88}
              height={186}
              rx={6}
              style={{
                fill: read ? 'var(--tone-bg)' : 'var(--bg)',
                stroke: 'var(--tone)',
                strokeWidth: read ? 2.4 : 1.2,
                strokeDasharray: ellipsis ? '4 4' : undefined,
                transition: 'all var(--dur)',
              }}
            />
            <text x={x + 44} y={y + 17} textAnchor="middle" fontSize={12} className="mono" style={{ fill: 'var(--muted)' }}>
              {p}
            </text>
            {!ellipsis &&
              Array.from({ length: 10 }).map((_, ri) => {
                const isTarget = q !== 'report' && i === target && ri === 4;
                const isNew = q === 'update' && i === target && ri === 9 && s.newVersion;
                if (q === 'update' && i === target && ri === 9 && !s.newVersion) return null;
                return (
                  <g key={ri} opacity={isTarget && s.newVersion ? 0.35 : 1}>
                    {Array.from({ length: 20 }).map((__, ci) => {
                      const t = ROW_IDX[ci];
                      const hl = s.needed && (q === 'point' ? isTarget : need.includes(ci));
                      const tone: Tone = isNew ? 'ok' : t ?? 'hw';
                      const op = !s.needed ? (t ? 0.8 : 0.45) : hl ? 1 : q === 'point' && isTarget ? 1 : 0.18;
                      return (
                        <rect
                          key={ci}
                          x={x + 7 + ci * 3.7}
                          y={y + 28 + ri * 15.5}
                          width={3.1}
                          height={11}
                          className={`tone-${tone}`}
                          style={{ fill: 'var(--tone)', opacity: op, transition: 'opacity var(--dur)' }}
                        />
                      );
                    })}
                    {isTarget && s.targetPage && (
                      <rect x={x + 4} y={y + 26 + ri * 15.5} width={80} height={15} rx={3} className="tone-danger" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 1.6 }} />
                    )}
                  </g>
                );
              })}
          </g>
        );
      })}
      {q !== 'report' && s.btree >= 4 && <Wire from={[340, 196]} to={[332, 210]} tone="kernel" arrow="end" />}
    </g>
  );
}

function BTree({ level }: { level: number }) {
  const levels = [
    { y: 76, n: 1, label: 'gốc' },
    { y: 108, n: 3, label: 'tầng 2' },
    { y: 140, n: 5, label: 'tầng 1' },
    { y: 172, n: 7, label: 'lá' },
  ];
  const nodeX = (n: number, i: number) => 300 + (i - (n - 1) / 2) * 76;
  const path = [0, 1, 3, 4]; // nút được đi qua ở mỗi tầng
  return (
    <g opacity={level > 0 ? 1 : 0.35}>
      <Label x={28} y={92} size={13} tone="kernel">
        orders_pkey
      </Label>
      <Label x={28} y={110} size={12} tone="muted">
        B-tree 4 tầng
      </Label>
      {levels.map((lv, li) =>
        Array.from({ length: lv.n }).map((_, i) => {
          const on = level > li && i === path[li];
          const x = nodeX(lv.n, i);
          return (
            <g key={`${li}-${i}`} className={`tone-${on ? 'kernel' : 'muted'}`}>
              {li > 0 && i === path[li] && (
                <line x1={nodeX(levels[li - 1].n, path[li - 1])} y1={levels[li - 1].y + 18} x2={x} y2={lv.y} style={{ stroke: 'var(--tone)', strokeWidth: on ? 2 : 1 }} />
              )}
              <rect x={x - 28} y={lv.y} width={56} height={18} rx={4} style={{ fill: on ? 'var(--tone-bg)' : 'var(--bg)', stroke: 'var(--tone)', strokeWidth: on ? 2 : 1 }} />
            </g>
          );
        }),
      )}
      {levels.map((lv, li) => (
        <Label key={li} x={580} y={lv.y + 14} size={12} anchor="end" tone={level > li ? 'kernel' : 'muted'}>
          {lv.label}
        </Label>
      ))}
    </g>
  );
}

function ColStore({ s, q }: { s: S; q: Query }) {
  const X0 = 128;
  const Y0 = 128;
  const BH = 30;
  const need = neededCols(q);
  const ratio: Record<number, number> = { 1: 0.04, 2: 0.12, 3: 0.4 };
  const ratioText: Record<number, string> = { 1: '÷30', 2: '÷8', 3: '÷2,5' };
  const strips = [
    ...COLS.map((c, i) => ({ key: c.name, x: X0 + i * 70, w: 62, tone: c.tone, named: i })),
    ...Array.from({ length: 16 }).map((_, j) => ({ key: `o${j}`, x: 410 + j * 12, w: 9, tone: 'hw' as Tone, named: -1 })),
  ];
  return (
    <g>
      <Label x={22} y={92} size={14} weight={600}>
        part 202611_…: mỗi cột một file .bin
      </Label>
      <Label x={22} y={118} size={11} mono tone="muted">
        min…max
      </Label>
      {COLS.map((c, i) => (
        <Label key={c.name} x={X0 + i * 70 + 31} y={118} size={13} anchor="middle" tone={!s.needed || need.includes(i) ? c.tone : 'muted'}>
          {c.name}
        </Label>
      ))}
      <Label x={504} y={118} size={13} anchor="middle" tone="muted">
        16 cột khác
      </Label>
      {BLOCKS.map((b, bi) => {
        const prunedOut = s.pruned && bi < 6;
        return (
          <text
            key={b}
            x={22}
            y={Y0 + bi * BH + 19}
            fontSize={10.5}
            className="mono"
            style={{ fill: prunedOut ? 'var(--c-muted)' : bi >= 6 && s.pruned ? 'var(--c-app)' : 'var(--muted)', textDecoration: prunedOut ? 'line-through' : undefined }}
          >
            {b}
          </text>
        );
      })}
      {strips.map((st) => {
        const isNeeded = st.named >= 0 && need.includes(st.named);
        const lit = !s.needed || isNeeded || (q === 'point' && s.band);
        return BLOCKS.map((_, bi) => {
          const prunedOut = s.pruned && bi < 6;
          const inBand = s.band && bi === 7;
          const rewriting = st.named === 2 && bi === 7 && s.rewrite === 'mutation';
          const tone: Tone = rewriting ? 'danger' : st.tone;
          const op = prunedOut ? 0.12 : lit ? (s.needed && isNeeded ? 0.95 : s.needed ? 0.4 : 0.6) : 0.15;
          const compFrac = s.compressed && isNeeded && st.named >= 0 ? ratio[st.named] : null;
          return (
            <g key={`${st.key}-${bi}`} className={`tone-${tone}`}>
              <rect
                x={st.x}
                y={Y0 + bi * BH}
                width={st.w}
                height={BH - 3}
                rx={3}
                style={{
                  fill: compFrac != null && !prunedOut ? 'var(--tone-bg)' : 'var(--tone)',
                  stroke: 'var(--tone)',
                  strokeWidth: inBand || rewriting ? 2 : 0.8,
                  opacity: compFrac != null && !prunedOut ? 1 : op * (st.named >= 0 ? 0.55 : 0.45),
                  transition: 'all var(--dur)',
                }}
              />
              {compFrac != null && !prunedOut && (
                <rect x={st.x} y={Y0 + bi * BH} width={Math.max(3, st.w * compFrac)} height={BH - 3} rx={3} style={{ fill: 'var(--tone)', opacity: 0.95 }} />
              )}
            </g>
          );
        });
      })}
      {s.band && (
        <rect x={X0 - 6} y={Y0 + 7 * BH - 3} width={484} height={BH + 3} rx={5} className="tone-danger" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2, strokeDasharray: '6 4' }} />
      )}
      {s.compressed &&
        need
          .filter((i) => ratioText[i])
          .map((i) => (
            <Label key={i} x={X0 + i * 70 + 31} y={386} size={13} anchor="middle" tone={COLS[i].tone}>
              {ratioText[i]}
            </Label>
          ))}
      {s.band && q === 'point' && (
        <Label x={X0 - 6} y={386} size={13} tone="danger">
          1 granule × 20 file = 20 lần đọc
        </Label>
      )}
      {s.rewrite === 'mutation' && (
        <Label x={X0 - 6} y={386} size={13} tone="danger">
          viết lại cả status.bin của part (23 triệu dòng)
        </Label>
      )}
      {s.rewrite === 'insert' && (
        <g>
          <rect x={X0} y={372} width={472} height={8} rx={3} className="tone-net" style={{ fill: 'var(--tone)', opacity: 0.85 }} />
          <Label x={X0} y={396} size={13} tone="net">
            part mới: 1 dòng (bản refunded), merge sẽ gộp
          </Label>
        </g>
      )}
      {s.vector && (
        <g className="tone-net">
          <rect x={X0 - 4} y={Y0 + 6 * BH - 2} width={70} height={BH * 2 + 1} rx={4} style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2.4 }} />
          <rect x={X0 + 3 * 70 - 4} y={Y0 + 6 * BH - 2} width={70} height={BH * 2 + 1} rx={4} style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2.4 }} />
        </g>
      )}
    </g>
  );
}

function fmtBytes(b: number) {
  if (b >= 1e9) return `${(b / 1e9).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} GB`;
  if (b >= 1e6) return `${(b / 1e6).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} MB`;
  return `${Math.round(b / 1e3)} KB`;
}

function Panel({ s, q, st, z }: { s: S; q: Query; st: Storage; z: boolean }) {
  const box = (tone: Tone, children: ReactNode, title?: ReactNode) => (
    <div className={`minitable tone-${tone}`} style={{ padding: '6px 10px', height: '100%', fontSize: 13.5, lineHeight: '19px' }}>
      {title && <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 4 }}>{title}</div>}
      {children}
    </div>
  );
  const td = { padding: '2px 4px', borderTop: '1px solid var(--line-2)' } as const;
  if (s.panel === 'cols')
    return box(
      'muted',
      <table style={{ width: '100%', borderCollapse: 'collapse', fontFamily: 'var(--mono)', fontSize: 11.5 }}>
        <tbody>
          {[
            ['header tuple', '23 + 4', 'muted'],
            ['id', '8', 'kernel'],
            ['customer_id', '8', 'muted'],
            ['status', '~8', 'dns'],
            ['amount', '~8', 'net'],
            ['created_at', '8', 'app'],
            ['updated_at', '8', 'muted'],
            ['14 cột khác', '~125', 'muted'],
          ].map(([n, b, t]) => (
            <tr key={n}>
              <td style={{ ...td, color: t === 'muted' ? 'var(--text)' : `var(--c-${t})` }}>{n}</td>
              <td style={{ ...td, textAlign: 'right' }}>{b} B</td>
            </tr>
          ))}
          <tr>
            <td style={{ ...td, fontWeight: 700 }}>một dòng</td>
            <td style={{ ...td, textAlign: 'right', fontWeight: 700 }}>≈ 200 B</td>
          </tr>
        </tbody>
      </table>,
      'Một dòng orders',
    );
  if (s.panel === 'oltp')
    return box(
      'danger',
      <div>
        {[
          ['CPU', '5 core bận quét'],
          ['Đĩa', '1,2 GB/s bị chiếm'],
          ['Page cache', '200 GB đi qua RAM'],
          ['Snapshot', 'giữ xmin 167 s'],
          ['VACUUM', 'không dọn được'],
          ['p99 checkout', '35 → 180 ms'],
        ].map(([k, v]) => (
          <div key={k} style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1px dashed var(--line-2)', padding: '3px 0' }}>
            <span>{k}</span>
            <b style={{ color: 'var(--c-danger)' }}>{v}</b>
          </div>
        ))}
        <div style={{ color: 'var(--muted)', fontSize: 12.5, marginTop: 6 }}>số minh hoạ trong lúc báo cáo chạy trên primary</div>
      </div>,
      'Ảnh hưởng tới DB giao dịch',
    );
  if (s.panel === 'codec')
    return box(
      'net',
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
        <tbody>
          {[
            ['created_at', 'Delta + ZSTD', '…07, …07, …08 → 0, 1', '÷30'],
            ['status', 'dictionary', "'paid' → 1 (1 byte)", '÷8'],
            ['cột đã sắp', 'run-length', 'paid × 812', 'rất lớn'],
            ['amount', 'ZSTD', 'số tiền ít lặp', '÷2,5'],
          ].map(([cname, how, ex, k]) => (
            <tr key={cname}>
              <td style={{ ...td, fontFamily: 'var(--mono)', fontSize: 11 }}>{cname}</td>
              <td style={td}>
                {how}
                <div style={{ color: 'var(--muted)', fontSize: 11.5 }}>{ex}</div>
              </td>
              <td style={{ ...td, textAlign: 'right', fontWeight: 700 }}>{k}</td>
            </tr>
          ))}
        </tbody>
      </table>,
      z ? 'Nén theo cột: cùng kiểu, hay lặp' : 'Nén đang tắt (CODEC NONE)',
    );
  if (s.panel === 'vector')
    return box(
      'net',
      <div>
        <div style={{ fontFamily: 'var(--mono)', fontSize: 11.5, marginBottom: 4 }}>amount[0..65408] (mảng liền nhau)</div>
        {[0, 1, 2].map((row) => (
          <div key={row} style={{ display: 'flex', gap: 4, margin: '4px 0' }}>
            {[0, 1, 2, 3].map((k) => (
              <div key={k} style={{ flex: 1, textAlign: 'center', border: '1.5px solid var(--c-net)', borderRadius: 4, fontFamily: 'var(--mono)', fontSize: 11 }}>
                {['129.000', '45.500', '310.000', '88.000', '12.900', '230.000', '99.000', '64.000', '540.000', '71.200', '18.000', '305.000'][row * 4 + k]}
              </div>
            ))}
            <span style={{ fontSize: 12, color: 'var(--muted)', width: 64 }}>1 lệnh</span>
          </div>
        ))}
        <div style={{ marginTop: 6 }}>
          AVX2: cộng <b>4 số 64-bit</b> mỗi lệnh. Không gọi hàm theo từng dòng, không kiểm tra visibility.
        </div>
        <div style={{ color: 'var(--muted)', fontSize: 12.5, marginTop: 4 }}>PostgreSQL: mỗi dòng đi qua scan → filter → agg</div>
      </div>,
      'Xử lý vector hoá (SIMD)',
    );
  if (s.panel === 'mut')
    return box(
      'danger',
      <div style={{ fontFamily: 'var(--mono)', fontSize: 11.5, lineHeight: '18px' }}>
        <div>SELECT * FROM system.mutations</div>
        <div style={{ borderTop: '1px dashed var(--line-2)', marginTop: 4, paddingTop: 4 }}>mutation_id: 0000000042</div>
        <div>command: UPDATE status = …</div>
        <div>parts_to_do: {s.scan > 0 ? 0 : 1}</div>
        <div>is_done: {s.scan > 0 ? 1 : 0}</div>
        <div style={{ fontFamily: 'var(--hand)', fontSize: 13.5, marginTop: 6, color: 'var(--muted)' }}>
          Lệnh trả về ngay; dữ liệu đổi khi mutation chạy xong.
        </div>
      </div>,
      'Mutation đang chờ',
    );
  if (s.panel === 'matrix') {
    const cell = (qq: Query, stt: Storage) => {
      const k = `${qq}-${stt}`;
      const shown = s.matrix.includes(k);
      const v = cost(stt, qq, z);
      const win =
        (qq === 'report' && stt === 'column') || (qq !== 'report' && stt === 'row');
      const cur = qq === q && stt === st;
      return (
        <td
          style={{
            ...td,
            textAlign: 'center',
            fontFamily: 'var(--mono)',
            fontSize: 11,
            color: shown ? (win ? 'var(--c-ok)' : 'var(--c-danger)') : 'var(--muted)',
            fontWeight: cur ? 700 : 400,
            background: cur ? 'var(--hl)' : undefined,
          }}
        >
          {shown ? v.short : '?'}
        </td>
      );
    };
    return box(
      'app',
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
        <thead>
          <tr>
            <th style={{ textAlign: 'left', fontWeight: 400, color: 'var(--muted)' }}></th>
            <th style={{ fontWeight: 400, color: 'var(--c-kernel)' }}>hàng</th>
            <th style={{ fontWeight: 400, color: 'var(--c-net)' }}>cột</th>
          </tr>
        </thead>
        <tbody>
          {(['report', 'point', 'update'] as Query[]).map((qq) => (
            <tr key={qq}>
              <td style={{ ...td, fontSize: 12.5 }}>{qq === 'report' ? 'báo cáo' : qq === 'point' ? 'tra 1 đơn' : 'sửa 1 dòng'}</td>
              {cell(qq, 'row')}
              {cell(qq, 'column')}
            </tr>
          ))}
        </tbody>
      </table>,
      'Truy vấn × cách lưu',
    );
  }
  // metrics
  return box(
    'app',
    <div>
      {s.metrics.length === 0 && <div style={{ color: 'var(--muted)' }}>Chưa chạy truy vấn.</div>}
      {s.metrics.map((m) => {
        const frac = Math.max(0.03, Math.min(1, (Math.log10(m.bytes) - 3) / 9));
        return (
          <div key={m.label} style={{ marginBottom: 12 }}>
            <div style={{ color: `var(--c-${m.tone})`, fontWeight: 600 }}>{m.label}</div>
            <div style={{ height: 14, borderRadius: 4, background: 'var(--panel-2)', margin: '3px 0', overflow: 'hidden' }}>
              <div style={{ width: `${frac * 100}%`, height: '100%', background: `var(--c-${m.tone})`, transition: 'width .4s' }} />
            </div>
            <div style={{ fontSize: 12.5 }}>
              đọc/ghi: <b>{fmtBytes(m.bytes)}</b> · thời gian: <b>{m.time.replace('≈ ', '')}</b>
            </div>
          </div>
        );
      })}
      <div style={{ color: 'var(--muted)', fontSize: 12, marginTop: 2 }}>thanh theo thang log: 1 KB … 1 TB · máy 16 core, NVMe, đĩa lạnh</div>
    </div>,
    `Số byte & thời gian · ${Q_NAME[q].toLowerCase()}`,
  );
}

function Arch({ s }: { s: S }) {
  const f = s.arch;
  const on = (...keys: ArchFocus[]) => f === 'all' || keys.includes(f);
  const info: Record<ArchFocus, ReactNode> = {
    two: (
      <>
        <b>OLTP</b>: nhiều truy vấn nhỏ, ghi lẻ, cần ms, dữ liệu hiện tại. <b>OLAP</b>: ít truy vấn lớn, ghi theo lô, chấp nhận giây, dữ
        liệu nhiều năm.
      </>
    ),
    replica: (
      <>
        Replica = bản sao vật lý của heap: <b>vẫn 200 GB theo hàng</b>. Truy vấn dài bị huỷ sau <code>max_standby_streaming_delay</code>{' '}
        (30 s), hoặc bật <code>hot_standby_feedback</code> thì primary bị bloat.
      </>
    ),
    cdc: (
      <>
        WAL → logical slot → Debezium → Kafka → ClickHouse (chèn theo lô). Trễ vài giây, bắt được DELETE. Canh chừng slot giữ WAL làm đầy
        đĩa primary.
      </>
    ),
    batch: (
      <>
        Watermark 10:05:00 → đọc <code>updated_at</code> từ <b>10:00:00</b> (chồng lấn 5 phút) tới 10:09:59. Đọc dần bằng cursor, gom lô
        50.000 dòng.
      </>
    ),
    insert: (
      <>
        37 lô = <b>37 INSERT = 37 part</b>; merge nền gộp lại. Chèn từng dòng: 3.000 part/giây → <b>Too many parts</b>.
      </>
    ),
    save: (
      <>
        Lưu watermark <b>sau</b> khi ClickHouse nhận đủ. Chết giữa chừng → chạy lại → trùng (ReplacingMergeTree gộp), không mất.
      </>
    ),
    lake: (
      <>
        Parquet: row group → column chunk → page, có min/max, dictionary, RLE. DuckDB/Trino/Spark đọc thẳng, chỉ lấy byte của cột cần.
      </>
    ),
    all: (
      <>
        Giao dịch ở PostgreSQL; dữ liệu chảy sang kho cột bằng CDC hoặc job theo lô; dashboard chỉ chạm kho phân tích.
      </>
    ),
  };
  return (
    <g>
      <Box x={24} y={84} w={120} h={62} title="App / API" sub="3.000 TPS" tone="app" active={on('two')} />
      <Box x={176} y={84} w={160} h={62} title="PostgreSQL" sub="primary · theo hàng" tone="kernel" active={on('two', 'cdc', 'batch')} />
      <Box x={176} y={196} w={160} h={62} title="Read replica" sub="vẫn theo hàng" tone={f === 'replica' ? 'danger' : 'muted'} dashed active={f === 'replica'} />
      <Box x={372} y={84} w={140} h={62} title="Debezium" sub="đọc WAL (CDC)" tone={on('cdc') ? 'net' : 'muted'} active={f === 'cdc'} />
      <Box x={548} y={84} w={110} h={62} title="Kafka" sub="topic orders" tone={on('cdc') ? 'net' : 'muted'} active={f === 'cdc'} />
      <Box x={700} y={84} w={236} h={62} title="ClickHouse" sub="theo cột · OLAP" tone="net" active={on('two', 'cdc', 'insert', 'save')} />
      <Box x={372} y={196} w={286} h={62} title="Sync job theo lô" sub="mỗi 5 phút · watermark" tone={on('batch', 'insert', 'save') ? 'app' : 'muted'} active={['batch', 'insert', 'save'].includes(f)} />
      <Box x={700} y={196} w={236} h={62} title="Dashboard / BI" sub="Grafana, Metabase…" tone="dns" active={on('two', 'lake')} />
      <Box x={372} y={300} w={140} h={62} title="S3: Parquet" sub="mỗi ngày 1 thư mục" tone={on('lake') ? 'dns' : 'muted'} active={f === 'lake'} />
      <Box x={548} y={300} w={150} h={62} title="DuckDB" sub="đọc thẳng Parquet" tone={on('lake') ? 'dns' : 'muted'} active={f === 'lake'} />

      <Wire from={[144, 115]} to={[174, 115]} arrow="end" tone="app" active={on('two')} />
      <Wire from={[256, 146]} to={[256, 194]} arrow="end" tone={f === 'replica' ? 'danger' : 'muted'} active={f === 'replica'} label="WAL" />
      <Wire from={[336, 115]} to={[370, 115]} arrow="end" tone={on('cdc') ? 'net' : 'muted'} active={f === 'cdc'} />
      <Wire from={[512, 115]} to={[546, 115]} arrow="end" tone={on('cdc') ? 'net' : 'muted'} active={f === 'cdc'} />
      <Wire from={[658, 115]} to={[698, 115]} arrow="end" tone={on('cdc') ? 'net' : 'muted'} active={f === 'cdc'} />
      <Wire from={[336, 136]} to={[370, 214]} arrow="end" tone={on('batch', 'save') ? 'app' : 'muted'} active={f === 'batch'} />
      <Wire from={[658, 227]} to={[760, 148]} arrow="end" tone={on('insert', 'save') ? 'app' : 'muted'} active={f === 'insert'} />
      <Wire from={[818, 146]} to={[818, 194]} arrow="end" tone="dns" active={on('two')} />
      <Wire from={[442, 258]} to={[442, 298]} arrow="end" tone={on('lake') ? 'dns' : 'muted'} active={f === 'lake'} />
      <Wire from={[512, 331]} to={[546, 331]} arrow="end" tone={on('lake') ? 'dns' : 'muted'} active={f === 'lake'} />
      <Wire from={[698, 320]} to={[760, 260]} arrow="end" tone={on('lake') ? 'dns' : 'muted'} active={f === 'lake'} />
      {f === 'replica' && <Pill x={30} y={274} text="báo cáo vẫn đọc 200 GB" tone="danger" />}
      {f === 'save' && <Pill x={720} y={300} text="watermark := 10:09:59" tone="ok" solid />}

      <Html x={20} y={372} w={920} h={68}>
        <div className="minitable tone-muted" style={{ padding: '6px 12px', height: '100%', fontSize: 14.5, lineHeight: '20px' }}>
          {info[f]}
        </div>
      </Html>
    </g>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const { storage, query, compress } = parse(inputs);
  const col = storage === 'column';
  const sqlText = col
    ? {
        report: "SELECT toStartOfMonth(created_at) AS month, sum(amount) FROM orders WHERE created_at >= '2026-01-01' GROUP BY month",
        point: `SELECT * FROM orders WHERE id = ${ID}`,
        update: `ALTER TABLE orders UPDATE status = 'refunded' WHERE id = ${ID}`,
      }[query]
    : {
        report: "SELECT date_trunc('month', created_at), sum(amount) FROM orders WHERE created_at >= '2026-01-01' GROUP BY 1",
        point: `SELECT * FROM orders WHERE id = ${ID}`,
        update: `UPDATE orders SET status = 'refunded', updated_at = now() WHERE id = ${ID}`,
      }[query];
  return (
    <Stage label="Lưu theo hàng và lưu theo cột">
      <Html x={20} y={8} w={920} h={56}>
        <div className={`minitable tone-${s.view === 'arch' ? 'muted' : col ? 'net' : 'kernel'}`} style={{ padding: '4px 12px', fontSize: 14, lineHeight: '22px' }}>
          <div style={{ fontFamily: 'var(--mono)', fontSize: 12, whiteSpace: 'nowrap', overflow: 'hidden' }}>
            {s.view === 'arch' ? 'App → PostgreSQL (OLTP) → CDC / job theo lô → ClickHouse, Parquet (OLAP) → Dashboard' : sqlText}
          </div>
          <div>
            orders: 1 tỉ dòng × 20 cột ·{' '}
            <b style={{ color: col ? 'var(--c-net)' : 'var(--c-kernel)' }}>{ST_NAME[storage]}</b> · {Q_NAME[query].toLowerCase()}
            {col && query === 'report' ? (compress ? ' · có nén' : ' · không nén') : ''}
          </div>
        </div>
      </Html>

      {s.view === 'store' ? (
        <>
          {col ? <ColStore s={s} q={query} /> : <RowStore s={s} q={query} />}
          {s.scanText && (
            <g>
              <rect x={22} y={408} width={576} height={24} rx={6} style={{ fill: 'var(--panel-2)', stroke: 'var(--line-2)' }} />
              <rect
                x={22}
                y={408}
                width={Math.max(4, 576 * Math.min(1, s.scan / s.scanMax))}
                height={24}
                rx={6}
                className={`tone-${col ? 'net' : 'kernel'}`}
                style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', transition: 'width var(--dur)' }}
              />
              <Label x={32} y={425} size={14}>
                {s.scanText}
              </Label>
            </g>
          )}
          <Html x={618} y={74} w={322} h={364}>
            <Panel s={s} q={query} st={storage} z={compress} />
          </Html>
        </>
      ) : (
        <Arch s={s} />
      )}

      <Html x={20} y={448} w={920} h={84}>
        <div
          className={`minitable tone-${s.msgTone}`}
          style={{ padding: '8px 14px', height: '100%', fontSize: 16, lineHeight: '22px', display: 'flex', alignItems: 'center' }}
        >
          {s.msg || 'Bấm ▶ để bắt đầu.'}
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần tách OLTP và OLAP?</h2>
      <p>
        Database giao dịch (PostgreSQL, MySQL) được tối ưu cho <b>OLTP</b>: hàng nghìn truy vấn nhỏ mỗi giây, mỗi truy vấn đọc hoặc ghi vài
        dòng, cần vài ms. Câu hỏi của nhóm kinh doanh lại là <b>OLAP</b>: doanh thu theo tháng, tỉ lệ huỷ theo kênh, top sản phẩm theo vùng.
        Mỗi câu quét hàng trăm triệu dòng nhưng chỉ dùng vài cột. Chạy loại thứ hai trên database của loại thứ nhất vừa chậm, vừa làm hại
        người dùng đang mua hàng.
      </p>

      <h2>Cách hoạt động</h2>
      <h3>Lưu theo hàng</h3>
      <p>
        Heap của PostgreSQL chia trang 8 KB, mỗi trang chứa vài chục dòng, mỗi dòng là một khối liền: header rồi tới các cột. Tra một dòng
        qua B-tree chỉ cần vài trang. Nhưng đọc một cột của mọi dòng thì phải đọc cả các cột khác, kiểm tra visibility và “deform” từng
        tuple.
      </p>
      <h3>Lưu theo cột</h3>
      <ul>
        <li>
          <b>Chỉ đọc cột cần.</b> Mỗi cột một file (ClickHouse) hoặc một column chunk (Parquet). Câu dùng 2/20 cột chỉ đọc 2 file.
        </li>
        <li>
          <b>Zone map / sparse index.</b> Lưu min/max cho từng khối (granule, row group, page) để bỏ qua cả khối không thoả WHERE. Hiệu quả
          nhất khi dữ liệu được <b>sắp</b> theo cột hay lọc (ORDER BY trong ClickHouse, clustering trong BigQuery/Snowflake).
        </li>
        <li>
          <b>Nén mạnh.</b> Các giá trị cùng kiểu, hay lặp, đã sắp nằm cạnh nhau: dictionary (status), run-length (giá trị lặp liền nhau),
          delta (thời gian, id tăng dần), rồi LZ4/ZSTD. Tỉ lệ nén 5–15 lần cho cả bảng là bình thường, cột thời gian đã sắp còn hơn nhiều.
        </li>
        <li>
          <b>Vector hoá.</b> Xử lý theo lô hàng nghìn giá trị của một cột bằng vòng lặp chặt và SIMD, thay vì gọi hàm cho từng dòng.
        </li>
      </ul>

      <h2>So sánh</h2>
      <table>
        <thead>
          <tr>
            <th>Truy vấn (1 tỉ dòng, 200 GB)</th>
            <th>Theo hàng (PostgreSQL)</th>
            <th>Theo cột (ClickHouse, có nén)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>SUM 2 cột của 250 triệu dòng</td>
            <td>đọc 200 GB, ~2 phút 47 giây</td>
            <td>đọc ~0,8 GB, ~0,5 giây</td>
          </tr>
          <tr>
            <td>SELECT * một đơn theo id</td>
            <td>5 trang, ~0,1 ms</td>
            <td>1 granule × 20 file, ~15 ms</td>
          </tr>
          <tr>
            <td>UPDATE một dòng</td>
            <td>~1 ms, thấy ngay</td>
            <td>mutation viết lại cả cột của part, vài giây, chạy nền</td>
          </tr>
          <tr>
            <td>INSERT</td>
            <td>từng dòng thoải mái</td>
            <td>theo lô ≥ vài chục nghìn dòng; chèn lẻ → Too many parts</td>
          </tr>
        </tbody>
      </table>
      <p className="muted">
        Số liệu là ước lượng cho máy 16 core, NVMe, đĩa lạnh, để thấy bậc độ lớn. Hãy tự đo với dữ liệu của bạn.
      </p>

      <h2>Lỗi hay gặp & hiểu nhầm</h2>
      <ul>
        <li>
          <b>“Thêm index là báo cáo nhanh.”</b> Index giúp khi lọc ra ít dòng. Báo cáo chạm 25% bảng thì planner bỏ index và quét tuần tự,
          và đúng là nên vậy.
        </li>
        <li>
          <b>“Chạy báo cáo trên read replica là xong.”</b> Replica vẫn lưu theo hàng, vẫn chậm, còn bị huỷ truy vấn do xung đột với recovery
          hoặc gây bloat ngược về primary nếu bật <code>hot_standby_feedback</code>.
        </li>
        <li>
          <b>Dùng ClickHouse như database giao dịch:</b> chèn từng dòng (Too many parts), UPDATE/DELETE thường xuyên (mutation chồng chất),
          tra từng bản ghi với QPS cao.
        </li>
        <li>
          <b>Chọn ORDER BY sai.</b> Khoá sắp xếp quyết định zone map có bỏ được khối hay không. Đặt cột hay lọc theo khoảng (ngày) hoặc cột
          ít giá trị khác nhau lên đầu; đặt <code>id</code> ngẫu nhiên lên đầu thì mọi khối đều có min/max phủ hết dải giá trị.
        </li>
        <li>
          <b>Đồng bộ bằng <code>updated_at &gt; watermark</code> không chồng lấn:</b> bỏ sót transaction commit muộn, vì{' '}
          <code>now()</code> là thời điểm bắt đầu transaction. Lưu watermark trước khi ghi xong thì mất dữ liệu khi job chết.
        </li>
        <li>
          <b>SELECT * trên kho cột.</b> Mỗi cột thêm vào là thêm một file phải đọc; dashboard nên chỉ chọn cột cần.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <ul>
        <li>
          PostgreSQL: <code>EXPLAIN (ANALYZE, BUFFERS)</code> xem số trang đọc; <code>pg_stat_activity.backend_xmin</code> và{' '}
          <code>age(backend_xmin)</code> tìm truy vấn dài đang giữ VACUUM; <code>pg_relation_size('orders')</code> xem kích thước heap.
        </li>
        <li>
          ClickHouse: <code>EXPLAIN indexes = 1 SELECT …</code> xem bao nhiêu partition/granule bị bỏ; <code>system.query_log</code> (
          <code>read_rows</code>, <code>read_bytes</code>); <code>system.columns</code> (<code>data_compressed_bytes</code>,{' '}
          <code>data_uncompressed_bytes</code>) xem tỉ lệ nén từng cột; <code>system.parts</code> và <code>system.mutations</code>.
        </li>
        <li>
          DuckDB: <code>SELECT … FROM 'orders/*.parquet'</code> chạy ngay trên laptop; <code>parquet_metadata('file.parquet')</code> xem row
          group, min/max, encoding.
        </li>
        <li>
          Bài liên quan: <a href="#/lesson/indexing">Index</a>, <a href="#/lesson/query-planner">Query planner</a>,{' '}
          <a href="#/lesson/cdc">CDC</a>, <a href="#/lesson/data-export">Xuất dữ liệu lớn</a>,{' '}
          <a href="#/lesson/replication">Replication</a>, <a href="#/lesson/batch-mapreduce">MapReduce</a>,{' '}
          <a href="#/lesson/lsm-tree">LSM-tree</a> (part bất biến + merge nền của MergeTree cùng tinh thần với LSM).
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'olap-columnar',
  section: 'bigdata',
  order: 771,
  level: 'Middle',
  title: 'OLTP vs OLAP: column store & nén dữ liệu',
  short: 'Column store',
  summary:
    'Câu báo cáo SUM trên 1 tỉ dòng chạy vài giây nhờ lưu theo cột: chỉ đọc cột cần, nén run-length/dictionary, xử lý vector hoá, và vì sao không chạy báo cáo nặng trên DB giao dịch.',
  code: [
    { name: 'postgres.sql', lang: 'sql', source: PG_SQL, caption: 'DB giao dịch: bảng orders lưu theo hàng và 3 truy vấn' },
    { name: 'clickhouse.sql', lang: 'sql', source: CH_SQL, caption: 'Kho phân tích: cùng bảng lưu theo cột (cú pháp ClickHouse)' },
    { name: 'sync', lang: 'go', source: '', variants: SYNC, caption: 'Job theo lô đẩy dữ liệu PostgreSQL → ClickHouse' },
  ],
  inputs: [
    {
      key: 'storage',
      label: 'Kiểu lưu',
      type: 'select',
      options: [
        { value: 'row', label: 'Theo hàng (PostgreSQL heap)' },
        { value: 'column', label: 'Theo cột (ClickHouse MergeTree)' },
      ],
    },
    {
      key: 'query',
      label: 'Truy vấn',
      type: 'select',
      options: [
        { value: 'report', label: 'Báo cáo: SUM theo tháng' },
        { value: 'point', label: 'Tra một đơn theo id' },
        { value: 'update', label: 'Cập nhật status một đơn' },
      ],
    },
    { key: 'compress', label: 'Nén dữ liệu', type: 'toggle', hint: 'Theo hàng: nén ở tầng file system; theo cột: codec Delta/dictionary/ZSTD' },
  ],
  defaults: { storage: 'row', query: 'report', compress: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'kernel', label: 'Lưu theo hàng / PostgreSQL' },
    { tone: 'net', label: 'Lưu theo cột / ClickHouse' },
    { tone: 'app', label: 'created_at · job đồng bộ' },
    { tone: 'dns', label: 'status · dashboard, Parquet' },
    { tone: 'danger', label: 'Chi phí lớn / ảnh hưởng xấu' },
  ],
};

export default lesson;
