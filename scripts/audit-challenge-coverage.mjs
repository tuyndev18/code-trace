import { createServer } from 'vite';
import fs from 'node:fs';
const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'error' });
try {
  const { LESSONS } = await vite.ssrLoadModule('/src/lessons/index.ts');
  const { ITEMS } = await vite.ssrLoadModule('/src/practice/index.ts');
  const { PHASES } = await vite.ssrLoadModule('/src/lessons/track.ts');
  const lessons = LESSONS.filter((l) => !l.draft);
  const rows = lessons.map((l) => ({ id: l.id, title: l.title, short: l.short, summary: l.summary, section: l.section, level: l.level, order: l.order,
    controls: l.inputs ?? [], defaults: l.defaults ?? {}, phase: PHASES.find((p) => p.core.includes(l.id) || p.extra?.includes(l.id))?.key,
    questions: ITEMS.filter((it) => !it.moduleOnly && it.lesson === l.id).map((it) => ({ id: it.id, kind: it.kind, prompt: it.prompt })) }));
  const output = JSON.stringify(rows, null, 2) + '\n';
  const missing = rows.filter((r) => !r.questions.length).map((r) => r.id);
  if (missing.length) throw new Error(`Published lessons without verification: ${missing.join(', ')}`);
  if (process.argv.includes('--check')) {
    const old = JSON.parse(fs.readFileSync('src/challenges/lesson-catalog.json', 'utf8'));
    if (JSON.stringify(old) !== JSON.stringify(rows)) throw new Error('Catalog differs from current lessons/practice. Run npm run challenges:catalog.');
    const { NATIVE_GROUPS, nativeQuestions } = await vite.ssrLoadModule('/src/challenges/native.ts');
    const { challengeEntries, CHALLENGE_GROUPS } = await vite.ssrLoadModule('/src/challenges/catalog.ts');
    const { CHALLENGES } = await vite.ssrLoadModule('/src/challenges/model.mjs');
    const { CASE_BRIEFS } = await vite.ssrLoadModule('/src/challenges/briefs.ts');
    if (challengeEntries.length !== lessons.length + CHALLENGES.length || new Set(challengeEntries.map((e) => e.id)).size !== challengeEntries.length) throw new Error('The combined challenge roadmap has missing or duplicate activities.');
    const levelOrder = ['Fresher', 'Junior', 'Middle', 'Senior'];
    for (const g of CHALLENGE_GROUPS) for (const c of g.cases) {
      if (levelOrder.indexOf(g.level) < levelOrder.indexOf(c.level)) throw new Error(`${c.id}: advanced case placed before prerequisite level`);
      if (!CASE_BRIEFS[c.id] || Object.values(CASE_BRIEFS[c.id]).some((v) => !v?.length)) throw new Error(`${c.id}: missing practical incident brief`);
    }
    const path = NATIVE_GROUPS.flatMap((g) => g.ids);
    if (path.length !== lessons.length || new Set(path).size !== lessons.length || lessons.some((l) => !path.includes(l.id))) throw new Error('Roadmap must cover every published lesson exactly once.');
    let experiments = 0;
    for (const l of lessons) {
      if (!nativeQuestions(l.id).length) throw new Error(`${l.id}: no dedicated verification questions`);
      const configs = [{ ...l.defaults }];
      for (const d of l.inputs ?? []) {
        const base = { ...l.defaults };
        if (d.type === 'select') base[d.key] = d.options.find((o) => o.value !== base[d.key])?.value ?? d.options[0].value;
        else if (d.type === 'toggle') base[d.key] = !base[d.key];
        else base[d.key] = base[d.key] === d.min ? Math.min(d.max, d.min + (d.step ?? 1)) : d.min;
        configs.push(base);
      }
      for (const config of configs) {
        const frames = l.build(config);
        if (!Array.isArray(frames) || !frames.length || frames.some((f) => !f.title || f.state === undefined)) throw new Error(`${l.id}: invalid simulation for ${JSON.stringify(config)}`);
        experiments++;
      }
    }
    console.log(`Verified ${lessons.length} native challenges, ${path.length} unique roadmap entries, ${experiments} real simulation configurations.`);
  } else {
    const target = 'src/challenges/lesson-catalog.json';
    fs.writeFileSync(`${target}.tmp`, output);
    fs.renameSync(`${target}.tmp`, target);
  }
  console.log(JSON.stringify({ published: lessons.length, registered: LESSONS.length, questions: ITEMS.length, withoutQuestions: rows.filter((r) => !r.questions.length).map((r) => r.id), byLevel: Object.fromEntries(['Fresher', 'Junior', 'Middle', 'Senior'].map((level) => [level, rows.filter((r) => r.level === level).length])) }));
} finally { await vite.close(); }
