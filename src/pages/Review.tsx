import type { PracticeItem } from '../practice';
import type { PState } from '../engine/me';
import { ConfDots } from '../engine/Meter';
import { mastery } from '../engine/me';
import { PracticePage } from './Practice';

/** Các đường dẫn ôn tập cũ mở cùng phòng luyện, giữ query chặng để tương thích. */
export function ReviewPage() {
  const hasPhase = new URLSearchParams(window.location.search).has('phase');
  return <PracticePage defaultMode={hasPhase ? 'mix' : 'due'} />;
}

export function MasteryLegend() {
  return <span className="legend-row muted small" aria-label="Mức độ đã luyện"><i className="cdot c2" /> đã nắm <i className="cdot c1" /> đang luyện <i className="cdot c0" /> cần thử lại <i className="cdot cx" /> chưa làm</span>;
}

/** Chỉ dùng cho câu theo bài; bài của module không kéo dài điều kiện nắm bài. */
export function PhaseDots({items,state,today}:{items:PracticeItem[];state:Map<string,Pick<PState,'result'|'interval'|'dueDay'>>;today:string}) {
  const own=items.filter((it)=>!it.moduleOnly);
  return <ConfDots levels={own.map((it)=>mastery(state.get(it.id)))} due={own.map((it)=>(state.get(it.id)?.dueDay??'9')<=today)} />;
}
