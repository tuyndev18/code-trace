import type { ReactNode } from 'react';
import { href } from '../router';
import type { Lesson, Section } from '../engine/types';
import { SECTION_SHORT } from '../engine/types';
import { lastVisited, useProgress } from '../engine/progress';
import { useDueCount } from '../engine/me';
import { useAuth } from '../engine/auth';
import { CourseIcon, IconArrow, IconGrid, IconRoute, IconSparkle } from '../engine/Icons';
import { LESSONS, lessonById } from '../lessons';
import { COURSES, courseLessons, courseLevelRange, modulesOf, type Course } from '../lessons/courses';
import { PHASES, trackLessons } from '../lessons/track';
import { HeroDemo } from './HeroDemo';

export function ProgressBar({ value, total }: { value: number; total: number }) {
  return (
    <div className="pbar" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={value}>
      <i style={{ width: `${total ? (value / total) * 100 : 0}%` }} />
    </div>
  );
}

/** Bài nên học tiếp trong một khoá: bài đầu tiên chưa học (bỏ qua bài "sắp có"). */
export function nextInCourse(c: Course, done: Set<string>): Lesson | undefined {
  const ls = courseLessons(c.id).filter((l) => !l.draft);
  return ls.find((l) => !done.has(l.id)) ?? ls[0];
}

/* ---------------- Thẻ "Khám phá thêm": hình minh hoạ vẽ tay nhỏ ---------------- */
const ART: Record<string, ReactNode> = {
  'tcp-handshake': (
    <>
      <rect x="8" y="10" width="34" height="14" rx="3" />
      <rect x="98" y="10" width="34" height="14" rx="3" />
      <path d="M25 24v58M115 24v58" className="dash" />
      <path d="M25 34 113 46" />
      <path d="M115 52 27 64" />
      <path d="M25 72 113 82" />
      <text x="70" y="37">SYN</text>
      <text x="70" y="55">SYN-ACK</text>
      <text x="70" y="74">ACK</text>
    </>
  ),
  'process-scheduling': (
    <>
      <path d="M14 82h116M22 82V12" />
      <rect x="26" y="20" width="36" height="14" rx="2" />
      <rect x="62" y="40" width="24" height="14" rx="2" className="soft" />
      <rect x="86" y="20" width="18" height="14" rx="2" />
      <rect x="104" y="60" width="22" height="14" rx="2" className="soft" />
      <text x="44" y="30">P1</text>
      <text x="74" y="50">P2</text>
      <text x="95" y="30">P1</text>
      <text x="115" y="70">P3</text>
    </>
  ),
  mvcc: (
    <>
      <rect x="18" y="14" width="104" height="18" rx="3" />
      <rect x="18" y="38" width="104" height="18" rx="3" className="soft" />
      <rect x="18" y="62" width="104" height="18" rx="3" className="soft" />
      <text x="70" y="27">v3 · xmin 120</text>
      <text x="70" y="51">v2 · xmin 87</text>
      <text x="70" y="75">v1 · xmin 42</text>
    </>
  ),
  'consistent-hashing': (
    <>
      <circle cx="70" cy="48" r="32" />
      <circle cx="70" cy="16" r="5" className="fill" />
      <circle cx="98" cy="64" r="5" className="fill" />
      <circle cx="42" cy="64" r="5" className="fill" />
      <circle cx="96" cy="30" r="3" />
      <circle cx="50" cy="24" r="3" />
      <circle cx="72" cy="80" r="3" />
    </>
  ),
  kafka: (
    <>
      {[0, 1, 2].map((r) => (
        <g key={r}>
          {[0, 1, 2, 3, 4].map((c) => (
            <rect key={c} x={18 + c * 21} y={16 + r * 24} width="17" height="16" rx="2" className={c > 3 - r ? 'soft' : ''} />
          ))}
        </g>
      ))}
      <path d="M126 24h-8M126 48h-8M126 72h-8" />
    </>
  ),
  'request-journey': (
    <>
      {['URL', 'DNS', 'TCP', 'HTTP'].map((t, k) => (
        <g key={t}>
          <rect x={6 + k * 34} y="30" width="28" height="18" rx="3" />
          <text x={20 + k * 34} y="42">
            {t}
          </text>
          {k < 3 && <path d={`M${34 + k * 34} 39h6`} />}
        </g>
      ))}
      <rect x="20" y="62" width="100" height="16" rx="3" className="soft" />
      <text x="70" y="73">server · db · cache</text>
    </>
  ),
};
const FEATURED = Object.keys(ART);

function ExploreCard({ l }: { l: Lesson }) {
  return (
    <a href={href.lesson(l)} className={`explore-card sk sec-${l.section}`} title={l.summary}>
      <span className="explore-tag">{SECTION_SHORT[l.section]}</span>
      <svg viewBox="0 0 140 96" className="explore-art" aria-hidden>
        {ART[l.id]}
      </svg>
      <b>{l.short}</b>
    </a>
  );
}

export function Home() {
  const auth = useAuth();
  const done = useProgress();
  const due = useDueCount();
  const last = lastVisited();
  const lastLesson = last ? lessonById(last) : undefined;
  const track = trackLessons();
  const next = track.find((l) => !l.draft && !done.has(l.id));
  const ready = LESSONS.filter((l) => !l.draft).length;
  const demo = lessonById('load-balancing');
  const featured = FEATURED.map((id) => lessonById(id)).filter((l): l is Lesson => !!l);

  return (
    <>
      <section className="hero">
        <div className="hero-in">
          <h1>Hiểu hệ thống bằng mắt, không bằng trí nhớ.</h1>
          <p className="hero-sub">Đổi tham số, tua từng bước, và xem code, hình mô phỏng, log luôn khớp với nhau.</p>
          <div className="hero-cta">
            {demo && (
              <a className="btn is-primary is-lg" href={href.lesson(demo)}>
                Chạy thử Load balancing <IconArrow />
              </a>
            )}
            <a className="btn is-lg" href={href.path()}>
              Xem lộ trình học <IconSparkle />
            </a>
          </div>
          {(lastLesson || next) && (
            <a className="hero-continue" href={href.lesson((lastLesson ?? next)!)}>
              <span>{lastLesson ? 'Tiếp tục học' : 'Bắt đầu từ đây'}:</span> <b>{(lastLesson ?? next)!.title}</b> →
            </a>
          )}
          {due > 0 && (
            <a className="hero-continue hero-review" href={href.review()}>
              <span>🎯 Luyện tập:</span> <b>{due} câu đến hạn hôm nay</b> →
            </a>
          )}
        </div>
        <HeroDemo />
        <svg className="hero-rule" viewBox="0 0 440 12" aria-hidden>
          <path d="M2 8 C 120 3, 300 4, 438 6 M6 9 C 150 6, 290 7, 432 5" />
        </svg>
      </section>

      <section className="page" aria-label="Nền tảng và thuật toán"><div className="course-grid">
        <a className="course-card sk sec-runtime" href={href.foundations()}><span className="course-ic"><CourseIcon sec="runtime" /></span><h3>Foundations</h3><p>Nắm vững cách code thực thi: biến, bộ nhớ, vòng lặp, đệ quy và Big-O.</p><span className="course-meta">7 bài mô phỏng tương tác</span></a>
        <a className="course-card sk sec-dsa" href={href.algorithms()}><span className="course-ic"><CourseIcon sec="dsa" /></span><h3>Algorithms</h3><p>Khám phá cấu trúc dữ liệu và thuật toán bằng mô phỏng từng bước.</p><span className="course-meta">60 bài mô phỏng tương tác</span></a>
        </div>
      </section>

      {auth.status === 'user' && (
        <section className="home-personal sk" aria-label="Không gian cá nhân">
          <div><small>KHÔNG GIAN CỦA BẠN</small><h2>Học tiếp từ điều bạn đã làm được.</h2><p>Bản đồ kỹ năng, câu chuyện thực chiến và bằng chứng từ các lab được lưu cùng tài khoản.</p></div>
          <div className="home-personal-actions"><a className="btn is-primary" href={href.learn()}>Mở không gian cá nhân →</a><a className="btn" href={href.workshop()}>Vào Xưởng Backend</a></div>
        </section>
      )}

      <section className="explore">
        <div className="explore-head">
          <div>
            <h2>Khám phá thêm</h2>
            <p>Mạng · Hệ điều hành · Database · Hệ phân tán · DevOps</p>
          </div>
          <a href={href.library()} className="explore-more">
            <b>
              Tất cả chủ đề <IconArrow />
            </b>
            <small>{ready} bài mô phỏng</small>
          </a>
        </div>
        <div className="explore-grid">
          {featured.map((l) => (
            <ExploreCard key={l.id} l={l} />
          ))}
        </div>
      </section>

      <section className="ways">
        <h2>Hai cách học, cùng một kho bài</h2>
        <p className="ways-sub">Một bài học có thể nằm ở cả hai nơi. Tiến độ được tính chung, học ở đâu cũng được ghi nhận.</p>
        <div className="ways-grid">
          <a className="way sk" href={href.path()}>
            <span className="way-ic">
              <IconRoute />
            </span>
            <h3>Lộ trình học</h3>
            <p className="way-q">“Tôi muốn học từ đầu, theo thứ tự.”</p>
            <p>
              {PHASES.length} chặng từ Junior tới Senior. Mỗi chặng lấy vài bài cốt lõi từ nhiều chủ đề, kèm câu hỏi luyện tập và mini
              project.
            </p>
            <span className="way-link">
              Đi theo lộ trình <IconArrow />
            </span>
          </a>
          <a className="way sk" href={href.library()}>
            <span className="way-ic">
              <IconGrid />
            </span>
            <h3>Chủ đề</h3>
            <p className="way-q">“Tôi muốn học sâu hoặc tra cứu một mảng.”</p>
            <p>
              {COURSES.length} môn như Networking, Hệ điều hành, Database. Mỗi môn chứa toàn bộ bài của mảng đó, xếp theo chương.
            </p>
            <span className="way-link">
              Xem các chủ đề <IconArrow />
            </span>
          </a>
        </div>
      </section>
    </>
  );
}

/* ---------------- Trang "Tất cả chủ đề" ---------------- */
function CourseCard({ c }: { c: Course }) {
  const done = useProgress();
  const ls = courseLessons(c.id);
  const d = ls.filter((l) => done.has(l.id)).length;
  const ready = ls.filter((l) => !l.draft).length;
  const mods = modulesOf(c.id);
  return (
    <a href={href.course(c.id)} className={`course-card sk sec-${c.id}`}>
      <div className="course-card-top">
        <span className="course-ic">
          <CourseIcon sec={c.id as Section} size={20} />
        </span>
        <span className="course-level">{courseLevelRange(c.id)?.label}</span>
      </div>
      <h3>{c.title}</h3>
      <p>{c.tagline}</p>
      <div className="course-card-foot">
        <span className="course-meta">
          {mods.length} chương · {ls.length} bài
        </span>
        <ProgressBar value={d} total={ls.length} />
        <small>{d > 0 ? `Đã xem ${d}/${ls.length}` : ready < ls.length ? `${ready}/${ls.length} bài đã sẵn sàng` : 'Chưa bắt đầu'}</small>
      </div>
    </a>
  );
}

export function Library() {
  const courses = [...COURSES].sort((a, b) => a.order - b.order);
  return (
    <div className="page">
      <header className="page-head">
        <h1 className="page-title">Tất cả chủ đề</h1>
        <p className="page-sub">
          Mỗi chủ đề là một môn học đầy đủ, chia thành chương và bài. Phù hợp khi bạn muốn học sâu hoặc tra cứu một mảng.
        </p>
        <p className="page-note">
          Mới bắt đầu và chưa biết học gì trước? Đi theo <a href={href.path()}>Lộ trình học</a>: các bài đã được chọn và xếp sẵn theo thứ tự.
        </p>
      </header>
      <div className="course-grid">
        {courses.map((c) => (
          <CourseCard key={c.id} c={c} />
        ))}
      </div>
    </div>
  );
}
