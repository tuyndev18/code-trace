import { useState } from 'react';
import { CHALLENGES, type Challenge } from '../challenges/model.mjs';
import { NATIVE_GROUPS, NATIVE_LESSONS, nativeQuestions } from '../challenges/native';
import type { ChallengeData } from '../challenges/api';
import { LEVELS, SECTION_LABEL } from '../engine/types';
import { LEVEL_COLOR } from '../lessons/track';
import { lessonById } from '../lessons';
import { href } from '../router';
import { type JRow, type JState } from './Journey';
import { ChallengeRoadmap } from '../challenges/ChallengeRoadmap';
import { CHALLENGE_GROUPS } from '../challenges/catalog';
import { ProgressBar } from './Home';

export function ChallengeCatalog({ data }: { data: ChallengeData }) {
  const [topic, setTopic] = useState('Tất cả');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const [destination, setDestination] = useState<{ key: string; serial: number }>();
  const nativeProgress = (data.lessonProgress ?? []).filter((p) => !p.needsRecheck);
  const done = nativeProgress.length + data.progress.filter((p) => p.solved).length;
  const total = NATIVE_LESSONS.length + CHALLENGES.length;
  const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').toLowerCase();
  const next = NATIVE_GROUPS.flatMap((g) => g.ids).map(lessonById).find((l) => l && !nativeProgress.some((p) => p.lessonId === l.id));
  const nativeDone = (id: string) => nativeProgress.find((p) => p.lessonId === id);
  const bonusDone = (id: string) => data.progress.find((p) => p.challengeId === id);
  const matches = (title: string, description: string, section: string, complete: boolean, due?: string) => (topic === 'Tất cả' || section === topic) && fold(`${title} ${description}`).includes(fold(query)) && (status === 'all' || (status === 'new' ? !complete : Boolean(due && due <= data.today)));
  const rows: JRow[] = CHALLENGE_GROUPS.map((g, i) => {
    const lessons = g.ids.map(lessonById).filter((l) => l !== undefined);
    const bonus = g.cases;
    const visible = lessons.filter((l) => matches(l.title, l.summary, l.section, Boolean(nativeDone(l.id)), nativeDone(l.id)?.dueDay));
    const bonusVisible = bonus.filter((c) => { const l = lessonById(c.lessonIds[0]); return matches(c.title, c.description, l?.section ?? '', Boolean(bonusDone(c.id)?.solved), bonusDone(c.id)?.dueDay ?? undefined); });
    const nativeEntries = visible.map((l) => ({ state: (nativeDone(l.id) ? 'done' : l.id === next?.id ? 'next' : 'todo') as JState,
      entry: { id: `lab-${l.id}`, title: l.title, summary: l.summary, href: href.challenges(`lab-${l.id}`), minutes: Math.max(12, nativeQuestions(l.id).length * 5),
        meta: `${SECTION_LABEL[l.section]} · ${nativeQuestions(l.id).length} kiểm chứng${nativeDone(l.id)?.dueDay && nativeDone(l.id)!.dueDay <= data.today ? ' · ↻ đến hạn ôn' : ''}` } }));
    const bonusEntry = (c: Challenge) => ({ state: (bonusDone(c.id)?.transferred ? 'mastered' : bonusDone(c.id)?.solved ? 'done' : 'todo') as JState,
      entry: { id: c.id, title: c.title, summary: c.description, href: href.challenges(c.id), minutes: c.minutes, meta: 'Ca tổng hợp · chẩn đoán → sửa → đo trade-off' } });
    return { key: g.key, n: i + 1, kicker: `${g.level} · chặng ${i + 1}`, title: g.title, desc: g.goal, color: LEVEL_COLOR[g.level],
      done: lessons.filter((l) => nativeDone(l.id)).length + bonus.filter((c) => bonusDone(c.id)?.solved).length,
      total: lessons.length + bonus.length, doneLabel: 'đã giải & kiểm chứng',
      groups: [...(nativeEntries.length ? [{ title: 'Thử thách vận dụng theo từng bài học', lessons: nativeEntries }] : []), ...(bonusVisible.length ? [{ title: 'Ca tối ưu tổng hợp', lessons: bonusVisible.map(bonusEntry) }] : [])],
    };
  }).filter((r) => r.groups.length > 0);
  return <>
    <div className="path-progress ch-roadmap-progress"><div><ProgressBar value={done} total={total} /><small>Đã hoàn thành {done}/{total} thử thách</small></div>{next && <a className="btn is-primary" href={href.challenges(`lab-${next.id}`)}>{done ? 'Tiếp tục lộ trình →' : 'Bắt đầu lộ trình →'}</a>}</div>
    <div className="ch-roadmap-levels ch-four-levels" aria-label="Từ cơ bản đến nâng cao">{LEVELS.map((level, i) => {
      const group = NATIVE_GROUPS.find((g) => g.level === level.id);
      return <a key={level.id} href={`#step-${group?.key}`} onClick={(e) => { if (group && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) { e.preventDefault(); setDestination((old) => ({ key: group.key, serial: (old?.serial ?? 0) + 1 })); } }} style={{ color: LEVEL_COLOR[level.id] }}><span>{i+1}</span><b>{level.id}</b><small>{level.years} · {NATIVE_LESSONS.filter((l) => l.level === level.id).length} thử thách theo bài</small></a>;
    })}</div>
    <details className="ch-roadmap-filters"><summary>Tìm nhanh hoặc lọc theo nhóm kiến thức</summary><div className="ch-catalog-tools"><label>Tìm bài toán<input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Ví dụ: mất cập nhật, deadlock, cache…" /></label><label>Nhóm kiến thức<select value={topic} onChange={(e) => setTopic(e.target.value)}><option>Tất cả</option>{Object.entries(SECTION_LABEL).filter(([id]) => NATIVE_LESSONS.some((l) => l.section === id)).map(([id,title]) => <option key={id} value={id}>{title}</option>)}</select></label><label>Tiến độ<select value={status} onChange={(e) => setStatus(e.target.value)}><option value="all">Tất cả</option><option value="new">Chưa giải xong</option><option value="due">Đến hạn ôn</option></select></label></div></details>
    <ChallengeRoadmap rows={rows} destination={destination} />
    {rows.length === 0 && <p className="ch-empty">Không có bài phù hợp bộ lọc. Hãy đổi từ khóa hoặc nhóm kiến thức.</p>}
  </>;
}
