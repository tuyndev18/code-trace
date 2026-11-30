import type { ReactNode } from 'react';
import type { Frame, LogEntry } from './types';

export interface StepOpts {
  title: string;
  note: ReactNode;
  /** "tên-file:dòng" hoặc "tên-file:dòng,dòng" hoặc "tên-file:từ-đến". */
  code?: string;
  log?: LogEntry[] | LogEntry;
}

/**
 * Ghi lại từng bước của mô phỏng.
 *
 *   const r = recorder<State>(initial);
 *   r.step({ title, note, code: 'app.js:3' }, s => { s.cpu = 'P1'; });
 *   return r.frames;
 *
 * Hàm mutate được gọi trên bản nháp; sau đó state được clone sâu và lưu thành frame.
 */
export function recorder<S>(initial: S) {
  let state: S = structuredClone(initial);
  const frames: Frame<S>[] = [];

  return {
    frames,
    get state(): S {
      return state;
    },
    step(opts: StepOpts, mutate?: (s: S) => void) {
      if (mutate) mutate(state);
      frames.push({
        state: structuredClone(state),
        title: opts.title,
        note: opts.note,
        code: opts.code ? parseCodeRef(opts.code) : undefined,
        log: opts.log ? (Array.isArray(opts.log) ? opts.log : [opts.log]) : undefined,
      });
    },
  };
}

export function parseCodeRef(ref: string): { file: string; lines: number[]; anchors?: string[] } {
  const idx = ref.lastIndexOf(':');
  if (idx < 0) return { file: ref, lines: [] };
  const file = ref.slice(0, idx);
  const lines: number[] = [];
  const anchors: string[] = [];
  for (const part of ref.slice(idx + 1).split(',')) {
    if (part.startsWith('@')) {
      anchors.push(part.slice(1).trim());
      continue;
    }
    const [a, b] = part.split('-').map((n) => parseInt(n, 10));
    if (Number.isNaN(a)) continue;
    if (b === undefined || Number.isNaN(b)) lines.push(a);
    else for (let i = a; i <= b; i++) lines.push(i);
  }
  return anchors.length ? { file, lines, anchors } : { file, lines };
}

/** Helpers tạo log ngắn gọn. */
export const log = {
  app: (text: string): LogEntry => ({ kind: 'app', text }),
  os: (text: string): LogEntry => ({ kind: 'os', text }),
  net: (text: string): LogEntry => ({ kind: 'net', text }),
  warn: (text: string): LogEntry => ({ kind: 'warn', text }),
  ok: (text: string): LogEntry => ({ kind: 'ok', text }),
};
