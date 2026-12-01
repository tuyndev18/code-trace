import { useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';

const readNum = (key: string) => {
  try {
    return Number(localStorage.getItem(key)) || 0;
  } catch {
    return 0;
  }
};

const writeNum = (key: string, value: number) => {
  try {
    if (value) localStorage.setItem(key, String(value));
    else localStorage.removeItem(key);
  } catch {
    /* The workspace remains usable when browser storage is unavailable. */
  }
};

/** Shared native workspace splitters, including the existing saved dimensions. */
export function useWorkspaceSplit() {
  const wsRef = useRef<HTMLElement>(null);
  const noteRef = useRef<HTMLDivElement>(null);
  const [sideW, setSideW] = useState(() => readNum('ws-side-w'));
  const [noteH, setNoteH] = useState(() => readNum('ws-note-h'));
  const [wide, setWide] = useState(false);

  const drag = (axis: 'x' | 'y') => (event: ReactPointerEvent) => {
    const ws = wsRef.current;
    const note = noteRef.current;
    if (!ws || !note) return;
    event.preventDefault();
    const element = event.currentTarget as HTMLElement;
    element.setPointerCapture(event.pointerId);
    const workspaceBounds = ws.getBoundingClientRect();
    const sideBounds = note.parentElement!.getBoundingClientRect();
    let last = 0;
    const move = (next: PointerEvent) => {
      if (axis === 'x') {
        last = Math.round(Math.min(Math.max(workspaceBounds.right - next.clientX - 6, 320), workspaceBounds.width - 380));
        setWide(false);
        setSideW(last);
      } else {
        last = Math.round(Math.min(Math.max(next.clientY - sideBounds.top - 5, 110), sideBounds.height - 170));
        setNoteH(last);
      }
    };
    const up = () => {
      element.removeEventListener('pointermove', move);
      element.removeEventListener('pointerup', up);
      if (last) writeNum(axis === 'x' ? 'ws-side-w' : 'ws-note-h', last);
    };
    element.addEventListener('pointermove', move);
    element.addEventListener('pointerup', up);
  };

  const resetSplit = (axis: 'x' | 'y') => () => {
    if (axis === 'x') setSideW(0);
    else setNoteH(0);
    writeNum(axis === 'x' ? 'ws-side-w' : 'ws-note-h', 0);
  };

  const wsStyle = {
    ...(wide ? { '--side-w': '58%' } : sideW ? { '--side-w': `${sideW}px` } : {}),
    ...(noteH ? { '--note-h': `${noteH}px` } : {}),
  } as CSSProperties;

  return { wsRef, noteRef, wide, setWide, noteH, wsStyle, drag, resetSplit };
}
