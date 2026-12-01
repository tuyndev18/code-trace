import { FlowCanvas, PatchCanvas, CapacityCanvas, missionGuide } from './MissionTheater';
import { useEffect, useRef, useState } from 'react';
import { recordPractice, usePractice, usePracticeSaveError } from '../engine/me';
import { MISSIONS, gradeMission, missionPlan, type Mission, type MissionMode } from '../practice/missions';
import { parseRun, type QuizRun } from '../practice/session';
import { lessonById } from '../lessons';
import { href } from '../router';
import './practice-arcade.css';
import './mission-theater.css';

const MODES=[{id:'flow',icon:'⇄',title:'Ráp luồng xử lý',desc:'Đặt các bước vào đúng thứ tự rồi chạy thử.'},{id:'patch',icon:'{ }',title:'Xưởng vá code',desc:'Chọn mảnh code để sửa lỗi và xem thay đổi.'},{id:'capacity',icon:'▥',title:'Điều phối tài nguyên',desc:'Thêm hoặc bớt đơn vị xử lý để hoàn thành công việc.'}] as const;
export function ArcadeLauncher({onStart}:{onStart:(mode:MissionMode)=>void}) {
  return <section className="arc-launch sk is-soft" aria-label="Thử thách tương tác"><header><div><h2>Thử bài tương tác</h2><p>Khi đã quen, thử sắp xếp các bước hoặc chọn cách sửa code. Mỗi bài có hướng dẫn.</p></div><button className="btn" onClick={()=>onStart('mix')}>Vào phiên 6 lượt →</button></header><details className="quiz-advanced"><summary>Chọn riêng một kiểu bài</summary><div className="arc-modes">{MODES.map(m=><button key={m.id} onClick={()=>onStart(m.id)}><span className="arc-icon">{m.icon}</span><strong>{m.title}</strong><p>{m.desc}</p><small>3 bài · Bắt đầu →</small></button>)}</div></details></section>;
}
const known=new Set(MISSIONS.map(m=>m.id));
export function PracticeArcade({mode,account,onExit}:{mode:MissionMode;account:string;onExit:()=>void}) {
  const state=usePractice(),saveError=usePracticeSaveError(),key=`codetrace.arcade.${account}.${mode}.v1`;
  const [run,setRun]=useState<QuizRun>(()=>{try{const saved=parseRun(localStorage.getItem(key),known);if(saved)return saved;}catch{}return {version:1,ids:missionPlan(mode,state),results:[],startedAt:new Date().toISOString(),label:mode==='mix'?'Phiên thử thách phối hợp':MODES.find(m=>m.id===mode)!.title};});
  const [storageError,setStorageError]=useState('');
  const [autoNext,setAutoNext]=useState(()=>{try{return localStorage.getItem(key+'.auto')!=='false';}catch{return true;}});
  useEffect(()=>{try{localStorage.setItem(key,JSON.stringify(run));}catch{setStorageError('Chưa lưu được vị trí. Bạn vẫn có thể tiếp tục trong trang đang mở.');}},[run,key]);
  const mission=MISSIONS.find(m=>m.id===run.ids[run.results.length]),correct=run.results.filter(x=>x===2).length;
  let combo=0;for(let i=run.results.length-1;i>=0&&run.results[i]===2;i--)combo++;
  const restart=(wrongOnly=false)=>setRun({version:1,ids:wrongOnly?run.ids.filter((_,i)=>run.results[i]<2):missionPlan(mode,state),results:[],startedAt:new Date().toISOString(),label:run.label});
  if(!mission)return <div className="page arc-page"><section className="arc-finish sk"><span className="arc-trophy">✧</span><span className="quiz-eyebrow">ĐÃ KHÉP LẠI MỘT PHIÊN</span><h1>{correct===run.ids.length?'Bạn đã giải trọn phiên này!':'Đã tìm ra điểm cần luyện tiếp.'}</h1><p>{correct}/{run.ids.length} nhiệm vụ đạt hoàn toàn · {run.results.filter(x=>x===1).length} đúng một phần</p><div className="arc-recap">{run.ids.map((id,i)=><div key={id}><span className={`arc-result-${run.results[i]}`}>{run.results[i]===2?'✓':run.results[i]===1?'◐':'↺'}</span><strong>{MISSIONS.find(m=>m.id===id)?.title}</strong><small>{run.results[i]===2?'Đã giải':'Cần củng cố'}</small></div>)}</div>{(saveError||storageError)&&<p role="alert">{saveError||storageError}</p>}<div className="quiz-actions">{correct<run.ids.length&&<button className="btn is-primary" onClick={()=>restart(true)}>Chinh phục lại phần chưa đạt →</button>}<button className="btn" onClick={()=>restart()}>Lượt mới</button><button className="btn" onClick={onExit}>Về luyện tập</button></div></section></div>;
  return <div className="arc-page arc-active">
    <header className="arc-session-head">
      <button className="arc-back" onClick={onExit} aria-label="Tạm dừng và về luyện tập">← <span>Luyện tập</span></button>
      <div className="arc-session-title"><span>{run.label}</span><h1>{mission.title}</h1></div>
      <div className="arc-session-progress"><span>Lượt <b>{run.results.length + 1}</b> / {run.ids.length}</span><div className="arc-checkpoints" aria-label="Tiến trình thử thách">{run.ids.map((id,i)=><span key={id} className={i<run.results.length?`arc-result-${run.results[i]}`:i===run.results.length?'is-current':''} aria-label={`Lượt ${i+1}${i===run.results.length?', đang làm':''}`} aria-current={i===run.results.length?'step':undefined}>{i<run.results.length?(run.results[i]===2?'✓':'↺'):i+1}</span>)}</div></div>
    </header>
    {storageError && <p className="arc-storage-error" role="alert">{storageError}</p>}
    <MissionRound key={`${run.startedAt}:${run.results.length}`} mission={mission} session={{correct,completed:run.results.length,combo}} autoNext={autoNext} onAutoNextChange={value=>{setAutoNext(value);try{localStorage.setItem(key+'.auto',String(value));}catch{}}} onNext={r=>setRun(old=>old.results.length===run.results.length?{...old,results:[...old.results,r]}:old)}/>
  </div>;
}

function MissionRound({mission:m,session,onNext,autoNext,onAutoNextChange}:{mission:Mission;session:{correct:number;completed:number;combo:number};autoNext:boolean;onAutoNextChange:(value:boolean)=>void;onNext:(result:0|1|2)=>void}) {
  const [answer,setAnswer]=useState<number[]>(()=>{
    if(m.mode==='capacity')return [1];
    if(m.item.kind==='cloze')return m.item.blanks.map(()=>-1);
    if(m.item.kind!=='order')return [];
    const values=m.item.steps.map((_,i)=>i);
    for(let i=values.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[values[i],values[j]]=[values[j],values[i]];}
    if(values.every((v,i)=>v===i))values.push(values.shift()!);
    return values;
  });
  const [result,setResult]=useState<ReturnType<typeof gradeMission>|null>(null),[saving,setSaving]=useState(false);
  const [play,setPlay]=useState(-1),[observed,setObserved]=useState(0),[swap,setSwap]=useState<number|null>(null);
  const [held,setHeld]=useState(false),[countdown,setCountdown]=useState(6),[retrying,setRetrying]=useState(false);
  const submitted=useRef(false),next=useRef(onNext);next.current=onNext;
  const saveError=usePracticeSaveError(),guide=missionGuide(m);
  const persist=async(r:ReturnType<typeof gradeMission>)=>{setSaving(true);try{await recordPractice(m.id,{result:r.result,score:r.score,answer:JSON.stringify(answer)});}finally{setSaving(false);}};
  const check=()=>{if(submitted.current)return;submitted.current=true;const r=gradeMission(m,answer);setPlay(-1);setObserved(answer.length);setSwap(null);setResult(r);void persist(r);};
  useEffect(()=>{if(!retrying&&m.mode==='patch'&&answer.length&&answer.every(x=>x>=0)&&!submitted.current)check();},[answer]);
  useEffect(()=>{if(!autoNext||result?.result!==2||saving||saveError||held)return;const timer=setTimeout(()=>countdown<=1?next.current(2):setCountdown(n=>n-1),1000);return()=>clearTimeout(timer);},[result,saving,saveError,held,countdown,autoNext]);
  useEffect(()=>{
    const key=(e:KeyboardEvent)=>{
      if(e.key!=='Enter'||e.defaultPrevented||e.ctrlKey||e.metaKey||e.target instanceof HTMLTextAreaElement||e.target instanceof HTMLButtonElement||e.target instanceof HTMLSelectElement||(e.target instanceof HTMLInputElement&&e.target.type!=='range'))return;
      if(result){if(!saving&&!saveError){e.preventDefault();next.current(result.result);}}
      else if(m.mode!=='patch'||answer.every(x=>x>=0)){e.preventDefault();check();}
    };
    window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key);
  },[result,saving,saveError,answer]);
  useEffect(()=>{
    if(play<0)return;
    const timer=setTimeout(()=>{
      setObserved(play+1);
      if(answer[play]!==play||play+1>=answer.length)setPlay(-1);else setPlay(play+1);
    },1000);
    return()=>clearTimeout(timer);
  },[play,answer]);
  const changeAnswer=(value:number[])=>{setAnswer(value);setPlay(-1);setObserved(0);};
  const ready=m.item.kind==='cloze'?answer.every(x=>x>=0):true;
  const lesson=m.item.lesson?lessonById(m.item.lesson):undefined;
  const reset=()=>{submitted.current=false;setRetrying(true);setResult(null);setHeld(false);setCountdown(6);setObserved(0);};
  const explanation=m.item.kind==='order'?m.item.explain:m.item.kind==='cloze'?m.item.blanks.map(b=>`${b.label}: ${b.options[b.answer]}. ${b.why}`).join('\n\n'):m.item.kind==='numeric'?m.item.fields[0].explain:'';
  return <div className="arc-workbench">
    <section className="arc-studio" aria-label="Vùng thực hành">
      <div className="arc-canvas-heading"><h2>{m.mode==='flow'?'Sắp xếp các bước':m.mode==='patch'?'Chọn cách sửa':'Chọn số đơn vị xử lý'}</h2><span>{m.mode==='flow'?'Chạm hai bước để đổi chỗ, hoặc kéo thả. Sau đó chạy thử.':m.mode==='patch'?'Chọn một phương án cho từng ô trống. Kết quả hiện ngay.':'Mỗi worker xử lý một phần công việc. Bấm số lượng để thử.'}</span></div>
      <section className={`arc-board arc-board-${m.mode}`}>
        {m.mode==='flow'&&<FlowCanvas mission={m} answer={answer} onChange={changeAnswer} disabled={Boolean(result)} play={play} through={play>=0?play+1:observed} selected={swap} onSelect={setSwap}/>}
        {m.mode==='patch'&&<PatchCanvas mission={m} answer={answer} onChange={changeAnswer} disabled={Boolean(result)}/>}
        {m.mode==='capacity'&&<CapacityCanvas mission={m} workers={answer[0]} onChange={n=>changeAnswer([n])} disabled={Boolean(result)}/>}
      </section>
      <footer className="arc-dock">
        <div className="arc-dock-hint">{result?<><span className={result.result===2?'is-good':'is-bad'}>{result.result===2?'✓ Đã đạt mục tiêu':'↺ Còn điểm cần sửa'}</span><small>Đọc lời giải trước khi sang bài tiếp theo</small></>:<><span>{swap!==null?`Đã chọn bước ${swap+1} · chạm bước khác để đổi chỗ`:m.mode==='flow'?'Sắp xong, chạy thử rồi kiểm tra':m.mode==='patch'?'Chọn đủ hai phần sẽ tự kiểm tra':'Thử số lượng đủ dùng và còn trong ngân sách'}</span><small>{m.mode==='patch'?'Có thể xem kết quả sau mỗi lựa chọn':'Enter để kiểm tra lời giải'}</small></>}</div>
        <div className="arc-dock-actions">{m.mode==='flow'&&<button className="btn arc-secondary" onClick={()=>{if(play>=0){setObserved(play+1);setPlay(-1);}else{setObserved(0);setPlay(0);}}}>{play>=0?'Ⅱ Dừng':'▷ Chạy thử luồng'}</button>}
          {!result?<button className="btn is-primary arc-primary" disabled={!ready} onClick={check}>Chốt lời giải →</button>:<button className="btn is-primary arc-primary" disabled={saving||Boolean(saveError)} onClick={()=>onNext(result.result)}>{saving?'Đang lưu…':'Nhiệm vụ tiếp →'}</button>}
        </div>
      </footer>
    </section>
    <aside className="arc-guide" aria-label="Tình huống và hướng dẫn">
      <div className="arc-guide-content">
        <section className="arc-situation"><span className="arc-section-label">BỐI CẢNH</span><p>{guide.situation}</p></section>
        <section className="arc-goal"><span className="arc-section-label">BẠN CẦN LÀM GÌ?</span><p>{guide.goal}</p></section>
        {!result?<section className="arc-how"><span className="arc-section-label">CÁCH LÀM</span><p>{guide.action}</p></section>:<section className={`arc-feedback arc-result-${result.result}`} aria-live="polite"><strong className="arc-verdict">{result.result===2?'✦ Chính xác!':result.result===1?'◐ Đã đúng một phần':'↺ Cần sửa phương án'}</strong><p>{explanation}</p>{saveError&&<p role="alert">{saveError} <button className="btn arc-secondary" disabled={saving} onClick={()=>void persist(result)}>Thử lưu lại</button></p>}{autoNext&&result.result===2&&!held&&!saveError&&<div className="arc-auto-next"><span>Tự sang nhiệm vụ sau {countdown}s</span><button onClick={()=>setHeld(true)}>Ở lại đọc lời giải</button></div>}{result.result<2&&<button className="btn arc-secondary" onClick={reset}>Sửa phương án này</button>}</section>}
        <details className="arc-assumptions"><summary>Dữ kiện và giả định chi tiết</summary><p>{guide.symptom}</p><p>{m.brief}</p><p>{m.mode==='capacity'?'Bài giả định công việc được chia đều. Các con số giúp so sánh lựa chọn trong bài, không dự đoán tốc độ hệ thống thật.':m.mode==='patch'?'Hình minh họa kết quả của lựa chọn, không chạy trực tiếp code hoặc SQL.':'Sơ đồ mô tả thứ tự xử lý trong tình huống này.'}</p></details>
      </div>
      <div className="arc-guide-foot"><details className="arc-assumptions"><summary>Tiến độ và cài đặt phiên</summary><p>{session.correct}/{session.completed} bài đã làm đạt hoàn toàn.{session.combo>1?` ${session.combo} lượt đúng liên tiếp.`:''}</p><label className="arc-auto-setting"><input type="checkbox" checked={autoNext} onChange={e=>onAutoNextChange(e.target.checked)}/> Tự chuyển khi trả lời đúng</label></details>{lesson&&<a href={href.lesson(lesson)} target="_blank" rel="noopener">Xem lại bài học ↗</a>}</div>
    </aside>
  </div>;
}
