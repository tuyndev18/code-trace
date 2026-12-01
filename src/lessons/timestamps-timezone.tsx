import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Col = 'ts' | 'tstz';
type Srv = 'utc' | 'hcm';
type Scn = 'report' | 'dst' | 'abroad';

/** Mốc 0 của trục thời gian: 31/03/2026 00:00 UTC. Mọi thời điểm tính bằng phút kể từ mốc này. */
const BASE = Date.UTC(2026, 2, 31, 0, 0);

interface Ord {
  id: string;
  total: number;
  /** Thời điểm thật, phút kể từ BASE (UTC). */
  min: number;
  /** Ai ghi: app chính hay tiến trình khác chạy ở múi giờ khác. */
  by: 'main' | 'other';
}

interface QRow {
  d: string;
  sum: number;
  ok: boolean;
}

interface DayRow {
  date: string;
  off: number;
  naiveUtc: string;
  naiveNy: string;
  naiveOk: boolean;
  fixUtc: string | null;
  fixNy: string | null;
}

interface S {
  /* chung */
  focus: string | null;
  verdict: { text: string; tone: Tone } | null;
  /* báo cáo */
  orders: string[];
  showFix: boolean;
  query: { title: string; sql: string; rows: QRow[] } | null;
  /* xem từ nước khác */
  pipe: { db?: string; json?: string; vn?: string; tokyo?: string; email?: string };
  pipeOk: { db?: boolean; json?: boolean; vn?: boolean; tokyo?: boolean; email?: boolean };
  ghosts: { row: 'vn' | 'tokyo'; min: number }[];
  /* giờ mùa hè */
  days: DayRow[];
  store: string[];
  edge: 'none' | 'gap' | 'overlap';
}

const COL_NAME: Record<Col, string> = { ts: 'TIMESTAMP', tstz: 'TIMESTAMPTZ' };
const SRV_NAME: Record<Srv, string> = { utc: 'UTC', hcm: 'Asia/Ho_Chi_Minh' };
const SCN_NAME: Record<Scn, string> = { report: 'Báo cáo theo ngày', dst: 'Nhắc lịch qua giờ mùa hè', abroad: 'Xem từ nước khác' };

const pad = (n: number) => String(n).padStart(2, '0');
const vnd = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
/** Giờ đồng hồ (wall clock) của thời điểm `min` ở offset `offH` giờ. */
function wall(min: number, offH: number) {
  const d = new Date(BASE + (min + offH * 60) * 60000);
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes() };
}
const fFull = (min: number, off: number) => {
  const w = wall(min, off);
  return `${w.y}-${pad(w.mo)}-${pad(w.d)} ${pad(w.h)}:${pad(w.mi)}`;
};
const fIso = (min: number, off: number) => fFull(min, off).replace(' ', 'T') + ':00';
const fShort = (min: number, off: number) => {
  const w = wall(min, off);
  return `${pad(w.d)}/${pad(w.mo)} ${pad(w.h)}:${pad(w.mi)}`;
};
const fDay = (min: number, off: number) => {
  const w = wall(min, off);
  return `${pad(w.d)}/${pad(w.mo)}`;
};

function parse(inputs: Record<string, unknown>) {
  const col: Col = inputs.col === 'tstz' ? 'tstz' : 'ts';
  const srv: Srv = inputs.server === 'hcm' ? 'hcm' : 'utc';
  const scn: Scn = inputs.scenario === 'dst' || inputs.scenario === 'abroad' ? inputs.scenario : 'report';
  return { col, srv, scn };
}

/* ---------- Kịch bản báo cáo ---------- */

function reportModel(col: Col, srv: Srv) {
  const sess = srv === 'utc' ? 0 : 7;
  const other = srv === 'utc' ? 7 : 0;
  const orders: Ord[] = [
    { id: 'A', total: 200000, min: 70, by: 'main' }, // 31/03 08:10 VN
    { id: 'B', total: 500000, min: 990, by: 'main' }, // 31/03 23:30 VN
    { id: 'C', total: 300000, min: 1080, by: 'main' }, // 01/04 01:00 VN
    srv === 'utc'
      ? { id: 'D', total: 400000, min: 2160, by: 'other' } // 01/04 19:00 VN, ghi bởi máy cũ đặt giờ VN
      : { id: 'D', total: 400000, min: 1430, by: 'other' }, // 01/04 06:50 VN, ghi bởi worker container UTC
  ];
  const wOff = (o: Ord) => (o.by === 'main' ? sess : other);
  const stored = (o: Ord) => (col === 'ts' ? fFull(o.min, wOff(o)) : `${fFull(o.min, sess)}${sess ? '+07' : '+00'}`);
  /** Giá trị lưu có khớp giờ VN thật không (với ts: giờ đồng hồ đã lưu; với tstz: luôn đúng thời điểm). */
  const storedOk = (o: Ord) => col === 'tstz' || wOff(o) === 7;
  const trueDay = (o: Ord) => fDay(o.min, 7);
  const naiveDay = (o: Ord) => (col === 'ts' ? fDay(o.min, wOff(o)) : fDay(o.min, sess));
  const fixDay = (o: Ord) => (col === 'tstz' ? fDay(o.min, 7) : srv === 'utc' ? fDay(o.min, wOff(o) + 7) : fDay(o.min, wOff(o)));
  const agg = (dayOf: (o: Ord) => string): QRow[] => {
    const m = new Map<string, number>();
    for (const o of orders) m.set(dayOf(o), (m.get(dayOf(o)) ?? 0) + o.total);
    const exp = new Map<string, number>();
    for (const o of orders) exp.set(trueDay(o), (exp.get(trueDay(o)) ?? 0) + o.total);
    return [...m.entries()]
      .sort((a, b) => (a[0].slice(3) + a[0].slice(0, 2) < b[0].slice(3) + b[0].slice(0, 2) ? -1 : 1))
      .map(([d, sum]) => ({ d, sum, ok: exp.get(d) === sum }));
  };
  const naiveRows = agg(naiveDay);
  const fixRows = agg(fixDay);
  const allOk = (rows: QRow[]) => rows.length === 2 && rows.every((r) => r.ok);
  return { sess, other, orders, wOff, stored, storedOk, trueDay, naiveDay, fixDay, naiveRows, fixRows, naiveOk: allOk(naiveRows), fixOk: allOk(fixRows) };
}

/* ---------- Kịch bản xem từ nước khác ---------- */

function abroadModel(col: Col, srv: Srv) {
  const sess = srv === 'utc' ? 0 : 7;
  const B = 990; // 31/03 23:30 VN = 16:30Z
  const db = col === 'ts' ? fFull(B, sess) : `${fFull(B, sess)}${sess ? '+07' : '+00'}`;
  const json = col === 'ts' ? `"${fIso(B, sess)}"` : `"${fIso(B, 0)}Z"`;
  /** Trình duyệt đọc chuỗi: không offset → hiểu là giờ địa phương của trình duyệt. Trả về thời điểm (phút) mà trình duyệt "tin". */
  const believed = (browserOff: number) => (col === 'ts' ? B + (sess - browserOff) * 60 : B);
  const vnMin = believed(7);
  const tkMin = believed(9);
  const emailMin = B; // email in theo múi giờ server
  return {
    B,
    sess,
    db,
    json,
    vn: fShort(vnMin, 7),
    vnOk: vnMin === B,
    vnMin,
    tokyo: fShort(tkMin, 9),
    tkOk: tkMin === B,
    tkMin,
    email: col === 'ts' ? fShort(B, sess) : fShort(emailMin, sess),
    emailOk: sess === 7,
  };
}

/* ---------- Kịch bản giờ mùa hè ---------- */

/** Offset New York (giờ) tại một thời điểm UTC (ms). DST 2026: 08/03 07:00Z → 01/11 06:00Z. */
function nyOff(ms: number) {
  return ms >= Date.UTC(2026, 2, 8, 7) && ms < Date.UTC(2026, 10, 1, 6) ? -4 : -5;
}
const DST_DAYS: [number, number][] = [
  [3, 6],
  [3, 7],
  [3, 8],
  [3, 9],
  [10, 31],
  [11, 1],
];
function dayRow(mo: number, d: number): DayRow {
  // ❌ +24h từ 14:00Z ngày 06/03: luôn 14:00Z
  const naive = Date.UTC(2026, mo - 1, d, 14);
  const nOff = nyOff(naive);
  // ✅ 09:00 giờ New York của ngày đó
  const fixGuess = Date.UTC(2026, mo - 1, d, 9 + 5);
  const fOff = nyOff(fixGuess - 3600000); // offset hiệu lực lúc 09:00 sáng (sau 02:00 chuyển giờ)
  const fix = Date.UTC(2026, mo - 1, d, 9 - fOff);
  const h = (ms: number, off: number) => {
    const t = new Date(ms + off * 3600000);
    return `${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}`;
  };
  return {
    date: `${pad(d)}/${pad(mo)}`,
    off: fOff,
    naiveUtc: `${h(naive, 0)}Z`,
    naiveNy: h(naive, nOff),
    naiveOk: h(naive, nOff) === '09:00',
    fixUtc: `${h(fix, 0)}Z`,
    fixNy: h(fix, nyOff(fix)),
  };
}

/* ---------------- Code ---------------- */

const APP: CodeFile['variants'] = {
  go: {
    file: 'orders.go',
    source: `// orders.go: pgx + time (time.Time luôn là một thời điểm, kèm Location để hiển thị)
func createOrder(ctx context.Context, total int64) error {
	_, err := db.Exec(ctx, \`INSERT INTO orders (total) VALUES ($1)\`, total) // created_at DEFAULT now() «insert»
	return err
}
type Order struct {
	ID        int64     \`json:"id"\`
	CreatedAt time.Time \`json:"created_at"\` // timestamptz → JSON "2026-03-31T16:30:00Z" «json»
}
func dailyRevenue(ctx context.Context, from, to time.Time) (pgx.Rows, error) {
	return db.Query(ctx, \`SELECT (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS d, sum(total) «report»
		FROM orders WHERE created_at >= $1 AND created_at < $2 GROUP BY 1 ORDER BY 1\`, from, to) «report»
}
// Lời nhắc lặp lại: lưu giờ địa phương + tên múi giờ IANA, tính lần chạy bằng tzdata
func nextRun(day time.Time, hh, mm int, tzName string) (time.Time, error) {
	loc, err := time.LoadLocation(tzName) // "America/New_York" «nextRun»
	if err != nil { return time.Time{}, err }
	t := time.Date(day.Year(), day.Month(), day.Day(), hh, mm, 0, 0, loc) // 09:00 giờ New York «nextRun»
	if t.Hour() != hh || t.Minute() != mm { return t, ErrNonexistentLocalTime } // 02:30 ngày 08/03 «gap»
	return t.UTC(), nil // 06/03 → 14:00Z (EST), 08/03 → 13:00Z (EDT) «nextRun»
}
// ❌ next = last.Add(24 * time.Hour): lệch 1 giờ qua ngày đổi giờ «naiveNext»
func display(t time.Time, userTZ string) string { «display»
	loc, _ := time.LoadLocation(userTZ) «display»
	return t.In(loc).Format("02/01/2006 15:04") // chỉ đổi múi giờ ở bước hiển thị «display»
}
`,
  },
  node: {
    file: 'orders.ts',
    source: `// orders.ts: pg + date-fns-tz (Date luôn là một thời điểm UTC bên trong)
import { fromZonedTime, formatInTimeZone } from "date-fns-tz";
async function createOrder(total: number) {
  await pool.query("INSERT INTO orders (total) VALUES ($1)", [total]); // created_at DEFAULT now() «insert»
}
app.get("/orders/:id", async (req, res) => {
  const { rows: [o] } = await pool.query("SELECT id, total, created_at FROM orders WHERE id = $1", [req.params.id]);
  res.json(o); // timestamptz → Date → "2026-03-31T16:30:00.000Z" «json»
});
async function dailyRevenue(from: Date, to: Date) {
  return pool.query(\`SELECT (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS d, sum(total) «report»
    FROM orders WHERE created_at >= $1 AND created_at < $2 GROUP BY 1 ORDER BY 1\`, [from, to]); «report»
}
// Lời nhắc lặp lại: giờ địa phương + múi giờ IANA → thời điểm UTC
function nextRun(day: string, hhmm: string, tz: string): Date { «nextRun»
  const t = fromZonedTime(\`\${day}T\${hhmm}:00\`, tz); // ("2026-03-08", "09:00", "America/New_York") → 13:00Z «nextRun»
  if (formatInTimeZone(t, tz, "HH:mm") !== hhmm) throw new Error("giờ không tồn tại"); // 02:30 ngày 08/03 «gap»
  return t; «nextRun»
}
// ❌ new Date(last.getTime() + 24 * 3600_000): lệch 1 giờ qua ngày đổi giờ «naiveNext»
const display = (d: Date, userTz: string) => «display»
  formatInTimeZone(d, userTz, "dd/MM/yyyy HH:mm"); // chỉ đổi múi giờ ở bước hiển thị «display»
`,
  },
  java: {
    file: 'OrderService.java',
    source: `// OrderService.java: Spring Boot + JdbcTemplate + java.time
// timestamptz ↔ Instant/OffsetDateTime; timestamp ↔ LocalDateTime (không có múi giờ)
public void createOrder(long total) {
    jdbc.update("INSERT INTO orders (total) VALUES (?)", total); // created_at DEFAULT now() «insert»
}
public record OrderDto(long id, long total, Instant createdAt) {} // Jackson → "2026-03-31T16:30:00Z" «json»
public List<Map<String, Object>> dailyRevenue(Instant from, Instant to) {
    return jdbc.queryForList(""" «report»
        SELECT (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS d, sum(total) AS revenue «report»
        FROM orders WHERE created_at >= ? AND created_at < ? GROUP BY 1 ORDER BY 1""", «report»
        from.atOffset(ZoneOffset.UTC), to.atOffset(ZoneOffset.UTC)); «report»
}
// Lời nhắc lặp lại: giờ địa phương + ZoneId → Instant
public Instant nextRun(LocalDate day, LocalTime at, String tz) { «nextRun»
    ZonedDateTime z = ZonedDateTime.of(day, at, ZoneId.of(tz)); // 09:00 America/New_York «nextRun»
    // giờ không tồn tại (02:30 ngày 08/03) → dời thành 03:30; giờ lặp → chọn offset sớm hơn «gap»
    return z.toInstant(); // 06/03 → 14:00Z, 08/03 → 13:00Z «nextRun»
}
// ❌ last.plus(Duration.ofHours(24)): lệch 1 giờ qua ngày đổi giờ «naiveNext»
public String display(Instant t, String userTz) { «display»
    return DateTimeFormatter.ofPattern("dd/MM/yyyy HH:mm").withZone(ZoneId.of(userTz)).format(t); «display»
}
`,
  },
  csharp: {
    file: 'OrderService.cs',
    source: `// OrderService.cs: Npgsql 6+ / EF Core: timestamptz ↔ DateTime (Kind = Utc) hoặc DateTimeOffset
public Task CreateOrder(long total) =>
    db.Database.ExecuteSqlAsync($"INSERT INTO orders (total) VALUES ({total})"); // created_at DEFAULT now() «insert»
public record OrderDto(long Id, long Total, DateTimeOffset CreatedAt); // → "2026-03-31T16:30:00+00:00" «json»
public Task<List<DailyRow>> DailyRevenue(DateTime fromUtc, DateTime toUtc) => db.Database.SqlQuery<DailyRow>($""" «report»
    SELECT (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS "Day", sum(total) AS "Revenue" «report»
    FROM orders WHERE created_at >= {fromUtc} AND created_at < {toUtc} GROUP BY 1 ORDER BY 1 «report»
    """).ToListAsync(); «report»
// Lời nhắc lặp lại: giờ địa phương + múi giờ IANA → UTC (.NET 6+ hiểu tên IANA trên mọi OS)
public static DateTime NextRun(DateOnly day, TimeOnly at, string tz) { «nextRun»
    var zone = TimeZoneInfo.FindSystemTimeZoneById(tz); // "America/New_York" «nextRun»
    var local = day.ToDateTime(at); // Kind = Unspecified: chỉ là giờ đồng hồ «nextRun»
    if (zone.IsInvalidTime(local)) throw new ArgumentException("giờ không tồn tại"); // 02:30 ngày 08/03 «gap»
    return TimeZoneInfo.ConvertTimeToUtc(local, zone); // 06/03 → 14:00Z, 08/03 → 13:00Z «nextRun»
}
// ❌ last.AddHours(24): lệch 1 giờ qua ngày đổi giờ «naiveNext»
public static string Display(DateTimeOffset t, string userTz) => «display»
    TimeZoneInfo.ConvertTime(t, TimeZoneInfo.FindSystemTimeZoneById(userTz)).ToString("dd/MM/yyyy HH:mm"); «display»
`,
  },
  rust: {
    file: 'orders.rs',
    source: `// orders.rs: sqlx + chrono + chrono-tz
// timestamptz ↔ DateTime<Utc>; timestamp ↔ NaiveDateTime (không có múi giờ)
async fn create_order(db: &PgPool, total: i64) -> sqlx::Result<()> {
    sqlx::query("INSERT INTO orders (total) VALUES ($1)").bind(total).execute(db).await?; // created_at DEFAULT now() «insert»
    Ok(())
}
#[derive(Serialize, sqlx::FromRow)]
struct Order { id: i64, total: i64, created_at: DateTime<Utc> } // serde → "2026-03-31T16:30:00Z" «json»
async fn daily_revenue(db: &PgPool, from: DateTime<Utc>, to: DateTime<Utc>) -> sqlx::Result<Vec<(NaiveDate, i64)>> {
    sqlx::query_as("SELECT (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, sum(total)::bigint \\ «report»
        FROM orders WHERE created_at >= $1 AND created_at < $2 GROUP BY 1 ORDER BY 1") «report»
        .bind(from).bind(to).fetch_all(db).await «report»
}
// Lời nhắc lặp lại: giờ địa phương + múi giờ IANA → UTC
fn next_run(day: NaiveDate, at: NaiveTime, tz: Tz) -> Option<DateTime<Utc>> { «nextRun»
    match tz.from_local_datetime(&day.and_time(at)) { // 09:00 America/New_York «nextRun»
        LocalResult::Single(t) => Some(t.with_timezone(&Utc)), // 06/03 → 14:00Z, 08/03 → 13:00Z «nextRun»
        LocalResult::Ambiguous(first, _second) => Some(first.with_timezone(&Utc)), // giờ lặp: chọn lần đầu «gap»
        LocalResult::None => None, // giờ không tồn tại (02:30 ngày 08/03): tự chọn chính sách «gap»
    }
}
// ❌ last + TimeDelta::hours(24): lệch 1 giờ qua ngày đổi giờ «naiveNext»
fn display(t: DateTime<Utc>, user_tz: Tz) -> String { «display»
    t.with_timezone(&user_tz).format("%d/%m/%Y %H:%M").to_string() // chỉ đổi múi giờ ở bước hiển thị «display»
}
`,
  },
};

const SQL = `-- Hai cách khai báo cột thời gian
CREATE TABLE orders (
  id         bigserial   PRIMARY KEY,
  total      bigint      NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()    -- ✅ một thời điểm tuyệt đối
  -- created_at timestamp NOT NULL DEFAULT now()   -- ❌ giờ đồng hồ, không rõ của múi nào
);
SHOW TimeZone;                     -- múi giờ của phiên: 'UTC' hay 'Asia/Ho_Chi_Minh'
SET TIME ZONE 'Asia/Ho_Chi_Minh';  -- chỉ đổi cách HIỂN THỊ timestamptz trong phiên này

-- ❌ Báo cáo theo ngày: date() cắt theo giờ đã lưu (timestamp) hoặc theo múi của phiên (timestamptz)
SELECT date(created_at) AS d, sum(total) FROM orders GROUP BY 1 ORDER BY 1;

-- ✅ Cắt ngày theo giờ Việt Nam, không phụ thuộc phiên; lọc bằng khoảng thời điểm để dùng index
SELECT (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS d, sum(total)
  FROM orders
 WHERE created_at >= '2026-03-31 00:00+07' AND created_at < '2026-04-02 00:00+07'
 GROUP BY 1 ORDER BY 1;

-- Lời nhắc lặp lại: lưu giờ địa phương + tên múi giờ IANA
CREATE TABLE reminders (
  id          bigserial   PRIMARY KEY,
  local_time  time        NOT NULL,            -- 09:00
  tz          text        NOT NULL,            -- 'America/New_York', không lưu '-05:00'
  next_run_at timestamptz NOT NULL             -- tính lại sau mỗi lần chạy
);
SELECT (date '2026-03-08' + time '09:00') AT TIME ZONE 'America/New_York';  -- 13:00 UTC
SELECT timestamp '2026-03-08 02:30' AT TIME ZONE 'America/New_York';      -- không tồn tại → 07:30 UTC
SELECT timestamp '2026-11-01 01:30' AT TIME ZONE 'America/New_York';      -- lặp hai lần → 06:30 UTC (EST)

-- Ngày sinh, ngày hết hạn: chỉ là một ngày, không phải thời điểm
ALTER TABLE users ADD COLUMN birth_date date;

-- Đổi cột cũ sang timestamptz: phải BIẾT dữ liệu cũ đang là giờ của múi nào
ALTER TABLE orders ALTER COLUMN created_at TYPE timestamptz
  USING created_at AT TIME ZONE 'UTC';
`;

/* ---------------- build ---------------- */

function build(inputs: Record<string, unknown>) {
  const { col, srv, scn } = parse(inputs);
  const r = recorder<S>({
    focus: null,
    verdict: null,
    orders: [],
    showFix: false,
    query: null,
    pipe: {},
    pipeOk: {},
    ghosts: [],
    days: [],
    store: [],
    edge: 'none',
  });
  if (scn === 'report') buildReport(r, col, srv);
  else if (scn === 'abroad') buildAbroad(r, col, srv);
  else buildDst(r, col, srv);
  return r.frames;
}

type Rec = ReturnType<typeof recorder<S>>;

function intro(col: Col, srv: Srv): ReactNode {
  return (
    <p className="muted">
      Thiết lập đang chọn: cột <code>{COL_NAME[col]}</code>, server và phiên database ở múi <code>{SRV_NAME[srv]}</code>.
    </p>
  );
}

function buildReport(r: Rec, col: Col, srv: Srv) {
  const m = reportModel(col, srv);
  const ts = col === 'ts';
  const D = m.orders[3];
  const otherName = srv === 'utc' ? 'máy chủ cũ đặt TZ=Asia/Ho_Chi_Minh' : 'worker mới chạy trong container (mặc định UTC)';
  const rowsTxt = (rows: QRow[]) => rows.map((x) => `${x.d}: ${vnd(x.sum)}`).join(' · ');

  r.step({
    title: 'Bài toán: doanh thu theo ngày, giờ Việt Nam',
    note: (
      <>
        <p>
          Một shop ở Việt Nam cần báo cáo doanh thu <b>theo ngày</b>, ngày tính theo giờ Việt Nam. Trong hai ngày 31/03 và 01/04 có 4 đơn:
          A (08:10 ngày 31/03), B (<b>23:30 ngày 31/03</b>), C (01:00 ngày 01/04), D ({fShort(D.min, 7)}). Kết quả đúng:{' '}
          <b>31/03: 700.000 · 01/04: 700.000</b>.
        </p>
        {intro(col, srv)}
      </>
    ),
    code: 'sql:2-7',
    log: log.app('kỳ vọng: 31/03 = 700000, 01/04 = 700000'),
  });
  r.step(
    {
      title: 'Một thời điểm, nhiều cách ghi giờ',
      note: (
        <>
          <p>
            Đơn B được đặt đúng một <b>thời điểm</b>. Ở Việt Nam (UTC+7) đồng hồ chỉ 23:30 ngày 31/03; cùng lúc đó ở Greenwich là 16:30 (UTC).
            Viết đầy đủ: <code>2026-03-31T23:30+07:00</code> = <code>2026-03-31T16:30Z</code>.
          </p>
          <p>
            Hai dải trên hình là hai cách đọc cùng một trục thời gian. Nhìn đường ranh giới ngày: B nằm trước nửa đêm theo giờ VN nhưng C đã
            sang 01/04 theo giờ VN, trong khi theo UTC cả hai vẫn là ngày 31/03.
          </p>
        </>
      ),
      log: log.app('B: 2026-03-31T23:30+07:00 = 2026-03-31T16:30Z'),
    },
    (s) => {
      s.focus = 'axis';
    },
  );
  r.step(
    {
      title: ts ? 'Cột TIMESTAMP: chỉ là giờ đồng hồ' : 'Cột TIMESTAMPTZ: một thời điểm tuyệt đối',
      note: ts ? (
        <>
          <p>
            <code>timestamp</code> (đầy đủ: <code>timestamp without time zone</code>) lưu một <b>giờ đồng hồ</b> như "2026-03-31 23:30", không
            kèm múi giờ. Giống tờ giấy ghi "23:30" mà không nói là giờ ở đâu: ai đọc sẽ tự hiểu theo múi của mình.
          </p>
          <p>PostgreSQL không đổi gì khi lưu hay đọc kiểu này. Ý nghĩa của con số nằm trong đầu người ghi.</p>
        </>
      ) : (
        <>
          <p>
            <code>timestamptz</code> (<code>timestamp with time zone</code>) lưu một <b>thời điểm</b>. Bên trong PostgreSQL đổi mọi giá trị về
            UTC (8 byte, số micro giây). Tên gây hiểu nhầm: nó <b>không</b> lưu tên múi giờ hay offset nào cả.
          </p>
          <p>Khi ghi, giá trị có offset được đổi về UTC; khi đọc, nó được hiển thị theo múi giờ của phiên (<code>TimeZone</code>).</p>
        </>
      ),
      code: 'sql:5-6',
    },
    (s) => {
      s.focus = 'table';
    },
  );
  r.step({
    title: `Múi giờ của phiên: ${SRV_NAME[srv]}`,
    note: (
      <>
        <p>
          <code>SHOW TimeZone</code> trả <code>{SRV_NAME[srv]}</code>. Giá trị mặc định lấy từ <code>postgresql.conf</code> (initdb đặt theo múi
          giờ của máy lúc cài), và driver có thể ghi đè khi kết nối: pgjdbc gửi múi giờ của JVM, nhiều ORM đặt theo máy chạy app.
          {srv === 'utc' ? ' Image Docker chính thức của postgres và hầu hết container mặc định là UTC.' : ' Máy chủ cài ở Việt Nam thường mang múi này.'}
        </p>
        <p>
          Múi giờ của phiên quyết định <code>now()</code> được viết ra thành giờ nào{ts ? ' khi ghi vào cột timestamp' : ' khi hiển thị'}, và
          cách <code>date()</code> cắt ngày.
        </p>
      </>
    ),
    code: 'sql:8-9',
    log: log.os(`SHOW TimeZone → ${SRV_NAME[srv]}`),
  });

  const ins = (o: Ord, idx: number) => {
    const isOther = o.by === 'other';
    r.step(
      {
        title: isOther ? `Đơn D đến từ ${srv === 'utc' ? 'một máy chủ cũ' : 'một worker khác'}` : `Đơn ${o.id}: ${fShort(o.min, 7)} giờ VN`,
        note: isOther ? (
          <>
            <p>
              Đơn D (đặt lúc {fShort(o.min, 7)} giờ VN = {fShort(o.min, 0)} UTC) được ghi bởi {otherName}. Phiên của nó có{' '}
              <code>TimeZone = {SRV_NAME[srv === 'utc' ? 'hcm' : 'utc']}</code>.
            </p>
            {ts ? (
              <p>
                Cột timestamp nhận <code>{m.stored(o)}</code>: giờ đồng hồ theo múi <b>khác</b> với ba đơn trước. Bảng giờ đây chứa lẫn hai loại
                giá trị, và không có cột nào cho biết hàng nào thuộc loại nào. <b>Dữ liệu lẫn lộn</b> kiểu này không sửa tự động được.
              </p>
            ) : (
              <p>
                Cột timestamptz nhận đúng thời điểm, đổi về UTC bên trong. Phiên ở múi nào chỉ ảnh hưởng cách <b>hiển thị</b>, không ảnh hưởng
                thứ được lưu. Bốn hàng vẫn đồng nhất.
              </p>
            )}
          </>
        ) : idx === 0 ? (
          <>
            <p>
              App chạy <code>INSERT INTO orders (total) VALUES (200000)</code>, để <code>created_at DEFAULT now()</code>. <code>now()</code> trả
              về một thời điểm (thời điểm bắt đầu transaction), {fShort(o.min, 0)} UTC.
            </p>
            <p>
              {ts ? (
                <>
                  Ghi vào cột timestamp, PostgreSQL phải đổi thời điểm thành giờ đồng hồ, và dùng múi của phiên ({SRV_NAME[srv]}): lưu{' '}
                  <code>{m.stored(o)}</code>.
                </>
              ) : (
                <>
                  Cột timestamptz lưu thời điểm. Phiên đang ở {SRV_NAME[srv]} nên psql hiển thị <code>{m.stored(o)}</code>.
                </>
              )}
            </p>
          </>
        ) : o.id === 'B' ? (
          <p>
            Đơn B lúc 23:30 ngày 31/03 giờ VN. {ts ? 'Cột lưu' : 'Hiển thị trong phiên này:'} <code>{m.stored(o)}</code>.{' '}
            {ts && srv === 'utc'
              ? 'Ai đọc con số này mà nghĩ là giờ VN sẽ thấy đơn đặt lúc 16:30 chiều.'
              : ts
                ? 'Khớp giờ VN, nhưng chỉ vì app và database cùng tình cờ chạy ở múi giờ VN.'
                : 'Dù hiển thị thế nào, đây vẫn là cùng một thời điểm.'}
          </p>
        ) : (
          <p>
            Đơn C lúc 01:00 ngày 01/04 giờ VN, tức 18:00 ngày 31/03 UTC. {ts ? 'Cột lưu' : 'Hiển thị:'} <code>{m.stored(o)}</code>
            {srv === 'utc' ? ': theo UTC, đơn này vẫn thuộc ngày 31/03.' : '.'}
          </p>
        ),
        code: 'app:@insert',
        log: isOther && ts ? log.warn(`D (${otherName.split(' ')[0]}): ${m.stored(o)}`) : log.app(`INSERT ${o.id} → created_at = ${m.stored(o)}`),
      },
      (s) => {
        s.orders.push(o.id);
        s.focus = o.id;
      },
    );
  };
  m.orders.forEach(ins);

  r.step(
    {
      title: 'Nhìn lại bảng: cột này thật sự chứa gì?',
      note: ts ? (
        <>
          <p>
            Cột <b>Giá trị lưu</b> so với <b>Giờ VN thật</b>:{' '}
            {m.orders.filter((o) => !m.storedOk(o)).length === 0
              ? 'khớp hết'
              : `lệch ở đơn ${m.orders
                  .filter((o) => !m.storedOk(o))
                  .map((o) => o.id)
                  .join(', ')}`}
            . Muốn biết giờ thật của một hàng, phải biết <b>ai</b> đã ghi nó và máy đó đặt múi giờ gì lúc ghi. Thông tin này không nằm trong
            database.
          </p>
          <p className="muted">Đổi server, đổi image Docker, thêm một worker: ý nghĩa của dữ liệu mới thay đổi mà không ai nhận ra.</p>
        </>
      ) : (
        <>
          <p>
            Bốn hàng đều là thời điểm tuyệt đối, hiển thị theo phiên {SRV_NAME[srv]}. Chạy <code>SET TIME ZONE 'Asia/Tokyo'</code> rồi SELECT lại,
            mọi giá trị đổi cách hiển thị (+09) nhưng vẫn là cùng các thời điểm đó.
          </p>
        </>
      ),
      log: ts ? log.warn('timestamp: không biết hàng nào là giờ múi nào') : log.ok('timestamptz: 4 thời điểm, hiển thị theo phiên'),
    },
    (s) => {
      s.focus = 'table';
    },
  );

  r.step(
    {
      title: 'Báo cáo ngây thơ: GROUP BY date(created_at)',
      note: (
        <>
          <p>
            Câu quen tay nhất: <code>SELECT date(created_at), sum(total) … GROUP BY 1</code>.{' '}
            {ts
              ? 'Với cột timestamp, date() cắt ngày theo đúng con số đã lưu, bất kể nó là giờ của múi nào.'
              : `Với cột timestamptz, date() phải đổi thời điểm thành ngày, và dùng múi của phiên (${SRV_NAME[srv]}).`}
          </p>
          <p>
            Kết quả: <b>{rowsTxt(m.naiveRows)}</b>.
          </p>
        </>
      ),
      code: 'sql:11-12',
      log: (m.naiveOk ? log.ok : log.warn)(`date(created_at): ${rowsTxt(m.naiveRows)}`),
    },
    (s) => {
      s.focus = 'query';
      s.query = { title: 'date(created_at)', sql: 'SELECT date(created_at), sum(total)\n  FROM orders GROUP BY 1;', rows: m.naiveRows };
    },
  );
  const wrongNaive = m.orders.filter((o) => m.naiveDay(o) !== m.trueDay(o));
  r.step(
    {
      title: m.naiveOk ? 'Khớp kỳ vọng, nhưng vì may' : 'Sai ngày: doanh thu bị dồn sang ngày khác',
      note: m.naiveOk ? (
        <>
          <p>
            Lần này đúng, vì phiên đang ở múi giờ VN nên date() cắt ngày theo giờ VN. Nhưng câu SQL không hề nói "giờ VN": chạy cùng câu đó từ
            Metabase, từ psql trong container UTC, hay từ job ETL đặt <code>TimeZone=UTC</code>, kết quả sẽ khác.
          </p>
          <p className="muted">Báo cáo mà kết quả phụ thuộc vào máy chạy truy vấn là một quả bom hẹn giờ.</p>
        </>
      ) : (
        <>
          <p>
            Đơn {wrongNaive.map((o) => o.id).join(', ')} bị tính vào ngày {wrongNaive.map((o) => m.naiveDay(o)).join(', ')} trong khi theo
            giờ VN {wrongNaive.length > 1 ? 'chúng' : 'nó'} thuộc ngày {wrongNaive.map((o) => m.trueDay(o)).join(', ')}. Tổng hai ngày vẫn
            1.400.000 nên đối soát tổng không phát hiện được.
          </p>
          <p>
            Hậu quả thật: KPI ngày sai, hoa hồng theo ngày sai, đối soát với cổng thanh toán (chốt theo giờ VN) lệch đúng những đơn đặt khuya.
          </p>
        </>
      ),
      log: m.naiveOk ? log.warn('đúng nhờ TimeZone của phiên') : log.warn(`lệch ngày: ${wrongNaive.map((o) => o.id).join(', ')}`),
    },
    (s) => {
      s.verdict = m.naiveOk ? { text: 'Đúng nhờ múi giờ của phiên', tone: 'dns' } : { text: 'Sai ngày', tone: 'danger' };
    },
  );
  r.step({
    title: 'Vì sao lệch',
    note: ts ? (
      <p>
        "Ngày" là khái niệm địa phương: 31/03 giờ VN là khoảng từ 17:00 UTC ngày 30/03 tới 17:00 UTC ngày 31/03. Cột timestamp không biết
        điều đó; nó chỉ có con số. {srv === 'utc'
          ? 'App ghi giờ UTC nên mọi đơn từ 00:00 tới 07:00 sáng giờ VN rơi vào ngày hôm trước.'
          : 'App ghi giờ VN nên ba đơn của app đúng, nhưng đơn D do worker UTC ghi rơi vào ngày hôm trước.'}
      </p>
    ) : (
      <p>
        Dữ liệu đúng, câu truy vấn sai: <code>date(timestamptz)</code> cắt theo múi của <b>phiên</b>, không theo múi của <b>nghiệp vụ</b>.{' '}
        {srv === 'utc'
          ? 'Phiên UTC nên ngày 31/03 kéo dài tới 07:00 sáng 01/04 giờ VN.'
          : 'Phiên đang là giờ VN nên trùng hợp đúng.'}
      </p>
    ),
  });

  r.step(
    {
      title: ts ? 'Thử vá câu truy vấn' : 'Câu đúng: AT TIME ZONE múi của nghiệp vụ',
      note: ts ? (
        <>
          <p>
            {srv === 'utc' ? (
              <>
                Biết app ghi giờ UTC, ta "vá" bằng cách đổi hai lần:{' '}
                <code>(created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Ho_Chi_Minh'</code>: hiểu con số là giờ UTC, rồi đổi sang giờ VN.
              </>
            ) : (
              <>Biết app ghi giờ VN, ta giữ nguyên <code>date(created_at)</code>. Không có câu nào khác để vá.</>
            )}
          </p>
          <p>
            Kết quả: <b>{rowsTxt(m.fixRows)}</b>. Đơn D vẫn sai vì nó được ghi theo múi khác: một câu truy vấn không thể đoán từng hàng được
            ghi theo múi nào.
          </p>
        </>
      ) : (
        <>
          <p>
            <code>created_at AT TIME ZONE 'Asia/Ho_Chi_Minh'</code> đổi thời điểm thành giờ đồng hồ VN, rồi mới lấy ngày. Câu này cho cùng
            một kết quả dù chạy từ phiên nào.
          </p>
          <p>
            Kết quả: <b>{rowsTxt(m.fixRows)}</b>.
          </p>
        </>
      ),
      code: ts ? 'sql:11-12' : 'app:@report',
      log: (m.fixOk ? log.ok : log.warn)(`${ts ? 'vá' : 'AT TIME ZONE'}: ${rowsTxt(m.fixRows)}`),
    },
    (s) => {
      s.showFix = true;
      s.query = {
        title: ts ? (srv === 'utc' ? 'vá: coi như giờ UTC rồi đổi' : 'vá: giữ date()') : "AT TIME ZONE 'Asia/Ho_Chi_Minh'",
        sql: ts
          ? srv === 'utc'
            ? "SELECT ((created_at AT TIME ZONE 'UTC')\n  AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, …"
            : 'SELECT date(created_at), sum(total)\n  FROM orders GROUP BY 1;'
          : "SELECT (created_at AT TIME ZONE\n  'Asia/Ho_Chi_Minh')::date, sum(total) …",
        rows: m.fixRows,
      };
      s.verdict = m.fixOk ? { text: 'Đúng ở mọi phiên', tone: 'ok' } : { text: 'Vẫn sai: dữ liệu đã lẫn lộn', tone: 'danger' };
    },
  );
  r.step({
    title: ts ? 'Timestamp: lỗi nằm ở dữ liệu, không ở câu SQL' : 'Timestamptz: lỗi chỉ nằm ở câu SQL',
    note: ts ? (
      <p>
        Với timestamp, mỗi hàng chỉ đúng nếu mọi tiến trình ghi đều đặt cùng một múi giờ, mãi mãi. Chỉ cần một container, một job, một máy dev
        khác múi là dữ liệu hỏng âm thầm. Đổi Kiểu cột sang <code>TIMESTAMPTZ</code> để thấy cùng 4 đơn cho kết quả ổn định.
      </p>
    ) : (
      <p>
        Với timestamptz, mọi hàng là thời điểm đúng bất kể ai ghi. Câu SQL sai thì sửa câu SQL là xong, dữ liệu cũ không cần động tới. Đó là lý
        do mặc định nên chọn timestamptz cho mọi "thời điểm đã xảy ra": created_at, paid_at, logged_at.
      </p>
    ),
  });
  r.step({
    title: 'Lọc theo ngày mà vẫn dùng được index',
    note: (
      <>
        <p>
          Đừng viết <code>WHERE (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = '2026-03-31'</code>: bọc cột trong hàm làm index trên{' '}
          <code>created_at</code> vô dụng, PostgreSQL phải quét cả bảng.
        </p>
        <p>
          Hãy đổi biên ngày thành hai thời điểm và lọc theo khoảng: <code>created_at &gt;= '2026-03-31 00:00+07' AND created_at &lt; '2026-04-01
          00:00+07'</code>. Dùng <code>&lt;</code> cho biên trên, không dùng <code>BETWEEN … 23:59:59</code>.
        </p>
      </>
    ),
    code: 'sql:14-18',
  });
  r.step({
    title: 'Múi giờ của nghiệp vụ là một cấu hình',
    note: (
      <p>
        "Ngày" của shop VN là ngày giờ VN; marketplace nhiều nước thì mỗi shop có múi riêng (lưu tên IANA trong bảng shops). Múi giờ của
        nghiệp vụ phải được viết rõ trong truy vấn hoặc cấu hình app, không được ngầm lấy từ múi của server. PostgreSQL 12+ còn có{' '}
        <code>date_trunc('day', created_at, 'Asia/Ho_Chi_Minh')</code> trả thẳng về timestamptz.
      </p>
    ),
    code: 'app:@report',
  });
  r.step({
    title: 'Đổi cột cũ sang timestamptz',
    note: (
      <>
        <p>
          <code>ALTER … TYPE timestamptz USING created_at AT TIME ZONE 'UTC'</code> nói với PostgreSQL "các con số cũ là giờ UTC". Nếu thực tế
          chúng là giờ VN thì phải ghi <code>'Asia/Ho_Chi_Minh'</code>. Chọn sai là lệch 7 tiếng toàn bộ lịch sử.
        </p>
        <p className="muted">
          Dữ liệu lẫn lộn (như đơn D) phải tách bằng thông tin khác: thời gian deploy, cột nguồn ghi, log. ALTER trên bảng lớn còn viết lại toàn
          bảng và khoá nó, xem <a href="#/lesson/zero-downtime-migration">Migration không downtime</a>.
        </p>
      </>
    ),
    code: 'sql:34-36',
  });
  r.step({
    title: 'Nên đặt server ở múi nào?',
    note: (
      <p>
        Thông lệ: máy chủ, container và database đặt <b>UTC</b>; log ghi giờ UTC kèm "Z" để ghép log nhiều máy. Nhưng đây chỉ là lớp an toàn:
        code đúng phải cho cùng kết quả dù server ở múi nào, nghĩa là dùng timestamptz và ghi rõ múi giờ nghiệp vụ trong truy vấn.
      </p>
    ),
  });
  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Lưu thời điểm bằng <code>timestamptz</code>; chỉ đổi sang giờ địa phương khi cắt ngày hoặc hiển thị, bằng{' '}
          <code>AT TIME ZONE '&lt;múi nghiệp vụ&gt;'</code>. Lọc bằng khoảng thời điểm có offset để dùng index.
        </p>
        <p>
          Thử đổi <b>Kiểu cột</b> và <b>Múi giờ server</b>: với timestamp, kết quả đổi theo máy; với timestamptz, câu đúng luôn đúng. Rồi thử
          kịch bản <i>Nhắc lịch qua giờ mùa hè</i> và <i>Xem từ nước khác</i>.
        </p>
      </>
    ),
  });
}

function buildAbroad(r: Rec, col: Col, srv: Srv) {
  const a = abroadModel(col, srv);
  const ts = col === 'ts';
  r.step({
    title: 'Bài toán: một đơn, nhiều người xem ở nhiều nơi',
    note: (
      <>
        <p>
          Đơn B được đặt lúc <b>23:30 ngày 31/03 giờ VN</b> (16:30 UTC). Ba nơi sẽ hiển thị thời điểm này: trang quản trị của nhân viên ở Việt
          Nam, nhân viên chăm sóc khách hàng ở <b>Tokyo</b> (UTC+9, giờ đúng là 01:30 ngày 01/04), và email xác nhận server gửi cho khách.
        </p>
        {intro(col, srv)}
      </>
    ),
    code: 'sql:2-7',
    log: log.app('B: 2026-03-31T16:30Z'),
  });
  r.step(
    {
      title: `Lưu vào database: ${a.db}`,
      note: ts ? (
        <p>
          <code>now()</code> được ghi vào cột timestamp theo múi của phiên ({SRV_NAME[srv]}): lưu giờ đồng hồ <code>{a.db}</code>, không kèm
          múi giờ. Từ đây trở đi, thông tin "đây là giờ {srv === 'utc' ? 'UTC' : 'VN'}" chỉ còn trong đầu người viết code.
        </p>
      ) : (
        <p>
          Cột timestamptz lưu thời điểm (UTC bên trong). Phiên {SRV_NAME[srv]} hiển thị nó là <code>{a.db}</code>; cả hai cách hiển thị đều chỉ
          cùng một thời điểm.
        </p>
      ),
      code: 'app:@insert',
      log: log.app(`INSERT B → ${a.db}`),
    },
    (s) => {
      s.pipe.db = a.db;
      s.pipeOk.db = true;
      s.focus = 'db';
    },
  );
  r.step(
    {
      title: 'API đọc hàng: driver trả kiểu gì?',
      note: ts ? (
        <>
          <p>
            Cột timestamp được map sang kiểu "không múi giờ": <code>LocalDateTime</code> (Java), <code>NaiveDateTime</code> (Rust),{' '}
            <code>DateTime</code> Kind=Unspecified (C#). Ngôn ngữ nào không có kiểu đó thì phải đoán: <b>pgx</b> (Go) gắn nhãn UTC cho con số,{' '}
            <b>node-postgres</b> hiểu nó là giờ địa phương của tiến trình Node.
          </p>
          <p className="muted">Cùng một hàng, đọc bằng hai ngôn ngữ có thể ra hai thời điểm khác nhau.</p>
        </>
      ) : (
        <p>
          Cột timestamptz được map sang kiểu "thời điểm": <code>Instant</code>/<code>OffsetDateTime</code> (Java), <code>DateTime&lt;Utc&gt;</code>{' '}
          (Rust), <code>DateTime</code> Kind=Utc hoặc <code>DateTimeOffset</code> (C#), <code>time.Time</code> (Go), <code>Date</code> (Node). Không
          ngôn ngữ nào phải đoán.
        </p>
      ),
      code: 'app:@json',
    },
    (s) => {
      s.focus = 'api';
    },
  );
  r.step(
    {
      title: `JSON trả về: ${a.json}`,
      note: ts ? (
        <p>
          Serializer viết giờ đồng hồ theo ISO-8601 nhưng <b>không có offset</b>: <code>{a.json}</code>. Chuỗi này hợp lệ, nhưng mơ hồ: mỗi
          client sẽ tự hiểu theo múi giờ của mình.
        </p>
      ) : (
        <p>
          Thời điểm được viết theo RFC 3339 có offset: <code>{a.json}</code> ("Z" = UTC). C# viết <code>+00:00</code>, có thư viện viết{' '}
          <code>+07:00</code>: khác chữ nhưng cùng một thời điểm. Client nào đọc cũng ra đúng thời điểm.
        </p>
      ),
      code: 'app:@json',
      log: log.net(`GET /orders/B → created_at: ${a.json}`),
    },
    (s) => {
      s.pipe.json = a.json;
      s.pipeOk.json = !ts;
    },
  );
  r.step(
    {
      title: `Trình duyệt ở Việt Nam hiển thị ${a.vn}`,
      note: ts ? (
        <p>
          Theo đặc tả JavaScript, <code>new Date("2026-03-31T…")</code> có giờ mà không có offset được hiểu là <b>giờ địa phương</b> của trình
          duyệt. Máy ở VN hiểu con số là giờ VN, hiện <b>{a.vn}</b>
          {a.vnOk ? ': đúng, nhưng chỉ vì server cũng đặt giờ VN.' : `: sai ${7 - a.sess} tiếng so với 23:30 thật.`}
        </p>
      ) : (
        <p>
          <code>new Date("…Z")</code> ra đúng thời điểm, rồi <code>toLocaleString</code> / <code>Intl.DateTimeFormat</code> đổi sang múi của
          trình duyệt: <b>{a.vn}</b>. Đúng.
        </p>
      ),
      code: 'app:@display',
      log: (a.vnOk ? log.ok : log.warn)(`trình duyệt VN: ${a.vn}`),
    },
    (s) => {
      s.pipe.vn = a.vn;
      s.pipeOk.vn = a.vnOk;
      s.focus = 'vn';
      if (!a.vnOk) s.ghosts.push({ row: 'vn', min: a.vnMin });
    },
  );
  r.step(
    {
      title: `Nhân viên ở Tokyo thấy ${a.tokyo}`,
      note: ts ? (
        <p>
          Trình duyệt ở Tokyo hiểu cùng chuỗi đó là giờ Tokyo: hiện <b>{a.tokyo}</b>, trong khi thật ra ở Tokyo lúc đó là{' '}
          <b>01:30 ngày 01/04</b>. Sai {9 - a.sess} tiếng, và sai cả ngày. Khách gọi hỏi "đơn đêm qua của tôi", nhân viên tìm
          trong ngày 31/03 theo giờ Tokyo và không thấy.
        </p>
      ) : (
        <p>
          Cùng chuỗi có "Z", trình duyệt ở Tokyo hiện <b>{a.tokyo}</b>: đúng giờ Tokyo của thời điểm đó, dù đã sang ngày 01/04. Mỗi người thấy
          giờ của mình, tất cả chỉ cùng một thời điểm.
        </p>
      ),
      code: 'app:@display',
      log: (a.tkOk ? log.ok : log.warn)(`trình duyệt Tokyo: ${a.tokyo}`),
    },
    (s) => {
      s.pipe.tokyo = a.tokyo;
      s.pipeOk.tokyo = a.tkOk;
      s.focus = 'tokyo';
      if (!a.tkOk) s.ghosts.push({ row: 'tokyo', min: a.tkMin });
    },
  );
  r.step(
    {
      title: `Email xác nhận ghi: ${a.email}`,
      note: (
        <>
          <p>
            Email do <b>server</b> tạo, và code định dạng thời gian bằng múi mặc định của máy ({SRV_NAME[srv]}): khách ở Việt Nam đọc{' '}
            <b>{a.email}</b>.
            {a.emailOk ? ' Đúng, vì server đặt giờ VN.' : ' Sai 7 tiếng.'}
          </p>
          {!ts && !a.emailOk && (
            <p>
              Để ý: dù đã dùng timestamptz, email vẫn sai. Lưu đúng chưa đủ, <b>hiển thị</b> cũng phải dùng múi của người đọc, không phải múi của
              server.
            </p>
          )}
        </>
      ),
      code: 'app:@display',
      log: (a.emailOk ? log.ok : log.warn)(`email: "Đơn của bạn đặt lúc ${a.email}"`),
    },
    (s) => {
      s.pipe.email = a.email;
      s.pipeOk.email = a.emailOk;
      s.focus = 'email';
    },
  );
  const allOk = a.vnOk && a.tkOk && a.emailOk && !ts;
  r.step(
    {
      title: allOk ? 'Ba nơi, ba cách hiển thị, cùng một thời điểm' : 'Ba nơi, ba câu trả lời khác nhau',
      note: allOk ? (
        <p>
          VN thấy 23:30 ngày 31/03, Tokyo thấy 01:30 ngày 01/04, email ghi 23:30. Không nơi nào sai. Nhưng hãy đổi Múi giờ server sang UTC: email
          sẽ sai, vì nó định dạng theo múi của server chứ không theo múi của khách.
        </p>
      ) : (
        <p>
          Khách nói "tôi đặt lúc 23:30", email ghi {a.email}, nhân viên Tokyo thấy {a.tokyo}. Không ai nói dối, nhưng không ai tin được hệ
          thống. Lỗi múi giờ thường lộ ra đúng như vậy: qua một cuộc gọi hỗ trợ khó giải thích.
        </p>
      ),
      log: allOk ? log.ok('VN 31/03 23:30 · Tokyo 01/04 01:30 · email 23:30') : log.warn('ba nơi hiển thị khác nhau'),
    },
    (s) => {
      s.verdict = allOk ? { text: 'Đúng ở cả ba nơi', tone: 'ok' } : { text: 'Hiển thị sai ở ít nhất một nơi', tone: 'danger' };
      s.focus = null;
    },
  );
  r.step(
    {
      title: 'Cách đúng: thời điểm đi suốt, đổi múi ở mép',
      note: (
        <>
          <p>
            Database lưu <code>timestamptz</code>; code giữ kiểu thời điểm (<code>Instant</code>, <code>DateTime&lt;Utc&gt;</code>,{' '}
            <code>DateTimeOffset</code>…); API trả ISO-8601 có offset; chỉ ở bước <b>hiển thị</b> mới đổi sang múi của <b>người đọc</b>.
          </p>
          <p>
            Trình duyệt tự biết múi của nó. Email, PDF, tin nhắn do server tạo thì cần múi của người nhận: lưu tên IANA (vd{' '}
            <code>Asia/Tokyo</code>) trong hồ sơ người dùng.
          </p>
        </>
      ),
      code: 'app:@display',
      log: log.ok('display(t, user.tz)'),
    },
    (s) => {
      s.verdict = null;
      s.ghosts = [];
      s.pipe = { db: a.db, json: '"2026-03-31T16:30:00Z"', vn: '31/03 23:30', tokyo: '01/04 01:30', email: '31/03 23:30' };
      s.pipeOk = { db: true, json: true, vn: true, tokyo: true, email: true };
    },
  );
  r.step({
    title: 'Lấy múi giờ của người dùng ở đâu',
    note: (
      <p>
        Trình duyệt: <code>Intl.DateTimeFormat().resolvedOptions().timeZone</code> trả về tên IANA như <code>"Asia/Ho_Chi_Minh"</code>. Gửi lên
        khi đăng ký/đăng nhập để lưu vào hồ sơ, cho phép người dùng sửa. Đừng lưu offset <code>+07:00</code>: offset của nhiều nơi đổi theo mùa.
      </p>
    ),
  });
  r.step({
    title: 'Tìm "đơn ngày 01/04" theo múi của người tìm',
    note: (
      <p>
        Nhân viên Tokyo lọc "đơn ngày 01/04" thì biên ngày phải là giờ Tokyo: <code>created_at &gt;= '2026-04-01 00:00+09' AND created_at &lt;
        '2026-04-02 00:00+09'</code>, tức 15:00Z ngày 31/03 tới 15:00Z ngày 01/04. Đơn B (16:30Z) nằm trong khoảng này. Server nhận ngày + múi
        của người dùng, đổi thành hai thời điểm, rồi mới truy vấn.
      </p>
    ),
    code: 'sql:14-18',
  });
  r.step({
    title: 'Đừng tin giờ của client',
    note: (
      <>
        <p>
          <code>created_at</code> phải lấy từ server hoặc <code>now()</code> của database. Đồng hồ điện thoại có thể sai vài phút, sai múi giờ,
          hoặc bị chỉnh tay để "đặt hàng trước giờ mở bán". Nếu cần, lưu thêm <code>client_reported_at</code> để phân tích, đừng dùng nó cho
          logic.
        </p>
      </>
    ),
    code: 'app:@insert',
  });
  r.step({
    title: 'Đồng hồ server cũng lệch: NTP',
    note: (
      <p>
        Đồng hồ thạch anh trôi vài giây mỗi ngày. Máy chủ phải đồng bộ bằng NTP (<code>chrony</code>, <code>systemd-timesyncd</code>); kiểm tra
        bằng <code>timedatectl</code> và <code>chronyc tracking</code>. Hai máy lệch 3 giây là đủ làm log đảo thứ tự, token JWT "chưa có hiệu
        lực". Chuyện thứ tự sự kiện giữa nhiều máy xem <a href="#/lesson/clocks-ordering">Đồng hồ & thứ tự</a>.
      </p>
    ),
  });
  r.step({
    title: 'Ngày sinh là DATE, không phải thời điểm',
    note: (
      <>
        <p>
          Lưu ngày sinh 15/08/1995 vào timestamptz bằng "nửa đêm giờ VN" thực chất là <code>1995-08-14 17:00Z</code>. Hệ thống báo cáo chạy UTC,
          hay khách ở Mỹ, sẽ thấy <b>14/08</b>. Ngày sinh không xảy ra ở một thời điểm nào: dùng kiểu <code>date</code>.
        </p>
        <p className="muted">
          Ngày hết hạn voucher "31/03" cũng là <code>date</code>; khi cần so với thời điểm, đổi rõ ràng: hết hạn lúc{' '}
          <code>(date '2026-04-01')::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'</code>.
        </p>
      </>
    ),
    code: 'sql:31-32',
  });
  r.step({
    title: 'Chuỗi ngày giờ trong SQL cũng cần offset',
    note: (
      <p>
        <code>WHERE created_at &gt;= '2026-03-31'</code> trên cột timestamptz được hiểu là nửa đêm theo múi của <b>phiên</b>. Cùng câu chạy ở
        phiên UTC và phiên VN cho hai kết quả lệch 7 tiếng. Luôn viết offset: <code>'2026-03-31 00:00+07'</code>, hoặc truyền tham số là kiểu
        thời điểm từ code.
      </p>
    ),
    code: 'sql:14-18',
  });
  r.step({
    title: 'Epoch số giây: rõ nghĩa nhưng dễ nhầm đơn vị',
    note: (
      <p>
        Unix timestamp (<code>1774974600</code> = 16:30Z ngày 31/03/2026) không có chuyện múi giờ, nhưng JavaScript dùng mili giây còn phần lớn
        backend dùng giây: thiếu hay thừa ×1000 là ra năm 1970 hoặc năm 58000. API công khai nên dùng chuỗi ISO-8601 có offset; dễ đọc khi gỡ lỗi.
        Chuyện kiểu dữ liệu khi serialize xem <a href="#/lesson/serialization">Serialization</a>.
      </p>
    ),
  });
  r.step({
    title: 'Log: luôn UTC, luôn có Z',
    note: (
      <p>
        Khi sự cố xảy ra ở 5 service trên 3 máy, ghép log theo thời gian chỉ dễ khi tất cả cùng ghi <code>2026-03-31T16:30:00.123Z</code>.
        Log ghi "23:30:00" không múi giờ buộc người trực đêm phải nhớ máy nào đặt múi nào.
      </p>
    ),
  });
  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Thời điểm đi suốt từ database tới API dưới dạng có offset; chỉ đổi sang giờ địa phương ở chỗ hiển thị, theo múi của người đọc. Ngày
          sinh, ngày hết hạn là <code>date</code>. Giờ tạo bản ghi lấy từ server đã đồng bộ NTP.
        </p>
        <p>
          Thử bốn tổ hợp <b>Kiểu cột</b> × <b>Múi giờ server</b>: chỉ timestamptz kèm hiển thị theo múi người đọc là đúng ở cả ba nơi.
        </p>
      </>
    ),
  });
}

function buildDst(r: Rec, col: Col, srv: Srv) {
  const ts = col === 'ts';
  const sessOff = srv === 'utc' ? 0 : 7;
  // lần chạy đầu: 06/03 09:00 EST = 14:00Z
  const firstMin = (Date.UTC(2026, 2, 6, 14) - BASE) / 60000;
  const storedNext = ts ? `'${fFull(firstMin, sessOff)}'` : `'${fFull(firstMin, sessOff)}${sessOff ? '+07' : '+00'}'`;
  const rows = DST_DAYS.map(([mo, d]) => dayRow(mo, d));
  const add = (s: S, i: number, fix = false) => {
    const row = { ...rows[i] };
    if (!fix) {
      row.fixUtc = null;
      row.fixNy = null;
    }
    const at = s.days.findIndex((x) => x.date === row.date);
    if (at >= 0) s.days[at] = row;
    else s.days.push(row);
  };

  r.step({
    title: 'Bài toán: nhắc uống thuốc 09:00 mỗi sáng ở New York',
    note: (
      <>
        <p>
          Ngày 05/03/2026, một người dùng ở <b>New York</b> đặt lời nhắc "09:00 mỗi ngày". New York dùng giờ mùa hè (DST): mùa đông là EST
          (UTC−5), từ <b>02:00 sáng Chủ nhật 08/03/2026</b> đồng hồ nhảy thẳng lên 03:00 và thành EDT (UTC−4), tới 01/11 thì lùi lại.
        </p>
        <p>
          Yêu cầu rất rõ: lời nhắc phải kêu lúc <b>09:00 giờ New York</b>, mọi ngày, cả trước và sau khi đổi giờ.
        </p>
        {intro(col, srv)}
      </>
    ),
    code: 'sql:20-26',
    log: log.app('reminder: 09:00 daily, user tz America/New_York'),
  });
  r.step(
    {
      title: 'Cách ngây thơ: lưu thời điểm lần chạy kế tiếp',
      note: (
        <>
          <p>
            App tính lần đầu: 09:00 ngày 06/03 ở New York (EST, −5) = <b>14:00 UTC</b>, lưu vào <code>next_run_at</code> ({COL_NAME[col]}):{' '}
            <code>{storedNext}</code>
            {ts ? ` (giờ đồng hồ ${SRV_NAME[srv]}, không kèm múi).` : '.'} Mỗi lần chạy xong, scheduler cộng thêm một ngày.
          </p>
          <p className="muted">Thông tin "09:00 ở New York" đã biến mất. Database chỉ còn một con số giờ UTC (hoặc giờ server).</p>
        </>
      ),
      code: 'app:@naiveNext',
      log: log.app(`next_run_at = ${storedNext}`),
    },
    (s) => {
      s.store = [`next_run_at ${COL_NAME[col].toLowerCase()} = ${storedNext}`, `sau mỗi lần chạy: next_run_at + interval '1 day'`];
    },
  );
  r.step(
    {
      title: '06/03: chạy 14:00 UTC = 09:00 New York ✓',
      note: <p>Scheduler thấy <code>next_run_at &lt;= now()</code> lúc 14:00Z, gửi thông báo. Ở New York là 09:00 sáng. Đúng.</p>,
      code: 'app:@naiveNext',
      log: log.ok('06/03 14:00Z → 09:00 EST'),
    },
    (s) => add(s, 0),
  );
  r.step(
    {
      title: `07/03: +1 ngày = 14:00 UTC ✓`,
      note: (
        <p>
          {ts
            ? `Cột timestamp: '…-06 ${fFull(firstMin, sessOff).slice(11)}' + 1 day = '…-07 ${fFull(firstMin, sessOff).slice(11)}', giờ đồng hồ giữ nguyên.`
            : `Cột timestamptz cộng interval '1 day' theo múi của phiên (${SRV_NAME[srv]}). Múi này không có giờ mùa hè nên 1 ngày = đúng 24 giờ.`}{' '}
          Lại 14:00Z = 09:00 EST. Vẫn đúng.
        </p>
      ),
      code: 'app:@naiveNext',
      log: log.ok('07/03 14:00Z → 09:00 EST'),
    },
    (s) => add(s, 1),
  );
  r.step(
    {
      title: '08/03: chạy 14:00 UTC = 10:00 New York ✗',
      note: (
        <>
          <p>
            Đêm 07→08/03, New York nhảy từ 02:00 lên 03:00. 14:00Z bây giờ là <b>10:00 EDT</b>. Lời nhắc uống thuốc kêu trễ một tiếng, và không
            có lỗi nào trong log: scheduler làm đúng điều nó được bảo.
          </p>
        </>
      ),
      code: 'app:@naiveNext',
      log: log.warn('08/03 14:00Z → 10:00 EDT (trễ 1 giờ)'),
    },
    (s) => {
      add(s, 2);
      s.focus = 'dst';
    },
  );
  r.step(
    {
      title: 'Trễ suốt 8 tháng, rồi tự đúng lại',
      note: (
        <p>
          Từ 08/03 tới 31/10, mọi lời nhắc kêu lúc 10:00. Ngày 01/11 New York lùi giờ về EST, 14:00Z lại là 09:00 và lỗi "tự hết". Lỗi kiểu
          này rất khó tái hiện: test viết vào tháng 1 thì chạy đúng, báo lỗi đến vào tháng 3 thì không ai ở VN thấy được (Việt Nam không đổi giờ
          từ 1975).
        </p>
      ),
      code: 'app:@naiveNext',
      log: log.warn('09/03 … 31/10: 10:00 EDT · 01/11: 09:00 EST'),
    },
    (s) => {
      add(s, 3);
      add(s, 4);
      add(s, 5);
      s.focus = null;
    },
  );
  r.step({
    title: 'Vì sao: "ngày mai cùng giờ" không phải "+24 giờ"',
    note: (
      <>
        <p>
          Ngày 08/03 ở New York chỉ dài <b>23 giờ</b>, ngày 01/11 dài <b>25 giờ</b>. "Cùng giờ địa phương ngày mai" là một phép tính lịch, cần
          biết quy tắc múi giờ của người dùng; "+24h" là một phép tính trên thời điểm.
        </p>
        <p>
          {ts
            ? `Cột timestamp chỉ biết giờ đồng hồ của server (${SRV_NAME[srv]}), không biết lịch của New York.`
            : `Chi tiết PostgreSQL: timestamptz + interval '1 day' có tôn trọng giờ mùa hè, nhưng theo múi của phiên (${SRV_NAME[srv]}), không theo múi của người dùng.`}{' '}
          Server phục vụ người dùng ở hàng chục múi giờ thì múi của server không bao giờ đúng cho tất cả.
        </p>
      </>
    ),
    code: 'app:@naiveNext',
  });
  r.step(
    {
      title: 'Lưu offset "−05:00" cũng sai y hệt',
      note: (
        <p>
          Có người "sửa" bằng cách lưu thêm offset <code>-05:00</code> của người dùng. Offset là con số của <b>một mùa</b>: New York là −05:00
          mùa đông và −04:00 mùa hè. Thứ cần lưu là <b>tên múi giờ IANA</b> <code>America/New_York</code>: nó trỏ tới bộ quy tắc (tzdata) biết
          ngày nào đổi giờ, kể cả các năm sau.
        </p>
      ),
      code: 'sql:24',
      log: log.warn("tz = '-05:00' ✗ · tz = 'America/New_York' ✓"),
    },
    () => {},
  );
  r.step(
    {
      title: 'Cách đúng: lưu 09:00 + America/New_York',
      note: (
        <>
          <p>
            Bảng <code>reminders</code> lưu <code>local_time = '09:00'</code> và <code>tz = 'America/New_York'</code>, đúng như người dùng nói.{' '}
            <code>next_run_at</code> (timestamptz) chỉ là giá trị <b>tính ra</b> để scheduler truy vấn nhanh, và được tính lại sau mỗi lần chạy
            từ ngày kế tiếp + giờ địa phương + múi giờ.
          </p>
        </>
      ),
      code: 'sql:20-26',
      log: log.app("reminders: local_time=09:00, tz='America/New_York'"),
    },
    (s) => {
      s.store = ["local_time = '09:00'", "tz = 'America/New_York'", 'next_run_at timestamptz = tính từ 2 cột trên'];
    },
  );
  r.step(
    {
      title: '08/03: 09:00 New York = 13:00 UTC ✓',
      note: (
        <p>
          Thư viện múi giờ biết ngày 08/03 ở New York đã là EDT (−4): 09:00 EDT = <b>13:00Z</b>. Trong SQL:{' '}
          <code>(date '2026-03-08' + time '09:00') AT TIME ZONE 'America/New_York'</code>. Từ 08/03 lời nhắc chạy sớm hơn 1 giờ theo UTC, đúng
          09:00 theo giờ người dùng.
        </p>
      ),
      code: 'app:@nextRun',
      log: log.ok('next_run(08/03, 09:00, America/New_York) = 13:00Z'),
    },
    (s) => {
      for (let i = 0; i < rows.length; i++) add(s, i, true);
      s.focus = 'fix';
    },
  );
  r.step({
    title: 'Scheduler vẫn chỉ cần một câu so sánh',
    note: (
      <p>
        <code>SELECT … FROM reminders WHERE next_run_at &lt;= now() ORDER BY next_run_at LIMIT 100 FOR UPDATE SKIP LOCKED</code>: so sánh hai
        thời điểm, dùng index, không cần biết múi giờ. Phần "lịch" chỉ xuất hiện khi tính <code>next_run_at</code> mới. Xem{' '}
        <a href="#/lesson/scheduled-jobs">Job định kỳ</a>.
      </p>
    ),
    code: 'sql:25',
  });
  r.step(
    {
      title: 'Giờ không tồn tại: 02:30 ngày 08/03',
      note: (
        <>
          <p>
            Nếu lời nhắc đặt lúc <b>02:30</b>: ngày 08/03 ở New York đồng hồ nhảy từ 01:59:59 lên 03:00:00, không có 02:30. Mỗi thư viện xử lý
            một kiểu: PostgreSQL hiểu theo offset trước khi đổi (−5) → 07:30Z = <b>03:30 EDT</b>; Java <code>ZonedDateTime</code> cũng dời thành
            03:30; chrono (Rust) trả <code>LocalResult::None</code> bắt bạn tự quyết; .NET có <code>IsInvalidTime</code>.
          </p>
          <p>Hãy chọn chính sách rõ ràng (chạy lúc 03:30 hay bỏ qua) và viết test cho ngày này.</p>
        </>
      ),
      code: 'sql:28',
      log: log.warn("'2026-03-08 02:30' America/New_York → 07:30Z (03:30 EDT)"),
    },
    (s) => {
      s.edge = 'gap';
      s.focus = null;
    },
  );
  r.step(
    {
      title: 'Giờ lặp hai lần: 01:30 ngày 01/11',
      note: (
        <>
          <p>
            Ngày 01/11, đồng hồ New York chạy tới 01:59:59 EDT rồi lùi về 01:00:00 EST: <b>01:30 xảy ra hai lần</b>, cách nhau một tiếng.
            PostgreSQL chọn lần sau (EST) → <b>06:30Z</b>; Java mặc định chọn lần đầu (EDT) → <b>05:30Z</b>.
          </p>
          <p>
            Tính lịch ở app rồi so với tính ở database có thể lệch đúng 1 giờ. Lời nhắc "mỗi giờ" viết ngây thơ có thể kêu hai lần, hoặc
            job "chạy lúc 01:30" chạy hai lần.
          </p>
        </>
      ),
      code: 'sql:29',
      log: log.warn("'2026-11-01 01:30' → PG 06:30Z (EST) · Java 05:30Z (EDT)"),
    },
    (s) => {
      s.edge = 'overlap';
    },
  );
  r.step({
    title: 'Code 5 ngôn ngữ làm thế nào',
    note: (
      <p>
        Cả 5 bản đều theo một khuôn: nhận ngày + giờ địa phương + tên IANA, dùng thư viện có tzdata (<code>time.LoadLocation</code>,{' '}
        <code>ZoneId</code>, <code>TimeZoneInfo</code>, <code>chrono-tz</code>, <code>date-fns-tz</code>) để ra thời điểm UTC, và xử lý riêng giờ
        không tồn tại. Không bản nào cộng 24 giờ.
      </p>
    ),
    code: 'app:@nextRun,@gap',
  });
  r.step({
    title: 'Sự kiện tương lai: lưu giờ địa phương',
    note: (
      <p>
        Quy tắc chung: sự kiện <b>đã xảy ra</b> lưu thời điểm (timestamptz). Sự kiện <b>trong tương lai</b> mà con người hẹn theo giờ địa
        phương (lịch họp, giờ mở bán, nhắc việc) lưu giờ địa phương + tên múi giờ, vì quy tắc múi giờ có thể đổi trước ngày đó: chính phủ bỏ
        hay thêm giờ mùa hè chỉ báo trước vài tháng.
      </p>
    ),
  });
  r.step({
    title: 'Cập nhật tzdata',
    note: (
      <p>
        Quy tắc múi giờ nằm trong cơ sở dữ liệu IANA tzdata, được phát hành vài lần mỗi năm. Hệ điều hành (gói <code>tzdata</code>), JVM, .NET
        (ICU), PostgreSQL (tự mang tzdata hoặc dùng của OS), thư viện chrono-tz đều có bản riêng. Image Docker cũ có thể mang quy tắc cũ; image
        tối giản (alpine, distroless) đôi khi không có tzdata, <code>LoadLocation</code> sẽ lỗi.
      </p>
    ),
  });
  r.step({
    title: 'Cron cũng có múi giờ',
    note: (
      <p>
        Cron chạy theo múi của máy. Kubernetes CronJob mặc định theo múi của kube-controller-manager, thường là UTC; từ 1.27 có trường{' '}
        <code>timeZone: "Asia/Ho_Chi_Minh"</code>. Job "chốt sổ 00:05 hằng ngày" mà chạy theo UTC sẽ chốt lúc 07:05 sáng giờ VN, giữa giờ bán
        hàng.
      </p>
    ),
  });
  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Lịch lặp lại theo giờ con người: lưu <code>local_time</code> + tên múi IANA, tính <code>next_run_at</code> (timestamptz) bằng thư viện
          múi giờ sau mỗi lần chạy, không bao giờ cộng 24 giờ. Xử lý rõ giờ không tồn tại và giờ lặp.
        </p>
        <p>
          Đổi <b>Kiểu cột</b> và <b>Múi giờ server</b>: giá trị lưu khác nhau nhưng cách ngây thơ sai ở mọi tổ hợp. Thử kịch bản <i>Báo cáo theo
          ngày</i> để thấy khi nào kiểu cột quyết định đúng sai.
        </p>
      </>
    ),
  });
}

/* ---------------- Hiển thị ---------------- */

const X0 = 110;
const X1 = 930;

function Axis({ rows, from, to, y0, focusIds, marks, ghosts }: {
  rows: { label: string; off: number; tone: 'app' | 'net' | 'dns' }[];
  from: number;
  to: number;
  y0: number;
  focusIds: string | null;
  marks: { id: string; min: number; tone: Tone }[];
  ghosts: { row: number; min: number }[];
}) {
  const px = (min: number) => X0 + ((min - from) / (to - from)) * (X1 - X0);
  const RH = 24;
  const GAP = 18;
  return (
    <g>
      {rows.map((row, ri) => {
        const y = y0 + ri * (RH + GAP);
        // các ranh giới nửa đêm theo múi của dòng
        const segs: { a: number; b: number; label: string }[] = [];
        const firstMid = Math.floor((from + row.off * 60) / 1440) * 1440 - row.off * 60;
        for (let m = firstMid; m < to; m += 1440) {
          const a = Math.max(from, m);
          const b = Math.min(to, m + 1440);
          if (b > a) segs.push({ a, b, label: fDay(m + 1, row.off) });
        }
        return (
          <g key={row.label} className={`tone-${row.tone}`}>
            <text x={X0 - 8} y={y + 16} textAnchor="end" fontSize={13} className="label" style={{ fill: 'var(--tone)' }}>
              {row.label}
            </text>
            {segs.map((sg, i) => (
              <g key={i}>
                <rect
                  x={px(sg.a)}
                  y={y}
                  width={px(sg.b) - px(sg.a)}
                  height={RH}
                  rx={4}
                  style={{ fill: i % 2 ? 'var(--tone-bg)' : 'color-mix(in srgb, var(--tone) 32%, var(--panel))', stroke: 'var(--tone)', strokeWidth: 1 }}
                />
                {px(sg.b) - px(sg.a) > 46 && (
                  <text x={px(sg.a) + 6} y={y + 16} fontSize={11.5} className="mono" style={{ fill: 'var(--text)' }}>
                    {sg.label}
                  </text>
                )}
              </g>
            ))}
          </g>
        );
      })}
      {marks.map((mk) => {
        const x = px(mk.min);
        const yb = y0 + rows.length * (RH + GAP) - GAP + 6;
        const on = focusIds === mk.id;
        return (
          <g key={mk.id} className={`tone-${mk.tone}`}>
            <line x1={x} x2={x} y1={y0 - 6} y2={yb} style={{ stroke: 'var(--tone)', strokeWidth: on ? 2.6 : 1.6 }} />
            <circle cx={x} cy={yb + 10} r={on ? 11 : 9} style={{ fill: 'var(--tone)', stroke: 'var(--tone)' }} />
            <text x={x} y={yb + 14} textAnchor="middle" fontSize={11} fontWeight={700} className="mono" style={{ fill: 'var(--bg)' }}>
              {mk.id}
            </text>
          </g>
        );
      })}
      {ghosts.map((g, i) => {
        const x = px(g.min);
        const y = y0 + g.row * (RH + GAP);
        return (
          <g key={`g${i}`} className="tone-danger">
            <line x1={x} x2={x} y1={y - 4} y2={y + RH + 4} style={{ stroke: 'var(--tone)', strokeWidth: 2.4, strokeDasharray: '4 3' }} />
            <text x={x} y={y - 6} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--tone)' }}>
              ✗ hiển thị
            </text>
          </g>
        );
      })}
    </g>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const { col, srv, scn } = parse(inputs);
  const s = frame.state;
  return (
    <Stage label="Lưu thời gian và múi giờ">
      <Label x={20} y={30} size={17} weight={700}>
        {SCN_NAME[scn]}
      </Label>
      <Pill x={940 - (textW(`${COL_NAME[col]} · server ${SRV_NAME[srv]}`) + 14)} y={14} text={`${COL_NAME[col]} · server ${SRV_NAME[srv]}`} tone={col === 'ts' ? 'danger' : 'ok'} />
      {scn === 'report' ? <ViewReport s={s} col={col} srv={srv} /> : scn === 'abroad' ? <ViewAbroad s={s} col={col} srv={srv} /> : <ViewDst s={s} col={col} srv={srv} />}
    </Stage>
  );
}

const textW = (t: string) => t.length * 6.7;

function ViewReport({ s, col, srv }: { s: S; col: Col; srv: Srv }) {
  const m = reportModel(col, srv);
  const shown = m.orders.filter((o) => s.orders.includes(o.id));
  const toneOf: Record<string, Tone> = { A: 'app', B: 'kernel', C: 'net', D: 'dns' };
  const to = srv === 'utc' ? 2400 : 1800;
  return (
    <>
      <Axis
        rows={[
          { label: 'UTC', off: 0, tone: 'net' },
          { label: 'Giờ VN', off: 7, tone: 'app' },
        ]}
        from={-120}
        to={to}
        y0={58}
        focusIds={s.focus}
        marks={shown.map((o) => ({ id: o.id, min: o.min, tone: toneOf[o.id] }))}
        ghosts={[]}
      />
      <Html x={20} y={170} w={540} h={210}>
        <MiniTable
          title={
            <>
              orders.created_at <span style={{ color: 'var(--muted)' }}>({col === 'ts' ? 'timestamp' : 'timestamptz'})</span>
            </>
          }
          tone={col === 'ts' ? 'danger' : 'hw'}
          head={['Đơn', 'Giờ VN thật', 'Ghi bởi', 'Giá trị lưu / hiển thị', '']}
          rows={shown.map((o) => [
            <b key="i" style={{ color: `var(--c-${toneOf[o.id]})` }}>
              {o.id}
            </b>,
            fShort(o.min, 7),
            o.by === 'main' ? `app (${srv === 'utc' ? 'UTC' : 'VN'})` : `khác (${srv === 'utc' ? 'VN' : 'UTC'})`,
            m.stored(o),
            m.storedOk(o) ? <span key="k" style={{ color: 'var(--c-ok)' }}>✓</span> : <span key="k" style={{ color: 'var(--c-danger)' }}>≠ giờ VN</span>,
          ])}
          highlight={shown.map((o, i) => (o.id === s.focus ? i : -1)).filter((i) => i >= 0)}
          empty="(chưa có đơn)"
        />
      </Html>
      <Html x={580} y={170} w={360} h={210}>
        {s.query ? (
          <div className={`minitable tone-${s.verdict?.tone === 'ok' ? 'ok' : s.verdict?.tone === 'danger' ? 'danger' : 'dns'}`} style={{ padding: '6px 10px' }}>
            <div style={{ fontSize: 14.5, marginBottom: 2 }}>Báo cáo: {s.query.title}</div>
            <pre style={{ margin: '0 0 4px', fontFamily: 'var(--mono)', fontSize: 11, lineHeight: 1.4, whiteSpace: 'pre-wrap', color: 'var(--muted)' }}>
              {s.query.sql}
            </pre>
            <table style={{ width: '100%', fontFamily: 'var(--mono)', fontSize: 12.5, borderCollapse: 'collapse' }}>
              <tbody>
                {s.query.rows.map((x) => (
                  <tr key={x.d}>
                    <td>{x.d}</td>
                    <td style={{ textAlign: 'right' }}>{vnd(x.sum)}</td>
                    <td style={{ textAlign: 'center', color: x.ok ? 'var(--c-ok)' : 'var(--c-danger)' }}>{x.ok ? '✓' : '✗'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="minitable tone-muted" style={{ padding: '8px 12px', fontSize: 14, lineHeight: 1.5 }}>
            <div style={{ fontSize: 14.5 }}>Báo cáo doanh thu theo ngày</div>
            <div style={{ color: 'var(--muted)' }}>(chưa chạy)</div>
          </div>
        )}
      </Html>
      <Html x={20} y={342} w={920} h={140}>
        <div style={{ display: 'flex', gap: 12 }}>
          <div className="minitable tone-ok" style={{ padding: '6px 12px', fontSize: 14, lineHeight: 1.5, flex: '0 0 300px' }}>
            <div>Kỳ vọng (ngày theo giờ VN)</div>
            <div className="mono" style={{ fontFamily: 'var(--mono)', fontSize: 13 }}>
              31/03: 700.000 · 01/04: 700.000
            </div>
          </div>
          <div className={`minitable tone-${s.verdict?.tone ?? 'muted'}`} style={{ padding: '6px 12px', fontSize: 14, lineHeight: 1.5, flex: 1 }}>
            <div style={{ fontWeight: 700, color: s.verdict ? `var(--c-${s.verdict.tone})` : 'var(--muted)' }}>{s.verdict?.text ?? 'Kết quả: …'}</div>
            <div style={{ color: 'var(--muted)', fontSize: 13 }}>
              Nửa đêm giờ VN = 17:00 UTC hôm trước. Đơn nằm giữa hai mốc này đổi ngày tuỳ cách đọc.
            </div>
          </div>
        </div>
      </Html>
    </>
  );
}

function ViewAbroad({ s, col }: { s: S; col: Col; srv: Srv }) {
  const B = 990;
  const box = (key: keyof S['pipe'], x: number, y: number, w: number, title: string, sub: string, tone: Tone) => {
    const v = s.pipe[key];
    const ok = s.pipeOk[key];
    const t: Tone = v === undefined ? 'muted' : ok ? tone : 'danger';
    return (
      <g key={key}>
        <Box x={x} y={y} w={w} h={96} title={title} sub={sub} tone={t} active={s.focus === key} dim={v === undefined} />
        <Html x={x + 10} y={y + 52} w={w - 20} h={40}>
          <div
            style={{
              fontFamily: 'var(--mono)',
              fontSize: 13,
              fontWeight: 700,
              color: v === undefined ? 'var(--muted)' : ok ? 'var(--text)' : 'var(--c-danger)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
            }}
          >
            {v ?? '…'} {v !== undefined && (ok ? '✓' : '✗')}
          </div>
        </Html>
      </g>
    );
  };
  return (
    <>
      <Axis
        rows={[
          { label: 'UTC', off: 0, tone: 'net' },
          { label: 'Giờ VN', off: 7, tone: 'app' },
          { label: 'Tokyo', off: 9, tone: 'dns' },
        ]}
        from={-120}
        to={1800}
        y0={58}
        focusIds="B"
        marks={[{ id: 'B', min: B, tone: 'kernel' }]}
        ghosts={s.ghosts.map((g) => ({ row: g.row === 'vn' ? 1 : 2, min: g.min }))}
      />
      {box('db', 20, 222, 210, 'PostgreSQL', col === 'ts' ? 'timestamp' : 'timestamptz', 'hw')}
      {box('json', 250, 222, 250, 'API trả JSON', 'created_at', 'app')}
      <Wire from={[232, 270]} to={[248, 270]} arrow="end" tone="muted" />
      {box('vn', 520, 222, 200, 'Trình duyệt VN', 'Asia/Ho_Chi_Minh', 'app')}
      {box('tokyo', 740, 222, 200, 'Trình duyệt Tokyo', 'Asia/Tokyo', 'dns')}
      <Wire from={[502, 270]} to={[518, 270]} arrow="end" tone="muted" />
      <Wire from={[722, 270]} to={[738, 270]} arrow="end" tone="muted" />
      {box('email', 520, 334, 420, 'Email xác nhận (server tạo)', 'định dạng theo múi của server', 'kernel')}
      <Wire from={[470, 320]} to={[518, 372]} arrow="end" tone="muted" dashed />
      <Html x={20} y={334} w={440} h={196}>
        <div className={`minitable tone-${s.verdict?.tone ?? 'muted'}`} style={{ padding: '6px 12px', fontSize: 13.5, lineHeight: 1.5 }}>
          <div>
            Thời điểm thật: <b className="mono" style={{ fontFamily: 'var(--mono)' }}>2026-03-31T16:30Z</b>
          </div>
          <div style={{ color: 'var(--muted)' }}>VN: 31/03 23:30 · Tokyo: 01/04 01:30</div>
          <div style={{ fontWeight: 700, marginTop: 4, color: s.verdict ? `var(--c-${s.verdict.tone})` : 'var(--muted)' }}>{s.verdict?.text ?? '…'}</div>
          <div style={{ color: 'var(--muted)', fontSize: 12.5, marginTop: 4 }}>Vạch đỏ đứt trên trục: thời điểm mà màn hình "tưởng" là đúng.</div>
        </div>
      </Html>
    </>
  );
}

function ViewDst({ s, col, srv }: { s: S; col: Col; srv: Srv }) {
  const fixShown = s.days.some((d) => d.fixUtc);
  // Sơ đồ chuyển giờ: trục UTC 05Z..09Z (08/03) hoặc 04Z..08Z (01/11)
  const edgeDay = s.edge === 'overlap';
  const gx0 = 628;
  const gx1 = 902;
  const hours = edgeDay ? [4, 5, 6, 7, 8] : [5, 6, 7, 8, 9];
  const pxh = (h: number) => gx0 + ((h - hours[0]) / (hours.length - 1)) * (gx1 - gx0);
  const nyLabel = (hUtc: number) => {
    const ms = Date.UTC(2026, edgeDay ? 10 : 2, edgeDay ? 1 : 8, hUtc);
    const off = nyOff(ms);
    return `${pad((hUtc + off + 24) % 24)}:00 ${off === -5 ? 'EST' : 'EDT'}`;
  };
  return (
    <>
      <Html x={20} y={50} w={560} h={300}>
        <MiniTable
          title="Lời nhắc 09:00 giờ New York"
          tone="muted"
          head={fixShown ? ['Ngày', '❌ +24h: UTC', '→ giờ NY', '✅ IANA: UTC', '→ giờ NY'] : ['Ngày', 'Offset NY', '❌ +24h: UTC', '→ giờ NY']}
          rows={s.days.map((d) =>
            fixShown
              ? [
                  d.date,
                  d.naiveUtc,
                  <span key="n" style={{ color: d.naiveOk ? 'var(--c-ok)' : 'var(--c-danger)', fontWeight: 700 }}>
                    {d.naiveNy} {d.naiveOk ? '✓' : '✗'}
                  </span>,
                  d.fixUtc,
                  <span key="f" style={{ color: 'var(--c-ok)', fontWeight: 700 }}>
                    {d.fixNy} ✓
                  </span>,
                ]
              : [
                  d.date,
                  d.off === -5 ? 'EST −5' : 'EDT −4',
                  d.naiveUtc,
                  <span key="n" style={{ color: d.naiveOk ? 'var(--c-ok)' : 'var(--c-danger)', fontWeight: 700 }}>
                    {d.naiveNy} {d.naiveOk ? '✓' : '✗'}
                  </span>,
                ],
          )}
          highlight={s.focus === 'dst' ? [2] : []}
          empty="(chưa chạy lần nào)"
        />
      </Html>
      <Html x={600} y={50} w={340} h={150}>
        <div className={`minitable tone-${s.store.length === 3 ? 'ok' : col === 'ts' ? 'danger' : 'kernel'}`} style={{ padding: '6px 12px' }}>
          <div style={{ fontSize: 14.5, marginBottom: 4 }}>Database lưu gì</div>
          {s.store.length === 0 ? (
            <div style={{ color: 'var(--muted)', fontSize: 13.5 }}>(chưa lưu)</div>
          ) : (
            s.store.map((x, i) => (
              <div key={i} style={{ fontFamily: 'var(--mono)', fontSize: 11.5, lineHeight: 1.5, overflowWrap: 'anywhere' }}>
                {x}
              </div>
            ))
          )}
          <div style={{ color: 'var(--muted)', fontSize: 12.5, marginTop: 4 }}>phiên: TimeZone = {SRV_NAME[srv]}</div>
        </div>
      </Html>

      <Box x={590} y={214} w={350} h={136} title={edgeDay ? '01/11: lùi giờ (01:00 lặp lại)' : '08/03: nhảy giờ (mất 02:00–03:00)'} tone="dns" />
      <line x1={gx0} x2={gx1} y1={300} y2={300} className="tone-net" style={{ stroke: 'var(--tone)', strokeWidth: 2 }} />
      {hours.map((h) => (
        <g key={h}>
          <line x1={pxh(h)} x2={pxh(h)} y1={294} y2={306} className="tone-net" style={{ stroke: 'var(--tone)', strokeWidth: 1.5 }} />
          <text x={pxh(h)} y={322} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--c-net)' }}>
            {pad(h)}Z
          </text>
          <text x={pxh(h)} y={284} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--c-app)' }}>
            {nyLabel(h).slice(0, 5)}
          </text>
          <text x={pxh(h)} y={272} textAnchor="middle" fontSize={9.5} className="mono" style={{ fill: 'var(--muted)' }}>
            {nyLabel(h).slice(6)}
          </text>
        </g>
      ))}
      <text x={gx0 - 4} y={340} fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
        trên: giờ New York · dưới: UTC
      </text>
      {s.edge === 'gap' && (
        <g className="tone-danger">
          <line x1={pxh(7) - 0} x2={pxh(7) + 40} y1={250} y2={250} style={{ stroke: 'var(--tone)' }} />
          <text x={pxh(7) + 44} y={254} fontSize={11} className="mono" style={{ fill: 'var(--tone)' }}>
            02:30 không có
          </text>
        </g>
      )}
      {s.edge === 'overlap' && (
        <g className="tone-danger">
          <text x={(pxh(5) + pxh(6)) / 2} y={254} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--tone)' }}>
            01:30 ×2
          </text>
        </g>
      )}

      <Html x={20} y={364} w={920} h={168}>
        <div style={{ display: 'flex', gap: 12 }}>
          <div className="minitable tone-muted" style={{ padding: '6px 12px', fontSize: 13.5, lineHeight: 1.5, flex: 1 }}>
            <div style={{ fontWeight: 600 }}>Ngày ở New York không luôn dài 24 giờ</div>
            <div>08/03/2026: 23 giờ · 01/11/2026: 25 giờ · Việt Nam: luôn 24 giờ (không đổi giờ từ 1975)</div>
          </div>
          <div className={`minitable tone-${s.edge === 'none' ? 'muted' : 'danger'}`} style={{ padding: '6px 12px', fontSize: 13, lineHeight: 1.5, flex: 1 }}>
            {s.edge === 'gap' ? (
              <>
                <div style={{ fontWeight: 600 }}>02:30 ngày 08/03 (không tồn tại)</div>
                <div className="mono" style={{ fontFamily: 'var(--mono)', fontSize: 12 }}>PostgreSQL → 07:30Z (03:30 EDT)</div>
                <div className="mono" style={{ fontFamily: 'var(--mono)', fontSize: 12 }}>Java → 03:30 EDT · Rust → None</div>
              </>
            ) : s.edge === 'overlap' ? (
              <>
                <div style={{ fontWeight: 600 }}>01:30 ngày 01/11 (xảy ra hai lần)</div>
                <div className="mono" style={{ fontFamily: 'var(--mono)', fontSize: 12 }}>PostgreSQL → 06:30Z (EST)</div>
                <div className="mono" style={{ fontFamily: 'var(--mono)', fontSize: 12 }}>Java → 05:30Z (EDT) · Rust → Ambiguous</div>
              </>
            ) : (
              <div style={{ color: 'var(--muted)' }}>Ca khó: giờ không tồn tại và giờ lặp (ở các bước sau)</div>
            )}
          </div>
        </div>
      </Html>
    </>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần?</h2>
      <p>
        Thời gian là dữ liệu dễ sai âm thầm nhất trong backend. Code chạy đúng trên máy dev, test xanh, rồi một ngày báo cáo doanh thu lệch, email
        ghi sai giờ, lời nhắc kêu trễ một tiếng. Gốc rễ hầu như luôn là lẫn lộn hai khái niệm:
      </p>
      <ul>
        <li>
          <b>Thời điểm</b> (instant): một điểm trên trục thời gian, giống nhau với mọi người trên Trái Đất. "Đơn B được đặt lúc 16:30:00Z ngày
          31/03/2026."
        </li>
        <li>
          <b>Giờ đồng hồ</b> (local/wall time): con số trên đồng hồ ở một nơi. "23:30 ngày 31/03" chỉ có nghĩa khi biết là ở đâu.
        </li>
      </ul>

      <h2>Cách hoạt động trong PostgreSQL</h2>
      <table>
        <thead>
          <tr>
            <th>Kiểu</th>
            <th>Lưu gì</th>
            <th>Khi ghi</th>
            <th>Khi đọc</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <code>timestamptz</code>
            </td>
            <td>Thời điểm (UTC bên trong, 8 byte)</td>
            <td>Giá trị có offset được đổi về UTC; không có offset thì hiểu theo múi của phiên</td>
            <td>Hiển thị theo <code>TimeZone</code> của phiên</td>
          </tr>
          <tr>
            <td>
              <code>timestamp</code>
            </td>
            <td>Giờ đồng hồ, không múi</td>
            <td>Offset trong chuỗi bị bỏ qua; <code>now()</code> được đổi theo múi của phiên</td>
            <td>Trả nguyên con số</td>
          </tr>
          <tr>
            <td>
              <code>date</code>
            </td>
            <td>Một ngày lịch</td>
            <td colSpan={2}>Ngày sinh, ngày hết hạn, ngày lễ: không gắn với thời điểm nào</td>
          </tr>
        </tbody>
      </table>
      <p>
        <code>x AT TIME ZONE 'Z'</code> đổi chiều tuỳ kiểu: với timestamptz, nó trả giờ đồng hồ ở múi Z (timestamp); với timestamp, nó hiểu con
        số là giờ ở múi Z và trả về thời điểm (timestamptz). <code>timestamptz + interval '1 day'</code> tôn trọng giờ mùa hè theo múi của phiên,
        còn <code>+ interval '24 hours'</code> luôn cộng đúng 24 giờ.
      </p>

      <h2>Ví dụ: một đơn, nhiều cách nhìn</h2>
      <table>
        <thead>
          <tr>
            <th>Cách nhìn</th>
            <th>Đơn đặt lúc 23:30 ngày 31/03 ở Việt Nam</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>UTC (RFC 3339)</td>
            <td>
              <code>2026-03-31T16:30:00Z</code>
            </td>
          </tr>
          <tr>
            <td>Việt Nam</td>
            <td>
              <code>2026-03-31T23:30:00+07:00</code>
            </td>
          </tr>
          <tr>
            <td>Tokyo</td>
            <td>
              <code>2026-04-01T01:30:00+09:00</code> (đã sang ngày khác)
            </td>
          </tr>
          <tr>
            <td>Berlin (giờ mùa hè từ 29/03)</td>
            <td>
              <code>2026-03-31T18:30:00+02:00</code>
            </td>
          </tr>
          <tr>
            <td>Unix epoch</td>
            <td>
              <code>1774974600</code>
            </td>
          </tr>
          <tr>
            <td>Cột timestamp, server UTC</td>
            <td>
              <code>2026-03-31 16:30:00</code> (mất thông tin "đây là UTC")
            </td>
          </tr>
        </tbody>
      </table>

      <h2>Quy tắc thực dụng</h2>
      <ul>
        <li>Thời điểm đã xảy ra (created_at, paid_at): <code>timestamptz</code>, lấy từ server/DB, không lấy từ client.</li>
        <li>Truy vấn theo ngày: <code>AT TIME ZONE '&lt;múi nghiệp vụ&gt;'</code> ghi rõ; lọc bằng khoảng thời điểm có offset để dùng index.</li>
        <li>API: chuỗi ISO-8601/RFC 3339 có offset ("Z" hoặc "+07:00").</li>
        <li>Hiển thị: đổi sang múi của người đọc ở bước cuối (trình duyệt tự biết; email/PDF dùng múi lưu trong hồ sơ).</li>
        <li>Lịch lặp lại, hẹn giờ tương lai theo giờ con người: lưu giờ địa phương + tên IANA, tính thời điểm khi cần.</li>
        <li>Ngày thuần (ngày sinh, ngày hết hạn): <code>date</code>.</li>
        <li>Máy chủ, container, database, log: UTC; đồng hồ đồng bộ NTP.</li>
      </ul>

      <h2>Lỗi hay gặp & hiểu nhầm</h2>
      <ul>
        <li>
          <b>"timestamptz lưu múi giờ."</b> Không. Nó lưu thời điểm; múi giờ chỉ dùng để đổi khi ghi/đọc. Muốn biết người dùng ở múi nào, lưu cột
          riêng.
        </li>
        <li>
          <b>Dùng timestamp "cho đơn giản".</b> Đúng cho tới khi có server thứ hai, container UTC, hay người dùng nước ngoài.
        </li>
        <li>
          <b>
            <code>GROUP BY date(created_at)</code>
          </b>{' '}
          không ghi múi giờ: kết quả phụ thuộc phiên chạy truy vấn.
        </li>
        <li>
          <b>Lưu offset thay vì tên múi.</b> −05:00 chỉ đúng nửa năm ở New York.
        </li>
        <li>
          <b>Cộng 24 giờ để ra "ngày mai cùng giờ".</b> Sai hai ngày mỗi năm ở nơi có giờ mùa hè, và lệch suốt 8 tháng nếu mốc gốc nằm ở mùa kia.
        </li>
        <li>
          <b>JSON không offset.</b> <code>new Date("2026-03-31T16:30:00")</code> là giờ địa phương của trình duyệt, không phải UTC.
        </li>
        <li>
          <b>Ngày sinh lưu bằng timestamp nửa đêm.</b> Đổi múi là lùi một ngày.
        </li>
        <li>
          <b>Định dạng ngày giờ ở server bằng múi mặc định của máy.</b> Email gửi cho khách mang giờ của trung tâm dữ liệu.
        </li>
      </ul>

      <h2>Liên hệ thực tế: tự quan sát</h2>
      <pre>
        <code>{`-- psql
SHOW TimeZone;
SELECT now(), now()::timestamp, now() AT TIME ZONE 'Asia/Ho_Chi_Minh';
SET TIME ZONE 'Asia/Tokyo'; SELECT now();       -- cùng thời điểm, hiển thị khác
SELECT timestamp '2026-03-08 02:30' AT TIME ZONE 'America/New_York';
SELECT name, utc_offset, is_dst FROM pg_timezone_names WHERE name IN ('America/New_York', 'Asia/Ho_Chi_Minh');

# Linux
timedatectl                 # múi giờ máy, NTP có đang đồng bộ không
chronyc tracking            # lệch bao nhiêu so với nguồn NTP
TZ=America/New_York date -d '2026-03-08 09:00'
zdump -v America/New_York | grep 2026   # các mốc đổi giờ năm 2026

// Trình duyệt
Intl.DateTimeFormat().resolvedOptions().timeZone
new Date("2026-03-31T16:30:00Z").toLocaleString("vi-VN", { timeZone: "Asia/Tokyo" })`}</code>
      </pre>
      <p>
        Bài liên quan: <a href="#/lesson/group-by">GROUP BY</a>, <a href="#/lesson/clocks-ordering">Đồng hồ & thứ tự sự kiện</a>,{' '}
        <a href="#/lesson/scheduled-jobs">Job định kỳ</a>, <a href="#/lesson/serialization">Serialization</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'timestamps-timezone',
  section: 'db',
  order: 524,
  level: 'Junior',
  title: 'Lưu thời gian: UTC, TIMESTAMPTZ & múi giờ',
  short: 'Thời gian & múi giờ',
  summary:
    'Đơn đặt lúc 23:30 giờ Việt Nam bị tính sang ngày hôm trước: lưu UTC, TIMESTAMP vs TIMESTAMPTZ, đổi múi giờ khi hiển thị, giờ mùa hè (DST) và báo cáo theo ngày địa phương.',
  code: [
    { name: 'app', lang: 'go', source: '', variants: APP, caption: 'Ghi, báo cáo, trả JSON, tính lịch nhắc và hiển thị thời gian' },
    { name: 'sql', lang: 'sql', source: SQL, caption: 'Kiểu cột, báo cáo theo ngày, lời nhắc theo múi IANA' },
  ],
  inputs: [
    {
      key: 'col',
      label: 'Kiểu cột created_at',
      type: 'select',
      options: [
        { value: 'ts', label: 'TIMESTAMP (không múi giờ)' },
        { value: 'tstz', label: 'TIMESTAMPTZ' },
      ],
    },
    {
      key: 'server',
      label: 'Múi giờ server / phiên DB',
      type: 'select',
      options: [
        { value: 'utc', label: 'UTC' },
        { value: 'hcm', label: 'Asia/Ho_Chi_Minh' },
      ],
    },
    {
      key: 'scenario',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'report', label: 'Báo cáo doanh thu theo ngày' },
        { value: 'dst', label: 'Nhắc lịch qua giờ mùa hè (New York)' },
        { value: 'abroad', label: 'Hiển thị cho người ở nước khác' },
      ],
    },
  ],
  defaults: { col: 'ts', server: 'utc', scenario: 'report' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'net', label: 'UTC' },
    { tone: 'app', label: 'Giờ Việt Nam' },
    { tone: 'dns', label: 'Múi khác (Tokyo / sự kiện DST)' },
    { tone: 'danger', label: 'Sai giờ / sai ngày' },
    { tone: 'ok', label: 'Đúng' },
  ],
};

export default lesson;
