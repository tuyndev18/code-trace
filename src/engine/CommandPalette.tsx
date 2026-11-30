import { href, navigate } from '../router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { LESSONS } from '../lessons';
import { SECTION_SHORT } from './types';

/** Bỏ dấu tiếng Việt để tìm "dinh tuyen" ra "Định tuyến". */
export function fold(s: string) {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();
}

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const results = useMemo(() => {
    const terms = fold(q).split(/\s+/).filter(Boolean);
    const scored = LESSONS.map((l) => {
      const hay = fold(`${l.title} ${l.short} ${l.summary} ${SECTION_SHORT[l.section]}`);
      const title = fold(`${l.title} ${l.short}`);
      if (!terms.every((t) => hay.includes(t))) return null;
      const score = terms.reduce((a, t) => a + (title.includes(t) ? 2 : 1), 0) + (l.draft ? 0 : 0.5);
      return { l, score };
    }).filter(Boolean) as { l: (typeof LESSONS)[number]; score: number }[];
    return scored.sort((a, b) => b.score - a.score || a.l.order - b.l.order).slice(0, 40).map((x) => x.l);
  }, [q]);

  useEffect(() => {
    if (open) {
      setQ('');
      setSel(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);
  useEffect(() => setSel(0), [q]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-i="${sel}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  if (!open) return null;
  const go = (id: string) => {
    const l = LESSONS.find((x) => x.id === id);
    if (l) navigate(href.lesson(l));
    onClose();
  };

  return (
    <div className="palette-backdrop" onMouseDown={onClose}>
      <div className="palette" role="dialog" aria-label="Tìm bài học" onMouseDown={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          className="palette-input"
          placeholder="Tìm bài học… (gõ không dấu cũng được: tcp, nat, dinh tuyen)"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose();
            else if (e.key === 'ArrowDown') {
              e.preventDefault();
              setSel((s) => Math.min(results.length - 1, s + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setSel((s) => Math.max(0, s - 1));
            } else if (e.key === 'Enter' && results[sel]) go(results[sel].id);
          }}
        />
        <div className="palette-list" ref={listRef}>
          {results.length === 0 && <div className="palette-empty">Không tìm thấy bài nào.</div>}
          {results.map((l, i) => (
            <button
              key={l.id}
              data-i={i}
              className={`palette-item ${i === sel ? 'is-sel' : ''}`}
              onMouseEnter={() => setSel(i)}
              onClick={() => go(l.id)}
            >
              <span className={`nav-dot sec-${l.section}`} />
              <span className="palette-title">{l.title}</span>
              {l.draft && <span className="badge-soon">Sắp có</span>}
              <span className="palette-sec">{SECTION_SHORT[l.section]}</span>
            </button>
          ))}
        </div>
        <div className="palette-foot">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> chọn
          </span>
          <span>
            <kbd>Enter</kbd> mở
          </span>
          <span>
            <kbd>Esc</kbd> đóng
          </span>
        </div>
      </div>
    </div>
  );
}
