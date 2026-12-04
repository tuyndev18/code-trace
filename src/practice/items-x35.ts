import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x35). */
export const ITEMS_X35: PracticeItem[] = [
  /* ================= dns-in-production ================= */
  {
    id: 'container.dnsprod-pool-old-ip',
    phase: 'container',
    lesson: 'dns-in-production',
    kind: 'debug',
    prompt:
      'Đổi bản ghi A của db.internal từ 10.0.1.20 sang 10.0.2.30 lúc 22:00, TTL 60s. Lúc 23:30, `dig db.internal` trên mọi node đều ra 10.0.2.30, nhưng `ss -tn dst 10.0.1.20` trên các pod Go vẫn đếm được 12 kết nối ESTABLISHED. Nguyên nhân là gì?',
    options: [
      {
        text: 'CoreDNS lờ TTL và cache bản ghi cũ hàng giờ',
        why: 'dig từ node đã ra IP mới, và CoreDNS cache tối đa 30s theo Corefile mặc định. Vấn đề không nằm ở phân giải.',
      },
      {
        text: 'Go runtime cache DNS trong process tới khi restart',
        why: 'Go không cache kết quả DNS trong process; mỗi lần dial là một lần phân giải. JVM mới có cache kiểu này.',
      },
      {
        text: 'Kết nối trong pool đã mở trước 22:00; socket không bao giờ phân giải lại, và database/sql mặc định không giới hạn tuổi kết nối',
        correct: true,
        why: 'DNS chỉ dùng lúc dial. ConnMaxLifetime mặc định 0 (vô hạn), nên kết nối cũ sống tới khi lỗi. Đặt SetConnMaxLifetime (vd 5 phút).',
      },
      {
        text: 'Resolver VPC giữ bản ghi theo TTL cũ 3600s',
        why: 'Resolver chỉ ảnh hưởng tới lần phân giải mới; dig đã cho thấy mọi tầng phân giải trả IP mới.',
      },
    ],
  },
  {
    id: 'container.dnsprod-ndots-queries',
    phase: 'container',
    lesson: 'dns-in-production',
    kind: 'predict',
    prompt:
      'Pod trong namespace shop có resolv.conf mặc định (search shop.svc.cluster.local svc.cluster.local cluster.local, options ndots:5), image Debian (glibc). App gọi getaddrinfo("api.partner.com") với AF_UNSPEC, không có cache. Có bao nhiêu gói truy vấn DNS rời pod trước khi có câu trả lời đúng?',
    options: [
      { text: '1', why: 'Chỉ đúng khi tên có ít nhất ndots dấu chấm hoặc có dấu chấm cuối. api.partner.com có 2 < 5.' },
      { text: '2', why: 'Đó là số gói khi hỏi thẳng tên tuyệt đối (A + AAAA), tức sau khi sửa ndots.' },
      {
        text: '8',
        correct: true,
        why: '3 search domain thử trước, rồi tên nguyên văn: 4 tên × (A + AAAA) = 8 gói, 6 trong đó NXDOMAIN. Node trên cloud thường thêm search domain thứ tư, thành 10.',
      },
      { text: '5', why: 'Quên rằng glibc hỏi cả A lẫn AAAA cho mỗi tên được thử.' },
    ],
  },
  {
    id: 'container.dnsprod-switch-time',
    phase: 'container',
    lesson: 'dns-in-production',
    kind: 'estimate',
    prompt:
      'Ước lượng thời gian xấu nhất (phút) từ lúc đổi bản ghi A tới khi 100% kết nối của một service Java chuyển sang IP mới. Giả định: TTL bản ghi 300s và không hạ trước, CoreDNS cache 30s, JVM networkaddress.cache.ttl 30s, HikariCP maxLifetime mặc định 30 phút, không restart.',
    answer: 36,
    unit: 'phút',
    tolerance: 1.5,
    solution:
      'Các tầng nối tiếp: resolver giữ tới 300s, CoreDNS thêm 30s, JVM thêm 30s → 360s = 6 phút để mọi lần phân giải mới trả IP mới. Kết nối mở ngay trước mốc đó còn sống thêm tới maxLifetime 30 phút. Tổng ≈ 6 + 30 = 36 phút. Hạ TTL xuống 60s từ hôm trước và maxLifetime 5 phút đưa con số về ≈ 2 + 5 = 7 phút.',
  },
  {
    id: 'container.dnsprod-cutover-order',
    phase: 'container',
    lesson: 'dns-in-production',
    kind: 'order',
    prompt: 'Chuyển Postgres sang máy mới bằng cách đổi DNS mà không mất đơn hàng. Xếp các bước theo đúng thứ tự.',
    steps: [
      'Hạ TTL bản ghi xuống 60s, chờ ít nhất một chu kỳ TTL cũ',
      'Đặt maxLifetime/ConnMaxLifetime của pool về vài phút và deploy',
      'Chuyển DB cũ sang read-only và chờ replication lag về 0',
      'Đổi bản ghi A sang IP của DB mới',
      'Theo dõi tới khi DB cũ không còn kết nối từ app (pg_stat_activity, ss)',
      'Tắt DB cũ',
    ],
    explain:
      'TTL thấp và tuổi kết nối giới hạn phải có hiệu lực trước giờ G, nếu không thời gian chuyển kéo dài theo TTL cũ và kết nối cũ. Read-only trước khi đổi DNS để không ai ghi vào DB sắp bỏ, và lag về 0 để DB mới đủ dữ liệu. Chỉ tắt máy cũ khi có bằng chứng không còn client, không theo giờ trên kế hoạch.',
  },
  {
    id: 'container.dnsprod-cache-layers',
    phase: 'container',
    lesson: 'dns-in-production',
    kind: 'multi',
    prompt: 'Sau khi đổi bản ghi DNS, chọn TẤT CẢ những thứ có thể khiến client tiếp tục gọi IP cũ lâu hơn TTL.',
    options: [
      { text: 'JVM bật SecurityManager và không đặt networkaddress.cache.ttl', correct: true, why: 'Khi đó JVM cache kết quả thành công mãi mãi.' },
      { text: 'HttpClient singleton trong .NET không đặt PooledConnectionLifetime', correct: true, why: 'Socket keep-alive tới IP cũ được dùng lại vô thời hạn.' },
      { text: 'Pool node-postgres để maxLifetimeSeconds mặc định', correct: true, why: 'Mặc định 0 = kết nối không bao giờ bị thu hồi vì tuổi.' },
      { text: 'Pod dùng ndots:5', why: 'ndots làm tăng số truy vấn, không làm kéo dài thời gian giữ IP cũ.' },
      { text: 'CoreDNS bật plugin cache 30', why: 'Cache chỉ tối đa min(TTL, 30s), không vượt quá TTL.' },
    ],
  },
  {
    id: 'container.dnsprod-flaky-5s',
    phase: 'container',
    lesson: 'dns-in-production',
    kind: 'debug',
    prompt:
      'Khoảng 0,3% request của các pod Debian chậm đúng 5,0 giây (một ít chậm 10 giây). Tracing cho thấy thời gian mất trong getaddrinfo. Đội đã tăng CoreDNS từ 2 lên 6 replica nhưng không đổi gì. `conntrack -S` trên node của pod gọi cho insert_failed tăng đều. Cách sửa tận gốc nào phù hợp nhất?',
    options: [
      {
        text: 'Tăng tiếp CoreDNS lên 12 replica và nâng CPU limit',
        why: 'Gói bị bỏ ở conntrack trên node của client, trước khi tới CoreDNS. Thêm replica không chạm vào chỗ hỏng.',
      },
      {
        text: 'Bật NodeLocal DNSCache để pod gửi DNS tới 169.254.20.10 không qua DNAT/conntrack',
        correct: true,
        why: 'Race xảy ra khi A và AAAA cùng bộ 5 qua DNAT. NodeLocal nghe link-local với NOTRACK, cache ngay trên node và hỏi CoreDNS bằng TCP.',
      },
      {
        text: 'Đặt HTTP client timeout xuống 1 giây',
        why: 'Chỉ biến request chậm thành request lỗi; DNS vẫn mất gói.',
      },
      {
        text: 'Đổi sang image Alpine vì musl không dùng glibc',
        why: 'musl gửi song song tới mọi nameserver và không hỗ trợ single-request-reopen; không giải quyết race conntrack.',
      },
    ],
  },
  {
    id: 'container.dnsprod-review-config',
    phase: 'container',
    lesson: 'dns-in-production',
    kind: 'review',
    prompt:
      'Review cấu hình trước đợt chuyển Postgres sang IP mới (pod gọi nhiều API bên ngoài). Đánh dấu các dòng làm việc chuyển IP chậm hoặc tốn truy vấn DNS.',
    lines: [
      '# route53: db.internal.shop.vn',
      'ttl: 3600                          # đổi bản ghi lúc 22:00 hôm nay',
      'records: ["10.0.1.20"]',
      '# application.yml (Spring Boot, HikariCP)',
      'spring.datasource.url: jdbc:postgresql://db.internal.shop.vn:5432/shop',
      'spring.datasource.hikari.maximum-pool-size: 20',
      'spring.datasource.hikari.max-lifetime: 0',
      'spring.datasource.hikari.connection-timeout: 2000',
      '# deployment.yaml',
      'dnsPolicy: ClusterFirst',
      'dnsConfig: { options: [ { name: ndots, value: "5" } ] }',
      'env: PARTNER_URL=https://api.partner.com/v1',
    ],
    bugs: [
      { line: 2, why: 'TTL 3600 mà đổi bản ghi ngay hôm nay: resolver có thể giữ IP cũ tới 1 giờ. Phải hạ TTL từ hôm trước.' },
      { line: 7, why: 'max-lifetime 0 nghĩa là kết nối không bao giờ bị thu hồi vì tuổi: kết nối cũ trỏ DB cũ sống tới khi lỗi.' },
      { line: 11, why: 'ndots:5 khiến api.partner.com bị thử với mọi search domain trước, nhiều truy vấn NXDOMAIN. Nên ndots:2 cho workload gọi tên ngoài.' },
    ],
    explain:
      'Hạ TTL xuống 60s trước ít nhất một chu kỳ TTL cũ, đặt max-lifetime vài phút (Hikari mặc định 30 phút, 0 là vô hạn), và chỉnh ndots:2 trong dnsConfig. Các dòng còn lại bình thường.',
  },
  {
    id: 'container.dnsprod-negative-cache',
    phase: 'container',
    lesson: 'dns-in-production',
    kind: 'multi',
    prompt:
      'Một job khởi động gọi payment-v2.shop.svc.cluster.local trước khi Service này được tạo, nhận NXDOMAIN. 10 giây sau Service được tạo, nhưng job vẫn báo "no such host" thêm gần 30 giây. Chọn TẤT CẢ phát biểu đúng.',
    options: [
      { text: 'CoreDNS đã cache câu trả lời NXDOMAIN (negative cache)', correct: true, why: 'Plugin cache nhớ cả denial, mặc định tới 30s.' },
      { text: 'Với zone bên ngoài, thời gian nhớ NXDOMAIN lấy theo TTL tối thiểu trong bản ghi SOA', correct: true, why: 'Theo RFC 2308, negative TTL lấy từ SOA.' },
      { text: 'Kubernetes chặn phân giải Service mới trong 30 giây đầu', why: 'Không có cơ chế như vậy; Service mới phân giải được ngay nếu không có cache.' },
      { text: 'Thêm retry có backoff ở job, hoặc tạo Service trước khi chạy job, tránh được lỗi', correct: true, why: 'Không hỏi trước khi bản ghi tồn tại thì không có gì để cache sai.' },
      { text: 'Hạ TTL của bản ghi A của Service về 5s sẽ sửa được', why: 'Bản ghi A chưa tồn tại lúc bị hỏi; thứ được cache là câu trả lời "không có".' },
    ],
  },

  /* ================= cloud-vpc ================= */
  {
    id: 'container.vpc-nacl-ephemeral',
    phase: 'container',
    lesson: 'cloud-vpc',
    kind: 'debug',
    prompt:
      'Sau khi đội bảo mật "siết" NACL của subnet app (chỉ cho inbound 8080 từ dải public, outbound 5432 và 443), ALB đánh dấu mọi target unhealthy dù `curl localhost:8080/healthz` trên instance trả 200 và Security Group không đổi. Nguyên nhân?',
    options: [
      { text: 'SG của app cần thêm luật egress cho phản hồi tới ALB', why: 'SG nhớ trạng thái: phản hồi của kết nối đã cho vào tự được cho ra.' },
      {
        text: 'NACL không nhớ trạng thái: phản hồi từ cổng 8080 tới cổng tạm của ALB (1024–65535) không có luật outbound nên bị bỏ',
        correct: true,
        why: 'Chiều về là gói độc lập với NACL. Thêm luật outbound (và inbound cho kết nối app mở ra) cho TCP 1024–65535.',
      },
      { text: 'Route table của subnet app thiếu route tới IGW', why: 'Subnet app là private; ALB và app nói chuyện qua route local.' },
      { text: 'ALB cần IP public của instance để health check', why: 'ALB health check qua IP riêng trong VPC.' },
    ],
  },
  {
    id: 'container.vpc-public-subnet',
    phase: 'container',
    lesson: 'cloud-vpc',
    kind: 'predict',
    prompt:
      'Một instance có Elastic IP nằm trong subnet có route table chỉ gồm 10.0.0.0/16 → local và 0.0.0.0/0 → nat-gateway. SG cho 22 từ 0.0.0.0/0. Bạn SSH tới Elastic IP từ laptop. Điều gì xảy ra?',
    options: [
      { text: 'Vào được, vì có IP public và SG mở 22', why: 'Subnet không có route tới IGW nên phản hồi không đi ra theo đường IGW; kết nối không thành.' },
      {
        text: 'Không vào được: subnet là private (không có route 0.0.0.0/0 → IGW), phản hồi bị đưa qua NAT và kết nối hỏng',
        correct: true,
        why: 'Public/private do route table quyết định. Gói trả lời đi theo 0.0.0.0/0 → NAT, mang IP nguồn khác nên client không nhận ra.',
      },
      { text: 'Vào được nhưng chậm vì đi qua NAT', why: 'NAT gateway không nhận kết nối từ ngoài vào; không có đường vào hợp lệ.' },
      { text: 'Connection refused ngay lập tức', why: 'Không ai gửi RST; kết nối treo tới timeout.' },
    ],
  },
  {
    id: 'container.vpc-nat-cost',
    phase: 'container',
    lesson: 'cloud-vpc',
    kind: 'estimate',
    prompt:
      'Các instance private đẩy 4 TB/tháng log và ảnh lên S3 qua NAT gateway (phí xử lý $0,045/GB). Thêm gateway endpoint cho S3 tiết kiệm khoảng bao nhiêu USD mỗi tháng (chỉ tính phí theo GB)?',
    answer: 180,
    unit: 'USD/tháng',
    tolerance: 1.5,
    solution: '4 TB ≈ 4.000 GB × $0,045 = $180/tháng. Gateway endpoint S3 không tính phí, traffic đi theo prefix list trong route table, không qua NAT. Phí giờ của NAT vẫn còn nếu còn traffic khác ra Internet.',
  },
  {
    id: 'container.vpc-outbound-order',
    phase: 'container',
    lesson: 'cloud-vpc',
    kind: 'order',
    prompt: 'api-1 (10.0.11.17, subnet private) gọi https://api.stripe.com. Xếp các bước gói SYN đi ra theo đúng thứ tự.',
    steps: [
      'Kernel api-1 chọn cổng tạm và gửi SYN tới IP của Stripe',
      'Route table private khớp 0.0.0.0/0 → NAT gateway',
      'NAT gateway đổi nguồn sang IP riêng của nó và ghi bảng NAT',
      'Route table public khớp 0.0.0.0/0 → Internet gateway',
      'Internet gateway đổi nguồn sang Elastic IP của NAT',
      'Stripe nhận SYN từ Elastic IP',
    ],
    explain:
      'Gói rời instance, route table của subnet private chọn NAT. NAT ở subnet public nên bước tiếp theo theo route table public tới IGW. IGW dịch IP riêng của NAT sang Elastic IP, nên Stripe chỉ thấy EIP: đó là IP đưa cho đối tác whitelist.',
  },
  {
    id: 'container.vpc-sg-vs-nacl',
    phase: 'container',
    lesson: 'cloud-vpc',
    kind: 'multi',
    prompt: 'Chọn TẤT CẢ phát biểu đúng về Security Group và Network ACL trên AWS.',
    options: [
      { text: 'SG nhớ trạng thái: phản hồi của kết nối được cho vào tự được cho ra', correct: true, why: 'Vì vậy SG của DB không cần luật egress để trả lời.' },
      { text: 'NACL xét luật theo số thứ tự, khớp luật đầu tiên thì dừng', correct: true, why: 'Luật * cuối cùng deny mọi thứ còn lại.' },
      { text: 'Nguồn của luật SG có thể là một SG khác', correct: true, why: 'Tham chiếu nhóm không lệch khi IP đổi.' },
      { text: 'SG có luật deny để chặn một IP cụ thể', why: 'SG chỉ có allow; muốn deny một dải phải dùng NACL hoặc WAF.' },
      { text: 'SG bỏ gói thì client nhận Connection refused', why: 'SG bỏ âm thầm, client thấy timeout.' },
    ],
  },
  {
    id: 'container.vpc-review-tf',
    phase: 'container',
    lesson: 'cloud-vpc',
    kind: 'review',
    prompt:
      'Review Terraform cho Postgres của production (app chạy ở subnet 10.0.11.0/24 và 10.0.12.0/24, mang sg-app). Đánh dấu các dòng có lỗi bảo mật hoặc thiết kế.',
    lines: [
      'resource "aws_db_instance" "pg" {',
      '  engine                 = "postgres"',
      '  instance_class         = "db.r6g.large"',
      '  multi_az               = true',
      '  publicly_accessible    = true',
      '  db_subnet_group_name   = aws_db_subnet_group.public.name',
      '  vpc_security_group_ids = [aws_security_group.db.id]',
      '}',
      'resource "aws_security_group" "db" {',
      '  ingress {',
      '    from_port   = 5432',
      '    to_port     = 5432',
      '    protocol    = "tcp"',
      '    cidr_blocks = ["0.0.0.0/0"]',
      '  }',
      '}',
    ],
    bugs: [
      { line: 5, why: 'DB có IP public: bị quét và dò mật khẩu từ Internet. Production để false, admin vào qua SSM/bastion.' },
      { line: 6, why: 'Subnet group dùng subnet public (có route ra IGW). DB phải ở subnet data private.' },
      { line: 14, why: 'Mở 5432 cho cả Internet. Nguồn nên là security_groups = [sg-app].' },
    ],
    explain:
      'publicly_accessible = false, subnet group gồm data-a/data-b private, luật SG 5432 từ sg-app. Khi đó DB không có đường vào từ Internet dù luật SG có sai.',
  },
  {
    id: 'container.vpc-noroute-s3',
    phase: 'container',
    lesson: 'cloud-vpc',
    kind: 'debug',
    prompt:
      'Từ 9:00, API ở subnet private gọi Stripe, SendGrid đều `i/o timeout`. Upload ảnh lên S3 vẫn chạy, kết nối DB và Redis bình thường, Flow Logs không có dòng REJECT nào. Kiểm tra gì đầu tiên?',
    options: [
      { text: 'SG egress của app', why: 'SG chặn thì Flow Logs thường có REJECT; và S3 cũng đi qua SG egress này.' },
      {
        text: 'Route table private: còn route 0.0.0.0/0 → NAT không',
        correct: true,
        why: 'S3 đi qua gateway endpoint (prefix list riêng) nên không cần route NAT. Không REJECT vì gói không tới được interface nào: thiếu route.',
      },
      { text: 'NACL subnet data', why: 'DB/Redis vẫn chạy, và Stripe không đi qua subnet data.' },
      { text: 'Chứng chỉ TLS của Stripe', why: 'Lỗi TLS cho thông báo x509, không phải timeout ở bước connect.' },
    ],
  },
  {
    id: 'container.vpc-nat-per-az',
    phase: 'container',
    lesson: 'cloud-vpc',
    kind: 'tradeoff',
    prompt:
      'VPC có app ở 2 AZ, hiện chỉ có một NAT gateway ở AZ a cho cả hai route table private. Yêu cầu: mất một AZ thì AZ còn lại vẫn gọi được API thanh toán bên ngoài. Chọn phương án.',
    options: [
      { text: 'Giữ một NAT, tăng kích thước instance của NAT', why: 'NAT gateway tự co giãn; vấn đề là nó nằm ở một AZ. Mất AZ a là AZ b mất Internet.' },
      {
        text: 'Mỗi AZ một NAT gateway, mỗi AZ một route table private trỏ NAT cùng AZ',
        correct: true,
        why: 'Hỏng một AZ không kéo theo AZ kia, và hết phí cross-AZ cho traffic ra. Lưu ý whitelist ở đối tác phải có Elastic IP của cả hai NAT.',
      },
      { text: 'Gán IP public cho instance app và bỏ NAT', why: 'Đưa app ra Internet trực tiếp, mở rộng bề mặt tấn công.' },
      { text: 'Dùng gateway endpoint thay NAT', why: 'Gateway endpoint chỉ cho S3/DynamoDB, không tới được API bên thứ ba.' },
    ],
  },

  /* ================= network-troubleshooting ================= */
  {
    id: 'net-transport.nettrouble-refused-vs-timeout',
    phase: 'net-transport',
    lesson: 'network-troubleshooting',
    kind: 'debug',
    prompt:
      '`nc -vz -w 3 10.0.12.40 8443` từ order-api báo "Connection refused" sau 4 ms. Trên server, `curl -k https://localhost:8443/healthz` trả 200. Nguyên nhân khả dĩ nhất?',
    options: [
      { text: 'Security Group chặn cổng 8443', why: 'SG bỏ gói âm thầm: client thấy timeout sau 3 giây, không phải refused sau 4 ms.' },
      {
        text: 'Tiến trình chỉ nghe 127.0.0.1:8443, nên SYN tới IP eth0 không có socket nhận và kernel trả RST',
        correct: true,
        why: '`ss -ltnp` sẽ thấy 127.0.0.1:8443. Sửa bind sang 0.0.0.0 (hoặc IP eth0).',
      },
      { text: 'Chứng chỉ TLS hết hạn', why: 'TLS chỉ diễn ra sau khi TCP bắt tay xong; nc -vz chưa tới bước đó.' },
      { text: 'DNS trả sai IP', why: 'Lệnh nc đã dùng thẳng IP.' },
    ],
  },
  {
    id: 'net-transport.nettrouble-error-layer',
    phase: 'net-transport',
    lesson: 'network-troubleshooting',
    kind: 'multi',
    prompt: 'Chọn TẤT CẢ các cặp "thông báo lỗi → tầng nghi vấn đầu tiên" đúng.',
    options: [
      { text: '"lookup payment.internal: no such host" → DNS', correct: true, why: 'Không phân giải được tên, chưa có gói TCP nào được gửi.' },
      { text: '"dial tcp 10.0.12.40:8443: i/o timeout" → firewall/route/máy không tồn tại', correct: true, why: 'Không ai trả lời SYN: gói bị bỏ dọc đường.' },
      { text: '"x509: certificate signed by unknown authority" → TLS (thiếu CA nội bộ hoặc CA trung gian)', correct: true, why: 'TCP đã thông, lỗi ở bước xác thực chứng chỉ.' },
      { text: '"connection refused" → Security Group', why: 'SG không trả RST. Refused nghĩa là gói tới máy nhưng không ai nghe cổng.' },
      { text: '"502 Bad Gateway" từ nginx → DNS phía client', why: 'Client đã nói chuyện được với nginx; 502 là nginx không gọi được upstream.' },
    ],
  },
  {
    id: 'net-transport.nettrouble-order',
    phase: 'net-transport',
    lesson: 'network-troubleshooting',
    kind: 'order',
    prompt: 'Order-api báo lỗi khi gọi https://payment.internal:8443. Xếp các lệnh chẩn đoán theo thứ tự đi từ dưới lên.',
    steps: [
      'ip route get 10.0.12.40',
      'getent hosts payment.internal',
      'nc -vz -w 3 10.0.12.40 8443',
      'openssl s_client -connect 10.0.12.40:8443 -servername payment.internal',
      'curl -v https://payment.internal:8443/healthz',
    ],
    explain:
      'Route trước (có đường đi không), rồi tên ra IP, rồi cổng TCP mở không, rồi TLS trên kết nối TCP đó, cuối cùng là HTTP. Mỗi tầng chỉ có nghĩa khi tầng dưới đã thông.',
  },
  {
    id: 'net-transport.nettrouble-tcpdump',
    phase: 'net-transport',
    lesson: 'network-troubleshooting',
    kind: 'predict',
    prompt:
      'Client báo timeout tới 10.0.12.40:8443. Bạn chạy `tcpdump -ni eth0 tcp port 8443` trên server và thấy SYN từ client tới đều đặn, nhưng server không gửi gì trả lại. `ss -ltn` cho thấy 0.0.0.0:8443 đang LISTEN. Kết luận hợp lý nhất?',
    options: [
      { text: 'Security Group của server chặn', why: 'SG chặn thì gói không tới được NIC, tcpdump sẽ không thấy SYN.' },
      {
        text: 'Firewall trên chính máy (iptables/nftables DROP ở INPUT) bỏ gói sau khi nó tới NIC',
        correct: true,
        why: 'tcpdump bắt gói trước netfilter. Thấy SYN mà không có SYN-ACK/RST là gói chết trong máy: kiểm `iptables -L INPUT -n -v`.',
      },
      { text: 'Không có tiến trình nghe cổng 8443', why: 'Không ai nghe thì kernel trả RST, tcpdump sẽ thấy RST.' },
      { text: 'DNS phía client sai', why: 'SYN đã tới đúng server.' },
    ],
  },
  {
    id: 'net-transport.nettrouble-review-runbook',
    phase: 'net-transport',
    lesson: 'network-troubleshooting',
    kind: 'review',
    prompt:
      'Một runbook chẩn đoán "order-api không gọi được payment" do đồng nghiệp viết. Đánh dấu các bước có thể dẫn tới kết luận sai.',
    lines: [
      '1. SSH vào laptop của on-call, chạy curl https://payment.internal:8443/healthz',
      '2. ping 10.0.12.40; nếu ping lỗi thì kết luận máy payment đã chết',
      '3. getent hosts payment.internal từ trong pod order-api',
      '4. nc -vz -w 3 10.0.12.40 8443 từ trong pod order-api',
      '5. Trên server: ss -ltnp để xem tiến trình nghe địa chỉ nào',
      '6. openssl s_client -connect 10.0.12.40:8443 (không cần -servername)',
      '7. curl -v từ pod order-api và đọc header server của response',
    ],
    bugs: [
      { line: 1, why: 'Laptop có DNS, route, firewall khác pod của app. Phải chạy từ nơi app chạy (kubectl exec).' },
      { line: 2, why: 'ICMP hay bị chặn; ping lỗi không có nghĩa máy chết, ping được cũng không có nghĩa cổng mở.' },
      { line: 6, why: 'Thiếu SNI, server nhiều chứng chỉ có thể đưa chứng chỉ mặc định: kết luận sai về tên/hạn chứng chỉ.' },
    ],
    explain: 'Chạy mọi lệnh từ pod của client, kiểm cổng bằng nc thay vì ping, và luôn truyền -servername cho openssl s_client.',
  },
  {
    id: 'net-transport.nettrouble-502-503-504',
    phase: 'net-transport',
    lesson: 'network-troubleshooting',
    kind: 'debug',
    prompt:
      'curl -v qua nginx nhận `HTTP/1.1 502 Bad Gateway`, header `server: nginx`, và error.log có `connect() failed (111: Connection refused) while connecting to upstream, upstream: "http://127.0.0.1:9000"`. Việc tiếp theo?',
    options: [
      { text: 'Kiểm chứng chỉ TLS của nginx', why: 'Client đã nhận được response HTTP từ nginx, TLS phía client ổn.' },
      { text: 'Tăng proxy_read_timeout', why: 'Timeout đọc gây 504; đây là refused khi kết nối.' },
      {
        text: 'Trên máy đó kiểm app có đang chạy và nghe 127.0.0.1:9000 không (systemctl status, ss -ltnp)',
        correct: true,
        why: '111 = ECONNREFUSED: nginx tới được 127.0.0.1 nhưng không ai nghe cổng 9000. App chết, crash loop, hoặc đổi cổng.',
      },
      { text: 'Mở Security Group cho cổng 9000', why: 'nginx và app cùng máy, qua loopback; SG không liên quan.' },
    ],
  },
  {
    id: 'net-transport.nettrouble-dns-vs-getent',
    phase: 'net-transport',
    lesson: 'network-troubleshooting',
    kind: 'predict',
    prompt:
      'Trong pod, `dig +short payment` trả rỗng, nhưng `getent hosts payment` ra 10.100.4.7 và app gọi http://payment:8080 chạy bình thường. Vì sao?',
    options: [
      { text: 'dig hỏng trong container', why: 'dig chạy đúng; nó chỉ hỏi đúng tên bạn đưa.' },
      {
        text: 'dig mặc định không dùng search domain trong resolv.conf, còn getaddrinfo (getent, app) thì có: payment thành payment.shop.svc.cluster.local',
        correct: true,
        why: 'Dùng `dig +search payment` hoặc hỏi FQDN để so sánh công bằng. Đó là lý do nên kiểm bằng cả getent.',
      },
      { text: 'getent đọc từ cache cũ của app', why: 'getent là process riêng, đi qua NSS (/etc/hosts, DNS), không có cache của app.' },
    ],
  },
];
