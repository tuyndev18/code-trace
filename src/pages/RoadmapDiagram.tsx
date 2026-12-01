import { useLayoutEffect, useRef, useState } from 'react';

/**
 * Sơ đồ lộ trình kiểu roadmap: các "trạm" lớn nằm trên một trục dọc ở giữa,
 * các mục con toả ra hai bên, nối bằng đường cong mượt.
 * Dùng cho trang chủ (khoá → chương) và trang khoá học (chương → bài).
 * Đường nối được tính từ vị trí thật của các ô, vẽ lại khi kích thước thay đổi.
 */
export type RmState = 'done' | 'next' | 'todo' | 'draft';

export interface RmNode {
  key: string;
  title: string;
  href: string;
  state: RmState;
  hint?: string;
}

export interface RmRow {
  key: string;
  title: string;
  subtitle?: string;
  href?: string;
  done: number;
  total: number;
  /** Class màu của trạm (vd "sec-net"). */
  tone?: string;
  nodes: RmNode[];
}

interface Line {
  d: string;
  kind: 'spine' | 'branch';
  state?: RmState;
}

const TAG: Partial<Record<RmState, string>> = { next: 'học tiếp', draft: 'sắp có' };

export function RoadmapDiagram({ rows }: { rows: RmRow[] }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [size, setSize] = useState({ w: 0, h: 0 });

  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    let raf = 0;
    const draw = () => {
      const base = wrap.getBoundingClientRect();
      const box = (el: Element) => {
        const r = el.getBoundingClientRect();
        return { l: r.left - base.left, r: r.right - base.left, t: r.top - base.top, b: r.bottom - base.top, cx: r.left - base.left + r.width / 2, cy: r.top - base.top + r.height / 2 };
      };
      const out: Line[] = [];
      const stations = [...wrap.querySelectorAll('[data-rm-station]')].map(box);
      // Trục chính: một đường thẳng đứng đi qua tâm các trạm
      if (stations.length > 1) {
        const x = Math.round(stations[0].cx);
        out.push({ d: `M${x},${stations[0].cy} L${x},${stations[stations.length - 1].cy}`, kind: 'spine' });
      }
      const stacked = getComputedStyle(wrap).getPropertyValue('--rm-stacked').trim() === '1';
      if (!stacked) {
        wrap.querySelectorAll<HTMLElement>('[data-rm-node]').forEach((el) => {
          const st = wrap.querySelector(`[data-rm-station="${el.dataset.rmNode}"]`);
          if (!st) return;
          const s = box(st);
          const n = box(el);
          const toLeft = n.cx < s.cx;
          // Cắm đầu dây sâu vào trong ô (ô nền đặc sẽ che phần thừa) để không còn khe hở ở mép bo góc
          const IN = 3;
          const x1 = toLeft ? s.l + IN : s.r - IN;
          const x2 = toLeft ? n.r - IN : n.l + IN;
          const y1 = s.cy;
          const y2 = n.cy;
          const k = (x2 - x1) * 0.55;
          out.push({
            d: `M${x1.toFixed(1)},${y1.toFixed(1)} C${(x1 + k).toFixed(1)},${y1.toFixed(1)} ${(x2 - k).toFixed(1)},${y2.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)}`,
            kind: 'branch',
            state: el.dataset.state as RmState,
          });
        });
      }
      setLines(out);
      setSize({ w: base.width, h: base.height });
    };
    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(draw);
    };
    schedule();
    // Theo dõi cả khung lẫn từng ô (font tải xong làm ô đổi kích thước)
    const ro = new ResizeObserver(schedule);
    ro.observe(wrap);
    wrap.querySelectorAll('[data-rm-station], [data-rm-node]').forEach((el) => ro.observe(el));
    document.fonts?.ready.then(schedule);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [rows]);

  const node = (n: RmNode, rowKey: string, order: number) => (
    <a
      key={n.key}
      href={n.href}
      className={`rm-node is-${n.state}`}
      data-rm-node={rowKey}
      data-state={n.state}
      title={n.hint}
      style={{ order }}
    >
      <span className="rm-check" aria-hidden>
        {n.state === 'done' ? '✓' : ''}
      </span>
      <span className="rm-node-title">{n.title}</span>
      {TAG[n.state] && <span className={`rm-tag is-${n.state}`}>{TAG[n.state]}</span>}
    </a>
  );

  return (
    <div className="roadmap-diagram" ref={wrapRef}>
      <svg className="rm-lines" width={size.w} height={size.h} aria-hidden>
        {lines.map((p, i) => (
          <path key={i} d={p.d} className={`rm-line is-${p.kind} ${p.state ? `is-${p.state}` : ''}`} />
        ))}
      </svg>
      {rows.map((row, i) => {
        // Nửa đầu bên trái, nửa sau bên phải: đọc trái trước rồi phải, đúng thứ tự học
        const half = Math.ceil(row.nodes.length / 2);
        const left = row.nodes.slice(0, half);
        const right = row.nodes.slice(half);
        const complete = row.total > 0 && row.done === row.total;
        const Station = row.href ? 'a' : 'div';
        return (
          <div key={row.key} className="rm-row">
            <div className="rm-side is-left">{left.map((n, j) => node(n, row.key, j))}</div>
            <div className="rm-center">
              <Station
                className={`rm-station ${row.tone ?? ''} ${complete ? 'is-done' : ''}`}
                data-rm-station={row.key}
                {...(row.href ? { href: row.href } : {})}
              >
                <span className="rm-station-n">{i + 1}</span>
                <b>{row.title}</b>
                {row.subtitle && <small>{row.subtitle}</small>}
                <span className="rm-station-count">
                  {row.done}/{row.total}
                </span>
              </Station>
            </div>
            <div className="rm-side is-right">{right.map((n, j) => node(n, row.key, half + j))}</div>
          </div>
        );
      })}
      <div className="rm-legend">
        <span>
          <i className="rm-swatch is-done" /> đã xem
        </span>
        <span>
          <i className="rm-swatch is-next" /> nên học tiếp
        </span>
        <span>
          <i className="rm-swatch is-todo" /> chưa học
        </span>
        <span>
          <i className="rm-swatch is-draft" /> sắp có
        </span>
      </div>
    </div>
  );
}
