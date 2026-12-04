import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Scn = 'deploy' | 'drift' | 'rollback';
type At = 'app' | 'cfg' | 'argo' | 'cluster';

interface DiffRow {
  f: string;
  git: string;
  live: string;
}
interface Pod {
  name: string;
  info: string;
  tone: Tone;
}
interface S {
  appLines: string[];
  commits: { t: string; tone: Tone }[];
  diff: DiffRow[];
  sync: [string, Tone];
  health: [string, Tone];
  pods: Pod[];
  job: [string, Tone] | null;
  extra: [string, Tone][];
  pkt: null | { key: string; at: At; layers: PacketLayer[] };
  ev: string[][];
  hl: string[];
  status: [string, Tone];
}

const APP = `apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: shop-api-prod
  namespace: argocd
spec:
  project: shop
  source:
    repoURL: https://github.com/shop/shop-deploy.git
    targetRevision: main
    path: envs/prod
  destination:
    server: https://kubernetes.default.svc
    namespace: shop
  syncPolicy:
    automated:
      prune: true          # resource bị xoá khỏi Git → xoá khỏi cluster
      selfHeal: true       # sửa tay trên cluster → đưa về như Git
    syncOptions:
      - ApplyOutOfSyncOnly=true
    retry:
      limit: 3
      backoff: { duration: 10s, factor: 2 }
  ignoreDifferences:
    - group: apps
      kind: Deployment
      jsonPointers: [/spec/replicas]   # HPA quản lý số replica
`;

const ENV = `# envs/prod/kustomization.yaml
resources:
  - ../../base
  - migrate-job.yaml
  - db-credentials.sealed.yaml
images:
  - name: ghcr.io/shop/api
    newTag: "1.8.0"
---
# envs/prod/migrate-job.yaml: chạy TRƯỚC Deployment
apiVersion: batch/v1
kind: Job
metadata:
  name: migrate-1-8-0
  annotations:
    argocd.argoproj.io/sync-wave: "-1"
spec:
  backoffLimit: 0
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: migrate
          image: ghcr.io/shop/api:1.8.0
          args: ["migrate", "up"]
---
# envs/prod/db-credentials.sealed.yaml: chỉ controller trong cluster giải mã được
apiVersion: bitnami.com/v1alpha1
kind: SealedSecret
metadata: { name: db-credentials, namespace: shop }
spec:
  encryptedData:
    DB_PASSWORD: AgBy3i4OJSWK+PiTySYZZA9rO43cGDEq...
`;

const TERM = `# CI của repo code: build, push image, rồi đổi tag ở repo cấu hình
docker build -t ghcr.io/shop/api:1.8.0 . && docker push ghcr.io/shop/api:1.8.0
cd shop-deploy/envs/staging && kustomize edit set image ghcr.io/shop/api:1.8.0
git commit -am "staging: api 1.8.0" && git push        # staging tự sync
gh pr create --base main --title "prod: api 1.8.0"      # prod: người duyệt merge
# Xem Argo CD thấy gì
argocd app get shop-api-prod
argocd app diff shop-api-prod
argocd app sync shop-api-prod                          # khi không bật auto-sync
argocd app wait shop-api-prod --health --timeout 300
# Ai đó sửa tay trên cluster
kubectl -n shop set env deploy/api LOG_LEVEL=debug
kubectl -n shop get deploy api -o jsonpath='{.spec.template.spec.containers[0].env}'
# Rollback: đảo commit trong Git
git revert 7c2e1d4 && git push
argocd app history shop-api-prod
# Secret: mã hoá trước khi commit
kubectl create secret generic db-credentials --from-literal=DB_PASSWORD=... \\
  --dry-run=client -o yaml | kubeseal -o yaml > db-credentials.sealed.yaml
`;

const ln = (src: string, s: string) => src.split('\n').findIndex((l) => l.includes(s)) + 1;
const A = (a: string, b?: string) => `application.yaml:${ln(APP, a)}${b ? `-${ln(APP, b)}` : ''}`;
const E = (a: string, b?: string) => `envs-prod.yaml:${ln(ENV, a)}${b ? `-${ln(ENV, b)}` : ''}`;
const T = (a: string, b?: string) => `terminal.sh:${ln(TERM, a)}${b ? `-${ln(TERM, b)}` : ''}`;

const SYNCED: [string, Tone] = ['Synced', 'ok'];
const OOS: [string, Tone] = ['OutOfSync', 'kernel'];
const HEALTHY: [string, Tone] = ['Healthy', 'ok'];

const pods = (ver: string, tone: Tone = 'ok', st = 'Running'): Pod[] =>
  ['x1q', 'k8m', 'p2z'].map((sfx) => ({ name: `api-${ver === '1.8.0' ? '9c41f' : ver === '1.7.2' ? '7d4b2' : '5e7aa'}-${sfx}`, info: `api:${ver} · ${st}`, tone }));

function build(inputs: Record<string, unknown>) {
  const scn: Scn = (['deploy', 'drift', 'rollback'].includes(String(inputs.scenario)) ? String(inputs.scenario) : 'deploy') as Scn;
  const auto = inputs.auto !== false;

  const r = recorder<S>({
    appLines: ['main: a91c "fix giỏ hàng"', 'image: api:1.7.2'],
    commits: [
      { t: '3b8d prod: api 1.7.1', tone: 'muted' },
      { t: 'e04a prod: api 1.7.2', tone: 'muted' },
    ],
    diff: [],
    sync: ['?', 'muted'],
    health: ['?', 'muted'],
    pods: pods('1.7.2'),
    job: null,
    extra: [],
    pkt: null,
    ev: [],
    hl: [],
    status: ['', 'muted'],
  });
  const s = r.state;
  const ev = (t: string, who: string, what: string) => {
    s.ev = [...s.ev, [t, who, what]].slice(-3);
  };
  const base = (): DiffRow[] => [
    { f: 'image', git: '1.7.2', live: '1.7.2' },
    { f: 'LOG_LEVEL', git: 'info', live: 'info' },
    { f: 'replicas', git: '(HPA)', live: '4' },
  ];

  /* ---------- Mở đầu chung ---------- */
  r.step(
    {
      title: 'Cách cũ: CI chạy kubectl apply',
      note: (
        <>
          <p>
            Pipeline cũ: test xong, bước cuối của CI chạy <code>kubectl apply -f k8s/</code> vào cluster prod. Gọn, nhưng có ba vấn đề thật:
          </p>
          <ul>
            <li>
              CI giữ <b>kubeconfig quyền admin</b> của prod trong secret. Ai sửa được workflow là có quyền với cả cluster; một action bên thứ ba bị
              chiếm là lộ cluster.
            </li>
            <li>
              CI chỉ đẩy một lần rồi thôi. Sau đó cluster có bị ai sửa tay, bị lệch so với repo, <b>không ai biết</b>.
            </li>
            <li>Muốn biết prod đang chạy gì phải hỏi cluster, không đọc được từ một nơi có lịch sử, có review.</li>
          </ul>
        </>
      ),
      log: log.warn('CI secret: KUBECONFIG_PROD (cluster-admin)'),
    },
    () => {
      s.pkt = { key: 'push', at: 'cluster', layers: [{ text: 'CI: kubectl apply', tone: 'danger' }] };
      s.hl = ['app', 'cluster'];
      s.status = ['CI đẩy vào cluster bằng quyền admin', 'danger'];
      ev('trước đây', 'CI', 'kubectl apply -f k8s/ (push)');
    },
  );

  r.step(
    {
      title: 'GitOps: Git là nguồn sự thật, cluster tự kéo về',
      note: (
        <>
          <p>
            Đảo chiều: một controller <b>chạy trong cluster</b> (Argo CD, Flux) liên tục đọc repo cấu hình và đưa cluster về đúng như Git. Bốn nguyên
            tắc: trạng thái mong muốn được <b>khai báo</b> (YAML), <b>lưu trong Git</b> (có lịch sử, review), được <b>kéo về tự động</b>, và được{' '}
            <b>đối chiếu liên tục</b>.
          </p>
          <p>
            CI không còn quyền gì với cluster: nó chỉ build image và sửa repo cấu hình. Muốn đổi prod thì mở pull request.
          </p>
        </>
      ),
      log: log.ok('CI: không còn kubeconfig · Argo CD pull từ Git'),
    },
    () => {
      s.pkt = { key: 'pull', at: 'argo', layers: [{ text: 'git pull', tone: 'dns' }] };
      s.hl = ['cfg', 'argo'];
      s.status = ['controller trong cluster kéo cấu hình từ Git', 'ok'];
      ev('nay', 'Argo CD', 'đọc shop-deploy/envs/prod (pull)');
    },
  );

  r.step(
    {
      title: 'Hai repo: code và cấu hình',
      note: (
        <>
          <p>
            <b>shop-api</b> chứa code, CI build ra image có tag bất biến (<code>1.8.0</code> hoặc SHA commit). <b>shop-deploy</b> chứa manifest,
            Kustomize overlay hoặc Helm values cho từng môi trường: <code>envs/staging</code>, <code>envs/prod</code>.
          </p>
          <p className="muted">
            Tách repo để: commit đổi tag không kích hoạt lại CI build code; quyền merge vào prod khác quyền merge code; lịch sử repo cấu hình chính là
            nhật ký triển khai, đọc bằng <code>git log</code>.
          </p>
        </>
      ),
      code: E('# envs/prod/kustomization.yaml', 'newTag'),
      log: log.os('shop-deploy: envs/staging, envs/prod'),
    },
    () => {
      s.pkt = null;
      s.hl = ['app', 'cfg'];
      s.status = ['code → image · cấu hình → Git', 'kernel'];
    },
  );

  r.step(
    {
      title: 'Application: nối một thư mục Git với một namespace',
      note: (
        <>
          <p>
            Argo CD quản lý bằng CRD <code>Application</code>: lấy <code>envs/prod</code> ở nhánh <code>main</code>, áp vào namespace{' '}
            <code>shop</code>. <code>syncPolicy.automated</code> quyết định Argo tự sync hay chờ người bấm. Lần này:{' '}
            <b>{auto ? 'bật auto-sync + prune + selfHeal' : 'tắt auto-sync (sync tay)'}</b>.
          </p>
          <p className="muted">Bản thân các Application cũng nên nằm trong Git (mẫu "app of apps"), không tạo bằng tay trên giao diện.</p>
        </>
      ),
      code: auto ? A('kind: Application', 'selfHeal: true') : A('kind: Application', 'namespace: shop'),
      log: log.os(`Application shop-api-prod · automated=${auto ? 'prune,selfHeal' : 'off'}`),
    },
    () => {
      s.hl = ['argo'];
      s.extra = [[auto ? 'auto-sync: prune + selfHeal' : 'sync tay: chờ người bấm', auto ? 'ok' : 'kernel']];
      s.status = [auto ? 'Argo tự sync khi Git đổi' : 'Argo chỉ báo lệch, người quyết sync', 'kernel'];
    },
  );

  r.step(
    {
      title: 'Vòng đối chiếu: desired vs live',
      note: (
        <>
          <p>
            Mỗi 3 phút (hoặc ngay khi GitHub gọi webhook), <b>repo-server</b> render Kustomize/Helm ra manifest: đó là trạng thái <b>mong muốn</b>.{' '}
            <b>application-controller</b> lấy trạng thái <b>thật</b> từ API server (qua watch) và so từng trường.
          </p>
          <p>
            Hai trạng thái độc lập: <b>Sync</b> (Synced/OutOfSync: cluster có giống Git không) và <b>Health</b> (Healthy/Progressing/Degraded:
            Deployment đủ pod sẵn sàng chưa, Job xong chưa). Đang Synced + Healthy với api 1.7.2.
          </p>
        </>
      ),
      code: T('argocd app get', 'argocd app diff'),
      log: log.ok('shop-api-prod: Synced · Healthy · rev e04a'),
    },
    () => {
      s.diff = base();
      s.sync = SYNCED;
      s.health = HEALTHY;
      s.hl = ['argo', 'cluster'];
      s.status = ['cluster giống Git', 'ok'];
    },
  );

  r.step(
    {
      title: 'Polling 3 phút hay webhook?',
      note: (
        <>
          <p>
            Mặc định Argo hỏi Git mỗi 3 phút (<code>timeout.reconciliation: 180s</code>). Với 200 Application, mỗi lần hỏi là một lần{' '}
            <code>git ls-remote</code>; GitHub có thể giới hạn tốc độ. Cấu hình <b>webhook</b> từ GitHub tới <code>argocd-server/api/webhook</code>{' '}
            để Argo biết ngay khi có push, deploy bắt đầu trong vài giây thay vì trung bình 90 giây.
          </p>
          <p className="muted">
            Còn với thay đổi phía cluster thì không cần chờ: controller <b>watch</b> API server nên thấy drift gần như tức thì.
          </p>
        </>
      ),
      code: A('repoURL', 'path: envs/prod'),
      log: log.os('webhook push → refresh shop-api-prod (0.8 s)'),
    },
    () => {
      s.pkt = { key: 'pull', at: 'argo', layers: [{ text: 'webhook', tone: 'dns' }] };
      s.hl = ['cfg', 'argo'];
      s.status = ['Git đổi: webhook · cluster đổi: watch', 'kernel'];
    },
  );

  /* ---------- Deploy ---------- */
  if (scn === 'deploy') {
    r.step(
      {
        title: 'CI build 1.8.0 và đổi tag ở repo cấu hình',
        note: (
          <>
            <p>
              Merge code vào <code>main</code> của shop-api: CI chạy test, build và push <code>ghcr.io/shop/api:1.8.0</code>, rồi commit đổi{' '}
              <code>newTag</code> ở <code>envs/staging</code>. Đây là quyền duy nhất CI cần: ghi vào repo cấu hình (deploy key giới hạn một repo).
            </p>
            <p className="muted">
              Thay vì CI commit, có thể dùng <b>Argo CD Image Updater</b>: nó theo dõi registry và tự commit tag mới theo quy tắc semver.
            </p>
          </>
        ),
        code: T('docker build', 'git commit -am'),
        log: log.app('pushed ghcr.io/shop/api:1.8.0 · staging: api 1.8.0'),
      },
      () => {
        s.appLines = ['main: c2f7 "thanh toán QR"', 'image: api:1.8.0 (đã push)'];
        s.commits = [...s.commits, { t: '91aa staging: api 1.8.0', tone: 'app' }];
        s.pkt = { key: 'ci', at: 'cfg', layers: [{ text: 'tag 1.8.0', tone: 'app' }] };
        s.hl = ['app', 'cfg'];
        s.status = ['CI chỉ ghi Git, không chạm cluster', 'app'];
        ev('10:02', 'CI', 'push image 1.8.0, commit staging');
      },
    );
    r.step(
      {
        title: 'Promote sang prod bằng pull request',
        note: (
          <>
            <p>
              Staging tự sync và chạy smoke test. Promote lên prod = một PR đổi <b>đúng một dòng</b> <code>newTag: "1.8.0"</code> trong{' '}
              <code>envs/prod</code>. Diff nhỏ, dễ review, có người duyệt, CI repo cấu hình chạy <code>kustomize build</code> + kiểm schema.
            </p>
            <p>Cùng một image đi qua mọi môi trường; chỉ cấu hình khác nhau. Không build lại cho prod.</p>
          </>
        ),
        code: T('gh pr create'),
        log: log.os('PR #412 "prod: api 1.8.0" · 1 file, +1 −1 · approved'),
      },
      () => {
        s.commits = [...s.commits, { t: '7c2e prod: api 1.8.0 (#412)', tone: 'app' }];
        s.pkt = null;
        s.hl = ['cfg'];
        s.status = ['promote = PR một dòng, có review', 'app'];
        ev('10:40', 'Lan (review)', 'merge PR #412 vào main');
      },
    );
    r.step(
      {
        title: 'Argo thấy lệch: OutOfSync',
        note: (
          <>
            <p>
              Webhook báo có commit mới, repo-server render lại. Desired giờ có image 1.8.0, thêm Job <code>migrate-1-8-0</code>, và{' '}
              <b>không còn</b> CronJob <code>cleanup-v1</code> (đã xoá trong PR trước). Live vẫn như cũ: ứng dụng chuyển sang <b>OutOfSync</b>.
              Health vẫn Healthy: bản cũ đang chạy tốt.
            </p>
          </>
        ),
        code: T('argocd app diff'),
        log: log.warn('OutOfSync: Deployment/api, Job/migrate-1-8-0, CronJob/cleanup-v1 (requires pruning)'),
      },
      () => {
        s.diff = [
          { f: 'image', git: '1.8.0', live: '1.7.2' },
          { f: 'Job migrate', git: 'có', live: 'chưa có' },
          { f: 'CronJob v1', git: 'đã xoá', live: 'còn' },
          { f: 'replicas', git: '(HPA)', live: '4' },
        ];
        s.sync = OOS;
        s.pkt = { key: 'pull', at: 'argo', layers: [{ text: 'webhook → render', tone: 'dns' }] };
        s.hl = ['argo'];
        s.status = ['3 resource lệch so với Git', 'kernel'];
      },
    );
    r.step(
      {
        title: auto ? 'Auto-sync: Argo tự áp' : 'Sync tay: xem diff rồi mới bấm',
        note: auto ? (
          <p>
            Với <code>automated</code>, Argo sync ngay, không cần ai bấm. Người quyết định là người <b>duyệt PR</b>: merge chính là deploy. Đây là
            lựa chọn phổ biến cho staging, và cho prod ở các đội tin vào review + rollout an toàn.
          </p>
        ) : (
          <>
            <p>
              Không có auto-sync, ứng dụng nằm OutOfSync tới khi có người chạy <code>argocd app diff</code>, đọc, rồi <code>argocd app sync</code> (hoặc
              bấm Sync trên giao diện), thường trong khung giờ deploy đã hẹn.
            </p>
            <p className="muted">Cái giá: Git nói 1.8.0 nhưng prod vẫn 1.7.2; ai đọc Git để biết prod đang chạy gì sẽ hiểu sai.</p>
          </>
        ),
        code: auto ? A('automated:', 'selfHeal: true') : T('argocd app sync'),
        log: auto ? log.ok('auto-sync started (rev 7c2e)') : log.os('10:55 Minh: argocd app sync shop-api-prod'),
      },
      () => {
        s.pkt = { key: 'apply', at: 'cluster', layers: [{ text: 'sync rev 7c2e', tone: 'dns' }] };
        s.hl = ['argo', 'cluster'];
        s.status = ['bắt đầu sync theo wave', 'dns'];
        ev(auto ? '10:41' : '10:55', auto ? 'Argo CD' : 'Minh (on-call)', 'sync rev 7c2e');
      },
    );
    r.step(
      {
        title: 'Wave -1: migration chạy trước Deployment',
        note: (
          <>
            <p>
              Annotation <code>argocd.argoproj.io/sync-wave: "-1"</code> đặt Job migration vào đợt trước. Argo áp wave −1, <b>chờ Job Healthy</b>{' '}
              (Completed), rồi mới sang wave 0 (Deployment). Job lỗi thì sync dừng, Deployment cũ vẫn chạy nguyên: an toàn hơn chạy migration
              trong lúc khởi động pod.
            </p>
            <p className="muted">
              Tên Job có số phiên bản vì spec của Job không sửa được; cách khác là hook <code>PreSync</code> với{' '}
              <code>hook-delete-policy: BeforeHookCreation</code>.
            </p>
          </>
        ),
        code: E('kind: Job', 'args: ["migrate", "up"]'),
        log: log.ok('Job/migrate-1-8-0: Completed (ALTER TABLE orders ADD COLUMN qr_ref) · 14s'),
      },
      () => {
        s.job = ['Job migrate-1-8-0: Completed', 'ok'];
        s.health = ['Progressing', 'kernel'];
        s.hl = ['cluster'];
        s.status = ['wave −1 xong mới sang wave 0', 'ok'];
      },
    );
    r.step(
      {
        title: 'Wave 0: Deployment rolling update',
        note: (
          <>
            <p>
              Argo áp Deployment mới; Kubernetes rolling update như bình thường (<a href="#/lesson/k8s-deployment">Deployment</a>). Argo hiểu health
              của từng loại resource: Deployment chỉ Healthy khi đủ replica mới sẵn sàng. Pod mới kẹt CrashLoop thì Health = Degraded, kéo theo
              cảnh báo.
            </p>
          </>
        ),
        code: T('argocd app wait'),
        log: log.os('Deployment/api: 2/4 updated replicas available'),
      },
      () => {
        s.pods = [pods('1.8.0')[0], pods('1.8.0')[1], { ...pods('1.7.2')[2], info: 'api:1.7.2 · Terminating', tone: 'muted' }];
        s.diff = [
          { f: 'image', git: '1.8.0', live: '1.8.0' },
          { f: 'Job migrate', git: 'có', live: 'Completed' },
          { f: 'CronJob v1', git: 'đã xoá', live: auto ? 'còn' : 'còn' },
          { f: 'replicas', git: '(HPA)', live: '4' },
        ];
        s.hl = ['cluster'];
        s.status = ['rolling update, Health = Progressing', 'kernel'];
      },
    );
    r.step(
      {
        title: auto ? 'Prune: xoá thứ đã bị xoá khỏi Git' : 'Không prune: resource mồ côi còn đó',
        note: auto ? (
          <p>
            <code>prune: true</code>: CronJob <code>cleanup-v1</code> không còn trong Git nên bị xoá khỏi cluster. Thiếu prune, những resource "mồ
            côi" ở lại mãi: CronJob cũ vẫn chạy mỗi đêm, Service cũ vẫn giữ port. Muốn bảo vệ một resource khỏi prune, gắn annotation{' '}
            <code>argocd.argoproj.io/sync-options: Prune=false</code>.
          </p>
        ) : (
          <p>
            Sync tay mặc định không xoá gì: CronJob <code>cleanup-v1</code> vẫn chạy mỗi đêm, Argo đánh dấu "requires pruning". Người sync phải
            tích ô <b>Prune</b> (hoặc <code>argocd app sync --prune</code>). Quên vài lần là cluster đầy resource mồ côi.
          </p>
        ),
        log: auto ? log.ok('pruned CronJob/cleanup-v1') : log.warn('CronJob/cleanup-v1: OutOfSync (requires pruning)'),
      },
      () => {
        s.pods = pods('1.8.0');
        s.diff = [
          { f: 'image', git: '1.8.0', live: '1.8.0' },
          { f: 'Job migrate', git: 'có', live: 'Completed' },
          { f: 'CronJob v1', git: 'đã xoá', live: auto ? 'đã xoá' : 'còn' },
          { f: 'replicas', git: '(HPA)', live: '4' },
        ];
        s.sync = auto ? SYNCED : OOS;
        s.health = HEALTHY;
        s.pkt = null;
        s.hl = ['argo', 'cluster'];
        s.status = auto ? ['Synced + Healthy với 1.8.0', 'ok'] : ['Healthy nhưng còn OutOfSync (cần prune)', 'kernel'];
        ev(auto ? '10:43' : '10:58', 'Argo CD', auto ? 'Synced · Healthy · rev 7c2e' : 'Healthy · CronJob chờ prune');
      },
    );
  }

  /* ---------- Drift ---------- */
  if (scn === 'drift') {
    r.step(
      {
        title: '02:10: on-call sửa tay trên cluster',
        note: (
          <>
            <p>
              Đêm có lỗi thanh toán lạ. Người trực muốn xem log chi tiết, chạy <code>kubectl set env deploy/api LOG_LEVEL=debug</code>. Deployment
              đổi pod template, Kubernetes rollout pod mới với debug log. Đây là thao tác rất tự nhiên, và nó vừa làm cluster <b>lệch</b> khỏi Git.
            </p>
          </>
        ),
        code: T('kubectl -n shop set env'),
        log: log.warn('Minh: kubectl set env deploy/api LOG_LEVEL=debug'),
      },
      () => {
        s.extra = [['Minh: kubectl set env LOG_LEVEL=debug', 'danger'], s.extra[0]];
        s.pods = pods('1.7.2', 'kernel', 'debug');
        s.pkt = { key: 'edit', at: 'cluster', layers: [{ text: 'kubectl set env', tone: 'danger' }] };
        s.hl = ['cluster'];
        s.status = ['cluster vừa bị sửa ngoài Git', 'danger'];
        ev('02:10', 'Minh (on-call)', 'kubectl set env LOG_LEVEL=debug');
      },
    );
    r.step(
      {
        title: 'Argo phát hiện drift trong vài giây',
        note: (
          <>
            <p>
              Controller watch các resource nó quản lý, nên thấy thay đổi gần như ngay: <code>LOG_LEVEL</code> trong Git là <code>info</code>, trên
              cluster là <code>debug</code>. Trạng thái chuyển <b>OutOfSync</b>. <code>argocd app diff</code> cho thấy đúng dòng bị sửa.
            </p>
            <p className="muted">Với cách cũ (CI push), thay đổi này sẽ nằm im không ai biết, cho tới lần deploy sau.</p>
          </>
        ),
        code: T('argocd app diff'),
        log: log.warn('shop-api-prod: OutOfSync · Deployment/api env LOG_LEVEL'),
      },
      () => {
        s.diff = [
          { f: 'image', git: '1.7.2', live: '1.7.2' },
          { f: 'LOG_LEVEL', git: 'info', live: 'debug' },
          { f: 'replicas', git: '(HPA)', live: '4' },
        ];
        s.sync = OOS;
        s.pkt = null;
        s.hl = ['argo'];
        s.status = ['drift: live khác desired', 'kernel'];
      },
    );
    if (auto) {
      r.step(
        {
          title: 'selfHeal: Argo ghi đè, debug log biến mất',
          note: (
            <>
              <p>
                <code>selfHeal: true</code>: sau ~5 giây, Argo áp lại manifest từ Git. <code>LOG_LEVEL</code> về <code>info</code>, Kubernetes rollout
                pod <b>lần nữa</b>. Người trực vừa thấy log debug đã thấy nó tắt, không hiểu vì sao. Mọi <code>kubectl edit</code> trên resource do
                Argo quản lý đều bị hoàn tác như vậy.
              </p>
              <p>
                Đây là điều GitOps hứa: cluster <b>luôn</b> giống Git. Nhưng nó cũng có nghĩa là hotfix bằng tay lúc 2 giờ sáng không còn là một lựa
                chọn.
              </p>
            </>
          ),
          code: A('selfHeal: true'),
          log: log.ok('self-heal: Deployment/api synced to e04a · LOG_LEVEL=info'),
        },
        () => {
          s.diff = base();
          s.sync = SYNCED;
          s.pods = pods('1.7.2');
          s.extra = [['selfHeal hoàn tác sau ~5 s', 'ok'], ['auto-sync: prune + selfHeal', 'ok']];
          s.pkt = { key: 'apply', at: 'cluster', layers: [{ text: 'self-heal', tone: 'dns' }] };
          s.hl = ['argo', 'cluster'];
          s.status = ['cluster bị kéo về như Git', 'ok'];
          ev('02:10', 'Argo CD', 'self-heal: LOG_LEVEL=info');
        },
      );
      r.step(
        {
          title: 'Muốn đổi thì đổi trong Git',
          note: (
            <>
              <p>Hai cách đúng cho người trực:</p>
              <ul>
                <li>
                  Mở PR đổi <code>LOG_LEVEL</code> (một dòng), merge, Argo áp. Mất 2–3 phút, đổi lại có lịch sử: sáng mai cả đội biết ai bật debug, khi
                  nào, và có PR để tắt lại.
                </li>
                <li>
                  Sự cố thật sự gấp: tạm tắt auto-sync của đúng ứng dụng đó (<code>argocd app set shop-api-prod --sync-policy none</code>), sửa tay,
                  ghi vào kênh sự cố, rồi đưa thay đổi vào Git và bật lại. Quy trình "break-glass" phải được viết trước.
                </li>
              </ul>
              <p className="muted">Mức log thay đổi thường xuyên hợp với feature flag/runtime config hơn là env của Deployment.</p>
            </>
          ),
          log: log.os('PR #415 "prod: LOG_LEVEL=debug (tạm, tới 06:00)"'),
        },
        () => {
          s.commits = [...s.commits, { t: 'b51f prod: LOG_LEVEL=debug', tone: 'app' }];
          s.pkt = null;
          s.hl = ['cfg'];
          s.status = ['thay đổi đi qua PR, có lịch sử', 'ok'];
        },
      );
    } else {
      r.step(
        {
          title: 'Không selfHeal: OutOfSync nằm đó nhiều ngày',
          note: (
            <>
              <p>
                Argo chỉ báo, không sửa. Debug log chạy tiếp; người trực quên, ứng dụng vàng OutOfSync trên dashboard nhiều ngày, mọi người quen dần với
                màu vàng. Log debug tăng gấp ba lượng log (bài <a href="#/lesson/log-pipeline">Pipeline thu thập log</a>).
              </p>
            </>
          ),
          log: log.warn('shop-api-prod OutOfSync 3 ngày'),
        },
        () => {
          s.extra = [['OutOfSync 3 ngày, không ai xử lý', 'danger'], ['sync tay: chờ người bấm', 'kernel']];
          s.hl = ['argo'];
          s.status = ['drift tồn tại, cảnh báo bị lờ', 'danger'];
          ev('+3 ngày', 'Argo CD', 'vẫn OutOfSync (LOG_LEVEL)');
        },
      );
      r.step(
        {
          title: 'Lần sync sau xoá thay đổi tay mà không ai báo',
          note: (
            <>
              <p>
                Thứ hai, deploy 1.8.0 bằng sync tay. Sync áp toàn bộ manifest từ Git: <code>LOG_LEVEL</code> về info. Lần này vô hại, nhưng nếu thay đổi
                tay là một hotfix quan trọng (tăng memory limit vì OOM, đổi URL dịch vụ ngân hàng) thì nó biến mất đúng lúc deploy, và sự cố cũ quay
                lại mà không ai nối được hai chuyện.
              </p>
              <p>
                Drift không được xử lý chỉ là sự cố hoãn lại. Nếu chưa bật selfHeal, ít nhất phải <b>cảnh báo</b> khi OutOfSync quá 30 phút.
              </p>
            </>
          ),
          code: T('argocd app sync'),
          log: log.warn('sync 1.8.0: LOG_LEVEL debug → info (thay đổi tay bị ghi đè)'),
        },
        () => {
          s.diff = [
            { f: 'image', git: '1.8.0', live: '1.8.0' },
            { f: 'LOG_LEVEL', git: 'info', live: 'info' },
            { f: 'replicas', git: '(HPA)', live: '4' },
          ];
          s.sync = SYNCED;
          s.pods = pods('1.8.0');
          s.extra = [['thay đổi tay mất khi sync', 'danger'], ['sync tay: chờ người bấm', 'kernel']];
          s.pkt = { key: 'apply', at: 'cluster', layers: [{ text: 'sync 1.8.0', tone: 'dns' }] };
          s.hl = ['cluster'];
          s.status = ['drift bị xoá bất ngờ khi deploy', 'danger'];
          ev('thứ hai', 'Minh', 'sync 1.8.0: ghi đè LOG_LEVEL');
        },
      );
    }
    r.step(
      {
        title: 'HPA và replicas: lệch có chủ đích',
        note: (
          <>
            <p>
              HPA đổi <code>spec.replicas</code> của Deployment liên tục (3 → 8 lúc cao điểm). Nếu Git ghi <code>replicas: 3</code> và selfHeal bật,
              Argo và HPA <b>giằng co</b>: Argo đặt 3, HPA đặt 8, lặp lại mỗi phút, pod bị tạo rồi xoá liên tục.
            </p>
            <p>
              Cách sửa: bỏ <code>replicas</code> khỏi manifest, và khai báo <code>ignoreDifferences</code> cho <code>/spec/replicas</code> để Argo
              không tính đó là lệch.
            </p>
          </>
        ),
        code: A('ignoreDifferences:', 'jsonPointers'),
        log: log.os('ignoreDifferences: /spec/replicas (HPA quản lý)'),
      },
      () => {
        s.diff = s.diff.map((d) => (d.f === 'replicas' ? { ...d, live: '8 (HPA)' } : d));
        s.extra = [['HPA: replicas 3–10, Argo bỏ qua', 'ok'], s.extra[1] ?? s.extra[0]];
        s.pkt = null;
        s.hl = ['argo'];
        s.status = ['replicas do HPA quản, không phải drift', 'ok'];
      },
    );
    r.step(
      {
        title: 'Khoá quyền: người đọc, Argo ghi',
        note: (
          <>
            <p>
              Khi GitOps chạy ổn, bước tiếp theo là RBAC: tài khoản của người chỉ có quyền <b>đọc</b> ở prod (<code>get</code>, <code>logs</code>,{' '}
              <code>exec</code> có kiểm soát), chỉ service account của Argo có quyền ghi. Mọi thay đổi để lại dấu trong <code>git log</code>: ai, lúc
              nào, ai duyệt, vì sao.
            </p>
            <p className="muted">
              Sửa tay bằng kubectl chỉ để lại dấu trong audit log của API server (nếu có bật), không có review, không có nút đảo ngược.
            </p>
          </>
        ),
        log: log.ok('ClusterRole prod-viewer cho người · argocd-application-controller ghi'),
      },
      () => {
        s.hl = ['cluster', 'cfg'];
        s.status = ['một đường duy nhất để thay đổi prod: Git', 'ok'];
      },
    );
  }

  /* ---------- Rollback ---------- */
  if (scn === 'rollback') {
    r.step(
      {
        title: 'Deploy 1.8.0 qua PR #412',
        note: (
          <p>
            PR đổi tag lên 1.8.0 được merge, Argo {auto ? 'tự sync' : 'được sync tay'}: migration chạy ở wave −1, Deployment rolling update ở wave 0.
            Mọi thứ Synced, pod mới qua readiness probe.
          </p>
        ),
        code: E('newTag'),
        log: log.ok('Synced · rev 7c2e (api 1.8.0)'),
      },
      () => {
        s.commits = [...s.commits, { t: '7c2e prod: api 1.8.0 (#412)', tone: 'app' }];
        s.diff = [
          { f: 'image', git: '1.8.0', live: '1.8.0' },
          { f: 'LOG_LEVEL', git: 'info', live: 'info' },
          { f: 'replicas', git: '(HPA)', live: '4' },
        ];
        s.sync = SYNCED;
        s.health = HEALTHY;
        s.pods = pods('1.8.0');
        s.job = ['Job migrate-1-8-0: Completed', 'ok'];
        s.pkt = { key: 'apply', at: 'cluster', layers: [{ text: 'sync 7c2e', tone: 'dns' }] };
        s.hl = ['cfg', 'cluster'];
        s.status = ['1.8.0 đã lên prod', 'ok'];
        ev('14:00', auto ? 'Argo CD' : 'Minh', 'sync rev 7c2e (1.8.0)');
      },
    );
    r.step(
      {
        title: '14:06: 5xx tăng 12%, pod restart liên tục',
        note: (
          <>
            <p>
              1.8.0 crash khi gặp đơn có voucher (null pointer), pod restart, readiness lúc lên lúc xuống. Health chuyển <b>Degraded</b>; Argo
              notifications bắn tin vào Slack kèm link commit. Cảnh báo tỉ lệ lỗi cũng kêu. Cần quay về 1.7.2 <b>ngay</b>.
            </p>
          </>
        ),
        log: log.warn('Deployment/api: CrashLoopBackOff 2/4 · http 5xx 12%'),
      },
      () => {
        s.pods = [pods('1.8.0', 'danger', 'CrashLoop')[0], pods('1.8.0')[1], pods('1.8.0', 'danger', 'CrashLoop')[2]];
        s.health = ['Degraded', 'danger'];
        s.pkt = null;
        s.hl = ['cluster', 'argo'];
        s.status = ['Synced nhưng Degraded: Git đúng, bản build lỗi', 'danger'];
        ev('14:06', 'Alertmanager', '5xx 12% · shop-api-prod Degraded');
      },
    );
    r.step(
      {
        title: auto ? 'Nút Rollback của Argo: bị chặn' : 'Nút Rollback của Argo: chạy, nhưng lệch Git',
        note: auto ? (
          <>
            <p>
              Giao diện Argo có History → Rollback về revision e04a. Nhưng với auto-sync bật, Argo <b>từ chối</b>: nếu cho rollback, vòng đối chiếu kế
              tiếp sẽ thấy Git vẫn là 1.8.0 và sync lại bản lỗi. Muốn dùng nút này phải tắt auto-sync trước.
            </p>
          </>
        ) : (
          <>
            <p>
              Không có auto-sync, Rollback về e04a chạy được: pod về 1.7.2 sau một phút, 5xx giảm. Nhưng Git vẫn ghi 1.8.0, ứng dụng hiện{' '}
              <b>OutOfSync</b>. Người tiếp theo bấm Sync (để deploy thứ khác) sẽ đưa bản lỗi trở lại.
            </p>
            <p className="muted">Nút Rollback chỉ nên là bước cấp cứu, theo sau ngay bằng một commit trong Git.</p>
          </>
        ),
        code: T('argocd app history'),
        log: auto
          ? log.warn('rollback cannot be initiated when auto-sync is enabled')
          : log.warn('rollback to e04a: Healthy · OutOfSync (Git: 1.8.0)'),
      },
      () => {
        if (!auto) {
          s.pods = pods('1.7.2');
          s.diff = [
            { f: 'image', git: '1.8.0', live: '1.7.2' },
            { f: 'LOG_LEVEL', git: 'info', live: 'info' },
            { f: 'replicas', git: '(HPA)', live: '4' },
          ];
          s.sync = OOS;
          s.health = HEALTHY;
          ev('14:09', 'Minh', 'Argo UI rollback → e04a (Git vẫn 1.8.0)');
        } else ev('14:08', 'Minh', 'bấm Rollback: bị từ chối (auto-sync)');
        s.hl = ['argo'];
        s.status = auto ? ['Git vẫn là 1.8.0: rollback trên cluster vô nghĩa', 'danger'] : ['cluster 1.7.2, Git 1.8.0: một quả mìn', 'kernel'];
      },
    );
    r.step(
      {
        title: 'git revert: rollback là một commit',
        note: (
          <>
            <p>
              <code>git revert 7c2e1d4</code> tạo commit mới đảo đúng một dòng tag về 1.7.2. Push (hoặc PR được duyệt nhanh theo quy trình sự cố), Argo
              {auto ? ' tự sync' : ' được sync'} trong chưa tới một phút. Lịch sử giữ đủ: lên 1.8.0 lúc 14:00, quay về lúc 14:11, vì sao.
            </p>
            <p className="muted">Không dùng <code>git reset --hard</code> + force push trên nhánh main: xoá lịch sử và làm lệch mọi bản clone.</p>
          </>
        ),
        code: T('git revert'),
        log: log.ok('f3d0 Revert "prod: api 1.8.0" · sync → 1.7.2'),
      },
      () => {
        s.commits = [...s.commits, { t: 'f3d0 Revert "prod: api 1.8.0"', tone: 'ok' }];
        s.diff = base();
        s.sync = SYNCED;
        s.pods = pods('1.7.2');
        s.pkt = { key: 'apply', at: 'cluster', layers: [{ text: 'sync f3d0', tone: 'dns' }] };
        s.hl = ['cfg', 'cluster'];
        s.status = ['Git = cluster = 1.7.2', 'ok'];
        ev('14:11', 'Minh', 'git revert 7c2e → sync 1.7.2');
      },
    );
    r.step(
      {
        title: 'Healthy lại sau 5 phút sự cố',
        note: (
          <p>
            Pod 1.7.2 sẵn sàng, 5xx về 0,1%. Thời gian từ cảnh báo tới hồi phục: 5 phút, phần lớn là ra quyết định. Với GitOps, đường rollback giống hệt
            đường deploy: một commit, một sync. Không cần nhớ lệnh đặc biệt lúc căng thẳng.
          </p>
        ),
        log: log.ok('shop-api-prod: Synced · Healthy · rev f3d0'),
      },
      () => {
        s.health = HEALTHY;
        s.pkt = null;
        s.hl = ['argo', 'cluster'];
        s.status = ['Synced + Healthy với 1.7.2', 'ok'];
        ev('14:11', 'Argo CD', 'Synced · Healthy · rev f3d0');
      },
    );
    r.step(
      {
        title: 'Thứ rollback không đảo được: schema DB',
        note: (
          <>
            <p>
              Job <code>migrate-1-8-0</code> đã thêm cột <code>qr_ref</code>. Revert manifest không chạy migration ngược. 1.7.2 vẫn chạy được vì
              migration chỉ <b>thêm</b> cột cho phép NULL (expand), không đổi tên hay xoá. Quy tắc: mọi migration phải tương thích với bản code trước
              đó (bài <a href="#/lesson/zero-downtime-migration">Zero-downtime migration</a>).
            </p>
            <p className="muted">
              Lỗi nằm trong một tính năng mới? <a href="#/lesson/feature-flags">Feature flag</a> tắt trong vài giây, nhanh hơn cả revert.
            </p>
          </>
        ),
        code: E('name: migrate-1-8-0'),
        log: log.os('orders.qr_ref vẫn còn (NULL) · 1.7.2 bỏ qua cột này'),
      },
      () => {
        s.job = ['schema đã có cột qr_ref (giữ lại)', 'kernel'];
        s.hl = ['cluster'];
        s.status = ['code rollback được, dữ liệu thì không', 'kernel'];
      },
    );
  }

  /* ---------- Kết chung ---------- */
  r.step(
    {
      title: 'Secret: không bao giờ để plaintext trong Git',
      note: (
        <>
          <p>
            Git là nguồn sự thật, nhưng mật khẩu DB không được nằm trong đó (Secret của Kubernetes chỉ là base64). Hai cách phổ biến:
          </p>
          <ul>
            <li>
              <b>Sealed Secrets</b>: <code>kubeseal</code> mã hoá bằng public key của controller trong cluster; chỉ controller giải mã được. Commit file
              đã mã hoá thoải mái.
            </li>
            <li>
              <b>External Secrets Operator</b>: Git chỉ chứa <i>tham chiếu</i> (tên secret trong AWS Secrets Manager/Vault); operator lấy giá trị thật
              và tạo Secret. Xoay vòng mật khẩu không cần commit.
            </li>
          </ul>
        </>
      ),
      code: E('kind: SealedSecret', 'DB_PASSWORD'),
      log: log.ok('SealedSecret/db-credentials → Secret (giải mã trong cluster)'),
    },
    () => {
      s.pkt = null;
      s.extra = [['SealedSecret → Secret', 'dns'], ...s.extra.slice(0, 1)];
      s.hl = ['cfg', 'cluster'];
      s.status = ['trong Git chỉ có bản mã hoá', 'ok'];
    },
  );
  r.step(
    {
      title: 'Nhiều môi trường, nhiều cluster',
      note: (
        <>
          <p>
            Thực tế công ty có 20 service × 3 môi trường × vài cluster. Không viết tay 60 Application: <b>ApplicationSet</b> sinh Application từ
            danh sách thư mục (<code>envs/*</code>) hoặc danh sách cluster. Hạ tầng bên dưới (VPC, cluster, database) quản bằng{' '}
            <a href="#/lesson/terraform">Terraform</a>; GitOps lo phần bên trong cluster.
          </p>
          <p className="muted">
            Một cấu trúc hay gặp: <code>base/</code> chung, <code>envs/staging</code>, <code>envs/prod</code> chỉ ghi đè tag, replica, tài nguyên.
          </p>
        </>
      ),
      log: log.os('ApplicationSet: 20 service × 3 env = 60 Application'),
    },
    () => {
      s.hl = ['argo'];
      s.status = ['ApplicationSet sinh Application theo mẫu', 'kernel'];
    },
  );
  const sum: Record<Scn, string> = {
    deploy: auto
      ? 'Merge PR là deploy: Argo thấy OutOfSync, chạy migration ở wave −1, rolling update ở wave 0, prune resource cũ.'
      : 'Không có auto-sync, Git và cluster lệch nhau tới khi có người sync; prune cũng phải chọn tay.',
    drift: auto
      ? 'selfHeal hoàn tác mọi sửa tay trong vài giây: thay đổi phải đi qua Git, có quy trình break-glass cho lúc gấp.'
      : 'Không selfHeal, drift nằm im rồi bị xoá bất ngờ ở lần sync sau; ít nhất phải cảnh báo OutOfSync kéo dài.',
    rollback: 'Rollback đúng là git revert: một commit, một sync, lịch sử còn nguyên; nút Rollback của Argo chỉ là cấp cứu và lệch khỏi Git.',
  };
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            GitOps = cấu hình khai báo trong Git + controller trong cluster kéo về và đối chiếu liên tục. CI mất quyền admin cluster, mọi thay đổi có
            review và lịch sử. {sum[scn]}
          </p>
          <p>
            Thử đổi <b>Kịch bản</b> (deploy / sửa tay / rollback) và bật tắt <b>auto-sync + selfHeal</b>.
          </p>
        </>
      ),
      log: log.ok('Git → Argo CD → cluster · drift được phát hiện'),
    },
    () => {
      s.pkt = null;
      s.hl = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const AT: Record<At, [number, number]> = {
  app: [127, 377],
  cfg: [127, 377],
  argo: [432, 377],
  cluster: [785, 377],
};

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const h = (k: string) => s.hl.includes(k);
  const p = s.pkt;
  const commits = s.commits.slice(-6);
  return (
    <Stage label="GitOps với Argo CD">
      <Box x={12} y={12} w={230} h={110} title="shop-api (code)" sub="CI: test, build image" tone="app" active={h('app')}>
        {s.appLines.map((t, i) => (
          <Label key={i} x={12} y={66 + i * 22} size={11} mono>
            {t}
          </Label>
        ))}
      </Box>
      <Wire from={[127, 122]} to={[127, 136]} tone="app" active={h('app') && h('cfg')} arrow="end" />

      <Box x={12} y={136} w={230} h={226} title="shop-deploy (config)" sub="git log envs/prod" tone="dns" active={h('cfg')}>
        {commits.map((c, i) => (
          <Label key={i} x={12} y={64 + i * 26} size={11} mono tone={c.tone === 'muted' ? undefined : c.tone}>
            {c.t}
          </Label>
        ))}
      </Box>
      <Wire from={[262, 249]} to={[242, 249]} tone="dns" active={h('cfg') || h('argo')} arrow="end" />

      <Box x={262} y={12} w={340} h={350} title="Argo CD (trong cluster)" sub="repo-server → app-controller" tone="kernel" active={h('argo')}>
        <Label x={12} y={258} size={13}>
          Sync
        </Label>
        <Pill x={52} y={244} text={s.sync[0]} tone={s.sync[1]} solid={s.sync[1] !== 'muted'} />
        <Label x={168} y={258} size={13}>
          Health
        </Label>
        <Pill x={218} y={244} text={s.health[0]} tone={s.health[1]} solid={s.health[1] !== 'muted'} />
        <Label x={12} y={296} size={14} tone={s.status[1]}>
          {s.status[0]}
        </Label>
      </Box>
      <Html x={274} y={60} w={316} h={176}>
        {s.diff.length > 0 ? (
          <MiniTable
            title="Desired (Git) và Live (cluster)"
            tone="kernel"
            head={['trường', 'Git', 'cluster']}
            rows={s.diff.map((d) => [d.f, d.git, d.live])}
            highlight={s.diff.map((d, i) => (d.git !== d.live && d.git !== '(HPA)' ? i : -1)).filter((i) => i >= 0)}
          />
        ) : (
          <div />
        )}
      </Html>
      <Wire from={[602, 190]} to={[622, 190]} tone="kernel" active={h('cluster') && h('argo')} arrow="end" />

      <Box x={622} y={12} w={326} h={350} title="Cluster prod" sub="namespace shop" tone="net" active={h('cluster')}>
        {s.pods.map((pod, i) => (
          <g key={i} className={`tone-${pod.tone}`}>
            <rect x={12} y={52 + i * 48} width={302} height={40} rx={7} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
            <text x={20} y={69 + i * 48} className="label" fontSize={13}>
              {pod.name}
            </text>
            <text x={20} y={85 + i * 48} className="label mono" fontSize={11} style={{ fill: 'var(--tone)' }}>
              {pod.info}
            </text>
          </g>
        ))}
        {s.job && (
          <Label x={12} y={218} size={12} mono tone={s.job[1]}>
            {s.job[0]}
          </Label>
        )}
        {s.extra.slice(0, 2).map(([t, tone], i) => (
          <Label key={i} x={12} y={258 + i * 26} size={12} mono tone={tone}>
            {t}
          </Label>
        ))}
      </Box>

      {p && <Packet key={p.key} x={AT[p.at][0]} y={AT[p.at][1]} layers={p.layers} />}

      <Html x={12} y={392} w={936} h={136}>
        <MiniTable title="Sự kiện" tone="muted" head={['lúc', 'ai / cái gì', 'việc']} rows={s.ev} highlight={s.ev.length ? [s.ev.length - 1] : []} empty="(chưa có)" />
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần GitOps?</h2>
      <p>
        Khi CI tự chạy <code>kubectl apply</code> hay <code>helm upgrade</code>, cluster prod chỉ đúng tại khoảnh khắc deploy. Sau đó ai cũng có thể
        sửa tay, CI giữ quyền admin cluster, và câu hỏi "prod đang chạy gì?" không có câu trả lời đáng tin. GitOps biến Git thành nguồn sự thật duy
        nhất và đặt một controller trong cluster liên tục kéo cluster về đúng như Git.
      </p>

      <h2>Cách hoạt động</h2>
      <ol>
        <li>CI của repo code build image với tag bất biến, rồi đổi tag ở repo cấu hình (commit hoặc PR); hoặc Image Updater làm việc này.</li>
        <li>Argo CD repo-server render manifest (Kustomize/Helm/YAML thuần) từ Git: trạng thái mong muốn.</li>
        <li>application-controller so với trạng thái thật (watch API server): Synced/OutOfSync; tính Health theo loại resource.</li>
        <li>Sync áp theo sync wave (số nhỏ trước), chờ wave trước Healthy rồi mới sang wave sau; hook PreSync/PostSync cho việc một lần.</li>
        <li>selfHeal sửa drift, prune xoá resource không còn trong Git; ignoreDifferences cho trường do controller khác quản (HPA).</li>
      </ol>

      <h2>So sánh push và pull</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>CI push (kubectl/helm từ CI)</th>
            <th>GitOps pull (Argo CD, Flux)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Quyền vào cluster</td>
            <td>CI giữ kubeconfig admin</td>
            <td>chỉ controller trong cluster</td>
          </tr>
          <tr>
            <td>Phát hiện sửa tay</td>
            <td>không</td>
            <td>có (OutOfSync), tự sửa nếu selfHeal</td>
          </tr>
          <tr>
            <td>Rollback</td>
            <td>chạy lại job cũ, helm rollback</td>
            <td>git revert</td>
          </tr>
          <tr>
            <td>Lịch sử triển khai</td>
            <td>log CI (hết hạn)</td>
            <td>git log của repo cấu hình</td>
          </tr>
          <tr>
            <td>Điểm yếu</td>
            <td>lệch âm thầm</td>
            <td>thêm một hệ thống phải vận hành; hotfix tay bị hoàn tác</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp / hiểu nhầm</h2>
      <ul>
        <li>
          <b>Dùng tag <code>latest</code></b>: Git không đổi nên Argo không biết có bản mới, và không rollback được. Luôn dùng tag bất biến.
        </li>
        <li>
          <b>Commit Secret plaintext</b> (kể cả base64) vào repo cấu hình. Dùng Sealed Secrets, SOPS hoặc External Secrets.
        </li>
        <li>
          <b>Ghi replicas trong Git khi có HPA</b> mà không ignoreDifferences: Argo và HPA giằng co.
        </li>
        <li>
          <b>Bấm Rollback trên Argo rồi quên revert Git</b>: lần sync sau đưa bản lỗi quay lại.
        </li>
        <li>
          <b>Migration chạy cùng lúc pod khởi động</b> (initContainer trong mọi pod): nhiều pod cùng migrate. Dùng Job ở sync wave −1 hoặc PreSync hook.
        </li>
        <li>
          <b>Tắt selfHeal "tạm thời" rồi quên</b>: drift tích tụ. Cảnh báo khi OutOfSync quá lâu (<code>argocd_app_info{'{sync_status="OutOfSync"}'}</code>).
        </li>
        <li>
          <b>Tưởng Argo rollback được dữ liệu</b>: chỉ manifest. Migration phải tương thích ngược.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <ul>
        <li>Flux là lựa chọn thay thế (không có giao diện mạnh như Argo nhưng gọn, thuần CRD); cả hai đều là dự án CNCF đã tốt nghiệp.</li>
        <li>Argo Rollouts thêm canary/blue-green có phân tích metric tự động, dùng chung với Argo CD.</li>
        <li>Argo CD Notifications gửi Slack khi sync lỗi hoặc Degraded; metric Prometheus để cảnh báo OutOfSync kéo dài.</li>
        <li>
          Liên quan: <a href="#/lesson/cicd-deploy">CI/CD</a>, <a href="#/lesson/k8s-deployment">Deployment</a>,{' '}
          <a href="#/lesson/k8s-config-helm">ConfigMap, Secret & Helm</a>, <a href="#/lesson/git-basics">Git</a>,{' '}
          <a href="#/lesson/terraform">Terraform</a>, <a href="#/lesson/feature-flags">Feature flags</a>.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`kubectl -n argocd get applications
argocd app get shop-api-prod --refresh          # Sync, Health, revision
argocd app diff shop-api-prod                   # desired vs live
argocd app history shop-api-prod
kubectl -n shop set env deploy/api FOO=bar && watch argocd app get shop-api-prod   # xem self-heal
kustomize build envs/prod | kubectl diff -f -   # xem trước thay đổi, không cần Argo
git -C shop-deploy log --oneline -- envs/prod   # nhật ký triển khai prod`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'gitops-argocd',
  section: 'infra',
  order: 760.5,
  level: 'Middle',
  title: 'GitOps với Argo CD',
  short: 'Git là nguồn sự thật, tự đồng bộ',
  summary:
    'Triển khai bằng pull request: controller so trạng thái cluster với Git, phát hiện drift, tự sync, rollback bằng git revert và tách repo cấu hình.',
  code: [
    { name: 'application.yaml', lang: 'yaml', source: APP, caption: 'Argo CD Application: nguồn Git, đích, chính sách sync' },
    { name: 'envs-prod.yaml', lang: 'yaml', source: ENV, caption: 'Repo cấu hình: Kustomize, Job migration, SealedSecret' },
    { name: 'terminal.sh', lang: 'shell', source: TERM, caption: 'CI, argocd CLI, git' },
  ],
  inputs: [
    {
      key: 'scenario',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'deploy', label: 'Deploy bản mới qua PR' },
        { value: 'drift', label: 'Ai đó sửa tay trên cluster' },
        { value: 'rollback', label: 'Bản mới lỗi: rollback' },
      ],
    },
    { key: 'auto', label: 'Auto-sync + selfHeal + prune', type: 'toggle' },
  ],
  defaults: { scenario: 'deploy', auto: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Code, CI, commit mới' },
    { tone: 'dns', label: 'Repo cấu hình, pull/sync' },
    { tone: 'kernel', label: 'Argo CD, OutOfSync' },
    { tone: 'net', label: 'Cluster' },
    { tone: 'ok', label: 'Synced / Healthy' },
    { tone: 'danger', label: 'Sửa tay, Degraded' },
  ],
};

export default lesson;
