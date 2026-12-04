import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x37). */
export const ITEMS_X37: PracticeItem[] = [
  /* ================= systemd-service ================= */
  {
    id: 'docker.systemd-nohup-reboot',
    phase: 'docker',
    lesson: 'systemd-service',
    kind: 'predict',
    prompt:
      'API được chạy trên VM bằng `nohup ./bin/api --port 8080 > app.log 2>&1 &` rồi đóng SSH. 3 giờ sáng VM tự reboot để vá kernel. Sau khi boot xong, điều gì xảy ra với API?',
    options: [
      {
        text: 'API tự chạy lại vì nohup giữ tiến trình sống qua mọi sự kiện',
        why: 'nohup chỉ chặn SIGHUP khi đóng terminal. Reboot xoá mọi tiến trình; không có gì ghi nhớ lệnh đã gõ.',
      },
      {
        text: 'API không chạy cho tới khi có người SSH vào chạy lại lệnh',
        correct: true,
        why: 'Không có unit nào được enable cho API nên systemd không biết phải chạy nó lúc boot. Đây là lý do cần unit file + systemctl enable.',
      },
      {
        text: 'systemd tự tìm lại tiến trình mồ côi từ trước khi reboot và chạy lại',
        why: 'systemd nhận nuôi tiến trình mồ côi trong lúc máy chạy (PPID=1), nhưng không lưu chúng qua reboot.',
      },
      {
        text: 'API chạy lại nhưng bằng user root vì lúc boot không có user deploy',
        why: 'Không có cơ chế nào chạy lại lệnh nohup sau reboot, bằng user nào cũng vậy.',
      },
    ],
  },
  {
    id: 'docker.systemd-emfile-limits-conf',
    phase: 'docker',
    lesson: 'systemd-service',
    kind: 'debug',
    prompt:
      'Service chạy bằng systemd báo `accept4: too many open files` khi có ~1.000 kết nối. Bạn đã thêm `app soft nofile 65536` vào /etc/security/limits.conf, SSH vào chạy `ulimit -n` thấy 65536, restart service nhưng lỗi vẫn còn. Vì sao?',
    code: `$ grep "open files" /proc/$(systemctl show -p MainPID --value orders-api)/limits
Max open files            1024                 524288               files`,
    options: [
      {
        text: 'limits.conf chỉ áp dụng cho phiên đăng nhập qua PAM; service do systemd fork phải đặt LimitNOFILE= trong unit',
        correct: true,
        why: 'pam_limits đọc limits.conf khi đăng nhập (SSH, su). systemd không đi qua PAM khi start service, nên dùng LimitNOFILE= rồi daemon-reload + restart.',
      },
      {
        text: 'Phải reboot máy thì limits.conf mới có hiệu lực',
        why: 'Reboot cũng không giúp: service vẫn không đi qua PAM. /proc/PID/limits sẽ vẫn là 1024.',
      },
      {
        text: 'Kernel giới hạn cứng 1024 fd mỗi tiến trình, phải tăng fs.file-max',
        why: 'Hard limit trong output là 524288; fs.file-max là giới hạn toàn hệ thống, thường rất lớn. Vấn đề là soft limit của tiến trình.',
      },
      {
        text: 'App bị rò rỉ fd nên tăng giới hạn bao nhiêu cũng không đủ',
        why: 'Rò rỉ là khả năng cần kiểm tra, nhưng ở đây giới hạn thực tế vẫn 1024 cho thấy cấu hình chưa hề được áp dụng.',
      },
    ],
  },
  {
    id: 'docker.systemd-restart-tradeoff',
    phase: 'docker',
    lesson: 'systemd-service',
    kind: 'tradeoff',
    prompt:
      'Bạn viết unit cho một API chạy lâu dài. Muốn: crash thì tự dậy nhanh, nhưng nếu lỗi cấu hình làm app chết ngay khi khởi động thì không quay vòng vô hạn. Cấu hình nào phù hợp nhất?',
    options: [
      {
        text: 'Restart=always, không đặt RestartSec',
        why: 'Mặc định RestartSec=100ms: lỗi cấu hình sẽ restart dồn dập; always còn chạy lại cả khi app chủ động thoát 0.',
      },
      {
        text: 'Restart=no và để cảnh báo gọi người bật lại',
        why: 'Mỗi panic thành sự cố kéo dài tới khi có người phản ứng (thường hàng chục phút).',
      },
      {
        text: 'Restart=on-failure, RestartSec=2, StartLimitBurst=5 trong StartLimitIntervalSec=60',
        correct: true,
        why: 'Crash lẻ tẻ: dậy sau ~2 giây. Chết liên tục: quá 5 lần/60 giây thì vào failed (start-limit-hit), có tín hiệu rõ để cảnh báo.',
      },
      {
        text: 'Một cron mỗi phút chạy systemctl start orders-api',
        why: 'Chậm tới 60 giây, bỏ qua StartLimit, và che mất trạng thái failed mà lẽ ra phải gây cảnh báo.',
      },
    ],
  },
  {
    id: 'docker.systemd-unit-facts',
    phase: 'docker',
    lesson: 'systemd-service',
    kind: 'multi',
    prompt: 'Chọn TẤT CẢ phát biểu đúng về unit systemd cho một API.',
    options: [
      {
        text: 'Sửa file unit xong phải chạy systemctl daemon-reload thì systemd mới dùng nội dung mới',
        correct: true,
        why: 'systemd giữ cấu hình trong bộ nhớ; status sẽ cảnh báo "unit file changed on disk" nếu quên.',
      },
      {
        text: 'systemctl start chạy service ngay và cũng làm nó tự chạy ở lần boot sau',
        why: 'Chỉ enable (tạo symlink theo WantedBy) mới làm service chạy khi boot. enable --now làm cả hai.',
      },
      {
        text: 'Với Type=simple, ExecStart không được tự đẩy mình ra nền (không thêm &, không daemonize)',
        correct: true,
        why: 'Tiến trình systemd fork ra là tiến trình chính; nếu nó thoát ngay vì đã tự daemonize, systemd coi service đã chết.',
      },
      {
        text: 'After=network-online.target một mình đủ để kéo target đó vào lúc boot',
        why: 'After= chỉ quy định thứ tự. Cần thêm Wants=network-online.target để target đó thực sự được kích hoạt.',
      },
      {
        text: 'Khi stop, systemd gửi KillSignal (mặc định SIGTERM), chờ TimeoutStopSec rồi mới SIGKILL',
        correct: true,
        why: 'Đây là khoảng thời gian app dùng để graceful shutdown: thôi nhận kết nối, làm nốt request, đóng pool.',
      },
    ],
  },
  {
    id: 'docker.systemd-install-order',
    phase: 'docker',
    lesson: 'systemd-service',
    kind: 'order',
    prompt: 'Chuyển API từ "nohup … &" sang chạy bằng systemd trên một VM. Xếp các bước theo đúng thứ tự.',
    steps: [
      'Tạo user hệ thống app không có shell đăng nhập',
      'Ghi /etc/systemd/system/orders-api.service với User=app, Restart=on-failure, LimitNOFILE',
      'systemctl daemon-reload để systemd nạp unit mới',
      'Dừng tiến trình nohup cũ để giải phóng cổng 8080',
      'systemctl enable --now orders-api',
      'Kiểm chứng: systemctl status, /proc/PID/limits, kill -9 thử xem có tự dậy',
    ],
    explain:
      'Unit tham chiếu User=app nên user phải có trước. daemon-reload phải chạy sau khi ghi file. Tiến trình cũ phải dừng trước khi start bản mới, nếu không bản mới lỗi "address already in use" (và với Restart= sẽ quay vòng). Cuối cùng mới kiểm chứng trên tiến trình thật.',
  },
  {
    id: 'docker.systemd-review-unit',
    phase: 'docker',
    lesson: 'systemd-service',
    kind: 'review',
    prompt:
      'Review unit file cho API Go nhận ~2.000 kết nối đồng thời, deploy mỗi ngày (request dài nhất ~15 giây), DB ở máy khác. Đánh dấu các dòng có lỗi.',
    lines: [
      '[Unit]',
      'Description=Orders API',
      'After=network.target',
      '',
      '[Service]',
      'User=root',
      'WorkingDirectory=/opt/orders-api',
      'EnvironmentFile=/etc/orders-api/env',
      'ExecStart=/opt/orders-api/bin/api --port 8080',
      'Restart=on-failure',
      'RestartSec=2',
      'LimitNOFILE=65536',
      'TimeoutStopSec=5',
      '',
      '[Install]',
      'WantedBy=multi-user.target',
    ],
    bugs: [
      { line: 3, why: 'network.target không đảm bảo đã có IP/DNS; app kết nối DB ở máy khác lúc boot sẽ lỗi. Dùng After= và Wants=network-online.target.' },
      { line: 6, why: 'Chạy bằng root: lỗ hổng trong app thành quyền root trên máy. Dùng user hệ thống riêng (User=app).' },
      { line: 13, why: 'TimeoutStopSec=5 ngắn hơn request dài nhất 15 giây: mỗi lần deploy systemd SIGKILL giữa chừng. Đặt ~30 giây.' },
    ],
    explain:
      'Ba dòng sửa: After/Wants=network-online.target, User=app, TimeoutStopSec=30. Thêm NoNewPrivileges, ProtectSystem=strict và StartLimitBurst để hoàn chỉnh.',
  },
  {
    id: 'docker.systemd-crash-cost',
    phase: 'docker',
    lesson: 'systemd-service',
    kind: 'estimate',
    prompt:
      'API nhận 25 request/giây. Không có Restart=, một panic lúc 14:20 làm API nằm chết tới 14:58 thì có người phát hiện. Khoảng bao nhiêu request bị lỗi?',
    answer: 57_000,
    unit: 'request',
    solution: '38 phút × 60 giây × 25 request/giây = 57.000 request. Với Restart=on-failure, RestartSec=2 và ~1 giây khởi động: 3 × 25 ≈ 75 request.',
  },

  /* ================= linux-perf-triage ================= */
  {
    id: 'observability.triage-load-high-cpu-idle',
    phase: 'observability',
    lesson: 'linux-perf-triage',
    kind: 'debug',
    prompt:
      'Server 8 core: load average 14,2 nhưng dashboard CPU chỉ 13%. vmstat cho r=1, b=13, wa=38. Tài nguyên nào đáng nghi nhất?',
    options: [
      {
        text: 'CPU: load 14 > 8 core nghĩa là CPU quá tải, dashboard sai',
        why: 'Load trên Linux đếm cả tiến trình chờ I/O không ngắt được (D). r=1 cho thấy gần như không ai chờ CPU.',
      },
      {
        text: 'Mạng: kết nối chờ phản hồi làm load tăng',
        why: 'Chờ socket là sleep ngắt được (S), không tính vào load. wa và b chỉ về I/O khối (đĩa, NFS, swap).',
      },
      {
        text: 'Đĩa (hoặc swap): 13 tiến trình bị chặn chờ I/O, kiểm tra iostat -xz và si/so',
        correct: true,
        why: 'b cao + wa cao + CPU rảnh là chữ ký của nghẽn I/O. iostat cho biết ổ nào (await, aqu-sz), vmstat si/so cho biết có phải swap.',
      },
      {
        text: 'Steal time: hypervisor lấy CPU',
        why: 'Steal hiện ở cột st, không phải wa; và steal làm r tăng chứ không làm b tăng.',
      },
    ],
  },
  {
    id: 'observability.triage-single-core',
    phase: 'observability',
    lesson: 'linux-perf-triage',
    kind: 'predict',
    prompt:
      'API Node.js chạy một tiến trình trên máy 8 core. p99 tăng lên 2,6 s. vmstat: us 13, id 86, r 1–2. Chạy `mpstat -P ALL 1` bạn dự đoán thấy gì?',
    options: [
      {
        text: 'Mọi core khoảng 13% usr, đều nhau',
        why: 'Một tiến trình Node chạy JavaScript trên một luồng; nó không thể rải đều 13% lên 8 core.',
      },
      {
        text: 'Một core gần 100% usr, bảy core còn lại gần như rảnh',
        correct: true,
        why: '13% ≈ 1/8: đúng bằng một core chạy hết công suất. Event loop bão hoà dù CPU trung bình thấp.',
      },
      {
        text: 'Mọi core có %iowait cao',
        why: 'wa trong vmstat là 0; không có dấu hiệu I/O.',
      },
      {
        text: 'Mọi core có %steal khoảng 80%',
        why: 'vmstat sẽ cho st cao nếu vậy; ở đây st không được nhắc và id 86%.',
      },
    ],
  },
  {
    id: 'observability.triage-use-signals',
    phase: 'observability',
    lesson: 'linux-perf-triage',
    kind: 'multi',
    prompt: 'Chọn TẤT CẢ cách đọc số liệu ĐÚNG khi triage một server Linux.',
    options: [
      {
        text: 'free -m: nhìn cột available; buff/cache là page cache kernel trả lại khi app cần',
        correct: true,
        why: 'free thấp là bình thường trên máy chạy lâu. available và si/so mới nói lên thiếu RAM.',
      },
      {
        text: 'Dòng đầu tiên của vmstat 1 là số liệu của giây vừa qua',
        why: 'Dòng đầu là trung bình từ lúc boot. Đọc từ dòng thứ hai.',
      },
      {
        text: 'vmstat si/so khác 0 liên tục là dấu hiệu thiếu bộ nhớ (saturation của RAM)',
        correct: true,
        why: 'Kernel đang đẩy trang ra swap và đọc lại: mọi truy cập trang bị đổi ra thành I/O đĩa.',
      },
      {
        text: '%iowait cao nghĩa là CPU đang bận, thêm core sẽ giúp',
        why: 'iowait là CPU rảnh trong khi có I/O đang chờ. Thêm CPU không làm đĩa nhanh hơn.',
      },
      {
        text: '%steal cao nghĩa là hypervisor đưa core vật lý cho VM khác; app có ít CPU thật hơn nó tưởng',
        correct: true,
        why: 'So với máy cùng nhóm; giảm thiểu bằng stop/start sang host khác hoặc đổi loại instance.',
      },
      {
        text: 'Trên NVMe, %util 100% chắc chắn nghĩa là ổ đã hết khả năng phục vụ',
        why: 'NVMe xử lý song song nhiều lệnh; %util chỉ là "có ít nhất một I/O đang chạy". Nhìn await và aqu-sz.',
      },
    ],
  },
  {
    id: 'observability.triage-order',
    phase: 'observability',
    lesson: 'linux-perf-triage',
    kind: 'order',
    prompt: 'Cảnh báo p99 tăng trên api-07. Xếp các bước xử lý theo thứ tự hợp lý nhất.',
    steps: [
      'SSH vào, chạy uptime và dmesg | tail để xem tải và lỗi kernel',
      'vmstat 1 và mpstat -P ALL 1 để phân biệt CPU, swap, I/O, steal',
      'iostat -xz 1, free -m, sar -n DEV/TCP để lấp nốt bảng USE',
      'Kết luận tài nguyên nghẽn và lưu lại output',
      'Giảm thiểu (rollback, ionice, rút máy khỏi LB, scale out)',
      'Đào sâu bằng profiler hoặc pidstat -d / -r để tìm nguyên nhân gốc',
    ],
    explain:
      'Lệnh nhanh và rẻ trước (uptime, dmesg) để loại trừ nhanh; vmstat/mpstat khoanh vùng; các lệnh còn lại lấp bảng USE. Kết luận và lưu bằng chứng trước khi thao tác, giảm thiểu để người dùng hết bị ảnh hưởng, rồi mới dùng công cụ chuyên sâu.',
  },
  {
    id: 'observability.triage-review-notes',
    phase: 'observability',
    lesson: 'linux-perf-triage',
    kind: 'review',
    prompt:
      'Đây là ghi chú triage của một đồng nghiệp trên máy 8 vCPU, 16 GB. Số liệu đúng, nhưng có dòng KẾT LUẬN sai. Đánh dấu các dòng kết luận sai.',
    lines: [
      'uptime: load 9.8 7.1 3.4 → tải đang tăng dần',
      'dmesg: "Out of memory: Killed process 2211 (vector)" → đã có OOM kill',
      'vmstat (dòng 2+): si 2140, so 3620 → máy đang swap',
      'vmstat: wa 22% → CPU đang bận 22%, cần thêm core',
      'pidstat: kswapd0 38% CPU → kernel đang vất vả thu hồi trang',
      'iostat: nvme0n1 %util 92%, aqu-sz 18 → đĩa hỏng, cần thay ổ',
      'free -m: available 205 MB, swap used 3820 MB → thiếu RAM',
      'top: api RES 14.6g → api là tiến trình phình bộ nhớ',
    ],
    bugs: [
      { line: 4, why: 'iowait là CPU rảnh trong lúc chờ I/O, không phải CPU bận. Thêm core không giúp.' },
      { line: 6, why: 'nvme0n1 chứa swap: đĩa bận là hậu quả của swap. Chữa bộ nhớ thì đĩa hết bận; không có lỗi I/O nào trong dmesg.' },
    ],
    explain: 'Kết luận đúng: tài nguyên nghẽn là bộ nhớ (U: available 205 MB, S: si/so, E: OOM). Giảm thiểu bằng restart cuốn chiếu, đặt MemoryMax/GOMEMLIMIT, rồi tìm rò rỉ bằng heap profile.',
  },
  {
    id: 'observability.triage-steal-mitigate',
    phase: 'observability',
    lesson: 'linux-perf-triage',
    kind: 'tradeoff',
    prompt:
      'Chỉ api-07 chậm trong 6 máy cùng nhóm, cùng bản build, cùng traffic. mpstat: %steal ~44% mọi core. Cách giảm thiểu nhanh nhất?',
    options: [
      {
        text: 'Profiling app để tối ưu code tốn CPU',
        why: 'App dùng CPU giống hệt 5 máy kia. Vấn đề ở host bên dưới, tối ưu code không lấy lại CPU bị hypervisor lấy.',
      },
      {
        text: 'Rút api-07 khỏi LB rồi stop/start để cloud đặt VM lên host khác',
        correct: true,
        why: 'Stop/start (khác reboot) thường chuyển VM sang host vật lý khác. Nếu lặp lại, đổi loại instance không burstable hoặc dedicated.',
      },
      {
        text: 'Tăng số thread của app để bù CPU',
        why: 'Thêm thread chỉ làm hàng đợi dài hơn trên số CPU thật ít ỏi.',
      },
      {
        text: 'Reboot api-07 từ bên trong hệ điều hành',
        why: 'Reboot từ trong OS thường giữ VM trên cùng host, hàng xóm ồn vẫn còn đó.',
      },
    ],
  },
  {
    id: 'observability.triage-bcrypt-cpu',
    phase: 'observability',
    lesson: 'linux-perf-triage',
    kind: 'estimate',
    prompt:
      'Một instance dùng ~2 core cho băm mật khẩu ở bcrypt cost 10 lúc cao điểm. Bản mới nâng cost lên 13 (mỗi +1 cost gấp đôi công việc). Cùng traffic, phần băm mật khẩu cần khoảng bao nhiêu core?',
    answer: 16,
    unit: 'core',
    solution: 'Cost 10 → 13 là +3 bậc: 2³ = 8 lần. 2 core × 8 = 16 core, gấp đôi cả máy 8 vCPU: hàng đợi chạy (r) tăng vọt và p99 tăng. Phải rollback hoặc scale out trước khi nâng cost.',
  },

  {
    id: 'observability.triage-match-case',
    phase: 'observability',
    lesson: 'linux-perf-triage',
    kind: 'multi',
    prompt:
      'Máy 8 vCPU. vmstat (dòng 2+): r 1, b 13, si 0, so 0, us 9, sy 4, id 49, wa 38, st 0. Chọn TẤT CẢ bước tiếp theo hợp lý.',
    options: [
      {
        text: 'iostat -xz 1 để xem ổ nào có await và aqu-sz cao',
        correct: true,
        why: 'b cao + wa cao chỉ về I/O khối; iostat cho biết ổ nào và mức bão hoà.',
      },
      {
        text: 'pidstat -d 1 để biết tiến trình nào đang đọc/ghi nhiều',
        correct: true,
        why: 'Sau khi biết đĩa nghẽn, cần biết ai gây ra (vd job xuất báo cáo chạy chung ổ).',
      },
      {
        text: 'dmesg | tail để xem hung_task hoặc lỗi I/O',
        correct: true,
        why: 'Kernel báo task bị chặn > 120 s hoặc lỗi ổ; rẻ và có thể kết luận ngay.',
      },
      {
        text: 'perf top để tìm hàm nóng trong app',
        why: 'CPU usr 9%, r 1: không có gì nóng. perf top không giúp khi tiến trình đang ngủ chờ I/O.',
      },
      {
        text: 'Tăng số thread của app để xử lý song song nhiều hơn',
        why: 'Thêm thread thì thêm I/O xếp hàng trên cùng ổ đã bão hoà; p99 xấu hơn.',
      },
    ],
  },

  /* ================= incident-postmortem ================= */
  {
    id: 'observability.incident-good-action-items',
    phase: 'observability',
    lesson: 'incident-postmortem',
    kind: 'multi',
    prompt: 'Chọn TẤT CẢ hành động khắc phục được viết tốt cho postmortem sự cố timeout cổng thanh toán.',
    options: [
      {
        text: 'Đặt timeout tường minh 10 s cho client gọi gateway + test với độ trễ 3 s · Minh · 11/12 · P1',
        correct: true,
        why: 'Cụ thể, kiểm chứng được, có một chủ và hạn.',
      },
      {
        text: 'Tăng cường giám sát hệ thống thanh toán · team SRE',
        why: 'Mơ hồ, không biết khi nào xong, chủ là cả một team.',
      },
      {
        text: 'Pipeline chặn deploy payment-api lên 100% nếu chưa qua canary 10% trong 15 phút · Lan · 18/12 · P1',
        correct: true,
        why: 'Biến bước tuỳ chọn thành bắt buộc: lỗi không thể lặp lại bằng cùng con đường.',
      },
      {
        text: 'Nhắc Minh đọc kỹ changelog trước khi nâng thư viện',
        why: 'Dựa vào trí nhớ một người và mang tính đổ lỗi; không sửa hệ thống.',
      },
      {
        text: 'Cảnh báo tỉ lệ lỗi theo từng phương thức thanh toán, ngưỡng 5% trong 5 phút · Hà · 18/12 · P2',
        correct: true,
        why: 'Rút MTTD cho lỗi chỉ ở một nhóm người dùng, đo được và có chủ.',
      },
    ],
  },
  {
    id: 'observability.incident-mitigate-first',
    phase: 'observability',
    lesson: 'incident-postmortem',
    kind: 'tradeoff',
    prompt:
      '14:12, lỗi thanh toán 12% đã kéo dài 20 phút. payment-api vừa được deploy lúc 13:45; chưa ai biết vì sao bản mới gây lỗi. Migration DB của bản này tương thích ngược. IC nên quyết định gì?',
    options: [
      {
        text: 'Giữ nguyên, điều tra tới khi hiểu nguyên nhân rồi hotfix cho chắc',
        why: 'Thời gian debug không dự đoán được; người dùng chịu lỗi suốt quãng đó. Trong bài, cách này kéo ảnh hưởng từ 27 lên 88 phút.',
      },
      {
        text: 'Rollback về bản trước ngay, điều tra sau khi lỗi đã hết',
        correct: true,
        why: 'Rollback là thao tác đã biết, đảo lại được, mất vài phút. Migration tương thích ngược nên rollback an toàn.',
      },
      {
        text: 'Restart toàn bộ pod payment-api',
        why: 'Restart chạy lại cùng bản lỗi; mất bằng chứng mà không sửa gì.',
      },
      {
        text: 'Chờ cổng thanh toán xác nhận họ không có sự cố',
        why: 'Chờ bên ngoài là thời gian chết. Tương quan deploy 13:45 → lỗi 13:52 là manh mối mạnh hơn.',
      },
    ],
  },
  {
    id: 'observability.incident-sev-level',
    phase: 'observability',
    lesson: 'incident-postmortem',
    kind: 'debug',
    prompt:
      'Cảnh báo: 12% giao dịch thẻ quốc tế lỗi (chiếm 15% tổng giao dịch). Ví điện tử và thẻ nội địa bình thường. Theo bảng mức trong runbook, nên phân mức thế nào?',
    options: [
      {
        text: 'SEV3: tổng lỗi chỉ 1,8%, xử lý trong giờ hành chính',
        why: 'Ảnh hưởng tới tiền và có một nhóm người dùng bị chặn hoàn toàn nếu chỉ có thẻ quốc tế; không thể để tới mai.',
      },
      {
        text: 'SEV1 vì liên quan tiền, gọi toàn bộ lãnh đạo',
        why: 'SEV1 dành cho lỗi diện rộng. Ở đây có cách vòng (ví, thẻ nội địa) và chỉ một nhóm bị ảnh hưởng.',
      },
      {
        text: 'SEV2: một tính năng/nhóm người dùng lỗi, có cách vòng; vẫn có IC, cập nhật mỗi 30 phút',
        correct: true,
        why: 'Phân mức theo ảnh hưởng người dùng. Nếu lỗi lan sang phương thức khác thì nâng lên SEV1.',
      },
      {
        text: 'Chưa phân mức cho tới khi biết nguyên nhân gốc',
        why: 'Mức độ quyết định ai được gọi và nhịp cập nhật; phải có ngay, không phụ thuộc nguyên nhân.',
      },
    ],
  },
  {
    id: 'observability.incident-roles',
    phase: 'observability',
    lesson: 'incident-postmortem',
    kind: 'multi',
    prompt: 'Chọn TẤT CẢ thực hành đúng trong lúc xử lý một sự cố SEV1.',
    options: [
      {
        text: 'Incident Commander điều phối và ra quyết định, không tự nhảy vào debug',
        correct: true,
        why: 'IC giữ bức tranh tổng, giao việc, nhắc nhịp cập nhật. IC đi debug thì không ai trông những thứ đó.',
      },
      {
        text: 'Cập nhật trạng thái theo nhịp cố định kể cả khi chưa có gì mới',
        correct: true,
        why: 'Im lặng khiến CSKH và lãnh đạo tự đoán và gọi hỏi kỹ sư, làm chậm thêm.',
      },
      {
        text: 'Mọi người cùng có quyền rollback/đổi config để sửa nhanh hơn',
        why: 'Hai người cùng thao tác gây xung đột và không biết thay đổi nào có tác dụng. Một ops lead thao tác.',
      },
      {
        text: 'Có một người ghi dòng thời gian có giờ phút trong kênh sự cố',
        correct: true,
        why: 'Postmortem dựa vào dòng thời gian; trí nhớ sau vài ngày không đáng tin.',
      },
      {
        text: 'Thông báo công khai nguyên nhân dự đoán ngay khi có giả thuyết',
        why: 'Đoán sai công khai làm mất uy tín. Cập nhật nói ảnh hưởng, việc đang làm, giờ cập nhật kế tiếp.',
      },
    ],
  },
  {
    id: 'observability.incident-flow-order',
    phase: 'observability',
    lesson: 'incident-postmortem',
    kind: 'order',
    prompt: 'Xếp các bước xử lý sự cố theo đúng thứ tự.',
    steps: [
      'On-call ack cảnh báo và xác nhận lỗi là thật',
      'Phân mức độ theo ảnh hưởng người dùng',
      'Mở kênh sự cố, IC giao vai điều tra / truyền thông / ghi chép',
      'Giảm thiểu: rollback hoặc tắt feature flag',
      'Xác nhận phục hồi: lỗi dưới ngưỡng liên tục 10 phút rồi đóng sự cố',
      'Viết postmortem không đổ lỗi, tạo hành động có chủ và hạn',
    ],
    explain:
      'Xác nhận trước khi huy động người; mức độ quyết định ai được gọi; có vai rồi mới hành động có phối hợp; giảm thiểu trước nguyên nhân gốc; chỉ đóng khi phục hồi ổn định; postmortem sau khi đã hết áp lực.',
  },
  {
    id: 'observability.incident-review-postmortem',
    phase: 'observability',
    lesson: 'incident-postmortem',
    kind: 'review',
    prompt: 'Review bản nháp postmortem. Đánh dấu các dòng vi phạm nguyên tắc postmortem tốt (không đổ lỗi, đo được, có chủ và hạn).',
    lines: [
      '# Postmortem INC-1204: Thanh toán lỗi 12%',
      'Tác động: 13:52–14:19 (27 phút), ~1.800 giao dịch lỗi',
      '13:45 deploy v2.31 lên 100% · 14:02 cảnh báo · 14:19 lỗi về 0,4%',
      'Nguyên nhân gốc: Minh bất cẩn không kiểm tra timeout của thư viện mới',
      'Yếu tố góp phần: canary có thể bỏ qua; test dùng gateway giả trả lời 50 ms',
      'Chạy tốt: rollback 4 phút sau quyết định',
      'Hành động 1: Timeout tường minh 10 s + test độ trễ | Minh | 11/12',
      'Hành động 2: Mọi người cẩn thận hơn khi deploy | team backend | —',
      'Hành động 3: Canary 10% bắt buộc cho payment-api | Lan | 18/12',
    ],
    bugs: [
      { line: 4, why: 'Đổ lỗi cho cá nhân và dừng quá sớm. Nguyên nhân hệ thống: thư viện đổi timeout mặc định, code không đặt tường minh, test không có độ trễ thật.' },
      { line: 8, why: 'Không đo được, không có chủ sở hữu cụ thể, không hạn: không bao giờ đóng được. Thay bằng thay đổi hệ thống (canary bắt buộc, lint timeout).' },
    ],
    explain: 'Postmortem tốt nói về hệ thống và quy trình, mỗi hành động có một người, một hạn, một ticket, và ưu tiên hành động làm lỗi không thể xảy ra.',
  },
  {
    id: 'observability.incident-failed-tx',
    phase: 'observability',
    lesson: 'incident-postmortem',
    kind: 'estimate',
    prompt:
      'Giờ trưa có 600 giao dịch thanh toán/phút, 12% lỗi. Đội chọn debug trước và hotfix sau 88 phút thay vì rollback sau 27 phút. Đội làm thêm khoảng bao nhiêu giao dịch lỗi so với rollback?',
    answer: 4_400,
    unit: 'giao dịch',
    tolerance: 1.5,
    solution: '600 × 12% = 72 giao dịch lỗi/phút. Chênh 88 − 27 = 61 phút → 61 × 72 ≈ 4.400 giao dịch lỗi thêm.',
  },
  {
    id: 'observability.incident-mttd',
    phase: 'observability',
    lesson: 'incident-postmortem',
    kind: 'predict',
    prompt:
      'Lỗi bắt đầu 13:52, vượt ngưỡng 5% lúc 13:54. Rule cảnh báo có `for: 5m` và Alertmanager group_wait 30s; cảnh báo tới on-call lúc 14:02, ack 14:04, rollback xong 14:19. MTTD của sự cố là bao nhiêu?',
    options: [
      { text: '2 phút (14:02 → 14:04)', why: 'Đó là MTTA: thời gian từ cảnh báo tới khi có người nhận.' },
      { text: '8 phút (13:54 → 14:02)', why: 'MTTD tính từ lúc người dùng bắt đầu bị ảnh hưởng, không phải từ lúc vượt ngưỡng.' },
      { text: '27 phút (13:52 → 14:19)', why: 'Đó là thời gian tới giảm thiểu (thời gian ảnh hưởng).' },
      { text: '10 phút (13:52 → 14:02)', correct: true, why: 'Phát hiện = từ lúc lỗi bắt đầu tới lúc hệ thống/ con người biết. Rút ngắn bằng cảnh báo burn rate nhiều cửa sổ.' },
    ],
  },
];
