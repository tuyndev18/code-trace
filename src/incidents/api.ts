import type { ExperimentResult } from '../challenges/model.mjs';
export interface IncidentCase { id: string; title: string; topic: string; level: string; minutes: number; system: string; alert: string; invariant: string; completed?: boolean; target: { load: number; p95: number; budget: number; errors: number; headroom: number } }
export interface IncidentCatalog { cases: IncidentCase[]; history: { id: string; incidentId: string; revision: number; updatedAt: string; completedAt: string | null }[]; recommended: { incidentId: string; runId?: string; reason: string } }
export interface IncidentRun {
  id: string; revision: number; incident: IncidentCase; createdAt: string; updatedAt: string; completedAt: string | null;
  tools: { id: string; title: string; kind: string; minutes: number }[];
  causes: { id: string; label: string }[]; notes: string; diagnosed: boolean;
  probes: { id: string; openedAt: string; title: string; text: string; metrics?: { label: string; value: string }[] }[];
  diagnoses: { id: string; causeId: string; evidenceIds: string[]; reasoning: string; accepted: boolean; feedback: string; at: string }[];
  fixes: { id: string; label: string; benefit: string; tradeoff: string }[]; safety: { id: string; label: string }[];
  experiments: { id: string; approachId: string; safetyId: string; safetyPassed: boolean; prediction: string; at: string; passed: boolean; feedback: string; label: string; result: ExperimentResult }[];
  simulation: { challengeId: string; baseline: ExperimentResult } | null; elapsedMinutes: number;
  report: { text: string; explanation: string; experimentId: string; lessonIds: string[] } | null;
}
export async function incidentApi<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/me/incidents${path}`, { credentials: 'same-origin', method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', 'X-CodeTrace': '1' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  if (!res.ok || data === null) throw Object.assign(new Error(data?.error ?? 'Chưa kết nối được phòng điều tra. Hãy thử tải lại.'), { status: res.status });
  return data;
}
