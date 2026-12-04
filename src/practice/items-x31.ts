import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x31). */
export const ITEMS_X31: PracticeItem[] = [
  /* ================= contract-testing ================= */
  {
    id: 'api-advanced.contract-green-but-broken',
    phase: 'api-advanced',
    lesson: 'contract-testing',
    kind: 'predict',
    prompt:
      'order-service đổi "total": 249000 thành "total": {"amount": 249000, "currency": "VND"}. 312 unit test và 41 integration test (Postgres thật qua Testcontainers) của order-service đều xanh. billing-service có test cho OrderClient, dùng server giả trả file fixtures/order.json chép từ staging năm 2023. Không có contract test. Deploy order-service xong thì sao?',
    options: [
      {
        text: 'Không sao, vì integration test đã gọi HTTP vào app thật và kiểm JSON trả về',
        why: 'Integration test của provider kiểm JSON theo kỳ vọng của chính provider (và dev đã sửa test cho khớp hình dạng mới). Nó không biết billing đọc total như một số.',
      },
      {
        text: 'CI của billing sẽ đỏ ở lần build kế tiếp nên lỗi được phát hiện trước khi ảnh hưởng',
        why: 'Test của billing dùng fixture cũ, không đổi theo provider, nên vẫn xanh mãi. Và dù có đỏ thì cũng là sau khi provider đã deploy.',
      },
      {
        text: 'billing-service lỗi khi parse response thật ngay sau deploy, dù mọi test của cả hai bên đều xanh',
        correct: true,
        why: 'Provider test theo ý provider, consumer test theo bản sao cũ của provider. Khoảng nối giữa hai bên không ai kiểm cho tới request thật đầu tiên.',
      },
      {
        text: 'order-service trả 500 vì Jackson không serialize được object lồng',
        why: 'Provider trả 200 bình thường; error rate của provider vẫn 0%. Lỗi nằm ở phía consumer, nên alert thường đến từ consumer chứ không phải từ provider.',
      },
    ],
  },
  {
    id: 'api-advanced.contract-breaking-changes',
    phase: 'api-advanced',
    lesson: 'contract-testing',
    kind: 'multi',
    prompt:
      'Consumer là tolerant reader (bỏ qua field lạ, chỉ đọc field mình cần). Chọn TẤT CẢ thay đổi ở response JSON của provider vẫn có thể làm vỡ consumer đang chạy.',
    options: [
      {
        text: 'Thêm field "currency": "VND" vào response',
        why: 'Thêm field là thay đổi tương thích ngược với tolerant reader: field lạ bị bỏ qua, Pact cũng không đỏ vì field thừa.',
      },
      {
        text: 'Đổi tên "customer_id" thành "customerId"',
        correct: true,
        why: 'Với consumer, field cũ biến mất. Tệ hơn, nhiều thư viện JSON để giá trị null thay vì báo lỗi, nên dữ liệu sai lan đi im lặng.',
      },
      {
        text: 'Đổi đơn vị "total" từ đồng sang xu nhưng giữ nguyên kiểu số',
        correct: true,
        why: 'Đổi nghĩa mà không đổi kiểu: mọi kiểm tra kiểu và schema đều qua, nhưng số tiền sai 100 lần. Phải coi như thay đổi phá vỡ.',
      },
      {
        text: 'Thêm giá trị "REFUNDED" vào enum "status"',
        correct: true,
        why: 'Consumer dùng switch không có nhánh mặc định (hoặc enum chặt khi deserialize) sẽ lỗi. Tolerant reader phải có nhánh default.',
      },
      {
        text: 'Thêm một endpoint mới GET /orders/{id}/items',
        why: 'Endpoint mới không ảnh hưởng consumer hiện tại, không ai gọi nó.',
      },
    ],
  },
  {
    id: 'api-advanced.contract-cdc-flow',
    phase: 'api-advanced',
    lesson: 'contract-testing',
    kind: 'order',
    prompt: 'Xếp luồng consumer-driven contract với Pact, từ lúc consumer viết test tới lúc provider được deploy.',
    steps: [
      'Consumer viết test khai tương tác tối thiểu và chạy với Pact mock server',
      'Test xanh, Pact sinh pact file JSON',
      'CI của consumer publish pact lên broker kèm git sha và branch',
      'CI của provider tải pact của các consumer version đang deploy, replay vào app thật',
      'Kết quả verify được publish về broker',
      'Provider chạy can-i-deploy --to-environment production rồi mới deploy',
    ],
    explain:
      'Pact file chỉ có sau khi consumer test chạy qua mock server. Phải có trên broker thì provider mới tải được để verify. can-i-deploy đọc kết quả verify từ broker, nên verify và publish kết quả phải xong trước nó.',
  },
  {
    id: 'api-advanced.contract-review-pipeline',
    phase: 'api-advanced',
    lesson: 'contract-testing',
    kind: 'review',
    prompt:
      'Pipeline của order-service (provider) và pact test của billing (consumer). Mobile app có nhiều phiên bản cùng chạy trên điện thoại người dùng. Đánh dấu các dòng sai.',
    lines: [
      '# billing: pact test',
      "body: { id: 42, total: 249000, customer_id: 'c-9', status: 'PAID',",
      "        created_at: '2026-11-28T09:12:00Z', note: '' },   // giá trị cố định",
      '',
      '# order-service: CI',
      '- run: go test ./...',
      '- run: go test -tags=integration ./...',
      '- run: go test -tags=pact ./pact/...',
      '  env:',
      '    PACT_CONSUMER_SELECTORS: \'[{"latest": true}]\'',
      '    PACT_PUBLISH_RESULTS: "true"',
      '- run: ./deploy.sh production',
      '- run: pact-broker can-i-deploy --pacticipant order-service --to-environment production',
      '- run: pact-broker record-deployment --pacticipant order-service --environment production',
    ],
    bugs: [
      {
        line: 2,
        why: 'Pact khai toàn bộ response bằng giá trị cố định, kể cả field billing không đọc (status, created_at, note). Provider đổi bất cứ thứ gì cũng đỏ. Chỉ khai field mình dùng và so theo kiểu: like(249000).',
      },
      {
        line: 10,
        why: 'Chỉ verify pact mới nhất bỏ sót các phiên bản consumer đang chạy production (mobile 4.7 còn trên máy người dùng). Dùng { mainBranch: true } và { deployedOrReleased: true }.',
      },
      {
        line: 13,
        why: 'can-i-deploy chạy sau deploy thì không chặn được gì. Phải đặt nó trước bước deploy.',
      },
    ],
    explain:
      'Pact khai tối thiểu, so theo kiểu; verify theo môi trường chứ không chỉ bản mới nhất; can-i-deploy là cổng đặt trước deploy, record-deployment chạy sau deploy để broker biết version nào đang ở production.',
  },
  {
    id: 'api-advanced.contract-mobile-sunset',
    phase: 'api-advanced',
    lesson: 'contract-testing',
    kind: 'estimate',
    prompt:
      'Đội đang ở giai đoạn migrate: mobile 4.8 đọc field mới total_money, 4.7.2 vẫn đọc total cũ. Sau khi đặt min supported version = 4.8.0, tỉ lệ phiên dùng 4.7.2 giảm một nửa mỗi tuần, bắt đầu từ 31%. Đội chỉ xoá field total (bước contract) khi 4.7.2 dưới 0,5%. Cần khoảng bao nhiêu tuần?',
    answer: 6,
    unit: 'tuần',
    tolerance: 1.5,
    solution:
      '31% → 15,5% (1) → 7,8% (2) → 3,9% (3) → 1,9% (4) → 0,97% (5) → 0,48% (6). Khoảng 6 tuần. Với app di động, bước contract thường tính bằng tuần tới tháng, nên lên kế hoạch ngay từ lúc expand; backend thì chỉ cần chờ consumer deploy xong.',
  },
  {
    id: 'api-advanced.contract-early-removal',
    phase: 'api-advanced',
    lesson: 'contract-testing',
    kind: 'debug',
    prompt:
      'Expand đã deploy (response có cả total và total_money). billing đã chuyển sang total_money. Dev mở PR xoá total cũ, CI báo đỏ ở bước verify. Nên làm gì?',
    code: `Verifying a pact between mobile-app (4.7.2) and order-service
  get order 42 ... returns a response which
    has a matching body (FAILED)
      $.total -> Expected 249000 (Integer) but was missing
can-i-deploy: Computer says no`,
    options: [
      {
        text: 'Xoá pact của mobile-app 4.7.2 khỏi broker để CI xanh',
        why: 'Pact đỏ đang nói đúng: 4.7.2 còn chạy trên máy người dùng và sẽ lỗi. Xoá pact chỉ giấu bằng chứng.',
      },
      {
        text: 'Giữ total, đóng PR; chờ 4.7.2 hết hỗ trợ (min version, record-support-ended) rồi mới contract',
        correct: true,
        why: 'Bước contract chỉ làm khi không còn version consumer nào đang chạy cần field cũ. Broker nhớ điều đó thay cho con người.',
      },
      {
        text: 'Đổi matcher trong pact của mobile thành tuỳ chọn để total có hay không đều qua',
        why: 'Sửa pact của bản đã phát hành không đổi được code trong app 4.7.2: nó vẫn đọc total và vẫn lỗi.',
      },
      {
        text: 'Deploy luôn vì billing là consumer quan trọng hơn và đã chuyển xong',
        why: '31% người dùng mobile sẽ crash khi mở chi tiết đơn. can-i-deploy chặn đúng chỗ.',
      },
    ],
  },
  {
    id: 'api-advanced.contract-public-api',
    phase: 'api-advanced',
    lesson: 'contract-testing',
    kind: 'tradeoff',
    prompt:
      'API thanh toán public có khoảng 300 đối tác tích hợp, đội không biết họ dùng ngôn ngữ gì hay đọc field nào. Cách nào phù hợp nhất để tránh vô tình đổi phá vỡ?',
    options: [
      {
        text: 'Yêu cầu cả 300 đối tác viết Pact và publish lên broker của công ty',
        why: 'Consumer-driven contract hợp với consumer nội bộ biết mặt, có CI. Không thể bắt đối tác bên ngoài làm điều đó.',
      },
      {
        text: 'OpenAPI sinh từ code, oasdiff breaking chặn PR, đổi phá vỡ thì mở version mới kèm Deprecation/Sunset',
        correct: true,
        why: 'Với consumer không biết mặt, coi mọi field là đang có người dùng: kiểm schema tự động chặn thay đổi phá vỡ, và đổi lớn đi qua versioning có thời hạn báo trước.',
      },
      {
        text: 'Chạy bộ E2E 2 giờ trên staging với tài khoản test của vài đối tác lớn',
        why: 'Chậm, giòn, và chỉ phủ vài đối tác. 290 đối tác còn lại vẫn không được bảo vệ.',
      },
      {
        text: 'Không đổi API nữa, chỉ thêm endpoint mới cho mọi thay đổi',
        why: 'Tránh được vỡ nhưng API phình mãi, và vẫn cần cơ chế phát hiện thay đổi phá vỡ vô tình trong endpoint hiện có.',
      },
    ],
  },

  /* ================= refactoring-legacy ================= */
  {
    id: 'middle-ops.refactor-rewrite-from-spec',
    phase: 'middle-ops',
    lesson: 'refactoring-legacy',
    kind: 'predict',
    prompt:
      'Đội viết lại hàm tính hoá đơn 800 dòng (không test) theo wiki spec 2019. Bản mới có 120 unit test xanh, QA kiểm tay 50 đơn trên staging. Không chạy so sánh với bản cũ. Sau khi chuyển 100% sang bản mới, điều gì dễ xảy ra nhất?',
    options: [
      {
        text: 'Error rate tăng vọt vì code mới chưa ổn định',
        why: 'Sai lệch nghiệp vụ thường không gây lỗi kỹ thuật: request vẫn 200, error rate 0%. Đó chính là chỗ nguy hiểm.',
      },
      {
        text: 'Một phần hoá đơn khác bản cũ vì các hành vi không có trong spec (làm tròn, luật cũ, bug khách đã quen), phát hiện qua đối soát hoặc khiếu nại',
        correct: true,
        why: 'Spec mô tả hệ thống nên làm gì; hàm cũ là hệ thống đang làm gì. 120 test viết theo spec không đo được khoảng cách đó.',
      },
      {
        text: 'Không có gì sai vì 120 unit test bao phủ hơn hẳn 0 test của bản cũ',
        why: 'Số test không phải là thước đo "giống bản cũ". Test theo spec chỉ chứng minh code đúng với spec.',
      },
      {
        text: 'Hiệu năng giảm vì kiến trúc nhiều lớp hơn',
        why: 'Có thể, nhưng không phải rủi ro chính. Rủi ro chính là kết quả tính tiền khác đi.',
      },
    ],
  },
  {
    id: 'middle-ops.refactor-characterization-traits',
    phase: 'middle-ops',
    lesson: 'refactoring-legacy',
    kind: 'multi',
    prompt: 'Chọn TẤT CẢ điều đúng về characterization test (golden master) cho một hàm legacy không có test.',
    options: [
      {
        text: 'Nó chụp output hiện tại, kể cả hành vi trông như bug',
        correct: true,
        why: 'Mục tiêu là phát hiện thay đổi, không phán xét đúng sai. Bug được ghi ticket và sửa sau, trong commit riêng.',
      },
      {
        text: 'Nên dùng dữ liệu thật đã ẩn danh, chọn mẫu có chủ đích theo nhánh',
        correct: true,
        why: 'Dữ liệu thật chứa ca không ai nghĩ ra; chọn theo nhánh (loại khách, tiền tệ, hoàn trả) để phủ code; ẩn danh vì testdata nằm trong git.',
      },
      {
        text: 'Phải chạy hai lần liên tiếp cho ra cùng kết quả trước khi tin nó',
        correct: true,
        why: 'Nếu hai lần khác nhau thì còn nguồn bất định (đồng hồ, random, thứ tự map, mạng) cần seam.',
      },
      {
        text: 'Golden xanh nghĩa là code mới đúng nghiệp vụ',
        why: 'Golden xanh chỉ nghĩa là giống bản cũ trên mẫu đã chọn. Bản cũ có thể sai, và mẫu có thể thiếu ca.',
      },
      {
        text: 'Khi golden đỏ, chạy lại với cờ -update để nó xanh rồi đi tiếp',
        why: 'Cập nhật golden chỉ khi cố ý đổi hành vi và đã hiểu vì sao đỏ. Update theo phản xạ biến lưới an toàn thành vô dụng.',
      },
    ],
  },
  {
    id: 'middle-ops.refactor-safe-sequence',
    phase: 'middle-ops',
    lesson: 'refactoring-legacy',
    kind: 'order',
    prompt: 'Cần thêm chiết khấu bậc thang vào hàm calculateInvoice 800 dòng không test. Xếp các bước theo trình tự an toàn.',
    steps: [
      'Tạo seam tối thiểu cho đồng hồ, DB, HTTP bằng refactor tự động của IDE',
      'Chạy golden master trên 5.000 đơn thật đã ẩn danh, lưu output hiện tại',
      'Tách hàm và đổi if lồng thành bảng luật, chạy golden và commit sau mỗi bước',
      'Thêm rule TieredB2B trong một commit feat riêng, sau feature flag',
      'Deploy shadow: trả kết quả cũ, chạy bản mới kèm, log khác biệt',
      'Khác biệt bằng 0 đủ lâu thì chuyển dần qua flag, rồi xoá code cũ',
    ],
    explain:
      'Không có seam thì golden không tất định được. Không có golden thì không refactor an toàn được. Cấu trúc phải sẵn sàng trước khi thêm tính năng ("make the change easy, then make the easy change"). Shadow kiểm trên dữ liệu production trước khi khách nhận kết quả mới, và chỉ xoá code cũ khi đã chuyển xong.',
  },
  {
    id: 'middle-ops.refactor-review-golden',
    phase: 'middle-ops',
    lesson: 'refactoring-legacy',
    kind: 'review',
    prompt: 'Golden master test cho hàm tính hoá đơn (Go). Đánh dấu các dòng làm test này không đáng tin hoặc gây hại.',
    lines: [
      'func TestInvoice_Golden(t *testing.T) {',
      '	cases := loadCases(t, "testdata/orders_prod_dump.jsonl") // dump nguyên bảng orders',
      '	deps := Deps{',
      '		Clock:     RealClock{},',
      '		Rates:     FakeRates{"USD": 25_400, "JPY": 168},',
      '		Customers: NewCustomerFixture(cases),',
      '	}',
      '	var got bytes.Buffer',
      '	for _, c := range cases {',
      '		inv, err := CalculateInvoice(context.Background(), deps, c.Order)',
      '		fmt.Fprintf(&got, "%s\\t%s\\t%v\\n", c.ID, inv.Canonical(), err)',
      '	}',
      '	os.WriteFile("testdata/invoices.golden", got.Bytes(), 0o644)',
      '	want, _ := os.ReadFile("testdata/invoices.golden")',
      '	if diff := cmp.Diff(string(want), got.String()); diff != "" {',
      '		t.Fatalf("hành vi đã đổi:\\n%s", diff)',
      '	}',
      '}',
    ],
    bugs: [
      {
        line: 2,
        why: 'Dump nguyên bảng production chưa ẩn danh: tên, email, mã số thuế khách vào git mãi mãi. Phải ẩn danh và chọn mẫu có chủ đích.',
      },
      {
        line: 4,
        why: 'Đồng hồ thật làm kết quả đổi theo ngày chạy (luật theo năm, khuyến mãi theo mùa): test bất định. Dùng đồng hồ cố định.',
      },
      {
        line: 13,
        why: 'Ghi đè golden trước khi so sánh, nên lần nào cũng xanh. Chỉ ghi khi có cờ -update chủ đích.',
      },
    ],
    explain:
      'Golden master phải tất định (seam cho đồng hồ, tỷ giá, DB), dữ liệu phải ẩn danh, và file golden chỉ được cập nhật có chủ đích. Thiếu một trong ba, test hoặc rò rỉ dữ liệu, hoặc đỏ ngẫu nhiên, hoặc không bao giờ đỏ.',
  },
  {
    id: 'middle-ops.refactor-shadow-days',
    phase: 'middle-ops',
    lesson: 'refactoring-legacy',
    kind: 'estimate',
    prompt:
      'Hệ thống tính 170.000 hoá đơn mỗi ngày. Đơn có dòng hoàn trả chiếm 0,04%. Đội muốn shadow compare thấy ít nhất 1.000 đơn hoàn trả khớp hoàn toàn giữa bản cũ và mới trước khi chuyển. Cần chạy shadow khoảng bao nhiêu ngày?',
    answer: 15,
    unit: 'ngày',
    tolerance: 1.5,
    solution:
      '170.000 × 0,04% = 68 đơn hoàn trả mỗi ngày. 1.000 / 68 ≈ 14,7, tức khoảng 15 ngày. Ca càng hiếm thì shadow càng phải chạy lâu; với ca quá hiếm, bổ sung bằng ca viết tay trong golden thay vì chờ production.',
  },
  {
    id: 'middle-ops.refactor-flaky-golden',
    phase: 'middle-ops',
    lesson: 'refactoring-legacy',
    kind: 'debug',
    prompt:
      'Golden master 5.000 đơn đỏ ngẫu nhiên khoảng 3/10 lần chạy, dù không ai sửa code. Các ca đỏ đều là đơn bằng USD và JPY, lệch vài chục đồng, mỗi lần một khác. Nguyên nhân khả dĩ nhất?',
    options: [
      {
        text: 'Hàm cũ có race condition khi tính nhiều đơn',
        why: 'Test chạy tuần tự từng đơn; và race thì không chọn riêng đơn ngoại tệ.',
      },
      {
        text: 'Tỷ giá vẫn được lấy qua HTTP thật trong hàm, chưa có seam cho RateClient',
        correct: true,
        why: 'Chỉ đơn ngoại tệ lệch, mỗi lần một khác: dấu hiệu của phụ thuộc bên ngoài thay đổi theo thời gian. Thêm seam RateClient, test dùng bảng tỷ giá cố định.',
      },
      {
        text: 'File golden bị hỏng, cần chạy -update lại',
        why: 'Update lại thì lần sau vẫn đỏ ngẫu nhiên. Nguồn bất định vẫn còn nguyên.',
      },
      {
        text: 'Mẫu 5.000 đơn quá ít',
        why: 'Kích thước mẫu ảnh hưởng độ phủ, không làm test đỏ ngẫu nhiên.',
      },
    ],
  },
  {
    id: 'middle-ops.refactor-found-bug',
    phase: 'middle-ops',
    lesson: 'refactoring-legacy',
    kind: 'tradeoff',
    prompt:
      'Đang tách khối giảm giá thành bảng luật, bạn thấy VIP và coupon được cộng dồn, trái với spec ("lấy mức cao hơn"). 0,4% đơn bị ảnh hưởng. Golden đang xanh. Làm gì?',
    options: [
      {
        text: 'Sửa luôn trong commit refactor đang làm, cập nhật golden cho khớp',
        why: 'Trộn đổi hành vi vào đổi cấu trúc: không ai phân biệt được golden đổi vì cố ý hay vì refactor sai, và reviewer không thấy đây là thay đổi nghiệp vụ.',
      },
      {
        text: 'Giữ nguyên hành vi trong refactor, ghi ticket, hỏi nghiệp vụ; nếu cần sửa thì làm commit riêng, cập nhật golden có chủ đích',
        correct: true,
        why: 'Refactor không đổi hành vi. Một "bug" có thể là điều khách đã được hứa (ở bài là 40 khách VIP). Quyết định nghiệp vụ tách khỏi việc dọn code.',
      },
      {
        text: 'Bỏ luôn nhánh đó vì trông như code chết',
        why: 'Golden cho thấy nó đang chạy trên 0,4% đơn. Chưa biết vì sao hàng rào ở đó thì đừng dỡ.',
      },
      {
        text: 'Dừng refactor, viết lại toàn bộ khối giảm giá theo spec',
        why: 'Biến refactor thành rewrite: mọi hành vi lạ khác cũng sẽ mất theo.',
      },
    ],
  },
];
