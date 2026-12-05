import type { PracticeItem } from './types';

/** Câu luyện tập Redis Cluster (nhóm x40): failover, hot key & big key. */
export const ITEMS_X40: PracticeItem[] = [
  /* ================= redis-cluster-failover ================= */
  {
    id: 'data-scale.redis-failover-downtime',
    phase: 'data-scale',
    lesson: 'redis-cluster-failover',
    kind: 'predict',
    prompt:
      'Redis Cluster 3 master, mỗi master 1 replica khoẻ, cluster-node-timeout 15000. Máy chủ của master A1 mất điện đột ngột. Khoảng bao lâu sau thì lệnh ghi vào các slot của A1 thành công trở lại?',
    options: [
      {
        text: 'Dưới 1 giây, vì replica phát hiện ngay khi mất kết nối replication',
        why: 'Không có cơ chế phát hiện tức thì. Replica và các master phải chờ hết node-timeout không nhận được PONG mới coi là PFAIL.',
      },
      {
        text: 'Khoảng 16–17 giây: 15 s node-timeout, lan tin FAIL, chờ 0,5–1 s rồi bầu chọn',
        correct: true,
        why: 'PFAIL sau node-timeout, FAIL khi đa số master đồng ý, replica chờ 500 ms + random(0–500) + rank × 1000 rồi xin phiếu. Gần như toàn bộ thời gian là node-timeout.',
      },
      {
        text: 'Khoảng 30 giây, vì cần 2 × node-timeout để gom báo cáo',
        why: '2 × node-timeout là thời hạn hiệu lực của báo cáo PFAIL, không phải thời gian phải chờ. Báo cáo của các master đến gần như cùng lúc ngay sau 15 s.',
      },
      {
        text: 'Không bao giờ, cho tới khi A1 được bật lại',
        why: 'Đó là trường hợp master không có replica. Ở đây A2 khoẻ và có đa số master (B1, C1) bỏ phiếu.',
      },
    ],
  },
  {
    id: 'data-scale.redis-failover-lost-order',
    phase: 'data-scale',
    lesson: 'redis-cluster-failover',
    kind: 'debug',
    prompt:
      'Khách báo đã thấy "đặt hàng thành công" nhưng sáng ra đơn biến mất. Redis là nơi lưu đơn tạm trước khi đồng bộ sang DB. Log dưới đây. Nguyên nhân gốc?',
    code: `02:12:51.904 api   SET order:88123 → OK (10.0.0.11:7000)
02:12:51.906 api   POST /checkout 201 order=88123
02:12:52.010 infra 10.0.0.11 mất điện
02:13:07.640 7003  Failover election won for epoch 7.
02:21:40.118 7000  Full resync from master: 10.0.0.14:7003
02:30:00.000 cs    GET order:88123 → (nil)`,
    options: [
      {
        text: 'appendfsync everysec làm mất tối đa 1 giây dữ liệu trên đĩa của 7000',
        why: 'Dù AOF của 7000 có đủ dữ liệu, khi quay lại nó là replica và phải FULLRESYNC từ 7003, xoá sạch dữ liệu của mình. AOF không phải chỗ mất.',
      },
      {
        text: 'Key bị đuổi do maxmemory-policy allkeys-lru',
        why: 'Key vừa ghi là key mới dùng gần nhất, ứng viên cuối cùng để bị đuổi; và mốc thời gian trùng khít với failover.',
      },
      {
        text: 'Client gửi lệnh nhầm node nên nhận MOVED và ghi thất bại',
        why: 'Log cho thấy 7000 trả OK. MOVED là lỗi trả về ngay, client không thể nhận OK.',
      },
      {
        text: 'Replication bất đồng bộ: 7000 trả OK nhưng chưa kịp gửi lệnh sang 7003 thì chết; 7003 lên master thiếu lệnh đó',
        correct: true,
        why: 'Khoảng 100 ms giữa OK và mất điện, lệnh chưa sang replica. Khi 7000 quay lại, offset vượt lịch sử của 7003 nên phải FULLRESYNC, bỏ luôn lệnh đó. Dữ liệu quan trọng cần WAIT hoặc nguồn sự thật là DB.',
      },
    ],
  },
  {
    id: 'data-scale.redis-failover-wait-facts',
    phase: 'data-scale',
    lesson: 'redis-cluster-failover',
    kind: 'multi',
    prompt: 'Về lệnh WAIT trong Redis Cluster, chọn TẤT CẢ nhận định đúng.',
    options: [
      {
        text: 'WAIT phải gửi tới master giữ key, trên cùng kết nối với lệnh ghi trước đó',
        correct: true,
        why: 'WAIT chờ các lệnh ghi đã gửi trên kết nối hiện tại. Gửi tới node khác hay kết nối khác trong pool thì nó chờ những lệnh không liên quan.',
      },
      {
        text: 'WAIT 1 100 trả 0 nghĩa là lệnh SET đã bị huỷ',
        why: 'WAIT không rollback. Dữ liệu vẫn nằm trên master, chỉ chưa có bản sao; app phải xử lý trạng thái "chưa chắc".',
      },
      {
        text: 'WAIT giảm nhưng không loại bỏ hoàn toàn khả năng mất write khi failover',
        correct: true,
        why: 'Với nhiều replica, failover vẫn có thể chọn replica chưa nhận lệnh (dù replica offset mới nhất được ưu tiên). Redis Cluster không đảm bảo strong consistency.',
      },
      {
        text: 'WAIT 1 trả 1 nghĩa là mọi replica của master đều đã có lệnh',
        why: 'Chỉ đảm bảo ít nhất 1 replica. Muốn tất cả thì numreplicas phải bằng số replica, và một replica chậm sẽ làm WAIT hết timeout.',
      },
      {
        text: 'Cái giá chính là thêm khoảng một vòng mạng giữa master và replica cho mỗi lệnh ghi quan trọng',
        correct: true,
        why: 'Master gửi REPLCONF GETACK và chờ replica trả offset: cùng datacenter thường thêm 0,3–1 ms.',
      },
    ],
  },
  {
    id: 'data-scale.redis-failover-partition-window',
    phase: 'data-scale',
    lesson: 'redis-cluster-failover',
    kind: 'multi',
    prompt:
      'Master A1 thường bị cô lập cùng vài pod app ở phía thiểu số khi switch rack hỏng, và các lệnh ghi trong lúc đó bị mất khi mạng hồi phục. Biện pháp nào THẬT SỰ thu hẹp lượng dữ liệu mất? Chọn tất cả.',
    options: [
      {
        text: 'min-replicas-to-write 1 với min-replicas-max-lag 5 (nhỏ hơn node-timeout)',
        correct: true,
        why: 'A1 không nhận ACK từ replica quá 5 giây thì trả -NOREPLICAS, nên ngừng nhận ghi sớm hơn mốc node-timeout 15 s.',
      },
      {
        text: 'Giảm cluster-node-timeout, chấp nhận rủi ro failover nhầm',
        correct: true,
        why: 'Master thiểu số tự ngừng ghi sau node-timeout không thấy đa số; timeout ngắn hơn thì cửa sổ ngắn hơn. Đánh đổi: mạng chập chờn, fork lâu dễ gây failover nhầm.',
      },
      {
        text: 'Đặt cluster-require-full-coverage no',
        why: 'Tham số này quyết định cụm có phục vụ khi thiếu slot hay không; không ảnh hưởng việc master bị cô lập nhận ghi.',
      },
      {
        text: 'Tăng repl-backlog-size lên 1 GB',
        why: 'Backlog lớn giúp replica nối lại bằng PSYNC thay vì FULLRESYNC; không giữ lại được lệnh ghi của master cũ khi nó bị hạ thành replica.',
      },
      {
        text: 'Dùng WAIT 1 100 sau lệnh ghi quan trọng và không báo thành công khi WAIT trả 0',
        correct: true,
        why: 'Ở phía thiểu số A1 không thấy replica, WAIT trả 0: app biết lệnh chưa có bản sao và không hứa với khách.',
      },
      {
        text: 'Đổi appendfsync sang always',
        why: 'Ghi đĩa từng lệnh chỉ bảo vệ khi chính A1 khởi động lại. Khi mạng hồi phục, A1 thành replica và FULLRESYNC, dữ liệu trên đĩa của nó bị thay.',
      },
    ],
  },
  {
    id: 'data-scale.redis-failover-sequence',
    phase: 'data-scale',
    lesson: 'redis-cluster-failover',
    kind: 'order',
    prompt: 'Master A1 chết, replica A2 khoẻ. Xếp các sự kiện theo đúng thứ tự.',
    steps: [
      'Các node gửi PING tới A1 mà không nhận được PONG',
      'Hết cluster-node-timeout, B1 đặt cờ PFAIL cho A1',
      'Đa số master báo PFAIL, A1 bị đánh dấu FAIL và tin FAIL lan khắp cụm',
      'A2 chờ 500 ms + ngẫu nhiên + rank × 1000 ms',
      'A2 tăng currentEpoch và nhận phiếu đồng ý từ đa số master',
      'A2 nhận configEpoch mới, thành master và giữ slot của A1',
      'Client nhận MOVED hoặc đọc lại CLUSTER SLOTS rồi gửi lệnh tới A2',
    ],
    explain:
      'PFAIL là ý kiến riêng sau node-timeout; FAIL cần đa số master. Chỉ khi master FAIL replica mới chờ theo rank (offset mới nhất đi trước), xin phiếu với epoch mới, rồi công bố cấu hình. Client là bên cuối cùng biết, qua MOVED hoặc làm mới topology.',
  },
  {
    id: 'data-scale.redis-failover-review-config',
    phase: 'data-scale',
    lesson: 'redis-cluster-failover',
    kind: 'review',
    prompt:
      'Review cấu hình và ghi chú triển khai cho Redis Cluster lưu đơn hàng tạm (production, 3 master × 1 replica). Yêu cầu: master bị cô lập không được nhận ghi lâu, đơn đã báo thành công phải có bản sao. Đánh dấu các dòng có lỗi.',
    lines: [
      'cluster-enabled yes',
      'cluster-node-timeout 15000',
      'cluster-require-full-coverage yes',
      'min-replicas-to-write 1',
      'min-replicas-max-lag 60',
      'appendonly yes',
      'appendfsync everysec',
      '# app: sau SET order:* gửi WAIT 1 100 qua kết nối tới một node ngẫu nhiên',
      '# app: WAIT trả 0 → trả lỗi "thanh toán thất bại", cho khách đặt lại',
      '# app: WAIT trả 1 → báo "đặt hàng thành công"',
      '# triển khai: master A1 và replica A2 chạy trên cùng một máy vật lý',
    ],
    bugs: [
      {
        line: 5,
        why: 'Lag 60 s lớn hơn node-timeout 15 s: master bị cô lập tự ngừng vì node-timeout trước, min-replicas không giúp gì. Đặt nhỏ hơn node-timeout, vd 5.',
      },
      {
        line: 8,
        why: 'WAIT chỉ tính lệnh ghi trên cùng kết nối, cùng master. Gửi tới node ngẫu nhiên thì kết quả vô nghĩa; phải dùng kết nối của master giữ slot của key.',
      },
      {
        line: 9,
        why: 'WAIT trả 0 không có nghĩa SET thất bại: đơn vẫn nằm trên master. Báo thất bại rồi cho đặt lại dễ sinh đơn trùng; nên trả "đang xử lý" và đối soát.',
      },
      {
        line: 11,
        why: 'Máy đó chết thì cả master lẫn replica cùng chết: không ai để failover. Master và replica phải ở khác máy, tốt nhất khác AZ.',
      },
    ],
    explain:
      'Sửa: min-replicas-max-lag 5; SET + WAIT trên kết nối của master giữ key (pipeline theo slot); WAIT 0 → 202 "đang xử lý" + outbox đối soát; dùng anti-affinity để replica nằm khác máy/AZ với master.',
  },
  {
    id: 'data-scale.redis-failover-orphan-cache',
    phase: 'data-scale',
    lesson: 'redis-cluster-failover',
    kind: 'tradeoff',
    prompt:
      'Redis Cluster dùng làm cache trang sản phẩm (miss thì đọc DB). Replica của master C1 hỏng phần cứng, phải 2 ngày mới có máy thay, và không còn replica dư để chuyển sang. Trong lúc chờ, cấu hình nào giảm ảnh hưởng nhiều nhất nếu C1 cũng chết?',
    options: [
      {
        text: 'cluster-require-full-coverage no, để A1 và B1 tiếp tục phục vụ slot của mình',
        correct: true,
        why: 'Với cache, mất 1/3 slot nghĩa là 1/3 request đi DB; còn hơn để mặc định yes khiến cả cụm trả CLUSTERDOWN The cluster is down.',
      },
      {
        text: 'Giữ cluster-require-full-coverage yes để dữ liệu luôn nhất quán',
        why: 'Với cache, "nhất quán" ở đây nghĩa là toàn bộ trang sản phẩm đổ về DB cùng lúc khi C1 chết. Lựa chọn yes hợp với dữ liệu có ràng buộc giữa các key, không hợp với cache.',
      },
      {
        text: 'Tăng cluster-node-timeout lên 60000 để C1 lâu bị đánh dấu FAIL hơn',
        why: 'Chỉ làm chậm việc phát hiện; C1 chết thật thì slot của nó vẫn không ai phục vụ, chỉ là lỗi timeout thay vì CLUSTERDOWN.',
      },
      {
        text: 'Đổi appendfsync sang always trên C1',
        why: 'Giúp C1 khởi động lại ít mất dữ liệu hơn, nhưng với cache điều đó không quan trọng; nó không giữ cụm phục vụ khi C1 đang chết.',
      },
    ],
  },

  /* ================= redis-cluster-hotkey ================= */
  {
    id: 'data-scale.redis-hotkey-one-shard',
    phase: 'data-scale',
    lesson: 'redis-cluster-hotkey',
    kind: 'debug',
    prompt:
      '12:00 mở flash sale. Cụm Redis 3 master, số key mỗi shard gần bằng nhau. Team đề xuất thêm 3 master ngay. Dựa vào số liệu, chẩn đoán và hướng xử lý đúng?',
    code: `shard  instantaneous_ops_per_sec  CPU   p99
A      99812                      100%  910 ms
B      18240                      18%   0.4 ms
C      17905                      17%   0.4 ms
api: redis: i/o timeout (stock:sku9, session:7f1…)`,
    options: [
      {
        text: 'Cụm thiếu năng lực chung; thêm 3 master và rebalance',
        why: 'Tổng tải chưa tới 50% năng lực 3 shard. Thêm máy chỉ chuyển slot nóng sang master khác, master đó vẫn 100%.',
      },
      {
        text: 'Hot key: một key (nhiều khả năng stock:sku9) dồn vào A; xác định bằng metric client hoặc --hotkeys rồi xử lý ở app (cache cục bộ, tách key)',
        correct: true,
        why: 'Một shard nóng, các shard khác mát, số key đều: dấu hiệu kinh điển của hot key. Một key thuộc một slot, một master, một thread.',
      },
      {
        text: 'Slot phân bố lệch sau resharding; chạy redis-cli --cluster rebalance',
        why: 'Đề bài cho số key mỗi shard gần bằng nhau; rebalance theo số slot không chia nhỏ được tải của một key.',
      },
      {
        text: 'Mạng của máy A bão hoà; chuyển A sang máy có card mạng nhanh hơn',
        why: 'Mạng bão hoà không làm CPU của tiến trình Redis lên 100%; ở đây thread xử lý lệnh của A đang kín.',
      },
    ],
  },
  {
    id: 'data-scale.redis-hotkey-lfu-required',
    phase: 'data-scale',
    lesson: 'redis-cluster-hotkey',
    kind: 'predict',
    prompt: 'Node đang chạy maxmemory-policy allkeys-lru. Bạn chạy `redis-cli -p 7000 --hotkeys`. Kết quả?',
    options: [
      {
        text: 'Liệt kê key theo thời gian nhàn rỗi (idle) tăng dần',
        why: '--hotkeys không dùng idle time của LRU; nó đọc bộ đếm tần suất OBJECT FREQ.',
      },
      {
        text: 'Chặn server như KEYS * cho tới khi quét xong',
        why: 'redis-cli quét bằng SCAN theo từng đợt, không chặn server một lần dài; vẫn nên thêm -i để giảm tải.',
      },
      {
        text: 'Báo lỗi "An LFU maxmemory policy is not selected, access frequency not tracked"',
        correct: true,
        why: 'Bộ đếm tần suất chỉ được duy trì khi policy là *-lfu. Phải CONFIG SET maxmemory-policy allkeys-lfu (cân nhắc ảnh hưởng tới eviction) rồi chờ bộ đếm phản ánh truy cập.',
      },
    ],
  },
  {
    id: 'data-scale.redis-hotkey-split-names',
    phase: 'data-scale',
    lesson: 'redis-cluster-hotkey',
    kind: 'multi',
    prompt:
      'Muốn tách tồn kho sku1 thành 8 key nằm ở NHIỀU slot khác nhau để chia tải ghi. Mẫu tên nào đạt mục tiêu? Chọn tất cả.',
    options: [
      {
        text: 'stock:sku1:{0} … stock:sku1:{7}',
        correct: true,
        why: 'Hash tag là 0–7, khác nhau giữa các bản, nên slot khác nhau (dù vẫn nên kiểm phân bố bằng CLUSTER KEYSLOT).',
      },
      {
        text: 'stock:{sku1}:0 … stock:{sku1}:7',
        why: 'Hash tag là sku1, giống nhau ở cả 8 key: cùng một slot, cùng một master. Tách mà như không.',
      },
      {
        text: 'stock:sku1:0 … stock:sku1:7 (không có ngoặc nhọn)',
        correct: true,
        why: 'Không có hash tag thì cả tên key được băm; 8 tên khác nhau cho 8 slot (gần như chắc chắn) khác nhau.',
      },
      {
        text: '{stock:sku1}:0 … {stock:sku1}:7',
        why: 'Hash tag stock:sku1 giống nhau ở cả 8 key nên dồn về một slot.',
      },
      {
        text: 'stock:{sku1-0} … stock:{sku1-7}',
        correct: true,
        why: 'Hash tag sku1-0 … sku1-7 khác nhau, nên các key rơi vào slot khác nhau.',
      },
    ],
  },
  {
    id: 'data-scale.redis-hotkey-response-order',
    phase: 'data-scale',
    lesson: 'redis-cluster-hotkey',
    kind: 'order',
    prompt: 'Đang flash sale, một shard Redis 100% CPU. Xếp các bước xử lý theo thứ tự hợp lý.',
    steps: [
      'Xác nhận chỉ một shard nóng: INFO stats và --latency trên từng master',
      'Tìm key nóng bằng metric phía client hoặc --hotkeys (bật LFU)',
      'Bật cache cục bộ TTL ngắn cho phần đọc của key đó qua feature flag',
      'Tách phần ghi thành N bucket, kiểm phân bố bằng CLUSTER KEYSLOT',
      'Theo dõi CPU từng shard và p99 sau mỗi thay đổi',
    ],
    explain:
      'Phân biệt hot key (một shard nóng) với thiếu năng lực chung trước; tìm đúng key rồi mới sửa. Cache cục bộ là thay đổi nhỏ, gỡ phần đọc ngay; tách key là thay đổi lớn hơn cho phần ghi. Mỗi bước đều phải đo lại.',
  },
  {
    id: 'data-scale.redis-hotkey-review-stock',
    phase: 'data-scale',
    lesson: 'redis-cluster-hotkey',
    kind: 'review',
    prompt:
      'Review code trang flash sale (ioredis Cluster, 20 pod, mỗi pod ~4.000 request/s xem kho). Tồn kho đã chia 8 bucket. Đánh dấu các dòng có lỗi.',
    lines: [
      'const COPIES = 8;',
      'const local = new LRUCache<string, number>({ max: 10_000, ttl: 1000 });',
      'export async function showStock(sku: string) {',
      '  const hit = local.get(sku);',
      '  if (hit !== undefined) return hit;',
      '  const n = await sumBuckets(sku); // 8 GET qua pipeline',
      '  local.set(sku, n);',
      '  return n;',
      '}',
      'export async function buy(sku: string) {',
      '  const i = Math.floor(Math.random() * COPIES);',
      '  const left = await cluster.decr(`stock:{${sku}}:${i}`);',
      '  return left >= 0;',
      '}',
    ],
    bugs: [
      {
        line: 6,
        why: 'Không gom request đồng thời: mỗi giây khi cache hết hạn, hàng nghìn request trong pod cùng gọi sumBuckets (8 GET mỗi lần). Cache cả Promise hoặc dùng single-flight.',
      },
      {
        line: 12,
        why: 'Hash tag {sku} làm cả 8 bucket cùng một slot, tải ghi vẫn dồn một master. Phải để phần khác nhau trong ngoặc: stock:sku1:{i}.',
      },
      {
        line: 13,
        why: 'DECR không kiểm còn hàng: bucket bị âm (tổng hiển thị sai), và bucket này hết là báo hết hàng dù bucket khác còn. Dùng Lua "còn > 0 mới DECR" và thử các bucket còn lại.',
      },
    ],
    explain:
      'Sửa: cache Promise trong LRU để gom request; key stock:${sku}:{${i}}; gọi script take.lua cho từng bucket, bắt đầu từ bucket ngẫu nhiên và thử lần lượt, cả 8 trả -1 mới là sold out.',
  },
  {
    id: 'data-scale.redis-bigkey-review-cleanup',
    phase: 'data-scale',
    lesson: 'redis-cluster-hotkey',
    kind: 'review',
    prompt:
      'Script dọn hash đơn hàng ngày cũ (8 triệu field, ~8 GB) chạy trên master production giữa giờ làm việc. Đánh dấu các dòng có lỗi.',
    lines: [
      '#!/bin/sh',
      'redis-cli -p 7001 CONFIG GET maxmemory-policy',
      "redis-cli -p 7001 KEYS 'sale:orders:*'",
      'redis-cli -p 7001 MEMORY USAGE sale:orders:20261205',
      'redis-cli -p 7001 HGETALL sale:orders:20261205 > backup.txt',
      'redis-cli -p 7001 DEL sale:orders:20261205',
      'redis-cli -p 7001 INFO memory | grep used_memory_human',
    ],
    bugs: [
      { line: 3, why: 'KEYS duyệt cả keyspace trong một lệnh, chặn thread chính khi có hàng triệu key. Dùng SCAN với MATCH (hoặc redis-cli --scan --pattern).' },
      {
        line: 5,
        why: 'HGETALL 8 triệu field chặn master nhiều giây và dựng reply nhiều GB trong output buffer. Sao lưu bằng HSCAN từng phần, hoặc từ file RDB / trên replica.',
      },
      { line: 6, why: 'DEL giải phóng 16 triệu cấp phát trên thread chính, chặn vài giây. Dùng UNLINK (hoặc bật lazyfree-lazy-user-del yes).' },
    ],
    explain:
      'MEMORY USAGE mặc định lấy mẫu nên rẻ; CONFIG GET và INFO vô hại. Bản an toàn: redis-cli --scan --pattern, HSCAN COUNT 1000 để sao lưu (hoặc dùng RDB), rồi UNLINK; theo dõi lazyfree_pending_objects.',
  },
  {
    id: 'data-scale.redis-hotkey-flags-key',
    phase: 'data-scale',
    lesson: 'redis-cluster-hotkey',
    kind: 'tradeoff',
    prompt:
      'Key config:flags (feature flag, 2 KB) được đọc ở MỌI request: 300k lần/giây, làm một shard quá tải. Flag đổi vài lần mỗi ngày và cần có hiệu lực trong 5 giây. Cách nào phù hợp nhất?',
    options: [
      {
        text: 'Tách thành 8 bản config:flags:{0..7}, đọc ngẫu nhiên một bản',
        why: 'Chia được tải nhưng Redis vẫn nhận 300k lệnh/s, và mỗi lần đổi flag phải ghi đủ 8 bản. Thừa phức tạp cho dữ liệu đổi vài lần một ngày.',
      },
      {
        text: 'Đọc từ replica bằng READONLY',
        why: 'Chia tải cho 1+R node nhưng vẫn là 300k lệnh/s qua mạng cho một giá trị gần như không đổi; không cần thiết.',
      },
      {
        text: 'Chuyển shard đó sang máy CPU mạnh hơn',
        why: 'Redis xử lý lệnh trên một thread; CPU mạnh hơn chỉ nhích năng lực một chút, không gỡ được nút thắt khi tải còn tăng.',
      },
      {
        text: 'Cache cục bộ trong mỗi pod, TTL ~3 giây (hoặc CLIENT TRACKING để Redis đẩy invalidate)',
        correct: true,
        why: 'Dữ liệu nhỏ, đọc cực nhiều, đổi hiếm và chịu được cũ vài giây: đúng trường hợp của cache cục bộ. Tải Redis từ 300k/s xuống vài chục lệnh/s.',
      },
    ],
  },
];
