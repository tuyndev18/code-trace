// Requires a dev server (BASE defaults to http://localhost:5181) and installed Edge/Chrome.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const base = process.env.BASE ?? 'http://localhost:5181';
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'codetrace-applied-ui-'));
const browser = await chromium.launch({ channel: process.env.BROWSER ?? (process.platform === 'win32' ? 'msedge' : 'chrome') });
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('theme', 'light'));
  await page.goto(`${base}/courses/applied`);
  await page.getByRole('heading', { name: 'Thực chiến Middle & Senior', exact: true }).waitFor();
  const links = await page.locator('.j-lesson a').evaluateAll(anchors => anchors.map(a => a.getAttribute('href')));
  assert.equal(new Set(links).size, 100);
  assert.equal(await page.locator('.j-row').count(), 8);
  for (const level of ['Middle', 'Senior']) {
    await page.getByRole('tab', { name: `${level} (50)`, exact: true }).click();
    assert.equal(await page.locator('.j-lesson').count(), 50);
  }
  await page.getByRole('tab', { name: 'Tất cả', exact: true }).click();
  await page.screenshot({ path: path.join(out, 'course.png') });
  await page.goto(`${base}/courses/applied/dbops-autovacuum-debt`);
  await page.locator('.part-step').filter({ hasText: 'Mô phỏng' }).click();
  await page.locator('svg.stage').waitFor();
  assert.equal(await page.locator('.tl-step').count(), 24);
  await page.evaluate(() => [...document.querySelectorAll('.side-tabs button')].find(b => /Thử nghiệm/.test(b.textContent))?.click());
  await page.locator('#in-strategy').selectOption('1');
  await page.evaluate(() => {
    const input = document.querySelector('#in-load');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '300');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.locator('#in-fault').check();
  await page.locator('.tl-step').last().click();
  await page.waitForTimeout(150);
  assert.match(await page.locator('svg.stage').textContent(), /Tải 300%/);
  const narration = await page.locator('.note-body:visible').innerText();
  await page.screenshot({ path: path.join(out, 'simulation.png') });
  await page.locator('.part-step').filter({ hasText: 'Tổng kết' }).click();
  // Regression: summary must reflect selected controls, rather than rebuilding default inputs.
  assert.equal(await page.locator('.sum-takeaway .note-body').innerText(), narration);
  assert.equal(await page.locator('.lp-practice .pc').count(), 6);
  assert.equal(await page.locator('.lp-practice .k-review').count(), 1);
  await page.setViewportSize({ width: 390, height: 844 });
  const width = await page.evaluate(() => ({ actual: document.documentElement.scrollWidth, viewport: innerWidth }));
  assert(width.actual <= width.viewport + 2, JSON.stringify(width));
  await page.screenshot({ path: path.join(out, 'mobile.png') });
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ lessons: 100, chapters: 8, Middle: 50, Senior: 50, frames: 24, practice: 6, summaryMatchesControls: true, mobile: width, errors, artifacts: out }));
} finally { await browser.close(); }
