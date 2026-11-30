import type { CSSProperties, ReactNode } from 'react';
import type { Lesson } from '../engine/types';
import { minutesOf } from '../lessons/courses';
import { href } from '../router';

export type JState = 'done' | 'next' | 'todo' | 'draft';

export interface JRow {
  key: string;
  n: number;
  title: string;
  /** Dòng nhỏ phía trên tiêu đề (vd: cấp độ). */
  kicker?: string;
  desc?: string;
  /** Màu của chặng (giá trị CSS, vd 'var(--c-net)'). */
  color: string;
  done: number;
  total: number;
  groups: { title: string; lessons: { l: Lesson; state: JState }[] }[];
  /** Nội dung thêm ở cuối thẻ (câu hỏi tự kiểm tra, mini project...). */
  extra?: ReactNode;
}

const MARK: Record<JState, string> = { done: '✓', next: '', todo: '', draft: '' };

/** Lộ trình dạng đường uốn lượn: mỗi chặng là một vòng tròn đánh số trên đường đi, nội dung so le hai bên. */
export function Journey({ rows, showLevel = false }: { rows: JRow[]; /** Hiện nhãn cấp độ cạnh từng bài. */ showLevel?: boolean }) {
  return (
    <ol className="journey">
      {rows.map((r, i) => {
        const side = i % 2 === 0 ? 'is-right' : 'is-left';
        const last = i === rows.length - 1;
        return (
          <li key={r.key} id={`step-${r.key}`} className={`j-row ${side}`} style={{ '--jc': r.color } as CSSProperties}>
            <div className="j-axis" aria-hidden>
              <span className={`j-circle ${r.done === r.total && r.total > 0 ? 'is-done' : ''}`}>{r.done === r.total && r.total > 0 ? '✓' : r.n}</span>
              {!last && (
                <svg className="j-wire" viewBox="0 0 40 100" preserveAspectRatio="none">
                  <path d={i % 2 === 0 ? 'M20 0 C 34 25, 6 55, 22 100' : 'M20 0 C 6 30, 36 60, 18 100'} />
                </svg>
              )}
            </div>
            <div className="j-body">
              <header className="j-head">
                {r.kicker && <span className="j-kicker">{r.kicker}</span>}
                <h3>{r.title}</h3>
                {r.desc && <p>{r.desc}</p>}
                <span className="j-count">
                  {r.done}/{r.total} bài
                </span>
              </header>
              {r.groups.map((g) => (
                <div key={g.title} className="j-card sk">
                  <div className="j-card-title">
                    <i className="j-ring" />
                    {g.title}
                  </div>
                  <ul>
                    {g.lessons.map(({ l, state }) => (
                      <li key={l.id} className={`j-lesson is-${state}`}>
                        <a href={href.lesson(l)} title={l.summary}>
                          <i className="j-dot">{MARK[state]}</i>
                          <span className="j-title">{l.title}</span>
                          {showLevel && l.level && <span className={`j-lvl lvl-${l.level.toLowerCase()}`}>{l.level}</span>}
                          {state === 'next' && <span className="j-tag">Học tiếp</span>}
                          {state === 'draft' ? <span className="j-tag is-soon">Sắp có</span> : <small>{minutesOf(l)}′</small>}
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
              {r.extra}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
