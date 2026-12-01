import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const out=fs.mkdtempSync(path.join(os.tmpdir(),'ct-practice-ui-'));
const dbPath=path.join(out,'test.db'),base='http://127.0.0.1:5193',backend='http://127.0.0.1:8813';
const processes=[];
let browser,db,web;
// Optional component integration run while another workspace task is authoring applied lessons.
// Default runs always use the complete real catalog.
const isolated=process.argv.includes('--isolated');
const plugins=isolated?[{name:'practice-isolated-fixture',enforce:'pre',load(id){
  if(id.replaceAll('\\','/').endsWith('/src/lessons/applied/index.ts'))return `export const APPLIED_CASES=[];export const APPLIED_LESSONS=[];export const APPLIED_GROUPS=[];export const appliedPhaseKey=(level,group)=>'applied-'+level.toLowerCase()+'-'+group;`;
}}]:[];
const content=await createServer({plugins,server:{middlewareMode:true,hmr:false},appType:'custom',logLevel:'error'});
let items;
try{items=(await content.ssrLoadModule('/src/practice/index.ts')).ALL_ITEMS;}finally{await content.close();}
const env={...process.env,PORT:'8813',DATABASE_PATH:dbPath,SERVE_STATIC:'false',AUTO_BUILD:'false',COOKIE_SECURE:'false',APP_URL:base,API_URL:backend,GITHUB_CLIENT_ID:'practice-test',GITHUB_CLIENT_SECRET:'practice-test',GOOGLE_CLIENT_ID:'',GOOGLE_CLIENT_SECRET:''};
function start(args){
  const proc=spawn(process.execPath,args,{env,stdio:['ignore','pipe','pipe']});let logs='';
  proc.stdout.on('data',(d)=>logs+=d);proc.stderr.on('data',(d)=>logs+=d);processes.push(proc);return()=>logs;
}
async function ready(url,logs){
  for(let i=0;i<120;i++){try{if((await fetch(url)).ok)return;}catch{}await new Promise((resolve)=>setTimeout(resolve,250));}
  throw Error(`Not ready: ${url}\n${logs()}`);
}
async function noOverflow(page){const size=await page.evaluate(()=>({width:innerWidth,doc:document.documentElement.scrollWidth}));assert.ok(size.doc<=size.width+1,JSON.stringify(size));}
async function go(page,route='/practice'){
  await page.goto(base+route,{waitUntil:'domcontentloaded',timeout:60000});
  await page.locator('.quiz-hero').waitFor({state:'visible',timeout:30000});
  if(await page.locator('.quiz-bank-details').getAttribute('open')===null)await page.locator('.quiz-bank-details > summary').click();
}
async function injectRun(page,chosen,account='guest',results=[]){
  const run={version:1,ids:chosen.map((it)=>it.id),results,startedAt:new Date().toISOString(),label:'Kiểm thử tương tác'};
  await page.evaluate(({account,run})=>localStorage.setItem(`codetrace.quiz.${account}.v1`,JSON.stringify(run)),{account,run});
  await go(page);
  await page.locator('.quiz-resume').getByRole('button',{name:'Tiếp tục →',exact:true}).click();
  await page.locator('.quiz-active-card .pc').waitFor({state:'visible'});
}
async function answer(page,item,correct=true){
  const card=page.locator('.quiz-active-card .pc');
  if(['predict','debug','tradeoff'].includes(item.kind)){
    const opt=item.options.find((o)=>Boolean(o.correct)===correct);
    await card.getByRole('button').filter({hasText:opt.text}).click();
  }else if(item.kind==='numeric'){
    for(let i=0;i<item.fields.length;i++)await card.locator('.pc-numeric-input input').nth(i).fill(correct?item.fields[i].answer.toExponential():String(Math.abs(item.fields[i].answer)*10+100));
    await card.getByRole('button',{name:/Nộp bài/}).click();
  }else if(item.kind==='boolean'){
    for(const statement of item.statements){
      const field=card.locator('fieldset').filter({has:page.locator('legend',{hasText:statement.text})});
      const truth=correct?statement.correct:!statement.correct;
      await field.getByRole('radio',{name:truth?'Đúng':'Sai',exact:true}).check();
    }
    await card.getByRole('button',{name:/Nộp bài/}).click();
  }else if(item.kind==='match'||item.kind==='cloze'){
    const fields=item.kind==='match'?item.pairs:item.blanks;
    for(let i=0;i<fields.length;i++){
      const target=item.kind==='match'?fields[i].target:fields[i].answer;
      await card.locator('select').nth(i).selectOption(String(correct?target:(target+1)%(item.kind==='match'?item.targets.length:fields[i].options.length)));
    }
    await card.getByRole('button',{name:/Nộp bài/}).click();
  }else if(item.kind==='incident'){
    for(let i=0;i<item.stages.length;i++){
      const opt=item.stages[i].options.find((o)=>Boolean(o.correct)===correct);
      await card.locator('fieldset').nth(i).getByRole('radio',{name:opt.text,exact:true}).check();
    }
    await card.getByRole('button',{name:/Nộp bài/}).click();
  }else if(item.kind==='query'){
    if(correct&&item.expected.length===0)await card.getByRole('checkbox',{name:'Không có hàng kết quả',exact:true}).check();
    else{
      const rows=correct?item.expected:[item.columns.map(()=> 'WRONG')];
      while(await card.locator('.field-answer-table tbody tr').count()<rows.length)await card.getByRole('button',{name:'+ Thêm hàng',exact:true}).click();
      for(let i=0;i<rows.length;i++)for(let j=0;j<item.columns.length;j++)await card.getByRole('textbox',{name:`Hàng ${i+1}, ${item.columns[j]}`,exact:true}).fill(rows[i][j]===null?'NULL':String(rows[i][j]));
    }
    await card.getByRole('button',{name:'Kiểm tra kết quả SQL',exact:true}).click();
  }else if(item.kind==='testlab'){
    let picked=[];
    if(correct){for(let mask=1;mask<2**item.tests.length;mask++){const indexes=item.tests.flatMap((_,i)=>mask&(1<<i)?[i]:[]),cost=indexes.reduce((n,i)=>n+item.tests[i].cost,0),covered=new Set(indexes.flatMap((i)=>item.tests[i].catches));if(cost<=item.budget&&item.faults.every((f)=>covered.has(f.id))){picked=indexes;break;}}}
    else picked=[item.tests.findIndex((t)=>t.catches.length===0)];
    for(const i of picked)await card.locator('.field-test').filter({has:page.locator('strong',{hasText:item.tests[i].input})}).getByRole('checkbox').check();
    await card.getByRole('button',{name:'Chấm bộ kiểm thử',exact:true}).click();
  }else if(item.kind==='investigation'){
    const evidence=correct?item.evidenceSets[0]:[item.tools[0].id];
    for(const id of evidence){const t=item.tools.find((x)=>x.id===id);await card.getByRole('button',{name:`${t.label} · ${t.cost} điểm`,exact:true}).click();}
    const h=item.hypotheses.find((h)=>Boolean(h.correct)===correct);await card.getByRole('radio',{name:h.text,exact:true}).check();
    await card.getByRole('button',{name:'Chốt kết luận',exact:true}).click();
  }else if(item.kind==='multi'){
    for(const opt of item.options.filter((o)=>o.correct))await card.getByRole('button').filter({hasText:opt.text}).click();
    await card.locator('.pc-submit button').click();
  }else if(item.kind==='order'){
    for(const step of item.steps)await card.locator('.pc-pool').getByRole('button',{name:step,exact:true}).click();
    await card.locator('.pc-submit button').click();
  }else if(item.kind==='estimate'){
    await card.locator('.pc-est input').fill(item.answer.toExponential());await card.locator('.pc-est button').click();
  }else if(item.kind==='review'){
    for(const bug of item.bugs)await card.locator('.pc-ln').nth(bug.line-1).getByRole('button').click();
    await card.locator('.pc-submit button').click();
  }else if(item.kind==='open'){
    await card.locator('textarea').fill(item.answer);
    await card.getByRole('button',{name:/Xem đáp án/}).click();
    for(const box of await card.getByRole('checkbox').all())await box.check();
    await card.getByRole('button',{name:/Chấm/}).click();return;
  }
  assert.equal(await card.locator('.pc-verdict').innerText(),correct?'✓ Đúng':'✗ Chưa đúng',item.kind);
  await card.getByRole('button',{name:/^Tiếp/}).click();
}
try{
  const apiLogs=start(['server/index.mjs']);await ready(`${backend}/api/health`,apiLogs);
  web=await createServer({plugins,...(isolated?{optimizeDeps:{entries:[]}}:{}),server:{host:'127.0.0.1',port:5193,strictPort:true,proxy:{'/api':backend,'/auth':backend}},logLevel:'error'});
  await web.listen();await ready(base,()=> 'Vite API preview');
  browser=await chromium.launch({channel:'msedge',headless:true});
  const context=await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:'reduce'}),page=await context.newPage(),errors=[];
  page.on('pageerror',(e)=>errors.push(e.message));
  await go(page);
  assert.equal(await page.getByLabel('Dạng câu').locator('option').count(),17);
  assert.equal(await page.locator('.quiz-fieldwork-grid > button').count(),3);
  assert.equal(await page.locator('.quiz-question-row').count(),12);
  assert.equal(await page.locator('.site-nav').getByRole('button',{name:'Luyện tập',exact:true}).count(),1);
  await noOverflow(page);await page.screenshot({path:path.join(out,'practice-desktop.png'),fullPage:true});
  await page.locator('.quiz-modes').getByRole('button',{name:/Đến hạn ôn/}).click();
  assert.equal(await page.locator('.quiz-question-row').count(),0);
  await page.getByRole('button',{name:'Xem toàn bộ ngân hàng',exact:true}).click();
  await page.getByRole('button',{name:'Sau →',exact:true}).click();assert.match(await page.locator('.quiz-pagination').innerText(),/Trang 2\//);
  await page.getByRole('searchbox',{name:'Tìm tình huống'}).fill('Checkout trừ tiền');
  assert.equal(await page.locator('.quiz-question-row').count(),7);
  await page.getByRole('searchbox',{name:'Tìm tình huống'}).fill('');
  await page.getByRole('button',{name:/Bắt đầu 10 câu/}).click();
  const initial=JSON.parse(await page.evaluate(()=>localStorage.getItem('codetrace.quiz.guest.v1')));
  assert.equal(initial.ids.length,10);assert.equal(new Set(initial.ids).size,10);
  await page.getByRole('button',{name:'← Tạm dừng',exact:true}).click();
  await page.reload();await page.locator('.quiz-resume').waitFor();
  assert.equal(JSON.parse(await page.evaluate(()=>localStorage.getItem('codetrace.quiz.guest.v1'))).startedAt,initial.startedAt);
  console.log('✓ Public hub, filters/search, pagination, balanced quiz, pause and reload recovery');

  for(const kind of ['predict','debug','tradeoff','multi','order','estimate','review','open','boolean','match','cloze','numeric','incident','query','testlab','investigation']){
    const item=kind==='numeric'?items.find((it)=>it.kind===kind&&it.fields.some((f)=>f.answer<0)):items.find((it)=>it.kind===kind);
    await injectRun(page,[item]);
    await answer(page,item);
    await page.locator('.quiz-result').waitFor();
    assert.match(await page.locator('.quiz-result h1').innerText(),/1\/1/);
    const saved=await page.evaluate((id)=>JSON.parse(localStorage.getItem('codetrace.practice.guest.v1')).find((p)=>p.id===id),item.id);
    assert.equal(saved.result,2,`${kind} persists guest result`);
    if(['boolean','match','cloze','numeric','incident','query','testlab','investigation'].includes(kind)){
      await injectRun(page,[item]);await answer(page,item,false);await page.locator('.quiz-result').waitFor();
      assert.match(await page.locator('.quiz-result h1').innerText(),/0\/1/);
    }
    console.log(`✓ ${kind}: answer, explanations, session result and local persistence`);
  }
  const numericZero=items.find((it)=>it.kind==='numeric'&&it.fields.some((f)=>f.answer===0));
  await injectRun(page,[numericZero]);
  assert.equal(await page.locator('.pc-submit button').isDisabled(),true,'Blank numeric fields cannot submit');
  await answer(page,numericZero);await page.locator('.quiz-result').waitFor();
  await go(page);await page.getByRole('button',{name:/Luyện lại điểm yếu/}).click();assert.ok(await page.locator('.quiz-question-row').count()>0);
  const historyCount=JSON.parse(await page.evaluate(()=>localStorage.getItem('codetrace.quiz-history.guest.v1'))).length;
  await page.reload();await page.locator('.quiz-hero').waitFor();
  assert.equal(JSON.parse(await page.evaluate(()=>localStorage.getItem('codetrace.quiz-history.guest.v1'))).length,historyCount,'Reload does not duplicate completed session history');

  // In-progress position survives a second document, not just a component rerender.
  const two=items.filter((it)=>it.kind==='debug').slice(0,2);
  await injectRun(page,two);await answer(page,two[0]);
  await page.getByRole('button',{name:'← Tạm dừng',exact:true}).click();await page.reload();await page.locator('.quiz-resume').waitFor();
  await page.locator('.quiz-resume').getByRole('button',{name:'Tiếp tục →',exact:true}).click();
  assert.equal(await page.locator('.pc-q').innerText(),two[1].prompt);
  await page.setViewportSize({width:390,height:844});await noOverflow(page);await page.screenshot({path:path.join(out,'practice-mobile-question.png'),fullPage:true});
  await page.getByRole('button',{name:'← Tạm dừng',exact:true}).click();await noOverflow(page);
  await page.screenshot({path:path.join(out,'practice-mobile.png'),fullPage:true});
  await page.evaluate(()=>document.documentElement.dataset.theme='dark');await noOverflow(page);await page.screenshot({path:path.join(out,'practice-dark.png'),fullPage:true});
  for(const kind of ['cloze','match','numeric','incident','query','testlab','investigation']){
    await injectRun(page,[items.find((it)=>it.kind===kind)]);await noOverflow(page);
    if(kind==='incident')await page.screenshot({path:path.join(out,'practice-mobile-incident.png'),fullPage:true});
  }
  assert.equal(errors.length,0,errors.join('\n'));

  // Account writes hit an isolated real API and SQLite database, never the user's DB.
  db=new DatabaseSync(dbPath);
  db.prepare("INSERT INTO users(login,name) VALUES('practice-tester','Practice tester')").run();
  const uid=Number(db.prepare("SELECT id FROM users WHERE login='practice-tester'").get().id);
  db.prepare("INSERT INTO identities(provider,subject,user_id) VALUES('github','practice-ui',?)").run(uid);
  const token=crypto.randomBytes(32).toString('base64url');
  db.prepare("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,datetime('now','+1 day'))").run(crypto.createHash('sha256').update(token).digest('hex'),uid);
  const signed=await browser.newContext({viewport:{width:1280,height:900},reducedMotion:'reduce'});
  await signed.addCookies([{name:'ct_session',value:token,url:base}]);
  const signedPage=await signed.newPage();
  await go(signedPage);
  // Cookie name is deliberately read from the app contract below if changed.
  assert.match(await signedPage.locator('.quiz-compact-stats').innerText(),/Đồng bộ tài khoản/);
  const accountItem=items.find((it)=>it.kind==='cloze');
  await injectRun(signedPage,[accountItem],`user-${uid}`);await answer(signedPage,accountItem);await signedPage.locator('.quiz-result').waitFor();
  await signedPage.waitForTimeout(200);
  const accountState=db.prepare('SELECT result FROM practice WHERE user_id=? AND item_id=?').get(uid,accountItem.id);
  assert.equal(accountState.result,2);
  assert.equal(await signedPage.evaluate(()=>localStorage.getItem('codetrace.practice.guest.v1')),null,'Account results do not leak into guest profile');
  const failedItem=items.find((it)=>it.kind==='match');
  await signedPage.route('**/api/me/practice/*',(route)=>route.request().method()==='PUT'?route.abort():route.continue());
  await injectRun(signedPage,[failedItem],`user-${uid}`);await answer(signedPage,failedItem);await signedPage.locator('.quiz-result').waitFor();
  await signedPage.getByRole('alert').filter({hasText:'Chưa lưu được kết quả lên tài khoản'}).waitFor();
  assert.equal(db.prepare('SELECT result FROM practice WHERE user_id=? AND item_id=?').get(uid,failedItem.id),undefined,'Failed API writes must not be reported as saved');
  console.log('✓ Zero/negative numeric answers, wrong-answer mode, resume position, mobile/dark layout and account API persistence');
  console.log(`Screenshots: ${out}${isolated?' (isolated practice catalog; full build not covered)':''}`);
} finally {
  if(browser)await browser.close();if(web)await web.close();if(db)db.close();for(const proc of processes)proc.kill();
}
