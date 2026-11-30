import { PHASES } from '../lessons/track';
import { ITEMS_A } from './items-a';
import { ITEMS_B } from './items-b';
import { ITEMS_C } from './items-c';
import { ITEMS_D } from './items-d';
import type { PracticeItem } from './types';

export type { PracticeItem, ChoiceItem, OpenItem } from './types';

/** Toàn bộ mục luyện tập, theo thứ tự chặng của lộ trình. */
export const ITEMS: PracticeItem[] = (() => {
  const all = [...ITEMS_A, ...ITEMS_B, ...ITEMS_C, ...ITEMS_D];
  const order = new Map(PHASES.map((p, i) => [p.key, i]));
  return all
    .map((it, i) => ({ it, i }))
    .sort((a, b) => (order.get(a.it.phase) ?? 999) - (order.get(b.it.phase) ?? 999) || a.i - b.i)
    .map((x) => x.it);
})();

const BY_ID = new Map(ITEMS.map((it) => [it.id, it]));
export const itemById = (id: string) => BY_ID.get(id);
export const phaseItems = (phaseKey: string) => ITEMS.filter((it) => it.phase === phaseKey);
export const lessonItems = (lessonId: string) => ITEMS.filter((it) => it.lesson === lessonId);
