import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x16). */
export const ITEMS_X16: PracticeItem[] = [
  /* ================= id-generation (scale) ================= */
  {
    id: 'scale.idgen-poller-skips-row',
    phase: 'scale',
    lesson: 'id-generation',
    kind: 'debug',
    prompt:
      'Outbox worker đẩy event sang Kafka bằng cách poll mỗi giây như dưới (id là bigint IDENTITY). Thỉnh thoảng một event không bao giờ được gửi, dù dòng đó vẫn nằm trong bảng outbox. Nguyên nhân là gì?',
    code: `SELECT id, payload FROM outbox
WHERE id > :last_id ORDER BY id LIMIT 500;
-- gửi xong: last_id = max(id) của lô vừa đọc

-- log
tx A: nextval = 9001, gọi cổng thanh toán (400 ms)...
tx B: nextval = 9002, COMMIT
poller: đọc được 9002, last_id = 9002
tx A: COMMIT 9001`,
    options: [
      {
        text: 'Sequence bị nhảy cóc sau crash nên một số id bị bỏ qua',
        why: 'Nhảy cóc chỉ tạo khoảng trống: không có dòng nào mang các id đó, nên không có gì để bỏ sót. Ở đây dòng 9001 có thật.',
      },
      {
        text: 'LIMIT 500 cắt mất dòng khi một giây có hơn 500 event',
        why: 'Lô sau tiếp tục từ id lớn nhất của lô trước, nên LIMIT chỉ làm chậm chứ không bỏ sót.',
      },
      {
        text: 'id được cấp lúc nextval chứ không lúc commit: 9001 commit sau khi poller đã đi qua 9002, nên nằm sau con trỏ mãi mãi',
        correct: true,
        why: 'Thứ tự id là thứ tự cấp số, không phải thứ tự hiển thị cho transaction khác. Sửa: đọc thay đổi qua WAL (CDC/Debezium), hoặc đánh dấu dòng đã gửi (sent_at) thay vì dùng con trỏ id, hoặc chỉ đọc tới các dòng cũ hơn một khoảng an toàn.',
      },
      {
        text: 'Mức cô lập READ COMMITTED làm poller đọc thấy dữ liệu chưa commit',
        why: 'READ COMMITTED không bao giờ đọc dữ liệu chưa commit. Vấn đề ngược lại: poller không thấy 9001 vì nó chưa commit, rồi bỏ qua nó sau đó.',
      },
    ],
  },
  {
    id: 'scale.idgen-snowflake-json',
    phase: 'scale',
    lesson: 'id-generation',
    kind: 'predict',
    prompt:
      'API trả đơn hàng với id Snowflake dạng số JSON. App React bấm "Xem chi tiết" gọi GET /orders/{id} lấy từ JSON. Điều gì xảy ra?',
    code: `// response
{ "id": 385610888503103489, "total": 199000 }

// frontend
const order = await res.json();
navigate(\`/orders/\${order.id}\`);`,
    options: [
      {
        text: 'Chạy đúng, vì JSON hỗ trợ số nguyên bất kỳ độ dài',
        why: 'Chuẩn JSON không giới hạn, nhưng JSON.parse của JavaScript đọc mọi số thành double 64 bit, chỉ chính xác tới 2^53 ≈ 9 × 10^15.',
      },
      {
        text: 'JSON.parse ném lỗi vì số quá lớn',
        why: 'Không có lỗi nào cả, và đó mới là phần nguy hiểm: số bị làm tròn âm thầm.',
      },
      {
        text: 'Số bị làm tròn về bội số gần nhất của 64 (385610888503103488), frontend gọi sai id: 404 hoặc tệ hơn là xem nhầm đơn khác',
        correct: true,
        why: 'Ở khoảng 2^58, khoảng cách giữa hai double liền kề là 64. Cách chuẩn: API trả id dạng chuỗi (Jackson ToStringSerializer, JsonNumberHandling.WriteAsString, tag json:",string" trong Go).',
      },
    ],
  },
  {
    id: 'scale.idgen-uuid-claims',
    phase: 'scale',
    lesson: 'id-generation',
    kind: 'multi',
    prompt:
      'Bảng orders trên PostgreSQL, 400 triệu dòng, 8 000 INSERT/giây. Đội đang cân nhắc đổi khoá chính từ UUIDv4 sang UUIDv7. Chọn TẤT CẢ nhận định đúng.',
    options: [
      {
        text: 'Với v7, INSERT mới dồn về mép phải index nên số full-page image sau mỗi checkpoint giảm mạnh, WAL nhỏ đi',
        correct: true,
        why: 'Khoá ngẫu nhiên chạm một trang khác nhau gần như mỗi INSERT, mỗi trang chạm lần đầu sau checkpoint ghi 8 KB. Khoá tăng dần dồn vào vài trang cuối.',
      },
      {
        text: 'v7 giảm một nửa kích thước index vì chỉ dùng 64 bit',
        why: 'UUIDv7 vẫn 128 bit, 16 byte như v4. Muốn 8 byte thì là bigint (sequence hoặc Snowflake).',
      },
      {
        text: 'Mật độ trang lá của index v4 thường quanh 70%, index v7 có thể giữ quanh 90%',
        correct: true,
        why: 'Chèn ngẫu nhiên gây split 50/50 liên tục; chèn tăng dần cho phép split mép phải giữ trang cũ đầy. Đo bằng pgstatindex().avg_leaf_density.',
      },
      {
        text: 'v7 làm lộ thời điểm tạo đơn cho ai có id',
        correct: true,
        why: '48 bit đầu là Unix ms, đọc được bằng uuid_extract_timestamp(). Cần giấu thì dùng mã công khai khác.',
      },
      {
        text: 'Khi NTP lùi đồng hồ, UUIDv7 có thể bị trùng như Snowflake',
        why: 'v7 còn 74 bit ngẫu nhiên phân biệt các id cùng mili-giây, nên đồng hồ lùi chỉ làm sai thứ tự, gần như không thể gây trùng.',
      },
    ],
  },
  {
    id: 'scale.idgen-review-snowflake',
    phase: 'scale',
    lesson: 'id-generation',
    kind: 'review',
    prompt:
      'Review bộ sinh Snowflake (Go) dùng chung cho mọi goroutine trong một instance. Layout: 41 bit ms | 10 bit worker | 12 bit sequence. Đánh dấu các dòng có lỗi.',
    lines: [
      'type Gen struct {',
      '    mu     sync.Mutex',
      '    worker int64',
      '    lastMs int64',
      '    seq    int64',
      '}',
      'func (g *Gen) Next() int64 {',
      '    now := time.Now().UnixMilli() - epoch',
      '    if now == g.lastMs {',
      '        g.seq = (g.seq + 1) & 4095',
      '    } else {',
      '        g.seq = 0',
      '    }',
      '    g.lastMs = now',
      '    return now<<22 | g.worker<<10 | g.seq',
      '}',
    ],
    bugs: [
      {
        line: 8,
        why: 'Đọc giờ và sửa lastMs/seq mà không khoá mu: hai goroutine cùng ms đọc cùng seq và trả cùng id. Cần g.mu.Lock(); defer g.mu.Unlock() ở đầu hàm.',
      },
      {
        line: 10,
        why: 'Khi seq quay về 0 trong cùng mili-giây (đã cấp đủ 4 096 id) thì phải chờ sang ms sau; ở đây cấp luôn id trùng với id đầu tiên của ms đó.',
      },
      {
        line: 11,
        why: 'Nhánh else gộp cả trường hợp now < lastMs (đồng hồ lùi): coi như ms mới, seq = 0, sinh lại đúng id đã cấp trước đó. Phải kiểm tra now < lastMs riêng: chờ nếu lùi ít, báo lỗi nếu lùi nhiều.',
      },
      {
        line: 15,
        why: 'Worker phải dịch 12 bit (nhường chỗ cho 12 bit sequence). Dịch 10 làm 2 bit thấp của worker chồng lên 2 bit cao của sequence: worker 1 seq 1024 trùng worker 2 seq 0.',
      },
    ],
    explain:
      'Bản đúng: khoá mutex; now < lastMs → chờ (≤ ngưỡng) hoặc trả lỗi; now == lastMs → seq++ và nếu seq quay về 0 thì chờ ms kế; ms mới → seq = 0; ghép now<<22 | worker<<12 | seq. Viết test sinh 1 triệu id từ 16 goroutine và kiểm tra không trùng.',
  },
  {
    id: 'scale.idgen-timestamp-bits',
    phase: 'scale',
    lesson: 'id-generation',
    kind: 'estimate',
    prompt:
      'Để có 12 bit worker (4 096 máy), bạn bớt phần thời gian của Snowflake từ 41 xuống 39 bit (đơn vị vẫn là mili-giây, epoch tự chọn). Bộ sinh dùng được bao nhiêu năm trước khi tràn?',
    answer: 17.4,
    unit: 'năm',
    tolerance: 1.3,
    solution:
      '2^39 ms = 2^9 × 2^30 ≈ 512 × 1,07 × 10^9 ≈ 5,5 × 10^11 ms = 5,5 × 10^8 giây. Một năm ≈ 3,15 × 10^7 giây → ~17,4 năm. (41 bit cho ~69,7 năm; mỗi bit bớt đi chia đôi thời hạn.) Epoch 2024 thì hết vào khoảng 2041: phải ghi rõ ngày hết hạn này trong tài liệu thiết kế.',
  },
  {
    id: 'scale.idgen-clock-back-order',
    phase: 'scale',
    lesson: 'id-generation',
    kind: 'order',
    prompt:
      'Instance api-1 dùng bộ sinh Snowflake có kiểm tra đồng hồ (chờ nếu lùi ≤ 10 ms). Sắp xếp các sự kiện khi chrony step đồng hồ lùi 5 ms.',
    steps: [
      'api-1 cấp id ở mili-giây T, lưu lastMs = T',
      'chrony step đồng hồ hệ thống lùi 5 ms',
      'Lời gọi Next() kế tiếp đọc now = T − 4, nhỏ hơn lastMs',
      'Độ lùi ≤ 10 ms nên bộ sinh đứng chờ thay vì báo lỗi',
      'Đồng hồ vượt qua T, bộ sinh coi là mili-giây mới và đặt seq = 0',
      'id mới được ghép và trả về, lớn hơn mọi id đã cấp',
    ],
    explain:
      'Chỉ khi đồng hồ đã vượt mốc lastMs thì mới an toàn cấp tiếp; nếu cấp ngay ở T − 4 với seq = 0, id có thể trùng id đã cấp 4 ms trước. Lùi nhiều hơn ngưỡng thì trả lỗi để load balancer rút instance ra.',
  },
  {
    id: 'scale.idgen-choose-strategy',
    phase: 'scale',
    lesson: 'id-generation',
    kind: 'open',
    prompt:
      'Service đơn hàng chạy 20 instance ở 2 region, PostgreSQL chia 8 shard theo user_id, id đơn xuất hiện trong URL công khai và trong event Kafka. Bạn chọn chiến lược sinh id nào cho khoá chính, và vì sao?',
    answer:
      'Không dùng sequence của DB: mỗi shard một sequence sẽ trùng nhau, và ghi xuyên region phải chạy về primary. Khoá chính nên là UUIDv7 (16 byte, tự sinh ở app, không cần cấp worker id, chèn vào mép phải index, không lộ số lượng) hoặc Snowflake nếu cần 8 byte và tải rất cao, kèm cơ chế lease worker id và xử lý đồng hồ lùi. Id phải sinh ở app trước khi ghi để gắn vào event outbox và làm khoá idempotency. Gửi ra ngoài dạng chuỗi; nếu không muốn lộ thời điểm tạo trong URL thì thêm một mã công khai riêng (UUIDv4 hoặc mã ngẫu nhiên). Dù chọn gì vẫn giữ ràng buộc PRIMARY KEY làm lưới an toàn và không dựa vào id để suy ra thứ tự commit.',
    points: [
      'Sequence mỗi shard không duy nhất toàn cục, và là nút thắt/độ trễ xuyên region',
      'UUIDv7 hoặc Snowflake: sinh ở app, tăng theo thời gian nên thân thiện với B+ tree',
      'Snowflake cần cấp worker id độc quyền và xử lý đồng hồ lùi; UUIDv7 thì không',
      'Gửi id dạng chuỗi qua JSON; cân nhắc mã công khai riêng nếu lo lộ thông tin',
      'Không dùng id làm thứ tự commit (CDC cho event, không poll theo id)',
    ],
  },

  /* ================= capacity-estimation (design) ================= */
  {
    id: 'design.capacity-bits-vs-bytes',
    phase: 'design',
    lesson: 'capacity-estimation',
    kind: 'debug',
    prompt:
      'Bản ước lượng cho dịch vụ ảnh ghi "băng thông ra trung bình 2 GB/s, đỉnh ×2". Đội hạ tầng trả lời: "Mỗi máy origin có card 10G, đặt 2 máy là dư". Sau khi ra mắt, origin nghẽn mạng ngay giờ cao điểm. Sai ở đâu?',
    options: [
      {
        text: 'Hệ số đỉnh ×2 quá thấp, đáng lẽ phải là ×5',
        why: 'Có thể đúng, nhưng kể cả ×2 thì phép so sánh đã sai từ gốc vì nhầm đơn vị.',
      },
      {
        text: 'Thiếu dự phòng N+2 cho máy origin',
        why: 'Dự phòng là cần, nhưng ngay cả khi cả 2 máy đều sống thì vẫn không đủ băng thông.',
      },
      {
        text: 'Card 10G là 10 gigabit/giây ≈ 1,25 GB/s; đỉnh 4 GB/s = 32 Gbps, cần ≥ 4 máy chỉ để chạy, chưa kể dự phòng. Đúng ra phải đặt CDN phía trước',
        correct: true,
        why: 'Nhầm bit/byte làm sai 8 lần. Băng thông ra cỡ GB/s là tín hiệu bắt buộc dùng CDN, origin chỉ phục vụ phần trượt cache.',
      },
      {
        text: 'Nên tính băng thông theo QPS ghi thay vì QPS đọc',
        why: 'Băng thông ra do lượt đọc quyết định (QPS đọc × cỡ trả về); ghi quyết định băng thông vào.',
      },
    ],
  },
  {
    id: 'design.capacity-peak-qps',
    phase: 'design',
    lesson: 'capacity-estimation',
    kind: 'estimate',
    prompt:
      'Ứng dụng giao đồ ăn có 50 triệu DAU, mỗi người gây ra trung bình 20 request API mỗi ngày, giờ ăn trưa và tối gắt gấp 3 lần trung bình. QPS đỉnh khoảng bao nhiêu?',
    answer: 30000,
    unit: 'QPS',
    tolerance: 2,
    solution:
      'Request/ngày = 5 × 10^7 × 20 = 10^9. QPS trung bình = 10^9 ÷ 10^5 = 10 000. QPS đỉnh = 10 000 × 3 = 30 000. (Dùng 86 400 cho ra ~11 600 trung bình, ~35 000 đỉnh: cùng bậc, cùng kết luận.)',
  },
  {
    id: 'design.capacity-storage-5y',
    phase: 'design',
    lesson: 'capacity-estimation',
    kind: 'estimate',
    prompt:
      'Dịch vụ lưu ảnh nhận 5 triệu ảnh mỗi ngày, mỗi ảnh lưu trung bình 2 MB (bản gốc nén + các cỡ). Giữ 5 năm, mỗi byte có 3 bản sao. Tổng dung lượng thô cần khoảng bao nhiêu PB?',
    answer: 55,
    unit: 'PB',
    tolerance: 2,
    solution:
      'Mỗi ngày: 5 × 10^6 × 2 MB = 10^13 B = 10 TB. 5 năm ≈ 1 800 ngày → 18 PB. × 3 bản sao ≈ 55 PB. (Object storage dùng erasure coding ~1,5× nên thực tế trả tiền cho ~27 PB, nhưng đó là việc của nhà cung cấp.)',
  },
  {
    id: 'design.capacity-review-sheet',
    phase: 'design',
    lesson: 'capacity-estimation',
    kind: 'review',
    prompt:
      'Một ứng viên trình bày sổ tính nháp cho ứng dụng chat. Đánh dấu các dòng sai (phép tính hoặc kết luận).',
    lines: [
      'DAU = 20 triệu; mỗi người gửi 50 tin/ngày',
      'tin/ngày = 20 triệu × 50 = 1 tỉ',
      'QPS ghi TB = 1 tỉ ÷ 10^5 = 10 nghìn/s',
      'QPS ghi đỉnh = 10 nghìn × 3 = 30 nghìn/s',
      'mỗi tin 200 B → lưu/ngày = 1 tỉ × 200 B = 200 GB',
      'lưu 5 năm = 200 GB × 365 = 73 TB',
      'băng thông ra = 30 nghìn/s × 200 B = 6 MB/s ≈ 6 Gbps',
      'cache tin gần đây: 20% × 200 GB = 40 GB → 1 node Redis',
      'DB: ghi đỉnh 30 nghìn/s → một PostgreSQL lớn là đủ',
      'kết nối đồng thời: 25% × 20 triệu = 5 triệu',
      'máy app: 30 nghìn ÷ 10 nghìn/máy = 3 máy',
    ],
    bugs: [
      { line: 6, why: '5 năm là ~1 800 ngày chứ không phải 365: 200 GB × 1 800 ≈ 360 TB, chưa nhân 3 bản sao (~1 PB thô).' },
      { line: 7, why: '6 MB/s = 48 Mbps, không phải 6 Gbps: nhầm byte và bit, sai hơn 100 lần.' },
      {
        line: 9,
        why: '30 nghìn ghi/s bền vững vượt mức an toàn của một PostgreSQL (~5 nghìn/s để lập kế hoạch): cần shard theo conversation_id hoặc store ghi ngang, có queue đệm.',
      },
      { line: 11, why: 'Thiếu dự phòng: cần ⌈30 nghìn ÷ 10 nghìn⌉ + 2 = 5 máy để mất một máy lúc deploy và một máy hỏng vẫn chịu được đỉnh.' },
    ],
    explain:
      'Các dòng 1–5, 8, 10 hợp lý. Sửa: lưu 5 năm ×1 800 rồi ×3; đổi byte sang bit bằng ×8; ghi đỉnh 30 nghìn/s dẫn tới quyết định shard/queue; số máy luôn N+2. Với chat còn phải tính gateway cho 5 triệu kết nối (~100 máy ở 50 nghìn kết nối/máy), thường là giới hạn lớn hơn QPS.',
  },
  {
    id: 'design.capacity-latency-numbers',
    phase: 'design',
    lesson: 'capacity-estimation',
    kind: 'multi',
    prompt: 'Chọn TẤT CẢ con số độ trễ đúng bậc độ lớn trên phần cứng hiện nay.',
    options: [
      { text: 'Đọc RAM ngẫu nhiên: ~100 ns', correct: true, why: 'Đúng bậc: vài chục tới ~100 ns, gấp ~100 lần L1.' },
      { text: 'SSD NVMe đọc ngẫu nhiên 4 KB: ~100 µs', correct: true, why: 'Đúng bậc: vài chục tới vài trăm µs, gấp ~1 000 lần RAM.' },
      {
        text: 'Round trip giữa hai máy trong cùng data center: ~50 ms',
        why: 'Sai 100 lần: cùng DC chỉ ~0,5 ms (thường 0,1–1 ms). 50 ms là cỡ round trip giữa hai thành phố xa.',
      },
      { text: 'Round trip xuyên lục địa: ~150 ms', correct: true, why: 'Giới hạn vật lý: ánh sáng trong cáp quang ~200 km/ms, cộng đường cáp vòng.' },
      { text: 'HDD seek: ~10 µs', why: 'Sai 1 000 lần: seek của đĩa quay ~5–10 ms, vì đầu đọc phải di chuyển cơ học.' },
    ],
  },
  {
    id: 'design.capacity-order-steps',
    phase: 'design',
    lesson: 'capacity-estimation',
    kind: 'order',
    prompt: 'Sắp xếp các bước ước lượng số máy app cho một hệ thống mới theo đúng thứ tự phụ thuộc.',
    steps: [
      'Nói giả định: DAU và số request mỗi người mỗi ngày',
      'Tính request/ngày = DAU × request/người/ngày',
      'Chia 10^5 để ra QPS trung bình',
      'Nhân hệ số đỉnh để ra QPS đỉnh',
      'Chia cho QPS một máy chịu được (đo bằng load test), làm tròn lên',
      'Cộng 2 máy dự phòng (N+2)',
    ],
    explain:
      'Mỗi bước dùng kết quả bước trước. Hệ số đỉnh áp lên QPS chứ không áp lên DAU; dự phòng cộng sau cùng trên số máy cần cho đỉnh, không phải cho trung bình.',
  },
  {
    id: 'design.capacity-interview-open',
    phase: 'design',
    lesson: 'capacity-estimation',
    kind: 'open',
    prompt:
      'Trong buổi phỏng vấn system design "thiết kế URL shortener cho 100 triệu DAU", bạn trình bày phần ước lượng thế nào và những con số nào dẫn tới quyết định kiến trúc?',
    answer:
      'Tôi nói giả định trước: mỗi người bấm ~10 link/ngày, tạo ~0,1 link/ngày, mỗi bản ghi ~500 B, đỉnh ×3. Đọc 10^9/ngày → ~10 nghìn QPS trung bình, ~30 nghìn đỉnh; ghi 10^7/ngày → ~100/s, đỉnh ~300/s. Tỉ lệ đọc:ghi 100:1 nên trọng tâm là đường đọc: cache-aside với Redis (20% × 10^9 × 500 B ≈ 100 GB, 2–3 node) gánh phần lớn redirect. Lưu 5 năm: 10^7 × 500 B × 1 800 ≈ 9 TB, ×3 ≈ 27 TB: một cụm PostgreSQL nhỏ hoặc vài shard là đủ, ghi ~300/s không cần shard vì tải. Mã base62 7 ký tự (3,5 × 10^12) dư cho 1,8 × 10^10 link. Máy app: 30 nghìn ÷ ~5 nghìn/máy + 2 ≈ 8 máy. Cuối cùng kiểm tra hợp lý và nói rõ kết quả nhạy nhất với tỉ lệ đọc:ghi.',
    points: [
      'Nêu giả định rõ ràng trước khi tính',
      'Tách đọc/ghi, ra QPS trung bình và đỉnh',
      'Lưu trữ 5 năm có nhân bản, và kiểm tra độ dài mã',
      'Cache cỡ bao nhiêu, bao nhiêu máy (N+2)',
      'Mỗi con số dẫn tới quyết định: đọc nặng → cache; ghi nhỏ → chưa cần shard',
    ],
  },
];
