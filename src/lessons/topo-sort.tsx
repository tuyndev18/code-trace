import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Label, Pill, Stage, Wire, textWidth } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

interface Job {
  id: string;
  /** Tên ngắn trên Gantt. */
  short: string;
  dur: number;
  deps: string[];
  x: number;
  y: number;
}

interface Graph {
  title: string;
  unit: string;
  jobs: Job[];
  /** Job bị lỗi khi bật "một job lỗi" (null: không áp dụng). */
  fail: string | null;
  failMsg: string;
}

type St = 'idle' | 'wait' | 'ready' | 'run' | 'done' | 'fail' | 'cancel' | 'stuck' | 'cycle';

interface Bar {
  job: string;
  lane: number;
  start: number;
  end: number;
  fail?: boolean;
}

interface S {
  phase: 'intro' | 'kahn' | 'run';
  st: Record<string, St>;
  sub: Record<string, string>;
  queue: string[];
  order: string[];
  orderNote: [string, Tone] | null;
  hlN: string[];
  hlE: string[];
  t: number | null;
  bars: Bar[];
  total: number;
  lanes: number;
}

const NW = 160;
const NH = 50;

const ETL_JOBS: Job[] = [
  { id: 'extract_users', short: 'users', dur: 3, deps: [], x: 24, y: 56 },
  { id: 'extract_orders', short: 'orders', dur: 5, deps: [], x: 24, y: 136 },
  { id: 'extract_payments', short: 'pay', dur: 2, deps: [], x: 24, y: 216 },
  { id: 'join_orders', short: 'join', dur: 4, deps: ['extract_users', 'extract_orders'], x: 264, y: 96 },
  { id: 'daily_revenue', short: 'revenue', dur: 3, deps: ['join_orders', 'extract_payments'], x: 504, y: 156 },
  { id: 'report_email', short: 'email', dur: 1, deps: ['daily_revenue'], x: 744, y: 96 },
  { id: 'refresh_dashboard', short: 'dash', dur: 2, deps: ['daily_revenue'], x: 744, y: 196 },
];

const GRAPHS: Record<string, Graph> = {
  etl: {
    title: 'DAG etl_daily: 7 job ETL mỗi đêm',
    unit: 'phút',
    jobs: ETL_JOBS,
    fail: 'join_orders',
    failMsg: 'disk full trên warehouse',
  },
  boot: {
    title: 'Khởi động service orders-api',
    unit: 'giây',
    jobs: [
      { id: 'config', short: 'cfg', dur: 1, deps: [], x: 24, y: 136 },
      { id: 'kafka', short: 'kafka', dur: 2, deps: ['config'], x: 264, y: 56 },
      { id: 'db_pool', short: 'db', dur: 3, deps: ['config'], x: 264, y: 136 },
      { id: 'redis', short: 'redis', dur: 1, deps: ['config'], x: 264, y: 216 },
      { id: 'migrate', short: 'migrate', dur: 2, deps: ['db_pool'], x: 504, y: 136 },
      { id: 'consumer', short: 'cons', dur: 1, deps: ['kafka', 'migrate'], x: 744, y: 56 },
      { id: 'http', short: 'http', dur: 1, deps: ['migrate', 'redis'], x: 744, y: 216 },
    ],
    fail: 'db_pool',
    failMsg: 'connection refused 10.0.3.7:5432',
  },
  cycle: {
    title: 'DAG etl_daily sau một PR: có vòng',
    unit: 'phút',
    jobs: ETL_JOBS.map((j) => (j.id === 'join_orders' ? { ...j, deps: [...j.deps, 'daily_revenue'] } : j)),
    fail: null,
    failMsg: '',
  },
};

const KAHN: CodeFile['variants'] = {
  go: {
    file: 'toposort.go',
    source: `// deps: job -> các job phải xong trước (job gốc: slice rỗng)
func TopoSort(deps map[string][]string) ([]string, error) { «sig»
	indeg := map[string]int{}         // còn phải chờ bao nhiêu job «indeg»
	next := map[string][]string{}     // cạnh ngược: dep -> job «indeg»
	for job, ds := range deps { «indeg»
		indeg[job] += len(ds) «indeg»
		for _, d := range ds { «indeg»
			next[d] = append(next[d], job) «indeg»
		}
	}
	var queue []string «seed»
	for job, n := range indeg { «seed»
		if n == 0 { queue = append(queue, job) } «seed»
	}
	sort.Strings(queue) // map Go không có thứ tự: sort cho kết quả ổn định «seed»
	order := make([]string, 0, len(indeg)) «sig»
	for len(queue) > 0 { «pop»
		job := queue[0]; queue = queue[1:] «pop»
		order = append(order, job) «pop»
		for _, n := range next[job] { «relax»
			indeg[n]-- «relax»
			if indeg[n] == 0 { queue = append(queue, n) } «push»
		}
	}
	if len(order) < len(indeg) { // còn job chưa xếp được: có vòng «cycle»
		return nil, fmt.Errorf("vòng phụ thuộc, kẹt: %v", stuck(indeg)) «cycle»
	}
	return order, nil «ret»
}
`,
  },
  node: {
    file: 'toposort.ts',
    source: `// deps: job -> các job phải xong trước (job gốc: mảng rỗng)
export function topoSort(deps: Record<string, string[]>): string[] { «sig»
  const indeg = new Map<string, number>(); // còn phải chờ bao nhiêu job «indeg»
  const next = new Map<string, string[]>(); // cạnh ngược: dep -> job «indeg»
  for (const [job, ds] of Object.entries(deps)) { «indeg»
    indeg.set(job, (indeg.get(job) ?? 0) + ds.length); «indeg»
    for (const d of ds) next.set(d, [...(next.get(d) ?? []), job]); «indeg»
  }
  const queue = [...indeg].filter(([, n]) => n === 0).map(([j]) => j).sort(); «seed»
  const order: string[] = []; «sig»
  // duyệt bằng chỉ số thay cho shift(): mỗi lần lấy ra O(1)
  for (let head = 0; head < queue.length; head++) { «pop»
    const job = queue[head]; «pop»
    order.push(job); «pop»
    for (const n of next.get(job) ?? []) { «relax»
      indeg.set(n, indeg.get(n)! - 1); «relax»
      if (indeg.get(n) === 0) queue.push(n); «push»
    }
  }
  if (order.length < indeg.size) { // còn job chưa xếp được: có vòng «cycle»
    const stuck = [...indeg].filter(([, n]) => n > 0).map(([j]) => j); «cycle»
    throw new Error(\`vòng phụ thuộc, kẹt: \${stuck.join(', ')}\`); «cycle»
  }
  return order; «ret»
}
`,
  },
  java: {
    file: 'TopoSort.java',
    source: `public final class TopoSort {
    /** deps: job -> các job phải xong trước. Ném lỗi nếu có vòng. */
    public static List<String> sort(Map<String, List<String>> deps) { «sig»
        Map<String, Integer> indeg = new TreeMap<>(); «indeg»
        Map<String, List<String>> next = new HashMap<>(); «indeg»
        deps.forEach((job, ds) -> { «indeg»
            indeg.merge(job, ds.size(), Integer::sum); «indeg»
            ds.forEach(d -> next.computeIfAbsent(d, k -> new ArrayList<>()).add(job)); «indeg»
        });
        Deque<String> queue = new ArrayDeque<>(); «seed»
        indeg.forEach((job, n) -> { if (n == 0) queue.add(job); }); «seed»
        List<String> order = new ArrayList<>(); «sig»
        while (!queue.isEmpty()) { «pop»
            String job = queue.poll(); «pop»
            order.add(job); «pop»
            for (String n : next.getOrDefault(job, List.of())) { «relax»
                if (indeg.merge(n, -1, Integer::sum) == 0) queue.add(n); «relax,push»
            }
        }
        if (order.size() < indeg.size()) { // còn job chưa xếp được: có vòng «cycle»
            var stuck = indeg.entrySet().stream().filter(e -> e.getValue() > 0).map(Map.Entry::getKey).toList(); «cycle»
            throw new IllegalStateException("Vòng phụ thuộc, kẹt: " + stuck); «cycle»
        }
        return order; «ret»
    }
}
`,
  },
  csharp: {
    file: 'TopoSort.cs',
    source: `public static class TopoSort
{
    // deps: job -> các job phải xong trước. Ném lỗi nếu có vòng.
    public static List<string> Sort(IReadOnlyDictionary<string, string[]> deps) «sig»
    {
        var indeg = new SortedDictionary<string, int>(); «indeg»
        var next = new Dictionary<string, List<string>>(); «indeg»
        foreach (var (job, ds) in deps) «indeg»
        {
            indeg[job] = indeg.GetValueOrDefault(job) + ds.Length; «indeg»
            foreach (var d in ds) «indeg»
            {
                if (!next.TryGetValue(d, out var list)) next[d] = list = new(); «indeg»
                list.Add(job); «indeg»
            }
        }
        var queue = new Queue<string>(indeg.Where(kv => kv.Value == 0).Select(kv => kv.Key)); «seed»
        var order = new List<string>(indeg.Count); «sig»
        while (queue.TryDequeue(out var job)) «pop»
        {
            order.Add(job); «pop»
            foreach (var n in next.GetValueOrDefault(job) ?? []) «relax»
                if (--indeg[n] == 0) queue.Enqueue(n); «relax,push»
        }
        if (order.Count < indeg.Count) // còn job chưa xếp được: có vòng «cycle»
            throw new InvalidOperationException("Vòng phụ thuộc, kẹt: " + «cycle»
                string.Join(", ", indeg.Where(kv => kv.Value > 0).Select(kv => kv.Key))); «cycle»
        return order; «ret»
    }
}
`,
  },
  rust: {
    file: 'topo.rs',
    source: `use std::collections::{BTreeMap, HashMap, VecDeque};

/// deps: job -> các job phải xong trước. Err(các job kẹt) nếu có vòng.
pub fn topo_sort(deps: &BTreeMap<&str, Vec<&str>>) -> Result<Vec<String>, Vec<String>> { «sig»
    let mut indeg: BTreeMap<&str, usize> = BTreeMap::new(); «indeg»
    let mut next: HashMap<&str, Vec<&str>> = HashMap::new(); «indeg»
    for (job, ds) in deps { «indeg»
        *indeg.entry(*job).or_default() += ds.len(); «indeg»
        for d in ds { next.entry(*d).or_default().push(*job); } «indeg»
    }
    let mut queue: VecDeque<&str> = «seed»
        indeg.iter().filter(|(_, n)| **n == 0).map(|(j, _)| *j).collect(); «seed»
    let mut order = Vec::with_capacity(indeg.len()); «sig»
    while let Some(job) = queue.pop_front() { «pop»
        order.push(job.to_string()); «pop»
        for &n in next.get(job).into_iter().flatten() { «relax»
            let c = indeg.get_mut(n).unwrap(); «relax»
            *c -= 1; «relax»
            if *c == 0 { queue.push_back(n); } «push»
        }
    }
    if order.len() < indeg.len() { // còn job chưa xếp được: có vòng «cycle»
        return Err(indeg.into_iter().filter(|&(_, n)| n > 0).map(|(j, _)| j.to_string()).collect()); «cycle»
    }
    Ok(order) «ret»
}
`,
  },
};

/* ---------------- Mô phỏng chạy song song ---------------- */

interface RunEvent {
  t: number;
  kind: 'start' | 'done' | 'fail';
  job: string;
  lane: number;
  /** Job mới vào hàng đợi sau sự kiện này. */
  unlocked: string[];
  /** Job được worker nhận ngay sau sự kiện này. */
  started: { job: string; lane: number }[];
  cancelled: string[];
}

function childrenOf(jobs: Job[]) {
  const ch: Record<string, string[]> = {};
  for (const j of jobs) ch[j.id] = [];
  for (const j of jobs) for (const d of j.deps) ch[d].push(j.id);
  for (const k of Object.keys(ch)) ch[k].sort();
  return ch;
}

function descendants(ch: Record<string, string[]>, root: string) {
  const out: string[] = [];
  const stack = [...ch[root]];
  while (stack.length) {
    const n = stack.pop()!;
    if (out.includes(n)) continue;
    out.push(n);
    stack.push(...ch[n]);
  }
  return out;
}

function simulate(jobs: Job[], workers: number, failJob: string | null) {
  const ch = childrenOf(jobs);
  const dur = Object.fromEntries(jobs.map((j) => [j.id, j.dur]));
  const left = Object.fromEntries(jobs.map((j) => [j.id, j.deps.length]));
  const ready = jobs.filter((j) => j.deps.length === 0).map((j) => j.id).sort();
  const running: { job: string; lane: number; end: number }[] = [];
  const cancelled = new Set<string>();
  const events: RunEvent[] = [];
  const bars: Bar[] = [];
  const fill = (t: number) => {
    const started: { job: string; lane: number }[] = [];
    while (ready.length && running.length < workers) {
      const job = ready.shift()!;
      const used = running.map((r) => r.lane);
      let lane = 0;
      while (used.includes(lane)) lane++;
      running.push({ job, lane, end: t + dur[job] });
      bars.push({ job, lane, start: t, end: t + dur[job] });
      started.push({ job, lane });
    }
    return started;
  };
  const first = fill(0);
  events.push({ t: 0, kind: 'start', job: '', lane: -1, unlocked: [], started: first, cancelled: [] });
  let guard = 0;
  while (running.length && guard++ < 50) {
    running.sort((a, b) => a.end - b.end || a.lane - b.lane);
    const cur = running.shift()!;
    const failed = cur.job === failJob;
    const unlocked: string[] = [];
    let cx: string[] = [];
    if (failed) {
      const bar = bars.find((b) => b.job === cur.job)!;
      bar.fail = true;
      cx = descendants(ch, cur.job).filter((d) => !cancelled.has(d));
      cx.forEach((d) => cancelled.add(d));
    } else {
      for (const n of ch[cur.job]) {
        left[n] -= 1;
        if (left[n] === 0 && !cancelled.has(n)) {
          ready.push(n);
          unlocked.push(n);
        }
      }
    }
    const started = fill(cur.end);
    events.push({ t: cur.end, kind: failed ? 'fail' : 'done', job: cur.job, lane: cur.lane, unlocked, started, cancelled: cx });
  }
  const total = Math.max(1, ...bars.map((b) => b.end));
  return { events, total };
}

/** Thời điểm sớm nhất mỗi job xong khi có vô hạn worker, và đường găng. */
function criticalPath(jobs: Job[]) {
  const byId = Object.fromEntries(jobs.map((j) => [j.id, j]));
  const ef: Record<string, number> = {};
  const from: Record<string, string | null> = {};
  const calc = (id: string): number => {
    if (ef[id] !== undefined) return ef[id];
    let best = 0;
    let arg: string | null = null;
    for (const d of byId[id].deps) {
      const v = calc(d);
      if (v > best) {
        best = v;
        arg = d;
      }
    }
    ef[id] = best + byId[id].dur;
    from[id] = arg;
    return ef[id];
  };
  jobs.forEach((j) => calc(j.id));
  let end = jobs[0].id;
  for (const j of jobs) if (ef[j.id] > ef[end]) end = j.id;
  const path: string[] = [];
  for (let c: string | null = end; c; c = from[c]) path.unshift(c);
  return { length: ef[end], path };
}

/** Kahn thuần (không thời gian): thứ tự và các job còn kẹt. */
function kahn(jobs: Job[]) {
  const ch = childrenOf(jobs);
  const indeg = Object.fromEntries(jobs.map((j) => [j.id, j.deps.length]));
  const queue = jobs.filter((j) => j.deps.length === 0).map((j) => j.id).sort();
  const pops: { job: string; dec: string[]; pushed: string[]; indeg: Record<string, number>; queue: string[] }[] = [];
  const order: string[] = [];
  while (queue.length) {
    const job = queue.shift()!;
    order.push(job);
    const pushed: string[] = [];
    for (const n of ch[job]) {
      indeg[n] -= 1;
      if (indeg[n] === 0) {
        queue.push(n);
        pushed.push(n);
      }
    }
    pops.push({ job, dec: ch[job], pushed, indeg: { ...indeg }, queue: [...queue] });
  }
  return { pops, order, indeg };
}

/* ---------------- Build ---------------- */

function build(inputs: Record<string, unknown>) {
  const gk = ['etl', 'boot', 'cycle'].includes(String(inputs.graph)) ? String(inputs.graph) : 'etl';
  const G = GRAPHS[gk];
  const W = Math.max(1, Math.min(3, Math.round(Number(inputs.workers ?? 2)) || 2));
  const wantFail = inputs.fail === true || inputs.fail === 'true';
  const failJob = wantFail ? G.fail : null;
  const u = G.unit;
  const ids = G.jobs.map((j) => j.id);
  const byId = Object.fromEntries(G.jobs.map((j) => [j.id, j]));
  const ch = childrenOf(G.jobs);
  const isCycle = gk === 'cycle';
  const sim = isCycle ? null : simulate(G.jobs, W, failJob);
  const sum = G.jobs.reduce((a, j) => a + j.dur, 0);
  const cp = isCycle ? null : criticalPath(G.jobs);
  const edgesOut = (id: string) => ch[id].map((c) => `${id}>${c}`);
  const allEdges = G.jobs.flatMap((j) => j.deps.map((d) => `${d}>${j.id}`));

  const r = recorder<S>({
    phase: 'intro',
    st: Object.fromEntries(ids.map((id) => [id, 'idle' as St])),
    sub: Object.fromEntries(G.jobs.map((j) => [j.id, `chạy ${j.dur} ${u}`])),
    queue: [],
    order: [],
    orderNote: null,
    hlN: [],
    hlE: [],
    t: null,
    bars: [],
    total: sim?.total ?? sum,
    lanes: W,
  });

  /* ---------- Mở đầu ---------- */
  r.step({
    title: gk === 'boot' ? 'Bài toán: 7 bước khởi động có thứ tự' : 'Bài toán: cron theo giờ cố định',
    note:
      gk === 'boot' ? (
        <>
          <p>
            Service <code>orders-api</code> khi khởi động phải: đọc config, mở pool Postgres, kết nối Redis và Kafka, chạy migration, rồi mới mở
            cổng HTTP và bật consumer. Nếu HTTP mở cổng trước khi migration xong, request đầu tiên sẽ gặp lỗi <i>column does not exist</i>.
          </p>
          <p>
            Viết tuần tự từng dòng trong <code>main()</code> thì đúng nhưng chậm (tổng {sum} {u}); viết song song tuỳ hứng thì nhanh nhưng
            dễ sai thứ tự. Cần một cách chạy <b>đúng phụ thuộc</b> mà vẫn <b>song song được</b>.
          </p>
        </>
      ) : (
        <>
          <p>
            Team data chạy 7 job mỗi đêm bằng crontab: 01:00 ba job extract, 01:10 <code>join_orders</code>, 01:20 <code>daily_revenue</code>…
            Giờ được chọn theo &quot;bình thường job trước chạy mất bao lâu&quot;. Đêm Black Friday <code>extract_orders</code> chạy 25 phút
            thay vì 5, <code>join_orders</code> vẫn chạy lúc 01:10 trên dữ liệu thiếu, và email doanh thu sáng hôm sau báo sai.
          </p>
          <p>
            Cách đúng: khai báo <b>job nào cần job nào</b>, để bộ lập lịch tự suy ra thứ tự. Đó là việc của Airflow, <code>make</code>, npm/pip
            khi cài gói, và <code>depends_on</code> trong docker-compose.
            {wantFail && isCycle ? ' (Lựa chọn "một job lỗi" không áp dụng ở đây: DAG có vòng bị từ chối trước khi chạy job nào.)' : ''}
          </p>
        </>
      ),
    log: log.app(gk === 'boot' ? 'orders-api: starting…' : 'crontab: 0 1 * * * extract_*.sh'),
  });

  r.step(
    {
      title: 'Đồ thị có hướng: A → B nghĩa là B cần A xong trước',
      note: (
        <>
          <p>
            Mỗi job là một <b>đỉnh</b>, mỗi phụ thuộc là một <b>cạnh có hướng</b> từ job phải chạy trước tới job chạy sau. Ở đây có {ids.length}{' '}
            đỉnh và {allEdges.length} cạnh. Ví dụ <code>{G.jobs[3].deps[0]}</code> → <code>{G.jobs[3].id}</code>.
          </p>
          <p>
            Muốn có thứ tự chạy hợp lệ thì đồ thị phải <b>không có vòng</b>: DAG (Directed Acyclic Graph). Thứ tự mà mọi cạnh đều đi từ trái
            sang phải gọi là <b>thứ tự topo</b> (topological order).
            {isCycle ? ' Để ý cạnh đỏ cong phía trên: ai đó vừa thêm nó trong một PR.' : ''}
          </p>
        </>
      ),
      code: 'kahn:@sig',
    },
    (st) => {
      st.hlE = allEdges;
    },
  );

  r.step(
    {
      title: 'In-degree: mỗi job còn chờ bao nhiêu job',
      note: (
        <>
          <p>
            Đếm số cạnh đi <b>vào</b> mỗi đỉnh: đó là số job nó còn phải chờ. Đồng thời ghi danh sách cạnh đi <b>ra</b> (<code>next</code>) để
            khi một job xong, biết ngay phải báo cho ai.
          </p>
          <p>
            Duyệt mỗi cạnh đúng một lần nên bước này tốn O(V + E). Với DAG 2.000 task của một công ty lớn, vẫn chỉ vài mili giây.
          </p>
        </>
      ),
      code: 'kahn:@indeg',
      log: log.os(`indeg: ${G.jobs.map((j) => `${j.short}=${j.deps.length}`).join(' ')}`),
    },
    (st) => {
      st.hlE = [];
      st.phase = 'kahn';
      for (const j of G.jobs) {
        st.st[j.id] = 'wait';
        st.sub[j.id] = `in-degree = ${j.deps.length}`;
      }
    },
  );

  const roots = G.jobs.filter((j) => j.deps.length === 0).map((j) => j.id).sort();
  r.step(
    {
      title: `Hàng đợi ban đầu: ${roots.length} job có in-degree 0`,
      note: (
        <>
          <p>
            Job có in-degree 0 không chờ ai, chạy được ngay: {roots.map((x) => <code key={x}>{x} </code>)}. Cho chúng vào hàng đợi (FIFO).
          </p>
          <p>
            Sắp tên theo thứ tự chữ cái trước khi đưa vào để kết quả <b>ổn định</b>: cùng một DAG thì luôn ra cùng một thứ tự, dễ so sánh log
            giữa hai đêm. Map trong Go cố ý duyệt ngẫu nhiên, quên sort là mỗi lần chạy ra một thứ tự khác.
          </p>
        </>
      ),
      code: 'kahn:@seed',
      log: log.os(`queue = [${roots.join(', ')}]`),
    },
    (st) => {
      st.queue = [...roots];
      roots.forEach((x) => {
        st.st[x] = 'ready';
        st.sub[x] = 'in-degree = 0 · sẵn sàng';
      });
      st.hlN = roots;
    },
  );

  /* ---------- Kahn ---------- */
  const K = kahn(G.jobs);
  K.pops.forEach((p, i) => {
    const dec = p.dec;
    r.step(
      {
        title: `Lấy ${p.job} ra: thứ tự #${i + 1}`,
        note: (
          <>
            <p>
              Lấy job đầu hàng đợi, ghi vào kết quả. Coi như nó đã xong, nên mỗi job phía sau bớt chờ một:{' '}
              {dec.length ? dec.map((d) => `${d} còn ${p.indeg[d]}`).join(', ') : 'không có job nào phía sau'}.
            </p>
            <p>
              {p.pushed.length
                ? `${p.pushed.join(', ')} về 0 nên vào cuối hàng đợi.`
                : dec.length
                  ? 'Chưa job nào về 0: chúng vẫn còn phụ thuộc khác chưa xong.'
                  : 'Đây là job lá (không ai cần nó).'}{' '}
              Mỗi đỉnh vào và ra hàng đợi đúng một lần, mỗi cạnh bị giảm đúng một lần.
            </p>
          </>
        ),
        code: p.pushed.length ? 'kahn:@pop,@relax,@push' : 'kahn:@pop,@relax',
        log: log.app(`pop ${p.job}${p.pushed.length ? ` → push ${p.pushed.join(', ')}` : ''}`),
      },
      (st) => {
        st.queue = [...p.queue];
        st.order.push(p.job);
        st.st[p.job] = 'done';
        st.sub[p.job] = `✓ thứ tự #${i + 1}`;
        for (const d of dec) {
          if (st.st[d] === 'wait' || st.st[d] === 'ready') {
            st.sub[d] = `in-degree = ${p.indeg[d]}`;
            if (p.indeg[d] === 0) {
              st.st[d] = 'ready';
              st.sub[d] = 'in-degree = 0 · sẵn sàng';
            }
          }
        }
        st.hlN = [p.job, ...p.pushed];
        st.hlE = edgesOut(p.job);
      },
    );
  });

  if (isCycle) {
    const left = ids.filter((id) => !K.order.includes(id));
    // Tỉa các đỉnh chỉ nằm "phía sau" vòng: không có cạnh ra tới đỉnh còn lại
    let core = [...left];
    for (let changed = true; changed; ) {
      changed = false;
      for (const n of core) {
        if (!ch[n].some((c) => core.includes(c))) {
          core = core.filter((x) => x !== n);
          changed = true;
        }
      }
    }
    const behind = left.filter((x) => !core.includes(x));
    const cycleEdges = G.jobs.flatMap((j) => j.deps.filter((d) => core.includes(d) && core.includes(j.id)).map((d) => `${d}>${j.id}`));
    r.step(
      {
        title: `Hàng đợi rỗng nhưng mới xếp ${K.order.length}/${ids.length} job`,
        note: (
          <>
            <p>
              Không còn job nào in-degree 0, trong khi {left.length} job vẫn chưa được xếp. Đây chính là dấu hiệu có <b>vòng</b>: các job trong
              vòng chờ nhau mãi, không ai về 0 được.
            </p>
            <p>
              Kahn phát hiện vòng gần như miễn phí: chỉ cần so <code>len(order)</code> với số đỉnh. Nếu bỏ qua phép so này, hàm sẽ trả về một
              danh sách <b>thiếu job</b> mà không báo lỗi: lỗi khó thấy nhất.
            </p>
          </>
        ),
        code: 'kahn:@cycle',
        log: log.warn(`order có ${K.order.length}/${ids.length} job, queue rỗng`),
      },
      (st) => {
        st.hlN = left;
        st.hlE = [];
        for (const x of left) {
          st.st[x] = 'stuck';
          st.sub[x] = `kẹt: in-degree = ${K.indeg[x]}`;
        }
        st.orderNote = [`kẹt ${left.length} job`, 'danger'];
      },
    );
    r.step(
      {
        title: 'Tìm đúng các job nằm trong vòng',
        note: (
          <>
            <p>
              Không phải job kẹt nào cũng có lỗi. {behind.join(', ')} chỉ đứng <b>phía sau</b> vòng. Tỉa dần những job không có cạnh ra tới job
              kẹt khác, còn lại đúng vòng: <b>{core.join(' → ')} → {core[0]}</b>.
            </p>
            <p>
              Báo lỗi nên nêu đúng vòng, đừng in cả {left.length} job: người sửa cần biết <i>cạnh nào</i> để xoá. DFS ba màu (trắng/xám/đen) cũng
              cho ra vòng: gặp lại đỉnh đang xám là thấy vòng.
            </p>
          </>
        ),
        code: 'kahn:@cycle',
        log: log.warn(`cycle: ${core.join(' -> ')} -> ${core[0]}`),
      },
      (st) => {
        st.hlN = core;
        st.hlE = cycleEdges;
        for (const x of core) {
          st.st[x] = 'cycle';
          st.sub[x] = '⟳ nằm trong vòng';
        }
        for (const x of behind) st.sub[x] = 'kẹt: đứng sau vòng';
        st.orderNote = [`vòng: ${core.join(' ⇄ ')}`, 'danger'];
      },
    );
    r.step({
      title: 'Vòng phụ thuộc = deadlock giữa các job',
      note: (
        <>
          <p>
            <code>join_orders</code> chờ <code>daily_revenue</code>, <code>daily_revenue</code> chờ <code>join_orders</code>. Giống hai
            transaction giữ khoá và chờ nhau: không ai sai về mặt cục bộ, nhưng cả hệ thống đứng yên. Thêm worker hay đợi lâu hơn đều vô ích.
          </p>
          <p>
            Bộ lập lịch không có &quot;timeout rồi chạy đại&quot;: chạy đại một job trong vòng nghĩa là nó đọc dữ liệu chưa tồn tại. Cách duy
            nhất là <b>sửa đồ thị</b>.
          </p>
        </>
      ),
      code: 'kahn:@cycle',
    });
    r.step({
      title: 'Bộ lập lịch từ chối nạp DAG',
      note: (
        <>
          <p>
            Airflow kiểm tra vòng khi <b>parse file DAG</b>, trước khi chạy bất cứ task nào: DAG lỗi hiện ở mục Import Errors và không được lên
            lịch. Tốt hơn hẳn việc chạy 3 job extract rồi treo cả đêm chờ một job không bao giờ sẵn sàng.
          </p>
          <p>
            Tương tự: <code>make</code> báo <i>Circular dependency dropped</i>, Terraform báo <i>Cycle</i>, Spring báo{' '}
            <i>BeanCurrentlyInCreationException</i>, docker compose từ chối file có vòng <code>depends_on</code>.
          </p>
        </>
      ),
      code: 'kahn:@cycle',
      log: log.warn('Broken DAG: Cycle detected in DAG etl_daily. Faulty task: join_orders'),
    });
    r.step({
      title: 'Vòng ẩn: không nằm gọn trong một file',
      note: (
        <>
          <p>
            Vòng dễ thấy khi cả DAG nằm trong một file. Khó hơn là vòng <b>xuyên hệ thống</b>: DAG A chờ (sensor) DAG B, DAG B lại chờ DAG A;
            hoặc service <code>orders</code> lúc khởi động gọi health của <code>billing</code>, còn <code>billing</code> lúc khởi động lại gọi{' '}
            <code>orders</code>. Hai service CrashLoopBackOff mãi sau một lần cả cụm cùng restart.
          </p>
          <p>
            Cách phòng: vẽ đồ thị phụ thuộc toàn hệ thống (từ manifest, sensor, tracing) rồi chạy cùng một hàm topo sort; và đừng để service
            chặn khởi động vì phụ thuộc <i>mềm</i>, cứ khởi động rồi retry khi gọi.
          </p>
        </>
      ),
      code: 'kahn:@cycle',
    });
    r.step({
      title: 'Bắt lỗi ở CI, không phải lúc 1 giờ sáng',
      note: (
        <>
          <p>
            Thêm một test nạp mọi DAG (<code>DagBag(include_examples=False).import_errors == {'{}'}</code>) hoặc chạy{' '}
            <code>airflow dags list-import-errors</code> trong CI. PR thêm cạnh sai sẽ đỏ ngay lúc review.
          </p>
          <p>Với hệ thống tự viết: gọi hàm topo sort một lần khi nạp cấu hình, fail-fast nếu có vòng, giống như kiểm tra config khi khởi động.</p>
        </>
      ),
      code: 'kahn:@cycle',
      log: log.app('ci: pytest tests/test_dag_integrity.py … FAILED'),
    });
    r.step(
      {
        title: 'Sửa: dữ liệu hôm qua không phải job hôm nay',
        note: (
          <>
            <p>
              PR muốn <code>join_orders</code> loại đơn trùng bằng doanh thu đã tính. Nhưng thứ nó cần là <b>doanh thu của ngày hôm qua</b>{' '}
              (partition D-1 đã có trong bảng), không phải task <code>daily_revenue</code> đêm nay. Đó là phụ thuộc dữ liệu, đọc thẳng từ bảng,
              không vẽ thành cạnh.
            </p>
            <p>
              Bỏ cạnh <code>daily_revenue → join_orders</code>, chạy lại kiểm tra: Kahn xếp đủ {ids.length}/{ids.length} job. Nếu thật sự cần
              chờ một DAG khác, dùng sensor (<code>ExternalTaskSensor</code>) hoặc dataset, đừng nối hai DAG thành vòng.
            </p>
          </>
        ),
        code: 'kahn:@ret',
        log: log.ok(`order: ${kahn(ETL_JOBS).order.map((x) => byId[x].short).join(' → ')}`),
      },
      (st) => {
        const fixed = kahn(ETL_JOBS).order;
        st.order = fixed;
        fixed.forEach((x, i) => {
          st.st[x] = 'done';
          st.sub[x] = `✓ thứ tự #${i + 1}`;
        });
        st.queue = [];
        st.hlN = [];
        st.hlE = [];
        st.orderNote = ['đã bỏ cạnh vòng', 'ok'];
      },
    );
    r.step({
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Kahn = đếm in-degree, đưa job 0 vào hàng đợi, lấy ra thì giảm in-degree phía sau. O(V + E). Nếu cuối cùng thiếu job thì có vòng; tỉa
            các job đứng sau để chỉ ra đúng vòng.
          </p>
          <p>
            Thử chọn đồ thị <b>ETL không vòng</b> hoặc <b>khởi động service</b> để xem phần chạy song song với nhiều worker, và bật{' '}
            <b>một job lỗi</b> để xem job phía sau bị huỷ.
          </p>
        </>
      ),
      code: 'kahn:@sig',
    });
    return r.frames;
  }

  r.step(
    {
      title: `Đủ ${ids.length}/${ids.length} job: không có vòng`,
      note: (
        <>
          <p>
            Hàng đợi rỗng và mọi job đã được xếp: đồ thị là DAG. Chạy lần lượt theo thứ tự này thì không job nào chạy trước phụ thuộc của nó.
          </p>
          <p>
            Thứ tự topo <b>không duy nhất</b>: {K.order[0]} và {K.order[1]} đổi chỗ vẫn đúng. Đừng viết code hay test dựa vào một thứ tự cụ thể
            giữa các job không phụ thuộc nhau.
          </p>
        </>
      ),
      code: 'kahn:@ret',
      log: log.ok(`order: ${K.order.map((x) => byId[x].short).join(' → ')}`),
    },
    (st) => {
      st.hlN = [];
      st.hlE = [];
      st.orderNote = ['DAG hợp lệ', 'ok'];
    },
  );

  /* ---------- Chạy với W worker ---------- */
  const events = sim!.events;
  const ev0 = events[0];
  r.step(
    {
      title: `Chạy thật với ${W} worker, t = 0`,
      note: (
        <>
          <p>
            Bộ lập lịch không chạy lần lượt theo danh sách trên. Nó dùng đúng vòng lặp của Kahn nhưng có thời gian: job nào in-degree 0 vào
            hàng đợi, worker rảnh thì nhận job. Những job cùng sẵn sàng chạy <b>song song</b>.
          </p>
          <p>
            t = 0: {ev0.started.map((x) => `W${x.lane + 1} nhận ${x.job}`).join(', ')}.
            {roots.length > W ? ` Còn ${roots.length - W} job sẵn sàng nhưng hết worker, phải chờ.` : ''}
          </p>
        </>
      ),
      code: 'kahn:@seed,@pop',
      log: ev0.started.map((x) => log.app(`t=0 W${x.lane + 1} start ${x.job}`)),
    },
    (st) => {
      st.phase = 'run';
      st.t = 0;
      st.orderNote = ['DAG hợp lệ', 'ok'];
      st.hlE = [];
      for (const j of G.jobs) {
        st.st[j.id] = j.deps.length ? 'wait' : 'ready';
        st.sub[j.id] = j.deps.length ? `chờ ${j.deps.length} · ${j.dur} ${u}` : 'sẵn sàng';
      }
      st.queue = [...roots];
      for (const x of ev0.started) {
        st.st[x.job] = 'run';
        st.sub[x.job] = `▶ W${x.lane + 1} · ${byId[x.job].dur} ${u}`;
        st.bars.push({ job: x.job, lane: x.lane, start: 0, end: byId[x.job].dur });
      }
      st.queue = st.queue.filter((q) => !ev0.started.some((x) => x.job === q));
      st.hlN = ev0.started.map((x) => x.job);
    },
  );

  const left: Record<string, number> = Object.fromEntries(G.jobs.map((j) => [j.id, j.deps.length]));
  for (const ev of events.slice(1)) {
    if (ev.kind === 'fail') {
      r.step(
        {
          title: `t = ${ev.t}: ${ev.job} LỖI`,
          note: (
            <>
              <p>
                {ev.job} chạy được {byId[ev.job].dur} {u} thì lỗi: <i>{G.failMsg}</i>. Worker W{ev.lane + 1} được trả lại.
              </p>
              <p>
                Các job phía sau <b>không được</b> giảm in-degree: phụ thuộc của chúng chưa thành công. Nếu cứ chạy tiếp,{' '}
                {gk === 'boot' ? 'HTTP sẽ mở cổng khi chưa có database' : 'báo cáo sẽ tính trên dữ liệu thiếu'}, tệ hơn là không chạy.
              </p>
            </>
          ),
          code: 'kahn:@pop',
          log: log.warn(`t=${ev.t} ${ev.job} FAILED: ${G.failMsg}`),
        },
        (st) => {
          st.t = ev.t;
          st.st[ev.job] = 'fail';
          st.sub[ev.job] = `✗ lỗi lúc t=${ev.t}`;
          const b = st.bars.find((x) => x.job === ev.job)!;
          b.fail = true;
          st.hlN = [ev.job];
          st.hlE = [];
        },
      );
      r.step(
        {
          title: `Huỷ ${ev.cancelled.length} job phía sau ${ev.job}`,
          note: (
            <>
              <p>
                Duyệt các cạnh ra từ job lỗi (BFS/DFS) và đánh dấu mọi job phía sau là <b>upstream_failed</b>: {ev.cancelled.join(', ')}. Các
                job không phụ thuộc vào {ev.job} vẫn chạy tiếp bình thường.
              </p>
              <p>
                {gk === 'boot'
                  ? 'Với khởi động service, cách đúng là thoát với mã lỗi khác 0 (fail-fast) để Kubernetes/systemd khởi động lại, thay vì đứng ở trạng thái nửa sống nửa chết.'
                  : 'Airflow mặc định dùng trigger_rule all_success: task chỉ chạy khi mọi upstream thành công. Job dọn dẹp hoặc gửi cảnh báo thì đặt all_done hoặc one_failed.'}
              </p>
            </>
          ),
          code: 'kahn:@relax',
          log: log.warn(`upstream_failed: ${ev.cancelled.join(', ')}`),
        },
        (st) => {
          for (const c of ev.cancelled) {
            st.st[c] = 'cancel';
            st.sub[c] = '⊘ huỷ: upstream lỗi';
          }
          st.queue = st.queue.filter((q) => !ev.cancelled.includes(q));
          st.hlN = ev.cancelled;
          st.hlE = [];
          for (const x of ev.started) {
            st.st[x.job] = 'run';
            st.sub[x.job] = `▶ W${x.lane + 1} · ${byId[x.job].dur} ${u}`;
            st.bars.push({ job: x.job, lane: x.lane, start: ev.t, end: ev.t + byId[x.job].dur });
            st.queue = st.queue.filter((q) => q !== x.job);
          }
        },
      );
      continue;
    }
    for (const c of ch[ev.job]) left[c] -= 1;
    const alive = ch[ev.job].filter((c) => r.state.st[c] !== 'cancel');
    const waiting = alive.filter((c) => !ev.unlocked.includes(c));
    r.step(
      {
        title: `t = ${ev.t}: ${ev.job} xong${ev.unlocked.length ? `, mở khoá ${ev.unlocked.join(', ')}` : ''}`,
        note: (
          <>
            <p>
              W{ev.lane + 1} báo {ev.job} thành công.{' '}
              {alive.length
                ? `Giảm số job phải chờ của ${alive.join(', ')}.`
                : ch[ev.job].length
                  ? 'Các job phía sau nó đã bị huỷ.'
                  : 'Không job nào phụ thuộc nó.'}{' '}
              {ev.unlocked.length ? `${ev.unlocked.join(', ')} về 0, vào hàng đợi.` : ''}
              {waiting.length ? ` ${waiting.map((w) => `${w} còn chờ ${left[w]}`).join(', ')}.` : ''}
            </p>
            <p>
              {ev.started.length
                ? `Worker rảnh nhận ngay: ${ev.started.map((x) => `W${x.lane + 1} ← ${x.job}`).join(', ')}.`
                : `W${ev.lane + 1} ngồi chơi: không có job nào sẵn sàng. Thêm worker lúc này không giúp gì.`}
            </p>
          </>
        ),
        code: ev.unlocked.length ? 'kahn:@pop,@relax,@push' : 'kahn:@pop,@relax',
        log: [
          log.ok(`t=${ev.t} ${ev.job} success`),
          ...ev.started.map((x) => log.app(`t=${ev.t} W${x.lane + 1} start ${x.job}`)),
        ],
      },
      (st) => {
        st.t = ev.t;
        st.st[ev.job] = 'done';
        st.sub[ev.job] = `✓ xong t=${ev.t}`;
        for (const c of ch[ev.job]) {
          if (st.st[c] === 'wait') st.sub[c] = `chờ ${left[c]} · ${byId[c].dur} ${u}`;
        }
        for (const c of ev.unlocked) {
          st.st[c] = 'ready';
          st.sub[c] = 'sẵn sàng';
          st.queue.push(c);
        }
        for (const x of ev.started) {
          st.st[x.job] = 'run';
          st.sub[x.job] = `▶ W${x.lane + 1} · ${byId[x.job].dur} ${u}`;
          st.bars.push({ job: x.job, lane: x.lane, start: ev.t, end: ev.t + byId[x.job].dur });
          st.queue = st.queue.filter((q) => q !== x.job);
        }
        st.hlN = [ev.job, ...ev.unlocked];
        st.hlE = edgesOut(ev.job);
      },
    );
  }

  const makespan = sim!.total;
  if (failJob) {
    const cancelled = descendants(ch, failJob);
    r.step(
      {
        title: 'Chạy lại: chỉ job lỗi và phía sau',
        note: (
          <>
            <p>
              Sửa nguyên nhân ({G.failMsg}) rồi chạy lại <b>chỉ</b> {failJob} và {cancelled.length} job phía sau. Các job đã xong giữ nguyên kết
              quả, không tốn lại {G.jobs.filter((j) => !cancelled.includes(j.id) && j.id !== failJob).reduce((a, j) => a + j.dur, 0)} {u} chạy
              lại.
            </p>
            <p>
              {gk === 'boot'
                ? 'Với service, "chạy lại" là để process chết và orchestrator khởi động lại với backoff. Đừng tự retry vô hạn bên trong main().'
                : <>Trên Airflow: <code>airflow tasks clear etl_daily -t join_orders --downstream</code>. Điều kiện: mỗi job phải <b>idempotent</b> (ghi đè partition của ngày, không append), chạy lại hai lần vẫn ra cùng kết quả.</>}
            </p>
          </>
        ),
        code: 'kahn:@relax',
        log: log.app(gk === 'boot' ? 'exit 1 → restartPolicy: Always (backoff 10s)' : 'clear join_orders --downstream'),
      },
      (st) => {
        st.hlN = [failJob, ...cancelled];
        st.hlE = [];
      },
    );
  } else {
    const cpEdges = cp!.path.slice(1).map((x, i) => `${cp!.path[i]}>${x}`);
    r.step(
      {
        title: `Đường găng: ${cp!.length} ${u}`,
        note: (
          <>
            <p>
              Chuỗi dài nhất qua đồ thị: <b>{cp!.path.join(' → ')}</b> = {cp!.length} {u}. Dù có bao nhiêu worker, không thể xong sớm hơn
              đường găng (critical path). Đây là giới hạn dưới.
            </p>
            <p>
              Với {W} worker, cả DAG xong lúc t = {makespan} {u}; chạy tuần tự mất {sum} {u}.{' '}
              {makespan === cp!.length
                ? `Đã chạm đường găng: thêm worker không nhanh hơn. Muốn nhanh hơn phải rút ngắn chính các job trên đường găng.`
                : `Chưa chạm đường găng: thiếu worker làm job sẵn sàng phải xếp hàng.`}
            </p>
          </>
        ),
        code: 'kahn:@ret',
        log: log.ok(`makespan=${makespan} ${u}, critical path=${cp!.length} ${u}, tuần tự=${sum} ${u}`),
      },
      (st) => {
        st.hlN = cp!.path;
        st.hlE = cpEdges;
      },
    );
  }

  r.step({
    title: `Tổng kết: ${failJob ? `dừng lúc t = ${makespan}` : `xong lúc t = ${makespan}`} ${u}`,
    note: (
      <>
        <p>
          Topo sort biến danh sách phụ thuộc thành thứ tự chạy; chạy theo tầng thì job độc lập chạy song song, tổng thời gian tiến về đường găng.
          Một job lỗi chỉ kéo theo các job phía sau nó.
        </p>
        <p>
          Thử đổi <b>số worker</b> (1 worker = chạy tuần tự {sum} {u}), bật/tắt <b>một job lỗi</b>, hoặc chọn đồ thị <b>có vòng</b> để xem Kahn
          phát hiện vòng.
        </p>
      </>
    ),
    code: 'kahn:@sig',
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const ST_TONE: Record<St, Tone> = {
  idle: 'muted',
  wait: 'muted',
  ready: 'kernel',
  run: 'app',
  done: 'ok',
  fail: 'danger',
  cancel: 'muted',
  stuck: 'hw',
  cycle: 'danger',
};

function graphKey(inputs: Record<string, unknown>) {
  return ['etl', 'boot', 'cycle'].includes(String(inputs.graph)) ? String(inputs.graph) : 'etl';
}

function PillRow({ x, y, w, items }: { x: number; y: number; w: number; items: { text: string; tone: Tone; solid?: boolean }[] }) {
  let cx = x;
  let cy = y;
  return (
    <>
      {items.map((it, i) => {
        const pw = textWidth(it.text) + 14;
        if (cx + pw > x + w && cx > x) {
          cx = x;
          cy += 26;
        }
        const el = <Pill key={i} x={cx} y={cy} text={it.text} tone={it.tone} solid={it.solid} />;
        cx += pw + 6;
        return el;
      })}
    </>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const G = GRAPHS[graphKey(inputs)];
  const byId = Object.fromEntries(G.jobs.map((j) => [j.id, j]));
  const u = G.unit;

  const gx = 60;
  const gw = 876;
  const unit = gw / Math.max(1, s.total);
  const laneY = (l: number) => 432 + l * 30;

  return (
    <Stage label="Sắp xếp topo và chạy job theo phụ thuộc">
      <Label x={20} y={30} size={18} weight={700}>
        {G.title}
      </Label>
      {s.t !== null && (
        <Label x={940} y={30} size={18} weight={700} anchor="end" mono>
          t = {s.t} {u}
        </Label>
      )}

      {/* Cạnh */}
      {G.jobs.flatMap((j) =>
        j.deps.map((d) => {
          const a = byId[d];
          const key = `${d}>${j.id}`;
          const hl = s.hlE.includes(key);
          const cancelled = s.st[j.id] === 'cancel';
          const tone: Tone = s.st[d] === 'fail' ? 'danger' : hl ? (s.st[j.id] === 'cycle' ? 'danger' : 'app') : 'muted';
          if (j.x <= a.x) {
            // cạnh ngược (tạo vòng): vẽ cong phía trên
            const x1 = a.x + NW / 2;
            const y1 = a.y;
            const x2 = j.x + NW / 2;
            const y2 = j.y;
            return (
              <g key={key} className={`wire tone-danger${hl ? ' is-active' : ''}`}>
                <path d={`M${x1},${y1} C${x1},${y1 - 110} ${x2},${y2 - 60} ${x2},${y2}`} markerEnd="url(#arrow-danger)" />
                <text x={(x1 + x2) / 2} y={52} className="wire-label" textAnchor="middle">
                  cạnh mới thêm
                </text>
              </g>
            );
          }
          return (
            <Wire
              key={key}
              from={[a.x + NW, a.y + NH / 2]}
              to={[j.x - 2, j.y + NH / 2]}
              arrow="end"
              tone={tone}
              active={hl}
              dashed={cancelled}
            />
          );
        }),
      )}

      {/* Đỉnh */}
      {G.jobs.map((j) => {
        const st = s.st[j.id];
        return (
          <Box
            key={j.id}
            x={j.x}
            y={j.y}
            w={NW}
            h={NH}
            tone={ST_TONE[st]}
            active={s.hlN.includes(j.id) || st === 'run'}
            dim={st === 'cancel'}
            dashed={st === 'cancel' || st === 'idle'}
            rx={8}
          >
            <Label x={10} y={20} size={12} weight={700} mono>
              {j.id}
            </Label>
            <Label x={10} y={40} size={13} tone={st === 'wait' || st === 'idle' || st === 'cancel' ? 'muted' : ST_TONE[st]}>
              {s.sub[j.id]}
            </Label>
          </Box>
        );
      })}

      {/* Hàng đợi */}
      <Box x={16} y={300} w={300} h={104} title="Hàng đợi sẵn sàng" sub="in-degree = 0, chờ worker" tone="kernel">
        {s.queue.length === 0 && (
          <Label x={12} y={66} size={13} tone="muted">
            (trống)
          </Label>
        )}
      </Box>
      <PillRow x={28} y={350} w={280} items={s.queue.map((q) => ({ text: q, tone: 'kernel' as Tone }))} />

      {/* Thứ tự topo */}
      <Box
        x={330}
        y={300}
        w={614}
        h={104}
        title={s.phase === 'run' ? 'Thứ tự topo đã kiểm (Kahn)' : 'Thứ tự topo (Kahn)'}
        sub={s.phase === 'run' ? 'giờ chạy theo thời gian thật, bên dưới' : 'job được lấy ra khỏi hàng đợi'}
        tone="ok"
      >
        {s.orderNote && (
          <text x={602} y={21} textAnchor="end" className={`label tone-${s.orderNote[1]} tone-text`} fontSize={14} fontWeight={700}>
            {s.orderNote[0]}
          </text>
        )}
      </Box>
      <PillRow
        x={342}
        y={350}
        w={592}
        items={s.order.map((o, i) => ({ text: `${i + 1} ${o}`, tone: 'ok' as Tone }))}
      />

      {/* Gantt */}
      {s.phase === 'run' ? (
        <>
          <Label x={20} y={424} size={13} weight={600}>
            Lịch chạy với {s.lanes} worker (mỗi hàng là một worker)
          </Label>
          {Array.from({ length: s.lanes }).map((_, l) => (
            <g key={l}>
              <Label x={20} y={laneY(l) + 17} size={12} mono tone="muted">
                W{l + 1}
              </Label>
              <rect x={gx} y={laneY(l)} width={gw} height={24} rx={5} style={{ fill: 'none', stroke: 'var(--line-2)', strokeDasharray: '4 4' }} />
            </g>
          ))}
          {s.bars.map((b) => {
            const running = s.t !== null && b.end > s.t && !b.fail;
            const tone: Tone = b.fail ? 'danger' : running ? 'app' : 'ok';
            const x = gx + b.start * unit;
            const w = (b.end - b.start) * unit - 2;
            const done = s.t === null ? 0 : Math.max(0, Math.min(b.end, s.t) - b.start) * unit - 2;
            return (
              <g key={b.job} className={`tone-${tone}`}>
                <rect
                  x={x}
                  y={laneY(b.lane)}
                  width={w}
                  height={24}
                  rx={5}
                  style={{ fill: running ? 'transparent' : 'var(--tone-bg)', stroke: 'var(--tone)', strokeDasharray: running ? '4 3' : undefined }}
                />
                {running && done > 0 && (
                  <rect x={x} y={laneY(b.lane)} width={done} height={24} rx={5} style={{ fill: 'var(--tone-bg)', stroke: 'none' }} />
                )}
                <text x={x + w / 2} y={laneY(b.lane) + 16} textAnchor="middle" fontSize={11} fontWeight={700} className="mono">
                  {byId[b.job].short}
                </text>
              </g>
            );
          })}
          {s.t !== null && (
            <line
              x1={gx + s.t * unit}
              x2={gx + s.t * unit}
              y1={laneY(0) - 4}
              y2={laneY(s.lanes - 1) + 28}
              style={{ stroke: 'var(--c-danger)', strokeWidth: 2, transition: 'all var(--dur)' }}
            />
          )}
          {Array.from({ length: s.total + 1 }).map((_, i) => (
            <text
              key={i}
              x={gx + i * unit}
              y={laneY(s.lanes - 1) + 42}
              textAnchor="middle"
              fontSize={10}
              className="mono"
              style={{ fill: 'var(--muted)' }}
            >
              {i}
            </text>
          ))}
        </>
      ) : (
        <>
          <rect x={16} y={418} width={928} height={110} rx={10} style={{ fill: 'none', stroke: 'var(--line-2)', strokeDasharray: '5 5' }} />
          <Label x={480} y={470} size={14} anchor="middle" tone="muted">
            {graphKey(inputs) === 'cycle'
              ? 'Không lập lịch: DAG có vòng bị từ chối trước khi chạy'
              : 'Lịch chạy song song (Gantt) hiện sau khi kiểm tra xong thứ tự'}
          </Label>
        </>
      )}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần sắp xếp topo?</h2>
      <p>
        Backend đầy những việc có thứ tự: job ETL mỗi đêm, các bước khởi động service, migration database, build module, cài package, khởi
        động container. Ghi cứng thứ tự bằng tay (hoặc bằng giờ cron) thì vỡ khi thêm job mới hay khi một job chạy chậm. Khai báo{' '}
        <b>phụ thuộc</b> rồi để máy suy ra thứ tự thì vừa đúng, vừa biết được job nào chạy song song được.
      </p>
      <h2>Cách hoạt động: thuật toán Kahn</h2>
      <ol>
        <li>Đếm in-degree (số phụ thuộc) của mỗi job, lập danh sách cạnh ra.</li>
        <li>Mọi job in-degree 0 vào hàng đợi.</li>
        <li>Lấy một job ra, thêm vào kết quả; giảm in-degree của các job phía sau; job nào về 0 thì vào hàng đợi.</li>
        <li>Hàng đợi rỗng: nếu kết quả đủ mọi job thì xong, thiếu thì có vòng.</li>
      </ol>
      <p>
        Độ phức tạp O(V + E): mỗi đỉnh vào/ra hàng đợi một lần, mỗi cạnh bị giảm một lần (xem <a href="#/lesson/big-o">Big-O</a>). Cách
        khác là DFS: thứ tự hậu tố đảo ngược là thứ tự topo, gặp lại đỉnh đang &quot;xám&quot; là có vòng. Kahn tự nhiên hơn cho bộ lập lịch vì
        hàng đợi chính là danh sách việc sẵn sàng.
      </p>
      <h2>Chạy song song và đường găng</h2>
      <table>
        <thead>
          <tr>
            <th>DAG etl_daily</th>
            <th>1 worker</th>
            <th>2 worker</th>
            <th>3 worker</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Xong sau</td>
            <td>20 phút</td>
            <td>14 phút</td>
            <td>14 phút</td>
          </tr>
        </tbody>
      </table>
      <p>
        Tổng thời gian không bao giờ ngắn hơn <b>đường găng</b>, chuỗi phụ thuộc dài nhất (ở đây extract_orders → join_orders → daily_revenue →
        refresh_dashboard = 14 phút). Khi đã chạm đường găng, thêm worker là phí; muốn nhanh hơn thì tối ưu chính các job trên đường găng hoặc
        cắt phụ thuộc không cần thiết. Đó cũng là lý do một bước build chậm nằm trên đường găng của CI làm cả pipeline chậm theo.
      </p>
      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Quên kiểm tra vòng</b>: Kahn vẫn trả về danh sách, chỉ là thiếu job. Luôn so độ dài kết quả với số đỉnh.
        </li>
        <li>
          <b>Nhầm hướng cạnh</b>: &quot;A phụ thuộc B&quot; là cạnh B → A. Vẽ ngược thì thứ tự ra ngược hẳn.
        </li>
        <li>
          <b>Chạy job phía sau khi job trước lỗi</b>: báo cáo sai còn tệ hơn không có báo cáo. Mặc định phải huỷ (upstream_failed).
        </li>
        <li>
          <b>Job không idempotent</b>: chạy lại sau lỗi bị nhân đôi dữ liệu. Ghi đè theo partition ngày thay vì append.
        </li>
        <li>
          <b>Dựa vào một thứ tự topo cụ thể</b>: hai job không phụ thuộc nhau có thể chạy theo thứ tự bất kỳ, hoặc cùng lúc.
        </li>
        <li>
          <b>Tưởng depends_on đợi service sẵn sàng</b>: trong docker-compose, <code>depends_on</code> chỉ đợi container <i>khởi động</i>; muốn
          đợi Postgres nhận kết nối phải dùng <code>condition: service_healthy</code> kèm healthcheck.
        </li>
      </ul>
      <h2>Liên hệ thực tế</h2>
      <ul>
        <li>
          <b>Airflow / Dagster / Prefect</b>: DAG task, kiểm vòng khi parse, trigger rule khi upstream lỗi, <code>clear --downstream</code> để
          chạy lại. Xem <a href="#/lesson/scheduled-jobs">job định kỳ</a> và <a href="#/lesson/distributed-scheduler">bộ lập lịch phân tán</a>.
        </li>
        <li>
          <b>make, Bazel, Gradle, Turborepo</b>: target là đỉnh, <code>make -j8</code> chạy song song mọi target đã đủ phụ thuộc.
        </li>
        <li>
          <b>npm, pip, cargo, apt</b>: cài gói theo thứ tự topo; vòng phụ thuộc giữa các module là dấu hiệu cần tách lại kiến trúc.
        </li>
        <li>
          <b>docker compose, systemd, Spring/.NET DI</b>: khởi động service và bean theo phụ thuộc. Xem{' '}
          <a href="#/lesson/docker-compose">Docker Compose</a>.
        </li>
        <li>
          <b>Migration database</b>: Flyway/Liquibase/Django migration có phụ thuộc giữa các file migration.
        </li>
      </ul>
      <h2>Tự kiểm chứng</h2>
      <pre>
        <code>{`airflow dags list-import-errors           # DAG nào bị từ chối (có vòng)
airflow tasks list etl_daily --tree        # in cây phụ thuộc
make -n -d all | grep 'Considering'        # make duyệt phụ thuộc thế nào
npm ls --all | head                        # cây phụ thuộc gói
docker compose config | grep -A3 depends_on
tsort deps.txt                             # coreutils: topo sort cặp "A B" mỗi dòng`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'topo-sort',
  section: 'dsa',
  order: 808,
  level: 'Junior',
  title: 'Sắp xếp topo & phụ thuộc',
  short: 'DAG, Kahn, phát hiện vòng',
  summary:
    'Chạy job, migration, build theo đúng thứ tự phụ thuộc: đồ thị có hướng, thuật toán Kahn, chạy song song theo tầng và phát hiện vòng lặp.',
  code: [{ name: 'kahn', lang: 'go', source: '', variants: KAHN, caption: 'Thuật toán Kahn: thứ tự topo và phát hiện vòng' }],
  inputs: [
    {
      key: 'graph',
      label: 'Đồ thị',
      type: 'select',
      options: [
        { value: 'etl', label: 'ETL mỗi đêm (không vòng)' },
        { value: 'boot', label: 'Khởi động service' },
        { value: 'cycle', label: 'ETL có vòng (PR lỗi)' },
      ],
    },
    { key: 'workers', label: 'Số worker song song', type: 'range', min: 1, max: 3, hint: '1 worker = chạy tuần tự' },
    { key: 'fail', label: 'Một job bị lỗi', type: 'toggle', hint: 'join_orders (ETL) hoặc db_pool (khởi động)' },
  ],
  defaults: { graph: 'etl', workers: 2, fail: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'kernel', label: 'Sẵn sàng (in-degree 0)' },
    { tone: 'app', label: 'Đang chạy' },
    { tone: 'ok', label: 'Xong / đã xếp' },
    { tone: 'danger', label: 'Lỗi / trong vòng' },
    { tone: 'hw', label: 'Kẹt sau vòng' },
  ],
};

export default lesson;
