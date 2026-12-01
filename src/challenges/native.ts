import { LESSONS } from '../lessons';
import { PHASES } from '../lessons/track';
import { LEVELS } from '../engine/types';
import { lessonItems } from '../practice';

export const NATIVE_LESSONS = LESSONS.filter((l) => !l.draft);
export const nativeQuestions = (id: string) => {
  const all = lessonItems(id), objective = all.filter((q) => q.kind !== 'open');
  return (objective.length ? objective : all).slice(0, 4);
};
const seen = new Set<string>();
export const NATIVE_GROUPS = [
  ...PHASES.map((p) => ({ key: p.key, title: p.title, level: p.level, goal: p.outcome, ids: [...p.core, ...(p.extra ?? [])].filter((id) => {
    if (seen.has(id) || !NATIVE_LESSONS.some((l) => l.id === id)) return false;
    seen.add(id); return true;
  }) })),
  ...LEVELS.map((level) => ({ key: `extra-${level.id}`, title: `Thực hành mở rộng · ${level.id}`, level: level.id, goal: level.desc,
    ids: NATIVE_LESSONS.filter((l) => !seen.has(l.id) && l.level === level.id).map((l) => l.id) })),
].filter((g) => g.ids.length > 0).sort((a, b) => LEVELS.findIndex((l) => l.id === a.level) - LEVELS.findIndex((l) => l.id === b.level));
export const nativeOrder = NATIVE_GROUPS.flatMap((g) => g.ids);
