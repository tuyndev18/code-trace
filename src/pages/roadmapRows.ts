import type { Section } from '../engine/types';
import { COURSES, courseLessons, modulesOf } from '../lessons/courses';
import { NET_STAGES } from '../lessons/stages';
import { href } from '../router';
import type { RmRow, RmState } from './RoadmapDiagram';

const stripNum = (t: string) => t.replace(/^\d+\.\s*/, '');

/** Roadmap của một khoá: mỗi chương là một trạm, mỗi bài là một ô. */
export function courseRows(sec: Section, done: Set<string>): RmRow[] {
  const nextId = courseLessons(sec).find((l) => !l.draft && !done.has(l.id))?.id;
  return modulesOf(sec).map((m) => ({
    key: m.key,
    title: stripNum(m.title),
    subtitle: sec === 'net' ? NET_STAGES.find((st) => m.key === `net-${st.n}`)?.topics : undefined,
    done: m.lessons.filter((l) => done.has(l.id)).length,
    total: m.lessons.length,
    tone: `sec-${sec}`,
    nodes: m.lessons.map((l) => {
      const state: RmState = done.has(l.id) ? 'done' : l.draft ? 'draft' : l.id === nextId ? 'next' : 'todo';
      return { key: l.id, title: l.short, href: href.lesson(l), state, hint: l.summary };
    }),
  }));
}

/** Roadmap tổng: mỗi khoá là một trạm (theo thứ tự gợi ý), mỗi chương là một ô. */
export function homeRows(done: Set<string>): RmRow[] {
  const courses = [...COURSES].sort((a, b) => a.order - b.order);
  // Chỉ một ô "học tiếp" trên toàn lộ trình: chương chứa bài sẵn sàng đầu tiên chưa học
  let nextAssigned = false;
  return courses.map((c) => {
    const ls = courseLessons(c.id);
    return {
      key: c.id,
      title: c.title,
      subtitle: c.tagline,
      href: href.course(c.id),
      done: ls.filter((l) => done.has(l.id)).length,
      total: ls.length,
      tone: `sec-${c.id}`,
      nodes: modulesOf(c.id).map((m) => {
        const ready = m.lessons.filter((l) => !l.draft);
        const allDone = m.lessons.length > 0 && m.lessons.every((l) => done.has(l.id));
        let state: RmState = allDone ? 'done' : ready.length === 0 ? 'draft' : 'todo';
        if (state === 'todo' && !nextAssigned && ready.some((l) => !done.has(l.id))) {
          state = 'next';
          nextAssigned = true;
        }
        const first = ready.find((l) => !done.has(l.id)) ?? m.lessons[0];
        return {
          key: m.key,
          title: stripNum(m.title),
          href: first ? href.lesson(first) : href.course(c.id),
          state,
          hint: `${m.lessons.length} bài`,
        };
      }),
    };
  });
}
