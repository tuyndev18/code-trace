// Semantic content and model checks for the 100 advanced practical cases.
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const vite = await createServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'error' });
try {
  const { APPLIED_CASES, APPLIED_GROUPS } = await vite.ssrLoadModule('/src/lessons/applied/index.ts');
  const { LESSONS } = await vite.ssrLoadModule('/src/lessons/index.ts');
  const { ITEMS } = await vite.ssrLoadModule('/src/practice/index.ts');
  const ids = new Set();
  const orders = new Set();
  const reviews = new Set();
  assert.equal(APPLIED_CASES.length, 100, 'Need exactly 100 new practical cases');
  for (const level of ['Middle', 'Senior']) assert.equal(APPLIED_CASES.filter(c => c.level === level).length, 50, level);
  for (const group of APPLIED_GROUPS) assert.equal(APPLIED_CASES.filter(c => c.group === group.id).length, 25, group.id);
  let evaluations = 0;
  for (const c of APPLIED_CASES) {
    assert(!ids.has(c.id), `Duplicate case id ${c.id}`); ids.add(c.id);
    assert(!orders.has(c.order), `Duplicate order ${c.order}`); orders.add(c.order);
    assert(c.order >= 1000 && c.order <= 1099, c.id);
    assert.equal(LESSONS.filter(l => l.id === c.id).length, 1, `${c.id}: registration`);
    assert(c.context.length > 70 && c.invariant.length > 30 && c.diagnosis.length > 40, `${c.id}: incomplete incident`);
    assert(c.assumptions.length >= 2 && c.references.length >= 1, `${c.id}: assumptions/sources`);
    assert(c.references.every(r => /^https:\/\//.test(r.url) && r.title), `${c.id}: invalid source`);
    assert(c.evidence.length === 3 && c.evidence.every(e => e.source && e.observation && e.interpretation), `${c.id}: evidence`);
    assert(c.runbook.length === 3 && c.runbook.every(s => s.title && s.note && s.code), `${c.id}: runbook`);
    assert.equal(c.strategies.length, 3);
    assert(c.strategies.every(s => s.name && s.mechanism && s.tradeoff), `${c.id}: tradeoff`);
    assert(c.code.length > 0 && c.code.every(f => f.source?.trim() || f.variants), `${c.id}: real code/config`);
    assert.equal(c.signals.filter(s => s.correct).length, 2, `${c.id}: evidence question`);
    assert(c.estimate.answer > 0 && Number.isFinite(c.estimate.answer), `${c.id}: estimate`);
    assert(c.review.lines.length >= 6 && c.review.lines.length <= 20, `${c.id}: review length`);
    const source = c.review.lines.join('\n');
    assert(!reviews.has(source), `${c.id}: reused review snippet`); reviews.add(source);
    assert(c.review.bugs.length >= 1 && c.review.bugs.length <= 4, `${c.id}: review bugs`);
    for (const bug of c.review.bugs) {
      assert(Number.isInteger(bug.line) && bug.line >= 1 && bug.line <= c.review.lines.length && bug.why, `${c.id}: bug line`);
      assert(!/^\s*(?:#|--|\/\/)/.test(c.review.lines[bug.line - 1]), `${c.id}: review bug points to a comment`);
    }
    const prose = [c.title, c.short, c.summary, c.context, c.invariant, c.assumptions, c.evidence, c.diagnosis,
      c.strategies, c.runbook.map(s => ({ title: s.title, note: s.note })), c.fault, c.rollback,
      c.verification, c.followUp, c.review.prompt, c.review.bugs, c.review.explain, c.estimate.prompt, c.estimate.solution, c.signals];
    const glued = (JSON.stringify(prose).match(/[\p{L}]{20,}/gu) ?? []).find(word => /[^\x00-\x7f]/.test(word));
    assert(!glued, `${c.id}: Vietnamese prose has glued words: ${glued}`);
    assert(c.assess({ strategy: c.recommended, load: 1, fault: false }).invariantHolds,
      `${c.id}: recommended approach violates its invariant at baseline`);
    const outputs = new Set();
    for (let strategy = 0; strategy < 3; strategy++) for (const load of [0.5, 1, 1.75, 3]) for (const fault of [false, true]) {
      const input = Object.freeze({ strategy, load, fault });
      const a = c.assess(input);
      assert.deepEqual(c.assess(input), a, `${c.id}: non-deterministic assessment`);
      assert.equal(a.metrics.length, 4);
      assert(a.outcome?.length > 20 && typeof a.invariantHolds === 'boolean', `${c.id}: assessment explanation`);
      for (const m of a.metrics) {
        assert(m.label && typeof m.unit === 'string' && Number.isFinite(m.value) && m.value >= 0, `${c.id}: metric ${m.label}`);
        assert(m.target === undefined || Number.isFinite(m.target), `${c.id}: metric threshold`);
      }
      outputs.add(JSON.stringify(a)); evaluations++;
    }
    assert(outputs.size >= 4, `${c.id}: controls do not meaningfully affect the scenario`);
    const practice = ITEMS.filter(q => q.lesson === c.id && !q.moduleOnly);
    assert.equal(practice.length, 6, `${c.id}: practice count`);
    assert.equal(practice.filter(q => ['multi', 'order', 'estimate', 'review'].includes(q.kind)).length, 4, `${c.id}: discriminating practice`);
  }
  // Physical boundary regressions identified during independent content review.
  const assess = (id, strategy, load = 1, fault = true) => {
    const c = APPLIED_CASES.find(c => c.id === id);
    assert(c, id);
    return c.assess({ strategy, load, fault });
  };
  const fd = assess('ops-fd-exhaustion', 2, 2);
  assert.equal(fd.metrics[0].value, 6400, 'Two sockets per request: active FD demand');
  assert.equal(fd.metrics[2].value, 6700, 'Active FD demand plus 300 baseline FDs');
  assert.equal(fd.invariantHolds, false, '4096 FDs cannot satisfy demand 6700');
  assert.equal(assess('ops-pdb-drain', 1).metrics[2].value, 0,
    'An existing NotReady pod consumes maxUnavailable=1 before voluntary eviction');
  const hpa = assess('ops-hpa-missing-requests', 0);
  assert.equal(hpa.metrics[1].value, 9, 'Floating-point noise must not turn exactly nine pods into ten');
  assert.equal(hpa.invariantHolds, true);
  assert.equal(assess('ops-startup-probe-loop', 2, 1, false).metrics[1].value, 150,
    'Initial delay 120s plus three 10s probe periods');
  assert.equal(assess('arch-session-timeline', 1, 3).metrics[2].value, 0,
    'A primary read does not wait for standby replay');
  assert.equal(assess('dbops-pooler-session-state', 2).invariantHolds, true,
    'RLS rejecting missing context preserves tenant isolation');
  assert.equal(assess('dbops-replica-identity', 2).metrics[1].value, 200,
    'Only 20% UPDATE/DELETE events need the missing replica identity');
  assert.equal(assess('dbops-large-transaction-apply', 0).metrics[3].value, 3000,
    'WAL includes the repeated million row attempts');
  assert.equal(assess('arch-cdc-delete-resurrection', 1, 1, false).invariantHolds, true,
    'A retry-dropping policy cannot lose retries in a window containing no retries');
  console.log(JSON.stringify({ cases: ids.size, levels: { Middle: 50, Senior: 50 }, groups: 4, evaluations, questions: ids.size * 6, physicalBoundaryRegressions: 9 }));
} finally { await vite.close(); }
