// Deterministic discrete-event FIFO simulation. Arrivals are identical in both comparisons.
// Jobs traverse resource operations; actual queueing, timeouts and completed work drive the frames.
export function runSimulation(spec, load, duration = 8000) {
  const end = duration + 2500;
  const resources = spec.resources.map((r) => ({ ...r, queue: [], head: 0, active: 0, entered: 0, completed: 0, demand: 0, rejected: 0 }));
  const heap = [];
  let seq = 0, issued = 0, completed = 0, failed = 0;
  const latencies = [], frames = [];
  const flows = new Map();
  const flow = (from, to) => { const key = `${from}:${to}`; const current = flows.get(key) ?? { from, to, count: 0 }; current.count++; flows.set(key, current); };
  const push = (time, type, data) => {
    const event = { time, type, data, seq: seq++ };
    let i = heap.length; heap.push(event);
    while (i > 0) { const p = (i - 1) >> 1; if (less(heap[p], event)) break; heap[i] = heap[p]; i = p; }
    heap[i] = event;
  };
  const less = (a, b) => a.time < b.time || (a.time === b.time && a.seq < b.seq);
  const pop = () => {
    const first = heap[0], last = heap.pop();
    if (heap.length) {
      let i = 0;
      while (true) { let child = i * 2 + 1; if (child >= heap.length) break;
        if (child + 1 < heap.length && less(heap[child + 1], heap[child])) child++;
        if (less(last, heap[child])) break; heap[i] = heap[child]; i = child;
      }
      heap[i] = last;
    }
    return first;
  };
  const fail = (job) => { if (!job.finished) { job.finished = true; failed++; } };
  const start = (r, item, now) => { r.active++; push(now + item.ms, 'done', { r, item }); };
  const dispatch = (job, now) => {
    if (job.finished) return;
    if (job.pos >= job.ops.length) { flow(job.previous ?? 'client', 'done'); job.finished = true; completed++; latencies.push(now - job.arrived); return; }
    const op = job.ops[job.pos++], r = resources[op.resource];
    flow(job.previous ?? 'client', r.id); job.previous = r.id;
    const item = { job, ms: op.ms };
    r.entered++;
    if (r.active < r.lanes) start(r, item, now);
    else if (r.queue.length - r.head >= (r.maxQueue ?? 100000)) { r.rejected++; fail(job); }
    else r.queue.push(item);
  };
  const count = Math.round(load * duration / 1000);
  for (let i = 0; i < count; i++) {
    const t = i * duration / count;
    // Email jobs arrive in short batches. The exact same burst is replayed for each policy.
    push(spec.burst ? Math.floor(t / 100) * 100 + (t % 100) * .15 : t, 'arrival', i);
  }
  for (let t = 0; t <= end; t += 250) push(t, 'frame', null);
  while (heap.length) {
    const e = pop(), now = e.time;
    if (now > end) break;
    if (e.type === 'arrival') {
      const ops = [];
      resources.forEach((r, ri) => {
        if (((e.data * 73 + ri * 31) % 1000) / 1000 >= (r.chance ?? 1)) return;
        let ms = now >= (r.afterMs ?? Infinity) ? r.lateMs : r.ms;
        if (r.heavyEvery && e.data % r.heavyEvery === 0) ms = r.heavyMs;
        if (!(ms > 0)) return;
        const repeat = (r.repeat ?? 1) * (r.retry ?? 1);
        for (let n = 0; n < repeat; n++) { ops.push({ resource: ri, ms }); r.demand += ms; }
      });
      const job = { id: e.data, arrived: now, ops, pos: 0, finished: false };
      issued++; push(now + 2000, 'timeout', job); dispatch(job, now);
    } else if (e.type === 'done') {
      const { r, item } = e.data;
      r.active--; r.completed++;
      dispatch(item.job, now);
      while (r.active < r.lanes && r.head < r.queue.length) {
        const next = r.queue[r.head++];
        if (!next.job.finished) start(r, next, now);
      }
    } else if (e.type === 'timeout') fail(e.data);
    else {
      const sorted = [...latencies].sort((a, b) => a - b);
      frames.push({ time: now, issued, completed, failed, inFlight: issued - completed - failed,
        flows: [...flows.values()].map((f) => ({ ...f })),
        p95: sorted.length ? Math.round(sorted[Math.ceil(sorted.length * .95) - 1]) : 0,
        resources: resources.map((r) => ({ id: r.id, label: r.label, lanes: r.lanes, active: r.active,
          queued: r.queue.slice(r.head).reduce((n, x) => n + Number(!x.job.finished), 0), entered: r.entered, completed: r.completed, rejected: r.rejected })) });
    }
  }
  latencies.sort((a, b) => a - b);
  const stages = resources.map((r) => ({ label: r.label, utilization: r.demand / (r.lanes * duration) }));
  const capacity = Math.min(...resources.filter((r) => r.demand > 0).map((r) => r.lanes * duration / r.demand * load));
  return { frames, stages, capacity: Math.round(capacity), p95: latencies.length ? Math.round(latencies[Math.ceil(latencies.length * .95) - 1]) : 2000,
    errors: Math.round(failed / Math.max(1, issued) * 1000) / 10, completed, issued, failed };
}
