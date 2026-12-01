import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x17). */
export const ITEMS_X17: PracticeItem[] = [
  /* ================= cors-cookies ================= */
  {
    id: 'api.cors-wildcard-credentials',
    phase: 'api',
    lesson: 'cors-cookies',
    kind: 'debug',
    prompt:
      'Frontend ở https://app.shop.vn gọi fetch("https://api.shop.vn/cart", { credentials: "include" }). Server Express dùng app.use(cors()). Console Chrome báo lỗi như dưới. Cách sửa đúng là gì?',
    code: `Access to fetch at 'https://api.shop.vn/cart' from origin 'https://app.shop.vn'
has been blocked by CORS policy: The value of the 'Access-Control-Allow-Origin'
header in the response must not be the wildcard '*' when the request's
credentials mode is 'include'.`,
    options: [
      {
        text: 'Thêm mode: "no-cors" vào fetch để trình duyệt không kiểm CORS nữa',
        why: 'no-cors vẫn gửi request nhưng response thành "opaque": JS không đọc được status lẫn body. Hết lỗi trên console nhưng frontend không có dữ liệu.',
      },
      {
        text: 'Bỏ credentials: "include" để Access-Control-Allow-Origin: * được chấp nhận',
        why: 'Hết lỗi CORS thật, nhưng cookie phiên không còn được gửi nên API trả 401. Chỉ hợp với API không cần đăng nhập bằng cookie.',
      },
      {
        text: 'Cấu hình cors({ origin: ["https://app.shop.vn"], credentials: true }) để server trả đúng origin đó kèm Access-Control-Allow-Credentials: true',
        correct: true,
        why: 'Với request có credentials, chuẩn Fetch đòi ACAO bằng đúng origin gọi (không phải *) và Allow-Credentials: true. Danh sách cho phép so khớp chính xác, thư viện tự thêm Vary: Origin.',
      },
      {
        text: 'Thêm add_header Access-Control-Allow-Origin * ở nginx phía trước cho chắc',
        why: 'Response sẽ có hai dòng Access-Control-Allow-Origin, trình duyệt báo "contains multiple values" và vẫn chặn. Và * vẫn bị cấm khi có credentials.',
      },
    ],
  },
  {
    id: 'api.cors-simple-post-runs',
    phase: 'api',
    lesson: 'cors-cookies',
    kind: 'predict',
    prompt:
      'bank.vn đặt cookie phiên "sid=…; HttpOnly; Secure; SameSite=None". API chỉ cho phép CORS từ https://app.bank.vn. Người dùng đang đăng nhập mở evil.com, trang này tự submit một <form method="POST" action="https://bank.vn/transfer"> với dữ liệu dạng urlencoded. Điều gì xảy ra?',
    options: [
      {
        text: 'Trình duyệt gửi preflight OPTIONS, server không cho evil.com nên POST không bao giờ được gửi',
        why: 'Form POST urlencoded là request "đơn giản": không có preflight. CORS không áp dụng cho việc điều hướng bằng form.',
      },
      {
        text: 'Request đi kèm cookie sid, server chạy handler chuyển tiền; CORS không ngăn được vì nó chỉ quyết định JS có đọc được response hay không',
        correct: true,
        why: 'SameSite=None cho phép cookie đi cross-site, request đơn giản được gửi ngay. Đây là CSRF: phải chặn bằng SameSite=Lax/Strict và CSRF token, không phải bằng CORS.',
      },
      {
        text: 'Request được gửi nhưng không có cookie vì api chỉ cho phép CORS từ app.bank.vn',
        why: 'Việc gửi cookie do thuộc tính SameSite quyết định, không do cấu hình CORS của server. Trình duyệt không biết server cho phép origin nào trước khi gửi.',
      },
      {
        text: 'Trình duyệt chặn vì evil.com và bank.vn khác site',
        why: 'Khác site chỉ ảnh hưởng tới cookie có SameSite=Lax/Strict. Với SameSite=None, cookie vẫn đi và form vẫn được submit.',
      },
    ],
  },
  {
    id: 'api.cors-preflight-401',
    phase: 'api',
    lesson: 'cors-cookies',
    kind: 'debug',
    prompt:
      'GET từ frontend chạy bình thường, nhưng mọi PUT/DELETE đều báo lỗi CORS. Access log của API chỉ có các dòng như dưới, không thấy PUT nào. Nguyên nhân có khả năng nhất?',
    code: `10:02:11 OPTIONS /orders/7 401 0.4ms
10:02:15 OPTIONS /orders/9 401 0.3ms
10:03:40 GET     /orders/7 200 12ms`,
    options: [
      {
        text: 'Access-Control-Max-Age quá thấp nên trình duyệt phải hỏi lại liên tục',
        why: 'Max-Age thấp chỉ làm thêm preflight, không làm preflight thất bại. Ở đây preflight bị trả 401.',
      },
      {
        text: 'Cookie phiên có SameSite=Lax nên PUT bị chặn',
        why: 'app và api cùng site thì Lax vẫn gửi cookie. Và log cho thấy PUT chưa từng tới server: request hỏng từ bước preflight.',
      },
      {
        text: 'Frontend quên credentials: "include" ở các lệnh PUT',
        why: 'Thiếu credentials thì PUT vẫn được gửi (rồi nhận 401 vì không có cookie), chứ không dừng ở OPTIONS.',
      },
      {
        text: 'Middleware xác thực đứng trước middleware CORS; preflight không bao giờ mang cookie/token nên bị trả 401, thiếu header CORS',
        correct: true,
        why: 'Preflight không có credentials theo chuẩn. Phải để CORS xử lý OPTIONS trước lớp xác thực (hoặc cho OPTIONS đi qua auth). GET đơn giản không cần preflight nên vẫn chạy.',
      },
    ],
  },
  {
    id: 'api.cors-origin-vs-site',
    phase: 'api',
    lesson: 'cors-cookies',
    kind: 'multi',
    prompt:
      'Frontend ở https://app.shop.vn, API ở https://api.shop.vn, cookie phiên của API là "sid=…; HttpOnly; Secure; SameSite=Lax" (không có Domain). Chọn TẤT CẢ phát biểu đúng.',
    options: [
      {
        text: 'Hai địa chỉ này khác origin, nên JS trên app.shop.vn chỉ đọc được response nếu API trả header CORS phù hợp',
        correct: true,
        why: 'Origin = scheme + host + port; host khác là khác origin.',
      },
      {
        text: 'Hai địa chỉ này cùng site (shop.vn), nên fetch có credentials: "include" từ app.shop.vn vẫn gửi kèm cookie Lax',
        correct: true,
        why: 'SameSite xét theo site (eTLD+1), không theo origin. Cùng site thì Lax không cản.',
      },
      {
        text: 'Vì cùng site nên không cần cấu hình CORS',
        why: 'CORS xét theo origin. Cùng site nhưng khác origin vẫn cần Access-Control-Allow-Origin đúng.',
      },
      {
        text: 'document.cookie trên app.shop.vn đọc được sid để tự gắn vào header',
        why: 'sid là cookie host-only của api.shop.vn và có HttpOnly: JS ở đâu cũng không đọc được. Trình duyệt tự gắn nó khi gửi request.',
      },
      {
        text: 'http://app.shop.vn và https://app.shop.vn là cùng origin',
        why: 'Khác scheme là khác origin (và theo "schemeful same-site" hiện nay cũng là khác site).',
      },
      {
        text: 'Nếu frontend chuyển sang tên miền shop-admin.vercel.app, cookie Lax sẽ không còn được gửi khi fetch tới API',
        correct: true,
        why: 'vercel.app nằm trong danh sách hậu tố công khai, nên shop-admin.vercel.app là một site khác shop.vn. Request thành cross-site, Lax không gửi; phải dùng None; Secure hoặc token trong header Authorization.',
      },
    ],
  },
  {
    id: 'api.cors-middleware-review',
    phase: 'api',
    lesson: 'cors-cookies',
    kind: 'review',
    prompt:
      'Middleware CORS tự viết cho API ở api.shop.vn (frontend ở app.shop.vn, có CDN phía trước). Đánh dấu các dòng có lỗi.',
    lines: [
      'app.use(authenticate);',
      'app.use((req, res, next) => {',
      '  const origin = req.headers.origin ?? "";',
      '  if (origin.endsWith("shop.vn")) {',
      '    res.setHeader("Access-Control-Allow-Origin", origin);',
      '    res.setHeader("Access-Control-Allow-Credentials", "true");',
      '  }',
      '  if (req.method === "OPTIONS") {',
      '    res.setHeader("Access-Control-Allow-Methods", "GET, PUT, DELETE");',
      '    res.setHeader("Access-Control-Allow-Headers", "Content-Type");',
      '    res.setHeader("Access-Control-Max-Age", "600");',
      '    return res.sendStatus(204);',
      '  }',
      '  next();',
      '});',
      'res.cookie("sid", sid, { httpOnly: true, secure: true, sameSite: "none" });',
    ],
    bugs: [
      { line: 1, why: 'Xác thực đứng trước CORS: preflight OPTIONS không mang cookie nên bị 401 và thiếu header CORS, mọi PUT/DELETE hỏng.' },
      { line: 4, why: 'endsWith("shop.vn") khớp cả https://evilshop.vn. Phải so khớp chính xác với một tập origin cho phép.' },
      {
        line: 5,
        why: 'ACAO thay đổi theo Origin nhưng không có Vary: Origin; CDN có thể cache response của origin này rồi phát cho origin khác, gây lỗi CORS ngẫu nhiên.',
      },
      {
        line: 16,
        why: 'Frontend và API cùng site shop.vn nên không cần SameSite=None. None cho cookie đi kèm cả request từ site lạ, mở đường cho CSRF; dùng Lax.',
      },
    ],
    explain:
      'Đặt CORS trước authenticate; dùng Set chứa đúng "https://app.shop.vn" thay cho endsWith; thêm res.append("Vary", "Origin") cho mọi response; cookie phiên dùng SameSite=Lax. Hoặc dùng thư viện cors với origin là mảng, nó tự xử lý Vary và preflight.',
  },
  {
    id: 'api.cors-preflight-order',
    phase: 'api',
    lesson: 'cors-cookies',
    kind: 'order',
    prompt:
      'JS trên https://app.shop.vn gọi fetch PUT JSON tới https://api.shop.vn với credentials: "include", và server đã cấu hình CORS đúng. Sắp xếp các sự kiện theo thứ tự xảy ra.',
    steps: [
      'Trình duyệt thấy PUT + Content-Type: application/json không phải request đơn giản',
      'Trình duyệt gửi OPTIONS kèm Origin, Access-Control-Request-Method: PUT, không có cookie',
      'Server trả 204 với Access-Control-Allow-Origin: https://app.shop.vn, Allow-Credentials: true, Allow-Methods, Max-Age',
      'Trình duyệt chấm preflight đạt và lưu kết quả vào cache theo Max-Age',
      'Trình duyệt gửi PUT thật, kèm Origin và Cookie: sid',
      'Server chạy handler, trả 200 kèm lại header CORS; trình duyệt kiểm rồi trao response cho JS',
    ],
    explain:
      'Request không đơn giản phải được phép trước khi rời trình duyệt: preflight (không credentials) → kiểm → cache → mới gửi request thật có cookie. Response thật cũng phải có ACAO + Allow-Credentials thì JS mới đọc được; lần gọi sau trong thời hạn Max-Age bỏ qua bước OPTIONS.',
  },
  {
    id: 'api.cors-explain',
    phase: 'api',
    lesson: 'cors-cookies',
    kind: 'open',
    prompt:
      'Phỏng vấn: "CORS là gì? Vì sao bật CORS chặt không làm API an toàn hơn trước kẻ tấn công dùng curl? CORS khác SameSite cookie thế nào?"',
    answer:
      'CORS là cơ chế để server nới same-origin policy của trình duyệt: server trả Access-Control-Allow-Origin (và Allow-Credentials khi có cookie) để cho JS của một origin khác đọc response. Với request không đơn giản (PUT, JSON, header Authorization), trình duyệt hỏi trước bằng preflight OPTIONS. CORS do trình duyệt thi hành để bảo vệ người dùng khỏi trang web khác đọc dữ liệu của họ; curl, Postman, bot không thi hành nó, gửi Origin giả cũng được, nên bảo vệ server phải là xác thực và phân quyền. CORS cũng không chặn request đơn giản tới server (form POST vẫn chạy handler), nên không chống được CSRF. SameSite là thuộc tính cookie quyết định cookie có được gửi kèm request cross-site hay không, xét theo site (eTLD+1) chứ không theo origin; nó là lớp chống CSRF chính cùng CSRF token.',
    points: [
      'Same-origin policy và CORS là cách server cho phép origin khác đọc response (ACAO, Allow-Credentials, không dùng * khi có cookie)',
      'Preflight OPTIONS cho request không đơn giản; request đơn giản vẫn tới server và chạy handler',
      'CORS do trình duyệt thi hành, không bảo vệ server trước curl/bot; cần xác thực, phân quyền',
      'SameSite quyết định cookie có đi theo request cross-site, xét theo site chứ không theo origin; chống CSRF cùng CSRF token',
    ],
  },

  /* ================= authorization-rbac ================= */
  {
    id: 'api.authz-rbac-idor',
    phase: 'api',
    lesson: 'authorization-rbac',
    kind: 'predict',
    prompt:
      'Endpoint dưới đã có RBAC. Customer An (user 17) đăng nhập và gọi GET /orders/1002, đơn của Bình (user 42). Kết quả là gì?',
    code: `app.get("/orders/:id", requirePerm("orders:read"), async (req, res) => {
  const { rows } = await db.query("SELECT * FROM orders WHERE id = $1", [req.params.id]);
  if (!rows.length) return res.status(404).end();
  res.json(rows[0]);
});
-- role_permissions: ('customer','orders:read'), ('customer','profile:update')`,
    options: [
      {
        text: '403, vì đơn 1002 không phải của An',
        why: 'Không dòng nào so user_id với người gọi. requirePerm chỉ xét role customer có orders:read hay không.',
      },
      {
        text: '404, vì truy vấn không tìm thấy đơn của An',
        why: 'Truy vấn chỉ lọc theo id; đơn 1002 có tồn tại nên trả về 1 dòng.',
      },
      {
        text: '200 kèm toàn bộ đơn của Bình: RBAC cho qua vì customer được đọc đơn hàng, và truy vấn không lọc theo chủ sở hữu',
        correct: true,
        why: 'Đây là IDOR/BOLA. RBAC trả lời "loại user này được đọc orders không", không trả lời "đơn này của ai". Sửa: WHERE id = $1 AND user_id = $2 với $2 lấy từ token.',
      },
      {
        text: '401, vì token của An không có quyền trên đơn 1002',
        why: '401 là chưa xác thực. Token của An hợp lệ; xác thực không biết gì về quyền sở hữu bản ghi.',
      },
    ],
  },
  {
    id: 'api.authz-uuid-fix',
    phase: 'api',
    lesson: 'authorization-rbac',
    kind: 'tradeoff',
    prompt:
      'Pentest báo IDOR ở GET /invoices/{id} (id tăng dần, user này xem được hoá đơn của user khác). Team đề xuất vài cách sửa trong sprint này. Bạn chọn cách nào?',
    options: [
      {
        text: 'Đổi id sang UUIDv4 để không đoán được nữa',
        why: 'Khó đoán không phải là có quyền: id vẫn lộ qua link chia sẻ, email, log, API khác. Có thể làm thêm, nhưng không thay được kiểm tra sở hữu.',
      },
      {
        text: 'Thêm điều kiện sở hữu vào truy vấn (WHERE id = $1 AND user_id = $2, $2 từ token), trả 404 khi không khớp, và thêm test âm "user A đọc hoá đơn của B"',
        correct: true,
        why: 'Sửa đúng gốc lỗi ở tầng dữ liệu; 404 không để lộ hoá đơn có tồn tại; test âm giữ lỗi không quay lại. Áp dụng cho mọi endpoint nhận id (PDF, export…).',
      },
      {
        text: 'Thêm rate limit 10 request/phút cho endpoint này',
        why: 'Chỉ làm chậm việc dò: 10 request/phút vẫn là 14.400 hoá đơn/ngày. Người có sẵn id không cần dò.',
      },
      {
        text: 'Ẩn đường dẫn hoá đơn khỏi giao diện, chỉ hiện nút tải cho chủ hoá đơn',
        why: 'Ẩn trên giao diện không ngăn ai gọi API bằng curl hay DevTools.',
      },
    ],
  },
  {
    id: 'api.authz-mass-assignment',
    phase: 'api',
    lesson: 'authorization-rbac',
    kind: 'debug',
    prompt:
      'Một customer bỗng truy cập được trang quản trị. Audit cho thấy chuỗi request dưới. API dùng RBAC tra quyền từ cột users.role ở mỗi request. Nguyên nhân gốc là gì?',
    code: `10:20 PATCH /me  {"name":"Tú","phone":"0903…","role":"admin"}  → 200
10:21 GET   /admin/users                                        → 200
// handler PATCH /me
await User.update(req.body, { where: { id: req.user.id } });`,
    options: [
      {
        text: 'Mass assignment: handler bind nguyên body vào entity User nên trường role cũng được ghi; RBAC sau đó làm đúng việc của nó trên dữ liệu đã bị sửa',
        correct: true,
        why: 'Sửa bằng DTO danh sách trắng (chỉ name, phone), không bao giờ nhận role/tenant_id/user_id từ body; đổi role qua endpoint admin riêng có users:manage và audit log.',
      },
      {
        text: 'Endpoint /admin/users thiếu requirePerm',
        why: 'Có thể đúng ở chỗ khác, nhưng ở đây RBAC đọc users.role, và role của user này đã thành admin một phút trước đó. Kể cả có requirePerm thì vẫn cho qua.',
      },
      {
        text: 'Token JWT bị giả mạo chữ ký',
        why: 'Không có dấu hiệu nào: request dùng token thật của user, chỉ có body chứa thêm trường role.',
      },
      {
        text: 'PATCH /me thiếu kiểm tra sở hữu, user sửa được hồ sơ người khác',
        why: '/me lấy id từ token (where id = req.user.id), user chỉ sửa chính mình. Lỗi là sửa được trường không được phép, không phải bản ghi của người khác.',
      },
    ],
  },
  {
    id: 'api.authz-trusted-identity',
    phase: 'api',
    lesson: 'authorization-rbac',
    kind: 'multi',
    prompt:
      'API SaaS nhiều cửa hàng (tenant), xác thực bằng JWT ký RS256 hoặc session cookie. Server được phép dùng giá trị nào dưới đây để xác định NGƯỜI GỌI và TENANT khi lọc dữ liệu? Chọn tất cả.',
    options: [
      { text: 'Claim sub trong JWT sau khi đã kiểm chữ ký và hạn dùng', correct: true, why: 'Chữ ký do server (hoặc IdP tin cậy) tạo, người dùng không sửa được.' },
      { text: 'Claim tid (tenant) trong JWT đã kiểm chữ ký', correct: true, why: 'Tenant gắn với danh tính đã xác thực, an toàn để lọc tenant_id.' },
      {
        text: 'user_id trong session server tra được từ cookie sid HttpOnly',
        correct: true,
        why: 'Session lưu ở server; cookie chỉ là khoá tra cứu ngẫu nhiên, người dùng không tự đặt được user_id.',
      },
      { text: 'Header X-Tenant-Id do frontend gửi', why: 'Ai cũng gửi được header tuỳ ý bằng curl. Chỉ dùng khi đối chiếu với tenant trong token.' },
      { text: 'Trường user_id trong JSON body', why: 'Dữ liệu người dùng tự gõ; dùng nó để lọc là mời IDOR và mass assignment.' },
      {
        text: 'Subdomain shop5.app.vn trong Host, không đối chiếu với token',
        why: 'Người dùng tenant 9 vẫn gọi được shop5.app.vn với token của mình. Subdomain chỉ dùng để định tuyến, phải kiểm khớp với tenant trong token.',
      },
    ],
  },
  {
    id: 'api.authz-review-routes',
    phase: 'api',
    lesson: 'authorization-rbac',
    kind: 'review',
    prompt: 'Review đoạn route Express dưới đây (authn đã gắn req.user từ JWT). Đánh dấu các dòng có lỗi phân quyền.',
    lines: [
      'app.use(authn);',
      'app.get("/orders/:id", requirePerm("orders:read"), async (req, res) => {',
      '  const { rows } = await db.query(',
      '    "SELECT * FROM orders WHERE id = $1 AND user_id = $2", [req.params.id, req.user.id]);',
      '  if (!rows.length) return res.status(404).end();',
      '  res.json(rows[0]);',
      '});',
      'app.get("/orders/:id/invoice.pdf", requirePerm("orders:read"), async (req, res) => {',
      '  const r = await db.query("SELECT pdf FROM invoices WHERE order_id = $1", [req.params.id]);',
      '  res.type("pdf").send(r.rows[0]?.pdf);',
      '});',
      'app.patch("/me", requirePerm("profile:update"), async (req, res) => {',
      '  await User.update(req.body, { where: { id: req.user.id } });',
      '  res.status(204).end();',
      '});',
      'app.get("/admin/users", async (req, res) => {',
      '  if (req.headers["x-role"] !== "admin") return res.status(403).end();',
      '  res.json((await db.query("SELECT id, name, email FROM users")).rows);',
      '});',
    ],
    bugs: [
      {
        line: 9,
        why: 'Endpoint phụ quên kiểm tra sở hữu: ai có orders:read cũng tải được hoá đơn của mọi đơn. Phải JOIN orders và lọc user_id = req.user.id, không có thì 404.',
      },
      { line: 13, why: 'Mass assignment: bind nguyên body vào User, gửi {"role":"admin"} là tự lên admin. Dùng DTO chỉ name, phone.' },
      {
        line: 17,
        why: 'Tin header x-role do client gửi: ai cũng tự đặt được. Phải dùng requirePerm("users:manage") dựa trên quyền tra từ token/DB.',
      },
    ],
    explain:
      'Dòng 4 làm đúng (sở hữu trong WHERE, 404). Các lỗi còn lại là ba tầng phân quyền bị bỏ sót: bản ghi (invoice.pdf), trường (PATCH /me), endpoint (admin dựa vào header). Cách bền: repository luôn nhận userId, DTO danh sách trắng, và khai báo quyền tập trung cho mọi route với mặc định từ chối.',
  },
  {
    id: 'api.authz-enumerate-time',
    phase: 'api',
    lesson: 'authorization-rbac',
    kind: 'estimate',
    prompt:
      'API có lỗi IDOR ở GET /orders/{id}, id tăng dần từ 1 tới khoảng 240.000. Kẻ tấn công dùng một tài khoản customer, chạy script 40 request/giây (không bị rate limit). Mất khoảng bao nhiêu PHÚT để tải hết toàn bộ đơn hàng?',
    answer: 100,
    unit: 'phút',
    solution:
      '240.000 request ÷ 40 request/giây = 6.000 giây ≈ 100 phút. Chưa tới hai tiếng cho toàn bộ dữ liệu khách hàng, bằng một tài khoản thật. Rate limit 1 request/giây kéo dài thành ~67 giờ nhưng vẫn lộ hết; chỉ kiểm tra sở hữu mới sửa được.',
  },
  {
    id: 'api.authz-pipeline-order',
    phase: 'api',
    lesson: 'authorization-rbac',
    kind: 'order',
    prompt: 'Sắp xếp các bước xử lý một request PATCH /orders/{id} trong API làm đúng phân quyền, theo thứ tự chạy.',
    steps: [
      'Kiểm chữ ký và hạn dùng của token, lấy sub và tid (sai → 401)',
      'RBAC: role của user có quyền orders:update không (thiếu → 403)',
      'Parse body vào DTO chỉ gồm các trường được sửa (trường lạ → 400)',
      'UPDATE … WHERE id = $1 AND user_id = $2 AND tenant_id = $3 với $2, $3 từ token',
      'Không dòng nào bị cập nhật → 404; có → ghi audit log và trả DTO đầu ra',
    ],
    explain:
      'Xác thực trước để biết người gọi; tầng endpoint (RBAC) rẻ nên chặn sớm; DTO lọc trường trước khi chạm DB; điều kiện sở hữu và tenant nằm ngay trong câu UPDATE để không có khe giữa kiểm tra và ghi; 0 dòng nghĩa là không tồn tại hoặc không phải của anh, đều trả 404.',
  },
  {
    id: 'api.authz-explain',
    phase: 'api',
    lesson: 'authorization-rbac',
    kind: 'open',
    prompt:
      'Phỏng vấn: "Xác thực và phân quyền khác nhau thế nào? Hệ thống đã có RBAC thì còn bị IDOR không? Bạn sửa IDOR ra sao?"',
    answer:
      'Xác thực trả lời "anh là ai" (kiểm token/session, sai thì 401); phân quyền trả lời "anh được làm gì, với bản ghi nào" (sai thì 403 hoặc 404). RBAC gán permission cho role và kiểm ở tầng endpoint, nên chặn được customer gọi API admin. Nhưng RBAC không biết bản ghi thuộc về ai: customer được đọc đơn hàng nói chung, đổi id trong URL là đọc được đơn của người khác, đó là IDOR (BOLA). Sửa bằng cách đưa điều kiện sở hữu vào truy vấn, WHERE id = $1 AND user_id = $2 với user_id và tenant_id lấy từ token, không có dòng thì trả 404 để không lộ sự tồn tại. Kèm theo: DTO danh sách trắng chống mass assignment, kiểm quyền tập trung với mặc định từ chối, test âm "user A đọc dữ liệu của B", và có thể bật Row-Level Security của PostgreSQL cho multi-tenant.',
    points: [
      'Xác thực (ai, 401) khác phân quyền (được làm gì với cái gì, 403/404)',
      'RBAC kiểm ở tầng endpoint, không chặn được IDOR vì không biết bản ghi của ai',
      'Sửa IDOR: điều kiện sở hữu trong truy vấn với user_id/tenant_id từ token, trả 404',
      'UUID hay ẩn giao diện không phải là sửa; cần test âm và kiểm tra tập trung',
    ],
  },
];
