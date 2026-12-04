import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { INCIDENT_CASES, caseTools } from '../server/incident-cases.mjs';
import { challengeById, approachesFor, simulate } from '../src/challenges/model.mjs';

const directory = fs.mkdtempSync(path.join(os.tmpdir(),'ct-incidents-api-')), dbPath=path.join(directory,'test.db');
const base='http://127.0.0.1:8819';
const server=spawn(process.execPath,['server/index.mjs'],{env:{...process.env,PORT:'8819',DATABASE_PATH:dbPath,APP_URL:base,SERVE_STATIC:'false',AUTO_BUILD:'false',RATE_LIMIT_SCALE:'20',GITHUB_CLIENT_ID:'test',GITHUB_CLIENT_SECRET:'test',COOKIE_SECURE:'false'},stdio:['ignore','pipe','pipe']});
let logs=''; server.stdout.on('data',d=>logs+=d);server.stderr.on('data',d=>logs+=d);
let db;
try {
  let ready=false;for(let i=0;i<100;i++){try{if((await fetch(base+'/api/health')).ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}assert.ok(ready,logs);
  db=new DatabaseSync(dbPath);
  function user(login){const id=Number(db.prepare('INSERT INTO users(login) VALUES(?)').run(login).lastInsertRowid);db.prepare("INSERT INTO identities(provider,subject,user_id) VALUES('github',?,?)").run(login,id);const token=crypto.randomBytes(32).toString('base64url');db.prepare("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,datetime('now','+1 day'))").run(crypto.createHash('sha256').update(token).digest('hex'),id);return {id,headers:{Cookie:`ct_session=${token}`,'X-CodeTrace':'1','Content-Type':'application/json'}};}
  const a=user('detective-a'),b=user('detective-b');
  async function request(p,body,who=a,status=200){const r=await fetch(base+'/api/me/incidents'+p,{method:body===undefined?'GET':'POST',headers:who?.headers,body:body===undefined?undefined:JSON.stringify(body)});const d=await r.json();assert.equal(r.status,status,`${p}: ${JSON.stringify(d)}`);return d;}
  await request('',undefined,null,401);
  const csrf=await fetch(base+'/api/me/incidents/orders-timeout/runs',{method:'POST',headers:{Cookie:a.headers.Cookie,'Content-Type':'application/json'},body:JSON.stringify({id:crypto.randomUUID()})});assert.equal(csrf.status,403);
  let catalog=await request('');assert.equal(catalog.cases.length,8);assert.equal(catalog.history.length,0);
  assert.ok(catalog.cases.every(c=>!('challengeId'in c)&&!('evidence'in c)&&!('causes'in c)));
  const manifest=JSON.parse(fs.readFileSync('src/challenges/lesson-catalog.json','utf8'));
  const missed=manifest.find(l=>l.id==='event-loop').questions[0];
  db.prepare("INSERT INTO practice(user_id,item_id,phase_key,result,due_day) VALUES(?,?,?,0,date('now'))").run(b.id,missed.id,missed.id.split('.')[0]);
  const recB=await request('',undefined,b);assert.equal(recB.recommended.incidentId,'unresponsive-api');assert.notEqual(recB.recommended.incidentId,catalog.recommended.incidentId);
  console.log('✓ Auth/CSRF, neutral catalogue and recommendations differ with personal learning evidence');
  for(const c of INCIDENT_CASES){
    const runId=crypto.randomUUID();let run=await request(`/${c.id}/runs`,{id:runId},a,201);
    assert.equal(run.probes.length,0);assert.equal(run.fixes.length,0);assert.equal(run.safety.length,0);assert.equal(run.simulation,null);assert.ok(run.causes.every(x=>!('correct'in x)));
    assert.ok(run.incident.target.load>0&&run.incident.target.p95>0&&run.incident.target.budget>0);
    if(c.id==='orders-timeout'){const exportBefore=await(await fetch(base+'/api/me/export',{headers:a.headers})).json();assert.equal(exportBefore.incidentRuns[0].simulation,null);assert.equal(exportBefore.incidentRuns[0].state,undefined);assert.equal(exportBefore.incidentRuns[0].fixes.length,0);}
    const repeated=await request(`/${c.id}/runs`,{id:runId});assert.equal(repeated.id,runId);
    await request(`/runs/${runId}`,undefined,b,404);
    const action=async(payload,expected=200)=>{const command={...payload,id:crypto.randomUUID(),revision:run.revision};const result=await request(`/runs/${runId}/actions`,command,a,expected);if(expected===200)run=result;return {result,command};};
    await action({type:'experiment',approachId:'0',safetyId:'a',prediction:'Tôi dự đoán hàng chờ sẽ giảm và giữ đúng dữ liệu.'},400);
    await action({type:'diagnose',causeId:'a',evidenceIds:['metrics','trace'],reasoning:'Tôi dựa vào hai bằng chứng để kết luận nguyên nhân hệ thống.'},400);
    await action({type:'probe',probeId:'not-a-tool'},400);
    const first=await action({type:'probe',probeId:c.relevant[0]});
    const duplicate=await request(`/runs/${runId}/actions`,first.command);assert.equal(duplicate.revision,run.revision);assert.equal(duplicate.elapsedMinutes,run.elapsedMinutes);
    await request(`/runs/${runId}/actions`,{...first.command,probeId:'replay'},a,409);
    await action({type:'probe',probeId:c.relevant[1]});
    await action({type:'diagnose',causeId:'a',evidenceIds:[c.relevant[0],c.relevant[0]],reasoning:'Hai bằng chứng giống nhau không được dùng để vượt kiểm tra.'},400);
    const correct=c.causes.find(x=>x.correct).id,wrong=c.causes.find(x=>!x.correct).id;
    await action({type:'diagnose',causeId:wrong,evidenceIds:c.relevant.slice(0,2),reasoning:'Tôi đối chiếu các dữ kiện hiện có và thử một giả thuyết nguyên nhân.'});assert.equal(run.diagnosed,false);assert.equal(run.fixes.length,0);
    await action({type:'diagnose',causeId:correct,evidenceIds:c.relevant.slice(0,2),reasoning:'Các dữ kiện của hai công cụ cho thấy công việc dồn ở công đoạn có giới hạn; giả thuyết khác không giải thích được hiện trạng.'});assert.equal(run.diagnosed,true);assert.equal(run.fixes.length,3);assert.ok(run.safety.every(x=>!('correct'in x)));
    const stale=run.revision;await action({type:'notes',notes:'Giả thuyết đã đối chiếu với metrics và trace; cần kiểm tra điều kiện nghiệp vụ.'});
    await request(`/runs/${runId}/actions`,{id:crypto.randomUUID(),revision:stale,type:'notes',notes:'stale tab'},a,409);
    const challenge=challengeById(c.challengeId), failing=approachesFor(challenge).findIndex(x=>!simulate(challenge,x.config).passed);
    if(failing>=0){await action({type:'experiment',approachId:String(failing),safetyId:c.safety.find(x=>x.correct).id,prediction:'Tăng máy đầu vào có thể không thay đổi giới hạn ở tài nguyên dùng chung.'});assert.equal(run.experiments.at(-1).passed,false);}
    await action({type:'experiment',approachId:'0',safetyId:c.safety.find(x=>!x.correct).id,prediction:'Thử phương án cải thiện kỹ thuật nhưng phải kiểm tra lại điều kiện giữ đúng nghiệp vụ.',result:{passed:true},passed:true});assert.equal(run.experiments.at(-1).passed,false);assert.equal(run.experiments.at(-1).safetyPassed,false);
    await action({type:'complete',experimentId:run.experiments.at(-1).id,report:'Tôi không được kết thúc ca khi chỉ số nhanh hơn nhưng điều kiện nghiệp vụ sai. '.repeat(2)},400);
    await action({type:'experiment',approachId:'0',safetyId:c.safety.find(x=>x.correct).id,prediction:'Giảm nguồn công việc hoặc tăng đúng năng lực bị giới hạn sẽ giảm hàng chờ; vẫn giữ điều kiện nghiệp vụ.'});assert.equal(run.experiments.at(-1).passed,true);assert.ok(run.simulation.baseline.frames.length>1);assert.ok(run.experiments.at(-1).result.frames.length>1);
    const final=await action({type:'complete',experimentId:run.experiments.at(-1).id,report:'Từ metrics và trace tôi xác nhận nguồn công việc vượt năng lực công đoạn. Sau thay đổi, hàng chờ và lỗi giảm. Tôi vẫn giữ điều kiện dữ liệu, kiểm tra retry và chấp nhận chi phí phối hợp khi cần.'});
    assert.ok(run.completedAt);assert.ok(run.report.explanation.length>80);await request(`/runs/${runId}/actions`,final.command);await action({type:'notes',notes:'Không sửa báo cáo đã hoàn tất'},409);
    const restored=await request(`/runs/${runId}`);assert.deepEqual(restored.probes,run.probes);assert.equal(restored.notes,run.notes);assert.equal(restored.report.text,run.report.text);
    const readAgainId=crypto.randomUUID();let fresh=await request(`/${c.id}/runs`,{id:readAgainId},a,201);
    const t=caseTools(c).find(x=>x.id==='replay');fresh=await request(`/runs/${readAgainId}/actions`,{id:crypto.randomUUID(),revision:fresh.revision,type:'probe',probeId:'replay'});assert.equal(fresh.elapsedMinutes,t.minutes);assert.ok(fresh.simulation);assert.equal(fresh.fixes.length,0);
    console.log(`✓ ${c.id}: collect → reject wrong diagnosis → grounded diagnosis → technical/safety checks → saved report/replay`);
  }
  const exportA=await (await fetch(base+'/api/me/export',{headers:a.headers})).json();assert.equal(exportA.incidentRuns.length,16);
  const exportB=await (await fetch(base+'/api/me/export',{headers:b.headers})).json();assert.equal(exportB.incidentRuns.length,0);assert.equal((await request('',undefined,b)).history.length,0);
  db.prepare('PRAGMA foreign_keys=ON').run();db.prepare('DELETE FROM users WHERE id=?').run(a.id);assert.equal(db.prepare('SELECT COUNT(*) AS n FROM incident_runs WHERE user_id=?').get(a.id).n,0);
  console.log('✓ Private history/export, action idempotency, stale-tab protection, sealed reports and account deletion cascade');
}finally{if(db)db.close();server.kill();}
