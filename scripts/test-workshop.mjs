// Real API/worker tests with an isolated application DB and deterministic lab fixtures.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

const directory=fs.mkdtempSync(path.join(os.tmpdir(),'ct-workshop-api-')),dbPath=path.join(directory,'test.db');
const port=Number(process.env.WORKSHOP_TEST_PORT??8837),base=`http://127.0.0.1:${port}`;
const server=spawn(process.execPath,['server/index.mjs'],{env:{...process.env,PORT:String(port),DATABASE_PATH:dbPath,APP_URL:base,SERVE_STATIC:'false',AUTO_BUILD:'false',RATE_LIMIT_SCALE:'20',GITHUB_CLIENT_ID:'test',GITHUB_CLIENT_SECRET:'test',COOKIE_SECURE:'false'},stdio:['ignore','pipe','pipe']});
let logs='',db;server.stdout.on('data',(d)=>logs+=d);server.stderr.on('data',(d)=>logs+=d);
try{
  let ready=false;for(let i=0;i<100;i++){try{if((await fetch(base+'/api/health')).ok){ready=true;break;}}catch{}await new Promise((resolve)=>setTimeout(resolve,100));}assert.ok(ready,logs);
  db=new DatabaseSync(dbPath);
  function user(login){const id=Number(db.prepare('INSERT INTO users(login) VALUES(?)').run(login).lastInsertRowid),token=crypto.randomBytes(32).toString('base64url');db.prepare("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,datetime('now','+1 day'))").run(crypto.createHash('sha256').update(token).digest('hex'),id);return{id,headers:{Cookie:`ct_session=${token}`,'X-CodeTrace':'1','Content-Type':'application/json'}};}
  const a=user('workshop-a'),b=user('workshop-b');
  async function request(route,body,who=a,status=200){const response=await fetch(base+'/api/me/workshop'+route,{method:body===undefined?'GET':'POST',headers:who?.headers,body:body===undefined?undefined:JSON.stringify(body)}),data=await response.json();assert.equal(response.status,status,`${route}: ${JSON.stringify(data)}`);return data;}
  await request('/',undefined,null,401);
  const csrf=await fetch(base+'/api/me/workshop/runs',{method:'POST',headers:{Cookie:a.headers.Cookie,'Content-Type':'application/json'},body:JSON.stringify({labId:'sql'})});assert.equal(csrf.status,403);
  const catalog=await request('/');assert.equal(catalog.labs.length,10);assert.equal(catalog.runs.length,0);assert.ok(catalog.labs.every((lab)=>lab.execution.length<12&&lab.executionNote.length>50));
  await request('/runs',{labId:'unknown'},a,400);
  console.log('✓ Auth, CSRF, public catalog specs and honest execution modes');

  const solutions={
    sql:{dataSize:'100000',query:"SELECT id,total_cents,created_at FROM orders WHERE tenant_id=7 AND status='paid' ORDER BY created_at DESC,id DESC LIMIT 20",indexes:'CREATE INDEX idx_tenant_status_created ON orders(tenant_id,status,created_at DESC,id DESC,total_cents);'},
    partner:{signature:'hmac',dedupe:'tenant-event',atomic:true,late:'monotonic'},
    benchmark:{lookup:'index',cache:'invalidate',requests:500},
    faults:{transaction:true,idempotency:true,delivery:'outbox'},
    migration:{strategy:'expand',batchSize:100,dualWrite:true,catchup:true,rollback:true},
    recovery:{snapshot:'10',replayTo:11,dedupe:true,verify:true},
    security:{identity:'signed',readScope:'tenant',writeScope:'tenant-role'},
  };
  const completed=[];
  for(const lab of catalog.labs){
    let run=await request('/runs',{labId:lab.id},a,201);
    assert.equal(run.labId,lab.id);assert.equal(run.revision,0);assert.ok(run.checks.every((c)=>!c.passed));assert.equal(run.completedAt,null);
    await request('/runs/'+run.id,undefined,b,404);
    await request(`/runs/${run.id}/actions`,{revision:0,actionId:crypto.randomUUID(),action:'complete',input:{reflection:'x'}},a,400);
    const send=async(action,input={},status=200)=>{const command={revision:run.revision,actionId:crypto.randomUUID(),action,input},next=await request(`/runs/${run.id}/actions`,command,a,status);if(status===200)run=next;return command;};
    const first=await send(lab.actions[0].id,{});assert.ok(run.checks.some((c)=>!c.passed),lab.id+' baseline must require correction');
    const count=run.history.length,revision=run.revision;
    const retry=await request(`/runs/${run.id}/actions`,first);assert.equal(retry.history.length,count);assert.equal(retry.revision,revision);
    await request(`/runs/${run.id}/actions`,{...first,input:{different:true}},a,409);
    await request(`/runs/${run.id}/actions`,{revision:0,actionId:crypto.randomUUID(),action:lab.actions[0].id,input:{}},a,409);
    assert.ok(!('context'in run)&&!('receipts'in run)&&!('state'in run));
    if(lab.id==='observability'){
      await send('diagnose',{bottleneck:'database',maxSeries:5});assert.ok(run.checks.some((c)=>!c.passed));
      await send('instrument',{logs:true,histogram:true,traces:true,labels:'raw'});await send('diagnose',{bottleneck:'database',maxSeries:5});assert.equal(run.checks.at(-1).passed,false);
      await send('instrument',{logs:true,histogram:true,traces:true,labels:'template'});await send('diagnose',{bottleneck:'database',maxSeries:5});
    }else if(lab.id==='response'){
      await send('mitigate',{plan:'rollback',bounded:true,verify:true});assert.equal(run.checks[0].passed,false);
      await send('collect',{source:'trace'});await send('mitigate',{plan:'pool',bounded:true,verify:true});assert.ok(run.checks.some((c)=>!c.passed));
      await send('mitigate',{plan:'rollback',bounded:true,verify:true});const rows=run.evidence.findLast((e)=>e.id.endsWith('-before-after')).rows;assert.equal(rows[0][1],120);assert.equal(rows[1][1],120);
    }else if(lab.id==='design'){
      await send('submit',{instances:1,regions:1,ack:'local',idempotency:false,traffic:'manual',rationale:'Một vùng ở tải ban đầu.'});assert.equal(run.checks[0].passed,true);assert.equal(run.checks[1].passed,false);
      await send('submit',{instances:1,regions:1,ack:'local',idempotency:true,traffic:'manual'});assert.equal(run.checks[1].passed,false);
      await send('submit',{instances:4,regions:1,ack:'local',idempotency:true,traffic:'manual'});assert.equal(run.checks[1].passed,true);
      await send('submit',{instances:2,regions:3,ack:'local',idempotency:true,traffic:'failover'});assert.equal(run.checks[2].passed,false);
      await send('submit',{instances:2,regions:3,ack:'quorum',idempotency:true,traffic:'failover',rationale:'Chấp nhận độ trễ liên vùng; còn 4 instance sau mất vùng.'});
      await send('submit',{instances:1,regions:1,ack:'memory',idempotency:false,traffic:'manual'});assert.equal(run.checks[2].passed,false);await send('complete',{},400);
      await send('submit',{instances:2,regions:3,ack:'quorum',idempotency:true,traffic:'failover'});
    }else{
      if(lab.id==='security'){await send('execute',{identity:'signed',readScope:'tenant',writeScope:'role'});assert.equal(run.checks[3].passed,false);const attack=run.evidence.findLast((e)=>e.id.endsWith('-requests')).rows[4];assert.notEqual(attack[6],attack[7],'Cross-tenant attack must target an amount distinct from the prior allowed write');}
      if(lab.id==='migration'){await send('execute',{strategy:'expand',batchSize:100,dualWrite:false,catchup:false,rollback:true});assert.equal(run.checks[2].passed,false);}
      await send('execute',solutions[lab.id]);
    }
    assert.ok(run.checks.every((c)=>c.passed),lab.id+': '+JSON.stringify(run.checks));
    assert.ok(run.evidence.length>0&&run.history.length>=2);assert.ok(Object.keys(run.inputsByAction).length>0);
    if(lab.id==='sql'){const metrics=run.evidence.findLast((e)=>e.id.endsWith('-timing')).metrics;assert.equal(metrics.find((m)=>m.label==='Dòng nguồn').value,100000);}
    if(lab.id==='benchmark'){const rows=run.evidence.findLast((e)=>e.id.endsWith('-samples')).rows;assert.equal(rows.length,5);assert.ok(rows.every((row)=>row[1]>=0&&row[2]>=0&&row[4]<row[3]&&row[5]==='khớp'));}
    const final=await send('complete',{reflection:'x'});assert.ok(run.completedAt);assert.ok(run.artifact.includes(lab.title));assert.ok(run.artifact.includes('x'));
    const duplicate=await request(`/runs/${run.id}/actions`,final);assert.equal(duplicate.revision,run.revision);
    await send(lab.actions[0].id,{},409);
    const restored=await request('/runs/'+run.id);assert.deepEqual(restored.inputsByAction,run.inputsByAction);assert.deepEqual(restored.evidence,run.evidence);assert.equal(restored.artifact,run.artifact);
    completed.push(run.id);console.log(`✓ ${lab.id}: failing baseline → fixture evidence → correction → server checks → saved artifact/resume`);
  }

  let sqlRun=await request('/runs',{labId:'sql'},a,201);
  const sqlAction=async(input,status=200)=>{const data=await request(`/runs/${sqlRun.id}/actions`,{revision:sqlRun.revision,actionId:crypto.randomUUID(),action:'execute',input},a,status);if(status===200)sqlRun=data;return data;};
  for(const query of ["SELECT * FROM users","ATTACH DATABASE 'data/codetrace.db' AS stolen",'SELECT load_extension(\'anything\')','SELECT randomblob(1000000000)','SELECT zeroblob(1000000000)',"SELECT printf('%1000000000s','a')","SELECT json_array(1)",'SELECT id FROM orders']){await sqlAction({dataSize:'30000',query,indexes:''});assert.ok(sqlRun.checks.every((c)=>!c.passed));}
  await sqlAction({dataSize:'30000',query:'SELECT 1',indexes:'DROP TABLE users;'});assert.ok(sqlRun.checks.every((c)=>!c.passed));
  await sqlAction({dataSize:'999999999',query:'SELECT 1'},400);await sqlAction({dataSize:'30000',query:'a'.repeat(12001)},400);
  await sqlAction({...solutions.sql,dataSize:'200000'});assert.ok(sqlRun.checks.every((c)=>c.passed));assert.equal(sqlRun.evidence.findLast((e)=>e.id.endsWith('-timing')).metrics.find((m)=>m.label==='Dòng nguồn').value,200000);
  await sqlAction({...solutions.sql,dataSize:'30000',query:"SELECT o.id,o.total_cents,o.created_at FROM orders o WHERE o.tenant_id=7 AND o.status='paid' ORDER BY o.created_at DESC,o.id DESC LIMIT 20"});assert.ok(sqlRun.checks.every((c)=>c.passed),'A valid table alias must pass the query-plan check');
  const forever='WITH RECURSIVE nums(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM nums WHERE x<1000000000) SELECT SUM(x) AS total FROM nums';
  const concurrent=[];for(let i=0;i<3;i++)concurrent.push(await request('/runs',{labId:'sql'},a,201));
  const command=(run)=>({revision:run.revision,actionId:crypto.randomUUID(),action:'execute',input:{dataSize:'30000',query:forever,indexes:''}});
  const slow=concurrent.slice(0,2).map((run)=>request(`/runs/${run.id}/actions`,command(run)));
  await new Promise((resolve)=>setTimeout(resolve,150));
  const t=performance.now();assert.ok((await fetch(base+'/api/health')).ok);assert.ok(performance.now()-t<1500,'Bounded SQL must not block health endpoint');
  await request(`/runs/${concurrent[2].id}/actions`,command(concurrent[2]),a,429);
  const timed=await Promise.all(slow);assert.ok(timed.every((run)=>run.evidence.some((e)=>e.id.endsWith('-timeout'))&&run.checks.every((c)=>!c.passed)));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n,2);
  console.log('✓ SQL isolation, 200k rows, statement/row/input bounds, timed worker termination and global concurrency quota');

  const history=await request('/');assert.equal(history.runs.filter((r)=>r.completedAt).length,10);assert.equal((await request('/',undefined,b)).runs.length,0);
  const exported=await(await fetch(base+'/api/me/export',{headers:a.headers})).json();assert.equal(exported.workshopRuns.filter((r)=>r.completedAt).length,10);assert.ok(exported.workshopRuns.every((r)=>!('context'in r)&&!('receipts'in r)));
  const quotaState=JSON.parse(db.prepare('SELECT state FROM workshop_runs WHERE id=?').get(concurrent[2].id).state);quotaState.history=Array.from({length:200},()=>({action:'execute',label:'quota',at:new Date().toISOString()}));db.prepare('UPDATE workshop_runs SET state=? WHERE id=?').run(JSON.stringify(quotaState),concurrent[2].id);await request(`/runs/${concurrent[2].id}/actions`,command(concurrent[2]),a,429);
  const addQuota=db.prepare('INSERT INTO workshop_runs(id,user_id,lab_id,state) VALUES(?,?,?,?)');db.exec('BEGIN');for(let i=0;i<500;i++)addQuota.run(crypto.randomUUID(),b.id,'sql',JSON.stringify({evidence:[],checks:[],history:[],receipts:[]}));db.exec('COMMIT');await request('/runs',{labId:'sql'},b,429);
  db.exec('PRAGMA foreign_keys=ON');db.prepare('DELETE FROM users WHERE id=?').run(a.id);assert.equal(db.prepare('SELECT COUNT(*) AS n FROM workshop_runs WHERE user_id=?').get(a.id).n,0);
  console.log('✓ Private account history/export, submitted inputs, action quota and deletion cascade');
}finally{db?.close();if(server.exitCode===null&&server.signalCode===null){server.kill();await new Promise((resolve)=>server.once('exit',resolve));}fs.rmSync(directory,{recursive:true,force:true,maxRetries:3,retryDelay:100});}
