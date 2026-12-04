/**
 * Plugin Vite cho SEO.
 *  - Mọi lúc: thay __SITE_URL__ trong index.html bằng domain thật (dùng cho og:image, canonical mặc định…).
 *  - Sau khi build: nạp src/seo.ts bằng Vite SSR để lấy danh sách trang, rồi ghi vào thư mục build:
 *      sitemap.xml   các trang công khai (bỏ trang cá nhân / bài nháp)
 *      robots.txt    trỏ tới sitemap, chặn /api và /auth
 *      seo.json      tiêu đề + mô tả từng trang cho server chèn sẵn vào HTML (server/seo.mjs)
 *
 * Domain lấy theo thứ tự: SITE_URL → APP_URL (autobuild chạy từ server production đã nạp .env.production) → localhost.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

const FALLBACK_SITE = 'http://localhost:8787';

export function siteUrl(): string {
  return (process.env.SITE_URL || process.env.APP_URL || FALLBACK_SITE).replace(/\/+$/, '');
}

const xmlEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

interface PageMeta {
  title: string;
  description: string;
  path: string;
  noindex?: boolean;
  type?: string;
}

export function seo(): Plugin {
  let root = '';
  let outDir = '';
  let isBuild = false;
  const site = siteUrl();

  return {
    name: 'codetrace-seo',
    configResolved(c) {
      root = c.root;
      outDir = path.resolve(c.root, c.build.outDir);
      isBuild = c.command === 'build';
    },
    transformIndexHtml: {
      order: 'pre',
      handler: (html) => html.replaceAll('__SITE_URL__', site),
    },
    async closeBundle() {
      if (!isBuild) return;
      if (!process.env.SITE_URL && !process.env.APP_URL) {
        console.warn(`[seo] Chưa đặt SITE_URL: sitemap, canonical và og:image dùng ${FALLBACK_SITE}. Build production: SITE_URL=https://<domain> npm run build`);
      }
      const { createServer } = await import('vite');
      const server = await createServer({
        root,
        // Không gộp vite.config.ts: mergeConfig bỏ qua giá trị null nên watch: null sẽ mất
        configFile: false,
        logLevel: 'error',
        appType: 'custom',
        // watch: null: chỉ render một lần, không cần theo dõi file (và không dò thư mục cha khi chạy dưới Node --permission)
        server: { middlewareMode: true, hmr: false, watch: null, fs: { allow: [root] } },
        optimizeDeps: { noDiscovery: true, include: [] },
      });
      let pages: PageMeta[];
      try {
        const mod = (await server.ssrLoadModule('/src/seo.ts')) as { seoPages: () => PageMeta[] };
        pages = mod.seoPages();
      } finally {
        await server.close();
      }

      const indexable = pages.filter((p) => !p.noindex);
      const sitemap =
        '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
        indexable
          .map((p) => {
            const priority = p.path === '/' ? '1.0' : p.type === 'article' ? '0.7' : '0.8';
            return `  <url><loc>${xmlEscape(site + p.path)}</loc><priority>${priority}</priority></url>`;
          })
          .join('\n') +
        '\n</urlset>\n';
      fs.writeFileSync(path.join(outDir, 'sitemap.xml'), sitemap);

      fs.writeFileSync(
        path.join(outDir, 'robots.txt'),
        `User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /auth/\nDisallow: /me\nDisallow: /review\n\nSitemap: ${site}/sitemap.xml\n`,
      );

      const byPath = Object.fromEntries(pages.map(({ path: p, ...m }) => [p, m]));
      fs.writeFileSync(path.join(outDir, 'seo.json'), JSON.stringify({ site, pages: byPath }));

      console.log(`[seo] sitemap.xml (${indexable.length} trang), robots.txt, seo.json → ${path.relative(root, outDir) || '.'}`);
    },
  };
}
