import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { sketchRect } from '../viz/primitives';
import { IconNext, IconPause, IconPlay, IconPrev } from '../engine/Icons';

/**
 * Demo nhỏ trên trang chủ: load balancer chọn server ít kết nối nhất (least connections).
 * Hình cột, code và lời giải thích chạy đồng bộ theo từng bước, người xem có thể nhập dữ liệu của mình.
 */

const CODE = [
  'def pick(servers):',
  '    best = servers[0]',
  '    for s in servers[1:]:',
  '        if s.conns < best.conns:',
  '            best = s',
  '    best.conns += 1',
  '    return best',
];

interface Step {
  line: number;
  conns: number[];
  s: number | null;
  best: number;
  req: number;
  note: string;
}

const REQUESTS = 3;

function trace(start: number[]): Step[] {
  const conns = [...start];
  const out: Step[] = [];
  const push = (line: number, s: number | null, best: number, req: number, note: string) =>
    out.push({ line, conns: [...conns], s, best, req, note });
  for (let r = 1; r <= REQUESTS; r++) {
    let best = 0;
    push(2, null, best, r, `Request #${r} tới. Tạm coi S1 là tốt nhất (${conns[0]} kết nối).`);
    for (let i = 1; i < conns.length; i++) {
      push(3, i, best, r, `Xét S${i + 1}.`);
      const better = conns[i] < conns[best];
      push(4, i, best, r, `S${i + 1} có ${conns[i]} ${better ? '<' : '≥'} ${conns[best]} của S${best + 1}${better ? ': ít hơn!' : ': giữ nguyên.'}`);
      if (better) {
        best = i;
        push(5, i, best, r, `S${best + 1} thành server tốt nhất.`);
      }
    }
    conns[best] += 1;
    push(6, null, best, r, `Gửi request #${r} vào S${best + 1}: lên ${conns[best]} kết nối.`);
    push(7, null, best, r, r < REQUESTS ? 'Xong một lượt. Request tiếp theo chọn lại từ đầu.' : 'Tải được dàn đều dần: server rảnh nhất luôn nhận việc trước.');
  }
  return out;
}

function parse(s: string): number[] | null {
  const xs = s
    .split(/[\s,;]+/)
    .filter(Boolean)
    .map(Number);
  if (xs.length < 2 || xs.length > 6 || xs.some((x) => !Number.isInteger(x) || x < 0 || x > 12)) return null;
  return xs;
}

const KW = /\b(def|for|in|if|return)\b/g;
function hl(line: string) {
  const parts: ReactNode[] = [];
  let last = 0;
  let k = 0;
  for (const m of line.matchAll(KW)) {
    parts.push(line.slice(last, m.index));
    parts.push(
      <span key={k++} className="hd-kw">
        {m[0]}
      </span>,
    );
    last = (m.index ?? 0) + m[0].length;
  }
  parts.push(line.slice(last));
  return parts;
}

export function HeroDemo() {
  const [text, setText] = useState('3, 1, 4, 2');
  const [data, setData] = useState([3, 1, 4, 2]);
  const steps = useMemo(() => trace(data), [data]);
  const [i, setI] = useState(0);
  const [playing, setPlaying] = useState(true);
  const st = steps[Math.min(i, steps.length - 1)];

  useEffect(() => {
    if (!playing) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) return;
    const t = window.setTimeout(() => setI((x) => (x + 1) % steps.length), i === steps.length - 1 ? 2200 : 950);
    return () => window.clearTimeout(t);
  }, [playing, i, steps.length]);

  const onText = (v: string) => {
    setText(v);
    const xs = parse(v);
    if (xs) {
      setData(xs);
      setI(0);
    }
  };
  const valid = parse(text) !== null;

  // Hình cột
  const W = 460;
  const H = 260;
  const n = st.conns.length;
  const max = Math.max(...steps[steps.length - 1].conns, 4);
  const gap = 18;
  const bw = Math.min(78, (W - gap * (n + 1)) / n);
  const x0 = (W - (bw * n + gap * (n - 1))) / 2;
  const base = H - 34;
  const unit = (base - 46) / max;

  return (
    <div className="hero-demo">
      <div className="hd-viz">
        <span className="hd-sticker">xem trạng thái thay đổi</span>
        <svg viewBox={`0 0 ${W} ${H}`} className="hd-svg" role="img" aria-label={`Số kết nối của các server: ${st.conns.join(', ')}`}>
          {st.conns.map((c, k) => {
            const h = Math.max(10, c * unit);
            const x = x0 + k * (bw + gap);
            const y = base - h;
            const cls = k === st.best ? 'is-best' : k === st.s ? 'is-cur' : '';
            return (
              <g key={k} className={`hd-bar ${cls}`}>
                <path transform={`translate(${x} ${y})`} d={sketchRect(bw, h, 9, k * 13 + c * 7 + 1, 0.9)} />
                <text x={x + bw / 2} y={y - 9} textAnchor="middle" className="hd-val">
                  {c}
                </text>
                <text x={x + bw / 2} y={base + 20} textAnchor="middle" className="hd-name">
                  S{k + 1}
                </text>
                {k === st.best && (
                  <text x={x + bw / 2} y={y - 30} textAnchor="middle" className="hd-tag">
                    best
                  </text>
                )}
                {k === st.s && k !== st.best && (
                  <text x={x + bw / 2} y={y - 30} textAnchor="middle" className="hd-tag is-s">
                    s
                  </text>
                )}
              </g>
            );
          })}
          <path d={`M10 ${base + 1} Q ${W / 2} ${base + 3} ${W - 10} ${base}`} className="hd-base" />
        </svg>
        <div className="hd-player">
          <input
            type="range"
            min={0}
            max={steps.length - 1}
            value={i}
            onChange={(e) => {
              setI(Number(e.target.value));
              setPlaying(false);
            }}
            aria-label="Bước"
          />
          <div className="hd-btns">
            <button onClick={() => (setPlaying(false), setI((x) => Math.max(0, x - 1)))} aria-label="Bước trước">
              <IconPrev />
            </button>
            <button className="is-play" onClick={() => setPlaying((p) => !p)} aria-label={playing ? 'Tạm dừng' : 'Chạy'}>
              {playing ? <IconPause /> : <IconPlay />}
            </button>
            <button onClick={() => (setPlaying(false), setI((x) => Math.min(steps.length - 1, x + 1)))} aria-label="Bước sau">
              <IconNext />
            </button>
          </div>
        </div>
      </div>

      <div className="hd-side">
        <div className="hd-file">lb.py</div>
        <pre className="hd-code sk" aria-label="Code">
          {CODE.map((ln, k) => (
            <div key={k} className={`hd-line ${st.line === k + 1 ? 'is-hl' : ''}`}>
              <span className="hd-ln">{k + 1}</span>
              <span>{hl(ln)}</span>
            </div>
          ))}
        </pre>
        <p className="hd-note" aria-live="polite">
          <b>#{st.req}</b> {st.note}
        </p>
        <label className="hd-try">
          <span>Thử số của bạn:</span>
          <span className="hd-input sk">
            <input className={valid ? '' : 'is-bad'} value={text} onChange={(e) => onText(e.target.value)} spellCheck={false} aria-invalid={!valid} />
          </span>
        </label>
      </div>
    </div>
  );
}
