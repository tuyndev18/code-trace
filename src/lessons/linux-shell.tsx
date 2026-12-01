import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, MiniTable, Mover, Packet, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Scn = 'pipe' | 'redirect' | 'perm';
type Mode = 'wrong' | 'right';

interface Line {
  t: string;
  tone?: Tone;
}
interface Bx {
  x: number;
  y: number;
  w: number;
  h: number;
  title: string;
  sub?: string;
  tone: Tone;
  active?: boolean;
  dim?: boolean;
  dashed?: boolean;
  lines?: Line[];
}
interface Wr {
  from: [number, number];
  to: [number, number];
  tone: Tone;
  active?: boolean;
  dashed?: boolean;
}
interface Item {
  id: string;
  text: string;
  x: number;
  y: number;
  tone: Tone;
  visible: boolean;
}
interface Pk {
  key: string;
  x: number;
  y: number;
  text: string;
  tone: Tone;
  visible: boolean;
}
interface Tb {
  title: string;
  head: string[];
  rows: string[][];
  hl?: number[];
  tone: Tone;
}
interface Fd {
  fd: number;
  name: string;
  target: 'tty' | 'log' | null;
  hl?: boolean;
}

interface S {
  scn: Scn;
  term: Line[];
  sys: Line[];
  boxes: Record<string, Bx>;
  wires: Record<string, Wr>;
  items: Item[];
  packets: Record<string, Pk>;
  fds: Fd[];
  left: Tb | null;
  right: Tb | null;
}

const L = (t: string, tone?: Tone): Line => ({ t, tone });

/* ---------------- Code ---------------- */

const JOBS = `#!/usr/bin/env bash
# jobs.sh: ba việc hằng đêm của một server (rút gọn)

# 1) PIPE: đếm lỗi 500 theo đường dẫn
# sai: không có pipefail → $? chỉ là exit code của lệnh CUỐI (uniq)
grep -h "^500 " access.log access.log.1 | sort | uniq -c > report.txt
echo "$?"                                  # 0 dù grep đã lỗi
# đúng: bật pipefail (đầu script nên có: set -euo pipefail)
set -o pipefail
grep -h "^500 " access.log access.log.1 | sort | uniq -c > report.txt
echo "$? \${PIPESTATUS[*]}"                 # 2 2 0 0

# 2) CHUYỂN HƯỚNG: gom cả stdout và stderr vào log
./backup.sh > backup.log 2>&1              # đúng: 1 → file, rồi 2 → nơi 1 đang trỏ
./backup.sh 2>&1 > backup.log              # sai: 2 chép terminal (lúc đó 1 chưa đổi)
./backup.sh >> backup.log 2>&1             # >> nối thêm thay vì ghi đè

# 3) QUYỀN: service chạy bằng user riêng www-data
ls -ld /srv/app /srv/app/config.env        # drwxr-x--- app app / -rw-r----- app app
sudo -u www-data cat /srv/app/config.env   # thử bằng đúng user của service
namei -l /srv/app/config.env               # quyền từng thư mục trên đường đi
sudo chmod -R 777 /srv/app                 # SAI: ai cũng đọc, ghi, xoá được
sudo usermod -aG app www-data              # đúng: cho www-data vào nhóm app
sudo systemctl restart worker              # nhóm mới chỉ có khi tiến trình chạy lại
umask 027                                  # file mới 640, thư mục mới 750

# --- backup.sh ---
set -e
echo "dumping db app..."                   # tiến độ → stdout (fd 1)
pg_dump app > /var/backups/app.sql         # lỗi của pg_dump → stderr (fd 2)
`;

const MINI_C = `// mini_shell.c: bash làm gì với  grep … | sort | uniq -c > report.txt  (rút gọn)
int p1[2], p2[2];
pipe(p1);                                   // p1[0]=3 đầu đọc, p1[1]=4 đầu ghi
pipe(p2);                                   // p2[0]=5 đầu đọc, p2[1]=6 đầu ghi

pid_t g = fork();
if (g == 0) {                               // con 1: grep
    dup2(p1[1], 1);                         // stdout → đầu ghi ống 1
    close(p1[0]); close(p1[1]); close(p2[0]); close(p2[1]);
    execvp("grep", (char *[]){"grep", "-h", "^500 ", "access.log", "access.log.1", NULL});
    _exit(127);                             // chỉ tới đây nếu exec lỗi
}
pid_t s = fork();
if (s == 0) {                               // con 2: sort
    dup2(p1[0], 0);                         // stdin ← đầu đọc ống 1
    dup2(p2[1], 1);                         // stdout → đầu ghi ống 2
    close(p1[0]); close(p1[1]); close(p2[0]); close(p2[1]);
    execvp("sort", (char *[]){"sort", NULL});
    _exit(127);
}
pid_t u = fork();
if (u == 0) {                               // con 3: uniq -c > report.txt
    dup2(p2[0], 0);                         // stdin ← đầu đọc ống 2
    int fd = open("report.txt", O_WRONLY | O_CREAT | O_TRUNC, 0666);
    dup2(fd, 1); close(fd);                 // "> report.txt": stdout → file
    close(p1[0]); close(p1[1]); close(p2[0]); close(p2[1]);
    execvp("uniq", (char *[]){"uniq", "-c", NULL});
    _exit(127);
}
close(p1[0]); close(p1[1]); close(p2[0]); close(p2[1]); // QUAN TRỌNG: quên đóng → sort chờ EOF mãi
int st[3];
waitpid(g, &st[0], 0); waitpid(s, &st[1], 0); waitpid(u, &st[2], 0); // PIPESTATUS
// $? = WEXITSTATUS(st[2]); có pipefail: mã ≠ 0 của lệnh bên phải nhất

// ./backup.sh > backup.log 2>&1   (trong con, trước execvp; xử lý từ trái sang phải)
int fd = open("backup.log", O_WRONLY | O_CREAT | O_TRUNC, 0666); // fd = 3
dup2(fd, 1); close(fd);                     // "> backup.log": 1 → file
dup2(1, 2);                                 // "2>&1": 2 → nơi 1 ĐANG trỏ
// viết ngược "2>&1 > backup.log": dòng 38 chạy trước dòng 36–37 → 2 vẫn là terminal
execvp("./backup.sh", argv);

// worker (uid 33, www-data) mở file cấu hình
int cfg = open("/srv/app/config.env", O_RDONLY);
if (cfg < 0) perror("open /srv/app/config.env");   // errno 13 EACCES: Permission denied
`;

/* ---------------- Bố cục ---------------- */

const MID_Y = 186;
const MID_H = 138;
const PIPE_SLOT_Y = 252;
const slotX = (pipe: 1 | 2, k: number) => (pipe === 1 ? 275 : 535) + k * 37;
const SORT_X = (k: number) => 405 + k * 37;
const FD_Y = [229, 271, 313];
const TTY_Y = [206, 216, 226];
const LOG_Y = [296, 306, 316];

function build(inputs: Record<string, unknown>) {
  const scn: Scn = (['pipe', 'redirect', 'perm'] as Scn[]).includes(inputs.scenario as Scn) ? (inputs.scenario as Scn) : 'pipe';
  const mode: Mode = inputs.mode === 'right' ? 'right' : 'wrong';
  const r = recorder<S>({
    scn,
    term: [],
    sys: [],
    boxes: {},
    wires: {},
    items: [],
    packets: {},
    fds: [],
    left: null,
    right: null,
  });
  if (scn === 'pipe') buildPipe(r, mode);
  else if (scn === 'redirect') buildRedirect(r, mode);
  else buildPerm(r, mode);
  return r.frames;
}

type R = ReturnType<typeof recorder<S>>;

/* ================= PIPE ================= */

function buildPipe(r: R, mode: Mode) {
  const s = r.state;
  const right = mode === 'right';
  const CMD = '$ grep -h "^500 " access.log access.log.1 | sort | uniq -c > report.txt';
  const procBox = (x: number, title: string, sub: string, lines: Line[], tone: Tone = 'app', dashed = false): Bx => ({
    x,
    y: MID_Y,
    w: 120,
    h: MID_H,
    title,
    sub,
    tone,
    dashed,
    lines,
  });
  const bashTb = (rows: string[][], hl: number[] = []): Tb => ({ title: 'Bảng fd của bash (PID 4100)', head: ['fd', 'trỏ tới'], rows, hl, tone: 'app' });
  const TTY_ROWS = [['0, 1, 2', '/dev/pts/0 (terminal)']];
  const sysAdd = (...ls: Line[]) => {
    s.sys = [...s.sys, ...ls].slice(-5);
  };

  s.boxes = {
    log: { x: 16, y: MID_Y, w: 112, h: 70, title: 'access.log', sub: '5 dòng', tone: 'hw' },
    log1: { x: 16, y: MID_Y + 80, w: 112, h: 58, title: 'access.log.1', sub: '?', tone: 'muted', dashed: true },
    grep: procBox(140, '?', 'chưa có', [], 'muted', true),
    sort: procBox(400, '?', 'chưa có', [], 'muted', true),
    uniq: procBox(660, '?', 'chưa có', [], 'muted', true),
    report: { x: 794, y: MID_Y, w: 150, h: MID_H, title: 'report.txt', sub: 'chưa có', tone: 'muted', dashed: true },
  };
  const items: Item[] = [
    { id: 'a', text: 'cart', x: 72, y: 210, tone: 'app', visible: false },
    { id: 'b', text: 'pay', x: 72, y: 210, tone: 'dns', visible: false },
    { id: 'c', text: 'cart', x: 72, y: 210, tone: 'app', visible: false },
  ];
  s.items = items;

  r.step(
    {
      title: 'Bạn gõ một dòng lệnh',
      note: (
        <>
          <p>
            Cron mỗi đêm chạy dòng lệnh này để đếm các request lỗi 500 theo đường dẫn. Log đã rút gọn: mỗi dòng là "<code>status path</code>",
            ví dụ <code>500 /cart</code>. Hôm qua log được xoay vòng (log rotation), nên có thêm file <code>access.log.1</code>... hoặc
            không.{right ? ' Script này bật sẵn set -o pipefail.' : ''}
          </p>
          <p>
            Người đọc dòng lệnh là <b>bash</b>: một chương trình bình thường (PID 4100) đọc chữ bạn gõ từ fd 0. Cả 3 fd chuẩn của nó (0
            stdin, 1 stdout, 2 stderr) đều trỏ vào terminal <code>/dev/pts/0</code>. Mọi việc tiếp theo bash làm bằng system call (bài{' '}
            <a href="#/lesson/syscall">System call</a>).
          </p>
        </>
      ),
      code: right ? 'jobs.sh:9-10' : 'jobs.sh:6',
      log: log.app('bash: read(0, …) = 72'),
    },
    () => {
      s.term = right ? [L('$ set -o pipefail', 'app'), L(CMD, 'app')] : [L(CMD, 'app')];
      s.sys = [L('read(0, "grep -h …", 4096) = 72')];
      s.left = bashTb(TTY_ROWS);
      s.right = null;
    },
  );

  r.step(
    {
      title: 'Shell tách lệnh: 3 chương trình, 2 ống, 1 chuyển hướng',
      note: (
        <>
          <p>
            Bash tách dòng lệnh thành các phần. Dấu <code>|</code> chia ra <b>3 lệnh</b> chạy đồng thời, nối nhau bằng <b>2 ống (pipe)</b>.{' '}
            <code>&gt; report.txt</code> là <b>chuyển hướng</b> của riêng lệnh cuối.
          </p>
          <p>
            Những thứ này do shell xử lý, chương trình không hề thấy: grep nhận đối số <code>^500 </code> đã bỏ dấu nháy, uniq không biết có
            file report.txt. Dấu nháy cần thiết vì nếu không, khoảng trắng trong <code>"^500 "</code> sẽ tách nó thành hai đối số.
          </p>
        </>
      ),
      code: right ? 'jobs.sh:10' : 'jobs.sh:6',
      log: log.app('parse: grep | sort | uniq -c > report.txt'),
    },
    () => {
      s.boxes.grep = procBox(140, 'grep', 'chưa chạy', [], 'muted', true);
      s.boxes.sort = procBox(400, 'sort', 'chưa chạy', [], 'muted', true);
      s.boxes.uniq = procBox(660, 'uniq -c', 'chưa chạy', [], 'muted', true);
      s.right = {
        title: 'Shell hiểu dòng lệnh thế nào',
        head: ['lệnh', 'stdin', 'stdout'],
        rows: [
          ['grep -h ^500␣ 2 file', 'terminal', 'ống 1'],
          ['sort', 'ống 1', 'ống 2'],
          ['uniq -c', 'ống 2', 'report.txt'],
        ],
        tone: 'kernel',
      };
    },
  );

  r.step(
    {
      title: 'pipe(): kernel tạo ống 1 với 2 đầu',
      note: (
        <>
          <p>
            Bash gọi <code>pipe()</code>. Kernel tạo một <b>bộ đệm trong RAM của kernel</b> (mặc định 64 KiB trên Linux) và trả về 2 file
            descriptor: fd 3 là <b>đầu đọc</b>, fd 4 là <b>đầu ghi</b>. Ghi vào fd 4 thì đọc được ở fd 3, theo thứ tự FIFO.
          </p>
          <p>Ống không phải file trên đĩa: không có tên, không ghi xuống ổ cứng, biến mất khi không còn ai giữ đầu nào của nó.</p>
        </>
      ),
      code: 'mini_shell.c:2-3',
      log: log.os('pipe([3, 4]) = 0'),
    },
    () => {
      s.boxes.p1 = { x: 272, y: 212, w: 116, h: 76, title: 'ống 1', sub: '64 KiB', tone: 'kernel', active: true };
      sysAdd(L('pipe([3, 4]) = 0', 'kernel'));
      s.left = bashTb([...TTY_ROWS, ['3', 'ống 1 (đầu đọc)'], ['4', 'ống 1 (đầu ghi)']], [1, 2]);
    },
  );

  r.step(
    {
      title: 'pipe() lần hai: ống 2',
      note: (
        <p>
          Cần thêm một ống giữa sort và uniq: fd 5 (đọc) và fd 6 (ghi). Kernel luôn cấp <b>số fd nhỏ nhất còn trống</b>, vì vậy hai ống được
          3, 4 rồi 5, 6. Lúc này bash đang giữ cả 4 đầu ống.
        </p>
      ),
      code: 'mini_shell.c:4',
      log: log.os('pipe([5, 6]) = 0'),
    },
    () => {
      s.boxes.p1.active = false;
      s.boxes.p2 = { x: 532, y: 212, w: 116, h: 76, title: 'ống 2', sub: '64 KiB', tone: 'kernel', active: true };
      sysAdd(L('pipe([5, 6]) = 0', 'kernel'));
      s.left = bashTb([...TTY_ROWS, ['3 / 4', 'ống 1 (đọc / ghi)'], ['5 / 6', 'ống 2 (đọc / ghi)']], [2]);
    },
  );

  r.step(
    {
      title: 'fork(): con thứ nhất mang bản sao bảng fd',
      note: (
        <>
          <p>
            Bash gọi <code>fork()</code> (trên Linux là <code>clone()</code>) để tạo tiến trình con PID 4101. Con là bản sao của bash, kể cả{' '}
            <b>bảng fd</b>: nó cũng có fd 0–6, trỏ vào đúng những ống và terminal ấy. Chi tiết fork/exec ở bài{' '}
            <a href="#/lesson/fork-exec-signals">fork, exec &amp; signal</a>.
          </p>
          <p>Con này chưa phải grep: nó vẫn đang chạy code của bash, và sẽ tự "đi dây" trước khi biến thành grep.</p>
        </>
      ),
      code: 'mini_shell.c:6-7',
      log: log.os('clone(…) = 4101'),
    },
    () => {
      s.boxes.p2.active = false;
      s.boxes.grep = procBox(140, 'bash (con)', 'PID 4101', [L('0,1,2 → tty'), L('3,4 → ống 1'), L('5,6 → ống 2')], 'app');
      s.boxes.grep.active = true;
      sysAdd(L('clone(…) = 4101'));
      s.right = {
        title: 'Bảng fd của con 4101 (chép từ cha)',
        head: ['fd', 'trỏ tới'],
        rows: [...TTY_ROWS, ['3 / 4', 'ống 1 (đọc / ghi)'], ['5 / 6', 'ống 2 (đọc / ghi)']],
        tone: 'app',
      };
    },
  );

  r.step(
    {
      title: 'Trong con: dup2(4, 1) rồi đóng fd thừa',
      note: (
        <>
          <p>
            <code>dup2(4, 1)</code> nghĩa là "cho fd 1 trỏ vào cùng chỗ fd 4 đang trỏ". Từ giờ, ghi vào stdout của con là ghi vào ống 1. Sau
            đó con đóng fd 3–6 vì không dùng nữa.
          </p>
          <p>
            Đóng fd thừa không phải dọn dẹp cho đẹp: kernel chỉ báo <b>EOF</b> cho bên đọc khi <b>mọi</b> đầu ghi của ống đã đóng. Còn ai lỡ giữ
            một đầu ghi, bên đọc sẽ chờ mãi.
          </p>
        </>
      ),
      code: 'mini_shell.c:8-9',
      log: log.os('dup2(4, 1) = 1; close(3..6)'),
    },
    () => {
      s.boxes.grep.lines = [L('0 ← tty'), L('1 → ống 1 (ghi)', 'kernel'), L('2 → tty')];
      s.wires['grep-p1'] = { from: [260, 250], to: [272, 250], tone: 'kernel', active: true };
      sysAdd(L('dup2(4, 1) = 1', 'kernel'), L('close(3) close(4) close(5) close(6)'));
      s.right = {
        title: 'Bảng fd của con 4101 sau dup2',
        head: ['fd', 'trỏ tới'],
        rows: [
          ['0', '/dev/pts/0'],
          ['1', 'ống 1 (đầu ghi)'],
          ['2', '/dev/pts/0'],
        ],
        hl: [1],
        tone: 'app',
      };
    },
  );

  r.step(
    {
      title: 'execve(grep): đổi chương trình, giữ nguyên fd',
      note: (
        <>
          <p>
            Con gọi <code>execvp("grep", …)</code>: kernel thay toàn bộ code và bộ nhớ bằng chương trình <code>/usr/bin/grep</code>, PID vẫn
            là 4101, và <b>bảng fd giữ nguyên</b>. grep chỉ việc ghi kết quả ra fd 1 như mọi khi, nó không biết fd 1 là ống.
          </p>
          <p>
            Đó là sức mạnh của Unix: chương trình chỉ đọc stdin, ghi stdout, còn nối với ai là việc của shell. (Chương trình vẫn hỏi được{' '}
            <code>isatty(1)</code>: vì vậy <code>grep --color=auto</code> và <code>ls</code> tự tắt màu, đổi định dạng khi ra ống.)
          </p>
        </>
      ),
      code: 'mini_shell.c:10',
      log: log.os('execve("/usr/bin/grep", ["grep","-h","^500 ",…]) = 0'),
    },
    () => {
      s.boxes.grep.title = 'grep';
      sysAdd(L('execve("/usr/bin/grep", …) = 0'));
    },
  );

  r.step(
    {
      title: 'Tương tự cho sort và uniq',
      note: (
        <>
          <p>
            Con 4102 làm <code>dup2(3, 0)</code> (stdin ← ống 1) và <code>dup2(6, 1)</code> (stdout → ống 2) rồi exec <code>sort</code>. Con
            4103 làm <code>dup2(5, 0)</code>, rồi xử lý <code>&gt; report.txt</code>: mở file với cờ <code>O_TRUNC</code> (xoá nội dung cũ
            ngay lập tức), <code>dup2</code> nó vào fd 1, rồi exec <code>uniq</code>.
          </p>
          <p>
            Ba tiến trình giờ chạy <b>song song</b>, nối nhau như một dây chuyền. Chưa có byte dữ liệu nào chảy, nhưng report.txt đã bị làm
            rỗng.
          </p>
        </>
      ),
      code: 'mini_shell.c:13-28',
      log: [log.os('clone() = 4102 → dup2(3,0) dup2(6,1) execve(sort)'), log.os('clone() = 4103 → openat(report.txt, O_TRUNC) execve(uniq)')],
    },
    () => {
      s.boxes.grep.active = false;
      s.boxes.sort = procBox(400, 'sort', 'PID 4102', [L('0 ← ống 1 (đọc)', 'kernel'), L('1 → ống 2 (ghi)', 'kernel'), L('2 → tty')]);
      s.boxes.uniq = procBox(660, 'uniq -c', 'PID 4103', [L('0 ← ống 2 (đọc)', 'kernel'), L('1 → report.txt', 'kernel'), L('2 → tty')]);
      s.boxes.sort.active = true;
      s.boxes.uniq.active = true;
      s.boxes.report = { x: 794, y: MID_Y, w: 150, h: MID_H, title: 'report.txt', sub: '0 byte (O_TRUNC)', tone: 'hw' };
      s.wires['p1-sort'] = { from: [388, 250], to: [400, 250], tone: 'kernel' };
      s.wires['sort-p2'] = { from: [520, 250], to: [532, 250], tone: 'kernel' };
      s.wires['p2-uniq'] = { from: [648, 250], to: [660, 250], tone: 'kernel' };
      s.wires['uniq-rep'] = { from: [780, 250], to: [794, 250], tone: 'hw' };
      sysAdd(L('clone() = 4102 · clone() = 4103'), L('openat("report.txt", O_WRONLY|O_CREAT|'), L('       O_TRUNC, 0666) = 3 → dup2(3, 1)'));
      s.right = {
        title: 'Ba tiến trình con',
        head: ['PID', 'chương trình', 'fd 0', 'fd 1'],
        rows: [
          ['4101', 'grep', 'tty', 'ống 1'],
          ['4102', 'sort', 'ống 1', 'ống 2'],
          ['4103', 'uniq -c', 'ống 2', 'report.txt'],
        ],
        tone: 'app',
      };
    },
  );

  r.step(
    {
      title: 'bash đóng cả 4 đầu ống của mình',
      note: (
        <>
          <p>
            Bash không dùng ống nào nên đóng fd 3, 4, 5, 6, rồi gọi <code>wait4()</code> để ngủ chờ các con kết thúc.
          </p>
          <p>
            Đây là lỗi kinh điển khi tự viết shell hoặc gọi tiến trình con: quên đóng đầu ghi ở cha. Khi đó ống 1 vẫn còn một đầu ghi mở (của
            bash), sort đọc hết dữ liệu nhưng <b>không bao giờ thấy EOF</b>, cả dây chuyền treo mãi mà không báo lỗi gì.
          </p>
        </>
      ),
      code: 'mini_shell.c:30',
      log: log.os('close(3) close(4) close(5) close(6); wait4(-1, …)'),
    },
    () => {
      s.boxes.sort.active = false;
      s.boxes.uniq.active = false;
      sysAdd(L('bash: close(3) close(4) close(5) close(6)'), L('bash: wait4(-1, …)  (ngủ)'));
      s.left = bashTb(TTY_ROWS);
    },
  );

  r.step(
    {
      title: 'grep đọc access.log, giữ 3 dòng 500',
      note: (
        <>
          <p>
            grep mở <code>access.log</code> (được fd 3, số nhỏ nhất còn trống trong bảng của nó), đọc cả khối bằng <code>read()</code>, rồi
            lọc: 5 dòng, 3 dòng khớp <code>^500 </code> là <code>/cart</code>, <code>/pay</code>, <code>/cart</code>.
          </p>
          <p>
            Khi stdout là ống, thư viện C của grep <b>gom output</b> vào bộ đệm (vài KiB) rồi mới ghi một lần, thay vì ghi từng dòng như khi
            ra terminal. Vì vậy <code>tail -f log | grep x</code> có vẻ "đứng hình": cần <code>grep --line-buffered</code>.
          </p>
        </>
      ),
      log: log.os('grep: openat("access.log") = 3; read(3, …) = 49'),
    },
    () => {
      s.boxes.log.active = true;
      s.boxes.log.sub = '3/5 dòng là 500';
      s.boxes.grep.active = true;
      s.boxes.grep.lines = [L('0 ← tty'), L('1 → ống 1 (ghi)', 'kernel'), L('2 → tty')];
      s.boxes.grep.sub = 'PID 4101 · khớp 3';
      s.wires['log-grep'] = { from: [128, 221], to: [140, 221], tone: 'hw', active: true };
      s.items.forEach((it, k) => {
        it.visible = true;
        it.x = 146 + k * 37;
        it.y = 292;
      });
      sysAdd(L('grep: openat("access.log") = 3'), L('grep: read(3, …, 98304) = 49'));
      s.right = null;
    },
  );

  r.step(
    {
      title: 'grep ghi 29 byte vào ống 1',
      note: (
        <>
          <p>
            grep gọi <code>write(1, "500 /cart\n500 /pay\n500 /cart\n", 29)</code>. Kernel chép 29 byte vào bộ đệm của ống 1 và trả về ngay:
            ống còn trống gần 64 KiB nên grep không phải chờ ai.
          </p>
          <p>Dữ liệu nằm trong RAM của kernel, chờ sort đọc. Không có file tạm nào trên đĩa.</p>
        </>
      ),
      log: log.os('grep: write(1, "500 /cart\\n…", 29) = 29'),
    },
    () => {
      s.boxes.log.active = false;
      s.wires['log-grep'].active = false;
      s.boxes.p1.active = true;
      s.boxes.p1.sub = '29 B / 64 KiB';
      s.items.forEach((it, k) => {
        it.x = slotX(1, k);
        it.y = PIPE_SLOT_Y;
      });
      sysAdd(L('grep: write(1, "500 /cart\\n…", 29) = 29', 'kernel'));
    },
  );

  r.step(
    {
      title: 'Ống có giới hạn: đầy thì bên ghi phải chờ',
      note: (
        <>
          <p>
            Nếu grep ghi nhanh hơn sort đọc, ống đầy 64 KiB và <code>write()</code> của grep <b>bị chặn</b> (ngủ) cho tới khi sort đọc bớt.
            Đây là <b>backpressure</b> miễn phí: dây chuyền tự chạy theo tốc độ của khâu chậm nhất, RAM không phình ra.
          </p>
          <p>
            Ngược lại, nếu bên đọc thoát sớm (vd <code>| head -1</code>), lần ghi tiếp theo của bên ghi nhận signal <b>SIGPIPE</b> và chết với
            mã 141 (128 + 13). Đó là cách <code>yes | head -1</code> dừng được dù <code>yes</code> in vô hạn.
          </p>
        </>
      ),
      log: log.os('pipe full (65536 B) → write() blocks; reader gone → SIGPIPE'),
    },
    () => {
      s.boxes.p1.sub = 'đầy 64 KiB → chặn';
      s.boxes.grep.active = false;
      s.right = {
        title: 'Ống 1 khi…',
        head: ['tình huống', 'kernel làm gì'],
        rows: [
          ['còn chỗ', 'write() trả về ngay'],
          ['đầy 64 KiB', 'write() ngủ chờ bên đọc'],
          ['rỗng, còn người ghi', 'read() ngủ chờ dữ liệu'],
          ['rỗng, hết người ghi', 'read() = 0 (EOF)'],
          ['hết người đọc', 'bên ghi nhận SIGPIPE'],
        ],
        tone: 'kernel',
      };
    },
  );

  r.step(
    {
      title: 'grep mở access.log.1: không tồn tại',
      note: (
        <>
          <p>
            File thứ hai không còn: log rotation đã nén nó thành <code>access.log.1.gz</code>. <code>openat()</code> trả về{' '}
            <b>ENOENT</b>. grep in lỗi ra <b>fd 2</b>, mà fd 2 của grep vẫn là terminal, nên dòng lỗi hiện trên màn hình chứ{' '}
            <b>không đi vào ống</b>.
          </p>
          <p>
            Đó là lý do tồn tại stderr: lỗi không trộn vào dữ liệu đang chảy qua pipe. grep vẫn chạy tiếp với các file còn lại và nhớ rằng
            lát nữa phải thoát với mã <b>2</b> (có lỗi).
          </p>
        </>
      ),
      log: log.warn('grep: openat("access.log.1") = -1 ENOENT'),
    },
    () => {
      s.boxes.p1.sub = '29 B / 64 KiB';
      s.boxes.p1.active = false;
      s.boxes.grep.active = true;
      s.boxes.log1 = { x: 16, y: MID_Y + 80, w: 112, h: 58, title: 'access.log.1', sub: 'ENOENT ✗', tone: 'danger', dashed: true, active: true };
      s.wires['log1-grep'] = { from: [128, 295], to: [140, 295], tone: 'danger', dashed: true };
      s.wires['grep-tty'] = { from: [200, MID_Y], to: [200, 164], tone: 'danger', active: true };
      s.term = [...s.term, L('grep: access.log.1: No such file or directory', 'danger')];
      sysAdd(L('grep: openat("access.log.1") = -1 ENOENT', 'danger'), L('grep: write(2, "grep: access.log.1: …") ', 'danger'));
      s.right = null;
    },
  );

  r.step(
    {
      title: 'grep thoát với mã 2: ống 1 hết người ghi',
      note: (
        <>
          <p>
            grep xong việc, gọi <code>exit(2)</code>. Kernel đóng mọi fd của nó, trong đó có <b>đầu ghi duy nhất còn lại</b> của ống 1 (bash
            đã đóng phần của mình từ trước).
          </p>
          <p>
            Từ giờ, khi sort đọc hết 29 byte trong ống, <code>read()</code> sẽ trả về <b>0</b>: đó là tín hiệu EOF, "không còn dữ liệu nữa".
          </p>
        </>
      ),
      log: log.os('grep: exit_group(2) → ống 1: 0 đầu ghi'),
    },
    () => {
      s.boxes.log1.active = false;
      s.wires['grep-tty'].active = false;
      s.boxes.grep = { ...s.boxes.grep, active: false, dim: true, sub: 'đã thoát', lines: [L('exit code = 2', 'danger')] };
      s.wires['grep-p1'] = { ...s.wires['grep-p1'], dashed: true, active: false };
      sysAdd(L('grep: exit_group(2)', 'danger'));
    },
  );

  r.step(
    {
      title: 'sort đọc hết, gặp EOF rồi mới sắp xếp',
      note: (
        <>
          <p>
            sort đọc 29 byte, gọi <code>read()</code> lần nữa và nhận 0 (EOF). Chỉ lúc này nó mới sắp xếp được: dòng nhỏ nhất có thể nằm ở
            cuối input, nên sort <b>phải đọc hết rồi mới in được dòng đầu tiên</b>.
          </p>
          <p>
            Với input lớn hơn RAM, GNU sort chia nhỏ, sắp từng phần ra file tạm (trong <code>$TMPDIR</code>) rồi trộn lại. Ngược lại grep và
            uniq xử lý từng dòng, dữ liệu chảy qua liền.
          </p>
        </>
      ),
      log: log.os('sort: read(0) = 29; read(0) = 0 (EOF)'),
    },
    () => {
      s.boxes.sort.active = true;
      s.boxes.sort.lines = [L('0 ← ống 1 (đọc)'), L('1 → ống 2 (ghi)'), L('đệm: 3 dòng', 'ok')];
      s.boxes.p1.sub = 'rỗng · EOF';
      const order = [0, 2, 1];
      order.forEach((idx, k) => {
        s.items[idx].x = SORT_X(k);
        s.items[idx].y = 292;
      });
      sysAdd(L('sort: read(0, …) = 29', 'kernel'), L('sort: read(0, …) = 0   ← EOF', 'ok'));
    },
  );

  r.step(
    {
      title: 'sort ghi kết quả đã sắp xếp vào ống 2',
      note: (
        <p>
          sort ghi <code>500 /cart</code>, <code>500 /cart</code>, <code>500 /pay</code> ra fd 1, tức ống 2, rồi thoát với mã 0. Đầu ghi cuối
          cùng của ống 2 đóng theo, uniq sẽ thấy EOF khi đọc hết. Hai dòng <code>/cart</code> giờ đứng cạnh nhau.
        </p>
      ),
      log: log.os('sort: write(1, …, 29) = 29; exit_group(0)'),
    },
    () => {
      s.boxes.sort = { ...s.boxes.sort, active: false, dim: true, sub: 'đã thoát', lines: [L('exit code = 0', 'ok')] };
      s.boxes.p2.sub = '29 B / 64 KiB';
      s.boxes.p2.active = true;
      [0, 2, 1].forEach((idx, k) => {
        s.items[idx].x = slotX(2, k);
        s.items[idx].y = PIPE_SLOT_Y;
      });
      sysAdd(L('sort: write(1, "500 /cart\\n…", 29) = 29', 'kernel'), L('sort: exit_group(0)'));
    },
  );

  r.step(
    {
      title: 'uniq -c gộp dòng liền kề, ghi vào report.txt',
      note: (
        <>
          <p>
            uniq đọc từng dòng và chỉ so với <b>dòng ngay trước nó</b>: giống thì tăng bộ đếm, khác thì in ra. Kết quả{' '}
            <code>2 500 /cart</code> và <code>1 500 /pay</code> được ghi ra fd 1, chính là report.txt.
          </p>
          <p>
            Vì chỉ so dòng liền kề nên <b>phải sort trước</b>. Bỏ sort đi, input <code>/cart, /pay, /cart</code> sẽ cho 3 dòng đếm 1, sai
            mà không báo lỗi gì.
          </p>
        </>
      ),
      log: log.os('uniq: write(1, "      2 500 /cart\\n…", 35) = 35; exit_group(0)'),
    },
    () => {
      s.boxes.p2.active = false;
      s.boxes.p2.sub = 'rỗng · EOF';
      s.items.forEach((it) => {
        it.x = 700;
        it.y = 296;
        it.visible = false;
      });
      s.boxes.uniq = { ...s.boxes.uniq, active: false, dim: true, sub: 'đã thoát', lines: [L('exit code = 0', 'ok')] };
      s.boxes.report = { ...s.boxes.report, active: true, sub: '35 byte', lines: [L('   2 500 /cart'), L('   1 500 /pay')] };
      sysAdd(L('uniq: write(1, "      2 500 /cart\\n…") = 35'), L('uniq: exit_group(0)'));
    },
  );

  r.step(
    {
      title: 'bash thu exit code: PIPESTATUS = (2 0 0)',
      note: (
        <>
          <p>
            <code>wait4()</code> lần lượt trả về trạng thái của 3 con. Bash lưu cả ba vào mảng <code>PIPESTATUS</code>: grep 2, sort 0, uniq 0.
          </p>
          <p>
            Nhưng <code>$?</code>, giá trị mà <code>if</code>, <code>&amp;&amp;</code>, <code>set -e</code>, cron và CI nhìn vào, chỉ là{' '}
            <b>một con số</b> cho cả dây chuyền. Mặc định đó là exit code của <b>lệnh cuối cùng</b>.
          </p>
        </>
      ),
      code: 'mini_shell.c:31-33',
      log: log.os('wait4(4101) → 2 · wait4(4102) → 0 · wait4(4103) → 0'),
    },
    () => {
      s.boxes.report.active = false;
      sysAdd(L('wait4(4101) → exit 2', 'danger'), L('wait4(4102) → exit 0'), L('wait4(4103) → exit 0'));
      s.right = {
        title: 'PIPESTATUS',
        head: ['lệnh', 'exit code', 'nghĩa'],
        rows: [
          ['grep', '2', 'có lỗi (file thiếu)'],
          ['sort', '0', 'thành công'],
          ['uniq -c', '0', 'thành công'],
        ],
        hl: [0],
        tone: 'kernel',
      };
    },
  );

  if (!right) {
    r.step(
      {
        title: '$? = 0: lỗi bị nuốt mất',
        note: (
          <>
            <p>
              Không có <code>pipefail</code>, <code>$?</code> là exit code của uniq: <b>0</b>. Script đi tiếp, cron coi là thành công, CI xanh.
              Dòng lỗi của grep chỉ hiện trên terminal; trong cron nó nằm trong một email không ai đọc.
            </p>
            <p>
              Trong khi đó report.txt chỉ chứa dữ liệu của <b>một nửa</b> số file. Đây là lỗi im lặng điển hình: không crash, không cảnh báo,
              chỉ có số liệu sai.
            </p>
          </>
        ),
        code: 'jobs.sh:6-7',
        log: log.warn('$? = 0 (grep lỗi nhưng không ai biết)'),
      },
      () => {
        s.term = [...s.term, L('$ echo $?', 'app'), L('0', 'danger')];
        s.right = { ...s.right!, title: '$? = exit code của lệnh CUỐI', hl: [2] };
      },
    );
    r.step(
      {
        title: 'Sáng hôm sau: báo cáo thiếu một nửa',
        note: (
          <>
            <p>
              Báo cáo nói có 3 lỗi 500, thật ra là gấp đôi. Không ai nghi ngờ vì job "chạy thành công" mỗi đêm. Cách sửa chỉ một dòng: đặt{' '}
              <code>set -o pipefail</code> (thường viết <code>set -euo pipefail</code>) ở đầu mọi script.
            </p>
            <p>
              Khi đó <code>$?</code> là mã khác 0 của lệnh <b>bên phải nhất</b> bị lỗi, ở đây là 2. Thử chọn <b>Cách viết: đúng</b> ở Inputs.
            </p>
          </>
        ),
        code: 'jobs.sh:8-9',
        log: log.warn('report.txt: chỉ có dữ liệu access.log'),
      },
      () => {
        s.boxes.report.active = true;
        s.boxes.report.tone = 'danger';
        s.boxes.report.sub = 'thiếu access.log.1';
        s.right = {
          title: 'Không pipefail vs có pipefail',
          head: ['', '$?', 'cron/CI thấy'],
          rows: [
            ['mặc định', '0 (của uniq)', 'thành công'],
            ['set -o pipefail', '2 (của grep)', 'thất bại → báo động'],
          ],
          hl: [0],
          tone: 'danger',
        };
      },
    );
  } else {
    r.step(
      {
        title: 'pipefail: $? = 2, lỗi không bị nuốt',
        note: (
          <>
            <p>
              Với <code>set -o pipefail</code>, <code>$?</code> của dây chuyền là exit code khác 0 của lệnh <b>bên phải nhất</b> bị lỗi: grep
              trả 2 nên <code>$?</code> = <b>2</b>. Script có <code>set -e</code> sẽ dừng ngay, cron/CI báo thất bại.
            </p>
            <p>
              Dữ liệu vẫn chảy y như cũ, report.txt vẫn được ghi; khác biệt duy nhất là <b>bạn được biết</b> có chuyện.
            </p>
          </>
        ),
        code: 'jobs.sh:9-11',
        log: log.warn('$? = 2 → set -e dừng script, cron gửi cảnh báo'),
      },
      () => {
        s.term = [...s.term, L('$ echo "$? ${PIPESTATUS[*]}"', 'app'), L('2 2 0 0', 'ok')];
        s.right = { ...s.right!, title: 'pipefail: $? = mã ≠ 0 bên phải nhất', hl: [0] };
      },
    );
    r.step(
      {
        title: 'Biết lỗi thì sửa được tận gốc',
        note: (
          <>
            <p>
              Nhận cảnh báo, bạn thấy access.log.1 đã bị nén thành <code>.gz</code>. Sửa: <code>zgrep -h "^500 " access.log*</code> (zgrep
              đọc được cả file nén) hoặc dùng glob <code>access.log*</code> để shell tự liệt kê file đang có.
            </p>
            <p>
              Quy tắc cho mọi script chạy tự động: <code>set -euo pipefail</code> ở dòng đầu (<code>-e</code> dừng khi lỗi, <code>-u</code>{' '}
              báo lỗi khi dùng biến chưa đặt, <code>pipefail</code> không nuốt lỗi giữa ống).
            </p>
          </>
        ),
        code: 'jobs.sh:8',
        log: log.ok('zgrep -h "^500 " access.log* | sort | uniq -c'),
      },
      () => {
        s.boxes.report.active = true;
        s.boxes.report.tone = 'ok';
        s.right = {
          title: 'Không pipefail vs có pipefail',
          head: ['', '$?', 'cron/CI thấy'],
          rows: [
            ['mặc định', '0 (của uniq)', 'thành công'],
            ['set -o pipefail', '2 (của grep)', 'thất bại → báo động'],
          ],
          hl: [1],
          tone: 'ok',
        };
      },
    );
  }

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Một dòng có <code>|</code> là: <b>pipe()</b> tạo ống trong kernel, <b>fork()</b> tạo con, <b>dup2()</b> nối fd 0/1 vào đầu ống,{' '}
            <b>close()</b> các đầu thừa (để EOF đến được), <b>execve()</b> chạy chương trình. Dữ liệu chảy qua RAM của kernel, có backpressure;
            stderr không đi vào ống; <code>$?</code> mặc định chỉ phản ánh lệnh cuối.
          </p>
          <p>
            Thử đổi <b>Inputs</b>: {right ? '"Cách viết: hay gặp" để thấy lỗi bị nuốt' : '"Cách viết: đúng" để thấy pipefail'}, kịch bản
            "Chuyển hướng" (vì sao thứ tự <code>2&gt;&amp;1</code> quan trọng) và "Quyền bị từ chối".
          </p>
        </>
      ),
      code: 'mini_shell.c:2-33',
      log: log.ok('pipe → fork → dup2 → close → execve → wait'),
    },
    () => {
      s.boxes.report.active = false;
      s.left = {
        title: 'Syscall của một dây chuyền',
        head: ['syscall', 'ai gọi', 'để làm gì'],
        rows: [
          ['pipe()', 'bash', 'tạo ống, 2 fd'],
          ['fork()', 'bash', 'tạo con, chép bảng fd'],
          ['dup2() + close()', 'con', 'nối 0/1 vào ống'],
          ['execve()', 'con', 'chạy grep/sort/uniq'],
          ['wait4()', 'bash', 'lấy exit code'],
        ],
        tone: 'kernel',
      };
    },
  );
}

/* ================= REDIRECT ================= */

function buildRedirect(r: R, mode: Mode) {
  const s = r.state;
  const right = mode === 'right';
  const CMD = right ? '$ ./backup.sh > backup.log 2>&1' : '$ ./backup.sh 2>&1 > backup.log';
  const ERR = 'pg_dump: error: connection to server failed: Connection refused';
  const sysAdd = (...ls: Line[]) => {
    s.sys = [...s.sys, ...ls].slice(-5);
  };
  const fdTb = (title: string, hl: number[] = []): Tb => ({
    title,
    head: ['fd', 'tên', 'trỏ tới'],
    rows: s.fds.map((f) => [String(f.fd), f.name, f.target === 'tty' ? '/dev/pts/0 (terminal)' : f.target === 'log' ? 'backup.log' : '(đóng)']),
    hl,
    tone: 'app',
  });

  s.boxes = {
    proc: { x: 16, y: 178, w: 300, h: 170, title: 'bash', sub: 'PID 5200 · shell của bạn', tone: 'app' },
    tty: { x: 560, y: 180, w: 384, h: 64, title: '/dev/pts/0', sub: 'terminal: màn hình của bạn', tone: 'muted' },
  };
  s.fds = [
    { fd: 0, name: 'stdin', target: 'tty' },
    { fd: 1, name: 'stdout', target: 'tty' },
    { fd: 2, name: 'stderr', target: 'tty' },
  ];

  r.step(
    {
      title: 'Mọi tiến trình mở sẵn 3 fd',
      note: (
        <>
          <p>
            <b>File descriptor</b> (fd) chỉ là một con số: chỉ số trong <b>bảng fd</b> của tiến trình, mỗi ô trỏ tới một thứ đang mở (file,
            terminal, ống, socket). Theo quy ước, mọi chương trình bắt đầu với 3 ô: <b>0 stdin</b> (đọc vào), <b>1 stdout</b> (kết quả),{' '}
            <b>2 stderr</b> (lỗi, thông báo).
          </p>
          <p>
            Trong terminal cả ba đều trỏ vào <code>/dev/pts/0</code>. Tự xem bằng <code>ls -l /proc/self/fd</code>: chính lệnh ls in bảng fd
            của nó.
          </p>
        </>
      ),
      log: log.os('ls -l /proc/self/fd → 0,1,2 -> /dev/pts/0'),
    },
    () => {
      s.term = [L('$ ls -l /proc/self/fd', 'app'), L('lrwx------ 1 dev dev 64 0 -> /dev/pts/0'), L('lrwx------ 1 dev dev 64 1 -> /dev/pts/0'), L('lrwx------ 1 dev dev 64 2 -> /dev/pts/0')];
      s.left = fdTb('Bảng fd của bash (PID 5200)');
      s.right = null;
    },
  );

  r.step(
    {
      title: 'Hai luồng ra: stdout cho dữ liệu, stderr cho lỗi',
      note: (
        <>
          <p>
            Script backup in tiến độ ra <b>stdout</b> (<code>echo</code>) và gọi <code>pg_dump</code>. pg_dump ghi dữ liệu dump vào file
            app.sql, còn <b>lỗi</b> thì ghi ra <b>stderr</b>, mà stderr của nó được thừa hưởng từ script.
          </p>
          <p>
            Tách hai luồng để <code>cmd &gt; file</code> vẫn hiện lỗi trên màn hình, và để ống <code>|</code> chỉ chở dữ liệu. Muốn log đầy
            đủ thì phải gom cả hai về một chỗ, và đó là lúc thứ tự chuyển hướng trở nên quan trọng.
          </p>
        </>
      ),
      code: 'jobs.sh:27-30',
      log: log.app('backup.sh: echo → fd 1, pg_dump lỗi → fd 2'),
    },
    () => {
      s.right = {
        title: 'backup.sh ghi ra đâu?',
        head: ['dòng', 'ghi vào fd'],
        rows: [
          ['echo "dumping db app..."', '1 (stdout)'],
          ['pg_dump: error: …', '2 (stderr)'],
        ],
        tone: 'muted',
      };
    },
  );

  r.step(
    {
      title: 'Lệnh cron: gom output vào backup.log',
      note: (
        <>
          <p>
            Bạn muốn job backup lúc 02:00 ghi <b>mọi thứ</b> vào backup.log để sáng ra đọc. Lệnh {right ? 'được viết' : 'thường thấy (và sai)'}{' '}
            là <code>{CMD.slice(2)}</code>.
          </p>
          <p>
            Khi chạy bằng cron không có terminal: những gì còn đi ra stdout/stderr gốc sẽ bị cron gom lại gửi email cho MAILTO, thường là
            không ai đọc. Ở đây ta chạy thử trong terminal để thấy rõ.
          </p>
        </>
      ),
      code: right ? 'jobs.sh:14' : 'jobs.sh:15',
      log: log.app(CMD),
    },
    () => {
      s.term = [L(CMD, 'app')];
      s.right = null;
    },
  );

  const ops = right
    ? [
        ['1', '> backup.log', 'open() = 3; dup2(3, 1)'],
        ['2', '2>&1', 'dup2(1, 2)'],
      ]
    : [
        ['1', '2>&1', 'dup2(1, 2)'],
        ['2', '> backup.log', 'open() = 3; dup2(3, 1)'],
      ];
  r.step(
    {
      title: 'Chuyển hướng được xử lý từ TRÁI sang PHẢI',
      note: (
        <>
          <p>
            Bash thực hiện các chuyển hướng <b>lần lượt từ trái sang phải</b>, mỗi cái là một syscall. <code>&gt; file</code> nghĩa là "mở
            file, đặt vào fd 1". <code>2&gt;&amp;1</code> nghĩa là <code>dup2(1, 2)</code>: "cho fd 2 trỏ tới <b>nơi fd 1 đang trỏ lúc
            này</b>".
          </p>
          <p>
            Chữ quan trọng là <b>lúc này</b>. <code>2&gt;&amp;1</code> là phép <i>chép</i> một lần, không phải "nối fd 2 vào fd 1 mãi mãi".
            Dấu <code>&amp;</code> báo rằng 1 là số fd chứ không phải file tên "1".
          </p>
        </>
      ),
      code: right ? 'jobs.sh:14' : 'jobs.sh:15',
      log: log.app(`thứ tự: ${ops.map((o) => o[1]).join(' → ')}`),
    },
    () => {
      s.right = { title: 'Thứ tự bash sẽ làm', head: ['#', 'chuyển hướng', 'syscall'], rows: ops, tone: 'kernel' };
    },
  );

  r.step(
    {
      title: 'fork(): con chép bảng fd của bash',
      note: (
        <p>
          Bash fork ra con PID 5201. Chuyển hướng được làm <b>trong con</b>, sau fork và trước exec, nên bảng fd của bash (shell của bạn)
          không bị ảnh hưởng. Lúc này cả 3 fd của con vẫn trỏ vào terminal.
        </p>
      ),
      code: 'mini_shell.c:35',
      log: log.os('clone(…) = 5201'),
    },
    () => {
      s.boxes.proc = { ...s.boxes.proc, title: 'bash (con)', sub: 'PID 5201 · trước exec', active: true };
      s.boxes.log = { x: 560, y: 262, w: 384, h: 92, title: 'backup.log', sub: 'nội dung cũ của đêm trước', tone: 'hw', dashed: true };
      sysAdd(L('clone(…) = 5201'));
      s.left = fdTb('Bảng fd của con (PID 5201)');
    },
  );

  const openStep = (first: boolean) =>
    r.step(
      {
        title: first ? '> backup.log: open() rồi dup2(3, 1)' : 'Rồi > backup.log: chỉ fd 1 đổi',
        note: first ? (
          <>
            <p>
              Bash mở file: <code>openat("backup.log", O_WRONLY|O_CREAT|O_TRUNC, 0666)</code> được fd 3, rồi <code>dup2(3, 1)</code> và{' '}
              <code>close(3)</code>. Giờ fd 1 trỏ vào backup.log.
            </p>
            <p>
              Cờ <b>O_TRUNC</b> xoá sạch nội dung file <b>ngay lúc mở</b>, trước khi chương trình chạy. Vì vậy <code>sort data.txt &gt;
              data.txt</code> cho ra file rỗng: shell đã xoá data.txt trước khi sort kịp đọc.
            </p>
          </>
        ) : (
          <>
            <p>
              Bây giờ mới mở backup.log và <code>dup2(3, 1)</code>: fd 1 chuyển sang file. Nhưng fd 2 đã được chép từ fd 1 ở bước trước, lúc
              fd 1 còn là terminal, nên <b>fd 2 vẫn là terminal</b>.
            </p>
            <p>
              Hai ô trong bảng fd độc lập với nhau: đổi fd 1 không kéo fd 2 theo. Đây là lỗi kinh điển của <code>2&gt;&amp;1 &gt; file</code>.
            </p>
          </>
        ),
        code: 'mini_shell.c:36-37',
        log: [log.os('openat("backup.log", O_WRONLY|O_CREAT|O_TRUNC) = 3'), log.os('dup2(3, 1) = 1; close(3)')],
      },
      () => {
        s.fds[1] = { ...s.fds[1], target: 'log', hl: true };
        s.fds[2] = { ...s.fds[2], hl: false };
        s.boxes.log = { x: 560, y: 262, w: 384, h: 92, title: 'backup.log', sub: '0 byte (O_TRUNC)', tone: 'hw', active: true };
        sysAdd(L('openat("backup.log", O_WRONLY|', 'kernel'), L('       O_CREAT|O_TRUNC, 0666) = 3', 'kernel'), L('dup2(3, 1) = 1 · close(3)', 'kernel'));
        s.left = fdTb('Bảng fd của con (PID 5201)', [1]);
        s.right = { title: 'Thứ tự bash sẽ làm', head: ['#', 'chuyển hướng', 'syscall'], rows: ops, hl: [first ? 0 : 1], tone: 'kernel' };
      },
    );
  const dupStep = (first: boolean) =>
    r.step(
      {
        title: first ? '2>&1 trước: fd 2 chép terminal' : '2>&1: fd 2 chép nơi fd 1 đang trỏ = backup.log',
        note: first ? (
          <p>
            <code>dup2(1, 2)</code> chạy khi fd 1 <b>vẫn là terminal</b>. fd 2 chép đúng chỗ đó: terminal. Hình không đổi gì, và đó chính là
            vấn đề: phép chép này vô dụng, nhưng người viết lệnh tưởng rằng "fd 2 đã gắn vào fd 1".
          </p>
        ) : (
          <p>
            <code>dup2(1, 2)</code>: fd 1 lúc này là backup.log, nên fd 2 cũng trỏ vào <b>cùng một file đang mở</b> (cùng vị trí ghi). Từ
            giờ stdout và stderr đều vào backup.log, xen kẽ theo đúng thứ tự xảy ra.
          </p>
        ),
        code: 'mini_shell.c:38',
        log: log.os('dup2(1, 2) = 2'),
      },
      () => {
        s.fds[1] = { ...s.fds[1], hl: false };
        s.fds[2] = { ...s.fds[2], target: s.fds[1].target, hl: true };
        if (s.boxes.log) s.boxes.log.active = false;
        sysAdd(L('dup2(1, 2) = 2', 'kernel'));
        s.left = fdTb('Bảng fd của con (PID 5201)', [2]);
        s.right = { title: 'Thứ tự bash sẽ làm', head: ['#', 'chuyển hướng', 'syscall'], rows: ops, hl: [first ? 0 : 1], tone: 'kernel' };
      },
    );
  if (right) {
    openStep(true);
    dupStep(false);
  } else {
    dupStep(true);
    openStep(false);
  }

  r.step(
    {
      title: 'execve(./backup.sh): bảng fd đi theo',
      note: (
        <p>
          Con exec script. Như mọi lần exec, code đổi nhưng bảng fd giữ nguyên, nên backup.sh và mọi lệnh nó gọi (echo, pg_dump) đều thừa
          hưởng fd 1 = backup.log và fd 2 = {right ? 'backup.log' : 'terminal'}.
        </p>
      ),
      code: 'mini_shell.c:40',
      log: log.os('execve("./backup.sh") = 0'),
    },
    () => {
      s.fds = s.fds.map((f) => ({ ...f, hl: false }));
      s.boxes.proc = { ...s.boxes.proc, title: 'backup.sh', sub: 'PID 5201 · bash chạy script', active: true };
      sysAdd(L('execve("./backup.sh", …) = 0'));
      s.left = fdTb('Bảng fd của backup.sh (PID 5201)');
      s.right = null;
    },
  );

  r.step(
    {
      title: 'echo in tiến độ ra stdout → backup.log',
      note: <p>Dòng "dumping db app..." đi ra fd 1 và vào backup.log. Phần này đúng trong cả hai cách viết.</p>,
      code: 'jobs.sh:29',
      log: log.app('write(1, "dumping db app...\\n", 18) = 18'),
    },
    () => {
      s.boxes.proc.active = false;
      s.fds[1].hl = true;
      s.packets.out = { key: 'out', x: 440, y: 286, text: 'dumping db app...', tone: 'app', visible: true };
      s.boxes.log = { ...s.boxes.log, sub: '18 byte', lines: [L('dumping db app...')] };
      sysAdd(L('write(1, "dumping db app...\\n", 18)'));
    },
  );

  r.step(
    {
      title: right ? 'pg_dump lỗi → stderr → cũng vào backup.log' : 'pg_dump lỗi → stderr → ra terminal, không vào log',
      note: right ? (
        <p>
          DB không kết nối được, pg_dump ghi lỗi ra fd 2. fd 2 trỏ vào backup.log nên dòng lỗi nằm ngay dưới dòng tiến độ, đúng thứ tự thời
          gian. Sáng mai mở log là thấy.
        </p>
      ) : (
        <>
          <p>
            pg_dump ghi lỗi ra fd 2, mà fd 2 vẫn là terminal (hoặc ống tới email của cron). Dòng lỗi <b>không có trong backup.log</b>.
          </p>
          <p>Trong terminal bạn còn thấy, nhưng khi chạy bằng cron lúc 2 giờ sáng thì nó biến mất vào hộp thư không ai mở.</p>
        </>
      ),
      code: 'jobs.sh:30',
      log: log.warn(`write(2, "${ERR.slice(0, 40)}…")`),
    },
    () => {
      s.fds[1].hl = false;
      s.fds[2].hl = true;
      s.packets.out.visible = false;
      if (right) {
        s.packets.err = { key: 'err', x: 440, y: 318, text: 'pg_dump: error…', tone: 'danger', visible: true };
        s.boxes.log = { ...s.boxes.log, sub: '108 byte', lines: [L('dumping db app...'), L('pg_dump: error: connection … refused', 'danger')] };
      } else {
        s.packets.err = { key: 'err', x: 440, y: 262, text: 'pg_dump: error…', tone: 'danger', visible: true };
        s.term = [...s.term, L(ERR, 'danger')];
        s.boxes.tty = { ...s.boxes.tty, tone: 'danger', active: true };
      }
      sysAdd(L('write(2, "pg_dump: error: …", 90)', 'danger'));
    },
  );

  r.step(
    {
      title: 'Script thoát với mã 1',
      note: (
        <p>
          Script có <code>set -e</code> nên dừng ngay khi pg_dump thất bại, exit code 1. Cron không làm gì với exit code ngoài việc gửi mail
          output (nếu có). Muốn bị báo động khi backup hỏng, phải có giám sát riêng: kiểm tra exit code, kích thước file dump, hoặc gửi
          heartbeat sau khi xong.
        </p>
      ),
      code: 'jobs.sh:28',
      log: log.warn('backup.sh: exit 1'),
    },
    () => {
      s.fds[2].hl = false;
      s.packets.err.visible = false;
      s.boxes.tty.active = false;
      s.boxes.proc = { ...s.boxes.proc, sub: 'đã thoát · exit 1', dim: true };
      sysAdd(L('exit_group(1)', 'danger'));
      s.term = [...s.term, L('$ echo $?', 'app'), L('1', 'danger')];
    },
  );

  r.step(
    {
      title: right ? 'Sáng hôm sau: log nói thật' : 'Sáng hôm sau: log "sạch", backup hỏng',
      note: right ? (
        <p>
          <code>cat backup.log</code> có đủ hai dòng: tiến độ và lỗi. Bạn biết ngay backup đêm qua thất bại và vì sao (DB từ chối kết nối).
          Đó là toàn bộ giá trị của một dòng <code>2&gt;&amp;1</code> đặt đúng chỗ.
        </p>
      ) : (
        <>
          <p>
            <code>cat backup.log</code> chỉ có "dumping db app...". Nhìn như mọi thứ ổn, trong khi app.sql rỗng. Kiểu lỗi này có thể kéo dài
            hàng tuần, tới hôm cần restore mới phát hiện không có bản backup nào dùng được.
          </p>
          <p>
            Sửa: đổi thứ tự thành <code>&gt; backup.log 2&gt;&amp;1</code>. Thử chọn <b>Cách viết: đúng</b> ở Inputs.
          </p>
        </>
      ),
      code: right ? 'jobs.sh:14' : 'jobs.sh:15',
      log: right ? log.ok('backup.log có dòng lỗi → biết để sửa') : log.warn('backup.log không có lỗi; app.sql = 0 byte'),
    },
    () => {
      s.term = [L('$ cat backup.log', 'app'), L('dumping db app...'), ...(right ? [L(ERR, 'danger')] : [L('$ ls -l /var/backups/app.sql', 'app'), L('-rw-r--r-- 1 app app 0 … app.sql', 'danger')])];
      s.boxes.log = { ...s.boxes.log, active: true, tone: right ? 'ok' : 'danger' };
    },
  );

  r.step(
    {
      title: '> ghi đè, >> nối thêm',
      note: (
        <>
          <p>
            <code>&gt;</code> mở với <b>O_TRUNC</b>: mỗi đêm xoá log của đêm trước. <code>&gt;&gt;</code> mở với <b>O_APPEND</b>: kernel luôn
            ghi vào cuối file, kể cả khi nhiều tiến trình cùng ghi, nên các dòng không đè lên nhau. Dùng <code>&gt;&gt;</code> thì nhớ xoay
            vòng log (logrotate) kẻo đầy đĩa.
          </p>
        </>
      ),
      code: 'jobs.sh:16',
      log: log.os('>  = O_WRONLY|O_CREAT|O_TRUNC · >> = O_WRONLY|O_CREAT|O_APPEND'),
    },
    () => {
      s.boxes.log = { ...s.boxes.log, active: false };
      s.right = {
        title: 'Mở file thế nào?',
        head: ['viết', 'cờ open()', 'kết quả'],
        rows: [
          ['> f', 'O_TRUNC', 'xoá nội dung cũ'],
          ['>> f', 'O_APPEND', 'ghi nối vào cuối'],
          ['< f', 'O_RDONLY → fd 0', 'đọc từ file'],
        ],
        tone: 'kernel',
      };
    },
  );

  r.step(
    {
      title: 'Bẫy O_TRUNC: sort names.txt > names.txt',
      note: (
        <>
          <p>
            Muốn sắp xếp file "tại chỗ", nhiều người viết <code>sort names.txt &gt; names.txt</code> và nhận về <b>file rỗng</b>. Nhớ thứ tự:
            shell mở <code>names.txt</code> với O_TRUNC (xoá sạch) trong tiến trình con <b>trước</b> khi exec sort. Lúc sort mở file để đọc,
            file đã 0 byte.
          </p>
          <p>
            Cách đúng: ghi ra file tạm rồi <code>mv</code> (mv thay file nguyên tử), hoặc dùng tuỳ chọn của chính lệnh:{' '}
            <code>sort -o names.txt names.txt</code>, <code>sed -i</code>.
          </p>
        </>
      ),
      log: log.warn('openat("names.txt", O_TRUNC) chạy trước khi sort đọc → 0 byte'),
    },
    () => {
      s.term = [L('$ wc -l names.txt', 'app'), L('3 names.txt'), L('$ sort names.txt > names.txt', 'app'), L('$ wc -l names.txt', 'app'), L('0 names.txt', 'danger')];
      s.sys = [L('shell: openat("names.txt", O_WRONLY|', 'danger'), L('       O_TRUNC) = 3 → dup2(3, 1)', 'danger'), L('execve("sort", ["sort","names.txt"])'), L('sort: openat("names.txt") = 3'), L('sort: read(3, …) = 0   (đã rỗng)', 'danger')];
    },
  );

  r.step(
    {
      title: 'Các cách viết hay dùng',
      note: (
        <>
          <p>
            <code>&amp;&gt; f</code> là cách viết tắt của bash cho <code>&gt; f 2&gt;&amp;1</code>. <code>2&gt; err.log</code> tách riêng
            lỗi. <code>2&gt;/dev/null</code> vứt lỗi đi: tiện khi gõ tay, nguy hiểm trong script vì che mất lý do thất bại.
          </p>
          <p>
            Với ống, <code>cmd 2&gt;&amp;1 | grep x</code> hoạt động đúng vì bash nối ống vào fd 1 <b>trước</b> khi xử lý các chuyển hướng
            của lệnh, nên lúc <code>2&gt;&amp;1</code> chạy, fd 1 đã là ống.
          </p>
        </>
      ),
      log: log.os('&> f  ≡  > f 2>&1'),
    },
    () => {
      s.left = {
        title: 'Cách viết',
        head: ['viết', 'fd 1', 'fd 2'],
        rows: [
          ['> f 2>&1  (hoặc &> f)', 'f', 'f'],
          ['2>&1 > f', 'f', 'terminal'],
          ['> out.log 2> err.log', 'out.log', 'err.log'],
          ['2>&1 | grep x', 'ống', 'ống'],
        ],
        hl: [right ? 0 : 1],
        tone: 'app',
      };
      s.right = null;
    },
  );

  r.step(
    {
      title: 'Trong container và systemd: stdout/stderr chính là log',
      note: (
        <>
          <p>
            App chạy trong Docker không nên tự ghi file log: cứ ghi ra stdout/stderr, Docker giữ hai fd đó và <code>docker logs</code> đọc
            được cả hai (bài <a href="#/lesson/docker-container">Container</a>). systemd cũng vậy: output của service vào journald, xem bằng{' '}
            <code>journalctl -u worker</code>, stderr được đánh dấu riêng.
          </p>
          <p>Hiểu fd giúp bạn trả lời "log của tôi đi đâu" ở bất kỳ môi trường nào: hỏi xem fd 1 và fd 2 của tiến trình đang trỏ vào đâu.</p>
        </>
      ),
      log: log.os('ls -l /proc/<pid>/fd/1 /proc/<pid>/fd/2'),
    },
    () => {
      s.left = {
        title: 'fd 1 và 2 trỏ vào đâu?',
        head: ['môi trường', 'fd 1, 2 →', 'xem bằng'],
        rows: [
          ['terminal', '/dev/pts/N', 'màn hình'],
          ['cron', 'ống tới cron', 'mail MAILTO'],
          ['systemd', 'socket journald', 'journalctl -u'],
          ['Docker', 'ống tới runtime', 'docker logs'],
        ],
        tone: 'kernel',
      };
    },
  );

  r.step(
    {
      title: 'Tự kiểm chứng: /proc/<pid>/fd và strace',
      note: (
        <>
          <p>
            Không cần đoán: với tiến trình đang chạy, <code>ls -l /proc/5201/fd</code> cho thấy từng fd trỏ vào đâu. Muốn xem bash làm gì, chạy{' '}
            <code>strace -f -e trace=openat,dup2 bash -c '…'</code>: thứ tự các dòng openat/dup2 chính là thứ tự chuyển hướng.
          </p>
          <p>{right ? 'Với cách viết đúng, fd 1 và fd 2 cùng trỏ vào backup.log.' : 'Với cách viết sai, fd 2 vẫn trỏ vào /dev/pts/0.'}</p>
        </>
      ),
      log: log.os('strace -f -e trace=openat,dup2 bash -c "…"'),
    },
    () => {
      s.term = [
        L('$ ls -l /proc/5201/fd', 'app'),
        L('0 -> /dev/pts/0'),
        L('1 -> /var/backups/backup.log', 'ok'),
        L(right ? '2 -> /var/backups/backup.log' : '2 -> /dev/pts/0', right ? 'ok' : 'danger'),
      ];
      s.sys = right
        ? [L('openat("backup.log", …) = 3'), L('dup2(3, 1) = 1'), L('close(3)'), L('dup2(1, 2) = 2'), L('execve("./backup.sh", …)')]
        : [L('dup2(1, 2) = 2'), L('openat("backup.log", …) = 3'), L('dup2(3, 1) = 1'), L('close(3)'), L('execve("./backup.sh", …)')];
      s.left = fdTb('Bảng fd của backup.sh (PID 5201)', [2]);
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            fd là chỉ số trong bảng của tiến trình; chuyển hướng là shell sửa bảng đó bằng <code>open</code> + <code>dup2</code> trong tiến
            trình con, <b>từ trái sang phải</b>, trước khi exec. <code>2&gt;&amp;1</code> chép nơi fd 1 đang trỏ <i>lúc đó</i>, nên phải đặt
            sau <code>&gt; file</code>.
          </p>
          <p>
            Thử đổi <b>Inputs</b>: {right ? '"Cách viết: hay gặp"' : '"Cách viết: đúng"'} để so sánh, hoặc kịch bản "Pipe" và "Quyền bị từ
            chối".
          </p>
        </>
      ),
      code: 'mini_shell.c:35-40',
      log: log.ok(right ? '> backup.log 2>&1 ✓' : 'đổi thành > backup.log 2>&1'),
    },
    () => {
      s.right = { title: 'Thứ tự bash đã làm', head: ['#', 'chuyển hướng', 'syscall'], rows: ops, tone: right ? 'ok' : 'danger' };
    },
  );
}

/* ================= PERM ================= */

interface PathNode {
  key: string;
  name: string;
  mode: string;
  own: string;
}

function buildPerm(r: R, mode: Mode) {
  const s = r.state;
  const right = mode === 'right';
  const sysAdd = (...ls: Line[]) => {
    s.sys = [...s.sys, ...ls].slice(-5);
  };
  const nodes: PathNode[] = [
    { key: 'n0', name: '/', mode: 'drwxr-xr-x', own: 'root root' },
    { key: 'n1', name: '/srv', mode: 'drwxr-xr-x', own: 'root root' },
    { key: 'n2', name: '/srv/app', mode: 'drwxr-x---', own: 'app app' },
    { key: 'n3', name: 'config.env', mode: '-rw-r-----', own: 'app app' },
  ];
  const nx = (k: number) => 256 + k * 172;
  const nodeBox = (k: number, verdict?: Line, tone: Tone = 'muted', active = false, modeStr?: string): Bx => ({
    x: nx(k),
    y: 186,
    w: 160,
    h: 120,
    title: nodes[k].name,
    sub: k === 3 ? 'file' : 'thư mục',
    tone,
    active,
    lines: [L(modeStr ?? nodes[k].mode, 'kernel'), L(nodes[k].own), ...(verdict ? [verdict] : [])],
  });
  let groups = '33(www-data)';
  const procBox = (active = false, sub = 'PID 812 · systemd'): Bx => ({
    x: 16,
    y: 178,
    w: 224,
    h: 170,
    title: 'worker',
    sub,
    tone: 'app',
    active,
    lines: [L('user:   www-data'), L('uid=33  gid=33'), L(`groups: ${groups}`), L('cmd: /srv/app/worker')],
  });
  const checkTb = (what: string, mode3: [string, string, string], match: [string, string, string], hl: number, need: string, ok: boolean): Tb => ({
    title: `Kernel kiểm tra ${what} (cần ${need})`,
    head: ['lớp', 'khớp?', 'bit', 'kết quả'],
    rows: [
      ['owner', match[0], mode3[0], hl === 0 ? (ok ? '✓ dùng lớp này' : '✗ EACCES') : ''],
      ['group', match[1], mode3[1], hl === 1 ? (ok ? '✓ dùng lớp này' : '✗ EACCES') : ''],
      ['other', match[2], mode3[2], hl === 2 ? (ok ? '✓ dùng lớp này' : '✗ EACCES') : ''],
    ],
    hl: [hl],
    tone: ok ? 'ok' : 'danger',
  });
  const wireAll = () => {
    for (let k = 0; k < 3; k++) s.wires[`n${k}`] = { from: [nx(k) + 160, 246], to: [nx(k + 1), 246], tone: 'muted' };
    s.wires.proc = { from: [240, 246], to: [256, 246], tone: 'app' };
  };

  s.boxes = { proc: procBox() };
  nodes.forEach((_, k) => (s.boxes[nodes[k].key] = nodeBox(k)));
  wireAll();

  r.step(
    {
      title: 'Service không đọc được file cấu hình',
      note: (
        <>
          <p>
            Bạn deploy service <code>worker</code>. Nó khởi động rồi chết ngay: <code>open /srv/app/config.env: permission denied</code>. Chạy
            tay bằng tài khoản của bạn thì lại chạy ngon. Chuyện "máy tôi chạy được" quen thuộc.
          </p>
          <p>
            Kernel trả lỗi <b>EACCES</b> (errno 13) khi tiến trình không đủ quyền. Để hiểu vì sao, cần biết hai thứ: file thuộc về ai, và tiến
            trình đang chạy dưới danh nghĩa ai.
          </p>
        </>
      ),
      code: 'mini_shell.c:42-44',
      log: log.warn('worker[812]: open /srv/app/config.env: permission denied'),
    },
    () => {
      s.term = [L('$ systemctl status worker', 'app'), L('● worker.service - Active: failed (exit-code)', 'danger'), L('worker[812]: open /srv/app/config.env:'), L('  permission denied', 'danger')];
      s.sys = [L('openat(AT_FDCWD, "/srv/app/config.env",'), L('       O_RDONLY) = -1 EACCES', 'danger')];
    },
  );

  r.step(
    {
      title: 'ls -l: 10 ký tự quyền',
      note: (
        <>
          <p>
            <code>-rw-r-----</code> đọc thành 4 phần: ký tự đầu là loại (<code>-</code> file, <code>d</code> thư mục), rồi 3 nhóm{' '}
            <code>rwx</code> cho <b>owner</b> (chủ file), <b>group</b> (nhóm của file), <b>other</b> (mọi người còn lại). Hai cột sau là
            owner <code>app</code> và group <code>app</code>.
          </p>
          <p>
            Mỗi nhóm 3 bit là một chữ số bát phân: r = 4, w = 2, x = 1. <code>rw-</code> = 6, <code>r--</code> = 4, <code>---</code> = 0, nên
            quyền này là <b>640</b>, chính là số bạn gõ trong <code>chmod 640</code> (bài <a href="#/lesson/binary-numbers">Số nhị phân</a>).
          </p>
        </>
      ),
      code: 'jobs.sh:19',
      log: log.app('ls -ld /srv/app /srv/app/config.env'),
    },
    () => {
      s.term = [L('$ ls -ld /srv/app /srv/app/config.env', 'app'), L('drwxr-x--- 2 app app 4096 Nov 30 /srv/app'), L('-rw-r----- 1 app app  220 Nov 30 /srv/app/config.env')];
      s.boxes.n2.active = true;
      s.boxes.n3.active = true;
      s.right = {
        title: '-rw-r----- = 640',
        head: ['phần', 'bit', 'bát phân', 'nghĩa'],
        rows: [
          ['loại', '-', '', 'file thường'],
          ['owner (app)', 'rw-', '6', 'đọc, ghi'],
          ['group (app)', 'r--', '4', 'chỉ đọc'],
          ['other', '---', '0', 'không gì cả'],
        ],
        tone: 'kernel',
      };
    },
  );

  r.step(
    {
      title: 'stat: quyền là vài con số trong inode',
      note: (
        <>
          <p>
            Tên file không chứa quyền. Quyền, uid và gid của chủ nằm trong <b>inode</b> của file (bài{' '}
            <a href="#/lesson/file-system">File system</a>): 12 bit chế độ (9 bit rwx + setuid, setgid, sticky), uid 1001, gid 1001.{' '}
            <code>ls -l</code> chỉ dịch các số đó ra chữ, tra tên user trong <code>/etc/passwd</code> và tên nhóm trong{' '}
            <code>/etc/group</code>.
          </p>
          <p>
            Vì vậy kernel so <b>số</b>, không so tên. Copy file sang máy khác (hoặc mount vào container) mà uid 1001 ở đó là người khác, thì
            "người khác" ấy thành chủ file.
          </p>
        </>
      ),
      code: 'jobs.sh:19',
      log: log.os('stat: Access (0640/-rw-r-----) Uid (1001/app) Gid (1001/app)'),
    },
    () => {
      s.term = [L('$ stat -c "%a %A %u/%U %g/%G %n" /srv/app/config.env', 'app'), L('640 -rw-r----- 1001/app 1001/app /srv/app/config.env'), L('$ getent passwd app www-data', 'app'), L('app:x:1001:1001::/srv/app:/usr/sbin/nologin'), L('www-data:x:33:33:www-data:/var/www:/usr/sbin/nologin')];
      s.sys = [L('statx(".../config.env") = 0'), L('  st_mode = 0100640', 'kernel'), L('  st_uid = 1001, st_gid = 1001', 'kernel')];
    },
  );

  r.step(
    {
      title: 'Tiến trình chạy dưới danh nghĩa ai?',
      note: (
        <>
          <p>
            Kernel không quan tâm ai gõ lệnh deploy. Nó so quyền với <b>thông tin danh tính của tiến trình</b>: uid, gid và danh sách nhóm
            phụ. Unit systemd đặt <code>User=www-data</code>, nên worker chạy với uid 33, chỉ thuộc nhóm 33.
          </p>
          <p>
            Bạn chạy tay bằng user <code>app</code> (chủ file) nên đọc được: đó là vì sao "máy tôi chạy". Luôn thử bằng <b>đúng user của
            service</b>: <code>sudo -u www-data …</code>.
          </p>
        </>
      ),
      log: log.app('ps -o user,uid,gid,cmd -C worker'),
    },
    () => {
      s.boxes.n2.active = false;
      s.boxes.n3.active = false;
      s.boxes.proc = procBox(true);
      s.term = [L('$ ps -o user,uid,gid,cmd -C worker', 'app'), L('USER       UID   GID CMD'), L('www-data    33    33 /srv/app/worker'), L('$ id www-data', 'app'), L('uid=33(www-data) gid=33(www-data) groups=33(www-data)')];
      s.right = {
        title: 'So danh tính',
        head: ['', 'uid', 'nhóm'],
        rows: [
          ['tiến trình worker', '33 (www-data)', '33'],
          ['chủ config.env', '1001 (app)', '1001 (app)'],
        ],
        tone: 'app',
      };
    },
  );

  r.step(
    {
      title: 'Với thư mục, r w x nghĩa khác',
      note: (
        <>
          <p>
            Thư mục là một danh sách "tên → file". <b>r</b> cho phép đọc danh sách tên (<code>ls</code>). <b>w</b> cho phép thêm, xoá, đổi tên
            mục trong đó. <b>x</b> cho phép <b>đi qua</b>: dùng tên để tới file bên trong.
          </p>
          <p>
            Hệ quả hay bị bỏ qua: mở <code>/srv/app/config.env</code> cần quyền <b>x trên mọi thư mục</b> trên đường đi, không chỉ quyền r
            trên file. Và xoá một file cần quyền w trên <b>thư mục</b>, không cần quyền gì trên chính file đó.
          </p>
        </>
      ),
      log: log.os('dir: r = liệt kê · w = tạo/xoá/đổi tên · x = đi qua'),
    },
    () => {
      s.boxes.proc.active = false;
      s.right = {
        title: 'Ý nghĩa của bit',
        head: ['bit', 'trên file', 'trên thư mục'],
        rows: [
          ['r', 'đọc nội dung', 'liệt kê tên (ls)'],
          ['w', 'sửa nội dung', 'tạo / xoá / đổi tên'],
          ['x', 'chạy như chương trình', 'đi qua, mở theo tên'],
        ],
        tone: 'kernel',
      };
    },
  );

  r.step(
    {
      title: 'open(): kernel đi qua "/" và "/srv"',
      note: (
        <>
          <p>
            <code>openat("/srv/app/config.env")</code>: kernel đi từng thành phần của đường dẫn. "/" là <code>drwxr-xr-x root root</code>:
            www-data không phải root, không thuộc nhóm root, nên rơi vào lớp <b>other</b> = <code>r-x</code>, có x, đi tiếp.
          </p>
          <p>"/srv" giống hệt: other có x. Hai bước đầu qua được.</p>
        </>
      ),
      log: log.os('path walk: "/" other r-x ✓ · "srv" other r-x ✓'),
    },
    () => {
      s.boxes.proc.active = true;
      s.boxes.n0 = nodeBox(0, L('x ✓ (other)', 'ok'), 'ok', false);
      s.boxes.n1 = nodeBox(1, L('x ✓ (other)', 'ok'), 'ok', true);
      s.wires.proc.active = true;
      s.wires.n0.active = true;
      sysAdd(L('walk "/"    other r-x → x ✓'), L('walk "srv"  other r-x → x ✓'));
      s.left = checkTb('"/srv"', ['rwx', 'r-x', 'r-x'], ['33 ≠ 0', '33 ∉ {root}', 'còn lại'], 2, 'x', true);
      s.right = null;
    },
  );

  r.step(
    {
      title: '"/srv/app": drwxr-x--- app app → EACCES',
      note: (
        <>
          <p>
            Kernel xét lần lượt: uid 33 có phải owner (1001)? Không. Tiến trình có thuộc group <code>app</code> (1001)? Nhóm của nó chỉ có{' '}
            {'{33}'}: không. Vậy dùng lớp <b>other</b> = <code>---</code>: không có x.
          </p>
          <p>
            Kernel dừng ngay tại đây, trả <b>EACCES</b>. Nó thậm chí chưa nhìn tới quyền của config.env. Tiến trình bị chặn ở <b>thư mục</b>,
            không phải ở file.
          </p>
        </>
      ),
      log: log.warn('walk "app": owner ✗ group ✗ other --- → EACCES'),
    },
    () => {
      s.boxes.n1.active = false;
      s.wires.proc.active = false;
      s.wires.n0.active = false;
      s.boxes.n2 = nodeBox(2, L('x ✗ EACCES', 'danger'), 'danger', true);
      s.wires.n1 = { ...s.wires.n1, tone: 'danger', active: true };
      sysAdd(L('walk "app"  owner? 33≠1001 group? 1001∉{33}'), L('           other --- → EACCES', 'danger'));
      s.left = checkTb('"/srv/app"', ['rwx', 'r-x', '---'], ['33 ≠ 1001', '1001 ∉ {33}', 'còn lại'], 2, 'x', false);
    },
  );

  r.step(
    {
      title: 'Kết quả: errno 13, "Permission denied"',
      note: (
        <>
          <p>
            <code>openat()</code> trả về -1 với errno = <b>EACCES</b> (13). Thư viện chuẩn của mọi ngôn ngữ dịch nó thành "permission denied":
            Go <code>os.ErrPermission</code>, Java <code>AccessDeniedException</code>, Node <code>EACCES</code>, Python{' '}
            <code>PermissionError</code>.
          </p>
          <p>
            Phân biệt với <b>EPERM</b> (1, "Operation not permitted"): EPERM thường là thao tác cần đặc quyền (vd <code>chown</code> file
            sang người khác, <code>kill</code> tiến trình của user khác), còn EACCES là bị bit quyền chặn.
          </p>
        </>
      ),
      code: 'mini_shell.c:43-44',
      log: log.warn('openat(…) = -1 EACCES (Permission denied)'),
    },
    () => {
      s.boxes.proc.active = false;
      s.boxes.proc.sub = 'thoát · permission denied';
      s.boxes.proc.tone = 'danger';
      sysAdd(L('openat(…config.env, O_RDONLY)'), L('  = -1 EACCES (Permission denied)', 'danger'));
    },
  );

  r.step(
    {
      title: 'Tái hiện bằng đúng user của service',
      note: (
        <p>
          <code>sudo -u www-data cat /srv/app/config.env</code> chạy cat với uid 33, giống hệt worker. Lỗi xuất hiện lại: giờ bạn có cách
          kiểm tra nhanh mà không phải deploy đi deploy lại.
        </p>
      ),
      code: 'jobs.sh:20',
      log: log.warn('cat: /srv/app/config.env: Permission denied'),
    },
    () => {
      s.term = [L('$ sudo -u www-data cat /srv/app/config.env', 'app'), L('cat: /srv/app/config.env: Permission denied', 'danger')];
    },
  );

  r.step(
    {
      title: 'namei -l: chỉ ra chỗ bị chặn',
      note: (
        <p>
          <code>namei -l</code> in quyền của từng thành phần trên đường dẫn, đúng thứ tự kernel đi qua. Nhìn là thấy <code>/srv/app</code>{' '}
          có <code>---</code> cho other. Rất nhiều người chỉ <code>chmod</code> file mà quên thư mục cha, rồi không hiểu vì sao vẫn lỗi.
        </p>
      ),
      code: 'jobs.sh:21',
      log: log.app('namei -l /srv/app/config.env'),
    },
    () => {
      s.term = [L('$ namei -l /srv/app/config.env', 'app'), L('drwxr-xr-x root root /'), L('drwxr-xr-x root root srv'), L('drwxr-x--- app  app  app        ← www-data: ---', 'danger'), L('-rw-r----- app  app  config.env')];
    },
  );

  r.step(
    {
      title: 'Chỉ MỘT lớp được xét, và root thì bỏ qua',
      note: (
        <>
          <p>
            Thứ tự là owner → group → other, và lớp <b>đầu tiên khớp</b> quyết định, các lớp sau bị bỏ qua. Ví dụ lạ mà đúng: file{' '}
            <code>----r--r--</code> (044) thì chính owner <b>không</b> đọc được, dù "mọi người" đọc được.
          </p>
          <p>
            Riêng root (uid 0) có năng lực <code>CAP_DAC_OVERRIDE</code>: bỏ qua gần hết kiểm tra r/w/x. Đó là lý do "chạy bằng root thì hết
            lỗi", và cũng là lý do không nên làm vậy: một lỗ hổng trong app (đọc file tuỳ ý, thực thi lệnh) sẽ thành quyền trên toàn máy.
          </p>
        </>
      ),
      log: log.os('owner → group → other: lớp khớp đầu tiên quyết định'),
    },
    () => {
      s.left = {
        title: 'Thuật toán kiểm tra (rút gọn)',
        head: ['bước', 'điều kiện', 'dùng bit'],
        rows: [
          ['0', 'uid = 0 (root)', 'bỏ qua (CAP_DAC_OVERRIDE)'],
          ['1', 'uid = owner', 'owner, dừng'],
          ['2', 'gid/nhóm phụ chứa group', 'group, dừng'],
          ['3', 'còn lại', 'other'],
        ],
        hl: [3],
        tone: 'kernel',
      };
    },
  );

  if (!right) {
    r.step(
      {
        title: 'Sửa vội: chmod -R 777 /srv/app',
        note: (
          <>
            <p>
              Cách "sửa" phổ biến nhất trên StackOverflow: <code>chmod -R 777</code>. 777 = <code>rwxrwxrwx</code>: owner, group và{' '}
              <b>mọi người</b> đều đọc, ghi, chạy được. Cờ <code>-R</code> áp cho mọi file bên trong, kể cả config chứa mật khẩu DB.
            </p>
          </>
        ),
        code: 'jobs.sh:22',
        log: log.warn('chmod -R 777 /srv/app'),
      },
      () => {
        s.boxes.proc = { ...procBox(false, 'PID 813 · khởi động lại') };
        s.boxes.n2 = nodeBox(2, L('other rwx', 'danger'), 'danger', true, 'drwxrwxrwx');
        s.boxes.n3 = nodeBox(3, L('other rwx', 'danger'), 'danger', true, '-rwxrwxrwx');
        s.wires.n1 = { ...s.wires.n1, tone: 'muted', active: false };
        s.term = [L('$ sudo chmod -R 777 /srv/app', 'app'), L('$ sudo systemctl restart worker', 'app')];
        sysAdd(L('fchmodat("/srv/app", 0777)', 'danger'), L('fchmodat(".../config.env", 0777)', 'danger'));
        s.left = null;
      },
    );
    r.step(
      {
        title: 'Chạy được… qua lớp other',
        note: (
          <p>
            Lần này worker vẫn rơi vào lớp other, nhưng other giờ là <code>rwx</code>: đi qua /srv/app được, đọc config.env được.{' '}
            <code>openat()</code> trả về fd 3, service chạy. Ticket đóng. Nhưng hãy nhìn xem "other" là những ai.
          </p>
        ),
        log: log.ok('openat(…config.env) = 3'),
      },
      () => {
        s.boxes.n2 = nodeBox(2, L('x ✓ (other rwx)', 'ok'), 'danger', false, 'drwxrwxrwx');
        s.boxes.n3 = nodeBox(3, L('r ✓ (other rwx)', 'ok'), 'danger', true, '-rwxrwxrwx');
        s.boxes.proc.active = true;
        sysAdd(L('openat(…config.env, O_RDONLY) = 3', 'ok'));
        s.left = checkTb('config.env', ['rwx', 'rwx', 'rwx'], ['33 ≠ 1001', '1001 ∉ {33}', 'còn lại'], 2, 'r', true);
      },
    );
    r.step(
      {
        title: 'Nhưng giờ AI CŨNG đọc, ghi, xoá được',
        note: (
          <>
            <p>
              "Other" là <b>mọi tiến trình trên máy</b>: nginx, một service khác bị chiếm quyền, user của CI, tài khoản thực tập sinh. Ai cũng
              đọc được mật khẩu DB trong config.env, ai cũng <b>ghi</b> được vào nó (đổi DB sang máy của kẻ tấn công), và vì thư mục có{' '}
              <code>w</code> cho other, ai cũng <b>xoá và thay</b> được file chạy <code>/srv/app/worker</code>: lần restart sau, code của kẻ
              tấn công chạy dưới danh nghĩa service.
            </p>
            <p>
              Nhiều phần mềm còn từ chối chạy: OpenSSH báo <code>UNPROTECTED PRIVATE KEY FILE!</code> với khoá quá "mở", PostgreSQL không chịu
              dùng file khoá SSL mà group/other đọc được.
            </p>
          </>
        ),
        log: log.warn('sudo -u nobody cat /srv/app/config.env → DB_PASSWORD=…'),
      },
      () => {
        s.boxes.proc.active = false;
        s.term = [L('$ sudo -u nobody cat /srv/app/config.env', 'app'), L('DB_PASSWORD=s3cr3t-prod', 'danger'), L('$ sudo -u nobody mv /tmp/evil /srv/app/worker', 'app'), L('$ # không lỗi gì cả', 'danger')];
        s.left = {
          title: 'Ai làm được gì sau chmod 777?',
          head: ['ai', 'đọc secret', 'sửa config', 'thay binary'],
          rows: [
            ['worker (www-data)', '✓', '✓', '✓'],
            ['nginx, CI, user khác', '✓', '✓', '✓'],
            ['service bị hack', '✓', '✓', '✓'],
          ],
          tone: 'danger',
        };
      },
    );
    r.step(
      {
        title: 'Cách đúng: cấp đúng người, đúng quyền tối thiểu',
        note: (
          <p>
            Nguyên tắc <b>quyền tối thiểu</b> (least privilege): chỉ worker cần đọc, và chỉ cần đọc. Cách đúng là cho www-data vào nhóm{' '}
            <code>app</code> và giữ nguyên 750/640, hoặc đổi group của thư mục và file sang nhóm của service. Thử chọn <b>Cách làm: đúng</b> ở
            Inputs để xem kernel kiểm tra qua lớp group.
          </p>
        ),
        code: 'jobs.sh:23-24',
        log: log.ok('usermod -aG app www-data; chmod 750 dir, 640 file'),
      },
      () => {
        s.left = {
          title: 'chmod 777 vs cấp qua nhóm',
          head: ['', 'worker đọc', 'worker ghi', 'người khác'],
          rows: [
            ['chmod -R 777', '✓', '✓', 'toàn quyền'],
            ['nhóm app + 750/640', '✓', '✗', 'không gì'],
          ],
          hl: [0],
          tone: 'kernel',
        };
      },
    );
  } else {
    r.step(
      {
        title: 'Cấp qua nhóm: usermod -aG app www-data',
        note: (
          <>
            <p>
              Thay vì mở cho mọi người, ta đưa www-data vào <b>nhóm app</b>: group của thư mục là <code>r-x</code>, của file là{' '}
              <code>r--</code>, vừa đủ để đọc. Cờ <code>-a</code> rất quan trọng: thiếu nó, <code>usermod -G</code> <b>thay</b> toàn bộ danh
              sách nhóm phụ thay vì thêm vào.
            </p>
            <p>
              Cách khác tương đương: <code>chgrp www-data</code> cho thư mục và file. Chọn cách nào thì quyền vẫn giữ 750/640.
            </p>
          </>
        ),
        code: 'jobs.sh:23',
        log: log.app('usermod -aG app www-data'),
      },
      () => {
        s.term = [L('$ sudo usermod -aG app www-data', 'app'), L('$ id www-data', 'app'), L('uid=33(www-data) gid=33(www-data) groups=33(www-data),1001(app)', 'ok')];
        s.left = null;
      },
    );
    r.step(
      {
        title: 'Tiến trình đang chạy chưa có nhóm mới',
        note: (
          <>
            <p>
              <code>id www-data</code> đã thấy nhóm app, nhưng tiến trình worker vẫn mang danh sách nhóm <b>từ lúc nó khởi động</b>. Danh tính
              của tiến trình được chép khi nó sinh ra, không tự cập nhật. Thử lại lúc này vẫn EACCES.
            </p>
            <p>
              Phải <code>systemctl restart worker</code>. (Tương tự, bạn thêm chính mình vào nhóm <code>docker</code> thì phải đăng nhập lại.)
            </p>
          </>
        ),
        code: 'jobs.sh:24',
        log: log.os('systemctl restart worker → groups=33,1001'),
      },
      () => {
        groups = '33, 1001(app)';
        s.boxes.proc = procBox(true, 'PID 813 · đã restart');
        s.term = [...s.term, L('$ sudo systemctl restart worker', 'app')];
        sysAdd(L('worker 813: setgroups([33, 1001])', 'ok'));
      },
    );
    r.step(
      {
        title: '"/srv/app": lớp group r-x → đi qua được',
        note: (
          <p>
            Path walk lại: "/" và "/srv" như cũ. Tới "/srv/app": uid 33 không phải owner, nhưng nhóm 1001 (app) <b>có</b> trong danh sách nhóm
            của tiến trình, nên dùng lớp <b>group</b> = <code>r-x</code>: có x. Lớp other <code>---</code> không còn được xét.
          </p>
        ),
        log: log.ok('walk "app": group r-x → x ✓'),
      },
      () => {
        s.boxes.proc.active = false;
        s.boxes.n0 = nodeBox(0, L('x ✓ (other)', 'ok'), 'ok');
        s.boxes.n1 = nodeBox(1, L('x ✓ (other)', 'ok'), 'ok');
        s.boxes.n2 = nodeBox(2, L('x ✓ (group)', 'ok'), 'ok', true);
        s.wires.n1 = { ...s.wires.n1, tone: 'ok', active: true };
        sysAdd(L('walk "app" group 1001 ∈ {33,1001}'), L('           group r-x → x ✓', 'ok'));
        s.left = checkTb('"/srv/app"', ['rwx', 'r-x', '---'], ['33 ≠ 1001', '1001 ∈ {33,1001}', '(bỏ qua)'], 1, 'x', true);
      },
    );
    r.step(
      {
        title: 'config.env: group r-- → đọc được, ghi bị chặn',
        note: (
          <>
            <p>
              Tới file: lớp group = <code>r--</code>. <code>open(O_RDONLY)</code> thành công, service chạy. Nếu worker (hoặc kẻ chiếm được nó)
              cố ghi vào config.env thì nhận EACCES, vì group không có w.
            </p>
            <p>Đó là quyền tối thiểu: đọc được thứ cần đọc, không hơn. Những user khác trên máy vẫn rơi vào other = <code>---</code>.</p>
          </>
        ),
        log: [log.ok('openat(config.env, O_RDONLY) = 3'), log.warn('openat(config.env, O_WRONLY) = -1 EACCES')],
      },
      () => {
        s.boxes.n2.active = false;
        s.wires.n1.active = false;
        s.boxes.n3 = nodeBox(3, L('r ✓  w ✗ (group)', 'ok'), 'ok', true);
        s.wires.n2 = { ...s.wires.n2, tone: 'ok', active: true };
        sysAdd(L('openat(config.env, O_RDONLY) = 3', 'ok'), L('openat(config.env, O_WRONLY) = -1 EACCES', 'danger'));
        s.left = checkTb('config.env', ['rw-', 'r--', '---'], ['33 ≠ 1001', '1001 ∈ {33,1001}', '(bỏ qua)'], 1, 'r', true);
      },
    );
  }

  r.step(
    {
      title: 'Ai được đổi quyền? chmod vs chown',
      note: (
        <>
          <p>
            Chỉ <b>chủ file</b> (hoặc root) được <code>chmod</code>. Còn <code>chown</code> sang người khác thì chỉ root làm được: nếu không, ai
            cũng có thể "tặng" file cho người khác để né hạn mức đĩa hoặc đổ tội. Thử từ www-data sẽ nhận <b>EPERM</b> (Operation not
            permitted), khác với EACCES: đây là thao tác cần đặc quyền, không phải bị bit rwx chặn.
          </p>
          <p>
            Vì thế việc sửa quyền thuộc về bước deploy (chạy bằng root hoặc user chủ), không phải việc của service lúc chạy. Service mà cần tự
            chmod file của mình là dấu hiệu thiết kế quyền sai từ đầu.
          </p>
        </>
      ),
      log: log.warn('chmod: changing permissions of config.env: Operation not permitted'),
    },
    () => {
      s.term = [
        L('$ sudo -u www-data chmod 644 /srv/app/config.env', 'app'),
        L("chmod: changing permissions of '/srv/app/config.env':"),
        L('  Operation not permitted', 'danger'),
        L('$ sudo chown app:app /srv/app/config.env   # root: được', 'app'),
      ];
      s.sys = [L('fchmodat(…config.env, 0644)'), L('  = -1 EPERM (không phải chủ file)', 'danger'), L('fchownat(…, 1001, 1001) = 0  (root)', 'ok')];
    },
  );

  r.step(
    {
      title: 'umask: quyền của file mới tạo',
      note: (
        <>
          <p>
            File mới tạo xin quyền 666 (thư mục 777), rồi bị trừ đi <b>umask</b>. umask mặc định 022 nên file mới là 644: <b>ai cũng đọc
            được</b>. Script deploy ghi secret bằng <code>echo … &gt; config.env</code> là vô tình tạo file 644.
          </p>
          <p>
            Với thư mục chứa secret, đặt <code>umask 027</code> (file 640, thư mục 750), hoặc tạo file bằng{' '}
            <code>install -m 640 -o app -g app</code>. systemd có <code>UMask=0027</code> cho service.
          </p>
        </>
      ),
      code: 'jobs.sh:25',
      log: log.os('666 & ~022 = 644 · 666 & ~027 = 640'),
    },
    () => {
      s.term = [L('$ umask', 'app'), L('0022'), L('$ echo "DB_PASSWORD=…" > new.env; ls -l new.env', 'app'), L('-rw-r--r-- 1 app app 22 new.env   ← ai cũng đọc', 'danger')];
      s.right = {
        title: 'umask trừ bớt quyền',
        head: ['umask', 'file mới', 'thư mục mới'],
        rows: [
          ['022 (mặc định)', '644 rw-r--r--', '755'],
          ['027', '640 rw-r-----', '750'],
          ['077', '600 rw-------', '700'],
        ],
        hl: [1],
        tone: 'kernel',
      };
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Mỗi lần <code>open()</code>, kernel đi từng thư mục (cần x), rồi xét file; ở mỗi bước chọn <b>một</b> lớp (owner → group → other)
            dựa trên uid và nhóm của <b>tiến trình</b>. Sửa lỗi quyền bằng cách cấp đúng người (nhóm, chown) và đúng mức (640/750), chạy service
            bằng user riêng, không phải root, và đừng bao giờ <code>chmod 777</code>.
          </p>
          <p>
            Thử đổi <b>Inputs</b>: {right ? '"Cách làm: hay gặp" để thấy chmod 777 nguy hiểm thế nào' : '"Cách làm: đúng" để thấy kiểm tra qua lớp group'}
            , hoặc kịch bản "Pipe" và "Chuyển hướng".
          </p>
        </>
      ),
      code: 'jobs.sh:19-25',
      log: log.ok(right ? 'www-data ∈ app · 750/640 · không root' : 'đừng chmod 777: cấp qua nhóm'),
    },
    () => {
      s.left = {
        title: 'Lệnh cần nhớ',
        head: ['lệnh', 'để làm gì'],
        rows: [
          ['ls -l, namei -l', 'quyền của file và đường đi'],
          ['id, sudo -u <user> …', 'xem và thử đúng danh tính'],
          ['chmod 640 / chown / chgrp', 'sửa đúng mức'],
          ['usermod -aG + restart', 'thêm nhóm cho service'],
        ],
        tone: 'ok',
      };
    },
  );
}

/* ---------------- Hiển thị ---------------- */

function TextLines({ x, y, lines, size, step, max }: { x: number; y: number; lines: Line[]; size: number; step: number; max: number }) {
  return (
    <>
      {lines.slice(-max).map((l, i) => (
        <text
          key={i}
          x={x}
          y={y + i * step}
          fontSize={size}
          className={`mono ${l.tone ? `tone-${l.tone}` : ''}`}
          style={{ fill: l.tone && l.tone !== 'muted' ? 'var(--tone)' : l.tone === 'muted' ? 'var(--muted)' : 'var(--text)', whiteSpace: 'pre' }}
        >
          {l.t}
        </text>
      ))}
    </>
  );
}

function TableView({ x, y, w, h, t }: { x: number; y: number; w: number; h: number; t: Tb | null }) {
  if (!t) return null;
  return (
    <Html x={x} y={y} w={w} h={h}>
      <MiniTable title={t.title} head={t.head} rows={t.rows} highlight={t.hl ?? []} tone={t.tone} />
    </Html>
  );
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const label = s.scn === 'pipe' ? 'Pipe giữa các tiến trình' : s.scn === 'redirect' ? 'Chuyển hướng fd' : 'Kiểm tra quyền file';
  const bottomY = s.scn === 'pipe' ? 338 : 364;
  const bottomH = 540 - bottomY - 12;
  return (
    <Stage label={label}>
      <Box x={16} y={12} w={600} h={150} title="Terminal" tone="muted">
        <TextLines x={14} y={52} lines={s.term} size={12} step={19} max={5} />
      </Box>
      <Box x={632} y={12} w={312} h={150} title="Kernel (syscall)" tone="kernel">
        <TextLines x={12} y={50} lines={s.sys} size={11} step={19} max={5} />
      </Box>

      {Object.entries(s.wires).map(([k, w]) => (
        <Wire key={k} from={w.from} to={w.to} tone={w.tone} active={w.active} dashed={w.dashed} arrow="end" />
      ))}

      {Object.entries(s.boxes).map(([k, b]) => (
        <Box key={k} x={b.x} y={b.y} w={b.w} h={b.h} title={b.title} sub={b.sub} tone={b.tone} active={b.active} dim={b.dim} dashed={b.dashed}>
          {b.lines && <TextLines x={12} y={b.h > 100 ? 60 : 56} lines={b.lines} size={11} step={18} max={5} />}
        </Box>
      ))}

      {/* dữ liệu chảy qua ống */}
      {s.items.map((it) => (
        <Mover key={it.id} x={it.x} y={it.y} visible={it.visible}>
          <g className={`tone-${it.tone}`}>
            <rect width={34} height={22} rx={5} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.4 }} />
            <text x={17} y={15} textAnchor="middle" fontSize={11} fontWeight={600} className="mono">
              {it.text}
            </text>
          </g>
        </Mover>
      ))}

      {/* bảng fd dạng dây (kịch bản chuyển hướng) */}
      {s.scn === 'redirect' &&
        s.fds.map((f, i) => {
          const cy = FD_Y[i];
          const to: [number, number] | null = f.target === 'tty' ? [560, TTY_Y[i]] : f.target === 'log' ? [560, LOG_Y[i]] : null;
          const tone: Tone = i === 0 ? 'muted' : i === 1 ? 'app' : 'danger';
          return (
            <g key={`fd${i}`}>
              {to && <Wire key={`fw${i}`} from={[300, cy]} to={to} tone={tone} active={f.hl} arrow="end" />}
              <g className={`tone-${tone}`}>
                <rect
                  x={226}
                  y={cy - 15}
                  width={74}
                  height={30}
                  rx={7}
                  style={{ fill: 'var(--tone-bg)', stroke: f.hl ? 'var(--c-kernel)' : 'var(--tone)', strokeWidth: f.hl ? 3 : 1.5 }}
                />
                <text x={263} y={cy + 5} textAnchor="middle" fontSize={14} fontWeight={700} className="mono">
                  fd {f.fd}
                </text>
              </g>
              <text x={36} y={cy + 5} fontSize={14} style={{ fill: 'var(--muted)' }}>
                {f.name}
              </text>
            </g>
          );
        })}

      {Object.values(s.packets).map((p) => (
        <Packet key={p.key} x={p.x} y={p.y} layers={[{ text: p.text, tone: p.tone }]} visible={p.visible} />
      ))}

      <TableView x={16} y={bottomY} w={452} h={bottomH} t={s.left} />
      <TableView x={484} y={bottomY} w={460} h={bottomH} t={s.right} />
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao backend cần thạo shell?</h2>
      <p>
        Server chạy Linux, và lúc có sự cố bạn sẽ ở trong một cửa sổ terminal: lọc log bằng <code>grep | sort | uniq -c</code>, xem tiến
        trình, sửa quyền file, đọc output của cron. Hiểu cơ chế bên dưới (fd, pipe, quyền) giúp bạn tránh những lỗi im lặng nguy hiểm nhất:
        job báo thành công mà dữ liệu sai, log không có dòng lỗi, service "chạy trên máy tôi" mà chết trên server.
      </p>

      <h2>Cách hoạt động</h2>
      <h3>File descriptor</h3>
      <p>
        Mỗi tiến trình có một bảng fd; fd là chỉ số trong bảng, mỗi ô trỏ tới một thứ đang mở (file, terminal, pipe, socket). 0 = stdin, 1 =
        stdout, 2 = stderr là quy ước. <code>fork()</code> chép bảng, <code>execve()</code> giữ nguyên bảng, <code>dup2(a, b)</code> cho ô b
        trỏ tới chỗ ô a đang trỏ.
      </p>
      <h3>Pipe</h3>
      <p>
        <code>pipe()</code> tạo bộ đệm trong kernel (64 KiB mặc định trên Linux) với một đầu đọc, một đầu ghi. Đầy thì người ghi ngủ, rỗng
        thì người đọc ngủ; hết người ghi thì người đọc nhận EOF; hết người đọc thì người ghi nhận SIGPIPE (exit 141).
      </p>
      <h3>Chuyển hướng</h3>
      <p>
        Shell xử lý trong tiến trình con, từ trái sang phải, trước exec. <code>&gt;</code> = open O_TRUNC + dup2, <code>&gt;&gt;</code> = open
        O_APPEND + dup2, <code>2&gt;&amp;1</code> = dup2(1, 2) tại thời điểm đó.
      </p>
      <h3>Quyền</h3>
      <p>
        Kernel so uid/nhóm của <b>tiến trình</b> với owner/group của file, chọn đúng một lớp (owner → group → other), cần x trên mọi thư mục
        trên đường đi. Root bỏ qua phần lớn kiểm tra.
      </p>

      <h2>Bảng tra nhanh</h2>
      <table>
        <thead>
          <tr>
            <th>Viết</th>
            <th>Nghĩa</th>
            <th>Lưu ý</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <code>a | b</code>
            </td>
            <td>stdout của a → stdin của b</td>
            <td>stderr của a vẫn ra terminal</td>
          </tr>
          <tr>
            <td>
              <code>&gt; f 2&gt;&amp;1</code> / <code>&amp;&gt; f</code>
            </td>
            <td>cả stdout và stderr vào f</td>
            <td>
              <code>2&gt;&amp;1 &gt; f</code> thì stderr vẫn ra terminal
            </td>
          </tr>
          <tr>
            <td>
              <code>set -euo pipefail</code>
            </td>
            <td>dừng khi lỗi, biến chưa đặt là lỗi, không nuốt lỗi giữa ống</td>
            <td>đặt ở đầu mọi script tự động</td>
          </tr>
          <tr>
            <td>
              <code>chmod 640</code> / <code>750</code>
            </td>
            <td>rw-r----- / rwxr-x---</td>
            <td>secret: 600 hoặc 640, không bao giờ 777</td>
          </tr>
          <tr>
            <td>
              <code>usermod -aG g u</code>
            </td>
            <td>thêm u vào nhóm g</td>
            <td>thiếu -a là mất nhóm cũ; phải restart tiến trình</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp và hiểu nhầm</h2>
      <ul>
        <li>
          Tin <code>$?</code> của một pipeline mà không có <code>pipefail</code>: lỗi ở giữa ống bị nuốt.
        </li>
        <li>
          <code>2&gt;&amp;1 &gt; file</code>: tưởng gom được lỗi vào file. <code>2&gt;&amp;1</code> là phép chép một lần.
        </li>
        <li>
          <code>sort f &gt; f</code>, <code>sed ... f &gt; f</code>: file rỗng vì shell O_TRUNC trước khi lệnh chạy.
        </li>
        <li>
          <code>uniq</code> không sort trước: chỉ gộp dòng liền kề.
        </li>
        <li>
          <code>tail -f | grep | ...</code> "đứng hình": output bị gom bộ đệm khi ra ống; dùng <code>--line-buffered</code>.
        </li>
        <li>Tự viết code chạy tiến trình con mà quên đóng đầu ghi của pipe ở cha: bên đọc chờ EOF mãi.</li>
        <li>
          Chỉ <code>chmod</code> file mà quên thư mục cha thiếu x; hoặc <code>chmod 777</code> cho xong; hoặc chạy service bằng root.
        </li>
        <li>Thêm user vào nhóm nhưng không restart service, rồi nghĩ "thêm nhóm không có tác dụng".</li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Xem syscall bash làm cho một pipeline / chuyển hướng
strace -f -e trace=pipe,pipe2,clone,dup2,openat,execve \\
  bash -c 'grep x /etc/passwd | wc -l > /tmp/out 2>&1'

# Bảng fd của một tiến trình đang chạy
ls -l /proc/$(pgrep -n worker)/fd

# Exit code từng lệnh trong pipeline
false | true; echo "\${PIPESTATUS[@]}"      # 1 0

# Quyền trên cả đường đi, và thử bằng đúng user
namei -l /srv/app/config.env
sudo -u www-data test -r /srv/app/config.env && echo ok`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/syscall">System call</a>, <a href="#/lesson/fork-exec-signals">fork, exec &amp; signal</a> (exit code
        128+N), <a href="#/lesson/file-system">File system</a> (inode, quyền lưu ở đâu), <a href="#/lesson/socket-api">Socket API</a> (socket cũng
        là fd), <a href="#/lesson/docker-container">Container</a> (log ra stdout).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'linux-shell',
  section: 'os',
  order: 215,
  level: 'Fresher',
  title: 'Shell Linux: pipe, redirect & quyền file',
  short: 'Shell & quyền file',
  summary:
    'Một dòng grep | sort | uniq -c > report.txt chạy thế nào: shell tạo pipe, fork, dup2 nối stdout vào stdin; vì sao thứ tự 2>&1 quan trọng, pipefail cứu lỗi bị nuốt, và kernel quyết định "Permission denied" ra sao.',
  code: [
    { name: 'jobs.sh', lang: 'shell', source: JOBS, caption: 'Ba việc hằng đêm: pipe, chuyển hướng, quyền' },
    { name: 'mini_shell.c', lang: 'c', source: MINI_C, caption: 'Shell làm gì bên dưới: pipe, fork, dup2, execvp' },
  ],
  inputs: [
    {
      key: 'scenario',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'pipe', label: 'Pipe: grep | sort | uniq -c' },
        { value: 'redirect', label: 'Chuyển hướng: > log 2>&1' },
        { value: 'perm', label: 'Quyền bị từ chối (EACCES)' },
      ],
    },
    {
      key: 'mode',
      label: 'Cách làm',
      type: 'select',
      options: [
        { value: 'wrong', label: 'Hay gặp (có lỗi)' },
        { value: 'right', label: 'Đúng' },
      ],
      hint: 'Pipe: thiếu/có pipefail · Chuyển hướng: 2>&1 trước/sau · Quyền: chmod 777 / cấp qua nhóm',
    },
  ],
  defaults: { scenario: 'pipe', mode: 'wrong' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Tiến trình, stdout' },
    { tone: 'kernel', label: 'Kernel: pipe, syscall, đang xét' },
    { tone: 'hw', label: 'File trên đĩa' },
    { tone: 'danger', label: 'stderr, lỗi, quyền bị từ chối' },
    { tone: 'ok', label: 'Thành công' },
  ],
};

export default lesson;
