import type { Phase } from '../lessons/track';
import { lessonItems, phaseItems } from '../practice';
import { href } from '../router';
import { mastery, useMeReady, usePractice } from './me';
import { PracticeCard } from './PracticeCard';
import { lessonScore } from './mastery';

/**
 * Cuối bài: luyện ngay các câu tình huống gắn với bài này (chấm tại chỗ, có giải thích),
 * rồi mời luyện cả chặng. Không đăng nhập vẫn làm được, chỉ không lưu kết quả.
 */
export function LessonPractice({ lessonId, phase }: { lessonId: string; phase?: Phase }) {
  const ready = useMeReady();
  const state = usePractice();
  const own = lessonItems(lessonId);
  // Ưu tiên trắc nghiệm (làm nhanh tại chỗ); câu phỏng vấn để dành cho trang Luyện tập
  const pick = [...own.filter((it) => it.kind !== 'open'), ...own.filter((it) => it.kind === 'open')]; // đủ mọi câu của bài: làm đúng hết thì bài thành "đã nắm"
  const all = phase ? phaseItems(phase.key) : [];
  if (!pick.length && !all.length) return null;
  const own2 = lessonScore(lessonId, state);
  const ok = all.filter((it) => mastery(state.get(it.id)) === 2).length;
  return (
    <section className="sum-card lp-practice">
      <div className="lp-head">
        <h2>🎯 Luyện tập</h2>
        {phase && all.length > 0 && (
          <a className="btn" href={href.practice({phase:phase.key})} title={`Chặng ${phase.n}: ${phase.title}`}>
            Cả chặng {phase.n} · {ready ? `${ok}/${all.length} vững` : `${all.length} câu`} →
          </a>
        )}
      </div>
      {own2.total > 0 && (
        <p className={`lp-mastery ${own2.ok === own2.total ? "is-mastered" : ""}`}>
          {own2.ok === own2.total
            ? "★ Đã nắm bài này: làm đúng mọi câu luyện tập."
            : `Làm đúng cả ${own2.total} câu của bài để chuyển từ ✓ đã xem sang ★ đã nắm${ready ? ` (đang đúng ${own2.ok}/${own2.total})` : ""}.`}
        </p>
      )}
      {pick.map((it) => (
        <PracticeCard key={it.id} item={it} prev={state.get(it.id)} compact />
      ))}
      <a className="btn" href={href.practice({lesson:lessonId})}>Mở phòng luyện riêng cho bài này →</a>
      {!ready && <p className="muted small">Kết quả lưu trên trình duyệt này. Đăng nhập để dùng lịch ôn của tài khoản.</p>}
    </section>
  );
}
