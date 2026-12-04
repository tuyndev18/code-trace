import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright-core';

const base = 'http://127.0.0.1:5201';
const paletteOnly = process.argv.includes('--palette-only');
const out = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-ui-clipping-'));
const web = await createServer({ server: { host: '127.0.0.1', port: 5201, strictPort: true, hmr: false }, logLevel: 'error' });
let browser, page, stage = 'startup';
const errors = [], consoleErrors = [], failedRequests = [];
const viewports = [
  { width: 320, height: 640 }, { width: 393, height: 852 }, { width: 768, height: 1024 },
  { width: 1440, height: 900 }, { width: 844, height: 390 },
];
const settle = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const position = () => page.evaluate(() => scrollY);
const noOverflow = async (label) => {
  const size = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth }));
  assert.ok(size.scroll <= size.width + 1, `${label}: document overflow ${JSON.stringify(size)}`);
};
const bounds = async (locator, label) => {
  const box = await locator.boundingBox(), viewport = page.viewportSize(); assert.ok(box, `${label}: missing bounds`);
  assert.ok(box.x >= -1 && box.y >= -1 && box.x + box.width <= viewport.width + 1 && box.y + box.height <= viewport.height + 1, `${label}: ${JSON.stringify({ box, viewport })}`);
  return box;
};
const theme = async (value) => {
  if (await page.locator('html').getAttribute('data-theme') !== value) await page.getByRole('button', { name: 'Đổi giao diện sáng/tối', exact: true }).click();
  await page.waitForFunction((expected) => document.documentElement.dataset.theme === expected, value); await settle();
};
const scrolledBackground = async () => {
  await page.evaluate(() => window.scrollTo({ top: Math.min(220, document.documentElement.scrollHeight - innerHeight - 8), behavior: 'instant' }));
  await settle(); const y = await position(); assert.ok(y > 80, `Background must start scrolled, got ${y}`); return y;
};
const outsideWheelLocked = async (label) => {
  const initial = await position(); await page.mouse.move(2, Math.round(page.viewportSize().height / 2)); await page.mouse.wheel(0, 380); await settle();
  assert.ok(Math.abs(await position() - initial) <= 1, `${label}: wheel moved locked background`);
};
const restoredScroll = async (expected, label) => {
  await settle(); assert.ok(Math.abs(await position() - expected) <= 1, `${label}: closing did not restore ${expected}, got ${await position()}`);
  await page.mouse.move(2, Math.round(page.viewportSize().height / 2)); await page.mouse.wheel(0, -75);
  await page.waitForFunction((old) => Math.abs(scrollY - old) > 2, expected);
};

async function headerFits() {
  const boxes = await page.locator('.site-nav .nav-link').evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, label: el.getAttribute('aria-label') ?? el.textContent.trim() }; }));
  const brand = await page.locator('.site-header .brand').boundingBox(), actions = await page.locator('.site-actions').boundingBox();
  assert.ok(brand && actions && boxes.length);
  assert.ok(brand.x + brand.width <= boxes[0].left + 1, 'Brand overlaps first navigation target');
  assert.ok(boxes.at(-1).right <= actions.x + 1, 'Last navigation target overlaps account/actions');
  for (let i = 1; i < boxes.length; i++) assert.ok(boxes[i - 1].right <= boxes[i].left + 1, `Navigation targets overlap: ${JSON.stringify(boxes.slice(i - 1, i + 1))}`);
}

async function menuCheck(name, id, color, screenshot) {
  const trigger = page.getByRole('button', { name, exact: true });
  const before = await scrolledBackground(), triggerBefore = await trigger.boundingBox();
  await trigger.click(); const panel = page.locator(`#${id}`); await panel.waitFor(); await settle();
  assert.equal(await trigger.getAttribute('aria-expanded'), 'true'); await bounds(panel, `${name} menu`); await noOverflow(name);
  const first = await panel.boundingBox(); await settle(); const second = await panel.boundingBox();
  assert.ok(Math.abs(first.x - second.x) <= 1, `${name}: menu shifted after scrollbar lock`);
  const triggerAfter = await trigger.boundingBox(); assert.ok(Math.abs(triggerAfter.x - triggerBefore.x) <= 1, `${name}: trigger shifted when scrollbar disappeared`);
  const grid = panel.locator('.topics-grid');
  const geometry = await grid.evaluate((el) => ({ client: el.clientWidth, scroll: el.scrollWidth, height: el.clientHeight, fullHeight: el.scrollHeight }));
  assert.ok(geometry.scroll <= geometry.client + 1, `${name}: horizontal content overflow ${JSON.stringify(geometry)}`);
  const horizontalChildren = await panel.locator('.topic-item, .topic-text, .topic-text b').evaluateAll((els) => {
    const grid = els[0]?.closest('.topics-grid')?.getBoundingClientRect();
    return els.flatMap((el) => { const r = el.getBoundingClientRect(); return grid && (r.left < grid.left - 1 || r.right > grid.right + 1) ? [{ text: el.textContent.slice(0, 70), left: r.left - grid.left, right: r.right - grid.right }] : []; });
  });
  assert.deepEqual(horizontalChildren, [], `${name}: title/item outside grid`);
  await outsideWheelLocked(name);
  if (screenshot) await page.screenshot({ path: path.join(out, `${id}-${color}-${page.viewportSize().width}-top.png`) });
  if (geometry.fullHeight > geometry.height + 2) {
    const gridBox = await grid.boundingBox(); await page.mouse.move(gridBox.x + gridBox.width / 2, gridBox.y + Math.min(70, gridBox.height / 2)); await page.mouse.wheel(0, 10000);
    await page.waitForFunction((id) => { const el = document.querySelector(`#${id} .topics-grid`); return el.scrollTop > 0; }, id);
    assert.ok(await grid.evaluate((el) => el.scrollTop > 0), `${name}: internal wheel scrolling blocked`);
  }
  const lastLink = panel.locator('.topic-item').last(); await lastLink.scrollIntoViewIfNeeded(); await lastLink.focus();
  await bounds(lastLink, `${name} final item`);
  if (id === 'topics-navigation') await bounds(panel.locator('.topics-all'), 'Topics footer link');
  await outsideWheelLocked(`${name} after internal scroll`);
  if (screenshot) await page.screenshot({ path: path.join(out, `${id}-${color}-${page.viewportSize().width}-bottom.png`) });
  await page.keyboard.press('Escape'); await panel.waitFor({ state: 'detached' });
  assert.equal(await trigger.evaluate((el) => el === document.activeElement), true, `${name}: Escape did not return focus`);
  await restoredScroll(before, name);
}

async function controlFrame(label) {
  const controls = page.locator('.controls.sk'); await controls.waitFor(); await bounds(controls, `${label} controls`); await noOverflow(label);
  const frame = await controls.evaluate((el) => { const style = getComputedStyle(el, '::after'); return { top: style.top, right: style.right, bottom: style.bottom, left: style.left }; });
  assert.deepEqual(frame, { top: '0px', right: '0px', bottom: '0px', left: '0px' }, `${label}: sketch frame extends outside clipping parent`);
  const timeline = controls.locator('.timeline .tl-step'); assert.ok(await timeline.count() > 1, `${label}: expected discrete first/last steps`);
  for (const [name, button] of [['first', timeline.first()], ['last', timeline.last()]]) {
    await page.keyboard.press('Tab'); await button.focus(); await button.press('Enter'); await settle();
    assert.equal(await button.getAttribute('aria-current'), 'step', `${label}: ${name} step not selected`);
    const halo = await button.evaluate((el) => {
      const rect = el.getBoundingClientRect(), parent = el.closest('.controls').getBoundingClientRect(), clip = el.closest('.ws-stage').getBoundingClientRect(), style = getComputedStyle(el);
      const ring = Math.max(3, parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset));
      return { left: rect.left - ring, right: rect.right + ring, top: rect.top - ring, bottom: rect.bottom + ring, parent: { left: parent.left, right: parent.right, top: parent.top, bottom: parent.bottom }, clip: { left: clip.left, right: clip.right, top: clip.top, bottom: clip.bottom } };
    });
    for (const container of [halo.parent, halo.clip]) assert.ok(halo.left >= container.left - 1 && halo.right <= container.right + 1 && halo.top >= container.top - 1 && halo.bottom <= container.bottom + 1, `${label}: ${name} focus halo clipped ${JSON.stringify(halo)}`);
  }
  await controls.getByRole('button', { name: 'Về đầu', exact: true }).click(); assert.equal(await timeline.first().getAttribute('aria-current'), 'step');
  await controls.getByRole('button', { name: 'Tới cuối', exact: true }).click(); assert.equal(await timeline.last().getAttribute('aria-current'), 'step');
  await page.screenshot({ path: path.join(out, `${label}-controls.png`) });
}

async function paletteCheck(viewport, color) {
  await page.setViewportSize(viewport); await page.goto(base + '/'); await page.locator('.site-header').waitFor(); await theme(color);
  const before = await scrolledBackground(); await page.keyboard.press('Control+k'); const palette = page.getByRole('dialog', { name: 'Tìm bài học', exact: true }); await palette.waitFor();
  const input = palette.locator('.palette-input'); await page.waitForFunction(() => document.activeElement?.matches('.palette-input'));
  await settle(); await bounds(palette, 'Command palette'); await outsideWheelLocked('Command palette');
  const paint = await palette.evaluate((el) => ({ x: getComputedStyle(el).overflowX, y: getComputedStyle(el).overflowY })); assert.equal(paint.x, 'visible'); assert.equal(paint.y, 'visible');
  const focus = await input.evaluate((el) => { const s = getComputedStyle(el); return { width: parseFloat(s.outlineWidth), offset: parseFloat(s.outlineOffset) }; });
  assert.ok(focus.width > 0 && focus.offset < 0, `Palette input focus frame must remain inset: ${JSON.stringify(focus)}`);
  await input.fill('bieu do'); const target = palette.locator('.palette-item').filter({ hasText: 'Phân tích Backend & biểu đồ' }); await target.waitFor();
  await page.screenshot({ path: path.join(out, `palette-${color}-${viewport.width}x${viewport.height}.png`) });
  await input.press('ArrowDown'); const targetIndex = Number(await target.getAttribute('data-i'));
  let selected = Number(await palette.locator('.palette-item.is-sel').getAttribute('data-i'));
  for (let attempts = 0; selected !== targetIndex && attempts < 40; attempts++) { await input.press(selected < targetIndex ? 'ArrowDown' : 'ArrowUp'); selected = Number(await palette.locator('.palette-item.is-sel').getAttribute('data-i')); }
  assert.equal(selected, targetIndex); await input.press('Enter'); await page.waitForURL(`${base}/analysis`); await page.locator('.al-catalog-head').waitFor();
  assert.equal(await page.locator('.palette').count(), 0); await noOverflow('Palette navigation');
  await page.waitForFunction(() => scrollY === 0 && getComputedStyle(document.documentElement).overflowY !== 'hidden' && getComputedStyle(document.body).overflowY !== 'hidden' && document.body.style.position !== 'fixed');
  // A separate open/close cycle verifies restoration independent of navigation.
  await page.evaluate((y) => window.scrollTo(0, y), before); await settle(); const restored = await position();
  await page.keyboard.press('Control+k'); await palette.waitFor(); await page.keyboard.press('Control+k'); await palette.waitFor({ state: 'detached' }); await restoredScroll(restored, 'Palette close');
}

try {
  await web.listen(); browser = await chromium.launch({ channel: 'msedge', headless: true });
  const context = await browser.newContext({ viewport: viewports[1], reducedMotion: 'reduce' });
  await context.addInitScript(() => localStorage.setItem('theme', 'light'));
  await context.route('**/api/**', (route) => route.fulfill({ status: 401, contentType: 'application/json', body: '{"providers":{"github":false,"google":false}}' }));
  page = await context.newPage(); page.setDefaultTimeout(18000); page.setDefaultNavigationTimeout(60000);
  page.on('pageerror', (error) => errors.push(`${stage}: ${error.message}`)); page.on('crash', () => errors.push(`${stage}: browser page crashed`));
  page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  page.on('requestfailed', (request) => failedRequests.push({ url: request.url(), error: request.failure()?.errorText }));
  await page.goto(`${base}/analysis`); await page.locator('.al-catalog-head').waitFor({ timeout: 60000 }); await page.evaluate(() => document.fonts.ready);
  if (!paletteOnly) {
  for (const viewport of viewports) {
    stage = `menus ${viewport.width}x${viewport.height}`; await page.setViewportSize(viewport); await theme('light'); await noOverflow(stage);
    if (viewport.width === 320) await headerFits();
    await menuCheck('Chủ đề', 'topics-navigation', 'light', viewport.width === 393 || viewport.width === 844);
    await menuCheck('Luyện tập', 'practice-navigation', 'light', viewport.width === 393);
    console.log(`PASS ${stage}: menu bounds, content widths, internal scroll, footer/focus and background lock.`);
  }
  stage = 'dark mobile menus'; await page.setViewportSize(viewports[1]); await theme('dark');
  await menuCheck('Chủ đề', 'topics-navigation', 'dark', true); await menuCheck('Luyện tập', 'practice-navigation', 'dark', true);

  stage = 'nested menu and palette locks'; await theme('light'); const beforeNested = await scrolledBackground();
  await page.getByRole('button', { name: 'Chủ đề', exact: true }).click(); await page.locator('#topics-navigation').waitFor();
  await page.keyboard.press('Control+k'); await page.locator('.palette').waitFor(); await outsideWheelLocked('Nested palette');
  await page.keyboard.press('Control+k'); await page.locator('.palette').waitFor({ state: 'detached' }); assert.equal(await page.locator('#topics-navigation').count(), 1); await outsideWheelLocked('Menu lock after closing nested palette');
  await page.keyboard.press('Escape'); await page.locator('#topics-navigation').waitFor({ state: 'detached' }); await restoredScroll(beforeNested, 'Nested overlays');

  stage = 'guest account overlay'; await page.setViewportSize(viewports[0]); await theme('light'); const beforeAccount = await scrolledBackground();
  const account = page.locator('.site-header .login-btn'); await account.click(); await page.locator('.account-menu').waitFor(); await bounds(page.locator('.account-menu'), 'Guest account help'); await outsideWheelLocked('Guest account help');
  await page.keyboard.press('Escape'); await page.locator('.account-menu').waitFor({ state: 'detached' }); assert.equal(await account.evaluate((el) => el === document.activeElement), true); await restoredScroll(beforeAccount, 'Guest account');

  for (const [route, label] of [['/foundations/execution-model/arrays-indexing', 'foundations'], ['/courses/database/indexing', 'database']]) for (const viewport of [viewports[3], viewports[4]]) {
    stage = `${label} ${viewport.width}x${viewport.height}`; await page.setViewportSize(viewport); await page.goto(base + route);
    await page.getByRole('button', { name: /^Bắt đầu mô phỏng/ }).click(); await controlFrame(`${label}-${viewport.width}x${viewport.height}`); console.log(`PASS ${stage}: controls frame and endpoint focus halos.`);
  }
  }
  for (const [viewport, color] of [[viewports[3], 'light'], [viewports[1], 'light'], [viewports[1], 'dark'], [viewports[4], 'light']]) {
    stage = `palette ${viewport.width}x${viewport.height} ${color}`; await paletteCheck(viewport, color); console.log(`PASS ${stage}: autofocus, inset frame, keyboard selection/navigation and scroll lock.`);
  }
  assert.deepEqual(errors, []); stage = 'finished'; console.log(`PASS focused UI clipping regression. Screenshots: ${out}`);
} catch (error) {
  const diagnostic = { stage, error: String(error.stack ?? error), errors, consoleErrors: consoleErrors.slice(-12), failedRequests: failedRequests.slice(-12) };
  if (page && !page.isClosed()) {
    try { diagnostic.url = page.url(); diagnostic.body = (await page.locator('body').innerText({ timeout: 3000 })).slice(0, 7000); await page.screenshot({ path: path.join(out, 'failure-viewport.png'), timeout: 5000 }); await page.screenshot({ path: path.join(out, 'failure.png'), fullPage: true, timeout: 5000 }); await fs.writeFile(path.join(out, 'failure.html'), await page.content()); } catch {}
  }
  await fs.writeFile(path.join(out, 'failure-context.json'), JSON.stringify(diagnostic, null, 2)); console.error(`FAILED ${stage}; artifacts: ${out}`); throw error;
} finally {
  const closingRejection = (error) => { if (!(error?.constructor?.name === 'TargetClosedError' && String(error.stack).includes('FrameSession.dispose'))) throw error; };
  process.on('unhandledRejection', closingRejection);
  try { if (browser) await browser.close(); await web.close(); await new Promise(setImmediate); }
  finally { process.removeListener('unhandledRejection', closingRejection); }
}
