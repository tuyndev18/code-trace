import { useCallback, useEffect, useState } from 'react';

/** Thời gian (ms) mỗi bước ở tốc độ 1x — đủ để đọc phần giải thích. */
export const BASE_STEP_MS = 2200;
export const SPEEDS = [0.5, 1, 2, 4] as const;

export interface Player {
  index: number;
  count: number;
  playing: boolean;
  speed: number;
  /** Thời lượng animation di chuyển (ms), tỉ lệ theo tốc độ. */
  transitionMs: number;
  setIndex: (i: number) => void;
  next: () => void;
  prev: () => void;
  reset: () => void;
  end: () => void;
  toggle: () => void;
  setSpeed: (s: number) => void;
}

/** `resetKey` đổi → về bước 0 (vd khi người dùng đổi inputs). */
export function usePlayer(count: number, resetKey: unknown, keyboard = true): Player {
  const [index, setIndexRaw] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);

  useEffect(() => {
    setIndexRaw(0);
    setPlaying(false);
  }, [resetKey]);

  const clamp = useCallback((i: number) => Math.max(0, Math.min(count - 1, i)), [count]);
  const setIndex = useCallback((i: number) => setIndexRaw(clamp(i)), [clamp]);
  const next = useCallback(() => setIndexRaw((i) => clamp(i + 1)), [clamp]);
  const prev = useCallback(() => {
    setPlaying(false);
    setIndexRaw((i) => clamp(i - 1));
  }, [clamp]);
  const reset = useCallback(() => {
    setPlaying(false);
    setIndexRaw(0);
  }, []);
  const end = useCallback(() => {
    setPlaying(false);
    setIndexRaw(count - 1);
  }, [count]);
  const toggle = useCallback(() => {
    setPlaying((p) => {
      if (!p) setIndexRaw((i) => (i >= count - 1 ? 0 : i)); // đang ở cuối → phát lại
      return !p;
    });
  }, [count]);

  // Tự chạy
  useEffect(() => {
    if (!playing) return;
    if (index >= count - 1) {
      setPlaying(false);
      return;
    }
    const t = window.setTimeout(() => setIndexRaw((i) => clamp(i + 1)), BASE_STEP_MS / speed);
    return () => window.clearTimeout(t);
  }, [playing, index, speed, count, clamp]);

  // Phím tắt (chỉ khi khối mô phỏng đang hiển thị)
  useEffect(() => {
    if (!keyboard) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target instanceof Element ? e.target : null;
      // Native controls and editable content keep their own keyboard behavior.
      if (e.defaultPrevented || el?.closest('input, select, textarea, button, a, summary, [role="button"], [contenteditable]:not([contenteditable="false"])')) return;
      if (e.key === ' ') {
        e.preventDefault();
        toggle();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setPlaying(false);
        next();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        prev();
      } else if (e.key === 'Home') {
        reset();
      } else if (e.key === 'End') {
        end();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggle, next, prev, reset, end, keyboard]);

  const transitionMs = Math.round(Math.min(900, (BASE_STEP_MS / speed) * 0.4));

  return { index, count, playing, speed, transitionMs, setIndex, next, prev, reset, end, toggle, setSpeed };
}
