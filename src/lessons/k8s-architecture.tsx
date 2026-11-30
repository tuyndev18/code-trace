import type { ReactNode } from 'react';
import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage, Wire, textWidth, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Scenario = 'create' | 'nodefail' | 'barepod';
type Phase = 'Pending' | 'ContainerCreating' | 'Running' | 'Terminating';
type Where = 'kubectl' | 'api' | 'etcd' | 'ctrl' | 'sched' | 'reg' | 'n0' | 'n1' | 'n2' | 'n3';

interface NodeS {
  name: string;
  ip: string;
  alloc: number;
  base: number;
  taint: string;
  /** Thực tế: máy còn chạy không. */
  alive: boolean;
  /** Theo API server (trạng thái đã ghi vào etcd). */
  status: 'Ready' | 'NotReady';
  cached: boolean;
  mark: null | { text: string; tone: Tone };
}
interface PodS {
  short: string;
  name: string;
  node: string | null;
  /** Thực tế trên node. */
  phase: Phase;
  /** Đã báo về API server (cái etcd đang lưu). */
  rep: Phase;
  ready: boolean;
  ip: string;
}
interface S {
  nodes: NodeS[];
  pods: PodS[];
  deploy: boolean;
  rs: null | { want: number; have: number };
  etcdHl: string;
  gate: number;
  pkt: null | { key: string; at: Where; layers: PacketLayer[]; caption?: string };
  hl: string[];
  ctrl: [string, string];
  sched: [string, string];
  term: string[];
  clock: string;
}

const NODE_DEFS = [
  { name: 'node-1', ip: '10.0.1.11', alloc: 2000, base: 1700, taint: '' },
  { name: 'node-2', ip: '10.0.1.12', alloc: 4000, base: 1200, taint: '' },
  { name: 'node-3', ip: '10.0.1.13', alloc: 4000, base: 2600, taint: '' },
  { name: 'node-4', ip: '10.0.1.14', alloc: 4000, base: 600, taint: 'gpu=true:NoSchedule' },
];
const REQ = 500;
const RS = 'api-7d9f8';
const SHORTS = ['x2k4p', 'q9m7z', 'h5t8w', 'b3n6r'];

const DEPLOY_YAML = `# deploy.yaml: "trạng thái mong muốn" gửi cho cluster
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
  namespace: default
spec:
  replicas: 2                  # luôn muốn có 2 pod
  selector:
    matchLabels: { app: api }
  template:                    # khuôn để đúc ra pod
    metadata:
      labels: { app: api }
    spec:
      containers:
        - name: api
          image: ghcr.io/shop/api:1.4.2
          ports: [{ containerPort: 8080 }]
          resources:
            requests: { cpu: 500m, memory: 256Mi }   # scheduler dựa vào đây
            limits: { memory: 512Mi }
          readinessProbe:
            httpGet: { path: /healthz, port: 8080 }
`;

const KUBECTL = `$ kubectl apply -f deploy.yaml
deployment.apps/api created

# API server có cho phép không? (RBAC)
$ kubectl auth can-i create deployments -n default
yes

$ kubectl get pods -o wide
NAME              READY  STATUS             NODE
api-7d9f8-x2k4p   0/1    ContainerCreating  node-2
api-7d9f8-q9m7z   1/1    Running            node-3

$ kubectl describe pod api-7d9f8-x2k4p     # phần Events
Scheduled  default-scheduler  assigned default/api-7d9f8-x2k4p to node-2
Pulling    kubelet  Pulling image "ghcr.io/shop/api:1.4.2"
Pulled     kubelet  Successfully pulled image in 3.2s
Created    kubelet  Created container api
Started    kubelet  Started container api

$ kubectl get nodes
NAME     STATUS     ROLES    AGE
node-2   NotReady   <none>   41d

$ kubectl run api --image=ghcr.io/shop/api:1.4.2   # pod "trần"
pod/api created
`;

const RECONCILE = `// reconcile.go: giả mã các vòng điều khiển (Kubernetes viết bằng Go, client-go)
// ReplicaSet controller (Deployment controller cũng y hệt kiểu này)
informer.OnChange("replicasets", "pods", func(obj Object) { queue.Add(ownerOf(obj)) })

for {
	rs := queue.Get()                                   // có gì vừa đổi
	want := rs.Spec.Replicas                            // mong muốn
	have := count(listPods(rs.Spec.Selector),
		func(p Pod) bool { return p.DeletionTimestamp == nil }) // thực tế
	if have < want { createPods(rs.Spec.Template, want-have) }
	if have > want { deletePods(pickVictims(have - want)) }
	updateStatus(rs, Status{Replicas: have})
}

// kube-scheduler: chỉ làm đúng một việc là điền spec.nodeName
informer.OnAdd("pods", Where{NodeName: ""}, func(pod Pod) { schedQueue.Add(pod) })
func schedule(pod Pod) {
	ok := filterNodes(nodes, pod, filterPlugins)                 // lọc
	if len(ok) == 0 { markUnschedulable(pod); return }           // Pending
	best := maxBy(ok, func(n Node) int { return score(pod, n) }) // chấm điểm
	api.Post("/pods/"+pod.Name+"/binding", Binding{Target: best.Name}) // bind
}

// kubelet trên mỗi node
informer.OnChange("pods", Where{NodeName: myNode}, func(pod Pod) { syncPod(pod) })
func syncPod(pod Pod) {
	cri.PullImage(pod.Image)                   // nếu node chưa có image
	sb := cri.RunPodSandbox(pod)               // pause + netns + IP (CNI)
	c := cri.CreateContainer(sb, pod.Containers[0])
	cri.StartContainer(c)
	api.Patch("/pods/"+pod.Name+"/status", Status{Phase: "Running"})
}
go every(10*time.Second, func() { api.RenewLease(myNode) }) // nhịp tim của node
`;

const SCEN_NAME: Record<Scenario, string> = {
  create: 'tạo Deployment',
  nodefail: 'Deployment + node chết',
  barepod: 'pod "trần" + node chết',
};

function build(inputs: Record<string, unknown>) {
  const scRaw = String(inputs.scenario ?? 'create');
  const sc: Scenario = scRaw in SCEN_NAME ? (scRaw as Scenario) : 'create';
  const nNodes = Math.max(2, Math.min(4, Number(inputs.nodes ?? 3) || 3));
  const ctrl = sc !== 'barepod';

  const r = recorder<S>({
    nodes: NODE_DEFS.slice(0, nNodes).map((d) => ({ ...d, alive: true, status: 'Ready', cached: false, mark: null })),
    pods: [],
    deploy: false,
    rs: null,
    etcdHl: '',
    gate: 0,
    pkt: null,
    hl: [],
    ctrl: ['đang watch: deployments, rs, nodes', ''],
    sched: ['hàng đợi: (trống)', ''],
    term: [],
    clock: '',
  });
  const s = r.state;

  /* ---------- tiện ích ---------- */
  const nodeIdx = (name: string) => s.nodes.findIndex((n) => n.name === name);
  const nodeAt = (name: string) => `n${nodeIdx(name)}` as Where;
  const podsOn = (name: string) => s.pods.filter((p) => p.node === name);
  const used = (n: NodeS) => n.base + REQ * podsOn(n.name).length;
  const go = (at: Where, key: string, layers: PacketLayer[], caption?: string) => {
    s.pkt = { key, at, layers, caption };
  };
  const fullName = (short: string) => (ctrl ? `${RS}-${short}` : 'api');
  const podKey = (p: PodS) => `pod/${p.short}`;
  const queueText = () => {
    const q = s.pods.filter((p) => p.node === null && p.phase !== 'Terminating').map((p) => p.short);
    return `hàng đợi: ${q.length ? q.join(', ') : '(trống)'}`;
  };
  const rsCount = () => {
    if (!s.rs) return;
    s.rs.have = s.pods.filter((p) => p.rep !== 'Terminating').length;
    s.ctrl[1] = `RS ${RS}: muốn ${s.rs.want} · có ${s.rs.have}`;
  };
  const getPods = () => {
    const rows = s.pods.map((p) => {
      const st = p.rep === 'ContainerCreating' ? 'ContainerCreating' : p.rep;
      return `${p.name.padEnd(17)}${(p.ready ? '1/1' : '0/1').padEnd(7)}${st.padEnd(19)}${p.node ?? '<none>'}`;
    });
    const head = `${'NAME'.padEnd(17)}${'READY'.padEnd(7)}${'STATUS'.padEnd(19)}NODE`;
    return (rows.length >= 3 ? [head, ...rows] : ['$ kubectl get pods -o wide', head, ...rows]).slice(0, 4);
  };

  interface Verdict {
    n: NodeS;
    ok: boolean;
    why: string;
    res: number;
    spread: number;
    total: number;
  }
  const evaluate = (): Verdict[] =>
    s.nodes.map((n) => {
      const base = { n, ok: false, res: 0, spread: 0, total: 0 };
      if (n.status === 'NotReady') return { ...base, why: 'taint unreachable' };
      if (n.taint) return { ...base, why: 'taint gpu' };
      const free = n.alloc - used(n);
      if (free < REQ) return { ...base, why: 'thiếu CPU' };
      const res = Math.round(((free - REQ) / n.alloc) * 100);
      const same = podsOn(n.name).filter((p) => p.phase !== 'Terminating').length;
      const spread = same === 0 ? 100 : same === 1 ? 50 : 0;
      return { ...base, ok: true, why: '', res, spread, total: Math.round((res + spread) / 2) };
    });

  const clearMarks = () => s.nodes.forEach((n) => (n.mark = null));

  /* ---------- 0. Tổng quan ---------- */
  r.step(
    {
      title: 'Một cluster: control plane và các worker node',
      note: (
        <>
          <p>
            Kubernetes chia làm hai nửa. Nửa trên là <b>control plane</b>: <code>kube-apiserver</code> (cửa ngõ duy nhất),{' '}
            <code>etcd</code> (kho key-value lưu mọi thứ), <code>kube-scheduler</code> (chọn node cho pod) và{' '}
            <code>kube-controller-manager</code> (hàng chục vòng điều khiển). Nửa dưới là <b>{nNodes} worker node</b>, mỗi node chạy{' '}
            <code>kubelet</code> và một container runtime (containerd) để thật sự chạy container.
          </p>
          <p>
            Điều quan trọng nhất cần nhớ: các thành phần <b>không gọi thẳng nhau</b>. Ai cũng chỉ nói chuyện với API server: ghi trạng thái
            vào đó, và <b>watch</b> (theo dõi) những thay đổi mình quan tâm.
          </p>
          <p className="muted">
            Kịch bản: <b>{SCEN_NAME[sc]}</b>. Thanh CPU trên mỗi node là tổng <i>CPU requests</i> của các pod khác đang chạy sẵn.
          </p>
        </>
      ),
      code: ctrl ? 'deploy.yaml:1-8' : 'kubectl.sh:24-25',
      log: log.os(`cluster: 1 control plane, ${nNodes} worker node`),
    },
    () => {
      s.hl = ['api'];
      s.term = ['$ _'];
    },
  );

  /* ---------- 1. kubectl gửi request ---------- */
  r.step(
    {
      title: ctrl ? 'kubectl apply: gửi bản mô tả lên API server' : 'kubectl run: tạo một Pod "trần"',
      note: ctrl ? (
        <>
          <p>
            <code>kubectl</code> đọc <code>~/.kube/config</code> để biết địa chỉ API server và chứng chỉ của bạn, đổi YAML thành JSON rồi gửi{' '}
            <code>POST /apis/apps/v1/namespaces/default/deployments</code> qua HTTPS.
          </p>
          <p>
            Để ý: bạn <b>không</b> ra lệnh "chạy 2 container trên node-2". Bạn chỉ khai báo <i>muốn có</i> 2 bản sao của image này, mỗi bản
            cần 0,5 CPU. Ai chạy, chạy ở đâu là việc của cluster. Đây là kiểu <b>khai báo</b> (declarative), khác với chạy lệnh{' '}
            <code>docker run</code> từng máy.
          </p>
        </>
      ) : (
        <>
          <p>
            <code>kubectl run</code> tạo thẳng một object <b>Pod</b>, không có Deployment hay ReplicaSet nào đứng sau. Request là{' '}
            <code>POST /api/v1/namespaces/default/pods</code>.
          </p>
          <p>
            Cách này tiện để thử nghiệm nhanh, nhưng ta sẽ thấy ở cuối bài vì sao không nên chạy production bằng pod trần.
          </p>
        </>
      ),
      code: ctrl ? 'kubectl.sh:1' : 'kubectl.sh:24',
      log: log.app(ctrl ? '$ kubectl apply -f deploy.yaml' : '$ kubectl run api --image=ghcr.io/shop/api:1.4.2'),
    },
    () => {
      s.term = [ctrl ? '$ kubectl apply -f deploy.yaml' : '$ kubectl run api --image=ghcr.io/shop/api:1.4.2'];
      go('kubectl', 'req', [
        { text: 'HTTPS', tone: 'net' },
        { text: ctrl ? 'POST deployments' : 'POST pods', tone: 'app' },
      ]);
      s.hl = ['kubectl'];
    },
  );

  r.step(
    {
      title: 'Bước 1: authentication, bạn là ai?',
      note: (
        <>
          <p>
            Request tới <code>kube-apiserver</code>. Việc đầu tiên là <b>xác thực</b>: client certificate trong kubeconfig, bearer token của
            ServiceAccount, hoặc token OIDC từ hệ thống đăng nhập công ty. Kết quả là một danh tính, ví dụ user <code>dev@shop.vn</code>{' '}
            thuộc group <code>backend</code>.
          </p>
          <p className="muted">
            Kubernetes không có bảng "users" riêng. Nó tin vào chứng chỉ hoặc token do bên khác cấp (xem bài{' '}
            <a href="#/lesson/oauth2-oidc">OAuth2 & OIDC</a>).
          </p>
        </>
      ),
      code: 'kubectl.sh:1',
      log: log.os('authn: x509 CN=dev@shop.vn, O=backend'),
    },
    () => {
      go('api', 'req', [
        { text: 'HTTPS', tone: 'net' },
        { text: ctrl ? 'POST deployments' : 'POST pods', tone: 'app' },
      ]);
      s.gate = 1;
      s.hl = ['kubectl', 'api'];
    },
  );

  r.step(
    {
      title: 'Bước 2: authorization (RBAC), bạn có được làm việc này?',
      note: (
        <>
          <p>
            Biết là ai rồi, API server hỏi tiếp: user này có quyền <code>create</code> trên <code>{ctrl ? 'deployments' : 'pods'}</code> trong
            namespace <code>default</code> không? Nó tra các <b>Role/ClusterRole</b> và <b>RoleBinding</b>. Không khớp quy tắc nào thì trả{' '}
            <code>403 Forbidden</code> ngay, không có gì được ghi.
          </p>
          <p>
            Bạn có thể tự hỏi trước bằng <code>kubectl auth can-i</code>.
          </p>
        </>
      ),
      code: 'kubectl.sh:4-6',
      log: log.os(`authz: RBAC allow create ${ctrl ? 'deployments.apps' : 'pods'} (rolebinding backend-dev)`),
    },
    () => {
      s.gate = 2;
      s.hl = ['api'];
    },
  );

  r.step(
    {
      title: 'Bước 3: admission, sửa và kiểm tra object',
      note: (
        <>
          <p>
            Qua được cửa quyền, object còn đi qua chuỗi <b>admission controller</b>:
          </p>
          <ul>
            <li>
              <b>Mutating</b> được phép sửa object: điền giá trị mặc định (<code>strategy</code>, <code>imagePullPolicy</code>), và{' '}
              <code>DefaultTolerationSeconds</code> gắn cho pod quyền "chịu đựng" node mất liên lạc trong <b>300 giây</b>. Con số này sẽ quan
              trọng khi một node chết.
            </li>
            <li>
              <b>Validating</b> chỉ được nói có hoặc không: <code>ResourceQuota</code> (namespace còn đủ hạn mức CPU không), policy của công ty
              (cấm image tag <code>latest</code>, bắt buộc có <code>resources</code>…).
            </li>
          </ul>
        </>
      ),
      code: ctrl ? 'deploy.yaml:19-21' : 'kubectl.sh:24',
      log: [log.os('admission mutating: defaults, tolerations 300s'), log.ok('admission validating: ResourceQuota OK')],
    },
    () => {
      s.gate = 3;
    },
  );

  r.step(
    {
      title: 'Bước 4: ghi vào etcd, trả 201 Created',
      note: (
        <>
          <p>
            API server ghi object vào <b>etcd</b> dưới key <code>/registry/{ctrl ? 'deployments/default/api' : 'pods/default/api'}</code>.
            etcd là một cụm (thường 3 hoặc 5 máy) đồng thuận bằng <a href="#/lesson/raft">Raft</a>: chỉ khi đa số đã ghi xong, lệnh mới được
            coi là thành công. API server là thành phần <b>duy nhất</b> được nói chuyện với etcd.
          </p>
          <p>
            Rồi nó trả <code>201 Created</code> và kubectl in ra dòng chữ quen thuộc. Nhưng hãy nhìn các node:{' '}
            <b>chưa có container nào chạy cả</b>. "Created" chỉ có nghĩa là mong muốn của bạn đã được ghi lại an toàn.
          </p>
        </>
      ),
      code: ctrl ? 'kubectl.sh:2' : 'kubectl.sh:25',
      log: [log.os(`etcd PUT /registry/${ctrl ? 'deployments' : 'pods'}/default/api rev=48213`), log.ok('201 Created')],
    },
    () => {
      s.gate = 4;
      if (ctrl) {
        s.deploy = true;
        s.etcdHl = 'deploy/api';
      } else {
        s.pods.push({ short: 'api', name: 'api', node: null, phase: 'Pending', rep: 'Pending', ready: false, ip: '' });
        s.etcdHl = 'pod/api';
        s.sched = [queueText(), ''];
      }
      go('etcd', 'req', [{ text: 'PUT /registry/…', tone: 'dns' }]);
      s.term = [s.term[0], ctrl ? 'deployment.apps/api created' : 'pod/api created'];
      s.hl = ['api', 'etcd', 'kubectl'];
    },
  );

  /* ---------- 2. Controllers ---------- */
  if (ctrl) {
    r.step(
      {
        title: 'Deployment controller thấy sự kiện mới: tạo ReplicaSet',
        note: (
          <>
            <p>
              Trong <code>kube-controller-manager</code>, Deployment controller đã mở sẵn một kết nối <b>watch</b> tới API server. Ngay khi
              Deployment <code>api</code> được ghi, nó nhận sự kiện <code>ADDED</code>.
            </p>
            <p>
              Nó so sánh: Deployment này cần một ReplicaSet ứng với template hiện tại, nhưng chưa có. Vậy nó gọi API tạo ReplicaSet{' '}
              <code>{RS}</code> (hậu tố là hash của pod template; đổi image thì hash đổi, sinh ReplicaSet mới, đó là cách rolling update hoạt
              động, xem bài <a href="#/lesson/k8s-deployment">Deployment & Service</a>).
            </p>
          </>
        ),
        code: 'reconcile.go:2-6',
        log: [log.app('watch event: ADDED deployment/api'), log.os(`deployment-controller: create replicaset/${RS}`)],
      },
      () => {
        s.gate = 0;
        go('ctrl', 'ev1', [{ text: 'watch: ADDED deploy/api', tone: 'net' }]);
        s.ctrl = ['Deployment ctl: thiếu ReplicaSet', `→ tạo ${RS}`];
        s.rs = { want: 2, have: 0 };
        s.etcdHl = `rs/${RS}`;
        s.hl = ['ctrl', 'api'];
      },
    );

    r.step(
      {
        title: 'ReplicaSet controller: muốn 2, có 0, tạo 2 Pod',
        note: (
          <>
            <p>
              Tiếp theo đến lượt ReplicaSet controller. Đây là một <b>vòng reconcile</b> điển hình: đọc <i>mong muốn</i> (
              <code>spec.replicas = 2</code>), đếm <i>thực tế</i> (số pod có nhãn <code>app=api</code> đang sống = 0), rồi làm cho hai số bằng
              nhau. Thiếu 2 thì tạo 2 Pod.
            </p>
            <p>
              Hai Pod <code>{SHORTS[0]}</code> và <code>{SHORTS[1]}</code> được ghi vào etcd với <code>spec.nodeName</code> rỗng, trạng thái{' '}
              <b>Pending</b>. Controller không chọn node, cũng không chạy container: nó chỉ ghi thêm object rồi để người khác lo phần tiếp.
            </p>
          </>
        ),
        code: 'reconcile.go:7-10',
        log: [log.os(`replicaset-controller: want=2 have=0 → create 2 pods`), log.os('etcd PUT pods x2 (nodeName="")')],
      },
      () => {
        for (let i = 0; i < 2; i++)
          s.pods.push({ short: SHORTS[i], name: fullName(SHORTS[i]), node: null, phase: 'Pending', rep: 'Pending', ready: false, ip: '' });
        rsCount();
        s.ctrl[0] = 'RS ctl: muốn 2, có 0 → tạo 2';
        s.sched = [queueText(), ''];
        go('etcd', 'ev2', [{ text: 'POST pods ×2', tone: 'app' }]);
        s.etcdHl = `pod/${SHORTS[0]}`;
        s.hl = ['ctrl', 'api', 'etcd'];
      },
    );
  }

  /* ---------- 3. Scheduler ---------- */
  const scheduleOne = (p: PodS, detail: boolean): boolean => {
    const vs = evaluate();
    const ok = vs.filter((v) => v.ok);
    if (detail) {
      r.step(
        {
          title: `Scheduler nhận pod ${p.short} từ hàng đợi`,
          note: (
            <>
              <p>
                <code>kube-scheduler</code> watch những pod có <code>nodeName</code> rỗng và xếp chúng vào hàng đợi. Nó lấy{' '}
                <code>{p.short}</code> ra xử lý. Pod cần <b>500m CPU</b> (nửa nhân) và 256Mi RAM theo <code>resources.requests</code>.
              </p>
              <p className="muted">
                Scheduler dựa vào <i>requests</i> (con số bạn khai báo), không phải CPU đang dùng thật. Khai báo sai requests là cluster xếp
                sai chỗ.
              </p>
            </>
          ),
          code: 'reconcile.go:15-16',
          log: log.app(`watch event: ADDED pod/${p.name} (nodeName="")`),
        },
        () => {
          go('sched', `s-${p.short}`, [{ text: `pod ${p.short} · 500m`, tone: 'app' }]);
          s.sched = [queueText(), `đang xét: ${p.short}`];
          s.etcdHl = podKey(p);
          s.hl = ['sched', 'api'];
          s.gate = 0;
        },
      );
      r.step(
        {
          title: 'Lọc (filter): node nào chạy được pod này?',
          note: (
            <>
              <p>Scheduler chạy các plugin lọc trên từng node. Node trượt bất kỳ điều kiện nào bị loại:</p>
              <ul>
                {vs.map((v) => (
                  <li key={v.n.name}>
                    <b>{v.n.name}</b>:{' '}
                    {v.ok
                      ? `còn ${v.n.alloc - used(v.n)}m CPU trống, đạt.`
                      : v.why === 'thiếu CPU'
                        ? `chỉ còn ${v.n.alloc - used(v.n)}m CPU (NodeResourcesFit), loại.`
                        : v.why === 'taint gpu'
                          ? `có taint ${v.n.taint}, pod không có toleration tương ứng (TaintToleration), loại.`
                          : 'node đang NotReady, có taint unreachable, loại.'}
                  </li>
                ))}
              </ul>
              {ok.length === 0 && <p>Không còn node nào đạt!</p>}
            </>
          ),
          code: 'reconcile.go:18-19',
          log: log.os(`filter: ${ok.length}/${vs.length} node đạt (${vs.filter((v) => !v.ok).map((v) => `${v.n.name}: ${v.why}`).join(', ') || 'không node nào bị loại'})`),
        },
        () => {
          for (const v of vs) v.n.mark = v.ok ? { text: '✓ đạt', tone: 'ok' } : { text: `✗ ${v.why}`, tone: 'danger' };
          s.sched[1] = `lọc: ${ok.length}/${vs.length} node đạt`;
          s.hl = ['sched', ...ok.map((v) => nodeAt(v.n.name))];
        },
      );
    }
    if (ok.length === 0) return false;
    const best = ok.reduce((a, b) => (b.total > a.total ? b : a));
    if (detail) {
      r.step(
        {
          title: 'Chấm điểm (score): chọn node tốt nhất',
          note: (
            <>
              <p>
                Mỗi node đạt được chấm điểm bởi nhiều plugin. Bài này giữ hai tiêu chí chính (đơn giản hoá):
              </p>
              <ul>
                <li>
                  <b>Tài nguyên</b> (LeastAllocated): còn càng nhiều CPU trống sau khi đặt pod thì điểm càng cao.
                </li>
                <li>
                  <b>Trải đều</b> (topology spread): node chưa có pod <code>app=api</code> nào được điểm cao, để một node chết không kéo
                  theo mọi bản sao.
                </li>
              </ul>
              <p>
                {ok.map((v) => `${v.n.name}: (${v.res} + ${v.spread}) / 2 = ${v.total}`).join(' · ')}. Thắng: <b>{best.n.name}</b>.
              </p>
            </>
          ),
          code: 'reconcile.go:20',
          log: log.os(`score: ${ok.map((v) => `${v.n.name}=${v.total}`).join(' ')} → ${best.n.name}`),
        },
        () => {
          for (const v of ok) v.n.mark = { text: `${v === best ? '★' : ''}${v.total} điểm`, tone: v === best ? 'ok' : 'muted' };
          s.sched[1] = `điểm cao nhất: ${best.n.name}`;
          s.hl = ['sched', nodeAt(best.n.name)];
        },
      );
    }
    return true;
  };

  const bind = (p: PodS, nodeName: string, detail: boolean, extra?: ReactNode) => {
    r.step(
      {
        title: detail ? `Bind: ghi ${p.short} → ${nodeName}` : `Scheduler xếp pod ${p.short} → ${nodeName}`,
        note: detail ? (
          <>
            <p>
              Scheduler không tự chạy gì trên node. Nó chỉ gửi một <code>Binding</code> lên API server, và API server ghi{' '}
              <code>spec.nodeName: {nodeName}</code> vào object pod trong etcd. Toàn bộ "quyết định" của scheduler chỉ là điền một trường.
            </p>
            {extra}
          </>
        ) : (
          <>
            <p>
              Lặp lại lọc và chấm điểm cho pod <code>{p.short}</code>. Lần này điểm "trải đều" của node đã có pod <code>app=api</code> bị
              giảm, nên pod đi tới <b>{nodeName}</b>.
            </p>
            {extra}
          </>
        ),
        code: detail ? 'reconcile.go:21' : 'reconcile.go:17-21',
        log: [log.os(`bind pod/${p.short} → ${nodeName}`), log.app(`event Scheduled: assigned default/${p.name} to ${nodeName}`)],
      },
      () => {
        p.node = nodeName;
        s.sched = [queueText(), `${p.short} → ${nodeName}`];
        if (!detail) {
          clearMarks();
          const n = s.nodes[nodeIdx(nodeName)];
          n.mark = { text: `★ ${p.short}`, tone: 'ok' };
        }
        go('etcd', `b-${p.short}`, [{ text: `nodeName: ${nodeName}`, tone: 'app' }]);
        s.etcdHl = podKey(p);
        s.hl = ['sched', 'api', 'etcd', nodeAt(nodeName)];
      },
    );
  };

  const pickBest = (): string | null => {
    const ok = evaluate().filter((v) => v.ok);
    if (!ok.length) return null;
    return ok.reduce((a, b) => (b.total > a.total ? b : a)).n.name;
  };

  /* ---------- 4. Kubelet chạy pod (chi tiết) ---------- */
  const runDetail = (p: PodS) => {
    const ni = nodeIdx(p.node!);
    const n = s.nodes[ni];
    const ip = `10.244.${ni + 1}.7`;
    r.step(
      {
        title: `kubelet trên ${n.name} thấy pod mới của mình`,
        note: (
          <>
            <p>
              Mỗi kubelet watch các pod có <code>nodeName</code> bằng tên node của chính nó. Ngay khi binding được ghi, kubelet trên{' '}
              <b>{n.name}</b> nhận sự kiện: "có một pod được giao cho bạn".
            </p>
            <p className="muted">
              Lại là watch qua API server, không ai "gửi lệnh" cho kubelet. Nếu kubelet tạm mất kết nối, khi nối lại nó chỉ việc đọc trạng
              thái mới nhất và làm cho khớp.
            </p>
          </>
        ),
        code: 'reconcile.go:24-25',
        log: log.app(`kubelet@${n.name}: SyncPod ${p.name}`),
      },
      () => {
        clearMarks();
        go(nodeAt(n.name), `k-${p.short}`, [{ text: `pod ${p.short}`, tone: 'app' }]);
        p.phase = 'ContainerCreating';
        s.sched = [queueText(), ''];
        s.hl = [nodeAt(n.name), 'api'];
      },
    );
    r.step(
      {
        title: 'Kéo image qua CRI',
        note: (
          <>
            <p>
              kubelet không tự chạy container. Nó gọi container runtime (containerd, CRI-O) qua <b>CRI</b>, một API gRPC chuẩn. Việc đầu tiên:{' '}
              <code>PullImage</code>. {n.name} chưa có <code>ghcr.io/shop/api:1.4.2</code> nên containerd tải các layer từ registry (chỉ tải
              layer còn thiếu, xem bài <a href="#/lesson/docker-image">Docker image</a>).
            </p>
            <p className="muted">
              Image càng nặng thì pod khởi động càng chậm, nhất là khi scale gấp lên node mới chưa có cache.
            </p>
          </>
        ),
        code: 'reconcile.go:27',
        log: [log.os(`containerd: PullImage ghcr.io/shop/api:1.4.2`), log.ok('Successfully pulled image in 3.2s (148MB)')],
      },
      () => {
        go('reg', `img-${p.short}`, [{ text: 'image layers', tone: 'hw' }]);
        s.hl = ['reg', nodeAt(n.name)];
      },
    );
    r.step(
      {
        title: 'RunPodSandbox: pause container, network namespace, IP',
        note: (
          <>
            <p>
              Image về tới node ({n.name}). kubelet gọi <code>RunPodSandbox</code>: containerd tạo một container nhỏ xíu tên{' '}
              <b>pause</b> giữ các namespace (network, IPC) của pod. Plugin <b>CNI</b> (Calico, Cilium, Flannel…) gắn một interface vào
              network namespace đó và cấp IP <code>{ip}</code>.
            </p>
            <p>
              Mọi container trong cùng pod dùng chung namespace mạng này, nên chúng gọi nhau qua <code>localhost</code> và chung một IP. Đó là
              lý do "pod" chứ không phải "container" là đơn vị nhỏ nhất của Kubernetes.
            </p>
          </>
        ),
        code: 'reconcile.go:28',
        log: [log.os('RunPodSandbox: pause:3.9, netns created'), log.net(`CNI ADD: ${p.short} ip=${ip}/24`)],
      },
      () => {
        n.cached = true;
        p.ip = ip;
        go(nodeAt(n.name), `sb-${p.short}`, [{ text: 'pause + netns', tone: 'kernel' }]);
        s.hl = [nodeAt(n.name)];
      },
    );
    r.step(
      {
        title: 'CreateContainer + StartContainer',
        note: (
          <>
            <p>
              containerd tạo container <code>api</code> từ image, đặt nó vào namespace của sandbox, giới hạn bộ nhớ 512Mi bằng <b>cgroup</b>{' '}
              (theo <code>limits</code>), rồi khởi động tiến trình app (<code>ENTRYPOINT</code> của image) bên trong (xem bài{' '}
              <a href="#/lesson/docker-container">Container chạy thế nào</a>).
            </p>
            <p>
              Tiến trình đã chạy, nhưng API server <b>chưa biết</b>: trong etcd pod vẫn là Pending.
            </p>
          </>
        ),
        code: 'reconcile.go:29-30',
        log: [log.os('CreateContainer api (memory.max=512Mi)'), log.os('StartContainer api: pid 41233')],
      },
      () => {
        p.phase = 'Running';
        go(nodeAt(n.name), `c-${p.short}`, [{ text: 'container api', tone: 'ok' }]);
      },
    );
    r.step(
      {
        title: 'kubelet báo trạng thái về API server',
        note: (
          <>
            <p>
              kubelet <code>PATCH</code> phần <code>status</code> của pod: <code>phase: Running</code>, <code>podIP: {ip}</code>. API server
              ghi vào etcd. Một lúc sau readiness probe <code>GET /healthz</code> trả 200, kubelet đặt điều kiện <code>Ready=True</code>; chỉ
              khi đó Service mới gửi traffic tới pod (bài <a href="#/lesson/k8s-ingress-hpa">Ingress, probe & HPA</a>).
            </p>
          </>
        ),
        code: 'reconcile.go:31',
        log: [log.os(`PATCH pods/${p.name}/status phase=Running`), log.ok(`readiness /healthz 200 → Ready`)],
      },
      () => {
        p.rep = 'Running';
        p.ready = true;
        go('api', `st-${p.short}`, [{ text: 'status: Running', tone: 'ok' }]);
        s.etcdHl = podKey(p);
        rsCount();
        s.hl = [nodeAt(n.name), 'api', 'etcd'];
      },
    );
  };

  /** Chạy nhanh (gộp) một pod đã bind. */
  const runQuick = (p: PodS, title: string, why: ReactNode) => {
    const ni = nodeIdx(p.node!);
    const n = s.nodes[ni];
    const wasCached = n.cached;
    r.step(
      {
        title,
        note: (
          <>
            {why}
            <p>
              kubelet trên <b>{n.name}</b> làm lại đúng chuỗi: {wasCached ? <>image <b>đã có sẵn</b> trên node nên bỏ qua bước kéo (nhanh hơn hẳn)</> : 'kéo image'}, tạo
              sandbox và IP, chạy container, báo <code>Running</code> về API server.
            </p>
          </>
        ),
        code: 'reconcile.go:26-31',
        log: [
          wasCached ? log.os(`kubelet@${n.name}: image already present on machine`) : log.os(`kubelet@${n.name}: Pulling image… pulled`),
          log.ok(`pod/${p.short} Running on ${n.name}, Ready`),
        ],
      },
      () => {
        clearMarks();
        n.cached = true;
        p.phase = 'Running';
        p.rep = 'Running';
        p.ready = true;
        p.ip = `10.244.${ni + 1}.${9 + s.pods.indexOf(p)}`;
        go(nodeAt(n.name), `q-${p.short}`, [{ text: `pod ${p.short} Running`, tone: 'ok' }]);
        s.etcdHl = podKey(p);
        rsCount();
        s.sched = [queueText(), ''];
        s.hl = [nodeAt(n.name), 'api'];
      },
    );
  };

  /* ---------- Thực thi: pod đầu tiên chi tiết ---------- */
  const A = s.pods[0];
  scheduleOne(A, true);
  const aNode = pickBest()!;
  bind(A, aNode, true);
  let bNode: string | null = null;
  if (ctrl) {
    const B = s.pods[1];
    bNode = pickBest()!;
    bind(B, bNode, false, bNode === aNode ? (
      <p>
        Với {nNodes} node, chỉ {aNode} còn đủ CPU nên cả hai bản sao đều nằm trên cùng một node. Nhớ điều này: nếu {aNode} chết thì
        mất cả hai.
      </p>
    ) : undefined);
  }
  runDetail(A);
  if (ctrl) runQuick(s.pods[1], `Pod ${SHORTS[1]} cũng chạy trên ${bNode}`, <p>Trong lúc đó pod thứ hai cũng được xử lý song song.</p>);

  r.step(
    {
      title: 'kubectl get pods: mong muốn đã thành sự thật',
      note: (
        <>
          <p>
            {ctrl ? (
              <>
                ReplicaSet controller nhận sự kiện pod đổi trạng thái, đếm lại: <b>muốn 2, có 2</b>. Không còn gì phải làm, vòng reconcile
                đứng chờ sự kiện tiếp theo.
              </>
            ) : (
              <>Pod <code>api</code> đang chạy. Không có controller nào theo dõi số lượng của nó.</>
            )}
          </p>
          <p>
            Tóm tắt đường đi: <b>kubectl → API server → etcd</b>, rồi {ctrl ? <b>controller → </b> : null}
            <b>scheduler → kubelet → containerd</b>, mỗi bên chỉ đọc và ghi qua API server.
          </p>
        </>
      ),
      code: 'kubectl.sh:8-11',
      log: log.ok(ctrl ? `replicaset/${RS}: 2/2 ready` : 'pod/api 1/1 Running'),
    },
    () => {
      s.pkt = null;
      if (ctrl) s.ctrl[0] = 'RS ctl: muốn 2 = có 2, nghỉ';
      s.etcdHl = ctrl ? `rs/${RS}` : 'pod/api';
      s.term = getPods();
      s.hl = ctrl ? ['ctrl', 'etcd'] : ['etcd'];
    },
  );

  /* ---------- 5a. create: tự hồi phục khi xoá pod ---------- */
  if (sc === 'create') {
    r.step(
      {
        title: `Thử phá: kubectl delete pod ${SHORTS[0]}`,
        note: (
          <>
            <p>
              Giờ ta tự tay xoá một pod. API server đặt <code>deletionTimestamp</code>, pod chuyển sang <b>Terminating</b>. kubelet trên{' '}
              {aNode} thấy thay đổi, gửi <code>SIGTERM</code> cho tiến trình, chờ tối đa <code>terminationGracePeriodSeconds</code> (30s) rồi
              mới <code>SIGKILL</code> (bài <a href="#/lesson/graceful-shutdown">Graceful shutdown</a>). Xong thì object pod bị xoá hẳn khỏi
              etcd.
            </p>
          </>
        ),
        code: 'reconcile.go:8-9',
        log: [log.app(`$ kubectl delete pod ${A.name}`), log.os(`kubelet@${aNode}: SIGTERM api, then remove sandbox`)],
      },
      () => {
        s.term = [`$ kubectl delete pod ${A.name}`, `pod "${A.name}" deleted`];
        A.phase = 'Terminating';
        A.rep = 'Terminating';
        A.ready = false;
        rsCount();
        go(nodeAt(aNode), 'del', [{ text: 'SIGTERM', tone: 'danger' }]);
        s.etcdHl = podKey(A);
        s.hl = [nodeAt(aNode), 'api'];
      },
    );
    const C: PodS = { short: SHORTS[2], name: fullName(SHORTS[2]), node: null, phase: 'Pending', rep: 'Pending', ready: false, ip: '' };
    r.step(
      {
        title: 'Reconcile: muốn 2, có 1, tạo thêm 1',
        note: (
          <>
            <p>
              ReplicaSet controller nhận sự kiện pod bị xoá. Đếm lại các pod đang sống (pod có <code>deletionTimestamp</code> không được
              tính): <b>muốn 2, có 1</b>. Nó tạo ngay pod mới <code>{C.short}</code>.
            </p>
            <p>
              Đây chính là "tự hồi phục" của Kubernetes. Không có phép màu nào: chỉ là một vòng lặp liên tục so <i>mong muốn</i> với{' '}
              <i>thực tế</i> rồi sửa phần chênh lệch. Bạn có xoá bao nhiêu pod đi nữa, nó vẫn kéo về 2.
            </p>
          </>
        ),
        code: 'reconcile.go:7-10',
        log: log.os('replicaset-controller: want=2 have=1 → create 1 pod'),
      },
      () => {
        s.pods = s.pods.filter((p) => p !== A && p.short !== A.short);
        s.pods.push(C);
        rsCount();
        s.ctrl[0] = 'RS ctl: muốn 2, có 1 → tạo 1';
        s.sched = [queueText(), ''];
        go('ctrl', 'rc', [{ text: `POST pod ${C.short}`, tone: 'app' }]);
        s.etcdHl = podKey(C);
        s.hl = ['ctrl', 'api', 'etcd'];
      },
    );
    const cPod = s.pods.find((p) => p.short === C.short)!;
    const cNode = pickBest()!;
    bind(cPod, cNode, false);
    runQuick(cPod, `Pod ${C.short} chạy trên ${cNode}`, <p>Pod mới có tên mới, IP mới. Đừng bao giờ hard-code IP của pod; dùng Service.</p>);
    r.step(
      {
        title: 'Tổng kết',
        note: (
          <>
            <p>
              Một lệnh <code>kubectl apply</code> đi qua: <b>authn → authz → admission → etcd</b>, rồi các vòng điều khiển nối tiếp nhau qua
              watch: Deployment controller tạo ReplicaSet, ReplicaSet controller tạo Pod, scheduler điền <code>nodeName</code>, kubelet nhờ
              containerd chạy container và báo trạng thái. Xoá pod thì vòng reconcile tạo lại.
            </p>
            <p>
              Thử đổi Inputs: chọn kịch bản <b>node chết</b> để xem chuyện gì xảy ra khi cả một máy biến mất, hoặc <b>pod trần</b> để thấy vì sao
              luôn cần controller. Đổi số node xuống 2 để xem lúc cluster hết chỗ.
            </p>
          </>
        ),
        log: log.ok(`self-healing: ${RS} 2/2`),
      },
      () => {
        s.pkt = null;
        s.ctrl[0] = 'RS ctl: muốn 2 = có 2, nghỉ';
        s.term = getPods();
        s.hl = ['ctrl'];
      },
    );
    return r.frames;
  }

  /* ---------- 5b. Node chết ---------- */
  const dead = s.nodes[nodeIdx(aNode)];
  const victims = s.pods.filter((p) => p.node === dead.name);
  r.step(
    {
      title: `${dead.name} mất điện`,
      note: (
        <>
          <p>
            Máy {dead.name} đột ngột tắt. Container trên đó chết theo: {victims.map((p) => p.short).join(', ')}. Nhưng nhìn etcd: pod vẫn ghi{' '}
            <b>Running</b>, node vẫn <b>Ready</b>. Control plane <b>chưa biết gì cả</b>, vì không ai báo cho nó.
          </p>
          <p>
            Thứ duy nhất thay đổi là kubelet ngừng gửi nhịp tim. Mỗi 10 giây kubelet cập nhật một object <b>Lease</b> trong namespace{' '}
            <code>kube-node-lease</code>; giờ Lease của {dead.name} đứng yên.
          </p>
        </>
      ),
      code: 'reconcile.go:33',
      log: log.warn(`${dead.name}: power loss (kubelet stopped renewing lease)`),
    },
    () => {
      s.pkt = null;
      s.clock = 't = 0s';
      dead.alive = false;
      for (const p of victims) p.phase = 'Terminating';
      s.hl = [nodeAt(dead.name)];
    },
  );
  r.step(
    {
      title: `+40s: node lifecycle controller đánh dấu ${dead.name} NotReady`,
      note: (
        <>
          <p>
            Node lifecycle controller (trong controller-manager) kiểm tra Lease định kỳ. Quá <code>node-monitor-grace-period</code> (khoảng
            40–50 giây tuỳ phiên bản) không thấy nhịp tim, nó đổi điều kiện của node thành <b>Unknown</b> (kubectl hiện NotReady) và gắn taint{' '}
            <code>node.kubernetes.io/unreachable:NoExecute</code>.
          </p>
          <p>
            Các pod trên node bị đặt <code>Ready=False</code>, nên Service ngừng gửi traffic tới chúng. Nhưng pod <b>chưa</b> bị xoá: có thể chỉ
            là mạng chập chờn, xoá vội sẽ gây thừa pod khi node quay lại.
          </p>
          <p className="muted">
            Cách phát hiện này giống hệt <a href="#/lesson/heartbeat">heartbeat</a>: không nhận được tín hiệu đủ lâu thì coi như đã chết.
          </p>
        </>
      ),
      code: 'kubectl.sh:20-22',
      log: [log.warn(`node-lifecycle: ${dead.name} lease stale 40s → Ready=Unknown`), log.os(`taint ${dead.name} unreachable:NoExecute`)],
    },
    () => {
      s.clock = 't = +40s';
      dead.status = 'NotReady';
      for (const p of victims) p.ready = false;
      s.ctrl = [`Node ctl: ${dead.name} mất nhịp tim`, ctrl ? `RS ${RS}: muốn 2 · có ${s.rs!.have}` : `taint unreachable:NoExecute`];
      go('ctrl', 'nl', [{ text: `${dead.name}: NotReady`, tone: 'danger' }]);
      s.term = ['$ kubectl get nodes', 'NAME     STATUS     ROLES    AGE', `${dead.name}   NotReady   <none>   41d`];
      s.hl = ['ctrl', 'api', nodeAt(dead.name)];
    },
  );
  r.step(
    {
      title: '+5 phút: hết 300 giây chịu đựng, pod bị evict',
      note: (
        <>
          <p>
            Nhớ toleration 300 giây mà admission đã gắn cho pod? Hết 5 phút mà node vẫn unreachable, controller <b>evict</b> các pod trên đó:
            đặt <code>deletionTimestamp</code>. Pod chuyển sang <b>Terminating</b> và sẽ kẹt ở đó, vì kubelet đã chết thì không ai xác nhận đã
            dọn xong.
          </p>
          <p>
            Vậy là ứng dụng thiếu bản sao trong khoảng 5 phút. Muốn phản ứng nhanh hơn, đặt{' '}
            <code>tolerationSeconds</code> nhỏ hơn trong pod spec (ví dụ 30s), đổi lại dễ "báo động giả" khi mạng chập chờn.
          </p>
        </>
      ),
      code: 'reconcile.go:8-9',
      log: log.warn(`taint-eviction: evict ${victims.map((p) => p.short).join(', ')} from ${dead.name}`),
    },
    () => {
      s.clock = 't = +5m';
      for (const p of victims) p.rep = 'Terminating';
      rsCount();
      s.etcdHl = podKey(victims[0]);
      go('etcd', 'evict', [{ text: 'deletionTimestamp', tone: 'danger' }]);
      s.hl = ['ctrl', 'api', 'etcd'];
    },
  );

  if (!ctrl) {
    r.step(
      {
        title: 'Không ai tạo lại pod',
        note: (
          <>
            <p>
              Pod <code>api</code> không có <code>ownerReferences</code>: không ReplicaSet nào sở hữu nó, nên không vòng reconcile nào đếm
              "muốn 1, có 0". Scheduler cũng không giúp được: nó chỉ xếp pod <i>đang Pending</i>, không bao giờ di chuyển một pod đã được bind.
            </p>
            <p>
              Kết quả: ứng dụng <b>chết hẳn</b> cho tới khi có người phát hiện và chạy lại lệnh. Khi node quay lại (hoặc bị xoá khỏi cluster),
              pod Terminating mới được dọn đi, và cũng không có gì thay thế nó.
            </p>
          </>
        ),
        code: 'reconcile.go:3',
        log: log.warn('no controller owns pod/api → not recreated'),
      },
      () => {
        s.pkt = null;
        s.ctrl = ['không controller nào sở hữu pod/api', 'muốn ? · có 0'];
        s.term = getPods();
        s.hl = ['ctrl'];
      },
    );
    r.step(
      {
        title: 'Tổng kết',
        note: (
          <>
            <p>
              Pod không tự "sống lại" và scheduler không di chuyển pod. Khả năng tự hồi phục đến từ <b>controller</b> (ReplicaSet, Deployment,
              StatefulSet, Job…) đứng sau pod. Vì vậy production luôn tạo Deployment chứ không tạo Pod trực tiếp.
            </p>
            <p>
              Đổi kịch bản sang <b>Deployment + node chết</b> để so sánh, và thử số node = 2 để xem lúc không còn chỗ.
            </p>
          </>
        ),
        log: log.ok('bài học: luôn có controller đứng sau pod'),
      },
      () => {
        s.hl = [];
      },
    );
    return r.frames;
  }

  // Có ReplicaSet: tạo pod thay thế
  const reps: PodS[] = victims.map((_, i) => ({
    short: SHORTS[2 + i],
    name: fullName(SHORTS[2 + i]),
    node: null,
    phase: 'Pending',
    rep: 'Pending',
    ready: false,
    ip: '',
  }));
  r.step(
    {
      title: `ReplicaSet controller: muốn 2, có ${2 - victims.length}, tạo ${victims.length} pod mới`,
      note: (
        <>
          <p>
            Pod bị evict mang <code>deletionTimestamp</code> nên không còn được tính là "đang sống". ReplicaSet controller nhận sự kiện, đếm
            lại: <b>muốn 2, có {2 - victims.length}</b>, và tạo {reps.map((p) => <code key={p.short}>{p.short} </code>)}ngay lập tức. Nó không cần biết
            node nào chết hay vì sao; nó chỉ nhìn con số.
          </p>
        </>
      ),
      code: 'reconcile.go:7-10',
      log: log.os(`replicaset-controller: want=2 have=${2 - victims.length} → create ${victims.length}`),
    },
    () => {
      s.pods.push(...reps.map((p) => ({ ...p })));
      rsCount();
      s.ctrl[0] = `RS ctl: muốn 2, có ${2 - victims.length} → tạo ${victims.length}`;
      s.sched = [queueText(), ''];
      go('ctrl', 'rc2', [{ text: `POST pod ×${victims.length}`, tone: 'app' }]);
      s.etcdHl = `pod/${reps[0].short}`;
      s.hl = ['ctrl', 'api', 'etcd'];
    },
  );

  let pendingCount = 0;
  reps.forEach((rp, i) => {
    const p = s.pods.find((x) => x.short === rp.short)!;
    const first = i === 0;
    const vs = evaluate();
    const ok = vs.filter((v) => v.ok);
    if (!first && ok.length === 0) {
      // Pod thay thế thứ hai cũng kẹt như pod đầu: không lặp lại các bước giống hệt
      pendingCount++;
      return;
    }
    if (first) {
      r.step(
        {
          title: `Scheduler lọc node cho ${p.short}`,
          note: (
            <>
              <p>
                {first ? 'Pod mới vào hàng đợi của scheduler. ' : ''}Lần này {dead.name} có taint <code>unreachable</code> nên bị loại ngay ở
                bước lọc, giống như một node đầy:
              </p>
              <ul>
                {vs.map((v) => (
                  <li key={v.n.name}>
                    <b>{v.n.name}</b>: {v.ok ? `đạt (${v.total} điểm)` : `loại (${v.why})`}
                  </li>
                ))}
              </ul>
            </>
          ),
          code: 'reconcile.go:18-19',
          log: log.os(`filter ${p.short}: ${ok.length}/${vs.length} node đạt`),
        },
        () => {
          for (const v of vs) v.n.mark = v.ok ? { text: `✓ ${v.total} điểm`, tone: 'ok' } : { text: `✗ ${v.why}`, tone: 'danger' };
          s.sched = [queueText(), `đang xét: ${p.short}`];
          go('sched', `s-${p.short}`, [{ text: `pod ${p.short}`, tone: 'app' }]);
          s.hl = ['sched'];
        },
      );
    }
    if (ok.length === 0) {
      pendingCount++;
      r.step(
        {
          title: `${reps.length > 1 ? reps.map((x) => x.short).join(', ') : p.short} kẹt ở Pending: cluster hết chỗ`,
          note: (
            <>
              <p>
                Không node nào đạt. Scheduler ghi event <code>FailedScheduling</code> và đặt pod vào hàng chờ "unschedulable"; nó sẽ thử lại
                khi có gì thay đổi (node mới, pod khác giải phóng CPU).
              </p>
              <p>
                Với {nNodes} node, bài toán dung lượng lộ ra: cluster chỉ chạy được khi <b>mọi</b> node còn sống. Thiết kế đúng là chừa đủ chỗ
                trống để mất một node vẫn chứa được hết pod (N+1), hoặc dùng <b>Cluster Autoscaler</b> để tự xin thêm máy từ cloud khi có pod
                Pending.
              </p>
            </>
          ),
          code: 'reconcile.go:19',
          log: log.warn(`FailedScheduling ${p.short}: 0/${nNodes} nodes are available: 1 Insufficient cpu, 1 node(s) had untolerated taint`),
        },
        () => {
          s.sched = [queueText(), `${p.short}: Unschedulable`];
          s.term = [
            '$ kubectl get events --field-selector reason=FailedScheduling',
            `Warning  FailedScheduling  pod/${p.name}`,
            `  0/${nNodes} nodes are available: 1 Insufficient cpu,`,
            '  1 node(s) had untolerated taint {node.kubernetes.io/unreachable}',
          ];
          s.pkt = null;
          s.hl = ['sched'];
        },
      );
      return;
    }
    const nn = ok.reduce((a, b) => (b.total > a.total ? b : a)).n.name;
    bind(p, nn, false);
    runQuick(p, `${p.short} chạy trên ${nn}`, <p>Pod thay thế có tên mới và IP mới; Service tự cập nhật danh sách endpoint.</p>);
  });

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            {pendingCount === 0 ? (
              <>
                Sau khoảng 5 phút, cluster tự đưa ứng dụng về <b>2/2</b> mà không ai phải làm gì. Chuỗi phản ứng: kubelet ngừng gửi Lease → node
                lifecycle controller đánh dấu NotReady và gắn taint → hết 300s thì evict → ReplicaSet controller tạo pod mới → scheduler né node
                chết → kubelet ở node khác chạy pod.
              </>
            ) : (
              <>
                Controller đã làm đúng phần việc của nó (tạo pod thay thế), nhưng cluster <b>không còn chỗ</b>: {pendingCount} pod kẹt Pending và
                ứng dụng đang chết. Tự hồi phục chỉ hoạt động khi còn dư tài nguyên.
              </>
            )}
          </p>
          <p>
            Thử đổi số node (2 → 4) và kịch bản trong Inputs. Với 4 node, để ý node-4 luôn bị loại vì taint dành cho máy GPU.
          </p>
        </>
      ),
      log: pendingCount ? log.warn(`${RS}: ${2 - victims.length}/2 ready, ${pendingCount} Pending`) : log.ok(`${RS}: 2/2 ready again`),
    },
    () => {
      s.pkt = null;
      clearMarks();
      s.term = getPods();
      s.hl = ['ctrl', 'sched'];
    },
  );
  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const NODE_Y = 262;
const NODE_H = 196;
function nodeGeom(i: number, n: number) {
  const gap = 12;
  const w = (928 - gap * (n - 1)) / n;
  return { x: 16 + i * (w + gap), w };
}

const PHASE_TONE: Record<Phase, Tone> = {
  Pending: 'muted',
  ContainerCreating: 'kernel',
  Running: 'ok',
  Terminating: 'danger',
};

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const h = (k: string) => s.hl.includes(k);
  const N = s.nodes.length;
  const at = (w: Where): [number, number] => {
    switch (w) {
      case 'kubectl':
        return [96, 206];
      case 'api':
        return [450, 214];
      case 'etcd':
        return [825, 222];
      case 'ctrl':
        return [327, 110];
      case 'sched':
        return [580, 110];
      case 'reg':
        return [96, 80];
      default: {
        const i = Number(w.slice(1));
        const g = nodeGeom(i, N);
        return [g.x + g.w / 2, 250];
      }
    }
  };
  const gates = ['1 authn', '2 authz RBAC', '3 admission', '4 lưu etcd'];
  let gx = 272;

  const etcdRows: [string, string][] = [];
  if (s.deploy) etcdRows.push(['deploy/api', 'replicas: 2']);
  if (s.rs) etcdRows.push([`rs/${RS}`, `muốn ${s.rs.want}, có ${s.rs.have}`]);
  for (const p of s.pods) {
    const v =
      p.rep === 'Terminating'
        ? 'Terminating'
        : p.node === null
          ? 'Pending'
          : `${p.node}, ${p.rep === 'ContainerCreating' ? 'Creating' : p.rep === 'Pending' ? 'Pending' : p.rep}`;
    etcdRows.push([`pod/${p.short}`, v]);
  }

  return (
    <Stage label="Kiến trúc Kubernetes: control plane và worker node">
      {/* Dây */}
      <Wire from={[176, 177]} to={[260, 177]} tone="app" active={h('kubectl') && h('api')} />
      <Wire from={[640, 177]} to={[706, 177]} tone="dns" active={h('etcd') && h('api')} />
      <Wire from={[327, 102]} to={[327, 118]} tone="net" active={h('ctrl') && h('api')} />
      <Wire from={[580, 102]} to={[580, 118]} tone="net" active={h('sched') && h('api')} />
      {s.nodes.map((n, i) => {
        const g = nodeGeom(i, N);
        return <Wire key={n.name} from={[450, 236]} to={[g.x + g.w / 2, NODE_Y]} tone="kernel" dashed={!n.alive} active={h(`n${i}`) && h('api')} />;
      })}

      {/* Registry + kubectl */}
      <Box x={16} y={10} w={160} h={92} title="registry" sub="ghcr.io/shop/api" tone="hw" active={h('reg')} />
      <Box x={16} y={118} w={160} h={118} title="kubectl" sub="dev@shop.vn" tone="app" active={h('kubectl')} />

      {/* Control plane */}
      <Box x={200} y={10} w={255} h={92} title="controller-manager" sub="Deployment · RS · Node ctl" tone="net" active={h('ctrl')}>
        <text x={12} y={64} className="label" fontSize={13}>
          {s.ctrl[0]}
        </text>
        <text x={12} y={83} className="label tone-net tone-text" fontSize={13}>
          {s.ctrl[1]}
        </text>
      </Box>
      <Box x={470} y={10} w={220} h={92} title="kube-scheduler" sub="watch pod chưa có node" tone="net" active={h('sched')}>
        <text x={12} y={64} className="label" fontSize={13}>
          {s.sched[0]}
        </text>
        <text x={12} y={83} className="label tone-net tone-text" fontSize={13}>
          {s.sched[1]}
        </text>
      </Box>
      <Box x={260} y={118} w={380} h={118} title="kube-apiserver" sub="cửa ngõ duy nhất · REST + watch" tone="net" active={h('api')}>
        {gates.map((g, i) => {
          const x = gx - 260;
          gx += textWidth(g) + 14 + 8;
          const lit = s.gate > i;
          const cur = s.gate === i + 1;
          return <Pill key={g} x={x} y={52} text={g} tone={cur ? 'app' : lit ? 'ok' : 'muted'} solid={lit} />;
        })}
      </Box>
      <Box x={706} y={10} w={238} h={226} title="etcd" sub="/registry/… (Raft)" tone="dns" active={h('etcd')} />
      <Html x={714} y={56} w={222} h={176}>
        <MiniTable
          tone="dns"
          head={['key', 'giá trị']}
          rows={etcdRows.map((row) => row.map((c, j) => <span key={j} style={{ whiteSpace: 'nowrap', fontSize: 11.5 }}>{c}</span>))}
          highlight={etcdRows.map((r, i) => (r[0] === s.etcdHl ? i : -1)).filter((i) => i >= 0)}
          empty="(chưa có object nào)"
        />
      </Html>

      <Label x={944} y={255} anchor="end" size={13} tone="muted">
        ▲ control plane · ▼ worker nodes
      </Label>
      {s.clock && (
        <Label x={20} y={255} size={14} tone="danger" weight={700}>
          {s.clock}
        </Label>
      )}

      {/* Nodes */}
      {s.nodes.map((n, i) => {
        const g = nodeGeom(i, N);
        const pods = s.pods.filter((p) => p.node === n.name);
        const usedNow = n.base + 500 * pods.length;
        const barW = g.w - 24;
        const baseW = (n.base / n.alloc) * barW;
        const oursW = Math.min(barW - baseW, ((500 * pods.length) / n.alloc) * barW);
        const showIp = g.w > 300;
        return (
          <g key={n.name}>
            <Box
              x={g.x}
              y={NODE_Y}
              w={g.w}
              h={NODE_H}
              title={n.name}
              sub={`${n.ip} · ${n.status}${n.taint ? ' · taint' : ''}`}
              tone={n.alive ? 'kernel' : 'danger'}
              active={h(`n${i}`)}
              dashed={!n.alive}
            >
              <rect x={12} y={48} width={barW} height={10} rx={4} style={{ fill: 'var(--panel-2)', stroke: 'var(--line-2)' }} />
              <rect x={12} y={48} width={baseW} height={10} rx={4} className="tone-muted" style={{ fill: 'var(--tone)', opacity: 0.55 }} />
              {oursW > 0 && <rect x={12 + baseW} y={48} width={oursW} height={10} className="tone-app" style={{ fill: 'var(--tone)' }} />}
              <text x={12} y={76} className="label" fontSize={13}>
                CPU requests {usedNow}m / {n.alloc}m
              </text>
              {pods.map((p, k) => {
                const tone: Tone = !n.alive ? 'danger' : PHASE_TONE[p.phase];
                const label = !n.alive
                  ? `${p.short} · ? (node chết)`
                  : `${p.short} · ${p.phase}${showIp && p.ip && p.phase === 'Running' ? ` · ${p.ip}` : ''}`;
                return (
                  <g key={p.short} className={`tone-${tone}`}>
                    <rect
                      x={12}
                      y={112 + k * 28}
                      width={barW}
                      height={24}
                      rx={6}
                      style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.5, strokeDasharray: p.phase === 'Terminating' ? '4 3' : undefined }}
                    />
                    <text x={20} y={128 + k * 28} className="mono" fontSize={11}>
                      {label}
                    </text>
                  </g>
                );
              })}
            </Box>
            <Pill x={g.x + 12} y={NODE_Y + 84} text="kubelet" tone={n.alive ? 'kernel' : 'danger'} solid={n.alive} />
            <Pill x={g.x + 12 + textWidth('kubelet') + 20} y={NODE_Y + 84} text="containerd" tone={n.alive ? 'kernel' : 'danger'} />
            {n.mark && <Pill x={g.x + g.w - 10 - (textWidth(n.mark.text) + 14)} y={NODE_Y + 6} text={n.mark.text} tone={n.mark.tone} solid />}
          </g>
        );
      })}

      {s.pkt && <Packet key={s.pkt.key} x={at(s.pkt.at)[0]} y={at(s.pkt.at)[1]} layers={s.pkt.layers} caption={s.pkt.caption} />}

      {/* Terminal */}
      <Html x={16} y={462} w={928} h={76}>
        <div
          style={{
            height: '100%',
            background: 'var(--panel-2)',
            border: '1.5px solid var(--line-2)',
            borderRadius: 8,
            padding: '3px 10px',
            fontFamily: 'var(--mono)',
            fontSize: 12,
            lineHeight: 1.4,
            whiteSpace: 'pre',
            overflow: 'hidden',
          }}
        >
          {s.term.join('\n')}
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần Kubernetes?</h2>
      <p>
        Với vài container trên một máy, <code>docker compose</code> là đủ (bài <a href="#/lesson/docker-compose">Docker Compose</a>). Khi có
        hàng chục máy và hàng trăm container, bạn cần ai đó trả lời liên tục: container này nên chạy ở máy nào? Máy chết thì sao? Deploy bản
        mới thế nào để không gián đoạn? Kubernetes là hệ thống làm việc đó, dựa trên một ý tưởng: <b>bạn khai báo trạng thái mong muốn, các
        vòng điều khiển liên tục kéo thực tế về khớp với nó</b>.
      </p>

      <h2>Các thành phần</h2>
      <table>
        <thead>
          <tr>
            <th>Thành phần</th>
            <th>Chạy ở</th>
            <th>Việc của nó</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>kube-apiserver</td>
            <td>control plane</td>
            <td>REST API + watch; authn, authz, admission; thành phần duy nhất đọc/ghi etcd. Stateless, chạy nhiều bản sau LB.</td>
          </tr>
          <tr>
            <td>etcd</td>
            <td>control plane</td>
            <td>Kho key-value nhất quán mạnh (Raft). Mất etcd là mất cluster: phải backup.</td>
          </tr>
          <tr>
            <td>kube-scheduler</td>
            <td>control plane</td>
            <td>Chọn node cho pod Pending: lọc (filter) rồi chấm điểm (score), cuối cùng ghi binding.</td>
          </tr>
          <tr>
            <td>kube-controller-manager</td>
            <td>control plane</td>
            <td>Chứa nhiều controller: Deployment, ReplicaSet, Node lifecycle, Endpoints, Job, ServiceAccount…</td>
          </tr>
          <tr>
            <td>kubelet</td>
            <td>mỗi node</td>
            <td>Watch pod được giao cho node, gọi runtime qua CRI, chạy probe, báo trạng thái, gửi Lease mỗi 10s.</td>
          </tr>
          <tr>
            <td>containerd / CRI-O</td>
            <td>mỗi node</td>
            <td>Kéo image, tạo sandbox (pause + namespace), chạy container bằng runc.</td>
          </tr>
          <tr>
            <td>kube-proxy, CNI</td>
            <td>mỗi node</td>
            <td>Mạng: CNI cấp IP cho pod, kube-proxy dựng quy tắc iptables/IPVS cho Service.</td>
          </tr>
        </tbody>
      </table>

      <h2>Mô hình watch + reconcile</h2>
      <p>
        Không thành phần nào gọi trực tiếp thành phần khác. Mỗi controller mở một kết nối <b>watch</b> tới API server (HTTP streaming), nhận sự
        kiện ADDED/MODIFIED/DELETED, rồi chạy hàm reconcile: đọc mong muốn (<code>spec</code>), đọc thực tế (<code>status</code>, các object
        con), sửa phần chênh lệch. Thiết kế này có vài hệ quả hay:
      </p>
      <ul>
        <li>
          <b>Level-triggered</b>, không phải edge-triggered: controller không cần nhớ "đã xảy ra sự kiện gì", chỉ cần nhìn trạng thái hiện tại.
          Lỡ mất một sự kiện hay khởi động lại thì lần reconcile sau vẫn đúng.
        </li>
        <li>Các thành phần độc lập: scheduler chết thì pod mới chờ Pending, pod đang chạy không hề hấn gì.</li>
        <li>
          Bạn có thể viết controller của riêng mình (Operator) cho tài nguyên tự định nghĩa (CRD), ví dụ một <code>PostgresCluster</code>.
        </li>
      </ul>

      <h2>Chuyện gì xảy ra khi node chết?</h2>
      <ol>
        <li>kubelet ngừng gia hạn Lease (mỗi 10s).</li>
        <li>
          Sau <code>node-monitor-grace-period</code> (~40–50s) node bị đánh dấu Unknown/NotReady, gắn taint <code>unreachable:NoExecute</code>;
          pod bị đặt Ready=False nên rời khỏi Service.
        </li>
        <li>
          Hết <code>tolerationSeconds</code> (mặc định 300s) pod bị evict. Controller của pod (ReplicaSet…) tạo pod thay thế; scheduler đặt nó lên
          node còn sống.
        </li>
        <li>
          StatefulSet thì cẩn thận hơn: nó <b>không</b> tạo pod cùng tên khi pod cũ còn Terminating, để tránh hai bản cùng ghi một volume.
          Cần xác nhận node đã chết thật (xoá Node object) mới tiếp tục.
        </li>
      </ol>

      <h2>Lỗi hay gặp / hiểu nhầm</h2>
      <ul>
        <li>
          "<code>kubectl apply</code> thành công nghĩa là app đã chạy." Sai: nó chỉ nghĩa là object đã vào etcd. Dùng{' '}
          <code>kubectl rollout status</code> hoặc <code>kubectl wait</code> để chờ thật sự sẵn sàng.
        </li>
        <li>
          Không khai báo <code>resources.requests</code>: scheduler coi như pod cần 0 CPU, nhồi quá nhiều pod vào một node, rồi tất cả cùng chậm.
        </li>
        <li>Chạy Pod trần (không Deployment): node chết là mất luôn.</li>
        <li>Cluster không chừa chỗ trống: mất một node là pod thay thế kẹt Pending. Tính dung lượng theo N+1.</li>
        <li>Chỉ có 1 bản sao etcd / control plane: chết là không ai sửa được gì (pod đang chạy vẫn chạy, nhưng không tự hồi phục).</li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Các thành phần control plane (cluster tự dựng bằng kubeadm)
kubectl get pods -n kube-system -o wide

# Xem đường đi của một pod qua các Events
kubectl describe pod <tên-pod>
kubectl get events --sort-by=.lastTimestamp

# Watch thay đổi trực tiếp, giống cách controller làm
kubectl get pods -w
kubectl get --raw '/api/v1/namespaces/default/pods?watch=1'

# Nhịp tim của node
kubectl get lease -n kube-node-lease

# Vì sao pod Pending?
kubectl describe pod <tên-pod> | grep -A3 FailedScheduling

# Trên node: kubelet và containerd đang làm gì
journalctl -u kubelet -f
crictl pods; crictl ps; crictl images`}</code>
      </pre>
      <p>
        Đọc tiếp: <a href="#/lesson/k8s-deployment">Deployment, Service & rolling update</a>,{' '}
        <a href="#/lesson/k8s-ingress-hpa">Ingress, probe & HPA</a>, <a href="#/lesson/raft">Raft</a> (cách etcd đồng thuận).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'k8s-architecture',
  section: 'infra',
  order: 744,
  level: 'Middle',
  title: 'Kiến trúc Kubernetes',
  short: 'Kiến trúc Kubernetes',
  summary: 'Control plane (API server, etcd, scheduler, controller) và node (kubelet, container runtime). Một pod được tạo ra thế nào.',
  code: [
    { name: 'deploy.yaml', lang: 'text', source: DEPLOY_YAML, caption: 'Manifest bạn viết' },
    { name: 'kubectl.sh', lang: 'shell', source: KUBECTL, caption: 'Lệnh và output thật' },
    { name: 'reconcile.go', lang: 'text', source: RECONCILE, caption: 'Bên trong: controller, scheduler, kubelet (giả mã kiểu Go)' },
  ],
  inputs: [
    {
      key: 'scenario',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'create', label: 'Tạo Deployment (và tự xoá 1 pod)' },
        { value: 'nodefail', label: 'Deployment + một node chết' },
        { value: 'barepod', label: 'Pod "trần" (kubectl run) + node chết' },
      ],
    },
    { key: 'nodes', label: 'Số worker node', type: 'range', min: 2, max: 4, step: 1, hint: 'node-1 gần đầy, node-4 có taint GPU' },
  ],
  defaults: { scenario: 'create', nodes: 3 },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'kubectl / request / pod của bạn' },
    { tone: 'net', label: 'Control plane' },
    { tone: 'dns', label: 'etcd' },
    { tone: 'kernel', label: 'Worker node, kubelet' },
    { tone: 'ok', label: 'Running / đạt' },
    { tone: 'danger', label: 'Node chết / bị loại / Terminating' },
    { tone: 'hw', label: 'Registry image' },
  ],
};

export default lesson;
