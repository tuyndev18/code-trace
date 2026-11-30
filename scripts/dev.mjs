// Chạy cùng lúc server API (cổng 8787, tự khởi động lại khi sửa code) và Vite (cổng 5173).
//   npm run dev
// Dừng cả hai bằng Ctrl+C.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vite = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
const extra = process.argv.slice(2); // vd: npm run dev -- --port 5181

const procs = [
  spawn(process.execPath, ['--watch', 'server/index.mjs'], { cwd: ROOT, stdio: 'inherit' }),
  spawn(process.execPath, [vite, ...extra], { cwd: ROOT, stdio: 'inherit' }),
];

const stop = () => {
  for (const p of procs) if (!p.killed) p.kill();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const p of procs) p.on('exit', (code) => code && code !== 0 && stop());
