import { APPLIED_CASES, appliedPhaseKey } from '../lessons/applied';
import type { PracticeItem } from './types';

/** Six case-specific checks: decision, evidence, causal plan, arithmetic, code review, design defense. */
export const ITEMS_APPLIED: PracticeItem[] = APPLIED_CASES.flatMap(c => {
  const phase = appliedPhaseKey(c.level, c.group);
  const base = { phase, lesson: c.id, origin: 'case' as const, tags: [c.level, c.group] };
  const id = (kind: string) => `${phase}.${c.id}-${kind}`;
  // Rotate authoring positions as well as letting the UI shuffle options.
  const strategies = c.strategies.map((st, i) => ({
    text: st.name,
    ...(i === c.recommended ? { correct: true as const } : {}),
    why: `${st.mechanism} ${st.tradeoff}`,
  }));
  const offset = c.order % strategies.length;
  const options = [...strategies.slice(offset), ...strategies.slice(0, offset)];
  return [
    { ...base, id: id('decision'), kind: 'tradeoff',
      prompt: `${c.context} ${c.assumptions.slice(0, 2).join(' ')} Ưu tiên giữ bất biến: “${c.invariant}”. Chọn phương án phù hợp với các ràng buộc này.`, options },
    { ...base, id: id('evidence'), kind: 'multi', prompt: `Đối với ca “${c.title}”, nhận định nào đúng?`,
      options: c.signals.map(s => ({ text: s.text, ...(s.correct ? { correct: true as const } : {}), why: s.why })) },
    { ...base, id: id('review'), kind: 'review', ...c.review },
    { ...base, id: id('plan'), kind: 'order', prompt: `Xếp các mốc có quan hệ phụ thuộc khi thực hiện runbook ca “${c.title}”.`,
      steps: [
        `Thu thập bằng chứng và xác nhận nguyên nhân: ${c.diagnosis}`,
        `Từ chẩn đoán đã xác nhận, chọn phương án và chốt điều kiện dừng trước thay đổi: ${c.rollback}`,
        `Thực hiện thay đổi theo runbook: ${c.runbook[1].note}`,
        `Sau thay đổi, kiểm chứng kết quả: ${c.verification[0]}`,
      ], explain: 'Bằng chứng xác định đúng ca; điều kiện dừng phải sẵn sàng trước thay đổi; kết quả chỉ được chấp nhận sau kiểm chứng. Các lệnh độc lập trong mỗi mốc có thể chạy song song.' },
    { ...base, id: id('estimate'), kind: 'estimate', ...c.estimate },
    { ...base, id: id('defense'), kind: 'open', prompt: `Bảo vệ lựa chọn trong ca “${c.title}”. Điều gì thay đổi khi xảy ra: ${c.fault}?`,
      answer: `${c.diagnosis} Phương án đề xuất: ${c.strategies[c.recommended].mechanism} Đánh đổi: ${c.strategies[c.recommended].tradeoff} Kiểm chứng: ${c.verification.join(' ')} ${c.rollback}`,
      points: [c.invariant, c.diagnosis, c.strategies[c.recommended].tradeoff, c.verification[0], c.rollback] },
  ] satisfies PracticeItem[];
});
