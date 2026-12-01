import { useEffect, useMemo, useRef, useState } from 'react';
import type { InputValues, Lesson } from './types';
import { useAuth } from './auth';
import { LoginOptions } from './AccountButton';
import { askTutor, type TutorMode, type TutorReply } from '../learning/api';
import { href } from '../router';
import './context-tutor.css';

const modes: { id: TutorMode; label: string }[] = [
  { id: 'explain', label: 'Giải thích' }, { id: 'hint', label: 'Gợi ý thử nghiệm' },
  { id: 'check', label: 'Tự kiểm tra' }, { id: 'tradeoff', label: 'Cân nhắc đánh đổi' },
];
/** Uses actual authored frame content locally; account-specific prompts come from the server catalogue. */
export function ContextTutor({ lesson, frameIndex, inputs }: { lesson: Lesson; frameIndex: number; inputs: InputValues }) {
  const auth = useAuth();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<TutorMode>('explain');
  const [reply, setReply] = useState<TutorReply | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const serializedInputs = JSON.stringify(inputs);
  const frames = useMemo(() => { try { return lesson.build(inputs); } catch { return []; } }, [lesson, serializedInputs]);
  const frame = frames[Math.min(Math.max(0, frameIndex), frames.length - 1)];
  const userId = auth.status === 'user' ? auth.user.id : null;
  const contextKey = JSON.stringify([lesson.id, frameIndex, serializedInputs, userId]);
  const replyContext = useRef('');
  const visibleReply = replyContext.current === contextKey ? reply : null;
  useEffect(() => { sequence.current++; setReply(null); setError(''); setBusy(false); }, [lesson.id, frameIndex, serializedInputs, userId]);
  useEffect(() => () => { sequence.current++; }, []);
  const ask = async (next: TutorMode) => {
    const request = ++sequence.current;
    setMode(next); setBusy(true); setError(''); setReply(null);
    try { const value = await askTutor({ lessonId: lesson.id, frameIndex, inputs, mode: next }); if (request === sequence.current) { replyContext.current = contextKey; setReply(value); } }
    catch { if (request === sequence.current) setError('Chưa tải được hướng dẫn theo tài khoản. Nội dung bước hiện tại vẫn hiển thị bên trên; bạn có thể thử lại.'); }
    finally { if (request === sequence.current) setBusy(false); }
  };
  return <details data-testid="context-tutor" className="context-tutor sk is-soft" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}><summary><span className="context-tutor-mark" aria-hidden>✦</span><span><strong>Gỡ vướng ngay tại bước này</strong><small>Giải thích · thử nghiệm · tự kiểm tra</small></span><span className="context-tutor-chevron" aria-hidden>⌄</span></summary>{open && <div className="context-tutor-body"><div className="context-tutor-step"><small>NỘI DUNG CỦA BƯỚC {frameIndex + 1}</small><h3>{frame?.title ?? lesson.title}</h3><div className="context-tutor-note">{frame?.note ?? lesson.summary}</div></div>{auth.status === 'user' ? <><div className="context-tutor-modes" aria-label="Kiểu hỗ trợ">{modes.map((item) => <button key={item.id} type="button" aria-pressed={Boolean(visibleReply) && mode === item.id} disabled={busy} onClick={() => void ask(item.id)}>{item.label}</button>)}</div>{busy && <p className="context-tutor-status" role="status">Đang đối chiếu nội dung bài và kết quả của bạn…</p>}{error && <div className="context-tutor-error" role="alert"><p>{error}</p><button type="button" onClick={() => void ask(mode)}>Thử lại</button></div>}{visibleReply && <div className="context-tutor-reply" aria-live="polite"><span className="context-tutor-reply-label">{modes.find((item) => item.id === mode)?.label}</span><p>{visibleReply.explanation}</p>{visibleReply.inputs.length > 0 && <dl className="context-tutor-inputs">{visibleReply.inputs.map((item) => <div key={item.label}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}</dl>}{visibleReply.question && mode !== 'explain' && <blockquote><small>{visibleReply.question.needsReview ? 'ĐIỂM CẦN CỦNG CỐ TỪ KẾT QUẢ GẦN NHẤT' : 'CÂU HỎI ĐỂ TỰ KIỂM TRA'}</small><p>{visibleReply.question.prompt}</p></blockquote>}<div className="context-tutor-actions">{visibleReply.actions.map((action) => <a key={action.href} href={action.href}>{action.title} →</a>)}</div><p className="context-tutor-grounding">Nguồn: nội dung bước trong bài học và kết quả đã lưu của bạn.</p></div>}</> : auth.status === 'anon' && auth.available ? <div className="context-tutor-login"><p>Đăng nhập để nhận câu tự kiểm tra theo kết quả của bạn.</p><LoginOptions providers={auth.providers} returnTo={href.lesson(lesson)} /></div> : <p className="context-tutor-status">Nội dung bước lấy trực tiếp từ bài học. Hướng dẫn theo kết quả cá nhân cần đăng nhập khi máy chủ sẵn sàng.</p>}</div>}</details>;
}
