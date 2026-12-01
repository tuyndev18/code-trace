import { useEffect, useMemo, useState } from 'react';
import { CHALLENGES, challengeById, approachesFor, simulate, type Challenge, type ExperimentResult } from '../challenges/model.mjs';
import { getChallenges, saveExperiment, saveReflection, type Attempt, type ChallengeData } from '../challenges/api';
import { ChallengeSimulation } from '../challenges/Simulation';
import { useAuth } from '../engine/auth';
import { LoginOptions } from '../engine/AccountButton';
import { lessonById } from '../lessons';
import { href } from '../router';
import { ChallengeCatalog as Catalog } from './ChallengeCatalog';
import { nextChallengeId as nextChallenge, groupForChallenge as pathOfChallenge } from '../challenges/catalog';
import { ChallengeShell } from '../challenges/Shell';
import { CaseIntake, CaseDiagnosis } from '../challenges/CaseIntake';
import { NATIVE_LESSONS } from '../challenges/native';
import './challenges.css';

const empty: ChallengeData = { today: '', progress: [], history: [] };
const predictionLabels: Record<string, string> = { lower: 'Nhanh hơn', same: 'Gần như giữ nguyên', higher: 'Chậm hơn' };

export function ChallengesPage({ id }: { id?: string }) {
  const auth = useAuth();
  const uid = auth.status === 'user' ? auth.user.id : null;
  const [data, setData] = useState<ChallengeData>(empty);
  const [loadedFor, setLoadedFor] = useState<number | null>(null);
  const [error, setError] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let live = true;
    setError(false); setData(empty); setLoadedFor(null);
    if (uid === null) return;
    getChallenges(id).then((d) => { if (live) { setData(d); setLoadedFor(uid); } }).catch(() => { if (live) setError(true); });
    return () => { live = false; };
  }, [uid, reload, id]);
  const ready = auth.status !== 'loading' && (uid === null || loadedFor === uid);
  const updateSaved = (a: Attempt) => setData((d) => {
    const previous = d.progress.find((p) => p.challengeId === a.challengeId);
    const completedAt = a.completedAt && (!previous?.completedAt || a.completedAt > previous.completedAt) ? a.completedAt : previous?.completedAt ?? null;
    const date = completedAt ? new Date(completedAt.includes('T') ? completedAt : `${completedAt.replace(' ', 'T')}Z`) : null;
    if (date) date.setDate(date.getDate() + 7);
    const dueDay = date ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}` : null;
    const p = { challengeId: a.challengeId, attempts: (previous?.attempts ?? 0) + (d.history.some((h) => h.id === a.id) ? 0 : 1), solved: previous?.solved || Number(Boolean(a.completedAt && a.variant === 'base')), transferred: previous?.transferred || Number(Boolean(a.completedAt && a.variant === 'transfer')), completedAt, dueDay };
    return { ...d, progress: [p, ...d.progress.filter((p) => p.challengeId !== a.challengeId)], history: [a, ...d.history.filter((h) => h.id !== a.id)] };
  });
  const c = id ? challengeById(id) : undefined;
  if (id && !c) return <div className="page"><h1>Không tìm thấy thử thách</h1><a href={href.challenges()}>← Tất cả thử thách</a></div>;
  if (c) return <ChallengeShell challenge={c}>{error ? <div className="ch-error" role="alert">Không tải được lịch sử. <button className="btn" onClick={() => setReload((n) => n + 1)}>Thử lại</button></div> : !ready ? <p role="status">Đang tải phòng thực hành…</p> : <Detail key={c.id + ':' + (uid ?? 'guest')} c={c} data={data} signedIn={uid !== null} onSaved={updateSaved} />}</ChallengeShell>;
  return <div className="page challenge-page"><header className="page-head"><h1 className="page-title">Thử thách sửa hệ thống</h1><p className="page-sub">Quan sát vấn đề, thử một thay đổi và kiểm tra kết quả. Bắt đầu từ bài được gợi ý hoặc tìm bài bạn muốn luyện.</p><p className="muted small">{NATIVE_LESSONS.length} bài theo kiến thức · {CHALLENGES.length} tình huống thực hành</p></header>
    {uid === null && ready && <details className="ch-login"><summary>Học thử không cần tài khoản · đăng nhập để lưu thí nghiệm và lịch ôn</summary><p>Lượt thử của khách chỉ giữ trong trang đang mở.</p>{auth.status === 'anon' && auth.available && <LoginOptions providers={auth.providers} returnTo={href.challenges()} />}</details>}
    {error ? <div className="ch-error" role="alert">Không tải được lịch sử. <button className="btn" onClick={() => setReload((n) => n + 1)}>Thử lại</button></div> : !ready ? <p role="status">Đang tải phòng thực hành…</p> : <Catalog data={data} />}
  </div>;
}

function Detail({ c, data, signedIn, onSaved }: { c: Challenge; data: ChallengeData; signedIn: boolean; onSaved: (a: Attempt) => void }) {
  const [variant, setVariant] = useState('base');
  const [round, setRound] = useState(0);
  const [locked, setLocked] = useState(false);
  return <><div className="ch-detail-nav"><span className="chip">{pathOfChallenge(c.id)?.title} · {pathOfChallenge(c.id)?.level}</span><div className="ch-variants" aria-label="Mức tải"><button className={`btn ${variant === 'base' ? 'is-primary' : ''}`} disabled={locked} aria-pressed={variant === 'base'} onClick={() => setVariant('base')}>Tình huống gốc · {c.load}/s</button><button className={`btn ${variant === 'transfer' ? 'is-primary' : ''}`} disabled={locked} aria-pressed={variant === 'transfer'} onClick={() => setVariant('transfer')}>Vận dụng · {c.transferLoad}/s</button></div><button className="btn ch-restart" disabled={locked} onClick={() => setRound((n) => n + 1)}>Tự giải lại từ cấu hình gốc</button></div>
    <Lab key={`${variant}:${round}`} c={c} variant={variant} signedIn={signedIn} history={round > 0 ? [] : data.history.filter((h) => h.challengeId === c.id && h.variant === variant)} onSaved={onSaved} onLocked={setLocked} onTransfer={() => setVariant('transfer')} fresh={round > 0} />
    </>;
}

function Comparison({ before, after }: { before: ExperimentResult; after: ExperimentResult }) {
  const rows = [{ label: 'Độ trễ p95', a: before.p95, b: after.p95, unit: 'ms', lower: true }, { label: 'Lỗi / timeout', a: before.errors, b: after.errors, unit: '%', lower: true }, { label: 'Request xử lý xong', a: before.completed, b: after.completed, unit: '', lower: false }, { label: 'Chi phí', a: before.cost, b: after.cost, unit: 'điểm', lower: true }];
  return <div className="ch-compare-metrics">{rows.map((m) => <div key={m.label}><small>{m.label}</small><div><span>{m.a} {m.unit}</span><i>→</i><b>{m.b} {m.unit}</b></div><small className={(m.lower ? m.b < m.a : m.b > m.a) ? 'is-good' : m.b === m.a ? '' : 'is-hot'}>{m.b === m.a ? 'Giữ nguyên' : `${m.b > m.a ? '+' : ''}${Math.round((m.b - m.a) * 10) / 10} ${m.unit}`}</small></div>)}</div>;
}

function Lab({ c, variant, history, signedIn, onSaved, onLocked, onTransfer, fresh }: { c: Challenge; variant: string; history: Attempt[]; signedIn: boolean; onSaved: (a: Attempt) => void; onLocked: (locked: boolean) => void; onTransfer: () => void; fresh: boolean }) {
  const [noteTarget, setNoteTarget] = useState<HTMLDivElement | null>(null);
  const latest = history[0];
  const [phase, setPhase] = useState<'intake' | 'diagnose' | 'fix' | 'verify'>(latest ? 'verify' : 'intake');
  const [suspect, setSuspect] = useState('');
  const choices = useMemo(() => approachesFor(c), [c]);
  const baseline = useMemo(() => simulate(c, c.defaults, variant), [c, variant]);
  const [mode, setMode] = useState<'explore' | 'practice'>(fresh || latest ? 'practice' : 'explore');
  const [choice, setChoice] = useState(0);
  const [config, setConfig] = useState<Record<string, string>>(() => ({ ...(latest?.config ?? c.defaults) }));
  const [previewConfig, setPreviewConfig] = useState<Record<string, string>>(() => ({ ...(latest?.config ?? c.defaults) }));
  const [hypothesis, setHypothesis] = useState('');
  const [prediction, setPrediction] = useState('lower');
  const [hints, setHints] = useState(latest?.hints ?? 0);
  const [attempts, setAttempts] = useState<Attempt[]>(history);
  const [current, setCurrent] = useState<Attempt | null>(latest ?? null);
  const [reflection, setReflection] = useState(latest?.reflection ?? '');
  const [saved, setSaved] = useState(Boolean(latest));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [comparison, setComparison] = useState('');
  const selected = useMemo(() => simulate(c, mode === 'explore' ? choices[choice].config : previewConfig, variant), [c, mode, choice, choices, previewConfig, variant]);
  const locked = busy || (signedIn && current !== null && !saved);
  useEffect(() => { onLocked(locked); return () => onLocked(false); }, [locked, onLocked]);
  const remember = (a: Attempt) => { setCurrent(a); setAttempts((all) => [a, ...all.filter((x) => x.id !== a.id)]); onSaved(a); };
  const persist = async (a: Attempt) => { setBusy(true); setError(''); try { const remote = await saveExperiment(a); remember(remote); setSaved(true); } catch { setError('Chưa lưu được thí nghiệm. Kết quả vẫn ở đây; hãy thử lưu lại trước khi rời trang.'); } finally { setBusy(false); } };
  const run = async () => {
    const next = simulate(c, config, variant), ratio = next.p95 / (current?.result.p95 ?? baseline.p95);
    const actual = ratio < .95 ? 'lower' : ratio > 1.05 ? 'higher' : 'same';
    setComparison(`${actual === prediction ? 'Dự đoán khớp' : 'Dự đoán chưa khớp'}: ${predictionLabels[actual].toLowerCase()} so với lần đo trước.`);
    const a: Attempt = { id: crypto.randomUUID(), challengeId: c.id, variant, config: { ...config }, hypothesis: hypothesis.trim(), prediction, hints, result: next, reflection: null, createdAt: new Date().toISOString(), completedAt: null };
    setPhase('verify'); remember(a); setPreviewConfig({ ...config }); setReflection(''); setSaved(false); setHypothesis(''); if (signedIn) await persist(a);
  };
  const complete = async () => { if (!current) return; setBusy(true); setError(''); try { remember(signedIn ? await saveReflection(current, reflection) : { ...current, reflection: reflection.trim(), completedAt: current.result.passed ? new Date().toISOString() : null }); } catch { setError('Chưa lưu được lời giải thích. Nội dung vẫn ở đây, bạn có thể thử lại.'); } finally { setBusy(false); } };
  return <div className="ch-lab-shell"><nav className="ch-lab-toolbar ch-flow" aria-label="Các bước giải sự cố">{(['intake','diagnose','fix','verify'] as const).map((p,i) => <button key={p} className={phase === p ? 'is-on' : ''} disabled={locked || (p==='fix' && !suspect && !current) || (p==='verify' && !current)} onClick={() => setPhase(p)}>{i+1}. {['Nhận ca sự cố','Tái hiện & chẩn đoán','Thử cách khắc phục','Kiểm chứng'][i]}</button>)}</nav><div className="ch-lab-canvas">{phase === 'intake' ? <CaseIntake challenge={c} onStart={() => setPhase('diagnose')} /> : <ChallengeSimulation challenge={c} beforeOnly={phase === "diagnose"} noteTarget={noteTarget} baseline={baseline} selected={selected} label={mode === 'explore' ? choices[choice].label : current ? 'Thí nghiệm của bạn' : 'Cấu hình chưa tối ưu'} />}
    </div><aside className="ch-lab-side"><div className="ch-note-host" ref={setNoteTarget} />{phase !== 'intake' && <details className="ch-related"><summary>Nhắc lại tình huống</summary><p>{c.description}</p></details>}{phase === 'intake' && <details className="ch-related"><summary>Cách thực hành ca này</summary><ol><li>Đọc bối cảnh và giữ đúng yêu cầu nghiệp vụ.</li><li>Chạy hiện trạng, tìm thành phần có công việc dồn lại.</li><li>Nêu giả thuyết từ bằng chứng trước khi chọn cách sửa.</li><li>So sánh trước/sau, kiểm tra cả lỗi, độ trễ và đánh đổi.</li></ol></details>}{phase === 'diagnose' && <CaseDiagnosis challenge={c} baseline={baseline} suspect={suspect} onSuspect={setSuspect} reason={hypothesis} onReason={setHypothesis} onContinue={() => setPhase('fix')} />}<div className="ch-goal"><b>Nhiệm vụ</b><span>Xử lý {selected.load} yêu cầu/giây. Ít nhất 95% yêu cầu xong trong {c.target} ms, lỗi không quá 1%, chi phí tối đa {c.budget} điểm và còn 10% năng lực dự phòng.</span></div>
    {(phase === 'fix' || phase === 'verify') && mode === 'explore' && <div className="ch-approaches" aria-label="Các cách giải quyết">{choices.map((a, i) => <button key={a.label} className={i === choice ? 'is-selected' : ''} aria-pressed={i === choice} onClick={() => setChoice(i)}><small>PHƯƠNG ÁN {i + 1}</small><b>{a.label}</b><span>{a.benefit}</span></button>)}</div>}
    {(phase === 'fix' || phase === 'verify') && <><div className="ch-mode" role="tablist" aria-label="Cách học"><button role="tab" aria-selected={mode==='explore'} disabled={locked} onClick={() => setMode('explore')}>Xem cách sửa</button><button role="tab" aria-selected={mode==='practice'} disabled={locked} onClick={() => setMode('practice')}>Tự thử phương án</button></div><Comparison before={baseline} after={selected} />
    {mode === 'explore' ? <><div className="ch-tradeoffs"><section><small>ĐƯỢC GÌ?</small><h2>{choices[choice].label}</h2><p>{choices[choice].benefit}</p><div className={`ch-status ${selected.passed ? 'is-good' : 'is-hot'}`}>{selected.passed ? '✓ Đạt các ràng buộc ở mức tải này' : '○ Phương án này chưa giải quyết đủ yêu cầu'}</div></section><section><small>ĐÁNH ĐỔI GÌ?</small><h2>Chi phí, độ mới và độ phức tạp</h2><p>{choices[choice].tradeoff}</p><p className="ch-muted">Đừng chỉ chọn phương án có p95 thấp nhất. Hãy kiểm tra ngân sách và yêu cầu nghiệp vụ.</p></section></div><button className="btn is-primary" onClick={() => { setMode('practice'); setPreviewConfig({ ...c.defaults }); }}>Tôi đã hiểu · tự thử một phương án →</button></> : <div className="ch-practice-layout">
      <section className="ch-panel ch-practice-form"><span className="ch-eyebrow">TỰ GIẢI · KIỂM CHỨNG GIẢ THUYẾT</span><h2>Thay đổi gì, vì sao?</h2><p>Chọn cấu hình, dự đoán rồi chạy. Mô phỏng chỉ đổi sau khi bạn xác nhận thí nghiệm.</p>
        <fieldset disabled={locked} className="ch-fields">{c.controls.map((control) => <div className="ch-field" key={control.key}><label htmlFor={`ch-control-${control.key}`}>{control.label}</label><select id={`ch-control-${control.key}`} value={config[control.key]} onChange={(e) => setConfig((p) => ({ ...p, [control.key]: e.target.value }))}>{control.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select><small>{control.hint}</small></div>)}<div className="ch-field"><label htmlFor="ch-hypothesis">Giả thuyết của bạn</label><textarea id="ch-hypothesis" value={hypothesis} maxLength={2000} onChange={(e) => setHypothesis(e.target.value)} placeholder="Tôi thấy công việc dồn ở… Tôi thay đổi… để…" rows={3} /></div><div className="ch-field"><label htmlFor="ch-prediction">Dự đoán độ trễ p95</label><select id="ch-prediction" value={prediction} onChange={(e) => setPrediction(e.target.value)}>{Object.entries(predictionLabels).map(([key, text]) => <option value={key} key={key}>{text}</option>)}</select></div></fieldset>
        <button className="btn is-primary" disabled={locked || hypothesis.trim().length < 15} onClick={() => void run()}>{busy ? 'Đang lưu…' : 'Chạy thí nghiệm →'}</button><small className="ch-input-note">Giải thích ý định của bạn bằng ít nhất 15 ký tự.</small>
        <details className="ch-hints"><summary>Cần gợi ý?</summary>{c.hints.slice(0, hints).map((hint, i) => <p key={hint}>{i + 1}. {hint}</p>)}{hints < c.hints.length && <button className="btn" disabled={busy} onClick={() => setHints((n) => n + 1)}>Mở gợi ý tiếp theo</button>}</details>
      </section>
      <section className={`ch-panel ch-verdict ${current?.result.passed ? 'is-success' : ''}`} aria-live="polite">{current ? <><h2>{current.completedAt ? '✓ Đã hoàn thành thử thách' : current.result.passed ? 'Đạt các điều kiện kỹ thuật' : 'Chưa đạt · tiếp tục điều tra'}</h2>{comparison && <p>{comparison}</p>}<p><b>Bạn đã thử:</b> {current.hypothesis}</p><ul className="ch-checks">{selected.checks.map((check) => <li key={check.label} className={check.ok ? 'is-good' : 'is-hot'}>{check.ok ? '✓' : '○'} {check.label}</li>)}</ul>{signedIn && <p className="ch-save-status">{saved ? '✓ Thí nghiệm đã lưu vào tài khoản.' : 'Thí nghiệm chưa được lưu.'}</p>}{signedIn && !saved && <button className="btn" disabled={busy} onClick={() => void persist(current)}>Thử lưu lại</button>}<div className="ch-field"><label htmlFor="ch-reflection">{current.result.passed ? 'Giải thích để hoàn tất' : 'Rút ra điều gì từ lần thử này?'}</label><textarea id="ch-reflection" value={reflection} onChange={(e) => setReflection(e.target.value)} rows={3} maxLength={3000} placeholder="Hàng chờ thay đổi ở đâu? Vì sao? Phương án phải đánh đổi điều gì?" /></div><button className="btn" disabled={busy || reflection.trim().length < 30 || (signedIn && !saved)} onClick={() => void complete()}>{current.result.passed ? 'Lưu giải thích & hoàn tất' : 'Lưu nhận xét'}</button><small className="ch-input-note">Ít nhất 30 ký tự để nêu nguyên nhân và đánh đổi.</small>{current.completedAt && <div className="ch-takeaway"><b>Điểm cần nhớ</b><p>{c.takeaway}</p><p>{signedIn ? 'Đã lưu. Quay lại sau 7 ngày để tự giải mà không nhìn lời giải cũ.' : 'Đăng nhập để lưu kết quả và lịch ôn.'}</p>{nextChallenge(c.id) && <a className="btn is-primary" href={href.challenges(nextChallenge(c.id))}>Bài tiếp theo trong lộ trình →</a>}{variant === 'base' && <button className="btn is-primary" onClick={onTransfer}>Thử ở mức tải mới →</button>}</div>}</> : <><h2>Kết quả lần thử</h2><p>Chọn một thay đổi rồi bấm Chạy thí nghiệm. Kết quả sẽ hiện ở đây để bạn so sánh.</p></>}{error && <p className="ch-error" role="alert">{error}</p>}</section>
    </div>}
    <details className="ch-assumptions"><summary>Giả định cụ thể của phương án đang xem</summary><p>Tải đều, trừ bài email có burst ngắn mỗi 100 ms. Cache, Bloom và fallback dùng phân bố hit/miss cố định. Mô hình công việc và hàng chờ không chạy database hay mạng thật.</p><ul>{selected.assumptions.map((r) => <li key={r.id}>{r.label}: {r.lanes} vị trí, {r.ms.toFixed(1)} ms / tác vụ, {r.repeat} lượt / request{r.chance !== undefined ? `, ${Math.round(r.chance * 1000) / 10}% request đi qua` : ''}{r.afterMs !== undefined ? `; sau ${r.afterMs / 1000}s chi phí tăng tới ${r.lateMs} ms` : ''}{r.heavyEvery ? `; mỗi ${r.heavyEvery} job có một job nặng ${r.heavyMs} ms` : ''}{r.maxQueue !== undefined ? `; hàng chờ tối đa ${r.maxQueue}` : ''}.</li>)}</ul></details>
    {attempts.length > 0 && <details className="ch-history"><summary>Nhật ký của bạn · {attempts.length} thí nghiệm</summary><div className="ch-table-scroll"><table><thead><tr><th>Lần</th><th>Bạn thay đổi gì?</th><th>p95</th><th>Lỗi</th><th>Chi phí</th><th>Kết quả</th></tr></thead><tbody>{attempts.map((a, i) => <tr key={a.id}><td><button className="btn" disabled={locked} onClick={() => { setCurrent(a); setPreviewConfig({ ...a.config }); setReflection(a.reflection ?? ''); setComparison(''); setMode('practice'); }}>{attempts.length - i}</button></td><td>{c.controls.map((control) => `${control.label}: ${control.options.find((o) => o.value === a.config[control.key])?.label}`).join(' · ')}</td><td>{a.result.p95} ms</td><td>{a.result.errors}%</td><td>{a.result.cost}</td><td>{a.completedAt ? 'Đã hoàn tất' : a.result.passed ? 'Đạt kỹ thuật' : 'Chưa đạt'}</td></tr>)}</tbody></table></div></details>}
    <details className="ch-related"><summary>Học lại kiến thức liên quan · {c.lessonIds.length} bài</summary><div className="chip-row">{c.lessonIds.map(lessonById).filter((l) => l !== undefined).map((l) => <a key={l.id} className="btn" href={href.lesson(l)}>{l.title} →</a>)}</div></details>
</>}</aside></div>;
}
