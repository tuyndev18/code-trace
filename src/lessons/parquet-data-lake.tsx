import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Label, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Layout = 'csv' | 'flat' | 'part';
type DayState = 'idle' | 'skip' | 'list' | 'read';
type Cell = 'idle' | 'read' | 'skip';

interface Metric {
  listed: string;
  opened: string;
  req: string;
  bytes: string;
  time: string;
  cost: string;
}

interface S {
  view: 'lake' | 'user';
  /** Lake đang ở dạng hàng trăm nghìn file nhỏ mỗi ngày. */
  small: boolean;
  days: DayState[];
  rg: Cell[];
  cols: Cell[];
  footer: Cell;
  stats: boolean;
  /** Đang nói về phần nào của file (tô viền). */
  fileFocus: 'none' | 'rg' | 'chunk' | 'footer';
  m: Metric | null;
  bars: boolean;
  msg: string;
  msgTone: Tone;
}

const LAYOUT_NAME: Record<Layout, string> = {
  csv: 'CSV nén gzip, không phân vùng',
  flat: 'Parquet, không phân vùng',
  part: 'Parquet, phân vùng theo ngày (dt=)',
};

const DAYS = 90;
const COLS = ['event_time', 'event_type', 'country', '17 cột khác'];

/** Ước lượng cho câu "purchase theo country, ngày 30/11" trên 90 ngày dữ liệu. */
function calc(layout: Layout, small: boolean) {
  const fpd = small ? 288000 : 36; // file mỗi ngày
  const dayGB = layout === 'csv' ? 15 : small ? 11 : 9;
  const sorted = layout !== 'csv' && !small;
  const footKB = small ? 4 : 32;
  const days = layout === 'part' ? 1 : DAYS;
  const listed = layout === 'part' ? fpd : DAYS * fpd;
  const files = listed;
  let bytes: number;
  let req: number;
  if (layout === 'csv') {
    bytes = days * dayGB;
    req = files;
  } else {
    const colFrac = layout === 'flat' ? 0.09 : 0.06; // phẳng: phải đọc thêm event_time để lọc ngày
    const rgFrac = sorted ? 0.25 : 1;
    bytes = days * dayGB * colFrac * rgFrac + (files * footKB) / 1e6;
    req = files * (sorted ? 2 : 4);
  }
  const lists = Math.ceil(listed / 1000);
  const time = 1.5 + bytes / 2 + ((req + lists) * 0.03) / 200;
  const cost = (Math.max(bytes, 0.01) / 1000) * 5 + (req * 0.0004) / 1000 + (lists * 0.005) / 1000;
  return { listed, files, req: req + lists, bytes, time, cost };
}

const nf = (n: number, d = 0) => n.toLocaleString('vi-VN', { maximumFractionDigits: d, minimumFractionDigits: 0 });
function count(n: number) {
  if (n >= 1e6) return `${nf(n / 1e6, n >= 1e7 ? 1 : 2)} triệu`;
  return nf(n);
}
function bytesText(gb: number) {
  if (gb >= 1000) return `${nf(gb / 1000, 2)} TB`;
  if (gb >= 1) return `${nf(gb, gb >= 100 ? 0 : 1)} GB`;
  return `${nf(gb * 1000)} MB`;
}
function timeText(sec: number) {
  if (sec < 60) return `${nf(sec, sec < 10 ? 1 : 0)} s`;
  if (sec < 3600) return `≈ ${nf(sec / 60, 1)} phút`;
  return `≈ ${nf(sec / 3600, 1)} giờ`;
}
function costText(usd: number) {
  if (usd < 0.01) return `${nf(usd, 4)} USD`;
  return `${nf(usd, 2)} USD`;
}
function metric(layout: Layout, small: boolean): Metric {
  const c = calc(layout, small);
  return {
    listed: count(c.listed),
    opened: count(c.files),
    req: count(c.req),
    bytes: bytesText(c.bytes),
    time: timeText(c.time),
    cost: costText(c.cost),
  };
}

/* ---------------- Code ---------------- */

const LAKE_SQL = `-- DuckDB (cú pháp gần PostgreSQL). Trino/Athena/Spark SQL có lệnh tương đương.
INSTALL httpfs; LOAD httpfs;

-- 0. Trước đây: CSV nén gzip, mọi file chung một prefix
SELECT country, count(*) AS purchases
FROM read_csv('s3://raw/events-csv/*.csv.gz')
WHERE event_time::date = DATE '2026-11-30' AND event_type = 'purchase'
GROUP BY country;

-- 1. Ghi Parquet: thư mục theo ngày, trong file sắp theo event_type
COPY (
  SELECT *, event_time::date AS dt
  FROM read_json('s3://raw/events/2026-11-30/*.json.gz')
  ORDER BY event_type, country, event_time
) TO 's3://lake/events' (
  FORMAT parquet, COMPRESSION zstd,
  PARTITION_BY (dt), ROW_GROUP_SIZE 1000000
);

-- 2. Câu báo cáo: một ngày, chỉ purchase
SELECT country, count(*) AS purchases
FROM read_parquet('s3://lake/events/*/*.parquet', hive_partitioning = true)
WHERE dt = DATE '2026-11-30' AND event_type = 'purchase'
GROUP BY country ORDER BY purchases DESC LIMIT 10;

-- 3. Footer của một file: row group, min/max từng column chunk
SELECT row_group_id, row_group_num_rows, path_in_schema,
       stats_min_value, stats_max_value, total_compressed_size
FROM parquet_metadata('s3://lake/events/dt=2026-11-30/data_0.parquet')
WHERE path_in_schema IN ('event_type', 'country');

-- 4. Compaction: gộp file nhỏ của ngày đã đóng thành file ~256 MB
COPY (
  SELECT * FROM read_parquet('s3://lake/events/dt=2026-11-29/*.parquet')
  ORDER BY event_type, country, event_time
) TO 's3://lake/events_compact/dt=2026-11-29' (
  FORMAT parquet, COMPRESSION zstd,
  ROW_GROUP_SIZE 1000000, FILE_SIZE_BYTES '256MB'
);
`;

const INSPECT_SH = `# Số file và tổng dung lượng của một ngày
aws s3 ls s3://lake/events/dt=2026-11-30/ --recursive --summarize | tail -2

# Bao nhiêu file nhỏ hơn 32 MB?
aws s3 ls s3://lake/events/dt=2026-11-30/ --recursive \\
  | awk '$3 < 33554432 { n++ } END { print n " / " NR " file nhỏ" }'

# Một file có mấy row group, bao nhiêu dòng
duckdb -c "SELECT num_rows, num_row_groups
  FROM parquet_file_metadata('s3://lake/events/dt=2026-11-30/data_0.parquet')"

# Athena: câu vừa chạy đã quét bao nhiêu byte
aws athena get-query-execution --query-execution-id "$QID" \\
  --query 'QueryExecution.Statistics.DataScannedInBytes'

# Spark: df.explain("formatted") → xem PartitionFilters và PushedFilters
`;

function ref(file: string, src: string, a: string, b?: string) {
  const lines = src.split('\n');
  const i = lines.findIndex((l) => l.includes(a));
  const j = b ? lines.findIndex((l, k) => k >= i && l.includes(b)) : i;
  return `${file}:${i + 1}-${Math.max(i, j) + 1}`;
}
const sq = (a: string, b?: string) => ref('lake.sql', LAKE_SQL, a, b);
const sh = (a: string, b?: string) => ref('inspect.sh', INSPECT_SH, a, b);

/* ---------------- Mô phỏng ---------------- */

function build(inputs: Record<string, unknown>) {
  const raw = String(inputs.layout ?? 'part');
  const layout: Layout = raw === 'csv' || raw === 'flat' ? raw : 'part';
  const smallIn = inputs.small === true;
  const pq = layout !== 'csv';
  const part = layout === 'part';
  const cur = calc(layout, smallIn);

  const r = recorder<S>({
    view: 'lake',
    small: smallIn,
    days: ['idle', 'idle', 'idle', 'idle', 'idle'],
    rg: ['idle', 'idle', 'idle', 'idle'],
    cols: ['idle', 'idle', 'idle', 'idle'],
    footer: 'idle',
    stats: false,
    fileFocus: 'none',
    m: null,
    bars: false,
    msg: '',
    msgTone: 'muted',
  });
  const say = (s: S, msg: string, tone: Tone = 'muted') => {
    s.msg = msg;
    s.msgTone = tone;
  };
  const all = (s: S, d: DayState) => {
    s.days = s.days.map(() => d);
  };

  /* 1 */
  r.step(
    {
      title: 'Bài toán: 300 triệu sự kiện mỗi ngày, giữ 90 ngày',
      note: (
        <>
          <p>
            App thương mại điện tử bắn sự kiện <code>page_view</code>, <code>add_to_cart</code>, <code>purchase</code>… khoảng{' '}
            <b>300 triệu sự kiện/ngày</b>, mỗi sự kiện 20 cột. Giữ 90 ngày là 27 tỷ dòng. Đặt vào PostgreSQL thì quá đắt và quá chậm; đặt vào
            kho phân tích chạy 24/7 thì tốn tiền cả khi không ai truy vấn.
          </p>
          <p>
            Cách phổ biến: ghi file lên <b>object storage</b> (S3, GCS, MinIO), truy vấn bằng engine không trạng thái (Athena, Trino, Spark,
            DuckDB). Đó là <b>data lake</b>. Tốc độ và hoá đơn phụ thuộc gần như hoàn toàn vào <i>cách xếp file</i>. Layout đang xem:{' '}
            <b>{LAYOUT_NAME[layout]}</b>{smallIn ? ', ghi trực tiếp từ streaming nên rất nhiều file nhỏ' : ''}.
          </p>
        </>
      ),
      log: log.app('events: 300M/ngày · 20 cột · giữ 90 ngày'),
    },
    (s) => say(s, `Layout: ${LAYOUT_NAME[layout]}${smallIn ? ' · nhiều file nhỏ' : ''}.`, 'app'),
  );

  /* 2 */
  r.step(
    {
      title: 'Object storage không có thư mục thật',
      note: (
        <>
          <p>
            S3 là kho key → bytes. <code>events/dt=2026-11-30/data_0.parquet</code> chỉ là một key dài; “thư mục” là tiền tố chung. Engine
            biết có những file nào bằng <code>LIST</code> theo tiền tố (tối đa 1.000 key mỗi lần gọi), và đọc file bằng <code>GET</code> với{' '}
            <b>byte range</b>: chỉ lấy đoạn byte cần, không cần tải cả file.
          </p>
          <p>
            Mỗi request mất 20–50 ms và có giá (GET khoảng 0,4 USD/triệu). Vì vậy có hai thứ cần tối thiểu: <b>số byte</b> phải đọc và{' '}
            <b>số request</b> phải gửi.
          </p>
        </>
      ),
      log: log.net('GET /lake/events/dt=2026-11-30/data_0.parquet  Range: bytes=268402112-268435455 → 206'),
    },
    (s) => say(s, 'Hai thứ phải tối thiểu: byte phải đọc và số request.', 'net'),
  );

  /* 3 */
  r.step(
    {
      title: part ? 'Layout: mỗi ngày một tiền tố dt=YYYY-MM-DD/' : pq ? 'Layout: mọi file Parquet chung một tiền tố' : 'Layout: file CSV.gz chung một tiền tố',
      note: (
        <>
          {part ? (
            <p>
              Job ghi đặt file vào <code>events/dt=2026-11-30/</code>. Kiểu đặt tên <code>cột=giá_trị/</code> gọi là <b>Hive partitioning</b>:
              engine hiểu <code>dt</code> là một cột ảo lấy từ đường dẫn, không cần lưu trong file.
            </p>
          ) : (
            <p>
              Mọi file nằm chung <code>events/</code>, tên theo thứ tự ghi. Muốn biết file nào chứa ngày 30/11, engine phải mở từng file ra xem.
            </p>
          )}
          <p>
            {smallIn
              ? 'Pipeline streaming (Kafka Connect / Flink) flush mỗi phút cho từng writer: 200 writer × 1.440 phút = 288.000 file/ngày, mỗi file khoảng 40 KB.'
              : 'Job ghi theo lô mỗi đêm, mỗi ngày khoảng 36 file × 256 MB (9 GB Parquet zstd; CSV.gz cùng dữ liệu là 15 GB).'}
          </p>
        </>
      ),
      code: pq ? sq('-- 1. Ghi Parquet', 'PARTITION_BY (dt)') : sq('-- 0. Trước đây', "FROM read_csv"),
      log: log.os(`aws s3 ls … --summarize → ${count(cur.listed * (part ? DAYS : 1))} objects`),
    },
    (s) => say(s, smallIn ? 'Mỗi ô vuông nhỏ đại diện hàng nghìn file 40 KB.' : 'Mỗi ô đại diện vài file 256 MB.', 'kernel'),
  );

  /* 4 */
  r.step(
    {
      title: 'Câu báo cáo: purchase theo quốc gia, ngày 30/11',
      note: (
        <>
          <p>
            Câu hỏi hằng sáng của team marketing: hôm qua mỗi quốc gia có bao nhiêu lượt mua. Câu chỉ cần <b>1 ngày</b> trong 90 ngày, <b>3 cột</b>{' '}
            trong 20 (ngày, event_type, country), và chỉ sự kiện <code>purchase</code> (khoảng 3% số dòng).
          </p>
          <p>Engine tốt là engine bỏ qua được nhiều nhất phần không liên quan. Xem nó bỏ được gì với layout này.</p>
        </>
      ),
      code: pq ? sq('-- 2. Câu báo cáo', 'LIMIT 10;') : sq('-- 0. Trước đây', 'GROUP BY country;'),
      log: log.app("athena: SELECT country, count(*) … WHERE dt = DATE '2026-11-30' AND event_type = 'purchase'"),
    },
    (s) => say(s, 'Cần: 1/90 ngày, 3/20 cột, ~3% dòng.', 'app'),
  );

  /* 5 */
  r.step(
    {
      title: pq ? 'Bên trong Parquet: row group' : 'Bên trong CSV.gz: một dòng chữ dài',
      note: pq ? (
        <>
          <p>
            File Parquet chia theo chiều ngang thành các <b>row group</b>, thường khoảng 1 triệu dòng (vài chục tới 128 MB). Row group là đơn
            vị song song hoá: mỗi worker đọc một row group độc lập.
          </p>
          {smallIn && <p>File 40 KB chỉ có <b>một</b> row group vài trăm dòng: quá nhỏ để thống kê có ích, và quá nhỏ để nén tốt.</p>}
        </>
      ) : (
        <>
          <p>
            Mỗi dòng CSV là một chuỗi chứa đủ 20 cột. Muốn lấy cột country phải đọc, giải nén và tách cả dòng. gzip lại không cho nhảy vào giữa
            file: một file chỉ một worker đọc được, từ đầu tới cuối.
          </p>
          <p>Không có thống kê nào cho biết file chứa ngày nào: engine phải đọc tất cả.</p>
        </>
      ),
    },
    (s) => {
      s.fileFocus = 'rg';
      say(s, pq ? 'Chia ngang: row group.' : 'CSV: đọc hết từng byte, không bỏ qua được gì.', pq ? 'app' : 'danger');
    },
  );

  /* 6 */
  r.step(
    {
      title: pq ? 'Column chunk và page: lưu theo cột' : 'Nén: CSV.gz vẫn to hơn Parquet',
      note: pq ? (
        <>
          <p>
            Trong mỗi row group, mỗi cột nằm liền nhau thành một <b>column chunk</b>, chia tiếp thành <b>page</b> ~1 MB. Cột cùng kiểu, giá trị
            lặp lại nhiều nên mã hoá rất gọn: <code>event_type</code> chỉ có 12 giá trị khác nhau, dictionary encoding biến mỗi giá trị thành
            vài bit, rồi RLE gộp các giá trị lặp liên tiếp. Sau cùng mới nén zstd.
          </p>
          <p>
            Hệ quả: muốn đọc cột <code>country</code> thì GET đúng dải byte của column chunk đó, bỏ qua 19 cột còn lại. Ý tưởng giống bài{' '}
            <a href="#/lesson/olap-columnar">OLAP & lưu theo cột</a>.
          </p>
        </>
      ) : (
        <p>
          gzip nén cả dòng trộn lẫn số, chuỗi, JSON nên tỷ lệ kém hơn mã hoá theo cột. Cùng dữ liệu: CSV.gz 15 GB/ngày, Parquet zstd 9 GB/ngày.
        </p>
      ),
    },
    (s) => {
      s.fileFocus = 'chunk';
      say(s, pq ? 'Chia dọc: mỗi cột một column chunk.' : 'CSV.gz: 15 GB/ngày, Parquet: 9 GB/ngày.', pq ? 'app' : 'kernel');
    },
  );

  /* 7 */
  r.step(
    {
      title: pq ? 'Footer: bản đồ của file, có min/max' : 'CSV không có footer, không có thống kê',
      note: pq ? (
        <>
          <p>
            Cuối file là <b>footer</b>: schema, vị trí byte của từng column chunk, số dòng, và <b>min/max</b> (có khi cả số null, bloom filter)
            của từng chunk. Engine đọc 8 byte cuối (độ dài footer + chữ <code>PAR1</code>), rồi đọc footer, rồi mới quyết định đọc gì.
          </p>
          <p>
            Min/max chỉ có ích khi dữ liệu trong file được <b>sắp xếp</b> theo cột cần lọc.{' '}
            {smallIn
              ? 'File streaming ghi theo thứ tự đến nên mọi row group đều có event_type từ add_to_cart tới view.'
              : 'Job ghi đã ORDER BY event_type, nên mỗi row group chỉ chứa một khoảng hẹp.'}
          </p>
        </>
      ) : (
        <p>Muốn biết file có dòng purchase của ngày 30/11 không, cách duy nhất là đọc hết file.</p>
      ),
      code: pq ? sq('-- 3. Footer', "WHERE path_in_schema IN") : undefined,
    },
    (s) => {
      s.fileFocus = 'footer';
      s.stats = pq;
      say(s, pq ? 'Footer: vị trí từng chunk + min/max.' : 'Không có gì để bỏ qua.', pq ? 'dns' : 'danger');
    },
  );

  /* 8 LIST */
  r.step(
    {
      title: part ? 'Engine bước 1: LIST chỉ một tiền tố (partition pruning)' : 'Engine bước 1: LIST toàn bộ 90 ngày',
      note: part ? (
        <>
          <p>
            Điều kiện <code>dt = DATE '2026-11-30'</code> khớp đúng tên thư mục. Engine chỉ LIST <code>events/dt=2026-11-30/</code>: 89 ngày còn
            lại bị loại <b>trước khi mở bất kỳ file nào</b>. Đó là <b>partition pruning</b>.
          </p>
          <p>
            Pruning chỉ xảy ra khi điều kiện viết trên đúng cột partition. Viết <code>WHERE event_time::date = …</code> thay vì{' '}
            <code>dt = …</code> là engine phải quét đủ 90 thư mục.
          </p>
        </>
      ) : (
        <p>
          Không có cột partition, engine phải LIST cả <code>events/</code>: {count(cur.listed)} file, {count(Math.ceil(cur.listed / 1000))} lần gọi
          LIST. Không file nào bị loại ở bước này.
        </p>
      ),
      log: log.net(`LIST → ${count(cur.listed)} file`),
    },
    (s) => {
      s.fileFocus = 'none';
      if (part) s.days = ['skip', 'skip', 'skip', 'skip', 'list'];
      else all(s, 'list');
      say(s, part ? 'Loại 89/90 ngày chỉ bằng tên thư mục.' : `Phải xét ${count(cur.listed)} file.`, part ? 'ok' : 'danger');
    },
  );

  /* 9 footer */
  r.step(
    {
      title: pq ? 'Bước 2: đọc footer của từng file còn lại' : 'Bước 2: GET nguyên từng file',
      note: pq ? (
        <>
          <p>
            Với mỗi file còn lại, engine GET footer (vài chục KB). {part ? `Ở đây là ${count(cur.files)} file.` : `Ở đây là ${count(cur.files)} file của cả 90 ngày.`}
            {smallIn ? ' Mỗi file 40 KB mà footer đã 4 KB: 10% dữ liệu đọc vào chỉ là siêu dữ liệu.' : ''}
          </p>
        </>
      ) : (
        <p>CSV.gz không đọc từng phần được: mỗi file là một GET toàn bộ, giải nén từ đầu.</p>
      ),
      log: log.net(pq ? `${count(cur.files)} × GET footer (Range: bytes=-65536)` : `${count(cur.files)} × GET toàn file`),
    },
    (s) => {
      s.footer = pq ? 'read' : 'idle';
      s.fileFocus = 'footer';
      say(s, pq ? `Đọc footer của ${count(cur.files)} file.` : `GET nguyên ${count(cur.files)} file.`, pq ? 'dns' : 'danger');
    },
  );

  /* 10 column pruning */
  r.step(
    {
      title: pq ? 'Bước 3: chỉ đọc cột cần (column pruning)' : 'Bước 3: tách cả 20 cột của mọi dòng',
      note: pq ? (
        <>
          <p>
            Câu cần <code>event_type</code> và <code>country</code>
            {part ? '; ngày lấy từ tên thư mục nên không cần đọc event_time' : ', và event_time để lọc ngày vì không có cột partition'}. 17 cột
            còn lại (user_id, payload JSON, user_agent…) chiếm hơn 90% dung lượng, không bị chạm tới.
          </p>
          <p>
            Vì vậy <code>SELECT *</code> trên data lake là thói quen đắt: Athena tính tiền theo byte quét, chọn cột là trả ít tiền hơn.
          </p>
        </>
      ) : (
        <p>Dù chỉ cần 3 cột, mọi byte của 20 cột vẫn phải đi qua mạng, giải nén và tách chuỗi.</p>
      ),
    },
    (s) => {
      s.fileFocus = 'chunk';
      s.cols = pq ? [part ? 'skip' : 'read', 'read', 'read', 'skip'] : ['read', 'read', 'read', 'read'];
      say(s, pq ? `Đọc ${part ? 2 : 3}/20 cột.` : 'Đọc 20/20 cột.', pq ? 'ok' : 'danger');
    },
  );

  /* 11 predicate pushdown */
  const sortedNow = pq && !smallIn;
  r.step(
    {
      title: pq ? 'Bước 4: min/max loại row group (predicate pushdown)' : 'Bước 4: lọc sau khi đã đọc',
      note: pq ? (
        sortedNow ? (
          <>
            <p>
              Điều kiện <code>event_type = 'purchase'</code> được <b>đẩy xuống</b> lớp đọc file. Footer cho biết RG0 có event_type từ{' '}
              <code>add_to_cart</code> tới <code>click</code>: không thể chứa purchase, bỏ. Chỉ RG2 (min = max = purchase) được đọc.
            </p>
            <p>Được vậy là nhờ job ghi đã sắp xếp theo event_type. Cùng dữ liệu, không sắp xếp thì min/max của mọi row group đều rộng và vô dụng.</p>
          </>
        ) : (
          <>
            <p>
              Mọi row group đều có min = <code>add_to_cart</code>, max = <code>view</code>: “purchase” nằm trong khoảng, nên không bỏ được row
              group nào. Pushdown vẫn chạy, chỉ là không có gì để loại.
            </p>
            <p>Muốn min/max có tác dụng, dữ liệu trong file phải được sắp xếp theo cột hay lọc. Đó là việc của compaction ở các bước sau.</p>
          </>
        )
      ) : (
        <p>CSV không có cơ chế này: engine đọc hết rồi mới vứt 97% dòng không phải purchase.</p>
      ),
    },
    (s) => {
      s.stats = pq;
      s.rg = sortedNow ? ['skip', 'skip', 'read', 'skip'] : ['read', 'read', 'read', 'read'];
      if (part) s.days = ['skip', 'skip', 'skip', 'skip', 'read'];
      else all(s, 'read');
      say(s, sortedNow ? 'Chỉ đọc 1/4 row group.' : 'Không loại được row group nào.', sortedNow ? 'ok' : 'danger');
    },
  );

  /* 12 kết quả */
  r.step(
    {
      title: `Kết quả: quét ${bytesText(cur.bytes)}, ${timeText(cur.time)}`,
      note: (
        <>
          <p>
            Với layout này: LIST {count(cur.listed)} file, mở {count(cur.files)} file, {count(cur.req)} request S3, quét{' '}
            <b>{bytesText(cur.bytes)}</b>, mất <b>{timeText(cur.time)}</b>, tốn khoảng <b>{costText(cur.cost)}</b> mỗi lần chạy.
          </p>
          <p className="muted">
            Ước lượng với giả định: 200 luồng đọc song song, 30 ms/request, quét 2 GB/s, Athena 5 USD/TB, GET 0,4 USD/triệu. Số tuyệt đối tuỳ
            engine; tỷ lệ giữa các layout mới là điều cần nhớ.
          </p>
        </>
      ),
      log: log.ok(`DataScannedInBytes ≈ ${bytesText(cur.bytes)} · ${timeText(cur.time)}`),
    },
    (s) => {
      s.m = metric(layout, smallIn);
      say(s, `Quét ${bytesText(cur.bytes)}, ${timeText(cur.time)}, ${costText(cur.cost)}.`, cur.time < 30 ? 'ok' : 'danger');
    },
  );

  /* 13 so sánh */
  const c3 = (['csv', 'flat', 'part'] as Layout[]).map((l) => calc(l, smallIn));
  r.step(
    {
      title: 'So sánh 3 layout trên cùng câu hỏi',
      note: (
        <>
          <p>
            {smallIn ? 'Với file nhỏ: ' : ''}CSV.gz quét {bytesText(c3[0].bytes)}, Parquet phẳng {bytesText(c3[1].bytes)}, Parquet phân vùng
            theo ngày {bytesText(c3[2].bytes)}. Khoảng cách là hàng nghìn lần, và gần như toàn bộ đến từ ba lần “bỏ qua”: bỏ thư mục, bỏ cột,
            bỏ row group.
          </p>
          <p>Biểu đồ dùng thang log: mỗi vạch là gấp 10 lần.</p>
        </>
      ),
    },
    (s) => {
      s.bars = true;
      say(s, 'Partition pruning + column pruning + min/max: ba tầng bỏ qua.', 'ok');
    },
  );

  /* 14 small files: nguồn gốc */
  const sm = calc(layout, true);
  r.step(
    {
      title: smallIn ? 'Vì sao có 288.000 file mỗi ngày?' : 'Nếu ghi thẳng từ streaming: 288.000 file mỗi ngày',
      note: (
        <>
          <p>
            Team muốn dữ liệu tươi trong vài phút nên cho Kafka Connect S3 sink (hoặc Flink, Spark Structured Streaming) ghi thẳng vào lake.
            Mỗi writer flush khi đầy bộ đệm <i>hoặc</i> sau 60 giây. Ban đêm mỗi phút chỉ vài trăm sự kiện mỗi writer, nên file chỉ vài chục
            KB. 200 writer × 1.440 phút = <b>288.000 file/ngày</b>, 26 triệu file sau 90 ngày.
          </p>
          <p>Không có lỗi nào, chỉ là mỗi tháng truy vấn chậm hơn một chút.</p>
        </>
      ),
      log: log.os('connect-s3-sink: flush.size=100000, rotate.interval.ms=60000 · 200 tasks'),
    },
    (s) => {
      s.small = true;
      s.m = null;
      s.days = ['idle', 'idle', 'idle', 'idle', 'idle'];
      s.rg = ['idle', 'idle', 'idle', 'idle'];
      s.cols = ['idle', 'idle', 'idle', 'idle'];
      s.footer = 'idle';
      s.stats = pq;
      s.fileFocus = 'none';
      say(s, '288.000 file × ~40 KB mỗi ngày.', 'danger');
    },
  );

  /* 15 hậu quả */
  r.step(
    {
      title: 'Cái giá của file nhỏ',
      note: (
        <>
          <ul>
            <li>
              <b>Request</b>: mỗi file tốn LIST + GET footer + GET từng chunk. Cùng 9 GB mà {count(sm.req)} request thay vì vài trăm.
            </li>
            <li>
              <b>Lập kế hoạch</b>: Spark/Trino tạo một split cho mỗi file; driver phải giữ danh sách hàng trăm nghìn file trong RAM.
            </li>
            <li>
              <b>Nén và thống kê kém</b>: row group vài trăm dòng thì dictionary nhỏ, min/max rộng, footer chiếm tỷ lệ lớn.
            </li>
          </ul>
          <p>
            Với layout này: quét {bytesText(sm.bytes)}, mất <b>{timeText(sm.time)}</b>, khoảng {costText(sm.cost)} mỗi lần, phần lớn là thời gian
            và tiền request.
          </p>
        </>
      ),
      code: sh('# Bao nhiêu file nhỏ', 'awk'),
      log: [log.warn(`${count(sm.req)} request S3 cho một câu truy vấn`), log.warn('SlowDown: Please reduce your request rate (503)')],
    },
    (s) => {
      s.m = metric(layout, true);
      s.days = part ? ['skip', 'skip', 'skip', 'skip', 'read'] : ['read', 'read', 'read', 'read', 'read'];
      s.cols = pq ? [part ? 'skip' : 'read', 'read', 'read', 'skip'] : ['read', 'read', 'read', 'read'];
      s.rg = ['read', 'read', 'read', 'read'];
      s.footer = pq ? 'read' : 'idle';
      say(s, `File nhỏ: ${count(sm.req)} request, ${timeText(sm.time)}.`, 'danger');
    },
  );

  /* 16 compaction */
  r.step(
    {
      title: 'Compaction: gộp lại thành file ~256 MB, có sắp xếp',
      note: (
        <>
          <p>
            Job compaction chạy mỗi giờ cho các partition đã “đóng” (ngày hôm qua, giờ trước): đọc hết file nhỏ, <b>sắp xếp</b> theo event_type,
            country, ghi lại thành file 128–512 MB, rồi mới xoá file cũ. Streaming vẫn ghi file nhỏ vào partition đang mở; người đọc chỉ chịu
            file nhỏ ở vài giờ gần nhất.
          </p>
          <p>
            Bước nguy hiểm là <b>đổi</b> file: xoá file cũ trước khi ghi xong file mới, hoặc truy vấn đọc lúc cả hai cùng có mặt (đếm đôi). Table
            format như <b>Apache Iceberg</b>, <b>Delta Lake</b> làm việc đổi này nguyên tử bằng snapshot metadata:{' '}
            <code>CALL system.rewrite_data_files(…)</code> hoặc <code>OPTIMIZE events ZORDER BY (event_type)</code>.
          </p>
        </>
      ),
      code: sq('-- 4. Compaction', "FILE_SIZE_BYTES '256MB'"),
      log: log.ok('compaction dt=2026-11-29: 288.000 file (11 GB) → 36 file (9 GB), 7 phút'),
    },
    (s) => {
      s.small = false;
      s.m = null;
      s.days = ['idle', 'idle', 'idle', 'idle', 'idle'];
      s.rg = ['idle', 'idle', 'idle', 'idle'];
      s.cols = ['idle', 'idle', 'idle', 'idle'];
      s.footer = 'idle';
      s.stats = pq;
      say(s, 'Gộp + sắp xếp: ít file hơn, min/max hẹp hơn, nén tốt hơn.', 'ok');
    },
  );

  /* 17 sau compaction */
  const cp = calc(layout, false);
  r.step(
    {
      title: `Sau compaction: ${timeText(cp.time)} thay vì ${timeText(sm.time)}`,
      note: (
        <>
          <p>
            Cùng câu hỏi, cùng layout: {count(cp.req)} request, quét {bytesText(cp.bytes)}, {timeText(cp.time)}.{' '}
            {pq
              ? 'Ngoài việc ít request, file đã sắp xếp cho phép min/max loại 3/4 row group.'
              : 'Ít request hơn, nhưng CSV vẫn phải đọc mọi byte: compaction thường đi cùng việc chuyển sang Parquet.'}
          </p>
        </>
      ),
      log: log.ok(`sau compaction: ${count(cp.req)} request, ${bytesText(cp.bytes)}`),
    },
    (s) => {
      s.m = metric(layout, false);
      s.days = part ? ['skip', 'skip', 'skip', 'skip', 'read'] : ['read', 'read', 'read', 'read', 'read'];
      s.cols = pq ? [part ? 'skip' : 'read', 'read', 'read', 'skip'] : ['read', 'read', 'read', 'read'];
      s.rg = pq ? ['skip', 'skip', 'read', 'skip'] : ['read', 'read', 'read', 'read'];
      s.footer = pq ? 'read' : 'idle';
      say(s, `Sau compaction: ${timeText(cp.time)}, ${costText(cp.cost)}.`, 'ok');
    },
  );

  /* 18 partition sai */
  r.step(
    {
      title: 'Chọn khoá partition sai: theo user_id',
      note: (
        <>
          <p>
            Một kỹ sư thấy nhiều câu lọc theo <code>user_id</code> nên đổi sang <code>PARTITION_BY (dt, user_id)</code>. App có 50 triệu người
            dùng, mỗi ngày 8 triệu người hoạt động: <b>8 triệu thư mục mỗi ngày</b>, mỗi thư mục một file vài KB chứa trung bình 37 sự kiện.
          </p>
          <p>
            Đây là bài toán file nhỏ phiên bản tệ nhất, và không compaction nào cứu được vì mỗi file đã là cả partition. Hive metastore/Glue
            cũng gục khi phải lưu hàng trăm triệu partition.
          </p>
        </>
      ),
      log: log.warn('Glue: GetPartitions timed out · 720.000.000 partitions'),
    },
    (s) => {
      s.view = 'user';
      s.m = null;
      say(s, 'Partition theo cột nhiều giá trị: hàng triệu thư mục, file vài KB.', 'danger');
    },
  );

  /* 19 quy tắc */
  r.step(
    {
      title: 'Quy tắc chọn partition',
      note: (
        <>
          <ul>
            <li>
              Partition theo cột <b>hầu như câu nào cũng lọc</b> và có <b>ít giá trị</b>: ngày là lựa chọn mặc định. Thêm giờ chỉ khi một ngày
              vượt vài trăm GB.
            </li>
            <li>
              Mỗi partition nên có ít nhất vài trăm MB đến vài GB, mỗi file 128 MB – 1 GB. Dưới mức đó là thừa thư mục, thiếu dữ liệu.
            </li>
            <li>
              Cột nhiều giá trị như <code>user_id</code> thì <b>sắp xếp</b> trong file (hoặc bloom filter, Z-order), để min/max và bloom filter
              làm phần loại bỏ. Xem thêm cách PostgreSQL chia bảng ở <a href="#/lesson/table-partitioning">Partition bảng</a>.
            </li>
          </ul>
        </>
      ),
      log: log.ok('PARTITION_BY (dt) · ORDER BY event_type, user_id trong file'),
    },
    (s) => {
      s.view = 'lake';
      s.small = false;
      s.days = ['idle', 'idle', 'idle', 'idle', 'idle'];
      say(s, 'Partition: ít giá trị, luôn được lọc. Cột nhiều giá trị: sắp xếp trong file.', 'ok');
    },
  );

  /* 20 sự kiện đến muộn */
  r.step(
    {
      title: 'Sự kiện đến muộn ghi vào partition cũ',
      note: (
        <>
          <p>
            App mobile mất mạng, 2 ngày sau mới gửi lô sự kiện. Partition theo <b>thời gian sự kiện</b> thì lô này rơi vào{' '}
            <code>dt=2026-11-28/</code> vốn đã compaction xong: phải compaction lại, và báo cáo của ngày 28 đổi số sau khi đã gửi đi.
          </p>
          <p>
            Hai cách thường dùng: partition theo <b>ngày nhận</b> (ingest date) và lọc thêm theo event_time, hoặc vẫn theo ngày sự kiện nhưng quy
            ước báo cáo “chốt” sau 3 ngày. Bài <a href="#/lesson/stream-processing">Xử lý luồng</a> nói về watermark cho dữ liệu đến muộn.
          </p>
        </>
      ),
      log: log.warn('late events: 1,8 triệu sự kiện cho dt=2026-11-28 (đến 2026-11-30)'),
    },
    (s) => {
      s.days = ['idle', 'idle', 'list', 'idle', 'idle'];
      say(s, 'Dữ liệu đến muộn làm partition cũ phải ghi lại.', 'kernel');
    },
  );

  /* 21 table format */
  r.step(
    {
      title: 'Table format: Iceberg / Delta thay cho LIST',
      note: (
        <>
          <p>
            Parquet là định dạng <i>file</i>. Iceberg và Delta Lake thêm một lớp <i>bảng</i>: file manifest liệt kê mọi data file kèm partition
            và min/max. Engine đọc manifest thay vì LIST hàng nghìn key, nên lập kế hoạch nhanh và nhất quán.
          </p>
          <p>
            Thêm vào đó: ghi và compaction nguyên tử (snapshot), đọc lại phiên bản cũ (time travel), thêm/đổi tên cột an toàn, và hidden
            partitioning (<code>PARTITIONED BY (days(event_time))</code>) để người viết câu truy vấn không phải nhớ cột dt.
          </p>
        </>
      ),
      log: log.app('iceberg: snapshot 8842 · 3.240 data files · plan 180 ms'),
    },
    (s) => {
      s.days = ['skip', 'skip', 'skip', 'skip', 'read'];
      say(s, 'Manifest liệt kê file và thống kê: không cần LIST, đổi file nguyên tử.', 'dns');
    },
  );

  /* 22 kiểm chứng */
  r.step(
    {
      title: 'Tự kiểm chứng trên lake của bạn',
      note: (
        <>
          <p>
            Ba câu hỏi để kiểm tra một lake: mỗi partition có bao nhiêu file và file trung bình bao lớn; mỗi file có mấy row group và min/max có
            hẹp không; câu truy vấn hằng ngày quét bao nhiêu byte.
          </p>
          <p>
            Athena trả về <code>DataScannedInBytes</code>, Spark có <code>PartitionFilters</code> và <code>PushedFilters</code> trong{' '}
            <code>explain</code>, DuckDB có <code>EXPLAIN ANALYZE</code>. Nếu byte quét gần bằng dung lượng cả bảng, pruning không xảy ra.
          </p>
        </>
      ),
      code: sh('# Số file', "PushedFilters"),
      log: log.os('aws s3 ls … --summarize → Total Objects: 36 · Total Size: 9.4 GiB'),
    },
    (s) => {
      s.m = metric(layout, false);
      say(s, 'Đo: số file, kích thước file, row group, byte quét.', 'kernel');
    },
  );

  /* 23 tổng kết */
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Data lake nhanh và rẻ khi engine bỏ qua được nhiều nhất: <b>partition</b> bỏ thư mục, <b>Parquet</b> bỏ cột, <b>min/max trên dữ liệu
            đã sắp xếp</b> bỏ row group. File nhỏ phá cả ba, nên streaming luôn cần compaction đi kèm. Khoá partition phải ít giá trị và luôn
            được lọc.
          </p>
          <p>
            Thử đổi <b>Layout</b> và bật/tắt <b>file nhỏ</b> để so các con số. Dữ liệu vào lake thường đến từ{' '}
            <a href="#/lesson/etl-incremental">ETL tăng dần</a> hoặc <a href="#/lesson/cdc">CDC</a>, và được xử lý bởi{' '}
            <a href="#/lesson/batch-mapreduce">job theo lô</a>.
          </p>
        </>
      ),
      log: log.ok('done'),
    },
    (s) => {
      s.bars = true;
      s.m = metric(layout, smallIn);
      s.small = smallIn;
      say(s, 'Bỏ thư mục, bỏ cột, bỏ row group. Và giữ file đủ lớn.', 'ok');
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const DAY_LABEL = ['dt=11-26', 'dt=11-27', 'dt=11-28', 'dt=11-29', 'dt=11-30'];

function dayTone(d: DayState): Tone {
  return d === 'read' ? 'ok' : d === 'list' ? 'kernel' : 'muted';
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const raw = String(inputs.layout ?? 'part');
  const layout: Layout = raw === 'csv' || raw === 'flat' ? raw : 'part';
  const pq = layout !== 'csv';
  const part = layout === 'part';
  const sorted = pq && !s.small;
  const nRg = s.small ? 1 : 4;

  const colX = (i: number) => 34 + i * 84;

  return (
    <Stage label="Mô phỏng data lake với Parquet">
      <Label x={20} y={30} size={18} weight={700}>
        {LAYOUT_NAME[layout]}
      </Label>
      <Label x={940} y={30} size={14} anchor="end" tone={s.small ? 'danger' : 'ok'}>
        {s.small ? '288.000 file/ngày × ~40 KB' : '36 file/ngày × ~256 MB'}
      </Label>

      {/* ---- Object storage ---- */}
      <Box
        x={20}
        y={44}
        w={440}
        h={292}
        title="Object storage: s3://lake/events/"
        sub={s.view === 'user' ? 'PARTITION_BY (dt, user_id)' : part ? 'mỗi ngày một tiền tố dt=' : 'mọi file chung một tiền tố'}
        tone="hw"
      />
      {s.view === 'user' ? (
        <g>
          {Array.from({ length: 12 }).map((_, row) =>
            Array.from({ length: 22 }).map((__, c) => (
              <rect
                key={`${row}-${c}`}
                x={36 + c * 19}
                y={96 + row * 16}
                width={15}
                height={11}
                rx={2}
                className="tone-danger"
                style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 0.8 }}
              />
            )),
          )}
          <Label x={36} y={300} size={12} mono tone="danger">
            dt=2026-11-30/user_id=1/ … user_id=49999817/
          </Label>
          <Label x={36} y={320} size={13} tone="danger">
            8 triệu thư mục mỗi ngày · mỗi file ~3 KB
          </Label>
        </g>
      ) : (
        <g>
          {!part && (
            <Label x={36} y={110} size={13} tone="muted">
              không có thư mục theo ngày: phải mở file mới biết
            </Label>
          )}
          {DAY_LABEL.map((d, i) => {
            const st = s.days[i];
            const t = dayTone(st);
            const skip = st === 'skip';
            return (
              <g key={d} opacity={skip ? 0.35 : 1}>
                {part && (
                  <g className={`tone-${t}`}>
                    <rect x={colX(i)} y={94} width={76} height={22} rx={5} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
                    <text x={colX(i) + 38} y={109} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--tone)' }}>
                      {d}
                    </text>
                    {skip && (
                      <line x1={colX(i) + 4} x2={colX(i) + 72} y1={105} y2={105} style={{ stroke: 'var(--c-danger)', strokeWidth: 2 }} />
                    )}
                  </g>
                )}
                {s.small
                  ? Array.from({ length: 16 }).map((_, row) =>
                      Array.from({ length: 8 }).map((__, c) => (
                        <rect
                          key={`${row}-${c}`}
                          x={colX(i) + 2 + c * 9}
                          y={124 + row * 10}
                          width={7}
                          height={7}
                          rx={1.5}
                          className={`tone-${t === 'muted' ? 'danger' : t}`}
                          style={{ fill: st === 'read' ? 'var(--tone)' : 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 0.7 }}
                        />
                      )),
                    )
                  : Array.from({ length: 5 }).map((_, j) => (
                      <g key={j} className={`tone-${t}`}>
                        <rect
                          x={colX(i)}
                          y={124 + j * 30}
                          width={76}
                          height={24}
                          rx={4}
                          style={{ fill: st === 'read' ? 'var(--tone-bg)' : 'transparent', stroke: 'var(--tone)', strokeWidth: st === 'read' ? 2 : 1 }}
                        />
                        <text x={colX(i) + 38} y={140 + j * 30} textAnchor="middle" fontSize={10} className="mono" style={{ fill: 'var(--tone)' }}>
                          {pq ? '256 MB' : 'csv.gz'}
                        </text>
                      </g>
                    ))}
              </g>
            );
          })}
          <Label x={36} y={300} size={12} tone="muted">
            {part ? '5 ngày gần nhất · thêm 85 thư mục ngày cũ hơn' : 'file xếp theo thứ tự ghi · 90 ngày trộn chung'}
          </Label>
          <Label x={36} y={320} size={12} mono tone={s.small ? 'danger' : 'muted'}>
            {s.small ? `${part ? '288.000' : '25,9 triệu'} file cần xét` : `${part ? '36' : '3.240'} file cần xét`}
          </Label>
        </g>
      )}

      {/* ---- Bên trong file ---- */}
      <Box
        x={480}
        y={44}
        w={460}
        h={292}
        title={pq ? (s.small ? 'Một file nhỏ · 40 KB · 1 row group' : 'data_0.parquet · 256 MB') : 'events-0001.csv.gz · 420 MB'}
        sub={pq ? 'row group → column chunk → page, footer ở cuối' : 'mỗi dòng là một chuỗi đủ 20 cột'}
        tone={pq ? 'app' : 'muted'}
        active={s.fileFocus !== 'none'}
      />
      {pq ? (
        <g>
          {COLS.map((c, i) => (
            <text
              key={c}
              x={576 + i * 88 + 41}
              y={104}
              textAnchor="middle"
              fontSize={10}
              className="mono"
              style={{ fill: s.cols[i] === 'read' ? 'var(--c-ok)' : 'var(--muted)', fontWeight: s.fileFocus === 'chunk' ? 700 : 400 }}
            >
              {c}
            </text>
          ))}
          {Array.from({ length: nRg }).map((_, ri) => {
            const y = 112 + ri * 38;
            const rgSt = s.rg[ri];
            const lo = sorted ? ['add_to_cart', 'click', 'purchase', 'search'][ri] : 'add_to_cart';
            const hi = sorted ? ['click', 'page_view', 'purchase', 'view'][ri] : 'view';
            return (
              <g key={ri} opacity={rgSt === 'skip' ? 0.35 : 1}>
                <rect
                  x={492}
                  y={y}
                  width={434}
                  height={34}
                  rx={5}
                  className="tone-app"
                  style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: s.fileFocus === 'rg' ? 2 : 0.8, strokeDasharray: rgSt === 'skip' ? '4 3' : undefined }}
                />
                <text x={500} y={y + 15} fontSize={12} className="mono" style={{ fill: 'var(--c-app)', fontWeight: 700 }}>
                  RG{ri}
                </text>
                <text x={500} y={y + 28} fontSize={10} className="mono" style={{ fill: 'var(--muted)' }}>
                  {s.small ? '900 dòng' : '1 tr dòng'}
                </text>
                {COLS.map((c, ci) => {
                  const read = rgSt !== 'skip' && s.cols[ci] === 'read' && rgSt === 'read';
                  const skipped = rgSt === 'skip' || s.cols[ci] === 'skip';
                  const t: Tone = read ? 'ok' : skipped ? 'muted' : 'app';
                  const cx = 576 + ci * 88;
                  return (
                    <g key={c} className={`tone-${t}`}>
                      <rect
                        x={cx}
                        y={y + 3}
                        width={82}
                        height={28}
                        rx={3}
                        style={{ fill: read ? 'var(--tone-bg)' : 'transparent', stroke: 'var(--tone)', strokeWidth: read ? 2 : 1, strokeDasharray: skipped ? '3 3' : undefined }}
                      />
                      {s.stats && ci === 1 ? (
                        <>
                          <text x={cx + 41} y={y + 15} textAnchor="middle" fontSize={9} className="mono" style={{ fill: 'var(--c-dns)' }}>
                            {lo}
                          </text>
                          <text x={cx + 41} y={y + 27} textAnchor="middle" fontSize={9} className="mono" style={{ fill: 'var(--c-dns)' }}>
                            {hi}
                          </text>
                        </>
                      ) : (
                        [1, 2].map((p) => (
                          <line key={p} x1={cx + p * 27} x2={cx + p * 27} y1={y + 8} y2={y + 26} style={{ stroke: 'var(--tone)', strokeWidth: 0.6, opacity: 0.6 }} />
                        ))
                      )}
                    </g>
                  );
                })}
              </g>
            );
          })}
          <g className={`tone-${s.footer === 'read' ? 'dns' : 'muted'}`}>
            <rect
              x={492}
              y={268}
              width={434}
              height={58}
              rx={6}
              style={{ fill: s.footer === 'read' ? 'var(--tone-bg)' : 'transparent', stroke: 'var(--tone)', strokeWidth: s.fileFocus === 'footer' ? 2.5 : 1 }}
            />
            <text x={504} y={290} fontSize={13} style={{ fill: 'var(--tone)', fontWeight: 700 }}>
              footer: schema · offset từng chunk · min/max · số dòng
            </text>
            <text x={504} y={312} fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
              8 byte cuối = độ dài footer + "PAR1"
            </text>
          </g>
        </g>
      ) : (
        <g>
          {[
            '2026-11-30T10:01:02Z,u_88213,purchase,VN,{"sku"…',
            '2026-11-28T23:59:40Z,u_10442,page_view,TH,{"url"…',
            '2026-11-30T10:01:03Z,u_77120,click,VN,{"btn"…',
            '2026-11-29T08:12:11Z,u_55001,search,ID,{"q"…',
            '2026-11-30T10:01:05Z,u_90118,add_to_cart,PH,{…',
            '… 8 triệu dòng nữa, nén gzip liền một khối',
          ].map((line, i) => (
            <g key={i} className={`tone-${s.days[0] === 'read' ? 'ok' : 'muted'}`}>
              <rect x={492} y={100 + i * 34} width={434} height={26} rx={4} style={{ fill: s.days[0] === 'read' ? 'var(--tone-bg)' : 'transparent', stroke: 'var(--tone)' }} />
              <text x={502} y={117 + i * 34} fontSize={10.5} className="mono" style={{ fill: i === 5 ? 'var(--muted)' : 'var(--tone)' }}>
                {line}
              </text>
            </g>
          ))}
          <text x={502} y={318} fontSize={12} style={{ fill: 'var(--c-danger)' }}>
            không footer, không min/max, không đọc riêng cột được
          </text>
        </g>
      )}

      {/* ---- Thông điệp ---- */}
      <Label x={20} y={360} size={14} weight={600} tone={s.msgTone}>
        {s.msg}
      </Label>

      {/* ---- Ô số liệu ---- */}
      {(
        [
          ['file LIST', s.m?.listed],
          ['file mở', s.m?.opened],
          ['request S3', s.m?.req],
          ['byte quét', s.m?.bytes],
          ['thời gian', s.m?.time],
          ['chi phí/lần', s.m?.cost],
        ] as [string, string | undefined][]
      ).map(([label, v], i) => {
        const x = 20 + (i % 3) * 148;
        const y = 374 + Math.floor(i / 3) * 80;
        const tone: Tone = v ? (i >= 3 ? 'app' : 'kernel') : 'muted';
        return (
          <g key={label} className={`tone-${tone}`}>
            <rect x={x} y={y} width={140} height={72} rx={8} style={{ fill: v ? 'var(--tone-bg)' : 'transparent', stroke: 'var(--tone)', strokeDasharray: v ? undefined : '4 4' }} />
            <text x={x + 70} y={y + 32} textAnchor="middle" fontSize={17} fontWeight={700} className="mono" style={{ fill: 'var(--tone)' }}>
              {v ?? '—'}
            </text>
            <text x={x + 70} y={y + 56} textAnchor="middle" fontSize={13} style={{ fill: 'var(--muted)' }}>
              {label}
            </text>
          </g>
        );
      })}

      {/* ---- So sánh ---- */}
      <Bars show={s.bars} small={s.small} layout={layout} />
    </Stage>
  );
}

function Bars({ show, small, layout }: { show: boolean; small: boolean; layout: Layout }) {
  const rows: { l: Layout; name: string }[] = [
    { l: 'csv', name: 'CSV.gz' },
    { l: 'flat', name: 'Parquet phẳng' },
    { l: 'part', name: 'Parquet + dt=' },
  ];
  const X0 = 610;
  const W = 230;
  const scale = (gb: number) => (Math.max(0, Math.min(6, Math.log10(gb) + 2)) / 6) * W;
  return (
    <g>
      <rect x={480} y={374} width={460} height={152} rx={10} style={{ fill: 'none', stroke: 'var(--line-2)', strokeDasharray: '4 4' }} />
      <text x={494} y={396} fontSize={14} fontWeight={600} className="label">
        Byte phải quét{small ? ' (file nhỏ)' : ''} · thang log
      </text>
      {rows.map((r, i) => {
        const c = calc(r.l, small);
        const y = 410 + i * 34;
        const on = r.l === layout;
        const w = show ? Math.max(3, scale(c.bytes)) : 0;
        return (
          <g key={r.l} className={`tone-${on ? 'app' : 'muted'}`}>
            <text x={494} y={y + 16} fontSize={13} fontWeight={on ? 700 : 400} style={{ fill: 'var(--tone)' }}>
              {r.name}
            </text>
            <rect x={X0} y={y + 2} width={w} height={20} rx={4} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', transition: 'width var(--dur)' }} />
            {show && (
              <text x={X0 + w + 6} y={y + 16} fontSize={11} className="mono" style={{ fill: 'var(--tone)' }}>
                {bytesText(c.bytes)}
              </text>
            )}
          </g>
        );
      })}
      {!show && (
        <text x={X0} y={448} fontSize={12} style={{ fill: 'var(--muted)' }}>
          (hiện ở bước so sánh)
        </text>
      )}
      <text x={494} y={516} fontSize={11} style={{ fill: 'var(--muted)' }}>
        giả định: 200 luồng đọc, 30 ms/request, quét 2 GB/s
      </text>
    </g>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần data lake với Parquet?</h2>
      <p>
        Sự kiện người dùng, log, clickstream tăng tới hàng trăm triệu dòng mỗi ngày. Lưu trên object storage rẻ hơn ổ của database hàng chục
        lần, tách lưu trữ khỏi tính toán (engine chỉ chạy khi có truy vấn), và nhiều engine cùng đọc được một bản dữ liệu. Nhưng object storage
        không có index: mọi tốc độ đến từ cách bạn xếp file.
      </p>

      <h2>Cách hoạt động</h2>
      <ul>
        <li>
          <b>Parquet</b>: file chia ngang thành <b>row group</b> (~1 triệu dòng), mỗi row group chia dọc thành <b>column chunk</b> theo cột, mỗi
          chunk gồm các <b>page</b> ~1 MB đã mã hoá (dictionary, RLE, bit-packing) và nén (zstd, snappy). <b>Footer</b> ở cuối file chứa schema,
          vị trí từng chunk, min/max và số null.
        </li>
        <li>
          <b>Partition pruning</b>: thư mục <code>dt=2026-11-30/</code> là cột ảo; điều kiện trên <code>dt</code> loại thư mục trước khi mở file.
        </li>
        <li>
          <b>Column pruning</b>: chỉ GET byte range của các cột câu truy vấn dùng.
        </li>
        <li>
          <b>Predicate pushdown</b>: điều kiện WHERE được so với min/max (và bloom filter) trong footer để bỏ row group, thậm chí bỏ page.
        </li>
      </ul>

      <h2>So sánh (ước lượng trong bài)</h2>
      <table>
        <thead>
          <tr>
            <th>Layout</th>
            <th>Byte quét</th>
            <th>Thời gian</th>
            <th>Với file nhỏ</th>
          </tr>
        </thead>
        <tbody>
          {(['csv', 'flat', 'part'] as Layout[]).map((l) => {
            const a = calc(l, false);
            const b = calc(l, true);
            return (
              <tr key={l}>
                <td>{LAYOUT_NAME[l]}</td>
                <td>{bytesText(a.bytes)}</td>
                <td>{timeText(a.time)}</td>
                <td>
                  {timeText(b.time)}, {count(b.req)} request
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p>Giả định: 90 ngày, 300 triệu sự kiện/ngày, 200 luồng đọc song song, 30 ms mỗi request, quét 2 GB/s. Tỷ lệ mới là thứ đáng nhớ.</p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Hàng triệu file nhỏ</b> từ streaming sink hoặc job Spark có quá nhiều partition đầu ra. Cần compaction định kỳ, hoặc{' '}
          <code>coalesce</code>/<code>repartition(dt)</code> trước khi ghi.
        </li>
        <li>
          <b>Partition theo cột nhiều giá trị</b> (user_id, order_id) hoặc quá mịn (theo phút). Hàng triệu thư mục, metastore quá tải.
        </li>
        <li>
          <b>Lọc trên biểu thức thay vì cột partition</b>: <code>WHERE date(event_time) = …</code> không kích hoạt partition pruning.
        </li>
        <li>
          <b>Không sắp xếp trong file</b>: min/max của mọi row group trùm cả miền giá trị, predicate pushdown không loại được gì.
        </li>
        <li>
          <b>SELECT *</b> trên bảng 20 cột khi chỉ cần 2: trả tiền cho 18 cột không dùng.
        </li>
        <li>
          <b>Ghi đè partition không nguyên tử</b>: xoá file cũ trước khi file mới xong, truy vấn giữa chừng thấy thiếu hoặc đếm đôi. Dùng
          Iceberg/Delta hoặc ghi ra tiền tố mới rồi đổi con trỏ.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <pre>
        <code>{`# Số file, dung lượng một partition
aws s3 ls s3://lake/events/dt=2026-11-30/ --recursive --summarize | tail -2

# Cấu trúc file: row group, min/max
duckdb -c "SELECT row_group_id, path_in_schema, stats_min_value, stats_max_value
           FROM parquet_metadata('s3://lake/events/dt=2026-11-30/data_0.parquet')"

# Byte đã quét của một câu Athena
aws athena get-query-execution --query-execution-id $QID \\
  --query 'QueryExecution.Statistics.DataScannedInBytes'

# Iceberg (Spark SQL): gộp file nhỏ, sắp xếp
CALL lake.system.rewrite_data_files(table => 'events', strategy => 'sort',
  sort_order => 'event_type, country')`}</code>
      </pre>
      <ul>
        <li>
          Dữ liệu vào lake: <a href="#/lesson/etl-incremental">ETL tăng dần</a>, <a href="#/lesson/cdc">CDC</a>,{' '}
          <a href="#/lesson/stream-processing">Xử lý luồng</a>. Dữ liệu được xử lý: <a href="#/lesson/batch-mapreduce">Batch & MapReduce</a>.
        </li>
        <li>
          Cùng ý tưởng lưu theo cột trong một database: <a href="#/lesson/olap-columnar">OLAP & lưu theo cột</a>. Chia bảng trong PostgreSQL:{' '}
          <a href="#/lesson/table-partitioning">Partition bảng</a>. Xuất dữ liệu từ DB ra file: <a href="#/lesson/data-export">Xuất dữ liệu lớn</a>.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'parquet-data-lake',
  section: 'bigdata',
  order: 775,
  level: 'Middle',
  title: 'Data lake với Parquet',
  short: 'Partition pruning, small files',
  summary:
    'Lưu sự kiện dạng Parquet trên object storage: row group, min/max statistics, partition theo ngày, vấn đề hàng triệu file nhỏ và compaction.',
  code: [
    { name: 'lake.sql', lang: 'sql', source: LAKE_SQL, caption: 'Ghi, truy vấn, đọc footer và compaction (DuckDB)' },
    { name: 'inspect.sh', lang: 'shell', source: INSPECT_SH, caption: 'Lệnh kiểm tra lake: số file, row group, byte đã quét' },
  ],
  inputs: [
    {
      key: 'layout',
      label: 'Layout',
      type: 'select',
      options: [
        { value: 'csv', label: 'CSV.gz, không phân vùng' },
        { value: 'flat', label: 'Parquet, không phân vùng' },
        { value: 'part', label: 'Parquet, phân vùng theo ngày' },
      ],
    },
    { key: 'small', label: 'Nhiều file nhỏ (ghi từ streaming)', type: 'toggle', hint: '288.000 file × 40 KB mỗi ngày thay vì 36 file × 256 MB' },
  ],
  defaults: { layout: 'part', small: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'ok', label: 'Được đọc' },
    { tone: 'kernel', label: 'Được liệt kê (LIST)' },
    { tone: 'dns', label: 'Footer, min/max' },
    { tone: 'danger', label: 'File nhỏ, partition sai' },
  ],
};

export default lesson;
