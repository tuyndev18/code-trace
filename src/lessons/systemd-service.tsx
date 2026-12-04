import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Proc = 'running' | 'crashed' | 'restarting' | 'down' | 'failed' | 'stopping' | 'starting';
type Mark = 'bad' | 'good' | 'hl' | undefined;
type TermKind = 'cmd' | 'out' | 'err' | 'ok';

interface S {
  mgr: 'bash' | 'systemd';
  proc: Proc;
  pid: number | null;
  user: string;
  clock: string;
  restarts: number;
  fds: number;
  fdLimit: number;
  errors: number;
  inflight: number;
  down: string;
  cardTitle: string;
  card: { text: string; mark?: Mark }[];
  term: { text: string; kind: TermKind }[];
}

const UNIT = `[Unit]
Description=Orders API
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=60
StartLimitBurst=5

[Service]
Type=simple
User=app
Group=app
WorkingDirectory=/opt/orders-api
EnvironmentFile=/etc/orders-api/env
ExecStart=/opt/orders-api/bin/api --port 8080
Restart=on-failure
RestartSec=2
LimitNOFILE=65536
KillSignal=SIGTERM
TimeoutStopSec=30
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/var/lib/orders-api
PrivateTmp=true

[Install]
WantedBy=multi-user.target
`;

const OPS = `# Cách cũ: chạy tay, sống nhờ may mắn
nohup ./bin/api --port 8080 > app.log 2>&1 &

# Cài service
sudo useradd --system --no-create-home --shell /usr/sbin/nologin app
sudo cp api.service /etc/systemd/system/orders-api.service
sudo systemctl daemon-reload
sudo systemctl enable --now orders-api
systemctl status orders-api

# Xem log (stdout/stderr của app đi vào journald)
journalctl -u orders-api -f
journalctl -u orders-api --since "10 min ago" -p err

# Kiểm chứng cấu hình thật đang áp dụng
systemctl show orders-api -p Restart,LimitNOFILE,TimeoutStopUSec
cat /proc/$(systemctl show -p MainPID --value orders-api)/limits | grep 'open files'
systemd-analyze verify /etc/systemd/system/orders-api.service
systemd-analyze security orders-api

# Deploy: dừng mềm rồi chạy bản mới
sudo systemctl restart orders-api
systemctl list-units --failed
`;

const SCEN_LABEL: Record<string, string> = {
  crash: 'App crash lúc 14:20',
  reboot: 'VM reboot lúc 03:10',
  fdlimit: 'Flash sale: 1.500 kết nối',
  deploy: 'Deploy bản mới',
};

const T = (text: string, kind: TermKind = 'out') => ({ text, kind });

/* ---------------- Mô phỏng ---------------- */

function build(inputs: Record<string, unknown>) {
  const scen = String(inputs.scenario ?? 'crash');
  const right = String(inputs.mode ?? 'wrong') === 'right';

  const r = recorder<S>({
    mgr: 'bash',
    proc: 'running',
    pid: 4211,
    user: 'deploy',
    clock: '09:12',
    restarts: 0,
    fds: 38,
    fdLimit: 1024,
    errors: 0,
    inflight: 3,
    down: '0 s',
    cardTitle: 'Cách đang chạy',
    card: [
      { text: '$ ssh deploy@orders-01' },
      { text: '$ cd ~/orders-api' },
      { text: '$ nohup ./bin/api --port 8080 \\', mark: 'hl' },
      { text: '    > app.log 2>&1 &', mark: 'hl' },
      { text: '[1] 4211' },
      { text: '$ exit' },
    ],
    term: [T('$ ps -o pid,ppid,user,cmd -p 4211', 'cmd'), T('  PID  PPID USER     CMD'), T(' 4211     1 deploy   ./bin/api --port 8080')],
  });

  /* ---- 1. Cách cũ ---- */
  r.step({
    title: 'Cách cũ: nohup … &',
    note: (
      <>
        <p>
          Team mới có một VM, API Go đã build xong. Ai đó SSH vào, chạy <code>nohup ./bin/api &</code> rồi thoát. <code>nohup</code> chặn
          SIGHUP nên tiến trình không chết khi đóng SSH; <code>&</code> đẩy nó ra nền. Sau khi shell thoát, tiến trình mồ côi được PID 1 nhận
          nuôi (PPID = 1).
        </p>
        <p>Chạy được, demo được. Nhưng không có ai <b>trông</b> tiến trình này.</p>
      </>
    ),
    code: 'ops.sh:1-2',
    log: log.app('api: listening on :8080 (pid 4211, user deploy)'),
  });

  r.step(
    {
      title: 'Ai bật lại nó khi có chuyện?',
      note: (
        <>
          <p>Năm câu hỏi mà <code>nohup</code> không trả lời được:</p>
          <ul>
            <li>VM reboot (vá kernel lúc 3 giờ sáng): không ai chạy lại lệnh.</li>
            <li>App panic: tiến trình biến mất, không ai khởi động lại.</li>
            <li>Giới hạn file mở kế thừa từ shell SSH, thường là 1024.</li>
            <li>Log ghi vào <code>app.log</code> lớn mãi, không xoay vòng, không lọc theo thời gian.</li>
            <li>Chạy bằng user cá nhân <code>deploy</code> (có sudo): app bị chiếm quyền là mất cả máy.</li>
          </ul>
          <p>
            Trên VM Linux hiện đại, người trông nom là <b>systemd</b> (PID 1). Ta mô tả service bằng một <b>unit file</b>, systemd lo phần còn lại.
          </p>
        </>
      ),
      code: 'ops.sh:2',
      log: log.warn('không có supervisor: crash/reboot = mất dịch vụ'),
    },
    (s) => {
      s.term = [
        T('$ cat /proc/4211/limits | grep "open files"', 'cmd'),
        T('Max open files            1024                 524288               files', 'err'),
        T('$ ls -lh ~/orders-api/app.log', 'cmd'),
        T('-rw-rw-r-- 1 deploy deploy 7.9G Dec  4 09:12 app.log', 'err'),
      ];
    },
  );

  /* ---- 2. Unit file ---- */
  r.step(
    {
      title: 'User hệ thống riêng, không đăng nhập được',
      note: (
        <>
          <p>
            Bước đầu tiên: tạo user <code>app</code> không có shell, không có home, không có sudo. App chỉ cần đọc thư mục code và ghi vào{' '}
            <code>/var/lib/orders-api</code>. Nếu có lỗ hổng RCE, kẻ tấn công chỉ có quyền của <code>app</code>, không phải root.
          </p>
          <p className="muted">Cổng 8080 &gt; 1024 nên không cần root để bind. Cần cổng 80/443 thì để Nginx/LB đứng trước.</p>
        </>
      ),
      code: 'ops.sh:5',
      log: log.os('useradd: system user app (uid 998), shell /usr/sbin/nologin'),
    },
    (s) => {
      s.cardTitle = 'orders-api.service';
      s.card = [
        { text: '[Service]' },
        { text: 'User=app', mark: 'good' },
        { text: 'Group=app', mark: 'good' },
      ];
      s.term = [T('$ id app', 'cmd'), T('uid=998(app) gid=998(app) groups=998(app)')];
    },
  );

  r.step(
    {
      title: '[Unit]: chạy sau khi mạng sẵn sàng',
      note: (
        <>
          <p>
            <code>After=</code> chỉ nói <b>thứ tự</b>, <code>Wants=</code> mới <b>kéo</b> target đó vào lúc boot. Cần cả hai.{' '}
            <code>network.target</code> chỉ nghĩa là dịch vụ mạng đã được khởi động, chưa chắc có IP hay DNS.{' '}
            <code>network-online.target</code> chờ tới khi mạng thật sự dùng được.
          </p>
          <p>
            <code>StartLimitBurst=5</code> trong <code>StartLimitIntervalSec=60</code>: khởi động lại quá 5 lần trong 60 giây thì systemd thôi
            thử và đánh dấu <code>failed</code>. Không có cái phanh này, một lỗi cấu hình làm app chết ngay sẽ quay vòng vô hạn.
          </p>
        </>
      ),
      code: 'api.service:1-6',
    },
    (s) => {
      s.card = [
        { text: '[Unit]' },
        { text: 'Description=Orders API' },
        { text: 'After=network-online.target', mark: 'hl' },
        { text: 'Wants=network-online.target', mark: 'hl' },
        { text: 'StartLimitIntervalSec=60', mark: 'hl' },
        { text: 'StartLimitBurst=5', mark: 'hl' },
      ];
    },
  );

  r.step(
    {
      title: '[Service]: chạy gì, ở đâu, với biến môi trường nào',
      note: (
        <>
          <p>
            <code>ExecStart</code> phải là đường dẫn tuyệt đối và chạy ở <b>tiền cảnh</b>. Không thêm <code>&</code>, không tự daemonize: với{' '}
            <code>Type=simple</code>, systemd coi tiến trình nó vừa fork là tiến trình chính. Nếu tiến trình đó thoát ngay vì đã tự đẩy mình ra
            nền, systemd tưởng service đã chết.
          </p>
          <p>
            <code>EnvironmentFile</code> đọc <code>DATABASE_URL=…</code> từ file riêng, chủ sở hữu root, quyền <code>600</code>. Không nhét bí mật
            vào <code>Environment=</code> trong unit, vì <code>systemctl show</code> ai cũng đọc được.
          </p>
        </>
      ),
      code: 'api.service:8-14',
    },
    (s) => {
      s.card = [
        { text: '[Service]' },
        { text: 'Type=simple' },
        { text: 'User=app' },
        { text: 'WorkingDirectory=/opt/orders-api', mark: 'hl' },
        { text: 'EnvironmentFile=/etc/orders-api/env', mark: 'hl' },
        { text: 'ExecStart=/opt/orders-api/bin/api --port 8080', mark: 'hl' },
      ];
      s.term = [T('$ sudo ls -l /etc/orders-api/env', 'cmd'), T('-rw------- 1 root root 212 Dec  4 09:20 /etc/orders-api/env')];
    },
  );

  r.step(
    {
      title: 'Restart, giới hạn fd, dừng mềm',
      note: (
        <>
          <p>
            <code>Restart=on-failure</code>: chạy lại khi app thoát mã khác 0, bị signal giết, hay timeout. Thoát sạch (mã 0) thì không chạy lại.{' '}
            <code>RestartSec=2</code> chờ 2 giây giữa các lần, tránh dồn dập vào DB.
          </p>
          <p>
            <code>LimitNOFILE=65536</code>: mỗi kết nối TCP là một file descriptor. <code>TimeoutStopSec=30</code>: khi dừng, systemd gửi
            SIGTERM rồi chờ tối đa 30 giây cho app xử lý nốt request trước khi SIGKILL.
          </p>
        </>
      ),
      code: 'api.service:15-19',
    },
    (s) => {
      s.card = [
        { text: 'Restart=on-failure', mark: 'hl' },
        { text: 'RestartSec=2', mark: 'hl' },
        { text: 'LimitNOFILE=65536', mark: 'hl' },
        { text: 'KillSignal=SIGTERM', mark: 'hl' },
        { text: 'TimeoutStopSec=30', mark: 'hl' },
      ];
    },
  );

  r.step(
    {
      title: 'daemon-reload, enable --now',
      note: (
        <>
          <p>
            Sửa file unit xong phải <code>daemon-reload</code>, nếu không systemd vẫn dùng bản cũ trong bộ nhớ (status sẽ cảnh báo "unit file
            changed on disk").
          </p>
          <p>
            <code>enable</code> tạo symlink vào <code>multi-user.target.wants/</code> theo dòng <code>WantedBy</code>: lần boot sau service tự
            chạy. <code>--now</code> chạy luôn bây giờ. Chỉ <code>start</code> mà quên <code>enable</code> là lỗi rất hay gặp.
          </p>
        </>
      ),
      code: 'ops.sh:6-8',
      log: [log.os('Created symlink multi-user.target.wants/orders-api.service'), log.ok('Started orders-api.service - Orders API.')],
    },
    (s) => {
      s.mgr = 'systemd';
      s.pid = 5120;
      s.user = 'app';
      s.fds = 21;
      s.fdLimit = 65536;
      s.card = [
        { text: '[Install]' },
        { text: 'WantedBy=multi-user.target', mark: 'hl' },
      ];
      s.term = [
        T('$ sudo kill 4211   # dừng bản nohup cũ', 'cmd'),
        T('$ sudo systemctl daemon-reload', 'cmd'),
        T('$ sudo systemctl enable --now orders-api', 'cmd'),
        T('Created symlink /etc/systemd/system/multi-user.target.wants/orders-api.service', 'ok'),
      ];
    },
  );

  r.step(
    {
      title: 'systemctl status: một màn hình, đủ thông tin',
      note: (
        <>
          <p>
            Trạng thái, PID chính, bộ nhớ, CPU đã dùng, và <b>cgroup</b>: mọi tiến trình con app sinh ra đều nằm trong cgroup đó. Khi dừng,
            systemd giết cả nhóm, không để sót tiến trình con mồ côi như với <code>nohup</code>.
          </p>
          <p className="muted">Mười dòng log cuối hiện ngay dưới, không cần tìm file log ở đâu.</p>
        </>
      ),
      code: 'ops.sh:9',
    },
    (s) => {
      s.term = [
        T('$ systemctl status orders-api', 'cmd'),
        T('● orders-api.service - Orders API', 'ok'),
        T('     Loaded: loaded (/etc/systemd/system/orders-api.service; enabled; preset: enabled)'),
        T('     Active: active (running) since Thu 2026-12-04 09:21:07 +07; 12s ago', 'ok'),
        T('   Main PID: 5120 (api)'),
        T('     Memory: 41.3M · CPU: 182ms'),
        T('     CGroup: /system.slice/orders-api.service └─5120 /opt/orders-api/bin/api --port 8080'),
      ];
    },
  );

  r.step(
    {
      title: 'journalctl: log theo service, theo thời gian, theo mức',
      note: (
        <>
          <p>
            App chỉ việc ghi ra stdout/stderr. journald gắn nhãn unit, thời gian, PID và tự xoay vòng theo dung lượng (
            <code>SystemMaxUse=</code> trong journald.conf). Lọc nhanh: <code>-u</code> theo service, <code>--since</code> theo thời gian,{' '}
            <code>-p err</code> theo mức, <code>-f</code> để bám đuôi.
          </p>
          <p className="muted">
            Muốn đẩy log về hệ thống tập trung (Loki, Elasticsearch) thì agent đọc journald. Xem <a href="#/lesson/log-pipeline">Đường ống log</a>.
          </p>
        </>
      ),
      code: 'ops.sh:12-13',
    },
    (s) => {
      s.clock = '09:22';
      s.term = [
        T('$ journalctl -u orders-api --since "10 min ago"', 'cmd'),
        T('Dec 04 09:21:07 orders-01 systemd[1]: Started orders-api.service - Orders API.'),
        T('Dec 04 09:21:07 orders-01 api[5120]: db pool ready (10 conns) host=db.internal'),
        T('Dec 04 09:21:07 orders-01 api[5120]: listening on :8080'),
        T('Dec 04 09:21:31 orders-01 api[5120]: GET /orders/981 200 12ms'),
      ];
    },
  );

  /* ---- 3. Kịch bản ---- */
  if (scen === 'crash') buildCrash(r, right);
  else if (scen === 'reboot') buildReboot(r, right);
  else if (scen === 'fdlimit') buildFd(r, right);
  else buildDeploy(r, right);

  /* ---- 4. Hardening & kiểm chứng ---- */
  r.step(
    {
      title: 'Hardening: thu nhỏ thứ app được chạm vào',
      note: (
        <>
          <p>
            <code>NoNewPrivileges</code>: app và con của nó không thể leo quyền qua binary setuid (vd <code>sudo</code>).{' '}
            <code>ProtectSystem=strict</code>: cả hệ thống file chỉ đọc, trừ các đường dẫn khai báo trong <code>ReadWritePaths</code>.{' '}
            <code>PrivateTmp</code>: <code>/tmp</code> riêng, không đọc được file tạm của service khác.
          </p>
          <p>
            <code>systemd-analyze security</code> chấm điểm độ phơi nhiễm từ 0 tới 10. Unit mặc định thường ra khoảng 9.6 "UNSAFE"; bốn dòng
            này kéo xuống còn khoảng 7, thêm <code>ProtectHome</code>, <code>CapabilityBoundingSet=</code> sẽ thấp hơn nữa.
          </p>
        </>
      ),
      code: 'api.service:20-23',
    },
    (s) => {
      s.cardTitle = 'orders-api.service';
      s.card = [
        { text: 'NoNewPrivileges=true', mark: 'good' },
        { text: 'ProtectSystem=strict', mark: 'good' },
        { text: 'ReadWritePaths=/var/lib/orders-api', mark: 'good' },
        { text: 'PrivateTmp=true', mark: 'good' },
      ];
      s.term = [
        T('$ systemd-analyze security orders-api | tail -1', 'cmd'),
        T('→ Overall exposure level for orders-api.service: 6.9 MEDIUM'),
        T('$ sudo systemd-run --pty -p User=app -p ProtectSystem=strict touch /opt/orders-api/x', 'cmd'),
        T('touch: cannot touch \'/opt/orders-api/x\': Read-only file system', 'ok'),
      ];
    },
  );

  r.step(
    {
      title: 'Kiểm chứng: đọc cấu hình đang chạy, không đọc file',
      note: (
        <>
          <p>
            File unit trên đĩa chưa chắc là thứ đang chạy (quên <code>daemon-reload</code>, có file drop-in trong{' '}
            <code>orders-api.service.d/</code> ghi đè). Hỏi thẳng systemd bằng <code>systemctl show</code>, và hỏi kernel qua{' '}
            <code>/proc/PID/limits</code>.
          </p>
          <p className="muted">
            <code>systemd-analyze verify</code> bắt lỗi gõ sai tên khoá (vd <code>Restart=onfailure</code>) mà systemd chỉ âm thầm bỏ qua.
          </p>
        </>
      ),
      code: 'ops.sh:16-18',
    },
    (s) => {
      s.term = [
        T('$ systemctl show orders-api -p Restart,LimitNOFILE,TimeoutStopUSec', 'cmd'),
        T('Restart=on-failure'),
        T('LimitNOFILE=65536'),
        T('TimeoutStopUSec=30s'),
        T('$ systemd-analyze verify /etc/systemd/system/orders-api.service && echo OK', 'cmd'),
        T('OK', 'ok'),
      ];
    },
  );

  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          systemd biến một tiến trình "chạy tay" thành dịch vụ: tự chạy khi boot, tự dậy khi crash (có phanh), chạy bằng user riêng, giới hạn rõ
          ràng, log tập trung, dừng mềm khi deploy. Mọi thứ khai báo trong ~25 dòng và kiểm chứng được bằng lệnh.
        </p>
        <p>
          Thử đổi <b>Kịch bản</b> (crash, reboot, nhiều kết nối, deploy) và <b>Cấu hình</b> (sai/đúng) trong tab Thử nghiệm để thấy dòng nào
          trong unit cứu bạn ở tình huống nào.
        </p>
      </>
    ),
    code: 'api.service:1-26',
    log: log.ok('orders-api.service: active (running), enabled'),
  });

  return r.frames;
}

type R = ReturnType<typeof recorder<S>>;

/* ---- Kịch bản: crash ---- */
function buildCrash(r: R, right: boolean) {
  r.step(
    {
      title: '14:20 app panic',
      note: (
        <>
          <p>
            Một request có body lạ chạm vào đoạn code ghi vào map chưa khởi tạo: <code>panic: assignment to entry in nil map</code>. Tiến
            trình thoát với mã 2. Load balancer bắt đầu nhận <b>502</b>.
          </p>
          <p>
            {right
              ? 'Unit của bạn có Restart=on-failure. Xem systemd phản ứng thế nào.'
              : 'Unit của bạn được copy từ một blog cũ, không có dòng Restart= nên mặc định là Restart=no.'}
          </p>
        </>
      ),
      code: 'api.service:15',
      log: log.warn('api[5120]: panic: assignment to entry in nil map'),
    },
    (s) => {
      s.clock = '14:20:03';
      s.proc = 'crashed';
      s.pid = null;
      s.inflight = 0;
      s.errors = 12;
      s.cardTitle = right ? 'orders-api.service (đúng)' : 'orders-api.service (sai)';
      s.card = right
        ? [
            { text: '[Unit]' },
            { text: 'StartLimitIntervalSec=60' },
            { text: 'StartLimitBurst=5' },
            { text: '[Service]' },
            { text: 'Restart=on-failure', mark: 'good' },
            { text: 'RestartSec=2', mark: 'good' },
          ]
        : [
            { text: '[Service]' },
            { text: 'User=app' },
            { text: 'ExecStart=/opt/orders-api/bin/api --port 8080' },
            { text: '# (không có Restart=)  → mặc định Restart=no', mark: 'bad' },
          ];
      s.term = [
        T('Dec 04 14:20:03 orders-01 api[5120]: panic: assignment to entry in nil map', 'err'),
        T('Dec 04 14:20:03 orders-01 api[5120]: goroutine 4127 [running]: main.(*Cart).Add(...)', 'err'),
        T('Dec 04 14:20:03 orders-01 systemd[1]: orders-api.service: Main process exited, code=exited, status=2/INVALIDARGUMENT', 'err'),
      ];
    },
  );

  if (!right) {
    r.step(
      {
        title: 'systemd ghi nhận, rồi đứng nhìn',
        note: (
          <>
            <p>
              Với <code>Restart=no</code>, systemd chỉ chuyển unit sang <code>failed</code>. Không ai nhận cảnh báo vì health check của LB chỉ
              đổi màu trên dashboard không ai xem.
            </p>
            <p>
              38 phút sau, chăm sóc khách hàng báo "không đặt được hàng". Với 25 request/giây, đó là khoảng <b>57.000 request lỗi</b>.
            </p>
          </>
        ),
        code: 'ops.sh:23',
        log: log.warn('orders-api.service: Failed with result exit-code.'),
      },
      (s) => {
        s.clock = '14:58:10';
        s.proc = 'failed';
        s.errors = 57000;
        s.down = '38 phút';
        s.term = [
          T('$ systemctl list-units --failed', 'cmd'),
          T('  UNIT                LOAD   ACTIVE SUB    DESCRIPTION', 'out'),
          T('● orders-api.service  loaded failed failed Orders API', 'err'),
          T('$ systemctl show orders-api -p Restart,NRestarts', 'cmd'),
          T('Restart=no', 'err'),
          T('NRestarts=0'),
        ];
      },
    );
    r.step(
      {
        title: 'Sửa: Restart=on-failure + RestartSec',
        note: (
          <>
            <p>
              Thêm hai dòng, <code>daemon-reload</code>, <code>restart</code>. Từ giờ panic chỉ tốn khoảng 3 giây (2 giây chờ + 1 giây khởi động)
              thay vì 38 phút. Bug vẫn phải sửa, nhưng nó không còn là sự cố cả trang nữa.
            </p>
            <p className="muted">
              Không dùng <code>Restart=always</code> nếu app có lúc cố ý thoát 0 (vd job xong việc). <code>on-failure</code> phân biệt được chết
              vì lỗi và thoát chủ động.
            </p>
          </>
        ),
        code: 'api.service:15-16',
        log: log.ok('Started orders-api.service (pid 6802)'),
      },
      (s) => {
        s.clock = '15:01:40';
        s.proc = 'running';
        s.pid = 6802;
        s.card = [
          { text: '[Service]' },
          { text: 'User=app' },
          { text: 'ExecStart=/opt/orders-api/bin/api --port 8080' },
          { text: 'Restart=on-failure', mark: 'good' },
          { text: 'RestartSec=2', mark: 'good' },
        ];
        s.term = [
          T('$ sudoedit /etc/systemd/system/orders-api.service', 'cmd'),
          T('$ sudo systemctl daemon-reload && sudo systemctl restart orders-api', 'cmd'),
          T('$ systemctl is-active orders-api', 'cmd'),
          T('active', 'ok'),
        ];
      },
    );
    r.step(
      {
        title: 'Thử lại: giết bằng tay và đếm giây',
        note: (
          <>
            <p>
              Đừng tin cấu hình cho tới khi thấy nó chạy. <code>kill -9</code> tiến trình chính (giống crash) và xem systemd tự đưa nó lên sau 2
              giây, <code>NRestarts</code> tăng 1.
            </p>
            <p className="muted">Nên đưa bài thử này vào checklist mỗi khi tạo service mới.</p>
          </>
        ),
        code: 'api.service:15-16',
        log: log.ok('orders-api.service: Scheduled restart job, restart counter is at 1.'),
      },
      (s) => {
        s.clock = '15:02:05';
        s.pid = 6840;
        s.restarts = 1;
        s.term = [
          T('$ sudo kill -9 $(systemctl show -p MainPID --value orders-api)', 'cmd'),
          T('Dec 04 15:02:03 systemd[1]: orders-api.service: Main process exited, code=killed, status=9/KILL', 'err'),
          T('Dec 04 15:02:05 systemd[1]: orders-api.service: Scheduled restart job, restart counter is at 1.', 'ok'),
          T('Dec 04 15:02:05 systemd[1]: Started orders-api.service - Orders API.', 'ok'),
        ];
      },
    );
  } else {
    r.step(
      {
        title: 'Chờ RestartSec=2, chạy lại',
        note: (
          <>
            <p>
              systemd thấy mã thoát 2 (lỗi), đợi 2 giây rồi fork tiến trình mới. Khoảng trống chỉ ~3 giây: khoảng <b>75 request lỗi</b> thay vì
              hàng chục nghìn. LB đánh dấu lại healthy sau một lượt health check.
            </p>
            <p className="muted">Panic vẫn phải được sửa: đặt cảnh báo trên NRestarts tăng hoặc trên log chứa "panic".</p>
          </>
        ),
        code: 'api.service:15-16',
        log: log.ok('orders-api.service: Scheduled restart job, restart counter is at 1.'),
      },
      (s) => {
        s.clock = '14:20:06';
        s.proc = 'running';
        s.pid = 6802;
        s.restarts = 1;
        s.errors = 75;
        s.down = '3 s';
        s.term = [
          T('Dec 04 14:20:03 systemd[1]: orders-api.service: Failed with result \'exit-code\'.', 'err'),
          T('Dec 04 14:20:05 systemd[1]: orders-api.service: Scheduled restart job, restart counter is at 1.', 'ok'),
          T('Dec 04 14:20:05 systemd[1]: Started orders-api.service - Orders API.', 'ok'),
          T('Dec 04 14:20:06 api[6802]: listening on :8080'),
        ];
      },
    );
    r.step(
      {
        title: 'Vòng crash: app chết ngay khi khởi động',
        note: (
          <>
            <p>
              Hôm sau ai đó đổi tên biến trong <code>/etc/orders-api/env</code>. App đọc thiếu <code>DATABASE_URL</code>, thoát mã 1 ngay lập tức.
              systemd chạy lại 5 lần trong khoảng 15 giây, chạm <code>StartLimitBurst=5</code> rồi dừng hẳn: <code>start-limit-hit</code>.
            </p>
            <p>
              Đây là hành vi đúng: restart vô hạn không chữa được lỗi cấu hình, chỉ đốt CPU và spam log. Trạng thái <code>failed</code> là tín
              hiệu rõ ràng để cảnh báo.
            </p>
          </>
        ),
        code: 'api.service:5-6',
        log: log.warn('orders-api.service: Start request repeated too quickly.'),
      },
      (s) => {
        s.clock = '10:05:17';
        s.proc = 'failed';
        s.pid = null;
        s.restarts = 6;
        s.errors = 75;
        s.down = '15 s+';
        s.term = [
          T('Dec 05 10:05:04 api[7710]: fatal: DATABASE_URL is empty', 'err'),
          T('Dec 05 10:05:16 systemd[1]: orders-api.service: Scheduled restart job, restart counter is at 5.', 'out'),
          T('Dec 05 10:05:16 api[7731]: fatal: DATABASE_URL is empty', 'err'),
          T('Dec 05 10:05:17 systemd[1]: orders-api.service: Start request repeated too quickly.', 'err'),
          T('Dec 05 10:05:17 systemd[1]: orders-api.service: Failed with result \'start-limit-hit\'.', 'err'),
        ];
      },
    );
    r.step(
      {
        title: 'Đọc journal, sửa, reset-failed',
        note: (
          <>
            <p>
              <code>journalctl -u orders-api -p err --since</code> chỉ ra ngay dòng <code>DATABASE_URL is empty</code>. Sửa file env, rồi{' '}
              <code>systemctl reset-failed</code> để xoá bộ đếm và <code>start</code> lại.
            </p>
            <p className="muted">
              Muốn được báo ngay: thêm <code>OnFailure=alert@%n.service</code> để chạy một unit gửi tin nhắn khi service vào failed.
            </p>
          </>
        ),
        code: 'ops.sh:13',
        log: log.ok('Started orders-api.service - Orders API.'),
      },
      (s) => {
        s.clock = '10:07:40';
        s.proc = 'running';
        s.pid = 7790;
        s.term = [
          T('$ journalctl -u orders-api -p err --since "10 min ago" | tail -2', 'cmd'),
          T('Dec 05 10:05:16 api[7731]: fatal: DATABASE_URL is empty', 'err'),
          T('$ sudo systemctl reset-failed orders-api && sudo systemctl start orders-api', 'cmd'),
          T('$ systemctl is-active orders-api', 'cmd'),
          T('active', 'ok'),
        ];
      },
    );
  }
}

/* ---- Kịch bản: reboot ---- */
function buildReboot(r: R, right: boolean) {
  r.step(
    {
      title: '03:10 VM tự reboot để vá kernel',
      note: (
        <>
          <p>
            <code>unattended-upgrades</code> cài bản vá kernel và reboot lúc 3 giờ sáng (hoặc nhà cung cấp cloud bảo trì host). Mọi tiến trình
            đều mất. Sau khi boot, chỉ những unit được <b>enable</b> mới tự chạy.
          </p>
          <p>
            {right
              ? 'Service của bạn đã enable và chờ network-online.target.'
              : 'Hôm cài, bạn chỉ chạy systemctl start rồi đi về; unit còn dùng After=network.target.'}
          </p>
        </>
      ),
      code: 'api.service:3-4',
      log: log.os('systemd-shutdown: Rebooting.'),
    },
    (s) => {
      s.clock = '03:10:00';
      s.proc = 'down';
      s.pid = null;
      s.inflight = 0;
      s.fds = 0;
      s.cardTitle = right ? 'orders-api.service (đúng)' : 'orders-api.service (sai)';
      s.card = right
        ? [
            { text: '[Unit]' },
            { text: 'After=network-online.target', mark: 'good' },
            { text: 'Wants=network-online.target', mark: 'good' },
            { text: '[Service]' },
            { text: 'Restart=on-failure', mark: 'good' },
            { text: '[Install]' },
            { text: 'WantedBy=multi-user.target', mark: 'good' },
            { text: '# đã chạy: systemctl enable orders-api', mark: 'good' },
          ]
        : [
            { text: '[Unit]' },
            { text: 'After=network.target', mark: 'bad' },
            { text: '[Service]' },
            { text: 'ExecStart=/opt/orders-api/bin/api --port 8080' },
            { text: '[Install]' },
            { text: 'WantedBy=multi-user.target' },
            { text: '# chỉ chạy: systemctl start (quên enable)', mark: 'bad' },
          ];
      s.term = [T('$ last -x reboot | head -1', 'cmd'), T('reboot   system boot  6.8.0-51-generic Thu Dec  4 03:10   still running')];
    },
  );

  if (!right) {
    r.step(
      {
        title: 'Boot xong, không ai chạy app',
        note: (
          <>
            <p>
              Unit ở trạng thái <code>disabled</code>: không có symlink trong <code>multi-user.target.wants/</code> nên systemd không hề nghĩ tới
              nó. 7 giờ 45 sáng người đầu tiên mở app thấy lỗi: mất <b>4 giờ 35 phút</b>.
            </p>
          </>
        ),
        code: 'ops.sh:8',
        log: log.warn('orders-api.service: inactive (dead), disabled'),
      },
      (s) => {
        s.clock = '07:45:00';
        s.errors = 41000;
        s.down = '4 giờ 35 phút';
        s.term = [
          T('$ systemctl is-enabled orders-api', 'cmd'),
          T('disabled', 'err'),
          T('$ systemctl status orders-api | head -3', 'cmd'),
          T('○ orders-api.service - Orders API'),
          T('     Loaded: loaded (/etc/systemd/system/orders-api.service; disabled; preset: enabled)', 'err'),
          T('     Active: inactive (dead)', 'err'),
        ];
      },
    );
    r.step(
      {
        title: 'Enable rồi, nhưng boot lần sau vẫn lỗi',
        note: (
          <>
            <p>
              Bạn <code>enable</code>, thử reboot. Lần này app có chạy, nhưng chết ngay: <code>network.target</code> đã đạt khi DHCP chưa cấp IP và
              DNS nội bộ chưa sẵn, nên <code>lookup db.internal</code> thất bại. App thoát mã 1, không có Restart= nên nằm luôn.
            </p>
            <p className="muted">Lỗi kiểu "chạy tay thì được, boot thì không" gần như luôn là chuyện thứ tự phụ thuộc.</p>
          </>
        ),
        code: 'api.service:3-4',
        log: log.warn('api: dial tcp: lookup db.internal: no such host'),
      },
      (s) => {
        s.clock = '09:30:12';
        s.proc = 'failed';
        s.term = [
          T('$ journalctl -b -u orders-api', 'cmd'),
          T('Dec 04 09:30:11 orders-01 systemd[1]: Started orders-api.service - Orders API.'),
          T('Dec 04 09:30:11 orders-01 api[612]: dial tcp: lookup db.internal on 127.0.0.53:53: no such host', 'err'),
          T('Dec 04 09:30:11 orders-01 systemd[1]: orders-api.service: Main process exited, code=exited, status=1/FAILURE', 'err'),
          T('Dec 04 09:30:13 orders-01 systemd-networkd[402]: ens5: DHCPv4 address 10.0.3.17/24', 'out'),
        ];
      },
    );
    r.step(
      {
        title: 'Sửa: network-online.target + Restart',
        note: (
          <>
            <p>
              <code>After=</code> và <code>Wants=network-online.target</code> làm app chờ tới khi có IP. <code>Restart=on-failure</code> là lưới
              an toàn thứ hai, khi DB ở máy khác khởi động chậm hơn. App tốt cũng nên tự thử kết nối DB với backoff thay vì chết ngay.
            </p>
            <p>
              Kiểm chứng: <code>systemd-analyze critical-chain orders-api.service</code> cho thấy app đứng sau{' '}
              <code>network-online.target</code>.
            </p>
          </>
        ),
        code: 'api.service:3-4',
        log: log.ok('Started orders-api.service after network-online.target'),
      },
      (s) => {
        s.clock = '09:41:20';
        s.proc = 'running';
        s.pid = 640;
        s.card = [
          { text: '[Unit]' },
          { text: 'After=network-online.target', mark: 'good' },
          { text: 'Wants=network-online.target', mark: 'good' },
          { text: '[Service]' },
          { text: 'Restart=on-failure', mark: 'good' },
          { text: '[Install]' },
          { text: 'WantedBy=multi-user.target' },
          { text: '# systemctl enable orders-api  ✓', mark: 'good' },
        ];
        s.term = [
          T('$ systemd-analyze critical-chain orders-api.service', 'cmd'),
          T('orders-api.service @6.214s'),
          T('└─network-online.target @6.201s'),
          T('  └─systemd-networkd-wait-online.service @2.012s +4.187s'),
        ];
      },
    );
  } else {
    r.step(
      {
        title: 'Boot: chờ mạng thật, rồi mới chạy app',
        note: (
          <>
            <p>
              systemd dựng cây phụ thuộc: <code>multi-user.target</code> muốn <code>orders-api</code>, mà <code>orders-api</code> đòi{' '}
              <code>network-online.target</code>. <code>systemd-networkd-wait-online</code> chờ DHCP cấp IP (4 giây), sau đó app mới được fork.
            </p>
            <p>App lên ở giây thứ 6.2 sau khi kernel boot. Không ai phải thức dậy.</p>
          </>
        ),
        code: 'api.service:25-26',
        log: log.ok('Started orders-api.service - Orders API.'),
      },
      (s) => {
        s.clock = '03:11:06';
        s.proc = 'running';
        s.pid = 640;
        s.down = '56 s';
        s.errors = 1400;
        s.fds = 19;
        s.term = [
          T('$ systemd-analyze critical-chain orders-api.service', 'cmd'),
          T('orders-api.service @6.214s'),
          T('└─network-online.target @6.201s'),
          T('  └─systemd-networkd-wait-online.service @2.012s +4.187s'),
        ];
      },
    );
    r.step(
      {
        title: 'DB khởi động chậm hơn? Restart lo',
        note: (
          <>
            <p>
              Mạng có rồi nhưng Postgres ở máy khác cũng đang reboot. App thử kết nối, thất bại, thoát mã 1. <code>Restart=on-failure</code> chạy lại
              sau 2 giây; lần thứ 3 thì DB đã nhận kết nối.
            </p>
            <p className="muted">
              3 lần trong 6 giây vẫn dưới <code>StartLimitBurst=5</code>. Tốt hơn nữa: app tự retry kết nối DB vài lần với backoff trước khi bỏ cuộc.
            </p>
          </>
        ),
        code: 'api.service:15-16',
        log: log.ok('orders-api.service: restart counter is at 2 → running'),
      },
      (s) => {
        s.clock = '03:11:12';
        s.restarts = 2;
        s.pid = 702;
        s.term = [
          T('Dec 04 03:11:06 api[640]: dial tcp 10.0.3.40:5432: connect: connection refused', 'err'),
          T('Dec 04 03:11:08 systemd[1]: orders-api.service: Scheduled restart job, restart counter is at 1.'),
          T('Dec 04 03:11:08 api[671]: dial tcp 10.0.3.40:5432: connect: connection refused', 'err'),
          T('Dec 04 03:11:10 systemd[1]: orders-api.service: Scheduled restart job, restart counter is at 2.'),
          T('Dec 04 03:11:12 api[702]: db pool ready (10 conns) · listening on :8080', 'ok'),
        ];
      },
    );
    r.step(
      {
        title: 'Kiểm chứng trước khi tin',
        note: (
          <>
            <p>
              Hai lệnh: <code>systemctl is-enabled</code> phải ra <code>enabled</code>, và một lần <b>reboot thật</b> trong giờ hành chính (hoặc
              trên máy staging giống hệt). Reboot thử lúc rảnh rẻ hơn nhiều so với phát hiện lúc 3 giờ sáng.
            </p>
          </>
        ),
        code: 'ops.sh:8-9',
      },
      (s) => {
        s.clock = '10:00:00';
        s.term = [
          T('$ systemctl is-enabled orders-api', 'cmd'),
          T('enabled', 'ok'),
          T('$ sudo reboot   # trên staging', 'cmd'),
          T('$ ssh orders-staging systemctl is-active orders-api', 'cmd'),
          T('active', 'ok'),
        ];
      },
    );
  }
}

/* ---- Kịch bản: quá nhiều kết nối ---- */
function buildFd(r: R, right: boolean) {
  r.step(
    {
      title: '20:00 flash sale: kết nối tăng vọt',
      note: (
        <>
          <p>
            Mỗi kết nối TCP client đang mở, mỗi kết nối DB, mỗi file log đang ghi đều là một <b>file descriptor</b>. Với keep-alive, 1.500 người
            dùng đồng thời qua LB có thể giữ 1.500 socket mở cùng lúc, chưa kể pool DB và Redis.
          </p>
          <p>
            {right
              ? 'Unit của bạn có LimitNOFILE=65536.'
              : 'Unit của bạn không đặt LimitNOFILE. systemd mặc định soft limit 1024 cho service (hard 524288).'}
          </p>
        </>
      ),
      code: 'api.service:17',
      log: log.app('api: open fds 980'),
    },
    (s) => {
      s.clock = '20:00:40';
      s.fds = 980;
      s.fdLimit = right ? 65536 : 1024;
      s.inflight = 210;
      s.cardTitle = right ? 'orders-api.service (đúng)' : 'orders-api.service (sai)';
      s.card = right
        ? [{ text: '[Service]' }, { text: 'User=app' }, { text: 'Restart=on-failure' }, { text: 'LimitNOFILE=65536', mark: 'good' }]
        : [
            { text: '[Service]' },
            { text: 'User=app' },
            { text: 'Restart=on-failure' },
            { text: '# (không có LimitNOFILE=)  → soft 1024', mark: 'bad' },
          ];
      s.term = [
        T('$ ls /proc/$(pgrep -f bin/api)/fd | wc -l', 'cmd'),
        T('980'),
        T('$ ss -s | head -2', 'cmd'),
        T('Total: 1123'),
        T('TCP:   1041 (estab 1002, closed 22, orphaned 0, timewait 17)'),
      ];
    },
  );

  if (!right) {
    r.step(
      {
        title: 'accept: too many open files',
        note: (
          <>
            <p>
              Tới fd thứ 1024, mọi lời gọi <code>accept()</code>, <code>open()</code>, <code>socket()</code> đều trả <code>EMFILE</code>. Kết nối
              mới nằm kẹt trong backlog của kernel rồi bị LB đóng sau timeout: người dùng thấy 502/504. Server Go của <code>net/http</code> ngủ 1
              giây rồi thử lại, liên tục.
            </p>
            <p>
              Tệ hơn: app không mở được kết nối DB mới, không ghi được file. App <b>không crash</b>, nên Restart= không giúp gì.
            </p>
          </>
        ),
        code: 'api.service:17',
        log: log.warn('http: Accept error: accept4: too many open files; retrying in 1s'),
      },
      (s) => {
        s.clock = '20:01:15';
        s.fds = 1024;
        s.errors = 3800;
        s.down = 'một phần';
        s.term = [
          T('Dec 04 20:01:02 api[5120]: http: Accept error: accept4: too many open files; retrying in 1s', 'err'),
          T('Dec 04 20:01:03 api[5120]: http: Accept error: accept4: too many open files; retrying in 1s', 'err'),
          T('Dec 04 20:01:03 api[5120]: db: dial tcp 10.0.3.40:5432: socket: too many open files', 'err'),
          T('$ grep "open files" /proc/5120/limits', 'cmd'),
          T('Max open files            1024                 524288               files', 'err'),
        ];
      },
    );
    r.step(
      {
        title: 'Bẫy: ulimit và limits.conf không áp dụng cho service',
        note: (
          <>
            <p>
              Phản xạ đầu tiên là sửa <code>/etc/security/limits.conf</code> hoặc gõ <code>ulimit -n 65536</code>. Cả hai chỉ áp dụng cho{' '}
              <b>phiên đăng nhập</b> qua PAM (SSH, su). Service do systemd fork, không đi qua PAM, nên vẫn 1024.
            </p>
            <p>
              Bạn SSH vào, <code>ulimit -n</code> ra 65536, tưởng đã xong, nhưng <code>/proc/PID/limits</code> của app vẫn 1024. Luôn kiểm tra trên
              tiến trình thật.
            </p>
          </>
        ),
        code: 'ops.sh:17',
        log: log.warn('limits.conf: không ảnh hưởng tới unit systemd'),
      },
      (s) => {
        s.clock = '20:06:30';
        s.errors = 19500;
        s.term = [
          T('$ ulimit -n          # trong phiên SSH của bạn', 'cmd'),
          T('65536'),
          T('$ grep "open files" /proc/5120/limits   # của app', 'cmd'),
          T('Max open files            1024                 524288               files', 'err'),
        ];
      },
    );
    r.step(
      {
        title: 'Sửa: LimitNOFILE trong unit',
        note: (
          <>
            <p>
              Thêm <code>LimitNOFILE=65536</code>, <code>daemon-reload</code>, <code>restart</code>. Kiểm tra lại <code>/proc/PID/limits</code>.
              Giới hạn mới chỉ có hiệu lực với tiến trình mới, nên bắt buộc phải restart.
            </p>
            <p className="muted">
              Đặt thêm cảnh báo khi số fd vượt 70% giới hạn (<code>process_open_fds / process_max_fds</code> trong Prometheus client mặc định có
              sẵn).
            </p>
          </>
        ),
        code: 'api.service:17',
        log: log.ok('open fds 1612 / 65536'),
      },
      (s) => {
        s.clock = '20:09:10';
        s.pid = 8120;
        s.fdLimit = 65536;
        s.fds = 1612;
        s.down = '9 phút';
        s.card = [{ text: '[Service]' }, { text: 'User=app' }, { text: 'Restart=on-failure' }, { text: 'LimitNOFILE=65536', mark: 'good' }];
        s.term = [
          T('$ sudo systemctl daemon-reload && sudo systemctl restart orders-api', 'cmd'),
          T('$ grep "open files" /proc/$(systemctl show -p MainPID --value orders-api)/limits', 'cmd'),
          T('Max open files            65536                65536                files', 'ok'),
        ];
      },
    );
  } else {
    r.step(
      {
        title: '1.612 fd, còn dư rất nhiều',
        note: (
          <>
            <p>
              Đỉnh flash sale: 1.540 socket client, 20 kết nối DB, 8 kết nối Redis, vài file. Tổng 1.612 fd trên giới hạn 65.536. Không có lỗi
              EMFILE nào.
            </p>
            <p className="muted">Mỗi fd chỉ tốn vài trăm byte trong kernel; đặt 65536 gần như không tốn gì.</p>
          </>
        ),
        code: 'api.service:17',
        log: log.ok('open fds 1612 / 65536'),
      },
      (s) => {
        s.clock = '20:02:00';
        s.fds = 1612;
        s.inflight = 340;
        s.term = [
          T('$ ls /proc/5120/fd | wc -l', 'cmd'),
          T('1612'),
          T('$ ls -l /proc/5120/fd | awk \'{print $NF}\' | cut -d: -f1 | sort | uniq -c', 'cmd'),
          T('   1568 socket'),
          T('     41 anon_inode'),
          T('      3 /dev/null'),
        ];
      },
    );
    r.step(
      {
        title: 'Kiểm chứng trên tiến trình thật',
        note: (
          <>
            <p>
              <code>/proc/PID/limits</code> là sự thật về giới hạn đang áp dụng. <code>systemctl show -p LimitNOFILE</code> là thứ systemd sẽ áp
              cho lần chạy tới. Hai con số phải khớp.
            </p>
          </>
        ),
        code: 'ops.sh:16-17',
      },
      (s) => {
        s.term = [
          T('$ systemctl show orders-api -p LimitNOFILE', 'cmd'),
          T('LimitNOFILE=65536'),
          T('$ grep "open files" /proc/5120/limits', 'cmd'),
          T('Max open files            65536                65536                files', 'ok'),
        ];
      },
    );
    r.step(
      {
        title: 'Giới hạn khác cũng cần nghĩ tới',
        note: (
          <>
            <p>
              fd chỉ là một tầng. Kết nối mới còn qua <code>net.core.somaxconn</code> (hàng đợi accept), và nếu app gọi ra ngoài nhiều thì là dải
              cổng tạm <code>ip_local_port_range</code>. Pool DB 20 kết nối mới là giới hạn thật cho số query song song.
            </p>
            <p className="muted">
              Xem <a href="#/lesson/socket-api">Socket API</a> (backlog, accept) và cảnh báo <code>process_open_fds</code> ở 70% giới hạn.
            </p>
          </>
        ),
        code: 'api.service:17',
      },
      (s) => {
        s.clock = '20:03:00';
        s.term = [
          T('$ sysctl net.core.somaxconn net.ipv4.ip_local_port_range', 'cmd'),
          T('net.core.somaxconn = 4096'),
          T('net.ipv4.ip_local_port_range = 32768	60999'),
        ];
      },
    );
  }
}

/* ---- Kịch bản: deploy ---- */
function buildDeploy(r: R, right: boolean) {
  r.step(
    {
      title: '15:00 deploy: systemctl restart',
      note: (
        <>
          <p>
            Script deploy copy binary mới rồi gọi <code>systemctl restart orders-api</code>. systemd gửi <b>SIGTERM</b> (KillSignal) tới tiến trình
            chính, bắt đầu đếm <code>TimeoutStopSec</code>. Đang có 40 request dở dang, trong đó có một request xuất báo cáo cần ~12 giây.
          </p>
          <p>
            {right
              ? 'Unit của bạn: TimeoutStopSec=30, lớn hơn thời gian drain dài nhất.'
              : 'Unit của bạn copy từ template: TimeoutStopSec=5, ngắn hơn request dài nhất.'}
          </p>
        </>
      ),
      code: 'api.service:18-19',
      log: log.os('systemd: Stopping orders-api.service (SIGTERM)'),
    },
    (s) => {
      s.clock = '15:00:00';
      s.proc = 'stopping';
      s.inflight = 40;
      s.cardTitle = right ? 'orders-api.service (đúng)' : 'orders-api.service (sai)';
      s.card = [
        { text: '[Service]' },
        { text: 'ExecStart=/opt/orders-api/bin/api --port 8080' },
        { text: 'KillSignal=SIGTERM' },
        right ? { text: 'TimeoutStopSec=30', mark: 'good' } : { text: 'TimeoutStopSec=5', mark: 'bad' },
      ];
      s.term = [
        T('$ sudo systemctl restart orders-api', 'cmd'),
        T('Dec 04 15:00:00 systemd[1]: Stopping orders-api.service - Orders API...'),
        T('Dec 04 15:00:00 api[5120]: SIGTERM: stop accepting, draining 40 in-flight requests'),
      ];
    },
  );

  r.step(
    {
      title: 'App dừng mềm: thôi nhận, làm nốt',
      note: (
        <>
          <p>
            App bắt SIGTERM, đóng listener (kết nối mới bị từ chối, LB chuyển sang máy khác), chờ request đang chạy xong rồi đóng pool DB. Đây là{' '}
            <a href="#/lesson/graceful-shutdown">graceful shutdown</a>: phần việc của code, systemd chỉ cho nó thời gian.
          </p>
          <p>Sau 4 giây, 31 request đã xong, còn 9 request (gồm báo cáo dài) vẫn đang chạy.</p>
        </>
      ),
      code: 'api.service:18',
    },
    (s) => {
      s.clock = '15:00:04';
      s.inflight = 9;
      s.term = [...s.term, T('Dec 04 15:00:04 api[5120]: draining: 9 requests left')];
    },
  );

  if (!right) {
    r.step(
      {
        title: '5 giây hết: SIGKILL',
        note: (
          <>
            <p>
              Hết <code>TimeoutStopSec=5</code>, systemd không chờ nữa: gửi <b>SIGKILL</b> cho cả cgroup. SIGKILL không bắt được, không có cơ hội
              dọn dẹp. 9 request đang chạy bị cắt ngang: client nhận lỗi, transaction DB bị huỷ giữa chừng, báo cáo phải chạy lại.
            </p>
            <p className="muted">Mỗi ngày deploy 6 lần là khoảng 50 request lỗi "không rõ lý do" mỗi ngày.</p>
          </>
        ),
        code: 'api.service:19',
        log: log.warn("orders-api.service: State 'stop-sigterm' timed out. Killing."),
      },
      (s) => {
        s.clock = '15:00:05';
        s.proc = 'crashed';
        s.pid = null;
        s.errors = 9;
        s.inflight = 0;
        s.down = '1 s';
        s.term = [
          T('Dec 04 15:00:00 api[5120]: SIGTERM: stop accepting, draining 40 in-flight requests'),
          T("Dec 04 15:00:05 systemd[1]: orders-api.service: State 'stop-sigterm' timed out. Killing.", 'err'),
          T('Dec 04 15:00:05 systemd[1]: orders-api.service: Killing process 5120 (api) with signal SIGKILL.', 'err'),
          T('Dec 04 15:00:05 systemd[1]: orders-api.service: Failed with result \'timeout\'.', 'err'),
        ];
      },
    );
    r.step(
      {
        title: 'Sửa: TimeoutStopSec > thời gian drain dài nhất',
        note: (
          <>
            <p>
              Đo request dài nhất (p99.9 hoặc timeout của chính app, vd 15 giây), đặt <code>TimeoutStopSec=30</code>. App cũng nên có hạn chót nội
              bộ ngắn hơn (25 giây) để tự thoát sạch thay vì bị SIGKILL.
            </p>
            <p className="muted">
              Chạy 2 instance sau LB và restart lần lượt từng cái thì khách hàng không thấy khoảng trống nào. Xem{' '}
              <a href="#/lesson/cicd-deploy">CI/CD & deploy</a>.
            </p>
          </>
        ),
        code: 'api.service:19',
        log: log.ok('Started orders-api.service - Orders API.'),
      },
      (s) => {
        s.clock = '15:00:06';
        s.proc = 'running';
        s.pid = 9301;
        s.card = [
          { text: '[Service]' },
          { text: 'ExecStart=/opt/orders-api/bin/api --port 8080' },
          { text: 'KillSignal=SIGTERM' },
          { text: 'TimeoutStopSec=30', mark: 'good' },
        ];
        s.term = [
          T('$ journalctl -u orders-api --since "15:00" | grep -E "timed out|SIGKILL"', 'cmd'),
          T("Dec 04 15:00:05 systemd[1]: orders-api.service: State 'stop-sigterm' timed out. Killing.", 'err'),
          T('$ sudoedit /etc/systemd/system/orders-api.service   # TimeoutStopSec=30', 'cmd'),
        ];
      },
    );
  } else {
    r.step(
      {
        title: '12 giây: request cuối xong, thoát mã 0',
        note: (
          <>
            <p>
              Báo cáo dài xong ở giây thứ 12. App đóng pool DB và thoát 0. systemd ghi "Deactivated successfully" kèm thời gian CPU đã dùng.
              Không request nào bị cắt.
            </p>
          </>
        ),
        code: 'api.service:19',
        log: log.ok('orders-api.service: Deactivated successfully.'),
      },
      (s) => {
        s.clock = '15:00:12';
        s.inflight = 0;
        s.proc = 'down';
        s.pid = null;
        s.term = [
          T('Dec 04 15:00:04 api[5120]: draining: 9 requests left'),
          T('Dec 04 15:00:12 api[5120]: drained, closing db pool, bye'),
          T('Dec 04 15:00:12 systemd[1]: orders-api.service: Deactivated successfully.', 'ok'),
          T('Dec 04 15:00:12 systemd[1]: Stopped orders-api.service - Orders API.'),
        ];
      },
    );
    r.step(
      {
        title: 'Bản mới lên',
        note: (
          <>
            <p>
              <code>restart</code> = stop rồi start. Bản mới mất 1 giây để sẵn sàng. Với một máy, có 13 giây không nhận kết nối mới (LB chuyển
              sang máy khác nếu có). Với hai máy sau LB, deploy lần lượt từng máy: khách hàng không thấy gì.
            </p>
            <p className="muted">
              Muốn deploy không ngắt trên một máy: socket activation (<code>orders-api.socket</code>) giữ cổng mở trong lúc tiến trình đổi.
            </p>
          </>
        ),
        code: 'ops.sh:22',
        log: log.ok('Started orders-api.service (v2.14.0)'),
      },
      (s) => {
        s.clock = '15:00:13';
        s.proc = 'running';
        s.pid = 9301;
        s.term = [
          T('Dec 04 15:00:12 systemd[1]: Starting orders-api.service - Orders API...'),
          T('Dec 04 15:00:13 api[9301]: version=v2.14.0 listening on :8080', 'ok'),
          T('$ systemctl show orders-api -p ActiveEnterTimestamp,NRestarts', 'cmd'),
          T('ActiveEnterTimestamp=Thu 2026-12-04 15:00:13 +07'),
          T('NRestarts=0'),
        ];
      },
    );
  }
}

/* ---------------- Hiển thị ---------------- */

const PROC_INFO: Record<Proc, { text: string; tone: Tone }> = {
  running: { text: 'đang chạy', tone: 'ok' },
  crashed: { text: 'đã chết', tone: 'danger' },
  restarting: { text: 'chờ restart', tone: 'kernel' },
  down: { text: 'không chạy', tone: 'muted' },
  failed: { text: 'failed', tone: 'danger' },
  stopping: { text: 'đang dừng', tone: 'kernel' },
  starting: { text: 'đang khởi động', tone: 'kernel' },
};

const MARK_COLOR: Record<string, string> = { bad: 'var(--c-danger)', good: 'var(--c-ok)', hl: 'var(--c-app)' };
const TERM_COLOR: Record<TermKind, string> = { cmd: 'var(--c-app)', out: 'var(--text)', err: 'var(--c-danger)', ok: 'var(--c-ok)' };

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const scen = String(inputs.scenario ?? 'crash');
  const right = String(inputs.mode ?? 'wrong') === 'right';
  const pi = PROC_INFO[s.proc];
  const sysd = s.mgr === 'systemd';
  const fdPct = s.fdLimit ? s.fds / s.fdLimit : 0;
  return (
    <Stage label="systemd quản lý service">
      <Label x={20} y={30} size={17} weight={700}>
        {SCEN_LABEL[scen] ?? scen} · cấu hình {right ? 'đúng' : 'sai'}
      </Label>
      <Label x={940} y={30} size={17} weight={700} anchor="end" mono>
        {s.clock}
      </Label>

      <Box x={20} y={46} w={440} h={266} title="VM orders-01" sub="Ubuntu 24.04 · 2 vCPU · 4 GB" tone="hw" />
      <Box
        x={40}
        y={104}
        w={170}
        h={84}
        title={sysd ? 'systemd' : 'bash (SSH)'}
        sub={sysd ? 'PID 1 · trông nom' : 'đã thoát'}
        tone={sysd ? 'kernel' : 'muted'}
        dashed={!sysd}
        active={sysd}
      />
      <Box
        x={270}
        y={104}
        w={170}
        h={84}
        title="orders-api"
        sub={s.pid ? `PID ${s.pid} · ${s.user}` : 'không có PID'}
        tone={pi.tone === 'ok' ? 'app' : pi.tone}
        active={s.proc === 'running'}
        dim={s.proc === 'down'}
      >
        <text x={12} y={66} className="label" fontSize={14} style={{ fill: `var(--c-${pi.tone === 'muted' ? 'app' : pi.tone})` }}>
          {pi.text}
        </text>
      </Box>
      <Wire from={[212, 146]} to={[268, 146]} arrow="end" tone={sysd ? 'kernel' : 'muted'} dashed={!sysd} active={sysd && s.proc !== 'running'} />
      <Label x={240} y={174} anchor="middle" size={12} tone={sysd ? 'kernel' : 'muted'}>
        {sysd ? 'giám sát' : 'nohup &'}
      </Label>

      <Html x={36} y={200} w={408} h={102}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, fontSize: 13.5 }}>
          <Metric label="Restart tự động" value={String(s.restarts)} tone={s.restarts ? 'kernel' : 'muted'} />
          <Metric
            label="fd đang mở / giới hạn"
            value={`${s.fds.toLocaleString('vi-VN')} / ${s.fdLimit.toLocaleString('vi-VN')}`}
            tone={fdPct >= 0.99 ? 'danger' : fdPct > 0.7 ? 'kernel' : 'muted'}
          />
          <Metric label="Request lỗi" value={s.errors.toLocaleString('vi-VN')} tone={s.errors > 100 ? 'danger' : s.errors ? 'kernel' : 'muted'} />
          <Metric label="Ngừng phục vụ" value={s.down} tone={s.down === '0 s' ? 'muted' : 'danger'} />
        </div>
      </Html>

      <Html x={480} y={46} w={460} h={266}>
        <div className="minitable tone-kernel" style={{ height: '100%' }}>
          <div className="minitable-title">{s.cardTitle}</div>
          <div style={{ fontFamily: 'var(--mono)', fontSize: 12.5, lineHeight: 1.55, padding: '6px 10px' }}>
            {s.card.map((l, i) => (
              <div
                key={i}
                style={{
                  color: l.mark ? MARK_COLOR[l.mark] : l.text.startsWith('[') ? 'var(--muted)' : 'var(--text)',
                  fontWeight: l.mark ? 700 : 400,
                  whiteSpace: 'pre-wrap',
                  overflowWrap: 'anywhere',
                }}
              >
                {l.mark === 'bad' ? '✗ ' : l.mark === 'good' ? '✓ ' : l.mark === 'hl' ? '▸ ' : '  '}
                {l.text}
              </div>
            ))}
          </div>
        </div>
      </Html>

      <Html x={20} y={322} w={920} h={210}>
        <div
          style={{
            height: '100%',
            border: '1.5px solid var(--line-2)',
            borderRadius: 10,
            background: 'var(--panel-2)',
            padding: '6px 10px',
            fontFamily: 'var(--mono)',
            fontSize: 11.5,
            lineHeight: 1.5,
          }}
        >
          <div style={{ fontFamily: 'var(--hand)', fontSize: 13.5, color: 'var(--muted)', marginBottom: 2 }}>terminal · deploy@orders-01</div>
          {s.term.slice(-8).map((l, i) => (
            <div key={i} style={{ color: TERM_COLOR[l.kind], whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {l.text}
            </div>
          ))}
        </div>
      </Html>
    </Stage>
  );
}

function Metric({ label, value, tone }: { label: string; value: string; tone: Tone }) {
  return (
    <div className={`tone-${tone}`} style={{ border: '1.5px solid var(--tone)', background: 'var(--tone-bg)', borderRadius: 8, padding: '2px 8px' }}>
      <div style={{ color: 'var(--muted)', fontSize: 12.5 }}>{label}</div>
      <div style={{ fontFamily: 'var(--mono)', fontWeight: 700, fontSize: 13.5 }}>{value}</div>
    </div>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần systemd cho một API trên VM?</h2>
      <p>
        Chạy <code>nohup ./api &</code> là cách nhanh nhất để thấy app chạy trên server, nhưng nó bỏ trống mọi câu hỏi vận hành: ai chạy lại khi
        crash, ai chạy lại khi reboot, giới hạn tài nguyên là bao nhiêu, log ở đâu, dừng thế nào cho êm. Trên hầu hết bản Linux hiện nay (Ubuntu,
        Debian, RHEL, Amazon Linux), PID 1 là <b>systemd</b>: nó là supervisor sẵn có, không cần cài thêm pm2 hay supervisord.
      </p>
      <p>
        Kể cả khi đã dùng Docker hay Kubernetes, những ý ở đây vẫn giữ nguyên: restart policy, giới hạn fd, SIGTERM và thời gian chờ. Chỉ tên khoá
        đổi (<code>restart: unless-stopped</code>, <code>terminationGracePeriodSeconds</code>, <code>ulimits</code>). Xem{' '}
        <a href="#/lesson/docker-container">Docker container</a>.
      </p>

      <h2>Cách hoạt động</h2>
      <ol>
        <li>
          Unit file ở <code>/etc/systemd/system/*.service</code>. <code>daemon-reload</code> nạp lại; <code>enable</code> tạo symlink theo{' '}
          <code>WantedBy</code>; <code>start</code> chạy ngay.
        </li>
        <li>
          Khi start, systemd tạo một cgroup riêng, đổi sang <code>User=</code>, <code>chdir</code> vào <code>WorkingDirectory</code>, nạp{' '}
          <code>EnvironmentFile</code>, đặt rlimit (<code>LimitNOFILE</code>), rồi fork + exec <code>ExecStart</code>. Xem{' '}
          <a href="#/lesson/fork-exec-signals">fork, exec & signal</a>.
        </li>
        <li>
          Khi tiến trình chính thoát, systemd đọc mã thoát hoặc signal, đối chiếu với <code>Restart=</code>, chờ <code>RestartSec</code> rồi chạy
          lại, trừ khi đã vượt <code>StartLimitBurst</code> trong <code>StartLimitIntervalSec</code>.
        </li>
        <li>
          Khi stop: gửi <code>KillSignal</code> (SIGTERM) cho tiến trình chính, chờ tối đa <code>TimeoutStopSec</code>, sau đó SIGKILL cả cgroup.
        </li>
      </ol>

      <h2>Bảng tra: dòng nào cứu bạn khỏi chuyện gì</h2>
      <table>
        <thead>
          <tr>
            <th>Tình huống</th>
            <th>Thiếu / sai</th>
            <th>Đúng</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>App panic</td>
            <td>Restart=no (mặc định): nằm chết tới khi có người biết</td>
            <td>Restart=on-failure, RestartSec=2: mất ~3 giây</td>
          </tr>
          <tr>
            <td>Lỗi cấu hình làm app chết ngay</td>
            <td>Không có phanh: vòng restart vô hạn, spam log</td>
            <td>StartLimitBurst=5 / 60s → failed, có cảnh báo</td>
          </tr>
          <tr>
            <td>Reboot</td>
            <td>Chỉ start, quên enable; After=network.target</td>
            <td>enable + After/Wants=network-online.target</td>
          </tr>
          <tr>
            <td>1.500 kết nối</td>
            <td>Soft limit 1024: EMFILE, accept lỗi</td>
            <td>LimitNOFILE=65536</td>
          </tr>
          <tr>
            <td>Deploy</td>
            <td>TimeoutStopSec quá ngắn hoặc kill -9: cắt request</td>
            <td>SIGTERM + app drain + TimeoutStopSec lớn hơn request dài nhất</td>
          </tr>
          <tr>
            <td>App bị chiếm quyền</td>
            <td>User=root, ghi được mọi nơi</td>
            <td>User=app, NoNewPrivileges, ProtectSystem=strict</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>ExecStart tự daemonize hoặc có <code>&</code></b>: với <code>Type=simple</code>, tiến trình chính thoát ngay nên systemd tưởng service
          chết. Chạy ở tiền cảnh, ghi log ra stdout.
        </li>
        <li>
          <b>Sửa unit mà quên <code>daemon-reload</code></b>: systemd vẫn chạy cấu hình cũ. <code>systemctl status</code> có cảnh báo, nhưng ít ai
          đọc.
        </li>
        <li>
          <b>Sửa <code>limits.conf</code> để tăng fd</b>: chỉ áp dụng cho phiên đăng nhập qua PAM, không áp dụng cho service. Dùng{' '}
          <code>LimitNOFILE</code>.
        </li>
        <li>
          <b>Restart=always cho mọi thứ</b>: job một lần chạy xong thoát 0 cũng bị chạy lại mãi. Và không đặt StartLimit thì lỗi cấu hình thành
          vòng lặp.
        </li>
        <li>
          <b>Bí mật trong <code>Environment=</code></b>: ai cũng đọc được qua <code>systemctl show</code>. Dùng <code>EnvironmentFile</code> quyền
          600, hoặc <code>LoadCredential=</code>.
        </li>
        <li>
          <b>Sửa file gốc của gói</b> trong <code>/lib/systemd/system</code>: bị ghi đè khi nâng cấp. Dùng <code>systemctl edit</code> để tạo
          drop-in.
        </li>
      </ul>

      <h2>Tự kiểm chứng trên máy</h2>
      <pre>
        <code>{`systemctl status orders-api                  # trạng thái, PID, cgroup, 10 dòng log cuối
systemctl show orders-api -p Restart,NRestarts,LimitNOFILE,TimeoutStopUSec
cat /proc/$(systemctl show -p MainPID --value orders-api)/limits
journalctl -u orders-api -f                  # bám log
journalctl -u orders-api -b -p err           # lỗi từ lần boot này
systemd-analyze verify /etc/systemd/system/orders-api.service
systemd-analyze critical-chain orders-api.service
systemd-analyze security orders-api
sudo kill -9 $(systemctl show -p MainPID --value orders-api)   # thử Restart=
systemctl list-units --failed`}</code>
      </pre>

      <h2>Liên hệ với backend</h2>
      <ul>
        <li>
          App phải xử lý SIGTERM để dừng mềm: <a href="#/lesson/graceful-shutdown">Graceful shutdown</a>. systemd chỉ cho thời gian, không làm hộ.
        </li>
        <li>
          Mỗi kết nối là một fd: <a href="#/lesson/socket-api">Socket API</a>. Giám sát <code>process_open_fds</code>.
        </li>
        <li>
          Dùng lệnh shell để đọc log và /proc: <a href="#/lesson/linux-shell">Shell Linux</a>. Đĩa đầy vì log không xoay vòng:{' '}
          <a href="#/lesson/disk-full-incident">Sự cố đĩa đầy</a>.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'systemd-service',
  section: 'infra',
  order: 760.6,
  level: 'Junior',
  title: 'Chạy service bằng systemd',
  short: 'Unit, restart, journald, giới hạn',
  summary:
    'Chạy ứng dụng trên VM như dịch vụ thật: unit file, tự khởi động lại, phụ thuộc mạng, journalctl, giới hạn file mở (too many open files) và chạy bằng user không phải root.',
  code: [
    { name: 'api.service', lang: 'text', source: UNIT, caption: '/etc/systemd/system/orders-api.service' },
    { name: 'ops.sh', lang: 'shell', source: OPS, caption: 'Cài đặt, xem log, kiểm chứng' },
  ],
  inputs: [
    {
      key: 'scenario',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'crash', label: 'App crash' },
        { value: 'reboot', label: 'VM reboot' },
        { value: 'fdlimit', label: 'Quá nhiều kết nối' },
        { value: 'deploy', label: 'Dừng khi deploy' },
      ],
    },
    {
      key: 'mode',
      label: 'Cấu hình',
      type: 'select',
      options: [
        { value: 'wrong', label: 'Hay gặp (sai)' },
        { value: 'right', label: 'Đúng' },
      ],
      hint: 'Crash: thiếu Restart · Reboot: quên enable, network.target · Kết nối: thiếu LimitNOFILE · Deploy: TimeoutStopSec=5',
    },
  ],
  defaults: { scenario: 'crash', mode: 'wrong' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'kernel', label: 'systemd · đang dừng/khởi động' },
    { tone: 'app', label: 'Tiến trình app · lệnh gõ' },
    { tone: 'ok', label: 'Cấu hình đúng · chạy tốt' },
    { tone: 'danger', label: 'Cấu hình sai · lỗi' },
  ],
};

export default lesson;
