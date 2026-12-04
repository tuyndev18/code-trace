import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x38). */
export const ITEMS_X38: PracticeItem[] = [
  /* ================= k8s-troubleshooting ================= */
  {
    id: 'container.troubleshoot-exit-137-vs-143',
    phase: 'container',
    lesson: 'k8s-troubleshooting',
    kind: 'debug',
    prompt:
      'Pod orders-api ở trạng thái CrashLoopBackOff. `kubectl logs --previous` dừng giữa dòng "warming cache 600000 items", không có stack trace. describe cho thấy đoạn dưới. Nguyên nhân khả dĩ nhất?',
    code: `Last State:  Terminated
  Reason:    OOMKilled
  Exit Code: 137
Limits:      memory: 512Mi`,
    options: [
      {
        text: 'Container dùng vượt limits.memory 512Mi, OOM killer của cgroup giết bằng SIGKILL',
        correct: true,
        why: '137 = 128 + 9 (SIGKILL), Reason OOMKilled ghi rõ. SIGKILL không bắt được nên log dừng ngang, không có dòng lỗi.',
      },
      {
        text: 'Liveness probe fail, kubelet gửi SIGTERM',
        why: 'Liveness fail cho exit 143 (128 + SIGTERM) nếu app tắt kịp, kèm event "failed liveness probe, will be restarted"; Reason không phải OOMKilled.',
      },
      {
        text: 'Node thiếu bộ nhớ nên pod bị Evicted',
        why: 'Eviction xoá cả pod với status Evicted và message "The node was low on resource: memory"; không phải container restart trong cùng pod.',
      },
      {
        text: 'App tự thoát vì thiếu biến môi trường',
        why: 'Tự thoát cho exit 1 (hoặc mã nhỏ) và thường có dòng fatal trong log --previous.',
      },
    ],
  },
  {
    id: 'container.troubleshoot-pending-requests',
    phase: 'container',
    lesson: 'k8s-troubleshooting',
    kind: 'predict',
    prompt:
      'Cluster 4 node, mỗi node allocatable 7.1Gi bộ nhớ, đang có pod giữ chỗ 5.2Gi mỗi node; mức dùng thật chỉ 40%. Deploy pod mới với requests.memory 3Gi. Điều gì xảy ra (không có cluster autoscaler)?',
    options: [
      {
        text: 'Pod Pending với "Insufficient memory", vì scheduler cộng requests chứ không nhìn mức dùng thật',
        correct: true,
        why: 'Mỗi node chỉ còn 7.1 − 5.2 = 1.9Gi chưa bị giữ chỗ, nhỏ hơn 3Gi. Mức dùng thật 40% không liên quan tới quyết định của scheduler.',
      },
      {
        text: 'Pod chạy được vì node còn 60% RAM trống',
        why: 'Đó là ngộ nhận phổ biến nhất: scheduler không đọc metrics, nó chỉ tính tổng requests so với allocatable.',
      },
      {
        text: 'Pod chạy rồi bị OOMKilled',
        why: 'Pod chưa bao giờ được gán node, không có container nào chạy để bị giết.',
      },
      {
        text: 'ReplicaSet không tạo được pod vì vượt quota',
        why: 'Vượt ResourceQuota cho FailedCreate trên ReplicaSet; ở đây đề bài không có quota, pod được tạo và nằm Pending.',
      },
    ],
  },
  {
    id: 'container.troubleshoot-status-commands',
    phase: 'container',
    lesson: 'k8s-troubleshooting',
    kind: 'multi',
    prompt: 'Ghép triệu chứng với lệnh nên chạy TIẾP THEO. Chọn TẤT CẢ cặp hợp lý.',
    options: [
      {
        text: 'CrashLoopBackOff, RESTARTS 5 → kubectl logs <pod> --previous',
        correct: true,
        why: 'Log của lần chạy đã chết chứa dòng lỗi cuối cùng; log hiện tại thường trống hoặc chỉ có vài dòng khởi động.',
      },
      {
        text: 'Pending → kubectl logs <pod>',
        why: 'Pod Pending chưa có container nào chạy, không có log. Phải đọc Events của scheduler bằng describe.',
      },
      {
        text: 'Pod 1/1 Running, Ingress trả 503 → kubectl get endpoints <svc>',
        correct: true,
        why: 'Pod khoẻ mà không có traffic: kiểm Service có chọn được pod không (selector lệch nhãn thì ENDPOINTS <none>).',
      },
      {
        text: 'ImagePullBackOff → kubectl describe pod, đọc message của event Failed',
        correct: true,
        why: 'Message phân biệt not found (sai tag), 401 (thiếu imagePullSecrets) và 429 (rate limit).',
      },
      {
        text: 'Running 0/1, RESTARTS 0 → kubectl exec vào sửa file cấu hình rồi chờ',
        why: 'Sửa tay trong container không bền và che mất nguyên nhân. Đọc event Unhealthy của readiness probe, gọi thử path bằng port-forward.',
      },
    ],
  },
  {
    id: 'container.troubleshoot-triage-order',
    phase: 'container',
    lesson: 'k8s-troubleshooting',
    kind: 'order',
    prompt: 'Sau deploy, rollout status hết giờ. Xếp các bước xử lý theo đúng thứ tự.',
    steps: [
      'kubectl get pods để xem STATUS, READY, RESTARTS của pod mới',
      'Xác định cổng hỏng (lập lịch, kéo image, khởi động, ready…) từ STATUS',
      'kubectl describe pod đọc Events và Last State',
      'Chạy lệnh riêng của cổng đó (logs --previous, top, port-forward, get endpoints)',
      'Ghi kết luận nguyên nhân gốc có số liệu, sửa manifest',
      'Theo dõi rollout status tới khi xong và kiểm endpoints',
    ],
    explain:
      'Đi từ tổng quát tới cụ thể: STATUS cho biết cổng nào hỏng, describe cho lý do, lệnh chuyên biệt cho bằng chứng. Chỉ sửa khi đã có kết luận, và chỉ coi là xong khi rollout hoàn tất, Service có endpoints.',
  },
  {
    id: 'container.troubleshoot-backoff-estimate',
    phase: 'container',
    lesson: 'k8s-troubleshooting',
    kind: 'estimate',
    prompt:
      'Container crash ngay khi khởi động (sống ~1 giây). kubelet chờ 10s, 20s, 40s, 80s, 160s rồi 300s giữa các lần khởi động lại. Sau 30 phút, cột RESTARTS hiển thị khoảng bao nhiêu?',
    answer: 10,
    unit: 'lần',
    tolerance: 1.5,
    solution:
      'Năm lần đầu tốn 10 + 20 + 40 + 80 + 160 = 310 giây (~5 phút), được 5 lần restart. Còn ~1490 giây, mỗi lần cách 300 giây: thêm ~5 lần. Tổng ≈ 10. Vì vậy RESTARTS tăng chậm dần, không phải dấu hiệu "đã đỡ".',
  },
  {
    id: 'container.troubleshoot-probe-review',
    phase: 'container',
    lesson: 'k8s-troubleshooting',
    kind: 'review',
    prompt:
      'Review cấu hình probe cho orders-api: app cần ~70 giây để nạp cache khi khởi động, endpoint /health/ready kiểm DB và Redis, /health/live không phụ thuộc gì, app listen cổng 8080. Đánh dấu các dòng có lỗi.',
    lines: [
      'containers:',
      '  - name: api',
      '    ports: [{ containerPort: 8080 }]',
      '    readinessProbe:',
      '      httpGet: { path: /health/ready, port: 3000 }',
      '      periodSeconds: 5',
      '    livenessProbe:',
      '      httpGet: { path: /health/ready, port: 8080 }',
      '      initialDelaySeconds: 10',
      '      periodSeconds: 10',
      '      timeoutSeconds: 1',
      '      failureThreshold: 3',
    ],
    bugs: [
      { line: 5, why: 'Probe gọi cổng 3000 trong khi app listen 8080: connection refused, pod không bao giờ Ready.' },
      {
        line: 8,
        why: 'Liveness dùng endpoint kiểm DB/Redis: phụ thuộc chậm hoặc chết làm kubelet giết hàng loạt pod khoẻ. Liveness nên dùng /health/live.',
      },
      {
        line: 9,
        why: 'App cần 70 giây nhưng liveness bắt đầu từ giây 10, 3 lần × 10 giây là giết ở ~giây 40: vòng restart vô tận. Cần startupProbe (vd 30 × 5s).',
      },
    ],
    explain:
      'Sửa: readiness port 8080; liveness trỏ /health/live, timeoutSeconds 3, failureThreshold 5; thêm startupProbe httpGet /health/live, periodSeconds 5, failureThreshold 30 thay cho initialDelaySeconds.',
  },
  {
    id: 'container.troubleshoot-selector-immutable',
    phase: 'container',
    lesson: 'k8s-troubleshooting',
    kind: 'tradeoff',
    prompt:
      'Service orders-api chọn app=orders-api,tier=backend. Sau khi refactor Helm chart, pod chỉ còn nhãn app=orders-api; ENDPOINTS <none>, Ingress trả 503. Deployment có spec.selector.matchLabels {app: orders-api}. Cách sửa phù hợp nhất?',
    options: [
      {
        text: 'Thêm lại tier: backend vào nhãn của pod template trong chart rồi deploy',
        correct: true,
        why: 'Nhãn template đổi được, Deployment tạo pod mới có đủ nhãn, Service tự thấy chúng. Không phải đụng tới selector bất biến.',
      },
      {
        text: 'Đổi spec.selector của Deployment thành app + tier bằng kubectl patch',
        why: 'spec.selector của Deployment là bất biến: API trả "field is immutable". Muốn đổi phải xoá và tạo lại Deployment.',
      },
      {
        text: 'kubectl label pod đang chạy thêm tier=backend',
        why: 'Có tác dụng tạm thời nhưng pod tạo lại (rollout, node chết) sẽ mất nhãn. Không sửa nguồn gốc trong chart.',
      },
      {
        text: 'Tăng replicas để có thêm endpoints',
        why: 'Pod mới vẫn thiếu nhãn tier, Service vẫn không chọn được pod nào.',
      },
    ],
  },

  /* ================= container-security ================= */
  {
    id: 'container.secimg-history-leak',
    phase: 'container',
    lesson: 'container-security',
    kind: 'predict',
    prompt:
      'Dockerfile dùng ARG NPM_TOKEN và trong CÙNG một lệnh RUN: ghi token vào .npmrc, npm ci, rồi rm .npmrc. Image được đẩy lên registry. Ai có quyền pull image thì lấy được token không?',
    code: `ARG NPM_TOKEN
RUN echo "//npm.pkg.github.com/:_authToken=\${NPM_TOKEN}" > .npmrc \\
 && npm ci && rm .npmrc`,
    options: [
      {
        text: 'Có: giá trị build-arg dùng trong RUN được ghi vào metadata, docker history --no-trunc in ra',
        correct: true,
        why: 'File .npmrc không còn trong layer, nhưng lệnh RUN kèm giá trị ARG nằm trong lịch sử image. Dùng RUN --mount=type=secret để token không đi vào đâu cả.',
      },
      {
        text: 'Không: file đã bị xoá trong cùng layer nên không còn dấu vết',
        why: 'Đúng với file, sai với metadata. ARG không phải cơ chế cho secret.',
      },
      {
        text: 'Chỉ lấy được nếu image dùng nhiều layer',
        why: 'Số layer không liên quan; lịch sử ghi lại từng lệnh RUN cùng build-arg nó dùng.',
      },
      {
        text: 'Không, vì registry mã hoá image khi lưu',
        why: 'Mã hoá lúc lưu không bảo vệ trước người có quyền pull: họ nhận image đã giải mã.',
      },
    ],
  },
  {
    id: 'container.secimg-controls-multi',
    phase: 'container',
    lesson: 'container-security',
    kind: 'multi',
    prompt:
      'Kẻ tấn công đã chạy được mã tuỳ ý trong tiến trình app (RCE). Biện pháp nào làm khó các bước TIẾP THEO của hắn? Chọn TẤT CẢ.',
    options: [
      { text: 'Base distroless, không có sh và curl', correct: true, why: 'Script tấn công tự động thường cần sh/curl để tải công cụ; không có thì thất bại.' },
      {
        text: 'automountServiceAccountToken: false',
        correct: true,
        why: 'Không có token để gọi API server liệt kê Secret hoặc tạo pod mới.',
      },
      {
        text: 'USER 10001 + allowPrivilegeEscalation: false',
        correct: true,
        why: 'Không phải root, setuid không nâng quyền được: thoát ra node khó hơn nhiều.',
      },
      {
        text: 'Ký image bằng cosign',
        why: 'Chữ ký bảo vệ đường đưa image vào cluster; khi mã độc đã chạy trong tiến trình hợp lệ thì chữ ký không cản gì.',
      },
      {
        text: 'Quét Trivy trong CI',
        why: 'Quét giảm khả năng có lỗ hổng đã biết ở lần build; không giới hạn những gì kẻ đã vào được làm tiếp.',
      },
      { text: 'readOnlyRootFilesystem: true', correct: true, why: 'Không sửa được code app, không cài công cụ vào filesystem của container.' },
    ],
  },
  {
    id: 'container.secimg-dockerfile-review',
    phase: 'container',
    lesson: 'container-security',
    kind: 'review',
    prompt:
      'Review Dockerfile cho API Node.js chạy production (đã dùng BuildKit). Mục tiêu: image nhỏ, non-root, không lộ secret, build lặp lại được. Đánh dấu các dòng có lỗi.',
    lines: [
      'FROM node:20.18-bookworm-slim@sha256:3f1a…9c2e AS build',
      'WORKDIR /src',
      'COPY package.json package-lock.json ./',
      'RUN --mount=type=secret,id=npmrc,target=/root/.npmrc npm ci',
      'COPY . .',
      'RUN npm run build && npm prune --omit=dev',
      '',
      'FROM gcr.io/distroless/nodejs20-debian12:latest',
      'WORKDIR /app',
      'COPY --from=build /src/node_modules ./node_modules',
      'COPY --from=build /src/dist ./dist',
      'ENV DATABASE_URL=postgres://app:S3cr3t@db:5432/shop',
      'EXPOSE 8080',
      'CMD ["dist/server.js"]',
    ],
    bugs: [
      { line: 8, why: 'Base runtime dùng tag latest: build không lặp lại được, tag có thể bị đổi nội dung. Ghim @sha256 và để Renovate cập nhật.' },
      { line: 12, why: 'Mật khẩu DB nằm trong ENV của image: docker inspect là thấy. Truyền lúc chạy qua Kubernetes Secret.' },
      {
        line: 14,
        why: 'Không có USER: image distroless mặc định chạy root. Thêm USER 10001:10001 trước CMD (UID số để runAsNonRoot kiểm được).',
      },
    ],
    explain:
      'COPY . . ở stage build chấp nhận được nếu có .dockerignore loại .git/.env, vì stage build không được đẩy lên. Ba lỗi cần sửa nằm ở stage cuối: ghim digest, bỏ ENV secret, thêm USER số.',
  },
  {
    id: 'container.secimg-pipeline-order',
    phase: 'container',
    lesson: 'container-security',
    kind: 'order',
    prompt: 'Xếp các bước trong pipeline release để chỉ image đã qua kiểm tra mới chạy được trong cluster.',
    steps: [
      'Build image với BuildKit secret, đẩy lên registry, lấy digest',
      'Trivy quét theo digest, fail nếu có CRITICAL/HIGH đã có bản vá',
      'Syft sinh SBOM cho digest đó',
      'cosign ký digest (keyless qua OIDC của CI) và đính kèm SBOM',
      'Cập nhật manifest dùng image@digest',
      'Kyverno kiểm chữ ký khi pod được tạo, từ chối nếu không khớp',
    ],
    explain:
      'Ký là lời xác nhận "đã qua cổng", nên phải đứng sau bước quét; nếu ký trước, image lỗi cũng có chữ ký hợp lệ. Manifest trỏ digest đã ký, và admission policy là chốt cuối ở phía cluster.',
  },
  {
    id: 'container.secimg-cve-estimate',
    phase: 'container',
    lesson: 'container-security',
    kind: 'estimate',
    prompt:
      'Công ty có 120 image production. Mỗi tuần trung bình 6% số image có ít nhất một CVE CRITICAL/HIGH mới (đã có bản vá) được công bố. Chính sách: mỗi image dính phải được vá và deploy lại, mất trung bình 1.5 giờ công nếu làm tay. Một năm (52 tuần) tốn khoảng bao nhiêu giờ công?',
    answer: 562,
    unit: 'giờ',
    tolerance: 1.5,
    solution:
      '120 × 6% = 7.2 image/tuần. × 52 tuần ≈ 374 lần vá. × 1.5 giờ ≈ 562 giờ công, gần 3.5 tháng làm việc của một người. Đó là lý do cần Renovate/Dependabot tự mở PR và CI tự build, quét, deploy: mỗi lần vá còn vài phút review.',
  },
  {
    id: 'container.secimg-gate-policy',
    phase: 'container',
    lesson: 'container-security',
    kind: 'tradeoff',
    prompt:
      'Đội platform muốn bật Trivy chặn build. Lần chạy thử trên 40 repo: 31 repo đỏ, phần lớn do CVE MEDIUM/LOW và CVE chưa có bản vá trong base image. Chính sách nào hợp lý để bắt đầu?',
    options: [
      {
        text: 'Chặn CRITICAL/HIGH có bản vá (--ignore-unfixed), ngoại lệ ghi .trivyignore có lý do và ngày hết hạn, kèm hạn sửa 7/30 ngày',
        correct: true,
        why: 'Chặn đúng thứ dev hành động được, có lối thoát có kiểm soát. Cổng chặn tồn tại lâu dài thay vì bị tắt sau một tuần.',
      },
      {
        text: 'Chặn mọi CVE ở mọi mức độ để ép các đội sửa',
        why: '31/40 repo đỏ vì thứ không sửa được: các đội sẽ xin tắt cổng chặn hoặc ignore hàng loạt, mất tác dụng.',
      },
      {
        text: 'Chỉ chạy quét và gửi báo cáo, không bao giờ chặn',
        why: 'Báo cáo không ai đọc là chuyện thường; CRITICAL có bản vá vẫn lên production.',
      },
      {
        text: 'Chỉ quét image một lần khi build, không cần quét lại',
        why: 'CVE mới được công bố mỗi ngày cho image cũ đang chạy; cần quét lại định kỳ (Trivy Operator, quét hằng đêm).',
      },
    ],
  },
];
