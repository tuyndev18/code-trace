import type { ReactNode } from 'react';
import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, MiniTable, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Fault = 'pending' | 'image' | 'crash' | 'oom' | 'ready' | 'liveness' | 'selector';
type GateSt = 'idle' | 'ok' | 'warn' | 'fail';
type TLine = [string, Tone | ''];

interface S {
  gates: { st: GateSt; txt: string }[];
  term: TLine[];
  tree: number;
  verdict: null | { cause: string; fix: string; done: boolean };
  hl: string[];
}

const GATES: { title: string; sub: string }[] = [
  { title: '1 Lập lịch', sub: 'scheduler' },
  { title: '2 Kéo image', sub: 'kubelet + registry' },
  { title: '3 Khởi động', sub: 'container chạy' },
  { title: '4 Ready', sub: 'readinessProbe' },
  { title: '5 Sống ổn', sub: 'livenessProbe' },
  { title: '6 Endpoints', sub: 'Service selector' },
];

const TREE: [string, string][] = [
  ['Pending', 'describe → Events'],
  ['ImagePullBackOff', 'describe → Events'],
  ['CrashLoop · exit 1', 'logs --previous'],
  ['OOMKilled · 137', 'Last State, top'],
  ['Running 0/1', 'Events: Readiness'],
  ['1/1, RESTARTS ↑', 'Events: Liveness'],
  ['1/1 mà 503', 'get endpoints'],
];
const ROW: Record<Fault, number> = { pending: 0, image: 1, crash: 2, oom: 3, ready: 4, liveness: 5, selector: 6 };
/** Cổng hỏng của từng ca. */
const BAD: Record<Fault, number> = { pending: 0, image: 1, crash: 2, oom: 2, ready: 3, liveness: 4, selector: 5 };
const BADTXT: Record<Fault, string> = {
  pending: 'Insufficient mem',
  image: 'manifest unknown',
  crash: 'exit 1',
  oom: 'OOMKilled · 137',
  ready: 'probe 404',
  liveness: 'timeout → 143',
  selector: 'endpoints <none>',
};

const DEPLOY_YAML = `# orders-api v2.3.0 (bản đã sửa; chú thích ghi giá trị gây lỗi ở từng ca)
apiVersion: apps/v1
kind: Deployment
metadata: { name: orders-api, namespace: shop }
spec:
  replicas: 3
  selector:
    matchLabels: { app: orders-api }
  template:
    metadata:
      labels: { app: orders-api, tier: backend }    # selector: chart mới làm rơi tier
    spec:
      imagePullSecrets: [{ name: ghcr-pull }]        # image: thiếu → 401
      containers:
        - name: api
          image: ghcr.io/shop/orders-api:2.3.0       # image: bản lỗi ghi v2.3.0
          env:
            - name: DATABASE_URL                     # crash: bản lỗi chỉ có DB_URL
              valueFrom:
                secretKeyRef: { name: orders-db, key: url }
          resources:
            requests: { cpu: 250m, memory: 512Mi }   # pending: bản lỗi 8Gi
            limits:   { memory: 1Gi }                # oom: bản lỗi 512Mi
          startupProbe:
            httpGet: { path: /health/live, port: 8080 }
            periodSeconds: 5
            failureThreshold: 30                     # cho app 150 s để khởi động
          readinessProbe:
            httpGet: { path: /health/ready, port: 8080 }   # ready: bản lỗi /healthz
            periodSeconds: 5
          livenessProbe:
            httpGet: { path: /health/live, port: 8080 }    # liveness: /healthz gọi DB
            periodSeconds: 10
            timeoutSeconds: 3                        # liveness: bản lỗi 1
            failureThreshold: 5                      # liveness: bản lỗi 3
---
apiVersion: v1
kind: Service
metadata: { name: orders-api, namespace: shop }
spec:
  selector: { app: orders-api, tier: backend }
  ports: [{ port: 80, targetPort: 8080 }]
`;

const TRIAGE = `# 0. Ngữ cảnh: namespace và rollout đang treo
kubectl config set-context --current --namespace=shop
kubectl rollout status deploy/orders-api --timeout=120s

# 1. Trạng thái pod: cột STATUS chỉ ra cổng nào hỏng
kubectl get pods -l app=orders-api -o wide

# 2. Sự kiện: scheduler, kubelet, probe ghi lý do ở đây
kubectl describe pod <pod>          # đọc phần Events ở cuối
kubectl get events --sort-by=.lastTimestamp | tail -20

# 3. Container đã chết: log của lần chạy TRƯỚC
kubectl logs <pod> --previous
kubectl get pod <pod> -o jsonpath='{.status.containerStatuses[0].lastState}'

# 4. Container còn chạy: vào trong mà thử
kubectl exec -it <pod> -- sh
kubectl debug -it <pod> --image=busybox:1.36 --target=api
kubectl port-forward pod/<pod> 8080:8080

# 5. Tài nguyên: xin bao nhiêu, dùng bao nhiêu, node còn bao nhiêu
kubectl top pod -l app=orders-api --containers
kubectl describe node <node> | grep -A8 "Allocated resources"

# 6. Pod chạy mà Service không có traffic
kubectl get endpoints orders-api
kubectl get pods -l app=orders-api --show-labels
kubectl get svc orders-api -o jsonpath='{.spec.selector}'

# 7. Sửa xong: theo dõi rollout, sẵn sàng quay lui
kubectl rollout status deploy/orders-api
kubectl rollout undo deploy/orders-api
`;

const NEW = 'orders-api-7d9c5b8f4-x2k4p';
const OLD = ['orders-api-5f6b9c7d8-h8j2m', 'orders-api-5f6b9c7d8-q4w9z', 'orders-api-5f6b9c7d8-t7n3c'];
const HEAD = 'NAME                        READY   STATUS             RESTARTS      AGE';
const row = (n: string, r: string, st: string, rs: string, age: string) => `${n.padEnd(28)}${r.padEnd(8)}${st.padEnd(19)}${rs.padEnd(14)}${age}`;

const t = (s: string, tone: Tone | '' = ''): TLine => [s, tone];
const cmd = (s: string): TLine => [`$ ${s}`, 'app'];

/* ---------------- Dữ liệu từng ca ---------------- */

interface Spec {
  title: string;
  note: ReactNode;
  code: string;
  log: ReturnType<typeof log.os>[];
  term: TLine[];
  /** cổng chuyển sang 'fail' ở bước này */
  fail?: boolean;
}

function getPods(f: Fault): TLine[] {
  const old = OLD.map((n) => t(row(n, '1/1', 'Running', '0', '3d')));
  switch (f) {
    case 'pending':
      return [t(HEAD), t(row(NEW, '0/1', 'Pending', '0', '6m'), 'danger'), ...old];
    case 'image':
      return [t(HEAD), t(row(NEW, '0/1', 'ImagePullBackOff', '0', '3m'), 'danger'), ...old];
    case 'crash':
      return [t(HEAD), t(row(NEW, '0/1', 'CrashLoopBackOff', '5 (42s ago)', '5m'), 'danger'), ...old];
    case 'oom':
      return [t(HEAD), t(row(NEW, '0/1', 'OOMKilled', '3 (8s ago)', '3m'), 'danger'), ...old];
    case 'ready':
      return [t(HEAD), t(row(NEW, '0/1', 'Running', '0', '5m'), 'danger'), ...old];
    case 'liveness':
      return [
        t(HEAD),
        t(row('orders-api-7d9c5b8f4-x2k4p', '1/1', 'Running', '7 (2m ago)', '6h'), 'danger'),
        t(row('orders-api-7d9c5b8f4-b6v1d', '1/1', 'Running', '6 (40s ago)', '6h'), 'danger'),
        t(row('orders-api-7d9c5b8f4-m3k8s', '0/1', 'Running', '8 (5s ago)', '6h'), 'danger'),
      ];
    case 'selector':
      return [
        t(HEAD),
        t(row('orders-api-7d9c5b8f4-x2k4p', '1/1', 'Running', '0', '8m')),
        t(row('orders-api-7d9c5b8f4-b6v1d', '1/1', 'Running', '0', '7m')),
        t(row('orders-api-7d9c5b8f4-m3k8s', '1/1', 'Running', '0', '7m')),
      ];
  }
}

function opening(f: Fault): Spec {
  if (f === 'liveness')
    return {
      title: '20:04: pod tự khởi động lại liên tục giờ cao điểm',
      note: (
        <>
          <p>
            <code>orders-api</code> v2.3.0 đã deploy lúc 14:05 và chạy êm cả chiều. 20:00 chạy flash sale, tải tăng gấp 4. Alert{' '}
            <code>KubePodCrashLooping</code> nổ, tỉ lệ lỗi 5xx lên 9%. Không ai deploy gì thêm.
          </p>
          <p>Ta bắt đầu như mọi ca: đi từ trạng thái pod, không đoán.</p>
        </>
      ),
      code: 'triage.sh:1-2',
      log: [log.warn('alert KubePodCrashLooping shop/orders-api'), log.warn('5xx rate 9.1% (SLO 0.5%)')],
      term: [
        t('# 20:04 · #oncall-shop'),
        t('[FIRING] KubePodCrashLooping shop/orders-api', 'danger'),
        t('[FIRING] HighErrorRate orders-api 5xx=9.1%', 'danger'),
        t(''),
        cmd('kubectl config set-context --current --namespace=shop'),
        t('Context "prod-sg" modified.'),
      ],
    };
  if (f === 'selector')
    return {
      title: '14:07: rollout xong, nhưng Ingress trả 503',
      note: (
        <>
          <p>
            14:05 deploy <code>orders-api</code> v2.3.0 bằng Helm chart vừa được refactor. <code>rollout status</code> báo thành công, 3/3 pod Ready.
            Hai phút sau, mọi request <code>/api/orders</code> trả <b>503</b> từ ingress-nginx.
          </p>
          <p>Pod chạy tốt mà người dùng không vào được: lỗi nằm ở cổng cuối cùng. Nhưng ta vẫn đi đúng trình tự để chắc chắn.</p>
        </>
      ),
      code: 'triage.sh:3',
      log: [log.ok('deployment "orders-api" successfully rolled out'), log.warn('ingress: 503 /api/orders')],
      term: [
        cmd('helm upgrade orders ./chart -n shop --set image.tag=2.3.0'),
        t('Release "orders" has been upgraded. REVISION: 42'),
        cmd('kubectl rollout status deploy/orders-api'),
        t('deployment "orders-api" successfully rolled out', 'ok'),
        cmd('curl -s -o /dev/null -w "%{http_code}\\n" https://shop.vn/api/orders'),
        t('503', 'danger'),
      ],
    };
  return {
    title: '14:05: deploy v2.3.0, rollout treo',
    note: (
      <>
        <p>
          Pipeline vừa <code>kubectl apply</code> bản <code>orders-api</code> v2.3.0 (3 replica, <code>maxSurge: 1</code>,{' '}
          <code>maxUnavailable: 0</code>). Bước <code>rollout status --timeout=120s</code> hết giờ và job CI đỏ.
        </p>
        <p>
          Câu hỏi đầu tiên không phải "sửa gì" mà là "pod mới đang <b>kẹt ở đâu</b>". Bài này đi theo một quy trình cố định, lần nào cũng
          giống nhau, để không phải đoán.
        </p>
      </>
    ),
    code: 'triage.sh:1-3',
    log: [log.app('$ kubectl rollout status deploy/orders-api --timeout=120s'), log.warn('error: timed out waiting for the condition')],
    term: [
      cmd('kubectl apply -f deploy.yaml'),
      t('deployment.apps/orders-api configured'),
      t('service/orders-api unchanged'),
      cmd('kubectl rollout status deploy/orders-api --timeout=120s'),
      t('Waiting for deployment "orders-api" rollout to finish:'),
      t('  1 out of 3 new replicas have been updated...'),
      t('error: timed out waiting for the condition', 'danger'),
    ],
  };
}

function events(f: Fault): TLine[] {
  const h = t('LAST SEEN  TYPE     REASON             OBJECT');
  const m: Record<Fault, TLine[]> = {
    pending: [
      t('6m         Normal   ScalingReplicaSet  deployment/orders-api'),
      t('6m         Warning  FailedScheduling   pod/...-x2k4p', 'danger'),
      t('  0/4 nodes are available: 4 Insufficient memory.', 'danger'),
      t('5m         Normal   NotTriggerScaleUp  pod/...-x2k4p', 'kernel'),
      t("  pod didn't trigger scale-up: 1 Insufficient memory", 'kernel'),
    ],
    image: [
      t('3m         Normal   Scheduled          pod/...-x2k4p'),
      t('3m         Normal   Pulling            pod/...-x2k4p'),
      t('3m         Warning  Failed             pod/...-x2k4p', 'danger'),
      t('  Error: ErrImagePull', 'danger'),
      t('40s        Normal   BackOff            pod/...-x2k4p', 'kernel'),
      t('  Back-off pulling image "ghcr.io/shop/orders-api:v2.3.0"', 'kernel'),
    ],
    crash: [
      t('5m         Normal   Pulled             pod/...-x2k4p'),
      t('5m         Normal   Started            pod/...-x2k4p'),
      t('42s        Warning  BackOff            pod/...-x2k4p', 'danger'),
      t('  Back-off restarting failed container api', 'danger'),
    ],
    oom: [
      t('3m         Normal   Started            pod/...-x2k4p'),
      t('8s         Warning  BackOff            pod/...-x2k4p', 'danger'),
      t('  Back-off restarting failed container api', 'danger'),
      t('(OOMKilled không phải Event: xem Last State bằng describe)', 'kernel'),
    ],
    ready: [
      t('5m         Normal   Started            pod/...-x2k4p'),
      t('12s        Warning  Unhealthy          pod/...-x2k4p', 'danger'),
      t('  Readiness probe failed: HTTP probe failed with', 'danger'),
      t('  statuscode: 404  (x58 over 5m)', 'danger'),
    ],
    liveness: [
      t('2m         Warning  Unhealthy          pod/...-x2k4p', 'danger'),
      t('  Liveness probe failed: Get "http://10.244.2.17:8080/healthz":', 'danger'),
      t('  context deadline exceeded (Client.Timeout exceeded)', 'danger'),
      t('2m         Normal   Killing            pod/...-x2k4p', 'kernel'),
      t('  Container api failed liveness probe, will be restarted', 'kernel'),
    ],
    selector: [
      t('8m         Normal   ScalingReplicaSet  deployment/orders-api'),
      t('7m         Normal   Started            pod/...-m3k8s'),
      t('(không có Warning nào: pod hoàn toàn khoẻ)', 'kernel'),
    ],
  };
  return [cmd('kubectl get events --sort-by=.lastTimestamp | tail -6'), h, ...m[f]];
}

function specific(f: Fault): Spec[] {
  switch (f) {
    case 'pending':
      return [
        {
          title: 'describe pod: scheduler nói gì',
          note: (
            <>
              <p>
                <b>Pending</b> nghĩa là pod chưa được gán vào node nào: cổng 1 hỏng, chưa có container nào chạy nên <code>kubectl logs</code> vô
                dụng. Lý do nằm trong <b>Events</b> do <code>default-scheduler</code> ghi.
              </p>
              <p>
                <code>0/4 nodes are available: 4 Insufficient memory</code>: cả 4 node đều không còn đủ bộ nhớ <b>để giữ chỗ</b> cho pod. Chữ
                quan trọng là "giữ chỗ": scheduler không nhìn bộ nhớ đang dùng, nó cộng <code>requests</code>.
              </p>
            </>
          ),
          code: 'triage.sh:9',
          log: [log.warn('FailedScheduling: 0/4 nodes are available: 4 Insufficient memory')],
          fail: true,
          term: [
            cmd(`kubectl describe pod ${NEW}`),
            t('Status:       Pending'),
            t('Node:         <none>'),
            t('Requests:     cpu: 250m   memory: 8Gi', 'danger'),
            t('Events:'),
            t('  Warning  FailedScheduling  6m  default-scheduler', 'danger'),
            t('    0/4 nodes are available: 4 Insufficient memory.', 'danger'),
            t('    preemption: 0/4 nodes are available:', 'danger'),
            t('    4 No preemption victims found for incoming pod.', 'danger'),
          ],
        },
        {
          title: 'Node còn bao nhiêu chỗ?',
          note: (
            <>
              <p>
                Node m5.large có 8 GiB RAM, nhưng trừ phần giữ cho hệ điều hành, kubelet và ngưỡng eviction, <b>allocatable</b> chỉ còn khoảng
                7.1 GiB. Các pod đang chạy đã giữ 5.2 GiB (73%). Còn trống ~1.9 GiB mỗi node.
              </p>
              <p>
                Pod mới xin <b>8 GiB</b>: lớn hơn cả node trống hoàn toàn. Không node nào nhận, và preemption cũng không giúp vì đuổi hết pod khác
                đi vẫn không đủ.
              </p>
            </>
          ),
          code: 'triage.sh:23',
          log: [log.os('ip-10-0-3-41: allocatable 7.1Gi, requested 5.2Gi (73%)')],
          term: [
            cmd('kubectl describe node ip-10-0-3-41 | grep -A8 Allocated'),
            t('Allocated resources:'),
            t('  Resource  Requests       Limits'),
            t('  --------  --------       ------'),
            t('  cpu       1650m (85%)    3 (155%)'),
            t('  memory    5.2Gi (73%)    9.6Gi (135%)', 'kernel'),
            cmd('kubectl get node ip-10-0-3-41 -o jsonpath="{.status.allocatable.memory}"'),
            t('7445684Ki        # ≈ 7.1 GiB'),
          ],
        },
        {
          title: 'App thật sự dùng bao nhiêu?',
          note: (
            <>
              <p>
                Pod v2.2 cũ đang chạy dùng khoảng <b>310 MiB</b>. Lịch sử Grafana 7 ngày: p95 là 360 MiB, đỉnh 420 MiB. Xem lại PR thì người sửa
                định gõ <code>800Mi</code> nhưng gõ thành <code>8Gi</code>; review không bắt được vì YAML vẫn hợp lệ.
              </p>
              <p>
                Quy tắc chọn: <code>requests</code> ≈ mức dùng thường xuyên (p95) cộng chút dư, <code>limits.memory</code> ≈ đỉnh cộng 30–50%.
                Ở đây: requests 512Mi, limit 1Gi.
              </p>
            </>
          ),
          code: 'triage.sh:22',
          log: [log.os('top: orders-api v2.2 dùng 310Mi, 120m CPU')],
          term: [
            cmd('kubectl top pod -l app=orders-api --containers'),
            t('POD                         NAME   CPU(cores)   MEMORY(bytes)'),
            t(`${OLD[0].padEnd(28)}api    118m         309Mi`),
            t(`${OLD[1].padEnd(28)}api    124m         317Mi`),
            t(`${OLD[2].padEnd(28)}api    109m         298Mi`),
            t(''),
            cmd('git log -1 -p -- k8s/deploy.yaml | grep memory'),
            t('-            requests: { cpu: 250m, memory: 512Mi }'),
            t('+            requests: { cpu: 250m, memory: 8Gi }', 'danger'),
          ],
        },
        {
          title: 'Cluster autoscaler có cứu được không?',
          note: (
            <>
              <p>
                Nếu pod xin vừa một node (ví dụ 2Gi), Pending chỉ là tạm thời: cluster autoscaler thấy pod không lập lịch được, thêm node mới
                sau 2–4 phút, pod tự chạy.
              </p>
              <p>
                Ở đây event <code>NotTriggerScaleUp</code> nói rõ: kể cả thêm node m5.large mới tinh cũng không đủ 8Gi, nên autoscaler không làm
                gì. Pod sẽ Pending mãi mãi. Thấy <code>NotTriggerScaleUp</code> là biết phải sửa pod, không phải chờ.
              </p>
            </>
          ),
          code: 'triage.sh:10',
          log: [log.warn("NotTriggerScaleUp: pod didn't trigger scale-up")],
          term: events('pending'),
        },
        {
          title: 'requests và limits: hai con số, hai việc khác nhau',
          note: (
            <>
              <p>
                <b>requests</b> là chỗ được giữ trước: scheduler dùng nó để xếp pod, và khi node chật, kubelet ưu tiên đuổi pod dùng vượt
                requests. <b>limits</b> là trần: vượt <code>limits.memory</code> thì bị OOMKilled, vượt <code>limits.cpu</code> thì bị throttle.
              </p>
              <p>
                Đặt requests quá cao: lãng phí, pod Pending như ca này. Đặt quá thấp: node bị nhồi quá tải, pod hay bị Evicted. Với 3 replica,
                8Gi × 3 = 24Gi giữ chỗ cho một service thực dùng chưa tới 1Gi.
              </p>
            </>
          ),
          code: 'deploy.yaml:21-23',
          log: [log.os('requests: xếp chỗ · limits: trần (OOM / throttle)')],
          term: [
            t('# mỗi pod (bản lỗi)          # mỗi pod (bản sửa)', 'kernel'),
            t('requests.memory  8Gi         requests.memory  512Mi'),
            t('limits.memory    8Gi         limits.memory    1Gi'),
            t('× 3 replica  =   24Gi giữ    × 3 replica  =   1.5Gi giữ'),
            t('thực dùng    ≈   0.9Gi       thực dùng    ≈   0.9Gi'),
          ],
        },
        {
          title: 'Những lý do Pending khác',
          note: (
            <>
              <p>Cùng trạng thái Pending, message trong Events chỉ thẳng ra nguyên nhân:</p>
              <ul>
                <li>
                  <code>untolerated taint</code>: node dành riêng (GPU, spot) có taint mà pod không có toleration. Xem{' '}
                  <code>kubectl describe node | grep Taints</code>.
                </li>
                <li>
                  <code>didn't match Pod's node affinity/selector</code>: <code>nodeSelector</code> ghi nhãn không node nào có (gõ sai zone).
                </li>
                <li>
                  <code>unbound immediate PersistentVolumeClaims</code>: PVC chưa bind (sai StorageClass, hết quota đĩa). Xem{' '}
                  <code>kubectl get pvc</code>.
                </li>
              </ul>
              <p>
                Bẫy: nếu vượt <b>ResourceQuota</b> của namespace thì pod <b>không được tạo ra</b>, không có pod Pending nào để xem. Lỗi nằm ở{' '}
                <code>kubectl describe rs</code>: <code>FailedCreate … exceeded quota</code>.
              </p>
            </>
          ),
          code: 'triage.sh:9-10',
          log: [log.os('Pending = chưa có node; đọc message của scheduler')],
          term: [
            t('# Cùng là Pending, message khác nhau:', 'kernel'),
            t('0/4 nodes are available: 1 node(s) had untolerated'),
            t('  taint {dedicated: gpu}, 3 Insufficient cpu.'),
            t("0/4 nodes are available: 4 node(s) didn't match"),
            t("  Pod's node affinity/selector."),
            t('0/4 nodes are available: pod has unbound immediate'),
            t('  PersistentVolumeClaims.'),
            t(''),
            t('# Không thấy pod nào? xem ReplicaSet:', 'kernel'),
            cmd('kubectl describe rs orders-api-7d9c5b8f4 | tail -2'),
            t('Warning FailedCreate: pods "orders-api-..." is forbidden:'),
            t('  exceeded quota: shop-quota, requested: requests.memory=8Gi'),
          ],
        },
      ];
    case 'image':
      return [
        {
          title: 'describe pod: kubelet không kéo được image',
          note: (
            <>
              <p>
                Pod đã có node (cổng 1 OK) nhưng kubelet không kéo được image. Lần đầu lỗi là <b>ErrImagePull</b>; sau đó kubelet chờ lùi dần
                10s, 20s, 40s… tối đa 5 phút giữa các lần thử, trạng thái thành <b>ImagePullBackOff</b>.
              </p>
              <p>
                Dòng cần đọc là message của <code>Failed</code>: <code>not found</code>. Registry trả lời rằng tag này không tồn tại.
              </p>
            </>
          ),
          code: 'triage.sh:9',
          log: [log.warn('Failed to pull image "ghcr.io/shop/orders-api:v2.3.0": not found')],
          fail: true,
          term: [
            cmd(`kubectl describe pod ${NEW} | tail -8`),
            t('Events:'),
            t('  Normal   Pulling  3m   Pulling image "ghcr.io/shop/orders-api:v2.3.0"'),
            t('  Warning  Failed   3m   Failed to pull image', 'danger'),
            t('    "ghcr.io/shop/orders-api:v2.3.0": rpc error: code = NotFound', 'danger'),
            t('    desc = failed to resolve reference: ... not found', 'danger'),
            t('  Warning  Failed   3m   Error: ErrImagePull', 'danger'),
            t('  Normal   BackOff  40s  Back-off pulling image', 'kernel'),
            t('  Warning  Failed   40s  Error: ImagePullBackOff', 'kernel'),
          ],
        },
        {
          title: 'Ba câu báo lỗi, ba nguyên nhân khác nhau',
          note: (
            <>
              <p>ImagePullBackOff có ba nguyên nhân thường gặp, phân biệt bằng message:</p>
              <ul>
                <li>
                  <code>not found</code> / <code>manifest unknown</code>: tag hoặc repo sai. Registry vẫn trả lời, chỉ là không có thứ bạn cần.
                </li>
                <li>
                  <code>401 Unauthorized</code> / <code>pull access denied</code>: thiếu hoặc sai <code>imagePullSecrets</code>.
                </li>
                <li>
                  <code>429 Too Many Requests</code> / <code>toomanyrequests</code>: Docker Hub giới hạn số lượt pull (tài khoản ẩn danh khoảng 100
                  lượt mỗi 6 giờ cho một IP). Cả cluster ra Internet qua một NAT gateway nên chung một IP.
                </li>
              </ul>
            </>
          ),
          code: 'deploy.yaml:13,16',
          log: [log.os('not found ≠ 401 ≠ 429: đọc message trước khi sửa')],
          term: [
            t('# not found: sai tag / repo', 'kernel'),
            t('failed to resolve reference "...:v2.3.0": not found'),
            t(''),
            t('# 401: thiếu imagePullSecrets', 'kernel'),
            t('failed to authorize: failed to fetch anonymous token:'),
            t('  unexpected status: 401 Unauthorized'),
            t(''),
            t('# 429: rate limit của Docker Hub', 'kernel'),
            t('toomanyrequests: You have reached your pull rate limit.'),
          ],
        },
        {
          title: 'Hỏi thẳng registry có những tag nào',
          note: (
            <>
              <p>
                <code>crane ls</code> (hoặc <code>skopeo list-tags</code>) liệt kê tag trong registry, không cần kéo image. Có <code>2.3.0</code>,
                không có <code>v2.3.0</code>.
              </p>
              <p>
                Nguyên nhân: pipeline build dùng <code>docker/metadata-action</code> với mẫu <code>{'{{version}}'}</code>, nó bỏ chữ{' '}
                <code>v</code> của git tag <code>v2.3.0</code>. Người viết manifest lại dùng nguyên git tag. Hai nơi đặt tên mà không ai đối chiếu.
              </p>
            </>
          ),
          code: 'deploy.yaml:16',
          log: [log.os('registry: có 2.3.0, không có v2.3.0')],
          term: [
            cmd('crane ls ghcr.io/shop/orders-api | tail -3'),
            t('2.2.0'),
            t('2.2.1'),
            t('2.3.0', 'ok'),
            cmd('crane digest ghcr.io/shop/orders-api:v2.3.0'),
            t('Error: MANIFEST_UNKNOWN: manifest unknown', 'danger'),
            cmd('crane digest ghcr.io/shop/orders-api:2.3.0'),
            t('sha256:5e0c41d7…a7d3', 'ok'),
          ],
        },
        {
          title: 'Nếu là 401: secret nằm trong namespace',
          note: (
            <>
              <p>
                <code>imagePullSecrets</code> trỏ tới một Secret <b>cùng namespace</b> với pod. Lỗi kinh điển: chuyển service sang namespace mới
                (<code>shop</code>) mà quên tạo lại <code>ghcr-pull</code>, hoặc token trong secret hết hạn (PAT của GitHub 90 ngày).
              </p>
              <p>
                Cách gọn hơn: gắn <code>imagePullSecrets</code> vào ServiceAccount, hoặc dùng IAM của node (ECR, GAR, ACR) để khỏi quản lý token.
              </p>
            </>
          ),
          code: 'deploy.yaml:13',
          log: [log.os('imagePullSecrets là tài nguyên theo namespace')],
          term: [
            cmd('kubectl get secret ghcr-pull -n shop'),
            t('NAME        TYPE                             DATA   AGE'),
            t('ghcr-pull   kubernetes.io/dockerconfigjson   1      212d'),
            cmd("kubectl get sa default -o jsonpath='{.imagePullSecrets}'"),
            t('[{"name":"ghcr-pull"}]'),
            t('# ca này secret vẫn ổn: lỗi thật là tag', 'kernel'),
          ],
        },
        {
          title: 'Nếu là 429: dựng pull-through cache',
          note: (
            <>
              <p>
                Rate limit hay nổ đúng lúc tệ nhất: autoscaler thêm 10 node, mỗi node kéo 15 image từ Docker Hub, vượt giới hạn, pod mới kẹt
                ImagePullBackOff giữa lúc cần scale.
              </p>
              <p>
                Cách xử lý: đăng nhập Docker Hub để có hạn mức cao hơn, hoặc dựng <b>pull-through cache</b> (Harbor proxy cache, ECR pull through
                cache) rồi đổi image thành địa chỉ cache. Sao chép image base vào registry riêng là cách chắc nhất.
              </p>
            </>
          ),
          code: 'triage.sh:10',
          log: [log.os('mirror docker.io → harbor.internal/dockerhub')],
          term: [
            t('# trước: mọi node kéo thẳng Docker Hub', 'kernel'),
            t('image: redis:7.2'),
            t('# sau: qua proxy cache trong VPC', 'kernel'),
            t('image: harbor.internal/dockerhub/library/redis:7.2'),
          ],
        },
        {
          title: 'Ghim digest thay vì gõ tag tay',
          note: (
            <>
              <p>
                Sửa tag thành <code>2.3.0</code> là xong việc trước mắt. Lâu dài, để pipeline ghi <b>digest</b> mà bước build vừa đẩy lên:{' '}
                <code>orders-api@sha256:5e0c…</code>. Digest không thể sai chính tả theo kiểu này, và không đổi nội dung được như tag.
              </p>
              <p>
                Sửa xong manifest thì Deployment tạo ReplicaSet mới, pod mới kéo ngay. Nếu chỉ đẩy thêm tag mà không đổi manifest, pod cũ vẫn chờ
                backoff (tới 5 phút); xoá pod để nó thử lại ngay.
              </p>
            </>
          ),
          code: 'deploy.yaml:16',
          log: [log.ok('image: ghcr.io/shop/orders-api@sha256:5e0c…a7d3')],
          term: [
            cmd('kubectl set image deploy/orders-api \\'),
            t('    api=ghcr.io/shop/orders-api@sha256:5e0c41d7…a7d3'),
            t('deployment.apps/orders-api image updated'),
          ],
        },
      ];
    case 'crash':
      return [
        {
          title: 'describe: Last State cho biết nó chết thế nào',
          note: (
            <>
              <p>
                Container khởi động, chạy được 1 giây rồi thoát với <b>Exit Code 1</b>. kubelet khởi động lại nó, nó lại chết, kubelet chờ lâu dần:
                đó là <b>CrashLoopBackOff</b>. Cổng 3 hỏng.
              </p>
              <p>
                <code>Last State</code> là phần quan trọng nhất của describe trong ca này: <code>Reason</code> và <code>Exit Code</code> cho biết
                nó tự thoát (lỗi app) hay bị giết (OOM, probe).
              </p>
            </>
          ),
          code: 'triage.sh:9,14',
          log: [log.warn('Last State: Terminated, Reason: Error, Exit Code: 1')],
          fail: true,
          term: [
            cmd(`kubectl describe pod ${NEW}`),
            t('    State:          Waiting'),
            t('      Reason:       CrashLoopBackOff', 'danger'),
            t('    Last State:     Terminated'),
            t('      Reason:       Error', 'danger'),
            t('      Exit Code:    1', 'danger'),
            t('      Started:      Thu, 04 Dec 2026 14:09:31'),
            t('      Finished:     Thu, 04 Dec 2026 14:09:32'),
            t('    Ready:          False'),
            t('    Restart Count:  5'),
          ],
        },
        {
          title: 'logs --previous: log của lần chạy đã chết',
          note: (
            <>
              <p>
                <code>kubectl logs</code> lấy log của lần chạy <b>hiện tại</b>; nếu container vừa được khởi động lại, bạn chỉ thấy vài dòng mở đầu
                hoặc không thấy gì. <code>--previous</code> (<code>-p</code>) lấy log của lần chạy đã chết, chỗ có dòng lỗi cuối cùng.
              </p>
              <p>
                Ở đây app tự nói rõ: thiếu biến <code>DATABASE_URL</code>. App tốt nên kiểm cấu hình lúc khởi động và thoát sớm với thông báo rõ
                như thế này (fail fast), thay vì chạy rồi lỗi ở request đầu tiên.
              </p>
            </>
          ),
          code: 'triage.sh:13',
          log: [log.warn('fatal: config: DATABASE_URL is required')],
          term: [
            cmd(`kubectl logs ${NEW} --previous`),
            t('{"level":"info","msg":"starting orders-api","version":"2.3.0"}'),
            t('{"level":"info","msg":"loading config from env"}'),
            t('{"level":"fatal","msg":"config: DATABASE_URL is required"}', 'danger'),
          ],
        },
        {
          title: 'Exit code: tự thoát hay bị giết',
          note: (
            <>
              <p>Exit code lớn hơn 128 nghĩa là tiến trình chết vì tín hiệu số (code − 128):</p>
              <ul>
                <li>
                  <b>1</b> (hoặc số nhỏ khác): app tự thoát vì lỗi. Đọc log.
                </li>
                <li>
                  <b>126 / 127</b>: không chạy được lệnh / không tìm thấy lệnh. Sai <code>command</code>, image thiếu file.
                </li>
                <li>
                  <b>137</b> = 128 + 9 (SIGKILL): bị giết cứng, thường là OOMKilled hoặc quá hạn tắt.
                </li>
                <li>
                  <b>139</b> = 128 + 11 (SIGSEGV): lỗi truy cập bộ nhớ, thường do thư viện native.
                </li>
                <li>
                  <b>143</b> = 128 + 15 (SIGTERM): được yêu cầu tắt (liveness fail, xoá pod) và đã tắt.
                </li>
              </ul>
            </>
          ),
          code: 'triage.sh:14',
          log: [log.os('exit 1 = lỗi của app; > 128 = bị tín hiệu giết')],
          term: [
            cmd(`kubectl get pod ${NEW} -o jsonpath=\\`),
            t("    '{.status.containerStatuses[0].lastState}'"),
            t('{"terminated":{"exitCode":1,"reason":"Error",', 'danger'),
            t('  "startedAt":"2026-12-04T07:09:31Z",'),
            t('  "finishedAt":"2026-12-04T07:09:32Z"}}'),
            t(''),
            t('# 1 lỗi app · 127 không thấy lệnh · 137 SIGKILL', 'kernel'),
            t('# 139 SIGSEGV · 143 SIGTERM', 'kernel'),
          ],
        },
        {
          title: 'Đối chiếu env của Deployment với code mới',
          note: (
            <>
              <p>
                Deployment truyền <code>DB_URL</code>; PR #1842 trong v2.3.0 đổi tên biến thành <code>DATABASE_URL</code> cho thống nhất, nhưng
                không ai sửa manifest. Code và cấu hình nằm ở hai repo khác nhau là nguồn gốc rất hay gặp của loại lỗi này.
              </p>
              <p>
                Lưu ý: nếu Deployment tham chiếu một <b>Secret không tồn tại</b>, container còn chưa được tạo; trạng thái là{' '}
                <code>CreateContainerConfigError</code> (không phải CrashLoop) với message <code>secret "orders-db" not found</code>.
              </p>
            </>
          ),
          code: 'deploy.yaml:17-20',
          log: [log.os('env trong pod: DB_URL, REDIS_URL (không có DATABASE_URL)')],
          term: [
            cmd("kubectl get deploy orders-api -o jsonpath=\\"),
            t("    '{.spec.template.spec.containers[0].env[*].name}'"),
            t('DB_URL REDIS_URL', 'danger'),
            cmd('git log --oneline v2.2.1..v2.3.0 | grep -i env'),
            t('a91f3c2 config: rename DB_URL -> DATABASE_URL (#1842)', 'kernel'),
          ],
        },
        {
          title: 'Muốn vào xem bên trong container đang crash',
          note: (
            <>
              <p>
                <code>kubectl exec</code> không dùng được: container sống 1 giây. Cách làm: tạo <b>bản sao</b> của pod với lệnh khởi động thay bằng{' '}
                <code>sleep</code>, rồi vào đó xem env, file cấu hình, quyền file.
              </p>
              <p>
                <code>kubectl debug --copy-to</code> giữ nguyên image, env, volume của pod gốc nên thấy đúng môi trường thật. Nhớ xoá pod{' '}
                <code>dbg</code> sau khi xong.
              </p>
            </>
          ),
          code: 'triage.sh:17-18',
          log: [log.os('debug copy: dbg-orders sleep 1d')],
          term: [
            cmd(`kubectl exec -it ${NEW} -- sh`),
            t('error: unable to upgrade connection: container not found ("api")', 'danger'),
            cmd(`kubectl debug ${NEW} -it --copy-to=dbg-orders \\`),
            t('    --container=api -- sh -c "sleep 1d"'),
            cmd('kubectl exec dbg-orders -- env | grep -E "DB|DATABASE"'),
            t('DB_URL=postgres://orders@pg-main:5432/orders'),
            cmd('kubectl delete pod dbg-orders'),
          ],
        },
        {
          title: 'Backoff: vì sao RESTARTS tăng chậm dần',
          note: (
            <>
              <p>
                kubelet chờ 10s, 20s, 40s, 80s, 160s rồi giữ ở <b>5 phút</b> giữa các lần khởi động lại. Sau 5 phút đầu RESTARTS chỉ khoảng 5. Nếu
                container chạy ổn 10 phút thì bộ đếm chờ được reset.
              </p>
              <p>
                Hệ quả: sửa xong cấu hình mà pod cũ vẫn chờ backoff. Sửa Deployment (đổi template) thì tạo pod mới ngay; sửa ConfigMap/Secret mà
                không đổi template thì nên <code>kubectl rollout restart</code>.
              </p>
            </>
          ),
          code: 'triage.sh:6',
          log: [log.os('back-off: 10s → 20s → 40s → 80s → 160s → 300s')],
          term: [
            cmd('kubectl get pod -w | grep x2k4p'),
            t('...-x2k4p   0/1   Error              1 (10s ago)    40s'),
            t('...-x2k4p   0/1   CrashLoopBackOff   1 (2s ago)     41s'),
            t('...-x2k4p   0/1   Error              2 (20s ago)    61s'),
            t('...-x2k4p   0/1   CrashLoopBackOff   3 (40s ago)    2m'),
            t('...-x2k4p   0/1   CrashLoopBackOff   5 (42s ago)    5m', 'danger'),
          ],
        },
      ];
    case 'oom':
      return [
        {
          title: 'describe: OOMKilled, exit 137',
          note: (
            <>
              <p>
                <code>Reason: OOMKilled</code>, <code>Exit Code: 137</code>. Container dùng chạm <code>limits.memory</code> = 512Mi, kernel (OOM
                killer của cgroup) giết tiến trình bằng SIGKILL. App không được báo trước, không kịp ghi log.
              </p>
              <p>
                Lưu ý OOMKilled không xuất hiện trong <code>get events</code>; nó nằm ở trạng thái container. Nhiều người chỉ đọc events nên bỏ sót.
              </p>
            </>
          ),
          code: 'deploy.yaml:23',
          log: [log.warn('Last State: Terminated, Reason: OOMKilled, Exit Code: 137')],
          fail: true,
          term: [
            cmd(`kubectl describe pod ${NEW}`),
            t('    Last State:     Terminated'),
            t('      Reason:       OOMKilled', 'danger'),
            t('      Exit Code:    137', 'danger'),
            t('      Started:      Thu, 04 Dec 2026 14:08:02'),
            t('      Finished:     Thu, 04 Dec 2026 14:08:27'),
            t('    Restart Count:  3'),
            t('    Limits:'),
            t('      memory:  512Mi', 'danger'),
            t('    Requests:'),
            t('      cpu: 250m   memory: 384Mi'),
          ],
        },
        {
          title: 'logs --previous: log dừng giữa chừng',
          note: (
            <>
              <p>
                Không có stack trace, không có dòng "fatal". Log dừng ngang ở bước nạp cache. Đó là dấu hiệu của SIGKILL: tín hiệu này không bắt
                được, tiến trình biến mất ngay.
              </p>
              <p>
                Đối chiếu với code: v2.3.0 thêm cache danh mục sản phẩm trong bộ nhớ, nạp 1.2 triệu mục lúc khởi động. Mỗi mục khoảng 450 byte
                trên heap: riêng cache đã ≈ 540 MB, vượt 512Mi trước khi nạp xong.
              </p>
            </>
          ),
          code: 'triage.sh:13',
          log: [log.os('log dừng ở 600000/1200000 items: bị giết, không phải tự thoát')],
          term: [
            cmd(`kubectl logs ${NEW} --previous | tail -3`),
            t('{"level":"info","msg":"warming catalog cache","items":400000}'),
            t('{"level":"info","msg":"warming catalog cache","items":500000}'),
            t('{"level":"info","msg":"warming catalog cache","items":600000}', 'danger'),
            t('# (hết: không có dòng lỗi nào)', 'kernel'),
          ],
        },
        {
          title: 'Bằng chứng từ node: dmesg',
          note: (
            <>
              <p>
                Trên node, kernel ghi rõ cgroup nào hết bộ nhớ và giết tiến trình nào. <code>anon-rss</code> ≈ 509 MB, đúng sát limit. Nếu không SSH
                được vào node, dùng <code>kubectl debug node/…</code> để chạy một pod có quyền xem log của host.
              </p>
              <p>
                137 cũng xuất hiện khi app <b>không chịu tắt</b> sau SIGTERM quá <code>terminationGracePeriodSeconds</code>; khi đó Reason là{' '}
                <code>Error</code>, không phải <code>OOMKilled</code>.
              </p>
            </>
          ),
          code: 'triage.sh:18',
          log: [log.os('Memory cgroup out of memory: Killed process 4121 (node)')],
          term: [
            cmd('kubectl debug node/ip-10-0-3-41 -it --image=busybox:1.36'),
            cmd('chroot /host dmesg -T | grep -i "out of memory" | tail -1'),
            t('[Thu Dec  4 14:08:27 2026] Memory cgroup out of memory:', 'danger'),
            t('  Killed process 4121 (node) total-vm:1394232kB,', 'danger'),
            t('  anon-rss:509340kB, file-rss:31204kB', 'danger'),
          ],
        },
        {
          title: 'Đo bộ nhớ thật của bản mới',
          note: (
            <>
              <p>
                Pod v2.2 cũ: ~310 MiB. Bản v2.3.0 chạy thử ở staging với limit 2Gi (để không bị giết) ổn định ở <b>~780 MiB</b>. Metric để xem là{' '}
                <code>container_memory_working_set_bytes</code>: đúng con số kubelet dùng để quyết định OOM và eviction.
              </p>
              <p>
                <code>kubectl top</code> lấy mẫu mỗi 15–60 giây nên thường không bắt được đỉnh ngắn; container chết trong 25 giây có thể không
                bao giờ hiện trên <code>top</code>.
              </p>
            </>
          ),
          code: 'triage.sh:22',
          log: [log.os('staging v2.3.0: working set 780Mi ổn định')],
          term: [
            cmd('kubectl top pod -n staging -l app=orders-api'),
            t('NAME                        CPU(cores)   MEMORY(bytes)'),
            t('orders-api-6b8d7c9f5-k1p2q  240m         781Mi', 'kernel'),
            t(''),
            t('# PromQL', 'kernel'),
            t('max by (pod) (container_memory_working_set_bytes{'),
            t('  namespace="shop", container="api"})'),
          ],
        },
        {
          title: 'Runtime phải biết trần bộ nhớ',
          note: (
            <>
              <p>
                Nhiều runtime tự tính trần heap theo RAM <b>máy</b>, không theo limit của container, nên GC chưa kịp dọn đã bị giết. Đặt trần thấp
                hơn limit khoảng 20–25% để chừa chỗ cho stack, buffer, thư viện native:
              </p>
              <ul>
                <li>
                  Node.js: <code>--max-old-space-size=768</code> (MB) với limit 1Gi.
                </li>
                <li>
                  JVM: <code>-XX:MaxRAMPercentage=75</code>.
                </li>
                <li>
                  Go: <code>GOMEMLIMIT=800MiB</code>. .NET: <code>DOTNET_GCHeapHardLimitPercent</code>.
                </li>
              </ul>
            </>
          ),
          code: 'deploy.yaml:21-23',
          log: [log.os('heap cap = ~75% limit')],
          term: [
            t('# env thêm cho container api', 'kernel'),
            t('- name: NODE_OPTIONS'),
            t('  value: "--max-old-space-size=768"'),
          ],
        },
        {
          title: 'OOMKilled khác Evicted',
          note: (
            <>
              <p>
                <b>OOMKilled</b>: một container vượt limit của chính nó. Pod giữ nguyên, container được khởi động lại.
              </p>
              <p>
                <b>Evicted</b>: cả node thiếu bộ nhớ, kubelet chủ động đuổi pod, ưu tiên pod dùng vượt <code>requests</code> nhiều nhất. Pod bị
                xoá và tạo lại ở chỗ khác; status <code>Evicted</code>, message <code>The node was low on resource: memory</code>. Đặt{' '}
                <code>requests</code> sát mức dùng thật giúp pod ít bị chọn.
              </p>
            </>
          ),
          code: 'deploy.yaml:22',
          log: [log.os('OOMKilled: vượt limit · Evicted: node thiếu RAM')],
          term: [
            cmd('kubectl get pods -A --field-selector=status.phase=Failed'),
            t('NAMESPACE  NAME                    STATUS    AGE'),
            t('search     indexer-5c7f8-z9x1q     Evicted   2d', 'kernel'),
            t('# ca của ta không có pod Evicted: là OOMKilled thuần', 'kernel'),
          ],
        },
      ];
    case 'ready':
      return [
        {
          title: 'describe: readiness probe trả 404',
          note: (
            <>
              <p>
                Container chạy (cổng 3 OK) nhưng kubelet gọi readiness probe mỗi 5 giây và nhận <b>404</b>, 58 lần trong 5 phút. Pod không bao giờ
                Ready nên không được đưa vào Service. <b>Không bị restart</b>: readiness fail chỉ rút traffic, không giết container.
              </p>
              <p>
                Rollout kẹt vì <code>maxUnavailable: 0</code> không cho xoá pod cũ khi pod mới chưa Ready. Đây là thiết kế tốt: người dùng vẫn
                được 3 pod v2.2 phục vụ.
              </p>
            </>
          ),
          code: 'deploy.yaml:28-30',
          log: [log.warn('Readiness probe failed: HTTP probe failed with statuscode: 404')],
          fail: true,
          term: [
            cmd(`kubectl describe pod ${NEW}`),
            t('    State:          Running'),
            t('    Ready:          False', 'danger'),
            t('    Restart Count:  0'),
            t('    Readiness:      http-get :8080/healthz delay=0s period=5s'),
            t('Events:'),
            t('  Warning  Unhealthy  12s (x58 over 5m)  kubelet', 'danger'),
            t('    Readiness probe failed: HTTP probe failed with', 'danger'),
            t('    statuscode: 404', 'danger'),
          ],
        },
        {
          title: 'Pod mới không có trong endpoints',
          note: (
            <>
              <p>
                Xác nhận bằng EndpointSlice: chỉ có 3 IP của pod v2.2. Pod mới (<code>10.244.1.23</code>) nằm trong mục <b>notReady</b>. Readiness
                quyết định đúng một việc: pod có nhận traffic hay không.
              </p>
              <p>
                Đây cũng là lý do không nên tắt readiness probe "cho nhanh": không có nó, pod mới nhận traffic ngay khi tiến trình chạy, kể cả khi
                handler trả 404 cho mọi thứ.
              </p>
            </>
          ),
          code: 'triage.sh:26',
          log: [log.os('endpoints: 3 ready (v2.2), 1 notReady (v2.3.0)')],
          term: [
            cmd('kubectl get endpointslices -l kubernetes.io/service-name=orders-api \\'),
            t("    -o jsonpath='{range .items[*].endpoints[*]}{.addresses[0]} {.conditions.ready}{\"\\n\"}{end}'"),
            t('10.244.2.11 true'),
            t('10.244.3.8 true'),
            t('10.244.1.14 true'),
            t('10.244.1.23 false', 'danger'),
          ],
        },
        {
          title: 'Tự gọi đường dẫn probe',
          note: (
            <>
              <p>
                Image dạng distroless không có <code>curl</code> hay <code>sh</code>, nên <code>exec</code> vào không làm được gì. Dùng{' '}
                <code>port-forward</code> rồi gọi từ máy mình: <code>/healthz</code> trả 404, <code>/health/ready</code> trả 200.
              </p>
              <p>
                Nguyên nhân: v2.3.0 nâng framework, endpoint health chuyển sang <code>/health/live</code> và <code>/health/ready</code>. Manifest
                vẫn trỏ đường cũ.
              </p>
            </>
          ),
          code: 'triage.sh:19',
          log: [log.os('/healthz → 404, /health/ready → 200')],
          term: [
            cmd(`kubectl port-forward pod/${NEW} 8080:8080 &`),
            t('Forwarding from 127.0.0.1:8080 -> 8080'),
            cmd('curl -s -o /dev/null -w "%{http_code}\\n" localhost:8080/healthz'),
            t('404', 'danger'),
            cmd('curl -s localhost:8080/health/ready'),
            t('{"status":"UP","checks":{"db":"UP","redis":"UP"}}', 'ok'),
          ],
        },
        {
          title: 'Đọc message để biết probe sai kiểu gì',
          note: (
            <>
              <ul>
                <li>
                  <code>statuscode: 404</code>: sai <b>đường dẫn</b>. <code>500/503</code>: app trả lỗi thật (DB chưa sẵn sàng).
                </li>
                <li>
                  <code>connection refused</code>: sai <b>cổng</b>, app chưa listen xong, hoặc app chỉ listen <code>127.0.0.1</code> (kubelet gọi
                  qua IP của pod).
                </li>
                <li>
                  <code>context deadline exceeded</code>: app trả chậm hơn <code>timeoutSeconds</code> (mặc định chỉ <b>1 giây</b>).
                </li>
              </ul>
            </>
          ),
          code: 'deploy.yaml:28-30',
          log: [log.os('404 đường dẫn · refused cổng · deadline quá chậm')],
          term: [
            t('# 404: sai path', 'kernel'),
            t('HTTP probe failed with statuscode: 404'),
            t('# sai port / chưa listen / listen 127.0.0.1', 'kernel'),
            t('Get "http://10.244.1.23:3000/ready": dial tcp'),
            t('  10.244.1.23:3000: connect: connection refused'),
            t('# chậm hơn timeoutSeconds', 'kernel'),
            t('Get "http://10.244.1.23:8080/ready": context deadline'),
            t('  exceeded (Client.Timeout exceeded while awaiting headers)'),
          ],
        },
        {
          title: 'App khởi động chậm: cần startupProbe',
          note: (
            <>
              <p>
                Biến thể hay gặp: app cần 70 giây để nạp cache, nhưng liveness bắt đầu kiểm sau 10 giây, 3 lần × 10 giây là giết. Container bị giết
                ở giây 40, khởi động lại, lại bị giết: vòng lặp vô tận, chưa bao giờ Ready.
              </p>
              <p>
                <code>startupProbe</code> tắt liveness và readiness cho tới khi nó thành công một lần. Với <code>periodSeconds: 5</code>,{' '}
                <code>failureThreshold: 30</code>, app có 150 giây để khởi động; sau đó liveness mới bắt đầu kiểm với ngưỡng gắt bình thường.
              </p>
            </>
          ),
          code: 'deploy.yaml:24-27',
          log: [log.os('startupProbe: 30 × 5s = 150s cho khởi động')],
          term: [
            t('# không có startupProbe, app cần 70s để sẵn sàng:', 'kernel'),
            t('Warning Unhealthy  Liveness probe failed: connect: connection refused'),
            t('Normal  Killing    Container api failed liveness probe, will be restarted', 'danger'),
            t('# ... lặp lại mãi, RESTARTS tăng, không bao giờ Ready', 'kernel'),
          ],
        },
        {
          title: 'progressDeadlineSeconds: rollout báo hỏng, không tự lùi',
          note: (
            <>
              <p>
                Sau 600 giây (mặc định) không có tiến triển, Deployment có điều kiện <code>Progressing=False</code>, lý do{' '}
                <code>ProgressDeadlineExceeded</code>. Kubernetes <b>không tự rollback</b>: pipeline phải đọc điều kiện này và gọi{' '}
                <code>rollout undo</code> (hoặc dùng Argo Rollouts).
              </p>
            </>
          ),
          code: 'triage.sh:31-32',
          log: [log.warn('Progressing=False: ProgressDeadlineExceeded')],
          term: [
            cmd("kubectl get deploy orders-api -o jsonpath=\\"),
            t("  '{.status.conditions[?(@.type==\"Progressing\")].reason}'"),
            t('ProgressDeadlineExceeded', 'danger'),
          ],
        },
      ];
    case 'liveness':
      return [
        {
          title: 'describe: liveness quá hạn, kubelet giết container',
          note: (
            <>
              <p>
                Probe <code>/healthz</code> không trả lời trong <code>timeoutSeconds: 1</code>; 3 lần liên tiếp (<code>failureThreshold: 3</code>,
                mỗi 10 giây) là kubelet <b>giết container</b> và khởi động lại. Cổng 5 hỏng.
              </p>
              <p>
                <code>Exit Code: 143</code> = 128 + 15: container nhận SIGTERM và tắt đúng cách. Nếu app không tắt trong 30 giây, nó nhận SIGKILL và
                exit 137.
              </p>
            </>
          ),
          code: 'deploy.yaml:31-35',
          log: [log.warn('Liveness probe failed: context deadline exceeded'), log.warn('Killing: will be restarted (exit 143)')],
          fail: true,
          term: [
            cmd('kubectl describe pod orders-api-7d9c5b8f4-x2k4p'),
            t('    Last State:     Terminated'),
            t('      Reason:       Error'),
            t('      Exit Code:    143', 'danger'),
            t('    Restart Count:  7'),
            t('    Liveness:   http-get :8080/healthz timeout=1s period=10s #failure=3'),
            t('Events:'),
            t('  Warning  Unhealthy  Liveness probe failed: Get ".../healthz":', 'danger'),
            t('    context deadline exceeded', 'danger'),
            t('  Normal   Killing    Container api failed liveness probe,', 'kernel'),
            t('    will be restarted', 'kernel'),
          ],
        },
        {
          title: '/healthz chậm vì nó đi hỏi DB',
          note: (
            <>
              <p>
                Đo trực tiếp: lúc bình thường <code>/healthz</code> trả trong 4 ms, giờ cao điểm mất <b>1.6 giây</b>. Đọc code thì handler chạy{' '}
                <code>SELECT 1</code> qua pool 20 kết nối. Pool đang bận hết với request thật, probe phải xếp hàng chờ kết nối.
              </p>
              <p>
                Tức là probe đang đo "DB có rảnh không", không phải "tiến trình này còn sống không". Container hoàn toàn khoẻ vẫn bị giết.
              </p>
            </>
          ),
          code: 'triage.sh:19',
          log: [log.os('/healthz: 1.62s (bình thường 4ms), pool 20/20 busy')],
          term: [
            cmd('kubectl port-forward pod/orders-api-7d9c5b8f4-b6v1d 8080:8080 &'),
            cmd('curl -s -w " %{time_total}s\\n" localhost:8080/healthz'),
            t('{"status":"ok","db":"ok"} 1.620s', 'danger'),
            cmd('curl -s localhost:8080/metrics | grep db_pool'),
            t('db_pool_in_use 20', 'danger'),
            t('db_pool_max 20'),
            t('db_pool_wait_seconds_sum 1843.2'),
          ],
        },
        {
          title: 'Vòng xoáy: giết pod làm mọi thứ tệ hơn',
          note: (
            <>
              <p>
                Pod bị giết thì 1/3 dung lượng biến mất, tải dồn sang 2 pod kia, chúng chậm hơn, probe của chúng cũng quá hạn. Pod mới lên phải mở
                lại 20 kết nối DB và nạp lại cache, càng thêm tải cho DB. CPU sát limit 1000m nên còn bị throttle.
              </p>
              <p>
                Liveness probe phụ thuộc DB biến một sự cố chậm thành sự cố <b>sập dây chuyền</b> trên toàn bộ fleet.
              </p>
            </>
          ),
          code: 'triage.sh:22',
          log: [log.warn('3/3 pod restart trong 10 phút; CPU 980m/1000m')],
          term: [
            cmd('kubectl top pod -l app=orders-api'),
            t('NAME                         CPU(cores)   MEMORY(bytes)'),
            t('orders-api-7d9c5b8f4-x2k4p   985m         402Mi', 'danger'),
            t('orders-api-7d9c5b8f4-b6v1d   972m         415Mi', 'danger'),
            t('orders-api-7d9c5b8f4-m3k8s   310m         198Mi    # vừa restart'),
          ],
        },
        {
          title: 'Liveness chỉ hỏi: tiến trình còn chạy không',
          note: (
            <>
              <p>
                Tách hai endpoint: <code>/health/live</code> trả 200 nếu event loop / thread còn phản hồi, <b>không gọi phụ thuộc nào</b>.{' '}
                <code>/health/ready</code> kiểm DB, Redis: fail thì chỉ rút khỏi Service, không giết.
              </p>
              <p>
                Cẩn thận cả với readiness: nếu DB chết, mọi pod cùng not-ready, Service không còn endpoint và người dùng nhận 503 thay vì lỗi có
                ý nghĩa. Nhiều đội chỉ cho readiness kiểm thứ mà pod <b>tự</b> sửa được (đã nạp cache xong chưa).
              </p>
            </>
          ),
          code: 'deploy.yaml:28-32',
          log: [log.os('live: không phụ thuộc · ready: phụ thuộc thiết yếu')],
          term: [
            t('# liveness: rẻ, không phụ thuộc', 'kernel'),
            t('GET /health/live  → 200 {"status":"UP"}          0.3ms'),
            t('# readiness: có kiểm phụ thuộc', 'kernel'),
            t('GET /health/ready → 200 {"db":"UP","redis":"UP"}  4ms'),
          ],
        },
        {
          title: 'Ngưỡng hợp lý khi tải cao',
          note: (
            <>
              <p>
                <code>timeoutSeconds: 1</code> là mặc định, quá gắt cho app có GC pause hay CPU bị throttle. Đặt <code>timeoutSeconds: 3</code>,{' '}
                <code>failureThreshold: 5</code>: chỉ giết khi tiến trình treo thật khoảng 50 giây.
              </p>
              <p>
                Liveness tồn tại để cứu tiến trình <b>kẹt vĩnh viễn</b> (deadlock). Nếu app của bạn không có kiểu treo đó, bỏ hẳn liveness probe
                còn an toàn hơn đặt sai.
              </p>
            </>
          ),
          code: 'deploy.yaml:31-35',
          log: [log.ok('liveness: /health/live, timeout 3s, threshold 5')],
          term: [
            t('# trước', 'kernel'),
            t('livenessProbe: /healthz timeout=1s period=10s failure=3  → ~30s'),
            t('# sau', 'kernel'),
            t('livenessProbe: /health/live timeout=3s period=10s failure=5 → ~50s'),
          ],
        },
        {
          title: 'Kiểm chứng bằng load test',
          note: (
            <>
              <p>
                Chạy k6 ở staging với 2 lần tải đỉnh trong 15 phút. Kết quả: p99 tăng (DB chậm là thật) nhưng <b>RESTARTS = 0</b>, không còn
                sập dây chuyền.
              </p>
              <p>Thêm alert dựa trên số lần restart, để lần sau biết sớm hơn tỉ lệ lỗi.</p>
            </>
          ),
          code: 'triage.sh:6',
          log: [log.ok('k6 2× peak 15 phút: restarts 0')],
          term: [
            cmd('k6 run --vus 800 --duration 15m orders-peak.js'),
            t('http_req_duration p(99)=1.84s   http_req_failed 0.21%'),
            cmd('kubectl get pods -n staging -l app=orders-api'),
            t('orders-api-...-p2c7q   1/1   Running   0   20m', 'ok'),
            t('# alert', 'kernel'),
            t('increase(kube_pod_container_status_restarts_total[15m]) > 3'),
          ],
        },
      ];
    case 'selector':
      return [
        {
          title: 'get endpoints: Service không có pod nào',
          note: (
            <>
              <p>
                Pod 1/1 Ready (cổng 1–5 OK). Nhưng <code>ENDPOINTS &lt;none&gt;</code>: Service không chọn được pod nào. Ingress gửi tới Service
                rỗng nên trả 503. Cổng 6 hỏng.
              </p>
              <p>
                Log của ingress-nginx cũng nói đúng điều đó: <code>does not have any active Endpoint</code>. Câu này luôn có nghĩa là "selector
                lệch nhãn" hoặc "không pod nào Ready".
              </p>
            </>
          ),
          code: 'triage.sh:26',
          log: [log.warn('endpoints orders-api: <none>')],
          fail: true,
          term: [
            cmd('kubectl get endpoints orders-api'),
            t('NAME         ENDPOINTS   AGE'),
            t('orders-api   <none>      214d', 'danger'),
            cmd('kubectl logs -n ingress-nginx deploy/ingress-nginx-controller | tail -1'),
            t('W1204 14:07:12 controller.go:1214] Service "shop/orders-api"', 'danger'),
            t('  does not have any active Endpoint.', 'danger'),
          ],
        },
        {
          title: 'So selector của Service với nhãn của pod',
          note: (
            <>
              <p>
                Service chọn <code>app=orders-api,tier=backend</code>. Pod mới chỉ có <code>app=orders-api</code> và <code>version=2.3.0</code>:
                thiếu <code>tier</code>. Selector là phép AND, thiếu một nhãn là không khớp.
              </p>
              <p>
                Lý do: chart mới gom nhãn vào template helper <code>orders.labels</code> và làm rơi <code>tier</code>. Deployment vẫn chạy vì
                selector của Deployment chỉ dùng <code>app</code>.
              </p>
            </>
          ),
          code: 'deploy.yaml:11,41',
          log: [log.os('svc selector: app,tier · pod labels: app,version')],
          term: [
            cmd("kubectl get svc orders-api -o jsonpath='{.spec.selector}'"),
            t('{"app":"orders-api","tier":"backend"}', 'kernel'),
            cmd('kubectl get pods -l app=orders-api --show-labels'),
            t('NAME                         READY   LABELS'),
            t('orders-api-7d9c5b8f4-x2k4p   1/1     app=orders-api,pod-template-hash=7d9c5b8f4,'),
            t('                                     version=2.3.0', 'danger'),
          ],
        },
        {
          title: 'Thử selector y như Service làm',
          note: (
            <>
              <p>
                Cách kiểm nhanh nhất: dùng đúng selector của Service với <code>kubectl get pods -l</code>. Không ra pod nào nghĩa là Service cũng
                không thấy pod nào.
              </p>
            </>
          ),
          code: 'triage.sh:27-28',
          log: [log.os('-l app=orders-api,tier=backend → No resources found')],
          term: [
            cmd('kubectl get pods -l app=orders-api,tier=backend'),
            t('No resources found in shop namespace.', 'danger'),
          ],
        },
        {
          title: 'Có endpoints mà vẫn lỗi: kiểm targetPort',
          note: (
            <>
              <p>
                Biến thể khác: endpoints có IP nhưng cổng sai. Service <code>targetPort: 8080</code>, app lại listen 3000. Ingress nhận{' '}
                <code>connection refused</code>, trả 502. Xem cổng trong EndpointSlice và so với cổng app thật sự listen.
              </p>
            </>
          ),
          code: 'deploy.yaml:42',
          log: [log.os('EndpointSlice: port 8080 khớp containerPort')],
          term: [
            cmd('kubectl get endpointslices -l kubernetes.io/service-name=orders-api'),
            t('NAME               ADDRESSTYPE   PORTS   ENDPOINTS'),
            t('orders-api-6kq2z   IPv4          <unset> <unset>', 'danger'),
            t('# đúng ra: 8080  10.244.1.23,10.244.2.17,10.244.3.9', 'kernel'),
          ],
        },
        {
          title: 'Sửa nhãn pod, không sửa selector của Deployment',
          note: (
            <>
              <p>
                <code>spec.selector</code> của Deployment là <b>bất biến</b>: đổi nó thì API trả <code>field is immutable</code>, phải xoá và tạo
                lại Deployment. Nhãn trong <b>template</b> thì đổi được thoải mái.
              </p>
              <p>
                Nên thêm lại <code>tier: backend</code> vào template (Service không cần đổi). Trong lúc chờ, <code>helm rollback orders 41</code>{' '}
                đưa nhãn cũ về và traffic về ngay.
              </p>
            </>
          ),
          code: 'deploy.yaml:7-11',
          log: [log.warn('spec.selector: field is immutable')],
          term: [
            t('# sai cách:', 'kernel'),
            cmd('kubectl patch deploy orders-api -p \'{"spec":{"selector":...}}\''),
            t('The Deployment "orders-api" is invalid: spec.selector:', 'danger'),
            t('  Invalid value: ... field is immutable', 'danger'),
            t('# đúng: thêm nhãn vào template trong chart', 'kernel'),
            t('labels: { app: orders-api, tier: backend }', 'ok'),
          ],
        },
        {
          title: 'Gọi Service từ trong cluster để chắc chắn',
          note: (
            <>
              <p>
                Sau khi deploy lại, kiểm từ trong cluster (bỏ qua Ingress, DNS ngoài): một pod tạm gọi <code>http://orders-api.shop</code>. Nếu
                đây OK mà ngoài vẫn lỗi thì nhìn tiếp lên Ingress (bài <a href="#/lesson/k8s-ingress-hpa">Ingress & HPA</a>).
              </p>
            </>
          ),
          code: 'triage.sh:26',
          log: [log.ok('endpoints: 3 IP, curl 200')],
          term: [
            cmd('kubectl get endpoints orders-api'),
            t('orders-api   10.244.1.23:8080,10.244.2.17:8080,10.244.3.9:8080', 'ok'),
            cmd('kubectl run tmp --rm -it --image=curlimages/curl -- \\'),
            t('    curl -s -o /dev/null -w "%{http_code}\\n" http://orders-api.shop/health/ready'),
            t('200', 'ok'),
          ],
        },
      ];
  }
}

const VERDICT: Record<Fault, { cause: string; fix: string; code: string; term: TLine[] }> = {
  pending: {
    cause: 'requests.memory 8Gi lớn hơn allocatable của mọi node (7.1Gi). Gõ nhầm 800Mi thành 8Gi.',
    fix: 'requests 512Mi (p95 dùng 360Mi), limit 1Gi.',
    code: 'deploy.yaml:21-23',
    term: [cmd('kubectl set resources deploy/orders-api -c api \\'), t('    --requests=cpu=250m,memory=512Mi --limits=memory=1Gi')],
  },
  image: {
    cause: 'Manifest dùng tag v2.3.0, CI đẩy tag 2.3.0 (metadata-action bỏ chữ v).',
    fix: 'Dùng digest CI vừa đẩy; kiểm tag tồn tại trước khi deploy.',
    code: 'deploy.yaml:16',
    term: [cmd('kubectl set image deploy/orders-api api=ghcr.io/shop/orders-api:2.3.0')],
  },
  crash: {
    cause: 'v2.3.0 đọc DATABASE_URL; Deployment vẫn truyền DB_URL. App thoát exit 1.',
    fix: 'Thêm env DATABASE_URL từ secret orders-db; kiểm env trong CI.',
    code: 'deploy.yaml:17-20',
    term: [cmd('kubectl apply -f deploy.yaml   # thêm DATABASE_URL')],
  },
  oom: {
    cause: 'Cache danh mục mới cần ~780Mi, limit vẫn 512Mi. Kernel giết, exit 137.',
    fix: 'limit 1Gi, requests 768Mi, heap cap 768MB; hoặc chuyển cache ra Redis.',
    code: 'deploy.yaml:21-23',
    term: [cmd('kubectl set resources deploy/orders-api -c api \\'), t('    --requests=memory=768Mi --limits=memory=1Gi')],
  },
  ready: {
    cause: 'Readiness gọi /healthz; v2.3.0 chuyển sang /health/ready nên trả 404.',
    fix: 'Sửa path probe; thêm startupProbe cho app khởi động chậm.',
    code: 'deploy.yaml:28-30',
    term: [cmd('kubectl apply -f deploy.yaml   # readiness /health/ready')],
  },
  liveness: {
    cause: 'Liveness gọi DB với timeout 1s; giờ cao điểm pool đầy, probe chậm, kubelet giết pod.',
    fix: 'Liveness /health/live không phụ thuộc, timeout 3s, threshold 5.',
    code: 'deploy.yaml:31-35',
    term: [cmd('kubectl apply -f deploy.yaml   # liveness /health/live')],
  },
  selector: {
    cause: 'Chart mới làm rơi nhãn tier=backend; Service chọn app+tier nên không có endpoint.',
    fix: 'Thêm lại tier: backend vào template pod; test selector trong CI.',
    code: 'deploy.yaml:11',
    term: [cmd('helm upgrade orders ./chart -n shop   # labels có tier')],
  },
};

/* ---------------- Build ---------------- */

function build(inputs: Record<string, unknown>) {
  const f = (String(inputs.fault ?? 'crash') as Fault) in ROW ? (String(inputs.fault ?? 'crash') as Fault) : 'crash';
  const bad = BAD[f];
  const r = recorder<S>({
    gates: GATES.map(() => ({ st: 'idle', txt: 'chưa xét' })),
    term: [],
    tree: -1,
    verdict: null,
    hl: [],
  });
  const s = r.state;
  const impacted = f === 'liveness' || f === 'selector';

  const o = opening(f);
  r.step({ title: o.title, note: o.note, code: o.code, log: o.log }, () => {
    s.term = o.term;
  });

  r.step(
    {
      title: 'Sáu cổng một pod phải đi qua',
      note: (
        <>
          <p>Mọi pod đi qua cùng một chuỗi. Lỗi nằm ở cổng nào thì triệu chứng và lệnh cần dùng ở cổng đó:</p>
          <ol>
            <li>
              <b>Lập lịch</b>: scheduler chọn node đủ <code>requests</code>, khớp taint/affinity, có volume.
            </li>
            <li>
              <b>Kéo image</b>: kubelet trên node kéo image từ registry.
            </li>
            <li>
              <b>Khởi động</b>: container chạy và không thoát.
            </li>
            <li>
              <b>Ready</b>: readiness probe thành công thì pod mới nhận traffic.
            </li>
            <li>
              <b>Sống ổn</b>: liveness probe không giết nó.
            </li>
            <li>
              <b>Endpoints</b>: Service chọn được pod qua nhãn.
            </li>
          </ol>
        </>
      ),
      code: 'triage.sh:5-6',
      log: log.os('vòng đời pod: schedule → pull → start → ready → live → endpoints'),
    },
    () => {
      s.hl = ['gates'];
    },
  );

  const rowName = f === 'liveness' || f === 'selector' ? 'orders-api-7d9c5b8f4-*' : NEW;
  r.step(
    {
      title: 'kubectl get pods: cột STATUS chỉ ra cổng',
      note: (
        <>
          <p>
            Bốn cột đáng đọc: <b>READY</b> (container sẵn sàng / tổng), <b>STATUS</b> (pha hoặc lý do chờ), <b>RESTARTS</b> (bao nhiêu lần bị
            khởi động lại, kèm lần gần nhất), <b>AGE</b>.
          </p>
          <p>
            {f === 'pending' && <>Pending: chưa có node. Hỏng ngay cổng 1.</>}
            {f === 'image' && <>ImagePullBackOff: đã có node, không kéo được image. Hỏng ở cổng 2.</>}
            {f === 'crash' && <>CrashLoopBackOff với RESTARTS tăng dần: container chạy rồi chết. Nghi cổng 3.</>}
            {f === 'oom' && <>OOMKilled hiện thoáng qua giữa các lần CrashLoopBackOff: container bị giết vì bộ nhớ. Nghi cổng 3.</>}
            {f === 'ready' && <>Running nhưng READY 0/1, RESTARTS 0: container sống mà chưa nhận traffic. Nghi cổng 4.</>}
            {f === 'liveness' && <>Running 1/1 nhưng RESTARTS 6–8 trong vài giờ: container bị giết rồi khởi động lại. Nghi cổng 5.</>}
            {f === 'selector' && <>Cả 3 pod 1/1 Running, RESTARTS 0. Pod khoẻ: nghi cổng 6, đường từ Service tới pod.</>}
          </p>
          {!impacted && <p className="muted">3 pod v2.2 cũ vẫn Running: rollout giữ chúng vì pod mới chưa Ready.</p>}
        </>
      ),
      code: 'triage.sh:6',
      log: log.app(`$ kubectl get pods -l app=orders-api → ${rowName}`),
    },
    () => {
      s.term = [cmd('kubectl get pods -l app=orders-api'), ...getPods(f)];
      s.tree = ROW[f];
      s.gates = GATES.map((_, i) => (i < bad ? { st: 'ok', txt: 'OK' } : i === bad ? { st: 'warn', txt: 'nghi ngờ' } : { st: 'idle', txt: 'chưa tới' }));
      s.hl = ['tree', `g${bad}`];
    },
  );

  r.step(
    {
      title: 'get events: dòng thời gian của cả namespace',
      note: (
        <>
          <p>
            <code>kubectl get events --sort-by=.lastTimestamp</code> cho thấy mọi chuyện đã xảy ra theo thứ tự: scheduler, kubelet, probe, autoscaler
            đều ghi vào đây. Events chỉ được giữ <b>1 giờ</b> (mặc định), nên đọc sớm hoặc đẩy chúng về hệ thống log.
          </p>
          <p>Ta đã có hướng. Giờ đi sâu vào pod cụ thể bằng lệnh của đúng cổng.</p>
        </>
      ),
      code: 'triage.sh:10',
      log: log.os('events: giữ 1 giờ'),
    },
    () => {
      s.term = events(f);
      s.hl = ['term'];
    },
  );

  r.step(
    {
      title: impacted ? 'Người dùng đang bị ảnh hưởng: giảm thiệt hại trước' : 'Có cần rollback ngay không?',
      note: impacted ? (
        <>
          <p>
            Người dùng đang nhận lỗi. Việc đầu tiên là <b>cầm máu</b>, sau mới tìm nguyên nhân.{' '}
            {f === 'selector' ? (
              <>
                <code>helm rollback orders 41</code> đưa nhãn cũ về, traffic phục hồi trong vài giây.
              </>
            ) : (
              <>
                Không có bản deploy mới để quay lui; cách nhanh nhất là tăng tạm <code>timeoutSeconds</code> của liveness bằng{' '}
                <code>kubectl patch</code> và scale thêm pod để giảm tải mỗi pod.
              </>
            )}
          </p>
          <p>Ghi lại mọi lệnh đã chạy và thời điểm vào kênh sự cố: sẽ cần khi viết postmortem.</p>
        </>
      ) : (
        <>
          <p>
            Không cần vội. Nhờ <code>maxUnavailable: 0</code>, ba pod cũ vẫn phục vụ đủ; người dùng không thấy gì. Nhưng pipeline đang kẹt, các
            đội khác không deploy được service này.
          </p>
          <p>
            Nếu không tìm ra nguyên nhân trong 10–15 phút, <code>kubectl rollout undo</code> để trả Deployment về bản cũ rồi điều tra ở staging.
          </p>
        </>
      ),
      code: impacted ? 'triage.sh:32' : 'triage.sh:31-32',
      log: impacted ? log.warn('mitigate trước, điều tra sau') : log.os('3/3 pod cũ vẫn phục vụ: không khẩn cấp'),
    },
    () => {
      s.term = impacted
        ? f === 'selector'
          ? [cmd('helm rollback orders 41 -n shop'), t('Rollback was a success! Happy Helming!', 'ok'), cmd('curl -s -o /dev/null -w "%{http_code}\\n" https://shop.vn/api/orders'), t('200', 'ok')]
          : [
              cmd('kubectl patch deploy orders-api --type=json -p \\'),
              t('  \'[{"op":"replace","path":"/spec/template/spec/containers/0/'),
              t('  livenessProbe/timeoutSeconds","value":5}]\''),
              cmd('kubectl scale deploy orders-api --replicas=6'),
              t('deployment.apps/orders-api scaled', 'ok'),
            ]
        : [
            cmd('kubectl get deploy orders-api'),
            t('NAME         READY   UP-TO-DATE   AVAILABLE   AGE'),
            t('orders-api   3/3     1            3           214d', 'ok'),
            t('# 3 pod cũ vẫn Available; 1 pod mới chưa xong', 'kernel'),
          ];
      s.hl = ['term'];
    },
  );

  for (const sp of specific(f)) {
    r.step({ title: sp.title, note: sp.note, code: sp.code, log: sp.log }, () => {
      s.term = sp.term;
      if (sp.fail) s.gates[bad] = { st: 'fail', txt: BADTXT[f] };
      s.hl = sp.fail ? [`g${bad}`, 'term'] : ['term'];
    });
  }

  const v = VERDICT[f];
  r.step(
    {
      title: 'Kết luận nguyên nhân gốc',
      note: (
        <>
          <p>
            <b>Nguyên nhân:</b> {v.cause}
          </p>
          <p>
            <b>Sửa:</b> {v.fix}
          </p>
          <p className="muted">Viết kết luận một câu có số liệu: người khác đọc lại sau 3 tháng vẫn hiểu.</p>
        </>
      ),
      code: v.code,
      log: log.ok(`root cause: ${BADTXT[f]}`),
    },
    () => {
      s.verdict = { cause: v.cause, fix: v.fix, done: false };
      s.term = v.term;
      s.hl = ['verdict'];
    },
  );

  r.step(
    {
      title: 'Áp bản sửa, theo dõi rollout tới cuối',
      note: (
        <>
          <p>
            Sau khi sửa, đừng dừng ở "apply thành công". Chờ <code>rollout status</code> báo xong, kiểm endpoints, và nhìn dashboard tỉ lệ lỗi
            thêm 10 phút. Sáu cổng đều xanh mới tính là xong.
          </p>
        </>
      ),
      code: 'triage.sh:31',
      log: [log.ok('deployment "orders-api" successfully rolled out'), log.ok('endpoints: 3 pod Ready')],
    },
    () => {
      s.gates = GATES.map(() => ({ st: 'ok', txt: 'OK' }));
      s.verdict = { cause: v.cause, fix: v.fix, done: true };
      s.term = [
        cmd('kubectl rollout status deploy/orders-api'),
        t('Waiting for deployment "orders-api" rollout to finish:'),
        t('  2 of 3 updated replicas are available...'),
        t('deployment "orders-api" successfully rolled out', 'ok'),
        cmd('kubectl get pods -l app=orders-api'),
        t(HEAD),
        t(row('orders-api-8a1e6f2c3-k5d7w', '1/1', 'Running', '0', '2m'), 'ok'),
        t(row('orders-api-8a1e6f2c3-p9r2x', '1/1', 'Running', '0', '90s'), 'ok'),
        t(row('orders-api-8a1e6f2c3-z3m6v', '1/1', 'Running', '0', '60s'), 'ok'),
      ];
      s.hl = ['gates'];
    },
  );

  r.step(
    {
      title: 'Chặn lỗi này từ CI, không đợi tới production',
      note: (
        <>
          <ul>
            <li>
              <b>Kiểm manifest</b>: <code>kubeconform</code> bắt sai schema; policy (Kyverno, Conftest) bắt thiếu probe, requests quá lớn, image
              không ghim digest.
            </li>
            <li>
              <b>Deploy staging trước</b> với cùng manifest; <code>rollout status --timeout</code> fail thì dừng pipeline và tự{' '}
              <code>rollout undo</code>.
            </li>
            <li>
              <b>Alert</b> (kube-prometheus-stack có sẵn): <code>KubePodCrashLooping</code>, <code>KubePodNotReady</code>,{' '}
              <code>KubeDeploymentRolloutStuck</code>.
            </li>
          </ul>
        </>
      ),
      code: 'triage.sh:3',
      log: log.os('CI: kubeconform + kyverno test + staging rollout'),
    },
    () => {
      s.term = [
        cmd('kubeconform -strict -summary k8s/'),
        t('Summary: 6 resources found in 2 files - Valid: 6, Invalid: 0', 'ok'),
        cmd('kyverno apply policies/ --resource k8s/deploy.yaml'),
        t('pass: 7, fail: 0, warn: 0, error: 0, skip: 0', 'ok'),
        cmd('kubectl -n staging rollout status deploy/orders-api --timeout=180s'),
        t('deployment "orders-api" successfully rolled out', 'ok'),
      ];
      s.hl = ['term'];
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Quy trình không đổi theo ca: <code>get pods</code> → xác định cổng → <code>describe</code> (Events, Last State) → lệnh của cổng đó
            (<code>logs -p</code>, <code>top</code>, <code>port-forward</code>, <code>get endpoints</code>) → kết luận có số liệu → sửa và theo dõi
            tới cuối.
          </p>
          <p>Đổi <b>Lỗi gốc</b> trong Thử nghiệm để đi qua 6 ca còn lại: mỗi ca hỏng ở một cổng khác nhau.</p>
        </>
      ),
      code: 'triage.sh:1-32',
      log: log.ok('get pods → describe → logs -p / top / endpoints → fix → verify'),
    },
    () => {
      s.hl = ['gates', 'tree', 'verdict'];
    },
  );

  return r.frames;
}

/* ---------------- Hình vẽ ---------------- */

const GX = (i: number) => 16 + i * 156;
const GTONE: Record<GateSt, Tone> = { idle: 'muted', ok: 'ok', warn: 'kernel', fail: 'danger' };

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const h = (k: string) => s.hl.includes(k);
  return (
    <Stage label="Gỡ lỗi pod Kubernetes theo sáu cổng">
      {GATES.slice(0, 5).map((_, i) => (
        <Wire key={`w${i}`} from={[GX(i) + 146, 49]} to={[GX(i + 1), 49]} tone="muted" arrow="end" />
      ))}
      {GATES.map((g, i) => {
        const st = s.gates[i];
        const tone = GTONE[st.st];
        return (
          <g key={`g${i}`}>
            <Box
              x={GX(i)}
              y={12}
              w={146}
              h={76}
              title={g.title}
              sub={g.sub}
              tone={st.st === 'idle' ? 'muted' : tone}
              active={h(`g${i}`) || h('gates')}
              dim={st.st === 'idle' && !h('gates')}
            />
            <Pill x={GX(i) + 10} y={60} text={st.txt} tone={tone} solid={st.st === 'fail' || st.st === 'ok'} />
          </g>
        );
      })}

      {/* Terminal */}
      <Box x={16} y={100} w={604} h={428} title="terminal" sub="kubectl · namespace shop" tone="app" active={h('term')} />
      <Html x={26} y={146} w={584} h={374}>
        <div
          style={{
            height: '100%',
            fontFamily: 'var(--mono)',
            fontSize: 11,
            lineHeight: '15.5px',
            whiteSpace: 'pre-wrap',
            overflowWrap: 'anywhere',
            background: 'var(--panel-2)',
            border: '1px solid var(--line-2)',
            borderRadius: 8,
            padding: '6px 8px',
          }}
        >
          {s.term.length === 0 && <span style={{ color: 'var(--muted)' }}>(chưa chạy lệnh nào)</span>}
          {s.term.map(([txt, tone], i) => (
            <div key={i} style={{ color: tone ? `var(--c-${tone})` : undefined, fontWeight: tone === 'app' ? 600 : undefined, minHeight: 15 }}>
              {txt}
            </div>
          ))}
        </div>
      </Html>

      {/* Cây quyết định */}
      <Box x={632} y={100} w={312} h={252} title="Cây quyết định" sub="dấu hiệu → xem gì tiếp" tone="kernel" active={h('tree')} />
      <Html x={642} y={146} w={292} h={200}>
        <MiniTable tone="kernel" head={['dấu hiệu', 'xem tiếp']} rows={TREE.map(([a, b]) => [a, b])} highlight={s.tree >= 0 ? [s.tree] : []} />
      </Html>

      {/* Kết luận */}
      <Box
        x={632}
        y={364}
        w={312}
        h={164}
        title={s.verdict?.done ? 'Đã sửa, 6/6 cổng xanh' : 'Kết luận'}
        sub={s.verdict ? 'nguyên nhân gốc và cách sửa' : 'chưa đủ bằng chứng'}
        tone={s.verdict ? (s.verdict.done ? 'ok' : 'danger') : 'muted'}
        active={h('verdict')}
        dashed={!s.verdict}
      />
      {s.verdict && (
        <Html x={642} y={408} w={292} h={114}>
          <div style={{ fontSize: 13.5, lineHeight: 1.3 }}>
            <div>
              <b>Gốc:</b> {s.verdict.cause}
            </div>
            <div style={{ marginTop: 4 }}>
              <b>Sửa:</b> {s.verdict.fix}
            </div>
          </div>
        </Html>
      )}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain(): ReactNode {
  return (
    <>
      <h2>Vì sao cần một quy trình cố định</h2>
      <p>
        Lúc pod không lên, phản xạ tự nhiên là đoán ("chắc lại thiếu RAM") rồi sửa thử. Đoán sai thì mất thêm một vòng deploy 5–10 phút, và
        dễ sửa nhầm chỗ. Kubernetes đã ghi lại gần như mọi lý do: trạng thái pod, Events, Last State, log lần chạy trước. Chỉ cần biết đọc
        theo thứ tự.
      </p>

      <h2>Cách hoạt động: sáu cổng và lệnh tương ứng</h2>
      <table>
        <thead>
          <tr>
            <th>Cổng</th>
            <th>Triệu chứng</th>
            <th>Lệnh</th>
            <th>Nguyên nhân hay gặp</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Lập lịch</td>
            <td>Pending, Node &lt;none&gt;</td>
            <td>
              <code>describe pod</code> → Events
            </td>
            <td>requests quá lớn, taint, nodeSelector, PVC chưa bind</td>
          </tr>
          <tr>
            <td>Kéo image</td>
            <td>ErrImagePull, ImagePullBackOff</td>
            <td>
              <code>describe pod</code>, <code>crane ls</code>
            </td>
            <td>sai tag, thiếu imagePullSecrets, rate limit 429</td>
          </tr>
          <tr>
            <td>Khởi động</td>
            <td>CrashLoopBackOff, CreateContainerConfigError</td>
            <td>
              <code>logs --previous</code>, Last State
            </td>
            <td>thiếu env/secret, exit 1; OOMKilled 137; sai command 127</td>
          </tr>
          <tr>
            <td>Ready</td>
            <td>Running 0/1</td>
            <td>Events Unhealthy, <code>port-forward</code></td>
            <td>sai path/port, app chậm, thiếu startupProbe</td>
          </tr>
          <tr>
            <td>Sống ổn</td>
            <td>RESTARTS tăng, exit 143</td>
            <td>Events Killing, đo thời gian probe</td>
            <td>liveness gọi DB, timeout 1s, CPU throttle</td>
          </tr>
          <tr>
            <td>Endpoints</td>
            <td>Pod khoẻ, Ingress 503</td>
            <td>
              <code>get endpoints</code>, <code>--show-labels</code>
            </td>
            <td>selector lệch nhãn, sai targetPort</td>
          </tr>
        </tbody>
      </table>

      <h2>Exit code</h2>
      <ul>
        <li>
          <b>0</b>: thoát bình thường (với Deployment vẫn bị khởi động lại, vì <code>restartPolicy: Always</code>).
        </li>
        <li>
          <b>1, 2…</b>: app tự báo lỗi. Đọc <code>logs --previous</code>.
        </li>
        <li>
          <b>126, 127</b>: không chạy được / không tìm thấy lệnh trong image.
        </li>
        <li>
          <b>137</b> = 128 + SIGKILL: OOMKilled (Reason ghi rõ) hoặc không tắt kịp sau SIGTERM.
        </li>
        <li>
          <b>143</b> = 128 + SIGTERM: được yêu cầu tắt và đã tắt (liveness fail, rollout, scale down).
        </li>
      </ul>

      <h2>Lỗi hay gặp / hiểu nhầm</h2>
      <ul>
        <li>
          Chỉ đọc <code>kubectl logs</code> mà quên <code>--previous</code>: thấy log trống của lần chạy mới, kết luận "app không log gì".
        </li>
        <li>Nghĩ scheduler nhìn mức dùng thật. Nó cộng <code>requests</code>; node có thể đang rảnh mà pod vẫn Pending.</li>
        <li>Đưa kiểm tra DB vào liveness probe. Phụ thuộc bên ngoài chậm sẽ làm kubelet giết hàng loạt pod khoẻ.</li>
        <li>
          Không có <code>startupProbe</code> cho app khởi động lâu, rồi tăng <code>initialDelaySeconds</code> của liveness lên 120s: lúc app treo
          thật cũng phải chờ 2 phút mới bị phát hiện.
        </li>
        <li>
          Đọc <code>get events</code> sau 1 giờ: events đã bị xoá. Đẩy events về Loki/Elasticsearch (kubernetes-event-exporter).
        </li>
        <li>
          Đổi <code>spec.selector</code> của Deployment: bất biến. Đổi nhãn trong template, hoặc đổi selector của Service.
        </li>
        <li>OOMKilled không nằm trong Events. Xem <code>Last State</code> hoặc metric <code>kube_pod_container_status_last_terminated_reason</code>.</li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <pre>
        <code>{`# Toàn cảnh các pod không khoẻ trong cluster
kubectl get pods -A --field-selector=status.phase!=Running
kubectl get pods -A | grep -vE "Running|Completed"

# Lý do container chết gần nhất của mọi pod
kubectl get pods -o custom-columns=NAME:.metadata.name,\\
REASON:.status.containerStatuses[0].lastState.terminated.reason,\\
EXIT:.status.containerStatuses[0].lastState.terminated.exitCode

# Pod chỉ còn image distroless: gắn container debug vào cùng namespace tiến trình
kubectl debug -it <pod> --image=busybox:1.36 --target=api

# Xem nhanh requests/limits so với mức dùng
kubectl top pod --containers
kubectl describe node <node> | grep -A8 "Allocated resources"`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/k8s-architecture">Kiến trúc Kubernetes</a> (scheduler, kubelet),{' '}
        <a href="#/lesson/k8s-deployment">Deployment & rolling update</a>, <a href="#/lesson/k8s-config-helm">ConfigMap, Secret, Helm</a>,{' '}
        <a href="#/lesson/k8s-ingress-hpa">Ingress, probe & HPA</a>, <a href="#/lesson/oom-incident">Sự cố OOM</a>,{' '}
        <a href="#/lesson/graceful-shutdown">Graceful shutdown</a> (SIGTERM, 143), <a href="#/lesson/docker-image">Docker image</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'k8s-troubleshooting',
  section: 'infra',
  order: 760.8,
  level: 'Middle',
  title: 'Gỡ lỗi pod trên Kubernetes',
  short: 'CrashLoopBackOff, Pending, OOMKilled',
  summary:
    'Pod không chạy: đọc trạng thái và events để phân biệt ImagePullBackOff, CrashLoopBackOff, Pending vì thiếu tài nguyên, probe sai và OOMKilled, kèm lệnh kubectl cho từng ca.',
  code: [
    { name: 'triage.sh', lang: 'shell', source: TRIAGE, caption: 'Trình tự lệnh gỡ lỗi' },
    { name: 'deploy.yaml', lang: 'yaml', source: DEPLOY_YAML, caption: 'Deployment + Service (bản đã sửa)' },
  ],
  inputs: [
    {
      key: 'fault',
      label: 'Lỗi gốc',
      type: 'select',
      options: [
        { value: 'pending', label: 'Pending: requests quá lớn' },
        { value: 'image', label: 'ImagePullBackOff: sai tag' },
        { value: 'crash', label: 'CrashLoopBackOff: thiếu env (exit 1)' },
        { value: 'oom', label: 'OOMKilled (exit 137)' },
        { value: 'ready', label: 'Running 0/1: readiness sai path' },
        { value: 'liveness', label: 'Liveness gọi DB, restart khi tải cao' },
        { value: 'selector', label: 'Service không có endpoints' },
      ],
      hint: 'Mỗi ca hỏng ở một cổng khác nhau',
    },
  ],
  defaults: { fault: 'crash' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'ok', label: 'Cổng đã qua' },
    { tone: 'kernel', label: 'Nghi ngờ / gợi ý' },
    { tone: 'danger', label: 'Cổng hỏng, dòng lỗi' },
    { tone: 'app', label: 'Lệnh đã gõ' },
    { tone: 'muted', label: 'Chưa xét' },
  ],
};

export default lesson;
