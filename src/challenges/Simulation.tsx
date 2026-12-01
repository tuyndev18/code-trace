import { useEffect, useMemo, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Stage, Box, Label, Wire, Packet, Pill } from '../viz/primitives';
import { usePlayer } from '../engine/usePlayer';
import { IconPlay, IconPause, IconPrev, IconNext, IconReset } from '../engine/Icons';
import type { Tone } from '../engine/types';
import type { Challenge, ExperimentResult, SimulationFrame } from './model.mjs';

function explanation(frame: SimulationFrame, result: ExperimentResult) {
  const waiting = [...frame.resources].sort((a, b) => b.queued - a.queued)[0];
  if (waiting?.queued) return `${waiting.label}: ${waiting.queued} công việc đang chờ, ${waiting.active}/${waiting.lanes} vị trí xử lý đang bận.`;
  if (frame.failed) return `${frame.failed} request đã timeout hoặc bị từ chối. Hàng chờ trống lại không có nghĩa tất cả đã được xử lý thành công.`;
  if (frame.time === 0) return 'Request bắt đầu đi vào hệ thống. Bấm chạy hoặc tiến từng bước để xem luồng xử lý.';
  if (frame.inFlight === 0 && frame.time >= 8000) return `Đã trả xong ${frame.completed} request. ${result.benefit}`;
  return `${frame.completed} request đã xong, ${frame.inFlight} đang trên đường xử lý. ${result.benefit}`;
}

function Lane({ result, frame, previous, y, title, corrected, index }: { result: ExperimentResult; frame: SimulationFrame; previous?: SimulationFrame; y: number; title: string; corrected: boolean; index: number }) {
  const resources = frame.resources;
  const xs = resources.length === 1 ? [410] : resources.length === 2 ? [265, 560] : [205, 415, 625];
  const w = resources.length === 3 ? 152 : 185;
  const pos: Record<string, { x: number; w: number }> = { client: { x: 20, w: 120 }, done: { x: 825, w: 115 } };
  resources.forEach((r, i) => { pos[r.id] = { x: xs[i], w }; });
  const laneTone: Tone = corrected ? (result.passed ? 'ok' : 'kernel') : 'danger';
  return <>
    <Label x={22} y={y + 20} size={18} weight={700} tone={laneTone}>{title}</Label>
    <Label x={938} y={y + 20} anchor="end" size={13}>{frame.issued} vào · {frame.completed} xong · {frame.failed} lỗi</Label>
    {frame.flows.map((f) => {
      const from = pos[f.from], to = pos[f.to];
      if (!from || !to) return null;
      const before = previous?.flows.find((p) => p.from === f.from && p.to === f.to)?.count ?? 0;
      const delta = f.count - before;
      const self = f.from === f.to;
      if (self) return delta > 0 ? <g key={`${f.from}:${f.to}`}><Wire from={[from.x + from.w, y + 74]} to={[from.x + from.w, y + 140]} tone={corrected ? 'net' : 'app'} arrow="end" active bend={-55} /><Packet x={from.x + from.w + 24} y={y + 108} layers={[{ text: `×${delta}`, tone: corrected ? 'net' : 'app' }]} /></g> : null;
      const x1 = from.x + from.w, x2 = self ? from.x : to.x;
      const bend = self ? 100 : Math.abs(x2 - x1) > 380 ? -70 : 0;
      const py = y + (self ? 60 : 95);
      const phase = (index % 3 + 1) / 4;
      return <g key={`${f.from}:${f.to}`}>
        <Wire from={[x1, py]} to={[x2, py]} tone={delta > 0 ? (corrected ? 'net' : 'app') : 'muted'} arrow="end" active={delta > 0} bend={bend} />
        {delta > 0 && <Packet key={`${f.from}:${f.to}:packet`} x={x1 + (x2 - x1) * phase} y={py + (self ? -44 : bend ? 28 : 0)} layers={[{ text: `${delta} tác vụ`, tone: corrected ? 'net' : 'app' }]} />}
      </g>;
    })}
    <Box x={20} y={y + 54} w={120} h={88} title="Client / Jobs" sub={`${result.load} / giây`} tone="app" active={frame.time < 8000}>
      <Label x={12} y={65} size={13}>{frame.issued} đã gửi</Label>
    </Box>
    {resources.map((r, i) => {
      const disabled = result.assumptions[i]?.ms === 0;
      const hot = r.queued > 0;
      const tone: Tone = hot ? 'danger' : disabled ? 'muted' : corrected ? 'net' : 'app';
      return <g key={r.id}>
        <Box x={xs[i]} y={y + 48} w={w} h={114} title={r.label} sub={disabled ? 'Được bỏ qua ở phương án này' : `${r.active}/${r.lanes} đang xử lý`} tone={tone} active={hot || r.active > 0} dim={disabled}>
          {Array.from({ length: Math.min(6, r.lanes) }, (_, n) => <rect key={n} x={12 + n * 20} y={51} width={14} height={12} rx={3} fill={n < r.active ? (corrected ? 'var(--c-net)' : 'var(--c-app)') : 'var(--panel-2)'} stroke="var(--line-2)" />)}
          <Label x={12} y={82} size={12}>{disabled ? 'Không cần thực hiện' : (result.assumptions[i]?.repeat ?? 1) > 1 ? `${result.assumptions[i].repeat} lượt / request` : result.assumptions[i]?.chance !== undefined ? `${Math.round(result.assumptions[i].chance! * 1000) / 10}% request đi qua` : `${Math.round(result.assumptions[i]?.ms ?? 0)} ms / tác vụ`}</Label>
          <Label x={12} y={101} size={13} tone={hot ? 'danger' : 'muted'}>{r.queued ? `${r.queued} công việc chờ` : disabled ? 'Không đi qua' : 'Không có hàng chờ'}</Label>
        </Box>
        {hot && <g><Wire from={[xs[i] + w / 2, y + 171]} to={[xs[i] + w / 2, y + 163]} tone="danger" arrow="end" /><Label x={xs[i] + w / 2} y={y + 198} anchor="middle" size={13} tone="danger" weight={700}>CHỜ: {r.queued}</Label>
          {Array.from({ length: Math.min(9, r.queued) }, (_, n) => <rect key={n} x={xs[i] + 8 + n * 16} y={y + 208} width={11} height={14} rx={2} fill="var(--c-danger)" opacity={.4 + n * .06} />)}</g>}
      </g>;
    })}
    <Box x={825} y={y + 54} w={115} h={88} title="Kết quả" sub={`${frame.completed} thành công`} tone={frame.failed ? 'danger' : 'ok'} active={frame.completed > 0}>
      <Label x={12} y={65} size={13} tone={frame.failed ? 'danger' : 'ok'}>{frame.failed} lỗi / timeout</Label>
    </Box>
    <Pill x={880} y={y + 169} text={`p95 ${frame.p95} ms`} tone="muted" anchor="middle" />
  </>;
}

export function ChallengeSimulation({ challenge, baseline, selected, label, noteTarget, beforeOnly = false, view = 'compare' }: { challenge: Challenge; baseline: ExperimentResult; selected: ExperimentResult; label: string; noteTarget?: HTMLElement | null; beforeOnly?: boolean; view?: 'before' | 'after' | 'compare' }) {
  const display = beforeOnly ? 'before' : view;
  const key = useMemo(() => ({ baseline, selected, beforeOnly }), [baseline, selected, beforeOnly]);
  const player = usePlayer(baseline.frames.length, key, false);
  useEffect(() => { player.setSpeed(4); }, []);
  useEffect(() => { player.setIndex(14); }, [key]);
  const i = Math.min(player.index, baseline.frames.length - 1);
  const before = baseline.frames[i], after = selected.frames[i];
  const jump = (n: number) => player.setIndex(Math.min(baseline.frames.length - 1, n));
  const notes = <div className="ch-scene-notes" aria-live="polite">{display !== 'after' && <div><b>{beforeOnly ? 'Bằng chứng trong mô phỏng' : 'Trước khi sửa'}</b><p>{explanation(before, baseline)}</p></div>}{display !== 'before' && <div><b>Sau khi áp dụng: {label}</b><p>{explanation(after, selected)}</p></div>}</div>;
  return <section className="ch-simulation" aria-label="Mô phỏng trước và sau tối ưu">
    <div className="ch-sim-heading"><div><span className="ch-eyebrow">CÙNG MỨC TẢI · CÙNG MỘT TIMELINE</span><h2>Nhìn hệ thống trước và sau khi sửa</h2></div><span className="chip">{selected.load} request / giây</span></div>
    <div className="ch-scene-scroll"><div className="ch-scene" style={{ '--dur': `${player.transitionMs}ms` } as CSSProperties}>
      <Stage height={display === 'compare' ? 540 : 300} label={`Mô phỏng ${challenge.title}: trước và sau với ${label}`}>
        {display !== 'after' && <Lane result={baseline} frame={before} previous={baseline.frames[i - 1]} y={display === 'compare' ? 14 : 28} title="TRƯỚC · Hệ thống đang gặp sự cố" corrected={false} index={i} />}
        {display === 'compare' && <line x1={20} x2={940} y1={272} y2={272} stroke="var(--line-2)" strokeDasharray="6 6" />}
        {display !== 'before' && <Lane result={selected} frame={after} previous={selected.frames[i - 1]} y={display === 'compare' ? 292 : 28} title="SAU · Phương án đang chọn" corrected index={i} />}
      </Stage>
    </div></div>
    <div className="ch-player">
      <button className="btn" onClick={player.reset} aria-label="Về đầu mô phỏng"><IconReset /></button>
      <button className="btn" onClick={player.prev} disabled={i === 0} aria-label="Bước trước"><IconPrev /></button>
      <button className="btn is-primary" onClick={player.toggle}>{player.playing ? <IconPause /> : <IconPlay />}{player.playing ? 'Tạm dừng' : 'Chạy mô phỏng'}</button>
      <button className="btn" onClick={player.next} disabled={i === player.count - 1} aria-label="Bước tiếp"><IconNext /></button>
      <label className="ch-speed">Tốc độ<select aria-label="Tốc độ mô phỏng" value={player.speed} onChange={(e) => player.setSpeed(Number(e.target.value))}><option value="1">Chậm</option><option value="2">Vừa</option><option value="4">Nhanh</option></select></label>
      <span className="ch-time">{(before.time / 1000).toFixed(2)} s · bước {i + 1}/{player.count}</span>
      <input className="ch-timeline" aria-label="Tua mô phỏng" type="range" min={0} max={player.count - 1} value={i} onChange={(e) => player.setIndex(Number(e.target.value))} />
    </div>
    <div className="ch-milestones"><button onClick={() => jump(0)}>1. Request đi vào</button><button onClick={() => jump(14)}>2. Quan sát hàng chờ</button><button onClick={() => jump(26)}>3. Kiểm tra timeout</button><button onClick={player.end}>4. Xem kết quả cuối</button></div>
    {noteTarget ? createPortal(notes, noteTarget) : notes}
    <p className="ch-scene-legend">Ô màu = vị trí đang xử lý · Ô đỏ dưới thành phần = công việc đang chờ · Gói trên mũi tên = số tác vụ đi qua trong bước 250 ms. Request mới dừng ở giây 8, mô phỏng tiếp tục để xử lý phần còn lại. Trên điện thoại có thể vuốt ngang sân khấu.</p>
  </section>;
}
