import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x36). */
export const ITEMS_X36: PracticeItem[] = [
  /* ================= mtu-fragmentation ================= */
  {
    id: 'api-advanced.mtu-small-ok-large-hang',
    phase: 'api-advanced',
    lesson: 'mtu-fragmentation',
    kind: 'debug',
    prompt:
      'Sau khi chuyển service sang cluster Kubernetes mới (Calico VXLAN), /health và GET /orders?limit=1 trả về trong 5 ms, còn GET /orders?limit=100 (khoảng 20 KB) treo đúng 30 s rồi timeout. Gọi từ pod cùng node thì chạy. tcpdump phía server thấy cùng một seq length 1448 gửi lại nhiều lần. Nguyên nhân khả dĩ nhất?',
    options: [
      {
        text: 'Query limit=100 chậm, cần thêm index cho bảng orders',
        why: 'Query chậm không làm kernel gửi lại cùng một đoạn TCP, và cùng query gọi từ pod cùng node thì chạy nhanh.',
      },
      {
        text: 'MTU của pod là 1500 trong khi đường VXLAN chỉ chở được 1450, và ICMP "fragmentation needed" không về được server',
        correct: true,
        why: 'Gói 1500 + 50 byte VXLAN không vừa, DF=1 nên bị vứt; thiếu ICMP 3/4 thì server không biết giảm cỡ gói. Gói nhỏ (health, limit=1) vẫn qua, đúng triệu chứng black hole.',
      },
      {
        text: 'Congestion control đang ở slow start nên response lớn mất nhiều RTT',
        why: 'Slow start chỉ tốn vài RTT (mili giây trong cùng cluster), không treo 30 s và không gửi lại mãi cùng một seq.',
      },
      {
        text: 'Server hết file descriptor nên không ghi được response',
        why: 'Hết fd thì lỗi ở accept/open, có log EMFILE; tcpdump sẽ không thấy server đang gửi dữ liệu.',
      },
    ],
  },
  {
    id: 'api-advanced.mtu-ping-size',
    phase: 'api-advanced',
    lesson: 'mtu-fragmentation',
    kind: 'estimate',
    prompt:
      'Bạn nghi đường VPN WireGuard có Path MTU 1420. Để kiểm tra đúng mốc đó bằng ping trên Linux (IPv4, ping -M do -s N), N phải là bao nhiêu byte?',
    answer: 1392,
    unit: 'byte',
    tolerance: 1.02,
    solution:
      'Gói IP = dữ liệu ICMP + 8 byte header ICMP + 20 byte header IPv4. 1420 − 28 = 1392. ping -M do -s 1392 phải qua; -s 1393 thì không (nếu ICMP báo lỗi được phép đi qua sẽ thấy "Frag needed" hoặc "message too long").',
  },
  {
    id: 'api-advanced.mtu-pmtud-order',
    phase: 'api-advanced',
    lesson: 'mtu-fragmentation',
    kind: 'order',
    prompt: 'Path MTU Discovery hoạt động đúng (ICMP không bị chặn) khi server gửi response lớn qua đường hầm MTU 1450. Xếp các sự kiện theo thứ tự.',
    steps: [
      'Server gửi đoạn TCP trong gói IP 1500 byte, bật cờ DF',
      'Gateway đường hầm thấy gói lớn hơn 1450 và DF=1 nên vứt gói',
      'Gateway gửi ICMP type 3 code 4 kèm next-hop MTU 1450 về server',
      'Kernel server ghi PMTU 1450 cho đích đó vào route cache',
      'Server cắt lại theo MSS 1410 và gửi lại các đoạn bị vứt',
      'Client nhận đủ dữ liệu và ACK',
    ],
    explain:
      'DF khiến router không được phân mảnh, chỉ được vứt và báo lại. ICMP mang con số MTU giúp kernel nguồn cập nhật PMTU (nhớ khoảng 10 phút), rồi mới gửi lại với cỡ nhỏ hơn. Thiếu bước ICMP, chuỗi dừng ở bước 2 và server gửi lại gói 1500 mãi.',
  },
  {
    id: 'api-advanced.mtu-fixes',
    phase: 'api-advanced',
    lesson: 'mtu-fragmentation',
    kind: 'multi',
    prompt: 'Nhân viên làm việc từ xa qua VPN gặp lỗi "trang web nội bộ tải mãi không xong" với trang lớn, trang nhỏ thì được. Chọn TẤT CẢ cách sửa có tác dụng.',
    options: [
      {
        text: 'Bật MSS clamping trên VPN gateway (clamp-mss-to-pmtu hoặc adjust-mss 1360)',
        correct: true,
        why: 'Gateway viết lại MSS trong SYN, nên hai đầu gửi đoạn TCP vừa đường hầm mà không cần sửa từng laptop.',
      },
      {
        text: 'Cho phép ICMP type 3 code 4 (và ICMPv6 packet too big) đi qua firewall',
        correct: true,
        why: 'Khôi phục Path MTU Discovery: nguồn biết MTU thật và tự giảm cỡ gói, áp dụng cả cho giao thức không phải TCP.',
      },
      {
        text: 'Đặt MTU interface của tunnel đúng bằng MTU mạng dưới trừ overhead (vd 1420 cho WireGuard)',
        correct: true,
        why: 'Sửa tận gốc: kernel tự khai MSS đúng, gói UDP cũng không vượt cỡ.',
      },
      {
        text: 'Tăng timeout của web server và reverse proxy lên 300 s',
        why: 'Gói quá cỡ không bao giờ tới; chờ lâu hơn chỉ làm người dùng đợi lâu hơn.',
      },
      {
        text: 'Chặn hết ICMP ở firewall để tránh tấn công ping flood',
        why: 'Ngược lại: chặn ICMP chính là thứ tạo ra black hole. Muốn hạn chế ping thì chỉ chặn/giới hạn echo request.',
      },
    ],
  },
  {
    id: 'api-advanced.mtu-review-firewall',
    phase: 'api-advanced',
    lesson: 'mtu-fragmentation',
    kind: 'review',
    prompt:
      'Review cấu hình node trong cluster dùng overlay VXLAN trên mạng dưới MTU 1500 (iptables + Docker + CNI). Đánh dấu các dòng gây ra lỗi "response lớn treo".',
    lines: [
      '# /etc/docker/daemon.json',
      '{ "mtu": 1500, "log-driver": "json-file" }',
      '# CNI (Calico) ConfigMap',
      'veth_mtu: "1450"',
      '# iptables trên node',
      'iptables -A INPUT -p tcp -m state --state ESTABLISHED -j ACCEPT',
      'iptables -A INPUT -p tcp --dport 22 -j ACCEPT',
      'iptables -A INPUT -p icmp -j DROP',
      'iptables -P INPUT DROP',
      '# sysctl',
      'net.ipv4.tcp_mtu_probing = 0',
    ],
    bugs: [
      {
        line: 2,
        why: 'Container chạy qua bridge Docker mà đi qua overlay VXLAN sẽ gửi gói 1500, cộng 50 byte VXLAN là vượt. MTU của bridge phải khớp đường hầm (1450).',
      },
      {
        line: 8,
        why: 'ICMP fragmentation needed không khớp dòng 6 (chỉ TCP ESTABLISHED) nên rơi xuống đây và bị DROP: PMTUD chết, server không bao giờ biết phải giảm cỡ gói. Cần ACCEPT icmp-type fragmentation-needed (hoặc RELATED) trước dòng này.',
      },
    ],
    explain:
      'Đặt MTU của Docker bridge bằng MTU overlay (1450), cho phép icmp-type fragmentation-needed (và ICMPv6 packet-too-big) trước rule chặn ICMP. veth_mtu 1450 của Calico là đúng. tcp_mtu_probing = 0 là mặc định, không gây lỗi; bật lên 1 chỉ giảm thiệt hại.',
  },
  {
    id: 'api-advanced.mtu-df-fragment',
    phase: 'api-advanced',
    lesson: 'mtu-fragmentation',
    kind: 'tradeoff',
    prompt: 'Một bạn đề xuất: "Cho router phân mảnh gói (bỏ DF) thì gói lớn qua được đường hầm, khỏi lo MTU". Nhận xét nào đúng nhất?',
    options: [
      {
        text: 'Đúng, phân mảnh IP là cơ chế chuẩn và không tốn gì',
        why: 'Phân mảnh tốn CPU/bộ nhớ ở bên ráp, và mất một mảnh là mất cả gói.',
      },
      {
        text: 'Chạy được về lý thuyết nhưng kém: mất một mảnh là mất cả gói, bên nhận phải giữ mảnh để ráp, nhiều firewall/NAT vứt mảnh; IPv6 thì router không phân mảnh',
        correct: true,
        why: 'Đó là lý do TCP trên Linux bật DF và dựa vào PMTUD; phân mảnh chỉ còn hay gặp ở UDP (DNS lớn) và hay gây lỗi khó tìm.',
      },
      {
        text: 'Không thể, vì TCP không cho phép gói bị phân mảnh',
        why: 'Phân mảnh xảy ra ở tầng IP, TCP không biết; gói TCP không có DF vẫn bị phân mảnh bình thường.',
      },
    ],
  },

  /* ================= tcp-keepalive-timeouts ================= */
  {
    id: 'api-advanced.idle-reset-after-lunch',
    phase: 'api-advanced',
    lesson: 'tcp-keepalive-timeouts',
    kind: 'debug',
    prompt:
      'Service trên EC2 trong subnet private gọi PostgreSQL ở một cloud khác qua AWS NAT Gateway. Mỗi ngày lúc 13:00 có khoảng 10 request lỗi "read: connection reset by peer", sau đó tự hết. Pool có 10 kết nối, không cấu hình idle timeout. Nguyên nhân?',
    options: [
      {
        text: 'PostgreSQL restart lúc giờ nghỉ trưa nên đóng hết kết nối',
        why: 'DB không restart; và nếu restart thì DB gửi FIN/RST lúc đó, không phải lỗi đúng lúc request đầu tiên.',
      },
      {
        text: 'NAT Gateway xoá kết nối rảnh quá 350 s mà không báo; gói đầu tiên sau giờ nghỉ bị NAT trả RST, mỗi kết nối zombie trong pool gây một lỗi',
        correct: true,
        why: 'TCP không gửi gì khi rảnh, NAT quên mapping sau 350 s. Pool vẫn tưởng 10 kết nối tốt, nên đúng 10 request đầu nhận RST rồi pool thay kết nối mới.',
      },
      {
        text: 'Pool quá nhỏ, giờ cao điểm sau trưa nhiều request cùng lúc',
        why: 'Pool nhỏ thì request chờ hoặc timeout khi mượn, không phải "connection reset by peer".',
      },
      {
        text: 'TIME_WAIT làm cạn cổng nguồn trên máy app',
        why: 'Cạn cổng báo EADDRNOTAVAIL khi mở kết nối mới; ở đây kết nối cũ bị reset.',
      },
    ],
  },
  {
    id: 'api-advanced.idle-default-keepalive',
    phase: 'api-advanced',
    lesson: 'tcp-keepalive-timeouts',
    kind: 'estimate',
    prompt:
      'Một kết nối bật SO_KEEPALIVE nhưng dùng mặc định Linux (tcp_keepalive_time 7200 s, intvl 75 s, probes 9). Đầu bên kia bị mất điện đột ngột. Sau khoảng bao nhiêu phút kể từ gói cuối cùng thì kernel báo lỗi kết nối (nếu app không gửi gì)?',
    answer: 131,
    unit: 'phút',
    tolerance: 1.3,
    solution:
      'Chờ 7200 s rảnh rồi mới gửi probe đầu; sau đó 9 probe cách nhau 75 s không được trả lời: 7200 + 9 × 75 = 7875 s ≈ 131 phút. Quá dài so với idle timeout 350 s của NAT hay 240 s của Azure LB, nên phải đặt TCP_KEEPIDLE theo socket (vd 60 s).',
  },
  {
    id: 'api-advanced.idle-fixes',
    phase: 'api-advanced',
    lesson: 'tcp-keepalive-timeouts',
    kind: 'multi',
    prompt: 'Đường từ app tới DB đi qua firewall có idle timeout 240 s (vứt gói im lặng khi hết hạn). Chọn TẤT CẢ cấu hình giúp tránh lỗi sau khoảng rảnh dài.',
    options: [
      {
        text: 'Pool idle timeout 180 s, để pool tự đóng kết nối rảnh trước firewall',
        correct: true,
        why: 'Kết nối được đóng sạch (FIN đi qua khi firewall còn nhớ); request sau mở kết nối mới.',
      },
      {
        text: 'TCP keepalive với thời gian rảnh 60 s đặt trên socket của pool',
        correct: true,
        why: 'Probe mỗi 60 s làm firewall thấy có gói, không bao giờ chạm mốc 240 s.',
      },
      {
        text: 'Bật SO_KEEPALIVE nhưng giữ tcp_keepalive_time mặc định',
        why: 'Mặc định 7200 s, probe đầu tiên tới sau khi firewall đã quên từ lâu.',
      },
      {
        text: 'Đặt socket/statement timeout cho query (vd 10 s)',
        correct: true,
        why: 'Không ngăn kết nối chết, nhưng với firewall vứt im lặng, đây là thứ giúp request lỗi trong 10 s thay vì treo tới 15 phút (tcp_retries2).',
      },
      {
        text: 'Tăng max_connections của PostgreSQL',
        why: 'Không liên quan tới firewall quên kết nối; chỉ chứa thêm kết nối mồ côi.',
      },
    ],
  },
  {
    id: 'api-advanced.idle-order',
    phase: 'api-advanced',
    lesson: 'tcp-keepalive-timeouts',
    kind: 'order',
    prompt: 'Xếp các sự kiện dẫn tới lỗi "connection reset by peer" đầu tiên sau giờ nghỉ trưa (đi qua NAT Gateway trả RST).',
    steps: [
      'Query cuối trước giờ nghỉ đi qua NAT, NAT giữ mapping của kết nối',
      'Kết nối trả về pool, không có gói nào đi qua',
      'Hết 350 s rảnh, NAT xoá mapping mà không báo hai đầu',
      'Request đầu tiên mượn kết nối từ pool và ghi query vào socket',
      'NAT không tìm thấy mapping cho gói không phải SYN nên trả RST',
      'App nhận ECONNRESET, request trả 500',
    ],
    explain:
      'Lỗi cần đủ ba điều: kết nối rảnh lâu hơn idle timeout, không ai gửi gói giữ chỗ (keepalive), và pool không bỏ kết nối trước mốc đó. Write thành công ngay vì chỉ chép vào buffer; lỗi chỉ hiện khi RST quay về.',
  },
  {
    id: 'api-advanced.idle-review-node-alb',
    phase: 'api-advanced',
    lesson: 'tcp-keepalive-timeouts',
    kind: 'review',
    prompt:
      'Service Node.js đứng sau AWS ALB (idle timeout 60 s), gọi PostgreSQL qua NAT Gateway (350 s) và gọi một upstream HTTP sau ALB khác (60 s). Dashboard thấy 502 lẻ tẻ và ECONNRESET sau khoảng rảnh. Đánh dấu các dòng cấu hình sai.',
    lines: [
      'const server = http.createServer(app);',
      'server.keepAliveTimeout = 5_000;',
      'server.headersTimeout = 66_000;',
      'export const pool = new Pool({',
      '  max: 10,',
      '  idleTimeoutMillis: 0,',
      '  keepAlive: true,',
      '  keepAliveInitialDelayMillis: 60_000,',
      '});',
      'setGlobalDispatcher(new Agent({',
      '  keepAliveTimeout: 120_000,',
      '}));',
    ],
    bugs: [
      {
        line: 2,
        why: 'Server sau ALB phải giữ kết nối rảnh LÂU HƠN ALB (vd 65 s). 5 s (mặc định Node) khiến Node đóng đúng lúc ALB gửi request vào → 502.',
      },
      {
        line: 6,
        why: 'idleTimeoutMillis = 0 nghĩa là không bao giờ đóng kết nối rảnh. Có keepalive 60 s nên NAT không quên, nhưng nên đặt < 350 s để dọn kết nối thừa và không phụ thuộc hoàn toàn vào keepalive.',
      },
      {
        line: 11,
        why: 'Client gọi upstream sau ALB phải bỏ kết nối rảnh TRƯỚC ALB (< 60 s, vd 50 s). 120 s nghĩa là dùng lại kết nối ALB đã đóng → ECONNRESET.',
      },
    ],
    explain:
      'Quy tắc: ở mỗi chặng keep-alive, idle timeout của client < của server. Node sau ALB: keepAliveTimeout 65 s, headersTimeout 66 s. HTTP client gọi ALB: 50 s. Pool DB: idleTimeoutMillis khoảng 240 s và keepalive 60 s.',
  },
  {
    id: 'api-advanced.idle-validate-tradeoff',
    phase: 'api-advanced',
    lesson: 'tcp-keepalive-timeouts',
    kind: 'tradeoff',
    prompt:
      'Đường tới DB đi qua firewall vứt gói im lặng khi hết idle timeout. Đội đề xuất chỉ dựa vào "validate khi mượn" của HikariCP (isValid với validationTimeout 5 s) để loại kết nối chết. Đánh giá nào đúng nhất?',
    options: [
      {
        text: 'Đủ: validate luôn phát hiện kết nối chết ngay lập tức',
        why: 'Chỉ nhanh khi có RST. Với kiểu vứt im lặng, câu kiểm tra phải chờ tới validationTimeout.',
      },
      {
        text: 'Là lưới an toàn có ích, nhưng mỗi kết nối zombie vẫn làm request chờ thêm tới 5 s; nên kết hợp idle timeout/keepalive nhỏ hơn timeout của firewall',
        correct: true,
        why: 'Validate chặn lỗi lọt tới người dùng, nhưng chi phí là độ trễ. Sửa gốc là không để kết nối rảnh vượt mốc của thiết bị ở giữa.',
      },
      {
        text: 'Vô dụng, nên tắt validate để tiết kiệm một round-trip',
        why: 'Hikari chỉ validate kết nối rảnh > 500 ms, chi phí nhỏ; tắt đi thì mất lưới an toàn.',
      },
    ],
  },

  /* ================= proxy-headers ================= */
  {
    id: 'api.proxy-everyone-429',
    phase: 'api',
    lesson: 'proxy-headers',
    kind: 'debug',
    prompt:
      'API Express có rate limit 100 request/phút theo IP. Sau khi đặt sau nginx, mọi người dùng cùng nhận 429 vào giờ cao điểm, log ghi mọi request đến từ 10.0.1.5. Sửa thế nào?',
    options: [
      {
        text: 'Tăng giới hạn lên 10 000 request/phút',
        why: 'Vẫn là một xô chung cho cả hệ thống; mất luôn tác dụng chống brute force.',
      },
      {
        text: 'Đặt app.set("trust proxy", <dải IP của nginx hoặc số tầng>) để req.ip lấy từ X-Forwarded-For, đảm bảo nginx gửi header này',
        correct: true,
        why: '10.0.1.5 là IP nginx (remoteAddr). Cấu hình proxy tin cậy giúp Express đi từ phải sang trong XFF và ra IP client thật.',
      },
      {
        text: 'Đặt app.set("trust proxy", true)',
        why: 'Hết 429 nhưng req.ip thành phần tử trái nhất của XFF, do client tự viết được: kẻ tấn công lách rate limit dễ dàng.',
      },
      {
        text: 'Đọc header X-Forwarded-For và lấy phần tử đầu tiên',
        why: 'Giống trust proxy = true: phần tử đầu do client kiểm soát.',
      },
    ],
  },
  {
    id: 'api.proxy-xff-chain',
    phase: 'api',
    lesson: 'proxy-headers',
    kind: 'predict',
    prompt:
      'Kẻ tấn công ở 198.51.100.66 gửi request kèm "X-Forwarded-For: 1.2.3.4" tới ALB (10.0.0.10). ALB và nginx (10.0.1.5) đều nối thêm IP vào XFF. App nhận được header X-Forwarded-For nào, và remoteAddr là gì?',
    options: [
      {
        text: 'XFF "198.51.100.66, 10.0.0.10"; remoteAddr 10.0.1.5',
        why: 'Proxy chỉ nối thêm, không xoá phần client gửi (trừ khi cấu hình ghi đè). 1.2.3.4 vẫn còn ở đầu.',
      },
      {
        text: 'XFF "1.2.3.4, 198.51.100.66, 10.0.0.10"; remoteAddr 10.0.1.5',
        correct: true,
        why: 'ALB nối IP kết nối tới nó (198.51.100.66), nginx nối IP của ALB (10.0.0.10). Socket của app nối với nginx nên remoteAddr là 10.0.1.5.',
      },
      {
        text: 'XFF "1.2.3.4, 198.51.100.66, 10.0.0.10, 10.0.1.5"; remoteAddr 198.51.100.66',
        why: 'Không proxy nào thêm IP của chính nó; IP của nginx là remoteAddr của socket, không nằm trong XFF.',
      },
      {
        text: 'XFF "1.2.3.4"; remoteAddr 198.51.100.66',
        why: 'remoteAddr là IP của bên kết nối trực tiếp tới app, tức nginx.',
      },
    ],
  },
  {
    id: 'api.proxy-safe-practices',
    phase: 'api',
    lesson: 'proxy-headers',
    kind: 'multi',
    prompt: 'App đứng sau ALB và nginx trong VPC 10.0.0.0/16. Chọn TẤT CẢ cách làm an toàn để lấy IP và scheme của client.',
    options: [
      {
        text: 'Chỉ đọc X-Forwarded-* khi remoteAddr thuộc dải proxy tin cậy',
        correct: true,
        why: 'Request đến thẳng (không qua proxy) thì header là do client viết, phải bỏ qua.',
      },
      {
        text: 'Đi từ phải sang trái trong XFF, bỏ qua IP thuộc proxy tin cậy, lấy IP đầu tiên không tin',
        correct: true,
        why: 'Phần bên phải do proxy của bạn viết; dừng ở IP không tin là IP client mà proxy ngoài cùng đã thấy.',
      },
      {
        text: 'Chỉ cho phép cổng app nhận kết nối từ subnet của nginx',
        correct: true,
        why: 'Ngăn kẻ tấn công bỏ qua proxy và tự viết mọi header.',
      },
      {
        text: 'Ở nginx sau ALB, đặt proxy_set_header X-Forwarded-Proto $scheme',
        why: 'ALB → nginx là HTTP nên $scheme = http, ghi đè mất "https" của ALB; nên chuyển tiếp $http_x_forwarded_proto.',
      },
      {
        text: 'Tin header X-Real-IP vì nó chỉ chứa một IP',
        why: 'Một IP hay nhiều IP thì cũng là chữ client gửi được, trừ khi proxy tin cậy luôn ghi đè nó.',
      },
    ],
  },
  {
    id: 'api.proxy-review-aspnet',
    phase: 'api',
    lesson: 'proxy-headers',
    kind: 'review',
    prompt:
      'Review Program.cs của API ASP.NET Core đứng sau nginx ở máy khác (10.0.1.5), có rate limit theo IP và redirect HTTPS. Đánh dấu các dòng lỗi.',
    lines: [
      'builder.Services.Configure<ForwardedHeadersOptions>(o => {',
      '    o.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto;',
      '    o.KnownNetworks.Clear(); o.KnownProxies.Clear();',
      '});',
      'builder.Services.AddRateLimiter(o => o.AddPolicy("ip", ctx =>',
      '    RateLimitPartition.GetFixedWindowLimiter(ctx.Connection.RemoteIpAddress!.ToString(),',
      '        _ => new() { PermitLimit = 100, Window = TimeSpan.FromMinutes(1) })));',
      'var app = builder.Build();',
      'app.UseHttpsRedirection();',
      'app.UseRateLimiter();',
      'app.UseForwardedHeaders();',
      'app.MapPost("/login", Login).RequireRateLimiting("ip");',
    ],
    bugs: [
      {
        line: 3,
        why: 'Xoá danh sách proxy tin cậy nghĩa là tin header từ BẤT KỲ ai: client tự gửi X-Forwarded-For là đổi được IP. Phải thêm KnownProxies 10.0.1.5 (hoặc KnownNetworks dải VPC).',
      },
      {
        line: 11,
        why: 'UseForwardedHeaders phải chạy TRƯỚC HTTPS redirect và rate limiter. Đặt sau cùng thì hai middleware kia vẫn thấy http và IP của nginx: redirect lặp, mọi người chung một xô.',
      },
    ],
    explain:
      'Đúng: KnownProxies.Add(IPAddress.Parse("10.0.1.5")) (hoặc KnownNetworks), gọi app.UseForwardedHeaders() ngay sau Build(), rồi mới UseHttpsRedirection, UseRateLimiter. Cấu hình dòng 2 và cách lấy key ở dòng 6 là đúng khi middleware chạy đúng thứ tự.',
  },
  {
    id: 'api.proxy-l4-proxy-protocol',
    phase: 'api',
    lesson: 'proxy-headers',
    kind: 'tradeoff',
    prompt:
      'Bạn đặt nginx sau một Network Load Balancer (tầng 4) chuyển thẳng TLS tới nginx. nginx cần IP thật của client để ghi log và rate limit. Chọn cách phù hợp.',
    options: [
      {
        text: 'Cấu hình NLB thêm header X-Forwarded-For',
        why: 'LB tầng 4 không đọc/sửa HTTP, nhất là khi TLS còn mã hoá; nó không thêm header được.',
      },
      {
        text: 'Bật PROXY protocol trên NLB và "listen 443 ssl proxy_protocol" + set_real_ip_from dải của NLB ở nginx',
        correct: true,
        why: 'PROXY protocol gửi một dòng mở đầu chứa IP/cổng gốc trước dữ liệu TLS. Phải bật cả hai phía, và chỉ tin từ dải IP của LB.',
      },
      {
        text: 'Dùng $remote_addr của nginx, vì NLB không đổi IP nguồn',
        why: 'Tuỳ chế độ: nhiều LB tầng 4 (hoặc NLB đích là IP) có đổi IP nguồn. Không thể giả định; PROXY protocol là cách tường minh.',
      },
    ],
  },
  {
    id: 'api.proxy-request-order',
    phase: 'api',
    lesson: 'proxy-headers',
    kind: 'order',
    prompt: 'Request HTTPS từ người dùng 203.0.113.50 qua ALB và nginx tới app Express có trust proxy đúng. Xếp các bước theo thứ tự.',
    steps: [
      'Trình duyệt mở TLS tới ALB với IP nguồn 203.0.113.50',
      'ALB giải mã TLS, mở kết nối mới tới nginx và đặt X-Forwarded-For: 203.0.113.50, X-Forwarded-Proto: https',
      'nginx nối IP của ALB vào XFF và mở kết nối tới app',
      'App nhận socket có remoteAddr là IP nginx',
      'Express đi từ phải sang trong XFF, bỏ IP proxy tin cậy, đặt req.ip = 203.0.113.50',
      'Rate limiter tăng bộ đếm của key 203.0.113.50',
    ],
    explain:
      'Mỗi proxy kết thúc kết nối và mở kết nối mới, nên IP thật chỉ còn trong header do proxy thêm. App phải xử lý header (trust proxy) trước khi rate limiter dùng req.ip.',
  },
];
