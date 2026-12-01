import type { Challenge, ExperimentResult } from './model.mjs';
import { CASE_BRIEFS } from './briefs';
import { lessonById } from '../lessons';
import { href } from '../router';

export function CaseIntake({ challenge: c, onStart }: { challenge: Challenge; onStart: () => void }) {
  const brief = CASE_BRIEFS[c.id];
  return <article className="ch-intake">
    <span className="ch-eyebrow">BẠN ĐANG NHẬN MỘT CA SỰ CỐ</span><h2>{c.title}</h2>
    <section><h3>Hệ thống đang làm gì?</h3><p>{brief?.system ?? c.description}</p></section>
    <section className="ch-incident"><h3>Người dùng đang gặp gì?</h3><p>{brief?.incident ?? c.description}</p></section>
    <div className="ch-intake-columns"><section><h3>Dữ kiện nhận bàn giao</h3><pre>{brief?.evidence}</pre></section><section><h3>Luồng xử lý hiện tại</h3><pre>{brief?.before}</pre></section></div>
    <section><h3>Điều gì phải giữ đúng khi sửa?</h3><p>{brief?.invariant}</p></section>
    <div className="ch-intake-action"><button className="btn is-primary" onClick={onStart}>Tái hiện sự cố để chẩn đoán →</button><p>Mô phỏng sẽ dừng tại lúc hàng chờ bắt đầu rõ. Bạn có thể tua về đầu hoặc tiến từng bước.</p></div>
    <details><summary>Ôn kiến thức cần dùng</summary><div className="chip-row">{c.lessonIds.map(lessonById).filter((l) => l !== undefined).map((l) => <a className="btn" key={l.id} href={href.lesson(l)}>{l.title} →</a>)}</div></details>
  </article>;
}

export function CaseDiagnosis({ challenge: c, baseline, suspect, onSuspect, reason, onReason, onContinue }: { challenge: Challenge; baseline: ExperimentResult; suspect: string; onSuspect: (s: string) => void; reason: string; onReason: (s: string) => void; onContinue: () => void }) {
  const b = CASE_BRIEFS[c.id];
  return <section className="ch-diagnosis"><span className="ch-eyebrow">CHƯA CHỌN CÁCH SỬA · TÌM BẰNG CHỨNG TRƯỚC</span><h2>Bạn chẩn đoán nghẽn ở đâu?</h2><p>{b?.incident}</p><ol>{b?.diagnose.map((q) => <li key={q}>{q}</li>)}</ol><div className="ch-field"><label htmlFor="ch-suspect">Thành phần đáng nghi nhất</label><select id="ch-suspect" value={suspect} onChange={(e) => onSuspect(e.target.value)}><option value="">Chọn sau khi quan sát</option>{baseline.stages.map((s) => <option key={s.label}>{s.label}</option>)}</select></div><div className="ch-field"><label htmlFor="ch-diagnosis-reason">Bằng chứng và giả thuyết của bạn</label><textarea id="ch-diagnosis-reason" value={reason} onChange={(e) => onReason(e.target.value)} rows={4} placeholder="Tại bước nào hàng chờ tăng? Thành phần nào còn rảnh? Vì sao bạn nghi ngờ thành phần này?" /></div><button className="btn is-primary" disabled={!suspect || reason.trim().length < 15} onClick={onContinue}>Từ chẩn đoán → chọn cách khắc phục</button><p className="ch-input-note">Nêu ít nhất một bằng chứng. Chẩn đoán là giả thuyết để kiểm chứng, chưa phải kết luận chắc chắn.</p></section>;
}
