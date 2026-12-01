import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x07). */
export const ITEMS_X07: PracticeItem[] = [
  /* ================= dev-tools: git-basics ================= */
  {
    id: 'dev-tools.git-merge-fast-forward',
    phase: 'dev-tools',
    lesson: 'git-basics',
    kind: 'predict',
    prompt:
      'main đang ở commit C2. Bạn tạo nhánh feature/discount từ C2 và commit F1, F2. Từ đó tới giờ không ai đụng vào main. Bạn đứng ở main và chạy lệnh dưới. Điều gì xảy ra?',
    code: `$ git switch main
$ git merge feature/discount`,
    options: [
      {
        text: 'Git tạo một merge commit mới có hai cha là C2 và F2',
        why: 'Chỉ xảy ra khi dùng --no-ff (hoặc nút "Create a merge commit" trên GitHub). Mặc định, khi fast-forward được thì Git không tạo merge commit.',
      },
      {
        text: 'Git chép F1, F2 thành hai commit mới nằm trên main, hash mới',
        why: 'Đó là việc của rebase hoặc cherry-pick. Merge không bao giờ chép lại commit cũ.',
      },
      {
        text: 'Con trỏ main trượt từ C2 tới F2 (fast-forward); không có commit mới, F1 và F2 giữ nguyên hash',
        correct: true,
        why: 'C2 là tổ tiên của F2 nên không có gì để gộp: Git chỉ dời con trỏ main. Lịch sử là một đường thẳng.',
      },
      {
        text: 'Git báo conflict vì hai nhánh đang trỏ vào hai commit khác nhau',
        why: 'Conflict chỉ xảy ra khi CẢ HAI bên cùng sửa một chỗ so với merge base. main không có thay đổi nào nên không thể conflict.',
      },
    ],
  },
  {
    id: 'dev-tools.git-push-rejected-after-rebase',
    phase: 'dev-tools',
    lesson: 'git-basics',
    kind: 'debug',
    prompt:
      'Nhánh feature/report chỉ mình bạn dùng, đã push để mở PR. Bạn vừa rebase nó lên main mới nhất (có 3 commit mới), rồi push và nhận lỗi dưới. Bước tiếp theo đúng là gì?',
    code: `$ git push
 ! [rejected]  feature/report -> feature/report (non-fast-forward)
error: failed to push some refs to 'github.com:shop/api.git'
hint: Updates were rejected because the tip of your current branch is behind
hint: its remote counterpart.`,
    options: [
      {
        text: 'git push --force-with-lease',
        correct: true,
        why: 'Rebase đã tạo commit mới với hash mới, nên phải ghi đè nhánh trên server. --force-with-lease chỉ ghi đè nếu server vẫn ở đúng commit bạn thấy lần cuối, nên không xoá nhầm commit người khác vừa push.',
      },
      {
        text: 'git pull rồi git push lại',
        why: 'Pull sẽ merge các commit CŨ (trước rebase) vào lại nhánh: mỗi thay đổi xuất hiện hai lần với hai hash, có khi phải giải lại conflict. Đây là cách phổ biến làm lịch sử rối tung.',
      },
      {
        text: 'git push --force',
        why: 'Cũng đẩy lên được, nhưng ghi đè mù: nếu ai đó (hoặc chính bạn từ máy khác) đã push thêm, commit đó biến mất không cảnh báo. --force-with-lease làm cùng việc mà an toàn hơn.',
      },
      {
        text: 'Xoá nhánh trên origin rồi push lại từ đầu',
        why: 'Xoá nhánh thường đóng luôn Pull Request, mất bình luận review và trạng thái CI. Phá huỷ nhiều hơn cần thiết.',
      },
    ],
  },
  {
    id: 'dev-tools.git-update-shared-branch',
    phase: 'dev-tools',
    lesson: 'git-basics',
    kind: 'tradeoff',
    prompt:
      'Nhánh feature/checkout có 3 người cùng push mỗi ngày. main vừa nhận một bản vá bảo mật mà nhánh này cần ngay. Bạn đưa main vào nhánh bằng cách nào?',
    options: [
      {
        text: 'git rebase main rồi git push --force-with-lease',
        why: 'Rebase đổi hash mọi commit của nhánh. Hai người còn lại sẽ thấy "divergent branches" khi pull, dễ reset --hard hoặc force push ngược lại và làm mất commit của nhau.',
      },
      {
        text: 'Cherry-pick từng commit mới của main sang feature/checkout',
        why: 'Tạo bản sao commit với hash khác. Khi feature merge về main, cùng một thay đổi có hai bản, dễ conflict giả. Hợp với một hotfix lẻ, không phải cách cập nhật cả nhánh.',
      },
      {
        text: 'Tạo nhánh mới từ main rồi copy code của feature/checkout sang',
        why: 'Mất toàn bộ lịch sử và tác giả của các commit, đồng đội phải chuyển nhánh giữa chừng. Không cần thiết.',
      },
      {
        text: 'git switch feature/checkout && git pull && git merge main, rồi push bình thường',
        correct: true,
        why: 'Merge chỉ thêm một merge commit, không đổi hash commit nào. Push là fast-forward, đồng đội pull về êm. Với nhánh dùng chung, merge là lựa chọn an toàn.',
      },
    ],
  },
  {
    id: 'dev-tools.git-model-facts',
    phase: 'dev-tools',
    lesson: 'git-basics',
    kind: 'multi',
    prompt: 'Chọn TẤT CẢ các phát biểu đúng về cách Git lưu lịch sử.',
    options: [
      {
        text: 'Một nhánh là một file nhỏ chứa hash của đúng một commit',
        correct: true,
        why: '.git/refs/heads/<tên> chứa 40 ký tự hash (41 byte có xuống dòng). "Commit của nhánh" là mọi commit đi ngược được từ commit đó.',
      },
      {
        text: 'Tạo nhánh mới sẽ chép toàn bộ file của dự án sang một chỗ khác',
        why: 'Không chép gì cả, chỉ ghi một con trỏ. Vì thế tạo nhánh tức thì kể cả với repo hàng triệu commit.',
      },
      {
        text: 'Sửa lời nhắn của một commit cũ làm đổi hash của nó và của mọi commit sau nó',
        correct: true,
        why: 'Hash tính từ nội dung commit, trong đó có hash của cha. Đổi cha thì con đổi hash, dây chuyền tới đầu nhánh.',
      },
      {
        text: 'Merge commit có hai commit cha',
        correct: true,
        why: 'Merge commit ghi lại cả hai đầu nhánh được gộp; git cat-file -p cho thấy hai dòng parent.',
      },
      {
        text: 'git reset --hard xoá vĩnh viễn các commit ngay lập tức',
        why: 'Commit chỉ mất con trỏ, vẫn nằm trong .git và trong reflog khoảng 30 ngày (mục mồ côi) tới khi git gc dọn. Chỉ thay đổi CHƯA commit mới mất thật.',
      },
      {
        text: 'Mỗi commit lưu phần khác biệt (diff) so với commit trước',
        why: 'Commit trỏ tới một tree là ảnh chụp toàn bộ thư mục. File không đổi dùng lại blob cũ nên không tốn thêm chỗ; diff chỉ được tính khi bạn xem.',
      },
    ],
  },
  {
    id: 'dev-tools.git-resolve-conflict-order',
    phase: 'dev-tools',
    lesson: 'git-basics',
    kind: 'order',
    prompt: 'Bạn merge feature/discount vào main và gặp conflict trong pricing.go. Sắp xếp các bước xử lý theo đúng thứ tự.',
    steps: [
      'git merge feature/discount → Git báo CONFLICT trong pricing.go và dừng giữa chừng',
      'git status để xem file nào đang "both modified"',
      'Mở pricing.go, đọc cả hai phần giữa các marker, viết lại đoạn code giữ ý định của cả hai bên, xoá marker',
      'Chạy test để chắc phần vừa gộp đúng logic',
      'git add pricing.go để báo Git file đã được giải quyết',
      'git merge --continue (hoặc git commit) để tạo merge commit',
      'git push origin main',
    ],
    explain:
      'Git dừng ngay khi gặp conflict, git status cho biết phải sửa file nào. Sửa xong phải chạy test TRƯỚC khi đánh dấu xong, vì conflict giải đúng cú pháp vẫn có thể sai logic. git add là cách báo Git file đã sạch marker; chỉ khi mọi file đã add thì merge --continue mới tạo được merge commit, rồi mới push.',
  },
  {
    id: 'dev-tools.git-session-review',
    phase: 'dev-tools',
    lesson: 'git-basics',
    kind: 'review',
    prompt:
      'Repo chưa có file .gitignore. Huy và bạn cùng làm trên nhánh feature/payment. Đọc lịch sử terminal của bạn và đánh dấu những lệnh gây hậu quả.',
    lines: [
      '$ git switch main && git pull',
      '$ git switch -c feature/payment',
      '$ echo "PAYMENT_SECRET=sk_live_9f2c…" >> .env',
      '$ git add -A',
      '$ git commit -m "payment: gọi cổng thanh toán"',
      '$ git push -u origin feature/payment',
      '# Huy push thêm 2 commit lên origin/feature/payment',
      '$ git fetch origin',
      '$ git rebase origin/main',
      '$ git push --force',
      '$ git switch main && git merge --ff-only feature/payment',
    ],
    bugs: [
      {
        line: 4,
        why: 'Không có .gitignore nên git add -A đưa luôn .env chứa secret vào commit, và dòng 6 đã push nó lên server. Secret coi như lộ: phải đổi key ngay, xoá khỏi lịch sử chỉ là bước sau.',
      },
      {
        line: 10,
        why: 'Nhánh dùng chung vừa bị rebase. Nhánh local của bạn không có 2 commit của Huy, nên --force ghi đè và xoá chúng khỏi origin. Vì vừa fetch, kể cả --force-with-lease cũng không chặn được; dòng 11 vì thế đưa vào main một tính năng thiếu phần của Huy.',
      },
    ],
    explain:
      'Tạo .gitignore có .env trước lệnh add đầu tiên, commit một .env.example chỉ có tên biến; nếu secret đã push thì rotate ngay. Với nhánh dùng chung, cập nhật theo main bằng git pull rồi git merge origin/main và push bình thường. Nếu buộc phải rebase thì rebase lên origin/feature/payment trước (để có commit của Huy), dùng --force-with-lease --force-if-includes và báo cả nhóm. Huy vẫn cứu được commit bằng git reflog trên máy anh ấy.',
  },
  {
    id: 'dev-tools.git-merge-vs-rebase-open',
    phase: 'dev-tools',
    lesson: 'git-basics',
    kind: 'open',
    prompt: 'Merge và rebase khác nhau thế nào? Khi nào bạn dùng mỗi cách, và quy tắc nào giúp không làm mất commit của đồng đội?',
    answer:
      'Cả hai đều đưa thay đổi của nhánh này vào nhánh kia. Merge tìm tổ tiên chung, gộp 3 phía và tạo một merge commit có hai cha; commit cũ giữ nguyên hash, lịch sử phản ánh đúng những gì đã xảy ra. Rebase chép lại từng commit của bạn lên đầu nhánh đích, tạo commit mới với hash mới, cho lịch sử thẳng dễ đọc, nhưng vì đã viết lại lịch sử nên nhánh đã push phải force push. Tôi rebase nhánh riêng của mình (kể cả đã mở PR) và push bằng --force-with-lease; với nhánh nhiều người cùng push thì merge main vào; main không bao giờ bị rebase hay force push. Nếu lỡ làm mất commit, git reflog trên máy còn commit đó cứu được trong vài tuần.',
    points: [
      'Merge tạo merge commit hai cha, không đổi hash commit cũ',
      'Rebase chép lại commit với hash mới, lịch sử thẳng',
      'Rebase nhánh đã push buộc phải force push',
      'Chỉ rebase nhánh riêng; nhánh dùng chung thì merge; dùng --force-with-lease',
      'git reflog cứu được commit bị mất trên máy local',
    ],
  },

  /* ================= craft: layered-architecture ================= */
  {
    id: 'craft.di-new-pool-per-request',
    phase: 'craft',
    lesson: 'layered-architecture',
    kind: 'predict',
    prompt:
      'Handler gọi NewOrderService() ở MỖI request; constructor của nó tự mở một connection pool mới (tối đa 10 kết nối) từ DATABASE_URL và không bao giờ đóng. Postgres có max_connections = 100. Chạy load test 50 request đồng thời trong 1 phút. Điều gì dễ xảy ra nhất?',
    code: `func NewOrderService() *OrderService {
    pool := must(pgxpool.New(ctx, os.Getenv("DATABASE_URL")))
    return &OrderService{repo: &PgOrderRepo{pool}}
}
// handler
svc := NewOrderService()
svc.PlaceOrder(ctx, req.SKU, req.Qty, req.Coupon)`,
    options: [
      {
        text: 'Không sao: driver tự nhận ra cùng DATABASE_URL và dùng lại pool cũ',
        why: 'Mỗi lần gọi tạo một object pool riêng, không có cơ chế chia sẻ ngầm nào. Pool cũ vẫn giữ kết nối mở vì không ai đóng nó.',
      },
      {
        text: 'Chỉ chậm hơn một chút vì mỗi request phải bắt tay TCP + xác thực với Postgres',
        why: 'Có chậm thêm vài ms mỗi request, nhưng đó không phải vấn đề lớn nhất: số kết nối tăng mãi theo số request.',
      },
      {
        text: 'Postgres tự nâng max_connections khi tải tăng',
        why: 'max_connections là cấu hình tĩnh, đổi phải restart. Postgres từ chối kết nối vượt giới hạn.',
      },
      {
        text: 'Sau khoảng 100 request, kết nối mới bị từ chối với "FATAL: sorry, too many clients already", và vẫn lỗi cả khi tải đã giảm',
        correct: true,
        why: 'Mỗi request mở ít nhất một kết nối trong một pool không bao giờ được đóng, nên kết nối rò rỉ dần tới giới hạn. Sửa: tạo pool và service MỘT lần ở composition root, tiêm vào handler.',
      },
    ],
  },
  {
    id: 'craft.layered-duplicated-discount-rule',
    phase: 'craft',
    lesson: 'layered-architecture',
    kind: 'debug',
    prompt:
      'Kế toán báo: đơn 4 áo (1 000 000đ) có mã SALE20 từ job đồng bộ sàn được giảm 200 000đ, còn đơn y hệt đặt trên app chỉ được giảm 100 000đ. Log không có lỗi nào. Bạn chạy lệnh dưới. Nguyên nhân và cách sửa?',
    code: `$ grep -rn "SALE20" --include=*.go .
./api/order_handler.go:31:  if in.Coupon == "SALE20" { total -= min(total/5, 100_000) }
./jobs/marketplace_sync.go:58:  if o.Coupon == "SALE20" { total -= total / 5 }`,
    options: [
      {
        text: 'Luật bị copy sang job; trần 100k chỉ được thêm vào handler HTTP. Tách luật vào service (applyCoupon) mà cả handler và job cùng gọi, thêm unit test cho trần',
        correct: true,
        why: 'Hai bản của cùng một luật đã lệch nhau đúng như con số kế toán thấy. Fat controller nhốt luật trong hàm HTTP nên kênh thứ hai buộc phải copy. Một nơi ở cho luật là cách sửa tận gốc.',
      },
      {
        text: 'Job chạy song song nhiều worker gây race condition khi tính total',
        why: 'Race làm sai bộ đếm hay tồn kho một cách ngẫu nhiên, còn đây là sai lệch đều đặn đúng 100 000đ mỗi đơn, khớp với công thức thiếu trần.',
      },
      {
        text: 'Job chạy theo giờ UTC nên áp nhầm chương trình khuyến mãi của hôm trước',
        why: 'Nghe hợp lý nhưng grep đã cho thấy hai công thức khác nhau. Lỗi múi giờ không biến min(total/5, 100k) thành total/5.',
      },
      {
        text: 'Kiểu numeric của Postgres làm tròn sai khi job ghi số tiền lớn',
        why: '1 000 000 và 800 000 đều là số nguyên nhỏ, không có làm tròn nào. Con số sai được tính ra trước khi chạm database.',
      },
    ],
  },
  {
    id: 'craft.layered-transaction-boundary',
    phase: 'craft',
    lesson: 'layered-architecture',
    kind: 'tradeoff',
    prompt:
      'Tạo đơn cần hai thao tác: trừ tồn kho (UPDATE … WHERE stock >= qty) và ghi đơn (INSERT). Endpoint HTTP, job nền và unit test đều gọi OrderService.placeOrder. Đặt ranh giới transaction ở đâu?',
    options: [
      {
        text: 'Ở controller, mở transaction quanh lời gọi service',
        why: 'Job nền và test gọi thẳng service sẽ chạy KHÔNG có transaction. Controller còn bị kéo phụ thuộc vào database.',
      },
      {
        text: 'Mỗi hàm repository tự BEGIN/COMMIT',
        why: 'Mỗi câu SQL thành một transaction riêng: UPDATE kho commit xong, INSERT lỗi thì kho đã bị trừ mà không có đơn.',
      },
      {
        text: 'Ở phương thức service placeOrder (@Transactional, unit of work, InTx), quanh đúng nhóm thao tác phải cùng thành công, và không gọi HTTP ra ngoài bên trong',
        correct: true,
        why: 'Service biết bước nào phải nguyên tử, và mọi kênh gọi service đều được hưởng cùng ranh giới. Giữ transaction ngắn để không chiếm connection khi chờ dịch vụ ngoài.',
      },
      {
        text: 'Không cần transaction, vì UPDATE có điều kiện stock >= qty đã chống bán quá',
        why: 'Điều kiện đó chống hai request cùng lấy món cuối, nhưng không giúp khi INSERT thất bại sau UPDATE: vẫn cần rollback cả hai.',
      },
    ],
  },
  {
    id: 'craft.layered-violations',
    phase: 'craft',
    lesson: 'layered-architecture',
    kind: 'multi',
    prompt: 'Chọn TẤT CẢ những điểm vi phạm nguyên tắc phân tầng controller / service / repository.',
    options: [
      {
        text: 'OrderService.placeOrder nhận HttpServletRequest để tự đọc sku và qty',
        correct: true,
        why: 'Service biết HTTP thì job nền, consumer Kafka hay unit test không gọi được nó nếu không dựng request giả.',
      },
      {
        text: 'Controller bắt OutOfStockException và trả 409 Conflict',
        why: 'Đúng chỗ: chọn status code là việc của tầng HTTP. Service chỉ báo lỗi nghiệp vụ.',
      },
      {
        text: 'Repository thấy UPDATE ảnh hưởng 0 dòng thì ném ResponseStatusException(409)',
        correct: true,
        why: 'Repository quyết định cả nghiệp vụ lẫn HTTP. Nó chỉ nên trả false/0, để service quyết định "hết hàng" và controller quyết định 409.',
      },
      {
        text: 'Controller trả thẳng entity Order (có cột cost_price) làm JSON response',
        correct: true,
        why: 'Lộ giá vốn ra ngoài và trói API vào schema database. Dùng DTO OrderResponse ở biên.',
      },
      {
        text: 'Service gọi repo.reserveStock rồi tự quyết định ném OutOfStockException',
        why: 'Đúng vai: "hết hàng thì làm gì" là luật nghiệp vụ.',
      },
      {
        text: 'Repository chứa câu UPDATE products SET stock = stock - :qty WHERE sku = :sku AND stock >= :qty',
        why: 'Điều kiện nằm trong SQL để thao tác nguyên tử; đây là chi tiết lưu trữ. Quyết định nghiệp vụ khi không đủ hàng vẫn nằm ở service.',
      },
    ],
  },
  {
    id: 'craft.layered-service-review',
    phase: 'craft',
    lesson: 'layered-architecture',
    kind: 'review',
    prompt:
      'OrderService được đăng ký là singleton và dùng chung cho mọi request. Đọc code (TypeScript) và đánh dấu các dòng có lỗi thiết kế hoặc lỗi chạy thật.',
    lines: [
      'export class OrderService {',
      '  private lastOrder?: Order;',
      '  constructor(private readonly repo: OrderRepository) {}',
      '',
      '  async placeOrder(req: Request): Promise<Order> {',
      '    const { sku, qty, coupon } = req.body;',
      '    const repo = new PgOrderRepo(new Pool({ connectionString: process.env.DATABASE_URL }));',
      '    const p = await repo.findProduct(sku);',
      '    const total = applyCoupon(p.price * qty, coupon);',
      '    if (!(await repo.reserveStock(sku, qty))) throw new OutOfStockError(sku);',
      '    this.lastOrder = await repo.save({ sku, qty, total });',
      '    return this.lastOrder;',
      '  }',
      '}',
    ],
    bugs: [
      {
        line: 5,
        why: 'Service nhận Request của Express: nó biết HTTP, nên job nền và unit test phải dựng request giả mới gọi được. Nên nhận giá trị thuần (sku, qty, coupon).',
      },
      {
        line: 7,
        why: 'Bỏ qua this.repo được tiêm, tự new adapter và một Pool mới mỗi lần gọi: test không thay được bằng fake, và mỗi request rò rỉ thêm kết nối tới Postgres.',
      },
      {
        line: 11,
        why: 'Ghi dữ liệu của request vào field của một singleton: hai request đồng thời ghi đè nhau, khách A có thể nhận đơn của khách B.',
      },
    ],
    explain:
      'placeOrder(sku, qty, coupon) nhận giá trị thuần; dùng this.repo đã tiêm qua constructor (pool tạo một lần ở composition root); trả về biến cục bộ thay vì field. Thêm nữa: reserveStock và save phải nằm trong cùng một transaction (this.tx.run(async () => …)) để INSERT lỗi thì kho được trả lại.',
  },
  {
    id: 'craft.layered-test-time-estimate',
    phase: 'craft',
    lesson: 'layered-architecture',
    kind: 'estimate',
    prompt:
      'Bộ test luật giá có 200 ca. Bản fat controller: mỗi ca đi qua HTTP giả + Postgres thật mất 40 ms, cộng 3 s khởi động container mỗi lần chạy. Bản phân tầng với fake repository: 2 ms mỗi ca, không cần container. Team 6 dev, mỗi người chạy bộ test 30 lần/ngày. Mỗi ngày cả team chờ thêm bao nhiêu PHÚT với bản fat controller?',
    answer: 32,
    unit: 'phút',
    tolerance: 2,
    solution:
      'Fat: 200 × 40 ms = 8 s, cộng 3 s khởi động = 11 s mỗi lần chạy. Phân tầng: 200 × 2 ms = 0.4 s. Chênh 10.6 s mỗi lần. Số lần chạy mỗi ngày: 6 × 30 = 180. Tổng: 180 × 10.6 s ≈ 1 908 s ≈ 32 phút. Chưa tính cái giá lớn hơn: test chậm thì người ta chạy ít đi, bug lọt xa hơn.',
  },
  {
    id: 'craft.layered-refactor-order',
    phase: 'craft',
    lesson: 'layered-architecture',
    kind: 'order',
    prompt: 'Bạn được giao tách một fat controller POST /orders (HTTP + luật giá + SQL trong một hàm) thành ba tầng mà không làm vỡ production. Sắp xếp các bước.',
    steps: [
      'Viết vài integration test gọi POST /orders với Postgres thật, chụp lại hành vi hiện tại (201, 409, total)',
      'Chuyển từng câu SQL trong handler thành hàm của OrderRepository (PgOrderRepo); handler tạm gọi các hàm này',
      'Chuyển tính tiền + giữ hàng + lưu đơn vào OrderService.placeOrder nhận giá trị thuần, nhận repository qua constructor, đặt transaction ở đây',
      'Rút handler còn: parse/validate DTO → gọi service → map kết quả và lỗi sang status code',
      'Viết unit test cho luật giá với FakeOrderRepo (trần 100k, hết hàng…)',
      'Cho job nền gọi cùng OrderService và xoá bản copy luật trong job',
    ],
    explain:
      'Integration test đi trước làm lưới an toàn cho mọi bước sau. Phải có repository trước thì service mới có thứ để gọi; có service rồi mới rút gọn được handler. Unit test với fake chỉ khả thi khi service đã nhận repository qua constructor. Cuối cùng mới chuyển job sang service, sau khi luật đã được test kỹ, để bản copy cũ có thể xoá an toàn.',
  },
  {
    id: 'craft.layered-di-open',
    phase: 'craft',
    lesson: 'layered-architecture',
    kind: 'open',
    prompt: 'Dependency injection là gì? Composition root nằm ở đâu? Vì sao DI giúp test dễ hơn, và khi nào thì tạo interface là thừa?',
    answer:
      'DI là việc một class không tự tạo thứ nó phụ thuộc mà nhận từ bên ngoài, thường qua constructor: OrderService(OrderRepository repo). Composition root là chỗ duy nhất, lúc khởi động (main() hoặc DI container như Spring, ASP.NET Core), tạo pool, adapter Postgres, service, controller và nối chúng với nhau. Nhờ service chỉ phụ thuộc interface, test có thể tự nối một FakeOrderRepo trong RAM và chạy luật nghiệp vụ trong vài mili giây, không cần database; production nối bản Postgres. Interface chỉ đáng tạo ở ranh giới I/O hoặc nơi thật sự có hai cài đặt (database, cổng thanh toán, email, đồng hồ); một hàm thuần như applyCoupon hay một class chỉ có một cài đặt thì gọi thẳng, thêm interface chỉ là over-engineering.',
    points: [
      'Class nhận phụ thuộc từ ngoài (constructor) thay vì tự new',
      'Composition root: một chỗ lúc khởi động nối mọi thứ; container hoặc nối tay',
      'Test tiêm fake thay cho database, chạy nhanh và cô lập',
      'Interface ở ranh giới I/O, không cho mọi class',
    ],
  },
];
