import type { AnalysisCase, DiagramKind } from './types';
import { exercise, order, absent } from './builder';
import { EXPANDED_CASES } from './catalog-expanded';
import { OPERATION_CASES } from './catalog-operations';
import { expandScenario } from './variant-factory';
import { COMMERCE_VARIANTS } from './variants-commerce';
import { OPERATIONS_VARIANTS } from './variants-operations';
import { PLATFORM_VARIANTS } from './variants-platform';
import { DATA_VARIANTS } from './variants-data';

export const KINDS: { id: DiagramKind; title: string; short: string; description: string }[] = [
  { id: 'sequence', title: 'Biểu đồ tuần tự', short: 'Sequence', description: 'Ai gọi ai, theo thứ tự nào; phân biệt gọi đồng bộ, sự kiện và các nhánh lỗi.' },
  { id: 'usecase', title: 'Biểu đồ use-case', short: 'Use-case', description: 'Xác định tác nhân, mục tiêu, ranh giới hệ thống và quan hệ include / extend.' },
  { id: 'state', title: 'Máy trạng thái', short: 'State machine', description: 'Mô hình vòng đời thực thể, sự kiện, điều kiện chuyển và các trạng thái kết thúc.' },
  { id: 'activity', title: 'Biểu đồ hoạt động', short: 'Activity', description: 'Phân rã quy trình, rẽ nhánh quyết định và đường phục hồi khi có sự cố.' },
];

const checkout: AnalysisCase = {
  id: 'checkout-payment', title: 'Thanh toán đã trừ tiền, đơn vẫn chờ', domain: 'E-commerce · Payment', level: 'Senior', minutes: 55,
  summary: 'Thiết kế checkout có callback trễ, gửi lặp và timeout không xác định kết quả.',
  context: 'Một sàn bán hàng tạo đơn rồi yêu cầu PSP thu tiền. Người mua thường bấm lại khi request chờ quá 3 giây. PSP có thể đã thu tiền dù API timeout; webhook giao ít nhất một lần và có thể đến trước phản hồi HTTP. Nhóm cần một mô hình nhất quán giữa API, vòng đời đơn và quy trình đối soát.',
  artifacts: [
    { id: 'timeline', title: 'Trace #ord-2048', body: '10:00:00 POST /checkout key=ck-88\n10:00:00 INSERT order status=PENDING, payment_attempt=pa-17\n10:00:03 PSP request timed out; provider outcome UNKNOWN\n10:00:04 POST /checkout key=ck-88 (client retry)\n10:00:05 webhook event=evt-31 payment=pa-17 status=SUCCEEDED\n10:00:08 webhook event=evt-31 delivered again' },
    { id: 'product', title: 'Yêu cầu từ Product', body: 'Một checkout key chỉ tạo một đơn và một ý định thanh toán. Người mua xem được trạng thái đang xác minh. Chỉ xuất kho sau khi backend đã xác nhận thanh toán. Bộ phận vận hành cần truy vết các payment chưa rõ kết quả.' },
    { id: 'psp', title: 'Hợp đồng tích hợp giả lập', body: 'PSP chấp nhận idempotency key cho lệnh charge. Webhook chứa event_id, payment_id, amount, currency và chữ ký. Webhook gửi lặp; thứ tự không được bảo đảm. Query payment trả trạng thái cuối khi có. Timeout không đồng nghĩa thanh toán thất bại.' },
  ],
  constraints: ['Không tin redirect thành công từ trình duyệt.', 'Callback phải kiểm tra chữ ký, số tiền, tiền tệ và định danh payment.', 'Ghi nhận event và chuyển đơn PAID trong cùng transaction; phát sự kiện qua outbox.', 'Đơn UNKNOWN được đối soát; không charge lại với key mới chỉ vì timeout.'],
  exercises: [
    exercise('sequence', 'Checkout, callback và retry', 'Dựng tương tác từ tạo payment attempt đến xác nhận đơn, có riêng nhánh timeout và callback trùng.',
      [['buyer','Người mua','actor'],['api','Checkout API','service'],['db','Order DB + Outbox','database'],['psp','Cổng thanh toán','external'],['worker','Reconcile worker','service']],
      [
        ['buyer','api','checkout','POST checkout + idempotency key'],
        ['api','db','attempt','Lưu đơn PENDING + payment attempt'],
        ['api','psp','charge','Charge với cùng payment attempt key'],
        ['psp','api','callback','HTTP webhook có chữ ký + event_id','sync'],
        ['api','db','paid','Transaction dedup event + PAID + outbox'],
        ['api','psp','ack','ACK webhook sau commit','return'],
        ['api','db','unknown','Timeout: CAS PENDING → UNKNOWN, giữ payment key','sync','timeout'],
        ['worker','psp','query','Query trạng thái payment hiện có','sync','timeout'],
        ['api','db','dedup','Callback trùng: đọc event đã xử lý','sync','duplicate'],
      ], [{id:'timeout',label:'PSP timeout / chưa rõ kết quả'},{id:'duplicate',label:'Callback gửi lại'}],
      ['Lưu payment attempt trước khi gọi PSP để callback sớm vẫn có chỗ đối chiếu. Webhook là HTTP request riêng cần response ACK; nó có thể đến trước response charge, nhưng vẫn là lời gọi đồng bộ ở mức transport.', 'Đường callback xác thực payload trước transaction. ACK chỉ sau commit để PSP có thể giao lại an toàn.', 'Timeout chỉ được đổi PENDING sang UNKNOWN bằng CAS; không ghi đè PAID nếu callback đã đến trước. Đối soát dùng payment key cũ; callback trùng không tạo thêm side effect.'],
      ['Nếu callback đến trước response charge, hai luồng phối hợp thế nào?', 'Ranh giới transaction và unique key nào ngăn hai lần xuất kho?', 'Chữ ký hợp lệ nhưng số tiền khác thì xử lý và cảnh báo ở đâu?'],
      [order('attempt-before-charge','attempt','charge','Lưu attempt trước khi charge','Callback có thể đến trước response charge; attempt phải tồn tại để định danh và đối soát.'),order('commit-before-ack','paid','ack','Commit trước ACK','ACK sớm có thể làm mất callback khi tiến trình chết trước commit.')]),
    exercise('usecase', 'Ranh giới và tác nhân thanh toán', 'Đặt ranh giới là hệ thống đặt hàng của sàn; PSP và nhân viên vận hành là tác nhân ngoài hệ thống.',
      [['buyer','Người mua','actor'],['ops','Nhân viên vận hành','actor'],['psp','Cổng thanh toán','actor'],['checkout','Đặt hàng và thanh toán','usecase'],['view','Xem trạng thái đơn','usecase'],['confirm','Tiếp nhận kết quả thanh toán','usecase'],['verify','Xác minh kết quả PSP','usecase'],['reconcile','Đối soát payment chưa rõ','usecase'],['coupon','Áp dụng mã ưu đãi','usecase']],
      [
        ['buyer','checkout','buy','Thực hiện checkout'],['buyer','view','view-order','Tra cứu đơn'],['psp','confirm','notify','Cung cấp kết quả thanh toán'],['ops','reconcile','operate','Xử lý danh sách payment chưa rõ'],
        ['confirm','verify','verify-payment','Luôn xác minh dữ liệu PSP','include'],['reconcile','verify','verify-reconcile','Đối chiếu kết quả nguồn PSP','include'],['coupon','checkout','optional-coupon','[Có mã ưu đãi] bổ sung tại bước tính giá','extend'],
      ], [],
      ['Actor mô tả vai trò ngoài ranh giới, không phải mọi service hay bảng dữ liệu.', 'include hướng từ mục tiêu gốc đến hành vi bắt buộc được dùng lại; extend hướng từ hành vi tùy chọn về use-case cơ sở.', 'Use-case không mô tả thứ tự gọi hàm; chi tiết callback nằm trong sequence và đặc tả luồng.'],
      ['Tiền điều kiện để nhân viên vận hành được đối soát là gì?', 'Mã ưu đãi hết hạn giữa báo giá và checkout được mô tả trong đặc tả nào?', 'Ai có quyền xem đơn của người mua khác?']),
    exercise('state', 'Vòng đời thanh toán của đơn', 'Theo dõi trạng thái payment attempt, thể hiện UNKNOWN độc lập với thất bại đã xác nhận.',
      [['start','Bắt đầu','initial'],['pending','PENDING','state'],['unknown','UNKNOWN','state'],['paid','PAID','state'],['failed','FAILED','state'],['refunding','REFUNDING','state'],['refunded','REFUNDED','state'],['done','Kết thúc vòng đời attempt','final']],
      [
        ['start','pending','create','Tạo attempt với key duy nhất'],['pending','paid','success','Webhook/query: [số tiền khớp, PSP thành công]'],['pending','unknown','timeout','Hết 3 giây chờ PSP'],['unknown','paid','late-success','Đối soát/callback: [PSP thành công]'],['unknown','failed','confirmed-fail','Đối soát: [PSP xác nhận thất bại]'],['pending','failed','declined','PSP từ chối thanh toán'],['paid','refunding','refund','Yêu cầu hoàn tiền hợp lệ'],['refunding','refunded','refund-ok','PSP xác nhận hoàn tiền'],['refunded','done','finish-refund','Đóng attempt đã hoàn tiền'],['failed','done','finish-failed','Đóng attempt thất bại'],
      ], [],
      ['UNKNOWN là trạng thái chưa biết kết quả; nó có thể chuyển sang PAID hoặc FAILED sau khi xác minh.', 'PAID không chuyển lại PENDING khi nhận webhook trễ; callback trùng là no-op, không tạo chuyển trạng thái mới.', 'Hoàn tiền là quy trình riêng có giai đoạn đang xử lý; REFUNDING không có nghĩa tiền đã về tài khoản.'],
      ['Nếu đối soát UNKNOWN quá SLA, escalation và quyền xử lý tay là gì?', 'Có cho hoàn tiền một phần không? Nếu có, state model và amount ledger thay đổi thế nào?', 'Callback FAILED đến sau SUCCEEDED được phân xử theo nguồn sự thật nào?'],
      [absent('no-paid-pending','paid','pending','Không mở lại attempt đã trả tiền','Webhook cũ hoặc retry không được đẩy payment đã thành công về trạng thái chờ.')]),
    exercise('activity', 'Xử lý một webhook payment', 'Mô hình quy trình quyết định từ webhook chưa tin cậy tới side effect có tính idempotent.',
      [['start','Nhận webhook','initial'],['verify','Xác minh chữ ký + payment + amount','task'],['valid','Dữ liệu hợp lệ?','decision'],['reject','Từ chối và ghi cảnh báo','task'],['dedup','Transaction: kiểm tra event_id','task'],['seen','Event đã xử lý?','decision'],['apply','Cập nhật PAID + ghi outbox + commit','task'],['ack','Trả ACK','task'],['end','Kết thúc request','final']],
      [
        ['start','verify','receive','Nhận payload nguyên bản'],['verify','valid','validate','Kiểm tra đầy đủ dữ liệu PSP'],['valid','reject','invalid','[Không hợp lệ] từ chối','flow','invalid'],['reject','end','rejected','Kết thúc, không thay đổi đơn','flow','invalid'],['valid','dedup','valid','[Hợp lệ] mở transaction'],['dedup','seen','check','Đọc/insert unique event_id'],['seen','apply','new','[Event mới] áp dụng thay đổi'],['seen','ack','seen','[Đã xử lý] trả kết quả cũ','flow','duplicate'],['apply','ack','commit','Commit thành công rồi ACK'],['ack','end','finish','Hoàn tất request'],
      ],[{id:'invalid',label:'Payload không hợp lệ'},{id:'duplicate',label:'Event đã xử lý'}],
      ['Điểm quyết định phải có guard cho cả nhánh hợp lệ và không hợp lệ.', 'Kiểm tra event_id và thay đổi nghiệp vụ cùng transaction; tách hai bước không có bảo vệ unique sẽ tạo race.', 'Lỗi DB trước commit cần trả lỗi tạm thời để PSP retry; không ACK giả khi chưa ghi nhận.'],
      ['Vẽ bổ sung đường database unavailable: mã HTTP nào, điều gì được ghi log?', 'Nếu worker outbox gửi lặp, consumer xuất kho dedup theo gì?', 'Tránh đưa thông tin thẻ hoặc chữ ký bí mật vào log bằng cách nào?']),
  ],
};

const booking: AnalysisCase = {
  id: 'seat-reservation', title: 'Một ghế, hai người đặt', domain: 'Ticketing · Concurrency', level: 'Middle', minutes: 45,
  summary: 'Giữ chỗ có TTL trong khi payment và tác vụ hết hạn chạy cạnh tranh.',
  context: 'Website bán vé cho phép giữ một ghế trong 5 phút. Một worker quét reservation hết hạn trong lúc người mua thanh toán. Tồn kho và reservation nằm cùng database. Dữ liệu đồng hồ dùng thời gian của database; kết quả thanh toán trễ sau khi ghế đã cấp lại phải được hoàn tiền, không được giành ghế từ người mua mới.',
  artifacts: [
    {id:'incident',title:'Timeline của ghế A12',body:'14:00:00 A giữ ghế, reservation=r-1, expires_at=14:05:00\n14:04:59 A bắt đầu thanh toán\n14:05:01 expiry worker đánh dấu r-1 EXPIRED\n14:05:02 B giữ lại ghế, reservation=r-2\n14:05:03 callback thành công của A đến với reservation=r-1'},
    {id:'rules',title:'Quy tắc sản phẩm',body:'Mỗi ghế chỉ có một active reservation/booking. Thanh toán chỉ xác nhận nếu reservation vẫn HELD và chưa hết hạn tại thời điểm transaction. Nếu tiền về sau expiry, tạo yêu cầu hoàn tiền. Sau CONFIRMED, expiry worker không được sửa trạng thái.'},
    {id:'schema',title:'Dữ kiện kỹ thuật',body:'reservation(id, seat_id, status, expires_at, version)\nbooking(id, reservation_id UNIQUE, seat_id, status)\nMỗi transition kiểm tra status hiện tại, reservation_id và version; việc chuyển trạng thái và cấp/phóng ghế phải atomic.'},
  ],
  constraints:['TTL giữ chỗ là 5 phút theo DB clock.', 'Chỉ transaction thắng điều kiện HELD và chưa hết hạn mới được CONFIRMED.', 'Expired không có nghĩa PSP chưa thu tiền; phải xử lý payment trễ.', 'Không dùng cache availability làm nguồn quyết định bán ghế.'],
  exercises:[
    exercise('sequence','Giữ ghế và callback sát hạn','Thể hiện transaction giành quyền xác nhận reservation và nhánh hoàn tiền cho payment trễ.',
      [['buyer','Người mua','actor'],['api','Booking API','service'],['db','Reservation DB','database'],['psp','PSP','external'],['expiry','Expiry worker','service']],
      [
        ['buyer','api','hold','Yêu cầu giữ ghế'],['api','db','reserve','Atomic reserve: chỉ khi ghế trống'],['api','psp','pay','Tạo payment với reservation_id'],['psp','api','callback','HTTP webhook: payment thành công cho reservation_id','sync'],['api','db','confirm','CAS HELD + chưa hết hạn → CONFIRMED'],['api','psp','ack-callback','ACK webhook sau commit xác nhận','return'],['api','buyer','ticket','Trả vé sau commit','return'],['expiry','db','expire','CAS HELD + expires_at ≤ now → EXPIRED','sync','expiry'],['api','db','late','CAS thua: [EXPIRED/CANCELLED] ghi yêu cầu refund','sync','late'],['api','psp','refund','Hoàn payment trễ với refund key','sync','late'],
      ],[{id:'expiry',label:'Worker hết hạn'},{id:'late',label:'Payment đến sau hết hạn'}],
      ['Lệnh reserve và confirm đều dựa vào điều kiện DB; việc đọc trước rồi update không điều kiện là không đủ.', 'Callback gắn reservation_id cụ thể, là HTTP request riêng cần ACK sau commit. Nó có thể đến trước response tạo payment; tính độc lập của callback không biến HTTP POST thành thông điệp bất đồng bộ trong UML.', 'Worker và callback tranh cùng transition. CAS thua phải đọc lại: EXPIRED/CANCELLED thì refund; đã CONFIRMED cùng payment thì no-op, không hoàn tiền cho vé đã cấp.'],
      ['Unique constraint nào chứng minh không có hai booking hợp lệ cho một ghế?', 'Ranh giới bằng thời điểm expires_at dùng < hay ≤, và vì sao?', 'Refund API timeout được retry an toàn như thế nào?'],
      [order('reserve-before-pay','reserve','pay','Giữ chỗ trước khi yêu cầu payment','Cần reservation_id và trạng thái HELD đã lưu trước khi tạo payment.'),order('confirm-before-ticket','confirm','ticket','Chỉ phát vé sau commit xác nhận','Payment thành công chưa đủ để kết luận ghế vẫn thuộc reservation.')]),
    exercise('usecase','Phạm vi hệ thống đặt vé','Chỉ mô tả mục tiêu người dùng và dịch vụ bên ngoài; worker hết hạn là cơ chế nội bộ.',
      [['buyer','Người mua vé','actor'],['psp','PSP','actor'],['support','Nhân viên hỗ trợ','actor'],['hold','Giữ chỗ','usecase'],['buy','Mua vé','usecase'],['check','Kiểm tra quyền giữ chỗ','usecase'],['result','Nhận kết quả payment','usecase'],['refund','Yêu cầu hoàn tiền','usecase'],['status','Tra cứu vé và refund','usecase']],
      [['buyer','hold','hold','Chọn ghế và giữ chỗ'],['buyer','buy','buy','Hoàn tất mua vé'],['buy','check','check','Xác minh reservation khi xác nhận','include'],['psp','result','result','Thông báo kết quả payment'],['refund','result','late-refund','[Reservation hết hạn] tạo refund','extend'],['buyer','status','status','Xem vé hoặc tiến độ refund'],['support','status','support','Tra cứu để hỗ trợ người mua']],[],
      ['Ranh giới là hệ thống đặt vé. PSP là actor; expiry worker và DB là nội bộ.', 'Giữ chỗ không phải thanh toán thành công. Mục tiêu Mua vé phải bao gồm kiểm tra quyền giữ chỗ.', 'Refund do payment trễ là mở rộng có điều kiện tại bước nhận kết quả; ghi rõ guard trong đặc tả.'],
      ['Tiền điều kiện cho Mua vé là gì, và nó có thể bị phá vỡ trong quá trình xử lý không?', 'Nhân viên hỗ trợ được nhìn thấy dữ liệu nào của người mua?', 'Đặt nhiều ghế cùng lúc cần nguyên tử toàn bộ hay chấp nhận một phần?']),
    exercise('state','Vòng đời một reservation','Mô hình reservation cụ thể, không trộn vòng đời ghế với vòng đời payment.',
      [['start','Tạo reservation','initial'],['held','HELD','state'],['confirmed','CONFIRMED','state'],['expired','EXPIRED','state'],['cancelled','CANCELLED','state'],['refund','REFUND_PENDING','state'],['refunded','REFUNDED','state'],['end','Đóng reservation','final']],
      [['start','held','reserve','Reserve thành công [ghế trống]'],['held','confirmed','confirm','Payment thành công [now < expiry, CAS thắng]'],['held','expired','expire','Timer [now ≥ expiry, CAS thắng]'],['held','cancelled','cancel','Người mua hủy [chưa confirm]'],['expired','refund','late-expired','Payment thành công sau expiry'],['cancelled','refund','late-cancelled','Payment thành công sau hủy'],['refund','refunded','refund-ok','PSP xác nhận refund'],['refunded','end','close-refund','Đóng reservation đã hoàn'],['confirmed','end','close-booked','Hoàn tất bàn giao vé']],[],
      ['HELD có các transition cạnh tranh với guard loại trừ nhau; database quyết định người thắng.', 'EXPIRED vẫn có thể nhận callback payment, nhưng chỉ chuyển sang xử lý hoàn tiền.', 'CONFIRMED không quay về HELD. Đóng reservation không đồng nghĩa đóng mọi quy trình refund hoặc ticket downstream.'],
      ['Nếu người mua hủy sau CONFIRMED, cần một aggregate/vòng đời riêng nào?', 'Callback trùng được xử lý như no-op hay transition tự thân?', 'Thanh toán thất bại có giải phóng reservation ngay hay cho retry đến TTL?'],
      [absent('no-revive','expired','confirmed','Không hồi sinh reservation hết hạn','Ghế có thể đã cấp lại. Payment muộn phải hoàn tiền thay vì lấy lại ghế.')]),
    exercise('activity','Xử lý callback cho ghế đã giữ','Phân biệt payment hợp lệ với quyền sở hữu reservation ở thời điểm xác nhận.',
      [['start','Nhận payment thành công','initial'],['verify','Xác minh PSP + reservation_id','task'],['cas','Transaction confirm có điều kiện','task'],['won','Confirm thành công?','decision'],['ticket','Ghi booking + outbox vé rồi commit','task'],['current','Đọc trạng thái hiện tại','task'],['already','Đã CONFIRMED cùng payment?','decision'],['refund','Tạo refund idempotent','task'],['ack','Trả ACK','final']],
      [['start','verify','verify','Kiểm tra kết quả payment'],['verify','cas','attempt','Thử HELD → CONFIRMED nếu chưa hết hạn'],['cas','won','result','Kiểm tra affected row'],['won','ticket','yes','[Thắng] tạo booking và outbox'],['ticket','ack','commit','Commit trước trả ACK'],['won','current','no','[Không thắng] đọc lại reservation','flow','conflict'],['current','already','classify','Đối chiếu booking và payment','flow','conflict'],['already','ack','duplicate','[Đã confirm cùng payment] no-op','flow','duplicate'],['already','refund','late','[Expired/cancelled] tạo hoàn tiền','flow','late'],['refund','ack','queued','Commit yêu cầu refund rồi ACK','flow','late']],
      [{id:'conflict',label:'CAS không cập nhật được'},{id:'duplicate',label:'Callback của payment đã confirm'},{id:'late',label:'Reservation hết hạn hoặc bị hủy'}],
      ['CAS thất bại không tự động có nghĩa reservation hết hạn: nó có thể đã được cùng callback xác nhận.', 'Chỉ nhánh expired/cancelled mới tạo refund. Callback trùng của payment đã booking phải ACK no-op.', 'Ghi booking/outbox và chuyển trạng thái phải cùng transaction.'],
      ['CAS thắng nhưng insert booking lỗi: transaction quay lui những gì?', 'Nếu payment_id khác với payment đã xác nhận thì xử lý duplicate charge thế nào?', 'Cần thêm guard nào nếu reservation đã bị thay đổi version?']),
  ],
};

const approval: AnalysisCase = {
  id: 'tenant-approval', title: 'Phê duyệt hoàn tiền giữa nhiều tenant', domain: 'SaaS · Authorization', level: 'Senior', minutes: 50,
  summary: 'Mô hình hóa nguyên tắc bốn mắt, cách ly tenant, kiểm soát phiên bản và audit.',
  context: 'SaaS quản lý hoàn tiền cho nhiều công ty. Nhân viên tạo đề nghị; quản lý khác người tạo có quyền approve hoặc reject trong tenant của mình. Một đề nghị chỉ được duyệt một lần. Hai quản lý có thể thao tác đồng thời. Sau khi duyệt, worker gọi PSP; lỗi thực thi không được làm mất quyết định và lịch sử audit.',
  artifacts:[
    {id:'policy',title:'Chính sách phê duyệt',body:'Requester và approver phải khác user_id. Actor chỉ được thao tác trong tenant đang có membership hợp lệ; role lấy từ server. Trạng thái hợp lệ để duyệt là PENDING và request.version phải khớp. Mọi quyết định lưu actor, tenant, version và reason trong audit.'},
    {id:'request',title:'Ví dụ đề nghị RF-79',body:'tenant_id=tenant-blue\ncreator_id=u-17\nstatus=PENDING; version=3; amount=12.500.000 VND\nManager u-18 đọc version=3. Manager u-19 cũng đọc version=3.\nCả hai gửi approve trong cùng 50 ms; user u-17 thử approve chính đề nghị của mình.'},
    {id:'incident',title:'Báo cáo lỗi cần tránh',body:'Một API cũ chỉ kiểm tra role=manager và truy vấn request theo id; manager tenant-red xem được RF-79. Một bản khác cập nhật APPROVED rồi mới insert audit; khi audit lỗi, quyết định tồn tại mà không có dấu vết. Worker PSP có thể giao lại cùng một tác vụ.'},
  ],
  constraints:['Mọi lần đọc và ghi đều giới hạn theo tenant membership phía server.', 'Không cho người tạo tự duyệt dù đang có role manager.', 'Decision, audit và outbox nằm trong cùng transaction.', 'Worker thực thi dùng refund request id làm idempotency key; retry không tạo quyết định mới.'],
  exercises:[
    exercise('sequence','Approve có quyền và chống ghi đè','Thể hiện kiểm tra quyền trước ghi dữ liệu, sau đó CAS và audit atomic.',
      [['manager','Quản lý','actor'],['api','Approval API','service'],['policy','Policy service','service'],['db','Tenant DB','database'],['worker','Refund worker','service'],['psp','PSP','external']],
      [['manager','api','approve','Approve request + expected_version'],['api','db','load','Đọc request trong tenant scope'],['api','policy','authorize','Kiểm tra membership, role và khác creator'],['api','db','decision','CAS PENDING/version + decision + audit + outbox'],['api','manager','accepted','Trả quyết định đã commit','return'],['worker','db','claim','Claim outbox của quyết định đã commit'],['worker','psp','execute','Refund với request_id làm key'],['api','manager','forbidden','403 khi không đủ quyền','return','denied'],['api','manager','stale','409 khi version không còn khớp','return','conflict']],
      [{id:'denied',label:'Không đủ quyền / tự duyệt'},{id:'conflict',label:'Quản lý khác đã quyết định'}],
      ['Đọc theo tenant scope giúp tránh rò rỉ cả dữ liệu lẫn sự tồn tại của đề nghị ngoài phạm vi.', 'Không lấy role hoặc creator_id do client gửi làm bằng chứng. Policy dựa trên dữ liệu server.', 'CAS, audit và outbox là một transaction; trả kết quả chỉ sau commit. PSP chạy sau quyết định bằng key ổn định.'],
      ['Chọn 403 hay 404 cho id ngoài tenant để cân bằng trải nghiệm và lộ thông tin?', 'Nếu membership bị thu hồi giữa authorize và commit, cần bảo vệ nào theo mức rủi ro?', 'Phân biệt PSP execution failed với approval rejected trong API ra sao?'],
      [order('auth-first','authorize','decision','Kiểm tra quyền trước quyết định','Không ghi APPROVED hoặc audit quyết định thành công trước khi kiểm tra đầy đủ quyền.'),order('commit-first','decision','accepted','Trả quyết định sau commit','Phản hồi thành công phải tương ứng quyết định và audit đã bền vững.')]),
    exercise('usecase','Vai trò và nguyên tắc bốn mắt','Tách mục tiêu tạo đề nghị, quyết định, thực thi và tra cứu audit trong ranh giới SaaS.',
      [['requester','Người đề nghị','actor'],['manager','Người phê duyệt','actor'],['auditor','Kiểm toán viên','actor'],['psp','PSP','actor'],['create','Tạo đề nghị hoàn tiền','usecase'],['approve','Phê duyệt đề nghị','usecase'],['reject','Từ chối đề nghị','usecase'],['authorize','Kiểm tra quyền và nguyên tắc bốn mắt','usecase'],['audit','Tra cứu lịch sử quyết định','usecase'],['execute','Thực thi hoàn tiền đã duyệt','usecase']],
      [['requester','create','create','Gửi đề nghị'],['manager','approve','approve','Duyệt đề nghị'],['manager','reject','reject','Từ chối có lý do'],['approve','authorize','authorize-approve','Kiểm tra quyền khi approve','include'],['reject','authorize','authorize-reject','Kiểm tra quyền khi reject','include'],['auditor','audit','audit','Xem lịch sử trong tenant scope'],['psp','execute','execute','Nhận lệnh và trả kết quả hoàn tiền']],[],
      ['Hai actor có thể do cùng một người đảm nhiệm ở những đề nghị khác nhau, nhưng không được tự duyệt đề nghị của mình.', 'include dùng lại hành vi kiểm tra quyền bắt buộc ở cả approve và reject.', 'PSP là actor hỗ trợ cho mục tiêu thực thi. Worker không phải actor nếu nằm trong ranh giới hệ thống.'],
      ['Viết tiền điều kiện và hậu điều kiện của approve khi người duyệt đồng thời là creator.', 'Kiểm toán viên có được gọi PSP hay thay đổi quyết định không?', 'Cần thêm mục tiêu nào cho yêu cầu hủy đề nghị trước khi có quyết định?']),
    exercise('state','Quyết định khác với thực thi','Biểu diễn vòng đời đề nghị; không biến lỗi PSP thành quyết định bị từ chối.',
      [['start','Bắt đầu','initial'],['draft','DRAFT','state'],['pending','PENDING','state'],['approved','APPROVED','state'],['rejected','REJECTED','state'],['cancelled','CANCELLED','state'],['executed','EXECUTED','state'],['end','Đóng đề nghị','final']],
      [['start','draft','create','Tạo bản nháp'],['draft','pending','submit','Gửi duyệt [dữ liệu hợp lệ]'],['pending','approved','approve','Approve [đủ quyền, khác creator, CAS thắng]'],['pending','rejected','reject','Reject [đủ quyền, có reason, CAS thắng]'],['rejected','draft','revise','Sửa đề nghị [tạo version mới]'],['pending','cancelled','cancel','Creator hủy [CAS thắng]'],['approved','executed','execute','PSP xác nhận hoàn tiền thành công'],['executed','end','close','Đóng đề nghị đã thực thi'],['cancelled','end','close-cancel','Đóng đề nghị đã hủy']],[],
      ['APPROVED ghi nhận quyết định bền vững; PSP lỗi tạm thời vẫn giữ APPROVED và lưu execution attempt riêng.', 'Approve, reject và cancel tranh từ PENDING bằng version; chỉ một transition thắng.', 'Đề nghị bị reject có thể sửa và gửi lại với version mới để giữ lịch sử quyết định trước.'],
      ['Khi sửa số tiền sau reject, request id hay version nào làm PSP idempotency key?', 'Có cho revoke sau APPROVED không? Nếu có, phải mô hình race với PSP thế nào?', 'Trạng thái UNKNOWN của PSP nên nằm ở thực thể nào?'],
      [absent('no-unapprove','approved','rejected','Không đổi APPROVED thành REJECTED khi PSP lỗi','Lỗi thực thi không xóa hay đảo quyết định của người phê duyệt; cần attempt và chính sách xử lý riêng.')]),
    exercise('activity','Một request approve hoàn chỉnh','Làm rõ đường bị từ chối quyền và đường conflict với request đã được quyết định.',
      [['start','Nhận lệnh approve','initial'],['load','Đọc đề nghị theo tenant scope','task'],['allowed','Đủ quyền và khác creator?','decision'],['deny','Trả lỗi quyền / không tìm thấy','task'],['cas','CAS PENDING và expected_version','task'],['changed','Có đúng một hàng cập nhật?','decision'],['audit','Ghi audit + outbox và commit','task'],['conflict','Rollback và trả conflict','task'],['end','Kết thúc request','final']],
      [['start','load','load','Lấy dữ liệu trong tenant'],['load','allowed','policy','Kiểm tra membership + role + creator'],['allowed','deny','denied','[Không đủ điều kiện] không ghi quyết định','flow','denied'],['deny','end','deny-end','Kết thúc với lỗi quyền','flow','denied'],['allowed','cas','allowed','[Đủ điều kiện] thử quyết định'],['cas','changed','count','Kiểm tra affected row'],['changed','audit','won','[Một hàng] ghi đầy đủ trong transaction'],['audit','end','success','Commit rồi trả thành công'],['changed','conflict','lost','[Không hàng] version/status đã đổi','flow','conflict'],['conflict','end','conflict-end','Trả 409 để client tải lại','flow','conflict']],
      [{id:'denied',label:'Không đủ quyền'},{id:'conflict',label:'Quyết định đã thay đổi'}],
      ['Đường bị từ chối không được đi qua bước ghi decision.', 'Giữ transaction qua update decision và insert audit/outbox; insert lỗi thì rollback toàn bộ.', 'Conflict là dữ kiện nghiệp vụ để UI tải lại, không tự retry approve với version mới.'],
      ['Nếu tự động retry bằng version mới, người dùng đã thực sự đồng ý với dữ liệu mới chưa?', 'Giới hạn reason và làm sạch dữ liệu audit như thế nào?', 'Vẽ thêm đường ghi audit thất bại: phản hồi và rollback phải ra sao?']),
  ],
};

const imports: AnalysisCase = {
  id: 'resumable-import', title: 'Import 100.000 dòng bị chạy lại', domain: 'Data pipeline · Jobs', level: 'Middle', minutes: 50,
  summary: 'Thiết kế tác vụ nền có checkpoint, lỗi từng dòng, gửi lặp và khả năng tiếp tục.',
  context: 'Khách hàng nhập danh mục sản phẩm bằng CSV 100.000 dòng. API chỉ tạo job; worker xử lý mỗi chunk 500 dòng. Queue giao ít nhất một lần, worker có thể chết sau commit nhưng trước ACK. Sản phẩm được upsert theo (tenant_id, external_sku). Dòng không hợp lệ phải có báo cáo riêng và không ngăn các dòng hợp lệ.',
  artifacts:[
    {id:'trace',title:'Log worker bị dừng',body:'job=j-44 file_hash=sha256:8c7… chunk=12 rows=6001..6500\nTX: upsert 492 products; insert 8 row_errors; checkpoint=6500; COMMIT\nprocess terminated before queue ACK\nQueue redelivers job=j-44; next worker starts'},
    {id:'contract',title:'Hợp đồng API và dữ liệu',body:'POST /imports {object_key, sha256, idempotency_key}\nObject được seal bất biến trước khi tạo job; API kiểm tra object thuộc tenant. Cùng tenant + idempotency_key + file hash trả cùng job; key cũ kèm hash khác trả conflict. GET /imports/:id trả counters và URL báo cáo lỗi.'},
    {id:'rules',title:'Yêu cầu vận hành',body:'Không giữ request HTTP đến khi xử lý hết. Counters cộng đúng một lần cho mỗi chunk đã commit. Checkpoint, sản phẩm và lỗi từng dòng ghi cùng transaction. Job xong có lỗi dòng là COMPLETED_WITH_ERRORS, không phải FAILED. Hỗ trợ cancel ở ranh giới chunk.'},
  ],
  constraints:['Không tải toàn bộ CSV vào bộ nhớ; đọc streaming từ object bất biến.', 'Queue và outbox có thể giao lặp; mỗi chunk có khóa (job_id, chunk_index).', 'Thông điệp chạy cả job: chỉ ACK khi job kết thúc; checkpoint từng chunk cho phép phục hồi trước ACK.', 'Mọi truy cập object, job và row error đều giới hạn tenant.'],
  exercises:[
    exercise('sequence','Từ HTTP 202 đến chunk commit','Thể hiện job bền vững, outbox và worker tiếp tục sau crash ở ranh giới chunk.',
      [['client','Khách hàng','actor'],['api','Import API','service'],['db','Job & Product DB','database'],['publisher','Outbox publisher','service'],['queue','Job queue','external'],['worker','Import worker','service'],['object','Object storage','external']],
      [['client','api','submit','Tạo import với file hash và key'],['api','db','create','Transaction: job + outbox theo unique key'],['api','client','accepted','202 + job_id sau commit','return'],['publisher','db','poll','Đọc outbox chưa gửi'],['publisher','queue','publish','Phát job_id','async'],['queue','worker','deliver','Giao job ít nhất một lần','async'],['worker','object','read','Stream file bất biến từ checkpoint'],['worker','db','chunk','Lặp từng chunk: commit products + row_errors + checkpoint'],['worker','queue','ack','ACK sau khi mọi chunk và kết quả job đã commit','return'],['worker','db','resume','Đọc checkpoint và bỏ chunk đã commit','sync','redelivery']],
      [{id:'redelivery',label:'Worker chết trước ACK / queue giao lại'}],
      ['API trả 202 cho job đã bền vững, không khẳng định import đã thành công.', 'Outbox publisher có thể phát lặp; worker phải dùng checkpoint và chunk key để không cộng counters hai lần.', 'Không ACK trước commit; crash sau commit được khôi phục bằng checkpoint và khóa chunk.'],
      ['Worker lease hết hạn trong khi worker cũ vẫn chạy: fencing/CAS ngăn double writer thế nào?', 'Nếu object bị thay nội dung sau khi tạo job, checkpoint byte/row còn an toàn không?', 'Khi SKU lặp trong cùng file, quy tắc first-write hay last-write được xác định ra sao?'],
      [order('persist-first','create','accepted','Tạo job trước khi trả 202','Client phải tra cứu được job sau khi API chấp nhận.'),order('commit-before-ack','chunk','ack','Commit trước ACK','Nếu ACK trước commit, crash có thể làm mất vĩnh viễn một chunk.')]),
    exercise('usecase','Mục tiêu import và báo cáo lỗi','Lấy ranh giới là dịch vụ import; tách actor khách hàng, vận hành và storage.',
      [['customer','Khách hàng của tenant','actor'],['ops','Nhân viên vận hành','actor'],['storage','Object storage','actor'],['create','Tạo tác vụ import','usecase'],['scope','Xác minh tenant và object','usecase'],['status','Theo dõi tiến độ import','usecase'],['report','Tải báo cáo dòng lỗi','usecase'],['retry','Tiếp tục job lỗi tạm thời','usecase'],['read','Đọc tệp đã seal','usecase']],
      [['customer','create','create','Gửi tác vụ import'],['create','scope','authorize','Xác minh quyền đối với tệp','include'],['customer','status','status','Theo dõi job của tenant'],['customer','report','report','Lấy danh sách dòng lỗi'],['ops','retry','retry','Yêu cầu tiếp tục sau lỗi hạ tầng'],['storage','read','read','Cung cấp nội dung tệp bất biến'],['report','status','optional-report','[Có dòng lỗi] bổ sung tại bước xem kết quả','extend']],[],
      ['Khách hàng quan tâm kết quả và lỗi từng dòng; queue ACK là cơ chế nội bộ, không phải mục tiêu nghiệp vụ.', 'Báo cáo lỗi là phần mở rộng khi xem kết quả có dòng lỗi. Bản thân API download vẫn có đặc tả quyền độc lập.', 'Ops tiếp tục lỗi hạ tầng, không xóa row errors hoặc đổi dữ liệu người dùng mà không có thao tác riêng.'],
      ['Tải báo cáo bằng signed URL cần TTL và tenant scope như thế nào?', 'Nếu người dùng muốn sửa CSV rồi import lại, đó là resume hay job mới?', 'Ai có quyền cancel và hành vi đó ảnh hưởng dữ liệu đã commit ra sao?']),
    exercise('state','Job lỗi hạ tầng khác với lỗi dữ liệu','Mô hình job có thể tiếp tục và hai kiểu kết thúc thành công.',
      [['start','Tạo job','initial'],['queued','QUEUED','state'],['running','RUNNING','state'],['retry','RETRY_WAIT','state'],['complete','COMPLETED','state'],['partial','COMPLETED_WITH_ERRORS','state'],['cancelled','CANCELLED','state'],['end','Kết thúc job','final']],
      [['start','queued','create','File được xác minh, job đã commit'],['queued','running','claim','Worker claim lease thành công'],['running','retry','transient','Lỗi hạ tầng tạm thời / lease hết hạn được phát hiện'],['retry','running','resume','Backoff xong, claim lại từ checkpoint'],['running','complete','done','EOF [row_errors = 0]'],['running','partial','partial','EOF [row_errors > 0]'],['running','cancelled','cancel','Cancel [tại ranh giới chunk]'],['complete','end','close','Đóng job không có lỗi dòng'],['partial','end','close-errors','Đóng job có báo cáo lỗi'],['cancelled','end','close-cancel','Đóng job, giữ dữ liệu đã commit']],[],
      ['Một dòng sai không biến cả job thành lỗi hạ tầng; tiếp tục các dòng còn lại và tổng hợp row_errors.', 'RETRY_WAIT giữ checkpoint; resume không bắt đầu lại bộ đếm từ đầu.', 'Cancel ngăn chunk mới và giữ chunk đã commit theo chính sách trong hồ sơ. Không hứa rollback toàn file.'],
      ['Thêm trạng thái FAILED khi vượt retry budget: ai có quyền resume và cần bảo toàn dữ kiện gì?', 'Cancel khi đang RETRY_WAIT hoặc QUEUED nên bổ sung transition nào?', 'Lease recovery dùng DB clock và version ra sao để tránh hai worker cùng claim?']),
    exercise('activity','Một chunk xử lý đúng một lần về hiệu ứng','Thiết kế nhánh chunk đã commit và xử lý dữ liệu hợp lệ/không hợp lệ trong cùng checkpoint.',
      [['start','Job loop gọi xử lý chunk','initial'],['seen','Chunk đã commit?','decision'],['parse','Parse và validate từng dòng','task'],['valid','Dòng hợp lệ?','decision'],['upsert','Ghi sản phẩm trong transaction','task'],['error','Ghi row_error trong transaction','task'],['join','Hoàn tất mọi dòng của chunk','task'],['commit','Commit checkpoint + counters + chunk key','task'],['ack','Trả kết quả chunk','final']],
      [['start','seen','dedup','Kiểm tra unique job_id + chunk_index'],['seen','ack','seen','[Đã commit] trả kết quả nội bộ, không áp dụng lại','flow','duplicate'],['seen','parse','new','[Chưa commit] mở transaction'],['parse','valid','validate','Phân loại mỗi dòng'],['valid','upsert','valid','[Hợp lệ] upsert theo tenant + SKU'],['valid','error','invalid','[Không hợp lệ] lưu lỗi có row number','flow','invalid'],['upsert','join','next-valid','Tiếp tục đến hết chunk'],['error','join','next-error','Tiếp tục sau dòng lỗi','flow','invalid'],['join','commit','commit','Ghi đủ các hiệu ứng và checkpoint'],['commit','ack','ack','Trả kết quả nội bộ sau commit; chưa ACK job']],
      [{id:'duplicate',label:'Chunk đã có bản ghi commit'},{id:'invalid',label:'Dòng không hợp lệ'}],
      ['Đây là lời gọi nội bộ từ vòng lặp của job, không phải một message queue riêng cho từng chunk. Trả kết quả để job loop chạy chunk tiếp theo; chỉ ACK queue sau khi job kết thúc.', 'Nút hoàn tất mọi dòng diễn tả bước xử lý lặp cho cả chunk; không phải fork/join chạy song song.', 'Unique chunk key và transaction bảo vệ race: hai worker cùng đọc chưa commit không được cùng cộng counters.', 'Nếu crash trước commit, rollback cả dữ liệu, row errors, checkpoint và counters; queue giao lại job để tiếp tục từ checkpoint.'],
      ['Parse error làm mất khả năng xác định ranh giới dòng nên là row error hay lỗi job?', 'Hai chunk chứa cùng SKU cần chính sách ordering nào?', 'Bổ sung đường commit thất bại: checkpoint nào còn hiệu lực, lời gọi chunk trả gì và job loop có được ACK queue không?']),
  ],
};

// The published cases remain usable while an additional catalogue is authored.
export const CORE_CASES: AnalysisCase[] = [checkout, booking, approval, imports, ...EXPANDED_CASES, ...OPERATION_CASES];
export const SCENARIO_VARIANTS = [...COMMERCE_VARIANTS, ...OPERATIONS_VARIANTS, ...PLATFORM_VARIANTS, ...DATA_VARIANTS];
export const CASES: AnalysisCase[] = [...CORE_CASES, ...SCENARIO_VARIANTS.map((variant) => {
  const base = CORE_CASES.find((c) => c.id === variant.baseId);
  if (!base) throw new Error(`Unknown analysis family: ${variant.baseId}`);
  return expandScenario(base, variant);
})];
export const caseById = (id: string): AnalysisCase | undefined => CASES.find(c => c.id === id);
