import { Router } from 'express';
import { db, tx } from './db.mjs';
import { requireUser } from './auth.mjs';
import { challengeById, validConfig, simulate } from '../src/challenges/model.mjs';
import { getCatalog, verificationIds } from './lesson-challenges.mjs';

export const challengeRouter = Router();
challengeRouter.use(requireUser);
const attemptId = /^[a-zA-Z0-9-]{16,64}$/;
const columns = `attempt_id AS id, challenge_id AS challengeId, variant, config, hypothesis, prediction,
  hints, result, reflection, created_at AS createdAt, completed_at AS completedAt`;
const dto = (r) => ({ ...r, config: JSON.parse(r.config), result: JSON.parse(r.result) });
const getAttempt = (uid, id) => db.prepare(`SELECT ${columns} FROM challenge_attempts WHERE user_id = ? AND attempt_id = ?`).get(uid, id);

challengeRouter.get('/', (req, res) => {
  const progress = db.prepare(`SELECT challenge_id AS challengeId,
    COUNT(*) AS attempts, MAX(completed_at) AS completedAt,
    MAX(CASE WHEN variant = 'base' AND completed_at IS NOT NULL THEN 1 ELSE 0 END) AS solved,
    MAX(CASE WHEN variant = 'transfer' AND completed_at IS NOT NULL THEN 1 ELSE 0 END) AS transferred,
    date(MAX(completed_at), '+7 days', 'localtime') AS dueDay
    FROM challenge_attempts WHERE user_id = ? GROUP BY challenge_id`).all(req.user.id);
  const id = req.query.challengeId;
  if (id !== undefined && (typeof id !== 'string' || id.length > 64 || !challengeById(id))) return res.status(400).json({ error: 'unknown challenge' });
  const history = req.query.summaryOnly === '1' ? [] : id
    ? db.prepare(`SELECT ${columns} FROM challenge_attempts WHERE user_id = ? AND challenge_id = ? ORDER BY rowid DESC LIMIT 80`).all(req.user.id, id).map(dto)
    : db.prepare(`SELECT ${columns} FROM challenge_attempts WHERE user_id = ? ORDER BY rowid DESC LIMIT 80`).all(req.user.id).map(dto);
  const nativeCatalog = new Map(getCatalog().map((c) => [c.id, c]));
  const lessonProgress = db.prepare("SELECT lesson_id AS lessonId, verified_ids AS verifiedIds, completed_at AS completedAt, date(completed_at, '+7 days', 'localtime') AS dueDay FROM lesson_challenges WHERE user_id=?").all(req.user.id)
    .map(({ verifiedIds, ...p }) => ({ ...p, needsRecheck: !nativeCatalog.has(p.lessonId) || verificationIds(nativeCatalog.get(p.lessonId)).some((id) => !JSON.parse(verifiedIds).includes(id)) }));
  res.json({ today: db.prepare("SELECT date('now', 'localtime') AS d").get().d, progress, history, lessonProgress });
});

challengeRouter.post('/:challengeId/attempts', (req, res) => {
  const c = challengeById(req.params.challengeId);
  if (!c) return res.status(404).json({ error: 'unknown challenge' });
  const { id, variant, config, hypothesis, prediction, hints } = req.body ?? {};
  if (typeof id !== 'string' || !attemptId.test(id) || !['base', 'transfer'].includes(variant)
    || !validConfig(c, config) || typeof hypothesis !== 'string' || hypothesis.trim().length < 15 || hypothesis.length > 2000
    || !['lower', 'same', 'higher'].includes(prediction) || !Number.isInteger(hints) || hints < 0 || hints > c.hints.length) {
    return res.status(400).json({ error: 'invalid experiment' });
  }
  const prior = getAttempt(req.user.id, id);
  if (prior) {
    if (prior.challengeId !== c.id || prior.variant !== variant || prior.config !== JSON.stringify(config)
      || prior.hypothesis !== hypothesis.trim() || prior.prediction !== prediction || prior.hints !== hints) {
      return res.status(409).json({ error: 'attempt id already used' });
    }
    return res.json(dto(prior));
  }
  // Never trust client-provided metrics or completion flags.
  const result = simulate(c, config, variant);
  db.prepare(`INSERT INTO challenge_attempts
    (user_id, attempt_id, challenge_id, variant, config, hypothesis, prediction, hints, result, passed)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(req.user.id, id, c.id, variant, JSON.stringify(config), hypothesis.trim(), prediction, hints, JSON.stringify(result), Number(result.passed));
  res.status(201).json(dto(getAttempt(req.user.id, id)));
});

challengeRouter.put('/:challengeId/attempts/:id/reflection', (req, res) => {
  if (!attemptId.test(req.params.id)) return res.status(400).json({ error: 'invalid attempt id' });
  const row = getAttempt(req.user.id, req.params.id);
  if (!row || row.challengeId !== req.params.challengeId) return res.status(404).json({ error: 'unknown attempt' });
  const { reflection } = req.body ?? {};
  if (typeof reflection !== 'string' || reflection.trim().length < 30 || reflection.length > 3000) {
    return res.status(400).json({ error: 'reflection must be 30..3000 characters' });
  }
  const result = JSON.parse(row.result);
  tx(() => {
    db.prepare(`UPDATE challenge_attempts SET reflection = ?,
      completed_at = CASE WHEN passed = 1 THEN COALESCE(completed_at, datetime('now')) ELSE NULL END
      WHERE user_id = ? AND attempt_id = ?`).run(reflection.trim(), req.user.id, req.params.id);
    if (result.passed) {
      db.prepare("INSERT INTO activity (user_id, kind, lesson_id) VALUES (?, 'review', ?) ON CONFLICT DO NOTHING")
        .run(req.user.id, `challenge-${row.challengeId}`);
    }
  });
  res.json(dto(getAttempt(req.user.id, req.params.id)));
});
