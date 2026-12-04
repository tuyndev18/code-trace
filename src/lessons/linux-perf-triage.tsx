import type { ReactNode } from 'react';
import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Stage } from '../viz/primitives';

/* ---------------- Dữ liệu các ca ---------------- */

type Cmd = 'uptime' | 'dmesg' | 'vmstat' | 'mpstat' | 'pidstat' | 'iostat' | 'free' | 'sardev' | 'sartcp' | 'top';
const CMDS: Cmd[] = ['uptime', 'dmesg', 'vmstat', 'mpstat', 'pidstat', 'iostat', 'free', 'sardev', 'sartcp', 'top'];
const CMD_LABEL: Record<Cmd, string> = {
  uptime: 'uptime',
  dmesg: 'dmesg',
  vmstat: 'vmstat',
  mpstat: 'mpstat',
  pidstat: 'pidstat',
  iostat: 'iostat',
  free: 'free',
  sardev: 'sar DEV',
  sartcp: 'sar TCP',
  top: 'top',
};
const CMD_LINE: Record<Cmd, number> = { uptime: 2, dmesg: 3, vmstat: 4, mpstat: 5, pidstat: 6, iostat: 7, free: 8, sardev: 9, sartcp: 10, top: 11 };
const CMD_TEXT: Record<Cmd, string> = {
  uptime: 'uptime',
  dmesg: 'dmesg -T | tail -5',
  vmstat: 'vmstat 1 3',
  mpstat: 'mpstat -P ALL 1 1',
  pidstat: 'pidstat 1 1',
  iostat: 'iostat -xz 1 2',
  free: 'free -m',
  sardev: 'sar -n DEV 1 1',
  sartcp: 'sar -n TCP,ETCP 1 1',
  top: 'top -bn1 | head -8',
};

type Res = 'cpu' | 'mem' | 'disk' | 'net';
type Cell = { by: Cmd; text: string; bad?: boolean };

interface VmRow {
  r: number; b: number; swpd: number; free: number; buff: number; cache: number; si: number; so: number;
  bi: number; bo: number; inn: number; cs: number; us: number; sy: number; id: number; wa: number; st: number;
}
interface CaseData {
  label: string;
  p99: string;
  p99After: string;
  alert: string;
  load: [number, number, number];
  dmesg: string[];
  vm: VmRow[];
  mpAll: [number, number, number, number, number];
  mpCores: [number, number, number, number, number][];
  pid: [number, number, number, number, number, number, string][];
  io: [string, number, number, number, number, number, number, number, number][];
  mem: { used: number; free: number; cache: number; avail: number; swap: number };
  dev: [number, number, number, number, number];
  tcp: [number, number, number, number, number];
  topState: string;
  topRes: string;
  topMem: string;
  find: Record<Cmd, string>;
  use: Record<Res, [Cell, Cell, Cell]>;
  culprit: Res;
  culpritText: string;
  mitigate: ReactNode;
  mitigateLog: string;
  root: { title: string; note: ReactNode; line: string; term: string[] };
}

const BENIGN = [
  '[Tue Oct 24 10:51:02 2026] ena 0000:00:05.0 eth0: Link is up',
  '[Tue Oct 24 10:51:03 2026] EXT4-fs (nvme1n1): mounted filesystem with ordered data mode',
  '[Tue Oct 24 10:51:09 2026] audit: type=1400 apparmor="STATUS" profile="ntpd"',
];

const NONE = (by: Cmd, text = 'không có'): Cell => ({ by, text });

const CASES: Record<string, CaseData> = {
  cpu: {
    label: 'CPU bão hoà',
    p99: '1,8 s',
    p99After: '140 ms',
    alert: 'p99 /login và /orders tăng từ 120 ms lên 1,8 s sau bản deploy 13:40. Lỗi 5xx chưa tăng.',
    load: [31.2, 24.51, 9.83],
    dmesg: BENIGN,
    vm: [
      { r: 30, b: 0, swpd: 0, free: 901240, buff: 212340, cache: 9921332, si: 0, so: 0, bi: 0, bo: 52, inn: 24110, cs: 41200, us: 88, sy: 9, id: 3, wa: 0, st: 0 },
      { r: 31, b: 0, swpd: 0, free: 899812, buff: 212344, cache: 9921400, si: 0, so: 0, bi: 0, bo: 40, inn: 24390, cs: 40980, us: 87, sy: 10, id: 3, wa: 0, st: 0 },
    ],
    mpAll: [87.9, 9.4, 0.0, 0.2, 2.5],
    mpCores: [
      [88.1, 9.0, 0, 0.2, 2.7], [87.0, 10.1, 0, 0.3, 2.6], [88.9, 8.8, 0, 0.1, 2.2], [87.5, 9.6, 0, 0.2, 2.7],
      [88.4, 9.1, 0, 0.2, 2.3], [87.2, 9.9, 0, 0.3, 2.6], [88.0, 9.3, 0, 0.1, 2.6], [88.2, 9.4, 0, 0.2, 2.2],
    ],
    pid: [[5120, 998, 702.0, 60.0, 762.0, 3, 'api'], [881, 0, 4.0, 3.0, 7.0, 1, 'vector'], [1, 0, 0.0, 1.0, 1.0, 0, 'systemd']],
    io: [['nvme0n1', 0, 8, 0, 64, 0, 0.4, 0.0, 0.6], ['nvme1n1', 1, 22, 8, 280, 0.3, 0.8, 0.02, 2.4]],
    mem: { used: 5210, free: 880, cache: 9897, avail: 10411, swap: 0 },
    dev: [21040, 19880, 9812, 24310, 2.0],
    tcp: [42, 310, 3, 0, 1],
    topState: 'R',
    topRes: '3.1g',
    topMem: '19.8',
    find: {
      uptime: 'Load 1 phút 31,2 trên 8 core, và đang tăng (5 phút 24,5; 15 phút 9,8). Có gần 4 lần số việc so với số core.',
      dmesg: 'Không có gì mới từ lúc boot: không OOM, không lỗi đĩa. Loại trừ nhanh.',
      vmstat: 'r = 30 > 8 core: 22 thread đang xếp hàng chờ CPU. us 88%, id 3%, wa 0, si/so 0: thuần CPU, không phải I/O hay swap.',
      mpstat: 'Cả 8 core đều ~88% usr, đều nhau: tải song song, không phải một luồng kẹt. Không có steal.',
      pidstat: 'api ăn 762% CPU (gần 8 core). Không ai khác đáng kể. Thủ phạm nằm trong chính app.',
      iostat: '%util dưới 3%, await dưới 1 ms. Đĩa rảnh.',
      free: 'available 10,4 GB. buff/cache 9,9 GB là cache có thể thu hồi, không phải RAM bị mất. Swap 0.',
      sardev: 'rx 9,8 MB/s, tx 24 MB/s trên card 10 Gbit: %ifutil 2%. Mạng rảnh.',
      sartcp: 'retrans 3/s trên ~20 nghìn segment/s: bình thường.',
      top: 'Xác nhận: 31 tiến trình/thread trạng thái R, api 762% CPU. Câu hỏi tiếp theo: app đang tính gì?',
    },
    use: {
      cpu: [
        { by: 'vmstat', text: 'U 97% (us+sy)', bad: true },
        { by: 'uptime', text: 'S load 31 / 8 core', bad: true },
        NONE('dmesg'),
      ],
      mem: [{ by: 'free', text: 'U avail 10,4 GB' }, { by: 'vmstat', text: 'S si/so 0' }, NONE('dmesg')],
      disk: [{ by: 'iostat', text: 'U %util 2%' }, { by: 'iostat', text: 'S aqu-sz 0,02' }, NONE('dmesg')],
      net: [{ by: 'sardev', text: 'U 2% của 10 Gbit' }, { by: 'sartcp', text: 'S estres 2/s' }, { by: 'sartcp', text: 'E retrans 3/s' }],
    },
    culprit: 'cpu',
    culpritText: 'CPU: dùng hết cả 8 core, hàng đợi gấp 4 lần',
    mitigate: (
      <>
        <p>
          Hỏi "13:40 đã đổi gì?": bản v3.8 nâng <code>bcrypt cost</code> từ 10 lên 13, tức mỗi lần băm mật khẩu tốn gấp 2³ = 8 lần CPU, đúng
          lúc chiến dịch email kéo người dùng đăng nhập.
        </p>
        <p>
          Giảm thiểu trước: rollback về v3.7 (hoặc tạm scale từ 4 lên 8 instance). p99 về 140 ms sau 3 phút. Nâng cost thì làm lại có kế hoạch:
          đo CPU mỗi lần băm, tính lại số máy cần.
        </p>
      </>
    ),
    mitigateLog: 'rollback api v3.8 → v3.7; load 31 → 6',
    root: {
      title: 'Đào sâu: hàm nào nóng?',
      note: (
        <p>
          <code>perf top</code> (hoặc <code>pprof</code> với Go, async-profiler với Java) cho thấy 71% thời gian CPU nằm trong mã hoá Blowfish
          của bcrypt. Không đoán, đo. Xem <a href="#/lesson/profiling">Profiling</a>.
        </p>
      ),
      line: '14',
      term: [
        'Samples: 412K of event \'cpu-clock\', 4000 Hz',
        'Overhead  Symbol',
        '  71.30%  golang.org/x/crypto/blowfish.encryptBlock',
        '   6.10%  runtime.mallocgc',
        '   3.40%  encoding/json.(*encodeState).string',
      ],
    },
  },

  single: {
    label: 'Một core 100%',
    p99: '2,6 s',
    p99After: '95 ms',
    alert: 'p99 toàn bộ API Node.js tăng lên 2,6 s. Dashboard CPU của máy chỉ 13%, team nghĩ "CPU còn dư".',
    load: [1.42, 1.38, 1.1],
    dmesg: BENIGN,
    vm: [
      { r: 1, b: 0, swpd: 0, free: 12410220, buff: 120300, cache: 1820400, si: 0, so: 0, bi: 0, bo: 18, inn: 3100, cs: 4200, us: 13, sy: 1, id: 86, wa: 0, st: 0 },
      { r: 2, b: 0, swpd: 0, free: 12409900, buff: 120300, cache: 1820410, si: 0, so: 0, bi: 0, bo: 12, inn: 3080, cs: 4150, us: 13, sy: 1, id: 86, wa: 0, st: 0 },
    ],
    mpAll: [12.6, 0.9, 0.0, 0.0, 86.5],
    mpCores: [
      [1.0, 0.5, 0, 0, 98.5], [2.1, 1.0, 0, 0, 96.9], [0.8, 0.4, 0, 0, 98.8], [98.9, 1.1, 0, 0, 0.0],
      [0.6, 0.3, 0, 0, 99.1], [1.2, 0.8, 0, 0, 98.0], [0.9, 0.6, 0, 0, 98.5], [1.1, 0.5, 0, 0, 98.4],
    ],
    pid: [[3301, 998, 97.0, 2.8, 99.8, 3, 'node'], [881, 0, 1.0, 1.0, 2.0, 5, 'vector'], [1, 0, 0.0, 0.0, 0.0, 0, 'systemd']],
    io: [['nvme0n1', 0, 4, 0, 32, 0, 0.3, 0.0, 0.2], ['nvme1n1', 0, 6, 0, 48, 0, 0.5, 0.0, 0.4]],
    mem: { used: 2210, free: 12120, cache: 1657, avail: 13500, swap: 0 },
    dev: [3120, 2980, 1210, 3010, 0.3],
    tcp: [8, 80, 0, 0, 0],
    topState: 'R',
    topRes: '1.4g',
    topMem: '8.9',
    find: {
      uptime: 'Load 1,4 trên 8 core: nhìn tưởng rảnh. Load chỉ đếm số việc, không nói việc đó dồn vào core nào.',
      dmesg: 'Không có gì bất thường.',
      vmstat: 'us 13%, id 86%, r 1–2. Theo trung bình thì CPU rảnh. Nhưng 13% ≈ 1/8: đúng bằng một core chạy hết công suất.',
      mpstat: 'CPU3 usr 98,9%, idle 0. Bảy core còn lại gần như ngủ. Nút cổ chai đơn luồng: event loop của Node.js.',
      pidstat: 'node 99,8% CPU, luôn trên CPU 3. Một tiến trình đơn luồng không thể vượt 100%.',
      iostat: 'Đĩa rảnh.',
      free: 'available 13,5 GB, không swap.',
      sardev: 'Băng thông thấp hơn hôm qua: app xử lý chậm nên nhận ít.',
      sartcp: 'Không retransmit. Mạng không có lỗi.',
      top: 'node 99,8%. Bấm phím 1 trong top để thấy từng core: chỉ CPU3 đỏ.',
    },
    use: {
      cpu: [
        { by: 'mpstat', text: 'U CPU3 = 99%', bad: true },
        { by: 'mpstat', text: 'S event loop kẹt', bad: true },
        NONE('dmesg'),
      ],
      mem: [{ by: 'free', text: 'U avail 13,5 GB' }, { by: 'vmstat', text: 'S si/so 0' }, NONE('dmesg')],
      disk: [{ by: 'iostat', text: 'U %util 0,4%' }, { by: 'iostat', text: 'S aqu-sz 0' }, NONE('dmesg')],
      net: [{ by: 'sardev', text: 'U 0,3%' }, { by: 'sartcp', text: 'S estres 0' }, { by: 'sartcp', text: 'E retrans 0' }],
    },
    culprit: 'cpu',
    culpritText: 'CPU, nhưng chỉ một core: luồng event loop bão hoà',
    mitigate: (
      <>
        <p>
          Một tiến trình Node chỉ dùng được một core cho JavaScript. Endpoint <code>/import</code> mới gọi <code>JSON.parse</code> trên body 38 MB,
          chặn event loop ~400 ms mỗi lần; mọi request khác xếp hàng sau nó.
        </p>
        <p>
          Giảm thiểu: chạy 8 tiến trình (cluster / 8 replica) để dùng hết core, giới hạn body 5 MB. Sửa gốc: chuyển parse lớn sang worker thread
          hoặc stream. p99 về 95 ms.
        </p>
      </>
    ),
    mitigateLog: 'node cluster x8, body limit 5mb; p99 2.6s → 95ms',
    root: {
      title: 'Đào sâu: cái gì chặn event loop?',
      note: (
        <p>
          <code>perf top</code> trên PID node (hoặc <code>--cpu-prof</code>, clinic flame) cho thấy <code>JSON.parse</code> chiếm phần lớn thời gian,
          gọi từ handler <code>/import</code>. Đo event loop lag (<code>monitorEventLoopDelay</code>) để có cảnh báo sớm.
        </p>
      ),
      line: '14',
      term: [
        'Samples: 98K of event \'cpu-clock\', 4000 Hz',
        'Overhead  Symbol',
        '  58.20%  v8::internal::JsonParser<unsigned char>::ParseJsonValue',
        '  12.70%  v8::internal::Heap::Scavenge',
        '   4.10%  Builtins_StringPrototypeSlice',
      ],
    },
  },

  swap: {
    label: 'Hết RAM, swap',
    p99: '4,2 s',
    p99After: '160 ms',
    alert: 'p99 tăng dần từ 13:30, giờ 4,2 s. Agent log (vector) cũng ngừng gửi log từ 13:58.',
    load: [9.84, 7.12, 3.4],
    dmesg: [
      '[Thu Dec  4 13:58:41 2026] vector invoked oom-killer: gfp_mask=0x140cca, order=0',
      '[Thu Dec  4 13:58:41 2026] oom-kill:constraint=CONSTRAINT_NONE,task=vector,pid=2211,uid=0',
      '[Thu Dec  4 13:58:41 2026] Out of memory: Killed process 2211 (vector) anon-rss:410112kB',
    ],
    vm: [
      { r: 3, b: 6, swpd: 3912000, free: 141000, buff: 2100, cache: 98000, si: 2140, so: 3620, bi: 9100, bo: 14600, inn: 8100, cs: 12000, us: 18, sy: 14, id: 46, wa: 22, st: 0 },
      { r: 4, b: 7, swpd: 3931400, free: 138200, buff: 2096, cache: 97000, si: 2380, so: 3410, bi: 9840, bo: 13900, inn: 8240, cs: 12300, us: 17, sy: 15, id: 45, wa: 23, st: 0 },
    ],
    mpAll: [17.6, 14.2, 22.4, 0.0, 45.8],
    mpCores: [
      [19.0, 15.1, 21.0, 0, 44.9], [16.2, 13.8, 23.9, 0, 46.1], [18.8, 14.0, 22.0, 0, 45.2], [17.1, 14.5, 22.6, 0, 45.8],
      [17.9, 13.9, 22.1, 0, 46.1], [16.8, 14.6, 23.0, 0, 45.6], [17.5, 14.1, 22.2, 0, 46.2], [17.5, 13.6, 22.4, 0, 46.5],
    ],
    pid: [[5120, 998, 150.0, 60.0, 210.0, 2, 'api'], [97, 0, 0.0, 38.0, 38.0, 6, 'kswapd0'], [1, 0, 0.0, 1.0, 1.0, 0, 'systemd']],
    io: [['nvme0n1', 2140, 905, 8560, 14500, 4.8, 9.2, 18.1, 92.0], ['nvme1n1', 1, 20, 8, 240, 0.4, 0.9, 0.02, 2.0]],
    mem: { used: 15610, free: 138, cache: 239, avail: 205, swap: 3820 },
    dev: [15210, 14020, 7020, 17100, 1.4],
    tcp: [30, 220, 4, 0, 1],
    topState: 'D',
    topRes: '14.6g',
    topMem: '91.3',
    find: {
      uptime: 'Load 9,8 trên 8 core, tăng dần trong 15 phút. Chưa rõ là CPU hay I/O: load của Linux đếm cả tiến trình chờ đĩa (trạng thái D).',
      dmesg: 'OOM killer đã giết vector lúc 13:58. Bộ nhớ đã cạn thật. Dòng này giải thích luôn vì sao log ngừng.',
      vmstat: 'si 2.140 và so 3.620 KB/s liên tục, swpd 3,9 GB, free 140 MB. b = 6: tiến trình chờ đọc trang từ swap. wa 22%.',
      mpstat: 'usr thấp, nhưng sys 14% và iowait 22%: kernel bận đổi trang ra vào.',
      pidstat: 'kswapd0 ăn 38% CPU: tiến trình kernel đi thu hồi trang nhớ. Dấu hiệu điển hình của thiếu RAM.',
      iostat: 'nvme0n1 (ổ chứa swap) %util 92%, aqu-sz 18. Đĩa bận là hậu quả của swap, không phải nguyên nhân.',
      free: 'available 205 MB trên 16 GB; swap đã dùng 3,8 GB. buff/cache chỉ còn 239 MB: kernel đã ép hết cache.',
      sardev: 'Mạng bình thường, thấp hơn một chút vì app chậm.',
      sartcp: 'retrans 4/s: bình thường.',
      top: 'api RES 14,6 GB, %MEM 91%, trạng thái D (đang chờ trang). Thủ phạm: chính api phình bộ nhớ.',
    },
    use: {
      cpu: [{ by: 'vmstat', text: 'U 32% (us+sy)' }, { by: 'vmstat', text: 'S r=4 / 8 core' }, NONE('dmesg')],
      mem: [
        { by: 'free', text: 'U avail 205 MB', bad: true },
        { by: 'vmstat', text: 'S si/so 2k/3k KB/s', bad: true },
        { by: 'dmesg', text: 'E OOM kill', bad: true },
      ],
      disk: [{ by: 'iostat', text: 'U %util 92% (swap)', bad: true }, { by: 'iostat', text: 'S aqu-sz 18' }, NONE('dmesg')],
      net: [{ by: 'sardev', text: 'U 1,4%' }, { by: 'sartcp', text: 'S estres 0' }, { by: 'sartcp', text: 'E retrans 4/s' }],
    },
    culprit: 'mem',
    culpritText: 'Bộ nhớ: api chiếm 14,6 GB, swap kéo cả đĩa theo',
    mitigate: (
      <>
        <p>
          Mua thời gian: rút instance khỏi LB và restart api (bộ nhớ về 1,2 GB), lần lượt từng máy. p99 về 160 ms. Restart không phải sửa lỗi:
          bộ nhớ sẽ lại tăng sau vài giờ.
        </p>
        <p>
          Đặt giới hạn để lần sau chết sạch thay vì swap kéo dài: <code>MemoryMax=</code> trong systemd hoặc limit của container, và{' '}
          <code>GOMEMLIMIT</code> / <code>-Xmx</code> thấp hơn giới hạn đó.
        </p>
      </>
    ),
    mitigateLog: 'restart api lần lượt; RSS 14.6G → 1.2G; si/so 0',
    root: {
      title: 'Đào sâu: ai phình bộ nhớ?',
      note: (
        <p>
          <code>pidstat -r 1</code> cho thấy RSS của api tăng đều ~600 MB mỗi giờ và majflt/s cao (đọc trang từ swap). Heap profile chỉ ra một map
          cache theo query string không có giới hạn kích thước. Xem <a href="#/lesson/memory-leak">Rò rỉ bộ nhớ</a> và{' '}
          <a href="#/lesson/oom-incident">sự cố OOM</a>.
        </p>
      ),
      line: '16',
      term: [
        'UID       PID  minflt/s  majflt/s     VSZ     RSS   %MEM  Command',
        '998      5120   1210.00    820.00  16.1g   14.6g  91.30  api',
        '0          97      0.00      0.00      0       0   0.00  kswapd0',
      ],
    },
  },

  disk: {
    label: 'Đĩa nghẽn',
    p99: '2,4 s',
    p99After: '110 ms',
    alert: 'p99 POST /orders tăng lên 2,4 s từ 14:00. GET vẫn nhanh. CPU trên dashboard chỉ 13%.',
    load: [14.2, 11.8, 6.1],
    dmesg: [
      '[Thu Dec  4 14:03:05 2026] INFO: task api:5133 blocked for more than 120 seconds.',
      '[Thu Dec  4 14:03:05 2026] INFO: task jbd2/nvme1n1-8:412 blocked for more than 120 seconds.',
      '[Thu Dec  4 14:03:05 2026]       Not tainted 6.8.0-51-generic #52-Ubuntu',
    ],
    vm: [
      { r: 1, b: 13, swpd: 0, free: 3200400, buff: 120200, cache: 9800120, si: 0, so: 0, bi: 210, bo: 124000, inn: 6100, cs: 9000, us: 9, sy: 4, id: 49, wa: 38, st: 0 },
      { r: 2, b: 12, swpd: 0, free: 3190100, buff: 120200, cache: 9810300, si: 0, so: 0, bi: 190, bo: 125100, inn: 6080, cs: 8950, us: 9, sy: 4, id: 48, wa: 39, st: 0 },
    ],
    mpAll: [9.1, 4.0, 38.2, 0.0, 48.7],
    mpCores: [
      [9.5, 4.1, 37.0, 0, 49.4], [8.8, 3.9, 39.1, 0, 48.2], [9.2, 4.2, 38.0, 0, 48.6], [9.0, 3.8, 38.5, 0, 48.7],
      [9.3, 4.0, 37.9, 0, 48.8], [8.7, 4.1, 38.8, 0, 48.4], [9.4, 3.9, 38.1, 0, 48.6], [9.0, 4.0, 38.3, 0, 48.7],
    ],
    pid: [[5120, 998, 32.0, 9.0, 41.0, 4, 'api'], [7702, 998, 12.0, 6.0, 18.0, 1, 'report-export'], [412, 0, 0.0, 2.0, 2.0, 6, 'jbd2/nvme1n1-8']],
    io: [['nvme0n1', 0, 6, 0, 48, 0, 0.4, 0.0, 0.5], ['nvme1n1', 12, 980, 96, 124800, 210.0, 188.4, 41.5, 100.0]],
    mem: { used: 2980, free: 3125, cache: 9882, avail: 12510, swap: 0 },
    dev: [12010, 11020, 5400, 13100, 1.1],
    tcp: [20, 180, 2, 0, 0],
    topState: 'D',
    topRes: '1.3g',
    topMem: '8.1',
    find: {
      uptime: 'Load 14,2 trên 8 core. Nhưng dashboard CPU chỉ 13%: load cao mà CPU rảnh gần như luôn là tiến trình bị chặn trong I/O (D).',
      dmesg: 'hung_task: api và jbd2 (journal của ext4) bị chặn hơn 120 giây trên nvme1n1. Đĩa có vấn đề, ít nhất là quá tải.',
      vmstat: 'b = 13: 13 tiến trình chờ I/O. wa 38%, bo 124.000 KB/s (ghi ~124 MB/s). r chỉ 1–2: CPU không thiếu.',
      mpstat: '%iowait 38% đều trên mọi core. iowait là CPU rảnh trong lúc có I/O đang chờ, không phải CPU bận.',
      pidstat: 'Không ai ăn nhiều CPU. report-export là tên lạ: job xuất báo cáo chạy trên cùng máy.',
      iostat: 'nvme1n1: %util 100%, w_await 188 ms (bình thường < 2 ms), aqu-sz 41, wkB/s 124.800 ≈ trần 125 MB/s của ổ gp3.',
      free: 'available 12,5 GB, không swap. Bộ nhớ ổn.',
      sardev: 'Mạng thấp, bình thường.',
      sartcp: 'retrans 2/s. Không có lỗi mạng.',
      top: 'api ở trạng thái D (uninterruptible sleep): đang chờ fsync ghi audit log xuống nvme1n1.',
    },
    use: {
      cpu: [{ by: 'vmstat', text: 'U 13% (us+sy)' }, { by: 'vmstat', text: 'S r=2 / 8 core' }, NONE('dmesg')],
      mem: [{ by: 'free', text: 'U avail 12,5 GB' }, { by: 'vmstat', text: 'S si/so 0' }, NONE('dmesg')],
      disk: [
        { by: 'iostat', text: 'U %util 100%', bad: true },
        { by: 'iostat', text: 'S aqu-sz 41, 188 ms', bad: true },
        { by: 'dmesg', text: 'E hung_task 120 s', bad: true },
      ],
      net: [{ by: 'sardev', text: 'U 1,1%' }, { by: 'sartcp', text: 'S estres 0' }, { by: 'sartcp', text: 'E retrans 2/s' }],
    },
    culprit: 'disk',
    culpritText: 'Đĩa nvme1n1: chạm trần thông lượng, hàng đợi 41',
    mitigate: (
      <>
        <p>
          Job <code>report-export</code> (cron 14:00) ghi file tạm 20 GB lên cùng ổ với audit log của api. Ổ gp3 có trần 125 MB/s; job chiếm gần
          hết, mỗi <code>fsync</code> của api phải xếp hàng sau.
        </p>
        <p>
          Giảm thiểu: hạ ưu tiên I/O của job (<code>ionice -c3 -p 7702</code>) hoặc dừng nó. p99 về 110 ms trong 1 phút. Sửa lâu dài: chuyển job sang
          máy riêng / ổ riêng, tăng throughput gp3, ghi audit log theo lô.
        </p>
      </>
    ),
    mitigateLog: 'ionice -c3 report-export; w_await 188ms → 1.1ms',
    root: {
      title: 'Đào sâu: ai đang ghi?',
      note: (
        <p>
          <code>pidstat -d 1</code> xếp tiến trình theo kB ghi mỗi giây: report-export 121 MB/s, api chỉ 3 MB/s. <code>iotop</code> cũng làm được,
          nhưng thường không cài sẵn. Xem <a href="#/lesson/file-system">Hệ thống file</a> và{' '}
          <a href="#/lesson/disk-full-incident">Sự cố đĩa đầy</a>.
        </p>
      ),
      line: '15',
      term: [
        'UID       PID   kB_rd/s   kB_wr/s kB_ccwr/s iodelay  Command',
        '998      7702      0.00 121400.00      0.00     312  report-export',
        '998      5120      0.00   3120.00      0.00     944  api',
        '0         412      0.00    310.00      0.00      88  jbd2/nvme1n1-8',
      ],
    },
  },

  steal: {
    label: 'Steal: hàng xóm VM',
    p99: '1,6 s',
    p99After: '130 ms',
    alert: 'Chỉ api-07 chậm, p99 1,6 s; 5 máy khác cùng nhóm vẫn 130 ms. Không deploy gì mới, traffic chia đều.',
    load: [9.1, 8.7, 6.2],
    dmesg: BENIGN,
    vm: [
      { r: 12, b: 0, swpd: 0, free: 8920100, buff: 210100, cache: 4910220, si: 0, so: 0, bi: 0, bo: 40, inn: 14100, cs: 26000, us: 48, sy: 6, id: 2, wa: 0, st: 44 },
      { r: 11, b: 0, swpd: 0, free: 8919800, buff: 210100, cache: 4910300, si: 0, so: 0, bi: 0, bo: 36, inn: 14080, cs: 25800, us: 47, sy: 6, id: 2, wa: 0, st: 45 },
    ],
    mpAll: [47.6, 6.1, 0.0, 44.3, 2.0],
    mpCores: [
      [48.0, 6.0, 0, 44.1, 1.9], [47.2, 6.3, 0, 44.6, 1.9], [47.9, 5.9, 0, 44.0, 2.2], [47.5, 6.2, 0, 44.4, 1.9],
      [47.8, 6.0, 0, 44.2, 2.0], [47.1, 6.4, 0, 44.5, 2.0], [48.1, 6.0, 0, 43.9, 2.0], [47.2, 6.0, 0, 44.6, 2.2],
    ],
    pid: [[5120, 998, 370.0, 32.0, 402.0, 2, 'api'], [881, 0, 3.0, 2.0, 5.0, 6, 'vector'], [1, 0, 0.0, 1.0, 1.0, 0, 'systemd']],
    io: [['nvme0n1', 0, 6, 0, 48, 0, 0.4, 0.0, 0.5], ['nvme1n1', 1, 18, 8, 220, 0.3, 0.8, 0.02, 2.1]],
    mem: { used: 4120, free: 8710, cache: 3157, avail: 11500, swap: 0 },
    dev: [14020, 13110, 6510, 16200, 1.3],
    tcp: [30, 210, 2, 0, 0],
    topState: 'R',
    topRes: '2.6g',
    topMem: '16.3',
    find: {
      uptime: 'Load 9,1 trên 8 core: hơi quá tải, nhưng traffic của máy này không cao hơn máy khác.',
      dmesg: 'Không có gì bất thường.',
      vmstat: 'st 44%: gần một nửa thời gian, hypervisor đưa core vật lý cho VM khác. r = 12 > 8 vì mỗi việc chạy lâu hơn.',
      mpstat: '%steal ~44% đều trên mọi core. App chỉ còn khoảng một nửa CPU thật mà nó tưởng mình có.',
      pidstat: 'api 402% CPU, giống hệt hôm qua với cùng traffic. App không đổi; máy bên dưới đổi.',
      iostat: 'Đĩa rảnh.',
      free: 'available 11,5 GB. Bộ nhớ ổn.',
      sardev: 'Mạng bình thường.',
      sartcp: 'retrans 2/s. Bình thường.',
      top: 'Dòng %Cpu(s): 44,3 st. Đây là con số duy nhất khác hẳn 5 máy còn lại.',
    },
    use: {
      cpu: [
        { by: 'vmstat', text: 'U 54% + st 44%', bad: true },
        { by: 'vmstat', text: 'S r=12 / 8 core', bad: true },
        NONE('dmesg'),
      ],
      mem: [{ by: 'free', text: 'U avail 11,5 GB' }, { by: 'vmstat', text: 'S si/so 0' }, NONE('dmesg')],
      disk: [{ by: 'iostat', text: 'U %util 2%' }, { by: 'iostat', text: 'S aqu-sz 0,02' }, NONE('dmesg')],
      net: [{ by: 'sardev', text: 'U 1,3%' }, { by: 'sartcp', text: 'S estres 0' }, { by: 'sartcp', text: 'E retrans 2/s' }],
    },
    culprit: 'cpu',
    culpritText: 'CPU bị lấy mất: steal 44% do VM khác trên cùng host',
    mitigate: (
      <>
        <p>
          Máy chủ vật lý bên dưới đang chia core cho VM khác ồn ào (hoặc instance burstable đã hết CPU credit). App không làm gì sai.
        </p>
        <p>
          Giảm thiểu: rút api-07 khỏi LB, <b>stop rồi start</b> (không phải reboot) để cloud đặt VM lên host khác. p99 về 130 ms. Nếu lặp lại: đổi sang
          loại instance không burstable, hoặc dedicated host.
        </p>
      </>
    ),
    mitigateLog: 'stop/start api-07 → host mới; st 44% → 0%',
    root: {
      title: 'Đào sâu: so sánh với máy cùng nhóm',
      note: (
        <p>
          Chạy cùng một lệnh trên máy khoẻ (api-08) để có mốc so sánh. Cùng traffic, cùng bản build, chỉ khác cột <code>st</code>. Nếu là instance
          burstable (t3, B-series), xem thêm CPU credit balance trên console cloud.
        </p>
      ),
      line: '4',
      term: [
        '$ ssh api-08 vmstat 1 2 | tail -1',
        ' 4  0      0 8912000 210000 4911000    0    0     0    38 14000 25900 47  6 47  0  0',
        '$ vmstat 1 2 | tail -1   # api-07',
        '12  0      0 8919800 210100 4910300    0    0     0    36 14080 25800 47  6  2  0 45',
      ],
    },
  },
};

/* ---------------- Định dạng output ---------------- */

const p = (v: number | string, w: number) => String(v).padStart(w);
const f2 = (v: number) => v.toFixed(2);

function output(cmd: Cmd, c: CaseData): string[] {
  switch (cmd) {
    case 'uptime':
      return [` 14:03:12 up 41 days,  3:12,  1 user,  load average: ${c.load.map(f2).join(', ')}`, '$ nproc', '8'];
    case 'dmesg':
      return c.dmesg;
    case 'vmstat':
      return [
        'procs -----------memory---------- ---swap-- -----io---- -system-- ------cpu-----',
        ' r  b   swpd   free   buff  cache   si   so    bi    bo   in   cs us sy id wa st',
        ...c.vm.map(
          (v) =>
            `${p(v.r, 2)}${p(v.b, 3)}${p(v.swpd, 7)}${p(v.free, 9)}${p(v.buff, 7)}${p(v.cache, 8)}${p(v.si, 5)}${p(v.so, 5)}${p(v.bi, 6)}${p(v.bo, 7)}${p(v.inn, 6)}${p(v.cs, 6)}${p(v.us, 3)}${p(v.sy, 3)}${p(v.id, 3)}${p(v.wa, 3)}${p(v.st, 3)}`,
        ),
      ];
    case 'mpstat': {
      const row = (name: string, a: number[]) => `14:03:21  ${p(name, 4)}${a.map((x) => p(x.toFixed(2), 9)).join('')}`;
      return [
        '14:03:21   CPU    %usr     %sys  %iowait   %steal    %idle   (rút gọn cột)',
        row('all', c.mpAll),
        ...c.mpCores.map((a, i) => row(String(i), a)),
      ];
    }
    case 'pidstat':
      return [
        '14:03:31   UID      PID    %usr %system   %CPU   CPU  Command',
        ...c.pid.map((r) => `14:03:31 ${p(r[1], 5)} ${p(r[0], 8)}${p(r[2].toFixed(2), 8)}${p(r[3].toFixed(2), 8)}${p(r[4].toFixed(2), 8)}${p(r[5], 6)}  ${r[6]}`),
      ];
    case 'iostat':
      return [
        'Device       r/s     w/s     rkB/s     wkB/s r_await w_await aqu-sz  %util',
        ...c.io.map(
          (d) =>
            `${d[0].padEnd(9)}${p(d[1].toFixed(1), 7)}${p(d[2].toFixed(1), 8)}${p(d[3].toFixed(1), 10)}${p(d[4].toFixed(1), 10)}${p(d[5].toFixed(2), 8)}${p(d[6].toFixed(2), 8)}${p(d[7].toFixed(2), 7)}${p(d[8].toFixed(1), 7)}`,
        ),
      ];
    case 'free':
      return [
        '               total        used        free      shared  buff/cache   available',
        `Mem:           15987${p(c.mem.used, 12)}${p(c.mem.free, 12)}          12${p(c.mem.cache, 12)}${p(c.mem.avail, 12)}`,
        `Swap:           4095${p(c.mem.swap, 12)}${p(4095 - c.mem.swap, 12)}`,
      ];
    case 'sardev':
      return [
        '14:03:51     IFACE   rxpck/s   txpck/s    rxkB/s    txkB/s   %ifutil',
        `14:03:52      eth0${p(c.dev[0].toFixed(2), 10)}${p(c.dev[1].toFixed(2), 10)}${p(c.dev[2].toFixed(2), 10)}${p(c.dev[3].toFixed(2), 10)}${p(c.dev[4].toFixed(2), 10)}`,
      ];
    case 'sartcp':
      return [
        '14:04:01  active/s passive/s',
        `14:04:02 ${p(c.tcp[0].toFixed(2), 9)}${p(c.tcp[1].toFixed(2), 10)}`,
        '14:04:01  atmptf/s  estres/s retrans/s isegerr/s   orsts/s',
        `14:04:02 ${p('0.00', 9)}${p(c.tcp[3].toFixed(2), 10)}${p(c.tcp[2].toFixed(2), 10)}${p('0.00', 10)}${p(c.tcp[4].toFixed(2), 10)}`,
      ];
    case 'top': {
      const v = c.vm[1];
      const ni = '0.0';
      return [
        `top - 14:04:10 up 41 days,  load average: ${c.load.map(f2).join(', ')}`,
        `%Cpu(s): ${c.mpAll[0].toFixed(1)} us, ${c.mpAll[1].toFixed(1)} sy, ${ni} ni, ${c.mpAll[4].toFixed(1)} id, ${c.mpAll[2].toFixed(1)} wa, ${c.mpAll[3].toFixed(1)} st`,
        `MiB Mem :  15987 total, ${p(c.mem.free, 6)} free, ${p(c.mem.used, 6)} used, ${p(c.mem.cache, 6)} buff/cache`,
        `MiB Swap:   4095 total, ${p(4095 - c.mem.swap, 6)} free, ${p(c.mem.swap, 6)} used. ${p(c.mem.avail, 6)} avail Mem`,
        '    PID USER      RES  S  %CPU  %MEM  COMMAND',
        `${p(c.pid[0][0], 7)} app   ${p(c.topRes, 7)}  ${c.topState} ${p(c.pid[0][4].toFixed(1), 5)} ${p(c.topMem, 5)}  ${c.pid[0][6]}`,
        `${p(c.pid[1][0], 7)} ${c.pid[1][1] ? 'app ' : 'root'}  ${p('-', 7)}  ${v.b > 3 && c.pid[1][6] === 'report-export' ? 'D' : 'S'} ${p(c.pid[1][4].toFixed(1), 5)} ${p('-', 5)}  ${c.pid[1][6]}`,
      ];
    }
  }
}

/** Những dòng output cần tô đỏ (chứa con số bất thường). */
function badLines(cmd: Cmd, c: CaseData): number[] {
  const id = Object.keys(CASES).find((k) => CASES[k] === c);
  const m: Record<string, Partial<Record<Cmd, number[]>>> = {
    cpu: { uptime: [0], vmstat: [2, 3], mpstat: [1], pidstat: [1], top: [1, 5] },
    single: { mpstat: [5], pidstat: [1], top: [5] },
    swap: { uptime: [0], dmesg: [0, 1, 2], vmstat: [2, 3], pidstat: [2], iostat: [1], free: [1, 2], top: [2, 3, 5] },
    disk: { uptime: [0], dmesg: [0, 1], vmstat: [2, 3], mpstat: [1], iostat: [2], top: [5] },
    steal: { vmstat: [2, 3], mpstat: [1], top: [1] },
  };
  return m[id ?? '']?.[cmd] ?? [];
}

/* ---------------- Mô hình ---------------- */

interface S {
  stage: 'alert' | 'use' | 'cmd' | 'verdict' | 'fix' | 'root' | 'pitfall' | 'prevent' | 'done';
  cmd: Cmd | null;
  done: Cmd[];
  p99: string;
  term: { text: string; kind: 'cmd' | 'out' | 'bad' | 'ok' }[];
  panelTitle: string;
  panel: string;
  panelTone: Tone;
  verdict: boolean;
}

const HOW: Record<Cmd, ReactNode> = {
  uptime: (
    <p>
      <b>uptime</b>: load average 1, 5, 15 phút. So với số core (<code>nproc</code>). Ba con số còn cho biết xu hướng: 1 phút lớn hơn 15 phút là
      đang xấu đi. Trên Linux, load đếm cả tiến trình đang chạy, chờ CPU <i>và</i> chờ I/O không ngắt được (trạng thái D).
    </p>
  ),
  dmesg: (
    <p>
      <b>dmesg</b>: thông điệp của kernel. Tìm nhanh những thứ kernel đã thấy mà app không biết: OOM killer, lỗi I/O, ổ đĩa reset, tác vụ bị chặn
      quá lâu, gói TCP bị drop. Mất 2 giây, có thể kết thúc cuộc điều tra ngay.
    </p>
  ),
  vmstat: (
    <p>
      <b>vmstat 1</b>: bỏ dòng đầu (trung bình từ lúc boot). <code>r</code> = số thread chạy/chờ CPU (so với số core), <code>b</code> = bị chặn
      chờ I/O, <code>si/so</code> = swap vào/ra (khác 0 là thiếu RAM), <code>us sy id wa st</code> = CPU cho user, kernel, rảnh, chờ I/O, bị
      hypervisor lấy.
    </p>
  ),
  mpstat: (
    <p>
      <b>mpstat -P ALL 1</b>: từng core. Tải đều trên mọi core là tải song song; một core 100% còn lại rảnh là nút cổ chai <b>đơn luồng</b> (event
      loop, một lock nóng, một thread GC). Cột <code>%steal</code> và <code>%iowait</code> theo từng core.
    </p>
  ),
  pidstat: (
    <p>
      <b>pidstat 1</b>: giống top nhưng in theo dòng, giữ lại được lịch sử. <code>%CPU</code> 762 nghĩa là ~7,6 core. Biết tài nguyên nào bận rồi,
      giờ biết ai làm nó bận.
    </p>
  ),
  iostat: (
    <p>
      <b>iostat -xz 1</b>: theo từng ổ. <code>r_await/w_await</code> = thời gian một I/O chờ + phục vụ (ms), <code>aqu-sz</code> = độ dài hàng đợi
      trung bình, <code>%util</code> = phần thời gian ổ bận. Với SSD/NVMe xử lý song song, %util 100% chưa chắc là hết sức; await và aqu-sz mới
      cho biết bão hoà.
    </p>
  ),
  free: (
    <p>
      <b>free -m</b>: nhìn cột <code>available</code>, không nhìn <code>free</code>. <code>buff/cache</code> là page cache, kernel trả lại ngay khi
      app cần, không phải "RAM bị mất". Swap đang dùng nhiều mới đáng lo.
    </p>
  ),
  sardev: (
    <p>
      <b>sar -n DEV 1</b>: gói và kB mỗi giây theo card mạng. So với băng thông card (vd 10 Gbit ≈ 1,25 GB/s). Gần trần thì mạng là nút cổ chai.
    </p>
  ),
  sartcp: (
    <p>
      <b>sar -n TCP,ETCP 1</b>: <code>active/s</code> kết nối đi, <code>passive/s</code> kết nối đến, <code>retrans/s</code> gói gửi lại. Retransmit
      cao là dấu hiệu mạng mất gói hoặc phía kia quá tải. <code>ss -s</code> đếm socket theo trạng thái.
    </p>
  ),
  top: (
    <p>
      <b>top</b>: nhìn lại toàn cảnh, kiểm tra kết luận. Cột <code>S</code>: R đang chạy, S ngủ, D chờ I/O không ngắt được. Phím <code>1</code> hiện
      từng core, <code>M</code> sắp theo bộ nhớ.
    </p>
  ),
};

function build(inputs: Record<string, unknown>) {
  const key = String(inputs.case ?? 'cpu');
  const c = CASES[key] ?? CASES.cpu;
  const r = recorder<S>({
    stage: 'alert',
    cmd: null,
    done: [],
    p99: c.p99,
    term: [{ text: '$ ssh api-07', kind: 'cmd' }, { text: 'Welcome to Ubuntu 24.04.1 LTS (GNU/Linux 6.8.0-51-generic x86_64)', kind: 'out' }],
    panelTitle: 'Cảnh báo',
    panel: c.alert,
    panelTone: 'danger',
    verdict: false,
  });

  r.step({
    title: `14:02 cảnh báo: p99 ${c.p99}`,
    note: (
      <>
        <p>
          On-call nhận cảnh báo: <b>{c.alert}</b>
        </p>
        <p>
          Bạn SSH vào <code>api-07</code> (8 vCPU, 16 GB RAM, ổ dữ liệu <code>nvme1n1</code>). Chưa biết gì. Mục tiêu trong 60 giây đầu: tìm ra{' '}
          <b>tài nguyên nào</b> đang nghẽn, chứ chưa phải dòng code nào.
        </p>
      </>
    ),
    code: 'triage.sh:1',
    log: log.warn(`alert: api p99 ${c.p99} > 500ms for 5m`),
  });

  r.step(
    {
      title: 'Phương pháp USE: một bảng để không bỏ sót',
      note: (
        <>
          <p>
            Với <b>mỗi tài nguyên</b> (CPU, bộ nhớ, đĩa, mạng) hỏi ba câu: <b>U</b>tilization (bận bao nhiêu phần trăm thời gian), <b>S</b>aturation
            (có việc phải xếp hàng chờ không), <b>E</b>rrors (có lỗi không). Bốn ô bên dưới đang là dấu hỏi.
          </p>
          <p>
            Mười lệnh có sẵn trên hầu hết server (gói <code>sysstat</code> cho mpstat, pidstat, iostat, sar) lấp đầy bảng này. Không đoán, không
            restart vội: restart xoá mất bằng chứng.
          </p>
        </>
      ),
      code: 'triage.sh:1-11',
    },
    (s) => {
      s.stage = 'use';
      s.panelTitle = 'USE cho từng tài nguyên';
      s.panel = 'U: bận bao nhiêu %. S: có hàng đợi không. E: có lỗi không. Ô đỏ đầu tiên thường là manh mối chính.';
      s.panelTone = 'kernel';
    },
  );

  CMDS.forEach((cmd, i) => {
    const out = output(cmd, c);
    const bad = badLines(cmd, c);
    r.step(
      {
        title: `${i + 1}. ${CMD_TEXT[cmd]}`,
        note: (
          <>
            {HOW[cmd]}
            <p>
              <b>Ở ca này:</b> {c.find[cmd]}
            </p>
          </>
        ),
        code: `triage.sh:${CMD_LINE[cmd]}`,
        log: bad.length ? log.warn(`${CMD_LABEL[cmd]}: có số bất thường`) : log.os(`${CMD_LABEL[cmd]}: bình thường`),
      },
      (s) => {
        s.stage = 'cmd';
        s.cmd = cmd;
        s.done = [...s.done, cmd];
        s.term = [{ text: `$ ${CMD_TEXT[cmd]}`, kind: 'cmd' }, ...out.map((t, j) => ({ text: t, kind: bad.includes(j) ? ('bad' as const) : ('out' as const) }))];
        s.panelTitle = `Đọc ${CMD_LABEL[cmd]}`;
        s.panel = c.find[cmd];
        s.panelTone = bad.length ? 'danger' : 'ok';
      },
    );
  });

  r.step(
    {
      title: `Kết luận: ${c.culpritText}`,
      note: (
        <>
          <p>
            Bảng USE đã đầy. Ô đỏ dồn về <b>{RES_LABEL[c.culprit]}</b>. Các tài nguyên khác có số liệu bình thường, nên đã được <b>loại trừ</b> bằng
            bằng chứng chứ không phải bằng cảm giác.
          </p>
          {c.culprit !== 'disk' && key === 'swap' ? (
            <p className="muted">Đĩa cũng đỏ, nhưng đó là hậu quả: đĩa bận vì đang chứa swap. Chữa bộ nhớ thì đĩa tự hết bận.</p>
          ) : null}
          <p>Tới đây mới hỏi tiếp: vì sao, và giảm thiểu thế nào.</p>
        </>
      ),
      code: 'triage.sh:1-11',
      log: log.warn(`nghẽn: ${c.culpritText}`),
    },
    (s) => {
      s.stage = 'verdict';
      s.verdict = true;
      s.cmd = null;
      s.panelTitle = 'Kết luận';
      s.panel = c.culpritText;
      s.panelTone = 'danger';
    },
  );

  r.step(
    {
      title: 'Giảm thiểu trước, sửa gốc sau',
      note: c.mitigate,
      code: 'triage.sh:13',
      log: log.ok(c.mitigateLog),
    },
    (s) => {
      s.stage = 'fix';
      s.p99 = c.p99After;
      s.panelTitle = 'Giảm thiểu';
      s.panel = c.mitigateLog;
      s.panelTone = 'ok';
      s.term = [{ text: `# ${c.mitigateLog}`, kind: 'ok' }];
    },
  );

  r.step(
    {
      title: c.root.title,
      note: c.root.note,
      code: `triage.sh:${c.root.line}`,
    },
    (s) => {
      s.stage = 'root';
      s.panelTitle = 'Đào sâu';
      s.panel = 'Đã biết tài nguyên nào. Giờ mới dùng công cụ chuyên sâu cho đúng tài nguyên đó.';
      s.panelTone = 'kernel';
      const line = Number(c.root.line);
      const src = SCRIPT.split('\n')[line - 1] ?? '';
      const cmdTxt = src.split('#')[0].trim();
      s.term = [
        ...(c.root.term[0].startsWith('$') ? [] : [{ text: `$ ${cmdTxt}`, kind: 'cmd' as const }]),
        ...c.root.term.map((t) => ({ text: t, kind: t.startsWith('$') ? ('cmd' as const) : ('out' as const) })),
      ];
    },
  );

  r.step(
    {
      title: 'Ba hiểu nhầm làm mất 30 phút',
      note: (
        <>
          <ul>
            <li>
              <b>"Load 14 mà CPU 13% là vô lý."</b> Load của Linux đếm cả tiến trình chờ đĩa (D). Load cao + CPU rảnh ⇒ nhìn đĩa, swap, NFS.
            </li>
            <li>
              <b>"free chỉ còn 800 MB, sắp hết RAM."</b> buff/cache được trả lại khi cần. Nhìn <code>available</code> và <code>si/so</code>.
            </li>
            <li>
              <b>"CPU trung bình 13% là còn dư."</b> Trung bình che mất một core 100% (đơn luồng) và steal. Luôn xem <code>mpstat -P ALL</code>.
            </li>
          </ul>
        </>
      ),
      code: 'triage.sh:2-8',
    },
    (s) => {
      s.stage = 'pitfall';
      s.panelTitle = 'Đừng nhầm';
      s.panel = 'load ≠ CPU · free ≠ available · trung bình ≠ từng core · %util của NVMe ≠ bão hoà';
      s.panelTone = 'kernel';
    },
  );

  r.step(
    {
      title: 'Lần sau phát hiện sớm hơn',
      note: (
        <>
          <p>
            Mỗi ô USE vừa đọc tay nên có một metric và một cảnh báo: <code>node_load1</code> / số core, <code>node_pressure_cpu_waiting_seconds</code>{' '}
            (PSI), <code>node_vmstat_pswpin</code>, <code>node_disk_io_time_weighted_seconds</code>, <code>node_cpu_seconds_total{'{mode="steal"}'}</code>,
            retransmit. node_exporter có sẵn hết. Xem <a href="#/lesson/prometheus-grafana">Prometheus & Grafana</a>.
          </p>
          <p className="muted">
            PSI (<code>/proc/pressure/cpu|memory|io</code>, kernel 4.20+) trả lời thẳng câu hỏi Saturation: bao nhiêu % thời gian có task phải chờ.
          </p>
        </>
      ),
      code: 'triage.sh:13-17',
    },
    (s) => {
      s.stage = 'prevent';
      s.panelTitle = 'Đưa vào dashboard';
      s.panel = 'Mỗi ô U/S/E là một panel Grafana và một cảnh báo. PSI cho S trực tiếp.';
      s.panelTone = 'ok';
      s.term = [
        { text: '$ cat /proc/pressure/cpu /proc/pressure/memory /proc/pressure/io', kind: 'cmd' },
        { text: `some avg10=${key === 'cpu' || key === 'steal' ? '61.20' : key === 'single' ? '0.40' : '3.10'} avg60=... total=...`, kind: 'out' },
        { text: `some avg10=${key === 'swap' ? '48.90' : '0.00'} avg60=... total=...`, kind: 'out' },
        { text: `some avg10=${key === 'disk' ? '72.40' : key === 'swap' ? '31.70' : '0.10'} avg60=... total=...`, kind: 'out' },
      ];
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Trình tự: cảnh báo → SSH → 10 lệnh trong 60 giây → bảng USE → kết luận tài nguyên → giảm thiểu → đào sâu bằng công cụ chuyên dụng. Lệnh
            nhanh dùng để <b>khoanh vùng</b>, profiler dùng để <b>chỉ ra dòng code</b>.
          </p>
          <p>
            Đổi <b>Ca nghẽn</b> trong tab Thử nghiệm (CPU bão hoà, một core, swap, đĩa, steal) và để ý: cùng 10 lệnh, nhưng ô đỏ đầu tiên xuất hiện ở
            lệnh khác nhau.
          </p>
        </>
      ),
      code: 'triage.sh:1-17',
      log: log.ok(`p99 ${c.p99} → ${c.p99After}`),
    },
    (s) => {
      s.stage = 'done';
    },
  );

  return r.frames;
}

const SCRIPT = `# 60 giây đầu tiên trên một server Linux đang chậm
uptime                     # load 1/5/15 phút, so với nproc
dmesg -T | tail -20        # OOM killer, lỗi đĩa, hung task, drop
vmstat 1 5                 # r, b, si/so, us sy id wa st
mpstat -P ALL 1 3          # từng core: 1 core 100% = nghẽn đơn luồng
pidstat 1 3                # tiến trình nào ăn CPU
iostat -xz 1 3             # theo ổ: %util, r_await/w_await, aqu-sz
free -m                    # nhìn available, không nhìn free
sar -n DEV 1 3             # băng thông theo card mạng
sar -n TCP,ETCP 1 3        # kết nối mới/giây, retransmit
top                        # toàn cảnh; phím 1: từng core, M: theo RAM

# Đào sâu khi đã biết tài nguyên nào nghẽn
perf top -p "$(pgrep -f bin/api)"   # CPU: hàm nào nóng
pidstat -d 1                         # Đĩa: ai đọc/ghi nhiều
pidstat -r 1                         # Bộ nhớ: RSS, major fault
ss -tin state established | head    # Mạng: rtt, retrans từng kết nối
`;

/* ---------------- Hiển thị ---------------- */

const RES: Res[] = ['cpu', 'mem', 'disk', 'net'];
const RES_LABEL: Record<Res, string> = { cpu: 'CPU', mem: 'Bộ nhớ', disk: 'Đĩa', net: 'Mạng' };
const RES_SUB: Record<Res, string> = { cpu: '8 vCPU', mem: '16 GB · swap 4 GB', disk: 'nvme0n1, nvme1n1', net: 'eth0 · 10 Gbit' };
const TERM_COLOR = { cmd: 'var(--c-app)', out: 'var(--text)', bad: 'var(--c-danger)', ok: 'var(--c-ok)' };

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const c = CASES[String(inputs.case ?? 'cpu')] ?? CASES.cpu;
  const p99Bad = s.p99 === c.p99;
  return (
    <Stage label="Chẩn đoán server chậm theo USE">
      <Label x={20} y={28} size={17} weight={700}>
        api-07 · 8 vCPU · 16 GB · ca: {c.label}
      </Label>
      <Label x={940} y={28} size={17} weight={700} anchor="end" tone={p99Bad ? 'danger' : 'ok'} mono>
        p99 {s.p99}
      </Label>

      <Html x={20} y={40} w={920} h={34}>
        <div style={{ display: 'flex', gap: 5, alignItems: 'center', height: '100%' }}>
          {CMDS.map((k, i) => {
            const now = s.cmd === k;
            const done = s.done.includes(k);
            return (
              <span
                key={k}
                className={`tone-${now ? 'app' : done ? 'ok' : 'muted'}`}
                style={{
                  flex: 1,
                  textAlign: 'center',
                  fontFamily: 'var(--mono)',
                  fontSize: 11.5,
                  padding: '3px 0',
                  borderRadius: 8,
                  border: `1.5px ${done || now ? 'solid' : 'dashed'} var(--tone)`,
                  background: now ? 'var(--tone-bg)' : 'transparent',
                  fontWeight: now ? 700 : 400,
                  whiteSpace: 'nowrap',
                }}
              >
                {i + 1}. {CMD_LABEL[k]}
              </span>
            );
          })}
        </div>
      </Html>

      <Html x={20} y={82} w={624} h={290}>
        <div
          style={{
            height: '100%',
            border: '1.5px solid var(--line-2)',
            borderRadius: 10,
            background: 'var(--panel-2)',
            padding: '6px 8px',
            fontFamily: 'var(--mono)',
            fontSize: 10.5,
            lineHeight: 1.5,
          }}
        >
          <div style={{ fontFamily: 'var(--hand)', fontSize: 13.5, color: 'var(--muted)' }}>terminal · oncall@api-07</div>
          {s.term.map((l, i) => (
            <div key={i} style={{ color: TERM_COLOR[l.kind], whiteSpace: 'pre', fontWeight: l.kind === 'bad' ? 700 : 400 }}>
              {l.text}
            </div>
          ))}
        </div>
      </Html>

      <Html x={656} y={82} w={284} h={290}>
        <div className={`minitable tone-${s.panelTone}`} style={{ height: '100%' }}>
          <div className="minitable-title">{s.panelTitle}</div>
          <div style={{ padding: '8px 10px', fontSize: 15, lineHeight: 1.4 }}>{s.panel}</div>
        </div>
      </Html>

      {RES.map((res, i) => {
        const cells = c.use[res];
        const shown = cells.map((cell) => s.done.includes(cell.by));
        const anyBad = cells.some((cell, j) => shown[j] && cell.bad);
        const isCulprit = s.verdict && c.culprit === res;
        const x = 20 + i * 232;
        const tone: Tone = anyBad ? 'danger' : shown.every(Boolean) ? 'ok' : 'muted';
        return (
          <Box key={res} x={x} y={384} w={220} h={146} title={RES_LABEL[res]} sub={RES_SUB[res]} tone={tone} active={isCulprit} dim={s.verdict && !isCulprit}>
            {cells.map((cell, j) => (
              <text
                key={j}
                x={14}
                y={66 + j * 24}
                className="label mono"
                fontSize={12.5}
                style={{ fill: shown[j] ? (cell.bad ? 'var(--c-danger)' : 'var(--text)') : 'var(--muted)', fontWeight: shown[j] && cell.bad ? 700 : 400 }}
              >
                {shown[j] ? cell.text : `${'USE'[j]} ?`}
              </text>
            ))}
            {isCulprit && (
              <text x={206} y={136} textAnchor="end" className="label" fontSize={13} style={{ fill: 'var(--c-danger)', fontWeight: 700 }}>
                nút cổ chai
              </text>
            )}
          </Box>
        );
      })}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần một quy trình cố định?</h2>
      <p>
        Khi cảnh báo kêu, áp lực làm người ta đoán: "chắc DB chậm", "restart thử xem". Đoán sai tốn 30 phút, restart xoá mất bằng chứng. Một danh
        sách lệnh cố định, chạy theo thứ tự, cho bạn bức tranh đủ bốn tài nguyên trong khoảng một phút, kể cả khi bạn chưa từng thấy server đó.
      </p>

      <h2>Phương pháp USE</h2>
      <p>
        Với mỗi tài nguyên (CPU, bộ nhớ, đĩa, mạng; nâng cao thêm: file descriptor, thread pool, connection pool), kiểm tra:
      </p>
      <table>
        <thead>
          <tr>
            <th>Tài nguyên</th>
            <th>Utilization</th>
            <th>Saturation</th>
            <th>Errors</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>CPU</td>
            <td>vmstat us+sy, mpstat từng core</td>
            <td>vmstat r &gt; số core, load, PSI cpu, %steal</td>
            <td>hiếm (perf, mce trong dmesg)</td>
          </tr>
          <tr>
            <td>Bộ nhớ</td>
            <td>free: used / available</td>
            <td>vmstat si/so, kswapd ăn CPU, PSI memory</td>
            <td>dmesg: OOM killer</td>
          </tr>
          <tr>
            <td>Đĩa</td>
            <td>iostat %util</td>
            <td>iostat aqu-sz, await; vmstat b, wa</td>
            <td>dmesg: I/O error, hung_task</td>
          </tr>
          <tr>
            <td>Mạng</td>
            <td>sar -n DEV so với băng thông card</td>
            <td>ss: Recv-Q/Send-Q, backlog đầy</td>
            <td>sar -n ETCP retrans, ip -s link drops</td>
          </tr>
        </tbody>
      </table>

      <h2>Năm ca trong bài, nhận ra bằng dấu hiệu nào</h2>
      <table>
        <thead>
          <tr>
            <th>Ca</th>
            <th>Dấu hiệu quyết định</th>
            <th>Giảm thiểu</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>CPU bão hoà</td>
            <td>r ≫ số core, us cao đều mọi core</td>
            <td>rollback thay đổi tốn CPU, scale out</td>
          </tr>
          <tr>
            <td>Một core 100%</td>
            <td>CPU trung bình thấp, mpstat một core 100%</td>
            <td>nhiều tiến trình/worker, đưa việc nặng khỏi event loop</td>
          </tr>
          <tr>
            <td>Swap</td>
            <td>si/so &gt; 0, available rất thấp, kswapd, OOM trong dmesg</td>
            <td>restart cuốn chiếu, đặt giới hạn bộ nhớ, sửa rò rỉ</td>
          </tr>
          <tr>
            <td>Đĩa nghẽn</td>
            <td>load cao + CPU rảnh, wa cao, b cao, await hàng trăm ms</td>
            <td>ionice / dừng job, tách ổ, tăng throughput</td>
          </tr>
          <tr>
            <td>Steal</td>
            <td>%st cao, máy cùng nhóm không bị</td>
            <td>stop/start sang host khác, đổi loại instance</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp / hiểu nhầm</h2>
      <ul>
        <li>
          <b>Đọc dòng đầu của vmstat/iostat.</b> Đó là trung bình từ lúc boot. Luôn chạy với khoảng thời gian (<code>vmstat 1</code>) và đọc từ dòng
          thứ hai.
        </li>
        <li>
          <b>Coi iowait là CPU bận.</b> iowait là CPU <i>rảnh</i> trong khi có I/O đang chờ. Thêm CPU không giúp gì.
        </li>
        <li>
          <b>Coi buff/cache là RAM bị chiếm.</b> Đó là page cache, trả lại ngay khi cần. Nhìn <code>available</code>.
        </li>
        <li>
          <b>%util 100% trên NVMe là hết sức.</b> Ổ xử lý song song nhiều lệnh; %util chỉ là "có ít nhất 1 I/O đang chạy". Nhìn await và aqu-sz.
        </li>
        <li>
          <b>Chỉ nhìn trong container.</b> Một số lệnh trong container đọc số của cả host. CPU throttle của cgroup nằm ở{' '}
          <code>/sys/fs/cgroup/cpu.stat</code> (<code>nr_throttled</code>), không hiện trong vmstat.
        </li>
        <li>
          <b>Restart trước, điều tra sau.</b> Có lúc phải restart để cứu người dùng, nhưng hãy chạy 10 lệnh (60 giây) và lưu output trước.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <ul>
        <li>
          Cột r và load chính là hàng đợi của bộ lập lịch: <a href="#/lesson/process-scheduling">Lập lịch CPU</a>.
        </li>
        <li>
          Swap, page cache, OOM: <a href="#/lesson/virtual-memory">Bộ nhớ ảo</a>, <a href="#/lesson/oom-incident">Sự cố OOM</a>.
        </li>
        <li>
          Khi đã biết CPU nóng, tìm hàm nóng: <a href="#/lesson/profiling">Profiling</a>. Vì sao p99 tăng trước p50:{' '}
          <a href="#/lesson/tail-latency">Tail latency</a>.
        </li>
        <li>
          Đưa từng ô USE lên dashboard: <a href="#/lesson/prometheus-grafana">Prometheus & Grafana</a>. Đĩa: <a href="#/lesson/file-system">Hệ
          thống file</a>.
        </li>
      </ul>
      <pre>
        <code>{SCRIPT}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'linux-perf-triage',
  section: 'infra',
  order: 760.7,
  level: 'Middle',
  title: 'Chẩn đoán server chậm trong 60 giây',
  short: 'USE: CPU, bộ nhớ, đĩa, mạng',
  summary:
    'Server chậm mà chưa biết vì sao: đi lần lượt uptime, vmstat, mpstat, iostat, free, sar, ss theo phương pháp USE để tìm tài nguyên đang nghẽn.',
  code: [{ name: 'triage.sh', lang: 'shell', source: SCRIPT, caption: 'Checklist 60 giây + lệnh đào sâu' }],
  inputs: [
    {
      key: 'case',
      label: 'Ca nghẽn',
      type: 'select',
      options: [
        { value: 'cpu', label: 'CPU bão hoà' },
        { value: 'single', label: 'Một core 100% (đơn luồng)' },
        { value: 'swap', label: 'Hết RAM, swap' },
        { value: 'disk', label: 'Đĩa nghẽn' },
        { value: 'steal', label: 'Steal time (hàng xóm VM)' },
      ],
    },
  ],
  defaults: { case: 'cpu' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'danger', label: 'Số bất thường · nút cổ chai' },
    { tone: 'ok', label: 'Đã kiểm tra, bình thường' },
    { tone: 'app', label: 'Lệnh đang chạy' },
    { tone: 'muted', label: 'Chưa kiểm tra' },
  ],
};

export default lesson;
