import type { CSSProperties, ReactNode } from 'react';

/** Vòng tiến độ: value/total, chữ ở giữa (mặc định là phần trăm). Màu lấy từ biến CSS --ring (mặc định --c-ok). */
export function Ring({
  value,
  total,
  size = 64,
  stroke = 7,
  label,
  color,
  title,
}: {
  value: number;
  total: number;
  size?: number;
  stroke?: number;
  label?: ReactNode;
  color?: string;
  title?: string;
}) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const f = total > 0 ? Math.min(1, value / total) : 0;
  return (
    <span className="ring" style={{ width: size, height: size, ...(color ? { '--ring': color } : {}) } as CSSProperties} title={title} role="img" aria-label={title}>
      <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} strokeWidth={stroke} className="ring-bg" />
        {f > 0 && (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            strokeWidth={stroke}
            className="ring-fg"
            strokeDasharray={`${c * f} ${c}`}
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
          />
        )}
      </svg>
      <span className="ring-label">{label ?? `${Math.round(f * 100)}%`}</span>
    </span>
  );
}

/**
 * Mỗi câu một chấm: xanh = mức 2, vàng = mức 1, đỏ = mức 0, xám = chưa làm; viền đỏ = đến hạn ôn.
 * levels[i] là mức của câu i (undefined nếu chưa làm); names = tên 3 mức; unit = tên mức 2 trong tooltip tổng.
 */
export function ConfDots({
  levels,
  due = [],
  names = ['sai', 'đang nhớ', 'vững'],
  unit = 'vững',
}: {
  levels: (number | undefined)[];
  due?: boolean[];
  names?: string[];
  unit?: string;
}) {
  const ok = levels.filter((l) => l === 2).length;
  const sum = `${unit[0].toUpperCase()}${unit.slice(1)} ${ok}/${levels.length} câu`;
  return (
    <span className="cdots" role="img" aria-label={sum} title={sum}>
      {levels.map((l, i) => (
        <i key={i} className={`${l === undefined ? 'cx' : `c${l}`} ${due[i] ? 'is-due' : ''}`} title={`Câu ${i + 1}: ${l === undefined ? 'chưa làm' : names[l]}${due[i] ? ' · đến hạn' : ''}`} />
      ))}
    </span>
  );
}
