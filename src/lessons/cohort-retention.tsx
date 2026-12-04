import type { ReactNode } from 'react';
import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Stage, textWidth } from '../viz/primitives';

/* ---------------- Dữ liệu mẫu ---------------- */

type Mode = 'retention' | 'funnel';
type Trap = 'none' | 'events' | 'tz' | 'guard';

const H = 3_600_000;
const D = 24 * H;
const W = 7 * D;

/** 'MM-DD HH:MM' giờ Việt Nam (năm 2026) → thời điểm UTC (ms). */
function vn(s: string) {
  const [md, hm] = s.split(' ');
  const [mo, d] = md.split('-').map(Number);
  const [h, mi] = hm.split(':').map(Number);
  return Date.UTC(2026, mo - 1, d, h, mi) - 7 * H;
}
/** Thứ Hai 00:00 của tuần chứa t, theo giờ địa phương lệch tz giờ so với UTC (trả về "giờ treo tường" dạng ms). */
function weekStart(t: number, tz: number) {
  const day = Math.floor((t + tz * H) / D);
  const dow = (new Date(day * D).getUTCDay() + 6) % 7;
  return (day - dow) * D;
}
const pad = (n: number) => String(n).padStart(2, '0');
/** Nhãn dd/mm của một "giờ treo tường". */
const dm = (wall: number) => {
  const d = new Date(wall);
  return `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}`;
};
const DOW = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
/** Hiển thị thời điểm UTC theo giờ VN. */
const vnText = (t: number, withDow = false) => {
  const d = new Date(t + 7 * H);
  return `${withDow ? DOW[d.getUTCDay()] + ' ' : ''}${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
};

/** Thời điểm chạy báo cáo: thứ Hai 07/12 09:00 giờ VN. */
const NOW = vn('12-07 09:00');
const COL0 = Date.UTC(2026, 10, 2); // tuần 02/11 (giờ treo tường)
const N_COLS = 5;

interface U {
  id: string;
  at: string;
  /** Số event app_open theo tuần lịch (giờ VN), cột 0 = tuần 02/11. */
  act: number[];
  /** create_project và payment_succeeded (giờ VN). */
  cp: string[];
  pay: string[];
}

const USERS: U[] = [
  { id: 'u1', at: '11-02 06:30', act: [1, 1, 1, 0, 1], cp: ['11-02 09:00', '11-05 14:00'], pay: ['11-10 11:00'] },
  { id: 'u2', at: '11-03 14:00', act: [2, 4, 0, 0, 0], cp: ['11-04 10:00'], pay: ['11-06 16:00'] },
  { id: 'u3', at: '11-05 21:10', act: [1, 0, 1, 1, 0], cp: [], pay: [] },
  { id: 'u4', at: '11-09 10:00', act: [0, 2, 1, 1, 0], cp: ['11-10 09:00', '11-12 15:00', '11-13 08:30'], pay: [] },
  { id: 'u5', at: '11-11 08:00', act: [0, 1, 0, 0, 1], cp: ['11-20 10:00'], pay: [] },
  { id: 'u6', at: '11-15 23:40', act: [0, 1, 2, 0, 0], cp: ['11-16 21:00'], pay: ['11-25 09:00'] },
  { id: 'u7', at: '11-16 09:15', act: [0, 0, 1, 1, 1], cp: ['11-19 14:00'], pay: ['11-17 10:00'] },
  { id: 'u8', at: '11-18 13:00', act: [0, 0, 2, 0, 0], cp: ['11-18 15:00'], pay: [] },
  { id: 'u9', at: '11-23 10:30', act: [0, 0, 0, 1, 1], cp: [], pay: [] },
  { id: 'u10', at: '11-26 20:00', act: [0, 0, 0, 3, 0], cp: ['11-27 09:00'], pay: ['11-28 10:00', '11-28 10:05'] },
  { id: 'u11', at: '11-30 01:20', act: [0, 0, 0, 0, 1], cp: [], pay: [] },
];

interface Ev {
  u: string;
  t: number;
  col: number;
}
/** Sinh event app_open: tuần đăng ký thì 10 phút sau đăng ký; tuần khác từ thứ Tư 10:00. */
const EVENTS: Ev[] = USERS.flatMap((u) => {
  const signup = vn(u.at);
  const sCol = Math.round((weekStart(signup, 7) - COL0) / W);
  return u.act.flatMap((c, col) =>
    Array.from({ length: c }, (_, i) => {
      let t: number;
      if (u.id === 'u4' && col === 2) t = vn('11-16 02:00');
      else if (col === sCol) t = signup + 10 * 60_000 + i * D;
      else t = COL0 + col * W + (2 + i) * D + 10 * H - 7 * H;
      return { u: u.id, t, col };
    }),
  );
});
const SIGNUP: Record<string, number> = Object.fromEntries(USERS.map((u) => [u.id, vn(u.at)]));

const COHORT_TONE: Record<string, Tone> = {
  '26/10': 'danger',
  '02/11': 'app',
  '09/11': 'net',
  '16/11': 'dns',
  '23/11': 'hw',
  '30/11': 'kernel',
};
const toneOf = (wk: number): Tone => COHORT_TONE[dm(wk)] ?? 'muted';
const WEEKS = [1, 2, 4];

/* ---------------- Retention ---------------- */

interface Cell {
  active: number;
  users: string[];
  mature: boolean;
  pct: number | null;
}
interface RetModel {
  cohortOf: Record<string, number>;
  cohorts: { wk: number; users: string[]; cells: Record<number, Cell> }[];
  offsetOf: (e: Ev) => number;
  joinRows: number;
  w1: { num: number; den: number; simple: number };
}

function retention(trap: Trap): RetModel {
  const tz = trap === 'tz' ? 0 : 7;
  const thisWeek = weekStart(NOW, tz);
  const cohortOf: Record<string, number> = {};
  for (const u of USERS) cohortOf[u.id] = weekStart(SIGNUP[u.id], tz);
  const wks = [...new Set(Object.values(cohortOf))].sort((a, b) => a - b);
  const offsetOf = (e: Ev) => Math.round((weekStart(e.t, tz) - cohortOf[e.u]) / W);
  const cohorts = wks.map((wk) => {
    const users = USERS.filter((u) => cohortOf[u.id] === wk).map((u) => u.id);
    const cells: Record<number, Cell> = {};
    for (const n of WEEKS) {
      const evs = EVENTS.filter((e) => cohortOf[e.u] === wk && offsetOf(e) === n);
      const act = [...new Set(evs.map((e) => e.u))];
      const active = trap === 'events' ? evs.length : act.length;
      const mature = wk + (n + 1) * W <= thisWeek;
      cells[n] = { active, users: act, mature, pct: mature || trap === 'guard' ? Math.round((100 * active) / users.length) : null };
    }
    return { wk, users, cells };
  });
  const counted = cohorts.filter((c) => c.cells[1].pct !== null);
  const num = counted.reduce((a, c) => a + c.cells[1].active, 0);
  const den = counted.reduce((a, c) => a + c.users.length, 0);
  const simple = counted.length ? counted.reduce((a, c) => a + (c.cells[1].pct ?? 0), 0) / counted.length : 0;
  return { cohortOf, cohorts, offsetOf, joinRows: EVENTS.length, w1: { num, den, simple } };
}

/* ---------------- Funnel ---------------- */

interface FU {
  id: string;
  signup: number;
  inS: boolean;
  cps: number[];
  validCp: number[];
  lateCp: number[];
  act: number | null;
  pays: number[];
  validPay: number[];
  beforeAct: number[];
  paid: boolean;
  actRows: number;
  payRows: number;
}
interface FunModel {
  users: FU[];
  s: number;
  a: number;
  p: number;
}

function funnel(trap: Trap): FunModel {
  const start = trap === 'tz' ? Date.UTC(2026, 10, 2) : vn('11-02 00:00');
  const end = trap === 'tz' ? Date.UTC(2026, 10, 30) : vn('11-30 00:00');
  const noGuard = trap === 'guard';
  const users = USERS.map((u): FU => {
    const signup = vn(u.at);
    const inS = signup >= start && signup < end;
    const cps = u.cp.map(vn);
    const pays = u.pay.map(vn);
    const validCp = cps.filter((t) => t >= signup && (noGuard || t < signup + 7 * D));
    const lateCp = cps.filter((t) => t >= signup + 7 * D);
    const act = validCp.length ? Math.min(...validCp) : null;
    const validPay =
      act === null ? [] : pays.filter((t) => t >= (noGuard ? signup : act) && (noGuard || t < signup + 30 * D));
    const beforeAct = act === null ? [] : pays.filter((t) => t < act);
    const payRows = validCp.reduce((a, c) => a + pays.filter((p) => p >= c && p < signup + 30 * D).length, 0);
    return {
      id: u.id,
      signup,
      inS,
      cps,
      validCp,
      lateCp,
      act,
      pays,
      validPay,
      beforeAct,
      paid: validPay.length > 0,
      actRows: validCp.length,
      payRows,
    };
  });
  const S = users.filter((u) => u.inS);
  const a = trap === 'events' ? S.reduce((x, u) => x + u.actRows, 0) : S.filter((u) => u.act !== null).length;
  const p = trap === 'events' ? S.reduce((x, u) => x + u.payRows, 0) : S.filter((u) => u.paid).length;
  return { users, s: S.length, a, p };
}

/* ---------------- SQL ---------------- */

const RET_SQL = `-- Retention W1/W2/W4 theo cohort tuần đăng ký (giờ Việt Nam)
WITH cohort AS (
  SELECT id AS user_id,
         date_trunc('week', created_at AT TIME ZONE 'Asia/Ho_Chi_Minh') AS cohort_week
  FROM users
),
size AS (
  SELECT cohort_week, COUNT(*) AS users
  FROM cohort GROUP BY cohort_week
),
activity AS (
  SELECT c.cohort_week, e.user_id,
         (date_trunc('week', e.ts AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
          - c.cohort_week::date) / 7 AS week_n
  FROM cohort c
  JOIN events e ON e.user_id = c.user_id AND e.name = 'app_open'
),
ret AS (
  SELECT cohort_week, week_n, COUNT(DISTINCT user_id) AS active
  FROM activity GROUP BY cohort_week, week_n
),
cells AS (
  SELECT s.cohort_week, n.week_n, s.users,
         CASE WHEN s.cohort_week + (n.week_n + 1) * INTERVAL '1 week'
                   <= date_trunc('week', now() AT TIME ZONE 'Asia/Ho_Chi_Minh')
              THEN ROUND(100.0 * COALESCE(r.active, 0) / s.users)
         END AS pct                       -- NULL = tuần đó chưa trôi qua hết
  FROM size s
  CROSS JOIN (VALUES (1), (2), (4)) AS n(week_n)
  LEFT JOIN ret r ON r.cohort_week = s.cohort_week AND r.week_n = n.week_n
)
SELECT cohort_week::date AS cohort, users,
       MAX(pct) FILTER (WHERE week_n = 1) AS w1,
       MAX(pct) FILTER (WHERE week_n = 2) AS w2,
       MAX(pct) FILTER (WHERE week_n = 4) AS w4
FROM cells
GROUP BY cohort_week, users
ORDER BY cohort;
`;

const FUN_SQL = `-- Funnel tháng 11: đăng ký → kích hoạt (≤ 7 ngày) → trả tiền (sau kích hoạt, ≤ 30 ngày)
WITH s AS (
  SELECT id AS user_id, created_at AS signup_at
  FROM users
  WHERE created_at >= TIMESTAMPTZ '2026-11-02 00:00+07'
    AND created_at <  TIMESTAMPTZ '2026-11-30 00:00+07'
),
a AS (                      -- lần kích hoạt ĐẦU TIÊN của mỗi user
  SELECT s.user_id, s.signup_at, MIN(e.ts) AS activated_at
  FROM s
  JOIN events e ON e.user_id = s.user_id
   AND e.name = 'create_project'
   AND e.ts >= s.signup_at
   AND e.ts <  s.signup_at + INTERVAL '7 days'
  GROUP BY s.user_id, s.signup_at
),
p AS (                      -- trả tiền SAU khi kích hoạt
  SELECT a.user_id, MIN(e.ts) AS paid_at
  FROM a
  JOIN events e ON e.user_id = a.user_id
   AND e.name = 'payment_succeeded'
   AND e.ts >= a.activated_at
   AND e.ts <  a.signup_at + INTERVAL '30 days'
  GROUP BY a.user_id
)
SELECT (SELECT COUNT(*) FROM s) AS signed_up,
       (SELECT COUNT(*) FROM a) AS activated,
       (SELECT COUNT(*) FROM p) AS paid;
`;

/** Tạo tham chiếu dòng: tìm dòng đầu tiên chứa từng đoạn (khoảng: [đầu, cuối]). */
function lines(file: string, src: string, ...parts: (string | [string, string])[]) {
  const ls = src.split('\n');
  const find = (needle: string, from = 0) => {
    const i = ls.findIndex((l, k) => k >= from && l.includes(needle));
    if (i < 0) throw new Error(`không thấy "${needle}" trong ${file}`);
    return i + 1;
  };
  return `${file}:${parts
    .map((p) => {
      if (typeof p === 'string') return String(find(p));
      const a = find(p[0]);
      return `${a}-${find(p[1], a - 1)}`;
    })
    .join(',')}`;
}
const R = (...p: (string | [string, string])[]) => lines('retention.sql', RET_SQL, ...p);
const F = (...p: (string | [string, string])[]) => lines('funnel.sql', FUN_SQL, ...p);

/* ---------------- State ---------------- */

interface S {
  mode: Mode;
  /** Ô pipeline đang chạy (-1: chưa). */
  phase: number;
  showEvents: boolean;
  showCohort: boolean;
  showOffset: boolean;
  showSize: boolean;
  /** Số hàng pivot đã điền. */
  filled: number;
  focusCohort: number | null;
  focusUsers: string[];
  markImmature: boolean;
  /** Đã sửa bẫy: hiển thị kết quả của câu đúng. */
  fixed: boolean;
  stats: { k: string; v: string; tone?: Tone }[];
  snippet: string;
  /** Funnel */
  showS: boolean;
  revealed: string[];
  barsDone: boolean;
}

const TRAP_LABEL: Record<Trap, string> = {
  none: 'câu đúng',
  events: 'bẫy: COUNT(*) sau JOIN',
  tz: 'bẫy: mốc thời gian theo UTC',
  guard: 'bẫy: bỏ điều kiện',
};

function parse(inputs: Record<string, unknown>) {
  const mode: Mode = inputs.mode === 'funnel' ? 'funnel' : 'retention';
  const t = String(inputs.trap ?? 'none');
  const trap: Trap = t === 'events' || t === 'tz' || t === 'guard' ? t : 'none';
  return { mode, trap };
}

const pct = (a: number, b: number) => (b ? Math.round((100 * a) / b) : 0);

function build(inputs: Record<string, unknown>) {
  const { mode, trap } = parse(inputs);
  const r = recorder<S>({
    mode,
    phase: -1,
    showEvents: false,
    showCohort: false,
    showOffset: false,
    showSize: false,
    filled: 0,
    focusCohort: null,
    focusUsers: [],
    markImmature: false,
    fixed: false,
    stats: [],
    snippet: '',
    showS: false,
    revealed: [],
    barsDone: false,
  });
  if (mode === 'retention') buildRetention(r, trap);
  else buildFunnel(r, trap);
  return r.frames;
}

type Rec = ReturnType<typeof recorder<S>>;

function buildRetention(r: Rec, trap: Trap) {
  const M = retention(trap);
  const OK = retention('none');
  const tzWrong = trap === 'tz';
  const movedUsers = USERS.filter((u) => M.cohortOf[u.id] !== OK.cohortOf[u.id]).map((u) => u.id);

  r.step(
    {
      title: 'Câu hỏi của team sản phẩm',
      note: (
        <>
          <p>
            Thứ Hai, PM nhắn: <i>"User đăng ký tuần này còn quay lại ở tuần 1, tuần 2, tuần 4 không? Bản onboarding mới ra ngày 16/11 có giúp
            gì không?"</i> Đây là bài toán <b>retention theo cohort</b>: chia user theo tuần đăng ký (cohort), rồi với mỗi cohort đếm bao nhiêu
            phần trăm còn hoạt động ở các tuần sau.
          </p>
          <p>
            Production có khoảng 48.000 đăng ký mỗi tháng và 120 triệu event. Trên sân khấu ta dùng mẫu thu nhỏ: 11 user, 33 event{' '}
            <code>app_open</code>, báo cáo chạy lúc <b>T2 07/12 09:00 giờ VN</b>. Logic SQL y hệt bản thật.
          </p>
        </>
      ),
      code: R('-- Retention'),
      log: log.app('PM: retention W1/W2/W4 theo cohort tuần đăng ký?'),
    },
    (x) => {
      x.snippet = '-- retention W1/W2/W4 theo cohort tuần đăng ký';
      x.stats = [{ k: 'chạy lúc', v: 'T2 07/12 09:00 (VN)' }];
    },
  );

  r.step(
    {
      title: 'Dữ liệu: bảng users và events',
      note: (
        <>
          <p>
            <code>users(id, created_at timestamptz)</code> và <code>events(user_id, name, ts timestamptz)</code>. Cột{' '}
            <code>timestamptz</code> lưu một thời điểm tuyệt đối (PostgreSQL giữ bên trong dạng UTC). Lưới bên trái là sự thật nhìn theo giờ
            VN: mỗi hàng một user, mỗi cột một tuần lịch (thứ Hai đến Chủ nhật), số trong ô là số lần mở app trong tuần đó.
          </p>
          <p className="muted">
            Nhìn lưới đã thấy u2 mở app 4 lần ở tuần 09/11, nhưng 4 lần đó vẫn chỉ là <b>một người</b> quay lại. Nhớ chi tiết này.
          </p>
        </>
      ),
      code: R(['FROM users', 'FROM users']),
      log: log.os(`users: ${USERS.length} hàng · events app_open: ${EVENTS.length} hàng`),
    },
    (x) => {
      x.showEvents = true;
      x.stats = [
        { k: 'users', v: String(USERS.length) },
        { k: 'events app_open', v: String(EVENTS.length) },
      ];
    },
  );

  r.step({
    title: 'Định nghĩa trước khi viết SQL',
    note: (
      <>
        <p>
          Hai người cùng nói "retention tuần 1" có thể đang đo hai thứ khác nhau. Chốt định nghĩa với PM trước, ghi vào đầu file SQL:
        </p>
        <ul>
          <li>
            <b>Cohort</b> = tuần lịch (T2–CN, giờ VN) chứa thời điểm đăng ký.
          </li>
          <li>
            <b>Còn ở tuần n</b> = có ít nhất một <code>app_open</code> trong tuần lịch thứ n sau tuần đăng ký.
          </li>
          <li>
            <b>Retention</b> = số <b>user</b> (không phải số event) còn ở tuần n chia cho số user của cohort.
          </li>
        </ul>
        <p className="muted">
          Cách khác là "N ngày kể từ lúc đăng ký" (rolling). Cách nào cũng được, miễn là cả công ty dùng một cách.
        </p>
      </>
    ),
    code: R('-- Retention'),
  });

  r.step(
    {
      title: '1. cohort: date_trunc gán tuần đăng ký',
      note: tzWrong ? (
        <>
          <p>
            Câu đang chạy viết <code>date_trunc('week', created_at)</code>. Phiên kết nối có <code>TimeZone = UTC</code> (mặc định của đa số
            image Docker), nên tuần được cắt theo <b>giờ UTC</b>, lệch 7 tiếng so với giờ VN.
          </p>
          <p>
            Hậu quả: {movedUsers.join(', ')} bị gán sai cohort. u1 đăng ký 06:30 sáng thứ Hai 02/11 giờ VN, tức 23:30 Chủ nhật 01/11 UTC, nên
            rơi vào một cohort ma <b>26/10</b>. u11 đăng ký 01:20 sáng 30/11 giờ VN lại bị kéo về cohort 23/11.
          </p>
        </>
      ) : (
        <>
          <p>
            <code>created_at AT TIME ZONE 'Asia/Ho_Chi_Minh'</code> đổi thời điểm tuyệt đối thành giờ treo tường ở VN, rồi{' '}
            <code>date_trunc('week', …)</code> cắt về 00:00 thứ Hai (tuần ISO bắt đầu từ thứ Hai). Mỗi user nhận một <code>cohort_week</code>.
          </p>
          <p>Năm cohort xuất hiện: 02/11, 09/11, 16/11, 23/11 và 30/11. Màu của tên user trên lưới là màu cohort.</p>
        </>
      ),
      code: R(['WITH cohort AS', 'FROM users']),
      log: tzWrong ? log.warn(`cohort lệch: ${movedUsers.join(', ')} (cắt tuần theo UTC)`) : log.ok(`${M.cohorts.length} cohort theo giờ VN`),
    },
    (x) => {
      x.phase = 0;
      x.showCohort = true;
      x.focusUsers = tzWrong ? movedUsers : [];
      x.snippet = tzWrong
        ? "date_trunc('week', created_at)   -- TimeZone của phiên = UTC"
        : "date_trunc('week', created_at AT TIME ZONE 'Asia/Ho_Chi_Minh') AS cohort_week";
    },
  );

  r.step(
    {
      title: 'Múi giờ: user nằm sát nửa đêm thứ Hai',
      note: (
        <>
          <p>
            Lệch múi giờ chỉ ảnh hưởng những thời điểm nằm trong 7 tiếng quanh mốc 00:00 thứ Hai, nhưng với 48.000 đăng ký mỗi tháng thì đó là
            hàng nghìn người. Ba ca nhạy cảm trên lưới: <b>u1</b> (T2 06:30), <b>u11</b> (T2 01:20) và event của <b>u4</b> lúc T2 16/11 02:00.
          </p>
          {tzWrong ? (
            <p>
              Theo UTC, event 02:00 của u4 thuộc tuần 09/11, tức tuần đăng ký của u4, nên u4 <b>mất</b> lần quay lại ở tuần 1. Cùng một dữ liệu,
              con số W1 của cohort 09/11 tụt xuống chỉ vì múi giờ.
            </p>
          ) : (
            <p>
              Với <code>AT TIME ZONE</code>, event đó nằm trong tuần 16/11 (tuần 1 của u4). Đặt múi giờ ngay trong SQL thay vì tin vào cấu hình
              phiên: cùng một câu chạy từ psql trên laptop, từ Metabase hay từ job cron trong container sẽ ra cùng kết quả.
            </p>
          )}
        </>
      ),
      code: R("date_trunc('week', created_at"),
      log: log.os('SHOW TimeZone; -- psql laptop: Asia/Saigon · container: UTC'),
    },
    (x) => {
      x.focusUsers = ['u1', 'u4', 'u11'];
    },
  );

  const sizesText = M.cohorts.map((c) => `${dm(c.wk)}: ${c.users.length}`).join(' · ');
  r.step(
    {
      title: '2. size: đếm user của mỗi cohort',
      note: (
        <>
          <p>
            <code>COUNT(*)</code> trên CTE <code>cohort</code> là an toàn vì mỗi user đúng một hàng. Đây là mẫu số của mọi ô phần trăm:{' '}
            {sizesText}.
          </p>
          <p className="muted">
            Kiểm tra chéo đầu tiên: tổng các cohort phải bằng số user trong bảng ({USERS.length}). Lệch là có user bị nhân đôi hoặc bị rơi mất ở
            bước gán cohort.
          </p>
        </>
      ),
      code: R(['size AS', 'FROM cohort GROUP BY']),
      log: log.app(`size → ${sizesText}`),
    },
    (x) => {
      x.phase = 1;
      x.showSize = true;
      x.focusUsers = [];
      x.snippet = 'SELECT cohort_week, COUNT(*) AS users FROM cohort GROUP BY cohort_week';
      x.stats = [
        { k: 'Σ users các cohort', v: `${USERS.length} = ${USERS.length} ✓`, tone: 'ok' },
        { k: 'events app_open', v: String(EVENTS.length) },
      ];
    },
  );

  r.step(
    {
      title: '3. JOIN events: mỗi event thành một hàng',
      note: (
        <>
          <p>
            Ghép <code>cohort</code> với <code>events</code> theo <code>user_id</code>: quan hệ một-nhiều, nên kết quả có{' '}
            <b>{M.joinRows} hàng</b> cho {USERS.length} user. u2 xuất hiện 6 lần, u10 3 lần. JOIN đã "nhân dòng".
          </p>
          <p>
            Nhân dòng không sai, nó là bản chất của JOIN một-nhiều (bài <a href="#/lesson/sql-joins">SQL JOIN</a>). Sai là khi sau đó đếm
            hàng và gọi đó là số người. Lọc <code>e.name = 'app_open'</code> ngay trong điều kiện JOIN để không kéo theo event khác.
          </p>
        </>
      ),
      code: R(['FROM cohort c', "JOIN events e"]),
      log: log.os(`Hash Join → ${M.joinRows} hàng (${USERS.length} user)`),
    },
    (x) => {
      x.phase = 2;
      x.snippet = "FROM cohort c JOIN events e ON e.user_id = c.user_id AND e.name = 'app_open'";
      x.stats = [
        { k: 'Σ users các cohort', v: String(USERS.length) },
        { k: 'hàng sau JOIN', v: `${M.joinRows} (≠ số user)`, tone: 'kernel' },
      ];
    },
  );

  r.step(
    {
      title: '4. week_n: event rơi vào tuần thứ mấy',
      note: (
        <>
          <p>
            Cắt thời điểm event về thứ Hai của tuần đó (cùng múi giờ với cohort!), trừ cho <code>cohort_week</code>, chia 7:{' '}
            <code>week_n = 0</code> là tuần đăng ký, <code>1</code> là tuần kế tiếp… Trên lưới, mỗi ô giờ ghi <b>+n</b>.
          </p>
          <p>
            Ô có màu là ô PM hỏi (n = 1, 2, 4). Phép trừ <code>date - date</code> trong PostgreSQL ra số ngày nguyên, chia 7 luôn chẵn vì cả hai
            đều là thứ Hai.
          </p>
          {tzWrong && (
            <p>
              Với UTC, ô của u1 ở tuần 02/11 thành <b>+1</b> (cohort ma 26/10) và event 02:00 của u4 thành <b>+0</b>: cả hàng của họ lệch.
            </p>
          )}
        </>
      ),
      code: R(['(date_trunc(\'week\', e.ts', '- c.cohort_week::date']),
      log: log.app('week_n = (tuần của event − tuần đăng ký) / 7'),
    },
    (x) => {
      x.phase = 3;
      x.showOffset = true;
      x.snippet = tzWrong
        ? "(date_trunc('week', e.ts)::date - c.cohort_week::date) / 7 AS week_n   -- UTC"
        : "(date_trunc('week', e.ts AT TIME ZONE 'Asia/Ho_Chi_Minh')::date - c.cohort_week::date) / 7";
    },
  );

  r.step(
    {
      title: trap === 'events' ? '5. COUNT(*): đếm hàng, tưởng là đếm người' : '5. COUNT(DISTINCT user_id) cho mỗi ô',
      note:
        trap === 'events' ? (
          <>
            <p>
              Câu đang chạy viết <code>COUNT(*) AS active</code>. Sau JOIN, mỗi hàng là một event, nên ô (02/11, tuần 1) nhận{' '}
              <b>{M.cohorts[0].cells[1].active}</b> (u1 mở 1 lần, u2 mở 4 lần) dù chỉ có 2 người quay lại. Retention vượt 100% là dấu hiệu chắc
              chắn, nhưng thường lỗi tinh vi hơn: user "nghiện" làm phồng con số mà không ai để ý.
            </p>
          </>
        ) : (
          <>
            <p>
              <code>COUNT(DISTINCT user_id)</code> theo (cohort, week_n): mỗi người chỉ được tính một lần dù mở app 4 lần. Đây là chỗ biến "số
              hàng" trở lại thành "số người".
            </p>
            <p className="muted">
              Trên bảng lớn, DISTINCT tốn bộ nhớ (phải băm hoặc sắp xếp). Nếu chỉ cần xu hướng, nhiều kho dữ liệu có hàm đếm gần đúng
              HyperLogLog sai số khoảng 1–2%.
            </p>
          </>
        ),
      code: R(['ret AS', 'FROM activity GROUP BY']),
      log: trap === 'events' ? log.warn('COUNT(*) đếm event, không đếm user') : log.ok('COUNT(DISTINCT user_id): 1 người = 1'),
    },
    (x) => {
      x.phase = 4;
      x.snippet =
        trap === 'events'
          ? 'SELECT cohort_week, week_n, COUNT(*) AS active   -- đếm hàng sau JOIN'
          : 'SELECT cohort_week, week_n, COUNT(DISTINCT user_id) AS active FROM activity GROUP BY 1, 2';
    },
  );

  const cellText = (c: Cell, n: number) =>
    c.pct === null ? `W${n} chưa đủ tuổi` : `W${n} ${c.active}/${'{size}'} = ${c.pct}%`;
  M.cohorts.forEach((c, i) => {
    const size = c.users.length;
    const parts = WEEKS.map((n) => cellText(c.cells[n], n).replace('{size}', String(size)));
    const immature = WEEKS.filter((n) => !c.cells[n].mature);
    const who = (n: number) => (c.cells[n].users.length ? c.cells[n].users.join(', ') : 'không ai');
    r.step(
      {
        title: `6. Cohort ${dm(c.wk)}: ${size} user`,
        note: (
          <>
            <p>
              Cohort {dm(c.wk)} gồm {c.users.join(', ')}. Tuần 1: {who(1)} quay lại; tuần 2: {who(2)}; tuần 4: {who(4)}.{' '}
              {trap === 'events' && c.cells[1].active !== c.cells[1].users.length && (
                <>
                  Nhưng ô W1 ghi {c.cells[1].active} vì đang đếm event, ra <b>{c.cells[1].pct}%</b>.{' '}
                </>
              )}
            </p>
            {immature.length > 0 && (
              <p>
                {trap === 'guard' ? (
                  <>
                    Tuần {immature.map((n) => n).join(', ')} của cohort này <b>chưa trôi qua hết</b> (hôm nay mới 07/12), nhưng câu đang chạy bỏ
                    điều kiện tuổi nên ghi <b>0%</b>. Đọc lướt sẽ tưởng user bỏ đi hết.
                  </>
                ) : (
                  <>
                    Tuần {immature.join(', ')} của cohort này chưa trôi qua hết, ô để <b>—</b> (NULL) thay vì 0%.
                  </>
                )}
              </p>
            )}
          </>
        ),
        code: R(['cells AS', 'END AS pct']),
        log: log.app(`${dm(c.wk)} · ${parts.join(' · ')}`),
      },
      (x) => {
        x.phase = 5;
        x.filled = i + 1;
        x.focusCohort = c.wk;
        x.snippet = `cohort ${dm(c.wk)}: ${parts.join('   ')}`;
      },
    );
  });

  const okW1 = OK.w1;
  r.step(
    {
      title: 'Cohort chưa đủ tuổi: NULL, không phải 0%',
      note:
        trap === 'guard' ? (
          <>
            <p>
              Các ô tô đỏ là những tuần <b>chưa xảy ra xong</b>. Câu lỗi không có điều kiện tuổi nên tính 0 user / size = 0%. Biểu đồ đường của
              PM sẽ cắm đầu ở các cohort mới nhất, và ai đó sẽ kết luận "onboarding mới làm hỏng retention".
            </p>
            <p>
              Sửa: một ô chỉ có giá trị khi <code>cohort_week + (n + 1) tuần ≤ thứ Hai tuần này</code>. Ngược lại trả NULL, hiển thị là ô trống.
            </p>
          </>
        ) : (
          <>
            <p>
              Ô tuần n của cohort chỉ có nghĩa khi tuần đó đã trôi qua <b>trọn vẹn</b>. Hôm nay T2 07/12, nên cohort 09/11 chưa có W4 (tuần
              07/12 mới bắt đầu), cohort 23/11 mới có W1, cohort 30/11 chưa có gì.
            </p>
            <p>
              Điều kiện <code>CASE WHEN cohort_week + (n + 1) * INTERVAL '1 week' ≤ date_trunc('week', now() …)</code> trả NULL cho ô chưa đủ
              tuổi. Biểu đồ vẽ NULL thành khoảng trống, không vẽ thành cú rơi xuống 0.
            </p>
          </>
        ),
      code: R(["CASE WHEN s.cohort_week", 'END AS pct']),
      log: trap === 'guard' ? log.warn('ô chưa đủ tuổi bị tính 0%') : log.ok('ô chưa đủ tuổi → NULL'),
    },
    (x) => {
      x.phase = 5;
      x.focusCohort = null;
      x.markImmature = true;
      x.snippet = "CASE WHEN cohort_week + (n + 1) * INTERVAL '1 week' <= date_trunc('week', now() AT TIME ZONE …) THEN … END";
    },
  );

  r.step(
    {
      title: 'W1 trung bình: cộng người, đừng cộng phần trăm',
      note: (
        <>
          <p>
            PM muốn một con số cho slide: "W1 tháng 11". Cộng user quay lại rồi chia tổng size của các cohort <b>đã đủ tuổi</b>:{' '}
            {M.w1.num}/{M.w1.den} = <b>{pct(M.w1.num, M.w1.den)}%</b>. Lấy trung bình các phần trăm ({M.w1.simple.toFixed(1)}%) thì cohort 2
            người nặng ngang cohort 3 người.
          </p>
          {trap !== 'none' && (
            <p>
              Với câu đúng, con số là {okW1.num}/{okW1.den} = <b>{pct(okW1.num, okW1.den)}%</b>. Bẫy đang bật làm nó thành{' '}
              {pct(M.w1.num, M.w1.den)}%.
            </p>
          )}
        </>
      ),
      code: R(['SELECT cohort_week::date', 'ORDER BY cohort']),
      log: log.app(`W1 có trọng số = ${M.w1.num}/${M.w1.den} = ${pct(M.w1.num, M.w1.den)}%`),
    },
    (x) => {
      x.markImmature = false;
      x.stats = [
        { k: 'W1 có trọng số', v: `${M.w1.num}/${M.w1.den} = ${pct(M.w1.num, M.w1.den)}%`, tone: trap === 'none' ? 'ok' : 'danger' },
        { k: 'TB các phần trăm', v: `${M.w1.simple.toFixed(1)}%` },
      ];
      x.snippet = 'SUM(active) / SUM(users) trên các cohort đã đủ tuổi, không phải AVG(pct)';
    },
  );

  if (trap !== 'none') {
    const fixText: Record<Exclude<Trap, 'none'>, ReactNode> = {
      events: (
        <>
          Đổi <code>COUNT(*)</code> thành <code>COUNT(DISTINCT user_id)</code>. Mọi ô quay về ≤ 100%.
        </>
      ),
      tz: (
        <>
          Thêm <code>AT TIME ZONE 'Asia/Ho_Chi_Minh'</code> vào <b>cả ba</b> chỗ gọi <code>date_trunc</code> (users, events và{' '}
          <code>now()</code>). Cohort ma 26/10 biến mất, u4 lấy lại tuần 1.
        </>
      ),
      guard: (
        <>
          Thêm <code>CASE WHEN … THEN … END</code> theo tuổi cohort. Ô chưa trôi qua hết thành NULL thay vì 0%.
        </>
      ),
    };
    r.step(
      {
        title: 'Sửa bẫy và so lại',
        note: (
          <>
            <p>{fixText[trap]}</p>
            <p>
              Bảng bên phải giờ là kết quả của câu đúng. W1 có trọng số: {pct(M.w1.num, M.w1.den)}% → <b>{pct(okW1.num, okW1.den)}%</b>. Lưu một
              bản "đáp án" cho tập dữ liệu nhỏ như thế này làm test: đổi SQL mà kết quả lệch là biết ngay.
            </p>
          </>
        ),
        code: R(['WITH cohort AS', 'ORDER BY cohort']),
        log: log.ok(`đã sửa: W1 = ${pct(okW1.num, okW1.den)}%`),
      },
      (x) => {
        x.fixed = true;
        x.focusUsers = [];
        x.stats = [
          { k: 'W1 có trọng số', v: `${okW1.num}/${okW1.den} = ${pct(okW1.num, okW1.den)}%`, tone: 'ok' },
          { k: 'trước khi sửa', v: `${pct(M.w1.num, M.w1.den)}%`, tone: 'danger' },
        ];
        x.snippet = 'COUNT(DISTINCT user_id) · AT TIME ZONE ở mọi date_trunc · NULL cho ô chưa đủ tuổi';
      },
    );
  } else {
    r.step(
      {
        title: 'Ba bẫy câu này đã tránh',
        note: (
          <>
            <ul>
              <li>
                <b>Đếm event thay vì user</b>: dùng <code>COUNT(DISTINCT user_id)</code> sau JOIN.
              </li>
              <li>
                <b>Múi giờ</b>: <code>AT TIME ZONE</code> ở mọi <code>date_trunc</code>, kể cả <code>now()</code>.
              </li>
              <li>
                <b>Cohort chưa đủ tuổi</b>: trả NULL, không trả 0%.
              </li>
            </ul>
            <p className="muted">Chọn từng bẫy ở tab Thử nghiệm để xem bảng bị méo thế nào.</p>
          </>
        ),
        code: R(['WITH cohort AS', 'ORDER BY cohort']),
      },
      (x) => {
        x.snippet = 'COUNT(DISTINCT user_id) · AT TIME ZONE ở mọi date_trunc · NULL cho ô chưa đủ tuổi';
      },
    );
  }

  r.step(
    {
      title: 'Đọc kết quả cho team sản phẩm',
      note: (
        <>
          <p>
            Đọc theo <b>hàng</b>: một cohort sống sót thế nào qua thời gian (02/11: 67% → 67% → 33%). Đọc theo <b>cột</b>: các cohort mới có
            giữ chân tốt hơn cohort cũ không (W1: 67%, 67%, 50%, 50%). Cột mới là câu trả lời cho "onboarding ngày 16/11 có giúp không".
          </p>
          <p>
            Với 2–3 user mỗi cohort, chênh 67% và 50% chỉ là một người: nhiễu. Ở quy mô thật, mỗi cohort khoảng 11.000 user, chênh 3 điểm phần
            trăm mới đáng bàn. Ghi kèm cỡ cohort cạnh mỗi con số để người đọc tự cân.
          </p>
        </>
      ),
      code: R(['SELECT cohort_week::date', 'ORDER BY cohort']),
    },
    (x) => {
      x.phase = 5;
      x.fixed = true;
    },
  );

  r.step(
    {
      title: 'Tự kiểm chứng trước khi gửi số',
      note: (
        <>
          <p>Ba truy vấn đối chiếu nhanh, chạy trước khi dán số vào slide:</p>
          <ul>
            <li>
              <code>SELECT SUM(users) FROM size</code> bằng <code>SELECT COUNT(*) FROM users</code> trong cùng khoảng thời gian.
            </li>
            <li>
              Không ô nào &gt; 100%: <code>SELECT * FROM cells WHERE pct &gt; 100</code> phải rỗng.
            </li>
            <li>
              Kiểm tay một người: <code>SELECT ts AT TIME ZONE 'Asia/Ho_Chi_Minh' FROM events WHERE user_id = 'u4' ORDER BY ts</code>, rồi tự đặt
              vào lưới.
            </li>
          </ul>
        </>
      ),
      code: R(['size AS', 'FROM cohort GROUP BY']),
      log: log.os('SELECT SUM(users) FROM size → 11 ✓'),
    },
    (x) => {
      x.stats = [
        { k: 'Σ users = COUNT(users)', v: '11 = 11 ✓', tone: 'ok' },
        { k: 'ô > 100%', v: '0 ✓', tone: 'ok' },
      ];
    },
  );

  r.step(
    {
      title: 'Chạy trên 120 triệu event',
      note: (
        <>
          <p>
            Câu này quét toàn bộ <code>events</code> mỗi lần mở dashboard. Trên Postgres OLTP, nó tranh I/O với API. Ba cách phổ biến:
          </p>
          <ul>
            <li>
              Bảng tóm tắt <code>user_week_active(user_id, week)</code> cập nhật mỗi đêm: 120 triệu event thành vài trăm nghìn hàng.
            </li>
            <li>
              Index <code>(name, ts)</code> hoặc BRIN trên <code>ts</code> nếu bảng chỉ ghi thêm theo thời gian.
            </li>
            <li>
              Đưa sang kho cột (ClickHouse, BigQuery): chỉ đọc 3 cột cần thiết (bài <a href="#/lesson/olap-columnar">OLAP & lưu trữ cột</a>).
            </li>
          </ul>
        </>
      ),
      code: R(['activity AS', "JOIN events e"]),
      log: log.os('EXPLAIN (ANALYZE, BUFFERS) … → Seq Scan on events'),
    },
    (x) => {
      x.phase = 2;
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Retention theo cohort = <b>gán cohort</b> (date_trunc theo đúng múi giờ) → <b>JOIN events</b> → <b>week_n</b> →{' '}
            <b>COUNT(DISTINCT user)</b> → <b>pivot</b> có điều kiện tuổi. Mỗi bước có một bẫy riêng, và cả ba bẫy đều cho ra con số trông rất
            hợp lý.
          </p>
          <p className="muted">
            Thử ở tab Thử nghiệm: chuyển sang <b>Funnel</b>, hoặc bật từng bẫy để xem ô nào bị méo.
          </p>
        </>
      ),
      code: R(['WITH cohort AS', 'ORDER BY cohort']),
      log: log.ok('Retention xong'),
    },
    (x) => {
      x.phase = -1;
    },
  );
}

function funNote(u: FU, trap: Trap): ReactNode {
  const days = (t: number) => Math.round((t - u.signup) / D);
  const parts: ReactNode[] = [];
  if (u.cps.length === 0) {
    parts.push(
      <>
        {u.id} đăng ký lúc {vnText(u.signup)} nhưng <b>chưa từng tạo dự án</b>. Dừng ở bước 1. Đây là nhóm onboarding cần gọi điện hỏi.
      </>,
    );
  } else if (u.validCp.length === 0 && u.lateCp.length) {
    parts.push(
      <>
        {u.id} tạo dự án lúc {vnText(u.lateCp[0])}, <b>{days(u.lateCp[0])} ngày</b> sau đăng ký: ngoài cửa sổ 7 ngày nên không tính là kích
        hoạt.
      </>,
    );
  } else {
    parts.push(
      <>
        {u.id} tạo dự án lần đầu lúc {vnText(u.act!)}
        {u.validCp.length > 1 && (
          <>
            {' '}
            và thêm {u.validCp.length - 1} lần nữa;{' '}
            {trap === 'events' ? (
              <>
                COUNT(*) đếm thành <b>{u.validCp.length} hàng</b>
              </>
            ) : (
              <>
                <code>MIN(e.ts)</code> gom về một hàng
              </>
            )}
          </>
        )}
        {trap === 'guard' && u.lateCp.length > 0 && u.act !== null && u.act >= u.signup + 7 * D && <> (trễ {days(u.act)} ngày, câu lỗi vẫn tính)</>}
        .
      </>,
    );
    if (u.pays.length === 0) parts.push(<> Chưa trả tiền: dừng ở bước kích hoạt.</>);
    else if (u.beforeAct.length && !u.validPay.some((p) => p >= u.act!)) {
      parts.push(
        trap === 'guard' ? (
          <>
            {' '}
            Thanh toán lúc {vnText(u.pays[0])} xảy ra <b>trước</b> khi kích hoạt (sales chốt hợp đồng trước), câu lỗi bỏ điều kiện thứ tự nên
            vẫn tính là "đi hết funnel".
          </>
        ) : (
          <>
            {' '}
            Thanh toán lúc {vnText(u.pays[0])} xảy ra <b>trước</b> khi kích hoạt (sales chốt hợp đồng trước). Điều kiện{' '}
            <code>e.ts &gt;= a.activated_at</code> loại nó: người này không đi qua funnel theo thứ tự.
          </>
        ),
      );
    } else if (u.validPay.length) {
      parts.push(
        <>
          {' '}
          Trả tiền lúc {vnText(u.validPay[0])}
          {u.pays.length > 1 ? (
            trap === 'events' ? (
              <>
                ; có {u.pays.length} event thanh toán, JOIN nhân thành <b>{u.payRows} hàng</b>
              </>
            ) : (
              <>; có {u.pays.length} event thanh toán (mua thêm seat) nhưng vẫn là một người</>
            )
          ) : trap === 'events' && u.payRows > 1 ? (
            <>
              ; JOIN với {u.validCp.length} hàng kích hoạt nhân thành <b>{u.payRows} hàng</b>
            </>
          ) : null}
          . Đi đủ 3 bước.
        </>,
      );
    }
  }
  return (
    <p>
      {parts.map((p, i) => (
        <span key={i}>{p}</span>
      ))}
    </p>
  );
}

function buildFunnel(r: Rec, trap: Trap) {
  const M = funnel(trap);
  const OK = funnel('none');
  const S = M.users.filter((u) => u.inS);

  r.step(
    {
      title: 'Câu hỏi: funnel rớt ở đâu?',
      note: (
        <>
          <p>
            Head of Growth hỏi: <i>"Trong số người đăng ký tháng 11, bao nhiêu người kích hoạt, bao nhiêu người trả tiền? Rớt nhiều nhất ở bước
            nào để quý tới dồn người vào đó?"</i>
          </p>
          <p>
            Funnel trả lời bằng ba con số theo thứ tự. Khó không nằm ở phép đếm, mà ở chỗ định nghĩa: "kích hoạt" là gì, trong bao lâu, và bước
            sau có bắt buộc xảy ra <b>sau</b> bước trước không.
          </p>
        </>
      ),
      code: F('-- Funnel'),
      log: log.app('Growth: signup → activate → paid, rớt ở đâu?'),
    },
    (x) => {
      x.snippet = '-- funnel tháng 11: đăng ký → kích hoạt → trả tiền';
    },
  );

  r.step(
    {
      title: 'Định nghĩa từng bước bằng event và cửa sổ',
      note: (
        <>
          <ul>
            <li>
              <b>Đăng ký</b>: <code>users.created_at</code> trong [02/11, 30/11) giờ VN.
            </li>
            <li>
              <b>Kích hoạt</b>: có event <code>create_project</code> trong <b>7 ngày</b> sau đăng ký.
            </li>
            <li>
              <b>Trả tiền</b>: có <code>payment_succeeded</code> <b>sau lần kích hoạt đầu</b> và trong 30 ngày sau đăng ký.
            </li>
          </ul>
          <p className="muted">
            Cửa sổ thời gian làm funnel so sánh được giữa các tháng: không có nó, cohort cũ luôn "tốt hơn" chỉ vì có nhiều thời gian hơn.
          </p>
        </>
      ),
      code: F('-- Funnel'),
    },
    (x) => {
      x.phase = 0;
    },
  );

  const outIds = M.users.filter((u) => !u.inS).map((u) => u.id);
  const tzMoved = M.users.filter((u, i) => u.inS !== OK.users[i].inS).map((u) => u.id);
  r.step(
    {
      title: `s: ${M.s} user đăng ký trong kỳ`,
      note:
        trap === 'tz' ? (
          <>
            <p>
              Câu đang chạy viết <code>created_at &gt;= '2026-11-02'</code>, không có <code>+07</code>. Phiên ở UTC nên mốc thành 07:00 sáng giờ
              VN. Kết quả: <b>{tzMoved.join(' và ')}</b> bị xếp sai: u1 (06:30 sáng 02/11) bị loại, u11 (01:20 sáng 30/11, sau mốc cuối kỳ) lại
              lọt vào.
            </p>
          </>
        ) : (
          <>
            <p>
              Mốc viết rõ múi giờ <code>TIMESTAMPTZ '2026-11-02 00:00+07'</code>: không phụ thuộc phiên. Khoảng nửa mở <code>[đầu, cuối)</code>{' '}
              tránh đếm trùng ở ranh giới khi ghép các tháng.
            </p>
            <p>
              {M.s} user vào CTE <code>s</code>; {outIds.join(', ')} đăng ký 30/11 nên ngoài kỳ.
            </p>
          </>
        ),
      code: F(['WITH s AS', "AND created_at <"]),
      log: trap === 'tz' ? log.warn(`s lệch: ${tzMoved.join(', ')}`) : log.ok(`s = ${M.s} user`),
    },
    (x) => {
      x.phase = 0;
      x.showS = true;
      x.focusUsers = trap === 'tz' ? tzMoved : [];
      x.snippet =
        trap === 'tz'
          ? "WHERE created_at >= '2026-11-02' AND created_at < '2026-11-30'   -- TimeZone phiên = UTC"
          : "WHERE created_at >= TIMESTAMPTZ '2026-11-02 00:00+07' AND created_at < TIMESTAMPTZ '2026-11-30 00:00+07'";
    },
  );

  S.forEach((u, i) => {
    const hasPay = u.act !== null && u.pays.length > 0;
    r.step(
      {
        title: `Xét ${u.id}: ${u.act === null ? 'dừng ở đăng ký' : u.paid ? 'đi hết 3 bước' : u.beforeAct.length ? 'trả tiền trước khi kích hoạt' : 'dừng ở kích hoạt'}`,
        note: funNote(u, trap),
        code: hasPay ? F(['p AS', 'GROUP BY a.user_id']) : F(['a AS', 'GROUP BY s.user_id']),
        log:
          u.act === null
            ? log.app(`${u.id}: dừng ở đăng ký`)
            : u.paid
              ? log.ok(`${u.id}: đăng ký → kích hoạt → trả tiền`)
              : log.app(`${u.id}: dừng ở kích hoạt`),
      },
      (x) => {
        x.phase = hasPay ? 2 : 1;
        x.revealed.push(u.id);
        x.focusUsers = [u.id];
        if (i === 0)
          x.snippet =
            trap === 'events'
              ? 'SELECT COUNT(*) FROM s JOIN events cp … JOIN events pay …   -- đếm hàng'
              : 'MIN(e.ts) … GROUP BY user_id   -- mỗi user một hàng';
      },
    );
  });

  r.step(
    {
      title: 'Đếm s, a, p',
      note: (
        <>
          <p>
            Mỗi CTE có đúng một hàng cho mỗi user (nhờ <code>GROUP BY user_id</code>), nên <code>COUNT(*)</code> trên CTE là số người:{' '}
            <b>
              {M.s} → {M.a} → {M.p}
            </b>
            .
          </p>
          {trap === 'events' ? (
            <p>
              Câu lỗi lại đếm hàng của phép JOIN: kích hoạt {M.a}/{M.s} = {pct(M.a, M.s)}%, nghĩa là "không ai rớt ở bước kích hoạt". Số thật là{' '}
              {OK.a}/{OK.s}. Một phép JOIN thứ hai (events thanh toán) còn nhân tiếp: {M.p} hàng cho {OK.p} người trả tiền.
            </p>
          ) : (
            <p>
              Tỉ lệ từng bước: kích hoạt {pct(M.a, M.s)}% số đăng ký, trả tiền {pct(M.p, M.a)}% số đã kích hoạt; cả funnel {pct(M.p, M.s)}%.
            </p>
          )}
        </>
      ),
      code: F(['SELECT (SELECT COUNT(*) FROM s)', '(SELECT COUNT(*) FROM p)']),
      log: log.app(`funnel: ${M.s} → ${M.a} → ${M.p}`),
    },
    (x) => {
      x.phase = 3;
      x.focusUsers = [];
      x.barsDone = true;
      x.snippet = 'SELECT (SELECT COUNT(*) FROM s), (SELECT COUNT(*) FROM a), (SELECT COUNT(*) FROM p)';
    },
  );

  const dropA = OK.s - OK.a;
  const dropP = OK.a - OK.p;
  r.step(
    {
      title: 'Đọc funnel: rớt nhiều nhất ở đâu?',
      note: (
        <>
          <p>
            Câu đúng cho {OK.s} → {OK.a} → {OK.p}. Bước đăng ký → kích hoạt mất {dropA} người ({pct(dropA, OK.s)}%), bước kích hoạt → trả tiền mất{' '}
            {dropP} người ({pct(dropP, OK.a)}% số đã kích hoạt). Tính theo tỉ lệ, bước trả tiền rớt nặng hơn: đó là chỗ nên thử pricing page hoặc
            trial dài hơn.
          </p>
          <p className="muted">
            Luôn ghi tỉ lệ <b>so với bước ngay trước</b> cạnh tỉ lệ <b>so với đầu funnel</b>. Chỉ nhìn số tuyệt đối thì bước đầu lúc nào cũng
            "rớt nhiều nhất".
          </p>
        </>
      ),
      code: F(['SELECT (SELECT COUNT(*) FROM s)', '(SELECT COUNT(*) FROM p)']),
    },
    (x) => {
      x.phase = 3;
    },
  );

  if (trap !== 'none') {
    const fix: Record<Exclude<Trap, 'none'>, ReactNode> = {
      events: (
        <>
          Mỗi bước gom về một hàng mỗi user bằng <code>MIN(e.ts) … GROUP BY user_id</code> (hoặc <code>COUNT(DISTINCT user_id)</code>) trước khi
          JOIN bước kế tiếp. Không bao giờ <code>COUNT(*)</code> sau hai JOIN một-nhiều.
        </>
      ),
      tz: (
        <>
          Viết mốc có múi giờ <code>TIMESTAMPTZ '2026-11-02 00:00+07'</code>, hoặc <code>SET TIME ZONE 'Asia/Ho_Chi_Minh'</code> ở đầu phiên báo
          cáo. u1 quay lại, u11 ra khỏi kỳ.
        </>
      ),
      guard: (
        <>
          Đưa lại cửa sổ <code>e.ts &lt; signup_at + INTERVAL '7 days'</code> và điều kiện thứ tự <code>e.ts &gt;= a.activated_at</code>. u5 (kích
          hoạt trễ) và u7 (trả tiền trước khi kích hoạt) không còn được tính.
        </>
      ),
    };
    r.step(
      {
        title: 'Sửa bẫy và so lại',
        note: (
          <>
            <p>{fix[trap]}</p>
            <p>
              Funnel đúng: {OK.s} → {OK.a} → {OK.p} (trước khi sửa: {M.s} → {M.a} → {M.p}).
            </p>
          </>
        ),
        code: F(['a AS', 'GROUP BY a.user_id']),
        log: log.ok(`đã sửa: ${OK.s} → ${OK.a} → ${OK.p}`),
      },
      (x) => {
        x.fixed = true;
        x.revealed = OK.users.filter((u) => u.inS).map((u) => u.id);
        x.focusUsers = [];
        x.snippet = 'MIN(e.ts) GROUP BY user_id · mốc +07 · cửa sổ 7/30 ngày · e.ts >= activated_at';
      },
    );
  } else {
    r.step(
      {
        title: 'Ba điều kiện giữ funnel trung thực',
        note: (
          <>
            <ul>
              <li>
                <b>Một hàng mỗi user ở mỗi bước</b> (<code>MIN … GROUP BY</code>): u4 tạo 3 dự án, u10 có 2 thanh toán, vẫn là một người.
              </li>
              <li>
                <b>Thứ tự thời gian</b>: u7 trả tiền trước khi kích hoạt không được tính là đi qua funnel.
              </li>
              <li>
                <b>Cửa sổ</b>: u5 kích hoạt sau 9 ngày không được tính, để tháng này so được với tháng trước.
              </li>
            </ul>
            <p className="muted">Bật từng bẫy ở tab Thử nghiệm để thấy funnel phình ra thế nào.</p>
          </>
        ),
        code: F(['a AS', 'GROUP BY a.user_id']),
      },
      (x) => {
        x.snippet = 'MIN(e.ts) GROUP BY user_id · mốc +07 · cửa sổ 7/30 ngày · e.ts >= activated_at';
      },
    );
  }

  r.step(
    {
      title: 'Cohort non cũng làm funnel méo',
      note: (
        <>
          <p>
            u10 đăng ký 26/11, đến hôm nay (07/12) mới được 11 ngày trong cửa sổ 30 ngày để trả tiền. Những người đăng ký cuối tháng chưa có đủ
            thời gian, nên tỉ lệ trả tiền của tháng 11 sẽ còn tăng.
          </p>
          <p>
            Cách xử lý: chỉ báo cáo funnel khi cửa sổ dài nhất đã đóng (<code>signup_at &lt; now() - INTERVAL '30 days'</code>), hoặc ghi rõ
            "chưa chốt" bên cạnh con số.
          </p>
        </>
      ),
      code: F("AND e.ts <  a.signup_at + INTERVAL '30 days'"),
      log: log.warn('u10: mới 11/30 ngày, funnel tháng 11 chưa chốt'),
    },
    (x) => {
      x.focusUsers = ['u10'];
      x.phase = 2;
    },
  );

  r.step(
    {
      title: 'Tự kiểm chứng',
      note: (
        <>
          <ul>
            <li>
              Funnel phải không tăng: <code>signed_up ≥ activated ≥ paid</code>. Bước sau lớn hơn bước trước là có JOIN nhân dòng.
            </li>
            <li>
              Đối chiếu với bảng gốc: <code>SELECT COUNT(DISTINCT user_id) FROM payments WHERE …</code> phải cùng cỡ với <code>paid</code>.
            </li>
            <li>
              Liệt kê người "lạ": <code>SELECT * FROM a LEFT JOIN p USING (user_id) WHERE …</code> rồi đọc vài user bằng mắt như ta vừa làm.
            </li>
          </ul>
        </>
      ),
      code: F(['SELECT (SELECT COUNT(*) FROM s)', '(SELECT COUNT(*) FROM p)']),
      log: log.os(`kiểm: ${OK.s} ≥ ${OK.a} ≥ ${OK.p} ✓`),
    },
    (x) => {
      x.focusUsers = [];
      x.fixed = true;
      x.revealed = OK.users.filter((u) => u.inS).map((u) => u.id);
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Funnel = một CTE cho mỗi bước, mỗi CTE <b>một hàng mỗi user</b>, bước sau JOIN vào bước trước với <b>điều kiện thời gian</b> (sau bước
            trước, trong cửa sổ). Mốc thời gian luôn kèm múi giờ.
          </p>
          <p className="muted">
            Thử ở tab Thử nghiệm: chuyển sang <b>Retention</b>, hoặc bật từng bẫy để xem funnel sai thế nào.
          </p>
        </>
      ),
      code: F(['WITH s AS', '(SELECT COUNT(*) FROM p)']),
      log: log.ok('Funnel xong'),
    },
    (x) => {
      x.phase = -1;
    },
  );
}

/* ---------------- Vẽ ---------------- */

const GX = 20;
const GY = 44;
const ROW0 = 100;
const ROW_H = 22;
const colX = (w: number) => 238 + w * 62;

const RET_PIPE = [
  { t: 'cohort', s: 'date_trunc tuần' },
  { t: 'size', s: 'user mỗi cohort' },
  { t: 'JOIN events', s: 'mỗi event 1 hàng' },
  { t: 'week_n', s: 'tuần thứ mấy' },
  { t: 'DISTINCT user', s: 'người mỗi ô' },
  { t: 'pivot + tuổi', s: 'NULL nếu chưa đủ' },
];
const FUN_PIPE = [
  { t: 's: đăng ký trong kỳ', s: 'mốc có +07' },
  { t: 'a: kích hoạt ≤ 7 ngày', s: 'MIN(ts) mỗi user' },
  { t: 'p: trả tiền sau a', s: 'ts ≥ activated_at' },
  { t: 'đếm từng CTE', s: 's ≥ a ≥ p' },
];

function Pipeline({ items, phase }: { items: { t: string; s: string }[]; phase: number }) {
  const gap = 10;
  const w = (920 - gap * (items.length - 1)) / items.length;
  return (
    <g>
      {items.map((it, i) => (
        <Box
          key={i}
          x={20 + i * (w + gap)}
          y={384}
          w={w}
          h={54}
          title={it.t}
          sub={it.s}
          tone={i === phase ? 'kernel' : 'muted'}
          active={i === phase}
          dim={phase >= 0 && i > phase}
        />
      ))}
    </g>
  );
}

function Snippet({ text }: { text: string }) {
  return (
    <g>
      <Box x={20} y={450} w={920} h={78} title="đang chạy" tone="muted" />
      <Label x={34} y={508} size={12} mono>
        {text || ' '}
      </Label>
    </g>
  );
}

function HeaderPills({ trap, fixed }: { trap: Trap; fixed: boolean }) {
  const text = trap === 'none' ? TRAP_LABEL.none : fixed ? 'đã sửa bẫy' : TRAP_LABEL[trap];
  const tone: Tone = trap === 'none' || fixed ? 'ok' : 'danger';
  const w = textWidth(text) + 14;
  return <Pill x={940 - w} y={14} text={text} tone={tone} solid={tone === 'danger'} />;
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const { mode, trap } = parse(inputs);
  return mode === 'funnel' ? <FunnelView s={s} trap={trap} /> : <RetentionView s={s} trap={trap} />;
}

function RetentionView({ s, trap }: { s: S; trap: Trap }) {
  const M = retention(s.fixed ? 'none' : trap);
  const OK = retention('none');
  const shownCohorts = M.cohorts.slice(0, s.showSize ? M.cohorts.length : 0);

  const cellNode = (c: (typeof M.cohorts)[number], n: number, rowIdx: number) => {
    if (rowIdx >= s.filled) return '';
    const cell = c.cells[n];
    const ref = OK.cohorts.find((o) => o.wk === c.wk)?.cells[n];
    const wrong = !ref || ref.pct !== cell.pct;
    const hl = s.markImmature && !cell.mature;
    if (cell.pct === null)
      return <span style={{ color: 'var(--muted)', fontWeight: hl ? 700 : 400 }}>{hl ? '— (NULL)' : '—'}</span>;
    return (
      <span style={{ color: wrong ? 'var(--c-danger)' : undefined, fontWeight: wrong || hl ? 700 : 400 }}>{cell.pct}%</span>
    );
  };

  return (
    <Stage label="Retention theo cohort tuần đăng ký">
      <Label x={20} y={30} size={18} weight={700}>
        Retention theo cohort tuần đăng ký
      </Label>
      <HeaderPills trap={trap} fixed={s.fixed} />

      <Box x={GX} y={GY} w={520} h={326} title="app_open theo tuần (giờ VN)" tone="app" />
      {Array.from({ length: N_COLS }).map((_, w) => (
        <Label key={w} x={colX(w)} y={GY + 46} size={13} anchor="middle" tone="muted" mono>
          {dm(COL0 + w * W)}
        </Label>
      ))}
      {USERS.map((u, i) => {
        const y = ROW0 + i * ROW_H;
        const ck = M.cohortOf[u.id];
        const moved = ck !== OK.cohortOf[u.id];
        const tone: Tone = s.showCohort ? toneOf(ck) : 'muted';
        const focus = s.focusUsers.includes(u.id);
        const inFocusCohort = s.focusCohort !== null && ck === s.focusCohort;
        return (
          <g key={u.id}>
            {(focus || inFocusCohort) && (
              <rect
                x={GX + 6}
                y={y - 1}
                width={508}
                height={ROW_H - 2}
                rx={5}
                className={`tone-${focus && moved ? 'danger' : inFocusCohort ? toneOf(ck) : 'kernel'}`}
                style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1, opacity: 0.9 }}
              />
            )}
            <text x={GX + 12} y={y + 14} fontSize={13} className={`mono tone-${tone}`} style={{ fill: s.showCohort ? 'var(--tone)' : undefined }}>
              {u.id}
            </text>
            <text x={GX + 40} y={y + 14} fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
              {vnText(SIGNUP[u.id], true)}
            </text>
            {s.showCohort && (
              <text
                x={GX + 144}
                y={y + 14}
                fontSize={11}
                className={`mono tone-${moved ? 'danger' : tone}`}
                style={{ fill: 'var(--tone)', fontWeight: moved ? 700 : 400 }}
              >
                →{dm(ck)}
              </text>
            )}
            {s.showEvents &&
              u.act.map((cnt, w) => {
                if (!cnt) return null;
                const evs = EVENTS.filter((e) => e.u === u.id && e.col === w);
                const n = M.offsetOf(evs[0]);
                const okN = OK.offsetOf(evs[0]);
                const asked = WEEKS.includes(n);
                const ctone: Tone = !s.showOffset ? 'app' : n !== okN ? 'danger' : asked ? toneOf(ck) : 'muted';
                const strong = inFocusCohort && asked;
                return (
                  <g key={w} className={`tone-${ctone}`}>
                    <rect
                      x={colX(w) - 27}
                      y={y + 1}
                      width={54}
                      height={ROW_H - 5}
                      rx={5}
                      style={{
                        fill: 'var(--tone-bg)',
                        stroke: 'var(--tone)',
                        strokeWidth: strong ? 2.4 : 1,
                        opacity: s.showOffset && !asked && n === okN ? 0.55 : 1,
                      }}
                    />
                    <text x={colX(w)} y={y + 14} fontSize={11} textAnchor="middle" className="mono" style={{ fill: 'var(--text)' }}>
                      {s.showOffset ? `+${n} ×${cnt}` : `×${cnt}`}
                    </text>
                  </g>
                );
              })}
          </g>
        );
      })}

      <Html x={556} y={GY} w={384} h={204}>
        <MiniTable
          title="Kết quả (% user còn hoạt động)"
          tone="ok"
          head={['cohort', 'users', 'W1', 'W2', 'W4']}
          rows={shownCohorts.map((c, i) => [
            <span style={{ color: `var(--c-${toneOf(c.wk)})`, fontWeight: 700 }}>{dm(c.wk)}</span>,
            c.users.length,
            cellNode(c, 1, i),
            cellNode(c, 2, i),
            cellNode(c, 4, i),
          ])}
          highlight={s.focusCohort === null ? [] : [M.cohorts.findIndex((c) => c.wk === s.focusCohort)]}
          empty="(chưa chạy)"
        />
      </Html>

      <Box x={556} y={258} w={384} h={112} title="Kiểm tra nhanh" tone="muted" />
      {s.stats.slice(0, 2).map((st, i) => (
        <g key={i}>
          <Label x={570} y={316 + i * 26} size={14}>
            {st.k}
          </Label>
          <Label x={926} y={316 + i * 26} size={13} anchor="end" mono tone={st.tone}>
            {st.v}
          </Label>
        </g>
      ))}

      <Pipeline items={RET_PIPE} phase={s.phase} />
      <Snippet text={s.snippet} />
    </Stage>
  );
}

function FunnelView({ s, trap }: { s: S; trap: Trap }) {
  const M = funnel(s.fixed ? 'none' : trap);
  const shown = M.users.filter((u) => u.inS && s.revealed.includes(u.id));
  const isEvents = !s.fixed && trap === 'events';
  const cntA = isEvents ? shown.reduce((a, u) => a + u.actRows, 0) : shown.filter((u) => u.act !== null).length;
  const cntP = isEvents ? shown.reduce((a, u) => a + u.payRows, 0) : shown.filter((u) => u.paid).length;
  const bars = [
    { k: 'đăng ký', n: s.showS ? M.s : 0, tone: 'app' as Tone },
    { k: 'kích hoạt', n: cntA, tone: 'net' as Tone },
    { k: 'trả tiền', n: cntP, tone: 'ok' as Tone },
  ];
  const max = Math.max(1, M.s, ...bars.map((b) => b.n));
  const cols = { u: GX + 12, s: GX + 48, a: GX + 172, p: GX + 318, v: GX + 452 };

  const verdict = (u: FU): { t: string; tone: Tone } => {
    if (!u.inS) return { t: 'ngoài kỳ', tone: 'muted' };
    if (!s.revealed.includes(u.id)) return { t: '', tone: 'muted' };
    if (u.act === null) return u.lateCp.length ? { t: 'kích hoạt trễ', tone: 'danger' } : { t: 'chưa kích hoạt', tone: 'danger' };
    if (u.paid) {
      if (u.beforeAct.length && !u.pays.some((p) => p >= u.act!)) return { t: 'S→A→P (sai thứ tự!)', tone: 'danger' };
      return { t: 'S → A → P ✓', tone: 'ok' };
    }
    if (u.beforeAct.length) return { t: 'trả trước khi A', tone: 'danger' };
    return { t: 'dừng ở A', tone: 'net' };
  };
  const fmtList = (ts: number[], valid: number[]) => {
    if (!ts.length) return '–';
    const first = valid.length ? Math.min(...valid) : ts[0];
    return `${vnText(first)}${ts.length > 1 ? ` ×${ts.length}` : ''}`;
  };

  return (
    <Stage label="Funnel đăng ký, kích hoạt, trả tiền">
      <Label x={20} y={30} size={18} weight={700}>
        Funnel: đăng ký → kích hoạt → trả tiền
      </Label>
      <HeaderPills trap={trap} fixed={s.fixed} />

      <Box x={GX} y={GY} w={600} h={326} title="Hành trình từng user (giờ VN)" tone="app" />
      {[
        ['user', cols.u],
        ['đăng ký', cols.s],
        ['create_project', cols.a],
        ['payment', cols.p],
        ['kết luận', cols.v],
      ].map(([t, x]) => (
        <Label key={String(t)} x={Number(x)} y={GY + 46} size={13} tone="muted">
          {t}
        </Label>
      ))}
      {M.users.map((u, i) => {
        const y = ROW0 + i * ROW_H;
        const rev = s.revealed.includes(u.id);
        const v = verdict(u);
        const focus = s.focusUsers.includes(u.id);
        return (
          <g key={u.id} opacity={u.inS || !s.showS ? 1 : 0.45}>
            {focus && (
              <rect
                x={GX + 6}
                y={y - 1}
                width={588}
                height={ROW_H - 2}
                rx={5}
                className={`tone-${s.showS && !u.inS ? 'danger' : 'kernel'}`}
                style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1 }}
              />
            )}
            <text x={cols.u} y={y + 14} fontSize={13} className="mono">
              {u.id}
            </text>
            <text x={cols.s} y={y + 14} fontSize={11} className="mono" style={{ fill: s.showS ? undefined : 'var(--muted)' }}>
              {vnText(u.signup)}
            </text>
            {rev && u.inS && (
              <>
                <text
                  x={cols.a}
                  y={y + 14}
                  fontSize={11}
                  className={`mono tone-${u.act !== null ? 'net' : u.cps.length ? 'danger' : 'muted'}`}
                  style={{ fill: 'var(--tone)', fontWeight: isEvents && u.actRows > 1 ? 700 : 400 }}
                >
                  {fmtList(u.cps, u.validCp)}
                </text>
                <text
                  x={cols.p}
                  y={y + 14}
                  fontSize={11}
                  className={`mono tone-${u.paid ? 'ok' : u.pays.length ? 'danger' : 'muted'}`}
                  style={{ fill: 'var(--tone)', fontWeight: isEvents && u.payRows > 1 ? 700 : 400 }}
                >
                  {fmtList(u.pays, u.validPay)}
                </text>
              </>
            )}
            {v.t && (
              <text x={cols.v} y={y + 14} fontSize={13} className={`tone-${v.tone}`} style={{ fill: 'var(--tone)' }}>
                {v.t}
              </text>
            )}
          </g>
        );
      })}

      <Box x={636} y={GY} w={304} h={326} title="Funnel" sub={isEvents ? 'đang đếm HÀNG sau JOIN' : 'đếm user, không đếm event'} tone={isEvents ? 'danger' : 'ok'} />
      {bars.map((b, i) => {
        const y = 118 + i * 76;
        const w = Math.max(4, (264 * b.n) / max);
        const prev = i === 0 ? null : bars[i - 1].n;
        const ratio = prev ? ` (${pct(b.n, prev)}%)` : '';
        return (
          <g key={b.k}>
            <Label x={788} y={y - 8} size={14} anchor="middle">
              {`${b.k}: ${b.n}${i > 0 && prev ? ratio : ''}`}
            </Label>
            <g className={`tone-${b.tone}`}>
              <rect
                x={788 - w / 2}
                y={y}
                width={w}
                height={34}
                rx={6}
                style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.6, transition: 'all var(--dur, .4s)' }}
              />
            </g>
          </g>
        );
      })}
      {s.barsDone && (
        <Label x={788} y={354} size={14} anchor="middle" tone={isEvents ? 'danger' : 'ok'}>
          {`cả funnel: ${pct(cntP, M.s)}% đăng ký trả tiền`}
        </Label>
      )}

      <Pipeline items={FUN_PIPE} phase={s.phase} />
      <Snippet text={s.snippet} />
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao backend cần biết cohort và funnel?</h2>
      <p>
        Team sản phẩm hỏi những câu như "user mới có quay lại không?", "người ta bỏ cuộc ở bước nào?". Ở công ty nhỏ không có data team, người
        trả lời là backend: bạn hiểu schema, biết event nào được ghi khi nào. Viết sai một điều kiện, con số trên slide sai theo, và quyết định
        sản phẩm cũng sai theo.
      </p>

      <h2>Cách hoạt động</h2>
      <ul>
        <li>
          <b>Retention theo cohort</b>: gán mỗi user vào một nhóm theo thời điểm đăng ký (<code>date_trunc('week', …)</code>), JOIN với events,
          tính <code>week_n</code> = tuần thứ mấy sau đăng ký, đếm <code>COUNT(DISTINCT user_id)</code> theo (cohort, week_n), chia cho cỡ cohort
          và xoay thành bảng tam giác.
        </li>
        <li>
          <b>Funnel</b>: mỗi bước là một CTE có <b>một hàng mỗi user</b> (<code>MIN(ts) … GROUP BY user_id</code>), bước sau JOIN vào bước trước
          với điều kiện thời gian: xảy ra sau bước trước và trong một cửa sổ cố định.
        </li>
      </ul>

      <h2>So sánh hai câu hỏi</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Retention</th>
            <th>Funnel</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Câu hỏi</td>
            <td>Người dùng có quay lại theo thời gian không?</td>
            <td>Người dùng đi qua chuỗi bước đến đâu?</td>
          </tr>
          <tr>
            <td>Kết quả</td>
            <td>Bảng cohort × tuần, ô là %</td>
            <td>Dãy số giảm dần s ≥ a ≥ p</td>
          </tr>
          <tr>
            <td>Kỹ thuật SQL chính</td>
            <td>date_trunc, COUNT(DISTINCT), FILTER để pivot</td>
            <td>CTE từng bước, MIN(ts), JOIN có điều kiện thời gian</td>
          </tr>
          <tr>
            <td>Bẫy riêng</td>
            <td>Cohort chưa đủ tuổi bị tính 0%</td>
            <td>Bỏ điều kiện thứ tự, bỏ cửa sổ</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Đếm event thay vì user.</b> <code>COUNT(*)</code> sau JOIN một-nhiều đếm hàng. Dấu hiệu: retention &gt; 100% hoặc funnel bước sau
          lớn hơn bước trước. Xem <a href="#/lesson/sql-joins">SQL JOIN</a> và <a href="#/lesson/group-by">GROUP BY</a>.
        </li>
        <li>
          <b>Múi giờ.</b> <code>date_trunc</code> trên <code>timestamptz</code> dùng <code>TimeZone</code> của phiên. Laptop của bạn để
          Asia/Saigon, container để UTC, cùng câu SQL ra hai kết quả. Viết <code>AT TIME ZONE 'Asia/Ho_Chi_Minh'</code> hoặc mốc có{' '}
          <code>+07</code> (bài <a href="#/lesson/timestamps-timezone">Thời gian & múi giờ</a>).
        </li>
        <li>
          <b>Cohort chưa đủ tuổi.</b> Tuần chưa trôi qua thì không có dữ liệu, không phải 0%. Trả NULL.
        </li>
        <li>
          <b>Trung bình của phần trăm.</b> Cộng tử số, cộng mẫu số rồi mới chia.
        </li>
        <li>
          <b>Event trùng.</b> Mobile SDK gửi lại event khi mất mạng; client gọi <code>payment_succeeded</code> hai lần. Đếm user (DISTINCT) giúp con
          số người không bị ảnh hưởng, nhưng doanh thu thì phải khử trùng theo <code>event_id</code>.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <ul>
        <li>
          Nhiều phiên bản Postgres có hàm cửa sổ giúp viết gọn hơn: <code>MIN(ts) OVER (PARTITION BY user_id)</code> lấy lần đầu, hoặc{' '}
          <code>LAG</code> để kiểm thứ tự bước (bài <a href="#/lesson/window-functions">Window functions</a>).
        </li>
        <li>
          Dashboard (Metabase, Superset) gọi câu này mỗi lần có người mở trang. Trên bảng 100+ triệu hàng, tổng hợp trước theo ngày hoặc chuyển
          sang kho cột (<a href="#/lesson/olap-columnar">OLAP & lưu trữ cột</a>).
        </li>
        <li>Lưu một bộ dữ liệu nhỏ có đáp án biết trước (như 11 user ở đây) làm test cho SQL báo cáo trong CI.</li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`SHOW TimeZone;                       -- phiên đang dùng múi giờ nào?
SELECT now(), now() AT TIME ZONE 'Asia/Ho_Chi_Minh';

-- Cùng một thời điểm, hai tuần khác nhau:
SELECT date_trunc('week', TIMESTAMPTZ '2026-11-02 06:30+07')                  AS theo_phien_utc,
       date_trunc('week', TIMESTAMPTZ '2026-11-02 06:30+07' AT TIME ZONE 'Asia/Ho_Chi_Minh') AS theo_gio_vn;

-- JOIN có nhân dòng không?
SELECT COUNT(*) AS hang, COUNT(DISTINCT user_id) AS nguoi
FROM users u JOIN events e ON e.user_id = u.id;

EXPLAIN (ANALYZE, BUFFERS) <câu retention>;   -- Seq Scan on events? cần index (name, ts)?`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'cohort-retention',
  section: 'bigdata',
  order: 776,
  level: 'Junior',
  title: 'Phân tích cohort & funnel',
  short: 'Retention, funnel bằng SQL',
  summary:
    'Trả lời câu hỏi của team sản phẩm bằng SQL: retention theo cohort tuần đăng ký, funnel đăng ký → kích hoạt → trả tiền, và các bẫy đếm sai.',
  code: [
    { name: 'retention.sql', lang: 'sql', source: RET_SQL, caption: 'Retention W1/W2/W4 theo cohort tuần (PostgreSQL)' },
    { name: 'funnel.sql', lang: 'sql', source: FUN_SQL, caption: 'Funnel có thứ tự và cửa sổ thời gian' },
  ],
  inputs: [
    {
      key: 'mode',
      label: 'Loại phân tích',
      type: 'select',
      options: [
        { value: 'retention', label: 'Retention theo cohort tuần' },
        { value: 'funnel', label: 'Funnel đăng ký → kích hoạt → trả tiền' },
      ],
    },
    {
      key: 'trap',
      label: 'Bẫy đang mắc',
      type: 'select',
      options: [
        { value: 'none', label: 'Không: câu đã viết đúng' },
        { value: 'events', label: 'Đếm event: COUNT(*) sau JOIN' },
        { value: 'tz', label: 'Múi giờ: mốc tuần/kỳ theo UTC' },
        { value: 'guard', label: 'Bỏ điều kiện tuổi cohort / thứ tự bước' },
      ],
      hint: 'Bẫy được sửa ở cuối bài để so lại',
    },
  ],
  defaults: { mode: 'retention', trap: 'none' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Cohort 02/11 · bước đăng ký' },
    { tone: 'net', label: 'Cohort 09/11 · kích hoạt' },
    { tone: 'dns', label: 'Cohort 16/11' },
    { tone: 'hw', label: 'Cohort 23/11' },
    { tone: 'kernel', label: 'Cohort 30/11 · bước đang chạy' },
    { tone: 'ok', label: 'Kết quả đúng · trả tiền' },
    { tone: 'danger', label: 'Sai do bẫy' },
  ],
};

export default lesson;
