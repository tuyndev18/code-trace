/**
 * Các khối vẽ SVG dùng chung cho mọi bài học.
 *
 * Quy ước:
 *  - Sân khấu mặc định 960×540 (viewBox), tự co giãn theo bề rộng.
 *  - Màu lấy theo `tone` (xem Tone trong engine/types) → class CSS `tone-*`.
 *  - Vật thể di chuyển (Packet, Mover) dùng CSS transform + transition, thời lượng
 *    lấy từ biến CSS --dur do player đặt. Hãy giữ `key` ổn định giữa các frame để
 *    React tái sử dụng phần tử → chuyển động mượt.
 */
import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import type { Tone } from '../engine/types';

export const STAGE_W = 960;
export const STAGE_H = 540;
const TONES: Tone[] = ['app', 'kernel', 'net', 'dns', 'hw', 'danger', 'ok', 'muted'];

export function Stage({
  width = STAGE_W,
  height = STAGE_H,
  children,
  label,
}: {
  width?: number;
  height?: number;
  children: ReactNode;
  label?: string;
}) {
  const ref = useRef<SVGSVGElement>(null);
  // Sau mỗi lần vẽ: co các dòng chữ đang tràn khỏi khung chứa nó
  useLayoutEffect(() => {
    const svg = ref.current;
    if (!svg) return;
    fitAllText(svg);
    let alive = true;
    document.fonts?.ready.then(() => alive && fitAllText(svg));
    return () => {
      alive = false;
    };
  });
  return (
    <svg ref={ref} className="stage" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label}>
      <defs>
        {TONES.map((t) => (
          <marker
            key={t}
            id={`arrow-${t}`}
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="7"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path d="M0,0 L10,5 L0,10 z" className={`marker tone-${t}`} />
          </marker>
        ))}
        <pattern id="grid" width="22" height="22" patternUnits="userSpaceOnUse">
          <circle cx="1.5" cy="1.5" r="1.1" className="grid-dot" />
        </pattern>
      </defs>
      <rect width={width} height={height} fill="url(#grid)" />
      {children}
    </svg>
  );
}

/**
 * Lưới an toàn chống tràn chữ: với mỗi <text> nằm trong một Box (hoặc phần tử có class `fit-box`),
 * nếu chữ vượt mép trong của khung thì nén lại bằng textLength. Đo trên màn hình nên đúng với mọi font.
 * Có thể tắt cho một dòng chữ bằng class `no-fit`.
 */
function fitAllText(svg: SVGSVGElement) {
  const PAD = 6;
  svg.querySelectorAll<SVGTextElement>('text[data-fit]').forEach((t) => {
    t.removeAttribute('textLength');
    t.removeAttribute('lengthAdjust');
    t.removeAttribute('data-fit');
  });
  svg.querySelectorAll<SVGGElement>('g.box, g.fit-box').forEach((box) => {
    const frame = box.querySelector<SVGGraphicsElement>(':scope > .box-rect, :scope > .fit-frame');
    if (!frame) return;
    const fr = frame.getBoundingClientRect();
    if (fr.width === 0) return;
    const scale = fr.width / Math.max(1, frame.getBBox().width); // px màn hình trên 1 đơn vị SVG
    box.querySelectorAll<SVGTextElement>('text').forEach((t) => {
      if (t.classList.contains('no-fit')) return;
      // Bỏ qua chữ thuộc khung con khác (box lồng nhau, pill, packet có kích thước riêng)
      const owner = t.parentElement?.closest('g.box, g.fit-box, g.pill, g.packet');
      if (owner !== box) return;
      const r = t.getBoundingClientRect();
      if (r.width === 0) return;
      const left = fr.left + PAD * scale;
      const right = fr.right - PAD * scale;
      const anchor = t.getAttribute('text-anchor') ?? getComputedStyle(t).textAnchor;
      let avail: number;
      if (anchor === 'middle') {
        const c = (r.left + r.right) / 2;
        avail = 2 * Math.min(c - left, right - c);
      } else if (anchor === 'end') avail = r.right - left;
      else avail = right - r.left;
      if (r.width <= avail + 0.5 || avail <= 0) return;
      const len = t.getComputedTextLength() * (avail / r.width);
      t.setAttribute('textLength', String(Math.max(8, len)));
      t.setAttribute('lengthAdjust', 'spacingAndGlyphs');
      t.setAttribute('data-fit', '1');
    });
  });
}

/** PRNG nhỏ, cố định theo seed → nét "run tay" giống nhau ở mọi frame (không nhấp nháy). */
function rng(seed: number) {
  let s = Math.abs(Math.floor(seed)) % 2147483647 || 1;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

/**
 * Hình chữ nhật bo góc vẽ tay bằng path vector (sắc nét ở mọi mức zoom).
 * Các góc lệch nhẹ ±j px, mỗi cạnh là đường cong bậc 2 phồng nhẹ.
 */
export function sketchRect(w: number, h: number, r: number, seed: number, j = 1.1) {
  const rand = rng(seed);
  const d = () => (rand() - 0.5) * 2 * j;
  const rr = Math.min(r, w / 2, h / 2);
  const p = (x: number, y: number) => `${(x + d()).toFixed(1)},${(y + d()).toFixed(1)}`;
  const bow = (a: number) => a + d() * 1.4;
  return [
    `M${p(rr, 0)}`,
    `Q${p(w / 2, bow(0))} ${p(w - rr, 0)}`,
    `Q${p(w, 0)} ${p(w, rr)}`,
    `Q${p(bow(w), h / 2)} ${p(w, h - rr)}`,
    `Q${p(w, h)} ${p(w - rr, h)}`,
    `Q${p(w / 2, bow(h))} ${p(rr, h)}`,
    `Q${p(0, h)} ${p(0, h - rr)}`,
    `Q${p(bow(0), h / 2)} ${p(0, rr)}`,
    `Q${p(0, 0)} ${p(rr, 0)}`,
    'Z',
  ].join(' ');
}

/** Hộp chữ nhật: máy tính, tiến trình, kernel, router... */
export function Box({
  x,
  y,
  w,
  h,
  title,
  sub,
  tone = 'muted',
  active,
  dim,
  dashed,
  rx = 10,
  children,
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  title?: ReactNode;
  sub?: ReactNode;
  tone?: Tone;
  active?: boolean;
  dim?: boolean;
  dashed?: boolean;
  rx?: number;
  children?: ReactNode;
}) {
  const cls = ['box', `tone-${tone}`, active && 'is-active', dim && 'is-dim', dashed && 'is-dashed']
    .filter(Boolean)
    .join(' ');
  return (
    <g className={cls} transform={`translate(${x},${y})`}>
      <path className="box-rect" d={sketchRect(w, h, rx, w * 7 + h)} />
      <path className="box-rect-2" d={sketchRect(w, h, rx + 2, w + h * 13 + 5, 1.6)} />
      {title != null && (
        <text x={12} y={21} className="box-title">
          {title}
        </text>
      )}
      {sub != null && (
        <text x={12} y={38} className="box-sub">
          {sub}
        </text>
      )}
      {children}
    </g>
  );
}

/** Dây nối / mũi tên giữa hai điểm. */
export function Wire({
  from,
  to,
  tone = 'muted',
  active,
  dashed,
  arrow = 'none',
  label,
  bend = 0,
}: {
  from: [number, number];
  to: [number, number];
  tone?: Tone;
  active?: boolean;
  dashed?: boolean;
  arrow?: 'none' | 'end' | 'start' | 'both';
  label?: string;
  /** Độ cong (px) — 0 là đường thẳng. */
  bend?: number;
}) {
  const [x1, y1] = from;
  const [x2, y2] = to;
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  // Điểm điều khiển vuông góc với đoạn thẳng
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const cx = mx - (dy / len) * bend;
  const cy = my + (dx / len) * bend;
  const d = bend ? `M${x1},${y1} Q${cx},${cy} ${x2},${y2}` : `M${x1},${y1} L${x2},${y2}`;
  const cls = ['wire', `tone-${tone}`, active && 'is-active', dashed && 'is-dashed'].filter(Boolean).join(' ');
  return (
    <g className={cls}>
      <path
        d={d}
        markerEnd={arrow === 'end' || arrow === 'both' ? `url(#arrow-${tone})` : undefined}
        markerStart={arrow === 'start' || arrow === 'both' ? `url(#arrow-${tone})` : undefined}
      />
      {label && (
        <text x={bend ? cx : mx} y={(bend ? cy : my) - 6} className="wire-label" textAnchor="middle">
          {label}
        </text>
      )}
    </g>
  );
}

/** Nhãn chữ trơn. */
export function Label({
  x,
  y,
  children,
  tone,
  size = 13,
  anchor = 'start',
  weight = 500,
  mono,
}: {
  x: number;
  y: number;
  children: ReactNode;
  tone?: Tone;
  size?: number;
  anchor?: 'start' | 'middle' | 'end';
  weight?: number;
  mono?: boolean;
}) {
  return (
    <text
      x={x}
      y={y}
      className={['label', tone && `tone-${tone} tone-text`, mono && 'mono'].filter(Boolean).join(' ')}
      fontSize={size}
      fontWeight={weight}
      textAnchor={anchor}
    >
      {children}
    </text>
  );
}

const CHAR_W = 6.7; // bề rộng ký tự JetBrains Mono ở 11px (xấp xỉ)

export function textWidth(text: string, size = 11) {
  return text.length * CHAR_W * (size / 11);
}

/** Viên thuốc nhỏ: trạng thái, cổng, fd... */
export function Pill({
  x,
  y,
  text,
  tone = 'muted',
  anchor = 'start',
  solid,
}: {
  x: number;
  y: number;
  text: string;
  tone?: Tone;
  anchor?: 'start' | 'middle';
  solid?: boolean;
}) {
  const w = textWidth(text) + 14;
  const ox = anchor === 'middle' ? -w / 2 : 0;
  return (
    <g className={`pill tone-${tone} ${solid ? 'is-solid' : ''}`} transform={`translate(${x + ox},${y})`}>
      <rect width={w} height={20} rx={10} />
      <text x={w / 2} y={14} textAnchor="middle">
        {text}
      </text>
    </g>
  );
}

export type PacketLayer = string | { text: string; tone: Tone };

function layerTone(text: string): Tone {
  const t = text.toUpperCase();
  if (t.startsWith('ETH') || t.startsWith('MAC')) return 'hw';
  if (t.startsWith('IP')) return 'net';
  if (t.startsWith('TCP') || t.startsWith('UDP') || t.startsWith('SYN') || t.startsWith('ACK') || t.startsWith('FIN'))
    return 'kernel';
  if (t.startsWith('DNS')) return 'dns';
  return 'app';
}

/**
 * Gói tin di chuyển. (x, y) là TÂM gói tin.
 * Các lớp xếp từ ngoài vào trong, trái → phải: ['ETH', 'IP', 'TCP', 'HTTP GET'].
 * Đặt `key` cố định (vd key="syn") để gói tin trượt mượt giữa các frame.
 */
export function Packet({
  x,
  y,
  layers,
  visible = true,
  caption,
}: {
  x: number;
  y: number;
  layers: PacketLayer[];
  visible?: boolean;
  caption?: string;
}) {
  const items = layers.map((l) => (typeof l === 'string' ? { text: l, tone: layerTone(l) } : l));
  const widths = items.map((l) => textWidth(l.text) + 12);
  const total = widths.reduce((a, b) => a + b, 0);
  let cx = -total / 2;
  const style: CSSProperties = {
    transform: `translate(${x}px, ${y}px)`,
    opacity: visible ? 1 : 0,
  };
  return (
    <g className="packet" style={style}>
      <rect className="packet-shadow" x={-total / 2 - 3} y={-14} width={total + 6} height={28} rx={8} />
      {items.map((l, i) => {
        const w = widths[i];
        const g = (
          <g key={i} className={`packet-layer tone-${l.tone}`} transform={`translate(${cx},-11)`}>
            <rect width={w} height={22} rx={i === 0 ? 6 : 2} />
            <text x={w / 2} y={15} textAnchor="middle">
              {l.text}
            </text>
          </g>
        );
        cx += w;
        return g;
      })}
      {caption && (
        <>
          <rect
            className="packet-caption-bg"
            x={-(textWidth(caption) + 12) / 2}
            y={17}
            width={textWidth(caption) + 12}
            height={17}
            rx={8}
          />
          <text className="packet-caption" y={29.5} textAnchor="middle">
            {caption}
          </text>
        </>
      )}
    </g>
  );
}

/** Bọc bất kỳ nội dung SVG nào để nó trượt mượt khi (x, y) đổi giữa các frame. */
export function Mover({ x, y, children, visible = true }: { x: number; y: number; children: ReactNode; visible?: boolean }) {
  return (
    <g className="mover" style={{ transform: `translate(${x}px, ${y}px)`, opacity: visible ? 1 : 0 }}>
      {children}
    </g>
  );
}

/** Nhúng HTML (bảng, danh sách) vào trong SVG. */
export function Html({ x, y, w, h, children }: { x: number; y: number; w: number; h: number; children: ReactNode }) {
  return (
    <foreignObject x={x} y={y} width={w} height={h}>
      <div className="fo">{children}</div>
    </foreignObject>
  );
}

/** Bảng nhỏ (dùng trong <Html>): bảng NAT, bảng socket, DNS cache... */
export function MiniTable({
  title,
  head,
  rows,
  highlight = [],
  tone = 'muted',
  empty = '(trống)',
}: {
  title?: ReactNode;
  head: string[];
  rows: ReactNode[][];
  highlight?: number[];
  tone?: Tone;
  empty?: string;
}) {
  return (
    <div className={`minitable tone-${tone}`}>
      {title && <div className="minitable-title">{title}</div>}
      <table>
        <thead>
          <tr>
            {head.map((h, i) => (
              <th key={i}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={head.length} className="minitable-empty">
                {empty}
              </td>
            </tr>
          ) : (
            rows.map((r, i) => (
              <tr key={i} className={highlight.includes(i) ? 'is-hl' : undefined}>
                {r.map((c, j) => (
                  <td key={j}>{c}</td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

/** Hàng đợi / buffer dạng ô: [P1][P2][P3] */
export function Slots({
  x,
  y,
  items,
  slotW = 44,
  slotH = 30,
  capacity,
  tone = 'muted',
  label,
}: {
  x: number;
  y: number;
  items: { id: string; text: string; tone?: Tone }[];
  slotW?: number;
  slotH?: number;
  capacity?: number;
  tone?: Tone;
  label?: string;
}) {
  const n = Math.max(capacity ?? items.length, items.length, 1);
  return (
    <g className="slots" transform={`translate(${x},${y})`}>
      {label && (
        <text className="slots-label" x={0} y={-8}>
          {label}
        </text>
      )}
      {Array.from({ length: n }).map((_, i) => (
        <rect key={i} className={`slot-bg tone-${tone}`} x={i * (slotW + 4)} y={0} width={slotW} height={slotH} rx={6} />
      ))}
      {items.map((it, i) => (
        <g
          key={it.id}
          className={`slot-item tone-${it.tone ?? tone}`}
          style={{ transform: `translate(${i * (slotW + 4)}px, 0px)` }}
        >
          <rect width={slotW} height={slotH} rx={6} />
          <text x={slotW / 2} y={slotH / 2 + 4} textAnchor="middle">
            {it.text}
          </text>
        </g>
      ))}
    </g>
  );
}
