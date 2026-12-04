import { href } from '../router';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { CodePanel } from './CodePanel';
import {
  CourseIcon,
  IconBook,
  IconCheck,
  IconCode,
  IconEnd,
  IconHome,
  IconInfo,
  IconList,
  IconNext,
  IconPause,
  IconPlay,
  IconPlayLine,
  IconPrev,
  IconReset,
  IconRoute,
  IconSearch,
  IconSliders,
} from './Icons';
import type { Frame, InputDef, InputValues, Lesson, LogEntry } from './types';
import { SPEEDS, usePlayer, type Player } from './usePlayer';
import { useWorkspaceSplit } from './useWorkspaceSplit';
import { useScrollLock } from './useScrollLock';
import { markDone, markVisited, useProgress } from './progress';
import { COURSES, courseLessons, courseOf, minutesOf, modulesOf } from '../lessons/courses';
import { phaseOfLesson } from '../lessons/track';
import { BookmarkButton, NotesButton } from './LessonExtras';
import { LessonPractice } from './LessonPractice';
import { lessonItems } from '../practice';
import { useMastered } from './mastery';
import { useStudyTimer } from './studyTimer';
import { AccountButton } from './AccountButton';
import { ThemeButton } from './SiteChrome';
import { openPalette } from './theme';
import { OptionalContextTutor } from './OptionalContextTutor';

type SideTab = 'code' | 'inputs' | 'log' | 'hint';
type Part = 'overview' | 'sim' | 'lecture' | 'summary';

const PARTS: { key: Part; label: string; hint: string; icon: ReactNode }[] = [
  { key: 'overview', label: 'Tổng quan', hint: 'Mục tiêu & kiến thức cần có', icon: <IconInfo /> },
  { key: 'sim', label: 'Mô phỏng', hint: 'Chạy từng bước', icon: <IconPlayLine /> },
  { key: 'lecture', label: 'Bài giảng', hint: 'Đọc giải thích chi tiết', icon: <IconBook /> },
  { key: 'summary', label: 'Tổng kết', hint: 'Luyện tập & hoàn thành', icon: <IconCheck /> },
];

const SORTED_COURSES = [...COURSES].sort((a, b) => a.order - b.order);

/** Rail bên trái: về trang chủ, nhảy giữa các chủ đề, lộ trình; tìm kiếm, giao diện, tài khoản ở đáy. */
function Rail({ current }: { current: string }) {
  return (
    <nav className="rail" aria-label="Điều hướng học tập">
      <a href={href.home()} className="rail-btn" data-tip="Trang chủ" aria-label="Trang chủ">
        <IconHome />
      </a>
      <span className="rail-sep" />
        <a href={href.foundations()} className={`rail-btn sec-runtime ${current === 'foundations' ? 'is-on' : ''}`} data-tip="Foundations — Nền tảng lập trình" aria-label="Foundations"><CourseIcon sec="runtime" /></a>
        <a href={href.algorithms()} className={`rail-btn sec-dsa ${current === 'algorithms' ? 'is-on' : ''}`} data-tip="Algorithms — Thuật toán" aria-label="Algorithms"><CourseIcon sec="dsa" /></a>
      <span className="rail-sep" />
      <div className="rail-scroll">
        {SORTED_COURSES.map((c) => (
          <a
            key={c.id}
            href={href.course(c.id)}
            className={`rail-btn sec-${c.id} ${c.id === current ? 'is-on' : ''}`}
            data-tip={c.title}
            aria-label={c.title}
            aria-current={c.id === current ? 'true' : undefined}
          >
            <CourseIcon sec={c.id} />
          </a>
        ))}
      </div>
      <span className="rail-sep" />
      <a href={href.path()} className="rail-btn" data-tip="Lộ trình học" aria-label="Lộ trình học">
        <IconRoute />
      </a>
      <div className="rail-foot">
        <button className="rail-btn" onClick={openPalette} data-tip="Tìm bài (Ctrl K)" aria-label="Tìm bài học">
          <IconSearch />
        </button>
        <ThemeButton className="rail-btn" />
        <AccountButton />
      </div>
    </nav>
  );
}

/**
 * Mục lục gọn trong thanh dưới: "Chương · bài hiện tại" ở giữa, hai nút sang bài trước/sau.
 * Bấm vào giữa thì danh sách bài của chủ đề bật lên phía trên, thay cho cột mục lục dọc.
 */
function LessonPicker({ lesson }: { lesson: Lesson }) {
  const done = useProgress();
  const mastered = useMastered();
  const course = courseOf(lesson.section);
  const mods = modulesOf(lesson.section);
  const list = courseLessons(lesson.section);
  const pos = list.findIndex((l) => l.id === lesson.id);
  const prev = list[pos - 1];
  const next = list[pos + 1];
  const modIdx = mods.findIndex((m) => m.lessons.some((l) => l.id === lesson.id));
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const curRef = useRef<HTMLAnchorElement>(null);
  useScrollLock(open, ref);
  const doneCount = list.filter((l) => done.has(l.id)).length;

  useEffect(() => {
    if (!open) return;
    // Cuộn danh sách tới bài hiện tại (chỉ cuộn trong khung, không kéo cả trang)
    const cur = curRef.current;
    const pop = cur?.closest<HTMLElement>('.lp-pop');
    if (cur && pop) pop.scrollTop = cur.offsetTop - pop.clientHeight / 2;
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
    <div className="lp" ref={ref}>
      {prev ? (
        <a className="lp-arrow" href={href.lesson(prev)} title={`Bài trước: ${prev.title}`} aria-label="Bài trước">
          ‹
        </a>
      ) : (
        <span className="lp-arrow is-off" aria-hidden>
          ‹
        </span>
      )}
      <button className="lp-cur" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="dialog" title="Mục lục chủ đề">
        <IconList />
        {modIdx >= 0 && <span className="lp-mod-n">Chương {modIdx + 1}</span>}
        <b>{lesson.short}</b>
        <small>
          {pos + 1}/{list.length}
        </small>
        <span className={`lp-caret ${open ? 'is-open' : ''}`} aria-hidden />
      </button>
      {next ? (
        <a className="lp-arrow" href={href.lesson(next)} title={`Bài sau: ${next.title}`} aria-label="Bài sau">
          ›
        </a>
      ) : (
        <span className="lp-arrow is-off" aria-hidden>
          ›
        </span>
      )}

      {open && (
        <div className="lp-pop sk" role="dialog" aria-label="Mục lục chủ đề">
          <a className={`lp-course sec-${course.id}`} href={href.course(course.id)}>
            <span className="lp-course-ic">
              <CourseIcon sec={course.id} />
            </span>
            <span>
              <b>{course.title}</b>
              <small>
                {doneCount}/{list.length} bài đã xem · xem bản đồ chủ đề →
              </small>
            </span>
          </a>
          <nav className="lp-mods">
            {mods.map((m, i) => (
              <details key={m.key} open={i === modIdx} className="lp-mod">
                <summary>
                  <span>{m.title}</span>
                  <small>
                    {m.lessons.filter((l) => done.has(l.id)).length}/{m.lessons.length}
                  </small>
                </summary>
                <ol>
                  {m.lessons.map((l) => (
                    <li key={l.id}>
                      <a
                        ref={l.id === lesson.id ? curRef : undefined}
                        href={href.lesson(l)}
                        className={`lp-link ${l.id === lesson.id ? 'is-on' : ''} ${l.draft ? 'is-draft' : ''}`}
                        aria-current={l.id === lesson.id ? 'page' : undefined}
                        title={l.title}
                      >
                        <span className="lp-title">{l.short}</span>
                        {mastered.has(l.id) ? <span className="lp-done is-mastered" title="Đã nắm: làm đúng mọi câu luyện tập">★</span> : done.has(l.id) ? <span className="lp-done" title="Đã xem hết mô phỏng">✓</span> : l.draft ? <span className="lp-soon">soạn</span> : null}
                      </a>
                    </li>
                  ))}
                </ol>
              </details>
            ))}
          </nav>
        </div>
      )}
    </div>
  );
}

/**
 * Trang bài học theo cấu trúc một buổi học:
 *   1. Tổng quan   2. Mô phỏng   3. Bài giảng   4. Tổng kết
 * Bố cục: rail chủ đề | vùng học (thanh trên: breadcrumb + 4 tab; thanh dưới: chuyển phần + mục lục gọn).
 */
export function LessonPage({ lesson }: { lesson: Lesson }) {
  const done = useProgress();
  const mastered = useMastered();
  const course = courseOf(lesson.section);
  const mods = modulesOf(lesson.section);
  const list = courseLessons(lesson.section);
  const pos = list.findIndex((l) => l.id === lesson.id);
  const prevLesson = list[pos - 1];
  const nextLesson = list[pos + 1];
  const mod = mods.find((m) => m.lessons.some((l) => l.id === lesson.id));
  const phase = phaseOfLesson(lesson.id);
  const [part, setPart] = useState<Part>('overview');
  const [simVisited, setSimVisited] = useState(false);
  const [simulationFrames, setSimulationFrames] = useState<Frame<unknown>[] | null>(null);
  const partIdx = PARTS.findIndex((p) => p.key === part);

  useEffect(() => markVisited(lesson.id), [lesson.id]);
  useStudyTimer(lesson.id);
  useEffect(() => {
    if (part === 'sim') setSimVisited(true);
    window.scrollTo({ top: 0 });
  }, [part]);

  const go = (p: Part) => setPart(p);
  const defaultFrames = useMemo(() => (lesson.draft ? [] : lesson.build(lesson.defaults ?? {})), [lesson]);

  const crumbs = (
    <nav className="ltop-crumbs" aria-label="Vị trí">
      <a href={href.course(course.id)}>{course.title}</a>
      {mod && (
        <>
          <span className="sep">›</span>
          <span className="crumb-mod">{mod.title}</span>
        </>
      )}
      <span className="sep">›</span>
      <h1 className="crumb-title">{lesson.title}</h1>
      {mastered.has(lesson.id) ? (
        <span className="badge-done is-mastered" title="Đã nắm: làm đúng mọi câu luyện tập của bài">
          ★ đã nắm
        </span>
      ) : done.has(lesson.id) ? (
        <span className="badge-done" title="Đã xem hết mô phỏng. Làm đúng các câu luyện tập cuối bài để thành “đã nắm”.">
          ✓ đã xem
        </span>
      ) : null}
    </nav>
  );

  const shell = (top: ReactNode, body: ReactNode, left: ReactNode, right: ReactNode) => (
    <div className={`ls ${part === 'sim' ? 'is-simulation' : ''}`}>
      <Rail current={lesson.section} />
      <div className="lmain">
        <header className="ltop">
          {crumbs}
          {top}
        </header>
        <div className="lbody">{body}</div>
        <footer className="part-nav">
          <div className="part-nav-side">{left}</div>
          <LessonPicker lesson={lesson} />
          <div className="part-nav-side is-right">{right}</div>
        </footer>
      </div>
    </div>
  );

  if (lesson.draft) {
    const nextReady = list.slice(pos + 1).find((l) => !l.draft);
    return shell(
      null,
      <section className="draft-card sk">
        <h2>Bài này đang được soạn</h2>
        <p>{lesson.summary}</p>
        {nextReady && (
          <a className="btn is-primary" href={href.lesson(nextReady)}>
            Tới bài sẵn sàng tiếp theo →
          </a>
        )}
      </section>,
      null,
      null,
    );
  }

  return shell(
    <>
      <nav className="seg ltop-parts" aria-label="Các phần của bài học">
        {PARTS.map((p, i) => (
          <button
            key={p.key}
            className={`part-step ${p.key === part ? 'is-on' : ''} ${i < partIdx ? 'is-past' : ''}`}
            onClick={() => go(p.key)}
            aria-current={p.key === part ? 'step' : undefined}
            title={p.hint}
          >
            {p.icon}
            <span>{p.label}</span>
          </button>
        ))}
      </nav>
      <div className="ltop-tools">
        <BookmarkButton lessonId={lesson.id} />
        <NotesButton lessonId={lesson.id} lessonTitle={lesson.title} />
      </div>
    </>,
    <div className="part-body">
      {part === 'overview' && (
        <Overview lesson={lesson} frames={defaultFrames} prevLessons={list.slice(Math.max(0, pos - 2), pos)} phase={phase} onStart={() => go('sim')} />
      )}
      {/* Giữ mô phỏng sống khi chuyển phần để không mất bước đang xem */}
      {simVisited && (
        <div className="simulation-pane" hidden={part !== 'sim'}>
          <Simulation lesson={lesson} onFinish={() => go('lecture')} active={part === 'sim'} onFramesChange={setSimulationFrames} />
        </div>
      )}
      {part === 'lecture' && <Lecture lesson={lesson} />}
      {part === 'summary' && <Summary lesson={lesson} frames={simulationFrames ?? defaultFrames} phase={phase} nextLesson={nextLesson} done={done.has(lesson.id)} />}
      {part !== 'sim' && <OptionalContextTutor lesson={lesson} frameIndex={part === 'summary' ? Math.max(0, defaultFrames.length - 1) : 0} inputs={lesson.defaults ?? {}} />}
    </div>,
    partIdx > 0 ? (
      <button className="btn" onClick={() => go(PARTS[partIdx - 1].key)}>
        ← <span className="pn-label">{PARTS[partIdx - 1].label}</span>
      </button>
    ) : prevLesson ? (
      <a className="btn" href={href.lesson(prevLesson)} title={prevLesson.title}>
        ← <span className="pn-label">Bài trước</span>
      </a>
    ) : null,
    partIdx < PARTS.length - 1 ? (
      <button className="btn is-primary" onClick={() => go(PARTS[partIdx + 1].key)}>
        <span className="pn-label">{PARTS[partIdx + 1].label}</span> →
      </button>
    ) : nextLesson ? (
      <a className="btn is-primary" href={href.lesson(nextLesson)} onClick={() => markDone(lesson.id)} title={nextLesson.title}>
        <span className="pn-label">Hoàn thành & học tiếp</span> →
      </a>
    ) : (
      <a className="btn is-primary" href={href.path()} onClick={() => markDone(lesson.id)}>
        <span className="pn-label">Hoàn thành chủ đề</span> 🎉
      </a>
    ),
  );
}

type PhaseT = ReturnType<typeof phaseOfLesson>;

function Overview({
  lesson,
  frames,
  prevLessons,
  phase,
  onStart,
}: {
  lesson: Lesson;
  frames: Frame<unknown>[];
  prevLessons: Lesson[];
  phase: PhaseT;
  onStart: () => void;
}) {
  // "Trong mô phỏng bạn sẽ thấy": chọn đều 5 tiêu đề bước làm dàn ý
  const outline = useMemo(() => {
    const n = frames.length;
    if (n <= 5) return frames.map((f) => f.title);
    return Array.from({ length: 5 }, (_, i) => frames[Math.round((i * (n - 1)) / 4)].title);
  }, [frames]);
  return (
    <div className="overview">
      <section className="ov-main">
        <div className="ov-goal">
          <h2>Mục tiêu bài học</h2>
          <p>{lesson.summary}</p>
        </div>
        <div className="ov-block">
          <h3>Trong mô phỏng bạn sẽ thấy</h3>
          <ol className="ov-outline">
            {outline.map((t, i) => (
              <li key={i}>{t}</li>
            ))}
          </ol>
        </div>
        {lessonItems(lesson.id).length > 0 && (
          <div className="ov-block">
            <h3>Sau bài này, bạn trả lời được</h3>
            <ul className="ov-questions">
              {lessonItems(lesson.id)
                .slice(0, 3)
                .map((it) => (
                  <li key={it.id}>{it.prompt.split('\n')[0]}</li>
                ))}
            </ul>
          </div>
        )}
        <button className="btn is-primary is-lg" onClick={onStart}>
          Bắt đầu mô phỏng →
        </button>
      </section>
      <aside className="ov-side">
        <dl className="ov-facts">
          <div>
            <dt>Thời lượng</dt>
            <dd>~{minutesOf(lesson)} phút</dd>
          </div>
          <div>
            <dt>Mô phỏng</dt>
            <dd>{frames.length} bước</dd>
          </div>
          {lesson.level && (
            <div>
              <dt>Cấp độ</dt>
              <dd>
                <span className={`level-badge lvl-${lesson.level.toLowerCase()}`}>{lesson.level}</span>
              </dd>
            </div>
          )}
          {phase && (
            <div>
              <dt>Lộ trình</dt>
              <dd>
                <a href={href.path()}>
                  Chặng {phase.n}: {phase.title}
                </a>
              </dd>
            </div>
          )}
        </dl>
        {prevLessons.length > 0 && (
          <div className="ov-prereq">
            <h3>Nên học trước</h3>
            <ul>
              {prevLessons.map((l) => (
                <li key={l.id}>
                  <a href={href.lesson(l)}>{l.title}</a>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="ov-how">
          <h3>Cách học</h3>
          <p>
            Bấm <b>Bước tiếp</b> (hoặc phím <kbd>→</kbd>) và đọc lời giải thích bên phải. Xem dòng code đang chạy ở tab <b>Code</b>, đổi
            tham số ở tab <b>Thử nghiệm</b> rồi chạy lại để so sánh.
          </p>
        </div>
      </aside>
    </div>
  );
}

/** Bài giảng: nội dung đọc trong cột vừa tầm mắt + mục lục tự sinh từ các tiêu đề. */
function Lecture({ lesson }: { lesson: Lesson }) {
  const ref = useRef<HTMLElement>(null);
  const [toc, setToc] = useState<{ id: string; text: string; level: number }[]>([]);
  const [active, setActive] = useState('');
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const hs = [...root.querySelectorAll<HTMLHeadingElement>('h2, h3')];
    hs.forEach((h, i) => (h.id = `sec-${i}`));
    setToc(hs.map((h, i) => ({ id: `sec-${i}`, text: h.textContent ?? '', level: h.tagName === 'H2' ? 2 : 3 })));
    const io = new IntersectionObserver(
      (es) => {
        const vis = es.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (vis) setActive(vis.target.id);
      },
      { rootMargin: '-80px 0px -70% 0px' },
    );
    hs.forEach((h) => io.observe(h));
    return () => io.disconnect();
  }, [lesson]);
  return (
    <div className="lecture">
      <article className="prose lecture-body" ref={ref}>
        <lesson.Explain />
      </article>
      {toc.length > 2 && (
        <nav className="lecture-toc" aria-label="Mục lục bài giảng">
          <b>Trong bài này</b>
          {toc.map((t) => (
            <a
              key={t.id}
              href={`#${t.id}`}
              className={`toc-l${t.level} ${active === t.id ? 'is-on' : ''}`}
              onClick={(e) => {
                e.preventDefault(); // hash dùng cho định tuyến
                document.getElementById(t.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }}
            >
              {t.text}
            </a>
          ))}
        </nav>
      )}
    </div>
  );
}

/** Tổng kết: bước tổng kết của mô phỏng + câu hỏi luyện tập + hoàn thành. */
function Summary({
  lesson,
  frames,
  phase,
  nextLesson,
  done,
}: {
  lesson: Lesson;
  frames: Frame<unknown>[];
  phase: PhaseT;
  nextLesson?: Lesson;
  done: boolean;
}) {
  const last = frames[frames.length - 1];
  return (
    <div className="summary">
      <section className="sum-card">
        <h2>Điểm chính cần nhớ</h2>
        {last && (
          <div className="sum-takeaway">
            <h3>{last.title}</h3>
            <div className="note-body">{last.note}</div>
          </div>
        )}
      </section>
      <LessonPractice lessonId={lesson.id} phase={phase} />
      <section className="sum-card sum-finish">
        {done ? (
          <p>
            <span className="badge-done">✓ Đã xem</span> Bạn đã xem hết bài này. Làm đúng các câu luyện tập để thành ★ đã nắm.
          </p>
        ) : (
          <button className="btn is-lg" onClick={() => markDone(lesson.id)}>
            ✓ Đánh dấu đã xem
          </button>
        )}
        {nextLesson && (
          <a className="next-card" href={href.lesson(nextLesson)} onClick={() => markDone(lesson.id)}>
            <small>Bài tiếp theo</small>
            <b>{nextLesson.title}</b>
            <span>{nextLesson.summary}</span>
          </a>
        )}
      </section>
    </div>
  );
}

/** Khối mô phỏng: hình + điều khiển bên trái; lời giải thích từng bước + Code/Inputs/Log bên phải. */
function Simulation({ lesson, onFinish, active, onFramesChange }: {
  lesson: Lesson;
  onFinish: () => void;
  active: boolean;
  onFramesChange: (frames: Frame<unknown>[]) => void;
}) {
  const [side, setSide] = useState<SideTab>(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 1059px)').matches ? 'hint' : 'code');
  const tutorRef = useRef<HTMLDivElement>(null);
  const [inputs, setInputs] = useState<InputValues>(lesson.defaults ?? {});
  const frames = useMemo(() => lesson.build(inputs), [lesson, inputs]);
  useEffect(() => onFramesChange(frames), [frames, onFramesChange]);
  const player = usePlayer(frames.length, frames, active);
  const frame = frames[Math.min(player.index, frames.length - 1)];
  const { View } = lesson;
  const isLast = player.index >= frames.length - 1;

  useEffect(() => {
    if (frames.length > 1 && isLast) markDone(lesson.id);
  }, [isLast, frames.length, lesson.id]);

  // Bố cục chia được: kéo thanh dọc để đổi độ rộng cột phải, kéo thanh ngang để chia lời giải / code
  const { wsRef, noteRef, wide, setWide, noteH, wsStyle, drag, resetSplit } = useWorkspaceSplit();

  // A selected hint tab opens the existing tutor, including after its lazy load.
  // Keep it mounted while viewing code or inputs so an answer is not discarded.
  useEffect(() => {
    if (side !== 'hint' || !tutorRef.current) return;
    const container = tutorRef.current;
    const reveal = () => {
      const tutor = container.querySelector<HTMLDetailsElement>('[data-testid="context-tutor"]');
      if (!tutor) return false;
      tutor.open = true;
      return true;
    };
    if (reveal()) return;
    const observer = new MutationObserver(() => { if (reveal()) observer.disconnect(); });
    observer.observe(container, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [side]);

  const logs = useMemo(() => {
    const out: { step: number; entry: LogEntry }[] = [];
    for (let i = 0; i <= player.index && i < frames.length; i++) {
      for (const e of frames[i].log ?? []) out.push({ step: i + 1, entry: e });
    }
    return out;
  }, [frames, player.index]);

  return (
    <section id="sim" ref={wsRef} className={`workspace ${wide ? 'is-wide' : ''} ${noteH ? 'has-note-h' : ''}`} style={wsStyle}>
      <div className="ws-stage" style={{ '--dur': `${player.transitionMs}ms` } as CSSProperties}>
        <div className="stage-wrap">
          <View frame={frame} index={player.index} inputs={inputs} />
        </div>
        <Controls player={player} titles={frames.map((f) => f.title)} />
        {lesson.legend && (
          <div className="legend">
            {lesson.legend.map((l) => (
              <span key={l.label} className={`legend-item tone-${l.tone}`}>
                <i />
                {l.label}
              </span>
            ))}
          </div>
        )}
      </div>

      <div
        className="ws-split"
        role="separator"
        aria-orientation="vertical"
        aria-label="Kéo để đổi độ rộng cột code"
        title="Kéo để đổi độ rộng · bấm đúp để về mặc định"
        onPointerDown={drag('x')}
        onDoubleClick={resetSplit('x')}
      />

      <div className="ws-side">
        <div className="note" aria-live="polite" ref={noteRef}>
          <div className="note-head">
            <span className="note-step">
              Bước {player.index + 1}/{frames.length}
            </span>
            <div className="note-progress" aria-hidden>
              <i style={{ width: `${((player.index + 1) / frames.length) * 100}%` }} />
            </div>
          </div>
          <h3 className="note-title">{frame.title}</h3>
          <div className="note-body">{frame.note}</div>
          <div className="note-actions">
            <button className="btn" onClick={player.prev} disabled={player.index === 0}>
              ← Trước
            </button>
            {isLast ? (
              <button className="btn is-primary" onClick={onFinish}>
                Sang phần Bài giảng →
              </button>
            ) : (
              <button className="btn is-primary" onClick={() => player.next()}>
                Bước tiếp →
              </button>
            )}
          </div>
        </div>

        <div
          className="ws-hsplit"
          role="separator"
          aria-orientation="horizontal"
          aria-label="Kéo để chia lời giải và code"
          title="Kéo để chia lời giải / code · bấm đúp để về mặc định"
          onPointerDown={drag('y')}
          onDoubleClick={resetSplit('y')}
        />

        <div className="side-card">
          <div className="side-tabs" role="tablist">
            <button role="tab" aria-selected={side === 'code'} className={side === 'code' ? 'is-on' : ''} onClick={() => setSide('code')}>
              <IconCode /> Code
            </button>
            <button
              role="tab"
              aria-selected={side === 'inputs'}
              className={side === 'inputs' ? 'is-on' : ''}
              onClick={() => setSide('inputs')}
            >
              <IconSliders /> Thử nghiệm{lesson.inputs?.length ? <span className="count">{lesson.inputs.length}</span> : null}
            </button>
            <button role="tab" aria-selected={side === 'log'} className={side === 'log' ? 'is-on' : ''} onClick={() => setSide('log')}>
              <IconList /> Log <span className="count">{logs.length}</span>
            </button>
            <button role="tab" aria-selected={side === 'hint'} className={side === 'hint' ? 'is-on' : ''} onClick={() => setSide('hint')}>
              <IconInfo /> Gợi ý
            </button>
            <button
              className={`side-expand ${wide ? 'is-on' : ''}`}
              onClick={() => setWide((w) => !w)}
              aria-pressed={wide}
              title={wide ? 'Thu cột code về như cũ' : 'Mở rộng cột code'}
            >
              {wide ? '⤡ Thu gọn' : '⤢ Mở rộng'}
            </button>
          </div>
          <div className="side-body">
            {side === 'code' && <CodePanel files={lesson.code} active={frame.code} />}
            {side === 'inputs' && (
              <InputsPanel
                defs={lesson.inputs ?? []}
                values={inputs}
                onChange={(v) => setInputs(v)}
                onReset={() => setInputs(lesson.defaults ?? {})}
              />
            )}
            {side === 'log' && <LogPanel logs={logs} />}
            <div className="side-tutor" ref={tutorRef} hidden={side !== 'hint'}>
              <OptionalContextTutor lesson={lesson} frameIndex={player.index} inputs={inputs} />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function Controls({ player, titles }: { player: Player; titles: string[] }) {
  const p = player;
  return (
    <div className="controls sk">
      <div className="timeline" role="group" aria-label="Các bước">
        {titles.length > 80 ? <input type="range" aria-label="Tua bước mô phỏng" min={0} max={p.count - 1} value={p.index} style={{ width: '100%' }} onChange={event => p.setIndex(Number(event.target.value))} /> : titles.map((t, i) => (
          <button
            key={i}
            className={`tl-step ${i < p.index ? 'is-past' : ''} ${i === p.index ? 'is-now' : ''}`}
            onClick={() => p.setIndex(i)}
            title={`Bước ${i + 1}: ${t}`}
            aria-label={`Bước ${i + 1}: ${t}`}
            aria-current={i === p.index ? 'step' : undefined}
          />
        ))}
      </div>
      <span className="ctrl-step">
        # Bước <b>{p.index + 1}</b>/{p.count}
      </span>
      <div className="ctrl-buttons">
        <button className="icon-btn" onClick={p.reset} title="Về đầu (Home)" aria-label="Về đầu">
          <IconReset />
        </button>
        <button className="icon-btn" onClick={p.prev} disabled={p.index === 0} title="Lùi (←)" aria-label="Bước trước">
          <IconPrev />
        </button>
        <button className="icon-btn is-primary" onClick={p.toggle} title="Tự chạy / Dừng (Space)" aria-label={p.playing ? 'Tạm dừng' : 'Tự chạy'}>
          {p.playing ? <IconPause /> : <IconPlay />}
        </button>
        <button className="icon-btn" onClick={() => p.next()} disabled={p.index >= p.count - 1} title="Tiến (→)" aria-label="Bước sau">
          <IconNext />
        </button>
        <button className="icon-btn" onClick={p.end} title="Tới cuối (End)" aria-label="Tới cuối">
          <IconEnd />
        </button>
      </div>
      <label className="speed" title="Tốc độ tự chạy">
        <select value={p.speed} onChange={(e) => p.setSpeed(Number(e.target.value))} aria-label="Tốc độ">
          {SPEEDS.map((s) => (
            <option key={s} value={s}>
              {s}×
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

// Curriculum workspaces use the same shell and player controls as every lesson.
export { Rail as LessonRail, Controls as LessonControls };

function InputsPanel({
  defs,
  values,
  onChange,
  onReset,
}: {
  defs: InputDef[];
  values: InputValues;
  onChange: (v: InputValues) => void;
  onReset: () => void;
}) {
  if (defs.length === 0) return <p className="muted pad">Bài này không có tham số để thử nghiệm.</p>;
  const set = (k: string, v: string | number | boolean) => onChange({ ...values, [k]: v });
  return (
    <div className="inputs">
      <p className="muted">Đổi tham số rồi chạy lại để so sánh. Mô phỏng sẽ bắt đầu lại từ bước 1.</p>
      {defs.map((d) => (
        <div key={d.key} className="input-row">
          <label htmlFor={`in-${d.key}`}>{d.label}</label>
          {d.type === 'select' && (
            <select id={`in-${d.key}`} value={String(values[d.key])} onChange={(e) => set(d.key, e.target.value)}>
              {d.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          )}
          {d.type === 'range' && (
            <div className="range-row">
              <input
                id={`in-${d.key}`}
                type="range"
                min={d.min}
                max={d.max}
                step={d.step ?? 1}
                value={Number(values[d.key])}
                onChange={(e) => set(d.key, Number(e.target.value))}
              />
              <output>{String(values[d.key])}</output>
            </div>
          )}
          {d.type === 'toggle' && (
            <label className="switch">
              <input
                id={`in-${d.key}`}
                type="checkbox"
                checked={Boolean(values[d.key])}
                onChange={(e) => set(d.key, e.target.checked)}
              />
              <span>{values[d.key] ? 'Bật' : 'Tắt'}</span>
            </label>
          )}
          {d.hint && <small className="muted">{d.hint}</small>}
        </div>
      ))}
      <button className="btn" onClick={onReset}>
        Khôi phục mặc định
      </button>
    </div>
  );
}

const KIND_LABEL: Record<LogEntry['kind'], string> = { app: 'APP', os: 'OS', net: 'NET', warn: 'WARN', ok: 'OK' };

function LogPanel({ logs }: { logs: { step: number; entry: LogEntry }[] }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [logs.length]);
  if (logs.length === 0) return <p className="muted pad">Chưa có log. Bấm Bước tiếp để chạy.</p>;
  return (
    <div className="log" ref={ref}>
      {logs.map((l, i) => (
        <div key={i} className={`log-row log-${l.entry.kind}`}>
          <span className="log-step">#{l.step}</span>
          <span className="log-kind">{KIND_LABEL[l.entry.kind]}</span>
          <span className="log-text">{l.entry.text}</span>
        </div>
      ))}
    </div>
  );
}
