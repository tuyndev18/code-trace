import { href, navigate } from '../router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useScrollLock } from './useScrollLock';
import { LESSONS } from '../lessons';
import { SECTION_SHORT } from './types';
import { LAB_LESSONS, labHref } from '../curriculum';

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
  const panelRef = useRef<HTMLDivElement>(null);
  useScrollLock(open, panelRef);

  const results = useMemo(() => {
    const terms = fold(q).split(/\s+/).filter(Boolean);
    const scored = LESSONS.map((l) => {
      const hay = fold(`${l.title} ${l.short} ${l.summary} ${SECTION_SHORT[l.section]}`);
      const title = fold(`${l.title} ${l.short}`);
      if (!terms.every((t) => hay.includes(t))) return null;
      const score = terms.reduce((a, t) => a + (title.includes(t) ? 2 : 1), 0) + (l.draft ? 0 : 0.5);
      return { id: l.id, title: l.title, section: l.section, draft: l.draft, order: l.order, path: href.lesson(l), score };
    }).filter((row): row is NonNullable<typeof row> => Boolean(row));
    for (const lesson of LAB_LESSONS) {
      const title = fold(`${lesson.title} ${lesson.subtitle}`);
      const hay = fold(`${title} ${lesson.summary} ${lesson.tags.join(' ')} ${lesson.track}`);
      if (terms.every(term => hay.includes(term))) scored.push({ id: `curriculum-${lesson.track}-${lesson.id}`, title: lesson.title, section: lesson.track === 'algorithms' ? 'dsa' : 'runtime', draft: false, order: -2, path: labHref(lesson.track, lesson), score: terms.reduce((total, term) => total + (title.includes(term) ? 2 : 1), 0) + 0.5 });
    }
    for (const [track, title, search] of [['foundations', 'Foundations — Nền tảng lập trình', 'foundations nen tang lap trinh'], ['algorithms', 'Algorithms — Thuật toán trực quan', 'algorithms thuat toan cau truc du lieu']] as const) {
      if (terms.every(term => fold(search).includes(term))) scored.push({ id: `curriculum-${track}`, title, section: track === 'algorithms' ? 'dsa' : 'runtime', draft: false, order: -3, path: labHref(track), score: terms.length * 2 + 0.75 });
    }
    const analysis = fold('Phân tích Backend UML biểu đồ tuần tự sequence use case use-case usecase state machine state-machine statemachine activity nghiệp vụ phân quyền nhánh lỗi');
    if (terms.every((term) => analysis.includes(term))) scored.push({
      id: 'analysis-lab', title: 'Phân tích Backend & biểu đồ', section: 'design', draft: false,
      order: -1, path: href.analysis(), score: terms.length ? terms.length * 2 : 0.75,
    });
    return scored.sort((a, b) => b.score - a.score || a.order - b.order).slice(0, 40);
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
  const go = (path: string) => {
    navigate(path);
    onClose();
  };

  return (
    <div className="palette-backdrop" onMouseDown={onClose}>
      <div ref={panelRef} className="palette" role="dialog" aria-label="Tìm bài học" onMouseDown={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          className="palette-input"
          placeholder="Tìm bài hoặc tính năng… (tcp, dinh tuyen, bieu do)"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose();
            else if (e.key === 'ArrowDown') {
              e.preventDefault();
              setSel((s) => Math.min(Math.max(0, results.length - 1), s + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setSel((s) => Math.max(0, s - 1));
            } else if (e.key === 'Enter' && results[sel]) go(results[sel].path);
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
              onClick={() => go(l.path)}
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
