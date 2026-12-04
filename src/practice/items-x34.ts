import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x34). */
export const ITEMS_X34: PracticeItem[] = [
  /* ================= video-streaming ================= */
  {
    id: 'design.video-upload-through-api',
    phase: 'design',
    lesson: 'video-streaming',
    kind: 'debug',
    prompt:
      'Nền tảng video cho phép tải file tới 4 GB. Upload đi qua API: client POST cả file tới Node.js, API stream tiếp sang S3. Giờ cao điểm API timeout hàng loạt, CPU thấp nhưng băng thông card mạng API đầy, người dùng 4G kêu rớt ở 80–90% là phải làm lại từ đầu. Cách sửa đúng gốc là gì?',
    options: [
      {
        text: 'Tăng timeout của load balancer lên 1 giờ và thêm máy API',
        why: 'Giảm triệu chứng nhưng vẫn đẩy toàn bộ byte video qua API (gấp đôi băng thông: vào API rồi ra S3), và rớt mạng vẫn làm lại từ đầu.',
      },
      {
        text: 'Cho client nén file trước khi gửi',
        why: 'Video đã được nén bằng codec; nén thêm gần như không giảm byte, lại tốn CPU điện thoại.',
      },
      {
        text: 'API tạo multipart upload và ký presigned URL cho từng phần; client PUT thẳng lên S3, chỉ gửi lại phần lỗi rồi gọi complete',
        correct: true,
        why: 'Byte không qua API nữa nên API chỉ còn điều phối. Chia phần 64 MB cho phép thử lại từng phần và tiếp tục bằng ListParts sau khi rớt mạng.',
      },
      {
        text: 'Chuyển API sang Go cho nhanh hơn Node.js',
        why: 'CPU đang thấp; nút cổ chai là băng thông và thiết kế upload một request, không phải ngôn ngữ.',
      },
    ],
  },
  {
    id: 'design.video-segment-length',
    phase: 'design',
    lesson: 'video-streaming',
    kind: 'tradeoff',
    prompt:
      'Đội player đề xuất giảm độ dài đoạn HLS từ 6 giây xuống 1 giây "để đổi chất lượng nhanh hơn" cho toàn bộ kho video VOD. Hệ quả đáng lo nhất là gì?',
    options: [
      {
        text: 'Player không còn hỗ trợ adaptive bitrate',
        why: 'ABR hoạt động với mọi độ dài đoạn; đoạn ngắn còn giúp đổi chất lượng nhanh hơn.',
      },
      {
        text: 'Số request và số file tăng ~6 lần, keyframe dày hơn làm nén kém, chi phí CDN/origin và object storage tăng',
        correct: true,
        why: 'Mỗi đoạn là một request và một object; keyframe mỗi giây tốn bitrate. Đoạn 1–2 s hợp với livestream độ trễ thấp, VOD thường chọn 4–6 s.',
      },
      {
        text: 'Thời gian khởi động phát tăng lên',
        why: 'Ngược lại: đoạn ngắn thì đoạn đầu nhỏ, khởi động nhanh hơn.',
      },
      {
        text: 'CDN không cache được đoạn dưới 2 giây',
        why: 'CDN cache theo URL và header, không quan tâm độ dài nội dung video.',
      },
    ],
  },
  {
    id: 'design.video-transcode-properties',
    phase: 'design',
    lesson: 'video-streaming',
    kind: 'multi',
    prompt: 'Pipeline transcode chia video thành task (đoạn 6 s, rendition) chạy song song trên hàng trăm worker. Chọn TẤT CẢ yêu cầu cần thiết để hệ thống đúng.',
    options: [
      {
        text: 'Keyframe đặt đều và giống nhau ở mọi rendition (vd -g 60 -sc_threshold 0)',
        correct: true,
        why: 'Ranh giới đoạn phải trùng nhau giữa các rendition thì player mới đổi chất lượng giữa hai đoạn mà không giật.',
      },
      {
        text: 'Tên file đầu ra cố định theo (video, đoạn, rendition)',
        correct: true,
        why: 'Task có thể chạy hai lần (worker chết sau khi ghi nhưng trước khi ack). Tên cố định làm việc chạy lại chỉ ghi đè, không sinh rác.',
      },
      {
        text: 'master.m3u8 được ghi sau cùng, khi đủ mọi đoạn',
        correct: true,
        why: 'Ghi sớm thì player có thể thấy playlist trỏ tới đoạn chưa tồn tại và gặp 404.',
      },
      {
        text: 'Mỗi video phải do đúng một worker xử lý để tránh tranh chấp',
        why: 'Đó là cách tuần tự; cả mục đích của chia task là nhiều worker cùng làm một video.',
      },
      {
        text: 'Task phải chạy theo đúng thứ tự đoạn 0, 1, 2…',
        why: 'Các đoạn độc lập; thứ tự chỉ cần ở playlist. Ép thứ tự làm mất lợi ích song song.',
      },
    ],
  },
  {
    id: 'design.video-upload-to-play-order',
    phase: 'design',
    lesson: 'video-streaming',
    kind: 'order',
    prompt: 'Xếp các bước từ lúc người dùng bấm "Tải lên" tới lúc người khác xem được video.',
    steps: [
      'API tạo multipart upload và trả presigned URL cho từng phần',
      'Client PUT các phần thẳng lên object storage, nhận ETag',
      'Client gọi complete, API ghép phần và đẩy job vào hàng đợi transcode',
      'Worker transcode từng (đoạn, rendition) và ghi file .ts',
      'Ghi media playlist và master playlist, đặt status = ready',
      'Player tải master.m3u8 qua CDN và chọn rendition theo băng thông',
    ],
    explain:
      'Cần uploadId trước khi ký URL; phải có đủ ETag mới complete được; job chỉ phát sau khi object gốc tồn tại; playlist ghi sau khi đủ đoạn; người xem chỉ thấy video khi status = ready.',
  },
  {
    id: 'design.video-peak-egress',
    phase: 'design',
    lesson: 'video-streaming',
    kind: 'estimate',
    prompt:
      'Nền tảng có 20 triệu lượt xem/ngày, mỗi lượt xem trung bình 4 phút ở bitrate trung bình 2.5 Mbps. Giờ cao điểm lưu lượng gấp 3 lần trung bình. Băng thông phát ra giờ cao điểm khoảng bao nhiêu Gbps?',
    answer: 420,
    unit: 'Gbps',
    solution:
      'Byte mỗi lượt: 2.5 Mbps × 240 s ÷ 8 = 75 MB. Mỗi ngày: 20 triệu × 75 MB = 1.5 PB. Trung bình: 1.5e15 × 8 bit ÷ 86 400 s ≈ 139 Gbps. Cao điểm ×3 ≈ 420 Gbps. Con số này là lý do bắt buộc phải có CDN.',
  },
  {
    id: 'design.video-abr-review',
    phase: 'design',
    lesson: 'video-streaming',
    kind: 'review',
    prompt:
      'Review đoạn code chọn chất lượng của một player tự viết (TypeScript). ladder sắp tăng dần theo kbps. Mục tiêu: khởi động nhanh, ít đứng hình. Đánh dấu các dòng có lỗi.',
    lines: [
      'const ladder = [{ h: 240, kbps: 400 }, { h: 360, kbps: 800 }, { h: 720, kbps: 2800 }, { h: 1080, kbps: 5000 }];',
      'let estKbps = 0;',
      'function pick(bufferSec: number) {',
      '  if (estKbps === 0) return ladder[ladder.length - 1];',
      '  const safe = estKbps * 1.2;',
      '  const ok = ladder.filter((l) => l.kbps <= safe);',
      '  const best = ok.length ? ok[ok.length - 1] : ladder[0];',
      '  if (bufferSec < 4) return ladder[0];',
      '  return best;',
      '}',
      'function onFragLoaded(bytes: number, ms: number) {',
      '  const kbps = (bytes * 8) / ms;',
      '  estKbps = estKbps ? 0.7 * estKbps + 0.3 * kbps : kbps;',
      '}',
    ],
    bugs: [
      {
        line: 4,
        why: 'Chưa đo được mạng mà đã chọn 1080p: đoạn đầu nặng nhất, khởi động chậm, mạng yếu thì đứng hình ngay. Nên bắt đầu ở mức thấp (360p).',
      },
      {
        line: 5,
        why: 'Hệ số an toàn phải nhỏ hơn 1 (vd 0.8). Nhân 1.2 nghĩa là chọn rendition nặng hơn băng thông đo được: buffer cạn dần chắc chắn.',
      },
    ],
    explain:
      'Khởi động ở rendition thấp, chọn bitrate ≤ ~80% thông lượng (EWMA), và khi buffer thấp thì hạ xuống ngay. Dòng 12 tính đúng kbps vì bytes × 8 / ms = bit/ms = kbps.',
  },
  {
    id: 'design.video-viral-origin',
    phase: 'design',
    lesson: 'video-streaming',
    kind: 'debug',
    prompt:
      'Một video cũ bất ngờ viral: 2 triệu người mở trong 10 phút. Edge CDN báo MISS hàng loạt cho cùng vài đoạn đầu, origin S3 nhận hàng chục nghìn GET/s cho cùng một key và bắt đầu trả 503 SlowDown. Biện pháp đúng nhất?',
    options: [
      {
        text: 'Giảm max-age của đoạn video để CDN làm mới thường xuyên hơn',
        why: 'Làm tệ hơn: TTL ngắn thì miss nhiều hơn. Đoạn VOD bất biến nên cache càng lâu càng tốt.',
      },
      {
        text: 'Bật origin shield và request coalescing (collapse forwarding) ở CDN',
        correct: true,
        why: 'Shield gom miss của mọi edge về một tầng; coalescing gộp các request trùng đang chờ thành một request tới origin. Origin chỉ thấy ~1 request mỗi đoạn.',
      },
      {
        text: 'Transcode lại video ra nhiều rendition hơn',
        why: 'Không liên quan; vấn đề là nhiều request trùng cùng lúc tới origin.',
      },
      {
        text: 'Chuyển video sang lớp lưu trữ lạnh để rẻ hơn',
        why: 'Kho lạnh đọc chậm và đắt theo request, ngược với nhu cầu lúc viral.',
      },
    ],
  },

  /* ================= web-crawler ================= */
  {
    id: 'design.crawler-fifo-politeness',
    phase: 'design',
    lesson: 'web-crawler',
    kind: 'debug',
    prompt:
      'Crawler 800 worker lấy URL từ một hàng đợi FIFO chung trong Redis. Sau khi nạp sitemap 200 000 URL của một shop, log đầy 429 và shop chặn cả dải IP; trong lúc đó các site khác gần như không được tải. Nguyên nhân gốc?',
    options: [
      {
        text: 'Redis quá chậm nên worker dồn request',
        why: 'Redis xử lý hàng trăm nghìn lệnh/s; tốc độ Redis không quyết định request bay vào host nào.',
      },
      {
        text: 'Thiếu robots.txt cache',
        why: 'Thiếu cache robots làm tăng request nhưng không giải thích việc 800 worker cùng đánh một host.',
      },
      {
        text: 'Timeout HTTP quá dài',
        why: 'Timeout dài giữ kết nối lâu, nhưng gốc rễ vẫn là không có giới hạn theo host.',
      },
      {
        text: 'Không có hàng đợi theo host: URL liền nhau cùng host bị nhiều worker lấy cùng lúc, không có giãn cách mỗi host',
        correct: true,
        why: 'Cần front queue (ưu tiên) + back queue theo host với nextAt, mỗi host chỉ một request tại một thời điểm. Hàng FIFO chung còn làm host khác bị bỏ đói.',
      },
    ],
  },
  {
    id: 'design.crawler-bloom-properties',
    phase: 'design',
    lesson: 'web-crawler',
    kind: 'multi',
    prompt: 'Crawler dùng Bloom filter 1% dương tính giả để kiểm tra "URL đã thấy chưa". Chọn TẤT CẢ phát biểu đúng.',
    options: [
      {
        text: 'Nếu Bloom trả "chưa thấy" thì URL chắc chắn chưa được thêm',
        correct: true,
        why: 'Có ít nhất một bit bằng 0 nghĩa là URL chưa từng được thêm: Bloom không có âm tính giả.',
      },
      {
        text: 'Khoảng 1% URL mới sẽ bị bỏ sót vì tưởng đã thấy',
        correct: true,
        why: 'Đó chính là dương tính giả; với crawler chấp nhận được vì trang quan trọng thường được link từ nhiều nơi.',
      },
      {
        text: 'Bloom filter chặn được bẫy lịch vô hạn',
        why: 'URL bẫy đều mới thật (/2027/01, /2027/02…), Bloom trả "chưa thấy" hết. Cần ngân sách theo host, giới hạn độ sâu.',
      },
      {
        text: 'Phải chuẩn hoá URL trước khi kiểm tra Bloom',
        correct: true,
        why: 'Không chuẩn hoá thì #fragment, utm_*, session id tạo ra nhiều "URL mới" cho cùng một trang.',
      },
      {
        text: 'Có thể xoá một URL khỏi Bloom để crawl lại',
        why: 'Bloom thường không xoá được (tắt bit có thể làm hỏng URL khác). Crawl lại dựa vào lịch next_crawl_at, không qua Bloom.',
      },
    ],
  },
  {
    id: 'design.crawler-bloom-size',
    phase: 'design',
    lesson: 'web-crawler',
    kind: 'estimate',
    prompt:
      'Crawler đã thấy 10 tỷ URL khác nhau. Bloom filter tối ưu với tỉ lệ dương tính giả 1% cần khoảng −ln(0.01)/(ln 2)² ≈ 9.6 bit mỗi phần tử. Bloom filter cần khoảng bao nhiêu GB RAM?',
    answer: 12,
    unit: 'GB',
    solution:
      '10 tỷ × 9.6 bit = 96 tỷ bit ÷ 8 = 12 tỷ byte ≈ 12 GB. So với hash set fingerprint 8 byte mỗi URL (80 GB) hoặc lưu URL đầy đủ (~1 TB), Bloom vừa RAM một máy; chia theo host thì mỗi node chỉ giữ phần của mình.',
  },
  {
    id: 'design.crawler-normalize-order',
    phase: 'design',
    lesson: 'web-crawler',
    kind: 'order',
    prompt: 'Một link vừa được parser tìm thấy trên trang. Xếp các bước xử lý tới khi nó được tải.',
    steps: [
      'Ghép href tương đối với URL trang thành URL tuyệt đối',
      'Chuẩn hoá: host viết thường, bỏ #fragment, utm_*, session id, sắp xếp query',
      'Kiểm tra Bloom filter "đã thấy chưa", nếu mới thì thêm vào',
      'Đưa vào hàng đợi ưu tiên theo độ quan trọng',
      'Router chuyển sang hàng đợi của host đó',
      'Host tới lượt (nextAt) và robots.txt cho phép thì fetcher tải',
    ],
    explain:
      'Phải có URL tuyệt đối mới chuẩn hoá được; chuẩn hoá trước khi hỏi Bloom để không lọt bản trùng; chỉ URL mới mới vào frontier; ưu tiên quyết định tải gì, hàng đợi host quyết định khi nào; robots kiểm tra ngay trước khi tải (luật có thể đổi).',
  },
  {
    id: 'design.crawler-scheduler-review',
    phase: 'design',
    lesson: 'web-crawler',
    kind: 'review',
    prompt:
      'Review vòng lặp worker của crawler (Go). f.Next() trả host đã tới lượt và lấy host đó ra khỏi heap; f.Release(q, d) đặt q.nextAt = now + d rồi đẩy lại vào heap. Đánh dấu các dòng có lỗi.',
    lines: [
      'for {',
      '\tq, u, ok := f.Next()',
      '\tif !ok { time.Sleep(50 * time.Millisecond); continue }',
      '\trules, _ := robots.Fetch(ctx, "https://"+q.host+"/robots.txt") // tải mới mỗi URL',
      '\tif !rules.TestAgent(u, "CodeTraceBot") { f.Release(q, 0); continue }',
      '\tstart := time.Now()',
      '\tresp, err := http.Get(u)',
      '\ttook := time.Since(start)',
      '\tdelay := max(time.Second, 10*took, rules.CrawlDelay)',
      '\tif err == nil && resp.StatusCode == 429 { delay = 5 * time.Minute }',
      '\tf.Release(q, delay)',
      '\tout <- Page{URL: u, Resp: resp, Err: err}',
      '}',
    ],
    bugs: [
      {
        line: 4,
        why: 'Tải robots.txt cho mỗi URL: gấp đôi số request vào site, và vô ích vì robots.txt hiếm khi đổi. Phải cache theo host (~24 giờ).',
      },
      {
        line: 7,
        why: 'http.Get dùng DefaultClient không có timeout: vài server treo giữ worker mãi mãi. Cần client có Timeout (vd 10 s) và giới hạn kích thước đọc.',
      },
    ],
    explain:
      'Cache robots theo host, dùng http.Client{Timeout: 10 * time.Second} với io.LimitReader cho body. Delay thích nghi và lùi 5 phút khi 429 là đúng; Release trước khi đẩy trang sang parser để host không bị giữ lâu.',
  },
  {
    id: 'design.crawler-shard-by-host',
    phase: 'design',
    lesson: 'web-crawler',
    kind: 'tradeoff',
    prompt: 'Mở rộng crawler từ 1 lên 16 node. Nên chia URL cho các node theo cách nào?',
    options: [
      {
        text: 'Round-robin từng URL để các node tải đều nhau',
        why: 'Nhiều node có thể cùng gọi một host; luật lịch sự phải phối hợp qua khoá phân tán, chậm và dễ sai.',
      },
      {
        text: 'Theo hash(host) trên vòng consistent hashing; link thuộc host của node khác được gửi theo lô',
        correct: true,
        why: 'Mỗi host thuộc đúng một node nên nextAt, robots cache, DNS cache, ngân sách bẫy đều cục bộ. Thêm node chỉ chuyển một phần host.',
      },
      {
        text: 'Theo hash(URL đầy đủ) để phân tán đều nhất',
        why: 'Đều tải nhưng các URL của cùng host rải khắp node: vi phạm lịch sự trừ khi có điều phối toàn cục.',
      },
      {
        text: 'Mỗi node crawl từ một seed khác nhau, không chia sẻ gì',
        why: 'Các node sẽ gặp lại nhau ở cùng host và tải trùng; không có tập URL đã thấy chung.',
      },
    ],
  },

  /* ================= metrics-tsdb ================= */
  {
    id: 'design.tsdb-cardinality-oom',
    phase: 'design',
    lesson: 'metrics-tsdb',
    kind: 'debug',
    prompt:
      'Sau một lần deploy, prometheus_tsdb_head_series tăng từ 3 triệu lên 25 triệu trong 6 giờ, ingester OOM, khởi động lại thì OOM tiếp khi phát lại WAL. Diff của lần deploy có dòng: httpRequests.labels(route, status, req.user.id).inc(). Nguyên nhân và cách xử lý đúng?',
    options: [
      {
        text: 'Scrape quá dày; tăng scrape interval từ 10 s lên 60 s',
        why: 'Ít điểm hơn nhưng số series (thứ chiếm RAM head và index) không đổi.',
      },
      {
        text: 'Nhãn user id làm bùng nổ cardinality; bỏ nhãn đó (labeldrop), đặt giới hạn series mỗi tenant, đưa chi tiết theo người dùng sang log/trace',
        correct: true,
        why: 'Mỗi user là một bộ nhãn mới, tức một series mới với RAM và index riêng. Giới hạn ở distributor bảo vệ cụm khỏi lỗi tương tự lần sau.',
      },
      {
        text: 'WAL bị hỏng; xoá WAL rồi khởi động lại',
        why: 'Xoá WAL làm mất dữ liệu gần nhất mà series vẫn tiếp tục đổ vào; OOM sẽ quay lại.',
      },
      {
        text: 'Nén Gorilla không hiệu quả với counter; chuyển sang lưu thô',
        why: 'Lưu thô làm tệ hơn gấp ~12 lần; nén không phải nguyên nhân.',
      },
    ],
  },
  {
    id: 'design.tsdb-compression-facts',
    phase: 'design',
    lesson: 'metrics-tsdb',
    kind: 'multi',
    prompt: 'Về nén Gorilla (delta-of-delta cho timestamp, XOR cho giá trị), chọn TẤT CẢ phát biểu đúng.',
    options: [
      {
        text: 'Scrape đều 10 s thì delta-of-delta bằng 0 và timestamp chỉ tốn 1 bit',
        correct: true,
        why: 'Delta luôn 10, delta của delta là 0, mã hoá bằng một bit 0.',
      },
      {
        text: 'Giá trị không đổi so với điểm trước chỉ tốn 1 bit',
        correct: true,
        why: 'XOR hai giá trị giống nhau bằng 0, ghi một bit 0.',
      },
      {
        text: 'Đọc một điểm bất kỳ ở giữa chunk không cần giải nén các điểm trước',
        why: 'Mỗi điểm mã hoá dựa trên điểm trước, nên phải giải nén tuần tự từ đầu chunk. Vì vậy chunk giới hạn ~120 điểm.',
      },
      {
        text: 'Scrape bị trễ ngẫu nhiên (jitter) vài giây làm timestamp tốn nhiều bit hơn',
        correct: true,
        why: 'dod khác 0 phải ghi 9–12 bit hoặc hơn; jitter lớn làm tỉ lệ nén kém đi.',
      },
      {
        text: 'Nén XOR chỉ dùng được với số nguyên',
        why: 'XOR được thiết kế cho float64: XOR biểu diễn nhị phân IEEE 754 của hai giá trị gần nhau cho nhiều bit 0 ở đầu và cuối.',
      },
    ],
  },
  {
    id: 'design.tsdb-ingest-estimate',
    phase: 'design',
    lesson: 'metrics-tsdb',
    kind: 'estimate',
    prompt:
      '50 000 host, mỗi host 2 000 series, lấy mẫu mỗi 10 giây. Mỗi điểm sau nén tốn khoảng 1.3 byte. Giữ dữ liệu thô 15 ngày cần khoảng bao nhiêu TB (chưa tính bản sao)?',
    answer: 17,
    unit: 'TB',
    solution:
      '50 000 × 2 000 = 100 triệu series; ÷ 10 s = 10 triệu điểm/s. × 1.3 B = 13 MB/s × 86 400 ≈ 1.12 TB/ngày. × 15 ngày ≈ 17 TB. Không nén (16 B/điểm) sẽ là ~207 TB; RF 3 nhân thêm 3 ở tầng ingester, còn block trên object storage thường chỉ giữ một bản sau khi khử trùng.',
  },
  {
    id: 'design.tsdb-write-path-order',
    phase: 'design',
    lesson: 'metrics-tsdb',
    kind: 'order',
    prompt: 'Xếp hành trình của một điểm metric từ lúc được đo tới lúc nằm trong bản rollup 1 giờ.',
    steps: [
      'Agent scrape /metrics của app trên host',
      'Agent gom lô và remote_write lên distributor',
      'Distributor băm series, gửi tới 3 ingester',
      'Ingester ghi WAL và nối điểm vào chunk trong head',
      'Head 2 giờ được cắt thành block bất biến lên object storage',
      'Compactor gộp block và tạo rollup 5 phút / 1 giờ',
    ],
    explain:
      'Đo trước, gửi sau; distributor phải chọn ingester trước khi ghi; WAL + head là nơi điểm sống 2 giờ đầu; chỉ block đã cắt mới được compactor gộp và downsample.',
  },
  {
    id: 'design.tsdb-relabel-review',
    phase: 'design',
    lesson: 'metrics-tsdb',
    kind: 'review',
    prompt:
      'Review cấu hình scrape và luật downsample của một team. Mục tiêu: chặn nhãn cardinality cao, dashboard 30 ngày nhanh, cảnh báo không bỏ sót đỉnh. Đánh dấu các dòng có lỗi.',
    lines: [
      'scrape_configs:',
      '  - job_name: cart',
      '    scrape_interval: 10s',
      '    sample_limit: 0',
      '    metric_relabel_configs:',
      '      - action: labeldrop',
      '        regex: request_id|session_id',
      '    static_configs:',
      '      - targets: ["cart-1:9102", "cart-2:9102"]',
      'downsample:',
      '  - resolution: 5m',
      '    aggregates: [avg]',
      '    retention: 90d',
      '  - resolution: 1h',
      '    aggregates: [min, max, sum, count]',
      '    retention: 365d',
    ],
    bugs: [
      {
        line: 4,
        why: 'sample_limit: 0 nghĩa là không giới hạn: một target lỗi có thể đẩy hàng triệu series. Nên đặt giới hạn (vd 50 000) để từ chối lần scrape vượt ngưỡng.',
      },
      {
        line: 7,
        why: 'Thiếu user_id, thứ đang được app gắn vào http_requests_total: nhãn cardinality cao nguy hiểm nhất vẫn lọt qua.',
      },
      {
        line: 12,
        why: 'Rollup 5 phút chỉ giữ avg: đỉnh CPU 100% trong 30 giây biến mất, không vẽ được max và không tính lại được sum/count chính xác.',
      },
    ],
    explain:
      'Đặt sample_limit hợp lý, thêm user_id vào labeldrop, và rollup nào cũng giữ min/max/sum/count như dòng 15. Cảnh báo nên chạy trên dữ liệu thô gần đây, không trên rollup.',
  },
  {
    id: 'design.tsdb-long-range-query',
    phase: 'design',
    lesson: 'metrics-tsdb',
    kind: 'tradeoff',
    prompt:
      'Dashboard "tỉ lệ lỗi 30 ngày" trên 1 000 series mất 4 giây mỗi lần refresh và làm CPU querier tăng vọt khi cả team mở cùng lúc. Cách cải thiện phù hợp nhất?',
    options: [
      {
        text: 'Đọc bản downsample 1 giờ cho khoảng dài và tính trước biểu thức bằng recording rule',
        correct: true,
        why: '30 ngày trên màn hình ~1 500 pixel chỉ cần độ phân giải ~30 phút: rollup 1 giờ giảm từ 259 triệu xuống 720 nghìn điểm; recording rule biến truy vấn nặng thành đọc sẵn.',
      },
      {
        text: 'Tăng RAM cho querier để giữ toàn bộ dữ liệu 30 ngày trong bộ nhớ',
        why: 'Vẫn phải giải nén và tính trên 259 triệu điểm mỗi lần; chỉ bớt I/O, không bớt CPU.',
      },
      {
        text: 'Giảm scrape interval xuống 60 s cho mọi metric',
        why: 'Mất chi tiết cho cả dashboard sự cố và cảnh báo, trong khi rollup giải quyết đúng chỗ.',
      },
      {
        text: 'Chuyển metrics sang PostgreSQL để dùng index B-tree',
        why: 'Một dòng mỗi điểm ở 10 triệu điểm/s là không khả thi; B-tree không giúp tính toán trên hàng trăm triệu điểm.',
      },
    ],
  },
];
