import { lazy, Suspense, useEffect, useState } from 'react';
import type { ComponentType, LazyExoticComponent } from 'react';
import { CommandPalette } from './engine/CommandPalette';
import { LessonPage } from './engine/LessonPage';
import { SiteFooter, SiteHeader } from './engine/SiteChrome';
import { OPEN_PALETTE } from './engine/theme';
import { CoursePage } from './pages/Course';
import { Home, Library } from './pages/Home';
import { PathPage } from './pages/Path';
import { MePage } from './pages/Me';
import { ReviewPage } from './pages/Review';
import { PracticePage } from './pages/Practice';
import { ChallengesPage } from './pages/Challenges';
import { NativeChallengePage } from './pages/NativeChallenge';
import { IncidentsPage } from './pages/Incidents';
import { OptionalWorkspace } from './pages/OptionalWorkspace';
import { href, useRoute } from './router';
import { applyMeta } from './seo';

const CurriculumPage = lazy(() => import('./pages/Curriculum').then(module => ({ default: module.CurriculumPage })));

// In-progress workspaces must not prevent the rest of the application from loading.
// Vite adds a matching module to this map when its source file becomes available.
const workspaceModules = import.meta.glob<Record<string, unknown>>([
  './pages/Learning.tsx',
  './pages/Workshop.tsx',
  './pages/Analysis.tsx',
]);

function optionalWorkspace<Props extends object>(path: string, exportName: string, title: string): ComponentType<Props> | LazyExoticComponent<ComponentType<Props>> {
  const load = workspaceModules[path];
  if (!load) return () => <OptionalWorkspace title={title} />;
  return lazy(async () => {
    const module = await load();
    const Page = module[exportName] as ComponentType<Props> | undefined;
    if (!Page) throw new Error(`Workspace module ${path} does not export ${exportName}`);
    return { default: Page };
  });
}

const LearningPage = optionalWorkspace<Record<string, never>>('./pages/Learning.tsx', 'LearningPage', 'Không gian cá nhân');
const WorkshopPage = optionalWorkspace<{ labId?: string }>('./pages/Workshop.tsx', 'WorkshopPage', 'Xưởng Backend');
const AnalysisPage = optionalWorkspace<{ caseId?: string }>('./pages/Analysis.tsx', 'AnalysisPage', 'Phân tích Backend');

export function App() {
  const route = useRoute();
  const [palette, setPalette] = useState(false);

  useEffect(() => applyMeta(route), [route]);

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette((p) => !p);
      } else if (
        e.key === '/' &&
        !(e.target instanceof HTMLInputElement) &&
        !(e.target instanceof HTMLSelectElement) &&
        !(e.target instanceof HTMLTextAreaElement)
      ) {
        e.preventDefault();
        setPalette(true);
      }
    };
    const open = () => setPalette(true);
    window.addEventListener('keydown', on);
    window.addEventListener(OPEN_PALETTE, open);
    return () => {
      window.removeEventListener('keydown', on);
      window.removeEventListener(OPEN_PALETTE, open);
    };
  }, []);

  // Trang bài học là một "ứng dụng" riêng: rail chủ đề + mục lục + vùng học, không có header/footer của site
  if (route.name === 'curriculum' && route.lessonId) {
    return <><Suspense fallback={<div className="page" role="status">Đang mở không gian học…</div>}><CurriculumPage track={route.track} group={route.group} lessonId={route.lessonId} /></Suspense><CommandPalette open={palette} onClose={() => setPalette(false)} /></>;
  }

  if (route.name === 'lesson') {
    return (
      <>
        <LessonPage key={route.lesson.id} lesson={route.lesson} />
        <CommandPalette open={palette} onClose={() => setPalette(false)} />
      </>
    );
  }

  if (route.name === 'challenges' && route.challengeId) {
    if (route.challengeId.startsWith('lab-')) return <><NativeChallengePage key={route.challengeId} id={route.challengeId.slice(4)} /><CommandPalette open={palette} onClose={() => setPalette(false)} /></>;
    return <><ChallengesPage key={route.challengeId} id={route.challengeId} /><CommandPalette open={palette} onClose={() => setPalette(false)} /></>;
  }

  if (route.name === 'incidents' && route.runId) return <><IncidentsPage key={route.runId} runId={route.runId} /><CommandPalette open={palette} onClose={() => setPalette(false)} /></>;

  return (
    <div className="app">
      <SiteHeader route={route} />
      <main className={`main main-${route.name}`}>
        {route.name === 'home' && <Home />}
        {route.name === 'curriculum' && <Suspense fallback={<div className="page" role="status">Đang mở không gian học…</div>}><CurriculumPage track={route.track} group={route.group} /></Suspense>}
        {route.name === 'path' && <PathPage />}
        {route.name === 'library' && <Library />}
        {route.name === 'me' && <MePage />}
        {(route.name === 'learn' || route.name === 'workshop') && (
          <Suspense fallback={<div className="page" role="status">Đang mở không gian học…</div>}>
            {route.name === 'learn' ? <LearningPage /> : <WorkshopPage key={route.labId ?? 'catalog'} labId={route.labId} />}
          </Suspense>
        )}
        {route.name === 'review' && <ReviewPage />}
        {route.name === 'practice' && <PracticePage />}
        {route.name === 'analysis' && <Suspense fallback={<div className="page" role="status">Đang mở bài phân tích…</div>}><AnalysisPage key={route.caseId ?? 'catalog'} caseId={route.caseId} /></Suspense>}
        {route.name === 'challenges' && <ChallengesPage id={route.challengeId} />}
        {route.name === 'incidents' && <IncidentsPage />}
        {route.name === 'course' && <CoursePage key={route.course} sec={route.course} />}
        {route.name === 'notfound' && (
          <div className="page">
            <h1 className="page-title">Không tìm thấy trang</h1>
            <p className="muted">Đường dẫn “{route.path}” không tồn tại.</p>
            <a className="btn" href={href.home()}>
              ← Về trang chủ
            </a>
          </div>
        )}
      </main>
      <SiteFooter />
      <CommandPalette open={palette} onClose={() => setPalette(false)} />
    </div>
  );
}
