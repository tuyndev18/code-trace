import { api } from '../engine/auth';
import type { ExperimentResult } from './model.mjs';

export interface Attempt {
  id: string; challengeId: string; variant: string; config: Record<string, string>;
  hypothesis: string; prediction: string; hints: number; result: ExperimentResult;
  reflection: string | null; createdAt: string; completedAt: string | null;
}
export interface ChallengeData {
  lessonProgress?: { lessonId: string; completedAt: string; dueDay: string; needsRecheck?: boolean }[];
  today: string;
  progress: { challengeId: string; attempts: number; solved: number; transferred: number; completedAt: string | null; dueDay: string | null }[];
  history: Attempt[];
}
export const getChallenges = (id?: string) => api<ChallengeData>(`/api/me/challenges${id ? `?challengeId=${encodeURIComponent(id)}` : '?summaryOnly=1'}`);
export const saveExperiment = (a: Attempt) => api<Attempt>(`/api/me/challenges/${a.challengeId}/attempts`, {
  method: 'POST', body: { id: a.id, variant: a.variant, config: a.config, hypothesis: a.hypothesis, prediction: a.prediction, hints: a.hints },
});
export const saveReflection = (a: Attempt, reflection: string) => api<Attempt>(`/api/me/challenges/${a.challengeId}/attempts/${a.id}/reflection`, { method: 'PUT', body: { reflection } });
