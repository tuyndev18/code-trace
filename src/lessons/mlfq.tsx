import type { ReactNode } from 'react';
import type { CodeFile, Lesson, LogEntry, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Mover, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

interface JobDef {
  id: string;
  arrive: number;
  kind: 'interactive' | 'batch';
  /** Xen kẽ: CPU, I/O, CPU, I/O, …, CPU. */
  pattern: number[];
  tone: Tone;
}

type Status = 'new' | 'ready' | 'run' | 'io' | 'done';

interface JobState {
  level: number;
  used: number;
  phase: number;
  left: number;
  status: Status;
  firstRun: number | null;
  finish: number | null;
  cpuLeft: number;
  waitStreak: number;
}

interface S {
  t: number;
  total: number;
  queues: string[][];
  running: string | null;
  jobs: Record<string, JobState>;
  gantt: { id: string | null; level: number; start: number; end: number }[];
  boosts: number[];
  rules: string[];
}

const QUANTUM = [2, 4, 8];

const WORKLOADS: Record<string, JobDef[]> = {
  mix: [
    { id: 'A', arrive: 0, kind: 'batch', pattern: [9], tone: 'app' },
    { id: 'B', arrive: 1, kind: 'batch', pattern: [7], tone: 'kernel' },
    { id: 'I', arrive: 3, kind: 'interactive', pattern: [1, 2, 1, 2, 1, 2, 1], tone: 'net' },
  ],
  starve: [
    { id: 'C', arrive: 0, kind: 'batch', pattern: [10], tone: 'app' },
    { id: 'I1', arrive: 2, kind: 'interactive', pattern: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], tone: 'net' },
    { id: 'I2', arrive: 3, kind: 'interactive', pattern: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], tone: 'hw' },
  ],
  sjf: [
    { id: 'A', arrive: 0, kind: 'batch', pattern: [14], tone: 'app' },
    { id: 'B', arrive: 3, kind: 'batch', pattern: [3], tone: 'kernel' },
    { id: 'C', arrive: 7, kind: 'batch', pattern: [2], tone: 'net' },
  ],
};

const WORKLOAD_NAME: Record<string, string> = {
  mix: '2 job batch + 1 job tương tác',
  starve: '1 job batch + 2 job tương tác bận rộn',
  sjf: '1 job dài + 2 job ngắn đến sau',
};

const MLFQ: CodeFile['variants'] = {
  go: {
    file: 'mlfq.go',
    source: `// mlfq.go: MLFQ đơn giản hoá, mỗi lần gọi Tick() là 1 đơn vị thời gian
var quantum = [3]int{2, 4, 8} // quantum của Q0, Q1, Q2 «init»
var queues [3][]*Job          // Q0 có ưu tiên cao nhất «init»
var running *Job

func OnArrive(j *Job) { «arrive»
	j.Level, j.Used = 0, 0 // luật 3: job mới vào Q0 «arrive»
	queues[0] = append(queues[0], j) «arrive»
}

func OnIODone(j *Job) { «ioback»
	queues[j.Level] = append(queues[j.Level], j) // quay về đúng mức cũ «ioback»
}

func Tick(t int) { «tick»
	if boost && t > 0 && t%S == 0 { // luật 5: priority boost «boost»
		boostAllToQ0() «boost»
	}
	top := highestNonEmpty() // -1 nếu mọi hàng đợi rỗng
	if running != nil && top >= 0 && top < running.Level { // luật 1 «preempt»
		queues[running.Level] = append(queues[running.Level], running) «preempt»
		running = nil «preempt»
	}
	if running == nil && top >= 0 { // luật 2: cùng mức thì lần lượt «dispatch»
		running, queues[top] = queues[top][0], queues[top][1:] «dispatch»
	}
	if running == nil { «idle»
		return // CPU idle «idle»
	}
	running.BurstLeft-- // burst CPU hiện tại
	running.Used++
	switch {
	case running.BurstLeft == 0 && running.NoMoreWork(): «finish»
		finish(running) «finish»
		running = nil «finish»
	case running.BurstLeft == 0: // luật 4b: tự nhả CPU để chờ I/O «yield»
		running.Used = 0 // giữ nguyên mức «yield»
		startIO(running) «yield»
		running = nil «yield»
	case running.Used == quantum[running.Level]: // luật 4a «demote»
		running.Level = min(running.Level+1, 2) // hạ một mức «demote»
		running.Used = 0 «demote»
		queues[running.Level] = append(queues[running.Level], running) «demote»
		running = nil «demote»
	}
}
`,
  },
  node: {
    file: 'mlfq.ts',
    source: `// mlfq.ts: MLFQ đơn giản hoá, mỗi lần gọi tick() là 1 đơn vị thời gian
const QUANTUM = [2, 4, 8]; // quantum của Q0, Q1, Q2 «init»
const queues: Job[][] = [[], [], []]; // Q0 có ưu tiên cao nhất «init»
let running: Job | null = null;

function onArrive(job: Job) { «arrive»
  job.level = 0; job.used = 0; // luật 3: job mới vào Q0 «arrive»
  queues[0].push(job); «arrive»
}

function onIoDone(job: Job) { «ioback»
  queues[job.level].push(job); // quay về đúng mức cũ «ioback»
}

function tick(t: number) { «tick»
  if (BOOST && t > 0 && t % S === 0) boostAllToQ0(); // luật 5: priority boost «boost»
  const top = queues.findIndex((q) => q.length > 0); // -1 nếu mọi hàng đợi rỗng
  if (running && top >= 0 && top < running.level) { // luật 1 «preempt»
    queues[running.level].push(running); «preempt»
    running = null; «preempt»
  }
  if (!running && top >= 0) running = queues[top].shift()!; // luật 2: cùng mức thì lần lượt «dispatch»
  if (!running) return; // CPU idle «idle»
  running.burstLeft--; // burst CPU hiện tại
  running.used++;
  if (running.burstLeft === 0 && running.noMoreWork()) { «finish»
    finish(running); «finish»
    running = null; «finish»
  } else if (running.burstLeft === 0) { // luật 4b: tự nhả CPU để chờ I/O «yield»
    running.used = 0; // giữ nguyên mức «yield»
    startIo(running); «yield»
    running = null; «yield»
  } else if (running.used === QUANTUM[running.level]) { // luật 4a «demote»
    running.level = Math.min(running.level + 1, 2); // hạ một mức «demote»
    running.used = 0; «demote»
    queues[running.level].push(running); «demote»
    running = null; «demote»
  }
}
`,
  },
  java: {
    file: 'Mlfq.java',
    source: `// Mlfq.java (Java 21): MLFQ đơn giản hoá, mỗi lần gọi tick() là 1 đơn vị thời gian
static final int[] QUANTUM = {2, 4, 8}; // quantum của Q0, Q1, Q2 «init»
static final List<Deque<Job>> queues = // Q0 có ưu tiên cao nhất «init»
    List.of(new ArrayDeque<>(), new ArrayDeque<>(), new ArrayDeque<>()); «init»
static Job running = null;

static void onArrive(Job job) { «arrive»
    job.level = 0; job.used = 0; // luật 3: job mới vào Q0 «arrive»
    queues.get(0).addLast(job); «arrive»
}

static void onIoDone(Job job) { «ioback»
    queues.get(job.level).addLast(job); // quay về đúng mức cũ «ioback»
}

static void tick(int t) { «tick»
    if (BOOST && t > 0 && t % S == 0) boostAllToQ0(); // luật 5: priority boost «boost»
    int top = highestNonEmpty(); // -1 nếu mọi hàng đợi rỗng
    if (running != null && top >= 0 && top < running.level) { // luật 1 «preempt»
        queues.get(running.level).addLast(running); «preempt»
        running = null; «preempt»
    }
    if (running == null && top >= 0) «dispatch»
        running = queues.get(top).pollFirst(); // luật 2: cùng mức thì lần lượt «dispatch»
    if (running == null) return; // CPU idle «idle»
    running.burstLeft--; // burst CPU hiện tại
    running.used++;
    if (running.burstLeft == 0 && running.noMoreWork()) { «finish»
        finish(running); «finish»
        running = null; «finish»
    } else if (running.burstLeft == 0) { // luật 4b: tự nhả CPU để chờ I/O «yield»
        running.used = 0; // giữ nguyên mức «yield»
        startIo(running); «yield»
        running = null; «yield»
    } else if (running.used == QUANTUM[running.level]) { // luật 4a «demote»
        running.level = Math.min(running.level + 1, 2); // hạ một mức «demote»
        running.used = 0; «demote»
        queues.get(running.level).addLast(running); «demote»
        running = null; «demote»
    }
}
`,
  },
  csharp: {
    file: 'Mlfq.cs',
    source: `// Mlfq.cs: MLFQ đơn giản hoá, mỗi lần gọi Tick() là 1 đơn vị thời gian
int[] Quantum = [2, 4, 8]; // quantum của Q0, Q1, Q2 «init»
Queue<Job>[] queues = [new(), new(), new()]; // Q0 có ưu tiên cao nhất «init»
Job? running = null;

void OnArrive(Job job) «arrive»
{
    (job.Level, job.Used) = (0, 0); // luật 3: job mới vào Q0 «arrive»
    queues[0].Enqueue(job); «arrive»
}

void OnIoDone(Job job) => queues[job.Level].Enqueue(job); // quay về đúng mức cũ «ioback»

void Tick(int t) «tick»
{
    if (Boost && t > 0 && t % S == 0) BoostAllToQ0(); // luật 5: priority boost «boost»
    int top = Array.FindIndex(queues, q => q.Count > 0); // -1 nếu mọi hàng đợi rỗng
    if (running != null && top >= 0 && top < running.Level) // luật 1 «preempt»
    {
        queues[running.Level].Enqueue(running); «preempt»
        running = null; «preempt»
    }
    if (running == null && top >= 0) «dispatch»
        running = queues[top].Dequeue(); // luật 2: cùng mức thì lần lượt «dispatch»
    if (running == null) return; // CPU idle «idle»
    running.BurstLeft--; // burst CPU hiện tại
    running.Used++;
    if (running.BurstLeft == 0 && running.NoMoreWork()) «finish»
    {
        Finish(running); «finish»
        running = null; «finish»
    }
    else if (running.BurstLeft == 0) // luật 4b: tự nhả CPU để chờ I/O «yield»
    {
        running.Used = 0; // giữ nguyên mức «yield»
        StartIo(running); «yield»
        running = null; «yield»
    }
    else if (running.Used == Quantum[running.Level]) // luật 4a «demote»
    {
        running.Level = Math.Min(running.Level + 1, 2); // hạ một mức «demote»
        running.Used = 0; «demote»
        queues[running.Level].Enqueue(running); «demote»
        running = null; «demote»
    }
}
`,
  },
  rust: {
    file: 'mlfq.rs',
    source: `// mlfq.rs: MLFQ đơn giản hoá, mỗi lần gọi tick() là 1 đơn vị thời gian
const QUANTUM: [u32; 3] = [2, 4, 8]; // quantum của Q0, Q1, Q2 «init»
struct Mlfq { queues: [VecDeque<Job>; 3], running: Option<Job> } // queues[0] ưu tiên cao nhất «init»

impl Mlfq {
    fn on_arrive(&mut self, mut job: Job) { «arrive»
        (job.level, job.used) = (0, 0); // luật 3: job mới vào Q0 «arrive»
        self.queues[0].push_back(job); «arrive»
    }
    fn on_io_done(&mut self, job: Job) { «ioback»
        self.queues[job.level].push_back(job); // quay về đúng mức cũ «ioback»
    }
    fn tick(&mut self, t: u32) { «tick»
        if BOOST && t > 0 && t % S == 0 { self.boost_all_to_q0(); } // luật 5: priority boost «boost»
        let top = self.queues.iter().position(|q| !q.is_empty()); // None nếu mọi hàng rỗng
        if let (Some(r), Some(lv)) = (&self.running, top) { «preempt»
            if lv < r.level { // luật 1 «preempt»
                let r = self.running.take().unwrap(); «preempt»
                self.queues[r.level].push_back(r); «preempt»
            } «preempt»
        }
        if self.running.is_none() { // luật 2: cùng mức thì lần lượt «dispatch»
            self.running = top.and_then(|i| self.queues[i].pop_front()); «dispatch»
        }
        let Some(mut job) = self.running.take() else { return }; // CPU idle «idle»
        job.burst_left -= 1; // burst CPU hiện tại
        job.used += 1;
        if job.burst_left == 0 && job.no_more_work() { «finish»
            self.finish(job); «finish»
        } else if job.burst_left == 0 { // luật 4b: tự nhả CPU để chờ I/O «yield»
            job.used = 0; // giữ nguyên mức «yield»
            self.start_io(job); «yield»
        } else if job.used == QUANTUM[job.level] { // luật 4a «demote»
            job.level = (job.level + 1).min(2); // hạ một mức «demote»
            job.used = 0; «demote»
            self.queues[job.level].push_back(job); «demote»
        } else {
            self.running = Some(job); // chưa hết quantum: chạy tiếp
        }
    }
}
`,
  },
};

type EvKind = 'arrive' | 'ioback' | 'boost' | 'preempt' | 'dispatch' | 'idle' | 'finish' | 'yield' | 'demote' | 'rotate';

interface Ev {
  k: EvKind;
  t: number;
  id?: string;
  by?: string;
  lv?: number;
  from?: number;
  n?: number;
  major: boolean;
}

const EV_RANK: EvKind[] = ['boost', 'preempt', 'demote', 'finish', 'arrive', 'yield', 'rotate', 'ioback', 'dispatch', 'idle'];
const EV_RULES: Record<EvKind, string[]> = {
  arrive: ['3'],
  ioback: ['4b'],
  boost: ['5'],
  preempt: ['1'],
  dispatch: ['1', '2'],
  idle: [],
  finish: [],
  yield: ['4b'],
  demote: ['4a'],
  rotate: ['2', '4a'],
};
const EV_LINES: Record<EvKind, string> = {
  arrive: '@arrive',
  ioback: '@ioback',
  boost: '@boost',
  preempt: '@preempt',
  dispatch: '@dispatch',
  idle: '@idle',
  finish: '@finish',
  yield: '@yield',
  demote: '@demote',
  rotate: '@demote',
};

function simulate(procs: JobDef[], boost: boolean, period: number, rec: ReturnType<typeof recorder<S>>, total: number) {
  const s = rec.state;
  s.total = total;
  const def = (id: string) => procs.find((p) => p.id === id)!;
  const seenYield = new Set<string>();
  const seenBack = new Set<string>();
  const warned = new Set<string>();
  let pending: Ev[] = [];
  let lastFrameT = 0;
  let prevLevel = -1;
  let wasIdle = false;
  const firstArrival = { done: false };

  const highest = () => s.queues.findIndex((q) => q.length > 0);
  const allDone = () => procs.every((p) => s.jobs[p.id].status === 'done');

  let guard = 0;
  for (s.t = 0; !allDone() && guard++ < 200; s.t++) {
    const t = s.t;
    const evs: Ev[] = [];

    // I/O xong → quay lại hàng đợi của mức cũ
    for (const p of procs) {
      const j = s.jobs[p.id];
      if (j.status === 'io' && j.left === 0) {
        j.phase += 1;
        j.left = p.pattern[j.phase];
        j.status = 'ready';
        s.queues[j.level].push(p.id);
        evs.push({ k: 'ioback', t, id: p.id, lv: j.level, major: !seenBack.has(p.id) });
        seenBack.add(p.id);
      }
    }
    // Job mới đến
    for (const p of procs) {
      if (p.arrive === t) {
        const j = s.jobs[p.id];
        j.status = 'ready';
        j.level = 0;
        j.used = 0;
        s.queues[0].push(p.id);
        evs.push({ k: 'arrive', t, id: p.id, major: true });
      }
    }
    // Boost
    if (boost && t > 0 && t % period === 0) {
      const merged = [...s.queues[0], ...s.queues[1], ...s.queues[2]];
      s.queues = [merged, [], []];
      for (const p of procs) {
        const j = s.jobs[p.id];
        if (j.status !== 'done' && j.status !== 'new') {
          j.level = 0;
          j.used = 0;
        }
      }
      s.boosts.push(t);
      evs.push({ k: 'boost', t, n: period, major: true });
    }
    // Preempt
    const top = highest();
    if (s.running && top >= 0 && top < s.jobs[s.running].level) {
      const id = s.running;
      const j = s.jobs[id];
      s.queues[j.level].push(id);
      j.status = 'ready';
      s.running = null;
      evs.push({ k: 'preempt', t, id, by: s.queues[top][0], lv: j.level, from: top, major: true });
    }
    // Dispatch
    if (!s.running) {
      const lv = highest();
      if (lv >= 0) {
        const id = s.queues[lv].shift()!;
        const j = s.jobs[id];
        s.running = id;
        j.status = 'run';
        const first = j.firstRun === null;
        if (first) j.firstRun = t;
        evs.push({ k: 'dispatch', t, id, lv, major: first || lv !== prevLevel || wasIdle });
        prevLevel = lv;
        wasIdle = false;
      } else {
        evs.push({ k: 'idle', t, major: !wasIdle });
        wasIdle = true;
      }
    }

    pending.push(...evs);

    // Starvation: job chờ quá lâu
    const starving = procs.filter((p) => s.jobs[p.id].status === 'ready' && s.jobs[p.id].waitStreak >= 8 && !warned.has(p.id));
    for (const p of starving) warned.add(p.id);

    const major = pending.some((e) => e.major) || starving.length > 0;
    if (major || (t - lastFrameT >= 6 && pending.length > 0)) {
      emitFrame(rec, procs, pending, starving.map((p) => p.id), boost, period, firstArrival);
      pending = [];
      lastFrameT = t;
    }

    // ---- Chạy 1 đơn vị thời gian ----
    for (const p of procs) {
      const j = s.jobs[p.id];
      if (j.status === 'io') j.left -= 1;
      if (j.status === 'ready') j.waitStreak += 1;
    }
    const runId = s.running;
    const last = s.gantt[s.gantt.length - 1];
    const runLevel = runId ? s.jobs[runId].level : -1;
    if (last && last.id === runId && last.level === runLevel && last.end === t) last.end = t + 1;
    else s.gantt.push({ id: runId, level: runLevel, start: t, end: t + 1 });

    if (runId) {
      const p = def(runId);
      const j = s.jobs[runId];
      j.left -= 1;
      j.cpuLeft -= 1;
      j.used += 1;
      j.waitStreak = 0;
      if (j.left === 0 && j.phase === p.pattern.length - 1) {
        j.status = 'done';
        j.finish = t + 1;
        s.running = null;
        pending.push({ k: 'finish', t: t + 1, id: runId, major: true });
      } else if (j.left === 0) {
        const n = j.used;
        j.used = 0;
        j.phase += 1;
        j.left = p.pattern[j.phase];
        j.status = 'io';
        s.running = null;
        pending.push({ k: 'yield', t: t + 1, id: runId, lv: j.level, n, major: !seenYield.has(runId) });
        seenYield.add(runId);
      } else if (j.used === QUANTUM[j.level]) {
        const from = j.level;
        j.level = Math.min(from + 1, 2);
        j.used = 0;
        j.status = 'ready';
        s.queues[j.level].push(runId);
        s.running = null;
        pending.push({ k: from === 2 ? 'rotate' : 'demote', t: t + 1, id: runId, from, lv: j.level, major: from !== 2 });
      }
    }
  }
  // Frame kết thúc (sự kiện cuối cùng: job xong)
  s.running = null;
  if (pending.length) emitFrame(rec, procs, pending, [], boost, period, firstArrival);
}

function sentence(e: Ev, procs: JobDef[], firstArrival: { done: boolean }): ReactNode {
  const kind = (id?: string) => (procs.find((p) => p.id === id)?.kind === 'interactive' ? 'tương tác' : 'batch');
  switch (e.k) {
    case 'arrive':
      if (!firstArrival.done) {
        firstArrival.done = true;
        return (
          <>
            <b>{e.id}</b> ({kind(e.id)}) đến và vào <b>Q0</b> (luật 3). Scheduler chưa biết job dài hay ngắn, nên cứ cho mọi job mới ưu tiên cao
            nhất rồi quan sát.
          </>
        );
      }
      return (
        <>
          <b>{e.id}</b> ({kind(e.id)}) đến, vào <b>Q0</b> như mọi job mới.
        </>
      );
    case 'ioback':
      return (
        <>
          <b>{e.id}</b> xong I/O, quay lại <b>Q{e.lv}</b>: đúng mức cũ, vì lần trước nó tự nhả CPU chứ không bị phạt.
        </>
      );
    case 'boost':
      return (
        <>
          Mốc <b>priority boost</b> (mỗi {e.n} đơn vị): mọi job chưa xong được kéo về <b>Q0</b> và reset quantum (luật 5). Job nằm dưới đáy
          lâu nay giờ lại có cơ hội chạy.
        </>
      );
    case 'preempt':
      return (
        <>
          <b>{e.by}</b> đang chờ ở Q{e.from}, cao hơn mức Q{e.lv} của <b>{e.id}</b>. Luật 1: mức cao hơn luôn thắng, nên {e.id} bị ngắt
          (preempt) và về cuối Q{e.lv}, giữ phần quantum đã dùng.
        </>
      );
    case 'dispatch':
      return (
        <>
          CPU rảnh. Scheduler lấy job đầu tiên của hàng cao nhất đang có job: <b>{e.id}</b> ở <b>Q{e.lv}</b> (quantum {QUANTUM[e.lv!]}).
        </>
      );
    case 'idle':
      return <>Không còn job nào sẵn sàng (đều đang chờ I/O), CPU idle.</>;
    case 'finish':
      return (
        <>
          <b>{e.id}</b> chạy xong ở t={e.t}.
        </>
      );
    case 'yield':
      return (
        <>
          <b>{e.id}</b> chạy {e.n} đơn vị rồi gọi I/O (chờ phím, chờ mạng…). Nó nhả CPU <i>trước</i> khi hết quantum nên{' '}
          <b>giữ nguyên Q{e.lv}</b> (luật 4b). Đây đúng là dáng vẻ của job tương tác.
        </>
      );
    case 'demote':
      return (
        <>
          <b>{e.id}</b> dùng hết quantum {QUANTUM[e.from!]} ở Q{e.from} mà vẫn chưa xong: có vẻ là job ngốn CPU, bị{' '}
          <b>hạ xuống Q{e.lv}</b> (luật 4a). Mức dưới có quantum dài hơn ({QUANTUM[e.lv!]}) để bớt context switch.
        </>
      );
    case 'rotate':
      return (
        <>
          <b>{e.id}</b> hết quantum 8 ở Q2, đã ở đáy nên không hạ được nữa: xếp lại cuối Q2 (chia lượt).
        </>
      );
  }
}

function shortText(e: Ev): string {
  switch (e.k) {
    case 'arrive':
      return `${e.id} đến`;
    case 'ioback':
      return `${e.id} về Q${e.lv}`;
    case 'boost':
      return 'boost';
    case 'preempt':
      return `${e.by} ngắt ${e.id}`;
    case 'dispatch':
      return `${e.id} chạy`;
    case 'idle':
      return 'idle';
    case 'finish':
      return `${e.id} xong`;
    case 'yield':
      return `${e.id} → I/O`;
    case 'demote':
      return `${e.id} xuống Q${e.lv}`;
    case 'rotate':
      return `${e.id} xoay vòng Q2`;
  }
}

/** Tóm tắt các sự kiện lặp lại (đã gộp, không tạo frame riêng). */
function minorSummary(minors: Ev[]): string {
  const t0 = Math.min(...minors.map((e) => e.t));
  const t1 = Math.max(...minors.map((e) => e.t));
  const ids = [...new Set(minors.map((e) => e.id).filter(Boolean))];
  const yields = minors.filter((e) => e.k === 'yield').length;
  const rot = minors.filter((e) => e.k === 'rotate').length;
  const parts: string[] = [];
  if (yields) parts.push(`${yields} lượt chạy → I/O → về lại mức cũ`);
  if (rot) parts.push(`${rot} lượt xoay vòng ở Q2`);
  const range = t0 === t1 ? `Ở t=${t0}` : `Từ t=${t0} tới t=${t1}`;
  return `${range}, ${ids.join(', ')} lặp lại đúng nhịp cũ${parts.length ? ` (${parts.join(', ')})` : ''}. Các bước này được gộp lại, xem chi tiết trong tab Log.`;
}

function emitFrame(
  rec: ReturnType<typeof recorder<S>>,
  procs: JobDef[],
  evs: Ev[],
  starving: string[],
  boost: boolean,
  period: number,
  firstArrival: { done: boolean },
) {
  const s = rec.state;
  const majors = evs.filter((e) => e.major);
  const minors = evs.filter((e) => !e.major);
  const head = [...(majors.length ? majors : evs)].sort((a, b) => EV_RANK.indexOf(a.k) - EV_RANK.indexOf(b.k))[0];
  const run = s.running;
  const runLv = run ? s.jobs[run].level : -1;

  let title: string;
  switch (head.k) {
    case 'boost':
      title = 'Priority boost: tất cả về Q0';
      break;
    case 'preempt':
      title = `${head.by} giành CPU từ ${head.id}`;
      break;
    case 'demote':
      title = `${head.id} hết quantum, xuống Q${head.lv}`;
      break;
    case 'finish':
      title = `${head.id} xong`;
      break;
    case 'arrive':
      title = `${head.id} đến, vào Q0`;
      break;
    case 'yield':
      title = `${head.id} nhả CPU để chờ I/O, giữ Q${head.lv}`;
      break;
    case 'rotate':
      title = `${head.id} xoay vòng ở Q2`;
      break;
    case 'ioback':
      title = `${head.id} xong I/O, về Q${head.lv}`;
      break;
    case 'dispatch':
      title = `${head.id} chạy ở Q${head.lv}`;
      break;
    default:
      title = 'CPU idle';
  }
  if (majors.length === 0) title = 'các job lặp lại nhịp cũ';
  if (starving.length) title = head.k === 'boost' ? `Priority boost cứu ${starving.join(', ')} đang đói CPU` : `${starving.join(', ')} đang đói CPU`;
  const tail = run && (head.k !== 'dispatch' || majors.length === 0) ? ` · ${run} chạy (Q${runLv})` : '';

  const rules = new Set<string>();
  const lines = new Set<string>();
  for (const e of majors.length ? majors : evs) {
    EV_RULES[e.k].forEach((r) => rules.add(r));
    lines.add(EV_LINES[e.k]);
  }

  const logs: LogEntry[] = [];
  for (const e of evs) {
    const txt = `t=${e.t}: ${shortText(e)}`;
    if (e.k === 'boost' || e.k === 'demote') logs.push(log.warn(txt));
    else if (e.k === 'finish') logs.push(log.ok(txt));
    else logs.push(log.os(txt));
  }
  for (const id of starving) logs.push(log.warn(`t=${s.t}: ${id} chờ ${s.jobs[id].waitStreak} đơn vị liền`));

  const note = (
    <>
      {majors.map((e, i) => (
        <p key={i}>{sentence(e, procs, firstArrival)}</p>
      ))}
      {majors.length === 0 && (
        <p>
          Không có gì mới về luật: các job tiếp tục theo đúng nhịp cũ.
          {run ? (
            <>
              {' '}
              Hiện <b>{run}</b> đang chạy ở Q{runLv}.
            </>
          ) : null}
        </p>
      )}
      {minors.length > 0 && (
        <p className="muted">{minorSummary(minors)}</p>
      )}
      {starving.map((id) => (
        <p key={id}>
          ⚠ <b>{id}</b> đã đứng chờ {s.jobs[id].waitStreak} đơn vị liền mà không được chạy: các job tương tác ở mức cao cứ thay nhau
          chiếm CPU. Đó là <b>starvation</b> (đói CPU).{' '}
          {boost ? `Boost mỗi ${period} đơn vị sẽ cứu nó.` : 'Không có boost thì nó phải chờ tới khi các job kia xong hết.'}
        </p>
      ))}
    </>
  );

  rec.step(
    {
      title: `t = ${s.t}: ${title}${tail}`,
      note,
      code: `mlfq:${[...lines].join(',')}`,
      log: logs,
    },
    (st) => {
      st.rules = [...rules];
    },
  );
}

function initial(procs: JobDef[]): S {
  return {
    t: 0,
    total: 1,
    queues: [[], [], []],
    running: null,
    jobs: Object.fromEntries(
      procs.map((p) => [
        p.id,
        {
          level: 0,
          used: 0,
          phase: 0,
          left: p.pattern[0],
          status: 'new' as Status,
          firstRun: null,
          finish: null,
          cpuLeft: p.pattern.filter((_, i) => i % 2 === 0).reduce((a, b) => a + b, 0),
          waitStreak: 0,
        },
      ]),
    ),
    gantt: [],
    boosts: [],
    rules: [],
  };
}

function build(inputs: Record<string, unknown>) {
  const wl = String(inputs.workload ?? 'mix');
  const procs = WORKLOADS[wl] ?? WORKLOADS.mix;
  const boost = Boolean(inputs.boost ?? true);
  const period = Number(inputs.period ?? 10);

  // Lượt 1: chạy nháp để biết tổng thời gian (chia trục Gantt)
  const dry = recorder<S>(initial(procs));
  simulate(procs, boost, period, dry, 1);
  const total = Math.max(dry.state.t, 1);

  const r = recorder<S>({ ...initial(procs), total });
  r.step({
    title: `MLFQ: 3 hàng đợi, quantum ${QUANTUM.join(' / ')}`,
    note: (
      <>
        <p>
          Bài <a href="#/lesson/process-scheduling">Lập lịch CPU</a> cho thấy SJF tốt nhất nhưng cần biết trước job dài bao lâu. Hệ điều
          hành thật <b>không biết</b>. MLFQ (Multi-Level Feedback Queue) giải bài toán này bằng cách <b>quan sát hành vi</b> của job rồi tự
          điều chỉnh ưu tiên.
        </p>
        <p>
          Có 3 hàng đợi: <b>Q0</b> ưu tiên cao nhất với quantum ngắn (2), <b>Q1</b> quantum 4, <b>Q2</b> ở đáy với quantum dài (8). Bảng
          bên phải là 5 luật; luật nào đang được áp dụng sẽ sáng lên.
        </p>
      </>
    ),
    code: 'mlfq:@init',
    log: log.os(`MLFQ quantum=${QUANTUM.join('/')} boost=${boost ? `mỗi ${period}` : 'tắt'}`),
  });
  r.step(
    {
      title: `Workload: ${WORKLOAD_NAME[wl]}`,
      note: (
        <>
          <p>
            Job <b>batch</b> chỉ cần CPU (nén video, build code): chạy liền một mạch. Job <b>tương tác</b> (shell, editor, server chờ
            request) chạy rất ngắn rồi chờ I/O, lặp đi lặp lại. Người dùng cảm nhận độ trễ của job tương tác, nên nó cần được chạy{' '}
            <i>ngay</i> mỗi khi sẵn sàng.
          </p>
          <p>
            Bảng dưới cho biết mỗi job còn bao nhiêu CPU. Scheduler thì <b>không</b> được nhìn cột đó: nó chỉ thấy job dùng hết quantum
            hay nhả CPU sớm. Boost: <b>{boost ? `bật, mỗi ${period} đơn vị` : 'tắt'}</b>.
          </p>
        </>
      ),
      code: 'mlfq:@tick',
    },
  );
  simulate(procs, boost, period, r, total);

  const s = r.state;
  const resp = procs.map((p) => (s.jobs[p.id].firstRun ?? 0) - p.arrive);
  const tat = procs.map((p) => (s.jobs[p.id].finish ?? 0) - p.arrive);
  const inter = procs.filter((p) => p.kind === 'interactive');
  r.step(
    {
      title: `Tổng kết: xong ở t = ${total}`,
      note: (
        <>
          <p>
            Response time (từ lúc đến tới lần chạy đầu):{' '}
            {procs.map((p, i) => (
              <span key={p.id}>
                {i > 0 ? ', ' : ''}
                <b>{p.id}</b>={resp[i]}
              </span>
            ))}
            . Turnaround:{' '}
            {procs.map((p, i) => (
              <span key={p.id}>
                {i > 0 ? ', ' : ''}
                <b>{p.id}</b>={tat[i]}
              </span>
            ))}
            .
          </p>
          <p>
            {inter.length > 0
              ? 'Job tương tác luôn ở Q0 vì nó nhả CPU sớm, nên vừa sẵn sàng là được chạy. Job batch tụt dần xuống đáy và chạy khi CPU rảnh.'
              : 'Job ngắn đến sau vẫn vào Q0 nên chen lên trước job dài đã tụt xuống dưới: MLFQ xấp xỉ SJF mà không cần biết trước độ dài.'}
          </p>
          <p>
            Thử đổi <b>Inputs</b>: chọn workload <i>“job tương tác bận rộn”</i> rồi tắt boost để thấy job batch bị đói; bật lại để thấy
            boost cứu nó. Đổi chu kỳ boost để thấy cái giá: boost càng dày, job tương tác càng hay bị chen.
          </p>
        </>
      ),
      code: 'mlfq:@tick,@boost,@preempt,@dispatch,@idle,@finish,@yield,@demote',
      log: log.ok(`xong ở t=${total}`),
    },
    (st) => {
      st.rules = [];
    },
  );
  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const TW = 50;
const TH = 36;
const QY = [48, 112, 176];
const RULES: [string, string][] = [
  ['1', 'Mức cao hơn luôn được chạy trước.'],
  ['2', 'Cùng mức: lần lượt (Round Robin).'],
  ['3', 'Job mới đến vào Q0.'],
  ['4a', 'Dùng hết quantum → hạ một mức.'],
  ['4b', 'Nhả CPU sớm (I/O) → giữ mức.'],
  ['5', 'Mỗi S đơn vị: boost tất cả về Q0.'],
];

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const wl = String(inputs.workload ?? 'mix');
  const procs = WORKLOADS[wl] ?? WORKLOADS.mix;
  const boost = Boolean(inputs.boost ?? true);
  const period = Number(inputs.period ?? 10);
  const tone = (id: string | null) => procs.find((p) => p.id === id)?.tone ?? 'muted';
  const runLv = s.running ? s.jobs[s.running].level : -1;

  const ioIds = procs.filter((p) => s.jobs[p.id].status === 'io').map((p) => p.id);
  const doneIds = procs.filter((p) => s.jobs[p.id].status === 'done').map((p) => p.id);
  const pos = (id: string): [number, number] => {
    const j = s.jobs[id];
    if (s.running === id) return [655, 112];
    if (j.status === 'done') return [800 + doneIds.indexOf(id) * 55, 204];
    if (j.status === 'io') return [800 + ioIds.indexOf(id) * 55, 106];
    for (let lv = 0; lv < 3; lv++) {
      const qi = s.queues[lv].indexOf(id);
      if (qi >= 0) return [235 + qi * 58, QY[lv] + 28];
    }
    return [235, QY[0] + 28];
  };

  // Gantt
  const gx = 60;
  const gw = 870;
  const unit = gw / s.total;
  const gy = 268;
  const lh = 22;
  const every = s.total > 30 ? 4 : s.total > 16 ? 2 : 1;

  return (
    <Stage label="Mô phỏng MLFQ">
      <Label x={20} y={30} size={18} weight={700}>
        MLFQ · boost {boost ? `mỗi ${period}` : 'tắt'}
      </Label>
      <Label x={940} y={30} size={18} weight={700} anchor="end" mono>
        t = {s.t}
      </Label>

      {[0, 1, 2].map((lv) => (
        <Box
          key={lv}
          x={20}
          y={QY[lv]}
          w={520}
          h={56}
          title={`Q${lv} · ${lv === 0 ? 'cao nhất' : lv === 1 ? 'giữa' : 'đáy'}`}
          sub={`quantum ${QUANTUM[lv]}`}
          tone={lv === 0 ? 'ok' : lv === 1 ? 'kernel' : 'danger'}
          active={runLv === lv}
        />
      ))}
      <Wire from={[542, 76]} to={[558, 100]} tone="kernel" arrow="end" />
      <Wire from={[542, 140]} to={[558, 130]} tone="kernel" arrow="end" />
      <Wire from={[542, 204]} to={[558, 160]} tone="kernel" arrow="end" />

      <Box x={560} y={48} w={190} h={184} title="CPU" tone={s.running ? tone(s.running) : 'muted'} active={!!s.running} />
      {!s.running && (
        <Label x={655} y={118} anchor="middle" size={14} tone="muted">
          rảnh
        </Label>
      )}
      {s.running && (
        <>
          <Label x={655} y={168} anchor="middle" size={13} tone="muted">
            mức Q{runLv} · đã dùng {s.jobs[s.running].used}/{QUANTUM[runLv]}
          </Label>
          {Array.from({ length: QUANTUM[runLv] }).map((_, i) => {
            const n = QUANTUM[runLv];
            const cw = Math.min(18, 160 / n - 2);
            const x0 = 655 - (n * (cw + 2)) / 2;
            return (
              <rect
                key={i}
                x={x0 + i * (cw + 2)}
                y={182}
                width={cw}
                height={12}
                rx={3}
                className={`tone-${tone(s.running)}`}
                style={{
                  fill: i < s.jobs[s.running!].used ? 'var(--tone)' : 'transparent',
                  stroke: 'var(--tone)',
                  transition: 'fill .3s',
                }}
              />
            );
          })}
        </>
      )}

      <Box x={770} y={48} w={170} h={88} title="Chờ I/O" tone="hw" dashed />
      <Box x={770} y={146} w={170} h={86} title="Xong" tone="ok" dashed />

      {procs.map((p) => {
        const [x, y] = pos(p.id);
        const j = s.jobs[p.id];
        return (
          j.status === 'new' ? null : (
          <Mover key={p.id} x={x} y={y}>
            <g className={`tone-${p.tone}`}>
              <rect
                x={-TW / 2}
                y={-TH / 2}
                width={TW}
                height={TH}
                rx={8}
                style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: s.running === p.id ? 3 : 1.5 }}
              />
              <text x={0} y={-2} textAnchor="middle" fontSize={13} fontWeight={700} className="mono">
                {p.id}
              </text>
              <text x={0} y={11} textAnchor="middle" fontSize={10} className="mono" style={{ fill: 'var(--muted)' }}>
                {j.status === 'io' ? `io ${j.left}` : `còn ${j.cpuLeft}`}
              </text>
            </g>
          </Mover>
          )
        );
      })}

      {/* Gantt theo mức */}
      <Label x={20} y={258} size={13} weight={600}>
        Gantt: mỗi hàng là một mức, ô cho biết job nào chạy ở mức đó
      </Label>
      {[0, 1, 2].map((lv) => (
        <g key={lv}>
          <Label x={22} y={gy + lv * lh + 16} size={12} mono tone="muted">
            Q{lv}
          </Label>
          <rect
            x={gx}
            y={gy + lv * lh}
            width={gw}
            height={lh - 2}
            rx={4}
            style={{ fill: 'none', stroke: 'var(--line-2)', strokeDasharray: '4 4' }}
          />
        </g>
      ))}
      {s.gantt
        .filter((g) => g.id)
        .map((g, i) => (
          <g key={i} className={`tone-${tone(g.id)}`}>
            <rect
              x={gx + g.start * unit}
              y={gy + g.level * lh}
              width={(g.end - g.start) * unit}
              height={lh - 2}
              rx={3}
              style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.2 }}
            />
            {(g.end - g.start) * unit >= 16 && (
              <text
                x={gx + ((g.start + g.end) / 2) * unit}
                y={gy + g.level * lh + 15}
                textAnchor="middle"
                fontSize={11}
                fontWeight={700}
                className="mono"
              >
                {g.id}
              </text>
            )}
          </g>
        ))}
      {s.boosts.map((b) => (
        <line
          key={b}
          x1={gx + b * unit}
          x2={gx + b * unit}
          y1={gy - 4}
          y2={gy + 3 * lh + 2}
          style={{ stroke: 'var(--c-dns)', strokeWidth: 2.5, strokeDasharray: '5 3' }}
        />
      ))}
      {Array.from({ length: s.total + 1 }).map((_, i) =>
        i % every === 0 || i === s.total ? (
          <text key={i} x={gx + i * unit} y={gy + 3 * lh + 14} textAnchor="middle" fontSize={10} className="mono" style={{ fill: 'var(--muted)' }}>
            {i}
          </text>
        ) : null,
      )}
      <Mover x={gx + Math.min(s.t, s.total) * unit} y={0}>
        <line x1={0} x2={0} y1={gy - 6} y2={gy + 3 * lh + 2} style={{ stroke: 'var(--c-danger)', strokeWidth: 2 }} />
      </Mover>

      <Html x={20} y={362} w={560} h={175}>
        <MiniTable
          title="Bảng job (scheduler không được xem cột “CPU còn”)"
          head={['Job', 'Loại', 'Mức', 'CPU còn', 'Trạng thái', 'Phản hồi', 'Xong']}
          rows={procs.map((p) => {
            const j = s.jobs[p.id];
            const st =
              j.status === 'new'
                ? 'chưa đến'
                : j.status === 'run'
                  ? 'đang chạy'
                  : j.status === 'io'
                    ? `I/O còn ${j.left}`
                    : j.status === 'done'
                      ? 'xong'
                      : `chờ ${j.waitStreak}`;
            return [
              <b key="id" style={{ color: `var(--c-${p.tone})` }}>
                {p.id}
              </b>,
              p.kind === 'interactive' ? 'tương tác' : 'batch',
              j.status === 'new' || j.status === 'done' ? '-' : `Q${j.level}`,
              j.cpuLeft,
              st,
              j.firstRun === null ? '-' : j.firstRun - p.arrive,
              j.finish ?? '-',
            ];
          })}
          highlight={procs.map((p, i) => (p.id === s.running ? i : -1)).filter((i) => i >= 0)}
        />
      </Html>
      <Html x={600} y={362} w={340} h={175}>
        <div className="minitable tone-dns" style={{ padding: '6px 10px' }}>
          <div style={{ marginBottom: 4 }}>Luật của MLFQ</div>
          {RULES.map(([k, txt]) => {
            const on = s.rules.includes(k);
            const off = k === '5' && !boost;
            return (
              <div
                key={k}
                style={{
                  display: 'flex',
                  gap: 8,
                  lineHeight: 1.45,
                  padding: '0 6px',
                  borderRadius: 6,
                  background: on ? 'color-mix(in srgb, var(--c-dns) 30%, transparent)' : 'transparent',
                  opacity: off ? 0.45 : 1,
                  textDecoration: off ? 'line-through' : 'none',
                }}
              >
                <b style={{ minWidth: 22 }}>{k}</b>
                <span>{txt}</span>
              </div>
            );
          })}
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần MLFQ?</h2>
      <p>
        Bộ lập lịch muốn hai thứ trái ngược nhau: <b>turnaround thấp</b> (giống SJF: job ngắn xong trước) và <b>response time thấp</b> (giống
        Round Robin: ai cũng được chạy sớm). SJF cần biết trước job dài bao lâu, mà hệ điều hành thì không biết. MLFQ giải quyết bằng cách{' '}
        <b>học từ quá khứ</b>: job nào hay dùng hết quantum thì có lẽ là job dài, job nào hay nhả CPU sớm thì có lẽ là job tương tác.
      </p>

      <h2>Cách hoạt động</h2>
      <table>
        <thead>
          <tr>
            <th>Luật</th>
            <th>Nội dung</th>
            <th>Để làm gì</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>1</td>
            <td>Mức cao hơn luôn chạy trước (và được ngắt job mức thấp).</td>
            <td>Job tương tác vừa sẵn sàng là được chạy ngay.</td>
          </tr>
          <tr>
            <td>2</td>
            <td>Cùng mức thì Round Robin.</td>
            <td>Công bằng giữa các job giống nhau.</td>
          </tr>
          <tr>
            <td>3</td>
            <td>Job mới vào mức cao nhất.</td>
            <td>Cho mọi job “được nghi ngờ là ngắn”. Nếu ngắn thật, nó xong sớm.</td>
          </tr>
          <tr>
            <td>4a</td>
            <td>Dùng hết quantum → hạ một mức.</td>
            <td>Job ngốn CPU tụt dần xuống dưới.</td>
          </tr>
          <tr>
            <td>4b</td>
            <td>Nhả CPU trước khi hết quantum → giữ mức.</td>
            <td>Không phạt job chỉ chạy chút rồi chờ I/O.</td>
          </tr>
          <tr>
            <td>5</td>
            <td>Mỗi S đơn vị, đưa mọi job về mức cao nhất.</td>
            <td>Chống đói và cho job đổi tính (batch → tương tác) cơ hội lên lại.</td>
          </tr>
        </tbody>
      </table>
      <p>
        Mức thấp có quantum <b>dài hơn</b>: job ở đó là job CPU-bound, cho chạy lâu hơn mỗi lượt giúp giảm số lần context switch và giữ cache
        nóng. Mức cao có quantum ngắn vì job ở đó thường chỉ cần chút xíu CPU.
      </p>

      <h2>Hai lỗ hổng và cách vá</h2>
      <h3>Đói CPU (starvation)</h3>
      <p>
        Nếu luôn có job tương tác ở Q0, job ở Q1/Q2 không bao giờ được chạy. Chọn workload <i>“job tương tác bận rộn”</i>, tắt boost và xem
        job C đứng chờ. <b>Priority boost</b> (luật 5) là cách vá đơn giản. Chọn S là chuyện cân đối: S quá lớn thì job batch vẫn đói lâu, S
        quá nhỏ thì job tương tác bị chen thường xuyên.
      </p>
      <h3>Lừa scheduler (gaming)</h3>
      <p>
        Với luật 4b như trong mô phỏng, một chương trình khôn lỏi có thể chạy 1.9/2 quantum rồi gọi một I/O vô nghĩa để <i>reset</i> bộ đếm, ở
        mãi Q0 và chiếm gần hết CPU. Bản cải tiến đếm <b>tổng thời gian đã dùng ở mỗi mức</b> (allotment), bất kể chia thành bao nhiêu lượt: hết
        allotment là bị hạ, nhả CPU sớm cũng không thoát.
      </p>

      <h2>Lỗi hay hiểu nhầm</h2>
      <ul>
        <li>
          <b>“Job ở Q2 là job kém quan trọng.”</b> Không hẳn. Nó chỉ là job dùng CPU nhiều. Nó vẫn chạy mỗi khi các mức trên rỗng, và chạy lâu
          hơn mỗi lượt.
        </li>
        <li>
          <b>“MLFQ biết job dài hay ngắn.”</b> Không. Nó chỉ suy đoán từ hành vi gần đây, và có thể đoán sai khi job đổi tính.
        </li>
        <li>
          <b>“Ưu tiên cao thì chạy lâu hơn.”</b> Ngược lại: mức cao có quantum ngắn nhất.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <p>
        Mô phỏng là MLFQ "sách giáo khoa" (3 mức, đơn vị thời gian rời rạc). Solaris (lớp TS), FreeBSD (ULE) và Windows dùng các biến thể:
        nhiều mức ưu tiên động, tăng ưu tiên cho thread vừa thức dậy sau I/O, giảm dần với thread ngốn CPU; macOS cũng có ưu tiên động theo
        mức dùng CPU. Linux từ 2.6.23 dùng <b>CFS</b> (từ 6.6 là <b>EEVDF</b>): không có hàng đợi theo mức mà chia CPU theo “thời gian ảo”{' '}
        <code>vruntime</code>, CFS chọn vruntime nhỏ, còn EEVDF chọn deadline ảo sớm trong các task đủ điều kiện. Kết quả gần giống MLFQ: job ngủ nhiều (I/O-bound) có vruntime thấp
        nên được chạy sớm khi thức dậy. Đó là lý do server API chờ mạng phần lớn thời gian vẫn phản hồi nhanh dù máy đang chạy job nặng.
      </p>

      <h2>Áp dụng khi vận hành backend</h2>
      <ul>
        <li>
          <b>Job batch chạy chung máy với API</b> (backup, build, nén log, xuất báo cáo): hạ ưu tiên bằng <code>nice -n 19</code> hoặc lớp{' '}
          <code>SCHED_BATCH</code>/<code>SCHED_IDLE</code>, và hạ ưu tiên đĩa bằng <code>ionice -c3</code>. Đây chính là việc bạn tự làm cái
          mà MLFQ đoán: nói cho scheduler biết job nào là batch.
        </li>
        <li>
          <b>Trong container</b>, ưu tiên tương đối giữa các service là <code>cpu.weight</code> của cgroup (Kubernetes đặt theo{' '}
          <code>requests.cpu</code>), còn <code>limits.cpu</code> là trần cứng có thể gây throttle. Xem{' '}
          <a href="#/lesson/process-scheduling">Lập lịch CPU</a>.
        </li>
        <li>
          <b>Real-time</b> (<code>SCHED_FIFO</code> qua <code>chrt</code>) luôn chạy trước mọi task thường. Một vòng lặp bug ở lớp này có thể
          bỏ đói cả máy, nên gần như không dùng cho app backend.
        </li>
        <li>
          <b>Event loop là một job "tương tác".</b> Node/nginx chạy rất ngắn rồi lại chờ <code>epoll_wait</code>, nên được scheduler ưu đãi.
          Nếu bạn nhét tính toán nặng vào event loop, thread đó thành CPU-bound: vừa chặn mọi request khác, vừa mất ưu đãi đó.
        </li>
      </ul>
      <pre>
        <code>{`# Xem độ ưu tiên, lớp lập lịch và số lần context switch (Linux)
ps -o pid,ni,pri,cls,cmd -p <pid>        # cls: TS = thường, FF/RR = real-time, B = batch, IDL = idle
grep ctxt /proc/<pid>/status            # voluntary = tự nhả (I/O), nonvoluntary = bị ngắt
cat /proc/<pid>/sched | head -20        # se.vruntime, nr_switches… (CFS/EEVDF)
pidstat -w 1                            # cswch/s, nvcswch/s theo thời gian

# Hạ ưu tiên một job batch để nó nhường CPU (và đĩa)
nice -n 19 ./build.sh
renice +10 -p <pid>
chrt -b 0 ./export-report.sh            # SCHED_BATCH
ionice -c3 tar czf backup.tgz /data     # chỉ dùng đĩa khi rảnh`}</code>
      </pre>
      <p>
        <code>voluntary_ctxt_switches</code> cao nghĩa là tiến trình hay tự nhả CPU (giống job tương tác trong bài),{' '}
        <code>nonvoluntary_ctxt_switches</code> cao nghĩa là nó hay bị ngắt vì hết lượt (giống job batch). Xem thêm{' '}
        <a href="#/lesson/syscall">System call & Blocking I/O</a> để biết tiến trình “nhả CPU chờ I/O” thực sự diễn ra thế nào.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'mlfq',
  section: 'os',
  order: 203,
  level: 'Middle',
  title: 'Multi-Level Feedback Queue (MLFQ)',
  short: 'MLFQ',
  summary:
    'Bộ lập lịch không biết trước job dài hay ngắn. MLFQ học từ hành vi: job dùng hết quantum bị hạ hàng, job tương tác được ưu tiên.',
  code: [{ name: 'mlfq', lang: 'go', source: '', variants: MLFQ, caption: 'MLFQ đơn giản hoá: mỗi lần gọi tick() là 1 đơn vị thời gian' }],
  inputs: [
    {
      key: 'workload',
      label: 'Workload',
      type: 'select',
      options: [
        { value: 'mix', label: '2 batch + 1 tương tác' },
        { value: 'starve', label: 'Job tương tác bận rộn (dễ gây đói)' },
        { value: 'sjf', label: '1 job dài + 2 job ngắn đến sau' },
      ],
    },
    { key: 'boost', label: 'Priority boost (luật 5)', type: 'toggle' },
    { key: 'period', label: 'Chu kỳ boost S', type: 'range', min: 4, max: 16, step: 2, hint: 'Chỉ có tác dụng khi bật boost' },
  ],
  defaults: { workload: 'mix', boost: true, period: 10 },
  build,
  View,
  Explain,
  legend: [
    { tone: 'ok', label: 'Q0: ưu tiên cao' },
    { tone: 'kernel', label: 'Q1' },
    { tone: 'danger', label: 'Q2: đáy' },
    { tone: 'dns', label: 'Luật đang áp dụng · vạch boost' },
  ],
};

export default lesson;
