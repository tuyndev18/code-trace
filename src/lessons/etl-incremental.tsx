import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Mover, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Strat = 'full' | 'naive' | 'overlap';
type Phase = 'idle' | 'extract' | 'stage' | 'merge' | 'save' | 'crash' | 'done';
type Panel = 'runs' | 'recon' | 'cost' | 'backfill' | 'monitor';

interface SrcRow {
  id: number;
  upd: string;
  status: string;
  total: number;
  deleted: boolean;
  /** Đã INSERT nhưng transaction chưa commit: snapshot khác không thấy. */
  pending: boolean;
  /** Đã bị DELETE cứng. */
  gone: boolean;
  /** Đã tồn tại chưa (dòng sinh ra trong lúc mô phỏng). */
  born: boolean;
}

interface DwRow {
  id: number;
  upd: string;
  status: string;
  total: number;
  deleted: boolean;
  /** Số bản sao của id này trong kho (INSERT nối thêm thì > 1). */
  n: number;
  /** Số bản sao có deleted_at IS NULL (được tính vào báo cáo). */
  live: number;
}

interface Run {
  name: string;
  window: string;
  read: string;
  wrote: string;
}

interface S {
  clock: string;
  /** Giây kể từ 10:00:00 (cho trục thời gian). */
  t: number;
  src: SrcRow[];
  dw: DwRow[];
  srcHl: number[];
  dwHl: number[];
  wm: string;
  window: string;
  /** Vùng cửa sổ đọc trên trục thời gian [từ, tới] theo giây; null = không vẽ. */
  span: [number, number] | null;
  phase: Phase;
  flowIn: boolean;
  flowOut: boolean;
  status: string;
  statusTone: Tone;
  runs: Run[];
  panel: Panel;
  /** Các sự kiện đã hiện trên trục thời gian. */
  events: string[];
  msg: string;
  msgTone: Tone;
}

const LOOKBACK = 300; // 5 phút

const STRAT_NAME: Record<Strat, string> = {
  full: 'Tải lại toàn bộ mỗi lần',
  naive: 'Watermark ngây thơ + INSERT nối thêm',
  overlap: 'Watermark (updated_at, id) + lùi 5 phút + MERGE',
};

/** "10:14:10" → giây so với 10:00:00 (09:xx ra số âm). */
function sec(h: string) {
  const [a, b, c] = h.split(':').map(Number);
  return (a - 10) * 3600 + b * 60 + c;
}
function hms(t: number) {
  const x = 36000 + t;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(Math.floor(x / 3600))}:${p(Math.floor((x % 3600) / 60))}:${p(x % 60)}`;
}

function srcRow(id: number, upd: string, total: number, born = true): SrcRow {
  return { id, upd, status: 'paid', total, deleted: false, pending: false, gone: false, born };
}

/* ---------------- Code ---------------- */

const EXTRACT_SQL = `-- Nguồn: PostgreSQL OLTP. Job đọc từ replica, không đọc primary.
-- 1. Mốc thay đổi do DB tự ghi, app không thể quên
CREATE OR REPLACE FUNCTION touch_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at := now();   -- now() = lúc transaction BẮT ĐẦU
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER orders_touch BEFORE INSERT OR UPDATE ON orders
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE INDEX CONCURRENTLY orders_upd_id_idx ON orders (updated_at, id);

-- 2a. Tải lại toàn bộ: quét cả bảng mỗi lần chạy
SELECT id, customer_id, status, total, created_at, updated_at, deleted_at
FROM orders;

-- 2b. Watermark ngây thơ: $1 = max(updated_at) của lần trước
SELECT id, customer_id, status, total, created_at, updated_at, deleted_at
FROM orders
WHERE updated_at > $1;

-- 2c. Watermark + lùi 5 phút, phân trang theo cặp (updated_at, id)
SELECT id, customer_id, status, total, created_at, updated_at, deleted_at
FROM orders
WHERE (updated_at, id) > ($1, $2)  -- trang đầu: (wm - 5 phút, 0)
ORDER BY updated_at, id            -- trang sau: dòng cuối trang trước
LIMIT 5000;

-- 3. Backfill lịch sử: theo khoảng id, mỗi lô một transaction ngắn
SET statement_timeout = '30s';
SELECT id, customer_id, status, total, created_at, updated_at, deleted_at
FROM orders
WHERE id > $1 AND id <= $1 + 50000  -- $1 = id cuối của lô trước
ORDER BY id;
`;

const LOAD_SQL = `-- Kho phân tích (PostgreSQL 15+; Snowflake/BigQuery có MERGE tương tự)
CREATE TABLE dw.orders (
  id bigint PRIMARY KEY, customer_id bigint, status text,
  total numeric(14,2), created_at timestamptz,
  updated_at timestamptz, deleted_at timestamptz
);
CREATE TABLE dw.etl_state (job text PRIMARY KEY, wm_ts timestamptz, wm_id bigint);

BEGIN;
-- 1. Nạp lô vào bảng tạm, không đụng bảng chính
CREATE TEMP TABLE stg (LIKE dw.orders) ON COMMIT DROP;
COPY stg FROM STDIN (FORMAT binary);

-- 2a. Ngây thơ: nối thêm vào bảng không có khoá chính
INSERT INTO dw.orders_append SELECT * FROM stg;

-- 2b. Upsert idempotent: chạy lại bao nhiêu lần cũng một kết quả
MERGE INTO dw.orders t
USING stg s ON t.id = s.id
WHEN MATCHED AND s.updated_at >= t.updated_at THEN
  UPDATE SET status = s.status, total = s.total,
             updated_at = s.updated_at, deleted_at = s.deleted_at
WHEN NOT MATCHED THEN
  INSERT VALUES (s.id, s.customer_id, s.status, s.total,
                 s.created_at, s.updated_at, s.deleted_at);

-- 3. Lưu watermark CÙNG transaction với MERGE
UPDATE dw.etl_state SET wm_ts = $1, wm_id = $2 WHERE job = 'orders';
COMMIT;

-- 2c. Tải lại toàn bộ: nạp bảng mới rồi đổi tên trong một transaction
BEGIN;
CREATE TABLE dw.orders_new (LIKE dw.orders INCLUDING ALL);
COPY dw.orders_new FROM STDIN (FORMAT binary);
ALTER TABLE dw.orders RENAME TO orders_old;
ALTER TABLE dw.orders_new RENAME TO orders;
COMMIT;

-- 4. Đối soát: chạy cùng câu ở nguồn và ở kho rồi so
SELECT created_at::date AS d, count(*) AS n, sum(total) AS amount
FROM orders                        -- ở kho: dw.orders
WHERE deleted_at IS NULL AND created_at >= current_date - 7
GROUP BY 1 ORDER BY 1;
`;

/** Tham chiếu dòng theo nội dung, để khỏi đếm tay. */
function ref(file: string, src: string, a: string, b?: string) {
  const lines = src.split('\n');
  const i = lines.findIndex((l) => l.includes(a));
  const j = b ? lines.findIndex((l, k) => k >= i && l.includes(b)) : i;
  return `${file}:${i + 1}-${Math.max(i, j) + 1}`;
}
const ex = (a: string, b?: string) => ref('extract.sql', EXTRACT_SQL, a, b);
const ld = (a: string, b?: string) => ref('load.sql', LOAD_SQL, a, b);

/* ---------------- Mô phỏng ---------------- */

function build(inputs: Record<string, unknown>) {
  const raw = String(inputs.strategy ?? 'overlap');
  const strat: Strat = raw === 'full' || raw === 'naive' ? raw : 'overlap';
  const late = inputs.late !== false;
  const full = strat === 'full';
  const naive = strat === 'naive';
  const overlap = strat === 'overlap';

  const initSrc: SrcRow[] = [
    srcRow(101, '09:12:04', 120),
    srcRow(102, '09:40:31', 340),
    srcRow(103, '09:51:47', 90),
    srcRow(104, '09:58:30', 15),
    srcRow(105, '10:03:12', 250, false),
    srcRow(106, '10:11:20', 480, false),
    srcRow(107, '10:12:30', 1200, false),
    srcRow(108, '10:14:10', 75, false),
  ];
  const toDw = (x: SrcRow): DwRow => ({
    id: x.id,
    upd: x.upd,
    status: x.status,
    total: x.total,
    deleted: x.deleted,
    n: 1,
    live: x.deleted ? 0 : 1,
  });

  const r = recorder<S>({
    clock: '10:00:00',
    t: 0,
    src: initSrc,
    dw: initSrc.filter((x) => x.born).map(toDw),
    srcHl: [],
    dwHl: [],
    wm: full ? '(không dùng)' : overlap ? '(09:58:30, 104)' : '09:58:30',
    window: '',
    span: null,
    phase: 'idle',
    flowIn: false,
    flowOut: false,
    status: 'chờ lịch 15 phút',
    statusTone: 'muted',
    runs: [],
    panel: 'runs',
    events: [],
    msg: '',
    msgTone: 'muted',
  });
  const s = r.state;
  let wmSec = sec('09:58:30');

  const say = (st: S, msg: string, tone: Tone = 'muted') => {
    st.msg = msg;
    st.msgTone = tone;
  };
  const row = (st: S, id: number) => st.src.find((x) => x.id === id)!;
  const visible = (st: S) => st.src.filter((x) => x.born && !x.pending && !x.gone);
  const pick = (st: S) => {
    const v = visible(st);
    if (full) return v;
    if (naive) return v.filter((x) => sec(x.upd) > wmSec);
    return v.filter((x) => sec(x.upd) >= wmSec - LOOKBACK);
  };
  const windowText = () =>
    full ? 'toàn bảng (12 triệu dòng)' : naive ? `updated_at > ${hms(wmSec)}` : `(updated_at,id) > (${hms(wmSec - LOOKBACK)}, 0)`;
  const windowShort = () => (full ? 'toàn bảng' : naive ? `> ${hms(wmSec)}` : `≥ ${hms(wmSec - LOOKBACK)}`);
  const spanOf = (t: number): [number, number] => (full ? [-600, t] : naive ? [wmSec, t] : [wmSec - LOOKBACK, t]);
  const ids = (b: SrcRow[]) => (b.length ? b.map((x) => x.id).join(', ') : 'không dòng nào');

  /** Ghi một lô vào kho theo chiến lược. Trả về số dòng ghi. */
  const load = (st: S, batch: SrcRow[]) => {
    if (full) {
      st.dw = batch.map(toDw);
      return batch.length;
    }
    for (const x of batch) {
      const d = st.dw.find((y) => y.id === x.id);
      if (!d) {
        st.dw.push(toDw(x));
        continue;
      }
      if (naive) {
        d.n += 1;
        d.live += x.deleted ? 0 : 1;
        Object.assign(d, { upd: x.upd, status: x.status, deleted: x.deleted });
      } else if (sec(x.upd) >= sec(d.upd)) {
        Object.assign(d, { upd: x.upd, status: x.status, total: x.total, deleted: x.deleted });
        d.live = x.deleted ? 0 : 1;
      }
    }
    st.dw.sort((a, b) => a.id - b.id);
    return batch.length;
  };

  const recon = (st: S) => {
    const v = visible(st).filter((x) => !x.deleted);
    const srcN = v.length;
    const srcSum = v.reduce((a, x) => a + x.total, 0);
    const dwN = st.dw.reduce((a, d) => a + d.live, 0);
    const dwSum = st.dw.reduce((a, d) => a + d.live * d.total, 0);
    return { srcN, srcSum, dwN, dwSum };
  };

  /* ---- 1. Bối cảnh ---- */
  r.step(
    {
      title: 'Bài toán: dashboard doanh thu trễ không quá 15 phút',
      note: (
        <>
          <p>
            Bảng <code>orders</code> trên PostgreSQL giao dịch có <b>12 triệu dòng</b> (~7 GB), giờ cao điểm 200 đơn được tạo hoặc sửa mỗi
            phút. Phòng kinh doanh muốn dashboard doanh thu theo giờ, theo kênh, theo tỉnh. Chạy các câu <code>GROUP BY</code> đó thẳng trên
            primary là tranh CPU và I/O với khách đang thanh toán, nên dữ liệu được chép sang <b>kho phân tích</b> riêng.
          </p>
          <p>
            Job chạy mỗi 15 phút và chỉ được đọc từ replica. Câu hỏi của bài: chép <b>phần nào</b>, ghi vào kho <b>thế nào</b> để không sót,
            không nhân đôi, và chạy lại sau lỗi vẫn ra cùng kết quả. Sân khấu chỉ vẽ 8 đơn gần nhất cho dễ theo dõi.
          </p>
        </>
      ),
      code: ex('-- Nguồn'),
      log: log.app('cron */15 * * * * etl-orders  (nguồn: pg-replica-1, đích: dw)'),
    },
    (st) => say(st, 'Nguồn: PostgreSQL OLTP (trái). Đích: kho phân tích (phải). Ở giữa: job ETL chạy mỗi 15 phút.', 'app'),
  );

  /* ---- 2. Chiến lược ---- */
  r.step(
    {
      title: `Chiến lược đang xem: ${STRAT_NAME[strat]}`,
      note: full ? (
        <>
          <p>
            Cách đơn giản nhất: mỗi lần chạy đọc <b>toàn bộ</b> bảng rồi thay toàn bộ bảng trong kho. Không cần nhớ gì giữa các lần chạy, tự
            động đúng cả khi dòng bị xoá. Cái giá: đọc 12 triệu dòng mỗi 15 phút, tức 1,15 tỷ dòng mỗi ngày, để chép vài nghìn dòng thật sự
            thay đổi.
          </p>
          <p>Đổi Inputs sang hai chiến lược còn lại để so sánh trên cùng kịch bản.</p>
        </>
      ) : naive ? (
        <>
          <p>
            Job nhớ một <b>watermark</b>: giá trị <code>updated_at</code> lớn nhất đã đọc. Lần sau chỉ đọc <code>updated_at &gt; watermark</code>{' '}
            rồi <code>INSERT</code> nối thêm vào kho. Đây là phiên bản người ta hay viết trong buổi chiều đầu tiên.
          </p>
          <p>Nó nhanh và có vẻ đúng. Bài sẽ cho thấy ba chỗ nó âm thầm sai: transaction commit muộn, chạy lại sau lỗi, và dòng bị sửa.</p>
        </>
      ) : (
        <>
          <p>
            Vẫn dùng watermark, nhưng có ba chỉnh sửa: (1) mốc là <b>cặp</b> <code>(updated_at, id)</code> để phân trang không mất dòng cùng
            mốc thời gian; (2) mỗi lần đọc <b>lùi lại 5 phút</b> trước mốc để bắt transaction commit muộn; (3) ghi bằng <code>MERGE</code>{' '}
            theo khoá chính, nên đọc trùng hay chạy lại đều không nhân đôi.
          </p>
          <p>Đây là cấu hình nên dùng khi chưa có CDC. Đổi Inputs để xem hai cách kia sai ở đâu.</p>
        </>
      ),
      code: full ? ex('-- 2a.', 'FROM orders;') : naive ? ex('-- 2b.', 'WHERE updated_at > $1;') : ex('-- 2c.', 'LIMIT 5000;'),
      log: log.app(`strategy=${strat}`),
    },
    (st) => say(st, STRAT_NAME[strat], full ? 'kernel' : naive ? 'danger' : 'ok'),
  );

  /* ---- 3. updated_at + index ---- */
  r.step(
    {
      title: 'updated_at do trigger ghi, có index (updated_at, id)',
      note: (
        <>
          <p>
            Watermark chỉ đúng khi <b>mọi</b> thay đổi đều chạm <code>updated_at</code>. Để app tự gán thì sớm muộn sẽ có một câu{' '}
            <code>UPDATE</code> viết tay hay một script sửa dữ liệu quên cột này, và dòng đó không bao giờ sang kho. Trigger{' '}
            <code>BEFORE INSERT OR UPDATE</code> bảo đảm không ai quên.
          </p>
          <p>
            Index <code>(updated_at, id)</code> biến câu đọc tăng dần thành một lần đi dọc index, thay vì quét 12 triệu dòng. Tạo bằng{' '}
            <code>CONCURRENTLY</code> để không khoá ghi trên bảng đang phục vụ khách.
          </p>
        </>
      ),
      code: ex('CREATE OR REPLACE FUNCTION', 'CREATE INDEX CONCURRENTLY'),
      log: log.os('CREATE INDEX CONCURRENTLY orders_upd_id_idx … (2 phút 40 giây, không khoá ghi)'),
    },
    (st) => say(st, 'now() trong trigger là lúc transaction BẮT ĐẦU, không phải lúc commit. Ghi nhớ điều này.', 'kernel'),
  );

  /* ---- 4. 10:00 ---- */
  r.step(
    {
      title: '10:00: kho đang khớp nguồn',
      note: (
        <>
          <p>
            Lần chạy trước đã chép xong 4 đơn 101 → 104. {full ? 'Full reload không cần nhớ gì.' : <>Watermark đang là <code>{s.wm}</code>, tức dòng mới nhất đã đọc.</>}
          </p>
          <p>Trong 15 phút tới, OLTP sẽ nhận vài thay đổi bình thường của một buổi sáng, và một thay đổi không bình thường lắm.</p>
        </>
      ),
      code: ld('CREATE TABLE dw.orders', 'CREATE TABLE dw.etl_state'),
      log: log.ok('dw.orders: 4 dòng, khớp nguồn'),
    },
    (st) => {
      st.dwHl = [101, 102, 103, 104];
      say(st, full ? 'Kho có 4 đơn, khớp nguồn.' : `Kho có 4 đơn, watermark = ${st.wm}.`, 'ok');
    },
  );

  /* ---- 5. Thay đổi 10:03 → 10:11 ---- */
  r.step(
    {
      title: '10:03 → 10:11: bốn thay đổi bình thường',
      note: (
        <>
          <p>
            10:03:12 đơn <b>105</b> được tạo. 10:07:40 đơn <b>102</b> chuyển sang <code>shipped</code>: trigger đặt lại{' '}
            <code>updated_at</code>. 10:09:05 khách huỷ đơn <b>103</b>: app không xoá dòng mà đặt <code>deleted_at</code> (xoá mềm), nên thay
            đổi này cũng có <code>updated_at</code> mới. 10:11:20 đơn <b>106</b> được tạo.
          </p>
          <p>Cả bốn đều có updated_at lớn hơn watermark, nên mọi chiến lược đều sẽ thấy chúng.</p>
        </>
      ),
      log: [log.app('INSERT 105 · UPDATE 102 status=shipped'), log.app('UPDATE 103 SET deleted_at=now() · INSERT 106')],
    },
    (st) => {
      st.dwHl = [];
      st.clock = '10:11:20';
      st.t = sec('10:11:20');
      row(st, 105).born = true;
      Object.assign(row(st, 102), { status: 'shipped', upd: '10:07:40' });
      Object.assign(row(st, 103), { deleted: true, upd: '10:09:05' });
      row(st, 106).born = true;
      st.srcHl = [102, 103, 105, 106];
      st.events.push('105', '102', '103', '106');
      say(st, 'OLTP: 2 đơn mới (105, 106), 1 đơn đổi trạng thái (102), 1 đơn bị huỷ mềm (103).', 'kernel');
    },
  );

  /* ---- 6. Đơn 107 ---- */
  r.step(
    {
      title: late ? '10:12:30: transaction của đơn 107 mở rồi treo' : '10:12:30: đơn 107 commit ngay',
      note: late ? (
        <>
          <p>
            Request tạo đơn 107 mở transaction, INSERT dòng (trigger ghi <code>updated_at = 10:12:30</code>), rồi <b>trong lúc vẫn giữ
            transaction</b> gọi cổng thanh toán. Cổng chậm, request chờ gần 3 phút. Dòng đã có trong bảng nhưng chưa commit, nên mọi phiên khác
            (kể cả job ETL) <b>không nhìn thấy</b> nó: đó là MVCC.
          </p>
          <p>
            Gọi dịch vụ ngoài khi đang giữ transaction là lỗi thiết kế phổ biến. Nhưng kể cả không có lỗi đó, transaction vài giây vẫn xảy ra
            mỗi ngày (khoá, I/O chậm, batch lớn), nên ETL phải chịu được.
          </p>
        </>
      ) : (
        <>
          <p>
            Đơn 107 được tạo và commit ngay trong vài mili giây, <code>updated_at = 10:12:30</code>. Đây là trường hợp đẹp: thời điểm ghi
            updated_at gần như trùng lúc commit.
          </p>
          <p>Bật lại Inputs “Có transaction commit muộn” để thấy khi hai thời điểm này cách nhau vài phút thì chuyện gì xảy ra.</p>
        </>
      ),
      log: late ? log.warn('pid 48211: idle in transaction 00:02:50 (đang chờ payment-gateway)') : log.app('INSERT 107 · COMMIT (4 ms)'),
    },
    (st) => {
      st.clock = '10:12:30';
      st.t = sec('10:12:30');
      row(st, 107).born = true;
      row(st, 107).pending = late;
      st.srcHl = [107];
      st.events.push('107');
      say(
        st,
        late ? 'Đơn 107 đã có updated_at = 10:12:30 nhưng chưa commit: phiên khác chưa thấy nó.' : 'Đơn 107 đã commit, ai cũng thấy.',
        late ? 'danger' : 'kernel',
      );
    },
  );

  /* ---- 7. Đơn 108 ---- */
  r.step(
    {
      title: '10:14:10: đơn 108 commit ngay',
      note: (
        <>
          <p>
            Đơn 108 được tạo và commit bình thường. Để ý thứ tự: 108 có <code>updated_at</code> <b>lớn hơn</b> 107, nhưng 108 thấy được trước
            {late ? ', vì 107 vẫn chưa commit' : ''}. Thứ tự của <code>updated_at</code> không phải thứ tự commit.
          </p>
        </>
      ),
      log: log.app('INSERT 108 · COMMIT'),
    },
    (st) => {
      st.clock = '10:14:10';
      st.t = sec('10:14:10');
      row(st, 108).born = true;
      st.srcHl = [108];
      st.events.push('108');
      say(st, late ? 'updated_at: 107 (10:12:30) < 108 (10:14:10), nhưng 108 commit trước.' : 'Đơn 108 commit.', 'kernel');
    },
  );

  /* ---- 8. Run #1 extract ---- */
  let batch = pick(s);
  r.step(
    {
      title: 'Run #1 lúc 10:15:00: đọc cửa sổ thay đổi',
      note: (
        <>
          <p>
            Job mở một transaction <code>REPEATABLE READ</code> trên replica: mọi câu đọc trong lần chạy này cùng nhìn một snapshot. Câu đọc:{' '}
            <code>{windowText()}</code>. Kết quả: <b>{ids(batch)}</b>.
          </p>
          {late && !full && (
            <p>
              Đơn 107 <b>không có</b> trong kết quả dù updated_at = 10:12:30 nằm trong cửa sổ: lúc 10:15:00 nó chưa commit nên snapshot không
              thấy.
            </p>
          )}
          {overlap && (
            <p>
              Cửa sổ bắt đầu từ 09:53:30, tức mốc trước trừ 5 phút, nên đọc lại cả đơn 104 đã chép rồi. Đọc thừa vài dòng là cố ý: đó là lưới
              an toàn cho dòng commit muộn.
            </p>
          )}
          {full && <p>Full reload đọc mọi dòng đã commit. Trên bảng thật là 12 triệu dòng, Seq Scan khoảng 6 phút trên replica.</p>}
        </>
      ),
      code: full ? ex('-- 2a.', 'FROM orders;') : naive ? ex('-- 2b.', 'WHERE updated_at > $1;') : ex('-- 2c.', 'LIMIT 5000;'),
      log: log.app(`run#1 extract: ${batch.length} dòng (${windowText()})`),
    },
    (st) => {
      st.clock = '10:15:00';
      st.t = 900;
      st.phase = 'extract';
      st.flowIn = true;
      st.window = windowText();
      st.span = spanOf(900);
      st.srcHl = batch.map((x) => x.id);
      st.status = `đọc được ${batch.length} dòng`;
      st.statusTone = 'app';
      say(st, `Snapshot lúc 10:15:00 thấy ${batch.length} dòng trong cửa sổ: ${ids(batch)}.`, 'app');
    },
  );
  batch = structuredClone(batch);

  /* ---- 9. Phân trang ---- */
  r.step(
    {
      title: full ? 'Đọc 12 triệu dòng mà không giữ snapshot quá lâu' : 'Phân trang theo cặp (updated_at, id)',
      note: full ? (
        <>
          <p>
            Một câu <code>SELECT *</code> chạy 6 phút trên replica giữ snapshot suốt 6 phút. Với <code>hot_standby_feedback = on</code>,
            primary phải giữ lại các phiên bản dòng cũ cho snapshot đó, VACUUM không dọn được, bảng phình. Với <code>off</code>, replica có
            thể huỷ câu đọc giữa chừng: <i>canceling statement due to conflict with recovery</i>.
          </p>
          <p>Đọc bằng cursor theo lô vẫn là một snapshot dài. Đây là lý do full reload không lớn được theo bảng.</p>
        </>
      ) : (
        <>
          <p>
            Giờ cao điểm một cửa sổ có thể chứa vài chục nghìn dòng, nên job đọc từng trang 5.000 dòng. Giả sử một câu{' '}
            <code>UPDATE orders SET status = 'expired' WHERE …</code> sửa 3.000 đơn trong <b>cùng một transaction</b>: cả 3.000 dòng có cùng{' '}
            <code>updated_at</code>.
          </p>
          <p>
            Phân trang bằng <code>updated_at &gt; mốc_cuối_trang</code> sẽ nhảy qua những dòng cùng mốc còn nằm ở trang sau. Phân trang bằng{' '}
            <code>(updated_at, id) &gt; (mốc, id_cuối)</code> thì thứ tự là toàn phần, không dòng nào bị bỏ, và index{' '}
            <code>(updated_at, id)</code> phục vụ đúng câu này.
          </p>
        </>
      ),
      code: full ? ex('-- 2a.', 'FROM orders;') : ex('WHERE (updated_at, id)', 'LIMIT 5000;'),
      log: full
        ? log.warn('replica: canceling statement due to conflict with recovery')
        : log.app('page 1: 5000 rows, last=(10:07:40.118, 912044) → page 2 bắt đầu sau cặp này'),
    },
    (st) => {
      st.srcHl = [];
      say(
        st,
        full ? 'Full reload: một snapshot dài 6 phút trên replica.' : 'Thứ tự (updated_at, id) là toàn phần: trang sau bắt đầu đúng sau dòng cuối trang trước.',
        full ? 'danger' : 'app',
      );
    },
  );

  /* ---- 10. Staging ---- */
  r.step(
    {
      title: full ? 'COPY vào bảng mới orders_new' : 'COPY lô vào bảng tạm staging',
      note: full ? (
        <>
          <p>
            Dữ liệu được nạp vào bảng mới <code>dw.orders_new</code> bằng <code>COPY</code> (nhanh hơn INSERT từng dòng hàng chục lần, xem{' '}
            <a href="#/lesson/bulk-import">Nhập dữ liệu lớn</a>). Bảng cũ vẫn phục vụ dashboard trong lúc nạp.
          </p>
        </>
      ) : (
        <>
          <p>
            Lô được <code>COPY</code> vào bảng tạm <code>stg</code>. Bảng chính chưa bị đụng: nếu COPY lỗi giữa chừng thì chỉ mất bảng tạm.
            Bước này cũng là chỗ kiểm tra dữ liệu (khoá chính trùng trong lô, total âm, status lạ) trước khi chạm vào thứ dashboard đang đọc.
          </p>
        </>
      ),
      code: full ? ld('-- 2c.', 'COPY dw.orders_new') : ld('-- 1. Nạp lô', 'COPY stg FROM STDIN'),
      log: log.app(`COPY ${full ? 'dw.orders_new' : 'stg'}: ${batch.length} dòng`),
    },
    (st) => {
      st.phase = 'stage';
      st.flowIn = false;
      st.flowOut = true;
      st.status = `COPY ${batch.length} dòng → ${full ? 'orders_new' : 'stg'}`;
      say(st, full ? 'Nạp bảng mới, bảng cũ vẫn phục vụ.' : 'Lô nằm trong bảng tạm, bảng chính chưa đổi.', 'app');
    },
  );

  /* ---- 11. Ghi ---- */
  r.step(
    {
      title: full ? 'Đổi tên bảng trong một transaction' : naive ? 'INSERT nối thêm vào kho' : 'MERGE theo khoá chính',
      note: full ? (
        <>
          <p>
            Hai lệnh <code>RENAME</code> trong cùng transaction: dashboard thấy bảng cũ hoặc bảng mới, không bao giờ thấy bảng rỗng. Dùng{' '}
            <code>TRUNCATE</code> rồi INSERT ngoài transaction thì trong vài phút nạp, dashboard báo doanh thu bằng 0.
          </p>
        </>
      ) : naive ? (
        <>
          <p>
            <code>INSERT</code> thêm 5 dòng. Đơn 102 và 103 đã có trong kho từ trước, giờ mỗi đơn có <b>2 bản</b>: bản cũ (paid) và bản mới.
            Câu <code>sum(total)</code> trên kho đếm đơn 102 hai lần. Bản cũ của 103 vẫn có <code>deleted_at</code> rỗng nên đơn đã huỷ vẫn
            được tính doanh thu.
          </p>
          <p>Muốn dùng được bảng này phải luôn lọc “bản mới nhất theo id”, và ai đó sẽ quên.</p>
        </>
      ) : (
        <>
          <p>
            <code>MERGE</code> so theo <code>id</code>: id mới thì chèn, id có rồi thì cập nhật. Đơn 104 đọc lại do cửa sổ lùi 5 phút được ghi
            đè bằng chính giá trị cũ, không sinh bản sao. Đơn 103 nhận <code>deleted_at</code> nên báo cáo (lọc <code>deleted_at IS NULL</code>)
            không tính nó nữa.
          </p>
          <p>
            Điều kiện <code>s.updated_at &gt;= t.updated_at</code> chặn trường hợp lô cũ ghi đè dữ liệu mới hơn, sẽ cần ở phần backfill.
          </p>
        </>
      ),
      code: full ? ld('ALTER TABLE dw.orders RENAME', 'COMMIT;') : naive ? ld('-- 2a. Ngây thơ', 'INSERT INTO dw.orders_append') : ld('MERGE INTO', 's.created_at, s.updated_at'),
      log: naive ? log.warn('dw: 102 và 103 giờ có 2 bản') : log.ok(`dw: ghi ${batch.length} dòng, không trùng khoá`),
    },
    (st) => {
      st.phase = 'merge';
      load(st, batch);
      st.dwHl = batch.map((x) => x.id);
      st.status = full ? 'RENAME orders_new → orders' : naive ? `INSERT ${batch.length} dòng` : `MERGE ${batch.length} dòng`;
      say(st, naive ? 'Đơn 102 và 103 bị nhân đôi trong kho.' : 'Kho khớp snapshot 10:15:00.', naive ? 'danger' : 'ok');
    },
  );

  /* ---- 12. Lưu watermark ---- */
  const max1 = batch.reduce((m, x) => (sec(x.upd) > sec(m.upd) || (sec(x.upd) === sec(m.upd) && x.id > m.id) ? x : m), batch[0]);
  r.step(
    {
      title: full ? 'Xong run #1, không có gì để nhớ' : `Lưu watermark = ${overlap ? `(${max1.upd}, ${max1.id})` : max1.upd}`,
      note: full ? (
        <>
          <p>Full reload không cần trạng thái. Đó là ưu điểm thật: không có watermark để hỏng, để lệch, để quên.</p>
        </>
      ) : naive ? (
        <>
          <p>
            Watermark mới = updated_at lớn nhất vừa đọc = <code>{max1.upd}</code> (đơn {max1.id}). Job ngây thơ lưu mốc này vào một file JSON
            trên S3, <b>tách rời</b> khỏi lần ghi vào kho.
          </p>
          {late && <p>Mốc đã vượt qua 10:12:30 của đơn 107, dòng vẫn đang nằm trong transaction chưa commit.</p>}
        </>
      ) : (
        <>
          <p>
            Watermark mới = cặp lớn nhất vừa đọc = <code>({max1.upd}, {max1.id})</code>. Nó được ghi vào <code>dw.etl_state</code>{' '}
            <b>trong cùng transaction</b> với MERGE: hoặc cả hai cùng có, hoặc không cái nào.
          </p>
        </>
      ),
      code: full ? ld('-- 2c.', 'COMMIT;') : ld('-- 3. Lưu watermark', 'COMMIT;'),
      log: full ? log.ok('run#1 xong: 6 phút 12 giây') : log.ok(`run#1 xong: watermark = ${overlap ? `(${max1.upd}, ${max1.id})` : max1.upd}`),
    },
    (st) => {
      st.phase = 'done';
      st.flowOut = false;
      st.dwHl = [];
      if (!full) {
        wmSec = sec(max1.upd);
        st.wm = overlap ? `(${max1.upd}, ${max1.id})` : max1.upd;
      }
      st.status = 'run #1 xong';
      st.statusTone = 'ok';
      st.runs.push({ name: 'run #1 10:15', window: st.window ? windowShortFrom(strat, sec('09:58:30')) : '', read: String(batch.length), wrote: String(batch.length) });
      say(st, full ? 'Run #1 xong.' : `Watermark = ${st.wm}.`, 'ok');
    },
  );

  /* ---- 13. 107 commit ---- */
  r.step(
    {
      title: late ? '10:15:20: đơn 107 commit, với updated_at = 10:12:30' : 'Vì sao updated_at có thể “đi lùi”',
      note: late ? (
        <>
          <p>
            Cổng thanh toán trả lời, transaction của 107 commit. Từ giờ ai cũng thấy đơn 107, nhưng nó mang <code>updated_at = 10:12:30</code>:
            một thời điểm <b>trước</b> watermark {full ? 'mà job tăng dần sẽ lưu' : `(${s.wm}) vừa lưu`}.
          </p>
          <p>
            {naive
              ? 'Job ngây thơ sẽ không bao giờ đọc lại khoảng đó. Đơn 1,2 triệu đồng này biến mất khỏi dashboard vĩnh viễn, không lỗi, không cảnh báo.'
              : overlap
                ? 'Lần chạy sau lùi 5 phút trước mốc, tức từ 10:09:10, nên vẫn bắt được. Lưới an toàn chỉ đúng khi không transaction nào dài quá 5 phút: đặt idle_in_transaction_session_timeout và statement_timeout nhỏ hơn khoảng lùi.'
                : 'Full reload đọc lại cả bảng nên lần sau tự có đơn 107.'}
          </p>
        </>
      ) : (
        <>
          <p>
            Ở kịch bản này mọi transaction commit ngay nên chiến lược nào cũng bắt đủ. Nhưng <code>updated_at</code> luôn là thời điểm{' '}
            <b>ghi dòng</b> (hoặc bắt đầu transaction với <code>now()</code>), không phải thời điểm commit. Hai mốc có thể cách nhau từ vài mili
            giây tới vài phút.
          </p>
          <p>Dùng clock_timestamp() cũng không cứu được: dòng vẫn ghi lúc trước, commit lúc sau. Bật lại commit muộn trong Inputs để xem.</p>
        </>
      ),
      log: late ? log.warn('COMMIT pid 48211 (107, updated_at=10:12:30) sau 2 phút 50 giây') : undefined,
    },
    (st) => {
      st.phase = 'idle';
      st.status = 'chờ lịch 15 phút';
      st.statusTone = 'muted';
      st.span = null;
      st.window = '';
      st.clock = late ? '10:15:20' : '10:15:00';
      st.t = late ? 920 : 900;
      row(st, 107).pending = false;
      st.srcHl = late ? [107] : [];
      if (late) st.events.push('107c');
      say(
        st,
        late ? `Đơn 107 vừa hiện ra với updated_at nằm SAU lưng watermark.` : 'updated_at = lúc ghi dòng, không phải lúc commit.',
        late ? 'danger' : 'kernel',
      );
    },
  );

  /* ---- 14. Hard delete 104 ---- */
  r.step(
    {
      title: '10:20:30: ai đó DELETE cứng đơn 104',
      note: (
        <>
          <p>
            Đơn 104 là đơn test. Một kỹ sư chạy <code>DELETE FROM orders WHERE id = 104</code> trên production. Dòng biến mất: không còn{' '}
            <code>updated_at</code> nào để watermark nhìn thấy.
          </p>
          <p>
            Câu đọc tăng dần chỉ thấy dòng <b>đang tồn tại</b>. DELETE cứng là điểm mù của mọi chiến lược dựa trên watermark
            {full ? ', còn full reload thì tự xử lý vì bảng kho được thay hoàn toàn' : ''}.
          </p>
        </>
      ),
      log: log.warn('psql: DELETE 1  (orders.id = 104)'),
    },
    (st) => {
      st.clock = '10:20:30';
      st.t = sec('10:20:30');
      row(st, 104).gone = true;
      st.srcHl = [];
      st.events.push('104');
      say(st, 'Dòng 104 biến mất khỏi nguồn. Watermark không có gì để nhìn.', 'danger');
    },
  );

  /* ---- 15. Update 105 ---- */
  r.step(
    {
      title: '10:24:10: đơn 105 chuyển sang shipped',
      note: <p>Thay đổi bình thường, updated_at = 10:24:10, lớn hơn mọi mốc. Mọi chiến lược đều sẽ thấy.</p>,
      log: log.app('UPDATE 105 status=shipped'),
    },
    (st) => {
      st.clock = '10:24:10';
      st.t = sec('10:24:10');
      Object.assign(row(st, 105), { status: 'shipped', upd: '10:24:10' });
      st.srcHl = [105];
      st.events.push('105u');
      say(st, 'Đơn 105 đổi trạng thái.', 'kernel');
    },
  );

  /* ---- 16. Run #2 extract ---- */
  batch = structuredClone(pick(s));
  const winRun2 = windowShort();
  const missed107 = naive && late;
  r.step(
    {
      title: 'Run #2 lúc 10:30:00: đọc cửa sổ',
      note: (
        <>
          <p>
            Câu đọc: <code>{windowText()}</code>. Kết quả: <b>{ids(batch)}</b>.
          </p>
          {missed107 && (
            <p>
              Đơn 107 có updated_at = 10:12:30 &lt; {hms(wmSec)}, nằm ngoài cửa sổ. Lần chạy sau, sau nữa cũng vậy: <b>mất vĩnh viễn</b>.
            </p>
          )}
          {overlap && late && (
            <p>
              Cửa sổ bắt đầu từ {hms(wmSec - LOOKBACK)} nên <b>bắt được đơn 107</b>. Đơn 106 và 108 bị đọc lại lần hai; vô hại vì sẽ MERGE.
            </p>
          )}
          {overlap && !late && <p>Đơn 106, 107, 108 bị đọc lại lần hai do khoảng lùi 5 phút; vô hại vì sẽ MERGE.</p>}
          {full && <p>Lại đọc cả bảng. Snapshot mới không còn đơn 104 và đã có đơn 107.</p>}
        </>
      ),
      code: full ? ex('-- 2a.', 'FROM orders;') : naive ? ex('-- 2b.', 'WHERE updated_at > $1;') : ex('-- 2c.', 'LIMIT 5000;'),
      log: missed107 ? [log.app(`run#2 extract: ${batch.length} dòng`), log.warn('đơn 107 nằm ngoài cửa sổ')] : log.app(`run#2 extract: ${batch.length} dòng`),
    },
    (st) => {
      st.clock = '10:30:00';
      st.t = 1800;
      st.phase = 'extract';
      st.flowIn = true;
      st.window = windowText();
      st.span = spanOf(1800);
      st.srcHl = batch.map((x) => x.id);
      st.status = `đọc được ${batch.length} dòng`;
      st.statusTone = 'app';
      say(st, `Run #2 đọc ${batch.length} dòng: ${ids(batch)}.${missed107 ? ' Thiếu 107.' : ''}`, missed107 ? 'danger' : 'app');
    },
  );

  /* ---- 17. Ghi run #2 ---- */
  const dwBefore2 = structuredClone(s.dw);
  r.step(
    {
      title: full ? 'Nạp orders_new và chuẩn bị đổi tên' : naive ? 'INSERT nối thêm (autocommit)' : 'MERGE trong transaction (chưa COMMIT)',
      note: full ? (
        <p>COPY vào bảng mới xong, còn bước đổi tên. Bảng cũ vẫn đang phục vụ.</p>
      ) : naive ? (
        <p>
          INSERT chạy ở chế độ autocommit: ngay khi câu lệnh xong, các dòng đã nằm vĩnh viễn trong kho. Đơn 105 giờ có 2 bản. Bước lưu
          watermark là một thao tác <b>riêng</b>, chưa chạy.
        </p>
      ) : (
        <p>
          MERGE đã áp vào bảng nhưng transaction chưa COMMIT: dashboard (phiên khác) vẫn thấy dữ liệu cũ. Watermark sẽ được ghi ở câu tiếp
          theo, trong cùng transaction.
        </p>
      ),
      code: full ? ld('-- 2c.', 'COPY dw.orders_new') : naive ? ld('-- 2a. Ngây thơ', 'INSERT INTO dw.orders_append') : ld('MERGE INTO', 's.created_at, s.updated_at'),
      log: log.app(`${full ? 'COPY' : naive ? 'INSERT' : 'MERGE'} ${batch.length} dòng`),
    },
    (st) => {
      st.phase = 'merge';
      st.flowIn = false;
      st.flowOut = true;
      if (!full) load(st, batch);
      st.dwHl = full ? [] : batch.map((x) => x.id);
      st.status = `${full ? 'COPY' : naive ? 'INSERT' : 'MERGE'} ${batch.length} dòng`;
      say(st, naive ? 'Các dòng đã nằm trong kho; watermark chưa lưu.' : 'Đã ghi nhưng chưa COMMIT.', 'app');
    },
  );

  /* ---- 18. Crash ---- */
  r.step(
    {
      title: '10:30:04: pod bị kill trước khi lưu watermark',
      note: (
        <>
          <p>
            Node Kubernetes bị thu hồi (spot instance), pod job nhận SIGKILL. Đây không phải chuyện hiếm: deploy, OOM, mất mạng tới kho đều
            cắt job ở giữa chừng.
          </p>
          {naive ? (
            <p>
              Dữ liệu đã nằm trong kho, nhưng watermark vẫn là mốc cũ. Scheduler sẽ chạy lại <b>đúng cửa sổ đó</b>, và INSERT lại đúng những
              dòng đó.
            </p>
          ) : full ? (
            <p>Transaction đổi tên chưa chạy, bảng orders_new dở dang bị bỏ. Dashboard vẫn đọc bảng cũ nhất quán.</p>
          ) : (
            <p>
              Kết nối đứt, PostgreSQL <b>rollback</b> transaction: MERGE lẫn watermark cùng biến mất. Kho trở về đúng trạng thái sau run #1.
            </p>
          )}
        </>
      ),
      log: [log.warn('pod etl-orders-29318: OOMKilled / node preempted, exit 137'), log.os(naive ? 'state.json: watermark vẫn là mốc cũ' : 'ROLLBACK (connection lost)')],
    },
    (st) => {
      st.clock = '10:30:04';
      st.t = 1804;
      st.phase = 'crash';
      st.flowOut = false;
      if (!naive) st.dw = structuredClone(dwBefore2);
      st.dwHl = naive ? batch.map((x) => x.id) : [];
      st.status = '✕ SIGKILL, exit 137';
      st.statusTone = 'danger';
      st.runs.push({ name: 'run #2 10:30', window: winRun2, read: String(batch.length), wrote: naive ? String(batch.length) : '0 (rollback)' });
      say(st, naive ? 'Kho đã có dữ liệu run #2, watermark thì chưa.' : 'Rollback: kho như sau run #1.', naive ? 'danger' : 'kernel');
    },
  );

  /* ---- 19. Retry ---- */
  r.step(
    {
      title: '10:33:00: scheduler chạy lại cùng cửa sổ',
      note: naive ? (
        <>
          <p>
            Watermark chưa đổi nên cửa sổ y hệt, đọc lại {ids(batch)} và INSERT lần nữa. Đơn 105 giờ có <b>3 bản</b>. Mỗi lần job lỗi rồi chạy
            lại, doanh thu trên dashboard lại phồng lên.
          </p>
          <p>
            Hai cách sửa, nên làm cả hai: ghi dữ liệu và watermark trong <b>cùng một transaction</b>, và ghi bằng thao tác <b>idempotent</b>{' '}
            (MERGE theo khoá) để chạy lại là vô hại. Xem thêm <a href="#/lesson/idempotency-key">Idempotency key</a>.
          </p>
        </>
      ) : full ? (
        <p>Chạy lại từ đầu: COPY 12 triệu dòng lần nữa rồi đổi tên. Đúng, nhưng thêm 6 phút tải trên replica.</p>
      ) : (
        <>
          <p>
            Cửa sổ y hệt, MERGE lại cùng những dòng đó, rồi lưu watermark và COMMIT. Kết quả giống hệt như chưa từng crash. Kể cả khi kho không
            hỗ trợ transaction nhiều câu (BigQuery, ghi file lên S3), MERGE theo khoá vẫn cho cùng kết quả khi chạy lại.
          </p>
          <p>
            Tính chất này gọi là <b>idempotent</b>: chạy 1 lần hay 5 lần ra cùng trạng thái. Đây là điều kiện để dám bật retry tự động.
          </p>
        </>
      ),
      code: full ? ld('-- 2c.', 'COMMIT;') : naive ? ld('-- 2a. Ngây thơ', 'INSERT INTO dw.orders_append') : ld('MERGE INTO', 'COMMIT;'),
      log: naive ? log.warn('dw: đơn 105 có 3 bản') : log.ok('retry xong, kết quả như chưa từng lỗi'),
    },
    (st) => {
      st.clock = '10:33:00';
      st.t = 1980;
      st.phase = 'done';
      st.span = spanOf(1980);
      load(st, batch);
      st.dwHl = batch.map((x) => x.id);
      const m = batch.reduce((acc, x) => (sec(x.upd) > sec(acc.upd) ? x : acc), batch[0]);
      if (!full && m) {
        wmSec = Math.max(wmSec, sec(m.upd));
        st.wm = overlap ? `(${hms(wmSec)}, ${m.id})` : hms(wmSec);
      }
      st.status = 'retry xong';
      st.statusTone = naive ? 'danger' : 'ok';
      st.runs.push({ name: 'retry 10:33', window: winRun2, read: String(batch.length), wrote: String(batch.length) });
      say(st, naive ? 'Retry nhân đôi thêm một lần nữa.' : 'Retry an toàn: cùng kết quả.', naive ? 'danger' : 'ok');
    },
  );

  /* ---- 20. Đối soát ---- */
  const rc = recon(s);
  const match = rc.srcN === rc.dwN && rc.srcSum === rc.dwSum;
  r.step(
    {
      title: match ? 'Đối soát count/sum: khớp' : 'Đối soát count/sum: lệch',
      note: (
        <>
          <p>
            Job đối soát chạy <b>cùng một câu</b> ở nguồn và ở kho: <code>count(*)</code> và <code>sum(total)</code> của đơn còn hiệu lực, nhóm
            theo ngày tạo. Trên 8 đơn mẫu: nguồn {rc.srcN} đơn / {k(rc.srcSum)}, kho {rc.dwN} đơn / {k(rc.dwSum)}.
          </p>
          {naive && (
            <p>
              Kho lệch theo cả hai hướng: thừa do bản sao (102, 103, 105), thiếu đơn 107 (nếu có commit muộn), thừa đơn 104 đã xoá. Không có
              lỗi nào được log; chỉ đối soát mới lộ ra.
            </p>
          )}
          {overlap && (
            <p>
              Chỉ lệch đúng <b>1 đơn / 15k</b>: đơn 104 bị DELETE cứng. Mọi thứ khác (commit muộn, crash, đọc trùng) đều đã được xử lý.
            </p>
          )}
          {full && <p>Khớp tuyệt đối, kể cả DELETE cứng. Full reload đúng một cách hiển nhiên, vấn đề của nó là chi phí.</p>}
        </>
      ),
      code: ld('-- 4. Đối soát', 'GROUP BY 1 ORDER BY 1;'),
      log: match ? log.ok(`recon: src=${rc.srcN}/${rc.srcSum} dw=${rc.dwN}/${rc.dwSum}`) : log.warn(`recon MISMATCH: src=${rc.srcN}/${rc.srcSum} dw=${rc.dwN}/${rc.dwSum}`),
    },
    (st) => {
      st.phase = 'idle';
      st.panel = 'recon';
      st.dwHl = naive ? st.dw.filter((d) => d.n > 1).map((d) => d.id) : st.dw.filter((d) => !visible(st).some((x) => x.id === d.id)).map((d) => d.id);
      st.srcHl = [];
      st.status = 'đối soát';
      st.statusTone = match ? 'ok' : 'danger';
      say(st, match ? 'Nguồn và kho khớp.' : `Lệch: nguồn ${rc.srcN} đơn / ${k(rc.srcSum)}, kho ${rc.dwN} đơn / ${k(rc.dwSum)}.`, match ? 'ok' : 'danger');
    },
  );

  /* ---- 21. Xoá cứng ---- */
  r.step(
    {
      title: 'Bắt dòng bị xoá: xoá mềm, CDC hoặc so theo khoảng id',
      note: (
        <>
          <p>Ba cách, từ rẻ tới mạnh:</p>
          <ul>
            <li>
              <b>Quy ước xoá mềm</b>: cấm DELETE trên bảng nghiệp vụ, mọi xoá là <code>UPDATE … SET deleted_at = now()</code>. Watermark thấy được.
              Có thể ép bằng quyền: role của app không có quyền DELETE.
            </li>
            <li>
              <b>CDC</b>: đọc WAL qua logical replication (Debezium), nhận cả INSERT, UPDATE, DELETE theo đúng thứ tự commit, nên cũng hết luôn
              chuyện commit muộn. Xem <a href="#/lesson/cdc">CDC</a>.
            </li>
            <li>
              <b>So theo khoảng id</b> mỗi đêm: chia id thành khoảng 100.000, so <code>count(*)</code> và <code>sum(hashtext(id::text))</code> hai
              bên, khoảng nào lệch thì chép lại khoảng đó.
            </li>
          </ul>
        </>
      ),
      log: log.app('nightly id-range diff: 120 khoảng, 1 khoảng lệch (id 100001–200000) → resync'),
    },
    (st) => {
      st.dwHl = st.dw.filter((d) => d.id === 104).map((d) => d.id);
      say(st, 'DELETE cứng: chặn bằng quy ước, bắt bằng CDC, hoặc dò bằng so theo khoảng id.', 'dns');
    },
  );

  /* ---- 22. Chi phí ---- */
  r.step(
    {
      title: 'Chi phí mỗi lần chạy của 3 chiến lược',
      note: (
        <>
          <p>
            Full reload đúng nhưng đọc 12 triệu dòng để lấy ~3.000 dòng thay đổi: tải replica gấp vài nghìn lần cần thiết, mất ~6 phút trong
            khung 15 phút, và bảng càng lớn càng chậm. Khi bảng lên 100 triệu dòng, nó không còn kịp chạy trong 15 phút.
          </p>
          <p>
            Watermark đọc theo index, dưới 1 giây. Khoảng lùi 5 phút chỉ đọc thêm ~1.000 dòng mỗi lần, rẻ hơn rất nhiều so với một đơn bị mất.
          </p>
        </>
      ),
      log: log.app('EXPLAIN: Index Scan using orders_upd_id_idx … rows=4012, 38 ms'),
    },
    (st) => {
      st.panel = 'cost';
      st.dwHl = [];
      say(st, 'Full reload: đúng mà đắt. Watermark + lùi + MERGE: rẻ và gần như đúng hết.', 'app');
    },
  );

  /* ---- 23. Backfill ---- */
  r.step(
    {
      title: 'Backfill lịch sử: 240 lô × 50.000 id, mỗi lô một snapshot ngắn',
      note: (
        <>
          <p>
            Ngày đầu tiên (hoặc khi thêm cột mới vào kho) phải chép toàn bộ 12 triệu dòng. Đừng chạy một câu <code>SELECT *</code> hai giờ:
            snapshot dài làm VACUUM trên primary bị chặn và bảng phình (xem <a href="#/lesson/mvcc">MVCC</a>).
          </p>
          <p>
            Chia theo khoảng <code>id</code> 50.000, mỗi lô một transaction ngắn với <code>statement_timeout = 30s</code>, nghỉ 0,5 giây giữa
            các lô để replica không trễ. Ghi tiến độ (id cuối đã xong) vào bảng trạng thái để dừng giữa chừng thì chạy tiếp được.
          </p>
        </>
      ),
      code: ex('-- 3. Backfill', 'ORDER BY id;'),
      log: log.app('backfill: lô 163/240 (id 8.150.001 → 8.200.000) 1,4 s, replica lag 0,3 s'),
    },
    (st) => {
      st.panel = 'backfill';
      st.phase = 'extract';
      st.status = 'backfill lô 163/240';
      st.statusTone = 'app';
      st.window = 'id > 8150000 AND id <= 8200000';
      st.span = null;
      say(st, 'Backfill theo khoảng id: lô nhỏ, transaction ngắn, có điểm dừng.', 'app');
    },
  );

  /* ---- 24. Backfill + incremental ---- */
  r.step(
    {
      title: 'Backfill chạy song song với job 15 phút',
      note: (
        <>
          <p>
            Backfill mất 8 phút, trong lúc đó đơn vẫn bị sửa. Cách an toàn: ghi lại thời điểm bắt đầu backfill <i>T</i>, đặt watermark của
            job tăng dần = <i>T</i> trừ khoảng lùi, và cho hai job chạy song song.
          </p>
          <p>
            Rủi ro: lô backfill đọc đơn X lúc 10:01 (paid), job tăng dần ghi bản mới hơn lúc 10:05 (shipped), rồi lô backfill mới ghi vào kho
            lúc 10:06. Nếu MERGE ghi đè vô điều kiện, kho quay về <code>paid</code>. Điều kiện <code>WHEN MATCHED AND s.updated_at &gt;=
            t.updated_at</code> làm thứ tự ghi không còn quan trọng: bản mới hơn luôn thắng.
          </p>
        </>
      ),
      code: ld('MERGE INTO', 'UPDATE SET status'),
      log: log.ok('MERGE: 12 dòng bỏ qua vì kho đã có bản mới hơn'),
    },
    (st) => {
      st.status = 'backfill + job 15 phút';
      say(st, 'Bản có updated_at lớn hơn luôn thắng, bất kể job nào ghi sau.', 'ok');
    },
  );

  /* ---- 25. Giám sát ---- */
  r.step(
    {
      title: 'Giám sát: độ tươi, số dòng, thời gian chạy',
      note: (
        <>
          <p>
            Pipeline hỏng thường không báo lỗi, nó chỉ ngừng có dữ liệu mới. Đo <b>độ tươi</b> ở phía kho:{' '}
            <code>now() - max(updated_at)</code> từ <code>dw.orders</code>, cảnh báo khi quá 30 phút (gấp đôi chu kỳ).
          </p>
          <p>
            Cảnh báo thêm khi số dòng mỗi lần chạy lệch mạnh so với cùng giờ tuần trước (0 dòng lúc 10 giờ sáng là bất thường), và khi thời
            gian chạy tiến gần 15 phút (các lần chạy sẽ chồng lên nhau, cần khoá để chỉ một lần chạy tại một thời điểm).
          </p>
        </>
      ),
      log: log.app('etl_orders_freshness_seconds 412 · rows_per_run 3981 · duration_seconds 4.2'),
    },
    (st) => {
      st.panel = 'monitor';
      st.phase = 'idle';
      st.window = '';
      st.status = 'freshness 412 s';
      st.statusTone = 'ok';
      say(st, 'Đo độ tươi ở phía kho, không chỉ đo job có chạy hay không.', 'kernel');
    },
  );

  /* ---- 26. Tổng kết ---- */
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            {full
              ? 'Full reload đúng mọi trường hợp nhưng chi phí tăng theo kích thước bảng, không theo lượng thay đổi.'
              : naive
                ? 'Watermark ngây thơ sai theo ba cách: mất dòng commit muộn, nhân đôi khi chạy lại, nhân bản dòng bị sửa. Không cái nào báo lỗi.'
                : 'Watermark (updated_at, id) + lùi 5 phút + MERGE trong cùng transaction với watermark: rẻ, chạy lại an toàn, chỉ còn DELETE cứng cần xử lý riêng.'}
          </p>
          <p>
            Thử đổi <b>Chiến lược</b> và bật/tắt <b>commit muộn</b> rồi so bảng đối soát. Bước tiếp theo khi cần độ trễ vài giây và bắt được cả
            DELETE: <a href="#/lesson/cdc">CDC</a>. Dữ liệu trong kho được truy vấn thế nào: <a href="#/lesson/olap-columnar">OLAP & lưu theo cột</a>.
          </p>
        </>
      ),
      log: log.ok('done'),
    },
    (st) => {
      st.panel = 'recon';
      st.status = 'xong';
      say(st, full ? 'Đúng nhưng đắt.' : naive ? 'Nhanh nhưng sai âm thầm.' : 'Rẻ, idempotent, bắt được commit muộn.', full ? 'kernel' : naive ? 'danger' : 'ok');
    },
  );

  return r.frames;
}

function windowShortFrom(strat: Strat, wm: number) {
  if (strat === 'full') return 'toàn bảng';
  if (strat === 'naive') return `> ${hms(wm)}`;
  return `≥ ${hms(wm - LOOKBACK)}`;
}

/* ---------------- Hiển thị ---------------- */

const AX0 = 40;
const AX1 = 540;
const AXT = 2100; // 35 phút
const xs = (t: number) => AX0 + (Math.max(-60, Math.min(AXT, t)) * (AX1 - AX0)) / AXT;
const AXY = 488;

const EVENTS: { key: string; t: number; label: string; row: 0 | 1; tone: Tone }[] = [
  { key: '105', t: 192, label: '105', row: 0, tone: 'kernel' },
  { key: '102', t: 460, label: '102', row: 1, tone: 'kernel' },
  { key: '103', t: 545, label: '103', row: 0, tone: 'kernel' },
  { key: '106', t: 680, label: '106', row: 1, tone: 'kernel' },
  { key: '107', t: 750, label: '107', row: 0, tone: 'danger' },
  { key: '108', t: 850, label: '108', row: 1, tone: 'kernel' },
  { key: '104', t: 1230, label: '104✕', row: 0, tone: 'danger' },
  { key: '105u', t: 1450, label: '105', row: 1, tone: 'kernel' },
];

const k = (n: number) => `${n.toLocaleString('vi-VN')}k`;

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const raw = String(inputs.strategy ?? 'overlap');
  const strat: Strat = raw === 'full' || raw === 'naive' ? raw : 'overlap';
  const late = inputs.late !== false;
  const phases: { key: Phase; text: string }[] = [
    { key: 'extract', text: strat === 'full' ? '1 đọc cả bảng' : '1 đọc cửa sổ' },
    { key: 'stage', text: strat === 'full' ? '2 COPY → orders_new' : '2 COPY → staging' },
    { key: 'merge', text: strat === 'full' ? '3 RENAME' : strat === 'naive' ? '3 INSERT' : '3 MERGE' },
    { key: 'done', text: strat === 'full' ? '4 xong' : '4 lưu watermark' },
  ];
  const order: Phase[] = ['extract', 'stage', 'merge', 'done'];
  const cur = order.indexOf(s.phase);

  const srcRows = s.src.filter((x) => x.born && !x.gone);
  const recon = (() => {
    const v = s.src.filter((x) => x.born && !x.pending && !x.gone && !x.deleted);
    return {
      srcN: v.length,
      srcSum: v.reduce((a, x) => a + x.total, 0),
      dwN: s.dw.reduce((a, d) => a + d.live, 0),
      dwSum: s.dw.reduce((a, d) => a + d.live * d.total, 0),
    };
  })();

  return (
    <Stage label="Mô phỏng pipeline ETL tăng dần">
      <Label x={20} y={30} size={18} weight={700}>
        {STRAT_NAME[strat]}
      </Label>
      <Label x={940} y={30} size={18} weight={700} anchor="end" mono>
        {s.clock}
      </Label>

      {/* Nguồn */}
      <Box x={20} y={44} w={310} h={300} title="PostgreSQL OLTP · orders" tone="kernel" />
      <Html x={30} y={74} w={290} h={264}>
        <MiniTable
          tone="kernel"
          head={['id', 'updated_at', 'status', 'total']}
          rows={srcRows.map((x) => [
            <b key="i" style={x.pending ? { color: 'var(--muted)' } : undefined}>
              {x.id}
            </b>,
            <span key="u" style={x.pending ? { color: 'var(--muted)' } : undefined}>
              {x.upd}
            </span>,
            x.pending ? (
              <span key="s" style={{ color: 'var(--c-danger)' }}>
                chưa commit
              </span>
            ) : x.deleted ? (
              <span key="s" style={{ color: 'var(--muted)' }}>
                đã huỷ
              </span>
            ) : (
              x.status
            ),
            k(x.total),
          ])}
          highlight={srcRows.map((x, i) => (s.srcHl.includes(x.id) ? i : -1)).filter((i) => i >= 0)}
        />
      </Html>

      {/* Job */}
      <Box x={350} y={44} w={260} h={300} title="ETL job" sub="mỗi 15 phút, đọc replica" tone="app" active={s.phase !== 'idle'} />
      <Label x={366} y={110} size={13} tone="muted">
        watermark
      </Label>
      <Label x={366} y={128} size={12} mono>
        {s.wm}
      </Label>
      <Label x={366} y={152} size={13} tone="muted">
        cửa sổ đọc
      </Label>
      <Label x={366} y={170} size={11} mono>
        {s.window || '—'}
      </Label>
      {phases.map((p, i) => (
        <Pill
          key={p.key}
          x={366}
          y={184 + i * 28}
          text={p.text}
          tone={s.phase === 'crash' && i === 3 ? 'danger' : cur >= i ? 'app' : 'muted'}
          solid={cur === i}
        />
      ))}
      <Label x={366} y={326} size={14} weight={600} tone={s.statusTone}>
        {s.status}
      </Label>
      <Wire from={[332, 200]} to={[348, 200]} arrow="end" tone="kernel" active={s.flowIn} />
      <Wire from={[612, 200]} to={[628, 200]} arrow="end" tone="dns" active={s.flowOut} />

      {/* Kho */}
      <Box x={630} y={44} w={310} h={300} title="Kho phân tích · dw.orders" tone="dns" />
      <Html x={640} y={74} w={290} h={264}>
        <MiniTable
          tone="dns"
          head={['id', 'updated_at', 'status', 'total', 'bản']}
          rows={s.dw.map((d) => [
            <b key="i">{d.id}</b>,
            d.upd,
            d.deleted ? (
              <span key="s" style={{ color: 'var(--muted)' }}>
                đã huỷ
              </span>
            ) : (
              d.status
            ),
            k(d.total),
            <b key="n" style={{ color: d.n > 1 ? 'var(--c-danger)' : 'var(--muted)' }}>
              ×{d.n}
            </b>,
          ])}
          highlight={s.dw.map((d, i) => (s.dwHl.includes(d.id) ? i : -1)).filter((i) => i >= 0)}
        />
      </Html>

      {/* Thông điệp */}
      <Label x={20} y={370} size={14} weight={600} tone={s.msgTone}>
        {s.msg}
      </Label>

      {/* Trục thời gian */}
      <rect x={20} y={386} width={540} height={146} rx={10} style={{ fill: 'none', stroke: 'var(--line-2)', strokeDasharray: '4 4' }} />
      <Label x={32} y={406} size={13} weight={600}>
        Trục thời gian · thay đổi trên OLTP và các lần chạy
      </Label>
      {s.span && (
        <rect
          x={xs(s.span[0])}
          y={414}
          width={Math.max(2, xs(s.span[1]) - xs(s.span[0]))}
          height={AXY - 414}
          className="tone-app"
          style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeDasharray: '3 3', opacity: 0.8 }}
        />
      )}
      <line x1={AX0} x2={AX1} y1={AXY} y2={AXY} style={{ stroke: 'var(--muted)', strokeWidth: 1.5 }} />
      {late && s.events.includes('107') && (
        <rect
          x={xs(750)}
          y={AXY - 10}
          width={xs(s.events.includes('107c') ? 920 : Math.max(750, s.t)) - xs(750)}
          height={6}
          rx={3}
          className="tone-danger"
          style={{ fill: 'var(--tone)', opacity: 0.6 }}
        />
      )}
      {EVENTS.filter((e) => s.events.includes(e.key)).map((e) => {
        const y = e.row === 0 ? 436 : 456;
        return (
          <g key={e.key} className={`tone-${e.tone}`}>
            <line x1={xs(e.t)} x2={xs(e.t)} y1={y + 4} y2={AXY} style={{ stroke: 'var(--tone)', strokeWidth: 1.2 }} />
            <text x={xs(e.t)} y={y} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--tone)' }}>
              {e.label}
            </text>
          </g>
        );
      })}
      {[
        { t: 900, label: 'run #1', show: s.t >= 900 },
        { t: 1800, label: 'run #2', show: s.t >= 1800 },
        { t: 1980, label: 'retry', show: s.t >= 1980 },
      ].map((m) =>
        m.show ? (
          <g key={m.label} className="tone-app">
            <line x1={xs(m.t)} x2={xs(m.t)} y1={AXY} y2={AXY + 10} style={{ stroke: 'var(--tone)', strokeWidth: 2 }} />
            <text x={xs(m.t)} y={AXY + 22} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--tone)' }}>
              {m.label}
            </text>
          </g>
        ) : null,
      )}
      {[0, 900, 1800].map((t) => (
        <text key={t} x={xs(t)} y={AXY + 38} textAnchor="middle" fontSize={10} className="mono" style={{ fill: 'var(--muted)' }}>
          {hms(t).slice(0, 5)}
        </text>
      ))}
      <Mover x={xs(s.t)} y={0}>
        <line x1={0} x2={0} y1={414} y2={AXY + 4} style={{ stroke: 'var(--c-danger)', strokeWidth: 2 }} />
      </Mover>

      {/* Bảng bên phải */}
      <Html x={580} y={386} w={360} h={146}>
        {s.panel === 'recon' ? (
          <MiniTable
            title="Đối soát (đơn còn hiệu lực)"
            tone={recon.srcN === recon.dwN && recon.srcSum === recon.dwSum ? 'ok' : 'danger'}
            head={['', 'nguồn', 'kho', 'lệch']}
            rows={[
              ['count(*)', recon.srcN, recon.dwN, signed(recon.dwN - recon.srcN)],
              ['sum(total)', k(recon.srcSum), k(recon.dwSum), signed(recon.dwSum - recon.srcSum, 'k')],
            ]}
          />
        ) : s.panel === 'cost' ? (
          <MiniTable
            title="Mỗi lần chạy (bảng 12 tr dòng)"
            tone="app"
            head={['chiến lược', 'đọc', 'mất', 'sai lệch']}
            rows={[
              ['full reload', '12 tr', '~6 phút', 'không'],
              ['ngây thơ', '~3.000', '< 1 s', 'sót, trùng'],
              ['lùi + MERGE', '~4.000', '< 1 s', 'xoá cứng'],
            ]}
            highlight={[strat === 'full' ? 0 : strat === 'naive' ? 1 : 2]}
          />
        ) : s.panel === 'backfill' ? (
          <MiniTable
            title="Backfill 12 triệu dòng"
            tone="app"
            head={['', '']}
            rows={[
              ['lô', '240 × 50.000 id'],
              ['mỗi lô', '~1,5 s + nghỉ 0,5 s'],
              ['tổng', '~8 phút, snapshot ≤ 2 s'],
            ]}
          />
        ) : s.panel === 'monitor' ? (
          <MiniTable
            title="Cảnh báo"
            tone="kernel"
            head={['chỉ số', 'ngưỡng']}
            rows={[
              ['độ tươi kho', '> 30 phút'],
              ['dòng mỗi lần', 'lệch ×5 tuần trước'],
              ['thời gian chạy', '> 10 phút'],
            ]}
          />
        ) : (
          <MiniTable
            title="Các lần chạy"
            tone="app"
            head={['lần', 'cửa sổ', 'đọc', 'ghi']}
            rows={s.runs.map((x) => [x.name, x.window, x.read, x.wrote])}
            empty="(chưa chạy)"
          />
        )}
      </Html>
    </Stage>
  );
}

function signed(n: number, unit = '') {
  if (n === 0) return '0';
  return `${n > 0 ? '+' : '−'}${Math.abs(n).toLocaleString('vi-VN')}${unit}`;
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần ETL tăng dần?</h2>
      <p>
        Báo cáo tổng hợp (doanh thu theo giờ, theo tỉnh, phễu chuyển đổi) quét hàng triệu dòng. Chạy chúng trên PostgreSQL giao dịch là tranh tài
        nguyên với khách hàng, nên dữ liệu được chép sang kho phân tích (ClickHouse, BigQuery, Snowflake, hay một PostgreSQL riêng). Chép
        toàn bộ mỗi lần thì đơn giản nhưng chi phí tăng theo <b>kích thước bảng</b>; chép tăng dần thì chi phí tăng theo <b>lượng thay đổi</b>,
        thường nhỏ hơn vài nghìn lần.
      </p>

      <h2>Cách hoạt động</h2>
      <ol>
        <li>
          <b>Cột mốc thay đổi</b>: <code>updated_at</code> do trigger ghi, có index <code>(updated_at, id)</code>.
        </li>
        <li>
          <b>Đọc cửa sổ</b>: <code>(updated_at, id) &gt; (watermark − khoảng lùi, 0)</code>, phân trang bằng cặp <code>(updated_at, id)</code>{' '}
          của dòng cuối trang trước. Đọc từ replica, trong một snapshot <code>REPEATABLE READ</code>.
        </li>
        <li>
          <b>Nạp staging</b> bằng <code>COPY</code>, kiểm tra dữ liệu.
        </li>
        <li>
          <b>MERGE</b> theo khoá chính, chỉ ghi đè khi bản đến mới hơn bản đang có.
        </li>
        <li>
          <b>Lưu watermark</b> trong cùng transaction với MERGE.
        </li>
        <li>
          <b>Đối soát</b> count/sum theo ngày giữa nguồn và kho, và so theo khoảng id hằng đêm để bắt DELETE cứng.
        </li>
      </ol>

      <h2>So sánh các chiến lược</h2>
      <table>
        <thead>
          <tr>
            <th>Chiến lược</th>
            <th>Commit muộn</th>
            <th>Chạy lại</th>
            <th>DELETE cứng</th>
            <th>Chi phí</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Full reload (swap bảng)</td>
            <td>Bắt ở lần sau</td>
            <td>An toàn</td>
            <td>Bắt được</td>
            <td>Theo kích thước bảng</td>
          </tr>
          <tr>
            <td>Watermark ngây thơ + INSERT</td>
            <td>Mất vĩnh viễn</td>
            <td>Nhân đôi</td>
            <td>Không</td>
            <td>Theo lượng thay đổi</td>
          </tr>
          <tr>
            <td>(updated_at, id) + lùi + MERGE</td>
            <td>Bắt được nếu tx ngắn hơn khoảng lùi</td>
            <td>An toàn</td>
            <td>Không (cần xoá mềm/đối soát)</td>
            <td>Theo lượng thay đổi + khoảng lùi</td>
          </tr>
          <tr>
            <td>CDC (Debezium, logical replication)</td>
            <td>Không có vấn đề: theo thứ tự commit</td>
            <td>Cần consumer idempotent</td>
            <td>Bắt được</td>
            <td>Thấp, nhưng thêm hạ tầng</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Watermark = now() của job</b> thay vì max(updated_at) đã đọc. Đồng hồ máy job lệch với DB vài giây là sót dòng.
        </li>
        <li>
          <b>Không có khoảng lùi</b>: transaction commit muộn bị bỏ qua vĩnh viễn. Khoảng lùi phải lớn hơn transaction dài nhất; ép bằng{' '}
          <code>idle_in_transaction_session_timeout</code> và <code>statement_timeout</code>.
        </li>
        <li>
          <b>Phân trang bằng updated_at đơn</b>: mất dòng cùng mốc thời gian ở ranh giới trang (UPDATE hàng loạt).
        </li>
        <li>
          <b>INSERT thay vì MERGE</b>, hoặc lưu watermark tách rời khỏi lần ghi: job lỗi rồi chạy lại là nhân đôi.
        </li>
        <li>
          <b>Cập nhật không chạm updated_at</b>: script sửa dữ liệu, <code>UPDATE</code> từ migration. Dùng trigger.
        </li>
        <li>
          <b>Backfill bằng một câu SELECT dài</b>: snapshot giữ hàng giờ, VACUUM bị chặn, replica huỷ truy vấn.
        </li>
        <li>
          <b>Múi giờ</b>: cột <code>timestamp</code> không có time zone, app ghi giờ địa phương còn job so với UTC. Dùng{' '}
          <code>timestamptz</code>.
        </li>
      </ul>

      <h2>Tự kiểm chứng</h2>
      <pre>
        <code>{`-- Transaction đang mở lâu nhất (độ dài phải nhỏ hơn khoảng lùi)
SELECT pid, now() - xact_start AS age, state, left(query, 60)
FROM pg_stat_activity WHERE xact_start IS NOT NULL ORDER BY age DESC LIMIT 5;

-- Câu đọc tăng dần có dùng index không
EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM orders WHERE (updated_at, id) > (now() - interval '20 min', 0)
ORDER BY updated_at, id LIMIT 5000;

-- Độ tươi ở kho
SELECT now() - max(updated_at) AS lag FROM dw.orders;

-- Đối soát theo ngày: chạy ở cả hai bên rồi so
SELECT created_at::date, count(*), sum(total) FROM orders
WHERE deleted_at IS NULL GROUP BY 1 ORDER BY 1 DESC LIMIT 7;

-- Replica có đang trễ không (chạy trên replica)
SELECT now() - pg_last_xact_replay_timestamp() AS replica_lag;`}</code>
      </pre>

      <h2>Liên hệ thực tế</h2>
      <ul>
        <li>
          Airflow/Dagster lưu watermark trong metadata của chúng; dbt có <code>is_incremental()</code> với <code>unique_key</code> (MERGE) và
          lookback tự viết bằng <code>{`{{ this }}`}</code>. Cả hai vẫn cần bạn chọn cột mốc và khoảng lùi đúng.
        </li>
        <li>
          Khi cần trễ vài giây hoặc phải bắt DELETE, chuyển sang <a href="#/lesson/cdc">CDC</a>. Dữ liệu đổ vào kho thường lưu theo cột:{' '}
          <a href="#/lesson/olap-columnar">OLAP & lưu theo cột</a>, hoặc ra file Parquet: <a href="#/lesson/parquet-data-lake">Data lake với Parquet</a>.
        </li>
        <li>
          Nạp số lượng lớn bằng COPY và báo lỗi từng dòng: <a href="#/lesson/bulk-import">Nhập dữ liệu lớn</a>. Đọc lượng lớn từ DB không làm
          nghẽn: <a href="#/lesson/data-export">Xuất dữ liệu lớn</a>. Bảng nguồn quá lớn thì chia partition theo thời gian:{' '}
          <a href="#/lesson/table-partitioning">Partition bảng</a>.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'etl-incremental',
  section: 'bigdata',
  order: 774,
  level: 'Middle',
  title: 'Pipeline ETL tăng dần',
  short: 'Watermark, upsert, backfill',
  summary:
    'Đồng bộ dữ liệu từ OLTP sang kho phân tích mỗi 15 phút: watermark theo updated_at, upsert idempotent, bắt dòng đến muộn và backfill an toàn.',
  code: [
    { name: 'extract.sql', lang: 'sql', source: EXTRACT_SQL, caption: 'Phía nguồn: PostgreSQL OLTP (đọc từ replica)' },
    { name: 'load.sql', lang: 'sql', source: LOAD_SQL, caption: 'Phía kho: staging, MERGE, watermark, đối soát' },
  ],
  inputs: [
    {
      key: 'strategy',
      label: 'Chiến lược',
      type: 'select',
      options: [
        { value: 'full', label: 'Tải lại toàn bộ mỗi lần' },
        { value: 'naive', label: 'Watermark ngây thơ + INSERT' },
        { value: 'overlap', label: 'Watermark + lùi 5 phút + MERGE' },
      ],
    },
    { key: 'late', label: 'Có transaction commit muộn', type: 'toggle', hint: 'Đơn 107 giữ transaction gần 3 phút trước khi commit' },
  ],
  defaults: { strategy: 'overlap', late: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'kernel', label: 'Nguồn OLTP' },
    { tone: 'app', label: 'Job ETL, cửa sổ đọc' },
    { tone: 'dns', label: 'Kho phân tích' },
    { tone: 'danger', label: 'Sót, nhân đôi, lỗi' },
  ],
};

export default lesson;
