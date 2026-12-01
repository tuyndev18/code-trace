import { useState } from 'react';
import { href } from '../router';
import type { Level, Section } from '../engine/types';
import { LEVELS } from '../engine/types';
import { useProgress } from '../engine/progress';
import { useMastered } from '../engine/mastery';
import { useMeReady } from '../engine/me';
import { CourseIcon, IconArrow } from '../engine/Icons';
import { courseLessons, courseLevelRange, courseOf, modulesOf } from '../lessons/courses';
import { ProgressBar, nextInCourse } from './Home';
import { Journey, type JRow, type JState } from './Journey';

/** Màu xoay vòng cho các chương, để đường đi có nhịp như một bản đồ. */
const PALETTE = ['var(--c-kernel)', 'var(--c-dns)', 'var(--c-net)', 'var(--c-app)', 'var(--c-senior)', 'var(--c-pink)'];

/** Trang một chủ đề: các chương xếp thành đường đi, mỗi chương liệt kê bài học. */
export function CoursePage({ sec }: { sec: Section }) {
  const done = useProgress();
  const mastered = useMastered();
  const signedIn = useMeReady();
  const c = courseOf(sec);
  const mods = modulesOf(sec);
  const ls = courseLessons(sec);
  const d = ls.filter((l) => done.has(l.id)).length;
  const next = nextInCourse(c, done);
  const range = courseLevelRange(sec);
  // Lọc bài theo cấp độ (chỉ hiện các cấp độ có trong khoá)
  const levels = LEVELS.filter((lv) => ls.some((l) => l.level === lv.id));
  const [level, setLevel] = useState<Level | 'all'>('all');
  const shown = mods
    .map((m) => ({ ...m, lessons: m.lessons.filter((l) => level === 'all' || l.level === level) }))
    .filter((m) => m.lessons.length > 0);

  const rows: JRow[] = shown.map((m, i) => ({
    key: m.key,
    n: i + 1,
    title: m.title,
    desc: m.goal,
    color: PALETTE[i % PALETTE.length],
    done: m.lessons.filter((l) => done.has(l.id)).length,
    mastered: signedIn ? m.lessons.filter((l) => mastered.has(l.id)).length : undefined,
    total: m.lessons.length,
    groups: [
      {
        title: "Bài học",
        lessons: m.lessons.map((l) => ({
          l,
          state: (mastered.has(l.id) ? 'mastered' : done.has(l.id) ? 'done' : l.draft ? 'draft' : l.id === next?.id ? 'next' : 'todo') as JState,
        })),
      },
    ],
  }));

  return (
    <div className={`page course-page sec-${sec}`}>
      <a href={href.library()} className="back-link">
        ← Tất cả chủ đề
      </a>
      <header className="page-head course-head">
        <span className="course-head-ic">
          <CourseIcon sec={sec} size={26} />
        </span>
        <div>
          {range && <span className="course-level">{range.label}</span>}
          <h1 className="page-title">{c.title}</h1>
          <p className="page-sub">{c.description}</p>
          <div className="course-hero-meta">
            <span>{mods.length} chương</span>
            <span>{ls.length} bài</span>
            <span>{ls.filter((l) => !l.draft).length} bài đã có mô phỏng</span>
          </div>
        </div>
        <div className="path-progress">
          <div>
            <ProgressBar value={d} total={ls.length} />
            <small>
              Đã xem {d}/{ls.length} bài{signedIn && <> · đã nắm {ls.filter((l) => mastered.has(l.id)).length}</>}
            </small>
          </div>
          {next && (
            <a className="btn is-primary" href={href.lesson(next)}>
              {d > 0 ? 'Học tiếp' : 'Bắt đầu học'} <IconArrow />
            </a>
          )}
        </div>
      </header>
      {levels.length > 1 && (
        <div className="seg" role="tablist" aria-label="Lọc bài theo cấp độ">
          {(['all', ...levels.map((lv) => lv.id)] as const).map((lv) => (
            <button key={lv} role="tab" aria-selected={level === lv} className={level === lv ? 'is-on' : ''} onClick={() => setLevel(lv)}>
              {lv === 'all' ? 'Tất cả' : `${lv} (${ls.filter((l) => l.level === lv).length})`}
            </button>
          ))}
        </div>
      )}
      <Journey rows={rows} showLevel />
    </div>
  );
}
