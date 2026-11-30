import { useEffect, useRef, useState } from 'react';
import { useAuth } from './auth';
import { LoginOptions } from './AccountButton';
import { getNote, saveNote, toggleBookmark, useBookmarks, useMeReady } from './me';

/** Nhắc đăng nhập khi người chưa đăng nhập bấm vào tính năng cá nhân. */
function LoginHint({ what, onClose }: { what: string; onClose: () => void }) {
  const auth = useAuth();
  const canLogin = auth.status === 'anon' && auth.available;
  return (
    <div className="tool-pop" role="dialog">
      <p>
        Đăng nhập để {what}. Dữ liệu được lưu vào tài khoản và dùng được trên mọi thiết bị.
      </p>
      <div className="tool-pop-actions">
        <button className="btn" onClick={onClose}>
          Để sau
        </button>
        {canLogin && auth.status === 'anon' ? (
          <LoginOptions providers={auth.providers} />
        ) : (
          <span className="muted small">Đăng nhập chưa được bật trên máy chủ này.</span>
        )}
      </div>
    </div>
  );
}

export function BookmarkButton({ lessonId }: { lessonId: string }) {
  const ready = useMeReady();
  const marks = useBookmarks();
  const [hint, setHint] = useState(false);
  const on = marks.has(lessonId);
  return (
    <div className="tool-wrap">
      <button
        className={`tool-btn ${on ? 'is-on' : ''}`}
        onClick={() => (ready ? void toggleBookmark(lessonId) : setHint((h) => !h))}
        aria-pressed={on}
        title={on ? 'Bỏ lưu bài này' : 'Lưu bài để xem lại'}
      >
        <span aria-hidden>{on ? '★' : '☆'}</span> {on ? 'Đã lưu' : 'Lưu bài'}
      </button>
      {hint && <LoginHint what="lưu bài" onClose={() => setHint(false)} />}
    </div>
  );
}

/** Nút mở ngăn ghi chú + ngăn ghi chú tự lưu. */
export function NotesButton({ lessonId, lessonTitle }: { lessonId: string; lessonTitle: string }) {
  const ready = useMeReady();
  const [open, setOpen] = useState(false);
  const [hint, setHint] = useState(false);
  return (
    <div className="tool-wrap">
      <button
        className={`tool-btn ${open ? 'is-on' : ''}`}
        onClick={() => (ready ? setOpen((o) => !o) : setHint((h) => !h))}
        aria-expanded={open}
        title="Ghi chú riêng cho bài này"
      >
        <span aria-hidden>✎</span> Ghi chú
      </button>
      {hint && <LoginHint what="ghi chú cho từng bài" onClose={() => setHint(false)} />}
      {open && <NotesDrawer lessonId={lessonId} lessonTitle={lessonTitle} onClose={() => setOpen(false)} />}
    </div>
  );
}

type SaveState = 'loading' | 'idle' | 'dirty' | 'saving' | 'saved' | 'error';

function NotesDrawer({ lessonId, lessonTitle, onClose }: { lessonId: string; lessonTitle: string; onClose: () => void }) {
  const [body, setBody] = useState('');
  const [state, setState] = useState<SaveState>('loading');
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const timer = useRef<number>();
  const latest = useRef('');

  useEffect(() => {
    let alive = true;
    getNote(lessonId)
      .then((n) => {
        if (!alive) return;
        setBody(n.body);
        latest.current = n.body;
        setSavedAt(n.updatedAt);
        setState('idle');
      })
      .catch(() => alive && setState('error'));
    return () => {
      alive = false;
    };
  }, [lessonId]);

  const flush = async () => {
    window.clearTimeout(timer.current);
    setState('saving');
    try {
      const r = await saveNote(lessonId, latest.current);
      setSavedAt(r.updatedAt);
      setState('saved');
    } catch {
      setState('error');
    }
  };

  // Lưu khi đóng ngăn hoặc rời trang mà còn thay đổi chưa lưu
  useEffect(
    () => () => {
      if (timer.current) {
        window.clearTimeout(timer.current);
        void saveNote(lessonId, latest.current).catch(() => {});
      }
    },
    [lessonId],
  );
  useEffect(() => {
    const on = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [onClose]);

  const onChange = (v: string) => {
    setBody(v);
    latest.current = v;
    setState('dirty');
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      void flush();
    }, 800);
  };

  const status =
    state === 'loading'
      ? 'Đang tải…'
      : state === 'dirty'
        ? 'Chưa lưu…'
        : state === 'saving'
          ? 'Đang lưu…'
          : state === 'error'
            ? 'Lưu thất bại, thử gõ tiếp để lưu lại'
            : savedAt
              ? `Đã lưu ${new Date(savedAt.replace(' ', 'T') + 'Z').toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}`
              : 'Chưa có ghi chú';

  return (
    <aside className="notes-drawer" aria-label="Ghi chú của bạn">
      <header>
        <div>
          <small>Ghi chú của bạn</small>
          <b>{lessonTitle}</b>
        </div>
        <button className="icon-btn" onClick={onClose} aria-label="Đóng ghi chú">
          ✕
        </button>
      </header>
      <textarea
        value={body}
        onChange={(e) => onChange(e.target.value)}
        disabled={state === 'loading'}
        placeholder={'Ghi lại điều bạn vừa hiểu ra, câu hỏi còn thắc mắc, lệnh muốn thử…\n\nVí dụ:\n- TIME_WAIT nằm ở phía đóng trước\n- Thử: ss -tan state time-wait'}
        maxLength={20000}
        autoFocus
      />
      <footer>
        <span className={state === 'error' ? 'is-error' : ''}>{status}</span>
        <span className="muted">{body.length.toLocaleString('vi-VN')}/20.000</span>
      </footer>
    </aside>
  );
}

