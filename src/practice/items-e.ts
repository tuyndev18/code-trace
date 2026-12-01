import type { PracticeItem } from './types';

/** Câu luyện tập bổ sung cho các bài chưa có câu nào (đợt E). */
export const ITEMS_E: PracticeItem[] = [
  /* ================= foundation: Số nhị phân ================= */
  {
    id: 'foundation.mem-limit-mi-vs-m',
    phase: 'foundation',
    lesson: 'binary-numbers',
    kind: 'debug',
    prompt:
      'Pod bị OOMKilled mỗi khi heap gần đầy, dù team tin rằng "heap 480 vẫn dưới limit 500". Không có leak: heap dừng đúng ở mức tối đa. Nguyên nhân là gì?',
    code: `# deployment.yaml
resources:
  limits:
    memory: 500M
# app config
max_heap: 480Mi`,
    options: [
      {
        text: 'Heap bị memory leak, cần tăng limit lên 1G cho an toàn',
        why: 'Heap dừng ở đúng mức cấu hình nên không phải leak. Tăng limit chỉ che con số đặt sai đơn vị.',
      },
      {
        text: '500M = 500 000 000 byte, còn 480Mi = 480 × 2²⁰ = 503 316 480 byte: riêng heap đã vượt limit, chưa kể bộ nhớ ngoài heap',
        correct: true,
        why: 'M là 10⁶, Mi là 2²⁰, chênh khoảng 5%. Dùng cùng một loại đơn vị (Mi) cho cả limit lẫn heap, và chừa chỗ cho stack, thư viện native.',
      },
      {
        text: 'M và Mi là một, Kubernetes chỉ làm tròn khác nhau; lỗi nằm ở kernel tính sai',
        why: 'Đây là ngộ nhận phổ biến. 1 Mi = 1 048 576 byte, 1 M = 1 000 000 byte. Kubernetes tính đúng, cấu hình mới sai.',
      },
    ],
  },
  {
    id: 'foundation.hex-permission-flags',
    phase: 'foundation',
    lesson: 'binary-numbers',
    kind: 'predict',
    prompt: 'Quyền của user lưu trong một cột bitmask. Log ghi flags=0x1A. User này có những quyền nào?',
    code: `READ   = 0x01
WRITE  = 0x02
SHARE  = 0x04
ADMIN  = 0x08
DELETE = 0x10

user.flags = 0x1A`,
    options: [
      {
        text: 'READ và SHARE',
        why: 'Đây là lỗi đọc bit ngược chiều: nibble A = 1010 bị đọc thành 0101. Bit thấp nhất (2⁰) luôn nằm bên phải.',
      },
      {
        text: 'Không có DELETE, vì 0x10 là số 10 chứ không phải một bit riêng',
        why: '0x10 là 16 = 0001 0000, đúng một bit (2⁴). Nhầm 0x10 với 10 là lỗi hay gặp khi quên hex là cơ số 16.',
      },
      {
        text: 'WRITE, ADMIN và DELETE',
        correct: true,
        why: 'Mỗi chữ số hex là 4 bit: 1 = 0001, A = 1010, nên 0x1A = 0001 1010. Các bit bật là 2⁴ (DELETE), 2³ (ADMIN), 2¹ (WRITE).',
      },
    ],
  },
  {
    id: 'foundation.hex-in-backend',
    phase: 'foundation',
    lesson: 'binary-numbers',
    kind: 'open',
    prompt:
      'Vì sao hash, UUID, hex dump thường được hiển thị bằng hex thay vì thập phân? Một SHA-256 dài bao nhiêu ký tự hex, và vì sao token trong HTTP header lại hay dùng base64?',
    answer:
      'Vì 16 = 2⁴ nên mỗi chữ số hex ứng đúng 4 bit, đổi qua lại nhị phân chỉ là gom hoặc tách từng nibble, không cần tính toán. Một byte luôn là đúng 2 chữ số hex (0x00 tới 0xFF, 256 giá trị), nên nhìn hex là thấy ngay từng byte và từng bit. SHA-256 có 256 bit = 32 byte = 64 ký tự hex; UUID 128 bit là 32 ký tự hex. Cái giá là hex làm dữ liệu dài gấp 2, còn base64 mỗi ký tự mang 6 bit nên chỉ dài khoảng 4/3. Vì vậy token, chữ ký trong header thường dùng base64 cho gọn, còn log và debug dùng hex cho dễ đọc.',
    points: [
      'Một chữ số hex = 4 bit (16 = 2⁴)',
      '1 byte = 2 chữ số hex, 256 giá trị',
      'SHA-256: 256 bit = 64 ký tự hex',
      'Hex dài gấp 2, base64 chỉ khoảng 4/3',
    ],
  },

  /* ================= foundation: IEEE 754 ================= */
  {
    id: 'foundation.float-money-sum',
    phase: 'foundation',
    lesson: 'ieee754',
    kind: 'debug',
    prompt:
      'Báo cáo doanh thu lệch 0.01 so với đối soát ngân hàng. Chạy lại cùng câu SQL đôi khi ra số khác ở chữ số cuối. Cách sửa đúng là gì?',
    code: `CREATE TABLE payments (id BIGINT, amount DOUBLE PRECISION);

SELECT SUM(amount) FROM payments WHERE day = '2026-11-01';
-- 1049999.9999999998   (lần chạy khác: 1050000.0000000002)`,
    options: [
      {
        text: 'Chạy SUM với một worker để thứ tự cộng cố định',
        why: 'Thứ tự cộng cố định làm kết quả ổn định nhưng vẫn sai, vì từng giá trị như 0.1 vốn đã chỉ được lưu xấp xỉ.',
      },
      {
        text: 'Bọc ROUND(SUM(amount), 2) là đủ',
        why: 'Làm tròn ở cuối che triệu chứng nhưng sai số vẫn tích luỹ và có thể rơi đúng điểm giữa, làm tròn sai một xu.',
      },
      {
        text: 'Đổi sang FLOAT (32 bit) để DB cộng nhanh và ổn định hơn',
        why: 'float32 chỉ có khoảng 7 chữ số tin cậy, với số triệu thì sai số còn lớn hơn nhiều.',
      },
      {
        text: 'Lưu tiền bằng NUMERIC(19,4) hoặc số nguyên đơn vị nhỏ nhất',
        correct: true,
        why: 'Số thực nhị phân không biểu diễn chính xác 0.1, và phép cộng float không có tính kết hợp nên DB cộng song song theo thứ tự khác ra số khác. Tiền phải dùng numeric hoặc integer.',
      },
    ],
  },
  {
    id: 'foundation.json-bigint-id',
    phase: 'foundation',
    lesson: 'ieee754',
    kind: 'predict',
    prompt:
      'Backend trả id đơn hàng 64 bit dạng số trong JSON. Frontend JavaScript parse rồi gọi API chi tiết. Điều gì xảy ra?',
    code: `// response
{ "order_id": 9007199254740993 }

// frontend
const o = JSON.parse(body);
fetch('/orders/' + o.order_id);`,
    options: [
      {
        text: 'Gọi /orders/9007199254740992 và nhận 404, vì Number của JS chỉ giữ chính xác số nguyên tới 2⁵³ − 1',
        correct: true,
        why: 'Number là float64 với 52 bit định trị. Trên 2⁵³ khoảng cách giữa hai số liền kề là 2, nên ...993 bị làm tròn thành ...992. Gửi id 64 bit dạng chuỗi.',
      },
      {
        text: 'JSON.parse ném lỗi vì JSON không cho số lớn hơn 32 bit',
        why: 'Spec JSON không giới hạn độ dài số. Lỗi nằm ở cách JS lưu số sau khi parse, và nó im lặng, không ném gì.',
      },
      {
        text: 'Gọi đúng /orders/9007199254740993 vì số nguyên không bị sai số như số lẻ',
        why: 'Số nguyên cũng bị làm tròn khi vượt quá số bit định trị. Chỉ số nguyên tới 2⁵³ mới chắc chắn chính xác.',
      },
      {
        text: 'id bị cắt còn 2³¹ − 1 vì JS dùng int32',
        why: 'Chỉ phép toán bit (|, &) mới ép về int32. Number thường là float64.',
      },
    ],
  },
  {
    id: 'foundation.float-compare-explain',
    phase: 'foundation',
    lesson: 'ieee754',
    kind: 'open',
    prompt: 'Vì sao 0.1 + 0.2 === 0.3 trả về false? Trong code backend bạn so sánh và tính tiền thế nào cho đúng?',
    answer:
      '0.1 trong nhị phân là phân số lặp vô hạn (0.000110011…), còn float64 chỉ có 52 bit định trị nên phải làm tròn: giá trị lưu thật là 0.1000000000000000055…. Cộng hai số đã xấp xỉ rồi làm tròn lần nữa ra 0.30000000000000004, khác với số float gần 0.3 nhất. Vì vậy không so sánh bằng == hai số thực đã qua tính toán, mà so với sai số cho phép, tốt nhất là sai số tương đối vì khoảng cách giữa hai float liền kề (ULP) tăng theo độ lớn. Với tiền thì không dùng float: lưu số nguyên đơn vị nhỏ nhất (cent) hoặc DECIMAL/NUMERIC, và làm tròn bằng Decimal với chế độ làm tròn ghi rõ.',
    points: [
      '0.1 không biểu diễn hữu hạn trong nhị phân',
      'float64 có 52 bit định trị nên phải làm tròn',
      'Không so sánh ==, dùng sai số (tương đối)',
      'Tiền: số nguyên đơn vị nhỏ nhất hoặc DECIMAL',
    ],
  },

  /* ================= foundation: Chu trình lệnh ================= */
  {
    id: 'foundation.jnz-wrong-target',
    phase: 'foundation',
    lesson: 'instruction-cycle',
    kind: 'debug',
    prompt:
      'Chương trình phải tính 3 + 2 + 1 = 6 và ghi vào RAM[10]. Một lệnh nhảy bị ghi nhầm địa chỉ. Khi CPU gặp HALT, RAM[10] chứa gì?',
    code: `0: MOVI  R1, 3      ; i = 3
1: MOVI  R2, 0      ; sum = 0
2: ADD   R2, R1     ; sum += i
3: SUBI  R1, 1      ; i -= 1, đặt cờ Z
4: JNZ   1          ; đúng ra phải là JNZ 2
5: STORE R2, [10]
6: HALT`,
    options: [
      {
        text: '6, vì vòng lặp vẫn chạy 3 lần như cũ',
        why: 'Vòng vẫn chạy 3 lần, nhưng mỗi lần JNZ ghi PC = 1 nên MOVI R2, 0 chạy lại và xoá tổng cũ.',
      },
      {
        text: '1',
        correct: true,
        why: 'JNZ chỉ ghi vào PC. Nhảy về 1 làm sum = 0 ở đầu mỗi vòng: lần cuối sum = 0 + 1 rồi i = 0, Z = 1, không nhảy, STORE ghi 1.',
      },
      {
        text: 'Lặp vô hạn, không bao giờ tới HALT',
        why: 'Nhảy về 1 không chạy lại MOVI R1, 3 (ở địa chỉ 0), nên i vẫn giảm 3 → 2 → 1 → 0 và vòng lặp dừng.',
      },
      {
        text: '0, vì lệnh cuối trước STORE là MOVI R2, 0',
        why: 'Sau MOVI R2, 0 còn ADD R2, R1 cộng i = 1 vào. Phải lần theo PC từng lệnh, không đoán theo thứ tự dòng.',
      },
    ],
  },
  {
    id: 'foundation.fetch-count-loop',
    phase: 'foundation',
    lesson: 'instruction-cycle',
    kind: 'predict',
    prompt:
      'Với chương trình đúng (lệnh 4 là JNZ 2), CPU thực hiện bao nhiêu lần FETCH từ lúc bắt đầu tới khi fetch lệnh HALT (tính cả HALT)?',
    code: `0: MOVI  R1, 3
1: MOVI  R2, 0
2: ADD   R2, R1
3: SUBI  R1, 1
4: JNZ   2
5: STORE R2, [10]
6: HALT`,
    options: [
      {
        text: '7, mỗi dòng chương trình được fetch một lần',
        why: 'Chương trình có 7 dòng, nhưng CPU fetch theo PC. Lệnh 2–4 nằm trong vòng lặp nên bị fetch lại mỗi vòng.',
      },
      {
        text: '11',
        why: 'Đây là số lệnh tới hết vòng lặp (2 + 3 × 3), bỏ quên STORE và HALT cũng phải được fetch.',
      },
      {
        text: '13',
        correct: true,
        why: '2 lệnh MOVI, 3 vòng × (ADD, SUBI, JNZ) = 9, rồi STORE và HALT: 2 + 9 + 2 = 13 lần fetch.',
      },
      {
        text: '16, vì JNZ kiểm tra thêm một vòng nữa mới thoát',
        why: 'Vòng thứ ba SUBI đặt Z = 1, JNZ lần đó không nhảy và PC đi tiếp tới 5. Không có vòng thứ tư.',
      },
    ],
  },
  {
    id: 'foundation.one-line-many-instructions',
    phase: 'foundation',
    lesson: 'instruction-cycle',
    kind: 'open',
    prompt:
      'Đồng nghiệp ước tính: "CPU 3 GHz chạy 3 tỉ lệnh mỗi giây, nên vòng lặp 1 tỉ phần tử total += prices[i] mất khoảng 0.33 giây." Bạn phản biện thế nào?',
    answer:
      'Một dòng code không phải một lệnh máy: total += prices[i] thường là 3–5 lệnh (tính địa chỉ, load, add, có thể store), mỗi lệnh lại đi qua vòng fetch, decode, execute. Nhưng CPU hiện đại cũng không làm xong lệnh này mới bắt đầu lệnh sau: pipeline và out-of-order cho phép nhiều lệnh mỗi chu kỳ. Ngược lại, nếu dữ liệu không nằm trong cache thì CPU phải chờ RAM hàng trăm chu kỳ, nên tốc độ thật có thể kém hơn nhiều. Chỉ số đúng là IPC (lệnh mỗi chu kỳ), đo bằng perf stat. Nếu code chạy trong interpreter thì mỗi bytecode còn tốn hàng chục lệnh máy, đó là lý do JIT dịch đoạn code nóng ra mã máy.',
    points: [
      'Một dòng code là nhiều lệnh máy (load, add, store)',
      'Pipeline, out-of-order: có thể nhiều lệnh mỗi chu kỳ',
      'Chờ RAM (cache miss) làm chậm hơn nhiều',
      'Đo bằng IPC (perf stat), không suy từ GHz',
      'Interpreter tốn thêm lệnh máy cho mỗi bytecode, JIT bỏ lớp này',
    ],
  },

  /* ================= foundation: Cổng logic ================= */
  {
    id: 'foundation.bitflag-precedence',
    phase: 'foundation',
    lesson: 'logic-gates',
    kind: 'debug',
    prompt:
      'User có quyền READ | EXEC (0b101), không có WRITE, nhưng vẫn ghi được file. Code JavaScript kiểm tra quyền như dưới. Lỗi ở đâu?',
    code: `const READ = 0b100, WRITE = 0b010, EXEC = 0b001;

if (perm & WRITE != 0) {
  allowWrite();
}`,
    options: [
      {
        text: 'Phải dùng && thay cho &, vì & không phải phép kiểm tra',
        why: '&& là AND logic có short-circuit, không xét từng bit. perm && WRITE gần như luôn truthy, còn tệ hơn.',
      },
      {
        text: 'WRITE phải là 0b001 vì bit ghi luôn là bit thấp nhất',
        why: 'Gán bit nào cho quyền nào là quy ước, miễn nhất quán. Đổi hằng số không sửa được biểu thức sai.',
      },
      {
        text: 'perm lưu dạng chuỗi "101" nên & ép kiểu sai',
        why: 'perm là số 0b101 = 5. Vấn đề nằm ở thứ tự ưu tiên toán tử, không ở kiểu dữ liệu.',
      },
      {
        text: '!= ưu tiên cao hơn &, nên biểu thức thành perm & (WRITE != 0) = perm & 1, tức là đang kiểm tra bit EXEC',
        correct: true,
        why: 'Trong C và JS, ==/!= ưu tiên cao hơn &. 0b101 & 1 = 1 nên điều kiện đúng. Sửa thành (perm & WRITE) !== 0, luôn đặt ngoặc khi kiểm tra cờ.',
      },
    ],
  },
  {
    id: 'foundation.xor-parity-recover',
    phase: 'foundation',
    lesson: 'logic-gates',
    kind: 'predict',
    prompt:
      'Một mảng đĩa kiểu RAID 5 lưu parity p = d1 XOR d2 XOR d3. Đĩa chứa d2 hỏng. Từ các khối còn lại, d2 khôi phục được là bao nhiêu?',
    code: `d1 = 1011
d2 = ????   (mất)
d3 = 0110
p  = 0001`,
    options: [
      {
        text: '1100',
        correct: true,
        why: 'XOR với chính nó ra 0, nên d2 = p XOR d1 XOR d3 = 0001 ^ 1011 ^ 0110 = 1010 ^ 0110 = 1100.',
      },
      {
        text: '1010',
        why: 'Đây là p XOR d1, quên XOR thêm d3. Muốn khử d3 khỏi p cũng phải XOR d3 vào.',
      },
      {
        text: '0111',
        why: 'Đây là p XOR d3, quên d1. Mọi khối còn sống đều phải tham gia phép XOR.',
      },
      {
        text: '0011',
        why: 'Đây là đảo bit (NOT) của đáp án, như thể nhầm XOR với XNOR. XOR ra 1 khi hai bit khác nhau.',
      },
    ],
  },
  {
    id: 'foundation.ripple-carry-delay',
    phase: 'foundation',
    lesson: 'logic-gates',
    kind: 'open',
    prompt:
      'Trên mạch cộng ripple-carry 4 bit, vì sao 1111 + 0001 là trường hợp chậm nhất? CPU 64 bit làm gì để phép cộng vẫn xong trong 1 chu kỳ?',
    answer:
      'Mỗi cột là một full adder gồm hai half adder (S = a XOR b, C = a AND b) và một cổng OR gom bit nhớ: Cout = G OR (P AND Cin). Với 1111 + 0001, cột 0 sinh nhớ, nhớ đó làm cột 1 sinh nhớ, rồi cột 2, cột 3: bit nhớ phải đi qua đủ 4 cột mới ra kết quả 1 0000. Mỗi cột thêm khoảng 2 tầng cổng, nên ripple-carry n bit mất khoảng 2n độ trễ cổng, tăng tuyến tính. Với 64 bit thì quá chậm, nên CPU dùng carry-lookahead hoặc prefix adder: tính sẵn tín hiệu sinh nhớ (G) và truyền nhớ (P) rồi gộp theo cây, độ trễ chỉ khoảng log n.',
    points: [
      'Full adder: hai half adder + OR cho bit nhớ',
      'Bit nhớ đi lần lượt qua mọi cột (1111 + 1 lan hết 4 cột)',
      'Ripple-carry: độ trễ tăng tuyến tính, khoảng 2n tầng cổng',
      'CPU dùng carry-lookahead/prefix adder, độ trễ ~log n',
    ],
  },

  /* ================= foundation: Lập lịch tiến trình ================= */
  {
    id: 'foundation.rr-convoy-wait',
    phase: 'foundation',
    lesson: 'process-scheduling',
    kind: 'predict',
    prompt:
      'Workload "đoàn xe": một job dài đến trước ba job ngắn, 1 CPU. FCFS cho thời gian chờ trung bình 5.75. Với Round Robin quantum 2 (job mới đến được xếp vào hàng trước job vừa hết lượt), thời gian chờ trung bình là bao nhiêu?',
    code: `tiến trình  đến  burst
P1           0     8
P2           1     1
P3           1     1
P4           2     2`,
    options: [
      {
        text: '5.75, Round Robin không đổi được gì vì tổng công việc vẫn vậy',
        why: 'Tổng công việc không đổi, nhưng thứ tự thì đổi. Job ngắn không còn phải chờ P1 chạy hết 8 đơn vị.',
      },
      {
        text: '2.25',
        correct: true,
        why: 'P1 chạy 0–2 rồi xếp cuối hàng; P2 chạy 2–3, P3 3–4, P4 4–6, P1 6–12. Chờ: P1 = 4, P2 = 1, P3 = 2, P4 = 2, trung bình 9 / 4 = 2.25.',
      },
      {
        text: '1.25',
        why: 'Đây là response time trung bình (thời gian tới lần chạy đầu tiên), không tính lúc P1 bị ngắt rồi đứng chờ lại.',
      },
      {
        text: 'Cao hơn 5.75, vì P1 bị ngắt và phải chờ thêm nhiều lần',
        why: 'P1 chờ thêm 4 đơn vị, nhưng ba job ngắn bớt chờ rất nhiều. Đây chính là cách RR phá hiệu ứng đoàn xe.',
      },
    ],
  },
  {
    id: 'foundation.quantum-size',
    phase: 'foundation',
    lesson: 'process-scheduling',
    kind: 'tradeoff',
    prompt:
      'Máy chạy cả worker API (request ngắn, cần phản hồi nhanh) lẫn job batch dài. Bạn tự viết scheduler kiểu Round Robin. Chọn quantum thế nào?',
    options: [
      {
        text: 'Vài mili giây: đủ dài so với chi phí context switch, đủ ngắn để job tương tác không chờ lâu',
        correct: true,
        why: 'Quantum phải lớn hơn nhiều so với chi phí lưu/khôi phục thanh ghi và làm nguội cache, nhưng nhỏ so với độ trễ người dùng cảm nhận. OS thật chọn cỡ vài ms.',
      },
      {
        text: 'Càng nhỏ càng tốt, ví dụ 1 micro giây, để response time gần 0',
        why: 'Quantum quá nhỏ thì phần lớn thời gian CPU dùng cho context switch thay vì làm việc thật.',
      },
      {
        text: 'Rất lớn, ví dụ 1 giây, để giảm số lần context switch',
        why: 'Quantum quá lớn làm Round Robin thoái hoá thành FCFS: request API kẹt sau job batch cả giây.',
      },
      {
        text: 'Bỏ quantum, dùng SJF không ngắt vì nó luôn cho thời gian chờ nhỏ nhất',
        why: 'SJF không ngắt vẫn kẹt sau job dài đã chạy trước, cần biết trước burst, và job dài có thể bị đói.',
      },
    ],
  },
  {
    id: 'foundation.fcfs-sjf-rr',
    phase: 'foundation',
    lesson: 'process-scheduling',
    kind: 'open',
    prompt: 'So sánh FCFS, SJF và Round Robin. Mỗi chính sách hỏng ở tình huống nào, và Linux thật làm gì?',
    answer:
      'FCFS đơn giản và công bằng theo thứ tự đến, nhưng bị hiệu ứng đoàn xe: một job dài đến trước bắt mọi job ngắn phía sau chờ. SJF chọn job ngắn nhất nên cho thời gian chờ trung bình nhỏ nhất khi mọi job có mặt cùng lúc, nhưng OS không biết trước burst, và job dài có thể bị đói nếu job ngắn liên tục đến. Round Robin cho mỗi tiến trình chạy tối đa một quantum rồi ngắt bằng timer và xếp cuối hàng, nên response time tốt; quantum quá nhỏ thì tốn context switch, quá lớn thì thành FCFS. Linux không dùng thuần cái nào: CFS (và EEVDF từ 6.6) chọn task có vruntime nhỏ nhất, trọng số theo nice, lập lịch theo thread trên run queue của từng lõi.',
    points: [
      'FCFS: hiệu ứng đoàn xe',
      'SJF: tối ưu chờ trung bình nhưng cần biết burst, job dài bị đói',
      'RR: quantum + ngắt timer, response time tốt',
      'Quantum nhỏ tốn context switch, lớn thành FCFS',
      'Linux: CFS/EEVDF theo vruntime, lập lịch theo thread',
    ],
  },

  /* ================= foundation: System call ================= */
  {
    id: 'foundation.tiny-writes-sys-cpu',
    phase: 'foundation',
    lesson: 'syscall',
    kind: 'debug',
    prompt: 'Service tốn nhiều CPU dù logic đơn giản. top và strace -c (chạy vài giây) cho kết quả như dưới. Nên làm gì?',
    code: `%Cpu(s): 20.1 us, 55.3 sy, 0.0 wa, 24.6 id

$ strace -c -p 4121
% time   calls      syscall
  91.2   2,304,118  write      # fd 7 = app.log, trung bình 90 byte
   4.1      12,880  epoll_wait`,
    options: [
      {
        text: 'Đĩa chậm, chuyển log sang SSD',
        why: 'wa = 0, CPU không chờ đĩa. sy cao nghĩa là CPU bận chạy code kernel cho quá nhiều syscall, không phải đĩa chậm.',
      },
      {
        text: 'Tăng số thread để chia tải ghi log',
        why: 'Thêm thread vẫn gọi chừng đó lần write(), còn thêm tranh chấp. Số syscall mới là vấn đề.',
      },
      {
        text: 'Dùng logger có buffer, gom nhiều dòng rồi ghi một lần (hoặc writev)',
        correct: true,
        why: 'Mỗi dòng log là một lần qua ranh giới user/kernel, cỡ 100+ ns cộng chi phí kernel. Ghi theo khối lớn giảm số syscall hàng trăm lần.',
      },
      {
        text: 'Không sao, sy cao là do strace, tắt strace là hết',
        why: 'strace làm app chậm thêm, nhưng sy 55% thấy được ngay trong top. strace -c chỉ xác nhận thủ phạm là hàng triệu write() nhỏ.',
      },
    ],
  },
  {
    id: 'foundation.load-high-cpu-idle',
    phase: 'foundation',
    lesson: 'syscall',
    kind: 'debug',
    prompt: 'Máy 8 lõi báo load average 38, nhưng CPU idle 85%. Kết quả ps như dưới. Kết luận nào đúng?',
    code: `$ uptime
 load average: 38.12, 35.40, 30.02
$ ps -eo pid,stat,wchan:20,cmd | grep worker | head -3
 2211 D    nfs_wait_bit_killable  worker --export
 2212 D    nfs_wait_bit_killable  worker --export
 2213 D    nfs_wait_bit_killable  worker --export`,
    options: [
      {
        text: 'Nghẽn I/O: nhiều tiến trình kẹt ở trạng thái D chờ NFS, và Linux tính cả D vào load',
        correct: true,
        why: 'D là ngủ không ngắt được, thường chờ đĩa hoặc NFS. Chúng không dùng CPU nhưng vẫn được đếm vào load average. Cần điều tra phía NFS.',
      },
      {
        text: 'Thiếu CPU, cần thêm lõi vì load gấp gần 5 lần số lõi',
        why: 'Load cao trên Linux không chỉ do tiến trình chờ CPU. CPU idle 85% cho thấy không thiếu CPU.',
      },
      {
        text: 'Các worker bị deadlock mutex trong user space',
        why: 'Chờ mutex thường là trạng thái S (ngắt được) và không tính vào load. wchan chỉ rõ đang chờ NFS.',
      },
      {
        text: 'Các worker đang ở Ready, chờ bộ lập lịch cho chạy',
        why: 'Ready hiện là R trong ps. D nghĩa là Blocked chờ sự kiện I/O, bộ lập lịch bỏ qua chúng.',
      },
    ],
  },
  {
    id: 'foundation.syscall-boundary-cost',
    phase: 'foundation',
    lesson: 'syscall',
    kind: 'open',
    prompt:
      'Vì sao code ứng dụng không tự đọc card mạng hay đĩa mà phải gọi system call? Một syscall diễn ra thế nào, tốn gì, và bạn giảm chi phí đó ra sao trên server?',
    answer:
      'CPU có hai chế độ: kernel mode được điều khiển thiết bị, còn code ứng dụng chạy ở user mode bị cấm các lệnh đó, nên chương trình lỗi chỉ chết một mình và không đọc được bộ nhớ của tiến trình khác. Muốn làm I/O, libc nạp số hiệu syscall và tham số vào thanh ghi rồi chạy lệnh syscall: CPU sang ring 0, kernel cất ngữ cảnh, tra bảng syscall, làm việc (có thể cho tiến trình ngủ chờ I/O), chép dữ liệu rồi sysret về user mode. Mỗi lần như vậy tốn cỡ 100+ ns so với vài ns của một lời gọi hàm, chưa kể phần việc của kernel. Trên server nên đọc ghi theo khối lớn, dùng logger có buffer, writev, recvmmsg hoặc io_uring để gom việc; sy cao trong top là dấu hiệu gọi syscall quá vụn.',
    points: [
      'User mode bị cấm truy cập thiết bị, kernel mode thì được',
      'Ranh giới giúp cách ly lỗi và bảo vệ bộ nhớ',
      'Lệnh syscall: sang ring 0, tra bảng, làm việc, sysret',
      'Đắt hơn gọi hàm nhiều (cỡ 100+ ns)',
      'Gom việc: buffer, writev, io_uring; sy cao là dấu hiệu',
    ],
  },

  /* ================= net-basics: Đóng gói dữ liệu ================= */
  {
    id: 'net-basics.pmtu-black-hole',
    phase: 'net-basics',
    lesson: 'encapsulation',
    kind: 'debug',
    prompt:
      'Sau khi chuyển service vào overlay network (VXLAN), health check và các GET nhỏ chạy bình thường, nhưng upload file vài trăm KB thì treo tới timeout. Firewall giữa hai mạng chặn toàn bộ ICMP. Nguyên nhân có khả năng nhất?',
    code: `GET /health            200   3 ms
GET /api/items?id=12   200   8 ms
POST /api/upload       (treo 60 s) timeout
# MTU của interface trong pod: 1450`,
    options: [
      {
        text: 'Body quá lớn so với giới hạn của app',
        why: 'Vượt giới hạn body thì app trả 413 ngay, không treo. Treo đúng khi gói lớn là dấu hiệu của tầng mạng.',
      },
      {
        text: 'TCP window của server đầy',
        why: 'Window đầy chỉ làm chậm lại, dữ liệu vẫn đi khi bên nhận đọc. Nó không giải thích vì sao chỉ gói lớn mới mất.',
      },
      {
        text: 'Keep-alive hết hạn giữa chừng',
        why: 'Hết keep-alive thì kết nối bị đóng, client thấy lỗi reset chứ không treo, và nó không phụ thuộc kích thước request.',
      },
      {
        text: 'PMTU black hole: lớp VXLAN thêm 50 byte, gói đầy 1500 byte có cờ DF bị bỏ, và ICMP "Fragmentation Needed" bị chặn nên bên gửi không biết thu nhỏ gói',
        correct: true,
        why: 'Gói nhỏ lọt qua, gói đầy MTU thì bị bỏ âm thầm. Sửa bằng cách cho phép ICMP type 3 code 4, hạ MTU hoặc kẹp MSS (MSS clamping).',
      },
    ],
  },
  {
    id: 'net-basics.router-rewrites-headers',
    phase: 'net-basics',
    lesson: 'encapsulation',
    kind: 'predict',
    prompt:
      'Một HTTP request từ laptop đi qua router để ra Internet. Khi gói rời router sang chặng kế tiếp, những gì đã thay đổi so với lúc vào?',
    options: [
      {
        text: 'Không gì đổi, router chỉ chuyển nguyên frame sang cổng khác',
        why: 'Đó là việc của switch trong một LAN. Router nối hai mạng khác nhau nên phải bọc frame mới cho mạng phía bên kia.',
      },
      {
        text: 'IP đích được đổi thành IP của router chặng kế tiếp',
        why: 'IP đích giữ nguyên tới tận server (trừ khi có NAT). Chặng kế tiếp chỉ thể hiện qua MAC đích của frame mới.',
      },
      {
        text: 'Header Ethernet được thay mới (MAC nguồn, đích của chặng kế), TTL trong IP giảm 1; TCP và HTTP giữ nguyên',
        correct: true,
        why: 'Router bóc Ethernet, đọc tới tầng 3 để tra bảng định tuyến, giảm TTL (và tính lại checksum IP), rồi bọc Ethernet mới. Nó không đọc HTTP.',
      },
      {
        text: 'Router đọc header Host của HTTP để chọn đường đi',
        why: 'Router thường dừng ở tầng 3. Đọc HTTP là việc của proxy hoặc load balancer L7, và chúng phải kết thúc TCP/TLS mới đọc được.',
      },
    ],
  },
  {
    id: 'net-basics.encapsulation-overhead',
    phase: 'net-basics',
    lesson: 'encapsulation',
    kind: 'open',
    prompt:
      'Một HTTP request 78 byte rời máy bạn qua Ethernet. Mô tả các lớp header được bọc thêm, frame cuối cùng dài bao nhiêu, và vì sao MSS thường là 1460?',
    answer:
      'Dữ liệu đi xuống từng tầng, mỗi tầng bọc thêm header của mình: TCP thêm 20 byte (cổng, số thứ tự), IPv4 thêm 20 byte (IP nguồn, đích, TTL), Ethernet thêm 14 byte đầu và 4 byte FCS ở đuôi. Frame thành 78 + 20 + 20 + 18 = 136 byte, tức 58 byte header cho 78 byte dữ liệu. Mỗi header có trường cho biết lớp bên trong là gì (EtherType, protocol, cổng) để bên nhận bóc ngược lên đúng tầng. MTU của Ethernet là 1500 byte cho phần IP trở lên; trừ 20 byte IP và 20 byte TCP còn MSS = 1460 byte dữ liệu mỗi segment. Đi qua đường hầm như VXLAN thì header thêm vào làm MTU hiệu dụng nhỏ đi (1450).',
    points: [
      'Bọc xuống, bóc lên: mỗi tầng một header',
      'TCP 20 B, IP 20 B, Ethernet 14 + 4 B: frame 136 B',
      'Trường "lớp trong là gì" (EtherType, protocol, port)',
      'MTU 1500 − 40 = MSS 1460',
    ],
  },

  /* ================= net-basics: IPv6 ================= */
  {
    id: 'net-basics.ipv6-rate-limit-64',
    phase: 'net-basics',
    lesson: 'ipv6',
    kind: 'debug',
    prompt:
      'API login giới hạn 5 lần thử mỗi phút theo IP. Log cho thấy một kẻ tấn công thử hàng nghìn mật khẩu mỗi phút qua IPv6 mà không bị chặn. Sửa thế nào?',
    code: `POST /login  2001:db8:4a:7:91c2:3b0e:aa10:51f2  401
POST /login  2001:db8:4a:7:5d0f:e2a1:7c33:09b8  401
POST /login  2001:db8:4a:7:c4e8:110b:9f02:6d7a  401
# rate limit key = địa chỉ đầy đủ (/128)`,
    options: [
      {
        text: 'Tính key rate limit theo 64 bit đầu (/64) với IPv6',
        correct: true,
        why: 'Mỗi mạng LAN IPv6 thường được cấp nguyên một /64, máy trong đó tự đổi 64 bit sau (địa chỉ tạm) thoải mái. Gộp theo /64 mới chặn đúng một người dùng/mạng.',
      },
      {
        text: 'Giữ key /128 nhưng hạ ngưỡng xuống 1 lần mỗi phút',
        why: 'Kẻ tấn công có 2⁶⁴ địa chỉ trong một /64, mỗi lần thử một địa chỉ mới. Ngưỡng thấp đến đâu cũng không chạm tới.',
      },
      {
        text: 'Chặn toàn bộ IPv6, chỉ nhận IPv4',
        why: 'Cắt đi một phần lớn người dùng hợp lệ mà không cần thiết; vấn đề là cách chọn key, không phải giao thức.',
      },
      {
        text: 'Lấy IP từ X-Forwarded-For thay cho địa chỉ kết nối',
        why: 'Header này client tự đặt được nếu không có proxy tin cậy ở trước, còn dễ giả hơn. Nó không giải quyết chuyện đổi địa chỉ trong /64.',
      },
    ],
  },
  {
    id: 'net-basics.localhost-v6-refused',
    phase: 'net-basics',
    lesson: 'ipv6',
    kind: 'debug',
    prompt:
      'Dev server chạy ổn, nhưng một script gọi nó qua localhost thì báo lỗi như dưới. Nguyên nhân là gì?',
    code: `$ ss -ltn | grep 3000
LISTEN 0 511 127.0.0.1:3000 0.0.0.0:*

$ node call.js   # fetch("http://localhost:3000/health")
Error: connect ECONNREFUSED ::1:3000`,
    options: [
      {
        text: 'Firewall của máy chặn cổng 3000',
        why: 'Firewall chặn thường làm gói bị bỏ, client thấy timeout. ECONNREFUSED nghĩa là kernel trả RST vì không ai nghe địa chỉ đó.',
      },
      {
        text: 'Loopback không hỗ trợ IPv6',
        why: '::1 là loopback của IPv6 và hoạt động bình thường. Chỉ là không có socket nào nghe trên ::1:3000.',
      },
      {
        text: 'localhost được phân giải thành ::1 trước, còn server chỉ nghe 127.0.0.1; cho server nghe :: (dual-stack) hoặc gọi thẳng 127.0.0.1',
        correct: true,
        why: 'localhost có hai địa chỉ: ::1 và 127.0.0.1. Client thử ::1 và bị RST vì socket chỉ bind IPv4.',
      },
      {
        text: 'Cổng 3000 đang bị tiến trình khác chiếm',
        why: 'Cổng bị chiếm thì lỗi EADDRINUSE xảy ra lúc server bind, không phải lúc client connect.',
      },
    ],
  },
  {
    id: 'net-basics.happy-eyeballs',
    phase: 'net-basics',
    lesson: 'ipv6',
    kind: 'open',
    prompt:
      'api.shop.vn có cả bản ghi AAAA và A, nhưng đường IPv6 của một nhà mạng bị hỏng. Người dùng ở nhà mạng đó gặp gì, và client hiện đại xử lý ra sao?',
    answer:
      'Client dual-stack hỏi DNS cả AAAA và A, rồi ưu tiên thử IPv6 trước. Nếu SYN qua IPv6 rơi mất mà client chỉ thử lần lượt thì phải chờ hết timeout kết nối (hàng chục giây) mới chuyển sang IPv4, trông như site treo. Happy Eyeballs (RFC 8305) giải quyết bằng chạy đua: thử IPv6, sau khoảng 250 ms chưa bắt tay xong thì mở thêm kết nối IPv4, cái nào xong trước thì dùng và huỷ cái kia, rồi nhớ kết quả cho lần sau. Người dùng chỉ chậm thêm cỡ 250–300 ms. Phía server cần đảm bảo có AAAA thì phải nghe được IPv6 thật (hoặc bỏ AAAA), nếu không mọi client IPv6 đều chịu thêm độ trễ đó.',
    points: [
      'Client hỏi cả AAAA và A, ưu tiên IPv6',
      'Không có fallback nhanh thì treo tới timeout',
      'Happy Eyeballs: sau ~250 ms đua thêm IPv4, dùng cái xong trước',
      'Có AAAA thì server phải thật sự nghe IPv6',
    ],
  },

  /* ================= net-basics: Định tuyến ================= */
  {
    id: 'net-basics.lpm-outside-prefix',
    phase: 'net-basics',
    lesson: 'routing',
    kind: 'predict',
    prompt: 'Router R1 có bảng định tuyến dưới đây. Gói tới 10.4.1.7 được gửi cho ai?',
    code: `0.0.0.0/0      via 203.0.113.1   # ISP
10.0.0.0/8     via 172.16.12.2   # R2
10.4.0.0/24    via 172.16.13.3   # R3
10.1.0.0/24    dev eth0          # LAN trực tiếp`,
    options: [
      {
        text: 'R3, vì dòng 10.4.0.0/24 cụ thể nhất',
        why: '10.4.0.0/24 chỉ gồm 10.4.0.0–10.4.0.255. 10.4.1.7 khác byte thứ ba nên không khớp, dù trông "giống 10.4".',
      },
      {
        text: 'R2',
        correct: true,
        why: 'Chỉ có 0.0.0.0/0 và 10.0.0.0/8 khớp. Longest prefix match chọn /8, nên gói đi R2.',
      },
      {
        text: 'ISP, vì router dùng dòng khớp đầu tiên trong bảng',
        why: 'Router không xét theo thứ tự dòng mà theo prefix dài nhất. Default route chỉ dùng khi không còn dòng nào khác khớp.',
      },
      {
        text: 'Bỏ gói và gửi ICMP Destination Unreachable',
        why: 'Có default route 0.0.0.0/0 thì luôn có dòng khớp. Unreachable chỉ xảy ra khi không dòng nào khớp.',
      },
    ],
  },
  {
    id: 'net-basics.docker-route-overlap',
    phase: 'net-basics',
    lesson: 'routing',
    kind: 'debug',
    prompt:
      'Sau khi cài Docker, laptop không kết nối được DB công ty 172.17.3.20 qua VPN nữa; trước đó vẫn chạy. Kết quả lệnh như dưới. Nguyên nhân và cách sửa?',
    code: `$ ip route
default via 192.168.1.1 dev wlan0
172.16.0.0/12 dev tun0          # VPN công ty
172.17.0.0/16 dev docker0 proto kernel

$ ip route get 172.17.3.20
172.17.3.20 dev docker0 src 172.17.0.1`,
    options: [
      {
        text: 'VPN bị Docker làm rớt kết nối, cần kết nối lại VPN',
        why: 'tun0 vẫn còn route. Kết nối lại không đổi gì vì bảng định tuyến vẫn chọn docker0.',
      },
      {
        text: 'Firewall của Docker (iptables) chặn cổng DB',
        why: 'ip route get cho thấy gói đã đi sai interface ngay từ bước chọn đường, trước cả firewall.',
      },
      {
        text: 'Route mặc định đi qua wlan0 nên gói ra Internet',
        why: 'Default chỉ dùng khi không dòng nào khác khớp. Ở đây có hai dòng cụ thể hơn khớp.',
      },
      {
        text: '172.17.0.0/16 của docker0 dài hơn 172.16.0.0/12 của VPN nên thắng; đổi dải mạng của Docker (bip, default-address-pools) sang dải không trùng',
        correct: true,
        why: 'Longest prefix match: /16 thắng /12, gói đi vào bridge docker0 thay vì VPN. Cách sửa là dời dải Docker, không phải chỉnh VPN.',
      },
    ],
  },
  {
    id: 'net-basics.traceroute-ttl',
    phase: 'net-basics',
    lesson: 'routing',
    kind: 'open',
    prompt: 'traceroute hoạt động thế nào? Một dòng "* * *" ở giữa kết quả có nghĩa là gói bị mất ở router đó không?',
    answer:
      'Mỗi router trừ TTL đi 1, về 0 thì huỷ gói và gửi ICMP Time Exceeded về nguồn; TTL vốn để chặn gói chạy vòng vô tận khi có vòng lặp định tuyến. traceroute lợi dụng điều này: gửi gói với TTL = 1, 2, 3…, router thứ n trả Time Exceeded nên lộ IP và độ trễ của chặng thứ n. Trên Linux nó gửi UDP tới cổng cao (33434 trở lên), máy đích trả Port Unreachable là biết đã tới nơi; tracert của Windows dùng ICMP Echo. Dòng * * * chỉ nghĩa là router đó không trả ICMP (thường do chính sách), nếu các chặng sau vẫn hiện thì gói vẫn đi qua bình thường. Thấy hai IP lặp đi lặp lại là dấu hiệu vòng lặp định tuyến.',
    points: [
      'Mỗi router giảm TTL, về 0 thì gửi ICMP Time Exceeded',
      'traceroute gửi TTL tăng dần 1, 2, 3…',
      'Tới đích nhận Port Unreachable (UDP) hoặc Echo Reply',
      '* * * là router không trả ICMP, không phải mất gói',
    ],
  },

  /* ================= net-basics: Switch & ARP ================= */
  {
    id: 'net-basics.vip-failover-stale-arp',
    phase: 'net-basics',
    lesson: 'switch-arp',
    kind: 'debug',
    prompt:
      'Hai load balancer on-prem dùng keepalived chia nhau VIP 192.168.1.50. lb1 chết, VIP chuyển sang lb2, nhưng app server vẫn gửi tới lb1 thêm khoảng một phút. Trên app server thấy như dưới. Nguyên nhân?',
    code: `$ ip neigh show 192.168.1.50
192.168.1.50 dev eth0 lladdr a4:5e:60:00:00:01 STALE   # MAC của lb1
# MAC của lb2: a4:5e:60:00:00:02`,
    options: [
      {
        text: 'DNS của VIP còn cache theo TTL cũ',
        why: 'App gọi thẳng IP 192.168.1.50, IP không đổi. Thứ còn cũ là ánh xạ IP → MAC, không phải tên → IP.',
      },
      {
        text: 'ARP cache của app server còn giữ MAC của lb1; lb2 phải gửi gratuitous ARP khi nhận VIP (kiểm tra keepalived có gửi và mạng không lọc nó)',
        correct: true,
        why: 'ARP cache vẫn dùng dòng STALE cho tới khi kiểm tra lại. Gratuitous ARP "192.168.1.50 is-at MAC lb2" cập nhật mọi máy trong LAN ngay lập tức.',
      },
      {
        text: 'Bảng MAC của switch còn trỏ về cổng của lb1',
        why: 'Frame vẫn mang MAC đích của lb1 nên switch gửi đúng tới lb1 là đúng việc. Lỗi nằm ở MAC mà app server chọn, tức ARP cache.',
      },
      {
        text: 'TCP keepalive giữ kết nối cũ tới lb1',
        why: 'Kết nối mới cũng đi sai, vì mọi gói tới VIP đều dùng MAC trong ARP cache. Keepalive không quyết định MAC đích.',
      },
    ],
  },
  {
    id: 'net-basics.switch-unknown-unicast',
    phase: 'net-basics',
    lesson: 'switch-arp',
    kind: 'predict',
    prompt:
      'Switch 4 cổng vừa khởi động lại, bảng MAC trống. Máy A (cổng 1) vẫn còn MAC của B trong ARP cache nên gửi ngay một frame unicast tới B (cổng 3). Chuyện gì xảy ra?',
    options: [
      {
        text: 'Switch học MAC của A ở cổng 1, rồi flood frame ra cổng 2, 3, 4; chỉ card mạng của B nhận, máy khác bỏ qua',
        correct: true,
        why: 'MAC đích chưa có trong bảng thì switch phải flood (unknown unicast flooding). Card mạng lọc theo MAC đích nên chỉ B giữ frame. Khi B trả lời, switch học thêm cổng của B.',
      },
      {
        text: 'Switch bỏ frame cho tới khi A gửi ARP request lại',
        why: 'Switch không bỏ frame vì không biết đích. Nó cũng không đọc ARP cache của A; ARP là việc của máy, không phải của switch.',
      },
      {
        text: 'Switch tự gửi ARP request hỏi MAC của B',
        why: 'Switch L2 không có IP để hỏi và không chạy ARP. Nó chỉ học MAC nguồn của frame đi qua.',
      },
      {
        text: 'Switch flood ra cả 4 cổng, kể cả cổng 1',
        why: 'Switch không bao giờ gửi frame ngược về cổng nó đi vào.',
      },
    ],
  },
  {
    id: 'net-basics.arp-switch-walkthrough',
    phase: 'net-basics',
    lesson: 'switch-arp',
    kind: 'open',
    prompt:
      'A (192.168.1.10) ping B (192.168.1.11) cùng LAN. ARP cache của A trống, switch vừa bật. Kể lại các frame đi trên dây và switch học được gì sau mỗi frame.',
    answer:
      'A tra ARP cache không thấy, giữ gói ICMP lại và gửi ARP request broadcast (MAC đích ff:ff:ff:ff:ff:ff) "who-has 192.168.1.11 tell 192.168.1.10". Switch học MAC của A ở cổng 1 và flood broadcast ra mọi cổng khác; các máy khác bỏ qua, B nhận ra IP của mình và tiện ghi luôn MAC của A. B gửi ARP reply unicast "192.168.1.11 is-at MAC B"; switch học cổng của B và vì đã biết cổng của A nên chỉ gửi ra cổng 1. A ghi MAC của B vào cache rồi gửi gói ICMP đang chờ, lúc này switch gửi thẳng đúng một cổng. Các gói sau không cần hỏi lại cho tới khi mục cache hết hạn; nếu B tắt, mục thành FAILED và ping báo "No route to host".',
    points: [
      'ARP request là broadcast, switch flood ra mọi cổng',
      'Switch học MAC nguồn → cổng ở mỗi frame',
      'ARP reply là unicast, gửi đúng một cổng',
      'A lưu cache rồi mới gửi gói đang chờ',
      'Không ai trả lời thì FAILED, "No route to host"',
    ],
  },

  /* ================= net-transport: Producer–consumer ================= */
  {
    id: 'net-transport.cond-wait-if',
    phase: 'net-transport',
    lesson: 'producer-consumer',
    kind: 'debug',
    prompt:
      'Hàng đợi có giới hạn, 2 producer và 2 consumer. Dưới tải cao, thỉnh thoảng một consumer lấy ra phần tử rác và count âm. Code consumer như dưới. Sửa thế nào?',
    code: `lock(m)
if (count == 0)
    wait(notEmpty, m)
item = buf[out]; out = (out + 1) % N; count--
signal(notFull)
unlock(m)`,
    options: [
      {
        text: 'Đổi signal(notFull) thành broadcast(notFull)',
        why: 'Đánh thức nhiều thread hơn chỉ làm tình huống "dậy mà điều kiện đã sai" xảy ra nhiều hơn.',
      },
      {
        text: 'Gọi signal sau unlock',
        why: 'Signal trước hay sau unlock đều đúng nếu điều kiện được kiểm tra lại. Đổi vị trí không sửa được lỗi kiểm tra một lần.',
      },
      {
        text: 'Thay if bằng while (count == 0) để kiểm tra lại điều kiện mỗi lần thức dậy',
        correct: true,
        why: 'Từ lúc được signal tới lúc giành lại mutex, consumer khác có thể đã lấy mất phần tử; còn có spurious wakeup. Luôn chờ trong vòng while.',
      },
      {
        text: 'Khai báo count là atomic để tránh race',
        why: 'count đã được bảo vệ bởi mutex. Lỗi là logic: thread thức dậy rồi đi tiếp mà không kiểm tra lại.',
      },
    ],
  },
  {
    id: 'net-transport.single-cv-notify-hang',
    phase: 'net-transport',
    lesson: 'producer-consumer',
    kind: 'debug',
    prompt:
      'Buffer viết bằng synchronized + wait()/notify() (đã chờ trong while). 2 producer, 2 consumer. Thỉnh thoảng thread dump cho thấy cả 4 thread đều WAITING trên cùng object, buffer không rỗng cũng không đầy hẳn tuỳ lúc, hệ thống đứng im. Nguyên nhân?',
    code: `synchronized void put(T x) {
  while (count == N) wait();
  ... ; count++;
  notify();
}
synchronized T take() {
  while (count == 0) wait();
  ... ; count--;
  notify();
}`,
    options: [
      {
        text: 'Deadlock do hai thread khoá hai object theo thứ tự ngược nhau',
        why: 'Chỉ có một object và một khoá. Thread WAITING trong wait() đã nhả khoá, đây không phải deadlock thứ tự khoá.',
      },
      {
        text: 'Nên dùng if thay while để thread không quay lại ngủ',
        why: 'Bỏ while sinh ra lỗi lấy từ buffer rỗng hoặc ghi vào buffer đầy. while là đúng.',
      },
      {
        text: 'Buffer quá nhỏ, tăng N là hết',
        why: 'Tăng N chỉ làm lỗi hiếm hơn. Gốc rễ là lần đánh thức bị tiêu phí, vẫn xảy ra khi tải đủ cao.',
      },
      {
        text: 'Producer và consumer chung một hàng chờ; notify() có thể đánh thức nhầm loại thread, lần đánh thức bị tiêu phí và thread cần dậy ngủ tiếp. Dùng notifyAll() hoặc ReentrantLock với hai Condition',
        correct: true,
        why: 'Ví dụ consumer lấy xong notify() lại đánh thức consumer khác, thấy rỗng nên ngủ tiếp, producer không ai gọi. Hai condition notFull/notEmpty (như ArrayBlockingQueue) hoặc notifyAll tránh được.',
      },
    ],
  },
  {
    id: 'net-transport.bounded-queue-backpressure',
    phase: 'net-transport',
    lesson: 'producer-consumer',
    kind: 'open',
    prompt:
      'Vì sao hàng đợi giữa producer và consumer phải có giới hạn? Chọn kích thước thế nào, và producer phía API nên làm gì khi hàng đợi đầy?',
    answer:
      'Nếu producer nhanh hơn consumer trong thời gian dài, hàng đợi không giới hạn sẽ phình tới khi hết RAM, còn việc nằm chờ thì ngày càng trễ. Có giới hạn thì khi đầy producer bị chặn lại, tự động chậm theo consumer: đó là backpressure. Kích thước là đánh đổi: quá nhỏ thì hai bên liên tục chờ nhau làm giảm throughput, quá lớn thì giấu quá tải và tăng latency, nên hãy đo thời gian một việc nằm trong hàng. Producer của API không nên chờ vô hạn (put), mà dùng offer có timeout rồi trả 503 để client thử lại. Ngoài ra cần cách báo hết việc khi tắt máy (đóng channel, poison pill) để consumer không ngủ mãi.',
    points: [
      'Không giới hạn thì phình tới hết RAM',
      'Đầy thì chặn producer: backpressure',
      'Nhỏ quá giảm throughput, lớn quá tăng latency',
      'API: offer có timeout, trả 503 thay vì treo',
    ],
  },

  /* ================= net-transport: Socket API ================= */
  {
    id: 'net-transport.accept-queue-overflow',
    phase: 'net-transport',
    lesson: 'socket-api',
    kind: 'debug',
    prompt:
      'Service Node.js trên cổng 8080: p99 thỉnh thoảng nhảy bậc đúng 1 s, 3 s, 7 s. Tiến trình dùng 100% một lõi. Các chỉ số như dưới. Kết luận nào đúng?',
    code: `$ ss -lnt 'sport = :8080'
State   Recv-Q  Send-Q  Local Address:Port
LISTEN  512     511     0.0.0.0:8080

$ nstat -az TcpExtListenOverflows
TcpExtListenOverflows   18342   # tăng đều mỗi phút`,
    options: [
      {
        text: 'Có 512 byte request chưa được đọc, cần đọc socket nhanh hơn',
        why: 'Với socket LISTEN, Recv-Q là số kết nối đang chờ trong accept queue, không phải số byte.',
      },
      {
        text: 'Accept queue đầy vì event loop bị chặn nên accept không kịp; kernel bỏ SYN/ACK và client phải gửi lại. Cần gỡ việc nặng khỏi event loop',
        correct: true,
        why: 'Recv-Q chạm Send-Q (backlog) và ListenOverflows tăng là đang mất kết nối. Các bậc 1 s, 3 s, 7 s là lần gửi lại SYN. Tăng backlog chỉ mua thêm thời gian.',
      },
      {
        text: 'Chỉ cần tăng net.core.somaxconn lên 65535',
        why: 'Hàng dài hơn chỉ chứa thêm kết nối chờ lâu hơn. Event loop vẫn chặn, latency vẫn cao, chỉ chậm bị tràn hơn.',
      },
      {
        text: 'Server đang bị SYN flood',
        why: 'SYN flood làm đầy SYN queue với kết nối nửa mở. Ở đây accept queue (kết nối đã bắt tay xong) đầy, kèm CPU 100%: app không accept kịp.',
      },
    ],
  },
  {
    id: 'net-transport.fd-lowest-free',
    phase: 'net-transport',
    lesson: 'socket-api',
    kind: 'predict',
    prompt:
      'Server vừa khởi động (0, 1, 2 là stdin/stdout/stderr), socket LISTEN là fd 3. Diễn biến như dưới. accept() cuối cùng trả về fd nào?',
    code: `accept(3)  -> 4    # client A
accept(3)  -> 5    # client B
close(4)           # A ngắt kết nối
accept(3)  -> ?    # client C`,
    options: [
      {
        text: '6, vì fd luôn tăng dần và không dùng lại',
        why: 'Kernel cấp số trống nhỏ nhất trong bảng fd của tiến trình, nên số đã đóng được dùng lại.',
      },
      {
        text: '4',
        correct: true,
        why: 'Sau close(4), ô 4 trống và là số trống nhỏ nhất. Đó cũng là lý do dùng fd sau khi đã close rất nguy hiểm: nó có thể đã trỏ tới kết nối khác.',
      },
      {
        text: '3, vì client C dùng chung socket LISTEN',
        why: 'Socket LISTEN chỉ nhận kết nối mới. Mỗi kết nối được accept có socket riêng, fd riêng.',
      },
      {
        text: '5, vì C dùng lại socket của client gần nhất',
        why: 'fd 5 vẫn đang mở cho B. Hai kết nối không bao giờ chung một fd.',
      },
    ],
  },
  {
    id: 'net-transport.listen-vs-connected-socket',
    phase: 'net-transport',
    lesson: 'socket-api',
    kind: 'open',
    prompt:
      'Server chỉ bind cổng 8080 một lần mà phục vụ 10.000 client cùng lúc. Giải thích các syscall socket, bind, listen, accept và quan hệ giữa socket LISTEN với các socket kết nối.',
    answer:
      'socket() xin kernel một đối tượng socket và trả về fd, chỉ là chỉ số trong bảng fd của tiến trình. bind() gắn socket với IP:port (đã có chủ thì EADDRINUSE), listen() chuyển nó sang LISTEN và tạo hai hàng đợi: SYN queue cho kết nối nửa mở và accept queue cho kết nối đã bắt tay xong. Kernel tự bắt tay với client, code không tham gia. accept() lấy một kết nối đã xong ra khỏi accept queue và trả về một fd mới cho riêng kết nối đó, chặn nếu hàng rỗng. Vì vậy chỉ có một socket LISTEN, còn 10.000 client là 10.000 socket kết nối với fd riêng, đọc ghi bằng read/write như file.',
    points: [
      'fd là chỉ số trong bảng fd của tiến trình',
      'bind gắn IP:port, listen tạo SYN queue và accept queue',
      'Kernel tự bắt tay, không cần code',
      'accept trả fd mới cho mỗi kết nối',
      'Một socket LISTEN, nhiều socket kết nối',
    ],
  },

  /* ================= net-transport: Port & 5-tuple ================= */
  {
    id: 'net-transport.ephemeral-port-exhaustion',
    phase: 'net-transport',
    lesson: 'socket-port',
    kind: 'debug',
    prompt:
      'Service gọi API thanh toán nội bộ, mỗi request mở một kết nối mới rồi đóng, khoảng 600 kết nối mới mỗi giây. Sau vài phút bắt đầu lỗi như dưới. Nguyên nhân và cách sửa?',
    code: `connect(10.0.0.5:443): EADDRNOTAVAIL (Cannot assign requested address)

$ sysctl net.ipv4.ip_local_port_range
32768   60999
$ ss -tan dst 10.0.0.5:443 | wc -l
28190       # phần lớn TIME_WAIT`,
    options: [
      {
        text: 'Client cạn cổng tạm cho đích 10.0.0.5:443: ~28 000 cổng, mỗi cổng kẹt TIME_WAIT 60 s nên chỉ được khoảng 470 kết nối mới/giây. Dùng connection pool, keep-alive',
        correct: true,
        why: 'Mỗi kết nối tới cùng IP:cổng đích cần một cổng nguồn khác. Dùng lại kết nối là cách chữa gốc; nới port range hay tcp_tw_reuse chỉ là chữa cháy.',
      },
      {
        text: 'Server 10.0.0.5 hết cổng vì đã có 28 000 kết nối vào cổng 443',
        why: 'Server nghe một cổng nhận được vô số kết nối, vì 5-tuple khác nhau ở IP/cổng client. Lỗi xảy ra ở phía client gọi đi.',
      },
      {
        text: 'Hết file descriptor, cần tăng ulimit -n',
        why: 'Hết fd thì lỗi là EMFILE. Kết nối TIME_WAIT đã đóng, không còn giữ fd nào.',
      },
      {
        text: 'Firewall chặn kết nối tới cổng 443',
        why: 'Firewall bỏ gói thì lỗi là ETIMEDOUT. EADDRNOTAVAIL xảy ra trước cả khi gửi gói, lúc kernel không chọn được cổng nguồn.',
      },
    ],
  },
  {
    id: 'net-transport.refused-vs-timeout',
    phase: 'net-transport',
    lesson: 'socket-port',
    kind: 'predict',
    prompt: 'Hai lần kết nối thất bại theo hai kiểu khác nhau. Cách giải thích nào đúng?',
    code: `connect(10.0.0.5:8081)  -> ECONNREFUSED  sau 2 ms
connect(10.0.0.9:5432)  -> ETIMEDOUT     sau 127 s`,
    options: [
      {
        text: 'Cả hai đều do firewall, chỉ khác nhau cấu hình',
        why: 'Firewall thường bỏ gói âm thầm nên client thấy timeout. Trả lời trong 2 ms là máy đích đang sống và chính kernel của nó từ chối.',
      },
      {
        text: '10.0.0.5 đã tắt, còn 10.0.0.9 đang quá tải',
        why: 'Máy tắt thì không ai trả RST, client sẽ thấy timeout chứ không phải refused sau 2 ms.',
      },
      {
        text: '8081 đang bị tiến trình khác giữ nên bị từ chối',
        why: 'Cổng có người giữ ở trạng thái LISTEN thì kết nối thành công. Refused nghĩa là không ai nghe cổng đó.',
      },
      {
        text: '10.0.0.5 còn sống nhưng không ai LISTEN :8081 nên kernel trả RST; còn gói tới 10.0.0.9 không nhận được phản hồi nào (firewall bỏ gói, sai IP hoặc máy chết)',
        correct: true,
        why: 'Kernel tra kết nối đang có, rồi socket LISTEN; không có gì khớp thì trả RST. ETIMEDOUT là client gửi lại SYN nhiều lần mà không ai trả lời.',
      },
    ],
  },
  {
    id: 'net-transport.five-tuple-65535',
    phase: 'net-transport',
    lesson: 'socket-port',
    kind: 'open',
    prompt:
      'Server nghe cổng 80 có bị giới hạn 65 535 kết nối không? Khi một gói TCP tới, kernel chọn socket để giao nó thế nào?',
    answer:
      'Không. Mỗi kết nối TCP được định danh bằng 5-tuple (giao thức, IP nguồn, cổng nguồn, IP đích, cổng đích), nên mọi kết nối tới :80 chỉ cần khác nhau ở IP hoặc cổng của client. Hai client khác máy dùng trùng cổng nguồn 51000 vẫn phân biệt được vì IP khác. Khi gói tới, kernel tra bảng băm các kết nối đã thiết lập theo đủ 5-tuple; không có thì tìm socket LISTEN theo (giao thức, IP đích, cổng đích) để tạo kết nối mới nếu là SYN; không có gì thì trả RST. Giới hạn thật của server là fd, bộ nhớ, CPU; còn giới hạn cổng tạm khoảng 28 000 là chuyện của phía gọi đi tới cùng một đích.',
    points: [
      'Kết nối định danh bằng 5-tuple',
      'Nhiều kết nối chung cổng 80, khác IP/cổng client',
      'Tra established theo 5-tuple, rồi LISTEN, không có thì RST',
      'Giới hạn thật là fd, RAM, CPU',
      'Cạn cổng tạm là vấn đề của phía client gọi đi',
    ],
  },

  /* ================= api: GraphQL ================= */
  {
    id: 'api.graphql-n-plus-one-count',
    phase: 'api',
    lesson: 'graphql',
    kind: 'predict',
    prompt:
      'Resolver Post.author và Post.commentCount mỗi cái tự gọi DB cho một post. Với query dưới đây, server chạy bao nhiêu câu SQL khi không có DataLoader, và khi có DataLoader?',
    code: `query HomeFeed {
  feed(first: 20) {
    id title
    author { name }
    commentCount
  }
}`,
    options: [
      {
        text: '41 câu; có DataLoader còn 3 câu',
        correct: true,
        why: '1 câu cho feed, rồi 20 câu lấy author và 20 câu COUNT: 1 + 2 × 20 = 41. DataLoader gom mọi load() trong một tick thành một batch cho mỗi loader: feed + users + counts = 3.',
      },
      {
        text: '3 câu trong cả hai trường hợp, vì GraphQL gom cả query thành một request',
        why: 'Một HTTP request không có nghĩa một câu SQL. Mỗi resolver chạy riêng cho từng object cha, nên N+1 chuyển vào server.',
      },
      {
        text: '21 câu; có DataLoader còn 2 câu',
        why: 'Quên commentCount cũng là một resolver gọi DB cho mỗi post. Mỗi trường tự truy vấn đều nhân theo N.',
      },
      {
        text: '41 câu; có DataLoader vẫn còn 21 vì nó chỉ khử trùng user lặp lại',
        why: 'Khử trùng key chỉ là phần phụ. Tác dụng chính là gom các key trong cùng một tick vào một lần gọi batch function.',
      },
    ],
  },
  {
    id: 'api.dataloader-global-cache',
    phase: 'api',
    lesson: 'graphql',
    kind: 'debug',
    prompt:
      'Sau khi user đổi tên, các request khác vẫn thấy tên cũ trong nhiều giờ, cho tới khi deploy lại. Thêm nữa, một user thấy được trường mà chỉ admin được xem. Code tạo loader như dưới. Sửa thế nào?',
    code: `// loaders.js
export const userLoader = new DataLoader(batchUsers);

// resolvers.js
Post: { author: (post) => userLoader.load(post.authorId) }`,
    options: [
      {
        text: 'Đặt TTL ngắn cho Redis cache của user',
        why: 'Không có Redis ở đây. Dữ liệu cũ đến từ cache bên trong chính DataLoader.',
      },
      {
        text: 'CDN đang cache response của POST /graphql',
        why: 'CDN mặc định không cache POST. Dấu hiệu "tới khi deploy lại mới hết" chỉ ra một cache trong bộ nhớ tiến trình.',
      },
      {
        text: 'Tạo loader mới cho mỗi request trong context, vì cache của DataLoader là memoization theo instance, không phải cache dùng chung',
        correct: true,
        why: 'Loader toàn cục sống suốt đời tiến trình nên giữ dữ liệu cũ mãi và chia kết quả giữa các user khác quyền. Mỗi request một loader: vẫn gom batch, cache chỉ trong request đó.',
      },
      {
        text: 'Replica DB bị trễ replication',
        why: 'Trễ replication thường vài giây, không kéo dài tới lần deploy sau, và không giải thích chuyện lộ dữ liệu giữa user.',
      },
    ],
  },
  {
    id: 'api.graphql-vs-rest-choice',
    phase: 'api',
    lesson: 'graphql',
    kind: 'open',
    prompt: 'Khi nào bạn chọn GraphQL thay vì REST, và phải trả giá những gì?',
    answer:
      'GraphQL hợp khi có nhiều loại client và màn hình cần dữ liệu từ nhiều tài nguyên: client mô tả đúng các trường cần, nhận về một response đúng hình dạng trong một request, tránh over-fetching và waterfall nhiều đợt của REST. Cái giá thứ nhất là N+1 chuyển vào resolver, phải dùng DataLoader tạo mới mỗi request. Thứ hai, mọi thứ là POST /graphql nên mất cache HTTP/CDN miễn phí, cần persisted query qua GET hoặc cache phía client. Thứ ba, chi phí một request tuỳ câu query nên phải có depth limit, cost limit, trần phân trang hoặc allowlist. Lỗi thường là 200 kèm mảng errors nên monitoring phải đọc body. REST vẫn hợp hơn cho API public, tài nguyên rõ ràng, cần cache mạnh.',
    points: [
      'Một request đúng các trường cần, tránh over/under-fetching',
      'N+1 trong resolver, chữa bằng DataLoader theo request',
      'Khó cache HTTP, cần persisted query',
      'Phải giới hạn độ sâu và chi phí query',
      'REST hợp API public, cache mạnh',
    ],
  },

  /* ================= api: TLS ================= */
  {
    id: 'api.tls-missing-intermediate',
    phase: 'api',
    lesson: 'tls-handshake',
    kind: 'debug',
    prompt:
      'Sau khi thay chứng chỉ mới, trình duyệt vào site bình thường, nhưng các service Node và curl gọi sang đều lỗi như dưới. Sửa thế nào?',
    code: `$ curl https://api.shop.vn/health
curl: (60) SSL certificate problem: unable to get local issuer certificate

# nginx
ssl_certificate     /etc/ssl/shop.vn/cert.pem;     # chỉ có chứng chỉ lá
ssl_certificate_key /etc/ssl/shop.vn/privkey.pem;`,
    options: [
      {
        text: 'Đặt rejectUnauthorized: false (curl -k) ở các client nội bộ',
        why: 'Tắt kiểm tra chứng chỉ là mất toàn bộ khả năng chống MITM. Lỗi nằm ở server cấu hình thiếu, phải sửa ở đó.',
      },
      {
        text: 'Đồng hồ trên máy client bị lệch',
        why: 'Lệch giờ cho lỗi kiểu "certificate is not yet valid" hoặc "expired", không phải thiếu issuer.',
      },
      {
        text: 'Root CA đã hết hạn, phải cài root mới vào mọi client',
        why: 'Trình duyệt vẫn chạy được chứng tỏ chuỗi tới root vẫn hợp lệ khi có đủ mắt xích. Thiếu là CA trung gian.',
      },
      {
        text: 'Server không gửi chứng chỉ CA trung gian; cấu hình ssl_certificate bằng fullchain.pem (lá + trung gian)',
        correct: true,
        why: 'Client phải kiểm chữ ký từ lá lên tới root trong trust store. Trình duyệt hay tự tải hoặc đã cache CA trung gian nên che lỗi, còn curl, Node, Java thì không.',
      },
    ],
  },
  {
    id: 'api.tls-0rtt-replay',
    phase: 'api',
    lesson: 'tls-handshake',
    kind: 'tradeoff',
    prompt:
      'App mobile muốn giảm độ trễ cho người dùng quay lại. Đề xuất bật TLS 1.3 0-RTT (early data) ở edge. API có cả GET /products và POST /orders. Phương án nào hợp lý?',
    options: [
      {
        text: 'Bật 0-RTT cho mọi request để mọi thứ nhanh như nhau',
        why: 'Early data có thể bị kẻ nghe lén phát lại. POST /orders bị replay là tạo đơn hai lần.',
      },
      {
        text: 'Hạ về TLS 1.2 với session ticket để tránh rủi ro',
        why: 'TLS 1.2 tốn 2 RTT cho handshake đầy đủ, chậm hơn. TLS 1.3 resumption đã cho 1 RTT mà vẫn chống replay.',
      },
      {
        text: 'Chỉ nhận early data cho request idempotent như GET /products; với POST /orders thì từ chối early data (trả 425 Too Early) để client gửi lại sau handshake',
        correct: true,
        why: '0-RTT tiết kiệm 1 RTT nhưng không chống replay và không có forward secrecy cho early data. Giới hạn ở request an toàn khi lặp lại là cách dùng đúng.',
      },
      {
        text: 'Không cần lo replay vì dữ liệu 0-RTT đã được mã hoá',
        why: 'Mã hoá ngăn đọc, không ngăn phát lại nguyên văn gói đã mã hoá. Server vẫn giải mã được và xử lý lần hai.',
      },
    ],
  },
  {
    id: 'api.tls13-handshake-mitm',
    phase: 'api',
    lesson: 'tls-handshake',
    kind: 'open',
    prompt:
      'Mô tả TLS 1.3 handshake. Vì sao một kẻ đứng giữa (MITM) làm đủ phép trao đổi khoá ECDHE với client vẫn không giả được server?',
    answer:
      'Sau bắt tay TCP, client gửi ClientHello kèm luôn key share (khoá công khai tạm thời), SNI và ALPN. Server trả ServerHello với key share của mình; hai bên tính ra cùng một bí mật (ECDHE), và phần còn lại gồm Certificate, CertificateVerify, Finished đã được mã hoá. Client gửi Finished và dữ liệu ứng dụng ngay, nên handshake chỉ tốn 1 RTT so với 2 của TLS 1.2. Kẻ MITM có thể làm ECDHE với client, nhưng nó phải đưa ra chứng chỉ cho shop.vn có chuỗi chữ ký lên tới root CA trong trust store, và ký CertificateVerify bằng khoá riêng khớp với chứng chỉ đó. Không có khoá riêng thì không ký được, chứng chỉ tự ký thì client không tin, nên client gửi alert và cắt kết nối. Khoá phiên đến từ ECDHE tạm thời nên còn có forward secrecy.',
    points: [
      'ClientHello gửi key share ngay, handshake 1 RTT',
      'ECDHE tạo bí mật chung, phần sau ServerHello được mã hoá',
      'Chuỗi chứng chỉ kiểm lên tới root CA trong trust store',
      'CertificateVerify chứng minh server giữ khoá riêng',
      'Forward secrecy nhờ khoá tạm thời',
    ],
  },
];
