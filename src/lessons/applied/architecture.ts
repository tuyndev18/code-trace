import type { AppliedCase, CaseAssessment, CaseInputs } from './types';
import { finite, queueEstimate } from './types';

type Seed = {
  id: string; level: 'Middle' | 'Senior'; title: string; short: string;
  context: string; invariant: string; assumptions: string[];
  systems: AppliedCase['systems']; evidence: [string, string, string]; diagnosis: string;
  strategies: [string, string, string]; recommended: 0 | 1 | 2;
  sql: string; actions: [string, string, string]; fault: string; rollback: string;
  verification: [string, string, string]; followUp: string;
  assess: (i: CaseInputs) => CaseAssessment;
  review: AppliedCase['review']; estimate: AppliedCase['estimate'];
  signals: AppliedCase['signals']; references: AppliedCase['references'];
};
const pg = { title: 'PostgreSQL: concurrency and transactions', url: 'https://www.postgresql.org/docs/16/transaction-iso.html' };
const idem = { title: 'AWS Builders Library: idempotent APIs', url: 'https://aws.amazon.com/builders-library/making-retries-safe-with-idempotent-APIs/' };
const kafka = { title: 'Apache Kafka: replication and delivery guarantees', url: 'https://kafka.apache.org/40/design/design/' };
const grpc = { title: 'gRPC: deadlines and cancellation', url: 'https://grpc.io/docs/guides/deadlines/' };
const locks = { title: 'Redis: distributed locks and fencing', url: 'https://redis.io/docs/latest/develop/clients/patterns/distributed-locks/' };
const facts = (a: string, b: string, x: string, y: string): AppliedCase['signals'] => [
  { text: a, correct: true, why: 'Đây là điều kiện cần kiểm ở đúng ranh giới được mô tả trong ca này.' },
  { text: b, correct: true, why: 'Đối chiếu cả đường thành công và tình huống lỗi theo giả định của bài.' },
  { text: x, correct: false, why: 'Biện pháp này không đóng khe hở về quyền sở hữu, thứ tự hoặc tác dụng phụ của ca này.' },
  { text: y, correct: false, why: 'Chỉ thay đổi tải hay tín hiệu bề ngoài không thiết lập bảo đảm nghiệp vụ cần có.' },
];
const review = (prompt: string, source: string, line: number, why: string, explain: string): AppliedCase['review'] => ({
  prompt, lines: source.split('\n'), bugs: [{ line, why }], explain,
});
const flow = (i: CaseInputs, rate: number, capacity: [number, number, number], unsafeFault: boolean[], extra = 0): CaseAssessment => {
  const cap = capacity[i.strategy] * (i.fault ? 0.6 : 1);
  const q = queueEstimate(rate * i.load, cap);
  const holds = !(i.fault && unsafeFault[i.strategy]);
  return { metrics: [
    { label: 'Tải vào', value: finite(rate * i.load), unit: '/s' },
    { label: 'Tồn sau 60 giây', value: q.backlog, unit: 'việc', target: rate * 5 },
    { label: 'Chờ cuối cửa sổ', value: q.wait, unit: 's', target: 5 },
    { label: 'Tác động sai do lỗi', value: holds ? 0 : Math.ceil(rate * i.load * (1 + extra)), unit: 'việc', target: 0 },
  ], invariantHolds: holds, outcome: `Trong mô hình: công suất ${finite(cap)}/s, tồn ${q.backlog} việc sau 60s. ${holds ? 'Giao thức giữ được bất biến trong lỗi đã chọn.' : 'Lượt cũ hoặc tác dụng phụ không được chặn; bất biến bị vi phạm.'} Tồn và thời gian chờ được đánh giá riêng với tính đúng.` };
};
function make(seed: Seed, index: number): AppliedCase {
  const source = seed.sql.trim();
  const lines = source.split('\n');
  return {
    ...seed, order: 1075 + index, group: 'architecture', summary: seed.diagnosis,
    assumptions: seed.id === 'arch-retry-budget-graph' ? seed.assumptions : [
      ...seed.assumptions,
      'Mô hình sự cố giả định phương án thiếu gate làm sai một giây lưu lượng: số tác động sai = rate × load. Đây là độ lớn đặt cho bài tập, không phải tỉ lệ lỗi đo ngoài production; phương án có gate giữ bất biến, còn công suất và hàng đợi được đánh giá riêng.',
      ...(seed.assumptions.some(a => a.includes('60%')) ? [] : ['Khi tiêm lỗi, mô hình giảm công suất của mỗi phương án còn 60% công suất đã nêu; đây là giả định để thử khả năng chịu tải.']),
    ],
    evidence: seed.evidence.map((s) => {
      const [source, observation, interpretation] = s.split('|'); return { source, observation, interpretation };
    }) as AppliedCase['evidence'],
    strategies: seed.strategies.map(s => {
      const [name, mechanism, tradeoff] = s.split('|'); return { name, mechanism, tradeoff };
    }) as AppliedCase['strategies'],
    code: [{ name: 'runbook.sql', lang: 'sql', source, caption: 'SQL chẩn đoán và giao thức trên schema của tình huống; chạy trên môi trường thử trước' }],
    runbook: seed.actions.map((s, i) => ({
      title: ['Xác nhận trạng thái', 'Thực hiện thay đổi có điều kiện', 'Đối chiếu kết quả'][i], note: s,
      code: `runbook.sql:${Math.min(lines.length, i * Math.ceil(lines.length / 3) + 1)}-${Math.min(lines.length, (i + 1) * Math.ceil(lines.length / 3))}`,
    })) as AppliedCase['runbook'],
  };
}

const seeds: Seed[] = [
  {
    id: 'arch-outbox-aggregate-order', level: 'Middle', title: 'Outbox nhiều relay: đơn hàng bị phát ngược phiên bản', short: 'Outbox sai thứ tự',
    context: 'Hai relay cùng đọc outbox của order 81. Relay giữ bản v7 bị chậm; v8 được phát trước. Consumer ghi trạng thái từ payload và làm đơn đã giao quay lại đang chuẩn bị.',
    invariant: 'Phiên bản đã áp dụng của một order không giảm; không bỏ một sự kiện delta cần thiết chỉ vì thấy phiên bản lớn hơn.',
    assumptions: ["800 sự kiện/s; cửa sổ tải 60 s.", 'Công suất ba phương án 1400/900/1800 sự kiện/s; lỗi làm công suất còn 60%.', 'Payload là snapshot đầy đủ; nếu dùng delta phải buffer gap và replay, không chỉ bỏ version thấp.'],
    systems: ['Order DB', 'Outbox relay', 'Kafka partition', 'Projection'],
    evidence: ['Outbox|v7 chưa published, v8 đã published|SKIP LOCKED chia hàng nhưng không tự xếp thứ tự theo aggregate.', 'Consumer log|applied_version 8 rồi 7|Arrival order không còn là business order.', 'Kafka key|Cả hai dùng order_id|Cùng partition chỉ giữ thứ tự publish, không sửa thứ tự từ relay.'],
    diagnosis: 'Xếp thứ tự nguồn theo aggregate hoặc áp snapshot bằng version CAS; delta cần nhận biết version gap.',
    strategies: ['Ghi theo thứ tự đến|Upsert mọi payload nhận được.|Đơn giản nhưng snapshot cũ ghi đè mới.', 'CAS snapshot theo version|Chỉ UPDATE nếu incoming_version lớn hơn bản đã lưu.|Giữ trạng thái mới; không dùng quy tắc này để bỏ delta.', 'Một writer theo aggregate|Phân công relay/partition theo order_id và kiểm version ở consumer.|Thêm điều phối và có hot aggregate.'], recommended: 1,
    sql: `SELECT aggregate_id, version, published_at FROM outbox WHERE aggregate_id=81 ORDER BY version;
BEGIN;
UPDATE order_projection SET status=$2, version=$3 WHERE order_id=$1 AND version<$3;
COMMIT;
SELECT order_id, version FROM order_projection WHERE order_id=81;
SELECT aggregate_id, count(*) FROM outbox WHERE published_at IS NULL GROUP BY 1;`,
    actions: ['Lưu trace v7/v8 và xác nhận payload là snapshot.', 'Áp điều kiện version trong cùng câu UPDATE; lỗi tạm thời phải retry.', 'Phát lại v8 rồi v7, xác nhận projection vẫn v8; thử delta thiếu v7 bằng cơ chế gap riêng.'],
    fault: 'Relay v7 pause rồi tỉnh lại sau khi v8 đã được áp dụng.', rollback: 'Dừng relay lỗi; rebuild projection từ log theo version. Không hạ version để làm dashboard có vẻ khớp.',
    verification: ['Phát đảo hai snapshot, version không giảm.', 'Crash sau commit trước ACK rồi phát lại không đổi kết quả.', 'Đo lag riêng theo aggregate để phát hiện hot key.'], followUp: 'Đổi payload từ snapshot thành cộng/trừ tiền; thêm buffer gap và chứng minh không được bỏ v7.',
    assess: i => flow(i, 800, [1400, 900, 1800], [true, false, false]),
    review: review('Projection nhận snapshot có version. Chọn dòng làm trạng thái có thể quay lui.', 'BEGIN;\nSELECT version FROM order_projection WHERE order_id=$1;\nUPDATE order_projection SET status=$2, version=$3 WHERE order_id=$1;\nINSERT INTO projection_audit(order_id) VALUES ($1);\nCOMMIT;\nSELECT version FROM order_projection WHERE order_id=$1;', 3, 'Không so version trong thao tác ghi; lần đọc trước không ngăn relay khác.', 'Dùng UPDATE có điều kiện version; với delta thì cần áp theo chuỗi không mất gap.'),
    estimate: { prompt: "800 event/s, consumer chỉ làm 600/s trong 60 s, hàng đợi ban đầu rỗng: tồn bao nhiêu event?", answer: 12000, unit: 'event', solution: '(800−600)×60 = 12.000 event; đây là mô hình dòng đều.', tolerance: 1.05 },
    signals: facts('Kafka key đúng không tự sửa thứ tự phát từ hai relay.', 'Snapshot CAS và xử lý delta gap là hai hợp đồng khác nhau.', 'SKIP LOCKED bảo đảm version luôn được phát tăng dần.', 'Tăng partition tự động giữ thứ tự mọi order.'), references: [pg, kafka],
  },
  {
    id: 'arch-idempotency-long-window', level: 'Middle', title: 'Retry sau khi key hết hạn: bảo vệ thao tác sống nhiều ngày', short: 'Retry qua TTL',
    context: "Dịch vụ tạo hợp đồng lưu idempotency key 24 h, trong khi mobile có thể offline 72 h. Request cũ trở lại sau khi key bị dọn và tạo hợp đồng thứ hai.", invariant: 'Một ý định nghiệp vụ chỉ sinh một hợp đồng, kể cả retry đến sau TTL cache.',
    assumptions: ["100 thao tác/s, cửa sổ quan sát 60 s.", "Công suất 400/300/500 thao tác/s; lỗi còn 60%.", "Cache key 24 h nhưng retry tối đa 72 h; unique business operation được giữ cùng vòng đời hợp đồng."],
    systems: ['Mobile offline', 'API', 'Operation DB', 'Contract'],
    evidence: ["API log|Cùng operation_id trở lại sau 49 h|TTL 24 h không phủ cửa sổ retry.", 'DB|Hai contract_id cho cùng business intention|Key transport đã bị coi là ý định mới.', 'Cleanup|DELETE cả key processing|Một tác vụ đang chạy cũng mất dấu.'], diagnosis: 'Phân biệt TTL response cache với định danh nghiệp vụ bền và trạng thái UNKNOWN cần xác minh.',
    strategies: ['Dọn key rồi xử lý như mới|TTL cache quyết định toàn bộ dedupe.|Giới hạn RAM nhưng cho phép lặp qua TTL.', 'Unique operation bền|INSERT operation_id cùng contract trong transaction.|Cần chính sách lưu trữ theo nghiệp vụ.', 'Tra cứu trước retry muộn|Client hỏi operation status, server vẫn có unique operation.|Thêm API và luồng offline nhưng UX rõ hơn.'], recommended: 1,
    sql: `SELECT operation_id, count(*) FROM contracts GROUP BY 1 HAVING count(*)>1;
CREATE UNIQUE INDEX contracts_operation_id ON contracts(operation_id);
INSERT INTO contracts(operation_id, customer_id) VALUES ($1,$2) ON CONFLICT (operation_id) DO NOTHING;
SELECT id, status FROM contracts WHERE operation_id=$1;
DELETE FROM response_cache WHERE expires_at<now() AND status='completed';
SELECT operation_id FROM operations WHERE status='unknown';`,
    actions: ['Đo retry horizon thật và tách cache response khỏi registry operation.', 'Đặt unique trên business operation; không xóa processing/unknown để cho chạy lại mù.', 'Gửi request cũ sau TTL; lấy lại contract cũ hoặc trạng thái cần xác minh.'], fault: 'Mobile phát lại sau 49 giờ tính từ request đầu tiên; cache key đã bị dọn ở giờ thứ 24.', rollback: 'Ngừng cleanup registry; merge thủ công hợp đồng trùng qua luồng nghiệp vụ có audit, không DELETE lịch sử để che lỗi.',
    verification: ['Retry sau 24 h và 72 h vẫn cùng contract.', 'Key giống nhưng nội dung khác bị từ chối.', 'Crash quanh COMMIT rồi tra cứu theo operation_id.'], followUp: 'Thiết kế retention registry cho hợp đồng đã đóng mà vẫn trả được kết quả có nghĩa cho retry cũ.', assess: i => flow(i,100,[400,300,500],[true,false,false]),
    review: review('Dọn key cho tác vụ sống nhiều ngày: dòng nào có thể mở lại một thao tác đang chạy?', 'BEGIN;\nSELECT count(*) FROM operations WHERE status=\'processing\';\nDELETE FROM operations WHERE created_at<now()-interval \'24 h\';\nDELETE FROM response_cache WHERE expires_at<now();\nCOMMIT;\nSELECT count(*) FROM operations;',3,'Xóa cả processing/unknown và business identity chỉ dựa vào tuổi.','TTL cache không phải ranh giới định danh nghiệp vụ; tác vụ chưa rõ kết quả cần được tra cứu.'),
    estimate:{prompt:"100 thao tác/s, mỗi registry row    200 B, giữ 72 h: bao nhiêu GB thô (GB=10^9 B), chưa index/replica?",answer:5.184,unit:'GB',solution:"100×72×3600×200/10^9 = 5,184 GB.",tolerance:1.05}, signals:facts('TTL response cache có thể ngắn hơn vòng đời operation registry.', 'Retry muộn phải tra cứu kết quả trước khi tạo ý định mới.', 'Hết TTL chứng minh thao tác ban đầu không xảy ra.', 'Sinh key mới cho request cũ luôn an toàn.'),references:[idem,pg],
  },
  {
    id:'arch-warehouse-fencing',level:'Middle',title:'Worker kho hàng tỉnh lại sau khi mất lease',short:'Fencing ở kho hàng',
    context:"Worker A giữ lease xử lý lô xuất kho, bị pause 40 s. Lease 15 s hết, B nhận lô; A tỉnh lại và gửi lệnh xuất hàng cũ tới kho.",invariant:'Kho chỉ chấp nhận một lệnh xuất cho mỗi operation; owner cũ không được ghi đè quyết định mới.',
    assumptions:["40 lệnh/s, cửa sổ60 s; công suất120/80/100 lệnh/s.", "Lease 15 s, pause 40 s; token cấp từ authority bền tăng đơn điệu.", 'Fencing được kiểm nguyên tử tại DB/thiết bị nhận lệnh, không chỉ trong worker.'],systems:['Lease authority','Worker A/B','Warehouse API','Stock DB'],
    evidence:["Lease log|A token 41, B token 42|A vẫn có CPU dù quyền đã mất.", "Stock audit|Lệnh token 41 đến sau 42|Thứ tự network khác thứ tự owner.", 'Warehouse|Chỉ kiểm warehouse_id|Tài nguyên chưa thực thi fencing.'],diagnosis:'TTL giúp thu hồi quyền; fencing tại tài nguyên và unique operation mới chặn được side effect cũ.',
    strategies:['Chỉ tăng TTL|Cho worker nhiều thời gian hơn.|Giảm tần suất nhưng không loại pause dài.', 'Token tại tài nguyên|UPDATE chỉ chấp nhận epoch mới trong transaction, unique operation cho retry.|Mọi đường ghi phải đi qua gate.', 'Một hàng đợi theo kho|Tuần tự lệnh và vẫn kiểm operation_id.|Giảm tranh chấp, tăng chờ cho kho nóng.'],recommended:1,
    sql:`SELECT warehouse_id, max_epoch FROM warehouse_gate WHERE warehouse_id=$1;
BEGIN;
UPDATE warehouse_gate SET max_epoch=$2 WHERE warehouse_id=$1 AND max_epoch<=$2 RETURNING max_epoch;
-- Chỉ tiếp tục nếu trả 1 dòng; cùng transaction và cùng connection.
INSERT INTO shipments(operation_id, warehouse_id) VALUES ($3,$1) ON CONFLICT DO NOTHING;
COMMIT;`,actions:['Lấy token từ authority bền, ghi operation_id vào mọi lệnh.', 'Kho giữ gate và shipment cùng transaction; 0 dòng thì abort trước tác dụng phụ.', "Dừng A 40 s, cho B đổi token, rồi nhận lại A và xác nhận bị chặn."],fault:"Worker A pause 40 s vượt lease 15 s rồi tiếp tục gửi lệnh.",rollback:'Dừng worker không mang token; không đặt max_epoch lùi. Đối chiếu operation đã xuất trước khi retry.',verification:['Token cũ bị reject tại warehouse gate.', "Cùng operation retry không sinh shipment mới.", "Authority failover không cấp token nhỏ hơn lịch sử."],followUp:'Nếu máy xuất kho vật lý không hỗ trợ token/idempotency, định nghĩa trạng thái chờ xác minh và quy trình điều tra thay vì hứa exactly-once.',assess:i=>flow(i,40,[120,80,100],[true,false,false]),
    review:review('Gate fencing phải được kiểm ở đâu? Dòng nào còn cho owner cũ ghi?', 'BEGIN;\nSELECT max_epoch FROM warehouse_gate WHERE warehouse_id=$1;\nINSERT INTO shipments(operation_id,warehouse_id) VALUES ($2,$1);\nUPDATE warehouse_gate SET max_epoch=GREATEST(max_epoch,$3) WHERE warehouse_id=$1;\nCOMMIT;\nSELECT count(*) FROM shipments WHERE operation_id=$2;',3,'Tạo shipment trước khi nhận quyền từ gate; SELECT không tạo CAS.','Đặt conditional gate update và insert trong cùng transaction, kiểm affected rows và operation uniqueness.'),estimate:{prompt:"Pause 40 s, lease 15 s: owner cũ có thể tỉnh lại muộn hơn thời điểm hết lease bao nhiêu giây?",answer:25,unit:'s',solution:"40−15=25 s. Biết khoảng này không tự cưỡng bức worker dừng.",tolerance:1.02},signals:facts('Fencing cần được thực thi tại tài nguyên.', 'Idempotency và fencing giải quyết hai kiểu lặp khác nhau.', 'TTL tự gửi SIGKILL tới worker cũ.', "Nhả lock bằng DEL không cần kiểm chủ."),references:[locks,pg],
  },
  {
    id:'arch-retry-budget-graph',level:'Middle',title:'Retry budget xuyên chuỗi ba dịch vụ',short:'Ngân sách retry xuyên tầng',context:"Gateway, checkout và pricing đều thử tối đa 3 lần. Pricing chậm 200 ms, cả chuỗi tạo tối đa 27 lời gọi DB cho một request gốc.",invariant:'Tải retry vào DB nằm trong ngân sách, deadline gốc không được gia hạn qua từng hop.',assumptions:["500 request gốc/s; DB xử lý 2.000 lời gọi/s.", "Khi lỗi, ba tầng ×3 tạo 27 lời gọi; một tầng retry tối đa 3; budget giới hạn thêm 10% tải gốc.", "Mô hình 60 s, bỏ qua client retry ngoài hệ thống; phải đo riêng ở production."],systems:['Gateway','Checkout','Pricing','DB'],
    evidence:["Trace|Một root có 27 DB spans|Retry đang nhân theo tầng.", "DB metric|CPU cao nhưng goodput thấp|Nhiều việc không còn người chờ.", "Deadline|Mỗi hop tự tạo 3 s mới|Ngân sách thời gian bị hồi sinh."],diagnosis:'Chọn một tầng chịu retry, dùng budget và truyền deadline còn lại; shedding khi tải gốc đã vượt công suất.',strategies:["Retry ở mọi tầng|Mỗi tầng 3 lần.|Khuếch đại 27 lần.", "Một tầng retry|Tối đa 3 lần và truyền deadline.|Vẫn có thể ×3 khi phụ thuộc lỗi 100%.", "Budget 10% + shedding|Retry thêm tối đa 10%, chặn hàng đợi quá deadline.|Từ chối sớm một phần request để giữ goodput."],recommended:2,
    sql:`SELECT application_name, state, count(*) FROM pg_stat_activity GROUP BY 1,2;
SELECT queryid, calls, total_exec_time FROM pg_stat_statements ORDER BY calls DESC LIMIT 10;
SET statement_timeout='800ms';
SET lock_timeout='100ms';
SELECT pg_cancel_backend($1);
SELECT wait_event_type,count(*) FROM pg_stat_activity GROUP BY 1;`,actions:["Gắn root request ID để đếm số attempt, chụp trace trước khi cầm máu.", "Tắt retry ở tầng giữa và áp budget ở gateway; timeout DB là một phần deadline.", "Tăng tải có kiểm soát, đo retry/original và goodput thay vì chỉ QPS."],fault:"Pricing timeout hàng loạt, mọi tầng bắt đầu retry.",rollback:"Giữ kill switch retry; nếu goodput không phục hồi thì shed tải gốc và đợi queue rút, không bật lại 3 tầng cùng lúc.",verification:["DB attempt/root không vượt budget trung bình đã đặt.", "Deadline hết thì không phát attempt mới.", "Phụ thuộc hết lỗi thì queue về 0 và goodput phục hồi."],followUp:"Thêm SDK client retry bên ngoài và tính lại amplification; thử một root đã hết deadline nhưng DB còn chạy.",
    assess:i=>{const factor=i.fault?[27,3,1.1][i.strategy]:1;const rate=500*i.load*factor;const q=queueEstimate(rate,2000);return{metrics:[{label:"DB attempt",value:finite(rate),unit:'/s',target:2000},{label:"Hệ số khuếch đại",value:factor,unit:'×',target:1.1},{label:"Tồn sau 60 s",value:q.backlog,unit:'query',target:1000},{label:"Retry thêm",value:finite((factor-1)*100),unit:'%',target:10}],invariantHolds:factor<=1.1,outcome:`Tải DB ${finite(rate)}/s, hệ số ${factor}; tồn ${q.backlog} query. Budget không tạo thêm công suất nếu tải gốc đã quá 2.000/s.`};},
    review:review('Deadline gốc đang được truyền qua handler. Dòng nào làm sống lại ngân sách thời gian?', 'receive root_deadline\nremaining = root_deadline - now\nchild_deadline = now + 3 seconds\ncall pricing with child_deadline\nrecord attempt metric\nreturn result',3,"Mỗi hop đặt deadline 3 s mới thay vì ngân sách còn lại.","Dùng deadline gốc hoặc min(deadline gốc, ngưỡng hop), huỷ việc không cần và không retry quá hạn."),estimate:{prompt:"500 root/s,3 tầng mỗi tầng 3 attempt, khi mọi attempt lỗi: đáy nhận tối đa bao nhiêu call/s?",answer:13500,unit:'call/s',solution:"500×3³=13.500. Không nhầm 3 retry với 3 attempt.",tolerance:1.02},signals:facts("Cần đếm cả original và retry ở từng ranh giới.", "Budget không xử lý được tải gốc đã quá năng lực.", "Backoff tự giảm tổng số attempt khi không có deadline.", "Timeout ở client chứng minh DB đã dừng."),references:[grpc,{title:"AWS: timeouts, retries and backoff",url:'https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/'}],
  },
];

export const ARCHITECTURE_CASES: AppliedCase[] = seeds.map(make);
