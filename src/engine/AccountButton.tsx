import { useEffect, useRef, useState } from 'react';
import './account.css';
import { loginUrl, logout, PROVIDER_LABEL, useAuth, type Provider, type Providers } from './auth';
import { useDueCount } from './me';
import { useScrollLock } from './useScrollLock';

export const GitHubMark = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
    <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
  </svg>
);

export const GoogleMark = () => (
  <svg width="16" height="16" viewBox="0 0 48 48" aria-hidden>
    <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
    <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
    <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
    <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
  </svg>
);

export const ProviderMark = ({ p }: { p: Provider }) => (p === 'google' ? <GoogleMark /> : <GitHubMark />);

/** Các nút "Tiếp tục với GitHub / Google" theo cách đăng nhập đang bật. */
export function LoginOptions({ providers, returnTo }: { providers: Providers; returnTo?: string }) {
  const list = (['google', 'github'] as Provider[]).filter((p) => providers[p]);
  return (
    <div className="login-options">
      {list.map((p) => (
        <a key={p} className={`login-option is-${p}`} href={loginUrl(p, { returnTo })}>
          <ProviderMark p={p} />
          <span>Tiếp tục với {PROVIDER_LABEL[p]}</span>
        </a>
      ))}
    </div>
  );
}

/** Nút tài khoản trên thanh trên cùng: đăng nhập (GitHub/Google), hoặc avatar + menu. */
export function AccountButton() {
  const auth = useAuth();
  const due = useDueCount();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useScrollLock(open && auth.status !== 'loading', ref);
  useEffect(() => {
    if (!open) return;
    const on = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    window.addEventListener('mousedown', on);
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('mousedown', on);
      window.removeEventListener('keydown', escape);
    };
  }, [open]);

  if (auth.status === 'loading') return null;

  // Đăng nhập chưa dùng được: vẫn hiện nút để người dùng biết tính năng tồn tại, bấm vào xem cần làm gì
  const unavailable =
    auth.status === 'offline'
      ? {
          title: 'Server chưa chạy',
          body: (
            <>
              Đăng nhập cần server API. Chạy <code>npm run dev</code> (chạy cả web lẫn server) hoặc <code>npm run server</code>, rồi tải lại
              trang. Trong lúc này tiến độ vẫn được lưu trong trình duyệt.
            </>
          ),
        }
      : auth.status === 'anon' && !auth.available
        ? {
            title: 'Chưa cấu hình đăng nhập',
            body: (
              <>
                Điền <code>GITHUB_CLIENT_ID</code>/<code>GITHUB_CLIENT_SECRET</code> hoặc <code>GOOGLE_CLIENT_ID</code>/
                <code>GOOGLE_CLIENT_SECRET</code> vào <code>.env</code> rồi khởi động lại server. Hướng dẫn: <code>docs/SERVER.md</code>.
              </>
            ),
          }
        : null;
  if (unavailable) {
    return (
      <div className="account" ref={ref}>
        <button ref={trigger} className="login-btn is-off" onClick={() => setOpen((o) => !o)} aria-expanded={open} title={unavailable.title}>
          <span>Đăng nhập</span>
        </button>
        {open && (
          <div className="account-menu account-help" role="dialog" aria-label={unavailable.title}>
            <b>{unavailable.title}</b>
            <p>{unavailable.body}</p>
          </div>
        )}
      </div>
    );
  }

  if (auth.status === 'anon') {
    return (
      <div className="account" ref={ref}>
        <button ref={trigger} className="login-btn" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="dialog">
          <span>Đăng nhập</span>
        </button>
        {open && (
          <div className="account-menu account-login" role="dialog" aria-label="Đăng nhập">
            <b>Đăng nhập CodeTrace</b>
            <p className="muted small">Lưu tiến độ, streak, ghi chú và bài đã lưu trên mọi thiết bị.</p>
            <LoginOptions providers={auth.providers} />
          </div>
        )}
      </div>
    );
  }
  if (auth.status !== 'user') return null;
  const u = auth.user;
  return (
    <div className="account" ref={ref}>
      <button
        ref={trigger}
        className="account-btn"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={due > 0 ? `Tài khoản, ${due} câu cần ôn hôm nay` : 'Tài khoản'}
      >
        {u.avatarUrl ? <img src={u.avatarUrl} alt="" width={28} height={28} referrerPolicy="no-referrer" /> : <span className="account-initial">{u.login[0]}</span>}
      </button>
      {due > 0 && <span className="account-dot" aria-hidden />}
      {open && (
        <div className="account-menu account-user-menu" role="menu" aria-label="Tài khoản">
          <div className="account-who">
            <b title={u.name ?? u.login}>{u.name ?? u.login}</b>
            <small title={`${u.email ?? `@${u.login}`} · qua ${u.linked.map((p) => PROVIDER_LABEL[p]).join(', ') || '—'}`}>
              {u.email ?? `@${u.login}`} · qua {u.linked.map((p) => PROVIDER_LABEL[p]).join(', ') || '—'}
            </small>
          </div>
          <a role="menuitem" href="/me" onClick={() => setOpen(false)}>
            Hồ sơ học tập
          </a>
          <a role="menuitem" href="/learn" onClick={() => setOpen(false)}>
            Không gian cá nhân
          </a>
          <a role="menuitem" href="/learn?tab=week" onClick={() => setOpen(false)}>
            Tổng kết tuần
          </a>
          <div className="account-logout" role="none">
            <button role="menuitem" onClick={() => void logout()}>
              Đăng xuất
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
