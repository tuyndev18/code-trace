import { useEffect, useState } from 'react';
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
import { href, useRoute } from './router';
import { applyMeta } from './seo';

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
        {route.name === 'path' && <PathPage />}
        {route.name === 'library' && <Library />}
        {route.name === 'me' && <MePage />}
        {route.name === 'review' && <ReviewPage />}
        {route.name === 'practice' && <PracticePage />}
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
