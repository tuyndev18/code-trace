import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { JEntry, JRow, JState } from '../pages/Journey';
import { CourseIcon, IconChallenge, IconCheck, IconChevron, IconPlayLine } from '../engine/Icons';
import { lessonById } from '../lessons';

type Node = { entry: JEntry; state: JState; bonus: boolean };
type Destination = { key: string; serial: number };
const scrollBehavior = () => matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' as const : 'smooth' as const;

function RoadmapUnit({ row, expanded, current, onToggle }: { row: JRow; expanded: boolean; current: boolean; onToggle: () => void }) {
  const nodes: Node[] = row.groups.flatMap((g) => g.lessons.flatMap((item) => 'entry' in item ? [{ entry: item.entry, state: item.state, bonus: item.entry.meta?.startsWith('Ca tổng hợp') ?? false }] : []));
  return <section className={`ch-roadmap-unit ${expanded ? 'is-expanded' : ''} ${current ? 'is-current' : ''}`} id={`step-${row.key}`} style={{ '--jc': row.color } as CSSProperties}>
    <header className="ch-roadmap-unit-head">
      <h2><button className="ch-roadmap-unit-toggle" aria-expanded={expanded} aria-controls={`nodes-${row.key}`} onClick={onToggle}>
        <span className="ch-roadmap-unit-step" aria-hidden>{row.done === row.total ? <IconCheck /> : row.n}</span>
        <span className="ch-roadmap-unit-heading"><span className="ch-roadmap-unit-kicker">{row.kicker}{current && ' · Đang học'}</span><span className="ch-roadmap-unit-name">{row.title}</span></span>
        <span className="ch-roadmap-unit-count">{row.done}/{row.total}<small>{expanded ? 'Thu gọn' : `${nodes.length} bài`}</small></span><IconChevron />
      </button></h2>
    </header>
    <div className="ch-roadmap-unit-body" id={`nodes-${row.key}`} hidden={!expanded}>
      {row.desc && <details className="ch-roadmap-unit-goal"><summary>Mục tiêu chặng</summary><p>{row.desc}</p></details>}
      <RoadmapRoute nodes={nodes} expanded={expanded} />
    </div>
  </section>;
}

function RoadmapRoute({ nodes, expanded }: { nodes: Node[]; expanded: boolean }) {
  const grid = useRef<HTMLOListElement>(null);
  const [columns, setColumns] = useState(6);
  const [drawing, setDrawing] = useState<{ width: number; height: number; paths: { d: string; done: boolean }[] }>({ width: 0, height: 0, paths: [] });
  const nodeKey = nodes.map((n) => `${n.entry.id}:${n.state}`).join('|');
  useLayoutEffect(() => {
    const el = grid.current;
    if (!el || !expanded) return;
    let raf = 0, live = true;
    const draw = () => {
      if (!live) return;
      const base = el.getBoundingClientRect();
      if (!base.width) return;
      const count = base.width >= 1120 ? 6 : base.width >= 900 ? 5 : base.width >= 700 ? 4 : base.width >= 520 ? 3 : 2;
      if (count !== columns) { setColumns(count); return; }
      const points = [...el.querySelectorAll('.ch-roadmap-node-icon')].map((pin) => {
        const r = pin.getBoundingClientRect(); return { x: r.x - base.x + r.width / 2, y: r.y - base.y + r.height / 2 };
      });
      const paths = points.slice(1).map((to, i) => {
        const from = points[i], sameRow = Math.abs(from.y - to.y) < 40;
        const outer = from.x > base.width / 2 ? base.width - 18 : 18;
        return { d: sameRow ? `M${from.x},${from.y} C${(from.x + to.x) / 2},${from.y} ${(from.x + to.x) / 2},${to.y} ${to.x},${to.y}` : `M${from.x},${from.y} C${outer},${from.y} ${outer},${to.y} ${to.x},${to.y}`, done: ['done', 'mastered'].includes(nodes[i + 1].state) };
      });
      setDrawing({ width: base.width, height: base.height, paths });
    };
    const schedule = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(draw); };
    const observer = new ResizeObserver(schedule); observer.observe(el);
    document.fonts.ready.then(schedule); schedule();
    return () => { live = false; cancelAnimationFrame(raf); observer.disconnect(); };
  }, [columns, expanded, nodeKey]);
  return <div className="ch-roadmap-route">
      <svg className="ch-roadmap-wires" width={drawing.width} height={drawing.height} aria-hidden="true">{drawing.paths.map((p, i) => <path key={i} d={p.d} className={p.done ? 'is-done' : ''} />)}</svg>
      <ol className="ch-roadmap-grid" ref={grid} style={{ gridTemplateColumns: `repeat(${columns},minmax(0,1fr))` }}>
        {nodes.map((node, i) => {
          const l = node.entry.id.startsWith('lab-') ? lessonById(node.entry.id.slice(4)) : undefined;
          const done = ['done', 'mastered'].includes(node.state);
          const line = Math.floor(i / columns), col = line % 2 ? columns - i % columns : i % columns + 1;
          return <li key={node.entry.id} style={{ gridRow: line + 1, gridColumn: col }}><a className={`ch-roadmap-node is-${node.state}`} href={node.entry.href} title={node.entry.summary} aria-label={`${i + 1}. ${node.entry.title}${done ? ' · đã giải' : node.state === 'next' ? ' · học tiếp' : ''}`}>
            <span className="ch-roadmap-node-icon">{done ? <IconCheck /> : node.state === 'next' ? <IconPlayLine /> : node.bonus ? <IconChallenge /> : l ? <CourseIcon sec={l.section} /> : <IconChallenge />}<span className="ch-roadmap-node-number">{i + 1}</span></span>
            <span className="ch-roadmap-node-title">{node.entry.title}</span>
            <span className="ch-roadmap-node-meta">{node.state === 'next' ? 'Học tiếp →' : done ? '✓ Đã giải' : node.bonus ? 'Ca tổng hợp' : `${node.entry.minutes} phút`}</span>
          </a></li>;
        })}
      </ol>
    </div>;
}

export function ChallengeRoadmap({ rows, destination }: { rows: JRow[]; destination?: Destination }) {
  const root = useRef<HTMLElement>(null);
  const focused = rows.find((row) => row.groups.some((g) => g.lessons.some((n) => n.state === 'next'))) ?? rows[0];
  const [openKeys, setOpenKeys] = useState(() => new Set(focused ? [focused.key] : []));
  const [pending, setPending] = useState<{ key: string; current: boolean } | null>(null);
  const allOpen = rows.length > 0 && rows.every((r) => openKeys.has(r.key));
  const rowKeys = rows.map((r) => r.key).join('|');
  const reveal = (key: string, current = false) => {
    setOpenKeys((old) => new Set([...old, key]));
    setPending({ key, current });
  };
  useLayoutEffect(() => {
    if (!pending) return;
    const raf = requestAnimationFrame(() => {
      const section = document.getElementById(`step-${pending.key}`);
      const target = pending.current ? section?.querySelector('.ch-roadmap-node.is-next') ?? section : section;
      target?.scrollIntoView({ block: pending.current ? 'center' : 'start', behavior: scrollBehavior() });
    });
    return () => cancelAnimationFrame(raf);
  }, [pending]);
  useEffect(() => {
    if (focused) setOpenKeys((old) => old.has(focused.key) ? old : new Set([...old, focused.key]));
  }, [focused?.key]);
  useEffect(() => { if (destination) reveal(destination.key); }, [destination]);
  useEffect(() => {
    const revealHash = () => {
      const row = rows.find((r) => `#step-${r.key}` === location.hash);
      if (row) reveal(row.key);
    };
    revealHash();
    window.addEventListener('hashchange', revealHash);
    return () => window.removeEventListener('hashchange', revealHash);
  }, [rowKeys]);
  return <section className="ch-roadmap-map" aria-label="Lộ trình thử thách theo chặng" ref={root}>
    <nav className="ch-map-tools" aria-label="Điều hướng bản đồ thử thách">
      <label>Đến chặng<select aria-label="Nhảy đến chặng" value="" onChange={(e) => { if (e.target.value) reveal(e.target.value); }}><option value="">Chọn trong {rows.length} chặng…</option>{rows.map((r) => <option key={r.key} value={r.key}>{r.n}. {r.title} · {r.done}/{r.total}</option>)}</select></label>
      <button onClick={() => focused && reveal(focused.key, true)}>◎ Bài đang học</button>
      <button aria-pressed={allOpen} onClick={() => setOpenKeys(new Set(allOpen ? focused ? [focused.key] : [] : rows.map((r) => r.key)))}>{allOpen ? 'Thu gọn các chặng' : 'Mở toàn bộ chặng'}</button>
    </nav>
    <div className="ch-map-legend"><div><span><i className="is-done" />Đã hoàn thành</span><span><i className="is-current" />Đang học</span><span><i />Chưa học</span></div><span>{rows.filter((r) => openKeys.has(r.key)).length}/{rows.length} chặng đang mở</span></div>
    <div className="ch-roadmap-stages" aria-label="Các chặng thử thách">
      {rows.map((row) => <RoadmapUnit key={row.key} row={row} expanded={openKeys.has(row.key)} current={row.key === focused?.key} onToggle={() => setOpenKeys((old) => { const next = new Set(old); if (next.has(row.key)) next.delete(row.key); else next.add(row.key); return next; })} />)}
    </div>
    {rows.length > 0 && <div className="ch-map-end"><button onClick={() => focused && reveal(focused.key, true)}>◎ Về bài đang học</button><button onClick={() => root.current?.querySelector('.ch-map-tools')?.scrollIntoView({ block: 'start', behavior: scrollBehavior() })}>↑ Chọn chặng khác</button></div>}
  </section>;
}
