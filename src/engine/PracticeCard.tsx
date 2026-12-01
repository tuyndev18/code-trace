import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import type { BooleanItem, MatchItem, ClozeItem, NumericItem, IncidentItem, ChoiceItem, EstimateItem, MultiItem, OpenItem, OrderItem, PracticeItem, ReviewItem } from '../practice';
import { KIND_META, fmtNumber, gradeAnswers, gradeEstimate, gradeOrder, gradeSet, numericCorrect, parseDecimal, parseNumber } from '../practice/grade';
import { lessonById } from '../lessons';
import { href } from '../router';
import { nextInterval, recordPractice, type PState } from './me';
import { FieldLabBody } from './FieldLabBody';

const KIND = KIND_META;
const RESULT = [
  { icon: '✗', label: 'Chưa đúng', cls: 'r0' },
  { icon: '◐', label: 'Đúng một phần', cls: 'r1' },
  { icon: '✓', label: 'Đúng', cls: 'r2' },
] as const;

/** Xáo thứ tự lựa chọn mỗi lần làm, để nhớ nội dung chứ không nhớ vị trí đáp án. */
function shuffled(n: number) {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Một mục luyện tập có đáp án thật.
 *  - Trắc nghiệm: chọn → chấm ngay, mọi lựa chọn đều hiện lời giải thích vì sao đúng/sai.
 *  - Câu phỏng vấn: tự viết → so với đáp án mẫu → tick các ý chính đã nêu → điểm = số ý / tổng ý.
 * Kết quả được lưu (nếu đăng nhập) để lên lịch gặp lại: sai → ngày mai, đúng → giãn dần.
 * onNext: có thì hiện nút "Tiếp" (dùng trong lượt luyện tập).
 */
export function PracticeCard({ item, prev: prevLive, onNext, compact }: { item: PracticeItem; prev?: PState; onNext?: (result: 0 | 1 | 2) => void; compact?: boolean }) {
  // Chốt trạng thái lúc mở thẻ: sau khi lưu kết quả, store đổi nhưng "lần trước" và "gặp lại sau N ngày" phải tính theo trạng thái cũ
  const [prev] = useState(prevLive);
  const lesson = item.lesson ? lessonById(item.lesson) : undefined;
  const k = KIND[item.kind];
  return (
    <article className={`pc ${compact ? 'is-compact' : ''}`}>
      <header className="pc-head">
        <span className={`pc-kind k-${item.kind}`} title={k.hint}>
          {k.icon} {k.label}
        </span>
        {prev ? (
          <span className={`pc-last ${RESULT[prev.result].cls}`} title={`Đã làm ${prev.attempts} lần, đúng ${prev.correct} lần`}>
            {RESULT[prev.result].icon} lần trước
          </span>
        ) : (
          <span className="pc-new">Mới</span>
        )}
      </header>
      {item.context && <p className="pc-context">{item.context}</p>}
      <h3 className="pc-q">{item.prompt}</h3>
      {item.kind === 'query' || item.kind === 'testlab' || item.kind === 'investigation' ? (
        <FieldLabBody item={item} renderResult={(grade,retry)=><Footer result={grade.result} prev={prev} lesson={lesson} onNext={onNext} onRetry={onNext?undefined:retry}/>}/>
      ) : item.kind === 'boolean' || item.kind === 'match' || item.kind === 'cloze' || item.kind === 'numeric' || item.kind === 'incident' ? (
        <StructuredBody item={item} prev={prev} lesson={lesson} onNext={onNext} />
      ) : item.kind === 'open' ? (
        <OpenBody item={item} prev={prev} lesson={lesson} onNext={onNext} />
      ) : item.kind === 'multi' ? (
        <MultiBody item={item} prev={prev} lesson={lesson} onNext={onNext} />
      ) : item.kind === 'order' ? (
        <OrderBody item={item} prev={prev} lesson={lesson} onNext={onNext} />
      ) : item.kind === 'estimate' ? (
        <EstimateBody item={item} prev={prev} lesson={lesson} onNext={onNext} />
      ) : item.kind === 'review' ? (
        <ReviewBody item={item} prev={prev} lesson={lesson} onNext={onNext} />
      ) : (
        <ChoiceBody item={item} prev={prev} lesson={lesson} onNext={onNext} />
      )}
    </article>
  );
}

type Lsn = ReturnType<typeof lessonById>;

function Footer({ result, prev, lesson, onNext, onRetry }: { result: 0 | 1 | 2; prev?: PState; lesson: Lsn; onNext?: (r: 0 | 1 | 2) => void; onRetry?: () => void }) {
  const days = nextInterval(prev ? prev.interval : 0, result);
  useEffect(() => {
    if (!onNext) return;
    const on = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLButtonElement || e.defaultPrevented) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        onNext(result);
      }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [onNext, result]);
  return (
    <footer className="pc-foot">
      <span className={`pc-verdict ${RESULT[result].cls}`}>
        {RESULT[result].icon} {RESULT[result].label}
      </span>
      <small className="muted" title="Lịch ôn lại tự động theo kết quả">
        ↻ {days} ngày
      </small>
      {lesson && (
        <a className="pc-lesson" href={href.lesson(lesson)} target={onNext ? '_blank' : undefined} rel="noopener" title={lesson.title}>
          📖 {lesson.short}
        </a>
      )}
      <span className="pc-foot-act">
        {onRetry && (
          <button className="btn" onClick={onRetry}>
            ↺ Làm lại
          </button>
        )}
        {onNext && (
          <button className="btn is-primary" onClick={() => onNext(result)} autoFocus>
            Tiếp <kbd>Enter</kbd>
          </button>
        )}
      </span>
    </footer>
  );
}

function ChoiceBody({ item, prev, lesson, onNext }: { item: ChoiceItem; prev?: PState; lesson: Lsn; onNext?: (r: 0 | 1 | 2) => void }) {
  const [round, setRound] = useState(0);
  const order = useMemo(() => shuffled(item.options.length), [item.id, round]); // eslint-disable-line react-hooks/exhaustive-deps
  const [picked, setPicked] = useState<number | null>(null);
  const correctIdx = item.options.findIndex((o) => o.correct);

  const pick = (i: number) => {
    if (picked !== null) return;
    setPicked(i);
    void recordPractice(item.id, { result: i === correctIdx ? 2 : 0, choice: i });
  };

  // Phím 1–4 chọn đáp án
  useEffect(() => {
    if (picked !== null) return;
    const on = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) return;
      const n = Number(e.key);
      if (n >= 1 && n <= order.length) pick(order[n - 1]);
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  });

  return (
    <>
      {item.code && <pre className="pc-code">{item.code}</pre>}
      <ol className="pc-opts">
        {order.map((i, pos) => {
          const o = item.options[i];
          const state = picked === null ? '' : i === correctIdx ? 'is-right' : i === picked ? 'is-wrong' : 'is-other';
          return (
            <li key={i} className={state}>
              <button onClick={() => pick(i)} disabled={picked !== null}>
                <kbd>{picked === null ? pos + 1 : i === correctIdx ? '✓' : i === picked ? '✗' : pos + 1}</kbd>
                <span>{o.text}</span>
              </button>
              {picked !== null && <p className="pc-why">{o.why}</p>}
            </li>
          );
        })}
      </ol>
      {picked !== null && (
        <Footer
          result={picked === correctIdx ? 2 : 0}
          prev={prev}
          lesson={lesson}
          onNext={onNext}
          onRetry={
            onNext
              ? undefined
              : () => {
                  setPicked(null);
                  setRound((r) => r + 1);
                }
          }
        />
      )}
    </>
  );
}

function OpenBody({ item, prev, lesson, onNext }: { item: OpenItem; prev?: PState; lesson: Lsn; onNext?: (r: 0 | 1 | 2) => void }) {
  const [draft, setDraft] = useState('');
  const [stage, setStage] = useState<'write' | 'grade' | 'done'>('write');
  const [ticks, setTicks] = useState<boolean[]>(() => item.points.map(() => false));
  const n = ticks.filter(Boolean).length;
  const total = item.points.length;
  const result: 0 | 1 | 2 = n === total ? 2 : n / total >= 0.5 ? 1 : 0;

  const submit = () => {
    void recordPractice(item.id, { result, score: Math.round((n / total) * 100) / 100, answer: draft.trim() || undefined });
    if (onNext) onNext(result);
    else setStage('done');
  };

  if (stage === 'write') {
    return (
      <div className="pc-write">
        <textarea
          value={draft}
          maxLength={5000}
          autoFocus={!!onNext}
          placeholder="Trả lời như đang phỏng vấn: cơ chế, ví dụ, đánh đổi…"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) setStage('grade');
          }}
        />
        <div className="pc-write-act">
          {prev?.answer && (
            <details className="pc-prev">
              <summary>📝 Lần trước</summary>
              <p>{prev.answer}</p>
            </details>
          )}
          <button className="btn is-primary" onClick={() => setStage('grade')}>
            Xem đáp án <kbd>Ctrl+Enter</kbd>
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="pc-compare">
        <div className="pc-mine">
          <small>✍️ Bạn</small>
          <p>{draft.trim() || <span className="muted">(không viết)</span>}</p>
        </div>
        <div className="pc-model">
          <small>✅ Đáp án mẫu</small>
          <p>{item.answer}</p>
        </div>
      </div>
      <div className="pc-points" style={{ '--pct': `${(n / total) * 100}%` } as CSSProperties}>
        <div className="pc-points-head">
          <b>Bạn đã nêu được ý nào?</b>
          <span className={`pc-score ${RESULT[result].cls}`}>
            {n}/{total}
          </span>
        </div>
        <ul>
          {item.points.map((p, i) => (
            <li key={i}>
              <label className={ticks[i] ? 'is-on' : ''}>
                <input type="checkbox" checked={ticks[i]} disabled={stage === 'done'} onChange={() => setTicks((t) => t.map((v, j) => (j === i ? !v : v)))} />
                <span>{p}</span>
              </label>
            </li>
          ))}
        </ul>
      </div>
      {stage === 'grade' ? (
        <footer className="pc-foot">
          <span className={`pc-verdict ${RESULT[result].cls}`}>
            {RESULT[result].icon} {RESULT[result].label}
          </span>
          <small className="muted">↻ {nextInterval(prev ? prev.interval : 0, result)} ngày</small>
          {lesson && (
            <a className="pc-lesson" href={href.lesson(lesson)} target={onNext ? '_blank' : undefined} rel="noopener" title={lesson.title}>
              📖 {lesson.short}
            </a>
          )}
          <span className="pc-foot-act">
            <button className="btn is-primary" onClick={submit}>
              Chấm {n}/{total} ý {onNext ? '→' : ''}
            </button>
          </span>
        </footer>
      ) : (
        <Footer
          result={result}
          prev={prev}
          lesson={lesson}
          onRetry={() => {
            setDraft('');
            setTicks(item.points.map(() => false));
            setStage('write');
          }}
        />
      )}
    </>
  );
}

/* ============================ Các dạng câu phân hoá ============================ */

type BodyProps<T> = { item: T; prev?: PState; lesson: Lsn; onNext?: (r: 0 | 1 | 2) => void };

/** Phím Enter để nộp bài (khi chưa nộp, không gõ trong ô nhập). */
function useEnterSubmit(enabled: boolean, submit: () => void) {
  useEffect(() => {
    if (!enabled) return;
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement || e.target instanceof HTMLButtonElement || e.target instanceof HTMLSelectElement) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        submit();
      }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  });
}

function SubmitBar({ label, disabled, onSubmit, note }: { label: string; disabled?: boolean; onSubmit: () => void; note?: string }) {
  return (
    <div className="pc-submit">
      {note && <small className="muted">{note}</small>}
      <button className="btn is-primary" disabled={disabled} onClick={onSubmit}>
        {label} <kbd>Enter</kbd>
      </button>
    </div>
  );
}

/** Điểm phần trăm hiển thị cạnh kết quả. */
const Pct = ({ score }: { score: number }) => <span className="pc-pct">{Math.round(score * 100)}%</span>;

type StructuredItem = BooleanItem | MatchItem | ClozeItem | NumericItem | IncidentItem;
function StructuredBody({ item, prev, lesson, onNext }: BodyProps<StructuredItem>) {
  const count = item.kind === 'boolean' ? item.statements.length : item.kind === 'match' ? item.pairs.length : item.kind === 'cloze' ? item.blanks.length : item.kind === 'numeric' ? item.fields.length : item.stages.length;
  const [values,setValues] = useState<string[]>(() => Array(count).fill(''));
  const [done,setDone] = useState(false);
  const optionOrders = useMemo(() => Array.from({length:count},(_,i) => shuffled(item.kind==='match' ? item.targets.length : item.kind==='cloze' ? item.blanks[i].options.length : item.kind==='incident' ? item.stages[i].options.length : 2)),[item]);
  const rows = useMemo(()=>item.kind==='boolean'?shuffled(count):Array.from({length:count},(_,i)=>i),[item]);
  const set = (i:number,v:string) => setValues((old)=>old.map((x,j)=>i===j?v:x));
  const checks = values.map((v,i) => {
    if(v==='') return false;
    if(item.kind==='numeric') { const field=item.fields[i]; return numericCorrect(parseDecimal(v),field.answer,field.relative,field.absolute); }
    if(item.kind==='boolean') return (v==='true')===item.statements[i].correct;
    if(item.kind==='match') return Number(v)===item.pairs[i].target;
    if(item.kind==='cloze') return Number(v)===item.blanks[i].answer;
    return Boolean(item.stages[i].options[Number(v)]?.correct);
  });
  const grade=gradeAnswers(checks), full=values.every((v)=>v.trim()!=='' && (item.kind!=='numeric' || Number.isFinite(parseDecimal(v))));
  const explanation = (i:number) => {
    if(item.kind==='boolean') return `${item.statements[i].correct?'Đúng':'Sai'}. ${item.statements[i].why}`;
    if(item.kind==='match') return `${item.targets[item.pairs[i].target]}. ${item.pairs[i].why}`;
    if(item.kind==='cloze') return `${item.blanks[i].options[item.blanks[i].answer]}. ${item.blanks[i].why}`;
    if(item.kind==='numeric') return `${item.fields[i].answer.toLocaleString('vi-VN',{maximumFractionDigits:6})} ${item.fields[i].unit}. ${item.fields[i].explain}`;
    return item.stages[i].options.map((o)=>`${o.correct?'✓':'✗'} ${o.text} ${o.why}`).join('\n');
  };
  const submit=()=>{
    if(done||!full)return;
    setDone(true);
    void recordPractice(item.id,{result:grade.result,score:grade.score,answer:JSON.stringify(values)});
  };
  return <div className="pc-structured">
    {item.kind==='incident'&&<pre className="pc-code">{item.evidence}</pre>}
    {item.kind==='cloze'&&<p className="muted small">Mã minh họa: chọn logic phù hợp cho từng chỗ trống theo giả định của đề.</p>}
    {item.kind==='cloze'&&<pre className="pc-code">{item.template.replace(/\{\{(\w+)\}\}/g,(match,key)=>{const i=item.blanks.findIndex((b)=>b.key===key);return i>=0&&values[i]!==''?item.blanks[i].options[Number(values[i])]:match;})}</pre>}
    {item.kind==='numeric'&&<p className="muted small">Nhập đủ các đại lượng. Chấp nhận số âm và 0 khi có ý nghĩa trong mô hình; dùng dấu chấm cho phần thập phân hoặc dạng 1e3.</p>}
    {rows.map((i)=>{
      const label=item.kind==='boolean'?item.statements[i].text:item.kind==='match'?item.pairs[i].text:item.kind==='cloze'?item.blanks[i].label:item.kind==='numeric'?item.fields[i].label:`${i+1}. ${item.stages[i].title}: ${item.stages[i].prompt}`;
      return <fieldset key={i} disabled={done} className={done?checks[i]?'is-right':'is-wrong':''}>
        <legend>{label}</legend>
        {item.kind==='boolean'?<div className="pc-truth">{['true','false'].map((v)=><label key={v}><input type="radio" name={`${item.id}-${i}`} value={v} checked={values[i]===v} onChange={()=>set(i,v)}/>{v==='true'?'Đúng':'Sai'}</label>)}</div>
        :item.kind==='numeric'?<label className="pc-numeric-input"><input aria-label={label} inputMode="decimal" value={values[i]} onChange={(e)=>set(i,e.target.value)}/><span>{item.fields[i].unit}</span><small>Sai số tối đa: {((item.fields[i].relative??.01)*100).toLocaleString('vi-VN')}% hoặc ±{item.fields[i].absolute??.01} {item.fields[i].unit}.</small></label>
        :item.kind==='incident'?<div className="pc-stage-options">{optionOrders[i].map((j)=><label key={j}><input type="radio" name={`${item.id}-${i}`} checked={values[i]===String(j)} onChange={()=>set(i,String(j))}/><span>{item.stages[i].options[j].text}</span></label>)}</div>
        :<select aria-label={label} value={values[i]} onChange={(e)=>set(i,e.target.value)}><option value="">Chọn câu trả lời…</option>{optionOrders[i].map((j)=><option key={j} value={j}>{item.kind==='match'?item.targets[j]:item.blanks[i].options[j]}</option>)}</select>}
        {done&&<p className="pc-structured-why">{checks[i]?'✓':'✗'} {explanation(i)}</p>}
      </fieldset>;
    })}
    {!done?<SubmitBar label="Nộp bài" disabled={!full} onSubmit={submit} note={`Đã trả lời ${values.filter((v)=>v.trim()!=='').length}/${count} mục · nộp toàn bộ để xem lời giải`}/>:<><p className="pc-tally"><Pct score={grade.score}/> Đúng {checks.filter(Boolean).length}/{count} mục</p><Footer result={grade.result} prev={prev} lesson={lesson} onNext={onNext} onRetry={onNext?undefined:()=>{setDone(false);setValues(Array(count).fill(''));}}/></>}
  </div>;
}

/* ---------- Chọn nhiều ---------- */
function MultiBody({ item, prev, lesson, onNext }: BodyProps<MultiItem>) {
  const [round, setRound] = useState(0);
  const order = useMemo(() => shuffled(item.options.length), [item.id, round]); // eslint-disable-line react-hooks/exhaustive-deps
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [done, setDone] = useState(false);
  const correct = useMemo(() => item.options.flatMap((o, i) => (o.correct ? [i] : [])), [item]);
  const g = gradeSet(picked, correct);

  const toggle = (i: number) => {
    if (done) return;
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(i)) n.delete(i);
      else n.add(i);
      return n;
    });
  };
  const submit = () => {
    if (done || picked.size === 0) return;
    setDone(true);
    void recordPractice(item.id, { result: g.result, score: g.score });
  };
  useEnterSubmit(!done, submit);
  useEffect(() => {
    if (done) return;
    const on = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) return;
      const n = Number(e.key);
      if (n >= 1 && n <= order.length) toggle(order[n - 1]);
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  });

  return (
    <>
      {item.code && <pre className="pc-code">{item.code}</pre>}
      <ol className="pc-opts is-multi">
        {order.map((i, pos) => {
          const o = item.options[i];
          const on = picked.has(i);
          const state = !done ? (on ? 'is-on' : '') : o.correct ? (on ? 'is-right' : 'is-missed') : on ? 'is-wrong' : 'is-other';
          const mark = !done ? (on ? '✓' : pos + 1) : o.correct ? (on ? '✓' : '!') : on ? '✗' : pos + 1;
          return (
            <li key={i} className={state}>
              <button onClick={() => toggle(i)} disabled={done} aria-pressed={on}>
                <kbd>{mark}</kbd>
                <span>{o.text}</span>
              </button>
              {done && (
                <p className="pc-why">
                  {state === 'is-missed' && <b className="pc-tag">Bỏ sót · </b>}
                  {o.why}
                </p>
              )}
            </li>
          );
        })}
      </ol>
      {!done ? (
        <SubmitBar label="Nộp" disabled={picked.size === 0} onSubmit={submit} note="Chọn TẤT CẢ đáp án đúng · phím số để chọn/bỏ" />
      ) : (
        <>
          <p className="pc-tally">
            <Pct score={g.score} /> Đúng {g.hits}/{correct.length}
            {g.wrong > 0 && <> · chọn nhầm {g.wrong}</>}
            {g.missed > 0 && <> · bỏ sót {g.missed}</>}
          </p>
          <Footer
            result={g.result}
            prev={prev}
            lesson={lesson}
            onNext={onNext}
            onRetry={
              onNext
                ? undefined
                : () => {
                    setPicked(new Set());
                    setDone(false);
                    setRound((r) => r + 1);
                  }
            }
          />
        </>
      )}
    </>
  );
}

/* ---------- Sắp thứ tự ---------- */
function shuffledNotSorted(n: number) {
  for (let t = 0; t < 8; t++) {
    const a = shuffled(n);
    if (a.some((x, i) => x !== i)) return a;
  }
  return Array.from({ length: n }, (_, i) => n - 1 - i);
}

function OrderBody({ item, prev, lesson, onNext }: BodyProps<OrderItem>) {
  const [round, setRound] = useState(0);
  const pool = useMemo(() => shuffledNotSorted(item.steps.length), [item.id, round]); // eslint-disable-line react-hooks/exhaustive-deps
  const [seq, setSeq] = useState<number[]>([]);
  const [done, setDone] = useState(false);
  const left = pool.filter((i) => !seq.includes(i));
  const full = seq.length === item.steps.length;
  const g = gradeOrder(seq);

  const submit = () => {
    if (done || !full) return;
    setDone(true);
    void recordPractice(item.id, { result: g.result, score: g.score });
  };
  useEnterSubmit(!done && full, submit);

  return (
    <>
      {item.code && <pre className="pc-code">{item.code}</pre>}
      {!done ? (
        <div className="pc-order">
          <div>
            <small className="muted">Bấm lần lượt theo thứ tự xảy ra</small>
            <ul className="pc-pool">
              {left.map((i) => (
                <li key={i}>
                  <button onClick={() => setSeq((s) => [...s, i])}>{item.steps[i]}</button>
                </li>
              ))}
              {!left.length && <li className="muted small">Đã xếp hết. Bấm một bước bên phải để gỡ ra.</li>}
            </ul>
          </div>
          <div>
            <small className="muted">Thứ tự của bạn</small>
            <ol className="pc-seq">
              {seq.map((i, k) => (
                <li key={i}>
                  <button onClick={() => setSeq((s) => s.filter((x) => x !== i))} title="Gỡ ra">
                    <kbd>{k + 1}</kbd>
                    <span>{item.steps[i]}</span>
                    <span className="pc-x" aria-hidden>
                      ×
                    </span>
                  </button>
                </li>
              ))}
              {Array.from({ length: item.steps.length - seq.length }, (_, k) => (
                <li key={`e${k}`} className="pc-slot">
                  <kbd>{seq.length + k + 1}</kbd>
                </li>
              ))}
            </ol>
          </div>
        </div>
      ) : (
        <ol className="pc-seq is-done">
          {seq.map((i, k) => (
            <li key={i} className={i === k ? 'is-right' : 'is-wrong'}>
              <div>
                <kbd>{i === k ? '✓' : k + 1}</kbd>
                <span>{item.steps[i]}</span>
                {i !== k && <small className="pc-should">đúng là bước {i + 1}</small>}
              </div>
            </li>
          ))}
        </ol>
      )}
      {!done ? (
        <SubmitBar label="Nộp" disabled={!full} onSubmit={submit} note={full ? undefined : `Còn ${item.steps.length - seq.length} bước`} />
      ) : (
        <>
          {g.result !== 2 && (
            <details className="pc-solution" open>
              <summary>Thứ tự đúng</summary>
              <ol>
                {item.steps.map((st, i) => (
                  <li key={i}>{st}</li>
                ))}
              </ol>
            </details>
          )}
          <p className="pc-explain">{item.explain}</p>
          <p className="pc-tally">
            <Pct score={g.score} /> {g.keep}/{item.steps.length} bước giữ đúng thứ tự tương đối
          </p>
          <Footer
            result={g.result}
            prev={prev}
            lesson={lesson}
            onNext={onNext}
            onRetry={
              onNext
                ? undefined
                : () => {
                    setSeq([]);
                    setDone(false);
                    setRound((r) => r + 1);
                  }
            }
          />
        </>
      )}
    </>
  );
}

/* ---------- Ước lượng ---------- */
function EstimateBody({ item, prev, lesson, onNext }: BodyProps<EstimateItem>) {
  const [raw, setRaw] = useState('');
  const [done, setDone] = useState(false);
  const tol = item.tolerance ?? 2;
  const v = parseNumber(raw);
  const ok = Number.isFinite(v) && v > 0;
  const g = gradeEstimate(v, item.answer, tol);
  const submit = () => {
    if (done || !ok) return;
    setDone(true);
    void recordPractice(item.id, { result: g.result, score: g.score, answer: raw.trim() });
  };
  const lo = item.answer / tol;
  const hi = item.answer * tol;
  // Thang log: answer/tol² ở 0%, answer ở 50%, answer·tol² ở 100%
  const pos = (x: number) => Math.min(100, Math.max(0, (Math.log(x / item.answer) / Math.log(tol)) * 25 + 50));

  return (
    <>
      {item.code && <pre className="pc-code">{item.code}</pre>}
      <div className="pc-est">
        <input
          inputMode="decimal"
          value={raw}
          disabled={done}
          autoFocus={!!onNext}
          placeholder="vd 12000, 3,5 triệu, 40k"
          onChange={(e) => setRaw(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit();
          }}
        />
        <span className="pc-unit">{item.unit}</span>
        {raw.trim() && !done && <small className="muted">{ok ? `= ${fmtNumber(v)} ${item.unit}` : 'Chưa đọc được số'}</small>}
        {!done && (
          <button className="btn is-primary" disabled={!ok} onClick={submit}>
            Nộp <kbd>Enter</kbd>
          </button>
        )}
      </div>
      {!done && <small className="muted">Đúng nếu lệch không quá ×{tol} so với đáp án. Ước lượng, không cần chính xác.</small>}
      {done && (
        <>
          <div className="pc-scale" aria-hidden>
            <span className="pc-band" style={{ left: `${pos(lo)}%`, width: `${pos(hi) - pos(lo)}%` }} />
            <span className="pc-mark is-answer" style={{ left: `${pos(item.answer)}%` }} />
            <span className={`pc-mark is-you r${g.result}`} style={{ left: `${pos(v)}%` }} />
          </div>
          <p className="pc-tally">
            Bạn: <b>{fmtNumber(v)}</b> · Đáp án: <b>{fmtNumber(item.answer)}</b> {item.unit} · lệch ×{g.ratio < 100 ? g.ratio.toFixed(1) : '100+'}{' '}
            <small className="muted">
              (vùng đúng {fmtNumber(lo)}–{fmtNumber(hi)})
            </small>
          </p>
          <div className="pc-solution-box">
            <small>🧮 Cách tính</small>
            <p>{item.solution}</p>
          </div>
          <Footer
            result={g.result}
            prev={prev}
            lesson={lesson}
            onNext={onNext}
            onRetry={
              onNext
                ? undefined
                : () => {
                    setRaw('');
                    setDone(false);
                  }
            }
          />
        </>
      )}
    </>
  );
}

/* ---------- Review code ---------- */
function ReviewBody({ item, prev, lesson, onNext }: BodyProps<ReviewItem>) {
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [done, setDone] = useState(false);
  const bugAt = useMemo(() => new Map(item.bugs.map((b) => [b.line, b.why])), [item]);
  const g = gradeSet(picked, bugAt.keys());
  const toggle = (n: number) => {
    if (done || !item.lines[n - 1]?.trim()) return;
    setPicked((p) => {
      const s = new Set(p);
      if (s.has(n)) s.delete(n);
      else s.add(n);
      return s;
    });
  };
  const submit = () => {
    if (done || picked.size === 0) return;
    setDone(true);
    void recordPractice(item.id, { result: g.result, score: g.score });
  };
  useEnterSubmit(!done, submit);

  return (
    <>
      <div className={`pc-review ${done ? 'is-done' : ''}`} role="list">
        {item.lines.map((ln, i) => {
          const n = i + 1;
          const on = picked.has(n);
          const bug = bugAt.get(n);
          const state = !done ? (on ? 'is-on' : '') : bug ? (on ? 'is-right' : 'is-missed') : on ? 'is-wrong' : '';
          return (
            <div key={i} role="listitem" className={`pc-ln ${state} ${ln.trim() ? '' : 'is-blank'}`}>
              <button onClick={() => toggle(n)} disabled={done || !ln.trim()} aria-pressed={on}>
                <span className="pc-ln-n">{done ? (bug ? (on ? '✓' : '!') : on ? '✗' : n) : on ? '⚑' : n}</span>
                <code>{ln || ' '}</code>
              </button>
              {done && bug && (
                <p className="pc-why">
                  {!on && <b className="pc-tag">Bỏ sót · </b>}
                  {bug}
                </p>
              )}
              {done && !bug && on && <p className="pc-why">Dòng này không có lỗi.</p>}
            </div>
          );
        })}
      </div>
      {!done ? (
        <SubmitBar label={`Nộp ${picked.size} dòng`} disabled={picked.size === 0} onSubmit={submit} note="Bấm vào những dòng có lỗi (bug, lỗ hổng, sai cấu hình)" />
      ) : (
        <>
          <p className="pc-tally">
            <Pct score={g.score} /> Tìm đúng {g.hits}/{item.bugs.length} dòng lỗi
            {g.wrong > 0 && <> · đánh dấu nhầm {g.wrong}</>}
          </p>
          {item.explain && (
            <div className="pc-solution-box">
              <small>🛠 Cách sửa</small>
              <p>{item.explain}</p>
            </div>
          )}
          <Footer
            result={g.result}
            prev={prev}
            lesson={lesson}
            onNext={onNext}
            onRetry={
              onNext
                ? undefined
                : () => {
                    setPicked(new Set());
                    setDone(false);
                  }
            }
          />
        </>
      )}
    </>
  );
}
