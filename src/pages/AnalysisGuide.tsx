import { useState } from 'react';
import type { AnalysisDraft } from '../analysis/model';
import type { AnalysisCase, DiagramEdge, DiagramKind, Exercise } from '../analysis/types';

const QUESTIONS: Record<DiagramKind, string> = {
  sequence: 'Ai gửi thông điệp cho ai, theo thứ tự nào?',
  usecase: 'Ai cần đạt mục tiêu gì trong phạm vi hệ thống?',
  state: 'Một đối tượng đổi trạng thái khi sự kiện nào xảy ra?',
  activity: 'Quy trình có những bước và nhánh quyết định nào?',
};
const STEPS = ['Chọn góc nhìn', 'Tìm thành phần', 'Vẽ luồng chính', 'Xét ngoại lệ', 'Tự kiểm tra'];
const INSTRUCTIONS: Record<DiagramKind, [string, string, string]> = {
  sequence: ['Tìm tác nhân khởi phát, service xử lý, nơi lưu dữ liệu và hệ thống ngoài.', 'Đọc yêu cầu như một cuộc hội thoại. Mỗi lần chuyển trách nhiệm tạo một thông điệp; thời gian đi từ trên xuống.', 'Tách timeout, gửi lặp và phản hồi trễ thành nhánh; xác định commit nào phải xảy ra trước phản hồi.'],
  usecase: ['Gạch chân vai trò bên ngoài và các mục tiêu họ cần đạt. Service, DB bên trong không phải tác nhân.', 'Nối tác nhân với mục tiêu. Chỉ dùng include cho hành vi luôn cần và extend cho phần phát sinh có điều kiện.', 'Kiểm tra quyền, điều kiện trước/sau và mục tiêu tùy chọn; thứ tự gọi API thuộc sequence.'],
  state: ['Chọn một thực thể: đơn, reservation, job hay phiên xử lý. Liệt kê trạng thái có ý nghĩa với thực thể đó.', 'Mỗi mũi tên cần sự kiện, guard và tác động. Phân biệt “chưa rõ kết quả” với “đã thất bại”.', 'Xét sự kiện trùng, sự kiện đến muộn và hai lệnh cạnh tranh. Trạng thái cuối không được bị mở lại tùy ý.'],
  activity: ['Tìm điểm bắt đầu, các tác vụ, câu hỏi quyết định và kết quả kết thúc.', 'Vẽ đường thành công trước. Chỗ nào có câu hỏi đúng/sai cần nút quyết định và guard trên đường ra.', 'Mỗi quyết định cần đủ các đường đi. Lỗi trước commit, rollback và retry phải có điểm tiếp tục rõ.'],
};
export function AnalysisGuide({ scenario, exercise: e, draft, onAddNodes, onStartLink, onCheck, onUpdate }: {
  scenario: AnalysisCase; exercise: Exercise; draft: AnalysisDraft;
  onAddNodes: (ids: string[]) => void; onStartLink: (edge: DiagramEdge) => void;
  onCheck: () => void; onUpdate: (draft: AnalysisDraft) => void;
}) {
  const [step, setStep] = useState(0), [choice, setChoice] = useState<DiagramKind | null>(null);
  const [selected, setSelected] = useState<string[]>([]), [added, setAdded] = useState(false);
  const first = e.reference.edges[0];
  const label = (id: string) => e.nodes.find((node) => node.id === id)?.label ?? id;
  return <div className="al-guide">
    <div className="al-guide-progress" aria-label={`Bước ${step + 1} trên ${STEPS.length}`}>{STEPS.map((title, i) => <button key={title} aria-label={`Bước ${i + 1}: ${title}`} aria-current={step === i ? 'step' : undefined} className={step === i ? 'is-on' : step > i ? 'is-done' : ''} onClick={() => setStep(i)}>{i + 1}</button>)}</div>
    <span className="al-guide-step">BƯỚC {step + 1}/{STEPS.length}</span><h3>{STEPS[step]}</h3>
    {step === 0 && <><p>Biểu đồ đang luyện cần trả lời câu hỏi nào?</p><div className="al-guide-choices">{(Object.entries(QUESTIONS) as [DiagramKind, string][]).map(([kind, question]) => <button key={kind} className={choice === kind ? 'is-selected' : ''} onClick={() => setChoice(kind)}>{question}</button>)}</div>{choice && <p role="status" className={choice === e.kind ? 'al-guide-correct' : 'al-guide-explain'}>{choice === e.kind ? 'Đúng góc nhìn. Tiếp theo, trích thành phần từ hồ sơ.' : `Đó là góc nhìn ${choice === 'sequence' ? 'tuần tự' : choice === 'state' ? 'máy trạng thái' : choice === 'usecase' ? 'use case' : 'hoạt động'}. Bài hiện tại tập trung vào: ${QUESTIONS[e.kind]}`}</p>}<details><summary>Yêu cầu đang phân tích</summary><p>{e.goal}</p><p>{scenario.summary}</p></details></>}
    {step === 1 && <><p>{INSTRUCTIONS[e.kind][0]}</p><div className="al-guide-node-list">{e.nodes.map((node) => <label key={node.id}><input type="checkbox" checked={selected.includes(node.id)} onChange={(event) => { setAdded(false); setSelected((ids) => event.target.checked ? [...ids, node.id] : ids.filter((id) => id !== node.id)); }}/>{node.label}</label>)}</div><button className="al-primary al-full" disabled={!selected.length} onClick={() => { onAddNodes(selected); setAdded(true); }}>Đưa thành phần đã chọn lên bàn vẽ</button>{added && <p role="status" className="al-guide-correct">Đã thêm. Bạn có thể di chuyển và nối chúng ngay trên hình.</p>}<details><summary>Dữ kiện để đối chiếu</summary><p>{scenario.context}</p></details></>}
    {step === 2 && <><p>{INSTRUCTIONS[e.kind][1]}</p><div className="al-guide-do"><b>Thao tác trên bàn vẽ</b><p>Kéo từ chấm nối của thành phần đầu đến thành phần tiếp theo, rồi đặt hành động và điều kiện.</p></div><details><summary>Gợi ý mũi tên đầu tiên</summary><p><b>{label(first.from)}</b> đến <b>{label(first.to)}</b></p><p>{e.actions.find((action) => action.id === first.action)?.label}</p><button className="al-outline al-full" onClick={() => onStartLink(first)}>Thử vẽ bước này</button></details><p className="al-guide-note">Tiếp tục với các bước bạn suy ra từ hồ sơ; chưa cần mở toàn bộ đáp án.</p></>}
    {step === 3 && <><p>{INSTRUCTIONS[e.kind][2]}</p><div className="al-guide-branches">{e.branches.filter((branch) => branch.id !== 'main').map((branch) => <span key={branch.id}>{branch.label}</span>)}</div><details><summary>Ràng buộc cần giữ</summary><ul>{scenario.constraints.map((constraint) => <li key={constraint}>{constraint}</li>)}</ul></details><label className="al-guide-field">Một ca kiểm thử ngoại lệ<textarea rows={5} maxLength={6000} value={draft.notes.tests} onChange={(event) => onUpdate({ ...draft, notes: { ...draft.notes, tests: event.target.value } })} placeholder="Given trạng thái ban đầu… When sự kiện lỗi/trùng… Then điều gì phải giữ nguyên?"/></label></>}
    {step === 4 && <><p>Dùng câu hỏi của hồ sơ để kiểm tra lập luận trước khi đối chiếu đáp án.</p>{e.reviewPrompts.map((prompt, i) => <label className="al-guide-review" key={prompt}><input type="checkbox" checked={draft.reviewed.includes(i)} onChange={(event) => onUpdate({ ...draft, reviewed: event.target.checked ? [...draft.reviewed, i] : draft.reviewed.filter((index) => index !== i) })}/>{prompt}</label>)}<button className="al-primary al-full" onClick={onCheck}>Kiểm tra sơ đồ và nhận góp ý</button><p className="al-guide-note">Phần kiểm tra chỉ ra quy tắc thiếu/sai. Những câu hỏi mở cần bạn tự bảo vệ bằng lập luận và bằng chứng.</p></>}
    <div className="al-guide-nav"><button className="al-outline" disabled={step === 0} onClick={() => setStep((value) => value - 1)}>Bước trước</button>{step < STEPS.length - 1 && <button className="al-primary" onClick={() => setStep((value) => value + 1)}>Tiếp tục</button>}</div>
  </div>;
}
