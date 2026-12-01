import { existsSync } from 'node:fs';
import { Router } from 'express';
import { requireUser } from './auth.mjs';
import { db } from './db.mjs';

// Load this optional feature on demand so unfinished workshop wiring cannot
// prevent authentication and the other APIs from starting. Implementation errors
// propagate through Express instead of being disguised as an unavailable source.
const source = new URL('./workshop.mjs', import.meta.url);
let implementation;
async function loadWorkshop() {
  if (!existsSync(source)) return null;
  if (!implementation) {
    implementation = import(source.href).then((module) => {
      if (typeof module.workshopRouter !== 'function' || typeof module.exportWorkshopRuns !== 'function') {
        throw new Error('workshop.mjs must export workshopRouter and exportWorkshopRuns');
      }
      return module;
    });
  }
  return implementation;
}

export const workshopRouter = Router();
workshopRouter.use(requireUser);
workshopRouter.use(async (req, res, next) => {
  const module = await loadWorkshop();
  if (module) return module.workshopRouter(req, res, next);
  res.status(503).json({
    error: 'workshop_unavailable',
    message: 'Xưởng thực hành chưa sẵn sàng. Các bài học và phần luyện tập hiện tại vẫn hoạt động.',
  });
});

export async function exportWorkshopRuns(userId) {
  const module = await loadWorkshop();
  if (module) return module.exportWorkshopRuns(userId);
  // Preserve existing account data in exports even while the executor is absent.
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workshop_runs'").get();
  return exists ? db.prepare(`
    SELECT id, lab_id, revision, state, created_at, updated_at, completed_at
    FROM workshop_runs WHERE user_id = ? ORDER BY created_at, id
  `).all(userId) : [];
}
