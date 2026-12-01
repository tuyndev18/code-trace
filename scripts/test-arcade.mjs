import assert from 'node:assert/strict';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
const web=await createServer({server:{host:'127.0.0.1',port:5196,strictPort:true,hmr:false},logLevel:'error'});let browser;
try {
 const {MISSIONS,gradeMission,missionPlan}=await web.ssrLoadModule('/src/practice/missions.ts');
 for(const m of MISSIONS){const q=m.item,a=q.kind==='order'?q.steps.map((_,i)=>i):q.kind==='cloze'?q.blanks.map(b=>b.answer):[q.fields[0].answer];assert.equal(gradeMission(m,a).result,2);assert.notEqual(gradeMission(m,[]).result,2);if(q.kind==='order')assert.notEqual(gradeMission(m,a.map(n=>n+100)).result,2);if(m.mode==='capacity')for(let n=1;n<=m.limit;n++)assert.equal(gradeMission(m,[n]).result===2,n===a[0]);}
 const plan=missionPlan('mix',new Map(),()=>.5);assert.equal(plan.length,6);assert.equal(new Set(plan).size,6);for(const mode of ['flow','patch','capacity'])assert.equal(plan.filter(id=>MISSIONS.find(m=>m.id===id).mode===mode).length,mode==='capacity'?0:3);
 const weak=MISSIONS.find(m=>m.mode==='patch');assert.equal(missionPlan('patch',new Map([[weak.id,{result:0}]]),()=>.5)[0],weak.id);
 await web.listen();browser=await chromium.launch({channel:'msedge',headless:true});const p=await browser.newPage({viewport:{width:1440,height:1000},reducedMotion:'reduce'}),errors=[];p.on('pageerror',e=>errors.push(e.message));await p.route('**/api/me',route=>route.fulfill({status:401,contentType:'application/json',body:JSON.stringify({providers:{github:false,google:false}})}));
 const out=fs.mkdtempSync(path.join(os.tmpdir(),'ct-arcade-ui-'));
 await p.goto('http://127.0.0.1:5196/practice');await p.getByRole('button',{name:'Vào phiên 6 lượt →',exact:true}).click();await p.locator('.arc-board').waitFor();assert.equal(await p.locator('.arc-checkpoints > span').count(),6);
 await p.screenshot({path:path.join(out,'mission-desktop.png')});
 for(let round=0;round<6;round++){
  const title=await p.locator('.arc-session-head h1').innerText(),m=MISSIONS.find(x=>x.title===title),q=m.item;
  if(q.kind==='order'){
   assert.equal(await p.locator('.arc-flow li').count(),q.steps.length,'Flow begins with every block already placed');
   for(let i=0;i<q.steps.length;i++){const texts=await p.locator('.arc-step-text').evaluateAll(els=>els.map(el=>el.getAttribute('data-step-text'))),from=texts.indexOf(q.steps[i]);if(from!==i){if(i===0){await p.locator('.arc-step-text').nth(from).click();await p.locator('.arc-step-text').nth(i).click();}else await p.locator('.arc-flow li').nth(from).dragTo(p.locator('.arc-flow li').nth(i));}}
   await p.getByRole('button',{name:'Chốt lời giải →',exact:true}).click();
  }else if(q.kind==='cloze'){
   for(const blank of q.blanks)await p.locator('.arc-patch-choice').filter({hasText:blank.label}).getByRole('button').nth(blank.answer).click();
  }else{const input=p.getByRole('slider',{name:'Số worker',exact:true});await input.focus();await input.press('Home');for(let n=1;n<q.fields[0].answer;n++)await input.press('ArrowRight');await input.press('Enter');}
  await p.getByText('✦ Chính xác!',{exact:true}).waitFor();
  await p.getByRole('button',{name:'Ở lại đọc lời giải',exact:true}).click();
  if(round===2){await p.setViewportSize({width:390,height:844});assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await p.screenshot({path:path.join(out,'mission-mobile.png'),fullPage:true});await p.setViewportSize({width:1440,height:1000});}
  await p.getByRole('button',{name:'Nhiệm vụ tiếp →',exact:true}).click();
 }
 await p.getByRole('heading',{name:'Bạn đã giải trọn phiên này!',exact:true}).waitFor();assert.ok((await p.locator('.arc-finish').innerText()).includes('6/6'));
 await p.reload();await p.getByRole('heading',{name:'Bạn đã giải trọn phiên này!',exact:true}).waitFor();
 assert.equal(await p.evaluate(()=>JSON.parse(localStorage.getItem('codetrace.practice.guest.v1')).filter(x=>x.id.includes('.arcade-')&&x.result===2).length),6);
 await p.getByRole('button',{name:'Lượt mới',exact:true}).click();
 const firstTitle=await p.locator('.arc-session-head h1').innerText(),first=MISSIONS.find(m=>m.title===firstTitle);
 for(let i=0;i<first.item.steps.length;i++){const texts=await p.locator('.arc-step-text').evaluateAll(els=>els.map(el=>el.getAttribute('data-step-text'))),from=texts.indexOf(first.item.steps[i]);if(from!==i){await p.locator('.arc-step-text').nth(from).click();await p.locator('.arc-step-text').nth(i).click();}}
 await p.getByRole('button',{name:'Chốt lời giải →',exact:true}).click();await p.waitForFunction(title=>document.querySelector('.arc-session-head h1')?.textContent!==title,firstTitle);
 // Inspect each authored workspace, including playback, direct resource selection,
 // and the primary action at the laptop and phone sizes used by learners.
 for(const m of MISSIONS){
  await p.evaluate(m=>{localStorage.setItem(`codetrace.arcade.guest.${m.mode}.v1`,JSON.stringify({version:1,ids:[m.id],results:[],startedAt:new Date().toISOString(),label:'Kiểm tra thực hành'}));localStorage.setItem(`codetrace.arcade.guest.${m.mode}.v1.auto`,'false');},m);
  await p.setViewportSize({width:1366,height:768});await p.goto(`http://127.0.0.1:5196/practice?arena=${m.mode}`);await p.locator('.arc-board').waitFor();
  const primary=p.getByRole('button',{name:'Chốt lời giải →',exact:true}),bounds=await primary.boundingBox();assert.ok(bounds.y>=0&&bounds.y+bounds.height<=768,`${m.title}: primary action remains in view`);
  assert.equal(await p.locator('.arc-situation').isVisible(),true);
  if(m.mode==='flow'){
   await p.getByRole('button',{name:'▷ Chạy thử luồng',exact:true}).click();await p.locator('.arc-flow > .is-blocked').waitFor({timeout:7000});
   assert.ok((await p.locator('.seq-observation').innerText()).length>30);
   await p.locator('.arc-step-text').nth(0).click();await p.locator('.arc-step-text').nth(1).click();assert.equal(await p.locator('.arc-flow > .is-blocked').count(),0,'Editing clears stale playback');
  }else if(m.mode==='patch'){
   assert.equal(await p.getByText('Hiện trạng trước khi sửa',{exact:true}).isVisible(),true);
   const first=m.item.blanks[0];await p.locator('.arc-patch-choice').nth(0).getByRole('button').nth(first.answer).click();
   assert.equal(await p.getByText('Kết quả với lựa chọn của bạn',{exact:true}).isVisible(),true);
   const second=m.item.blanks[1];await p.locator('.arc-patch-choice').nth(1).getByRole('button').nth(second.answer).click();await p.getByText('✦ Chính xác!',{exact:true}).waitFor();
  }else{
   assert.ok(Number(await p.locator('.capacity-queue header b').innerText())>0);
   await p.getByRole('button',{name:`Dùng ${m.limit} worker`,exact:true}).click();assert.equal(await p.locator('.arc-resource-meters > div').nth(1).getAttribute('class'),'is-over','Excess workers visibly exceed budget');
   await p.getByRole('button',{name:`Dùng ${m.item.fields[0].answer} worker`,exact:true}).click();assert.equal(await p.locator('.capacity-queue header b').innerText(),'0');
  }
  await p.screenshot({path:path.join(out,`${m.id}-laptop.png`)});
  await p.setViewportSize({width:390,height:844});assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  const action=await p.locator('.arc-dock .arc-primary').boundingBox();assert.ok(action.x>=0&&action.x+action.width<=390&&action.y+action.height<=844,`${m.title}: phone action remains visible`);
  await p.screenshot({path:path.join(out,`${m.id}-phone.png`),fullPage:true});
 }
 assert.deepEqual(errors,[]);console.log('Nine mission rubrics and workspaces, playback, before/after feedback, resource controls, touch/keyboard/drag, laptop/phone layout, auto-advance and persisted results passed.');console.log(`Screenshots: ${out}`);
}finally{if(browser)await browser.close();await web.close();}
