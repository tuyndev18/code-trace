import type { ReactNode } from 'react';
import type { Challenge } from './model.mjs';
import { challengeNavigation, groupForChallenge } from './catalog';
import { href, navigate } from '../router';
import { AccountButton } from '../engine/AccountButton';
import { ThemeButton } from '../engine/SiteChrome';
import { IconHome, IconRoute, IconChallenge, IconSearch, CourseIcon } from '../engine/Icons';
import { COURSES } from '../lessons/courses';
import { openPalette } from '../engine/theme';

export function ChallengeShell({ challenge: c, children, navigation, stageTitle }: { challenge: Pick<Challenge, "id" | "title">; children: ReactNode; navigation?: { title: string; ids: { id: string; title: string }[] }[]; stageTitle?: string }) {
  const groups = navigation ?? challengeNavigation;
  const entries = groups.flatMap((g) => g.ids);
  const pos = entries.findIndex((e) => e.id === c.id), previous = entries[pos - 1], next = entries[pos + 1];
  return <div className="ls ch-shell">
    <nav className="rail" aria-label="Điều hướng học tập"><a className="rail-btn" href={href.home()} aria-label="Trang chủ" data-tip="Trang chủ"><IconHome /></a><span className="rail-sep" /><div className="rail-scroll">{[...COURSES].sort((a, b) => a.order - b.order).map((course) => <a key={course.id} className="rail-btn" href={href.course(course.id)} aria-label={course.title} data-tip={course.title}><CourseIcon sec={course.id} /></a>)}</div><a className="rail-btn" href={href.path()} aria-label="Lộ trình học" data-tip="Lộ trình học"><IconRoute /></a><a className="rail-btn is-on" href={href.challenges()} aria-label="Lộ trình thử thách" data-tip="Lộ trình thử thách"><IconChallenge /></a><div className="rail-foot"><button className="rail-btn" onClick={openPalette} aria-label="Tìm bài học"><IconSearch /></button><ThemeButton className="rail-btn" /><AccountButton /></div></nav>
    <div className="lmain"><header className="ltop"><nav className="ltop-crumbs" aria-label="Vị trí"><a href={href.challenges()}>Lộ trình thử thách</a><span className="sep">›</span><span className="crumb-mod">{stageTitle ?? groupForChallenge(c.id)?.title}</span><span className="sep">›</span><h1 className="crumb-title">{c.title}</h1></nav><a className="ch-shell-back" href={href.challenges()}>← Tất cả thử thách</a></header><main className="lbody ch-body challenge-page">{children}</main>
      <footer className="part-nav"><div className="part-nav-side">{previous && <a className="btn" href={href.challenges(previous.id)}>← <span className="pn-label">Bài trước</span></a>}</div><label className="ch-picker"><span>Thử thách {pos + 1}/{entries.length}</span><select aria-label="Chọn thử thách trong lộ trình" value={c.id} onChange={(e) => navigate(href.challenges(e.target.value))}>{groups.map((stage) => <optgroup key={stage.title} label={stage.title}>{stage.ids.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</optgroup>)}</select></label><div className="part-nav-side is-right">{next && <a className="btn is-primary" href={href.challenges(next.id)}><span className="pn-label">Bài tiếp theo</span> →</a>}</div></footer>
    </div>
  </div>;
}
