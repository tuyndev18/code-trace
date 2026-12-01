import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHALLENGES, challengeById, validConfig, simulate } from '../src/challenges/model.mjs';

function combinations(controls, config = {}) {
  if (!controls.length) return [config];
  const [control, ...rest] = controls;
  return control.options.flatMap((o) => combinations(rest, { ...config, [control.key]: o.value }));
}
for (const c of CHALLENGES) {
  for (const variant of ['base', 'transfer']) test(`${c.id}/${variant}: achievable, finite, deterministic and constrained`, () => {
    assert.equal(simulate(c, c.defaults, variant).passed, false, 'The incident must start broken');
    let solutions = 0;
    for (const config of combinations(c.controls)) {
      const r = simulate(c, config, variant);
      assert.deepEqual(simulate(c, config, variant), r);
      for (const k of ['p95', 'errors', 'cost', 'capacity', 'load']) assert.ok(Number.isFinite(r[k]) && r[k] >= 0, `${k} must be finite and nonnegative`);
      assert.ok(r.errors <= 100);
      assert.equal(r.passed, r.p95 <= c.target && r.errors <= 1 && r.cost <= c.budget && r.load / (r.capacity + 0.5) <= 0.9);
      if (r.passed) solutions++;
    }
    assert.ok(solutions > 0, 'Must have a feasible solution');
  });
}
test('More application replicas do not fix N+1 at a shared DB', () => {
  const c = challengeById('n-plus-one');
  const original = simulate(c, c.defaults);
  assert.equal(simulate(c, { ...c.defaults, replicas: '4' }).p95, original.p95);
  assert.ok(simulate(c, { ...c.defaults, query: 'batch', index: 'on' }).passed);
});
test('Oversized pool degrades a contended database', () => {
  const c = challengeById('pool-saturation');
  assert.ok(simulate(c, { pool: '24', query: 'fast', replicas: '2' }).errors > 0);
  assert.ok(simulate(c, { pool: '8', query: 'fast', replicas: '1' }, 'transfer').passed);
});
test('Jitter alone does not prevent a hot-key stampede', () => {
  const c = challengeById('cache-stampede');
  assert.equal(simulate(c, { ...c.defaults, ttl: 'jitter' }).passed, false);
  assert.ok(simulate(c, { ...c.defaults, ttl: 'jitter', coalesce: 'on' }, 'transfer').passed);
});
test('Workers need to respect downstream quota', () => {
  const c = challengeById('queue-backlog');
  assert.equal(simulate(c, { workers: '4', batch: 'on', limiter: 'off' }).passed, false);
  assert.ok(simulate(c, { workers: '4', batch: 'on', limiter: 'on' }, 'transfer').passed);
});
test('Unknown values, arrays, extra controls and variants are rejected', () => {
  const c = CHALLENGES[0];
  for (const value of [null, [], {}, { ...c.defaults, replicas: 1 }, { ...c.defaults, replicas: '999' }, { ...c.defaults, extra: 'on' }]) {
    assert.equal(validConfig(c, value), false);
    assert.throws(() => simulate(c, value));
  }
  assert.throws(() => simulate(c, c.defaults, 'bogus'));
});
