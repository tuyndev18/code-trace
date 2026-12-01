import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { LoginOptions } from '../engine/AccountButton';
import { useAuth } from '../engine/auth';
import { lessonById } from '../lessons';
import { href } from '../router';
import { workshopApi, workshopPath, type WorkshopAction, type WorkshopCatalog, type WorkshopCommand, type WorkshopEvidence, type WorkshopField, type WorkshopLab, type WorkshopRun, type WorkshopRunSummary } from '../workshop/api';
import './workshop.css';

const EXECUTIONS: Record<string, string> = {
  sqlite: 'Thực thi SQLite', fixture: 'Chạy trên bộ dữ kiện lab', simulation: 'Mô phỏng có kiểm chứng',
  review: 'Phản biện theo tiêu chí', measured: 'Đo thực thi',
};
const executionLabel = (execution: string) => EXECUTIONS[execution] ?? execution;
const readRun = () => new URLSearchParams(window.location.search).get('run') ?? '';
const displayTime = (raw: string) => {
  const date = new Date(raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`);
  return Number.isNaN(date.getTime()) ? raw : date.toLocaleString('vi-VN', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
};
const errorText = (error: unknown) => error instanceof Error ? error.message : 'Chưa thực hiện được. Dữ liệu nhập vẫn được giữ để bạn thử lại.';

export function WorkshopPage({ labId }: { labId?: string }) {
  const auth = useAuth();
  if (auth.status === 'loading') return <div className="page ws-page" role="status">Đang mở bàn thực hành…</div>;
  if (auth.status !== 'user') return <div className="page ws-page ws-welcome">
    <header className="page-head"><h1 className="page-title">Xưởng Backend</h1><p className="page-sub">Chọn bài thực hành, thử cách giải và kiểm tra kết quả. Mỗi bài có yêu cầu và các bước thao tác để bạn làm theo.</p></header>
    <section className="ws-login sk"><h2>Đăng nhập để bắt đầu thực hành</h2><p>Các lần thử và kết quả được lưu riêng trong tài khoản để bạn tiếp tục sau.</p>
      {auth.status === 'anon' && auth.available ? <LoginOptions providers={auth.providers} returnTo={workshopPath(labId, readRun() || undefined)} /> : <p className="muted">Tính năng này cần đăng nhập đang hoạt động trên máy chủ.</p>}
    </section>
  </div>;
  // A new account gets a new component tree, including drafts and in-flight guards.
  return <PrivateWorkshop key={`${auth.user.id}:${labId ?? 'catalog'}`} labId={labId} />;
}

function PrivateWorkshop({ labId }: { labId?: string }) {
  const [catalog, setCatalog] = useState<WorkshopCatalog | null>(null);
  const [catalogError, setCatalogError] = useState('');
  const [retry, setRetry] = useState(0);
  const [runId, setRunId] = useState(readRun);
  const [run, setRun] = useState<WorkshopRun | null>(null);
  const [runError, setRunError] = useState('');
  const [loadingRun, setLoadingRun] = useState(false);
  const [starting, setStarting] = useState(false);
  const startingRef = useRef(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  useEffect(() => {
    const controller = new AbortController();
    setCatalogError('');
    workshopApi<WorkshopCatalog>('', { signal: controller.signal }).then(setCatalog).catch((error) => {
      if (!controller.signal.aborted) setCatalogError(errorText(error));
    });
    return () => controller.abort();
  }, [retry]);
  useEffect(() => {
    const onLocation = () => setRunId(readRun());
    window.addEventListener('popstate', onLocation);
    window.addEventListener('codetrace:navigate', onLocation);
    return () => {
      window.removeEventListener('popstate', onLocation);
      window.removeEventListener('codetrace:navigate', onLocation);
    };
  }, []);
  useEffect(() => {
    setRun(null); setRunError('');
    if (!runId || !labId) { setLoadingRun(false); return; }
    const controller = new AbortController();
    setLoadingRun(true);
    workshopApi<WorkshopRun>(`/runs/${encodeURIComponent(runId)}`, { signal: controller.signal }).then((next) => {
      if (next.labId !== labId) throw new Error('Lượt thực hành này thuộc lab khác. Chọn lại từ lịch sử của bạn.');
      setRun(next);
    }).catch((error) => { if (!controller.signal.aborted) setRunError(errorText(error)); })
      .finally(() => { if (!controller.signal.aborted) setLoadingRun(false); });
    return () => controller.abort();
  }, [runId, labId, retry]);

  const openRun = useCallback((id: string) => {
    if (!labId) return;
    window.history.pushState(null, '', workshopPath(labId, id));
    setRunId(id);
  }, [labId]);
  const start = async () => {
    if (!labId || startingRef.current) return;
    startingRef.current = true; setStarting(true); setRunError('');
    try {
      const next = await workshopApi<WorkshopRun>('/runs', { method: 'POST', body: { labId } });
      if (!live.current) return;
      setCatalog((previous) => previous ? { ...previous, runs: [next, ...previous.runs.filter((entry) => entry.id !== next.id)] } : previous);
      window.history.pushState(null, '', workshopPath(labId, next.id));
      setRunId(next.id); setRun(next);
    } catch (error) { if (live.current) setRunError(errorText(error)); }
    finally { startingRef.current = false; if (live.current) setStarting(false); }
  };
  const saved = (next: WorkshopRun) => {
    setRun(next);
    setCatalog((previous) => previous ? { ...previous, runs: [next, ...previous.runs.filter((entry) => entry.id !== next.id)] } : previous);
  };

  if (catalogError && !catalog) return <div className="page ws-page"><ErrorNotice message={catalogError} retry={() => setRetry((value) => value + 1)} /><a href="/learn">← Không gian học của tôi</a></div>;
  if (!catalog) return <div className="page ws-page" role="status">Đang tải các bài thực hành…</div>;
  if (!labId) return <WorkshopList data={catalog} />;
  const lab = catalog.labs.find((entry) => entry.id === labId);
  if (!lab) return <div className="page ws-page"><h1>Không tìm thấy lab</h1><a className="btn" href={workshopPath()}>← Về Xưởng Backend</a></div>;
  const labRuns = catalog.runs.filter((entry) => entry.labId === labId);
  return <div className="page ws-page ws-workspace" data-testid="workshop-workspace">
    <div className="ws-breadcrumb"><a href={workshopPath()}>← Xưởng Backend</a><span>{lab.category}</span><a href="/learn?tab=skills">Bản đồ kỹ năng ↗</a></div>
    <LabHeading lab={lab} completed={Boolean(run?.completedAt)} />
    {runError && <ErrorNotice message={runError} retry={() => setRetry((value) => value + 1)} />}
    {loadingRun ? <div className="ws-loading" role="status">Đang khôi phục bằng chứng và lịch sử thực hành…</div>
      : run ? <RunWorkspace key={run.id} initial={run} onSaved={saved} onStart={() => void start()} starting={starting} />
        : <LabIntake lab={lab} runs={labRuns} onStart={() => void start()} onResume={openRun} starting={starting} />}
    {run && labRuns.length > 1 && <RunHistory runs={labRuns} lab={lab} activeId={run.id} onResume={openRun} />}
  </div>;
}

function WorkshopList({ data }: { data: WorkshopCatalog }) {
  const [category, setCategory] = useState('all');
  const [status, setStatus] = useState('all');
  const [query, setQuery] = useState('');
  const categories = [...new Set(data.labs.map((lab) => lab.category))];
  const completed = new Set(data.runs.filter((run) => run.completedAt).map((run) => run.labId));
  const active = new Map<string, WorkshopRunSummary>();
  for (const run of data.runs) if (!run.completedAt && !active.has(run.labId)) active.set(run.labId, run);
  const filtered = data.labs.filter((lab) => (category === 'all' || lab.category === category)
    && (status === 'all' || (status === 'active' ? active.has(lab.id) : status === 'done' ? completed.has(lab.id) : !completed.has(lab.id) && !active.has(lab.id)))
    && `${lab.title} ${lab.summary} ${lab.skills.join(' ')}`.toLocaleLowerCase('vi').includes(query.toLocaleLowerCase('vi')));
  return <div className="page ws-page" data-testid="workshop-catalog">
    <header className="page-head"><h1 className="page-title">Xưởng Backend</h1><p className="page-sub">Chọn một bài dưới đây, đọc yêu cầu rồi bấm Bắt đầu thực hành. Sau mỗi lần thử, xem kết quả để biết cần điều chỉnh gì.</p></header>
    {active.size > 0 && <section className="ws-resume-strip sk" aria-label="Tiếp tục thực hành"><span className="ws-pulse" aria-hidden /><div><b>{active.size} lab đang mở</b><p>Bằng chứng và các lần thử đã được lưu vào tài khoản.</p></div><a className="btn is-primary" href={workshopPath([...active.keys()][0], [...active.values()][0].id)}>Tiếp tục lab gần nhất →</a></section>}
    <div className="ws-filters"><label className="ws-search">Tìm theo kỹ năng<input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="SQL, webhook, dữ liệu…" type="search" /></label><label>Nhóm thực hành<select value={category} onChange={(event) => setCategory(event.target.value)}><option value="all">Tất cả nhóm</option>{categories.map((item) => <option key={item} value={item}>{item}</option>)}</select></label><label>Trạng thái<select value={status} onChange={(event) => setStatus(event.target.value)}><option value="all">Tất cả lab</option><option value="active">Đang thực hành</option><option value="done">Đã hoàn thành</option><option value="new">Chưa bắt đầu</option></select></label></div>
    <div className="ws-list-meta"><span>{filtered.length} bài thực hành</span><span>{completed.size}/{data.labs.length} bài đã hoàn thành</span></div>
    {filtered.length === 0 ? <section className="ws-empty"><h2>Chưa có bài phù hợp bộ lọc</h2><p>Thử một từ khoá khác hoặc mở tất cả bài thực hành.</p><button className="btn" onClick={() => { setCategory('all'); setStatus('all'); setQuery(''); }}>Xoá bộ lọc</button></section> : <div className="ws-lab-grid">{filtered.map((lab) => {
      const pending = active.get(lab.id), done = completed.has(lab.id);
      return <article key={lab.id} className={`ws-lab-card sk ${done ? 'is-complete' : ''}`}><div className="ws-card-meta"><span>{lab.category}</span><span>{done ? '✓ Đã hoàn thành' : pending ? 'Đang thực hành' : 'Chưa bắt đầu'}</span></div><h2><a href={workshopPath(lab.id, pending?.id)}>{lab.title}</a></h2><p>{lab.summary}</p><details className="ws-brief-fold"><summary>Kiến thức sử dụng và cách chạy</summary><div><div className="ws-skill-tags">{lab.skills.map((skill) => <span key={skill}>{skill}</span>)}</div><p>{executionLabel(lab.execution)}</p></div></details><div className="ws-card-bottom"><small>{lab.estimatedMinutes} phút</small><a className={`btn ${pending ? 'is-primary' : ''}`} href={workshopPath(lab.id, pending?.id)}>{pending ? 'Tiếp tục' : done ? 'Thử lại' : 'Mở bài'}</a></div></article>;
    })}</div>}
    {data.runs.length > 0 && <details className="ws-all-history"><summary>Lịch sử thực hành · {data.runs.length} lượt</summary><div>{data.runs.map((run) => <a key={run.id} href={workshopPath(run.labId, run.id)}><b>{data.labs.find((lab) => lab.id === run.labId)?.title ?? run.labId}</b><span>{run.completedAt ? '✓ Đã hoàn thành' : 'Đang thực hành'}</span><time>{displayTime(run.updatedAt)}</time></a>)}</div></details>}
  </div>;
}

function LabHeading({ lab, completed }: { lab: WorkshopLab; completed: boolean }) {
  return <header className="ws-lab-heading"><div><span className="ws-eyebrow">{lab.category} / {lab.estimatedMinutes} PHÚT</span><h1>{lab.title}</h1><p>{lab.summary}</p></div><span className={`ws-runtime-badge ${completed ? 'is-done' : ''}`}>{completed ? '✓ Báo cáo đã lưu' : executionLabel(lab.execution)}</span></header>;
}

function LabIntake({ lab, runs, onStart, onResume, starting }: { lab: WorkshopLab; runs: WorkshopRunSummary[]; onStart: () => void; onResume: (id: string) => void; starting: boolean }) {
  const active = runs.find((entry) => !entry.completedAt);
  return <><section className="ws-intake sk"><div className="ws-intake-body"><h2>Việc bạn cần làm</h2><p className="ws-preserve">{lab.brief}</p><div className="ws-intake-actions">{active && <button className="btn is-primary" onClick={() => onResume(active.id)}>Tiếp tục lượt đang dở</button>}<button data-testid="workshop-start" className={`btn ${active ? '' : 'is-primary'}`} disabled={starting} onClick={onStart}>{starting ? 'Đang chuẩn bị bài…' : active ? 'Mở một lượt mới' : 'Bắt đầu thực hành'}</button></div>{lab.starter && <details className="ws-starter"><summary>Xem dữ liệu hoặc mã ban đầu</summary><pre>{lab.starter}</pre></details>}<details className="ws-brief-fold"><summary>Dữ liệu sử dụng và cách tính kết quả</summary><div><ExecutionNote lab={lab} /></div></details></div><aside className="ws-intake-goals"><h3>Khi nào bài được hoàn thành?</h3><ol>{lab.criteria.map((criterion, index) => <li key={criterion}><span>{index + 1}</span>{criterion}</li>)}</ol><details><summary>Bài học hỗ trợ</summary><LessonLinks ids={lab.lessonIds} /></details></aside></section>{runs.length > 0 && <RunHistory runs={runs} lab={lab} onResume={onResume} />}</>;
}

function ExecutionNote({ lab }: { lab: WorkshopLab }) {
  return lab.executionNote ? <p className="ws-execution-note"><span aria-hidden>ⓘ</span>{lab.executionNote}</p> : <p className="ws-execution-note"><span aria-hidden>ⓘ</span>{executionLabel(lab.execution)}. Kết quả và bằng chứng được ghi riêng cho lượt thực hành này.</p>;
}

function LessonLinks({ ids }: { ids: string[] }) {
  const lessons = ids.map(lessonById).filter((lesson) => Boolean(lesson));
  return lessons.length > 0 ? <section className="ws-lesson-links"><h3>Kiến thức hỗ trợ</h3>{lessons.map((lesson) => lesson ? <a key={lesson.id} href={href.lesson(lesson)}>{lesson.short || lesson.title}<span aria-hidden>↗</span></a> : null)}</section> : null;
}

function RunHistory({ runs, lab, activeId, onResume }: { runs: WorkshopRunSummary[]; lab: WorkshopLab; activeId?: string; onResume: (id: string) => void }) {
  return <details className="ws-run-history"><summary>Các lượt thực hành · {runs.length}</summary>{runs.map((entry) => <button key={entry.id} disabled={entry.id === activeId} onClick={() => onResume(entry.id)}><span>{entry.completedAt ? '✓' : '○'} {lab.title}</span><span>{entry.id === activeId ? 'Đang xem' : entry.completedAt ? 'Xem báo cáo' : 'Tiếp tục'} · {displayTime(entry.updatedAt)}</span></button>)}</details>;
}

type Draft = Record<string, string | number | boolean>;
function initialDraft(action: WorkshopAction): Draft {
  return Object.fromEntries(action.fields.map((field) => [field.key, field.default ?? (field.type === 'checkbox' ? false : '')]));
}

function RunWorkspace({ initial, onSaved, onStart, starting }: { initial: WorkshopRun; onSaved: (run: WorkshopRun) => void; onStart: () => void; starting: boolean }) {
  const [run, setRun] = useState(initial);
  const [activeAction, setActiveAction] = useState(initial.lab.actions.find((action) => action.id !== 'complete')?.id ?? '');
  const [drafts, setDrafts] = useState<Record<string, Draft>>(initial.inputsByAction ?? {});
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState<WorkshopCommand | null>(null);
  const [view, setView] = useState('latest');
  const live = useRef(true);
  const feedbackRef = useRef<HTMLDivElement>(null);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const action = run.lab.actions.find((entry) => entry.id === activeAction) ?? run.lab.actions[0];
  const input = action ? drafts[action.id] ?? initialDraft(action) : {};
  const allPassed = run.checks.length > 0 && run.checks.every((check) => check.passed);
  const update = (next: WorkshopRun) => { setRun(next); onSaved(next); };
  const send = async (command: WorkshopCommand) => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setError(''); setPending(command);
    try {
      const next = await workshopApi<WorkshopRun>(`/runs/${encodeURIComponent(run.id)}/actions`, { method: 'POST', body: command });
      if (!live.current) return;
      update(next); setPending(null); setView('latest');
      if (next.completedAt) setActiveAction('complete');
      window.requestAnimationFrame(() => feedbackRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
    } catch (caught) {
      if (!live.current) return;
      setError(errorText(caught));
      if ((caught as { status?: number }).status === 409) {
        setPending(null);
        try {
          const latest = await workshopApi<WorkshopRun>(`/runs/${encodeURIComponent(run.id)}`);
          if (live.current) update(latest);
        } catch { if (live.current) setError('Chưa tải được phiên bản mới nhất. Giữ trang này để bảo toàn phần đang nhập và thử tải lại.'); }
      }
    } finally { busyRef.current = false; if (live.current) setBusy(false); }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!action || run.completedAt) return;
    void send({ revision: run.revision, actionId: crypto.randomUUID(), action: action.id, input });
  };
  const reload = async () => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true);
    try { const next = await workshopApi<WorkshopRun>(`/runs/${encodeURIComponent(run.id)}`); if (live.current) { update(next); setError(''); setPending(null); } }
    catch (caught) { if (live.current) setError(errorText(caught)); }
    finally { busyRef.current = false; if (live.current) setBusy(false); }
  };
  const setField = (field: WorkshopField, value: string | number | boolean) => {
    if (!action) return;
    setDrafts((previous) => ({ ...previous, [action.id]: { ...(previous[action.id] ?? initialDraft(action)), [field.key]: value } }));
    // A retry must replay the exact command. A changed draft becomes a new attempt.
    setPending(null);
  };
  const evidence = view === 'latest' ? run.evidence.slice(-4) : run.evidence;
  return <>
    <div className="ws-session-bar"><span><i className={run.completedAt ? 'is-done' : ''} />{run.completedAt ? 'Đã hoàn thành' : 'Lượt thực hành đang mở'}</span><span>{run.history.length} thao tác · cập nhật {displayTime(run.updatedAt)}</span><button disabled={busy} onClick={() => void reload()} title="Tải phiên bản đã lưu từ tài khoản">↻ Đồng bộ</button></div>
    <details className="ws-brief-fold"><summary>Bối cảnh & tiêu chí hoàn thành</summary><div><p className="ws-preserve">{run.lab.brief}</p><ul>{run.lab.criteria.map((criterion) => <li key={criterion}>{criterion}</li>)}</ul><ExecutionNote lab={run.lab} /></div></details>
    {error && <div className="ws-error" role="alert"><strong>{error}</strong><p>Phần đang nhập vẫn được giữ trên trang.</p><div>{pending && <button className="btn" disabled={busy} onClick={() => void send(pending)}>Thử gửi lại thao tác</button>}<button className="btn" disabled={busy} onClick={() => void reload()}>Tải bản đã lưu</button></div></div>}
    <div className="ws-lab-layout"><aside className="ws-controls">
      {run.completedAt ? <section className="ws-completion sk"><span className="ws-completion-mark">✓</span><h2>Đã hoàn thành bài thực hành.</h2><p>Kết quả, báo cáo và các lần thử đã được lưu. Bạn có thể tải báo cáo hoặc làm lại với cách giải khác.</p><button className="btn is-primary" onClick={() => downloadArtifact(run)}>Tải báo cáo Markdown ↓</button><button className="btn" disabled={starting} onClick={onStart}>{starting ? 'Đang mở lượt mới…' : 'Thực hành lại'}</button><a href="/learn?tab=skills">Xem bản đồ kỹ năng</a></section> : <section className="ws-action-panel sk" data-testid="workshop-actions"><h2>Chọn thao tác</h2><nav className="ws-action-tabs" aria-label="Thao tác lab">{run.lab.actions.map((entry, index) => <button key={entry.id} disabled={busy} className={entry.id === action?.id ? 'is-on' : ''} aria-pressed={entry.id === action?.id} onClick={() => setActiveAction(entry.id)}><span>{index + 1}</span>{entry.label}{entry.id === 'complete' && allPassed && <i aria-label="Có thể hoàn thành">✓</i>}</button>)}</nav>
        {action && <form onSubmit={submit}><h3>{action.label}</h3>{action.description && <p className="ws-action-description">{action.description}</p>}<fieldset disabled={busy}>{action.fields.filter((field) => !['dataSize', 'requests', 'batchSize'].includes(field.key)).map((field) => <DynamicField key={`${action.id}:${field.key}`} field={field} id={`ws-${run.id}-${action.id}-${field.key}`} value={input[field.key]} onChange={(value) => setField(field, value)} />)}{action.fields.some((field) => ['dataSize', 'requests', 'batchSize'].includes(field.key)) && <details className="ws-brief-fold"><summary>Điều chỉnh khối lượng thực hành</summary>{action.fields.filter((field) => ['dataSize', 'requests', 'batchSize'].includes(field.key)).map((field) => <DynamicField key={`${action.id}:${field.key}`} field={field} id={`ws-${run.id}-${action.id}-${field.key}`} value={input[field.key]} onChange={(value) => setField(field, value)} />)}</details>}</fieldset>{action.id === 'complete' && !allPassed && <p className="ws-form-note">Xử lý các tiêu chí chưa đạt trong phần Kiểm chứng trước khi hoàn thành.</p>}<button className="btn is-primary ws-execute" aria-label={action.label} data-testid={action.id === 'complete' ? 'workshop-complete' : undefined} disabled={busy || (action.id === 'complete' && !allPassed)} type="submit">{busy ? 'Đang thực hiện & lưu kết quả…' : action.id === 'complete' ? 'Lưu kết luận & hoàn thành ✓' : action.label}</button><p className="ws-form-note">Đọc kết quả sau mỗi lần chạy, rồi điều chỉnh và thử lại.</p><details className="ws-brief-fold"><summary>Khôi phục dữ liệu nhập ban đầu</summary><p className="ws-form-note">Chỉ đặt lại phần nhập của thao tác này; các kết quả đã lưu vẫn được giữ.</p><button className="ws-reset-draft" type="button" disabled={busy} onClick={() => { setDrafts((previous) => ({ ...previous, [action.id]: initialDraft(action) })); setPending(null); }}>Đặt lại dữ liệu nhập về ban đầu</button></details></form>}
      </section>}
      <section className="ws-check-panel" data-testid="workshop-checks"><div className="ws-panel-heading"><h2>Kiểm chứng</h2><span>{run.checks.filter((check) => check.passed).length}/{run.checks.length}</span></div>{run.checks.length === 0 ? <p className="ws-muted">Chưa có kết quả. Thực hiện thao tác đầu tiên để kiểm tra hiện trạng.</p> : <ul>{run.checks.map((check) => <li key={check.id} className={check.passed ? 'is-pass' : 'is-fail'}><span aria-hidden>{check.passed ? '✓' : '○'}</span><div><b>{check.label}</b>{check.detail && <p>{check.detail}</p>}</div></li>)}</ul>}</section>
      <details className="ws-brief-fold"><summary>Bài học hỗ trợ</summary><LessonLinks ids={run.lab.lessonIds} /></details>
    </aside><section className="ws-results" aria-label="Bằng chứng thực hành" data-testid="workshop-evidence">
      <div ref={feedbackRef} className={`ws-feedback sk is-soft ${allPassed ? 'is-pass' : ''}`} role="status"><span aria-hidden>{run.completedAt ? '✓' : run.history.length > 0 ? '↳' : '→'}</span><div><strong>{run.completedAt ? 'Lượt thực hành đã hoàn thành' : run.history.length > 0 ? 'Đọc kết quả trước khi thử tiếp' : 'Chạy thao tác đầu tiên'}</strong><p>{run.feedback || 'Bạn có thể dùng dữ liệu đang có để thử trước. Sau mỗi lần chạy, kết quả và tiêu chí đạt/chưa đạt sẽ xuất hiện ở đây.'}</p></div></div>
      <div className="ws-evidence-heading"><h2>Bằng chứng thực thi <span>{run.evidence.length}</span></h2><div role="group" aria-label="Phạm vi bằng chứng"><button className={view === 'latest' ? 'is-on' : ''} aria-pressed={view === 'latest'} onClick={() => setView('latest')}>Gần nhất</button><button className={view === 'all' ? 'is-on' : ''} aria-pressed={view === 'all'} onClick={() => setView('all')}>Tất cả</button></div></div>
      {evidence.length === 0 ? <div className="ws-evidence-empty"><p>Chưa có kết quả. Chọn một thao tác và bấm nút chạy để bắt đầu.</p></div> : <div className="ws-evidence-list">{evidence.map((entry, index) => <EvidenceCard key={`${entry.id}:${index}`} evidence={entry} />)}</div>}
      {run.completedAt && run.artifact && <details className="ws-artifact sk"><summary>Báo cáo đã lưu <button onClick={(event) => { event.preventDefault(); downloadArtifact(run); }}>Tải Markdown ↓</button></summary><pre>{run.artifact}</pre></details>}
      {run.lab.starter && <details className="ws-starter"><summary>Đối chiếu hiện trạng ban đầu</summary><pre>{run.lab.starter}</pre></details>}
      <details className="ws-brief-fold"><summary>Lịch sử các lần thử · {run.history.length}</summary><section className="ws-timeline">{run.history.length === 0 ? <p className="ws-muted">Lịch sử xuất hiện sau thao tác đầu tiên.</p> : <ol>{[...run.history].reverse().map((entry, index) => <li key={`${entry.at}:${index}`}><span className={`ws-timeline-dot ${entry.passed === true ? 'is-pass' : entry.passed === false ? 'is-fail' : ''}`} /><div><strong>{entry.label}</strong><span>{displayTime(entry.at)}{entry.passed === undefined ? '' : entry.passed ? ' · Đạt kiểm chứng' : ' · Cần điều chỉnh'}</span></div><b>{run.history.length - index}</b></li>)}</ol>}</section></details>
    </section></div>
  </>;
}

function DynamicField({ field, id, value, onChange }: { field: WorkshopField; id: string; value: string | number | boolean | undefined; onChange: (value: string | number | boolean) => void }) {
  if (field.type === 'checkbox') return <label className="ws-checkbox" htmlFor={id}><input id={id} type="checkbox" checked={value === true} onChange={(event) => onChange(event.target.checked)} /><span>{field.label}</span></label>;
  return <div className="ws-field"><label htmlFor={id}>{field.label}{field.required && <span aria-hidden> *</span>}</label>{field.type === 'textarea'
    ? <textarea id={id} value={String(value ?? '')} onChange={(event) => onChange(event.target.value)} placeholder={field.placeholder} required={field.required} rows={field.key === 'query' || field.key === 'indexes' ? 7 : 4} maxLength={20000} spellCheck={false} />
    : field.type === 'select'
      ? <select id={id} value={String(value ?? '')} onChange={(event) => onChange(event.target.value)} required={field.required}><option value="" disabled={field.required}>Chọn một phương án…</option>{field.options?.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
      : <input id={id} type={field.type === 'number' ? 'number' : 'text'} value={typeof value === 'boolean' ? String(value) : value ?? ''} onChange={(event) => onChange(field.type === 'number' && event.target.value !== '' ? Number(event.target.value) : event.target.value)} placeholder={field.placeholder} required={field.required} maxLength={4000} />}</div>;
}

function EvidenceCard({ evidence }: { evidence: WorkshopEvidence }) {
  return <article className={`ws-evidence-card sk ws-evidence-${evidence.kind}`}><header><span className="ws-evidence-kind">{({ table: 'DỮ LIỆU', metrics: 'SỐ ĐO', log: 'NHẬT KÝ', text: 'QUAN SÁT', code: 'MÃ / TRUY VẤN' })[evidence.kind]}</span><h3>{evidence.title}</h3>{evidence.passed !== undefined && <span className={evidence.passed ? 'ws-pass-tag' : 'ws-fail-tag'}>{evidence.passed ? '✓ Đạt' : 'Cần điều chỉnh'}</span>}</header>{evidence.metrics && <MetricResults metrics={evidence.metrics} />}{evidence.columns && evidence.rows && <div className="ws-table-scroll" tabIndex={0} role="region" aria-label={evidence.title}><table><thead><tr>{evidence.columns.map((column, index) => <th key={`${column}:${index}`} scope="col">{column}</th>)}</tr></thead><tbody>{evidence.rows.map((row, rowIndex) => <tr key={rowIndex}>{row.map((cell, cellIndex) => <td key={cellIndex}>{formatCell(cell)}</td>)}</tr>)}</tbody></table>{evidence.rows.length === 0 && <p>Truy vấn không trả về dòng nào.</p>}</div>}{evidence.text && (evidence.kind === 'log' || evidence.kind === 'code' ? <pre>{evidence.text}</pre> : <p className="ws-preserve">{evidence.text}</p>)}</article>;
}

function MetricResults({ metrics }: { metrics: NonNullable<WorkshopEvidence['metrics']> }) {
  const numeric = metrics.filter((metric) => typeof metric.value === 'number' && Number.isFinite(metric.value));
  // Compare only explicitly named before/after series sharing their unit.
  const before = numeric.find((metric) => /trước|before|baseline/i.test(metric.label));
  const after = numeric.find((metric) => /sau|after|candidate/i.test(metric.label) && (!before || metric.unit === before.unit));
  const ceiling = before && after ? Math.max(Number(before.value), Number(after.value), 0.001) : 1;
  return <><div className="ws-metrics">{metrics.map((metric, index) => <div key={`${metric.label}:${index}`}><small>{metric.label}</small><strong>{typeof metric.value === 'number' ? metric.value.toLocaleString('vi-VN', { maximumFractionDigits: 3 }) : metric.value}<span>{metric.unit && ` ${metric.unit}`}</span></strong></div>)}</div>{before && after && Number(before.value) >= 0 && Number(after.value) >= 0 && <figure className="ws-comparison"><figcaption>So sánh {before.unit || 'cùng đơn vị'}</figcaption>{[before, after].map((metric, index) => <div key={metric.label}><span>{metric.label}</span><div><i className={index === 0 ? 'is-before' : 'is-after'} style={{ width: `${Number(metric.value) / ceiling * 100}%` }} /></div><b>{Number(metric.value).toLocaleString('vi-VN', { maximumFractionDigits: 3 })} {metric.unit}</b></div>)}</figure>}</>;
}

function formatCell(value: unknown): string {
  if (value === null) return 'NULL';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value ?? '');
}

function ErrorNotice({ message, retry }: { message: string; retry: () => void }) {
  return <div className="ws-error" role="alert"><span>{message}</span><button className="btn" onClick={retry}>Thử tải lại</button></div>;
}

function downloadArtifact(run: WorkshopRun) {
  const text = run.artifact || [`# ${run.lab.title}`, '', `Hoàn thành: ${run.completedAt ? displayTime(run.completedAt) : 'Đang thực hành'}`, '', '## Kiểm chứng', ...run.checks.map((check) => `- [${check.passed ? 'x' : ' '}] ${check.label}${check.detail ? ` — ${check.detail}` : ''}`), '', '## Bằng chứng', ...run.evidence.map((entry) => [`### ${entry.title}`, entry.text ?? '', ...(entry.metrics ?? []).map((metric) => `${metric.label}: ${metric.value} ${metric.unit ?? ''}`)].join('\n')), '', '## Lịch sử', ...run.history.map((entry) => `- ${entry.at}: ${entry.label}`)].join('\n');
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = `codetrace-${run.labId}-${run.id.slice(0, 8)}.md`; anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
