import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x09). */
export const ITEMS_X09: PracticeItem[] = [
  /* ---------- feature-flags ---------- */
  {
    id: 'container.flag-schema-not-null',
    phase: 'container',
    lesson: 'feature-flags',
    kind: 'predict',
    prompt:
      'Checkout v2 nằm sau flag checkout-v2, đang bật 1%. Cùng bản deploy có migration bên dưới, vì v2 luôn ghi ward_code. Checkout v1 (vẫn phục vụ 99% người dùng) chỉ ghi street. Sau khi migration chạy, điều gì xảy ra?',
    code: `ALTER TABLE addresses ADD COLUMN ward_code text;
UPDATE addresses SET ward_code = '' WHERE ward_code IS NULL;
ALTER TABLE addresses ALTER COLUMN ward_code SET NOT NULL;`,
    options: [
      {
        text: 'Mọi lượt thêm địa chỉ mới từ nhánh v1 lỗi not-null ngay lập tức; tắt flag cũng không cứu được vì lỗi nằm ở nhánh v1',
        correct: true,
        why: 'Flag chỉ chọn nhánh code, database thì chỉ có một. NOT NULL phải đợi tới khi nhánh v1 bị gỡ hẳn; trước đó cột phải nullable (expand → migrate → contract). Kill switch đưa người dùng về v1, tức là đưa họ vào đúng chỗ đang lỗi.',
      },
      {
        text: 'Chỉ 1% người dùng ở nhóm bật bị ảnh hưởng, vì flag cô lập thay đổi',
        why: 'Ngộ nhận phổ biến: flag cô lập hành vi code, không cô lập schema. Ở đây chính 99% người dùng nhánh v1 mới là người lỗi.',
      },
      {
        text: 'Không có gì xảy ra, vì UPDATE đã điền giá trị cho mọi dòng cũ',
        why: 'UPDATE chỉ xử lý dòng đã có. Dòng mới do v1 insert sau đó không có ward_code nên vi phạm NOT NULL.',
      },
      {
        text: 'PostgreSQL tự điền chuỗi rỗng cho cột NOT NULL khi insert thiếu giá trị',
        why: 'PostgreSQL chỉ dùng DEFAULT nếu cột có khai báo DEFAULT. Ở đây không có, nên insert thiếu cột sẽ là NULL và bị từ chối.',
      },
    ],
  },
  {
    id: 'container.flag-dilution-1pct',
    phase: 'container',
    lesson: 'feature-flags',
    kind: 'debug',
    prompt:
      'Bật checkout-v2 cho 1% người dùng được 20 phút. Alert error_rate > 1% vẫn xanh, dashboard tổng gần như phẳng. Một kỹ sư đề xuất lên 10% vì "không thấy gì bất thường". Bạn nên làm gì trước?',
    code: `checkout_error_rate (all)          0.38%   (trước khi bật: 0.30%)
checkout_total{variant="on"}       240 lượt trong 20 phút
checkout_errors{variant="on"}      20`,
    options: [
      {
        text: 'Lên 10% luôn: tổng 0,38% còn xa ngưỡng 1%, khác biệt 0,08 điểm là nhiễu',
        why: 'Ở 1%, lỗi của nhóm bật bị pha loãng 100 lần trong số tổng. 0,08 điểm của số tổng tương ứng khoảng 8 điểm phần trăm ở nhóm bật.',
      },
      {
        text: 'Hạ ngưỡng alert tổng xuống 0,35% để bắt được lần sau',
        why: 'Ngưỡng tổng quá sát nền sẽ bắn giả liên tục do dao động bình thường, mà vẫn không cho biết lỗi nằm ở nhóm nào. Cần so theo variant.',
      },
      {
        text: 'Tính riêng nhóm bật: 20/240 ≈ 8,3% so với nền 0,3%, đủ mẫu để kết luận v2 hỏng; tắt flag rồi điều tra',
        correct: true,
        why: 'Phải so error rate theo nhãn variant. 240 mẫu với 20 lỗi là khác biệt rất rõ so với 0,3% (kỳ vọng chưa tới 1 lỗi). Kill switch tắt trong vài giây, không cần deploy.',
      },
      {
        text: 'Chờ thêm 2 giờ để đủ mẫu đo tỉ lệ chuyển đổi rồi mới quyết',
        why: 'Cần nhiều mẫu để đo chênh lệch nhỏ như chuyển đổi 3,1% so với 3,4%. Lỗi to cỡ 8% so với 0,3% thì vài trăm mẫu đã đủ; chờ thêm chỉ làm hỏng thêm đơn.',
      },
    ],
  },
  {
    id: 'container.flag-random-flicker',
    phase: 'container',
    lesson: 'feature-flags',
    kind: 'estimate',
    prompt:
      'Một đội "bật 10%" bằng cách tung xác suất random() < 0.1 riêng cho MỖI request. Luồng checkout gồm 5 request độc lập. Khoảng bao nhiêu phần trăm người dùng thấy cả giao diện cũ lẫn mới trong một lần mua?',
    answer: 41,
    unit: '%',
    tolerance: 1.5,
    solution:
      'Người dùng chỉ thấy một giao diện khi cả 5 request cùng ra v1 (0,9⁵ ≈ 59,0%) hoặc cùng ra v2 (0,1⁵ = 0,001%). Còn lại thấy lẫn lộn: 1 − 0,59 − 0,00001 ≈ 41%. Băm hash(flagKey:userId) mod 100 cho kết quả 0%: mỗi người luôn ở một bucket cố định.',
  },
  {
    id: 'container.flag-service-outage-multi',
    phase: 'container',
    lesson: 'feature-flags',
    kind: 'multi',
    prompt:
      'SDK flag tải cấu hình lúc khởi động, giữ trong RAM, nhận thay đổi qua SSE; init timeout 2 giây. Flag service sập 30 phút. Chọn TẤT CẢ phát biểu đúng.',
    options: [
      {
        text: 'Pod đang chạy tiếp tục đánh giá flag bằng bản cấu hình cuối cùng trong RAM',
        correct: true,
        why: 'Đánh giá là phép tính cục bộ; mất stream chỉ có nghĩa là không nhận được thay đổi mới.',
      },
      {
        text: 'Pod mới khởi động trong lúc sập sẽ dùng giá trị default của từng flag sau khi hết 2 giây chờ',
        correct: true,
        why: 'Không có cấu hình thì SDK trả default. Vì vậy default của flag release phải là luồng cũ an toàn, còn default của kill switch phải là trạng thái hoạt động bình thường.',
      },
      {
        text: 'Bấm kill switch trên giao diện lúc này sẽ không tới được các pod cho tới khi flag service sống lại',
        correct: true,
        why: 'Kill switch phụ thuộc kênh phân phối cấu hình. Đây là lý do runbook nên có đường dự phòng (ví dụ biến môi trường ghi đè, hoặc file cấu hình cục bộ) cho vài flag ops quan trọng.',
      },
      {
        text: 'Mọi request gọi Enabled() đều lỗi 500 vì SDK không liên lạc được flag service',
        why: 'Chỉ xảy ra nếu SDK gọi mạng cho mỗi lần đánh giá, đúng là thiết kế cần tránh.',
      },
      {
        text: 'Người dùng ở nhóm bật bị chia lại bucket ngẫu nhiên vì mất cấu hình',
        why: 'Bucket tính từ hash(flagKey:userId), không phụ thuộc flag service. Chỉ pod mới (không có cấu hình) mới trả default cho tất cả.',
      },
    ],
  },
  {
    id: 'container.flag-sdk-review',
    phase: 'container',
    lesson: 'feature-flags',
    kind: 'review',
    prompt:
      'Đoạn Node.js đánh giá flag checkout-v2 (30 pod, 12.000 request/giây). Đánh dấu các dòng có lỗi thiết kế hoặc bug.',
    lines: [
      "const flags = new FlagClient({ url: FLAG_URL, stream: true });",
      'await flags.ready({ timeoutMs: 2000 });',
      'function bucket(key, userId) {',
      "  const d = createHash('sha1').update(userId).digest();",
      '  return d.readUInt32BE(0) % 100;',
      '}',
      "app.post('/checkout', async (req, res) => {",
      '  const f = await fetch(`${FLAG_URL}/flags/checkout-v2`).then((r) => r.json());',
      '  const enabled = f?.on ?? true;',
      "  const on = enabled && bucket('checkout-v2', req.user.id) < f.percentage;",
      "  checkoutTotal.inc({ variant: on ? 'on' : 'off' });",
      '  return on ? checkoutV2(req, res) : checkoutV1(req, res);',
      '});',
    ],
    bugs: [
      {
        line: 4,
        why: 'Băm chỉ userId, bỏ mất flagKey: mọi flag chọn cùng một nhóm 1% người dùng, nhóm đó gánh mọi bản thử. Phải băm `${key}:${userId}`.',
      },
      {
        line: 8,
        why: 'Gọi mạng sang flag service cho mỗi request: thêm vài ms cho mọi checkout, 12.000 request/giây dồn vào flag service, và nó chậm hay sập là checkout chậm hay sập theo. Đã có SDK giữ cấu hình trong RAM ở dòng 1, hãy dùng nó.',
      },
      {
        line: 9,
        why: 'Default là true: khi không đọc được cấu hình, tính năng chưa được chứng minh bật cho mọi người. Default của flag release phải là false (luồng cũ).',
      },
    ],
    explain:
      'Sửa: const on = flags.enabled("checkout-v2", req.user) trong đó SDK đánh giá trong RAM, băm sha1("checkout-v2:" + userId) mod 100, và trả default false khi chưa có cấu hình. Dòng 11 gắn nhãn variant là đúng và cần thiết.',
  },
  {
    id: 'container.flag-release-lifecycle-order',
    phase: 'container',
    lesson: 'feature-flags',
    kind: 'order',
    prompt: 'Sắp xếp vòng đời an toàn của một flag release, từ lúc code xong tới lúc flag biến mất.',
    steps: [
      'Deploy code chứa cả hai nhánh, flag tạo sẵn ở trạng thái tắt, có owner và ngày hết hạn',
      'Bật cho segment nhân viên để dogfood',
      'Bật 1% khách, so error rate và p99 theo nhãn variant, có ngưỡng mẫu tối thiểu',
      'Tăng dần 10% → 50% → 100%, giữ mỗi nấc đủ lâu để đo chuyển đổi và chịu tải cao điểm',
      'Giữ 100% thêm 1–2 tuần làm đường lui',
      'Merge PR xoá câu if và nhánh cũ, deploy',
      'Xoá flag trên flag service',
    ],
    explain:
      'Deploy trước để deploy và release tách nhau. Vòng nội bộ rẻ nhất, rồi khách thật với bán kính nhỏ nhất. Nấc lớn mới đủ mẫu cho chỉ số kinh doanh. Gỡ code trước, xoá flag sau: làm ngược thì code còn gọi một flag không tồn tại và rơi về default.',
  },
  {
    id: 'container.flag-deploy-vs-release-open',
    phase: 'container',
    lesson: 'feature-flags',
    kind: 'open',
    prompt:
      'Phỏng vấn: "Feature flag khác rollback và canary ở điểm nào? Thiết kế đánh giá flag thế nào để nó không thành điểm chết chung, và làm sao tránh nợ kỹ thuật từ flag?"',
    answer:
      'Flag tách deploy (đưa code lên máy) khỏi release (cho người dùng thấy). Rollback thay cả binary, mất vài phút và kéo theo mọi thay đổi khác; canary chia theo request vào pod mới; flag chọn theo người dùng, tắt trong vài giây và chỉ ảnh hưởng một tính năng. Chia nhóm bằng hash(flagKey:userId) mod 100 để ổn định và tăng % chỉ thêm người. SDK tải cấu hình vào RAM, cập nhật qua streaming hoặc polling, đánh giá cục bộ không I/O, default an toàn khi chưa có cấu hình. Đo error rate, p99, chuyển đổi theo nhãn variant với ngưỡng mẫu tối thiểu. Flag release có owner, ngày hết hạn, lint trong CI và quy trình gỡ hai bước; schema thì đổi theo expand–contract, không giấu sau flag.',
    points: [
      'Deploy ≠ release; kill switch dừng trong giây, rollback trong phút và kéo theo thay đổi khác',
      'Bucket ổn định bằng hash(flagKey:userId), không random mỗi request',
      'Đánh giá trong RAM, cập nhật qua stream, default an toàn khi flag service sập',
      'So chỉ số theo variant, không theo số tổng',
      'Flag release có hạn và được gỡ; schema đổi theo expand–contract',
    ],
  },

  /* ---------- monolith-microservices ---------- */
  {
    id: 'design.mono-chain-availability',
    phase: 'design',
    lesson: 'monolith-microservices',
    kind: 'estimate',
    prompt:
      'Sau khi tách theo bảng, thao tác đặt đơn gọi đồng bộ nối tiếp 6 service, mỗi service đạt SLO 99,95% và lỗi độc lập với nhau. Trong một tháng 30 ngày, đặt đơn không thực hiện được khoảng bao nhiêu phút?',
    answer: 130,
    unit: 'phút',
    tolerance: 1.5,
    solution:
      'Khả dụng chuỗi = 0,9995⁶ ≈ 0,99700, tức không khả dụng ≈ 0,30%. Một tháng có 30 × 24 × 60 = 43.200 phút; 0,30% × 43.200 ≈ 130 phút. Mỗi service riêng chỉ chết ~22 phút; chuỗi đồng bộ nhân rủi ro lên gần 6 lần. Giảm số hop đồng bộ (event, bản chụp dữ liệu) có tác dụng hơn là ép từng service lên thêm một số 9.',
  },
  {
    id: 'design.mono-distributed-monolith-multi',
    phase: 'design',
    lesson: 'monolith-microservices',
    kind: 'multi',
    prompt: 'Sau một năm tách service, dấu hiệu nào cho thấy bạn đang có một "distributed monolith"? Chọn TẤT CẢ.',
    options: [
      {
        text: 'Phần lớn tính năng mới phải sửa 2–3 service và deploy theo một thứ tự cố định',
        correct: true,
        why: 'Ranh giới cắt ngang khái niệm nghiệp vụ nên thay đổi không nằm gọn trong một service: mất đúng lợi ích deploy độc lập.',
      },
      {
        text: 'Nhiều service đọc ghi chung một database, đổi một cột làm vỡ service khác',
        correct: true,
        why: 'Database dùng chung là khớp nối mạnh nhất: schema thành hợp đồng ngầm giữa các đội.',
      },
      {
        text: 'Một request người dùng đi qua chuỗi dài lời gọi đồng bộ, một service chết kéo cả chuỗi chết',
        correct: true,
        why: 'Khả dụng nhân lên (0,999ⁿ) và độ trễ cộng dồn; lỗi lan theo chuỗi.',
      },
      {
        text: 'Mỗi service có pipeline CI/CD và dashboard riêng',
        why: 'Đó là chi phí bình thường của microservices, không phải dấu hiệu ranh giới sai.',
      },
      {
        text: 'Các service trao đổi bằng event qua Kafka cho những việc không cần kết quả ngay',
        why: 'Giao tiếp bất đồng bộ cho việc không cần chờ là cách giảm khớp nối, ngược với distributed monolith.',
      },
    ],
  },
  {
    id: 'design.mono-strangler-order',
    phase: 'design',
    lesson: 'monolith-microservices',
    kind: 'order',
    prompt: 'Sắp xếp các bước tách context Catalog ra khỏi monolith bằng strangler fig, sao cho bước nào cũng đảo ngược được.',
    steps: [
      'Đặt proxy trước monolith, 100% route vẫn về monolith',
      'Dựng Catalog service, đồng bộ products/prices sang DB mới bằng CDC, chạy shadow read để so kết quả',
      'Chuyển route đọc /catalog sang service mới theo nấc 5% → 25% → 100%',
      'Chuyển đường ghi sang Catalog và đảo chiều đồng bộ: monolith nhận bản sao qua event',
      'Chứng minh không còn ai đọc bảng cũ (pg_stat_user_tables), REVOKE quyền của monolith',
      'Sau một thời gian không lỗi quyền, DROP bảng khỏi DB chung',
    ],
    explain:
      'Proxy là điểm chèn cho mọi bước sau. Đọc chuyển trước ghi vì đọc sai thì chỉ hiển thị sai, đảo lại bằng một dòng cấu hình. Đổi chủ ghi là bước khó nhất nên làm khi đọc đã ổn định. REVOKE đảo lại được trong một giây, DROP thì không, nên DROP luôn là bước cuối.',
  },
  {
    id: 'design.mono-client-review',
    phase: 'design',
    lesson: 'monolith-microservices',
    kind: 'review',
    prompt:
      'Ordering vừa tách khỏi monolith; Catalog đã có service và database riêng (schema catalog sẽ bị xoá tháng sau). Đánh dấu các dòng có vấn đề.',
    lines: [
      "const catalog = axios.create({ baseURL: 'http://catalog' });",
      'export async function orderHistory(userId: string) {',
      '  const { rows } = await db.query(',
      '    `SELECT o.id, i.product_id, i.qty, i.unit_price, p.weight_g',
      '     FROM orders o JOIN order_items i ON i.order_id = o.id',
      '     JOIN catalog.products p ON p.id = i.product_id',
      '     WHERE o.user_id = $1 ORDER BY o.created_at DESC LIMIT 60`, [userId]);',
      '  for (const row of rows) {',
      '    row.product = (await catalog.get(`/products/${row.product_id}`)).data;',
      '  }',
      '  return groupByOrder(rows);',
      '}',
      'export async function reserveStock(orderId: string, lines: Line[]) {',
      "  return retry(3, () => catalog.post('/stock/reservations', { orderId, lines }));",
      '}',
    ],
    bugs: [
      {
        line: 1,
        why: 'axios mặc định không có timeout (0 = chờ mãi). Catalog chậm thì mọi request của Ordering treo theo, pool cạn. Đặt ngân sách thời gian, ví dụ 300 ms, kèm fallback hoặc circuit breaker.',
      },
      {
        line: 6,
        why: 'Vẫn JOIN thẳng vào bảng của Catalog sau khi đã tách: khớp nối qua schema còn nguyên và sẽ vỡ khi schema catalog bị xoá. Cần lấy qua API hoặc bản chụp/read model của Ordering.',
      },
      {
        line: 9,
        why: 'N+1: tối đa 60 lời gọi mạng tuần tự cho một trang, và DTO của Catalog đổ thẳng vào response (không có lớp dịch). Gọi theo lô GET /products?ids=… một lần, map sang mô hình của Ordering, hoặc dùng bản chụp tên/giá lưu lúc đặt đơn.',
      },
      {
        line: 14,
        why: 'Retry một lệnh ghi không có idempotency key: timeout không có nghĩa là chưa trừ kho, retry có thể giữ hàng 2–3 lần. Gửi kèm Idempotency-Key (ví dụ orderId) để Catalog nhận diện lần lặp.',
      },
    ],
    explain:
      'Gọi mạng có kết cục thứ ba là "không biết": mọi lời gọi cần timeout, mọi lệnh ghi cần idempotency. Dữ liệu của context khác chỉ đi qua API hoặc bản sao, và mô hình của nó dừng lại ở một lớp dịch.',
  },
  {
    id: 'design.mono-small-team-tradeoff',
    phase: 'design',
    lesson: 'monolith-microservices',
    kind: 'tradeoff',
    prompt:
      'Startup 6 kỹ sư, sản phẩm mới 1 năm, mô hình kinh doanh còn đổi hằng quý. Monolith deploy 10 lần/ngày, nhưng trang tìm kiếm chậm lúc cao điểm và code module đan chéo nhau. CTO muốn tách 6 microservices "để scale". Bạn khuyên gì?',
    options: [
      {
        text: 'Tách 6 service theo bảng chính để mỗi người sở hữu một service',
        why: 'Chia theo bảng tạo chuỗi gọi đồng bộ, và mỗi người on-call một mình cho một service. Không giải quyết trang tìm kiếm chậm.',
      },
      {
        text: 'Viết lại toàn bộ thành microservices trong 6 tháng, đóng băng tính năng',
        why: 'Big-bang rewrite khi domain còn đổi hằng quý: ranh giới vẽ hôm nay sẽ sai trước khi viết xong, và kinh doanh mất 6 tháng tính năng.',
      },
      {
        text: 'Tách riêng service tìm kiếm ngay vì đó là phần chậm',
        why: 'Trang chậm thì tách ra vẫn chậm, chỉ thêm một lời gọi mạng. Cần profile: index, cache, có thể là search engine riêng, mà không cần tách cả service.',
      },
      {
        text: 'Giữ một deploy nhưng làm modular monolith: ranh giới module ép bằng công cụ, schema riêng mỗi module, cấm JOIN chéo; tối ưu trang tìm kiếm riêng; tách service sau khi có bằng chứng',
        correct: true,
        why: 'Đội nhỏ, domain chưa ổn định, chưa có nỗi đau tổ chức: modular monolith lấy được ranh giới sạch mà không trả giá hệ phân tán. Khi đội lớn và ranh giới đã được kiểm chứng, bóc module ra bằng strangler fig sẽ rẻ.',
      },
    ],
  },
  {
    id: 'design.mono-dual-write-drift',
    phase: 'design',
    lesson: 'monolith-microservices',
    kind: 'debug',
    prompt:
      'Trong giai đoạn chuyển, đội cho monolith ghi kép: mỗi lần sửa sản phẩm thì UPDATE DB chung rồi gọi HTTP PUT sang Catalog service. Sau 3 tuần, đối soát thấy 0,3% sản phẩm lệch giá giữa hai nơi. Nguyên nhân gốc và cách sửa?',
    code: `UPDATE products SET price = 189000 WHERE id = 42;   -- COMMIT ok
PUT http://catalog/products/42  → timeout 300ms        -- không retry
-- hoặc: PUT ok nhưng transaction phía monolith ROLLBACK sau đó`,
    options: [
      {
        text: 'Timeout 300 ms quá ngắn; tăng lên 5 giây là hết lệch',
        why: 'Timeout dài hơn chỉ giảm một trường hợp, không xử lý được việc một bên commit còn bên kia thất bại hay rollback.',
      },
      {
        text: 'Ghi kép không có transaction chung nên mọi lỗi giữa hai lần ghi đều để lại lệch; thay bằng CDC đọc WAL (hoặc outbox trong cùng transaction) để một nguồn duy nhất phát thay đổi',
        correct: true,
        why: 'Hai lần ghi vào hai hệ thống không thể nguyên tử. CDC/outbox biến thay đổi đã commit thành luồng sự kiện được phát lại tới khi thành công, nên bên nhận cuối cùng nhất quán. Kèm job đối soát định kỳ.',
      },
      {
        text: 'Catalog nên đọc thẳng DB chung thay vì có DB riêng',
        why: 'Hết lệch, nhưng cũng hết tách: hai service khoá vào cùng một schema.',
      },
      {
        text: 'Dùng distributed lock quanh hai lần ghi',
        why: 'Lock chỉ ngăn chạy song song, không làm hai lần ghi thành nguyên tử: một bên vẫn có thể commit còn bên kia lỗi.',
      },
    ],
  },
  {
    id: 'design.mono-where-to-split-open',
    phase: 'design',
    lesson: 'monolith-microservices',
    kind: 'open',
    prompt:
      'Phỏng vấn senior: "Bạn được giao tách một monolith 6 năm tuổi dùng chung một database. Bạn quyết định có tách hay không, tách theo đường nào, cái gì trước, và làm thế nào để không có đêm cutover?"',
    answer:
      'Đầu tiên xác định nỗi đau: nếu là nhiều đội chờ nhau deploy thì tách có ích; nếu là truy vấn chậm hay đội nhỏ, domain còn đổi thì chọn modular monolith. Đo kết dính bằng dữ liệu: module nào ghi bảng nào, cặp module nào hay đổi cùng nhau trong git, câu SQL nào JOIN chéo. Chia theo bounded context chứ không theo bảng hay tầng, phép thử là một tính năng chạm mấy service. Tách trước context ít bị ghi chéo, ít đổi cùng và có lợi rõ (thường là Catalog đọc nhiều). Làm bằng strangler fig: proxy trước monolith, service mới đọc bản sao qua CDC và shadow read, chuyển route theo %, đổi chủ ghi, chứng minh không còn ai đọc rồi REVOKE và DROP. Cắt dây bằng gọi theo lô, bản chụp, read model, saga + outbox; mọi lời gọi có timeout, idempotency, tracing; đội tổ chức theo context.',
    points: [
      'Bắt đầu từ nỗi đau và quy mô đội; đội nhỏ thì modular monolith',
      'Đo kết dính: ghi chéo bảng, đổi cùng nhau trong git, JOIN chéo',
      'Chia theo bounded context, tránh chuỗi gọi đồng bộ (0,999ⁿ)',
      'Strangler fig: proxy → CDC/shadow → chuyển route dần → đổi chủ ghi → tách DB',
      'Thay JOIN/transaction bằng API theo lô, bản chụp, saga + outbox; timeout, idempotency, tracing',
    ],
  },
];
