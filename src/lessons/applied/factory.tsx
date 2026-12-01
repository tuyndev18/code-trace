import type { Lesson, Tone, ViewProps } from '../../engine/types';
import { recorder, log } from '../../engine/recorder';
import { Box, Html, Pill, Stage, Wire } from '../../viz/primitives';
import type { AppliedCase, CaseAssessment, CaseInputs } from './types';

interface CaseState {
  phase: string;
  active: number;
  strategy: string;
  load: number;
  fault: boolean;
  assessment: CaseAssessment;
  evidence: string[];
}
const metricPasses = (m: CaseAssessment['metrics'][number]) =>
  m.target === undefined || (m.minimum ? m.value >= m.target : m.value <= m.target);
const format = (n: number) => new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 }).format(n);

export function createAppliedLesson(c: AppliedCase): Lesson<CaseState> {
  function build(inputs: Record<string, unknown>) {
    const strategy = Math.max(0, Math.min(2, Number(inputs.strategy ?? c.recommended))) | 0;
    const load = Math.max(0.5, Math.min(3, Number(inputs.load ?? 100) / 100));
    const fault = inputs.fault === true;
    const chosen = c.strategies[strategy];
    const evaluate = (sample: CaseInputs) => {
      const result = c.assess(sample);
      if (result.metrics.length !== 4 || result.metrics.some(m => !Number.isFinite(m.value))) {
        throw new Error(`${c.id}: invalid assessment metrics`);
      }
      return result;
    };
    const baseline = evaluate({ strategy: 0, load: 1, fault: false });
    const r = recorder<CaseState>({
      phase: 'Mốc tham chiếu', active: 0, strategy: `Tham chiếu mô hình: ${c.strategies[0].name}`, load: 1, fault: false,
      assessment: baseline, evidence: [],
    });
    const step = (title: string, note: string, phase: string, active = 0, code?: string) => {
      r.step({ title, note: <p>{note}</p>, code, log: log.app(`${phase}: ${title}`) }, s => {
        s.phase = phase; s.active = active;
      });
    };
    step('Bối cảnh và yêu cầu', `${c.context} Bảng chỉ số ban đầu là mốc tham chiếu của phương án 1 ở tải cơ sở, chưa tiêm lỗi; các bằng chứng của sự cố được đọc ở các bước tiếp theo.`, 'Tiếp nhận');
    step('Bất biến cần giữ', c.invariant, 'Yêu cầu', 3);
    step('Chốt giả định trước khi tính', c.assumptions.join(' '), 'Giả định');
    c.evidence.forEach((e, i) => {
      r.step({ title: `Bằng chứng ${i + 1}: ${e.source}`, note: <><p>{e.observation}</p><p>{e.interpretation}</p></>, log: log.app(e.observation) }, s => {
        s.phase = 'Điều tra'; s.active = i + 1;
        s.evidence = [...s.evidence, `${e.source}: ${e.observation}`];
      });
    });
    step('Ghép bằng chứng để tìm nguyên nhân', c.diagnosis, 'Chẩn đoán', 2);
    c.strategies.forEach((st, i) => step(`Phương án ${i + 1}: ${st.name}`,
      `${st.mechanism} Đánh đổi: ${st.tradeoff}`, 'So sánh', i));
    step(`Thử: ${chosen.name}`, `${chosen.mechanism} ${chosen.tradeoff}`, 'Chọn phương án', 1);
    c.runbook.forEach((action, i) => step(`Runbook đề xuất ${i + 1}: ${action.title}`,
      `Quy trình cho phương án “${c.strategies[c.recommended].name}”: ${action.note}` +
      (strategy === c.recommended ? '' : ` Đây là kế hoạch để so sánh; lượt mô phỏng này vẫn thử “${chosen.name}”.`),
      'Review thay đổi', Math.min(3, i + 1), action.code));
    const sample = (title: string, factor: number, inject: boolean) => {
      const a = evaluate({ strategy, load: factor, fault: inject });
      r.step({ title, note: <><p>{a.outcome}</p><p>Các con số là kết quả của mô hình theo giả định trong bài; cần đo lại trên hệ thống của bạn.</p></>,
        log: (a.invariantHolds ? log.ok : log.warn)(a.outcome) }, s => {
        s.phase = inject ? 'Tiêm lỗi' : 'Thử tải'; s.active = inject ? 2 : 1;
        s.strategy = chosen.name; s.load = factor; s.fault = inject; s.assessment = a;
      });
    };
    sample('Thử ở 50% tải cơ sở', 0.5, false);
    sample('Thử ở tải cơ sở', 1, false);
    sample(`Thử ở ${Math.round(load * 100)}% tải đã chọn`, load, false);
    sample(fault ? `Tiêm lỗi: ${c.fault}` : 'Đối chiếu khi chưa tiêm lỗi', load, fault);
    c.verification.forEach((check, i) => step(`Kiểm chứng ${i + 1}`, check, 'Kiểm chứng', 3));
    step('Điều kiện dừng và quay lui', c.rollback, 'Quay lui', 0);
    step('Bài tập vận dụng tiếp theo', c.followUp, 'Thực hành', 1);
    const final = evaluate({ strategy, load, fault });
    r.step({ title: 'Kết luận theo dữ liệu', note: <><p>{final.outcome}</p><p>{chosen.tradeoff}</p>
      <p>Thử phương án khác, tăng tải và bật tình huống lỗi; so cả bất biến nghiệp vụ lẫn các ngưỡng vận hành.</p></>,
      log: (final.invariantHolds ? log.ok : log.warn)(`Bất biến: ${final.invariantHolds ? 'giữ được' : 'bị vi phạm trong kịch bản này'}`) }, s => {
      s.phase = 'Kết luận'; s.active = 3; s.assessment = final;
    });
    return r.frames;
  }

  function View({ frame }: ViewProps<CaseState>) {
    const s = frame.state;
    const a = s.assessment;
    return <Stage label={c.title}>
      <Pill x={20} y={16} text={`${c.level} · ${s.phase}`} tone="dns" />
      <Pill x={690} y={16} text={`Tải ${Math.round(s.load * 100)}% · lỗi ${s.fault ? 'bật' : 'tắt'}`} tone={s.fault ? 'danger' : 'muted'} />
      {c.systems.map((system, i) => <g key={system}>
        <Box x={20 + i * 240} y={70} w={200} h={68} title={system} sub={i === s.active ? 'đang phân tích' : 'ranh giới hệ thống'} tone={i === s.active ? 'app' : 'kernel'} active={i === s.active} />
        {i < 3 && <Wire from={[222 + i * 240, 104]} to={[256 + i * 240, 104]} arrow="end" tone="net" active={i === s.active} />}
      </g>)}
      <Html x={20} y={158} w={920} h={54}>
        <div style={{ padding: '8px 12px', border: '1px solid var(--line-2)', borderRadius: 8, background: 'var(--panel-2)', fontSize: 15 }}>
          <b>Phương án đang thử:</b> {s.strategy}
        </div>
      </Html>
      {a.metrics.map((metric, i) => {
        const tone: Tone = metric.target === undefined ? 'net' : metricPasses(metric) ? 'ok' : 'danger';
        return <Html key={metric.label} x={20 + i * 235} y={224} w={215} h={106}>
          <div style={{ height: '100%', boxSizing: 'border-box', border: '1px solid var(--line-2)', borderRadius: 8, padding: '9px 12px', background: 'var(--panel-2)' }}>
            <div style={{ fontSize: 14, lineHeight: 1.25 }}>{metric.label}</div>
            <div style={{ color: `var(--c-${tone})`, fontSize: 23, fontWeight: 700, paddingTop: 4 }}>{format(metric.value)} <span style={{ fontSize: 12 }}>{metric.unit}</span></div>
            <div style={{ color: 'var(--muted)', fontSize: 12 }}>{metric.target === undefined ? 'Thông số mô hình' : `Ngưỡng ${metric.minimum ? '≥' : '≤'} ${format(metric.target)} ${metric.unit}`}</div>
          </div>
        </Html>;
      })}
      <Html x={20} y={348} w={920} h={118}>
        <div style={{ height: '100%', boxSizing: 'border-box', border: '1px solid var(--line-2)', borderRadius: 8, padding: '9px 12px', fontSize: 14, lineHeight: 1.4, background: 'var(--panel-2)' }}>
          <b>{s.evidence.length ? 'Bằng chứng đã thu thập' : 'Mục tiêu cần giữ'}</b>
          {(s.evidence.length ? s.evidence : [c.invariant]).map((line, i) => <div key={i} style={{ whiteSpace: 'nowrap', textOverflow: 'ellipsis', overflow: 'hidden' }}>{line}</div>)}
        </div>
      </Html>
      <Pill x={20} y={486} text={`Bất biến: ${a.invariantHolds ? 'giữ được' : 'vi phạm'}`} tone={a.invariantHolds ? 'ok' : 'danger'} solid />
      <Pill x={340} y={486} text="Ước lượng theo giả định · không phải benchmark" tone="muted" />
    </Stage>;
  }

  function Explain() {
    return <>
      <h2>Bài toán và hợp đồng nghiệp vụ</h2><p>{c.context}</p><p><b>Bất biến:</b> {c.invariant}</p>
      <h2>Giả định của mô hình</h2><ul>{c.assumptions.map(x => <li key={x}>{x}</li>)}</ul>
      <p>Tham số tải nhân trên tải cơ sở. Bật tình huống lỗi để thử: {c.fault}. Số liệu minh hoạ được tính từ giả định; chúng không thay thế benchmark, thử tải hay diễn tập khôi phục.</p>
      <h2>Đọc bằng chứng và chẩn đoán</h2>{c.evidence.map(e => <div key={e.source}><h3>{e.source}</h3><p>{e.observation}</p><p>{e.interpretation}</p></div>)}<p>{c.diagnosis}</p>
      <h2>Phương án và đánh đổi</h2><table><thead><tr><th>Phương án</th><th>Cơ chế</th><th>Cái giá</th></tr></thead><tbody>{c.strategies.map(st => <tr key={st.name}><td>{st.name}</td><td>{st.mechanism}</td><td>{st.tradeoff}</td></tr>)}</tbody></table>
      <h2>Runbook để thực hiện</h2><p>Quy trình đề xuất cho giả định hiện tại: {c.strategies[c.recommended].name}. Khi ràng buộc thay đổi, cần đánh giá lại lựa chọn.</p><ol>{c.runbook.map(st => <li key={st.title}><b>{st.title}:</b> {st.note}</li>)}</ol>
      <h2>Kiểm chứng và quay lui</h2><ul>{c.verification.map(x => <li key={x}>{x}</li>)}</ul><p>{c.rollback}</p>
      <h2>Bài tập vận dụng</h2><p>{c.followUp}</p><p>{c.estimate.prompt}</p>
      <h2>Tài liệu đối chiếu</h2><ul>{c.references.map(ref => <li key={ref.url}><a href={ref.url} target="_blank" rel="noreferrer">{ref.title}</a></li>)}</ul>
    </>;
  }

  return {
    id: c.id, section: 'applied', order: c.order, level: c.level, title: c.title, short: c.short,
    summary: c.summary, code: c.code, build, View, Explain,
    defaults: { strategy: String(c.recommended), load: 100, fault: false },
    inputs: [
      { key: 'strategy', label: 'Phương án', type: 'select', options: c.strategies.map((s, i) => ({ value: String(i), label: s.name })) },
      { key: 'load', label: 'Tải so với cơ sở (%)', type: 'range', min: 50, max: 300, step: 25, hint: 'Tăng tải rồi so với giới hạn của mô hình, không suy ra năng lực máy thật.' },
      { key: 'fault', label: 'Tiêm tình huống lỗi', type: 'toggle', hint: c.fault },
    ],
    legend: [{ tone: 'app', label: 'Đang phân tích' }, { tone: 'ok', label: 'Đạt ngưỡng' }, { tone: 'danger', label: 'Vi phạm hoặc quá ngưỡng' }],
  };
}
