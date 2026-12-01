import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { lessonById } from '../lessons';
import { lessonItems } from '../practice';
import { NATIVE_GROUPS, nativeQuestions } from '../challenges/native';
import { ChallengeShell } from '../challenges/Shell';
import { SPEEDS, usePlayer, type Player } from '../engine/usePlayer';
import { PracticeCard } from '../engine/PracticeCard';
import { CodePanel } from '../engine/CodePanel';
import { api, useAuth } from '../engine/auth';
import { usePractice, useMeReady } from '../engine/me';
import { IconPlay, IconPause, IconPrev, IconNext, IconEnd, IconReset, IconCode, IconInfo, IconSliders, IconCheck } from '../engine/Icons';
import type { InputValues, Lesson } from '../engine/types';
import { href } from '../router';
import { challengeNavigation, nextChallengeId } from '../challenges/catalog';
import './challenges.css';
import './native-challenge.css';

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
  const [tool, setTool] = useState<'case' | 'inputs' | 'code' | 'questions'>(saved ? 'questions' : 'case');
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
  const workspace = useRef<HTMLDivElement>(null), note = useRef<HTMLElement>(null);
  const [sideWidth, setSideWidth] = useState(() => readSplit('ws-side-w'));
  const [noteHeight, setNoteHeight] = useState(() => readSplit('ws-note-h'));
  const [wide, setWide] = useState(false);
  const split = (axis: 'x' | 'y') => (event: React.PointerEvent<HTMLDivElement>) => {
    if (!workspace.current || !note.current) return;
    event.preventDefault();
    const target = event.currentTarget, bounds = workspace.current.getBoundingClientRect();
    const side = note.current.parentElement!.getBoundingClientRect();
    target.setPointerCapture(event.pointerId);
    let value = 0;
    const move = (e: PointerEvent) => {
      if (axis === 'x') {
        value = Math.round(Math.min(Math.max(bounds.right - e.clientX - 6, 320), bounds.width - 380));
        setWide(false); setSideWidth(value);
      } else {
        value = Math.round(Math.min(Math.max(e.clientY - side.top - 5, 110), side.height - 170));
        setNoteHeight(value);
      }
    };
    const stop = () => {
      target.removeEventListener('pointermove', move); target.removeEventListener('pointerup', stop); target.removeEventListener('pointercancel', stop);
      if (value) writeSplit(axis === 'x' ? 'ws-side-w' : 'ws-note-h', value);
    };
    target.addEventListener('pointermove', move); target.addEventListener('pointerup', stop); target.addEventListener('pointercancel', stop);
  };
  const resetSplit = (axis: 'x' | 'y') => { if (axis === 'x') setSideWidth(0); else setNoteHeight(0); writeSplit(axis === 'x' ? 'ws-side-w' : 'ws-note-h', 0); };
  const frames = useMemo(() => l.build(inputs), [l, inputs]);
  const original = useMemo(() => l.build(before), [l, before]);
  const playingFrames = view === 'before' ? original : frames;
  const player = usePlayer(playingFrames.length, playingFrames, phase !== 'brief');
  const frame = playingFrames[Math.min(player.index, playingFrames.length - 1)];
  const View = l.View;
  const currentQuestion = questions[Math.min(pos, questions.length - 1)];
  const allCorrect = questions.length > 0 && questions.every((q) => correct.has(q.id));
  const setInput = (key: string, value: string | number | boolean) => { setView('after'); setInputs((v) => ({ ...v, [key]: value })); setCompleted(false); setRunId(crypto.randomUUID()); };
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
  return <div className="ch-native native-lesson-layout">
    <nav className="ch-flow" aria-label="Các bước thử thách">{(['brief','diagnose','experiment','verify'] as const).map((p,i) => <button key={p} className={phase === p ? 'is-on' : ''} onClick={() => { setPhase(p); if (p === 'diagnose') { setTool('code'); setView('before'); } if (p === 'experiment') { setTool('inputs'); setView('after'); } if (p === 'verify') setTool('questions'); }}>{i+1}. {['Đọc đề','Quan sát vấn đề','Thử cách sửa','Tự kiểm tra'][i]}</button>)}</nav>
    <div ref={workspace} className={`native-workspace workspace ${wide ? 'is-wide' : ''} ${noteHeight ? 'has-note-h' : ''}`} style={{ ...(wide ? { '--side-w': '58%' } : sideWidth ? { '--side-w': `${sideWidth}px` } : {}), ...(noteHeight ? { '--note-h': `${noteHeight}px` } : {}) } as CSSProperties}>
      <div className="native-canvas ws-stage">
        {phase === 'brief' ? <article className="ch-intake"><span className="ch-eyebrow">BÀI THỰC HÀNH · {l.level}</span><h2>{l.title}</h2><p>{l.summary}</p><section className="ch-incident"><h3>Bài toán cần giải</h3><p>{incident?.prompt ?? 'Chưa có đề kiểm chứng cho bài này.'}</p></section><button className="btn is-primary" onClick={() => { setPhase('diagnose'); setTool('code'); setView('before'); }}>Tái hiện bài toán →</button><p className="ch-input-note">Quan sát từng bước, thử một thay đổi rồi trả lời {questions.length} câu để kiểm tra cách hiểu.</p>{incidentCode && <details><summary>Xem code và dữ liệu trong đề</summary><pre>{incidentCode}</pre></details>}<details><summary>Chưa biết bắt đầu? Xem hướng dẫn</summary><ol><li>Chạy mô phỏng và đọc giải thích từng bước.</li><li>Ghi điều bạn quan sát được, lưu hiện trạng rồi thay một tham số.</li><li>So sánh kết quả, trả lời câu hỏi và viết điều bạn rút ra.</li></ol></details></article> : <>
          <div className="native-view-controls" aria-label="Chọn cấu hình hiển thị"><div className="seg"><button aria-pressed={view === 'before'} className={view === 'before' ? 'is-on' : ''} onClick={() => setView('before')}>Hiện trạng</button><button aria-pressed={view === 'after'} className={view === 'after' ? 'is-on' : ''} onClick={() => setView('after')}>Phương án</button><button aria-pressed={view === 'compare'} className={view === 'compare' ? 'is-on' : ''} onClick={() => setView('compare')}>So sánh</button></div></div>
          <div className={`native-stage stage-wrap ${view === 'compare' ? 'is-compare' : ''}`} style={{ '--dur': `${player.transitionMs}ms` } as CSSProperties}>
            {view === 'compare' ? <><div><small>Hiện trạng đã lưu</small><View frame={original[Math.min(player.index, original.length - 1)]} index={Math.min(player.index, original.length - 1)} inputs={before} /></div><div><small>Phương án đang thử</small><View frame={frame} index={player.index} inputs={inputs} /></div></> : <View frame={frame} index={player.index} inputs={view === 'before' ? before : inputs} />}
          </div>
          <NativeControls player={player} titles={playingFrames.map(f => f.title)} />
          {l.legend && <div className="legend">{l.legend.map(item => <span key={item.label} className={`legend-item tone-${item.tone}`}><i/>{item.label}</span>)}</div>}
        </>}
      </div>
      <div className="ws-split" role="separator" aria-orientation="vertical" aria-label="Kéo để đổi độ rộng cột công cụ" title="Kéo để đổi độ rộng · bấm đúp để đặt lại" onPointerDown={split('x')} onDoubleClick={() => resetSplit('x')} />
      <aside className="native-side ws-side">
        <section className="native-note note sk" ref={note} aria-live="polite">
          <div className="note-head"><span className="note-step">{phase === 'brief' ? 'Yêu cầu đầu ra' : `Bước ${player.index+1}/${player.count}`}</span><div className="note-progress" aria-hidden="true"><i style={{width: phase === 'brief' ? '0%' : `${(player.index+1)/player.count*100}%`}}/></div></div>
          <h3 className="note-title">{phase === 'brief' ? 'Hiểu nguyên nhân, kiểm chứng cách xử lý' : frame.title}</h3>
          <div className="native-note-body note-body">{phase === 'brief' ? <p>Bạn sẽ trả lời câu hỏi về điều đã quan sát và giải thích vì sao cách sửa có hiệu quả.</p> : frame.note}</div>
          {phase !== 'brief' && <div className="native-note-actions note-actions"><button className="btn" onClick={player.prev} disabled={player.index===0}>← Trước</button>{player.index===player.count-1 ? <button className="btn is-primary" onClick={() => {setPhase('verify');setTool('questions');}}>Kiểm chứng phương án →</button> : <button className="btn is-primary" onClick={player.next}>Bước tiếp →</button>}</div>}
        </section>
        {phase !== 'brief' && <><div className="ws-hsplit" role="separator" aria-orientation="horizontal" aria-label="Kéo để chia lời giải và công cụ" title="Kéo để chia lời giải / công cụ · bấm đúp để đặt lại" onPointerDown={split('y')} onDoubleClick={() => resetSplit('y')} />
        <div className="native-tool-card side-card sk">
        <nav className="native-tool-tabs side-tabs" aria-label="Công cụ thực hành">{(['case','inputs','code','questions'] as const).map((t) => <button key={t} aria-pressed={tool===t} className={tool===t?'is-on':''} onClick={() => setTool(t)}>{t === 'case' ? <IconInfo/> : t === 'inputs' ? <IconSliders/> : t === 'code' ? <IconCode/> : <IconCheck/>}<span>{({case:'Đề bài',inputs:'Thử nghiệm',code:'Code & log',questions:'Kiểm chứng'})[t]}</span></button>)}<button className={`side-expand ${wide ? 'is-on' : ''}`} aria-pressed={wide} aria-label={wide ? 'Thu gọn cột công cụ' : 'Mở rộng cột công cụ'} title={wide ? 'Thu gọn cột công cụ' : 'Mở rộng cột công cụ'} onClick={() => setWide(v => !v)}>{wide ? '⤡' : '⤢'}</button></nav>
        <div className={`native-tools side-body tool-${tool}`} role="tabpanel">
          {tool==='case' && <><h2>Bài toán đang giải</h2><p>{incident?.prompt}</p>{incidentCode && <pre className="native-code">{incidentCode}</pre>}<h3>Cần tìm bằng chứng gì?</h3><ol><li>Đầu vào nào dẫn tới trạng thái bất lợi?</li><li>Bước nào làm thay đổi kết quả? Đối chiếu code và log.</li><li>Cách xử lý có giữ tính đúng, thứ tự, bảo mật và độ bền cần thiết không?</li></ol><button className="btn" onClick={() => { setPhase('experiment'); setTool('inputs'); setView('after'); }}>Chọn cấu hình để thử →</button><a className="native-lesson-link" href={href.lesson(l)}>Đọc bài giảng gốc →</a></>}
          {tool==='inputs' && <><h2>Thử một thay đổi</h2><p>Lưu cấu hình hiện trạng trước khi thay đổi. Giữ các yếu tố khác cố định để so sánh được nguyên nhân.</p><button className="btn" onClick={() => { setBefore({ ...inputs }); setCompleted(false); setRunId(crypto.randomUUID()); }}>Lưu cấu hình này làm hiện trạng</button><fieldset className="ch-fields" disabled={busy}>{(l.inputs??[]).map((d) => <div className="ch-field" key={d.key}><label htmlFor={`native-${d.key}`}>{d.label}</label>{d.type==='select' ? <select id={`native-${d.key}`} value={String(inputs[d.key])} onChange={(e)=>setInput(d.key,e.target.value)}>{d.options.map((o)=><option key={o.value} value={o.value}>{o.label}</option>)}</select> : d.type==='toggle' ? <input id={`native-${d.key}`} type="checkbox" checked={Boolean(inputs[d.key])} onChange={(e)=>setInput(d.key,e.target.checked)} /> : <><input id={`native-${d.key}`} type="range" min={d.min} max={d.max} step={d.step??1} value={Number(inputs[d.key])} onChange={(e)=>setInput(d.key,Number(e.target.value))} /><output>{String(inputs[d.key])}</output></>}{d.hint&&<small>{d.hint}</small>}</div>)}</fieldset>{!l.inputs?.length&&<p>Bài này không có tham số; dùng tiến/lùi để kiểm chứng sự thay đổi qua từng bước và dòng code.</p>}<div className="ch-field"><label htmlFor="native-hypothesis">Giả thuyết và bằng chứng</label><textarea id="native-hypothesis" rows={4} value={hypothesis} onChange={(e)=>{setHypothesis(e.target.value);setRunId(crypto.randomUUID());setCompleted(false);}} maxLength={2000} placeholder="Tôi nghi ngờ… vì ở bước… state/log/code cho thấy… Tôi thử…" /></div><button className="btn is-primary" onClick={()=>{setView('compare');setPhase('verify');setTool('questions');}}>Đối chiếu và kiểm chứng →</button></>}
          {tool==='code' && <><CodePanel files={l.code} active={frame.code} /><details><summary>Log tới bước đang xem · {logs.length}</summary><pre className="native-code">{logs.map((e)=>`[${e.kind}] ${e.text}`).join('\n')||'Chưa có log ở bước này.'}</pre></details></>}
          {tool==='questions' && <><h2>Tự kiểm tra</h2><p>{correct.size}/{questions.length} câu đạt. Trả lời từng câu, sau đó ghi điều bạn rút ra.</p>{currentQuestion&&<PracticeCard key={currentQuestion.id} item={currentQuestion} prev={practice.get(currentQuestion.id)} compact onNext={(r)=>{setCorrect((old)=>{const n=new Set(old);if(r===2)n.add(currentQuestion.id);else n.delete(currentQuestion.id);return n;});setPos((n)=>(n+1)%questions.length);}} />}<div className="native-question-dots">{questions.map((q,i)=><button key={q.id} className={correct.has(q.id)?'is-good':''} onClick={()=>setPos(i)} aria-label={`Câu kiểm chứng ${i+1}`}>{correct.has(q.id)?'✓':i+1}</button>)}</div><div className="ch-field"><label htmlFor="native-reflection">Kết luận và đánh đổi</label><textarea id="native-reflection" value={reflection} maxLength={3000} rows={4} onChange={(e)=>{setReflection(e.target.value);setRunId(crypto.randomUUID());setCompleted(false);}} placeholder="Cấu hình trước/sau khác gì? Bằng chứng xác nhận nguyên nhân? Điều kiện nào khiến cách này không còn phù hợp?" /></div>{hypothesis.trim().length<15&&<p className="ch-input-note">Ghi giả thuyết và bằng chứng ở phần Thử nghiệm trước khi hoàn tất.</p>}<button className="btn is-primary" disabled={busy||!allCorrect||hypothesis.trim().length<15||reflection.trim().length<30} onClick={()=>void finish()}>{busy?'Đang lưu…':'Hoàn tất thử thách'}</button>{error&&<p className="ch-error" role="alert">{error}</p>}{completed&&<div className="ch-takeaway"><b>✓ Đã hoàn thành thử thách</b><p>{signedIn?'Đã lưu cấu hình, kết luận và lịch ôn sau 7 ngày vào tài khoản.':'Kết quả ở phiên học này. Đăng nhập để lưu và ôn lại.'}</p>{nextChallengeId(`lab-${l.id}`)&&<a className="btn" href={href.challenges(nextChallengeId(`lab-${l.id}`))}>Thử thách tiếp theo →</a>}</div>}</>}
        </div>
        </div></>}
      </aside>
    </div>
  </div>;
}

function readSplit(key: string) { try { return Number(localStorage.getItem(key)) || 0; } catch { return 0; } }
function writeSplit(key: string, value: number) { try { if (value) localStorage.setItem(key, String(value)); else localStorage.removeItem(key); } catch {} }

function NativeControls({ player: p, titles }: { player: Player; titles: string[] }) {
  return <div className="native-controls controls sk">
    <div className="timeline" role="group" aria-label="Các bước mô phỏng">{titles.map((title, i) => <button key={i} className={`tl-step ${i < p.index ? 'is-past' : ''} ${i === p.index ? 'is-now' : ''}`} aria-current={i === p.index ? 'step' : undefined} title={`Bước ${i+1}: ${title}`} aria-label={`Bước ${i+1}: ${title}`} onClick={() => p.setIndex(i)}/>)}</div>
    <span className="ctrl-step"># Bước <b>{p.index+1}</b>/{p.count}</span>
    <div className="ctrl-buttons"><button className="icon-btn" onClick={p.reset} aria-label="Về đầu mô phỏng" title="Về đầu (Home)"><IconReset/></button><button className="icon-btn" onClick={p.prev} disabled={p.index===0} aria-label="Bước trước" title="Lùi (←)"><IconPrev/></button><button className="icon-btn is-primary" onClick={p.toggle} aria-label={p.playing ? 'Tạm dừng' : 'Chạy mô phỏng'} title="Tự chạy / Dừng (Space)">{p.playing ? <IconPause/> : <IconPlay/>}</button><button className="icon-btn" onClick={p.next} disabled={p.index===p.count-1} aria-label="Bước tiếp" title="Tiến (→)"><IconNext/></button><button className="icon-btn" onClick={p.end} aria-label="Tới cuối mô phỏng" title="Tới cuối (End)"><IconEnd/></button></div>
    <label className="speed"><select aria-label="Tốc độ mô phỏng" value={p.speed} onChange={e => p.setSpeed(Number(e.target.value))}>{SPEEDS.map(s => <option key={s} value={s}>{s}×</option>)}</select></label>
  </div>;
}
