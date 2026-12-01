import { useCallback, useEffect, useMemo, useState } from 'react';
import { masteredSet } from '../engine/mastery';
import { loginUrl, logout, PROVIDER_LABEL, unlinkProvider, useAuth, type Provider } from '../engine/auth';
import { LoginOptions, ProviderMark } from '../engine/AccountButton';
import {
  addDays,
  deleteAccount,
  fmtDay,
  fmtDuration,
  getAllNotes,
  getSessions,
  getSummary,
  revokeOtherSessions,
  revokeSession,
  saveGoal,
  type SessionInfo,
  type Summary,
} from '../engine/me';
import { LEVELS, SECTIONS } from '../engine/types';
import { lessonById } from '../lessons';
import { courseLessons, courseOf } from '../lessons/courses';
import { PHASES, phaseLessons, trackLessons } from '../lessons/track';
import { href } from '../router';
import { ProgressBar } from './Home';
import { Ring } from '../engine/Meter';
import { MasteryLegend, PhaseDots } from './Review';
import { phaseItems } from '../practice';

/** Thời điểm SQLite (UTC, "YYYY-MM-DD HH:MM:SS") → Date. */
const sqlTime = (s: string) => new Date(s.replace(' ', 'T') + 'Z');

/** Trang Hồ sơ học tập của người đã đăng nhập. */
export function MePage() {
  const auth = useAuth();
  const [data, setData] = useState<Summary | null>(null);
  const [err, setErr] = useState(false);

  const reload = useCallback(() => {
    getSummary()
      .then(setData)
      .catch(() => setErr(true));
  }, []);
  useEffect(() => {
    if (auth.status === 'user') reload();
  }, [auth.status, reload]);

  if (auth.status === 'loading') return <div className="page muted">Đang tải…</div>;
  if (auth.status !== 'user') {
    const canLogin = auth.status === 'anon' && auth.available;
    return (
      <div className="page me-page">
        <section className="me-empty">
          <h1>Hồ sơ học tập</h1>
          <p className="muted">
            Đăng nhập để lưu tiến độ trên mọi thiết bị, đặt mục tiêu tuần, theo dõi thời gian học và chuỗi ngày học, ôn câu hỏi phỏng vấn
            theo lịch, lưu bài và ghi chú cho từng bài.
          </p>
          {canLogin && auth.status === 'anon' ? (
            <LoginOptions providers={auth.providers} returnTo="/me" />
          ) : (
            <p className="muted small">Đăng nhập chưa được bật trên máy chủ này (xem docs/SERVER.md).</p>
          )}
        </section>
      </div>
    );
  }
  if (err) return <div className="page">Không tải được hồ sơ. Hãy thử tải lại trang.</div>;
  if (!data) return <div className="page muted">Đang tải hồ sơ…</div>;
  return <Profile data={data} reload={reload} />;
}

type Tab = 'overview' | 'track' | 'notes' | 'account';
const TABS: { key: Tab; icon: string; label: string }[] = [
  { key: 'overview', icon: '◎', label: 'Tổng quan' },
  { key: 'track', icon: '🧭', label: 'Lộ trình' },
  { key: 'notes', icon: '✎', label: 'Ghi chú' },
  { key: 'account', icon: '⚙', label: 'Tài khoản' },
];
const readTab = (): Tab => {
  const t = new URLSearchParams(window.location.search).get('tab');
  return TABS.some((x) => x.key === t) ? (t as Tab) : 'overview';
};

/**
 * Hồ sơ chia tab; mỗi tab ít chữ, số liệu thể hiện bằng hình (vòng, cột, chấm), chi tiết trong tooltip:
 *   Tổng quan  việc hôm nay (học tiếp, luyện tập, mục tiêu tuần) → 4 chỉ số → thời gian & lịch học → hoạt động, huy hiệu
 *   Lộ trình   tiến độ từng chặng, nhóm theo cấp độ
 *   Ghi chú    sổ ghi chú + bài đã lưu
 *   Tài khoản  thiết bị, cách đăng nhập, dữ liệu
 */
function Profile({ data, reload }: { data: Summary; reload: () => void }) {
  const [tab, setTabRaw] = useState<Tab>(readTab);
  const setTab = (t: Tab) => {
    setTabRaw(t);
    history.replaceState(null, '', t === 'overview' ? '/me' : `/me?tab=${t}`);
  };
  const doneSet = useMemo(() => new Set(data.done.map((d) => d.lessonId)), [data]);

  return (
    <div className="page me-page">
      <header className="me-head">
        {data.user.avatarUrl && <img src={data.user.avatarUrl} alt="" width={56} height={56} referrerPolicy="no-referrer" />}
        <div>
          <h1>{data.user.name ?? data.user.login}</h1>
          <p className="muted small" title={`Học cùng CodeTrace từ ${sqlTime(data.user.createdAt).toLocaleDateString('vi-VN')}`}>
            @{data.user.login}
          </p>
        </div>
        {data.streak.current > 0 && (
          <span className="streak-flame" title={`Chuỗi ${data.streak.current} ngày học liên tiếp (dài nhất ${data.streak.best})`}>
            🔥 {data.streak.current}
          </span>
        )}
      </header>

      <nav className="me-tabs" role="tablist" aria-label="Hồ sơ học tập">
        {TABS.map((t) => (
          <button key={t.key} role="tab" aria-selected={tab === t.key} className={tab === t.key ? 'is-on' : ''} onClick={() => setTab(t.key)}>
            <span aria-hidden>{t.icon}</span>
            {t.label}
            {t.key === 'notes' && data.notes.length + data.bookmarks.length > 0 && <small>{data.notes.length + data.bookmarks.length}</small>}
          </button>
        ))}
      </nav>

      {tab === 'overview' && <Overview data={data} doneSet={doneSet} reload={reload} />}
      {tab === 'track' && <TrackProgress data={data} doneSet={doneSet} />}
      {tab === 'notes' && (
        <div className="me-cols me-cols-notes">
          <Notebook count={data.notes.length} />
          <Bookmarks data={data} />
        </div>
      )}
      {tab === 'account' && (
        <>
          <Sessions />
          <LinkedAccounts />
          <Privacy login={data.user.login} />
        </>
      )}
    </div>
  );
}

/* ---------------- Tab Tổng quan ---------------- */
function Overview({ data, doneSet, reload }: { data: Summary; doneSet: Set<string>; reload: () => void }) {
  const track = trackLessons();
  const trackDone = track.filter((l) => doneSet.has(l.id)).length;
  const next = track.find((l) => !l.draft && !doneSet.has(l.id));
  const last = data.user.lastLesson ? lessonById(data.user.lastLesson) : undefined;
  // Bài đang học dở (đã mở, chưa xong) ưu tiên hơn bài kế tiếp của lộ trình
  const resume = last && !doneSet.has(last.id) ? last : next;
  const resumePhase = resume ? PHASES.find((p) => p.core.includes(resume.id)) : undefined;
  const levelOf = (lv: string) => LEVELS.find((x) => x.id === lv);

  return (
    <>
      <section className="me-today" aria-label="Hôm nay">
        <div className="today-card">
          <small className="today-kicker">▶ Học tiếp</small>
          {resume ? (
            <>
              <b className="today-title">{resume.title}</b>
              {resumePhase && (
                <span className={`chip lvl-${resumePhase.level.toLowerCase()} chip-lvl`} title={levelOf(resumePhase.level)?.desc}>
                  {resumePhase.level} · chặng {resumePhase.n}
                </span>
              )}
              <a className="btn is-primary" href={href.lesson(resume)}>
                {resume === last ? 'Học tiếp' : 'Bắt đầu'} →
              </a>
            </>
          ) : (
            <b className="today-title">📌 Xong lộ trình</b>
          )}
        </div>

        <div className={`today-card ${data.review.due > 0 ? 'is-due' : ''}`}>
          <small className="today-kicker">🎯 Luyện tập</small>
          <div className="today-big" title={`Đã làm ${data.review.tried} câu · đúng ${data.review.correct}/${data.review.attempts} lần`}>
            {data.review.due > 0 ? (
              <>
                <b>{data.review.due}</b> câu đến hạn
              </>
            ) : (
              <>
                <b>✓</b> {data.review.tried > 0 ? 'xong hôm nay' : 'chưa làm câu nào'}
              </>
            )}
          </div>
          <a className={`btn ${data.review.due > 0 ? 'is-primary' : ''}`} href={href.review()}>
            {data.review.due > 0 ? 'Luyện ngay →' : 'Mở Luyện tập'}
          </a>
        </div>

        <GoalCard data={data} doneSet={doneSet} onSaved={reload} />
      </section>

      <section className="me-card">
        <h2>Phòng điều tra sự cố</h2>
        <p className="muted">Tự chọn log, metrics và trace để tìm nguyên nhân. Lưu sổ điều tra, kiểm chứng cách sửa và nhận ca phù hợp với kết quả học của bạn.</p>
        <a className="btn is-primary" href={href.incidents()}>Nhận ca điều tra →</a>
      </section>

      <section className="me-card">
        <h2>Vận dụng: thử thách sửa hệ thống</h2>
        <p className="muted">Tìm nút thắt, tối ưu trong ngân sách và kiểm chứng bằng số liệu. Lưu giả thuyết, thí nghiệm và giải thích vào tài khoản.</p>
        <a className="btn is-primary" href={href.challenges()}>Mở phòng thực hành →</a>
      </section>

      <section className="me-kpis">
        <div className="kpi" title={`${trackDone}/${track.length} bài cốt lõi của lộ trình`}>
          <Ring value={trackDone} total={track.length} size={54} stroke={6} />
          <span>Lộ trình</span>
        </div>
        <div className="kpi" title={`Chuỗi hiện tại · dài nhất ${data.streak.best} ngày`}>
          <b>🔥 {data.streak.current}</b>
          <span>ngày liên tiếp</span>
        </div>
        <div className="kpi" title={`Đã học ${data.activeDays} ngày`}>
          <b>⏱ {data.totalSeconds ? fmtDuration(data.totalSeconds) : '0'}</b>
          <span>tổng thời gian</span>
        </div>
        <div className="kpi" title="Bài đã hoàn thành (cả ngoài lộ trình)">
          <b>✓ {data.done.length}</b>
          <span>bài xong</span>
        </div>
      </section>

      <div className="me-cols">
        <StudyTimeCard data={data} />
        <section className="me-card">
          <header className="card-head">
            <h2>📅 Lịch học</h2>
            <span className="chip" title="Số ngày có học">
              {data.activeDays} ngày
            </span>
          </header>
          <Heatmap days={data.activityDays} />
        </section>
      </div>

      <div className="me-cols">
        <RecentActivity data={data} />
        <Badges data={data} doneSet={doneSet} />
      </div>
    </>
  );
}

const ACT_ICON = { visit: '▶', done: '✓', review: '🎯' } as const;
const ACT_NAME = { visit: 'Học', done: 'Hoàn thành', review: 'Luyện tập' } as const;

/** Hoạt động gần đây: icon theo loại, gộp lượt trùng (cùng loại, cùng bài), giữ lần mới nhất. */
function RecentActivity({ data }: { data: Summary }) {
  const seen = new Set<string>();
  const items = data.recent.filter((a) => {
    const k = `${a.kind}:${a.lessonId}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const when = (at: string) => {
    const d = sqlTime(at);
    const days = Math.floor((Date.now() - d.getTime()) / 86_400_000);
    return days === 0 ? d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) : days === 1 ? 'hôm qua' : `${days} ngày`;
  };
  return (
    <section className="me-card">
      <header className="card-head">
        <h2>🕘 Gần đây</h2>
      </header>
      {items.length === 0 ? (
        <p className="muted small">Chưa có.</p>
      ) : (
        <ul className="act-list">
          {items.slice(0, 7).map((a, i) => {
            const p = a.kind === 'review' ? PHASES.find((x) => x.key === a.lessonId) : undefined;
            const l = a.kind !== 'review' ? lessonById(a.lessonId) : undefined;
            if (!p && !l) return null;
            return (
              <li key={i}>
                <span className={`act-ic ${a.kind}`} title={ACT_NAME[a.kind]} aria-label={ACT_NAME[a.kind]}>
                  {ACT_ICON[a.kind]}
                </span>
                <span className="act-text">
                  {p ? <a href={href.review(p.key)}>{p.title}</a> : <a href={href.lesson(l!)}>{l!.short}</a>}
                </span>
                <small className="muted">{when(a.at)}</small>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Huy hiệu dạng lưới icon: đã đạt thì có màu, chưa đạt thì xám kèm vòng tiến độ; chi tiết trong tooltip. */
function Badges({ data, doneSet }: { data: Summary; doneSet: Set<string> }) {
  const hours = data.totalSeconds / 3600;
  const all: { icon: string; name: string; v: number; of: number; tip: string }[] = [
    ...LEVELS.map((lv) => {
      const core = PHASES.filter((p) => p.level === lv.id).flatMap((p) => p.core);
      const d = core.filter((id) => doneSet.has(id)).length;
      return { icon: '🎓', name: lv.id, v: d, of: core.length, tip: `Đạt cấp ${lv.id}: ${d}/${core.length} bài cốt lõi` };
    }),
    ...[7, 30].map((n) => ({ icon: '🔥', name: `${n} ngày`, v: Math.min(n, data.streak.best), of: n, tip: `Chuỗi ${n} ngày học liên tiếp` })),
    ...[10, 50].map((n) => ({ icon: '⏱', name: `${n} giờ`, v: Math.min(n, hours), of: n, tip: `${n} giờ học thực tế (${fmtDuration(data.totalSeconds)})` })),
    { icon: '🎯', name: '100 câu đúng', v: Math.min(100, data.review.correct), of: 100, tip: `Làm đúng 100 lần (${data.review.correct})` },
    { icon: '✎', name: '10 ghi chú', v: Math.min(10, data.notes.length), of: 10, tip: `10 ghi chú (${data.notes.length})` },
  ];
  const got = all.filter((b) => b.v >= b.of).length;
  return (
    <section className="me-card">
      <header className="card-head">
        <h2>🏅 Huy hiệu</h2>
        <span className="chip">
          {got}/{all.length}
        </span>
      </header>
      <ul className="badge-grid">
        {all.map((b) => {
          const ok = b.v >= b.of;
          return (
            <li key={b.tip} className={ok ? 'is-got' : ''} title={b.tip}>
              <Ring value={b.v} total={b.of} size={52} stroke={4} label={<span className="badge-ic">{b.icon}</span>} color={ok ? '#e0a800' : undefined} />
              <small>{b.name}</small>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/* ---------------- Tab Lộ trình: mỗi cấp độ một khối, mỗi chặng một hàng (thanh bài + chấm câu hỏi) ---------------- */
function TrackProgress({ data, doneSet }: { data: Summary; doneSet: Set<string> }) {
  const state = new Map(data.practice.map((p) => [p.id, p]));
  const mastered = masteredSet(state);
  return (
    <div className="me-levels">
      <p className="legend-row muted small">
        <span title="Đã xem: xem hết mô phỏng. Đã nắm: làm đúng mọi câu luyện tập của bài.">▬ đã xem · ★ đã nắm</span>
        <span>
          🎯 <MasteryLegend />
        </span>
      </p>
      {LEVELS.map((lv) => {
        const phases = PHASES.filter((p) => p.level === lv.id);
        const core = phases.flatMap((p) => p.core);
        const d = core.filter((id) => doneSet.has(id)).length;
        const m = core.filter((id) => mastered.has(id)).length;
        return (
          <section key={lv.id} className={`me-card me-level lvl-${lv.id.toLowerCase()}`}>
            <header title={lv.desc}>
              <Ring value={d} total={core.length} size={48} stroke={5} color="var(--lvl)" />
              <div>
                <h2>{lv.id}</h2>
                <small className="muted">{lv.years}</small>
              </div>
              <span className="me-level-count" title={`Đã xem ${d}/${core.length} · đã nắm ${m}/${core.length}`}>
                {d}/{core.length} <small>★{m}</small>
              </span>
            </header>
            <ul className="phase-rows">
              {phases.map((p) => {
                const ls = phaseLessons(p);
                const pd = ls.filter((l) => doneSet.has(l.id)).length;
                const pm = ls.filter((l) => mastered.has(l.id)).length;
                const nextL = ls.find((l) => !l.draft && !doneSet.has(l.id));
                return (
                  <li key={p.key} className={pd === ls.length ? 'is-done' : ''} title={p.outcome}>
                    <span className="phase-n">{pd === ls.length ? '✓' : p.n}</span>
                    <span className="phase-main">
                      <b>{p.title}</b>
                      <ProgressBar value={pd} total={ls.length} />
                    </span>
                    <span className="phase-meta" title={`Đã xem ${pd}/${ls.length} · đã nắm ${pm}/${ls.length}`}>
                      {pd}/{ls.length} <small>★{pm}</small>
                    </span>
                    <PhaseDots items={phaseItems(p.key)} state={state} today={data.today} />
                    {nextL ? (
                      <a className="icon-act" href={href.lesson(nextL)} title={`Học: ${nextL.title}`} aria-label={`Học ${nextL.title}`}>
                        ▶
                      </a>
                    ) : (
                      <a className="icon-act" href={href.review(p.key)} title="Luyện tập chặng này" aria-label="Luyện tập chặng này">
                        🎯
                      </a>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function Bookmarks({ data }: { data: Summary }) {
  return (
    <section className="me-card">
      <header className="card-head">
        <h2>★ Đã lưu</h2>
        <span className="chip">{data.bookmarks.length}</span>
      </header>
      {data.bookmarks.length === 0 ? (
        <p className="muted small">Bấm ☆ ở đầu bài để lưu.</p>
      ) : (
        <ul className="me-list">
          {data.bookmarks.map((b) => {
            const l = lessonById(b.lessonId);
            return l ? (
              <li key={b.lessonId}>
                <a href={href.lesson(l)}>{l.title}</a>
                {l.level && <span className={`j-lvl lvl-${l.level.toLowerCase()}`}>{l.level}</span>}
              </li>
            ) : null;
          })}
        </ul>
      )}
    </section>
  );
}

/* ---------------- Mục tiêu tuần & hạn hoàn thành lộ trình ---------------- */
const GOAL_OPTIONS = [1, 2, 3, 5, 7, 10, 14];

function GoalCard({ data, doneSet, onSaved }: { data: Summary; doneSet: Set<string>; onSaved: () => void }) {
  const { weeklyGoal, goalDate } = data.user;
  const [editing, setEditing] = useState(false);
  const [goal, setGoal] = useState(weeklyGoal || 3);
  const [date, setDate] = useState(goalDate ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const remaining = trackLessons().filter((l) => !l.draft && !doneSet.has(l.id)).length;
  const dayNum = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;
  const plan = (g: number, d: string | null) => {
    if (!d) return null;
    const daysLeft = Math.round(dayNum(d) - dayNum(data.today));
    const weeksLeft = Math.max(1, Math.ceil(daysLeft / 7));
    return { daysLeft, need: Math.ceil(remaining / weeksLeft), onTrack: g > 0 && g >= Math.ceil(remaining / weeksLeft) };
  };
  const finishAt = (g: number) => (g > 0 && remaining > 0 ? addDays(data.today, Math.ceil(remaining / g) * 7) : null);

  const save = async (g: number, d: string | null) => {
    setBusy(true);
    setErr('');
    try {
      await saveGoal(g, d);
      setEditing(false);
      onSaved();
    } catch {
      setErr('Không lưu được mục tiêu, hãy thử lại.');
    } finally {
      setBusy(false);
    }
  };

  if (editing || (!weeklyGoal && !goalDate)) {
    const p = plan(goal, date || null);
    const fin = finishAt(goal);
    return (
      <section className="today-card goal-card">
        <small className="today-kicker">🎯 Mục tiêu tuần</small>
        {!editing ? (
          <>
            <div className="goal-ring-row" title="Đặt số bài mỗi tuần và hạn học xong lộ trình; CodeTrace tính giúp bạn có kịp không">
              <Ring value={0} total={1} size={76} label="?" />
              <span className="muted small">Chưa đặt</span>
            </div>
            <button className="btn is-primary" onClick={() => setEditing(true)}>
              Đặt mục tiêu
            </button>
          </>
        ) : (
          <>
            <div className="goal-form">
              <label>
                <span>Bài/tuần</span>
                <select value={goal} onChange={(e) => setGoal(Number(e.target.value))}>
                  {GOAL_OPTIONS.map((n) => (
                    <option key={n} value={n}>
                      {n} bài/tuần
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Hạn xong lộ trình</span>
                <input type="date" value={date} min={addDays(data.today, 1)} onChange={(e) => setDate(e.target.value)} />
              </label>
            </div>
            <div className="chip-row">
              <span className="chip" title="Bài cốt lõi còn lại">📚 {remaining} bài</span>
              {fin && <span className="chip" title={`Dự kiến xong với ${goal} bài/tuần`}>📌 ~{fmtDay(fin, { month: 'numeric', year: 'numeric' })}</span>}
              {p && p.daysLeft > 0 && (
                <span className={`chip ${goal >= p.need ? 'is-ok' : 'is-warn'}`} title="Số bài/tuần cần để kịp hạn">
                  cần {p.need}/tuần
                </span>
              )}
            </div>
            <div className="me-privacy-row">
              <button className="btn is-primary" disabled={busy} onClick={() => void save(goal, date || null)}>
                Lưu mục tiêu
              </button>
              <button className="btn" onClick={() => setEditing(false)}>
                Huỷ
              </button>
              {(weeklyGoal > 0 || goalDate) && (
                <button className="btn" disabled={busy} onClick={() => void save(0, null)}>
                  Bỏ mục tiêu
                </button>
              )}
            </div>
            {err && <p className="small" style={{ color: 'var(--c-danger)' }}>{err}</p>}
          </>
        )}
      </section>
    );
  }

  const p = plan(weeklyGoal, goalDate);
  const fin = finishAt(weeklyGoal);
  const reached = weeklyGoal > 0 && data.week.done >= weeklyGoal;
  const status = !p
    ? null
    : remaining === 0
      ? { cls: 'is-ok', text: '📌 Xong lộ trình', tip: 'Bạn đã học xong mọi bài cốt lõi.' }
      : p.daysLeft < 0
        ? { cls: 'is-late', text: '⚠ Quá hạn', tip: `Đã quá hạn ${fmtDay(goalDate!)}; còn ${remaining} bài.` }
        : p.onTrack
          ? { cls: 'is-ok', text: '✓ Đúng tiến độ', tip: `Còn ${remaining} bài trong ${p.daysLeft} ngày, cần ~${p.need} bài/tuần.` }
          : { cls: 'is-warn', text: `↑ Cần ${p.need}/tuần`, tip: `Để xong trước ${fmtDay(goalDate!)}: còn ${remaining} bài, ${p.daysLeft} ngày.` };
  return (
    <section className="today-card goal-card">
      <small className="today-kicker">🎯 Mục tiêu tuần</small>
      <div className="goal-ring-row">
        <Ring
          value={data.week.done}
          total={Math.max(1, weeklyGoal)}
          size={76}
          label={
            <>
              <b>{data.week.done}</b>/{weeklyGoal}
            </>
          }
          color={reached ? 'var(--c-ok)' : 'var(--c-app)'}
          title={`${data.week.done}/${weeklyGoal} bài tuần này`}
        />
        <ul className="goal-facts">
          <li title="Số ngày có học tuần này">📅 {data.week.days} ngày</li>
          <li title="Thời gian học tuần này">⏱ {fmtDuration(data.week.seconds)}</li>
          {goalDate && <li title="Hạn học xong lộ trình">📌 {fmtDay(goalDate)}</li>}
          {!goalDate && fin && <li title="Dự kiến học xong lộ trình nếu giữ nhịp này">📌 ~{fmtDay(fin, { month: 'numeric', year: 'numeric' })}</li>}
        </ul>
      </div>
      {status && (
        <span className={`goal-chip ${status.cls}`} title={status.tip}>
          {status.text}
        </span>
      )}
      <button className="btn" onClick={() => setEditing(true)}>
        Sửa
      </button>
    </section>
  );
}

/* ---------------- Thời gian học: 14 cột, chi tiết trong tooltip ---------------- */
function StudyTimeCard({ data }: { data: Summary }) {
  const map = new Map(data.studyDays.map((d) => [d.day, d.seconds]));
  const days = Array.from({ length: 14 }, (_, i) => {
    const d = addDays(data.today, i - 13);
    return { d, s: map.get(d) ?? 0 };
  });
  const max = Math.max(60, ...days.map((x) => x.s));
  const last7 = days.slice(7).reduce((a, x) => a + x.s, 0);
  const prev7 = days.slice(0, 7).reduce((a, x) => a + x.s, 0);
  const delta = prev7 > 0 ? Math.round(((last7 - prev7) / prev7) * 100) : null;
  return (
    <section className="me-card">
      <header className="card-head">
        <h2>⏱ Thời gian học</h2>
        <span className="chip" title="7 ngày gần nhất (chỉ tính lúc đang mở bài và có thao tác)">
          <b>{fmtDuration(last7)}</b>
          {delta !== null && <em className={delta >= 0 ? 'up' : 'down'}>{delta >= 0 ? `▲${delta}%` : `▼${-delta}%`}</em>}
        </span>
      </header>
      <div className="time-bars" aria-label="Thời gian học 14 ngày gần đây">
        {days.map((x) => (
          <div key={x.d} className={x.d === data.today ? 'is-today' : ''} title={`${fmtDay(x.d, { weekday: 'short', day: 'numeric', month: 'numeric' })}: ${fmtDuration(x.s)}`}>
            <i style={{ height: `${(x.s / max) * 100}%` }} />
            <span>{fmtDay(x.d, { weekday: 'narrow' })}</span>
          </div>
        ))}
      </div>
      {data.topLessons.length > 0 && (
        <div className="chip-row" aria-label="Học lâu nhất">
          {data.topLessons.slice(0, 3).map((t) => {
            const l = lessonById(t.lessonId);
            return l ? (
              <a key={t.lessonId} className="chip" href={href.lesson(l)} title={`Học lâu nhất: ${l.title}`}>
                {l.short} · {fmtDuration(t.seconds)}
              </a>
            ) : null;
          })}
        </div>
      )}
    </section>
  );
}

/* ---------------- Sổ ghi chú: tìm kiếm + tải Markdown ---------------- */
function Notebook({ count }: { count: number }) {
  const [notes, setNotes] = useState<{ lessonId: string; body: string; updatedAt: string }[] | null>(null);
  const [q, setQ] = useState('');
  useEffect(() => {
    if (count === 0) return setNotes([]);
    getAllNotes()
      .then(setNotes)
      .catch(() => setNotes([]));
  }, [count]);

  const needle = q.trim().toLowerCase();
  const shown = (notes ?? []).filter((n) => {
    if (!needle) return true;
    const l = lessonById(n.lessonId);
    return n.body.toLowerCase().includes(needle) || (l?.title.toLowerCase().includes(needle) ?? false);
  });

  const download = () => {
    // Xếp theo chủ đề rồi theo thứ tự bài trong chủ đề
    const pos = (id: string) => {
      const l = lessonById(id);
      if (!l) return [99, 0];
      return [SECTIONS.indexOf(l.section), courseLessons(l.section).findIndex((x) => x.id === id)];
    };
    const sorted = [...(notes ?? [])].sort((a, b) => {
      const [sa, la] = pos(a.lessonId);
      const [sb, lb] = pos(b.lessonId);
      return sa - sb || la - lb;
    });
    let md = `# Sổ ghi chú CodeTrace\n\nXuất ngày ${new Date().toLocaleDateString('vi-VN')} · ${sorted.length} ghi chú\n`;
    let sec = '';
    for (const n of sorted) {
      const l = lessonById(n.lessonId);
      const s = l ? courseOf(l.section).title : 'Khác';
      if (s !== sec) md += `\n## ${(sec = s)}\n`;
      md += `\n### ${l?.title ?? n.lessonId}\n\n${n.body.trim()}\n`;
      if (l) md += `\n_${window.location.origin}${href.lesson(l)}_\n`;
    }
    const url = URL.createObjectURL(new Blob([md], { type: 'text/markdown;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'codetrace-so-ghi-chu.md';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="me-card">
      <h2>Sổ ghi chú</h2>
      {count === 0 ? (
        <p className="muted">Bấm ✎ Ghi chú ở đầu mỗi bài. Ghi chú tự lưu khi bạn gõ, rồi hiện ở đây để tìm lại và tải về.</p>
      ) : (
        <>
          <div className="notebook-tools">
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tìm trong ghi chú…" aria-label="Tìm trong ghi chú" />
            <button className="btn" onClick={download} disabled={!notes?.length} title="Tải toàn bộ ghi chú thành một file Markdown">
              Tải .md
            </button>
          </div>
          {notes === null ? (
            <p className="muted small">Đang tải…</p>
          ) : shown.length === 0 ? (
            <p className="muted small">Không có ghi chú nào chứa “{q}”.</p>
          ) : (
            <ul className="me-list me-notes">
              {shown.map((n) => {
                const l = lessonById(n.lessonId);
                const i = needle ? n.body.toLowerCase().indexOf(needle) : -1;
                const from = Math.max(0, i - 60);
                const snippet = i >= 0 ? `${from > 0 ? '…' : ''}${n.body.slice(from, i + needle.length + 100)}` : n.body.slice(0, 160);
                return l ? (
                  <li key={n.lessonId}>
                    <a href={href.lesson(l)}>{l.title}</a>
                    <small className="muted">
                      {snippet}
                      {snippet.length < n.body.length ? '…' : ''}
                    </small>
                  </li>
                ) : null;
              })}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

/* ---------------- Thiết bị đăng nhập ---------------- */
/** Mô tả ngắn từ User-Agent: "Chrome trên Windows". */
function describeUA(ua: string | null) {
  if (!ua) return 'Thiết bị không rõ';
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\//.test(ua)
      ? 'Opera'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Chrome\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : 'Trình duyệt';
  const os = /Android/.test(ua)
    ? 'Android'
    : /iPhone|iPad|iPod/.test(ua)
      ? 'iOS'
      : /Windows/.test(ua)
        ? 'Windows'
        : /Mac OS X/.test(ua)
          ? 'macOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : '';
  return os ? `${browser} trên ${os}` : browser;
}

function Sessions() {
  const [list, setList] = useState<SessionInfo[] | null>(null);
  const [err, setErr] = useState('');
  const load = useCallback(() => {
    getSessions()
      .then(setList)
      .catch(() => setErr('Không tải được danh sách thiết bị.'));
  }, []);
  useEffect(load, [load]);
  const others = (list ?? []).filter((s) => !s.current).length;
  return (
    <section className="me-card">
      <h2>Thiết bị đang đăng nhập</h2>
      <p className="muted">Thấy thiết bị lạ? Đăng xuất nó ngay tại đây; phiên đó sẽ không dùng được nữa.</p>
      {list && (
        <ul className="linked-list">
          {list.map((s) => (
            <li key={s.id}>
              <span aria-hidden>{/Android|iPhone|iPad/.test(s.userAgent ?? '') ? '📱' : '💻'}</span>
              <span className="session-info">
                <b>{describeUA(s.userAgent)}</b>
                <small className="muted">
                  Đăng nhập {sqlTime(s.createdAt).toLocaleDateString('vi-VN')} · dùng gần nhất {sqlTime(s.lastSeenAt).toLocaleString('vi-VN')}
                </small>
              </span>
              {s.current ? (
                <span className="badge-done">Thiết bị này</span>
              ) : (
                <button
                  className="btn"
                  onClick={() =>
                    revokeSession(s.id)
                      .then(load)
                      .catch(() => setErr('Không đăng xuất được thiết bị này.'))
                  }
                >
                  Đăng xuất
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {others > 0 && (
        <p>
          <button
            className="btn"
            onClick={() =>
              revokeOtherSessions()
                .then(load)
                .catch(() => setErr('Không đăng xuất được các thiết bị khác.'))
            }
          >
            Đăng xuất mọi thiết bị khác ({others})
          </button>
        </p>
      )}
      {err && <p className="small" style={{ color: 'var(--c-danger)' }}>{err}</p>}
    </section>
  );
}

/** Lịch học kiểu GitHub: 17 tuần × 7 ngày, đậm theo số hoạt động trong ngày. */
function Heatmap({ days }: { days: { day: string; count: number }[] }) {
  const counts = new Map(days.map((d) => [d.day, d.count]));
  const weeks = 17;
  const today = new Date();
  const start = new Date(today);
  start.setDate(today.getDate() - today.getDay() - (weeks - 1) * 7); // Chủ nhật của tuần đầu
  const fmt = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const cells: { key: string; n: number; future: boolean }[] = [];
  for (let i = 0; i < weeks * 7; i++) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    cells.push({ key: fmt(d), n: counts.get(fmt(d)) ?? 0, future: d > today });
  }
  const level = (n: number) => (n === 0 ? 0 : n < 3 ? 1 : n < 6 ? 2 : n < 10 ? 3 : 4);
  return (
    <div className="heatmap-wrap">
      <div className="heatmap" style={{ gridTemplateColumns: `repeat(${weeks}, 14px)` }}>
        {cells.map((c) => (
          <span
            key={c.key}
            className={`hm l${c.future ? 'x' : level(c.n)}`}
            title={c.future ? '' : `${new Date(c.key).toLocaleDateString('vi-VN')}: ${c.n} hoạt động`}
          />
        ))}
      </div>
      <div className="heatmap-legend muted small">
        Ít <span className="hm l0" /> <span className="hm l1" /> <span className="hm l2" /> <span className="hm l3" /> <span className="hm l4" /> Nhiều
      </div>
    </div>
  );
}

/** Cách đăng nhập: xem, liên kết thêm (để đăng nhập bằng cả GitHub lẫn Google vào cùng hồ sơ) hoặc gỡ. */
function LinkedAccounts() {
  const auth = useAuth();
  const [err, setErr] = useState('');
  if (auth.status !== 'user') return null;
  const all: Provider[] = ['github', 'google'];
  return (
    <section className="me-card">
      <h2>Cách đăng nhập</h2>
      <p className="muted">Liên kết thêm để đăng nhập bằng GitHub hoặc Google đều vào cùng hồ sơ học tập này.</p>
      <ul className="linked-list">
        {all.map((p) => {
          const linked = auth.user.linked.includes(p);
          const enabled = auth.providers[p];
          return (
            <li key={p}>
              <ProviderMark p={p} />
              <b>{PROVIDER_LABEL[p]}</b>
              {linked ? (
                <>
                  <span className="badge-done">Đã liên kết</span>
                  <button
                    className="btn"
                    disabled={auth.user.linked.length <= 1}
                    title={auth.user.linked.length <= 1 ? 'Phải giữ ít nhất một cách đăng nhập' : undefined}
                    onClick={() => unlinkProvider(p).catch(() => setErr('Không gỡ được, hãy thử lại.'))}
                  >
                    Gỡ liên kết
                  </button>
                </>
              ) : enabled ? (
                <a className="btn" href={loginUrl(p, { link: true, returnTo: '/me' })}>
                  Liên kết {PROVIDER_LABEL[p]}
                </a>
              ) : (
                <span className="muted small">Chưa bật trên máy chủ</span>
              )}
            </li>
          );
        })}
      </ul>
      {err && <p className="small" style={{ color: 'var(--c-danger)' }}>{err}</p>}
    </section>
  );
}

function Privacy({ login }: { login: string }) {
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <section className="me-card me-privacy">
      <h2>Dữ liệu & quyền riêng tư</h2>
      <p className="muted">
        CodeTrace chỉ lưu tên, avatar, email đã xác minh (nếu có) và dữ liệu học tập; không lưu mật khẩu hay token của GitHub/Google.
      </p>
      <div className="me-privacy-row">
        <a className="btn" href="/api/me/export" download>
          Tải dữ liệu của tôi (JSON)
        </a>
        <button className="btn" onClick={() => void logout().then(() => (window.location.href = '/'))}>
          Đăng xuất
        </button>
      </div>
      <details className="me-danger">
        <summary>Xoá tài khoản</summary>
        <p>
          Xoá vĩnh viễn tiến độ, ghi chú, bài đã lưu và tự đánh giá. Không thể hoàn tác. Gõ <b>{login}</b> để xác nhận.
        </p>
        <div className="me-privacy-row">
          <input value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder={login} aria-label="Xác nhận tên đăng nhập" />
          <button
            className="btn is-danger"
            disabled={confirm !== login || busy}
            onClick={async () => {
              setBusy(true);
              try {
                await deleteAccount(login);
                localStorage.removeItem('codetrace:done');
                localStorage.removeItem('codetrace:last');
                window.location.href = '/';
              } catch {
                setBusy(false);
              }
            }}
          >
            Xoá vĩnh viễn
          </button>
        </div>
      </details>
    </section>
  );
}
