import { useEffect, useRef, useState } from 'react';
import { href, type Route } from '../router';
import { COURSES, courseLessons } from '../lessons/courses';
import { LESSONS } from '../lessons';
import { AccountButton } from './AccountButton';
import { CourseIcon, IconChallenge, IconPractice, IconChevron, IconGrid, IconLogo, IconMoon, IconRoute, IconSearch, IconSun } from './Icons';
import { openPalette, useTheme } from './theme';

const SORTED = [...COURSES].sort((a, b) => a.order - b.order);

export function Brand() {
  return (
    <a href={href.home()} className="brand">
      <IconLogo />
      <span>CodeTrace</span>
    </a>
  );
}

export function ThemeButton({ className = 'ghost-btn' }: { className?: string }) {
  const [theme, setTheme] = useTheme();
  return (
    <button
      className={className}
      onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
      aria-label="Đổi giao diện sáng/tối"
      title="Đổi giao diện sáng/tối"
    >
      {theme === 'dark' ? <IconSun /> : <IconMoon />}
    </button>
  );
}

/** Menu "Chủ đề": mọi môn học, mỗi môn là một bộ bài đầy đủ để tra cứu hoặc học sâu. */
function TopicsMenu({ on }: { on: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);
  return (
    <div className="topics" ref={ref}>
      <button className={`nav-link ${on || open ? 'is-on' : ''}`} onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="true">
        <IconGrid />
        <span>Chủ đề</span>
        <IconChevron />
      </button>
      {open && (
        <div className="topics-pop sk" role="menu" onClick={() => setOpen(false)}>
          <p className="topics-hint">Mỗi chủ đề là một môn học đầy đủ. Chọn khi muốn học sâu hoặc tra cứu một mảng.</p>
          <div className="topics-grid">
            {SORTED.map((c) => (
              <a key={c.id} role="menuitem" href={href.course(c.id)} className={`topic-item sec-${c.id}`}>
                <span className="topic-ic">
                  <CourseIcon sec={c.id} />
                </span>
                <span className="topic-text">
                  <b>{c.title}</b>
                  <small>
                    {courseLessons(c.id).length} bài · {c.tagline}
                  </small>
                </span>
              </a>
            ))}
          </div>
          <a className="topics-all" href={href.library()}>
            Xem tất cả chủ đề →
          </a>
        </div>
      )}
    </div>
  );
}

/** Thanh trên cùng của các trang ngoài bài học. */
export function SiteHeader({ route }: { route: Route }) {
  return (
    <header className="site-header">
      <div className="site-header-in">
        <Brand />
        <nav className="site-nav" aria-label="Chính">
          <a href={href.path()} className={`nav-link ${route.name === 'path' ? 'is-on' : ''}`} title="Học theo thứ tự, từ Junior tới Senior">
            <IconRoute />
            <span>Lộ trình học</span>
          </a>
          <TopicsMenu on={route.name === 'library' || route.name === 'course'} />
          <a href={href.practice()} className={`nav-link ${route.name === 'practice' || route.name === 'review' ? 'is-on' : ''}`} title="Quiz và tình huống thực tế độc lập"><IconPractice /><span>Luyện tập</span></a>
          <a href={href.challenges()} className={`nav-link ${route.name === 'challenges' ? 'is-on' : ''}`} aria-label="Thử thách sửa hệ thống" title="Thử thách sửa hệ thống"><IconChallenge /><span>Thử thách</span></a>
          <button className="nav-link nav-search" onClick={openPalette} aria-label="Tìm bài học">
            <IconSearch />
            <span>Tìm bài</span>
            <kbd>Ctrl K</kbd>
          </button>
        </nav>
        <div className="site-actions">
          <ThemeButton />
          <AccountButton />
        </div>
      </div>
    </header>
  );
}

export function SiteFooter() {
  const ready = LESSONS.filter((l) => !l.draft).length;
  const half = Math.ceil(SORTED.length / 2);
  return (
    <footer className="site-footer">
      <div className="site-footer-in">
        <div className="foot-brand">
          <Brand />
          <p>Hiểu mạng, hệ điều hành, database và hệ phân tán qua {ready} mô phỏng vẽ tay chạy từng bước.</p>
        </div>
        <div className="foot-col">
          <h4>Học tập</h4>
          <a href={href.path()}>
            <IconRoute /> Lộ trình học
          </a>
          <a href={href.library()}>
            <IconGrid /> Tất cả chủ đề
          </a>
          <button onClick={openPalette}>
            <IconSearch /> Tìm bài học
          </button>
          <a href={href.me()}>Hồ sơ học tập</a>
          <a href={href.practice()}>Phòng luyện tập & quiz</a>
          <a href={href.review()}>Ôn tập đến hạn</a>
          <a href={href.challenges()}>Thử thách sửa hệ thống</a>
        </div>
        <div className="foot-col">
          <h4>Chủ đề</h4>
          {SORTED.slice(0, half).map((c) => (
            <a key={c.id} href={href.course(c.id)}>
              <CourseIcon sec={c.id} size={16} /> {c.title}
            </a>
          ))}
        </div>
        <div className="foot-col">
          <h4>Nâng cao</h4>
          {SORTED.slice(half).map((c) => (
            <a key={c.id} href={href.course(c.id)}>
              <CourseIcon sec={c.id} size={16} /> {c.title}
            </a>
          ))}
        </div>
      </div>
    </footer>
  );
}
