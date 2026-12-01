// Exercise combinations of lesson controls, render every frame, and check lesson links.
// Ranges use their default, endpoints and a valid midpoint; they are not exhaustively enumerated.
// Usage: node scripts/check-simulations.mjs [lesson-id ...]
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const vite = await createServer({
  server: { middlewareMode: true, hmr: false, ws: false },
  appType: 'custom', logLevel: 'error',
});
const selected = new Set(process.argv.slice(2));
const issues = new Set();
let combinations = 0, rendered = 0, checked = 0;
// Stage uses useLayoutEffect for browser layout. SSR here checks rendering, not geometry.
const originalError = console.error;
console.error = (...args) => {
  if (typeof args[0] === 'string' && args[0].startsWith('Warning: useLayoutEffect does nothing on the server')) return;
  originalError(...args);
};

function variants(lesson) {
  let values = [{ ...lesson.defaults }];
  for (const def of lesson.inputs ?? []) {
    const step = def.step ?? 1;
    const mid = def.type === 'range'
      ? def.min + Math.floor((def.max - def.min) / (2 * step)) * step : 0;
    const choices = [...new Set(def.type === 'select' ? def.options.map(o => o.value)
      : def.type === 'toggle' ? [false, true]
      : [def.min, mid, def.max, lesson.defaults?.[def.key]].filter(v => v !== undefined))];
    values = values.flatMap(input => choices.map(value => ({ ...input, [def.key]: value })));
  }
  return values;
}

try {
  const { LESSONS } = await vite.ssrLoadModule('/src/lessons/index.ts');
  const ids = new Set(LESSONS.map(l => l.id));
  for (const id of selected) assert(ids.has(id), `Unknown lesson: ${id}`);
  const inspectLinks = (html, context) => {
    for (const match of html.matchAll(/href="(?:#\/lesson\/|\/lessons\/)([\w-]+)/g)) {
      if (!ids.has(match[1])) issues.add(`${context}: broken lesson link ${match[1]}`);
    }
    for (const match of html.matchAll(/href="\/courses\/[\w-]+\/([\w-]+)/g)) {
      if (!ids.has(match[1])) issues.add(`${context}: broken course lesson link ${match[1]}`);
    }
  };
  for (const lesson of LESSONS.filter(l => !l.draft && (!selected.size || selected.has(l.id)))) {
    checked++;
    let context = 'Explain';
    try {
      inspectLinks(renderToStaticMarkup(React.createElement(lesson.Explain)), lesson.id);
      const inputs = [{ ...lesson.defaults }, ...variants(lesson)];
      const seen = new Set();
      for (const input of inputs) {
        const key = JSON.stringify(input);
        if (seen.has(key)) continue;
        seen.add(key);
        context = key;
        const before = structuredClone(input);
        const frames = lesson.build(input);
        combinations++;
        assert.deepEqual(input, before, 'build mutated its inputs');
        assert(Array.isArray(frames) && frames.length > 0, 'no simulation frames');
        if (seen.size === 1) {
          assert.deepEqual(lesson.build(input).map(f => f.state), frames.map(f => f.state),
            'build is not deterministic for the same inputs');
        }
        for (const [index, frame] of frames.entries()) {
          context = `${key}, frame ${index + 1}`;
          assert(frame.title?.trim(), `frame ${index + 1} has no title`);
          // Catches uncloneable state and accidental NaN output in any branch.
          structuredClone(frame.state);
          const view = renderToStaticMarkup(React.createElement(lesson.View, { frame, index, inputs: input }));
          assert(!/(?:>|=\")NaN(?:<|\")/.test(view), `frame ${index + 1} renders NaN`);
          inspectLinks(renderToStaticMarkup(React.createElement(React.Fragment, null, frame.note)), lesson.id);
          rendered++;
        }
      }
      console.log(`✓ ${lesson.id} (${seen.size} combinations)`);
    } catch (error) {
      issues.add(`${lesson.id} [${context}]: ${error.message}`);
    }
  }
  for (const issue of issues) console.error(`✗ ${issue}`);
  console.log(JSON.stringify({ lessons: checked, combinations, frames: rendered, issues: issues.size }));
  process.exitCode = issues.size ? 1 : 0;
} finally {
  console.error = originalError;
  await vite.close();
}
