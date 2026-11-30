import { useEffect, useState } from 'react';

export type Theme = 'light' | 'dark';

const listeners = new Set<(t: Theme) => void>();

function initial(): Theme {
  try {
    const saved = localStorage.getItem('theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    /* bỏ qua */
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

let current: Theme = initial();
document.documentElement.dataset.theme = current;

export function setTheme(t: Theme) {
  current = t;
  document.documentElement.dataset.theme = t;
  try {
    localStorage.setItem('theme', t);
  } catch {
    /* bỏ qua */
  }
  listeners.forEach((l) => l(t));
}

/** Giao diện sáng/tối dùng chung cho mọi nút đổi giao diện (thanh trên, rail của trang bài học). */
export function useTheme() {
  const [theme, set] = useState<Theme>(current);
  useEffect(() => {
    listeners.add(set);
    return () => void listeners.delete(set);
  }, []);
  return [theme, setTheme] as const;
}

/** Mở bảng tìm bài học (Ctrl K) từ bất kỳ đâu. */
export const OPEN_PALETTE = 'codetrace:palette';
export const openPalette = () => window.dispatchEvent(new Event(OPEN_PALETTE));
