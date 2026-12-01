import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Mover, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

interface Proc {
  id: string;
  arrive: number;
  burst: number;
  tone: Tone;
}

interface S {
  t: number;
  running: string | null;
  ready: string[];
  remaining: Record<string, number>;
  waiting: Record<string, number>;
  finish: Record<string, number>;
  arrived: string[];
  gantt: { id: string | null; start: number; end: number }[];
  used: number;
  /** Tổng thời gian khi mô phỏng kết thúc (để chia trục Gantt). */
  total: number;
}

const WORKLOADS: Record<string, Proc[]> = {
  classic: [
    { id: 'P1', arrive: 0, burst: 5, tone: 'app' },
    { id: 'P2', arrive: 1, burst: 3, tone: 'net' },
    { id: 'P3', arrive: 2, burst: 1, tone: 'dns' },
    { id: 'P4', arrive: 3, burst: 2, tone: 'kernel' },
  ],
  convoy: [
    { id: 'P1', arrive: 0, burst: 8, tone: 'app' },
    { id: 'P2', arrive: 1, burst: 1, tone: 'net' },
    { id: 'P3', arrive: 1, burst: 1, tone: 'dns' },
    { id: 'P4', arrive: 2, burst: 2, tone: 'kernel' },
  ],
  gap: [
    { id: 'P1', arrive: 0, burst: 2, tone: 'app' },
    { id: 'P2', arrive: 4, burst: 3, tone: 'net' },
    { id: 'P3', arrive: 5, burst: 2, tone: 'dns' },
    { id: 'P4', arrive: 5, burst: 1, tone: 'kernel' },
  ],
};

const POLICY_NAME: Record<string, string> = { fcfs: 'FCFS', sjf: 'SJF', rr: 'Round Robin' };

const SCHED: CodeFile['variants'] = {
  go: {
    file: 'scheduler.go',
    source: `// scheduler.go: mỗi vòng lặp là 1 đơn vị thời gian
func Schedule(procs []*Proc, policy string, quantum int) { «sig»
	t, used := 0, 0 «sig»
	var ready []*Proc «sig»
	var running *Proc «sig»
	for !allDone(procs) { «loop»
		// 1. Tiến trình mới đến → vào cuối hàng đợi
		ready = append(ready, arrivalsAt(procs, t)...) «arrive»
		// 2. Round Robin: hết quantum → nhường CPU, xếp lại cuối hàng
		if policy == "RR" && running != nil && used == quantum { «quantum»
			ready, running = append(ready, running), nil «requeue»
		}
		// 3. CPU rảnh → chọn tiến trình tiếp theo
		if running == nil && len(ready) > 0 { «pick»
			running, used = pick(ready, policy), 0 «pick»
			ready = slices.DeleteFunc(ready, func(p *Proc) bool { return p == running }) «pick»
		}
		// 4. Chạy 1 đơn vị thời gian
		if running != nil { «tick»
			running.Remaining-- «tick»
			used++ «tick»
		} «tick»
		for _, p := range ready { «tick»
			p.Waiting++ «tick»
		} «tick»
		t++ «tick»
		// 5. Chạy xong → giải phóng CPU
		if running != nil && running.Remaining == 0 { «done»
			running.Finish, running = t, nil «done»
		}
	}
}

func pick(ready []*Proc, policy string) *Proc {
	if policy == "SJF" { // job ngắn nhất (ngang nhau → ai đứng trước) «sjf»
		return slices.MinFunc(ready, func(a, b *Proc) int { return a.Remaining - b.Remaining }) «sjf»
	}
	return ready[0] // FCFS & RR: ai đến trước «fcfs»
}
`,
  },
  node: {
    file: 'scheduler.ts',
    source: `// scheduler.ts: mỗi vòng lặp là 1 đơn vị thời gian
type Proc = { id: string; arrive: number; remaining: number; waiting: number; finish?: number };

function schedule(procs: Proc[], policy: "FCFS" | "SJF" | "RR", quantum = 2) { «sig»
  let t = 0, used = 0, running: Proc | null = null; «sig»
  const ready: Proc[] = []; «sig»
  while (!allDone(procs)) { «loop»
    // 1. Tiến trình mới đến → vào cuối hàng đợi
    ready.push(...arrivalsAt(procs, t)); «arrive»
    // 2. Round Robin: hết quantum → nhường CPU, xếp lại cuối hàng
    if (policy === "RR" && running && used === quantum) { «quantum»
      ready.push(running); «requeue»
      running = null; «requeue»
    }
    // 3. CPU rảnh → chọn tiến trình tiếp theo
    if (!running && ready.length) { «pick»
      running = pick(ready, policy); «pick»
      ready.splice(ready.indexOf(running), 1); «pick»
      used = 0; «pick»
    }
    // 4. Chạy 1 đơn vị thời gian
    if (running) { running.remaining--; used++; } «tick»
    for (const p of ready) p.waiting++; «tick»
    t++; «tick»
    // 5. Chạy xong → giải phóng CPU
    if (running && running.remaining === 0) { «done»
      running.finish = t; «done»
      running = null; «done»
    }
  }
}

function pick(ready: Proc[], policy: string): Proc {
  if (policy === "SJF") // job ngắn nhất (ngang nhau → ai đứng trước) «sjf»
    return ready.reduce((best, p) => (p.remaining < best.remaining ? p : best)); «sjf»
  return ready[0]; // FCFS & RR: ai đến trước «fcfs»
}
`,
  },
  java: {
    file: 'Scheduler.java',
    source: `// Scheduler.java (Java 21): mỗi vòng lặp là 1 đơn vị thời gian
static void schedule(List<Proc> procs, String policy, int quantum) { «sig»
    int t = 0, used = 0; «sig»
    Proc running = null; «sig»
    List<Proc> ready = new ArrayList<>(); «sig»
    while (!allDone(procs)) { «loop»
        // 1. Tiến trình mới đến → vào cuối hàng đợi
        ready.addAll(arrivalsAt(procs, t)); «arrive»
        // 2. Round Robin: hết quantum → nhường CPU, xếp lại cuối hàng
        if (policy.equals("RR") && running != null && used == quantum) { «quantum»
            ready.add(running); «requeue»
            running = null; «requeue»
        }
        // 3. CPU rảnh → chọn tiến trình tiếp theo
        if (running == null && !ready.isEmpty()) { «pick»
            running = pick(ready, policy); «pick»
            ready.remove(running); «pick»
            used = 0; «pick»
        }
        // 4. Chạy 1 đơn vị thời gian
        if (running != null) { running.remaining--; used++; } «tick»
        for (Proc p : ready) p.waiting++; «tick»
        t++; «tick»
        // 5. Chạy xong → giải phóng CPU
        if (running != null && running.remaining == 0) { «done»
            running.finish = t; «done»
            running = null; «done»
        }
    }
}

static Proc pick(List<Proc> ready, String policy) {
    if (policy.equals("SJF")) // job ngắn nhất (ngang nhau → ai đứng trước) «sjf»
        return Collections.min(ready, Comparator.comparingInt(p -> p.remaining)); «sjf»
    return ready.getFirst(); // FCFS & RR: ai đến trước «fcfs»
}
`,
  },
  csharp: {
    file: 'Scheduler.cs',
    source: `// Scheduler.cs: mỗi vòng lặp là 1 đơn vị thời gian
static void Schedule(List<Proc> procs, string policy, int quantum = 2) «sig»
{
    int t = 0, used = 0; «sig»
    Proc? running = null; «sig»
    var ready = new List<Proc>(); «sig»
    while (!AllDone(procs)) «loop»
    {
        // 1. Tiến trình mới đến → vào cuối hàng đợi
        ready.AddRange(ArrivalsAt(procs, t)); «arrive»
        // 2. Round Robin: hết quantum → nhường CPU, xếp lại cuối hàng
        if (policy == "RR" && running != null && used == quantum) «quantum»
        {
            ready.Add(running); «requeue»
            running = null; «requeue»
        }
        // 3. CPU rảnh → chọn tiến trình tiếp theo
        if (running == null && ready.Count > 0) «pick»
        {
            running = Pick(ready, policy); «pick»
            ready.Remove(running); «pick»
            used = 0; «pick»
        }
        // 4. Chạy 1 đơn vị thời gian
        if (running != null) { running.Remaining--; used++; } «tick»
        foreach (var p in ready) p.Waiting++; «tick»
        t++; «tick»
        // 5. Chạy xong → giải phóng CPU
        if (running is { Remaining: 0 }) «done»
        {
            running.Finish = t; «done»
            running = null; «done»
        }
    }
}

static Proc Pick(List<Proc> ready, string policy) =>
    policy == "SJF"
        ? ready.MinBy(p => p.Remaining)! // job ngắn nhất (ngang nhau → ai đứng trước) «sjf»
        : ready[0];                      // FCFS & RR: ai đến trước «fcfs»
`,
  },
  rust: {
    file: 'scheduler.rs',
    source: `// scheduler.rs: mỗi vòng lặp là 1 đơn vị thời gian
// ready/running giữ chỉ số (index) vào procs để khỏi tranh chấp mượn (borrow)
fn schedule(procs: &mut [Proc], policy: Policy, quantum: u32) { «sig»
    let (mut t, mut used) = (0, 0); «sig»
    let mut ready: VecDeque<usize> = VecDeque::new(); «sig»
    let mut running: Option<usize> = None; «sig»
    while !all_done(procs) { «loop»
        // 1. Tiến trình mới đến → vào cuối hàng đợi
        ready.extend(arrivals_at(procs, t)); «arrive»
        // 2. Round Robin: hết quantum → nhường CPU, xếp lại cuối hàng
        if policy == Policy::RR && running.is_some() && used == quantum { «quantum»
            ready.push_back(running.take().unwrap()); «requeue»
        }
        // 3. CPU rảnh → chọn tiến trình tiếp theo
        if running.is_none() && !ready.is_empty() { «pick»
            running = ready.remove(pick(&ready, procs, policy)); «pick»
            used = 0; «pick»
        }
        // 4. Chạy 1 đơn vị thời gian
        if let Some(r) = running { procs[r].remaining -= 1; used += 1; } «tick»
        for &p in &ready { procs[p].waiting += 1; } «tick»
        t += 1; «tick»
        // 5. Chạy xong → giải phóng CPU
        if let Some(r) = running.filter(|&r| procs[r].remaining == 0) { «done»
            procs[r].finish = t; «done»
            running = None; «done»
        }
    }
}

fn pick(ready: &VecDeque<usize>, procs: &[Proc], policy: Policy) -> usize {
    match policy {
        // job ngắn nhất (ngang nhau → min_by_key lấy phần tử đứng trước) «sjf»
        Policy::SJF => (0..ready.len()).min_by_key(|&i| procs[ready[i]].remaining).unwrap(), «sjf»
        _ => 0, // FCFS & RR: ai đến trước «fcfs»
    }
}
`,
  },
};

function build(inputs: Record<string, unknown>) {
  const policy = String(inputs.policy ?? 'fcfs');
  const quantum = Number(inputs.quantum ?? 2);
  const procs = WORKLOADS[String(inputs.workload ?? 'classic')] ?? WORKLOADS.classic;
  const total = procs.reduce((a, p) => a + p.burst, 0) + idleTime(procs);

  const r = recorder<S>({
    t: 0,
    running: null,
    ready: [],
    remaining: Object.fromEntries(procs.map((p) => [p.id, p.burst])),
    waiting: Object.fromEntries(procs.map((p) => [p.id, 0])),
    finish: {},
    arrived: [],
    gantt: [],
    used: 0,
    total,
  });
  const s = r.state;
  const pname = POLICY_NAME[policy];
  /** Thời điểm mỗi tiến trình được chạy lần đầu (để tính response time). */
  const firstRun: Record<string, number> = {};

  r.step({
    title: `Khởi đầu: 4 tiến trình, 1 CPU, chính sách ${pname}`,
    note: (
      <>
        <p>
          Mỗi tiến trình có <b>thời điểm đến</b> (arrival) và <b>burst</b>: số đơn vị thời gian CPU nó cần. Chỉ có một CPU nên
          tại mỗi thời điểm chỉ một tiến trình được chạy, những tiến trình khác phải đứng trong <b>ready queue</b>.
        </p>
        <p>
          Câu hỏi của bộ lập lịch: <i>CPU rảnh thì cho ai chạy tiếp?</i> Bấm ▶ để xem {pname} trả lời.
        </p>
      </>
    ),
    code: 'scheduler:@sig',
    log: log.os(`policy=${pname}${policy === 'rr' ? `, quantum=${quantum}` : ''}`),
  });

  let guard = 0;
  while (Object.keys(s.finish).length < procs.length && guard++ < 200) {
    const events: string[] = [];
    const lines: string[] = [];
    const logs = [];

    // 1. Đến
    const arrivals = procs.filter((p) => p.arrive === s.t);
    for (const p of arrivals) {
      s.ready.push(p.id);
      s.arrived.push(p.id);
    }
    if (arrivals.length) {
      events.push(`${arrivals.map((p) => p.id).join(', ')} đến và xếp vào cuối ready queue.`);
      lines.push('@arrive');
      logs.push(log.os(`t=${s.t}: ${arrivals.map((p) => p.id).join(', ')} đến`));
    }

    // 2. RR hết quantum
    if (policy === 'rr' && s.running && s.used === quantum) {
      const prev = s.running;
      if (s.ready.length === 0) {
        // Không ai chờ → tiếp tục chạy, coi như quantum mới
        s.used = 0;
        events.push(`${prev} hết quantum nhưng không ai chờ, nên tiếp tục chạy.`);
        lines.push('@quantum');
      } else {
        s.ready.push(prev);
        s.running = null;
        events.push(`${prev} dùng hết quantum (${quantum}) nên bị ngắt (preempt) và xếp lại cuối hàng đợi.`);
        lines.push('@quantum', '@requeue');
        logs.push(log.warn(`t=${s.t}: ${prev} hết quantum → preempt`));
      }
    }

    // 3. Chọn tiến trình
    if (s.running === null && s.ready.length) {
      let chosen: string;
      if (policy === 'sjf') {
        chosen = [...s.ready].sort((a, b) => s.remaining[a] - s.remaining[b] || s.ready.indexOf(a) - s.ready.indexOf(b))[0];
        events.push(
          `CPU rảnh. SJF chọn job ngắn nhất trong hàng đợi: ${chosen} (cần ${s.remaining[chosen]}), không quan tâm ai đến trước.`,
        );
      } else {
        chosen = s.ready[0];
        events.push(`CPU rảnh. ${pname} lấy tiến trình đứng đầu hàng: ${chosen}.`);
      }
      s.ready = s.ready.filter((id) => id !== chosen);
      s.running = chosen;
      s.used = 0;
      if (firstRun[chosen] === undefined) firstRun[chosen] = s.t;
      lines.push('@pick', policy === 'sjf' ? '@sjf' : '@fcfs');
      logs.push(log.os(`t=${s.t}: context switch → ${chosen}`));
    } else if (s.running && events.length === 0) {
      events.push(
        policy === 'rr'
          ? `${s.running} tiếp tục chạy (đã dùng ${s.used}/${quantum} quantum).`
          : `${s.running} tiếp tục chạy. ${pname} không ngắt tiến trình đang chạy.`,
      );
    } else if (s.running && !lines.includes('@pick')) {
      events.push(`${s.running} vẫn giữ CPU.`);
    }

    // CPU idle?
    const runningId = s.running;
    if (!runningId) events.push('Không có ai trong hàng đợi, CPU ngồi chơi (idle).');
    lines.push('@tick');

    // Gantt: thêm lát [t, t+1) đang chạy
    const last = s.gantt[s.gantt.length - 1];
    if (last && last.id === runningId && last.end === s.t) last.end = s.t + 1;
    else s.gantt.push({ id: runningId, start: s.t, end: s.t + 1 });

    const waiters = s.ready.length ? ` Đang chờ: ${s.ready.join(', ')}; mỗi tiến trình chờ thêm 1 đơn vị.` : '';
    r.step({
      title: `t = ${s.t}: ${runningId ? `${runningId} chạy` : 'CPU idle'}`,
      note: (
        <>
          {events.map((e, i) => (
            <p key={i}>{e}</p>
          ))}
          {waiters && <p className="muted">{waiters.trim()}</p>}
        </>
      ),
      code: `scheduler:${lines.join(',')}`,
      log: logs,
    });

    // 4. Thực thi 1 tick
    if (runningId) {
      s.remaining[runningId] -= 1;
      s.used += 1;
    }
    for (const id of s.ready) s.waiting[id] += 1;
    s.t += 1;

    // 5. Xong
    if (runningId && s.remaining[runningId] === 0) {
      s.finish[runningId] = s.t;
      s.running = null;
      s.used = 0;
      const p = procs.find((x) => x.id === runningId)!;
      r.step(
        {
          title: `t = ${s.t}: ${runningId} hoàn thành`,
          note: (
            <p>
              {runningId} chạy đủ {p.burst} đơn vị, xong ở t={s.t}. Tổng thời gian chờ của nó trong hàng đợi là{' '}
              <b>{s.waiting[runningId]}</b>. Turnaround = hoàn thành − đến = {s.t} − {p.arrive} = <b>{s.t - p.arrive}</b>.
            </p>
          ),
          code: 'scheduler:@done',
          log: log.ok(`t=${s.t}: ${runningId} xong (chờ ${s.waiting[runningId]})`),
        },
        () => {},
      );
    }
  }

  const avgWait = procs.reduce((a, p) => a + s.waiting[p.id], 0) / procs.length;
  const avgTat = procs.reduce((a, p) => a + (s.finish[p.id] - p.arrive), 0) / procs.length;
  const avgResp = procs.reduce((a, p) => a + ((firstRun[p.id] ?? p.arrive) - p.arrive), 0) / procs.length;
  const wl = String(inputs.workload ?? 'classic');
  r.step({
    title: `Kết thúc: thời gian chờ trung bình = ${avgWait.toFixed(2)}`,
    note: (
      <>
        <p>
          Với {pname}
          {policy === 'rr' ? ` (quantum=${quantum})` : ''}: chờ trung bình <b>{avgWait.toFixed(2)}</b>, turnaround trung bình{' '}
          <b>{avgTat.toFixed(2)}</b>, response time trung bình (đến → lần chạy đầu) <b>{avgResp.toFixed(2)}</b>.
        </p>
        {policy === 'rr' ? (
          <p className="muted">
            Hãy nhìn response time: Round Robin thường thấp nhất vì không ai phải đợi job dài chạy xong mới được chạm vào CPU. Về thời gian
            chờ trung bình thì tuỳ workload: thua SJF ở workload cơ bản, nhưng thắng đậm khi có đoàn xe. Cái giá là nhiều context switch hơn.
          </p>
        ) : policy === 'sjf' && wl === 'convoy' ? (
          <p className="muted">
            SJF ở đây <b>không ngắt</b>: P1 đã chiếm CPU trước khi các job ngắn tới, nên kết quả y hệt FCFS. Muốn cứu job ngắn phải cho phép
            ngắt: SRTF (luôn chạy job còn ít việc nhất) hoặc Round Robin.
          </p>
        ) : null}
        <p>
          Thử đổi chính sách hoặc quantum trong tab <b>Inputs</b> rồi so sánh. Thử thêm workload <i>“Đoàn xe (convoy)”</i>{' '}
          để thấy FCFS tệ thế nào khi một job dài đến trước.
        </p>
      </>
    ),
    code: 'scheduler:@loop',
    log: log.ok(`avg wait=${avgWait.toFixed(2)}, avg turnaround=${avgTat.toFixed(2)}`),
  });

  return r.frames;
}

function idleTime(procs: Proc[]) {
  // Thời gian CPU rảnh (khi chưa ai đến) — độc lập với chính sách vì mọi chính sách ở đây đều work-conserving
  const sorted = [...procs].sort((a, b) => a.arrive - b.arrive);
  let t = 0;
  let idle = 0;
  for (const p of sorted) {
    if (p.arrive > t) {
      idle += p.arrive - t;
      t = p.arrive;
    }
    t += p.burst;
  }
  return idle;
}

/* ---------------- Hiển thị ---------------- */

const TOKEN_W = 58;
const TOKEN_H = 42;

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const procs = WORKLOADS[String(inputs.workload ?? 'classic')] ?? WORKLOADS.classic;
  const policy = String(inputs.policy ?? 'fcfs');
  const quantum = Number(inputs.quantum ?? 2);
  const tone = (id: string | null) => procs.find((p) => p.id === id)?.tone ?? 'muted';

  const pos = (id: string): [number, number] => {
    if (s.running === id) return [645, 122];
    if (s.finish[id] !== undefined) {
      const i = Object.keys(s.finish).indexOf(id);
      return [818 + (i % 2) * 72, 102 + Math.floor(i / 2) * 50];
    }
    const qi = s.ready.indexOf(id);
    if (qi >= 0) return [252 + qi * 72, 130];
    const i = procs.findIndex((p) => p.id === id);
    return [68 + (i % 2) * 72, 102 + Math.floor(i / 2) * 50];
  };

  // Trục Gantt
  const gx = 60;
  const gw = 840;
  const unit = gw / s.total;
  const gy = 248;

  return (
    <Stage label="Mô phỏng lập lịch CPU">
      <Label x={20} y={30} size={18} weight={700}>
        {POLICY_NAME[policy]}
        {policy === 'rr' ? ` · quantum = ${quantum}` : ''}
      </Label>
      <Label x={940} y={30} size={18} weight={700} anchor="end" mono>
        t = {s.t}
      </Label>

      <Box x={20} y={50} w={170} h={150} title="Chưa đến" tone="muted" dashed />
      <Box x={210} y={50} w={310} h={150} title="Ready queue" sub="chờ tới lượt dùng CPU" tone="kernel" />
      <Box x={545} y={50} w={200} h={150} title="CPU" tone={s.running ? tone(s.running) : 'muted'} active={!!s.running} />
      <Box x={770} y={50} w={170} h={150} title="Hoàn thành" tone="ok" dashed />
      <Wire from={[522, 125]} to={[543, 125]} arrow="end" tone="kernel" />
      <Wire from={[747, 125]} to={[768, 125]} arrow="end" tone="ok" />

      {!s.running && (
        <Label x={645} y={128} anchor="middle" size={14} tone="muted">
          rảnh (idle)
        </Label>
      )}

      {policy === 'rr' && (
        <g transform="translate(590,168)">
          <Label x={-36} y={12} size={11} tone="muted" mono>
            quantum
          </Label>
          {Array.from({ length: quantum }).map((_, i) => (
            <rect
              key={i}
              x={20 + i * 26}
              y={2}
              width={22}
              height={12}
              rx={3}
              className={`tone-${s.running ? tone(s.running) : 'muted'}`}
              style={{
                fill: i < s.used + (s.running ? 1 : 0) ? 'var(--tone)' : 'transparent',
                stroke: 'var(--tone)',
                transition: 'fill .3s',
              }}
            />
          ))}
        </g>
      )}

      {procs.map((p) => {
        const [x, y] = pos(p.id);
        const arrived = s.arrived.includes(p.id);
        return (
          <Mover key={p.id} x={x} y={y}>
            <g className={`tone-${p.tone}`} opacity={arrived ? 1 : 0.55}>
              <rect
                x={-TOKEN_W / 2}
                y={-TOKEN_H / 2}
                width={TOKEN_W}
                height={TOKEN_H}
                rx={8}
                style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: s.running === p.id ? 3 : 1.5 }}
              />
              <text x={0} y={-1} textAnchor="middle" fontSize={13} fontWeight={700} className="mono">
                {p.id}
              </text>
              <text x={0} y={12} textAnchor="middle" fontSize={10} className="mono" style={{ fill: 'var(--muted)' }}>
                còn {s.remaining[p.id]}
              </text>
            </g>
          </Mover>
        );
      })}

      {/* Gantt */}
      <Label x={gx} y={gy - 12} size={13} weight={600}>
        Gantt chart: ai giữ CPU trong từng đơn vị thời gian
      </Label>
      <rect x={gx} y={gy} width={gw} height={40} rx={6} style={{ fill: 'none', stroke: 'var(--line-2)', strokeDasharray: '4 4' }} />
      {s.gantt.map((g, i) => {
        const isNow = i === s.gantt.length - 1 && g.end === s.t + 1;
        return (
          <g key={i} className={`tone-${g.id ? tone(g.id) : 'muted'}`}>
            <rect
              x={gx + g.start * unit}
              y={gy}
              width={(g.end - g.start) * unit}
              height={40}
              rx={4}
              style={{
                fill: g.id ? 'var(--tone-bg)' : 'transparent',
                stroke: 'var(--tone)',
                strokeWidth: isNow ? 2.5 : 1.2,
                transition: 'width var(--dur)',
              }}
            />
            <text x={gx + ((g.start + g.end) / 2) * unit} y={gy + 25} textAnchor="middle" fontSize={13} fontWeight={700} className="mono">
              {g.id ?? 'idle'}
            </text>
          </g>
        );
      })}
      {Array.from({ length: s.total + 1 }).map((_, i) => (
        <text key={i} x={gx + i * unit} y={gy + 58} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
          {i}
        </text>
      ))}
      <Mover x={gx + Math.min(s.t, s.total) * unit} y={0}>
        <line x1={0} x2={0} y1={gy - 6} y2={gy + 46} style={{ stroke: 'var(--c-danger)', strokeWidth: 2 }} />
      </Mover>

      {/* Bảng */}
      <Html x={60} y={330} w={560} h={200}>
        <MiniTable
          title="Bảng tiến trình"
          tone="muted"
          head={['Tiến trình', 'Đến', 'Burst', 'Còn lại', 'Đã chờ', 'Hoàn thành']}
          rows={procs.map((p) => [
            <b key="id" style={{ color: `var(--c-${p.tone})` }}>
              {p.id}
            </b>,
            p.arrive,
            p.burst,
            s.remaining[p.id],
            s.waiting[p.id],
            s.finish[p.id] ?? '-',
          ])}
          highlight={procs.map((p, i) => (p.id === s.running ? i : -1)).filter((i) => i >= 0)}
        />
      </Html>
      <Html x={650} y={330} w={250} h={200}>
        <Stats procs={procs} s={s} />
      </Html>
    </Stage>
  );
}

function Stats({ procs, s }: { procs: Proc[]; s: S }) {
  const done = procs.filter((p) => s.finish[p.id] !== undefined);
  const avgW = done.length ? done.reduce((a, p) => a + s.waiting[p.id], 0) / done.length : 0;
  const avgT = done.length ? done.reduce((a, p) => a + (s.finish[p.id] - p.arrive), 0) / done.length : 0;
  return (
    <div className="minitable tone-app" style={{ padding: '8px 12px', fontSize: 13 }}>
      <div style={{ fontWeight: 600, marginBottom: 6 }}>Thống kê (các job đã xong)</div>
      <div>
        Đã xong: <b>{done.length}</b>/{procs.length}
      </div>
      <div>
        Chờ TB: <b className="mono">{avgW.toFixed(2)}</b>
      </div>
      <div>
        Turnaround TB: <b className="mono">{avgT.toFixed(2)}</b>
      </div>
      <div style={{ color: 'var(--muted)', fontSize: 11.5, marginTop: 6 }}>
        chờ = thời gian đứng trong ready queue
        <br />
        turnaround = hoàn thành − đến
      </div>
    </div>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần lập lịch?</h2>
      <p>
        Máy bạn đang chạy hàng trăm tiến trình (trình duyệt, IDE, server Node…) nhưng CPU chỉ có vài lõi. Hệ điều hành tạo
        ảo giác "tất cả cùng chạy" bằng cách cho mỗi tiến trình dùng CPU một chút rồi chuyển sang tiến trình khác. Thao tác
        chuyển đó gọi là <b>context switch</b>, còn phần code quyết định "ai chạy tiếp" gọi là <b>bộ lập lịch</b> (scheduler).
      </p>

      <h2>Các thuật ngữ</h2>
      <table>
        <thead>
          <tr>
            <th>Thuật ngữ</th>
            <th>Ý nghĩa</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Arrival</td>
            <td>Thời điểm tiến trình sẵn sàng chạy và vào ready queue.</td>
          </tr>
          <tr>
            <td>Burst</td>
            <td>Số đơn vị thời gian CPU tiến trình cần (trước khi xong hoặc trước khi chờ I/O).</td>
          </tr>
          <tr>
            <td>Waiting time</td>
            <td>Tổng thời gian đứng trong ready queue: sẵn sàng chạy nhưng chưa được CPU.</td>
          </tr>
          <tr>
            <td>Turnaround</td>
            <td>Hoàn thành − đến. Người dùng cảm nhận "job của tôi mất bao lâu".</td>
          </tr>
          <tr>
            <td>Response time</td>
            <td>Từ lúc đến tới lần đầu được chạy. Quan trọng với ứng dụng tương tác.</td>
          </tr>
        </tbody>
      </table>

      <h2>Ba chính sách kinh điển</h2>
      <h3>FCFS: First Come, First Served</h3>
      <p>
        Ai đến trước chạy trước, chạy tới xong mới nhường. Đơn giản, công bằng theo thứ tự đến, nhưng bị{' '}
        <b>hiệu ứng đoàn xe</b> (convoy effect): một job dài đến trước bắt mọi job ngắn phía sau chờ. Chọn workload{' '}
        <i>Đoàn xe</i> trong Inputs để thấy thời gian chờ trung bình tăng vọt.
      </p>
      <h3>SJF: Shortest Job First</h3>
      <p>
        Khi CPU rảnh, chọn job cần ít thời gian nhất. Khi mọi job có mặt cùng lúc, SJF cho <b>thời gian chờ trung bình nhỏ nhất</b>.
        Nếu job đến rải rác thì bản không ngắt (như trong mô phỏng) có thể bị kẹt sau một job dài đã chạy trước, xem workload{' '}
        <i>Đoàn xe</i>: SJF ra đúng bằng FCFS. Bản có ngắt, <b>SRTF</b> (Shortest Remaining Time First), mới là tối ưu tổng quát. Hai vấn
        đề còn lại: (1) hệ điều hành thật <i>không biết trước</i> burst, chỉ ước lượng được từ quá khứ; (2) job dài có thể bị{' '}
        <b>đói</b> (starvation) nếu job ngắn liên tục đến.
      </p>
      <h3>Round Robin</h3>
      <p>
        Mỗi tiến trình được chạy tối đa <b>quantum</b> đơn vị, hết lượt thì bị ngắt (preempt) và xếp lại cuối hàng. Không ai phải
        chờ quá lâu để được chạy lần đầu, nên response time tốt. Ý tưởng "time slice + ngắt bằng timer" có trong mọi OS hiện đại,
        dù không OS lớn nào dùng Round Robin thuần.
      </p>
      <ul>
        <li>
          Quantum <b>quá nhỏ</b>: context switch liên tục. Mỗi lần switch tốn chi phí lưu/khôi phục thanh ghi và làm nguội cache.
        </li>
        <li>
          Quantum <b>quá lớn</b>: Round Robin thoái hoá thành FCFS.
        </li>
      </ul>

      <h2>So sánh trên hai workload của bài</h2>
      <table>
        <thead>
          <tr>
            <th>Chính sách</th>
            <th>Cơ bản: chờ TB / phản hồi TB</th>
            <th>Đoàn xe: chờ TB / phản hồi TB</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>FCFS</td>
            <td>4.00 / 4.00</td>
            <td>5.75 / 5.75</td>
          </tr>
          <tr>
            <td>SJF (không ngắt)</td>
            <td>3.25 / 3.25</td>
            <td>5.75 / 5.75</td>
          </tr>
          <tr>
            <td>RR quantum 1</td>
            <td>3.75 / 0.75</td>
            <td>2.00 / 0.75</td>
          </tr>
          <tr>
            <td>RR quantum 2</td>
            <td>4.50 / 1.75</td>
            <td>2.25 / 1.25</td>
          </tr>
          <tr>
            <td>RR quantum 4</td>
            <td>4.75 / 3.25</td>
            <td>3.75 / 2.75</td>
          </tr>
        </tbody>
      </table>
      <p>
        Không có chính sách nào thắng mọi chỉ số. Quantum càng nhỏ, phản hồi càng nhanh nhưng số context switch càng nhiều (mô phỏng coi
        context switch miễn phí, máy thật thì không).
      </p>

      <h2>Linux thực tế làm gì?</h2>
      <ul>
        <li>
          Linux không dùng FCFS/SJF/RR thuần. Từ 2.6.23 là <b>CFS</b>: mỗi task có <code>vruntime</code> (thời gian CPU đã dùng, chia theo
          trọng số), task có vruntime nhỏ nhất được chạy tiếp. Từ 6.6 là <b>EEVDF</b>, cùng ý tưởng chia công bằng nhưng tính thêm "hạn chót"
          ảo để task cần độ trễ thấp được chạy sớm hơn.
        </li>
        <li>
          Đơn vị được lập lịch là <b>thread</b> (kernel gọi là task), không phải tiến trình. Một tiến trình 8 thread bận có thể chiếm 8 lõi.
        </li>
        <li>
          <code>nice</code> (−20…19) đổi trọng số: trọng số hai mức kề nhau chênh khoảng 1,25 lần; phần CPU còn phụ thuộc các task và cgroup đang tranh nhau. Ngoài ra có lớp real-time (
          <code>SCHED_FIFO</code>, <code>SCHED_RR</code>) luôn chạy trước mọi task thường.
        </li>
        <li>
          Mỗi lõi có run queue riêng, kernel định kỳ cân bằng tải giữa các lõi. "Ready queue" trong bài là run queue của một lõi.
        </li>
      </ul>

      <h2>Liên hệ với server backend</h2>
      <p>
        Mô phỏng này giả định mọi tiến trình chỉ dùng CPU. Thực tế, khi code gọi <code>recv()</code> blocking mà dữ liệu chưa tới, thread
        chuyển sang <b>Blocked</b> và <i>rời khỏi</i> run queue, không tốn CPU khi chờ mạng. Với Node.js, <code>await fetch()</code> không
        chặn thread nào: event loop làm việc khác, chỉ khi hết việc mới ngủ trong <code>epoll_wait</code>. Chờ I/O không chiếm CPU, nhưng parse, TLS, callback và xử lý kết quả vẫn cạnh tranh CPU khi tải tăng. Xem <a href="#/lesson/syscall">System call & Blocking I/O</a> và <a href="#/lesson/mlfq">MLFQ</a>.
      </p>
      <ul>
        <li>
          <b>Kích thước thread pool.</b> Việc thuần CPU: số thread ≈ số lõi, thêm nữa chỉ tăng context switch. Việc chờ I/O nhiều: có thể
          nhiều hơn, ước lượng số lõi × (1 + thời gian chờ / thời gian tính). Hàng nghìn thread bận cùng lúc làm run queue dài, cache nguội,
          p99 tăng vọt dù CPU "chưa tới 100%".
        </li>
        <li>
          <b>Context switch có giá.</b> Mỗi lần cỡ 1–5 µs trực tiếp, cộng chi phí cache/TLB nguội. Ở 100k switch/giây trên một lõi, riêng
          việc chuyển đã ăn 10–50% lõi đó.
        </li>
        <li>
          <b>CPU limit trong container.</b> Kubernetes <code>limits.cpu: 1</code> thành quota 100 ms CPU mỗi chu kỳ 100 ms. App có 4 thread
          bận sẽ tiêu hết quota trong 25 ms rồi bị <b>throttle</b> 75 ms còn lại: request đang chạy dở bị treo, p99 xấu dù CPU trung bình
          thấp. Xem <code>nr_throttled</code> trong <code>cpu.stat</code>.
        </li>
        <li>
          <b>Run queue dài = thiếu CPU.</b> Cột <code>r</code> của <code>vmstat</code> lớn hơn số lõi kéo dài nghĩa là thread phải xếp hàng
          chờ CPU: chính là "waiting time" trong bài, cộng thẳng vào độ trễ request.
        </li>
      </ul>

      <h2>Tự quan sát trên Linux</h2>
      <pre>
        <code>{`nproc                          # số lõi
vmstat 1                       # r: run queue, cs: context switch/giây
uptime                         # load average 1/5/15 phút (Linux tính cả task chờ đĩa D)
top -H -p <pid>                # từng thread của tiến trình (htop: phím H)
pidstat -w 1                   # cswch/s (tự nhả) và nvcswch/s (bị ngắt) theo tiến trình
grep ctxt /proc/<pid>/status
sudo perf sched record -- sleep 5 && sudo perf sched latency   # độ trễ chờ CPU từng task
cat /sys/fs/cgroup/cpu.stat    # trong container (cgroup v2): nr_throttled, throttled_usec
nice -n 10 ./batch-job.sh ; chrt -p <pid>   # trọng số và lớp lập lịch`}</code>
      </pre>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Nhầm waiting time với turnaround. Turnaround = waiting + burst (khi không có I/O).</li>
        <li>Nhầm waiting time với response time. RR có thể có chờ trung bình cao hơn FCFS nhưng response time thấp hơn nhiều.</li>
        <li>Quên rằng ở RR, tiến trình mới đến và tiến trình vừa bị ngắt cùng lúc thì quy ước phổ biến là tiến trình mới vào hàng trước.</li>
        <li>Nghĩ SJF dùng được trực tiếp. OS thật chỉ xấp xỉ SJF, ví dụ MLFQ, hoặc chọn hướng chia công bằng như CFS/EEVDF của Linux.</li>
        <li>Nghĩ "CPU 60% là còn dư". Trung bình theo phút che mất các đợt run queue dài và throttle ngắn làm p99 xấu.</li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'process-scheduling',
  section: 'os',
  order: 202,
  level: 'Fresher',
  title: 'Lập lịch CPU: FCFS, SJF, Round Robin',
  short: 'Lập lịch CPU',
  summary:
    'Nhiều tiến trình, một CPU. Xem bộ lập lịch chọn ai chạy tiếp và vì sao thời gian chờ thay đổi theo từng chính sách.',
  code: [{ name: 'scheduler', lang: 'go', source: '', variants: SCHED, caption: 'Vòng lặp lập lịch đơn giản hoá, mỗi vòng là 1 đơn vị thời gian' }],
  inputs: [
    {
      key: 'policy',
      label: 'Chính sách',
      type: 'select',
      options: [
        { value: 'fcfs', label: 'FCFS: đến trước chạy trước' },
        { value: 'sjf', label: 'SJF: job ngắn nhất trước' },
        { value: 'rr', label: 'Round Robin: chia lượt' },
      ],
    },
    { key: 'quantum', label: 'Quantum (chỉ Round Robin)', type: 'range', min: 1, max: 4 },
    {
      key: 'workload',
      label: 'Workload',
      type: 'select',
      options: [
        { value: 'classic', label: 'Cơ bản (5,3,1,2)' },
        { value: 'convoy', label: 'Đoàn xe: 1 job dài đến trước' },
        { value: 'gap', label: 'Có khoảng CPU rảnh' },
      ],
    },
  ],
  defaults: { policy: 'fcfs', quantum: 2, workload: 'classic' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'kernel', label: 'Hàng đợi do kernel quản lý' },
    { tone: 'ok', label: 'Đã hoàn thành' },
  ],
};

export default lesson;
