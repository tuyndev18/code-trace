import { useState } from 'react';
import { useProgress } from '../engine/progress';
import { useMastered } from '../engine/mastery';
import { LEVEL_COLOR, PHASES, TRACK, phaseLessons, trackLessons, type Level, type Phase } from '../lessons/track';
import type { Lesson } from '../engine/types';
import { mastery, todayKey, useMeReady, usePractice, useServerToday } from '../engine/me';
import { phaseItems } from '../practice';
import { PhaseDots } from './Review';
import { LEVELS as LEVEL_INFO } from '../engine/types';
import { href } from '../router';
import { IconArrow } from '../engine/Icons';
import { ProgressBar } from './Home';
import { KIND_META, KIND_ORDER } from '../practice/grade';
import { Journey, type JRow, type JState } from './Journey';

const LEVELS: Level[] = LEVEL_INFO.map((l) => l.id);

/**
 * Cuối mỗi chặng: luyện tập có đáp án (chấm màu = mức nắm vững từng câu), mini project, bài đọc thêm.
 * Đóng lại vẫn thấy hàng chấm để biết chặng này đã nắm tới đâu.
 */
function PhaseCheck({ phase, extra }: { phase: Phase; extra: Lesson[] }) {
  const ready = useMeReady();
  const state = usePractice();
  const today = todayKey(useServerToday());
  const items = phaseItems(phase.key);
  const ok = items.filter((it) => mastery(state.get(it.id)) === 2).length;
  const due = items.filter((it) => (state.get(it.id)?.dueDay ?? '9') <= today).length;
  return (
    <details className="j-more sk">
      <summary>
        <span className="j-more-title">🎯 Luyện tập</span>
        {ready ? (
          <>
            <PhaseDots items={items} state={state} today={today} />
            <small className="muted">
              {ok}/{items.length}
            </small>
            {due > 0 && (
              <span className="chip is-due" title={`${due} câu đến hạn`}>
                ⏰ {due}
              </span>
            )}
          </>
        ) : (
          <small className="muted">{items.length} câu</small>
        )}
        <span className="j-more-tag" title={phase.project}>
          🛠 Mini project
        </span>
      </summary>
      <div className="j-practice">
        <a className="btn is-primary j-review" href={href.review(phase.key)}>
          🎯 Luyện {items.length} câu <IconArrow />
        </a>
        <span className="j-kinds muted small">
          {KIND_ORDER.map((k) => {
            const n = items.filter((it) => it.kind === k).length;
            return n ? (
              <span key={k} title={`${KIND_META[k].label}: ${KIND_META[k].hint}`}>
                {KIND_META[k].icon} {n}
              </span>
            ) : null;
          })}
        </span>
      </div>
      <div className="j-project">
        <span aria-hidden>🛠</span>
        <div>
          <b>Mini project</b>
          <p>{phase.project}</p>
        </div>
      </div>
      {extra.length > 0 && (
        <p className="j-extra">
          <span title="Đọc thêm">📖</span>{' '}
          {extra.map((l, i) => (
            <span key={l.id}>
              {i > 0 && ' · '}
              <a href={href.lesson(l)}>{l.short}</a>
            </span>
          ))}
        </p>
      )}
    </details>
  );
}


/** Lộ trình học: toàn bộ chương trình thành một hành trình có thứ tự, từ Fresher tới Senior. */
export function PathPage() {
  const done = useProgress();
  const mastered = useMastered();
  const signedIn = useMeReady();
  const [level, setLevel] = useState<Level | 'all'>('all');
  const all = trackLessons();
  const d = all.filter((l) => done.has(l.id)).length;
  const next = all.find((l) => !l.draft && !done.has(l.id));

  const rows: JRow[] = PHASES.filter((p) => level === 'all' || p.level === level).map((p) => {
    const core = phaseLessons(p);
    const extra = phaseLessons(p, 'extra');
    const state = (id: string, draft?: boolean): JState => (mastered.has(id) ? 'mastered' : done.has(id) ? 'done' : draft ? 'draft' : id === next?.id ? 'next' : 'todo');
    return {
      key: p.key,
      n: p.n,
      kicker: p.level,
      title: p.title,
      desc: p.outcome,
      color: LEVEL_COLOR[p.level],
      done: core.filter((l) => done.has(l.id)).length,
      mastered: signedIn ? core.filter((l) => mastered.has(l.id)).length : undefined,
      total: core.length,
      groups: [{ title: 'Bài cốt lõi', lessons: core.map((l) => ({ l, state: state(l.id, l.draft) })) }],
      extra: <PhaseCheck phase={p} extra={extra} />,
    };
  });


  return (
    <div className="page path-page">
      <header className="page-head">
        <h1 className="page-title">Lộ trình học</h1>
        <p className="page-sub">{TRACK.description}</p>
        <p className="page-note">
          Lộ trình chọn sẵn bài cốt lõi từ nhiều <a href={href.library()}>chủ đề</a> và xếp theo thứ tự nên học. Muốn học sâu một mảng thì vào
          từng chủ đề.
        </p>
        <div className="path-progress">
          <div>
            <ProgressBar value={d} total={all.length} />
            <small>
              Đã xem {d}/{all.length} bài cốt lõi
              {signedIn && <> · đã nắm {all.filter((l) => mastered.has(l.id)).length}</>}
            </small>
          </div>
          {next && (
            <a className="btn is-primary" href={href.lesson(next)}>
              {d > 0 ? 'Học tiếp' : 'Bắt đầu lộ trình'} <IconArrow />
            </a>
          )}
        </div>
      </header>

      <div className="level-ladder" role="tablist" aria-label="Lọc theo cấp độ">
        <button role="tab" aria-selected={level === 'all'} className={`ladder-step ${level === 'all' ? 'is-on' : ''}`} onClick={() => setLevel('all')}>
          <b>Tất cả</b>
          <small>{PHASES.length} chặng</small>
        </button>
        {LEVEL_INFO.map((lv) => {
          const phases = PHASES.filter((p) => p.level === lv.id);
          const core = phases.flatMap((p) => p.core);
          const d = core.filter((id) => done.has(id)).length;
          return (
            <button
              key={lv.id}
              role="tab"
              aria-selected={level === lv.id}
              className={`ladder-step lvl-${lv.id.toLowerCase()} ${level === lv.id ? 'is-on' : ''}`}
              onClick={() => setLevel(lv.id)}
              title={lv.desc}
            >
              <b>{lv.id}</b>
              <small>{lv.years}</small>
              <ProgressBar value={d} total={core.length} />
              <small>
                {phases.length} chặng · {d}/{core.length} đã xem
                {signedIn && <> · {core.filter((id) => mastered.has(id)).length} nắm</>}
              </small>
            </button>
          );
        })}
      </div>
      <p className="seg-desc">
        {level === 'all'
          ? `${PHASES.length} chặng qua ${LEVELS.length} cấp độ: ${LEVELS.join(' → ')}. Chọn một cấp độ để xem riêng.`
          : `${level} (${LEVEL_INFO.find((l) => l.id === level)!.years}): ${LEVEL_INFO.find((l) => l.id === level)!.desc.toLowerCase()}.`}
      </p>

      <Journey rows={rows} />
    </div>
  );
}
