import type { ReactNode } from 'react';
import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Inc = 'blip' | 'outage' | 'partial' | 'leak';
type AlertSt = 'OK' | 'FIRING' | 'RESOLVED';

interface S {
  t: number;
  burns: { w: string; ratio: number; burn: number; thr: number }[];
  burnHl: number[];
  alerts: { st: AlertSt; fires: number }[];
  alertHl: number[];
  used: number;
  policy: [string, Tone];
  pager: { at: string; text: string; tone: Tone }[];
  focus: string[];
}

const SLO = 0.999;
const BUDGET = 1 - SLO; // 0.1%
const BUDGET_MIN = BUDGET * 30 * 24 * 60; // 43.2 phút
const BASE = 0.0002;

interface Scn {
  name: string;
  range: number;
  before: number;
  /** Các đoạn sự cố [từ phút, tới phút, tỉ lệ lỗi]; ngoài các đoạn là mức nền BASE. */
  segs: [number, number, number][];
}
const SCN: Record<Inc, Scn> = {
  blip: {
    name: 'gai lỗi ngắn 30 giây, lặp lại',
    range: 30,
    before: 0.1,
    segs: [8, 15, 22].map((a): [number, number, number] => [a, a + 0.5, 0.4]),
  },
  outage: {
    name: 'sập hoàn toàn 25 phút',
    range: 60,
    before: 0.45,
    segs: [[10, 35, 1]],
  },
  partial: {
    name: '2% request lỗi (burn 20×)',
    range: 90,
    before: 0.15,
    segs: [[10, 70, 0.02]],
  },
  leak: {
    name: '0.8% lỗi rỉ rả (burn 8×)',
    range: 420,
    before: 0.1,
    segs: [[30, 1e9, 0.008]],
  },
};

/** Trung bình tỉ lệ lỗi trên cửa sổ [t - w, t] (trước mốc 0 coi như bình thường). */
function avg(sc: Scn, t: number, w: number) {
  // Tính chính xác: tỉ lệ lỗi là hàm bậc thang, nên trung bình = nền + phần chồng lấn của từng đoạn
  let extra = 0;
  for (const [a, b, v] of sc.segs) extra += Math.max(0, Math.min(b, t) - Math.max(a, t - w)) * (v - BASE);
  return BASE + extra / w;
}
/** Lượng budget đã tiêu trong sự cố tới phút t (phần của 43.2 phút). */
function spent(sc: Scn, t: number) {
  return t > 0 ? (avg(sc, t, t) * t) / BUDGET_MIN : 0;
}

const WINDOWS: { w: string; min: number }[] = [
  { w: '1m', min: 1 },
  { w: '5m', min: 5 },
  { w: '30m', min: 30 },
  { w: '1h', min: 60 },
  { w: '6h', min: 360 },
];
const ALERT_NAME = ['naive', 'fast burn', 'slow burn'];
const ALERT_COND = ['1m > 1%', '1h & 5m > 14.4×', '6h & 30m > 6×'];

function alertOn(sc: Scn, t: number): boolean[] {
  return [
    avg(sc, t, 1) > 0.01,
    avg(sc, t, 60) > 14.4 * BUDGET && avg(sc, t, 5) > 14.4 * BUDGET,
    avg(sc, t, 360) > 6 * BUDGET && avg(sc, t, 30) > 6 * BUDGET,
  ];
}

const fmtT = (t: number) => {
  if (t < 120) return `${Number.isInteger(t) ? t : t.toFixed(1)}′`;
  const h = Math.floor(t / 60);
  const m = Math.round(t - h * 60);
  return `${h}h${String(m).padStart(2, '0')}`;
};
const pct = (x: number, d = 2) => `${(x * 100).toFixed(d)}%`;

const ALERTS = `# alerts.yml: Prometheus rules cho SLO 99.9% của api
groups:
  - name: slo-api
    rules:
      # SLI: tỉ lệ request lỗi (5xx) / tổng, ghi sẵn cho từng cửa sổ
      - record: slo:error_ratio:rate5m
        expr: |
          sum(rate(http_requests_total{job="api",code=~"5.."}[5m]))
          /
          sum(rate(http_requests_total{job="api"}[5m]))
      # ... tương tự rate1m, rate30m, rate1h, rate6h (đổi [5m])

      # ĐỪNG làm thế này: ngưỡng cứng trên cửa sổ ngắn
      - alert: ApiErrorRateNaive
        expr: slo:error_ratio:rate1m > 0.01
        labels: { severity: page }

      # Fast burn: tiêu 2% budget trong 1 giờ
      - alert: ApiErrorBudgetFastBurn
        expr: |
          slo:error_ratio:rate1h > (14.4 * 0.001)
          and
          slo:error_ratio:rate5m > (14.4 * 0.001)
        labels: { severity: page }

      # Slow burn: tiêu 5% budget trong 6 giờ
      - alert: ApiErrorBudgetSlowBurn
        expr: |
          slo:error_ratio:rate6h > (6 * 0.001)
          and
          slo:error_ratio:rate30m > (6 * 0.001)
        labels: { severity: page }
`;

const BUDGET_TXT = `SLI          = request tốt / tổng request   (tốt = không phải 5xx)
SLO          = 99.9% trong cửa sổ trượt 30 ngày
Error budget = 1 - 0.999 = 0.1% số request được phép lỗi
             ≈ 43.2 phút sập hoàn toàn NẾU lưu lượng đều; request-SLI tính bằng số request

Burn rate    = tỉ lệ lỗi hiện tại / 0.1%
  1×    → tiêu hết budget đúng sau 30 ngày
  6×    → hết sau 5 ngày;   6 giờ tiêu 6 × 6 / 720 = 5% budget
  14.4× → hết sau ~2 ngày;  1 giờ tiêu 14.4 / 720 = 2% budget
  1000× (sập 100%) → hết sau 43 phút

Alert 1h/14.4× báo sau bao lâu khi tỉ lệ lỗi = e (e ≥ 1.44%)?
  t ≈ 60 phút × 1.44% / e
  e = 100% → ~52 giây;   e = 2% → ~43 phút;   e < 1.44% → không bao giờ
`;

const POLICY = `ERROR BUDGET POLICY: service api (Eng + Product cùng ký)
1. Budget còn: deploy bình thường, được thử nghiệm có rủi ro.
2. Một sự cố tiêu > 20% budget: bắt buộc postmortem,
   action item P0 vào sprint kế tiếp.
3. Budget đã hết (≤ 0) trong cửa sổ 30 ngày:
   - dừng release tính năng, chỉ deploy sửa lỗi / độ tin cậy
   - mọi thay đổi rủi ro cần thêm người review + canary
   - mở lại khi budget > 0 (cửa sổ trượt) hoặc có ngoại lệ ký duyệt
4. Lỗi do phụ thuộc ngoài vẫn tính vào budget (người dùng vẫn đau),
   nhưng được xem xét riêng trong postmortem.
`;

const ln = (src: string, s: string) => src.split('\n').findIndex((l) => l.includes(s)) + 1;
const A = (a: string, b?: string) => `alerts.yml:${ln(ALERTS, a)}${b ? `-${ln(ALERTS, b)}` : ''}`;
const B = (a: string, b?: string) => `budget.txt:${ln(BUDGET_TXT, a)}${b ? `-${ln(BUDGET_TXT, b)}` : ''}`;
const P = (a: string, b?: string) => `policy.txt:${ln(POLICY, a)}${b ? `-${ln(POLICY, b)}` : ''}`;
const FAST = A('alert: ApiErrorBudgetFastBurn', 'rate5m > (14.4');

function build(inputs: Record<string, unknown>) {
  const raw = String(inputs.incident ?? 'partial');
  const inc: Inc = (raw in SCN ? raw : 'partial') as Inc;
  const sc = SCN[inc];

  const r = recorder<S>({
    t: 0,
    burns: WINDOWS.map((w) => ({ w: w.w, ratio: BASE, burn: BASE / BUDGET, thr: 0 })),
    burnHl: [],
    alerts: ALERT_NAME.map(() => ({ st: 'OK' as AlertSt, fires: 0 })),
    alertHl: [],
    used: sc.before,
    policy: ['deploy bình thường', 'ok'],
    pager: [],
    focus: [],
  });
  const s = r.state;
  let prev = [false, false, false];

  /** Tua thời gian tới t: cập nhật cửa sổ, alert (đếm cạnh lên/xuống), budget, máy nhắn tin. */
  const advance = (t: number) => {
    const from = s.t;
    const xs: number[] = [];
    for (let x = from + 0.25; x < t - 1e-9; x += 0.25) xs.push(x);
    if (t > from) xs.push(t);
    for (const x of xs) {
      const on = alertOn(sc, x);
      on.forEach((v, i) => {
        if (v && !prev[i]) {
          s.alerts[i].fires++;
          s.pager.push({ at: fmtT(Math.round(x * 10) / 10), text: `PAGE ${ALERT_NAME[i]}`, tone: i === 0 ? 'danger' : 'kernel' });
        }
        if (!v && prev[i]) s.pager.push({ at: fmtT(Math.round(x * 10) / 10), text: `resolved ${ALERT_NAME[i]}`, tone: 'ok' });
      });
      prev = on;
    }
    s.t = t;
    s.burns = WINDOWS.map((w) => {
      const ratio = avg(sc, t, w.min);
      return { w: w.w, ratio, burn: ratio / BUDGET, thr: 0 };
    });
    const on = alertOn(sc, t);
    s.alerts = s.alerts.map((a, i) => ({ ...a, st: on[i] ? 'FIRING' : a.fires > 0 ? 'RESOLVED' : 'OK' }));
    s.used = sc.before + spent(sc, t);
    s.policy =
      s.used >= 1
        ? ['HẾT BUDGET: đóng băng release tính năng', 'danger']
        : s.used - sc.before > 0.2
          ? ['sự cố > 20% budget: bắt buộc postmortem', 'kernel']
          : ['budget còn: deploy bình thường', 'ok'];
  };
  /** Thời điểm đầu tiên alert i bật, trong [a, b]. */
  const firstFire = (i: number, a: number, b: number) => {
    for (let x = a; x <= b; x += 0.05) if (alertOn(sc, x)[i]) return Math.round(x * 20) / 20;
    return -1;
  };
  const firstClear = (i: number, a: number, b: number) => {
    for (let x = a; x <= b; x += 0.05) if (!alertOn(sc, x)[i]) return Math.round(x * 20) / 20;
    return -1;
  };
  const b1 = (x: number) => (x < 10 ? x.toFixed(1) : Math.round(x).toString());

  /* ---------- Phần khái niệm ---------- */
  r.step(
    {
      title: 'Đo độ tin cậy theo người dùng: SLI',
      note: (
        <>
          <p>
            CPU 90% có xấu không? Không biết: người dùng không cảm nhận CPU. Họ cảm nhận <b>request thành công hay lỗi, nhanh hay chậm</b>. Vì
            vậy độ tin cậy được đo bằng một <b>SLI</b> (Service Level Indicator) gần với trải nghiệm nhất:
          </p>
          <p>
            <b>SLI = số request tốt / tổng số request</b>. Ở đây "tốt" là không trả 5xx, đo tại load balancer (gần người dùng nhất mà ta kiểm
            soát được). Một SLI khác hay dùng: tỉ lệ request nhanh hơn 300 ms.
          </p>
          <p className="muted">Sự cố đang mô phỏng: {sc.name}. Đổi trong Inputs.</p>
        </>
      ),
      code: B('SLI', 'SLI'),
      log: log.app('SLI = good / total (non-5xx tại LB)'),
    },
    (st) => {
      st.focus = ['chart'];
    },
  );
  r.step(
    {
      title: 'SLO 99.9% / 30 ngày → error budget 43 phút',
      note: (
        <>
          <p>
            <b>SLO</b> là mục tiêu cho SLI: 99.9% request tốt trong cửa sổ trượt 30 ngày. Phần còn lại, <b>0.1%</b>, là{' '}
            <b>error budget</b>: lượng lỗi bạn <i>được phép</i> có. Quy ra thời gian: 0.1% × 30 ngày = <b>43.2 phút</b> sập hoàn toàn mỗi
            tháng (hoặc 86 phút lỗi 50%, hoặc cả tháng lỗi lác đác 0.1%).
          </p>
          <p>
            Ý nghĩa thật của budget: nó biến tranh cãi "nên ra tính năng nhanh hay ổn định?" thành <b>con số</b>. Còn budget thì cứ ship và
            chấp nhận rủi ro; hết budget thì ưu tiên độ tin cậy. 100% không phải mục tiêu đúng: đắt vô hạn, và người dùng không phân biệt được
            99.99% với 100% qua Wi-Fi chập chờn của họ.
          </p>
          <p className="muted">
            Tháng này đã tiêu {pct(sc.before, 0)} budget trước sự cố (thanh ở dưới).
          </p>
        </>
      ),
      code: B('SLO', '= 0.1% × 30'),
      log: log.app(`budget = ${BUDGET_MIN.toFixed(1)} phút / 30 ngày`),
    },
    (st) => {
      st.focus = ['budget'];
    },
  );
  r.step(
    {
      title: 'Burn rate: tiêu budget nhanh cỡ nào?',
      note: (
        <>
          <p>
            <b>Burn rate</b> = tỉ lệ lỗi hiện tại / tỉ lệ lỗi cho phép (0.1%). Burn 1× nghĩa là đúng 30 ngày thì hết budget: ổn. Burn 10×:
            hết sau 3 ngày. Sập hoàn toàn là burn 1000×: hết sau 43 phút.
          </p>
          <p>
            Bảng bên phải tính burn rate trên nhiều cửa sổ thời gian. Cửa sổ ngắn (1m, 5m) phản ứng nhanh nhưng nhiễu; cửa sổ dài (1h, 6h)
            ổn định nhưng chậm. Lúc này hệ thống khoẻ: tỉ lệ lỗi nền 0.02%, burn 0.2×.
          </p>
        </>
      ),
      code: B('Burn rate', '1000×'),
      log: log.os('burn = error_ratio / 0.001'),
    },
    (st) => {
      st.focus = ['burn'];
      st.burnHl = [0, 1, 2, 3, 4];
    },
  );
  r.step(
    {
      title: 'Hai cách cảnh báo: ngưỡng cứng và multi-window burn rate',
      note: (
        <>
          <p>
            <b>Naive</b>: "tỉ lệ lỗi 1 phút &gt; 1% thì gọi on-call". Dễ hiểu, nhưng ngưỡng 1% không liên quan gì tới SLO, và cửa sổ 1 phút
            thì nhạy với mọi gai nhiễu.
          </p>
          <p>
            <b>Multi-window, multi-burn-rate</b> (theo sách SRE Workbook của Google): gọi người khi đang tiêu budget <i>đủ nhanh để đáng lo</i>.
          </p>
          <ul>
            <li>
              <b>Fast burn</b>: burn &gt; 14.4× trên 1 giờ, tức đã tiêu 2% budget trong một giờ. Cứ đà này, 2 ngày là hết.
            </li>
            <li>
              <b>Slow burn</b>: burn &gt; 6× trên 6 giờ, tức 5% budget trong 6 giờ.
            </li>
            <li>
              Mỗi alert đi kèm một cửa sổ <b>ngắn</b> (5m, 30m, bằng 1/12 cửa sổ dài) phải cùng vượt ngưỡng. Cửa sổ ngắn giúp alert{' '}
              <b>tắt nhanh</b> khi sự cố đã hết, thay vì kêu thêm một giờ.
            </li>
          </ul>
        </>
      ),
      code: A('alert: ApiErrorRateNaive', 'slo:error_ratio:rate30m > (6 * 0.001)'),
      log: log.app('3 rule: naive · fast 14.4×/1h · slow 6×/6h'),
    },
    (st) => {
      st.focus = ['alerts'];
      st.burnHl = [];
      st.alertHl = [0, 1, 2];
    },
  );

  r.step(
    {
      title: 'Một alert tốt cân bằng 4 thứ',
      note: (
        <>
          <ul>
            <li>
              <b>Precision</b>: khi alert bắn, có đúng là đáng lo không? (ít báo động giả)
            </li>
            <li>
              <b>Recall</b>: sự cố đáng kể nào cũng bị bắt? (không bỏ sót lỗi nhỏ kéo dài)
            </li>
            <li>
              <b>Detection time</b>: bao lâu sau khi sự cố bắt đầu thì alert bắn?
            </li>
            <li>
              <b>Reset time</b>: bao lâu sau khi sửa xong thì alert tắt?
            </li>
          </ul>
          <p>
            Không có alert đơn lẻ nào tối ưu cả bốn. Ngưỡng cứng trên cửa sổ ngắn: detection nhanh nhưng precision thấp. Cửa sổ dài: precision
            cao nhưng detection và reset chậm. Ghép hai cửa sổ và hai mức burn rate là cách lấy phần tốt của mỗi bên. Giờ xem từng alert phản ứng
            thế nào với sự cố: <b>{sc.name}</b>.
          </p>
        </>
      ),
      code: B('Alert 1h/14.4×', 'e = 100%'),
      log: log.app('precision · recall · detection · reset'),
    },
    (st) => {
      st.alertHl = [];
      st.focus = ['alerts', 'chart'];
    },
  );

  /* ---------- Phần sự cố ---------- */
  const snap = (t: number, title: string, note: ReactNode, code: string | undefined, lg: ReturnType<typeof log.app> | ReturnType<typeof log.app>[], hl: { burn?: number[]; alert?: number[] } = {}) => {
    r.step({ title: `[${fmtT(t)}] ${title}`, note, code, log: lg }, () => {
      advance(t);
      s.focus = ['chart'];
      s.burnHl = hl.burn ?? [];
      s.alertHl = hl.alert ?? [];
    });
  };

  if (inc === 'blip') {
    snap(5, 'Bình thường', <p>Tỉ lệ lỗi nền 0.02%. Ba alert đều yên lặng. On-call đang ngủ.</p>, undefined, log.ok('error ratio 0.02%'));
    snap(
      8.5,
      'Gai lỗi 30 giây: 40% request lỗi',
      <>
        <p>
          Một node bị restart, các request đang chạy trên nó lỗi trong 30 giây rồi load balancer chuyển sang node khác. Cửa sổ 1 phút thấy
          tỉ lệ lỗi {pct(avg(sc, 8.5, 1), 0)}: alert naive <b>bắn ngay</b>, điện thoại on-call reo.
        </p>
        <p>
          Cửa sổ 1h chỉ thấy burn {b1(avg(sc, 8.5, 60) / BUDGET)}×, xa dưới 14.4×. Alert theo SLO im lặng: vụ này tiêu khoảng{' '}
          {pct(0.5 * 0.4 / BUDGET_MIN, 1)} budget, không đáng để đánh thức ai.
        </p>
      </>,
      A('alert: ApiErrorRateNaive', 'rate1m > 0.01'),
      log.warn('PAGE ApiErrorRateNaive'),
      { burn: [0, 3], alert: [0] },
    );
    snap(
      10,
      'Tự hết. Alert naive tắt',
      <p>
        Gai lỗi đã qua, cửa sổ 1 phút sạch trở lại, alert naive chuyển RESOLVED. On-call mở laptop, nhìn dashboard, không thấy gì để làm.
        Mất 20 phút ngủ.
      </p>,
      undefined,
      log.ok('RESOLVED ApiErrorRateNaive'),
      { alert: [0] },
    );
    snap(
      15.5,
      'Lại một gai nữa: naive lại reo',
      <>
        <p>Lần restart tiếp theo trong đợt deploy. Alert naive lại bắn. Đây là <b>flapping</b>: bật, tắt, bật, tắt.</p>
        <p className="muted">
          Thêm <code>for: 5m</code> (phải vượt ngưỡng liên tục 5 phút) sẽ chặn gai ngắn, nhưng làm chậm phát hiện sập thật thêm 5 phút, và
          vẫn không trả lời câu hỏi "1% có đáng lo không?".
        </p>
      </>,
      A('rate1m > 0.01'),
      log.warn('PAGE ApiErrorRateNaive (lần 2)'),
      { burn: [0], alert: [0] },
    );
    snap(
      22.5,
      'Lần thứ ba',
      <p>
        Alert naive đã gọi {s.alerts[0].fires + 1} lần trong 25 phút cho một hệ thống vẫn nằm thoải mái trong SLO. Sau vài tuần như vậy, on-call
        sẽ tắt tiếng hoặc lờ đi mọi alert: <b>alert fatigue</b>. Đó là lúc sự cố thật bị bỏ lỡ.
      </p>,
      A('rate1m > 0.01'),
      log.warn('PAGE ApiErrorRateNaive (lần 3)'),
      { alert: [0, 1, 2] },
    );
    snap(
      30,
      'Kết quả: 3 lần gọi, 0 lần cần thiết',
      <>
        <p>
          Ba gai lỗi tiêu tổng cộng khoảng {pct(spent(sc, 30), 1)} budget tháng. Fast burn và slow burn không hề bắn, vì burn rate trên cửa sổ
          dài chưa bao giờ gần ngưỡng. Đúng mong muốn: <b>chỉ gọi người khi người dùng thật sự bị ảnh hưởng đáng kể</b>.
        </p>
        <p>
          Việc cần làm vẫn có, nhưng không gấp: deploy làm rớt request là dấu hiệu thiếu graceful shutdown (bài{' '}
          <a href="#/lesson/graceful-shutdown">Graceful shutdown</a>). Ghi thành ticket, sửa trong giờ làm việc.
        </p>
      </>,
      undefined,
      log.ok(`budget dùng thêm ${pct(spent(sc, 30), 1)}`),
      { alert: [1, 2] },
    );
  }

  if (inc === 'outage') {
    const tf = firstFire(1, 10, 20);
    const ts = firstFire(2, 10, 30);
    const tc = firstClear(1, 35, 60);
    snap(9, 'Bình thường, budget đã dùng 45%', <p>Tháng này đã có vài sự cố, đã tiêu 45% budget. Hệ thống đang khoẻ.</p>, undefined, log.ok('error ratio 0.02%'));
    snap(
      10.5,
      'DB primary chết: 100% request lỗi',
      <>
        <p>
          Phút thứ 10, database primary mất kết nối, mọi request trả 500. Sau 30 giây: cửa sổ 5m đã thấy burn{' '}
          {b1(avg(sc, 10.5, 5) / BUDGET)}×, nhưng cửa sổ 1h mới thấy burn {b1(avg(sc, 10.5, 60) / BUDGET)}× (lỗi mới chiếm 30 giây trong 60
          phút). Fast burn cần <b>cả hai</b> vượt 14.4×, nên chưa bắn.
        </p>
        <p>Alert naive đã bắn: với sự cố lớn, ngưỡng cứng cũng nhanh.</p>
      </>,
      FAST,
      log.warn('5xx 100% · PAGE ApiErrorRateNaive'),
      { burn: [1, 3], alert: [0, 1] },
    );
    snap(
      tf,
      `Fast burn bắn sau ${Math.round((tf - 10) * 60)} giây`,
      <>
        <p>
          Cửa sổ 1h vượt 1.44% lỗi (burn {b1(avg(sc, tf, 60) / BUDGET)}×). <b>ApiErrorBudgetFastBurn</b> gọi on-call. Công thức ở budget.txt: với
          lỗi 100%, alert 1h/14.4× bắn sau khoảng 60 × 1.44% ≈ 52 giây. Sự cố càng nặng, alert càng nhanh, tự động.
        </p>
        <p>Lúc này mới tiêu khoảng {pct(spent(sc, tf), 1)} budget.</p>
      </>,
      FAST,
      log.warn('PAGE ApiErrorBudgetFastBurn (severity=page)'),
      { burn: [1, 3], alert: [1] },
    );
    if (ts > 0)
      snap(
        ts,
        'Slow burn cũng bắn',
        <p>
          Cửa sổ 6h đã vượt 6× (burn {b1(avg(sc, ts, 360) / BUDGET)}×). Hai alert cùng nói về một sự cố: Alertmanager nên <b>gom nhóm</b>{' '}
          (group_by service) và <b>ức chế</b> (inhibit) alert chậm khi alert nhanh đang bắn, để on-call chỉ nhận một thông báo.
        </p>,
        A('alert: ApiErrorBudgetSlowBurn', 'rate30m > (6'),
        log.warn('ApiErrorBudgetSlowBurn FIRING (bị inhibit)'),
        { burn: [2, 4], alert: [2] },
      );
    snap(
      25,
      'Đang xử lý: mỗi phút tiêu 2.3% budget',
      <>
        <p>
          On-call xác nhận sự cố, mở kênh incident, quyết định failover sang replica. Trong lúc đó budget chảy đi với tốc độ 1/43.2 mỗi phút.
          Đã dùng {pct(sc.before + spent(sc, 25), 0)}.
        </p>
        <p className="muted">
          Ưu tiên khi đang cháy: <b>giảm thiệt hại trước, tìm nguyên nhân sau</b> (rollback, failover, tắt feature flag).
        </p>
      </>,
      undefined,
      log.app('incident: failover DB đang chạy'),
      { burn: [3] },
    );
    const tx = 10 + (1 - sc.before) * BUDGET_MIN;
    snap(
      Math.ceil(tx * 2) / 2,
      'Budget về 0',
      <p>
        Phút {fmtT(Math.ceil(tx * 2) / 2)}: tổng lỗi tháng này đã vượt 0.1% tổng request. <b>SLO 30 ngày bị vi phạm.</b> Từ giờ đến khi cửa sổ
        trượt "quên" bớt các sự cố cũ, mọi lỗi thêm đều là nợ.
      </p>,
      P('3. Budget đã hết'),
      log.warn('error budget exhausted (< 0)'),
      {},
    );
    snap(
      35,
      'Failover xong, lỗi về mức nền',
      <p>
        Phút 35, replica được promote, lỗi về 0.02%. Nhưng cửa sổ 1h vẫn còn đầy lỗi (burn {b1(avg(sc, 35, 60) / BUDGET)}×). Nếu alert chỉ
        dựa vào cửa sổ 1h, nó sẽ còn kêu gần một tiếng nữa sau khi đã sửa xong.
      </p>,
      undefined,
      log.ok('5xx về 0.02%'),
      { burn: [1, 3] },
    );
    snap(
      tc,
      `Fast burn tự tắt sau ${Math.round((tc - 35) * 10) / 10} phút nhờ cửa sổ 5m`,
      <p>
        Cửa sổ 5m đã sạch (burn {b1(avg(sc, tc, 5) / BUDGET)}×) nên điều kiện <code>and</code> không còn đúng, alert RESOLVED dù cửa sổ 1h vẫn
        ở {b1(avg(sc, tc, 60) / BUDGET)}×. Đây là công dụng của cửa sổ ngắn: <b>reset nhanh</b>, không làm on-call hoang mang "đã sửa chưa?".
      </p>,
      FAST,
      log.ok('RESOLVED ApiErrorBudgetFastBurn'),
      { burn: [1, 3], alert: [1] },
    );
    r.step(
      {
        title: 'Budget hết: làm gì bây giờ?',
        note: (
          <>
            <p>
              Error budget chỉ có ý nghĩa nếu có <b>chính sách</b> được thống nhất từ trước, khi chưa có ai đang bực bội. Theo policy.txt:
            </p>
            <ul>
              <li>
                <b>Đóng băng release tính năng</b> cho tới khi budget dương trở lại; chỉ deploy bản sửa lỗi và cải thiện độ tin cậy.
              </li>
              <li>
                <b>Postmortem không đổ lỗi</b> (blameless): dòng thời gian, nguyên nhân gốc, vì sao phát hiện/khắc phục mất 25 phút, action item
                có người nhận và hạn.
              </li>
              <li>
                Action item ví dụ: tự động failover DB, chạy thử failover hằng tháng, alert khi replica lag cao.
              </li>
            </ul>
            <p>
              Ngược lại, nếu quý nào cũng còn 80% budget, đó là tín hiệu SLO quá dễ hoặc team quá thận trọng: có thể deploy thường xuyên hơn,
              thử nghiệm mạnh tay hơn.
            </p>
          </>
        ),
        code: P('3. Budget đã hết', 'mở lại khi budget'),
        log: log.warn('policy: feature freeze'),
      },
      () => {
        s.focus = ['budget'];
        s.alertHl = [];
        s.burnHl = [];
      },
    );
  }

  if (inc === 'partial') {
    const tf = firstFire(1, 10, 80);
    const tc = firstClear(1, 70, 90);
    snap(8, 'Bình thường', <p>Tỉ lệ lỗi nền 0.02%, burn 0.2×. Budget tháng đã dùng 15%.</p>, undefined, log.ok('error ratio 0.02%'));
    snap(
      11,
      'Deploy mới: 2% request lỗi',
      <>
        <p>
          Phút 10, bản deploy mới có bug ở một endpoint ít dùng: 2% request trả 500. Burn rate thật là <b>20×</b>: cứ đà này budget còn lại
          hết sau khoảng {Math.round(((1 - sc.before) * 30 * 24) / 20)} giờ.
        </p>
        <p>
          Alert naive bắn ngay (2% &gt; 1%). Fast burn chưa: cửa sổ 1h mới thấy burn {b1(avg(sc, 11, 60) / BUDGET)}×.
        </p>
      </>,
      A('rate1m > 0.01'),
      log.warn('5xx 2% · PAGE ApiErrorRateNaive'),
      { burn: [0, 1, 3], alert: [0, 1] },
    );
    snap(
      30,
      '20 phút sau: burn 1h đang tăng dần',
      <>
        <p>
          Cửa sổ 1h đang "đầy dần" lỗi: burn {b1(avg(sc, 30, 60) / BUDGET)}×. Với lỗi 2%, fast burn sẽ chỉ bắn khi lỗi đã chiếm 1.44/2 = 72% cửa
          sổ, tức khoảng phút thứ 43 của sự cố.
        </p>
        <p>
          Đây là <b>đánh đổi có chủ ý</b>: sự cố vừa phải được phép tiêu 2% budget trước khi đánh thức ai. Nếu cần nhanh hơn với loại lỗi
          này, thêm một tầng (ví dụ burn 36× trên 15 phút) hoặc dựa vào canary tự rollback khi deploy (bài{' '}
          <a href="#/lesson/cicd-deploy">CI/CD</a>).
        </p>
      </>,
      FAST,
      log.os(`burn 1h = ${b1(avg(sc, 30, 60) / BUDGET)}×`),
      { burn: [3] },
    );
    snap(
      45,
      'Naive đã bắn từ lâu: vậy nó tốt hơn?',
      <>
        <p>
          Với lỗi 2%, alert naive báo sớm hơn fast burn hơn 40 phút. Nghe có vẻ naive thắng. Nhưng đổi sang kịch bản "gai lỗi 30 giây" sẽ thấy
          nó gọi người 3 lần vô ích, còn kịch bản "lỗi rỉ rả 0.8%" thì nó không bao giờ bắn dù SLO đang vỡ dần.
        </p>
        <p>
          Ngưỡng 1% là con số cảm tính: không gắn với SLO nên không trả lời được "có đáng đánh thức ai không?". Burn rate trả lời được, vì mọi
          ngưỡng đều quy về "bao nhiêu phần trăm budget đã mất".
        </p>
      </>,
      A('rate1m > 0.01'),
      log.os(`burn 1h = ${b1(avg(sc, 45, 60) / BUDGET)}× < 14.4×`),
      { burn: [0, 3], alert: [0, 1] },
    );
    snap(
      tf,
      'Fast burn bắn: đã tiêu 2% budget',
      <p>
        Cửa sổ 1h vượt 14.4× (và 5m cũng vậy). <b>ApiErrorBudgetFastBurn</b> gọi on-call. Đã tiêu thêm {pct(spent(sc, tf), 1)} budget, đúng thiết
        kế "2% trong 1 giờ". Alert có kèm link dashboard và runbook: deploy gần nhất là nghi phạm số 1.
      </p>,
      FAST,
      log.warn('PAGE ApiErrorBudgetFastBurn'),
      { burn: [1, 3], alert: [1] },
    );
    snap(
      70,
      'Rollback, lỗi về mức nền',
      <p>
        On-call rollback bản deploy (<code>kubectl rollout undo</code>), lỗi về 0.02% ở phút 70. Sự cố kéo dài 60 phút, tiêu{' '}
        {pct(spent(sc, 70), 1)} budget: đau nhưng còn xa mức đóng băng.
      </p>,
      undefined,
      log.ok('rollback xong · 5xx 0.02%'),
      {},
    );
    snap(
      tc,
      'Fast burn tắt nhờ cửa sổ 5m',
      <p>
        Chỉ {Math.round((tc - 70) * 10) / 10} phút sau rollback, tỉ lệ lỗi trên cửa sổ 5m đã xuống dưới 1.44% nên alert RESOLVED, dù cửa sổ 1h vẫn ở {b1(avg(sc, tc, 60) / BUDGET)}×. Alert naive đã tắt từ lâu
        (ngay khi cửa sổ 1m sạch).
      </p>,
      FAST,
      log.ok('RESOLVED ApiErrorBudgetFastBurn'),
      { burn: [1, 3], alert: [1] },
    );
  }

  if (inc === 'leak') {
    const ts = firstFire(2, 30, 420);
    snap(20, 'Bình thường', <p>Tỉ lệ lỗi nền 0.02%.</p>, undefined, log.ok('error ratio 0.02%'));
    snap(
      60,
      'Lỗi rỉ rả 0.8% từ phút 30',
      <>
        <p>
          Một phụ thuộc bên ngoài (API vận chuyển) bắt đầu timeout lác đác: 0.8% request lỗi. Không ai để ý: dashboard nhìn vẫn "xanh", alert
          naive (ngưỡng 1%) <b>không bao giờ bắn</b>.
        </p>
        <p>
          Nhưng burn 8× nghĩa là budget còn lại ({pct(1 - sc.before, 0)}) sẽ hết sau khoảng {Math.round(((1 - sc.before) * 30) / 8 * 10) / 10}{' '}
          ngày. Lỗi nhỏ, kéo dài, vẫn làm vỡ SLO.
        </p>
      </>,
      A('rate1m > 0.01'),
      log.os('error ratio 0.8% < 1%: naive im lặng'),
      { burn: [0, 3], alert: [0] },
    );
    snap(
      150,
      'Fast burn cũng im: 8× < 14.4×',
      <p>
        Cửa sổ 1h đã đầy lỗi: burn {b1(avg(sc, 150, 60) / BUDGET)}×, vẫn dưới 14.4×. Đúng thiết kế: fast burn dành cho sự cố cần
        người dậy <i>ngay</i>. Sự cố này cần được biết <b>trong vài giờ</b>, không cần trong vài phút.
      </p>,
      FAST,
      log.os(`burn 1h = 8×, 6h = ${b1(avg(sc, 150, 360) / BUDGET)}×`),
      { burn: [3, 4], alert: [1] },
    );
    snap(
      240,
      '4 giờ trôi qua, chưa ai biết',
      <p>
        Lỗi 0.8% đã kéo dài 3h30, tiêu {pct(spent(sc, 240), 1)} budget. Cửa sổ 6h đang đầy dần: burn {b1(avg(sc, 240, 360) / BUDGET)}×, gần tới
        6×. Ai đó trong team support bắt đầu nhận phàn nàn lác đác "thỉnh thoảng đặt hàng báo lỗi".
      </p>,
      A('rate6h > (6'),
      log.os(`burn 6h = ${b1(avg(sc, 240, 360) / BUDGET)}×`),
      { burn: [4], alert: [2] },
    );
    snap(
      ts,
      `Slow burn bắn sau ${fmtT(ts - 30)}`,
      <>
        <p>
          Cửa sổ 6h vượt 6× (0.6% lỗi), cửa sổ 30m cũng vậy. <b>ApiErrorBudgetSlowBurn</b> bắn. Đã tiêu {pct(spent(sc, ts), 1)} budget, đúng thiết
          kế "5% trong 6 giờ".
        </p>
        <p>
          Nhiều team cho slow burn đi vào kênh ticket/Slack trong giờ làm việc thay vì gọi điện lúc 3 giờ sáng; quyết định tuỳ SLO quan trọng
          đến đâu. SRE Workbook để cả hai là page, thêm một tầng ticket cho burn 1× trên 3 ngày.
        </p>
      </>,
      A('alert: ApiErrorBudgetSlowBurn', 'rate30m > (6'),
      log.warn('ApiErrorBudgetSlowBurn FIRING'),
      { burn: [2, 4], alert: [2] },
    );
    snap(
      420,
      'Điều tra: lỗi đến từ phụ thuộc ngoài',
      <>
        <p>
          Trace cho thấy mọi lỗi nằm ở lời gọi API vận chuyển (bài <a href="#/lesson/logging-tracing">Logging & tracing</a>). Khắc phục: timeout
          ngắn hơn + retry có backoff, và <b>degrade</b>: cho đặt hàng tiếp với phí vận chuyển ước tính thay vì trả 500.
        </p>
        <p className="muted">Lỗi do bên thứ ba vẫn tính vào budget: người dùng không quan tâm lỗi của ai.</p>
      </>,
      undefined,
      log.app('root cause: shipping API timeout'),
      { burn: [4], alert: [2] },
    );
  }

  if (inc !== 'outage') {
    r.step(
      {
        title: `Budget còn ${pct(Math.max(0, 1 - s.used), 0)}: tuần tới làm gì?`,
        note: (
          <>
            <p>
              Budget tháng đã dùng {pct(s.used, 0)}. Theo policy.txt, còn budget thì <b>vẫn deploy bình thường</b>: không có lý do đóng băng.
              {s.used - sc.before > 0.2 ? ' Nhưng sự cố này tiêu hơn 20% budget nên bắt buộc postmortem.' : ' Sự cố nhỏ: một ticket sửa lỗi là đủ, không cần họp postmortem lớn.'}
            </p>
            <p>
              Error budget biến câu hỏi cảm tính "dạo này có ổn không?" thành quyết định dựa trên số: còn nhiều budget là tín hiệu được phép chấp
              nhận rủi ro (deploy thường xuyên hơn, thử nghiệm). Xem kịch bản "sập hoàn toàn" để thấy chuyện gì xảy ra khi budget về 0.
            </p>
          </>
        ),
        code: P('1. Budget còn', 'action item P0'),
        log: log.ok(`budget còn ${pct(Math.max(0, 1 - s.used), 0)}`),
      },
      () => {
        s.focus = ['budget'];
        s.burnHl = [];
        s.alertHl = [];
      },
    );
  }

  /* ---------- Tổng kết ---------- */
  const fires = s.alerts.map((a, i) => `${ALERT_NAME[i]}: ${a.fires}`).join(' · ');
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Số lần gọi on-call trong kịch bản này: <b>{fires}</b>. Budget tháng đã dùng {pct(s.used, 0)}.
          </p>
          <p>
            SLI đo điều người dùng cảm nhận; SLO đặt mục tiêu; error budget = 1 − SLO là "tiền" để tiêu cho rủi ro; burn rate cho biết tiêu nhanh
            cỡ nào. Alert theo burn rate trên hai cửa sổ: bắn nhanh khi sự cố lớn, vẫn bắt được lỗi nhỏ kéo dài, bỏ qua gai nhiễu, và tắt ngay khi
            sửa xong.
          </p>
          <p>Thử các sự cố khác trong Inputs: gai ngắn (naive flapping), sập hẳn (hết budget), lỗi 2%, lỗi rỉ rả 0.8%.</p>
        </>
      ),
      log: log.ok(`kết thúc: ${fires}`),
    },
    () => {
      s.focus = [];
      s.burnHl = [];
      s.alertHl = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const PX0 = 70;
const PX1 = 560;
const PY0 = 74;
const PY1 = 318;
const LMIN = -4; // 0.01%
const LMAX = 0; // 100%
const yOf = (v: number) => {
  const l = Math.log10(Math.max(v, 1e-4));
  return PY1 - ((l - LMIN) / (LMAX - LMIN)) * (PY1 - PY0);
};

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const raw = String(inputs.incident ?? 'partial');
  const inc: Inc = (raw in SCN ? raw : 'partial') as Inc;
  const sc = SCN[inc];
  const xOf = (t: number) => PX0 + (t / sc.range) * (PX1 - PX0);
  const N = 240;
  const pts = (w: number) => {
    const out: string[] = [];
    for (let i = 0; i <= N; i++) {
      const t = (i / N) * sc.range;
      if (t > s.t + 1e-9) break;
      out.push(`${xOf(t).toFixed(1)},${yOf(avg(sc, t, w)).toFixed(1)}`);
    }
    if (s.t > 0) out.push(`${xOf(s.t).toFixed(1)},${yOf(avg(sc, s.t, w)).toFixed(1)}`);
    return out.join(' ');
  };
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * sc.range);
  const usedW = Math.min(1, s.used) * 564;
  const remain = Math.max(0, 1 - s.used);
  const fo = (k: string) => s.focus.includes(k);
  const stTone: Record<AlertSt, string> = { OK: 'var(--c-ok)', FIRING: 'var(--c-danger)', RESOLVED: 'var(--muted)' };

  return (
    <Stage label="SLO, error budget và burn rate alert">
      {/* Biểu đồ */}
      <Box x={12} y={12} w={600} h={330} title="Tỉ lệ request lỗi (thang log)" sub={sc.name} tone="net" active={fo('chart')} />
      <Label x={300} y={50} size={13} tone="danger">
        — lỗi 1 phút
      </Label>
      <Label x={392} y={50} size={13} tone="net">
        - - trung bình 1h
      </Label>
      <Label x={500} y={50} size={13} tone="dns">
        ··· trung bình 6h
      </Label>
      {[-4, -3, -2, -1, 0].map((l) => (
        <g key={l}>
          <line x1={PX0} x2={PX1} y1={yOf(10 ** l)} y2={yOf(10 ** l)} style={{ stroke: 'var(--line-2)', strokeWidth: 1 }} />
          <Label x={PX0 - 6} y={yOf(10 ** l) + 4} size={12} anchor="end" tone="muted">
            {['0.01%', '0.1%', '1%', '10%', '100%'][l + 4]}
          </Label>
        </g>
      ))}
      {/* ngưỡng */}
      <line x1={PX0} x2={PX1} y1={yOf(0.0144)} y2={yOf(0.0144)} className="tone-kernel" style={{ stroke: 'var(--tone)', strokeWidth: 1.5, strokeDasharray: '6 4' }} />
      <Label x={PX1 - 4} y={yOf(0.0144) - 4} size={12} anchor="end" tone="kernel">
        14.4× = 1.44%
      </Label>
      <line x1={PX0} x2={PX1} y1={yOf(0.006)} y2={yOf(0.006)} className="tone-dns" style={{ stroke: 'var(--tone)', strokeWidth: 1.5, strokeDasharray: '6 4' }} />
      <Label x={PX1 - 4} y={yOf(0.006) + 14} size={12} anchor="end" tone="dns">
        6× = 0.6%
      </Label>
      <Label x={PX0 + 4} y={yOf(0.01) - 4} size={12} tone="danger">
        naive 1%
      </Label>
      <line x1={PX0} x2={PX1} y1={yOf(0.001)} y2={yOf(0.001)} className="tone-ok" style={{ stroke: 'var(--tone)', strokeWidth: 1.5 }} />
      <Label x={PX0 + 4} y={yOf(0.001) - 4} size={12} tone="ok">
        SLO: 0.1% = burn 1×
      </Label>
      {/* chuỗi */}
      <polyline points={pts(360)} className="tone-dns" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2.2, strokeDasharray: '2 4' }} />
      <polyline points={pts(60)} className="tone-net" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2.2, strokeDasharray: '7 4' }} />
      <polyline points={pts(1)} className="tone-danger" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2 }} />
      {s.t > 0 && (
        <>
          <line x1={xOf(s.t)} x2={xOf(s.t)} y1={PY0 - 4} y2={PY1} style={{ stroke: 'var(--c-app)', strokeWidth: 1.5 }} />
        </>
      )}
      {ticks.map((t, i) => (
        <Label key={i} x={xOf(t)} y={PY1 + 17} size={12} anchor="middle" tone={Math.abs(t - s.t) < 1e-6 ? 'app' : 'muted'}>
          {fmtT(t)}
        </Label>
      ))}

      {/* Burn rate */}
      <Html x={624} y={12} w={324} h={186}>
        <MiniTable
          title={`Burn rate lúc ${fmtT(s.t)} (lỗi / 0.1%)`}
          tone="kernel"
          head={['cửa sổ', 'tỉ lệ lỗi', 'burn']}
          rows={s.burns.map((b) => [
            b.w,
            pct(b.ratio, b.ratio >= 0.1 ? 0 : 2),
            <b key="b" style={{ color: b.burn >= 14.4 ? 'var(--c-danger)' : b.burn >= 6 ? 'var(--c-kernel)' : 'var(--c-ok)' }}>
              {b.burn >= 100 ? Math.round(b.burn) : b.burn.toFixed(1)}×
            </b>,
          ])}
          highlight={s.burnHl}
        />
      </Html>
      {/* Alerts */}
      <Html x={624} y={206} w={324} h={136}>
        <MiniTable
          title="Alert"
          tone="danger"
          head={['rule', 'điều kiện', 'trạng thái']}
          rows={s.alerts.map((a, i) => [
            ALERT_NAME[i],
            ALERT_COND[i],
            <b key="s" style={{ color: stTone[a.st] }}>
              {a.st}
              {a.fires > 1 ? ` ×${a.fires}` : ''}
            </b>,
          ])}
          highlight={s.alertHl}
        />
      </Html>

      {/* Error budget */}
      <Box x={12} y={354} w={600} h={180} title={`Error budget 30 ngày: ${BUDGET_MIN.toFixed(1)} phút`} sub="thanh = phần đã tiêu" tone="ok" active={fo('budget')}>
        <rect x={12} y={54} width={564} height={26} rx={6} style={{ fill: 'var(--panel-2)', stroke: 'var(--line-2)' }} />
        <rect x={12} y={54} width={Math.min(sc.before, 1) * 564} height={26} rx={6} className="tone-kernel" style={{ fill: 'var(--tone)', opacity: 0.45 }} />
        {usedW > sc.before * 564 + 0.5 && (
          <rect
            x={12 + Math.min(sc.before, 1) * 564}
            y={54}
            width={usedW - Math.min(sc.before, 1) * 564}
            height={26}
            className="tone-danger"
            style={{ fill: 'var(--tone)', opacity: 0.8 }}
          />
        )}
        <Label x={12} y={104} size={14}>
          {`đã dùng ${pct(s.used, 1)} · còn ${pct(remain, 1)} (${(remain * BUDGET_MIN).toFixed(1)} phút)`}
        </Label>
        <Label x={12} y={128} size={14} tone="muted">
          {`trước sự cố: ${pct(sc.before, 0)} · sự cố này: ${pct(Math.max(0, s.used - sc.before), 1)}`}
        </Label>
        <Label x={12} y={154} size={15} tone={s.policy[1]}>
          {`chính sách: ${s.policy[0]}`}
        </Label>
      </Box>

      {/* On-call */}
      <Box x={624} y={354} w={324} h={180} title="Điện thoại on-call" sub={s.pager.length ? `${s.pager.length} thông báo` : 'yên lặng'} tone="app" active={s.pager.length > 0}>
        {s.pager.slice(-6).map((p, i) => (
          <Label key={i} x={12} y={66 + i * 19} size={12} mono tone={p.tone}>
            {`${p.at.padEnd(6)} ${p.text}`}
          </Label>
        ))}
      </Box>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần SLO?</h2>
      <p>
        Không có SLO, "hệ thống ổn không?" là câu hỏi cảm tính. Dev muốn ship nhanh, ops muốn không ai đụng vào production, và cuộc tranh cãi
        không có trọng tài. SLO đưa ra một con số chung: <b>bao nhiêu lỗi là chấp nhận được</b>. Phần lỗi được phép đó, error budget, là ngân
        sách để chi cho rủi ro: deploy, thử nghiệm, migration, chaos test.
      </p>

      <h2>Ba khái niệm</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Là gì</th>
            <th>Ví dụ</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>SLI</td>
            <td>Chỉ số đo trải nghiệm, luôn ở dạng tỉ lệ good/total</td>
            <td>Request không 5xx / tổng request; request &lt; 300 ms / tổng</td>
          </tr>
          <tr>
            <td>SLO</td>
            <td>Mục tiêu nội bộ cho SLI trên một cửa sổ thời gian</td>
            <td>99.9% trong 30 ngày trượt</td>
          </tr>
          <tr>
            <td>SLA</td>
            <td>Cam kết hợp đồng với khách, có phạt tiền</td>
            <td>Ví dụ 99.5%, vi phạm thì có service credit theo hợp đồng. Thường đặt SLO chặt hơn SLA để có dư địa; đây không phải quy luật bắt buộc.</td>
          </tr>
        </tbody>
      </table>

      <h2>Bảng quy đổi error budget (30 ngày)</h2>
      <table>
        <thead>
          <tr>
            <th>SLO</th>
            <th>Budget</th>
            <th>Thời gian tương đương nếu lưu lượng đều</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>99%</td>
            <td>1%</td>
            <td>7.2 giờ</td>
          </tr>
          <tr>
            <td>99.5%</td>
            <td>0.5%</td>
            <td>3.6 giờ</td>
          </tr>
          <tr>
            <td>99.9%</td>
            <td>0.1%</td>
            <td>43.2 phút</td>
          </tr>
          <tr>
            <td>99.95%</td>
            <td>0.05%</td>
            <td>21.6 phút</td>
          </tr>
          <tr>
            <td>99.99%</td>
            <td>0.01%</td>
            <td>4.3 phút (không kịp cho người xử lý tay)</td>
          </tr>
        </tbody>
      </table>
      <p>
        Mục tiêu cao thường cần phát hiện và giảm thiệt hại tự động. Với SLI theo request, budget là số request lỗi cho phép; phút sập tương đương chỉ đúng khi lưu lượng đều. Nếu cả ba phụ thuộc đều bắt buộc, lỗi độc lập và không có retry/fallback, ba mức 99.9% cho xác suất thành công khoảng 0.999³ ≈ 99.7%. Tương quan lỗi và cơ chế phục hồi làm kết quả khác đi.
      </p>

      <h2>Burn rate và cách tính ngưỡng</h2>
      <p>
        Burn rate = tỉ lệ lỗi / (1 − SLO). Muốn alert khi "tiêu X% budget trong cửa sổ W", ngưỡng burn rate = X × (30 ngày / W). Ví dụ 2% trong
        1 giờ: 0.02 × 720 = 14.4. 5% trong 6 giờ: 0.05 × 120 = 6. 10% trong 3 ngày: 0.1 × 10 = 1.
      </p>
      <table>
        <thead>
          <tr>
            <th>Alert</th>
            <th>Cửa sổ dài / ngắn</th>
            <th>Burn</th>
            <th>Budget tiêu khi bắn</th>
            <th>Hành động</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Fast</td>
            <td>1h / 5m</td>
            <td>14.4×</td>
            <td>2%</td>
            <td>Page</td>
          </tr>
          <tr>
            <td>Slow</td>
            <td>6h / 30m</td>
            <td>6×</td>
            <td>5%</td>
            <td>Page (hoặc ticket gấp)</td>
          </tr>
          <tr>
            <td>Rất chậm</td>
            <td>3d / 6h</td>
            <td>1×</td>
            <td>10%</td>
            <td>Ticket</td>
          </tr>
        </tbody>
      </table>
      <p>
        Hai cửa sổ cho mỗi alert: cửa sổ dài chống báo động giả (phải tiêu thật nhiều budget), cửa sổ ngắn (1/12 cửa sổ dài) giúp alert tắt
        ngay sau khi sự cố hết. Mô phỏng giả định lưu lượng đều theo thời gian; thực tế lưu lượng ban đêm thấp làm tỉ lệ lỗi dao động mạnh hơn,
        nên service ít traffic cần SLO trên cửa sổ dài hơn hoặc gom nhiều endpoint.
      </p>

      <h2>PromQL thực tế</h2>
      <pre>
        <code>{`# SLI tỉ lệ lỗi 5 phút
sum(rate(http_requests_total{job="api",code=~"5.."}[5m]))
  / sum(rate(http_requests_total{job="api"}[5m]))

# SLI latency: tỉ lệ request nhanh hơn 300 ms (histogram)
sum(rate(http_request_duration_seconds_bucket{job="api",le="0.3"}[5m]))
  / sum(rate(http_request_duration_seconds_count{job="api"}[5m]))

# Budget còn lại trong 30 ngày (1 = còn nguyên, < 0 = đã vỡ SLO)
1 - (
  sum(increase(http_requests_total{job="api",code=~"5.."}[30d]))
  / sum(increase(http_requests_total{job="api"}[30d]))
) / 0.001`}</code>
      </pre>
      <p>
        Truy vấn <code>[30d]</code> và <code>[6h]</code> trên dữ liệu thô rất nặng: dùng recording rule như trong alerts.yml. Công cụ như
        Sloth hoặc Pyrra sinh toàn bộ rule từ một file khai báo SLO ngắn gọn.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Alert theo nguyên nhân thay vì triệu chứng</b>: CPU 90%, disk 80%, một pod restart. Người dùng có thể không hề bị ảnh hưởng.
          Page theo triệu chứng (SLO), còn nguyên nhân đưa vào dashboard và ticket.
        </li>
        <li>
          <b>Đo SLI ở sai chỗ</b>: đo trong app thì không thấy request chết ở load balancer, DNS, hay app crash (không có ai ghi metric). Đo ở
          LB, hoặc thêm synthetic probe từ bên ngoài.
        </li>
        <li>
          <b>Tính 4xx là lỗi</b>: người dùng gõ sai mật khẩu không phải lỗi của bạn. Nhưng 429 do rate limit quá chặt hoặc 404 do deploy hỏng thì
          có thể là: quyết định rõ ràng và ghi lại.
        </li>
        <li>
          <b>Trung bình latency</b> thay cho tỉ lệ request đạt ngưỡng: trung bình che đi đuôi p99 (bài{' '}
          <a href="#/lesson/prometheus-grafana">Prometheus & Grafana</a>).
        </li>
        <li>
          <b>SLO 100%</b> hoặc SLO không ai chịu trách nhiệm: budget không bao giờ được dùng để ra quyết định, nên chỉ là con số trang trí.
        </li>
        <li>
          <b>Không có chính sách khi hết budget</b>, hoặc có nhưng luôn được "ngoại lệ": SLO mất hết sức nặng.
        </li>
      </ul>

      <h2>Góc senior</h2>
      <ul>
        <li>
          <b>Chọn SLO từ dữ liệu</b>: nhìn hiệu năng thực tế vài tháng, đặt SLO hơi dưới mức đó, rồi điều chỉnh theo phản hồi người dùng và chi
          phí. Đừng hứa cao hơn phụ thuộc yếu nhất của bạn.
        </li>
        <li>
          <b>SLO theo hành trình người dùng</b> (đặt hàng, thanh toán, đăng nhập) quan trọng hơn SLO cho từng microservice. Một service nội bộ
          có thể lỗi mà hành trình vẫn thành công nhờ retry/fallback.
        </li>
        <li>
          <b>Error budget là công cụ đàm phán</b>: budget còn nhiều → được phép deploy thường xuyên hơn, chạy thử nghiệm mạnh; budget cạn →
          ưu tiên độ tin cậy, và Product đồng ý từ trước.
        </li>
        <li>
          <b>Mọi page phải hành động được</b>: kèm runbook, dashboard, deploy gần nhất. Đo số page mỗi ca trực; quá 2 sự cố mỗi ca là dấu hiệu
          alert hoặc hệ thống cần sửa.
        </li>
        <li>
          <b>Alertmanager</b>: <code>group_by</code> để gom alert cùng service, <code>inhibit_rules</code> để alert nhanh che alert chậm, route{' '}
          <code>severity=page</code> tới PagerDuty/Opsgenie và <code>ticket</code> tới Slack/Jira.
        </li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>Đặt cảnh báo thế nào để không bị báo động giả liên tục?</b> Alert theo triệu chứng gắn với SLO, dùng burn rate trên hai cửa sổ (dài
          để chắc chắn, ngắn để tắt nhanh), mọi page phải hành động được.
        </li>
        <li>
          <b>SLO 99.9% thì một tháng được sập bao lâu?</b> 43.2 phút (30 ngày).
        </li>
        <li>
          <b>Burn rate 14.4 từ đâu ra?</b> Tiêu 2% budget trong 1 giờ: 0.02 × 720 giờ.
        </li>
        <li>
          <b>Hết error budget thì làm gì?</b> Theo chính sách đã thống nhất: dừng release tính năng, dồn sức cho độ tin cậy, postmortem,
          action item.
        </li>
        <li>
          <b>SLI, SLO, SLA khác nhau thế nào?</b> Đo lường, mục tiêu nội bộ, cam kết hợp đồng.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Kiểm tra file rule trước khi nạp
promtool check rules alerts.yml
# Unit test cho alert (giả lập chuỗi metric, kiểm tra alert bắn đúng lúc)
promtool test rules alerts_test.yml
# Đang có alert nào bắn?
curl -s localhost:9090/api/v1/alerts | jq '.data.alerts[] | {name: .labels.alertname, state}'
# Thử truy vấn burn rate 1 giờ ngay trên Prometheus
curl -sG localhost:9090/api/v1/query --data-urlencode \\
  'query=slo:error_ratio:rate1h / 0.001'
# Xem alert đang ở Alertmanager
amtool alert query --alertmanager.url=http://localhost:9093`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/prometheus-grafana">Prometheus & Grafana</a> (nguồn metric),{' '}
        <a href="#/lesson/logging-tracing">Logging & tracing</a> (tìm nguyên nhân sau khi alert bắn),{' '}
        <a href="#/lesson/circuit-breaker">Circuit breaker</a> (giảm thiệt hại khi phụ thuộc lỗi).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'slo-alerting',
  section: 'infra',
  order: 758,
  level: 'Senior',
  title: 'SLI, SLO & error budget',
  short: 'SLO & error budget',
  summary: 'Đo độ tin cậy theo trải nghiệm người dùng, đặt mục tiêu, dùng error budget để quyết định tốc độ ra tính năng.',
  code: [
    { name: 'alerts.yml', lang: 'shell', source: ALERTS, caption: 'Prometheus rules: SLI, naive alert và burn rate alert' },
    { name: 'budget.txt', lang: 'text', source: BUDGET_TXT, caption: 'Toán của error budget và burn rate' },
    { name: 'policy.txt', lang: 'text', source: POLICY, caption: 'Chính sách khi tiêu / hết budget' },
  ],
  inputs: [
    {
      key: 'incident',
      label: 'Loại sự cố',
      type: 'select',
      options: [
        { value: 'partial', label: 'Deploy lỗi: 2% request lỗi trong 1 giờ' },
        { value: 'outage', label: 'Sập hoàn toàn 25 phút (hết budget)' },
        { value: 'blip', label: 'Gai lỗi 30 giây lặp lại (naive flapping)' },
        { value: 'leak', label: 'Lỗi rỉ rả 0.8% nhiều giờ' },
      ],
      hint: 'Mỗi loại cho thấy một điểm mạnh / yếu của từng kiểu alert.',
    },
  ],
  defaults: { incident: 'partial' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'danger', label: 'Tỉ lệ lỗi 1 phút / alert naive / budget vừa tiêu' },
    { tone: 'net', label: 'Trung bình 1 giờ' },
    { tone: 'dns', label: 'Trung bình 6 giờ / ngưỡng slow burn 6×' },
    { tone: 'kernel', label: 'Ngưỡng fast burn 14.4×' },
    { tone: 'ok', label: 'SLO / budget còn' },
    { tone: 'app', label: 'Thời điểm hiện tại, on-call' },
  ],
};

export default lesson;
