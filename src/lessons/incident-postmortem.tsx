import type { ReactNode } from 'react';
import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Role = 'ic' | 'ops' | 'comms' | 'scribe';
interface Msg {
  who: string;
  text: string;
  tone?: Tone;
}
interface S {
  t: number; // phút kể từ 13:40
  sev: string | null;
  roles: Record<Role, string | null>;
  marks: { t: number; text: string; tone: Tone }[];
  panelTitle: string;
  panel: Msg[];
  status: { text: string; tone: Tone };
  metrics: { mttd?: string; mtta?: string; impact?: string; failed?: string };
  pm: boolean;
}

const T0 = 13 * 60 + 40;
const clock = (t: number) => {
  const m = T0 + Math.round(t);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};
const ERR_START = 12; // 13:52
const DEPLOY_T = 5; // 13:45
const ALERT_T = 22; // 14:02
const fixAt = (strategy: string) => (strategy === 'debug' ? 100 : 39); // 15:20 hoặc 14:19
const RATE = 600; // giao dịch thanh toán / phút giờ trưa

function errAt(t: number, fix: number) {
  if (t < ERR_START) return 0.3;
  if (t < ERR_START + 4) return 0.3 + ((t - ERR_START) / 4) * 11.7;
  if (t < fix) return 12;
  if (t < fix + 2) return 12 - ((t - fix) / 2) * 11.6;
  return 0.4;
}
function failedTx(fix: number, share: number) {
  let n = 0;
  for (let t = ERR_START; t < fix + 2; t++) n += ((errAt(t, fix) - 0.3) / 100) * RATE * share;
  return Math.round(n / 10) * 10;
}
const fmt = (n: number) => n.toLocaleString('vi-VN');

const RUNBOOK = `RUNBOOK: Tỉ lệ lỗi thanh toán cao (PaymentErrorRateHigh)
Cảnh báo: lỗi > 5% trong 5 phút (burn rate ~24x của SLO 99,5%)

1. ACK trong 5 phút. Mở dashboard "Payments / RED".
2. Xác nhận lỗi thật: lỗi hệ thống (5xx, timeout) hay lỗi người dùng (thẻ bị từ chối)?
3. Phân mức theo ảnh hưởng người dùng:
   SEV1  thanh toán/đăng nhập lỗi > 5% cho mọi người dùng, mất/sai dữ liệu tiền
   SEV2  một tính năng hoặc một nhóm người dùng lỗi, có cách vòng
   SEV3  suy giảm nhỏ, không ảnh hưởng tiền; xử lý trong giờ hành chính
4. SEV1/SEV2: mở kênh #inc-<ngày>-<tên>, gọi Incident Commander (IC).
5. IC giao vai: điều tra (ops lead), truyền thông, ghi chép. IC không tự debug.
6. Cập nhật trạng thái: SEV1 mỗi 15 phút, SEV2 mỗi 30 phút, kể cả khi "chưa có gì mới".
7. GIẢM THIỂU TRƯỚC, nguyên nhân gốc sau:
   - Có deploy/đổi config trong 2 giờ qua? → rollback
   - Có feature flag mới bật? → tắt flag
   - Một vùng / một nhà cung cấp lỗi? → chuyển traffic
8. Xác nhận phục hồi: lỗi < 1% liên tục 10 phút.
9. Đóng sự cố, ghi giờ. Hẹn postmortem trong 5 ngày làm việc.

Lệnh:
  kubectl -n payments rollout history deploy/payment-api
  kubectl -n payments rollout undo deploy/payment-api
  kubectl -n payments rollout status deploy/payment-api
`;

const POSTMORTEM = `# Postmortem INC-2026-1204: Thanh toán lỗi 12%
Trạng thái: Đã duyệt · Không đổ lỗi (blameless) · IC: Lan · Ghi: Tùng

## Tác động
13:52–14:19 (27 phút): 12% giao dịch thanh toán lỗi, ~1.800 giao dịch

## Dòng thời gian (giờ +07)
13:45 deploy payment-api v2.31 lên 100% (bỏ qua canary)
13:52 lỗi bắt đầu · 14:02 cảnh báo · 14:04 ack · 14:06 SEV1
14:15 rollback · 14:19 lỗi về 0,4% · 14:45 đóng sự cố

## Nguyên nhân gốc (5 whys)
HTTP client mới có timeout mặc định 2 s; cổng thanh toán p99 2,4 s giờ cao điểm

## Yếu tố góp phần
Bỏ qua canary · Không test timeout với độ trễ thật · Cảnh báo chờ 5 phút

## Chạy tốt / Chưa tốt / May mắn
Rollback 4 phút · Status page muộn 8 phút · Lỗi xảy ra trước đỉnh 19:00

## Hành động khắc phục
| # | Việc                                   | Chủ sở hữu | Hạn   | Ưu tiên |
| 1 | Timeout tường minh 10 s + test độ trễ  | Minh       | 11/12 | P1      |
| 2 | Canary bắt buộc cho payment-api        | Lan        | 18/12 | P1      |
| 3 | Cảnh báo theo từng phương thức TT      | Hà         | 18/12 | P2      |
| 4 | Idempotency-Key cho retry phía client  | Tùng       | 08/01 | P2      |
`;

/* ---------------- Mô phỏng ---------------- */

function build(inputs: Record<string, unknown>) {
  const sev1 = String(inputs.sev ?? 'sev1') === 'sev1';
  const strategy = String(inputs.strategy ?? 'mitigate');
  const mit = strategy !== 'debug';
  const fix = fixAt(strategy);
  const share = sev1 ? 1 : 0.15;
  const failed = failedTx(fix, share);
  const other = failedTx(fixAt(mit ? 'debug' : 'mitigate'), share);
  const SEV = sev1 ? 'SEV1' : 'SEV2';
  const flow = sev1 ? 'mọi giao dịch thanh toán' : 'thanh toán thẻ quốc tế (15% giao dịch)';
  const cadence = sev1 ? 15 : 30;
  const impactMin = fix - ERR_START;
  const resolveT = fix + 26;

  const r = recorder<S>({
    t: DEPLOY_T,
    sev: null,
    roles: { ic: null, ops: null, comms: null, scribe: null },
    marks: [{ t: DEPLOY_T, text: 'deploy', tone: 'app' }],
    panelTitle: '#deploys',
    panel: [
      { who: 'ci-bot', text: 'payment-api v2.31 → production 100% (rolling, 6/6 pod) ✓', tone: 'app' },
      { who: 'ci-bot', text: 'Thay đổi: nâng thư viện HTTP client 3.x → 4.0, dọn code cũ', tone: 'muted' },
      { who: 'Minh', text: 'Thay đổi nhỏ nên mình bỏ qua bước canary nhé', tone: 'muted' },
    ],
    status: { text: 'Mọi hệ thống hoạt động bình thường', tone: 'ok' },
    metrics: {},
    pm: false,
  });

  r.step({
    title: '13:45 deploy payment-api v2.31',
    note: (
      <>
        <p>
          Một bản deploy bình thường: nâng thư viện HTTP client dùng để gọi cổng thanh toán. Test xanh, 6 pod lên đủ. Vì là "thay đổi nhỏ", bước canary
          10% bị bỏ qua.
        </p>
        <p className="muted">
          Ghi nhớ giờ này: câu hỏi hữu ích nhất trong mọi sự cố là <b>"vừa đổi gì?"</b>.
        </p>
      </>
    ),
    code: 'postmortem.md:8',
    log: log.app('deploy payment-api v2.31 100%'),
  });

  r.step(
    {
      title: '13:52 lỗi bắt đầu, chưa ai biết',
      note: (
        <>
          <p>
            Giờ trưa, cổng thanh toán chậm dần: p99 từ 1,1 s lên 2,4 s. HTTP client mới có <b>timeout mặc định 2 giây</b> (bản cũ là 30 giây), nên
            khoảng 12% lời gọi bị cắt. Người dùng ({flow}) thấy "Thanh toán thất bại, vui lòng thử lại".
          </p>
          <p>
            Đồng hồ <b>MTTD</b> (thời gian phát hiện) bắt đầu chạy từ đây, không phải từ lúc cảnh báo kêu.
          </p>
        </>
      ),
      log: log.warn('payment-api: context deadline exceeded (Client.Timeout 2s)'),
    },
    (s) => {
      s.t = 16;
      s.marks.push({ t: ERR_START, text: 'lỗi bắt đầu', tone: 'danger' });
      s.panelTitle = 'Log payment-api';
      s.panel = [
        { who: '13:52:08', text: 'POST /pay 502 2001ms gateway: context deadline exceeded', tone: 'danger' },
        { who: '13:53:40', text: 'POST /pay 502 2000ms gateway: context deadline exceeded', tone: 'danger' },
        { who: '13:55:12', text: 'POST /pay 200 1730ms', tone: 'muted' },
      ];
    },
  );

  r.step(
    {
      title: '14:02 cảnh báo kêu',
      note: (
        <>
          <p>
            Rule cảnh báo: tỉ lệ lỗi &gt; 5% <code>for: 5m</code>. Lỗi vượt 5% lúc 13:54, cộng thời gian đánh giá và gom nhóm, tới 14:02 mới gọi on-call.
            MTTD = <b>10 phút</b>.
          </p>
          <p className="muted">
            Cảnh báo theo burn rate nhiều cửa sổ (5 phút + 1 giờ) thường bắt nhanh hơn mà không ồn. Xem{' '}
            <a href="#/lesson/slo-alerting">SLO & cảnh báo</a>.
          </p>
        </>
      ),
      code: 'runbook.txt:1-2',
      log: log.warn(`ALERT PaymentErrorRateHigh ${sev1 ? '12.1%' : 'card_intl 12.3%'} firing`),
    },
    (s) => {
      s.t = ALERT_T;
      s.marks.push({ t: ALERT_T, text: 'cảnh báo', tone: 'kernel' });
      s.metrics.mttd = '10 phút';
      s.panelTitle = 'PagerDuty → on-call';
      s.panel = [
        { who: 'alert', text: `[FIRING] PaymentErrorRateHigh ${sev1 ? 'all methods 12.1%' : 'method=card_intl 12.3%'} > 5% for 5m`, tone: 'danger' },
        { who: 'alert', text: 'runbook: wiki/runbooks/payment-error-rate', tone: 'muted' },
      ];
    },
  );

  r.step(
    {
      title: '14:04 ack và xác nhận lỗi thật',
      note: (
        <>
          <p>
            Minh (on-call) ack trong 2 phút: <b>MTTA = 2 phút</b>. Việc đầu tiên không phải sửa, mà là <b>xác nhận</b>: dashboard RED cho thấy lỗi là
            502/timeout từ phía mình, không phải thẻ bị ngân hàng từ chối. Số đơn thành công/phút giảm tương ứng.
          </p>
        </>
      ),
      code: 'runbook.txt:4-5',
      log: log.os('on-call Minh: ack'),
    },
    (s) => {
      s.t = 24;
      s.metrics.mtta = '2 phút';
      s.panel.push({ who: 'Minh', text: 'ack. Dashboard xác nhận: 502 timeout tới gateway, không phải decline.', tone: 'app' });
    },
  );

  r.step(
    {
      title: `14:06 phân mức: ${SEV}`,
      note: (
        <>
          <p>
            Mức độ dựa trên <b>ảnh hưởng người dùng</b>, không dựa trên độ khó kỹ thuật.{' '}
            {sev1
              ? 'Lỗi trên mọi giao dịch thanh toán, tức là mất tiền trực tiếp: SEV1. Gọi IC, cập nhật mỗi 15 phút, status page công khai.'
              : 'Chỉ thẻ quốc tế bị lỗi, khách có thể trả bằng ví hoặc thẻ nội địa: SEV2. Vẫn có IC, cập nhật mỗi 30 phút, status page ghi thành phần bị suy giảm.'}
          </p>
          <p className="muted">Phân mức cao rồi hạ xuống rẻ hơn nhiều so với phân mức thấp rồi phát hiện ra mình sai.</p>
        </>
      ),
      code: 'runbook.txt:6-9',
      log: log.warn(`${SEV} declared`),
    },
    (s) => {
      s.t = 26;
      s.sev = SEV;
    },
  );

  r.step(
    {
      title: 'Mở kênh sự cố, gọi Incident Commander',
      note: (
        <>
          <p>
            Một kênh riêng <code>#inc-1204-payment</code>: mọi trao đổi ở một chỗ, người mới vào đọc là hiểu. Không xử lý trong tin nhắn riêng hay
            trong kênh team đang nói chuyện khác.
          </p>
          <p>
            <b>IC</b> (Lan) không debug. IC giữ bức tranh tổng, ra quyết định, giao việc, hỏi "đến giờ cập nhật chưa?". Người sửa tập trung sửa.
          </p>
        </>
      ),
      code: 'runbook.txt:10',
    },
    (s) => {
      s.t = 27;
      s.roles.ic = 'Lan';
      s.panelTitle = '#inc-1204-payment';
      s.panel = [
        { who: 'bot', text: `Sự cố ${SEV} mở lúc 14:06. IC: @Lan. Runbook: payment-error-rate`, tone: 'kernel' },
        { who: 'Lan', text: 'Mình nhận IC. Minh tóm tắt 2 dòng giúp mình: lỗi gì, từ bao giờ?', tone: 'app' },
        { who: 'Minh', text: '12% /pay timeout tới gateway từ 13:52. Chưa rõ nguyên nhân.', tone: 'app' },
      ];
    },
  );

  r.step(
    {
      title: '14:08 giao vai',
      note: (
        <>
          <ul>
            <li>
              <b>Điều tra / ops lead</b>: Minh, người chạm vào hệ thống. Chỉ một người ra lệnh rollback/đổi config để tránh hai người cùng sửa.
            </li>
            <li>
              <b>Truyền thông</b>: Hà (trưởng CSKH): status page, CSKH, ban giám đốc. Kỹ sư không bị hỏi "bao giờ xong" mỗi 2 phút.
            </li>
            <li>
              <b>Ghi chép</b>: Tùng ghi dòng thời gian có giờ phút. Postmortem sau này dựa vào đây.
            </li>
          </ul>
        </>
      ),
      code: 'runbook.txt:11',
    },
    (s) => {
      s.t = 28;
      s.roles = { ic: 'Lan', ops: 'Minh', comms: 'Hà', scribe: 'Tùng' };
      s.panel.push({ who: 'Lan', text: 'Minh: điều tra. Hà: truyền thông. Tùng: ghi timeline. Cập nhật kế tiếp ' + clock(30 + cadence), tone: 'app' });
    },
  );

  r.step(
    {
      title: '14:10 cập nhật trạng thái đầu tiên',
      note: (
        <>
          <p>
            Hà đăng status page và báo CSKH trước khi biết nguyên nhân. Mẫu ngắn: <i>ảnh hưởng gì, từ bao giờ, đang làm gì, cập nhật kế tiếp lúc nào</i>.
            Không hứa giờ xong, không đoán nguyên nhân công khai.
          </p>
          <p className="muted">
            {sev1 ? 'SEV1: cập nhật mỗi 15 phút' : 'SEV2: cập nhật mỗi 30 phút'}, kể cả khi chưa có gì mới. Im lặng làm khách hàng và lãnh đạo lo hơn.
          </p>
        </>
      ),
      code: 'runbook.txt:12',
      log: log.os('statuspage: investigating'),
    },
    (s) => {
      s.t = 30;
      s.status = {
        text: sev1 ? 'Đang điều tra: một phần giao dịch thanh toán thất bại' : 'Thẻ quốc tế: suy giảm. Ví và thẻ nội địa hoạt động bình thường',
        tone: 'danger',
      };
      s.panel.push({ who: 'Hà', text: `Đã đăng status page + báo CSKH. Lần sau ${clock(30 + cadence)}.`, tone: 'dns' });
    },
  );

  if (mit) {
    r.step(
      {
        title: '14:12 "Vừa đổi gì?" → quyết định rollback',
        note: (
          <>
            <p>
              Minh mở lịch sử deploy: payment-api v2.31 lên lúc 13:45, lỗi bắt đầu 13:52. Chưa biết <i>vì sao</i> bản này gây lỗi, nhưng không cần biết.
              Lan quyết: <b>rollback ngay</b>, điều tra sau.
            </p>
            <p>
              Rollback là thao tác đã biết, có thể đảo lại, mất vài phút. Debug là thao tác chưa biết mất bao lâu. Khi người dùng đang mất tiền, chọn thứ
              có thời gian dự đoán được.
            </p>
          </>
        ),
        code: 'runbook.txt:13-14',
        log: log.app('IC decision: rollback payment-api to v2.30'),
      },
      (s) => {
        s.t = 32;
        s.panel.push({ who: 'Minh', text: 'Deploy v2.31 lúc 13:45, lỗi từ 13:52. Đề xuất rollback v2.30.', tone: 'app' });
        s.panel.push({ who: 'Lan', text: 'Đồng ý. Rollback ngay. Root cause để sau.', tone: 'app' });
      },
    );
    r.step(
      {
        title: '14:15 rollback',
        note: (
          <>
            <p>
              <code>kubectl rollout undo</code>: 6 pod được thay lần lượt bằng image v2.30, readiness probe chặn traffic tới pod chưa sẵn sàng. Mất 4
              phút.
            </p>
            <p className="muted">
              Nếu thay đổi nằm sau một <a href="#/lesson/feature-flags">feature flag</a>, giảm thiểu chỉ là tắt flag: vài giây, không cần deploy.
            </p>
          </>
        ),
        code: 'runbook.txt:21-23',
        log: log.os('deployment.apps/payment-api rolled back'),
      },
      (s) => {
        s.t = 35;
        s.panel.push({ who: 'Minh', text: '$ kubectl -n payments rollout undo deploy/payment-api → rolled back', tone: 'kernel' });
      },
    );
    r.step(
      {
        title: '14:19 lỗi về 0,4%: đã giảm thiểu',
        note: (
          <>
            <p>
              Tỉ lệ lỗi rơi về nền 0,4%. Thời gian ảnh hưởng: 13:52 → 14:19 = <b>{impactMin} phút</b>, khoảng <b>{fmt(failed)}</b> giao dịch lỗi.
            </p>
            <p>
              Chưa đóng sự cố: theo runbook phải thấy lỗi dưới 1% liên tục 10 phút. Rollback có thể không phải nguyên nhân thật (trùng hợp với sự cố
              của gateway).
            </p>
          </>
        ),
        code: 'runbook.txt:17',
        log: log.ok('payment error rate 0.4%'),
      },
      (s) => {
        s.t = fix + 2;
        s.marks.push({ t: fix, text: 'rollback', tone: 'ok' });
        s.metrics.impact = `${impactMin} phút`;
        s.metrics.failed = fmt(failed);
        s.panel.push({ who: 'Minh', text: 'Lỗi về 0,4% từ 14:19. Theo dõi tiếp 10 phút.', tone: 'ok' });
      },
    );
    r.step(
      {
        title: '14:30 đã khắc phục, đang theo dõi',
        note: (
          <>
            <p>
              10 phút ổn định. Hà cập nhật status page "Đã khắc phục, đang theo dõi". Lan yêu cầu <b>đóng băng deploy</b> payment-api tới khi tìm ra
              nguyên nhân, và giao Minh viết bản nháp postmortem.
            </p>
            <p className="muted">
              Bình tĩnh đọc diff v2.30 → v2.31 lúc 14:40, Minh thấy thư viện mới đổi timeout mặc định 30 s → 2 s. Tìm nguyên nhân khi không còn ai mất
              tiền thì nhanh và chính xác hơn.
            </p>
          </>
        ),
        code: 'runbook.txt:17-18',
        log: log.ok('statuspage: monitoring'),
      },
      (s) => {
        s.t = fix + 12;
        s.status = { text: 'Đã khắc phục, đang theo dõi. Thanh toán hoạt động bình thường', tone: 'ok' };
        s.panel.push({ who: 'Hà', text: 'Status page: đã khắc phục, đang theo dõi.', tone: 'dns' });
        s.panel.push({ who: 'Lan', text: 'Đóng băng deploy payment-api. Minh viết nháp postmortem.', tone: 'app' });
      },
    );
  } else {
    r.step(
      {
        title: '14:12 lao vào tìm nguyên nhân',
        note: (
          <>
            <p>
              Minh mở trace: span gọi gateway kết thúc đúng 2.000 ms với lỗi timeout. Kết luận vội: <b>"gateway chậm, lỗi bên họ"</b>. Không ai hỏi
              "mình vừa đổi gì?". Lan cũng bị cuốn vào đọc trace cùng.
            </p>
            <p className="muted">Bằng chứng đúng (gateway chậm hơn), kết luận sai (gateway vẫn trả lời trong 2,4 s, bình thường giờ trưa).</p>
          </>
        ),
        code: 'runbook.txt:13',
        log: log.warn('trace: gateway span 2000ms timeout'),
      },
      (s) => {
        s.t = 32;
        s.panel.push({ who: 'Minh', text: 'Trace: span gateway timeout đúng 2000ms. Chắc gateway có vấn đề.', tone: 'app' });
        s.panel.push({ who: 'Lan', text: 'Ok, để mình xem cùng trace...', tone: 'muted' });
      },
    );
    r.step(
      {
        title: '14:30 mở ticket với cổng thanh toán, chờ',
        note: (
          <>
            <p>
              Ticket gửi cổng thanh toán. Họ trả lời sau 15 phút: "p99 của chúng tôi 2,4 s, trong SLA 5 s". Trong lúc chờ, cập nhật trạng thái bị quên:{' '}
              {sev1 ? 'mốc 14:25 trôi qua' : 'mốc 14:40 trôi qua'}, CSKH nhận 140 cuộc gọi.
            </p>
          </>
        ),
        code: 'runbook.txt:12',
        log: log.warn('status update overdue'),
      },
      (s) => {
        s.t = 50;
        s.panel.push({ who: 'Minh', text: 'Đã mở ticket #88213 với gateway, đang chờ phản hồi.', tone: 'app' });
        s.panel.push({ who: 'CSKH', text: 'Có cập nhật gì không? 140 khách gọi rồi.', tone: 'danger' });
      },
    );
    r.step(
      {
        title: '14:48 tìm ra: timeout mặc định 2 giây',
        note: (
          <>
            <p>
              Gateway khẳng định họ không lỗi, Minh mới quay lại xem diff v2.31: thư viện HTTP mới đổi timeout mặc định 30 s → 2 s. Nguyên nhân rõ, sửa
              một dòng.
            </p>
            <p>
              Nhưng hotfix vẫn phải qua review, CI (14 phút), build image, deploy rolling. Mỗi phút chờ là thêm ~{Math.round(RATE * share * 0.117)} giao
              dịch lỗi.
            </p>
          </>
        ),
        code: 'postmortem.md:13',
        log: log.app('root cause: http client default timeout 2s'),
      },
      (s) => {
        s.t = 68;
        s.panel.push({ who: 'Minh', text: 'Tìm ra rồi: client mới timeout mặc định 2s. Làm hotfix.', tone: 'app' });
      },
    );
    r.step(
      {
        title: '15:20 hotfix lên, lỗi về 0,4%',
        note: (
          <>
            <p>
              Hotfix deploy xong lúc 15:20. Thời gian ảnh hưởng: 13:52 → 15:20 = <b>{impactMin} phút</b>, khoảng <b>{fmt(failed)}</b> giao dịch lỗi. Nếu
              rollback ngay lúc 14:12, con số chỉ khoảng <b>{fmt(other)}</b>.
            </p>
            <p>
              Debug trước không sai vì muốn hiểu, mà sai về <b>thứ tự</b>: người dùng chịu lỗi suốt thời gian đội đi học hiểu hệ thống.
            </p>
          </>
        ),
        code: 'runbook.txt:13-16',
        log: log.ok('payment error rate 0.4%'),
      },
      (s) => {
        s.t = fix + 2;
        s.marks.push({ t: fix, text: 'hotfix', tone: 'ok' });
        s.metrics.impact = `${impactMin} phút`;
        s.metrics.failed = fmt(failed);
        s.status = { text: 'Đã khắc phục, đang theo dõi. Thanh toán hoạt động bình thường', tone: 'ok' };
        s.panel.push({ who: 'Minh', text: 'Hotfix v2.32 đã lên. Lỗi về 0,4%.', tone: 'ok' });
      },
    );
  }

  r.step(
    {
      title: `${clock(resolveT)} đóng sự cố, đo đạc`,
      note: (
        <>
          <p>
            Các con số cho postmortem (và để so sánh giữa các sự cố theo thời gian):
          </p>
          <ul>
            <li>
              <b>MTTD</b> (phát hiện): 13:52 → 14:02 = 10 phút.
            </li>
            <li>
              <b>MTTA</b> (nhận việc): 14:02 → 14:04 = 2 phút.
            </li>
            <li>
              <b>Thời gian tới giảm thiểu</b>: {impactMin} phút. Đây là con số người dùng cảm nhận, quan trọng hơn thời gian tìm ra nguyên nhân.
            </li>
          </ul>
        </>
      ),
      code: 'runbook.txt:18',
      log: log.ok(`incident resolved at ${clock(resolveT)}`),
    },
    (s) => {
      s.t = resolveT;
      s.status = { text: 'Đã giải quyết. Mọi hệ thống hoạt động bình thường', tone: 'ok' };
      s.panel.push({ who: 'Lan', text: `Đóng sự cố ${clock(resolveT)}. Postmortem: thứ Ba, 10:00.`, tone: 'ok' });
    },
  );

  const pmStep = (title: string, note: ReactNode, code: string, panelTitle: string, panel: Msg[]) =>
    r.step({ title, note, code }, (s) => {
      s.pm = true;
      s.panelTitle = panelTitle;
      s.panel = panel;
    });

  pmStep(
    'Postmortem: tác động trước tiên',
    <>
      <p>
        Postmortem viết trong vòng 5 ngày làm việc, khi trí nhớ còn mới. Mở đầu bằng <b>tác động đo được</b>: bao lâu, bao nhiêu người, bao nhiêu tiền.
        Người đọc bận (CTO, CSKH) chỉ đọc phần này.
      </p>
      <p className="muted">File postmortem.md bên phải là bản của nhánh SEV1 + rollback. Biểu đồ giờ có thêm đường nét đứt: nhánh còn lại.</p>
    </>,
    'postmortem.md:1-5',
    'Postmortem · Tác động',
    [
      { who: 'Thời gian', text: `13:52 → ${clock(fix)} (${impactMin} phút)` },
      { who: 'Phạm vi', text: flow },
      { who: 'Giao dịch lỗi', text: `~${fmt(failed)} (≈${fmt(failed * 350)}k đ doanh thu bị chặn, một phần khách trả lại sau)` },
      { who: 'CSKH', text: mit ? '38 cuộc gọi' : '140+ cuộc gọi, 12 phản ánh trên mạng xã hội' },
    ],
  );

  pmStep(
    'Dòng thời gian từ ghi chép',
    <p>
      Lấy từ ghi chép của Tùng và log kênh sự cố, có giờ phút chính xác. Dòng thời gian cho thấy khoảng trống nằm ở đâu: phát hiện (10 phút), ra
      quyết định, hay thực thi.
    </p>,
    'postmortem.md:7-10',
    'Postmortem · Dòng thời gian',
    [
      { who: '13:45', text: 'deploy v2.31 lên 100%, bỏ qua canary', tone: 'app' },
      { who: '13:52', text: 'lỗi bắt đầu', tone: 'danger' },
      { who: '14:02', text: 'cảnh báo (MTTD 10 phút)', tone: 'kernel' },
      { who: '14:04', text: 'ack · 14:06 phân mức ' + SEV, tone: 'kernel' },
      ...(mit
        ? [
            { who: '14:12', text: 'quyết định rollback', tone: 'app' as Tone },
            { who: '14:19', text: 'lỗi về 0,4%', tone: 'ok' as Tone },
          ]
        : [
            { who: '14:30', text: 'mở ticket gateway, quên cập nhật trạng thái', tone: 'danger' as Tone },
            { who: '14:48', text: 'tìm ra timeout 2 s', tone: 'app' as Tone },
            { who: '15:20', text: 'hotfix lên, lỗi về 0,4%', tone: 'ok' as Tone },
          ]),
    ],
  );

  pmStep(
    'Nguyên nhân gốc: hỏi "vì sao" năm lần',
    <>
      <p>
        Dừng ở "Minh deploy bản lỗi" là dừng quá sớm và đổ lỗi cho người. Hỏi tiếp cho tới khi chạm tới <b>hệ thống, quy trình</b>: thứ mà sửa một lần
        thì ai làm cũng không lặp lại.
      </p>
      <p className="muted">5 là con số gợi ý, không phải luật. Thường có nhiều nhánh nguyên nhân, không chỉ một chuỗi.</p>
    </>,
    'postmortem.md:12-13',
    'Postmortem · 5 whys',
    [
      { who: 'Vì sao lỗi?', text: '12% lời gọi gateway bị timeout' },
      { who: 'Vì sao timeout?', text: 'client timeout 2 s < p99 của gateway 2,4 s' },
      { who: 'Vì sao 2 s?', text: 'thư viện 4.0 đổi mặc định, code không đặt tường minh' },
      { who: 'Vì sao test không bắt?', text: 'test dùng gateway giả trả lời trong 50 ms' },
      { who: 'Vì sao lên 100% ngay?', text: 'canary là tuỳ chọn, bỏ qua được', tone: 'danger' },
    ],
  );

  pmStep(
    'Yếu tố góp phần, chạy tốt, may mắn',
    <>
      <p>
        <b>Yếu tố góp phần</b> không gây ra sự cố nhưng làm nó tệ hơn: canary bỏ qua được, cảnh báo chờ 5 phút, không có cảnh báo theo từng phương thức
        thanh toán.
      </p>
      <p>
        <b>Cái gì chạy tốt</b> cũng phải ghi để giữ lại: {mit ? 'rollback 4 phút, giao vai rõ ràng.' : 'giao vai rõ ràng, trace có sẵn.'}{' '}
        <b>May mắn</b> là thứ không được trông vào lần sau: lỗi xảy ra trước đỉnh 19:00.
      </p>
    </>,
    'postmortem.md:15-19',
    'Postmortem · Góp phần & bài học',
    [
      { who: 'Góp phần', text: 'canary tuỳ chọn · test không có độ trễ thật · for: 5m', tone: 'danger' },
      ...(mit
        ? [
            { who: 'Chạy tốt', text: 'hỏi "vừa đổi gì" sớm · rollback 4 phút · có IC', tone: 'ok' as Tone },
            { who: 'Chưa tốt', text: 'status page sau 8 phút từ cảnh báo', tone: 'kernel' as Tone },
          ]
        : [
            { who: 'Chạy tốt', text: 'giao vai rõ ràng · trace đầy đủ', tone: 'ok' as Tone },
            { who: 'Chưa tốt', text: 'debug trước 66 phút · IC đi debug · trễ cập nhật', tone: 'kernel' as Tone },
          ]),
      { who: 'May mắn', text: 'xảy ra trước đỉnh 19:00 (gấp 3 traffic)', tone: 'dns' },
    ],
  );

  pmStep(
    'Hành động khắc phục: có chủ, có hạn',
    <>
      <p>
        Mỗi hành động có <b>một người chủ sở hữu</b> (không phải "team backend"), <b>hạn chót</b> và mức ưu tiên, và được tạo thành ticket trong tracker.
        "Cẩn thận hơn khi deploy" không phải hành động: không đo được, không ai làm xong được.
      </p>
      <p className="muted">
        Ưu tiên hành động làm cho lỗi <b>không thể xảy ra</b> (canary bắt buộc, timeout bắt buộc tường minh), hơn là hành động dựa vào trí nhớ con
        người.
      </p>
    </>,
    'postmortem.md:21-26',
    'Postmortem · Hành động',
    [
      { who: 'P1 · Minh · 11/12', text: 'timeout tường minh 10 s + test với độ trễ 3 s', tone: 'app' },
      { who: 'P1 · Lan · 18/12', text: 'canary 10% bắt buộc trong pipeline payment-api', tone: 'app' },
      { who: 'P2 · Hà · 18/12', text: 'cảnh báo lỗi theo từng phương thức thanh toán', tone: 'app' },
      { who: 'P2 · Tùng · 08/01', text: 'Idempotency-Key cho nút "thử lại" (tránh trừ tiền 2 lần)', tone: 'app' },
    ],
  );

  pmStep(
    'Họp review không đổ lỗi',
    <>
      <p>
        Mục tiêu của buổi review là hiểu hệ thống đã để lỗi lọt qua thế nào, không phải tìm người chịu trách nhiệm. Nếu người ta sợ bị phạt, lần sau họ
        sẽ giấu chi tiết, và postmortem mất giá trị.
      </p>
      <p>
        Viết theo hành động và bối cảnh: người đó biết gì lúc đó, vì sao lựa chọn đó hợp lý <i>với thông tin lúc đó</i>.
      </p>
    </>,
    'postmortem.md:2',
    'Viết lại câu đổ lỗi',
    [
      { who: '✗', text: 'Minh bất cẩn bỏ qua canary.', tone: 'danger' },
      { who: '✓', text: 'Pipeline cho phép bỏ qua canary; thay đổi trông nhỏ vì changelog thư viện không nhắc timeout.', tone: 'ok' },
      { who: '✗', text: 'On-call phản ứng chậm.', tone: 'danger' },
      { who: '✓', text: 'Cảnh báo cần 5 phút vượt ngưỡng; on-call ack sau 2 phút.', tone: 'ok' },
    ],
  );

  pmStep(
    'Theo dõi tới khi đóng hết',
    <>
      <p>
        Postmortem hay mà hành động không ai làm thì sự cố sẽ lặp lại. Review hàng tuần các hành động P1/P2 quá hạn. Sự cố chỉ thật sự xong khi mọi
        hành động P1 đã đóng.
      </p>
      <p className="muted">
        Theo dõi xu hướng qua nhiều quý: MTTD, thời gian tới giảm thiểu, số sự cố lặp lại cùng nguyên nhân. Đó mới là thước đo đội vận hành có tốt lên
        không.
      </p>
    </>,
    'postmortem.md:21-26',
    'Tracker · INC-2026-1204',
    [
      { who: 'PAY-412 ✓', text: 'timeout tường minh 10 s (đóng 10/12)', tone: 'ok' },
      { who: 'PAY-413 ✓', text: 'canary bắt buộc (đóng 16/12)', tone: 'ok' },
      { who: 'OBS-88 …', text: 'cảnh báo theo phương thức (đang làm, hạn 18/12)', tone: 'kernel' },
      { who: 'PAY-415 …', text: 'Idempotency-Key (hạn 08/01)', tone: 'muted' },
    ],
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Sự cố là chuỗi việc có trình tự: xác nhận, phân mức theo ảnh hưởng, IC + giao vai, cập nhật đều đặn, <b>giảm thiểu trước</b>, xác nhận phục
            hồi, rồi mới tìm nguyên nhân. Postmortem không đổ lỗi biến một buổi chiều tệ thành các thay đổi hệ thống có chủ và hạn.
          </p>
          <p>
            Đổi <b>Chiến lược</b> trong tab Thử nghiệm để so sánh: {mit ? `debug trước kéo ảnh hưởng lên ~${fmt(other)} giao dịch lỗi` : `rollback ngay chỉ khoảng ${fmt(other)} giao dịch lỗi`}.
            Đổi <b>Mức độ</b> để thấy SEV2 khác SEV1 ở nhịp cập nhật và phạm vi.
          </p>
        </>
      ),
      code: 'runbook.txt:1-18',
    },
    (s) => {
      s.panelTitle = 'Ghi nhớ';
      s.panel = [
        { who: '1', text: 'Phân mức theo ảnh hưởng người dùng' },
        { who: '2', text: 'IC điều phối, không debug' },
        { who: '3', text: '"Vừa đổi gì?" → rollback / tắt flag' },
        { who: '4', text: `Cập nhật mỗi ${cadence} phút, kể cả khi chưa có gì mới` },
        { who: '5', text: 'Postmortem: tác động, timeline, 5 whys, hành động có chủ và hạn' },
      ];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const CX0 = 64;
const CX1 = 566;
const CY0 = 96;
const CY1 = 246;
const TMAX = 120;
const EMAX = 15;
const xOf = (t: number) => CX0 + (t / TMAX) * (CX1 - CX0);
const yOf = (e: number) => CY1 - (e / EMAX) * (CY1 - CY0);

function curve(fix: number, until: number) {
  const pts: string[] = [];
  for (let t = 0; t <= until; t += 1) pts.push(`${xOf(t).toFixed(1)},${yOf(errAt(t, fix)).toFixed(1)}`);
  return pts.join(' ');
}

const ROLE_INFO: { k: Role; title: string; tone: Tone }[] = [
  { k: 'ic', title: 'Chỉ huy (IC)', tone: 'app' },
  { k: 'ops', title: 'Điều tra', tone: 'kernel' },
  { k: 'comms', title: 'Truyền thông', tone: 'dns' },
  { k: 'scribe', title: 'Ghi chép', tone: 'net' },
];

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const sev1 = String(inputs.sev ?? 'sev1') === 'sev1';
  const strategy = String(inputs.strategy ?? 'mitigate');
  const fix = fixAt(strategy);
  const otherFix = fixAt(strategy === 'debug' ? 'mitigate' : 'debug');
  const now = Math.min(s.t, TMAX);
  return (
    <Stage label="Xử lý sự cố và postmortem">
      <Label x={20} y={28} size={17} weight={700}>
        INC-2026-1204 · thanh toán lỗi · {strategy === 'debug' ? 'debug trước' : 'giảm thiểu trước'}
      </Label>
      <Label x={940} y={28} size={17} weight={700} anchor="end" mono tone={s.sev ? 'danger' : 'muted'}>
        {clock(s.t)} · {s.sev ?? 'chưa phân mức'}
      </Label>

      <Box x={20} y={40} w={560} h={232} title="Tỉ lệ lỗi thanh toán (%)" sub={sev1 ? 'mọi phương thức' : 'chỉ thẻ quốc tế'} tone="muted" />
      {[0, 5, 10, 15].map((e) => (
        <g key={e}>
          <line x1={CX0} x2={CX1} y1={yOf(e)} y2={yOf(e)} style={{ stroke: 'var(--line-2)', strokeWidth: 0.8, strokeDasharray: e === 5 ? '0' : '3 4' }} />
          <text x={CX0 - 6} y={yOf(e) + 4} textAnchor="end" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
            {e}
          </text>
        </g>
      ))}
      <text x={CX1} y={yOf(5) - 5} textAnchor="end" fontSize={11} className="mono" style={{ fill: 'var(--c-kernel)' }}>
        ngưỡng 5%
      </text>
      {[0, 30, 60, 90, 120].map((t) => (
        <text key={t} x={xOf(t)} y={264} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
          {clock(t)}
        </text>
      ))}
      {s.pm && (
        <polyline points={curve(otherFix, TMAX)} style={{ fill: 'none', stroke: 'var(--muted)', strokeWidth: 1.6, strokeDasharray: '5 4' }} />
      )}
      <polyline points={curve(fix, now)} style={{ fill: 'none', stroke: 'var(--c-danger)', strokeWidth: 2.4 }} />
      {s.marks.map((m, i) => (
        <g key={i}>
          <line x1={xOf(m.t)} x2={xOf(m.t)} y1={CY0 - 2} y2={CY1} style={{ stroke: `var(--c-${m.tone})`, strokeWidth: 1.2, strokeDasharray: '3 3' }} />
          <text x={xOf(m.t) + 3} y={CY0 + 8 + (i % 2) * 14} fontSize={11.5} className="label" style={{ fill: `var(--c-${m.tone})` }}>
            {m.text}
          </text>
        </g>
      ))}
      <line x1={xOf(now)} x2={xOf(now)} y1={CY0 - 6} y2={CY1 + 2} style={{ stroke: 'var(--text)', strokeWidth: 1.5, transition: 'all var(--dur)' }} />

      {ROLE_INFO.map((ri, i) => {
        const who = s.roles[ri.k];
        return (
          <Box
            key={ri.k}
            x={20 + i * 142}
            y={282}
            w={134}
            h={62}
            title={ri.title}
            sub={who ?? 'chưa giao'}
            tone={who ? ri.tone : 'muted'}
            dashed={!who}
            active={!!who && !s.pm}
          />
        );
      })}

      <Html x={20} y={354} w={560} h={74}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6, height: '100%' }}>
          <Metric label="MTTD" value={s.metrics.mttd} />
          <Metric label="MTTA" value={s.metrics.mtta} />
          <Metric label="Thời gian ảnh hưởng" value={s.metrics.impact} bad={strategy === 'debug'} />
          <Metric label="Giao dịch lỗi" value={s.metrics.failed} bad={strategy === 'debug'} />
        </div>
      </Html>

      <Html x={20} y={438} w={560} h={92}>
        <div
          className={`tone-${s.status.tone}`}
          style={{ height: '100%', border: '1.5px solid var(--tone)', background: 'var(--tone-bg)', borderRadius: 10, padding: '6px 12px' }}
        >
          <div style={{ color: 'var(--muted)', fontSize: 13 }}>status.shopviet.vn · trang trạng thái công khai</div>
          <div style={{ fontSize: 16, fontWeight: 700, marginTop: 4 }}>
            {s.status.tone === 'ok' ? '● ' : '▲ '}
            {s.status.text}
          </div>
        </div>
      </Html>

      <Html x={596} y={40} w={344} h={490}>
        <div className="minitable tone-muted" style={{ height: '100%' }}>
          <div className="minitable-title">{s.panelTitle}</div>
          <div style={{ padding: '6px 10px', display: 'flex', flexDirection: 'column', gap: 6 }}>
            {s.panel.slice(-8).map((m, i) => (
              <div key={i} style={{ fontSize: 13.5, lineHeight: 1.3 }}>
                <b style={{ color: m.tone ? `var(--c-${m.tone})` : 'var(--text)' }}>{m.who}</b>{' '}
                <span style={{ color: m.tone === 'muted' ? 'var(--muted)' : 'var(--text)' }}>{m.text}</span>
              </div>
            ))}
          </div>
        </div>
      </Html>
    </Stage>
  );
}

function Metric({ label, value, bad }: { label: string; value?: string; bad?: boolean }) {
  const tone = value ? (bad ? 'danger' : 'ok') : 'muted';
  return (
    <div className={`tone-${tone}`} style={{ border: '1.5px solid var(--tone)', background: 'var(--tone-bg)', borderRadius: 8, padding: '4px 8px' }}>
      <div style={{ color: 'var(--muted)', fontSize: 12.5 }}>{label}</div>
      <div style={{ fontFamily: 'var(--mono)', fontWeight: 700, fontSize: 15 }}>{value ?? '—'}</div>
    </div>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần quy trình xử lý sự cố?</h2>
      <p>
        Khi thanh toán lỗi 12%, mỗi phút là vài chục giao dịch mất. Không có quy trình, điều thường xảy ra là: năm người cùng nhảy vào debug, không ai
        báo CSKH, hai người cùng sửa config, và sau đó không ai nhớ chính xác chuyện gì xảy ra lúc mấy giờ. Quy trình sự cố biến hỗn loạn thành một
        chuỗi việc rõ vai, rõ nhịp.
      </p>

      <h2>Cách hoạt động</h2>
      <ol>
        <li>
          <b>Phát hiện và xác nhận</b>: cảnh báo dựa trên triệu chứng người dùng thấy (tỉ lệ lỗi, độ trễ), không dựa trên CPU. On-call ack, xác nhận lỗi
          thật.
        </li>
        <li>
          <b>Phân mức</b> theo ảnh hưởng người dùng. Mức quyết định ai được gọi, nhịp cập nhật, có công khai hay không.
        </li>
        <li>
          <b>Kênh sự cố + IC</b>. IC điều phối, giao vai điều tra, truyền thông, ghi chép.
        </li>
        <li>
          <b>Giảm thiểu</b> bằng thao tác đã biết: rollback, tắt feature flag, chuyển traffic, tăng tài nguyên. Rồi xác nhận phục hồi.
        </li>
        <li>
          <b>Đóng</b>, rồi <b>postmortem</b> trong vài ngày, rồi <b>theo dõi hành động</b> tới khi xong.
        </li>
      </ol>

      <h2>Bảng phân mức ví dụ</h2>
      <table>
        <thead>
          <tr>
            <th>Mức</th>
            <th>Ví dụ</th>
            <th>Ai tham gia</th>
            <th>Cập nhật</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>SEV1</td>
            <td>Thanh toán/đăng nhập lỗi diện rộng, mất hoặc sai dữ liệu tiền, rò rỉ dữ liệu</td>
            <td>On-call, IC, truyền thông, lãnh đạo được báo</td>
            <td>15 phút, status page công khai</td>
          </tr>
          <tr>
            <td>SEV2</td>
            <td>Một tính năng hoặc nhóm người dùng lỗi, có cách vòng</td>
            <td>On-call, IC</td>
            <td>30 phút</td>
          </tr>
          <tr>
            <td>SEV3</td>
            <td>Chậm nhẹ, lỗi giao diện, job nền trễ</td>
            <td>Team sở hữu, giờ hành chính</td>
            <td>Trong ticket</td>
          </tr>
        </tbody>
      </table>

      <h2>Giảm thiểu trước hay debug trước?</h2>
      <p>
        Trong mô phỏng: giảm thiểu trước (rollback lúc 14:15) cho 27 phút ảnh hưởng; debug trước cho 88 phút, tức gấp hơn 3 lần số giao dịch lỗi, dù cuối
        cùng cũng tìm ra cùng một nguyên nhân. Rollback có thời gian dự đoán được và đảo lại được; debug thì không. Tìm nguyên nhân khi người dùng đã hết
        bị ảnh hưởng cũng chính xác hơn vì không bị áp lực.
      </p>
      <p>
        Ngoại lệ: khi rollback không an toàn (migration DB không đảo ngược được, dữ liệu đã ghi theo định dạng mới). Vì thế thay đổi schema nên tách
        thành nhiều bước tương thích ngược, và tính năng mới nên nằm sau feature flag.
      </p>

      <h2>Mẫu postmortem</h2>
      <ul>
        <li>Tóm tắt và tác động: bao lâu, bao nhiêu người, bao nhiêu tiền.</li>
        <li>Dòng thời gian có giờ phút.</li>
        <li>Nguyên nhân gốc (5 whys) và yếu tố góp phần.</li>
        <li>Cái gì chạy tốt, chưa tốt, may mắn.</li>
        <li>Hành động: mỗi việc một chủ sở hữu, hạn chót, ưu tiên, ticket.</li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>IC đi debug</b>: không ai trông bức tranh tổng, không ai nhớ cập nhật trạng thái.
        </li>
        <li>
          <b>Im lặng vì "chưa có gì mới"</b>: CSKH và lãnh đạo tự đoán, gọi điện hỏi kỹ sư, làm chậm thêm.
        </li>
        <li>
          <b>Restart/sửa trước khi lưu bằng chứng</b>: chụp dashboard, lưu log, ghi giờ trước khi thao tác.
        </li>
        <li>
          <b>Postmortem đổ lỗi</b>: "lỗi do con người" là điểm bắt đầu của câu hỏi, không phải kết luận.
        </li>
        <li>
          <b>Hành động mơ hồ, không chủ</b>: "tăng cường giám sát", "cẩn thận hơn". Không đo được thì không đóng được.
        </li>
        <li>
          <b>Retry phía client không idempotent</b>: người dùng bấm "thử lại" khi timeout có thể bị trừ tiền hai lần nếu gateway thực ra đã xử lý xong.
          Xem <a href="#/lesson/retry-storm">Retry storm</a>.
        </li>
      </ul>

      <h2>Liên hệ thực tế và lệnh tự kiểm</h2>
      <pre>
        <code>{`# Vừa đổi gì? (câu hỏi đầu tiên)
kubectl -n payments rollout history deploy/payment-api
git log --since="3 hours ago" --oneline -- services/payment
# Giảm thiểu
kubectl -n payments rollout undo deploy/payment-api
kubectl -n payments rollout status deploy/payment-api --timeout=5m
# Xác nhận phục hồi (PromQL)
sum(rate(http_requests_total{job="payment-api",code=~"5.."}[5m]))
  / sum(rate(http_requests_total{job="payment-api"}[5m]))`}</code>
      </pre>
      <ul>
        <li>
          Cảnh báo theo SLO và burn rate: <a href="#/lesson/slo-alerting">SLO & cảnh báo</a>. Log và trace để điều tra:{' '}
          <a href="#/lesson/logging-tracing">Logging & tracing</a>.
        </li>
        <li>
          Công cụ giảm thiểu: <a href="#/lesson/feature-flags">Feature flags</a>, rollback trong <a href="#/lesson/cicd-deploy">CI/CD & deploy</a>.
        </li>
        <li>
          Các ca sự cố để luyện: <a href="#/lesson/slow-api-incident">API chậm</a>, <a href="#/lesson/oom-incident">OOM</a>,{' '}
          <a href="#/lesson/retry-storm">Retry storm</a>. Khoanh vùng trên máy chủ: <a href="#/lesson/linux-perf-triage">Chẩn đoán server chậm</a>.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'incident-postmortem',
  section: 'infra',
  order: 760.95,
  level: 'Middle',
  title: 'Xử lý sự cố & postmortem',
  short: 'On-call, mức độ, runbook, blameless',
  summary:
    'Từ lúc cảnh báo kêu tới khi đóng sự cố: phân mức độ, người chỉ huy, giảm thiểu trước khi tìm nguyên nhân, dòng thời gian, postmortem không đổ lỗi và hành động khắc phục.',
  code: [
    { name: 'runbook.txt', lang: 'text', source: RUNBOOK, caption: 'Runbook cho cảnh báo PaymentErrorRateHigh' },
    { name: 'postmortem.md', lang: 'text', source: POSTMORTEM, caption: 'Postmortem (nhánh SEV1, giảm thiểu trước)' },
  ],
  inputs: [
    {
      key: 'sev',
      label: 'Mức độ sự cố',
      type: 'select',
      options: [
        { value: 'sev1', label: 'SEV1: mọi giao dịch thanh toán' },
        { value: 'sev2', label: 'SEV2: chỉ thẻ quốc tế' },
      ],
    },
    {
      key: 'strategy',
      label: 'Chiến lược',
      type: 'select',
      options: [
        { value: 'mitigate', label: 'Giảm thiểu trước (rollback)' },
        { value: 'debug', label: 'Debug trước (tìm nguyên nhân)' },
      ],
    },
  ],
  defaults: { sev: 'sev1', strategy: 'mitigate' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'danger', label: 'Tỉ lệ lỗi · ảnh hưởng' },
    { tone: 'app', label: 'IC · deploy · quyết định' },
    { tone: 'kernel', label: 'Điều tra · cảnh báo' },
    { tone: 'dns', label: 'Truyền thông' },
    { tone: 'ok', label: 'Đã giảm thiểu' },
  ],
};

export default lesson;
