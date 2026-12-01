import { gradeDiagram, RELATION_LABELS, structuralFindings } from './model';
import type { CriterionRule, DiagramDocument, DiagramEdge, Exercise } from './types';

export interface FeedbackGap {
  id: string;
  title: string;
  detail: string;
  level1: string;
  level2: string;
  nodeIds: string[];
  edge?: DiagramEdge;
}
export interface FeedbackProblem {
  id: string;
  title: string;
  detail: string;
  edgeIds: string[];
  nodeIds: string[];
  level1: string;
  level2: string;
}
export interface AnalysisFeedback {
  missing: FeedbackGap[];
  wrong: FeedbackProblem[];
  good: number;
  total: number;
  score: number;
}

type EdgeRule = Extract<CriterionRule, { type: 'edge' | 'absent' }>;
const distinct = (values: string[]) => [...new Set(values)];

function endpointsMatch(edge: DiagramEdge, rule: EdgeRule): boolean {
  return edge.from === rule.from && edge.to === rule.to ||
    edge.relation === 'association' && (rule.relation === undefined || rule.relation === 'association') && edge.from === rule.to && edge.to === rule.from;
}

function edgeMatches(edge: DiagramEdge, rule: EdgeRule): boolean {
  return endpointsMatch(edge, rule) && (rule.action === undefined || edge.action === rule.action) &&
    (rule.relation === undefined || edge.relation === rule.relation) && (rule.branch === undefined || edge.branch === rule.branch);
}

/** Localized, deterministic feedback from the authored rubric; no inference about free prose. */
export function analyzeFeedback(exercise: Exercise, document: DiagramDocument): AnalysisFeedback {
  const grade = gradeDiagram(exercise, document);
  const missing: FeedbackGap[] = [], wrong: FeedbackProblem[] = [];
  const nodeName = (id: string) => exercise.nodes.find((node) => node.id === id)?.label ?? id;
  const actionName = (id: string) => exercise.actions.find((action) => action.id === id)?.label ?? id;
  const branchName = (id: string) => exercise.branches.find((branch) => branch.id === id)?.label ?? id;
  const describe = (edge: DiagramEdge) => `“${nodeName(edge.from)}” ${edge.relation === 'association' ? '↔' : '→'} “${nodeName(edge.to)}”: “${actionName(edge.action)}”; ${RELATION_LABELS[edge.relation] ?? edge.relation}, nhánh “${branchName(edge.branch)}”`;
  const expectedEdge = (rule: EdgeRule, id: string): DiagramEdge => ({
    ...(exercise.reference.edges.find((edge) => edgeMatches(edge, rule)) ?? {
      from: rule.from, to: rule.to, action: rule.action ?? '', relation: rule.relation ?? exercise.relations[0], branch: rule.branch ?? 'main',
    }), id: `ghost-${id}`,
  });
  const conceptualHint = (edge: DiagramEdge) => {
    const action = `“${actionName(edge.action)}”`;
    if (edge.relation === 'include' || edge.relation === 'extend') return `${action} là hành vi luôn bắt buộc hay chỉ phát sinh có điều kiện? Use case nào phụ thuộc vào hành vi đó?`;
    if (edge.relation === 'association') return `Tác nhân nào cần đạt mục tiêu ${action}? Tách mục tiêu người dùng khỏi cơ chế bên trong hệ thống.`;
    if (edge.relation === 'async') return `Với ${action}, bên gửi có cần chờ kết quả ngay không? Xác định nơi phát sự kiện và bên tiếp nhận độc lập.`;
    if (edge.relation === 'return') return `${action} là kết quả của lời gọi nào? Kiểm tra bên nhận kết quả và điều kiện phải hoàn tất trước khi phản hồi.`;
    if (edge.relation === 'transition') return `Khi ${action} xảy ra, đối tượng đang ở trạng thái nào và guard nào cho phép nó thay đổi?`;
    if (edge.relation === 'flow') return `Sau ${action}, quy trình tiếp tục hay rẽ sang đường lỗi? Lần theo điều kiện và trách nhiệm xử lý tiếp theo.`;
    return `${action} cần ai thực hiện và ai cung cấp kết quả? Đối chiếu trách nhiệm của từng thành phần trong hồ sơ.`;
  };
  const failedEdgeActions = new Set(grade.checks.flatMap(({ criterion, passed }) => !passed && criterion.rule.type === 'edge' && criterion.rule.action ? [criterion.rule.action] : []));

  for (const { criterion, passed } of grade.checks) {
    if (passed) continue;
    const rule = criterion.rule;
    if (rule.type === 'node') {
      missing.push({ id: criterion.id, title: `Thiếu thành phần: ${nodeName(rule.node)}`, detail: criterion.explanation,
        level1: `Trong “${exercise.title}”, vai trò hoặc trạng thái nào còn chưa được thể hiện? Đối chiếu phạm vi và vòng đời trong hồ sơ.`,
        level2: `Thêm thành phần “${nodeName(rule.node)}” vào biểu đồ rồi nối các tương tác liên quan.`, nodeIds: [rule.node] });
    } else if (rule.type === 'edge') {
      const expected = expectedEdge(rule, criterion.id);
      const candidates = document.edges.filter((edge) => rule.action !== undefined ? edge.action === rule.action : endpointsMatch(edge, rule));
      const similarity = (edge: DiagramEdge) => (endpointsMatch(edge, rule) ? 4 : Number(edge.from === rule.from) + Number(edge.to === rule.to)) + Number(edge.relation === expected.relation) + Number(edge.branch === expected.branch);
      const actual = [...candidates].sort((a, b) => similarity(b) - similarity(a))[0];
      if (!actual) {
        missing.push({ id: criterion.id, title: criterion.title, detail: `Chưa có bước “${actionName(expected.action)}”. ${criterion.explanation}`,
          level1: conceptualHint(expected), level2: `Bổ sung ${describe(expected)}.`, nodeIds: distinct([expected.from, expected.to]), edge: expected });
      } else {
        const differences: string[] = [];
        if (!endpointsMatch(actual, rule)) differences.push(`đầu mút cần là “${nodeName(expected.from)}” ${expected.relation === 'association' ? '↔' : '→'} “${nodeName(expected.to)}”`);
        if (actual.relation !== expected.relation) differences.push(`kiểu cần là ${RELATION_LABELS[expected.relation]}`);
        if (actual.branch !== expected.branch) differences.push(`nhánh cần là “${branchName(expected.branch)}”`);
        const absentNodes = [expected.from, expected.to].filter((id) => !document.nodes.includes(id));
        if (absentNodes.length) differences.push(`cần thêm thành phần ${distinct(absentNodes).map((id) => `“${nodeName(id)}”`).join(', ')}`);
        const hint = actual.branch !== expected.branch
          ? `“${actionName(expected.action)}” xảy ra ở luồng thành công, lúc gặp lỗi hay khi nhận lại sự kiện? Đối chiếu tình huống của chính bước này.`
          : conceptualHint(expected);
        const category = !endpointsMatch(actual, rule) ? 'Sai đầu mút' : actual.relation !== expected.relation ? 'Sai kiểu quan hệ' : actual.branch !== expected.branch ? 'Sai nhánh tình huống' : 'Thiếu thành phần tham gia';
        wrong.push({ id: criterion.id, title: `${category}: ${criterion.title}`, detail: `Đang có ${describe(actual)}. ${differences.join('; ')}.`,
          edgeIds: [actual.id], nodeIds: distinct([actual.from, actual.to, expected.from, expected.to]), level1: hint,
          level2: `Sửa thành ${describe(expected)}. ${criterion.explanation}` });
      }
    } else if (rule.type === 'order') {
      const branch = rule.branch ?? 'main';
      const first = document.edges.filter((edge) => edge.action === rule.first && edge.branch === branch && document.nodes.includes(edge.from) && document.nodes.includes(edge.to));
      const then = document.edges.filter((edge) => edge.action === rule.then && edge.branch === branch && document.nodes.includes(edge.from) && document.nodes.includes(edge.to));
      // A missing/misrouted message is already an exact gap; do not repeat it as an order error.
      if ((!first.length && failedEdgeActions.has(rule.first)) || (!then.length && failedEdgeActions.has(rule.then))) continue;
      if (!first.length || !then.length) {
        const action = !first.length ? rule.first : rule.then;
        const reference = exercise.reference.edges.find((edge) => edge.action === action && edge.branch === branch);
        missing.push({ id: criterion.id, title: criterion.title, detail: `Thiếu bước để kiểm chứng thứ tự: “${actionName(action)}” trong nhánh “${branchName(branch)}”.`,
          level1: `Có đủ cả hai mốc để chứng minh “${criterion.title}” chưa? Lần theo một trace trong cùng tình huống.`,
          level2: `Thêm “${actionName(rule.first)}” trước “${actionName(rule.then)}”, trong cùng nhánh “${branchName(branch)}”.`,
          nodeIds: reference ? distinct([reference.from, reference.to]) : [], edge: reference ? { ...reference, id: `ghost-${criterion.id}` } : undefined });
      } else {
        wrong.push({ id: criterion.id, title: `Sai thứ tự: ${criterion.title}`, detail: `Trong nhánh “${branchName(branch)}”, “${actionName(rule.first)}” phải hoàn tất trước “${actionName(rule.then)}”. ${criterion.explanation}`,
          edgeIds: distinct([...first, ...then].map((edge) => edge.id)), nodeIds: distinct([...first, ...then].flatMap((edge) => [edge.from, edge.to])),
          level1: `Nếu “${actionName(rule.then)}” xảy ra trước “${actionName(rule.first)}”, sự cố hoặc race nào có thể xuất hiện? Xét đúng một trace của nhánh này.`,
          level2: `Đưa mọi bước “${actionName(rule.first)}” lên trước mọi bước “${actionName(rule.then)}” trong nhánh “${branchName(branch)}”; giữ nguyên các nhánh khác.` });
      }
    } else {
      const offenders = document.edges.filter((edge) => rule.type === 'absent-action' ? edge.action === rule.action : edgeMatches(edge, rule));
      // Empty work does not prove the exclusion criterion, but it has no wrong edge to highlight.
      if (!offenders.length) continue;
      wrong.push({ id: criterion.id, title: criterion.title, detail: `${offenders.map(describe).join(' · ')}. ${criterion.explanation}`,
        edgeIds: distinct(offenders.map((edge) => edge.id)), nodeIds: distinct(offenders.flatMap((edge) => [edge.from, edge.to])),
        level1: rule.type === 'absent-action'
          ? `Nếu thực hiện “${actionName(rule.action)}”, bất biến nào trong ràng buộc hồ sơ bị phá vỡ? Xét retry, tranh chấp hoặc dữ kiện chưa được xác minh.`
          : `Đối tượng đã ở “${nodeName(rule.from)}” có được phép quay sang “${nodeName(rule.to)}” không? Đối chiếu ý nghĩa nghiệp vụ của hai trạng thái.`,
        level2: `Loại bỏ ${offenders.map((edge) => `“${actionName(edge.action)}” (${nodeName(edge.from)} → ${nodeName(edge.to)})`).join('; ')}. ${criterion.explanation}` });
    }
  }

  const explainedEdges = new Set(wrong.flatMap((item) => item.edgeIds));
  const explainedNodes = new Set([...missing, ...wrong].flatMap((item) => item.nodeIds));
  for (const finding of structuralFindings(exercise, document)) {
    if (finding.edgeIds.length ? finding.edgeIds.every((id) => explainedEdges.has(id)) : finding.nodeIds.length && finding.nodeIds.every((id) => explainedNodes.has(id))) continue;
    const affected = finding.edgeIds.map((id) => document.edges.find((edge) => edge.id === id)).filter((edge): edge is DiagramEdge => Boolean(edge));
    const context = affected.length ? affected.map(describe).join(' · ') : finding.nodeIds.map((id) => `“${nodeName(id)}”`).join(', ');
    wrong.push({ id: finding.id, title: finding.id.startsWith('structure-duplicate') ? 'Liên kết bị lặp' : finding.id.startsWith('structure-orphan') ? 'Thành phần chưa được nối' : 'Cần sửa cấu trúc',
      detail: `${finding.detail}${context ? ` Vị trí: ${context}.` : ''}`, edgeIds: finding.edgeIds, nodeIds: finding.nodeIds,
      level1: finding.id.startsWith('structure-duplicate') ? `Các liên kết ở “${context}” là hai bước độc lập hay cùng một thao tác được ghi hai lần?`
        : finding.id.startsWith('structure-orphan') ? `“${context}” có trách nhiệm nào trong luồng đang dựng? Nếu cần nó, tương tác nào còn thiếu?`
          : `Kiểm tra ký pháp và các đầu mút tại ${context || 'phần tử đang được đánh dấu'}. Chúng có thuộc phạm vi và đúng vai trò không?`,
      level2: finding.detail });
    finding.edgeIds.forEach((id) => explainedEdges.add(id));
    finding.nodeIds.forEach((id) => explainedNodes.add(id));
  }
  return { missing, wrong, good: grade.passed, total: grade.total, score: grade.score };
}
