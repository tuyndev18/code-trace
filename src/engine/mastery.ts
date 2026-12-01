import { useMemo } from 'react';
import { ALL_ITEMS as ITEMS } from '../practice';
import { usePractice, type PState } from './me';

/**
 * Hai mức tiến độ của một bài:
 *  - "Đã xem" (progress.ts): xem hết mô phỏng.
 *  - "Đã nắm": mọi câu luyện tập gắn với bài đều đang ở trạng thái làm đúng (lần làm gần nhất đúng hoàn toàn).
 *    Làm sai lại một câu khi ôn thì bài rơi về "đã xem" cho tới khi làm đúng lại.
 * Chỉ tính được khi đăng nhập (kết quả luyện tập lưu trên server).
 */
const BY_LESSON = (() => {
  const m = new Map<string, string[]>();
  for (const it of ITEMS) if (it.lesson && !it.moduleOnly) m.set(it.lesson, [...(m.get(it.lesson) ?? []), it.id]);
  return m;
})();

/** Các câu luyện tập của một bài. */
export const lessonItemIds = (lessonId: string) => BY_LESSON.get(lessonId) ?? [];

export function masteredSet(state: Map<string, Pick<PState, 'result'>>): Set<string> {
  const out = new Set<string>();
  for (const [lessonId, ids] of BY_LESSON) if (ids.every((id) => state.get(id)?.result === 2)) out.add(lessonId);
  return out;
}

/** Tập id bài "đã nắm" của người học hiện tại (rỗng khi chưa đăng nhập). */
export function useMastered(): Set<string> {
  const state = usePractice();
  return useMemo(() => masteredSet(state), [state]);
}

/** Số câu đã làm đúng / tổng số câu của một bài. */
export function lessonScore(lessonId: string, state: Map<string, Pick<PState, 'result'>>) {
  const ids = lessonItemIds(lessonId);
  return { ok: ids.filter((id) => state.get(id)?.result === 2).length, total: ids.length };
}
