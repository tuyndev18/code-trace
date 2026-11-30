import { useEffect, useState } from 'react';
import { attachRemote, lastVisited, readLocalDone, setLastVisited, setLocalDone } from './progress';
import { clearMe, loadMe } from './me';

/**
 * Đăng nhập bằng GitHub hoặc Google qua server (server/). Nếu không có server (chỉ chạy bản tĩnh) thì trạng thái là 'offline'
 * và app vẫn chạy bình thường với tiến độ lưu trong trình duyệt.
 */
export type Provider = 'github' | 'google';
export type Providers = Record<Provider, boolean>;
export const PROVIDER_LABEL: Record<Provider, string> = { github: 'GitHub', google: 'Google' };

export interface User {
  id: number;
  login: string;
  name: string | null;
  email?: string | null;
  avatarUrl: string | null;
  /** Các cách đăng nhập đã liên kết với tài khoản. */
  linked: Provider[];
}

export type AuthState =
  | { status: 'loading' }
  | { status: 'offline' }
  | { status: 'anon'; available: boolean; providers: Providers }
  | { status: 'user'; user: User; providers: Providers };

let state: AuthState = { status: 'loading' };
const listeners = new Set<(s: AuthState) => void>();
function set(s: AuthState) {
  state = s;
  listeners.forEach((l) => l(s));
}

/** Gọi API của server. Header X-CodeTrace là bắt buộc với request ghi (chống CSRF). */
export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(path, {
    method: init.method ?? 'GET',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-CodeTrace': '1' },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  return (res.status === 204 ? undefined : await res.json()) as T;
}

interface ProgressDto {
  done: { lessonId: string; completedAt: string }[];
  lastLesson: string | null;
}

let started = false;
export async function initAuth() {
  if (started) return;
  started = true;
  try {
    const res = await fetch('/api/me', { credentials: 'same-origin' });
    const ct = res.headers.get('content-type') ?? '';
    if (!ct.includes('application/json')) return set({ status: 'offline' }); // không có server phía sau
    const body = await res.json();
    const providers: Providers = { github: Boolean(body.providers?.github), google: Boolean(body.providers?.google) };
    if (res.status === 401) return set({ status: 'anon', available: providers.github || providers.google, providers });
    if (!res.ok) return set({ status: 'offline' });
    set({ status: 'user', user: { ...body.user, linked: body.user.linked ?? [] }, providers });

    // Gộp tiến độ học trước khi đăng nhập lên tài khoản, rồi lấy bản đầy đủ từ server
    const merged = await api<ProgressDto>('/api/progress/sync', {
      method: 'POST',
      body: { done: readLocalDone(), lastLesson: lastVisited() },
    });
    setLocalDone(merged.done.map((d) => d.lessonId));
    void loadMe().catch(() => {});
    if (merged.lastLesson && !lastVisited()) setLastVisited(merged.lastLesson);

    let visitTimer: number | undefined;
    attachRemote({
      done: (id) => void api(`/api/progress/${id}`, { method: 'PUT' }).catch(() => {}),
      visit: (id) => {
        window.clearTimeout(visitTimer);
        visitTimer = window.setTimeout(() => void api('/api/last-lesson', { method: 'PUT', body: { lessonId: id } }).catch(() => {}), 800);
      },
    });
  } catch {
    set({ status: 'offline' });
  }
}

/** Đường dẫn bắt đầu đăng nhập; quay lại đúng trang đang xem sau khi đăng nhập. */
export function loginUrl(provider: Provider = 'github', opts: { link?: boolean; returnTo?: string } = {}) {
  const ret = encodeURIComponent(opts.returnTo ?? (window.location.pathname || '/'));
  return `/auth/${provider}?return=${ret}${opts.link ? '&link=1' : ''}`;
}

/** Gỡ một cách đăng nhập khỏi tài khoản (phải còn ít nhất một cách). */
export async function unlinkProvider(provider: Provider) {
  await api(`/api/me/identities/${provider}`, { method: 'DELETE' });
  if (state.status === 'user') set({ ...state, user: { ...state.user, linked: state.user.linked.filter((p) => p !== provider) } });
}

export async function logout() {
  try {
    await fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' });
  } finally {
    attachRemote(null);
    clearMe();
    set({ status: 'anon', available: true, providers: state.status === 'user' ? state.providers : { github: true, google: false } });
  }
}

export function useAuth(): AuthState {
  const [s, setS] = useState(state);
  useEffect(() => {
    listeners.add(setS);
    setS(state);
    return () => {
      listeners.delete(setS);
    };
  }, []);
  return s;
}
