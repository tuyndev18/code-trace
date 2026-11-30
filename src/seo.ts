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
    case 'review':
      return { title: `Luyện tập | ${SITE_NAME}`, description: HOME_DESC, path: href.review(), noindex: true };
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
  const routes: Route[] = [{ name: 'home' }, { name: 'path' }, { name: 'library' }, { name: 'me' }, { name: 'review' }];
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
