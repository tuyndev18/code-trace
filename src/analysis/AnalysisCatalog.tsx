import { useEffect, useMemo, useState } from 'react';
import { CASES, KINDS } from './catalog';
import { parseDraft, storageKey } from './model';
import { href } from '../router';
import './analysis-catalog.css';

const SHORT: Record<string, string> = { sequence: 'Tuần tự', usecase: 'Chức năng', state: 'Trạng thái', activity: 'Quy trình' };
const GLYPH: Record<string, string> = { sequence: '⇄', usecase: '◎', state: '⌘', activity: '◇' };
const GROUPS = [{ id: 'all', label: 'Tất cả tình huống' }, { id: 'commerce', label: 'Thương mại & đặt chỗ' }, { id: 'finance', label: 'Thanh toán & tài chính' }, { id: 'identity', label: 'Danh tính & truy cập' }, { id: 'integration', label: 'Tích hợp & thông báo' }, { id: 'data', label: 'Dữ liệu & tệp' }, { id: 'operations', label: 'Kho & hỗ trợ' }, { id: 'workflow', label: 'Phê duyệt & quy trình' }];
const normalize = (value: string) => value.toLocaleLowerCase('vi').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
const groupOf = (id: string) => /^(checkout-payment|seat-reservation|partial-fulfillment)/.test(id) ? 'commerce' : /^(wallet-ledger-transfer|subscription-renewal)/.test(id) ? 'finance' : /^(refresh-token-rotation|identity-review)/.test(id) ? 'identity' : /^(outgoing-webhooks|notification-consent)/.test(id) ? 'integration' : /^(resumable-import|multipart-upload)/.test(id) ? 'data' : /^(warehouse-ledger|support-ticket)/.test(id) ? 'operations' : 'workflow';

export function AnalysisCatalog({ account }: { account: string }) {
  const [query, setQuery] = useState(''), [level, setLevel] = useState(''), [kind, setKind] = useState(''), [group, setGroup] = useState('all'), [page, setPage] = useState(0);
  const drafts = useMemo(() => CASES.flatMap((c) => c.exercises.map((e) => {
    try { return { c, e, draft: parseDraft(localStorage.getItem(storageKey(account, c.id, e)), e) }; }
    catch { return { c, e, draft: null }; }
  })), [account]);
  const rows = CASES.filter((c) => (group === 'all' || groupOf(c.familyId ?? c.id) === group) && (!level || c.level === level) && normalize(`${c.title} ${c.domain} ${c.summary}`).includes(normalize(query.trim())));
  const recent = drafts.filter((row) => row.draft?.updatedAt).sort((a, b) => b.draft!.updatedAt.localeCompare(a.draft!.updatedAt))[0];
  const checked = drafts.filter((row) => row.draft?.history.length).length;
  const perPage = 12, pages = Math.ceil(rows.length / perPage), safePage = Math.min(page, Math.max(0, pages - 1));
  const displayed = rows.slice(safePage * perPage, (safePage + 1) * perPage);
  useEffect(() => setPage(0), [query, level, kind, group]);
  const changePage = (value: number) => { setPage(value); document.querySelector('.al-catalog-tools')?.scrollIntoView({ block: 'start', behavior: 'smooth' }); };
  return <div className="page al-page al-catalog">
    <header className="page-head al-catalog-head"><div><h1 className="page-title">Luyện phân tích Backend</h1><p className="page-sub">Chọn một tình huống, đọc yêu cầu rồi vẽ các bên tham gia và cách xử lý. Nếu chưa biết bắt đầu từ đâu, mở hướng dẫn từng bước.</p></div><a className="btn al-guide-entry" href={`${href.analysis(CASES[0].id)}?guide=1`}>Hướng dẫn cách phân tích</a></header>
    <div className="al-catalog-summary"><span><b>{CASES.length}</b> tình huống thực tế</span><span><b>{CASES.length * 4}</b> bài biểu đồ</span><span><b>{checked}</b> bài đã thử</span></div>
    {recent && <a className="al-resume sk" href={`${href.analysis(recent.c.id)}?diagram=${recent.e.kind}`}><span>Tiếp tục bài đang dở</span><b>{recent.c.title}</b><small>{SHORT[recent.e.kind]}</small></a>}
    <div className="al-catalog-layout"><aside className="al-category-nav"><h2>Nhóm nghiệp vụ</h2>{GROUPS.map((g) => <button className={`nav-link ${group === g.id ? 'is-on' : ''}`} key={g.id} aria-pressed={group === g.id} onClick={() => { setGroup(g.id); setPage(0); requestAnimationFrame(() => document.querySelector('.al-catalog-tools')?.scrollIntoView({ block: 'start', behavior: 'smooth' })); }}><span>{g.label}</span><small>{CASES.filter((c) => g.id === 'all' || groupOf(c.familyId ?? c.id) === g.id).length}</small></button>)}</aside><section className="al-catalog-results">
      <div className="al-catalog-tools"><input aria-label="Tìm hồ sơ" type="search" placeholder="Tìm tình huống, sự cố…" value={query} onChange={(e) => setQuery(e.target.value)}/><select aria-label="Cấp độ" value={level} onChange={(e) => setLevel(e.target.value)}><option value="">Mọi cấp độ</option><option value="Middle">Middle — đã có kinh nghiệm</option><option value="Senior">Senior — thiết kế chuyên sâu</option></select><select aria-label="Dạng biểu đồ" value={kind} onChange={(e) => setKind(e.target.value)}><option value="">Mọi dạng biểu đồ</option>{KINDS.map((k) => <option key={k.id} value={k.id}>{SHORT[k.id]}</option>)}</select></div>
      <div className="al-result-count" role="status">{rows.length ? `${safePage * perPage + 1}–${Math.min((safePage + 1) * perPage, rows.length)} / ${rows.length} tình huống` : 'Không có kết quả'}</div>
      <div className="al-case-grid">{displayed.map((c) => {
        const tried = drafts.filter((row) => row.c.id === c.id && row.draft?.history.length).length;
        return <article className="al-case sk" key={c.id}><div className="al-case-top"><span className={`al-case-icon al-color-${GROUPS.findIndex((g) => g.id === groupOf(c.familyId ?? c.id)) % 4}`} aria-hidden="true">{GLYPH[kind || c.exercises[0].kind]}</span><span>{c.domain.split(' · ')[0]}</span><b className={c.level === 'Senior' ? 'al-senior' : ''}>{c.level}</b></div><h2><a href={`${href.analysis(c.id)}${kind ? `?diagram=${kind}` : ''}`}>{c.title}</a></h2><p>{c.summary}</p><details><summary>Chọn dạng biểu đồ</summary><div className="al-case-kinds">{c.exercises.filter((e) => !kind || e.kind === kind).map((e) => <a className="btn" key={e.kind} href={`${href.analysis(c.id)}?diagram=${e.kind}`} title={KINDS.find((k) => k.id === e.kind)?.title}><span aria-hidden="true">{GLYPH[e.kind]}</span>{SHORT[e.kind]}</a>)}</div></details><footer><span>{c.minutes} phút{tried ? ` · ${tried}/4 đã thử` : ''}</span><a className="al-start btn is-primary" href={`${href.analysis(c.id)}${kind ? `?diagram=${kind}` : ''}`}>{tried ? 'Tiếp tục' : 'Bắt đầu'}</a></footer></article>;
      })}</div>
      {!rows.length && <div className="al-empty">Thử một chủ đề hoặc từ khóa khác.</div>}
      {pages > 1 && <nav className="al-pagination" aria-label="Trang tình huống"><button className="btn" disabled={!safePage} onClick={() => changePage(safePage - 1)}>Trang trước</button><span>Trang {safePage + 1} / {pages}</span><button className="btn" disabled={safePage >= pages - 1} onClick={() => changePage(safePage + 1)}>Trang sau</button></nav>}
    </section></div>
    <div className="al-catalog-bottom"><span>Bản nháp tự lưu trên thiết bị này.</span></div>
  </div>;
}
