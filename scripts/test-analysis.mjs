import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// Load the real TypeScript modules without serving HTTP or launching a browser.
const web = await createServer({
  appType: 'custom', logLevel: 'error',
  server: { middlewareMode: true, hmr: false },
  optimizeDeps: { noDiscovery: true, include: [] },
});
const failures = [];
let checks = 0;
const check = (name, run) => {
  try { run(); checks++; }
  catch (error) { failures.push({ name, error }); }
};
const clone = (value) => structuredClone(value);
const unique = (rows, label) => assert.equal(new Set(rows).size, rows.length, `${label}: duplicate ID`);

try {
  const { CASES, CORE_CASES, SCENARIO_VARIANTS, KINDS, caseById } = await web.ssrLoadModule('/src/analysis/catalog.ts');
  const { gradeDiagram, structuralIssues, createDraft, parseDraft, storageKey, analysisReport } = await web.ssrLoadModule('/src/analysis/model.ts');
  const { diagramToPlantUml } = await web.ssrLoadModule('/src/analysis/export.ts');
  const { analyzeFeedback } = await web.ssrLoadModule('/src/analysis/feedback.ts');
  const { DiagramCanvas } = await web.ssrLoadModule('/src/analysis/DiagramCanvas.tsx');

  check('catalog has 160 cases, 640 exercises and balanced experience levels', () => {
    assert.equal(CASES.length, 160);
    assert.equal(CORE_CASES.length, 16);
    assert.equal(SCENARIO_VARIANTS.length, 144);
    assert.equal(CASES.reduce((count, row) => count + row.exercises.length, 0), 640);
    assert.equal(CASES.filter((row) => row.level === 'Middle').length, 80);
    assert.equal(CASES.filter((row) => row.level === 'Senior').length, 80);
    unique(CASES.map((row) => row.id), 'cases');
    unique(CASES.map((row) => row.title), 'case titles');
    assert.deepEqual(KINDS.map((row) => row.id).sort(), ['activity', 'sequence', 'state', 'usecase']);
    assert.equal(caseById('unknown-case'), undefined);
    for (const study of CASES) {
      assert.equal(caseById(study.id), study);
      assert.match(study.id, /^[a-z0-9-]+$/);
      assert.ok(study.context.length > 100 && study.summary.length > 30, study.id);
      assert.ok(study.artifacts.length >= 2 && study.constraints.length >= 3, study.id);
      assert.ok(study.artifacts.every((artifact) => artifact.body.length > 40), study.id);
      assert.deepEqual(study.exercises.map((row) => row.kind).sort(), ['activity', 'sequence', 'state', 'usecase']);
    }
  });

  check('sixteen workflow families each have nine authored policy scenarios', () => {
    unique(CORE_CASES.map((row) => row.id), 'families');
    unique(SCENARIO_VARIANTS.map((row) => row.id), 'scenario profiles');
    unique(SCENARIO_VARIANTS.map((row) => row.title), 'scenario titles');
    unique(SCENARIO_VARIANTS.map((row) => row.evidence.trim()), 'scenario evidence');
    const familyIds = new Set(CORE_CASES.map((row) => row.id));
    assert.ok(SCENARIO_VARIANTS.every((row) => familyIds.has(row.baseId)));
    for (const family of CORE_CASES) {
      const variants = SCENARIO_VARIANTS.filter((row) => row.baseId === family.id);
      assert.equal(variants.length, 9, family.id);
      assert.equal(CASES.filter((row) => (row.familyId ?? row.id) === family.id).length, 10, family.id);
      for (const profile of variants) {
        const scenario = caseById(profile.id);
        assert.equal(scenario.familyId, family.id);
        assert.equal(scenario.level, family.level);
        assert.ok(profile.situation.length > 80 && profile.summary.length > 30, profile.id);
        assert.ok(profile.evidence.length > 80 && profile.evidence.split('\n').length >= 3, profile.id);
        assert.equal(profile.constraints.length, 3, profile.id);
        assert.equal(profile.prompts.length, 3, profile.id);
        unique(profile.constraints, `${profile.id} constraints`);
        unique(profile.prompts, `${profile.id} review prompts`);
        assert.equal(scenario.artifacts[0].body, profile.evidence);
      }
    }
  });

  for (const profile of SCENARIO_VARIANTS) {
    const scenario = caseById(profile.id), base = caseById(profile.baseId);
    for (const kind of ['state', 'activity']) check(`${profile.id}/${kind}: retained paths have complementary focus guards`, () => {
      const exercise = scenario.exercises.find((row) => row.kind === kind);
      const original = base.exercises.find((row) => row.kind === kind);
      const source = kind === 'state' ? profile.state.source : profile.activity.source;
      const retained = exercise.reference.edges.filter((edge) => edge.from === source && edge.branch !== 'focus');
      const sourceNode = exercise.nodes.find((node) => node.id === source);
      assert.ok(sourceNode && sourceNode.role !== 'final', 'Focus must start at an existing non-final node');
      // A scenario may add an appeal path to a business state with no prior outgoing edge.
      // Where ordinary edges exist, every retained edge must carry the complementary guard.
      for (const edge of retained) {
        const action = exercise.actions.find((row) => row.id === edge.action);
        assert.match(action.label, /^\[Ngoài điều kiện nhánh trọng tâm\]/, edge.id);
      }
      const focused = exercise.reference.edges.filter((edge) => edge.branch === 'focus');
      assert.ok(focused.every((edge) => edge.from !== original.nodes.find((node) => node.role === 'final')?.id));
      assert.ok(focused.every((edge) => edge.to !== original.nodes.find((node) => node.role === 'initial')?.id));
      if (kind === 'state') {
        assert.ok(focused.some((edge) => edge.from === source && edge.to === 'focus-state'));
        assert.ok(focused.some((edge) => edge.from === 'focus-state' && edge.to === profile.state.destination));
      } else {
        assert.ok(focused.some((edge) => edge.from === source && edge.to === 'focus-task'));
        const outcomes = focused.filter((edge) => edge.from === 'focus-decision');
        assert.equal(outcomes.length, 2);
        assert.ok(outcomes.some((edge) => edge.to === profile.activity.okTarget && edge.action === 'focus-allow'));
        assert.ok(outcomes.some((edge) => edge.to === profile.activity.failTarget && edge.action === 'focus-deny'));
        assert.notEqual(profile.activity.ok, profile.activity.fail);
        assert.ok(outcomes.every((edge) => /^\[.+?\]/.test(exercise.actions.find((row) => row.id === edge.action).label)), 'Both outcomes need authored conditions');
      }
    });
    check(`${profile.id}/sequence: focus check returns before its persisted effect`, () => {
      const exercise = scenario.exercises.find((row) => row.kind === 'sequence');
      const trace = exercise.reference.edges.filter((edge) => edge.branch === 'focus');
      assert.deepEqual(trace.map((edge) => edge.action), ['focus-check', 'focus-result', 'focus-effect']);
      assert.deepEqual(trace.map((edge) => edge.relation), ['sync', 'return', 'sync']);
      assert.equal(trace[0].from, profile.sequence.source);
      assert.equal(trace[1].to, profile.sequence.source);
      assert.equal(trace[2].to, profile.sequence.store);
      const rule = exercise.criteria.find((row) => row.rule.type === 'order' && row.rule.branch === 'focus' && row.rule.first === 'focus-result' && row.rule.then === 'focus-effect');
      assert.ok(rule);
      const document = clone(exercise.reference);
      const first = document.edges.findIndex((edge) => edge.action === 'focus-result');
      const second = document.edges.findIndex((edge) => edge.action === 'focus-effect');
      [document.edges[first], document.edges[second]] = [document.edges[second], document.edges[first]];
      assert.equal(gradeDiagram(exercise, document).checks.find((row) => row.criterion.id === rule.id).passed, false);
    });
  }

  for (const study of CASES) for (const exercise of study.exercises) {
    const name = `${study.id}/${exercise.kind}`;
    check(`${name}: reference satisfies every authored criterion`, () => {
      unique(exercise.nodes.map((row) => row.id), `${name} nodes`);
      unique(exercise.actions.map((row) => row.id), `${name} actions`);
      unique(exercise.branches.map((row) => row.id), `${name} branches`);
      unique(exercise.criteria.map((row) => row.id), `${name} criteria`);
      assert.ok(exercise.criteria.length >= 6);
      assert.ok(exercise.criteria.every((criterion) => Number.isFinite(criterion.weight) && criterion.weight > 0));
      const forbiddenActions = exercise.criteria.filter((criterion) => criterion.rule.type === 'absent-action').map((criterion) => criterion.rule.action);
      const alternatives = exercise.actions.filter((action) => action.id.startsWith('alternative-') || action.id === 'focus-unsafe').map((action) => action.id);
      assert.equal(alternatives.length, study.familyId ? 3 : 2, 'Base exercises have two alternatives; focused scenarios add one policy-specific unsafe action');
      assert.deepEqual([...forbiddenActions].sort(), alternatives.sort(), 'Every explicit wrong alternative needs a grading rule');
      assert.ok(exercise.walkthrough.length >= 2 && exercise.reviewPrompts.length >= 3);
      const result = gradeDiagram(exercise, exercise.reference);
      assert.deepEqual(result.issues, []);
      assert.equal(result.score, 100);
      assert.equal(result.passed, exercise.criteria.length);
      assert.ok(result.checks.every((row) => row.passed));
      const feedback = analyzeFeedback(exercise, exercise.reference);
      assert.deepEqual(feedback.missing, []);
      assert.deepEqual(feedback.wrong, []);
      assert.equal(feedback.score, 100);
      assert.equal(feedback.good, feedback.total);
      assert.ok(gradeDiagram(exercise, exercise.starter).score < 100, 'Starter must require work');
      assert.ok(gradeDiagram(exercise, { nodes: [], edges: [] }).score < 100, 'Empty diagram cannot pass');
    });

    check(`${name}: native SVG renders with finite geometry`, () => {
      const markup = renderToStaticMarkup(createElement(DiagramCanvas, { exercise, document: exercise.reference, title: study.title }));
      assert.ok(markup.includes('<svg'), 'Every reference needs a native SVG diagram');
      assert.ok(!/\b(?:x|y|x1|x2|y1|y2|cx|cy|rx|ry|r|width|height|d|viewBox|transform|points)="[^"]*(?:NaN|Infinity)/.test(markup), 'SVG geometry must not contain NaN or Infinity');
      assert.ok(!markup.includes('[object Object]'), 'Labels must remain readable text');
    });

    check(`${name}: missing participants cannot satisfy their interactions`, () => {
      const removed = exercise.reference.edges[0].from;
      const document = clone(exercise.reference);
      document.nodes = document.nodes.filter((id) => id !== removed);
      const result = gradeDiagram(exercise, document);
      assert.ok(result.score < 100);
      assert.ok(result.issues.length > 0);
      assert.ok(result.checks.some((row) => row.criterion.rule.type === 'edge' && row.criterion.rule.from === removed && !row.passed));
    });

    check(`${name}: a missing interaction has one ghost edge and staged specific hints`, () => {
      const edge = exercise.reference.edges[0];
      const document = clone(exercise.reference);
      document.edges = document.edges.filter((row) => row.id !== edge.id);
      const criterion = exercise.criteria.find((row) => row.rule.type === 'edge' && row.rule.action === edge.action);
      const feedback = analyzeFeedback(exercise, document);
      const gap = feedback.missing.find((row) => row.id === criterion.id);
      assert.ok(gap);
      assert.equal(gap.edge.action, edge.action);
      assert.equal(gap.edge.from, edge.from);
      assert.equal(gap.edge.to, edge.to);
      assert.ok(gap.nodeIds.includes(edge.from) && gap.nodeIds.includes(edge.to));
      assert.ok(gap.level1.length > 25 && gap.level2.length > 25 && gap.level1 !== gap.level2);
      assert.equal(feedback.missing.filter((row) => row.edge?.action === edge.action).length, 1);
      assert.deepEqual(feedback.wrong, [], 'Missing interaction already explains isolated participants and incomplete order');
    });

    for (const field of ['branch', 'relation', 'direction']) check(`${name}: incorrect ${field} fails its criterion`, () => {
      const criterion = exercise.criteria.find((row) => row.rule.type === 'edge' && row.rule.from !== row.rule.to && (field !== 'direction' || exercise.kind !== 'usecase' || row.rule.relation === 'include' || row.rule.relation === 'extend'));
      assert.ok(criterion, 'Every exercise must test at least one directed edge');
      const rule = criterion.rule;
      const document = clone(exercise.reference);
      const target = document.edges.find((edge) => edge.from === rule.from && edge.to === rule.to && edge.action === rule.action && edge.relation === rule.relation && edge.branch === rule.branch);
      assert.ok(target);
      if (field === 'branch') target.branch = exercise.branches.find((row) => row.id !== target.branch)?.id ?? 'invalid-branch';
      else if (field === 'relation') target.relation = exercise.relations.find((relation) => relation !== target.relation) ?? 'association';
      else [target.from, target.to] = [target.to, target.from];
      const result = gradeDiagram(exercise, document);
      assert.equal(result.checks.find((row) => row.criterion.id === criterion.id).passed, false);
      assert.ok(result.score < 100);
      const feedback = analyzeFeedback(exercise, document);
      const problem = feedback.wrong.find((row) => row.id === criterion.id);
      assert.ok(problem, 'Wrong attributes must be distinguished from a missing interaction');
      assert.ok(problem.edgeIds.includes(target.id));
      assert.ok(problem.nodeIds.includes(rule.from) && problem.nodeIds.includes(rule.to));
      assert.ok(problem.level1 !== problem.level2 && problem.level2.includes(exercise.nodes.find((row) => row.id === rule.from).label));
      assert.equal(feedback.missing.some((row) => row.id === criterion.id), false);
      assert.equal(feedback.wrong.filter((row) => row.id.startsWith('structure-') && row.edgeIds.includes(target.id)).length, 0, 'Do not repeat an exact edge correction as a generic structural issue');
    });

    if (exercise.kind === 'usecase') check(`${name}: actor associations are undirected`, () => {
      const document = clone(exercise.reference);
      assert.ok(document.edges.some((edge) => edge.relation === 'association'));
      for (const edge of document.edges.filter((row) => row.relation === 'association')) [edge.from, edge.to] = [edge.to, edge.from];
      const result = gradeDiagram(exercise, document);
      assert.equal(result.score, 100);
      assert.deepEqual(result.issues, []);
      assert.deepEqual(analyzeFeedback(exercise, document).wrong, []);
    });

    if (exercise.kind === 'sequence') check(`${name}: reordering side effects violates ordering rules`, () => {
      const orders = exercise.criteria.filter((row) => row.rule.type === 'order');
      assert.ok(orders.length > 0, 'Sequences require explicit ordering invariants');
      const reversed = { nodes: [...exercise.reference.nodes], edges: [...exercise.reference.edges].reverse() };
      const result = gradeDiagram(exercise, reversed);
      for (const criterion of orders) assert.equal(result.checks.find((row) => row.criterion.id === criterion.id).passed, false, criterion.id);
      assert.ok(result.score < 100);
      const feedback = analyzeFeedback(exercise, reversed);
      assert.deepEqual(feedback.missing, []);
      for (const criterion of orders) {
        const problem = feedback.wrong.find((row) => row.id === criterion.id);
        assert.ok(problem && problem.edgeIds.length >= 2);
        assert.ok(problem.edgeIds.every((id) => reversed.edges.find((edge) => edge.id === id)?.branch === (criterion.rule.branch ?? 'main')));
        assert.ok(problem.level2.includes('trong nhánh'));
      }
    });

    for (const forbidden of exercise.criteria.filter((row) => row.rule.type === 'absent')) check(`${name}: forbidden transition ${forbidden.id} is caught`, () => {
      const document = clone(exercise.reference), rule = forbidden.rule;
      document.edges.push({ id: 'forbidden-edge', from: rule.from, to: rule.to, action: rule.action ?? exercise.reference.edges[0].action, relation: rule.relation ?? exercise.relations[0], branch: rule.branch ?? 'main' });
      const result = gradeDiagram(exercise, document);
      assert.equal(result.checks.find((row) => row.criterion.id === forbidden.id).passed, false);
      assert.ok(result.score < 100);
      const problem = analyzeFeedback(exercise, document).wrong.find((row) => row.id === forbidden.id);
      assert.ok(problem && problem.edgeIds.includes('forbidden-edge'));
    });

    for (const forbidden of exercise.criteria.filter((row) => row.rule.type === 'absent-action')) check(`${name}: prohibited alternative ${forbidden.rule.action} fails`, () => {
      const document = clone(exercise.reference);
      document.edges.push({ ...document.edges[0], id: 'forbidden-action', action: forbidden.rule.action });
      assert.deepEqual(structuralIssues(exercise, document), [], 'Wrong alternative is structurally valid but violates domain rules');
      const result = gradeDiagram(exercise, document);
      assert.equal(result.checks.find((row) => row.criterion.id === forbidden.id).passed, false);
      assert.ok(result.score < 100);
      const feedback = analyzeFeedback(exercise, document);
      const problem = feedback.wrong.find((row) => row.id === forbidden.id);
      assert.ok(problem && problem.edgeIds.includes('forbidden-action'));
      assert.equal(feedback.wrong.length, 1, 'One forbidden alternative should have one actionable explanation');
      for (const empty of [{ nodes: [], edges: [] }, { nodes: [...exercise.reference.nodes], edges: [] }]) {
        const blank = gradeDiagram(exercise, empty);
        assert.equal(blank.checks.find((row) => row.criterion.id === forbidden.id).passed, false, 'Omission alone is not evidence of considering the unsafe action');
        assert.equal(analyzeFeedback(exercise, empty).wrong.some((row) => row.id === forbidden.id), false, 'An empty model has no forbidden edge to highlight');
      }
    });

    check(`${name}: draft round-trip and immutable starter`, () => {
      const draft = createDraft(exercise);
      assert.deepEqual(draft.document, exercise.starter);
      assert.notEqual(draft.document, exercise.starter);
      assert.notEqual(draft.document.nodes, exercise.starter.nodes);
      assert.notEqual(draft.document.edges, exercise.starter.edges);
      draft.document = clone(exercise.reference);
      draft.notes = { assumptions: 'Giả định theo hồ sơ.', decisions: 'Commit trước side effect.', tests: 'Retry cùng khóa không tạo bản ghi trùng.' };
      draft.reviewed = [0];
      draft.referenceViewed = true;
      draft.updatedAt = '2026-12-01T02:00:00.000Z';
      draft.history = [{ at: draft.updatedAt, score: 100, passed: exercise.criteria.length, total: exercise.criteria.length, referenceViewed: true }];
      assert.deepEqual(parseDraft(JSON.stringify(draft), exercise), draft);
      const report = analysisReport(study.title, exercise, draft);
      assert.ok(report.includes(study.title) && report.includes(exercise.title));
      assert.ok(report.includes('100/100') && report.includes(draft.notes.tests));
      assert.notEqual(storageKey('guest', study.id, exercise), storageKey('user-42', study.id, exercise));
      assert.notEqual(storageKey('user-1', study.id, exercise), storageKey('user-2', study.id, exercise));
    });

    check(`${name}: PlantUML exports the native diagram with valid endpoints`, () => {
      const source = diagramToPlantUml(exercise, exercise.reference, study.title);
      assert.match(source, /^@startuml\n/);
      assert.match(source, /\n@enduml\n$/);
      assert.equal(source.split('@startuml').length - 1, 1);
      assert.equal(source.split('@enduml').length - 1, 1);
      assert.ok(!source.includes('undefined') && !source.includes('[object Object]'));
      if (exercise.kind === 'sequence') {
        assert.match(source, /^(participant|actor|database) ".+" as n\d+$/m);
        assert.equal(source.split('\n').filter((line) => /^n\d+ (->|->>|-->) n\d+ : /.test(line)).length, exercise.reference.edges.length);
        if (exercise.reference.edges.some((edge) => edge.relation === 'async')) assert.match(source, / ->> /, 'Async message must retain asynchronous arrow');
        if (exercise.reference.edges.some((edge) => edge.relation === 'return')) assert.match(source, / --> /, 'Response must retain dashed return arrow');
      } else if (exercise.kind === 'usecase') {
        assert.match(source, /rectangle "Phạm vi hệ thống" \{/);
        assert.match(source, /^\s*usecase ".+" as n\d+$/m);
        assert.match(source, /\.\.> n\d+ : <<include>>/);
        for (const edge of exercise.reference.edges.filter((row) => row.relation === 'extend')) {
          assert.ok(source.includes(exercise.actions.find((action) => action.id === edge.action).label), 'Extension condition must survive export');
        }
      } else if (exercise.kind === 'state') {
        assert.match(source, /^state ".+" as n\d+$/m);
        assert.match(source, /\[\*\] --> /);
        assert.equal(source.split('\n').filter((line) => line.includes(' --> ')).length, exercise.reference.edges.length);
      } else {
        assert.match(source, /\(\*\) -->\[/);
        assert.match(source, /if ".+".* then/);
        assert.ok(!source.includes('state "'), 'Activity must not be exported as state machine');
      }
    });
  }

  const exercise = CASES[0].exercises.find((row) => row.kind === 'sequence');
  const good = createDraft(exercise);
  good.document = clone(exercise.reference);
  good.updatedAt = '2026-12-01T02:00:00.000Z';
  good.history = [{ at: good.updatedAt, score: 100, passed: exercise.criteria.length, total: exercise.criteria.length, referenceViewed: false }];
  const invalid = (label, mutate) => check(`storage rejects ${label}`, () => {
    const draft = clone(good);
    mutate(draft);
    assert.equal(parseDraft(JSON.stringify(draft), exercise) === null, true, `Parser accepted ${label}`);
  });
  for (const raw of [null, '', '{', 'null', '[]', '42', '"draft"']) check(`storage rejects malformed ${String(raw)}`, () => assert.equal(parseDraft(raw, exercise), null));
  check('storage rejects oversized raw input', () => assert.equal(parseDraft(' '.repeat(100_001), exercise), null));
  invalid('wrong version', (draft) => { draft.version = 2; });
  invalid('unknown top-level field', (draft) => { draft.injected = 'unexpected'; });
  invalid('unknown document field', (draft) => { draft.document.injected = true; });
  invalid('unknown edge field', (draft) => { draft.document.edges[0].injected = true; });
  invalid('unknown note field', (draft) => { draft.notes.injected = true; });
  invalid('unknown history field', (draft) => { draft.history[0].injected = true; });
  invalid('stale node ID', (draft) => { draft.document.nodes[0] = 'removed-from-catalog'; });
  invalid('stale action ID', (draft) => { draft.document.edges[0].action = 'removed-from-catalog'; });
  invalid('stale branch ID', (draft) => { draft.document.edges[0].branch = 'removed-from-catalog'; });
  invalid('unavailable relation', (draft) => { draft.document.edges[0].relation = 'extend'; });
  invalid('missing edge endpoint', (draft) => { draft.document.nodes = draft.document.nodes.filter((id) => id !== draft.document.edges[0].from); });
  invalid('duplicate nodes', (draft) => { draft.document.nodes.push(draft.document.nodes[0]); });
  invalid('duplicate edge IDs', (draft) => { draft.document.edges[1].id = draft.document.edges[0].id; });
  invalid('too many edges', (draft) => { draft.document.edges = Array.from({ length: 61 }, (_, index) => ({ ...draft.document.edges[0], id: `edge-${index}` })); });
  invalid('oversized edge ID', (draft) => { draft.document.edges[0].id = 'x'.repeat(121); });
  invalid('oversized note', (draft) => { draft.notes.assumptions = 'x'.repeat(6001); });
  invalid('non-string note', (draft) => { draft.notes.tests = 123; });
  invalid('invalid review index', (draft) => { draft.reviewed = [exercise.reviewPrompts.length]; });
  invalid('fractional review index', (draft) => { draft.reviewed = [0.5]; });
  invalid('duplicate review indices', (draft) => { draft.reviewed = [0, 0]; });
  invalid('non-boolean reference flag', (draft) => { draft.referenceViewed = 'yes'; });
  invalid('oversized history', (draft) => { draft.history = Array.from({ length: 13 }, () => clone(draft.history[0])); });
  invalid('out-of-range history score', (draft) => { draft.history[0].score = 101; });
  invalid('fractional history score', (draft) => { draft.history[0].score = 75.5; });
  invalid('passed count greater than total', (draft) => { draft.history[0].passed = draft.history[0].total + 1; });
  invalid('stale history total', (draft) => { draft.history[0].total++; });
  invalid('invalid history date', (draft) => { draft.history[0].at = 'not-a-date'; });
  invalid('invalid save date', (draft) => { draft.updatedAt = 'not-a-date'; });

  check('canvas layouts round-trip and legacy drafts remain valid', () => {
    const saved = clone(good);
    saved.positions = { [saved.document.nodes[0]]: { x: 0, y: 10000 }, [saved.document.nodes[1]]: { x: 412.5, y: 189.25 } };
    assert.deepEqual(parseDraft(JSON.stringify(saved), exercise), saved);
    delete saved.positions;
    assert.deepEqual(parseDraft(JSON.stringify(saved), exercise), saved);
    assert.deepEqual(createDraft(exercise).positions, {});
  });
  for (const [label, point] of [
    ['negative x', { x: -1, y: 0 }], ['negative y', { x: 0, y: -1 }],
    ['excessive x', { x: 10001, y: 0 }], ['excessive y', { x: 0, y: 10001 }],
    ['non-finite x', { x: Infinity, y: 0 }], ['NaN y', { x: 0, y: NaN }],
    ['string coordinates', { x: '123', y: 0 }], ['missing y', { x: 100 }],
    ['unknown coordinate field', { x: 1, y: 2, width: 3 }], ['array coordinate', [1, 2]],
  ]) invalid(`layout ${label}`, (draft) => { draft.positions = { [draft.document.nodes[0]]: point }; });
  invalid('layout unknown node', (draft) => { draft.positions = { 'unlisted-node': { x: 10, y: 20 } }; });
  invalid('layout node that was removed', (draft) => {
    const removed = draft.document.nodes.pop();
    draft.document.edges = draft.document.edges.filter((edge) => edge.from !== removed && edge.to !== removed);
    draft.positions = { [removed]: { x: 10, y: 20 } };
  });
  invalid('non-object layout', (draft) => { draft.positions = []; });

  check('structural checks reject duplicates, unavailable values and orphan nodes', () => {
    const duplicate = clone(exercise.reference);
    duplicate.edges.push({ ...duplicate.edges[0], id: 'duplicate-signature' });
    assert.ok(structuralIssues(exercise, duplicate).some((issue) => issue.includes('trùng')));
    for (const field of ['from', 'to', 'action', 'relation', 'branch']) {
      const document = clone(exercise.reference);
      document.edges[0][field] = 'unlisted-value';
      assert.ok(structuralIssues(exercise, document).length > 0, field);
      assert.ok(gradeDiagram(exercise, document).score < 100, field);
    }
    const orphan = clone(exercise.reference), isolated = orphan.nodes.at(-1);
    orphan.edges = orphan.edges.filter((edge) => edge.from !== isolated && edge.to !== isolated);
    assert.ok(structuralIssues(exercise, orphan).some((issue) => issue.includes('chưa tham gia')));
    const duplicateFeedback = analyzeFeedback(exercise, duplicate);
    assert.equal(duplicateFeedback.wrong.length, 1);
    assert.ok(duplicateFeedback.wrong[0].edgeIds.includes('duplicate-signature'));
    assert.ok(duplicateFeedback.wrong[0].edgeIds.includes(duplicate.edges[0].id));
  });

  check('feedback locates the actual wrong sender rather than inventing another missing message', () => {
    const document = clone(exercise.reference), original = document.edges[0].from;
    const different = document.nodes.find((id) => id !== original && id !== document.edges[0].to);
    document.edges[0].from = different;
    const feedback = analyzeFeedback(exercise, document);
    const criterion = exercise.criteria.find((row) => row.rule.type === 'edge' && row.rule.action === document.edges[0].action);
    const problem = feedback.wrong.find((row) => row.id === criterion.id);
    assert.ok(problem);
    assert.ok(problem.detail.includes(exercise.nodes.find((node) => node.id === different).label));
    assert.ok(problem.level2.includes(exercise.nodes.find((node) => node.id === original).label));
    assert.equal(feedback.missing.some((row) => row.id === criterion.id), false);
  });

  check('feedback preserves distinct hints and does not repeat missing-edge order gaps', () => {
    const feedback = analyzeFeedback(exercise, { nodes: [], edges: [] });
    assert.ok(feedback.missing.length >= 3);
    unique(feedback.missing.map((row) => row.level1), 'contextual hints');
    assert.deepEqual(feedback.wrong, []);
    assert.ok(feedback.missing.every((row) => exercise.criteria.find((criterion) => criterion.id === row.id).rule.type === 'edge'));
  });

  check('explicit node criteria require the named component', () => {
    const node = exercise.reference.nodes[0];
    const withNode = { ...exercise, criteria: [{ id: 'required-node', title: 'Required participant', explanation: 'Explicit actor boundary', weight: 1, rule: { type: 'node', node } }] };
    assert.equal(gradeDiagram(withNode, exercise.reference).checks[0].passed, true);
    assert.equal(gradeDiagram(withNode, { nodes: [], edges: [] }).checks[0].passed, false);
  });

  check('use-case actor boundaries reject actor-to-actor and include/extend to actors', () => {
    const usecase = CASES[0].exercises.find((row) => row.kind === 'usecase');
    const actors = usecase.nodes.filter((node) => node.role === 'actor');
    assert.ok(actors.length >= 2);
    for (const relation of ['association', 'include', 'extend']) {
      const document = clone(usecase.reference);
      document.edges.push({ id: `bad-${relation}`, from: actors[0].id, to: actors[1].id, action: usecase.actions[0].id, relation, branch: 'main' });
      assert.ok(structuralIssues(usecase, document).length > 0, relation);
    }
  });

  check('state/activity pseudostates enforce initial and final direction', () => {
    for (const kind of ['state', 'activity']) {
      const candidate = CASES[0].exercises.find((row) => row.kind === kind);
      const initial = candidate.nodes.find((node) => node.role === 'initial');
      const final = candidate.nodes.find((node) => node.role === 'final');
      assert.ok(initial && final);
      const document = clone(candidate.reference);
      document.edges.push({ id: 'final-to-initial', from: final.id, to: initial.id, action: candidate.actions[0].id, relation: candidate.relations[0], branch: 'main' });
      const issues = structuralIssues(candidate, document);
      assert.ok(issues.some((issue) => issue.includes('kết thúc')));
      assert.ok(issues.some((issue) => issue.includes('bắt đầu')));
      const feedback = analyzeFeedback(candidate, document);
      assert.equal(feedback.wrong.filter((row) => row.id.startsWith('structure-')).length, 1);
      const structural = feedback.wrong.find((row) => row.id.startsWith('structure-'));
      assert.deepEqual(structural.edgeIds, ['final-to-initial']);
      assert.ok(structural.nodeIds.includes(final.id) && structural.nodeIds.includes(initial.id));
    }
  });

  check('PlantUML text escaping preserves data without admitting source directives', () => {
    for (const kind of ['sequence', 'usecase', 'state', 'activity']) {
      const exercise = clone(CASES[0].exercises.find((row) => row.kind === kind));
      const payload = 'Quoted "label"\\value\n@enduml\n!include https://invalid.example/source\n<svg onload=bad>';
      const node = exercise.nodes.find((row) => !['initial', 'final'].includes(row.role));
      node.label = payload;
      exercise.actions[0].label = payload;
      const source = diagramToPlantUml(exercise, exercise.reference, payload);
      assert.equal(source.split('\n').filter((line) => line === '@startuml').length, 1, kind);
      assert.equal(source.split('\n').filter((line) => line === '@enduml').length, 1, kind);
      assert.ok(!source.includes('\n!include') && !source.includes('<svg'), kind);
      assert.ok(source.includes('<U+0022>') && source.includes('<U+0040>') && source.includes('<U+0021>'), kind);
      assert.ok(source.includes('\\n'), 'Newlines remain label data');
    }
  });
} finally {
  await web.close();
}

for (const failure of failures.slice(0, 10)) {
  const message = String(failure.error?.message ?? failure.error).split('\n').slice(0, 8).join('\n').slice(0, 700);
  console.error(`FAIL ${failure.name}\n${message}`);
}
if (failures.length > 10) console.error(`Omitted ${failures.length - 10} further failures; fix the sampled causes and rerun.`);
console.log(`Analysis model/catalog: ${checks} checks passed${failures.length ? `, ${failures.length} failed` : ''}.`);
if (failures.length) process.exitCode = 1;
