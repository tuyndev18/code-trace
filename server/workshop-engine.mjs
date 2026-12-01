import { fork } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { workshopLab } from './workshop-catalog.mjs';

export const WORKSHOP_LIMITS = Object.freeze({ workerMs: 2500, concurrentWorkers: 2, maxActions: 200, maxText: 12000, maxEvidence: 90 });
let activeWorkers = 0;
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };

export function initialWorkshopState(labId) {
  const lab = workshopLab(labId);
  if (!lab) fail('Không tìm thấy bài thực hành.', 404);
  return { version: 1, context: {}, inputsByAction: {}, evidence: [], checks: lab.criteria.map((label, i) => ({ id: 'initial-'+i, label, passed: false })), feedback: 'Đọc yêu cầu, chạy phương án ban đầu và dùng bằng chứng để sửa từng kiểm chứng chưa đạt.', history: [], receipts: [], artifact: null };
}

function validatedInput(lab, actionId, raw) {
  const action = lab.actions.find((a) => a.id === actionId);
  if (!action) fail('Hành động không có trong lab này.');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('input phải là một object.');
  const input = {};
  for (const field of action.fields) {
    const value = raw[field.key] ?? field.default ?? (field.type === 'checkbox' ? false : '');
    if (field.type === 'checkbox') { if (typeof value !== 'boolean') fail(`${field.label}: cần true/false.`); }
    else if (field.type === 'number') { if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) fail(`${field.label}: cần số nguyên.`); }
    else { if (typeof value !== 'string' || value.length > WORKSHOP_LIMITS.maxText) fail(`${field.label}: tối đa ${WORKSHOP_LIMITS.maxText.toLocaleString('vi-VN')} ký tự.`); }
    if (field.type === 'select' && !field.options.some((o) => o.value === value)) fail(`${field.label}: lựa chọn không hợp lệ.`);
    if (field.required && value === '') fail(`${field.label}: cần nhập giá trị.`);
    input[field.key] = value;
  }
  const ranges = { requests:[100,1500],batchSize:[10,500],replayTo:[0,12],instances:[1,12],regions:[1,3],maxSeries:[1,100] };
  for (const [key,[min,max]] of Object.entries(ranges)) if (key in input && (input[key] < min || input[key] > max)) fail(`${key} phải từ ${min} đến ${max}.`);
  if (lab.id === 'sql' && !(input.query ?? '').trim() && actionId !== 'complete') fail('Nhập một truy vấn SELECT trước khi chạy.');
  return { action, input };
}

function executeBounded(payload) {
  if (activeWorkers >= WORKSHOP_LIMITS.concurrentWorkers) fail('Các worker thực hành đang bận. Đợi vài giây rồi chạy lại.', 429);
  activeWorkers++;
  return new Promise((resolve, reject) => {
    let settled=false,fixtureDirectory,worker,timer;
    const finish=(error,value)=>{
      if(settled)return;settled=true;clearTimeout(timer);
      const cleanup=()=>{try{if(fixtureDirectory)fs.rmSync(fixtureDirectory,{recursive:true,force:true,maxRetries:3,retryDelay:50});}catch(cleanupError){error??=Object.assign(new Error('Chưa dọn được fixture tạm; thử lại sau.'),{status:400});console.error('[workshop cleanup]',cleanupError.message);}finally{activeWorkers--;error?reject(error):resolve(value);}};
      if(worker?.pid&&worker.exitCode===null&&worker.signalCode===null){worker.once('exit',cleanup);worker.kill('SIGKILL');}else cleanup();
    };
    try{
      fixtureDirectory=payload.labId==='recovery'?fs.mkdtempSync(path.join(os.tmpdir(),'ct-workshop-restore-')):null;
      // A child process can be killed even while SQLite is inside a synchronous native call.
      // Do not pass account DB paths, OAuth credentials or other application env to fixtures.
      const env={NODE_NO_WARNINGS:'1',TEMP:os.tmpdir(),TMP:os.tmpdir(),...(process.env.SystemRoot?{SystemRoot:process.env.SystemRoot}:{})};
      worker=fork(new URL('./workshop-worker.mjs',import.meta.url),[],{env,execArgv:['--max-old-space-size=96'],stdio:['ignore','ignore','ignore','ipc'],serialization:'advanced',windowsHide:true});
      timer=setTimeout(()=>finish(null,{timeout:true}),WORKSHOP_LIMITS.workerMs);
      worker.on('message',(message)=>message.error?finish(Object.assign(new Error(message.error),{status:400})):finish(null,message.result));
      worker.on('error',(error)=>finish(Object.assign(error,{status:400})));
      worker.on('exit',(code)=>{if(!settled)finish(Object.assign(new Error(`Worker kết thúc trước khi trả kết quả (${code}).`),{status:400}));});
      worker.send({...payload,fixtureDirectory},(error)=>{if(error)finish(Object.assign(error,{status:400}));});
    }catch(error){finish(Object.assign(error,{status:400}));}
  });
}

function buildArtifact(lab,state,input) {
  const lines = [`# ${lab.title}`,'',`Cách thực thi: ${lab.executionNote}`,'','## Kiểm chứng',...state.checks.map((c)=>`- [${c.passed?'x':' '}] ${c.label}${c.detail?' — '+c.detail:''}`),'','## Timeline',...state.history.map((h)=>`- ${h.at}: ${h.label}${h.passed===undefined?'':h.passed?' (đạt)':' (cần sửa)'}`),'','## Ghi chú tự đối chiếu',input.reflection || '(Chưa ghi ghi chú riêng.)','','Phần tự viết được lưu nguyên văn; không được tự chấm bằng độ dài.'];
  for (const e of state.evidence) {
    lines.push('',`## ${e.title}`);
    if (e.text) lines.push(e.text);
    if (e.metrics) lines.push(...e.metrics.map((m)=>`- ${m.label}: ${m.value}${m.unit?' '+m.unit:''}`));
    if (e.columns && e.rows) {const clean=(v)=>String(v??'').replaceAll('|','\\|').replaceAll('\n',' ');lines.push('| '+e.columns.map(clean).join(' | ')+' |','| '+e.columns.map(()=>'---').join(' | ')+' |',...e.rows.map((row)=>'| '+row.map(clean).join(' | ')+' |'));}
  }
  return lines.join('\n');
}

export async function applyWorkshopAction(labId,previous,actionId,raw) {
  const lab=workshopLab(labId);
  if(!lab)fail('Không tìm thấy bài thực hành.',404);
  const {action,input}=validatedInput(lab,actionId,raw);
  const state=structuredClone(previous), at=new Date().toISOString();
  state.inputsByAction={...state.inputsByAction,[actionId]:input};
  if(state.history.length>=WORKSHOP_LIMITS.maxActions)fail('Phiên này đã đủ 200 thao tác. Tạo phiên mới để tiếp tục thử nghiệm.',429);
  if(actionId==='complete'){
    if(!state.checks.length||!state.checks.every((c)=>c.passed))fail('Chưa thể hoàn tất: còn kiểm chứng chưa đạt. Chạy lại phương án trước khi lưu hồ sơ.');
    state.history.push({action:actionId,label:action.label,at,passed:true});
    state.artifact=buildArtifact(lab,state,input);state.feedback='Đã lưu hồ sơ gồm bằng chứng, timeline và ghi chú của bạn. Có thể mở lại hoặc tải báo cáo để tự đối chiếu.';
    return {state,completed:true};
  }
  let outcome=await executeBounded({labId,action:actionId,input,context:state.context});
  if(outcome.timeout)outcome={context:state.context,checks:lab.criteria.map((label,i)=>({id:'timeout-'+i,label,passed:false,detail:'Worker bị dừng sau 2,5 giây.'})),evidence:[{id:'timeout',title:'Đã chạm giới hạn thực thi',kind:'log',text:'Worker cô lập bị dừng sau 2,5 giây. Thu hẹp truy vấn hoặc lượng công việc; không có truy vấn nào chạy vào database tài khoản.'}],feedback:'Lần thử đã vượt ngân sách thời gian và được dừng. Sửa phương án rồi chạy lại.'};
  state.context=outcome.context??state.context;state.checks=outcome.checks;state.feedback=outcome.feedback;
  state.evidence=[...state.evidence,...outcome.evidence.map((e)=>({...e,id:`${state.history.length+1}-${e.id}`,createdAt:at}))].slice(-WORKSHOP_LIMITS.maxEvidence);
  state.history.push({action:actionId,label:action.label,at,passed:outcome.checks.every((c)=>c.passed)});
  return {state,completed:false};
}
