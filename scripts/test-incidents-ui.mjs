import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright-core';

const out=fs.mkdtempSync(path.join(os.tmpdir(),'ct-incidents-ui-')), dbPath=path.join(out,'test.db');
const base='http://127.0.0.1:5189',backend='http://127.0.0.1:8829',processes=[];
const env={...process.env,PORT:'8829',DATABASE_PATH:dbPath,APP_URL:base,SERVE_STATIC:'false',AUTO_BUILD:'false',COOKIE_SECURE:'false',GITHUB_CLIENT_ID:'ui-test',GITHUB_CLIENT_SECRET:'ui-test'};
let browser,db;
function start(args,extra={}){const child=spawn(process.execPath,args,{env:{...env,...extra},stdio:['ignore','pipe','pipe']});let logs='';child.stdout.on('data',d=>logs+=d);child.stderr.on('data',d=>logs+=d);processes.push(child);return()=>logs;}
async function ready(url,logs){for(let i=0;i<100;i++){try{if((await fetch(url)).ok)return;}catch{}await new Promise(r=>setTimeout(r,150));}throw Error(logs());}
const visible=(l)=>l.waitFor({state:'visible',timeout:30000});
async function noOverflow(p){const s=await p.evaluate(()=>({w:innerWidth,doc:document.documentElement.scrollWidth}));assert.ok(s.doc<=s.w+1,JSON.stringify(s));}
try{
  const apiLogs=start(['server/index.mjs']);await ready(backend+'/api/health',apiLogs);
  const viteLogs=start(['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port','5189','--strictPort'],{API_URL:backend});await ready(base,viteLogs);
  db=new DatabaseSync(dbPath);db.prepare("INSERT INTO users(login,name) VALUES('detective','Người điều tra')").run();db.prepare("INSERT INTO identities(provider,subject,user_id) VALUES('github','incident-ui',1)").run();
  const token=crypto.randomBytes(32).toString('base64url');db.prepare("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,1,datetime('now','+1 day'))").run(crypto.createHash('sha256').update(token).digest('hex'));
  browser=await chromium.launch({channel:'msedge',headless:true});const context=await browser.newContext({viewport:{width:1600,height:1000},reducedMotion:'reduce'});const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  const go=(p)=>page.goto(base+p,{waitUntil:'domcontentloaded',timeout:60000});
  await go('/incidents');await visible(page.getByRole('heading',{name:'Phòng điều tra sự cố',exact:true}));await visible(page.getByText('Lưu cuộc điều tra của riêng bạn',{exact:true}));
  await context.addCookies([{name:'ct_session',value:token,url:base,httpOnly:true,sameSite:'Lax'}]);await page.reload({waitUntil:'domcontentloaded'});await visible(page.locator('.ir-case').last());assert.equal(await page.locator('.ir-case').count(),8);
  await page.screenshot({path:path.join(out,'incidents-catalog-desktop.png')});
  await page.getByRole('button',{name:'Bắt đầu điều tra →',exact:true}).click();await visible(page.getByRole('heading',{name:'Bạn vừa nhận ca trực',exact:true}));
  assert.equal(await page.locator('#ir-approach').count(),0,'Do not show remediation before diagnosis');assert.equal(await page.locator('.ir-probe').count(),0,'No unopened evidence');
  await page.screenshot({path:path.join(out,'incident-intake-desktop.png')});
  const runPath=new URL(page.url()).pathname;
  await page.locator('.ir-tools').getByRole('button',{name:/Metrics & tải hệ thống/}).click();await visible(page.getByRole('heading',{name:'Metrics trong cửa sổ sự cố',exact:true}));
  await page.locator('.ir-tools').getByRole('button',{name:/Trace một request/}).click();await visible(page.getByRole('heading',{name:'Trace một request',exact:true}));
  assert.ok((await page.locator('.ir-probe pre').innerText()).includes('21 DB spans'));
  await page.locator('#ir-notes').fill('Có 21 lượt truy vấn cho mỗi request; API còn rảnh, cần kiểm tra công việc dư thừa tại database.');await page.getByRole('button',{name:'Lưu ghi chú',exact:true}).click();await visible(page.getByText('Đã đồng bộ với tài khoản',{exact:true}));
  await page.screenshot({path:path.join(out,'incident-evidence-desktop.png')});
  await page.reload({waitUntil:'domcontentloaded'});await visible(page.locator('#ir-notes'));assert.ok((await page.locator('#ir-notes').inputValue()).includes('21 lượt'));
  await page.locator('#ir-cause').selectOption('a');await page.getByLabel('Metrics trong cửa sổ sự cố',{exact:true}).check();await page.getByLabel('Trace một request',{exact:true}).check();
  await page.locator('#ir-reasoning').fill('Tôi nghi ngờ CPU API thiếu năng lực, dù trace cần được đối chiếu kỹ hơn với công việc database.');await page.getByRole('button',{name:'Kiểm tra chẩn đoán →',exact:true}).click();await visible(page.getByText('Cần kiểm tra lại giả thuyết',{exact:true}));assert.equal(await page.locator('#ir-approach').count(),0);
  await page.locator('#ir-cause').selectOption('b');await page.locator('#ir-reasoning').fill('Metrics cho thấy áp lực database cao; trace có 21 DB spans cho mỗi request trong khi API logic chỉ 3ms. Thêm máy API không giảm số truy vấn mỗi request.');await page.getByRole('button',{name:'Kiểm tra chẩn đoán →',exact:true}).click();await visible(page.getByText('✓ Chẩn đoán phù hợp',{exact:true}));
  await page.locator('#ir-approach').selectOption('2');await page.locator('#ir-safety').selectOption('c');await page.locator('#ir-prediction').fill('Tăng máy API có thể không giảm hàng chờ database vì vẫn có 21 query cho mỗi request.');await page.getByRole('button',{name:'Chạy thí nghiệm →',exact:true}).click();await visible(page.getByText('Thí nghiệm chưa đạt',{exact:true}));
  await page.locator('#ir-approach').selectOption('0');await page.locator('#ir-prediction').fill('Gom query và index giảm lượng công việc database; vẫn trả đủ khách hàng đúng cho 20 đơn.');await page.getByRole('button',{name:'Chạy thí nghiệm →',exact:true}).click();await visible(page.getByText('✓ Thí nghiệm đạt',{exact:true}));
  await visible(page.locator('.ir-evidence .stage'));assert.ok(await page.locator('.ch-scene-notes').count()>0);
  await page.screenshot({path:path.join(out,'incident-experiment-desktop.png')});await noOverflow(page);
  await page.locator('#ir-report').fill('Nguyên nhân là N+1, mỗi request tạo 21 lượt truy vấn và làm database quá tải dù API còn rảnh. Metrics và trace xác nhận điều này. Gom query kèm index giảm công việc, đổi lại cần kiểm tra mapping customer và chi phí ghi của index.');await page.getByRole('button',{name:'Lưu báo cáo & kết thúc ca',exact:true}).click();await visible(page.getByRole('heading',{name:'Kết luận sự cố',exact:true}));assert.ok((await page.locator('.ir-report').innerText()).includes('N+1'));
  await page.reload({waitUntil:'domcontentloaded'});await visible(page.getByRole('heading',{name:'Kết luận sự cố',exact:true}));assert.equal(db.prepare('SELECT COUNT(*) AS n FROM incident_runs WHERE completed_at IS NOT NULL').get().n,1);
  console.log('✓ Real UI: hidden evidence → tools → saved notes → diagnosis feedback → failed/passed fix → persisted report');
  await page.locator('.ir-tools').getByRole('button',{name:'⇄ Thí nghiệm trước/sau',exact:true}).click();
  for(const width of [360,390,768,1440]){await page.setViewportSize({width,height:900});await noOverflow(page);}
  await page.setViewportSize({width:390,height:844});
  await page.waitForFunction(()=>document.querySelector('[aria-label="Góc nhìn mô phỏng"]').value==='after');
  assert.ok((await page.locator('.ir-evidence .stage').getAttribute('viewBox')).endsWith('300'));
  const timeline=await page.locator('.ch-timeline').inputValue();
  await page.getByLabel('Góc nhìn mô phỏng',{exact:true}).selectOption('before');
  assert.equal(await page.locator('.ch-timeline').inputValue(),timeline,'Changing viewpoint keeps the same timeline');
  await page.getByLabel('Góc nhìn mô phỏng',{exact:true}).selectOption('after');
  await page.screenshot({path:path.join(out,'incident-workspace-mobile.png'),fullPage:true});
  await page.setViewportSize({width:1600,height:1000});await page.getByRole('button',{name:'Đổi giao diện sáng/tối',exact:true}).click();await page.screenshot({path:path.join(out,'incident-workspace-dark.png')});
  await go('/incidents');await visible(page.locator('.ir-history'));await page.locator('.ir-history > summary').click();assert.ok((await page.locator('.ir-history').innerText()).includes('Danh sách đơn hàng'));
  const card=page.locator('.ir-case').filter({hasText:'API nhẹ cũng chậm'});await card.getByRole('button',{name:'Nhận ca →',exact:true}).click();await visible(page.locator('#ir-notes'));
  await page.route('**/api/me/incidents/runs/*/actions',async route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Mất kết nối thử nghiệm'})}),{times:1});
  await page.locator('.ir-tools').getByRole('button',{name:/Log theo thời gian/}).click();await visible(page.getByRole('alert'));assert.ok((await page.getByRole('alert').innerText()).includes('Mất kết nối'));
  await page.getByRole('button',{name:'Thử lưu lại',exact:true}).click();await visible(page.getByRole('heading',{name:'Log theo thời gian',exact:true}));assert.equal(db.prepare("SELECT revision FROM incident_runs WHERE incident_id='unresponsive-api'").get().revision,1);
  await go('/me');await visible(page.getByRole('link',{name:'Nhận ca điều tra →',exact:true}));await go(runPath);await visible(page.getByRole('heading',{name:'Kết luận sự cố',exact:true}));
  assert.deepEqual(errors,[]);console.log('✓ Mobile/dark, existing profile entry, restored deep links, retry without duplicate action; no JS errors');console.log(`Screenshots: ${out}`);
}finally{if(browser)await browser.close();if(db)db.close();for(const p of processes)p.kill();}
