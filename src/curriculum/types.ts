export type CurriculumTrack = 'algorithms' | 'foundations';
export type SceneKind = 'array' | 'bars' | 'graph' | 'table' | 'stack' | 'memory' | 'grid' | 'states' | 'text';
export type Cell = string | number;
export interface TraceNode { id: string; label: string; x: number; y: number; tone?: 'active' | 'done' | 'muted' | 'danger'; }
export interface TraceEdge { from: string; to: string; label?: string; active?: boolean; directed?: boolean; }
export interface TraceRow { label: string; values: Cell[]; active?: number[]; }
export interface TraceFrame {
  title: string;
  explanation: string;
  line: number;
  values?: Cell[];
  active?: number[];
  done?: number[];
  discarded?: number[];
  pointers?: Record<string, number>;
  nodes?: TraceNode[];
  edges?: TraceEdge[];
  rows?: TraceRow[];
  matrix?: Cell[][];
  cells?: [number, number][];
  stats?: Record<string, Cell>;
  result?: Cell | Cell[];
}
export interface LabInput {
  key: string;
  label: string;
  default: string;
  type?: 'text' | 'number' | 'select';
  options?: { value: string; label: string }[];
  hint?: string;
  min?: number;
  max?: number;
}
export interface LabLesson {
  id: string;
  track: CurriculumTrack;
  group: string;
  title: string;
  subtitle: string;
  summary: string;
  tags: string[];
  difficulty: 'Cơ bản' | 'Trung bình' | 'Nâng cao';
  minutes: number;
  kind: SceneKind;
  code: string;
  inputs: LabInput[];
  presets: { label: string; values: Record<string, string> }[];
  build: (input: Record<string, string>) => TraceFrame[];
  explain: { title: string; body: string }[];
  challenge: { question: string; options: string[]; answer: number; explanation: string };
}
export function defaultsFor(lesson: LabLesson): Record<string, string> {
  return Object.fromEntries(lesson.inputs.map(input => [input.key, input.default]));
}
/** Input limits keep a full trace readable and bound its execution cost. */
export function numbers(raw: string, max = 16): number[] {
  if (!raw.trim()) throw new Error('Nhập ít nhất một số.');
  const tokens = raw.trim().split(/[\s,;]+/);
  if (tokens.length > max) throw new Error(`Dùng tối đa ${max} số để quan sát rõ từng bước.`);
  const values = tokens.map(Number);
  if (values.some(value => !Number.isFinite(value) || !Number.isInteger(value) || Math.abs(value) > 999)) {
    throw new Error('Mỗi phần tử phải là số nguyên từ −999 đến 999.');
  }
  return values;
}
export function integer(raw: string, min: number, max: number, label = 'Giá trị'): number {
  const value = Number(raw);
  if (!raw.trim() || !Number.isInteger(value) || value < min || value > max) throw new Error(`${label} phải là số nguyên từ ${min} đến ${max}.`);
  return value;
}
export function textInput(raw: string, max = 24): string {
  if (!raw || raw.length > max) throw new Error(`Nhập chuỗi dài từ 1 đến ${max} ký tự.`);
  return raw;
}
