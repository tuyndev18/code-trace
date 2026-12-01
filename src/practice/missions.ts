import { PHASES } from '../lessons/track';
import type { PracticeItem } from './types';
import { gradeAnswers, gradeOrder } from './grade';

export type MissionMode = 'flow' | 'patch' | 'capacity' | 'mix';
export interface Mission { id: string; mode: Exclude<MissionMode,'mix'>; title: string; brief: string; item: PracticeItem; throughput?: number; load?: number; cost?: number; budget?: number; limit?: number }
function base(slug:string,lesson:string,prompt:string,context:string) {
  const phase=PHASES.find(p=>p.core.includes(lesson)||p.extra?.includes(lesson))?.key??'foundation';
  return {id:`${phase}.arcade-${slug}`,phase,lesson,prompt,context,moduleOnly:true,origin:'case' as const,family:`arcade-${slug}`};
}
function flow(slug:string,lesson:string,title:string,brief:string,steps:string[],explain:string):Mission {
  const b=base(slug,lesson,`Ráp luồng: ${title}`,brief);
  return {id:b.id,mode:'flow',title,brief,item:{...b,kind:'order',steps,explain}};
}
function patch(slug:string,lesson:string,title:string,brief:string,template:string,blanks:{key:string;label:string;options:string[];answer:number;why:string}[]):Mission {
  const b=base(slug,lesson,`Vá code: ${title}`,brief);
  return {id:b.id,mode:'patch',title,brief,item:{...b,kind:'cloze',template,blanks}};
}
function capacity(slug:string,lesson:string,title:string,load:number,throughput:number,cost:number):Mission {
  const answer=Math.ceil(load/(throughput*.8)),budget=answer*cost;
  const brief=`Đầu vào ${load} tác vụ/s; mỗi worker xử lý ${throughput}/s và tốn ${cost} điểm. Chọn ít worker nhất để áp lực ≤ 80%, tổng chi phí ≤ ${budget} điểm. Các worker độc lập, chia tải đều; không có tài nguyên dùng chung khác.`;
  const b=base(slug,lesson,`Điều phối: ${title}`,brief);
  return {id:b.id,mode:'capacity',title,brief,load,throughput,cost,budget,limit:Math.min(12,answer+4),item:{...b,origin:'model',kind:'numeric',fields:[{label:'Số worker tối thiểu',unit:'worker',answer,relative:0,absolute:0,explain:`ceil(${load} / (${throughput} × 0,8)) = ${answer}. Chi phí ${budget} điểm. Thêm worker không phù hợp yêu cầu tối thiểu và ngân sách.`}]}};
}
export const MISSIONS:Mission[]=[
  flow('tcp','tcp-handshake','Một kết nối TCP được mở','Client mở kết nối mới. Ráp đúng thứ tự handshake trước khi truyền dữ liệu ứng dụng.', ['Client gửi SYN','Server gửi SYN-ACK','Client gửi ACK xác nhận','Client gửi dữ liệu ứng dụng'],'Dữ liệu ứng dụng chỉ bắt đầu sau handshake trong tình huống TCP thông thường này; không xét TCP Fast Open.'),
  flow('outbox','transactional-outbox','Đơn hàng không làm mất sự kiện','DB và broker là hai hệ thống riêng. Ráp luồng transactional outbox; relay có thể gửi lại, consumer phải chống trùng.', ['BEGIN transaction DB','Ghi đơn hàng và bản ghi outbox trong cùng transaction','COMMIT transaction DB','Relay đọc outbox đã commit và gửi broker','Consumer xử lý idempotent theo event_id'],'Không gửi broker trước commit. Outbox vẫn có thể phát lặp; tính đúng còn cần consumer idempotent.'),
  flow('cache','cache-aside','Dựng cache từ một lượt miss','Ráp luồng cache-aside khi key chưa tồn tại. Bài này chỉ có một request; chưa xét stampede.', ['Đọc cache theo key','Xác nhận cache miss','Đọc dữ liệu từ database','Ghi dữ liệu hoàn chỉnh vào cache kèm TTL','Trả dữ liệu cho client'],'Chỉ cache kết quả đã dựng hoàn chỉnh. Với nhiều request đồng thời cần cơ chế chống dựng trùng.'),
  patch('sql','web-security','Khóa đường SQL injection','Giá trị email đến từ request. Chọn các mảnh để truyền dữ liệu tách khỏi SQL; đây là bài ráp bản vá, không chạy code.', 'const sql = {{query}};\nconst rows = await db.query(sql, {{values}});', [
    {key:'query',label:'Câu SQL',options:['"SELECT id FROM users WHERE email = $1"',`"SELECT id FROM users WHERE email = '" + email + "'"`],answer:0,why:'Placeholder tách cấu trúc SQL khỏi dữ liệu người dùng.'},
    {key:'values',label:'Tham số',options:['email.trim()','[email]'],answer:1,why:'Truyền mảng giá trị theo giao thức query parameter của driver trong ví dụ.'},
  ]),
  patch('counter','threads-sync','Không làm mất lượt tăng','Nhiều request cùng tăng counter trong PostgreSQL. Hoàn thiện một câu cập nhật nguyên tử.', 'UPDATE posts\nSET likes = {{increment}}\nWHERE id = {{id}}\nRETURNING likes;', [
    {key:'increment',label:'Phép tăng',options:['$old_likes + 1','likes + 1'],answer:1,why:'Dùng giá trị hiện tại của dòng trong UPDATE, tránh đọc-sửa-ghi bằng giá trị cũ tại client.'},
    {key:'id',label:'Định danh dòng',options:['$1','request.body.id + " OR 1=1"'],answer:0,why:'Dùng tham số ràng buộc để cập nhật đúng bài viết. Chống retry đếm hai lần là một yêu cầu riêng.'},
  ]),
  patch('retry','retry-backoff','Retry có điểm dừng','Một thao tác đọc idempotent gặp lỗi tạm thời. Chọn điều kiện dừng và khoảng chờ có jitter.', 'if (attempt >= {{attempts}} || deadlineExceeded()) throw error;\nawait sleep({{delay}});\nreturn retryRead();', [
    {key:'attempts',label:'Số lượt tối đa',options:['Infinity','3'],answer:1,why:'Giới hạn lượt retry cùng deadline tổng; không tiếp tục nhân tải vô hạn.'},
    {key:'delay',label:'Khoảng chờ',options:['backoff(attempt) + randomJitter()','0'],answer:0,why:'Backoff và jitter tránh các client cùng retry ngay khi downstream đang quá tải.'},
  ]),
  capacity('emails','message-queue','Đưa email ra khỏi hàng chờ',180,60,12),
  capacity('images','thread-pool','Phân bổ worker xử lý ảnh',240,80,15),
  capacity('export','load-leveling','Giữ dư địa cho đợt xuất dữ liệu',350,100,20),
];
export const MISSION_ITEMS=MISSIONS.map(m=>m.item);
export function gradeMission(m:Mission,answer:number[]) {
  const q=m.item;
  if(q.kind==='order')return answer.length===q.steps.length&&new Set(answer).size===answer.length&&answer.every(n=>Number.isInteger(n)&&n>=0&&n<q.steps.length)?gradeOrder(answer):gradeAnswers([]);
  if(q.kind==='cloze')return answer.length===q.blanks.length?gradeAnswers(q.blanks.map((b,i)=>answer[i]===b.answer)):gradeAnswers([]);
  if(q.kind==='numeric')return gradeAnswers([answer[0]===q.fields[0].answer]);
  return gradeAnswers([]);
}
export function missionPlan(mode:MissionMode,state:Map<string,{result:number}>,random= Math.random):string[] {
  const pool=MISSIONS.filter(m=>mode==='mix'||m.mode===mode).map(m=>({m,rank:state.has(m.id)?state.get(m.id)!.result===2?3:state.get(m.id)!.result/2:1,tie:random()})).sort((a,b)=>a.rank-b.rank||a.tie-b.tie);
  if(mode!=='mix')return pool.map(x=>x.m.id);
  // Phiên 6 lượt không có chỗ cho một bài tính nếu giữ ngưỡng 10%; capacity là sân chọn riêng.
  const plan:string[]=[];for(let round=0;round<3;round++)for(const kind of ['flow','patch']){const pick=pool.find(x=>x.m.mode===kind&&!plan.includes(x.m.id));if(pick)plan.push(pick.m.id);}return plan;
}
