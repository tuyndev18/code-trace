import type { ReactNode } from 'react';
import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Scn = 'env' | 'file' | 'secret' | 'helm';
type PodSt = 'Running' | 'Terminating' | 'ContainerCreating' | 'ImagePullBackOff';

interface Pod {
  name: string;
  rev: number;
  st: PodSt;
  l1: string;
  l2: string;
  hot?: boolean;
}
interface Tbl {
  title: string;
  head: string[];
  rows: string[][];
  hl: number[];
}
interface S {
  t1: Tbl;
  t2: Tbl;
  cp: [string, Tone][];
  cpHl: number[];
  pods: Pod[];
  hist: Tbl;
  pkt: null | { key: string; at: 'left' | 'cp'; layers: PacketLayer[]; caption?: string };
  hl: string[];
  status: [string, Tone];
}

const YAML = `apiVersion: v1
kind: ConfigMap
metadata: { name: app-config }
data:
  LOG_LEVEL: "info"
  config.yaml: |
    level: info
    featureX: false
---
apiVersion: v1
kind: Secret
metadata: { name: db-secret }
type: Opaque
data:
  DB_PASSWORD: cDRzc3cwcmQ=   # base64("p4ssw0rd"), KHÔNG phải mã hoá
---
apiVersion: apps/v1
kind: Deployment
metadata: { name: api }
spec:
  replicas: 3
  template:
    metadata:
      annotations:
        checksum/config: 9f2c1e   # hash của ConfigMap: đổi config → rollout
    spec:
      containers:
        - name: api
          image: ghcr.io/shop/api:1.4.0
          env:
            - name: LOG_LEVEL          # đọc MỘT LẦN khi container khởi động
              valueFrom: { configMapKeyRef: { name: app-config, key: LOG_LEVEL } }
            - name: DB_PASSWORD
              valueFrom: { secretKeyRef: { name: db-secret, key: DB_PASSWORD } }
          volumeMounts:
            - { name: cfg, mountPath: /etc/app }   # file, kubelet tự cập nhật
      volumes:
        - name: cfg
          configMap: { name: app-config, items: [{ key: config.yaml, path: config.yaml }] }
`;

const CHART = `# chart/values.yaml: giá trị mặc định
replicaCount: 2
image: { repo: ghcr.io/shop/api, tag: "1.4.0" }
logLevel: info
# chart/values-prod.yaml: chỉ ghi đè những gì khác
replicaCount: 3
logLevel: warn
# chart/templates/configmap.yaml
apiVersion: v1
kind: ConfigMap
metadata: { name: {{ .Release.Name }}-config }
data:
  LOG_LEVEL: {{ .Values.logLevel | quote }}
# chart/templates/deployment.yaml (trích)
spec:
  replicas: {{ .Values.replicaCount }}
  template:
    metadata:
      annotations:
        checksum/config: {{ include (print $.Template.BasePath "/configmap.yaml") . | sha256sum }}
    spec:
      containers:
        - name: api
          image: "{{ .Values.image.repo }}:{{ .Values.image.tag }}"
`;

const TERM = `kubectl create configmap app-config --from-literal=LOG_LEVEL=info --from-file=config.yaml
kubectl edit configmap app-config                # đổi LOG_LEVEL → debug
kubectl exec deploy/api -- printenv LOG_LEVEL     # vẫn "info"!
kubectl exec deploy/api -- cat /etc/app/config.yaml
kubectl rollout restart deployment/api
kubectl rollout status deployment/api
kubectl get secret db-secret -o jsonpath='{.data.DB_PASSWORD}' | base64 -d
helm template shop ./chart -f chart/values-prod.yaml   # xem manifest sẽ apply
helm upgrade --install shop ./chart -f chart/values-prod.yaml --atomic --wait
helm history shop
helm rollback shop 3
helm get values shop --revision 2
`;

const ln = (src: string, s: string) => src.split('\n').findIndex((l) => l.includes(s)) + 1;
const Y = (a: string, b?: string) => `k8s.yaml:${ln(YAML, a)}${b ? `-${ln(YAML, b)}` : ''}`;
const C = (a: string, b?: string) => `chart.yaml:${ln(CHART, a)}${b ? `-${ln(CHART, b)}` : ''}`;
const T = (a: string, b?: string) => `terminal.sh:${ln(TERM, a)}${b ? `-${ln(TERM, b)}` : ''}`;

const HASH = ['7d4b2', '8a91c', 'c3f05', '5e7aa', 'b1d93'];
const SUFFIX = ['x1q', 'k8m', 'p2z'];

function build(inputs: Record<string, unknown>) {
  const raw = String(inputs.scenario ?? 'env');
  const scn: Scn = (['env', 'file', 'secret', 'helm'].includes(raw) ? raw : 'env') as Scn;

  const emptyT = (title: string, head: string[]): Tbl => ({ title, head, rows: [], hl: [] });
  const r = recorder<S>({
    t1: emptyT('ConfigMap app-config', ['key', 'value']),
    t2: emptyT('Secret db-secret', ['key', 'data']),
    cp: [],
    cpHl: [],
    pods: [],
    hist: emptyT('Lịch sử rollout (kubectl rollout history)', ['rev', 'ReplicaSet', 'lý do', 'pod']),
    pkt: null,
    hl: [],
    status: ['', 'muted'],
  });
  const s = r.state;
  const podName = (rev: number, i: number) => `api-${HASH[(rev - 1) % HASH.length]}-${SUFFIX[i]}`;
  const mkPods = (rev: number, l1: (i: number) => string, l2: (i: number) => string, st: PodSt = 'Running') =>
    [0, 1, 2].map((i) => ({ name: podName(rev, i), rev, st, l1: l1(i), l2: l2(i) }));

  /* ---------- Mở đầu chung ---------- */
  r.step(
    {
      title: 'Một image, nhiều môi trường',
      note: (
        <>
          <p>
            Image <code>api:1.4.0</code> phải chạy được ở dev, staging, prod mà <b>không build lại</b>: cái đã test chính là cái được deploy. Vậy
            mọi thứ khác nhau giữa các môi trường (URL database, log level, feature flag, mật khẩu) phải nằm <b>ngoài image</b> và được đưa vào lúc
            chạy. Đây là nguyên tắc "config trong môi trường" của 12-factor app.
          </p>
          <p>
            Kubernetes có hai object cho việc này: <b>ConfigMap</b> (cấu hình thường) và <b>Secret</b> (dữ liệu nhạy cảm). Helm thì đóng gói cả
            bộ manifest thành chart có tham số theo môi trường.
          </p>
        </>
      ),
      code: Y('kind: ConfigMap', 'featureX: false'),
      log: log.app('image bất biến · config đưa vào lúc chạy'),
    },
    () => {
      s.hl = ['cp'];
      s.status = ['cluster trống, chưa có config', 'muted'];
      s.cp = [['API server ↔ etcd', 'muted']];
    },
  );

  /* ---------- Bẫy thứ tự tạo (env, file, secret) ---------- */
  const missingStep = () =>
    r.step(
      {
        title: scn === 'secret' ? 'Pod tham chiếu Secret chưa tồn tại' : 'Pod tham chiếu ConfigMap chưa tồn tại',
        note: (
          <>
            <p>
              Nếu Deployment được apply <b>trước</b> {scn === 'secret' ? 'Secret' : 'ConfigMap'} (hoặc gõ sai tên key), kubelet không tạo được
              container: pod kẹt ở <code>CreateContainerConfigError</code> (với env) hoặc <code>ContainerCreating</code> chờ volume (với mount).
              Pod không crash, chỉ đứng im, và <code>kubectl describe pod</code> cho biết thiếu gì.
            </p>
            <p className="muted">
              Muốn cho phép thiếu thì đặt <code>optional: true</code>, nhưng thường thiếu config là lỗi thật, nên để pod đứng im là đúng. Helm và
              Kustomize apply ConfigMap/Secret trước Deployment để tránh chuyện này.
            </p>
          </>
        ),
        code: scn === 'secret' ? Y('secretKeyRef') : Y('configMapKeyRef'),
        log: log.warn(`pod api-…: CreateContainerConfigError: ${scn === 'secret' ? 'secret "db-secret"' : 'configmap "app-config"'} not found`),
      },
      () => {
        s.pods = [0, 1, 2].map((i) => ({ name: podName(1, i), rev: 1, st: 'ContainerCreating' as PodSt, l1: 'CreateContainerConfigError', l2: 'chờ config...', hot: true }));
        s.hl = ['pods'];
        s.status = ['thiếu config → pod đứng im, không chạy', 'danger'];
      },
    );

  /* ================= env & file ================= */
  if (scn === 'env' || scn === 'file') {
    const fileMode = scn === 'file';
    missingStep();
    r.step(
      {
        title: 'Tạo ConfigMap: một object key/value trong etcd',
        note: (
          <>
            <p>
              <code>kubectl apply</code> gửi ConfigMap lên API server, lưu vào etcd. ConfigMap chỉ là dữ liệu: key ngắn (<code>LOG_LEVEL</code>) hoặc
              cả một file (<code>config.yaml</code>). Giới hạn 1 MiB mỗi object: nó dành cho cấu hình, không phải dữ liệu.
            </p>
          </>
        ),
        code: T('kubectl create configmap'),
        log: log.app('configmap/app-config created'),
      },
      () => {
        s.t1.rows = [
          ['LOG_LEVEL', 'info'],
          ['config.yaml', 'featureX: false'],
        ];
        s.t1.hl = [fileMode ? 1 : 0];
        s.pkt = { key: 'apply', at: 'cp', layers: [{ text: 'apply ConfigMap', tone: 'app' }] };
        s.cp = [
          ['etcd: ConfigMap app-config', 'dns'],
          ['resourceVersion 1042', 'muted'],
        ];
        s.hl = ['left', 'cp'];
        s.status = ['ConfigMap lưu trong etcd', 'dns'];
      },
    );
    r.step(
      {
        title: fileMode ? 'Pod khởi động: ConfigMap thành file /etc/app/config.yaml' : 'Pod khởi động: ConfigMap thành biến môi trường',
        note: fileMode ? (
          <>
            <p>
              Deployment khai báo volume kiểu <code>configMap</code>. Kubelet trên node đọc ConfigMap, ghi ra một thư mục tạm, rồi mount vào{' '}
              <code>/etc/app</code>. App đọc file <code>config.yaml</code> như mọi file bình thường.
            </p>
            <p className="muted">
              Bên trong, file thật nằm trong thư mục <code>..2025_11_29_10_00_00.123</code>, và <code>config.yaml</code> là symlink qua{' '}
              <code>..data</code>. Cấu trúc này cho phép kubelet đổi nội dung <b>nguyên tử</b> sau này.
            </p>
          </>
        ) : (
          <>
            <p>
              Deployment khai báo <code>env.valueFrom.configMapKeyRef</code>. Khi tạo container, kubelet đọc ConfigMap và đặt{' '}
              <code>LOG_LEVEL=info</code> vào biến môi trường của tiến trình. App đọc <code>process.env.LOG_LEVEL</code> lúc khởi động.
            </p>
            <p>
              Điểm mấu chốt: biến môi trường được <b>chép một lần</b> lúc <code>exec</code> tiến trình. Sau đó nó nằm trong bộ nhớ của tiến trình,
              không còn liên hệ gì với ConfigMap.
            </p>
          </>
        ),
        code: fileMode ? Y('volumeMounts:', "configMap: { name: app-config") : Y('env:', 'configMapKeyRef'),
        log: log.os('kubelet: tạo 3 container, đọc configmap app-config'),
      },
      () => {
        s.pods = mkPods(
          1,
          () => 'env LOG_LEVEL=info',
          () => 'file config.yaml: featureX: false',
        );
        s.pkt = null;
        s.hl = ['pods'];
        s.t1.hl = [];
        s.cp = [
          ['etcd: ConfigMap app-config', 'dns'],
          ['Deployment api (rev 1)', 'kernel'],
          ['checksum/config: 9f2c1e', 'muted'],
        ];
        s.hist.rows = [['1', `api-${HASH[0]}`, 'tạo lần đầu', '3/3']];
        s.status = ['3 pod chạy với config ban đầu', 'ok'];
      },
    );
    r.step(
      {
        title: fileMode ? 'Bật featureX: sửa ConfigMap' : 'Sự cố: cần log debug, sửa ConfigMap',
        note: fileMode ? (
          <p>
            Team muốn bật <code>featureX</code> cho prod. Ai đó sửa ConfigMap: <code>featureX: true</code>. etcd cập nhật ngay, resourceVersion
            tăng. Pod chưa biết gì.
          </p>
        ) : (
          <p>
            Production có lỗi lạ, bạn muốn xem log debug. Sửa ConfigMap: <code>LOG_LEVEL: debug</code>. API server nhận, etcd lưu bản mới
            ngay lập tức.
          </p>
        ),
        code: T('kubectl edit configmap'),
        log: log.app(fileMode ? 'configmap app-config: featureX → true' : 'configmap app-config: LOG_LEVEL → debug'),
      },
      () => {
        if (fileMode) s.t1.rows[1] = ['config.yaml', 'featureX: true'];
        else s.t1.rows[0] = ['LOG_LEVEL', 'debug'];
        s.t1.hl = [fileMode ? 1 : 0];
        s.pkt = { key: 'edit', at: 'cp', layers: [{ text: 'edit ConfigMap', tone: 'app' }] };
        s.cp[0] = ['etcd: ConfigMap đã đổi', 'dns'];
        s.cpHl = [0];
        s.hl = ['left', 'cp'];
        s.status = ['ConfigMap mới trong etcd', 'dns'];
      },
    );

    if (!fileMode) {
      r.step(
        {
          title: 'printenv: pod vẫn thấy "info"',
          note: (
            <>
              <p>
                <code>kubectl exec ... printenv LOG_LEVEL</code> vẫn ra <code>info</code>. Không có cơ chế nào trong Linux để thay biến môi trường
                của một tiến trình đang chạy, và Kubernetes cũng không thử. ConfigMap đổi, pod không đổi.
              </p>
              <p>
                Đây là lỗi kinh điển: "tôi đã sửa config rồi mà không có tác dụng". Tệ hơn, nếu một pod bị restart vì lý do khác (OOM, node chết),
                pod đó sẽ có config <b>mới</b> trong khi hai pod kia vẫn config <b>cũ</b>: cùng một Deployment, hành vi khác nhau.
              </p>
            </>
          ),
          code: T('printenv LOG_LEVEL'),
          log: log.warn('printenv LOG_LEVEL → info (chưa đổi)'),
        },
        () => {
          s.pkt = null;
          s.hl = ['pods'];
          s.pods.forEach((p) => (p.hot = true));
          s.status = ['etcd: debug · pod: info → lệch nhau', 'danger'];
        },
      );
      r.step(
        {
          title: 'Cách tay: kubectl rollout restart',
          note: (
            <>
              <p>
                <code>kubectl rollout restart</code> thêm annotation <code>kubectl.kubernetes.io/restartedAt</code> vào pod template. Template đổi
                → Deployment tạo ReplicaSet mới → rolling update thay từng pod. Pod mới khởi động sẽ đọc <code>LOG_LEVEL=debug</code>.
              </p>
            </>
          ),
          code: T('kubectl rollout restart', 'kubectl rollout status'),
          log: log.app('deployment.apps/api restarted'),
        },
        () => {
          s.pods.forEach((p) => (p.hot = false));
          const old = s.pods;
          s.pods = [
            { name: podName(2, 0), rev: 2, st: 'ContainerCreating', l1: 'env LOG_LEVEL=debug', l2: 'file config.yaml: featureX: false', hot: true },
            old[1],
            { ...old[2], st: 'Terminating' },
          ];
          s.cp[1] = ['Deployment api (rev 2)', 'kernel'];
          s.cpHl = [1];
          s.hist.rows.push(['2', `api-${HASH[1]}`, 'rollout restart', '1/3']);
          s.hist.hl = [1];
          s.hl = ['cp', 'pods'];
          s.status = ['rolling update: pod mới đọc config mới', 'kernel'];
        },
      );
      r.step(
        {
          title: 'Ba pod mới đều chạy với debug',
          note: (
            <p>
              Rolling update xong. Mọi pod nhất quán với ConfigMap. Nhưng cả quy trình dựa vào việc <b>một người nhớ</b> chạy restart sau khi sửa
              config. Trong CI/CD, sửa ConfigMap trong Git rồi <code>kubectl apply</code> cũng không làm pod restart.
            </p>
          ),
          code: T('kubectl rollout status'),
          log: log.ok('deployment "api" successfully rolled out'),
        },
        () => {
          s.pods = mkPods(2, () => 'env LOG_LEVEL=debug', () => 'file config.yaml: featureX: false');
          s.hist.rows[1][3] = '3/3';
          s.hl = ['pods'];
          s.status = ['3/3 pod: LOG_LEVEL=debug', 'ok'];
        },
      );
      r.step(
        {
          title: 'Tự động: checksum annotation',
          note: (
            <>
              <p>
                Mẹo phổ biến (Helm dùng nhiều): đặt hash nội dung ConfigMap vào annotation của pod template, <code>checksum/config</code>. Đổi
                config → hash đổi → pod template đổi → Deployment <b>tự</b> rolling update. Không ai phải nhớ restart.
              </p>
              <p>
                Cách tương đương: đặt tên ConfigMap kèm hash nội dung (<code>app-config-7h2k9</code>, Kustomize <code>configMapGenerator</code> làm
                sẵn). Mỗi bản config là một object mới, bất biến; Deployment trỏ sang tên mới; rollback Deployment là rollback luôn config.
              </p>
            </>
          ),
          code: Y('annotations:', 'checksum/config'),
          log: log.app('checksum/config: 9f2c1e → 41ab07 → rollout tự động'),
        },
        () => {
          s.cp[2] = ['checksum/config: 41ab07', 'ok'];
          s.cpHl = [2];
          s.hl = ['cp'];
          s.status = ['đổi config = đổi template = rollout', 'ok'];
        },
      );
      r.step(
        {
          title: 'Lợi ích ẩn: config sai bị chặn như code sai',
          note: (
            <>
              <p>
                Giả sử lần sau ai đó gõ nhầm <code>LOG_LEVEL: debgu</code> và app từ chối khởi động. Với rollout, pod <b>đầu tiên</b> mang config mới
                crash, không qua readiness probe, rollout dừng lại; hai pod cũ vẫn phục vụ. Config được thử như một bản deploy, có{' '}
                <code>kubectl rollout undo</code>.
              </p>
              <p>
                So với "sửa file, mọi pod tự nạp cùng lúc": config sai sẽ làm hỏng <b>tất cả</b> pod một lượt. Hãy chọn hướng "file + reload nóng"
                trong Inputs để so sánh.
              </p>
            </>
          ),
          log: log.warn('pod mới CrashLoopBackOff → rollout dừng, 2 pod cũ vẫn chạy'),
        },
        () => {
          s.cpHl = [];
          s.hl = ['pods'];
          s.status = ['rollout + readiness = lưới an toàn cho config', 'ok'];
        },
      );
    } else {
      r.step(
        {
          title: 'Kubelet đồng bộ volume: vài chục giây sau',
          note: (
            <>
              <p>
                Kubelet kiểm tra ConfigMap định kỳ (chu kỳ sync, mặc định 1 phút, cộng thời gian cache). Thấy bản mới, nó ghi thư mục mới rồi đổi
                symlink <code>..data</code> một phát: file trong <b>mọi</b> pod đổi nguyên tử, không ai đọc phải file viết dở. Không restart pod
                nào.
              </p>
              <p className="muted">Độ trễ thực tế: từ vài giây tới khoảng 1–2 phút. Đừng dựa vào nó cho việc cần tức thì.</p>
            </>
          ),
          code: T('cat /etc/app/config.yaml'),
          log: log.os('kubelet: ..data → ..2025_11_29_10_01_07 (atomic swap)'),
        },
        () => {
          s.pkt = null;
          s.pods.forEach((p) => {
            p.l2 = 'file config.yaml: featureX: true';
            p.hot = true;
          });
          s.cpHl = [];
          s.hl = ['pods'];
          s.status = ['file đã đổi trong cả 3 pod, không restart', 'ok'];
        },
      );
      r.step(
        {
          title: 'File đổi rồi, nhưng app có đọc lại không?',
          note: (
            <>
              <p>
                Phần lớn app đọc config <b>một lần</b> lúc khởi động. File đổi mà app không biết thì cũng như không. App phải tự lo:
              </p>
              <ul>
                <li>
                  Theo dõi file bằng inotify (ví dụ <code>fs.watch</code>, viper.WatchConfig). Chú ý: phải theo dõi <b>thư mục</b> hoặc symlink{' '}
                  <code>..data</code>, vì file gốc không bị sửa mà bị thay.
                </li>
                <li>Hoặc đọc lại định kỳ, hoặc có endpoint/tín hiệu reload (nginx, Prometheus dùng SIGHUP / POST /-/reload).</li>
                <li>Hoặc dùng sidecar "config reloader" gửi tín hiệu khi thấy file đổi.</li>
              </ul>
            </>
          ),
          log: log.app('app: watch /etc/app → reload config → featureX=true'),
        },
        () => {
          s.pods.forEach((p) => (p.l1 = 'app đã reload: featureX=true'));
          s.status = ['app tự reload khi file đổi', 'ok'];
        },
      );
      r.step(
        {
          title: 'Hai cái bẫy: subPath và env',
          note: (
            <>
              <p>
                <b>subPath</b>: mount riêng một file vào thư mục có sẵn (<code>mountPath: /etc/app/config.yaml, subPath: config.yaml</code>) thì{' '}
                <b>không bao giờ</b> được cập nhật, vì kubelet không thể đổi symlink cho một bind mount từng file.
              </p>
              <p>
                <b>env từ ConfigMap</b>: cũng không bao giờ cập nhật (chọn kịch bản "env" để xem). Cùng một ConfigMap, hai cách dùng cho hai hành
                vi khác hẳn nhau.
              </p>
            </>
          ),
          code: Y('volumeMounts:', 'mountPath: /etc/app'),
          log: log.warn('subPath mount: không nhận cập nhật'),
        },
        () => {
          s.pods.forEach((p) => (p.hot = false));
          s.pods[2] = { ...s.pods[2], l1: 'env LOG_LEVEL=info (không đổi)', l2: 'subPath: featureX: false (kẹt)', hot: true };
          s.status = ['subPath và env: không bao giờ cập nhật', 'danger'];
        },
      );
      r.step(
        {
          title: 'Mặt trái: config sai nổ đồng loạt',
          note: (
            <>
              <p>
                Reload nóng nhanh và không restart, nhưng <b>không có rolling, không có readiness gate</b>. Nếu ai đó đẩy <code>featureX: tru</code>{' '}
                (sai cú pháp) và app chết khi reload, cả 3 pod cùng hỏng trong vòng một phút. Không có <code>rollout undo</code> cho ConfigMap.
              </p>
              <p>
                Thực tế: dùng reload nóng cho thứ cần đổi thường xuyên và ít rủi ro (feature flag, log level), app phải validate config mới và giữ
                config cũ nếu không hợp lệ. Thay đổi lớn thì đi đường rollout có checksum.
              </p>
            </>
          ),
          log: log.warn('config lỗi → 3/3 pod hỏng cùng lúc nếu app không validate'),
        },
        () => {
          s.pods.forEach((p) => (p.hot = true));
          s.status = ['reload nóng: nhanh, nhưng không có lưới an toàn', 'danger'];
        },
      );
    }
  }

  /* ================= Secret ================= */
  if (scn === 'secret') {
    missingStep();
    r.step(
      {
        title: 'Tạo Secret: dữ liệu ở dạng base64',
        note: (
          <>
            <p>
              Secret trông giống ConfigMap, nhưng giá trị trong <code>data</code> được viết dưới dạng <b>base64</b>:{' '}
              <code>cDRzc3cwcmQ=</code>. Nhìn thì như đã mã hoá. Không phải. Base64 chỉ là cách viết byte bất kỳ thành chữ cái, để chứa được cả
              dữ liệu nhị phân (chứng chỉ, keystore).
            </p>
          </>
        ),
        code: Y('kind: Secret', 'DB_PASSWORD: cDRzc3cwcmQ='),
        log: log.app('secret/db-secret created'),
      },
      () => {
        s.t2.rows = [['DB_PASSWORD', 'cDRzc3cwcmQ=']];
        s.t2.hl = [0];
        s.pkt = { key: 'sec', at: 'cp', layers: [{ text: 'apply Secret', tone: 'dns' }] };
        s.cp = [['etcd: Secret db-secret', 'dns']];
        s.pods = mkPods(1, () => 'env DB_PASSWORD (từ Secret)', () => 'đã có Secret → khởi động');
        s.hl = ['left2', 'cp'];
        s.status = ['Secret lưu trong etcd', 'dns'];
      },
    );
    r.step(
      {
        title: 'Ai có quyền get secret là đọc được mật khẩu',
        note: (
          <>
            <p>
              Một lệnh: <code>kubectl get secret db-secret -o jsonpath=... | base64 -d</code> ra <code>p4ssw0rd</code>. Không cần khoá nào. Vì vậy
              bảo vệ Secret là bảo vệ <b>quyền truy cập</b>:
            </p>
            <ul>
              <li>RBAC: dev thường không có <code>get/list secrets</code> ở namespace prod. Quyền <code>list</code> cũng lộ toàn bộ nội dung.</li>
              <li>
                Ai tạo được pod trong namespace cũng đọc được mọi Secret của namespace đó (mount vào pod của mình). Quyền tạo pod = quyền đọc
                secret.
              </li>
            </ul>
          </>
        ),
        code: T('kubectl get secret db-secret'),
        log: log.warn('base64 -d → p4ssw0rd'),
      },
      () => {
        s.t2.rows = [
          ['DB_PASSWORD', 'cDRzc3cwcmQ='],
          ['base64 -d', 'p4ssw0rd (lộ!)'],
        ];
        s.t2.hl = [1];
        s.pkt = null;
        s.hl = ['left2'];
        s.status = ['base64 là mã hoá? KHÔNG, chỉ là encoding', 'danger'];
      },
    );
    r.step(
      {
        title: 'Trong etcd: mặc định là bản rõ',
        note: (
          <>
            <p>
              Mặc định API server lưu Secret vào etcd <b>không mã hoá</b>. Ai đọc được etcd hoặc file backup etcd là có mọi mật khẩu của cluster.
              Cần bật <b>encryption at rest</b> (<code>EncryptionConfiguration</code>, tốt nhất với KMS của cloud). EKS/GKE/AKS có tuỳ chọn bật
              sẵn bằng KMS.
            </p>
          </>
        ),
        log: log.warn('etcdctl get /registry/secrets/prod/db-secret → thấy p4ssw0rd'),
      },
      () => {
        s.cp = [
          ['etcd: Secret db-secret', 'dns'],
          ['mặc định: bản rõ trên đĩa', 'danger'],
          ['bật KMS: mã hoá at rest', 'ok'],
        ];
        s.cpHl = [1];
        s.hl = ['cp'];
        s.status = ['bật encryption at rest cho etcd', 'kernel'];
      },
    );
    r.step(
      {
        title: 'Trong pod: env hay file?',
        note: (
          <>
            <p>
              Pod nhận Secret qua env (<code>secretKeyRef</code>) hoặc file (volume, nằm trên tmpfs, không ghi xuống đĩa node). File an toàn hơn:
              env bị lộ qua <code>kubectl describe</code> của app ghi log toàn bộ env khi crash, qua <code>/proc/&lt;pid&gt;/environ</code>, qua tiến
              trình con thừa hưởng env, và không tự cập nhật khi xoay vòng mật khẩu.
            </p>
          </>
        ),
        code: Y('name: DB_PASSWORD', 'secretKeyRef'),
        log: log.os('kubelet: mount secret → tmpfs /var/run/secrets/db'),
      },
      () => {
        s.pods = mkPods(
          1,
          () => 'env DB_PASSWORD=p4ssw0rd (dễ lộ)',
          () => 'file /run/secrets/db/password (tmpfs)',
        );
        s.cpHl = [];
        s.hist.rows = [['1', `api-${HASH[0]}`, 'tạo lần đầu', '3/3']];
        s.hl = ['pods'];
        s.status = ['ưu tiên mount file thay vì env', 'kernel'];
      },
    );
    r.step(
      {
        title: 'Không commit Secret YAML vào Git',
        note: (
          <>
            <p>
              File <code>secret.yaml</code> với base64 trong Git = mật khẩu trong Git, vĩnh viễn trong lịch sử. Ba cách phổ biến để vẫn làm GitOps:
            </p>
            <ul>
              <li>
                <b>Sealed Secrets / SOPS</b>: commit bản <i>đã mã hoá thật</i> (khoá nằm trong cluster hoặc KMS), controller/CI giải mã khi apply.
              </li>
              <li>
                <b>External Secrets Operator</b>: Git chỉ chứa <i>tham chiếu</i> ("lấy key prod/db/password từ AWS Secrets Manager"), operator kéo
                giá trị về tạo Secret.
              </li>
              <li>
                <b>Vault agent / CSI Secrets Store</b>: pod lấy secret trực tiếp từ Vault lúc chạy, có thể là credential động có hạn dùng.
              </li>
            </ul>
          </>
        ),
        log: log.warn('git log -p | grep DB_PASSWORD → đừng để chuyện này xảy ra'),
      },
      () => {
        s.t1 = {
          title: 'ExternalSecret db (trong Git)',
          head: ['field', 'value'],
          rows: [
            ['secretStore', 'aws-secrets-manager'],
            ['remoteRef', 'prod/db → password'],
            ['refreshInterval', '1h'],
          ],
          hl: [1],
        };
        s.hl = ['left'];
        s.status = ['Git chứa tham chiếu, không chứa giá trị', 'ok'];
      },
    );
    r.step(
      {
        title: 'External Secrets Operator kéo giá trị về',
        note: (
          <p>
            Operator (có IAM role chỉ đọc đúng secret cần) gọi AWS Secrets Manager, tạo/ cập nhật Secret <code>db-secret</code> trong cluster. Pod
            dùng Secret như bình thường. Nguồn sự thật là secret store: có audit log, phân quyền, xoay vòng tự động.
          </p>
        ),
        log: log.ok('ExternalSecret db: SecretSynced'),
      },
      () => {
        s.pkt = { key: 'eso', at: 'cp', layers: [{ text: 'ESO sync', tone: 'dns' }] };
        s.cp = [
          ['ESO ← Secrets Manager', 'dns'],
          ['Secret db-secret (synced)', 'ok'],
        ];
        s.cpHl = [1];
        s.hl = ['left', 'cp'];
        s.status = ['operator đồng bộ secret định kỳ', 'dns'];
      },
    );
    r.step(
      {
        title: 'Xoay vòng mật khẩu: env vẫn cần restart',
        note: (
          <>
            <p>
              Đổi mật khẩu DB trong Secrets Manager → sau tối đa refreshInterval, Secret trong cluster đổi. Pod dùng <b>file</b> thấy giá trị mới
              sau một chu kỳ sync (app phải đọc lại khi kết nối mới). Pod dùng <b>env</b> thì vẫn giữ mật khẩu cũ cho tới khi restart: cùng bài học
              như ConfigMap.
            </p>
            <p>
              Quy trình xoay vòng an toàn: DB chấp nhận <b>cả mật khẩu cũ và mới</b> trong một khoảng, cập nhật secret, rollout app, rồi mới thu hồi
              mật khẩu cũ.
            </p>
          </>
        ),
        log: log.app('rotate: dual password → rollout → revoke cũ'),
      },
      () => {
        s.pkt = null;
        s.t2.rows = [['DB_PASSWORD', 'bmV3LXBhc3M= (mới)']];
        s.t2.hl = [0];
        s.pods.forEach((p) => {
          p.l1 = 'env DB_PASSWORD=p4ssw0rd (CŨ)';
          p.l2 = 'file password: new-pass (mới)';
          p.hot = true;
        });
        s.hl = ['left2', 'pods'];
        s.status = ['env kẹt giá trị cũ, file tự cập nhật', 'kernel'];
      },
    );
  }

  /* ================= Helm ================= */
  if (scn === 'helm') {
    const relRow = (rev: number, status: string, chart: string, desc: string) => [String(rev), status, chart, desc];
    r.step(
      {
        title: 'Vấn đề: ba bản YAML gần giống nhau',
        note: (
          <p>
            Dev 1 replica, prod 3; log level khác; image tag đổi mỗi lần release. Copy ba bộ manifest rồi sửa tay thì sớm muộn sẽ lệch nhau.{' '}
            <b>Helm</b> biến manifest thành <b>template</b> (Go template), và mọi chỗ khác nhau thành <b>values</b>. Một chart, nhiều file values.
          </p>
        ),
        code: C('chart/values.yaml', 'logLevel: info'),
        log: log.app('chart/: Chart.yaml, values.yaml, templates/'),
      },
      () => {
        s.t1 = {
          title: 'values.yaml (mặc định)',
          head: ['key', 'value'],
          rows: [
            ['replicaCount', '2'],
            ['image.tag', '1.4.0'],
            ['logLevel', 'info'],
          ],
          hl: [],
        };
        s.t2 = { title: 'templates/', head: ['file', 'dùng'], rows: [['configmap.yaml', '.Values.logLevel'], ['deployment.yaml', 'replicaCount, image']], hl: [] };
        s.hist = { title: 'helm history shop', head: ['rev', 'status', 'chart / app', 'mô tả'], rows: [], hl: [] };
        s.hl = ['left', 'left2'];
        s.status = ['chart = template + values mặc định', 'app'];
      },
    );
    r.step(
      {
        title: 'values-prod.yaml ghi đè, helm template render ra YAML',
        note: (
          <>
            <p>
              <code>-f values-prod.yaml</code> chỉ ghi đè những key khác: <code>replicaCount: 3</code>, <code>logLevel: warn</code>. Helm gộp (file
              sau thắng file trước, <code>--set</code> thắng tất cả), rồi render template thành manifest thuần.
            </p>
            <p>
              <code>helm template</code> in ra kết quả mà không đụng cluster: luôn xem nó (hoặc <code>helm diff upgrade</code>) trong code review.
              Template đã render là thứ thật sự chạy.
            </p>
          </>
        ),
        code: C('chart/values-prod.yaml', 'logLevel: warn'),
        log: log.app('helm template shop ./chart -f values-prod.yaml'),
      },
      () => {
        s.t1.title = 'values sau khi gộp (prod)';
        s.t1.rows = [
          ['replicaCount', '3 (prod ghi đè)'],
          ['image.tag', '1.4.0'],
          ['logLevel', 'warn (prod ghi đè)'],
        ];
        s.t1.hl = [0, 2];
        s.t2.rows = [
          ['configmap.yaml', 'LOG_LEVEL: "warn"'],
          ['deployment.yaml', 'replicas 3 · 1.4.0'],
        ];
        s.t2.hl = [0, 1];
        s.status = ['render: values + template → manifest', 'app'];
      },
    );
    r.step(
      {
        title: 'Trong CI: lint, template, diff trước khi cài',
        note: (
          <>
            <p>
              Pipeline chạy <code>helm lint</code> (lỗi cú pháp, thiếu giá trị bắt buộc), kiểm tra values theo <code>values.schema.json</code>, rồi{' '}
              <code>helm template ... | kubectl diff -f -</code> (hoặc plugin <code>helm diff</code>) để reviewer thấy chính xác object nào trên
              cluster sẽ đổi, giống <code>terraform plan</code>.
            </p>
          </>
        ),
        code: T('helm template shop'),
        log: log.app('helm lint: 0 chart(s) failed · diff: +ConfigMap +Deployment'),
      },
      () => {
        s.t2.hl = [];
        s.t1.hl = [];
        s.hist.rows = [];
        s.status = ['review manifest đã render, không review template', 'app'];
      },
    );
    r.step(
      {
        title: 'helm upgrade --install: revision 1',
        note: (
          <>
            <p>
              Helm gửi manifest đã render lên API server, rồi lưu <b>bản ghi release</b> (values, manifest đã render, trạng thái) vào một Secret{' '}
              <code>sh.helm.release.v1.shop.v1</code> ngay trong namespace. Không có server Helm nào (Helm 3 đã bỏ Tiller): lịch sử nằm trong
              cluster.
            </p>
            <p>
              <code>--atomic --wait</code>: chờ mọi pod Ready; quá thời gian thì tự rollback. Thiếu cờ này, Helm báo "deployed" ngay khi API server
              nhận manifest, kể cả khi pod sau đó crash.
            </p>
          </>
        ),
        code: T('helm upgrade --install'),
        log: log.ok('Release "shop" installed · REVISION 1'),
      },
      () => {
        s.pkt = { key: 'h1', at: 'cp', layers: [{ text: 'helm upgrade', tone: 'app' }] };
        s.cp = [
          ['ConfigMap shop-config', 'dns'],
          ['Deployment api (3 replicas)', 'kernel'],
          ['Secret sh.helm.release…v1', 'muted'],
        ];
        s.pods = mkPods(1, () => 'image api:1.4.0', () => 'LOG_LEVEL=warn');
        s.hist.rows = [relRow(1, 'deployed', 'api-0.3.0 / 1.4.0', 'Install complete')];
        s.hist.hl = [0];
        s.hl = ['cp', 'pods'];
        s.status = ['revision 1 deployed', 'ok'];
      },
    );
    r.step(
      {
        title: 'Release 1.5.0: chỉ đổi image.tag',
        note: (
          <p>
            CI chạy <code>helm upgrade ... --set image.tag=1.5.0</code>. Pod template đổi image → Deployment rolling update. Helm lưu revision 2,
            đánh dấu revision 1 là <code>superseded</code>.
          </p>
        ),
        code: C('image: "{{ .Values.image.repo }}'),
        log: log.ok('Release "shop" upgraded · REVISION 2'),
      },
      () => {
        s.t1.rows[1] = ['image.tag', '1.5.0 (--set)'];
        s.t1.hl = [1];
        s.pkt = { key: 'h2', at: 'cp', layers: [{ text: 'helm upgrade', tone: 'app' }] };
        s.pods = mkPods(2, () => 'image api:1.5.0', () => 'LOG_LEVEL=warn');
        s.hist.rows[0][1] = 'superseded';
        s.hist.rows.push(relRow(2, 'deployed', 'api-0.3.0 / 1.5.0', 'Upgrade complete'));
        s.hist.hl = [1];
        s.status = ['revision 2: image 1.5.0', 'ok'];
      },
    );
    r.step(
      {
        title: 'Chỉ đổi logLevel: checksum đảm bảo pod restart',
        note: (
          <>
            <p>
              Lần này chỉ đổi <code>logLevel: info</code>. Nếu chỉ ConfigMap đổi, pod sẽ không restart (env đọc một lần). Nhưng template có dòng{' '}
              <code>checksum/config: {'{{ include ... | sha256sum }}'}</code>: hash của ConfigMap đã render nằm trong pod template. ConfigMap đổi →
              hash đổi → pod template đổi → rolling update.
            </p>
          </>
        ),
        code: C('annotations:', 'sha256sum'),
        log: log.ok('REVISION 3 · checksum/config đổi → rollout'),
      },
      () => {
        s.t1.rows[2] = ['logLevel', 'info'];
        s.t1.hl = [2];
        s.t2.rows[0] = ['configmap.yaml', 'LOG_LEVEL: "info"'];
        s.t2.hl = [0];
        s.cp[1] = ['checksum/config đổi', 'kernel'];
        s.cpHl = [1];
        s.pkt = { key: 'h3', at: 'cp', layers: [{ text: 'helm upgrade', tone: 'app' }] };
        s.pods = mkPods(3, () => 'image api:1.5.0', () => 'LOG_LEVEL=info');
        s.hist.rows[1][1] = 'superseded';
        s.hist.rows.push(relRow(3, 'deployed', 'api-0.3.0 / 1.5.0', 'Upgrade complete'));
        s.hist.hl = [2];
        s.status = ['revision 3: chỉ config đổi, vẫn rollout', 'ok'];
      },
    );
    r.step(
      {
        title: 'Release 1.6.0 lỗi: tag không tồn tại',
        note: (
          <p>
            CI đẩy <code>image.tag=1.6.0</code> nhưng image chưa được push. Pod mới kẹt <code>ImagePullBackOff</code>. Nhờ rolling update với{' '}
            <code>maxUnavailable: 0</code>, các pod cũ vẫn phục vụ. Với <code>--wait</code>, Helm chờ tới timeout.
          </p>
        ),
        log: log.warn('pod api-5e7aa-x1q: ImagePullBackOff (api:1.6.0 not found)'),
      },
      () => {
        s.t1.rows[1] = ['image.tag', '1.6.0 (--set)'];
        s.t1.hl = [1];
        s.cpHl = [];
        s.pkt = { key: 'h4', at: 'cp', layers: [{ text: 'helm upgrade', tone: 'danger' }] };
        s.pods = [{ name: podName(4, 0), rev: 4, st: 'ImagePullBackOff', l1: 'image api:1.6.0 (không tồn tại)', l2: 'Ready 0/1', hot: true }, ...mkPods(3, () => 'image api:1.5.0', () => 'LOG_LEVEL=info').slice(1)];
        s.hist.rows.push(relRow(4, 'pending-upgrade', 'api-0.3.0 / 1.6.0', 'Preparing upgrade'));
        s.hist.hl = [3];
        s.hl = ['pods'];
        s.status = ['pod mới kẹt, pod cũ vẫn phục vụ', 'danger'];
      },
    );
    r.step(
      {
        title: 'Rollback: một revision MỚI với nội dung của revision 3',
        note: (
          <>
            <p>
              <code>--atomic</code> tự rollback khi hết thời gian chờ; hoặc bạn chạy tay <code>helm rollback shop 3</code>. Helm lấy manifest đã lưu
              của revision 3 áp lại, và ghi thành <b>revision 5</b>. Lịch sử chỉ tiến, không bao giờ bị xoá ngược: bạn luôn biết chuyện gì đã xảy
              ra.
            </p>
          </>
        ),
        code: T('helm history shop', 'helm rollback shop 3'),
        log: log.ok('Rollback was a success! REVISION 5'),
      },
      () => {
        s.t1.rows[1] = ['image.tag', '1.5.0'];
        s.t1.hl = [1];
        s.pkt = { key: 'h5', at: 'cp', layers: [{ text: 'helm rollback 3', tone: 'ok' }] };
        s.pods = mkPods(5, () => 'image api:1.5.0', () => 'LOG_LEVEL=info');
        s.hist.rows[2][1] = 'superseded';
        s.hist.rows[3][1] = 'failed';
        s.hist.rows.push(relRow(5, 'deployed', 'api-0.3.0 / 1.5.0', 'Rollback to 3'));
        s.hist.rows = s.hist.rows.slice(-4);
        s.hist.hl = [3];
        s.status = ['revision 5 = nội dung revision 3', 'ok'];
      },
    );
    r.step(
      {
        title: 'Những gì helm rollback KHÔNG làm',
        note: (
          <ul>
            <li>
              <b>Không rollback dữ liệu</b>: migration DB đã chạy (kể cả qua Helm hook) vẫn ở đó. Migration phải tương thích ngược (bài{' '}
              <a href="#/lesson/zero-downtime-migration">Zero-downtime migration</a>).
            </li>
            <li>
              <b>Không rollback CRD</b> trong thư mục <code>crds/</code>, cũng không xoá PVC.
            </li>
            <li>
              <b>Sửa tay bằng kubectl</b> giữa các lần helm sẽ bị ghi đè hoặc gây xung đột ở lần upgrade sau (Helm 3 dùng three-way merge). Mọi
              thay đổi phải đi qua chart.
            </li>
            <li>
              <b>Secret trong values</b>: <code>helm get values</code> in ra hết, và bản ghi release lưu values. Đưa secret qua External Secrets
              thay vì values.
            </li>
          </ul>
        ),
        code: T('helm get values shop'),
        log: log.warn('rollback ≠ rollback DB'),
      },
      () => {
        s.pkt = null;
        s.hl = ['cp'];
        s.status = ['rollback chỉ áp lại manifest', 'kernel'];
      },
    );
  }

  /* ---------- Tổng kết ---------- */
  const sum: Record<Scn, ReactNode> = {
    env: 'ConfigMap qua env chỉ được đọc lúc container khởi động: đổi ConfigMap phải rollout (restart thủ công hoặc tự động nhờ checksum annotation / tên có hash).',
    file: 'ConfigMap mount thành file được kubelet cập nhật nguyên tử sau vài chục giây; app phải tự reload, subPath thì không bao giờ cập nhật, và config sai nổ đồng loạt.',
    secret: 'Secret chỉ là base64: bảo vệ bằng RBAC, mã hoá etcd, mount file thay env, và giữ giá trị thật ở secret store (External Secrets, Vault, Sealed Secrets).',
    helm: 'Helm = template + values theo môi trường; mỗi upgrade/rollback là một revision lưu trong cluster; checksum annotation buộc pod restart khi config đổi.',
  };
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>{sum[scn]}</p>
          <p>Đổi <b>kịch bản</b> trong Inputs: env, file + reload nóng, Secret, Helm upgrade/rollback.</p>
        </>
      ),
      log: log.ok('config ngoài image · secret ngoài Git · thay đổi qua rollout'),
    },
    () => {
      s.pkt = null;
      s.hl = [];
      s.cpHl = [];
      s.pods.forEach((p) => (p.hot = false));
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const POD_Y = [12, 128, 244];
const ST_TONE: Record<PodSt, Tone> = { Running: 'ok', Terminating: 'muted', ContainerCreating: 'kernel', ImagePullBackOff: 'danger' };

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const h = (k: string) => s.hl.includes(k);
  const p = s.pkt;
  const at: Record<'left' | 'cp', [number, number]> = { left: [162, 217], cp: [430, 300] };
  return (
    <Stage label="ConfigMap, Secret và Helm">
      <Html x={12} y={12} w={300} h={190}>
        <MiniTable title={s.t1.title} tone="app" head={s.t1.head} rows={s.t1.rows} highlight={s.t1.hl} empty="(chưa tạo)" />
      </Html>
      <Html x={12} y={232} w={300} h={124}>
        <MiniTable title={s.t2.title} tone="dns" head={s.t2.head} rows={s.t2.rows} highlight={s.t2.hl} empty="(chưa tạo)" />
      </Html>
      <Wire from={[312, 110]} to={[330, 110]} tone="app" active={h('left')} arrow="end" />
      <Wire from={[312, 290]} to={[330, 290]} tone="dns" active={h('left2')} arrow="end" />

      <Box x={330} y={12} w={200} h={344} title="API server + etcd" sub="kubectl / helm gọi vào" tone="kernel" active={h('cp')}>
        {s.cp.map(([t, tone], i) => (
          <Label key={i} x={12} y={66 + i * 24} size={13} tone={tone}>
            {s.cpHl.includes(i) ? `▸ ${t}` : t}
          </Label>
        ))}
      </Box>

      {POD_Y.map((y, i) => {
        const pod = s.pods[i];
        return (
          <g key={i}>
            <Wire from={[530, 184]} to={[548, y + 52]} tone="kernel" active={h('pods') && !!pod} dashed={!pod} />
            <Box
              x={548}
              y={y}
              w={400}
              h={104}
              title={pod ? pod.name : '(chưa có pod)'}
              sub={pod ? `rev ${pod.rev} · ${pod.st}` : ''}
              tone={pod ? ST_TONE[pod.st] : 'muted'}
              active={!!pod && (pod.hot || (h('pods') && pod.st !== 'Running'))}
              dashed={!pod}
              dim={!pod || pod.st === 'Terminating'}
            >
              {pod && (
                <>
                  <Label x={12} y={62} size={12} mono tone="app">
                    {pod.l1}
                  </Label>
                  <Label x={12} y={84} size={12} mono tone="dns">
                    {pod.l2}
                  </Label>
                </>
              )}
            </Box>
          </g>
        );
      })}
      <Label x={548} y={362} size={13} tone={s.status[1]}>
        {s.status[0]}
      </Label>

      {p && <Packet key={p.key} x={at[p.at][0]} y={at[p.at][1]} layers={p.layers} caption={p.caption} />}

      <Html x={12} y={370} w={936} h={164}>
        <MiniTable title={s.hist.title} tone="kernel" head={s.hist.head} rows={s.hist.rows} highlight={s.hist.hl} empty="(chưa có)" />
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao tách config khỏi image?</h2>
      <p>
        Image phải <b>bất biến</b> và giống hệt nhau ở mọi môi trường: bản bạn test ở staging chính là bản chạy ở prod. Nếu nhét URL database
        hay mật khẩu vào image, bạn phải build lại cho từng môi trường, và mật khẩu nằm trong mọi registry, mọi máy đã pull image. Kubernetes tách
        phần thay đổi ra thành ConfigMap và Secret; Helm (hoặc Kustomize) quản lý sự khác nhau giữa các môi trường.
      </p>

      <h2>ConfigMap: env hay file?</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Biến môi trường</th>
            <th>Volume (file)</th>
            <th>Volume với subPath</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Đổi ConfigMap thì pod thấy?</td>
            <td>Không, đến khi restart</td>
            <td>Có, sau ~1–2 phút</td>
            <td>Không bao giờ</td>
          </tr>
          <tr>
            <td>App cần làm gì?</td>
            <td>Không gì</td>
            <td>Theo dõi file và reload</td>
            <td>Không gì</td>
          </tr>
          <tr>
            <td>An toàn khi config sai</td>
            <td>Có (đi qua rollout + readiness)</td>
            <td>Không (mọi pod nạp cùng lúc)</td>
            <td>Có</td>
          </tr>
          <tr>
            <td>Hợp với</td>
            <td>Cấu hình đơn giản, 12-factor</td>
            <td>File config lớn, feature flag cần đổi nóng</td>
            <td>Chèn một file vào thư mục có sẵn</td>
          </tr>
        </tbody>
      </table>
      <p>
        Để thay đổi config luôn đi qua rollout: <b>checksum annotation</b> trong pod template (Helm), hoặc <b>ConfigMap có hash trong tên</b>{' '}
        (Kustomize <code>configMapGenerator</code>), kết hợp <code>immutable: true</code> để không ai sửa được object cũ. Công cụ như Reloader
        (stakater) theo dõi ConfigMap/Secret và tự rollout Deployment liên quan.
      </p>

      <h2>Secret không phải là bí mật tự động</h2>
      <ul>
        <li>
          <b>Base64 ≠ mã hoá.</b> <code>echo cDRzc3cwcmQ= | base64 -d</code>.
        </li>
        <li>
          <b>etcd</b>: bật encryption at rest (KMS). Backup etcd cũng phải được bảo vệ như kho mật khẩu.
        </li>
        <li>
          <b>RBAC</b>: <code>get</code>, <code>list</code>, <code>watch</code> secrets đều lộ giá trị; quyền tạo pod trong namespace cũng tương đương
          quyền đọc secret của namespace.
        </li>
        <li>
          <b>Trong pod</b>: ưu tiên mount file (tmpfs) hơn env; đừng log toàn bộ env khi crash.
        </li>
        <li>
          <b>Ngoài cluster</b>: giá trị thật ở AWS Secrets Manager / GCP Secret Manager / Vault; External Secrets Operator hoặc CSI driver đưa vào.
          Git chỉ chứa tham chiếu (hoặc bản mã hoá bằng Sealed Secrets / SOPS).
        </li>
      </ul>

      <h2>Helm trong một trang</h2>
      <ul>
        <li>
          <b>Chart</b>: <code>Chart.yaml</code> (tên, version), <code>values.yaml</code> (mặc định), <code>templates/</code> (Go template + hàm
          Sprig), có thể có dependency (chart con như postgresql, redis).
        </li>
        <li>
          <b>Values</b>: <code>values.yaml</code> &lt; <code>-f values-prod.yaml</code> &lt; <code>--set</code>. Giữ file values theo môi trường
          trong Git; <code>--set</code> chỉ cho thứ CI sinh ra (image tag).
        </li>
        <li>
          <b>Release</b>: một lần cài chart với tên (<code>shop</code>). Mỗi upgrade/rollback là một <b>revision</b>, lưu trong Secret{' '}
          <code>sh.helm.release.v1.&lt;name&gt;.v&lt;N&gt;</code> ở namespace đó.
        </li>
        <li>
          <b>Hook</b>: Job chạy trước/sau install/upgrade (migration DB). Hook lỗi làm hỏng release; migration không được rollback.
        </li>
        <li>
          <b>Kustomize</b> là lựa chọn khác: không template, chỉ "vá" YAML gốc bằng overlay theo môi trường; có sẵn trong <code>kubectl -k</code>.
        </li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Sửa ConfigMap rồi chờ app đổi hành vi, trong khi app đọc qua env. Phải rollout.</li>
        <li>Mount ConfigMap bằng subPath rồi thắc mắc vì sao không bao giờ cập nhật.</li>
        <li>Commit <code>secret.yaml</code> hoặc <code>values-prod.yaml</code> có mật khẩu vào Git.</li>
        <li>
          <code>helm upgrade</code> không có <code>--wait/--atomic</code>: release "deployed" dù pod đang crash; pipeline báo xanh.
        </li>
        <li>Sửa tay bằng <code>kubectl edit</code> trên resource do Helm quản lý: lần upgrade sau ghi đè hoặc xung đột.</li>
        <li>Template sinh YAML sai thụt lề (<code>nindent</code>, <code>toYaml</code>): luôn chạy <code>helm template</code> + <code>helm lint</code> trong CI.</li>
      </ul>

      <h2>Góc senior</h2>
      <ul>
        <li>
          <b>Config là code</b>: thay đổi config gây sự cố nhiều không kém thay đổi code. Cho nó đi cùng quy trình: review, CI validate (schema
          cho values: <code>values.schema.json</code>), rollout từng phần, rollback được.
        </li>
        <li>
          <b>GitOps</b> (Argo CD, Flux): cluster tự đồng bộ theo Git; Helm chart được render bởi controller. Drift (ai đó sửa tay) được phát hiện
          và sửa lại tự động.
        </li>
        <li>
          <b>Feature flag động</b> cho thay đổi cần tức thì và theo người dùng (LaunchDarkly, Unleash, Flagd) thay vì ConfigMap: có phần trăm rollout,
          kill switch, audit.
        </li>
        <li>
          <b>Secret động</b> (Vault database secrets engine): mỗi pod có user DB riêng, hết hạn sau vài giờ; lộ một credential thì phạm vi thiệt
          hại nhỏ.
        </li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>Đổi ConfigMap thì pod có nhận không?</b> Env: không cho tới khi restart. Volume: có sau ~1 phút (trừ subPath), app phải reload.
        </li>
        <li>
          <b>Secret có an toàn không?</b> Chỉ base64; an toàn nhờ RBAC, mã hoá etcd, và không để giá trị trong Git.
        </li>
        <li>
          <b>Làm sao để đổi config tự động rollout?</b> Checksum annotation hoặc ConfigMap tên có hash.
        </li>
        <li>
          <b>helm rollback làm gì? Có rollback DB không?</b> Áp lại manifest của revision cũ thành revision mới; không đụng dữ liệu.
        </li>
        <li>
          <b>Helm và Kustomize khác nhau?</b> Template + values + release history, so với overlay vá YAML không template.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`kubectl get configmap app-config -o yaml
kubectl exec deploy/api -- sh -c 'printenv LOG_LEVEL; ls -la /etc/app; cat /etc/app/config.yaml'
kubectl get deploy api -o jsonpath='{.spec.template.metadata.annotations}'
kubectl rollout history deployment/api
kubectl auth can-i get secrets -n prod --as dev@shop.vn
kubectl get secrets -n prod -l owner=helm          # bản ghi release của Helm
helm lint ./chart && helm template shop ./chart -f chart/values-prod.yaml | kubectl diff -f -
helm history shop && helm get manifest shop --revision 3 | head`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/k8s-deployment">Deployment & rolling update</a>, <a href="#/lesson/cicd-deploy">CI/CD</a>,{' '}
        <a href="#/lesson/terraform">Terraform</a> (hạ tầng bên dưới cluster).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'k8s-config-helm',
  section: 'infra',
  order: 755,
  level: 'Middle',
  title: 'ConfigMap, Secret & Helm',
  short: 'ConfigMap, Secret & Helm',
  summary: 'Tách cấu hình khỏi image, truyền secret an toàn, và đóng gói manifest thành chart có tham số.',
  code: [
    { name: 'k8s.yaml', lang: 'shell', source: YAML, caption: 'ConfigMap, Secret và Deployment dùng chúng' },
    { name: 'chart.yaml', lang: 'shell', source: CHART, caption: 'Helm chart: values theo môi trường + template' },
    { name: 'terminal.sh', lang: 'shell', source: TERM, caption: 'Lệnh kubectl và helm' },
  ],
  inputs: [
    {
      key: 'scenario',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'env', label: 'ConfigMap qua env: sửa rồi phải restart' },
        { value: 'file', label: 'ConfigMap mount file: cập nhật nóng' },
        { value: 'secret', label: 'Secret: base64, RBAC, External Secrets' },
        { value: 'helm', label: 'Helm: values theo môi trường, upgrade, rollback' },
      ],
    },
  ],
  defaults: { scenario: 'env' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'ConfigMap / values / env' },
    { tone: 'dns', label: 'Secret / file mount' },
    { tone: 'kernel', label: 'API server, Deployment, lịch sử' },
    { tone: 'ok', label: 'Pod Running / thành công' },
    { tone: 'danger', label: 'Lệch config / lỗi' },
  ],
};

export default lesson;
