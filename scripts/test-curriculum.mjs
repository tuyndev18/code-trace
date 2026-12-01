// Semantic tests for the independently authored Algorithms and Foundations labs.
// No HTTP server, real browser, user database or external website is used.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const web = await createServer({ appType: 'custom', logLevel: 'error', server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true, include: [] } });
// Stage fits text in a layout effect in the browser. SSR verifies its markup,
// without layout; keep every other React warning and error visible.
const originalError = console.error;
console.error = (...args) => {
  if (typeof args[0] === 'string' && args[0].startsWith('Warning: useLayoutEffect does nothing on the server')) return;
  originalError(...args);
};
const failures = [];
let checks = 0, builds = 0, rendered = 0;
function check(name, run) {
  try { run(); checks++; }
  catch (error) { failures.push({ name, message: error?.message ?? String(error) }); }
}
const unique = (values, name) => assert.equal(new Set(values).size, values.length, `${name}: duplicate values`);
const htmlText = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#x27;');
function finite(value, path = 'frame') {
  if (typeof value === 'number') assert.ok(Number.isFinite(value), `${path}: nonfinite number`);
  else if (Array.isArray(value)) value.forEach((child, i) => finite(child, `${path}[${i}]`));
  else if (value && typeof value === 'object') for (const [key, child] of Object.entries(value)) finite(child, `${path}.${key}`);
}
const memory = new Map();
const oldGlobals = new Map(['window', 'document', 'localStorage'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
const mockWindow = new EventTarget();
Object.assign(mockWindow, { matchMedia: () => ({ matches: false }), location: { pathname: '/', search: '', hash: '', origin: 'http://localhost' }, setTimeout, clearTimeout, setInterval, clearInterval });
Object.defineProperties(globalThis, {
  window: { configurable: true, writable: true, value: mockWindow },
  document: { configurable: true, writable: true, value: { documentElement: { dataset: {} } } },
  localStorage: { configurable: true, writable: true, value: { getItem: key => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, String(value)), removeItem: key => memory.delete(key), clear: () => memory.clear() } },
});

try {
  const { LAB_LESSONS, LAB_GROUPS, labById, labHref } = await web.ssrLoadModule('/src/curriculum/index.ts');
  const { defaultsFor, numbers, integer, textInput } = await web.ssrLoadModule('/src/curriculum/types.ts');
  const { LabScene } = await web.ssrLoadModule('/src/curriculum/LabScene.tsx');
  const { LabPreview } = await web.ssrLoadModule('/src/curriculum/LabPreview.tsx');
  const { parse } = await web.ssrLoadModule('/src/router.ts');
  const { metaFor, seoPages } = await web.ssrLoadModule('/src/seo.ts');
  const { CurriculumPage } = await web.ssrLoadModule('/src/pages/Curriculum.tsx');
  const { CodePanel } = await web.ssrLoadModule('/src/engine/CodePanel.tsx');
  const { LessonControls } = await web.ssrLoadModule('/src/engine/LessonPage.tsx');
  const { SiteHeader } = await web.ssrLoadModule('/src/engine/SiteChrome.tsx');
  const { labKey, readLabRecords, saveLabRecord } = await web.ssrLoadModule('/src/curriculum/storage.ts');
  const byId = (id, track = 'algorithms') => {
    const lesson = labById(track, id);
    assert.ok(lesson, `Missing ${track}/${id}`);
    return lesson;
  };
  function run(lesson, patch = {}, render = false) {
    const input = { ...defaultsFor(lesson), ...patch }, before = structuredClone(input);
    Object.freeze(input);
    const frames = lesson.build(input);
    builds++;
    assert.deepEqual(input, before, `${lesson.id}: build mutated inputs`);
    assert.ok(Array.isArray(frames) && frames.length > 0 && frames.length <= 10000, `${lesson.id}: trace must be nonempty and bounded`);
    assert.deepEqual(lesson.build(input), frames, `${lesson.id}: trace must be deterministic`);
    const lineCount = lesson.code.split('\n').length;
    for (const [index, frame] of frames.entries()) {
      const name = `${lesson.id} frame ${index + 1}`;
      assert.ok(frame.title?.trim() && frame.explanation?.trim(), `${name}: missing explanation`);
      assert.ok(Number.isInteger(frame.line) && frame.line >= 1 && frame.line <= lineCount, `${name}: invalid code line ${frame.line}/${lineCount}`);
      finite(frame, name);
      structuredClone(frame);
      if (frame.nodes) unique(frame.nodes.map(node => node.id), `${name} nodes`);
      for (const edge of frame.edges ?? []) assert.ok(frame.nodes?.some(node => node.id === edge.from) && frame.nodes?.some(node => node.id === edge.to), `${name}: edge endpoint missing`);
      for (const [row, column] of frame.cells ?? []) assert.ok(frame.matrix?.[row] && column >= 0 && column < frame.matrix[row].length, `${name}: highlighted matrix cell outside matrix`);
      if (render) {
        for (const compact of [false, true]) {
          const markup = renderToStaticMarkup(createElement(LabScene, { lesson, frame, compact }));
          assert.ok(markup.includes('role="img"'), `${name}: accessible scene missing`);
          assert.ok(!/\b(?:x|y|x1|x2|y1|y2|cx|cy|width|height|d|viewBox|transform|points)="[^"]*(?:NaN|Infinity)/.test(markup), `${name}: invalid SVG geometry`);
          assert.ok(!markup.includes('[object Object]'), `${name}: unreadable label`);
          rendered++;
        }
      }
    }
    // A mutation of an earlier snapshot must never alter a later one.
    if (frames.length > 1) {
      const later = structuredClone(frames.slice(1));
      const first = frames[0];
      if (first.values?.length) first.values[0] = '__snapshot_probe__';
      if (first.rows?.[0]?.values.length) first.rows[0].values[0] = '__snapshot_probe__';
      if (first.matrix?.[0]?.length) first.matrix[0][0] = '__snapshot_probe__';
      if (first.nodes?.length) first.nodes[0].label = '__snapshot_probe__';
      if (first.stats) first.stats.__probe = 1;
      assert.deepEqual(frames.slice(1), later, `${lesson.id}: snapshots share mutable state`);
    }
    return frames.at(-1);
  }
  const result = (id, patch, track) => run(byId(id, track), patch).result;
  function rejects(lesson, patch) {
    assert.throws(() => lesson.build({ ...defaultsFor(lesson), ...patch }), error => {
      assert.ok(error instanceof Error && error.message.trim(), 'Validation must explain the invalid input');
      assert.ok(!(error instanceof TypeError) && !(error instanceof RangeError), 'Validation must not crash in parser/runtime');
      return true;
    });
  }

  check('catalog contains 60 algorithms, 7 foundations and 12 populated groups', () => {
    assert.equal(LAB_LESSONS.length, 67);
    assert.equal(LAB_LESSONS.filter(lesson => lesson.track === 'algorithms').length, 60);
    assert.equal(LAB_LESSONS.filter(lesson => lesson.track === 'foundations').length, 7);
    assert.equal(LAB_GROUPS.length, 12);
    unique(LAB_LESSONS.map(lesson => `${lesson.track}/${lesson.id}`), 'lesson keys');
    unique(LAB_GROUPS.map(group => `${group.track}/${group.id}`), 'group keys');
    for (const group of LAB_GROUPS) assert.ok(LAB_LESSONS.some(lesson => lesson.track === group.track && lesson.group === group.id), `Empty group ${group.id}`);
  });

  for (const lesson of LAB_LESSONS) {
    const key = `${lesson.track}/${lesson.id}`;
    check(`${key}: complete authored content and challenge`, () => {
      assert.equal(labById(lesson.track, lesson.id), lesson);
      assert.match(lesson.id, /^[a-z0-9-]+$/);
      assert.ok(LAB_GROUPS.some(group => group.track === lesson.track && group.id === lesson.group));
      assert.ok(lesson.title.trim() && lesson.subtitle.trim() && lesson.summary.length > 30);
      assert.ok(lesson.code.trim() && lesson.tags.length && lesson.minutes > 0);
      assert.ok(lesson.explain.length >= 3 && lesson.explain.every(section => section.title.trim() && section.body.length > 35));
      unique(lesson.inputs.map(input => input.key), `${key} input keys`);
      assert.ok(lesson.presets.length >= 2);
      assert.ok(lesson.challenge.question.trim() && lesson.challenge.explanation.length > 20);
      assert.ok(lesson.challenge.options.length >= 3);
      assert.ok(Number.isInteger(lesson.challenge.answer) && lesson.challenge.answer >= 0 && lesson.challenge.answer < lesson.challenge.options.length);
    });
    check(`${key}: default trace, immutable frames and native rendering`, () => run(lesson, {}, true));
    for (const preset of lesson.presets) check(`${key}: preset ${preset.label}`, () => run(lesson, preset.values, true));
    for (const input of lesson.inputs) {
      if (input.type === 'number') for (const bad of ['', 'NaN', 'Infinity', '0.5', String((input.max ?? 999) + 1000)]) check(`${key}: reject ${input.key}=${JSON.stringify(bad)}`, () => rejects(lesson, { [input.key]: bad }));
      else if (input.type === 'select') {
        check(`${key}: reject unknown ${input.key}`, () => rejects(lesson, { [input.key]: '__unknown__' }));
        for (const option of input.options ?? []) check(`${key}: option ${input.key}=${option.value}`, () => run(lesson, { [input.key]: option.value }));
      } else {
        check(`${key}: empty ${input.key} is handled`, () => {
          try { lesson.build({ ...defaultsFor(lesson), [input.key]: '' }); }
          catch (error) {
            assert.ok(error instanceof Error && !(error instanceof TypeError) && !(error instanceof RangeError) && error.message.trim());
            return;
          }
          run(lesson, { [input.key]: '' });
        });
        check(`${key}: reject oversized ${input.key}`, () => rejects(lesson, { [input.key]: Array(2048).fill('1').join(',') }));
      }
    }
    check(`${key}: canonical route, short route and SEO`, () => {
      const path = labHref(lesson.track, lesson), parsed = parse(path);
      assert.deepEqual(parsed.route, { name: 'curriculum', track: lesson.track, group: lesson.group, lessonId: lesson.id });
      assert.equal(parsed.canonical, undefined);
      assert.deepEqual(parse(`${path}/`).route, parsed.route);
      const short = parse(`/${lesson.track}/${lesson.id}`);
      assert.deepEqual(short.route, parsed.route); assert.equal(short.canonical, path);
      const meta = metaFor(parsed.route);
      assert.equal(meta.path, path); assert.equal(meta.type, 'article'); assert.ok(meta.title.includes(lesson.title));
      assert.equal(parse(`/${lesson.track}/wrong-group/${lesson.id}`).route.name, 'notfound');
      assert.equal(parse(`${path}/extra`).route.name, 'notfound');
    });
  }

  check('numeric and text helpers reject malformed, noninteger and oversized data', () => {
    assert.deepEqual(numbers('1, -2; 0 3'), [1, -2, 0, 3]);
    for (const raw of ['', 'NaN', 'Infinity', '1.5', '1000', '1,word', Array(17).fill('1').join(',')]) assert.throws(() => numbers(raw));
    for (const raw of ['', 'NaN', '-1', '11', '1.5']) assert.throws(() => integer(raw, 0, 10));
    assert.equal(integer('0', 0, 10), 0); assert.equal(integer('10', 0, 10), 10);
    assert.throws(() => textInput('')); assert.throws(() => textInput('a'.repeat(25)));
  });

  // Use built-in numeric sorting as an independent oracle, including negatives,
  // duplicates, one item, descending and already sorted input.
  const fixtures = [[5], [2, 2, 2], [9, 7, 3, 1], [1, 2, 3, 4], [0, -3, 4, -3, 1]];
  let seed = 5381;
  for (let test = 0; test < 16; test++) {
    const values = [];
    for (let i = 0; i < 1 + test % 9; i++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; values.push(seed % 21 - 10); }
    fixtures.push(values);
  }
  for (const lesson of LAB_LESSONS.filter(lesson => lesson.group === 'sorting')) check(`${lesson.id}: preserves multiset and sorts independent fixtures`, () => {
    for (const fixture of fixtures) {
      const input = ['counting-sort', 'radix-sort'].includes(lesson.id) ? fixture.map(Math.abs) : fixture;
      assert.deepEqual(run(lesson, { values: input.join(',') }).result, [...input].sort((a, b) => a - b));
    }
  });
  check('linear and binary search return actual valid positions or -1', () => {
    for (const fixture of fixtures) for (const target of [-11, fixture[0], fixture.at(-1), 11]) {
      const patch = { values: fixture.join(','), target: String(target) };
      assert.equal(result('linear-search', patch), fixture.indexOf(target));
      const sorted = [...fixture].sort((a, b) => a - b), found = result('binary-search', patch);
      if (sorted.includes(target)) assert.equal(sorted[found], target); else assert.equal(found, -1);
    }
  });
  check('two pointers uses distinct positions and finds a pair exactly when one exists', () => {
    for (const values of fixtures) for (const target of [-5, 0, 5, 18]) {
      const pairs = values.flatMap((a, i) => values.slice(i + 1).filter(b => a + b === target));
      const found = result('two-pointers', { values: values.join(','), target: String(target) });
      if (!pairs.length) assert.deepEqual(found, []);
      else { const sorted = [...values].sort((a, b) => a - b); assert.equal(found.length, 2); assert.ok(found[0] < found[1]); assert.equal(sorted[found[0]] + sorted[found[1]], target); }
    }
  });
  check('sliding windows and prefix queries match direct slice sums, including negative-only data', () => {
    for (const values of [[-8, -3, -6, -2], [0], [3, -2, 7, 1]]) {
      for (let k = 1; k <= values.length; k++) {
        const sums = values.slice(0, values.length - k + 1).map((_, i) => values.slice(i, i + k).reduce((a, b) => a + b, 0));
        assert.equal(result('sliding-window', { values: values.join(','), k: String(k) }), Math.max(...sums));
      }
      for (let left = 0; left < values.length; left++) for (let right = left; right < values.length; right++) assert.equal(result('prefix-sums', { values: values.join(','), left: String(left), right: String(right) }), values.slice(left, right + 1).reduce((a, b) => a + b, 0));
    }
  });
  check('BST and balanced trees preserve unique keys; AVL remains logarithmically short', () => {
    for (const id of ['tree-basics', 'binary-search-tree', 'avl-tree', 'red-black-tree']) for (const values of fixtures) {
      const frame = run(byId(id), { values: values.join(',') });
      assert.deepEqual(frame.result, [...new Set(values)].sort((a, b) => a - b));
      if (id === 'avl-tree') assert.ok(frame.stats['Chiều cao'] <= Math.ceil(1.45 * Math.log2(new Set(values).size + 2)), 'AVL height must remain bounded');
    }
  });
  check('stack and queue differ in removal order and handle exhaustion safely', () => {
    assert.deepEqual(result('stack', { values: '1,2,3', removals: '1' }), [1, 2]);
    assert.deepEqual(result('queue', { values: '1,2,3', removals: '1' }), [2, 3]);
    for (const id of ['stack', 'queue']) assert.deepEqual(result(id, { values: '1', removals: '5' }), []);
  });
  check('prefix-tree lookup requires a complete word', () => {
    assert.equal(result('trie', { words: 'car,cart,cat', query: 'ca' }), 0);
    assert.equal(result('trie', { words: 'car,cart,cat', query: 'car' }), 1);
    assert.equal(result('trie', { words: 'dog,dot', query: 'cat' }), 0);
  });
  check('heaps retain the right multiset and parent priority after removals', () => {
    for (const values of fixtures) for (const mode of ['min', 'max']) for (const removals of [0, 1, values.length + 1]) {
      const heap = result('heaps', { values: values.join(','), mode, removals: String(removals) });
      const sorted = [...values].sort((a, b) => mode === 'min' ? a - b : b - a);
      assert.deepEqual([...heap].sort((a, b) => a - b), sorted.slice(removals).sort((a, b) => a - b));
      for (let i = 1; i < heap.length; i++) assert.ok(mode === 'min' ? heap[Math.floor((i - 1) / 2)] <= heap[i] : heap[Math.floor((i - 1) / 2)] >= heap[i]);
    }
  });
  check('traversal, connected components and disjoint sets respect reachability', () => {
    const patch = { n: '6', edges: '0-1,1-2,2-0,3-4', start: '0' };
    for (const id of ['depth-first-search', 'breadth-first-search']) {
      const visited = result(id, patch); unique(visited, id);
      assert.deepEqual([...visited].sort(), [0, 1, 2]);
      assert.deepEqual([...result(id, { ...patch, start: '4' })].sort(), [3, 4]);
    }
    for (const id of ['connected-components', 'union-find']) {
      const labels = result(id, patch);
      assert.equal(labels[0], labels[1]); assert.equal(labels[1], labels[2]); assert.equal(labels[3], labels[4]);
      assert.notEqual(labels[0], labels[3]); assert.notEqual(labels[0], labels[5]); assert.notEqual(labels[3], labels[5]);
    }
    assert.equal(result('a-star', { size: '3', walls: '', start: '0:0', goal: '2:2' }), 4);
    assert.equal(result('a-star', { size: '3', walls: '1:0,1:1,1:2', start: '0:0', goal: '2:2' }), -1);
    assert.equal(result('a-star', { size: '3', walls: '', start: '1:1', goal: '1:1' }), 0);
  });
  check('string matching agrees with direct substring search and suffix hits', () => {
    for (const [text, pattern] of [['ababcabcabababd', 'ababd'], ['aaaaab', 'aaab'], ['abcabc', 'abd'], ['abc', 'abc'], ['ab', 'abcd'], ['ababa', 'aba']]) {
      for (const id of ['kmp', 'rabin-karp']) assert.equal(result(id, { text, pattern }), text.indexOf(pattern));
      if (text.length <= 14) {
        const hits = Array.from({ length: text.length }, (_, i) => i).filter(i => text.startsWith(pattern, i));
        assert.deepEqual([...result('suffix-array', { text, pattern })].sort((a, b) => a - b), hits);
      }
    }
  });
  check('Unicode search indices and DP lengths use Array.from elements consistently', () => {
    for (const [text, pattern] of [['🙂a🙂', 'a'], ['🙂a🙂', '🙂'], ['a🙂b🙂', '🙂b'], ['é🙂é🙂', 'é🙂'], ['🙂🙂a', '🙂a'], ['🙂a', 'b']]) {
      const characters = Array.from(text), width = Array.from(pattern).length;
      const hits = characters.flatMap((_, i) => characters.slice(i, i + width).join('') === pattern ? [i] : []);
      for (const id of ['kmp', 'rabin-karp']) assert.equal(result(id, { text, pattern }), hits[0] ?? -1);
      assert.deepEqual([...result('suffix-array', { text, pattern })].sort((a, b) => a - b), hits);
    }
    assert.equal(result('longest-common-subsequence', { a: '', b: 'abc' }), 0);
    assert.equal(result('edit-distance', { a: '', b: '🙂a' }), 2);
    assert.equal(result('edit-distance', { a: '🙂', b: '🙂🙂' }), 1);
  });
  check('N-Queens output satisfies all pairwise constraints and recognizes impossible boards', () => {
    for (let n = 1; n <= 6; n++) {
      const positions = result('n-queens', { n: String(n) });
      if (n === 2 || n === 3) assert.deepEqual(positions, []);
      else { assert.equal(positions.length, n); for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) { assert.notEqual(positions[i], positions[j]); assert.notEqual(Math.abs(positions[i] - positions[j]), j - i); } }
    }
  });
  check('permutations contain no duplicates and retain the original multiset', () => {
    const permutations = result('permutations', { values: '1,1,2' });
    assert.equal(permutations.length, 3); unique(permutations, 'permutations');
    for (const permutation of permutations) assert.deepEqual(permutation.split(',').map(Number).sort(), [1, 1, 2]);
  });
  check('Sudoku fills every unit and preserves the authored givens', () => {
    const board = '1..4.4....4.4..1', solved = result('sudoku-solver', { board });
    assert.equal(solved.length, 16);
    const unit = values => assert.deepEqual([...values].sort(), [1, 2, 3, 4]);
    for (let r = 0; r < 4; r++) unit(solved.slice(r * 4, r * 4 + 4));
    for (let c = 0; c < 4; c++) unit([0, 1, 2, 3].map(r => solved[r * 4 + c]));
    for (const r of [0, 2]) for (const c of [0, 2]) unit([solved[r * 4 + c], solved[r * 4 + c + 1], solved[(r + 1) * 4 + c], solved[(r + 1) * 4 + c + 1]]);
    [...board].forEach((value, i) => { if (value !== '.') assert.equal(solved[i], Number(value)); });
    rejects(byId('sudoku-solver'), { board: '11..............' });
  });
  check('memoization, unbounded coin change, LCS, edit distance and 0/1 knapsack regressions', () => {
    for (const [n, expected] of [[0, 0], [1, 1], [7, 13], [10, 55]]) assert.equal(result('fibonacci', { n: String(n) }), expected);
    assert.equal(result('coin-change', { coins: '1,3,4', amount: '6' }), 2);
    assert.equal(result('coin-change', { coins: '2', amount: '3' }), -1);
    assert.equal(result('coin-change', { coins: '2', amount: '0' }), 0);
    assert.equal(result('longest-common-subsequence', { a: 'abcde', b: 'ace' }), 3);
    assert.equal(result('edit-distance', { a: 'kitten', b: 'sitting' }), 3);
    assert.equal(result('edit-distance', { a: 'same', b: 'same' }), 0);
    assert.equal(result('knapsack', { weights: '2', values: '5', capacity: '6' }), 5, '0/1 must not reuse the same item');
    assert.equal(result('knapsack', { weights: '2,3,4', values: '3,4,5', capacity: '5' }), 7);
    assert.equal(result('fractional-knapsack', { weights: '10,20,30', values: '60,100,120', capacity: '50' }), 240);
  });
  check('greedy scheduling, Huffman and reachability properties', () => {
    assert.equal(result('interval-scheduling', { intervals: '0-10,1-2,2-3,3-4' }).length, 3);
    assert.equal(result('interval-scheduling', { intervals: '0-2,2-4,4-6' }).length, 3);
    assert.equal(result('huffman-coding', { frequencies: '5,9,12,13,16,45' }), 224);
    assert.equal(result('huffman-coding', { frequencies: '10' }), 10, 'single-symbol convention uses one bit');
    for (const [values, expected] of [['2,0,1', 'true'], ['1,0,1', 'false'], ['0', 'true']]) assert.equal(result('jump-game', { values }), expected);
  });
  check('directed shortest paths, unreachable vertices and reachable negative-cycle checks', () => {
    const patch = { n: '4', edges: 'A-B:4,A-C:1,C-B:2', start: 'A' };
    for (const id of ['dijkstra', 'bellman-ford']) assert.deepEqual(result(id, patch), [0, 3, 1, '∞']);
    assert.deepEqual(result('bellman-ford', { n: '3', edges: 'A-B:2,B-C:-3', start: 'A' }), [0, 2, -1]);
    assert.equal(result('bellman-ford', { n: '3', edges: 'A-B:1,B-C:-2,C-B:-2', start: 'A' }), 'Chu trình âm');
    assert.deepEqual(result('bellman-ford', { n: '4', edges: 'A-B:1,C-D:-2,D-C:-2', start: 'A' }), [0, 1, '∞', '∞']);
    rejects(byId('dijkstra'), { n: '2', edges: 'A-B:-1', start: 'A' });
  });
  check('Kruskal finds a minimum spanning tree/forest; topo respects every directed dependency', () => {
    assert.equal(result('minimum-spanning-tree', { n: '4', edges: 'A-B:1,B-C:2,C-D:3,A-D:20,A-C:9' }), 6);
    assert.equal(result('minimum-spanning-tree', { n: '4', edges: 'A-B:2,C-D:3' }), 5);
    const order = result('topological-sort', { n: '4', edges: 'A-B,A-C,B-D,C-D' });
    assert.equal(order.length, 4); unique(order, 'topological order');
    for (const [a, b] of [['A', 'B'], ['A', 'C'], ['B', 'D'], ['C', 'D']]) assert.ok(order.indexOf(a) < order.indexOf(b));
    assert.equal(result('topological-sort', { n: '3', edges: 'A-B,B-C,C-A' }), 'Có chu trình');
  });
  check('8-bit operations retain width, popcount and power-of-two edge cases', () => {
    assert.equal(result('bitwise-basics', { a: '200', operation: 'left', shift: '1' }), 144);
    assert.equal(result('bitwise-basics', { a: '0', operation: 'not' }), 255);
    assert.equal(result('bitwise-basics', { a: '255', b: '255', operation: 'xor' }), 0);
    for (const n of [0, 1, 2, 3, 44, 127, 128, 255]) {
      assert.equal(result('bit-tricks', { n: String(n), operation: 'count' }), n.toString(2).replaceAll('0', '').length);
      assert.equal(result('bit-tricks', { n: String(n), operation: 'power' }), String([1, 2, 4, 8, 16, 32, 64, 128].includes(n)));
    }
  });
  check('classic problems preserve distinct indices, LRU recency and unique value triples', () => {
    assert.deepEqual(result('two-sum', { values: '3,3', target: '6' }), [0, 1]);
    assert.deepEqual(result('two-sum', { values: '3', target: '6' }), []);
    assert.deepEqual(result('lru-cache', { capacity: '2', operations: 'A=1,B=2,?A,C=3,?B' }), ['C', 'A']);
    assert.deepEqual(result('lru-cache', { capacity: '2', operations: 'A=1,B=2,A=9,C=3' }), ['C', 'A']);
    assert.equal(result('trapping-rain-water', { heights: '4,0,0,4' }), 8);
    assert.equal(result('trapping-rain-water', { heights: '0,1,2,3,4' }), 0);
    for (const values of [[-1, 0, 1, 2, -1, -4], [0, 0, 0, 0], [1, 2, 3], [-2, -1, 0, 1, 2]]) {
      const expected = new Set();
      for (let i = 0; i < values.length; i++) for (let j = i + 1; j < values.length; j++) for (let k = j + 1; k < values.length; k++) if (values[i] + values[j] + values[k] === 0) expected.add([values[i], values[j], values[k]].sort((a, b) => a - b).join(','));
      const triples = result('three-sum', { values: values.join(',') });
      unique(triples, '3Sum results'); assert.deepEqual([...triples].sort(), [...expected].sort());
    }
  });
  check('Foundations: exact trace result, reference identity, bounds, prefix invariant and recursion counts', () => {
    assert.equal(result('execution-trace', { n: '3', threshold: '3', bonus: '10' }, 'foundations'), 'total = 6; iterations = 3');
    assert.equal(result('execution-trace', { n: '0', threshold: '1', bonus: '3' }, 'foundations'), 'total = 3; iterations = 0');
    assert.equal(result('variables-mutation', { initial: '2', delta: '3', replace: 'no' }, 'foundations'), 'current = 6; alias = 6; copy = 2');
    assert.equal(result('variables-mutation', { initial: '2', delta: '3', replace: 'yes' }, 'foundations'), 'current = 21; alias = 5; copy = 2');
    const outside = run(byId('arrays-indexing', 'foundations'), { values: '2,3', index: '2' });
    assert.equal(outside.result, 'selected = undefined; sum = 5'); assert.equal(outside.stats['Lần đọc phần tử'], 2);
    assert.deepEqual(result('loops-invariants', { values: '4,-6,0,5' }, 'foundations'), [4, -2, -2, 3]);
    assert.deepEqual(result('loops-invariants', { values: '' }, 'foundations'), []);
    const factorial = run(byId('recursion-call-stack', 'foundations'), { n: '6' });
    assert.equal(factorial.result, 720); assert.equal(factorial.stats['Lời gọi đã tạo'], 6); assert.equal(factorial.stats['Phép nhân'], 5);
    assert.equal(result('recursion-call-stack', { n: '0' }, 'foundations'), 1);
    for (const shape of ['constant', 'linear', 'quadratic', 'logarithmic']) assert.equal(result('big-o', { n: '5', shape }, 'foundations'), { constant: 1, linear: 5, quadratic: 25, logarithmic: 2 }[shape]);
    assert.equal(result('state-machines', { initial: 'locked', events: 'push,coin' }, 'foundations'), 'BÁO ĐỘNG');
    assert.equal(result('state-machines', { initial: 'locked', events: 'push,reset,coin' }, 'foundations'), 'ĐÃ MỞ');
  });

  check('catalogs paginate real lesson links to eight desktop or four mobile options', () => {
    const originalMatchMedia = mockWindow.matchMedia;
    try {
      for (const mobile of [false, true]) {
        mockWindow.matchMedia = () => ({ matches: mobile });
        const limit = mobile ? 4 : 8;
        for (const track of ['foundations', 'algorithms']) {
          const lessons = LAB_LESSONS.filter(row => row.track === track);
          const markup = renderToStaticMarkup(createElement(CurriculumPage, { track }));
          const visibleIds = [...markup.matchAll(/data-lesson-id="([^"]+)"/g)].map(match => match[1]);
          assert.deepEqual(visibleIds, lessons.slice(0, limit).map(lesson => lesson.id));
          assert.ok(visibleIds.length <= limit, 'Catalog renders one bounded page, never the entire long directory');
          for (const lesson of lessons.slice(0, limit)) assert.ok(markup.includes(`href="${labHref(track, lesson)}"`), lesson.id);
          assert.ok(markup.includes(`data-page-size="${limit}"`));
          assert.ok(markup.includes('aria-label="Trang trước"') && markup.includes('aria-label="Trang sau"'));
          assert.ok(markup.includes('type="search"') && !markup.includes('[object Object]'));
          assert.ok(markup.includes('class="page course-page') && markup.includes('j-card sk curriculum-results') && markup.includes('class="j-lesson '), 'Catalog uses native controls and compact lesson options');
          assert.ok(!markup.includes('class="course-grid"'), 'Catalog avoids large cards');
          assert.equal((markup.match(/class="curriculum-preview"/g) ?? []).length, visibleIds.length, 'Every visible option has one compact illustration');
          assert.ok(markup.includes('viewBox="0 0 120 72"') && !markup.includes('viewBox="0 0 960 540"'), 'Mini illustrations use their own small canvas, never a shrunken full lesson');
          assert.ok(markup.includes('aria-label="Nhóm bài học"') && markup.includes('aria-label="Nhóm chủ đề"'), 'Desktop group navigation and mobile selection are both available');
          assert.ok(markup.includes('<summary>Bộ lọc</summary>'), 'Secondary filters start collapsed');
          assert.ok(!/class="[^"]*\blab-(?:app|rail)\b/.test(markup), 'Catalog must not introduce a separate app or rail style');
        }
        for (const group of LAB_GROUPS) {
          const path = labHref(group.track, undefined, group.id), route = parse(path).route;
          assert.deepEqual(route, { name: 'curriculum', track: group.track, group: group.id });
          assert.equal(metaFor(route).path, path);
          const markup = renderToStaticMarkup(createElement(CurriculumPage, { track: group.track, group: group.id }));
          const expected = LAB_LESSONS.filter(lesson => lesson.track === group.track && lesson.group === group.id).slice(0, limit);
          assert.deepEqual([...markup.matchAll(/data-lesson-id="([^"]+)"/g)].map(match => match[1]), expected.map(lesson => lesson.id));
          assert.ok(markup.includes(`<h2 class="note-title">${htmlText(group.title)}</h2>`));
        }
      }
    } finally { mockWindow.matchMedia = originalMatchMedia; }
  });
  check('all 67 lessons have meaningful native illustrations with finite geometry', () => {
    const source = readFileSync(new URL('../src/curriculum/LabPreview.tsx', import.meta.url), 'utf8');
    assert.match(source, /from\s*['"]\.\.\/viz\/primitives['"]/);
    assert.ok(source.includes('lesson.build(defaultsFor(lesson))'), 'Preview data comes from the real algorithm trace');
    for (const lesson of LAB_LESSONS) {
      const markup = renderToStaticMarkup(createElement(LabPreview, { lesson }));
      assert.ok(markup.includes('viewBox="0 0 120 72"'), `${lesson.id}: compact drawing viewport`);
      assert.ok(/class="box tone-/.test(markup), `${lesson.id}: preview must contain actual cells, bars or nodes`);
      assert.ok(/<text\b/.test(markup), `${lesson.id}: preview includes real data labels`);
      assert.ok(!/\b(?:x|y|x1|x2|y1|y2|cx|cy|width|height|d|viewBox|transform|points)="[^"]*(?:NaN|Infinity)/.test(markup), `${lesson.id}: invalid preview geometry`);
      assert.ok(!markup.includes('[object Object]'), `${lesson.id}: readable preview values`);
    }
  });
  check('curriculum uses the existing lesson shell, four parts, native controls and CodePanel', () => {
    const source = readFileSync(new URL('../src/pages/Curriculum.tsx', import.meta.url), 'utf8');
    const scene = readFileSync(new URL('../src/curriculum/LabScene.tsx', import.meta.url), 'utf8');
    assert.ok(!existsSync(new URL('../src/pages/curriculum.css', import.meta.url)), 'No separate curriculum stylesheet');
    assert.ok(!source.includes('curriculum.css') && !/lab-app|lab-rail/.test(source));
    assert.match(source, /import\s*\{\s*CodePanel\s*\}\s*from\s*['"]\.\.\/engine\/CodePanel['"]/);
    assert.match(source, /import\s*\{[^}]*LessonControls[^}]*LessonRail[^}]*\}\s*from\s*['"]\.\.\/engine\/LessonPage['"]/);
    assert.match(source, /<LessonRail\b/); assert.match(source, /<LessonControls\b/); assert.match(source, /<CodePanel\b/);
    for (const className of ['workspace', 'ws-stage', 'stage-wrap', 'ws-side', 'side-tabs', 'side-body']) assert.ok(source.includes(className), `Reuse native ${className}`);
    assert.ok(source.includes('Thử nghiệm') && source.includes('usePlayer('));
    assert.match(scene, /from\s*['"]\.\.\/viz\/primitives['"]/); assert.match(scene, /<Stage\b/);
    for (const lesson of LAB_LESSONS) {
      const markup = renderToStaticMarkup(createElement(CurriculumPage, { track: lesson.track, group: lesson.group, lessonId: lesson.id }));
      for (const className of ['ls', 'rail', 'lmain', 'ltop', 'lbody', 'overview', 'part-nav', 'lp']) assert.ok(new RegExp(`class="[^"\\n]*\\b${className}\\b`).test(markup), `${lesson.id}: existing ${className} missing`);
      for (const label of ['Tổng quan', 'Mô phỏng', 'Bài giảng', 'Tổng kết']) assert.ok(markup.includes(label), `${lesson.id}: part ${label} missing`);
      assert.ok(!/class="[^"]*\blab-(?:app|rail)\b/.test(markup));
      const frames = lesson.build(defaultsFor(lesson));
      for (const index of new Set([0, Math.floor(frames.length / 2), frames.length - 1])) {
        const code = renderToStaticMarkup(createElement(CodePanel, { files: [{ name: 'algorithm', lang: 'ts', source: lesson.code }], active: { file: 'algorithm', lines: [frames[index].line] } }));
        assert.ok(code.includes('class="code-panel"') && code.includes(`data-line="${frames[index].line}" class="code-line is-hl"`), `${lesson.id}: native CodePanel must highlight the current line`);
      }
    }
    const noop = () => {};
    const player = { index: 0, count: 2, playing: false, speed: 1, transitionMs: 880, setIndex: noop, next: noop, prev: noop, reset: noop, end: noop, toggle: noop, setSpeed: noop };
    const controls = renderToStaticMarkup(createElement(LessonControls, { player, titles: ['Đầu', 'Cuối'] }));
    assert.ok(controls.includes('class="controls sk"') && controls.includes('class="timeline"'));
    for (const label of ['Về đầu (Home)', 'Tới cuối (End)', 'Tự chạy / Dừng (Space)']) assert.ok(controls.includes(label));
  });
  check('Foundations and Algorithms are independent primary navigation links', () => {
    for (const track of ['foundations', 'algorithms']) {
      const markup = renderToStaticMarkup(createElement(SiteHeader, { route: { name: 'curriculum', track } }));
      const primary = /<nav class="site-nav"[^>]*>([\s\S]*?)<\/nav>/.exec(markup)?.[1];
      assert.ok(primary, 'Existing primary navigation remains present');
      for (const other of ['foundations', 'algorithms']) {
        const links = [...primary.matchAll(new RegExp(`<a href="/${other}" class="nav-link[^>]*>`, 'g'))];
        assert.equal(links.length, 1, `${other} is an independent main navigation link`);
        if (other === track) assert.ok(links[0][0].includes('aria-current="page"'));
      }
    }
  });
  check('unknown groups, wrong tracks and malformed deep routes resolve to 404', () => {
    for (const path of ['/algorithms/unknown', '/foundations/unknown', '/algorithms/abstraction', '/foundations/sorting', '/algorithms/sorting/unknown', '/foundations/execution-model/bubble-sort', '/algorithms/sorting/bubble-sort/extra']) assert.equal(parse(path).route.name, 'notfound', path);
    assert.equal(labById('algorithms', 'execution-trace'), undefined);
    assert.equal(labById('foundations', 'bubble-sort'), undefined);
  });
  check('SEO includes every curriculum canonical page exactly once', () => {
    const pages = seoPages();
    const curriculum = pages.filter(page => /^\/(algorithms|foundations)(\/|$)/.test(page.path));
    assert.equal(curriculum.length, LAB_LESSONS.length + LAB_GROUPS.length + 2);
    unique(curriculum.map(page => page.path), 'curriculum SEO paths');
    for (const page of curriculum) assert.equal(metaFor(parse(page.path).route).path, page.path);
  });
  check('local curriculum records retain separate track IDs and survive malformed/blocked storage', () => {
    memory.clear();
    saveLabRecord(labKey('foundations', 'big-o'), { step: 3, note: 'Ví dụ riêng', bookmark: true });
    saveLabRecord(labKey('algorithms', 'bubble-sort'), { done: true });
    assert.equal(readLabRecords()['foundations/big-o'].note, 'Ví dụ riêng');
    assert.equal(readLabRecords()['algorithms/bubble-sort'].done, true);
    saveLabRecord('foundations/big-o', { step: 4 });
    assert.equal(readLabRecords()['foundations/big-o'].note, 'Ví dụ riêng');
    memory.set('codetrace:curriculum:v1', 'not-json'); assert.deepEqual(readLabRecords(), {});
    memory.set('codetrace:curriculum:v1', '[]'); assert.deepEqual(readLabRecords(), {});
    const storage = globalThis.localStorage;
    globalThis.localStorage = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
    try { assert.deepEqual(readLabRecords(), {}); assert.doesNotThrow(() => saveLabRecord('foundations/big-o', { done: true })); }
    finally { globalThis.localStorage = storage; memory.clear(); }
  });

  for (const failure of failures) console.error(`✗ ${failure.name}\n  ${failure.message}`);
  console.log(JSON.stringify({ lessons: LAB_LESSONS.length, checks, builds, renderedScenes: rendered, failures: failures.length }));
  process.exitCode = failures.length ? 1 : 0;
} finally {
  console.error = originalError;
  await web.close();
  for (const [key, descriptor] of oldGlobals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
}
