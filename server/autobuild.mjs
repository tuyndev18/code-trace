// Tự build lại frontend khi server production khởi động (pm2 restart trace là đủ, không cần nhớ npm run build).
//
// Cách chạy, để người dùng không bị gián đoạn:
//  1. Server lên ngay và vẫn phục vụ bản dist/ hiện có.
//  2. Nếu mã nguồn giao diện (src/, index.html, vite.config.ts, package.json, tsconfig.json) mới hơn bản build:
//     chạy `tsc --noEmit` rồi `vite build` vào dist-next/ ở tiến trình con (không chiếm RAM của server).
//  3. Build xong: chép asset mới vào dist/ trước, index.html sau cùng → trình duyệt chuyển sang bản mới.
//     Asset cũ được giữ 1 ngày để tab đang mở bản cũ vẫn tải được file của nó.
//  Lỗi typecheck/build: giữ nguyên bản cũ, ghi lỗi vào log pm2 (logs/pm2-error.log).
//
// Bật mặc định khi NODE_ENV=production; AUTO_BUILD=false để tắt, AUTO_BUILD=true để bật ở môi trường khác.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './config.mjs';

const DIST = path.join(ROOT, 'dist');
const NEXT = path.join(ROOT, 'dist-next');
const STAMP = path.join(DIST, '.build-stamp');
const INPUTS = ['src', 'index.html', 'vite.config.ts', 'scripts/vite-plugin-seo.ts', 'package.json', 'tsconfig.json', 'public'];
const KEEP_OLD_ASSETS_MS = 24 * 3600 * 1000;

/** mtime mới nhất (ms) trong một file/thư mục, đệ quy. */
function newest(p) {
  let st;
  try {
    st = fs.statSync(p);
  } catch {
    return 0;
  }
  if (!st.isDirectory()) return st.mtimeMs;
  let m = 0;
  for (const e of fs.readdirSync(p)) m = Math.max(m, newest(path.join(p, e)));
  return m;
}

function builtAt() {
  for (const f of [STAMP, path.join(DIST, 'index.html')]) {
    try {
      return fs.statSync(f).mtimeMs;
    } catch {
      /* thử file sau */
    }
  }
  return 0;
}

/** Chạy một lệnh node (đường dẫn script trong node_modules), trả về mã thoát. */
function run(label, args) {
  return new Promise((resolve) => {
    const t = Date.now();
    const child = spawn(process.execPath, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => {
      if (code === 0) console.log(`[autobuild] ${label} xong (${((Date.now() - t) / 1000).toFixed(1)}s)`);
      else console.error(`[autobuild] ${label} lỗi (mã ${code}):\n${out.slice(-4000)}`);
      resolve(code);
    });
    child.on('error', (e) => {
      console.error(`[autobuild] không chạy được ${label}:`, e);
      resolve(1);
    });
  });
}

/** Chép bản build mới sang dist/: mọi file trừ index.html trước, index.html sau cùng; dọn asset cũ quá 1 ngày. */
function swap() {
  fs.mkdirSync(DIST, { recursive: true });
  fs.cpSync(NEXT, DIST, { recursive: true, force: true, filter: (src) => src !== path.join(NEXT, 'index.html') });
  fs.copyFileSync(path.join(NEXT, 'index.html'), path.join(DIST, 'index.html'));
  const fresh = new Set(fs.existsSync(path.join(NEXT, 'assets')) ? fs.readdirSync(path.join(NEXT, 'assets')) : []);
  const assets = path.join(DIST, 'assets');
  if (fs.existsSync(assets)) {
    for (const f of fs.readdirSync(assets)) {
      const p = path.join(assets, f);
      if (!fresh.has(f) && Date.now() - fs.statSync(p).mtimeMs > KEEP_OLD_ASSETS_MS) fs.rmSync(p, { force: true });
    }
  }
  fs.writeFileSync(STAMP, new Date().toISOString());
  fs.rmSync(NEXT, { recursive: true, force: true });
}

/** Kiểm tra và build nền nếu cần. Không chặn server; trả về Promise để ai cần thì chờ. */
export async function autoBuild() {
  const src = Math.max(...INPUTS.map((i) => newest(path.join(ROOT, i))));
  const built = builtAt();
  if (built && src <= built) {
    console.log('[autobuild] giao diện đã là bản mới nhất, bỏ qua build');
    return;
  }
  console.log('[autobuild] mã nguồn giao diện mới hơn bản build → build lại (server vẫn phục vụ bản cũ trong lúc chờ)');
  fs.rmSync(NEXT, { recursive: true, force: true });
  if ((await run('typecheck', ['node_modules/typescript/bin/tsc', '--noEmit'])) !== 0) {
    console.error('[autobuild] giữ nguyên bản cũ vì typecheck lỗi. Sửa lỗi rồi pm2 restart trace.');
    return;
  }
  if ((await run('vite build', ['node_modules/vite/bin/vite.js', 'build', '--outDir', 'dist-next', '--emptyOutDir'])) !== 0) {
    console.error('[autobuild] giữ nguyên bản cũ vì build lỗi.');
    return;
  }
  try {
    swap();
    console.log('[autobuild] đã chuyển sang giao diện mới');
  } catch (e) {
    console.error('[autobuild] chép bản build lỗi, giữ bản cũ:', e);
  }
}
