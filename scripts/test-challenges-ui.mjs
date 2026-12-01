// Real Edge browser, isolated API and database. Run with npm run test:challenges:ui.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright-core';
import { CHALLENGES, simulate } from '../src/challenges/model.mjs';
import { createServer } from 'vite';

const catalog = JSON.parse(fs.readFileSync('src/challenges/lesson-catalog.json', 'utf8'));
const contentServer = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'error' });
let practiceItems;
try { practiceItems = (await contentServer.ssrLoadModule('/src/practice/index.ts')).ITEMS; } finally { await contentServer.close(); }
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-challenges-ui-'));
const dbPath = path.join(out, 'test.db');
const base = 'http://127.0.0.1:5187', backend = 'http://127.0.0.1:8807';
const env = { ...process.env, PORT: '8807', DATABASE_PATH: dbPath, SERVE_STATIC: 'false', AUTO_BUILD: 'false', COOKIE_SECURE: 'false', APP_URL: base,
  GITHUB_CLIENT_ID: 'ui-test', GITHUB_CLIENT_SECRET: 'ui-test', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' };
const processes = [];
let browser, db;
function start(args, extra = {}) {
  const child = spawn(process.execPath, args, { env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stdout.on('data', (d) => { logs += d; }); child.stderr.on('data', (d) => { logs += d; });
  processes.push(child); return () => logs;
}
async function ready(url, logs) {
  for (let i=0;i<120;i++) { try { if ((await fetch(url)).ok) return; } catch {} await new Promise((r) => setTimeout(r,250)); }
  throw Error(`${url} not ready: ${logs()}`);
}
async function visible(locator) { await locator.waitFor({ state: 'visible', timeout: 30000 }); }
async function noOverflow(page) {
  const m = await page.evaluate(() => ({ width: innerWidth, document: document.documentElement.scrollWidth }));
  assert.ok(m.document <= m.width + 1, `Horizontal document overflow: ${JSON.stringify(m)}`);
}
try {
  const serverLogs = start(['server/index.mjs']); await ready(`${backend}/api/health`, serverLogs);
  const viteLogs = start(['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port','5187','--strictPort'], { API_URL: backend }); await ready(base, viteLogs);
  db = new DatabaseSync(dbPath);
  db.prepare("INSERT INTO users(login,name) VALUES('ui-tester','Người học thử nghiệm')").run();
  db.prepare("INSERT INTO identities(provider,subject,user_id) VALUES('github','ui-1',1)").run();
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,1,datetime('now','+1 day'))").run(crypto.createHash('sha256').update(token).digest('hex'));
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, reducedMotion: 'reduce' });
  const page = await context.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const go = (path) => page.goto(base + path, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await go('/challenges');
  await visible(page.locator('.ch-roadmap-node').first());
  assert.equal(await page.locator('.ch-roadmap-node').count(), catalog.length + CHALLENGES.length);
  assert.equal(await page.getByRole('tablist').count(), 0, 'Roadmap must be continuous, not tabs');
  assert.equal(await page.locator('.ch-roadmap-map').count(), 1);
  assert.equal(await page.locator('.ch-roadmap-unit.is-expanded').count(), 1, 'Open the current chapter by default');
  const compactHeight = await page.evaluate(() => document.documentElement.scrollHeight);
  assert.ok(compactHeight < 5000, 'The overview must not require scrolling through every exercise');
  await visible(page.locator('.ch-roadmap-wires path').first());
  await noOverflow(page);
  await page.screenshot({ path: path.join(out,'roadmap-desktop.png') });
  const lastKey = await page.locator('.ch-roadmap-unit').last().getAttribute('id');
  await page.getByLabel('Nhảy đến chặng',{exact:true}).selectOption(lastKey.slice(5));
  await page.waitForFunction((id) => { const r=document.getElementById(id)?.querySelector('header').getBoundingClientRect();return r&&r.top>=0&&r.bottom<=innerHeight; },lastKey);
  assert.equal(await page.locator('.ch-roadmap-unit').last().locator('.ch-roadmap-unit-toggle').getAttribute('aria-expanded'),'true');
  await page.getByRole('button',{name:'◎ Về bài đang học',exact:true}).click();
  await page.waitForFunction(() => { const r=document.querySelector('.ch-roadmap-node.is-next').getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight; });
  await page.locator('.ch-roadmap-unit-toggle').nth(1).focus();
  await page.locator('.ch-roadmap-unit-toggle').nth(1).press('Enter');
  assert.equal(await page.locator('.ch-roadmap-unit-toggle').nth(1).getAttribute('aria-expanded'),'true');
  await page.locator('.ch-roadmap-unit-toggle').nth(1).press('Enter');
  assert.equal(await page.locator('.ch-roadmap-unit-toggle').nth(1).getAttribute('aria-expanded'),'false');
  await page.getByRole('button',{name:'Mở toàn bộ chặng',exact:true}).click();
  await visible(page.locator('.ch-roadmap-node').last());
  assert.equal(await page.locator('.ch-roadmap-node:visible').count(), catalog.length + CHALLENGES.length);
  // Density must stay compact as the catalog grows; a fixed total height assumed 202 lessons.
  const expanded = await page.evaluate(() => {
    const grids = [...document.querySelectorAll('.ch-roadmap-grid')];
    const rows = grids.reduce((sum, grid) => sum + Math.ceil(grid.children.length / 6), 0);
    return {
      height: document.documentElement.scrollHeight,
      budget: 1000 + rows * 180 + grids.length * 150,
      maxNodeHeight: Math.max(...[...document.querySelectorAll('.ch-roadmap-node')].map(node => node.getBoundingClientRect().height)),
    };
  });
  assert.ok(expanded.maxNodeHeight <= 170, `Roadmap nodes remain compact: ${JSON.stringify(expanded)}`);
  assert.ok(expanded.height < expanded.budget, `Expanded roadmap density: ${JSON.stringify(expanded)}`);
  const firstGrid = page.locator('.ch-roadmap-grid').first();
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('.ch-roadmap-grid')).gridTemplateColumns.split(' ').length===6);
  const pins = await firstGrid.locator('.ch-roadmap-node-icon').evaluateAll((els)=>els.slice(0,7).map((el)=>({x:el.getBoundingClientRect().x,y:el.getBoundingClientRect().y})));
  assert.ok(pins[5].x>pins[0].x&&pins[6].y>pins[5].y,'The path wraps into the next row');
  assert.ok(Math.abs(pins[6].x-pins[5].x)<2,'The connection continues from the end of the previous row');
  await page.mouse.wheel(0,800);
  await page.waitForFunction(() => scrollY > 300);
  assert.ok(await page.locator('.ch-hero').evaluate((el)=>el.getBoundingClientRect().bottom < 0),'The introduction scrolls away naturally');
  assert.equal(await page.locator('.ch-roadmap-stages').evaluate((el)=>getComputedStyle(el).overflowY),'visible','The map has no nested scroller');
  await page.screenshot({path:path.join(out,'roadmap-expanded-desktop.png')});
  await page.getByRole('button',{name:'Thu gọn các chặng',exact:true}).click();
  assert.equal(await page.locator('.ch-roadmap-unit.is-expanded').count(),1);
  await page.locator('.ch-roadmap-levels a').last().click();
  const senior = page.locator('.ch-roadmap-unit').filter({has:page.locator('.ch-roadmap-unit-kicker').filter({hasText:/Senior/})}).first();
  await visible(senior.locator('.ch-roadmap-unit-body'));
  assert.equal(await senior.locator('.ch-roadmap-unit-toggle').getAttribute('aria-expanded'),'true');
  await page.waitForFunction((id) => document.getElementById(id)?.getBoundingClientRect().top < 40,await senior.getAttribute('id'));
  console.log(`✓ Roadmap covers ${catalog.length} lessons + ${CHALLENGES.length} cases; compact overview, chapter/level jumps, keyboard expansion and continuous paths`);

  // Native simulations preserve the actual lesson view, highlighted source and frame narration.
  for (const id of ['binary-numbers','tcp-handshake','transactions-acid','event-loop','raft','collab-editing']) {
    await go(`/challenges/lab-${id}`);
    await visible(page.getByRole('button',{name:'Tái hiện bài toán →',exact:true}));
    assert.ok((await page.locator('.ch-incident').innerText()).length > 70);
    await page.getByRole('button',{name:'Tái hiện bài toán →',exact:true}).click();
    await visible(page.locator('.native-stage svg'));
    await page.getByRole('button',{name:'Bước tiếp',exact:true}).click();
    await page.getByRole('button',{name:'Code & log',exact:true}).click();
    assert.ok((await page.locator('.native-tools').innerText()).length > 100);
    await noOverflow(page);
  }
  await page.screenshot({ path: path.join(out,'native-workspace-desktop.png') });
  assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 2), 'Desktop workspace fits viewport');
  console.log('✓ Actual lesson simulations, frame narration and code render across Fresher → Senior');

  // Complete three different question types through the UI, then persist/restore the experiment.
  await context.addCookies([{ name:'ct_session',value:token,url:base,httpOnly:true,sameSite:'Lax' }]);
  assert.equal((await page.request.get(`${base}/api/me`)).status(),200,'Test session must be authenticated');
  await go('/challenges/lab-id-generation');
  await page.getByRole('button',{name:'Tái hiện bài toán →',exact:true}).click();
  await page.getByRole('button',{name:'3. Thử phương án',exact:true}).click();
  await page.locator('#native-hypothesis').fill('Hai node cùng worker ID có thể phát ID trùng khi timestamp và sequence trùng.');
  await page.getByRole('button',{name:'Đối chiếu và kiểm chứng →',exact:true}).click();
  const savedPractice = (id) => page.waitForResponse((r) => r.url().endsWith(`/practice/${id}`) && r.request().method()==='PUT');
  const verification = catalog.find((c)=>c.id==='id-generation').questions.filter((q)=>q.kind!=='open').slice(0,4);
  for (const item of verification) {
    const q = practiceItems.find((q)=>q.id===item.id);
    let submit;
    if (['debug','predict','tradeoff'].includes(q.kind)) submit = () => page.locator('.pc-opts button').filter({hasText:q.options.find((o)=>o.correct).text}).click();
    else if (q.kind==='multi') {
      for(const o of q.options.filter((o)=>o.correct)) await page.locator('.pc-opts button').filter({hasText:o.text}).click();
      submit = () => page.locator('.pc-submit button').click();
    } else if (q.kind==='review') {
      for(const bug of q.bugs) await page.locator('.pc-ln button').nth(bug.line-1).click();
      submit = () => page.locator('.pc-submit button').click();
    } else if(q.kind==='estimate') { await page.locator('.pc-est input').fill(String(q.answer)); submit=()=>page.locator('.pc-est input').press('Enter'); }
    else if(q.kind==='order') { for(const step of q.steps)await page.locator('.pc-pool button').filter({hasText:step}).click(); submit=()=>page.locator('.pc-submit button').click(); }
    else throw Error(`Unsupported verification ${q.kind}`);
    await Promise.all([savedPractice(q.id),submit()]);
    await page.locator('.pc-foot-act .is-primary').click();
  }
  await page.locator('#native-reflection').fill('Worker ID phải độc nhất, sequence không được quấn trong cùng timestamp. Clock lùi cần dừng hoặc dùng logical time có giới hạn; unique constraint bảo vệ dữ liệu.');
  await page.getByRole('button',{name:'Hoàn tất thử thách',exact:true}).click();
  await visible(page.getByText('✓ Đã hoàn thành thử thách',{exact:true}));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM lesson_challenges').get().n,1);
  await page.reload({waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Kiểm chứng',exact:true}).click();
  await visible(page.getByText('✓ Đã hoàn thành thử thách',{exact:true}));
  const revisedReflection = 'Worker ID phải độc nhất trên mọi node. Khi clock lùi, dừng phát ID hoặc dùng logical time có giới hạn; vẫn cần unique constraint để bảo vệ dữ liệu.';
  await page.locator('#native-reflection').fill(revisedReflection);
  await page.getByRole('button',{name:'Hoàn tất thử thách',exact:true}).click();
  await visible(page.getByText('✓ Đã hoàn thành thử thách',{exact:true}));
  assert.equal(db.prepare('SELECT reflection FROM lesson_challenges').get().reflection,revisedReflection);
  console.log(`✓ Native challenge validates ${verification.map(q=>q.kind).join('/')}, saves snapshots, restores completion and accepts revised conclusions`);
  await page.getByLabel('Chọn thử thách trong lộ trình',{exact:true}).selectOption('lab-tls-handshake');
  await visible(page.getByRole('button',{name:'Tái hiện bài toán →',exact:true}));
  assert.ok((await page.locator('.crumb-title').innerText()).includes('TLS'));
  console.log('✓ In-app navigation resets saved state before opening another native simulation');

  // Applied cases start with the incident, then evidence, diagnosis, remediation and verification.
  await go('/challenges/n-plus-one');
  await visible(page.getByRole('button',{name:'Tái hiện sự cố để chẩn đoán →',exact:true}));
  assert.equal(await page.locator('.ch-approaches').count(),0,'Do not reveal the fix before diagnosis');
  await page.screenshot({path:path.join(out,'incident-intake-desktop.png')});
  await page.getByRole('button',{name:'Tái hiện sự cố để chẩn đoán →',exact:true}).click();
  await visible(page.locator('#ch-suspect'));
  await visible(page.locator('.ch-scene-notes').getByText(/công việc đang chờ/));
  await page.locator('#ch-suspect').selectOption('Database');
  await page.locator('#ch-diagnosis-reason').fill('Database có hàng chờ trong khi ứng dụng còn slot rảnh. Có 21 query cho mỗi request.');
  await page.getByRole('button',{name:'Từ chẩn đoán → chọn cách khắc phục',exact:true}).click();
  await visible(page.locator('.ch-approaches'));
  await page.screenshot({path:path.join(out,'before-after-comparison-desktop.png')});
  await page.getByRole('button',{name:/PHƯƠNG ÁN 3/}).click();
  assert.ok((await page.locator('.ch-status').innerText()).includes('chưa giải quyết'));
  await page.getByRole('tab',{name:'Tự thử phương án',exact:true}).click();
  await page.getByLabel('Cách lấy dữ liệu',{exact:true}).selectOption('batch');
  await page.getByLabel('Index trên order_id',{exact:true}).selectOption('on');
  await page.locator('#ch-hypothesis').fill('Gom query giảm công việc trùng, index giảm chi phí tra cứu còn lại.');
  await page.getByRole('button',{name:'Chạy thí nghiệm →',exact:true}).click();
  await visible(page.getByText('✓ Thí nghiệm đã lưu vào tài khoản.',{exact:true}));
  await page.locator('#ch-reflection').fill('Từ 21 query xuống 2 giúp DB hết hàng chờ. Index giảm thời gian tra cứu, đổi lại tốn dung lượng và chi phí ghi.');
  await page.getByRole('button',{name:'Lưu giải thích & hoàn tất',exact:true}).click();
  await visible(page.getByRole('heading',{name:'✓ Đã hoàn thành thử thách',exact:true}));
  console.log('✓ Incident → diagnosis → alternative fixes/trade-offs → verified completion');

  await page.getByRole('button',{name:'Thử ở mức tải mới →',exact:true}).click();
  await visible(page.getByRole('button',{name:'Tái hiện sự cố để chẩn đoán →',exact:true}));
  assert.equal(await page.locator('.ch-approaches').count(),0);
  console.log('✓ Transfer workload starts with a fresh incident');

  // Every authored applied case has an intake and an actual overloaded baseline.
  for (const c of CHALLENGES) {
    assert.equal(simulate(c,c.defaults).passed,false);
    await go(`/challenges/${c.id}`);
    if (c.id==='n-plus-one') continue; // persisted completion intentionally restores verification
    await visible(page.getByRole('button',{name:'Tái hiện sự cố để chẩn đoán →',exact:true}));
    assert.ok((await page.locator('.ch-incident').innerText()).length > 65);
  }
  await go('/challenges/lab-threads-sync');
  await page.getByRole('button',{name:'Tái hiện bài toán →',exact:true}).click();
  for (const width of [360,390,768,1440]) { await page.setViewportSize({width,height:900}); await noOverflow(page); }
  await page.setViewportSize({width:390,height:844});
  await page.screenshot({path:path.join(out,'native-workspace-mobile.png'),fullPage:true});
  await go('/challenges');
  await visible(page.locator('.ch-roadmap-map'));
  await noOverflow(page);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollHeight)<6500,'Mobile overview must remain compact');
  await visible(page.locator('.ch-roadmap-wires path').first());
  await page.screenshot({path:path.join(out,'roadmap-mobile.png')});
  await page.setViewportSize({width:1600,height:1000});
  await page.getByRole('button',{name:'Đổi giao diện sáng/tối',exact:true}).click();
  await page.screenshot({path:path.join(out,'roadmap-dark.png')});
  await go('/path'); await visible(page.locator('.journey:not(.journey-horizontal)'));
  await go('/challenges/lab-not-a-lesson'); await visible(page.getByRole('heading',{name:'Không tìm thấy thử thách'}));
  assert.deepEqual(errors,[]);
  console.log('✓ Desktop/mobile/dark layouts, original learning roadmap and unknown routes; no JS errors');
  console.log(`Screenshots: ${out}`);
} finally {
  if(browser)await browser.close(); if(db)db.close(); for(const p of processes)p.kill();
}
