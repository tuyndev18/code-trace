import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x12). */
export const ITEMS_X12: PracticeItem[] = [
  /* ================= foundation: text-encoding ================= */
  {
    id: 'foundation.utf8-js-length',
    phase: 'foundation',
    lesson: 'text-encoding',
    kind: 'predict',
    prompt: 'Đoạn Node.js dưới đây in ra gì? (chuỗi ở dạng NFC, có một dấu cách trước emoji)',
    code: `const s = "Việt 😀";
console.log(s.length, Buffer.byteLength(s, "utf8"), [...s].length);`,
    options: [
      {
        text: '6 6 6',
        why: 'Chỉ đúng nếu mỗi ký tự là 1 code unit và 1 byte. "ệ" tốn 3 byte UTF-8, "😀" tốn 4 byte UTF-8 và 2 code unit UTF-16.',
      },
      {
        text: '6 11 6',
        why: 'Số byte và số code point đúng, nhưng s.length của JavaScript đếm code unit UTF-16: "😀" (U+1F600) nằm ngoài BMP nên là cặp surrogate, đếm 2.',
      },
      {
        text: '7 11 6',
        correct: true,
        why: 's.length = 7 code unit (emoji chiếm 2); byte UTF-8 = 1+1+3+1+1+4 = 11; [...s] duyệt theo code point nên ra 6.',
      },
      {
        text: '7 9 6',
        why: 'Số byte sai: "ệ" (U+1EC7) cần 3 byte E1 BB 87 và emoji cần 4 byte F0 9F 98 80, không phải 2 byte mỗi ký tự có dấu.',
      },
    ],
  },
  {
    id: 'foundation.mojibake-nguyen',
    phase: 'foundation',
    lesson: 'text-encoding',
    kind: 'debug',
    prompt:
      'Trang admin hiển thị tên khách hàng như dưới. Trong DB (PostgreSQL, UTF8) xem bằng psql thì tên vẫn đúng "Nguyễn Văn A". Nguyên nhân khả dĩ nhất là gì?',
    code: `Khách hàng: Nguyá»…n VÄƒn A
Response header: Content-Type: text/html; charset=ISO-8859-1`,
    options: [
      {
        text: 'Dữ liệu trong DB đã hỏng, cần restore từ backup',
        why: 'psql đọc ra đúng nên byte trong DB vẫn ổn. Mojibake kiểu này là lỗi giải mã ở bên đọc, không phải mất dữ liệu.',
      },
      {
        text: 'Font chữ trên máy admin không có chữ tiếng Việt',
        why: 'Thiếu glyph thì hiện ô vuông hoặc ký tự thay thế, không ra đúng những chữ Latin "á»…", "Äƒ". Các chữ này là byte UTF-8 được dịch từng byte một.',
      },
      {
        text: 'Byte UTF-8 đúng nhưng trình duyệt giải mã theo ISO-8859-1/Windows-1252 vì header khai sai charset',
        correct: true,
        why: '"ễ" = E1 BB 85 đọc từng byte theo Windows-1252 thành "á", "»", "…"; "ă" = C4 83 thành "Ä", "ƒ". Sửa header thành charset=utf-8 (và kiểm tra cấu hình server/framework) là hết.',
      },
      {
        text: 'Server gửi chuỗi dạng UTF-16 nên mỗi chữ thành 2 ký tự',
        why: 'UTF-16 đọc nhầm sẽ ra rất nhiều byte 00 xen giữa (chữ ASCII cách quãng), không ra mẫu "á»" đặc trưng của byte UTF-8 3 byte.',
      },
    ],
  },
  {
    id: 'foundation.utf8-truncate-pg-error',
    phase: 'foundation',
    lesson: 'text-encoding',
    kind: 'debug',
    prompt:
      'Service Go lưu đoạn xem trước của bài viết bằng cách lấy 200 byte đầu. Phần lớn bài lưu được, nhưng thỉnh thoảng PostgreSQL báo lỗi như dưới. Cách sửa đúng là gì?',
    code: `preview := body[:200]
_, err := db.Exec("INSERT INTO posts_preview(id, text) VALUES ($1, $2)", id, preview)
// ERROR: invalid byte sequence for encoding "UTF8": 0xe1 0xbb`,
    options: [
      {
        text: 'Đổi client_encoding sang LATIN1 để PostgreSQL chấp nhận mọi byte',
        why: 'PostgreSQL sẽ coi mỗi byte là một ký tự Latin-1 và chuyển sang UTF8: dữ liệu bị mã hoá kép, mọi chữ có dấu thành mojibake.',
      },
      {
        text: 'Tăng giới hạn từ 200 lên 256 byte',
        why: 'Vị trí cắt đổi nhưng vẫn có thể rơi giữa một ký tự nhiều byte. Lỗi chỉ hiếm hơn hoặc xuất hiện ở bài khác.',
      },
      {
        text: 'Lùi vị trí cắt cho tới khi byte tại đó không còn dạng 10xxxxxx (utf8.RuneStart), hoặc cắt theo rune/grapheme',
        correct: true,
        why: '0xE1 là byte đầu của một chữ 3 byte (ví dụ "ệ"), 0xBB là byte tiếp: lát cắt rơi giữa chữ. Lùi về byte đầu ký tự thì chuỗi luôn là UTF-8 hợp lệ và không vượt 200 byte.',
      },
      {
        text: 'Đổi cột text sang bytea để lưu được mọi thứ',
        why: 'Lưu được nhưng vẫn là nửa ký tự; lúc đọc ra hiển thị sẽ có "�". Che lỗi chứ không sửa.',
      },
    ],
  },
  {
    id: 'foundation.mysql-emoji-utf8mb4',
    phase: 'foundation',
    lesson: 'text-encoding',
    kind: 'tradeoff',
    prompt:
      'Ứng dụng chat dùng MySQL. Người dùng gửi tin có emoji thì INSERT lỗi: "ERROR 1366: Incorrect string value: \'\\xF0\\x9F\\x98\\x80\' for column \'body\'". Bảng được tạo từ năm 2016 với CHARSET=utf8. Bạn chọn cách nào?',
    options: [
      {
        text: 'Tắt strict mode để MySQL tự bỏ qua ký tự không hợp lệ',
        why: 'Lỗi biến mất nhưng emoji bị thay bằng "?" hoặc cắt cụt nội dung, mất dữ liệu người dùng một cách im lặng.',
      },
      {
        text: 'Chuyển bảng và cột sang utf8mb4 (collation utf8mb4_0900_ai_ci) và đặt charset kết nối là utf8mb4',
        correct: true,
        why: 'utf8 của MySQL là utf8mb3, tối đa 3 byte/ký tự; emoji cần 4 byte. utf8mb4 là UTF-8 đầy đủ. Phải đổi cả kết nối, nếu không driver vẫn gửi/nhận theo utf8mb3.',
      },
      {
        text: 'Lọc bỏ mọi ký tự 4 byte ở tầng ứng dụng trước khi lưu',
        why: 'Né lỗi bằng cách xoá dữ liệu người dùng; còn bỏ sót cả chữ CJK hiếm và ký hiệu khác ngoài BMP.',
      },
      {
        text: 'Lưu nội dung dạng base64 vào cột hiện tại',
        why: 'Lưu được nhưng mất khả năng tìm kiếm, sắp xếp, so sánh, tăng kích thước ~33% và mọi truy vấn khác phải tự giải mã.',
      },
    ],
  },
  {
    id: 'foundation.utf8-facts',
    phase: 'foundation',
    lesson: 'text-encoding',
    kind: 'multi',
    prompt: 'Chọn TẤT CẢ phát biểu đúng về UTF-8.',
    options: [
      {
        text: 'Một file chỉ chứa ký tự ASCII cũng là một file UTF-8 hợp lệ, không cần chuyển đổi',
        correct: true,
        why: 'Code point U+0000–007F mã hoá đúng 1 byte, trùng giá trị ASCII.',
      },
      {
        text: 'Byte có dạng 10xxxxxx luôn là byte tiếp theo, không bao giờ là đầu một ký tự',
        correct: true,
        why: 'Byte đầu có dạng 0xxxxxxx, 110xxxxx, 1110xxxx hoặc 11110xxx. Nhờ vậy nhìn một byte là biết vai trò của nó.',
      },
      {
        text: 'Mọi chữ tiếng Việt có dấu đều tốn đúng 2 byte',
        why: 'Chữ như à, é, ê, ơ, đ (U+00xx, U+01xx) tốn 2 byte; còn ệ, ộ, ữ, ạ… nằm ở U+1EA0–1EF9 nên tốn 3 byte.',
      },
      {
        text: 'Mọi emoji đều tốn đúng 4 byte',
        why: 'Emoji một code point ngoài BMP (😀) tốn 4 byte, nhưng ❤ (U+2764) hay ☺ (U+263A) nằm trong BMP nên chỉ 3 byte; emoji ghép như 👨‍👩‍👧 tốn 18 byte.',
      },
      {
        text: 'Từ một vị trí bất kỳ, lùi tối đa 3 byte là tìm được đầu ký tự',
        correct: true,
        why: 'Ký tự UTF-8 dài nhất 4 byte, nên có tối đa 3 byte tiếp theo đứng trước vị trí đang xét.',
      },
      {
        text: 'Với văn bản tiếng Việt, UTF-8 và UTF-16 luôn tốn cùng số byte',
        why: 'Chữ ASCII: UTF-8 1 byte, UTF-16 2 byte; chữ như ệ: UTF-8 3 byte, UTF-16 2 byte. Tổng thường khác nhau.',
      },
    ],
  },
  {
    id: 'foundation.utf8-storage-estimate',
    phase: 'foundation',
    lesson: 'text-encoding',
    kind: 'estimate',
    prompt:
      'Bảng sản phẩm có 10 triệu dòng, cột name trung bình 40 ký tự tiếng Việt. Thống kê: 60% ký tự là ASCII (chữ không dấu, số, dấu cách), 15% là chữ có dấu 2 byte (à, é, ơ, đ…), 25% là chữ có dấu 3 byte (ệ, ộ, ữ…). Dữ liệu cột name (UTF-8, chưa tính overhead của DB) chiếm khoảng bao nhiêu MB?',
    answer: 660,
    unit: 'MB',
    solution:
      'Byte trung bình mỗi ký tự = 0,6×1 + 0,15×2 + 0,25×3 = 0,6 + 0,3 + 0,75 = 1,65 byte. Mỗi tên ≈ 40 × 1,65 = 66 byte. 10 triệu dòng × 66 byte ≈ 660 MB (so với 400 MB nếu nghĩ "1 ký tự = 1 byte", và 800 MB nếu lưu UTF-16).',
  },
  {
    id: 'foundation.utf8-encode-order',
    phase: 'foundation',
    lesson: 'text-encoding',
    kind: 'order',
    prompt: 'Sắp xếp các bước mã hoá chữ "ệ" thành byte UTF-8 theo đúng thứ tự.',
    steps: [
      'Tra code point của "ệ": U+1EC7',
      'Thấy U+1EC7 nằm trong U+0800–FFFF nên cần 3 byte, mẫu 1110xxxx 10xxxxxx 10xxxxxx',
      'Viết code point ra 16 bit: 0001 1110 1100 0111',
      'Chia thành các nhóm 4, 6, 6 bit: 0001 | 111011 | 000111',
      'Gắn tiền tố 1110, 10, 10 vào từng nhóm và đọc hex: E1 BB 87',
    ],
    explain:
      'Phải biết code point trước để chọn số byte; số byte quyết định mẫu và số bit cần điền (3 byte chứa 4+6+6 = 16 bit). Chỉ sau khi chia bit mới gắn tiền tố được. Kết quả E1 BB 87: byte đầu 1110… báo "dài 3 byte", hai byte sau 10… là byte tiếp theo.',
  },
  {
    id: 'foundation.nfc-nfd-explain',
    phase: 'foundation',
    lesson: 'text-encoding',
    kind: 'open',
    prompt:
      'Người dùng đăng ký tên "Việt" từ MacBook, sau đó tìm "Việt" từ điện thoại thì không thấy, dù trên màn hình hai chuỗi giống hệt nhau. Giải thích nguyên nhân và cách xử lý trong backend.',
    answer:
      'Unicode cho phép viết một chữ có dấu theo hai cách: dựng sẵn (NFC, "ệ" là một code point U+1EC7) hoặc tổ hợp (NFD, "e" + dấu nặng U+0323 + dấu mũ U+0302). Hai dạng hiển thị như nhau nhưng khác code point và khác byte (6 byte so với 8 byte UTF-8), nên phép so sánh, hash và index đều coi là khác nhau. Dữ liệu NFD hay đến từ macOS, bộ gõ chọn "Unicode tổ hợp" hoặc copy từ PDF. Cách xử lý: chuẩn hoá về NFC ngay khi dữ liệu vào hệ thống (trước validate, lưu, hash, so sánh), dọn dữ liệu cũ bằng normalize(name, NFC) và có thể thêm CHECK name IS NFC NORMALIZED trong PostgreSQL. Nếu muốn tìm "viet" ra "Việt" thì cần thêm bước bỏ dấu/collation không phân biệt dấu, đó là chuyện khác với NFC.',
    points: [
      'Hai dạng chuẩn NFC (dựng sẵn) và NFD (chữ gốc + dấu tổ hợp)',
      'Trông giống nhau nhưng khác code point và byte nên === / hash / index đều khác',
      'Nguồn NFD: macOS, bộ gõ Unicode tổ hợp, copy từ PDF',
      'Chuẩn hoá NFC ở cửa vào, trước khi validate/lưu/so sánh',
      'Dọn dữ liệu cũ trong DB (normalize, IS NFC NORMALIZED)',
    ],
  },

  /* ================= dev-tools: linux-shell ================= */
  {
    id: 'dev-tools.redirect-order-predict',
    phase: 'dev-tools',
    lesson: 'linux-shell',
    kind: 'predict',
    prompt: 'run.sh in "ok" ra stdout và "warn: disk 91%" ra stderr. Bạn chạy lệnh dưới trong terminal. Kết quả là gì?',
    code: `$ ./run.sh 2>&1 > out.log`,
    options: [
      {
        text: 'Cả hai dòng đều nằm trong out.log, terminal không hiện gì',
        why: 'Đó là kết quả của "> out.log 2>&1". Ở đây 2>&1 đứng trước nên chép fd 1 lúc nó còn là terminal.',
      },
      {
        text: 'Cả hai dòng hiện trên terminal, out.log rỗng',
        why: '> out.log vẫn được xử lý và đổi fd 1 sang file, nên "ok" vào out.log.',
      },
      {
        text: '"warn: disk 91%" vào out.log, "ok" hiện trên terminal',
        why: 'Ngược chiều: > out.log chỉ đổi fd 1 (stdout), không đổi fd 2.',
      },
      {
        text: '"ok" vào out.log, "warn: disk 91%" hiện trên terminal',
        correct: true,
        why: 'Shell xử lý từ trái sang phải: 2>&1 làm dup2(1, 2) khi fd 1 còn là terminal, nên fd 2 = terminal; sau đó > out.log chỉ đổi fd 1 sang file.',
      },
    ],
  },
  {
    id: 'dev-tools.pipefail-curl-jq',
    phase: 'dev-tools',
    lesson: 'linux-shell',
    kind: 'predict',
    prompt:
      'Script dưới chạy trong CI. Hôm nay DNS lỗi nên curl thất bại ngay (exit 6, không in gì ra stdout). Điều gì xảy ra?',
    code: `#!/usr/bin/env bash
set -e
curl -s https://api.internal/version | jq -r .id > id.txt
echo "deploy version $(cat id.txt)"
./deploy.sh "$(cat id.txt)"`,
    options: [
      {
        text: 'Script dừng ngay ở dòng curl vì có set -e',
        why: 'set -e nhìn exit code của cả pipeline, mà mặc định đó là exit code của lệnh cuối (jq). jq nhận input rỗng và thoát 0, nên set -e không kích hoạt.',
      },
      {
        text: 'Script chạy tiếp: id.txt rỗng, in "deploy version " và gọi deploy.sh với tham số rỗng',
        correct: true,
        why: 'Không có pipefail nên lỗi của curl bị nuốt; jq với input rỗng không in gì và trả 0. Thêm set -o pipefail (set -euo pipefail) thì pipeline trả 6 và script dừng.',
      },
      {
        text: 'jq báo lỗi parse JSON và script dừng ở dòng đó',
        why: 'jq với input hoàn toàn rỗng không coi là lỗi: không có giá trị nào để xử lý, exit 0. Nó chỉ lỗi nếu nhận dữ liệu không phải JSON.',
      },
    ],
  },
  {
    id: 'dev-tools.eacces-dir-x',
    phase: 'dev-tools',
    lesson: 'linux-shell',
    kind: 'debug',
    prompt:
      'Service chạy bằng user www-data báo "open /srv/app/config.env: permission denied". File đã được chmod 644. Nguyên nhân là gì?',
    code: `$ namei -l /srv/app/config.env
f: /srv/app/config.env
drwxr-xr-x root root /
drwxr-xr-x root root srv
drwx------ app  app  app
-rw-r--r-- app  app  config.env
$ id www-data
uid=33(www-data) gid=33(www-data) groups=33(www-data)`,
    options: [
      {
        text: 'File cần quyền 666 vì service mở file ở chế độ đọc-ghi',
        why: 'Lỗi xảy ra trước khi tới file: kernel chặn từ thư mục cha. Hơn nữa service chỉ cần đọc.',
      },
      {
        text: 'Thư mục /srv/app là drwx------: www-data rơi vào lớp other, không có x nên không đi qua được thư mục',
        correct: true,
        why: 'Mở một đường dẫn cần quyền x trên mọi thư mục trên đường đi. uid 33 không phải owner, không thuộc nhóm app, nên dùng bit other = ---. Quyền 644 của file không bao giờ được xét tới.',
      },
      {
        text: 'Chỉ root mới đọc được file trong /srv',
        why: '/ và /srv đều là r-x cho other, www-data đi qua được. Chặn nằm ở /srv/app.',
      },
      {
        text: 'File thiếu bit x nên không mở được',
        why: 'Bit x trên file chỉ cần khi chạy file như chương trình. Đọc file chỉ cần r trên file và x trên các thư mục cha.',
      },
    ],
  },
  {
    id: 'dev-tools.pipe-facts',
    phase: 'dev-tools',
    lesson: 'linux-shell',
    kind: 'multi',
    prompt: 'Với lệnh `producer | consumer` trên Linux, chọn TẤT CẢ phát biểu đúng.',
    options: [
      {
        text: 'producer và consumer chạy đồng thời, là hai tiến trình riêng',
        correct: true,
        why: 'Shell fork hai con, mỗi con exec một chương trình; dữ liệu chảy qua ngay khi được ghi.',
      },
      {
        text: 'Thông báo lỗi producer in ra stderr cũng đi vào consumer',
        why: 'Ống chỉ nối fd 1 của producer. fd 2 vẫn trỏ terminal, trừ khi viết 2>&1 trước dấu |.',
      },
      {
        text: 'Khi bộ đệm ống đầy (mặc định 64 KiB), write() của producer bị chặn cho tới khi consumer đọc bớt',
        correct: true,
        why: 'Đây là backpressure tự nhiên của pipe: khâu nhanh phải chờ khâu chậm, bộ nhớ không phình.',
      },
      {
        text: 'consumer chỉ nhận EOF khi mọi đầu ghi của ống đã đóng',
        correct: true,
        why: 'Còn bất kỳ tiến trình nào (kể cả shell cha) giữ đầu ghi thì read() chỉ ngủ chờ, không trả 0.',
      },
      {
        text: 'Dữ liệu được ghi qua một file tạm trên đĩa',
        why: 'Pipe là bộ đệm trong bộ nhớ kernel, không có file trên đĩa.',
      },
      {
        text: 'Không bật pipefail thì $? là exit code của consumer',
        correct: true,
        why: 'Mặc định trạng thái của pipeline là của lệnh cuối cùng; từng lệnh xem trong mảng PIPESTATUS.',
      },
    ],
  },
  {
    id: 'dev-tools.pipeline-syscall-order',
    phase: 'dev-tools',
    lesson: 'linux-shell',
    kind: 'order',
    prompt: 'Sắp xếp những việc bash làm khi chạy `grep ERROR app.log | wc -l` theo đúng thứ tự (nhìn từ phía bash và tiến trình con).',
    steps: [
      'bash gọi pipe(), nhận fd 3 (đầu đọc) và fd 4 (đầu ghi)',
      'fork() con thứ nhất; con dup2(4, 1), đóng fd 3 và 4, rồi execve grep',
      'fork() con thứ hai; con dup2(3, 0), đóng fd 3 và 4, rồi execve wc',
      'bash đóng fd 3 và fd 4 của chính nó rồi wait các con',
      'grep đọc hết file, thoát; đầu ghi cuối cùng đóng nên wc đọc được EOF',
      'wc in số dòng ra terminal và thoát; bash lấy exit code, đặt $?',
    ],
    explain:
      'Ống phải có trước khi fork để các con thừa hưởng fd của nó. Mỗi con đi dây (dup2, close) trước khi exec vì sau exec chương trình mới không biết gì về ống. Bash phải đóng đầu ghi của mình, nếu không wc không bao giờ thấy EOF. EOF chỉ đến khi grep, người giữ đầu ghi cuối cùng, thoát.',
  },
  {
    id: 'dev-tools.backup-script-review',
    phase: 'dev-tools',
    lesson: 'linux-shell',
    kind: 'review',
    prompt: 'Script backup chạy bằng cron lúc 02:00. Hãy đánh dấu các dòng có lỗi.',
    lines: [
      '#!/usr/bin/env bash',
      '# backup.sh: cron 02:00, MAILTO trống',
      'set -eu',
      'cd /var/backups',
      'pg_dump app | gzip > "app-$(date +%F).sql.gz"',
      './upload.sh "app-$(date +%F).sql.gz" 2>&1 > upload.log',
      'chmod 777 "app-$(date +%F).sql.gz"',
      "find . -name '*.sql.gz' -mtime +7 -delete",
      'echo "backup ok $(date)" >> backup.log',
    ],
    bugs: [
      {
        line: 3,
        why: 'Thiếu -o pipefail. Nếu pg_dump lỗi ở dòng 5, gzip vẫn thoát 0 nên pipeline trả 0, set -e không dừng: tạo ra file .gz rỗng và vẫn ghi "backup ok".',
      },
      {
        line: 6,
        why: '2>&1 đứng trước > upload.log nên stderr vẫn trỏ nơi stdout trỏ lúc đầu (ống tới cron, MAILTO trống = mất). Lỗi upload không bao giờ vào upload.log.',
      },
      {
        line: 7,
        why: 'File dump chứa toàn bộ dữ liệu DB; 777 cho mọi user trên máy đọc, sửa, thay thế. File backup nên là 600 hoặc 640.',
      },
    ],
    explain:
      'Sửa: dòng 3 thành set -euo pipefail; dòng 6 thành > upload.log 2>&1; bỏ dòng 7, thay bằng umask 077 ở đầu script (file mới tự là 600). Dòng 8 xoá bản cũ hơn 7 ngày và dòng 9 dùng >> để nối log là hợp lý.',
  },
  {
    id: 'dev-tools.pipe-buffer-lines',
    phase: 'dev-tools',
    lesson: 'linux-shell',
    kind: 'estimate',
    prompt:
      'Lệnh `./producer | ./consumer`: consumer bị treo, không đọc gì. producer gọi write() trực tiếp, mỗi lần một dòng 128 byte. Trên Linux với cấu hình mặc định, producer ghi được khoảng bao nhiêu dòng trước khi write() bị chặn?',
    answer: 512,
    unit: 'dòng',
    solution:
      'Dung lượng mặc định của một pipe trên Linux là 64 KiB = 65 536 byte (16 trang 4 KiB). 65 536 / 128 = 512 dòng. Sau đó write() ngủ cho tới khi consumer đọc bớt. (Có thể đổi bằng fcntl F_SETPIPE_SZ, tối đa theo /proc/sys/fs/pipe-max-size, mặc định 1 MiB.)',
  },
  {
    id: 'dev-tools.redirect-explain',
    phase: 'dev-tools',
    lesson: 'linux-shell',
    kind: 'open',
    prompt:
      'Giải thích chuyện gì xảy ra bên dưới khi chạy `./job.sh > job.log 2>&1`, và vì sao viết `./job.sh 2>&1 > job.log` thì lỗi không vào job.log.',
    answer:
      'Mỗi tiến trình có bảng file descriptor; 0, 1, 2 là stdin, stdout, stderr, ban đầu trỏ vào terminal. Shell fork ra con, và trong con xử lý chuyển hướng lần lượt từ trái sang phải trước khi execve job.sh. "> job.log" là open("job.log", O_WRONLY|O_CREAT|O_TRUNC) được fd 3, rồi dup2(3, 1) và close(3): fd 1 trỏ vào file (và file bị làm rỗng ngay lúc này). "2>&1" là dup2(1, 2): fd 2 trỏ vào chỗ fd 1 đang trỏ tại thời điểm đó, tức job.log. Exec giữ nguyên bảng fd nên cả stdout và stderr của job.sh vào file. Viết ngược thì dup2(1, 2) chạy khi fd 1 còn là terminal, nên fd 2 thành terminal; sau đó chỉ fd 1 đổi sang file. 2>&1 là phép chép một lần, không phải liên kết vĩnh viễn.',
    points: [
      'fd 0/1/2 là ô trong bảng fd của tiến trình, ban đầu trỏ terminal',
      'Shell xử lý chuyển hướng trong tiến trình con, từ trái sang phải, trước exec',
      '> file = open (O_TRUNC) + dup2(fd, 1); 2>&1 = dup2(1, 2)',
      '2>&1 chép nơi fd 1 đang trỏ tại thời điểm đó',
      'execve giữ nguyên bảng fd nên chương trình thừa hưởng chuyển hướng',
    ],
  },
];
