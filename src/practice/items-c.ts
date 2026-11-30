import type { PracticeItem } from './types';

export const ITEMS_C: PracticeItem[] = [
  /* ================= container: Kubernetes & triển khai production ================= */
  {
    id: 'container.readiness-vs-liveness',
    phase: 'container',
    lesson: 'k8s-ingress-hpa',
    kind: 'open',
    prompt: 'Readiness probe và liveness probe khác nhau thế nào?',
    answer:
      'Readiness hỏi "pod có nên nhận traffic lúc này không": trượt thì pod bị gỡ khỏi endpoint của Service, nhưng container không bị restart. Liveness hỏi "process có bị treo không": trượt failureThreshold lần liên tiếp thì kubelet restart container. Vì vậy liveness chỉ nên kiểm tra chính process (ví dụ /livez trả 200 khi event loop còn chạy), không gọi DB hay service khác: nếu DB chậm mà liveness phụ thuộc DB, mọi pod bị restart cùng lúc và sự cố tệ hơn. Readiness có thể kiểm tra dependency thiết yếu, và được dùng lúc khởi động, lúc quá tải và lúc shutdown (trả 503 để được gỡ khỏi endpoint). App khởi động chậm thì thêm startupProbe để liveness không giết pod khi đang warm-up.',
    points: [
      'Readiness trượt: gỡ khỏi endpoint Service, không restart',
      'Liveness trượt liên tiếp: kubelet restart container',
      'Liveness không gọi DB/dependency, tránh restart hàng loạt',
      'Readiness dùng khi khởi động, quá tải, shutdown (trả 503)',
      'startupProbe cho app khởi động chậm',
    ],
  },
  {
    id: 'container.deploy-strategies',
    phase: 'container',
    lesson: 'k8s-deployment',
    kind: 'open',
    prompt: 'Rolling update, blue-green, canary: chọn cái nào khi nào?',
    answer:
      'Rolling update thay dần pod cũ bằng pod mới theo maxSurge và maxUnavailable, tốn ít tài nguyên nhất và là mặc định của Deployment, nhưng trong lúc deploy hai version cùng phục vụ và rollback cũng phải cuốn dần. Blue-green dựng đủ một bộ mới song song rồi chuyển toàn bộ traffic một lần: rollback tức thì bằng cách chuyển lại, đổi lại cần gấp đôi tài nguyên trong lúc deploy. Canary đẩy một phần nhỏ traffic (1%, 5%, 25%) sang bản mới, so sánh error rate và p99 với bản cũ rồi mới tăng dần, hợp với thay đổi rủi ro cao trên hệ nhiều người dùng, nhưng cần metric tốt và ingress hoặc service mesh chia traffic theo trọng số. Cả ba đều đòi schema DB tương thích với cả hai version (expand trước, contract sau). Mặc định chọn rolling; cần rollback tức thì thì blue-green; cần kiểm chứng trên traffic thật với thiệt hại nhỏ thì canary.',
    points: [
      'Rolling: thay dần theo maxSurge/maxUnavailable, ít tài nguyên nhất',
      'Blue-green: gấp đôi tài nguyên, chuyển và rollback tức thì',
      'Canary: phần trăm traffic nhỏ, so metric rồi tăng dần',
      'Hai version cùng chạy: schema DB phải tương thích cả hai',
    ],
  },
  {
    id: 'container.service-dns-ingress',
    phase: 'container',
    lesson: 'k8s-deployment',
    kind: 'open',
    prompt: 'Pod gọi service khác bằng tên DNS thế nào? Service và Ingress khác nhau ra sao?',
    answer:
      'Mỗi Service được CoreDNS cấp tên dạng api.shop.svc.cluster.local; pod cùng namespace chỉ cần gọi http://api, khác namespace gọi api.shop, nhờ search domain trong /etc/resolv.conf của pod. Tên đó trỏ tới ClusterIP, một IP ảo ổn định; kube-proxy dựng luật iptables hoặc IPVS trên mỗi node để DNAT ClusterIP tới IP của một pod Ready trong EndpointSlice, mà pod được chọn theo label selector chứ không theo tên. Service là cân bằng tải L4 (ClusterIP, NodePort, LoadBalancer), không đọc HTTP. Ingress là luật L7 cho traffic từ ngoài vào: một Ingress controller (nginx, Traefik) định tuyến theo host và path tới các Service, kết thúc TLS, nên nhiều service dùng chung một IP public.',
    points: [
      'CoreDNS trả ClusterIP cho tên service.namespace.svc.cluster.local',
      'kube-proxy DNAT ClusterIP tới pod Ready trong EndpointSlice',
      'Service là L4, chọn pod theo label selector',
      'Ingress là L7: định tuyến host/path, TLS, cần Ingress controller',
    ],
  },
  {
    id: 'container.zero-downtime-deploy',
    phase: 'container',
    lesson: 'graceful-shutdown',
    kind: 'open',
    prompt: 'Deploy bản mới mà không làm rớt request đang xử lý thế nào?',
    answer:
      'Khi pod bị xoá, Kubernetes đồng thời gỡ pod khỏi endpoint và gửi SIGTERM, nhưng kube-proxy, Ingress và load balancer cập nhật chậm vài giây nên vẫn có request mới tới pod cũ. Vì vậy thêm preStop sleep 5 tới 10 giây để chờ endpoint được gỡ khắp nơi; sau đó app bắt SIGTERM, cho readiness trả 503, đóng listener (ngừng nhận kết nối mới) nhưng để request đang chạy xong, rồi đóng consumer, pool DB và exit(0). terminationGracePeriodSeconds (mặc định 30 giây, tính cả preStop) phải lớn hơn preStop cộng request dài nhất, quá hạn kubelet gửi SIGKILL. Pod mới phải có readinessProbe để chỉ nhận traffic khi sẵn sàng, rolling với maxUnavailable: 0. App phải là PID 1 hoặc nhận được tín hiệu (CMD ["node", "server.js"], không chạy qua npm start vốn nuốt SIGTERM).',
    points: [
      'preStop sleep vài giây vì endpoint gỡ chậm hơn SIGTERM',
      'Bắt SIGTERM: ngừng nhận mới, chờ request đang chạy, đóng pool',
      'terminationGracePeriodSeconds lớn hơn preStop cộng request dài nhất',
      'Pod mới có readinessProbe, rolling với maxUnavailable: 0',
      'App nhận được SIGTERM (PID 1, không qua npm start)',
    ],
  },
  {
    id: 'container.oomkilled-heap-above-limit',
    phase: 'container',
    lesson: 'memory-leak',
    kind: 'predict',
    prompt:
      'Service Node.js có một leak nhỏ, bộ nhớ tăng đều theo số request. Cấu hình pod như dưới. Khi bộ nhớ tiến trình tăng tới khoảng 512 MiB, điều gì xảy ra?',
    code: `resources:
  requests: { memory: 256Mi, cpu: 250m }
  limits:   { memory: 512Mi, cpu: 500m }
env:
  - name: NODE_OPTIONS
    value: --max-old-space-size=1024`,
    options: [
      {
        text: 'V8 báo "JavaScript heap out of memory" kèm stack trace trong log rồi tiến trình thoát.',
        why: 'V8 chỉ báo lỗi này khi heap chạm 1024 MB, nhưng giới hạn container là 512 MiB nên kernel ra tay trước, V8 không kịp in gì.',
      },
      {
        text: 'Kubernetes evict pod rồi lên lịch lại sang node khác còn nhiều RAM hơn.',
        why: 'Vượt limit của chính container là OOM kill tại chỗ rồi restart trên cùng node. Eviction là chuyện khác: xảy ra khi cả node thiếu bộ nhớ.',
      },
      {
        text: 'Kernel OOM killer gửi SIGKILL trong cgroup, không có log cuối, pod hiện OOMKilled exit code 137 và RESTARTS tăng.',
        correct: true,
        why: 'Bộ nhớ cgroup chạm memory.max, kernel giết tiến trình bằng SIGKILL (128 + 9 = 137). Muốn có lỗi rõ ràng thì đặt heap khoảng 75% limit, ví dụ 384.',
      },
      {
        text: 'Container bị throttle, chạy chậm lại nhưng không chết, giống khi vượt limit CPU.',
        why: 'CPU là tài nguyên nén được nên bị throttle; bộ nhớ thì không nén được, vượt limit là bị giết.',
      },
    ],
  },
  {
    id: 'container.502-during-rollout',
    phase: 'container',
    lesson: 'graceful-shutdown',
    kind: 'debug',
    prompt:
      'Mỗi lần rolling update, khoảng 0,5% request trả 502 trong 1 tới 2 giây sau khi một pod cũ bắt đầu Terminating. Log như dưới. Sửa thế nào?',
    code: `14:02:10.000 pod api-6c8f9-x2 → Terminating
14:02:10.003 api-6c8f9-x2: SIGTERM received, server.close(), process.exit(0)
14:02:10.420 ingress-nginx: connect() to 10.244.1.5:8080 failed
             (111: Connection refused) → 502
14:02:11.900 ingress-nginx: upstream list updated (10.244.1.5 removed)`,
    options: [
      {
        text: 'Thêm preStop sleep khoảng 5 giây, và khi nhận SIGTERM thì ngừng nhận kết nối mới nhưng chờ request đang chạy xong rồi mới exit.',
        correct: true,
        why: 'Ingress gỡ IP cũ chậm gần 2 giây so với SIGTERM. Pod phải còn sống và phục vụ trong khoảng đó, nên cần preStop chờ và drain thay vì exit ngay.',
      },
      {
        text: 'Tăng initialDelaySeconds của readinessProbe để pod mới chỉ nhận traffic khi đã sẵn sàng.',
        why: 'Lỗi 502 nhắm vào IP của pod cũ (10.244.1.5) đã tắt, không phải pod mới chưa sẵn sàng.',
      },
      {
        text: 'Tăng terminationGracePeriodSeconds từ 30 lên 120 để pod cũ có thêm thời gian.',
        why: 'Grace period chỉ là hạn chót trước SIGKILL. App đang tự exit ở giây 0, nên cho thêm thời gian cũng không được dùng.',
      },
      {
        text: 'Tăng maxSurge lên 3 để có nhiều pod mới sẵn sàng trước khi pod cũ bị tắt.',
        why: 'Có bao nhiêu pod mới thì Ingress vẫn gửi request tới pod cũ trong lúc chưa cập nhật endpoint; vấn đề nằm ở cách pod cũ tắt.',
      },
    ],
  },
  {
    id: 'container.hpa-requests-not-limits',
    phase: 'container',
    lesson: 'k8s-ingress-hpa',
    kind: 'predict',
    prompt: 'HPA đang theo dõi Deployment dưới đây. Ở lần đánh giá tiếp theo, HPA đặt số replica là bao nhiêu?',
    code: `replicas hiện tại: 4
resources: requests.cpu 200m, limits.cpu 500m
HPA: target averageUtilization 70%, min 2, max 10
kubectl top pods: trung bình 210m mỗi pod`,
    options: [
      {
        text: 'Giảm còn 3, vì mỗi pod chỉ dùng 42% limit (210m / 500m).',
        why: 'Utilization của HPA tính theo requests, không theo limits. Ngộ nhận này làm cluster co lại đúng lúc đang quá tải.',
      },
      {
        text: 'Tăng lên 5, vì HPA chỉ thêm một pod mỗi lần đánh giá.',
        why: 'HPA tính thẳng số replica mong muốn theo tỉ lệ; chính sách scale-up mặc định cho phép tăng gấp đôi hoặc thêm 4 pod mỗi 15 giây.',
      },
      {
        text: 'Tăng thẳng lên 10 (max), vì utilization đã vượt target.',
        why: 'HPA không nhảy lên max khi vượt ngưỡng; nó tính số pod cần để kéo utilization về target.',
      },
      {
        text: 'Tăng lên 6.',
        correct: true,
        why: 'Utilization = 210m / 200m = 105%. desired = ceil(4 × 105 / 70) = ceil(6) = 6, nằm trong khoảng min 2, max 10.',
      },
    ],
  },
  {
    id: 'container.liveness-check-scope',
    phase: 'container',
    lesson: 'k8s-ingress-hpa',
    kind: 'tradeoff',
    prompt:
      'API có 6 pod, phụ thuộc Postgres và Redis. Bạn thiết kế endpoint cho livenessProbe (period 10s, failureThreshold 3). Endpoint này nên kiểm tra gì?',
    options: [
      {
        text: 'Chạy SELECT 1 tới Postgres và PING Redis; một trong hai lỗi thì trả 500.',
        why: 'DB chậm 30 giây là mọi pod trượt liveness và bị restart cùng lúc, trong khi restart không chữa được DB. Kiểm tra dependency thuộc về readiness.',
      },
      {
        text: 'Chỉ kiểm tra chính process: handler trả 200 nếu event loop còn phản hồi, không gọi dependency nào.',
        correct: true,
        why: 'Liveness chỉ nên trượt khi restart thực sự chữa được, tức là process bị treo. Lỗi dependency để readiness gỡ pod khỏi endpoint.',
      },
      {
        text: 'Gọi thử /health của các service phía sau để chắc toàn bộ chuỗi hoạt động.',
        why: 'Một service phía sau lỗi sẽ kéo theo restart dây chuyền ở mọi service gọi tới nó, biến sự cố cục bộ thành sự cố toàn hệ thống.',
      },
      {
        text: 'Không cần liveness; readiness đã đủ vì pod lỗi sẽ bị gỡ khỏi Service.',
        why: 'Pod bị treo (deadlock, event loop kẹt) mà chỉ có readiness thì bị gỡ khỏi Service mãi mãi và không ai restart, mất dần capacity.',
      },
    ],
  },

  /* ================= scale: Cache & mở rộng ngang ================= */
  {
    id: 'scale.cache-aside-delete-vs-update',
    phase: 'scale',
    lesson: 'cache-aside',
    kind: 'open',
    prompt: 'Cache-aside xoá cache hay cập nhật cache khi ghi? Vì sao?',
    answer:
      'Thường là ghi DB trước, commit xong thì xoá key cache (DEL), lần đọc sau miss sẽ nạp lại từ DB. Cập nhật cache khi ghi dễ sai thứ tự: hai request ghi A rồi B vào DB, nhưng lệnh SET cache tới Redis theo thứ tự B rồi A, cache giữ giá trị cũ A cho tới hết TTL hoặc mãi mãi nếu không có TTL. Xoá thì idempotent, giá trị luôn được lấy lại từ nguồn sự thật, và đường ghi không phải tính lại các key ghép từ nhiều bảng; cái giá là thêm một lần miss. Xoá phải đi sau commit: xoá trước thì request đọc chen vào sẽ nạp lại giá trị cũ. Vẫn còn một cửa sổ nhỏ (request đọc DB cũ rồi SET sau khi DEL), nên luôn đặt TTL làm lưới an toàn, có thể thêm delayed double delete.',
    points: [
      'Ghi DB trước, sau commit thì DEL key cache',
      'SET cache khi ghi có thể sai thứ tự giữa hai lần ghi đồng thời',
      'Xoá trước khi ghi DB thì request đọc nạp lại giá trị cũ',
      'Luôn có TTL làm lưới an toàn cho race còn sót',
    ],
  },
  {
    id: 'scale.cache-stampede',
    phase: 'scale',
    lesson: 'cache-aside',
    kind: 'open',
    prompt: 'Cache stampede là gì và chống thế nào?',
    answer:
      'Một key hot (ví dụ trang chủ 5.000 request/giây) hết hạn, mọi request cùng lúc miss và cùng chạy query nặng vào DB; DB quá tải nên query chậm hơn, cache càng lâu được nạp lại, có thể sập dây chuyền. Chống bằng cách chỉ cho một request nạp lại: singleflight trong process, hoặc khoá Redis SET lock NX PX 5000 cho cả cụm, các request khác chờ ngắn hoặc nhận bản cũ. Stale-while-revalidate: lưu kèm hạn mềm, quá hạn mềm vẫn trả dữ liệu cũ và làm mới ở nền. Làm mới sớm theo xác suất khi gần hết hạn, và thêm jitter vào TTL để nhiều key không hết hạn cùng một giây. Key cực hot có thể được job làm ấm chủ động, không để hết hạn.',
    points: [
      'Key hot hết hạn, hàng nghìn miss cùng query DB',
      'Singleflight hoặc khoá SET NX: chỉ một request nạp lại',
      'Stale-while-revalidate hoặc làm mới sớm trước khi hết hạn',
      'TTL có jitter để các key không hết hạn đồng loạt',
    ],
  },
  {
    id: 'scale.replica-read-after-write',
    phase: 'scale',
    lesson: 'replication',
    kind: 'open',
    prompt: 'Đọc từ replica ngay sau khi ghi vào primary có thể thấy gì? Xử lý ra sao?',
    answer:
      'Replication thường là async: primary commit rồi trả về ngay, replica nhận và replay WAL sau vài ms tới vài giây, lâu hơn khi tải nặng hoặc có query dài trên replica. Nên ngay sau khi ghi, đọc từ replica có thể thấy dữ liệu cũ: người dùng đổi tên xong tải lại trang vẫn thấy tên cũ, mất tính read-your-writes. Cách xử lý: đọc từ primary trong vài giây sau khi chính người đó ghi (đánh dấu bằng cookie hoặc timestamp), hoặc lưu LSN của lần ghi và chỉ đọc từ replica đã replay tới LSN đó (pg_last_wal_replay_lsn), hoặc luôn đọc primary với dữ liệu quan trọng như số dư. Sync replication giảm độ trễ nhưng mỗi commit phải chờ replica, tăng latency ghi và kẹt ghi nếu replica chết. Luôn giám sát replication lag và loại replica trễ cao khỏi pool đọc.',
    points: [
      'Async replication: replica trễ từ ms tới giây',
      'Mất read-your-writes: vừa ghi xong đọc thấy dữ liệu cũ',
      'Đọc primary sau khi user ghi, hoặc chờ replica đạt LSN',
      'Sync replication giảm lag nhưng tăng latency ghi',
      'Giám sát replication lag, loại replica trễ khỏi pool đọc',
    ],
  },
  {
    id: 'scale.stateless-session',
    phase: 'scale',
    lesson: 'stateless-scaling',
    kind: 'open',
    prompt: 'Vì sao muốn scale ngang thì server phải stateless? Session để ở đâu?',
    answer:
      'Load balancer có thể gửi request kế tiếp của cùng một người dùng tới server khác; nếu session, file upload hay dữ liệu tạm nằm trong RAM hoặc đĩa của server-1 thì server-2 không thấy, người dùng bị đăng xuất hoặc mất file. Stateless nghĩa là mọi trạng thái cần giữ qua nhiều request nằm ở kho dùng chung: session trong Redis (hoặc DB) có TTL, file trên object storage như S3, việc nền trong queue; hoặc dùng JWT ký để trạng thái nằm ở client, đổi lại khó thu hồi. Khi đó thêm bớt server, server chết hay rolling deploy đều không mất gì, và LB được tự do chọn server ít tải. Sticky session chỉ là chữa cháy: tải lệch, và server chết thì session trên đó vẫn mất.',
    points: [
      'LB gửi các request cùng người dùng tới server khác nhau',
      'Session trong Redis/DB hoặc JWT, không trong RAM server',
      'File lên S3/object storage, không lên đĩa local',
      'Sticky session: tải lệch, server chết vẫn mất session',
    ],
  },
  {
    id: 'scale.stampede-db-load',
    phase: 'scale',
    lesson: 'cache-aside',
    kind: 'predict',
    prompt:
      'Key home được đọc 3.000 lần/giây theo cache-aside ngây thơ như dưới. Đúng lúc key hết hạn, ước lượng có bao nhiêu query trang chủ đập vào DB?',
    code: `async function getHome() {
  const hit = await redis.get('home');
  if (hit) return JSON.parse(hit);
  const data = await db.query(HOME_SQL);   // mất ~200 ms
  await redis.set('home', JSON.stringify(data), 'EX', 60);
  return data;
}`,
    options: [
      {
        text: 'Chỉ 1 query, vì Redis đơn luồng nên các lệnh GET được xếp hàng và chỉ request đầu tiên thấy miss.',
        why: 'Redis xử lý tuần tự từng lệnh, nhưng mọi GET trong 200 ms đó đều trả nil vì chưa ai SET lại. Đơn luồng không biến thành khoá.',
      },
      {
        text: 'Khoảng 600 query trở lên: mọi request tới trong 200 ms nạp lại đều miss, và DB chậm đi thì cửa sổ này còn dài thêm.',
        correct: true,
        why: '3.000 req/s × 0,2 s ≈ 600 request cùng miss và cùng chạy HOME_SQL. Query chậm hơn vì quá tải làm cửa sổ miss dài hơn: vòng xoáy stampede.',
      },
      {
        text: 'Không query nào, vì Redis vẫn trả giá trị cũ cho tới khi có giá trị mới.',
        why: 'Key có EX 60 bị xoá khi hết hạn; Redis không tự phục vụ bản cũ. Muốn thế phải tự làm stale-while-revalidate với hạn mềm.',
      },
      {
        text: '3.000 query mỗi giây trong suốt 60 giây tiếp theo.',
        why: 'Request đầu tiên nạp xong sẽ SET lại key, từ đó các request khác lại hit. Stampede là một đợt đột biến ngắn, không kéo dài cả TTL.',
      },
    ],
  },
  {
    id: 'scale.cache-update-race',
    phase: 'scale',
    lesson: 'cache-aside',
    kind: 'debug',
    prompt:
      'Thỉnh thoảng trang sản phẩm hiện giá cũ hàng giờ liền dù DB đã đúng. Hàm cập nhật giá như dưới, admin hay sửa giá nhiều lần liên tiếp. Nguyên nhân và cách sửa?',
    code: `async function updatePrice(id, price) {
  await db.query('UPDATE products SET price=$1 WHERE id=$2', [price, id]);
  const p = await loadProduct(id);           // đọc lại từ DB
  await redis.set('product:' + id, JSON.stringify(p));
}`,
    options: [
      {
        text: 'Redis replica chưa đồng bộ với Redis master nên đọc ra giá trị cũ; cần đọc từ master.',
        why: 'Lag giữa Redis master và replica chỉ tính bằng ms, không giải thích được giá cũ hàng giờ. Vấn đề nằm ở thứ tự SET và việc thiếu TTL.',
      },
      {
        text: 'Nên SET cache trước rồi mới UPDATE DB, để cache luôn mới hơn DB.',
        why: 'Nếu UPDATE sau đó lỗi, cache giữ giá chưa từng được lưu. Và hai request đồng thời vẫn có thể đảo thứ tự, nên không chữa được race.',
      },
      {
        text: 'JSON.stringify làm mất độ chính xác của số thập phân, cần lưu giá dạng chuỗi.',
        why: 'Lỗi làm tròn chỉ lệch vài đơn vị nhỏ, không tạo ra giá cũ của lần sửa trước.',
      },
      {
        text: 'Hai lần sửa liên tiếp có thể SET cache theo thứ tự ngược với thứ tự ghi DB, và key không có TTL nên giá cũ nằm mãi. Sửa: DEL key sau commit và đặt TTL.',
        correct: true,
        why: 'Request 1 đọc giá cũ, request 2 ghi và SET giá mới, rồi request 1 SET đè giá cũ. DEL thì idempotent; TTL giới hạn thời gian sai nếu race vẫn lọt.',
      },
    ],
  },
  {
    id: 'scale.session-store-choice',
    phase: 'scale',
    lesson: 'stateless-scaling',
    kind: 'tradeoff',
    prompt:
      'Web app chạy 6 server sau load balancer, 20.000 người dùng đồng thời. Yêu cầu: đăng xuất hoặc khoá tài khoản phải có hiệu lực ngay, server có thể bị thay bất cứ lúc nào. Lưu session ở đâu?',
    options: [
      {
        text: 'Giữ session trong RAM mỗi server, bật sticky session ở load balancer.',
        why: 'Server bị thay hay chết là mọi người dùng trên đó bị đăng xuất, và tải lệch theo người dùng nặng. Không đáp ứng yêu cầu server thay bất cứ lúc nào.',
      },
      {
        text: 'JWT hạn 7 ngày, không lưu gì phía server.',
        why: 'JWT tự chứa nên không thu hồi ngay được; muốn khoá tức thì phải thêm blocklist, tức là lại cần kho dùng chung.',
      },
      {
        text: 'Session store trong Redis với TTL, cookie chỉ giữ session id; đăng xuất là DEL key.',
        correct: true,
        why: 'Mọi server đọc chung một nguồn, thu hồi là xoá key có hiệu lực ngay, mỗi request chỉ thêm một lệnh GET dưới 1 ms.',
      },
      {
        text: 'Giữ session trong RAM và broadcast mọi thay đổi sang 5 server còn lại.',
        why: 'Tự làm replication trong app: server mới khởi động không có dữ liệu cũ, mạng chập chờn là các bản lệch nhau, độ phức tạp tăng theo số server.',
      },
    ],
  },
  {
    id: 'scale.lb-slow-backend',
    phase: 'scale',
    lesson: 'load-balancing',
    kind: 'debug',
    prompt:
      'p99 của API tăng vọt. Dashboard của 3 backend sau Nginx (round robin) như dưới. Thay đổi nào giải quyết đúng chỗ?',
    code: `backend    rps   p50     p99     active_conns
server-1   400   35ms    90ms    14
server-2   400   38ms    95ms    15
server-3   400   900ms   2.8s    360   # GC pause dài, ổ đĩa chậm`,
    options: [
      {
        text: 'Đổi sang least_conn (hoặc least request) và bật passive health check (max_fails/fail_timeout) để bớt gửi tới server-3.',
        correct: true,
        why: 'Round robin chia đều số request bất kể server bận đến đâu. least_conn nhìn số kết nối đang mở (360 so với 15) nên tự dồn tải sang server khoẻ.',
      },
      {
        text: 'Thêm server-4 và server-5 vào pool round robin.',
        why: 'Round robin vẫn gửi 1/5 request tới server-3, p99 vẫn xấu vì cứ khoảng 20% request rơi vào server chậm.',
      },
      {
        text: 'Bật sticky session theo IP để mỗi người dùng luôn về một server.',
        why: 'Người dùng đã dính vào server-3 sẽ chậm mãi; sticky chỉ cố định tải, không né server ốm.',
      },
      {
        text: 'Tăng proxy_read_timeout của Nginx từ 60s lên 120s.',
        why: 'Request tới server-3 vẫn chậm 2,8 giây; timeout dài hơn chỉ giúp request chậm khỏi bị cắt, không làm chúng nhanh hơn.',
      },
    ],
  },

  /* ================= reliability: Độ tin cậy & hàng đợi ================= */
  {
    id: 'reliability.retry-jitter',
    phase: 'reliability',
    lesson: 'retry-backoff',
    kind: 'open',
    prompt: 'Vì sao retry không có jitter có thể làm sập service phía sau?',
    answer:
      'Khi service phía sau chậm hoặc lỗi trong chốc lát, mọi client thấy lỗi gần như cùng một thời điểm; nếu retry sau khoảng chờ cố định, hoặc exponential mà không có jitter, các retry lại dồn vào cùng một thời điểm thành những đợt sóng tải đồng bộ. Retry còn nhân tải: mỗi request gốc thành 3 hay 4 lần gọi, qua nhiều tầng retry thì nhân lên tiếp, nên service đang yếu bị đè thêm và không hồi phục được (retry storm). Exponential backoff giãn khoảng chờ (100, 200, 400 ms...), còn jitter (full jitter: chờ random(0, base × 2^n)) trải các lần retry ra đều theo thời gian. Kèm theo: giới hạn số lần, retry budget (ví dụ retry không quá 10% số request), chỉ retry lỗi tạm thời và thao tác idempotent, không retry 4xx, và timeout cho mỗi lần gọi.',
    points: [
      'Client lỗi cùng lúc, retry đồng bộ thành đợt sóng tải',
      'Retry nhân tải qua nhiều tầng, service không hồi phục',
      'Exponential backoff cộng full jitter trải đều retry',
      'Giới hạn số lần, retry budget, chỉ retry lỗi tạm thời và idempotent',
    ],
  },
  {
    id: 'reliability.circuit-breaker-states',
    phase: 'reliability',
    lesson: 'circuit-breaker',
    kind: 'open',
    prompt: 'Circuit breaker có những trạng thái nào và chuyển đổi khi nào?',
    answer:
      'CLOSED: gọi bình thường và đếm lỗi, timeout trong một cửa sổ trượt; khi số hoặc tỉ lệ lỗi vượt ngưỡng (ví dụ 50% trong 20 lời gọi gần nhất, với số lời gọi tối thiểu) thì chuyển OPEN. OPEN: không gọi nữa, trả lỗi ngay hoặc fallback (dữ liệu cache, danh sách mặc định), nhờ đó thread không bị giữ chờ timeout và service phía sau có thời gian hồi phục; hết thời gian chờ (ví dụ 30 giây) thì chuyển HALF-OPEN. HALF-OPEN: cho một vài request thử đi qua; thành công thì về CLOSED và reset bộ đếm, lỗi thì quay lại OPEN chờ tiếp. Breaker thường đi cùng bulkhead (pool riêng cho từng dependency) để một dependency chậm không ăn hết tài nguyên.',
    points: [
      'CLOSED: gọi bình thường, đếm lỗi trong cửa sổ',
      'Vượt ngưỡng lỗi thì OPEN: fail fast hoặc fallback',
      'Hết thời gian chờ thì HALF-OPEN cho vài request thử',
      'Thử thành công về CLOSED, thất bại quay lại OPEN',
    ],
  },
  {
    id: 'reliability.half-open-tcp',
    phase: 'reliability',
    lesson: 'heartbeat',
    kind: 'open',
    prompt: 'Kết nối TCP "half-open" là gì và phát hiện bằng cách nào?',
    answer:
      'Half-open là khi một bên vẫn nghĩ kết nối còn sống nhưng bên kia đã mất: máy kia mất điện, rút dây mạng, hoặc NAT, firewall xoá dòng trạng thái sau một lúc im lặng, nên không có FIN hay RST nào được gửi. Kết nối rảnh thì TCP không gửi gói nào, nên không bên nào phát hiện; chỉ khi gửi dữ liệu mới gặp timeout hoặc RST, còn nếu chỉ chờ đọc thì chờ mãi. Phát hiện bằng heartbeat tầng ứng dụng: ping định kỳ (ví dụ 25 giây), quá hạn không nhận pong thì đóng và kết nối lại, chu kỳ phải ngắn hơn timeout NAT để giữ dòng NAT. TCP keepalive cũng dùng được nhưng mặc định Linux phải im lặng 2 giờ (tcp_keepalive_time = 7200) mới bắt đầu dò, nên phải hạ xuống, và nó chỉ chứng minh kernel bên kia còn sống chứ không phải app. Server cũng phải dọn socket "ma" quá hạn để không rò file descriptor.',
    points: [
      'Một bên chết hoặc mất mạng mà không gửi FIN/RST',
      'Kết nối rảnh không có gói nào, không tự phát hiện',
      'Heartbeat ứng dụng: ping định kỳ, quá hạn không pong thì đóng',
      'TCP keepalive mặc định 2 giờ, phải chỉnh, chỉ kiểm kernel',
      'Chu kỳ ping ngắn hơn timeout NAT',
    ],
  },
  {
    id: 'reliability.delivery-semantics',
    phase: 'reliability',
    lesson: 'message-queue',
    kind: 'open',
    prompt: 'At-most-once, at-least-once, exactly-once khác nhau thế nào? Thực tế làm được cái nào?',
    answer:
      'At-most-once: ack (hoặc commit offset) trước khi xử lý, worker chết giữa chừng thì message mất, nhưng không bao giờ xử lý trùng. At-least-once: chỉ ack sau khi xử lý xong, worker chết trước khi ack thì broker giao lại, nên không mất nhưng có thể xử lý hai lần. Exactly-once đầu cuối khi có tác động ra ngoài (gửi email, gọi API thanh toán) không đạt được chỉ bằng broker, vì luôn có khoảng hở giữa "đã làm" và "đã ack". Thực tế dùng at-least-once cộng consumer idempotent: bảng processed_messages có UNIQUE(message_id) ghi trong cùng transaction với thay đổi nghiệp vụ, hoặc gửi idempotency key cho bên thứ ba, cho ra hiệu quả "effectively once". Exactly-once của Kafka chỉ đúng trong phạm vi đọc và ghi Kafka bằng transaction.',
    points: [
      'At-most-once: ack trước khi xử lý, có thể mất',
      'At-least-once: ack sau khi xử lý, có thể trùng',
      'Exactly-once đầu cuối với side effect ngoài không đạt chỉ bằng broker',
      'Thực tế: at-least-once cộng consumer idempotent (dedup theo message_id)',
    ],
  },
  {
    id: 'reliability.queue-absorbs-spikes',
    phase: 'reliability',
    lesson: 'load-leveling',
    kind: 'open',
    prompt: 'Vì sao đẩy việc nặng (gửi email, resize ảnh) vào queue giúp API chịu được đột biến tải?',
    answer:
      'Nếu API tự làm việc nặng (2 tới 3 giây CPU hoặc chờ SMTP), mỗi request giữ thread và CPU lâu; traffic gấp 10 lần là API cạn tài nguyên, timeout, client retry làm tải tăng thêm, và cả các endpoint nhẹ cũng chết theo. Với queue, API chỉ ghi job (vài ms) rồi trả 202 Accepted kèm job id, nên latency API ổn định bất kể tải. Queue là bộ đệm: đột biến làm hàng đợi dài ra thay vì làm sập, worker xử lý ở tốc độ ổn định của mình và hút cạn dần sau cao điểm (load leveling). Worker scale độc lập theo độ dài hàng đợi, lỗi thì retry có backoff rồi vào dead-letter queue mà không ảnh hưởng API. Đổi lại: kết quả đến muộn, client phải hỏi trạng thái hoặc nhận thông báo, và phải theo dõi backlog cùng tuổi message cũ nhất để không dồn vô hạn.',
    points: [
      'API chỉ enqueue rồi trả 202, latency ổn định',
      'Queue hấp thụ đột biến, worker xử lý tốc độ ổn định',
      'Worker scale độc lập theo độ dài hàng đợi',
      'Retry và DLQ cách ly lỗi khỏi API',
      'Đánh đổi: kết quả bất đồng bộ, phải theo dõi backlog',
    ],
  },
  {
    id: 'reliability.retry-amplification',
    phase: 'reliability',
    lesson: 'retry-backoff',
    kind: 'predict',
    prompt:
      'payment-svc đang trả 503 cho mọi request. Với cấu hình retry như dưới, một request của người dùng tới gateway tạo ra tối đa bao nhiêu lời gọi tới payment-svc?',
    code: `gateway    --(retry 3 lần khi lỗi 5xx)-->  order-api
order-api  --(retry 3 lần khi lỗi 5xx)-->  payment-svc
payment-svc: 503 cho 100% request`,
    options: [
      {
        text: '4 lời gọi: 1 lần đầu cộng 3 lần retry.',
        why: 'Đó chỉ là số lần order-api gọi trong một lượt. Gateway cũng retry order-api, và mỗi lượt đó lại kéo theo 4 lời gọi mới.',
      },
      {
        text: '16 lời gọi.',
        correct: true,
        why: 'Gateway gọi order-api 4 lần (1 + 3 retry), mỗi lần order-api gọi payment-svc 4 lần: 4 × 4 = 16. Retry ở nhiều tầng nhân tải lên theo cấp số nhân.',
      },
      {
        text: '64 lời gọi.',
        why: '64 = 4 × 4 × 4 là khi có ba tầng retry. Ở đây chỉ có hai tầng gọi tới payment-svc.',
      },
      {
        text: '7 lời gọi: 1 lần đầu cộng 3 retry của mỗi tầng.',
        why: 'Retry không cộng mà nhân: mỗi lần gateway retry là một lượt mới của order-api với đủ 4 lần gọi xuống dưới.',
      },
    ],
  },
  {
    id: 'reliability.breaker-min-calls',
    phase: 'reliability',
    lesson: 'circuit-breaker',
    kind: 'debug',
    prompt:
      'Ban đêm recommendation-svc chết hẳn, nhưng circuit breaker vẫn CLOSED, trang chủ chờ timeout mỗi lần. Cấu hình và quan sát như dưới. Vì sao breaker không mở?',
    code: `circuitBreaker:
  failureRateThreshold: 50        # %
  slidingWindowType: TIME_BASED
  slidingWindowSize: 60s
  minimumNumberOfCalls: 100
  waitDurationInOpenState: 30s
---
02:10 traffic: 20 req/phút, recommendation-svc trả 503 cho 100% request
02:10 breaker state: CLOSED`,
    options: [
      {
        text: 'Ngưỡng 50% quá cao, phải hạ xuống 20% thì mới mở.',
        why: 'Tỉ lệ lỗi đang là 100%, vượt xa 50%. Ngưỡng không phải vấn đề.',
      },
      {
        text: 'Lỗi 503 là phản hồi HTTP hợp lệ nên breaker không coi là thất bại.',
        why: 'Hầu hết thư viện mặc định coi exception và 5xx (khi được map thành lỗi) là thất bại. Kể cả nếu cấu hình sai chỗ này, timeout vẫn được đếm.',
      },
      {
        text: 'Breaker đang ở HALF-OPEN nhưng log hiển thị nhầm là CLOSED.',
        why: 'HALF-OPEN chỉ xuất hiện sau khi đã OPEN; ở đây breaker chưa từng mở lần nào.',
      },
      {
        text: 'Cửa sổ 60 giây chỉ có khoảng 20 lời gọi, ít hơn minimumNumberOfCalls 100, nên breaker chưa bao giờ tính tỉ lệ lỗi.',
        correct: true,
        why: 'Số lời gọi tối thiểu chống mở nhầm vì vài lỗi lẻ, nhưng đặt cao hơn traffic thấp nhất thì breaker vô dụng lúc ít tải. Hạ xuống khoảng 10 hoặc dùng cửa sổ dài hơn.',
      },
    ],
  },
  {
    id: 'reliability.email-ack-order',
    phase: 'reliability',
    lesson: 'rabbitmq',
    kind: 'tradeoff',
    prompt:
      'Worker đọc message "đơn #123 đã đặt" từ RabbitMQ rồi gửi email xác nhận qua nhà cung cấp email. Worker có thể chết bất cứ lúc nào. Yêu cầu: không mất email, hạn chế tối đa email trùng. Chọn cách nào?',
    options: [
      {
        text: 'Ack thủ công sau khi gửi xong; trước khi gửi kiểm tra bảng sent_emails có UNIQUE(order_id), và gửi kèm idempotency key là order_id nếu nhà cung cấp hỗ trợ.',
        correct: true,
        why: 'Ack sau khi làm xong cho at-least-once (không mất); dedup theo order_id và idempotency key phía nhà cung cấp chặn gần hết trường hợp gửi lại.',
      },
      {
        text: 'Bật autoAck để broker xoá message ngay khi giao, tránh được xử lý trùng.',
        why: 'Đây là at-most-once: worker chết sau khi nhận nhưng trước khi gửi thì email mất vĩnh viễn, vi phạm yêu cầu chính.',
      },
      {
        text: 'Ack thủ công ngay khi nhận message, rồi mới gửi email.',
        why: 'Vẫn là at-most-once, chỉ viết dài hơn: message đã ack thì worker chết lúc gửi cũng không được giao lại.',
      },
      {
        text: 'Bật publisher confirms để RabbitMQ đảm bảo exactly-once.',
        why: 'Publisher confirms chỉ xác nhận broker đã nhận message từ producer, không liên quan việc consumer xử lý trùng hay mất.',
      },
    ],
  },
  {
    id: 'reliability.nat-timeout-heartbeat',
    phase: 'reliability',
    lesson: 'heartbeat',
    kind: 'predict',
    prompt:
      'App chat giữ một kết nối TCP tới server. Router NAT nhà người dùng xoá dòng NAT sau 60 giây không có gói nào. App gửi heartbeat mỗi 90 giây, TCP keepalive để mặc định. Người dùng mở app rồi để yên 2 phút, trong lúc đó bạn bè gửi tin. Điều gì xảy ra?',
    options: [
      {
        text: 'TCP keepalive phát hiện kết nối chết sau vài giây và hệ điều hành tự kết nối lại.',
        why: 'Keepalive mặc định trên Linux chỉ bắt đầu dò sau 7200 giây im lặng, và nó không bao giờ tự kết nối lại; việc đó là của app.',
      },
      {
        text: 'Server nhận RST ngay khi router xoá dòng NAT, nên đánh dấu người dùng offline và lưu tin để gửi sau.',
        why: 'Router xoá dòng NAT trong im lặng, không báo cho ai. Server chỉ biết khi gửi gói và gói đó bị bỏ hoặc bị từ chối.',
      },
      {
        text: 'Từ giây 60 tin từ server không tới được máy, cả hai bên vẫn tưởng kết nối sống; tới heartbeat ở giây 90 không có pong thì app mới đóng và nối lại. Sửa: ping ngắn hơn 60 giây, ví dụ 25 giây.',
        correct: true,
        why: 'Đây là kết nối half-open do NAT timeout. Heartbeat dài hơn timeout NAT không giữ được dòng NAT, chỉ giúp phát hiện muộn.',
      },
      {
        text: 'Không có gì xảy ra: router giữ dòng NAT chừng nào kết nối TCP còn ESTABLISHED.',
        why: 'Router không theo dõi trạng thái kết nối ở hai đầu; dòng NAT chỉ sống nhờ có gói đi qua trong khoảng timeout.',
      },
    ],
  },

  /* ================= observability: Quan sát & hiệu năng ================= */
  {
    id: 'observability.p99-vs-average',
    phase: 'observability',
    lesson: 'prometheus-grafana',
    kind: 'open',
    prompt: 'Vì sao theo dõi p99 latency quan trọng hơn latency trung bình?',
    answer:
      'Latency có phân bố lệch với đuôi dài: 98% request mất 50 ms và 2% mất 3 giây cho trung bình khoảng 110 ms, trông ổn, trong khi cứ 50 request có một người chờ 3 giây. Trung bình che mất đuôi; p99 cho biết 1% request chậm nhất chậm tới đâu. Một trang gọi 20 backend thì xác suất ít nhất một lời gọi rơi vào 1% chậm là 1 - 0,99^20 ≈ 18%, nên đuôi của backend trở thành trải nghiệm phổ biến ở phía người dùng. Người chậm nhất thường là người có nhiều dữ liệu nhất, hay là khách quan trọng. Tính p99 từ histogram (histogram_quantile trên rate của các bucket), không lấy trung bình p99 của các pod.',
    points: [
      'Phân bố lệch: trung bình che đuôi chậm',
      'p99 là ngưỡng của 1% request chậm nhất',
      'Fan-out N lời gọi làm đuôi phổ biến (1 - 0,99^N)',
      'Tính từ histogram bucket, không trung bình các percentile',
    ],
  },
  {
    id: 'observability.three-pillars',
    phase: 'observability',
    lesson: 'logging-tracing',
    kind: 'open',
    prompt: 'Metrics, logs, traces mỗi loại trả lời câu hỏi gì?',
    answer:
      'Metrics trả lời "có chuyện gì không và lớn cỡ nào": các con số tổng hợp theo thời gian (request rate, error rate, p99, CPU, số kết nối pool), rẻ để lưu lâu, dùng để cảnh báo và vẽ dashboard, nhưng không có chi tiết từng request và label phải có ít giá trị. Logs trả lời "chuyện gì đã xảy ra với request hay sự kiện cụ thể này": bản ghi chi tiết có cấu trúc (JSON có trace_id, user_id, mã lỗi, stack trace), đắt khi lưu nhiều. Traces trả lời "thời gian của một request đi đâu": cây span qua các service với thời lượng từng chặng, nối nhau bằng trace_id truyền qua header traceparent. Quy trình điển hình: metric báo động, trace khoanh vùng service và chặng chậm, log của span đó cho biết lý do.',
    points: [
      'Metrics: số tổng hợp, cảnh báo và xu hướng, cardinality thấp',
      'Logs: sự kiện chi tiết có cấu trúc, kèm trace_id',
      'Traces: cây span, thời gian từng chặng qua các service',
      'Quy trình: metric phát hiện, trace khoanh vùng, log giải thích',
    ],
  },
  {
    id: 'observability.find-slow-service',
    phase: 'observability',
    lesson: 'logging-tracing',
    kind: 'open',
    prompt: 'Một request chậm đi qua 5 service: tìm service gây chậm thế nào?',
    answer:
      'Dùng distributed tracing: gateway sinh trace_id, mỗi service truyền header traceparent (chuẩn W3C) sang lời gọi kế tiếp và tạo span có thời điểm bắt đầu, kết thúc; OpenTelemetry gửi span về Jaeger hoặc Tempo. Lọc các trace có duration lớn (ví dụ trên 2 giây) rồi xem waterfall: span có self time lớn (thời gian của nó trừ các span con) mới là chỗ tốn thời gian thật, còn span cha dài chỉ vì chờ con thì không phải thủ phạm. Để ý các lời gọi tuần tự lẽ ra chạy song song, hàng chục span DB lặp lại (N+1), và khoảng trống giữa các span (chờ pool, chờ queue). Trace bị đứt ở một service thường do context không được truyền (mất header, thư viện chưa instrument). Sau đó đối chiếu metric p99 của service đó và log có cùng trace_id để ra nguyên nhân.',
    points: [
      'trace_id truyền qua header traceparent giữa các service',
      'Xem waterfall, tìm span có self time lớn nhất',
      'Nhận ra gọi tuần tự, N+1 span DB, khoảng chờ giữa span',
      'Đối chiếu metric và log theo cùng trace_id',
    ],
  },
  {
    id: 'observability.memory-leak-oom',
    phase: 'observability',
    lesson: 'memory-leak',
    kind: 'open',
    prompt: 'Bộ nhớ của service tăng dần rồi bị OOM kill sau vài ngày: điều tra thế nào?',
    answer:
      'Trước hết xác nhận là leak: đồ thị bộ nhớ dạng răng cưa đi lên, mức đáy sau mỗi lần GC cao dần và tăng theo số request; pod chết với OOMKilled, exit code 137 khi chạm memory limit. So heapUsed với RSS (process.memoryUsage): heap tăng là object JS bị giữ, RSS tăng mà heap phẳng thì nghi buffer native, thread hoặc phân mảnh. Chụp heap snapshot A, chạy tải một lúc, chụp snapshot B, xem chế độ Comparison sắp theo delta để thấy loại object tăng theo số request, rồi xem retainers để biết ai đang giữ chúng (thường là Map làm cache không giới hạn, listener không gỡ, closure nằm trong mảng toàn cục). Sửa bằng cách cắt tham chiếu sống lâu (LRU có giới hạn, TTL, removeListener) rồi kiểm chứng bằng đồ thị nằm ngang và snapshot diff. Đặt heap limit khoảng 75% memory limit container (ví dụ --max-old-space-size=384 cho 512 MB) và cảnh báo khi bộ nhớ tăng đều.',
    points: [
      'Xác nhận: mức bộ nhớ sau GC tăng dần theo số request',
      'So heapUsed với RSS: leak heap JS hay native',
      'Hai heap snapshot, Comparison theo delta, xem retainers',
      'Sửa bằng cắt tham chiếu: cache có giới hạn, gỡ listener',
      'Heap limit khoảng 75% memory limit container',
    ],
  },
  {
    id: 'observability.average-hides-tail',
    phase: 'observability',
    lesson: 'profiling',
    kind: 'predict',
    prompt: 'Trong một phút, endpoint nhận 1.000 request: 980 request mất 40 ms, 20 request mất 2.000 ms. Latency trung bình và p99 xấp xỉ bao nhiêu?',
    options: [
      {
        text: 'Trung bình ≈ 79 ms, p99 ≈ 40 ms.',
        why: 'Chỉ 98% request nhanh nên đó là p98. Request thứ 990 trong danh sách đã sắp xếp nằm trong nhóm 20 request chậm.',
      },
      {
        text: 'Trung bình ≈ 79 ms, p99 ≈ 2.000 ms.',
        correct: true,
        why: 'Trung bình = (980 × 40 + 20 × 2.000) / 1.000 ≈ 79 ms, trông rất ổn. p99 là request thứ 990, thuộc nhóm 2.000 ms: 1 trên 50 người chờ 2 giây.',
      },
      {
        text: 'Trung bình ≈ 1.020 ms, p99 ≈ 2.000 ms.',
        why: '1.020 là trung bình của hai giá trị 40 và 2.000, bỏ qua số lượng mỗi nhóm. Trung bình phải tính theo trọng số.',
      },
      {
        text: 'Trung bình ≈ 79 ms, p99 ≈ 1.980 ms vì p99 bằng 99% của giá trị lớn nhất.',
        why: 'Percentile là vị trí trong dãy đã sắp xếp, không phải phần trăm của giá trị max.',
      },
    ],
  },
  {
    id: 'observability.label-cardinality',
    phase: 'observability',
    lesson: 'prometheus-grafana',
    kind: 'debug',
    prompt:
      'Sau một bản deploy, Prometheus dùng RAM tăng gấp nhiều lần rồi bị OOM, query dashboard chậm hẳn. Bạn thấy dữ liệu như dưới. Nguyên nhân và cách sửa?',
    code: `http_request_duration_seconds_bucket{route="/orders",status="200",
  user_id="u_88231",le="0.1"} 3
http_request_duration_seconds_bucket{route="/orders",status="200",
  user_id="u_88232",le="0.1"} 1
...
prometheus_tsdb_head_series   18400000   # tuần trước: 42000`,
    options: [
      {
        text: 'Scrape interval 15 giây quá dày, tăng lên 60 giây để giảm số mẫu.',
        why: 'Số mẫu giảm 4 lần nhưng số series vẫn 18 triệu; RAM của Prometheus tỉ lệ chủ yếu với số series đang hoạt động.',
      },
      {
        text: 'Giảm retention từ 15 ngày xuống 3 ngày.',
        why: 'Retention ảnh hưởng dung lượng đĩa của dữ liệu cũ; head series trong RAM vẫn bùng nổ vì nhãn mới.',
      },
      {
        text: 'Label user_id làm số series bằng số người dùng × route × status × số bucket. Bỏ label đó khỏi metric, đưa user_id vào log và trace.',
        correct: true,
        why: 'Mỗi tổ hợp nhãn là một time series riêng. Label phải có tập giá trị nhỏ và cố định; thông tin theo từng người dùng thuộc về log/trace.',
      },
      {
        text: 'Đổi Histogram sang Summary để mỗi người dùng chỉ còn vài series quantile.',
        why: 'Vẫn là một nhóm series cho mỗi user_id nên vẫn hàng triệu series, lại mất khả năng gộp quantile giữa các pod.',
      },
    ],
  },
  {
    id: 'observability.alert-on-raw-counter',
    phase: 'observability',
    lesson: 'prometheus-grafana',
    kind: 'predict',
    prompt: 'Một người viết alert rule như dưới cho service chạy ổn định, khoảng 0,1% request lỗi 500 (khoảng 3 lỗi mỗi phút). Trong vài ngày tới alert này sẽ thế nào?',
    code: `- alert: TooManyErrors
  expr: http_requests_total{status="500"} > 100
  for: 5m`,
    options: [
      {
        text: 'Chỉ bắn khi có đợt hơn 100 lỗi trong 5 phút, đúng như mong muốn.',
        why: 'Biểu thức so sánh giá trị counter tích luỹ từ lúc process khởi động, không phải số lỗi trong 5 phút.',
      },
      {
        text: 'Không bao giờ bắn, vì Prometheus tự reset counter mỗi lần scrape.',
        why: 'Counter chỉ reset khi process khởi động lại; Prometheus không đụng vào giá trị đó.',
      },
      {
        text: 'Bắn và tắt liên tục theo chu kỳ scrape 15 giây.',
        why: 'Counter chỉ tăng nên một khi vượt 100 thì nằm trên ngưỡng liên tục, không dao động quanh ngưỡng.',
      },
      {
        text: 'Sau khoảng 30 phút counter vượt 100 và alert bắn liên tục cho tới khi pod restart. Phải dùng rate(...[5m]) hoặc tỉ lệ lỗi trên tổng request.',
        correct: true,
        why: 'Counter là tổng tích luỹ, chỉ tăng; 3 lỗi/phút cũng vượt 100 sau hơn 30 phút. rate() biến nó thành tốc độ theo giây và tự xử lý counter reset.',
      },
    ],
  },
  {
    id: 'observability.heap-limit-container',
    phase: 'observability',
    lesson: 'memory-leak',
    kind: 'tradeoff',
    prompt:
      'Service Node.js chạy trong container có memory limit 1 GiB, dùng nhiều Buffer khi stream file. Bạn đặt --max-old-space-size bao nhiêu?',
    options: [
      {
        text: '1024, bằng đúng memory limit, để tận dụng hết RAM được cấp.',
        why: 'RSS gồm cả Buffer ngoài heap, stack, code JIT. Heap chưa chạm 1024 thì RSS đã vượt 1 GiB và kernel SIGKILL, không có log heap out of memory.',
      },
      {
        text: 'Khoảng 768 (75% limit).',
        correct: true,
        why: 'Chừa khoảng 25% cho bộ nhớ ngoài heap. Nếu có leak trong heap, V8 sẽ báo lỗi heap out of memory có log rõ ràng trước khi kernel giết tiến trình.',
      },
      {
        text: '4096, để GC ít phải chạy và latency ổn định hơn.',
        why: 'Heap được phép lớn hơn container nên GC lười dọn, RSS chắc chắn vượt limit và bị OOMKilled sớm hơn.',
      },
      {
        text: '256, để chắc chắn không bao giờ vượt limit.',
        why: 'Lãng phí 3/4 RAM đã trả tiền, GC chạy dày làm tốn CPU và tăng p99, và tải bình thường cũng có thể làm heap out of memory.',
      },
    ],
  },

  /* ================= middle-cases: Bài toán thực chiến: chịu tải & sự cố ================= */
  {
    id: 'middle-cases.p99-incident-triage',
    phase: 'middle-cases',
    lesson: 'slow-api-incident',
    kind: 'open',
    prompt: 'API p99 tăng từ 80 ms lên 3 giây. Bạn nhìn những metric nào, theo thứ tự nào, để khoanh vùng nguyên nhân?',
    answer:
      'Đầu tiên khoanh phạm vi bằng RED: tăng ở mọi endpoint hay một endpoint, mọi instance hay một pod, bắt đầu lúc nào, request rate có đổi không, và thời điểm có trùng deploy, migration hay cron không. Tiếp theo xem USE của tài nguyên dùng chung: CPU và GC pause của app, số kết nối pool đang dùng và thời gian chờ lấy kết nối, CPU, IO và lock wait của DB, latency Redis và dependency ngoài. Rồi mở trace của một request chậm: thời gian nằm ở khoảng chờ trước span DB (chờ pool) hay ở chính span query; nếu là query thì xem pg_stat_statements và EXPLAIN ANALYZE tìm seq scan do mất index hoặc N+1. Mẫu điển hình: một query mất index chậm từ 5 ms lên 800 ms, giữ kết nối lâu, pool cạn, mọi endpoint khác xếp hàng chờ pool nên p99 toàn API vọt lên. Sửa tạm (rollback, CREATE INDEX CONCURRENTLY, giới hạn endpoint nặng) rồi sửa gốc và viết postmortem.',
    points: [
      'RED: endpoint nào, instance nào, từ khi nào, traffic có đổi',
      'Đối chiếu thời điểm với deploy, migration, cron',
      'USE: CPU/GC app, pool đang dùng và thời gian chờ pool, DB',
      'Trace request chậm: chờ pool hay query chậm',
      'pg_stat_statements, EXPLAIN ANALYZE tìm query mất index hoặc N+1',
    ],
  },
  {
    id: 'middle-cases.flash-sale-approaches',
    phase: 'middle-cases',
    lesson: 'flash-sale',
    kind: 'open',
    prompt: 'Flash sale 100 sản phẩm: so sánh UPDATE có điều kiện, FOR UPDATE và Redis Lua về độ đúng, thông lượng và cái giá phải trả.',
    answer:
      'UPDATE có điều kiện (UPDATE products SET stock = stock - 1 WHERE id = $1 AND stock > 0, kiểm tra số dòng bị ảnh hưởng) đúng tuyệt đối vì kiểm tra và trừ nằm trong một câu nguyên tử, code đơn giản; nhưng mọi request xếp hàng trên khoá của cùng một dòng, thông lượng chỉ vài trăm tới vài nghìn lượt mỗi giây và kết nối DB bị giữ trong lúc chờ khoá. SELECT ... FOR UPDATE cũng đúng và cho phép logic phức tạp giữa đọc và ghi (giới hạn mỗi người, tạo đơn trong cùng transaction), nhưng giữ khoá suốt transaction nên thông lượng còn thấp hơn và dễ cạn pool. Redis Lua (kiểm tra và DECR trong một script) chạy nguyên tử trên thread đơn của Redis, chịu hàng chục nghìn lượt mỗi giây và chặn phần lớn 50.000 người trước khi tới DB; cái giá là tồn kho nằm ở hai nơi, phải ghi đơn vào DB sau (qua queue), xử lý khi Redis mất dữ liệu hay ghi DB lỗi, và đối soát. Thực tế: Redis Lua làm cửa chặn phía trước, DB vẫn giữ UPDATE có điều kiện làm chốt cuối.',
    points: [
      'UPDATE ... WHERE stock > 0: nguyên tử, đúng, nghẽn khoá một dòng',
      'FOR UPDATE: đúng, logic linh hoạt, giữ khoá lâu, thông lượng thấp nhất',
      'Redis Lua: nguyên tử, rất nhanh, chặn tải trước DB',
      'Redis: hai nguồn tồn kho, cần đối soát và chốt ở DB',
    ],
  },
  {
    id: 'middle-cases.hot-key-expiry',
    phase: 'middle-cases',
    lesson: 'cache-stampede',
    kind: 'open',
    prompt: 'Key cache hot hết hạn lúc cao điểm: chuyện gì xảy ra với database, và có những cách nào chặn?',
    answer:
      'Hàng nghìn request cùng miss và cùng chạy query nặng: DB từ vài chục query mỗi giây vọt lên hàng nghìn, CPU và pool cạn, query chậm hơn nên cache càng lâu được nạp lại, và các API khác dùng chung DB cũng chậm theo (sập dây chuyền). Chặn bằng singleflight trong process để mỗi instance chỉ chạy một query; khoá Redis SET key:lock NX PX 5000 để cả cụm chỉ một request nạp, các request khác chờ ngắn rồi đọc lại hoặc nhận bản cũ. Stale-while-revalidate: lưu hạn mềm và hạn cứng, quá hạn mềm vẫn trả bản cũ và làm mới ở nền. Làm mới sớm theo xác suất khi gần hết hạn, TTL ngẫu nhiên để các key không hết hạn cùng giây, và với key cực hot thì job làm ấm chủ động, không để nó hết hạn.',
    points: [
      'Mọi request cùng miss, DB nhận hàng nghìn query nặng cùng lúc',
      'Singleflight trong process hoặc khoá Redis SET NX PX',
      'Stale-while-revalidate: trả bản cũ, làm mới ở nền',
      'Làm mới sớm xác suất, TTL ngẫu nhiên, làm ấm chủ động',
    ],
  },
  {
    id: 'middle-cases.like-counter-hot-row',
    phase: 'middle-cases',
    lesson: 'like-counter',
    kind: 'open',
    prompt: 'Một dòng đếm like bị 20.000 request/phút cập nhật: vì sao chậm, và đổi thiết kế thế nào?',
    answer:
      '20.000 request mỗi phút (khoảng 330 mỗi giây) đều UPDATE cùng một dòng; mỗi UPDATE phải lấy khoá dòng và ghi WAL nên chúng xếp hàng tuần tự (hot row contention), kết nối bị giữ trong lúc chờ khoá làm pool cạn và kéo chậm các API khác. Nếu code còn SELECT rồi cộng 1 trong app rồi UPDATE thì còn mất lượt like vì lost update. Đổi thiết kế: bảng likes(post_id, user_id) có UNIQUE để mỗi người một like và bấm hai lần vẫn idempotent; bộ đếm tách khỏi dòng bài viết: INCR trong Redis rồi job flush vào DB mỗi vài giây bằng một UPDATE cộng dồn, hoặc chia counter thành N dòng shard (cộng vào một shard ngẫu nhiên, đọc bằng SUM). Đổi lại số hiển thị trễ vài giây và cần đối soát định kỳ từ bảng likes.',
    points: [
      'Mọi UPDATE tranh khoá cùng một dòng, xếp hàng tuần tự',
      'Giữ kết nối chờ khoá làm cạn pool, kéo chậm API khác',
      'Bảng likes UNIQUE(post_id, user_id) chống like trùng',
      'Gom ghi: Redis INCR rồi flush định kỳ, hoặc chia counter shard',
      'Đánh đổi: số đếm trễ vài giây, cần đối soát',
    ],
  },
  {
    id: 'middle-cases.offset-vs-keyset',
    phase: 'middle-cases',
    lesson: 'deep-pagination',
    kind: 'open',
    prompt: 'Vì sao OFFSET 1.000.000 chậm? Keyset pagination giải quyết thế nào, và đánh đổi là gì?',
    answer:
      'OFFSET 1.000.000 LIMIT 20 buộc DB đọc lần lượt rồi bỏ đi 1.000.000 dòng theo thứ tự sắp xếp mới trả 20 dòng, nên chi phí tăng tuyến tính theo độ sâu trang, kể cả khi có index. Keyset pagination nhớ khoá của dòng cuối trang trước và hỏi WHERE (created_at, id) < ($1, $2) ORDER BY created_at DESC, id DESC LIMIT 20; với index (created_at, id) DB nhảy thẳng tới vị trí đó nên trang nào cũng tốn như nhau. Cột id được thêm để thứ tự xác định khi created_at trùng nhau. Đánh đổi: không nhảy tới trang N tuỳ ý, chỉ đi tới hoặc lui; cursor phải mã hoá các cột sắp xếp; mỗi tổ hợp lọc và sắp xếp cần index tương ứng; tổng số trang dùng đếm ước lượng thay cho COUNT(*). Bù lại không bị lặp hay sót dòng khi có dữ liệu chèn vào giữa hai lần lấy trang.',
    points: [
      'OFFSET đọc rồi bỏ N dòng, chậm tuyến tính theo độ sâu',
      'Keyset: WHERE (cột sắp xếp, id) < cursor, ORDER BY, LIMIT',
      'Cần index khớp lọc và sắp xếp, id làm tie-breaker',
      'Mất nhảy trang tuỳ ý, COUNT thay bằng ước lượng',
      'Không lặp hay sót dòng khi dữ liệu thay đổi',
    ],
  },
  {
    id: 'middle-cases.cron-skip-locked',
    phase: 'middle-cases',
    lesson: 'scheduled-jobs',
    kind: 'open',
    prompt: 'Cron chạy trên 3 server gửi nhắc lịch 3 lần. Sửa bằng SKIP LOCKED thế nào? Worker chết giữa chừng thì sao?',
    answer: `Ba instance cùng thức dậy lúc 09:00, cùng SELECT các lời nhắc chưa gửi nên mỗi dòng bị gửi ba lần. Sửa: mỗi worker nhận một lô bằng UPDATE reminders SET status = 'sending', locked_until = now() + interval '5 minutes' WHERE id IN (SELECT id FROM reminders WHERE status = 'pending' AND due_at <= now() ORDER BY due_at LIMIT 100 FOR UPDATE SKIP LOCKED) RETURNING *. SKIP LOCKED cho worker bỏ qua các dòng worker khác đang khoá, nên việc được chia không trùng và không ai phải chờ ai; gửi xong thì đánh dấu sent. Nếu worker chết giữa chừng, các dòng kẹt ở sending; lần quét sau nhặt lại những dòng có locked_until đã quá hạn (lease). Vì dòng được nhặt lại có thể đã gửi xong trước khi worker chết, đây vẫn là at-least-once: gửi kèm idempotency key (reminder_id) cho nhà cung cấp, hoặc chấp nhận trùng hiếm.`,
    points: [
      'Ba instance cùng SELECT pending nên gửi trùng',
      'Nhận lô bằng FOR UPDATE SKIP LOCKED và đổi trạng thái',
      'Lease locked_until: worker chết thì dòng được nhặt lại',
      'Vẫn at-least-once, cần idempotency key khi gửi',
    ],
  },
  {
    id: 'middle-cases.poison-message',
    phase: 'middle-cases',
    lesson: 'image-pipeline',
    kind: 'open',
    prompt: 'Một message làm worker crash mỗi lần xử lý: hệ thống của bạn phát hiện và cô lập nó thế nào?',
    answer:
      'Đó là poison message: xử lý lần nào cũng lỗi (ảnh hỏng, dữ liệu sai schema) hoặc làm crash worker; với at-least-once, broker giao lại mãi, chặn hàng đợi và làm worker restart liên tục. Phát hiện bằng cách đếm số lần giao: quorum queue của RabbitMQ có header x-delivery-count và delivery-limit, SQS có maxReceiveCount, hoặc tự đếm trong DB theo message_id. Vượt ngưỡng (ví dụ 5 lần, mỗi lần retry có backoff qua queue trễ) thì chuyển sang dead-letter queue kèm lỗi cuối cùng thay vì requeue. Phân biệt lỗi tạm thời (timeout, đáng retry) với lỗi vĩnh viễn (validate thất bại, đẩy DLQ ngay). Có alert khi DLQ có message, công cụ xem và replay sau khi sửa code, và xử lý phải idempotent vì message có thể đã làm được một phần.',
    points: [
      'Message lỗi mỗi lần, bị giao lại mãi, chặn queue',
      'Đếm số lần giao (x-delivery-count, maxReceiveCount)',
      'Vượt ngưỡng retry có backoff thì chuyển DLQ',
      'Lỗi vĩnh viễn vào DLQ ngay, lỗi tạm thời mới retry',
      'Alert DLQ, replay sau khi sửa, xử lý idempotent',
    ],
  },
  {
    id: 'middle-cases.checkout-payment-timeout',
    phase: 'middle-cases',
    lesson: 'order-checkout',
    kind: 'open',
    prompt: 'Checkout gọi service thanh toán bị timeout: làm sao biết đã trừ tiền chưa, và đơn hàng ở trạng thái nào?',
    answer:
      'Timeout nghĩa là không biết: request có thể chưa tới, đã trừ tiền nhưng phản hồi bị mất, hoặc vẫn đang xử lý. Vì vậy đơn không được chuyển thẳng sang FAILED mà sang trạng thái trung gian PAYMENT_PENDING trong state machine. Mọi lời gọi thanh toán gửi kèm idempotency key (ví dụ order_id), nên có thể retry an toàn: bên thanh toán trả lại kết quả cũ thay vì trừ lần hai, hoặc gọi API tra cứu trạng thái theo key đó. Thêm webhook kết quả từ bên thanh toán và một job đối soát quét đơn kẹt ở PENDING quá N phút để hỏi lại và chốt PAID hoặc FAILED; nếu huỷ thì hoàn tiền và nhả kho bằng bước bù trừ của saga. Chuyển trạng thái được ghi cùng outbox trong một transaction để các bước sau (thông báo, kho) không mất sự kiện.',
    points: [
      'Timeout là trạng thái không biết, không phải thất bại',
      'Đơn ở trạng thái trung gian PAYMENT_PENDING',
      'Idempotency key để retry hoặc tra cứu an toàn',
      'Webhook cộng job đối soát chốt đơn kẹt',
      'Bù trừ (hoàn tiền, nhả kho) và outbox cho các bước sau',
    ],
  },
  {
    id: 'middle-cases.naive-stock-oversell',
    phase: 'middle-cases',
    lesson: 'flash-sale',
    kind: 'predict',
    prompt: 'Kho còn đúng 1 sản phẩm. Ba request mua chạy đồng thời đoạn code dưới (Postgres, Read Committed, mỗi câu tự commit). Kết quả cuối cùng nhiều khả năng là gì?',
    code: `const { stock } = await db.one('SELECT stock FROM products WHERE id=$1', [id]);
if (stock <= 0) throw new Error('Hết hàng');
await db.none('UPDATE products SET stock=$1 WHERE id=$2', [stock - 1, id]);
await db.none('INSERT INTO orders(product_id, user_id) VALUES ($1, $2)', [id, userId]);`,
    options: [
      {
        text: '1 đơn hàng, 2 request còn lại báo "Hết hàng" vì UPDATE khoá dòng.',
        why: 'Khoá dòng chỉ có từ lúc UPDATE, còn cả ba đã đọc stock = 1 từ trước. Hai request sau chờ khoá rồi vẫn ghi, không kiểm tra lại.',
      },
      {
        text: '3 đơn hàng, stock = -2.',
        why: 'Code ghi giá trị tuyệt đối stock - 1 tính trong app, nên cả ba đều ghi 0 chứ không trừ dồn xuống âm.',
      },
      {
        text: 'Postgres báo lỗi serialization cho hai request sau.',
        why: 'Read Committed không báo lỗi serialization; chỉ Repeatable Read và Serializable mới phát hiện xung đột kiểu này.',
      },
      {
        text: '3 đơn hàng, stock = 0: bán vượt 2 sản phẩm và lỗi không hiện ra trong dữ liệu tồn kho.',
        correct: true,
        why: 'Cả ba cùng đọc 1, cùng qua kiểm tra, cùng ghi 0 (lost update). Sửa bằng một câu UPDATE ... SET stock = stock - 1 WHERE stock > 0 và kiểm tra số dòng.',
      },
    ],
  },
  {
    id: 'middle-cases.pool-exhaustion-root-cause',
    phase: 'middle-cases',
    lesson: 'slow-api-incident',
    kind: 'debug',
    prompt: 'Lúc 9 giờ sáng p99 mọi endpoint vọt lên khoảng 3 giây. Số liệu thu thập được như dưới. Nguyên nhân gốc và bước sửa đúng?',
    code: `p99 /api/*: 80ms → 3.1s (mọi endpoint)     rps: 1200 (không đổi)
app CPU: 25%      GC pause p99: 8ms
db_pool_in_use: 20/20     db_pool_wait_ms p99: 2900
DB CPU: 70%       active queries: 20
pg_stat_statements top:
  SELECT * FROM orders WHERE customer_email=$1
  mean 850ms (hôm qua 4ms) · 600 calls/phút
08:55 deploy: migration tạo lại bảng orders`,
    options: [
      {
        text: 'Migration làm mất index trên customer_email; query chuyển sang seq scan, giữ kết nối lâu làm pool cạn, mọi endpoint chờ pool. Sửa: CREATE INDEX CONCURRENTLY, thêm kiểm tra index vào quy trình migration.',
        correct: true,
        why: 'Pool 20/20 và thời gian chờ pool gần bằng toàn bộ p99, trong khi CPU app và GC bình thường. Một query chậm 200 lần chiếm hết kết nối là đủ giải thích.',
      },
      {
        text: 'Pool 20 kết nối quá nhỏ; tăng lên 200 là hết chờ.',
        why: 'Thêm kết nối chỉ cho nhiều seq scan chạy song song hơn, DB vốn đã 70% CPU sẽ quá tải và mọi query cùng chậm. Gốc vẫn là query mất index.',
      },
      {
        text: 'App thiếu CPU; scale thêm pod để chia tải.',
        why: 'CPU app chỉ 25% và GC pause thấp. Thêm pod còn mở thêm kết nối DB, làm DB nặng hơn.',
      },
      {
        text: 'Traffic buổi sáng tăng đột biến làm DB quá tải; cần thêm read replica.',
        why: 'rps không đổi so với bình thường. Thứ thay đổi là thời gian của một query cụ thể sau migration.',
      },
    ],
  },
  {
    id: 'middle-cases.leaderboard-rank',
    phase: 'middle-cases',
    lesson: 'leaderboard',
    kind: 'tradeoff',
    prompt:
      'Game có 5 triệu người chơi, mỗi trận xong cập nhật điểm (khoảng 2.000 lần/giây). Màn hình cần top 100 và thứ hạng chính xác của chính người chơi, gần như tức thì. Chọn thiết kế nào?',
    options: [
      {
        text: 'Postgres với index (score DESC), thứ hạng tính bằng SELECT COUNT(*) WHERE score > điểm của tôi.',
        why: 'Top 100 thì nhanh nhờ index, nhưng COUNT phải đếm qua mọi dòng xếp trên, người hạng 3 triệu tốn quét 3 triệu entry mỗi lần mở màn hình.',
      },
      {
        text: 'Job tính lại toàn bộ bảng xếp hạng mỗi 10 phút và lưu vào cache.',
        why: 'Thứ hạng trễ tới 10 phút, người vừa thắng trận không thấy mình lên hạng; mỗi lần chạy lại phải sắp xếp 5 triệu dòng.',
      },
      {
        text: 'Redis sorted set: ZINCRBY khi có điểm mới, ZREVRANGE 0 99 cho top 100, ZREVRANK cho thứ hạng của tôi; DB vẫn là nguồn lưu điểm bền vững.',
        correct: true,
        why: 'Sorted set là skip list, cập nhật và tra thứ hạng đều O(log N), khoảng 23 bước cho 5 triệu phần tử. Cái giá là RAM và phải đồng bộ hoặc dựng lại từ DB khi Redis mất dữ liệu.',
      },
      {
        text: 'Materialized view có cột rank, REFRESH mỗi phút.',
        why: 'Mỗi lần REFRESH tính lại toàn bộ 5 triệu dòng, tốn tài nguyên DB lớn, và thứ hạng vẫn trễ tới một phút.',
      },
    ],
  },
  {
    id: 'middle-cases.poison-crash-loop',
    phase: 'middle-cases',
    lesson: 'image-pipeline',
    kind: 'predict',
    prompt:
      'Worker xử lý ảnh đọc từ một classic queue của RabbitMQ (manual ack, prefetch 10, không cấu hình dead-letter). Một ảnh hỏng làm thư viện native segfault, tiến trình worker chết ngay. Có 4 worker. Điều gì xảy ra?',
    options: [
      {
        text: 'RabbitMQ tự chuyển message sang dead-letter sau 3 lần thất bại, các worker khác chạy bình thường.',
        why: 'Classic queue không có giới hạn số lần giao, và ở đây cũng không cấu hình dead-letter. Không có gì tự cô lập message.',
      },
      {
        text: 'Message được giao lại cho worker khác, làm nó chết tiếp; lần lượt cả 4 worker crash loop, 9 message khác đang prefetch của mỗi worker cũng bị giao lại, hàng đợi gần như đứng.',
        correct: true,
        why: 'Kết nối đứt nên mọi message chưa ack quay lại queue. Không đếm số lần giao thì message độc đi vòng quanh, mỗi vòng giết một worker. Cần delivery-limit (quorum queue) và DLQ.',
      },
      {
        text: 'Message bị mất vì worker chết trước khi kịp xử lý xong.',
        why: 'Manual ack nghĩa là message chưa ack sẽ được giao lại khi kết nối đứt; at-least-once không làm mất message.',
      },
      {
        text: 'Message bị đẩy xuống cuối hàng đợi, các ảnh khác vẫn được xử lý, chỉ chậm đi một chút.',
        why: 'Message requeue quay về gần vị trí cũ, và dù ở đâu thì mỗi lần được giao nó vẫn giết một worker cùng các message đang xử lý dở của worker đó.',
      },
    ],
  },
];
