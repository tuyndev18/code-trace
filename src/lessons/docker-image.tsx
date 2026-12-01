import type { ReactNode } from 'react';
import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Variant = 'naive' | 'good' | 'multi';
type Change = 'src' | 'deps' | 'readme';
type Kind = 'from' | 'workdir' | 'copy' | 'run' | 'meta';
type Dep = 'pkg' | 'ctx' | 'dist';
type LStatus = 'todo' | 'run' | 'new' | 'cached' | 'rerun' | 'old';

interface Ins {
  id: string;
  /** 0 = image (hoặc stage build), 1 = stage runtime */
  stage: 0 | 1;
  lines: string;
  label: string;
  cmd: string;
  kind: Kind;
  dep?: Dep;
  mb: number;
  t: number;
  sub?: string;
}

interface Layer {
  id: string;
  label: string;
  sub: string;
  size: string;
  status: LStatus;
  meta: boolean;
  base: boolean;
  time: string;
  hot: boolean;
}

interface KeyInfo {
  parent: string;
  cmd: string;
  content: string;
  verdict: 'hit' | 'miss' | 'first';
}

interface RegRow {
  layer: string;
  reg: string;
  regTone: Tone;
  srv: string;
  srvTone: Tone;
}

interface S {
  build: number;
  tag: string;
  stacks: Layer[][];
  stackSub: string[];
  stageDim: boolean;
  term: string[];
  termTitle: string;
  key: KeyInfo | null;
  panel: 'cache' | 'registry';
  reg: RegRow[];
  regTitle: string;
  showSizes: boolean;
  ctxHl: 'none' | 'pkg' | 'all';
  changed: string[];
  stats: [string, string][];
}

const REG = 'registry.shop.vn/api';

const DOCKERFILE_NAIVE = `# Dockerfile.naive: cách viết "cho chạy được"
FROM node:20
WORKDIR /app
COPY . .
RUN npm install
RUN npm run build
EXPOSE 3000
CMD ["npm", "start"]
`;

const DOCKERFILE_GOOD = `# Dockerfile: manifest trước, source sau
FROM node:20
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build
EXPOSE 3000
CMD ["node", "dist/server.js"]
`;

const DOCKERFILE_MULTI = `# Dockerfile.multi: stage build + stage chạy
FROM node:20 AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:20-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
USER node
EXPOSE 3000
CMD ["node", "dist/server.js"]
`;

const BUILD_SH = `# build.sh: lệnh bạn gõ (hoặc CI chạy)
F=Dockerfile.naive   # hoặc Dockerfile / Dockerfile.multi
docker build -f $F -t ${REG}:1.0 .
docker history ${REG}:1.0
docker push ${REG}:1.0
# ... sửa code, rồi build lại ...
docker build -f $F -t ${REG}:1.1 .
docker images ${REG}
docker push ${REG}:1.1
# trên server production:
ssh prod docker pull ${REG}:1.1
`;

const FILE: Record<Variant, string> = { naive: 'Dockerfile.naive', good: 'Dockerfile', multi: 'Dockerfile.multi' };

const INS: Record<Variant, Ins[]> = {
  naive: [
    { id: 'from', stage: 0, lines: '2', label: 'FROM node:20', cmd: 'FROM node:20', kind: 'from', mb: 1100, t: 18.6, sub: 'base: 7 layer Debian + Node' },
    { id: 'wd', stage: 0, lines: '3', label: 'WORKDIR /app', cmd: 'WORKDIR /app', kind: 'workdir', mb: 0, t: 0.1 },
    { id: 'ctx', stage: 0, lines: '4', label: 'COPY . .', cmd: 'COPY . .', kind: 'copy', dep: 'ctx', mb: 2.1, t: 0.3 },
    { id: 'deps', stage: 0, lines: '5', label: 'RUN npm install', cmd: 'RUN npm install', kind: 'run', mb: 285, t: 52.3 },
    { id: 'tsc', stage: 0, lines: '6', label: 'RUN npm run build', cmd: 'RUN npm run build', kind: 'run', mb: 1.8, t: 9.7 },
    { id: 'meta', stage: 0, lines: '7-8', label: 'EXPOSE · CMD', cmd: 'EXPOSE 3000 / CMD npm start', kind: 'meta', mb: 0, t: 0 },
  ],
  good: [
    { id: 'from', stage: 0, lines: '2', label: 'FROM node:20', cmd: 'FROM node:20', kind: 'from', mb: 1100, t: 18.6, sub: 'base: 7 layer Debian + Node' },
    { id: 'wd', stage: 0, lines: '3', label: 'WORKDIR /app', cmd: 'WORKDIR /app', kind: 'workdir', mb: 0, t: 0.1 },
    { id: 'pkg', stage: 0, lines: '4', label: 'COPY package*.json', cmd: 'COPY package*.json ./', kind: 'copy', dep: 'pkg', mb: 0.4, t: 0.1 },
    { id: 'deps', stage: 0, lines: '5', label: 'RUN npm ci', cmd: 'RUN npm ci', kind: 'run', mb: 285, t: 44.8 },
    { id: 'ctx', stage: 0, lines: '6', label: 'COPY . .', cmd: 'COPY . .', kind: 'copy', dep: 'ctx', mb: 2.1, t: 0.3 },
    { id: 'tsc', stage: 0, lines: '7', label: 'RUN npm run build', cmd: 'RUN npm run build', kind: 'run', mb: 1.8, t: 9.7 },
    { id: 'meta', stage: 0, lines: '8-9', label: 'EXPOSE · CMD', cmd: 'EXPOSE 3000 / CMD node dist', kind: 'meta', mb: 0, t: 0 },
  ],
  multi: [
    { id: 'from', stage: 0, lines: '2', label: 'FROM node:20', cmd: 'FROM node:20 AS build', kind: 'from', mb: 1100, t: 18.6, sub: 'Debian + công cụ' },
    { id: 'wd', stage: 0, lines: '3', label: 'WORKDIR /app', cmd: 'WORKDIR /app', kind: 'workdir', mb: 0, t: 0.1 },
    { id: 'pkg', stage: 0, lines: '4', label: 'COPY package*.json', cmd: 'COPY package*.json ./', kind: 'copy', dep: 'pkg', mb: 0.4, t: 0.1 },
    { id: 'deps', stage: 0, lines: '5', label: 'RUN npm ci', cmd: 'RUN npm ci', kind: 'run', mb: 285, t: 44.8 },
    { id: 'ctx', stage: 0, lines: '6', label: 'COPY . .', cmd: 'COPY . .', kind: 'copy', dep: 'ctx', mb: 2.1, t: 0.3 },
    { id: 'tsc', stage: 0, lines: '7', label: 'RUN npm run build', cmd: 'RUN npm run build', kind: 'run', mb: 1.8, t: 9.7 },
    { id: 'rfrom', stage: 1, lines: '9', label: 'FROM node:20-alpine', cmd: 'FROM node:20-alpine', kind: 'from', mb: 135, t: 6.2, sub: 'base: Alpine + Node' },
    { id: 'rwd', stage: 1, lines: '10', label: 'WORKDIR /app', cmd: 'WORKDIR /app', kind: 'workdir', mb: 0, t: 0.1 },
    { id: 'env', stage: 1, lines: '11', label: 'ENV NODE_ENV', cmd: 'ENV NODE_ENV=production', kind: 'meta', mb: 0, t: 0 },
    { id: 'rpkg', stage: 1, lines: '12', label: 'COPY package*.json', cmd: 'COPY package*.json ./', kind: 'copy', dep: 'pkg', mb: 0.4, t: 0.1 },
    { id: 'rdeps', stage: 1, lines: '13', label: 'RUN npm ci --omit=dev', cmd: 'RUN npm ci --omit=dev', kind: 'run', mb: 62, t: 17.2 },
    { id: 'dist', stage: 1, lines: '14', label: 'COPY --from=build dist', cmd: 'COPY --from=build dist', kind: 'copy', dep: 'dist', mb: 1.8, t: 0.1 },
    { id: 'meta', stage: 1, lines: '15-17', label: 'USER · EXPOSE · CMD', cmd: 'USER node / EXPOSE / CMD', kind: 'meta', mb: 0, t: 0 },
  ],
};

const CHANGE_TXT: Record<Change, string> = {
  src: 'sửa src/routes/order.ts',
  deps: 'nâng express 4.19 → 4.21',
  readme: 'sửa một dòng README.md',
};

/** Băm giả lập (FNV-1a) → 12 ký tự hex, cố định theo nội dung. */
function hx(str: string): string {
  let x = 2166136261;
  for (let i = 0; i < str.length; i++) {
    x ^= str.charCodeAt(i);
    x = Math.imul(x, 16777619);
  }
  const a = x >>> 0;
  const b = Math.imul(a ^ 0x5bd1e995, 2654435761) >>> 0;
  return (a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0')).slice(0, 12);
}

function fmt(mb: number): string {
  if (mb >= 1000) return `${(mb / 1000).toFixed(2)} GB`;
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  if (mb > 0) return `${Math.round(mb * 1000)} kB`;
  return '0 B';
}

const sec = (t: number) => `${t.toFixed(1)}s`;

interface Ver {
  pkg: number;
  ctx: number;
  dist: number;
}

/** Cache key của từng lệnh = hash(key cha + lệnh + checksum file được COPY). */
function computeKeys(list: Ins[], v: Ver): string[] {
  const keys: string[] = [];
  const last: Record<number, string> = {};
  for (const i of list) {
    const parent = last[i.stage] ?? 'scratch';
    const content = i.dep === 'pkg' ? `pkg${v.pkg}` : i.dep === 'ctx' ? `ctx${v.ctx}` : i.dep === 'dist' ? `dist${v.dist}` : '';
    const k = i.kind === 'from' ? hx(`base|${i.cmd}`) : hx(`${parent}|${i.cmd}|${content}`);
    keys.push(k);
    last[i.stage] = k;
  }
  return keys;
}

function contentTxt(i: Ins, v: Ver): string {
  if (i.dep === 'pkg') return `checksum(package*.json) = ${hx(`pkg${v.pkg}`).slice(0, 8)}`;
  if (i.dep === 'ctx') return `checksum(mọi file trong .) = ${hx(`ctx${v.ctx}`).slice(0, 8)}`;
  if (i.dep === 'dist') return `checksum(/app/dist) = ${hx(`dist${v.dist}`).slice(0, 8)}`;
  if (i.kind === 'from') return 'digest image base trên Docker Hub';
  return '(RUN: chỉ so chuỗi lệnh)';
}

/* ---------------- Ghi chú cho lần build đầu ---------------- */

function firstNote(i: Ins, variant: Variant): ReactNode {
  const multi = variant === 'multi';
  switch (i.id) {
    case 'from':
      return (
        <>
          <p>
            <code>FROM node:20</code> không tạo layer mới: nó lấy nguyên <b>7 layer</b> của image <code>node:20</code> (Debian +
            Node.js + npm + gcc, python, git…) làm nền. Lần đầu máy chưa có nên BuildKit tải về từ Docker Hub. Các lần sau base nằm sẵn
            trong máy, không tải lại.
          </p>
          <p>
            Hơn <b>1.1 GB</b> chỉ cho phần nền. {multi ? 'Ở stage build thì chấp nhận được: ta cần compiler và công cụ.' : 'Image cuối sẽ kéo theo toàn bộ phần này, kể cả các công cụ build mà lúc chạy app không cần.'}
          </p>
        </>
      );
    case 'wd':
      return (
        <p>
          <code>WORKDIR /app</code> tạo thư mục và đặt nó làm thư mục làm việc cho các lệnh sau. Nó sinh một layer gần như rỗng (0 B),
          nhưng vẫn có cache key riêng như mọi lệnh khác.
        </p>
      );
    case 'pkg':
      return (
        <>
          <p>
            Chỉ chép <b>2 file manifest</b>: <code>package.json</code> và <code>package-lock.json</code>. Cache key của lệnh COPY gồm{' '}
            <b>checksum nội dung</b> các file được chép. Vì vậy layer này chỉ đổi khi danh sách dependency đổi.
          </p>
          <p>Đây là mấu chốt của cả bài: tách "thứ hiếm khi đổi" (dependency) khỏi "thứ đổi mỗi commit" (source).</p>
        </>
      );
    case 'deps':
      return variant === 'naive' ? (
        <>
          <p>
            <code>npm install</code> tải và cài cả dependency lẫn <b>devDependency</b> (typescript, jest, eslint…): <b>285 MB</b>, mất
            ~52 giây. Kết quả là một layer lớn chứa <code>/app/node_modules</code>.
          </p>
          <p className="muted">
            Vấn đề ẩn: lệnh này đứng <b>sau</b> <code>COPY . .</code>. Hãy nhớ điều đó cho lần build thứ hai. Ngoài ra{' '}
            <code>npm install</code> có thể sửa lock file; trong build nên dùng <code>npm ci</code> (cài đúng theo lock, lỗi nếu lệch).
          </p>
        </>
      ) : (
        <>
          <p>
            <code>npm ci</code> cài đúng phiên bản trong lock file: <b>285 MB</b> node_modules, ~45 giây. Layer này chỉ phụ thuộc vào
            layer cha (2 file manifest) và chuỗi lệnh <code>RUN npm ci</code>.
          </p>
          <p>
            Chú ý: với <code>RUN</code>, Docker <b>không</b> nhìn vào kết quả hay mạng. Nó chỉ so chuỗi lệnh + layer cha. Cùng chuỗi,
            cùng cha → dùng lại cache.
          </p>
        </>
      );
    case 'ctx':
      return variant === 'naive' ? (
        <>
          <p>
            <code>COPY . .</code> chép <b>toàn bộ build context</b> (trừ những gì <code>.dockerignore</code> loại): package.json,
            src/, tests/, README… Checksum của layer này đổi khi <b>bất kỳ file nào</b> trong thư mục đổi.
          </p>
          <p>
            Không có <code>.dockerignore</code> thì cả <code>node_modules</code> 310 MB của máy bạn và <code>.git</code> cũng bị chép
            vào. Tệ hơn: node_modules build trên macOS/Windows có thể không chạy được trên Linux.
          </p>
        </>
      ) : (
        <p>
          Giờ mới chép source code. Layer này sẽ đổi ở gần như mọi commit, nhưng nó nằm <b>trên</b> layer node_modules nên khi nó đổi,
          các layer bên dưới vẫn giữ nguyên cache.
        </p>
      );
    case 'tsc':
      return (
        <p>
          <code>npm run build</code> chạy <code>tsc</code>, sinh ra <code>/app/dist</code> (1.8 MB JavaScript).{' '}
          {multi
            ? 'Đây là thứ duy nhất ta thực sự cần mang sang image chạy.'
            : 'Source .ts, tests/ và cả typescript compiler vẫn nằm trong các layer bên dưới: image không thể "xoá bớt" layer cũ.'}
        </p>
      );
    case 'rfrom':
      return (
        <>
          <p>
            <code>FROM</code> thứ hai mở ra một <b>stage mới</b>, bắt đầu lại từ base <code>node:20-alpine</code> (~135 MB: Alpine
            Linux + Node). Mọi thứ ở stage build (compiler, devDeps, source .ts) <b>không</b> tự đi theo.
          </p>
          <p>
            BuildKit thấy stage này không phụ thuộc stage build cho tới lệnh <code>COPY --from</code>, nên thực tế nó chạy{' '}
            <b>song song</b> hai stage.
          </p>
        </>
      );
    case 'rwd':
      return <p>Thư mục làm việc của stage runtime. Mỗi stage có chuỗi layer và cache riêng.</p>;
    case 'env':
      return (
        <p>
          <code>ENV NODE_ENV=production</code> chỉ ghi vào <b>cấu hình</b> của image (metadata), không thay đổi file nào nên không tốn
          dung lượng. Nhiều thư viện (Express…) chạy nhanh hơn khi thấy biến này.
        </p>
      );
    case 'rpkg':
      return <p>Lại chép 2 file manifest, cùng lý do: để layer cài dependency chỉ phụ thuộc vào chúng.</p>;
    case 'rdeps':
      return (
        <p>
          <code>npm ci --omit=dev</code> chỉ cài dependency chạy thật (express, pg, ioredis…): <b>62 MB</b> thay vì 285 MB. Không có
          typescript, jest, eslint trong image chạy: nhỏ hơn và ít lỗ hổng bảo mật hơn để quét.
        </p>
      );
    case 'dist':
      return (
        <p>
          <code>COPY --from=build</code> lấy đúng thư mục <code>/app/dist</code> từ stage build. Cache key của lệnh này là checksum
          của chính các file dist, không phải của cả stage build. Ghi nhớ chi tiết này cho lần build sau.
        </p>
      );
    default:
      return multi ? (
        <p>
          <code>USER node</code>: app không chạy bằng root trong container. <code>EXPOSE</code> và <code>CMD</code> chỉ là metadata:
          cổng tài liệu hoá và lệnh mặc định khi <code>docker run</code>. Không file nào đổi, không thêm dung lượng.
        </p>
      ) : (
        <p>
          <code>EXPOSE</code> và <code>CMD</code> chỉ ghi vào cấu hình image: cổng app nghe (chỉ để tài liệu hoá) và lệnh mặc định khi
          container khởi động. 0 B.{' '}
          {variant === 'naive'
            ? 'CMD dùng "npm start" nghĩa là PID 1 trong container là npm chứ không phải node: npm không chuyển tiếp SIGTERM tốt, app khó tắt êm.'
            : 'CMD gọi thẳng node, nên node là PID 1 và nhận SIGTERM trực tiếp.'}
        </p>
      );
  }
}

/* ---------------- Build ---------------- */

function build(inputs: Record<string, unknown>) {
  const variant = (['naive', 'good', 'multi'].includes(String(inputs.variant)) ? String(inputs.variant) : 'naive') as Variant;
  const change = (['src', 'deps', 'readme'].includes(String(inputs.change)) ? String(inputs.change) : 'src') as Change;
  const list = INS[variant];
  const file = FILE[variant];
  const multi = variant === 'multi';
  const nStage0 = list.filter((i) => i.stage === 0).length;
  const nStage1 = list.length - nStage0;
  const v1: Ver = { pkg: 1, ctx: 1, dist: 1 };
  const v2: Ver = { pkg: change === 'deps' ? 2 : 1, ctx: 2, dist: change === 'src' ? 2 : 1 };
  const k1 = computeKeys(list, v1);
  const k2 = computeKeys(list, v2);
  const finalStage = multi ? 1 : 0;
  const imgIns = list.filter((i) => i.stage === finalStage);
  const imgMb = imgIns.reduce((a, i) => a + i.mb, 0);
  const lastIdx = (_keys: string[]) => list.map((i, j) => (i.stage === finalStage ? j : -1)).filter((j) => j >= 0);
  const imgId1 = hx(lastIdx(k1).map((j) => k1[j]).join('|'));
  const imgId2 = hx(lastIdx(k2).map((j) => k2[j]).join('|'));

  const mkLayer = (i: Ins): Layer => ({
    id: i.id,
    label: i.label,
    sub: i.kind === 'from' ? i.sub ?? '' : i.kind === 'meta' ? 'metadata, không có file' : 'chưa build',
    size: i.kind === 'meta' ? '0 B' : '',
    status: 'todo',
    meta: i.kind === 'meta',
    base: i.kind === 'from',
    time: '',
    hot: false,
  });

  const r = recorder<S>({
    build: 1,
    tag: `${REG}:1.0`,
    stacks: multi ? [list.filter((i) => i.stage === 0).map(mkLayer), list.filter((i) => i.stage === 1).map(mkLayer)] : [list.map(mkLayer)],
    stackSub: multi ? ['node:20 · compiler + devDeps', 'image cuối · chưa có'] : ['chưa có layer nào'],
    stageDim: false,
    term: [],
    termTitle: `$ docker build -f ${file} -t api:1.0 .`,
    key: null,
    panel: 'cache',
    reg: [],
    regTitle: '',
    showSizes: false,
    ctxHl: 'none',
    changed: [],
    stats: [
      ['Lần build', '#1 (chưa có cache)'],
      ['Thời gian', '0.0s'],
      ['Cache hit', '0'],
      ['Image', '?'],
    ],
  });
  const s = r.state;
  const layerOf = (j: number): Layer => {
    const i = list[j];
    const stackIdx = multi ? i.stage : 0;
    const pos = list.slice(0, j).filter((x) => (multi ? x.stage === i.stage : true)).length;
    return s.stacks[stackIdx][pos];
  };
  const setStat = (k: string, v: string) => {
    const row = s.stats.find((x) => x[0] === k);
    if (row) row[1] = v;
  };
  const push = (...lines: string[]) => {
    s.term.push(...lines);
    if (s.term.length > 40) s.term.splice(0, s.term.length - 40);
  };
  const stepNo = (j: number) => {
    const i = list[j];
    const inStage = list.slice(0, j + 1).filter((x) => x.stage === i.stage).length;
    const tot = i.stage === 0 ? nStage0 : nStage1;
    return multi ? `[${i.stage === 0 ? 'build' : 'runtime'} ${inStage}/${tot}]` : `[${inStage}/${tot}]`;
  };
  const parentKey = (keys: string[], j: number) => {
    const i = list[j];
    for (let p = j - 1; p >= 0; p--) if (list[p].stage === i.stage) return keys[p];
    return 'scratch';
  };
  const pad = (a: string, b: string, w = 44) => `${a}${' '.repeat(Math.max(1, w - a.length - b.length))}${b}`;

  /* ---------- 0. Mở đầu ---------- */
  r.step({
    title: `Một API Node.js và ${file}`,
    note: (
      <>
        <p>
          Bạn có một API viết bằng TypeScript: <code>src/</code>, <code>tests/</code>, <code>package.json</code>. Muốn chạy nó ở bất
          kỳ đâu (máy đồng nghiệp, CI, server) với đúng cùng Node, cùng thư viện, ta đóng gói thành một <b>image</b>.
        </p>
        <p>
          Image gồm các <b>layer hệ thống file chỉ đọc</b> và cấu hình. FROM chọn image nền (có thể đã có nhiều layer); COPY/RUN có thể thêm phần thay đổi, còn CMD/ENV/USER chỉ sửa metadata. Hình gộp toàn bộ layer nền thành một ô và minh hoạ các bước build, không phải số blob thật của image.
        </p>
        {variant === 'naive' && (
          <p className="muted">Bạn đang xem bản "naive". Đổi Inputs sang "đúng thứ tự" hoặc "multi-stage" để so sánh.</p>
        )}
      </>
    ),
    code: `${file}:1`,
    log: log.app(`${file}: ${list.length} lệnh`),
  });

  r.step(
    {
      title: 'docker build gửi build context cho BuildKit',
      note: (
        <>
          <p>
            Dấu <code>.</code> cuối lệnh là <b>build context</b>: thư mục được gói lại và gửi cho BuildKit (bộ build của Docker
            daemon). Chỉ file trong context mới COPY được.
          </p>
          <p>
            File <code>.dockerignore</code> loại bớt <code>node_modules/</code>, <code>.git/</code>, <code>.env</code>. Không có nó,
            context có thể nặng hàng trăm MB và mỗi lần build đều phải gửi lại, chưa kể lộ secret trong <code>.env</code>.
          </p>
        </>
      ),
      code: 'build.sh:3',
      log: [log.os(`docker build -f ${file} -t api:1.0 .`), log.os('transferring context: 2.5MB')],
    },
    () => {
      s.ctxHl = 'all';
      push(
        `[+] Building (${list.length} bước)`,
        ` => [internal] load build definition`,
        ` => [internal] load .dockerignore`,
        pad(' => [internal] load build context', '2.5MB'),
      );
    },
  );

  /* ---------- 1. Build lần đầu ---------- */
  let total1 = 0;
  list.forEach((i, j) => {
    const isMeta = i.kind === 'meta';
    r.step(
      {
        title: isMeta ? `${i.label}: chỉ là metadata` : `${i.cmd} → layer mới`,
        note: firstNote(i, variant),
        code: `${file}:${i.lines}`,
        log: isMeta
          ? log.os(`${i.cmd} (config, 0 B)`)
          : i.kind === 'from'
            ? [log.net(`pull ${i.cmd.replace('FROM ', '').replace(' AS build', '')} (${fmt(i.mb)})`), log.app(`layer sha256:${k1[j].slice(0, 8)}`)]
            : log.app(`${stepNo(j)} ${i.cmd} · ${fmt(i.mb)} · ${sec(i.t)}`),
      },
      () => {
        // layer trước: thôi "đang chạy"
        list.forEach((_, p) => {
          const L = layerOf(p);
          if (L.status === 'run') L.status = 'new';
        });
        const L = layerOf(j);
        L.status = isMeta ? 'new' : 'run';
        L.sub = isMeta || i.kind === 'from' ? L.sub : `sha256:${k1[j].slice(0, 10)}`;
        L.size = fmt(i.mb);
        L.time = isMeta ? '' : sec(i.t);
        total1 += i.t;
        s.ctxHl = i.dep === 'pkg' ? 'pkg' : i.dep === 'ctx' ? 'all' : 'none';
        s.key = { parent: parentKey(k1, j), cmd: i.cmd, content: contentTxt(i, v1), verdict: 'first' };
        push(isMeta ? ` => ${i.cmd}` : pad(` => ${stepNo(j)} ${i.cmd}`, sec(i.t)));
        setStat('Thời gian', sec(total1));
        const sumSt = (st: number) =>
          list
            .slice(0, j + 1)
            .filter((x) => x.stage === st)
            .reduce((a, x) => a + x.mb, 0);
        if (multi) {
          s.stackSub[0] = `node:20 · ${fmt(sumSt(0))}`;
          s.stackSub[1] = i.stage === 1 ? `image cuối · ${fmt(sumSt(1))}` : s.stackSub[1];
        } else s.stackSub[0] = `${fmt(sumSt(0))} · ${list.slice(0, j + 1).filter((x) => x.kind !== 'meta').length} layer`;
      },
    );
  });

  r.step(
    {
      title: `Xong: image api:1.0 nặng ${fmt(imgMb)}`,
      note: (
        <>
          <p>
            BuildKit ghi cấu hình image (danh sách layer theo thứ tự + CMD, ENV, EXPOSE…) và gắn tag. <b>Image ID</b> là hash của chính
            cấu hình đó. Chỉ cùng layer chưa đủ để có cùng Image ID: CMD, ENV và metadata khác cũng phải giống nhau.
          </p>
          {multi ? (
            <p>
              Stage build (1.39 GB) bị <b>bỏ lại</b>: nó chỉ nằm trong cache của máy build. Image <code>api:1.0</code> chỉ gồm các layer
              của stage runtime: <b>{fmt(imgMb)}</b>.
            </p>
          ) : (
            <p>
              <code>docker history</code> liệt kê từng layer và lệnh tạo ra nó. Image <b>{fmt(imgMb)}</b>, trong đó 1.1 GB là base và
              285 MB node_modules có cả devDependency.
            </p>
          )}
        </>
      ),
      code: 'build.sh:4',
      log: [log.ok(`naming to ${REG}:1.0`), log.os(`image sha256:${imgId1}`)],
    },
    () => {
      list.forEach((_, p) => {
        const L = layerOf(p);
        if (L.status === 'run') L.status = 'new';
      });
      s.ctxHl = 'none';
      s.key = null;
      total1 += 1.2;
      push(pad(' => exporting to image', '1.2s'), ` => => writing image sha256:${imgId1}`, ` => => naming to api:1.0`);
      setStat('Thời gian', sec(total1));
      setStat('Image', fmt(imgMb));
      setStat('Cache hit', `0 / ${list.filter((x) => x.kind !== 'meta').length}`);
      if (multi) {
        s.stageDim = true;
        s.stackSub[0] = 'bị bỏ, không vào image';
        s.stackSub[1] = `api:1.0 · ${fmt(imgMb)}`;
      } else s.stackSub[0] = `api:1.0 · ${fmt(imgMb)}`;
    },
  );

  const regRows = (keysNew: string[] | null): RegRow[] =>
    list
      .map((i, j) => ({ i, j }))
      .filter(({ i }) => i.stage === finalStage && i.kind !== 'meta')
      .map(({ i, j }) => {
        const shortL = i.kind === 'from' ? `${i.label.replace('FROM ', '')} (base)` : i.label;
        if (!keysNew) return { layer: shortL, reg: `đẩy ${fmt(i.mb)}`, regTone: 'app' as Tone, srv: '-', srvTone: 'muted' as Tone };
        const same = keysNew[j] === k1[j];
        return {
          layer: shortL,
          reg: same ? 'đã có' : `đẩy ${fmt(i.mb)}`,
          regTone: (same ? 'ok' : 'kernel') as Tone,
          srv: same ? 'đã có' : `tải ${fmt(i.mb)}`,
          srvTone: (same ? 'ok' : 'kernel') as Tone,
        };
      });

  r.step(
    {
      title: 'Push 1.0 lên registry: lần đầu đẩy mọi layer',
      note: (
        <>
          <p>
            Registry lưu từng layer theo <b>digest</b> (hash nội dung), không lưu theo tên image. Lần đầu, mọi layer đều mới nên đều
            phải đẩy lên (thực tế được nén gzip trước khi gửi).
          </p>
          <p className="muted">
            Base <code>node:20</code> thật ra thường đã có sẵn trên Docker Hub, registry riêng có thể "mount" lại thay vì nhận lại toàn
            bộ. Ở đây coi như registry công ty trống.
          </p>
        </>
      ),
      code: 'build.sh:5',
      log: log.net(`push ${REG}:1.0 (${fmt(imgMb)})`),
    },
    () => {
      s.panel = 'registry';
      s.regTitle = 'Push api:1.0 → registry';
      s.reg = regRows(null);
    },
  );

  /* ---------- 2. Sửa code và build lại ---------- */
  const changedFiles =
    change === 'src' ? ['src/'] : change === 'deps' ? ['package.json', 'package-lock.json'] : ['README.md'];
  r.step(
    {
      title: `Bạn ${CHANGE_TXT[change]}, build lại 1.1`,
      note: (
        <>
          <p>
            {change === 'src' && (
              <>
                Bạn sửa một hàm trong <code>src/routes/order.ts</code>. Chuyện xảy ra hàng chục lần mỗi ngày, và CI build lại image ở mỗi
                commit.
              </>
            )}
            {change === 'deps' && (
              <>
                Bạn nâng <code>express</code> lên bản vá bảo mật: <code>package.json</code> và <code>package-lock.json</code> đổi. Chuyện
                này hiếm hơn nhiều so với sửa code.
              </>
            )}
            {change === 'readme' && (
              <>
                Bạn chỉ sửa chính tả trong <code>README.md</code>. Không liên quan gì tới code chạy, nhưng README vẫn nằm trong build
                context.
              </>
            )}
          </p>
          <p>
            Lần này máy đã có cache từ build #1. Với mỗi lệnh, BuildKit tính lại <b>cache key</b> = key của layer cha + chuỗi lệnh +
            checksum file được COPY. Key trùng thì dùng lại layer cũ (<b>CACHED</b>). Trật một lần thì mọi lệnh phía sau trong stage
            đều phải chạy lại, vì layer cha đã khác.
          </p>
        </>
      ),
      code: 'build.sh:6-7',
      log: [log.app(CHANGE_TXT[change]), log.os(`docker build -f ${file} -t api:1.1 .`)],
    },
    () => {
      s.build = 2;
      s.tag = `${REG}:1.1`;
      s.panel = 'cache';
      s.stageDim = false;
      s.changed = changedFiles;
      s.ctxHl = 'none';
      s.term = [];
      s.termTitle = `$ docker build -f ${file} -t api:1.1 .`;
      push(`[+] Building (${list.length} bước)`, pad(' => [internal] load build context', '2.5MB'));
      s.stacks.forEach((st) =>
        st.forEach((L) => {
          L.status = 'old';
          L.time = '';
        }),
      );
      setStat('Lần build', '#2 (có cache từ #1)');
      setStat('Thời gian', '0.0s');
      setStat('Cache hit', '0');
      if (multi) {
        s.stackSub = ['stage build · build #2', 'stage runtime · build #2'];
      } else s.stackSub[0] = 'build #2 · đang so cache';
    },
  );

  let total2 = 0;
  let hits = 0;
  const realCount = list.filter((x) => x.kind !== 'meta').length;
  const stagesToRun = multi ? [0, 1] : [0];
  for (const st of stagesToRun) {
    const idxs = list.map((i, j) => (i.stage === st ? j : -1)).filter((j) => j >= 0);
    let p = 0;
    // nhóm các lệnh trúng cache liên tiếp ở đầu stage
    const hitRun: number[] = [];
    while (p < idxs.length && k2[idxs[p]] === k1[idxs[p]]) hitRun.push(idxs[p++]);
    if (hitRun.length) {
      const allHit = hitRun.length === idxs.length;
      const lastJ = hitRun[hitRun.length - 1];
      const li = list[lastJ];
      const firstLines = list[hitRun[0]].lines.split('-')[0];
      const lastLines = li.lines.split('-').pop();
      r.step(
        {
          title: allHit
            ? `${multi ? (st === 0 ? 'Stage build' : 'Stage runtime') : 'Mọi lệnh'}: CACHED toàn bộ`
            : `${hitRun.length} lệnh đầu: CACHED`,
          note: hitNote(variant, change, st, allHit, hitRun.map((j) => list[j])),
          code: `${file}:${firstLines}-${lastLines}`,
          log: hitRun.filter((j) => list[j].kind !== 'meta').map((j) => log.ok(`CACHED ${stepNo(j)} ${list[j].cmd}`)),
        },
        () => {
          for (const j of hitRun) {
            const L = layerOf(j);
            L.status = 'cached';
            L.time = '';
            if (list[j].kind !== 'meta') {
              hits++;
              push(` => CACHED ${stepNo(j)} ${list[j].cmd}`);
            }
          }
          s.key = { parent: parentKey(k2, lastJ), cmd: li.cmd, content: contentTxt(li, v2), verdict: 'hit' };
          s.ctxHl = li.dep === 'pkg' ? 'pkg' : li.dep === 'ctx' ? 'all' : 'none';
          setStat('Cache hit', `${hits} / ${realCount}`);
        },
      );
    }
    // lệnh trật cache đầu tiên và mọi lệnh sau
    for (; p < idxs.length; p++) {
      const j = idxs[p];
      const i = list[j];
      const first = p === hitRun.length;
      const isMeta = i.kind === 'meta';
      r.step(
        {
          title: isMeta
            ? `${i.label}: ghi lại cấu hình`
            : first
              ? `${i.cmd}: trật cache!`
              : `${i.cmd}: chạy lại vì layer cha đã đổi`,
          note: missNote(variant, change, i, first),
          code: `${file}:${i.lines}`,
          log: isMeta
            ? log.os(`${i.cmd}`)
            : first
              ? [log.warn(`cache miss: ${i.cmd}`), log.app(`${stepNo(j)} ${i.cmd} · ${sec(i.t)}`)]
              : log.warn(`${stepNo(j)} ${i.cmd} chạy lại · ${sec(i.t)}`),
        },
        () => {
          list.forEach((_, q) => {
            layerOf(q).hot = false;
          });
          const L = layerOf(j);
          L.status = 'rerun';
          L.hot = true;
          if (!isMeta) {
            L.sub = i.kind === 'from' ? L.sub : `sha256:${k2[j].slice(0, 10)}`;
            L.time = sec(i.t);
            total2 += i.t;
            push(pad(` => ${stepNo(j)} ${i.cmd}`, sec(i.t)));
          } else push(` => ${i.cmd}`);
          s.key = { parent: parentKey(k2, j), cmd: i.cmd, content: contentTxt(i, v2), verdict: 'miss' };
          s.ctxHl = i.dep === 'pkg' ? 'pkg' : i.dep === 'ctx' ? 'all' : 'none';
          setStat('Thời gian', sec(total2));
        },
      );
    }
  }

  const sameImage = imgId1 === imgId2;
  total2 += sameImage ? 0.2 : 0.9;
  const pushMb = list.reduce((a, i, j) => (i.stage === finalStage && i.kind !== 'meta' && k1[j] !== k2[j] ? a + i.mb : a), 0);

  r.step(
    {
      title: `Build #2 xong sau ${sec(total2)} (lần đầu ${sec(total1)})`,
      note: (
        <>
          <p>
            Có <b>{hits}</b>/{realCount} lệnh dùng lại cache. Thời gian build #2 ≈ <b>{sec(total2)}</b>, so với {sec(total1)} lần đầu.
          </p>
          {sameImage ? (
            <p>
              Mọi layer của image cuối đều trùng: image ID <b>không đổi</b>. Tag <code>1.1</code> chỉ là một cái tên mới trỏ vào đúng
              image cũ. Nhờ COPY --from so checksum của dist, việc sửa README không đẻ ra image mới.
            </p>
          ) : (
            <p>
              Các layer mới cần đẩy lên registry: tổng ≈ <b>{fmt(pushMb)}</b>.{' '}
              {variant === 'naive' && change !== 'deps'
                ? 'Gần 290 MB chỉ vì sửa một file nhỏ: đó là chi phí của COPY . . đứng trước npm install.'
                : 'Phần còn lại dùng chung với 1.0.'}
            </p>
          )}
        </>
      ),
      code: 'build.sh:7',
      log: [
        log.ok(`api:1.1 · ${sec(total2)} · ${hits}/${realCount} CACHED`),
        sameImage ? log.ok('image ID giữ nguyên') : log.os(`image sha256:${imgId2}`),
      ],
    },
    () => {
      list.forEach((_, q) => {
        layerOf(q).hot = false;
      });
      s.key = null;
      s.ctxHl = 'none';
      push(pad(' => exporting to image', sameImage ? '0.2s' : '0.9s'), ` => => writing image sha256:${imgId2}`, ' => => naming to api:1.1');
      setStat('Thời gian', sec(total2));
      setStat('Image', fmt(imgMb));
      if (multi) {
        s.stageDim = true;
        s.stackSub = ['bị bỏ, không vào image', `api:1.1 · ${fmt(imgMb)}`];
      } else s.stackSub[0] = `api:1.1 · ${fmt(imgMb)}`;
    },
  );

  /* ---------- 3. So sánh kích thước ---------- */
  r.step(
    {
      title: 'docker images: so kích thước 3 cách viết',
      note: (
        <>
          <p>
            Naive và "đúng thứ tự" nặng gần như nhau (~1.39 GB): đổi thứ tự lệnh giúp <b>build nhanh</b>, không làm image nhỏ đi.
            Multi-stage mới làm image nhỏ: base Alpine thay vì Debian đầy đủ, không devDependency, không source .ts, không compiler.
          </p>
          <p>
            Image nhỏ nghĩa là: pull nhanh hơn khi scale thêm máy (bài <a href="#/lesson/k8s-deployment">K8s Deployment</a>), khởi động
            pod nhanh hơn, ít package hơn để dính CVE, tốn ít dung lượng registry.
          </p>
        </>
      ),
      code: 'build.sh:8',
      log: log.os(`docker images → api:1.1 ${fmt(imgMb)}`),
    },
    () => {
      s.showSizes = true;
    },
  );

  /* ---------- 4. Push / pull dùng chung layer ---------- */
  r.step(
    {
      title: sameImage ? 'Push 1.1: không có gì mới để đẩy' : `Push 1.1: chỉ đẩy ${fmt(pushMb)}`,
      note: (
        <>
          <p>
            Trước khi gửi một layer, docker hỏi registry: "đã có blob với digest này chưa?". Có rồi thì in{' '}
            <code>Layer already exists</code> và bỏ qua. Vì layer được định danh bằng nội dung, image 1.0 và 1.1 tự động{' '}
            <b>dùng chung</b> mọi layer giống nhau.
          </p>
          <p>
            {sameImage
              ? 'Ở đây registry chỉ nhận thêm một tag mới trỏ vào manifest cũ.'
              : variant === 'multi'
                ? 'Multi-stage + đúng thứ tự: chỉ những layer thật sự đổi mới phải đẩy.'
                : variant === 'naive'
                  ? 'Với bản naive, layer node_modules có digest mới (dù nội dung gần như y hệt) nên phải đẩy lại toàn bộ.'
                  : 'Layer base và node_modules đã có sẵn trên registry từ bản 1.0.'}
          </p>
        </>
      ),
      code: 'build.sh:9',
      log: log.net(`push api:1.1: ${sameImage ? '0 B' : fmt(pushMb)} mới`),
    },
    () => {
      s.showSizes = false;
      s.panel = 'registry';
      s.regTitle = 'Push 1.1 · pull trên server (đang chạy 1.0)';
      s.reg = regRows(k2).map((row) => ({ ...row, srv: '…', srvTone: 'muted' as Tone }));
      s.term = [];
      s.termTitle = `$ docker push ${REG}:1.1`;
      list.forEach((i, j) => {
        if (i.stage !== finalStage || i.kind === 'meta') return;
        push(k1[j] === k2[j] ? `${k2[j].slice(0, 12)}: Layer already exists` : `${k2[j].slice(0, 12)}: Pushed`);
      });
      push(`1.1: digest: sha256:${hx(`m${imgId2}`)} size: 1987`);
    },
  );

  r.step(
    {
      title: 'Server pull 1.1: chỉ tải layer còn thiếu',
      note: (
        <>
          <p>
            Server production đang chạy 1.0 nên đã có các layer cũ trong <code>/var/lib/docker</code>. <code>docker pull</code> đọc
            manifest, so digest từng layer và chỉ tải phần thiếu ({sameImage ? '0 B' : fmt(pushMb)}). Thứ tự lệnh tốt và image nhỏ
            làm deploy nhanh hơn ở mọi máy, không riêng máy build.
          </p>
          <p>
            Pipeline CI/CD tự động hoá đúng chuỗi build → push → pull này. Xem bài <a href="#/lesson/cicd-deploy">CI/CD & deploy</a>.
          </p>
        </>
      ),
      code: 'build.sh:11',
      log: log.net(`pull: ${sameImage ? 'Image is up to date' : `tải ${fmt(pushMb)}`}`),
    },
    () => {
      s.reg = regRows(k2);
      s.term = [];
      s.termTitle = `$ docker pull ${REG}:1.1`;
      push('1.1: Pulling from api');
      list.forEach((i, j) => {
        if (i.stage !== finalStage || i.kind === 'meta') return;
        push(k1[j] === k2[j] ? `${k2[j].slice(0, 12)}: Already exists` : `${k2[j].slice(0, 12)}: Pull complete`);
      });
      push(sameImage ? 'Status: Image is up to date' : 'Status: Downloaded newer image');
    },
  );

  /* ---------- 5. Tổng kết ---------- */
  r.step(
    {
      title: 'Tổng kết: thứ tự lệnh quyết định cache, multi-stage quyết định kích thước',
      note: (
        <>
          <p>
            Quy tắc: lệnh nào <b>ít đổi</b> đặt trước, lệnh nào <b>hay đổi</b> đặt sau. COPY manifest → cài dependency → COPY source →
            build. Một lệnh trật cache kéo theo mọi lệnh sau nó trong cùng stage.
          </p>
          <p>
            Thử đổi Inputs: <b>naive + sửa src</b> (npm install chạy lại mỗi commit), <b>đúng thứ tự + nâng express</b> (npm ci chạy
            lại là đúng), <b>multi-stage + sửa README</b> (image ID không đổi).
          </p>
        </>
      ),
      log: log.ok(`${variant}: ${fmt(imgMb)} · rebuild ${sec(total2)}`),
    },
    () => {
      s.panel = 'cache';
      s.showSizes = true;
    },
  );

  return r.frames;
}

function hitNote(variant: Variant, change: Change, st: number, allHit: boolean, items: Ins[]): ReactNode {
  const names = items
    .filter((i) => i.kind !== 'meta')
    .map((i) => i.cmd)
    .join(', ');
  if (variant === 'multi' && st === 1) {
    return allHit ? (
      <p>
        Cả stage runtime trúng cache. Đặc biệt <code>COPY --from=build</code>: dù stage build vừa chạy lại <code>tsc</code>, file{' '}
        <code>dist/</code> sinh ra giống hệt từng byte (README không ảnh hưởng code), checksum không đổi nên layer cũ được dùng lại.
      </p>
    ) : (
      <p>
        Stage runtime có chuỗi cache riêng. {names} trúng cache vì package*.json không đổi. Dependency production không phải cài lại.
      </p>
    );
  }
  if (allHit) return <p>Không lệnh nào có input đổi, mọi layer được dùng lại.</p>;
  if (variant === 'naive')
    return (
      <p>
        <code>FROM</code> và <code>WORKDIR</code> không phụ thuộc file nào trong context nên trúng cache. Nhưng lệnh kế tiếp là{' '}
        <code>COPY . .</code>…
      </p>
    );
  return (
    <>
      <p>
        {names}: trúng cache.{' '}
        {change !== 'deps' && (
          <>
            Checksum của <code>package*.json</code> không đổi, nên layer node_modules 285 MB được dùng lại ngay, mất 0 giây.
          </>
        )}
      </p>
      {change !== 'deps' && (
        <p>
          Đây chính là lý do tách <code>COPY package*.json</code> ra trước: <b>{CHANGE_TXT[change]}</b> không chạm vào manifest.
        </p>
      )}
    </>
  );
}

function missNote(variant: Variant, change: Change, i: Ins, first: boolean): ReactNode {
  if (i.kind === 'meta')
    return <p>Metadata được ghi lại vào cấu hình image mới. Tốn 0 giây, 0 byte, nhưng image có ID mới vì danh sách layer đã đổi.</p>;
  if (first) {
    if (i.dep === 'ctx')
      return (
        <>
          <p>
            <code>COPY . .</code> tính checksum mọi file trong context. {CHANGE_TXT[change][0].toUpperCase() + CHANGE_TXT[change].slice(1)}{' '}
            làm checksum khác → key khác → <b>cache miss</b>. Layer được tạo lại.
          </p>
          {change === 'readme' && (
            <p className="muted">
              Chỉ một file README cũng đủ làm trật cache. Thêm <code>README.md</code>, <code>*.md</code>, <code>tests/</code> vào{' '}
              <code>.dockerignore</code> nếu image không cần chúng.
            </p>
          )}
          {variant === 'naive' && <p>Từ đây trở lên, mọi lệnh đều có layer cha mới nên đều phải chạy lại.</p>}
        </>
      );
    if (i.dep === 'pkg')
      return (
        <p>
          <code>package.json</code> và lock file đổi → checksum đổi → cache miss. Lần này cài lại dependency là <b>đúng</b>: danh sách
          thư viện thật sự khác. Thứ tự tốt không tránh được việc này, nó chỉ đảm bảo việc này xảy ra khi và chỉ khi dependency đổi.
        </p>
      );
    if (i.dep === 'dist')
      return (
        <p>
          <code>tsc</code> sinh ra <code>dist/</code> khác (code đã sửa) nên checksum khác: layer 1.8 MB này là phần duy nhất thật sự mới
          trong image chạy.
        </p>
      );
  }
  if (i.id === 'deps' && variant === 'naive')
    return (
      <>
        <p>
          Đây là cái giá của thứ tự sai: <b>{CHANGE_TXT[change]}</b> nhưng <code>npm install</code> phải chạy lại từ đầu: tải lại 285
          MB, mất ~52 giây. Lý do: layer cha (<code>COPY . .</code>) đã đổi, mà cache key của RUN gồm layer cha.
        </p>
        <p>
          Trên CI build mỗi commit, 10 dev × 10 commit/ngày là hơn 1 giờ chỉ để cài lại những thư viện y hệt. Đổi Inputs sang "đúng thứ
          tự" để so.
        </p>
      </>
    );
  if (i.id === 'deps' || i.id === 'rdeps')
    return (
      <p>
        Cài lại dependency{i.id === 'rdeps' ? ' production' : ''} vì layer cha (package*.json) đã đổi. {sec(i.t)} là chi phí hợp lý khi
        thật sự thêm hoặc nâng thư viện.
      </p>
    );
  if (i.id === 'tsc')
    return (
      <p>
        Biên dịch lại TypeScript vì source (layer cha) đã đổi. {sec(i.t)}: phần việc thật sự cần làm khi code đổi.
        {change === 'readme' && ' (Kết quả dist/ thật ra giống hệt lần trước, nhưng Docker chỉ biết điều đó sau khi chạy.)'}
      </p>
    );
  if (i.id === 'ctx') return <p>Layer cha đã đổi nên lệnh COPY này cũng phải tạo lại layer, dù source không đổi.</p>;
  if (i.id === 'dist')
    return (
      <p>
        Layer cha (dependency production) đã đổi nên phải chép lại <code>dist/</code>, dù nội dung dist có thể giống hệt.
      </p>
    );
  return <p>Layer cha đã đổi, nên lệnh này phải chạy lại.</p>;
}

/* ---------------- Hiển thị ---------------- */

const ST_TONE: Record<LStatus, Tone> = {
  todo: 'muted',
  run: 'app',
  new: 'app',
  cached: 'ok',
  rerun: 'kernel',
  old: 'muted',
};

function statusTxt(L: Layer): string {
  switch (L.status) {
    case 'todo':
      return L.meta ? 'chờ' : 'chờ…';
    case 'run':
      return L.meta ? 'ghi config' : `đang chạy · ${L.time}`;
    case 'new':
      return L.meta ? 'config' : `MỚI · ${L.time}`;
    case 'cached':
      return 'CACHED';
    case 'rerun':
      return L.meta ? 'config mới' : `CHẠY LẠI · ${L.time}`;
    case 'old':
      return 'cache từ #1';
  }
}

function LayerRow({ x, y, w, L }: { x: number; y: number; w: number; L: Layer }) {
  const tone: Tone = L.base && L.status !== 'todo' && L.status !== 'old' ? (L.status === 'cached' ? 'ok' : 'dns') : ST_TONE[L.status];
  const faint = L.status === 'todo' || L.status === 'old';
  const strong = L.status === 'run' || L.hot;
  return (
    <g className={`fit-box tone-${tone}`} transform={`translate(${x},${y})`} style={{ opacity: L.status === 'todo' ? 0.5 : 1 }}>
      <rect
        className="fit-frame"
        width={w}
        height={42}
        rx={6}
        style={{
          fill: faint ? 'var(--bg)' : 'var(--tone-bg)',
          stroke: 'var(--tone)',
          strokeWidth: strong ? 2.6 : 1.3,
          strokeDasharray: L.meta || L.status === 'todo' ? '5 4' : undefined,
          transition: 'fill .3s, stroke-width .3s',
        }}
      />
      <text x={10} y={17} fontSize={14}>
        {L.label}
      </text>
      <text x={w - 10} y={17} fontSize={11.5} textAnchor="end" className="mono" style={{ fill: 'var(--muted)' }}>
        {L.size}
      </text>
      <text x={10} y={34} fontSize={10} className="mono" style={{ fill: 'var(--muted)' }}>
        {L.sub}
      </text>
      <text x={w - 10} y={34} fontSize={12.5} textAnchor="end" style={{ fill: faint ? 'var(--muted)' : 'var(--tone)', fontWeight: 600 }}>
        {statusTxt(L)}
      </text>
    </g>
  );
}

function StackBox({ x, w, title, sub, layers, dim }: { x: number; w: number; title: string; sub: string; layers: Layer[]; dim?: boolean }) {
  const pitch = 50;
  const bottom = 502;
  return (
    <>
      <Box x={x} y={40} w={w} h={472} title={title} sub={sub} tone={dim ? 'muted' : 'app'} dim={dim} dashed={dim} />
      {layers.map((L, k) => (
        <LayerRow key={L.id} x={x + 10} y={bottom - (k + 1) * pitch + 6} w={w - 20} L={L} />
      ))}
    </>
  );
}

const CTX_FILES: { name: string; size: string; group: 'pkg' | 'src' | 'ign' }[] = [
  { name: 'package.json', size: '1 kB', group: 'pkg' },
  { name: 'package-lock.json', size: '411 kB', group: 'pkg' },
  { name: 'src/', size: '1.6 MB', group: 'src' },
  { name: 'tests/', size: '0.4 MB', group: 'src' },
  { name: 'README.md', size: '6 kB', group: 'src' },
  { name: 'Dockerfile', size: '1 kB', group: 'src' },
  { name: 'node_modules/', size: '310 MB', group: 'ign' },
  { name: '.git/', size: '48 MB', group: 'ign' },
  { name: '.env', size: '1 kB', group: 'ign' },
];

function ContextBox({ s }: { s: S }) {
  return (
    <>
      <Box x={398} y={40} w={190} h={472} title="Build context" sub="thư mục . trên máy bạn" tone="hw" />
      <Html x={406} y={92} w={174} h={410}>
        <div style={{ fontSize: 12.5, lineHeight: 1.35 }}>
          {CTX_FILES.map((f) => {
            const sent = f.group !== 'ign';
            const hl = sent && (s.ctxHl === 'all' || (s.ctxHl === 'pkg' && f.group === 'pkg'));
            const changed = s.changed.includes(f.name);
            return (
              <div
                key={f.name}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  gap: 4,
                  padding: '3px 6px',
                  marginBottom: 3,
                  borderRadius: 6,
                  border: `1.5px solid ${changed ? 'var(--c-danger)' : hl ? 'var(--c-app)' : 'var(--line-2)'}`,
                  background: hl ? 'color-mix(in srgb, var(--c-app) 14%, transparent)' : 'transparent',
                  opacity: sent ? 1 : 0.55,
                  textDecoration: sent ? 'none' : 'line-through',
                }}
              >
                <span style={{ fontFamily: 'var(--mono)', fontSize: 11 }}>{f.name}</span>
                <span style={{ fontFamily: 'var(--mono)', fontSize: 10.5, color: 'var(--muted)' }}>{f.size}</span>
              </div>
            );
          })}
          <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>3 mục cuối bị .dockerignore loại, không gửi.</div>
          {s.changed.length > 0 && (
            <div style={{ fontSize: 12.5, color: 'var(--c-danger)', marginTop: 6 }}>Viền đỏ: file vừa sửa ở build #2</div>
          )}
          {s.ctxHl !== 'none' && (
            <div style={{ fontSize: 12.5, color: 'var(--c-app)', marginTop: 4 }}>Nền xanh: file lệnh hiện tại đọc vào</div>
          )}
        </div>
      </Html>
    </>
  );
}

function Terminal({ s }: { s: S }) {
  const lines = s.term.slice(-11);
  return (
    <Html x={600} y={40} w={340} h={232}>
      <div
        style={{
          height: '100%',
          borderRadius: 10,
          border: '1.5px solid var(--line-2)',
          background: 'var(--panel-2)',
          padding: '6px 9px',
          fontFamily: 'var(--mono)',
          fontSize: 10.5,
          lineHeight: 1.62,
        }}
      >
        <div style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: 'var(--c-app)', fontWeight: 600 }}>
          {s.termTitle}
        </div>
        {lines.map((t, i) => (
          <div
            key={i}
            style={{
              whiteSpace: 'pre',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              color: /CACHED|already|Already|up to date/.test(t)
                ? 'var(--c-ok)'
                : /Pushed|Pull complete/.test(t)
                  ? 'var(--c-kernel)'
                  : 'var(--text)',
            }}
          >
            {t}
          </div>
        ))}
      </div>
    </Html>
  );
}

const SIZES: { v: Variant; name: string; mb: number; note: string }[] = [
  { v: 'naive', name: 'naive', mb: 1389, note: 'node:20 + devDeps + src' },
  { v: 'good', name: 'đúng thứ tự', mb: 1389, note: 'build nhanh, size như cũ' },
  { v: 'multi', name: 'multi-stage', mb: 199, note: 'alpine + deps prod + dist' },
];

function SizeChart({ variant }: { variant: Variant }) {
  return (
    <Html x={600} y={40} w={340} h={232}>
      <div className="minitable tone-app" style={{ padding: '6px 10px', height: '100%' }}>
        <div style={{ fontSize: 15, marginBottom: 6 }}>Kích thước image cuối</div>
        {SIZES.map((x) => {
          const on = x.v === variant;
          return (
            <div key={x.v} style={{ marginBottom: 9 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                <span style={{ fontWeight: on ? 700 : 400 }}>
                  {x.name}
                  {on ? ' (đang xem)' : ''}
                </span>
                <span style={{ fontFamily: 'var(--mono)', fontSize: 11.5 }}>{fmt(x.mb)}</span>
              </div>
              <div style={{ height: 12, borderRadius: 4, background: 'var(--bg)', border: '1px solid var(--line-2)' }}>
                <div
                  style={{
                    width: `${(x.mb / 1389) * 100}%`,
                    height: '100%',
                    borderRadius: 3,
                    background: x.v === 'multi' ? 'var(--c-ok)' : 'var(--c-kernel)',
                    opacity: on ? 1 : 0.45,
                  }}
                />
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>{x.note}</div>
            </div>
          );
        })}
      </div>
    </Html>
  );
}

function KeyPanel({ s }: { s: S }) {
  const k = s.key;
  const row = (a: string, b: string) => (
    <div style={{ display: 'flex', gap: 6, whiteSpace: 'nowrap' }}>
      <span style={{ color: 'var(--muted)', minWidth: 58 }}>{a}</span>
      <span style={{ fontFamily: 'var(--mono)', fontSize: 10.5, overflow: 'hidden', textOverflow: 'ellipsis' }}>{b}</span>
    </div>
  );
  const verdict =
    k?.verdict === 'hit'
      ? { t: '= key cũ → CACHED, dùng lại layer', c: 'var(--c-ok)' }
      : k?.verdict === 'miss'
        ? { t: '≠ key cũ → MISS, chạy lệnh', c: 'var(--c-kernel)' }
        : { t: 'cache trống → chạy lệnh, lưu key', c: 'var(--c-app)' };
  return (
    <Html x={600} y={282} w={340} h={126}>
      <div className="minitable tone-kernel" style={{ padding: '4px 9px', height: '100%', fontSize: 12.5, lineHeight: 1.55 }}>
        <div style={{ fontSize: 14.5 }}>Cache key của lệnh hiện tại</div>
        {k ? (
          <>
            {row('layer cha', k.parent === 'scratch' ? '(không có)' : `sha256:${k.parent}`)}
            {row('lệnh', k.cmd)}
            {row('nội dung', k.content)}
            <div style={{ color: verdict.c, fontWeight: 700 }}>{verdict.t}</div>
          </>
        ) : (
          <div style={{ color: 'var(--muted)' }}>key = hash(layer cha + chuỗi lệnh + checksum file COPY)</div>
        )}
      </div>
    </Html>
  );
}

function Stats({ s }: { s: S }) {
  return (
    <Html x={600} y={418} w={340} h={94}>
      <div className="minitable tone-muted" style={{ padding: '4px 9px', height: '100%', fontSize: 12.5, lineHeight: 1.6 }}>
        {s.stats.map(([a, b]) => (
          <div key={a} style={{ display: 'flex', justifyContent: 'space-between', whiteSpace: 'nowrap' }}>
            <span style={{ color: 'var(--muted)' }}>{a}</span>
            <span style={{ fontFamily: 'var(--mono)', fontSize: 11.5 }}>{b}</span>
          </div>
        ))}
      </div>
    </Html>
  );
}

function RegistryPanel({ s }: { s: S }) {
  return (
    <Html x={600} y={282} w={340} h={230}>
      <div className="minitable tone-net">
        <div className="minitable-title">{s.regTitle}</div>
        <table>
          <thead>
            <tr>
              <th>layer</th>
              <th>registry</th>
              <th>server</th>
            </tr>
          </thead>
          <tbody>
            {s.reg.map((row, i) => (
              <tr key={i}>
                <td style={{ fontSize: 10.5 }}>{row.layer}</td>
                <td style={{ color: `var(--c-${row.regTone})`, fontSize: 11 }}>{row.reg}</td>
                <td style={{ color: `var(--c-${row.srvTone})`, fontSize: 11 }}>{row.srv}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Html>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const variant = (['naive', 'good', 'multi'].includes(String(inputs.variant)) ? String(inputs.variant) : 'naive') as Variant;
  const multi = variant === 'multi';
  const tag = s.tag.replace(`${REG}:`, 'api:');
  return (
    <Stage label="Docker build: layer và cache">
      {multi ? (
        <>
          <StackBox x={20} w={280} title="Stage build" sub={s.stackSub[0]} layers={s.stacks[0]} dim={s.stageDim} />
          <StackBox x={308} w={280} title={`Image ${tag}`} sub={s.stackSub[1]} layers={s.stacks[1]} />
          <Label x={304} y={530} anchor="middle" size={12} tone="muted">
            đọc từ dưới lên: ô base gộp các layer nền; metadata không thêm dữ liệu
          </Label>
        </>
      ) : (
        <>
          <StackBox x={20} w={368} title={`Image ${tag}`} sub={s.stackSub[0]} layers={s.stacks[0]} />
          <ContextBox s={s} />
          <Label x={204} y={530} anchor="middle" size={12} tone="muted">
            đọc từ dưới lên: ô base gộp các layer nền; metadata không thêm dữ liệu
          </Label>
        </>
      )}
      {s.showSizes ? <SizeChart variant={variant} /> : <Terminal s={s} />}
      {s.panel === 'registry' ? (
        <RegistryPanel s={s} />
      ) : (
        <>
          <KeyPanel s={s} />
          <Stats s={s} />
        </>
      )}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần image</h2>
      <p>
        "Máy tôi chạy được" thường hỏng ở chỗ khác phiên bản Node, thiếu thư viện hệ thống, khác biến môi trường. Image gói{' '}
        <b>mọi thứ app cần để chạy</b> (hệ điều hành tối thiểu, runtime, node_modules, code đã build, lệnh khởi động) thành một khối
        bất biến, có địa chỉ là hash. Máy dev, CI và production chạy <b>đúng cùng một image</b>, chỉ khác cấu hình truyền vào (biến môi
        trường, secret).
      </p>

      <h2>Layer là gì</h2>
      <p>
        <code>FROM</code> chọn image nền và bắt đầu stage. <code>COPY</code>, <code>ADD</code>, <code>RUN</code> tạo thay đổi hệ thống file; <code>WORKDIR</code> cũng có thể tạo thư mục nếu chưa có. Layer mô tả file <i>thêm, sửa, xoá</i> so với nền trước đó. Lúc chạy, overlay filesystem xếp chồng các layer thành một cây thư mục duy nhất (bài{' '}
        <a href="#/lesson/docker-container">Container bên trong</a>). Các lệnh <code>ENV</code>, <code>EXPOSE</code>, <code>CMD</code>,{' '}
        <code>USER</code> chỉ sửa cấu hình image, không tạo dữ liệu.
      </p>
      <p>
        Layer được định danh bằng <b>digest</b> (sha256 của nội dung). Hai image khác nhau có layer giống nhau thì chỉ lưu một lần trên
        đĩa, trên registry, và chỉ tải một lần khi pull.
      </p>
      <p>
        Hệ quả quan trọng: <b>layer không thể xoá bớt</b>. <code>RUN rm -rf /tmp/cache</code> ở lệnh sau chỉ thêm một "dấu xoá"
        (whiteout); dữ liệu vẫn nằm ở layer dưới, image không nhỏ đi. Muốn dọn thì phải dọn <b>trong cùng một lệnh RUN</b>, hoặc dùng
        multi-stage.
      </p>

      <h2>Build cache hoạt động thế nào</h2>
      <ul>
        <li>
          <b>FROM</b>: theo digest của image base.
        </li>
        <li>
          <b>RUN</b>: layer cha + <b>chuỗi lệnh</b>. Docker không biết lệnh đó đọc mạng hay đọc file nào. <code>RUN apt-get update</code>{' '}
          viết riêng một dòng sẽ được cache mãi, danh sách package cũ dần.
        </li>
        <li>
          <b>COPY / ADD</b>: layer cha + <b>checksum nội dung</b> các file được chép (không xét thời gian sửa file).
        </li>
        <li>
          Trật cache ở một lệnh → <b>mọi lệnh sau trong cùng stage</b> chạy lại, vì key của chúng chứa key của layer cha.
        </li>
      </ul>

      <h2>So sánh 3 cách viết (số liệu trong mô phỏng)</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>naive</th>
            <th>đúng thứ tự</th>
            <th>multi-stage</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Sửa 1 file .ts</td>
            <td>~63s (cài lại deps)</td>
            <td>~11s</td>
            <td>~11s</td>
          </tr>
          <tr>
            <td>Nâng 1 dependency</td>
            <td>~63s</td>
            <td>~56s</td>
            <td>~73s (2 lần cài)</td>
          </tr>
          <tr>
            <td>Kích thước image</td>
            <td>1.39 GB</td>
            <td>1.39 GB</td>
            <td>~199 MB</td>
          </tr>
          <tr>
            <td>Phải push khi sửa code</td>
            <td>~289 MB</td>
            <td>~3.9 MB</td>
            <td>~1.8 MB</td>
          </tr>
          <tr>
            <td>devDeps, compiler, source .ts trong image</td>
            <td>có</td>
            <td>có</td>
            <td>không</td>
          </tr>
        </tbody>
      </table>
      <p className="muted">
        Multi-stage chạy song song hai stage nên thời gian thực thường thấp hơn tổng cộng dồn. Có thể dùng thêm{' '}
        <code>RUN --mount=type=cache,target=/root/.npm npm ci</code> để giữ cache của npm giữa các lần build ngay cả khi layer bị trật.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>COPY . . trước npm install.</b> Mỗi commit cài lại toàn bộ dependency. Sửa: COPY manifest → cài → COPY source.
        </li>
        <li>
          <b>Không có .dockerignore.</b> Chép cả <code>node_modules</code> của máy host (sai OS/kiến trúc với module native như bcrypt),{' '}
          <code>.git</code>, và <code>.env</code> chứa secret vào image.
        </li>
        <li>
          <b>Secret trong layer.</b> <code>COPY .npmrc</code> rồi <code>RUN rm .npmrc</code>: token vẫn đọc được bằng{' '}
          <code>docker save</code>. Dùng <code>RUN --mount=type=secret</code>.
        </li>
        <li>
          <b>Dùng tag latest.</b> Không biết đang chạy bản nào, không rollback được. Tag theo git SHA hoặc version.
        </li>
        <li>
          <b>CMD ["npm","start"].</b> npm thành PID 1, SIGTERM không tới được node, container bị kill sau 10s thay vì tắt êm (bài{' '}
          <a href="#/lesson/graceful-shutdown">Graceful shutdown</a>).
        </li>
        <li>
          <b>Chạy bằng root.</b> Thêm <code>USER node</code>; một lỗ hổng trong app sẽ ít quyền hơn.
        </li>
        <li>
          <b>CI không có cache.</b> Runner CI thường là máy mới mỗi lần: cần <code>--cache-from</code>/<code>--cache-to</code> (ví dụ{' '}
          <code>type=registry</code> hoặc <code>type=gha</code>) để dùng lại layer (bài <a href="#/lesson/cicd-deploy">CI/CD</a>).
        </li>
      </ul>

      <h2>Lệnh để tự quan sát</h2>
      <pre>
        <code>{`# Xem từng bước, CACHED hay chạy thật
docker build --progress=plain -t api:dev .

# Từng layer: lệnh tạo ra, kích thước
docker history api:dev
docker image inspect api:dev --format '{{json .RootFS.Layers}}'

# Công cụ xem nội dung từng layer, tìm file thừa
dive api:dev

# Dung lượng image, build cache trên máy
docker system df
docker builder prune      # xoá build cache

# CI: lưu/đọc cache trên registry
docker buildx build --cache-from type=registry,ref=reg/api:cache \\
  --cache-to type=registry,ref=reg/api:cache,mode=max --push -t reg/api:$GIT_SHA .`}</code>
      </pre>

      <h2>Liên quan</h2>
      <ul>
        <li>
          <a href="#/lesson/docker-container">Container bên trong: namespace & cgroup</a>: image được "chạy" thế nào.
        </li>
        <li>
          <a href="#/lesson/docker-compose">Docker network & Compose</a>: chạy image cùng Postgres, Redis.
        </li>
        <li>
          <a href="#/lesson/cicd-deploy">CI/CD & chiến lược deploy</a>: build, push, deploy tự động.
        </li>
        <li>
          <a href="#/lesson/k8s-deployment">K8s Deployment</a>: kéo image về hàng chục node.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'docker-image',
  section: 'infra',
  order: 741,
  level: 'Junior',
  title: 'Docker image: Dockerfile, layer & build cache',
  short: 'Docker image',
  summary:
    'Dockerfile tạo các layer hệ thống file và metadata. Xem build cache, thứ tự lệnh, multi-stage build và vì sao image nhỏ quan trọng.',
  code: [
    { name: 'Dockerfile.naive', lang: 'shell', source: DOCKERFILE_NAIVE, caption: 'Cách viết phổ biến nhưng phá cache' },
    { name: 'Dockerfile', lang: 'shell', source: DOCKERFILE_GOOD, caption: 'Đúng thứ tự: manifest → npm ci → source' },
    { name: 'Dockerfile.multi', lang: 'shell', source: DOCKERFILE_MULTI, caption: 'Multi-stage: build ở stage 1, chạy ở stage 2' },
    { name: 'build.sh', lang: 'shell', source: BUILD_SH, caption: 'Lệnh build, push, pull' },
  ],
  inputs: [
    {
      key: 'variant',
      label: 'Dockerfile',
      type: 'select',
      options: [
        { value: 'naive', label: 'Naive: COPY . . trước npm install' },
        { value: 'good', label: 'Đúng thứ tự: package*.json trước' },
        { value: 'multi', label: 'Multi-stage (build + runtime alpine)' },
      ],
    },
    {
      key: 'change',
      label: 'Trước build #2, bạn đổi gì?',
      type: 'select',
      options: [
        { value: 'src', label: 'Sửa code trong src/' },
        { value: 'deps', label: 'Nâng phiên bản một dependency' },
        { value: 'readme', label: 'Chỉ sửa README.md' },
      ],
      hint: 'Quan sát lệnh nào CACHED, lệnh nào chạy lại',
    },
  ],
  defaults: { variant: 'naive', change: 'src' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Layer mới tạo (build #1)' },
    { tone: 'ok', label: 'CACHED: dùng lại layer' },
    { tone: 'kernel', label: 'Trật cache, chạy lại' },
    { tone: 'dns', label: 'Base image (FROM)' },
    { tone: 'muted', label: 'Chưa chạy / metadata' },
    { tone: 'hw', label: 'Build context' },
  ],
};

export default lesson;
