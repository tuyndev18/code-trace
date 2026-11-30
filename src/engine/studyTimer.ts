import { useEffect } from 'react';
import { useMeReady } from './me';

/**
 * Đo thời gian học thực tế của một bài (chỉ khi đã đăng nhập):
 *  - chỉ đếm khi tab đang hiển thị VÀ người học có thao tác (chuột, phím, cuộn, chạm) trong 2 phút gần nhất;
 *  - gửi lên server mỗi phút, và khi rời bài / ẩn tab (fetch keepalive để không mất khi đóng trang).
 */
const TICK_MS = 5_000;
const IDLE_MS = 120_000;
const FLUSH_SEC = 60;
const INPUT_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const;

function send(lessonId: string, seconds: number, keepalive: boolean) {
  void fetch('/api/me/time', {
    method: 'POST',
    credentials: 'same-origin',
    keepalive,
    headers: { 'Content-Type': 'application/json', 'X-CodeTrace': '1' },
    body: JSON.stringify({ lessonId, seconds }),
  }).catch(() => {});
}

export function useStudyTimer(lessonId: string) {
  const ready = useMeReady();
  useEffect(() => {
    if (!ready) return;
    let pending = 0;
    let lastInput = Date.now();
    const onInput = () => {
      lastInput = Date.now();
    };
    const flush = (keepalive = false) => {
      const s = Math.min(300, Math.round(pending));
      pending = 0;
      if (s >= 1) send(lessonId, s, keepalive);
    };
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && Date.now() - lastInput < IDLE_MS) pending += TICK_MS / 1000;
      if (pending >= FLUSH_SEC) flush();
    }, TICK_MS);
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush(true);
      else lastInput = Date.now();
    };
    const onPageHide = () => flush(true);
    INPUT_EVENTS.forEach((e) => window.addEventListener(e, onInput, { passive: true }));
    window.addEventListener('scroll', onInput, { passive: true, capture: true });
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.clearInterval(timer);
      INPUT_EVENTS.forEach((e) => window.removeEventListener(e, onInput));
      window.removeEventListener('scroll', onInput, { capture: true });
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      flush(true);
    };
  }, [ready, lessonId]);
}
