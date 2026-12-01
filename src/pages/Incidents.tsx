import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../engine/auth';
import { AccountButton, LoginOptions } from '../engine/AccountButton';
import { ThemeButton } from '../engine/SiteChrome';
import { IconCheck } from '../engine/Icons';
import { href, navigate } from '../router';
import { lessonById } from '../lessons';
import { challengeById } from '../challenges/model.mjs';
import { ChallengeSimulation } from '../challenges/Simulation';
import { incidentApi, type IncidentCatalog, type IncidentRun, type IncidentCase } from '../incidents/api';
import './challenges.css';
import './incidents.css';

export function IncidentsPage({ runId }: { runId?: string }) {
  const auth = useAuth(), uid = auth.status === 'user' ? auth.user.id : null;
  const context = `${uid}:${runId ?? 'catalog'}`;
  const [loaded, setLoaded] = useState<{ context: string; data: IncidentCatalog | IncidentRun } | null>(null);
  const [error, setError] = useState(''), [retry, setRetry] = useState(0);
  useEffect(() => {
    let live = true; setLoaded(null); setError('');
    if (uid === null) return;
    incidentApi<IncidentCatalog | IncidentRun>(runId ? `/runs/${encodeURIComponent(runId)}` : '').then((data) => { if (live) setLoaded({ context, data }); }).catch((e) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [uid, runId, retry]);
  if (auth.status === 'loading') return <div className="page incident-page" role="status">Đang tải ca điều tra…</div>;
  if (auth.status !== 'user') return <div className="page incident-page incident-welcome">
    <header className="page-head"><h1 className="page-title">Điều tra sự cố</h1><p className="page-sub">Tìm vì sao một hệ thống chậm hoặc lỗi, rồi thử cách khắc phục trên ca mô phỏng.</p></header>
    <section className="sum-card"><h2>Lưu cuộc điều tra của riêng bạn</h2><p>Đăng nhập để bắt đầu. Ghi chú, bằng chứng và những cách đã thử được lưu vào tài khoản.</p>{auth.status === 'anon' && auth.available ? <LoginOptions providers={auth.providers} returnTo={href.incidents(runId)} /> : <p>Chức năng này cần máy chủ đăng nhập đang hoạt động.</p>}</section>
    <details className="lp-mod"><summary><span>Bạn sẽ làm gì?</span></summary><ol className="ov-outline"><li>Đọc tình huống và thu thập bằng chứng.</li><li>Chọn nguyên nhân dựa trên những gì quan sát được.</li><li>Thử một cách sửa và so kết quả trước/sau.</li><li>Viết kết luận để ghi nhớ bài học.</li></ol><p className="page-sub">Log là nhật ký sự kiện; metrics là số liệu tổng hợp; trace là đường đi của một yêu cầu qua các bước xử lý. Mỗi công cụ đều có hướng dẫn ngay trong ca.</p></details>
  </div>;
  if (error) return <div className="page incident-page"><div className="ir-error" role="alert">{error} <button onClick={() => setRetry((n) => n + 1)}>Tải lại</button></div><a href={href.incidents()}>← Danh sách ca điều tra</a></div>;
  if (!loaded || loaded.context !== context) return <div className="page incident-page" role="status">Đang tải cuộc điều tra…</div>;
  return runId ? <Investigation key={context} initial={loaded.data as IncidentRun} /> : <IncidentList data={loaded.data as IncidentCatalog} />;
}

function IncidentList({ data }: { data: IncidentCatalog }) {
  const [topic, setTopic] = useState('all'), [page, setPage] = useState(0), [busy, setBusy] = useState(''), [error, setError] = useState('');
  const ids = useRef(new Map<string, string>());
  const start = async (incident: IncidentCase) => {
    setBusy(incident.id); setError('');
    const id = ids.current.get(incident.id) ?? crypto.randomUUID(); ids.current.set(incident.id, id);
    try { const run = await incidentApi<IncidentRun>(`/${incident.id}/runs`, { id }); navigate(href.incidents(run.id)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Chưa mở được ca. Thử lại để tiếp tục.'); }
    finally { setBusy(''); }
  };
  const recommended = data.cases.find(incident => incident.id === data.recommended.incidentId) ?? data.cases[0];
  const filtered = data.cases.filter(incident => topic === 'all' || incident.topic === topic), pageSize = 4;
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize)), currentPage = Math.min(page, pageCount - 1);
  const visible = filtered.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
  return <div className="page incident-page">
    <header className="page-head"><h1 className="page-title">Điều tra sự cố</h1><p className="page-sub">Thu thập bằng chứng, tìm nguyên nhân và thử cách sửa. Mỗi ca hướng dẫn bạn đi từng bước.</p></header>
    {recommended && <section className="sum-card sum-finish"><div><small className="muted">Gợi ý bắt đầu</small><h2>{recommended.title}</h2><p className="page-sub">{data.recommended.reason}</p></div>{data.recommended.runId ? <a className="btn is-primary" href={href.incidents(data.recommended.runId)}>Tiếp tục điều tra</a> : <button className="btn is-primary" disabled={Boolean(busy)} onClick={() => void start(recommended)}>{busy === recommended.id ? 'Đang mở…' : 'Bắt đầu điều tra'}</button>}</section>}
    <div className="ir-list-tools"><span>{data.cases.length} ca · {data.cases.filter(incident => incident.completed).length} ca đã kết luận</span><label>Nhóm sự cố<select value={topic} onChange={event => { setTopic(event.target.value); setPage(0); }}><option value="all">Tất cả</option>{[...new Set(data.cases.map(incident => incident.topic))].map(value => <option key={value}>{value}</option>)}</select></label></div>
    {error && <p role="alert" className="ir-error">{error}</p>}
    <section className="sum-card" aria-label="Chọn ca điều tra">{visible.map(incident => {
      const active = data.history.find(run => run.incidentId === incident.id && !run.completedAt);
      return <details className="lp-mod" key={incident.id}><summary><span><b>{incident.title}</b></span><small>{incident.level} · {incident.completed ? '✓ Đã kết luận' : incident.minutes + ' phút'}</small></summary><div className="j-card"><p className="page-sub">{incident.system}</p><div className="note-actions"><span className="muted small">{incident.topic}</span>{active ? <a className="btn is-primary" href={href.incidents(active.id)}>Tiếp tục ca đang mở</a> : <button className="btn" disabled={Boolean(busy)} onClick={() => void start(incident)}>{busy === incident.id ? 'Đang mở…' : incident.completed ? 'Điều tra lại' : 'Nhận ca'}</button>}</div></div></details>;
    })}{pageCount > 1 && <nav className="note-actions" aria-label="Phân trang ca điều tra"><button className="btn" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Trang trước</button><span className="muted small" aria-live="polite">Trang {currentPage + 1}/{pageCount} · {filtered.length} ca</span><button className="btn" disabled={currentPage === pageCount - 1} onClick={() => setPage(currentPage + 1)}>Trang sau</button></nav>}</section>
    {data.history.length > 0 && <details className="ir-history"><summary>Lịch sử điều tra · {data.history.length} lượt gần nhất</summary>{data.history.map(run => <a key={run.id} href={href.incidents(run.id)}>{data.cases.find(incident => incident.id === run.incidentId)?.title}<span>{run.completedAt ? 'Đã kết luận' : 'Đang điều tra'}</span></a>)}</details>}
    <p className="page-note">Bạn đang điều tra một tình huống mô phỏng. Các thao tác và thời gian được lưu để bạn xem lại cách suy luận của mình.</p>
  </div>;
}

function toolHint(kind: string): string {
  if (kind === 'metrics') return 'Số liệu tổng hợp: tải, độ chậm và tỷ lệ lỗi.';
  if (kind === 'trace') return 'Xem một yêu cầu đi qua bước nào và chờ ở đâu.';
  if (kind === 'logs' || kind === 'log') return 'Nhật ký: chuyện gì xảy ra và vào lúc nào.';
  if (kind === 'simulation') return 'Chạy lại mô phỏng để quan sát luồng xử lý.';
  if (kind === 'code') return 'Đọc cách chương trình lấy và xử lý dữ liệu.';
  if (kind === 'config') return 'Xem những thay đổi trước khi xuất hiện sự cố.';
  return 'Mở để lấy thêm dữ kiện cho cuộc điều tra.';
}

function Investigation({ initial }: { initial: IncidentRun }) {
  const [run, setRun] = useState(initial), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const pending = useRef<Record<string, unknown> | null>(null);
  const [active, setActive] = useState(initial.report ? 'report' : initial.probes.at(-1)?.id ?? 'brief');
  const [notes, setNotes] = useState(initial.notes), [cause, setCause] = useState(''), [reasoning, setReasoning] = useState('');
  const [evidence, setEvidence] = useState<string[]>([]), [approach, setApproach] = useState(''), [safety, setSafety] = useState(''), [prediction, setPrediction] = useState('');
  const [report, setReport] = useState(''), [selectedExperiment, setSelectedExperiment] = useState(initial.report?.experimentId ?? initial.experiments.at(-1)?.id ?? '');
  const [notesOpen, setNotesOpen] = useState(Boolean(initial.notes)), [fixesOpen, setFixesOpen] = useState(!initial.experiments.at(-1)?.passed);
  const [noteTarget, setNoteTarget] = useState<HTMLDivElement | null>(null);
  const [simulationView, setSimulationView] = useState<'before' | 'after' | 'compare'>(() => matchMedia('(max-width: 650px)').matches ? 'after' : 'compare');
  useEffect(() => {
    const media = matchMedia('(max-width: 650px)');
    const change = () => setSimulationView(media.matches ? 'after' : 'compare');
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);
  const send = async (command: Record<string, unknown>) => {
    setBusy(true); setError(''); pending.current = command;
    try {
      const next = await incidentApi<IncidentRun>(`/runs/${run.id}/actions`, command); setRun(next); pending.current = null;
      if (command.type === 'probe') setActive(String(command.probeId));
      if (command.type === 'experiment') { setSelectedExperiment(String(command.id)); setActive('experiment'); setFixesOpen(!next.experiments.find(experiment => experiment.id === String(command.id))?.passed); }
      if (command.type === 'complete') setActive('report');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Chưa lưu được. Dữ liệu nhập vẫn được giữ ở đây.');
      if ((e as { status?: number }).status === 409) {
        pending.current = null;
        try { setRun(await incidentApi<IncidentRun>(`/runs/${run.id}`)); } catch { /* Keep the current workspace and draft. */ }
      }
    } finally { setBusy(false); }
  };
  const act = (payload: Record<string, unknown>) => void send({ ...payload, id: crypto.randomUUID(), revision: run.revision });
  const probe = run.probes.find((p) => p.id === active), experiment = run.experiments.find((e) => e.id === selectedExperiment) ?? run.experiments.at(-1);
  const challenge = run.simulation ? challengeById(run.simulation.challengeId) : undefined;
  const simulation = challenge && run.simulation && (active === 'replay' || active === 'experiment');
  const lastDiagnosis = run.diagnoses.at(-1);
  const nextTool = run.tools.find(tool => !run.probes.some(probe => probe.id === tool.id) && tool.kind === 'metrics') ?? run.tools.find(tool => !run.probes.some(probe => probe.id === tool.id) && tool.kind === 'trace') ?? run.tools.find(tool => !run.probes.some(probe => probe.id === tool.id) && tool.kind !== 'simulation');
  const step = run.completedAt || experiment?.passed ? 3 : run.diagnosed ? 2 : run.probes.length >= 2 ? 1 : 0;
  return <div className="ir-workspace"><header className="ir-top"><a href={href.incidents()}>← Danh sách ca điều tra</a><h1>{run.incident.title}</h1><span className="ir-model-badge">Ca mô phỏng</span><ThemeButton /><AccountButton /></header>
    <nav className="ir-phases" aria-label="Tiến trình điều tra">{['Lấy bằng chứng', 'Tìm nguyên nhân', 'Thử cách sửa', 'Kết luận'].map((s, i) => <span key={s} className={i === step ? 'is-on' : i < step ? 'is-done' : ''} aria-current={i === step ? 'step' : undefined}>{i < step ? <IconCheck /> : <b>{i + 1}</b>}{s}</span>)}<small>{run.elapsedMinutes} phút điều tra mô phỏng</small></nav>
    {error && <div className="ir-error" role="alert">{error} {pending.current && <button disabled={busy} onClick={() => pending.current && void send(pending.current)}>Thử lưu lại</button>}</div>}
    <main className="ir-panels"><aside className="ir-tools"><h2>Lấy bằng chứng</h2><p>Chọn một công cụ. Xem lại dữ kiện đã lấy không cộng thêm thời gian.</p><button className={active === 'brief' ? 'is-on' : ''} onClick={() => setActive('brief')}>☷ Phiếu sự cố</button>{run.tools.map((t) => {
      const opened = run.probes.some((p) => p.id === t.id);
      return <button key={t.id} disabled={busy || Boolean(run.completedAt && !opened)} className={active === t.id ? 'is-on' : ''} onClick={() => opened ? setActive(t.id) : act({ type: 'probe', probeId: t.id })}><span>{opened ? '✓' : '+'} {t.title}</span><small>{toolHint(t.kind)}</small><small>{opened ? 'Đã thu thập' : `+${t.minutes} phút mô phỏng`}</small></button>;
    })}{run.experiments.length > 0 && <button className={active === 'experiment' ? 'is-on' : ''} onClick={() => setActive('experiment')}>⇄ Thí nghiệm trước/sau</button>}{run.report && <button onClick={() => setActive('report')}>✓ Báo cáo đã lưu</button>}</aside>
      <section className={`ir-evidence ${simulation ? 'has-simulation' : ''}`} aria-label="Bằng chứng điều tra"><div className="ir-evidence-tabs"><button className={active === 'brief' ? 'is-on' : ''} onClick={() => setActive('brief')}>Sự cố</button>{run.probes.map((p) => <button key={p.id} className={active === p.id ? 'is-on' : ''} onClick={() => setActive(p.id)}>{p.title}</button>)}</div>
        {active === 'brief' && <article className="ir-intake"><span className="ir-eyebrow">{run.incident.topic} · {run.incident.level}</span><h2>Bạn vừa nhận ca trực</h2><p>{run.incident.system}</p><p className="muted small">Log là nhật ký sự kiện; metrics là số liệu tổng hợp; trace là đường đi của một yêu cầu qua các bước xử lý.</p><div className="ir-alert"><strong>Cảnh báo ban đầu</strong><p>{run.incident.alert}</p></div><h3>Điều phải giữ đúng</h3><p>{run.incident.invariant}</p>{run.incident.target && <div className="ir-target"><strong>Khi nào coi là đã khắc phục?</strong><p>Tải {run.incident.target.load}/s · p95 ≤ {run.incident.target.p95} ms · lỗi ≤ {run.incident.target.errors}% · chi phí ≤ {run.incident.target.budget} điểm · dự phòng ≥ {run.incident.target.headroom}%.</p><p>p95 là mốc thời gian mà 95% lượt phản hồi không vượt quá; không phải thời gian trung bình. ms là phần nghìn giây.</p></div>}<h3>Việc đầu tiên</h3><p>Thu thập ít nhất hai bằng chứng rồi đối chiếu chúng. Ví dụ: số liệu cho biết hệ thống chậm, đường đi của một yêu cầu giúp tìm bước gây chậm.</p>{nextTool && !run.completedAt && <button className="btn is-primary" disabled={busy} onClick={() => act({ type: 'probe', probeId: nextTool.id })}>Mở {nextTool.title}</button>}</article>}
        {probe && active !== 'replay' && <article className="ir-probe"><span className="ir-eyebrow">BẰNG CHỨNG ĐÃ THU THẬP</span><h2>{probe.title}</h2><p className="muted small">{toolHint(run.tools.find(tool => tool.id === probe.id)?.kind ?? '')}</p>{probe.metrics && <div className="ir-metrics">{probe.metrics.map((m) => <div key={m.label}><small>{m.label === 'p95' ? 'Thời gian phản hồi p95' : m.label}</small><strong>{m.value}</strong></div>)}</div>}<pre>{probe.text}</pre>{probe.metrics?.some(metric => metric.label === 'p95') && <p className="muted small">p95: 95% lượt phản hồi không vượt quá mốc này. So cùng một mức tải để đánh giá cách sửa.</p>}<p className="ir-probe-prompt">Dữ kiện này ủng hộ hay bác bỏ giả thuyết nào? Ghi lại điều bạn suy ra trong sổ điều tra.</p></article>}
        {simulation && challenge && run.simulation && <><div className="ir-sim-heading"><h2>{active === 'experiment' ? experiment?.label : 'Tái hiện hiện trạng'}</h2>{active === 'experiment' && <select aria-label="Góc nhìn mô phỏng" value={simulationView} onChange={(e) => setSimulationView(e.target.value as 'before' | 'after' | 'compare')}><option value="compare">So sánh trước / sau</option><option value="before">Chỉ hiện trạng</option><option value="after">Chỉ sau khi sửa</option></select>}{active === 'experiment' && <select aria-label="Chọn thí nghiệm đã chạy" value={experiment?.id ?? ''} onChange={(e) => setSelectedExperiment(e.target.value)}>{run.experiments.map((e, i) => <option key={e.id} value={e.id}>Lần {i + 1}: {e.label}{e.passed ? ' · Đạt' : ' · Chưa đạt'}</option>)}</select>}</div><ChallengeSimulation challenge={challenge} baseline={run.simulation.baseline} selected={active === 'experiment' && experiment ? experiment.result : run.simulation.baseline} label={experiment?.label ?? 'Hiện trạng'} beforeOnly={active !== 'experiment'} view={simulationView} noteTarget={noteTarget} /></>}
        {active === 'report' && run.report && <article className="ir-report"><span className="ir-eyebrow">CUỘC ĐIỀU TRA ĐÃ LƯU</span><h2>Kết luận sự cố</h2><p className="ir-report-text">{run.report.text}</p><h3>Đối chiếu nguyên nhân</h3><p>{run.report.explanation}</p><h3>Dấu vết điều tra</h3><ol>{run.probes.map((p) => <li key={p.id}><button onClick={() => setActive(p.id)}>{p.title}</button></li>)}</ol><h3>Đào sâu kiến thức liên quan</h3><div className="ir-report-links">{run.report.lessonIds.map((id) => { const l = lessonById(id); return l ? <a key={id} href={href.lesson(l)}>{l.title} →</a> : null; })}</div><a className="btn is-primary" href={href.incidents()}>Nhận ca tiếp theo →</a></article>}
      </section>
      <aside className="ir-notebook"><div ref={setNoteTarget} className="ir-sim-notes" /><section><details className="lp-mod" open={notesOpen}><summary onClick={event => { event.preventDefault(); setNotesOpen(value => !value); }}><span>Sổ điều tra</span><small>Tùy chọn</small></summary><label htmlFor="ir-notes">Quan sát & giả thuyết đang xét</label><textarea id="ir-notes" rows={4} value={notes} maxLength={8000} disabled={Boolean(run.completedAt)} onChange={(e) => setNotes(e.target.value)} placeholder="Tôi thấy… Điều này gợi ý… Tôi cần đo thêm…" /><div className="ir-note-save"><small>{notes === run.notes ? 'Đã đồng bộ với tài khoản' : 'Có ghi chú chưa lưu'}</small>{!run.completedAt && <button disabled={busy || notes === run.notes} onClick={() => act({ type: 'notes', notes })}>Lưu ghi chú</button>}</div></details></section>
        {!run.diagnosed && run.probes.length < 2 && <section><h2>Việc tiếp theo</h2><p>Lấy {2 - run.probes.length} bằng chứng nữa để mở bước tìm nguyên nhân. Bạn chưa cần chọn cách sửa.</p>{nextTool && <button className="btn is-primary" disabled={busy} onClick={() => act({ type: 'probe', probeId: nextTool.id })}>Mở {nextTool.title}</button>}</section>}
        {!run.diagnosed && run.probes.length >= 2 && <section className="ir-diagnosis"><h2>Tìm nguyên nhân</h2><p>Chọn điều bạn nghi ngờ, đánh dấu ít nhất hai bằng chứng và giải thích mối liên hệ.</p><label htmlFor="ir-cause">Nguyên nhân nghi ngờ</label><select id="ir-cause" value={cause} onChange={(e) => setCause(e.target.value)} disabled={busy}><option value="">Chọn giả thuyết…</option>{run.causes.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select><fieldset disabled={busy}><legend>Bằng chứng dùng để kết luận</legend>{run.probes.length === 0 && <small>Chưa thu thập bằng chứng.</small>}{run.probes.map((p) => <label key={p.id}><input type="checkbox" checked={evidence.includes(p.id)} onChange={(e) => setEvidence((ids) => e.target.checked ? [...ids, p.id] : ids.filter((id) => id !== p.id))} />{p.title}</label>)}</fieldset><label htmlFor="ir-reasoning">Dữ kiện nào xác nhận và bác bỏ giả thuyết?</label><textarea id="ir-reasoning" value={reasoning} onChange={(e) => setReasoning(e.target.value)} maxLength={2500} rows={4} placeholder="Từ bằng chứng… tôi suy ra… Giả thuyết khác không phù hợp vì…" /><small className="ir-field-hint">{reasoning.trim().length}/30 ký tự tối thiểu · {evidence.length}/2 bằng chứng tối thiểu</small><button className="btn is-primary" disabled={busy || !cause || evidence.length < 2 || reasoning.trim().length < 30} onClick={() => act({ type: 'diagnose', causeId: cause, evidenceIds: evidence, reasoning })}>Kiểm tra chẩn đoán →</button></section>}
        {lastDiagnosis && <section className={`ir-feedback ${lastDiagnosis.accepted ? 'is-good' : 'is-bad'}`} role="status"><strong>{lastDiagnosis.accepted ? '✓ Chẩn đoán phù hợp' : 'Cần kiểm tra lại giả thuyết'}</strong><p>{lastDiagnosis.feedback}</p><details><summary>{run.diagnoses.length} lần chẩn đoán</summary>{run.diagnoses.map((d, i) => <p key={d.id}><b>Lần {i + 1} · {run.causes.find((c) => c.id === d.causeId)?.label}</b><br />{d.reasoning}</p>)}</details></section>}
        {run.diagnosed && !run.completedAt && <section className="ir-remediation"><details className="lp-mod" open={fixesOpen}><summary onClick={event => { event.preventDefault(); setFixesOpen(value => !value); }}><span>Thử cách sửa{experiment?.passed ? ' khác' : ''}</span></summary><p>Chọn một thay đổi, giữ đúng yêu cầu nghiệp vụ rồi dự đoán kết quả trước khi chạy.</p><label htmlFor="ir-approach">Phương án</label><select id="ir-approach" value={approach} disabled={busy} onChange={(e) => setApproach(e.target.value)}><option value="">Chọn một thay đổi…</option>{run.fixes.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}</select>{run.fixes.find((f) => f.id === approach) && <div className="ir-tradeoff"><b>Lợi ích dự kiến</b><p>{run.fixes.find((f) => f.id === approach)!.benefit}</p><b>Đánh đổi</b><p>{run.fixes.find((f) => f.id === approach)!.tradeoff}</p></div>}<label htmlFor="ir-safety">Điều kiện bảo vệ nghiệp vụ</label><select id="ir-safety" value={safety} onChange={(e) => setSafety(e.target.value)} disabled={busy}><option value="">Chọn điều kiện phải giữ…</option>{run.safety.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select><label htmlFor="ir-prediction">Dự đoán trước khi chạy</label><textarea id="ir-prediction" value={prediction} maxLength={2000} rows={3} onChange={(e) => setPrediction(e.target.value)} placeholder="Tôi kỳ vọng hàng chờ… vì… Rủi ro cần kiểm tra là…" /><small className="ir-field-hint">Dự đoán ít nhất 20 ký tự ({prediction.trim().length}/20).</small><button className="btn is-primary" disabled={busy || !approach || !safety || prediction.trim().length < 20} onClick={() => act({ type: 'experiment', approachId: approach, safetyId: safety, prediction })}>Chạy thí nghiệm →</button></details></section>}
        {experiment && <section className={`ir-feedback ${experiment.passed ? 'is-good' : 'is-bad'}`} role="status"><strong>{experiment.passed ? '✓ Thí nghiệm đạt' : 'Thí nghiệm chưa đạt'}</strong><p>{experiment.feedback}</p><details className="lp-mod"><summary><span>Xem số liệu và điều kiện kiểm chứng</span></summary><p>p95 là mốc mà 95% lượt phản hồi không vượt quá. Tỷ lệ lỗi và chi phí cũng phải nằm trong giới hạn.</p><div className="ir-result-mini"><span>p95 <b>{experiment.result.p95} ms</b></span><span>Lỗi <b>{experiment.result.errors}%</b></span><span>Chi phí <b>{experiment.result.cost}</b></span></div><ul className="ir-checks">{experiment.result.checks.map((c) => <li key={c.label} className={c.ok ? 'is-good' : 'is-bad'}>{c.ok ? '✓' : '○'} {c.label}</li>)}<li className={experiment.safetyPassed ? 'is-good' : 'is-bad'}>{experiment.safetyPassed ? '✓' : '○'} Điều kiện bảo vệ nghiệp vụ</li></ul><p><b>Đánh đổi:</b> {experiment.result.tradeoff}</p></details></section>}
        {experiment?.passed && !run.completedAt && <section className="ir-signoff"><h2>Kết luận & bài học</h2><label htmlFor="ir-report">Nguyên nhân, bằng chứng, kết quả và giới hạn của cách sửa</label><textarea id="ir-report" value={report} maxLength={4000} rows={5} onChange={(e) => setReport(e.target.value)} placeholder="Sự cố xảy ra vì… Hai dữ kiện xác nhận là… Sau thay đổi… Cần chấp nhận đánh đổi…" /><small>Ít nhất 80 ký tự. Phần giải thích được lưu để tự đối chiếu; không được chấm bằng độ dài.</small><button className="btn is-primary" disabled={busy || report.trim().length < 80} onClick={() => act({ type: 'complete', experimentId: experiment.id, report })}>Lưu báo cáo & kết thúc ca</button></section>}
        {run.completedAt && <section className="ir-feedback is-good"><strong>✓ Cuộc điều tra đã hoàn tất</strong><p>Bằng chứng, ghi chú và các thí nghiệm đã lưu vào tài khoản.</p><button className="btn" onClick={() => setActive('report')}>Đọc báo cáo</button></section>}
        {busy && <p className="ir-saving" role="status">Đang lưu vào tài khoản…</p>}
      </aside>
    </main>
  </div>;
}
