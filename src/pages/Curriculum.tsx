import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { LAB_GROUPS, LAB_LESSONS, TRACKS, labById, labHref } from '../curriculum';
import { defaultsFor } from '../curriculum/types';
import type { CurriculumTrack, LabLesson, TraceFrame } from '../curriculum/types';
import { labKey, readLabRecords, saveLabRecord, useLabRecords } from '../curriculum/storage';
import { LabScene } from '../curriculum/LabScene';
import { LabPreview } from '../curriculum/LabPreview';
import { CodePanel } from '../engine/CodePanel';
import { LessonControls, LessonRail } from '../engine/LessonPage';
import { usePlayer } from '../engine/usePlayer';
import { useWorkspaceSplit } from '../engine/useWorkspaceSplit';
import { useScrollLock } from '../engine/useScrollLock';
import { IconBook, IconCheck, IconCode, IconInfo, IconList, IconPlayLine, IconSliders } from '../engine/Icons';
import { fold } from '../engine/CommandPalette';

function LessonRow({ lesson }: { lesson: LabLesson }) {
  const records = useLabRecords();
  const key = labKey(lesson.track, lesson.id), record = records[key];
  return <li className={`j-lesson ${record?.done ? 'is-done' : 'is-todo'}`} data-lesson-id={lesson.id}>
    <a href={labHref(lesson.track, lesson)} title={lesson.summary}><LabPreview lesson={lesson} /><span className="j-title"><b>{record?.done ? '✓ ' : ''}{lesson.title}</b><small>{lesson.subtitle} · {lesson.minutes} phút</small></span></a>
    <button className={`tool-btn ${record?.bookmark ? 'is-on' : ''}`} aria-label={`${record?.bookmark ? 'Bỏ lưu' : 'Lưu'} ${lesson.title}`} aria-pressed={Boolean(record?.bookmark)} onClick={() => saveLabRecord(key, { bookmark: !record?.bookmark })}><span aria-hidden="true">{record?.bookmark ? '★' : '☆'}</span></button>
  </li>;
}

function Catalog({ track, group }: { track: CurriculumTrack; group?: string }) {
  const [query, setQuery] = useState(''), [filter, setFilter] = useState('all'), [difficulty, setDifficulty] = useState('all');
  const [selectedGroup, setSelectedGroup] = useState(group ?? 'all'), [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 760px)').matches ? 4 : 8);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 760px)');
    const resize = () => { setPageSize(media.matches ? 4 : 8); setPage(0); };
    media.addEventListener('change', resize);
    return () => media.removeEventListener('change', resize);
  }, []);
  const records = useLabRecords();
  const lessons = LAB_LESSONS.filter(lesson => lesson.track === track);
  const done = lessons.filter(lesson => records[labKey(track, lesson.id)]?.done).length;
  const groups = LAB_GROUPS.filter(row => row.track === track);
  const terms = fold(query).split(/\s+/).filter(Boolean);
  const filtered = lessons.filter(lesson => (selectedGroup === 'all' || lesson.group === selectedGroup) && terms.every(term => fold(`${lesson.title} ${lesson.subtitle} ${lesson.summary} ${lesson.tags.join(' ')}`).includes(term)) && (difficulty === 'all' || lesson.difficulty === difficulty) && (filter === 'all' || (filter === 'saved' ? records[labKey(track, lesson.id)]?.bookmark : filter === 'done' ? records[labKey(track, lesson.id)]?.done : !records[labKey(track, lesson.id)]?.done)));
  const pages = Math.ceil(filtered.length / pageSize), currentPage = Math.min(page, Math.max(0, pages - 1));
  const displayed = filtered.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
  const activeGroup = groups.find(row => row.id === selectedGroup);
  const selectGroup = (value: string) => { setSelectedGroup(value); setQuery(''); setPage(0); };
  const clear = () => { setQuery(''); setFilter('all'); setDifficulty('all'); setSelectedGroup('all'); setPage(0); };
  const last = lessons.filter(lesson => records[labKey(track, lesson.id)]?.visited).sort((a, b) => (records[labKey(track, b.id)]?.visited ?? 0) - (records[labKey(track, a.id)]?.visited ?? 0))[0];
  const next = last ?? lessons.find(lesson => !records[labKey(track, lesson.id)]?.done) ?? lessons[0];
  const info = TRACKS[track];
  return <div className={`page course-page curriculum-directory sec-${track === 'algorithms' ? 'dsa' : 'runtime'}`}>
    <header className="page-head"><h1 className="page-title">{info.title}</h1><div className="course-hero-meta"><span>{info.vietnamese} · {lessons.length} bài</span><span>Đã học {done}/{lessons.length}</span><a href={labHref(track, next)}>{last ? `Học tiếp: ${last.title}` : 'Bắt đầu bài đầu tiên'}</a></div></header>
    <div className="pc-est curriculum-tools"><input type="search" aria-label="Tìm bài học, khái niệm, độ phức tạp…" placeholder={`Tìm trong ${lessons.length} bài học…`} value={query} onChange={event => { setQuery(event.target.value); setSelectedGroup('all'); setPage(0); }} /><details className="curriculum-filters"><summary>Bộ lọc{filter !== 'all' || difficulty !== 'all' ? ' · Đang áp dụng' : ''}</summary><div className="pc-est"><label className="speed"><select aria-label="Lọc tiến độ" value={filter} onChange={event => { setFilter(event.target.value); setPage(0); }}><option value="all">Mọi trạng thái</option><option value="new">Chưa học</option><option value="saved">Đã lưu</option><option value="done">Đã học</option></select></label><label className="speed"><select aria-label="Độ khó" value={difficulty} onChange={event => { setDifficulty(event.target.value); setPage(0); }}><option value="all">Mọi cấp độ</option>{['Cơ bản', 'Trung bình', 'Nâng cao'].map(value => <option key={value}>{value}</option>)}</select></label></div></details></div>
    <div className="curriculum-layout">
      <nav className="curriculum-groups" aria-label="Nhóm chủ đề"><button className={`nav-link ${selectedGroup === 'all' ? 'is-on' : ''}`} aria-pressed={selectedGroup === 'all'} onClick={() => selectGroup('all')}>Tất cả bài học <small>{lessons.length}</small></button>{groups.map(row => <button key={row.id} className={`nav-link ${selectedGroup === row.id ? 'is-on' : ''}`} aria-pressed={selectedGroup === row.id} onClick={() => selectGroup(row.id)}>{row.title}<small>{lessons.filter(lesson => lesson.group === row.id).length}</small></button>)}</nav>
      <label className="speed curriculum-group-select">Nhóm bài học<select aria-label="Nhóm bài học" value={selectedGroup} onChange={event => selectGroup(event.target.value)}><option value="all">Tất cả bài học ({lessons.length})</option>{groups.map(row => <option value={row.id} key={row.id}>{row.title} ({lessons.filter(lesson => lesson.group === row.id).length})</option>)}</select></label>
      <section className="j-card sk curriculum-results" aria-label="Danh sách bài học"><header className="j-card-title"><h2 className="note-title">{query ? 'Kết quả tìm kiếm' : activeGroup?.title ?? 'Tất cả bài học'}</h2><small className="muted" aria-live="polite">{filtered.length} bài{query ? ` cho “${query}”` : ''}</small></header>
        <ul className="curriculum-items" data-page-size={pageSize}>{displayed.map(lesson => <LessonRow key={lesson.id} lesson={lesson} />)}</ul>
        {filtered.length ? <nav className="note-actions curriculum-pagination" aria-label="Trang bài học"><button className="btn" aria-label="Trang trước" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Trước</button><span className="muted small" role="status">Trang {currentPage + 1}/{pages} · {currentPage * pageSize + 1}–{Math.min((currentPage + 1) * pageSize, filtered.length)}</span><button className="btn" aria-label="Trang sau" disabled={currentPage + 1 >= pages} onClick={() => setPage(currentPage + 1)}>Sau</button></nav> : <><p className="muted">Chưa tìm thấy bài phù hợp. Thử từ khoá khác hoặc bỏ bộ lọc.</p><button className="btn" onClick={clear}>Xóa bộ lọc</button></>}
      </section>
    </div>
  </div>;
}

const PARTS = [
  { key: 'overview', label: 'Tổng quan', icon: <IconInfo /> },
  { key: 'sim', label: 'Mô phỏng', icon: <IconPlayLine /> },
  { key: 'lecture', label: 'Bài giảng', icon: <IconBook /> },
  { key: 'summary', label: 'Tổng kết', icon: <IconCheck /> },
] as const;
type Part = typeof PARTS[number]['key'];

function LessonPicker({ lesson }: { lesson: LabLesson }) {
  const [open, setOpen] = useState(false), [query, setQuery] = useState('');
  const root = useRef<HTMLDivElement>(null);
  useScrollLock(open, root);
  const records = useLabRecords();
  const list = LAB_LESSONS.filter(row => row.track === lesson.track), position = list.indexOf(lesson);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: MouseEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', dismiss); document.addEventListener('keydown', escape);
    const current = root.current?.querySelector<HTMLElement>('[aria-current="page"]'), panel = root.current?.querySelector<HTMLElement>('.lp-pop');
    if (current && panel) panel.scrollTop = current.offsetTop - panel.clientHeight / 2;
    return () => { document.removeEventListener('mousedown', dismiss); document.removeEventListener('keydown', escape); };
  }, [open]);
  return <div className="lp" ref={root}>{list[position - 1] ? <a className="lp-arrow" href={labHref(lesson.track, list[position - 1])} aria-label="Bài trước">‹</a> : <span className="lp-arrow is-off">‹</span>}<button className="lp-cur" onClick={() => setOpen(value => !value)} aria-expanded={open} aria-haspopup="dialog" aria-label="Mục lục bài học"><IconList /><b>{lesson.title}</b><small>{position + 1}/{list.length}</small><span className={`lp-caret ${open ? 'is-open' : ''}`} /></button>{list[position + 1] ? <a className="lp-arrow" href={labHref(lesson.track, list[position + 1])} aria-label="Bài sau">›</a> : <span className="lp-arrow is-off">›</span>}{open && <div className="lp-pop sk" role="dialog" aria-label="Mục lục bài học"><a className="lp-course" href={labHref(lesson.track)}><b>{TRACKS[lesson.track].title}</b></a><input className="palette-input" type="search" aria-label="Tìm trong khoá học…" placeholder="Tìm bài…" value={query} onChange={event => setQuery(event.target.value)} /><nav className="lp-mods">{LAB_GROUPS.filter(group => group.track === lesson.track).map(group => {
    const children = list.filter(item => item.group === group.id && fold(`${item.title} ${item.subtitle} ${item.tags.join(' ')}`).includes(fold(query)));
    return children.length ? <details className="lp-mod" key={group.id} open={query ? true : group.id === lesson.group}><summary><span>{group.title}</span><small>{children.length}</small></summary><ol>{children.map(item => <li key={item.id}><a className={`lp-link ${item.id === lesson.id ? 'is-on' : ''}`} aria-current={item.id === lesson.id ? 'page' : undefined} href={labHref(item.track, item)}><span className="lp-title">{item.title}</span>{records[labKey(item.track, item.id)]?.done && <span className="lp-done">✓</span>}</a></li>)}</ol></details> : null;
  })}</nav></div>}</div>;
}

function buildTrace(lesson: LabLesson, inputs: Record<string, string>): TraceFrame[] {
  const frames = lesson.build(inputs);
  if (!frames.length) throw new Error('Dữ liệu này chưa tạo được bước mô phỏng.');
  return frames;
}

function LessonWorkspace({ lesson }: { lesson: LabLesson }) {
  const key = labKey(lesson.track, lesson.id);
  const [saved] = useState(() => readLabRecords()[key]);
  const [inputs, setInputs] = useState(() => ({ ...defaultsFor(lesson), ...saved?.inputs }));
  const [draft, setDraft] = useState(inputs), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [part, setPart] = useState<Part>('overview'), [side, setSide] = useState(() => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 1059px)').matches ? 'hint' : 'code');
  const { wsRef, noteRef, wide, setWide, noteH, wsStyle, drag, resetSplit } = useWorkspaceSplit();
  const [answer, setAnswer] = useState<number>(), [submitted, setSubmitted] = useState(false), [note, setNote] = useState(saved?.note ?? ''), [notesOpen, setNotesOpen] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);
  const frames = useMemo(() => { try { return buildTrace(lesson, inputs); } catch { return buildTrace(lesson, defaultsFor(lesson)); } }, [lesson, inputs]);
  const player = usePlayer(frames.length, frames, part === 'sim');
  const frame = frames[player.index] ?? frames[0], isLast = player.index === frames.length - 1;
  const records = useLabRecords(), record = records[key];
  const list = LAB_LESSONS.filter(row => row.track === lesson.track), next = list[list.indexOf(lesson) + 1];
  const group = LAB_GROUPS.find(row => row.track === lesson.track && row.id === lesson.group);
  const code = useMemo(() => [{ name: 'algorithm', lang: 'ts' as const, source: lesson.code, caption: lesson.subtitle }], [lesson]);
  useEffect(() => { saveLabRecord(key, { visited: Date.now() }); if (saved?.step) player.setIndex(saved.step); }, [key]);
  useEffect(() => { const timer = window.setTimeout(() => saveLabRecord(key, { inputs, step: player.index }), 300); return () => clearTimeout(timer); }, [key, inputs, player.index]);
  useEffect(() => { window.scrollTo({ top: 0 }); }, [part]);
  useEffect(() => { if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; }, [player.index, side]);
  const apply = (values: Record<string, string>, label?: string) => {
    try { buildTrace(lesson, values); setInputs(values); setDraft(values); setError(''); player.reset(); setNotice(label ? `Đã áp dụng: ${label}` : 'Đã áp dụng đầu vào mới.'); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Kiểm tra lại dữ liệu nhập.'); setNotice(''); }
  };
  const partIndex = PARTS.findIndex(row => row.key === part);
  return <div className={`ls ${part === 'sim' ? 'is-simulation' : ''}`}><LessonRail current={lesson.track} /><div className="lmain"><header className="ltop"><nav className="ltop-crumbs" aria-label="Vị trí"><a href={labHref(lesson.track)}>{TRACKS[lesson.track].title}</a><span className="sep">›</span><span className="crumb-mod">{group?.title}</span><span className="sep">›</span><h1 className="crumb-title">{lesson.title}</h1>{record?.done && <span className="badge-done">✓ đã xem</span>}</nav><nav className="seg ltop-parts" aria-label="Các phần của bài học">{PARTS.map((row, index) => <button key={row.key} className={`part-step ${part === row.key ? 'is-on' : ''} ${index < partIndex ? 'is-past' : ''}`} aria-current={part === row.key ? 'step' : undefined} onClick={() => setPart(row.key)} title={row.label}>{row.icon}<span>{row.label}</span></button>)}</nav><div className="ltop-tools"><button className={`tool-btn ${record?.bookmark ? 'is-on' : ''}`} aria-label={record?.bookmark ? 'Bỏ lưu bài' : 'Lưu bài'} aria-pressed={Boolean(record?.bookmark)} onClick={() => saveLabRecord(key, { bookmark: !record?.bookmark })}><span aria-hidden="true">{record?.bookmark ? '★' : '☆'}</span> {record?.bookmark ? 'Đã lưu' : 'Lưu bài'}</button><button className={`tool-btn ${notesOpen ? 'is-on' : ''}`} aria-label="Ghi chú" aria-expanded={notesOpen} onClick={() => setNotesOpen(value => !value)}><span aria-hidden="true">✎</span> Ghi chú</button></div></header>
    <div className="lbody"><div className="part-body">
      {part === 'overview' && <div className="overview"><section className="ov-main"><div className="ov-goal"><h2>Mục tiêu bài học</h2><p>{lesson.summary}</p></div><div className="ov-block"><h3>Trong mô phỏng bạn sẽ thấy</h3><ol className="ov-outline">{Array.from(new Set(Array.from({ length: Math.min(5, frames.length) }, (_, i) => frames[Math.round(i * (frames.length - 1) / Math.max(1, Math.min(5, frames.length) - 1))].title))).map(title => <li key={title}>{title}</li>)}</ol></div><div className="ov-block"><h3>Sau bài này, bạn trả lời được</h3><p>{lesson.challenge.question}</p></div><button className="btn is-primary is-lg" onClick={() => setPart('sim')}>Bắt đầu mô phỏng</button></section><aside className="ov-side"><dl className="ov-facts"><div><dt>Thời lượng</dt><dd>~{lesson.minutes} phút</dd></div><div><dt>Mô phỏng</dt><dd>{frames.length} bước</dd></div><div><dt>Độ khó</dt><dd>{lesson.difficulty}</dd></div></dl><div className="ov-how"><h3>Cách học</h3><p>Bấm <b>Bước sau</b> hoặc phím <kbd>→</kbd>, đọc lời giải thích bên phải. Đổi dữ liệu ở tab <b>Thử nghiệm</b> để kiểm chứng dự đoán.</p><p className="muted small">Tiến độ, đầu vào và ghi chú lưu trên thiết bị này.</p></div></aside></div>}
      {part === 'sim' && <section ref={wsRef} className={`workspace ${wide ? 'is-wide' : ''} ${noteH ? 'has-note-h' : ''}`} style={wsStyle}><div className="ws-stage" style={{ '--dur': `${player.transitionMs}ms` } as CSSProperties}><div className="stage-wrap"><LabScene lesson={lesson} frame={frame} /></div><LessonControls player={player} titles={frames.map(row => row.title)} /><div className="legend"><span className="legend-item tone-app"><i />Dữ liệu</span><span className="legend-item tone-kernel"><i />Đang xét</span><span className="legend-item tone-ok"><i />Đã chốt</span></div>{frame.stats && <div className="legend">{Object.entries(frame.stats).map(([name, value]) => <span key={name}>{name}: <b>{String(value)}</b></span>)}</div>}</div><div className="ws-split" role="separator" aria-orientation="vertical" aria-label="Kéo để đổi độ rộng cột code" onPointerDown={drag('x')} onDoubleClick={resetSplit('x')} /><div className="ws-side"><div className="note" ref={noteRef} aria-live="polite"><div className="note-head"><span className="note-step">Bước {player.index + 1}/{frames.length}</span><div className="note-progress" aria-hidden="true"><i style={{ width: `${(player.index + 1) / frames.length * 100}%` }} /></div></div><h3 className="note-title">{frame.title}</h3><div className="note-body">{frame.explanation}</div><div className="note-actions"><button className="btn" onClick={player.prev} disabled={player.index === 0}>Trước</button><button className="btn is-primary" onClick={() => isLast ? setPart('lecture') : player.next()}>{isLast ? 'Sang phần Bài giảng' : 'Bước tiếp'}</button></div></div><div className="ws-hsplit" role="separator" aria-orientation="horizontal" aria-label="Kéo để chia lời giải và code" onPointerDown={drag('y')} onDoubleClick={resetSplit('y')} /><div className="side-card"><div className="side-tabs" role="tablist" aria-label="Chi tiết mô phỏng">{[['code', 'Code', <IconCode key="c" />], ['inputs', 'Thử nghiệm', <IconSliders key="i" />], ['log', 'Log', <IconList key="l" />], ['hint', 'Gợi ý', <IconInfo key="h" />]].map(([value, label, icon]) => <button key={String(value)} role="tab" aria-selected={side === value} className={side === value ? 'is-on' : ''} onClick={() => setSide(String(value))}>{icon}{label}</button>)}<button className={`side-expand ${wide ? 'is-on' : ''}`} onClick={() => setWide(value => !value)} aria-pressed={wide} title="Đổi độ rộng cột code">{wide ? 'Thu gọn' : 'Mở rộng'}</button></div><div className="side-body">
        {side === 'hint' && <div className="inputs"><span className="muted small">Bước {player.index + 1}/{frames.length}</span><h3 className="note-title">{frame.title}</h3><div className="note-body">{frame.explanation}</div><details><summary>Ý tưởng cần nhớ</summary><p>{lesson.explain[0]?.body}</p></details></div>}
        {side === 'code' && <CodePanel files={code} active={{ file: 'algorithm', lines: [frame.line] }} />}
        {side === 'inputs' && <form className="inputs" onSubmit={event => { event.preventDefault(); apply(draft); }}><p className="muted">Đổi dữ liệu rồi áp dụng để chạy lại từ bước đầu.</p>{lesson.inputs.map(input => <div className="input-row" key={input.key}><label htmlFor={`lab-input-${input.key}`}>{input.label}</label>{input.type === 'select' ? <select id={`lab-input-${input.key}`} value={draft[input.key] ?? ''} onChange={event => setDraft({ ...draft, [input.key]: event.target.value })}>{input.options?.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select> : <div className="pc-est"><input id={`lab-input-${input.key}`} type={input.type === 'number' ? 'number' : 'text'} min={input.min} max={input.max} value={draft[input.key] ?? ''} onChange={event => setDraft({ ...draft, [input.key]: event.target.value })} spellCheck={false} /></div>}{input.hint && <small className="muted">{input.hint}</small>}</div>)}{error && <p className="callout warn" role="alert">{error}</p>}<div className="note-actions"><button type="button" className="btn" onClick={() => apply(defaultsFor(lesson), 'Mặc định')}>Mặc định</button><button className="btn is-primary" type="submit">Áp dụng dữ liệu</button></div><p className="muted small" role="status">{notice}</p>{lesson.presets.length > 0 && <><h3>Thử một tình huống</h3><div className="course-hero-meta">{lesson.presets.map(preset => <button key={preset.label} type="button" className="btn" style={{ whiteSpace: 'normal', textAlign: 'left' }} onClick={() => apply({ ...defaultsFor(lesson), ...preset.values }, preset.label)}>{preset.label}</button>)}</div></>}</form>}
        {side === 'log' && <div className="log" ref={logRef} role="log" aria-label="Nhật ký thực thi">{frames.slice(0, player.index + 1).map((entry, index) => <div className="log-row log-app" key={index}><span className="log-step">{index + 1}</span><span className="log-kind">app</span><span className="log-text">{entry.title}</span></div>)}</div>}
      </div></div></div></section>}
      {part === 'lecture' && <div className="lecture"><article className="prose lecture-body"><p>{lesson.summary}</p>{lesson.explain.map((section, index) => <section key={section.title} id={`lab-section-${index}`}><h2>{section.title}</h2><p style={{ whiteSpace: 'pre-line' }}>{section.body}</p></section>)}<h2>Tự kiểm chứng</h2><p>Trước khi bấm bước tiếp theo, dự đoán trạng thái mới rồi thử các đầu vào khác nhau. Giải thích vì sao thuật toán giữ đúng điều kiện cần thiết.</p><button className="btn" onClick={() => setPart('sim')}>Trở lại mô phỏng</button></article><nav className="lecture-toc" aria-label="Mục lục bài giảng"><b>Trong bài này</b>{lesson.explain.map((section, index) => <a key={section.title} href={`#lab-section-${index}`}>{section.title}</a>)}</nav></div>}
      {part === 'summary' && <div className="summary"><section className="sum-card"><h2>Điểm chính cần nhớ</h2><div className="sum-takeaway"><h3>{frames[frames.length - 1].title}</h3><div className="note-body">{frames[frames.length - 1].explanation}</div></div></section><article className="pc"><header className="pc-head"><span className="pc-kind k-predict">Tự kiểm tra</span></header><h3 className="pc-q">{lesson.challenge.question}</h3><ol className="pc-opts">{lesson.challenge.options.map((option, index) => <li key={index} className={submitted ? index === lesson.challenge.answer ? 'is-right' : index === answer ? 'is-wrong' : 'is-other' : answer === index ? 'is-on' : ''}><button disabled={submitted} aria-pressed={answer === index} onClick={() => setAnswer(index)}><kbd>{String.fromCharCode(65 + index)}</kbd>{option}</button></li>)}</ol>{!submitted ? <div className="pc-submit"><button className="btn is-primary" disabled={answer === undefined} onClick={() => setSubmitted(true)}>Kiểm tra đáp án</button></div> : <><div className="callout" role="status"><b>{answer === lesson.challenge.answer ? 'Bạn đã nắm được ý chính.' : 'Cùng xem lại lập luận.'}</b><p>{lesson.challenge.explanation}</p></div><div className="pc-foot"><button className="btn" onClick={() => { setAnswer(undefined); setSubmitted(false); }}>Làm lại</button><button className="btn" onClick={() => setPart('sim')}>Kiểm chứng trong mô phỏng</button></div></>}</article><section className="sum-card sum-finish"><button className="btn is-lg" onClick={() => saveLabRecord(key, { done: !record?.done })}>{record?.done ? '✓ Đã hoàn thành' : 'Đánh dấu đã học'}</button>{next && <a className="next-card" href={labHref(next.track, next)}><small>Bài tiếp theo</small><b>{next.title}</b><span>{next.summary}</span></a>}</section></div>}
    </div></div>
    <footer className="part-nav"><div className="part-nav-side">{partIndex > 0 && <button className="btn" onClick={() => setPart(PARTS[partIndex - 1].key)}>‹ <span className="pn-label">{PARTS[partIndex - 1].label}</span></button>}</div><LessonPicker key={`${lesson.track}:${lesson.id}`} lesson={lesson} /><div className="part-nav-side is-right">{partIndex < PARTS.length - 1 ? <button className="btn is-primary" onClick={() => setPart(PARTS[partIndex + 1].key)}><span className="pn-label">{PARTS[partIndex + 1].label}</span> ›</button> : <a className="btn is-primary" href={next ? labHref(next.track, next) : labHref(lesson.track)} onClick={() => saveLabRecord(key, { done: true })}><span className="pn-label">{next ? 'Hoàn thành & học tiếp' : 'Hoàn thành'}</span> ✓</a>}</div></footer>
    {notesOpen && <aside className="notes-drawer" aria-label="Ghi chú bài học"><header><div><small>Ghi chú của bạn</small><b>{lesson.title}</b></div><button className="icon-btn" aria-label="Đóng ghi chú" onClick={() => setNotesOpen(false)}>×</button></header><textarea aria-label="Ghi chú" placeholder="Ý tưởng cốt lõi, điều kiện đúng, lỗi dễ mắc…" value={note} onChange={event => { setNote(event.target.value); saveLabRecord(key, { note: event.target.value }); }} /><footer><span className="muted small">Lưu tự động trên thiết bị này.</span></footer></aside>}
  </div></div>;
}

export function CurriculumPage({ track, group, lessonId }: { track: CurriculumTrack; group?: string; lessonId?: string }) {
  const lesson = lessonId ? labById(track, lessonId) : undefined;
  return lesson ? <LessonWorkspace key={labKey(track, lesson.id)} lesson={lesson} /> : <Catalog key={`${track}/${group ?? ''}`} track={track} group={group} />;
}
