import { api } from '../engine/auth';
import type { InputValues } from '../engine/types';

export type SkillState = 'unknown' | 'learning' | 'needs-review' | 'strong';
export interface Skill {
  id: string; title: string; icon: string; outcome: string; state: SkillState; reason: string;
  evidence: { viewed: number; tried: number; correct: number; needsReview: number; due: number; verifiedLabs: number; nativeVerified: number };
  next: { title: string; href: string; lessonId: string } | null;
  workshop: { title: string; href: string } | null;
  reviewHref: string;
}
export interface Preferences { timezone: string; weeklyMinutes: number; selectedStory: string | null }
export interface Chapter { lab: string; title: string; task: string; state: 'complete' | 'ready' | 'locked'; href: string }
export interface Story {
  id: string; title: string; subtitle: string; icon: string; prerequisites: string[]; missing: string[];
  locked: boolean; startedAt: string | null; completed: number; chapters: Chapter[]; next: Chapter | null;
}
export interface WeekCounts { start: string; end: string; lessons: number; reviewActivities: number; verifiedLabs: number; activeDays: number }
export interface LearningOverview {
  preferences: Preferences; skills: Skill[]; stories: Story[];
  week: { today: string; current: WeekCounts; previous: WeekCounts; timezone: string; comparison: string; inactivityDays: number | null };
  comeback: { active: boolean; inactivityDays: number | null; title: string; minutes: number; session: { kind: string; title: string; minutes: number; href: string }[] };
  focus: { title: string; reason: string; href: string };
}
export interface TutorReply {
  source: string; lessonId: string; title: string; mode: string; frameIndex: number; contextNote: string;
  explanation: string; hint: string; question: { id: string; prompt: string; needsReview: boolean } | null;
  inputs: { label: string; value: string }[]; actions: { title: string; href: string }[]; grounding: string;
}
const root = '/api/me/learning';
export const getLearning = () => api<LearningOverview>(`${root}/overview`);
export const saveLearningPreferences = (body: Pick<Preferences, 'timezone' | 'weeklyMinutes'>) => api<Preferences>(`${root}/preferences`, { method: 'PUT', body });
export const startStory = (id: string) => api<Story>(`${root}/stories/${encodeURIComponent(id)}/start`, { method: 'POST', body: {} });
export type TutorMode = 'explain' | 'hint' | 'check' | 'tradeoff';
export const askTutor = (body: { lessonId: string; frameIndex: number; inputs: InputValues; mode: TutorMode }) => api<TutorReply>(`${root}/tutor`, { method: 'POST', body });
