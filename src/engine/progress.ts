import { useEffect, useState } from 'react';

/**
 * Tiến độ học.
 *  - Luôn lưu trong trình duyệt (localStorage) để dùng được cả khi chưa đăng nhập hoặc không có server.
 *  - Khi đăng nhập, auth.ts gắn "remote": mỗi thay đổi được gửi lên server (SQLite) và tiến độ cũ được gộp lên tài khoản.
 */
const KEY = 'codetrace:done';
const LAST = 'codetrace:last';
const EVT = 'codetrace:progress';

export interface Remote {
  done(id: string): void;
  visit(id: string): void;
}
let remote: Remote | null = null;
export function attachRemote(r: Remote | null) {
  remote = r;
}

export function readLocalDone(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** Thay toàn bộ danh sách bài đã học (dùng sau khi gộp với server). */
export function setLocalDone(ids: string[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify([...new Set(ids)]));
  } catch {
    /* bỏ qua */
  }
  window.dispatchEvent(new Event(EVT));
}

export function markDone(id: string) {
  const cur = readLocalDone();
  if (!cur.includes(id)) setLocalDone([...cur, id]);
  remote?.done(id);
}

/** Ghi nhớ bài đang học để trang chủ hiện "Tiếp tục học". */
export function markVisited(id: string) {
  try {
    localStorage.setItem(LAST, id);
  } catch {
    /* bỏ qua */
  }
  remote?.visit(id);
}

export function lastVisited(): string | null {
  try {
    return localStorage.getItem(LAST);
  } catch {
    return null;
  }
}

export function setLastVisited(id: string) {
  try {
    localStorage.setItem(LAST, id);
  } catch {
    /* bỏ qua */
  }
}

export function useProgress(): Set<string> {
  const [done, setDone] = useState(() => new Set(readLocalDone()));
  useEffect(() => {
    const on = () => setDone(new Set(readLocalDone()));
    window.addEventListener(EVT, on);
    window.addEventListener('storage', on);
    return () => {
      window.removeEventListener(EVT, on);
      window.removeEventListener('storage', on);
    };
  }, []);
  return done;
}
