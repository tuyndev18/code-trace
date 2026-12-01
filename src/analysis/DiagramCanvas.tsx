import { useEffect, useId, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import type { DiagramDocument, DiagramEdge, DiagramNode, Exercise } from './types';

type Point = { x: number; y: number };
type Positions = Record<string, Point>;
type Bounds = { left: number; right: number; top: number; bottom: number };
type Shape = 'actor' | 'participant' | 'ellipse' | 'state' | 'activity' | 'decision' | 'initial' | 'final';
interface PlacedNode { node: DiagramNode; point: Point; width: number; height: number; shape: Shape; ghost: boolean }
interface PlacedEdge { edge: DiagramEdge; path: string; label: string; labelPoint: Point; arrow: 'open' | 'filled' | 'none'; dashed: boolean; ghost: boolean; y: number }
interface Model { width: number; height: number; nodes: PlacedNode[]; edges: PlacedEdge[]; frames: { y: number; height: number; label: string }[]; boundary?: Bounds }
export interface DiagramCanvasProps {
  exercise: Exercise; document: DiagramDocument; title?: string; positions?: Positions;
  onPositionsChange?: (positions: Positions) => void;
  onDocumentChange?: (document: DiagramDocument) => void;
  onConnect?: (from: string, to: string) => void;
  onSelectEdge?: (id: string) => void;
  selectedEdgeId?: string;
  highlightEdges?: string[]; highlightNodes?: string[]; ghostEdges?: DiagramEdge[];
  onDropNode?: (id: string, position: Point) => void;
  initialFit?: boolean;
}
type Drag = { type: 'node' | 'participant' | 'edge' | 'connect'; id: string; start: Point; original: Point; moved: boolean };

const ink = 'var(--text)', paper = 'var(--panel)', muted = 'var(--muted)', accent = 'var(--accent)';
const bad = 'var(--c-danger, #dc2626)', missing = 'var(--c-kernel, #d97706)';
const intersects = (a: Bounds, b: Bounds) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
const finitePoint = (p?: Point): p is Point => Boolean(p && Number.isFinite(p.x) && Number.isFinite(p.y));
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

function wrap(text: string, limit = 26): string[] {
  const lines: string[] = [];
  for (const word of text.split(/\s+/)) {
    const last = lines.length - 1;
    if (last >= 0 && lines[last].length + word.length + 1 <= limit) lines[last] += ` ${word}`;
    else lines.push(word);
  }
  return lines.length ? lines : [''];
}

function Label({ text, x, y, limit = 26, background = false, color = ink, size = 14, interactive = false }: {
  text: string; x: number; y: number; limit?: number; background?: boolean; color?: string; size?: number; interactive?: boolean;
}) {
  const lines = wrap(text, limit), width = Math.max(...lines.map((line) => line.length)) * size * .56 + 14;
  return <g className="al-svg-label" style={{ pointerEvents: interactive ? undefined : 'none' }}>
    {background && <rect x={x - width / 2} y={y - 14} width={width} height={lines.length * 18 + 3} rx={4} fill={paper} opacity={.96} />}
    <text x={x} y={y} fill={color} fontSize={size} textAnchor="middle">{lines.map((line, i) => <tspan key={i} x={x} dy={i ? 18 : 0}>{line}</tspan>)}</text>
  </g>;
}

function sequenceModel(exercise: Exercise, document: DiagramDocument, nodes: DiagramNode[], ghosts: DiagramEdge[]): Model {
  const lastId = nodes.at(-1)?.id;
  const rightSelfCall = [...document.edges, ...ghosts].some((edge) => edge.from === lastId && edge.to === lastId);
  const width = Math.max(1080, nodes.length * 208 + 90 + (rightSelfCall ? 90 : 0)), points = new Map(nodes.map((node, i) => [node.id, 120 + i * 208]));
  const actions = new Map(exercise.actions.map((item) => [item.id, item.label])), branches = new Map(exercise.branches.map((item) => [item.id, item.label]));
  const all = [...document.edges.map((edge) => ({ edge, ghost: false })), ...ghosts.map((edge) => ({ edge, ghost: true }))].filter(({ edge }) => points.has(edge.from) && points.has(edge.to));
  const frames: Model['frames'] = [], edges: PlacedEdge[] = [];
  let cursor = 142, lastBranch = '';
  for (const { edge, ghost } of all) {
    const branch = `${ghost ? 'ghost:' : ''}${edge.branch}`;
    if (lastBranch !== branch) {
      if (frames.length) frames[frames.length - 1].height = cursor - frames[frames.length - 1].y + 8;
      cursor += frames.length ? 24 : 0;
      frames.push({ y: cursor, height: 0, label: `${ghost ? 'Gợi ý còn thiếu · ' : ''}${branches.get(edge.branch) ?? edge.branch}` });
      cursor += 46; lastBranch = branch;
    }
    const from = points.get(edge.from)!, to = points.get(edge.to)!, label = `${edges.length + 1}. ${actions.get(edge.action) ?? edge.action}`;
    const y = cursor + wrap(label, 30).length * 18;
    edges.push({ edge, ghost, label, labelPoint: { x: from === to ? from + 115 : (from + to) / 2, y: cursor },
      path: from === to ? `M ${from} ${y} h 48 v 28 h -48` : `M ${from} ${y} H ${to}`,
      arrow: edge.relation === 'sync' ? 'filled' : 'open', dashed: ghost || edge.relation === 'return', y });
    cursor = y + (from === to ? 60 : 42);
  }
  if (frames.length) frames[frames.length - 1].height = cursor - frames[frames.length - 1].y + 8;
  return { width, height: Math.max(380, cursor + 35), frames, edges, nodes: nodes.map((node) => ({ node, point: { x: points.get(node.id)!, y: 64 }, width: 184, height: 80, shape: 'participant', ghost: !document.nodes.includes(node.id) })) };
}

function anchor(node: PlacedNode, target: Point): Point {
  const { point: p } = node, dx = target.x - p.x, dy = target.y - p.y;
  if (!dx && !dy) return { x: p.x + node.width / 2, y: p.y };
  const rx = node.width / 2 + 2, ry = node.height / 2 + 2;
  const factor = node.shape === 'ellipse' ? 1 / Math.sqrt(dx * dx / (rx * rx) + dy * dy / (ry * ry))
    : node.shape === 'decision' ? 1 / (Math.abs(dx) / rx + Math.abs(dy) / ry) : 1 / Math.max(Math.abs(dx) / rx, Math.abs(dy) / ry);
  return { x: p.x + dx * factor, y: p.y + dy * factor };
}

function graphModel(exercise: Exercise, document: DiagramDocument, nodes: DiagramNode[], positions: Positions, ghosts: DiagramEdge[]): Model {
  const usecase = exercise.kind === 'usecase', width = 1400;
  const actors = nodes.filter((node) => node.role === 'actor'), cases = nodes.filter((node) => node.role !== 'actor');
  const rows = Math.ceil((usecase ? cases.length : nodes.length) / (usecase ? 2 : 3));
  const height = Math.max(680, rows * 240 + 150, usecase ? actors.length * 210 + 140 : 0,
    ...Object.values(positions).filter(finitePoint).map((p) => p.y + 140));
  const placed: PlacedNode[] = nodes.map((node, i) => {
    const actor = usecase && node.role === 'actor', idx = usecase ? (actor ? actors : cases).findIndex((item) => item.id === node.id) : i;
    const row = Math.floor(idx / (usecase ? 2 : 3)), column = idx % (usecase ? 2 : 3), raw = positions[node.id];
    let point = finitePoint(raw) ? raw : actor ? { x: 120, y: 140 + idx * 210 }
      : usecase ? { x: 520 + column * 510, y: 150 + row * 240 }
      : { x: 170 + (row % 2 ? 2 - column : column) * 450, y: 140 + row * 240 };
    point = { x: clamp(point.x, actor ? 65 : usecase ? 410 : 100, actor ? 185 : width - 140), y: clamp(point.y, 110, height - 100) };
    const shape: Shape = actor ? 'actor' : usecase ? 'ellipse' : node.role === 'initial' || node.role === 'final' || node.role === 'decision' ? node.role : exercise.kind === 'activity' ? 'activity' : 'state';
    return { node, point, width: shape === 'actor' ? 64 : shape === 'initial' || shape === 'final' ? 32 : shape === 'decision' ? 124 : usecase ? 250 : 216,
      height: shape === 'actor' ? 72 : shape === 'initial' || shape === 'final' ? 32 : shape === 'decision' ? 124 : 88, shape, ghost: !document.nodes.includes(node.id) };
  });
  const lookup = new Map(placed.map((item) => [item.node.id, item])), actions = new Map(exercise.actions.map((item) => [item.id, item.label])), branches = new Map(exercise.branches.map((item) => [item.id, item.label]));
  const occupied: Bounds[] = placed.map(({ point: p, width: w, height: h }) => ({ left: p.x - w / 2 - 10, right: p.x + w / 2 + 10, top: p.y - h / 2 - 10, bottom: p.y + h / 2 + 25 }));
  const placeLabel = (label: string, raw: Point): Point => {
    const lines = wrap(label, 29), w = Math.max(...lines.map((line) => line.length)) * 13 * .56 + 20, h = lines.length * 18 + 10;
    for (const dy of [0, -30, 30, -60, 60, -100, 100, -140, 140]) for (const dx of [0, -40, 40, -80, 80, -120, 120]) {
      const point = { x: clamp(raw.x + dx, w / 2 + 12, width - w / 2 - 12), y: clamp(raw.y + dy, 40, height - h) };
      const bounds = { left: point.x - w / 2, right: point.x + w / 2, top: point.y - 16, bottom: point.y + h - 12 };
      if (!occupied.some((other) => intersects(bounds, other))) { occupied.push(bounds); return point; }
    }
    return { x: clamp(raw.x, w / 2 + 12, width - w / 2 - 12), y: clamp(raw.y, 40, height - h) };
  };
  const edges: PlacedEdge[] = [...document.edges.map((edge) => ({ edge, ghost: false })), ...ghosts.map((edge) => ({ edge, ghost: true }))]
    .filter(({ edge }) => lookup.has(edge.from) && lookup.has(edge.to)).map(({ edge, ghost }, i) => {
      const from = lookup.get(edge.from)!, to = lookup.get(edge.to)!, self = edge.from === edge.to;
      const start = anchor(from, to.point), end = anchor(to, from.point), dx = end.x - start.x, dy = end.y - start.y;
      const samePair = document.edges.filter((other) => other.from === edge.from && other.to === edge.to);
      const lane = (Math.max(0, samePair.findIndex((other) => other.id === edge.id)) - (samePair.length - 1) / 2) * 34;
      const c1 = self ? { x: start.x + 110, y: start.y - 100 } : Math.abs(dx) > Math.abs(dy) ? { x: start.x + dx * .5, y: start.y + lane } : { x: start.x + lane, y: start.y + dy * .5 };
      const c2 = self ? { x: start.x + 110, y: start.y + 100 } : Math.abs(dx) > Math.abs(dy) ? { x: end.x - dx * .5, y: end.y + lane } : { x: end.x + lane, y: end.y - dy * .5 };
      const target = self ? { x: start.x, y: start.y + 18 } : end;
      const mid = { x: (start.x + 3 * c1.x + 3 * c2.x + target.x) / 8, y: (start.y + 3 * c1.y + 3 * c2.y + target.y) / 8 - 12 };
      const label = `${edge.relation === 'include' || edge.relation === 'extend' ? `«${edge.relation}» ` : ''}${actions.get(edge.action) ?? edge.action}${edge.branch !== 'main' ? ` [${branches.get(edge.branch) ?? edge.branch}]` : ''}`;
      return { edge, ghost, path: `M ${start.x} ${start.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${target.x} ${target.y}`, label, labelPoint: placeLabel(label, mid),
        arrow: edge.relation === 'association' ? 'none' : usecase ? 'open' : 'filled', dashed: ghost || edge.relation === 'include' || edge.relation === 'extend', y: i };
    });
  return { width, height, nodes: placed, edges, frames: [], boundary: usecase ? { left: 285, right: 1375, top: 40, bottom: height - 30 } : undefined };
}

function NodeShape({ item, color }: { item: PlacedNode; color: string }) {
  const { node, width: w, height: h, shape } = item, lines = wrap(node.label, shape === 'decision' ? 14 : 24);
  return <>
    {shape === 'actor' ? <g><circle cx={0} cy={-25} r={11} fill={paper} stroke={color} strokeWidth={1.6} /><path d="M 0 -14 V 13 M -19 -3 H 19 M 0 13 l -17 22 M 0 13 l 17 22" fill="none" stroke={color} strokeWidth={1.6} /></g>
      : shape === 'initial' || shape === 'final' ? <g>{shape === 'final' && <circle r={17} stroke={color} fill={paper} strokeWidth={1.7} />}<circle r={shape === 'initial' ? 12 : 10} fill={color} /></g>
      : shape === 'ellipse' ? <ellipse rx={w / 2} ry={h / 2} fill={paper} stroke={color} strokeWidth={1.6} strokeDasharray={item.ghost ? '6 4' : undefined} />
      : shape === 'decision' ? <path d={`M 0 ${-h / 2} L ${w / 2} 0 L 0 ${h / 2} L ${-w / 2} 0 Z`} fill={paper} stroke={color} strokeWidth={1.6} strokeDasharray={item.ghost ? '6 4' : undefined} />
      : <rect x={-w / 2} y={-h / 2} width={w} height={h} rx={shape === 'activity' ? 22 : 8} fill={paper} stroke={color} strokeWidth={1.6} strokeDasharray={item.ghost ? '6 4' : undefined} />}
    {shape === 'participant' && <text y={-23} textAnchor="middle" fill={muted} fontSize={11}>{node.role ?? 'participant'}</text>}
    <Label text={node.label} x={0} y={shape === 'actor' ? 56 : shape === 'initial' || shape === 'final' ? 40 : shape === 'participant' ? 2 : 5 - (lines.length - 1) * 9} limit={shape === 'decision' ? 14 : 24} color={color} />
  </>;
}

export function DiagramCanvas(props: DiagramCanvasProps) {
  const { exercise, document: modelDocument, title = exercise.title, positions = {}, onPositionsChange, onDocumentChange, onConnect, onSelectEdge, selectedEdgeId, highlightEdges = [], highlightNodes = [], ghostEdges = [], onDropNode, initialFit = false } = props;
  const marker = `analysis-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const region = useRef<HTMLDivElement>(null), svg = useRef<SVGSVGElement>(null), active = useRef<Drag | null>(null);
  const [livePositions, setLivePositions] = useState<Positions>({}), [dragPoint, setDragPoint] = useState<Point | null>(null), [dragId, setDragId] = useState('');
  const [connectFrom, setConnectFrom] = useState<string | null>(null), [viewportWidth, setViewportWidth] = useState(0), [zoom, setZoom] = useState<number | 'fit'>(initialFit ? 'fit' : 1);
  const visibleIds = [...new Set([...modelDocument.nodes, ...ghostEdges.flatMap((edge) => [edge.from, edge.to]), ...highlightNodes])];
  const nodes = visibleIds.map((id) => exercise.nodes.find((node) => node.id === id)).filter((node): node is DiagramNode => Boolean(node));
  const model = exercise.kind === 'sequence' ? sequenceModel(exercise, modelDocument, nodes, ghostEdges) : graphModel(exercise, modelDocument, nodes, { ...positions, ...livePositions }, ghostEdges);
  const scale = zoom === 'fit' ? Math.max(.02, Math.min(1, (viewportWidth || model.width) / model.width)) : zoom;
  const interactive = Boolean(onPositionsChange || onDocumentChange || onConnect || onSelectEdge || onDropNode);
  useEffect(() => {
    const element = region.current;
    if (!element) return;
    const update = () => setViewportWidth(element.clientWidth); update();
    if (typeof ResizeObserver === 'undefined') { window.addEventListener('resize', update); return () => window.removeEventListener('resize', update); }
    const observer = new ResizeObserver(update); observer.observe(element); return () => observer.disconnect();
  }, []);
  const toPoint = (clientX: number, clientY: number): Point => {
    const matrix = svg.current?.getScreenCTM();
    if (matrix) { const point = new DOMPoint(clientX, clientY).matrixTransform(matrix.inverse()); return { x: point.x, y: point.y }; }
    const bounds = svg.current?.getBoundingClientRect(); return { x: (clientX - (bounds?.left ?? 0)) / scale, y: (clientY - (bounds?.top ?? 0)) / scale };
  };
  const constrained = (id: string, point: Point): Point => {
    const actor = exercise.kind === 'usecase' && exercise.nodes.find((node) => node.id === id)?.role === 'actor';
    return { x: clamp(point.x, actor ? 65 : exercise.kind === 'usecase' ? 410 : 100, actor ? 185 : model.width - 140), y: clamp(point.y, 110, Math.max(110, model.height - 100)) };
  };
  const cancel = () => { active.current = null; setLivePositions({}); setDragPoint(null); setDragId(''); setConnectFrom(null); };
  const begin = (event: ReactPointerEvent<SVGGElement>, type: Drag['type'], id: string, original: Point) => {
    if (event.button !== 0) return;
    event.stopPropagation(); event.preventDefault(); active.current = { type, id, original, start: toPoint(event.clientX, event.clientY), moved: false };
    svg.current?.setPointerCapture(event.pointerId); setDragId(id);
  };
  const activateConnect = (id: string) => {
    if (!onConnect) return;
    if (connectFrom) { onConnect(connectFrom, id); setConnectFrom(null); } else setConnectFrom(id);
  };
  const reorder = (kind: 'nodes' | 'edges', id: string, target: number) => {
    if (!onDocumentChange) return;
    if (kind === 'nodes') {
      const list = [...modelDocument.nodes], index = list.indexOf(id); if (index < 0) return;
      const [item] = list.splice(index, 1); list.splice(clamp(target, 0, list.length), 0, item); onDocumentChange({ ...modelDocument, nodes: list });
    } else {
      const list = [...modelDocument.edges], index = list.findIndex((edge) => edge.id === id); if (index < 0) return;
      const [item] = list.splice(index, 1); list.splice(clamp(target, 0, list.length), 0, item); onDocumentChange({ ...modelDocument, edges: list });
    }
  };
  const move = (event: ReactPointerEvent<SVGSVGElement>) => {
    const drag = active.current; if (!drag) return;
    const point = toPoint(event.clientX, event.clientY), dx = point.x - drag.start.x, dy = point.y - drag.start.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
    setDragPoint(point);
    if (drag.type === 'node') setLivePositions({ [drag.id]: constrained(drag.id, { x: drag.original.x + dx, y: drag.original.y + dy }) });
  };
  const end = (event: ReactPointerEvent<SVGSVGElement>) => {
    const drag = active.current; if (!drag) return;
    const point = toPoint(event.clientX, event.clientY);
    if (drag.type === 'node' && drag.moved) onPositionsChange?.({ ...positions, [drag.id]: constrained(drag.id, { x: drag.original.x + point.x - drag.start.x, y: drag.original.y + point.y - drag.start.y }) });
    else if (drag.type === 'participant' && drag.moved) reorder('nodes', drag.id, Math.round((drag.original.x + point.x - drag.start.x - 120) / 208));
    else if (drag.type === 'edge') {
      if (drag.moved && exercise.kind === 'sequence' && onDocumentChange) {
        const y = drag.original.y + point.y - drag.start.y, others = model.edges.filter((item) => !item.ghost && item.edge.id !== drag.id);
        let target = others.findIndex((item) => y < item.y); if (target < 0) target = others.length; reorder('edges', drag.id, target);
      } else if (!drag.moved) onSelectEdge?.(drag.id);
    } else if (drag.type === 'connect') {
      if (drag.moved) {
        const hit = window.document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-node-id]');
        const target = hit?.getAttribute('data-node-id');
        if (target && modelDocument.nodes.includes(target)) { onConnect?.(connectFrom ?? drag.id, target); setConnectFrom(null); } else setConnectFrom(drag.id);
      } else activateConnect(drag.id);
    }
    active.current = null; setLivePositions({}); setDragPoint(null); setDragId('');
    if (svg.current?.hasPointerCapture(event.pointerId)) svg.current.releasePointerCapture(event.pointerId);
  };
  const handle = (item: PlacedNode, source: boolean) => {
    if (!onConnect || item.ghost) return null;
    const p = item.shape === 'participant' ? { x: source ? 55 : -55, y: item.height / 2 } : { x: (source ? 1 : -1) * (item.width / 2 + 5), y: 0 };
    const label = `${source ? 'Nối từ' : 'Nối đến'} ${item.node.label}`;
    return <g className={`al-node-handle ${connectFrom === item.node.id ? 'is-active' : ''}`} data-canvas-ui="" role="button" tabIndex={0} aria-label={label} aria-pressed={connectFrom === item.node.id} data-connect-node={item.node.id} data-handle-type={source ? 'source' : 'target'}
      transform={`translate(${p.x} ${p.y})`} style={{ cursor: 'crosshair', touchAction: 'none' }} onPointerDown={(event) => begin(event, 'connect', item.node.id, { x: item.point.x + p.x, y: item.point.y + p.y })}
      onClick={(event) => { if (event.detail === 0) activateConnect(item.node.id); }}
      onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); activateConnect(item.node.id); } else if (event.key === 'Escape') cancel(); }}>
      <title>{label}</title><circle r={22} fill="transparent" /><circle r={7} fill={connectFrom === item.node.id ? accent : paper} stroke={accent} strokeWidth={2} />
    </g>;
  };
  const changeZoom = (delta: number) => setZoom(clamp(Math.round((scale + delta) * 100) / 100, .1, 2));
  const activeDrag = active.current;
  return <div className={`al-canvas ${interactive ? 'is-interactive' : ''}`}>
    <div className="al-canvas-toolbar" role="group" aria-label="Thu phóng biểu đồ"><span>Thu phóng</span><button type="button" onClick={() => changeZoom(-.1)} disabled={scale <= .1} aria-label="Thu nhỏ biểu đồ">−</button><output aria-live="polite" aria-label="Mức thu phóng">{Math.round(scale * 100)}%</output><button type="button" onClick={() => changeZoom(.1)} disabled={scale >= 2} aria-label="Phóng to biểu đồ">+</button><button type="button" onClick={() => setZoom('fit')} aria-pressed={zoom === 'fit'}>Vừa khung</button><button type="button" onClick={() => setZoom(1)} aria-pressed={zoom === 1}>100%</button>{connectFrom && <span className="al-connection-state" role="status">Chọn điểm đến <button type="button" onClick={cancel}>Hủy nối</button></span>}</div>
    <div className="al-svg-scroll" ref={region} data-analysis-dropzone="" tabIndex={0} role="region" aria-label="Vùng biểu đồ, kéo thành phần vào đây"
      onDragOver={(event) => { if (onDropNode && event.dataTransfer.types.includes('application/codetrace-node')) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; } }}
      onDrop={(event) => { const id = event.dataTransfer.getData('application/codetrace-node'); if (onDropNode && exercise.nodes.some((node) => node.id === id)) { event.preventDefault(); onDropNode(id, toPoint(event.clientX, event.clientY)); } }}>
      <svg ref={svg} data-analysis-diagram="" xmlns="http://www.w3.org/2000/svg" width={Math.round(model.width * scale)} height={Math.round(model.height * scale)} viewBox={`0 0 ${model.width} ${model.height}`} role={interactive ? 'group' : 'img'} aria-labelledby={`${marker}-title ${marker}-desc`} style={{ fontFamily: 'var(--sans)', display: 'block', maxWidth: 'none' }} onPointerMove={move} onPointerUp={end} onPointerCancel={cancel} onKeyDown={(event) => { if (event.key === 'Escape') cancel(); }}>
        <title id={`${marker}-title`}>{title}</title><desc id={`${marker}-desc`}>Biểu đồ gồm {modelDocument.nodes.length} thành phần và {modelDocument.edges.length} liên kết.</desc>
        <defs>{[ink, bad, accent].flatMap((color, index) => [<marker key={`${index}-filled`} id={`${marker}-${index}-filled`} viewBox="0 0 10 10" refX={9} refY={5} markerWidth={7} markerHeight={7} orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 Z" fill={color} /></marker>, <marker key={`${index}-open`} id={`${marker}-${index}-open`} viewBox="0 0 10 10" refX={9} refY={5} markerWidth={8} markerHeight={8} orient="auto-start-reverse"><path d="M 1 1 L 9 5 L 1 9" fill="none" stroke={color} strokeWidth={1.4} /></marker>])}</defs>
        {model.boundary && <g className="al-system-boundary" style={{ pointerEvents: 'none' }}><rect x={model.boundary.left} y={model.boundary.top} width={model.boundary.right - model.boundary.left} height={model.boundary.bottom - model.boundary.top} rx={7} fill="none" stroke="var(--line-2)" /><text x={model.boundary.left + 18} y={model.boundary.top + 25} fill={muted} fontSize={13}>Phạm vi hệ thống</text></g>}
        {exercise.kind === 'sequence' && model.nodes.map((item) => <line key={item.node.id} x1={item.point.x} y1={103} x2={item.point.x} y2={model.height - 16} stroke={muted} strokeDasharray="5 6" />)}
        {model.frames.map((frame, i) => <g key={i} style={{ pointerEvents: 'none' }}><rect x={24} y={frame.y} width={model.width - 48} height={frame.height} rx={4} fill="none" stroke="var(--line-2)" /><rect x={25} y={frame.y + 1} width={model.width - 50} height={28} fill={paper} /><text x={38} y={frame.y + 20} fontSize={12} fill={accent}>group · {frame.label}</text></g>)}
        {model.edges.map((item) => {
          const flagged = highlightEdges.includes(item.edge.id), selected = selectedEdgeId === item.edge.id, color = item.ghost ? accent : flagged ? bad : selected ? accent : ink, colorIndex = item.ghost || selected ? 2 : flagged ? 1 : 0;
          const isDragging = activeDrag?.type === 'edge' && dragId === item.edge.id && dragPoint;
          const offset = isDragging ? dragPoint.y - activeDrag.start.y : 0;
          const selectable = !item.ghost && Boolean(onSelectEdge || exercise.kind === 'sequence' && onDocumentChange);
          return <g key={`${item.ghost ? 'ghost-' : ''}${item.edge.id}`} className={`al-canvas-edge ${item.ghost ? 'is-ghost' : ''} ${flagged ? 'is-wrong' : ''} ${selected ? 'is-selected' : ''}`} data-edge-id={item.edge.id} data-ghost={item.ghost || undefined} role={selectable ? 'button' : undefined} tabIndex={selectable ? 0 : undefined} aria-label={`${exercise.kind === 'sequence' ? 'Thông điệp' : 'Liên kết'} ${item.label}`} transform={offset ? `translate(0 ${offset})` : undefined} style={{ cursor: selectable ? exercise.kind === 'sequence' ? 'grab' : 'pointer' : undefined, touchAction: selectable ? 'none' : undefined }}
            onPointerDown={selectable ? (event) => begin(event, 'edge', item.edge.id, { x: item.labelPoint.x, y: item.y }) : undefined}
            onClick={selectable ? (event) => { if (event.detail === 0) onSelectEdge?.(item.edge.id); } : undefined}
            onKeyDown={selectable ? (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelectEdge?.(item.edge.id); } else if (exercise.kind === 'sequence' && ['ArrowUp', 'ArrowDown'].includes(event.key)) { event.preventDefault(); reorder('edges', item.edge.id, modelDocument.edges.findIndex((edge) => edge.id === item.edge.id) + (event.key === 'ArrowUp' ? -1 : 1)); } } : undefined}>
            <title>{item.label}</title><path d={item.path} fill="none" stroke="transparent" strokeWidth={24} /><path d={item.path} fill="none" stroke={color} strokeWidth={selected || flagged || item.ghost ? 2.4 : 1.5} strokeDasharray={item.dashed ? '7 5' : undefined} markerEnd={item.arrow === 'none' ? undefined : `url(#${marker}-${colorIndex}-${item.arrow})`} /><Label text={item.label} {...item.labelPoint} limit={exercise.kind === 'sequence' ? 30 : 29} background color={color} size={13} interactive={selectable} />
          </g>;
        })}
        {model.nodes.map((item) => {
          const draggable = !item.ghost && (exercise.kind === 'sequence' ? Boolean(onDocumentChange) : Boolean(onPositionsChange)), flagged = highlightNodes.includes(item.node.id) || item.ghost;
          const offsetX = exercise.kind === 'sequence' && activeDrag?.type === 'participant' && dragId === item.node.id && dragPoint ? dragPoint.x - activeDrag.start.x : 0;
          return <g key={item.node.id} className={`al-canvas-node ${flagged ? 'is-missing' : ''} ${item.ghost ? 'is-ghost' : ''} ${dragId === item.node.id ? 'is-dragging' : ''}`} data-node-id={item.node.id} data-ghost={item.ghost || undefined} transform={`translate(${item.point.x + offsetX} ${item.point.y})`} role={draggable ? 'group' : undefined} aria-roledescription={draggable ? 'thành phần có thể di chuyển' : undefined} tabIndex={draggable ? 0 : undefined} aria-label={`${draggable ? 'Di chuyển' : item.ghost ? 'Còn thiếu' : 'Thành phần'} ${item.node.label}`} style={{ cursor: draggable ? dragId === item.node.id ? 'grabbing' : 'grab' : undefined, touchAction: draggable ? 'none' : undefined }}
            onPointerDown={draggable || onConnect && connectFrom && !item.ghost ? (event) => begin(event, connectFrom ? 'connect' : exercise.kind === 'sequence' ? 'participant' : 'node', item.node.id, item.point) : undefined}
            onKeyDown={draggable ? (event) => { if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return; event.preventDefault(); if (exercise.kind === 'sequence') { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') reorder('nodes', item.node.id, modelDocument.nodes.indexOf(item.node.id) + (event.key === 'ArrowLeft' ? -1 : 1)); } else onPositionsChange?.({ ...positions, [item.node.id]: constrained(item.node.id, { x: item.point.x + (event.key === 'ArrowLeft' ? -10 : event.key === 'ArrowRight' ? 10 : 0), y: item.point.y + (event.key === 'ArrowUp' ? -10 : event.key === 'ArrowDown' ? 10 : 0) }) }); } : undefined}>
            <title>{item.node.label}</title><NodeShape item={item} color={flagged ? missing : ink} />{draggable && !['initial','final','actor'].includes(item.shape) && <text className="al-node-grip" data-canvas-ui="" data-node-grip="" x={item.width / 2 - 17} y={-item.height / 2 + 20} fill={muted} fontSize={18} style={{ pointerEvents: 'none' }}>⠿</text>}{handle(item, false)}{handle(item, true)}
          </g>;
        })}
        {activeDrag?.type === 'connect' && dragPoint && <path className="al-connect-preview" data-canvas-ui="" d={`M ${activeDrag.original.x} ${activeDrag.original.y} L ${dragPoint.x} ${dragPoint.y}`} fill="none" stroke={accent} strokeWidth={2} strokeDasharray="6 4" style={{ pointerEvents: 'none' }} />}
        {!nodes.length && <g className="al-empty" style={{ pointerEvents: 'none' }}><text x={model.width / 2} y={model.height / 2} textAnchor="middle" fill={muted} fontSize={16}>Kéo thành phần vào biểu đồ để bắt đầu</text></g>}
      </svg>
    </div>
  </div>;
}
