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
  if (auth.status === 'loading') return <div className="page incident-page" role="status">Đang tải phòng điều tra…</div>;
  if (auth.status !== 'user') return <div className="page incident-page incident-welcome"><span className="ir-eyebrow">HỌC QUA ĐIỀU TRA</span><h1>Phòng điều tra sự cố</h1><p>Nhận triệu chứng, chọn công cụ để tìm bằng chứng, bảo vệ chẩn đoán rồi kiểm chứng cách sửa.</p><div className="ir-welcome-steps">{['Đọc cảnh báo', 'Thu thập log, metrics, trace', 'Chẩn đoán có bằng chứng', 'Thử cách sửa & viết báo cáo'].map((s, i) => <div key={s}><span>{i + 1}</span>{s}</div>)}</div><section className="ir-callout"><h2>Lưu cuộc điều tra của riêng bạn</h2><p>Đăng nhập để giữ sổ điều tra, các giả thuyết đã thử, thí nghiệm trước/sau và nhận đề xuất theo kết quả học.</p>{auth.status === 'anon' && auth.available ? <LoginOptions providers={auth.providers} returnTo={href.incidents(runId)} /> : <p>Chức năng này cần máy chủ đăng nhập đang hoạt động.</p>}</section></div>;
  if (error) return <div className="page incident-page"><div className="ir-error" role="alert">{error} <button onClick={() => setRetry((n) => n + 1)}>Tải lại</button></div><a href={href.incidents()}>← Danh sách ca điều tra</a></div>;
  if (!loaded || loaded.context !== context) return <div className="page incident-page" role="status">Đang tải cuộc điều tra…</div>;
  return runId ? <Investigation key={context} initial={loaded.data as IncidentRun} /> : <IncidentList data={loaded.data as IncidentCatalog} />;
}

function IncidentList({ data }: { data: IncidentCatalog }) {
  const [topic, setTopic] = useState('all'), [busy, setBusy] = useState(''), [error, setError] = useState('');
  const ids = useRef(new Map<string, string>());
  const start = async (c: IncidentCase) => {
    setBusy(c.id); setError('');
    const id = ids.current.get(c.id) ?? crypto.randomUUID(); ids.current.set(c.id, id);
    try { const run = await incidentApi<IncidentRun>(`/${c.id}/runs`, { id }); navigate(href.incidents(run.id)); }
    catch (e) { setError(e instanceof Error ? e.message : 'Chưa mở được ca. Thử lại để tiếp tục.'); }
    finally { setBusy(''); }
  };
  const rec = data.cases.find((c) => c.id === data.recommended.incidentId)!;
  return <div className="page incident-page"><header className="ir-catalog-head"><span className="ir-eyebrow">TỪ TRIỆU CHỨNG TỚI NGUYÊN NHÂN</span><h1>Phòng điều tra sự cố</h1><p>Không có sẵn lời giải. Bạn quyết định cần đo gì, dùng dữ kiện nào và kiểm chứng cách xử lý ra sao.</p></header>
    <section className="ir-recommend"><div><small>DÀNH CHO BẠN</small><h2>{rec.title}</h2><p>{data.recommended.reason}</p></div>{data.recommended.runId ? <a className="btn is-primary" href={href.incidents(data.recommended.runId)}>Tiếp tục điều tra →</a> : <button className="btn is-primary" disabled={Boolean(busy)} onClick={() => void start(rec)}>Bắt đầu điều tra →</button>}</section>
    <div className="ir-list-tools"><span>{data.cases.length} ca · {data.cases.filter((c) => c.completed).length} ca đã kết luận</span><label>Nhóm sự cố<select value={topic} onChange={(e) => setTopic(e.target.value)}><option value="all">Tất cả</option>{[...new Set(data.cases.map((c) => c.topic))].map((t) => <option key={t}>{t}</option>)}</select></label></div>
    {error && <p role="alert" className="ir-error">{error}</p>}
    <div className="ir-case-grid">{data.cases.filter((c) => topic === 'all' || c.topic === topic).map((c, i) => {
      const active = data.history.find((r) => r.incidentId === c.id && !r.completedAt), completed = c.completed;
      return <article className="ir-case" key={c.id}><div className="ir-case-meta"><span>{c.topic} · {c.level}</span><span>{completed ? '✓ Đã kết luận' : `${c.minutes} phút`}</span></div><h2><span>{String(i + 1).padStart(2, '0')}</span>{c.title}</h2><p>{c.system}</p><div className="ir-case-actions">{active ? <a className="btn is-primary" href={href.incidents(active.id)}>Tiếp tục ca đang mở →</a> : <button className="btn" disabled={Boolean(busy)} onClick={() => void start(c)}>{busy === c.id ? 'Đang mở…' : completed ? 'Điều tra lại →' : 'Nhận ca →'}</button>}</div></article>;
    })}</div>
    {data.history.length > 0 && <details className="ir-history"><summary>Lịch sử điều tra · {data.history.length} lượt gần nhất</summary>{data.history.map((r) => <a key={r.id} href={href.incidents(r.id)}>{data.cases.find((c) => c.id === r.incidentId)?.title}<span>{r.completedAt ? 'Đã kết luận' : 'Đang điều tra'}</span></a>)}</details>}
  </div>;
}

function Investigation({ initial }: { initial: IncidentRun }) {
  const [run, setRun] = useState(initial), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const pending = useRef<Record<string, unknown> | null>(null);
  const [active, setActive] = useState(initial.report ? 'report' : initial.probes.at(-1)?.id ?? 'brief');
  const [notes, setNotes] = useState(initial.notes), [cause, setCause] = useState(''), [reasoning, setReasoning] = useState('');
  const [evidence, setEvidence] = useState<string[]>([]), [approach, setApproach] = useState(''), [safety, setSafety] = useState(''), [prediction, setPrediction] = useState('');
  const [report, setReport] = useState(''), [selectedExperiment, setSelectedExperiment] = useState(initial.report?.experimentId ?? initial.experiments.at(-1)?.id ?? '');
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
      if (command.type === 'experiment') { setSelectedExperiment(String(command.id)); setActive('experiment'); }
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
  const step = run.completedAt ? 3 : run.diagnosed ? 2 : run.probes.length >= 2 ? 1 : 0;
  return <div className="ir-workspace"><header className="ir-top"><a href={href.incidents()}>← Phòng điều tra</a><h1>{run.incident.title}</h1><span className="ir-model-badge">Ca mô phỏng</span><ThemeButton /><AccountButton /></header>
    <nav className="ir-phases" aria-label="Tiến trình điều tra">{['Thu thập bằng chứng', 'Chẩn đoán', 'Kiểm chứng cách sửa', 'Kết luận'].map((s, i) => <span key={s} className={i === step ? 'is-on' : i < step ? 'is-done' : ''} aria-current={i === step ? 'step' : undefined}>{i < step ? <IconCheck /> : <b>{i + 1}</b>}{s}</span>)}<small>{run.elapsedMinutes} phút điều tra mô phỏng</small></nav>
    {error && <div className="ir-error" role="alert">{error} {pending.current && <button disabled={busy} onClick={() => pending.current && void send(pending.current)}>Thử lưu lại</button>}</div>}
    <main className="ir-panels"><aside className="ir-tools"><h2>Bàn công cụ</h2><p>Mở công cụ để lấy dữ kiện. Xem lại bằng chứng đã lấy không cộng thời gian.</p><button className={active === 'brief' ? 'is-on' : ''} onClick={() => setActive('brief')}>☷ Phiếu sự cố</button>{run.tools.map((t) => {
      const opened = run.probes.some((p) => p.id === t.id);
      return <button key={t.id} disabled={busy || Boolean(run.completedAt && !opened)} className={active === t.id ? 'is-on' : ''} onClick={() => opened ? setActive(t.id) : act({ type: 'probe', probeId: t.id })}><span>{opened ? '✓' : '+'} {t.title}</span><small>{opened ? 'Đã thu thập' : `+${t.minutes} phút mô phỏng`}</small></button>;
    })}{run.experiments.length > 0 && <button className={active === 'experiment' ? 'is-on' : ''} onClick={() => setActive('experiment')}>⇄ Thí nghiệm trước/sau</button>}{run.report && <button onClick={() => setActive('report')}>✓ Báo cáo đã lưu</button>}</aside>
      <section className={`ir-evidence ${simulation ? 'has-simulation' : ''}`} aria-label="Bằng chứng điều tra"><div className="ir-evidence-tabs"><button className={active === 'brief' ? 'is-on' : ''} onClick={() => setActive('brief')}>Sự cố</button>{run.probes.map((p) => <button key={p.id} className={active === p.id ? 'is-on' : ''} onClick={() => setActive(p.id)}>{p.title}</button>)}</div>
        {active === 'brief' && <article className="ir-intake"><span className="ir-eyebrow">{run.incident.topic} · {run.incident.level}</span><h2>Bạn vừa nhận ca trực</h2><p>{run.incident.system}</p><div className="ir-alert"><strong>Cảnh báo ban đầu</strong><p>{run.incident.alert}</p></div><h3>Điều phải giữ đúng</h3><p>{run.incident.invariant}</p>{run.incident.target && <div className="ir-target"><strong>Ngưỡng khôi phục của ca mô phỏng</strong><p>Tải {run.incident.target.load}/s · p95 ≤ {run.incident.target.p95} ms · lỗi ≤ {run.incident.target.errors}% · chi phí ≤ {run.incident.target.budget} điểm · dự phòng ≥ {run.incident.target.headroom}%.</p></div>}<h3>Bắt đầu từ một câu hỏi có thể kiểm chứng</h3><p>Chọn một công cụ bên trái. Đối chiếu ít nhất hai bằng chứng trước khi kết luận nguyên nhân. Lời giải và phương án sửa sẽ mở sau chẩn đoán phù hợp.</p><div className="ir-intake-flow"><span>Request / Job</span><i>→</i><span>Hệ thống đang phục vụ</span><i>→</i><span>Chậm / lỗi</span></div></article>}
        {probe && active !== 'replay' && <article className="ir-probe"><span className="ir-eyebrow">BẰNG CHỨNG ĐÃ THU THẬP</span><h2>{probe.title}</h2>{probe.metrics && <div className="ir-metrics">{probe.metrics.map((m) => <div key={m.label}><small>{m.label}</small><strong>{m.value}</strong></div>)}</div>}<pre>{probe.text}</pre><p className="ir-probe-prompt">Dữ kiện này ủng hộ hay bác bỏ giả thuyết nào? Ghi lại điều bạn suy ra trong sổ điều tra.</p></article>}
        {simulation && challenge && run.simulation && <><div className="ir-sim-heading"><h2>{active === 'experiment' ? experiment?.label : 'Tái hiện hiện trạng'}</h2>{active === 'experiment' && <select aria-label="Góc nhìn mô phỏng" value={simulationView} onChange={(e) => setSimulationView(e.target.value as 'before' | 'after' | 'compare')}><option value="compare">So sánh trước / sau</option><option value="before">Chỉ hiện trạng</option><option value="after">Chỉ sau khi sửa</option></select>}{active === 'experiment' && <select aria-label="Chọn thí nghiệm đã chạy" value={experiment?.id ?? ''} onChange={(e) => setSelectedExperiment(e.target.value)}>{run.experiments.map((e, i) => <option key={e.id} value={e.id}>Lần {i + 1}: {e.label}{e.passed ? ' · Đạt' : ' · Chưa đạt'}</option>)}</select>}</div><ChallengeSimulation challenge={challenge} baseline={run.simulation.baseline} selected={active === 'experiment' && experiment ? experiment.result : run.simulation.baseline} label={experiment?.label ?? 'Hiện trạng'} beforeOnly={active !== 'experiment'} view={simulationView} noteTarget={noteTarget} /></>}
        {active === 'report' && run.report && <article className="ir-report"><span className="ir-eyebrow">CUỘC ĐIỀU TRA ĐÃ LƯU</span><h2>Kết luận sự cố</h2><p className="ir-report-text">{run.report.text}</p><h3>Đối chiếu nguyên nhân</h3><p>{run.report.explanation}</p><h3>Dấu vết điều tra</h3><ol>{run.probes.map((p) => <li key={p.id}><button onClick={() => setActive(p.id)}>{p.title}</button></li>)}</ol><h3>Đào sâu kiến thức liên quan</h3><div className="ir-report-links">{run.report.lessonIds.map((id) => { const l = lessonById(id); return l ? <a key={id} href={href.lesson(l)}>{l.title} →</a> : null; })}</div><a className="btn is-primary" href={href.incidents()}>Nhận ca tiếp theo →</a></article>}
      </section>
      <aside className="ir-notebook"><div ref={setNoteTarget} className="ir-sim-notes" /><section><h2>Sổ điều tra</h2><label htmlFor="ir-notes">Quan sát & giả thuyết đang xét</label><textarea id="ir-notes" rows={4} value={notes} maxLength={8000} disabled={Boolean(run.completedAt)} onChange={(e) => setNotes(e.target.value)} placeholder="Tôi thấy… Điều này gợi ý… Tôi cần đo thêm…" /><div className="ir-note-save"><small>{notes === run.notes ? 'Đã đồng bộ với tài khoản' : 'Có ghi chú chưa lưu'}</small>{!run.completedAt && <button disabled={busy || notes === run.notes} onClick={() => act({ type: 'notes', notes })}>Lưu ghi chú</button>}</div></section>
        {!run.diagnosed && <section className="ir-diagnosis"><h2>Chẩn đoán của bạn</h2><p>Chọn nguyên nhân và ít nhất hai bằng chứng đã thu thập.</p><label htmlFor="ir-cause">Nguyên nhân nghi ngờ</label><select id="ir-cause" value={cause} onChange={(e) => setCause(e.target.value)} disabled={busy}><option value="">Chọn giả thuyết…</option>{run.causes.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select><fieldset disabled={busy}><legend>Bằng chứng dùng để kết luận</legend>{run.probes.length === 0 && <small>Chưa thu thập bằng chứng.</small>}{run.probes.map((p) => <label key={p.id}><input type="checkbox" checked={evidence.includes(p.id)} onChange={(e) => setEvidence((ids) => e.target.checked ? [...ids, p.id] : ids.filter((id) => id !== p.id))} />{p.title}</label>)}</fieldset><label htmlFor="ir-reasoning">Dữ kiện nào xác nhận và bác bỏ giả thuyết?</label><textarea id="ir-reasoning" value={reasoning} onChange={(e) => setReasoning(e.target.value)} maxLength={2500} rows={4} placeholder="Từ bằng chứng… tôi suy ra… Giả thuyết khác không phù hợp vì…" /><small className="ir-field-hint">{reasoning.trim().length}/30 ký tự tối thiểu · {evidence.length}/2 bằng chứng tối thiểu</small><button className="btn is-primary" disabled={busy || !cause || evidence.length < 2 || reasoning.trim().length < 30} onClick={() => act({ type: 'diagnose', causeId: cause, evidenceIds: evidence, reasoning })}>Kiểm tra chẩn đoán →</button></section>}
        {lastDiagnosis && <section className={`ir-feedback ${lastDiagnosis.accepted ? 'is-good' : 'is-bad'}`} role="status"><strong>{lastDiagnosis.accepted ? '✓ Chẩn đoán phù hợp' : 'Cần kiểm tra lại giả thuyết'}</strong><p>{lastDiagnosis.feedback}</p><details><summary>{run.diagnoses.length} lần chẩn đoán</summary>{run.diagnoses.map((d, i) => <p key={d.id}><b>Lần {i + 1} · {run.causes.find((c) => c.id === d.causeId)?.label}</b><br />{d.reasoning}</p>)}</details></section>}
        {run.diagnosed && !run.completedAt && <section className="ir-remediation"><h2>Kiểm chứng cách sửa</h2><label htmlFor="ir-approach">Phương án</label><select id="ir-approach" value={approach} disabled={busy} onChange={(e) => setApproach(e.target.value)}><option value="">Chọn một thay đổi…</option>{run.fixes.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}</select>{run.fixes.find((f) => f.id === approach) && <div className="ir-tradeoff"><b>Lợi ích dự kiến</b><p>{run.fixes.find((f) => f.id === approach)!.benefit}</p><b>Đánh đổi</b><p>{run.fixes.find((f) => f.id === approach)!.tradeoff}</p></div>}<label htmlFor="ir-safety">Điều kiện bảo vệ nghiệp vụ</label><select id="ir-safety" value={safety} onChange={(e) => setSafety(e.target.value)} disabled={busy}><option value="">Chọn điều kiện phải giữ…</option>{run.safety.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select><label htmlFor="ir-prediction">Dự đoán trước khi chạy</label><textarea id="ir-prediction" value={prediction} maxLength={2000} rows={3} onChange={(e) => setPrediction(e.target.value)} placeholder="Tôi kỳ vọng hàng chờ… vì… Rủi ro cần kiểm tra là…" /><small className="ir-field-hint">Dự đoán ít nhất 20 ký tự ({prediction.trim().length}/20).</small><button className="btn is-primary" disabled={busy || !approach || !safety || prediction.trim().length < 20} onClick={() => act({ type: 'experiment', approachId: approach, safetyId: safety, prediction })}>Chạy thí nghiệm →</button></section>}
        {experiment && <section className={`ir-feedback ${experiment.passed ? 'is-good' : 'is-bad'}`} role="status"><strong>{experiment.passed ? '✓ Thí nghiệm đạt' : 'Thí nghiệm chưa đạt'}</strong><p>{experiment.feedback}</p><div className="ir-result-mini"><span>p95 <b>{experiment.result.p95} ms</b></span><span>Lỗi <b>{experiment.result.errors}%</b></span><span>Chi phí <b>{experiment.result.cost}</b></span></div><ul className="ir-checks">{experiment.result.checks.map((c) => <li key={c.label} className={c.ok ? 'is-good' : 'is-bad'}>{c.ok ? '✓' : '○'} {c.label}</li>)}<li className={experiment.safetyPassed ? 'is-good' : 'is-bad'}>{experiment.safetyPassed ? '✓' : '○'} Điều kiện bảo vệ nghiệp vụ</li></ul><p><b>Đánh đổi:</b> {experiment.result.tradeoff}</p></section>}
        {experiment?.passed && !run.completedAt && <section className="ir-signoff"><h2>Kết luận & bài học</h2><label htmlFor="ir-report">Nguyên nhân, bằng chứng, kết quả và giới hạn của cách sửa</label><textarea id="ir-report" value={report} maxLength={4000} rows={5} onChange={(e) => setReport(e.target.value)} placeholder="Sự cố xảy ra vì… Hai dữ kiện xác nhận là… Sau thay đổi… Cần chấp nhận đánh đổi…" /><small>Ít nhất 80 ký tự. Phần giải thích được lưu để tự đối chiếu; không được chấm bằng độ dài.</small><button className="btn is-primary" disabled={busy || report.trim().length < 80} onClick={() => act({ type: 'complete', experimentId: experiment.id, report })}>Lưu báo cáo & kết thúc ca</button></section>}
        {run.completedAt && <section className="ir-feedback is-good"><strong>✓ Cuộc điều tra đã hoàn tất</strong><p>Bằng chứng, ghi chú và các thí nghiệm đã lưu vào tài khoản.</p><button className="btn" onClick={() => setActive('report')}>Đọc báo cáo</button></section>}
        {busy && <p className="ir-saving" role="status">Đang lưu vào tài khoản…</p>}
      </aside>
    </main>
  </div>;
}
