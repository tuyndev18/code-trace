import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import type { ChoiceItem, OpenItem, PracticeItem } from '../practice';
import { lessonById } from '../lessons';
import { href } from '../router';
import { nextInterval, recordPractice, type PState } from './me';

const KIND: Record<PracticeItem['kind'], { icon: string; label: string }> = {
  predict: { icon: '🔮', label: 'Dự đoán' },
  debug: { icon: '🐞', label: 'Tìm lỗi' },
  tradeoff: { icon: '⚖️', label: 'Chọn phương án' },
  open: { icon: '🗣', label: 'Phỏng vấn' },
};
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
        <span className={`pc-kind k-${item.kind}`}>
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
      <h3 className="pc-q">{item.prompt}</h3>
      {item.kind === 'open' ? (
        <OpenBody item={item} prev={prev} lesson={lesson} onNext={onNext} />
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
      if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) return;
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
