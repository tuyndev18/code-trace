export type DiagramKind = 'sequence' | 'usecase' | 'state' | 'activity';
export type Relation = 'sync' | 'async' | 'return' | 'association' | 'include' | 'extend' | 'transition' | 'flow';
export interface DiagramNode { id: string; label: string; role?: string }
export interface Action { id: string; label: string }
export interface DiagramEdge { id: string; from: string; to: string; action: string; relation: Relation; branch: string }
export interface DiagramDocument { nodes: string[]; edges: DiagramEdge[] }
export type CriterionRule =
  | { type: 'node'; node: string }
  | { type: 'edge'; from: string; to: string; action?: string; relation?: Relation; branch?: string }
  | { type: 'order'; first: string; then: string; branch?: string }
  | { type: 'absent-action'; action: string }
  | { type: 'absent'; from: string; to: string; action?: string; relation?: Relation; branch?: string };
export interface Criterion { id: string; title: string; explanation: string; weight: number; rule: CriterionRule }
export interface Exercise {
  kind: DiagramKind; title: string; goal: string; nodes: DiagramNode[]; actions: Action[];
  branches: { id: string; label: string }[]; relations: Relation[]; criteria: Criterion[];
  reference: DiagramDocument; starter: DiagramDocument; walkthrough: string[]; reviewPrompts: string[];
}
export interface AnalysisCase {
  familyId?: string;
  id: string; title: string; domain: string; level: 'Middle' | 'Senior'; minutes: number;
  summary: string; context: string; artifacts: { id: string; title: string; body: string }[];
  constraints: string[]; exercises: Exercise[];
}
