import { CHALLENGES } from './model.mjs';
import { NATIVE_GROUPS } from './native';
import { lessonById } from '../lessons';
import { LEVELS } from '../engine/types';

const rank = (level: string) => LEVELS.findIndex((l) => l.id === level);
const target = new Map(CHALLENGES.map((c) => {
  const related = NATIVE_GROUPS.find((g) => rank(g.level) >= rank(c.level) && c.lessonIds.some((id) => g.ids.includes(id)));
  const fallback = NATIVE_GROUPS.filter((g) => g.level === c.level).at(-1);
  return [c.id, (related ?? fallback ?? NATIVE_GROUPS.at(-1))!.key];
}));
export const CHALLENGE_GROUPS = NATIVE_GROUPS.map((g) => ({ ...g, cases: CHALLENGES.filter((c) => target.get(c.id) === g.key) }));
export const challengeNavigation = CHALLENGE_GROUPS.map((g) => ({ title: `${g.level} · ${g.title}`,
  ids: [...g.ids.map((id) => ({ id: `lab-${id}`, title: lessonById(id)?.title ?? id })), ...g.cases.map((c) => ({ id: c.id, title: c.title }))] }));
export const challengeEntries = challengeNavigation.flatMap((g) => g.ids);
export const groupForChallenge = (id: string) => CHALLENGE_GROUPS.find((g) => id.startsWith('lab-') ? g.ids.includes(id.slice(4)) : g.cases.some((c) => c.id === id));
export const nextChallengeId = (id: string) => challengeEntries[challengeEntries.findIndex((e) => e.id === id) + 1]?.id;
