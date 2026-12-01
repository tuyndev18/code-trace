import type { ReactNode } from 'react';
import type { Tone } from '../engine/types';
import { Box, Label, Stage, Wire } from '../viz/primitives';
import { defaultsFor } from './types';
import type { Cell, LabLesson, TraceFrame, TraceNode } from './types';

// A preview is a deliberately small drawing of real default data. It never
// scales the 960×540 lesson scene down or carries its headings into the list.
const snapshots = new WeakMap<LabLesson, TraceFrame>();
function representative(lesson: LabLesson): TraceFrame {
  const cached = snapshots.get(lesson);
  if (cached) return cached;
  const frames = lesson.build(defaultsFor(lesson));
  let selected = frames[Math.floor(frames.length / 2)], best = -Infinity;
  for (const [index, frame] of frames.entries()) {
    const graph = Math.min(frame.nodes?.length ?? 0, 5) * 2 + Math.min(frame.edges?.length ?? 0, 6);
    const matrix = frame.matrix?.length ? Math.min(frame.matrix.length, 4) + Math.min(frame.matrix[0]?.length ?? 0, 5) : 0;
    const rows = Math.min(frame.rows?.filter(row => row.values.length).length ?? 0, 3) * 2;
    const active = Math.min(frame.active?.length ?? 0, 2) + Math.min(frame.cells?.length ?? 0, 1) + Number(frame.nodes?.some(node => node.tone === 'active'));
    const shared = lesson.kind === 'memory' && frame.edges?.some(edge => frame.edges!.filter(other => other.to === edge.to).length > 1) ? 10 : 0;
    const score = Math.max(graph, matrix, Math.min(frame.values?.length ?? 0, 6), rows) + active + shared + 1 - Math.abs(index / Math.max(frames.length - 1, 1) - .55);
    if (score > best) { selected = frame; best = score; }
  }
  if (lesson.id === 'huffman-coding') selected = frames[frames.length - 1];
  snapshots.set(lesson, selected);
  return selected;
}

const short = (value: Cell, length = 3) => {
  const text = String(value), chars = Array.from(text);
  return chars.length > length ? `${chars.slice(0, length - 1).join('')}…` : text;
};
const nodeTone = (node: TraceNode): Tone => node.tone === 'active' ? 'kernel' : node.tone === 'done' ? 'ok' : node.tone === 'danger' ? 'danger' : 'app';
function cell(x: number, y: number, value: Cell, tone: Tone = 'app', w = 23, h = 23): ReactNode {
  const text = short(value, w >= 34 ? 5 : 3);
  return <g key={`${x}:${y}`}><Box x={x} y={y} w={w} h={h} rx={4} tone={tone} /><Label x={x + w / 2} y={y + h / 2 + 4.5} anchor="middle" size={text.length > 2 ? 12 : 14} mono>{text}</Label></g>;
}
function windowStart(length: number, focus: number, count: number) {
  return Math.max(0, Math.min(Math.max(0, length - count), focus - 1));
}

function arrayPicture(frame: TraceFrame) {
  const values = frame.values ?? frame.rows?.find(row => row.values.length)?.values ?? [];
  const count = Math.min(4, values.length), start = windowStart(values.length, frame.active?.[0] ?? 0, count);
  const left = (120 - count * 26 + 3) / 2;
  return <>
    {values.slice(start, start + count).map((value, offset) => {
      const index = start + offset, x = left + offset * 26;
      const tone = frame.active?.includes(index) ? 'kernel' : frame.done?.includes(index) ? 'ok' : 'app';
      return <g key={index}>{cell(x, 25, value, tone)}{frame.active?.includes(index) && <Wire from={[x + 11.5, 9]} to={[x + 11.5, 22]} tone="kernel" arrow="end" />}</g>;
    })}
    {values.length > 4 && <Label x={60} y={65} anchor="middle" tone="muted" size={11}>…</Label>}
  </>;
}

function barPicture(frame: TraceFrame) {
  const values = (frame.values ?? []).slice(0, 5), max = Math.max(1, ...values.map(value => Math.abs(Number(value)) || 0));
  const left = (120 - values.length * 20 + 4) / 2;
  return <>{values.map((value, index) => {
    const height = 9 + (Math.abs(Number(value)) || 0) / max * 35, x = left + index * 20;
    return <g key={index}><Box x={x} y={61 - height} w={16} h={height} rx={3} tone={frame.active?.includes(index) ? 'kernel' : frame.done?.includes(index) ? 'ok' : 'app'} /><Label x={x + 8} y={56 - height} anchor="middle" size={12} mono>{short(value)}</Label></g>;
  })}<Wire from={[7, 63]} to={[114, 63]} /></>;
}

function stackPicture(frame: TraceFrame) {
  const values = (frame.values?.length ? frame.values : frame.rows?.[0]?.values ?? []).slice(-3).reverse();
  return <>{values.map((value, i) => {
    const label = String(value).replace(/factorial\((\d+)\)/, 'f($1)');
    return <g key={i}><Box x={25} y={7 + i * 19} w={62} h={17} rx={4} tone={i === 0 ? 'kernel' : 'dns'} /><Label x={56} y={20 + i * 19} anchor="middle" size={13} mono>{short(label, 6)}</Label></g>;
  })}<Wire from={[99, 61]} to={[99, 10]} tone="dns" arrow="end" /></>;
}

function matrixPicture(frame: TraceFrame) {
  const matrix = frame.matrix ?? [], full = matrix.length <= 4 && Math.max(...matrix.map(row => row.length)) <= 4;
  const rows = Math.min(full ? 4 : 3, matrix.length), cols = Math.min(4, Math.max(0, ...matrix.map(row => row.length)));
  const rowStart = full ? 0 : windowStart(matrix.length, frame.cells?.[0]?.[0] ?? 1, rows);
  const colStart = full ? 0 : windowStart(Math.max(...matrix.map(row => row.length)), frame.cells?.[0]?.[1] ?? 1, cols);
  const w = Math.min(23, 108 / Math.max(cols, 1)), h = Math.min(20, 64 / Math.max(rows, 1)), left = (120 - cols * w) / 2, top = (72 - rows * h) / 2;
  return <>{matrix.slice(rowStart, rowStart + rows).map((row, y) => row.slice(colStart, colStart + cols).map((value, x) => {
    const tone: Tone = frame.cells?.some(([r, c]) => r === rowStart + y && c === colStart + x) ? 'kernel' : value === '♛' || value === '★' || value === '✓' ? 'ok' : value === '■' ? 'hw' : 'app';
    return <g key={`${x}:${y}`}>{cell(left + x * w, top + y * h, value, tone, w - 2, h - 2)}</g>;
  }))}</>;
}

function memoryPicture(frame: TraceFrame) {
  const target = frame.nodes?.find(node => (frame.edges?.filter(edge => edge.to === node.id).length ?? 0) > 1);
  const incoming = frame.edges?.filter(edge => edge.to === target?.id).slice(0, 2) ?? [];
  return <>{incoming.map((edge, i) => {
    const label = edge.from === 'current' ? 'cur' : short(edge.from, 5), y = 8 + i * 36;
    return <g key={edge.from}><Wire from={[44, y + 10]} to={[80, 36]} tone={edge.active ? 'kernel' : 'app'} arrow="end" /><Box x={4} y={y} w={40} h={20} rx={4} tone="app" /><Label x={24} y={y + 14} anchor="middle" size={12} mono>{label}</Label></g>;
  })}{cell(82, 25, target?.id ?? '#1', 'ok', 33, 23)}</>;
}

function listPicture(lesson: LabLesson, frame: TraceFrame) {
  const nodes = frame.nodes?.slice(0, 3) ?? [], doubly = lesson.id === 'doubly-linked-lists';
  return <>{nodes.map((node, i) => <g key={node.id}>{i < nodes.length - 1 && <Wire from={[34 + i * 39, 36]} to={[47 + i * 39, 36]} tone="app" arrow={doubly ? 'both' : 'end'} />}{cell(10 + i * 39, 25, node.label.split(' ')[0], nodeTone(node), 24, 23)}</g>)}{lesson.id === 'circular-linked-lists' && nodes.length > 1 && <><Wire from={[100, 49]} to={[100, 62]} tone="app" /><Wire from={[100, 62]} to={[22, 62]} tone="app" /><Wire from={[22, 62]} to={[22, 49]} tone="app" arrow="end" /></>}</>;
}

function graphPicture(lesson: LabLesson, frame: TraceFrame) {
  const all = frame.nodes ?? [];
  const first = lesson.id === 'trie' ? all.find(node => node.id === 'root') : lesson.id === 'huffman-coding' ? all.find(node => !frame.edges?.some(edge => edge.to === node.id)) : all[0];
  const chosen: TraceNode[] = first ? [first] : [];
  // Select a connected four-node portion, then retain the real spatial ordering.
  for (let cursor = 0; cursor < chosen.length && chosen.length < 4; cursor++) {
    for (const edge of frame.edges ?? []) {
      const id = edge.from === chosen[cursor].id ? edge.to : edge.to === chosen[cursor].id ? edge.from : undefined;
      const next = id && all.find(node => node.id === id);
      if (next && !chosen.includes(next)) chosen.push(next);
      if (chosen.length === 4) break;
    }
  }
  for (const node of all) { if (chosen.length === 4) break; if (!chosen.includes(node)) chosen.push(node); }
  const minX = Math.min(...chosen.map(node => node.x)), maxX = Math.max(...chosen.map(node => node.x)), minY = Math.min(...chosen.map(node => node.y)), maxY = Math.max(...chosen.map(node => node.y));
  const points = new Map(chosen.map(node => [node.id, { x: minX === maxX ? 60 : 16 + (node.x - minX) / (maxX - minX) * 88, y: minY === maxY ? 36 : 13 + (node.y - minY) / (maxY - minY) * 46 }]));
  return <>{frame.edges?.filter(edge => points.has(edge.from) && points.has(edge.to) && edge.from !== edge.to).map((edge, i) => {
    const from = points.get(edge.from)!, to = points.get(edge.to)!, dx = to.x - from.x, dy = to.y - from.y;
    const ratio = Math.min(dx ? 12 / Math.abs(dx) : Infinity, dy ? 11 / Math.abs(dy) : Infinity);
    return <Wire key={i} from={[from.x, from.y]} to={[to.x - dx * ratio, to.y - dy * ratio]} tone={edge.active ? 'kernel' : 'app'} arrow={edge.directed ? 'end' : 'none'} />;
  })}{chosen.map(node => {
    const point = points.get(node.id)!;
    const label = node.label.replace(/\s*[✓@].*$/, '').replace(/\s+/g, '').replace(/^Σ:/, '');
    return <g key={node.id}>{cell(point.x - 12, point.y - 10, label, nodeTone(node), 24, 20)}</g>;
  })}</>;
}

function statesPicture(frame: TraceFrame) {
  const positions: Record<string, [number, number]> = { locked: [23, 36], unlocked: [94, 15], alarm: [94, 57] };
  return <>{frame.edges?.filter(edge => edge.from !== edge.to).map((edge, i) => {
    const from = positions[edge.from], to = positions[edge.to];
    if (!from || !to) return null;
    const dx = to[0] - from[0], dy = to[1] - from[1], ratio = Math.min(17 / Math.abs(dx), 11 / Math.abs(dy));
    return <Wire key={i} from={from} to={[to[0] - dx * ratio, to[1] - dy * ratio]} tone={edge.active ? 'kernel' : 'app'} arrow="end" bend={4} />;
  })}{frame.nodes?.map(node => {
    const point = positions[node.id]; if (!point) return null;
    return <g key={node.id}>{cell(point[0] - 17, point[1] - 10, node.id === 'locked' ? 'khóa' : node.id === 'unlocked' ? 'mở' : 'lỗi', nodeTone(node), 34, 20)}</g>;
  })}</>;
}

function hashPicture(lesson: LabLesson, frame: TraceFrame) {
  const rows = frame.rows ?? [], chain = lesson.id === 'hash-table-chaining';
  const occupied = rows.findIndex(row => row.values.some(value => value !== '∅'));
  if (chain) {
    const row = [...rows].sort((a, b) => b.values.length - a.values.length)[0];
    return <>{cell(4, 24, row?.label.replace('h=', 'h') ?? 'h', 'dns', 24, 24)}{row?.values.slice(0, 3).map((value, i) => <g key={i}><Wire from={[28 + i * 29, 36]} to={[35 + i * 29, 36]} tone="app" arrow="end" />{cell(35 + i * 29, 25, value, 'app', 22, 23)}</g>)}</>;
  }
  const start = Math.max(0, Math.min(rows.length - 4, occupied));
  return <>{rows.slice(start, start + 4).map((row, i) => <g key={row.label}>{cell(9 + i * 26, 27, row.values[0] ?? '∅', row.values[0] === '∅' ? 'muted' : 'app')}<Label x={20 + i * 26} y={18} anchor="middle" size={11} mono>{start + i}</Label>{i < 3 && <Wire from={[23 + i * 26, 58]} to={[43 + i * 26, 58]} tone="kernel" arrow="end" />}</g>)}</>;
}

function tracePicture(frame: TraceFrame) {
  const total = frame.rows?.find(row => row.label === 'total')?.values[0] ?? 0;
  return <><Box x={4} y={7} w={76} h={58} rx={5} tone="app" /><Label x={12} y={24} size={12} mono>i &lt; n</Label><Box x={8} y={29} w={68} h={17} rx={3} tone="kernel" /><Label x={13} y={42} size={11} mono>total += i</Label><Label x={12} y={60} size={12} mono>i += 1</Label><Wire from={[81, 37]} to={[91, 37]} tone="kernel" arrow="end" />{cell(93, 26, total, 'ok', 23, 23)}</>;
}

function intervalPicture(frame: TraceFrame) {
  const intervals = frame.rows?.[0]?.values.slice(0, 3).map(value => String(value).match(/\d+/g)?.map(Number)).filter((value): value is number[] => Boolean(value && value.length > 1)) ?? [];
  const max = Math.max(1, ...intervals.map(interval => interval[1]));
  return <>{intervals.map(([start, end], i) => <g key={i}><Box x={8 + start / max * 60} y={10 + i * 18} w={Math.max(8, (end - start) / max * 60)} h={12} rx={3} tone={i === 0 ? 'ok' : 'app'} /><Label x={93} y={21 + i * 18} anchor="middle" size={12} mono>{start}–{end}</Label></g>)}<Wire from={[7, 66]} to={[72, 66]} tone="muted" /></>;
}

function tablePicture(lesson: LabLesson, frame: TraceFrame) {
  const bit = lesson.group === 'bit-manipulation';
  const rows = frame.rows?.filter(row => row.values.length).slice(0, bit ? 3 : 2) ?? [];
  if (!rows.length) return arrayPicture(frame);
  const suffix = lesson.id === 'suffix-array';
  if (suffix) return <>{frame.rows?.slice(0, 3).map((row, i) => <g key={row.label}><Box x={8} y={5 + i * 22} w={104} h={18} rx={4} tone={i === 1 ? 'kernel' : 'app'} /><Label x={15} y={19 + i * 22} size={13} mono>{`${row.label.split(' = ')[1] ?? i} | ${short(row.values[0], 6)}`}</Label></g>)}</>;
  return <>{rows.map((row, y) => {
    const count = Math.min(4, row.values.length), focus = row.active?.[0] ?? 0;
    const start = bit ? Math.max(0, row.values.length - 4) : windowStart(row.values.length, focus, count), top = bit ? 4 + y * 23 : 10 + y * 32, left = (120 - count * 26 + 3) / 2;
    return <g key={y}>{row.values.slice(start, start + count).map((value, x) => cell(left + x * 26, top, value, row.active?.includes(start + x) ? 'kernel' : y === rows.length - 1 ? 'dns' : 'app', 23, bit ? 19 : 23))}</g>;
  })}</>;
}

export function LabPreview({ lesson }: { lesson: LabLesson }) {
  const frame = representative(lesson);
  let picture: ReactNode;
  if (lesson.id === 'execution-trace') picture = tracePicture(frame);
  else if (lesson.kind === 'memory') picture = memoryPicture(frame);
  else if (lesson.kind === 'states') picture = statesPicture(frame);
  else if (lesson.id.endsWith('linked-lists')) picture = listPicture(lesson, frame);
  else if (lesson.id.startsWith('hash-table-')) picture = hashPicture(lesson, frame);
  else if (lesson.id === 'interval-scheduling') picture = intervalPicture(frame);
  else if (frame.nodes?.length) picture = graphPicture(lesson, frame);
  else if (frame.matrix?.length) picture = matrixPicture(frame);
  else if (lesson.kind === 'bars') picture = barPicture(frame);
  else if (lesson.kind === 'stack') picture = stackPicture(frame);
  else if (lesson.kind === 'table' || !frame.values?.length) picture = tablePicture(lesson, frame);
  else picture = arrayPicture(frame);
  return <span className="curriculum-preview" aria-hidden="true" data-preview-kind={lesson.kind}><Stage width={120} height={72} label={`${lesson.title}: ${frame.title}`}>{picture}</Stage></span>;
}
