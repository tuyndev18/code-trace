import { useEffect, useRef, useState } from 'react';
import { LoginOptions } from '../engine/AccountButton';
import { useAuth } from '../engine/auth';
import { CourseIcon } from '../engine/Icons';
import type { Section } from '../engine/types';
import { getLearning, saveLearningPreferences, startStory, type LearningOverview, type Skill, type SkillState } from '../learning/api';
import './learning.css';

type Tab = 'skills' | 'stories' | 'week';
const tabs: { id: Tab; label: string; icon: string }[] = [
  { id: 'skills', label: 'Bản đồ kỹ năng', icon: '⌘' },
  { id: 'stories', label: 'Hành trình thực chiến', icon: '⇢' },
  { id: 'week', label: 'Nhịp học của tôi', icon: '◷' },
];
const stateLabels: Record<SkillState, string> = { unknown: 'Chưa đủ dữ liệu', learning: 'Đang học', 'needs-review': 'Cần củng cố', strong: 'Có bằng chứng vững' };
const labNames: Record<string, string> = { sql: 'Truy vấn SQL', partner: 'Tích hợp đối tác', benchmark: 'Đo hiệu năng', observability: 'Quan sát hệ thống', faults: 'Thử lỗi', migration: 'Migration dữ liệu', recovery: 'Phục hồi', response: 'Ứng phó sự cố', security: 'Bảo mật', design: 'Thiết kế hệ thống' };
const readTab = (): Tab => { const value = new URLSearchParams(window.location.search).get('tab'); return tabs.find((t) => t.id === value)?.id ?? 'skills'; };
const dateLabel = (value: string) => { const [year, month, day] = value.split('-'); return `${day}/${month}/${year}`; };

export function LearningPage() {
  const auth = useAuth();
  const userId = auth.status === 'user' ? auth.user.id : null;
  const [data, setData] = useState<LearningOverview | null>(null);
  const [loadedFor, setLoadedFor] = useState<number | null>(null);
  const activeUser = useRef(userId);
  activeUser.current = userId;
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [tab, setTab] = useState<Tab>(readTab);
  const [filter, setFilter] = useState<'all' | 'needs-review'>('all');
  const [busyStory, setBusyStory] = useState('');
  const [notice, setNotice] = useState('');
  const reload = () => setRevision((n) => n + 1);
  useEffect(() => {
    let current = true;
    setData(null); setLoadedFor(null); setError('');
    if (userId !== null) getLearning().then((value) => { if (current) { setData(value); setLoadedFor(userId); } }).catch(() => { if (current) setError('Chưa tải được dữ liệu học tập. Kiểm tra kết nối rồi thử lại.'); });
    return () => { current = false; };
  }, [userId, revision]);
  useEffect(() => { setNotice(''); setBusyStory(''); setFilter('all'); }, [userId]);
  useEffect(() => { const update = () => setTab(readTab()); window.addEventListener('popstate', update); window.addEventListener('codetrace:navigate', update); return () => { window.removeEventListener('popstate', update); window.removeEventListener('codetrace:navigate', update); }; }, []);
  const chooseTab = (next: Tab) => { setTab(next); history.replaceState(null, '', `/learn?tab=${next}`); };

  if (auth.status === 'loading') return <div className="page learning-page"><p role="status">Đang mở góc học tập…</p></div>;
  if (auth.status !== 'user') return <div className="page learning-page"><section className="learn-welcome"><span className="learn-eyebrow">GÓC HỌC TẬP CÁ NHÂN</span><h1>Biết mình đang ở đâu.<br />Chọn bước tiếp theo.</h1><p>Bản đồ kỹ năng dựa trên kết quả thật, hành trình thực chiến có điều kiện mở chương và một phiên ngắn để bắt nhịp lại.</p>{auth.status === 'anon' && auth.available ? <LoginOptions providers={auth.providers} returnTo="/learn" /> : <p className="muted">Cần kết nối máy chủ có đăng nhập để lưu hành trình theo tài khoản.</p>}<a href="/path" className="learn-text-link">Khám phá lộ trình Backend →</a></section></div>;
  if (error) return <div className="page learning-page"><section className="learn-empty sk is-soft" role="alert"><h1>Góc học tập chưa tải được</h1><p>{error}</p><button className="btn is-primary" onClick={reload}>Thử lại</button></section></div>;
  if (!data || loadedFor !== userId) return <div className="page learning-page"><p role="status">Đang đọc kết quả và bằng chứng của bạn…</p></div>;

  const start = async (id: string) => {
    const owner = userId;
    setBusyStory(id); setNotice('');
    try { const story = await startStory(id); if (owner !== activeUser.current) return; setData((old) => old ? { ...old, preferences: { ...old.preferences, selectedStory: id }, stories: old.stories.map((s) => s.id === id ? story : s) } : old); setNotice(`Đã chọn “${story.title}”. Mở chương sẵn sàng bên dưới để tiếp tục.`); }
    catch (e) { if (owner !== activeUser.current) return; setNotice((e as { status?: number }).status === 409 ? 'Hành trình còn điều kiện chưa hoàn thành. Xem các bài nền tảng bên dưới.' : 'Chưa lưu được hành trình. Hãy thử lại.'); }
    finally { if (owner === activeUser.current) setBusyStory(''); }
  };
  const needsReview = data.skills.filter((s) => s.state === 'needs-review').length;
  return <div className={`page learning-page ${tab === 'week' ? '' : 'learn-compact'}`} data-testid="learning-dashboard">
    <header className="learn-header"><div><span className="learn-eyebrow">GÓC HỌC TẬP CÁ NHÂN</span><h1>{tab === 'week' ? <>Học có hướng.<br /><em>Tiến bộ có bằng chứng.</em></> : 'Không gian cá nhân'}</h1><p>{tab === 'skills' ? 'Nhìn tổng quan kỹ năng, rồi chọn một bước học phù hợp với bằng chứng của bạn.' : tab === 'stories' ? 'Theo một tình huống xuyên suốt. Mỗi chương là một quyết định cần được kiểm chứng.' : 'Mỗi bài học mở ra một khả năng làm việc. Chọn bước tiếp theo từ kết quả của chính bạn.'}</p></div><a href={data.focus.href} className="learn-focus sk is-soft"><span>ĐIỂM TẬP TRUNG TIẾP THEO</span><strong>{data.focus.title}</strong><small>{data.focus.reason}</small><b>Mở bài phù hợp ↗</b></a></header>
    {data.comeback.active && <section className="learn-comeback sk is-soft"><span className="learn-comeback-icon" aria-hidden>⟳</span><div><small>CHÀO MỪNG BẠN QUAY LẠI</small><h2>{data.comeback.title}</h2><p>Đã {data.comeback.inactivityDays} ngày chưa có hoạt động được ghi nhận. Bắt đầu với một bước {data.comeback.session[0]?.minutes ?? 5} phút rồi chọn nhịp phù hợp.</p></div><a className="btn is-primary" href={data.comeback.session[0]?.href ?? '/review'}>Bắt nhịp lại →</a></section>}
    <nav className="learn-tabs" aria-label="Góc học tập">{tabs.map((item) => <button key={item.id} className={tab === item.id ? 'is-active' : ''} aria-pressed={tab === item.id} onClick={() => chooseTab(item.id)}><span aria-hidden>{item.icon}</span>{item.label}{item.id === 'skills' && needsReview > 0 && <small>{needsReview}</small>}</button>)}</nav>
    {notice && <p className="learn-notice sk is-soft" role="status">{notice}</p>}

    {tab === 'skills' && <SkillsOverview skills={data.skills} filter={filter} onFilter={setFilter} />}
    {tab === 'stories' && <StoryJourney data={data} busyStory={busyStory} onStart={start} />}
    {tab === 'week' && <section aria-label="Nhịp học" data-testid="learning-week"><div className="learn-section-head"><div><h2>Một tuần nhìn lại</h2><p>{dateLabel(data.week.current.start)} – {dateLabel(data.week.current.end)} · {data.week.timezone}</p></div></div><div className="learn-week-grid"><article className="learn-week-card sk is-soft"><h3>Những gì đã ghi nhận</h3><p className="muted small">{data.week.comparison}</p><div className="learn-week-table"><div className="learn-week-row learn-week-table-head"><span>Hoạt động</span><strong>Tuần này</strong><strong>Tuần trước</strong></div>{([{ key: 'lessons', label: 'Bài hoàn thành' }, { key: 'verifiedLabs', label: 'Lab kiểm chứng' }, { key: 'reviewActivities', label: 'Lượt ôn ghi nhận' }, { key: 'activeDays', label: 'Ngày hoạt động' }] as const).map((row) => <div className="learn-week-row" key={row.key}><span>{row.label}</span><b>{data.week.current[row.key]}</b><b>{data.week.previous[row.key]}</b></div>)}</div><p className="learn-footnote">Lượt ôn được gộp theo chặng và ngày ghi nhận. Mỗi lab được tính khi hoàn tất kiểm chứng; số ngày hoạt động gồm học bài, ôn tập và thực hành.</p></article><PreferencesCard data={data} onSaved={reload} /></div><section className="learn-return-plan sk is-soft"><div><span className="learn-eyebrow">PHIÊN TIẾP THEO · ƯỚC LƯỢNG {data.comeback.minutes} PHÚT</span><h3>{data.comeback.title}</h3><p>Thời lượng để tham khảo; hoàn thành từng bước theo nhịp của bạn.</p></div><ol>{data.comeback.session.map((step) => <li key={step.kind}><span>{step.minutes}<small>phút</small></span><a href={step.href}>{step.title}<b>↗</b></a></li>)}</ol></section></section>}
  </div>;
}

const skillSections: Record<string, Section> = { foundations: 'net', data: 'db', integrations: 'api', performance: 'scale', operations: 'infra', resilience: 'dist', security: 'api', design: 'design' };

function SkillsOverview({ skills, filter, onFilter }: { skills: Skill[]; filter: 'all' | 'needs-review'; onFilter: (value: 'all' | 'needs-review') => void }) {
  const [selectedId, setSelectedId] = useState(() => (skills.find((s) => s.state === 'needs-review') ?? skills.find((s) => s.state === 'learning') ?? skills[0])?.id);
  const visible = skills.filter((s) => filter === 'all' || s.state === filter);
  const selected = visible.find((s) => s.id === selectedId) ?? visible[0];
  const needsReview = skills.filter((s) => s.state === 'needs-review').length;
  const primaryHref = selected?.state === 'needs-review' ? selected.reviewHref : selected?.next?.href ?? selected?.workshop?.href ?? selected?.reviewHref;
  const primaryLabel = selected?.state === 'needs-review' ? 'Củng cố điểm còn vướng' : selected?.next ? selected.state === 'unknown' ? 'Bắt đầu học nhóm này' : 'Học bước tiếp theo' : 'Luyện vận dụng';
  return <section aria-label="Bản đồ kỹ năng" data-testid="learning-skills">
    <div className="learn-section-head"><div><h2>{skills.length} nhóm kỹ năng của bạn</h2><p>Chọn một nhóm để xem bằng chứng và bước tiếp theo.</p></div><div className="learn-filters seg"><button className={filter === 'all' ? 'is-on' : ''} aria-pressed={filter === 'all'} onClick={() => onFilter('all')}>Tất cả</button><button className={filter === 'needs-review' ? 'is-on' : ''} aria-pressed={filter === 'needs-review'} onClick={() => onFilter('needs-review')}>Cần củng cố · {needsReview}</button></div></div>
    {selected ? <div className="learn-skill-overview">
      <div className="learn-skill-map" aria-label="Chọn nhóm kỹ năng">{visible.map((skill) => <button key={skill.id} className={`learn-skill-node sk is-${skill.state} ${selected.id === skill.id ? 'is-selected' : 'is-soft'}`} aria-pressed={selected.id === skill.id} aria-controls="learn-skill-detail" onClick={() => setSelectedId(skill.id)}>
        <span className="learn-node-icon" aria-hidden="true"><CourseIcon sec={skillSections[skill.id] ?? 'eng'} size={23} /></span><span className="learn-node-copy"><strong>{skill.title}</strong><small><i />{stateLabels[skill.state]}</small></span><span className="learn-node-arrow" aria-hidden="true">↗</span>
      </button>)}</div>
      <article className={`learn-skill-detail sk is-${selected.state}`} id="learn-skill-detail" data-testid="learning-skill-detail" aria-label={selected.title}>
        <header><span className={`learn-state is-${selected.state}`}>{stateLabels[selected.state]}</span><h3>{selected.title}</h3><p>{selected.outcome}</p></header>
        <div className="learn-skill-signal"><span className="learn-section-label">BẰNG CHỨNG HIỆN TẠI</span><p>{selected.reason}</p>{(selected.evidence.needsReview > 0 || selected.evidence.due > 0) && <div className="learn-review-signals">{selected.evidence.needsReview > 0 && <span>{selected.evidence.needsReview} câu cần củng cố</span>}{selected.evidence.due > 0 && <span>{selected.evidence.due} câu đến hạn ôn</span>}</div>}</div>
        <dl className="learn-proof-grid"><div><dt>Bài đã xem</dt><dd>{selected.evidence.viewed}</dd></div><div><dt>Câu đã thử</dt><dd>{selected.evidence.tried}</dd></div><div><dt>Câu đúng</dt><dd>{selected.evidence.correct}</dd></div><div><dt>Bài vận dụng</dt><dd>{selected.evidence.verifiedLabs + selected.evidence.nativeVerified}</dd></div></dl>
        <footer><a className="btn is-primary" href={primaryHref}>{primaryLabel} →</a>{selected.next && <span className="learn-next-lesson">Tiếp theo: {selected.next.title}</span>}{selected.workshop && selected.workshop.href !== primaryHref && <a className="learn-detail-secondary" href={selected.workshop.href}>Kiểm chứng qua thực hành ↗</a>}</footer>
      </article>
    </div> : <div className="learn-empty sk is-soft"><h3>Chưa ghi nhận câu cần củng cố</h3><p>Làm một phiên luyện để có thêm bằng chứng về kỹ năng của bạn.</p><a href="/practice" className="btn">Mở luyện tập →</a></div>}
    <div className="learn-skill-note"><p>Trạng thái dựa trên kết quả được ghi nhận, không phải tỷ lệ thành thạo. “Chưa đủ dữ liệu” không có nghĩa là chưa biết.</p><details><summary>Cách đọc trạng thái</summary><p>“Có bằng chứng vững” cần hoàn thành mọi lab trong nhóm; nhóm nền tảng dùng ít nhất hai bài vận dụng theo bài học đã được kiểm chứng. Cả hai cần ít nhất hai câu đúng với khoảng ôn từ 10 ngày, không có câu sai hoặc đến hạn.</p></details></div>
  </section>;
}

function JourneyLock() {
  return <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><rect x="4" y="8" width="12" height="9" rx="2" /><path d="M6.5 8V5a3.5 3.5 0 0 1 7 0v3M10 12v2" /></svg>;
}

function StoryJourney({ data, busyStory, onStart }: { data: LearningOverview; busyStory: string; onStart: (id: string) => Promise<void> }) {
  const [viewId, setViewId] = useState(() => data.preferences.selectedStory ?? data.stories.find((s) => !s.locked)?.id ?? data.stories[0]?.id);
  const story = data.stories.find((s) => s.id === viewId) ?? data.stories[0];
  const selectedForAccount = story?.id === data.preferences.selectedStory;
  const nextIndex = story?.next ? story.chapters.findIndex((chapter) => chapter.lab === story.next?.lab) : -1;
  return <section aria-label="Hành trình thực chiến" data-testid="learning-stories">
    <div className="learn-section-head"><div><h2>Chọn một hành trình để theo đuổi</h2><p>Các chương nối tiếp nhau; hoàn tất kiểm chứng để mở bước sau.</p></div><a href="/workshop" className="learn-text-link">Tất cả bài thực hành ↗</a></div>
    <div className="learn-story-selector" aria-label="Chọn hành trình">{data.stories.map((item, index) => <button key={item.id} className={`sk ${item.id === story?.id ? 'is-selected' : 'is-soft'} ${item.locked ? 'is-locked' : ''}`} aria-pressed={item.id === story?.id} onClick={() => setViewId(item.id)}><span className="learn-story-selector-index">{String(index + 1).padStart(2, '0')}</span><span><strong>{item.title}</strong><small>{item.locked ? <><JourneyLock /> Cần nền tảng</> : <>{item.completed}/{item.chapters.length} chương đã kiểm chứng</>}{data.preferences.selectedStory === item.id && <b>Đang theo</b>}</small></span></button>)}</div>
    <label className="learn-story-mobile-picker">Hành trình<select value={story?.id ?? ''} onChange={(event) => setViewId(event.target.value)}>{data.stories.map((item) => <option value={item.id} key={item.id}>{item.title}{item.locked ? ' · Cần nền tảng' : ''}</option>)}</select></label>
    {story && <article className="learn-journey sk" aria-label={story.title}>
      <header className="learn-journey-header"><div><span className="learn-section-label">{selectedForAccount ? 'HÀNH TRÌNH BẠN ĐANG THEO' : 'TỔNG QUAN HÀNH TRÌNH'}</span><h3>{story.title}</h3><p>{story.subtitle}</p></div><span className="learn-journey-count"><b>{story.completed}</b> / {story.chapters.length}<small>chương đã kiểm chứng</small></span></header>
      {story.locked && <div className="learn-journey-prerequisites sk is-soft"><JourneyLock /><div><strong>Cần hoàn thành nền tảng trước khi bắt đầu</strong><p>{story.missing.length} bài thực hành còn thiếu:</p><div>{story.missing.map((id) => <a key={id} href={`/workshop/${encodeURIComponent(id)}`}>{labNames[id] ?? id} ↗</a>)}</div></div></div>}
      <ol className="learn-journey-track" style={{ '--chapters': story.chapters.length } as React.CSSProperties} aria-label="Các chương trong hành trình">{story.chapters.map((chapter, index) => <li key={chapter.lab} className={`is-${chapter.state}`} aria-current={chapter.state === 'ready' ? 'step' : undefined}>
        <span className="learn-milestone-dot" aria-label={chapter.state === 'complete' ? 'Đã kiểm chứng' : chapter.state === 'ready' ? 'Bước tiếp theo' : 'Chưa mở'}>{chapter.state === 'complete' ? '✓' : chapter.state === 'locked' ? <JourneyLock /> : String(index + 1).padStart(2, '0')}</span>
        <div className="learn-milestone-copy"><span>{chapter.state === 'complete' ? 'ĐÃ KIỂM CHỨNG' : chapter.state === 'ready' ? 'BƯỚC TIẾP THEO' : `CHƯƠNG ${String(index + 1).padStart(2, '0')}`}</span><h4>{chapter.title.replace(/^\d+\s*·\s*/, '')}</h4><p>{chapter.task}</p>{chapter.state === 'ready' ? <a href={chapter.href}>Mở lab ↗</a> : chapter.state === 'complete' ? <a href={chapter.href}>Xem lại ↗</a> : <small>{story.locked ? 'Chờ bài nền tảng' : 'Chờ chương trước'}</small>}</div>
      </li>)}</ol>
      {story.next && !story.locked ? <div className="learn-journey-next sk is-soft"><div><span className="learn-section-label">VIỆC CẦN LÀM TIẾP · CHƯƠNG {String(nextIndex + 1).padStart(2, '0')}</span><h4>{story.next.title.replace(/^\d+\s*·\s*/, '')}</h4><p>{story.next.task}</p></div><div className="learn-journey-actions"><a className="btn is-primary" href={story.next.href}>Mở chương {String(nextIndex + 1).padStart(2, '0')} →</a><button className="btn" disabled={Boolean(busyStory)} onClick={() => void onStart(story.id)}>{busyStory === story.id ? 'Đang lưu…' : selectedForAccount ? 'Tiếp tục hành trình' : 'Chọn hành trình này →'}</button></div></div> : !story.locked && story.completed === story.chapters.length ? <div className="learn-journey-complete">✓ Bạn đã kiểm chứng toàn bộ {story.chapters.length} chương trong hành trình này.</div> : null}
    </article>}
  </section>;
}
function PreferencesCard({ data, onSaved }: { data: LearningOverview; onSaved: () => void }) {
  const [minutes, setMinutes] = useState(data.preferences.weeklyMinutes);
  const [timezone, setTimezone] = useState(data.preferences.timezone);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const zones = [...new Set([data.preferences.timezone, Intl.DateTimeFormat().resolvedOptions().timeZone, 'Asia/Bangkok', 'Asia/Ho_Chi_Minh', 'Asia/Tokyo', 'Europe/London', 'America/New_York', 'UTC'])];
  const save = async (event: React.FormEvent) => { event.preventDefault(); setBusy(true); setError(''); try { await saveLearningPreferences({ timezone, weeklyMinutes: minutes }); onSaved(); } catch { setError('Chưa lưu được nhịp học. Kiểm tra số phút (15–1200) rồi thử lại.'); } finally { setBusy(false); } };
  return <form className="learn-week-card learn-preferences sk is-soft" onSubmit={(event) => void save(event)}><h3>Nhịp học phù hợp với bạn</h3><p className="muted small">Lưu vào tài khoản để dùng trên các thiết bị. Múi giờ quyết định ranh giới ngày và tuần của báo cáo này.</p><label><span>Thời gian dự định mỗi tuần</span><div className="learn-minute-input"><input type="number" min={15} max={1200} step={5} required value={minutes} onChange={(event) => setMinutes(Number(event.target.value))} /><span>phút / tuần</span></div></label><label><span>Múi giờ</span><select value={timezone} onChange={(event) => setTimezone(event.target.value)}>{zones.map((zone) => <option key={zone} value={zone}>{zone.replaceAll('_', ' ')}</option>)}</select></label>{error && <p role="alert">{error}</p>}<button type="submit" className="btn is-primary" disabled={busy}>{busy ? 'Đang lưu…' : 'Lưu nhịp học'}</button></form>;
}
