/**
 * SEO: tiêu đề, mô tả, đường dẫn chuẩn (canonical) cho từng trang.
 *
 * Dùng ở hai nơi, cùng một nguồn dữ liệu:
 *  - Trình duyệt: `applyMeta(route)` cập nhật <title>, description, canonical, Open Graph mỗi khi đổi trang.
 *  - Lúc build: plugin trong vite.config.ts gọi `seoPages()` để sinh dist/sitemap.xml và dist/seo.json;
 *    server (server/seo.mjs) đọc seo.json để chèn sẵn meta vào HTML, giúp bot không chạy JS
 *    (Facebook, Zalo, Slack, X…) vẫn thấy đúng tiêu đề và mô tả của từng bài.
 */
import type { Route } from './router';
import { href } from './router';
import { COURSES, courseLessons, courseOf } from './lessons/courses';
import { CHALLENGES, challengeById } from './challenges/model.mjs';
import { NATIVE_LESSONS } from './challenges/native';
import { CASES, caseById } from './analysis/catalog';
import { LAB_GROUPS, LAB_LESSONS, TRACKS, labById, labHref } from './curriculum';

export const SITE_NAME = 'CodeTrace';
const TAGLINE = 'Học Backend bằng mô phỏng trực quan';
const HOME_DESC =
  'Học Networking, Hệ điều hành, Database, hệ phân tán và System design qua mô phỏng tương tác: đổi tham số, tua từng bước, xem code, hình và log luôn khớp với nhau. Miễn phí, tiếng Việt.';

export interface PageMeta {
  title: string;
  description: string;
  /** Đường dẫn chuẩn, ví dụ "/courses/networking/dns". */
  path: string;
  /** true: không cho máy tìm kiếm lập chỉ mục (trang cá nhân, 404). */
  noindex?: boolean;
  /** Loại Open Graph. */
  type?: 'website' | 'article';
}

const clip = (s: string, n = 160) => (s.length <= n ? s : `${s.slice(0, n - 1).replace(/\s+\S*$/, '')}…`);

export function metaFor(route: Route): PageMeta {
  switch (route.name) {
    case 'curriculum': {
      const lesson = route.lessonId ? labById(route.track, route.lessonId) : undefined;
      const group = LAB_GROUPS.find(row => row.track === route.track && row.id === route.group);
      return { title: `${lesson?.title ?? group?.title ?? `${TRACKS[route.track].title} — ${TRACKS[route.track].vietnamese}`} | ${SITE_NAME}`, description: clip(lesson?.summary ?? group?.description ?? TRACKS[route.track].description), path: labHref(route.track, lesson, route.group), type: lesson ? 'article' : 'website' };
    }
    case 'home':
      return { title: `${SITE_NAME} — ${TAGLINE}`, description: HOME_DESC, path: href.home() };
    case 'path':
      return {
        title: `Lộ trình Backend Senior | ${SITE_NAME}`,
        description: 'Lộ trình học Backend từ nền tảng tới senior: mạng, hệ điều hành, API, database, mở rộng hệ thống, DevOps, hệ phân tán và system design, theo thứ tự gợi ý.',
        path: href.path(),
      };
    case 'library':
      return {
        title: `Tất cả chủ đề | ${SITE_NAME}`,
        description: `Thư viện ${COURSES.length} khoá học Backend có mô phỏng tương tác: ${COURSES.map((c) => c.title).join(', ')}.`,
        path: href.library(),
      };
    case 'me':
      return { title: `Hồ sơ học tập | ${SITE_NAME}`, description: HOME_DESC, path: href.me(), noindex: true };
    case 'learn':
      return { title: `Không gian cá nhân | ${SITE_NAME}`, description: 'Bản đồ kỹ năng, hành trình theo câu chuyện, tổng kết tuần và phiên học để quay lại.', path: href.learn(), noindex: true };
    case 'workshop':
      return { title: `Xưởng Backend | ${SITE_NAME}`, description: 'Thực hành SQL, tích hợp đối tác, benchmark, quan sát hệ thống, xử lý sự cố và bảo vệ thiết kế; lưu bằng chứng vào tài khoản.', path: href.workshop(route.labId), noindex: true };
    case 'review':
      return { title: `Luyện tập | ${SITE_NAME}`, description: HOME_DESC, path: href.review(), noindex: true };
    case 'practice':
      return { title:`Luyện Backend & Quiz | ${SITE_NAME}`,description:'Luyện Backend qua quiz, log sự cố, điền bản vá, tính ngân sách và phỏng vấn. Chọn chủ đề, cấp độ, dạng câu và ôn lại điểm yếu.',path:href.practice() };
    case 'analysis': {
      const study = route.caseId ? caseById(route.caseId) : undefined;
      return {
        title: `${study ? `Phân tích: ${study.title}` : 'Phân tích Backend & biểu đồ'} | ${SITE_NAME}`,
        description: study ? clip(study.summary) : 'Rèn phân tích nghiệp vụ Backend qua tình huống thực tế: dựng biểu đồ tuần tự, use case, state machine và activity; kiểm tra nhánh lỗi, đối chiếu tiêu chí review.',
        path: href.analysis(route.caseId),
        noindex: Boolean(route.caseId && !study),
        type: study ? 'article' : 'website',
      };
    }
    case 'incidents':
      return { title: `Điều tra sự cố | ${SITE_NAME}`, description: 'Tự thu thập log, metrics và trace; chẩn đoán bằng bằng chứng rồi kiểm chứng cách sửa hệ thống.', path: href.incidents(route.runId), noindex: Boolean(route.runId) };
    case 'challenges': {
      const native = route.challengeId?.startsWith('lab-') ? NATIVE_LESSONS.find((l) => l.id === route.challengeId!.slice(4)) : undefined;
      if (native) return { title: `Thử thách: ${native.title} | ${SITE_NAME}`, description: native.summary, path: href.challenges(`lab-${native.id}`), type: 'article' };
      const c = route.challengeId ? challengeById(route.challengeId) : undefined;
      return { title: `${c?.title ?? 'Thử thách sửa hệ thống'} | ${SITE_NAME}`,
        description: c?.description ?? 'Tìm nút thắt Backend, thử cấu hình và kiểm chứng bằng số liệu mô phỏng. Thực hành tối ưu database, cache, connection pool và hàng đợi.',
        path: href.challenges(route.challengeId), noindex: Boolean(route.challengeId && !c) };
    }
    case 'course': {
      const c = courseOf(route.course);
      const n = courseLessons(route.course).filter((l) => !l.draft).length;
      return {
        title: `${c.title} — ${n} bài mô phỏng | ${SITE_NAME}`,
        description: clip(`${c.tagline}. ${c.description}`),
        path: href.course(route.course),
      };
    }
    case 'lesson': {
      const l = route.lesson;
      return {
        title: `${l.title} — ${courseOf(l.section).title} | ${SITE_NAME}`,
        description: clip(l.summary),
        path: href.lesson(l),
        noindex: l.draft,
        type: 'article',
      };
    }
    case 'notfound':
      return { title: `Không tìm thấy trang | ${SITE_NAME}`, description: HOME_DESC, path: route.path, noindex: true };
  }
}

/** Mọi trang công khai, dùng lúc build để sinh sitemap.xml và seo.json. */
export function seoPages(): PageMeta[] {
  const practiceRoute: Route = {name:'practice'};
  const routes: Route[] = [{ name: 'home' }, { name: 'path' }, { name: 'library' }, { name: 'me' }, { name: 'learn' }, { name: 'workshop' }, { name: 'review' }, { name: 'incidents' }];
  routes.push({ name: 'curriculum', track: 'foundations' }, { name: 'curriculum', track: 'algorithms' }, ...LAB_GROUPS.map(group => ({ name: 'curriculum' as const, track: group.track, group: group.id })), ...LAB_LESSONS.map(lesson => ({ name: 'curriculum' as const, track: lesson.track, group: lesson.group, lessonId: lesson.id })));
  routes.push(practiceRoute, { name: 'challenges' }, ...CHALLENGES.map((c) => ({ name: 'challenges' as const, challengeId: c.id })));
  routes.push(...['sql', 'partner', 'benchmark', 'observability', 'faults', 'migration', 'recovery', 'response', 'security', 'design'].map((labId) => ({ name: 'workshop' as const, labId })));
  routes.push(...NATIVE_LESSONS.map((l) => ({ name: 'challenges' as const, challengeId: `lab-${l.id}` })));
  routes.push({ name: 'analysis' }, ...CASES.map((study) => ({ name: 'analysis' as const, caseId: study.id })));
  for (const c of [...COURSES].sort((a, b) => a.order - b.order)) {
    routes.push({ name: 'course', course: c.id });
    for (const l of courseLessons(c.id)) routes.push({ name: 'lesson', course: c.id, lesson: l });
  }
  return routes.map(metaFor);
}

function setMeta(attr: 'name' | 'property', key: string, content: string) {
  let el = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.content = content;
}

/** Cập nhật thẻ trong <head> theo trang hiện tại. */
export function applyMeta(route: Route) {
  const m = metaFor(route);
  const url = new URL(m.path, window.location.origin).href;
  document.title = m.title;
  setMeta('name', 'description', m.description);
  setMeta('name', 'robots', m.noindex ? 'noindex, follow' : 'index, follow');
  setMeta('property', 'og:title', m.title);
  setMeta('property', 'og:description', m.description);
  setMeta('property', 'og:url', url);
  setMeta('property', 'og:type', m.type ?? 'website');
  setMeta('name', 'twitter:title', m.title);
  setMeta('name', 'twitter:description', m.description);
  let link = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!link) {
    link = document.createElement('link');
    link.rel = 'canonical';
    document.head.appendChild(link);
  }
  link.href = url;
}
