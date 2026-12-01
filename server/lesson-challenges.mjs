import { Router } from 'express';
import fs from 'node:fs';
import { db } from './db.mjs';
import { requireUser } from './auth.mjs';

const catalogPath = new URL('../src/challenges/lesson-catalog.json', import.meta.url);
let catalog = [], catalogStamp = -1;
export function getCatalog() {
  const stamp = fs.statSync(catalogPath).mtimeMs;
  if (stamp !== catalogStamp) { catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8')); catalogStamp = stamp; }
  return catalog;
}
export const verificationIds = (c) => {
  const objective = c.questions.filter((q) => q.kind !== 'open');
  return (objective.length ? objective : c.questions).slice(0, 4).map((q) => q.id);
};
const rowFor = (uid, id) => db.prepare(`SELECT lesson_id AS lessonId, run_id AS runId, before_config AS beforeConfig,
  after_config AS afterConfig, hypothesis, reflection, verified_ids AS verifiedIds, completed_at AS completedAt,
  date(completed_at, '+7 days', 'localtime') AS dueDay FROM lesson_challenges WHERE user_id=? AND lesson_id=?`).get(uid, id);
const dto = (r) => r ? { ...r, beforeConfig: JSON.parse(r.beforeConfig), afterConfig: JSON.parse(r.afterConfig), verifiedIds: JSON.parse(r.verifiedIds) } : null;
function validInputs(c, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const known = new Set([...Object.keys(c.defaults), ...c.controls.map((d) => d.key)]);
  if (Object.keys(value).some((key) => !known.has(key))) return false;
  for (const d of c.controls) {
    const v = value[d.key] ?? c.defaults[d.key];
    if (d.type === 'select' && !d.options.some((o) => o.value === v)) return false;
    if (d.type === 'toggle' && typeof v !== 'boolean') return false;
    if (d.type === 'range' && (typeof v !== 'number' || !Number.isFinite(v) || v < d.min || v > d.max)) return false;
  }
  return Object.values(value).every((v) => typeof v === 'boolean' || typeof v === 'string' && v.length <= 200 || typeof v === 'number' && Number.isFinite(v));
}
export const lessonChallengeRouter = Router();
lessonChallengeRouter.use(requireUser);
lessonChallengeRouter.get('/:lessonId', (req, res) => {
  const c = getCatalog().find((c) => c.id === req.params.lessonId);
  if (!c) return res.status(404).json({ error: 'unknown lesson challenge' });
  const run = dto(rowFor(req.user.id, c.id));
  res.json(run ? { ...run, needsRecheck: verificationIds(c).some((id) => !run.verifiedIds.includes(id)) } : null);
});
lessonChallengeRouter.put('/:lessonId', (req, res) => {
  const c = getCatalog().find((c) => c.id === req.params.lessonId);
  if (!c) return res.status(404).json({ error: 'unknown lesson challenge' });
  const { runId, beforeConfig, afterConfig, hypothesis, reflection } = req.body ?? {};
  if (typeof runId !== 'string' || !/^[a-zA-Z0-9-]{16,64}$/.test(runId) || !validInputs(c, beforeConfig) || !validInputs(c, afterConfig)
    || typeof hypothesis !== 'string' || hypothesis.trim().length < 15 || hypothesis.length > 2000
    || typeof reflection !== 'string' || reflection.trim().length < 30 || reflection.length > 3000) return res.status(400).json({ error: 'invalid experiment' });
  const ids = verificationIds(c);
  const correct = new Set(db.prepare('SELECT item_id FROM practice WHERE user_id=? AND result=2').all(req.user.id).map((r) => r.item_id));
  if (!ids.length || ids.some((id) => !correct.has(id))) return res.status(409).json({ error: 'verification incomplete', missing: ids.filter((id) => !correct.has(id)) });
  const previous = rowFor(req.user.id, c.id);
  if (previous?.runId === runId) {
    const same = previous.beforeConfig === JSON.stringify(beforeConfig) && previous.afterConfig === JSON.stringify(afterConfig)
      && previous.hypothesis === hypothesis.trim() && previous.reflection === reflection.trim();
    if (!same) return res.status(409).json({ error: 'run id already used' });
    return res.json(dto(previous));
  }
  db.prepare(`INSERT INTO lesson_challenges (user_id,lesson_id,run_id,before_config,after_config,hypothesis,reflection,verified_ids)
    VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(user_id,lesson_id) DO UPDATE SET run_id=excluded.run_id,
    before_config=excluded.before_config,after_config=excluded.after_config,hypothesis=excluded.hypothesis,
    reflection=excluded.reflection,verified_ids=excluded.verified_ids,completed_at=datetime('now')`).run(req.user.id, c.id, runId, JSON.stringify(beforeConfig), JSON.stringify(afterConfig), hypothesis.trim(), reflection.trim(), JSON.stringify(ids));
  db.prepare("INSERT INTO activity (user_id,kind,lesson_id) VALUES (?,'review',?) ON CONFLICT DO NOTHING").run(req.user.id, c.id);
  res.json(dto(rowFor(req.user.id, c.id)));
});
