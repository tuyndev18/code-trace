import { Router } from 'express';
import { db, tx } from './db.mjs';
import { requireUser } from './auth.mjs';
import { challengeById, approachesFor, simulate } from '../src/challenges/model.mjs';
import { getCatalog } from './lesson-challenges.mjs';
import { INCIDENT_CASES, incidentCase, publicCase, caseTools, probeResult, causeOptions, safetyOptions, fixOptions } from './incident-cases.mjs';

export const incidentRouter = Router();
incidentRouter.use(requireUser);
const ID = /^[a-zA-Z0-9-]{16,64}$/;
const rowFor = (uid, id) => db.prepare('SELECT * FROM incident_runs WHERE user_id=? AND run_id=?').get(uid, id);
const cache = new Map();
function resultFor(c, approach) {
  const key = `${c.id}:${approach ?? 'baseline'}`;
  if (!cache.has(key)) {
    const challenge = challengeById(c.challengeId);
    cache.set(key, simulate(challenge, approach === undefined ? challenge.defaults : approachesFor(challenge)[Number(approach)].config));
  }
  return cache.get(key);
}
function toRun(row) {
  const c = incidentCase(row.incident_id), state = JSON.parse(row.state);
  const diagnosed = state.diagnoses.some((d) => d.accepted);
  const simulation = state.probes.some((p) => p.id === 'replay') || state.experiments.length > 0;
  return { id: row.run_id, revision: row.revision, incident: publicCase(c), createdAt: row.created_at, updatedAt: row.updated_at, completedAt: row.completed_at,
    tools: caseTools(c), causes: causeOptions(c), notes: state.notes,
    probes: state.probes.map((p) => p.text !== undefined ? p : ({ ...p, ...probeResult(c, p.id, state.baseline) })),
    diagnoses: state.diagnoses, diagnosed,
    fixes: diagnosed ? fixOptions(c) : [], safety: diagnosed ? safetyOptions(c) : [],
    experiments: state.experiments.map((e) => ({ ...e, result: e.result ?? resultFor(c, e.approachId), label: e.label ?? fixOptions(c).find((f) => f.id === e.approachId).label, safetyPassed: e.safetyPassed ?? c.safety.find((s) => s.id === e.safetyId)?.correct === true })),
    simulation: simulation ? { challengeId: c.challengeId, baseline: state.baseline ?? resultFor(c) } : null,
    elapsedMinutes: state.probes.reduce((n, p) => n + (p.minutes ?? caseTools(c).find((t) => t.id === p.id).minutes), 0) + state.experiments.length * 4,
    report: row.completed_at ? { text: state.report, explanation: c.conclusion, experimentId: state.finalExperiment, lessonIds: challengeById(c.challengeId).lessonIds } : null,
  };
}
const text = (s, min, max) => typeof s === 'string' && s.trim().length >= min && s.length <= max;
const fail = (message, status = 400) => { const e = new Error(message); e.status = status; throw e; };
// Mỗi loại thao tác chỉ giữ đúng các trường của nó: lệnh được lưu nguyên văn trong state để đối chiếu idempotency,
// nên trường lạ (vd. kết quả do client tự gửi) bị bỏ đi thay vì lưu vào DB. Trường đã biết phải đúng kiểu/độ dài.
const ACTION_KEYS = {
  probe: ['probeId'], notes: ['notes'], diagnose: ['causeId', 'evidenceIds', 'reasoning'],
  experiment: ['approachId', 'safetyId', 'prediction'], complete: ['experimentId', 'report'],
};
const SHORT_KEYS = ['probeId', 'causeId', 'approachId', 'safetyId', 'experimentId'];
function pickCommand(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body) || typeof body.type !== 'string' || !Object.hasOwn(ACTION_KEYS, body.type)) return null;
  const a = { id: body.id, revision: body.revision, type: body.type };
  for (const k of ACTION_KEYS[body.type]) {
    const v = body[k];
    if (v === undefined) continue;
    const ok = k === 'evidenceIds'
      ? Array.isArray(v) && v.length <= 6 && v.every((x) => typeof x === 'string' && x.length <= 64)
      : typeof v === 'string' && v.length <= (SHORT_KEYS.includes(k) ? 64 : 8000);
    if (!ok) return null;
    a[k] = v;
  }
  return a;
}
incidentRouter.param('id', (req, res, next, id) => (ID.test(id) ? next() : res.status(400).json({ error: 'Mã lượt điều tra không hợp lệ.' })));
export const exportIncidentRuns = (uid) => db.prepare('SELECT * FROM incident_runs WHERE user_id=? ORDER BY rowid').all(uid).map(toRun);

incidentRouter.get('/', (req, res) => {
  const history = db.prepare('SELECT run_id AS id, incident_id AS incidentId, revision, updated_at AS updatedAt, completed_at AS completedAt FROM incident_runs WHERE user_id=? ORDER BY updated_at DESC, rowid DESC LIMIT 100').all(req.user.id);
  const doneIds = new Set(db.prepare('SELECT DISTINCT incident_id FROM incident_runs WHERE user_id=? AND completed_at IS NOT NULL').all(req.user.id).map((r) => r.incident_id));
  const catalog = getCatalog(), practices = db.prepare('SELECT item_id, result FROM practice WHERE user_id=? AND result<2').all(req.user.id);
  const active = db.prepare('SELECT run_id AS id,incident_id AS incidentId FROM incident_runs WHERE user_id=? AND completed_at IS NULL ORDER BY updated_at DESC,rowid DESC LIMIT 1').get(req.user.id);
  const ranked = INCIDENT_CASES.map((c, index) => {
    const relevant = new Set(catalog.filter((l) => challengeById(c.challengeId).lessonIds.includes(l.id)).flatMap((l) => l.questions.map((q) => q.id)));
    const missed = practices.filter((p) => relevant.has(p.item_id)).length;
    const done = doneIds.has(c.id);
    return { c, missed, done, score: (done ? 0 : 100) + missed * 10 - index / 100 };
  }).sort((a, b) => b.score - a.score)[0];
  const recommended = active ? { incidentId: active.incidentId, runId: active.id, reason: 'Bạn còn một cuộc điều tra chưa kết thúc. Tiếp tục từ bằng chứng đã thu thập.' }
    : { incidentId: ranked.c.id, reason: ranked.missed ? `Bạn có ${ranked.missed} câu chưa đạt liên quan đến nhóm kiến thức của ca này. Dùng điều tra để kiểm chứng lại cách suy luận.` : ranked.done ? 'Bạn đã hoàn thành các ca. Điều tra lại từ đầu để kiểm chứng cách suy luận mà không dùng báo cáo cũ.' : history.length ? 'Ca tiếp theo chưa hoàn thành, theo thứ tự từ cơ bản đến nâng cao.' : 'Bắt đầu bằng ca cơ bản: đối chiếu log, trace và công việc database.' };
  res.json({ cases: INCIDENT_CASES.map((c) => ({ ...publicCase(c), completed: doneIds.has(c.id) })), history, recommended });
});

incidentRouter.post('/:incidentId/runs', (req, res) => {
  const c = incidentCase(req.params.incidentId), id = req.body?.id;
  if (!c) return res.status(404).json({ error: 'Không tìm thấy ca điều tra.' });
  if (typeof id !== 'string' || !ID.test(id)) return res.status(400).json({ error: 'Mã lượt điều tra không hợp lệ.' });
  const prior = rowFor(req.user.id, id);
  if (prior) return prior.incident_id === c.id ? res.json(toRun(prior)) : res.status(409).json({ error: 'Mã lượt đã được dùng cho ca khác.' });
  db.prepare('INSERT INTO incident_runs(user_id,run_id,incident_id,state) VALUES(?,?,?,?)').run(req.user.id, id, c.id, JSON.stringify({ baseline: resultFor(c), probes: [], notes: '', diagnoses: [], experiments: [], actions: [], report: null, finalExperiment: null }));
  res.status(201).json(toRun(rowFor(req.user.id, id)));
});
incidentRouter.get('/runs/:id', (req, res) => {
  const row = rowFor(req.user.id, req.params.id);
  return row ? res.json(toRun(row)) : res.status(404).json({ error: 'Không tìm thấy lượt điều tra trong tài khoản này.' });
});
incidentRouter.post('/runs/:id/actions', (req, res) => {
  try {
    const output = tx(() => {
      const row = rowFor(req.user.id, req.params.id), a = pickCommand(req.body);
      if (!row) fail('Không tìm thấy lượt điều tra trong tài khoản này.', 404);
      const c = incidentCase(row.incident_id), state = JSON.parse(row.state);
      if (!a || typeof a.id !== 'string' || !ID.test(a.id) || !Number.isInteger(a.revision) || a.revision < 0) fail('Lệnh điều tra không hợp lệ.');
      const prior = state.actions.find((x) => x.id === a.id);
      const command = JSON.stringify(a);
      if (prior) { if (prior.command !== command) fail('Mã thao tác đã được dùng.', 409); return toRun(row); }
      if (row.revision !== a.revision) fail('Ca đã thay đổi ở phiên khác. Tải lại trạng thái trước khi gửi tiếp.', 409);
      if (row.completed_at) fail('Ca đã hoàn tất. Mở lượt mới để điều tra lại.', 409);
      if (state.actions.length >= 150) fail('Lượt đã có nhiều thao tác. Hãy bắt đầu lượt điều tra mới.');
      const at = new Date().toISOString();
      if (a.type === 'probe') {
        if (!caseTools(c).some((p) => p.id === a.probeId)) fail('Công cụ không hợp lệ.');
        if (!state.probes.some((p) => p.id === a.probeId)) state.probes.push({ id: a.probeId, openedAt: at, minutes: caseTools(c).find((p) => p.id === a.probeId).minutes, ...probeResult(c, a.probeId, state.baseline) });
      } else if (a.type === 'notes') {
        if (!text(a.notes, 0, 8000)) fail('Ghi chú tối đa 8000 ký tự.');
        state.notes = a.notes;
      } else if (a.type === 'diagnose') {
        if (state.diagnoses.some((d) => d.accepted)) fail('Chẩn đoán đã được xác nhận; chuyển sang kiểm chứng cách sửa.');
        if (state.diagnoses.length >= 20) fail('Hãy mở lượt mới để tiếp tục luyện chẩn đoán.');
        if (!causeOptions(c).some((x) => x.id === a.causeId) || !text(a.reasoning, 30, 2500)
          || !Array.isArray(a.evidenceIds) || a.evidenceIds.length < 2 || a.evidenceIds.length > 6
          || new Set(a.evidenceIds).size !== a.evidenceIds.length || a.evidenceIds.some((id) => !state.probes.some((p) => p.id === id))) fail('Chọn ít nhất hai bằng chứng đã thu thập và giải thích từ 30 ký tự.');
        const grounded = a.evidenceIds.filter((id) => c.relevant.includes(id)).length >= 2;
        const accepted = grounded && c.causes.find((x) => x.id === a.causeId).correct;
        state.diagnoses.push({ id: a.id, causeId: a.causeId, evidenceIds: a.evidenceIds, reasoning: a.reasoning.trim(), accepted, at,
          feedback: accepted ? 'Chẩn đoán khớp các bằng chứng trọng tâm. Tiếp theo, kiểm chứng cách xử lý và ràng buộc nghiệp vụ.' : !grounded ? 'Bằng chứng chưa đủ để phân biệt nguyên nhân. Hãy đối chiếu metrics với trace, query hoặc cấu hình.' : 'Giả thuyết chưa giải thích được toàn bộ bằng chứng. Kiểm tra công đoạn nào thực sự giữ công việc và dữ kiện nào bác bỏ lựa chọn này.' });
      } else if (a.type === 'experiment') {
        if (!state.diagnoses.some((d) => d.accepted)) fail('Cần xác nhận chẩn đoán trước khi thử cách sửa.');
        if (state.experiments.length >= 12) fail('Lượt đã có 12 thí nghiệm. Hãy mở lượt mới để luyện tiếp.');
        if (!fixOptions(c).some((f) => f.id === a.approachId) || !safetyOptions(c).some((s) => s.id === a.safetyId) || !text(a.prediction, 20, 2000)) fail('Chọn phương án, điều kiện nghiệp vụ và dự đoán từ 20 ký tự.');
        const result = resultFor(c, a.approachId), technical = result.passed, safe = c.safety.find((s) => s.id === a.safetyId).correct;
        state.experiments.push({ id: a.id, approachId: a.approachId, label: fixOptions(c).find((f) => f.id === a.approachId).label, result, safetyId: a.safetyId, safetyPassed: safe, prediction: a.prediction.trim(), at, passed: technical && safe,
          feedback: !technical ? 'Chưa đạt các điều kiện kỹ thuật. Đối chiếu hàng chờ, lỗi, độ trễ và ngân sách trước khi đổi tiếp.' : !safe ? 'Chỉ số kỹ thuật đạt nhưng điều kiện bảo vệ nghiệp vụ chưa phù hợp. Tốc độ không thay thế tính đúng.' : 'Đạt các điều kiện của mô hình và lựa chọn bảo vệ nghiệp vụ. Hãy viết kết luận cùng đánh đổi.' });
      } else if (a.type === 'complete') {
        const experiment = state.experiments.find((e) => e.id === a.experimentId);
        if (!experiment?.passed || !text(a.report, 80, 4000)) fail('Chọn một thí nghiệm đạt và viết kết luận từ 80 ký tự.');
        state.report = a.report.trim(); state.finalExperiment = a.experimentId;
      } else fail('Loại thao tác không hợp lệ.');
      state.actions.push({ id: a.id, command });
      db.prepare(`UPDATE incident_runs SET state=?,revision=revision+1,updated_at=datetime('now'),completed_at=CASE WHEN ? THEN datetime('now') ELSE completed_at END WHERE user_id=? AND run_id=?`)
        .run(JSON.stringify(state), Number(a.type === 'complete'), req.user.id, row.run_id);
      if (a.type === 'complete') db.prepare("INSERT INTO activity(user_id,kind,lesson_id) VALUES(?,'review',?) ON CONFLICT DO NOTHING").run(req.user.id, `incident-${c.id}`);
      return toRun(rowFor(req.user.id, row.run_id));
    });
    res.json(output);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    throw error;
  }
});
