import type { CodeFile } from '../../engine/types';

export interface CaseInputs {
  strategy: number;
  load: number;
  fault: boolean;
}
export interface CaseMetric {
  label: string;
  value: number;
  unit: string;
  /** Inclusive upper bound; omit for a metric that is context, not a pass/fail gate. */
  target?: number;
  /** Use a lower bound instead, e.g. coverage or throughput. */
  minimum?: boolean;
}
export interface CaseAssessment {
  metrics: [CaseMetric, CaseMetric, CaseMetric, CaseMetric];
  /** Whether the scenario's business invariant holds under the selected fault. */
  invariantHolds: boolean;
  outcome: string;
}
export interface AppliedCase {
  id: string;
  level: 'Middle' | 'Senior';
  /** Unique 1000..1099. */
  order: number;
  group: 'data' | 'services' | 'infra' | 'architecture';
  title: string;
  short: string;
  summary: string;
  context: string;
  invariant: string;
  /** Explicit numerical assumptions. All displayed estimates must follow these. */
  assumptions: string[];
  systems: [string, string, string, string];
  evidence: [
    { source: string; observation: string; interpretation: string },
    { source: string; observation: string; interpretation: string },
    { source: string; observation: string; interpretation: string },
  ];
  diagnosis: string;
  strategies: [
    { name: string; mechanism: string; tradeoff: string },
    { name: string; mechanism: string; tradeoff: string },
    { name: string; mechanism: string; tradeoff: string },
  ];
  /** Appropriate under the assumptions in the tradeoff practice question, not universally best. */
  recommended: 0 | 1 | 2;
  /** Operational SQL/shell/YAML/text; application code must supply all five language variants. */
  code: CodeFile[];
  /** Three causally ordered remediation steps, each with a valid code reference. */
  runbook: [
    { title: string; note: string; code: string },
    { title: string; note: string; code: string },
    { title: string; note: string; code: string },
  ];
  /** A concrete fault, not a generic 'server failed'. */
  fault: string;
  rollback: string;
  verification: [string, string, string];
  followUp: string;
  /** Pure deterministic calculation. load=1 means the explicitly stated baseline. */
  assess: (input: CaseInputs) => CaseAssessment;
  /** A standalone practical code review. Never annotate the answer in the displayed lines. */
  review: { prompt: string; lines: string[]; bugs: { line: number; why: string }[]; explain: string };
  estimate: { prompt: string; answer: number; unit: string; solution: string; tolerance?: number };
  /** Exactly four statements; two true, two false. */
  signals: [
    { text: string; correct: boolean; why: string },
    { text: string; correct: boolean; why: string },
    { text: string; correct: boolean; why: string },
    { text: string; correct: boolean; why: string },
  ];
  references: { title: string; url: string }[];
}

export const finite = (value: number) => {
  if (!Number.isFinite(value)) throw new Error('Case model produced a non-finite number');
  return Math.round(value * 100) / 100;
};

/** Fluid queue estimate, with explicitly provisioned processing capacity. */
export function queueEstimate(rate: number, capacity: number, seconds = 60, initial = 0) {
  const backlog = Math.max(0, initial + (rate - capacity) * seconds);
  return { backlog: finite(backlog), wait: finite(backlog / Math.max(capacity, 0.001)) };
}
