import type { ReactNode } from 'react';
import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import type { LogEntry } from '../engine/types';
import { Box, Html, Label, MiniTable, Packet, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Strategy = 'rolling' | 'bluegreen' | 'canary';
type StageSt = 'wait' | 'run' | 'ok';
type PodSt = 'R' | 'S' | 'T';

interface Pt {
  t: number;
  agg: number;
  v2: number | null;
}

interface S {
  stages: { st: StageSt; t: string }[];
  v1: string;
  v2: string;
  w2: number;
  deploying: boolean;
  pts: Pt[];
  minute: number;
  affected: number;
  alert: 'none' | 'firing' | 'rolledback' | 'ok';
  status: string;
  statusTone: Tone;
  pkt: null | { key: string; at: number; text: string };
  compare: boolean;
  xMax: number;
}

const RPM = 6000;
const ERR_V1 = 0.2;
const SHA = 'a91f3c2';

const WORKFLOW = `# .github/workflows/deploy.yml
name: deploy
on:
  push:
    branches: [main]
jobs:
  ci:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 20, cache: npm }
      - run: npm ci
      - run: npm run lint
      - run: npm test -- --coverage
      - uses: docker/build-push-action@v6
        with:
          push: true
          tags: registry.shop.vn/api:\${{ github.sha }}
          cache-from: type=gha
          cache-to: type=gha,mode=max
  deploy:
    needs: ci
    runs-on: ubuntu-latest
    environment: production        # có thể yêu cầu người duyệt
    steps:
      - run: ./deploy.sh \${{ github.sha }}
`;

const DEPLOY_SH = `#!/usr/bin/env bash
# deploy.sh <sha>    STRATEGY=rolling | bluegreen | canary
NEW=registry.shop.vn/api:$1
case "$STRATEGY" in
  rolling)
    kubectl set image deploy/api api=$NEW     # maxSurge=1, maxUnavailable=0
    kubectl rollout status deploy/api --timeout=5m ;;
  bluegreen)
    deploy_stack green $NEW && smoke_test green
    switch_lb green                           # 100% traffic đổi một lần
    ;;
  canary)
    for w in 5 25 50 100; do
      set_weight canary $w                    # % traffic vào bản mới
      sleep 300; check_canary || { set_weight canary 0; exit 1; }
    done ;;
esac
# alert "error rate > 1% trong 2 phút liên tiếp" → rollback:
#   rolling: kubectl rollout undo deploy/api | bluegreen: switch_lb blue
`;

const STAGES = [
  { t: 'git push', s: 'main' },
  { t: 'lint', s: 'eslint' },
  { t: 'test', s: 'jest' },
  { t: 'build image', s: 'docker buildx' },
  { t: 'push registry', s: `api:${SHA}` },
  { t: 'deploy', s: 'deploy.sh' },
];
const SX = (i: number) => 20 + i * 156;

interface PStep {
  title: string;
  note: ReactNode;
  code?: string;
  log: LogEntry | LogEntry[];
  w2: number;
  dt: number;
  v1: string;
  v2: string;
  alert?: S['alert'];
  status: string;
  tone: Tone;
}

const errV2 = (bad: boolean) => (bad ? 12 : 0.3);
const agg = (w2: number, bad: boolean) => (w2 * errV2(bad) + (100 - w2) * ERR_V1) / 100;
const pct = (n: number) => `${n.toFixed(n < 1 ? 2 : 1)}%`;

/* ---------------- Kịch bản từng chiến lược ---------------- */

function plan(st: Strategy, bad: boolean): PStep[] {
  if (st === 'rolling') {
    const common: PStep[] = [
      {
        title: 'kubectl set image: tạo pod v2 đầu tiên',
        note: (
          <>
            <p>
              <b>Rolling update</b> thay dần từng pod. Với <code>maxSurge=1, maxUnavailable=0</code>, Kubernetes tạo thêm <b>1</b> pod v2
              trước (5 pod), chờ nó sẵn sàng rồi mới tắt 1 pod v1. Không lúc nào thiếu công suất, chỉ tốn thêm đúng 1 pod.
            </p>
            <p>Pod v2 đang <i>starting</i>: chưa qua readiness probe nên chưa nhận traffic.</p>
          </>
        ),
        code: 'deploy.sh:6',
        log: log.os(`deployment.apps/api image updated → api:${SHA}`),
        w2: 0,
        dt: 0.5,
        v1: 'RRRR',
        v2: 'S',
        status: 'Rollout: 0/4 pod v2 sẵn sàng',
        tone: 'app',
      },
      {
        title: 'Pod v2 ready → nhận 25% traffic, một pod v1 bị tắt',
        note: (
          <>
            <p>
              Readiness probe của pod v2 trả 200: pod được thêm vào endpoint của Service, bắt đầu nhận request. Một pod v1 nhận SIGTERM và
              tắt êm (bài <a href="#/lesson/graceful-shutdown">Graceful shutdown</a>). Giờ 3 v1 + 1 v2: ~25% người dùng gặp bản mới.
            </p>
            {bad && (
              <p>
                Readiness probe chỉ hỏi <code>/healthz</code>, nó không biết <code>/checkout</code> đang lỗi 12%. Error rate tổng tăng lên{' '}
                <b>{pct(agg(25, bad))}</b>, vượt ngưỡng 1%. Alert bắt đầu đếm.
              </p>
            )}
          </>
        ),
        code: 'deploy.sh:7',
        log: bad ? [log.os('pod api-v2-a Ready'), log.warn(`error rate ${pct(agg(25, bad))} > 1% (phút 1)`)] : log.os('pod api-v2-a Ready · api-v1-d Terminating'),
        w2: 25,
        dt: 1,
        v1: 'RRRT',
        v2: 'R',
        status: 'Rollout: 1/4 pod v2',
        tone: bad ? 'kernel' : 'app',
      },
      {
        title: bad ? 'Pod v2 thứ hai: error rate 6% → alert bắn' : 'Pod v2 thứ hai: 50% traffic',
        note: bad ? (
          <>
            <p>
              Rollout không hề biết có lỗi: pod mới vẫn "ready", nên Kubernetes tiếp tục thay pod. 50% traffic sang v2, error rate{' '}
              <b>{pct(agg(50, bad))}</b>. Hai phút liên tiếp trên 1%: alert <b>bắn</b>, on-call nhận page.
            </p>
            <p>
              Đây là điểm yếu của rolling update thuần: tiến độ dựa vào readiness, không dựa vào chỉ số nghiệp vụ. Thêm công cụ như Argo
              Rollouts/Flagger để tự dừng theo metric.
            </p>
          </>
        ) : (
          <p>
            Pod v2 thứ hai ready, thêm một pod v1 tắt. Error rate vẫn ~{pct(agg(50, bad))}: bản mới khoẻ. Rollout tự tiếp tục, không cần ai
            bấm gì.
          </p>
        ),
        code: 'deploy.sh:7',
        log: bad ? [log.warn(`error rate ${pct(agg(50, bad))} > 1% (phút 2)`), log.warn('ALERT HighErrorRate firing → page on-call')] : log.os('2/4 pod v2 ready'),
        w2: 50,
        dt: 1,
        v1: 'RRT',
        v2: 'RR',
        alert: bad ? 'firing' : undefined,
        status: bad ? `ALERT: error rate ${pct(agg(50, bad))} > 1%` : 'Rollout: 2/4 pod v2',
        tone: bad ? 'danger' : 'app',
      },
    ];
    if (bad)
      return [
        ...common,
        {
          title: 'Trong lúc người ta mở laptop, rollout đi tiếp 75%',
          note: (
            <p>
              On-call mất vài phút để xác nhận alert, mở dashboard, tìm deploy vừa xong. Trong lúc đó rollout chạy tiếp: 75% người dùng đang
              gặp lỗi khi thanh toán. Mỗi phút trễ là hàng trăm đơn hàng thất bại.
            </p>
          ),
          log: log.warn(`error rate ${pct(agg(75, bad))} · on-call đang xác nhận`),
          w2: 75,
          dt: 0.5,
          v1: 'RT',
          v2: 'RRR',
          alert: 'firing',
          status: `ALERT: error rate ${pct(agg(75, bad))}, chưa rollback`,
          tone: 'danger',
        },
        {
          title: 'kubectl rollout undo: cuộn ngược về v1',
          note: (
            <>
              <p>
                <code>kubectl rollout undo deploy/api</code> quay về ReplicaSet trước. Rollback cũng là một rolling update theo chiều ngược:
                tạo lại pod v1, tắt dần pod v2. Mất thêm khoảng một phút nữa mới về 0%.
              </p>
              <p>Image v1 vẫn còn trên registry và trên node (tag theo git SHA, không ghi đè): rollback nhanh vì không phải build lại.</p>
            </>
          ),
          code: 'deploy.sh:18-19',
          log: [log.os('deployment.apps/api rolled back'), log.warn(`error rate ${pct(agg(25, bad))}`)],
          w2: 25,
          dt: 1,
          v1: 'RRS',
          v2: 'RT',
          alert: 'firing',
          status: 'Rollback đang chạy: 2/4 pod v1 ready',
          tone: 'kernel',
        },
        {
          title: 'Rollback xong: 100% v1',
          note: (
            <p>
              Mọi pod v2 đã tắt, error rate về {pct(ERR_V1)}. Tổng cộng ~4.5 phút từ lúc pod lỗi đầu tiên nhận traffic. Việc tiếp theo:{' '}
              <b>postmortem</b>, viết test cho <code>/checkout</code> với coupon, và cân nhắc canary cho thay đổi nhạy cảm.
            </p>
          ),
          log: log.ok('alert resolved · 4/4 pod v1'),
          w2: 0,
          dt: 1,
          v1: 'RRRR',
          v2: '',
          alert: 'rolledback',
          status: 'Đã rollback về v1 (1.4.2)',
          tone: 'ok',
        },
      ];
    return [
      ...common,
      {
        title: 'Pod v2 thứ ba: 75%',
        note: <p>Lặp lại: tạo 1 pod v2, chờ ready, tắt 1 pod v1. Người dùng không thấy gián đoạn vì luôn có đủ 4 pod sẵn sàng.</p>,
        log: log.os('3/4 pod v2 ready'),
        w2: 75,
        dt: 1,
        v1: 'RT',
        v2: 'RRR',
        status: 'Rollout: 3/4 pod v2',
        tone: 'app',
      },
      {
        title: 'Rollout hoàn tất: 100% v2',
        note: (
          <p>
            <code>kubectl rollout status</code> trả về <code>successfully rolled out</code>. ReplicaSet cũ vẫn được giữ (scale 0) để{' '}
            <code>rollout undo</code> nếu cần. Chỉ tốn thêm 1 pod trong ~4 phút.
          </p>
        ),
        code: 'deploy.sh:7',
        log: log.ok('deployment "api" successfully rolled out'),
        w2: 100,
        dt: 1,
        v1: '',
        v2: 'RRRR',
        alert: 'ok',
        status: 'Đã deploy v2 (1.5.0)',
        tone: 'ok',
      },
    ];
  }

  if (st === 'bluegreen') {
    const common: PStep[] = [
      {
        title: 'Dựng môi trường green (v2) song song với blue',
        note: (
          <>
            <p>
              <b>Blue-green</b> giữ hai môi trường đầy đủ. Blue (v1) đang nhận 100% traffic. Ta dựng green: <b>4 pod v2</b> chạy song song,
              chưa nhận request thật nào.
            </p>
            <p>Cái giá: trong lúc deploy cần gấp đôi tài nguyên (8 pod). Với DB dùng chung, schema phải tương thích cả hai phiên bản.</p>
          </>
        ),
        code: 'deploy.sh:9',
        log: log.os('deploy_stack green → 4 pod api-v2 starting'),
        w2: 0,
        dt: 1,
        v1: 'RRRR',
        v2: 'SSSS',
        status: 'Green đang khởi động (8 pod)',
        tone: 'app',
      },
      {
        title: 'Smoke test trên green: pass',
        note: (
          <>
            <p>
              Trước khi đổi traffic, chạy smoke test vào URL nội bộ của green: đăng nhập, xem sản phẩm, <code>/healthz</code>. Tất cả pass.
            </p>
            {bad && (
              <p className="muted">
                Smoke test không có kịch bản thanh toán bằng coupon, nên chưa ai biết <code>/checkout</code> đang hỏng.
              </p>
            )}
          </>
        ),
        code: 'deploy.sh:9',
        log: log.ok('smoke_test green: 14/14 pass'),
        w2: 0,
        dt: 1,
        v1: 'RRRR',
        v2: 'RRRR',
        status: 'Green sẵn sàng, chưa có traffic',
        tone: 'app',
      },
      {
        title: 'Đổi load balancer: 100% traffic sang green',
        note: bad ? (
          <>
            <p>
              Một lệnh đổi đích của LB (hoặc selector của Service): toàn bộ người dùng chuyển sang v2 trong vài giây. Không có trạng thái
              "nửa nọ nửa kia".
            </p>
            <p>
              Và lỗi cũng tới <b>100%</b> người dùng cùng lúc: error rate nhảy lên <b>{pct(agg(100, bad))}</b>.
            </p>
          </>
        ) : (
          <p>
            Một lệnh đổi đích của LB: toàn bộ người dùng chuyển sang v2 trong vài giây. Blue vẫn chạy nguyên đó, sẵn sàng nhận lại traffic.
          </p>
        ),
        code: 'deploy.sh:10',
        log: [log.net('switch_lb: blue → green (100%)'), bad ? log.warn(`error rate ${pct(agg(100, bad))}`) : log.ok('error rate 0.3%')],
        w2: 100,
        dt: 1,
        v1: 'RRRR',
        v2: 'RRRR',
        status: bad ? `Green 100% · error rate ${pct(agg(100, bad))}` : 'Green nhận 100% traffic',
        tone: bad ? 'kernel' : 'app',
      },
    ];
    if (bad)
      return [
        ...common,
        {
          title: 'Alert bắn: error rate 12%',
          note: <p>Phút thứ hai trên ngưỡng: alert bắn. Tín hiệu rất rõ vì 100% traffic đang ở bản lỗi.</p>,
          log: log.warn('ALERT HighErrorRate firing'),
          w2: 100,
          dt: 1,
          v1: 'RRRR',
          v2: 'RRRR',
          alert: 'firing',
          status: `ALERT: error rate ${pct(agg(100, bad))}`,
          tone: 'danger',
        },
        {
          title: 'Rollback = đổi LB về blue, mất vài giây',
          note: (
            <>
              <p>
                Điểm mạnh nhất của blue-green: blue vẫn chạy, đã "ấm" (cache, connection pool), nên rollback chỉ là đổi LB ngược lại.
                Error rate về {pct(ERR_V1)} gần như ngay lập tức.
              </p>
              <p className="muted">
                Nếu v2 đã chạy migration phá vỡ schema (xoá cột v1 cần), đổi LB về blue cũng không cứu được. Migration phải theo kiểu
                expand/contract.
              </p>
            </>
          ),
          code: 'deploy.sh:18-19',
          log: [log.net('switch_lb: green → blue'), log.ok('error rate 0.2%')],
          w2: 0,
          dt: 1,
          v1: 'RRRR',
          v2: 'RRRR',
          alert: 'rolledback',
          status: 'Đã rollback: 100% về blue (v1)',
          tone: 'ok',
        },
        {
          title: 'Giữ green để điều tra, rồi tắt',
          note: <p>Green không nhận traffic nhưng còn đó để đọc log, tái hiện lỗi. Xong thì tắt để thu hồi tài nguyên.</p>,
          log: log.os('scale green → 0'),
          w2: 0,
          dt: 1,
          v1: 'RRRR',
          v2: 'TTTT',
          alert: 'rolledback',
          status: 'Blue 100% · green đang tắt',
          tone: 'ok',
        },
      ];
    return [
      ...common,
      {
        title: 'Theo dõi: ổn định',
        note: <p>Error rate, latency p99 bình thường. Blue vẫn được giữ thêm một thời gian để rollback tức thì nếu có gì phát sinh muộn.</p>,
        log: log.ok('SLO ok sau 2 phút'),
        w2: 100,
        dt: 2,
        v1: 'RRRR',
        v2: 'RRRR',
        alert: 'ok',
        status: 'Green ổn · blue dự phòng',
        tone: 'ok',
      },
      {
        title: 'Tắt blue: green trở thành blue cho lần sau',
        note: <p>Sau thời gian theo dõi, blue bị tắt. Lần deploy tới vai trò đổi ngược: môi trường hiện tại là blue, bản mới là green.</p>,
        log: log.os('scale blue → 0'),
        w2: 100,
        dt: 1,
        v1: 'TTTT',
        v2: 'RRRR',
        alert: 'ok',
        status: 'Đã deploy v2 (1.5.0)',
        tone: 'ok',
      },
    ];
  }

  /* canary */
  const c0: PStep[] = [
    {
      title: 'Tạo 1 pod canary v2, chưa có traffic',
      note: (
        <p>
          <b>Canary</b> ("chim hoàng yến trong mỏ than"): cho một phần nhỏ traffic thật đi vào bản mới, đo, rồi mới tăng dần. Bước đầu
          tạo 1 pod v2 bên cạnh 4 pod v1.
        </p>
      ),
      code: 'deploy.sh:12-13',
      log: log.os('canary api-v2-a starting'),
      w2: 0,
      dt: 0.5,
      v1: 'RRRR',
      v2: 'S',
      status: 'Canary đang khởi động',
      tone: 'app',
    },
    {
      title: 'set_weight 5%: 5% request vào canary',
      note: (
        <p>
          Ingress/service mesh chia traffic theo <b>trọng số</b>, không phụ thuộc số pod: 5% request (khoảng 300 request/phút) vào v2.
          Người dùng không biết mình đang ở nhóm canary. Script ngủ 5 phút để gom đủ mẫu trước khi đánh giá.
        </p>
      ),
      code: 'deploy.sh:14',
      log: log.net('set_weight canary 5'),
      w2: 5,
      dt: 2.5,
      v1: 'RRRR',
      v2: 'R',
      status: 'Canary 5%: đang gom số liệu',
      tone: 'app',
    },
    {
      title: bad ? 'Sau 5 phút: số tổng vẫn dưới ngưỡng' : 'Sau 5 phút: canary khoẻ',
      note: bad ? (
        <>
          <p>
            Error rate <b>tổng</b> chỉ là {pct(agg(5, bad))}: <b>dưới</b> ngưỡng 1%, alert tổng sẽ không bao giờ bắn! Lỗi của 5% traffic bị
            "pha loãng" bởi 95% traffic khoẻ.
          </p>
          <p>Nhưng nhìn riêng canary (đường nét đứt) thì lỗi tới {pct(errV2(bad))}.</p>
        </>
      ) : (
        <p>
          Error rate của canary {pct(errV2(bad))}, gần bằng bản ổn định ({pct(ERR_V1)}); latency p99 tương đương. Đủ điều kiện lên nấc tiếp
          theo.
        </p>
      ),
      code: 'deploy.sh:15',
      log: bad ? log.warn(`tổng ${pct(agg(5, bad))} < 1% · canary ${pct(errV2(bad))}`) : log.ok(`canary error ${pct(errV2(bad))}`),
      w2: 5,
      dt: 2.5,
      v1: 'RRRR',
      v2: 'R',
      status: bad ? `Canary 5% · tổng ${pct(agg(5, bad))}, canary ${pct(errV2(bad))}` : 'Canary 5%: ổn',
      tone: bad ? 'kernel' : 'app',
    },
  ];
  if (bad)
    return [
      ...c0,
      {
        title: 'Phân tích canary: 12% vs 0.2% → fail',
        note: (
          <>
            <p>
              <code>check_canary</code> so chỉ số <b>của riêng canary</b> với bản ổn định: error rate {pct(errV2(bad))} so với {pct(ERR_V1)}
              , vượt xa ngưỡng. Kết luận tự động: bản mới hỏng.
            </p>
            <p>Đây là chìa khoá của canary: phải đo theo phiên bản (label version), không chỉ nhìn số tổng.</p>
          </>
        ),
        code: 'deploy.sh:15',
        log: log.warn(`canary analysis FAIL: error ${pct(errV2(bad))} > 1%`),
        w2: 5,
        dt: 0.2,
        v1: 'RRRR',
        v2: 'R',
        alert: 'firing',
        status: `Canary fail: error ${pct(errV2(bad))}`,
        tone: 'danger',
      },
      {
        title: 'Tự động rollback: weight 0, xoá canary',
        note: (
          <p>
            Script đặt trọng số về 0 và dừng pipeline, không cần người thức dậy lúc 3 giờ sáng. Chỉ 5% người dùng trong 5 phút từng gặp lỗi.
            Pipeline đỏ, team nhận thông báo để sửa.
          </p>
        ),
        code: 'deploy.sh:15',
        log: [log.net('set_weight canary 0'), log.ok('rollback tự động · v1 100%')],
        w2: 0,
        dt: 0.5,
        v1: 'RRRR',
        v2: 'T',
        alert: 'rolledback',
        status: 'Đã rollback canary · 100% v1',
        tone: 'ok',
      },
    ];
  return [
    ...c0,
    {
      title: 'Canary ổn → 25%',
      note: <p>Chỉ số của canary ngang bản cũ. Tăng trọng số lên 25%, thêm pod v2 cho đủ tải, chờ 5 phút nữa.</p>,
      code: 'deploy.sh:13-15',
      log: log.net('check_canary ok → set_weight 25'),
      w2: 25,
      dt: 5,
      v1: 'RRRR',
      v2: 'RR',
      status: 'Canary 25%',
      tone: 'app',
    },
    {
      title: '50%',
      note: <p>Mỗi nấc là một lần kiểm tra. Lỗi hiếm (chỉ xuất hiện ở 1/1000 request) cần nhiều traffic mới lộ ra, nên các nấc sau vẫn có giá trị.</p>,
      code: 'deploy.sh:13-15',
      log: log.net('check_canary ok → set_weight 50'),
      w2: 50,
      dt: 5,
      v1: 'RRR',
      v2: 'RRR',
      status: 'Canary 50%',
      tone: 'app',
    },
    {
      title: '100%: v2 thay hoàn toàn v1',
      note: <p>Nấc cuối: 100% traffic, tắt pod v1. Chậm nhất trong ba chiến lược (~20 phút), đổi lại rủi ro được kiểm soát ở từng bước.</p>,
      code: 'deploy.sh:13-16',
      log: log.ok('canary promoted · v2 100%'),
      w2: 100,
      dt: 5,
      v1: 'TTT',
      v2: 'RRRR',
      alert: 'ok',
      status: 'Đã deploy v2 (1.5.0)',
      tone: 'ok',
    },
  ];
}

function totals(st: Strategy, bad: boolean) {
  const p = plan(st, bad);
  let t = 0;
  let aff = 0;
  let peak = 0;
  for (const x of p) {
    t += x.dt;
    aff += RPM * x.dt * (x.w2 / 100) * (errV2(bad) / 100);
    peak = Math.max(peak, x.v1.length + x.v2.length);
  }
  return { t, aff: Math.round(aff), peak };
}

/* ---------------- Build ---------------- */

function build(inputs: Record<string, unknown>) {
  const strategy = (['rolling', 'bluegreen', 'canary'].includes(String(inputs.strategy)) ? String(inputs.strategy) : 'canary') as Strategy;
  const bad = inputs.bad === undefined ? true : Boolean(inputs.bad);
  const steps = plan(strategy, bad);
  const xMax = Math.max(6, Math.ceil(steps.reduce((a, x) => a + x.dt, 0)));

  const r = recorder<S>({
    stages: STAGES.map(() => ({ st: 'wait' as StageSt, t: 'chờ' })),
    v1: 'RRRR',
    v2: '',
    w2: 0,
    deploying: false,
    pts: [],
    minute: 0,
    affected: 0,
    alert: 'none',
    status: 'Production: api 1.4.2 (v1), 4 pod',
    statusTone: 'muted',
    pkt: null,
    compare: false,
    xMax,
  });
  const s = r.state;
  const stage = (i: number, st: StageSt, t: string) => {
    s.stages[i] = { st, t };
  };

  /* ---------- 0. CI ---------- */
  r.step(
    {
      title: 'git push lên main kích hoạt pipeline',
      note: (
        <>
          <p>
            Bạn merge PR "thêm mã giảm giá khi thanh toán" vào <code>main</code>. GitHub gửi sự kiện <code>push</code>, workflow{' '}
            <code>deploy</code> bắt đầu trên một runner sạch. Production đang chạy <b>v1 (1.4.2)</b> với 4 pod, 6.000 request/phút.
          </p>
          <p>
            Mục tiêu của CI/CD: mọi thay đổi đi qua <b>cùng một con đường tự động</b> từ commit tới production. Không ai SSH vào server
            rồi <code>git pull</code>.
          </p>
          {bad && (
            <p className="muted">
              Ở lần này, code có một bug: áp coupon hết hạn làm <code>/checkout</code> trả 500. Test hiện có không phủ trường hợp đó.
            </p>
          )}
        </>
      ),
      code: 'deploy.yml:3-5',
      log: log.app(`push main ${SHA} "feat: coupon at checkout"`),
    },
    () => {
      stage(0, 'ok', SHA);
      s.pkt = { key: 'commit', at: 0, text: SHA };
    },
  );

  r.step(
    {
      title: 'Runner sạch: checkout, cài Node, npm ci',
      note: (
        <p>
          Mỗi lần chạy, GitHub cấp một máy ảo <b>mới tinh</b>: không còn gì từ lần trước. Ưu điểm: build lặp lại được, không phụ thuộc
          "máy ai đó". Nhược điểm: phải cài lại mọi thứ, nên dùng cache: <code>setup-node</code> với <code>cache: npm</code> lưu thư mục
          cache npm theo hash của <code>package-lock.json</code>.
        </p>
      ),
      code: 'deploy.yml:10-13',
      log: [log.os('checkout a91f3c2'), log.os('npm ci (cache hit) 9s')],
    },
    () => {
      stage(1, 'run', 'npm ci…');
      s.pkt = { key: 'commit', at: 1, text: SHA };
    },
  );

  r.step(
    {
      title: 'Lint: bước rẻ nhất chạy trước',
      note: (
        <p>
          <code>eslint</code> mất vài giây. Đặt sớm theo nguyên tắc <b>fail fast</b>: sai thì dừng ngay, khỏi tốn phút build và test. Mỗi
          bước thất bại làm cả pipeline đỏ và chặn job deploy (nhờ <code>needs: ci</code>).
        </p>
      ),
      code: 'deploy.yml:14',
      log: log.ok('eslint: 0 problems'),
    },
    () => {
      stage(1, 'ok', '✓ 21s');
      s.pkt = { key: 'commit', at: 1, text: SHA };
    },
  );

  r.step(
    {
      title: 'Chạy test: 412 test pass',
      note: (
        <>
          <p>
            Unit test và integration test (có thể dựng Postgres bằng service container). Coverage được báo cáo.{' '}
            {bad
              ? 'Tất cả xanh, nhưng không test nào thử coupon hết hạn. CI chỉ bắt được lỗi mà bạn đã nghĩ tới.'
              : 'Tất cả xanh.'}
          </p>
          <p>
            Vì vậy deploy cần thêm lớp bảo vệ thứ hai: đưa bản mới ra <b>từ từ</b> và <b>đo</b> trên traffic thật.
          </p>
        </>
      ),
      code: 'deploy.yml:15',
      log: log.ok('jest: 412 passed · coverage 81%'),
    },
    () => {
      stage(2, 'ok', '✓ 1m12s');
      s.pkt = { key: 'commit', at: 2, text: SHA };
    },
  );

  r.step(
    {
      title: 'Build image, tag bằng git SHA',
      note: (
        <p>
          <code>docker/build-push-action</code> build image từ Dockerfile multi-stage. Runner CI là máy mới mỗi lần nên không có cache
          layer local; <code>cache-from/cache-to: type=gha</code> lưu cache vào GitHub Actions để lần sau chỉ build lại layer thay đổi (bài{' '}
          <a href="#/lesson/docker-image">Docker image</a>). Tag là <code>{SHA}</code>: mỗi image ứng với đúng một commit, không bao giờ ghi đè.
        </p>
      ),
      code: 'deploy.yml:16-21',
      log: log.os(`buildx: 8/11 CACHED · api:${SHA} 199MB`),
    },
    () => {
      stage(3, 'ok', '✓ 48s');
      s.pkt = { key: 'commit', at: 3, text: `api:${SHA}` };
    },
  );

  r.step(
    {
      title: 'Push lên registry',
      note: (
        <p>
          Image được đẩy lên registry; chỉ các layer mới (vài MB) thực sự được upload. Từ giờ, <b>cùng một image</b> này sẽ chạy ở staging
          và production. Build một lần, deploy nhiều nơi: thứ được test chính là thứ được chạy.
        </p>
      ),
      code: 'deploy.yml:18-19',
      log: log.net(`push registry.shop.vn/api:${SHA}`),
    },
    () => {
      stage(4, 'ok', '✓ 6s');
      s.pkt = { key: 'commit', at: 4, text: `api:${SHA}` };
    },
  );

  const stratName = strategy === 'rolling' ? 'rolling update' : strategy === 'bluegreen' ? 'blue-green' : 'canary';
  r.step(
    {
      title: `Job deploy: chiến lược ${stratName}`,
      note: (
        <>
          <p>
            Job <code>deploy</code> chỉ chạy khi <code>ci</code> thành công (<code>needs: ci</code>). <code>environment: production</code>{' '}
            có thể yêu cầu người duyệt và giữ secret riêng cho production.
          </p>
          <p>
            Câu hỏi bây giờ: đưa v2 tới người dùng <b>như thế nào</b>. Bạn đang xem <b>{stratName}</b>; đổi ở Inputs để so sánh. Bên phải
            là error rate theo phút với ngưỡng alert 1%.
          </p>
        </>
      ),
      code: 'deploy.yml:22-27',
      log: log.app(`./deploy.sh ${SHA} (STRATEGY=${strategy})`),
    },
    () => {
      stage(5, 'run', 'đang chạy');
      s.pkt = { key: 'commit', at: 5, text: `api:${SHA}` };
      s.deploying = true;
      s.pts = [{ t: 0, agg: ERR_V1, v2: null }];
      s.status = `Bắt đầu ${stratName}`;
      s.statusTone = 'app';
    },
  );

  /* ---------- 1. Deploy ---------- */
  for (const x of steps) {
    r.step({ title: x.title, note: x.note, code: x.code, log: x.log }, () => {
      s.pkt = null;
      s.v1 = x.v1;
      s.v2 = x.v2;
      s.w2 = x.w2;
      s.minute += x.dt;
      s.affected += RPM * x.dt * (x.w2 / 100) * (errV2(bad) / 100);
      s.pts.push({ t: s.minute, agg: agg(x.w2, bad), v2: x.w2 > 0 ? errV2(bad) : null });
      if (x.alert) s.alert = x.alert;
      s.status = x.status;
      s.statusTone = x.tone;
      if (x.alert === 'ok') stage(5, 'ok', `✓ ${s.minute} phút`);
      if (x.alert === 'rolledback') stage(5, 'ok', 'rollback');
    });
  }

  r.step(
    {
      title: bad ? 'Sau sự cố: rollback trước, sửa sau' : 'Sau deploy: giữ đường lui',
      note: bad ? (
        <>
          <p>
            Nguyên tắc: khi production lỗi, <b>rollback trước</b> để cầm máu, rồi mới tìm nguyên nhân. "Fix forward" (sửa nhanh rồi deploy
            tiếp) chỉ nên dùng khi rollback không được (vd migration không đảo ngược được).
          </p>
          <p>
            Tiếp theo: viết test tái hiện bug coupon hết hạn, thêm kịch bản thanh toán vào smoke test, postmortem không đổ lỗi. Commit sửa
            lỗi sẽ đi lại đúng pipeline này.
          </p>
        </>
      ) : (
        <p>
          Image <code>api:1.4.2</code> vẫn nằm trên registry, ReplicaSet cũ vẫn được Kubernetes giữ (revisionHistoryLimit). Nếu một lỗi chỉ lộ
          ra sau vài giờ, rollback vẫn là một lệnh. Đừng xoá image cũ quá sớm.
        </p>
      ),
      log: bad ? log.app('postmortem: thiếu test coupon hết hạn') : log.ok('rollout history: revision 13 (v2), 12 (v1)'),
    },
    () => {
      s.status = bad ? 'Pipeline đỏ · chờ bản sửa lỗi' : `Production: api 1.5.0 · ${s.v2.length} pod`;
      s.statusTone = bad ? 'danger' : 'ok';
    },
  );

  /* ---------- 2. So sánh ---------- */
  r.step(
    {
      title: 'So sánh ba chiến lược với cùng bản release',
      note: (
        <>
          <p>
            Bảng tính với cùng giả định ({bad ? 'bản lỗi 12% ở /checkout' : 'bản mới khoẻ'}, 6.000 req/phút, alert khi error rate trên 1%
            hai phút liên tiếp).
          </p>
          <p>
            <b>Rolling</b>: rẻ, mặc định của Kubernetes, nhưng không tự dừng theo metric. <b>Blue-green</b>: chuyển và rollback tức thì,
            tốn gấp đôi tài nguyên, lỗi chạm 100% người dùng. <b>Canary</b>: chậm nhất nhưng giới hạn "bán kính nổ" nhỏ nhất, cần đo theo
            phiên bản và hạ tầng chia traffic.
          </p>
        </>
      ),
      log: log.app('compare: rolling · blue-green · canary'),
    },
    () => {
      s.compare = true;
    },
  );

  r.step(
    {
      title: 'Tổng kết: CI bắt lỗi bạn biết, chiến lược deploy hạn chế lỗi bạn chưa biết',
      note: (
        <>
          <p>
            Pipeline: push → lint → test → build image (tag SHA) → push registry → deploy. Image bất biến giúp rollback chỉ là chạy lại
            image cũ. Chiến lược deploy quyết định <b>bao nhiêu người</b> gặp lỗi và <b>bao lâu</b>.
          </p>
          <p>
            Thử đổi Inputs: <b>canary + bản lỗi</b> (alert tổng không bắn, phân tích canary thì có), <b>rolling + bản lỗi</b> (rollout
            vẫn đi tiếp), <b>blue-green + bản tốt</b> (tốn 8 pod trong lúc deploy).
          </p>
        </>
      ),
      log: log.ok(`xong: ${Math.round(s.affected)} request lỗi ở bản mới`),
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

function Pipeline({ s }: { s: S }) {
  return (
    <>
      {STAGES.map((st, i) => {
        const x = s.stages[i];
        const tone: Tone = x.st === 'ok' ? 'ok' : x.st === 'run' ? 'app' : 'muted';
        return (
          <Box key={st.t} x={SX(i)} y={34} w={140} h={64} title={st.t} sub={x.st === 'wait' ? st.s : x.t} tone={tone} active={x.st === 'run'} dim={x.st === 'wait'} />
        );
      })}
      {STAGES.slice(0, -1).map((_, i) => (
        <Wire key={i} from={[SX(i) + 140, 66]} to={[SX(i + 1), 66]} tone="muted" arrow="end" active={s.stages[i + 1].st === 'run'} />
      ))}
      {s.pkt && <Packet key={s.pkt.key} x={SX(s.pkt.at) + 70} y={112} layers={[{ text: s.pkt.text, tone: 'app' }]} />}
    </>
  );
}

function PodRow({ y, title, sub, pods, prefix, tone, w }: { y: number; title: string; sub: string; pods: string; prefix: string; tone: Tone; w: number }) {
  return (
    <>
      <Box x={230} y={y} w={390} h={130} title={title} sub={sub} tone={tone} dim={pods.length === 0} />
      <text x={608} y={y + 21} textAnchor="end" fontSize={15} style={{ fill: 'var(--c-' + tone + ')', fontWeight: 700 }}>
        {w}%
      </text>
      {pods.split('').map((c, k) => {
        const st = c as PodSt;
        const t: Tone = st === 'R' ? tone : st === 'S' ? 'muted' : 'danger';
        return (
          <g key={k} className={`fit-box tone-${t}`} transform={`translate(${244 + k * 92},${y + 54})`}>
            <rect
              className="fit-frame"
              width={84}
              height={62}
              rx={8}
              style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.5, strokeDasharray: st === 'R' ? undefined : '5 4' }}
            />
            <text x={42} y={25} textAnchor="middle" fontSize={11} className="mono">
              {prefix}-{'abcd'[k]}
            </text>
            <text x={42} y={46} textAnchor="middle" fontSize={13} style={{ fill: 'var(--tone)' }}>
              {st === 'R' ? 'ready' : st === 'S' ? 'starting' : 'terminating'}
            </text>
          </g>
        );
      })}
    </>
  );
}

const ysc = (e: number) => Math.sqrt(Math.min(e, 14) / 14);

function Chart({ s }: { s: S }) {
  const X0 = 680;
  const X1 = 922;
  const Y0 = 304;
  const H = 122;
  const px = (t: number) => X0 + (t / s.xMax) * (X1 - X0);
  const py = (e: number) => Y0 - ysc(e) * H;
  const aggPts = s.pts.map((p) => `${px(p.t)},${py(p.agg)}`).join(' ');
  const v2Pts = s.pts.filter((p) => p.v2 !== null).map((p) => `${px(p.t)},${py(p.v2 as number)}`);
  return (
    <>
      <Box x={640} y={118} w={300} h={212} title="Error rate theo phút" sub="nét liền: tổng · nét đứt: riêng v2" tone="muted" />
      {[0.2, 1, 5, 12].map((e) => (
        <g key={e}>
          <line x1={X0} x2={X1} y1={py(e)} y2={py(e)} style={{ stroke: e === 1 ? 'var(--c-danger)' : 'var(--line-2)', strokeWidth: e === 1 ? 1.5 : 1, strokeDasharray: e === 1 ? '6 4' : '2 4' }} />
          <text x={X0 - 6} y={py(e) + 4} textAnchor="end" fontSize={11} className="mono" style={{ fill: e === 1 ? 'var(--c-danger)' : 'var(--muted)' }}>
            {e}%
          </text>
        </g>
      ))}
      <line x1={X0} x2={X1} y1={Y0} y2={Y0} style={{ stroke: 'var(--line-2)' }} />
      <text x={X1} y={Y0 + 16} textAnchor="end" fontSize={11} style={{ fill: 'var(--muted)' }}>
        {s.xMax} phút
      </text>
      <text x={X0} y={Y0 + 16} fontSize={11} style={{ fill: 'var(--muted)' }}>
        0
      </text>
      {s.pts.length > 1 && <polyline points={aggPts} style={{ fill: 'none', stroke: 'var(--c-app)', strokeWidth: 2.4 }} />}
      {v2Pts.length > 0 && (
        <polyline points={v2Pts.join(' ')} style={{ fill: 'none', stroke: 'var(--c-kernel)', strokeWidth: 2, strokeDasharray: '5 4' }} />
      )}
      {s.pts
        .filter((p) => p.v2 !== null)
        .map((p, i) => (
          <circle key={`v${i}`} cx={px(p.t)} cy={py(p.v2 as number)} r={2.6} style={{ fill: 'var(--c-kernel)' }} />
        ))}
      {s.pts.map((p, i) => (
        <circle key={i}cx={px(p.t)} cy={py(p.agg)} r={3.2} style={{ fill: p.agg > 1 ? 'var(--c-danger)' : 'var(--c-app)' }} />
      ))}
      {!s.deploying && (
        <text x={(X0 + X1) / 2} y={250} textAnchor="middle" fontSize={13} style={{ fill: 'var(--muted)' }}>
          (bắt đầu vẽ khi deploy)
        </text>
      )}
    </>
  );
}

function Stats({ s }: { s: S }) {
  const n1 = s.v1.length;
  const n2 = s.v2.length;
  const row = (a: string, b: string, c?: string) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', whiteSpace: 'nowrap' }}>
      <span style={{ color: 'var(--muted)' }}>{a}</span>
      <span style={{ fontFamily: 'var(--mono)', fontSize: 12, color: c }}>{b}</span>
    </div>
  );
  return (
    <Html x={640} y={340} w={300} h={120}>
      <div className="minitable tone-muted" style={{ padding: '5px 10px', height: '100%', fontSize: 13.5, lineHeight: 1.6 }}>
        {row('Thời gian deploy', `${s.minute.toFixed(1)} phút`)}
        {row('Traffic vào v2', `${s.w2}%`)}
        {row('Pod đang chạy', `${n1 + n2} (${n1} v1 + ${n2} v2)`, n1 + n2 > 5 ? 'var(--c-kernel)' : undefined)}
        {row('Request lỗi ở v2', `${Math.round(s.affected).toLocaleString('vi-VN')}`, s.affected > 50 ? 'var(--c-danger)' : undefined)}
      </div>
    </Html>
  );
}

function Compare({ bad, cur }: { bad: boolean; cur: Strategy }) {
  const list: { k: Strategy; n: string; rb: string }[] = [
    { k: 'rolling', n: 'Rolling', rb: 'rollout undo (~1 phút)' },
    { k: 'bluegreen', n: 'Blue-green', rb: 'đổi LB (vài giây)' },
    { k: 'canary', n: 'Canary', rb: 'weight 0 (tự động)' },
  ];
  const rows = list.map((x) => {
    const t = totals(x.k, bad);
    return [x.n, `${t.t.toFixed(1)} phút`, `${t.peak}`, t.aff.toLocaleString('vi-VN'), x.rb];
  });
  return (
    <Html x={20} y={130} w={600} h={320}>
      <MiniTable
        title={`So sánh (${bad ? 'bản lỗi' : 'bản tốt'})`}
        head={['chiến lược', 'thời gian', 'pod tối đa', 'request lỗi', 'rollback']}
        rows={rows}
        highlight={[list.findIndex((x) => x.k === cur)]}
        tone="app"
      />
      <div style={{ fontSize: 14, marginTop: 10, lineHeight: 1.5 }}>
        <div>• Rolling: mặc định K8s, tốn +1 pod, không tự dừng theo metric.</div>
        <div>• Blue-green: gấp đôi tài nguyên, chuyển và quay lại tức thì.</div>
        <div>• Canary: chậm nhất, ít người gặp lỗi nhất, cần đo theo phiên bản.</div>
      </div>
    </Html>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const strategy = (['rolling', 'bluegreen', 'canary'].includes(String(inputs.strategy)) ? String(inputs.strategy) : 'canary') as Strategy;
  const bad = inputs.bad === undefined ? true : Boolean(inputs.bad);
  const names =
    strategy === 'bluegreen'
      ? ['Blue · v1 1.4.2', 'Green · v2 1.5.0']
      : strategy === 'canary'
        ? ['Stable · v1 1.4.2', 'Canary · v2 1.5.0']
        : ['ReplicaSet cũ · v1 1.4.2', 'ReplicaSet mới · v2 1.5.0'];
  return (
    <Stage label="CI/CD và chiến lược deploy">
      <Pipeline s={s} />
      {s.compare ? (
        <Compare bad={bad} cur={strategy} />
      ) : (
        <>
          <Box x={20} y={196} w={180} h={150} title="Load balancer" sub="6.000 req/phút" tone="net" active={s.deploying}>
            <text x={12} y={78} fontSize={15}>
              v1 → {100 - s.w2}%
            </text>
            <text x={12} y={104} fontSize={15} style={{ fill: s.w2 > 0 ? 'var(--c-kernel)' : 'var(--muted)' }}>
              v2 → {s.w2}%
            </text>
            <text x={12} y={132} fontSize={12} style={{ fill: 'var(--muted)' }}>
              {strategy === 'canary' ? 'chia theo trọng số' : strategy === 'bluegreen' ? 'trỏ về 1 môi trường' : 'chia theo số pod'}
            </text>
          </Box>
          <Wire from={[200, 250]} to={[230, 196]} tone="net" arrow="end" active={s.w2 < 100} />
          <Wire from={[200, 292]} to={[230, 344]} tone="kernel" arrow="end" active={s.w2 > 0} />
          <PodRow y={130} title={names[0]} sub="bản đang chạy" pods={s.v1} prefix="v1" tone="app" w={100 - s.w2} />
          <PodRow y={282} title={names[1]} sub={bad ? 'bug ở /checkout (12% lỗi)' : 'bản mới, khoẻ'} pods={s.v2} prefix="v2" tone="kernel" w={s.w2} />
        </>
      )}
      <Chart s={s} />
      <Stats s={s} />
      <Box x={20} y={472} w={920} h={50} title={s.status} tone={s.statusTone} active={s.alert === 'firing'} />
      <Label x={928} y={503} anchor="end" size={13} tone="muted">
        phút {s.minute.toFixed(1)} · alert: {s.alert === 'none' ? '-' : s.alert === 'firing' ? 'ĐANG BẮN' : s.alert === 'rolledback' ? 'đã xử lý' : 'ổn'}
      </Label>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần CI/CD</h2>
      <p>
        Deploy bằng tay (SSH, <code>git pull</code>, <code>npm install</code>, restart) chậm, không lặp lại được và mỗi người làm một
        kiểu. <b>CI</b> (continuous integration) chạy lint, test, build cho <b>mọi</b> commit để phát hiện lỗi sớm. <b>CD</b> (continuous
        delivery/deployment) đưa đúng artifact đã qua CI lên các môi trường một cách tự động và có thể quay lại.
      </p>
      <ul>
        <li>
          <b>Build một lần, deploy nhiều nơi</b>: image tag theo git SHA chạy ở staging rồi production. Không build lại cho từng môi trường.
        </li>
        <li>
          <b>Fail fast</b>: bước rẻ (lint) trước, bước đắt (build, e2e) sau.
        </li>
        <li>
          <b>Cấu hình và secret</b> tách khỏi image: truyền qua biến môi trường, secret của environment, không nhét vào Dockerfile.
        </li>
      </ul>

      <h2>Ba chiến lược deploy</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Rolling update</th>
            <th>Blue-green</th>
            <th>Canary</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Cách làm</td>
            <td>Thay dần từng pod</td>
            <td>Dựng bản mới đầy đủ, đổi LB một lần</td>
            <td>Cho 1–5% traffic vào bản mới, tăng dần nếu ổn</td>
          </tr>
          <tr>
            <td>Tài nguyên thêm</td>
            <td>+maxSurge (vd 1 pod)</td>
            <td>Gấp đôi trong lúc deploy</td>
            <td>Ít (vài pod)</td>
          </tr>
          <tr>
            <td>Người dùng gặp lỗi</td>
            <td>Tăng dần tới khi ai đó dừng</td>
            <td>100% ngay lập tức</td>
            <td>Chỉ phần trăm canary</td>
          </tr>
          <tr>
            <td>Rollback</td>
            <td>Rolling ngược (phút)</td>
            <td>Đổi LB (giây)</td>
            <td>Đặt weight 0 (giây, tự động được)</td>
          </tr>
          <tr>
            <td>Hai phiên bản chạy cùng lúc</td>
            <td>Có</td>
            <td>Không (trừ lúc chuyển)</td>
            <td>Có, kéo dài</td>
          </tr>
          <tr>
            <td>Cần gì thêm</td>
            <td>Readiness probe tốt</td>
            <td>LB/DNS đổi đích nhanh, DB tương thích</td>
            <td>Chia traffic theo trọng số + metric theo phiên bản</td>
          </tr>
        </tbody>
      </table>

      <h2>Chọn cái nào khi nào</h2>
      <ul>
        <li>
          <b>Rolling</b>: mặc định cho đa số service stateless trên Kubernetes. Kết hợp readiness probe và alert tốt.
        </li>
        <li>
          <b>Blue-green</b>: khi cần chuyển đổi "tất cả hoặc không" (không muốn 2 phiên bản cùng phục vụ), khi cần rollback tức thì, khi
          có thể trả gấp đôi tài nguyên trong thời gian ngắn.
        </li>
        <li>
          <b>Canary</b>: service lớn, traffic nhiều, thay đổi rủi ro (thanh toán, thuật toán xếp hạng). Cần observability theo version
          (bài <a href="#/lesson/prometheus-grafana">Prometheus & Grafana</a>) và công cụ như Argo Rollouts, Flagger, service mesh.
        </li>
        <li>
          <b>Feature flag</b> bổ sung cho cả ba: deploy code tắt sẵn, bật cho 1% người dùng. Tách "deploy" khỏi "release".
        </li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Dùng tag latest</b>: không biết đang chạy commit nào, rollback không xác định. Dùng SHA hoặc semver bất biến.
        </li>
        <li>
          <b>Migration phá vỡ tương thích</b>: trong rolling/canary, v1 và v2 chạy cùng lúc trên cùng DB. Đổi schema theo
          expand → migrate → contract qua nhiều lần deploy; đừng xoá/đổi tên cột trong cùng release.
        </li>
        <li>
          <b>Readiness probe giả</b>: luôn trả 200 kể cả khi chưa kết nối được DB → pod nhận traffic quá sớm. Ngược lại, liveness probe gọi
          DB → DB chậm làm restart hàng loạt pod (bài <a href="#/lesson/k8s-deployment">K8s Deployment</a>).
        </li>
        <li>
          <b>Chỉ nhìn số tổng</b> khi canary 5%: lỗi bị pha loãng dưới ngưỡng. Phải so canary với baseline.
        </li>
        <li>
          <b>Không tắt êm</b>: pod bị kill giữa request khi rolling. Xử lý SIGTERM, preStop, drain (bài{' '}
          <a href="#/lesson/graceful-shutdown">Graceful shutdown</a>).
        </li>
        <li>
          <b>CI không cache</b>: mỗi build mất 10 phút vì cài lại mọi thứ. Cache npm, cache layer Docker.
        </li>
      </ul>

      <h2>Lệnh thực tế</h2>
      <pre>
        <code>{`# Rolling update trên Kubernetes
kubectl set image deploy/api api=registry.shop.vn/api:a91f3c2
kubectl rollout status deploy/api
kubectl rollout history deploy/api
kubectl rollout undo deploy/api              # về bản trước
kubectl rollout undo deploy/api --to-revision=12

# Tạm dừng giữa chừng để quan sát
kubectl rollout pause deploy/api ; kubectl rollout resume deploy/api

# Argo Rollouts (canary có phân tích)
kubectl argo rollouts get rollout api --watch
kubectl argo rollouts abort api              # về stable ngay

# GitHub Actions
gh run list --workflow deploy.yml
gh run view --log-failed`}</code>
      </pre>

      <h2>Liên quan</h2>
      <ul>
        <li>
          <a href="#/lesson/docker-image">Docker image</a>: build có cache, tag bất biến.
        </li>
        <li>
          <a href="#/lesson/k8s-deployment">K8s Deployment</a> và <a href="#/lesson/k8s-ingress-hpa">Ingress & HPA</a>: ReplicaSet, probe,
          chia traffic.
        </li>
        <li>
          <a href="#/lesson/graceful-shutdown">Graceful shutdown</a>: tắt pod cũ không rơi request.
        </li>
        <li>
          <a href="#/lesson/prometheus-grafana">Prometheus & Grafana</a>, <a href="#/lesson/logging-tracing">Logging & tracing</a>: đo để
          biết khi nào rollback.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'cicd-deploy',
  section: 'infra',
  order: 747,
  level: 'Junior',
  title: 'CI/CD & chiến lược deploy: rolling, blue-green, canary',
  short: 'CI/CD & deploy',
  summary: 'Pipeline build, test, đóng image, deploy. So sánh rolling, blue-green, canary và cách rollback.',
  code: [
    { name: 'deploy.yml', lang: 'shell', source: WORKFLOW, caption: 'GitHub Actions: CI rồi deploy' },
    { name: 'deploy.sh', lang: 'shell', source: DEPLOY_SH, caption: 'Ba chiến lược deploy (rút gọn)' },
  ],
  inputs: [
    {
      key: 'strategy',
      label: 'Chiến lược deploy',
      type: 'select',
      options: [
        { value: 'rolling', label: 'Rolling update' },
        { value: 'bluegreen', label: 'Blue-green' },
        { value: 'canary', label: 'Canary (5 → 25 → 50 → 100%)' },
      ],
    },
    { key: 'bad', label: 'Bản release có lỗi', type: 'toggle', hint: 'Bug ở /checkout làm 12% request lỗi, test không bắt được' },
  ],
  defaults: { strategy: 'canary', bad: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'v1 / đang chạy / error rate tổng' },
    { tone: 'kernel', label: 'v2 (bản mới) / error rate riêng v2' },
    { tone: 'ok', label: 'Bước thành công' },
    { tone: 'danger', label: 'Alert / pod đang tắt' },
    { tone: 'net', label: 'Load balancer' },
    { tone: 'muted', label: 'Chưa chạy / đang khởi động' },
  ],
};

export default lesson;
