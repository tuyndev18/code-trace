import type { PracticeItem } from './types';

export const ITEMS_A: PracticeItem[] = [
  /* ================= foundation ================= */
  {
    id: 'foundation.process-vs-thread',
    phase: 'foundation',
    lesson: 'threads-sync',
    kind: 'open',
    prompt: 'Tiến trình và thread khác nhau thế nào? Khi nào dùng cái nào?',
    answer:
      'Trong mô hình process/thread thông thường, mỗi process có không gian địa chỉ riêng; thread trong cùng process chia sẻ heap và nhiều tài nguyên, còn mỗi thread có stack và trạng thái thực thi riêng. Dữ liệu dùng chung cần quy tắc đồng bộ phù hợp như mutex hoặc atomic; một lỗi native fatal không được xử lý trong một thread có thể làm chết cả process. Chi phí tạo và chuyển ngữ cảnh phụ thuộc OS, runtime, page table và cache; không nên khẳng định mọi lần đổi process đều phải xóa toàn bộ TLB. Dùng worker thread cho công việc cần CPU/dữ liệu chung, hoặc process để cô lập lỗi/quyền và quản lý tài nguyên. Mô hình GIL và khả năng song song của Python còn phụ thuộc phiên bản và cấu hình runtime.',
    points: [
      'Trong mô hình thông thường, process có không gian địa chỉ riêng; thread chia sẻ nhiều tài nguyên trong process',
      'Mỗi thread có stack và thanh ghi riêng',
      'Lỗi native fatal của một thread có thể ảnh hưởng cả process; process giúp cô lập lỗi',
      'Dữ liệu chung giữa các thread phải đồng bộ (mutex)',
      'Ví dụ: worker thread cho công việc CPU/dữ liệu chung, process cho ranh giới lỗi/quyền',
    ],
  },
  {
    id: 'foundation.lost-update-counter',
    phase: 'foundation',
    lesson: 'threads-sync',
    kind: 'open',
    prompt: 'Vì sao counter++ trên hai thread có thể mất cập nhật? Sửa thế nào?',
    answer:
      'Ở mức khái niệm, tăng counter là đọc–sửa–ghi; nếu hai tác vụ cùng đọc 5 rồi cùng ghi 6 thì có thể mất một lượt tăng. Đây không phải khẳng định compiler luôn sinh đúng ba lệnh hay luôn đọc trực tiếp RAM. Hành vi data race phụ thuộc ngôn ngữ/runtime; chẳng hạn data race trên biến thường trong C/C++ có thể là undefined behavior nên không được dự đoán một kết quả chắc chắn bằng mô hình xen kẽ đơn giản. Dùng mutex với cùng protocol ở mọi truy cập liên quan hoặc atomic fetch-add phù hợp memory model. Volatile không mặc định biến một phép tăng thành atomic; cần đọc đúng hợp đồng của ngôn ngữ.',
    points: [
      'Đọc–sửa–ghi là mô hình khái niệm; không khẳng định số lệnh máy hoặc nguồn đọc RAM',
      'Hai tác vụ có thể đọc cùng giá trị cũ; data race phải xét theo memory model ngôn ngữ',
      'Sửa bằng mutex bao quanh đoạn đọc, sửa, ghi',
      'Hoặc dùng phép atomic (fetch_add, LOCK XADD)',
      'Mọi truy cập liên quan phải theo protocol đồng bộ; volatile không tự bảo đảm atomic increment',
    ],
  },
  {
    id: 'foundation.write-vs-fsync',
    phase: 'foundation',
    lesson: 'file-system',
    kind: 'open',
    prompt: 'write() trả về thành công thì dữ liệu đã nằm trên đĩa chưa?',
    answer:
      'Với file thường dùng buffered I/O trên POSIX, write thành công cho biết số byte đã được OS nhận, chưa tự chứng minh dữ liệu bền trước mất điện; vẫn phải xử lý partial write. Process chết không giống máy mất điện, vì page cache thuộc kernel, nhưng không được khẳng định mọi lỗi lưu trữ đều không thể làm mất dữ liệu. Để yêu cầu độ bền theo hợp đồng filesystem/thiết bị, dùng fsync/fdatasync hoặc chế độ đồng bộ phù hợp và kiểm tra lỗi trả về. Nếu tạo/rename file, độ bền tên trong directory cũng cần được xét. Thời gian flush và fsync phụ thuộc cấu hình, filesystem và thiết bị, không có một mốc cố định cho mọi hệ. Database có thể dùng group commit để chia chi phí đồng bộ giữa nhiều transaction.',
    points: [
      'Buffered write và số byte được nhận chưa chứng minh độ bền sau mất điện; cần xử lý partial write',
      'Thời điểm flush phụ thuộc cấu hình và thiết bị, không có thời gian cố định cho mọi hệ',
      'Process crash và mất điện là các failure mode khác nhau; không hứa dữ liệu bền từ write đơn lẻ',
      'Yêu cầu sync phù hợp, kiểm tra lỗi và xét directory metadata khi tạo/rename file',
      'fsync chậm, database dùng group commit để gom',
    ],
  },
  {
    id: 'foundation.minus-one-and-float',
    phase: 'foundation',
    lesson: 'twos-complement',
    kind: 'open',
    prompt: 'Số -1 được lưu trong 8 bit thế nào? Vì sao 0.1 + 0.2 không bằng 0.3?',
    answer:
      'Máy dùng bù hai: lấy 1 = 00000001, đảo bit thành 11111110 rồi cộng 1, được 11111111 (0xFF). Nhờ vậy phép cộng dùng chung một mạch cho số âm và dương: 11111111 + 00000001 = 1 00000000, bit tràn bị bỏ, còn lại 0. Dải của số 8 bit có dấu là -128 đến 127, và trong mô hình wrap bù hai 8 bit, 127 + 1 thành -128; quy tắc overflow thực tế phải xét theo ngôn ngữ. Còn 0.1 trong nhị phân là phân số lặp vô hạn (0.000110011...), giống 1/3 trong thập phân, nên double IEEE 754 chỉ lưu được giá trị gần đúng với 52 bit phần định trị; cộng hai giá trị đã làm tròn cho ra 0.30000000000000004. Vì thế so sánh số thực phải dùng sai số (abs(a - b) < epsilon), còn tiền phải lưu bằng số nguyên theo đơn vị nhỏ nhất hoặc kiểu DECIMAL.',
    points: [
      '-1 trong 8 bit là 11111111 (0xFF)',
      'Bù hai: đảo bit rồi cộng 1, dùng chung mạch cộng',
      '0.1 là phân số nhị phân lặp vô hạn nên bị làm tròn',
      'Kết quả là 0.30000000000000004; so sánh bằng epsilon',
      'Tiền lưu bằng số nguyên đơn vị nhỏ nhất hoặc DECIMAL',
    ],
  },
  {
    id: 'foundation.virtual-memory-same-address',
    phase: 'foundation',
    lesson: 'virtual-memory',
    kind: 'open',
    prompt: 'Bộ nhớ ảo là gì? Hai tiến trình cùng dùng địa chỉ 0x1000 có đụng nhau không?',
    answer:
      'Bộ nhớ ảo cho mỗi tiến trình một không gian địa chỉ riêng: mọi con trỏ trong code là địa chỉ ảo, được MMU dịch sang địa chỉ vật lý theo từng trang (thường 4 KB) qua page table của tiến trình, với TLB cache các bản dịch gần đây. Hai tiến trình cùng dùng 0x1000 không đụng nhau, vì mỗi tiến trình có page table riêng nên 0x1000 của A trỏ tới một khung vật lý khác 0x1000 của B. Chỉ khi kernel cố ý chia sẻ thì mới chung khung vật lý, ví dụ thư viện dùng chung hoặc trang copy-on-write ngay sau fork. Truy cập một trang chưa có trong RAM gây page fault: kernel cấp trang hoặc đọc từ đĩa/swap rồi chạy tiếp, còn địa chỉ không hợp lệ thì nhận SIGSEGV. Nhờ cơ chế này mà có cô lập tiến trình, cấp phát lười (malloc lớn chưa tốn RAM cho tới khi chạm vào) và swap.',
    points: [
      'Mỗi tiến trình có không gian địa chỉ ảo và page table riêng',
      'MMU dịch theo trang 4 KB, TLB cache bản dịch',
      'Cùng địa chỉ ảo ở hai tiến trình trỏ tới khung vật lý khác nhau',
      'Page fault: kernel nạp trang, địa chỉ sai thì SIGSEGV',
      'Chia sẻ có chủ đích: thư viện dùng chung, copy-on-write sau fork',
    ],
  },
  {
    id: 'foundation.race-counter-result',
    phase: 'foundation',
    lesson: 'threads-sync',
    kind: 'predict',
    prompt:
      'Hai thread cùng chạy hàm worker dưới đây trên máy nhiều lõi, không có mutex. main join cả hai rồi in counter. Kết quả in ra là gì?',
    code: `int counter = 0;

void *worker(void *arg) {
    for (int i = 0; i < 1000000; i++)
        counter++;
    return NULL;
}
// main: tạo 2 thread chạy worker, join cả hai, in counter`,
    options: [
      {
        text: 'Luôn đúng 2000000, vì counter++ chỉ là một dòng code',
        why: 'Một dòng C thành ba lệnh máy LOAD, ADD, STORE; thread khác có thể chen vào giữa nên lần tăng bị ghi đè.',
      },
      {
        text: 'Một số không vượt 2000000, mỗi lần chạy một khác',
        correct: true,
        why: 'Mỗi lần hai thread LOAD cùng giá trị thì một lần tăng bị mất; số lần mất phụ thuộc lịch chạy nên mỗi lần chạy ra số khác.',
      },
      {
        text: 'Có thể lớn hơn 2000000 vì hai thread cùng cộng vào một lúc',
        why: 'Mỗi STORE ghi giá trị đã LOAD cộng 1, nên race chỉ làm mất lần tăng chứ không tạo thêm; tổng không thể vượt 2000000.',
      },
      {
        text: 'Chương trình crash với lỗi data race',
        why: 'C không tự phát hiện data race lúc chạy; chương trình chạy bình thường và in ra số sai một cách im lặng (phải dùng ThreadSanitizer mới bắt được).',
      },
    ],
  },
  {
    id: 'foundation.deadlock-lock-order',
    phase: 'foundation',
    lesson: 'threads-sync',
    kind: 'debug',
    prompt:
      'Thỉnh thoảng chương trình chuyển tiền đứng im mãi, CPU 0%, không có lỗi nào được in ra. Nguyên nhân và cách sửa đúng?',
    code: `void *t1(void *_) {          // A -> B
    lock(&lock_A); lock(&lock_B);
    move(&A, &B, 100);
    unlock(&lock_B); unlock(&lock_A);
}
void *t2(void *_) {          // B -> A
    lock(&lock_B); lock(&lock_A);
    move(&B, &A, 50);
    unlock(&lock_A); unlock(&lock_B);
}`,
    options: [
      {
        text: 'Thêm usleep ngắn giữa hai lần lock để thread kia kịp làm xong',
        why: 'Chỉ đổi thời điểm nên giảm xác suất chứ không loại bỏ được vòng chờ; lỗi vẫn xảy ra, chỉ hiếm hơn và khó tái hiện hơn.',
      },
      {
        text: 'Có một nhánh quên unlock nên khóa bị giữ mãi; thêm unlock ở cuối mỗi hàm là hết',
        why: 'Cả hai hàm đều unlock đủ hai khóa; vấn đề nằm ở thứ tự lấy khóa, không phải ở việc nhả khóa.',
      },
      {
        text: 'Bộ lập lịch bỏ đói t2; tăng priority cho t2 là hết',
        why: 'Bỏ đói thì thread kia vẫn chạy và CPU không về 0%; CPU 0% nghĩa là cả hai thread đều đang ngủ chờ khóa.',
      },
      {
        text: 'Vòng chờ giữa hai khóa; luôn lấy khóa theo cùng thứ tự (ví dụ id nhỏ trước)',
        correct: true,
        why: 't1 giữ A chờ B, t2 giữ B chờ A: vòng chờ, một trong bốn điều kiện của deadlock. Khóa theo thứ tự cố định phá vòng chờ nên deadlock không thể xảy ra.',
      },
    ],
  },
  {
    id: 'foundation.fsync-group-commit',
    phase: 'foundation',
    lesson: 'file-system',
    kind: 'tradeoff',
    prompt:
      'Service ghi mỗi đơn hàng vào file log và chỉ được trả 200 khi đơn không thể mất kể cả lúc mất điện. Tải 5.000 đơn/giây, mỗi lần fsync trên ổ này mất khoảng 2 ms. Chọn cách nào?',
    options: [
      {
        text: 'write() xong trả 200 ngay, để kernel tự flush xuống đĩa',
        why: 'Dữ liệu còn nằm trong page cache tới vài chục giây; mất điện lúc đó là mất các đơn đã báo thành công.',
      },
      {
        text: 'Mỗi đơn write() rồi fsync() riêng, chờ fsync xong mới trả 200 cho đơn đó',
        why: 'Đúng về độ bền nhưng fsync nối tiếp 2 ms mỗi lần chỉ được khoảng 500 đơn/giây, không đạt 5.000.',
      },
      {
        text: 'Gom đơn thành lô vài ms, một fsync() cho cả lô rồi mới trả 200',
        correct: true,
        why: 'Group commit: một fsync 2 ms phủ được hàng chục đơn, vừa bền vừa đạt thông lượng, đổi lại mỗi đơn chờ thêm vài ms.',
      },
      {
        text: 'Mở file với O_APPEND để mỗi lần write là nguyên tử',
        why: 'O_APPEND chỉ đảm bảo dữ liệu được nối vào cuối file khi nhiều tiến trình cùng ghi; nó không làm dữ liệu xuống đĩa.',
      },
    ],
  },
  {
    id: 'foundation.fork-same-address',
    phase: 'foundation',
    lesson: 'virtual-memory',
    kind: 'predict',
    prompt:
      'Hai dòng printf in ra cùng một địa chỉ &x. Tiến trình cha in x bằng bao nhiêu?',
    code: `int x = 1;
pid_t pid = fork();
if (pid == 0) {                 // tiến trình con
    x = 42;
    printf("child  &x=%p x=%d\\n", &x, x);
    exit(0);
}
waitpid(pid, NULL, 0);
printf("parent &x=%p x=%d\\n", &x, x);`,
    options: [
      {
        text: 'x=1: con ghi vào bản sao riêng của trang',
        correct: true,
        why: 'Sau fork hai tiến trình có page table riêng, cùng địa chỉ ảo; lần ghi đầu tiên của con kích hoạt copy-on-write tạo khung vật lý mới, nên cha vẫn thấy 1.',
      },
      {
        text: 'x=42, vì cùng địa chỉ nghĩa là cùng một ô nhớ',
        why: 'Đó là địa chỉ ảo; mỗi tiến trình dịch nó qua page table của mình nên có thể trỏ tới khung vật lý khác nhau.',
      },
      {
        text: 'Không đoán được, tuỳ tiến trình nào chạy trước',
        why: 'Hai tiến trình không chung bộ nhớ nên không có race trên x; hơn nữa cha đã waitpid chờ con xong.',
      },
      {
        text: 'Đề bài sai: sau fork, &x ở cha và con chắc chắn phải khác nhau',
        why: 'fork sao chép nguyên không gian địa chỉ ảo, nên &x ở cha và con giống hệt nhau.',
      },
    ],
  },

  /* ================= net-basics ================= */
  {
    id: 'net-basics.mac-vs-ip',
    phase: 'net-basics',
    lesson: 'lan-mac-ip',
    kind: 'open',
    prompt: 'MAC và IP khác nhau thế nào? Khi gói tin đi qua router cái nào thay đổi?',
    answer:
      'MAC là địa chỉ 48 bit gắn với card mạng, chỉ có ý nghĩa trong một LAN (một chặng); switch dùng nó để chuyển frame. IP là địa chỉ logic theo mạng (ví dụ 192.168.1.10/24), dùng để định tuyến từ đầu này tới đầu kia qua nhiều mạng. Khi qua router, router bóc frame Ethernet, tra bảng định tuyến theo IP đích, rồi đóng frame mới: MAC nguồn thành MAC cổng ra của router, MAC đích thành MAC của chặng kế tiếp (tìm bằng ARP). IP nguồn và IP đích giữ nguyên, chỉ TTL giảm 1 và checksum được tính lại, trừ khi router làm NAT thì IP và port nguồn bị viết lại. Vì vậy khi máy bạn gửi tới một server ngoài Internet, IP đích là của server nhưng MAC đích là của default gateway.',
    points: [
      'MAC 48 bit, chỉ có nghĩa trong một LAN (một chặng)',
      'IP dùng để định tuyến end-to-end qua nhiều mạng',
      'Qua mỗi router: MAC nguồn và MAC đích đổi',
      'IP giữ nguyên, TTL giảm 1 (trừ khi có NAT)',
      'Gửi ra ngoài: MAC đích là của gateway, tìm bằng ARP',
    ],
  },
  {
    id: 'net-basics.subnet-26',
    phase: 'net-basics',
    lesson: 'subnet',
    kind: 'open',
    prompt: '192.168.1.10/26 và 192.168.1.70/26 có cùng mạng không?',
    answer:
      'Không cùng mạng. /26 nghĩa là 26 bit đầu là phần mạng, mask 255.255.255.192, mỗi subnet có 64 địa chỉ: 0 đến 63, 64 đến 127, 128 đến 191, 192 đến 255. Lấy byte cuối AND với 192: 10 AND 192 = 0, còn 70 AND 192 = 64, nên .10 thuộc 192.168.1.0/26 (broadcast .63) và .70 thuộc 192.168.1.64/26 (broadcast .127). Hệ quả thực tế: máy .10 muốn gửi cho .70 sẽ không ARP trực tiếp mà gửi qua default gateway, nên nếu gateway không định tuyến giữa hai subnet thì hai máy không nói chuyện được dù cắm chung một switch.',
    points: [
      '/26: mask 255.255.255.192, mỗi khối 64 địa chỉ',
      'AND với mask: 10 ra 0, 70 ra 64',
      '.10 thuộc 192.168.1.0/26, .70 thuộc 192.168.1.64/26',
      'Khác mạng nên phải đi qua gateway, không ARP trực tiếp',
    ],
  },
  {
    id: 'net-basics.nat-inbound',
    phase: 'net-basics',
    lesson: 'nat',
    kind: 'open',
    prompt: 'Vì sao máy sau NAT không nhận được kết nối từ ngoài vào?',
    answer:
      'Router NAT có một IP public, còn các máy trong LAN dùng IP private (192.168.x.x, 10.x.x.x) vốn không được định tuyến trên Internet. Khi máy trong gửi ra, router viết lại IP:port nguồn thành IP public:port mới và ghi một dòng vào bảng ánh xạ; gói trả lời khớp dòng đó nên được dịch ngược về đúng máy. Kết nối mới từ ngoài vào tới IP public:port không khớp dòng nào, router không biết giao cho máy nào nên bỏ gói. Muốn nhận kết nối vào phải cấu hình port forwarding (ví dụ cổng 443 public tới 192.168.1.10:443), dùng UPnP, hoặc hole punching và relay (STUN, TURN) như WebRTC. Dòng ánh xạ còn có timeout, nên kết nối im lặng lâu có thể bị NAT xoá, đó là lý do cần keepalive.',
    points: [
      'IP private không được định tuyến trên Internet',
      'NAT viết lại IP:port nguồn và lưu bảng ánh xạ',
      'Gói mới từ ngoài không khớp dòng nào nên bị bỏ',
      'Cần port forwarding, UPnP hoặc hole punching/relay',
      'Dòng ánh xạ có timeout, kết nối im lâu cần keepalive',
    ],
  },
  {
    id: 'net-basics.dns-resolution-order',
    phase: 'net-basics',
    lesson: 'dns',
    kind: 'open',
    prompt: 'Gõ một tên miền vào trình duyệt, DNS hỏi những ai theo thứ tự nào?',
    answer:
      'Trình duyệt xem cache của chính nó trước, rồi gọi stub resolver của hệ điều hành, nơi kiểm tra cache của OS và file hosts. Nếu chưa có, stub resolver gửi truy vấn (thường UDP cổng 53) tới recursive resolver được cấu hình qua DHCP, ví dụ resolver của nhà mạng hoặc 8.8.8.8. Recursive resolver nếu cũng chưa có cache thì hỏi lần lượt: root server trả về các name server của TLD (.com, .vn), TLD server trả về name server authoritative của tên miền, và authoritative server trả về bản ghi A/AAAA. Kết quả được cache ở mỗi tầng theo TTL của bản ghi, nên các lần sau gần như không phải đi hết đường; cũng vì vậy mà đổi IP khi TTL dài thì người dùng còn thấy IP cũ một thời gian.',
    points: [
      'Cache trình duyệt, cache OS và file hosts trước',
      'Stub resolver hỏi recursive resolver (UDP 53)',
      'Recursive hỏi root, rồi TLD, rồi authoritative',
      'Mỗi tầng cache theo TTL; TTL dài làm đổi IP chậm có hiệu lực',
    ],
  },
  {
    id: 'net-basics.arp-for-gateway',
    phase: 'net-basics',
    lesson: 'subnet',
    kind: 'predict',
    prompt:
      'Máy A vừa khởi động, bảng ARP trống, rồi chạy ping 192.168.2.20. Gói ARP request đầu tiên A phát ra hỏi MAC của địa chỉ nào?',
    code: `# Máy A
IP       192.168.1.10/24
Gateway  192.168.1.1

$ ping 192.168.2.20`,
    options: [
      {
        text: '192.168.2.20, vì đó là máy cần ping',
        why: '192.168.2.20 nằm ngoài mạng 192.168.1.0/24; ARP là broadcast trong LAN, không đi qua router nên không ai trả lời.',
      },
      {
        text: '192.168.1.1, vì đích khác mạng nên A gửi frame tới gateway',
        correct: true,
        why: 'A AND IP đích với mask, thấy khác mạng nên dùng gateway; IP đích vẫn là 192.168.2.20 nhưng MAC đích là MAC của 192.168.1.1.',
      },
      {
        text: 'Không cần ARP: A gửi frame tới MAC ff:ff:ff:ff:ff:ff và router tự nhận',
        why: 'Broadcast chỉ dùng cho chính ARP request; gói ICMP thật phải gửi tới MAC cụ thể của gateway nên vẫn phải ARP trước.',
      },
      {
        text: 'A hỏi DNS server để lấy MAC của 192.168.2.20',
        why: 'DNS ánh xạ tên sang IP, không ánh xạ IP sang MAC; hơn nữa ping theo IP thì không cần DNS.',
      },
    ],
  },
  {
    id: 'net-basics.dns-ttl-migration',
    phase: 'net-basics',
    lesson: 'dns',
    kind: 'debug',
    prompt:
      'Lúc 10:00 bạn đổi bản ghi A của api.shop.vn từ 1.2.3.4 sang 5.6.7.8 (TTL đang đặt 86400). Hai tiếng sau nhiều người dùng vẫn vào server cũ. Nguyên nhân?',
    code: `$ dig api.shop.vn @8.8.8.8
;; ANSWER SECTION:
api.shop.vn.   79180   IN   A   1.2.3.4`,
    options: [
      {
        text: 'Resolver còn giữ bản cache cũ tới hết TTL, khoảng 22 giờ nữa',
        correct: true,
        why: 'TTL 79180 nhỏ hơn 86400 và đang đếm ngược nên đây là bản cache; resolver chỉ hỏi lại authoritative khi hết TTL. Lần sau hạ TTL xuống vài phút từ trước khi đổi IP.',
      },
      {
        text: 'Authoritative server chưa nạp zone mới, cần reload hoặc restart nó',
        why: 'Nếu là trả lời từ authoritative thì TTL sẽ là đúng 86400; TTL đang đếm ngược cho thấy 8.8.8.8 trả từ cache.',
      },
      {
        text: 'Root server chưa cập nhật, phải đợi root đồng bộ tên miền',
        why: 'Root chỉ biết name server của các TLD, không bao giờ lưu bản ghi A của tên miền bạn.',
      },
      {
        text: 'Trình duyệt người dùng cache IP vĩnh viễn, phải bảo họ xoá cache',
        why: 'Chính dig tới 8.8.8.8 cũng trả IP cũ nên vấn đề ở resolver; trình duyệt chỉ cache DNS trong thời gian ngắn.',
      },
    ],
  },
  {
    id: 'net-basics.nat-table-lookup',
    phase: 'net-basics',
    lesson: 'nat',
    kind: 'predict',
    prompt:
      'Máy .11 vừa mở kết nối tới 198.51.100.7:443. Router nhận hai gói từ Internet: gói 1 từ 198.51.100.7:443 tới 203.0.113.5:40002, gói 2 từ 198.51.100.9:5555 tới 203.0.113.5:8080. Router làm gì?',
    code: `Bảng NAT (IP public 203.0.113.5), không có port forwarding
trong                   ngoài
192.168.1.10:51000  <-> 203.0.113.5:40001
192.168.1.11:51000  <-> 203.0.113.5:40002`,
    options: [
      {
        text: 'Cả hai gói đều tới 192.168.1.10 vì đó là dòng đầu bảng',
        why: 'NAT tra theo IP:port ngoài của gói tới; 40002 khớp dòng của .11, còn 8080 không khớp dòng nào.',
      },
      {
        text: 'Gói 1 tới 192.168.1.11:51000; gói 2 được giao cho máy nào trong LAN đang mở cổng 8080',
        why: 'Router không biết máy nào trong LAN mở cổng 8080; chỉ khi cấu hình port forwarding nó mới có chỗ để giao.',
      },
      {
        text: 'Gói 1 bị bỏ vì hai máy trong LAN dùng trùng cổng nguồn 51000',
        why: 'Trùng cổng bên trong không sao, vì router đã gán cho mỗi máy một cổng ngoài khác nhau (40001, 40002) để phân biệt.',
      },
      {
        text: 'Gói 1 được dịch về 192.168.1.11:51000; gói 2 không khớp dòng nào nên bị bỏ',
        correct: true,
        why: 'Gói trả lời khớp dòng ánh xạ do .11 tạo ra; kết nối mới từ ngoài vào không có dòng nào nên router không biết giao cho ai.',
      },
    ],
  },
  {
    id: 'net-basics.server-ip-dhcp',
    phase: 'net-basics',
    lesson: 'dhcp',
    kind: 'tradeoff',
    prompt:
      'Văn phòng có một máy chạy Postgres, các app trỏ tới nó bằng IP. Router cấp IP bằng DHCP, dải 192.168.1.100 đến .200, lease 24 giờ. Đặt IP cho máy DB thế nào?',
    options: [
      {
        text: 'Cứ để DHCP cấp động: máy DB luôn bật nên lease được gia hạn và IP không đổi',
        why: 'Máy tắt lâu, đổi card mạng hoặc router reset bảng lease là có thể nhận IP khác, và mọi app trỏ sai địa chỉ.',
      },
      {
        text: 'Đặt IP tĩnh 192.168.1.150 trên chính máy DB',
        why: 'IP này nằm trong dải DHCP nên router có thể cấp nó cho máy khác, gây trùng IP và kết nối chập chờn.',
      },
      {
        text: 'DHCP reservation theo MAC, hoặc IP tĩnh ngoài dải .100 đến .200',
        correct: true,
        why: 'Cả hai cách đều cho IP cố định mà không đụng dải cấp động; reservation còn giữ quản lý tập trung ở router.',
      },
      {
        text: 'Cho các app kết nối tới 127.0.0.1 để khỏi phụ thuộc IP',
        why: '127.0.0.1 là loopback, luôn chỉ chính máy đang chạy app, nên app trên máy khác không tới được DB.',
      },
    ],
  },

  /* ================= web-basics ================= */
  {
    id: 'web-basics.tcp-vs-udp',
    phase: 'web-basics',
    lesson: 'tcp-udp',
    kind: 'open',
    prompt: 'TCP và UDP khác nhau thế nào? Kể một ứng dụng hợp với mỗi loại.',
    answer:
      'TCP có kết nối (bắt tay ba bước), đảm bảo dữ liệu tới đủ, đúng thứ tự, không trùng, có flow control và congestion control; nhưng nó là dòng byte không có ranh giới message, và một gói mất làm các byte phía sau phải chờ (head-of-line blocking). UDP gửi từng datagram độc lập, không kết nối, không gửi lại, không sắp thứ tự, header chỉ 8 byte so với tối thiểu 20 byte của TCP. TCP hợp với HTTP API, database, tải file, nơi mất một byte là sai. UDP hợp với DNS (một hỏi một đáp, mất thì hỏi lại), game và gọi video, nơi gói tới trễ còn tệ hơn mất; QUIC của HTTP/3 cũng chạy trên UDP và tự làm phần tin cậy ở tầng trên.',
    points: [
      'TCP: có kết nối, đủ, đúng thứ tự, gửi lại khi mất',
      'UDP: datagram độc lập, không gửi lại, header 8 byte',
      'TCP là dòng byte; UDP giữ ranh giới từng datagram',
      'TCP cho HTTP, DB, file; UDP cho DNS, game, video call',
    ],
  },
  {
    id: 'web-basics.tcp-reliability',
    phase: 'web-basics',
    lesson: 'tcp-handshake',
    kind: 'open',
    prompt: 'TCP đảm bảo thứ tự và không mất dữ liệu bằng cách nào?',
    answer:
      'Mỗi byte có một sequence number, bắt đầu từ số ngẫu nhiên (ISN) được trao đổi trong SYN và SYN-ACK. Bên nhận gửi ACK tích lũy là số thứ tự của byte kế tiếp nó đang mong; đoạn tới lộn thứ tự được giữ trong buffer và chỉ giao cho ứng dụng khi lỗ trống được lấp, đoạn trùng bị bỏ dựa vào seq. Bên gửi giữ lại dữ liệu chưa được ACK; hết thời gian chờ (RTO, tính từ RTT đo được) hoặc nhận 3 ACK trùng (fast retransmit) thì gửi lại. Checksum phát hiện đoạn bị hỏng, đoạn hỏng bị bỏ và sẽ được gửi lại. Cửa sổ nhận (receive window) báo còn bao nhiêu chỗ để bên gửi không làm tràn buffer bên nhận.',
    points: [
      'Mỗi byte có sequence number, ISN trao đổi khi bắt tay',
      'ACK tích lũy báo byte kế tiếp đang mong',
      'Gửi lại khi hết RTO hoặc nhận 3 ACK trùng',
      'Bên nhận sắp lại thứ tự, bỏ đoạn trùng trước khi giao app',
      'Checksum phát hiện hỏng; receive window chống tràn buffer',
    ],
  },
  {
    id: 'web-basics.http-request-status',
    phase: 'web-basics',
    lesson: 'http-basics',
    kind: 'open',
    prompt: 'Một HTTP request gồm những phần nào? Mã 200, 301, 404, 500 nghĩa là gì?',
    answer:
      'Request gồm dòng đầu (method, path, phiên bản, ví dụ "GET /orders?page=2 HTTP/1.1"), các header dạng "Tên: giá trị" (Host bắt buộc ở HTTP/1.1, Content-Type, Authorization, Cookie), một dòng trống, rồi body tuỳ chọn như JSON khi POST, độ dài do Content-Length hoặc chunked quy định. 200 OK là thành công và body chứa kết quả. 301 Moved Permanently báo tài nguyên đã chuyển hẳn sang URL trong header Location; trình duyệt và search engine ghi nhớ chuyển hướng này. 404 Not Found là không có tài nguyên ở đường dẫn đó, thuộc nhóm 4xx lỗi phía client. 500 Internal Server Error là server gặp lỗi khi xử lý (ví dụ exception chưa bắt), thuộc nhóm 5xx, client không làm gì sai và có thể thử lại sau.',
    points: [
      'Dòng đầu: method, path, phiên bản HTTP',
      'Header, một dòng trống, rồi body (Content-Length hoặc chunked)',
      '200 thành công; 301 chuyển hẳn, kèm header Location',
      '404 không có tài nguyên, nhóm 4xx là lỗi client',
      '500 lỗi phía server, nhóm 5xx',
    ],
  },
  {
    id: 'web-basics.joins-where-having',
    phase: 'web-basics',
    lesson: 'sql-joins',
    kind: 'open',
    prompt: 'INNER JOIN và LEFT JOIN khác nhau thế nào? WHERE và HAVING khác nhau ra sao?',
    answer:
      'INNER JOIN chỉ giữ các cặp hàng khớp điều kiện ở cả hai bảng; LEFT JOIN giữ mọi hàng của bảng trái, hàng không khớp thì các cột của bảng phải là NULL. Ví dụ users LEFT JOIN orders liệt kê cả user chưa mua gì, còn INNER JOIN thì bỏ họ. Bẫy hay gặp: đặt điều kiện trên bảng phải vào WHERE (WHERE o.status = \'paid\') sẽ loại các hàng NULL và biến LEFT JOIN thành INNER JOIN, nên điều kiện đó phải nằm trong ON. WHERE lọc từng hàng trước khi GROUP BY và không dùng được hàm gộp; HAVING lọc từng nhóm sau khi gộp nên dùng được COUNT, SUM, ví dụ HAVING COUNT(*) >= 5. Điều kiện nào lọc được trên hàng thì nên để ở WHERE để bớt dữ liệu phải gộp.',
    points: [
      'INNER chỉ giữ hàng khớp ở cả hai bảng',
      'LEFT giữ mọi hàng bảng trái, thiếu thì cột bên phải NULL',
      'Lọc bảng phải trong WHERE biến LEFT thành INNER',
      'WHERE lọc hàng trước GROUP BY, HAVING lọc nhóm sau',
      'HAVING dùng được hàm gộp như COUNT, SUM',
    ],
  },
  {
    id: 'web-basics.left-join-where-trap',
    phase: 'web-basics',
    lesson: 'sql-joins',
    kind: 'debug',
    prompt:
      'Muốn liệt kê MỌI user kèm số đơn đã thanh toán (user chưa có đơn paid thì hiện 0). Kết quả lại thiếu những user chưa có đơn paid. Sửa thế nào?',
    code: `SELECT u.name, COUNT(o.id) AS paid_orders
FROM users u
LEFT JOIN orders o ON o.user_id = u.id
WHERE o.status = 'paid'
GROUP BY u.name;`,
    options: [
      {
        text: 'Đổi COUNT(o.id) thành COUNT(*)',
        why: 'Hàng đã bị WHERE loại từ trước khi gộp, nên đổi hàm đếm không đưa user nào quay lại.',
      },
      {
        text: 'Chuyển o.status = \'paid\' từ WHERE vào mệnh đề ON',
        correct: true,
        why: 'Trong ON, điều kiện chỉ quyết định đơn nào được ghép; user không có đơn paid vẫn còn một hàng với o.id NULL và COUNT(o.id) ra 0.',
      },
      {
        text: 'Đổi LEFT JOIN thành RIGHT JOIN',
        why: 'RIGHT JOIN giữ mọi hàng của orders chứ không phải users, nên user chưa có đơn vẫn mất.',
      },
      {
        text: 'Chuyển điều kiện sang HAVING o.status = \'paid\'',
        why: 'HAVING lọc nhóm sau khi gộp; o.status không nằm trong GROUP BY nên câu lệnh lỗi, và nếu chạy được thì vẫn loại nhóm của user không có đơn.',
      },
    ],
  },
  {
    id: 'web-basics.tcp-hol-blocking',
    phase: 'web-basics',
    lesson: 'tcp-handshake',
    kind: 'predict',
    prompt:
      'Qua một kết nối TCP, bên gửi gửi 5 đoạn dữ liệu 1 đến 5. Đoạn 3 bị mất trên đường, đoạn 4 và 5 đã tới máy nhận. Ứng dụng bên nhận gọi read() liên tục. Nó thấy gì?',
    options: [
      {
        text: 'Đọc được 1, 2, 4, 5 ngay; đoạn 3 tới sau khi được gửi lại',
        why: 'TCP giao dữ liệu cho ứng dụng đúng thứ tự byte; 4 và 5 không được giao trước khi có 3.',
      },
      {
        text: 'read() trả lỗi ECONNRESET vì kết nối bị mất gói',
        why: 'Mất gói là chuyện bình thường, TCP tự gửi lại; RST chỉ xảy ra khi bên kia huỷ kết nối.',
      },
      {
        text: 'Đọc được 1, 2; kernel vứt 4 và 5, bên gửi phải gửi lại cả 3, 4, 5',
        why: 'Kernel giữ các đoạn tới lộn thứ tự trong buffer (và báo bằng SACK), nên thường chỉ cần gửi lại đoạn 3.',
      },
      {
        text: 'Đọc 1, 2 rồi chờ; đoạn 3 tới lại thì nhận liền 3, 4, 5',
        correct: true,
        why: 'Đây là head-of-line blocking: 4 và 5 nằm sẵn trong buffer nhưng phải đợi lỗ trống ở 3 được lấp mới được giao.',
      },
    ],
  },
  {
    id: 'web-basics.game-position-udp',
    phase: 'web-basics',
    lesson: 'tcp-udp',
    kind: 'tradeoff',
    prompt:
      'Game bắn súng online gửi vị trí người chơi lên server 30 lần mỗi giây, mỗi gói khoảng 60 byte, mạng di động mất khoảng 2% gói. Chọn cách truyền nào?',
    options: [
      {
        text: 'UDP, chỉ dùng vị trí mới nhất, gói mất thì bỏ qua',
        correct: true,
        why: 'Vị trí cũ vô giá trị khi 33 ms sau đã có vị trí mới; gắn số thứ tự để bỏ gói tới muộn, nhờ vậy độ trễ thấp và ổn định.',
      },
      {
        text: 'TCP, vì không được mất bất kỳ cập nhật vị trí nào của người chơi',
        why: 'Mất một gói thì mọi cập nhật sau phải chờ gửi lại (head-of-line blocking), nhân vật bị khựng rồi giật, tệ hơn bỏ qua một gói.',
      },
      {
        text: 'UDP nhưng tự viết cơ chế ACK và gửi lại mọi gói bị mất',
        why: 'Gửi lại một vị trí đã cũ là phí băng thông; ở đây chỉ dữ liệu như bắn trúng hay mua đồ mới cần gửi chắc chắn.',
      },
      {
        text: 'HTTP POST mỗi lần cập nhật cho đơn giản',
        why: 'Mỗi request mang hàng trăm byte header cho 60 byte dữ liệu và vẫn chạy trên TCP, nên vừa tốn vừa bị head-of-line blocking.',
      },
    ],
  },
  {
    id: 'web-basics.count-star-left-join',
    phase: 'web-basics',
    lesson: 'group-by',
    kind: 'predict',
    prompt: 'User Bình chưa có đơn hàng nào. Trong kết quả câu truy vấn dưới đây, cột n của Bình bằng gì?',
    code: `SELECT u.name, COUNT(*) AS n
FROM users u
LEFT JOIN orders o ON o.user_id = u.id
GROUP BY u.name;`,
    options: [
      {
        text: '0',
        why: 'Muốn ra 0 phải đếm một cột của bảng phải, ví dụ COUNT(o.id), vì COUNT(cột) bỏ qua NULL.',
      },
      {
        text: 'Bình không xuất hiện trong kết quả',
        why: 'LEFT JOIN giữ mọi hàng của users, nên Bình vẫn có một hàng với các cột của orders là NULL.',
      },
      {
        text: '1',
        correct: true,
        why: 'LEFT JOIN tạo cho Bình một hàng toàn NULL bên phải, và COUNT(*) đếm hàng chứ không xét NULL, nên ra 1.',
      },
      {
        text: 'NULL',
        why: 'COUNT không bao giờ trả NULL; nhóm rỗng hay cột toàn NULL thì COUNT vẫn trả một số nguyên.',
      },
    ],
  },

  /* ================= net-transport ================= */
  {
    id: 'net-transport.time-wait',
    phase: 'net-transport',
    lesson: 'tcp-teardown',
    kind: 'open',
    prompt: 'Vì sao server nhiều kết nối ngắn thường thấy nhiều TIME_WAIT?',
    answer:
      'TIME_WAIT nằm ở bên chủ động đóng trước (bên gửi FIN đầu tiên): sau khi gửi ACK cuối, kernel giữ trạng thái kết nối thêm 2MSL, trên Linux cố định 60 giây. Lý do: nếu ACK cuối bị mất, bên kia gửi lại FIN và bên này còn trạng thái để ACK lại; đồng thời gói trễ của kết nối cũ không lọt vào kết nối mới dùng cùng 4-tuple. Server xử lý nhiều kết nối ngắn mà tự đóng trước (ví dụ đóng sau mỗi response HTTP không keep-alive) sẽ tích luỹ: 1.000 kết nối/giây nhân 60 giây là khoảng 60.000 socket TIME_WAIT. Mỗi socket TIME_WAIT tốn rất ít bộ nhớ; vấn đề thật thường ở phía gọi ra, khi hết ephemeral port tới cùng một đích. Cách giảm: dùng keep-alive hoặc connection pool, để client đóng trước, bật SO_REUSEADDR để restart server không lỗi bind, và tcp_tw_reuse cho kết nối gọi ra.',
    points: [
      'TIME_WAIT nằm ở bên chủ động đóng trước',
      'Kéo dài 2MSL, Linux cố định 60 giây',
      'Để ACK lại FIN gửi lại và chặn gói trễ của kết nối cũ',
      'Số TIME_WAIT xấp xỉ tốc độ đóng nhân 60 giây',
      'Giảm bằng keep-alive/pool; SO_REUSEADDR, tcp_tw_reuse',
    ],
  },
  {
    id: 'net-transport.message-boundaries',
    phase: 'net-transport',
    lesson: 'socket-buffer',
    kind: 'open',
    prompt: 'Gửi hai message liên tiếp qua TCP, bên nhận có chắc đọc được hai lần không?',
    answer:
      'Không. TCP là dòng byte, không giữ ranh giới message: hai lần write() 5 byte và 7 byte có thể được đọc gộp thành một lần read() 12 byte, hoặc thành ba lần read() với một message bị cắt đôi. write() chỉ chép vào send buffer của kernel, còn read() trả về bao nhiêu byte đang có trong receive buffer, tối đa bằng kích thước buffer của app; cách chia gói trên đường không được giữ lại. Vì vậy ứng dụng phải tự đóng khung (framing): length-prefix (vài byte độ dài rồi tới nội dung, như giao thức Postgres hay HTTP/2) hoặc delimiter (mỗi message kết thúc bằng ký tự xuống dòng, như Redis hay header HTTP/1.1). Bên nhận gom byte vào buffer riêng, chỉ xử lý khi đủ một message trọn vẹn, phần dư giữ lại cho lần đọc sau.',
    points: [
      'TCP là dòng byte, không có ranh giới message',
      'Hai lần write có thể bị đọc gộp hoặc bị cắt',
      'Ứng dụng phải tự framing',
      'Length-prefix hoặc delimiter (ví dụ ký tự xuống dòng)',
      'Bên nhận gom buffer, chỉ xử lý khi đủ một message',
    ],
  },
  {
    id: 'net-transport.thread-select-epoll',
    phase: 'net-transport',
    lesson: 'io-models',
    kind: 'open',
    prompt: 'So sánh thread-per-connection, select/poll và epoll.',
    answer:
      'Thread-per-connection: mỗi kết nối một thread gọi read() blocking, code tuần tự dễ viết, nhưng mỗi thread tốn stack (mặc định 8 MB bộ nhớ ảo trên Linux) và chi phí context switch; 10.000 kết nối là 10.000 thread, phần lớn chỉ ngồi chờ. select/poll: một thread đưa cả danh sách fd cho kernel và chờ cái nào sẵn sàng, nhưng mỗi lần gọi phải chép toàn bộ danh sách vào kernel và kernel quét hết, chi phí O(n) theo số kết nối; select còn bị giới hạn FD_SETSIZE 1024. epoll: đăng ký fd một lần bằng epoll_ctl, kernel tự đưa fd sẵn sàng vào danh sách, epoll_wait chỉ trả về những fd đó nên chi phí tỉ lệ với số sự kiện chứ không với tổng số kết nối; một thread phục vụ được hàng chục nghìn kết nối (nginx, Node.js, Redis). Đổi lại phải viết theo event loop và callback, và không được để code nào chặn thread.',
    points: [
      'Thread-per-connection: dễ viết, tốn stack và context switch',
      'select/poll: chép và quét toàn bộ fd mỗi lần, O(n)',
      'select bị giới hạn FD_SETSIZE 1024',
      'epoll: đăng ký một lần, chỉ trả về fd sẵn sàng',
      'epoll cần event loop, không được chặn thread',
    ],
  },
  {
    id: 'net-transport.read-empty-socket',
    phase: 'net-transport',
    lesson: 'io-models',
    kind: 'open',
    prompt: 'Điều gì xảy ra khi code gọi read() trên socket chưa có dữ liệu?',
    answer:
      'Mặc định socket ở chế độ blocking: read() là system call, CPU chuyển sang kernel mode, kernel thấy receive buffer trống nên cho thread ngủ trong hàng đợi chờ của socket và nhường CPU cho việc khác, thread không tốn CPU trong lúc chờ. Khi gói tới, card mạng gây ngắt, kernel xử lý TCP, chép dữ liệu vào receive buffer rồi đánh thức thread; read() trả về số byte đang có, có thể ít hơn số byte yêu cầu. Nếu bên kia đã đóng (nhận FIN) thì read() trả 0, tức EOF; nếu kết nối bị RST thì trả -1 với errno ECONNRESET. Nếu socket đặt O_NONBLOCK thì read() trả ngay -1 với errno EAGAIN, và chương trình dùng epoll để biết lúc nào nên đọc lại.',
    points: [
      'Socket blocking: thread bị kernel cho ngủ, không tốn CPU',
      'Dữ liệu tới: kernel chép vào buffer rồi đánh thức thread',
      'read() có thể trả ít byte hơn yêu cầu',
      'Trả 0 khi bên kia đã đóng (EOF)',
      'Non-blocking: trả -1 với EAGAIN, dùng epoll để chờ',
    ],
  },
  {
    id: 'net-transport.io-wait-vs-cpu-loop',
    phase: 'net-transport',
    lesson: 'event-loop',
    kind: 'open',
    prompt:
      'Vì sao chờ I/O không tốn CPU, còn một vòng lặp tính toán nặng lại làm chậm mọi request khác trên cùng thread?',
    answer:
      'Khi chờ I/O, thread hay event loop nằm trong epoll_wait (hoặc read blocking): kernel cho nó ngủ và chỉ đánh thức khi card mạng hay ổ đĩa báo có dữ liệu qua ngắt, nên trong lúc đó CPU rảnh cho việc khác. Event loop chạy các callback lần lượt trên một thread; khi một callback đang chạy, loop không quay lại epoll_wait được, nên mọi kết nối khác dù đã có dữ liệu cũng phải chờ. Một đoạn tính toán 200 ms (JSON.parse dữ liệu lớn, bcrypt đồng bộ, regex xấu) chiếm thread 200 ms và cộng thẳng 200 ms vào latency của mọi request đang chờ, p99 tăng vọt dù CPU tổng của máy chưa cao. Cách sửa là đẩy việc nặng sang worker thread hoặc process pool, chia nhỏ công việc để nhường loop, hoặc dùng API bất đồng bộ.',
    points: [
      'Chờ I/O: thread ngủ trong kernel, được đánh thức bằng ngắt',
      'Event loop chạy callback tuần tự trên một thread',
      'Callback CPU nặng chặn loop, request khác phải chờ',
      'Latency mọi request cộng thêm thời gian tính toán đó',
      'Sửa: đẩy sang worker thread/pool hoặc chia nhỏ việc',
    ],
  },
  {
    id: 'net-transport.ping-framing-bug',
    phase: 'net-transport',
    lesson: 'socket-buffer',
    kind: 'debug',
    prompt:
      'Client gửi hai lệnh PING liên tiếp. Chạy trên localhost thì ổn, lên mạng thật thì đôi khi client không nhận được PONG nào. Vì sao?',
    code: `// client
sock.write('PING');
sock.write('PING');

// server
sock.on('data', (chunk) => {
  if (chunk.toString() === 'PING') sock.write('PONG');
});`,
    options: [
      {
        text: 'TCP làm mất gói trên mạng thật, client phải đặt timeout và tự gửi lại PING',
        why: 'TCP tự phát hiện và gửi lại gói mất; ứng dụng không bao giờ thấy dữ liệu bị mất giữa chừng.',
      },
      {
        text: 'Chunk có thể là "PINGPING" hoặc "PI" rồi "NGPING"; cần framing',
        correct: true,
        why: 'TCP là dòng byte nên mỗi sự kiện data không ứng với một lần write, và so sánh === \'PING\' trượt; server phải gom buffer, tách theo khung (ví dụ mỗi lệnh kết thúc bằng xuống dòng).',
      },
      {
        text: 'Server ghi PONG quá nhanh làm tràn send buffer nên PONG bị bỏ',
        why: 'Vài byte không thể làm tràn buffer; và khi buffer đầy thì write bị chặn hoặc báo backpressure chứ không âm thầm bỏ dữ liệu.',
      },
      {
        text: 'Client phải gọi flush sau mỗi write để giữ ranh giới message',
        why: 'Đẩy dữ liệu đi sớm không tạo ra ranh giới; bên nhận vẫn có thể đọc gộp hai lần gửi trong một lần read.',
      },
    ],
  },
  {
    id: 'net-transport.event-loop-blocked',
    phase: 'net-transport',
    lesson: 'event-loop',
    kind: 'predict',
    prompt:
      'Server Node.js một tiến trình. Gọi /report, 0,5 giây sau gọi /health. /health nhận phản hồi sau bao lâu kể từ lúc gửi?',
    code: `app.get('/health', (req, res) => res.send('ok'));

app.get('/report', (req, res) => {
  const start = Date.now();
  while (Date.now() - start < 3000) {} // tính toán nặng 3 s
  res.send('done');
});`,
    options: [
      {
        text: 'Gần như ngay lập tức, vì Node.js là bất đồng bộ',
        why: 'Bất đồng bộ chỉ giúp khi chờ I/O; vòng while chạy đồng bộ trên thread JS duy nhất nên không gì khác chạy được.',
      },
      {
        text: 'Ngay lập tức, vì mỗi request được chạy trên một thread riêng của libuv thread pool',
        why: 'Code JS của mọi handler chạy trên một thread; thread pool của libuv chỉ dùng cho việc như đọc file, DNS, crypto.',
      },
      {
        text: 'Khoảng 2,5 giây: phải đợi vòng while trả thread lại cho event loop',
        correct: true,
        why: 'Request /health đã nằm sẵn trong socket nhưng loop chỉ xử lý được khi callback /report kết thúc, tức còn 2,5 giây nữa.',
      },
      {
        text: 'Bị timeout ngay, vì event loop đang bận nên kết nối mới bị từ chối',
        why: 'Kernel vẫn nhận kết nối vào backlog và buffer dữ liệu; request chỉ phải chờ chứ không bị từ chối.',
      },
    ],
  },
  {
    id: 'net-transport.pool-size-little',
    phase: 'net-transport',
    lesson: 'thread-pool',
    kind: 'tradeoff',
    prompt:
      'Service dùng thread pool cố định với code blocking. Mỗi request dùng CPU khoảng 2 ms và chờ DB khoảng 48 ms. Máy 4 lõi, tải 800 request/giây. Chọn kích thước pool nào?',
    options: [
      {
        text: 'Khoảng 40 đến 50 thread',
        correct: true,
        why: 'Định luật Little: 800 req/s nhân 0,05 s là khoảng 40 request đang xử lý cùng lúc, thêm chút dư cho dao động (pool kết nối DB cũng cỡ đó). CPU chỉ cần khoảng 1,6 lõi nên không phải nút thắt.',
      },
      {
        text: '4 thread, bằng số lõi, để không có context switch',
        why: 'Số lõi chỉ đúng cho việc thuần CPU; ở đây thread chủ yếu ngồi chờ DB, 4 thread chỉ phục vụ được khoảng 80 req/s.',
      },
      {
        text: '800 thread, mỗi request trong một giây có một thread',
        why: 'Gấp 20 lần nhu cầu: tốn bộ nhớ stack, tăng context switch, và nếu mỗi thread giữ kết nối DB thì dễ làm quá tải database.',
      },
      {
        text: 'Không giới hạn, mỗi request tạo một thread mới',
        why: 'Khi DB chậm lại, số thread tăng không kiểm soát tới mức hết bộ nhớ; pool có giới hạn và hàng đợi có giới hạn mới chặn được quá tải.',
      },
    ],
  },
  {
    id: 'net-transport.docker-stop-sigterm',
    phase: 'net-transport',
    lesson: 'fork-exec-signals',
    kind: 'debug',
    prompt:
      'docker stop luôn mất đúng khoảng 10 giây và container thoát với mã 137, app không kịp đóng kết nối DB dù đã có handler process.on(\'SIGTERM\'). Nguyên nhân?',
    code: `# Dockerfile
CMD ["/bin/sh", "./start.sh"]

$ docker exec api ps
PID   COMMAND
  1   /bin/sh ./start.sh
  7   node server.js

$ time docker stop api      # real 0m10.3s
$ docker inspect api -f '{{.State.ExitCode}}'   # 137`,
    options: [
      {
        text: 'App đóng kết nối DB quá chậm; tăng --stop-timeout lên 60 giây là đủ thời gian',
        why: 'Chỉ kéo dài thời gian chờ; node vẫn không nhận SIGTERM nên tới hạn vẫn bị SIGKILL.',
      },
      {
        text: 'App đã chặn SIGKILL nên Docker phải chờ',
        why: 'SIGKILL không thể bắt hay chặn; mã 137 (128 + 9) chính là dấu hiệu tiến trình bị SIGKILL giết.',
      },
      {
        text: 'docker stop gửi SIGINT chứ không phải SIGTERM, mà app chỉ đăng ký handler cho SIGTERM',
        why: 'docker stop mặc định gửi SIGTERM tới PID 1 rồi chờ 10 giây mới gửi SIGKILL.',
      },
      {
        text: 'SIGTERM tới sh (PID 1) nhưng sh không chuyển cho node; dùng exec node hoặc tini',
        correct: true,
        why: 'Docker chỉ gửi signal tới PID 1, và PID 1 không có hành vi mặc định với SIGTERM nên sh cứ chạy tới lúc bị SIGKILL. exec thay sh bằng node để node nhận SIGTERM, hoặc tini làm init chuyển signal giúp.',
      },
    ],
  },

  /* ================= api ================= */
  {
    id: 'api.put-vs-patch',
    phase: 'api',
    lesson: 'rest-api-design',
    kind: 'open',
    prompt: 'PUT và PATCH khác nhau thế nào? Cái nào idempotent?',
    answer:
      'PUT thay toàn bộ resource bằng biểu diễn gửi lên, trường nào không gửi coi như bị xoá hoặc về mặc định; PATCH chỉ sửa một phần, gửi những trường cần đổi (JSON Merge Patch hoặc JSON Patch). PUT idempotent theo định nghĩa: gửi PUT /users/7 với cùng body một lần hay ba lần thì trạng thái cuối như nhau, nên client hoặc proxy được phép retry khi timeout. PATCH không được đảm bảo idempotent: đặt {"name": "An"} thì lặp vô hại, nhưng thao tác kiểu "tăng số dư thêm 100" hay JSON Patch "add" vào mảng thì lặp lại sẽ áp dụng hai lần. Nhóm idempotent gồm GET, PUT, DELETE; POST và PATCH thì không, muốn retry an toàn phải thêm Idempotency-Key hoặc ghi có điều kiện với If-Match và ETag.',
    points: [
      'PUT thay toàn bộ resource, PATCH sửa một phần',
      'PUT idempotent: lặp nhiều lần cùng trạng thái cuối',
      'PATCH không bắt buộc idempotent (tăng số, thêm vào mảng)',
      'Idempotent cho phép retry an toàn khi timeout',
      'GET, PUT, DELETE idempotent; POST, PATCH thì không',
    ],
  },
  {
    id: 'api.session-vs-jwt',
    phase: 'api',
    lesson: 'auth-session-jwt',
    kind: 'open',
    prompt: 'Lưu session trên server hay dùng JWT? Thu hồi JWT thế nào?',
    answer:
      'Session: server tạo session id ngẫu nhiên, lưu dữ liệu phiên ở Redis hoặc DB, client giữ id trong cookie HttpOnly; mỗi request phải tra store (một lần đọc Redis dưới 1 ms) nhưng thu hồi tức thì bằng cách xoá key. JWT: token tự chứa claim (sub, role, exp) có chữ ký, server chỉ cần verify chữ ký mà không tra DB, tiện khi nhiều service cùng xác thực; đổi lại token còn hợp lệ cho tới exp và không thể "xoá" ở phía server. Thu hồi JWT: cho access token sống ngắn (5 đến 15 phút) kèm refresh token lưu ở server và xoay vòng mỗi lần dùng, đăng xuất hay bị lộ thì thu hồi refresh token; cần chặn ngay thì giữ denylist theo jti trong Redis với TTL bằng thời gian sống còn lại của token. Với một web app có một backend, session thường đơn giản và an toàn hơn.',
    points: [
      'Session: id trong cookie, dữ liệu ở Redis, thu hồi bằng xoá key',
      'JWT tự chứa, chỉ verify chữ ký, không tra DB',
      'JWT còn hợp lệ tới exp nếu không có cơ chế thêm',
      'Access token ngắn hạn + refresh token xoay vòng lưu ở server',
      'Chặn ngay: denylist jti trong Redis, TTL tới exp',
    ],
  },
  {
    id: 'api.parameterized-query',
    phase: 'api',
    lesson: 'web-security',
    kind: 'open',
    prompt: 'Vì sao parameterized query chặn được SQL injection?',
    answer:
      'SQL injection xảy ra khi ghép chuỗi người dùng nhập vào câu SQL, ví dụ ghép email vào "WHERE email = \'...\'" mà email là "\' OR \'1\'=\'1", làm thay đổi cấu trúc câu lệnh. Parameterized query gửi câu SQL có chỗ trống ($1 hoặc ?) và các giá trị tách riêng: database parse câu lệnh trước, sau đó giá trị chỉ được gắn vào như dữ liệu và không bao giờ được parse lại thành SQL, nên dấu nháy hay "; DROP TABLE" chỉ là ký tự trong chuỗi. Khác với tự escape, cách này không phụ thuộc bảng mã hay việc quên escape ở một chỗ nào đó. Lưu ý placeholder chỉ thay được giá trị, không thay được tên bảng, tên cột hay ASC/DESC; những phần đó phải chọn từ whitelist trong code.',
    points: [
      'Injection do ghép chuỗi input vào câu SQL',
      'Câu lệnh và giá trị được gửi tách biệt',
      'DB parse câu lệnh trước, giá trị không bao giờ thành SQL',
      'Placeholder không dùng cho tên bảng, cột, ORDER BY; cần whitelist',
    ],
  },
  {
    id: 'api.no-cache-no-store-etag',
    phase: 'api',
    lesson: 'http-caching',
    kind: 'open',
    prompt: 'Cache-Control: no-cache và no-store khác nhau thế nào? ETag dùng để làm gì?',
    answer:
      'no-store cấm mọi cache (trình duyệt, proxy, CDN) lưu phản hồi, lần nào cũng tải lại toàn bộ; dùng cho dữ liệu nhạy cảm như trang tài khoản ngân hàng. no-cache lại cho phép lưu, nhưng trước mỗi lần dùng phải hỏi lại server (revalidate). ETag là định danh phiên bản của phản hồi, thường là hash nội dung: lần sau trình duyệt gửi If-None-Match kèm ETag cũ, nếu chưa đổi server trả 304 Not Modified không có body, tiết kiệm băng thông dù vẫn tốn một round-trip. ETag còn dùng cho ghi có điều kiện: PUT kèm If-Match, nếu resource đã bị người khác sửa thì server trả 412 Precondition Failed, chống mất cập nhật. Với file tĩnh có hash trong tên (app.3f9a.js) thì dùng max-age=31536000, immutable để khỏi revalidate.',
    points: [
      'no-store: không cache nào được lưu',
      'no-cache: được lưu nhưng phải revalidate trước mỗi lần dùng',
      'ETag + If-None-Match: chưa đổi thì 304, không có body',
      'If-Match + ETag chống mất cập nhật (412)',
      'File có hash trong tên: max-age dài, immutable',
    ],
  },
  {
    id: 'api.slow-password-hash',
    phase: 'api',
    lesson: 'password-hashing',
    kind: 'open',
    prompt: 'Vì sao phải hash mật khẩu bằng bcrypt hoặc argon2 mà không dùng SHA-256?',
    answer:
      'SHA-256 được thiết kế để nhanh: một GPU tính hàng tỷ hash mỗi giây, nên khi DB bị lộ, kẻ tấn công thử hết từ điển mật khẩu phổ biến hay mọi mật khẩu 8 ký tự đơn giản trong vài phút tới vài giờ. bcrypt và argon2 là hàm băm chậm có chủ đích với tham số chi phí: bcrypt cost 12 mất khoảng 250 ms mỗi lần, argon2id còn đòi nhiều bộ nhớ (ví dụ 64 MB) nên GPU và ASIC khó chạy song song hàng loạt. Cả hai tự sinh salt ngẫu nhiên cho từng mật khẩu và lưu kèm trong chuỗi hash, nên hai người cùng mật khẩu có hash khác nhau và rainbow table vô dụng. Người dùng thật chỉ chịu 250 ms lúc đăng nhập, còn kẻ tấn công bị chậm đi hàng triệu lần; khi phần cứng mạnh lên thì tăng cost và rehash lúc user đăng nhập lại.',
    points: [
      'SHA-256 nhanh, GPU thử hàng tỷ hash mỗi giây',
      'bcrypt/argon2 chậm có chủ đích, có tham số cost',
      'argon2id tốn bộ nhớ, chống GPU/ASIC',
      'Salt ngẫu nhiên mỗi mật khẩu, chống rainbow table',
      'Tăng cost theo thời gian, rehash khi user đăng nhập',
    ],
  },
  {
    id: 'api.rate-limit-missing-ttl',
    phase: 'api',
    lesson: 'rate-limiting',
    kind: 'debug',
    prompt:
      'Rate limit 100 request mỗi phút theo user. Vài user bị 429 suốt từ hôm qua tới giờ. Kiểm tra Redis thấy như dưới. Nguyên nhân?',
    code: `const key = 'rl:' + userId;
const n = await redis.incr(key);
if (n === 1) await redis.expire(key, 60);
if (n > 100) return res.status(429).end();

$ redis-cli TTL rl:u42
(integer) -1
$ redis-cli GET rl:u42
"1873"`,
    options: [
      {
        text: 'Redis đầy bộ nhớ nên âm thầm bỏ qua lệnh EXPIRE',
        why: 'Redis không bỏ lệnh trong im lặng; hết bộ nhớ thì báo lỗi OOM hoặc evict key theo chính sách, không để key mất TTL.',
      },
      {
        text: 'INCR và EXPIRE tách rời: chết giữa hai lệnh thì key mất TTL; dùng Lua',
        correct: true,
        why: 'TTL -1 nghĩa là key tồn tại nhưng không có hạn, do app chết hoặc mất kết nối ngay sau INCR; Lua script chạy trọn trong Redis nên hai lệnh luôn đi cùng nhau.',
      },
      {
        text: 'Hai request cùng lúc đều thấy n bằng 1 nên EXPIRE bị gọi hai lần và huỷ nhau',
        why: 'INCR là nguyên tử nên chỉ một request nhận được 1; mà gọi EXPIRE hai lần cũng chỉ đặt lại TTL chứ không xoá TTL.',
      },
      {
        text: 'Fixed window cho phép dồn gấp đôi request ở ranh giới hai cửa sổ',
        why: 'Đó là nhược điểm có thật của fixed window nhưng chỉ gây lọt quá giới hạn trong chốc lát, không giải thích key không có TTL.',
      },
    ],
  },
  {
    id: 'api.no-cache-revalidate',
    phase: 'api',
    lesson: 'http-caching',
    kind: 'predict',
    prompt:
      'Lần đầu tải /api/catalog, server trả các header dưới đây. 10 phút sau người dùng tải lại, dữ liệu trên server chưa đổi. Chuyện gì xảy ra?',
    code: `HTTP/1.1 200 OK
Cache-Control: no-cache
ETag: "v7"
Content-Length: 48213`,
    options: [
      {
        text: 'Trình duyệt dùng ngay bản đã lưu, không gửi request nào',
        why: 'no-cache bắt buộc hỏi lại server trước mỗi lần dùng bản lưu; dùng ngay không hỏi là hành vi của max-age còn hạn.',
      },
      {
        text: 'Tải lại toàn bộ 48 KB, vì no-cache nghĩa là không được cache',
        why: 'Đó là no-store; no-cache vẫn lưu bản sao và có ETag để revalidate nên không phải tải lại body.',
      },
      {
        text: 'Trình duyệt báo lỗi vì phản hồi thiếu max-age',
        why: 'max-age không bắt buộc; thiếu nó thì cache dùng quy tắc mặc định, và ở đây no-cache đã quy định rõ phải revalidate.',
      },
      {
        text: 'Hỏi lại bằng If-None-Match: "v7", nhận 304 không có body',
        correct: true,
        why: 'no-cache cho phép lưu nhưng phải revalidate; ETag khớp nên chỉ tốn một round-trip với phản hồi vài trăm byte.',
      },
    ],
  },
  {
    id: 'api.large-upload-presigned',
    phase: 'api',
    lesson: 'file-upload',
    kind: 'tradeoff',
    prompt:
      'Người dùng upload video tới 2 GB. API chạy 4 instance, mỗi instance 512 MB RAM, đứng sau load balancer có timeout 60 giây. Chọn cách upload nào?',
    options: [
      {
        text: 'Presigned URL: client upload multipart thẳng lên object storage',
        correct: true,
        why: 'API chỉ cấp URL ký sẵn (hạn ngắn, ký kèm Content-Type), file không đi qua API nên không tốn RAM, băng thông hay vướng timeout; multipart cho tải tiếp phần bị rớt thay vì làm lại từ đầu.',
      },
      {
        text: 'Client POST multipart/form-data lên API, API đọc cả file vào bộ nhớ rồi đẩy lên S3',
        why: 'File 2 GB lớn hơn RAM 512 MB nên instance bị OOM, và upload kéo dài quá 60 giây timeout của load balancer.',
      },
      {
        text: 'Encode file thành base64 trong body JSON để dùng chung endpoint JSON',
        why: 'Base64 làm dữ liệu to thêm khoảng 33%, và JSON parser cần cả body trong bộ nhớ nên còn tệ hơn cách gửi multipart.',
      },
      {
        text: 'Stream qua API lên S3 không buffer, và tăng timeout của load balancer lên 1 giờ',
        why: 'Chạy được nhưng mỗi upload giữ một kết nối và băng thông của API hàng chục phút, rớt mạng là phải gửi lại từ đầu.',
      },
    ],
  },
  {
    id: 'api.csrf-samesite-lax',
    phase: 'api',
    lesson: 'web-security',
    kind: 'predict',
    prompt:
      'Cookie phiên của bank.vn đặt như dưới. Người dùng đang đăng nhập thì mở evil.com, trang này có form tự submit POST tới https://bank.vn/transfer. Điều gì xảy ra?',
    code: `Set-Cookie: sid=9f2c...; HttpOnly; Secure; SameSite=Lax

<!-- trên evil.com -->
<form method="POST" action="https://bank.vn/transfer">
  <input name="to" value="attacker"><input name="amount" value="5000000">
</form>
<script>document.forms[0].submit()</script>`,
    options: [
      {
        text: 'Cookie vẫn được gửi kèm, vì submit form là một điều hướng cấp cao nhất',
        why: 'Lax chỉ gửi cookie khi điều hướng cấp cao nhất bằng method an toàn như GET; POST từ site khác không kèm cookie.',
      },
      {
        text: 'An toàn nhờ HttpOnly, evil.com không đọc được cookie',
        why: 'HttpOnly chỉ ngăn JavaScript đọc cookie; CSRF không cần đọc cookie, nó dựa vào việc trình duyệt tự gửi cookie kèm request.',
      },
      {
        text: 'Cookie không được gửi, request bị coi là chưa đăng nhập',
        correct: true,
        why: 'SameSite=Lax chặn cookie ở POST cross-site nhưng vẫn gửi ở GET điều hướng; nên nếu /transfer nhận cả GET thì vẫn bị tấn công, thao tác đổi dữ liệu không bao giờ được dùng GET.',
      },
      {
        text: 'Cookie được gửi kèm, nhưng CORS sẽ chặn nên request không tới được server',
        why: 'CORS chỉ ngăn trang khác đọc response; một form POST đơn giản vẫn được gửi tới server bình thường.',
      },
    ],
  },
];
