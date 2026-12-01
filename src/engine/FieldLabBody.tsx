import { useMemo, useRef, useState, type ReactNode } from 'react';
import type { InvestigationItem, QueryItem, TestLabItem } from '../practice/types';
import { gradeInvestigation, gradeQuery, gradeTestLab, type Grade } from '../practice/grade';
import { recordPractice } from './me';
import './field-lab.css';

type LabItem=QueryItem|TestLabItem|InvestigationItem;
type Props<T extends LabItem>={item:T;renderResult:(grade:Grade,retry:()=>void)=>ReactNode};
function shuffled<T>(values:T[]):T[]{const result=[...values];for(let i=result.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[result[i],result[j]]=[result[j],result[i]];}return result;}
function useSubmission(item:LabItem,grade:Grade,answer:unknown){
  const [done,setDone]=useState(false),guard=useRef(false);
  return {done,submit:()=>{if(guard.current)return;guard.current=true;setDone(true);void recordPractice(item.id,{result:grade.result,score:grade.score,answer:JSON.stringify(answer)});},reset:()=>{guard.current=false;setDone(false);}};
}
export function FieldLabBody(props:Props<LabItem>){
  if(props.item.kind==='query')return <QueryBody {...props} item={props.item}/>;
  if(props.item.kind==='testlab')return <TestBody {...props} item={props.item}/>;
  return <InvestigationBody {...props} item={props.item}/>;
}
function QueryBody({item,renderResult}:Props<QueryItem>){
  const [rows,setRows]=useState<string[][]>([item.columns.map(()=> '')]),[empty,setEmpty]=useState(false);
  const grade=gradeQuery(item,empty?[]:rows),{done,submit,reset}=useSubmission(item,grade,empty?[]:rows);
  const ready=empty||rows.length>0&&rows.every((r)=>r.every((v)=>v.trim()!==''));
  return <div className="field-lab field-query">
    <p className="field-instruction">Dialect: {item.dialect}. Xét các hàng dữ liệu dưới đây; nhập NULL cho giá trị thiếu và <code>''</code> cho chuỗi rỗng. Giữ thứ tự ORDER BY; tự thêm/bớt hàng hoặc chọn kết quả rỗng.</p>
    <div className="field-source-tables">{item.tables.map((t)=><div className="field-table-scroll" key={t.name}><table><caption>{t.name}</caption><thead><tr>{t.columns.map((c)=><th key={c}>{c}</th>)}</tr></thead><tbody>{t.rows.map((r,i)=><tr key={i}>{r.map((v,j)=><td key={j}>{v===null?<em>NULL</em>:String(v)}</td>)}</tr>)}</tbody></table></div>)}</div>
    <pre className="pc-code">{item.sql}</pre>
    <fieldset disabled={done}><legend>Bảng kết quả của bạn</legend><label className="field-check"><input type="checkbox" checked={empty} onChange={(e)=>setEmpty(e.target.checked)}/>Không có hàng kết quả</label>
      {!empty&&<><div className="field-table-scroll"><table className="field-answer-table"><thead><tr>{item.columns.map((c)=><th key={c}>{c}</th>)}<th>Hàng</th></tr></thead><tbody>{rows.map((row,i)=><tr key={i}>{row.map((v,j)=><td key={j}><input aria-label={`Hàng ${i+1}, ${item.columns[j]}`} value={v} onChange={(e)=>setRows((old)=>old.map((r,ri)=>ri===i?r.map((x,ci)=>ci===j?e.target.value:x):r))}/></td>)}<td><button type="button" aria-label={`Xóa hàng ${i+1}`} onClick={()=>setRows((old)=>old.filter((_,ri)=>ri!==i))}>×</button></td></tr>)}</tbody></table></div><button className="btn" disabled={rows.length>=20} onClick={()=>setRows((old)=>[...old,item.columns.map(()=> '')])}>+ Thêm hàng</button></>}
    </fieldset>
    {!done?<button className="btn is-primary" disabled={!ready} onClick={submit}>Kiểm tra kết quả SQL</button>:<><div className="field-feedback"><h4>Kết quả và cách suy luận</h4>{item.expected.length?<div className="field-table-scroll"><table><thead><tr>{item.columns.map((c)=><th key={c}>{c}</th>)}</tr></thead><tbody>{item.expected.map((row,i)=><tr key={i}>{row.map((cell,j)=><td key={j}>{cell===null?'NULL':String(cell)}</td>)}</tr>)}</tbody></table></div>:<p>Không có hàng kết quả.</p>}<p>{item.explain}</p></div>{renderResult(grade,()=>{reset();setRows([item.columns.map(()=> '')]);setEmpty(false);})}</>}
  </div>;
}
function TestBody({item,renderResult}:Props<TestLabItem>){
  const [picked,setPicked]=useState<number[]>([]);
  const order=useMemo(()=>shuffled(item.tests.map((_,i)=>i)),[item]);
  const grade=gradeTestLab(item,picked),{done,submit,reset}=useSubmission(item,grade,picked);
  return <div className="field-lab field-tests"><p className="field-contract">{item.contract}</p><h4>Những lỗi bộ test cần phát hiện</h4><ul>{item.faults.map((f)=><li key={f.id}>{f.label}</li>)}</ul><p className={`field-budget ${grade.cost>item.budget?'is-over':''}`} role="status">Chi phí đã chọn: <b>{grade.cost}/{item.budget}</b> điểm · Chọn đủ khả năng phát hiện lỗi, không vượt ngân sách.</p>
    <div className="field-test-list">{order.map((i)=>{const t=item.tests[i];return <label className={`field-test ${picked.includes(i)?'is-picked':''}`} key={i}><input type="checkbox" checked={picked.includes(i)} disabled={done} onChange={()=>setPicked((old)=>old.includes(i)?old.filter((v)=>v!==i):[...old,i])}/><span><strong>{t.input}</strong><small>Kỳ vọng: {t.expected}</small><em>{t.cost} điểm</em></span></label>;})}</div>
    {!done?<button className="btn is-primary" disabled={picked.length===0||grade.cost>item.budget} onClick={submit}>Chấm bộ kiểm thử</button>:<><div className="field-feedback"><h4>Độ phủ lỗi: {grade.covered.length}/{item.faults.length}</h4><ul>{item.faults.map((f)=><li key={f.id}>{grade.covered.includes(f.id)?'✓':'✗'} {f.label}</li>)}</ul>{item.tests.map((t,i)=><p key={i}><b>{t.input}</b> — {t.why} {t.catches.length?`Phát hiện: ${t.catches.map((id)=>item.faults.find((f)=>f.id===id)?.label).join('; ')}`:'Không phân biệt ba lỗi mục tiêu.'}</p>)}<p>{item.explain}</p></div>{renderResult(grade,()=>{reset();setPicked([]);})}</>}
  </div>;
}
function InvestigationBody({item,renderResult}:Props<InvestigationItem>){
  const [opened,setOpened]=useState<string[]>([]),[choice,setChoice]=useState<number|null>(null);
  const toolOrder=useMemo(()=>shuffled(item.tools),[item]),hypothesisOrder=useMemo(()=>shuffled(item.hypotheses.map((_,i)=>i)),[item]);
  const grade=gradeInvestigation(item,opened,choice??-1),{done,submit,reset}=useSubmission(item,grade,{opened,choice});
  return <div className="field-lab field-investigation"><p className="field-contract">{item.symptoms}</p><p className="field-instruction">Các lệnh mở bằng chứng của ca diễn tập. Mỗi phép đo chỉ trả chi phí một lần; không hoàn lại điểm bằng cách đóng log. Có thể bắt đầu lại trước khi nộp nếu cần đổi kế hoạch.</p><p className="field-budget" role="status">Ngân sách điều tra: <b>{grade.cost}/{item.budget}</b> điểm</p>
    <div className="field-tool-list">{toolOrder.map((t)=>{const on=opened.includes(t.id);return <section className="field-tool" key={t.id}><button className="btn" disabled={done||on||grade.cost+t.cost>item.budget} onClick={()=>setOpened((old)=>[...old,t.id])}>{on?'✓ ':''}{t.label} · {t.cost} điểm</button>{on&&<pre className="pc-code">{t.output}</pre>}</section>;})}</div>
    <fieldset disabled={done}><legend>Kết luận từ bằng chứng đã mở</legend>{hypothesisOrder.map((i)=><label className="field-hypothesis" key={i}><input type="radio" name={item.id} checked={choice===i} onChange={()=>setChoice(i)}/><span>{item.hypotheses[i].text}</span></label>)}</fieldset>
    {!done?<div className="field-actions"><button className="btn" onClick={()=>{setOpened([]);setChoice(null);}}>Bắt đầu lại điều tra</button><button className="btn is-primary" disabled={choice===null||opened.length===0} onClick={submit}>Chốt kết luận</button></div>:<><div className="field-feedback"><h4>{grade.supported?'Đã có chuỗi bằng chứng đủ':'Còn thiếu chuỗi bằng chứng đủ'}</h4>{item.hypotheses.map((h,i)=><p key={i}>{h.correct?'✓':'✗'} <b>{h.text}</b> {h.why}</p>)}<p>{item.explain}</p><details><summary>Bằng chứng cần đối chiếu</summary>{item.evidenceSets.map((set,i)=><ul key={i}>{set.map((id)=>{const t=item.tools.find((x)=>x.id===id)!;return <li key={id}><b>{t.label}</b><pre>{t.output}</pre></li>;})}</ul>)}</details></div>{renderResult(grade,()=>{reset();setOpened([]);setChoice(null);})}</>}
  </div>;
}
