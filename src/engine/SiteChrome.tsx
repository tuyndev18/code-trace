import { useEffect, useRef, useState } from 'react';
import { href, type Route } from '../router';
import { COURSES, courseLessons } from '../lessons/courses';
import { LESSONS } from '../lessons';
import { AccountButton } from './AccountButton';
import { CourseIcon, IconChallenge, IconPractice, IconChevron, IconGrid, IconLogo, IconMoon, IconRoute, IconSearch, IconSun } from './Icons';
import { openPalette, useTheme } from './theme';
import { useScrollLock } from './useScrollLock';

const SORTED = [...COURSES].sort((a, b) => a.order - b.order);

function menuPosition(trigger: HTMLButtonElement | null, preferredWidth: number) {
  if (!trigger) return undefined;
  const { left, bottom } = trigger.getBoundingClientRect();
  const viewportWidth = document.documentElement.clientWidth;
  const width = Math.min(preferredWidth, viewportWidth - 24);
  return {
    width,
    left: Math.max(12, Math.min(left, viewportWidth - width - 12)) - left,
    right: 'auto',
    transform: 'none',
    maxHeight: Math.max(0, window.innerHeight - bottom - 22),
  };
}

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
  const trigger = useRef<HTMLButtonElement>(null);
  useScrollLock(open, ref);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    const resize = () => setOpen(false);
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    window.addEventListener('resize', resize);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', esc);
      window.removeEventListener('resize', resize);
    };
  }, [open]);
  return (
    <div className="topics" ref={ref}>
      <button ref={trigger} className={`nav-link ${on || open ? 'is-on' : ''}`} onClick={() => setOpen((o) => !o)} aria-label="Chủ đề" title="Chủ đề" aria-expanded={open} aria-controls="topics-navigation">
        <IconGrid />
        <span>Chủ đề</span>
        <IconChevron />
      </button>
      {open && (
        <div id="topics-navigation" className="topics-pop sk" style={menuPosition(trigger.current, 720)} onClick={(e) => { if ((e.target as Element).closest('a')) setOpen(false); }}>
          <p className="topics-hint">Mỗi chủ đề là một môn học đầy đủ. Chọn khi muốn học sâu hoặc tra cứu một mảng.</p>
          <div className="topics-grid">
            {SORTED.map((c) => (
              <a key={c.id} href={href.course(c.id)} className={`topic-item sec-${c.id}`}>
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

function PracticeMenu({ route }: { route: Route }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useScrollLock(open, root);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    const resize = () => setOpen(false);
    document.addEventListener('mousedown', dismiss);
    document.addEventListener('keydown', escape);
    window.addEventListener('resize', resize);
    return () => {
      document.removeEventListener('mousedown', dismiss);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('resize', resize);
    };
  }, [open]);
  const active = ['practice', 'review', 'analysis', 'incidents', 'challenges', 'workshop'].includes(route.name);
  return <div className="topics" ref={root}>
    <button ref={trigger} className={`nav-link ${active || open ? 'is-on' : ''}`} onClick={() => setOpen((value) => !value)} aria-label="Luyện tập" aria-expanded={open} aria-controls="practice-navigation" title="Ôn tập kiến thức và thực hành Backend">
      <IconPractice /><span>Luyện tập</span><IconChevron />
    </button>
    {open && <div id="practice-navigation" className="topics-pop sk sec-dsa" style={menuPosition(trigger.current, 640)} onClick={(e) => { if ((e.target as Element).closest('a')) setOpen(false); }}>
      <div className="topics-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))' }}>
        <section aria-labelledby="practice-knowledge">
          <h3 id="practice-knowledge" className="topics-hint">Ôn tập kiến thức</h3>
          <a className="topic-item" href={href.practice()} aria-current={route.name === 'practice' ? 'page' : undefined}><span className="topic-ic"><IconPractice /></span><span className="topic-text"><b>Luyện tập & quiz</b><small>Câu hỏi và tình huống ngắn</small></span></a>
          <a className="topic-item" href={href.review()} aria-current={route.name === 'review' ? 'page' : undefined}><span className="topic-ic"><IconRoute /></span><span className="topic-text"><b>Ôn tập đến hạn</b><small>Ôn lại bài theo lịch ghi nhớ</small></span></a>
          <a className="topic-item" href={href.analysis()} aria-current={route.name === 'analysis' ? 'page' : undefined}><span className="topic-ic"><CourseIcon sec="design" /></span><span className="topic-text"><b>Phân tích Backend</b><small>Vẽ luồng và kiểm tra cách giải</small></span></a>
        </section>
        <section aria-labelledby="practice-backend">
          <h3 id="practice-backend" className="topics-hint">Thực hành Backend</h3>
          <a className="topic-item" href={href.challenges()} aria-current={route.name === 'challenges' ? 'page' : undefined}><span className="topic-ic"><IconChallenge /></span><span className="topic-text"><b>Thử thách sửa hệ thống</b><small>Tìm lỗi, thử sửa, xem kết quả</small></span></a>
          <a className="topic-item" href={href.workshop()} aria-current={route.name === 'workshop' ? 'page' : undefined}><span className="topic-ic"><IconGrid /></span><span className="topic-text"><b>Xưởng Backend</b><small>Làm lab và lưu kết quả</small></span></a>
          <a className="topic-item" href={href.incidents()} aria-current={route.name === 'incidents' ? 'page' : undefined}><span className="topic-ic"><IconSearch /></span><span className="topic-text"><b>Điều tra sự cố</b><small>Đọc log và tìm nguyên nhân</small></span></a>
        </section>
      </div>
    </div>}
  </div>;
}

/** Thanh trên cùng của các trang ngoài bài học. */
export function SiteHeader({ route }: { route: Route }) {
  return (
    <header className="site-header">
      <div className="site-header-in">
        <Brand />
        <nav className="site-nav" aria-label="Chính">
          <a href={href.foundations()} className={`nav-link ${route.name === 'curriculum' && route.track === 'foundations' ? 'is-on' : ''}`} aria-label="Foundations" title="Foundations — Nền tảng lập trình" aria-current={route.name === 'curriculum' && route.track === 'foundations' ? 'page' : undefined}><CourseIcon sec="runtime" /><span>Foundations</span></a>
          <a href={href.algorithms()} className={`nav-link ${route.name === 'curriculum' && route.track === 'algorithms' ? 'is-on' : ''}`} aria-label="Algorithms" title="Algorithms — Thuật toán trực quan" aria-current={route.name === 'curriculum' && route.track === 'algorithms' ? 'page' : undefined}><CourseIcon sec="dsa" /><span>Algorithms</span></a>
          <a href={href.path()} className={`nav-link ${route.name === 'path' ? 'is-on' : ''}`} aria-label="Lộ trình học" title="Học theo thứ tự, từ Fresher tới Senior">
            <IconRoute />
            <span>Lộ trình học</span>
          </a>
          <TopicsMenu on={route.name === 'library' || route.name === 'course'} />
          <PracticeMenu route={route} />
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
          <a href={href.foundations()}>Foundations — Nền tảng lập trình</a>
          <a href={href.algorithms()}>Algorithms — Thuật toán trực quan</a>
          <button onClick={openPalette}>
            <IconSearch /> Tìm bài học
          </button>
          <a href={href.me()}>Hồ sơ học tập</a>
          <a href={href.learn()}>Không gian cá nhân</a>
          <a href={href.learn('stories')}>Chuỗi nhiệm vụ theo câu chuyện</a>
          <a href={href.workshop()}>Xưởng Backend</a>
          <a href={href.practice()}>Luyện tập & quiz</a>
          <a href={href.analysis()}>Phân tích Backend & biểu đồ</a>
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
