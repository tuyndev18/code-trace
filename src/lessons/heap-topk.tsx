import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Mover, Pill, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Mode = 'push' | 'topk' | 'timer';
type ChipState = 'wait' | 'in' | 'skip' | 'out' | 'fired' | 'dead';

interface Item {
  id: string;
  /** Khoá so sánh: giá trị (push), số đã bán (topk), thời điểm chạy (timer). */
  v: number;
  /** Nhãn phụ: mã sản phẩm, tên job. */
  tag: string;
  dead?: boolean;
}

interface Chip {
  id: string;
  text: string;
  st: ChipState;
}

interface S {
  heap: Item[];
  /** Chỉ số các ô đang được so sánh. */
  hl: number[];
  /** Hai ô vừa đổi chỗ. */
  swap: number[];
  /** Các ô trên đường đi của lần sift gần nhất. */
  path: number[];
  chips: Chip[];
  cur: string | null;
  out: Item[];
  cmp: number;
  swaps: number;
  now: number;
  badge: string;
  badgeTone: Tone;
  /** Dòng công thức dưới mảng. */
  formula: string;
  phase: 'intro' | 'run' | 'notsorted' | 'result' | 'compare' | 'done';
}

const DATA: Record<string, number[]> = {
  random: [42, 17, 88, 5, 63, 29, 71, 12, 95, 34, 58, 8, 77, 21, 46, 66],
  asc: [5, 8, 12, 17, 21, 29, 34, 42, 46, 58, 63, 66, 71, 77, 88, 95],
  desc: [95, 88, 77, 71, 66, 63, 58, 46, 42, 34, 29, 21, 17, 12, 8, 5],
};
const DATA_NAME: Record<string, string> = { random: 'ngẫu nhiên', asc: 'tăng dần', desc: 'giảm dần' };
const MODE_TITLE: Record<Mode, string> = {
  push: 'Min-heap · push rồi pop',
  topk: 'Top-K trên luồng dữ liệu',
  timer: 'Hàng đợi hẹn giờ (timer)',
};
const JOB_NAME = ['gửi lại email', 'huỷ đơn chưa trả', 'retry webhook', 'nhắc giỏ hàng', 'hết hạn phiên', 'báo cáo giờ', 'retry thanh toán', 'dọn file tạm'];
const PUSH_N = 8;
const POP_N = 3;

/* ---------------- Code ---------------- */

const MINHEAP: CodeFile['variants'] = {
  go: {
    file: 'minheap.go',
    source: `// minheap.go: min-heap trên slice; con của i ở 2i+1, 2i+2; cha ở (i-1)/2
type MinHeap[T cmp.Ordered] []T

func (h *MinHeap[T]) Push(x T) {
	a := append(*h, x) // đặt ở cuối mảng «push»
	i := len(a) - 1 «push»
	for i > 0 { «up»
		p := (i - 1) / 2 «up»
		if a[p] <= a[i] { // cha đã nhỏ hơn: đúng chỗ, dừng «upstop»
			break «upstop»
		}
		a[i], a[p] = a[p], a[i] // sift-up một tầng «upswap»
		i = p «upswap»
	}
	*h = a
}

func (h *MinHeap[T]) Pop() T { // gọi khi heap khác rỗng
	a := *h
	top, n := a[0], len(a)-1 // gốc luôn là phần tử nhỏ nhất «pop»
	a[0], a = a[n], a[:n] // đưa phần tử cuối lên gốc «last»
	for i := 0; ; { «down»
		m, l, r := i, 2*i+1, 2*i+2 «down»
		if l < n && a[l] < a[m] { m = l } «child»
		if r < n && a[r] < a[m] { m = r } «child»
		if m == i { // nhỏ hơn cả hai con: dừng «downstop»
			break «downstop»
		}
		a[i], a[m] = a[m], a[i] // sift-down một tầng «downswap»
		i = m «downswap»
	}
	*h = a
	return top «pop»
}
`,
  },
  node: {
    file: 'minheap.ts',
    source: `// minheap.ts: min-heap trên mảng; con của i ở 2i+1, 2i+2; cha ở (i-1)>>1
export class MinHeap<T> {
  private a: T[] = [];
  constructor(private less: (x: T, y: T) => boolean) {}
  get size() { return this.a.length; }
  peek(): T | undefined { return this.a[0]; } // O(1)

  push(x: T): void {
    const a = this.a;
    a.push(x); // đặt ở cuối mảng «push»
    let i = a.length - 1; «push»
    while (i > 0) { «up»
      const p = (i - 1) >> 1; «up»
      if (!this.less(a[i], a[p])) break; // cha đã nhỏ hơn: dừng «upstop»
      [a[i], a[p]] = [a[p], a[i]]; // sift-up một tầng «upswap»
      i = p; «upswap»
    }
  }

  pop(): T | undefined {
    const a = this.a;
    const top = a[0]; // gốc luôn là phần tử nhỏ nhất «pop»
    const last = a.pop(); «last»
    if (a.length === 0) return top; «last»
    a[0] = last!; // đưa phần tử cuối lên gốc «last»
    for (let i = 0; ; ) { «down»
      const l = 2 * i + 1, r = l + 1; «down»
      let m = i; «down»
      if (l < a.length && this.less(a[l], a[m])) m = l; «child»
      if (r < a.length && this.less(a[r], a[m])) m = r; «child»
      if (m === i) break; // nhỏ hơn cả hai con: dừng «downstop»
      [a[i], a[m]] = [a[m], a[i]]; // sift-down một tầng «downswap»
      i = m; «downswap»
    }
    return top; «pop»
  }
}
`,
  },
  java: {
    file: 'MinHeap.java',
    source: `// MinHeap.java: min-heap trên mảng; con của i ở 2i+1, 2i+2; cha ở (i-1)/2
public class MinHeap {
    private int[] a = new int[16];
    private int n;

    public void push(int x) {
        if (n == a.length) a = Arrays.copyOf(a, n * 2);
        a[n] = x; // đặt ở cuối mảng «push»
        int i = n++; «push»
        while (i > 0) { «up»
            int p = (i - 1) / 2; «up»
            if (a[p] <= a[i]) break; // cha đã nhỏ hơn: dừng «upstop»
            swap(i, p); // sift-up một tầng «upswap»
            i = p; «upswap»
        }
    }

    public int pop() { // gọi khi n > 0
        int top = a[0]; // gốc luôn là phần tử nhỏ nhất «pop»
        a[0] = a[--n]; // đưa phần tử cuối lên gốc «last»
        for (int i = 0; ; ) { «down»
            int l = 2 * i + 1, r = l + 1, m = i; «down»
            if (l < n && a[l] < a[m]) m = l; «child»
            if (r < n && a[r] < a[m]) m = r; «child»
            if (m == i) break; // nhỏ hơn cả hai con: dừng «downstop»
            swap(i, m); // sift-down một tầng «downswap»
            i = m; «downswap»
        }
        return top; «pop»
    }

    private void swap(int i, int j) { int t = a[i]; a[i] = a[j]; a[j] = t; }
}
`,
  },
  csharp: {
    file: 'MinHeap.cs',
    source: `// MinHeap.cs: min-heap trên List; con của i ở 2i+1, 2i+2; cha ở (i-1)/2
public sealed class MinHeap<T> where T : IComparable<T>
{
    private readonly List<T> _a = new();

    public void Push(T x)
    {
        _a.Add(x); // đặt ở cuối mảng «push»
        int i = _a.Count - 1; «push»
        while (i > 0) «up»
        {
            int p = (i - 1) / 2; «up»
            if (_a[p].CompareTo(_a[i]) <= 0) break; // cha đã nhỏ hơn: dừng «upstop»
            (_a[i], _a[p]) = (_a[p], _a[i]); // sift-up một tầng «upswap»
            i = p; «upswap»
        }
    }

    public T Pop() // gọi khi Count > 0
    {
        T top = _a[0]; // gốc luôn là phần tử nhỏ nhất «pop»
        int n = _a.Count - 1; «last»
        _a[0] = _a[n]; _a.RemoveAt(n); // đưa phần tử cuối lên gốc «last»
        for (int i = 0; ; ) «down»
        {
            int l = 2 * i + 1, r = l + 1, m = i; «down»
            if (l < n && _a[l].CompareTo(_a[m]) < 0) m = l; «child»
            if (r < n && _a[r].CompareTo(_a[m]) < 0) m = r; «child»
            if (m == i) break; // nhỏ hơn cả hai con: dừng «downstop»
            (_a[i], _a[m]) = (_a[m], _a[i]); // sift-down một tầng «downswap»
            i = m; «downswap»
        }
        return top; «pop»
    }
}
`,
  },
  rust: {
    file: 'minheap.rs',
    source: `// minheap.rs: min-heap trên Vec; con của i ở 2i+1, 2i+2; cha ở (i-1)/2
pub struct MinHeap<T: Ord> { a: Vec<T> }

impl<T: Ord> MinHeap<T> {
    pub fn push(&mut self, x: T) {
        self.a.push(x); // đặt ở cuối mảng «push»
        let mut i = self.a.len() - 1; «push»
        while i > 0 { «up»
            let p = (i - 1) / 2; «up»
            if self.a[p] <= self.a[i] { break; } // cha đã nhỏ hơn: dừng «upstop»
            self.a.swap(i, p); // sift-up một tầng «upswap»
            i = p; «upswap»
        }
    }

    pub fn pop(&mut self) -> Option<T> {
        let n = self.a.len().checked_sub(1)?; // heap rỗng → None «pop»
        self.a.swap(0, n); // phần tử cuối lên gốc, gốc xuống cuối «last»
        let top = self.a.pop(); // lấy gốc cũ ra: nhỏ nhất «pop»
        let mut i = 0; «down»
        loop { «down»
            let (l, r, mut m) = (2 * i + 1, 2 * i + 2, i); «down»
            if l < n && self.a[l] < self.a[m] { m = l; } «child»
            if r < n && self.a[r] < self.a[m] { m = r; } «child»
            if m == i { break; } // nhỏ hơn cả hai con: dừng «downstop»
            self.a.swap(i, m); // sift-down một tầng «downswap»
            i = m; «downswap»
        }
        top «pop»
    }
}
`,
  },
};

const TOPK: CodeFile['variants'] = {
  go: {
    file: 'topk.go',
    source: `// topk.go: top-K sản phẩm bán chạy bằng container/heap, duyệt luồng một lần
type Sale struct { ID string; Sold int }
type minBySold []Sale // container/heap cần đủ 5 hàm
func (h minBySold) Len() int           { return len(h) }
func (h minBySold) Less(i, j int) bool { return h[i].Sold < h[j].Sold } // min-heap
func (h minBySold) Swap(i, j int)      { h[i], h[j] = h[j], h[i] }
func (h *minBySold) Push(x any)        { *h = append(*h, x.(Sale)) }
func (h *minBySold) Pop() any          { o := *h; x := o[len(o)-1]; *h = o[:len(o)-1]; return x }

func TopK(sales iter.Seq[Sale], k int) []Sale { «sig»
	h := make(minBySold, 0, k) // bộ nhớ O(K), không phải O(n) «sig»
	for s := range sales { «loop»
		if h.Len() < k { «fill»
			heap.Push(&h, s) // chưa đủ K: cứ thêm «fill»
		} else if s.Sold > h[0].Sold { // lớn hơn đỉnh = nhỏ nhất trong top «cmp»
			h[0] = s       // thay đỉnh... «replace»
			heap.Fix(&h, 0) // ...rồi sift-down: O(log K) «replace»
		} // còn lại: bỏ qua sau 1 phép so sánh «skip»
	}
	out := make([]Sale, h.Len()) «result»
	for i := len(out) - 1; i >= 0; i-- { «result»
		out[i] = heap.Pop(&h).(Sale) // nhỏ nhất ra trước → điền từ cuối «result»
	}
	return out // giảm dần theo Sold «result»
}
`,
  },
  node: {
    file: 'topk.ts',
    source: `// topk.ts: top-K sản phẩm bán chạy, duyệt luồng một lần, chỉ giữ K phần tử
import { MinHeap } from "./minheap";
type Sale = { id: string; sold: number };

export function topK(sales: Iterable<Sale>, k: number): Sale[] { «sig»
  const h = new MinHeap<Sale>((x, y) => x.sold < y.sold); // bộ nhớ O(K) «sig»
  for (const s of sales) { «loop»
    if (h.size < k) { «fill»
      h.push(s); // chưa đủ K: cứ thêm «fill»
    } else if (s.sold > h.peek()!.sold) { // lớn hơn đỉnh = nhỏ nhất trong top «cmp»
      h.pop(); // bỏ đỉnh... «replace»
      h.push(s); // ...rồi thêm: 2 lần O(log K) «replace»
    } // còn lại: bỏ qua sau 1 phép so sánh «skip»
  }
  const out: Sale[] = []; «result»
  while (h.size) out.push(h.pop()!); // nhỏ → lớn «result»
  return out.reverse(); // bán chạy nhất đứng đầu «result»
}
`,
  },
  java: {
    file: 'TopK.java',
    source: `// TopK.java: top-K bằng PriorityQueue (mặc định là min-heap)
record Sale(String id, int sold) {}

static List<Sale> topK(Iterable<Sale> sales, int k) { «sig»
    var pq = new PriorityQueue<Sale>(k, Comparator.comparingInt(Sale::sold)); «sig»
    for (Sale s : sales) { «loop»
        if (pq.size() < k) { «fill»
            pq.offer(s); // chưa đủ K: cứ thêm «fill»
        } else if (s.sold() > pq.peek().sold()) { // lớn hơn đỉnh = nhỏ nhất trong top «cmp»
            pq.poll(); // bỏ đỉnh... «replace»
            pq.offer(s); // ...rồi thêm: 2 lần O(log K) «replace»
        } // còn lại: bỏ qua sau 1 phép so sánh «skip»
    }
    var out = new ArrayList<Sale>(pq); // thứ tự trong mảng heap KHÔNG được sắp «result»
    out.sort(Comparator.comparingInt(Sale::sold).reversed()); // chỉ sort K phần tử «result»
    return out; «result»
}
`,
  },
  csharp: {
    file: 'TopK.cs',
    source: `// TopK.cs: top-K bằng PriorityQueue<TElement, TPriority> (min-heap theo priority, .NET 7+)
record Sale(string Id, int Sold);

static List<Sale> TopK(IEnumerable<Sale> sales, int k) «sig»
{
    var pq = new PriorityQueue<Sale, int>(k); // bộ nhớ O(K) «sig»
    foreach (var s in sales) «loop»
    {
        if (pq.Count < k) «fill»
            pq.Enqueue(s, s.Sold); // chưa đủ K: cứ thêm «fill»
        else if (pq.TryPeek(out _, out var min) && s.Sold > min) // lớn hơn đỉnh «cmp»
            pq.DequeueEnqueue(s, s.Sold); // thay đỉnh: 1 lần sift-down «replace»
        // còn lại: bỏ qua sau 1 phép so sánh «skip»
    }
    var result = new List<Sale>(pq.Count); «result»
    while (pq.TryDequeue(out var x, out _)) result.Add(x); // nhỏ → lớn «result»
    result.Reverse(); // bán chạy nhất đứng đầu «result»
    return result; «result»
}
`,
  },
  rust: {
    file: 'topk.rs',
    source: `// topk.rs: BinaryHeap là max-heap; bọc Reverse để thành min-heap
use std::{cmp::Reverse, collections::BinaryHeap};

pub fn top_k(sales: impl IntoIterator<Item = (u32, String)>, k: usize) -> Vec<(u32, String)> { «sig»
    let mut h = BinaryHeap::with_capacity(k); // phần tử: Reverse((sold, id)) «sig»
    for s in sales { «loop»
        if h.len() < k { «fill»
            h.push(Reverse(s)); // chưa đủ K: cứ thêm «fill»
        } else if let Some(mut top) = h.peek_mut() { «cmp»
            if s.0 > top.0.0 { // lớn hơn đỉnh = nhỏ nhất trong top «cmp»
                *top = Reverse(s); // PeekMut tự sift-down khi top bị drop «replace»
            } // còn lại: bỏ qua sau 1 phép so sánh «skip»
        }
    }
    // tăng dần theo Reverse = giảm dần theo sold «result»
    h.into_sorted_vec().into_iter().map(|Reverse(s)| s).collect() «result»
}
`,
  },
};

const TIMERS: CodeFile['variants'] = {
  go: {
    file: 'timers.go',
    source: `// timers.go: hàng đợi hẹn giờ = min-heap theo thời điểm chạy At
type Job struct {
	ID       string
	At       time.Time
	Canceled atomic.Bool // huỷ kiểu "lười": chỉ đánh dấu
}
type byAt []*Job // Len/Less/Swap/Push/Pop như topk.go; Less: h[i].At.Before(h[j].At)

type Timers struct {
	mu   sync.Mutex
	h    byAt
	wake chan struct{} // buffer 1: báo có job mới
}

func (t *Timers) Add(j *Job) {
	t.mu.Lock()
	heap.Push(&t.h, j) // O(log n) «add»
	t.mu.Unlock()
	select { case t.wake <- struct{}{}: default: } // đánh thức để tính lại giờ ngủ «add»
}

func (t *Timers) Cancel(j *Job) { j.Canceled.Store(true) } // O(1), job vẫn nằm trong heap «cancel»

func (t *Timers) Run(ctx context.Context, fire func(*Job)) {
	for {
		t.mu.Lock()
		wait := time.Hour «peek»
		if len(t.h) > 0 { wait = time.Until(t.h[0].At) } // chỉ xem đỉnh: O(1) «peek»
		if len(t.h) > 0 && wait <= 0 { «fire»
			j := heap.Pop(&t.h).(*Job); t.mu.Unlock() // O(log n) «fire»
			if !j.Canceled.Load() { go fire(j) } // job đã huỷ: bỏ qua «skip»
			continue
		}
		t.mu.Unlock()
		select { // ngủ đúng tới timer gần nhất, không quét, không poll «sleep»
		case <-time.After(wait): «sleep»
		case <-t.wake: «sleep»
		case <-ctx.Done(): return
		}
	}
}
`,
  },
  node: {
    file: 'timers.ts',
    source: `// timers.ts: chỉ 1 setTimeout cho job gần nhất, mọi job khác nằm trong heap
import { MinHeap } from "./minheap";
type Job = { id: string; at: number; canceled?: boolean };

const h = new MinHeap<Job>((x, y) => x.at < y.at);
let timer: NodeJS.Timeout | undefined;

export function add(job: Job) {
  h.push(job); // O(log n) «add»
  arm(); // job mới có thể sớm hơn đỉnh cũ → hẹn lại «add»
}
export const cancel = (job: Job) => { job.canceled = true; }; // O(1), vẫn nằm trong heap «cancel»

function arm() {
  clearTimeout(timer);
  const top = h.peek(); // chỉ xem đỉnh: O(1) «peek»
  if (top) timer = setTimeout(tick, Math.max(0, top.at - Date.now())); // ngủ tới đúng giờ «sleep»
}

function tick() {
  while (h.size && h.peek()!.at <= Date.now()) { «fire»
    const job = h.pop()!; // O(log n) «fire»
    if (!job.canceled) run(job); // job đã huỷ: bỏ qua «skip»
  }
  arm(); «sleep»
}
`,
  },
  java: {
    file: 'DelayedJobs.java',
    source: `// DelayedJobs.java: DelayQueue = PriorityQueue (min-heap theo giờ chạy) + khoá + chờ
class Job implements Delayed {
    final String id; final long at; // epoch millis
    volatile boolean canceled; // huỷ kiểu "lười": chỉ đánh dấu
    Job(String id, long at) { this.id = id; this.at = at; }
    public long getDelay(TimeUnit u) { return u.convert(at - System.currentTimeMillis(), TimeUnit.MILLISECONDS); }
    public int compareTo(Delayed o) { return Long.compare(at, ((Job) o).at); }
}

final DelayQueue<Job> queue = new DelayQueue<>();

void add(Job j) { queue.put(j); } // O(log n); đánh thức worker nếu j thành đỉnh mới «add»
void cancel(Job j) { j.canceled = true; } // O(1); còn queue.remove(j) là O(n) «cancel»

void workerLoop() throws InterruptedException {
    while (true) {
        // take(): xem đỉnh (O(1)); chưa tới giờ thì ngủ đúng getDelay() rồi xem lại «peek,sleep»
        Job j = queue.take(); // tới giờ: lấy đỉnh ra, O(log n) «fire»
        if (j.canceled) continue; // job đã huỷ: bỏ qua «skip»
        executor.submit(() -> run(j)); «fire»
    }
}
`,
  },
  csharp: {
    file: 'Timers.cs',
    source: `// Timers.cs: hàng đợi hẹn giờ với PriorityQueue<Job, DateTimeOffset>
sealed class Job { public required string Id; public DateTimeOffset At; public volatile bool Canceled; }

sealed class Timers
{
    readonly PriorityQueue<Job, DateTimeOffset> _pq = new();
    readonly SemaphoreSlim _wake = new(0);
    readonly object _gate = new(); // PriorityQueue không thread-safe

    public void Add(Job j)
    {
        lock (_gate) _pq.Enqueue(j, j.At); // O(log n) «add»
        _wake.Release(); // đánh thức để tính lại giờ ngủ «add»
    }
    public void Cancel(Job j) => j.Canceled = true; // O(1), vẫn nằm trong heap «cancel»

    public async Task RunAsync(Func<Job, Task> fire, CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            Job? due = null; var wait = TimeSpan.FromHours(1);
            lock (_gate)
            {
                if (_pq.TryPeek(out _, out var at)) // chỉ xem đỉnh: O(1) «peek»
                {
                    if (at <= DateTimeOffset.UtcNow) due = _pq.Dequeue(); // tới giờ: O(log n) «fire»
                    else wait = at - DateTimeOffset.UtcNow; «peek»
                }
            }
            if (due is null) { await _wake.WaitAsync(wait, ct); continue; } // ngủ tới timer gần nhất «sleep»
            if (!due.Canceled) _ = fire(due); // job đã huỷ: bỏ qua «skip»
        }
    }
}
`,
  },
  rust: {
    file: 'timers.rs',
    source: `// timers.rs: BinaryHeap<Reverse<(Instant, id)>> = min-heap theo giờ chạy, chạy trên tokio
use tokio::time::{sleep_until, Instant};

struct Timers {
    heap: Mutex<BinaryHeap<Reverse<(Instant, u64)>>>,
    canceled: Mutex<HashSet<u64>>, // huỷ kiểu "lười": chỉ ghi nhớ id
    wake: Notify,
}

impl Timers {
    fn add(&self, id: u64, at: Instant) {
        self.heap.lock().unwrap().push(Reverse((at, id))); // O(log n) «add»
        self.wake.notify_one(); // đánh thức để tính lại giờ ngủ «add»
    }
    fn cancel(&self, id: u64) { self.canceled.lock().unwrap().insert(id); } // O(1) «cancel»

    async fn run(&self, fire: impl Fn(u64)) {
        loop {
            let next = self.heap.lock().unwrap().peek().map(|Reverse((at, _))| *at); // O(1) «peek»
            match next {
                Some(at) if at <= Instant::now() => { «fire»
                    let Reverse((_, id)) = self.heap.lock().unwrap().pop().unwrap(); // O(log n) «fire»
                    if !self.canceled.lock().unwrap().remove(&id) { fire(id); } // đã huỷ: bỏ qua «skip»
                }
                Some(at) => tokio::select! { _ = sleep_until(at) => {}, _ = self.wake.notified() => {} }, «sleep»
                None => self.wake.notified().await, «sleep»
            }
        }
    }
}
`,
  },
};

/* ---------------- Mô phỏng ---------------- */

const lg2 = (n: number) => Math.log2(Math.max(1, n));

function build(inputs: Record<string, unknown>) {
  const mode: Mode = inputs.mode === 'topk' || inputs.mode === 'timer' ? inputs.mode : 'push';
  const dataKey = String(inputs.data ?? 'random') in DATA ? String(inputs.data ?? 'random') : 'random';
  const vals = DATA[dataKey];
  const K = Math.max(3, Math.min(7, Number(inputs.k ?? 5) || 5));

  const r = recorder<S>({
    heap: [],
    hl: [],
    swap: [],
    path: [],
    chips: [],
    cur: null,
    out: [],
    cmp: 0,
    swaps: 0,
    now: 0,
    badge: 'heap rỗng',
    badgeTone: 'muted',
    formula: 'con của ô i: 2i+1 và 2i+2 · cha của ô i: ⌊(i−1)/2⌋',
    phase: 'intro',
  });
  const s = r.state;
  const less = (a: Item, b: Item) => a.v < b.v || (a.v === b.v && a.id < b.id);
  const swapAt = (i: number, j: number) => {
    const t = s.heap[i];
    s.heap[i] = s.heap[j];
    s.heap[j] = t;
    s.swaps++;
  };
  const clearMarks = () => {
    s.hl = [];
    s.swap = [];
    s.path = [];
  };
  /** sift-up liền một mạch; trả về số tầng đã leo. */
  const siftUpAll = (i: number) => {
    let up = 0;
    s.path = [i];
    while (i > 0) {
      const p = (i - 1) >> 1;
      s.cmp++;
      if (!less(s.heap[i], s.heap[p])) break;
      swapAt(i, p);
      i = p;
      up++;
      s.path.push(i);
    }
    return { up, at: i };
  };
  /** sift-down liền một mạch từ gốc; trả về số tầng đã xuống. */
  const siftDownAll = (i: number) => {
    let down = 0;
    s.path = [i];
    for (;;) {
      const n = s.heap.length;
      const l = 2 * i + 1;
      const rr = l + 1;
      let m = i;
      if (l < n) {
        s.cmp++;
        if (less(s.heap[l], s.heap[m])) m = l;
      }
      if (rr < n) {
        s.cmp++;
        if (less(s.heap[rr], s.heap[m])) m = rr;
      }
      if (m === i) break;
      swapAt(i, m);
      i = m;
      down++;
      s.path.push(i);
    }
    return { down, at: i };
  };
  const popRoot = (): Item => {
    const top = s.heap[0];
    const last = s.heap.pop()!;
    if (s.heap.length > 0) s.heap[0] = last;
    return top;
  };
  const chip = (id: string) => s.chips.find((c) => c.id === id)!;
  const arr = () => `[${s.heap.map((x) => x.v).join(', ')}]`;

  if (mode === 'push') buildPush();
  else if (mode === 'topk') buildTopK();
  else buildTimer();
  return r.frames;

  /* ---------- Chế độ 1: push / pop ---------- */
  function buildPush() {
    const input = vals.slice(0, PUSH_N);
    s.chips = input.map((v, k) => ({ id: `x${k}`, text: String(v), st: 'wait' as ChipState }));
    r.step({
      title: `Khởi đầu: heap rỗng, sẽ push ${PUSH_N} số rồi pop ${POP_N} lần`,
      note: (
        <>
          <p>
            <b>Min-heap</b> là một cây nhị phân với đúng <b>một lời hứa</b>: cha luôn nhỏ hơn hoặc bằng con. Hệ quả: phần tử nhỏ nhất luôn nằm ở
            gốc, đọc nó mất O(1). Heap <i>không</i> hứa gì về thứ tự giữa hai anh em hay giữa các nhánh.
          </p>
          <p>
            Cây được giữ <b>đầy đủ</b> (complete): lấp kín từng tầng từ trái sang phải. Nhờ vậy nó nằm gọn trong một mảng, không cần con
            trỏ: con của ô <code>i</code> ở <code>2i+1</code> và <code>2i+2</code>, cha ở <code>⌊(i−1)/2⌋</code>. Hình trên là cây, hàng ô bên
            dưới là đúng mảng đó trong RAM.
          </p>
          <p className="muted">Dữ liệu vào ({DATA_NAME[dataKey]}): {input.join(', ')}.</p>
        </>
      ),
      code: 'minheap:@push',
      log: log.app(`heap = [] · input = [${input.join(', ')}]`),
    });

    let firstSwap = true;
    let firstStopNote = true;
    input.forEach((v, k) => {
      const it: Item = { id: `x${k}`, v, tag: '' };
      s.heap.push(it);
      chip(it.id).st = 'in';
      s.cur = it.id;
      let i = s.heap.length - 1;
      clearMarks();
      s.path = [i];
      let willSwap = false;
      let pv = 0;
      if (i > 0) {
        const p = (i - 1) >> 1;
        pv = s.heap[p].v;
        s.cmp++;
        s.hl = [i, p];
        willSwap = less(s.heap[i], s.heap[p]);
        s.formula = `ô mới i = ${i} → cha = ⌊(${i}−1)/2⌋ = ${p} (giá trị ${pv})`;
      } else {
        s.hl = [0];
        s.formula = 'ô 0 là gốc, không có cha';
      }
      s.badge = willSwap ? `${v} < cha ${pv} → sẽ đổi` : i === 0 ? 'gốc mới' : `${v} ≥ cha ${pv} → đứng yên`;
      s.badgeTone = willSwap ? 'kernel' : 'ok';
      const notes: ReactNode[] = [];
      if (i === 0) {
        notes.push(
          <p key="a">
            Heap rỗng nên {v} vào ô [0] và thành gốc luôn, không cần so sánh. Mọi phần tử mới đều vào <b>ô trống đầu tiên ở cuối mảng</b>: đó
            là cách duy nhất giữ cây đầy đủ.
          </p>,
        );
      } else {
        notes.push(
          <p key="a">
            {v} vào cuối mảng, ô [{i}]. Cây vẫn đầy đủ, nhưng lời hứa "cha ≤ con" có thể vừa bị phá ở đúng một chỗ: giữa ô mới và cha của nó
            (ô [{(i - 1) >> 1}] = {pv}). Một phép so sánh: {v} {willSwap ? '<' : '≥'} {pv}.
          </p>,
        );
        notes.push(
          willSwap ? (
            <p key="b">Con nhỏ hơn cha nên phải <b>sift-up</b>: đổi chỗ với cha, rồi so tiếp với cha mới.</p>
          ) : (
            <p key="b">
              Cha đã nhỏ hơn: lời hứa còn nguyên, xong. {firstStopNote && 'Lần push này chỉ tốn 1 phép so sánh, 0 lần đổi chỗ.'}
            </p>
          ),
        );
        if (!willSwap) firstStopNote = false;
      }
      r.step({
        title: `push(${v}): đặt vào cuối mảng, ô [${i}]`,
        note: <>{notes}</>,
        code: willSwap || i === 0 ? 'minheap:@push,@up' : 'minheap:@push,@up,@upstop',
        log: log.app(`push ${v} → a[${i}]${i > 0 ? `, so với cha a[${(i - 1) >> 1}]=${pv}` : ''}`),
      });

      while (willSwap) {
        const p = (i - 1) >> 1;
        swapAt(i, p);
        s.swap = [i, p];
        i = p;
        s.path.push(i);
        let nextPv = 0;
        let reason: 'root' | 'parent' | 'swap' = 'root';
        if (i > 0) {
          const pp = (i - 1) >> 1;
          nextPv = s.heap[pp].v;
          s.cmp++;
          s.hl = [i, pp];
          willSwap = less(s.heap[i], s.heap[pp]);
          reason = willSwap ? 'swap' : 'parent';
          s.formula = `${v} giờ ở ô ${i} → cha = ⌊(${i}−1)/2⌋ = ${pp} (giá trị ${nextPv})`;
        } else {
          willSwap = false;
          s.hl = [0];
          s.formula = `${v} lên tới ô 0: thành gốc mới, phần tử nhỏ nhất`;
        }
        s.badge = reason === 'root' ? `${v} thành gốc` : reason === 'swap' ? `${v} < ${nextPv} → đổi tiếp` : `${v} ≥ ${nextPv} → dừng`;
        s.badgeTone = reason === 'swap' ? 'kernel' : 'ok';
        r.step({
          title: `sift-up: đổi ${v} với cha, lên ô [${i}]`,
          note: (
            <>
              <p>
                Đổi chỗ ô [{s.swap[0]}] ↔ ô [{i}]. {firstSwap && 'Trong mảng đây chỉ là hoán đổi hai phần tử, không cấp phát gì, không dịch cả mảng. '}
                {reason === 'root' && `${v} đã lên tới gốc: giờ nó là phần tử nhỏ nhất của cả heap.`}
                {reason === 'swap' && `So tiếp với cha mới ${nextPv}: ${v} vẫn nhỏ hơn, còn phải leo tiếp.`}
                {reason === 'parent' && `So với cha mới ${nextPv}: ${v} ≥ ${nextPv}, dừng. Lời hứa "cha ≤ con" đã được khôi phục.`}
              </p>
              {firstSwap && (
                <p className="muted">
                  Mỗi lần đổi leo lên một tầng, mà cây n phần tử chỉ cao ⌊log₂ n⌋ tầng. Vì vậy push tốn tối đa khoảng log₂ n phép so sánh: 1
                  triệu phần tử chỉ 20 tầng.
                </p>
              )}
            </>
          ),
          code: willSwap || reason === 'root' ? 'minheap:@upswap' : 'minheap:@upswap,@upstop',
          log: log.os(`swap a[${s.swap[0]}] ↔ a[${s.swap[1]}] → ${arr()}`),
        });
        firstSwap = false;
      }
      s.cur = null;
    });

    // Heap không phải mảng đã sắp xếp
    clearMarks();
    s.phase = 'notsorted';
    const h = s.heap;
    let pair: [number, number] | null = null;
    for (let a = 1; a < h.length && !pair; a++) for (let b = a + 1; b < h.length; b++) if (h[a].v > h[b].v) {
      pair = [a, b];
      break;
    }
    s.hl = pair ? [...pair] : [];
    s.badge = pair ? 'mảng KHÔNG sắp xếp' : 'sắp xếp chỉ là tình cờ';
    s.badgeTone = 'danger';
    s.formula = pair ? `a[${pair[0]}] = ${h[pair[0]].v} > a[${pair[1]}] = ${h[pair[1]].v}, vẫn là heap hợp lệ` : 'dữ liệu tăng dần nên mảng tình cờ có thứ tự';
    r.step({
      title: `Đã push ${PUSH_N} số: heap ≠ mảng đã sắp xếp`,
      note: (
        <>
          <p>
            Mảng bây giờ là <code>{arr()}</code>.{' '}
            {pair
              ? `Ô [${pair[0]}] = ${h[pair[0]].v} lớn hơn ô [${pair[1]}] = ${h[pair[1]].v} mà vẫn hợp lệ, vì hai ô này không phải cha–con.`
              : 'Dữ liệu vào đã tăng dần nên không lần nào phải đổi chỗ và mảng tình cờ có thứ tự. Đổi dữ liệu sang "ngẫu nhiên" sẽ thấy ngay điều này không đúng nói chung.'}{' '}
            Heap chỉ đảm bảo <b>đỉnh</b> là nhỏ nhất.
          </p>
          <p>
            Hệ quả hay bị quên: muốn tìm một giá trị bất kỳ (ví dụ "63 có trong heap không?") phải duyệt cả mảng, <b>O(n)</b>. Heap giỏi
            đúng một câu hỏi: <i>phần tử nhỏ nhất là gì</i>. Cần tra cứu hay duyệt theo thứ tự thì dùng hash map hoặc cây cân bằng.
          </p>
          <p className="muted">
            Tổng chi phí {PUSH_N} lần push: {s.cmp} phép so sánh, {s.swaps} lần đổi chỗ (dữ liệu {DATA_NAME[dataKey]}).
          </p>
        </>
      ),
      code: 'minheap:@push',
      log: log.app(`heap = ${arr()} · so sánh=${s.cmp}, đổi=${s.swaps}`),
    });

    // Pop
    let firstPop = true;
    for (let t = 0; t < POP_N && s.heap.length; t++) {
      clearMarks();
      s.phase = 'run';
      const lastV = s.heap[s.heap.length - 1].v;
      const top = popRoot();
      s.out.push(top);
      let i = 0;
      s.path = [0];
      const pick = () => {
        const n = s.heap.length;
        const l = 2 * i + 1;
        const rr = l + 1;
        let m = i;
        const kids: number[] = [];
        if (l < n) {
          s.cmp++;
          kids.push(l);
          if (less(s.heap[l], s.heap[m])) m = l;
        }
        if (rr < n) {
          s.cmp++;
          kids.push(rr);
          if (less(s.heap[rr], s.heap[m])) m = rr;
        }
        s.hl = [i, ...kids];
        return { m, kids };
      };
      let { m, kids } = pick();
      const kidText = () => kids.map((c) => `${s.heap[c].v}`).join(' và ');
      s.formula = kids.length ? `ô ${i} → con ở ${kids.join(', ')} (giá trị ${kidText()})` : 'gốc không có con';
      s.badge = m !== i ? `${lastV} > con nhỏ nhất → sẽ đổi` : 'đã đúng chỗ';
      s.badgeTone = m !== i ? 'kernel' : 'ok';
      r.step({
        title: `pop(): lấy gốc ${top.v} ra, đưa ${lastV} từ cuối lên gốc`,
        note: (
          <>
            <p>
              Gốc {top.v} là phần tử nhỏ nhất, trả nó cho người gọi. Lỗ hổng ở gốc được lấp bằng <b>phần tử cuối mảng</b> ({lastV}): mảng ngắn
              đi 1 và cây vẫn đầy đủ.{' '}
              {firstPop && 'Đừng dịch cả mảng sang trái: vừa tốn O(n), vừa làm rối hết quan hệ cha–con.'}
            </p>
            <p>
              Nhưng {lastV} vốn ở tầng đáy nên thường lớn, đặt lên gốc là phá lời hứa. Phải <b>sift-down</b>: so với cả hai con (
              {kids.length} phép so sánh), đổi với <b>con nhỏ hơn</b>.{' '}
              {kids.length ? (m !== i ? `Con nhỏ nhất là ${s.heap[m].v} < ${lastV}, sẽ đổi.` : `${lastV} đã nhỏ hơn các con, xong.`) : ''}
            </p>
          </>
        ),
        code: m !== i ? 'minheap:@pop,@last,@down,@child' : 'minheap:@pop,@last,@child,@downstop',
        log: log.app(`pop → ${top.v} · a[0] = ${lastV} · ${arr()}`),
      });
      firstPop = false;
      while (m !== i) {
        const from = i;
        swapAt(i, m);
        s.swap = [from, m];
        i = m;
        s.path.push(i);
        const prevChild = s.heap[from].v;
        ({ m, kids } = pick());
        s.formula = kids.length ? `${lastV} giờ ở ô ${i} → con ở ${kids.join(', ')} (giá trị ${kidText()})` : `${lastV} xuống tới lá ô ${i}: không còn con`;
        s.badge = m !== i ? `vẫn lớn hơn con → đổi tiếp` : 'dừng';
        s.badgeTone = m !== i ? 'kernel' : 'ok';
        r.step({
          title: `sift-down: đổi ${lastV} với con nhỏ hơn (${prevChild}), xuống ô [${i}]`,
          note: (
            <p>
              Đổi với con <b>nhỏ hơn</b> chứ không phải con bất kỳ: {prevChild} lên làm cha thì nó phải ≤ cả đứa em còn lại.{' '}
              {kids.length === 0
                ? `${lastV} đã xuống tới lá, không còn con để so: dừng.`
                : m !== i
                  ? `Ở tầng mới, con nhỏ nhất là ${s.heap[m].v} vẫn nhỏ hơn ${lastV}: xuống tiếp.`
                  : `Ở tầng mới, ${lastV} đã nhỏ hơn các con (${kidText()}): dừng.`}
            </p>
          ),
          code: m !== i ? 'minheap:@child,@downswap' : 'minheap:@downswap,@downstop',
          log: log.os(`swap a[${from}] ↔ a[${i}] → ${arr()}`),
        });
      }
    }

    clearMarks();
    s.phase = 'done';
    s.badge = `${s.cmp} so sánh tổng cộng`;
    s.badgeTone = 'app';
    s.formula = 'push O(log n) · peek O(1) · pop O(log n) · tìm x O(n)';
    r.step({
      title: `Tổng kết: lấy ra ${s.out.map((x) => x.v).join(', ')}, luôn đúng thứ tự tăng`,
      note: (
        <>
          <p>
            Ba lần pop trả về {s.out.map((x) => x.v).join(' → ')}: luôn là nhỏ nhất còn lại. Tổng {s.cmp} phép so sánh, {s.swaps} lần đổi chỗ
            cho {PUSH_N} push + {POP_N} pop. Sắp xếp cả mảng rồi lấy đầu cũng ra kết quả, nhưng mỗi lần có phần tử mới lại phải giữ mảng có
            thứ tự, tốn O(n) cho mỗi lần chèn.
          </p>
          <p>
            Thử đổi <b>Dữ liệu</b>: "giảm dần" là ca xấu nhất cho push (mỗi số mới đều nhỏ nhất, leo tới gốc), "tăng dần" là ca tốt nhất (0
            lần đổi). Rồi đổi <b>Chế độ</b> sang "Top-K" để xem heap giải bài toán thật.
          </p>
        </>
      ),
      code: 'minheap:@pop',
      log: log.ok(`out = [${s.out.map((x) => x.v).join(', ')}] · so sánh=${s.cmp}, đổi chỗ=${s.swaps}`),
    });
  }

  /* ---------- Chế độ 2: top-K ---------- */
  function buildTopK() {
    const stream: Item[] = vals.map((v, k) => ({ id: `p${k}`, v, tag: `P${String(k + 1).padStart(2, '0')}` }));
    s.chips = stream.map((it) => ({ id: it.id, text: `${it.tag}·${it.v}`, st: 'wait' as ChipState }));
    s.formula = `giữ K = ${K} phần tử lớn nhất trong một min-heap; đỉnh = ngưỡng để lọt top`;
    r.step({
      title: `Top-${K} sản phẩm bán chạy từ luồng ${stream.length} bản ghi`,
      note: (
        <>
          <p>
            Endpoint <code>GET /products/top?k={K}</code>: luồng bên phải là (mã sản phẩm, số đã bán) đọc lần lượt từ DB hoặc từ Kafka. Ở đây
            có {stream.length} bản ghi cho dễ nhìn; thực tế là cả triệu.
          </p>
          <p>
            Cách ngây thơ: nạp hết vào RAM, sắp xếp giảm dần, lấy {K} đầu. Tốn O(n log n) và <b>giữ cả n phần tử</b> trong bộ nhớ. Cách dùng
            heap: chỉ giữ <b>{K} phần tử lớn nhất từng thấy</b> trong một <b>min-heap</b>. Nghe ngược nhưng đúng: đỉnh của min-heap là phần
            tử <i>yếu nhất</i> trong top, chính là ngưỡng mà phần tử mới phải vượt.
          </p>
        </>
      ),
      code: 'topk:@sig',
      log: log.app(`topK(stream, k=${K}) · heap dung lượng ${K}`),
    });

    let firstSkip = true;
    let firstReplace = true;
    for (const it of stream) {
      clearMarks();
      s.cur = it.id;
      const c = chip(it.id);
      if (s.heap.length < K) {
        s.heap.push({ ...it });
        const { up, at } = siftUpAll(s.heap.length - 1);
        c.st = 'in';
        s.hl = [at];
        s.badge = up ? `push, leo ${up} tầng` : 'push, đứng yên';
        s.badgeTone = 'app';
        s.formula = `heap có ${s.heap.length}/${K} phần tử; đỉnh hiện tại = ${s.heap[0].v}`;
        r.step({
          title: `${it.tag} (${it.v}): heap chưa đủ ${K}, cứ push`,
          note: (
            <p>
              Mới có {s.heap.length - 1}/{K} phần tử nên ai đến cũng được vào, không cần so với ngưỡng. Push vào cuối rồi sift-up
              {up ? ` (leo ${up} tầng)` : ' (cha đã nhỏ hơn, đứng yên)'}. Đỉnh hiện là {s.heap[0].v}: nhỏ nhất trong những gì đang giữ.
            </p>
          ),
          code: 'topk:@loop,@fill',
          log: log.app(`${it.tag}=${it.v} → push · size=${s.heap.length}`),
        });
        continue;
      }
      const top = s.heap[0];
      s.cmp++;
      if (it.v > top.v) {
        chip(top.id).st = 'out';
        s.heap[0] = { ...it };
        const { down, at } = siftDownAll(0);
        c.st = 'in';
        s.hl = [at];
        s.badge = `thay đỉnh ${top.v}, sift-down ${down} tầng`;
        s.badgeTone = 'kernel';
        s.formula = `${it.v} > đỉnh ${top.v} → ${top.tag} rời top; đỉnh mới = ${s.heap[0].v}`;
        r.step({
          title: `${it.tag} (${it.v}) > đỉnh ${top.v}: thay đỉnh`,
          note: (
            <>
              <p>
                {it.v} lớn hơn đỉnh {top.v}, tức là lớn hơn ít nhất một phần tử trong top. Kẻ yếu nhất ({top.tag}) bị đẩy ra, {it.v} thế vào
                ngay ô [0] rồi sift-down {down} tầng. Kích thước heap vẫn là {K}: bộ nhớ không bao giờ tăng.
              </p>
              {firstReplace && (
                <p className="muted">
                  Go <code>heap.Fix</code>, C# <code>DequeueEnqueue</code>, Rust <code>PeekMut</code> làm đúng một lần sift-down như hình.
                  Java/Node viết <code>poll()</code> rồi <code>offer()</code>: hai lần O(log K), vẫn rẻ.
                </p>
              )}
            </>
          ),
          code: 'topk:@cmp,@replace',
          log: log.os(`${it.tag}=${it.v} > top ${top.v} → replace · new top=${s.heap[0].v}`),
        });
        firstReplace = false;
      } else {
        c.st = 'skip';
        s.hl = [0];
        s.badge = `${it.v} ≤ ${top.v} → bỏ qua`;
        s.badgeTone = 'muted';
        s.formula = `${it.v} ≤ đỉnh ${top.v}: không thể lọt top ${K}`;
        r.step({
          title: `${it.tag} (${it.v}) ≤ đỉnh ${top.v}: bỏ qua`,
          note: (
            <>
              <p>
                Đã có {K} phần tử đều ≥ {top.v}, nên {it.v} không thể nằm trong top {K}. Bỏ qua sau đúng <b>1 phép so sánh</b>, không đụng
                tới heap, không tốn thêm byte nào.
              </p>
              {firstSkip && (
                <p className="muted">
                  Đây là lý do top-K bằng heap rất nhanh trên dữ liệu thật: càng về sau ngưỡng càng cao, phần lớn bản ghi rơi vào nhánh này.
                </p>
              )}
            </>
          ),
          code: 'topk:@cmp,@skip',
          log: log.app(`${it.tag}=${it.v} ≤ top ${top.v} → skip`),
        });
        firstSkip = false;
      }
    }

    // Kết quả
    clearMarks();
    s.cur = null;
    s.phase = 'result';
    const sorted = [...s.heap].sort((a, b) => b.v - a.v);
    const heapOrder = arr();
    s.out = sorted;
    s.heap = [];
    s.badge = `top ${K} đã sắp xếp`;
    s.badgeTone = 'ok';
    s.formula = `pop ${K} lần ra thứ tự tăng, đảo lại thành giảm dần`;
    const replaced = s.chips.filter((x) => x.st === 'out').length;
    const skipped = s.chips.filter((x) => x.st === 'skip').length;
    r.step({
      title: `Hết luồng: pop ${K} lần → ${sorted.map((x) => x.v).join(', ')}`,
      note: (
        <>
          <p>
            Mảng heap lúc hết luồng là <code>{heapOrder}</code>: đúng là top {K} nhưng <b>chưa sắp xếp</b>. Pop {K} lần cho ra nhỏ → lớn, đảo
            lại là bảng xếp hạng. Chi phí chỉ K log K, không đáng kể.
          </p>
          <p>
            Trên {stream.length} bản ghi: {K} lần push, {replaced} lần thay đỉnh, {skipped} lần bỏ qua ngay. Tổng {s.cmp} phép so sánh trong
            lúc duyệt luồng.
          </p>
        </>
      ),
      code: 'topk:@result',
      log: log.ok(`top${K} = [${sorted.map((x) => `${x.tag}:${x.v}`).join(', ')}]`),
    });

    s.phase = 'compare';
    s.badge = 'so với sắp xếp toàn bộ';
    s.badgeTone = 'app';
    s.formula = `1 triệu bản ghi, K = 10: heap ≈ 1,0 triệu so sánh · sort ≈ 20 triệu`;
    r.step({
      title: 'Phóng lên 1 triệu bản ghi: heap K so với sort toàn bộ',
      note: (
        <>
          <p>
            Với n = 1.000.000, K = 10. Sort toàn bộ: n·log₂n ≈ <b>20 triệu</b> phép so sánh và phải giữ cả 1 triệu bản ghi trong RAM (cỡ
            vài chục MB với object). Heap: mỗi bản ghi tốn 1 phép so sánh với đỉnh; dữ liệu thứ tự ngẫu nhiên chỉ phải thay đỉnh khoảng
            K·ln(n/K) ≈ 115 lần, nên tổng ≈ <b>1,0 triệu</b> so sánh và bộ nhớ chỉ <b>10 phần tử</b>.
          </p>
          <p>
            Ca xấu nhất là dữ liệu tăng dần: lần nào cũng thay đỉnh, ≈ n·(1 + 2·log₂K) ≈ 7,6 triệu, vẫn ít hơn sort. Lợi thế lớn hơn là bộ
            nhớ: heap chạy được trên luồng vô hạn (Kafka) hay file 50 GB không vừa RAM.
          </p>
        </>
      ),
      code: 'topk:@sig',
      log: log.app('n=1e6, K=10: heap ~1.0M cmp, 10 phần tử · sort ~20M cmp, 1e6 phần tử'),
    });

    s.phase = 'done';
    s.badge = 'xong';
    s.formula = `top-K: O(n log K) thời gian, O(K) bộ nhớ, duyệt dữ liệu đúng 1 lần`;
    r.step({
      title: 'Tổng kết: min-heap kích thước K để lấy K lớn nhất',
      note: (
        <>
          <p>
            Quy tắc dễ nhầm: muốn <b>K lớn nhất</b> thì dùng <b>min-heap</b> (đỉnh = kẻ yếu nhất trong top, để loại); muốn K nhỏ nhất thì
            ngược lại, max-heap. Dùng nhầm chiều là lỗi kinh điển: heap sẽ đuổi nhầm phần tử mạnh nhất.
          </p>
          <p>
            Thử đổi <b>Dữ liệu</b>: "giảm dần" thì sau {K} phần tử đầu mọi bản ghi đều bị bỏ qua; "tăng dần" thì lần nào cũng thay đỉnh. Đổi{' '}
            <b>K</b> để thấy ngưỡng thay đổi thế nào, rồi thử chế độ "Hàng đợi hẹn giờ".
          </p>
        </>
      ),
      code: 'topk:@cmp',
      log: log.ok(`so sánh=${s.cmp} cho n=${stream.length}, K=${K}`),
    });
  }

  /* ---------- Chế độ 3: hàng đợi hẹn giờ ---------- */
  function buildTimer() {
    const delays = vals.slice(0, 8);
    const jobs = delays.map((d, k) => ({ id: `j${k}`, tag: `J${k + 1}`, d }));
    s.chips = jobs.map((j) => ({ id: j.id, text: `${j.tag} +${j.d}s`, st: 'wait' as ChipState }));
    s.formula = 'mỗi job có thời điểm chạy at = now + delay; đỉnh heap = job sớm nhất';
    r.step({
      title: 'Hàng đợi hẹn giờ: job nào tới giờ trước thì chạy trước',
      note: (
        <>
          <p>
            Backend đầy việc "làm sau": gửi lại email sau 30 s, huỷ đơn chưa thanh toán sau 15 phút, retry webhook với backoff. Mỗi việc có
            một thời điểm <code>at</code>. Câu hỏi duy nhất bộ hẹn giờ cần trả lời nhanh: <i>việc nào tới giờ sớm nhất?</i>
          </p>
          <p>
            Đó đúng là việc của min-heap theo <code>at</code>: thêm O(log n), xem việc sớm nhất O(1). Go runtime, libuv (Node.js),{' '}
            <code>ScheduledThreadPoolExecutor</code> của Java đều giữ timer trong heap.
          </p>
        </>
      ),
      code: 'timers:@add',
      log: log.app('timers: heap rỗng, now=0s'),
    });

    const addJob = (k: number, intro: boolean) => {
      const j = jobs[k];
      clearMarks();
      const it: Item = { id: j.id, v: s.now + j.d, tag: j.tag };
      s.heap.push(it);
      const { up, at } = siftUpAll(s.heap.length - 1);
      chip(j.id).st = 'in';
      s.cur = j.id;
      s.hl = [at];
      s.badge = `add ${j.tag} @${it.v}s, leo ${up} tầng`;
      s.badgeTone = 'app';
      s.formula = `${j.tag}: at = now + ${j.d} = ${it.v}s · đỉnh = ${s.heap[0].tag} @${s.heap[0].v}s`;
      r.step({
        title: `add(${j.tag} "${JOB_NAME[k]}"): chạy lúc ${it.v}s`,
        note: (
          <p>
            {intro ? `Lúc ${s.now}s` : `Đang xử lý ở ${s.now}s thì`} hẹn "{JOB_NAME[k]}" sau {j.d}s, tức at = {it.v}s. Push vào heap theo{' '}
            <code>at</code>, sift-up {up} tầng.{' '}
            {at === 0 ? `Nó thành đỉnh mới: phải đánh thức vòng lặp để tính lại giờ ngủ, nếu không nó vẫn ngủ theo hạn cũ và ${j.tag} bị trễ.` : `Đỉnh vẫn là ${s.heap[0].tag} (${s.heap[0].v}s), vòng lặp không cần đổi giờ ngủ.`}
          </p>
        ),
        code: 'timers:@add',
        log: log.app(`add ${j.tag} at=${it.v}s → heap ${arr()}`),
      });
    };

    for (let k = 0; k < 6; k++) addJob(k, true);

    // Huỷ J2 kiểu lười
    clearMarks();
    const victim = s.heap.find((x) => x.id === 'j1')!;
    victim.dead = true;
    chip('j1').st = 'dead';
    s.cur = 'j1';
    s.hl = [s.heap.indexOf(victim)];
    s.badge = 'huỷ J2: chỉ đánh dấu';
    s.badgeTone = 'muted';
    s.formula = `J2 vẫn nằm ở ô ${s.heap.indexOf(victim)}; tìm nó trong heap sẽ là O(n)`;
    r.step({
      title: 'Khách vừa thanh toán: huỷ J2 "huỷ đơn chưa trả"',
      note: (
        <>
          <p>
            J2 không còn cần nữa. Muốn xoá thật khỏi heap phải <b>tìm</b> nó trước, mà heap không có thứ tự để tìm nhanh: O(n). Cách phổ biến
            là <b>huỷ lười</b>: chỉ đặt cờ <code>canceled</code>, O(1); khi J2 nổi lên đỉnh thì bỏ qua.
          </p>
          <p className="muted">
            Cách khác: mỗi job nhớ chỉ số của mình trong mảng (Go <code>heap.Remove(h, i)</code>, Java ScheduledThreadPoolExecutor với{' '}
            <code>setRemoveOnCancelPolicy(true)</code>) để xoá trong O(log n). Huỷ lười rẻ hơn nhưng job đã huỷ vẫn chiếm bộ nhớ tới hạn.
          </p>
        </>
      ),
      code: 'timers:@cancel',
      log: log.warn(`cancel J2 → canceled=true (vẫn trong heap)`),
    });

    // Ngủ tới đỉnh
    clearMarks();
    s.cur = null;
    s.hl = [0];
    const first = s.heap[0];
    s.badge = `ngủ ${first.v - s.now}s tới ${first.tag}`;
    s.badgeTone = 'net';
    s.formula = `peek: đỉnh = ${first.tag} @${first.v}s → sleep(${first.v - s.now}s)`;
    r.step({
      title: `Vòng lặp xem đỉnh rồi ngủ đúng ${first.v - s.now}s`,
      note: (
        <>
          <p>
            Vòng lặp chỉ <b>xem đỉnh</b> (O(1)): việc sớm nhất là {first.tag} lúc {first.v}s, vậy ngủ đúng {first.v - s.now}s. Không quét cả
            danh sách mỗi giây, không poll: {s.heap.length} job hay 1 triệu job thì chi phí chờ vẫn bằng 0.
          </p>
          <p className="muted">
            Nếu có job mới sớm hơn {first.tag} được thêm trong lúc ngủ, <code>add</code> đánh thức vòng lặp để nó xem lại đỉnh.
          </p>
        </>
      ),
      code: 'timers:@peek,@sleep',
      log: log.os(`sleep ${first.v - s.now}s (until ${first.v}s)`),
    });

    let fired = 0;
    let addedLater = false;
    let firstFire = true;
    while (s.heap.length) {
      clearMarks();
      const top = s.heap[0];
      const slept = top.v - s.now;
      s.now = top.v;
      popRoot();
      s.out.push(top);
      const { down } = s.heap.length ? siftDownAll(0) : { down: 0 };
      s.hl = s.heap.length ? [0] : [];
      s.cur = top.id;
      const next = s.heap[0];
      if (top.dead) {
        chip(top.id).st = 'dead';
        s.badge = `${top.tag} đã huỷ → bỏ qua`;
        s.badgeTone = 'muted';
        s.formula = next ? `đỉnh mới = ${next.tag} @${next.v}s` : 'heap rỗng';
        r.step({
          title: `${s.now}s: ${top.tag} nổi lên đỉnh nhưng đã huỷ → bỏ qua`,
          note: (
            <p>
              {top.tag} tới giờ, được pop ra như mọi job (O(log n)), nhưng cờ <code>canceled</code> bật nên không chạy. Đây là cái giá của huỷ
              lười: vẫn tốn một lần pop, và nếu huỷ hàng triệu job hẹn 24 giờ thì chúng nằm chiếm RAM suốt 24 giờ.
            </p>
          ),
          code: 'timers:@fire,@skip',
          log: log.warn(`${s.now}s: pop ${top.tag} → canceled, skip`),
        });
      } else {
        fired++;
        chip(top.id).st = 'fired';
        s.badge = `${s.now}s: chạy ${top.tag}`;
        s.badgeTone = 'ok';
        s.formula = next ? `pop + sift-down ${down} tầng · đỉnh mới = ${next.tag} @${next.v}s → ngủ ${next.v - s.now}s` : 'heap rỗng: ngủ tới khi có job mới';
        const k = Number(top.id.slice(1));
        r.step({
          title: `${s.now}s: ${top.tag} "${JOB_NAME[k]}" tới giờ → chạy`,
          note: (
            <>
              <p>
                {slept > 0 ? `Ngủ ${slept}s, thức dậy đúng lúc ${s.now}s.` : `Vẫn ở ${s.now}s.`} Đỉnh {top.tag} đã tới hạn: pop (sift-down {down}{' '}
                tầng) rồi giao cho worker chạy.{' '}
                {next ? `Đỉnh mới là ${next.tag} lúc ${next.v}s${next.v === s.now ? ', cũng tới hạn: pop tiếp ngay.' : `, ngủ tiếp ${next.v - s.now}s.`}` : 'Heap rỗng: ngủ tới khi có job mới.'}
              </p>
              {firstFire && (
                <p className="muted">
                  Job được chạy theo thứ tự thời gian dù được thêm theo thứ tự lộn xộn: đó chính là "sắp xếp dần dần", mỗi lần chỉ trả giá
                  O(log n) cho đúng một phần tử.
                </p>
              )}
            </>
          ),
          code: 'timers:@fire',
          log: log.ok(`${s.now}s: fire ${top.tag} (${JOB_NAME[k]})`),
        });
        firstFire = false;
      }
      if (fired === 2 && !addedLater) {
        addedLater = true;
        addJob(6, false);
        addJob(7, false);
      }
    }

    clearMarks();
    s.cur = null;
    s.phase = 'done';
    s.badge = `${s.out.length} job, ${s.cmp} so sánh`;
    s.badgeTone = 'app';
    s.formula = 'add O(log n) · peek O(1) · pop O(log n) · huỷ lười O(1)';
    r.step({
      title: `Tổng kết: ${fired} job chạy đúng giờ, 1 job huỷ`,
      note: (
        <>
          <p>
            Thứ tự chạy: {s.out.map((x) => `${x.tag}@${x.v}s${x.dead ? ' (huỷ)' : ''}`).join(' → ')}. Tổng {s.cmp} phép so sánh cho 8 lần add
            và 8 lần pop. Bộ hẹn giờ không bao giờ phải nhìn quá đỉnh heap.
          </p>
          <p>
            Thử đổi <b>Dữ liệu</b> (thứ tự delay khi thêm): "giảm dần" bắt job mới nào cũng leo lên đỉnh và đánh thức vòng lặp. Khi có hàng
            triệu timer với hạn gần nhau (timeout kết nối), hệ thống lớn dùng thêm <b>timing wheel</b> để add/huỷ O(1).
          </p>
        </>
      ),
      code: 'timers:@peek',
      log: log.ok(`fired=${fired}, canceled=1, cmp=${s.cmp}`),
    });
  }
}

/* ---------------- Hiển thị ---------------- */

const TX0 = 24;
const TW = 560;
const TY0 = 96;
const TDY = 60;
const R = 19;
const AX0 = 24;
const AW = 50;
const AG = 6;
const AY = 334;
const AH = 42;

function tpos(i: number): [number, number] {
  const d = Math.floor(Math.log2(i + 1));
  const j = i - (2 ** d - 1);
  return [TX0 + (TW * (2 * j + 1)) / 2 ** (d + 1), TY0 + d * TDY];
}
const apos = (i: number) => AX0 + i * (AW + AG);

const CHIP_TONE: Record<ChipState, Tone> = { wait: 'muted', in: 'app', skip: 'muted', out: 'danger', fired: 'ok', dead: 'muted' };

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const mode: Mode = inputs.mode === 'topk' || inputs.mode === 'timer' ? (inputs.mode as Mode) : 'push';
  const K = Math.max(3, Math.min(7, Number(inputs.k ?? 5) || 5));
  const slots = mode === 'topk' ? K : PUSH_N;
  const idx: Record<string, number> = {};
  s.heap.forEach((it, i) => (idx[it.id] = i));
  const n = s.heap.length;

  // Vị trí node: trong heap → trên cây; đã ra → ô kết quả bên phải
  const outR = 15;
  const outStep = mode === 'topk' ? 44 : 38;
  const nodePos = (id: string): [number, number, number] | null => {
    if (idx[id] !== undefined) {
      const [x, y] = tpos(idx[id]);
      return [x, y, R];
    }
    const o = s.out.findIndex((x) => x.id === id);
    if (o >= 0) return [642 + o * outStep, 296, outR];
    return null;
  };
  const allItems: Item[] = [...s.heap, ...s.out];

  const chipCols = 4;
  const chipW = 72;
  const chipH = 28;
  const titleRight = mode === 'timer' ? `now = ${s.now}s` : null;

  const inputTitle = mode === 'push' ? 'Dãy đầu vào' : mode === 'topk' ? 'Luồng (mã · số đã bán)' : 'Job hẹn giờ (delay)';
  const outTitle = mode === 'push' ? 'Đã pop (luôn tăng dần)' : mode === 'topk' ? `Top ${K} (giảm dần)` : 'Đã tới giờ (theo thứ tự)';

  return (
    <Stage label="Mô phỏng min-heap">
      <Label x={20} y={30} size={18} weight={700}>
        {MODE_TITLE[mode]}
        {mode === 'topk' ? ` · K = ${K}` : ''}
        {titleRight ? ` · ${titleRight}` : ''}
      </Label>
      <Pill x={940 - (s.badge.length * 6.7 + 14)} y={14} text={s.badge} tone={s.badgeTone} solid />

      {/* Cạnh cây */}
      {s.heap.map((_, i) => {
        if (i === 0) return null;
        const p = (i - 1) >> 1;
        const [x1, y1] = tpos(p);
        const [x2, y2] = tpos(i);
        const on = s.path.includes(i) && s.path.includes(p);
        return (
          <line
            key={`e${i}`}
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            className={`tone-${on ? 'kernel' : 'muted'}`}
            style={{ stroke: 'var(--tone)', strokeWidth: on ? 3 : 1.4, opacity: on ? 1 : 0.7 }}
          />
        );
      })}
      {n === 0 && s.phase !== 'result' && s.phase !== 'compare' && s.phase !== 'done' && (
        <Label x={TX0 + TW / 2} y={TY0 + 5} anchor="middle" size={15} tone="muted">
          (heap rỗng)
        </Label>
      )}
      {n > 0 && (
        <Label x={tpos(0)[0] + 28} y={TY0 - 8} size={13} tone="ok">
          {mode === 'topk' ? 'đỉnh = ngưỡng lọt top' : mode === 'timer' ? 'đỉnh = job sớm nhất' : 'đỉnh = nhỏ nhất'}
        </Label>
      )}

      {/* Node: cây + ô kết quả */}
      {allItems.map((it) => {
        const p = nodePos(it.id);
        if (!p) return null;
        const [x, y, rad] = p;
        const i = idx[it.id];
        const inHeap = i !== undefined;
        const isHl = inHeap && s.hl.includes(i);
        const isSwap = inHeap && s.swap.includes(i);
        const tone: Tone = it.dead ? 'muted' : !inHeap ? (mode === 'timer' ? 'ok' : 'dns') : isSwap ? 'net' : isHl ? 'kernel' : 'app';
        return (
          <Mover key={`n-${it.id}`} x={x} y={y}>
            <g className={`tone-${tone}`}>
              <circle
                r={rad}
                style={{
                  fill: 'var(--tone-bg)',
                  stroke: 'var(--tone)',
                  strokeWidth: isHl || isSwap || s.cur === it.id ? 3 : 1.5,
                  strokeDasharray: it.dead ? '4 3' : undefined,
                }}
              />
              <text y={rad > 16 ? 5 : 4} textAnchor="middle" fontSize={rad > 16 ? 14 : 11.5} fontWeight={700} className="mono">
                {it.v}
              </text>
            </g>
          </Mover>
        );
      })}

      {/* Mảng */}
      <Label x={AX0} y={AY - 10} size={13} weight={600}>
        Trong RAM: một mảng liền
      </Label>
      {Array.from({ length: slots }).map((_, i) => (
        <g key={`slot${i}`}>
          <rect
            x={apos(i)}
            y={AY}
            width={AW}
            height={AH}
            rx={6}
            style={{ fill: 'none', stroke: 'var(--line-2)', strokeDasharray: i < n ? undefined : '4 4' }}
          />
          <text x={apos(i) + AW / 2} y={AY + AH + 15} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
            [{i}]
          </text>
        </g>
      ))}
      {s.heap.map((it, i) => {
        const isHl = s.hl.includes(i);
        const isSwap = s.swap.includes(i);
        const tone: Tone = it.dead ? 'muted' : isSwap ? 'net' : isHl ? 'kernel' : 'app';
        return (
          <Mover key={`a-${it.id}`} x={apos(i)} y={AY}>
            <g className={`tone-${tone}`}>
              <rect
                width={AW}
                height={AH}
                rx={6}
                style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: isHl || isSwap ? 2.5 : 1.2, strokeDasharray: it.dead ? '4 3' : undefined }}
              />
              <text x={AW / 2} y={it.tag ? 18 : 26} textAnchor="middle" fontSize={14} fontWeight={700} className="mono">
                {it.v}
              </text>
              {it.tag && (
                <text x={AW / 2} y={34} textAnchor="middle" fontSize={10} className="mono" style={{ fill: 'var(--muted)' }}>
                  {it.tag}
                </text>
              )}
            </g>
          </Mover>
        );
      })}
      <Label x={AX0} y={AY + AH + 40} size={12.5} tone="muted" mono>
        {s.formula}
      </Label>

      {/* Thống kê */}
      <Box x={20} y={448} w={576} h={82} title="Bộ đếm" tone="app">
        <text x={12} y={48} fontSize={14} className="mono">
          n = {n} · so sánh = {s.cmp} · đổi chỗ = {s.swaps}
        </text>
        <text x={12} y={68} fontSize={12} className="mono" style={{ fill: 'var(--muted)' }}>
          {mode === 'topk'
            ? `bộ nhớ heap: ${Math.max(n, s.out.length)}/${K} phần tử · sort toàn bộ phải giữ ${s.chips.length}`
            : `chiều cao cây ⌊log₂ n⌋ = ${n > 0 ? Math.floor(Math.log2(n)) : 0} → mỗi push/pop ≤ ${n > 0 ? Math.floor(Math.log2(n)) : 0} lần đổi`}
        </text>
      </Box>

      {/* Đầu vào / luồng */}
      <Box x={610} y={48} w={330} h={186} title={inputTitle} tone="muted" />
      {s.chips.map((c, k) => {
        const col = k % chipCols;
        const row = Math.floor(k / chipCols);
        const x = 624 + col * (chipW + 6);
        const y = 84 + row * (chipH + 8);
        const tone = CHIP_TONE[c.st];
        const cur = s.cur === c.id;
        const struck = c.st === 'skip' || c.st === 'dead' || c.st === 'out';
        return (
          <g key={`c-${c.id}`} className={`tone-${cur ? 'kernel' : tone}`}>
            <rect
              x={x}
              y={y}
              width={chipW}
              height={chipH}
              rx={6}
              style={{
                fill: c.st === 'wait' ? 'transparent' : 'var(--tone-bg)',
                stroke: 'var(--tone)',
                strokeWidth: cur ? 2.6 : 1.2,
                strokeDasharray: c.st === 'dead' ? '4 3' : undefined,
                opacity: c.st === 'skip' ? 0.55 : 1,
              }}
            />
            <text x={x + chipW / 2} y={y + 18} textAnchor="middle" fontSize={11.5} className="mono" style={{ opacity: c.st === 'skip' ? 0.6 : 1 }}>
              {c.text}
            </text>
            {struck && <line x1={x + 8} x2={x + chipW - 8} y1={y + chipH / 2} y2={y + chipH / 2} style={{ stroke: 'var(--tone)', strokeWidth: 1.2 }} />}
          </g>
        );
      })}
      {mode !== 'topk' && (
        <Label x={624} y={226} size={11.5} tone="muted">
          {mode === 'push' ? 'đã push: viền màu · chưa: viền mờ' : 'gạch ngang = đã huỷ · xanh = đã chạy'}
        </Label>
      )}

      {/* Kết quả */}
      <Box x={610} y={248} w={330} h={74} title={outTitle} tone={mode === 'timer' ? 'ok' : 'dns'} dashed />

      {/* Bảng chi phí */}
      <Html x={610} y={336} w={330} h={196}>
        <CostTable mode={mode} s={s} K={K} />
      </Html>
    </Stage>
  );
}

function CostTable({ mode, s, K }: { mode: Mode; s: S; K: number }) {
  if (mode === 'topk') {
    const n = s.chips.length;
    return (
      <MiniTable
        title="Heap K so với sort toàn bộ"
        tone="app"
        head={['', `n=${n} (đếm)`, 'n=1 triệu, K=10']}
        rows={[
          ['heap: so sánh', String(s.cmp), '≈ 1,0 triệu'],
          ['heap: bộ nhớ', `${K} phần tử`, '10 phần tử'],
          ['sort: so sánh', `≈ ${Math.round(n * lg2(n))}`, '≈ 20 triệu'],
          ['sort: bộ nhớ', `${n} phần tử`, '1 triệu phần tử'],
        ]}
        highlight={s.phase === 'compare' ? [0, 1] : []}
      />
    );
  }
  if (mode === 'timer') {
    return (
      <MiniTable
        title="Chi phí mỗi thao tác"
        tone="app"
        head={['Thao tác', 'Độ phức tạp']}
        rows={[
          ['add (push)', 'O(log n)'],
          ['xem job sớm nhất', 'O(1)'],
          ['lấy job tới hạn (pop)', 'O(log n)'],
          ['huỷ lười (đặt cờ)', 'O(1)'],
          ['huỷ thật, không biết vị trí', 'O(n)'],
        ]}
      />
    );
  }
  return (
    <MiniTable
      title="Chi phí mỗi thao tác"
      tone="app"
      head={['Thao tác', 'Độ phức tạp']}
      rows={[
        ['push: thêm cuối + sift-up', 'O(log n)'],
        ['peek: đọc ô [0]', 'O(1)'],
        ['pop: gốc ra + sift-down', 'O(log n)'],
        ['tìm một giá trị bất kỳ', 'O(n)'],
        ['heapify n phần tử có sẵn', 'O(n)'],
      ]}
      highlight={s.phase === 'notsorted' ? [3] : []}
    />
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần heap?</h2>
      <p>
        Rất nhiều bài toán backend chỉ hỏi một câu lặp đi lặp lại: <b>"phần tử nhỏ nhất (hoặc lớn nhất) bây giờ là gì?"</b> trong khi dữ
        liệu liên tục được thêm vào. Job nào hẹn giờ sớm nhất? Việc nào ưu tiên cao nhất? 10 sản phẩm nào bán chạy nhất trong 1 triệu bản
        ghi? Sắp xếp toàn bộ thì thừa: ta không cần biết thứ tự của phần tử thứ 500.000. Heap trả lời đúng câu hỏi đó với chi phí O(log n)
        cho mỗi lần thêm hoặc lấy ra, và O(1) để xem.
      </p>

      <h2>Cách hoạt động</h2>
      <ul>
        <li>
          <b>Hình dạng:</b> cây nhị phân đầy đủ, lấp từng tầng từ trái sang phải. Nhờ vậy lưu được trong mảng liền: con của ô <code>i</code>{' '}
          ở <code>2i+1</code>, <code>2i+2</code>; cha ở <code>⌊(i−1)/2⌋</code>. Không con trỏ, thân thiện với CPU cache.
        </li>
        <li>
          <b>Thứ tự:</b> cha ≤ con (min-heap) hoặc cha ≥ con (max-heap). Chỉ vậy. Hai anh em hay hai nhánh không có thứ tự nào với nhau.
        </li>
        <li>
          <b>push:</b> đặt vào cuối mảng, <b>sift-up</b>: còn nhỏ hơn cha thì đổi chỗ. Tối đa ⌊log₂ n⌋ lần.
        </li>
        <li>
          <b>pop:</b> lấy gốc, đưa phần tử cuối lên gốc, <b>sift-down</b>: so với hai con, đổi với con nhỏ hơn. Tối đa 2 phép so sánh mỗi
          tầng.
        </li>
        <li>
          <b>heapify:</b> có sẵn n phần tử thì dựng heap trong O(n) (sift-down từ ô giữa mảng về ô 0), nhanh hơn push từng cái O(n log n).
        </li>
      </ul>

      <h2>Ba ứng dụng backend</h2>
      <h3>1. Top-K trên dữ liệu lớn</h3>
      <p>
        Giữ min-heap kích thước K. Phần tử mới lớn hơn đỉnh thì thay đỉnh, không thì bỏ qua. Thời gian O(n log K), bộ nhớ O(K), đọc dữ liệu
        đúng một lần nên chạy được trên luồng Kafka hay file lớn hơn RAM. Nếu dữ liệu là đơn hàng thô thì phải đếm theo sản phẩm trước (hash
        map hoặc <code>GROUP BY</code>), rồi mới top-K trên các bộ đếm. PostgreSQL làm y hệt cho <code>ORDER BY … LIMIT k</code>: trong{' '}
        <code>EXPLAIN ANALYZE</code> sẽ thấy <code>Sort Method: top-N heapsort</code> (xem <a href="#/lesson/leaderboard">Bảng xếp hạng</a>
        ).
      </p>
      <h3>2. Hàng đợi ưu tiên và bộ hẹn giờ</h3>
      <p>
        Job khẩn cấp chạy trước job thường; timer gần nhất nằm ở đỉnh. Go runtime giữ timer trong một heap 4 nhánh cho mỗi P; libuv (bên dưới
        Node.js) giữ timer trong min-heap; Java <code>ScheduledThreadPoolExecutor</code> và <code>DelayQueue</code> là heap theo thời điểm
        chạy. Vòng lặp chỉ cần xem đỉnh rồi ngủ đúng khoảng đó, không poll. Xem thêm <a href="#/lesson/scheduled-jobs">Job định kỳ</a> và{' '}
        <a href="#/lesson/distributed-scheduler">Bộ lập lịch phân tán</a>.
      </p>
      <h3>3. Trộn k file đã sắp xếp (k-way merge)</h3>
      <p>
        Gộp 50 file log đã sắp theo thời gian thành một luồng: đặt dòng đầu của mỗi file vào min-heap 50 phần tử, pop dòng sớm nhất, nạp dòng
        tiếp theo của chính file đó. Mỗi dòng tốn O(log 50) ≈ 6 phép so sánh, RAM chỉ giữ 50 dòng. Đây cũng là bước cuối của external sort
        và của LSM tree khi compaction.
      </p>

      <h2>So sánh các lựa chọn</h2>
      <table>
        <thead>
          <tr>
            <th>Cách</th>
            <th>Thêm</th>
            <th>Lấy min</th>
            <th>Tìm x</th>
            <th>Khi nào dùng</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Mảng đã sắp xếp</td>
            <td>O(n)</td>
            <td>O(1)</td>
            <td>O(log n)</td>
            <td>Dữ liệu ít thay đổi, đọc nhiều</td>
          </tr>
          <tr>
            <td>Sort toàn bộ rồi lấy K</td>
            <td>-</td>
            <td>-</td>
            <td>-</td>
            <td>Cần thứ tự của tất cả, dữ liệu vừa RAM</td>
          </tr>
          <tr>
            <td>Binary heap</td>
            <td>O(log n)</td>
            <td>O(log n), xem O(1)</td>
            <td>O(n)</td>
            <td>Chỉ cần "cái tiếp theo", top-K, timer</td>
          </tr>
          <tr>
            <td>Cây cân bằng (TreeMap, Redis ZSET)</td>
            <td>O(log n)</td>
            <td>O(log n)</td>
            <td>O(log n)</td>
            <td>Cần cả tra cứu, xoá bất kỳ, duyệt theo khoảng, thứ hạng</td>
          </tr>
          <tr>
            <td>Timing wheel</td>
            <td>O(1)</td>
            <td>O(1) mỗi tick</td>
            <td>-</td>
            <td>Hàng triệu timeout gần nhau (Netty, Kafka)</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp và hiểu nhầm</h2>
      <ul>
        <li>
          <b>Dùng nhầm chiều heap cho top-K.</b> Muốn K lớn nhất phải dùng min-heap để loại kẻ yếu nhất. Dùng max-heap rồi{' '}
          <code>poll()</code> khi vượt K sẽ vứt đi chính phần tử lớn nhất và trả về K cái nhỏ nhất.
        </li>
        <li>
          <b>Tưởng duyệt heap là duyệt có thứ tự.</b> <code>for (x : priorityQueue)</code>, <code>new ArrayList(pq)</code>,{' '}
          <code>pq.UnorderedItems</code>, <code>h.iter()</code> trả theo thứ tự mảng, không phải thứ tự ưu tiên. Muốn có thứ tự thì pop dần hoặc
          sort K phần tử cuối.
        </li>
        <li>
          <b>Sửa priority của phần tử đang nằm trong heap</b> mà không báo cho heap (Go <code>heap.Fix</code>) thì bất biến bị phá âm thầm:
          heap trả sai thứ tự mà không báo lỗi.
        </li>
        <li>
          <b>Xoá phần tử bất kỳ là O(n).</b> Java <code>PriorityQueue.remove(obj)</code> duyệt tuyến tính. Huỷ hàng triệu timer bằng cách
          này sẽ ngốn CPU; dùng huỷ lười hoặc lưu chỉ số.
        </li>
        <li>
          <b>Heap không ổn định.</b> Hai job cùng priority không đảm bảo ra theo thứ tự vào. Cần FIFO trong cùng mức thì so sánh thêm số thứ tự
          tăng dần.
        </li>
        <li>
          <b>Comparator viết <code>a - b</code></b> với số lớn bị tràn int và đổi dấu, heap hỏng. Dùng <code>Integer.compare</code>,{' '}
          <code>cmp.Compare</code>.
        </li>
        <li>
          <b>Không thread-safe.</b> <code>PriorityQueue</code> (Java, C#), <code>container/heap</code>, <code>BinaryHeap</code> đều không khoá.
          Dùng chung giữa nhiều thread thì bọc khoá hoặc dùng <code>PriorityBlockingQueue</code>.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <pre>
        <code>{`-- PostgreSQL: top-N không sort hết
EXPLAIN ANALYZE SELECT product_id, sold FROM product_sales ORDER BY sold DESC LIMIT 10;
--   Sort Method: top-N heapsort  Memory: 25kB

# Gộp các file log đã sắp xếp: sort -m dùng đúng k-way merge
sort -m -k1,1 app-1.log app-2.log app-3.log | head

# Go: CPU profile; timer, time.After dày đặc sẽ lộ ra ở các hàm runtime timer
go tool pprof -top http://localhost:6060/debug/pprof/profile`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/big-o">Big-O</a> (vì sao log₂ của 1 triệu chỉ là 20), <a href="#/lesson/lru-cache">LRU cache</a> (khi
        cần đuổi phần tử cũ nhất với O(1) thì heap không phải lựa chọn đúng), <a href="#/lesson/leaderboard">Bảng xếp hạng</a> (Redis sorted
        set khi cần cả thứ hạng lẫn cập nhật điểm).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'heap-topk',
  section: 'dsa',
  order: 803,
  level: 'Junior',
  title: 'Heap, priority queue & top-K',
  short: 'Heap & top-K',
  summary:
    'Heap nhị phân giữ phần tử nhỏ nhất ở đỉnh với O(log n) mỗi thao tác: dùng làm hàng đợi ưu tiên, bộ hẹn giờ, lấy top-K từ hàng triệu bản ghi mà không cần sắp xếp hết.',
  code: [
    { name: 'minheap', lang: 'go', source: '', variants: MINHEAP, caption: 'Min-heap tự viết: push + sift-up, pop + sift-down' },
    { name: 'topk', lang: 'go', source: '', variants: TOPK, caption: 'Top-K bằng heap của thư viện chuẩn' },
    { name: 'timers', lang: 'go', source: '', variants: TIMERS, caption: 'Hàng đợi hẹn giờ: ngủ tới job sớm nhất' },
  ],
  inputs: [
    {
      key: 'mode',
      label: 'Chế độ',
      type: 'select',
      options: [
        { value: 'push', label: 'push / pop từng bước' },
        { value: 'topk', label: 'Top-K trên luồng' },
        { value: 'timer', label: 'Hàng đợi hẹn giờ' },
      ],
    },
    { key: 'k', label: 'K (chế độ Top-K)', type: 'range', min: 3, max: 7 },
    {
      key: 'data',
      label: 'Dữ liệu (thứ tự đến)',
      type: 'select',
      options: [
        { value: 'random', label: 'Ngẫu nhiên' },
        { value: 'asc', label: 'Tăng dần' },
        { value: 'desc', label: 'Giảm dần' },
      ],
    },
  ],
  defaults: { mode: 'push', k: 5, data: 'random' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Phần tử trong heap' },
    { tone: 'kernel', label: 'Đang so sánh' },
    { tone: 'net', label: 'Vừa đổi chỗ' },
    { tone: 'dns', label: 'Đã lấy ra / kết quả' },
    { tone: 'danger', label: 'Bị đẩy khỏi top-K' },
  ],
};

export default lesson;
