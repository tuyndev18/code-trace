import type { CSSProperties, ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Packet, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Code hiển thị ---------------- */

const SCHED: CodeFile['variants'] = {
  go: {
    file: 'frontier.go',
    source: `// frontier.go: mỗi host một hàng đợi; min-heap chọn host được phép gọi sớm nhất
type hostQueue struct {
	host   string
	urls   []string
	nextAt time.Time // thời điểm sớm nhất được gọi host này lần tới
}

func (f *Frontier) Add(u *url.URL) { «route»
	f.mu.Lock()
	defer f.mu.Unlock()
	q, ok := f.queues[u.Hostname()] «route»
	if !ok { «route»
		q = &hostQueue{host: u.Hostname(), nextAt: time.Now()} «route»
		f.queues[q.host] = q
		heap.Push(&f.ready, q) // container/heap, sắp theo nextAt «route»
	}
	q.urls = append(q.urls, u.String()) «route»
}

func (f *Frontier) Next() (*hostQueue, string, bool) { «heap»
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.ready) == 0 || time.Now().Before(f.ready[0].nextAt) { «heap»
		return nil, "", false // chưa host nào tới lượt «heap»
	}
	q := heap.Pop(&f.ready).(*hostQueue) // rời heap: không worker nào khác gọi host này «heap»
	u := q.urls[0]
	q.urls = q.urls[1:]
	return q, u, true
}

func (w *Worker) crawlOne(ctx context.Context) {
	q, u, ok := w.f.Next()
	if !ok {
		return
	}
	rules := w.robots.Get(ctx, q.host) // robots.txt tải 1 lần, cache 24 giờ «robots»
	if !rules.TestAgent(u, "CodeTraceBot") { «robots»
		w.f.Release(q, 0)
		return
	}
	start := time.Now()
	resp, err := w.http.Get(u) // client: timeout 10 s, đọc tối đa 2 MB «fetch»
	took := time.Since(start)
	delay := max(time.Second, 10*took, rules.CrawlDelay) // host chậm thì giãn thêm «delay»
	if err == nil && resp.StatusCode == http.StatusTooManyRequests {
		delay = 5 * time.Minute // host kêu quá tải: lùi hẳn «delay»
	}
	w.f.Release(q, delay) // q.nextAt = now + delay, đẩy lại vào heap «delay»
	w.out <- Page{URL: u, Resp: resp, Err: err} «fetch»
}
`,
  },
  node: {
    file: 'frontier.ts',
    source: `// frontier.ts: mỗi host một hàng đợi; min-heap chọn host được phép gọi sớm nhất
import { Heap } from 'heap-js';

interface HostQueue { host: string; urls: string[]; nextAt: number }

export class Frontier {
  private queues = new Map<string, HostQueue>();
  private ready = new Heap<HostQueue>((a, b) => a.nextAt - b.nextAt);

  add(u: URL) { «route»
    let q = this.queues.get(u.hostname); «route»
    if (!q) { «route»
      q = { host: u.hostname, urls: [], nextAt: Date.now() }; «route»
      this.queues.set(q.host, q);
      this.ready.push(q); «route»
    }
    q.urls.push(u.href); «route»
  }

  next(): [HostQueue, string] | null { «heap»
    const q = this.ready.peek(); «heap»
    if (!q || q.nextAt > Date.now()) return null; // chưa host nào tới lượt «heap»
    this.ready.pop(); // rời heap: không worker nào khác gọi host này «heap»
    return [q, q.urls.shift()!];
  }
}

export async function crawlOne(f: Frontier, robots: RobotsCache, out: (p: Page) => void) {
  const got = f.next();
  if (!got) return;
  const [q, u] = got;
  const rules = await robots.get(q.host); // robots.txt tải 1 lần, cache 24 giờ «robots»
  if (!rules.isAllowed(u, 'CodeTraceBot')) return f.release(q, 0); «robots»
  const start = Date.now();
  const res = await fetch(u, { signal: AbortSignal.timeout(10_000), redirect: 'manual' }).catch((e) => e); «fetch»
  const took = Date.now() - start;
  let delay = Math.max(1000, 10 * took, (rules.getCrawlDelay() ?? 0) * 1000); // host chậm thì giãn «delay»
  if (res instanceof Response && res.status === 429) delay = 5 * 60_000; // host kêu quá tải «delay»
  f.release(q, delay); // q.nextAt = now + delay, đẩy lại vào heap «delay»
  out({ url: u, res }); «fetch»
}
`,
  },
  java: {
    file: 'Frontier.java',
    source: `// Frontier.java: mỗi host một hàng đợi; min-heap chọn host được phép gọi sớm nhất
class Frontier {
  static final class HostQueue {
    final String host; final Deque<String> urls = new ArrayDeque<>(); Instant nextAt = Instant.now();
    HostQueue(String host) { this.host = host; }
  }
  private final Map<String, HostQueue> queues = new HashMap<>();
  private final PriorityQueue<HostQueue> ready = new PriorityQueue<>(Comparator.comparing(q -> q.nextAt));

  synchronized void add(URI u) { «route»
    HostQueue q = queues.computeIfAbsent(u.getHost(), h -> { «route»
      HostQueue n = new HostQueue(h); «route»
      ready.add(n); «route»
      return n;
    });
    q.urls.add(u.toString()); «route»
  }

  synchronized Optional<Map.Entry<HostQueue, String>> next() { «heap»
    HostQueue q = ready.peek(); «heap»
    if (q == null || q.nextAt.isAfter(Instant.now())) return Optional.empty(); // chưa tới lượt «heap»
    ready.poll(); // rời heap: không worker nào khác gọi host này «heap»
    return Optional.of(Map.entry(q, q.urls.poll()));
  }
}

void crawlOne() throws Exception {
  var got = frontier.next();
  if (got.isEmpty()) return;
  var q = got.get().getKey(); var u = got.get().getValue();
  SimpleRobotRules rules = robots.get(q.host); // crawler-commons, cache 24 giờ «robots»
  if (!rules.isAllowed(u)) { frontier.release(q, Duration.ZERO); return; } «robots»
  long start = System.nanoTime();
  HttpResponse<byte[]> res = http.send(HttpRequest.newBuilder(URI.create(u)) «fetch»
      .timeout(Duration.ofSeconds(10)).build(), BodyHandlers.ofByteArray()); «fetch»
  Duration took = Duration.ofNanos(System.nanoTime() - start);
  Duration delay = max(Duration.ofSeconds(1), took.multipliedBy(10), Duration.ofMillis(rules.getCrawlDelay())); «delay»
  if (res.statusCode() == 429) delay = Duration.ofMinutes(5); // host kêu quá tải «delay»
  frontier.release(q, delay); // nextAt = now + delay, đưa lại vào heap «delay»
  pages.put(new Page(u, res)); «fetch»
}
`,
  },
  csharp: {
    file: 'Frontier.cs',
    source: `// Frontier.cs: mỗi host một hàng đợi; min-heap chọn host được phép gọi sớm nhất
sealed class HostQueue(string host)
{
    public string Host { get; } = host;
    public Queue<string> Urls { get; } = new();
    public DateTime NextAt { get; set; } = DateTime.UtcNow;
}

sealed class Frontier
{
    readonly Dictionary<string, HostQueue> _queues = new();
    readonly PriorityQueue<HostQueue, DateTime> _ready = new();
    readonly object _lock = new();

    public void Add(Uri u) { lock (_lock) { «route»
        if (!_queues.TryGetValue(u.Host, out var q)) { «route»
            q = new HostQueue(u.Host); «route»
            _queues[u.Host] = q;
            _ready.Enqueue(q, q.NextAt); «route»
        }
        q.Urls.Enqueue(u.AbsoluteUri); «route»
    } }

    public (HostQueue, string)? Next() { lock (_lock) { «heap»
        if (!_ready.TryPeek(out var q, out var at) || at > DateTime.UtcNow) return null; // chưa tới lượt «heap»
        _ready.Dequeue(); // rời heap: không worker nào khác gọi host này «heap»
        return (q, q.Urls.Dequeue());
    } }
}

async Task CrawlOneAsync(Frontier f, RobotsCache robots, HttpClient http, ChannelWriter<Page> output)
{
    if (f.Next() is not var (q, u)) return;
    var rules = await robots.GetAsync(q.Host); // robots.txt tải 1 lần, cache 24 giờ «robots»
    if (!rules.IsAllowed("CodeTraceBot", u)) { f.Release(q, TimeSpan.Zero); return; } «robots»
    var sw = Stopwatch.StartNew();
    using var res = await http.GetAsync(u); // HttpClient.Timeout = 10 s «fetch»
    var delay = Max(TimeSpan.FromSeconds(1), sw.Elapsed * 10, rules.CrawlDelay); // host chậm thì giãn «delay»
    if (res.StatusCode == HttpStatusCode.TooManyRequests) delay = TimeSpan.FromMinutes(5); // quá tải «delay»
    f.Release(q, delay); // NextAt = now + delay, đưa lại vào heap «delay»
    await output.WriteAsync(new Page(u, (int)res.StatusCode, await res.Content.ReadAsStringAsync())); «fetch»
}
`,
  },
  rust: {
    file: 'frontier.rs',
    source: `// frontier.rs: mỗi host một hàng đợi; min-heap chọn host được phép gọi sớm nhất
#[derive(Default)]
pub struct Frontier {
    queues: HashMap<String, VecDeque<String>>,
    ready: BinaryHeap<Reverse<(Instant, String)>>, // (nextAt, host), nhỏ nhất ở đỉnh
}

impl Frontier {
    pub fn add(&mut self, u: &Url) { «route»
        let host = u.host_str().unwrap_or_default().to_string(); «route»
        let q = self.queues.entry(host.clone()).or_insert_with(|| { «route»
            self.ready.push(Reverse((Instant::now(), host.clone()))); «route»
            VecDeque::new()
        });
        q.push_back(u.to_string()); «route»
    }

    pub fn next(&mut self) -> Option<(String, String)> { «heap»
        let Reverse((at, _)) = self.ready.peek()?; «heap»
        if *at > Instant::now() { return None; } // chưa host nào tới lượt «heap»
        let Reverse((_, host)) = self.ready.pop()?; // rời heap: không ai khác gọi host này «heap»
        let url = self.queues.get_mut(&host)?.pop_front()?;
        Some((host, url))
    }
}

async fn crawl_one(f: &Mutex<Frontier>, robots: &RobotsCache, http: &reqwest::Client, tx: &Sender<Page>) -> anyhow::Result<()> {
    let Some((host, url)) = f.lock().await.next() else { return Ok(()) };
    let rules = robots.get(&host).await?; // robots.txt tải 1 lần, cache 24 giờ «robots»
    if !rules.allowed(&url, "CodeTraceBot") { f.lock().await.release(&host, Duration::ZERO); return Ok(()); } «robots»
    let start = Instant::now();
    let res = http.get(&url).timeout(Duration::from_secs(10)).send().await; «fetch»
    let mut delay = Duration::from_secs(1).max(start.elapsed() * 10).max(rules.crawl_delay()); // host chậm thì giãn «delay»
    if matches!(&res, Ok(r) if r.status() == StatusCode::TOO_MANY_REQUESTS) { delay = Duration::from_secs(300); } «delay»
    f.lock().await.release(&host, delay); // nextAt = now + delay, đẩy lại vào heap «delay»
    tx.send(Page { url, res }).await?; «fetch»
    Ok(())
}
`,
  },
};

const RULES_TXT = `# robots.txt của shop.vn (tải 1 lần, cache 24 giờ)
User-agent: *
Disallow: /cart
Disallow: /search
Crawl-delay: 2
Sitemap: https://shop.vn/sitemap.xml

# Chuẩn hoá URL trước khi kiểm tra "đã thấy chưa"
1. scheme và host viết thường, bỏ cổng mặc định (:80, :443)
2. bỏ #fragment
3. bỏ tham số theo dõi: utm_*, fbclid, gclid
4. bỏ session id: ;jsessionid=…, ?sid=…, ?PHPSESSID=…
5. sắp xếp tham số query theo tên
6. giải /./ và /../ trong path

# Chặn bẫy crawler
max_depth_from_seed   = 20
max_pages_per_host    = 50000 / ngày (theo độ quan trọng)
max_url_length        = 256
max_repeat_segment    = 3      # /a/b/a/b/a/b/…
near_dup_per_host     = 200    # quá nhiều trang simhash gần nhau → ngừng
`;

const SRC: Record<string, string> = { 'rules.txt': RULES_TXT };

/** Tìm số dòng theo nội dung. 'a..b' = khoảng từ dòng chứa a tới dòng chứa b. */
function at(file: string, ...needles: string[]): string {
  const lines = SRC[file].split('\n');
  const find = (n: string, from = 0) => {
    const i = lines.findIndex((l, k) => k >= from && l.includes(n));
    if (i < 0) throw new Error(`${file}: không thấy "${n}"`);
    return i + 1;
  };
  const parts = needles.map((n) => {
    if (!n.includes('..')) return String(find(n));
    const [a, b] = n.split('..');
    const x = find(a);
    return `${x}-${find(b, x - 1)}`;
  });
  return `${file}:${parts.join(',')}`;
}

/* ---------------- Số liệu (tính thật) ---------------- */

const E = (() => {
  const pages = 1e9;
  const qps = pages / (30 * 86400); // ≈ 386
  const pageBytes = 100e3;
  const mbps = (qps * pageBytes * 8) / 1e6; // ≈ 309 Mbps
  const storeTB = (pages * pageBytes) / 1e12; // 100 TB / tháng
  const conc = qps * 2; // Little: 2 s mỗi trang
  const urls = 10e9;
  const hashGB = (urls * 8) / 1e9; // 80 GB
  const bitsPer = -Math.log(0.01) / Math.LN2 ** 2; // 9.6
  const bloomGB = (urls * bitsPer) / 8 / 1e9; // 12 GB
  return { qps, mbps, storeTB, conc, hashGB, bitsPer, bloomGB };
})();

const EST_ROWS = [
  { what: 'Tốc độ', calc: '1 tỷ ÷ (30 × 86 400 s)', val: `≈ ${Math.round(E.qps)} trang/s (đỉnh ~800)`, so: 'Một máy đủ băng thông, nhưng cần rất nhiều kết nối song song' },
  { what: 'Băng thông', calc: `${Math.round(E.qps)}/s × 100 KB`, val: `≈ ${Math.round(E.mbps)} Mbps`, so: 'Bình thường; nút cổ chai là độ trễ từng site' },
  { what: 'Kết nối', calc: `${Math.round(E.qps)}/s × 2 s mỗi trang (Little)`, val: `≈ ${Math.round(E.conc)} request song song`, so: 'I/O bất đồng bộ; DNS phải cache' },
  { what: 'Lưu trang', calc: '1 tỷ × 100 KB', val: `≈ ${Math.round(E.storeTB)} TB/tháng (nén ~25 TB)`, so: 'Object storage dạng WARC, metadata riêng' },
  { what: 'URL đã thấy', calc: '10 tỷ URL × 8 byte fingerprint', val: `≈ ${Math.round(E.hashGB)} GB`, so: 'Không vừa RAM một máy nếu lưu URL đầy đủ' },
  { what: 'Bloom 1%', calc: `10 tỷ × ${E.bitsPer.toFixed(1)} bit ÷ 8`, val: `≈ ${Math.round(E.bloomGB)} GB`, so: 'Vừa RAM; đổi lại bỏ sót ~1% URL mới' },
];

/* ---------------- Mô hình ---------------- */

type NodeK = 'front' | 'hostq' | 'robots' | 'fetch' | 'dedup' | 'parse' | 'store' | 'filter';
const NODES: NodeK[] = ['front', 'hostq', 'robots', 'fetch', 'dedup', 'parse', 'store', 'filter'];
const BW = 160;
const BH = 90;
const COLX = [15, 195];
const ROWY = [56, 158, 260, 362];
const POS: Record<NodeK, [number, number]> = {
  front: [0, 0],
  hostq: [1, 0],
  robots: [0, 1],
  fetch: [1, 1],
  dedup: [0, 2],
  parse: [1, 2],
  store: [0, 3],
  filter: [1, 3],
};
const rect = (k: NodeK) => {
  const [c, r] = POS[k];
  return { x: COLX[c], y: ROWY[r] };
};
const center = (k: NodeK): [number, number] => {
  const b = rect(k);
  return [b.x + BW / 2, b.y + 66];
};
const META: Record<NodeK, { title: string; sub: string; tone: Tone }> = {
  front: { title: 'Frontier ưu tiên', sub: 'F1 > F2 > F3', tone: 'dns' },
  hostq: { title: 'Hàng đợi theo host', sub: 'heap theo nextAt', tone: 'dns' },
  robots: { title: 'robots + DNS', sub: 'cache 24 giờ', tone: 'muted' },
  fetch: { title: 'Fetcher', sub: '~800 kết nối', tone: 'net' },
  dedup: { title: 'Trùng nội dung', sub: 'SHA-256 + simhash', tone: 'kernel' },
  parse: { title: 'Parser', sub: 'HTML → link', tone: 'app' },
  store: { title: 'Kho trang', sub: 'WARC + metadata', tone: 'hw' },
  filter: { title: 'Lọc URL', sub: 'chuẩn hoá + Bloom', tone: 'kernel' },
};
const EDGES: { a: NodeK; b: NodeK; from: [number, number]; to: [number, number]; tone: Tone; dashed?: boolean; noArrow?: boolean }[] = [
  { a: 'front', b: 'hostq', from: [175, 101], to: [195, 101], tone: 'dns' },
  { a: 'hostq', b: 'fetch', from: [275, 146], to: [275, 158], tone: 'dns' },
  { a: 'robots', b: 'fetch', from: [175, 203], to: [195, 203], tone: 'muted' },
  { a: 'fetch', b: 'parse', from: [275, 248], to: [275, 260], tone: 'net' },
  { a: 'parse', b: 'dedup', from: [195, 305], to: [175, 305], tone: 'app' },
  { a: 'dedup', b: 'store', from: [95, 350], to: [95, 362], tone: 'kernel' },
  { a: 'parse', b: 'filter', from: [275, 350], to: [275, 362], tone: 'app' },
  { a: 'filter', b: 'front', from: [355, 420], to: [364, 420], tone: 'kernel', dashed: true, noArrow: true },
  { a: 'filter', b: 'front', from: [364, 420], to: [364, 49], tone: 'kernel', dashed: true, noArrow: true },
  { a: 'filter', b: 'front', from: [364, 49], to: [95, 49], tone: 'kernel', dashed: true, noArrow: true },
  { a: 'filter', b: 'front', from: [95, 49], to: [95, 56], tone: 'kernel', dashed: true },
];

type Panel =
  | { k: 'none' }
  | { k: 'frontier'; stage: 1 | 2 | 3 }
  | { k: 'robots'; dns: boolean }
  | { k: 'timeline'; cols: number }
  | { k: 'links' }
  | { k: 'normalize' }
  | { k: 'bloom'; stage: 1 | 2 }
  | { k: 'simhash' }
  | { k: 'store' }
  | { k: 'trap'; stage: 1 | 2 }
  | { k: 'errors' }
  | { k: 'recrawl' }
  | { k: 'shard' };

interface Pk {
  key: string;
  at: NodeK;
  layers: PacketLayer[];
}
interface S {
  phase: number;
  view: 'req' | 'est' | 'arch';
  req: number;
  est: number;
  hl: NodeK[];
  subs: Partial<Record<NodeK, string>>;
  pkts: Pk[];
  panel: Panel;
  status: { text: string; tone: Tone };
}

const PHASES = ['Yêu cầu', 'Ước lượng', 'Frontier', 'Lịch sự', 'Lọc URL', 'Nội dung', 'Bẫy', 'Recrawl'];

/** Số request mỗi giây tới từng host trong 10 giây đầu. */
const TL_HOST: Record<string, string[]> = {
  'tin.vn': ['1', '1', '1', '1', '1', '1', '1', '1', '1', '1'],
  'shop.vn': ['1', '', '', '1', '', '', '1', '', '', '1'],
  'blog.vn': ['1', '', '1', '', '1', '', '1', '', '1', ''],
};
const TL_NONE: Record<string, string[]> = {
  'tin.vn': ['1', '', '', '', '', '', '', '', '', ''],
  'shop.vn': ['7', '8 ✗', '✗', '✗', '✗', '✗', '✗', '✗', '✗', '✗'],
  'blog.vn': ['', '', '', '', '', '', '', '', '', ''],
};

function build(inputs: Record<string, unknown>) {
  const polite = String(inputs.polite ?? 'host') !== 'none';
  const trap = inputs.trap === true;

  const r = recorder<S>({
    phase: 0,
    view: 'req',
    req: 0,
    est: 0,
    hl: [],
    subs: {},
    pkts: [],
    panel: { k: 'none' },
    status: { text: 'Đề bài: crawler cho công cụ tìm kiếm', tone: 'muted' },
  });
  const s = r.state;
  const st = (text: string, tone: Tone = 'muted') => {
    s.status = { text, tone };
  };
  const arch = (hl: NodeK[]) => {
    s.view = 'arch';
    s.hl = hl;
  };

  /* ================= 1. Yêu cầu ================= */
  r.step({
    title: 'Đề bài: crawl 1 tỷ trang mỗi tháng',
    note: (
      <>
        <p>
          <i>"Thiết kế web crawler cho một công cụ tìm kiếm: tải 1 tỷ trang HTML mỗi tháng, lưu lại để đánh chỉ mục, giữ cho bản lưu không quá cũ."</i>
        </p>
        <p>
          Phần "tải trang" dễ. Phần khó: <b>lịch sự</b> với từng website, <b>không tải trùng</b>, <b>không sa vào bẫy</b> và chọn đúng trang để tải
          trước. Bạn đang xem với: {polite ? <b>giới hạn theo host</b> : <b>không giới hạn theo host</b>}, {trap ? <b>có bẫy crawler</b> : <b>không có bẫy</b>}.
        </p>
      </>
    ),
    log: log.app('đề bài: 1 tỷ trang/tháng'),
  });

  r.step(
    {
      title: 'Chức năng và phi chức năng',
      note: (
        <>
          <p>
            Chức năng: nhận seed URL, tải trang, trích link, lưu nội dung và metadata, crawl lại trang đã cũ. Chỉ HTML; ngoài phạm vi: render
            JavaScript, ảnh/video, đánh chỉ mục.
          </p>
          <p>
            Phi chức năng: <b>lịch sự</b> (không làm sập site người khác, tôn trọng robots.txt), <b>bền bỉ</b> trước HTML hỏng, server chậm, bẫy;{' '}
            <b>mở rộng ngang</b>; <b>ưu tiên</b> trang quan trọng; <b>độ tươi</b> hợp lý.
          </p>
        </>
      ),
      log: log.app('phi chức năng: lịch sự, bền, mở rộng, ưu tiên, độ tươi'),
    },
    () => {
      s.req = 1;
      st('Lịch sự là ràng buộc cứng: vi phạm là bị chặn IP, bị khiếu nại', 'app');
    },
  );

  /* ================= 2. Ước lượng ================= */
  r.step(
    {
      title: 'Ước lượng: tốc độ và kết nối',
      note: (
        <>
          <p>
            1 tỷ trang ÷ 30 ngày ≈ <b>{Math.round(E.qps)} trang/s</b>, đỉnh ~800. Trang 100 KB → ~{Math.round(E.mbps)} Mbps: băng thông không phải vấn
            đề.
          </p>
          <p>
            Vấn đề là <b>độ trễ</b>: mỗi trang mất trung bình ~2 giây (DNS, kết nối TLS, server chậm). Theo định luật Little, cần ~{Math.round(E.conc)}{' '}
            request đang bay cùng lúc. Gọi tuần tự từng trang thì chỉ được 0.5 trang/s mỗi luồng.
          </p>
        </>
      ),
      log: log.app(`${Math.round(E.qps)} trang/s, ~${Math.round(E.conc)} request song song`),
    },
    () => {
      s.phase = 1;
      s.view = 'est';
      s.est = 3;
    },
  );

  r.step(
    {
      title: 'Ước lượng: lưu trữ và tập URL đã thấy',
      note: (
        <>
          <p>
            1 tỷ × 100 KB = <b>{Math.round(E.storeTB)} TB/tháng</b> (gzip còn ~25 TB): object storage, định dạng WARC.
          </p>
          <p>
            Mỗi trang có hàng chục link; sau vài tháng crawler đã thấy ~10 tỷ URL khác nhau. Lưu fingerprint 8 byte mỗi URL ={' '}
            {Math.round(E.hashGB)} GB. <b>Bloom filter</b> với 1% dương tính giả chỉ cần {E.bitsPer.toFixed(1)} bit/URL ≈{' '}
            <b>{Math.round(E.bloomGB)} GB</b>, vừa RAM một máy.
          </p>
        </>
      ),
      log: log.app(`URL-seen: hash ${Math.round(E.hashGB)} GB vs Bloom ${Math.round(E.bloomGB)} GB`),
    },
    () => {
      s.est = 6;
    },
  );

  /* ================= 3. Frontier ================= */
  r.step(
    {
      title: 'Kiến trúc: một vòng lặp',
      note: (
        <>
          <p>
            Frontier (danh sách URL cần tải) → hàng đợi theo host → fetcher (hỏi robots/DNS cache) → parser. Parser tách hai ngả: nội dung đi qua
            khử trùng lặp rồi vào kho; link đi qua lọc URL (chuẩn hoá, đã thấy chưa) rồi <b>quay lại frontier</b>.
          </p>
          <p>Crawler là đồ thị tự mở rộng: mỗi trang tải về sinh thêm việc. Không có vòng lọc tốt, frontier phình vô hạn.</p>
        </>
      ),
      log: log.app('frontier → fetch → parse → filter → frontier'),
    },
    () => {
      s.phase = 2;
      arch([...NODES]);
      st('Vòng lặp: link mới quay lại frontier sau khi lọc', 'app');
    },
  );

  r.step(
    {
      title: 'Seed vào frontier ưu tiên',
      note: (
        <>
          <p>
            Seed: trang chủ các site lớn và sitemap. Frontier có nhiều <b>hàng đợi ưu tiên</b>: F1 cho trang quan trọng (PageRank cao, trang chủ báo
            hay đổi), F3 cho trang ít giá trị. Bộ chọn lấy từ F1 thường xuyên hơn F3 (ví dụ tỉ lệ 6:3:1) để F3 không chết đói.
          </p>
          <p>Ưu tiên giải quyết câu hỏi "1 tỷ trang nào": web có hàng trăm tỷ trang, chọn sai là tốn công tải rác.</p>
        </>
      ),
      log: log.app(`seed: tin.vn/, shop.vn/sp/1..4, blog.vn/${trap ? ', lich.vn/2026/12' : ''}`),
    },
    () => {
      arch(['front']);
      s.pkts = [{ key: 'seed', at: 'front', layers: ['seed', '×7'] }];
      s.panel = { k: 'frontier', stage: 1 };
      st('Hàng đợi ưu tiên: quyết định tải gì trước');
    },
  );

  r.step(
    {
      title: 'Chia URL vào hàng đợi theo host',
      note: (
        <>
          <p>
            Router chuyển URL từ hàng đợi ưu tiên sang <b>hàng đợi theo host</b>: mọi URL của <code>shop.vn</code> nằm chung một hàng. Mỗi host có{' '}
            <code>nextAt</code>: lúc sớm nhất được gọi lần tới.
          </p>
          <p>
            Đây là cấu trúc then chốt: tách "<b>tải gì</b>" (ưu tiên) khỏi "<b>khi nào được tải</b>" (lịch sự). Thiết kế kinh điển này gọi là
            front queue / back queue (Mercator).
          </p>
        </>
      ),
      code: 'frontier:@route',
      log: log.app('back queues: tin.vn(1) shop.vn(4) blog.vn(1)'),
    },
    () => {
      arch(['front', 'hostq']);
      s.pkts = [{ key: 'seed', at: 'hostq', layers: ['URL', '→ host'] }];
      s.panel = { k: 'frontier', stage: 2 };
      s.subs = { hostq: `${trap ? 4 : 3} host` };
      st('Ưu tiên ở frontier, lịch sự ở hàng đợi theo host', 'dns');
    },
  );

  r.step(
    {
      title: 'robots.txt: hỏi trước khi tải',
      note: (
        <>
          <p>
            Trước URL đầu tiên của một host, crawler tải <code>/robots.txt</code> và cache ~24 giờ. <code>shop.vn</code> cấm <code>/cart</code>,{' '}
            <code>/search</code> và đòi <code>Crawl-delay: 2</code>. URL bị cấm bị loại ngay, không tốn request.
          </p>
          <p>
            Không cache robots.txt thì mỗi trang tốn thêm một request: gấp đôi tải lên site người ta. robots.txt trả 5xx thì coi như cấm tạm thời;
            trả 404 thì coi như được phép.
          </p>
        </>
      ),
      code: 'frontier:@robots',
      log: [log.net('GET shop.vn/robots.txt → 200'), log.app('cache robots shop.vn 24h, delay=2s')],
    },
    () => {
      s.phase = 3;
      arch(['robots', 'fetch']);
      s.pkts = [{ key: 'rb', at: 'robots', layers: ['robots', '.txt'] }];
      s.panel = { k: 'robots', dns: false };
      s.subs = {};
      st('robots.txt: luật của chủ site, cache theo host');
    },
  );

  r.step(
    {
      title: 'DNS cache',
      note: (
        <>
          <p>
            ~{Math.round(E.qps)} trang/s, nếu mỗi trang hỏi DNS thì resolver công cộng sẽ chậm (50–200 ms) và có thể chặn. Crawler chạy resolver riêng
            và cache theo TTL. Nhờ hàng đợi theo host, các URL cùng host dùng chung kết quả DNS và kết nối keep-alive.
          </p>
          <p>Các thư viện HTTP mặc định thường gọi <code>getaddrinfo</code> đồng bộ: ở quy mô này nó trở thành nút cổ chai ẩn.</p>
        </>
      ),
      log: log.os('dns cache: shop.vn → 203.0.113.7 (TTL 300)'),
    },
    () => {
      s.panel = { k: 'robots', dns: true };
      s.pkts = [{ key: 'rb', at: 'robots', layers: ['DNS', 'hit'] }];
      st('Cache DNS và giữ kết nối: bớt hàng trăm ms mỗi trang', 'ok');
    },
  );

  r.step(
    {
      title: 'Chọn host đã tới lượt',
      note: (
        <>
          <p>
            Worker hỏi frontier: host nào có <code>nextAt</code> nhỏ nhất và đã qua? Min-heap trả lời trong O(log n). Host được lấy ra <b>rời khỏi
            heap</b> cho tới khi tải xong, nên không có hai worker nào cùng gọi một host.
          </p>
          <p>Hàng nghìn worker, hàng triệu host: số host phải lớn hơn nhiều số worker thì worker mới luôn có việc mà mỗi host vẫn chậm rãi.</p>
        </>
      ),
      code: 'frontier:@heap',
      log: log.app('heap: tin.vn(t=0) shop.vn(t=0) blog.vn(t=0)'),
    },
    () => {
      arch(['hostq', 'fetch']);
      s.pkts = [{ key: 'fx', at: 'fetch', layers: ['GET', 'shop.vn'] }];
      s.panel = { k: 'frontier', stage: 3 };
      st('Mỗi host tại mỗi thời điểm chỉ một request', 'dns');
    },
  );

  r.step(
    {
      title: polite ? 'Tải trang, giãn cách theo host' : 'Không giới hạn: dồn vào một host',
      note: polite ? (
        <>
          <p>
            Tải xong, host được đặt lại <code>nextAt = now + delay</code> với delay = max(1 s, 10 × thời gian phản hồi, Crawl-delay). shop.vn phản hồi
            300 ms → giãn 3 s. Host khoẻ được gọi dày hơn, host yếu tự động được nhẹ tay.
          </p>
          <p>Trong 10 giây: tin.vn 10 request, shop.vn 4, blog.vn 5. Không site nào thấy crawler như một cuộc tấn công.</p>
        </>
      ) : (
        <>
          <p>
            Một hàng đợi FIFO chung, 8 worker lấy URL ở đầu hàng. Sitemap của shop.vn đổ vào 5 000 URL liền nhau, nên giây đầu cả 7 request bay vào
            shop.vn cùng lúc, giây sau 8 request nữa.
          </p>
          <p>Với 800 worker thật, đó là 800 request/giây vào một shop nhỏ: không khác gì DDoS.</p>
        </>
      ),
      code: 'frontier:@fetch,@delay',
      log: polite ? [log.net('GET shop.vn/sp/1 → 200 (300 ms)'), log.app('shop.vn nextAt += 3 s')] : [log.net('GET shop.vn/sp/1..7 cùng lúc'), log.warn('shop.vn: 429 Too Many Requests')],
    },
    () => {
      arch(['fetch', 'hostq']);
      s.pkts = [{ key: 'fx', at: 'fetch', layers: polite ? ['GET', '1 req/host'] : ['GET ×7', 'shop.vn'] }];
      s.panel = { k: 'timeline', cols: 3 };
      s.subs = { fetch: polite ? 'mỗi host 1 luồng' : 'shop.vn: 429' };
      st(polite ? 'Mỗi host một nhịp riêng, tự giãn theo tốc độ phản hồi' : 'shop.vn trả 429 sau 1 giây', polite ? 'ok' : 'danger');
    },
  );

  r.step(
    {
      title: polite ? 'Lịch sự mà vẫn nhanh' : 'Hậu quả: bị chặn',
      note: polite ? (
        <>
          <p>
            Tổng thông lượng đến từ <b>số host</b>, không từ tốc độ mỗi host: 400 trang/s = 400+ host mỗi giây một trang. Gặp 429 hoặc 503 có{' '}
            <code>Retry-After</code> thì lùi hẳn vài phút.
          </p>
          <p>Thêm User-Agent rõ ràng kèm trang giới thiệu bot để chủ site liên hệ được, thay vì chặn cả dải IP.</p>
        </>
      ) : (
        <>
          <p>
            shop.vn trả 429, rồi firewall chặn hẳn dải IP crawler: từ giây thứ 2 mọi request tới shop.vn đều lỗi, 5 000 URL kẹt lại. Trong khi đó
            tin.vn và blog.vn gần như không được gọi vì URL của chúng nằm sau đống URL shop.vn trong hàng FIFO.
          </p>
          <p>Vừa bất lịch sự vừa chậm. Chọn "giới hạn theo host" để so sánh.</p>
        </>
      ),
      log: polite ? log.ok('10 s: tin 10 · shop 4 · blog 5 request') : [log.warn('shop.vn: IP 198.51.100.0/24 bị chặn'), log.warn('tin.vn, blog.vn: đói')],
    },
    () => {
      s.panel = { k: 'timeline', cols: 10 };
      st(polite ? 'Nhanh nhờ nhiều host, không nhờ dồn một host' : 'Bị chặn IP; host khác bị bỏ đói', polite ? 'ok' : 'danger');
    },
  );

  /* ================= 5. Lọc URL ================= */
  r.step(
    {
      title: 'Parser trích link',
      note: (
        <>
          <p>
            Parser đọc HTML (chấp nhận HTML hỏng), lấy <code>&lt;a href&gt;</code>, <code>&lt;link rel=canonical&gt;</code>, tôn trọng{' '}
            <code>rel=nofollow</code> và thẻ <code>meta robots</code>. Link tương đối được ghép với URL trang.
          </p>
          <p>Trang chủ tin.vn có 7 link; nhưng nhiều link chỉ là cùng một trang viết khác đi.</p>
        </>
      ),
      log: log.app('tin.vn/ → 7 link'),
    },
    () => {
      s.phase = 4;
      arch(['fetch', 'parse']);
      s.pkts = [{ key: 'pg', at: 'parse', layers: ['HTML', 'tin.vn/'] }];
      s.panel = { k: 'links' };
      s.subs = { fetch: META.fetch.sub };
      st('Một trang → hàng chục link, nhiều cái trùng nhau', 'app');
    },
  );

  r.step(
    {
      title: 'Chuẩn hoá URL',
      note: (
        <>
          <p>
            Trước khi hỏi "đã thấy chưa", mọi URL được đưa về dạng chuẩn: host viết thường, bỏ cổng mặc định, bỏ <code>#fragment</code>, bỏ{' '}
            <code>utm_*</code>, bỏ session id, sắp xếp tham số, giải <code>../</code>.
          </p>
          <p>
            Không chuẩn hoá thì <code>HTTPS://TIN.vn:443/a/1#binh-luan</code> và <code>https://tin.vn/a/1</code> là hai URL "khác nhau": cùng một trang bị
            tải nhiều lần.
          </p>
        </>
      ),
      code: at('rules.txt', '# Chuẩn hoá..giải /./'),
      log: log.app('7 link → 4 URL chuẩn, 1 bỏ (mailto)'),
    },
    () => {
      arch(['parse', 'filter']);
      s.pkts = [{ key: 'pg', at: 'filter', layers: ['4 URL'] }];
      s.panel = { k: 'normalize' };
      st('Chuẩn hoá trước, khử trùng sau', 'kernel');
    },
  );

  r.step(
    {
      title: 'Đã thấy chưa? Bloom filter',
      note: (
        <>
          <p>
            Bloom filter là mảng bit + k hàm băm. Thêm URL: bật k bit. Kiểm tra: nếu <b>có một bit bằng 0</b> thì URL <b>chắc chắn mới</b>; nếu mọi
            bit đều 1 thì "có lẽ đã thấy".
          </p>
          <p>
            <code>tin.vn/a/1</code> có bit 11 = 0 → mới, vào frontier và bật bit 11. <code>shop.vn/sp/1</code> (sau khi bỏ <code>?utm</code>) có đủ 3
            bit → đã thấy, bỏ qua.
          </p>
        </>
      ),
      log: [log.ok('tin.vn/a/1: mới → frontier'), log.app('shop.vn/sp/1: đã thấy → bỏ')],
    },
    () => {
      s.panel = { k: 'bloom', stage: 1 };
      s.pkts = [{ key: 'pg', at: 'filter', layers: ['Bloom', '3 bit'] }];
      st('Bit 0 → chắc chắn mới; đủ bit 1 → có lẽ đã thấy');
    },
  );

  r.step(
    {
      title: 'Cái giá của Bloom: dương tính giả',
      note: (
        <>
          <p>
            <code>blog.vn/x</code> chưa từng được tải, nhưng 3 bit của nó tình cờ đều đã bị URL khác bật. Bloom nói "đã thấy" → crawler <b>bỏ sót</b>{' '}
            trang này. Ở cấu hình 1%, cứ 100 URL mới thì sót ~1.
          </p>
          <p>
            Với crawler, bỏ sót 1% là chấp nhận được (trang quan trọng còn được link từ nhiều nơi khác); đổi lại tiết kiệm {Math.round(E.hashGB)} →{' '}
            {Math.round(E.bloomGB)} GB RAM. Bloom <b>không bao giờ âm tính giả</b>: không có chuyện tải một URL hai lần vì Bloom.
          </p>
        </>
      ),
      log: log.warn('blog.vn/x: dương tính giả → bỏ sót'),
    },
    () => {
      s.panel = { k: 'bloom', stage: 2 };
      st('Bloom: tiết kiệm RAM, đổi bằng việc bỏ sót ~1% URL', 'danger');
    },
  );

  /* ================= 6. Nội dung ================= */
  r.step(
    {
      title: 'Khử trùng lặp nội dung',
      note: (
        <>
          <p>
            URL khác nhau vẫn có thể cùng nội dung: trang mirror, bản in, <code>http</code>/<code>https</code>. ~25–30% trang trên web là bản sao.
          </p>
          <p>
            <b>Trùng hệt</b>: so SHA-256 của nội dung đã bỏ khoảng trắng. <b>Gần trùng</b> (khác mỗi quảng cáo, ngày giờ): <b>simhash</b> 64 bit,
            hai trang có khoảng cách Hamming ≤ 3 coi như một. Bản sao không lưu lại, chỉ ghi "trùng với X".
          </p>
        </>
      ),
      log: [log.app('blog-mirror.vn/x: SHA-256 trùng blog.vn/x'), log.app('tin.vn/a/1?print=1: Hamming 2 → gần trùng')],
    },
    () => {
      s.phase = 5;
      arch(['parse', 'dedup']);
      s.pkts = [{ key: 'ct', at: 'dedup', layers: ['simhash'] }];
      s.panel = { k: 'simhash' };
      st('Checksum cho trùng hệt, simhash cho gần trùng', 'kernel');
    },
  );

  r.step(
    {
      title: 'Lưu trang',
      note: (
        <>
          <p>
            Nội dung gộp thành file <b>WARC</b> lớn (~1 GB, nén gzip theo từng bản ghi) trên object storage: hàng tỷ file nhỏ là cơn ác mộng cho bất kỳ
            hệ thống lưu trữ nào. Metadata (URL, thời điểm, mã trả về, hash, simhash, vị trí trong WARC, lịch crawl lại) vào một DB key-value chia
            shard theo URL.
          </p>
          <p>Hệ thống đánh chỉ mục đọc WARC theo lô, không đụng tới crawler.</p>
        </>
      ),
      log: log.ok('warc-000187.gz offset 7340032 len 18211'),
    },
    () => {
      arch(['dedup', 'store']);
      s.pkts = [{ key: 'ct', at: 'store', layers: ['WARC'] }];
      s.panel = { k: 'store' };
      st('Gom thành file lớn; metadata tách riêng', 'ok');
    },
  );

  /* ================= 7. Bẫy ================= */
  r.step(
    {
      title: trap ? 'Bẫy: lịch vô hạn' : 'Bẫy crawler là gì',
      note: trap ? (
        <>
          <p>
            <code>lich.vn/2026/12</code> có nút "tháng sau" → <code>/2027/01</code> → <code>/2027/02</code>… mãi mãi. Mỗi trang đều "mới" theo Bloom,
            nội dung khác nhau một chút. Sau một ngày crawler đã tải 50 000 trang lịch rỗng.
          </p>
          <p>
            Cùng họ: session id trong URL (<code>;jsessionid=A1</code>, <code>;jsessionid=B7</code>: mỗi lần tải sinh link mới), đường dẫn lặp{' '}
            <code>/a/b/a/b/a/b</code>, bộ lọc tìm kiếm tổ hợp vô hạn.
          </p>
        </>
      ) : (
        <>
          <p>
            Bẫy là các trang sinh ra URL mới vô hạn: lịch có nút "tháng sau", session id trong URL, đường dẫn lặp <code>/a/b/a/b</code>, bộ lọc
            tìm kiếm tổ hợp. Mỗi URL đều "mới" nên Bloom không chặn được.
          </p>
          <p>Bật "có bẫy crawler" trong tab Thử nghiệm để xem crawler bị kéo vào như thế nào.</p>
        </>
      ),
      log: trap ? [log.warn('lich.vn: 50 000 trang/ngày, độ sâu 600'), log.warn('frontier lich.vn: +1 mỗi trang')] : log.app('không có bẫy trong lần chạy này'),
    },
    () => {
      s.phase = 6;
      arch(trap ? ['filter', 'front', 'hostq'] : ['filter']);
      s.pkts = trap ? [{ key: 'tr', at: 'front', layers: ['/2027/02', '…'] }] : [];
      s.panel = { k: 'trap', stage: 1 };
      s.subs = trap ? { hostq: 'lich.vn: vô hạn' } : {};
      st(trap ? 'Bloom không cứu được: mọi URL đều mới thật' : 'Bẫy: URL mới vô hạn, nội dung vô nghĩa', trap ? 'danger' : 'muted');
    },
  );

  r.step(
    {
      title: 'Phòng bẫy bằng ngân sách',
      note: (
        <>
          <p>
            Không có thuật toán phát hiện mọi bẫy, nên dùng <b>ngân sách</b>: độ sâu tối đa tính từ seed, số trang mỗi host mỗi ngày (theo độ quan
            trọng của host), độ dài URL, số lần lặp một đoạn path, và số trang gần trùng (simhash) trên cùng host.
          </p>
          <p>
            {trap
              ? 'lich.vn chạm max_depth 20 và near_dup 200 → ngừng mở rộng host này; đánh dấu để người vận hành xem.'
              : 'Ngân sách theo host còn bảo vệ crawler khỏi một site khổng lồ chiếm hết công suất.'}
          </p>
        </>
      ),
      code: at('rules.txt', '# Chặn bẫy..near_dup_per_host'),
      log: trap ? log.ok('lich.vn: dừng ở độ sâu 20 (max_depth)') : log.app('ngân sách: 50 000 trang/host/ngày'),
    },
    () => {
      s.panel = { k: 'trap', stage: 2 };
      s.pkts = [];
      s.subs = trap ? { hostq: 'lich.vn: dừng' } : {};
      st('Mỗi host một ngân sách: bẫy chỉ tốn tối đa phần của nó', 'ok');
    },
  );

  r.step(
    {
      title: 'Lỗi mạng và mã trả về',
      note: (
        <>
          <p>
            Ở 400 trang/s, lỗi là chuyện mỗi giây: timeout, 5xx, DNS hỏng, HTML 50 MB. Mỗi loại một cách xử lý: thử lại với backoff, lùi cả host,
            hay đánh dấu chết. Redirect theo tối đa 5 bước và URL đích vẫn phải qua lọc URL.
          </p>
          <p>Luôn giới hạn kích thước tải (vd 2 MB) và thời gian, không thì vài trang khổng lồ giữ chặt kết nối của cả cụm.</p>
        </>
      ),
      log: [log.warn('blog.vn/z: timeout 10 s → thử lại sau 60 s'), log.app('tin.vn/old: 410 → đánh dấu chết')],
    },
    () => {
      arch(['fetch']);
      s.panel = { k: 'errors' };
      s.subs = {};
      st('Mỗi loại lỗi một chính sách; không thử lại vô hạn', 'kernel');
    },
  );

  /* ================= 8. Recrawl ================= */
  r.step(
    {
      title: 'Crawl lại theo tần suất thay đổi',
      note: (
        <>
          <p>
            Trang chủ báo đổi mỗi 15 phút, bài viết cũ gần như không đổi. Mỗi lần crawl lại, so hash: đổi thì rút ngắn chu kỳ, không đổi thì kéo dài
            (ví dụ ×2, giới hạn 1 giờ … 60 ngày). Ngân sách crawl lại dồn vào trang hay đổi và quan trọng.
          </p>
          <p>
            Dùng <code>If-None-Match</code>/<code>If-Modified-Since</code>: trang không đổi trả <b>304</b>, không tốn băng thông. Sitemap có{' '}
            <code>lastmod</code> cũng là gợi ý rẻ.
          </p>
        </>
      ),
      log: [log.net('GET tin.vn/a/1 If-None-Match → 304'), log.app('tin.vn/a/1: chu kỳ 7 → 14 ngày')],
    },
    () => {
      s.phase = 7;
      arch(['store', 'front']);
      s.panel = { k: 'recrawl' };
      s.pkts = [{ key: 'rc', at: 'front', layers: ['recrawl'] }];
      st('Chu kỳ crawl lại thích nghi theo lịch sử thay đổi', 'dns');
    },
  );

  r.step(
    {
      title: 'Scale ngang: chia theo host',
      note: (
        <>
          <p>
            Chạy 16 node crawler, mỗi node sở hữu một phần host theo <b>hash(host)</b> trên vòng consistent hashing. Mọi URL của <code>shop.vn</code> luôn
            về đúng một node, nên luật lịch sự vẫn chỉ cần kiểm tra cục bộ.
          </p>
          <p>
            Link tìm được trên node A thuộc host của node B → gom lô gửi sang B. Bloom filter và frontier cũng chia theo host. Thêm node chỉ chuyển
            một phần host, frontier lưu bền trên đĩa để node chết không mất URL.
          </p>
        </>
      ),
      log: log.app('hash(shop.vn) → node 3; hash(tin.vn) → node 11'),
    },
    () => {
      arch([...NODES]);
      s.panel = { k: 'shard' };
      s.pkts = [];
      st('Một host = một node: lịch sự không cần khoá phân tán', 'ok');
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Frontier hai tầng (ưu tiên → hàng đợi theo host + heap nextAt), robots.txt và DNS có cache, delay thích nghi, parser + chuẩn hoá URL +
            Bloom, khử trùng nội dung bằng checksum/simhash, WARC lên object storage, ngân sách chống bẫy, recrawl thích nghi, chia node theo host.
          </p>
          <p>Thử đổi: bỏ giới hạn theo host (xem 429 và host bị bỏ đói), bật bẫy crawler (xem ngân sách cứu crawler).</p>
        </>
      ),
      log: log.ok('xong: frontier → fetch → parse → lọc → frontier'),
    },
    () => {
      arch([...NODES]);
      s.panel = { k: 'none' };
      st('Crawler tốt = lịch sự + không trùng + không sa bẫy + đúng ưu tiên', 'ok');
    },
  );

  return r.frames;
}

/* ---------------- Hình vẽ ---------------- */

function PhaseBar({ phase }: { phase: number }) {
  return (
    <Html x={10} y={6} w={940} h={36}>
      <div style={{ display: 'flex', gap: 5, alignItems: 'center', whiteSpace: 'nowrap' }}>
        {PHASES.map((ph, i) => {
          const done = i < phase;
          const now = i === phase;
          return (
            <span
              key={ph}
              style={{
                padding: '2px 9px',
                borderRadius: 999,
                fontSize: 13.5,
                border: `1.5px solid ${now ? 'var(--c-dns)' : done ? 'var(--c-ok)' : 'var(--line-2)'}`,
                background: now ? 'var(--c-dns)' : 'transparent',
                color: now ? 'var(--bg)' : done ? 'var(--c-ok)' : 'var(--muted)',
              }}
            >
              {done ? '✓ ' : ''}
              {i + 1}. {ph}
            </span>
          );
        })}
      </div>
    </Html>
  );
}

const card = (tone: Tone, on = true): CSSProperties => ({
  border: `${on ? 2 : 1.5}px solid var(--c-${tone})`,
  borderRadius: 12,
  padding: '6px 12px',
  background: 'var(--panel)',
  opacity: on ? 1 : 0.35,
});
const mono: CSSProperties = { fontFamily: 'var(--mono)', fontSize: 11.5 };

function ReqView({ req }: { req: number }) {
  const ul: CSSProperties = { margin: '4px 0 0', paddingLeft: 18 };
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gap: 10 }}>
        <div style={card('dns')}>
          <b>Đề bài:</b> "Thiết kế web crawler cho công cụ tìm kiếm: 1 tỷ trang HTML mỗi tháng, lưu để đánh chỉ mục, bản lưu không quá cũ."
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 0.8fr', gap: 10 }}>
          <div style={card('app', req >= 1)}>
            <b>Chức năng</b>
            <ul style={ul}>
              <li>Nhận seed URL, sitemap</li>
              <li>Tải trang, trích link</li>
              <li>Lưu nội dung + metadata</li>
              <li>Crawl lại trang đã cũ</li>
            </ul>
          </div>
          <div style={card('kernel', req >= 1)}>
            <b>Phi chức năng</b>
            <ul style={ul}>
              <li>Lịch sự, tôn trọng robots.txt</li>
              <li>Bền trước HTML hỏng, site chậm, bẫy</li>
              <li>Không tải trùng</li>
              <li>Ưu tiên trang quan trọng</li>
              <li>Mở rộng ngang</li>
            </ul>
          </div>
          <div style={card('muted', req >= 1)}>
            <b>Ngoài phạm vi</b>
            <ul style={ul}>
              <li>Render JavaScript</li>
              <li>Ảnh, video, PDF</li>
              <li>Đánh chỉ mục, xếp hạng</li>
            </ul>
          </div>
        </div>
        <div style={{ ...card('ok', req >= 1), fontSize: 14 }}>
          <b>Câu nên hỏi lại:</b> chỉ HTML hay cả tài liệu? một ngôn ngữ hay toàn web? độ tươi mong muốn cho trang tin tức? có cần render JS không?
          lưu bao lâu? ngân sách băng thông và số IP?
        </div>
      </div>
    </Html>
  );
}

function EstView({ n }: { n: number }) {
  const th: CSSProperties = { textAlign: 'left', padding: '3px 8px', color: 'var(--muted)', fontWeight: 400 };
  const td: CSSProperties = { padding: '4px 8px', borderTop: '1px solid var(--line-2)', verticalAlign: 'top' };
  const hi = n === 3 ? [0, 1, 2] : [3, 4, 5];
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ ...card('dns'), padding: '6px 10px' }}>
        <div style={{ marginBottom: 4 }}>
          <b>Giả định:</b> 1 tỷ trang/tháng · trang 100 KB · 2 s mỗi trang (DNS + TLS + server) · ~10 tỷ URL khác nhau đã thấy
        </div>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5 }}>
          <thead>
            <tr>
              <th style={{ ...th, width: 100 }}>Đại lượng</th>
              <th style={{ ...th, width: 250 }}>Phép tính</th>
              <th style={{ ...th, width: 220 }}>Kết quả</th>
              <th style={th}>→ Hệ quả thiết kế</th>
            </tr>
          </thead>
          <tbody>
            {EST_ROWS.map((row, i) => (
              <tr
                key={row.what}
                style={{
                  opacity: i < n ? 1 : 0.15,
                  background: hi.includes(i) && i < n ? 'color-mix(in srgb, var(--c-dns) 14%, transparent)' : undefined,
                }}
              >
                <td style={td}>{row.what}</td>
                <td style={{ ...td, fontFamily: 'var(--mono)', fontSize: 11.5 }}>{row.calc}</td>
                <td style={{ ...td, fontWeight: 700 }}>{row.val}</td>
                <td style={td}>{row.so}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Html>
  );
}

/** Bit đã bật trước khi kiểm tra (do các URL đã thấy). */
const BLOOM_INIT = [3, 5, 9, 17, 25, 29];

function ZoomPanel({ p, polite, trap }: { p: Panel; polite: boolean; trap: boolean }) {
  const box: CSSProperties = { ...card('dns'), height: 396, boxSizing: 'border-box', overflow: 'hidden' };
  const td: CSSProperties = { padding: '3px 6px', borderTop: '1px solid var(--line-2)' };
  const th: CSSProperties = { textAlign: 'left', padding: '2px 6px', color: 'var(--muted)', fontWeight: 400 };
  const chip = (t: string, tone: Tone = 'app') => (
    <span
      key={t}
      style={{
        ...mono,
        display: 'inline-block',
        padding: '1px 6px',
        margin: '2px 4px 2px 0',
        borderRadius: 6,
        border: `1.5px solid var(--c-${tone})`,
        background: `color-mix(in srgb, var(--c-${tone}) 12%, transparent)`,
      }}
    >
      {t}
    </span>
  );
  const table = (head: string[], rows: ReactNode[][], hl: number[] = [], fs = 13.5) => (
    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: fs, marginTop: 6 }}>
      <thead>
        <tr>
          {head.map((h) => (
            <th key={h} style={th}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((rw, i) => (
          <tr key={i} style={{ background: hl.includes(i) ? 'color-mix(in srgb, var(--c-dns) 16%, transparent)' : undefined }}>
            {rw.map((c, j) => (
              <td key={j} style={{ ...td, ...(j > 0 ? {} : { whiteSpace: 'nowrap' }) }}>
                {c}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );

  if (p.k === 'frontier') {
    const front = (
      <div style={{ ...card('dns'), padding: '6px 10px' }}>
        <b>Hàng đợi ưu tiên</b>
        <div style={{ marginTop: 4 }}>
          <span style={{ display: 'inline-block', width: 64 }}>F1 (cao)</span>
          {p.stage === 1 ? [chip('tin.vn/'), chip('shop.vn/sp/1')] : <span style={{ color: 'var(--muted)' }}>(đã chia)</span>}
        </div>
        <div>
          <span style={{ display: 'inline-block', width: 64 }}>F2</span>
          {p.stage === 1 ? [chip('shop.vn/sp/2'), chip('shop.vn/sp/3'), chip('blog.vn/')] : <span style={{ color: 'var(--muted)' }}>(đã chia)</span>}
        </div>
        <div>
          <span style={{ display: 'inline-block', width: 64 }}>F3 (thấp)</span>
          {p.stage === 1 ? [chip('shop.vn/sp/4'), ...(trap ? [chip('lich.vn/2026/12')] : [])] : <span style={{ color: 'var(--muted)' }}>(đã chia)</span>}
        </div>
      </div>
    );
    const hosts: [string, string[], string][] = [
      ['tin.vn', ['/'], 't = 0'],
      ['shop.vn', ['/sp/1', '/sp/2', '/sp/3', '/sp/4'], 't = 0'],
      ['blog.vn', ['/'], 't = 0'],
      ...(trap ? ([['lich.vn', ['/2026/12'], 't = 0']] as [string, string[], string][]) : []),
    ];
    return (
      <div style={{ ...box, display: 'grid', gap: 8, alignContent: 'start' }}>
        {front}
        {p.stage >= 2 && (
          <div style={{ ...card('dns'), padding: '6px 10px' }}>
            <b>Hàng đợi theo host</b> <span style={{ color: 'var(--muted)' }}>(mỗi host một hàng, một luồng)</span>
            {table(
              ['Host', 'URL chờ', 'nextAt'],
              hosts.map(([h, us, t]) => [h, <span key={h}>{us.map((u) => chip(u, 'dns'))}</span>, p.stage === 3 && h === 'shop.vn' ? 'đang tải' : t]),
              p.stage === 3 ? [1] : [],
            )}
          </div>
        )}
        {p.stage === 3 && <div style={{ fontSize: 14 }}>Heap trả host có nextAt nhỏ nhất đã tới hạn; host đó rời heap tới khi tải xong.</div>}
      </div>
    );
  }
  if (p.k === 'robots')
    return (
      <div style={{ ...box, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, alignContent: 'start' }}>
        <div style={{ ...card(p.dns ? 'muted' : 'net', !p.dns), padding: '6px 10px' }}>
          <b>shop.vn/robots.txt</b>
          <div style={{ ...mono, lineHeight: 1.6, marginTop: 4 }}>
            <div>User-agent: *</div>
            <div style={{ color: 'var(--c-danger)' }}>Disallow: /cart</div>
            <div style={{ color: 'var(--c-danger)' }}>Disallow: /search</div>
            <div style={{ color: 'var(--c-kernel)' }}>Crawl-delay: 2</div>
            <div>Sitemap: …/sitemap.xml</div>
          </div>
        </div>
        <div style={{ ...card(p.dns ? 'muted' : 'net', !p.dns), padding: '6px 10px', fontSize: 14 }}>
          <b>Quyết định</b>
          <div style={{ marginTop: 4 }}>/sp/1 → <span style={{ color: 'var(--c-ok)' }}>được</span></div>
          <div>/cart?id=9 → <span style={{ color: 'var(--c-danger)' }}>cấm</span></div>
          <div>/search?q=áo → <span style={{ color: 'var(--c-danger)' }}>cấm</span></div>
          <div style={{ marginTop: 4, color: 'var(--muted)' }}>404 → coi như được; 5xx → tạm cấm</div>
        </div>
        <div style={{ gridColumn: '1 / 3', ...card(p.dns ? 'net' : 'muted', true), padding: '6px 10px' }}>
          <b>Cache theo host</b>
          {table(
            ['Host', 'robots', 'hết hạn', 'DNS', 'TTL'],
            [
              ['tin.vn', 'cho phép hết', '24 h', '198.51.100.20', '300 s'],
              ['shop.vn', '2 Disallow, delay 2', '24 h', '203.0.113.7', '300 s'],
              ['blog.vn', '404 → cho phép', '24 h', '192.0.2.44', '60 s'],
            ],
            p.dns ? [0, 1, 2] : [1],
          )}
        </div>
      </div>
    );
  if (p.k === 'timeline') {
    const data = polite ? TL_HOST : TL_NONE;
    return (
      <div style={box}>
        <b>Request mỗi giây theo host</b> <span style={{ color: 'var(--muted)' }}>{polite ? '(giới hạn theo host)' : '(FIFO chung, 8 worker)'}</span>
        <table style={{ borderCollapse: 'collapse', fontSize: 13.5, marginTop: 8 }}>
          <thead>
            <tr>
              <th style={{ ...th, width: 70 }}>Host</th>
              {Array.from({ length: 10 }).map((_, i) => (
                <th key={i} style={{ ...th, width: 42, textAlign: 'center' }}>
                  {i}s
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Object.entries(data).map(([h, row]) => (
              <tr key={h}>
                <td style={{ padding: '3px 4px', fontWeight: 700 }}>{h}</td>
                {row.map((c, i) => {
                  const shown = i < p.cols;
                  const bad = c.includes('✗') || Number(c) > 2;
                  return (
                    <td key={i} style={{ padding: 2 }}>
                      <div
                        style={{
                          height: 28,
                          lineHeight: '28px',
                          textAlign: 'center',
                          borderRadius: 6,
                          fontWeight: 700,
                          opacity: shown ? 1 : 0.15,
                          color: bad ? 'var(--c-danger)' : 'var(--c-ok)',
                          border: `1.5px solid ${c && shown ? (bad ? 'var(--c-danger)' : 'var(--c-ok)') : 'var(--line-2)'}`,
                          background: c && shown ? `color-mix(in srgb, var(--c-${bad ? 'danger' : 'ok'}) 14%, transparent)` : 'transparent',
                        }}
                      >
                        {shown ? c : ''}
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        <div style={{ marginTop: 10, fontSize: 14 }}>
          {polite
            ? 'delay = max(1 s, 10 × thời gian phản hồi, Crawl-delay): tin.vn 100 ms → 1 s, blog.vn 150 ms → 1.5 s, shop.vn 300 ms → 3 s.'
            : 'Không có khái niệm host: 7–8 request/giây vào shop.vn, ✗ = 429 rồi bị chặn IP. tin.vn, blog.vn chờ sau đống URL shop.vn.'}
        </div>
      </div>
    );
  }
  if (p.k === 'links')
    return (
      <div style={box}>
        <b>Link trích từ tin.vn/</b>
        {table(
          ['href trong HTML', 'Ghi chú'],
          [
            ['HTTPS://TIN.vn:443/a/1#binh-luan', 'tuyệt đối, viết hoa, có fragment'],
            ['/a/1', 'tương đối → https://tin.vn/a/1'],
            ['/a/2?utm_source=fb&id=7', 'có tham số theo dõi'],
            ['https://shop.vn/sp/1?utm_medium=ad', 'host khác'],
            ['https://blog.vn/x/../y/', 'có ../'],
            ['mailto:toasoan@tin.vn', 'không phải http'],
            [trap ? 'https://lich.vn/2026/12' : 'javascript:void(0)', trap ? 'trang lịch' : 'không phải http'],
          ].map((rw) => [<span key={rw[0]} style={mono}>{rw[0]}</span>, rw[1]]),
        )}
      </div>
    );
  if (p.k === 'normalize')
    return (
      <div style={box}>
        <b>Chuẩn hoá</b>
        {table(
          ['Gốc', 'Sau chuẩn hoá'],
          [
            ['HTTPS://TIN.vn:443/a/1#binh-luan', 'https://tin.vn/a/1'],
            ['/a/1', 'https://tin.vn/a/1  (trùng dòng trên)'],
            ['/a/2?utm_source=fb&id=7', 'https://tin.vn/a/2?id=7'],
            ['shop.vn/sp/1?utm_medium=ad', 'https://shop.vn/sp/1'],
            ['blog.vn/x/../y/', 'https://blog.vn/y/'],
            ['mailto:toasoan@tin.vn', '(bỏ)'],
          ].map((rw) => [<span key={rw[0]} style={mono}>{rw[0]}</span>, <span key={rw[1]} style={{ ...mono, color: 'var(--c-kernel)' }}>{rw[1]}</span>]),
          [1],
          13,
        )}
        <div style={{ marginTop: 8, fontSize: 14 }}>
          Thêm: sắp xếp tham số (<span style={mono}>?b=2&amp;a=1</span> → <span style={mono}>?a=1&amp;b=2</span>), bỏ <span style={mono}>;jsessionid=…</span>, tôn trọng{' '}
          <span style={mono}>rel=canonical</span>.
        </div>
      </div>
    );
  if (p.k === 'bloom') {
    const checks =
      p.stage === 1
        ? [
            { url: 'tin.vn/a/1', bits: [3, 11, 25], res: 'bit 11 = 0 → mới', tone: 'ok' as Tone },
            { url: 'shop.vn/sp/1', bits: [5, 17, 29], res: 'đủ 3 bit → đã thấy', tone: 'muted' as Tone },
          ]
        : [{ url: 'blog.vn/x', bits: [9, 17, 25], res: 'đủ 3 bit → "đã thấy" (sai!)', tone: 'danger' as Tone }];
    const set = new Set([...BLOOM_INIT, ...(p.stage === 2 ? [11] : [])]);
    const probe = new Set(checks.flatMap((c) => c.bits));
    return (
      <div style={box}>
        <b>Bloom filter</b> <span style={{ color: 'var(--muted)' }}>m = 32 bit, k = 3 hàm băm (minh hoạ; thật: 96 tỷ bit, k = 7)</span>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(16, 1fr)', gap: 3, marginTop: 8 }}>
          {Array.from({ length: 32 }).map((_, i) => (
            <div
              key={i}
              style={{
                ...mono,
                height: 34,
                borderRadius: 5,
                textAlign: 'center',
                fontSize: 10.5,
                lineHeight: '15px',
                paddingTop: 2,
                boxSizing: 'border-box',
                border: `1.5px solid ${probe.has(i) ? 'var(--c-kernel)' : 'var(--line-2)'}`,
                background: set.has(i) ? 'color-mix(in srgb, var(--c-dns) 30%, transparent)' : 'transparent',
              }}
            >
              <div>{set.has(i) ? 1 : 0}</div>
              <div style={{ color: 'var(--muted)' }}>{i}</div>
            </div>
          ))}
        </div>
        {table(
          ['URL (đã chuẩn hoá)', 'h1, h2, h3', 'Kết quả'],
          checks.map((c) => [<span key={c.url} style={mono}>{c.url}</span>, c.bits.join(', '), <b key="r" style={{ color: `var(--c-${c.tone})` }}>{c.res}</b>]),
        )}
        <div style={{ marginTop: 8, fontSize: 14 }}>
          {p.stage === 1
            ? 'Bit tô màu = đã bật bởi URL cũ. Viền đậm = bit đang kiểm tra.'
            : `Bit 9 (tin.vn/), 17 (shop.vn/sp/1), 25 (tin.vn/) do URL khác bật. Tỉ lệ sai ≈ (1 − e^(−kn/m))^k; 1% cần ${E.bitsPer.toFixed(1)} bit mỗi URL.`}
        </div>
      </div>
    );
  }
  if (p.k === 'simhash')
    return (
      <div style={box}>
        <b>Trùng hệt: SHA-256</b>
        {table(
          ['URL', 'SHA-256 (nội dung đã chuẩn hoá)'],
          [
            [<span key="a" style={mono}>blog.vn/x</span>, <span key="b" style={mono}>4be1…c09a</span>],
            [<span key="c" style={mono}>blog-mirror.vn/x</span>, <span key="d" style={{ ...mono, color: 'var(--c-danger)' }}>4be1…c09a → trùng</span>],
          ],
        )}
        <div style={{ marginTop: 10 }}>
          <b>Gần trùng: simhash 64 bit</b>
        </div>
        {table(
          ['URL', 'simhash'],
          [
            [<span key="a" style={mono}>tin.vn/a/1</span>, <span key="b" style={mono}>9f3a 51c2 7be0 0d14</span>],
            [<span key="c" style={mono}>tin.vn/a/1?print=1</span>, <span key="d" style={mono}>9f3a 51c2 7ba0 0d16</span>],
          ],
        )}
        <div style={{ marginTop: 8, fontSize: 14 }}>
          Khác 2 bit (e0/a0, 14/16) → Hamming = 2 ≤ 3 → coi là một trang. SHA-256 của hai trang này khác hẳn vì header, ngày giờ khác. Simhash giữ
          tính "gần": nội dung gần nhau → vân tay gần nhau.
        </div>
      </div>
    );
  if (p.k === 'store')
    return (
      <div style={box}>
        <b>Bản ghi metadata</b> <span style={{ color: 'var(--muted)' }}>(key-value, chia shard theo URL)</span>
        {table(
          ['Trường', 'Giá trị'],
          [
            ['url', 'https://tin.vn/a/1'],
            ['fetched_at', '2026-12-04T09:12:44Z'],
            ['status / bytes', '200 / 81 422'],
            ['sha256 / simhash', '7d0c…e12f / 9f3a51c27be00d14'],
            ['warc', 'warc-000187.gz @7340032 +18211'],
            ['etag', '"a1b2c3"'],
            ['next_crawl_at', '+7 ngày'],
          ].map((rw) => [rw[0], <span key={rw[0]} style={mono}>{rw[1]}</span>]),
        )}
        <div style={{ marginTop: 8, fontSize: 14 }}>WARC: nhiều bản ghi nối đuôi trong file ~1 GB; đọc một trang = range request (offset, độ dài).</div>
      </div>
    );
  if (p.k === 'trap') {
    const rows: string[][] = trap
      ? [
          ['lich.vn/2026/12', '1', '1'],
          ['lich.vn/2027/01', '2', '2'],
          ['lich.vn/2027/02', '3', '3'],
          ['…', '…', '…'],
          [p.stage === 1 ? 'lich.vn/2076/12' : 'lich.vn/2028/08', p.stage === 1 ? '600' : '20', p.stage === 1 ? '50 000' : '20 → dừng'],
        ]
      : [
          ['shop.vn/sp/1;jsessionid=A1', '1', 'URL mới mỗi lần tải'],
          ['shop.vn/sp/1;jsessionid=B7', '1', 'cùng trang'],
          ['site.vn/a/b/a/b/a/b/a/b', '8', 'path lặp'],
        ];
    return (
      <div style={box}>
        <b>{trap ? 'Bẫy lịch vô hạn' : 'Các dạng bẫy'}</b>
        {table(trap ? ['URL', 'Độ sâu', 'Trang của host'] : ['URL', 'Độ sâu', 'Vấn đề'], rows.map((rw) => [<span key={rw[0]} style={mono}>{rw[0]}</span>, rw[1], rw[2]]), trap ? [4] : [])}
        {p.stage === 2 && (
          <>
            <div style={{ marginTop: 10 }}>
              <b>Ngân sách chống bẫy</b>
            </div>
            <div style={{ ...mono, lineHeight: 1.6, marginTop: 2 }}>
              <div>max_depth_from_seed = 20</div>
              <div>max_pages_per_host = 50 000/ngày (theo độ quan trọng)</div>
              <div>max_url_length = 256 · max_repeat_segment = 3</div>
              <div>near_dup_per_host = 200 (simhash)</div>
            </div>
          </>
        )}
      </div>
    );
  }
  if (p.k === 'errors')
    return (
      <div style={box}>
        <b>Chính sách theo loại lỗi</b>
        {table(
          ['Kết quả', 'Xử lý'],
          [
            ['timeout / reset', 'thử lại sau 60 s, ×2 mỗi lần, tối đa 3'],
            ['5xx', 'thử lại sau; lùi cả host nếu nhiều'],
            ['429 / 503 + Retry-After', 'lùi cả host theo Retry-After'],
            ['301 / 302', 'theo tối đa 5 bước, URL đích qua lọc URL'],
            ['404 / 410', 'đánh dấu chết, thưa dần crawl lại'],
            ['DNS NXDOMAIN', 'đánh dấu host chết, thử lại sau 1 ngày'],
            ['> 2 MB / không phải HTML', 'cắt / bỏ, không parse'],
          ],
          [],
          13.5,
        )}
      </div>
    );
  if (p.k === 'recrawl')
    return (
      <div style={box}>
        <b>Lịch crawl lại thích nghi</b>
        {table(
          ['Trang', 'Lần trước', 'Chu kỳ'],
          [
            ['tin.vn/ (trang chủ báo)', 'đổi', '30 → 15 phút'],
            ['tin.vn/a/1 (bài viết)', '304 không đổi', '7 → 14 ngày'],
            ['shop.vn/sp/1 (giá)', 'đổi', '1 ngày'],
            ['blog.vn/y/', 'không đổi 5 lần', '60 ngày (trần)'],
          ],
          [1],
        )}
        <div style={{ marginTop: 10, fontSize: 14 }}>
          Quy tắc: đổi → chu kỳ ÷ 2, không đổi → × 2, kẹp trong [15 phút, 60 ngày], nhân thêm theo độ quan trọng. Recrawl dùng chung frontier với URL mới
          và chung ngân sách lịch sự của host.
        </div>
      </div>
    );
  if (p.k === 'shard')
    return (
      <div style={box}>
        <b>16 node, chia theo hash(host)</b>
        {table(
          ['Host', 'hash(host) trên vòng', 'Node sở hữu'],
          [
            ['shop.vn', '0x2c41…', 'node 3'],
            ['tin.vn', '0xb019…', 'node 11'],
            ['blog.vn', '0xe7a2…', 'node 14'],
            ['lich.vn', '0x5d30…', 'node 5'],
          ],
        )}
        <div style={{ marginTop: 10, fontSize: 14 }}>
          Node 11 parse tin.vn/ thấy link shop.vn/sp/1 → gom lô gửi node 3. Mỗi node giữ frontier (trên đĩa, có WAL), Bloom và robots cache của phần host
          mình. Chia theo URL thay vì host thì hai node có thể cùng gọi shop.vn: phải có khoá phân tán cho luật lịch sự.
        </div>
      </div>
    );
  return (
    <div style={box}>
      <b>Toàn cảnh</b>
      <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 14.5, lineHeight: 1.55 }}>
        <li>Frontier: ưu tiên (tải gì) tách khỏi hàng đợi host (khi nào)</li>
        <li>Heap theo nextAt, delay thích nghi, lùi khi 429</li>
        <li>robots.txt và DNS cache theo host</li>
        <li>Chuẩn hoá URL rồi mới hỏi Bloom "đã thấy chưa"</li>
        <li>SHA-256 cho trùng hệt, simhash cho gần trùng</li>
        <li>Ngân sách theo host chống bẫy</li>
        <li>Recrawl thích nghi + 304; chia node theo host</li>
      </ul>
    </div>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const polite = String(inputs.polite ?? 'host') !== 'none';
  const trap = inputs.trap === true;
  const h = (k: NodeK) => s.hl.includes(k);
  return (
    <Stage label="Thiết kế web crawler">
      <PhaseBar phase={s.phase} />
      {s.view === 'req' && <ReqView req={s.req} />}
      {s.view === 'est' && <EstView n={s.est} />}
      {s.view === 'arch' && (
        <>
          {EDGES.map((e, i) => (
            <Wire key={i} from={e.from} to={e.to} tone={e.tone} arrow={e.noArrow ? 'none' : 'end'} dashed={e.dashed} active={h(e.a) && h(e.b)} />
          ))}
          {NODES.map((k) => {
            const b = rect(k);
            const m = META[k];
            return <Box key={k} x={b.x} y={b.y} w={BW} h={BH} title={m.title} sub={s.subs[k] ?? m.sub} tone={m.tone} active={h(k)} />;
          })}
          {s.pkts.map((p) => {
            const [x, y] = center(p.at);
            return <Packet key={p.key} x={x} y={y} layers={p.layers} />;
          })}
          <Html x={375} y={52} w={575} h={404}>
            <ZoomPanel p={s.panel} polite={polite} trap={trap} />
          </Html>
        </>
      )}
      <Html x={10} y={466} w={940} h={70}>
        <div
          style={{
            borderTop: '1.5px dashed var(--line-2)',
            paddingTop: 6,
            fontSize: 15,
            color: s.status.tone === 'muted' ? 'var(--text)' : `var(--c-${s.status.tone})`,
          }}
        >
          {s.status.text}
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>1. Vì sao cần thiết kế cẩn thận</h2>
      <p>
        Một vòng lặp "tải trang, lấy link, tải tiếp" viết trong 20 dòng. Nhưng chạy ở 400 trang/s trên web thật, nó sẽ: dồn request làm sập site nhỏ,
        tải đi tải lại cùng một trang dưới 10 kiểu URL, sa vào lịch vô hạn, và tốn hết ngân sách vào trang rác. Bài phỏng vấn web crawler kiểm tra
        bạn có thấy trước các vấn đề đó không.
      </p>

      <h2>2. Ước lượng</h2>
      <table>
        <thead>
          <tr>
            <th>Đại lượng</th>
            <th>Phép tính</th>
            <th>Kết quả</th>
          </tr>
        </thead>
        <tbody>
          {EST_ROWS.map((r) => (
            <tr key={r.what}>
              <td>{r.what}</td>
              <td>
                <code>{r.calc}</code>
              </td>
              <td>{r.val}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        Xem thêm cách ước lượng ở <a href="#/lesson/capacity-estimation">Ước lượng dung lượng</a>.
      </p>

      <h2>3. Cách hoạt động</h2>
      <ul>
        <li>
          <b>URL frontier hai tầng</b>: hàng đợi ưu tiên quyết định <i>tải gì</i>; hàng đợi theo host + min-heap theo <code>nextAt</code> quyết định{' '}
          <i>khi nào</i>. Mỗi host tại một thời điểm chỉ một request.
        </li>
        <li>
          <b>Lịch sự</b>: robots.txt cache theo host, delay = max(1 s, 10 × thời gian phản hồi, Crawl-delay), lùi khi 429/503. Giống{' '}
          <a href="#/lesson/rate-limiting">rate limiting</a> nhưng ở phía client, theo từng đích.
        </li>
        <li>
          <b>Lọc URL</b>: chuẩn hoá rồi kiểm tra <a href="#/lesson/bloom-hll">Bloom filter</a>; chấp nhận bỏ sót ~1% để tiết kiệm RAM.
        </li>
        <li>
          <b>Nội dung</b>: SHA-256 cho bản sao y hệt, simhash + khoảng cách Hamming cho bản gần giống.
        </li>
        <li>
          <b>Lưu</b>: WARC lớn lên object storage (<a href="#/lesson/file-storage">Object storage</a>), metadata key-value.
        </li>
        <li>
          <b>Scale</b>: chia host cho node bằng <a href="#/lesson/consistent-hashing">consistent hashing</a>; link chéo node gửi theo lô qua{' '}
          <a href="#/lesson/message-queue">hàng đợi</a>.
        </li>
      </ul>

      <h2>4. So sánh lựa chọn</h2>
      <table>
        <thead>
          <tr>
            <th>Vấn đề</th>
            <th>Lựa chọn A</th>
            <th>Lựa chọn B</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>URL đã thấy</td>
            <td>Hash set fingerprint: chính xác, ~80 GB</td>
            <td>Bloom: ~12 GB, bỏ sót ~1%, không xoá được</td>
          </tr>
          <tr>
            <td>Chia việc giữa node</td>
            <td>Theo host: lịch sự cục bộ, host lớn dồn một node</td>
            <td>Theo URL: tải đều, cần khoá phân tán cho lịch sự</td>
          </tr>
          <tr>
            <td>Trùng nội dung</td>
            <td>SHA-256: rẻ, chỉ bắt bản y hệt</td>
            <td>Simhash: bắt gần trùng, cần tìm theo Hamming</td>
          </tr>
          <tr>
            <td>Crawl lại</td>
            <td>Chu kỳ cố định: đơn giản, phí công</td>
            <td>Thích nghi theo thay đổi + 304: tươi hơn, rẻ hơn</td>
          </tr>
        </tbody>
      </table>

      <h2>5. Lỗi hay gặp</h2>
      <ul>
        <li>Một hàng đợi FIFO chung: dồn request vào một host, bị chặn IP, host khác bị bỏ đói.</li>
        <li>Kiểm tra "đã thấy" trước khi chuẩn hoá URL: tải trùng vì <code>#fragment</code>, <code>utm_*</code>, session id.</li>
        <li>Không cache robots.txt / DNS: gấp đôi request, resolver thành nút cổ chai.</li>
        <li>Không giới hạn kích thước và thời gian tải: vài trang khổng lồ giữ chặt kết nối.</li>
        <li>Tin rằng Bloom chống được bẫy: URL bẫy đều mới thật; phải dùng ngân sách theo host.</li>
        <li>Lưu mỗi trang một file nhỏ: hàng tỷ object, liệt kê và sao lưu đều chậm.</li>
        <li>Frontier chỉ trong RAM: node chết là mất hàng triệu URL.</li>
      </ul>

      <h2>6. Liên hệ thực tế</h2>
      <ul>
        <li>
          <code>curl -sI https://site.vn/robots.txt</code> và <code>curl -s https://site.vn/robots.txt</code>: đọc luật của chủ site.
        </li>
        <li>
          <code>curl -sI -H 'If-None-Match: "a1b2c3"' https://site.vn/a/1</code>: xem 304 tiết kiệm băng thông khi crawl lại.
        </li>
        <li>
          <code>dig +ttlunits site.vn</code>: TTL quyết định cache DNS được bao lâu.
        </li>
        <li>Công cụ thật: Apache Nutch, StormCrawler, Heritrix (ghi WARC), Scrapy (AutoThrottle chính là delay thích nghi).</li>
        <li>Chỉ số cần theo dõi: trang/s, tỉ lệ 4xx/5xx/429 theo host, kích thước frontier theo host, tỉ lệ trùng nội dung, tuổi trung bình của bản lưu.</li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'web-crawler',
  section: 'design',
  level: 'Senior',
  order: 769.2,
  title: 'Thiết kế web crawler',
  short: 'Frontier, lịch sự, khử trùng lặp',
  summary: 'Crawl 1 tỷ trang mỗi tháng: URL frontier theo host, robots.txt và giới hạn tốc độ mỗi domain, khử trùng lặp URL và nội dung, bẫy crawler.',
  code: [
    { name: 'frontier', lang: 'go', source: '', variants: SCHED, caption: 'Hàng đợi theo host, heap nextAt, robots, delay' },
    { name: 'rules.txt', lang: 'text', source: RULES_TXT, caption: 'robots.txt, chuẩn hoá URL, ngân sách chống bẫy' },
  ],
  inputs: [
    {
      key: 'polite',
      label: 'Giới hạn theo host',
      type: 'select',
      options: [
        { value: 'host', label: 'Có: mỗi host một hàng đợi' },
        { value: 'none', label: 'Không: một hàng đợi FIFO chung' },
      ],
    },
    { key: 'trap', label: 'Có bẫy crawler (lịch vô hạn)', type: 'toggle', hint: 'Xem ngân sách theo host chặn bẫy' },
  ],
  defaults: { polite: 'host', trap: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'dns', label: 'Frontier / hàng đợi' },
    { tone: 'net', label: 'Tải trang' },
    { tone: 'app', label: 'Parser / link' },
    { tone: 'kernel', label: 'Lọc URL, khử trùng lặp' },
    { tone: 'hw', label: 'Lưu trữ' },
    { tone: 'ok', label: 'Hợp lệ / được phép' },
    { tone: 'danger', label: 'Bị chặn / sai / bẫy' },
  ],
};

export default lesson;
