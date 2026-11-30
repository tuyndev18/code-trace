import type { Phase } from '../lessons/track';
import { lessonItems, phaseItems } from '../practice';
import { href } from '../router';
import { mastery, useMeReady, usePractice } from './me';
import { PracticeCard } from './PracticeCard';

/**
 * Cuối bài: luyện ngay các câu tình huống gắn với bài này (chấm tại chỗ, có giải thích),
 * rồi mời luyện cả chặng. Không đăng nhập vẫn làm được, chỉ không lưu kết quả.
 */
export function LessonPractice({ lessonId, phase }: { lessonId: string; phase?: Phase }) {
  const ready = useMeReady();
  const state = usePractice();
  const own = lessonItems(lessonId);
  // Ưu tiên trắc nghiệm (làm nhanh tại chỗ); câu phỏng vấn để dành cho trang Luyện tập
  const pick = [...own.filter((it) => it.kind !== 'open'), ...own.filter((it) => it.kind === 'open')].slice(0, 3);
  const all = phase ? phaseItems(phase.key) : [];
  if (!pick.length && !all.length) return null;
  const ok = all.filter((it) => mastery(state.get(it.id)) === 2).length;
  return (
    <section className="sum-card lp">
      <div className="lp-head">
        <h2>🎯 Luyện tập</h2>
        {phase && all.length > 0 && (
          <a className="btn" href={href.review(phase.key)} title={`Chặng ${phase.n}: ${phase.title}`}>
            Cả chặng {phase.n} · {ready ? `${ok}/${all.length} vững` : `${all.length} câu`} →
          </a>
        )}
      </div>
      {pick.map((it) => (
        <PracticeCard key={it.id} item={it} prev={state.get(it.id)} compact />
      ))}
      {!ready && <p className="muted small">🔒 Đăng nhập để lưu kết quả và được nhắc ôn lại đúng lúc.</p>}
    </section>
  );
}
