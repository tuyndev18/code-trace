import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { KINDS, caseById } from '../analysis/catalog';
import { DiagramCanvas } from '../analysis/DiagramCanvas';
import { analyzeFeedback, type AnalysisFeedback, type FeedbackGap, type FeedbackProblem } from '../analysis/feedback';
import { diagramToPlantUml } from '../analysis/export';
import { analysisReport, createDraft, parseDraft, RELATION_LABELS, storageKey, type AnalysisDraft } from '../analysis/model';
import type { AnalysisCase, DiagramDocument, DiagramEdge, DiagramKind, Exercise, Relation } from '../analysis/types';
import { useAuth } from '../engine/auth';
import { href } from '../router';
import { AnalysisCatalog as Catalog } from '../analysis/AnalysisCatalog';
import { AnalysisGuide } from '../analysis/AnalysisGuide';
import './analysis.css';
import './analysis-app-style.css';

const KIND_TIP: Record<DiagramKind, string> = {
  sequence: 'Kéo thành phần để đổi cột. Kéo thông điệp để đổi thứ tự.',
  usecase: 'Tác nhân ở ngoài hệ thống. Kéo từ chấm nối để tạo quan hệ.',
  state: 'Kéo các trạng thái vào vị trí. Nối chúng bằng sự kiện và điều kiện.',
  activity: 'Dựng luồng chính trước, bổ sung quyết định và nhánh lỗi sau.',
};
const SHORT: Record<DiagramKind, string> = { sequence: 'Tuần tự', usecase: 'Chức năng', state: 'Trạng thái', activity: 'Quy trình' };
function Mark({ kind }: { kind: DiagramKind }) {
  return <svg width="24" height="24" viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
    {kind === 'sequence' ? <><path d="M7 7v22M25 7v22" strokeDasharray="3 3"/><rect x="3" y="2" width="8" height="5" rx="1"/><rect x="21" y="2" width="8" height="5" rx="1"/><path d="M8 14h16l-4-3m4 3-4 3M24 23H8l4-3m-4 3 4 3"/></> : kind === 'usecase' ? <><circle cx="6" cy="7" r="3"/><path d="M6 10v10m-5-6h10M6 20l-4 7m4-7 4 7M11 15h5"/><rect x="16" y="3" width="15" height="26" rx="2"/><ellipse cx="23.5" cy="15" rx="6" ry="4"/></> : kind === 'state' ? <><circle cx="4" cy="16" r="2.5" fill="currentColor"/><rect x="11" y="10" width="12" height="12" rx="4"/><path d="M7 16h4m12 0h4M17 10V4h10v12"/><circle cx="29" cy="16" r="2"/></> : <><circle cx="16" cy="3" r="2" fill="currentColor"/><path d="M16 5v4m0 0 6 6-6 6-6-6 6-6Zm-6 6H4v10h7m11-10h6v10h-7"/><rect x="11" y="22" width="10" height="7" rx="2"/></>}
  </svg>;
}
function download(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type })), link = document.createElement('a');
  link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function AnalysisPage({ caseId }: { caseId?: string }) {
  const auth = useAuth();
  if (auth.status === 'loading') return <div className="page al-page" role="status">Đang mở bàn vẽ…</div>;
  const account = auth.status === 'user' ? `user-${auth.user.id}` : 'guest', c = caseId ? caseById(caseId) : undefined;
  if (caseId && !c) return <div className="page al-page"><h1>Không tìm thấy hồ sơ phân tích</h1><a href={href.analysis()}>Về danh sách bài</a></div>;
  if (!c) return <Catalog key={account} account={account}/>;
  const kind = new URLSearchParams(location.search).get('diagram');
  const e = c.exercises.find((row) => row.kind === kind) ?? c.exercises[0];
  return <Studio key={`${account}:${c.id}:${e.kind}`} account={account} scenario={c} exercise={e}/>;
}

type SidePanel = 'brief' | 'feedback' | 'notes' | 'guide' | null;
type EdgeForm = { id?: string; from: string; to: string; action: string; relation: Relation; branch: string };
type Snapshot = { document: DiagramDocument; positions: NonNullable<AnalysisDraft['positions']> };
function Studio({ account, scenario: c, exercise: e }: { account: string; scenario: AnalysisCase; exercise: Exercise }) {
  const key = storageKey(account, c.id, e);
  const [initial] = useState(() => {
    try { const raw = localStorage.getItem(key), parsed = parseDraft(raw, e); return { draft: parsed ?? createDraft(e), warning: raw && !parsed ? 'Bản lưu cũ không còn hợp lệ. Đã mở bản khởi đầu.' : '' }; }
    catch { return { draft: createDraft(e), warning: 'Trình duyệt chặn lưu. Hãy xuất bài trước khi rời trang.' }; }
  });
  const [draft, setDraft] = useState<AnalysisDraft>(initial.draft);
  const [storageError, setStorageError] = useState(initial.warning);
  const [panel, setPanel] = useState<SidePanel>(() => new URLSearchParams(location.search).get('guide') === '1' ? 'guide' : null), [edgeForm, setEdgeForm] = useState<EdgeForm | null>(null);
  const [guideStep, setGuideStep] = useState(0);
  const [feedback, setFeedback] = useState<AnalysisFeedback | null>(null), [compare, setCompare] = useState(false);
  const [preview, setPreview] = useState<'own' | 'answer' | 'compare' | null>(null);
  const [focused, setFocused] = useState<string | null>(null), [notice, setNotice] = useState('');
  const [hintLevels, setHintLevels] = useState<Record<string, number>>({}), [reset, setReset] = useState(false);
  const [undo, setUndo] = useState<Snapshot[]>([]), [redo, setRedo] = useState<Snapshot[]>([]);
  const diagramRef = useRef<HTMLDivElement>(null), feedbackRef = useRef<HTMLHeadingElement>(null), inspectorRef = useRef<HTMLElement>(null);
  const snapshot = (): Snapshot => ({ document: draft.document, positions: draft.positions ?? {} });
  const update = (fn: (d: AnalysisDraft) => AnalysisDraft) => setDraft((d) => ({ ...fn(d), updatedAt: new Date().toISOString() }));
  useEffect(() => { try { localStorage.setItem(key, JSON.stringify(draft)); } catch { setStorageError('Không thể tự lưu. Hãy tải báo cáo trước khi rời trang.'); } }, [draft, key]);
  useEffect(() => { if (panel === 'feedback' && feedback) feedbackRef.current?.focus({ preventScroll: true }); }, [panel, feedback]);
  useEffect(() => {
    if (edgeForm) inspectorRef.current?.querySelector<HTMLSelectElement>('select[aria-label="Hành động"]')?.focus({ preventScroll: true });
    if ((panel || edgeForm) && matchMedia('(max-width: 760px)').matches) inspectorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [panel, edgeForm?.id, edgeForm?.from, edgeForm?.to]);
  const changeDocument = (doc: DiagramDocument, positions = draft.positions ?? {}) => {
    setUndo((rows) => [...rows, snapshot()].slice(-40)); setRedo([]);
    update((d) => ({ ...d, document: doc, positions: Object.fromEntries(Object.entries(positions).filter(([id]) => doc.nodes.includes(id))) }));
    setFeedback(null); setFocused(null); setNotice('');
  };
  const travel = (back: boolean) => {
    const list = back ? undo : redo, target = list.at(-1); if (!target) return;
    if (back) { setUndo(list.slice(0, -1)); setRedo((rows) => [...rows, snapshot()]); }
    else { setRedo(list.slice(0, -1)); setUndo((rows) => [...rows, snapshot()]); }
    update((d) => ({ ...d, ...target })); setFeedback(null); setFocused(null); setEdgeForm(null);
  };
  const changePositions = (positions: NonNullable<AnalysisDraft['positions']>) => {
    setUndo((rows) => [...rows, snapshot()].slice(-40)); setRedo([]);
    update((d) => ({ ...d, positions }));
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement || (event.target instanceof HTMLElement && event.target.isContentEditable)) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); travel(!event.shiftKey); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  const addNode = (id: string, point?: { x: number; y: number }) => {
    if (!e.nodes.some((n) => n.id === id)) return;
    const doc = draft.document.nodes.includes(id) ? draft.document : { ...draft.document, nodes: [...draft.document.nodes, id] };
    const bounded = point && { x: Math.min(10000, Math.max(0, point.x)), y: Math.min(10000, Math.max(0, point.y)) };
    changeDocument(doc, bounded && e.kind !== 'sequence' ? { ...draft.positions, [id]: bounded } : draft.positions);
  };
  const removeNode = (id: string) => { changeDocument({ nodes: draft.document.nodes.filter((n) => n !== id), edges: draft.document.edges.filter((ed) => ed.from !== id && ed.to !== id) }); setEdgeForm(null); };
  const connect = (from = draft.document.nodes[0] ?? '', to = draft.document.nodes[1] ?? '') => { if (draft.document.edges.length >= 60) { setNotice('Đã đủ 60 liên kết. Xóa hoặc sửa liên kết hiện có để tiếp tục.'); return; } setEdgeForm({ from, to, action: '', relation: e.relations[0], branch: 'main' }); setPanel(null); setCompare(false); };
  const selectEdge = (id: string) => { const edge = draft.document.edges.find((ed) => ed.id === id); if (edge) { setEdgeForm({ ...edge }); setPanel(null); setFocused(null); } };
  const submit = () => {
    const result = analyzeFeedback(e, draft.document); setFeedback(result); setHintLevels({}); setFocused(null); setEdgeForm(null); setPanel('feedback');
    update((d) => ({ ...d, history: [{ at: new Date().toISOString(), score: result.score, passed: result.good, total: result.total, referenceViewed: d.referenceViewed }, ...d.history].slice(0, 12) }));
  };
  const togglePanel = (next: SidePanel) => { setEdgeForm(null); setPanel((p) => p === next ? null : next); };
  const toggleCompare = () => { setCompare((value) => !value); setEdgeForm(null); if (!draft.referenceViewed) update((d) => ({ ...d, referenceViewed: true })); };
  const showPreview = (mode: 'own' | 'answer' | 'compare') => {
    setPreview(mode);
    if (mode !== 'own' && !draft.referenceViewed) update((d) => ({ ...d, referenceViewed: true }));
  };
  const exportSvg = () => {
    const svg = diagramRef.current?.querySelector('svg[data-analysis-diagram]'); if (!svg) return;
    const copy = svg.cloneNode(true) as SVGSVGElement, sources = [svg, ...svg.querySelectorAll('*')], clones = [copy, ...copy.querySelectorAll('*')];
    sources.forEach((el, i) => { const style = getComputedStyle(el); for (const prop of ['fill', 'stroke', 'color', 'font-family', 'font-size', 'font-weight', 'stroke-width', 'stroke-dasharray', 'paint-order']) (clones[i] as SVGElement).style.setProperty(prop, style.getPropertyValue(prop)); });
    copy.querySelectorAll('[data-canvas-ui], [data-ghost=true]').forEach((el) => el.remove());
    const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect'); bg.setAttribute('width', '100%'); bg.setAttribute('height', '100%'); bg.setAttribute('fill', getComputedStyle(svg.parentElement!).backgroundColor); copy.insertBefore(bg, copy.firstChild);
    download(`${c.id}-${e.kind}.svg`, new XMLSerializer().serializeToString(copy), 'image/svg+xml;charset=utf-8'); setNotice('Đã xuất SVG.');
  };
  const gap = feedback?.missing.find((row) => row.id === focused), problem = feedback?.wrong.find((row) => row.id === focused);
  const highlights = focused ? problem?.edgeIds ?? [] : feedback?.wrong.flatMap((row) => row.edgeIds) ?? [];
  const highlightNodes = focused ? gap?.nodeIds ?? problem?.nodeIds ?? [] : [];
  const ghostEdges = gap?.edge ? [gap.edge] : [];
  const sideOpen = Boolean(panel || edgeForm);
  const moveEdge = (id: string, offset: number) => { const edges = [...draft.document.edges], index = edges.findIndex((ed) => ed.id === id); if (index + offset < 0 || index + offset >= edges.length) return; [edges[index], edges[index + offset]] = [edges[index + offset], edges[index]]; changeDocument({ ...draft.document, edges }); };
  const [draggedEdge, setDraggedEdge] = useState<string | null>(null);
  return <div className="al-studio">
    <header className="al-studio-head"><a href={href.analysis()} className="al-back" aria-label="Về danh sách bài phân tích">‹</a><div><span>{c.domain.split(' · ')[0]} <i>/{c.level}</i></span><h1>{c.title}</h1></div><div className="al-studio-actions"><button className={panel === 'guide' ? 'is-on' : ''} onClick={() => togglePanel('guide')}>Định hướng</button><button className={panel === 'brief' ? 'is-on' : ''} onClick={() => togglePanel('brief')}>Hồ sơ</button><button className={panel === 'notes' ? 'is-on' : ''} onClick={() => togglePanel('notes')}>Ghi chú</button><details className="al-export-menu"><summary aria-label="Xuất bài và tùy chọn">···</summary><div><button onClick={exportSvg} disabled={!draft.document.nodes.length}>Tải SVG</button><button onClick={() => download(`${c.id}-${e.kind}.puml`, diagramToPlantUml(e, draft.document, c.title), 'text/plain;charset=utf-8')}>Tải PlantUML</button><button onClick={() => download(`${c.id}-${e.kind}-review.md`, analysisReport(c.title, e, draft), 'text/markdown;charset=utf-8')}>Tải báo cáo</button><button onClick={() => setReset(true)}>Làm lại bài này</button></div></details></div></header>
    <div className="al-studio-toolbar"><nav className="al-diagram-tabs" aria-label="Dạng biểu đồ">{c.exercises.map((row) => <a key={row.kind} href={`${href.analysis(c.id)}?diagram=${row.kind}`} aria-current={e.kind === row.kind ? 'page' : undefined}><Mark kind={row.kind}/><span>{SHORT[row.kind]}</span></a>)}</nav><div className="al-toolbar-actions"><button title="Hoàn tác" aria-label="Hoàn tác" disabled={!undo.length} onClick={() => travel(true)}>↶</button><button title="Làm lại thao tác" aria-label="Làm lại thao tác" disabled={!redo.length} onClick={() => travel(false)}>↷</button><button onClick={() => showPreview('own')}>Xem trước</button><button onClick={() => showPreview('answer')}>Xem đáp án</button><button aria-pressed={compare} onClick={toggleCompare}>So sánh đáp án</button><button className="btn is-primary al-primary" disabled={!draft.document.edges.length} onClick={submit}>Kiểm tra</button></div></div>
    <div className="al-task"><span>Nhiệm vụ</span><p>{e.goal}</p>{!draft.document.edges.length ? <button onClick={() => togglePanel('guide')}>Hướng dẫn từng bước</button> : <button title="Xem hồ sơ" onClick={() => togglePanel('brief')}>Chi tiết</button>}</div>
    {storageError && <p className="al-alert" role="alert">{storageError}</p>}
    <div className={`al-desk ${sideOpen ? 'has-panel' : ''} ${compare ? 'is-comparing' : ''}`}>
      <aside className="al-palette"><div className="al-pane-title"><h2>Thành phần</h2><span>{draft.document.nodes.length}/{e.nodes.length}</span></div><div className="al-palette-list">{e.nodes.map((node) => {
        const selected = draft.document.nodes.includes(node.id);
        return <div className={`al-palette-row ${selected ? 'is-added' : ''}`} key={node.id}><button data-palette-node={node.id} draggable onDragStart={(ev) => { ev.dataTransfer.setData('application/codetrace-node', node.id); ev.dataTransfer.effectAllowed = 'copyMove'; }} onClick={() => !selected && addNode(node.id)} title={selected ? 'Đã có trên bàn vẽ' : 'Kéo vào bàn vẽ hoặc bấm để thêm'}><span className={`al-shape al-role-${node.role ?? 'service'}`}/><span>{node.label}</span><small>{selected ? '✓' : '+'}</small></button>{selected && <button className="al-remove-node" aria-label={`Bỏ ${node.label}`} onClick={() => removeNode(node.id)}>×</button>}</div>;
      })}</div><button className="al-add-link" disabled={!draft.document.nodes.length} onClick={() => connect()}>+ Nối thành phần</button><details className="al-flow-list" open={e.kind === 'sequence' && draft.document.edges.length > 0}><summary>{e.kind === 'sequence' ? 'Thông điệp' : 'Liên kết'} <span>{draft.document.edges.length}</span></summary><ol>{draft.document.edges.map((edge, i) => <li key={edge.id} draggable={e.kind === 'sequence'} onDragStart={(ev) => { setDraggedEdge(edge.id); ev.dataTransfer.setData('application/codetrace-edge', edge.id); }} onDragOver={(ev) => ev.preventDefault()} onDrop={(ev) => { ev.preventDefault(); const id = ev.dataTransfer.getData('application/codetrace-edge') || draggedEdge, from = draft.document.edges.findIndex((ed) => ed.id === id); if (from < 0 || from === i) return; const edges = [...draft.document.edges]; const [item] = edges.splice(from, 1); edges.splice(i, 0, item); changeDocument({ ...draft.document, edges }); setDraggedEdge(null); }}><button onClick={() => selectEdge(edge.id)} title={e.actions.find((a) => a.id === edge.action)?.label}><span>{i + 1}</span>{e.actions.find((a) => a.id === edge.action)?.label}</button>{e.kind === 'sequence' && <div><button aria-label={`Đưa bước ${i + 1} lên`} disabled={!i} onClick={() => moveEdge(edge.id, -1)}>↑</button><button aria-label={`Đưa bước ${i + 1} xuống`} disabled={i === draft.document.edges.length - 1} onClick={() => moveEdge(edge.id, 1)}>↓</button></div>}</li>)}</ol></details><small className="al-palette-tip">Bấm một thành phần để thêm, rồi chọn Nối thành phần để vẽ mũi tên.</small></aside>
      <section className="al-drawing-area"><div className="al-canvas-head"><h2>{compare ? 'Đối chiếu thiết kế' : 'Bàn vẽ của bạn'}</h2>{feedback ? <button className={feedback.wrong.length || feedback.missing.length ? 'al-needs-work' : 'al-good'} onClick={() => togglePanel('feedback')}>{feedback.wrong.length + feedback.missing.length ? `${feedback.wrong.length + feedback.missing.length} điểm cần cải thiện` : 'Đã đạt các quy tắc'}<span>{feedback.score}/100</span></button> : <span>{KIND_TIP[e.kind]}</span>}</div><div className={compare ? 'al-compare-grid al-canvas-content' : 'al-canvas-content'}><div className="al-own-canvas" ref={diagramRef}>{compare && <h3>Bài của bạn</h3>}<DiagramCanvas key={compare ? 'comparison-own' : 'edit-own'} exercise={e} document={draft.document} title="Biểu đồ của bạn" positions={draft.positions} initialFit={compare} onPositionsChange={changePositions} onDocumentChange={changeDocument} onDropNode={addNode} onConnect={connect} onSelectEdge={selectEdge} selectedEdgeId={edgeForm?.id} highlightEdges={highlights} highlightNodes={highlightNodes} ghostEdges={ghostEdges}/></div>{compare && <div className="al-answer-canvas"><h3>Một phương án tham khảo</h3><DiagramCanvas exercise={e} document={e.reference} title="Mô hình tham khảo" initialFit/><details><summary>Vì sao mô hình này phù hợp?</summary><ol>{e.walkthrough.map((s) => <li key={s}>{s}</li>)}</ol></details></div>}</div><div className="al-canvas-status"><span>{draft.document.nodes.length} thành phần · {draft.document.edges.length} liên kết</span><span role="status">{notice || (storageError ? 'Chưa lưu được' : draft.updatedAt ? 'Đã lưu trên máy này' : 'Kéo từ chấm nối để vẽ liên kết')}</span></div></section>
      {sideOpen && <aside ref={inspectorRef} className="al-inspector"><div className="al-pane-title"><h2>{edgeForm ? edgeForm.id ? 'Chỉnh liên kết' : 'Liên kết mới' : panel === 'guide' ? 'Định hướng phân tích' : panel === 'brief' ? 'Hồ sơ nghiệp vụ' : panel === 'notes' ? 'Sổ phân tích' : 'Góp ý thiết kế'}</h2><button aria-label="Đóng bảng bên" onClick={() => { setPanel(null); setEdgeForm(null); }}>×</button></div><div className="al-inspector-body">
        {edgeForm && <ConnectionForm key={edgeForm.id ?? `${edgeForm.from}:${edgeForm.to}`} exercise={e} document={draft.document} initial={edgeForm} onSave={(edge) => { changeDocument({ ...draft.document, edges: edgeForm.id ? draft.document.edges.map((ed) => ed.id === edgeForm.id ? edge : ed) : [...draft.document.edges, edge] }); setEdgeForm(null); }} onRemove={edgeForm.id ? () => { changeDocument({ ...draft.document, edges: draft.document.edges.filter((ed) => ed.id !== edgeForm.id) }); setEdgeForm(null); } : undefined}/>}
        {panel === 'guide' && <AnalysisGuide initialStep={guideStep} onStepChange={setGuideStep} scenario={c} exercise={e} draft={draft} onAddNodes={(ids) => changeDocument({ ...draft.document, nodes: [...new Set([...draft.document.nodes, ...ids])] })} onStartLink={(edge) => { const existing = draft.document.edges.find((item) => item.from === edge.from && item.to === edge.to && item.action === edge.action && item.relation === edge.relation && item.branch === edge.branch); if (!draft.document.nodes.includes(edge.from) || !draft.document.nodes.includes(edge.to)) changeDocument({ ...draft.document, nodes: [...new Set([...draft.document.nodes, edge.from, edge.to])] }); setPanel(null); setEdgeForm({ id: existing?.id, from: edge.from, to: edge.to, action: edge.action, relation: edge.relation, branch: edge.branch }); }} onCheck={submit} onUpdate={(next) => update(() => next)}/>}
         {panel === 'brief' && <Brief scenario={c} exercise={e}/>}
        {panel === 'notes' && <Notes exercise={e} draft={draft} onChange={(next) => update(() => next)}/>}
        {panel === 'feedback' && <><h3 ref={feedbackRef} tabIndex={-1} className="al-feedback-heading">{feedback ? `${feedback.score}/100` : 'Thử thiết kế của bạn'}</h3>{!feedback ? <p>Nối các bước rồi bấm Kiểm tra để xem góp ý.</p> : <><div className="al-feedback-stats"><span><b>{feedback.good}</b>đạt</span><span><b>{feedback.missing.length}</b>còn thiếu</span><span><b>{feedback.wrong.length}</b>cần sửa</span></div>{!feedback.missing.length && !feedback.wrong.length && <div className="al-success"><b>Luồng đã đáp ứng các quy tắc.</b><p>Thử bảo vệ quyết định của bạn trong phần Ghi chú.</p></div>}{feedback.wrong.map((item) => <FeedbackCard key={item.id} item={item} type="wrong" active={focused === item.id} level={hintLevels[item.id] ?? 0} onFocus={() => { setFocused(item.id); setCompare(false); }} onHint={() => setHintLevels((levels) => ({ ...levels, [item.id]: Math.min(2, (levels[item.id] ?? 0) + 1) }))}/>)}{feedback.missing.map((item) => <FeedbackCard key={item.id} item={item} type="missing" active={focused === item.id} level={hintLevels[item.id] ?? 0} onFocus={() => { setFocused(item.id); setCompare(false); }} onHint={() => setHintLevels((levels) => ({ ...levels, [item.id]: Math.min(2, (levels[item.id] ?? 0) + 1) }))}/>)}<button className="btn al-outline al-full" onClick={toggleCompare}>{compare ? 'Ẩn đáp án' : 'So sánh với đáp án'}</button><small className="al-feedback-limit">Điểm theo quy tắc hồ sơ; lập luận được tự review.</small></>}</>}
      </div></aside>}
    </div>
    {preview && <Modal className="al-preview-dialog" label="Xem trước và đối chiếu biểu đồ" onClose={() => setPreview(null)}><header><div><h2>{preview === 'own' ? 'Xem trước bài làm' : preview === 'answer' ? 'Đáp án tham khảo' : 'So sánh bài làm và đáp án'}</h2><span>{c.title} · {SHORT[e.kind]}</span></div><button aria-label="Đóng xem trước" onClick={() => setPreview(null)}>×</button></header><nav aria-label="Chế độ xem trước">{([{ id: 'own', label: 'Bài làm' }, { id: 'answer', label: 'Đáp án' }, { id: 'compare', label: 'So sánh' }] as const).map((mode) => <button key={mode.id} aria-pressed={preview === mode.id} onClick={() => showPreview(mode.id)}>{mode.label}</button>)}</nav><div className={`al-preview-body ${preview === 'compare' ? 'is-split' : ''}`}>{preview !== 'answer' && <section><h3>Bài làm của bạn</h3><DiagramCanvas key={`preview-own-${preview}`} exercise={e} document={draft.document} positions={draft.positions} title="Xem trước bài làm của bạn" initialFit/></section>}{preview !== 'own' && <section><h3>Đáp án tham khảo</h3><DiagramCanvas key={`preview-answer-${preview}`} exercise={e} document={e.reference} title="Đáp án tham khảo" initialFit/></section>}</div></Modal>}
    {reset && <Modal className="al-reset-dialog" label="Làm lại bài này" alert onClose={() => setReset(false)}><h2>Làm lại bài này?</h2><p>Biểu đồ, ghi chú và lịch sử của bài {SHORT[e.kind]} này sẽ được xóa.</p><div><button className="btn al-outline" onClick={() => setReset(false)}>Giữ bài đang làm</button><button className="btn is-primary al-primary" onClick={() => { setDraft(createDraft(e)); setFeedback(null); setCompare(false); setPanel(null); setEdgeForm(null); setUndo([]); setRedo([]); setReset(false); }}>Xác nhận làm lại</button></div></Modal>}
  </div>;
}

function Modal({ className, label, alert, onClose, children }: { className: string; label: string; alert?: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    ref.current?.showModal();
    return () => { ref.current?.close(); if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, []);
  return <dialog ref={ref} className={`al-modal ${className}`} aria-label={label} role={alert ? 'alertdialog' : undefined} onCancel={(event) => { event.preventDefault(); onClose(); }}>{children}</dialog>;
}

function ConnectionForm({ exercise: e, document: doc, initial, onSave, onRemove }: { exercise: Exercise; document: DiagramDocument; initial: EdgeForm; onSave: (edge: DiagramEdge) => void; onRemove?: () => void }) {
  const [form, setForm] = useState(initial), [error, setError] = useState('');
  const field = <K extends keyof EdgeForm>(name: K, value: EdgeForm[K]) => setForm((f) => ({ ...f, [name]: value }));
  return <form className="al-edge-form" onSubmit={(ev) => {
    ev.preventDefault(); const edge = { ...form, id: form.id ?? `edge-${Date.now()}-${Math.random().toString(36).slice(2, 7)}` };
    if (doc.edges.some((ed) => ed.id !== edge.id && (ed.from === edge.from && ed.to === edge.to || edge.relation === 'association' && ed.from === edge.to && ed.to === edge.from) && ed.action === edge.action && ed.relation === edge.relation && ed.branch === edge.branch)) { setError('Liên kết này đã có.'); return; }
    onSave(edge);
  }}><div className="al-two-fields">{(['from', 'to'] as const).map((f) => <label key={f}>{f === 'from' ? 'Từ thành phần' : 'Đến thành phần'}<select aria-label={f === 'from' ? 'Từ' : 'Đến'} value={form[f]} onChange={(ev) => field(f, ev.target.value)} required><option value="">Chọn thành phần</option>{doc.nodes.map((id) => <option key={id} value={id}>{e.nodes.find((n) => n.id === id)?.label}</option>)}</select></label>)}</div><label>{e.kind === 'state' ? 'Sự kiện / điều kiện' : 'Thông điệp / hành động'}<select aria-label="Hành động" value={form.action} required onChange={(ev) => field('action', ev.target.value)}><option value="">Chọn nội dung mũi tên…</option>{e.actions.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</select></label><label>Loại liên kết<select aria-label="Kiểu quan hệ" value={form.relation} onChange={(ev) => field('relation', ev.target.value as Relation)}>{e.relations.map((r) => <option key={r} value={r}>{RELATION_LABELS[r]}</option>)}</select></label><label>Tình huống áp dụng<select aria-label="Nhánh tình huống" value={form.branch} onChange={(ev) => field('branch', ev.target.value)}>{e.branches.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}</select></label>{error && <p role="alert" className="al-form-error">{error}</p>}<button className="btn is-primary al-primary al-full" type="submit">{form.id ? 'Lưu thay đổi' : 'Vẽ liên kết'}</button>{onRemove && <button className="al-delete-link" type="button" onClick={onRemove}>Xóa liên kết</button>}</form>;
}
function FeedbackCard({ item, type, active, level, onFocus, onHint }: { item: FeedbackGap | FeedbackProblem; type: 'missing' | 'wrong'; active: boolean; level: number; onFocus: () => void; onHint: () => void }) {
  return <article className={`al-feedback-card ${active ? 'is-active' : ''}`}><span className={type === 'wrong' ? 'al-error-badge' : 'al-missing-badge'}>{type === 'wrong' ? 'Cần sửa' : 'Còn thiếu'}</span><h4>{item.title}</h4><div className="al-feedback-card-actions"><button onClick={onFocus}>Chỉ trên hình</button>{level < 2 && <button onClick={onHint}>{level ? 'Cách sửa' : 'Gợi ý'}</button>}</div>{level > 0 && <p className="al-hint">{level === 1 ? item.level1 : item.level2}</p>}{level === 2 && <details><summary>Giải thích</summary><p>{item.detail}</p></details>}</article>;
}
function Brief({ scenario: c, exercise: e }: { scenario: AnalysisCase; exercise: Exercise }) {
  return <div className="al-brief"><p>{c.context}</p><details open><summary>Ràng buộc cần giữ</summary><ul>{c.constraints.map((s) => <li key={s}>{s}</li>)}</ul></details>{c.artifacts.map((a) => <details key={a.id}><summary>{a.title}</summary><pre>{a.body}</pre></details>)}<details><summary>Nhắc nhanh ký hiệu</summary><p>{KIND_TIP[e.kind]}</p><p>{KINDS.find((k) => k.id === e.kind)?.description}</p></details></div>;
}
function Notes({ exercise: e, draft, onChange }: { exercise: Exercise; draft: AnalysisDraft; onChange: (d: AnalysisDraft) => void }) {
  return <div className="al-notes">{([{ key: 'assumptions', label: 'Giả định & câu hỏi', placeholder: 'Điều gì cần hỏi lại người đưa ra yêu cầu?' }, { key: 'decisions', label: 'Quyết định & đánh đổi', placeholder: 'Vì sao bạn chọn cách giải này? Có hạn chế gì?' }, { key: 'tests', label: 'Ca kiểm thử', placeholder: 'Ban đầu… Khi sự kiện xảy ra… Kết quả cần đúng…' }] as const).map((field) => <details key={field.key} open={field.key === 'assumptions'}><summary>{field.label}{draft.notes[field.key] && <span>Đã viết</span>}</summary><textarea aria-label={field.label} rows={5} maxLength={6000} placeholder={field.placeholder} value={draft.notes[field.key]} onChange={(ev) => onChange({ ...draft, notes: { ...draft.notes, [field.key]: ev.target.value } })}/></details>)}<details><summary>Tự kiểm tra cách giải</summary>{e.reviewPrompts.map((p, i) => <label key={p}><input type="checkbox" checked={draft.reviewed.includes(i)} onChange={(ev) => onChange({ ...draft, reviewed: ev.target.checked ? [...draft.reviewed, i] : draft.reviewed.filter((v) => v !== i) })}/>{p}</label>)}</details><details><summary>Lịch sử kiểm tra · {draft.history.length}</summary>{!draft.history.length ? <p>Chưa có lượt kiểm tra.</p> : draft.history.map((h, i) => <div className="al-history-row" key={`${h.at}:${i}`}><b>{h.score}/100</b><time>{new Date(h.at).toLocaleString('vi-VN')}</time></div>)}</details><small>Lưu trên trình duyệt này{draft.referenceViewed ? ' · Đã xem tham khảo' : ''}.</small></div>;
}
