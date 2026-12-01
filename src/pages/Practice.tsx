import { ArcadeLauncher, PracticeArcade } from './PracticeArcade';
import type { MissionMode } from '../practice/missions';
import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../engine/auth';
import { PracticeCard } from '../engine/PracticeCard';
import { todayKey, useMeReady, usePractice, usePracticeSaveError, useServerToday } from '../engine/me';
import { LEVELS } from '../engine/types';
import { COURSES } from '../lessons/courses';
import { LESSONS } from '../lessons';
import { PHASES } from '../lessons/track';
import { ITEMS, itemById } from '../practice';
import { KIND_META, KIND_ORDER } from '../practice/grade';
import { parseRun, selectQuestions, sessionSummary, type QuizHistory, type QuizRun } from '../practice/session';
import { href } from '../router';
import './practice.css';

type Mode='mix'|'due'|'wrong'|'case'|'interview';
const MODES: {id:Mode;icon:string;title:string;desc:string}[]=[
  {id:'mix',icon:'↗',title:'Quiz tổng hợp',desc:'Đổi dạng câu, nối kiến thức'},
  {id:'case',icon:'⌁',title:'Sự cố thực tế',desc:'Log → nguyên nhân → kiểm chứng'},
  {id:'wrong',icon:'↺',title:'Luyện lại điểm yếu',desc:'Câu sai và đúng một phần'},
  {id:'due',icon:'◷',title:'Đến hạn ôn',desc:'Ôn theo lịch ghi nhớ'},
  {id:'interview',icon:'“',title:'Phỏng vấn',desc:'Lập luận với đáp án và rubric'},
];
const PHASE_BY_KEY=new Map(PHASES.map((p)=>[p.key,p]));
const LESSON_BY_ID=new Map(LESSONS.map((l)=>[l.id,l]));
const KNOWN=new Set(ITEMS.map((it)=>it.id));
const PAGE_SIZE=12;
const format=(value:number)=>value.toLocaleString('vi-VN');
const initialQuery=()=>new URLSearchParams(window.location.search);
const read=(key:string)=>{try{return localStorage.getItem(key);}catch{return null;}};
function readHistory(key:string):QuizHistory[]{
  try {const rows=JSON.parse(read(key)??'[]');return Array.isArray(rows)?rows.filter((r)=>r&&typeof r.finishedAt==='string'&&typeof r.label==='string'&&Number.isInteger(r.total)&&r.total>=0&&Number.isInteger(r.correct)&&r.correct>=0&&r.correct<=r.total&&Number.isInteger(r.partial)&&r.partial>=0&&r.correct+r.partial<=r.total).slice(0,20):[];}catch{return [];}
}

export function PracticePage({defaultMode='mix'}:{defaultMode?:Mode}){
  const auth=useAuth(),ready=useMeReady();
  if(auth.status==='loading'||auth.status==='user'&&!ready)return <div className="page muted">Đang tải phòng luyện…</div>;
  return <PracticeHub key={auth.status==='user'?`user-${auth.user.id}`:'guest'} account={auth.status==='user'?`user-${auth.user.id}`:'guest'} signedIn={auth.status==='user'} defaultMode={defaultMode}/>;
}

function PracticeHub({account,signedIn,defaultMode}:{account:string;signedIn:boolean;defaultMode:Mode}){
  const [arcade,setArcade]=useState<MissionMode|null>(()=>{const value=initialQuery().get('arena');return ['flow','patch','capacity','mix'].includes(value??'')?value as MissionMode:null;});
  const openArcade=(value:MissionMode|null)=>{const url=new URL(location.href);if(value)url.searchParams.set('arena',value);else url.searchParams.delete('arena');window.history.replaceState(window.history.state,'',url.pathname+url.search);setArcade(value);window.scrollTo({top:0});};
  const state=usePractice(), saveError=usePracticeSaveError(), today=todayKey(useServerToday());
  const [mode,setMode]=useState<Mode>(defaultMode);
  const [phase,setPhase]=useState(()=>initialQuery().get('phase')??'');
  const [lesson,setLesson]=useState(()=>initialQuery().get('lesson')??'');
  const [section,setSection]=useState('');
  const [level,setLevel]=useState('');
  const [kind,setKind]=useState(()=>initialQuery().get('kind')??'');
  const [origin,setOrigin]=useState('');
  const [query,setQuery]=useState('');
  const [status,setStatus]=useState('');
  const [length,setLength]=useState(10);
  const [page,setPage]=useState(0);
  const storageKey=`codetrace.quiz.${account}.v1`, historyKey=`codetrace.quiz-history.${account}.v1`;
  const [run,setRun]=useState<QuizRun|null>(()=>parseRun(read(storageKey),KNOWN));
  const [history,setHistory]=useState<QuizHistory[]>(()=>readHistory(historyKey));
  const [paused,setPaused]=useState(()=>Boolean(parseRun(read(storageKey),KNOWN)));
  const [storageError,setStorageError]=useState('');
  const [focused,setFocused]=useState<string|null>(null);
  const due=ITEMS.filter((it)=>{const s=state.get(it.id);return s&&s.dueDay<=today;}).length;
  const wrong=ITEMS.filter((it)=>{const s=state.get(it.id);return s&&s.result<2;}).length;
  const tried=ITEMS.filter((it)=>state.has(it.id)).length;
  const correct=ITEMS.filter((it)=>state.get(it.id)?.result===2).length;
  const filtered=useMemo(()=>{
    const q=query.trim().toLocaleLowerCase('vi');
    return ITEMS.filter((it)=>{
      const p=PHASE_BY_KEY.get(it.phase),l=it.lesson?LESSON_BY_ID.get(it.lesson):undefined,s=state.get(it.id);
      return (!phase||phase===it.phase)&&(!lesson||lesson===it.lesson)&&(!section||section===l?.section)&&(!level||level===p?.level)&&(!kind||kind===it.kind)&&(!origin||origin===(it.origin??'lesson'))&&(!q||`${it.prompt} ${it.context??''} ${it.tags?.join(' ')??''} ${l?.title??''}`.toLocaleLowerCase('vi').includes(q))&&(!status||status==='new'&&!s||status==='seen'&&Boolean(s)||status==='correct'&&s?.result===2)&&
        (mode!=='due'||Boolean(s&&s.dueDay<=today))&&(mode!=='wrong'||Boolean(s&&s.result<2))&&(mode!=='case'||it.origin==='case')&&(mode!=='interview'||it.kind==='open');
    });
  },[phase,lesson,section,level,kind,origin,query,status,mode,state,today]);
  useEffect(()=>setPage(0),[phase,lesson,section,level,kind,origin,query,status,mode]);
  useEffect(()=>{
    try{if(run)localStorage.setItem(storageKey,JSON.stringify(run));else localStorage.removeItem(storageKey);}
    catch{setStorageError('Không lưu được phiên vào trình duyệt. Giữ trang mở để tiếp tục làm.');}
  },[run,storageKey]);
  const start=(ids?:string[])=>{
    const selected=ids??selectQuestions(filtered,length);
    if(!selected.length)return;
    setRun({version:1,ids:selected.slice(0,40),results:[],startedAt:new Date().toISOString(),label:MODES.find((m)=>m.id===mode)!.title});setPaused(false);setFocused(null);window.scrollTo({top:0});
  };
  const finishQuestion=(result:0|1|2)=>setRun((current)=>{
    if(!current||current.startedAt!==run?.startedAt||current.results.length!==run.results.length||current.results.length>=current.ids.length)return current;
    return {...current,results:[...current.results,result]};
  });
  const current=run?itemById(run.ids[run.results.length]):undefined;
  useEffect(()=>{
    if(!run||run.results.length!==run.ids.length)return;
    const summary=sessionSummary(run),entry:QuizHistory={runStartedAt:run.startedAt,finishedAt:new Date().toISOString(),label:run.label,total:run.results.length,correct:summary.correct,partial:summary.partial};
    try{
      const previous=readHistory(historyKey);
      if(previous.some((h)=>h.runStartedAt===run.startedAt))return;
      const saved=[entry,...previous].slice(0,20);
      localStorage.setItem(historyKey,JSON.stringify(saved));
      setHistory(saved);
    }catch{setStorageError('Không lưu được lịch sử quiz; kết quả vẫn hiển thị trong phiên này.');}
  },[run,historyKey]);

  const notice=<>{saveError&&<p role="alert" className="quiz-notice is-error">{saveError}</p>}{storageError&&<p role="alert" className="quiz-notice is-error">{storageError}</p>}</>;
  if(arcade)return <PracticeArcade mode={arcade} account={account} onExit={()=>openArcade(null)}/>;
  if(run&&!paused){
    const summary=sessionSummary(run);
    if(!current)return <div className="page quiz-page"><section className="quiz-result">
      <span className="quiz-eyebrow">PHIÊN LUYỆN ĐÃ HOÀN THÀNH</span><h1>{summary.correct}/{run.ids.length} câu đúng hoàn toàn</h1><p>{summary.partial} câu đúng một phần · {run.results.filter((r)=>r===0).length} câu cần xem lại</p>
      <div className="quiz-scorebar" aria-label={`${summary.correct} câu đúng trên ${run.ids.length}`}><i style={{width:`${summary.correct/run.ids.length*100}%`}}/></div>
      <p className="muted">{signedIn?'Kết quả từng câu được ghi vào lịch ôn tài khoản.':'Kết quả và lịch ôn lưu trên trình duyệt này; đăng nhập dùng lịch riêng của tài khoản.'}</p>{notice}
      {summary.revisit.length>0&&<><h2>Điểm cần củng cố</h2><ul className="quiz-revisit">{summary.revisit.map((id)=><li key={id}><button onClick={()=>{setFocused(id);setPaused(true);}}>{itemById(id)?.prompt}</button></li>)}</ul></>}
      <div className="quiz-actions"><button className="btn" onClick={()=>{setRun(null);setPaused(false);}}>Về phòng luyện</button>{summary.revisit.length>0&&<button className="btn is-primary" onClick={()=>start(summary.revisit)}>Làm lại {summary.revisit.length} câu chưa vững</button>}<button className="btn" onClick={()=>start()}>Tạo quiz mới</button></div>
    </section></div>;
    return <div className="page quiz-page quiz-running"><header className="quiz-run-head"><button className="btn" onClick={()=>setPaused(true)}>← Tạm dừng</button><div><span className="quiz-eyebrow">{run.label}</span><p>Câu {run.results.length+1}/{run.ids.length} · {PHASE_BY_KEY.get(current.phase)?.level} · {PHASE_BY_KEY.get(current.phase)?.title}</p></div><strong>{summary.correct} đúng</strong></header><progress className="quiz-progress" value={run.results.length} max={run.ids.length} aria-label="Tiến độ phiên quiz"/>{notice}<div className="quiz-active-card"><PracticeCard key={`${run.startedAt}-${run.results.length}`} item={current} prev={state.get(current.id)} onNext={finishQuestion}/></div><p className="quiz-run-note">Tạm dừng để lưu vị trí. Mỗi câu có lời giải trước khi chuyển tiếp.</p></div>;
  }
  if(focused){
    const item=itemById(focused);
    if(item)return <div className="page quiz-page"><button className="btn" onClick={()=>setFocused(null)}>← Ngân hàng câu hỏi</button>{notice}<div className="quiz-active-card"><PracticeCard key={item.id} item={item} prev={state.get(item.id)}/></div></div>;
  }
  const pageCount=Math.ceil(filtered.length/PAGE_SIZE),safePage=Math.min(page,Math.max(0,pageCount-1));
  return <div className="page quiz-page">
    <header className="quiz-hero quiz-hero-compact"><div><span className="quiz-eyebrow">CODETRACE / PRACTICE LAB</span><h1>Luyện bằng cách giải.</h1><p>Vào một phiên ngắn. Thao tác trực tiếp, xem kết quả, tiến tới nhiệm vụ tiếp theo.</p></div><aside className="quiz-compact-stats"><span><b>{format(correct)}</b> câu đạt</span><span><b>{format(wrong)}</b> cần củng cố</span><span><b>{format(due)}</b> đến hạn</span><small>{signedIn?'Đồng bộ tài khoản':'Lưu trên máy này'} · {format(tried)}/{format(ITEMS.length)} câu đã thử</small></aside></header>
    {notice}
    {run&&<section className="quiz-resume"><div><b>{run.results.length===run.ids.length?'Xem kết quả phiên trước':'Phiên đang dở đã được lưu'}</b><p>{run.label} · {run.results.length}/{run.ids.length} câu</p></div><button className="btn is-primary" onClick={()=>{setPaused(false);setFocused(null);}}>Tiếp tục →</button><button className="btn" onClick={()=>setRun(null)}>Bỏ phiên</button></section>}
    <ArcadeLauncher onStart={openArcade}/>
    <details className="quiz-bank-details"><summary>Ngân hàng câu hỏi & bộ lọc nâng cao</summary>
    <section aria-label="Chế độ luyện tập" className="quiz-modes">{MODES.map((m)=><button key={m.id} aria-pressed={mode===m.id} className={mode===m.id?'is-on':''} onClick={()=>setMode(m.id)}><span className="quiz-mode-icon">{m.icon}</span><b>{m.title}{m.id==='due'?` · ${due}`:m.id==='wrong'?` · ${wrong}`:''}</b><small>{m.desc}</small></button>)}</section>
    <section className="quiz-builder" aria-labelledby="quiz-builder-title"><div><span className="quiz-eyebrow">TỰ THIẾT KẾ PHIÊN LUYỆN</span><h2 id="quiz-builder-title">Hôm nay bạn muốn giỏi hơn ở đâu?</h2></div>
      <div className="quiz-filters">
        <label>Chủ đề<select value={section} onChange={(e)=>{setSection(e.target.value);setLesson('');}}><option value="">Mọi chủ đề</option>{[...COURSES].sort((a,b)=>a.order-b.order).map((c)=><option key={c.id} value={c.id}>{c.title}</option>)}</select></label>
        <label>Cấp độ<select value={level} onChange={(e)=>{setLevel(e.target.value);setPhase('');}}><option value="">Mọi cấp độ</option>{LEVELS.map((l)=><option key={l.id}>{l.id}</option>)}</select></label>
        <label>Dạng câu<select value={kind} onChange={(e)=>setKind(e.target.value)}><option value="">Trộn nhiều dạng</option>{KIND_ORDER.map((k)=><option key={k} value={k}>{KIND_META[k].label}</option>)}</select></label>
        <label>Trạng thái<select value={status} onChange={(e)=>setStatus(e.target.value)}><option value="">Tất cả câu</option><option value="new">Chưa làm</option><option value="seen">Đã làm</option><option value="correct">Đúng lần gần nhất</option></select></label>
      </div>
      <details className="quiz-advanced"><summary>Chọn chặng, bài học và nguồn tình huống</summary><div className="quiz-filters">
        <label>Chặng<select value={phase} onChange={(e)=>setPhase(e.target.value)}><option value="">Mọi chặng</option>{PHASES.filter((p)=>!level||p.level===level).map((p)=><option key={p.key} value={p.key}>{p.n}. {p.title}</option>)}</select></label>
        <label>Bài tham khảo<select value={lesson} onChange={(e)=>setLesson(e.target.value)}><option value="">Mọi bài</option>{LESSONS.filter((l)=>!l.draft&&(!section||l.section===section)).map((l)=><option key={l.id} value={l.id}>{l.title}</option>)}</select></label>
        <label>Nguồn bài<select value={origin} onChange={(e)=>setOrigin(e.target.value)}><option value="">Mọi nguồn</option><option value="lesson">Câu nền tảng theo bài</option><option value="case">Ca sự cố biên soạn</option><option value="model">Bài toán có tham số</option></select></label>
      </div></details>
      <div className="quiz-start"><p><strong>{format(filtered.length)}</strong> câu phù hợp <small>Quiz ưu tiên nhiều dạng và nhiều họ tình huống.</small></p><label>Độ dài<select value={length} onChange={(e)=>setLength(Number(e.target.value))}>{[10,20,40].map((v)=><option key={v} value={v}>{v} câu</option>)}</select></label><button className="btn is-primary is-lg" disabled={!filtered.length} onClick={()=>start()}>Bắt đầu {Math.min(length,filtered.length)} câu →</button></div>
    </section>
    <section className="quiz-bank" aria-labelledby="quiz-bank-title"><header><div><span className="quiz-eyebrow">TỰ CHỌN HOẶC TRỘN THÀNH QUIZ</span><h2 id="quiz-bank-title">Ngân hàng câu hỏi</h2></div><label className="quiz-search"><span>Tìm tình huống</span><input type="search" value={query} placeholder="Ví dụ: retry, tồn kho, cache…" onChange={(e)=>setQuery(e.target.value)}/></label></header>
      {!filtered.length?<div className="quiz-empty"><h3>{mode==='due'?'Chưa có câu đến hạn.':mode==='wrong'?'Chưa có câu sai hoặc đúng một phần.':'Không có câu phù hợp bộ lọc.'}</h3><p>Luyện một quiz mới hoặc mở rộng lựa chọn chủ đề, cấp độ và dạng câu.</p><button className="btn" onClick={()=>{setMode('mix');setPhase('');setLesson('');setSection('');setLevel('');setKind('');setOrigin('');setQuery('');setStatus('');}}>Xem toàn bộ ngân hàng</button></div>
      :<><div className="quiz-question-list">{filtered.slice(safePage*PAGE_SIZE,(safePage+1)*PAGE_SIZE).map((it,i)=>{const p=PHASE_BY_KEY.get(it.phase),s=state.get(it.id);return <button key={it.id} className="quiz-question-row" onClick={()=>setFocused(it.id)}><span className="quiz-row-number">{String(safePage*PAGE_SIZE+i+1).padStart(2,'0')}</span><span className="quiz-row-copy"><span className="quiz-row-tags"><b>{KIND_META[it.kind].label}</b><span>{p?.level}</span><span>{it.origin==='model'?'Bài toán có tham số':it.origin==='case'?'Ca thực tế':'Theo bài học'}</span></span><strong>{it.prompt}</strong><small>{it.context??(it.lesson?LESSON_BY_ID.get(it.lesson)?.title:p?.title)}</small></span><span className={`quiz-row-status ${s?`r${s.result}`:''}`}>{!s?'Mới':s.result===2?'✓ Đúng':s.result===1?'◐ Một phần':'↺ Cần ôn'}</span><span aria-hidden>↗</span></button>;})}</div><nav className="quiz-pagination" aria-label="Phân trang câu hỏi"><button className="btn" disabled={safePage===0} onClick={()=>setPage(safePage-1)}>← Trước</button><span>Trang {safePage+1}/{pageCount} · {format(filtered.length)} câu</span><button className="btn" disabled={safePage+1>=pageCount} onClick={()=>setPage(safePage+1)}>Sau →</button></nav></>}
    </section>
    </details>
    <section className="quiz-bottom"><div><h2>Không chỉ nhớ đáp án.</h2><p>Mỗi ca có bằng chứng, giả định và cách kiểm chứng. Bài có tham số thay đổi tải và ngân sách để bạn luyện lại cách suy luận.</p><a href={href.challenges()}>Vận dụng bằng mô phỏng thử thách →</a></div><div><h2>Những phiên gần đây</h2>{history.length?<ol>{history.slice(0,5).map((h,i)=><li key={`${h.finishedAt}-${i}`}><span>{h.label} · {new Date(h.finishedAt).toLocaleDateString('vi-VN')}</span><b>{h.correct}/{h.total} đúng</b></li>)}</ol>:<p>Hoàn thành một phiên để xem lịch sử trên trình duyệt này.</p>}</div></section>
  </div>;
}
