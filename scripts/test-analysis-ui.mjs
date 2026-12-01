import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright-core';

const quick = process.argv.includes('--quick');
const analysisOnly = process.argv.includes('--analysis-only');
const curriculumFixture = `export const LAB_LESSONS=[];export const LAB_GROUPS=[];export const TRACKS={foundations:{title:'Foundations',vietnamese:'Nền tảng lập trình',description:'',eyebrow:'',color:'blue'},algorithms:{title:'Algorithms',vietnamese:'Cấu trúc dữ liệu & thuật toán',description:'',eyebrow:'',color:'purple'}};export const labById=()=>undefined;export const labHref=(track,lesson,group)=>'/' + track + (lesson?'/' + lesson.group + '/' + lesson.id:group?'/' + group:'');`;
const web = await createServer({
  plugins: analysisOnly ? [{ name: 'analysis-isolated-curriculum', enforce: 'pre', load(id) { if (id.replaceAll('\\', '/').endsWith('/src/curriculum/index.ts')) return curriculumFixture; } }] : [],
  ...(analysisOnly ? { optimizeDeps: { entries: [] } } : {}),
  server: { host: '127.0.0.1', port: 5198, strictPort: true, hmr: false }, logLevel: 'error',
});
const base = 'http://127.0.0.1:5198', out = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-analysis-studio-ui-'));
let browser, page, stage = 'loading catalog';
const errors = [], failures = [], consoleErrors = [], teardownRejections = [];
const mockGuest = async (context) => context.route('**/api/**', (route) => route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ providers: { github: false, google: false } }) }));
const watch = (target) => {
  target.setDefaultTimeout(18000); target.setDefaultNavigationTimeout(30000);
  target.on('pageerror', (error) => errors.push(`${stage}: ${error.message}`));
  target.on('crash', () => errors.push(`${stage}: browser page crashed`));
  target.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  target.on('requestfailed', (request) => failures.push({ url: request.url(), error: request.failure()?.errorText }));
};
const noOverflow = async (target, label = stage) => {
  const size = await target.evaluate(() => ({ viewport: innerWidth, document: document.documentElement.scrollWidth }));
  assert.ok(size.document <= size.viewport + 1, `${label}: viewport overflow ${JSON.stringify(size)}`);
};
const svgTextBounds = async (target, label) => {
  await target.evaluate(() => document.fonts.ready);
  const clipped = await target.locator('.al-own-canvas [data-analysis-diagram]').evaluate((svg) => {
    const root = svg.getBoundingClientRect();
    return [...svg.querySelectorAll('text')].flatMap((text) => { const b = text.getBoundingClientRect(); return b.width && (b.left < root.left - 2 || b.right > root.right + 2 || b.top < root.top - 2 || b.bottom > root.bottom + 2) ? [{ text: text.textContent, left: b.left - root.left, top: b.top - root.top, right: b.right - root.left, bottom: b.bottom - root.top, width: root.width, height: root.height }] : []; });
  });
  assert.deepEqual(clipped, [], `${label}: SVG text stays within its exported viewport`);
};
const pauseForSave = async (key, check) => {
  await page.waitForFunction(({ key, source }) => { const raw = localStorage.getItem(key); return raw && new Function('draft', `return (${source})(draft)`)(JSON.parse(raw)); }, { key, source: check.toString() });
};
const readDraft = async (key) => page.evaluate((value) => JSON.parse(localStorage.getItem(value)), key);
const fit = async (target = page) => {
  await target.locator('.al-own-canvas .al-canvas-toolbar').getByRole('button', { name: 'Vừa khung', exact: true }).click();
  await target.waitForFunction(() => { const svg = document.querySelector('.al-own-canvas [data-analysis-diagram]'); return svg && Math.abs(svg.getBoundingClientRect().width - Math.min(svg.viewBox.baseVal.width, svg.parentElement.clientWidth)) < 2; });
};
const closeSide = async () => { const button = page.getByRole('button', { name: 'Đóng bảng bên', exact: true }); if (await button.count()) await button.click(); };
const openMenu = async () => { const menu = page.locator('.al-export-menu'); if (!(await menu.evaluate((el) => el.open))) await menu.locator('summary').click(); };
const closeMenu = async () => { const menu = page.locator('.al-export-menu'); if (await menu.evaluate((el) => el.open)) await menu.locator('summary').click(); };
const pointerDrag = async (target, destination) => {
  await page.evaluate(() => document.fonts.ready);
  await target.scrollIntoViewIfNeeded();
  await target.evaluate((el) => new Promise((resolve) => {
    let previous = '', stable = 0;
    const check = () => { const box = el.getBoundingClientRect(), next = [box.x, box.y, box.width, box.height].join(','); stable = next === previous ? stable + 1 : 0; previous = next; if (stable >= 3) resolve(); else requestAnimationFrame(check); }; check();
  }));
  const box = await target.boundingBox(); assert.ok(box, 'Drag source must have bounds');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down();
  await page.mouse.move(destination.x ?? box.x + box.width / 2 + destination.dx, destination.y ?? box.y + box.height / 2 + destination.dy, { steps: 12 }); await page.mouse.up();
};

try {
  if (analysisOnly) console.log('Analysis-only fixture: excludes the concurrently authored curriculum catalog; analysis modules and app routing remain real.');
  const { CASES, CORE_CASES } = await web.ssrLoadModule('/src/analysis/catalog.ts');
  const { createDraft, storageKey } = await web.ssrLoadModule('/src/analysis/model.ts');
  assert.ok(CASES.length >= (quick ? 4 : 16), `Expected ${quick ? '4' : 'at least 16'} authored cases; got ${CASES.length}`);
  const first = CASES[0], exercises = first.exercises, keyFor = (study, exercise) => storageKey('guest', study.id, exercise);
  await web.listen(); browser = await chromium.launch({ channel: 'msedge', headless: true });
  browser.on('disconnected', () => { if (stage !== 'finished') consoleErrors.push(`Browser disconnected during ${stage}`); });
  const context = await browser.newContext({ viewport: { width: 1366, height: 850 }, reducedMotion: 'reduce', acceptDownloads: true });
  await mockGuest(context); page = await context.newPage(); watch(page);
  await page.goto(`${base}/analysis`); await page.locator('.al-catalog-head').waitFor();
  assert.equal(await page.locator('.al-case').count(), Math.min(12, CASES.length));
  assert.equal(Number(await page.locator('.al-catalog-summary b').nth(0).textContent()), CASES.length);
  assert.equal(Number(await page.locator('.al-catalog-summary b').nth(1).textContent()), CASES.length * 4);
  assert.equal(Number(await page.locator('.al-category-nav button small').first().textContent()), CASES.length);
  const categoryCounts = await page.locator('.al-category-nav button small').evaluateAll((els) => els.slice(1).map((el) => Number(el.textContent)));
  assert.equal(categoryCounts.reduce((sum, value) => sum + value, 0), CASES.length, 'Business categories account for every case exactly once');
  assert.ok(categoryCounts.every((count) => count > 0));
  assert.equal(await page.getByText('Công cụ & tài liệu tham khảo', { exact: true }).count(), 0);
  const firstCard = await page.locator('.al-case h2 a').first().getAttribute('href');
  await page.getByRole('button', { name: 'Trang sau', exact: true }).click(); assert.match(await page.locator('.al-result-count').textContent(), /^13–24 /);
  assert.notEqual(await page.locator('.al-case h2 a').first().getAttribute('href'), firstCard); assert.equal(await page.locator('.al-case').count(), 12);
  await page.getByRole('button', { name: 'Trang trước', exact: true }).click(); assert.equal(await page.locator('.al-case h2 a').first().getAttribute('href'), firstCard);
  await page.locator('.al-category-nav button').nth(1).click(); assert.equal(await page.locator('.al-category-nav button').nth(1).getAttribute('aria-pressed'), 'true');
  assert.ok((await page.locator('.al-result-count').textContent()).endsWith(`/ ${categoryCounts[0]} tình huống`)); assert.equal(await page.locator('.al-case').count(), Math.min(12, categoryCounts[0]));
  await page.locator('.al-category-nav button').first().click();
  await page.getByRole('searchbox', { name: 'Tìm hồ sơ', exact: true }).fill('thanh toan da tru tien');
  await page.locator('.al-case h2').filter({ hasText: 'Thanh toán đã trừ tiền' }).waitFor();
  await page.getByRole('searchbox', { name: 'Tìm hồ sơ', exact: true }).fill('');
  await noOverflow(page); await page.screenshot({ path: path.join(out, 'catalog-desktop.png'), fullPage: true });
  await page.getByLabel('Cấp độ', { exact: true }).selectOption('Middle');
  assert.equal(await page.locator('.al-case').count(), Math.min(12, CASES.filter((c) => c.level === 'Middle').length));
  await page.getByLabel('Cấp độ', { exact: true }).selectOption('');
  await page.getByRole('searchbox', { name: 'Tìm hồ sơ', exact: true }).fill('không có hồ sơ này'); assert.equal(await page.locator('.al-case').count(), 0);
  await page.getByRole('searchbox', { name: 'Tìm hồ sơ', exact: true }).fill('');
  await page.getByLabel('Dạng biểu đồ', { exact: true }).selectOption('state'); assert.equal(await page.locator('.al-case-kinds a').count(), Math.min(12, CASES.length));
  await page.getByLabel('Dạng biểu đồ', { exact: true }).selectOption('');
  console.log(`Catalog: ${CASES.length} cases; category totals, pagination, accentless search, filters and desktop layout passed.`);

  const openStudio = async (study, exercise) => {
    await page.goto(`${base}/analysis/${study.id}?diagram=${exercise.kind}`);
    await page.locator('.al-own-canvas [data-analysis-diagram]').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Bắt đầu dựng biểu đồ', exact: true }).count(), 0);
  };
  const saveEdge = async (edge, via = 'sidebar') => {
    await closeSide(); await fit();
    if (via === 'click') {
      await page.locator(`.al-own-canvas [data-connect-node="${edge.from}"][data-handle-type="source"]`).click();
      await page.locator(`.al-own-canvas [data-connect-node="${edge.to}"][data-handle-type="target"]`).click();
    } else if (via === 'drag') {
      const target = await page.locator(`.al-own-canvas [data-connect-node="${edge.to}"][data-handle-type="target"]`).boundingBox();
      assert.ok(target); await pointerDrag(page.locator(`.al-own-canvas [data-connect-node="${edge.from}"][data-handle-type="source"]`), { x: target.x + target.width / 2, y: target.y + target.height / 2 });
    } else await page.getByRole('button', { name: '+ Nối thành phần', exact: true }).click();
    const form = page.locator('.al-edge-form'); await form.waitFor();
    if (via !== 'sidebar') { assert.equal(await form.getByLabel('Từ', { exact: true }).inputValue(), edge.from); assert.equal(await form.getByLabel('Đến', { exact: true }).inputValue(), edge.to); }
    await form.getByLabel('Từ', { exact: true }).selectOption(edge.from); await form.getByLabel('Đến', { exact: true }).selectOption(edge.to);
    await form.getByLabel('Hành động', { exact: true }).selectOption(edge.action); await form.getByLabel('Kiểu quan hệ', { exact: true }).selectOption(edge.relation);
    await form.getByLabel('Nhánh tình huống', { exact: true }).selectOption(edge.branch); await form.getByRole('button', { name: 'Vẽ liên kết', exact: true }).click();
    await form.waitFor({ state: 'detached' });
  };
  const grade = async (score = 100) => {
    await page.getByRole('button', { name: 'Kiểm tra', exact: true }).click();
    await page.locator('.al-feedback-heading').waitFor();
    if (score !== null) assert.equal(await page.locator('.al-feedback-heading').textContent(), `${score}/100`);
    assert.equal(await page.locator('.al-feedback-heading').evaluate((el) => el === document.activeElement), true, 'Grading moves focus to feedback heading');
  };

  stage = 'guided analysis';
  await page.getByRole('link', { name: 'Hướng dẫn cách phân tích', exact: true }).click();
  await page.locator('.al-guide').waitFor(); assert.equal(await page.locator('.ag-step-label').textContent(), 'Bước 1 / 5'); await closeSide();
  const guideStudy = CORE_CASES[1], guideExercise = guideStudy.exercises.find((e) => e.kind === 'state'), guideKey = keyFor(guideStudy, guideExercise);
  await page.goto(`${base}/analysis/${guideStudy.id}?diagram=state&guide=1`); const guide = page.locator('.al-guide'); await guide.waitFor();
  await guide.getByRole('radio').nth(0).check(); assert.ok((await guide.locator('.ag-answer-feedback').textContent()).includes('Hãy chọn lại'));
  await guide.getByRole('radio').nth(2).check(); assert.equal(await guide.locator('.ag-answer-feedback.is-correct').count(), 1);
  await page.screenshot({ path: path.join(out, 'guide-1-question-desktop.png') });
  await guide.getByRole('button', { name: 'Tiếp tục', exact: true }).click(); assert.equal(await guide.locator('.ag-body h3').evaluate((el) => el === document.activeElement), true);
  const chosen = guideExercise.nodes.findIndex((node) => !guideExercise.starter.nodes.includes(node.id)); await guide.locator('.ag-node-options input').nth(chosen).check();
  await guide.getByRole('button', { name: /^Đưa lên bàn vẽ/ }).click(); await page.locator(`.al-own-canvas [data-node-id="${guideExercise.nodes[chosen].id}"]`).waitFor();
  await page.screenshot({ path: path.join(out, 'guide-2-components-desktop.png') });
  await guide.getByRole('button', { name: 'Tiếp tục', exact: true }).click(); await guide.locator('.ag-first-link summary').click();
  await page.screenshot({ path: path.join(out, 'guide-3-main-flow-desktop.png') });
  await guide.getByRole('button', { name: 'Thử vẽ bước này', exact: true }).click(); const guidedForm = page.locator('.al-edge-form'); await guidedForm.waitFor();
  const suggested = guideExercise.reference.edges[0]; for (const [label, value] of [['Từ', suggested.from], ['Đến', suggested.to], ['Hành động', suggested.action], ['Kiểu quan hệ', suggested.relation], ['Nhánh tình huống', suggested.branch]]) assert.equal(await guidedForm.getByLabel(label, { exact: true }).inputValue(), value);
  assert.equal(await guidedForm.getByLabel('Hành động', { exact: true }).evaluate((el) => el === document.activeElement), true, 'Suggested link focuses its editable action');
  await guidedForm.getByRole('button', { name: 'Vẽ liên kết', exact: true }).click(); await guidedForm.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Định hướng', exact: true }).click(); assert.equal(await guide.locator('.ag-step-label').textContent(), 'Bước 3 / 5', 'Reopening the guide keeps the current step');
  await guide.getByRole('button', { name: 'Tiếp tục', exact: true }).click();
  const testNote = 'Given reservation hết hạn; When callback payment đến sau expiry; Then không cấp ghế và lưu yêu cầu hoàn tiền.';
  await guide.getByRole('textbox', { name: 'Viết một ca kiểm thử', exact: true }).fill(testNote); await pauseForSave(guideKey, (draft) => draft.notes.tests.includes('reservation hết hạn'));
  await page.screenshot({ path: path.join(out, 'guide-4-exceptions-desktop.png') });
  await closeSide(); await page.getByRole('button', { name: 'Định hướng', exact: true }).click(); assert.equal(await guide.locator('.ag-step-label').textContent(), 'Bước 4 / 5'); assert.equal(await guide.getByRole('textbox', { name: 'Viết một ca kiểm thử', exact: true }).inputValue(), testNote);
  await guide.getByRole('button', { name: 'Tiếp tục', exact: true }).click(); await guide.locator('.ag-review input').first().check(); await page.screenshot({ path: path.join(out, 'guide-5-review-desktop.png') });
  await guide.getByRole('button', { name: 'Kiểm tra sơ đồ và nhận góp ý', exact: true }).click(); await page.locator('.al-feedback-heading').waitFor(); assert.ok(await page.locator('.al-feedback-card').count() > 0); assert.equal(await page.locator('.al-feedback-heading').evaluate((el) => el === document.activeElement), true);
  await page.reload(); await page.locator('.al-guide').waitFor(); await page.locator('.ag-progress button').nth(3).click(); assert.equal(await guide.getByRole('textbox', { name: 'Viết một ca kiểm thử', exact: true }).inputValue(), testNote); assert.ok((await readDraft(guideKey)).reviewed.includes(0)); await noOverflow(page);
  console.log('Five-stage guide: purpose feedback, component apply, editable first link, retained step, persisted exception/review, grading and focus passed.');

  for (const exercise of exercises) {
    stage = `interactive ${exercise.kind}`; const key = keyFor(first, exercise); await openStudio(first, exercise);
    for (const name of ['Xem trước', 'Xem đáp án', 'So sánh đáp án']) assert.equal(await page.getByRole('button', { name, exact: true }).isEnabled(), true, `${name} is available before any edge is drawn`);
    await page.getByRole('button', { name: 'Xem trước', exact: true }).click();
    const ownPreview = page.getByRole('dialog', { name: 'Xem trước và đối chiếu biểu đồ', exact: true }); await ownPreview.waitFor();
    assert.equal(await ownPreview.locator('[data-analysis-diagram]').count(), 1);
    for (let i = 0; i < 3; i++) { await page.keyboard.press('Tab'); assert.equal(await ownPreview.evaluate((el) => el.contains(document.activeElement)), true, 'Preview keeps keyboard focus inside the dialog'); }
    await page.keyboard.press('Escape'); await ownPreview.waitFor({ state: 'detached' });
    assert.equal(await page.getByRole('button', { name: 'Xem trước', exact: true }).evaluate((el) => el === document.activeElement), true, 'Closing preview restores its trigger focus');
    const immediate = await page.locator('.al-drawing-area').boundingBox(); assert.ok(immediate && immediate.y < 850 && immediate.height > 250, 'Canvas is visible immediately');
    const missingNode = exercise.reference.nodes.find((id) => !exercise.starter.nodes.includes(id));
    if (missingNode) {
      await page.locator(`[data-palette-node="${missingNode}"]`).dragTo(page.locator('.al-own-canvas [data-analysis-dropzone]'));
      await page.locator(`.al-own-canvas [data-node-id="${missingNode}"]`).waitFor();
      await page.getByRole('button', { name: 'Hoàn tác', exact: true }).click(); assert.equal(await page.locator(`.al-own-canvas [data-node-id="${missingNode}"]`).count(), 0);
      await page.getByRole('button', { name: 'Làm lại thao tác', exact: true }).click(); await page.locator(`.al-own-canvas [data-node-id="${missingNode}"]`).waitFor();
    }
    for (const id of exercise.reference.nodes) if (!(await page.locator(`.al-own-canvas [data-node-id="${id}"]`).count())) await page.locator(`[data-palette-node="${id}"]`).click();
    await fit();
    if (exercise.kind === 'state') {
      const id = exercise.nodes.find((node) => node.role === 'state').id, node = page.locator(`.al-own-canvas [data-node-id="${id}"]`);
      await page.evaluate(() => { window.analysisDragEvents = []; for (const type of ['pointerdown', 'pointerup', 'pointercancel']) document.addEventListener(type, (event) => window.analysisDragEvents.push({ type, target: event.target.tagName, node: event.target.closest('[data-node-id]')?.getAttribute('data-node-id'), x: event.clientX, y: event.clientY }), { capture: true }); });
      await pointerDrag(node.locator('rect').first(), { dx: 35, dy: 30 });
      await pauseForSave(key, (draft) => Object.keys(draft.positions ?? {}).length > 1);
      const position = (await readDraft(key)).positions[id]; assert.ok(position && Number.isFinite(position.x));
      await page.reload(); await page.locator('.al-own-canvas [data-analysis-diagram]').waitFor(); assert.deepEqual((await readDraft(key)).positions[id], position);
    }
    for (const [i, edge] of exercise.reference.edges.entries()) await saveEdge(edge, i === 0 ? 'click' : i === 1 && edge.from !== edge.to ? 'drag' : 'sidebar');
    await pauseForSave(key, (draft) => draft.document.edges.length > 3);
    assert.equal((await readDraft(key)).document.edges.length, exercise.reference.edges.length);
    await page.getByRole('button', { name: 'Ghi chú', exact: true }).click(); await page.getByRole('textbox', { name: 'Giả định & câu hỏi', exact: true }).fill('Xác nhận SLA, dữ kiện đầu vào và chính sách đối soát với PO.');
    for (const [summary, value] of [['Quyết định & đánh đổi', 'Commit dữ liệu cùng outbox trước ACK; giữ idempotency key ổn định.'], ['Ca kiểm thử', 'Given callback gửi lặp; When xử lý lại; Then chỉ một side effect.']]) {
      await page.locator('.al-notes details').filter({ has: page.locator('summary', { hasText: summary }) }).locator('summary').click(); await page.getByRole('textbox', { name: summary, exact: true }).fill(value);
    }
    await closeSide(); await pauseForSave(key, (draft) => draft.notes.tests.includes('Given callback'));
    if (exercise.kind === 'sequence') {
      assert.equal((await readDraft(key)).referenceViewed, false, 'Exports work before viewing an answer');
      await page.evaluate(() => document.documentElement.dataset.theme = 'dark');
      await page.waitForFunction(() => { const rgb = getComputedStyle(document.querySelector('.al-own-canvas [data-analysis-dropzone]')).backgroundColor.match(/\d+/g)?.slice(0, 3).map(Number); return rgb && rgb.reduce((sum, value) => sum + value, 0) < 250; });
      const background = await page.locator('.al-own-canvas [data-analysis-dropzone]').evaluate((el) => getComputedStyle(el).backgroundColor);
      for (const [name, extension] of [['Tải SVG', '.svg'], ['Tải PlantUML', '.puml'], ['Tải báo cáo', '.md']]) {
        await openMenu(); const pending = page.waitForEvent('download'); await page.getByRole('button', { name, exact: true }).click(); const file = await pending;
        assert.ok(file.suggestedFilename().endsWith(extension)); const content = await fs.readFile(await file.path(), 'utf8'); await file.saveAs(path.join(out, `before-answer${extension}`));
        if (extension === '.svg') { assert.ok(content.includes(`fill="${background}"`), 'Dark SVG includes explicit panel background'); assert.ok(!content.includes('data-canvas-ui'), 'SVG omits editor handles'); assert.match(content, /xmlns="http:\/\/www.w3.org\/2000\/svg"/); }
        if (extension === '.puml') assert.match(content, /^@startuml/);
        if (extension === '.md') assert.ok(content.includes('100/100') && content.includes('Given callback'));
      }
      await closeMenu(); await page.evaluate(() => document.documentElement.dataset.theme = 'light');
    }
    await page.getByRole('button', { name: 'Xem đáp án', exact: true }).click();
    const preview = page.getByRole('dialog', { name: 'Xem trước và đối chiếu biểu đồ', exact: true }); await preview.waitFor();
    assert.equal(await preview.locator('[data-analysis-diagram]').count(), 1);
    assert.equal(await preview.locator('[data-node-id]').count(), exercise.reference.nodes.length);
    await preview.getByRole('button', { name: 'Bài làm', exact: true }).click(); assert.equal(await preview.locator('[data-analysis-diagram]').count(), 1);
    await preview.getByRole('button', { name: 'So sánh', exact: true }).click(); assert.equal(await preview.locator('[data-analysis-diagram]').count(), 2);
    await noOverflow(page); await page.screenshot({ path: path.join(out, `${exercise.kind}-preview-dialog.png`) });
    await preview.getByRole('button', { name: 'Đóng xem trước', exact: true }).click(); await preview.waitFor({ state: 'detached' });
    await grade(); await noOverflow(page); await page.getByRole('button', { name: 'So sánh đáp án', exact: true }).click();
    assert.equal(await page.locator('.al-compare-grid [data-analysis-diagram]').count(), 2); await noOverflow(page); await closeSide();
    await page.screenshot({ path: path.join(out, `${exercise.kind}-compare-desktop.png`) });
    await page.reload(); await page.locator('.al-own-canvas [data-analysis-diagram]').waitFor(); assert.equal((await readDraft(key)).document.edges.length, exercise.reference.edges.length);
    console.log(`Interactive studio passed: ${exercise.kind}.`);
  }

  stage = 'wrong order and progressive hints';
  const seq = exercises.find((exercise) => exercise.kind === 'sequence'), seqKey = keyFor(first, seq), completeSequence = await readDraft(seqKey);
  await openStudio(first, seq); await fit();
  const firstOrder = seq.criteria.find((criterion) => criterion.rule.type === 'order').rule;
  const stored = await readDraft(seqKey), earlier = stored.document.edges.find((edge) => edge.action === firstOrder.first), later = stored.document.edges.find((edge) => edge.action === firstOrder.then);
  const destination = await page.locator(`.al-own-canvas [data-edge-id="${later.id}"] .al-svg-label`).boundingBox(); assert.ok(destination);
  await pointerDrag(page.locator(`.al-own-canvas [data-edge-id="${earlier.id}"] .al-svg-label`), { x: destination.x + destination.width / 2, y: destination.y + destination.height + 28 });
  await grade(null); assert.notEqual(await page.locator('.al-feedback-heading').textContent(), '100/100'); assert.ok(await page.locator('.al-own-canvas .al-canvas-edge.is-wrong').count() > 0);
  const wrongCard = page.locator('.al-feedback-card').filter({ has: page.locator('.al-error-badge') }).first();
  await wrongCard.getByRole('button', { name: 'Gợi ý', exact: true }).click(); const firstHint = await wrongCard.locator('.al-hint').textContent();
  await wrongCard.getByRole('button', { name: 'Cách sửa', exact: true }).click(); assert.notEqual(await wrongCard.locator('.al-hint').textContent(), firstHint);
  assert.equal(await wrongCard.getByText('Giải thích', { exact: true }).count(), 1);
  stage = 'missing edge highlighting';
  const incomplete = structuredClone(completeSequence); incomplete.document.edges = incomplete.document.edges.filter((edge) => edge.action !== 'paid');
  await page.evaluate(({ key, draft }) => localStorage.setItem(key, JSON.stringify(draft)), { key: seqKey, draft: incomplete }); await page.reload(); await page.locator('.al-own-canvas [data-analysis-diagram]').waitFor(); await grade(null);
  const gapCard = page.locator('.al-feedback-card').filter({ has: page.locator('.al-missing-badge') }).first(); await gapCard.getByRole('button', { name: 'Chỉ trên hình', exact: true }).click();
  assert.ok(await page.locator('.al-own-canvas .al-canvas-edge.is-ghost').count() > 0); assert.ok(await page.locator('.al-own-canvas .al-canvas-node.is-missing').count() > 0);
  await page.screenshot({ path: path.join(out, 'missing-feedback-desktop.png') });
  await page.evaluate(({ key, draft }) => localStorage.setItem(key, JSON.stringify(draft)), { key: seqKey, draft: completeSequence });

  stage = 'whole authored bank';
  const studies = quick ? [first] : CORE_CASES;
  const samples = studies.flatMap((study) => study.exercises.map((exercise) => ({ study, exercise })));
  if (!quick) for (const [index, core] of CORE_CASES.entries()) {
    const derived = CASES.find((study) => study.familyId === core.id && study.id !== core.id); assert.ok(derived, `Derived sample missing for ${core.id}`);
    samples.push({ study: derived, exercise: derived.exercises[index % 4] });
  }
  if (!quick) assert.equal(samples.length, 80, 'Browser sampling covers 64 core diagrams and one focused variant per family');
  const seeded = [];
  for (const { study, exercise } of samples) if (study.id !== first.id) {
    const draft = createDraft(exercise); draft.document = structuredClone(exercise.reference); draft.updatedAt = new Date().toISOString(); seeded.push({ key: keyFor(study, exercise), draft });
  }
  await page.evaluate((rows) => { for (const row of rows) localStorage.setItem(row.key, JSON.stringify(row.draft)); }, seeded);
  let checked = 0;
  for (const { study, exercise } of samples) {
    stage = `bank ${study.id}/${exercise.kind}`; await openStudio(study, exercise);
    assert.ok(!/NaN|undefined/.test(await page.locator('.al-own-canvas [data-analysis-diagram]').innerHTML()));
    if (study.familyId && ['state', 'activity'].includes(exercise.kind)) { await svgTextBounds(page, `${study.id}/${exercise.kind}`); await fit(); await page.screenshot({ path: path.join(out, `focused-${study.familyId}-${exercise.kind}.png`) }); }
    await grade(); await noOverflow(page);
    await page.getByRole('button', { name: 'So sánh đáp án', exact: true }).click(); assert.equal(await page.locator('.al-compare-grid [data-analysis-diagram]').count(), 2); await noOverflow(page);
    if (++checked % 8 === 0) console.log(`Bank: ${checked}/${samples.length} models render and grade 100/100.`);
  }

  stage = 'touch mobile studio';
  const touch = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce', acceptDownloads: true, storageState: await context.storageState() });
  await mockGuest(touch); const phone = await touch.newPage(); watch(phone);
  for (const exercise of exercises) {
    await phone.goto(`${base}/analysis/${first.id}?diagram=${exercise.kind}`); await phone.locator('.al-own-canvas [data-analysis-diagram]').waitFor(); await noOverflow(phone, `mobile ${exercise.kind}`);
    const area = await phone.locator('.al-drawing-area').boundingBox(); assert.ok(area && area.y < 844, `${exercise.kind}: mobile canvas is visible`);
    await phone.locator('.al-own-canvas .al-canvas-toolbar').getByRole('button', { name: 'Vừa khung', exact: true }).tap();
    const edge = exercise.reference.edges[0]; await phone.locator(`.al-own-canvas [data-connect-node="${edge.from}"][data-handle-type="source"]`).tap(); await phone.locator(`.al-own-canvas [data-connect-node="${edge.to}"][data-handle-type="target"]`).tap();
    await phone.locator('.al-edge-form').waitFor(); assert.equal(await phone.locator('.al-edge-form').getByLabel('Đến', { exact: true }).inputValue(), edge.to); await phone.getByRole('button', { name: 'Đóng bảng bên', exact: true }).tap();
    await phone.getByRole('button', { name: 'Kiểm tra', exact: true }).tap(); await phone.locator('.al-feedback-heading').waitFor(); assert.equal(await phone.locator('.al-feedback-heading').textContent(), '100/100'); await noOverflow(phone); await phone.screenshot({ path: path.join(out, `${exercise.kind}-mobile.png`), fullPage: true });
    await phone.getByRole('button', { name: 'Xem đáp án', exact: true }).tap(); const mobilePreview = phone.getByRole('dialog', { name: 'Xem trước và đối chiếu biểu đồ', exact: true }); await mobilePreview.waitFor(); await mobilePreview.getByRole('button', { name: 'So sánh', exact: true }).tap(); assert.equal(await mobilePreview.locator('[data-analysis-diagram]').count(), 2); await noOverflow(phone); await phone.screenshot({ path: path.join(out, `${exercise.kind}-preview-mobile.png`) }); await mobilePreview.getByRole('button', { name: 'Đóng xem trước', exact: true }).tap();
  }
  await phone.goto(`${base}/analysis/${guideStudy.id}?diagram=state&guide=1`); await phone.locator('.al-guide').waitFor();
  for (let i = 0; i < 5; i++) { await phone.locator('.ag-progress button').nth(i).tap(); await noOverflow(phone, `mobile guide stage ${i + 1}`); await phone.screenshot({ path: path.join(out, `guide-${i + 1}-mobile.png`), fullPage: true }); }
  await phone.goto(`${base}/analysis`); await phone.locator('.al-catalog-head').waitFor(); await noOverflow(phone); assert.equal(await phone.locator('.al-case').count(), 12); await phone.getByRole('button', { name: 'Trang sau', exact: true }).tap(); assert.match(await phone.locator('.al-result-count').textContent(), /^13–24 /); await noOverflow(phone); await phone.screenshot({ path: path.join(out, 'catalog-mobile.png'), fullPage: true }); await touch.close();

  stage = 'scoped reset and corrupt draft'; await openStudio(first, seq); await openMenu(); await page.getByRole('button', { name: 'Làm lại bài này', exact: true }).click(); await page.getByRole('alertdialog').waitFor(); await page.getByRole('button', { name: 'Giữ bài đang làm', exact: true }).click(); assert.equal((await readDraft(seqKey)).document.edges.length, seq.reference.edges.length);
  await closeMenu(); await openMenu(); await page.getByRole('button', { name: 'Làm lại bài này', exact: true }).click(); await page.getByRole('button', { name: 'Xác nhận làm lại', exact: true }).click(); await pauseForSave(seqKey, (draft) => draft.document.edges.length === 0); await page.locator('.al-own-canvas [data-analysis-diagram]').waitFor();
  assert.ok((await readDraft(keyFor(first, exercises.find((exercise) => exercise.kind === 'usecase')))).document.edges.length > 0);
  await page.evaluate((key) => localStorage.setItem(key, '{broken-json'), seqKey); await page.reload(); await page.locator('.al-alert').waitFor(); await page.locator('.al-own-canvas [data-analysis-diagram]').waitFor();
  await page.goto(`${base}/analysis/no-such-case`); await page.getByRole('heading', { name: 'Không tìm thấy hồ sơ phân tích', exact: true }).waitFor();
  assert.deepEqual(errors, []); stage = 'finished';
  console.log(`PASS: 4 interactive diagram editors; palette/drop, pointer movement, click/drag/touch connections, undo/redo, saved layout, progressive gap/error hints, answer comparison, notes, dark SVG/PlantUML/report exports, ${checked} authored models, desktop/mobile/focus, scoped reset and corrupt drafts.`);
  console.log(`Artifacts: ${out}`);
} catch (error) {
  const diagnostic = { stage, error: String(error?.stack ?? error), url: page && !page.isClosed() ? page.url() : null, errors, failures: failures.slice(-12), consoleErrors: consoleErrors.slice(-12) };
  if (page && !page.isClosed()) {
    try { diagnostic.dragEvents = await page.evaluate(() => window.analysisDragEvents ?? []); diagnostic.currentDraft = await page.evaluate(() => { const id = location.pathname.split('/').at(-1), kind = new URLSearchParams(location.search).get('diagram'); return JSON.parse(localStorage.getItem(`codetrace.analysis.guest.${id}.${kind}.v1`) ?? 'null'); }); } catch {}
    try { await page.screenshot({ path: path.join(out, 'failure.png'), fullPage: true, timeout: 5000 }); } catch {}
    try { diagnostic.body = (await page.locator('body').innerText({ timeout: 3000 })).slice(0, 9000); await fs.writeFile(path.join(out, 'failure.html'), await page.content()); } catch {}
  }
  await fs.writeFile(path.join(out, 'failure-context.json'), JSON.stringify(diagnostic, null, 2)); console.error(`FAILED during ${stage}: ${error.message}\nArtifacts: ${out}`); throw error;
} finally {
  // Playwright 1.48 may reject an internal pending initial-navigation promise
  // when Edge closes a target. Only this known teardown rejection is ignored;
  // test-time crashes and all other rejections remain failures.
  const onTeardownRejection = (error) => {
    if (error?.constructor?.name === 'TargetClosedError' && String(error?.stack).includes('FrameSession.dispose')) teardownRejections.push(String(error));
    else throw error;
  };
  process.on('unhandledRejection', onTeardownRejection);
  try {
    if (browser?.isConnected()) {
      for (const context of browser.contexts()) { for (const ownedPage of context.pages()) await ownedPage.close(); await context.close(); }
      await browser.close();
    }
    await web.close(); await new Promise(setImmediate);
    if (teardownRejections.length) console.log(`Browser teardown: ${teardownRejections.length} expected Playwright target-close rejection handled.`);
  } finally { process.removeListener('unhandledRejection', onTeardownRejection); }
}
