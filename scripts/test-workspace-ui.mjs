import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright-core';

const output = fs.mkdtempSync(path.join(os.tmpdir(), 'codetrace-workspace-ui-'));
const databasePath = path.join(output, 'test.db');
const reservation = net.createServer();
await new Promise((resolve, reject) => { reservation.once('error', reject); reservation.listen(0, '127.0.0.1', resolve); });
const port = reservation.address().port;
await new Promise((resolve) => reservation.close(resolve));
const base = `http://127.0.0.1:${port}`;
const proc = spawn(process.execPath, ['server/index.mjs'], {
  env: { ...process.env, PORT: String(port), APP_URL: base, DATABASE_PATH: databasePath,
    SERVE_STATIC: 'true', AUTO_BUILD: 'false', COOKIE_SECURE: 'false',
    GITHUB_CLIENT_ID: 'workspace-test', GITHUB_CLIENT_SECRET: 'workspace-test', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '', browser, database;
proc.stdout.on('data', (d) => { logs += d; });
proc.stderr.on('data', (d) => { logs += d; });
try {
  let ready = false;
  for (let attempt = 0; attempt < 120; attempt++) {
    if (proc.exitCode !== null) throw Error(logs);
    try { if (logs.includes('CodeTrace server:') && (await fetch(`${base}/api/health`)).ok) { ready = true; break; } } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(ready, logs);
  database = new DatabaseSync(databasePath);
  const uid = Number(database.prepare("INSERT INTO users(login,name) VALUES('workspace-ui','Người học thử')").run().lastInsertRowid);
  database.prepare("INSERT INTO identities(provider,subject,user_id) VALUES('github','workspace-ui',?)").run(uid);
  database.prepare("INSERT INTO activity(user_id,kind,lesson_id,at,day) VALUES(?,'visit','indexing',datetime('now','-10 days'),date('now','-10 days'))").run(uid);
  const token = crypto.randomBytes(32).toString('base64url');
  database.prepare("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,datetime('now','+1 day'))")
    .run(crypto.createHash('sha256').update(token).digest('hex'), uid);
  const headers = { Cookie: `ct_session=${token}`, 'X-CodeTrace': '1', 'Content-Type': 'application/json' };
  const executablePath = [process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe'].filter(Boolean).find((p) => fs.existsSync(p));
  assert.ok(executablePath, 'Install Edge/Chrome or set PLAYWRIGHT_CHROMIUM_EXECUTABLE.');
  browser = await chromium.launch({ executablePath, headless: true, args: ['--disable-extensions', '--disable-features=msDownloadsHub,DownloadBubble,DownloadBubbleV2'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
  await context.addCookies([{ name: 'ct_session', value: token, url: base }]);
  const page = await context.newPage(), errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const noOverflow = async () => {
    const dimensions = await page.evaluate(() => ({ width: innerWidth, document: document.documentElement.scrollWidth }));
    assert.ok(dimensions.document <= dimensions.width + 1, `Horizontal overflow: ${JSON.stringify(dimensions)}`);
  };
  const go = async (route, testId) => {
    const response = await page.goto(base + route, { waitUntil: 'networkidle', timeout: 60000 });
    assert.equal(response.status(), 200, route);
    await page.getByTestId(testId).waitFor({ state: 'visible', timeout: 30000 });
    await noOverflow();
  };
  await go('/learn', 'learning-skills');
  assert.equal((await page.locator('[data-testid="learning-skills"]').innerText()).includes('Chưa'), true);
  await page.screenshot({ path: path.join(output, 'skills-desktop.png'), fullPage: true });
  await go('/learn?tab=stories', 'learning-stories');
  await page.screenshot({ path: path.join(output, 'stories-desktop.png'), fullPage: true });
  await go('/learn?tab=week', 'learning-week');
  assert.match(await page.getByTestId('learning-week').innerText(), /quay lại|Bắt nhịp|ngắn/i);
  await page.screenshot({ path: path.join(output, 'week-desktop.png'), fullPage: true });
  await go('/workshop', 'workshop-catalog');
  const catalog = await (await fetch(`${base}/api/me/workshop`, { headers })).json();
  assert.equal(catalog.labs.length, 10);
  await page.screenshot({ path: path.join(output, 'workshop-desktop.png'), fullPage: true });
  const created = await fetch(`${base}/api/me/workshop/runs`, { method: 'POST', headers, body: JSON.stringify({ labId: 'sql' }) });
  assert.equal(created.status, 201, await created.clone().text());
  const run = await created.json();
  await go(`/workshop/sql?run=${run.id}`, 'workshop-workspace');
  await page.getByLabel('Truy vấn SELECT', { exact: true }).fill("SELECT id, total_cents, created_at FROM orders WHERE tenant_id = 7 AND status = 'paid' ORDER BY created_at DESC, id DESC LIMIT 20;");
  await page.getByLabel('CREATE INDEX (mỗi câu kết thúc bằng dấu ;)', { exact: true }).fill('CREATE INDEX orders_lookup ON orders(tenant_id, status, created_at DESC, id DESC);');
  const updatedResponse = page.waitForResponse((r) => r.url().endsWith(`/runs/${run.id}/actions`) && r.request().method() === 'POST');
  await page.getByTestId('workshop-actions').getByRole('button', { name: 'Chạy SQL & đọc kế hoạch', exact: true }).click();
  const updatedHttp = await updatedResponse;
  assert.equal(updatedHttp.status(), 200, await updatedHttp.text());
  const updated = await updatedHttp.json();
  assert.ok(updated.checks.length >= 3 && updated.checks.every((c) => c.passed), JSON.stringify(updated.checks));
  await page.getByTestId('workshop-evidence').waitFor({ state: 'visible' });
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByTestId('workshop-workspace').waitFor({ state: 'visible' });
  assert.match(await page.getByTestId('workshop-evidence').innerText(), /SEARCH|orders_lookup/);
  assert.match(await page.getByLabel('Truy vấn SELECT', { exact: true }).inputValue(), /tenant_id = 7/);
  // Another tab advances the same run; submitting the older UI must retain its draft.
  const remote = await fetch(`${base}/api/me/workshop/runs/${run.id}/actions`, {
    method: 'POST', headers, body: JSON.stringify({ revision: updated.revision, actionId: crypto.randomUUID(),
      action: 'execute', input: updated.inputsByAction.execute }),
  });
  assert.equal(remote.status, 200);
  const localDraft = "SELECT id, total_cents, created_at FROM orders WHERE tenant_id = 8 AND status = 'paid' ORDER BY created_at DESC, id DESC LIMIT 20;";
  await page.getByLabel('Truy vấn SELECT', { exact: true }).fill(localDraft);
  const stale = page.waitForResponse((r) => r.url().endsWith(`/runs/${run.id}/actions`) && r.request().method() === 'POST');
  const synchronized = page.waitForResponse((r) => r.url().endsWith(`/runs/${run.id}`) && r.request().method() === 'GET');
  await page.getByTestId('workshop-actions').getByRole('button', { name: 'Chạy SQL & đọc kế hoạch', exact: true }).click();
  assert.equal((await stale).status(), 409);
  await synchronized;
  assert.equal(await page.getByLabel('Truy vấn SELECT', { exact: true }).inputValue(), localDraft);
  await page.getByLabel('Truy vấn SELECT', { exact: true }).fill(updated.inputsByAction.execute.query);
  const corrected = page.waitForResponse((r) => r.url().endsWith(`/runs/${run.id}/actions`) && r.request().method() === 'POST');
  await page.getByTestId('workshop-actions').getByRole('button', { name: 'Chạy SQL & đọc kế hoạch', exact: true }).click();
  assert.equal((await corrected).status(), 200);
  await page.screenshot({ path: path.join(output, 'sql-desktop.png'), fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  await noOverflow();
  await page.screenshot({ path: path.join(output, 'sql-mobile.png'), fullPage: true });
  await page.locator('.ws-action-tabs button').filter({ hasText: 'Lưu hồ sơ thực hành & hoàn tất' }).click();
  await page.getByTestId('workshop-complete').click();
  await page.locator('.ws-completion').waitFor({ state: 'visible' });
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Tải báo cáo Markdown ↓', exact: true }).click();
  const report = await download;
  await report.saveAs(path.join(output, 'sql-report.md'));
  assert.match(fs.readFileSync(path.join(output, 'sql-report.md'), 'utf8'), /orders_lookup/);
  await go('/learn?tab=stories', 'learning-stories');
  assert.match(await page.getByTestId('learning-stories').innerText(), /đã kiểm chứng/i);
  await page.evaluate(() => document.documentElement.dataset.theme = 'dark');
  await noOverflow();
  await page.screenshot({ path: path.join(output, 'stories-mobile-dark.png'), fullPage: true });
  await page.goto(`${base}/practice?lesson=indexing&quick=3`, { waitUntil: 'networkidle' });
  await page.locator('.quiz-return').waitFor({ state: 'visible' });
  await page.getByRole('button', { name: 'Bắt đầu phiên ngắn →', exact: true }).click();
  await page.locator('.quiz-running').waitFor({ state: 'visible' });
  assert.equal(await page.locator('progress.quiz-progress').getAttribute('max'), '3');

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`${base}/courses/database/indexing`, { waitUntil: 'networkidle' });
  await page.getByTestId('context-tutor').first().waitFor({ state: 'visible' });
  const tutor = page.getByTestId('context-tutor').first();
  const summary = tutor.locator('summary');
  if (await summary.count()) await summary.click();
  assert.match(await tutor.innerText(), /bước|ngữ cảnh|Bước/);
  const tutorResponse = page.waitForResponse((r) => r.url().endsWith('/learning/tutor') && r.request().method() === 'POST');
  await tutor.getByRole('button', { name: 'Gợi ý thử nghiệm', exact: true }).click();
  assert.equal((await tutorResponse).status(), 200);
  await tutor.locator('.context-tutor-reply').waitFor({ state: 'visible' });
  await page.screenshot({ path: path.join(output, 'tutor-desktop.png'), fullPage: true });
  await page.getByRole('button', { name: 'Mô phỏng', exact: true }).click();
  await page.getByRole('button', { name: 'Bước sau', exact: true }).click();
  const liveTutor = page.locator('[data-testid="context-tutor"]:visible');
  await liveTutor.locator('summary').click();
  await liveTutor.locator('.context-tutor-step').waitFor({ state: 'visible' });
  assert.match(await liveTutor.innerText(), /NỘI DUNG CỦA BƯỚC 2/);
  const anonymous = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const anonPage = await anonymous.newPage();
  await anonPage.goto(`${base}/learn`, { waitUntil: 'networkidle' });
  await anonPage.getByRole('link', { name: 'Tiếp tục với GitHub' }).waitFor();
  assert.ok(!(await anonPage.locator('body').innerText()).includes('Người học thử'));
  await anonPage.goto(`${base}/workshop/sql`, { waitUntil: 'networkidle' });
  await anonPage.getByRole('link', { name: 'Tiếp tục với GitHub' }).waitFor();
  assert.deepEqual(errors, []);
  await anonymous.close();
  await context.close();
  console.log('✓ Skills, stories, weekly comeback, actual SQL action/resume, quick return session, tutor, mobile/dark and anonymous gates');
  console.log(`Screenshots: ${output}`);
} finally {
  if (browser) await browser.close();
  if (database) database.close();
  if (proc.exitCode === null && proc.signalCode === null) {
    const exited = new Promise((resolve) => proc.once('exit', resolve));
    proc.kill();
    await exited;
  }
}
