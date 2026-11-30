import type { ReactNode } from 'react';
import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage, Wire, textWidth, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Ver = 'v1' | 'v2';
type PodSt = 'Creating' | 'NotReady' | 'Ready' | 'Crash' | 'Terminating';
type Where = 'client' | 'ipt' | 'svc' | 'deploy' | `p${number}`;

interface Pod {
  id: string;
  ver: Ver;
  ip: string;
  slot: number;
  st: PodSt;
  restarts: number;
}
interface S {
  pods: Pod[];
  rep: Record<Ver, number>;
  v2rs: boolean;
  newVer: Ver;
  image: Ver;
  rev: number;
  eps: string[];
  svcOn: boolean;
  iptOn: boolean;
  pkt: null | { key: string; at: Where; layers: PacketLayer[]; caption?: string };
  hl: string[];
  iptHl: number;
  hist: { id: string; to: string; tone: Tone }[];
  status: [string, Tone];
  surge: number;
  unavail: number;
}

const HASH: Record<Ver, string> = { v1: '6c8f9', v2: '7d4b2' };
const VTONE: Record<Ver, Tone> = { v1: 'app', v2: 'dns' };
const SVC_IP = '10.96.12.40';
const REPLICAS = 3;

const DEPLOY_YAML = `# deploy.yaml: Deployment + Service (giá trị strategy lấy theo Inputs)
apiVersion: apps/v1
kind: Deployment
metadata: { name: api }
spec:
  replicas: 3
  selector:
    matchLabels: { app: api }
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxSurge: 1             # được tạo DƯ tối đa 1 pod
      maxUnavailable: 0       # không được THIẾU pod sẵn sàng nào
  progressDeadlineSeconds: 600
  revisionHistoryLimit: 10    # giữ ReplicaSet cũ để rollback
  template:
    metadata:
      labels: { app: api }    # + pod-template-hash do controller tự gắn
    spec:
      containers:
        - name: api
          image: ghcr.io/shop/api:v1
          readinessProbe:
            httpGet: { path: /healthz, port: 8080 }
            periodSeconds: 5
---
apiVersion: v1
kind: Service
metadata: { name: api }
spec:
  type: ClusterIP
  selector: { app: api }      # chọn pod theo NHÃN, không theo tên
  ports:
    - port: 80
      targetPort: 8080
`;

const KUBECTL = `$ kubectl set image deployment/api api=ghcr.io/shop/api:v2
deployment.apps/api image updated

$ kubectl rollout status deployment/api
Waiting for deployment "api" rollout to finish: 1 out of 3 new replicas have been updated...
Waiting for deployment "api" rollout to finish: 1 old replicas are pending termination...
deployment "api" successfully rolled out

$ kubectl get rs -l app=api
NAME            DESIRED   CURRENT   READY
api-6c8f9       0         0         0        # v1: giữ lại để rollback
api-7d4b2       3         3         3        # v2

$ kubectl get endpointslices -l kubernetes.io/service-name=api
NAME        ADDRESSTYPE   PORTS   ENDPOINTS
api-x7k2p   IPv4          8080    10.244.1.5,10.244.2.8,10.244.3.4

# trên một node bất kỳ: luật NAT do kube-proxy ghi
$ iptables-save -t nat | grep KUBE
-A KUBE-SERVICES -d 10.96.12.40/32 -p tcp --dport 80 -j KUBE-SVC-API
-A KUBE-SVC-API -m statistic --mode random --probability 0.33333 -j KUBE-SEP-1
-A KUBE-SVC-API -m statistic --mode random --probability 0.50000 -j KUBE-SEP-2
-A KUBE-SVC-API -j KUBE-SEP-3
-A KUBE-SEP-1 -p tcp -j DNAT --to-destination 10.244.1.5:8080

$ kubectl rollout undo deployment/api          # quay về revision trước
deployment.apps/api rolled back
`;

const ROLLING_JS = `// rolling.go: Deployment controller, nhánh RollingUpdate (giả mã kiểu Go, như mã nguồn Kubernetes)
func reconcile(d *Deployment) {
	newRS := findOrCreateRS(d, hash(d.Spec.Template)) // template đổi → RS mới
	oldRS := otherRS(d)
	maxTotal := d.Spec.Replicas + d.Spec.Strategy.MaxSurge
	minAvailable := d.Spec.Replicas - d.Spec.Strategy.MaxUnavailable

	// 1. tăng RS mới, tổng số pod không vượt maxTotal
	total := newRS.Spec.Replicas + oldRS.Spec.Replicas
	up := min(maxTotal-total, d.Spec.Replicas-newRS.Spec.Replicas)
	if up > 0 { scale(newRS, newRS.Spec.Replicas+up) }

	// 2. giảm RS cũ, số pod sẵn sàng không tụt dưới minAvailable
	newUnavailable := newRS.Spec.Replicas - newRS.Status.ReadyReplicas
	down := min(total+max(up, 0)-minAvailable-newUnavailable, oldRS.Spec.Replicas)
	if down > 0 { scale(oldRS, oldRS.Spec.Replicas-down) }

	// 3. không làm gì được nữa: chờ pod mới Ready (informer sẽ gọi lại hàm này)
	if time.Since(d.Status.LastProgress) > d.Spec.ProgressDeadline {
		setCondition(d, "Progressing", false, "ProgressDeadlineExceeded") }
}

// EndpointSlice controller: Service chỉ trỏ tới pod đang Ready
informer.OnChange([]string{"pods", "services"}, func() {
	for _, svc := range services {
		pods := listPods(svc.Spec.Selector) // app=api, mọi version
		writeEndpointSlice(svc, filter(pods, func(p Pod) bool { return p.Ready && !p.Terminating }))
	}
})
`;

const IPS: Record<Ver, string[]> = {
  v1: ['10.244.1.5', '10.244.2.8', '10.244.3.4', '10.244.1.12', '10.244.2.14', '10.244.3.13'],
  v2: ['10.244.1.9', '10.244.2.11', '10.244.3.7'],
};
const IDS: Record<Ver, string[]> = {
  v1: ['k2m', 'p7q', 'w4z', 'h1c', 'j5v', 'm9s'],
  v2: ['b8n', 'd3r', 'f6t'],
};

function build(inputs: Record<string, unknown>) {
  const surgeIn = Math.max(0, Math.min(2, Number(inputs.surge ?? 1)));
  const unavailIn = Math.max(0, Math.min(2, Number(inputs.unavail ?? 0)));
  const crash = Boolean(inputs.crash ?? false);
  const invalid = surgeIn === 0 && unavailIn === 0;
  const surge = surgeIn;
  const unavail = invalid ? 1 : unavailIn;

  const r = recorder<S>({
    pods: [0, 1, 2].map((i) => ({ id: IDS.v1[i], ver: 'v1', ip: IPS.v1[i], slot: i, st: 'Ready', restarts: 0 })),
    rep: { v1: 3, v2: 0 },
    v2rs: false,
    newVer: 'v1',
    image: 'v1',
    rev: 1,
    eps: [],
    svcOn: false,
    iptOn: false,
    pkt: null,
    hl: [],
    iptHl: -1,
    hist: [],
    status: ['ổn định: 3/3 ready', 'ok'],
    surge,
    unavail: unavailIn,
  });
  const s = r.state;
  const used = { v1: 3, v2: 0 };

  /* ---------- tiện ích ---------- */
  const podAt = (p: Pod) => `p${p.slot}` as Where;
  const byId = (id: string) => s.pods.find((p) => p.id === id)!;
  const readyCount = () => s.pods.filter((p) => p.st === 'Ready').length;
  const readyOf = (v: Ver) => s.pods.filter((p) => p.ver === v && p.st === 'Ready').length;
  const syncEps = () => {
    s.eps = s.pods
      .filter((p) => p.st === 'Ready')
      .sort((a, b) => a.slot - b.slot)
      .map((p) => p.id);
  };
  const freeSlot = () => {
    for (let i = 0; i < 6; i++) if (!s.pods.some((p) => p.slot === i)) return i;
    return 5;
  };
  const newPod = (v: Ver) => {
    const k = used[v]++;
    const p: Pod = { id: IDS[v][k % IDS[v].length], ver: v, ip: IPS[v][k % IPS[v].length], slot: freeSlot(), st: 'Creating', restarts: 0 };
    s.pods.push(p);
    return p;
  };
  let minReady = REPLICAS;
  const setStatus = () => {
    const minA = REPLICAS - unavail;
    const rc = readyCount();
    minReady = Math.min(minReady, rc);
    const total = s.pods.filter((p) => p.st !== 'Terminating').length;
    s.status = [`${total} pod · ${rc} ready (tối thiểu ${minA})`, rc < REPLICAS ? (rc < minA ? 'danger' : 'kernel') : 'ok'];
  };

  let reqN = 0;
  const PICK = [0, 2, 1, 1, 0, 2, 1, 0, 2, 2, 0, 1];
  /** Một request mới: iptables chọn ngẫu nhiên 1 endpoint. */
  const pickEp = () => {
    const k = PICK[reqN % PICK.length] % Math.max(1, s.eps.length);
    reqN++;
    return { idx: k, pod: byId(s.eps[k]) };
  };

  /* ---------- 0. Deployment v1 ---------- */
  r.step(
    {
      title: 'Deployment api: 3 pod v1 đang chạy',
      note: (
        <>
          <p>
            Ta có Deployment <code>api</code> với <code>replicas: 3</code>. Như bài <a href="#/lesson/k8s-architecture">Kiến trúc Kubernetes</a>, nó
            tạo một <b>ReplicaSet</b> (<code>api-{HASH.v1}</code>), ReplicaSet tạo 3 pod. Mỗi pod có IP riêng trong mạng pod (
            <code>10.244.x.x</code>) và nằm rải trên 3 node.
          </p>
          <p>
            Ba tầng này chia việc rõ ràng: <b>ReplicaSet</b> chỉ lo "luôn đủ N pod giống hệt nhau", <b>Deployment</b> lo chuyện{' '}
            <i>đổi phiên bản</i> bằng cách điều khiển nhiều ReplicaSet.
          </p>
        </>
      ),
      code: 'deploy.yaml:2-8',
      log: log.os('deployment/api: 3/3 ready (rs api-6c8f9)'),
    },
    () => {
      syncEps();
      s.hl = ['deploy', 'rs-v1'];
    },
  );

  r.step(
    {
      title: 'Nhãn: thứ nối mọi thứ với nhau',
      note: (
        <>
          <p>
            Mỗi pod mang hai nhãn: <code>app=api</code> (từ template của bạn) và <code>pod-template-hash={HASH.v1}</code> (controller tự gắn,
            là hash của template). ReplicaSet chọn pod bằng <b>cả hai</b> nhãn, nên nó chỉ đếm pod của đúng phiên bản mình.
          </p>
          <p>
            Kubernetes không nối object bằng tên hay ID mà bằng <b>label selector</b>. Hiểu điều này là hiểu được vì sao lát nữa Service gửi
            traffic cho cả v1 lẫn v2 trong lúc rollout.
          </p>
        </>
      ),
      code: 'deploy.yaml:16-18',
      log: log.app('labels: app=api, pod-template-hash=6c8f9'),
    },
    () => {
      s.hl = ['rs-v1', 'p0', 'p1', 'p2'];
    },
  );

  r.step(
    {
      title: `Service: một địa chỉ ổn định ${SVC_IP}`,
      note: (
        <>
          <p>
            Pod sinh ra rồi chết đi, IP đổi liên tục; client không thể nhớ IP pod. <b>Service</b> cho một địa chỉ cố định:{' '}
            <code>ClusterIP {SVC_IP}</code> và tên DNS <code>api.default.svc.cluster.local</code> (gọn là <code>api</code>).
          </p>
          <p>
            Service chọn pod theo <code>selector: app=api</code>. <b>EndpointSlice controller</b> liên tục ghi danh sách IP của các pod khớp
            nhãn <b>và đang Ready</b> vào object EndpointSlice. Bảng trong hộp Service chính là danh sách đó.
          </p>
          <p className="muted">
            ClusterIP là IP <b>ảo</b>: không có máy nào, không có card mạng nào mang địa chỉ này. Ping nó không trả lời.
          </p>
        </>
      ),
      code: 'deploy.yaml:27-35',
      log: [log.os(`service/api ClusterIP ${SVC_IP}:80`), log.os('endpointslice api: 3 ready endpoints')],
    },
    () => {
      s.svcOn = true;
      s.hl = ['svc'];
    },
  );

  r.step(
    {
      title: 'kube-proxy biến Service thành luật iptables',
      note: (
        <>
          <p>
            Trên <b>mọi</b> node, <code>kube-proxy</code> watch Service và EndpointSlice rồi ghi luật NAT vào kernel (chế độ iptables; ngoài ra
            có IPVS, nftables, hoặc eBPF với Cilium). Gói tin gửi tới <code>{SVC_IP}:80</code> được nhảy vào chuỗi <code>KUBE-SVC-API</code>.
          </p>
          <p>
            Chuỗi này chọn endpoint bằng xác suất: luật 1 khớp với xác suất <b>1/3</b>; nếu trượt, luật 2 khớp với <b>1/2</b> (của 2/3 còn
            lại = 1/3); luật cuối lấy phần còn lại (1/3). Kết quả: mỗi pod nhận đều 1/3 số <b>kết nối</b> mới.
          </p>
        </>
      ),
      code: 'kubectl.sh:18-23',
      log: log.os('kube-proxy: sync iptables KUBE-SVC-API (3 endpoints)'),
    },
    () => {
      s.iptOn = true;
      s.hl = ['svc', 'ipt'];
    },
  );

  /* ---------- 1. Request đầu tiên chi tiết ---------- */
  r.step(
    {
      title: 'Client gọi http://api/orders',
      note: (
        <>
          <p>
            Một pod khác (web) gọi <code>http://api/orders</code>. CoreDNS trả về <code>{SVC_IP}</code>. Client gửi gói SYN tới{' '}
            <code>{SVC_IP}:80</code> như gửi tới một máy bình thường.
          </p>
          <p>
            Gói tin chưa rời node của client: ngay ở hook <code>PREROUTING/OUTPUT</code> của netfilter trong kernel, nó gặp luật{' '}
            <code>KUBE-SERVICES</code>. Không có "máy Service" nào ở giữa; việc chia tải xảy ra ngay trong kernel của node gửi.
          </p>
        </>
      ),
      code: 'kubectl.sh:20',
      log: [log.net(`DNS api.default.svc → ${SVC_IP}`), log.net(`SYN → ${SVC_IP}:80`)],
    },
    () => {
      s.pkt = { key: 'r1', at: 'client', layers: [{ text: `→ ${SVC_IP}:80`, tone: 'net' }, { text: 'GET /orders', tone: 'app' }] };
      s.hl = ['client'];
    },
  );
  {
    const { idx, pod } = pickEp();
    r.step(
      {
        title: `iptables DNAT: kết nối này đi tới ${pod.id}`,
        note: (
          <>
            <p>
              Luật xác suất chọn endpoint số {idx + 1}: địa chỉ đích bị đổi (DNAT) từ <code>{SVC_IP}:80</code> thành <code>{pod.ip}:8080</code>.
              Gói tin đi thẳng tới pod qua mạng pod (CNI).
            </p>
            <p>
              <b>conntrack</b> ghi nhớ lựa chọn này: mọi gói sau của <i>cùng kết nối</i> đều tới {pod.id}, và gói trả lời được đổi ngược địa
              chỉ nguồn về {SVC_IP}. Client không hề biết pod nào đã trả lời.
            </p>
          </>
        ),
        code: 'kubectl.sh:21-24',
        log: log.net(`DNAT ${SVC_IP}:80 → ${pod.ip}:8080 (${pod.id})`),
      },
      () => {
        s.iptHl = idx;
        s.pkt = { key: 'r1', at: podAt(pod), layers: [{ text: `→ ${pod.ip}`, tone: 'net' }, { text: 'GET /orders', tone: 'app' }] };
        s.hist.push({ id: 'c1', to: pod.id, tone: VTONE[pod.ver] });
        s.hl = ['ipt', podAt(pod)];
      },
    );
  }
  {
    const picks = [pickEp(), pickEp(), pickEp()];
    r.step(
      {
        title: 'Thêm 3 kết nối: chia đều theo xác suất',
        note: (
          <>
            <p>
              Ba kết nối mới lần lượt tới {picks.map((p) => p.pod.id).join(', ')}. Đây là ngẫu nhiên, không phải round robin: về lâu dài mỗi pod
              nhận khoảng 1/3, nhưng vài kết nối liên tiếp có thể trúng cùng một pod.
            </p>
            <p>
              Lưu ý quan trọng: kube-proxy chia <b>kết nối</b>, không chia <b>request</b>. Một client dùng keep-alive (HTTP/1.1) hoặc HTTP/2,
              gRPC gửi hàng nghìn request trên một kết nối thì tất cả đổ vào một pod. Cần load balancing ở tầng L7 (client-side, service mesh)
              cho trường hợp đó, xem bài <a href="#/lesson/load-balancing">Load balancing</a>.
            </p>
          </>
        ),
        code: 'kubectl.sh:21-23',
        log: log.net(`3 conn → ${picks.map((p) => p.pod.id).join(', ')}`),
      },
      () => {
        const last = picks[picks.length - 1];
        s.iptHl = last.idx;
        s.pkt = { key: 'r4', at: podAt(last.pod), layers: [{ text: 'GET /orders', tone: 'app' }] };
        picks.forEach((p, i) => s.hist.push({ id: `c${i + 2}`, to: p.pod.id, tone: VTONE[p.pod.ver] }));
        s.hl = ['ipt', ...picks.map((p) => podAt(p.pod))];
      },
    );
  }

  /* ---------- 2. Rolling update ---------- */
  if (invalid) {
    r.step(
      {
        title: 'maxSurge = 0 và maxUnavailable = 0: API server từ chối',
        note: (
          <>
            <p>
              Bạn yêu cầu: không được tạo dư pod nào <b>và</b> không được thiếu pod nào. Không có cách nào thay pod mà thoả cả hai, nên validation
              của API server trả lỗi ngay:
            </p>
            <p>
              <code>spec.strategy.rollingUpdate.maxUnavailable: Invalid value: 0: may not be 0 when maxSurge is 0</code>
            </p>
            <p>Ta sửa thành <code>maxUnavailable: 1</code> rồi apply lại.</p>
          </>
        ),
        code: 'deploy.yaml:11-13',
        log: log.warn('422 Unprocessable Entity: maxUnavailable may not be 0 when maxSurge is 0'),
      },
      () => {
        s.pkt = null;
        s.iptHl = -1;
        s.unavail = 1;
        s.hl = ['deploy'];
      },
    );
  }

  r.step(
    {
      title: 'kubectl set image: bắt đầu rollout v2',
      note: (
        <>
          <p>
            Đổi image thành <code>api:v2</code> làm template của Deployment thay đổi, hash mới là <code>{HASH.v2}</code>. Deployment controller tạo{' '}
            <b>ReplicaSet mới</b> <code>api-{HASH.v2}</code> với 0 pod; ReplicaSet cũ vẫn giữ 3. Revision tăng lên 2.
          </p>
          <p>
            Rollout sẽ chuyển dần pod từ RS cũ sang RS mới, trong hai giới hạn tính từ <code>replicas = {REPLICAS}</code>:
          </p>
          <ul>
            <li>
              Tổng số pod tối đa = 3 + maxSurge = <b>{REPLICAS + surge}</b>.
            </li>
            <li>
              Số pod Ready tối thiểu = 3 − maxUnavailable = <b>{REPLICAS - unavail}</b>.
            </li>
          </ul>
        </>
      ),
      code: 'kubectl.sh:1-2',
      log: [log.app('$ kubectl set image deployment/api api=ghcr.io/shop/api:v2'), log.os(`deployment-controller: new rs api-${HASH.v2} (rev 2)`)],
    },
    () => {
      s.pkt = null;
      s.iptHl = -1;
      s.image = 'v2';
      s.rev = 2;
      s.v2rs = true;
      s.newVer = 'v2';
      s.unavail = unavail;
      setStatus();
      s.hl = ['deploy', 'rs-v2'];
    },
  );

  /** Chạy các vòng rolling update từ RS cũ sang RS mới. Trả về true nếu xong, false nếu kẹt. */
  const rollout = (nv: Ver, phase: 'update' | 'rollback'): boolean => {
    const ov: Ver = nv === 'v1' ? 'v2' : 'v1';
    const isCrash = (v: Ver) => crash && v === 'v2';
    let shownMixed = false;
    let shownCrashReq = false;
    for (let round = 1; round <= 8; round++) {
      const maxTotal = REPLICAS + surge;
      const minA = REPLICAS - unavail;
      // 1. scale up
      let total = s.rep[nv] + s.rep[ov];
      const up1 = Math.max(0, Math.min(maxTotal - total, REPLICAS - s.rep[nv]));
      // 2. scale down
      const newUnavail = s.rep[nv] + up1 - readyOf(nv);
      total += up1;
      const down = Math.max(0, Math.min(total - minA - newUnavail, s.rep[ov]));
      // 3. scale up lần nữa nếu vừa giảm
      const up2 = Math.max(0, Math.min(maxTotal - (total - down), REPLICAS - s.rep[nv] - up1));
      const up = up1 + up2;

      if (up === 0 && down === 0) {
        const done = s.rep[ov] === 0 && readyOf(nv) === REPLICAS;
        return done;
      }

      const newPods: Pod[] = [];
      const killed: Pod[] = [];
      const ups = (v: number) => (v > 0 ? `RS ${nv} +${v}` : '');
      const parts = [ups(up1), down > 0 ? `RS ${ov} −${down}` : '', up2 > 0 ? `RS ${nv} +${up2}` : ''].filter(Boolean).join(', ');
      r.step(
        {
          title: `${phase === 'rollback' ? 'Rollback' : 'Rollout'} vòng ${round}: ${parts}`,
          note: (
            <>
              <p>
                Controller tính (RS mới = {nv}, RS cũ = {ov}):
              </p>
              <ul>
                <li>
                  Tăng RS mới: tối đa {maxTotal} pod, đang có {s.rep[nv] + s.rep[ov]} → được tạo thêm <b>{up1}</b>.
                </li>
                <li>
                  Giảm RS cũ: tổng {total} − tối thiểu Ready {minA} − pod mới chưa Ready {newUnavail} = {total - minA - newUnavail} → xoá{' '}
                  <b>{down}</b> pod {ov}.
                </li>
                {up2 > 0 && (
                  <li>
                    Vừa xoá bớt nên còn chỗ: tạo thêm <b>{up2}</b> pod {nv}.
                  </li>
                )}
              </ul>
              {down > 0 && (
                <p>
                  Pod cũ bị xoá chuyển sang <b>Terminating</b> và bị rút khỏi EndpointSlice <b>ngay lập tức</b>, nên không nhận kết nối mới;
                  kết nối đang dở vẫn được xử lý nốt trong thời gian ân hạn (bài <a href="#/lesson/graceful-shutdown">Graceful shutdown</a>).
                </p>
              )}
              {round === 1 && phase === 'update' && unavail > 0 && down > 0 && (
                <p className="muted">
                  maxUnavailable = {unavail} cho phép giết pod cũ <i>trước khi</i> pod mới sẵn sàng: rollout nhanh hơn, không cần thêm tài
                  nguyên, nhưng tạm thời cluster chỉ còn {readyCount() - down} pod phục vụ.
                </p>
              )}
            </>
          ),
          code: down > 0 ? 'rolling.go:8-16' : 'rolling.go:8-11',
          log: [
            log.os(`scale rs api-${HASH[nv]} → ${s.rep[nv] + up}, rs api-${HASH[ov]} → ${s.rep[ov] - down}`),
            ...(down > 0 ? [log.warn(`${down} pod ${ov} Terminating, rút khỏi endpoints`)] : []),
          ],
        },
        () => {
          s.pkt = null;
          s.iptHl = -1;
          s.rep[nv] += up;
          s.rep[ov] -= down;
          // chọn pod cũ để xoá: pod không Ready trước, rồi slot lớn nhất
          const cands = s.pods
            .filter((p) => p.ver === ov && p.st !== 'Terminating')
            .sort((a, b) => Number(a.st === 'Ready') - Number(b.st === 'Ready') || b.slot - a.slot);
          for (let k = 0; k < down; k++) {
            cands[k].st = 'Terminating';
            killed.push(cands[k]);
          }
          syncEps();
          for (let k = 0; k < up; k++) newPods.push(newPod(nv));
          setStatus();
          s.hl = [`rs-${nv}`, `rs-${ov}`, ...newPods.map(podAt), ...killed.map(podAt)];
        },
      );

      // Tiến triển: pod mới chạy, pod cũ biến mất
      const crashing = isCrash(nv) && up > 0;
      r.step(
        {
          title: crashing
            ? `Pod ${nv} mới khởi động… rồi crash`
            : newPods.length
              ? `Readiness probe OK: ${newPods.map((p) => p.id).join(', ')} vào endpoints`
              : `Pod ${ov} cũ đã tắt hẳn`,
          note: crashing ? (
            <>
              <p>
                Container v2 khởi động rồi thoát với lỗi (thiếu biến môi trường <code>DATABASE_URL</code> chẳng hạn). kubelet khởi động lại nó
                với thời gian chờ tăng dần 10s, 20s, 40s… tới 5 phút: trạng thái <b>CrashLoopBackOff</b>.
              </p>
              <p>
                Vì readiness probe chưa bao giờ thành công, pod v2 <b>không bao giờ</b> được đưa vào EndpointSlice. Không người dùng nào bị
                gửi tới nó. Đây là lý do readiness probe là thứ bắt buộc chứ không phải tuỳ chọn.
              </p>
            </>
          ) : (
            <>
              {newPods.length > 0 && (
                <p>
                  Pod {nv} mới: kéo image, chạy container (<b>Running</b> nhưng chưa Ready). Mỗi 5 giây kubelet gọi{' '}
                  <code>GET /healthz</code>; khi trả 200, pod thành <b>Ready</b>. EndpointSlice controller thêm IP của nó, kube-proxy trên mọi
                  node cập nhật iptables: bảng xác suất giờ có {readyCount() + newPods.length} dòng.
                </p>
              )}
              {killed.length > 0 && <p>Pod cũ {killed.map((p) => p.id).join(', ')} đã xử lý xong và thoát; object pod bị xoá.</p>}
              <p className="muted">
                Mỗi lần số pod Ready thay đổi, watch gọi lại Deployment controller, và nó tính vòng tiếp theo.
              </p>
            </>
          ),
          code: crashing ? 'deploy.yaml:22-25' : 'rolling.go:23-29',
          log: crashing
            ? [log.warn(`${newPods.map((p) => p.id).join(', ')}: Back-off restarting failed container`), log.os('readiness: chưa Ready → không vào endpoints')]
            : [
                ...(newPods.length ? [log.ok(`${newPods.map((p) => p.id).join(', ')} Ready → endpointslice`)] : []),
                ...(killed.length ? [log.os(`${killed.map((p) => p.id).join(', ')} terminated`)] : []),
              ],
        },
        () => {
          s.pods = s.pods.filter((p) => p.st !== 'Terminating');
          for (const p of s.pods) {
            if (p.st === 'Creating') {
              if (isCrash(p.ver)) {
                p.st = 'Crash';
                p.restarts = 1;
              } else p.st = 'Ready';
            } else if (p.st === 'Crash') p.restarts += 2;
          }
          syncEps();
          setStatus();
          s.hl = [...newPods.map(podAt), 'svc', 'ipt'];
        },
      );

      // Một kết nối giữa chừng rollout
      const mixed = s.pods.some((p) => p.ver === 'v1' && p.st === 'Ready') && s.pods.some((p) => p.ver === 'v2' && p.st === 'Ready');
      if (phase === 'update' && mixed && !shownMixed) {
        shownMixed = true;
        const { idx, pod } = pickEp();
        const { pod: pod2 } = pickEp();
        r.step(
          {
            title: 'Giữa rollout: v1 và v2 cùng nhận traffic',
            note: (
              <>
                <p>
                  Service chọn theo <code>app=api</code>, không quan tâm <code>pod-template-hash</code>, nên cả pod v1 lẫn v2 đều là endpoint.
                  Hai kết nối liên tiếp có thể tới hai phiên bản khác nhau: lần này là <b>{pod.id} ({pod.ver})</b> rồi{' '}
                  <b>{pod2.id} ({pod2.ver})</b>.
                </p>
                <p>
                  Hệ quả thực tế: v2 phải <b>tương thích ngược</b> với v1 trong suốt rollout. Ví dụ đổi tên cột DB thì làm 2 bước (thêm cột mới,
                  deploy, rồi mới xoá cột cũ); API trả về field mới thì client cũ phải bỏ qua được.
                </p>
              </>
            ),
            code: 'deploy.yaml:32',
            log: log.net(`conn → ${pod.id} (${pod.ver}), conn → ${pod2.id} (${pod2.ver})`),
          },
          () => {
            s.iptHl = idx;
            s.pkt = { key: `m${round}`, at: podAt(pod2), layers: [{ text: 'GET /orders', tone: 'app' }] };
            s.hist.push({ id: 'c5', to: pod.id, tone: VTONE[pod.ver] }, { id: 'c6', to: pod2.id, tone: VTONE[pod2.ver] });
            s.hl = ['ipt', podAt(pod), podAt(pod2)];
          },
        );
      }
      if (phase === 'update' && crash && !shownCrashReq) {
        shownCrashReq = true;
        const { idx, pod } = pickEp();
        r.step(
          {
            title: 'Người dùng vẫn được phục vụ bởi pod v1',
            note: (
              <>
                <p>
                  Kết nối mới đi tới <b>{pod.id}</b> ({pod.ver}). iptables chỉ biết các endpoint Ready ({s.eps.length} pod), nên pod đang crash
                  hoàn toàn vô hình với client.
                </p>
                <p>
                  {unavail === 0 ? (
                    <>
                      Nhờ <code>maxUnavailable: 0</code>, chưa có pod v1 nào bị xoá: người dùng không thấy gì bất thường, đủ 3 pod phục vụ.
                    </>
                  ) : (
                    <>
                      Nhưng <code>maxUnavailable: {unavail}</code> đã cho phép xoá pod v1 trước khi v2 sẵn sàng: giờ chỉ còn{' '}
                      <b>{s.eps.length} pod</b> gánh toàn bộ traffic. Bản lỗi không làm sập dịch vụ, nhưng đã làm giảm dung lượng.
                    </>
                  )}
                </p>
              </>
            ),
            code: 'rolling.go:27',
            log: log.net(`conn → ${pod.id} (${pod.ver}); ${s.eps.length} endpoint ready`),
          },
          () => {
            s.iptHl = idx;
            s.pkt = { key: 'cr', at: podAt(pod), layers: [{ text: 'GET /orders', tone: 'app' }] };
            s.hist.push({ id: 'c5', to: pod.id, tone: VTONE[pod.ver] });
            s.hl = ['ipt', podAt(pod)];
          },
        );
      }
    }
    return false;
  };

  const ok = rollout('v2', 'update');

  if (ok) {
    r.step(
      {
        title: 'Rollout xong: 3/3 pod v2',
        note: (
          <>
            <p>
              Controller tính lần nữa: RS mới đủ 3 Ready, RS cũ còn 0, không còn gì để làm. <code>kubectl rollout status</code> in{' '}
              <i>successfully rolled out</i>. Suốt quá trình, số pod Ready không bao giờ dưới {REPLICAS - unavail} và tổng số pod không bao giờ
              vượt {REPLICAS + surge}.
            </p>
            <p>
              Để ý RS <code>api-{HASH.v1}</code> <b>không bị xoá</b>: nó còn đó với 0 pod (giữ tối đa <code>revisionHistoryLimit</code> bản).
            </p>
          </>
        ),
        code: 'kubectl.sh:4-12',
        log: log.ok('deployment "api" successfully rolled out'),
      },
      () => {
        s.pkt = null;
        s.iptHl = -1;
        setStatus();
        s.status = ['xong: 3/3 pod v2 ready', 'ok'];
        s.hl = ['deploy', 'rs-v1', 'rs-v2'];
      },
    );
    r.step(
      {
        title: 'Nếu cần rollback thì sao?',
        note: (
          <>
            <p>
              Giả sử sau 10 phút thấy tỉ lệ lỗi tăng. <code>kubectl rollout undo deployment/api</code> đổi template của Deployment về bản v1. Hash
              lại là <code>{HASH.v1}</code>, RS cũ vẫn còn, nên controller không tạo RS mới mà chạy <b>đúng thuật toán rolling update vừa rồi
              theo chiều ngược lại</b>: tăng RS v1, giảm RS v2, tôn trọng cùng maxSurge/maxUnavailable.
            </p>
            <p>
              Rollback chỉ quay lại <b>pod template</b>. ConfigMap, Secret, schema DB đã đổi thì không quay lại theo. Bật "Bản mới crash" trong
              Inputs để xem một rollback thật.
            </p>
          </>
        ),
        code: 'kubectl.sh:26-27',
        log: log.app('$ kubectl rollout history deployment/api → rev 1 (v1), rev 2 (v2)'),
      },
      () => {
        s.hl = ['rs-v1'];
      },
    );
  } else {
    r.step(
      {
        title: 'Rollout kẹt: không vòng nào tiến thêm được',
        note: (
          <>
            <p>
              Controller tính lại: không được tạo thêm (đã chạm {REPLICAS + surge} pod hoặc RS mới đã đủ) và không được xoá pod cũ (sẽ tụt dưới{' '}
              {REPLICAS - unavail} pod Ready vì pod v2 không bao giờ Ready). Nó đứng chờ.
            </p>
            <p>
              Sau <code>progressDeadlineSeconds</code> (600 giây) không có tiến triển, Deployment nhận điều kiện{' '}
              <code>Progressing=False, reason=ProgressDeadlineExceeded</code> và <code>kubectl rollout status</code> thoát với mã lỗi. Nhưng
              Kubernetes <b>không tự rollback</b>: nó chỉ báo. Pipeline CI/CD hoặc con người phải quyết định.
            </p>
          </>
        ),
        code: 'rolling.go:18-20',
        log: [log.warn('deployment "api" exceeded its progress deadline'), log.warn(`${s.pods.filter((p) => p.st === 'Crash').length} pod v2 CrashLoopBackOff`)],
      },
      () => {
        s.pkt = null;
        s.iptHl = -1;
        s.status = ['kẹt: ProgressDeadlineExceeded', 'danger'];
        for (const p of s.pods) if (p.st === 'Crash') p.restarts = 7;
        s.hl = ['deploy', 'rs-v2'];
      },
    );
    r.step(
      {
        title: 'kubectl rollout undo: quay về v1',
        note: (
          <>
            <p>
              <code>rollout undo</code> đổi template về bản v1 (revision 3 = nội dung của revision 1). Hash lại là <code>{HASH.v1}</code>, nên RS
              cũ trở thành "RS mới". Không tạo RS nào cả, không build lại image: chỉ là chạy lại thuật toán rolling update theo chiều ngược.
            </p>
          </>
        ),
        code: 'kubectl.sh:26-27',
        log: [log.app('$ kubectl rollout undo deployment/api'), log.os(`deployment/api rev 3 = template rs api-${HASH.v1}`)],
      },
      () => {
        s.image = 'v1';
        s.rev = 3;
        s.newVer = 'v1';
        setStatus();
        s.hl = ['deploy', 'rs-v1'];
      },
    );
    rollout('v1', 'rollback');
    r.step(
      {
        title: 'Rollback xong: 3/3 pod v1',
        note: (
          <>
            <p>
              RS v1 lại có 3 pod Ready, RS v2 về 0 (vẫn được giữ lại để điều tra: <code>kubectl logs --previous</code> trên pod cũ trước khi bị
              xoá, hoặc xem <code>kubectl describe</code>).
            </p>
            <p>
              Toàn bộ sự cố, người dùng{' '}
              {minReady >= REPLICAS ? 'không bị ảnh hưởng' : `chỉ thấy giảm dung lượng (lúc thấp nhất còn ${minReady} pod Ready)`}{' '}
              nhờ hai thứ: readiness probe giữ pod lỗi ngoài Service, và rolling update không xoá pod cũ khi pod mới chưa sẵn sàng.
            </p>
          </>
        ),
        code: 'kubectl.sh:9-12',
        log: log.ok('deployment "api" rolled back: 3/3 v1 ready'),
      },
      () => {
        s.pkt = null;
        s.iptHl = -1;
        s.status = ['đã rollback: 3/3 pod v1', 'ok'];
        s.hl = ['deploy', 'rs-v1'];
      },
    );
  }

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            <b>Deployment</b> quản lý phiên bản qua nhiều <b>ReplicaSet</b>; <b>Service</b> chọn pod theo nhãn và chỉ đưa pod Ready vào
            endpoints; <b>kube-proxy</b> biến Service thành luật iptables chia ngẫu nhiên từng kết nối. Rolling update là một vòng lặp tăng RS
            mới / giảm RS cũ trong giới hạn <code>maxSurge</code> và <code>maxUnavailable</code>.
          </p>
          <p>
            Thử trong Inputs: maxSurge 0 + maxUnavailable 1 (không cần thêm tài nguyên, nhưng giảm dung lượng), maxSurge 2 + maxUnavailable 2 (rất
            nhanh, rủi ro cao), và bật "Bản mới crash" với từng cấu hình để so sánh mức ảnh hưởng tới người dùng.
          </p>
        </>
      ),
      log: log.ok(`maxSurge=${surge}, maxUnavailable=${unavail}${crash ? ', v2 crash → rollback' : ''}`),
    },
    () => {
      s.pkt = null;
      s.hl = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const POD_Y = 380;
const POD_W = 148;
const slotX = (i: number) => 16 + i * (POD_W + 8);

const ST: Record<PodSt, { text: string; tone: Tone }> = {
  Creating: { text: 'ContainerCreating', tone: 'kernel' },
  NotReady: { text: 'Running · NotReady', tone: 'kernel' },
  Ready: { text: 'Running · Ready', tone: 'ok' },
  Crash: { text: 'CrashLoopBackOff', tone: 'danger' },
  Terminating: { text: 'Terminating', tone: 'muted' },
};

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const h = (k: string) => s.hl.includes(k);
  const at = (w: Where): [number, number] => {
    if (w === 'client') return [372, 66];
    if (w === 'ipt') return [780, 340];
    if (w === 'svc') return [446, 340];
    if (w === 'deploy') return [146, 66];
    const i = Number(w.slice(1));
    return [slotX(i) + POD_W / 2, 372];
  };
  const epPods = s.eps.map((id) => s.pods.find((p) => p.id === id)).filter((p): p is Pod => !!p);
  const notReady = s.pods.filter((p) => p.st !== 'Ready');
  const probs = epPods.map((_, i) => (i === epPods.length - 1 ? 'còn lại' : (1 / (epPods.length - i)).toFixed(3)));
  const rsBox = (v: Ver, x: number) => {
    const exists = v === 'v1' || s.v2rs;
    const ready = s.pods.filter((p) => p.ver === v && p.st === 'Ready').length;
    return (
      <Box
        x={x}
        y={98}
        w={125}
        h={96}
        title={`RS ${v}`}
        sub={`api-${HASH[v]}`}
        tone={VTONE[v]}
        active={h(`rs-${v}`)}
        dashed={!exists}
        dim={!exists}
      >
        {exists && (
          <>
            <text x={12} y={62} className="label" fontSize={13.5}>
              muốn {s.rep[v]} pod
            </text>
            <text x={12} y={82} className={`label tone-${ready ? 'ok' : 'muted'} tone-text`} fontSize={13.5}>
              ready {ready}
              {s.newVer === v && s.v2rs ? ' · RS mới' : ''}
            </text>
          </>
        )}
      </Box>
    );
  };

  return (
    <Stage label="Deployment, Service và rolling update">
      {/* Dây */}
      <Wire from={[146, 88]} to={[78, 98]} tone="app" active={h('rs-v1')} />
      <Wire from={[146, 88]} to={[214, 98]} tone="dns" active={h('rs-v2')} dashed={!s.v2rs} />
      <Wire from={[452, 49]} to={[616, 49]} tone="net" arrow="end" active={h('client') || (h('ipt') && !!s.pkt)} />
      <Wire from={[600, 230]} to={[616, 230]} tone="net" dashed active={h('svc') && h('ipt')} />
      {s.pods.map((p) => (
        <Wire
          key={`w-${p.id}`}
          from={[780, 366]}
          to={[slotX(p.slot) + POD_W / 2, POD_Y]}
          tone="net"
          dashed={p.st !== 'Ready'}
          active={h('ipt') && h(`p${p.slot}`)}
        />
      ))}

      {/* Cột trái: Deployment, RS, rollout */}
      <Box x={16} y={10} w={260} h={78} title="Deployment api" sub={`image: ${s.image} · revision ${s.rev}`} tone="hw" active={h('deploy')} />
      {rsBox('v1', 16)}
      {rsBox('v2', 151)}
      <Box x={16} y={206} w={260} h={160} title="Rolling update" sub={`maxSurge ${s.surge} · maxUnavailable ${s.unavail}`} tone="kernel">
        <text x={12} y={64} className="label" fontSize={13.5}>
          tổng tối đa: 3 + {s.surge} = {3 + s.surge} pod
        </text>
        <text x={12} y={86} className="label" fontSize={13.5}>
          Ready tối thiểu: 3 − {s.unavail} = {3 - s.unavail} pod
        </text>
        <text x={12} y={112} className={`label tone-${s.status[1]} tone-text`} fontSize={13.5} fontWeight={700}>
          {s.status[0]}
        </text>
        <text x={12} y={136} className="label" fontSize={13}>
          {s.newVer === 'v2' ? (s.v2rs ? 'đang chuyển v1 → v2' : 'chưa có rollout') : s.rev > 2 ? 'rollback v2 → v1' : 'chưa có rollout'}
        </text>
      </Box>

      {/* Client */}
      <Box x={292} y={10} w={160} h={78} title="client (pod web)" sub="GET http://api/orders" tone="app" active={h('client')} />

      {/* Service */}
      <Box
        x={292}
        y={98}
        w={308}
        h={268}
        title="Service api"
        sub={s.svcOn ? `ClusterIP ${SVC_IP}:80 · app=api` : '(chưa tạo)'}
        tone="net"
        active={h('svc')}
        dashed={!s.svcOn}
      />
      {s.svcOn && (
        <Html x={302} y={146} w={288} h={214}>
          <MiniTable
            tone="net"
            title="EndpointSlice (chỉ pod Ready)"
            head={['pod', 'IP:port', 'ver']}
            rows={[
              ...epPods.map((p) => [p.id, `${p.ip}:8080`, p.ver]),
              ...notReady.map((p) => [
                <span key="a" style={{ color: 'var(--muted)' }}>{p.id}</span>,
                <span key="b" style={{ color: 'var(--muted)' }}>{p.st === 'Terminating' ? 'đang tắt' : 'chưa Ready'}</span>,
                <span key="c" style={{ color: 'var(--muted)' }}>{p.ver}</span>,
              ]),
            ]}
            highlight={s.iptHl >= 0 ? [s.iptHl] : []}
          />
        </Html>
      )}

      {/* iptables */}
      <Box
        x={616}
        y={10}
        w={328}
        h={356}
        title="iptables trên node (kube-proxy)"
        sub={s.iptOn ? `-d ${SVC_IP} --dport 80 → KUBE-SVC-API` : '(chưa có luật)'}
        tone="kernel"
        active={h('ipt')}
        dashed={!s.iptOn}
      />
      {s.iptOn && (
        <>
          <Html x={626} y={58} w={308} h={200}>
            <MiniTable
              tone="kernel"
              head={['luật', 'xác suất', 'DNAT tới']}
              rows={epPods.map((p, i) => [`SEP-${i + 1}`, probs[i], `${p.ip} (${p.id})`])}
              highlight={s.iptHl >= 0 ? [s.iptHl] : []}
              empty="(không có endpoint: kết nối bị từ chối)"
            />
          </Html>
          <Label x={628} y={282} size={13}>
            mỗi pod nhận ≈ 1/{Math.max(1, epPods.length)} số kết nối mới
          </Label>
          <Label x={628} y={302} size={13} tone="muted">
            conntrack giữ kết nối cũ ở pod đã chọn
          </Label>
        </>
      )}

      {/* Pods */}
      {[0, 1, 2, 3, 4, 5].map((i) => {
        const p = s.pods.find((x) => x.slot === i);
        if (!p) return <Box key={`e${i}`} x={slotX(i)} y={POD_Y} w={POD_W} h={120} tone="muted" dashed dim />;
        const st = ST[p.st];
        const stText = p.st === 'Crash' ? `CrashLoop (${p.restarts})` : st.text;
        return (
          <g key={`slot${i}`}>
            <Box
              x={slotX(i)}
              y={POD_Y}
              w={POD_W}
              h={120}
              title={`pod ${p.id}`}
              sub={p.ip}
              tone={p.st === 'Crash' ? 'danger' : VTONE[p.ver]}
              active={h(`p${i}`)}
              dim={p.st === 'Terminating'}
            >
              <text x={12} y={60} className="mono" fontSize={11}>
                app=api
              </text>
              <text x={12} y={76} className="mono" fontSize={11}>
                hash={HASH[p.ver]}
              </text>
            </Box>
            <Pill x={slotX(i) + POD_W - 10 - (textWidth(p.ver) + 14)} y={POD_Y + 7} text={p.ver} tone={VTONE[p.ver]} solid />
            <Pill x={slotX(i) + 10} y={POD_Y + 88} text={stText} tone={st.tone} solid={p.st === 'Ready'} />
          </g>
        );
      })}

      {s.pkt && <Packet key={s.pkt.key} x={at(s.pkt.at)[0]} y={at(s.pkt.at)[1]} layers={s.pkt.layers} caption={s.pkt.caption} />}

      {/* Lịch sử kết nối */}
      <Html x={16} y={508} w={928} h={30}>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'nowrap', overflow: 'hidden' }}>
          <span style={{ color: 'var(--muted)', marginRight: 4, whiteSpace: 'nowrap' }}>kết nối đã tới:</span>
          {s.hist.length === 0 && <span style={{ color: 'var(--muted)' }}>(chưa có)</span>}
          {s.hist.map((x) => (
            <span
              key={x.id}
              style={{ padding: '0 8px', borderRadius: 999, fontSize: 12.5, border: `1.5px solid var(--c-${x.tone})`, fontFamily: 'var(--mono)', whiteSpace: 'nowrap' }}
            >
              {x.id}→{x.to}
            </span>
          ))}
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain(): ReactNode {
  return (
    <>
      <h2>Vì sao cần Deployment và Service?</h2>
      <p>
        Pod là thứ dùng một lần: nó chết thì pod mới thay thế có tên mới, IP mới. Ta cần hai thứ ổn định đứng trên nó: một thứ giữ{' '}
        <b>số lượng và phiên bản</b> (Deployment → ReplicaSet) và một thứ giữ <b>địa chỉ</b> (Service). Cả hai nối với pod bằng{' '}
        <b>label selector</b>, không bằng tên.
      </p>

      <h2>Service hoạt động thế nào</h2>
      <ul>
        <li>
          <b>EndpointSlice controller</b> theo dõi pod khớp selector và ghi danh sách IP của pod <b>Ready</b>.
        </li>
        <li>
          <b>kube-proxy</b> trên mỗi node đọc EndpointSlice và lập trình kernel: iptables (mặc định, chọn ngẫu nhiên theo xác suất), IPVS (có
          round robin, least connection), nftables (mới), hoặc thay hẳn bằng eBPF (Cilium).
        </li>
        <li>
          Gói tin tới ClusterIP bị DNAT ngay trong kernel của <b>node gửi</b>. Không có proxy trung tâm, nên không có điểm nghẽn chung.
        </li>
        <li>
          Các loại Service: <code>ClusterIP</code> (chỉ trong cluster), <code>NodePort</code> (mở cổng 30000–32767 trên mọi node),{' '}
          <code>LoadBalancer</code> (xin LB của cloud), <code>headless</code> (<code>clusterIP: None</code>, DNS trả thẳng IP các pod, dùng cho
          StatefulSet/DB).
        </li>
      </ul>

      <h2>Rolling update, blue-green, canary</h2>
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
            <td>Dựng đủ bản mới bên cạnh, chuyển toàn bộ traffic một lần</td>
            <td>Cho một phần nhỏ traffic (1%, 5%, 25%…) sang bản mới, theo dõi rồi tăng dần</td>
          </tr>
          <tr>
            <td>Tài nguyên thêm</td>
            <td>Ít (maxSurge)</td>
            <td>Gấp đôi trong lúc chuyển</td>
            <td>Ít</td>
          </tr>
          <tr>
            <td>Hai phiên bản cùng chạy</td>
            <td>Có, trong suốt rollout</td>
            <td>Không (trừ lúc chuyển)</td>
            <td>Có, có chủ đích</td>
          </tr>
          <tr>
            <td>Rollback</td>
            <td>Rolling ngược lại (vài phút)</td>
            <td>Chuyển traffic về bản cũ (tức thì)</td>
            <td>Đưa % về 0</td>
          </tr>
          <tr>
            <td>Khi nào dùng</td>
            <td>Mặc định cho service stateless</td>
            <td>Thay đổi lớn, cần chuyển gọn và quay lại tức thì</td>
            <td>Thay đổi rủi ro, có metrics tốt để so sánh (Argo Rollouts, Flagger, service mesh)</td>
          </tr>
        </tbody>
      </table>
      <p>
        Gợi ý chọn <code>maxSurge</code>/<code>maxUnavailable</code>: service nhận traffic thật thì <code>maxUnavailable: 0</code> và{' '}
        <code>maxSurge: 1</code> hoặc 25%. Cluster chật tài nguyên thì <code>maxSurge: 0, maxUnavailable: 1</code>. Hai giá trị nhận cả phần trăm
        (mặc định 25% / 25%).
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Không có readiness probe</b>: pod vào Service ngay khi container chạy, trước khi app kết nối xong DB. Mỗi lần deploy lại có một
          loạt lỗi 502. Probe cũng là thứ giúp rollout dừng lại khi bản mới hỏng (bài <a href="#/lesson/k8s-ingress-hpa">probe & HPA</a>).
        </li>
        <li>
          <b>Rớt request khi pod tắt</b>: pod bị rút khỏi endpoints và nhận SIGTERM gần như cùng lúc, nhưng iptables trên các node cập nhật trễ
          vài trăm ms. Thêm <code>preStop: sleep 5</code> và xử lý SIGTERM đúng cách (bài <a href="#/lesson/graceful-shutdown">Graceful shutdown</a>).
        </li>
        <li>
          <b>Dùng tag <code>latest</code></b>: template không đổi nên không có rollout, và không biết đang chạy bản nào. Dùng tag theo commit
          hoặc digest.
        </li>
        <li>
          <b>Migration không tương thích ngược</b>: v1 và v2 chạy cùng lúc trên cùng DB. Làm theo kiểu expand → migrate → contract.
        </li>
        <li>
          <b>Kết nối sống lâu</b> (gRPC, HTTP/2, WebSocket, pool kết nối DB) không được kube-proxy chia lại: pod mới scale lên không nhận tải. Cần
          L7 load balancing hoặc đóng kết nối định kỳ.
        </li>
        <li>
          Nghĩ rằng <code>ProgressDeadlineExceeded</code> sẽ tự rollback. Không: phải có pipeline gọi <code>kubectl rollout undo</code> hoặc dùng
          công cụ như Argo Rollouts.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`kubectl get deploy,rs,pods -l app=api --show-labels
kubectl rollout status deployment/api
kubectl rollout history deployment/api
kubectl rollout undo deployment/api --to-revision=1
kubectl get endpointslices -l kubernetes.io/service-name=api -o wide

# Xem rollout diễn ra trực tiếp
kubectl get pods -l app=api -w

# Trên node: luật kube-proxy và bảng conntrack
sudo iptables-save -t nat | grep KUBE-SVC
sudo conntrack -L -d 10.96.12.40

# Gọi Service từ một pod tạm
kubectl run tmp --rm -it --image=curlimages/curl -- curl -s http://api/orders`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/k8s-architecture">Kiến trúc Kubernetes</a>, <a href="#/lesson/cicd-deploy">CI/CD & deploy</a>,{' '}
        <a href="#/lesson/nat">NAT</a> (DNAT là cùng cơ chế), <a href="#/lesson/stateless-scaling">Stateless scaling</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'k8s-deployment',
  section: 'infra',
  order: 745,
  level: 'Middle',
  title: 'Kubernetes: Deployment, Service & rolling update',
  short: 'Deployment & Service',
  summary: 'Deployment giữ đủ số pod, rolling update thay dần pod cũ, Service cho địa chỉ ổn định và kube-proxy chia tải.',
  code: [
    { name: 'deploy.yaml', lang: 'text', source: DEPLOY_YAML, caption: 'Deployment + Service' },
    { name: 'kubectl.sh', lang: 'shell', source: KUBECTL, caption: 'Lệnh, output và luật iptables thật' },
    { name: 'rolling.go', lang: 'text', source: ROLLING_JS, caption: 'Bên trong controller (giả mã kiểu Go)' },
  ],
  inputs: [
    { key: 'surge', label: 'maxSurge', type: 'range', min: 0, max: 2, step: 1, hint: 'Được tạo dư bao nhiêu pod' },
    { key: 'unavail', label: 'maxUnavailable', type: 'range', min: 0, max: 2, step: 1, hint: 'Được thiếu bao nhiêu pod Ready' },
    { key: 'crash', label: 'Bản mới (v2) bị crash', type: 'toggle', hint: 'Xem rollout kẹt và rollback' },
  ],
  defaults: { surge: 1, unavail: 0, crash: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Pod / RS v1, client' },
    { tone: 'dns', label: 'Pod / RS v2' },
    { tone: 'net', label: 'Service, EndpointSlice' },
    { tone: 'kernel', label: 'kube-proxy / iptables, rollout' },
    { tone: 'ok', label: 'Ready' },
    { tone: 'danger', label: 'Crash' },
    { tone: 'hw', label: 'Deployment' },
  ],
};

export default lesson;
