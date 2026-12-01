import { useEffect, useRef, useState } from 'react';
import type { AnalysisDraft } from './model';
import { RELATION_LABELS } from './model';
import type { AnalysisCase, DiagramEdge, DiagramKind, Exercise } from './types';
import './guide.css';

export interface AnalysisGuideProps {
  scenario: AnalysisCase;
  exercise: Exercise;
  draft: AnalysisDraft;
  onAddNodes: (ids: string[]) => void;
  onStartLink: (edge: DiagramEdge) => void;
  onCheck: () => void;
  onUpdate: (draft: AnalysisDraft) => void;
  initialStep?: number;
  onStepChange?: (step: number) => void;
}

const QUESTIONS: { kind: DiagramKind; text: string; explanation: string }[] = [
  { kind: 'sequence', text: 'Ai gửi thông điệp gì cho ai, theo thứ tự nào?', explanation: 'Đây là góc nhìn tương tác theo thời gian của sequence.' },
  { kind: 'usecase', text: 'Tác nhân nào muốn đạt mục tiêu gì trong phạm vi hệ thống?', explanation: 'Đây là góc nhìn tác nhân, mục tiêu và ranh giới của use case.' },
  { kind: 'state', text: 'Một đối tượng được phép đổi trạng thái khi sự kiện nào xảy ra?', explanation: 'Đây là góc nhìn vòng đời của một đối tượng trong state machine.' },
  { kind: 'activity', text: 'Quy trình rẽ nhánh, lặp lại và kết thúc như thế nào?', explanation: 'Đây là góc nhìn luồng công việc của activity.' },
];
const STEPS = ['Câu hỏi', 'Thành phần', 'Luồng chính', 'Ngoại lệ', 'Tự kiểm tra'];
const CHEAT: Record<DiagramKind, string> = {
  sequence: 'Đọc từ trên xuống. Mũi tên là thông điệp; nét đứt là kết quả trả về. Tách riêng các kịch bản lỗi.',
  usecase: 'Tác nhân là người dùng hoặc hệ thống bên ngoài. Include nối mục tiêu tới việc luôn phải làm. Extend nối việc chỉ phát sinh khi có điều kiện tới mục tiêu gốc.',
  state: 'Chọn một đối tượng. Mỗi chuyển trạng thái cần sự kiện, điều kiện và tác động. Điểm kết thúc không có đường đi ra.',
  activity: 'Ô là công việc; hình thoi là quyết định. Gắn điều kiện cho các đường ra và giữ cả lối thành công lẫn thất bại.',
};
const SCOPE: Record<DiagramKind, { prompt: string; placeholder: string }> = {
  sequence: { prompt: 'Chốt một yêu cầu cụ thể: nó bắt đầu, kết thúc ở đâu và gọi ra những bên nào?', placeholder: 'Request hoặc sự kiện bắt đầu…\nKết quả kết thúc cần quan sát…\nBên ngoài hệ thống và điều cần xác nhận…' },
  usecase: { prompt: 'Vẽ ranh giới hệ thống trước, rồi xác định ai ở ngoài biên và mục tiêu nào thuộc phạm vi.', placeholder: 'Hệ thống chịu trách nhiệm…\nVai trò bên ngoài tương tác…\nMục tiêu không thuộc phạm vi hoặc cần hỏi lại…' },
  state: { prompt: 'Chọn đúng một đối tượng có định danh và một đơn vị vòng đời cần theo dõi.', placeholder: 'Đối tượng và định danh đang theo dõi…\nMột vòng đời bắt đầu/kết thúc khi…\nPhân biệt với vòng đời liên quan nào…' },
  activity: { prompt: 'Xác định điểm vào, điểm ra và các điều kiện phải đúng trước khi quy trình chạy.', placeholder: 'Sự kiện đưa công việc vào quy trình…\nĐiều kiện tiên quyết…\nKết quả hoặc điểm dừng cần đạt…' },
};
const clampStep = (value: number) => Math.max(0, Math.min(4, Math.trunc(Number.isFinite(value) ? value : 0)));

export function AnalysisGuide({ scenario, exercise, draft, onAddNodes, onStartLink, onCheck, onUpdate, initialStep = 0, onStepChange }: AnalysisGuideProps) {
  const [step, setStep] = useState(() => clampStep(initialStep));
  const [question, setQuestion] = useState<DiagramKind | null>(null);
  const [selected, setSelected] = useState<string[]>(() => [...draft.document.nodes]);
  const heading = useRef<HTMLHeadingElement>(null), previousStep = useRef(step);
  useEffect(() => {
    if (previousStep.current === step) return;
    previousStep.current = step;
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: 'nearest' });
  }, [step]);
  const go = (next: number) => { const value = clampStep(next); setStep(value); onStepChange?.(value); };
  const first = exercise.reference.edges[0];
  const nodeName = (id: string) => exercise.nodes.find((node) => node.id === id)?.label ?? id;
  const actionName = (id: string) => exercise.actions.find((action) => action.id === id)?.label ?? id;
  const branchName = (id: string) => exercise.branches.find((branch) => branch.id === id)?.label ?? id;
  const notAdded = selected.filter((id) => !draft.document.nodes.includes(id));
  const componentLabel = exercise.kind === 'state' ? 'trạng thái của cùng một đối tượng' : exercise.kind === 'activity' ? 'công việc và điểm quyết định' : exercise.kind === 'usecase' ? 'tác nhân và mục tiêu' : 'bên tham gia tương tác';
  const done = [question === exercise.kind, selected.length > 0 && !notAdded.length, draft.document.edges.length > 0, Boolean(draft.notes.tests.trim()), exercise.reviewPrompts.every((_, i) => draft.reviewed.includes(i))];
  const changeTests = (tests: string) => onUpdate({ ...draft, notes: { ...draft.notes, tests } });
  return <section className="al-guide" aria-label="Định hướng phân tích từng bước">
    <nav className="ag-progress" aria-label="Năm bước phân tích">{STEPS.map((title, index) => <button type="button" key={title} aria-current={step === index ? 'step' : undefined} aria-label={`Bước ${index + 1}: ${title}${done[index] ? ', đã thao tác' : ''}`} onClick={() => go(index)}><span>{done[index] ? '✓' : index + 1}</span><small>{title}</small></button>)}</nav>
    <div className="ag-body">
      <p className="ag-step-label">Bước {step + 1} / 5</p>
      <h3 ref={heading} tabIndex={-1}>{['Bắt đầu bằng một câu hỏi.', 'Chọn các thành phần cần vẽ.', 'Vẽ trường hợp thông thường.', 'Xét điều gì xảy ra khi có lỗi.', 'Tự kiểm tra cách giải.'][step]}</h3>
      {step === 0 && <>
        <p>Với bài “{exercise.title}”, câu hỏi nào là trọng tâm của dạng biểu đồ này?</p>
        <fieldset className="ag-questions"><legend className="ag-sr-only">Chọn góc nhìn phân tích</legend>{QUESTIONS.map((option) => <label key={option.kind} className={question === option.kind ? 'is-selected' : ''}><input type="radio" name={`guide-question-${scenario.id}-${exercise.kind}`} checked={question === option.kind} onChange={() => setQuestion(option.kind)}/><span>{option.text}</span></label>)}</fieldset>
        <div className={`ag-answer-feedback ${question === exercise.kind ? 'is-correct' : ''}`} aria-live="polite">{question && (question === exercise.kind ? 'Đúng hướng. Dùng câu hỏi này để đọc lại dữ kiện hồ sơ.' : `${QUESTIONS.find((option) => option.kind === question)?.explanation} Hãy chọn lại theo dạng biểu đồ đang luyện.`)}</div>
        <details className="ag-scope"><summary>Ghi phạm vi phân tích</summary><p>{SCOPE[exercise.kind].prompt}</p><label className="ag-test-label">Phạm vi & điều cần xác nhận<textarea rows={3} maxLength={6000} value={draft.notes.assumptions} placeholder={SCOPE[exercise.kind].placeholder} onChange={(event) => onUpdate({ ...draft, notes: { ...draft.notes, assumptions: event.target.value } })}/></label><p className="ag-small">Lưu vào ghi chú giả định của bài · {draft.notes.assumptions.length}/6000</p></details>
        <details className="ag-evidence"><summary>Đọc bối cảnh và dữ kiện của bài</summary><p>{scenario.context}</p>{scenario.artifacts.map((artifact) => <details key={artifact.id}><summary>{artifact.title}</summary><pre>{artifact.body}</pre></details>)}</details>
      </>}
      {step === 1 && <>
        <p>Chọn các {componentLabel} có trong yêu cầu, rồi bấm Đưa lên bàn vẽ.</p>
        <fieldset className="ag-node-options"><legend className="ag-sr-only">Thành phần cần đưa lên bàn vẽ</legend>{exercise.nodes.map((node) => <label key={node.id}><input type="checkbox" checked={selected.includes(node.id)} onChange={(event) => setSelected((ids) => event.target.checked ? [...new Set([...ids, node.id])] : ids.filter((id) => id !== node.id))}/><span>{node.label}</span>{draft.document.nodes.includes(node.id) && <small>Đã có</small>}</label>)}</fieldset>
        <button type="button" className="ag-primary" disabled={!notAdded.length} onClick={() => onAddNodes(selected.filter((id) => exercise.nodes.some((node) => node.id === id)))}>Đưa lên bàn vẽ{notAdded.length ? ` · ${notAdded.length} mới` : ''}</button>
        <p className="ag-small">Sau khi thêm, kéo các thành phần để bố trí; dùng bảng thành phần để xóa mục không cần.</p>
      </>}
      {step === 2 && <>
        <p>{exercise.kind === 'usecase' ? 'Bắt đầu với một tác nhân và một mục tiêu. Chỉ thêm include hoặc extend khi đã rõ vì sao quan hệ đó cần tồn tại.' : exercise.kind === 'state' ? 'Theo dấu một đối tượng từ trạng thái đầu. Với mỗi sự kiện, hỏi điều kiện nào cho phép nó chuyển sang trạng thái tiếp theo.' : 'Theo dấu một trường hợp thành công từ đầu tới cuối. Nêu rõ ai chịu trách nhiệm và mốc nào phải xảy ra trước.'}</p>
        <details className="ag-notation"><summary>Nhắc lại cách đọc ký hiệu</summary><p>{CHEAT[exercise.kind]}</p></details>
        {first && <details className="ag-first-link"><summary>Cần một điểm bắt đầu?</summary><p><b>{nodeName(first.from)} {first.relation === 'association' ? '↔' : '→'} {nodeName(first.to)}</b></p><p>{actionName(first.action)}</p><small>{RELATION_LABELS[first.relation]} · {branchName(first.branch)}</small><button type="button" className="ag-secondary" onClick={() => onStartLink({ ...first })}>Thử vẽ bước này</button></details>}
        <p className="ag-small">Bạn đang có {draft.document.edges.length} liên kết. Mở rộng luồng bằng dữ kiện, không chỉ sao chép hình.</p>
      </>}
      {step === 3 && <>
        <p>Nếu lỗi, lặp thông điệp hoặc có hai thao tác cạnh tranh, luồng vừa dựng còn giữ đúng ràng buộc không?</p>
        <div className="ag-branches" aria-label="Các nhánh trong bài">{exercise.branches.map((branch) => <span key={branch.id}>{branch.label}</span>)}</div>
        <details className="ag-constraints"><summary>Ràng buộc để đối chiếu · {scenario.constraints.length}</summary><ul>{scenario.constraints.map((constraint) => <li key={constraint}>{constraint}</li>)}</ul></details>
        <label className="ag-test-label">Viết một ca kiểm thử<textarea rows={6} maxLength={6000} value={draft.notes.tests} onChange={(event) => changeTests(event.target.value)} placeholder={'Ban đầu: trạng thái và dữ liệu đang có…\nKhi: sự kiện hoặc lỗi xảy ra…\nKết quả cần đúng: điều quan sát được để kiểm chứng…'}/></label>
        <p className="ag-small">Lưu cùng ghi chú bài làm · {draft.notes.tests.length}/6000</p>
      </>}
      {step === 4 && <>
        <p>Đọc từng câu hỏi và đánh dấu khi cách giải của bạn đã trả lời được. Phần này giúp tự kiểm tra, không cộng thêm điểm.</p>
        <div className="ag-review">{exercise.reviewPrompts.map((prompt, index) => <label key={prompt}><input type="checkbox" checked={draft.reviewed.includes(index)} onChange={(event) => onUpdate({ ...draft, reviewed: event.target.checked ? [...new Set([...draft.reviewed, index])] : draft.reviewed.filter((value) => value !== index) })}/><span>{prompt}</span></label>)}</div>
        <p className="ag-small">{draft.reviewed.length}/{exercise.reviewPrompts.length} câu đã tự đối chiếu. Kiểm tra sơ đồ để xem chính xác phần thiếu và phần cần sửa.</p>
      </>}
    </div>
    <footer className="ag-navigation"><button type="button" className="ag-secondary" disabled={step === 0} onClick={() => go(step - 1)}>Trước</button>{step < 4 ? <button type="button" className="ag-primary" onClick={() => go(step + 1)}>Tiếp tục</button> : <button type="button" className="ag-primary" onClick={onCheck}>Kiểm tra sơ đồ và nhận góp ý</button>}</footer>
  </section>;
}
