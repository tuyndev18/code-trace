import { Box, Html, Label, MiniTable, Stage, Wire } from '../viz/primitives';
import type { Tone } from '../engine/types';
import type { LabLesson, TraceFrame, TraceNode } from './types';

const toneFor = (tone?: TraceNode['tone']): Tone => tone === 'active' ? 'kernel' : tone === 'done' ? 'ok' : tone === 'danger' ? 'danger' : tone === 'muted' ? 'hw' : 'app';
const nodeWidth = (label: string, memory: boolean) => Math.max(memory ? 70 : 38, Math.min(250, label.length * 9 + 22));

/** The same Stage, Box, Wire, Label and MiniTable used by existing lessons. */
export function LabScene({ lesson, frame, compact = false }: { lesson: Pick<LabLesson, 'kind' | 'title'>; frame: TraceFrame; compact?: boolean }) {
  const graph = Boolean(frame.nodes?.length);
  const matrix = Boolean(frame.matrix?.length);
  const values = frame.values ?? [];
  const primary = graph || matrix || values.length > 0;
  const maximum = Math.max(1, ...values.map(value => Math.abs(Number(value)) || 0));
  const memory = lesson.kind === 'memory' || lesson.kind === 'states';
  const nodeHeight = memory ? 44 : 30;
  const rowTop = primary ? 390 : 80;
  return <Stage label={`${lesson.title}: ${frame.title}`}>
    <Label x={24} y={30} size={20}>{lesson.title}</Label>
    {graph && <g transform="translate(90 30)">
      {frame.edges?.map((edge, index) => {
        const from = frame.nodes!.find(node => node.id === edge.from), to = frame.nodes!.find(node => node.id === edge.to);
        if (!from || !to) return null;
        const directed = edge.directed || memory;
        const dx = to.x - from.x, dy = to.y - from.y;
        const ratio = Math.min(dx ? nodeWidth(to.label, memory) / 2 / Math.abs(dx) : Infinity, dy ? (nodeHeight / 2 + 3) / Math.abs(dy) : Infinity);
        const tone: Tone = edge.active ? 'kernel' : 'muted';
        if (from.id === to.id) return <g key={index} className={`wire tone-${tone}`}><path d={`M${from.x - 12},${from.y - nodeHeight / 2} C${from.x - 65},${from.y - 80} ${from.x + 65},${from.y - 80} ${from.x + 12},${from.y - nodeHeight / 2}`} markerEnd={directed ? `url(#arrow-${tone})` : undefined} /><Label x={from.x} y={from.y - 65} anchor="middle" size={13} tone={tone}>{edge.label}</Label></g>;
        const reverse = frame.edges?.some(other => other.from === edge.to && other.to === edge.from);
        return <Wire key={index} from={[from.x, from.y]} to={[to.x - (directed ? dx * ratio : 0), to.y - (directed ? dy * ratio : 0)]} tone={tone} arrow={directed ? 'end' : 'none'} label={edge.label} bend={reverse ? 30 : 0} active={edge.active} />;
      })}
      {frame.nodes!.map(node => <Box key={node.id} x={node.x - nodeWidth(node.label, memory) / 2} y={node.y - nodeHeight / 2} w={nodeWidth(node.label, memory)} h={nodeHeight} tone={toneFor(node.tone)} active={node.tone === 'active'}><Label x={nodeWidth(node.label, memory) / 2} y={nodeHeight / 2 + 5} anchor="middle" size={memory ? 17 : 16}>{node.label}</Label></Box>)}
    </g>}
    {matrix && !graph && (() => {
      const rows = frame.matrix!, cols = Math.max(...rows.map(row => row.length));
      const w = Math.min(52, 860 / Math.max(1, cols)), h = Math.min(38, 310 / rows.length);
      const left = (960 - cols * w) / 2;
      return <g>{rows.map((row, y) => row.map((cell, x) => <Box key={`${y}-${x}`} x={left + x * w} y={60 + y * h} w={w - 3} h={h - 3} tone={frame.cells?.some(([r, c]) => r === y && c === x) ? 'kernel' : 'app'}><Label x={(w - 3) / 2} y={(h - 3) / 2 + 5} anchor="middle" size={Math.min(17, h * .65)} mono>{cell}</Label></Box>))}</g>;
    })()}
    {!graph && !matrix && values.length > 0 && (lesson.kind === 'stack'
      ? <g>{values.map((value, i) => {
        const h = Math.min(40, 290 / values.length);
        return <Box key={i} x={270} y={350 - (i + 1) * h} w={420} h={h - 4} tone={frame.active?.includes(i) ? 'kernel' : 'dns'}><Label x={210} y={h / 2 + 3} anchor="middle" size={Math.min(18, h * .7)}>{value}</Label></Box>;
      })}</g>
      : <g>{values.map((value, i) => {
        const w = Math.min(70, 880 / values.length), left = (960 - values.length * w) / 2;
        const height = lesson.kind === 'bars' ? 35 + (Math.abs(Number(value)) || 0) / maximum * 200 : 48;
        const y = lesson.kind === 'bars' ? 315 - height : 170;
        const tone: Tone = frame.active?.includes(i) ? 'kernel' : frame.done?.includes(i) ? 'ok' : 'app';
        return <g key={i}><Box x={left + i * w} y={y} w={w - 7} h={height} tone={tone} dim={frame.discarded?.includes(i)}><Label x={(w - 7) / 2} y={lesson.kind === 'bars' ? height - 12 : 30} anchor="middle" size={17} mono>{value}</Label></Box><Label x={left + i * w + (w - 7) / 2} y={y + height + 22} anchor="middle" tone="muted" size={12} mono>{i}</Label><Label x={left + i * w + (w - 7) / 2} y={y + height + 44} anchor="middle" tone="dns" size={12} mono>{Object.entries(frame.pointers ?? {}).filter(([, position]) => position === i).map(([name]) => name).join(', ')}</Label></g>;
      })}</g>)}
    {Boolean(frame.rows?.length) && (!compact || !primary) && <Html x={24} y={rowTop} w={graph && matrix ? 445 : 912} h={primary ? 118 : 400}><div style={{ height: '100%', overflow: 'auto' }}><MiniTable head={['Trạng thái', 'Giá trị']} rows={frame.rows!.map(row => [row.label, <span>{row.values.map((value, i) => <span key={i} style={row.active?.includes(i) ? { color: 'var(--c-kernel)', fontWeight: 700 } : undefined}>{i > 0 ? ' · ' : ''}{String(value)}</span>)}</span>])} highlight={frame.rows!.flatMap((row, i) => row.active?.length ? [i] : [])} tone="app" /></div></Html>}
    {graph && matrix && !compact && <Html x={490} y={390} w={445} h={118}><div style={{ height: '100%', overflow: 'auto' }}><MiniTable title="Ma trận kề" head={frame.matrix![0].map((_, index) => String(index))} rows={frame.matrix!} tone="net" /></div></Html>}
    {!primary && !frame.rows?.length && <Label x={480} y={260} anchor="middle" size={24} tone="muted">{frame.title}</Label>}
  </Stage>;
}
