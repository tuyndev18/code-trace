import type { AnalysisCase, Criterion, DiagramEdge, Exercise } from './types';
import { exercise as createExercise } from './builder';

/** Authored policy branches. Labels describe concrete effects, not cosmetic dataset variations. */
export interface ScenarioVariant {
  id: string;
  baseId: string;
  title: string;
  summary: string;
  situation: string;
  evidence: string;
  constraints: [string, string, string];
  antiPattern: string;
  sequence: { source: string; checker: string; check: string; result: string; store: string; effect: string };
  usecase: { actor: string; base: string; goal: string; relation: 'include' | 'extend'; condition: string };
  state: { source: string; state: string; enter: string; destination: string; exit: string };
  activity: { source: string; task: string; decision: string; okTarget: string; ok: string; failTarget: string; fail: string };
  prompts: [string, string, string];
}

function focusedExercise(base: Exercise, v: ScenarioVariant): Exercise {
  // Upload policies cover part requests, completion and scan callbacks. The
  // core activity follows only a scan callback, so use a phase-aware entry here.
  const source = base.kind === 'activity' && v.baseId === 'multipart-upload' ? createExercise(
    'activity', 'Kiểm soát thao tác theo phase upload', v.summary,
    [['start', 'Nhận yêu cầu hoặc kết quả upload', 'initial'], ['load', 'Đọc owner, session, phase và version', 'task'], ['current', 'Thao tác hợp lệ với phase hiện hành?', 'decision'], ['scan', 'Thực hiện thao tác được phép trong phase', 'task'], ['reject', 'Từ chối hoặc giữ chờ, ghi lý do', 'task'], ['commit', 'Commit kết quả, audit và outbox cần thiết', 'task'], ['end', 'Trả kết quả của thao tác', 'final']],
    [['start', 'load', 'load-session', 'Đọc phiên upload trong tenant scope'], ['load', 'current', 'validate-phase', 'Kiểm tra quyền, phase và expected_version'], ['current', 'scan', 'phase-allowed', '[Hợp lệ] chỉ thực hiện thao tác của phase hiện tại'], ['scan', 'commit', 'persist-operation', 'Ghi kết quả cùng version và audit'], ['commit', 'end', 'reply-operation', 'Phản hồi sau commit'], ['current', 'reject', 'phase-denied', '[Không hợp lệ] không tạo hiệu ứng thành công', 'flow', 'invalid'], ['reject', 'end', 'reply-denied', 'Trả lỗi hoặc trạng thái chờ có lý do', 'flow', 'invalid']],
    [{ id: 'invalid', label: 'Sai quyền, phase hoặc version' }],
    ['UPLOAD, VERIFY và SCAN là các phase khác nhau; gia hạn part URL không đi vào scanner.', 'Object đã seal luôn được đọc theo version đã ghim.'], v.prompts, [],
    ['Gia hạn part URL rồi chuyển thẳng sang scan object đã seal', 'Đọc latest object thay cho version đã ghim'],
  ) : base;
  const exercise = structuredClone(source);
  exercise.title = `${source.title} · ${v.title}`;
  exercise.goal = v.summary;
  exercise.criteria = exercise.criteria.map((criterion) => ({ ...criterion, weight: 1 }));
  exercise.branches = exercise.branches.map((branch) => branch.id === 'main' ? { ...branch, label: 'Luồng cơ sở · ngoài điều kiện nhánh trọng tâm' } : branch);
  exercise.branches.push({ id: 'focus', label: v.title });
  // A mandatory policy check must not be bypassed through the original path.
  // The retained base transitions are explicitly guarded by the complementary condition.
  const guardedSource = base.kind === 'state' ? v.state.source : base.kind === 'activity' ? v.activity.source : undefined;
  if (guardedSource) for (const edge of exercise.reference.edges.filter((edge) => edge.from === guardedSource)) {
    const action = exercise.actions.find((item) => item.id === edge.action);
    if (action) action.label = `[Ngoài điều kiện nhánh trọng tâm] ${action.label}`;
  }
  const addNode = (id: string, label: string, role: string) => exercise.nodes.push({ id, label, role });
  const addEdge = (from: string, to: string, action: string, label: string, relation: DiagramEdge['relation']) => {
    exercise.actions.push({ id: action, label });
    const edge: DiagramEdge = { id: `ref-${action}`, from, to, action, relation, branch: 'focus' };
    exercise.reference.edges.push(edge);
    const criterion: Criterion = { id: `required-${action}`, title: label, explanation: `Trong tình huống “${v.title}”, cần ${label.toLocaleLowerCase('vi')} từ ${exercise.nodes.find((n) => n.id === from)?.label} đến ${exercise.nodes.find((n) => n.id === to)?.label}. ${v.constraints[0]}`, weight: 3, rule: { type: 'edge', from, to, action, relation, branch: 'focus' } };
    exercise.criteria.push(criterion);
  };
  if (base.kind === 'sequence') {
    addNode('focus-checker', v.sequence.checker, 'service');
    addEdge(v.sequence.source, 'focus-checker', 'focus-check', v.sequence.check, 'sync');
    addEdge('focus-checker', v.sequence.source, 'focus-result', v.sequence.result, 'return');
    addEdge(v.sequence.source, v.sequence.store, 'focus-effect', v.sequence.effect, 'sync');
    exercise.criteria.push({ id: 'focus-check-before-result', title: 'Gọi kiểm tra trước khi nhận kết quả', explanation: `Phải gửi yêu cầu “${v.sequence.check}” trước khi xử lý kết quả của ${v.sequence.checker}.`, weight: 3, rule: { type: 'order', first: 'focus-check', then: 'focus-result', branch: 'focus' } });
    exercise.criteria.push({ id: 'focus-check-before-effect', title: 'Xác minh điều kiện trước khi ghi hiệu ứng', explanation: v.constraints[1], weight: 3, rule: { type: 'order', first: 'focus-result', then: 'focus-effect', branch: 'focus' } });
    exercise.walkthrough = [`Nhánh “${v.title}” là trace bổ sung, được kích hoạt theo dữ kiện hồ sơ; không chạy nối tiếp sau mọi nhánh khác.`, `Gọi ${v.sequence.checker} để ${v.sequence.check.toLocaleLowerCase('vi')}. Chỉ sau kết quả xác minh mới ${v.sequence.effect.toLocaleLowerCase('vi')}.`, ...v.constraints];
  } else if (base.kind === 'usecase') {
    addNode('focus-goal', v.usecase.goal, 'usecase');
    addEdge(v.usecase.actor, 'focus-goal', 'focus-participate', v.usecase.goal, 'association');
    if (v.usecase.relation === 'include') addEdge(v.usecase.base, 'focus-goal', 'focus-dependency', v.usecase.condition, 'include');
    else addEdge('focus-goal', v.usecase.base, 'focus-dependency', v.usecase.condition, 'extend');
    exercise.walkthrough = [`Mục tiêu bổ sung là “${v.usecase.goal}”; tác nhân vẫn ở ngoài ranh giới hệ thống.`, v.usecase.condition, `Include dùng từ use case gốc tới hành vi bắt buộc; extend đi từ hành vi có điều kiện về use case gốc.`, ...v.constraints];
  } else if (base.kind === 'state') {
    addNode('focus-state', v.state.state, 'state');
    addEdge(v.state.source, 'focus-state', 'focus-enter', v.state.enter, 'transition');
    addEdge('focus-state', v.state.destination, 'focus-exit', v.state.exit, 'transition');
    exercise.walkthrough = [`Trạng thái “${v.state.state}” thuộc cùng đối tượng đang theo dõi; không dùng tên lỗi HTTP làm trạng thái nghiệp vụ.`, `${v.state.enter}; sau đó chỉ ${v.state.exit.toLocaleLowerCase('vi')} khi guard và phiên bản còn khớp.`, ...v.constraints];
  } else {
    addNode('focus-task', v.activity.task, 'task'); addNode('focus-decision', v.activity.decision, 'decision');
    addEdge(v.activity.source, 'focus-task', 'focus-start', `[${v.title}] ${v.activity.task}`, 'flow');
    addEdge('focus-task', 'focus-decision', 'focus-evaluate', `Đánh giá: ${v.activity.decision}`, 'flow');
    addEdge('focus-decision', v.activity.okTarget, 'focus-allow', v.activity.ok, 'flow');
    addEdge('focus-decision', v.activity.failTarget, 'focus-deny', v.activity.fail, 'flow');
    exercise.walkthrough = [`Luồng bổ sung bắt đầu ở ${exercise.nodes.find((n) => n.id === v.activity.source)?.label} với điều kiện của hồ sơ.`, `Quyết định “${v.activity.decision}” có cả đường cho phép và đường từ chối; không bỏ qua guard để hội tụ sớm.`, ...v.constraints];
  }
  exercise.actions.push({ id: 'focus-unsafe', label: v.antiPattern });
  exercise.criteria.push({ id: 'exclude-focus-unsafe', title: `Không dùng: ${v.antiPattern}`, explanation: v.constraints.join(' '), weight: 3, rule: { type: 'absent-action', action: 'focus-unsafe' } });
  exercise.reference.nodes = exercise.nodes.map((n) => n.id);
  exercise.reviewPrompts = [...v.prompts];
  // Choice order is independent of the reference trace and stable across reloads.
  exercise.actions.sort((a, b) => `${v.id}:${a.id}`.split('').reduce((s, c) => s + c.charCodeAt(0), 0) % 97 - `${v.id}:${b.id}`.split('').reduce((s, c) => s + c.charCodeAt(0), 0) % 97 || a.id.localeCompare(b.id));
  return exercise;
}

export function expandScenario(base: AnalysisCase, variant: ScenarioVariant): AnalysisCase {
  return {
    ...base, id: variant.id, familyId: base.id, title: variant.title, summary: variant.summary, minutes: base.minutes + 10,
    context: `${variant.situation} ${base.context}`,
    constraints: [...variant.constraints, ...base.constraints.slice(0, 2)],
    artifacts: [{ id: 'focus-evidence', title: 'Dữ kiện của tình huống', body: variant.evidence }, ...base.artifacts.slice(0, 2)],
    exercises: base.exercises.map((exercise) => focusedExercise(exercise, variant)),
  };
}
