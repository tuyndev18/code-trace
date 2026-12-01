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
    <details><summary>Xem dữ kiện và luồng xử lý ban đầu</summary><div className="ch-intake-columns"><section><h3>Dữ kiện nhận bàn giao</h3><pre>{brief?.evidence}</pre></section><section><h3>Luồng xử lý hiện tại</h3><pre>{brief?.before}</pre></section></div></details>
    <section><h3>Điều gì phải giữ đúng khi sửa?</h3><p>{brief?.invariant}</p></section>
    <div className="ch-intake-action"><button className="btn is-primary" onClick={onStart}>Tái hiện sự cố để chẩn đoán →</button><p>Mô phỏng sẽ dừng tại lúc hàng chờ bắt đầu rõ. Bạn có thể tua về đầu hoặc tiến từng bước.</p></div>
    <details><summary>Ôn kiến thức cần dùng</summary><div className="chip-row">{c.lessonIds.map(lessonById).filter((l) => l !== undefined).map((l) => <a className="btn" key={l.id} href={href.lesson(l)}>{l.title} →</a>)}</div></details>
  </article>;
}

export function CaseDiagnosis({ challenge: c, baseline, suspect, onSuspect, reason, onReason, onContinue }: { challenge: Challenge; baseline: ExperimentResult; suspect: string; onSuspect: (s: string) => void; reason: string; onReason: (s: string) => void; onContinue: () => void }) {
  const b = CASE_BRIEFS[c.id];
  return <section className="ch-diagnosis"><h2>Vấn đề nằm ở đâu?</h2><p>{b?.incident}</p><details><summary>Chưa biết bắt đầu? Xem câu hỏi gợi ý</summary><ol>{b?.diagnose.map((q) => <li key={q}>{q}</li>)}</ol></details><div className="ch-field"><label htmlFor="ch-suspect">Thành phần đáng nghi nhất</label><select id="ch-suspect" value={suspect} onChange={(e) => onSuspect(e.target.value)}><option value="">Chọn sau khi quan sát</option>{baseline.stages.map((s) => <option key={s.label}>{s.label}</option>)}</select></div><div className="ch-field"><label htmlFor="ch-diagnosis-reason">Bạn đã quan sát thấy điều gì?</label><textarea id="ch-diagnosis-reason" value={reason} onChange={(e) => onReason(e.target.value)} rows={4} placeholder="Tôi thấy… nên nghi ngờ…" /></div><button className="btn is-primary" disabled={!suspect || reason.trim().length < 15} onClick={onContinue}>Chọn cách khắc phục</button><p className="ch-input-note">Nêu một dữ kiện cụ thể, ít nhất 15 ký tự. Bạn sẽ kiểm tra giả thuyết ở bước tiếp theo.</p></section>;
}
