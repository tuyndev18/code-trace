import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'vite';
import { chromium } from 'playwright-core';

const out = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-navigation-ui-'));
const databasePath = path.join(out, 'test.db');
const base = 'http://127.0.0.1:5197', backend = 'http://127.0.0.1:8827';
const proc = spawn(process.execPath, ['server/index.mjs'], {
  env: { ...process.env, PORT: '8827', DATABASE_PATH: databasePath, APP_URL: base,
    SERVE_STATIC: 'false', AUTO_BUILD: 'false', COOKIE_SECURE: 'false',
    GITHUB_CLIENT_ID: 'navigation-test', GITHUB_CLIENT_SECRET: 'navigation-test', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '', db, web, browser;
proc.stdout.on('data', d => logs += d); proc.stderr.on('data', d => logs += d);
try {
  let ready = false;
  for (let i = 0; i < 100; i++) {
    if (proc.exitCode !== null) throw Error(logs);
    try { if ((await fetch(`${backend}/api/health`)).ok) { ready = true; break; } } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(ready, logs);
  db = new DatabaseSync(databasePath);
  const uid = Number(db.prepare("INSERT INTO users(login,name) VALUES('navigation-test','Người học thử giao diện')").run().lastInsertRowid);
  db.prepare("INSERT INTO identities(provider,subject,user_id) VALUES('github','navigation-test',?)").run(uid);
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,datetime('now','+1 day'))").run(crypto.createHash('sha256').update(token).digest('hex'), uid);
  web = await createServer({ server: { host: '127.0.0.1', port: 5197, strictPort: true, hmr: false,
    proxy: { '/api': { target: backend }, '/auth': { target: backend } } }, logLevel: 'error' });
  await web.listen();
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  await context.addCookies([{ name: 'ct_session', value: token, url: base, httpOnly: true }]);
  const page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  for (const route of ['/', '/practice', '/learn', '/learn?tab=stories', '/workshop', '/analysis', '/courses/database/indexing']) {
    const response = await page.goto(base + route, { waitUntil: 'networkidle' });
    assert.equal(response.status(), 200, route);
    await page.locator('h1,h2').first().waitFor();
    assert.equal(await page.locator('vite-error-overlay').count(), 0, `${route}: no import error overlay`);
    assert.ok((await page.locator('body').innerText()).length > 100, `${route}: nonblank page`);
    if (['/practice', '/learn', '/learn?tab=stories', '/workshop', '/analysis'].includes(route)) {
      const font = await page.locator('h1').first().evaluate(el => getComputedStyle(el).fontFamily);
      assert.match(font, /Patrick Hand/, `${route}: use the app's handwritten heading style`);
    }
  }
  await page.goto(`${base}/me`, { waitUntil: 'networkidle' });
  await page.locator('.me-page h1').waitFor();
  assert.match(await page.locator('.me-page').evaluate(el => getComputedStyle(el).fontFamily), /JetBrains Mono/);
  assert.match(await page.locator('.me-page h1').evaluate(el => getComputedStyle(el).fontFamily), /Patrick Hand/);
  const goal = page.getByTestId('profile-goal');
  const sketchButton = goal.getByRole('button', { name: 'Đặt mục tiêu', exact: true });
  assert.notEqual(await sketchButton.evaluate(el => getComputedStyle(el, '::after').display), 'none');
  await sketchButton.click(); await goal.locator('.goal-form').waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Goal editor fits on phone');
  await page.screenshot({ path: path.join(out, 'profile-goal-phone.png'), fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload({ waitUntil: 'networkidle' }); await page.locator('.me-page h1').waitFor();
  await page.screenshot({ path: path.join(out, 'profile-desktop.png'), fullPage: true });
  const avatar = page.locator('.site-actions .account-btn');
  await avatar.click();
  const menu = page.getByRole('menu', { name: 'Tài khoản', exact: true });
  assert.deepEqual(await menu.locator('a').evaluateAll(links => links.map(a => a.getAttribute('href'))), ['/me', '/learn', '/learn?tab=week']);
  assert.equal(await menu.getByRole('menuitem').count(), 4);
  assert.ok(!(await menu.innerText()).includes('Phòng'));
  assert.match(await menu.evaluate(el => getComputedStyle(el).fontFamily), /JetBrains Mono/);
  const box = await menu.boundingBox(); assert.ok(box.height < 320, 'Account menu stays compact');
  await page.screenshot({ path: path.join(out, 'account-desktop.png') });
  await page.keyboard.press('Escape'); assert.equal(await menu.count(), 0);
  assert.equal(await avatar.evaluate(element => element === document.activeElement), true);
  await page.getByRole('button', { name: 'Luyện tập', exact: true }).click();
  const incident = page.locator('#practice-navigation a[href="/incidents"]');
  assert.equal(await incident.innerText(), 'Điều tra sự cố\nBằng chứng · Chẩn đoán · Kiểm chứng');
  await incident.click(); await page.locator('.ir-catalog-head h1').waitFor();
  assert.equal(await page.locator('.ir-catalog-head h1').innerText(), 'Điều tra sự cố');
  await page.setViewportSize({ width: 390, height: 844 });
  await avatar.click(); const mobile = await menu.boundingBox();
  assert.ok(mobile.x >= 0 && mobile.x + mobile.width <= 390 && mobile.y + mobile.height <= 844);
  await page.screenshot({ path: path.join(out, 'account-mobile.png') });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  assert.deepEqual(errors, []);
  console.log('Existing and newly wired routes render without import crashes; compact account menu, navigation, Escape focus and mobile layout passed.');
  console.log(`Screenshots: ${out}`);
} finally {
  if (browser) await browser.close();
  if (web) await web.close();
  if (db) db.close();
  proc.kill();
}
