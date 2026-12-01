import type { CriterionRule, DiagramDocument, DiagramEdge, Exercise, Relation } from './types';

export const RELATION_LABELS: Record<Relation, string> = {
  sync: 'Gọi đồng bộ', async: 'Gửi bất đồng bộ', return: 'Trả kết quả', association: 'Tham gia',
  include: '«include» bắt buộc', extend: '«extend» có điều kiện', transition: 'Chuyển trạng thái', flow: 'Luồng xử lý',
};

export interface AnalysisAttempt {
  at: string;
  score: number;
  passed: number;
  total: number;
  referenceViewed: boolean;
}
export interface AnalysisDraft {
  version: 1;
  document: DiagramDocument;
  notes: { assumptions: string; decisions: string; tests: string };
  reviewed: number[];
  referenceViewed: boolean;
  history: AnalysisAttempt[];
  updatedAt: string;
  /** Canvas coordinates are optional so drafts created before drag-and-drop still load. */
  positions?: Record<string, { x: number; y: number }>;
}

export function createDraft(exercise: Exercise): AnalysisDraft {
  return {
    version: 1,
    document: { nodes: [...exercise.starter.nodes], edges: exercise.starter.edges.map((e) => ({ ...e })) },
    notes: { assumptions: '', decisions: '', tests: '' }, reviewed: [], referenceViewed: false,
    history: [], updatedAt: '', positions: {},
  };
}

const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const string = (value: unknown): value is string => typeof value === 'string';
const isoDate = (value: unknown): value is string => string(value) && Number.isFinite(Date.parse(value));
const exactKeys = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));

/** Strict, bounded browser storage input; unknown catalog versions are discarded, never rendered. */
export function parseDraft(raw: string | null, exercise: Exercise): AnalysisDraft | null {
  if (!raw || raw.length > 100_000) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!record(value) || !exactKeys(value, ['version', 'document', 'notes', 'reviewed', 'referenceViewed', 'history', 'updatedAt', ...(Object.hasOwn(value, 'positions') ? ['positions'] : [])]) || value.version !== 1 || !record(value.document) || !record(value.notes)) return null;
    if (!exactKeys(value.document, ['nodes', 'edges']) || !exactKeys(value.notes, ['assumptions', 'decisions', 'tests'])) return null;
    const doc = value.document;
    if (!Array.isArray(doc.nodes) || doc.nodes.length > exercise.nodes.length || !Array.isArray(doc.edges) || doc.edges.length > 60) return null;
    const nodes = new Set(exercise.nodes.map((n) => n.id)), actions = new Set(exercise.actions.map((a) => a.id));
    const branches = new Set(exercise.branches.map((b) => b.id));
    if (!doc.nodes.every((n) => string(n) && nodes.has(n)) || new Set(doc.nodes).size !== doc.nodes.length) return null;
    const selected = new Set(doc.nodes);
    if (Object.hasOwn(value, 'positions')) {
      if (!record(value.positions) || Object.entries(value.positions).some(([id, point]) => !selected.has(id) || !record(point) || !exactKeys(point, ['x', 'y']) || ![point.x, point.y].every((coordinate) => typeof coordinate === 'number' && Number.isFinite(coordinate) && coordinate >= 0 && coordinate <= 10000))) return null;
    }
    if (!doc.edges.every((e) => record(e) && exactKeys(e, ['id', 'from', 'to', 'action', 'relation', 'branch']) && string(e.id) && e.id.length > 0 && e.id.length <= 120 && string(e.from) && selected.has(e.from) && string(e.to) && selected.has(e.to) && string(e.action) && actions.has(e.action) && exercise.relations.includes(e.relation as Relation) && string(e.branch) && branches.has(e.branch))) return null;
    if (new Set(doc.edges.map((e) => e.id)).size !== doc.edges.length) return null;
    for (const key of ['assumptions', 'decisions', 'tests']) if (!string(value.notes[key]) || value.notes[key].length > 6000) return null;
    if (!Array.isArray(value.reviewed) || new Set(value.reviewed).size !== value.reviewed.length || !value.reviewed.every((n) => Number.isInteger(n) && n >= 0 && n < exercise.reviewPrompts.length)) return null;
    if (typeof value.referenceViewed !== 'boolean' || !Array.isArray(value.history) || value.history.length > 12) return null;
    if (!value.history.every((h) => record(h) && exactKeys(h, ['at', 'score', 'passed', 'total', 'referenceViewed']) && isoDate(h.at) && Number.isInteger(h.score) && Number(h.score) >= 0 && Number(h.score) <= 100 && Number.isInteger(h.passed) && Number(h.passed) >= 0 && h.total === exercise.criteria.length && Number(h.passed) <= Number(h.total) && typeof h.referenceViewed === 'boolean')) return null;
    if (value.updatedAt !== '' && !isoDate(value.updatedAt)) return null;
    return value as unknown as AnalysisDraft;
  } catch { return null; }
}

export const storageKey = (account: string, caseId: string, exercise: Exercise) => `codetrace.analysis.${account}.${caseId}.${exercise.kind}.v1`;

function matches(edge: DiagramEdge, rule: Extract<CriterionRule, { type: 'edge' | 'absent' }>): boolean {
  const endpoints = edge.from === rule.from && edge.to === rule.to ||
    edge.relation === 'association' && (rule.relation === undefined || rule.relation === 'association') && edge.from === rule.to && edge.to === rule.from;
  return endpoints &&
    (rule.action === undefined || edge.action === rule.action) &&
    (rule.relation === undefined || edge.relation === rule.relation) &&
    (rule.branch === undefined || edge.branch === rule.branch);
}

export interface StructuralFinding { id: string; detail: string; edgeIds: string[]; nodeIds: string[] }

/** The same structural validation used by grading, with evidence for precise canvas highlights. */
export function structuralFindings(exercise: Exercise, document: DiagramDocument): StructuralFinding[] {
  const issues: StructuralFinding[] = [];
  const nodes = new Map(exercise.nodes.map((n) => [n.id, n]));
  const selected = new Set(document.nodes);
  const actions = new Set(exercise.actions.map((a) => a.id)), branches = new Set(exercise.branches.map((b) => b.id));
  const invalidNodes = document.nodes.filter((id, index) => !nodes.has(id) || document.nodes.indexOf(id) !== index);
  if (invalidNodes.length) issues.push({ id: 'structure-nodes', detail: 'Có thành phần trùng hoặc không thuộc hồ sơ.', edgeIds: [], nodeIds: [...new Set(invalidNodes)] });
  if (document.edges.length > 60) issues.push({ id: 'structure-size', detail: 'Biểu đồ vượt giới hạn 60 liên kết.', edgeIds: document.edges.slice(60).map((edge) => edge.id), nodeIds: [] });
  const signatures = new Map<string, DiagramEdge>(), ids = new Map<string, DiagramEdge>();
  for (const [index, edge] of document.edges.entries()) {
    const from = nodes.get(edge.from), to = nodes.get(edge.to);
    if (!selected.has(edge.from) || !selected.has(edge.to) || !from || !to || !actions.has(edge.action) || !branches.has(edge.branch) || !exercise.relations.includes(edge.relation)) {
      issues.push({ id: `structure-invalid-${index}`, detail: 'Liên kết có đầu mút, hành động, nhánh hoặc kiểu quan hệ không hợp lệ.', edgeIds: [edge.id], nodeIds: [edge.from, edge.to] });
      continue;
    }
    const endpoints = edge.relation === 'association' ? [edge.from, edge.to].sort() : [edge.from, edge.to];
    const signature = JSON.stringify([...endpoints, edge.action, edge.relation, edge.branch]);
    const duplicate = signatures.get(signature) ?? ids.get(edge.id);
    if (duplicate) issues.push({ id: `structure-duplicate-${index}`, detail: 'Có liên kết trùng. Dùng ghi chú để mô tả lặp/retry thay vì nhân đôi thông điệp.', edgeIds: [...new Set([duplicate.id, edge.id])], nodeIds: [...new Set([edge.from, edge.to, duplicate.from, duplicate.to])] });
    signatures.set(signature, edge); ids.set(edge.id, edge);
    const reasons: string[] = [];
    if (exercise.kind === 'usecase') {
      if (edge.relation === 'association' && !((from.role === 'actor') !== (to.role === 'actor'))) reasons.push('Quan hệ tham gia phải nối tác nhân với một use case.');
      if (['include', 'extend'].includes(edge.relation) && (from.role === 'actor' || to.role === 'actor' || edge.from === edge.to)) reasons.push('Include/extend chỉ nối hai use case khác nhau bên trong hệ thống.');
    }
    if (exercise.kind === 'state' || exercise.kind === 'activity') {
      if (from.role === 'final') reasons.push(`“${from.label}” là điểm kết thúc, không có luồng đi ra.`);
      if (to.role === 'initial') reasons.push('Điểm bắt đầu không nhận luồng đi vào.');
    }
    if (reasons.length) issues.push({ id: `structure-notation-${index}`, detail: reasons.join(' '), edgeIds: [edge.id], nodeIds: [edge.from, edge.to] });
  }
  for (const id of document.nodes) {
    if (document.edges.length && !document.edges.some((e) => e.from === id || e.to === id)) issues.push({ id: `structure-orphan-${id}`, detail: `“${nodes.get(id)?.label ?? id}” chưa tham gia vào luồng nào.`, edgeIds: [], nodeIds: [id] });
  }
  return issues;
}

export function structuralIssues(exercise: Exercise, document: DiagramDocument): string[] {
  return [...new Set(structuralFindings(exercise, document).map((finding) => finding.detail))];
}

/** Checks only authored, explicit structural/domain rules. Free-text reasoning is reviewed separately. */
export function gradeDiagram(exercise: Exercise, document: DiagramDocument) {
  const nodes = new Set(document.nodes);
  const edges = document.edges.filter((e) => nodes.has(e.from) && nodes.has(e.to));
  const checks = exercise.criteria.map((criterion) => {
    const rule = criterion.rule;
    let passed = false;
    switch (rule.type) {
      case 'node': passed = nodes.has(rule.node); break;
      case 'edge': passed = edges.some((e) => matches(e, rule)); break;
      // An untouched diagram is not evidence that a forbidden path was considered.
      case 'absent': passed = edges.length > 0 && !edges.some((e) => matches(e, rule)); break;
      case 'absent-action': passed = edges.length > 0 && !edges.some((e) => e.action === rule.action); break;
      case 'order': {
        const branch = edges.filter((e) => e.branch === (rule.branch ?? 'main'));
        const first = branch.flatMap((e, i) => e.action === rule.first ? [i] : []);
        const then = branch.flatMap((e, i) => e.action === rule.then ? [i] : []);
        passed = first.length > 0 && then.length > 0 && Math.max(...first) < Math.min(...then);
        break;
      }
    }
    return { criterion, passed };
  });
  const totalWeight = exercise.criteria.reduce((sum, c) => sum + c.weight, 0);
  const earned = checks.reduce((sum, c) => sum + (c.passed ? c.criterion.weight : 0), 0);
  const issues = structuralIssues(exercise, document);
  return { checks, issues, score: Math.min(issues.length ? 99 : 100, totalWeight ? Math.round(earned / totalWeight * 100) : 0), passed: checks.filter((c) => c.passed).length, total: checks.length };
}

export function analysisReport(title: string, exercise: Exercise, draft: AnalysisDraft): string {
  const result = gradeDiagram(exercise, draft.document);
  const nodeLabel = (id: string) => exercise.nodes.find((n) => n.id === id)?.label ?? id;
  const actionLabel = (id: string) => exercise.actions.find((a) => a.id === id)?.label ?? id;
  return [
    `# ${title} — ${exercise.title}`, '', `Mục tiêu: ${exercise.goal}`, '',
    `Điểm kiểm tra quy tắc: ${result.score}/100 (${result.passed}/${result.total} tiêu chí).`,
    `Đã mở tham khảo: ${draft.referenceViewed ? 'Có' : 'Chưa'}. Tự review: ${draft.reviewed.length}/${exercise.reviewPrompts.length}.`,
    'Điểm này chỉ phản ánh các quy tắc có sẵn; lập luận cần được người học hoặc reviewer đánh giá.', '',
    '## Luồng đã dựng', ...draft.document.edges.map((e, i) => `${i + 1}. [${e.branch}] ${nodeLabel(e.from)} → ${nodeLabel(e.to)}: ${actionLabel(e.action)} (${RELATION_LABELS[e.relation]})`), '',
    '## Kiểm tra', ...result.checks.map((c) => `- [${c.passed ? 'x' : ' '}] ${c.criterion.title}: ${c.criterion.explanation}`),
    ...result.issues.map((s) => `- Cần sửa cấu trúc: ${s}`), '',
    '## Giả định & câu hỏi cho PO', draft.notes.assumptions || '(Chưa viết)', '',
    '## Quyết định & đánh đổi', draft.notes.decisions || '(Chưa viết)', '',
    '## Ca kiểm thử & bằng chứng', draft.notes.tests || '(Chưa viết)', '',
    '## Tự review', ...exercise.reviewPrompts.map((p, i) => `- [${draft.reviewed.includes(i) ? 'x' : ' '}] ${p}`), '',
  ].join('\n');
}
