import type { NumericItem, PracticeItem } from './types';

/**
 * Bài toán có tham số, không phải câu được nhân bản bằng cách đổi tên dịch vụ.
 * Mỗi mô hình có 4×4×4 bộ dữ kiện; ba góc kiểm tra: tính ngân sách, quyết định,
 * kiểm chứng giả định. Ranh giới an toàn thay đổi theo bộ dữ kiện.
 * ID dùng chỉ số cố định: chỉ thêm giá trị cuối trục, không sắp xếp lại trục đã phát hành.
 */
type Field = NumericItem['fields'][number];
export interface ModelAnswer {
  data: string;
  fields: Field[];
  pass: boolean;
  accept: string;
  reject: string;
  reason: string;
  invariant: string;
  trap: string;
}
export interface PracticeModel {
  id: string;
  phase: string;
  lesson: string;
  title: string;
  axes: [number[], number[], number[]];
  solve: (a: number, b: number, c: number) => ModelAnswer;
}
const discreteUnits=new Set(['connection','IP','segment','bucket','row','code point','replica','request','job','write','record','byte','consumer','core','đơn vị']);
const f = (label: string, answer: number, unit: string, explain: string): Field => {
  const exact=Number.isInteger(answer)&&discreteUnits.has(unit);
  return {label,answer,unit,explain,relative:exact?0:.01,absolute:exact?0:.01};
};
const n = (v: number) => v.toLocaleString('vi-VN', { maximumFractionDigits: 5 });
const row = (data: string, fields: Field[], pass: boolean, accept: string, reject: string, reason: string, invariant: string, trap: string): ModelAnswer => ({ data, fields, pass, accept, reject, reason, invariant, trap });

export const MODELS: PracticeModel[] = [
  { id: 'worker-pool', phase: 'runtime-deep', lesson: 'threads-sync', title: 'Ngân sách worker cho API đồng bộ', axes: [[100, 400, 900, 1600], [20, 50, 100, 160], [4, 8, 16, 32]], solve(a,b,c) {
    const load=a*b/1000, u=load/c*100;
    return row(`API nhận ${a} req/s; mỗi request giữ một worker trung bình ${b} ms; có ${c} worker. Giả định ổn định, thời gian giữ worker gồm cả I/O; mục tiêu sử dụng ≤70%.`, [f('Số worker bận trung bình',load,'worker',`L = λW = ${a} × ${b}/1000.`),f('Mức sử dụng worker',u,'%',`ρ = L/${c} × 100.`)],u<=70,'Giữ cấu hình vì còn trong ngưỡng sử dụng 70%; tiếp tục kiểm tra tail latency.','Cần giảm thời gian giữ worker hoặc tăng năng lực có kiểm soát trước khi đạt mục tiêu.',`Mức sử dụng là ${n(u)}%; ngưỡng 70% là ngân sách của đề, không phải định luật về p99.`,'Little’s Law cần số trung bình của cùng ranh giới hệ thống và khoảng đo ổn định.','CPU rảnh chứng minh không có nghẽn worker.');
  }},
  { id: 'db-pool', phase: 'data-advanced', lesson: 'connection-pool', title: 'Pool kết nối khi autoscale', axes: [[2,4,8,16],[8,16,32,64],[100,150,250,400]], solve(a,b,c) {
    const used=a*b, budget=c-20;
    return row(`${a} pod, mỗi pod có pool tối đa ${b}. DB cho ${c} kết nối, phải giữ riêng 20 cho quản trị và tác vụ khác. Xét trường hợp mọi pool mở đầy; chưa tính rolling surge.`,[f('Kết nối tối đa của ứng dụng',used,'connection',`${a} × ${b}.`),f('Pool tối đa mỗi pod theo ngân sách',Math.floor(budget/a),'connection',`floor((${c} − 20)/${a}).`)],used<=budget,'Pool hiện tại nằm trong ngân sách kết nối đã giữ dự phòng.','Giới hạn pool hoặc số pod; thêm pod với cùng pool có thể vượt ngân sách DB.',`${used} kết nối ứng dụng so với ngân sách ${budget}.`,'Phải tính cả pod cũ và pod mới khi rollout, cùng các ứng dụng dùng chung DB.','Tăng max_connections luôn làm DB xử lý truy vấn nhanh hơn.');
  }},
  { id:'queue-growth', phase:'reliability', lesson:'load-leveling', title:'Backlog trong đợt tăng tải', axes:[[500,900,1400,2200],[600,1000,1600,2400],[60,180,300,900]],solve(a,b,c){
    const growth=Math.max(0,a-b),backlog=growth*c;
    return row(`Queue ban đầu rỗng, nhận đều ${a} job/s trong ${c} giây. Worker hoàn tất tối đa ${b} job/s; job đồng nhất, bỏ qua retry và thời gian scale. Ngân sách backlog 100.000 job.`,[f('Backlog cuối đợt',backlog,'job',`max(0, ${a} − ${b}) × ${c}.`),f('Thời gian dọn backlog nếu dừng nhận job mới',backlog/b,'giây',`Backlog / ${b}; đây không phải thời gian dọn khi vẫn nhận tải cũ.`)],backlog<=100000,'Trong ngân sách backlog; vẫn cần đo tuổi job và deadline.','Cần admission control hoặc tăng năng lực; queue hiện sẽ vượt ngân sách.',`Backlog ${n(backlog)} job, ngân sách 100.000.`,'Queue hấp thụ burst hữu hạn nhưng không tự tăng tốc độ xử lý.','Queue bền cho phép nhận vô hạn mà vẫn giữ mọi deadline.');
  }},
  { id:'queue-drain',phase:'async',lesson:'message-queue',title:'Khôi phục hàng đợi sau sự cố',axes:[[10000,50000,120000,400000],[4,8,16,32],[20,40,80,160]],solve(a,b,c){
    const rate=b*c, t=a/rate;
    return row(`Sau khôi phục có ${a} job, ${b} worker, mỗi worker xử lý ${c} job/s. Tạm dừng producer, không retry, không giới hạn downstream, phân tải đều. Phải dọn xong trong 300 giây.`,[f('Throughput tổng',rate,'job/s',`${b} × ${c}.`),f('Thời gian dọn',t,'giây',`${a}/(${b} × ${c}).`)],t<=300,'Đạt thời gian phục hồi trong mô hình; xác nhận quota thực tế trước rollout.','Chưa đạt thời gian phục hồi; phải tăng throughput hữu ích hoặc đổi deadline.',`Cần ${n(t)} giây, giới hạn 300.`,'Nếu downstream có quota, tăng worker chưa chắc tăng throughput hữu ích.','Thời gian dọn không phụ thuộc số job tồn đọng.');
  }},
  { id:'retry-tree',phase:'senior-ops',lesson:'retry-storm',title:'Khuếch đại retry qua nhiều tầng',axes:[[100,250,500,1000],[2,3,4,5],[1,2,3,4]],solve(a,b,c){
    const amp=b**c, calls=a*amp;
    return row(`${a} request gốc/s đi qua ${c} tầng gọi lồng nhau. Mỗi tầng thử tối đa ${b} lần tổng cộng (đã gồm lần đầu). Xét trường hợp xấu nhất mọi lần đều đi sâu và thất bại, không backoff. Downstream chịu tối đa 20.000 lần gọi/s.`,[f('Hệ số khuếch đại tối đa',amp,'lần',`${b}^${c}.`),f('Lượt gọi ở tầng cuối',calls,'call/s',`${a} × ${b}^${c}.`)],calls<=20000,'Cận trên chưa vượt quota; vẫn cần deadline, retry budget và idempotency.','Retry có thể vượt quota; gom retry ở một tầng và đặt budget.',`Cận trên ${n(calls)} call/s so với 20.000.`,'Backoff và jitter trải tải theo thời gian; không biến thao tác có side effect thành idempotent.','Timeout chứng minh downstream chưa thực hiện side effect.');
  }},
  { id:'deadline',phase:'api-advanced',lesson:'retry-backoff',title:'Chia deadline cho các lần thử',axes:[[500,1000,2000,4000],[2,3,4,5],[20,50,100,200]],solve(a,b,c){
    const wait=(b-1)*c,budget=(a-wait)/b;
    return row(`Deadline end-to-end ${a} ms. Thực hiện tối đa ${b} lần tổng cộng; chờ cố định ${c} ms giữa hai lần. Bỏ qua overhead và DNS. Mỗi lần cần được cấp ít nhất 150 ms; không cho vượt deadline.`,[f('Tổng ngân sách chờ giữa các lần',wait,'ms',`(${b}−1) × ${c}.`),f('Ngân sách mỗi lần nếu chia đều',budget,'ms',`(${a}−${wait})/${b}; giá trị âm nghĩa là lịch này không khả thi.`)],budget>=150,'Có đủ 150 ms mỗi lần trong deadline đã cho.','Giảm số lần thử/thời gian chờ hoặc thay đổi hợp đồng deadline; lịch này không đủ.',`Mỗi lần chỉ được ${n(budget)} ms; yêu cầu ít nhất 150.`,'Deadline phải bao gồm cả thời gian chờ và các bước ngoài lời gọi chính.','Mỗi lần retry được dùng lại nguyên deadline của request gốc.');
  }},
  {id:'replica-catchup',phase:'data-scale',lesson:'replication',title:'Replica có bắt kịp được không?',axes:[[500,1000,2000,4000],[600,1200,2400,4800],[10000,50000,100000,500000]],solve(a,b,c){
    const after=Math.max(0,c+(a-b)*60);
    return row(`Primary tạo ${a} thay đổi/s, replica apply ${b} thay đổi/s, backlog ban đầu ${c}. Giữ tốc độ không đổi, mô hình fluid. Đánh giá sau 60 giây và khả năng bắt kịp khi producer tiếp tục.`,[f('Backlog sau 60 giây',after,'change',`max(0, ${c} + (${a}−${b}) × 60).`),f('Thời gian dọn nếu tạm dừng ghi',c/b,'giây',`${c}/${b}; không áp dụng cho tình huống vẫn ghi.`)],b>a,'Replica có năng lực bắt kịp nếu giữ tốc độ; theo dõi thời gian thực tế và WAL retention.','Replica không thể dọn backlog hiện hữu khi tốc độ apply không lớn hơn tốc độ ghi.',`Tốc độ ròng = ${b-a} change/s. Khi ròng ≤0 và backlog >0, không có thời gian bắt kịp hữu hạn.`,'Dữ liệu vừa ghi có thể chưa thấy khi đọc replica; cần hợp đồng read-your-writes riêng.','Thêm read replica tự động tăng tốc độ apply của từng replica.');
  }},
  {id:'cache-origin',phase:'scale',lesson:'cache-aside',title:'Tải DB sau cache',axes:[[1000,3000,8000,16000],[50,80,95,99],[100,500,1000,2000]],solve(a,b,c){
    const miss=a*(1-b/100),u=miss/c*100;
    return row(`Đọc ${a} req/s, hit ratio cache ${b}%. Mỗi miss tạo đúng một truy vấn DB; bỏ qua coalescing và write. DB chịu ${c} query/s, vận hành ở ≤70%.`,[f('Truy vấn về DB',miss,'query/s',`${a} × (1−${b}/100).`),f('Sử dụng năng lực DB',u,'%',`${n(miss)}/${c} ×100.`)],u<=70,'Tải miss nằm trong ngân sách DB với hit ratio đã cho.','Chưa đủ dự phòng DB; giảm miss hoặc tăng năng lực được đo kiểm.',`Tải origin ${n(miss)} query/s, mức sử dụng ${n(u)}%.`,'Hit ratio toàn cục có thể che một hot key; cần xem phân phối và lúc cache lạnh.','Hit ratio 99% làm tải DB bằng 0.');
  }},
  {id:'cache-memory',phase:'scale',lesson:'redis-data-structures',title:'Ngân sách RAM cho cache',axes:[[10000,100000,500000,1000000],[128,512,1024,4096],[1,2,3,4]],solve(a,b,c){
    const one=a*b*1.4/2**20,total=one*c;
    return row(`${a} key, payload trung bình ${b} byte/key. Đề giả định tổng overhead bằng 40% payload; ${c} bản sao đầy đủ, không shard. Ngân sách toàn cụm 2.048 MiB, chỉ dùng tối đa 75%; bỏ qua fragmentation khác.`,[f('RAM mỗi bản sao',one,'MiB',`${a} ×${b} ×1,4 / 2^20.`),f('RAM tổng các bản sao',total,'MiB',`RAM một bản × ${c}.`)],total<=1536,'Ước lượng nằm trong ngân sách; kiểm tra memory usage thực tế và eviction.','Vượt ngân sách 75%; cần giới hạn key, TTL, payload hoặc điều chỉnh thiết kế.',`Ước lượng ${n(total)} MiB so với 1.536 MiB.`,'Overhead 40% là giả định của bài; Redis thực tế phụ thuộc kiểu dữ liệu, allocator và key.','Replication chia nhỏ tập key để mỗi replica chỉ giữ một phần dữ liệu.');
  }},
  {id:'retention',phase:'analytics',lesson:'olap-columnar',title:'Dung lượng lưu sự kiện',axes:[[100,500,2000,10000],[128,512,1024,4096],[7,14,30,90]],solve(a,b,c){
    const daily=a*b*86400/2**30,total=daily*c*3;
    return row(`Pipeline nhận ${a} event/s, ${b} byte/event, giữ ${c} ngày với 3 bản sao. Không nén, không index, không metadata; ngân sách lưu trữ thô 10.000 GiB.`,[f('Dữ liệu logic mỗi ngày',daily,'GiB',`${a} ×${b} ×86400 /2^30.`),f('Dung lượng gồm retention và replication',total,'GiB',`Dữ liệu/ngày ×${c} ×3.`)],total<=10000,'Dung lượng thô còn trong ngân sách; bổ sung overhead vào dự toán thật.','Vượt ngân sách thô; cần giảm retention/payload hoặc tăng dung lượng.',`Cần ${n(total)} GiB, chưa tính index và khoảng trống vận hành.`,'Nén và partition pruning ảnh hưởng dung lượng và I/O khác nhau.','Ba bản sao chỉ cần dung lượng bằng một bản logic.');
  }},
  {id:'bandwidth',phase:'net-transport',lesson:'tcp-udp',title:'Băng thông API trả payload lớn',axes:[[100,500,1000,3000],[8,32,64,128],[100,250,500,1000]],solve(a,b,c){
    const mbps=a*b*1024*8/1e6,u=mbps/c*100;
    return row(`${a} response/s, payload ${b} KiB/response. Uplink ${c} Mbps. Không nén, bỏ qua header/retransmit; chỉ dùng ≤70% uplink cho payload. Dùng KiB=1024 byte và Mbps=10^6 bit/s.`,[f('Băng thông payload',mbps,'Mbps',`${a} ×${b} ×1024 ×8 /10^6.`),f('Mức sử dụng uplink',u,'%',`Payload Mbps /${c} ×100.`)],u<=70,'Payload nằm trong ngân sách băng thông 70%.','Cần giảm byte/response, cache/CDN phù hợp hoặc tăng uplink.',`Payload chiếm ${n(u)}% uplink, chưa gồm overhead mạng.`,'Byte và bit khác nhau hệ số 8; cần ghi rõ đơn vị khi đo.','Tăng CPU luôn khắc phục được nghẽn uplink.');
  }},
  {id:'cpu-budget',phase:'foundation',lesson:'cpu-pipeline',title:'Ngân sách CPU cho endpoint',axes:[[100,500,1000,3000],[2,5,10,20],[2,4,8,16]],solve(a,b,c){
    const cores=a*b/1000,u=cores/c*100;
    return row(`Endpoint nhận ${a} req/s, tiêu tốn ${b} ms CPU/request (không gồm chờ I/O). Có ${c} core khả dụng, phân tải lý tưởng, không overhead. Mục tiêu sử dụng CPU ≤70%.`,[f('CPU cần ở tải hiện tại',cores,'core',`${a} ×${b}/1000.`),f('Core tối thiểu ở ngưỡng 70%',Math.ceil(cores/.7),'core',`ceil(${n(cores)}/0,7).`)],u<=70,'Số core đáp ứng ngân sách CPU trong giả định phân tải lý tưởng.','Cần giảm CPU/request hoặc tăng core; concurrency I/O không tạo thêm CPU.',`Mức sử dụng ${n(u)}% trên ${c} core.`,'Thời gian CPU và wall time là hai phép đo khác nhau.','Async tự giảm lượng CPU mà cùng một phép tính cần.');
  }},
  {id:'request-memory',phase:'middle-ops',lesson:'oom-incident',title:'RAM giữ theo request đồng thời',axes:[[20,50,100,200],[2,4,8,16],[256,512,1024,2048]],solve(a,b,c){
    const mem=128+a*b,max=Math.max(0,Math.floor((c*.8-128)/b));
    return row(`Process có baseline 128 MiB; ${a} request đang chạy, mỗi request giữ thêm ${b} MiB suốt thời gian xử lý. Limit container ${c} MiB, mục tiêu dùng ≤80%; bỏ qua sharing và GC tạm thời.`,[f('RAM cần trong mô hình',mem,'MiB',`128 +${a} ×${b}.`),f('Concurrency tối đa ở ngưỡng 80%',max,'request',`max(0,floor((${c} ×0,8−128)/${b})).`)],mem<=c*.8,'Concurrency hiện trong ngân sách; đo đỉnh RAM thực tế trước khi chốt limit.','Giảm concurrency hoặc bộ nhớ/request; restart đơn thuần không sửa mô hình tài nguyên.',`Cần ${mem} MiB, ngân sách ${n(c*.8)} MiB.`,'Heap limit không bằng RSS; native buffers cũng chiếm RAM của container.','Thêm queue trong RAM vô hạn giải quyết được thiếu bộ nhớ.');
  }},
  {id:'little-law',phase:'observability',lesson:'tail-latency',title:'Đối chiếu throughput và concurrency',axes:[[100,500,1200,3000],[.05,.1,.25,.5],[25,100,400,1000]],solve(a,b,c){
    const l=a*b,u=l/c*100;
    return row(`Trong cửa sổ ổn định, cùng ranh giới service: throughput ${a} req/s, wall time trung bình ${b} giây, giới hạn ${c} request đang chạy. Không lấy p99 thay cho trung bình; mục tiêu concurrency ≤80% giới hạn.`,[f('Số request đang chạy trung bình',l,'request',`L=λW=${a} ×${b}.`),f('Sử dụng giới hạn concurrency',u,'%',`${n(l)}/${c} ×100.`)],u<=80,'Số trung bình phù hợp ngân sách concurrency 80%; chưa suy ra được p99.','Cần kiểm tra hàng đợi, tăng latency và giới hạn concurrency trước khi nhận thêm tải.',`L=${n(l)} và mức sử dụng ${n(u)}%.`,'Không ghép throughput ở gateway với latency chỉ của DB để áp dụng Little’s Law.','Có thể thay wall time trung bình bằng p99 mà vẫn giữ đẳng thức L=λW.');
  }},
  {id:'hot-shard',phase:'data-scale',lesson:'sharding',title:'Hot tenant trên một shard',axes:[[500,1500,4000,10000],[.2,.4,.6,.8],[300,800,1600,4000]],solve(a,b,c){
    const hot=a*b,u=hot/c*100;
    return row(`Toàn cụm ${a} query/s. Một tenant tạo ${b*100}% tải và toàn bộ key tenant nằm trên một shard. Shard này chịu ${c} query/s; chỉ dùng ≤70%. Các tenant khác nằm ở shard khác, bỏ qua replication.`,[f('Tải shard nóng',hot,'query/s',`${a} ×${b}.`),f('Năng lực shard tối thiểu để dùng ≤70%',Math.ceil(hot/.7),'query/s',`ceil(${hot}/0,7).`)],u<=70,'Shard nóng hiện còn trong ngân sách đã cho.','Phải xử lý hot tenant/key hoặc năng lực shard; thêm shard không tự chia key hiện tại.',`Shard nóng sử dụng ${n(u)}% năng lực.`,'Trung bình toàn cụm có thể thấp trong khi một shard đã quá tải.','Consistent hashing luôn chia đều một hot key lên mọi shard.');
  }},
  {id:'partition-workers',phase:'async',lesson:'kafka',title:'Giới hạn song song theo partition',axes:[[4,8,16,32],[2,4,8,16],[100,200,400,800]],solve(a,b,c){
    const active=Math.min(a,b),cap=active*c;
    return row(`Topic có ${a} partition, consumer group có ${b} consumer; mỗi consumer xử lý tuần tự một partition với tốc độ ${c} message/s. Phân tải đều, mỗi partition chỉ có một owner trong group, không rebalance. Mục tiêu 5.000 message/s.`,[f('Consumer có thể hoạt động đồng thời',active,'consumer',`min(${a},${b}).`),f('Throughput tối đa theo mô hình',cap,'message/s',`min(partition,consumer) ×${c}.`)],cap>=5000,'Đủ throughput lý thuyết cho mục tiêu; cần đo skew và thời gian rebalance.','Chưa đủ throughput; tăng consumer vượt số partition không giúp trong mô hình này.',`Năng lực ${cap} message/s, mục tiêu 5.000.`,'Một partition nóng vẫn có thể giới hạn group dù tổng partition nhiều.','Tăng consumer gấp đôi luôn tăng throughput gấp đôi.');
  }},
  {id:'quorum-overlap',phase:'distributed',lesson:'quorum-replication',title:'Quorum giao nhau và khả năng phục vụ',axes:[[5,7,9,11],[1,2,3,4],[2,3,4,5]],solve(a,b,c){
    const overlap=Math.max(0,b+c-a);
    return row(`Hệ lưu trữ leaderless có N=${a}, read quorum R=${b}, write quorum W=${c}. Xét quorum trên cùng tập replica cố định, không sloppy quorum. Chỉ kiểm tra điều kiện giao nhau R+W>N; chưa suy ra linearizability.`,[f('Số replica giao nhau tối thiểu',overlap,'replica',`max(0,R+W−N)=max(0,${b}+${c}−${a}).`),f('Số replica tối đa có thể mất mà vẫn ghi đủ W',a-c,'replica',`N−W=${a}−${c}.`)],b+c>a,'Read và write quorum bắt buộc giao nhau dưới giả định đã nêu.','Cấu hình không bảo đảm read/write quorum giao nhau; cần đổi R/W hoặc hợp đồng.',`R+W=${b+c}, N=${a}.`,'Quorum giao nhau chưa đủ bảo đảm linearizability nếu thiếu giao thức version và xử lý concurrent write.','R+W>N một mình bảo đảm mọi hệ leaderless đều linearizable.');
  }},
  {id:'backup-rpo',phase:'data-advanced',lesson:'backup-pitr',title:'Kiểm tra RPO và thời gian restore',axes:[[50,100,250,500],[5,15,30,60],[50,100,200,400]],solve(a,b,c){
    const seconds=a*1024/c;
    return row(`Snapshot ${a} GiB; WAL lưu trữ chậm ${b} phút; phục hồi snapshot ở ${c} MiB/s. Giả định WAL đã lưu là liên tục và restore snapshot xong thì replay tức thời. Yêu cầu RPO≤15 phút và RTO≤1.800 giây.`,[f('RPO cận trên theo WAL lag',b,'phút','Trong giả định WAL liên tục đã archive, cửa sổ có thể mất bằng archive lag.'),f('Thời gian restore snapshot',seconds,'giây',`${a} ×1024/${c}.`)],b<=15&&seconds<=1800,'Cả hai mục tiêu được đáp ứng trong mô hình đơn giản của đề.','Có ít nhất một mục tiêu không đạt; cần sửa đúng archive lag hoặc restore throughput.',`RPO ${b} phút; restore ${n(seconds)} giây. RTO thực tế còn gồm phát hiện và khởi động.`,'Có backup thành công không đồng nghĩa restore đã được kiểm chứng.','Rút ngắn RTO tự động giảm archive lag và RPO.');
  }},
  {id:'backup-replay',phase:'middle-ops',lesson:'backup-pitr',title:'RTO gồm cả replay WAL',axes:[[50,100,250,500],[50,100,200,400],[1,4,8,16]],solve(a,b,c){
    const copy=a*1024/b,replay=c*1024/(b/2);
    return row(`Restore ${a} GiB snapshot ở ${b} MiB/s rồi replay ${c} GiB WAL tuần tự ở ${b/2} MiB/s. Hai giai đoạn không overlap; bỏ qua phát hiện, provision và kiểm tra. Ngân sách hai bước ≤3.600 giây.`,[f('Thời gian copy snapshot',copy,'giây',`${a} ×1024/${b}.`),f('Tổng thời gian copy + replay',copy+replay,'giây',`${n(copy)} + ${c} ×1024/(${b}/2).`)],copy+replay<=3600,'Hai bước nằm trong ngân sách; cần cộng các bước còn lại vào RTO thật.','Hai bước đã vượt ngân sách; phải tối ưu restore/replay hoặc thay chiến lược.',`Copy + replay = ${n(copy+replay)} giây.`,'Throughput phục hồi phải đo trên cùng loại dữ liệu và hạ tầng dự kiến.','WAL replay luôn miễn phí vì snapshot đã chứa schema.');
  }},
  {id:'migration-catchup',phase:'senior-ops',lesson:'live-data-migration',title:'Migration có hội tụ không?',axes:[[100000,500000,1000000,5000000],[500,1000,2000,4000],[200,800,1600,3200]],solve(a,b,c){
    const net=b-c,after=Math.max(0,a-net*60);
    return row(`Migration còn ${a} record; pipeline copy/apply chung xử lý ${b} record/s. Nguồn phát sinh ${c} record mới/s, tất cả phải được copy; mô hình backlog fluid, không delete, không retry. Muốn hội tụ trong khi nguồn tiếp tục ghi.`,[f('Tốc độ dọn backlog ròng',net,'record/s',`${b}−${c}.`),f('Backlog sau 60 giây',after,'record',`max(0,${a}−(${b}−${c}) ×60).`)],net>0,'Có khả năng hội tụ; chỉ cutover sau khi đối chiếu dữ liệu và lag đạt điều kiện.','Không hội tụ ở tốc độ này; phải tăng apply, giảm ghi hoặc tạo cửa sổ kiểm soát.',`Tốc độ dọn ròng ${net} record/s.`,'Cutover cần kiểm tra cả dữ liệu và quyền ghi; queue rỗng tức thời chưa đủ.','Chỉ cần chạy backfill lâu hơn là mọi pipeline đều bắt kịp được.');
  }},
  {id:'deep-offset',phase:'data-advanced',lesson:'deep-pagination',title:'Chi phí phân trang sâu',axes:[[1000,10000,100000,1000000],[20,50,100,200],[10,50,100,500]],solve(a,b,c){
    const scan=(a+b)*c,seek=b*c;
    return row(`Endpoint chạy ${c} query/s với OFFSET ${a} LIMIT ${b}. Đề giả định index có thứ tự nhưng phải đi qua OFFSET+LIMIT entry; keyset đi thẳng và chỉ đọc LIMIT entry. Không tính heap fetch/cache. Ngân sách 1.000.000 index entry/s.`,[f('Entry/s khi dùng OFFSET',scan,'entry/s',`(${a}+${b}) ×${c}.`),f('Entry/s khi dùng keyset trong mô hình',seek,'entry/s',`${b} ×${c}.`)],scan<=1e6,'OFFSET hiện trong ngân sách đã cho, vẫn cần đo execution plan.','OFFSET vượt ngân sách; keyset có thể giảm scan nếu hợp đồng phân trang phù hợp.',`OFFSET đọc ${n(scan)} entry/s; keyset ${n(seek)}.`,'Keyset cần thứ tự ổn định với tiebreaker, thường là cặp thời gian và ID.','Keyset có thể nhảy đến số trang tùy ý mà không cần thêm cấu trúc.');
  }},
  {id:'n-plus-one',phase:'craft',lesson:'sql-joins',title:'Ngân sách query của trang danh sách',axes:[[50,100,300,800],[10,20,50,100],[1000,3000,10000,30000]],solve(a,b,c){
    const naive=a*(b+1),batch=a*2;
    return row(`Endpoint có ${a} req/s; mỗi request đọc danh sách ${b} đơn hàng bằng 1 query rồi đọc item từng đơn bằng ${b} query. Bản batch dùng đúng 2 query/request; DB có ngân sách ${c} query/s. Chỉ so số query, chưa so độ nặng.`,[f('Query/s của bản N+1',naive,'query/s',`${a} ×(1+${b}).`),f('Query/s của bản batch',batch,'query/s',`${a} ×2.`)],naive<=c,'Số query N+1 chưa vượt ngân sách này; vẫn cần đánh giá chi phí và latency.','N+1 vượt ngân sách số query; dùng batch và kiểm chứng kế hoạch thực thi.',`Bản N+1 ${n(naive)}, batch ${n(batch)}, ngân sách ${c} query/s.`,'Giảm số query không bảo đảm giảm mọi chi phí; batch quá lớn vẫn có thể đắt.','Tăng pod API tự làm giảm tổng số query do N+1 tạo ra.');
  }},
  {id:'join-fanout',phase:'data',lesson:'sql-joins',title:'JOIN hai quan hệ một-nhiều',axes:[[100,500,1000,5000],[2,3,5,10],[1,2,3,4]],solve(a,b,c){
    const rows=a*b*c,correct=a*b*100;
    return row(`Có ${a} order, mỗi order đúng ${b} item giá 100 đơn vị và ${c} payment attempt. INNER JOIN orders→items→attempts, không dòng thiếu; SUM(item.price) trực tiếp sau JOIN. Kiểm tra SUM có bằng tổng item thật không.`,[f('Số dòng sau JOIN',rows,'row',`${a} ×${b} ×${c}.`),f('Tổng tiền item đúng trước fanout',correct,'đơn vị',`${a} ×${b} ×100.`)],c===1,'Với đúng một attempt/order, phép SUM này chưa bị nhân bởi nhánh attempt.','SUM bị nhân theo số attempt; aggregate từng nhánh trước khi JOIN.',`SUM sau JOIN=${n(correct*c)}, tổng thật=${n(correct)}.`,'DISTINCT theo giá tiền không sửa đúng fanout khi nhiều item có cùng giá.','SUM(DISTINCT price) luôn khôi phục tổng tiền chính xác.');
  }},
  {id:'bloom-budget',phase:'dev-tools',lesson:'bloom-hll',title:'Bloom filter cho kiểm tra tồn tại',axes:[[10000,100000,1000000,10000000],[4,8,12,16],[2,4,6,8]],solve(a,b,c){
    const rate=(1-Math.exp(-c/b))**c*100,mem=a*b/8/2**20;
    return row(`Bloom filter chứa ${a} key, ${b} bit/key và ${c} hash. Dùng mô hình hash độc lập, FPR≈(1−exp(−k·n/m))^k. Không delete, không overflow, không tính metadata. Yêu cầu FPR≤1%.`,[f('RAM mảng bit',mem,'MiB',`${a} ×${b}/8/2^20.`),f('False positive rate xấp xỉ',rate,'%',`(1−exp(−${c}/${b}))^${c} ×100.`)],rate<=1,'Đạt yêu cầu FPR của mô hình; kết quả dương vẫn phải kiểm tra nguồn thật.','Chưa đạt FPR; cân nhắc thêm bit/key hoặc chọn số hash phù hợp.',`FPR xấp xỉ ${n(rate)}%.`,'Bloom filter chuẩn không false negative nếu cấu trúc được duy trì đúng và không delete tùy tiện.','Bloom filter trả dương là bằng chứng chắc chắn key tồn tại.');
  }},
  {id:'hash-load',phase:'dev-tools',lesson:'hash-table',title:'Ngưỡng resize hash table',axes:[[1000,3000,10000,50000],[1024,4096,16384,65536],[.5,.6,.75,.9]],solve(a,b,c){
    const load=a/b,needed=Math.ceil(a/c);
    return row(`Hash table có ${a} entry và ${b} bucket, chính sách resize khi load factor >${c}. Bỏ qua tombstone; không yêu cầu bucket là lũy thừa hai. Xét ngưỡng chính sách, không suy ra worst-case từ trung bình.`,[f('Load factor',load,'entry/bucket',`${a}/${b}.`),f('Bucket tối thiểu theo ngưỡng',needed,'bucket',`ceil(${a}/${c}).`)],load<=c,'Chưa vượt ngưỡng resize đã nêu.','Đã vượt ngưỡng resize; cần tăng bucket theo chính sách và cân nhắc chi phí rehash.',`Load factor ${n(load)}, ngưỡng ${c}.`,'Hash xấu có thể tạo chuỗi dài ngay cả khi load factor toàn bảng thấp.','Load factor thấp bảo đảm mọi lookup luôn O(1) worst-case.');
  }},
  {id:'utf8-payload',phase:'foundation',lesson:'text-encoding',title:'Giới hạn byte cho payload Unicode',axes:[[100,500,1000,3000],[50,200,500,1000],[10,100,500,1000]],solve(a,b,c){
    const bytes=a+2*b+4*c,points=a+b+c;
    return row(`Chuỗi có ${a} ký tự ASCII một byte, ${b} code point é (U+00E9, hai byte UTF-8), ${c} emoji U+1F600 (bốn byte UTF-8), không combining sequence. Giới hạn payload UTF-8 4.096 byte, không gồm JSON framing.`,[f('Số Unicode code point',points,'code point',`${a}+${b}+${c}.`),f('Dung lượng UTF-8',bytes,'byte',`${a}+2×${b}+4×${c}.`)],bytes<=4096,'Chuỗi nằm trong giới hạn byte UTF-8 của đề.','Vượt giới hạn byte; cần kiểm tra byte và cắt ở ranh giới ký tự hợp lệ.',`Chuỗi chiếm ${bytes} byte cho ${points} code point.`,'Độ dài chuỗi trong JavaScript tính UTF-16 code unit, không phải byte UTF-8.','Mọi Unicode code point đều được UTF-8 mã hóa đúng một byte.');
  }},
  {id:'signed-wrap',phase:'foundation',lesson:'twos-complement',title:'Bộ đếm có dấu bị wrap',axes:[[8,12,16,24],[10,25,50,100],[10,100,1000,10000]],solve(a,b,c){
    const max=2**(a-1)-1,start=max-b,raw=start+c,wrapped=((raw+2**(a-1))%2**a+2**a)%2**a-2**(a-1);
    return row(`Counter signed bù hai ${a} bit bắt đầu ở max−${b}, cộng ${c}. Đề quy định wrap modulo 2^${a}; không áp dụng quy tắc UB hay exception của ngôn ngữ cụ thể. Kiểm tra lần cộng có overflow signed không.`,[f('Giá trị toán học trước wrap',raw,'đơn vị',`(2^(${a}−1)−1−${b})+${c}.`),f('Giá trị signed sau wrap',wrapped,'đơn vị',`Đưa kết quả về miền [−2^(${a}−1),2^(${a}−1)−1] theo modulo.`)],raw<=max,'Phép cộng nằm trong miền signed đã cho, không overflow.','Phép cộng vượt miền signed; cần kiểu rộng hơn hoặc kiểm tra trước khi cộng.',`Giá trị toán học ${raw}, max ${max}, sau wrap ${wrapped}.`,'Signedness và độ rộng là một phần hợp đồng wire/storage, không tự suy ra từ byte.','Carry unsigned và overflow signed luôn là cùng một điều kiện.');
  }},
  {id:'subnet-capacity',phase:'net-basics',lesson:'subnet',title:'Đủ địa chỉ cho một subnet?',axes:[[24,25,26,27],[10,30,60,100],[2,4,8,10]],solve(a,b,c){
    const usable=2**(32-a)-2-c;
    return row(`Subnet IPv4 /${a}, dùng quy tắc LAN thông thường: trừ network và broadcast. Giữ thêm ${c} địa chỉ cho hạ tầng, cần ${b} host mới. Không áp dụng quy tắc reserve riêng của cloud hay /31.`,[f('Địa chỉ còn dành cho host mới',usable,'IP',`2^(32−${a})−2−${c}.`),f('Địa chỉ còn dư sau khi cấp',usable-b,'IP',`Khả dụng −${b}; âm nghĩa là thiếu.`)],usable>=b,'Đủ địa chỉ theo quy tắc và phần giữ riêng trong đề.','Thiếu địa chỉ; cần subnet lớn hơn hoặc thay kế hoạch phân bổ.',`Khả dụng ${usable}, cần ${b}.`,'Quy tắc reserve của nhà cung cấp cloud có thể khác mạng LAN trong bài.','NAT làm tăng số địa chỉ private có thể cấp trong chính subnet này.');
  }},
  {id:'mtu-segments',phase:'net-transport',lesson:'tcp-handshake',title:'Chia payload theo MTU',axes:[[1280,1400,1450,1500],[40,52,60,80],[1000,4000,8000,16000]],solve(a,b,c){
    const mss=a-b,segs=Math.ceil(c/mss);
    return row(`Path MTU ${a} byte; tổng IP+TCP header cố định ${b} byte/segment; gửi ${c} byte application payload. Không tunnel, không offload/retransmit, segment đầy trừ segment cuối. Ngân sách ≤10 segment.`,[f('Payload tối đa mỗi segment',mss,'byte',`MTU−header=${a}−${b}.`),f('Số segment cần',segs,'segment',`ceil(${c}/${mss}).`)],segs<=10,'Payload cần không quá 10 segment theo mô hình.','Payload vượt ngân sách segment; cân nhắc giảm payload hoặc điều chỉnh ngân sách.',`Cần ${segs} segment với MSS mô hình ${mss} byte.`,'TCP là byte stream; một write không bảo đảm tương ứng một segment hay một read.','TCP luôn giữ nguyên ranh giới message của ứng dụng.');
  }},
  {id:'tcp-window',phase:'net-transport',lesson:'congestion-control',title:'Cửa sổ TCP trên đường truyền xa',axes:[[20,40,80,160],[16,32,64,256],[10,25,50,100]],solve(a,b,c){
    const window=b*1024*8/(a/1000)/1e6,actual=Math.min(window,c);
    return row(`RTT ${a} ms, effective in-flight window cố định ${b} KiB, link ${c} Mbps. Giả định steady-state, không mất gói/slow start, window là min(rwnd,cwnd). Throughput≈min(link,window/RTT). Mục tiêu dùng ≥80% link.`,[f('Cận tốc độ do window',window,'Mbps',`${b}×1024×8/(${a}/1000)/10^6.`),f('Throughput mô hình',actual,'Mbps',`min(${n(window)},${c}).`)],actual>=c*.8,'Window hiện đủ cho mục tiêu 80% link dưới các giả định.','Window giới hạn throughput; cần kiểm tra BDP và các giới hạn trước khi tuning.',`Mô hình đạt ${n(actual)} Mbps, mục tiêu ${n(c*.8)}.`,'RTT tăng làm cần nhiều byte in-flight hơn để giữ cùng throughput.','Băng thông link lớn bảo đảm một TCP connection luôn dùng hết link.');
  }},
  {id:'slo-budget',phase:'observability',lesson:'slo-alerting',title:'Ngân sách lỗi theo request',axes:[[100000,500000,1000000,10000000],[99,99.5,99.9,99.99],[10,100,1000,10000]],solve(a,b,c){
    const budget=a*(1-b/100),used=c/budget*100;
    return row(`Cửa sổ đã kết thúc có ${a} request hợp lệ cho SLI; SLO thành công ${b}%, ${c} request lỗi. Mọi request trọng số như nhau, không dùng time-based availability. Chấp nhận khi không vượt error budget.`,[f('Error budget cả cửa sổ',budget,'request',`${a} ×(1−${b}/100).`),f('Phần trăm budget đã dùng',used,'%',`${c}/${n(budget)} ×100.`)],c<=budget+1e-8,'Chưa vượt error budget của cửa sổ đã cho.','Đã vượt error budget; cần xử lý theo chính sách độ tin cậy của sản phẩm.',`Budget ${n(budget)}, đã lỗi ${c} request.`,'Một SLI phải định nghĩa rõ request nào vào mẫu số và lỗi nào vào tử số.','SLO 99,9% nghĩa là không được có bất kỳ lỗi nào.');
  }},
  {id:'slo-burn',phase:'reliability',lesson:'slo-alerting',title:'Burn rate và thời gian cạn budget',axes:[[99,99.5,99.9,99.99],[.001,.005,.01,.05],[24,72,168,720]],solve(a,b,c){
    const burn=b/(1-a/100),hours=c/burn;
    return row(`SLO ${a}%, tỷ lệ lỗi hiện tại ${b*100}%. Nếu full error budget của cửa sổ ${c} giờ vẫn còn, traffic giữ đều và tỷ lệ lỗi không đổi, tính burn rate và thời gian cạn. Mục tiêu budget còn chịu được ≥24 giờ.`,[f('Burn rate',burn,'lần',`${b}/(1−${a}/100).`),f('Thời gian cạn full budget',hours,'giờ',`${c}/burn rate; giả định full budget lúc bắt đầu.`)],hours>=24,'Trong giả định full budget, còn ít nhất 24 giờ ở tỷ lệ lỗi này.','Sẽ cạn full budget trong chưa tới 24 giờ; cần phản ứng theo tác động.',`Burn=${n(burn)}, thời gian=${n(hours)} giờ.`,'Tỷ lệ lỗi ở cửa sổ ngắn cần đối chiếu cửa sổ dài để tránh cảnh báo nhiễu.','Burn rate 2 nghĩa là đã tiêu đúng 2% budget bất kể thời gian.');
  }},
  {id:'rolling-capacity',phase:'container',lesson:'k8s-deployment',title:'Năng lực còn lại khi rolling deploy',axes:[[6,8,12,16],[200,400,800,1600],[1,2,3,4]],solve(a,b,c){
    const unavailable=c,left=a-unavailable,cap=left*b;
    return row(`Deployment có ${a} pod, mỗi pod chịu ${b} req/s. Trong rollout mất tạm ${unavailable} pod, chưa có pod mới Ready. Tải cố định 1.000 req/s, chỉ dùng ≤80% năng lực còn lại.`,[f('Năng lực khi rollout',cap,'req/s',`(${a}−${unavailable}) ×${b}.`),f('Tải tối đa ở ngưỡng 80%',cap*.8,'req/s',`Năng lực còn lại ×0,8.`)],cap*.8>=1000,'Năng lực còn lại đáp ứng tải và headroom trong mô hình.','Rollout này thiếu năng lực; giảm unavailable hoặc đợi pod mới Ready trước.',`Ngưỡng tải là ${n(cap*.8)} req/s; thực tế 1.000.`,'Readiness phải phản ánh khả năng nhận traffic; liveness phục vụ mục đích khác.','maxUnavailable chỉ ảnh hưởng tốc độ rollout, không ảnh hưởng khả năng chịu tải.');
  }},
  {id:'origin-cost',phase:'design',lesson:'capacity-estimation',title:'Chi phí request origin sau cache',axes:[[100,1000,5000,10000],[.5,.8,.9,.95],[.05,.2,.5,2]],solve(a,b,c){
    const requests=a*86400*(1-b),daily=requests/1e6*c;
    return row(`Tải đều ${a} req/s, hit ratio ${b*100}%. Chỉ request miss bị tính ${c} USD/triệu request; không phí cố định, storage hay egress. Dự toán 30 ngày, budget 100 USD/tháng chỉ cho khoản này.`,[f('Request origin mỗi ngày',requests,'request',`${a}×86400×(1−${b}).`),f('Chi phí 30 ngày',daily*30,'USD',`Origin/ngày /10^6 ×${c} ×30.`)],daily*30<=100,'Khoản phí request origin nằm trong budget; tổng hóa đơn còn các khoản khác.','Khoản phí này đã vượt budget; đánh giá cache/tải/đơn giá trước khi cam kết.',`Chi phí mô hình ${n(daily*30)} USD/30 ngày.`,'Đơn giá trong đề là dữ kiện giả lập, không phải báo giá của nhà cung cấp.','Có cache thì toàn bộ phí cloud luôn bằng 0.');
  }},
  {id:'feed-fanout',phase:'design',lesson:'news-feed',title:'Write amplification của news feed',axes:[[100,1000,10000,100000],[1,5,10,50],[1000,10000,100000,1000000]],solve(a,b,c){
    const writes=a*b,growth=Math.max(0,writes-c);
    return row(`Nhóm tác giả tạo ${b} bài/s, mỗi bài fan-out tới đúng ${a} follower. Mỗi follower cần một ghi timeline, không dedupe hoặc batch; hệ ghi chịu ${c} timeline write/s. Muốn backlog không tăng.`,[f('Timeline write cần mỗi giây',writes,'write/s',`${a} ×${b}.`),f('Backlog tăng mỗi phút',growth*60,'write',`max(0,${writes}−${c})×60.`)],writes<=c,'Throughput mô hình đủ để backlog không tăng ở tốc độ đều đã cho.','Fan-out vượt throughput; cân nhắc hybrid/pull cho nhóm follower lớn.',`Cần ${n(writes)} write/s, năng lực ${n(c)}.`,'Thiết kế hybrid phải xác định cách hợp nhất và thứ tự feed, không chỉ giảm write.','Chuyển sang fan-out-on-read loại bỏ mọi chi phí đọc và sắp xếp.');
  }},
  {id:'rate-burst',phase:'api',lesson:'rate-limiting',title:'Burst trong token bucket',axes:[[10,50,100,200],[20,100,300,1000],[1,2,5,10]],solve(a,b,c){
    const tokens=b+a*c,arrivals=250*c,accepted=Math.min(tokens,arrivals);
    return row(`Token bucket ban đầu đầy ${b} token, refill đều ${a} token/s. Burst đều 250 request/s trong ${c} giây; mỗi request tốn một token, xử lý mô hình fluid, không queue. Tính theo tổng cửa sổ; yêu cầu chấp nhận ít nhất 90% request.`,[f('Request được chấp nhận tối đa',accepted,'request',`min(250×${c},${b}+${a}×${c}); arrival đều và lớn hơn refill.`),f('Request bị từ chối',arrivals-accepted,'request',`Tổng đến ${arrivals}−chấp nhận ${accepted}.`)],accepted>=arrivals*.9,'Bucket đáp ứng mục tiêu 90% trong burst đã cho.','Chưa đạt mục tiêu chấp nhận; cần cân nhắc bucket/refill và năng lực downstream.',`Chấp nhận ${accepted}/${arrivals} request.`,'Token bucket cho phép burst hữu hạn; rate trung bình dài hạn vẫn bị refill giới hạn.','Bucket đầy ban đầu bảo đảm mọi burst dài tùy ý đều được nhận hết.');
  }},
];

export function modelItems(): PracticeItem[] {
  return MODELS.flatMap((model) => model.axes[0].flatMap((a, ai) => model.axes[1].flatMap((b, bi) => model.axes[2].flatMap((c, ci): PracticeItem[] => {
    const r=model.solve(a,b,c), variant=`${ai}${bi}${ci}`;
    const base={ phase:model.phase, lesson:model.lesson, moduleOnly:true, family:`model-${model.id}`, origin:'model' as const, tags:[model.title,'Dữ kiện & ngân sách'], context:r.data };
    const id=`${model.phase}.lab-${model.id}-${variant}`;
    // Alternating truth positions and decision outcomes prevent a constant answer key.
    return [
      {...base,id:`${id}-calculate`,kind:'numeric',prompt:`${model.title}: tính các đại lượng để đối chiếu cấu hình.`,fields:r.fields},
      {...base,id:`${id}-decision`,kind:'tradeoff',prompt:`${model.title}: quyết định nào phù hợp với dữ kiện và ngưỡng đã công bố?`,options:[
        {text:r.accept,...(r.pass?{correct:true as const}:{}),why:r.reason},
        {text:r.reject,...(!r.pass?{correct:true as const}:{}),why:r.reason},
        {text:r.trap,why:`Đây là suy luận sai. ${r.invariant}`},
      ]},
      {...base,id:`${id}-verify`,kind:'boolean',prompt:`${model.title}: kiểm chứng kết quả tính và giới hạn của mô hình.`,statements:[
        {text:`Cấu hình thỏa điều kiện mục tiêu được nêu trong đề.`,correct:r.pass,why:r.reason},
        {text:r.invariant,correct:true,why:'Đây là giới hạn hoặc bất biến cần giữ khi áp dụng kết quả vào hệ thống thực tế.'},
        {text:r.trap,correct:false,why:`Không được kết luận như vậy. ${r.invariant}`},
        {text:`${r.fields[0].label} bằng ${n(r.fields[0].answer*(ai%2?1.5:1))} ${r.fields[0].unit}.`,correct:ai%2===0 || r.fields[0].answer===0,why:r.fields[0].explain},
      ]},
    ];
  }))));
}
