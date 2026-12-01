/**
 * Định tuyến duy nhất của app: đường dẫn sạch dùng History API (không có dấu #).
 *
 *   /                               Trang chủ
 *   /path                           Lộ trình Backend Senior
 *   /library                        Thư viện khoá học theo chủ đề
 *   /me                             Hồ sơ học tập (cần đăng nhập)
 *   /review                         Ôn tập ngắt quãng câu hỏi luyện tập (cần đăng nhập)
 *   /courses/<course>               Đề cương khoá học
 *   /courses/<course>/<lesson>      Bài học
 *
 * Server phải trả index.html cho mọi đường dẫn không phải /api, /auth (Vite dev làm sẵn; server/index.mjs cũng vậy).
 *
 * Tương thích ngược: link kiểu cũ có dấu # (#/library, #/lesson/<id>, #/track/<sec>…) được tự chuyển sang đường dẫn sạch,
 * nên nội dung bài học có thể tiếp tục viết `href="#/lesson/<id>"`.
 * Mọi component tạo link qua `href.*` thay vì tự ghép chuỗi.
 */
import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import type { Lesson, Section } from './engine/types';
import { lessonById } from './lessons';
import { LAB_GROUPS, labById, labHref } from './curriculum';
import type { CurriculumTrack } from './curriculum/types';

/** Slug hiển thị trên URL cho từng khoá. */
const SLUG: Record<Section, string> = {
  net: 'networking',
  os: 'operating-systems',
  arch: 'computer-architecture',
  runtime: 'runtime-languages',
  dsa: 'data-structures-algorithms',
  eng: 'software-engineering',
  bigdata: 'data-engineering',
  api: 'api-security',
  db: 'database',
  scale: 'scalability-reliability',
  infra: 'infrastructure-devops',
  design: 'system-design',
  dist: 'distributed-systems',
  capstone: 'capstone',
  applied: 'applied',
};
const SECTION_BY_SLUG = Object.fromEntries(Object.entries(SLUG).map(([k, v]) => [v, k as Section]));

export type Route =
  | { name: 'home' }
  | { name: 'curriculum'; track: CurriculumTrack; group?: string; lessonId?: string }
  | { name: 'path' }
  | { name: 'library' }
  | { name: 'me' }
  | { name: 'learn' }
  | { name: 'workshop'; labId?: string }
  | { name: 'review' }
  | { name: 'practice' }
  | { name: 'analysis'; caseId?: string }
  | { name: 'challenges'; challengeId?: string }
  | { name: 'incidents'; runId?: string }
  | { name: 'course'; course: Section }
  | { name: 'lesson'; course: Section; lesson: Lesson }
  | { name: 'notfound'; path: string };

export const href = {
  home: () => '/',
  foundations: () => '/foundations',
  algorithms: () => '/algorithms',
  path: () => '/path',
  library: () => '/library',
  me: () => '/me',
  learn: (tab?: 'skills' | 'stories' | 'week') => `/learn${tab ? `?tab=${tab}` : ''}`,
  workshop: (id?: string) => id ? `/workshop/${encodeURIComponent(id)}` : '/workshop',
  analysis: (id?: string) => id ? `/analysis/${encodeURIComponent(id)}` : '/analysis',
  practice: (params?: {phase?:string;lesson?:string;kind?:string}) => {
    const query=new URLSearchParams();
    for(const [key,value] of Object.entries(params??{})) if(value)query.set(key,value);
    return `/practice${query.size?`?${query}`:''}`;
  },
  challenges: (id?: string) => id ? `/challenges/${encodeURIComponent(id)}` : '/challenges',
  incidents: (runId?: string) => runId ? `/incidents/${encodeURIComponent(runId)}` : '/incidents',
  /** phase: mở thẳng lượt ôn của một chặng. */
  review: (phase?: string) => (phase ? `/review?phase=${encodeURIComponent(phase)}` : '/review'),
  course: (sec: Section) => `/courses/${SLUG[sec]}`,
  lesson: (l: Pick<Lesson, 'id' | 'section'>) => `/courses/${SLUG[l.section]}/${l.id}`,
};

const toSection = (s: string): Section | undefined => SECTION_BY_SLUG[s] ?? ((s in SLUG ? s : undefined) as Section | undefined);

/** Phân tích một đường dẫn ("/courses/x/y" hoặc kiểu cũ "/lesson/id"). Trả về route + đường dẫn chuẩn nếu khác. */
export function parse(rawPath: string): { route: Route; canonical?: string } {
  const path = rawPath.replace(/\/+$/, '') || '/';
  const parts = path.split('/').filter(Boolean);

  if (parts.length === 0) return { route: { name: 'home' } };
  if (parts[0] === 'algorithms' || parts[0] === 'foundations') {
    const track = parts[0];
    if (parts.length === 1) return { route: { name: 'curriculum', track } };
    const lesson = labById(track, parts[2] ?? parts[1]);
    if (lesson && parts.length <= 3 && (parts.length === 2 || parts[1] === lesson.group)) {
      const canonical = labHref(track, lesson);
      return { route: { name: 'curriculum', track, group: lesson.group, lessonId: lesson.id }, canonical: canonical !== path ? canonical : undefined };
    }
    if (parts.length === 2 && LAB_GROUPS.some(group => group.track === track && group.id === parts[1])) return { route: { name: 'curriculum', track, group: parts[1] } };
    return { route: { name: 'notfound', path } };
  }
  if (parts[0] === 'path') return { route: { name: 'path' } };
  if (parts[0] === 'library') return { route: { name: 'library' } };
  if (parts[0] === 'me') return { route: { name: 'me' } };
  if (parts[0] === 'learn' && parts.length === 1) return { route: { name: 'learn' } };
  if (parts[0] === 'workshop' && parts.length <= 2) return { route: { name: 'workshop', labId: parts[1] } };
  if (parts[0] === 'review') return { route: { name: 'review' } };
  if (parts[0] === 'practice' && parts.length===1) return { route: { name: 'practice' } };
  if (parts[0] === 'analysis' && parts.length <= 2) return { route: { name: 'analysis', caseId: parts[1] } };
  if (parts[0] === 'challenges' && parts.length <= 2) return { route: { name: 'challenges', challengeId: parts[1] } };
  if (parts[0] === 'incidents' && parts.length <= 2) return { route: { name: 'incidents', runId: parts[1] } };

  if (parts[0] === 'courses') {
    const sec = parts[1] ? toSection(parts[1]) : undefined;
    if (!sec) return { route: { name: 'notfound', path } };
    if (!parts[2]) {
      const canon = href.course(sec);
      return { route: { name: 'course', course: sec }, canonical: canon !== path ? canon : undefined };
    }
    const l = lessonById(parts[2]);
    if (!l) return { route: { name: 'notfound', path } };
    const canon = href.lesson(l);
    return { route: { name: 'lesson', course: l.section, lesson: l }, canonical: canon !== path ? canon : undefined };
  }

  // Đường dẫn kiểu cũ
  if (parts[0] === 'lesson' && parts[1]) {
    const l = lessonById(parts[1]);
    if (l) return { route: { name: 'lesson', course: l.section, lesson: l }, canonical: href.lesson(l) };
  }
  if ((parts[0] === 'track' || parts[0] === 'course') && parts[1]) {
    const sec = toSection(parts[1]);
    if (sec) return { route: { name: 'course', course: sec }, canonical: href.course(sec) };
  }
  return { route: { name: 'notfound', path } };
}

/** Đổi link kiểu cũ "#/xxx" thành "/xxx"; trả về null nếu không phải link nội bộ của router. */
function internalPath(hrefAttr: string): string | null {
  if (hrefAttr.startsWith('#/')) return hrefAttr.slice(1);
  if (hrefAttr.startsWith('/') && !hrefAttr.startsWith('//') && !/^\/(api|auth)(\/|$|\?)/.test(hrefAttr)) return hrefAttr;
  return null;
}

/** Đọc route từ URL hiện tại; URL kiểu cũ (có #/) hoặc chưa chuẩn được thay bằng đường dẫn sạch. */
function readLocation(): Route {
  const { pathname, hash } = window.location;
  const legacy = hash.startsWith('#/');
  const { route, canonical } = parse(legacy ? hash.slice(1) : pathname);
  const target = canonical ?? (legacy ? hash.slice(1) : null);
  if (target) history.replaceState(null, '', target);
  return route;
}

const NAV_EVENT = 'codetrace:navigate';

export function navigate(to: string, opts: { replace?: boolean } = {}) {
  const path = internalPath(to) ?? to;
  if (path === `${window.location.pathname}${window.location.search}${window.location.hash}`) return;
  if (opts.replace) history.replaceState(null, '', path);
  else history.pushState(null, '', path);
  window.dispatchEvent(new Event(NAV_EVENT));
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(readLocation);

  useEffect(() => {
    const update = () => {
      const apply = () => {
        flushSync(() => setRoute(readLocation()));
        window.scrollTo({ top: 0 });
      };
      // Chuyển trang mượt bằng View Transitions API nếu có, trừ khi người dùng giảm chuyển động
      const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (doc.startViewTransition && !reduce) doc.startViewTransition(apply);
      else apply();
    };

    // Bắt mọi click vào <a> nội bộ để điều hướng không tải lại trang (kể cả link "#/..." trong nội dung bài)
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.('a');
      if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) return;
      const path = internalPath(a.getAttribute('href') ?? '');
      if (path === null) return;
      e.preventDefault();
      navigate(path);
    };

    window.addEventListener('popstate', update);
    window.addEventListener(NAV_EVENT, update);
    window.addEventListener('hashchange', update); // ai đó gõ tay "#/..." vào thanh địa chỉ
    document.addEventListener('click', onClick);
    return () => {
      window.removeEventListener('popstate', update);
      window.removeEventListener(NAV_EVENT, update);
      window.removeEventListener('hashchange', update);
      document.removeEventListener('click', onClick);
    };
  }, []);

  return route;
}
