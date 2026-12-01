import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x18). */
export const ITEMS_X18: PracticeItem[] = [
  /* ================= api: crypto-basics ================= */
  {
    id: 'api.crypto-checksum-mirror',
    phase: 'api',
    lesson: 'crypto-basics',
    kind: 'predict',
    prompt:
      'Máy deploy tải shop-api.tar.gz và file SHA256SUMS từ cùng một mirror của bên thứ ba, rồi chạy sha256sum -c trước khi cài. Mirror bị chiếm: kẻ tấn công chèn backdoor vào tarball. Điều gì xảy ra?',
    options: [
      {
        text: 'sha256sum -c luôn báo lỗi, vì không ai sửa được file mà giữ nguyên SHA-256',
        why: 'Đúng là không giữ nguyên được hash, nhưng kẻ tấn công không cần giữ: hắn sửa luôn dòng trong SHA256SUMS, vì nó nằm cùng chỗ với file.',
      },
      {
        text: 'Kẻ tấn công tính SHA-256 của file mới và thay luôn SHA256SUMS, nên phép kiểm vẫn khớp và backdoor được cài',
        correct: true,
        why: 'Hash không có bí mật: ai có dữ liệu cũng tính được. Nó chỉ chống sửa khi hash đến qua kênh kẻ tấn công không chạm được (HTTPS từ origin, digest ghim trong code), hoặc khi SHA256SUMS được ký bằng private key mà máy deploy đã ghim public key.',
      },
      {
        text: 'Bị phát hiện nếu đổi sang SHA-512, vì SHA-512 khó tính hơn',
        why: 'SHA-512 cũng không có khoá; tính lại vẫn mất chưa tới một giây. Vấn đề là thiếu bí mật, không phải độ dài hash.',
      },
    ],
  },
  {
    id: 'api.crypto-gcm-nonce-bug',
    phase: 'api',
    lesson: 'crypto-basics',
    kind: 'debug',
    prompt:
      'Cột cccd_enc được mã hoá bằng AES-256-GCM. Sau một lần "tối ưu", reviewer nhận thấy đoạn code dưới. Unit test seal → open vẫn xanh. Rủi ro thật sự là gì?',
    code: `var nonce = mustRandom(12) // sinh 1 lần khi khởi động

func Seal(plain, aad []byte) []byte {
    return gcm.Seal(nonce, nonce, plain, aad)
}`,
    options: [
      {
        text: 'Không sao: nonce không cần bí mật, và nó vẫn được lấy từ CSPRNG',
        why: 'Nonce không cần bí mật nhưng tuyệt đối không được lặp với cùng khoá. Lấy từ CSPRNG một lần rồi dùng mãi thì vẫn là lặp.',
      },
      {
        text: 'Chỉ làm chậm, vì phải giải mã lại khi xoay khoá',
        why: 'Không liên quan hiệu năng. Lặp nonce phá vỡ cả tính bí mật lẫn tính toàn vẹn.',
      },
      {
        text: 'Mọi bản ghi dùng chung dòng khoá: c1 ⊕ c2 = p1 ⊕ p2, ai biết một bản rõ (vd CCCD của chính mình) là giải được các dòng khác; còn lộ khoá xác thực nên giả được tag',
        correct: true,
        why: 'GCM dựa trên CTR: cùng (khoá, nonce) thì cùng keystream, XOR hai bản mã triệt tiêu nó. Lặp nonce còn cho kẻ tấn công tính khoá GHASH H và giả mạo tag. Sửa: nonce ngẫu nhiên cho mỗi lần Seal, xoay DEK trước khoảng 2^32 lần mã hoá.',
      },
      {
        text: 'Tag sẽ sai nên Open báo lỗi ngẫu nhiên khi nhiều goroutine gọi cùng lúc',
        why: 'Seal/Open vẫn chạy đúng (test xanh là vì vậy). Lỗi này im lặng, chỉ lộ ra khi có kẻ đọc được DB.',
      },
    ],
  },
  {
    id: 'api.crypto-jwt-hs-vs-es',
    phase: 'api',
    lesson: 'crypto-basics',
    kind: 'tradeoff',
    prompt:
      'auth-server phát access token cho 15 service nội bộ cùng kiểm. Hiện dùng JWT HS256 với một secret chung nạp vào cả 16 service. Bạn đề xuất gì?',
    options: [
      {
        text: 'Giữ HS256 nhưng xoay secret mỗi tuần',
        why: 'Xoay giảm thời gian lộ nhưng không đổi bản chất: 16 nơi đều có quyền ký token, lộ một service là in được token admin.',
      },
      {
        text: 'Chuyển sang ES256: auth-server giữ private key trong KMS, các service kiểm bằng public key lấy từ JWKS, ghim thuật toán ES256',
        correct: true,
        why: 'Chữ ký số tách quyền ký khỏi quyền kiểm. Public key lộ không sao; chỉ auth-server ký được. Ghim thuật toán để chặn alg=none và đòn HS256 dùng public key làm secret.',
      },
      {
        text: 'Mã hoá JWT bằng AES-GCM để service khác không đọc được payload',
        why: 'Mã hoá giấu nội dung chứ không giải quyết vấn đề ai được ký. Các service vẫn cần khoá chung để giải mã.',
      },
    ],
  },
  {
    id: 'api.crypto-pick-tools',
    phase: 'api',
    lesson: 'crypto-basics',
    kind: 'multi',
    prompt: 'Chọn TẤT CẢ các ghép cặp "nhu cầu → công cụ" đúng.',
    options: [
      {
        text: 'Xác minh webhook từ cổng thanh toán → HMAC-SHA256 với secret chung, kèm timestamp được ký',
        correct: true,
        why: 'Hai bên tin nhau và chung secret; timestamp được ký chống phát lại.',
      },
      {
        text: 'Lưu số CCCD để sau này còn hiển thị lại → SHA-256',
        why: 'Hash không đọc lại được, và CCCD chỉ có 10^12 khả năng nên còn bị dò ngược. Cần AES-GCM với khoá trong KMS.',
      },
      {
        text: 'Token đặt lại mật khẩu → 32 byte từ CSPRNG, DB lưu SHA-256 của token',
        correct: true,
        why: 'Token đủ ngẫu nhiên nên hash nhanh là đủ; lộ DB không lộ token dùng được.',
      },
      {
        text: 'Giấu id người dùng trong URL → base64',
        why: 'Base64 là encoding, không có khoá: decode được ngay.',
      },
      {
        text: 'ETag cho response JSON → hash nội dung',
        correct: true,
        why: 'Chỉ cần phát hiện "đã đổi chưa", không có kẻ cố ý ở đây.',
      },
      {
        text: 'Mã hoá cột trong Java bằng Cipher.getInstance("AES")',
        why: 'Mặc định của SunJCE là AES/ECB/PKCS5Padding: lộ khối trùng, không có toàn vẹn. Phải ghi rõ "AES/GCM/NoPadding".',
      },
    ],
  },
  {
    id: 'api.crypto-webhook-review',
    phase: 'api',
    lesson: 'crypto-basics',
    kind: 'review',
    prompt: 'Handler nhận webhook (Node.js, express). Đánh dấu các dòng có lỗi bảo mật.',
    lines: [
      'app.post("/webhooks/paygate", express.json(), (req, res) => {',
      '  const ts = req.get("PayGate-Timestamp");',
      '  const sig = req.get("PayGate-Signature");',
      '  const body = JSON.stringify(req.body);',
      '  const want = createHash("sha256").update(SECRET + ts + "." + body).digest("hex");',
      '  if (want !== sig) return res.status(401).end();',
      '  orders.markPaid(req.body.order);',
      '  res.status(200).end();',
      '});',
    ],
    bugs: [
      { line: 4, why: 'Ký lại trên JSON đã parse rồi serialize: thứ tự khoá, khoảng trắng, số thực có thể khác body gốc. Phải tính trên body thô (express.raw).' },
      { line: 5, why: 'sha256(secret ‖ …) không phải HMAC, dính length extension. Dùng createHmac("sha256", SECRET).' },
      { line: 6, why: 'So bằng !== dừng ở ký tự sai đầu tiên, lộ thời gian. Dùng timingSafeEqual (kiểm độ dài trước). Và thiếu kiểm timestamp lệch ≤ 300 s nên request cũ phát lại được.' },
    ],
    explain:
      'Dùng express.raw để giữ body thô; tính createHmac("sha256", SECRET).update(ts + "." + rawBody); kiểm |now − ts| ≤ 300 s; so bằng timingSafeEqual; ghi event id vào bảng UNIQUE để chống xử lý trùng.',
  },
  {
    id: 'api.crypto-timing-estimate',
    phase: 'api',
    lesson: 'crypto-basics',
    kind: 'estimate',
    prompt:
      'Server so chữ ký HMAC (64 ký tự hex) bằng ==. Kẻ tấn công dò từng ký tự: mỗi vị trí thử 16 giá trị, mỗi giá trị đo 10.000 lần để lọc nhiễu. Cần khoảng bao nhiêu request để có chữ ký hợp lệ cho body giả?',
    answer: 10240000,
    unit: 'request',
    tolerance: 3,
    solution:
      '64 vị trí × 16 giá trị × 10.000 mẫu = 10.240.000 ≈ 10^7 request. So với đoán cả chữ ký một lần: 16^64 = 2^256 khả năng. Rò rỉ thời gian biến bài toán bất khả thành bài toán vài giờ (nếu đo được đủ chính xác, vd trong cùng mạng). Sửa: so hằng thời gian.',
  },
  {
    id: 'api.crypto-explain-four',
    phase: 'api',
    lesson: 'crypto-basics',
    kind: 'open',
    prompt: 'Hash, HMAC, mã hoá đối xứng và chữ ký số khác nhau thế nào? Cho mỗi loại một ví dụ dùng trong backend.',
    answer:
      'Hash (SHA-256) là dấu vân tay không khoá, ai cũng tính được: dùng cho checksum, ETag, khử trùng lặp, nhưng không chống được kẻ cố ý sửa và không dùng cho mật khẩu. HMAC là hash có secret chung: chỉ người giữ secret tạo được tag, dùng ký webhook; nhớ so hằng thời gian và ký kèm timestamp. Mã hoá đối xứng AEAD như AES-256-GCM giữ bí mật và phát hiện sửa: dùng cho cột CCCD, khoá ở KMS, nonce không bao giờ lặp. Chữ ký số dùng cặp khoá: private key ký, public key kiểm, nên một bên phát hành và nhiều bên kiểm mà không chia sẻ bí mật, ví dụ JWT ES256 hay ký bản phát hành.',
    points: [
      'Hash không có khoá nên không chống được kẻ cố ý sửa',
      'HMAC: secret chung, so hằng thời gian, chống phát lại bằng timestamp',
      'AES-GCM: bí mật + toàn vẹn, nonce không lặp, khoá trong KMS',
      'Chữ ký số: private ký, public kiểm, hợp cho nhiều bên kiểm',
      'Mật khẩu dùng argon2id/bcrypt, không phải bốn công cụ này',
    ],
  },

  /* ================= junior-cases: password-reset ================= */
  {
    id: 'junior-cases.reset-db-leak',
    phase: 'junior-cases',
    lesson: 'password-reset',
    kind: 'predict',
    prompt:
      'Mật khẩu được băm bằng argon2id đúng chuẩn. Bảng password_resets lưu (token, user_id), token = 32 byte ngẫu nhiên lưu nguyên văn, hạn 24 giờ. Kẻ tấn công đọc được bảng qua SQL injection. Hắn làm được gì?',
    options: [
      {
        text: 'Không làm được gì, vì mật khẩu đã được băm argon2id',
        why: 'Token đặt lại thay được mật khẩu mà không cần biết mật khẩu cũ. Hash mật khẩu tốt không bảo vệ cửa sau này.',
      },
      {
        text: 'Chỉ đọc được user_id, vì token ngẫu nhiên 256 bit không đoán được',
        why: 'Không cần đoán: token nằm nguyên văn trong bảng. Ngẫu nhiên chỉ chống đoán, không chống đọc.',
      },
      {
        text: 'Chiếm mọi tài khoản đang có token còn hạn: đặt token vào link và đổi mật khẩu; hắn còn tự bấm "quên mật khẩu" cho nạn nhân để tạo token mới rồi đọc ra',
        correct: true,
        why: 'Chỉ lưu sha256(token) thì bảng lộ cũng vô dụng: không ngược được từ hash 256 bit ra token.',
      },
    ],
  },
  {
    id: 'junior-cases.reset-enum-timing',
    phase: 'junior-cases',
    lesson: 'password-reset',
    kind: 'debug',
    prompt:
      'Team đã sửa /password/forgot để mọi email đều nhận 200 cùng một thông báo. Pentest vẫn báo "user enumeration". Log đo được như dưới. Nguyên nhân?',
    code: `POST /password/forgot {"email":"lan@shop.vn"}    200  812 ms
POST /password/forgot {"email":"ghost@mail.vn"}  200    6 ms`,
    options: [
      {
        text: 'Nhánh có tài khoản gửi SMTP ngay trong request; thời gian phản hồi tiết lộ email có tồn tại. Phải ghi job rồi trả ngay, gửi mail ở worker',
        correct: true,
        why: 'Nội dung giống nhau nhưng đồng hồ thì không. Chênh 800 ms lớn hơn nhiễu mạng nhiều, đo qua Internet vẫn thấy.',
      },
      {
        text: 'Cần thêm sleep ngẫu nhiên 0–1 giây cho mọi response',
        why: 'Nhiễu ngẫu nhiên chỉ làm kẻ tấn công cần thêm mẫu để lấy trung bình; chênh lệch thật vẫn còn. Đưa phần khác nhau ra khỏi request mới triệt để.',
      },
      {
        text: 'Do cache của DB: lần đầu tra email chậm hơn',
        why: 'Tra theo chỉ mục mất vài ms trong cả hai trường hợp; 800 ms đúng bằng thời gian gửi SMTP.',
      },
      {
        text: 'Phải trả 404 cho cả hai để thống nhất',
        why: 'Status nào cũng được, miễn giống nhau. Vấn đề còn lại là thời gian.',
      },
    ],
  },
  {
    id: 'junior-cases.reset-multi',
    phase: 'junior-cases',
    lesson: 'password-reset',
    kind: 'multi',
    prompt: 'Chọn TẤT CẢ những việc nên làm khi người dùng đặt lại mật khẩu thành công.',
    options: [
      { text: 'Đánh dấu token đã dùng trong cùng câu lệnh kiểm token (UPDATE … WHERE used_at IS NULL … RETURNING)', correct: true, why: 'Kiểm và tiêu nguyên tử: hai request song song chỉ một bên thắng.' },
      { text: 'Xoá mọi session và thu hồi refresh token của user', correct: true, why: 'Người đặt lại thường nghi bị lộ; kẻ đang giữ phiên phải bị đá ra.' },
      { text: 'Vô hiệu các link đặt lại khác còn hạn của user', correct: true, why: 'Link cũ trong hộp thư hay log không còn là chìa khoá.' },
      { text: 'Gửi email chứa mật khẩu mới để người dùng lưu lại', why: 'Mật khẩu sẽ nằm nguyên văn trong hộp thư mãi mãi.' },
      { text: 'Gửi email thông báo "mật khẩu vừa được đổi", không kèm link đặt lại', correct: true, why: 'Nếu không phải chủ tài khoản đổi, họ biết ngay.' },
      { text: 'Tự đăng nhập luôn và bỏ qua bước 2FA cho tiện', why: 'Biến link đặt lại thành đường vượt 2FA.' },
    ],
  },
  {
    id: 'junior-cases.reset-order',
    phase: 'junior-cases',
    lesson: 'password-reset',
    kind: 'order',
    prompt: 'Sắp xếp các bước của worker gửi link đặt lại mật khẩu (sau khi handler đã trả 202).',
    steps: [
      'Tra user theo email; không có thì kết thúc, không gửi gì',
      'Sinh 32 byte từ CSPRNG, mã hoá base64url thành token',
      'INSERT sha256(token), user_id, expires_at = now() + 30 phút',
      'Ghép link từ BASE_URL cấu hình với token',
      'Gửi email chứa link, ghi chú hạn 30 phút và "không phải bạn thì bỏ qua"',
    ],
    explain:
      'Phải có user mới sinh token; phải có token mới tính hash để lưu; chỉ gửi link sau khi hash đã nằm trong DB, nếu không người dùng bấm link mà server chưa biết token. Link dựng từ cấu hình, không từ header Host.',
  },
  {
    id: 'junior-cases.reset-review',
    phase: 'junior-cases',
    lesson: 'password-reset',
    kind: 'review',
    prompt: 'Đọc code Go của luồng quên mật khẩu. Đánh dấu các dòng có lỗi bảo mật.',
    lines: [
      'func forgot(w http.ResponseWriter, r *http.Request) {',
      '    email := strings.ToLower(r.FormValue("email"))',
      '    u, err := users.ByEmail(r.Context(), email)',
      '    if err != nil { http.Error(w, "email_not_found", 404); return }',
      '    raw := make([]byte, 32); rand.Read(raw)',
      '    token := base64.RawURLEncoding.EncodeToString(raw)',
      '    sum := sha256.Sum256([]byte(token))',
      '    db.Exec(ctx, "INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval \'30 minutes\')", sum[:], u.ID)',
      '    link := "https://" + r.Host + "/reset?token=" + token',
      '    mailer.Send(r.Context(), u.Email, "Đặt lại mật khẩu", link)',
      '    w.WriteHeader(202)',
      '}',
    ],
    bugs: [
      { line: 4, why: 'Trả 404 riêng cho email không tồn tại: ai cũng dò được ai là khách hàng.' },
      { line: 9, why: 'Dựng link từ Host do client gửi: kẻ tấn công đặt Host: evil.example, email thật của shop chứa link trỏ về server của hắn kèm token thật.' },
      { line: 10, why: 'Gửi SMTP đồng bộ chỉ ở nhánh có tài khoản: thời gian phản hồi tiết lộ email tồn tại. Đưa vào job nền.' },
    ],
    explain:
      'Handler chỉ rate limit, ghi job, trả 202 giống nhau cho mọi email. Worker tra user, sinh token (dòng 5–8 đã đúng: CSPRNG, chỉ lưu hash, có hạn), ghép link từ cfg.BaseURL rồi gửi mail.',
  },
  {
    id: 'junior-cases.reset-why-sha256',
    phase: 'junior-cases',
    lesson: 'password-reset',
    kind: 'open',
    prompt:
      'Đồng nghiệp hỏi: "Mật khẩu thì phải băm bằng argon2id, sao token đặt lại mật khẩu lại chỉ băm SHA-256? Có nên đổi sang argon2id cho chắc không?" Bạn trả lời thế nào?',
    answer:
      'Hàm băm chậm có mục đích chống dò: mật khẩu do người chọn, ít khả năng, nên kẻ có bản dump thử từ điển được, và argon2id làm mỗi lần thử đắt. Token đặt lại là 32 byte từ CSPRNG, 2^256 khả năng, không có từ điển nào để thử, nên SHA-256 đã đủ để bản dump DB vô dụng. SHA-256 tất định và nhanh còn cho phép tra thẳng bằng chỉ mục UNIQUE trên token_hash; argon2id có salt ngẫu nhiên nên không tra theo chỉ mục được, phải quét và băm từng dòng, vừa chậm vừa tạo đường DoS. Điều quan trọng hơn là token đủ dài từ CSPRNG, có hạn ngắn và dùng một lần.',
    points: [
      'Hàm băm chậm chỉ cần cho bí mật ít khả năng (mật khẩu)',
      'Token 256 bit ngẫu nhiên không dò được nên SHA-256 đủ',
      'SHA-256 tất định cho phép tra bằng chỉ mục; argon2id có salt thì không',
      'An toàn đến từ CSPRNG 32 byte, hạn ngắn, dùng một lần',
    ],
  },
];
