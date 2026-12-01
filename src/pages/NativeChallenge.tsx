import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { lessonById } from '../lessons';
import { lessonItems } from '../practice';
import { NATIVE_GROUPS, nativeQuestions } from '../challenges/native';
import { ChallengeShell } from '../challenges/Shell';
import { usePlayer } from '../engine/usePlayer';
import { PracticeCard } from '../engine/PracticeCard';
import { CodePanel } from '../engine/CodePanel';
import { api, useAuth } from '../engine/auth';
import { usePractice, useMeReady } from '../engine/me';
import { IconPlay, IconPause, IconPrev, IconNext, IconReset } from '../engine/Icons';
import type { InputValues, Lesson } from '../engine/types';
import { href } from '../router';
import { challengeNavigation, nextChallengeId } from '../challenges/catalog';
import './challenges.css';

interface SavedRun { runId: string; beforeConfig: InputValues; afterConfig: InputValues; hypothesis: string; reflection: string; verifiedIds: string[]; completedAt: string; dueDay: string; needsRecheck?: boolean }

export function NativeChallengePage({ id }: { id: string }) {
  const l = lessonById(id), auth = useAuth();
  const uid = auth.status === 'user' ? auth.user.id : null;
  const meReady = useMeReady();
  const [data, setData] = useState<SavedRun | null>(null);
  const contextKey = `${id}:${auth.status === 'loading' ? 'loading' : uid ?? 'guest'}`;
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let live = true; setLoadedKey(null); setData(null); setError(false);
    if (auth.status === 'loading') return;
    if (uid === null) { setLoadedKey(contextKey); return; }
    api<SavedRun | null>(`/api/me/lesson-challenges/${id}`).then((d) => { if (live) { setData(d); setLoadedKey(contextKey); } }).catch(() => { if (live) setError(true); });
    return () => { live = false; };
  }, [id, uid, auth.status, reload]);
  if (!l || l.draft) return <div className="page"><h1>Không tìm thấy thử thách</h1><a href={href.challenges()}>Về lộ trình thử thách</a></div>;
  return <ChallengeShell challenge={{ id: `lab-${id}`, title: l.title }} navigation={challengeNavigation} stageTitle={NATIVE_GROUPS.find((g) => g.ids.includes(id))?.title}>
    {error ? <div className="ch-error" role="alert">Không tải được bản thực hành. <button className="btn" onClick={() => setReload((n) => n + 1)}>Thử lại</button></div> : loadedKey !== contextKey || uid !== null && !meReady ? <p role="status">Đang tải thử thách…</p> : <NativeLab key={`${id}:${uid ?? 'guest'}`} lesson={l} saved={data} signedIn={uid !== null} />}
  </ChallengeShell>;
}

function defaultsOf(l: Lesson): InputValues {
  const out = { ...l.defaults };
  for (const d of l.inputs ?? []) if (out[d.key] === undefined) out[d.key] = d.type === 'select' ? d.options[0].value : d.type === 'toggle' ? false : d.min;
  return out;
}

function NativeLab({ lesson: l, saved, signedIn }: { lesson: Lesson; saved: SavedRun | null; signedIn: boolean }) {
  const questions = useMemo(() => nativeQuestions(l.id), [l.id]);
  const incident = useMemo(() => lessonItems(l.id).find((q) => ['debug', 'review', 'tradeoff', 'predict'].includes(q.kind)) ?? questions[0], [l.id, questions]);
  const [phase, setPhase] = useState<'brief' | 'diagnose' | 'experiment' | 'verify'>(saved ? 'verify' : 'brief');
  const [tool, setTool] = useState<'case' | 'inputs' | 'code' | 'questions'>('case');
  const [inputs, setInputs] = useState<InputValues>(() => saved?.afterConfig ?? defaultsOf(l));
  const [before, setBefore] = useState<InputValues>(() => saved?.beforeConfig ?? defaultsOf(l));
  const [view, setView] = useState<'before' | 'after' | 'compare'>('after');
  const [hypothesis, setHypothesis] = useState(saved?.hypothesis ?? '');
  const [reflection, setReflection] = useState(saved?.reflection ?? '');
  const [pos, setPos] = useState(0);
  const [correct, setCorrect] = useState<Set<string>>(() => new Set(questions.filter((q) => saved?.verifiedIds.includes(q.id)).map((q) => q.id)));
  const [completed, setCompleted] = useState(Boolean(saved && !saved.needsRecheck));
  const [runId, setRunId] = useState(saved?.needsRecheck ? crypto.randomUUID() : saved?.runId ?? crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const practice = usePractice();
  const frames = useMemo(() => l.build(inputs), [l, inputs]);
  const original = useMemo(() => l.build(before), [l, before]);
  const playingFrames = view === 'before' ? original : frames;
  const player = usePlayer(playingFrames.length, playingFrames, phase !== 'brief');
  const frame = playingFrames[Math.min(player.index, playingFrames.length - 1)];
  const View = l.View;
  const currentQuestion = questions[Math.min(pos, questions.length - 1)];
  const allCorrect = questions.length > 0 && questions.every((q) => correct.has(q.id));
  const setInput = (key: string, value: string | number | boolean) => { setInputs((v) => ({ ...v, [key]: value })); setCompleted(false); setRunId(crypto.randomUUID()); };
  const logs = playingFrames.slice(0, player.index + 1).flatMap((f) => f.log ?? []);
  const finish = async () => {
    setBusy(true); setError('');
    try {
      if (signedIn) await api(`/api/me/lesson-challenges/${l.id}`, { method: 'PUT', body: { runId, beforeConfig: before, afterConfig: inputs, hypothesis, reflection } });
      setCompleted(true);
    } catch { setError('Chưa lưu được. Hãy chờ các câu kiểm chứng được đồng bộ rồi thử lại; cấu hình và nội dung vẫn được giữ ở đây.'); }
    finally { setBusy(false); }
  };
  const incidentCode = incident && 'code' in incident ? incident.code : incident?.kind === 'review' ? incident.lines.join('\n') : undefined;
  return <div className="ch-native">
    <nav className="ch-flow" aria-label="Các bước thử thách">{(['brief','diagnose','experiment','verify'] as const).map((p,i) => <button key={p} className={phase === p ? 'is-on' : ''} onClick={() => { setPhase(p); if (p === 'experiment') setTool('inputs'); if (p === 'verify') setTool('questions'); }}>{i+1}. {['Nhận bài toán','Tái hiện & chẩn đoán','Thử phương án','Kiểm chứng'][i]}</button>)}</nav>
    <div className="native-workspace">
      <div className="native-canvas">
        {phase === 'brief' ? <article className="ch-intake"><span className="ch-eyebrow">THỬ THÁCH GẮN VỚI BÀI HỌC · {l.level}</span><h2>{l.title}</h2><section><h3>Bối cảnh và kiến thức cần vận dụng</h3><p>{l.summary}</p></section><section className="ch-incident"><h3>Bài toán bạn cần giải</h3><p>{incident?.prompt ?? 'Chưa có đề kiểm chứng cho bài này.'}</p></section>{incidentCode && <section><h3>Code / cấu hình / log ban đầu trong đề</h3><pre>{incidentCode}</pre></section>}<section><h3>Bạn sẽ làm gì?</h3><ol><li>Tái hiện tình huống bằng mô phỏng gốc của bài. Đối chiếu dữ kiện trong đề với các tham số có sẵn.</li><li>Dừng ở bước quyết định và giải thích trạng thái, code hoặc log nào là bằng chứng.</li><li>Lưu hiện trạng, thay một yếu tố và so sánh phương án; nếu bài không có tham số, đối chiếu các bước và code.</li><li>Giải {questions.length} câu kiểm chứng riêng của bài và viết kết luận, gồm điều kiện đúng cùng đánh đổi.</li></ol></section><button className="btn is-primary" onClick={() => setPhase('diagnose')}>Tái hiện bài toán →</button><p className="ch-input-note">Mô phỏng và code được dùng trực tiếp từ bài gốc, không thay bằng mô hình queue chung.</p></article> : <>
          <div className="native-view-controls"><span>{view === 'before' ? 'Hiện trạng đã lưu' : view === 'compare' ? 'Đối chiếu hiện trạng / phương án' : 'Phương án đang thử'}</span><div><button className="btn" onClick={() => setView('before')}>Hiện trạng</button><button className="btn" onClick={() => setView('after')}>Phương án</button><button className="btn" onClick={() => setView('compare')}>So sánh</button></div></div>
          <div className={`native-stage ${view === 'compare' ? 'is-compare' : ''}`} style={{ '--dur': `${player.transitionMs}ms` } as CSSProperties}>
            {view === 'compare' ? <><div><small>Hiện trạng đã lưu</small><View frame={original[Math.min(player.index, original.length - 1)]} index={Math.min(player.index, original.length - 1)} inputs={before} /></div><div><small>Phương án đang thử</small><View frame={frame} index={player.index} inputs={inputs} /></div></> : <View frame={frame} index={player.index} inputs={view === 'before' ? before : inputs} />}
          </div>
          <div className="ch-player"><button className="btn" onClick={player.reset} aria-label="Về đầu mô phỏng"><IconReset /></button><button className="btn" onClick={player.prev} disabled={player.index === 0} aria-label="Bước trước"><IconPrev /></button><button className="btn is-primary" onClick={player.toggle}>{player.playing ? <IconPause /> : <IconPlay />}{player.playing ? 'Tạm dừng' : 'Chạy mô phỏng'}</button><button className="btn" onClick={player.next} disabled={player.index === player.count - 1} aria-label="Bước tiếp"><IconNext /></button><label className="ch-speed">Tốc độ<select aria-label="Tốc độ mô phỏng" value={player.speed} onChange={(e) => player.setSpeed(Number(e.target.value))}>{[.5,1,2,4].map((s) => <option key={s} value={s}>{s}×</option>)}</select></label><span className="ch-time">Bước {player.index+1}/{player.count}</span><input className="ch-timeline" aria-label="Tua mô phỏng" type="range" min={0} max={player.count-1} value={player.index} onChange={(e) => player.setIndex(Number(e.target.value))} /></div>
        </>}
      </div>
      <aside className="native-side">
        <section className="native-note"><span className="ch-eyebrow">{phase === 'brief' ? 'YÊU CẦU ĐẦU RA' : `BƯỚC ${player.index+1}/${player.count}`}</span><h2>{phase === 'brief' ? 'Hiểu nguyên nhân, kiểm chứng cách xử lý' : frame.title}</h2><div className="native-note-body">{phase === 'brief' ? <p>Chỉ hoàn thành sau khi giải đúng các câu riêng của bài và nêu bằng chứng, kết quả thực nghiệm, cùng giới hạn của phương án.</p> : frame.note}</div>{phase !== 'brief' && <div className="native-note-actions"><button className="btn" onClick={player.prev} disabled={player.index===0}>← Trước</button><button className="btn is-primary" onClick={player.next} disabled={player.index===player.count-1}>Bước tiếp →</button></div>}</section>
        <nav className="native-tool-tabs" aria-label="Công cụ thực hành">{(['case','inputs','code','questions'] as const).map((t) => <button key={t} className={tool===t?'is-on':''} onClick={() => setTool(t)}>{({case:'Đề bài',inputs:'Thử nghiệm',code:'Code & log',questions:'Kiểm chứng'})[t]}</button>)}</nav>
        <div className="native-tools">
          {tool==='case' && <><h2>Bài toán đang giải</h2><p>{incident?.prompt}</p>{incidentCode && <pre className="native-code">{incidentCode}</pre>}<h3>Cần tìm bằng chứng gì?</h3><ol><li>Đầu vào nào dẫn tới trạng thái bất lợi?</li><li>Bước nào làm thay đổi kết quả? Đối chiếu code và log.</li><li>Cách xử lý có giữ tính đúng, thứ tự, bảo mật và độ bền cần thiết không?</li></ol><button className="btn" onClick={() => { setPhase('experiment'); setTool('inputs'); }}>Chọn cấu hình để thử →</button><a className="native-lesson-link" href={href.lesson(l)}>Đọc bài giảng gốc →</a></>}
          {tool==='inputs' && <><h2>Thực nghiệm có đối chứng</h2><p>Lưu cấu hình hiện trạng trước khi thay đổi. Giữ các yếu tố khác cố định để so sánh được nguyên nhân.</p><button className="btn" onClick={() => { setBefore({ ...inputs }); setCompleted(false); setRunId(crypto.randomUUID()); }}>Lưu cấu hình này làm hiện trạng</button><fieldset className="ch-fields" disabled={busy}>{(l.inputs??[]).map((d) => <div className="ch-field" key={d.key}><label htmlFor={`native-${d.key}`}>{d.label}</label>{d.type==='select' ? <select id={`native-${d.key}`} value={String(inputs[d.key])} onChange={(e)=>setInput(d.key,e.target.value)}>{d.options.map((o)=><option key={o.value} value={o.value}>{o.label}</option>)}</select> : d.type==='toggle' ? <input id={`native-${d.key}`} type="checkbox" checked={Boolean(inputs[d.key])} onChange={(e)=>setInput(d.key,e.target.checked)} /> : <><input id={`native-${d.key}`} type="range" min={d.min} max={d.max} step={d.step??1} value={Number(inputs[d.key])} onChange={(e)=>setInput(d.key,Number(e.target.value))} /><output>{String(inputs[d.key])}</output></>}{d.hint&&<small>{d.hint}</small>}</div>)}</fieldset>{!l.inputs?.length&&<p>Bài này không có tham số; dùng tiến/lùi để kiểm chứng sự thay đổi qua từng bước và dòng code.</p>}<div className="ch-field"><label htmlFor="native-hypothesis">Giả thuyết và bằng chứng</label><textarea id="native-hypothesis" rows={4} value={hypothesis} onChange={(e)=>{setHypothesis(e.target.value);setRunId(crypto.randomUUID());setCompleted(false);}} maxLength={2000} placeholder="Tôi nghi ngờ… vì ở bước… state/log/code cho thấy… Tôi thử…" /></div><button className="btn is-primary" onClick={()=>{setView('compare');setPhase('verify');setTool('questions');}}>Đối chiếu và kiểm chứng →</button></>}
          {tool==='code' && <><CodePanel files={l.code} active={frame.code} /><details><summary>Log tới bước đang xem · {logs.length}</summary><pre className="native-code">{logs.map((e)=>`[${e.kind}] ${e.text}`).join('\n')||'Chưa có log ở bước này.'}</pre></details></>}
          {tool==='questions' && <><h2>Kiểm chứng hiểu và vận dụng</h2><p>{correct.size}/{questions.length} câu đạt. Đây là câu hỏi riêng của bài; kết quả kỹ thuật trong mô phỏng không thay cho việc giải thích.</p>{currentQuestion&&<PracticeCard key={currentQuestion.id} item={currentQuestion} prev={practice.get(currentQuestion.id)} compact onNext={(r)=>{setCorrect((old)=>{const n=new Set(old);if(r===2)n.add(currentQuestion.id);else n.delete(currentQuestion.id);return n;});setPos((n)=>(n+1)%questions.length);}} />}<div className="native-question-dots">{questions.map((q,i)=><button key={q.id} className={correct.has(q.id)?'is-good':''} onClick={()=>setPos(i)} aria-label={`Câu kiểm chứng ${i+1}`}>{correct.has(q.id)?'✓':i+1}</button>)}</div><div className="ch-field"><label htmlFor="native-reflection">Kết luận và đánh đổi</label><textarea id="native-reflection" value={reflection} maxLength={3000} rows={4} onChange={(e)=>{setReflection(e.target.value);setRunId(crypto.randomUUID());setCompleted(false);}} placeholder="Cấu hình trước/sau khác gì? Bằng chứng xác nhận nguyên nhân? Điều kiện nào khiến cách này không còn phù hợp?" /></div>{hypothesis.trim().length<15&&<p className="ch-input-note">Ghi giả thuyết và bằng chứng ở phần Thử nghiệm trước khi hoàn tất.</p>}<button className="btn is-primary" disabled={busy||!allCorrect||hypothesis.trim().length<15||reflection.trim().length<30} onClick={()=>void finish()}>{busy?'Đang lưu…':'Hoàn tất thử thách'}</button>{error&&<p className="ch-error" role="alert">{error}</p>}{completed&&<div className="ch-takeaway"><b>✓ Đã hoàn thành thử thách</b><p>{signedIn?'Đã lưu cấu hình, kết luận và lịch ôn sau 7 ngày vào tài khoản.':'Kết quả ở phiên học này. Đăng nhập để lưu và ôn lại.'}</p>{nextChallengeId(`lab-${l.id}`)&&<a className="btn" href={href.challenges(nextChallengeId(`lab-${l.id}`))}>Thử thách tiếp theo →</a>}</div>}</>}
        </div>
      </aside>
    </div>
  </div>;
}
