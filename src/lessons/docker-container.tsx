import type { ReactNode } from 'react';
import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Packet, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Mem = '128' | '256' | '512' | 'none';
type Scenario = 'normal' | 'leak';

interface Proc {
  pid: string;
  ppid: string;
  cmd: string;
  tone: Tone;
  ct?: boolean;
  dead?: boolean;
}

interface NsRow {
  name: string;
  inside: string;
  host: string;
  on: boolean;
}

interface FsRow {
  name: string;
  files: string;
  kind: 'merged' | 'upper' | 'lower';
}

interface S {
  mode: 'run' | 'vm';
  chain: number[];
  tok: null | { at: number; text: string; key: string; tone: Tone };
  procs: Proc[];
  procHl: string[];
  ns: NsRow[];
  nsHl: string[];
  fs: FsRow[];
  fsHl: number[];
  fsOn: boolean;
  cgOn: boolean;
  usage: number;
  hostUsed: number;
  cgEvent: string;
  cgTone: Tone;
  ct: 'none' | 'creating' | 'running' | 'oom' | 'exited';
  vmTable: boolean;
}

const CID = 'a1b2c3d4e5f6';
const HOST_RAM = 4096;

const TERMINAL_SH = `# Trên host Linux "prod-01", bạn gõ:
MEM=256m        # đổi trong Inputs
docker run -d --name api -m $MEM --cpus 1 --restart unless-stopped -p 8080:3000 api:1.1
docker exec api ps -o pid,user,args          # nhìn từ bên trong
ps -eo pid,ppid,args | grep -E 'shim|node'    # nhìn từ host
docker exec api hostname
docker exec api ip -br addr
cat /sys/fs/cgroup/system.slice/docker-${CID}*.scope/memory.max
docker stats api --no-stream
docker inspect api --format '{{.State.OOMKilled}} {{.State.ExitCode}}'
docker diff api
docker stop api                              # gửi SIGTERM cho PID 1
`;

const RUNC_C = `// runc (rút gọn): biến config.json thành một tiến trình bị cô lập
int flags = CLONE_NEWPID | CLONE_NEWNET | CLONE_NEWNS
          | CLONE_NEWUTS | CLONE_NEWIPC | CLONE_NEWCGROUP | SIGCHLD;
pid_t pid = clone(child_main, stack, flags, &cfg);  // host: pid 48213
char *cg = "/sys/fs/cgroup/system.slice/docker-${CID}.scope";
write_file(cg, "memory.max", cfg.memory_limit);    // vd 268435456
write_file(cg, "cpu.max", "100000 100000");        // 1 CPU
write_file(cg, "pids.max", "4096");
write_file(cg, "cgroup.procs", pid);               // nhốt vào cgroup

int child_main(struct config *cfg) {
    sethostname("${CID}", 12);                // UTS ns
    mount("overlay", cfg->rootfs, "overlay", 0,       // MNT ns
          "lowerdir=L3:L2:L1,upperdir=U,workdir=W");
    pivot_root(cfg->rootfs, ".old"); umount2(".old", MNT_DETACH);
    mount("proc", "/proc", "proc", 0, NULL);          // ps chỉ thấy PID ns này
    drop_capabilities(cfg); apply_seccomp(cfg);
    execve("/usr/local/bin/node", argv, envp);        // thành PID 1
}
`;

const OOM_TXT = `# dmesg trên host khi cgroup vượt memory.max (ví dụ -m 256m)
node invoked oom-killer: gfp_mask=0xcc0(GFP_KERNEL), order=0
memory: usage 262144kB, limit 262144kB, failcnt 1873
Memory cgroup stats for /system.slice/docker-${CID}.scope
Tasks state (memory values in pages):
[  pid  ]   uid  tgid total_vm    rss  name
[  48213]  1000 48213  2731520  65410  node
oom-kill:constraint=CONSTRAINT_MEMCG,task=node,pid=48213,uid=1000
Memory cgroup out of memory: Killed process 48213 (node)
`;

const CHAIN = [
  { t: 'docker CLI', s: 'lệnh bạn gõ', tone: 'app' as Tone },
  { t: 'dockerd', s: 'REST qua docker.sock', tone: 'net' as Tone },
  { t: 'containerd', s: 'image, snapshot', tone: 'net' as Tone },
  { t: 'containerd-shim', s: 'cha của container', tone: 'net' as Tone },
  { t: 'runc', s: 'OCI runtime', tone: 'kernel' as Tone },
  { t: 'Linux kernel', s: 'clone · cgroup', tone: 'kernel' as Tone },
];
const CX = (i: number) => 20 + i * 156;

const NS0: NsRow[] = [
  { name: 'PID', inside: '-', host: '-', on: false },
  { name: 'NET', inside: '-', host: '-', on: false },
  { name: 'MNT', inside: '-', host: '-', on: false },
  { name: 'UTS', inside: '-', host: '-', on: false },
  { name: 'IPC', inside: '-', host: '-', on: false },
  { name: 'CGROUP', inside: '-', host: '-', on: false },
];

function mb(n: number) {
  return n >= 1024 ? `${(n / 1024).toFixed(1)} GB` : `${Math.round(n)} MB`;
}

/* ---------------- Build ---------------- */

function build(inputs: Record<string, unknown>) {
  const memIn = String(inputs.mem ?? '256');
  const mem: Mem = (['128', '256', '512', 'none'].includes(memIn) ? memIn : '256') as Mem;
  const scenario: Scenario = String(inputs.scenario) === 'leak' ? 'leak' : 'normal';
  const limit = mem === 'none' ? null : Number(mem);
  const limTxt = limit ? `${limit} MB` : 'không giới hạn';
  const memFlag = limit ? `-m ${limit}m` : '(không có -m)';

  const r = recorder<S>({
    mode: 'run',
    chain: [0],
    tok: null,
    procs: [
      { pid: '1', ppid: '0', cmd: 'systemd', tone: 'muted' },
      { pid: '640', ppid: '1', cmd: 'sshd', tone: 'muted' },
      { pid: '790', ppid: '1', cmd: 'containerd', tone: 'net' },
      { pid: '812', ppid: '1', cmd: 'dockerd', tone: 'net' },
      { pid: '1022', ppid: '1', cmd: 'postgres (dịch vụ trên host)', tone: 'muted' },
    ],
    procHl: [],
    ns: structuredClone(NS0),
    nsHl: [],
    fs: [
      { name: 'merged (/)', files: 'chưa mount', kind: 'merged' },
      { name: 'upper (rw)', files: 'chưa tạo', kind: 'upper' },
      { name: 'L3 (ro)', files: 'COPY dist · 1.8 MB', kind: 'lower' },
      { name: 'L2 (ro)', files: 'npm ci --omit=dev · 62 MB', kind: 'lower' },
      { name: 'L1 (ro)', files: 'node:20-alpine · 135 MB', kind: 'lower' },
    ],
    fsHl: [],
    fsOn: false,
    cgOn: false,
    usage: 0,
    hostUsed: 1450,
    cgEvent: '',
    cgTone: 'ok',
    ct: 'none',
    vmTable: false,
  });
  const s = r.state;
  const setNs = (name: string, inside: string, host: string) => {
    const row = s.ns.find((x) => x.name === name);
    if (row) {
      row.inside = inside;
      row.host = host;
      row.on = true;
    }
    s.nsHl = [name];
  };
  const tok = (at: number, text: string, key: string, tone: Tone = 'app') => {
    s.tok = { at, text, key, tone };
    s.chain = [at];
  };
  const setUsage = (u: number, ev: string, tone: Tone) => {
    s.usage = u;
    s.hostUsed = 1450 + u;
    s.cgEvent = ev;
    s.cgTone = tone;
  };

  /* ---------- 0. docker run ---------- */
  r.step({
    title: 'docker run: chạy image api:1.1 thành container',
    note: (
      <>
        <p>
          Image <code>api:1.1</code> (bài <a href="#/lesson/docker-image">Docker image</a>) chỉ là các layer file nằm trên đĩa. Một{' '}
          <b>container</b> là image đó đang chạy: một tiến trình Linux bình thường, được kernel <b>cô lập</b> bằng namespace và{' '}
          <b>giới hạn</b> bằng cgroup.
        </p>
        <p>
          Lệnh này xin giới hạn RAM <b>{limTxt}</b>, 1 CPU, tự khởi động lại nếu chết, và map cổng 8080 của host vào 3000 của container.
          Bên trái là cây tiến trình host hiện tại: chưa có gì liên quan tới container.
        </p>
      </>
    ),
    code: 'terminal.sh:2-3',
    log: log.app(`docker run -d --name api ${memFlag} --cpus 1 api:1.1`),
  });

  r.step(
    {
      title: 'CLI gọi REST API của dockerd',
      note: (
        <p>
          <code>docker</code> chỉ là client. Nó gửi HTTP request qua unix socket <code>/var/run/docker.sock</code> tới daemon{' '}
          <code>dockerd</code>: <code>POST /containers/create</code> rồi <code>POST /containers/api/start</code>. Ai ghi được vào socket
          này coi như có quyền root trên host, nên đừng mount nó vào container lạ.
        </p>
      ),
      log: log.net('POST /v1.45/containers/create (docker.sock)'),
    },
    () => tok(1, 'POST /containers/create', 'req'),
  );

  r.step(
    {
      title: 'dockerd → containerd: chuẩn bị rootfs và config.json',
      note: (
        <>
          <p>
            dockerd lo phần "Docker": tên container, mạng, volume, restart policy. Phần chạy thật giao cho <code>containerd</code> qua
            gRPC. containerd tạo một <b>snapshot overlay</b> từ các layer của image và viết file <code>config.json</code> theo chuẩn{' '}
            <b>OCI</b>: danh sách namespace, giới hạn cgroup, mount, biến môi trường, lệnh chạy.
          </p>
          <p className="muted">
            Kubernetes cũng nói chuyện thẳng với containerd (qua CRI), bỏ qua dockerd. Vì vậy image Docker chạy được trên K8s.
          </p>
        </>
      ),
      log: log.os('containerd: snapshot overlay + config.json (OCI)'),
    },
    () => tok(2, 'Create(config.json)', 'req'),
  );

  r.step(
    {
      title: 'containerd-shim gọi runc',
      note: (
        <p>
          Với mỗi container, containerd sinh một tiến trình <code>containerd-shim</code> (PID 48190 trên host). Shim là <b>cha</b> của
          container: giữ stdin/stdout, nhận exit code. Nhờ shim, có thể restart dockerd/containerd mà container vẫn chạy. Shim gọi{' '}
          <code>runc create</code>, công cụ cấp thấp thật sự nói chuyện với kernel.
        </p>
      ),
      log: log.os('spawn containerd-shim-runc-v2 (pid 48190) → runc create'),
    },
    () => {
      tok(4, 'runc create', 'req', 'kernel');
      s.chain = [3, 4];
      s.procs.push({ pid: '48190', ppid: '1', cmd: 'containerd-shim-runc-v2', tone: 'net' });
      s.procHl = ['48190'];
      s.ct = 'creating';
    },
  );

  /* ---------- 1. clone() + namespace ---------- */
  r.step(
    {
      title: 'clone() với 6 cờ CLONE_NEW*: tiến trình mới, thế giới mới',
      note: (
        <>
          <p>
            runc gọi system call <code>clone()</code>, giống <code>fork()</code> nhưng kèm cờ. Mỗi cờ <code>CLONE_NEWxxx</code> bảo kernel
            tạo một <b>namespace</b> mới cho tiến trình con: bảng PID riêng, network stack riêng, cây mount riêng, hostname riêng…
          </p>
          <p>
            Tiến trình con (host PID <b>48213</b>, tạm tên <code>runc init</code>) giờ "sống" trong các namespace trống đó. Chưa có gì được
            cấu hình. Không có máy ảo, không có kernel thứ hai: vẫn là kernel của host.
          </p>
        </>
      ),
      code: 'runc.c:2-4',
      log: log.os('clone(NEWPID|NEWNET|NEWNS|NEWUTS|NEWIPC|NEWCGROUP) = 48213'),
    },
    () => {
      tok(5, 'clone(CLONE_NEW*)', 'clone', 'kernel');
      s.procs.push({ pid: '48213', ppid: '48190', cmd: 'runc init', tone: 'kernel', ct: true });
      s.procHl = ['48213'];
      s.ns.forEach((n) => {
        n.on = true;
        n.inside = '(mới, trống)';
        n.host = '';
      });
      s.nsHl = s.ns.map((n) => n.name);
    },
  );

  r.step(
    {
      title: `cgroup: giới hạn RAM ${limTxt}, 1 CPU`,
      note: (
        <>
          <p>
            Namespace quyết định tiến trình <b>thấy</b> gì. <b>cgroup</b> quyết định nó được <b>dùng</b> bao nhiêu. runc tạo thư mục
            cgroup cho container trong <code>/sys/fs/cgroup</code> rồi ghi các file giới hạn:{' '}
            <code>memory.max = {limit ? limit * 1024 * 1024 : 'max'}</code>, <code>cpu.max = 100000 100000</code> (100 ms CPU mỗi 100
            ms = 1 core), <code>pids.max</code> (chống fork bomb).
          </p>
          <p>
            Cuối cùng ghi PID 48213 vào <code>cgroup.procs</code>. Từ giờ mọi trang nhớ tiến trình này (và con cháu nó) cấp phát đều bị
            kernel cộng dồn vào cgroup.
            {!limit && ' Ở đây bạn không đặt -m nên memory.max = max: container được ăn RAM tới khi host hết.'}
          </p>
        </>
      ),
      code: 'runc.c:5-9',
      log: log.os(`cgroup memory.max=${limit ? limit * 1024 * 1024 : 'max'} cpu.max=100000 100000`),
    },
    () => {
      s.cgOn = true;
      setUsage(2, 'đã nhốt pid 48213 vào cgroup', 'ok');
      s.nsHl = [];
    },
  );

  r.step(
    {
      title: 'UTS namespace: hostname riêng',
      note: (
        <p>
          Bên trong tiến trình con, runc gọi <code>sethostname()</code>. Vì UTS namespace đã tách, việc này <b>không</b> đổi hostname
          của host (<code>prod-01</code>). Mặc định Docker lấy 12 ký tự đầu container ID làm hostname.
        </p>
      ),
      code: 'runc.c:12',
      log: log.os(`sethostname("${CID}")`),
    },
    () => {
      s.tok = null;
      s.chain = [5];
      setNs('UTS', CID, 'prod-01');
    },
  );

  r.step(
    {
      title: 'MNT namespace + overlay: root filesystem là image',
      note: (
        <>
          <p>
            runc mount một <b>overlay filesystem</b>: các layer của image làm <code>lowerdir</code> (chỉ đọc, dùng chung cho mọi container
            chạy cùng image) và một thư mục trống làm <code>upperdir</code> (ghi được, riêng container này). Kết quả gộp là{' '}
            <code>merged</code>.
          </p>
          <p>
            Rồi <code>pivot_root</code> biến <code>merged</code> thành <code>/</code> của container và gỡ cây thư mục cũ của host. Tiến
            trình không còn đường nào nhìn thấy file của host (trừ volume được mount vào chủ động).
          </p>
        </>
      ),
      code: 'runc.c:13-15',
      log: log.os('mount overlay lowerdir=L3:L2:L1,upperdir=U; pivot_root'),
    },
    () => {
      s.fsOn = true;
      s.fs[0].files = '/app /usr /etc … (gộp các tầng)';
      s.fs[1].files = '(trống)';
      s.fsHl = [0, 1];
      setNs('MNT', '/ = overlay merged', 'overlay2/7f3e…/merged');
    },
  );

  r.step(
    {
      title: 'PID namespace: mount /proc mới',
      note: (
        <p>
          <code>ps</code> đọc thông tin từ <code>/proc</code>. runc mount một <code>/proc</code> mới, gắn với PID namespace của container,
          nên bên trong chỉ thấy các tiến trình cùng namespace. Tiến trình đầu tiên trong PID namespace mới mang số <b>1</b>.
        </p>
      ),
      code: 'runc.c:16',
      log: log.os('mount proc /proc (PID ns của container)'),
    },
    () => {
      s.fsHl = [];
      setNs('PID', 'runc init = PID 1', 'runc init = PID 48213');
    },
  );

  r.step(
    {
      title: 'NET namespace: eth0 riêng nối với docker0',
      note: (
        <>
          <p>
            Network namespace mới chỉ có <code>lo</code>. dockerd tạo một cặp <b>veth</b> (như một sợi cáp ảo hai đầu): một đầu đặt vào
            namespace của container và đổi tên thành <code>eth0</code> với IP <code>172.17.0.2</code>; đầu kia cắm vào bridge{' '}
            <code>docker0</code> trên host.
          </p>
          <p>
            Container có bảng định tuyến, iptables, cổng riêng: hai container cùng nghe cổng 3000 không đụng nhau. Port mapping{' '}
            <code>8080:3000</code> là luật NAT trên host. Chi tiết ở bài <a href="#/lesson/docker-compose">Docker network & Compose</a>.
          </p>
        </>
      ),
      log: log.net('veth9a1c ↔ eth0 172.17.0.2/16 (bridge docker0)'),
    },
    () => {
      setNs('NET', 'eth0 172.17.0.2, lo', 'veth9a1c ↔ docker0');
      s.ns[4].inside = 'shm riêng';
      s.ns[4].host = 'tách khỏi IPC host';
      s.ns[5].inside = 'cgroup gốc /';
      s.ns[5].host = 'docker-a1b2….scope';
    },
  );

  r.step(
    {
      title: 'execve(node): app trở thành PID 1',
      note: (
        <>
          <p>
            runc bỏ bớt <b>capabilities</b> (không được mount, không được nạp kernel module…), bật <b>seccomp</b> (chặn ~40 system call
            nguy hiểm) rồi gọi <code>execve()</code>. <code>execve</code> thay chương trình nhưng <b>giữ nguyên PID</b>: tiến trình 48213
            từ <code>runc init</code> trở thành <code>node dist/server.js</code>.
          </p>
          <p>
            runc thoát, shim ở lại làm cha. Container chuyển sang <b>running</b>. Từ đầu tới giờ chỉ mất ~100–300 ms: không có boot hệ
            điều hành nào cả.
          </p>
        </>
      ),
      code: 'runc.c:17-18',
      log: [log.os('execve("/usr/local/bin/node", ["node","dist/server.js"])'), log.ok('container api: running')],
    },
    () => {
      const p = s.procs.find((x) => x.pid === '48213');
      if (p) {
        p.cmd = 'node dist/server.js';
        p.tone = 'app';
      }
      setNs('PID', 'node = PID 1', 'node = PID 48213');
      s.ct = 'running';
      s.chain = [3];
      setUsage(48, 'node khởi động', 'ok');
    },
  );

  /* ---------- 2. Hai góc nhìn ---------- */
  r.step(
    {
      title: 'Từ bên trong: node là PID 1, không thấy gì khác',
      note: (
        <>
          <p>
            <code>docker exec</code> nhờ runc tạo thêm một tiến trình rồi <b>gia nhập</b> (setns) đúng các namespace của container.{' '}
            <code>ps</code> bên trong chỉ thấy 2 tiến trình: <code>node</code> (PID 1) và chính nó (PID 7). Không thấy sshd, postgres,
            dockerd của host.
          </p>
          <p>
            PID 1 có vai trò đặc biệt: nó nhận tín hiệu khi <code>docker stop</code>, và kernel <b>không</b> áp hành vi mặc định của
            SIGTERM cho PID 1. App phải tự bắt SIGTERM, nếu không sẽ bị SIGKILL sau 10 giây (bài{' '}
            <a href="#/lesson/graceful-shutdown">Graceful shutdown</a>).
          </p>
        </>
      ),
      code: 'terminal.sh:4',
      log: [log.app('docker exec api ps'), log.os('PID 1 node dist/server.js · PID 7 ps')],
    },
    () => {
      s.chain = [];
      s.procs.push({ pid: '48390', ppid: '48190', cmd: 'ps (docker exec)', tone: 'dns', ct: true });
      s.procHl = ['48213', '48390'];
      setNs('PID', 'node = 1, ps = 7', 'node = 48213, ps = 48390');
    },
  );

  r.step(
    {
      title: 'Từ host: chỉ là tiến trình 48213',
      note: (
        <>
          <p>
            Trên host, <code>ps</code> thấy <code>node</code> như mọi tiến trình khác, con của shim, PID <b>48213</b>. Cùng một tiến
            trình, mang <b>hai số PID</b>: một trong mỗi namespace nó thuộc về. Host là namespace "cha" nên thấy hết; container không
            thấy ngược lên.
          </p>
          <p>
            Hệ quả thực tế: <code>top</code>, <code>strace -p 48213</code>, <code>perf</code> trên host quan sát được app trong container.
            Và <code>kill -9 48213</code> từ host giết được nó. Container <b>không phải</b> hộp kín.
          </p>
        </>
      ),
      code: 'terminal.sh:5',
      log: log.os('host ps: 48190 shim → 48213 node dist/server.js'),
    },
    () => {
      s.procs = s.procs.filter((p) => p.pid !== '48390');
      s.procHl = ['48213'];
      s.nsHl = ['PID'];
      setNs('PID', 'node = PID 1', 'node = PID 48213');
    },
  );

  r.step(
    {
      title: 'hostname, IP: mỗi container một "máy" riêng',
      note: (
        <p>
          Bên trong: hostname <code>{CID}</code>, <code>eth0 172.17.0.2</code>. Trên host: <code>prod-01</code>, IP thật của máy. Cảm
          giác như một máy riêng, nhưng không có kernel riêng: <code>uname -r</code> trong container in ra đúng phiên bản kernel của host.
        </p>
      ),
      code: 'terminal.sh:6-7',
      log: [log.app(`hostname → ${CID}`), log.net('eth0 UP 172.17.0.2/16')],
    },
    () => {
      s.procHl = [];
      s.nsHl = ['UTS', 'NET'];
    },
  );

  r.step(
    {
      title: 'Ghi file: copy-on-write lên layer ghi được',
      note: (
        <>
          <p>
            App ghi ảnh upload vào <code>/tmp/up-1.png</code>: file mới nằm ở <b>upper</b>. Nếu app sửa một file có sẵn trong image (vd{' '}
            <code>/app/config.json</code>), overlay <b>copy-up</b> nguyên file từ layer chỉ đọc lên upper rồi mới sửa. Layer của image
            không bao giờ bị đổi, nên 50 container chạy cùng image vẫn dùng chung một bản trên đĩa.
          </p>
          <p>
            <code>docker diff api</code> liệt kê đúng nội dung upper. Upper mất khi <code>docker rm</code>: dữ liệu cần giữ phải nằm trong{' '}
            <b>volume</b>.
          </p>
        </>
      ),
      code: 'terminal.sh:11',
      log: [log.os('A /tmp/up-1.png'), log.os('C /app/config.json (copy-up)')],
    },
    () => {
      s.nsHl = ['MNT'];
      s.fs[1].files = '/tmp/up-1.png, /app/config.json*';
      s.fsHl = [1];
    },
  );

  /* ---------- 3. Bộ nhớ ---------- */
  const oomCg = (title: string, note: ReactNode, usage: number) => {
    r.step(
      {
        title,
        note,
        code: 'kernel-oom.txt:2-9',
        log: [log.warn(`memory.max chạm ${limTxt}: reclaim thất bại`), log.warn('oom-kill: CONSTRAINT_MEMCG, task=node pid=48213')],
      },
      () => {
        setUsage(usage, 'OOM: kernel gửi SIGKILL cho node', 'danger');
        s.ct = 'oom';
        const p = s.procs.find((x) => x.pid === '48213');
        if (p) {
          p.dead = true;
          p.tone = 'danger';
        }
        s.procHl = ['48213'];
        s.nsHl = [];
      },
    );
    r.step(
      {
        title: 'Container exit 137, OOMKilled = true',
        note: (
          <>
            <p>
              PID 1 chết thì PID namespace sụp, mọi tiến trình khác trong container cũng bị giết. Shim báo exit code <b>137</b> = 128 + 9
              (SIGKILL). <code>docker inspect</code> ghi <code>OOMKilled: true</code>. Trên Kubernetes bạn sẽ thấy pod{' '}
              <code>OOMKilled</code> và số lần restart tăng.
            </p>
            <p>
              Không có log lỗi nào từ app: SIGKILL không cho app cơ hội in gì. Ai chỉ nhìn log app sẽ thấy app "tự dưng biến mất". Hãy
              xem <code>dmesg</code>, <code>docker inspect</code>, <code>kubectl describe pod</code>.
            </p>
          </>
        ),
        code: 'terminal.sh:10',
        log: log.warn('api exited (137) · OOMKilled=true'),
      },
      () => {
        s.procs = s.procs.filter((p) => p.pid !== '48213');
        s.ct = 'exited';
        s.cgEvent = 'exit 137 · OOMKilled';
        s.usage = 0;
        s.hostUsed = 1450;
        s.ns.forEach((n) => (n.on = false));
        s.procHl = [];
      },
    );
    r.step(
      {
        title: 'restart policy: chạy lại, PID 1 mới',
        note: (
          <>
            <p>
              Do <code>--restart unless-stopped</code>, dockerd khởi động lại container: lại clone(), namespace mới, host PID mới{' '}
              <b>48420</b>, nhưng bên trong vẫn là PID 1. Layer ghi được (upper) vẫn giữ vì đây vẫn là container cũ; còn mọi thứ trong
              RAM (cache, session, request đang xử lý) mất sạch.
            </p>
            <p>
              {scenario === 'leak'
                ? 'Nhưng rò rỉ vẫn còn trong code: vài chục phút sau nó lại chết. Restart chỉ là băng cá nhân. Cần tìm chỗ giữ tham chiếu (heap snapshot), và đặt --max-old-space-size khoảng 75% limit để V8 GC mạnh tay hơn và báo lỗi heap rõ ràng trước khi kernel ra tay.'
                : 'Ở đây giới hạn quá thấp so với nhu cầu thật lúc cao điểm. Cách sửa: đo peak bằng docker stats / Prometheus, đặt limit cao hơn peak một khoảng, và cấu hình heap của Node phù hợp.'}
            </p>
          </>
        ),
        code: 'terminal.sh:3',
        log: [log.os('restart: clone() → host pid 48420'), log.ok('api: running (restart #1)')],
      },
      () => {
        s.procs.push({ pid: '48420', ppid: '48190', cmd: 'node dist/server.js', tone: 'app', ct: true });
        s.procHl = ['48420'];
        s.ct = 'running';
        s.ns.forEach((n) => (n.on = true));
        setNs('PID', 'node = PID 1', 'node = PID 48420');
        setUsage(48, 'restart #1: RAM về lại 48 MB', 'ok');
      },
    );
  };

  r.step(
    {
      title: 'Có traffic: node dùng ~95 MB',
      note: (
        <p>
          Request bắt đầu vào. Heap V8, buffer của socket, page cache khi đọc file đều tính vào cgroup. <code>docker stats</code> đọc{' '}
          <code>memory.current</code> của cgroup để hiển thị cột MEM USAGE / LIMIT.
        </p>
      ),
      code: 'terminal.sh:9',
      log: log.os(`docker stats: 95MiB / ${limit ? `${limit}MiB` : '3.8GiB (host)'}`),
    },
    () => {
      s.fsHl = [];
      s.nsHl = [];
      setUsage(95, 'traffic bình thường', 'ok');
    },
  );

  if (scenario === 'normal') {
    const peak = 210;
    const over = limit !== null && peak > limit;
    r.step(
      {
        title: over ? `Giờ cao điểm: cần ${peak} MB, limit chỉ ${limit} MB` : `Giờ cao điểm: ${peak} MB, vẫn dưới giới hạn`,
        note: over ? (
          <>
            <p>
              Giờ cao điểm, nhiều request đồng thời, mỗi request giữ JSON lớn trong bộ nhớ: app cần ~{peak} MB. Khi chạm{' '}
              <code>memory.max</code>, kernel thử <b>reclaim</b> trước: xả page cache của cgroup. Không đủ, vì heap của node không xả
              được.
            </p>
            <p>Lúc đó kernel không trả lỗi cho malloc như người ta hay tưởng. Nó gọi OOM killer, giới hạn trong cgroup này.</p>
          </>
        ) : (
          <>
            <p>
              Giờ cao điểm, app cần ~{peak} MB. {limit ? `Dưới giới hạn ${limit} MB nên không có chuyện gì.` : 'Không có giới hạn nên cứ dùng.'}{' '}
              Có thể bạn thấy <code>memory.current</code> sát giới hạn hơn con số heap: phần dôi ra là page cache, kernel sẽ xả nó khi cần.
            </p>
            <p>
              CPU thì khác: vượt <code>cpu.max</code> chỉ bị <b>throttle</b> (chờ chu kỳ sau), không bị giết. RAM không "chờ" được nên
              vượt là chết.
            </p>
          </>
        ),
        code: 'terminal.sh:9',
        log: over ? log.warn(`memory.current = ${limit}MiB (= memory.max)`) : log.os(`docker stats: ${peak}MiB / ${limit ? `${limit}MiB` : '3.8GiB'}`),
      },
      () => setUsage(over ? (limit as number) : peak, over ? 'chạm memory.max, đang reclaim…' : 'cao điểm, vẫn ổn', over ? 'kernel' : 'ok'),
    );
    if (over) {
      oomCg(
        'OOM killer giết node trong cgroup',
        <>
          <p>
            Kernel chọn tiến trình có điểm OOM cao nhất <b>trong cgroup</b> (chỉ có node) và gửi <b>SIGKILL</b>. Các tiến trình ngoài
            cgroup (postgres, sshd trên host) an toàn: đó chính là ý nghĩa của limit.
          </p>
          <p>Đoạn dmesg bên phải là dấu vết duy nhất của chuyện này trên host.</p>
        </>,
        limit as number,
      );
    } else {
      r.step(
        {
          title: 'Hết cao điểm: RAM về ~150 MB',
          note: (
            <p>
              V8 GC thu hồi object, heap co lại. Lưu ý: Node không nhất thiết trả RAM cho OS ngay, nên <code>docker stats</code> có thể vẫn
              cao hơn lượng thật sự dùng. Đặt limit dựa trên <b>peak đo được</b> cộng biên an toàn, không dựa trên số trung bình.
            </p>
          ),
          log: log.os('memory.current ≈ 150MiB'),
        },
        () => setUsage(150, 'sau cao điểm', 'ok'),
      );
      r.step(
        {
          title: 'docker stop: SIGTERM tới PID 1',
          note: (
            <>
              <p>
                <code>docker stop</code> gửi <b>SIGTERM</b> cho PID 1 trong container (host PID 48213). App đóng server, chờ request dở
                dang, rồi thoát với code 0. Quá 10 giây chưa thoát thì Docker gửi SIGKILL.
              </p>
              <p>
                PID 1 thoát → namespace bị huỷ, cgroup trống và bị xoá. Upper layer vẫn còn tới khi <code>docker rm</code>.
              </p>
            </>
          ),
          code: 'terminal.sh:12',
          log: [log.os('kill(48213, SIGTERM)'), log.ok('api exited (0)')],
        },
        () => {
          s.procs = s.procs.filter((p) => p.pid !== '48213');
          s.ct = 'exited';
          s.ns.forEach((n) => (n.on = false));
          setUsage(0, 'container đã dừng (exit 0)', 'muted');
          s.hostUsed = 1450;
        },
      );
    }
  } else {
    /* leak */
    if (limit) {
      const fr = [0.45, 0.75, 0.95];
      const lbl = ['sau 20 phút', 'sau 1 giờ', 'sau 2 giờ'];
      fr.forEach((f, k) => {
        const u = Math.round(limit * f);
        r.step(
          {
            title: `Rò rỉ bộ nhớ ${lbl[k]}: ${u} MB / ${limit} MB`,
            note:
              k === 0 ? (
                <p>
                  Code có một <code>Map</code> làm cache "tạm" nhưng không bao giờ xoá key: mỗi request thêm một ít. Bộ nhớ tăng đều, GC
                  không thu hồi được vì object vẫn còn được tham chiếu.
                </p>
              ) : k === 1 ? (
                <p>
                  Heap lớn → GC chạy lâu và thường hơn → latency p99 tăng dần. Đây là dấu hiệu sớm: biểu đồ RAM hình răng cưa đi lên, không
                  bao giờ về mức cũ (bài <a href="#/lesson/garbage-collection">Garbage collection</a>).
                </p>
              ) : (
                <p>
                  Sát giới hạn: kernel liên tục reclaim page cache của cgroup, đọc file chậm hẳn đi. Chỉ còn vài MB nữa.
                </p>
              ),
            code: 'terminal.sh:9',
            log: (k === 2 ? log.warn : log.os)(`docker stats: ${u}MiB / ${limit}MiB`),
          },
          () => setUsage(u, k === 2 ? 'sát memory.max, đang reclaim…' : `rò rỉ ${lbl[k]}`, k === 2 ? 'kernel' : 'ok'),
        );
      });
      oomCg(
        'Chạm memory.max: OOM killer trong cgroup',
        <>
          <p>
            Một lần cấp phát nữa vượt <code>memory.max</code>. Kernel gọi OOM killer <b>giới hạn trong cgroup</b>: chỉ xét các tiến trình
            của container. node bị <b>SIGKILL</b>. Host, postgres và các container khác không hề bị ảnh hưởng.
          </p>
          <p>Limit biến một lỗi có thể đánh sập cả máy thành lỗi của riêng một container.</p>
        </>,
        limit,
      );
    } else {
      const us = [900, 1900, 2550];
      const lbl = ['sau 20 phút', 'sau 1 giờ', 'sau 2 giờ'];
      us.forEach((u, k) => {
        r.step(
          {
            title: `Rò rỉ ${lbl[k]}: ${mb(u)}, không có giới hạn`,
            note:
              k === 0 ? (
                <p>
                  Một <code>Map</code> cache không bao giờ xoá key. Không có <code>-m</code>, cgroup vẫn đếm bộ nhớ nhưng{' '}
                  <code>memory.max = max</code>: container cứ thế ăn RAM của host.
                </p>
              ) : k === 1 ? (
                <p>
                  Host còn ít RAM: kernel xả page cache của <b>mọi</b> tiến trình, kể cả postgres. Query của postgres bắt đầu phải đọc đĩa
                  thay vì cache. Các dịch vụ không liên quan chậm theo.
                </p>
              ) : (
                <p>
                  Host gần cạn: hệ thống "thrashing", SSH vào cũng mất cả chục giây. Một container lỗi đang kéo cả máy xuống, đúng điều
                  cgroup limit sinh ra để ngăn.
                </p>
              ),
            code: 'terminal.sh:9',
            log: (k === 2 ? log.warn : log.os)(`docker stats: ${mb(u)} / 3.8GiB (host)`),
          },
          () => {
            setUsage(u, k === 0 ? 'không có memory.max' : 'host đang thiếu RAM', k === 0 ? 'ok' : 'kernel');
            if (k >= 1) s.procHl = ['1022'];
          },
        );
      });
      r.step(
        {
          title: 'OOM killer của cả host ra tay',
          note: (
            <>
              <p>
                Host hết RAM. OOM killer <b>toàn cục</b> chấm điểm mọi tiến trình trên máy (chủ yếu theo RSS) và giết tiến trình điểm cao
                nhất, ở đây là node. Nhưng trước đó cả máy đã chậm nhiều phút, và nếu có tiến trình to hơn (vd postgres với
                shared_buffers lớn) thì nạn nhân có thể là nó.
              </p>
              <p>
                dmesg ghi <code>constraint=CONSTRAINT_NONE</code> thay vì <code>CONSTRAINT_MEMCG</code>. Bài học: <b>luôn đặt memory limit</b>{' '}
                cho container production.
              </p>
            </>
          ),
          code: 'kernel-oom.txt:8-9',
          log: [log.warn('Out of memory (global): Killed process 48213 (node)'), log.warn('api exited (137)')],
        },
        () => {
          s.procs = s.procs.filter((p) => p.pid !== '48213');
          s.ct = 'exited';
          s.ns.forEach((n) => (n.on = false));
          setUsage(0, 'exit 137 (OOM toàn host)', 'danger');
          s.hostUsed = 1450;
          s.procHl = ['1022'];
        },
      );
    }
  }

  /* ---------- 4. So với VM ---------- */
  r.step(
    {
      title: 'So với máy ảo: container không có kernel riêng',
      note: (
        <>
          <p>
            <b>Máy ảo</b>: hypervisor giả lập phần cứng, mỗi VM boot một hệ điều hành đầy đủ với kernel riêng. Cô lập rất mạnh, nhưng mỗi
            VM tốn vài trăm MB RAM cho OS và mất hàng chục giây để boot.
          </p>
          <p>
            <b>Container</b>: mọi container dùng <b>chung kernel host</b>. "Cô lập" chỉ là kernel cho mỗi nhóm tiến trình một góc nhìn
            riêng (namespace) và một hạn mức riêng (cgroup). Khởi động bằng tốc độ tạo tiến trình.
          </p>
        </>
      ),
      log: log.app('container = tiến trình + namespace + cgroup'),
    },
    () => {
      s.mode = 'vm';
      s.tok = null;
      s.chain = [];
    },
  );

  r.step(
    {
      title: 'Bảng so sánh: khi nào cần VM',
      note: (
        <>
          <p>
            Lỗ hổng kernel là lỗ hổng của mọi container trên máy. Vì vậy cloud chạy container của các khách hàng khác nhau trong VM riêng
            (hoặc microVM như Firecracker), còn container của cùng một team thì chạy chung host thoải mái.
          </p>
          <p>
            Docker Desktop trên macOS/Windows thật ra chạy một VM Linux nhỏ, vì container Linux cần kernel Linux.
          </p>
        </>
      ),
      log: log.app('VM: cô lập mạnh · container: nhẹ, nhanh'),
    },
    () => {
      s.vmTable = true;
    },
  );

  r.step(
    {
      title: 'Tổng kết: container = tiến trình được kernel cô lập và giới hạn',
      note: (
        <>
          <p>
            <code>docker run</code> → dockerd → containerd → shim → runc → <code>clone()</code> với cờ namespace + ghi file cgroup +
            overlay rootfs + <code>execve</code>. Bên trong app là PID 1; trên host nó là một PID bình thường.
          </p>
          <p>
            Thử đổi Inputs: <b>128 MB + traffic bình thường</b> (OOM ở giờ cao điểm), <b>rò rỉ + không giới hạn</b> (cả host bị kéo
            theo), <b>rò rỉ + 512 MB</b> (chỉ container chết, restart).
          </p>
        </>
      ),
      log: log.ok('namespace: thấy gì · cgroup: dùng bao nhiêu'),
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

function Chain({ s }: { s: S }) {
  return (
    <>
      {CHAIN.map((c, i) => (
        <Box key={c.t} x={CX(i)} y={40} w={136} h={56} title={c.t} sub={c.s} tone={c.tone} active={s.chain.includes(i)} />
      ))}
      {CHAIN.slice(0, -1).map((_, i) => (
        <Wire key={i} from={[CX(i) + 136, 68]} to={[CX(i + 1), 68]} tone="muted" arrow="end" active={s.chain.includes(i + 1) && s.mode === 'run'} />
      ))}
    </>
  );
}

function HostProcs({ s }: { s: S }) {
  return (
    <>
      <Box x={20} y={128} w={450} h={252} title="Host prod-01: ps -eo pid,ppid,cmd" sub="PID namespace gốc: thấy mọi tiến trình" tone="hw" />
      <Html x={30} y={178} w={430} h={196}>
        <div className="minitable tone-hw">
          <table style={{ fontSize: 11 }}>
            <thead>
              <tr>
                <th style={{ width: 62 }}>PID</th>
                <th style={{ width: 62 }}>PPID</th>
                <th>CMD</th>
              </tr>
            </thead>
            <tbody>
              {s.procs.map((p) => {
                const hl = s.procHl.includes(p.pid);
                return (
                  <tr key={p.pid} className={hl ? 'is-hl' : undefined}>
                    <td style={{ padding: '2px 8px' }}>{p.pid}</td>
                    <td style={{ padding: '2px 8px' }}>{p.ppid}</td>
                    <td style={{ padding: '2px 8px', whiteSpace: 'nowrap', color: p.tone === 'muted' ? 'var(--muted)' : `var(--c-${p.tone})`, textDecoration: p.dead ? 'line-through' : 'none' }}>
                      {p.cmd}
                      {p.ct ? '  [container api]' : ''}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Html>
    </>
  );
}

function NsPanel({ s }: { s: S }) {
  return (
    <>
      <Box x={490} y={128} w={450} h={252} title="Namespace của container api" sub="cùng một thứ, hai góc nhìn" tone="kernel" />
      <Html x={500} y={178} w={430} h={196}>
        <div className="minitable tone-kernel">
          <table style={{ fontSize: 11, whiteSpace: 'nowrap' }}>
            <thead>
              <tr>
                <th style={{ width: 64 }}>ns</th>
                <th>bên trong thấy</th>
                <th>host thấy</th>
              </tr>
            </thead>
            <tbody>
              {s.ns.map((n) => (
                <tr key={n.name} className={s.nsHl.includes(n.name) && n.on ? 'is-hl' : undefined} style={{ opacity: n.on ? 1 : 0.45 }}>
                  <td style={{ fontWeight: 700, padding: '2px 8px' }}>{n.name}</td>
                  <td style={{ padding: '2px 8px', whiteSpace: 'nowrap' }}>{n.on ? n.inside : '-'}</td>
                  <td style={{ padding: '2px 8px', whiteSpace: 'nowrap' }}>{n.on ? n.host : '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Html>
    </>
  );
}

function FsPanel({ s }: { s: S }) {
  return (
    <>
      <Box x={20} y={392} w={450} h={132} title="Overlay filesystem" sub={s.fsOn ? 'upper ghi được, lower chỉ đọc' : 'chưa mount'} tone="app" dim={!s.fsOn} />
      <Html x={30} y={438} w={430} h={82}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          {s.fs.map((f, i) => {
            const c = f.kind === 'merged' ? 'var(--c-app)' : f.kind === 'upper' ? 'var(--c-ok)' : 'var(--c-muted)';
            return (
              <div
                key={f.name}
                style={{
                  display: 'flex',
                  gap: 8,
                  alignItems: 'center',
                  height: 14.5,
                  fontSize: 11,
                  lineHeight: '14px',
                  borderRadius: 4,
                  padding: '0 6px',
                  border: `1.2px ${f.kind === 'lower' ? 'solid' : 'dashed'} ${c}`,
                  background: s.fsHl.includes(i) ? `color-mix(in srgb, ${c} 22%, transparent)` : 'transparent',
                  opacity: s.fsOn ? 1 : 0.5,
                }}
              >
                <span style={{ minWidth: 76, color: c, fontWeight: 700 }}>{f.name}</span>
                <span style={{ fontFamily: 'var(--mono)', fontSize: 10, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {f.files}
                </span>
              </div>
            );
          })}
        </div>
      </Html>
    </>
  );
}

function CgPanel({ s, limit }: { s: S; limit: number | null }) {
  const cap = limit ?? HOST_RAM;
  const pct = Math.min(100, (s.usage / cap) * 100);
  const hostPct = Math.min(100, (s.hostUsed / HOST_RAM) * 100);
  const barC = s.cgTone === 'danger' ? 'var(--c-danger)' : s.cgTone === 'kernel' ? 'var(--c-kernel)' : 'var(--c-ok)';
  return (
    <>
      <Box x={490} y={392} w={450} h={132} title={`cgroup docker-${CID.slice(0, 4)}….scope`} sub={s.cgOn ? 'giới hạn tài nguyên' : 'chưa tạo'} tone="ok" dim={!s.cgOn} />
      <Pill
        x={884}
        y={402}
        anchor="middle"
        text={s.ct === 'none' ? '-' : s.ct === 'creating' ? 'creating' : s.ct === 'running' ? 'running' : s.ct === 'oom' ? 'OOM kill' : 'exited'}
        tone={s.ct === 'running' ? 'ok' : s.ct === 'oom' || s.ct === 'exited' ? 'danger' : 'muted'}
        solid
      />
      <Html x={500} y={436} w={430} h={84}>
        <div style={{ fontSize: 12, lineHeight: 1.35, opacity: s.cgOn ? 1 : 0.45 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span>memory.current / memory.max</span>
            <span style={{ fontFamily: 'var(--mono)', fontSize: 11 }}>
              {mb(s.usage)} / {limit ? `${limit} MB` : 'max'}
            </span>
          </div>
          <div style={{ height: 10, borderRadius: 4, border: '1px solid var(--line-2)', background: 'var(--bg)', margin: '2px 0 3px' }}>
            <div style={{ width: `${pct}%`, height: '100%', borderRadius: 3, background: barC, transition: 'width .4s' }} />
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--muted)' }}>
            <span>RAM host (4 GB)</span>
            <span style={{ fontFamily: 'var(--mono)', fontSize: 11 }}>{Math.round(hostPct)}%</span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span style={{ fontFamily: 'var(--mono)', fontSize: 10.5, color: 'var(--muted)' }}>cpu.max 100000 100000 · pids.max 4096</span>
            <span style={{ color: barC, fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 190 }}>
              {s.cgEvent}
            </span>
          </div>
        </div>
      </Html>
    </>
  );
}

function StackCol({ x, title, rows }: { x: number; title: string; rows: { t: string; tone: Tone; split?: string[] }[] }) {
  const w = 400;
  const h = 46;
  return (
    <>
      <Label x={x + w / 2} y={140} anchor="middle" size={17} weight={700}>
        {title}
      </Label>
      {rows.map((r, k) => {
        const y = 152 + k * (h + 8);
        if (r.split) {
          const n = r.split.length;
          const cw = (w - (n - 1) * 8) / n;
          return r.split.map((t, j) => (
            <Box key={`${k}-${j}`} x={x + j * (cw + 8)} y={y} w={cw} h={h} tone={r.tone}>
              <text x={cw / 2} y={28} textAnchor="middle" fontSize={14}>
                {t}
              </text>
            </Box>
          ));
        }
        return (
          <Box key={k} x={x} y={y} w={w} h={h} tone={r.tone}>
            <text x={w / 2} y={28} textAnchor="middle" fontSize={15}>
              {r.t}
            </text>
          </Box>
        );
      })}
    </>
  );
}

function VmView({ s }: { s: S }) {
  if (s.vmTable) {
    const rows = [
      ['Kernel', 'dùng chung kernel host', 'mỗi VM một kernel'],
      ['Khởi động', '~0.1–1 s (tạo tiến trình)', '~20–60 s (boot OS)'],
      ['RAM phụ trội', 'vài MB', '~300 MB–1 GB mỗi VM'],
      ['Mật độ / máy', 'hàng trăm', 'vài chục'],
      ['Cô lập', 'namespace + cgroup + seccomp', 'phần cứng ảo hoá, mạnh hơn'],
      ['Chạy OS khác', 'không (cần kernel cùng loại)', 'được (Windows trên Linux…)'],
      ['Điểm yếu', 'lỗ hổng kernel ảnh hưởng tất cả', 'nặng, chậm, tốn tài nguyên'],
    ];
    return (
      <Html x={20} y={120} w={920} h={400}>
        <div className="minitable tone-app" style={{ fontSize: 15 }}>
          <div className="minitable-title" style={{ fontSize: 18 }}>Container vs máy ảo</div>
          <table style={{ fontSize: 14.5, lineHeight: 1.9 }}>
            <thead>
              <tr>
                <th style={{ width: 150 }}></th>
                <th>Container</th>
                <th>Máy ảo (VM)</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r[0]}>
                  <td style={{ fontFamily: 'var(--hand)', fontSize: 17 }}>{r[0]}</td>
                  <td>{r[1]}</td>
                  <td>{r[2]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Html>
    );
  }
  return (
    <>
      <StackCol
        x={30}
        title="Container"
        rows={[
          { t: '', tone: 'app', split: ['api', 'worker', 'redis'] },
          { t: '', tone: 'dns', split: ['libs image', 'libs image', 'libs image'] },
          { t: 'containerd + runc (namespace, cgroup)', tone: 'net' },
          { t: 'Kernel Linux của host (1 cái, dùng chung)', tone: 'kernel' },
          { t: 'Phần cứng', tone: 'hw' },
        ]}
      />
      <StackCol
        x={530}
        title="Máy ảo"
        rows={[
          { t: '', tone: 'app', split: ['api', 'worker', 'redis'] },
          { t: '', tone: 'kernel', split: ['Guest OS + kernel', 'Guest OS + kernel', 'Guest OS + kernel'] },
          { t: 'Hypervisor (KVM, ESXi, Hyper-V)', tone: 'net' },
          { t: 'Host OS / firmware', tone: 'muted' },
          { t: 'Phần cứng', tone: 'hw' },
        ]}
      />
      <Label x={480} y={450} anchor="middle" size={14} tone="muted">
        Màu cam = kernel: bên trái chỉ có 1, bên phải mỗi VM một cái
      </Label>
    </>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const memIn = String(inputs.mem ?? '256');
  const limit = memIn === 'none' || !['128', '256', '512'].includes(memIn) ? (memIn === 'none' ? null : 256) : Number(memIn);
  const t = s.tok;
  return (
    <Stage label="Container bên trong: namespace và cgroup">
      <Chain s={s} />
      {s.mode === 'vm' ? (
        <VmView s={s} />
      ) : (
        <>
          <HostProcs s={s} />
          <NsPanel s={s} />
          <FsPanel s={s} />
          <CgPanel s={s} limit={limit} />
          {t && <Packet key={t.key} x={CX(t.at) + 68} y={112} layers={[{ text: t.text, tone: t.tone }]} />}
        </>
      )}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Container không phải máy ảo</h2>
      <p>
        Không có "máy" nào trong container. Có đúng một kernel Linux (của host) và một tiến trình bình thường, được kernel cho hai thứ:
      </p>
      <ul>
        <li>
          <b>Namespace</b>: giới hạn những gì tiến trình <b>nhìn thấy</b>. Mỗi loại namespace ảo hoá một tài nguyên toàn cục.
        </li>
        <li>
          <b>cgroup</b>: giới hạn những gì tiến trình được <b>dùng</b>: RAM, CPU, số tiến trình, băng thông I/O đĩa.
        </li>
      </ul>
      <p>
        Thêm vào đó là <b>overlay filesystem</b> (rootfs từ image), <b>capabilities</b> bị cắt bớt và <b>seccomp</b> chặn system call
        nguy hiểm. Gộp lại, ta có thứ trông giống một máy riêng.
      </p>

      <h2>Các namespace</h2>
      <table>
        <thead>
          <tr>
            <th>Namespace</th>
            <th>Cô lập cái gì</th>
            <th>Thấy được bằng</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>PID</td>
            <td>Bảng số tiến trình. App là PID 1 bên trong.</td>
            <td>
              <code>docker exec api ps</code> vs <code>ps</code> trên host
            </td>
          </tr>
          <tr>
            <td>NET</td>
            <td>Interface, IP, bảng định tuyến, iptables, cổng</td>
            <td>
              <code>docker exec api ip addr</code>
            </td>
          </tr>
          <tr>
            <td>MNT</td>
            <td>Cây mount, tức "/" là gì</td>
            <td>
              <code>docker exec api cat /proc/mounts</code>
            </td>
          </tr>
          <tr>
            <td>UTS</td>
            <td>hostname, domainname</td>
            <td>
              <code>docker exec api hostname</code>
            </td>
          </tr>
          <tr>
            <td>IPC</td>
            <td>Shared memory, semaphore System V/POSIX</td>
            <td>
              <code>ipcs</code>
            </td>
          </tr>
          <tr>
            <td>USER</td>
            <td>Ánh xạ UID: root trong container ≠ root trên host (rootless, userns-remap)</td>
            <td>
              <code>/proc/self/uid_map</code>
            </td>
          </tr>
          <tr>
            <td>CGROUP</td>
            <td>Container thấy cgroup của mình như gốc</td>
            <td>
              <code>cat /proc/self/cgroup</code>
            </td>
          </tr>
        </tbody>
      </table>
      <p className="muted">
        Docker mặc định <b>không</b> bật USER namespace: root trong container chính là UID 0 trên host (chỉ bị cắt capabilities). Vì vậy nên
        chạy app bằng user thường (<code>USER node</code>).
      </p>

      <h2>cgroup: RAM khác CPU</h2>
      <ul>
        <li>
          <b>CPU</b> (<code>--cpus</code> → <code>cpu.max</code>): vượt hạn mức thì bị <b>throttle</b>, chờ chu kỳ 100 ms tiếp theo.
          Không chết, nhưng latency tăng vọt. Xem <code>cpu.stat</code> → <code>nr_throttled</code>.
        </li>
        <li>
          <b>RAM</b> (<code>-m</code> → <code>memory.max</code>): kernel reclaim page cache trước; không đủ thì <b>OOM kill</b> bằng
          SIGKILL, exit code 137.
        </li>
        <li>
          <b>pids.max</b>: chống fork bomb. <b>io.max</b>: giới hạn băng thông đĩa.
        </li>
      </ul>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"Container là VM nhẹ."</b> Không có kernel riêng, không boot. <code>uname -r</code> trong container ra kernel của host.
        </li>
        <li>
          <b>"Container cô lập tuyệt đối."</b> Root trên host thấy và can thiệp được mọi container. Lỗ hổng kernel (vd Dirty Pipe) ảnh
          hưởng tất cả. Container nhiều khách hàng cần thêm VM hoặc gVisor/Kata/Firecracker.
        </li>
        <li>
          <b>"App bị OOM sẽ có log lỗi."</b> SIGKILL không bắt được. Chỉ có exit 137, <code>OOMKilled: true</code>, và dmesg.
        </li>
        <li>
          <b>"Node/Java tự biết limit."</b> Runtime cũ đọc RAM của <i>host</i>, đặt heap quá lớn rồi bị kill. Đặt rõ{' '}
          <code>--max-old-space-size</code> (Node) hoặc <code>-XX:MaxRAMPercentage</code> (JVM).
        </li>
        <li>
          <b>"PID 1 cũng như mọi PID."</b> PID 1 không có handler mặc định cho SIGTERM/SIGINT và phải tự "dọn" tiến trình zombie. Dùng{' '}
          <code>docker run --init</code> (tini) nếu app sinh tiến trình con.
        </li>
      </ul>

      <h2>Lệnh để tự quan sát</h2>
      <pre>
        <code>{`# PID trên host của container
docker inspect -f '{{.State.Pid}}' api

# Namespace của tiến trình đó (so sánh với của shell host: ls -l /proc/self/ns)
sudo ls -l /proc/$(docker inspect -f '{{.State.Pid}}' api)/ns

# Vào namespace của container bằng công cụ của host (debug khi image không có shell)
sudo nsenter -t $(docker inspect -f '{{.State.Pid}}' api) -n ss -tlnp

# cgroup và giới hạn
systemd-cgls
cat /sys/fs/cgroup/system.slice/docker-<id>.scope/memory.{current,max,events}

# Tự tạo "container" thô bằng unshare
sudo unshare --pid --fork --mount-proc --uts bash -c 'hostname box; ps aux'

# Layer ghi được
docker diff api
docker inspect -f '{{.GraphDriver.Data.UpperDir}}' api`}</code>
      </pre>

      <h2>Liên quan</h2>
      <ul>
        <li>
          <a href="#/lesson/docker-image">Docker image</a>: các layer chỉ đọc đến từ đâu.
        </li>
        <li>
          <a href="#/lesson/docker-compose">Docker network & Compose</a>: veth, bridge, port mapping chi tiết.
        </li>
        <li>
          <a href="#/lesson/syscall">System call</a>, <a href="#/lesson/process-scheduling">Lập lịch tiến trình</a>,{' '}
          <a href="#/lesson/virtual-memory">Bộ nhớ ảo</a>: nền tảng OS bên dưới.
        </li>
        <li>
          <a href="#/lesson/k8s-architecture">Kiến trúc Kubernetes</a>: kubelet gọi containerd y như dockerd.
        </li>
        <li>
          <a href="#/lesson/graceful-shutdown">Graceful shutdown</a>: xử lý SIGTERM ở PID 1.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'docker-container',
  section: 'infra',
  order: 742,
  level: 'Junior',
  title: 'Container bên trong: namespace & cgroup',
  short: 'Container bên trong',
  summary:
    'Container không phải máy ảo: chỉ là tiến trình được kernel cô lập bằng namespace và giới hạn tài nguyên bằng cgroup.',
  code: [
    { name: 'terminal.sh', lang: 'shell', source: TERMINAL_SH, caption: 'Lệnh bạn gõ trên host' },
    { name: 'runc.c', lang: 'c', source: RUNC_C, caption: 'runc làm gì với kernel (rút gọn)' },
    { name: 'kernel-oom.txt', lang: 'text', source: OOM_TXT, caption: 'Dấu vết OOM kill trong dmesg' },
  ],
  inputs: [
    {
      key: 'mem',
      label: 'Giới hạn RAM (-m)',
      type: 'select',
      options: [
        { value: '128', label: '128 MB' },
        { value: '256', label: '256 MB' },
        { value: '512', label: '512 MB' },
        { value: 'none', label: 'Không giới hạn' },
      ],
    },
    {
      key: 'scenario',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'normal', label: 'Traffic bình thường, cao điểm cần ~210 MB' },
        { value: 'leak', label: 'App rò rỉ bộ nhớ' },
      ],
    },
  ],
  defaults: { mem: '256', scenario: 'normal' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'App / overlay merged' },
    { tone: 'net', label: 'Docker daemon, containerd, shim' },
    { tone: 'kernel', label: 'Kernel, runc, namespace' },
    { tone: 'ok', label: 'cgroup / layer ghi được' },
    { tone: 'danger', label: 'OOM kill' },
    { tone: 'hw', label: 'Host' },
  ],
};

export default lesson;
