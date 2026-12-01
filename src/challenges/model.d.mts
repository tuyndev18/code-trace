export interface ChallengeControl { key: string; label: string; hint: string; options: { value: string; label: string }[] }
export interface Challenge {
  id: string; title: string; topic: string; level: string; minutes: number; description: string;
  lessonIds: string[]; load: number; transferLoad: number; budget: number; target: number;
  defaults: Record<string, string>; controls: ChallengeControl[]; hints: string[]; takeaway: string;
}
export interface ExperimentResult {
  load: number; capacity: number; p95: number; errors: number; cost: number;
  stages: { label: string; utilization: number }[]; detail: string[];
  checks: { label: string; ok: boolean }[]; passed: boolean;
  frames: SimulationFrame[]; completed: number; issued: number; failed: number; benefit: string; tradeoff: string;
  assumptions: { id: string; label: string; lanes: number; ms: number; repeat: number; chance?: number; afterMs?: number; lateMs?: number; heavyEvery?: number; heavyMs?: number; retry?: number; maxQueue?: number }[];
}
export interface SimulationFrame {
  time: number; issued: number; completed: number; failed: number; inFlight: number; p95: number;
  flows: { from: string; to: string; count: number }[];
  resources: { id: string; label: string; lanes: number; active: number; queued: number; entered: number; completed: number; rejected: number }[];
}
export interface Approach { label: string; config: Record<string, string>; benefit: string; tradeoff: string }
export function approachesFor(challenge: Challenge): Approach[];
export const CHALLENGES: Challenge[];
export function challengeById(id: string): Challenge | undefined;
export function validConfig(challenge: Challenge, config: unknown): config is Record<string, string>;
export function simulate(challenge: Challenge, config: Record<string, string>, variant?: string): ExperimentResult;
