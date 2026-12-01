import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x21). */
export const ITEMS_X21: PracticeItem[] = [
  /* ================= load-testing (observability) ================= */
  {
    id: 'observability.lt-closed-model-gc',
    phase: 'observability',
    lesson: 'load-testing',
    kind: 'debug',
    prompt:
      'Load test 60 s ở 300 req/s báo p99 = 52 ms, đạt SLO 250 ms. Lên production cùng tải, dashboard báo p99 = 1,9 s và log GC cho thấy một lần dừng ~2 s mỗi phút. Kịch bản k6 như dưới. Vì sao load test không thấy vấn đề?',
    code: `export const options = {
  scenarios: { load: { executor: "constant-vus", vus: 30, duration: "60s" } },
};
export default function () {
  http.get(\`\${BASE}/api/products/42\`);
  sleep(0.08);
}
// k6: http_reqs......: 17307  288/s
//     p(99)=52ms  p(99.9)=2.01s  max=2.03s`,
    options: [
      {
        text: 'Môi trường test không bật GC nên không có lần dừng nào',
        why: 'p(99.9) và max ≈ 2 s cho thấy lần dừng có xảy ra trong lúc test. Vấn đề là nó chỉ được đo trên rất ít request.',
      },
      {
        text: 'Closed model: 30 VU cùng bị kẹt chờ response nên k6 ngừng gửi trong 2 s; ~600 request lẽ ra phải chịu chậm không bao giờ được gửi (coordinated omission)',
        correct: true,
        why: 'Chỉ khoảng 30 request bị chậm trong hơn 17.000 → p99 đẹp. Production thì người dùng vẫn đến đều nên 600 request dồn lại, backlog xả thêm vài giây. Dùng constant-arrival-rate (open model) sẽ cho p99 ~1,9 s.',
      },
      {
        text: 'Test chỉ chạy 60 s, quá ngắn để p99 ổn định',
        why: 'Test dài hơn vẫn bị cùng lỗi đo: mỗi lần dừng chỉ có N VU bị chậm. Thời lượng không sửa được cách gửi phụ thuộc response.',
      },
      {
        text: 'sleep(0.08) làm test nhẹ hơn production nên server không bao giờ quá tải',
        why: 'Throughput 288/s gần đúng mục tiêu 300/s. Think time không phải nguyên nhân chính; vấn đề là VU chờ response nên ngừng gửi khi server khựng.',
      },
    ],
  },
  {
    id: 'observability.lt-little-law-pool',
    phase: 'observability',
    lesson: 'load-testing',
    kind: 'estimate',
    prompt:
      'API nhận ổn định 1.200 req/s, độ trễ trung bình đo ở server là 250 ms (gồm cả thời gian chờ). Trung bình có bao nhiêu request đang nằm trong service cùng lúc? (Con số này quyết định cỡ thread pool, connection pool và gauge inflight bạn nên thấy.)',
    answer: 300,
    unit: 'request',
    tolerance: 1.5,
    solution:
      "Little's law: L = λ · W = 1.200 req/s × 0,25 s = 300 request đồng thời. Nếu gauge http_inflight_requests chỉ báo ~30 thì số đo độ trễ hoặc RPS đang sai chỗ nào đó. Nếu thread pool chỉ có 200 thread thì phần còn lại phải xếp hàng, làm W tăng tiếp.",
  },
  {
    id: 'observability.lt-drain-after-stall',
    phase: 'observability',
    lesson: 'load-testing',
    kind: 'estimate',
    prompt:
      'Service chạy ở 80% năng lực (năng lực 500 req/s, tải 400 req/s, đến theo lịch như người dùng thật). Một lock bị giữ làm mọi worker đứng im 3 s. Sau khi lock nhả, mất khoảng bao nhiêu giây để hàng đợi tồn đọng xả hết?',
    answer: 12,
    unit: 'giây',
    tolerance: 1.5,
    solution:
      'Backlog = λ × D = 400 × 3 = 1.200 request. Sau sự cố, phần năng lực dư để trả nợ chỉ là 500 − 400 = 100 req/s → 1.200 / 100 = 12 s (công thức D·ρ/(1−ρ) = 3 × 0,8/0,2 = 12). Một sự cố 3 s làm chậm request trong ~15 s; ở 95% tải sẽ là 57 s.',
  },
  {
    id: 'observability.lt-untrustworthy-signs',
    phase: 'observability',
    lesson: 'load-testing',
    kind: 'multi',
    prompt: 'Báo cáo load test nào dưới đây là dấu hiệu kết quả KHÔNG đáng tin (chọn tất cả)?',
    options: [
      {
        text: 'Kịch bản constant-arrival-rate 500/s nhưng k6 báo dropped_iterations = 4.210',
        correct: true,
        why: 'k6 hết VU nên không gửi đúng lịch: đúng lúc server chậm thì tải giảm, quay lại lỗi coordinated omission.',
      },
      {
        text: 'Mục tiêu 300 req/s bằng 30 VU closed model, nhưng http_reqs chỉ đạt 190/s trong khi p99 vẫn 60 ms',
        correct: true,
        why: 'Closed model tự giảm tải khi server tới trần. Throughput không đạt mục tiêu nghĩa là server đã bão hoà; độ trễ “đẹp” là của mức tải thấp hơn.',
      },
      {
        text: 'Mọi request đều gọi /products/42, cache hit 100%',
        correct: true,
        why: 'Không đo được truy vấn DB, cache miss, phân phối dữ liệu thật. Production sẽ có hit rate thấp hơn nhiều.',
      },
      {
        text: 'Bỏ 30 giây đầu (warm-up) khỏi số liệu',
        why: 'Đây là cách làm đúng: JIT, cache, connection pool cần thời gian khởi động; tính cả giai đoạn này làm số liệu sai.',
      },
      {
        text: 'Máy chạy k6 dùng 98% CPU trong suốt bài test',
        correct: true,
        why: 'Máy bắn tải thành nút cổ chai: nó gửi trễ lịch và đo thời gian sai (độ trễ gồm cả thời gian k6 chờ CPU).',
      },
      {
        text: 'p99 lớn hơn trung bình 3 lần',
        why: 'Hoàn toàn bình thường với phân phối độ trễ có đuôi; đó là lý do phải đọc percentile, không phải dấu hiệu test sai.',
      },
    ],
  },
  {
    id: 'observability.lt-review-k6-promql',
    phase: 'observability',
    lesson: 'load-testing',
    kind: 'review',
    prompt:
      'Kịch bản k6 dùng để chứng minh "API đạt SLO p99 < 300 ms ở 800 req/s" và câu PromQL vẽ p99 cho cả cụm 6 pod. Đánh dấu các dòng sai.',
    lines: [
      'export const options = {',
      '  scenarios: {',
      '    slo: {',
      '      executor: "constant-vus",',
      '      vus: 80, duration: "10m",',
      '    },',
      '  },',
      '  thresholds: {',
      '    http_req_duration: ["avg<300"],',
      '    http_req_failed: ["rate<0.001"],',
      '  },',
      '};',
      '# Grafana panel: p99 của cả cụm',
      'avg(histogram_quantile(0.99, sum by (pod, le) (rate(http_request_duration_seconds_bucket[5m]))))',
    ],
    bugs: [
      { line: 4, why: 'constant-vus là closed model: VU chờ response mới gửi tiếp, nên khi server khựng tải tự giảm và request chậm bị bỏ sót. Muốn chứng minh SLO ở 800 req/s phải dùng constant-arrival-rate (rate: 800, timeUnit "1s", đủ maxVUs).' },
      { line: 9, why: 'SLO là p99 nhưng threshold kiểm tra trung bình. avg < 300 ms vẫn có thể đi kèm p99 vài giây. Phải là "p(99)<300".' },
      { line: 14, why: 'Lấy trung bình p99 của 6 pod không phải p99 của cụm (pod ít tải và pod đang GC có trọng số như nhau). Phải gộp bucket trước: histogram_quantile(0.99, sum by (le) (rate(..._bucket[5m]))).' },
    ],
    explain:
      'Dùng executor constant-arrival-rate với rate 800/s, preAllocatedVUs/maxVUs đủ lớn và threshold dropped_iterations count==0; threshold p(99)<300; PromQL gộp bucket theo le rồi mới tính quantile.',
  },
  {
    id: 'observability.lt-procedure-order',
    phase: 'observability',
    lesson: 'load-testing',
    kind: 'order',
    prompt: 'Sắp xếp quy trình tìm năng lực thật của một API trước đợt khuyến mãi.',
    steps: [
      'Dựng môi trường giống production (cấu hình, số instance, giới hạn CPU, pool DB) và nạp dữ liệu cỡ thật',
      'Chạy warm-up ở tải thấp để JIT, cache, connection pool ổn định (không tính số liệu)',
      'Tăng bậc tốc độ đến bằng open model, bậc dày dần khi gần trần, mỗi bậc giữ đủ lâu',
      'Xác định điểm gãy: mức tải mà p99 bắt đầu dựng đứng hoặc vượt SLO',
      'Xem tầng nào bão hoà trước (hàng đợi thread, pool DB, CPU DB), nới nó rồi đo lại',
      'Chốt mức vận hành dưới điểm gãy (vd 70%) và chạy soak test vài giờ ở mức đó',
    ],
    explain:
      'Môi trường và dữ liệu sai thì mọi số đo sau đều vô nghĩa; warm-up trước khi đo; phải có đường cong tải–độ trễ mới thấy điểm gãy; biết điểm gãy rồi mới tìm nút cổ chai; mức vận hành chỉ chốt được khi đã sửa nút cổ chai, và soak test xác nhận không có GC/rò rỉ theo thời gian.',
  },
  {
    id: 'observability.lt-open-knee',
    phase: 'observability',
    lesson: 'load-testing',
    kind: 'open',
    prompt:
      'Load test cho thấy API giữ p99 ~50 ms từ 100 đến 300 req/s, nhưng ở 380 req/s p99 lên 400 ms và ở 420 req/s độ trễ tăng mãi. Sếp hỏi: "Vậy production chạy được 380 req/s đúng không?" Bạn trả lời thế nào?',
    answer:
      'Không nên. Độ trễ không tăng tuyến tính: thời gian chờ tăng theo ρ/(1−ρ), nên càng gần trần (~400 req/s) thì một đợt dồn nhỏ cũng tạo hàng dài; 380 req/s là ρ ≈ 95%, đã qua điểm gãy. Vượt trần thì hàng đợi tăng vô hạn, không có độ trễ ổn định. Tôi sẽ chọn mức vận hành khoảng 60–75% năng lực đo được (~250–300 req/s mỗi instance) để còn đệm cho đợt dồn, deploy, một instance chết và các lần khựng do GC (backlog sau khựng xả mất D·ρ/(1−ρ) giây). Muốn chịu hơn thì scale ngang hoặc giảm thời gian xử lý, rồi load test lại.',
    points: [
      'Độ trễ tăng phi tuyến theo ρ/(1−ρ), dựng đứng gần trần',
      '380/400 ≈ 95% là đã qua điểm gãy; vượt trần thì hàng đợi không ổn định',
      'Chọn mức vận hành dưới điểm gãy (60–75%) để có đệm',
      'Đệm cho đợt dồn, mất một instance, GC/sự cố (thời gian xả backlog dài khi ρ cao)',
      'Muốn nhiều hơn: scale ngang hoặc giảm thời gian xử lý rồi đo lại',
    ],
  },

  /* ================= tail-latency (platform) ================= */
  {
    id: 'platform.tail-fanout-prob',
    phase: 'platform',
    lesson: 'tail-latency',
    kind: 'predict',
    prompt:
      'Trang sản phẩm gọi song song 30 microservice và chờ đủ cả 30. Mỗi service có 2% request chậm hơn 300 ms, độc lập nhau. Khoảng bao nhiêu phần trăm lượt tải trang có ít nhất một lời gọi chậm hơn 300 ms?',
    options: [
      {
        text: 'Khoảng 2%, vì trang chậm như service chậm nhất có p98 300 ms',
        why: 'Nhầm phổ biến: tưởng xác suất không đổi khi gộp. Trang chậm khi bất kỳ một trong 30 lời gọi chậm.',
      },
      {
        text: 'Khoảng 60%, vì 30 × 2% = 60%',
        why: 'Cộng xác suất chỉ đúng gần đúng khi tích nhỏ; ở đây các sự kiện chồng lên nhau nên phải tính 1 − 0,98^30.',
      },
      {
        text: 'Khoảng 45%',
        correct: true,
        why: '1 − 0,98^30 = 1 − 0,545 ≈ 45,5%. Gần một nửa lượt tải trang dính đuôi của ít nhất một service.',
      },
      {
        text: 'Không tính được nếu không biết p50 của từng service',
        why: 'Chỉ cần xác suất chậm của từng lời gọi và giả định độc lập: P(trang chậm) = 1 − (1 − q)^N.',
      },
    ],
  },
  {
    id: 'platform.tail-estimate-n200',
    phase: 'platform',
    lesson: 'tail-latency',
    kind: 'estimate',
    prompt:
      'Truy vấn tìm kiếm scatter-gather tới 200 shard, chờ đủ 200. Mỗi shard có 0,5% truy vấn chậm hơn 100 ms. Bao nhiêu phần trăm truy vấn tìm kiếm chậm hơn 100 ms?',
    answer: 63,
    unit: '%',
    tolerance: 1.3,
    solution:
      'P = 1 − (1 − 0,005)^200 = 1 − e^(200·ln 0,995) ≈ 1 − e^(−1,0025) ≈ 1 − 0,367 = 63,3%. Mẹo nhẩm: q·N = 1 → ~63%. Shard "khoẻ" 99,5% vẫn làm gần 2/3 truy vấn chậm.',
  },
  {
    id: 'platform.tail-hedge-conditions',
    phase: 'platform',
    lesson: 'tail-latency',
    kind: 'multi',
    prompt: 'Bạn định bật hedged request (gửi bản sao sau ~p95) cho lời gọi từ API gateway xuống các service. Điều nào là ĐÚNG/cần thiết (chọn tất cả)?',
    options: [
      {
        text: 'Chỉ áp dụng cho request idempotent (đọc, hoặc ghi có idempotency key)',
        correct: true,
        why: 'Bản gốc và bản sao có thể cùng chạy xong; với lệnh trừ tiền không idempotent sẽ trừ hai lần.',
      },
      {
        text: 'Bản sao phải tới một replica khác, và nguyên nhân chậm phải độc lập giữa các replica',
        correct: true,
        why: 'Hedge hiệu quả vì P(cả hai chậm) ≈ q². Nếu chậm do DB chung hoặc cả cụm quá tải thì bản sao cũng chậm, chỉ thêm tải.',
      },
      {
        text: 'Cần budget giới hạn tỉ lệ hedge (vd ≤ 10%) và huỷ bản thua',
        correct: true,
        why: 'Khi hệ chậm vì quá tải, tỉ lệ lời gọi vượt p95 tăng vọt, hedge không giới hạn khuếch đại tải giống retry storm. Huỷ bản thua giải phóng tài nguyên ở replica ốm.',
      },
      {
        text: 'Ngưỡng hedge nên đặt thấp, khoảng p50, để cắt đuôi triệt để hơn',
        why: 'Hedge ở p50 nhân đôi ~50% lời gọi: chi phí rất lớn mà lợi ích thêm nhỏ. p95 chỉ tốn ~5% tải.',
      },
      {
        text: 'Hedge làm giảm độ trễ trung bình rõ rệt nên có thể bỏ theo dõi p99',
        why: 'Hedge chủ yếu cắt đuôi; trung bình gần như không đổi. Vẫn phải đo p99/p99.9 và số hedge, số bản bị huỷ.',
      },
    ],
  },
  {
    id: 'platform.tail-review-hedge-go',
    phase: 'platform',
    lesson: 'tail-latency',
    kind: 'review',
    prompt: 'Hàm hedged request trong Go cho lời gọi đọc profile. Đánh dấu các dòng sai.',
    lines: [
      'func getProfile(ctx context.Context, id string) (*Profile, error) {',
      '\tctx, cancel := context.WithCancel(context.Background())',
      '\tdefer cancel()',
      '\tch := make(chan result)',
      '\tcall := func(addr string) { p, err := client.Get(ctx, addr, id); ch <- result{p, err} }',
      '\tgo call(replicas[0])',
      '\tselect {',
      '\tcase r := <-ch:',
      '\t\treturn r.p, r.err',
      '\tcase <-time.After(18 * time.Millisecond):',
      '\t\tgo call(replicas[0])',
      '\t}',
      '\tr := <-ch',
      '\treturn r.p, r.err',
      '}',
    ],
    bugs: [
      { line: 2, why: 'Tạo context từ Background làm mất deadline và tín hiệu huỷ của request gốc: tầng dưới không biết hạn chót, client bỏ đi rồi vẫn chạy. Phải là context.WithCancel(ctx).' },
      { line: 4, why: 'Channel không buffer: bản thua gửi vào ch khi không còn ai nhận → goroutine bị kẹt mãi (rò rỉ goroutine mỗi lần hedge). Cần make(chan result, 2).' },
      { line: 11, why: 'Bản sao gửi lại đúng replica đang chậm (replicas[0]). Phải gửi tới replica khác (replicas[1]) và kiểm tra budget hedge trước khi gửi.' },
    ],
    explain:
      'Dùng context.WithCancel(ctx) để giữ deadline và huỷ bản thua khi hàm trả về; channel buffer 2; hedge tới replica khác, có budget (vd token bucket ≤ 10%) và ngưỡng lấy từ p95 đo được.',
  },
  {
    id: 'platform.tail-hedge-order',
    phase: 'platform',
    lesson: 'tail-latency',
    kind: 'order',
    prompt: 'Một lời gọi có hedge, huỷ bản thua và deadline 100 ms. Replica A đang GC. Sắp xếp các sự kiện theo thời gian.',
    steps: [
      'Frontend tạo context deadline 100 ms và gửi lời gọi tới replica A (gRPC kèm grpc-timeout)',
      'Tới mốc 18 ms (≈ p95) A chưa trả lời, budget còn token',
      'Gửi bản sao tới replica B với phần deadline còn lại',
      'B trả lời ở ~29 ms, kết quả của B được dùng',
      'Huỷ lời gọi tới A (RST_STREAM), A bỏ việc khi kiểm tra context',
      'Trang render khi mọi ô đã xong, trước hạn 100 ms',
    ],
    explain:
      'Deadline có từ đầu và đi theo mọi lời gọi; hedge chỉ nổ sau ngưỡng p95 và khi còn budget; bản sao nhận phần hạn còn lại; bản về trước thắng rồi mới huỷ bản thua; trang chỉ xong khi mọi ô (hoặc hạn chót) đã tới.',
  },
  {
    id: 'platform.tail-overload-hedge',
    phase: 'platform',
    lesson: 'tail-latency',
    kind: 'tradeoff',
    prompt:
      'Sự cố: DB chung chậm, mọi replica của catalog-svc đều chậm. Dashboard: tỉ lệ hedge tăng từ 5% lên 38%, CPU catalog-svc 98%, p99 tệ hơn lúc trước khi bật hedge. Bạn làm gì trước tiên?',
    options: [
      {
        text: 'Hạ ngưỡng hedge xuống p50 để bản sao được gửi sớm hơn',
        why: 'Gửi sớm hơn chỉ nhân thêm tải lên hệ đã bão hoà; mọi replica đều chậm nên bản sao không nhanh hơn.',
      },
      {
        text: 'Giới hạn hedge bằng budget (≤ 10%, hoặc tắt khi lỗi/độ trễ cao toàn cụm) và bật load shedding để bớt tải',
        correct: true,
        why: 'Hedge chỉ giúp khi chậm là chuyện riêng của từng replica. Chậm do nguyên nhân chung thì hedge khuếch đại tải giống retry storm; budget chặn vòng xoáy, load shedding đưa hệ về dưới năng lực.',
      },
      {
        text: 'Tăng số replica catalog-svc gấp đôi để chịu thêm tải hedge',
        why: 'Nút cổ chai là DB chung; thêm replica làm DB nhận thêm truy vấn và càng chậm.',
      },
      {
        text: 'Tăng deadline của trang từ 100 ms lên 2 s để ít ô bị cắt',
        why: 'Người dùng chờ lâu hơn, request tồn trong hàng lâu hơn, hệ quá tải càng giữ nhiều việc vô ích. Không xử lý nguyên nhân.',
      },
    ],
  },
  {
    id: 'platform.tail-open-design',
    phase: 'platform',
    lesson: 'tail-latency',
    kind: 'open',
    prompt:
      'Trang chủ của bạn gọi song song 60 backend, mỗi backend có p99 = 250 ms còn p50 = 12 ms. p99 của trang là 900 ms và p50 đã 180 ms. Trình bày cách bạn đưa p99 trang về dưới 150 ms.',
    answer:
      'Trước hết đo đúng: histogram ở frontend và từng backend, xác định ô nào hay chậm và vì sao (GC, hàng đợi, retransmit, noisy neighbor). Với 60 lời gọi, 1 − 0,99^60 ≈ 45% trang dính đuôi, nên phải giảm N và chịu đuôi. Giảm fan-out: gộp lời gọi thành batch, cache ở frontend, lazy-load ô không quan trọng. Với lời gọi đọc idempotent: hedged request sau ~p95 tới replica khác, huỷ bản thua, có budget ~5–10%. Đặt deadline cho trang (vd 120 ms) truyền qua context/grpc-timeout, tầng dưới bỏ request đã quá hạn, trang trả kết quả một phần cho ô không bắt buộc. Ở backend: giới hạn độ sâu hàng đợi, ưu tiên request tương tác, xử lý nguồn đuôi lớn nhất (GC tuning, tránh CPU throttling). Theo dõi p99 trang, số hedge, số ô bị cắt.',
    points: [
      'Giải thích khuếch đại đuôi 1 − (1 − q)^N và đo ở tầng trang',
      'Giảm fan-out: batch, cache, lazy-load ô phụ',
      'Hedged request sau ~p95 tới replica khác, chỉ request idempotent, có budget, huỷ bản thua',
      'Deadline lan truyền + kết quả một phần',
      'Giảm nguồn đuôi ở backend: hàng đợi ngắn, ưu tiên, GC/throttling',
    ],
  },
];
