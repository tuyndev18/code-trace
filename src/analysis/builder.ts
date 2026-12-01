import type { DiagramKind, DiagramNode, Exercise, Relation, Criterion } from './types';

export type NodeSpec = [id: string, label: string, role?: string];
export type Step = [from: string, to: string, action: string, label: string, relation?: Relation, branch?: string, why?: string];
// Plausible decisions found in real reviews; none are marked as answers in the editor.
const ALTERNATIVE_ACTIONS: Record<string, [string, string]> = {
  'Checkout, callback và retry': ['Trả PAID từ redirect thành công của trình duyệt', 'Charge lại bằng key mới khi request timeout'],
  'Ranh giới và tác nhân thanh toán': ['Áp dụng mã ưu đãi trong mọi checkout', 'Xác nhận payment từ ảnh chụp chuyển khoản'],
  'Vòng đời thanh toán của đơn': ['Timeout: xác nhận payment thất bại', 'Webhook cũ: mở lại trạng thái PENDING'],
  'Xử lý một webhook payment': ['ACK payload trước khi xác minh', 'Ghi PAID trước khi kiểm tra event_id'],
  'Giữ ghế và callback sát hạn': ['Xác nhận ghế theo seat_id đang được giữ', 'Tạo refund ngay khi CAS không cập nhật được'],
  'Phạm vi hệ thống đặt vé': ['Hoàn tiền cho mọi kết quả payment', 'PSP cấp quyền giữ chỗ'],
  'Vòng đời một reservation': ['Payment muộn: EXPIRED → CONFIRMED', 'Expiry worker hủy booking đã CONFIRMED'],
  'Xử lý callback cho ghế đã giữ': ['Mọi CAS thất bại đều tạo refund', 'Trả vé trước commit booking'],
  'Approve có quyền và chống ghi đè': ['Tin role manager do client truyền', 'Commit APPROVED rồi bổ sung audit sau'],
  'Vai trò và nguyên tắc bốn mắt': ['Creator tự duyệt khi có role manager', 'Kiểm toán viên thay đổi quyết định đã duyệt'],
  'Quyết định khác với thực thi': ['PSP lỗi: APPROVED → REJECTED', 'Retry PSP tạo một quyết định mới'],
  'Một request approve hoàn chỉnh': ['CAS thất bại: approve lại với version mới', 'Commit decision trước khi ghi audit'],
  'Từ HTTP 202 đến chunk commit': ['Trả 202 trước khi tạo job bền vững', 'ACK job ngay khi chunk đầu tiên commit'],
  'Mục tiêu import và báo cáo lỗi': ['Tiếp tục job bằng tệp mới cùng job_id', 'Ops sửa trực tiếp nội dung tệp đã seal'],
  'Job lỗi hạ tầng khác với lỗi dữ liệu': ['Một dòng sai: đánh dấu FAILED toàn job', 'Resume: đặt checkpoint và counters về 0'],
  'Một chunk xử lý đúng một lần về hiệu ứng': ['Cộng counters trước khi commit dữ liệu', 'Trả chunk thành công sau lỗi commit'],
};
const stableActionHash = (value: string): number => {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
  return hash >>> 0;
};
export function exercise(kind: DiagramKind, title: string, goal: string, nodeSpecs: NodeSpec[], steps: Step[], branches: { id: string; label: string }[], walkthrough: string[], reviewPrompts: string[], extra: Criterion[] = [], alternativeLabels?: [string, string]): Exercise {
  const nodes: DiagramNode[] = nodeSpecs.map(([id, label, role]) => ({ id, label, role }));
  const defaultRelation: Relation = kind === 'sequence' ? 'sync' : kind === 'usecase' ? 'association' : kind === 'state' ? 'transition' : 'flow';
  const edges = steps.map(([from, to, action, , relation, branch], index) => ({ id: `ref-${index + 1}`, from, to, action, relation: relation ?? defaultRelation, branch: branch ?? 'main' }));
  const criteria: Criterion[] = steps.map(([from, to, action, label, relation, branch, why], index) => ({
    id: `link-${index + 1}`, title: label, weight: 2,
    explanation: why ?? `Cần thể hiện “${label}” từ ${nodes.find(n => n.id === from)?.label} đến ${nodes.find(n => n.id === to)?.label}, đúng loại quan hệ và nhánh.`,
    rule: { type: 'edge', from, to, action, relation: relation ?? defaultRelation, branch: branch ?? 'main' },
  }));
  const actions = [
    ...steps.map(([, , id, label]) => ({ id, label })),
    ...(alternativeLabels ?? ALTERNATIVE_ACTIONS[title] ?? []).map((label, index) => ({ id: `alternative-${index + 1}`, label })),
  ].filter((a, i, all) => all.findIndex(b => b.id === a.id) === i)
    .sort((a, b) => stableActionHash(`${title}:${a.id}`) - stableActionHash(`${title}:${b.id}`) || a.id.localeCompare(b.id));
  return { kind, title, goal, nodes, actions,
    branches: [{ id: 'main', label: 'Luồng chính' }, ...branches],
    relations: kind === 'sequence' ? ['sync', 'async', 'return'] : kind === 'usecase' ? ['association', 'include', 'extend'] : [defaultRelation],
    criteria: [...criteria, ...extra, ...actions.filter((a) => a.id.startsWith('alternative-')).map((a): Criterion => ({
      id: `exclude-${a.id}`, title: `Không dùng: ${a.label}`, weight: 1,
      explanation: `“${a.label}” mâu thuẫn với ràng buộc của hồ sơ. Loại bỏ hành động này và ghi cách xử lý an toàn trong sổ phân tích.`,
      rule: { type: 'absent-action', action: a.id },
    }))], reference: { nodes: nodes.map(n => n.id), edges },
    starter: { nodes: nodes.slice(0, 2).map(n => n.id), edges: [] }, walkthrough, reviewPrompts };
}
export const order = (id: string, first: string, then: string, title: string, explanation: string, branch = 'main'): Criterion => ({ id, title, explanation, weight: 2, rule: { type: 'order', first, then, branch } });
export const absent = (id: string, from: string, to: string, title: string, explanation: string): Criterion => ({ id, title, explanation, weight: 2, rule: { type: 'absent', from, to } });
