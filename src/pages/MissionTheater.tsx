import { useId, type CSSProperties } from 'react';
import type { Mission } from '../practice/missions';
import { patchLabel, sceneFor } from '../practice/mission-scenes';

type IconKind = 'client' | 'database' | 'server' | 'queue' | 'check';
export function MachineIcon({ kind = 'server' }: { kind?: IconKind }) {
  return <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {kind === 'client' ? <><rect x="4" y="5" width="24" height="17" rx="3"/><path d="M11 28h10M16 22v6"/></> : kind === 'database' ? <><ellipse cx="16" cy="7" rx="11" ry="4"/><path d="M5 7v17c0 5 22 5 22 0V7M5 15c0 5 22 5 22 0"/></> : kind === 'queue' ? <><path d="M5 8h22M5 16h22M5 24h22"/><circle cx="10" cy="8" r="2" fill="currentColor"/><circle cx="22" cy="16" r="2" fill="currentColor"/><circle cx="15" cy="24" r="2" fill="currentColor"/></> : kind === 'check' ? <><circle cx="16" cy="16" r="12"/><path d="m10 16 4 4 8-9"/></> : <><rect x="6" y="3" width="20" height="11" rx="3"/><rect x="6" y="18" width="20" height="11" rx="3"/><path d="M11 8h.01M11 23h.01M17 8h5M17 23h5"/></>}
  </svg>;
}

export function missionGuide(m: Mission) {
  if (m.id.endsWith('arcade-tcp')) return {
    situation: 'Client cần gửi dữ liệu nhưng chưa có kết nối với server. Hai đầu phải thống nhất trạng thái trước khi trao đổi.',
    symptom: 'Gửi dữ liệu quá sớm sẽ gặp kết nối chưa sẵn sàng.',
    goal: 'Mở kết nối TCP rồi mới gửi dữ liệu ứng dụng.',
    action: 'Sắp lại các mũi tên từ trên xuống. Chạy thử để thấy luồng dừng ở đâu.',
  };
  if (m.id.endsWith('arcade-outbox')) return {
    situation: 'Khách đặt hàng thành công nhưng dịch vụ thông báo có thể không nhận được sự kiện nếu ứng dụng dừng giữa lúc ghi DB và gửi broker.',
    symptom: 'Database và broker không dùng chung một transaction.',
    goal: 'Đơn đã lưu luôn có sự kiện để gửi; gửi lại không tạo xử lý trùng.',
    action: 'Sắp lại các bước ngay trên sơ đồ. Chạy thử để kiểm tra transaction và đường đi của sự kiện.',
  };
  if (m.id.endsWith('arcade-cache')) return {
    situation: 'Khách mở trang sản phẩm #42 lần đầu. Cache đang trống; dữ liệu gốc nằm trong database.',
    symptom: 'Cache chưa có sản phẩm để trả về.',
    goal: 'Trả đúng sản phẩm cho khách và chuẩn bị cache cho lượt đọc sau.',
    action: 'Sắp lại đường đi của lượt cache miss. Bài này chỉ xét một request.',
  };
  if (m.id.endsWith('arcade-sql')) return {
    situation: "API tìm tài khoản theo email nhận input: x' OR 1=1 --. Code hiện ghép input trực tiếp vào câu SQL.",
    symptom: 'Input có thể trở thành một phần của lệnh SQL.',
    goal: 'Giữ input là dữ liệu, tách khỏi cấu trúc truy vấn.',
    action: 'Chọn hai phần của bản vá. Quan sát input được đưa vào truy vấn theo đường nào.',
  };
  if (m.id.endsWith('arcade-counter')) return {
    situation: 'Bài #42 có 10 lượt thích. Hai request cùng đọc số 10 rồi cùng ghi số 11: một lượt thích bị mất.',
    symptom: 'Hai lượt tăng nhưng kết quả chỉ tăng một.',
    goal: 'Kết quả bằng 12; các bài viết khác giữ nguyên.',
    action: 'Chọn phép cập nhật và điều kiện dòng. Quan sát kết quả của hai lượt tăng.',
  };
  if (m.id.endsWith('arcade-retry')) return {
    situation: 'Một dịch vụ đang trả lỗi 503. Client gọi lại ngay sau mỗi lần lỗi, làm dịch vụ càng khó phục hồi.',
    symptom: 'Các lượt retry dồn vào cùng thời điểm.',
    goal: 'Giãn các lần gọi và dừng sau số lượt hữu hạn.',
    action: 'Chọn giới hạn và khoảng chờ. Quan sát các mốc gọi lại thay đổi.',
  };
  return {
    situation: `Hệ thống nhận ${m.load} tác vụ mỗi giây. Một worker chỉ xử lý ${m.throughput} tác vụ/giây, nên công việc đang tích lại.`,
    symptom: 'Hàng chờ tăng khi đầu vào vượt năng lực xử lý.',
    goal: `Dùng ít worker nhất, tải mỗi máy ≤ 80%, chi phí ≤ ${m.budget} điểm.`,
    action: 'Bấm số worker hoặc kéo thanh điều chỉnh. So sánh hàng chờ trước và sau trong cùng 8 giây.',
  };
}

function flowMap(m: Mission): { actors: { name: string; kind: IconKind }[]; steps: { from: number; to: number; label: string; readFrom?: number }[] } {
  if (m.id.endsWith('arcade-tcp')) return {
    actors: [{ name: 'Client', kind: 'client' }, { name: 'Server', kind: 'server' }],
    steps: [{ from: 0, to: 1, label: 'SYN · Yêu cầu kết nối' }, { from: 1, to: 0, label: 'SYN-ACK · Phản hồi' }, { from: 0, to: 1, label: 'ACK · Xác nhận' }, { from: 0, to: 1, label: 'Gửi dữ liệu ứng dụng' }],
  };
  if (m.id.endsWith('arcade-outbox')) return {
    actors: [{ name: 'Ứng dụng', kind: 'server' }, { name: 'Database', kind: 'database' }, { name: 'Relay', kind: 'server' }, { name: 'Broker', kind: 'queue' }, { name: 'Consumer', kind: 'check' }],
    steps: [{ from: 0, to: 1, label: 'BEGIN · Mở transaction' }, { from: 0, to: 1, label: 'Ghi đơn + outbox' }, { from: 0, to: 1, label: 'COMMIT · Lưu cả hai' }, { from: 2, to: 3, readFrom: 1, label: 'Đọc outbox → gửi broker' }, { from: 3, to: 4, label: 'Xử lý, chống trùng event_id' }],
  };
  return {
    actors: [{ name: 'Client', kind: 'client' }, { name: 'API', kind: 'server' }, { name: 'Cache', kind: 'database' }, { name: 'Database', kind: 'database' }],
    steps: [{ from: 1, to: 2, label: 'Tra cứu sản phẩm #42' }, { from: 2, to: 1, label: 'MISS · Cache chưa có' }, { from: 1, to: 3, label: 'Đọc sản phẩm từ DB' }, { from: 1, to: 2, label: 'Ghi cache + TTL' }, { from: 1, to: 0, label: 'Trả sản phẩm cho client' }],
  };
}

export function FlowCanvas({ mission: m, answer, onChange, disabled, play, through, selected, onSelect }: {
  mission: Mission; answer: number[]; onChange: (a: number[]) => void; disabled: boolean;
  play: number; through: number; selected: number | null; onSelect: (index: number | null) => void;
}) {
  const map = flowMap(m), id = useId().replace(/:/g, ''), scene = sceneFor(m, answer, through);
  const blocked = through > 0 && answer.slice(0, through).some((v, i) => v !== i);
  const badIndex = answer.findIndex((v, i) => v !== i);
  const x = (n: number) => (n + .5) / map.actors.length * 100;
  const move = (from: number, to: number) => {
    if (disabled || to < 0 || to >= answer.length || from === to) return;
    const next = [...answer], [step] = next.splice(from, 1); next.splice(to, 0, step); onChange(next); onSelect(null);
  };
  return <div className="seq-diagram" style={{ '--actors': map.actors.length } as CSSProperties}>
    <div className="seq-actors">{map.actors.map(a => <div key={a.name}><MachineIcon kind={a.kind as IconKind}/><strong>{a.name}</strong></div>)}</div>
    <div className="seq-track"><div className="seq-lifelines" aria-hidden="true">{map.actors.map(a => <i key={a.name}/>)}</div>
      <ol className="arc-flow">{answer.map((step, i) => {
        const event = map.steps[step], isBad = blocked && i === badIndex, isDone = i < through && (!blocked || i < badIndex);
        return <li key={step} className={`${play === i ? 'is-playing' : ''} ${selected === i ? 'is-picked' : ''} ${isBad ? 'is-blocked' : ''} ${isDone ? 'is-done' : ''}`} draggable={!disabled}
          onDragStart={e => { e.dataTransfer.setData('application/x-codetrace-step', String(i)); e.dataTransfer.effectAllowed = 'move'; }}
          onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); const raw = e.dataTransfer.getData('application/x-codetrace-step'); if (!raw) return; const from = Number(raw); if (Number.isInteger(from) && from >= 0 && from < answer.length) move(from, i); }}>
          <span className="seq-number">{i + 1}</span>
          <svg className="seq-arrow" viewBox="0 0 1000 80" preserveAspectRatio="none" aria-hidden="true"><defs><marker id={`${id}-${i}`} markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto"><path d="M0 0 7 3.5 0 7" fill="currentColor"/></marker></defs>{event.readFrom !== undefined && <path d={`M ${x(event.readFrom) * 10} 58 H ${x(event.from) * 10}`} strokeDasharray="4 4" markerEnd={`url(#${id}-${i})`}/>}<path d={`M ${x(event.from) * 10} 58 H ${x(event.to) * 10}`} markerEnd={`url(#${id}-${i})`}/></svg>
          {play === i && <span className="seq-packet" style={{ '--from': `${x(event.from)}%`, '--to': `${x(event.to)}%` } as CSSProperties} aria-hidden="true"/>}
          <button className="arc-step-text sk is-soft" data-step-text={m.item.kind === 'order' ? m.item.steps[step] : ''}
            style={{ left: `${(x(event.from) + x(event.to)) / 2}%` }} disabled={disabled}
            title={m.item.kind === 'order' ? m.item.steps[step] : ''}
            aria-pressed={selected === i}
            onClick={() => { if (selected === null) onSelect(i); else { const next = [...answer]; [next[selected], next[i]] = [next[i], next[selected]]; onChange(next); onSelect(null); } }}>
            <span className="seq-grip" aria-hidden="true">⠿</span>{event.label}{isBad && <b className="seq-stop">!</b>}
          </button>
          {!disabled && <div className="arc-move"><button aria-label={`Đưa bước ${i + 1} lên trước`} disabled={i === 0} onClick={() => move(i, i - 1)}>↑</button><button aria-label={`Đưa bước ${i + 1} ra sau`} disabled={i === answer.length - 1} onClick={() => move(i, i + 1)}>↓</button></div>}
        </li>;
      })}</ol>
    </div>
    <div className={`seq-observation ${blocked ? 'is-bad' : scene.ok ? 'is-good' : ''}`} role="status">
      <span className="seq-observation-mark">{blocked ? '!' : scene.ok ? '✓' : '↳'}</span>
      <div><strong>{through === 0 ? 'Luồng đang chờ kiểm tra' : scene.status}</strong><p>{through === 0 ? 'Thứ tự hiện tại chưa được kiểm chứng. Chạy thử hoặc sắp lại trực tiếp trên sơ đồ.' : scene.detail}</p></div>
    </div>
  </div>;
}

export function PatchCanvas({ mission: m, answer, disabled, onChange }: { mission: Mission; answer: number[]; disabled: boolean; onChange: (a: number[]) => void }) {
  if (m.item.kind !== 'cloze') return null;
  const q = m.item, changed = answer.some(n => n >= 0);
  // Unselected parts retain the faulty starting implementation so the preview is concrete.
  const preview = answer.map((v, i) => v < 0 ? 1 - q.blanks[i].answer : v);
  return <div className="patch-lab">
    <div className="patch-preview-label"><span className={changed ? 'is-changed' : ''}/>{changed ? 'Kết quả với lựa chọn của bạn' : 'Hiện trạng trước khi sửa'}</div>
    <PatchEffect mission={m} answer={preview}/>
    <div className="patch-editor sk is-soft"><header><span className="patch-file">{m.id.endsWith('arcade-counter') ? 'update-likes.sql' : m.id.endsWith('arcade-retry') ? 'retry-policy.ts' : 'find-user.ts'}</span><span>Chọn bản vá bên dưới</span></header>
      <pre className="arc-code">{q.template.split(/(\{\{\w+\}\})/g).map((part, i) => {
        const match = part.match(/^\{\{(\w+)\}\}$/); if (!match) return <span key={i}>{part}</span>;
        const index = q.blanks.findIndex(b => b.key === match[1]);
        return <mark key={i} className={answer[index] >= 0 ? 'is-filled' : ''}>{answer[index] >= 0 ? q.blanks[index].options[answer[index]] : q.blanks[index].options[1 - q.blanks[index].answer]}</mark>;
      })}</pre>
    </div>
    <div className="arc-token-bank">{q.blanks.map((blank, index) => <fieldset className="arc-patch-choice" key={blank.key}><legend>{index + 1}. {blank.label}</legend><div>{blank.options.map((o, i) => <button key={o} aria-pressed={answer[index] === i} disabled={disabled} onClick={() => onChange(answer.map((v, j) => j === index ? i : v))}><span className="patch-radio"/>{patchLabel(m, blank.key, i)}</button>)}</div></fieldset>)}</div>
  </div>;
}

function PatchEffect({ mission: m, answer }: { mission: Mission; answer: number[] }) {
  if (m.item.kind !== 'cloze') return null;
  const right = m.item.blanks.map((b, i) => answer[i] === b.answer), good = right.every(Boolean);
  if (m.id.endsWith('arcade-retry')) return <div className={`retry-effect ${good ? 'is-good' : ''}`}>
    <div className="retry-chart"><div className="retry-axis"><span>0 ms</span><span>150 ms</span><span>450 ms</span></div>{[0, 1, 2].map((n) => <div className="retry-attempt" key={n}><span>Lượt {n + 1}</span><div><i style={{ left: right[1] ? `${[4, 33, 91][n]}%` : '4%' }}/></div><code>503</code></div>)}<div className="retry-bracket">{right[0] ? 'Dừng sau lượt 3 nếu vẫn lỗi' : 'Không giới hạn lượt · tiếp tục gọi lại…'}</div></div>
    <div className={`retry-service ${good ? 'is-good' : 'is-bad'}`}><MachineIcon/><strong>Downstream</strong><span>{right[1] ? 'Có khoảng nghỉ giữa các lượt' : 'Retry dồn vào cùng thời điểm'}</span></div>
  </div>;
  if (m.id.endsWith('arcade-counter')) return <div className="counter-effect"><div className="counter-requests"><span>Request A <b>+1</b></span><span>Request B <b>+1</b></span></div><span className="effect-arrow">→</span><div className={`counter-total ${right[0] ? 'is-good' : 'is-bad'}`}><small>Bài #42</small><div><s>10</s><span>→</span><b>{right[0] ? '12' : '11'}</b></div><span>{right[0] ? 'Hai lượt tăng được giữ lại' : 'Mất một lượt thích'}</span></div><div className={`counter-other ${right[1] ? '' : 'is-bad'}`}><small>Bài #99</small><b>{right[1] ? '7' : '?'}</b><span>{right[1] ? 'Giữ nguyên' : 'WHERE chưa an toàn'}</span></div></div>;
  return <div className={`sql-effect ${good ? 'is-good' : ''}`}><div className="sql-input"><small>Input từ request</small><code>x' OR 1=1 --</code><span className="input-tag">Không tin cậy</span></div><span className="effect-arrow">→</span><div className="sql-boundary"><MachineIcon kind="database"/><strong>{right[0] ? 'WHERE email = $1' : 'WHERE email = … OR 1=1'}</strong><span>{good ? 'Input được truyền riêng qua [email]' : right[0] ? 'Có placeholder, cần truyền đúng tham số' : 'Input đang đổi cấu trúc truy vấn'}</span></div><span className={`effect-outcome ${good ? 'is-good' : 'is-bad'}`}>{good ? '✓ Tách lệnh và dữ liệu' : '! Chưa an toàn'}</span></div>;
}

export function CapacityCanvas({ mission: m, workers, disabled, onChange }: { mission: Mission; workers: number; disabled: boolean; onChange: (n: number) => void }) {
  const load = m.load!, throughput = m.throughput!, capacity = workers * throughput;
  const incoming = load * 8, completed = Math.min(incoming, capacity * 8), backlog = incoming - completed;
  const pressure = load / capacity, cost = workers * m.cost!;
  const baseline = incoming - Math.min(incoming, throughput * 8);
  return <div className="capacity-lab">
    <div className="capacity-window"><span>So sánh cùng tải · sau 8 giây</span><span>Mỗi chấm ≈ {Math.ceil(incoming / 48)} tác vụ</span></div>
    <div className="capacity-system"><div className="capacity-incoming"><MachineIcon kind="queue"/><strong>{load}<small>tác vụ / giây</small></strong></div><span className="effect-arrow">→</span><div className={`capacity-queue ${backlog ? 'is-bad' : 'is-good'}`}><header><span>Hàng chờ</span><b>{backlog}</b></header><div className="queue-dots">{Array.from({ length: 48 }, (_, i) => <i key={i} className={i < Math.ceil(backlog / incoming * 48) ? 'is-waiting' : ''}/>)}</div><small>{backlog ? 'Công việc đang tích lại' : 'Đã xử lý hết công việc'}</small></div><span className="effect-arrow">→</span><div className="capacity-output"><MachineIcon kind="check"/><strong>{completed}</strong><span>đã xử lý / {incoming}</span></div></div>
    <div className="worker-allocation"><header><h2>Cấp bao nhiêu worker?</h2><span>{throughput} tác vụ/s · {m.cost} điểm / máy</span></header><div className="arc-workers">{Array.from({ length: m.limit! }, (_, i) => <button key={i} className={i < workers ? 'is-on' : ''} aria-label={`Dùng ${i + 1} worker`} aria-pressed={workers === i + 1} disabled={disabled} onClick={() => onChange(i + 1)}><MachineIcon/><span>{i + 1}</span></button>)}</div><label className="arc-slider"><span>Số worker <b>{workers}</b></span><input aria-label="Số worker" type="range" min={1} max={m.limit} value={workers} disabled={disabled} onChange={e => onChange(Number(e.target.value))}/></label></div>
    <div className="capacity-comparison"><div><span>Hàng chờ với 1 worker</span><strong>{baseline} <small>tác vụ</small></strong><i><b style={{ width: `${baseline / incoming * 100}%` }}/></i></div><div className={backlog ? 'is-bad' : 'is-good'}><span>Với {workers} worker bạn chọn</span><strong>{backlog} <small>tác vụ còn chờ</small></strong><i><b style={{ width: `${backlog / incoming * 100}%` }}/></i></div></div>
    <div className="arc-resource-meters"><div className={pressure > .8 ? 'is-over' : 'is-within'}><span>Tải mỗi worker <b>{Math.round(pressure * 100)}%</b></span><div className="resource-bar"><i style={{ width: `${Math.min(100, pressure * 100)}%` }}/><em style={{ left: '80%' }}/></div><small>Mục tiêu ≤ 80%</small></div><div className={cost > m.budget! ? 'is-over' : 'is-within'}><span>Chi phí <b>{cost} / {m.budget}</b></span><div className="resource-bar"><i style={{ width: `${Math.min(100, cost / m.budget! * 100)}%` }}/></div><small>{cost > m.budget! ? 'Đang vượt ngân sách' : 'Trong ngân sách'}</small></div></div>
  </div>;
}
