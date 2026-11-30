import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../engine/auth';
import { LoginOptions } from '../engine/AccountButton';
import { addDays, fmtDay, mastery, todayKey, useMeReady, usePractice, useServerToday, type PState } from '../engine/me';
import { useProgress } from '../engine/progress';
import { LEVELS } from '../engine/types';
import { LEVEL_COLOR, PHASES } from '../lessons/track';
import { lessonById } from '../lessons';
import { ITEMS, itemById, phaseItems, type PracticeItem } from '../practice';
import { PracticeCard } from '../engine/PracticeCard';
import { href } from '../router';
import { ProgressBar } from './Home';
import { ConfDots, Ring } from '../engine/Meter';

/** Số mục mới (chưa làm lần nào) đưa vào mỗi lượt luyện "hôm nay". */
const NEW_PER_SESSION = 6;
const phaseOf = (key: string) => PHASES.find((p) => p.key === key)!;

/** Trang Luyện tập: câu hỏi có đáp án, gặp lại theo lịch dựa trên kết quả thật. */
export function ReviewPage() {
  const auth = useAuth();
  const ready = useMeReady();
  if (auth.status === 'loading' || (auth.status === 'user' && !ready)) return <div className="page muted">Đang tải…</div>;
  if (auth.status !== 'user') {
    const canLogin = auth.status === 'anon' && auth.available;
    return (
      <div className="page me-page">
        <section className="me-empty">
          <h1>🎯 Luyện tập</h1>
          <p className="muted">
            Tình huống thực tế và câu hỏi phỏng vấn có đáp án, lời giải thích. Câu sai gặp lại ngày mai, câu đúng giãn dần. Đăng nhập để lưu
            kết quả và lịch ôn.
          </p>
          {canLogin && auth.status === 'anon' ? (
            <LoginOptions providers={auth.providers} returnTo="/review" />
          ) : (
            <p className="muted small">Đăng nhập chưa được bật trên máy chủ này (xem docs/SERVER.md).</p>
          )}
        </section>
      </div>
    );
  }
  return <Practice />;
}

interface Run {
  /** 'due' (hôm nay) hoặc key chặng. */
  mode: string;
  ids: string[];
  pos: number;
  results: (0 | 1 | 2)[];
}

function Practice() {
  const state = usePractice();
  const today = todayKey(useServerToday());
  const done = useProgress();

  const due = ITEMS.filter((it) => {
    const s = state.get(it.id);
    return s && s.dueDay <= today;
  });
  // Mục mới: thuộc chặng đã học ít nhất một bài cốt lõi; trắc nghiệm trước (nhanh, có giải thích), câu phỏng vấn sau
  const fresh = ITEMS.filter((it) => !state.has(it.id) && phaseOf(it.phase)?.core.some((id) => done.has(id))).sort(
    (a, b) => Number(a.kind === 'open') - Number(b.kind === 'open'),
  );

  const [run, setRun] = useState<Run | null>(null);
  const start = (mode: string) => {
    const ids =
      mode === 'due'
        ? [
            ...[...due].sort((a, b) => state.get(a.id)!.dueDay.localeCompare(state.get(b.id)!.dueDay) || state.get(a.id)!.result - state.get(b.id)!.result),
            ...fresh.slice(0, NEW_PER_SESSION),
          ].map((it) => it.id)
        : phaseItems(mode).map((it) => it.id);
    setRun({ mode, ids, pos: 0, results: [] });
    window.scrollTo({ top: 0 });
  };

  // /review?phase=<key>: vào thẳng lượt luyện của chặng đó (link từ Lộ trình / Hồ sơ)
  useEffect(() => {
    const url = new URL(window.location.href);
    const ph = url.searchParams.get('phase');
    if (!ph) return;
    url.searchParams.delete('phase');
    window.history.replaceState(window.history.state, '', url.pathname + url.search);
    if (PHASES.some((p) => p.key === ph)) start(ph);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const solid = ITEMS.filter((it) => mastery(state.get(it.id)) === 2).length;
  const attempts = [...state.values()].reduce((n, s) => n + s.attempts, 0);
  const correct = [...state.values()].reduce((n, s) => n + s.correct, 0);
  const upcoming = useMemo(
    () =>
      Array.from({ length: 7 }, (_, i) => {
        const d = addDays(today, i + 1);
        let n = 0;
        state.forEach((s) => s.dueDay === d && n++);
        return { d, n };
      }),
    [state, today],
  );
  const maxUp = Math.max(1, ...upcoming.map((u) => u.n));

  if (run) return <RunView run={run} setRun={setRun} state={state} today={today} />;

  const todayCount = due.length + Math.min(NEW_PER_SESSION, fresh.length);
  return (
    <div className="page rv-page">
      <header className="rv-head" title="Tình huống và câu hỏi phỏng vấn có đáp án. Sai → gặp lại ngày mai; đúng → giãn dần tới vài tuần">
        <h1 className="page-title">🎯 Luyện tập</h1>
      </header>

      <section className="rv-today sk">
        <div className="rv-today-main">
          <Ring value={solid} total={ITEMS.length} size={92} stroke={8} title={`Vững ${solid}/${ITEMS.length} câu của cả lộ trình`} />
          <div className="rv-today-text">
            {todayCount > 0 ? (
              <>
                <b className="rv-big">{todayCount}</b>
                <span className="rv-big-sub">câu hôm nay</span>
                <div className="chip-row">
                  {due.length > 0 && (
                    <span className="chip is-due" title="Đến hạn gặp lại">
                      ⏰ {due.length}
                    </span>
                  )}
                  {fresh.length > 0 && (
                    <span className="chip" title="Câu mới từ các chặng bạn đang học">
                      ✨ {Math.min(NEW_PER_SESSION, fresh.length)} mới
                    </span>
                  )}
                  {attempts > 0 && (
                    <span className="chip" title={`Đúng ${correct}/${attempts} lần làm`}>
                      🎯 {Math.round((correct / attempts) * 100)}%
                    </span>
                  )}
                </div>
              </>
            ) : (
              <>
                <b className="rv-big">✓</b>
                <span className="rv-big-sub" title="Học thêm bài để mở câu mới, hoặc chọn một chặng bên dưới">
                  {state.size ? 'Hôm nay đã xong' : 'Học một bài để mở câu hỏi'}
                </span>
              </>
            )}
          </div>
          {todayCount > 0 && (
            <button className="btn is-primary is-lg rv-go" onClick={() => start('due')}>
              Bắt đầu →
            </button>
          )}
        </div>
        <div className="rv-today-side">
          <small className="today-kicker">📆 7 ngày tới</small>
          <div className="rv-forecast" aria-label="Số câu đến hạn mỗi ngày">
            {upcoming.map((u) => (
              <div key={u.d} title={`${fmtDay(u.d, { weekday: 'long', day: 'numeric', month: 'numeric' })}: ${u.n} câu`}>
                <small>{u.n || ''}</small>
                <i style={{ height: `${(u.n / maxUp) * 100}%` }} />
                <span>{fmtDay(u.d, { weekday: 'short' }).replace('Thứ ', 'T')}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="rv-free">
        <div className="rv-free-head" title="Luyện mọi câu của một chặng, kể cả câu chưa đến hạn (ví dụ trước buổi phỏng vấn)">
          <h2>Theo chặng</h2>
          <MasteryLegend />
        </div>
        <div className="rv-cols">
          {LEVELS.map((lv) => {
            const phases = PHASES.filter((p) => p.level === lv.id);
            const its = ITEMS.filter((it) => phases.some((p) => p.key === it.phase));
            const ok = its.filter((it) => mastery(state.get(it.id)) === 2).length;
            return (
              <div key={lv.id} className={`rv-col lvl-${lv.id.toLowerCase()}`}>
                <header title={`${lv.years} · ${lv.desc}`}>
                  <b>{lv.id}</b>
                  <small>
                    {ok}/{its.length}
                  </small>
                  <ProgressBar value={ok} total={its.length} />
                </header>
                <ul>
                  {phases.map((p) => {
                    const pi = its.filter((it) => it.phase === p.key);
                    if (!pi.length) return null;
                    const d = pi.filter((it) => (state.get(it.id)?.dueDay ?? '9') <= today).length;
                    return (
                      <li key={p.key}>
                        <button onClick={() => start(p.key)} title={`Luyện ${pi.length} câu: ${p.title}`}>
                          <span className="rv-col-n">{p.n}</span>
                          <span className="rv-col-body">
                            <span className="rv-col-title">{p.title}</span>
                            <PhaseDots items={pi} state={state} today={today} />
                          </span>
                          {d > 0 && (
                            <span className="rv-due-pill" title={`${d} câu đến hạn`}>
                              {d}
                            </span>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}

export function MasteryLegend() {
  return (
    <span className="legend-row muted small">
      <i className="cdot c2" /> vững <i className="cdot c1" /> đang nhớ <i className="cdot c0" /> sai <i className="cdot cx" /> chưa làm
    </span>
  );
}

/** Một chấm cho mỗi câu của chặng, màu theo mức nắm vững; viền đỏ = đến hạn. */
export function PhaseDots({ items, state, today }: { items: PracticeItem[]; state: Map<string, Pick<PState, 'result' | 'interval' | 'dueDay'>>; today: string }) {
  return (
    <ConfDots
      levels={items.map((it) => mastery(state.get(it.id)))}
      due={items.map((it) => (state.get(it.id)?.dueDay ?? '9') <= today)}
    />
  );
}

function RunView({ run, setRun, state, today }: { run: Run; setRun: (r: Run | null) => void; state: Map<string, PState>; today: string }) {
  const id = run.ids[run.pos];
  const item = id ? itemById(id) : undefined;

  if (!item) {
    const ok = run.results.filter((r) => r === 2).length;
    const part = run.results.filter((r) => r === 1).length;
    const wrongIds = run.ids.filter((_, i) => run.results[i] === 0);
    // Bài nên xem lại: gom từ các câu sai
    const revisit = [...new Set(wrongIds.map((i) => itemById(i)?.lesson).filter(Boolean) as string[])].map((l) => lessonById(l)).filter(Boolean);
    const nextDue = [...state.values()]
      .map((s) => s.dueDay)
      .filter((d) => d > today)
      .sort()[0];
    return (
      <div className="page rv-page">
        <section className="rv-done sk">
          {run.results.length ? (
            <>
              <Ring value={ok} total={run.results.length} size={110} stroke={9} label={`${ok}/${run.results.length}`} title={`Đúng ${ok}/${run.results.length} câu`} />
              <div className="chip-row rv-done-chips">
                <span className="chip r2">✓ {ok}</span>
                {part > 0 && <span className="chip r1">◐ {part}</span>}
                {wrongIds.length > 0 && <span className="chip r0">✗ {wrongIds.length}</span>}
              </div>
              {revisit.length > 0 && (
                <div className="rv-revisit">
                  <small>📖 Nên xem lại</small>
                  <div className="chip-row">
                    {revisit.map((l) => (
                      <a key={l!.id} className="chip" href={href.lesson(l!)}>
                        {l!.short}
                      </a>
                    ))}
                  </div>
                </div>
              )}
            </>
          ) : (
            <p className="muted">Chưa có câu nào ở đây. Học thêm bài trong lộ trình để mở câu mới.</p>
          )}
          {nextDue && <p className="muted small">⏰ Lần tới: {fmtDay(nextDue, { weekday: 'long', day: 'numeric', month: 'numeric' })}</p>}
          <div className="me-privacy-row" style={{ justifyContent: 'center' }}>
            <button className="btn" onClick={() => setRun(null)}>
              ← Luyện tập
            </button>
            {wrongIds.length > 0 && (
              <button className="btn" onClick={() => setRun({ mode: run.mode, ids: wrongIds, pos: 0, results: [] })}>
                ↺ Làm lại {wrongIds.length} câu sai
              </button>
            )}
            <a className="btn is-primary" href={href.path()}>
              Học tiếp →
            </a>
          </div>
        </section>
      </div>
    );
  }

  const phase = phaseOf(item.phase);
  return (
    <div className="page rv-page">
      <div className="rv-top">
        <button className="btn" onClick={() => setRun(null)}>
          ← Dừng
        </button>
        <div className="rv-progress">
          <ProgressBar value={run.pos} total={run.ids.length} />
          <small>
            {run.pos + 1}/{run.ids.length} · <span className={`level-badge lvl-${phase.level.toLowerCase()}`}>{phase.level}</span> Chặng {phase.n}: {phase.title}
          </small>
        </div>
      </div>
      <div className="rv-card sk" style={{ '--lvl': LEVEL_COLOR[phase.level] } as React.CSSProperties}>
        <PracticeCard
          key={`${run.pos}-${item.id}`}
          item={item}
          prev={state.get(item.id)}
          onNext={(r) => {
            setRun({ ...run, pos: run.pos + 1, results: [...run.results, r] });
            window.scrollTo({ top: 0 });
          }}
        />
      </div>
    </div>
  );
}
