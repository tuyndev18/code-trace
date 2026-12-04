import type { ReactNode } from 'react';
import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Stage, textWidth } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Cause = 'log' | 'inode' | 'docker';
type Fix = 'rm' | 'proper';

interface Seg {
  key: string;
  label: string;
  gb: number;
  tone: Tone;
  /** File đã xoá khỏi thư mục nhưng còn process giữ fd: vẫn chiếm chỗ. */
  ghost?: boolean;
}
interface Proc {
  name: string;
  st: string;
  tone: Tone;
}
interface TermLine {
  t: string;
  k?: 'cmd' | 'err' | 'ok' | 'dim';
}
interface Tbl {
  title: string;
  head: string[];
  rows: string[][];
  hl: number[];
  tone: Tone;
}
interface S {
  clock: string;
  segs: Seg[];
  inode: number;
  procs: Proc[];
  term: TermLine[];
  tbl: Tbl;
  hl: string[];
  status: [string, Tone];
}

const RUNBOOK = `# 1. Đầy dung lượng hay đầy inode?
df -h /
df -i /
# 2. Thư mục nào lớn? (-x: không đi sang ổ khác)
sudo du -xh --max-depth=1 / 2>/dev/null | sort -h | tail -5
sudo du -xh --max-depth=1 /var/log | sort -h | tail -5
# 3. Hết inode: thư mục nào nhiều file nhất?
sudo find / -xdev -type f | cut -d/ -f2-5 | sort | uniq -c | sort -n | tail -3
# 4. File đã xoá nhưng process còn mở
sudo lsof -nP +L1 / | grep deleted
ls -l /proc/2817/fd | grep deleted
# 5. Giải phóng đúng cách
sudo truncate -s 0 /var/log/api/app.log
sudo systemctl restart api
# 6. Hàng triệu file nhỏ: đừng rm *
sudo find /var/lib/api/sessions -type f -mmin +1440 -delete
# 7. Docker
docker system df
sudo du -sh /var/lib/docker/containers/*/*-json.log | sort -h | tail -3
sudo truncate -s 0 /var/lib/docker/containers/9f3c.../9f3c...-json.log
docker image prune -a --filter "until=168h"
# 8. Xác nhận lại
df -h / && df -i /
sudo journalctl -u postgresql --since "-15 min" | tail
`;

const CONF = `# /etc/logrotate.d/api
/var/log/api/*.log {
    daily
    maxsize 1G
    rotate 7
    compress
    delaycompress
    missingok
    notifempty
    copytruncate
}
# Cách 2: đổi tên file rồi báo app mở file mới
#   create 0640 api api
#   postrotate
#       systemctl kill -s HUP api.service
#   endscript

# /etc/docker/daemon.json (chỉ áp cho container tạo MỚI)
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "100m", "max-file": "3" }
}
`;

const ALERTS = `groups:
  - name: disk
    rules:
      - alert: DiskAlmostFull
        expr: node_filesystem_avail_bytes{fstype=~"ext4|xfs"} / node_filesystem_size_bytes < 0.10
        for: 5m
        labels: { severity: ticket }
      - alert: DiskWillFillIn4h
        expr: |
          predict_linear(node_filesystem_avail_bytes{fstype=~"ext4|xfs"}[6h], 4 * 3600) < 0
          and node_filesystem_avail_bytes / node_filesystem_size_bytes < 0.40
        for: 15m
        labels: { severity: page }
      - alert: InodesAlmostFull
        expr: node_filesystem_files_free / node_filesystem_files < 0.10
        for: 10m
        labels: { severity: page }
`;

const ln = (src: string, s: string) => src.split('\n').findIndex((l) => l.includes(s)) + 1;
const R = (a: string, b?: string) => `runbook.sh:${ln(RUNBOOK, a)}${b ? `-${ln(RUNBOOK, b)}` : ''}`;
const C = (a: string, b?: string) => `logrotate.conf:${ln(CONF, a)}${b ? `-${ln(CONF, b)}` : ''}`;
const A = (a: string, b?: string) => `alerts.yaml:${ln(ALERTS, a)}${b ? `-${ln(ALERTS, b)}` : ''}`;

const SEGS: Record<Cause, Seg[]> = {
  log: [
    { key: 'os', label: 'OS', gb: 8, tone: 'muted' },
    { key: 'pg', label: 'postgres', gb: 30, tone: 'dns' },
    { key: 'dock', label: 'docker', gb: 14, tone: 'kernel' },
    { key: 'other', label: 'khác', gb: 8, tone: 'muted' },
    { key: 'big', label: 'app.log', gb: 40, tone: 'app' },
  ],
  inode: [
    { key: 'os', label: 'OS', gb: 8, tone: 'muted' },
    { key: 'pg', label: 'postgres', gb: 30, tone: 'dns' },
    { key: 'dock', label: 'docker', gb: 6, tone: 'kernel' },
    { key: 'other', label: 'khác', gb: 5, tone: 'muted' },
    { key: 'big', label: 'sessions', gb: 9, tone: 'app' },
  ],
  docker: [
    { key: 'os', label: 'OS', gb: 8, tone: 'muted' },
    { key: 'pg', label: 'postgres', gb: 30, tone: 'dns' },
    { key: 'dock', label: 'image+cache', gb: 22, tone: 'kernel' },
    { key: 'other', label: 'khác', gb: 2, tone: 'muted' },
    { key: 'big', label: 'worker json.log', gb: 38, tone: 'app' },
  ],
};

const TERM_MAX = 13;

function build(inputs: Record<string, unknown>) {
  const cause: Cause = (['log', 'inode', 'docker'].includes(String(inputs.cause)) ? String(inputs.cause) : 'log') as Cause;
  const fix: Fix = inputs.fix === 'rm' ? 'rm' : 'proper';

  const r = recorder<S>({
    clock: '03:07',
    segs: structuredClone(SEGS[cause]),
    inode: cause === 'inode' ? 100 : 4,
    procs: [
      { name: 'nginx', st: 'chạy', tone: 'ok' },
      { name: 'api (Node.js)', st: 'chạy', tone: 'ok' },
      { name: 'postgres 16', st: 'chạy', tone: 'ok' },
      { name: 'dockerd', st: 'chạy', tone: 'ok' },
    ],
    term: [],
    tbl: { title: '', head: [], rows: [], hl: [], tone: 'muted' },
    hl: [],
    status: ['', 'muted'],
  });
  const s = r.state;
  const term = (cmd: string, out: (string | TermLine)[]) => {
    s.term = [...s.term, { t: `$ ${cmd}`, k: 'cmd' as const }, ...out.map((o) => (typeof o === 'string' ? { t: o } : o))].slice(-TERM_MAX);
  };
  const tbl = (title: string, head: string[], rows: string[][], hl: number[] = [], tone: Tone = 'muted') => {
    s.tbl = { title, head, rows, hl, tone };
  };
  const proc = (i: number, st: string, tone: Tone) => {
    s.procs[i] = { ...s.procs[i], st, tone };
  };
  const used = () => s.segs.reduce((a, g) => a + g.gb, 0);
  const free = (key: string) => {
    s.segs = s.segs.filter((g) => g.key !== key);
  };
  const dfLine = () => {
    const u = Math.round(used());
    return `/dev/nvme0n1p1   99G   ${String(u).padStart(3)}G  ${String(100 - u).padStart(3)}G ${String(u).padStart(3)}% /`;
  };

  /* ---------- Mở đầu: sự cố ---------- */
  r.step(
    {
      title: '03:07: API trả 500, điện thoại reo',
      note: (
        <>
          <p>
            PagerDuty gọi: tỉ lệ 5xx của <code>api.shop.vn</code> lên 38%. Bạn là người trực. Máy <code>api-prod-01</code> chạy nginx, API Node.js,
            Postgres và vài container worker trên cùng một ổ 100 GB, kiểu cấu hình rất hay gặp ở công ty nhỏ và ở staging.
          </p>
          <p>
            Ổ đĩa đã đầy (thanh bên phải). Khi ổ đầy, mọi thao tác <b>ghi</b> đều thất bại cùng một lỗi <code>ENOSPC</code>, nên triệu chứng
            lan ra mọi tiến trình cùng lúc.
          </p>
        </>
      ),
      log: log.warn('ALERT HighErrorRate api 5xx=38% (5m)'),
    },
    () => {
      proc(0, '502 Bad Gateway', 'danger');
      proc(1, 'lỗi khi ghi file', 'danger');
      proc(2, 'đang khởi động lại', 'danger');
      proc(3, cause === 'docker' ? 'worker vẫn ghi log' : 'chạy', cause === 'docker' ? 'kernel' : 'ok');
      s.hl = ['procs'];
      s.status = ['ổ đầy: mọi lệnh ghi đều lỗi', 'danger'];
      tbl('Dashboard lúc 03:07', ['chỉ số', 'giá trị'], [
        ['5xx rate', '38%'],
        ['p99 latency', '12.4 s'],
        ['pg up', '0 (restart loop)'],
        ['disk / used', cause === 'inode' ? '58%' : '100%'],
      ], [0, 2], 'danger');
    },
  );

  r.step(
    {
      title: 'Đọc log: cùng một câu "No space left on device"',
      note: (
        <>
          <p>
            API báo <code>ENOSPC</code> khi ghi file. Postgres nặng hơn: nó không ghi được <b>WAL</b> (nhật ký ghi trước). Không có WAL thì không
            commit được giao dịch nào, nên Postgres chủ động <code>PANIC</code> và khởi động lại, rồi lại hỏng vì vẫn không có chỗ. API mất kết
            nối DB nên trả 500, nginx trả 502.
          </p>
          <p className="muted">
            Đây là lý do một file log phình to có thể làm sập database đang nằm chung ổ. Xem bài{' '}
            <a href="#/lesson/wal-recovery">WAL & crash recovery</a>.
          </p>
        </>
      ),
      log: [
        log.app('api: Error: ENOSPC: no space left on device, write'),
        log.warn('postgres: PANIC: could not write to file "pg_wal/xlogtemp.212": No space left on device'),
      ],
    },
    () => {
      term('sudo journalctl -u postgresql -n 3 --no-pager', [
        { t: 'PANIC: could not write to file "pg_wal/xlogtemp.212":', k: 'err' },
        { t: '       No space left on device', k: 'err' },
        { t: 'LOG: database system was interrupted; last known up at 03:04', k: 'dim' },
      ]);
      s.hl = ['term', 'procs'];
      s.status = ['postgres không ghi được WAL → PANIC', 'danger'];
    },
  );

  r.step(
    {
      title: 'Trước khi xoá gì: chẩn đoán, đừng đoán',
      note: (
        <>
          <p>
            Bản năng lúc 3 giờ sáng là xoá thứ gì đó to to cho nhanh. Đó là cách biến sự cố 20 phút thành sự cố 2 ngày. Tuyệt đối không xoá
            <code>pg_wal/</code> (Postgres mất dữ liệu đã commit và không khởi động được), không <code>rm -rf /var/lib/docker</code>.
          </p>
          <p>
            Quy trình: <b>xác nhận loại đầy</b> (dung lượng hay inode) → <b>tìm thư mục lớn</b> → <b>hiểu vì sao nó lớn</b> → giải phóng đúng cách
            → <b>xác nhận</b> chỗ đã thật sự được trả lại → chặn tái diễn.
          </p>
        </>
      ),
      code: R('# 1.', '# 8.'),
      log: log.os('nhắn kênh #incident: "đang xử lý, ổ đĩa api-prod-01 đầy"'),
    },
    () => {
      s.hl = ['term'];
      s.status = ['xác nhận → tìm → hiểu → giải phóng → kiểm', 'kernel'];
      tbl('Không được xoá', ['đường dẫn', 'vì sao'], [
        ['pg_wal/', 'mất giao dịch đã commit'],
        ['/var/lib/docker', 'mất image, volume'],
        ['/var/log/journal', 'ổn: dùng journalctl --vacuum'],
        ['file đang mở', 'không trả chỗ (xem sau)'],
      ], [0, 1], 'danger');
    },
  );

  r.step(
    {
      title: 'df -h: đầy dung lượng?',
      note:
        cause === 'inode' ? (
          <>
            <p>
              Lạ chưa: <code>df -h</code> báo mới dùng 58%, còn 41 GB trống, nhưng mọi lệnh ghi vẫn báo "No space left on device". Đừng kết luận
              là lỗi ứng dụng. Thông báo ENOSPC có <b>hai</b> nguyên nhân: hết block dữ liệu, hoặc hết <b>inode</b>.
            </p>
          </>
        ) : (
          <>
            <p>
              <code>df -h /</code> cho thấy 100%, Avail 0. Vậy là hết block dữ liệu thật. Nhưng vẫn chạy luôn <code>df -i</code> ở bước sau: chỉ
              tốn một giây và loại bỏ hẳn một khả năng.
            </p>
            <p className="muted">
              Mẹo: ext4 giữ 5% block cho root (<code>tune2fs -l</code>, "Reserved block count"), nên tiến trình chạy bằng user thường thấy đầy
              sớm hơn root một chút.
            </p>
          </>
        ),
      code: R('df -h /'),
      log: log.os(cause === 'inode' ? 'df -h: 58% used, 41G avail' : 'df -h: 100% used, 0 avail'),
    },
    () => {
      term('df -h /', ['Filesystem      Size  Used Avail Use% Mounted on', cause === 'inode' ? '/dev/nvme0n1p1   99G   58G   41G  58% /' : dfLine()]);
      s.hl = ['disk', 'term'];
      s.status = cause === 'inode' ? ['còn 41 GB mà vẫn ENOSPC?', 'kernel'] : ['hết block dữ liệu: 100%', 'danger'];
    },
  );

  r.step(
    {
      title: 'df -i: còn inode không?',
      note:
        cause === 'inode' ? (
          <>
            <p>
              IUse% 100%. Mỗi file, kể cả file 0 byte, cần một <b>inode</b> (cấu trúc lưu quyền, chủ sở hữu, vị trí block). Số inode của ext4
              cố định lúc <code>mkfs</code>: mặc định 1 inode cho mỗi 16 KB, nên ổ 100 GB có khoảng 6,5 triệu inode.
            </p>
            <p>
              Hàng triệu file 1–2 KB chỉ tốn vài GB nhưng ăn hết inode. Hết inode thì tạo file mới thất bại với cùng lỗi ENOSPC. Xem bài{' '}
              <a href="#/lesson/file-system">File system</a>.
            </p>
          </>
        ) : (
          <p>
            IUse% 4%: inode còn thừa. Vậy thủ phạm là một thứ gì đó <b>to</b>, không phải <b>nhiều</b>. Bước tiếp theo là tìm xem dung lượng nằm
            ở thư mục nào.
          </p>
        ),
      code: R('df -i /'),
      log: cause === 'inode' ? log.warn('df -i: IUse% 100% (6.553.600 / 6.553.600)') : log.os('df -i: IUse% 4%'),
    },
    () => {
      term('df -i /', [
        'Filesystem       Inodes   IUsed   IFree IUse% Mounted on',
        cause === 'inode' ? { t: '/dev/nvme0n1p1  6553600 6553600       0  100% /', k: 'err' } : '/dev/nvme0n1p1  6553600  262144 6291456    4% /',
      ]);
      s.hl = ['inode', 'term'];
      s.status = cause === 'inode' ? ['hết inode: không tạo được file mới', 'danger'] : ['inode còn nhiều: tìm thứ chiếm dung lượng', 'kernel'];
    },
  );

  /* ---------- Nhánh theo nguyên nhân ---------- */
  if (cause === 'log') {
    r.step(
      {
        title: 'du theo từng tầng: /var chiếm 62 GB',
        note: (
          <>
            <p>
              <code>du -xh --max-depth=1 /</code> cộng dung lượng từng thư mục con của <code>/</code>; <code>-x</code> không đi sang ổ khác (tránh
              đếm cả NFS hay ổ dữ liệu mount vào). <code>sort -h</code> hiểu được "G", "M". Đi xuống từng tầng: <code>/var</code> →{' '}
              <code>/var/log</code> → <code>/var/log/api</code>.
            </p>
            <p className="muted">Với ổ lớn, <code>ncdu -x /</code> cho giao diện duyệt nhanh hơn, nếu máy có sẵn.</p>
          </>
        ),
        code: R('sudo du -xh --max-depth=1 / ', 'sudo du -xh --max-depth=1 /var/log'),
        log: log.os('du: /var 62G → /var/log 40G → /var/log/api 40G'),
      },
      () => {
        term('sudo du -xh --max-depth=1 / | sort -h | tail -3', ['3.1G    /usr', '30G     /var/lib/postgresql', '62G     /var']);
        term('sudo du -xh --max-depth=1 /var/log | sort -h | tail -2', ['210M    /var/log/journal', { t: '40G     /var/log/api', k: 'err' }]);
        s.hl = ['term', 'disk'];
        s.status = ['thủ phạm: /var/log/api', 'danger'];
        tbl('du theo tầng', ['thư mục', 'dung lượng'], [
          ['/var', '62G'],
          ['/var/lib/postgresql', '30G'],
          ['/var/log/api', '40G'],
          ['/var/log/api/app.log', '40G'],
        ], [2, 3], 'app');
      },
    );
    r.step(
      {
        title: 'Vì sao app.log tới 40 GB?',
        note: (
          <>
            <p>
              <code>ls -lh</code>: một file <code>app.log</code> 40 GB, không có <code>app.log.1</code>. Hai nguyên nhân cộng lại, đúng kiểu sự cố
              thật:
            </p>
            <ul>
              <li>
                Chiều qua có người bật <code>LOG_LEVEL=debug</code> để soi một lỗi rồi quên tắt: log tăng từ 1 GB/ngày lên khoảng{' '}
                <b>3,6 GB/giờ</b> (60 MB/phút).
              </li>
              <li>
                logrotate có cấu hình <code>daily</code> nhưng chỉ chạy một lần lúc 00:00, và không có <code>maxsize</code>, nên trong ngày file
                cứ thế phình.
              </li>
            </ul>
          </>
        ),
        log: log.warn('app.log 40G · tăng ~60 MB/phút'),
      },
      () => {
        term('ls -lh /var/log/api/', ['total 40G', { t: '-rw-r----- 1 api api 40G Dec  4 03:07 app.log', k: 'err' }]);
        s.hl = ['term'];
        tbl('Tốc độ ghi log', ['thời điểm', 'mức log', 'tốc độ'], [
          ['trước 16:00', 'info', '~1 GB/ngày'],
          ['16:10 hôm qua', 'debug (quên tắt)', '~3,6 GB/giờ'],
          ['03:07', 'debug', 'ổ đầy'],
        ], [1], 'app');
        s.status = ['debug log + rotate theo ngày = bom hẹn giờ', 'danger'];
      },
    );
  }

  if (cause === 'inode') {
    r.step(
      {
        title: 'Tìm thư mục có nhiều file nhất',
        note: (
          <>
            <p>
              <code>du</code> không giúp được vì thủ phạm nhỏ về dung lượng. Đếm <b>số file</b> theo thư mục: <code>find -xdev -type f</code> liệt
              kê, <code>cut</code> giữ vài tầng đường dẫn, <code>uniq -c</code> đếm. Lệnh này chạy vài phút trên ổ có hàng triệu file, cứ để nó chạy.
            </p>
            <p className="muted">Bản mới của coreutils có <code>du --inodes -x --max-depth=1 /</code>, nhanh và gọn hơn.</p>
          </>
        ),
        code: R('sudo find / -xdev'),
        log: log.os('find: 6.214.880 file trong /var/lib/api/sessions'),
      },
      () => {
        term('sudo find / -xdev -type f | cut -d/ -f2-5 | sort | uniq -c | sort -n', [
          '  18211 usr/share/locale',
          '  41007 var/lib/postgresql/16',
          { t: '6214880 var/lib/api/sessions', k: 'err' },
        ]);
        s.hl = ['term', 'inode'];
        s.status = ['6,2 triệu file session', 'danger'];
        tbl('Số file theo thư mục', ['thư mục', 'số file', 'dung lượng'], [
          ['var/lib/postgresql', '41.007', '30G'],
          ['usr/share', '18.211', '0,4G'],
          ['var/lib/api/sessions', '6.214.880', '9G'],
        ], [2], 'app');
      },
    );
    r.step(
      {
        title: 'Vì sao có 6 triệu file session?',
        note: (
          <>
            <p>
              API lưu session đăng nhập bằng file store (mỗi session một file ~1,5 KB). Session hết hạn sau 24 giờ, nhưng thư viện chỉ dọn file khi
              có cron gọi hàm dọn. Cron đó nằm trên máy cũ, khi chuyển máy không ai mang theo. Thêm bot quét trang tạo session mới mỗi request: 6
              tháng × ~35.000 session/ngày.
            </p>
            <p>Bài học: dữ liệu có thời hạn phải được dọn bởi chính nơi lưu nó (TTL trong Redis), không dựa vào một cron dễ bị quên.</p>
          </>
        ),
        log: log.warn('sessions: 6,2 triệu file, cũ nhất 182 ngày'),
      },
      () => {
        term('ls /var/lib/api/sessions | head -2', ['sess_00a1f9c3e1...', 'sess_00a1fa07b2...']);
        s.hl = ['term'];
        s.status = ['dữ liệu có hạn nhưng không ai dọn', 'danger'];
      },
    );
  }

  if (cause === 'docker') {
    r.step(
      {
        title: 'du: /var/lib/docker 60 GB, docker system df chỉ 22 GB',
        note: (
          <>
            <p>
              <code>du</code> chỉ vào <code>/var/lib/docker</code>: 60 GB. Nhưng <code>docker system df</code> (image, container, volume, build
              cache) cộng lại chỉ khoảng 22 GB. Khoảng chênh 38 GB nằm ở thứ mà <code>docker system df</code> <b>không đếm</b>: file log của
              container.
            </p>
          </>
        ),
        code: R('docker system df'),
        log: log.os('du /var/lib/docker = 60G ≠ docker system df = 22G'),
      },
      () => {
        term('sudo du -xh --max-depth=1 /var/lib | sort -h | tail -2', ['30G     /var/lib/postgresql', { t: '60G     /var/lib/docker', k: 'err' }]);
        term('docker system df', [
          'TYPE           TOTAL  ACTIVE  SIZE    RECLAIMABLE',
          'Images         41     6       14.2GB  10.9GB (76%)',
          'Containers     6      6       310MB   0B',
          'Build Cache    212    0       7.4GB   7.4GB',
        ]);
        s.hl = ['term', 'disk'];
        s.status = ['38 GB "biến mất" khỏi docker system df', 'kernel'];
        tbl('Ai chiếm /var/lib/docker', ['phần', 'dung lượng'], [
          ['image', '14,2G'],
          ['build cache', '7,4G'],
          ['container (lớp ghi)', '0,3G'],
          ['log json-file', '38G ?'],
        ], [3], 'kernel');
      },
    );
    r.step(
      {
        title: 'Log json-file không giới hạn của container worker',
        note: (
          <>
            <p>
              Mặc định Docker dùng log driver <code>json-file</code> và <b>không giới hạn kích thước</b>. Mọi dòng worker in ra stdout được dockerd
              ghi vào <code>/var/lib/docker/containers/&lt;id&gt;/&lt;id&gt;-json.log</code>. Worker retry một job lỗi liên tục, mỗi lần in cả
              stack trace: 38 GB sau 3 tuần.
            </p>
            <p className="muted">
              Docker Compose và <code>docker run</code> đều dùng mặc định này. Kubernetes thì khác: kubelet tự xoay vòng log container (10 MiB × 5
              file).
            </p>
          </>
        ),
        code: R('sudo du -sh /var/lib/docker/containers'),
        log: log.warn('9f3c…-json.log 38G (container worker)'),
      },
      () => {
        term('sudo du -sh /var/lib/docker/containers/*/*-json.log | sort -h | tail -2', [
          '41M     /var/lib/docker/containers/a7e2.../a7e2...-json.log',
          { t: '38G     /var/lib/docker/containers/9f3c.../9f3c...-json.log', k: 'err' },
        ]);
        proc(3, 'giữ fd json.log 38G', 'danger');
        s.hl = ['term', 'procs'];
        s.status = ['json-file mặc định không có max-size', 'danger'];
      },
    );
  }

  /* ---------- Giải phóng ---------- */
  const restore = () => {
    s.status = ['đã giải phóng, chờ postgres hồi phục', 'ok'];
  };

  if (cause === 'log' || cause === 'docker') {
    const path = cause === 'log' ? '/var/log/api/app.log' : '/var/lib/docker/containers/9f3c.../9f3c...-json.log';
    const holder = cause === 'log' ? 'api (pid 2817)' : 'dockerd (pid 911)';
    const pid = cause === 'log' ? '2817' : '911';
    const cmdName = cause === 'log' ? 'node' : 'dockerd';
    if (fix === 'rm') {
      r.step(
        {
          title: `rm ${cause === 'log' ? 'app.log' : 'file json.log'}... df vẫn 100%!`,
          note: (
            <>
              <p>
                Bạn <code>rm</code> file 40 GB, chạy lại <code>df -h</code>: vẫn 100%. <code>ls</code> không còn thấy file, <code>du</code> cũng không
                đếm nó nữa, nhưng ổ vẫn đầy. <code>du</code> và <code>df</code> giờ lệch nhau tới cả chục GB.
              </p>
              <p>
                Lý do: <code>rm</code> chỉ gọi <code>unlink()</code>, xoá <b>tên</b> file khỏi thư mục. Dữ liệu và inode chỉ được giải phóng khi{' '}
                <b>không còn ai mở file</b>. {holder} vẫn giữ file descriptor và vẫn đang ghi tiếp vào đó.
              </p>
            </>
          ),
          log: log.warn(`rm ${path.length > 30 ? 'json.log' : path}; df: vẫn 100%`),
        },
        () => {
          term(`sudo rm ${cause === 'log' ? path : '/var/lib/docker/containers/9f3c.../*-json.log'}`, []);
          term('df -h / | tail -1', [{ t: dfLine(), k: 'err' }]);
          s.segs = s.segs.map((g) => (g.key === 'big' ? { ...g, label: `${g.label} (deleted)`, ghost: true } : g));
          s.hl = ['disk', 'term'];
          s.status = ['tên đã xoá, dữ liệu vẫn chiếm chỗ', 'danger'];
          tbl(`Bảng fd của ${holder}`, ['fd', 'trỏ tới'], [
            ['1', 'pipe:[51023]'],
            ['5', 'socket:[61872]'],
            ['7', `${cause === 'log' ? 'app.log' : '9f3c...-json.log'} (deleted)`],
          ], [2], 'danger');
        },
      );
      r.step(
        {
          title: 'lsof +L1: tìm file đã xoá vẫn đang mở',
          note: (
            <>
              <p>
                <code>lsof +L1</code> liệt kê file có số liên kết (link count) nhỏ hơn 1, tức đã bị xoá khỏi mọi thư mục nhưng còn mở. Cột{' '}
                <code>SIZE/OFF</code> cho biết dung lượng đang bị giữ. Không có lsof thì đọc thẳng <code>/proc/&lt;pid&gt;/fd</code>.
              </p>
              <p className="muted">
                Thêm một hậu quả: process vẫn ghi log vào file không còn tên, nên không ai đọc được log đó nữa. Bạn vừa tự bịt mắt mình giữa sự cố.
              </p>
            </>
          ),
          code: R('sudo lsof -nP +L1', 'ls -l /proc/2817/fd'),
          log: log.os(`lsof: ${cmdName} ${pid} fd 7w ${cause === 'log' ? '40G' : '38G'} (deleted)`),
        },
        () => {
          term('sudo lsof -nP +L1 / | grep deleted', [
            'COMMAND  PID USER FD  TYPE   SIZE/OFF NLINK NAME',
            { t: `${cmdName.padEnd(8)} ${pid.padStart(4)} root  7w  REG ${cause === 'log' ? '42949672960' : '40802189312'}     0 ...(deleted)`, k: 'err' },
          ]);
          s.hl = ['term'];
          s.status = ['NLINK 0 nhưng fd vẫn mở', 'danger'];
        },
      );
      r.step(
        {
          title: cause === 'log' ? 'Khởi động lại api để đóng fd' : 'Khởi động lại container worker',
          note: (
            <>
              <p>
                Cách gọn nhất: cho tiến trình đóng file. {cause === 'log' ? (
                  <>
                    <code>systemctl restart api</code>: process cũ thoát, fd đóng, kernel trả 40 GB. Process mới tạo <code>app.log</code> mới.
                  </>
                ) : (
                  <>
                    <code>docker restart worker</code>: dockerd đóng file log cũ (trả 38 GB) và mở file log mới khi container chạy lại.
                  </>
                )}
              </p>
              <p className="muted">
                Nếu không được restart (process quan trọng, đang giữ kết nối), vẫn cắt được nội dung qua fd: <code>: &gt; /proc/{pid}/fd/7</code>.
                Nhưng lần sau, đừng <code>rm</code> file đang mở: dùng <code>truncate</code> ngay từ đầu.
              </p>
            </>
          ),
          code: cause === 'log' ? R('sudo systemctl restart api') : undefined,
          log: log.ok(`đóng fd → kernel trả ${cause === 'log' ? '40' : '38'} GB`),
        },
        () => {
          free('big');
          term(cause === 'log' ? 'sudo systemctl restart api' : 'docker restart worker', []);
          term('df -h / | tail -1', [{ t: dfLine(), k: 'ok' }]);
          if (cause === 'log') proc(1, 'restart, chờ DB', 'kernel');
          else proc(3, 'chạy', 'ok');
          s.hl = ['disk', 'term'];
          restore();
          tbl(`Bảng fd của ${holder}`, ['fd', 'trỏ tới'], [
            ['1', 'pipe:[51023]'],
            ['7', cause === 'log' ? 'app.log (mới, 0 byte)' : 'json.log (mới, 0 byte)'],
          ], [1], 'ok');
        },
      );
    } else {
      r.step(
        {
          title: 'truncate -s 0: cắt nội dung, giữ nguyên file',
          note: (
            <>
              <p>
                <code>truncate -s 0</code> (hoặc <code>: &gt; file</code>) đặt độ dài file về 0. Inode vẫn là inode cũ, fd của {holder} vẫn hợp lệ,
                kernel trả lại block ngay lập tức. Không cần restart gì cả.
              </p>
              <p>
                Điều kiện: tiến trình ghi phải mở file với <code>O_APPEND</code> (logger thường làm vậy, dockerd cũng vậy). Nếu không, nó vẫn ghi ở
                offset cũ 40 GB và tạo ra một <b>sparse file</b>: <code>ls</code> báo 40 GB nhưng <code>du</code> báo vài MB.
              </p>
            </>
          ),
          code: cause === 'log' ? R('sudo truncate -s 0') : R('sudo truncate -s 0 /var/lib/docker'),
          log: log.ok(`truncate → trả ${cause === 'log' ? '40' : '38'} GB ngay`),
        },
        () => {
          s.segs = s.segs.map((g) => (g.key === 'big' ? { ...g, gb: 0.2, label: g.label } : g));
          term(`sudo truncate -s 0 ${cause === 'log' ? path : '/var/lib/docker/containers/9f3c.../9f3c...-json.log'}`, []);
          term('df -h / | tail -1', [{ t: dfLine(), k: 'ok' }]);
          if (cause === 'docker') proc(3, 'chạy (log đã cắt)', 'ok');
          s.hl = ['disk', 'term'];
          restore();
          tbl(`Bảng fd của ${holder}`, ['fd', 'trỏ tới', 'kích thước'], [
            ['7', cause === 'log' ? 'app.log' : '9f3c...-json.log', '0 → đang ghi tiếp'],
          ], [0], 'ok');
        },
      );
      r.step(
        {
          title: cause === 'log' ? 'Tắt debug log, giữ lại bằng chứng' : 'Dọn thêm image cũ và build cache',
          note:
            cause === 'log' ? (
              <>
                <p>
                  Ổ đã thở, nhưng log debug vẫn chảy 60 MB/phút: khoảng 11 giờ nữa là đầy lại. Đặt <code>LOG_LEVEL=info</code> và restart có kiểm soát.
                </p>
                <p className="muted">
                  Muốn giữ log để điều tra? Trước khi truncate, <code>tail -c 200M app.log | gzip &gt; /mnt/backup/app-0307.log.gz</code> sang ổ
                  khác. Đừng nén tại chỗ trên ổ đang đầy: gzip cần chỗ để ghi file mới.
                </p>
              </>
            ) : (
              <>
                <p>
                  Thêm chỗ an toàn: <code>docker image prune -a --filter "until=168h"</code> xoá image không container nào dùng và cũ hơn 7 ngày
                  (khoảng 10 GB), <code>docker builder prune</code> xoá build cache. Không động vào <code>docker volume prune</code> khi chưa chắc:
                  volume có thể là dữ liệu thật.
                </p>
              </>
            ),
          code: cause === 'log' ? undefined : R('docker image prune'),
          log: cause === 'log' ? log.ok('LOG_LEVEL=info · log còn ~1 GB/ngày') : log.ok('image prune: thu hồi 10.9GB'),
        },
        () => {
          if (cause === 'docker') s.segs = s.segs.map((g) => (g.key === 'dock' ? { ...g, gb: 11 } : g));
          if (cause === 'log') proc(1, 'LOG_LEVEL=info', 'ok');
          term('df -h / | tail -1', [{ t: dfLine(), k: 'ok' }]);
          s.hl = ['disk'];
          s.status = ['đủ chỗ an toàn, nguồn ghi đã giảm', 'ok'];
        },
      );
    }
  }

  if (cause === 'inode') {
    if (fix === 'rm') {
      r.step(
        {
          title: 'rm sessions/* → Argument list too long',
          note: (
            <>
              <p>
                Shell mở rộng <code>*</code> thành 6,2 triệu tên file trước khi gọi <code>rm</code>, vượt giới hạn <code>ARG_MAX</code> của execve
                (khoảng 2 MB). Lệnh không chạy được dòng nào.
              </p>
            </>
          ),
          log: log.warn('bash: /usr/bin/rm: Argument list too long'),
        },
        () => {
          term('sudo rm /var/lib/api/sessions/*', [{ t: 'bash: /usr/bin/rm: Argument list too long', k: 'err' }]);
          s.hl = ['term'];
          s.status = ['wildcard không dùng được với triệu file', 'danger'];
        },
      );
      r.step(
        {
          title: 'rm -rf cả thư mục: mọi người bị đăng xuất',
          note: (
            <>
              <p>
                Bạn chuyển sang <code>rm -rf /var/lib/api/sessions</code>. Sau 9 phút, inode được trả lại. Nhưng lệnh xoá luôn cả session còn hạn:
                <b> toàn bộ người dùng bị đăng xuất</b>, giỏ hàng chưa thanh toán mất. Thư mục bị xoá nên API ghi session mới lỗi{' '}
                <code>ENOENT</code> cho tới khi ai đó tạo lại thư mục với đúng quyền.
              </p>
            </>
          ),
          log: log.warn('api: ENOENT: open /var/lib/api/sessions/sess_...'),
        },
        () => {
          free('big');
          s.inode = 4;
          term('sudo rm -rf /var/lib/api/sessions   # 9 phút', []);
          term('df -i / | tail -1', [{ t: '/dev/nvme0n1p1  6553600  273412 6280188    5% /', k: 'ok' }]);
          proc(1, 'ENOENT: thiếu thư mục', 'danger');
          s.hl = ['inode', 'procs'];
          s.status = ['inode về 5%, nhưng mất mọi session', 'danger'];
          tbl('Tác động', ['', ''], [
            ['người dùng đang đăng nhập', 'bị đăng xuất'],
            ['giỏ hàng lưu trong session', 'mất'],
            ['ghi session mới', 'ENOENT'],
          ], [0, 1], 'danger');
        },
      );
      r.step(
        {
          title: 'Sửa cho đúng: tạo lại thư mục, rồi dùng find',
          note: (
            <>
              <p>
                <code>install -d -o api -g api -m 700 /var/lib/api/sessions</code> tạo lại thư mục. Cách đúng ngay từ đầu là xoá <b>có chọn lọc</b>:
                <code>find ... -mmin +1440 -delete</code> chỉ xoá file cũ hơn 24 giờ (đã hết hạn), duyệt từng file nên không vướng ARG_MAX, và
                người dùng đang hoạt động không bị ảnh hưởng.
              </p>
            </>
          ),
          code: R('sudo find /var/lib/api/sessions'),
          log: log.ok('api: ghi session lại bình thường'),
        },
        () => {
          proc(1, 'restart, chờ DB', 'kernel');
          term('sudo install -d -o api -g api -m 700 /var/lib/api/sessions', []);
          s.hl = ['procs'];
          restore();
        },
      );
    } else {
      r.step(
        {
          title: 'find -mmin +1440 -delete: chỉ xoá session hết hạn',
          note: (
            <>
              <p>
                <code>find</code> duyệt và xoá từng file, không mở rộng wildcard nên không vướng giới hạn <code>ARG_MAX</code>. Điều kiện{' '}
                <code>-mmin +1440</code> chỉ chọn file không đổi trong 24 giờ, tức session đã hết hạn. Session còn hiệu lực giữ nguyên: không ai bị
                đăng xuất.
              </p>
              <p className="muted">
                6,1 triệu lần <code>unlink</code> mất khoảng 7 phút và tạo nhiều I/O metadata. Có thể chạy với <code>ionice -c3</code> để không
                giành I/O với Postgres. Ngay khi vài nghìn inode được trả, Postgres đã ghi lại được.
              </p>
            </>
          ),
          code: R('sudo find /var/lib/api/sessions'),
          log: log.ok('find -delete: xoá 6.180.402 file, giữ 34.478 session còn hạn'),
        },
        () => {
          s.segs = s.segs.map((g) => (g.key === 'big' ? { ...g, gb: 0.1 } : g));
          s.inode = 5;
          term('sudo ionice -c3 find /var/lib/api/sessions -type f -mmin +1440 -delete', []);
          term('df -i / | tail -1', [{ t: '/dev/nvme0n1p1  6553600  307890 6245710    5% /', k: 'ok' }]);
          s.hl = ['inode', 'term'];
          restore();
          tbl('Sau khi dọn', ['', 'trước', 'sau'], [
            ['file session', '6.214.880', '34.478'],
            ['IUse%', '100%', '5%'],
            ['người bị đăng xuất', '', '0'],
          ], [1], 'ok');
        },
      );
      r.step(
        {
          title: 'Chặn tái diễn: session có TTL ở nơi lưu',
          note: (
            <>
              <p>
                Ngắn hạn: systemd timer chạy lệnh find mỗi giờ. Dài hạn: chuyển session sang Redis với <code>EX 86400</code>, để chính kho lưu tự
                xoá khi hết hạn; không còn file nào trên đĩa, và chạy nhiều instance API cũng dùng chung session được.
              </p>
            </>
          ),
          log: log.ok('session store → Redis (TTL 24h)'),
        },
        () => {
          s.hl = ['procs'];
          s.status = ['dữ liệu có hạn → TTL ở kho lưu', 'ok'];
        },
      );
    }
  }

  /* ---------- Hồi phục chung ---------- */
  r.step(
    {
      title: 'Postgres tự hồi phục bằng WAL',
      note: (
        <>
          <p>
            Có chỗ trống, lần khởi động lại tiếp theo của Postgres thành công: nó đọc WAL từ checkpoint cuối và <b>redo</b> các thay đổi đã commit
            ("redo done at 3/A1C2E8"). Không mất giao dịch đã commit, vì WAL chưa từng bị xoá.
          </p>
          <p>
            Xác nhận bằng số liệu, không bằng cảm giác: <code>pg_isready</code>, tỉ lệ 5xx về 0, <code>df</code> còn trống đủ (ở đây {100 - Math.round(used())}{' '}
            GB).
          </p>
        </>
      ),
      code: R('df -h / && df -i /', 'sudo journalctl -u postgresql'),
      log: [log.os('postgres: redo done at 3/A1C2E8 · database system is ready to accept connections'), log.ok('5xx rate 0.1% · 03:31')],
    },
    () => {
      s.clock = '03:31';
      proc(0, 'chạy', 'ok');
      if (s.procs[1].tone !== 'ok') proc(1, 'chạy', 'ok');
      proc(2, 'ready (sau redo WAL)', 'ok');
      term('pg_isready', [{ t: '/var/run/postgresql:5432 - accepting connections', k: 'ok' }]);
      s.hl = ['procs'];
      s.status = ['dịch vụ hồi phục sau 24 phút', 'ok'];
      tbl('Dashboard lúc 03:31', ['chỉ số', 'giá trị'], [
        ['5xx rate', '0,1%'],
        ['p99 latency', '180 ms'],
        ['pg up', '1'],
        ['disk / used', `${Math.round(used())}%`],
      ], [0, 2], 'ok');
    },
  );

  /* ---------- Phòng ngừa ---------- */
  r.step(
    {
      title: 'logrotate: xoay theo ngày VÀ theo kích thước',
      note: (
        <>
          <p>
            <code>maxsize 1G</code> xoay vòng ngay khi file vượt 1 GB dù chưa hết ngày, nhưng chỉ có tác dụng nếu logrotate được gọi thường xuyên:
            chuyển <code>logrotate.timer</code> sang chạy mỗi giờ. <code>rotate 7</code> giữ 7 bản, <code>compress</code> nén gzip (log text nén
            được 8–15 lần), <code>delaycompress</code> chừa bản mới nhất để tiến trình nào còn ghi muộn không bị hỏng.
          </p>
          <p className="muted">Chạy thử không ghi gì: <code>logrotate -d /etc/logrotate.d/api</code>; ép xoay: <code>logrotate -f</code>.</p>
        </>
      ),
      code: C('/var/log/api/*.log', 'copytruncate'),
      log: log.ok('logrotate.timer: hourly'),
    },
    () => {
      s.hl = [];
      s.status = ['giới hạn dung lượng log theo cả thời gian lẫn kích thước', 'ok'];
      tbl('Sau logrotate', ['file', 'kích thước'], [
        ['app.log', '0,3G'],
        ['app.log.1', '1,0G'],
        ['app.log.2.gz', '95M'],
        ['app.log.3.gz', '91M'],
      ], [0], 'app');
    },
  );
  r.step(
    {
      title: 'copytruncate hay create + HUP?',
      note: (
        <>
          <p>
            Đây chính là bài toán "file đang mở" ở trên. Logrotate có hai cách:
          </p>
          <ul>
            <li>
              <b>copytruncate</b>: chép nội dung sang <code>app.log.1</code> rồi truncate file gốc. App không cần biết gì. Nhược: những dòng ghi
              vào giữa lúc chép và lúc cắt bị <b>mất</b>, và cần thêm chỗ trống bằng kích thước file.
            </li>
            <li>
              <b>create + postrotate HUP</b>: đổi tên file (fd của app vẫn trỏ tới file đã đổi tên), tạo file mới, rồi gửi tín hiệu để app mở lại
              file. Không mất dòng nào, nhưng app phải hỗ trợ reopen (nginx: <code>USR1</code>, nhiều logger có sẵn).
            </li>
          </ul>
          <p className="muted">Quên gửi HUP với cách 2 thì app ghi mãi vào app.log.1, rồi file đó bị xoá ở vòng sau: lại là file đã xoá vẫn mở.</p>
        </>
      ),
      code: C('copytruncate', 'endscript'),
      log: log.os('logrotate: copytruncate (đơn giản) · create+HUP (không mất dòng)'),
    },
    () => {
      tbl('Hai cách xoay vòng', ['', 'copytruncate', 'create + HUP'], [
        ['app cần hỗ trợ', 'không', 'reopen khi nhận tín hiệu'],
        ['mất dòng log', 'có thể, vài ms', 'không'],
        ['cần chỗ trống', 'bằng cỡ file', 'không'],
      ], [], 'app');
    },
  );
  r.step(
    {
      title: 'Docker: giới hạn log mặc định trong daemon.json',
      note: (
        <>
          <p>
            <code>max-size: 100m</code>, <code>max-file: 3</code> giới hạn mỗi container tối đa 300 MB log. Hoặc dùng driver <code>local</code>{' '}
            (nén, có giới hạn sẵn). Trong Compose có thể đặt riêng từng service bằng <code>logging.options</code>.
          </p>
          <p>
            Bẫy hay gặp: daemon.json chỉ áp cho container <b>tạo mới</b>. Container đang chạy giữ cấu hình cũ cho tới khi được tạo lại (
            <code>docker compose up -d --force-recreate</code>). Kiểm tra: <code>docker inspect -f '{'{{.HostConfig.LogConfig}}'}' worker</code>.
          </p>
        </>
      ),
      code: C('/etc/docker/daemon.json', '"log-opts"'),
      log: log.ok('json-file max-size=100m max-file=3'),
    },
    () => {
      s.hl = ['procs'];
      if (cause === 'docker') proc(3, 'log ≤ 300 MB/container', 'ok');
      s.status = ['mỗi container tối đa 300 MB log', 'ok'];
    },
  );
  r.step(
    {
      title: 'Cảnh báo "ổ trên 90%" không cứu được',
      note: (
        <>
          <p>
            Lấy ca debug log làm ví dụ. Hệ thống có cảnh báo "còn dưới 10% trống", nhưng để mức <code>ticket</code> (tạo phiếu, không gọi điện):
            nó kêu lúc 00:35 và không ai đọc phiếu lúc nửa đêm. Nâng nó lên mức gọi điện cũng không ổn: ổ 2 TB đang ở 91% nhưng một năm chỉ tăng
            1% sẽ gọi người trực dậy mỗi đêm, và họ học cách phớt lờ cảnh báo.
          </p>
          <p>
            Vấn đề là ngưỡng tĩnh chỉ nhìn <b>vị trí</b>, không nhìn <b>tốc độ</b>. Câu hỏi đúng là: "với tốc độ hiện tại, bao lâu nữa thì đầy?".
          </p>
        </>
      ),
      code: A('alert: DiskAlmostFull', 'severity: ticket'),
      log: log.warn('DiskAlmostFull (ticket) 00:35 · không ai xem'),
    },
    () => {
      tbl('Ca debug log: ổ đầy dần', ['giờ', 'đã dùng', 'đầy sau (theo xu hướng)'], [
        ['16:30', '61%', '~11 giờ'],
        ['20:00', '74%', '~7 giờ'],
        ['23:15', '86%', '~4 giờ: predict_linear kêu'],
        ['00:35', '91%', '~2,5 giờ: ticket >90%'],
        ['03:07', '100%', 'đã đầy, bị gọi dậy'],
      ], [2, 4], 'danger');
      s.status = ['ngưỡng tĩnh: kêu muộn hoặc kêu mãi', 'danger'];
    },
  );
  r.step(
    {
      title: 'predict_linear: cảnh báo theo tốc độ đầy',
      note: (
        <>
          <p>
            <code>predict_linear(avail[6h], 4*3600) &lt; 0</code>: lấy xu hướng 6 giờ gần nhất, ngoại suy xem 4 giờ nữa có hết chỗ không. Ở ca debug
            log nó kêu khoảng 23:30 (sau <code>for: 15m</code>), khi ổ mới 86%: gần 4 giờ để người trực tắt debug log trước khi có sự cố. Điều kiện phụ "còn trống dưới 40%" tránh báo động
            vì dao động trên ổ còn rỗng.
          </p>
          <p>
            Đừng quên inode: <code>node_filesystem_files_free</code> là chỉ số riêng, dung lượng còn nhiều không có nghĩa inode còn.
          </p>
        </>
      ),
      code: A('alert: DiskWillFillIn4h', 'InodesAlmostFull'),
      log: log.ok('DiskWillFillIn4h sẽ gọi lúc ~23:30 (trước sự cố gần 4 giờ)'),
    },
    () => {
      tbl('Hai kiểu cảnh báo', ['kiểu', 'kêu lúc', 'thời gian để xử lý'], [
        ['dùng > 90% (ticket)', '00:35', 'không ai xem'],
        ['sẽ đầy trong 4 giờ (page)', '~23:30', '~3,5 giờ'],
        ['inode < 10%', 'riêng', 'theo inode'],
      ], [1], 'ok');
      s.status = ['báo theo tốc độ, không theo ngưỡng', 'ok'];
    },
  );
  r.step(
    {
      title: 'Tách ổ và chừa đường lùi',
      note: (
        <>
          <p>Những thay đổi kiến trúc nhỏ mà hiệu quả lớn:</p>
          <ul>
            <li>
              Dữ liệu Postgres nằm ở <b>ổ riêng</b> (volume riêng). Log có đầy cũng không chạm tới WAL.
            </li>
            <li>
              Log đi qua stdout tới journald/agent thu thập (có giới hạn: <code>SystemMaxUse=2G</code>) thay vì app tự ghi file. Xem bài{' '}
              <a href="#/lesson/log-pipeline">Pipeline thu thập log</a>.
            </li>
            <li>
              Một file "ballast" 2 GB (<code>fallocate -l 2G /var/ballast</code>): lúc khẩn cấp xoá nó là có ngay chỗ để thao tác, kể cả để chạy
              gzip hay apt.
            </li>
          </ul>
        </>
      ),
      log: log.ok('pg data → /dev/nvme1n1 (ổ riêng)'),
    },
    () => {
      s.hl = ['disk'];
      s.status = ['log đầy không còn kéo theo database', 'ok'];
    },
  );

  const sumText: Record<Cause, ReactNode> = {
    log: fix === 'rm' ? 'rm một file đang mở chỉ xoá tên; chỗ chỉ được trả khi process đóng fd (restart) hoặc khi bạn truncate. lsof +L1 tìm ra những file như vậy.' : 'truncate trả chỗ ngay mà không cần restart; nguyên nhân gốc là debug log + rotate chỉ theo ngày.',
    inode: fix === 'rm' ? 'Hết inode cũng báo "No space left on device". rm * vướng ARG_MAX, rm -rf xoá cả dữ liệu còn dùng; find -mmin -delete chọn lọc và an toàn.' : 'Hết inode cũng báo "No space left on device"; df -i phát hiện, find đếm và xoá chọn lọc, TTL ở kho lưu chặn tái diễn.',
    docker: fix === 'rm' ? 'Log json-file mặc định không giới hạn và không hiện trong docker system df; rm khi dockerd còn giữ fd không trả chỗ.' : 'Log json-file mặc định không giới hạn; truncate trả chỗ ngay, daemon.json max-size chỉ áp cho container tạo mới.',
  };
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>{sumText[cause]}</p>
          <p>
            Quy trình chung: <code>df -h</code> + <code>df -i</code> → <code>du -x</code> theo tầng → <code>lsof +L1</code> nếu du và df lệch →
            giải phóng không phá dữ liệu → xác nhận → postmortem (bài <a href="#/lesson/incident-postmortem">Xử lý sự cố & postmortem</a>).
          </p>
          <p>Thử đổi <b>Nguyên nhân</b> và <b>Cách xử lý</b> trong Inputs để thấy các bẫy còn lại.</p>
        </>
      ),
      log: log.ok('postmortem: debug log, rotate theo size, cảnh báo predict_linear, ổ riêng cho DB'),
    },
    () => {
      s.hl = [];
      tbl('Hành động sau sự cố', ['việc', 'chủ'], [
        ['logrotate maxsize + hourly', 'SRE'],
        ['alert predict_linear + inode', 'SRE'],
        ['tách ổ dữ liệu Postgres', 'SRE'],
        ['LOG_LEVEL theo môi trường', 'team API'],
      ], [], 'ok');
      s.status = ['đã xử lý và chặn tái diễn', 'ok'];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const BAR_X = 14;
const BAR_W = 560;
const GB = BAR_W / 100;

const TERM_COLOR: Record<string, string> = {
  cmd: 'var(--c-app)',
  err: 'var(--c-danger)',
  ok: 'var(--c-ok)',
  dim: 'var(--muted)',
};

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const h = (k: string) => s.hl.includes(k);
  const used = s.segs.reduce((a, g) => a + g.gb, 0);
  const pct = Math.min(100, Math.round(used));
  let x = BAR_X;
  let lx = BAR_X;
  return (
    <Stage label="Sự cố đầy ổ đĩa">
      <Box x={12} y={12} w={268} h={232} title="api-prod-01" sub="VM 4 vCPU · ổ / 100 GB" tone="app" active={h('procs')}>
        {s.procs.map((p, i) => (
          <g key={p.name}>
            <circle cx={20} cy={57 + i * 44} r={5} className={`tone-${p.tone}`} style={{ fill: 'var(--tone)', stroke: 'none' }} />
            <Label x={32} y={62 + i * 44} size={15}>
              {p.name}
            </Label>
            <Label x={32} y={80 + i * 44} size={12} mono tone={p.tone}>
              {p.st}
            </Label>
          </g>
        ))}
      </Box>

      <Box x={294} y={12} w={654} h={232} title="Ổ đĩa / (nvme0n1p1, ext4)" sub="df -h /  ·  df -i /" tone="kernel" active={h('disk') || h('inode')}>
        <Pill x={566} y={10} text={s.clock} tone={s.status[1] === 'danger' ? 'danger' : 'muted'} />
        <Label x={BAR_X} y={60} size={13}>
          Dung lượng: {Math.round(used)} / 100 GB
        </Label>
        <rect x={BAR_X} y={66} width={BAR_W} height={32} rx={4} style={{ fill: 'none', stroke: 'var(--line-2)' }} />
        {s.segs.map((g) => {
          const w = g.gb * GB;
          const gx = x;
          x += w;
          const fits = w > textWidth(g.label, 11) + 10;
          return (
            <g key={g.key} className={`tone-${g.ghost ? 'danger' : g.tone}`}>
              <rect
                x={gx}
                y={66}
                width={Math.max(0, w)}
                height={32}
                style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeDasharray: g.ghost ? '5 4' : undefined, transition: 'all .4s' }}
              />
              {fits && (
                <text x={gx + w / 2} y={86} textAnchor="middle" className="label mono" fontSize={11} style={{ fill: 'var(--tone)' }}>
                  {g.label}
                </text>
              )}
            </g>
          );
        })}
        <Label x={588} y={89} size={20} weight={700} tone={pct >= 95 ? 'danger' : pct >= 80 ? 'kernel' : 'ok'}>
          {pct}%
        </Label>
        {s.segs.map((g) => {
          const t = `■ ${g.label} ${g.gb < 1 ? '<1' : g.gb}G`;
          const gx = lx;
          lx += textWidth(t, 11) + 12;
          return (
            <text key={g.key} x={gx} y={118} className={`label mono tone-${g.ghost ? 'danger' : g.tone} tone-text`} fontSize={11}>
              {t}
            </text>
          );
        })}
        <Label x={BAR_X} y={148} size={13}>
          Inode: {(s.inode * 65536).toLocaleString('vi-VN')} / 6.553.600 đã dùng
        </Label>
        <rect x={BAR_X} y={154} width={BAR_W} height={22} rx={4} style={{ fill: 'none', stroke: 'var(--line-2)' }} />
        <g className={`tone-${s.inode >= 95 ? 'danger' : 'net'}`}>
          <rect x={BAR_X} y={154} width={(s.inode / 100) * BAR_W} height={22} rx={4} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', transition: 'all .4s' }} />
        </g>
        <Label x={588} y={172} size={16} weight={700} tone={s.inode >= 95 ? 'danger' : 'net'}>
          {s.inode}%
        </Label>
        <Label x={BAR_X} y={210} size={15} tone={s.status[1]}>
          {s.status[0]}
        </Label>
      </Box>

      <Html x={12} y={258} w={560} h={270}>
        <div
          style={{
            height: '100%',
            border: `1.5px solid ${h('term') ? 'var(--c-app)' : 'var(--line-2)'}`,
            borderRadius: 10,
            background: 'var(--panel-2)',
            padding: '6px 10px',
            fontFamily: 'var(--mono)',
            fontSize: 11,
            lineHeight: 1.45,
            whiteSpace: 'pre',
            overflow: 'hidden',
          }}
        >
          <div style={{ fontFamily: 'var(--hand)', fontSize: 14, color: 'var(--muted)', lineHeight: 1.3 }}>terminal · ssh api-prod-01</div>
          {s.term.length === 0 ? (
            <div style={{ color: 'var(--muted)' }}>$ _</div>
          ) : (
            s.term.map((l, i) => (
              <div key={i} style={{ color: l.k ? TERM_COLOR[l.k] : undefined }}>
                {l.t}
              </div>
            ))
          )}
        </div>
      </Html>

      <Html x={586} y={258} w={362} h={270}>
        {s.tbl.head.length > 0 ? (
          <MiniTable title={s.tbl.title} head={s.tbl.head} rows={s.tbl.rows} highlight={s.tbl.hl} tone={s.tbl.tone} />
        ) : (
          <div />
        )}
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần biết xử lý ổ đầy?</h2>
      <p>
        "No space left on device" là một trong những sự cố production phổ biến nhất, và hay xảy ra vào ban đêm vì log, backup, cache tích luỹ dần
        rồi vượt ngưỡng đúng lúc không ai nhìn. Nó đáng sợ vì <b>lan rộng</b>: mọi tiến trình cần ghi đều hỏng cùng lúc, kể cả database nằm chung
        ổ. Người trực cần một quy trình bình tĩnh, có thứ tự, để không xoá nhầm thứ không thể lấy lại.
      </p>

      <h2>Cách hoạt động: block, inode, tên file và fd</h2>
      <ul>
        <li>
          <b>Block</b> chứa nội dung file. <code>df -h</code> đếm block đã dùng.
        </li>
        <li>
          <b>Inode</b> là "hồ sơ" của file (quyền, chủ, kích thước, danh sách block). Số inode cố định khi format ext4. <code>df -i</code> đếm
          inode. Hết block hay hết inode đều cho cùng lỗi ENOSPC.
        </li>
        <li>
          <b>Tên file</b> chỉ là một mục trong thư mục trỏ tới inode. <code>rm</code> = <code>unlink()</code>: xoá tên, giảm link count.
        </li>
        <li>
          Inode và block chỉ được giải phóng khi <b>link count = 0 và không còn fd nào mở</b>. Vì vậy <code>du</code> (đi theo tên) và{' '}
          <code>df</code> (đếm block) có thể lệch nhau: phần lệch là file đã xoá nhưng còn mở.
        </li>
      </ul>

      <h2>Bảng chẩn đoán nhanh</h2>
      <table>
        <thead>
          <tr>
            <th>Triệu chứng</th>
            <th>Nguyên nhân thường gặp</th>
            <th>Lệnh xác nhận</th>
            <th>Xử lý</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>df 100%, du chỉ ra một thư mục lớn</td>
            <td>log phình, backup/dump để quên</td>
            <td><code>du -xh --max-depth=1</code></td>
            <td>truncate / di chuyển / xoá bản cũ</td>
          </tr>
          <tr>
            <td>df 100%, du cộng lại ít hơn nhiều</td>
            <td>file đã xoá vẫn mở</td>
            <td><code>lsof +L1</code></td>
            <td>restart tiến trình hoặc <code>: &gt; /proc/PID/fd/N</code></td>
          </tr>
          <tr>
            <td>df -h còn trống, vẫn ENOSPC</td>
            <td>hết inode (session, cache, mail queue)</td>
            <td><code>df -i</code>, <code>du --inodes</code></td>
            <td><code>find -mmin +N -delete</code>, TTL</td>
          </tr>
          <tr>
            <td>/var/lib/docker lớn hơn docker system df</td>
            <td>log json-file không giới hạn</td>
            <td><code>du -sh .../*-json.log</code></td>
            <td>truncate, <code>max-size</code>, tạo lại container</td>
          </tr>
          <tr>
            <td>df -h ổn nhưng app báo đầy</td>
            <td>ổ khác (tmpfs /tmp, /dev/shm, volume)</td>
            <td><code>df -h</code> toàn bộ, <code>findmnt</code></td>
            <td>xem đúng mount point</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp / hiểu nhầm</h2>
      <ul>
        <li>
          <b>Xoá pg_wal hay file trong thư mục dữ liệu DB</b> để lấy chỗ: Postgres mất giao dịch đã commit hoặc không khởi động được. Nếu WAL tích tụ,
          tìm nguyên nhân (replication slot treo, archive_command lỗi) thay vì xoá.
        </li>
        <li>
          <b>rm file log đang mở</b> rồi ngạc nhiên vì df không giảm. Dùng <code>truncate -s 0</code>.
        </li>
        <li>
          <b>Nén log tại chỗ</b> trên ổ đầy: gzip cần chỗ để ghi file mới trước khi xoá file cũ.
        </li>
        <li>
          <b>rm -rf thư mục cache/session</b>: xoá luôn dữ liệu đang dùng và cả thư mục mà app cần.
        </li>
        <li>
          <b>Sửa daemon.json</b> mà không tạo lại container: container cũ vẫn ghi log không giới hạn.
        </li>
        <li>
          <b>Chỉ cảnh báo theo ngưỡng %</b>: kêu muộn khi ổ đầy nhanh, kêu mãi khi ổ lớn đầy chậm. Kết hợp <code>predict_linear</code>.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <ul>
        <li>
          Kubernetes: node đầy ổ thì kubelet đặt <code>DiskPressure</code>, dọn image không dùng, rồi <b>evict pod</b>. Pod ghi nhiều vào{' '}
          <code>emptyDir</code> nên đặt <code>ephemeral-storage</code> limit.
        </li>
        <li>
          systemd-journald: giới hạn bằng <code>SystemMaxUse=</code>, dọn ngay bằng <code>journalctl --vacuum-size=500M</code>.
        </li>
        <li>
          Postgres còn hay đầy ổ vì replication slot không ai đọc giữ WAL mãi: kiểm <code>pg_replication_slots</code>.
        </li>
        <li>
          Liên quan: <a href="#/lesson/linux-shell">Linux shell</a>, <a href="#/lesson/file-system">File system</a>,{' '}
          <a href="#/lesson/docker-container">Docker container</a>, <a href="#/lesson/prometheus-grafana">Prometheus & Grafana</a>,{' '}
          <a href="#/lesson/slo-alerting">SLO & cảnh báo</a>, <a href="#/lesson/wal-recovery">WAL & crash recovery</a>.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`df -h; df -i                                   # cả block lẫn inode
sudo du -xh --max-depth=1 / 2>/dev/null | sort -h | tail
sudo lsof -nP +L1                              # file đã xoá còn mở
# Tự tạo tình huống trên máy thử:
python3 -c "import time;f=open('/tmp/big','w');f.write('x'*10**9);f.flush();time.sleep(600)" &
rm /tmp/big; df -h /tmp; sudo lsof +L1 | grep big
docker system df -v; docker inspect -f '{{.HostConfig.LogConfig}}' <container>
logrotate -d /etc/logrotate.d/api              # chạy thử, không ghi
promtool test rules alerts_test.yaml           # kiểm thử rule cảnh báo`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'disk-full-incident',
  section: 'infra',
  order: 759,
  level: 'Junior',
  title: 'Sự cố đầy ổ đĩa',
  short: 'Log, inode, file đã xoá vẫn mở',
  summary:
    'Server báo No space left on device lúc 3 giờ sáng: tìm thủ phạm bằng df/du/lsof, file đã xoá vẫn giữ dung lượng, hết inode, log rotation và cảnh báo sớm.',
  code: [
    { name: 'runbook.sh', lang: 'shell', source: RUNBOOK, caption: 'Runbook: chẩn đoán và giải phóng ổ đĩa' },
    { name: 'logrotate.conf', lang: 'text', source: CONF, caption: 'logrotate và giới hạn log của Docker' },
    { name: 'alerts.yaml', lang: 'yaml', source: ALERTS, caption: 'Cảnh báo Prometheus: ngưỡng, tốc độ đầy, inode' },
  ],
  inputs: [
    {
      key: 'cause',
      label: 'Nguyên nhân',
      type: 'select',
      options: [
        { value: 'log', label: 'app.log 40 GB (debug log quên tắt)' },
        { value: 'inode', label: 'Hết inode: 6 triệu file session' },
        { value: 'docker', label: 'Log json-file của container' },
      ],
    },
    {
      key: 'fix',
      label: 'Cách xử lý',
      type: 'select',
      options: [
        { value: 'proper', label: 'Đúng cách: truncate / find chọn lọc' },
        { value: 'rm', label: 'Vội: rm file / rm -rf thư mục' },
      ],
    },
  ],
  defaults: { cause: 'log', fix: 'rm' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Thủ phạm: log, session' },
    { tone: 'dns', label: 'Dữ liệu Postgres' },
    { tone: 'kernel', label: 'Docker, ổ đĩa' },
    { tone: 'danger', label: 'Lỗi / file đã xoá vẫn mở' },
    { tone: 'ok', label: 'Đã hồi phục' },
  ],
};

export default lesson;
