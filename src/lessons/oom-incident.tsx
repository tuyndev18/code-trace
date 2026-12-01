import type { CSSProperties, ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Pill, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Cause = 'cache' | 'heap' | 'native';
type Action = 'rollback' | 'limit';
type Panel =
  | 'pods'
  | 'describe'
  | 'logs'
  | 'kernel'
  | 'ws'
  | 'decide'
  | 'diff'
  | 'budget'
  | 'canary'
  | 'dump'
  | 'fix'
  | 'config'
  | 'alerts'
  | 'soak'
  | 'postmortem';
type PodSt = 'run' | 'oom' | 'crash' | 'boot' | 'liveness';

interface Pod {
  st: PodSt;
  restarts: number;
  ver: string;
}
interface Pt {
  t: number;
  mem: number;
  limit: number;
}
interface Mark {
  t: number;
  text: string;
  tone: Tone;
}
interface Budget {
  heapUsed: number;
  heapFree: number;
  meta: number;
  code: number;
  threads: number;
  other: number;
  native: number;
  heapMax: number;
  limit: number;
}
interface M {
  restartsH: number;
  p99: number;
  err: number;
  ready: number;
  ws: number;
  limit: number;
}
interface S {
  head: string;
  phase: { text: string; tone: Tone };
  now: number;
  pods: Pod[];
  budget: Budget;
  m: M;
  panel: Panel;
  hl: number;
  caption: string;
  verdict: { text: string; tone: Tone } | null;
  alertLine: boolean;
}

const POD_IDS = ['x2k4q', 'b7m2d', 'q9t1z', 'h4w8c', 'n3v6p', 'k8r2s', 'f5j7l', 'c1z9x', 'm6d3t', 'r2p5w'];
const T_DEPLOY = 840; // 14:00
const T_OOM1 = 860; // 14:20
const T_ALERT = 875; // 14:35
const T_ACK = 878; // 14:38
const T_MIT = 885; // 14:45
const T_AGAIN = 933; // 15:33
const T_RB2 = 940; // 15:40
const T_END = 990; // 16:30

const CAUSE_NAME: Record<Cause, string> = {
  cache: 'Cache theo query string không giới hạn',
  heap: 'Heap đặt lớn hơn limit (-Xmx1g)',
  native: 'Rò bộ nhớ native (stream zstd không close)',
};
const ACTION_NAME: Record<Action, string> = {
  rollback: 'Rollback v1.7 rồi sửa gốc',
  limit: 'Chỉ tăng limit 512Mi → 1Gi',
};

const hhmm = (t: number) => `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(Math.round(t % 60)).padStart(2, '0')}`;
const dec = (n: number, d = 1) => n.toFixed(d).replace('.', ',');
const msText = (ms: number) => (ms >= 1000 ? `${dec(ms / 1000)} s` : `${Math.round(ms)} ms`);

/** Non-heap của một JVM Spring Boot điển hình (Mi). */
const NONHEAP = { meta: 92, code: 34, threads: 28, other: 22 };

function budgetOf(cause: Cause, phase: 'v17' | 'start' | 'mid' | 'full' | 'fixed', limit = 512): Budget {
  const heapMax = phase === 'fixed' ? Math.round(limit * 0.6) : cause === 'heap' && phase !== 'v17' ? 1024 : Math.round(limit * 0.75);
  const base = { ...NONHEAP, native: 8, heapMax, limit };
  if (phase === 'v17') return { ...base, heapUsed: 150, heapFree: 30 };
  if (phase === 'fixed') return { ...base, heapUsed: 165, heapFree: 25, native: 8 };
  if (phase === 'start') return { ...base, heapUsed: 110, heapFree: 25 };
  const k = phase === 'mid' ? 0.55 : 1;
  const room = limit - (NONHEAP.meta + NONHEAP.code + NONHEAP.threads + NONHEAP.other) - 8 - 4;
  if (cause === 'cache') {
    const used = Math.round(150 + (room - 150 - 10) * k);
    return { ...base, heapUsed: used, heapFree: 10 };
  }
  if (cause === 'heap') {
    const committed = Math.round(180 + (room - 180) * k);
    return { ...base, heapUsed: 150, heapFree: committed - 150 };
  }
  const nat = Math.round(8 + (room - 180 - 8 + 4) * k);
  return { ...base, heapUsed: 150, heapFree: 30, native: nat };
}
const bTotal = (b: Budget) => b.heapUsed + b.heapFree + b.meta + b.code + b.threads + b.other + b.native;

/** Working set của pod x2k4q theo thời gian. */
function series(cause: Cause, action: Action): Pt[] {
  const p: Pt[] = [
    { t: 830, mem: 340, limit: 512 },
    { t: 840, mem: 342, limit: 512 },
    { t: 840.6, mem: 230, limit: 512 },
    { t: 843, mem: 310, limit: 512 },
    { t: 860, mem: 512, limit: 512 },
    { t: 860.6, mem: 230, limit: 512 },
    { t: 863, mem: 310, limit: 512 },
    { t: 875.5, mem: 512, limit: 512 },
    { t: 876.4, mem: 230, limit: 512 },
    { t: 879, mem: 310, limit: 512 },
    { t: T_MIT, mem: 442, limit: 512 },
  ];
  if (action === 'rollback') {
    p.push({ t: T_MIT + 0.6, mem: 230, limit: 512 }, { t: T_MIT + 4, mem: 338, limit: 512 }, { t: T_END, mem: 344, limit: 512 });
    return p;
  }
  const top = cause === 'cache' ? 925 : 1024;
  p.push(
    { t: T_MIT + 0.6, mem: 230, limit: 1024 },
    { t: T_MIT + 3, mem: 310, limit: 1024 },
    { t: T_AGAIN, mem: top, limit: 1024 },
    { t: T_AGAIN + 3, mem: top, limit: 1024 },
    { t: T_AGAIN + 3.6, mem: 230, limit: 1024 },
    { t: T_RB2, mem: 300, limit: 1024 },
    { t: T_RB2 + 0.6, mem: 230, limit: 512 },
    { t: T_RB2 + 4, mem: 338, limit: 512 },
    { t: T_END, mem: 344, limit: 512 },
  );
  return p;
}

function interp(pts: Pt[], t: number): Pt {
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    if (t <= b.t) {
      const k = b.t === a.t ? 1 : (t - a.t) / (b.t - a.t);
      return { t, mem: a.mem + (b.mem - a.mem) * k, limit: k < 1 ? a.limit : b.limit };
    }
  }
  return pts[pts.length - 1];
}

function marksOf(action: Action): Mark[] {
  const m: Mark[] = [
    { t: T_DEPLOY, text: 'v1.8', tone: 'app' },
    { t: T_OOM1, text: 'OOMKilled', tone: 'danger' },
    { t: T_ALERT, text: 'alert', tone: 'danger' },
  ];
  if (action === 'rollback') m.push({ t: T_MIT, text: 'rollback', tone: 'ok' });
  else m.push({ t: T_MIT, text: 'limit 1Gi', tone: 'kernel' }, { t: T_AGAIN, text: 'lại hỏng', tone: 'danger' }, { t: T_RB2, text: 'rollback', tone: 'ok' });
  return m;
}

/* ---------------- Code ---------------- */

const CACHE: CodeFile['variants'] = {
  go: {
    file: 'search.go',
    source: `// ✗ v1.8: cache theo query string, không giới hạn
var (
	mu    sync.Mutex
	cache = map[string]SearchResult{} «leak»
)

func search(w http.ResponseWriter, r *http.Request) {
	key := r.URL.RawQuery // "q=ao+thun&page=37&utm_source=fb&…": vô số giá trị «key»
	mu.Lock(); res, ok := cache[key]; mu.Unlock()
	if !ok {
		res = repo.Search(r.Context(), parseQuery(r))
		mu.Lock(); cache[key] = res; mu.Unlock() // chỉ thêm, không bao giờ xoá «leak»
	}
	json.NewEncoder(w).Encode(res)
}

// ✓ v1.8.1: LRU giới hạn kích thước + TTL (hashicorp/golang-lru/v2/expirable)
var lru = expirable.NewLRU[string, SearchResult](10_000, nil, 5*time.Minute) «bounded»

func searchFixed(w http.ResponseWriter, r *http.Request) {
	q := parseQuery(r)
	key := q.Normalized() // chỉ q, sort, page ≤ 20; bỏ utm_*, fbclid; sắp thứ tự tham số «normkey»
	res, ok := lru.Get(key)
	if !ok {
		res = repo.Search(r.Context(), q)
		lru.Add(key, res) // đủ 10.000 mục thì loại mục lâu không dùng nhất «bounded»
	}
	cacheEntries.Set(float64(lru.Len())) // metric: số mục trong cache «metric»
	json.NewEncoder(w).Encode(res)
}
`,
  },
  node: {
    file: 'search.ts',
    source: `// ✗ v1.8: cache theo query string, không giới hạn
const cache = new Map<string, SearchResult>(); «leak»

app.get("/search", async (req, res) => {
  const key = req.originalUrl; // "/search?q=ao+thun&page=37&utm_source=fb…": vô số giá trị «key»
  let result = cache.get(key);
  if (!result) {
    result = await repo.search(parseQuery(req));
    cache.set(key, result); // chỉ thêm, không bao giờ xoá «leak»
  }
  res.json(result);
});

// ✓ v1.8.1: LRU giới hạn kích thước + TTL (lru-cache)
import { LRUCache } from "lru-cache";
const lru = new LRUCache<string, SearchResult>({ max: 10_000, ttl: 5 * 60_000 }); «bounded»

app.get("/v2/search", async (req, res) => {
  const q = parseQuery(req);
  const key = normalize(q); // chỉ q, sort, page ≤ 20; bỏ utm_*, fbclid; sắp thứ tự tham số «normkey»
  let result = lru.get(key);
  if (!result) {
    result = await repo.search(q);
    lru.set(key, result); // đủ 10.000 mục thì loại mục lâu không dùng nhất «bounded»
  }
  cacheEntries.set(lru.size); // metric: số mục trong cache «metric»
  res.json(result);
});
`,
  },
  java: {
    file: 'SearchController.java',
    source: `// ✗ v1.8: cache theo query string, không giới hạn
private final Map<String, SearchResult> cache = new ConcurrentHashMap<>(); «leak»

@GetMapping("/search")
public SearchResult search(HttpServletRequest req, SearchQuery q) {
    String key = req.getQueryString(); // "q=ao+thun&page=37&utm_source=fb…": vô số giá trị «key»
    return cache.computeIfAbsent(key, k -> repo.search(q)); // chỉ thêm, không bao giờ xoá «leak»
}

// ✓ v1.8.1: Caffeine giới hạn kích thước + TTL
private final Cache<String, SearchResult> lru = Caffeine.newBuilder() «bounded»
    .maximumSize(10_000) // đủ 10.000 mục thì loại mục ít giá trị nhất (W-TinyLFU) «bounded»
    .expireAfterWrite(Duration.ofMinutes(5))
    .recordStats()
    .build();

@PostConstruct
void metrics() { CaffeineCacheMetrics.monitor(registry, lru, "search"); } // cache_size, hit/miss, eviction «metric»

@GetMapping("/v2/search")
public SearchResult searchFixed(SearchQuery q) {
    String key = q.normalized(); // chỉ q, sort, page ≤ 20; bỏ utm_*, fbclid; sắp thứ tự tham số «normkey»
    return lru.get(key, k -> repo.search(q));
}
`,
  },
  csharp: {
    file: 'SearchEndpoints.cs',
    source: `// ✗ v1.8: cache theo query string, không giới hạn
static readonly ConcurrentDictionary<string, SearchResult> Cache = new(); «leak»

app.MapGet("/search", async (HttpRequest req, [AsParameters] SearchQuery q, SearchRepo repo) =>
{
    var key = req.QueryString.Value!; // "?q=ao+thun&page=37&utm_source=fb…": vô số giá trị «key»
    if (!Cache.TryGetValue(key, out var result))
    {
        result = await repo.SearchAsync(q);
        Cache[key] = result; // chỉ thêm, không bao giờ xoá «leak»
    }
    return Results.Ok(result);
});

// ✓ v1.8.1: MemoryCache có SizeLimit + TTL (đăng ký lúc dựng builder)
builder.Services.AddMemoryCache(o => o.SizeLimit = 10_000); «bounded»

app.MapGet("/v2/search", async ([AsParameters] SearchQuery q, IMemoryCache lru, SearchRepo repo) =>
{
    var key = q.Normalized(); // chỉ q, sort, page ≤ 20; bỏ utm_*, fbclid; sắp thứ tự tham số «normkey»
    var result = await lru.GetOrCreateAsync(key, e =>
    {
        e.Size = 1; // bắt buộc khi có SizeLimit; đầy thì không thêm và tự compact 5% «bounded»
        e.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(5);
        return repo.SearchAsync(q);
    });
    return Results.Ok(result); // số mục: MemoryCache.GetCurrentStatistics() «metric»
});
`,
  },
  rust: {
    file: 'search.rs',
    source: `// ✗ v1.8: cache theo query string, không giới hạn
static CACHE: LazyLock<Mutex<HashMap<String, SearchResult>>> = LazyLock::new(Default::default); «leak»

async fn search(State(repo): State<Repo>, RawQuery(raw): RawQuery, Query(q): Query<SearchQuery>) -> Json<SearchResult> {
    let key = raw.unwrap_or_default(); // "q=ao+thun&page=37&utm_source=fb…": vô số giá trị «key»
    if let Some(hit) = CACHE.lock().unwrap().get(&key).cloned() { return Json(hit); }
    let res = repo.search(&q).await;
    CACHE.lock().unwrap().insert(key, res.clone()); // chỉ thêm, không bao giờ xoá «leak»
    Json(res)
}

// ✓ v1.8.1: moka giới hạn kích thước + TTL
static LRU: LazyLock<moka::future::Cache<String, SearchResult>> = LazyLock::new(|| { «bounded»
    moka::future::Cache::builder()
        .max_capacity(10_000) // đủ 10.000 mục thì loại mục ít giá trị nhất (TinyLFU) «bounded»
        .time_to_live(Duration::from_secs(300))
        .build()
});

async fn search_fixed(State(repo): State<Repo>, Query(q): Query<SearchQuery>) -> Json<SearchResult> {
    let key = q.normalized(); // chỉ q, sort, page ≤ 20; bỏ utm_*, fbclid; sắp thứ tự tham số «normkey»
    let res = LRU.get_with(key, async { repo.search(&q).await }).await;
    CACHE_ENTRIES.set(LRU.entry_count() as i64); // metric: số mục trong cache «metric»
    Json(res)
}
`,
  },
};

const YAML = `# catalog-service v1.8 lúc sự cố (trích)
resources:
  requests: { cpu: 500m, memory: 384Mi }
  limits:   { cpu: "1",  memory: 512Mi }
env:
  - name: JAVA_TOOL_OPTIONS
    value: "-XX:MaxRAMPercentage=75"     # heap tối đa 384Mi + ngoài heap ~180Mi > 512Mi

# catalog-service v1.8.1 (đã sửa)
apiVersion: apps/v1
kind: Deployment
metadata: { name: catalog, namespace: shop }
spec:
  replicas: 10
  template:
    spec:
      containers:
        - name: catalog
          image: registry.local/catalog:1.8.1
          resources:
            requests: { cpu: 500m, memory: 512Mi }   # request = limit: không overcommit bộ nhớ
            limits:   { cpu: "1",  memory: 512Mi }
          env:
            - name: JAVA_TOOL_OPTIONS
              value: >-
                -XX:MaxRAMPercentage=60
                -XX:+ExitOnOutOfMemoryError
                -XX:+HeapDumpOnOutOfMemoryError -XX:HeapDumpPath=/dumps
                -XX:NativeMemoryTracking=summary
            - { name: MALLOC_ARENA_MAX, value: "2" }
            # Node.js tương đương: NODE_OPTIONS="--max-old-space-size=300 --heapsnapshot-near-heap-limit=1"
          volumeMounts: [{ name: dumps, mountPath: /dumps }]
      volumes: [{ name: dumps, emptyDir: { sizeLimit: 2Gi } }]
---
# PrometheusRule (trích): báo trước khi bị giết
- alert: ContainerMemoryNearLimit
  expr: |
    max by (namespace, pod, container) (container_memory_working_set_bytes{container!=""})
      / max by (namespace, pod, container) (kube_pod_container_resource_limits{resource="memory"}) > 0.85
  for: 10m
- alert: ContainerMemoryWillHitLimit
  expr: |
    predict_linear(container_memory_working_set_bytes{container="catalog"}[30m], 3600)
      > on (namespace, pod, container) kube_pod_container_resource_limits{resource="memory"}
  for: 15m
- alert: ContainerOOMKilled
  expr: |
    increase(kube_pod_container_status_restarts_total[15m]) > 0
      and on (namespace, pod, container) kube_pod_container_status_last_terminated_reason{reason="OOMKilled"} == 1
`;

const SH = `# 1. Pod nào chết, chết vì gì
kubectl -n shop get pods -l app=catalog
kubectl -n shop describe pod catalog-7d9f6c-x2k4q | grep -A6 "Last State"
kubectl -n shop get pod catalog-7d9f6c-x2k4q -o jsonpath='{.status.containerStatuses[0].lastState.terminated}'
# 2. Log của lần chạy trước (container đã chết)
kubectl -n shop logs catalog-7d9f6c-x2k4q --previous --tail=20
# 3. Bằng chứng từ kernel và cgroup
journalctl -k --since "14:15" | grep -iE "oom-kill|out of memory"      # trên node
kubectl -n shop exec catalog-7d9f6c-x2k4q -- cat /sys/fs/cgroup/memory.events /sys/fs/cgroup/memory.max
# 4. Theo thời gian (PromQL): container_memory_working_set_bytes{namespace="shop", container="catalog"}
# 5. Giảm thiểu
kubectl -n shop rollout history deployment/catalog
kubectl -n shop rollout undo deployment/catalog --to-revision=41
kubectl -n shop set resources deployment/catalog --limits=memory=1Gi     # chỉ mua thời gian
# 6. Nhìn vào trong JVM (pod canary)
kubectl -n shop exec catalog-canary -- jcmd 1 GC.heap_info
kubectl -n shop exec catalog-canary -- jcmd 1 VM.native_memory summary
kubectl -n shop exec catalog-canary -- jcmd 1 GC.heap_dump /dumps/catalog.hprof
kubectl -n shop cp catalog-canary:/dumps/catalog.hprof ./catalog.hprof   # mở bằng Eclipse MAT
# Node.js: node --heapsnapshot-signal=SIGUSR2 app.js ; kill -USR2 1 ; mở .heapsnapshot bằng Chrome DevTools
# 7. Kiểm chứng bản sửa: tải với nhiều key khác nhau, chạy 2 giờ
k6 run --duration 2h --vus 200 search-random-keys.js
`;

/* ---------------- Mô phỏng ---------------- */

function parseCause(v: unknown): Cause {
  return v === 'heap' || v === 'native' ? v : 'cache';
}
function parseAction(v: unknown): Action {
  return v === 'limit' ? 'limit' : 'rollback';
}

function podsFrom(spec: string, restarts: number[], ver: string | string[]): Pod[] {
  return POD_IDS.map((_, i) => {
    const c = spec[i] ?? 'R';
    const st: PodSt = c === 'O' ? 'oom' : c === 'C' ? 'crash' : c === 'B' ? 'boot' : c === 'L' ? 'liveness' : 'run';
    return { st, restarts: restarts[i] ?? 0, ver: Array.isArray(ver) ? ver[i] : ver };
  });
}

const HEALTHY = (limit = 512): M => ({ restartsH: 0, p99: 85, err: 0.02, ready: 10, ws: 340, limit });

function build(inputs: Record<string, unknown>) {
  const cause = parseCause(inputs.cause);
  const action = parseAction(inputs.action);
  const pts = series(cause, action);
  const wsAt = (t: number) => Math.round(interp(pts, t).mem);

  const r = recorder<S>({
    head: 'deploy v1.8',
    phase: { text: 'Bình thường', tone: 'ok' },
    now: T_DEPLOY,
    pods: podsFrom('', [], 'v1.8'),
    budget: budgetOf(cause, 'start'),
    m: { ...HEALTHY(), ws: 230 },
    panel: 'pods',
    hl: -1,
    caption: '',
    verdict: null,
    alertLine: false,
  });

  r.step(
    {
      title: '14:00: deploy v1.8 của catalog-service',
      note: (
        <>
          <p>
            catalog-service là Spring Boot 3 trên JVM 21, <b>10 pod</b>, mỗi pod <code>requests.memory: 384Mi</code>,{' '}
            <code>limits.memory: 512Mi</code>, phục vụ ~1.800 req/s (trang danh mục, tìm kiếm). v1.7 chạy ổn định nhiều tuần ở ~340Mi mỗi pod.
          </p>
          <p>
            v1.8 thêm “gợi ý tìm kiếm nhanh hơn”.{' '}
            {cause === 'heap' ? (
              <>Trong cùng PR, ai đó đổi biến môi trường cho “đỡ GC”.</>
            ) : cause === 'native' ? (
              <>Kèm theo là thư viện nén zstd-jni để giải nén dữ liệu từ nhà cung cấp.</>
            ) : (
              <>Cách làm: cache kết quả trong bộ nhớ cho nhanh.</>
            )}{' '}
            Rolling update thay lần lượt 10 pod, mọi readiness probe đều xanh.
          </p>
        </>
      ),
      code: 'deploy.yaml:2-7',
      log: [log.app('deploy catalog:1.8.0 · revision 42 · strategy RollingUpdate'), log.ok('deployment "catalog" successfully rolled out')],
    },
    (s) => {
      s.caption = 'Biểu đồ: working set của pod x2k4q. Vạch đỏ: limit của container.';
    },
  );

  r.step(
    {
      title: '14:15: bộ nhớ leo đều, chưa ai để ý',
      note: (
        <>
          <p>
            Working set của từng pod tăng gần như <b>tuyến tính ~12Mi mỗi phút</b>: 310Mi lúc 14:03, 450Mi lúc 14:15. v1.7 nằm phẳng ở 340Mi. Đường
            thẳng đi lên đều theo thời gian (theo lượng request) là chữ ký của thứ gì đó <b>tích luỹ</b>, khác với đỉnh nhọn khi một request
            lớn đi qua.
          </p>
          <p>Chưa có cảnh báo nào về bộ nhớ: team chỉ cảnh báo trên CPU, p99 và lỗi 5xx.</p>
        </>
      ),
      code: cause === 'cache' ? 'cache:@leak,@key' : 'deploy.yaml:6-7',
      log: log.os('container_memory_working_set_bytes{pod="catalog-7d9f6c-x2k4q"} 452Mi'),
    },
    (s) => {
      s.now = 855;
      s.budget = budgetOf(cause, 'mid');
      s.m = { ...HEALTHY(), ws: wsAt(855), p99: 95 };
      s.panel = 'ws';
      s.hl = 0;
    },
  );

  r.step(
    {
      title: '14:20: pod đầu tiên bị OOMKilled',
      note: (
        <>
          <p>
            Pod x2k4q chạm <b>512Mi</b>. Kernel không cho cgroup của container vượt <code>memory.max</code>: không đòi lại được bộ nhớ nào nữa thì
            OOM killer của cgroup gửi <b>SIGKILL</b> cho tiến trình java. Kubelet thấy container chết, khởi động lại (restartPolicy: Always).
          </p>
          <p>
            JVM mới mất ~25 s để khởi động và JIT còn lạnh. Trong lúc đó pod không Ready, 9 pod còn lại gánh tải: mỗi pod nhận thêm ~11% request,
            nên bộ nhớ của chúng cũng leo nhanh hơn.
          </p>
        </>
      ),
      code: 'investigate.sh:2',
      log: [log.warn('kubelet: container catalog in pod catalog-7d9f6c-x2k4q: OOMKilled (exit 137)'), log.os('kubelet: restarting container catalog (restart #1)')],
    },
    (s) => {
      s.now = T_OOM1;
      s.pods = podsFrom('BRRRRRRRRR', [1], 'v1.8');
      s.budget = budgetOf(cause, 'full');
      s.m = { restartsH: 3, p99: 140, err: 0.3, ready: 9, ws: 512, limit: 512 };
      s.panel = 'pods';
      s.hl = 0;
      s.phase = { text: 'Bắt đầu hỏng', tone: 'kernel' };
    },
  );

  r.step(
    {
      title: '14:35: cảnh báo restart, 14:38 on-call nhận',
      note: (
        <>
          <p>
            Cảnh báo “catalog: restart {'>'} 3 trong 15 phút” kêu lúc 14:35. On-call mở <code>kubectl get pods</code>: cột <b>RESTARTS</b> tăng ở
            mọi pod, tổng ~<b>30 lần/giờ</b>. Hai pod đang <code>CrashLoopBackOff</code>.
          </p>
          <p>
            Vì sao giờ mới có CrashLoopBackOff? Kubelet chờ 10 s, 20 s, 40 s… (tối đa 5 phút) trước mỗi lần khởi động lại, và chỉ{' '}
            <b>reset</b> mức chờ khi container chạy được 10 phút. Lúc đầu mỗi pod sống ~18 phút nên không bị phạt; tải dồn lên làm tuổi thọ tụt
            dưới 10 phút, backoff bắt đầu cộng dồn. p99 1,1 s, lỗi 2,4%.
          </p>
        </>
      ),
      code: 'investigate.sh:2',
      log: [log.warn('ALERT CatalogPodRestarting firing (restarts 15m = 7)'), log.app('on-call: ack 14:38, mở #inc-1438')],
    },
    (s) => {
      s.now = T_ACK;
      s.pods = podsFrom('RCRORRCRBR', [3, 4, 2, 3, 2, 3, 4, 2, 3, 2], 'v1.8');
      s.budget = budgetOf(cause, 'mid');
      s.m = { restartsH: 30, p99: 1100, err: 2.4, ready: 7, ws: wsAt(T_ACK), limit: 512 };
      s.hl = 1;
      s.phase = { text: 'Sự cố', tone: 'danger' };
      s.head = '#inc-1438';
    },
  );

  r.step(
    {
      title: 'kubectl describe: OOMKilled, exit code 137',
      note: (
        <>
          <p>
            <code>Last State: Terminated · Reason: OOMKilled · Exit Code: 137</code>. Mã thoát lớn hơn 128 nghĩa là tiến trình chết vì tín hiệu:
            137 − 128 = <b>9 = SIGKILL</b>. SIGKILL không bắt được, không chạy shutdown hook, không flush log.
          </p>
          <p>
            Reason <b>OOMKilled</b> do container runtime ghi lại khi thấy sự kiện oom_kill trong cgroup. 137 mà Reason là <code>Error</code> thì
            lại là chuyện khác: thường là bị kill sau khi hết <code>terminationGracePeriodSeconds</code> (liveness fail, xoá pod).
          </p>
        </>
      ),
      code: 'investigate.sh:3-4',
      log: log.os('Last State: Terminated  Reason: OOMKilled  Exit Code: 137'),
    },
    (s) => {
      s.panel = 'describe';
      s.hl = 2;
    },
  );

  r.step(
    {
      title: 'Log lần chạy trước: không có một dòng lỗi nào',
      note: (
        <>
          <p>
            <code>kubectl logs --previous</code> kết thúc bằng một dòng log request bình thường. Không có <code>OutOfMemoryError</code>, không có
            stack trace. Đó chính là dấu hiệu: <b>kernel giết từ bên ngoài</b>, JVM không kịp biết mình sắp chết.
          </p>
          <p>
            So với OOM của runtime: Java chạm <code>-Xmx</code> thì ném <code>java.lang.OutOfMemoryError: Java heap space</code> kèm stack trace, tiến
            trình còn sống (hoặc tự thoát nếu có <code>ExitOnOutOfMemoryError</code>). Node chạm <code>--max-old-space-size</code> thì in{' '}
            <code>FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory</code> rồi abort (exit 134). Hai loại cần hai cách
            điều tra khác nhau.
          </p>
        </>
      ),
      code: 'investigate.sh:6',
      log: log.app('14:52:10.882 INFO  GET /search?q=ao+thun&page=37… 200 41ms  ← dòng cuối cùng'),
    },
    (s) => {
      s.panel = 'logs';
      s.hl = 3;
    },
  );

  r.step(
    {
      title: 'Bằng chứng từ kernel: memory cgroup out of memory',
      note: (
        <>
          <p>
            Trên node, <code>journalctl -k</code> có dòng <code>Memory cgroup out of memory: Killed process … (java)</code> với{' '}
            <code>anon-rss</code> ~505 MB. Trong container, <code>memory.events</code> của cgroup v2 có <code>oom_kill</code> tăng sau mỗi lần chết,
            <code> memory.max</code> = 536870912 (512Mi).
          </p>
          <p>
            Điều quan trọng: node còn trống 9 GB. Đây không phải node hết RAM mà là <b>container vượt hạn mức của chính nó</b>. Cơ chế cgroup ở bài{' '}
            <a href="#/lesson/docker-container">Docker container</a>.
          </p>
        </>
      ),
      code: 'investigate.sh:8-9',
      log: [
        log.os('kernel: oom-kill:constraint=CONSTRAINT_MEMCG,…,task=java,pid=4021'),
        log.os('kernel: Memory cgroup out of memory: Killed process 4021 (java) total-vm:3215400kB, anon-rss:505812kB'),
      ],
    },
    (s) => {
      s.panel = 'kernel';
      s.hl = 1;
    },
  );

  r.step(
    {
      title: 'Dashboard: răng cưa ở mọi pod',
      note: (
        <>
          <p>
            Grafana, <code>container_memory_working_set_bytes</code> theo pod: <b>mọi</b> pod v1.8 có hình răng cưa (leo đều tới 512Mi, rơi về
            230Mi khi khởi động lại). Đây là metric kubelet dùng để quyết định eviction, bằng bộ nhớ đang dùng trừ page cache không hoạt động.
          </p>
          <p>
            Ba câu hỏi đã có lời đáp: (1) chết vì gì: kernel OOM kill trong cgroup; (2) từ khi nào: ngay sau deploy v1.8; (3) có lặp lại không:
            có, ở mọi pod, cứ ~18 phút rồi ngắn dần. Câu thứ tư, “cái gì chiếm bộ nhớ”, chưa trả lời được, và không cần trả lời trước khi
            giảm thiểu.
          </p>
        </>
      ),
      code: 'investigate.sh:10',
      log: log.os('Grafana: 10/10 pod v1.8 răng cưa · chu kỳ 18 → 9 phút'),
    },
    (s) => {
      s.panel = 'ws';
      s.hl = -1;
      s.now = 882;
      s.m = { ...s.m, ws: wsAt(882), p99: 1300, err: 3.1 };
    },
  );

  r.step(
    {
      title: 'Giảm thiểu trước, tìm gốc sau',
      note: (
        <>
          <p>
            Người dùng đang nhận lỗi. Ưu tiên số một là ngừng chảy máu. Có bốn lựa chọn hay được đề xuất trong kênh sự cố (bảng bên phải). Sự cố
            bắt đầu <b>đúng</b> lúc deploy, và v1.7 đã chạy ổn nhiều tuần: rollback là lựa chọn ít rủi ro nhất, không cần biết nguyên nhân.
          </p>
          <p>
            Team chọn: <b>{ACTION_NAME[action]}</b>.
          </p>
        </>
      ),
      code: action === 'rollback' ? 'investigate.sh:12-13' : 'investigate.sh:14',
      log: log.app(`IC: quyết định ${action === 'rollback' ? 'rollout undo về revision 41 (v1.7)' : 'tăng limit lên 1Gi, giữ v1.8'}`),
    },
    (s) => {
      s.panel = 'decide';
      s.hl = action === 'rollback' ? 0 : 1;
      s.phase = { text: 'Giảm thiểu', tone: 'kernel' };
    },
  );

  if (action === 'rollback') {
    r.step(
      {
        title: '14:45: rollback v1.7, restart dừng ngay',
        note: (
          <>
            <p>
              <code>kubectl rollout undo --to-revision=41</code>. Hai phút sau 10 pod chạy v1.7: working set phẳng ở ~340Mi, RESTARTS không tăng
              nữa, p99 về 88 ms, lỗi 0,02%. Thời gian từ cảnh báo tới hồi phục: 12 phút.
            </p>
            <p>
              Rollback mua thời gian <b>không giới hạn</b>: giờ có thể điều tra trong giờ hành chính, không ai bị gọi dậy. Bản v1.8 bị chặn deploy
              lại cho tới khi có bản sửa.
            </p>
          </>
        ),
        code: 'investigate.sh:13',
        log: [log.ok('deployment "catalog" rolled back · revision 43 (= 41)'), log.ok('14:47 RESTARTS ngừng tăng · p99 88 ms')],
      },
      (s) => {
        s.now = 900;
        s.pods = podsFrom('', [3, 4, 2, 3, 2, 3, 4, 2, 3, 2], 'v1.7');
        s.budget = budgetOf(cause, 'v17');
        s.m = { ...HEALTHY(), ws: wsAt(900) };
        s.panel = 'pods';
        s.hl = -1;
        s.phase = { text: 'Đã ổn định', tone: 'ok' };
        s.verdict = { text: 'hồi phục sau 12 phút', tone: 'ok' };
      },
    );
  } else {
    r.step(
      {
        title: '14:45: tăng limit lên 1Gi, mọi thứ “ổn”',
        note: (
          <>
            <p>
              <code>kubectl set resources --limits=memory=1Gi</code> tạo một rollout mới: 10 pod khởi động lại với bộ nhớ sạch. Dashboard xanh trở
              lại, kênh sự cố đóng lúc 14:52 với ghi chú “thiếu RAM, đã tăng”.
            </p>
            <p>
              Nhưng request vẫn là 384Mi. Scheduler xếp pod theo <b>request</b>, nên node được xếp đầy theo 384Mi mỗi pod trong khi mỗi pod giờ có
              quyền dùng tới 1Gi: node bị <b>overcommit</b> bộ nhớ. {cause === 'heap' ? 'Và -Xmx1g vẫn lớn hơn cả limit mới.' : 'Còn thứ đang tích luỹ thì vẫn tích luỹ.'}
            </p>
          </>
        ),
        code: 'investigate.sh:14',
        log: [log.app('deployment "catalog" resource requirements updated'), log.ok('14:52 #inc-1438 đóng: "đã tăng RAM"')],
      },
      (s) => {
        s.now = 905;
        s.pods = podsFrom('', [0], 'v1.8');
        s.budget = budgetOf(cause, 'start', 1024);
        s.m = { ...HEALTHY(1024), ws: wsAt(905) };
        s.panel = 'pods';
        s.hl = -1;
        s.phase = { text: 'Tưởng đã ổn', tone: 'kernel' };
      },
    );
    r.step(
      {
        title: '15:33: hỏng lại, tệ hơn',
        note:
          cause === 'cache' ? (
            <>
              <p>
                Lần này không có OOMKilled. Với limit 1Gi, heap tối đa là 75% = 768Mi, cộng ~180Mi ngoài heap vẫn dưới limit. Nên cache đầy{' '}
                <b>heap</b> trước: JVM chạy GC liên tục mà không thu hồi được gì, mỗi request chờ GC: p99 <b>4,2 s</b>, lỗi 18%. Rồi{' '}
                <code>OutOfMemoryError: Java heap space</code> rải rác trong log, tiến trình vẫn sống (không có ExitOnOutOfMemoryError).
              </p>
              <p>
                Liveness probe timeout 3 lần liền, kubelet giết container: describe ghi <code>Reason: Error</code>, dấu vết OOMKilled ban đầu bị che
                mất. Tăng limit đã biến cái chết nhanh thành cái chết chậm và khó đọc hơn.
              </p>
            </>
          ) : (
            <>
              <p>
                Bộ nhớ lại leo tới <b>1Gi</b> và lại OOMKilled, chỉ chậm hơn 48 phút. Tệ hơn: các node đã xếp pod theo request 384Mi nay thật sự dùng
                gần 1Gi mỗi pod. Node-3 vào trạng thái <code>MemoryPressure</code>, kubelet <b>evict</b> recommendation-service và một pod của
                cart-service: sự cố lan sang dịch vụ không liên quan.
              </p>
              <p>{cause === 'heap' ? 'Heap 1g cộng phần ngoài heap luôn lớn hơn 1Gi: limit nào nhỏ hơn ~1,2Gi cũng sẽ bị giết.' : 'Bộ nhớ native vẫn không có trần: limit bao nhiêu cũng chỉ là chờ lâu hơn.'}</p>
            </>
          ),
        log:
          cause === 'cache'
            ? [log.warn('java.lang.OutOfMemoryError: Java heap space'), log.warn('Liveness probe failed: Get "http://10.2.3.17:8080/actuator/health/liveness": context deadline exceeded')]
            : [log.warn('kubelet: OOMKilled (exit 137) · limit 1Gi'), log.warn('node-3: MemoryPressure · evicting pod recommendation-6f…')],
        code: 'investigate.sh:14',
      },
      (s) => {
        s.now = T_AGAIN + 2;
        s.pods = podsFrom(cause === 'cache' ? 'LRLRRLRRLR' : 'ORORRCROBR', cause === 'cache' ? [1, 0, 1, 0, 0, 1, 0, 0, 1, 0] : [1, 1, 1, 0, 1, 2, 1, 1, 1, 0], 'v1.8');
        s.budget = budgetOf(cause, 'full', 1024);
        if (cause === 'cache') s.budget = { ...s.budget, heapUsed: 760, heapFree: 8 };
        s.m = cause === 'cache' ? { restartsH: 8, p99: 4200, err: 18, ready: 6, ws: wsAt(T_AGAIN + 2), limit: 1024 } : { restartsH: 24, p99: 1600, err: 4.8, ready: 7, ws: wsAt(T_AGAIN + 2), limit: 1024 };
        s.panel = cause === 'cache' ? 'logs' : 'pods';
        s.hl = cause === 'cache' ? 1 : -1;
        s.phase = { text: 'Sự cố lần 2', tone: 'danger' };
        s.verdict = { text: 'tăng limit chỉ hoãn', tone: 'danger' };
      },
    );
    r.step(
      {
        title: '15:40: rollback, lẽ ra từ 14:45',
        note: (
          <>
            <p>
              Lần này rollback v1.7 và trả limit về 512Mi. Ổn định sau 2 phút. Tổng thời gian ảnh hưởng người dùng: 20 phút lần đầu + 10 phút lần
              hai, cộng hai dịch vụ bị evict. Đi đường vòng mất thêm <b>55 phút</b>.
            </p>
            <p>
              Tăng limit đúng khi phép đo cho thấy ứng dụng cần nhiều hơn một cách <b>ổn định</b> (đường phẳng ở mức cao). Với đường đi lên không
              dừng, không có limit nào đủ.
            </p>
          </>
        ),
        code: 'investigate.sh:13',
        log: log.ok('15:42 rollback v1.7 · limit 512Mi · RESTARTS ngừng tăng'),
      },
      (s) => {
        s.now = 950;
        s.pods = podsFrom('', [1, 1, 1, 0, 1, 2, 1, 1, 1, 0], 'v1.7');
        s.budget = budgetOf(cause, 'v17');
        s.m = { ...HEALTHY(), ws: wsAt(950) };
        s.panel = 'pods';
        s.hl = -1;
        s.phase = { text: 'Đã ổn định', tone: 'ok' };
        s.verdict = { text: 'hồi phục sau 67 phút', tone: 'kernel' };
      },
    );
  }

  r.step(
    {
      title: 'So sánh v1.7 với v1.8',
      note:
        cause === 'cache' ? (
          <>
            <p>
              <code>git diff v1.7..v1.8</code>: <code>SearchController</code> có thêm một <code>ConcurrentHashMap</code> làm cache, khoá là{' '}
              <b>nguyên query string</b>. Nghi phạm số một: một Map chỉ thêm không xoá, khoá lấy từ input của người dùng.
            </p>
            <p>
              Nhưng diff chỉ cho giả thuyết. Cần bằng chứng: heap dump cho thấy Map này thật sự chiếm bộ nhớ.
            </p>
          </>
        ) : cause === 'heap' ? (
          <>
            <p>
              Code Java gần như không đổi. Nhưng <code>deployment.yaml</code> đổi <code>JAVA_TOOL_OPTIONS</code> từ{' '}
              <code>-XX:MaxRAMPercentage=75</code> thành <code>-Xmx1g</code> (“cho GC đỡ chạy”, copy từ máy dev). Heap được phép lớn tới 1 GiB
              trong container 512Mi.
            </p>
            <p>
              G1 chỉ cố gom rác khi cần; được phép mở rộng tới 1 GiB thì nó cứ mở rộng heap thay vì dọn. Bộ nhớ đã commit lên, không trả lại, và
              kernel không biết JVM “định” dừng ở đâu.
            </p>
          </>
        ) : (
          <>
            <p>
              Diff thêm <code>zstd-jni</code> và đoạn <code>new ZstdInputStream(resp.body())</code> để giải nén feed nhà cung cấp, nhưng{' '}
              <b>không close()</b>. Mỗi stream giữ ~128 KB bộ đệm <i>native</i> (malloc trong thư viện C), chỉ được giải phóng khi GC thu hồi đối
              tượng Java và Cleaner chạy.
            </p>
            <p>
              Heap nhỏ và ít rác thì GC hiếm khi chạy, đối tượng Java bé xíu nằm đó, kéo theo 128 KB native mỗi cái. Heap trông hoàn toàn khoẻ.
            </p>
          </>
        ),
      code: cause === 'cache' ? 'cache:@leak,@key' : 'deploy.yaml:5-7',
      log: log.app(`git diff v1.7..v1.8 --stat · ${cause === 'cache' ? 'SearchController.java +14' : cause === 'heap' ? 'deployment.yaml +1 −1' : 'pom.xml +4, FeedClient.java +9'}`),
    },
    (s) => {
      s.panel = 'diff';
      s.hl = 0;
      s.phase = { text: 'Điều tra gốc', tone: 'net' };
      s.verdict = null;
    },
  );

  const b = budgetOf(cause, 'full');
  r.step(
    {
      title: 'Tính ngân sách: heap + ngoài heap phải nhỏ hơn limit',
      note: (
        <>
          <p>
            Bộ nhớ của một tiến trình JVM không chỉ là heap: metaspace (~92Mi cho Spring Boot), code cache (~34Mi), stack của ~200 thread (~28Mi
            thực dùng), cấu trúc của GC, direct buffer, malloc của thư viện native (~22Mi). Tổng phần ngoài heap ~<b>180Mi</b>.
          </p>
          <p>
            {cause === 'heap' ? (
              <>Heap tối đa 1024Mi + 180Mi = 1.204Mi, gấp 2,3 lần limit. Kernel sẽ giết trước khi JVM kịp chạm trần heap.</>
            ) : (
              <>
                <code>MaxRAMPercentage=75</code> → heap tối đa {b.heapMax}Mi; cộng 180Mi = {b.heapMax + 180}Mi {'>'} 512Mi. Nghĩa là nếu heap đầy,
                kernel giết trước khi JVM kịp ném OutOfMemoryError. {cause === 'native' ? 'Ở đây heap không đầy, phần native mới là thứ phình ra.' : 'Đó là lý do không có stack trace nào.'}
              </>
            )}{' '}
            Quy tắc: heap tối đa ≈ <b>60–65%</b> limit với container 512Mi–1Gi.
          </p>
        </>
      ),
      code: 'deploy.yaml:4,7',
      log: log.os(`heap max ${b.heapMax}Mi + ngoài heap ~180Mi = ${b.heapMax + 180}Mi > limit 512Mi`),
    },
    (s) => {
      s.panel = 'budget';
      s.hl = cause === 'native' ? 5 : 0;
      s.budget = b;
    },
  );

  r.step(
    {
      title: 'Tái hiện trên một pod canary, chụp heap dump trước khi chết',
      note: (
        <>
          <p>
            Không điều tra trên production đang cháy. Dựng <b>một pod canary v1.8</b> nhận 5% traffic (hoặc replay access log), với{' '}
            <code>-XX:MaxRAMPercentage=50</code> để JVM chạm trần heap <i>trước</i> kernel, <code>-XX:+HeapDumpOnOutOfMemoryError</code>, thư mục{' '}
            <code>/dumps</code> là emptyDir, và <code>NativeMemoryTracking=summary</code>.
          </p>
          <p>
            Không chờ tới lúc chết: khi working set qua 80% limit, chạy <code>jcmd 1 GC.heap_dump</code> và <code>jcmd 1 VM.native_memory summary</code>{' '}
            rồi <code>kubectl cp</code> ra ngoài. Heap dump chứa dữ liệu người dùng: lưu và xoá theo quy định dữ liệu cá nhân. Node.js tương đương:{' '}
            <code>--heapsnapshot-near-heap-limit=1</code> hoặc <code>--heapsnapshot-signal=SIGUSR2</code>.
          </p>
        </>
      ),
      code: 'investigate.sh:16-19',
      log: [log.app('catalog-canary: working set 410Mi (80%) → jcmd 1 GC.heap_dump /dumps/catalog.hprof'), log.ok('Dumped heap to /dumps/catalog.hprof (291 MB) in 2.1 s')],
    },
    (s) => {
      s.panel = 'canary';
      s.hl = -1;
    },
  );

  r.step(
    {
      title: cause === 'cache' ? 'Dominator tree: một Map giữ 86% heap' : cause === 'heap' ? 'Dominator tree: không có gì phình' : 'Heap sạch, NMT lệch với RSS',
      note:
        cause === 'cache' ? (
          <>
            <p>
              Mở dump bằng Eclipse MAT, <b>dominator tree</b>: <code>SearchController.cache</code> (ConcurrentHashMap) giữ lại <b>247 MB</b> =
              86% heap, <b>820.000</b> mục. Xem vài khoá: <code>q=ao+thun&amp;page=37&amp;sort=price_asc&amp;utm_source=fb&amp;fbclid=IwAR2…</code>.
            </p>
            <p>
              Số khoá khác nhau gần như vô hạn: mọi trang, mọi kiểu sắp xếp, mọi tham số tracking từ quảng cáo đều sinh khoá mới. Hit rate thực tế
              chỉ 3%: cache gần như không giúp gì mà còn giết pod. Đây là gốc: bộ nhớ tỉ lệ với <i>số khoá khác nhau từng gặp</i>, không có trần.
            </p>
          </>
        ) : cause === 'heap' ? (
          <>
            <p>
              Dominator tree không có đối tượng nào quá 9 MB. Live set sau full GC chỉ <b>148 MB</b>, nhưng heap đã commit 330 MB: phần còn lại là rác
              chưa dọn, vì JVM được phép lớn tới 1 GiB nên chẳng việc gì phải dọn sớm.
            </p>
            <p>Gốc không nằm trong code mà trong cấu hình: trần heap đặt cao hơn trần của container. Ứng dụng không rò rỉ gì cả.</p>
          </>
        ) : (
          <>
            <p>
              Heap dump: live set 150 MB, không có gì bất thường. <code>VM.native_memory summary</code>: JVM tự theo dõi được tổng{' '}
              <b>355 MB</b> committed. Nhưng RSS của tiến trình là <b>505 MB</b>: <b>150 MB</b> nằm ngoài tầm nhìn của JVM, tức là malloc từ thư
              viện native.
            </p>
            <p>
              Trong dump có <b>1.170</b> đối tượng <code>ZstdInputStream</code> chưa close đang chờ Cleaner: × 128 KB ≈ 146 MB. Khớp. (Công cụ đào sâu hơn:
              chạy với jemalloc và bật profiling, hoặc <code>pmap -x</code> xem các vùng anon lớn.)
            </p>
          </>
        ),
      code: cause === 'cache' ? 'cache:@leak,@key' : cause === 'heap' ? 'investigate.sh:16' : 'investigate.sh:17',
      log:
        cause === 'cache'
          ? log.warn('MAT: SearchController.cache · ConcurrentHashMap · retained 247 MB (86%) · 820.000 entries')
          : cause === 'heap'
            ? log.app('GC.heap_info: garbage-first heap total 337920K, used 151552K (after full GC)')
            : log.warn('NMT total committed 355MB · RSS 505MB · chênh 150MB ngoài JVM'),
    },
    (s) => {
      s.panel = 'dump';
      s.hl = 0;
    },
  );

  r.step(
    {
      title: 'Sửa gốc',
      note:
        cause === 'cache' ? (
          <>
            <p>
              Thay Map bằng cache <b>có giới hạn</b>: tối đa 10.000 mục + TTL 5 phút (Caffeine, lru-cache, golang-lru, MemoryCache, moka). Chuẩn hoá
              khoá: chỉ giữ <code>q</code>, <code>sort</code>, <code>page ≤ 20</code>; bỏ <code>utm_*</code>, <code>fbclid</code>; sắp thứ tự tham số.
              Xuất metric số mục và hit rate.
            </p>
            <p>
              Ước lượng: trong dump mỗi mục (khoá ~110 B + kết quả ~150 B + node) tốn ~300 B, nên 10.000 mục ≈ <b>3 MB</b>: một con số
              cố định ghi được vào ngân sách heap. Hit rate tăng từ 3% lên 61% nhờ khoá chuẩn hoá. Cơ chế LRU ở bài{' '}
              <a href="#/lesson/lru-cache">LRU cache</a>.
            </p>
          </>
        ) : cause === 'heap' ? (
          <>
            <p>
              Bỏ <code>-Xmx1g</code>, quay về đặt heap <b>theo phần trăm</b> limit: <code>-XX:MaxRAMPercentage=60</code> → 307Mi với limit 512Mi. Từ
              nay đổi limit là heap tự đổi theo, không ai phải nhớ sửa hai chỗ.
            </p>
            <p>
              Thêm kiểm tra trong CI: chặn merge nếu <code>-Xmx</code> lớn hơn 70% <code>limits.memory</code> trong cùng manifest.
            </p>
          </>
        ) : (
          <>
            <p>
              Bọc stream trong try-with-resources để <code>close()</code> trả bộ đệm native ngay. Thêm <code>MALLOC_ARENA_MAX=2</code>: glibc mặc định tạo
              tới 8 × số core arena, mỗi arena giữ bộ nhớ đã free mà không trả cho OS, làm RSS phình thêm.
            </p>
            <p>Bài học: tài nguyên native (stream nén, ảnh, socket, file) không được coi như object thường: GC không biết chúng nặng bao nhiêu.</p>
          </>
        ),
      code: cause === 'cache' ? 'cache:@bounded,@normkey,@metric' : cause === 'heap' ? 'deploy.yaml:24-26' : 'deploy.yaml:30',
      log: log.ok(`PR #2291: ${cause === 'cache' ? 'Caffeine maximumSize(10_000) + expireAfterWrite(5m) + normalize key' : cause === 'heap' ? 'bỏ -Xmx1g, MaxRAMPercentage=60' : 'try-with-resources ZstdInputStream + MALLOC_ARENA_MAX=2'}`),
    },
    (s) => {
      s.panel = 'fix';
      s.hl = -1;
      s.phase = { text: 'Sửa', tone: 'ok' };
    },
  );

  r.step(
    {
      title: 'Sửa cấu hình: request = limit, heap 60%, chết thì để lại dấu vết',
      note: (
        <>
          <p>
            <code>requests.memory = limits.memory = 512Mi</code>: scheduler giữ đủ chỗ thật, node không bị overcommit, pod không bị evict vì hàng
            xóm. (Với CPU thì thường để limit cao hơn request hoặc bỏ limit; bộ nhớ thì không nên, vì thiếu bộ nhớ là bị giết chứ không chỉ chậm.)
          </p>
          <p>
            <code>MaxRAMPercentage=60</code>: heap 307Mi + ngoài heap ~180Mi = 487Mi {'<'} 512Mi. Nếu heap lại rò, JVM sẽ ném OutOfMemoryError{' '}
            <i>trước</i> kernel, <code>HeapDumpOnOutOfMemoryError</code> để lại file dump, <code>ExitOnOutOfMemoryError</code> cho tiến trình thoát hẳn
            thay vì sống dở chết dở. Sự cố lần sau tự mang theo bằng chứng.
          </p>
        </>
      ),
      code: 'deploy.yaml:20-29',
      log: log.ok('heap max 307Mi + ngoài heap ~180Mi = 487Mi < 512Mi · QoS Guaranteed (memory)'),
    },
    (s) => {
      s.panel = 'config';
      s.hl = -1;
      s.budget = budgetOf(cause, 'fixed');
    },
  );

  r.step(
    {
      title: 'Cảnh báo trước khi bị giết',
      note: (
        <>
          <p>
            Ba luật mới: working set {'>'} <b>85% limit</b> trong 10 phút; <code>predict_linear</code> trên 30 phút cho thấy sẽ chạm limit trong 1
            giờ (bắt đúng hình đường thẳng đi lên lúc 14:05, sớm 15 phút); và container có lần chết gần nhất với lý do OOMKilled.
          </p>
          <p>
            Thêm panel “bộ nhớ theo phiên bản” trên Grafana: nhìn v1.8 cạnh v1.7 thì đường đi lên lộ ra ngay trong 10 phút đầu canary (bài{' '}
            <a href="#/lesson/prometheus-grafana">Prometheus & Grafana</a>).
          </p>
        </>
      ),
      code: 'deploy.yaml:36-49',
      log: log.ok('PrometheusRule catalog-memory: 3 rules loaded'),
    },
    (s) => {
      s.panel = 'alerts';
      s.alertLine = true;
    },
  );

  r.step(
    {
      title: 'Test tải với nhiều khoá khác nhau, chạy đủ lâu',
      note: (
        <>
          <p>
            Vì sao staging không bắt được lỗi này? Test tải ở staging dùng <b>20 query lặp lại</b> trong 5 phút: cache gặp 20 khoá, bộ nhớ phẳng. Lỗi
            chỉ hiện với phân phối khoá thật (đuôi dài) và thời gian đủ dài.
          </p>
          <p>
            Bài test mới: replay 1 giờ access log thật (đã ẩn danh) + k6 sinh query ngẫu nhiên, chạy <b>2 giờ</b>. Tiêu chí qua: working set phẳng
            (độ dốc {'<'} 1Mi/10 phút sau 30 phút đầu), số mục cache dừng ở 10.000.
          </p>
        </>
      ),
      code: 'investigate.sh:22',
      log: log.ok('soak 2h · 200 VU · 1,9 tr khoá khác nhau · working set 352–361Mi · PASS'),
    },
    (s) => {
      s.panel = 'soak';
    },
  );

  r.step(
    {
      title: 'Ngày hôm sau: v1.8.1 qua canary rồi rollout',
      note: (
        <>
          <p>
            v1.8.1 lên 1 pod canary trong 2 giờ với traffic thật: working set phẳng ở ~360Mi, không cảnh báo. Sau đó rollout dần 10%, 50%, 100%. Tính
            năng gợi ý tìm kiếm quay lại, lần này p99 tìm kiếm giảm từ 120 ms xuống 70 ms nhờ hit rate thật.
          </p>
        </>
      ),
      code: 'deploy.yaml:19',
      log: [log.ok('canary catalog:1.8.1 · 2h · working set 360Mi phẳng'), log.ok('deployment "catalog" successfully rolled out · 10/10 v1.8.1')],
    },
    (s) => {
      s.now = T_END;
      s.pods = podsFrom('', [0], 'v1.8.1');
      s.budget = budgetOf(cause, 'fixed');
      s.m = { ...HEALTHY(), ws: 360 };
      s.panel = 'pods';
      s.phase = { text: 'Đã sửa', tone: 'ok' };
      s.verdict = { text: 'v1.8.1 ổn định', tone: 'ok' };
      s.head = 'v1.8.1';
    },
  );

  r.step(
    {
      title: 'Postmortem ngắn',
      note: (
        <>
          <p>
            Viết không đổ lỗi, tập trung vào hệ thống: vì sao lỗi lọt qua review, staging và canary? Ba khoảng trống: không có giới hạn trong code
            review checklist cho cache, test tải không có đuôi dài, không có cảnh báo bộ nhớ. Mỗi hành động có người chịu trách nhiệm và hạn.
          </p>
          <p>Phong cách điều tra từng bước giống bài <a href="#/lesson/slow-api-incident">Sự cố API chậm</a>.</p>
        </>
      ),
      log: log.app('postmortem INC-1438 · tác động 20 phút · 5 hành động'),
    },
    (s) => {
      s.panel = 'postmortem';
      s.verdict = null;
      s.phase = { text: 'Postmortem', tone: 'app' };
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            <b>Exit 137 + OOMKilled + log im lặng</b> = kernel giết vì cgroup vượt limit. <b>Stack trace OutOfMemoryError / FATAL ERROR heap</b> = runtime
            chạm trần heap của chính nó. Đọc hình dạng bộ nhớ: đường đi lên đều là tích luỹ. Giảm thiểu bằng rollback, không bằng tăng limit. Tìm
            gốc bằng heap dump (dominator tree) hoặc NMT so với RSS. Sửa: cache có giới hạn, heap theo % limit, request = limit, cảnh báo 85%,
            test tải với đuôi dài.
          </p>
          <p>
            Thử đổi Inputs: <b>Nguyên nhân</b> = heap đặt lớn hơn limit hoặc rò native để thấy cùng triệu chứng nhưng bằng chứng khác hẳn;{' '}
            <b>Hành động</b> = chỉ tăng limit để thấy sự cố quay lại.
          </p>
        </>
      ),
      log: log.ok('137 = SIGKILL từ cgroup · rollback trước · bằng chứng sau'),
    },
    (s) => {
      s.panel = 'postmortem';
      s.hl = -1;
      s.phase = { text: 'Tổng kết', tone: 'ok' };
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const CH = { x: 20, y: 48, w: 540, h: 150 };
const PX0 = 66;
const PX1 = 548;
const PY0 = 62;
const PY1 = 178;
const TX0 = 830;
const TX1 = T_END;
const tx = (t: number) => PX0 + ((Math.min(Math.max(t, TX0), TX1) - TX0) / (TX1 - TX0)) * (PX1 - PX0);

function Chart({ s, cause, action }: { s: S; cause: Cause; action: Action }) {
  const pts = series(cause, action);
  const yMax = action === 'limit' ? 1250 : 680;
  const ty = (v: number) => PY1 - (v / yMax) * (PY1 - PY0);
  const vis = [...pts.filter((p) => p.t < s.now), interp(pts, s.now)];
  const line = vis.map((p) => `${tx(p.t).toFixed(1)},${ty(p.mem).toFixed(1)}`).join(' ');
  const lim = vis.map((p, i) => {
    const prev = vis[i - 1];
    const step = prev && prev.limit !== p.limit ? `${tx(p.t).toFixed(1)},${ty(prev.limit).toFixed(1)} ` : '';
    return `${step}${tx(p.t).toFixed(1)},${ty(p.limit).toFixed(1)}`;
  });
  const marks = marksOf(action).filter((m) => m.t <= s.now);
  const cur = interp(pts, s.now);
  const ticks = action === 'limit' ? [512, 1024] : [256, 512];
  return (
    <g>
      <Box x={CH.x} y={CH.y} w={CH.w} h={CH.h} tone="net" />
      {ticks.map((v) => (
        <g key={v}>
          <line x1={PX0} x2={PX1} y1={ty(v)} y2={ty(v)} style={{ stroke: 'var(--line-2)', strokeDasharray: '3 4' }} />
          <Label x={PX0 - 6} y={ty(v) + 4} size={11} anchor="end" tone="muted">
            {v >= 1024 ? '1Gi' : `${v}Mi`}
          </Label>
        </g>
      ))}
      {s.alertLine && (
        <line x1={PX0} x2={PX1} y1={ty(435)} y2={ty(435)} className="tone-kernel" style={{ stroke: 'var(--tone)', strokeDasharray: '6 4', opacity: 0.9 }} />
      )}
      <polyline points={lim.join(' ')} className="tone-danger" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2, strokeDasharray: '7 4' }} />
      <polyline points={line} className="tone-net" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2.4 }} />
      <circle cx={tx(s.now)} cy={ty(cur.mem)} r={4} className="tone-net" style={{ fill: 'var(--tone)' }} />
      {marks.map((m, i) => (
        <g key={m.t}>
          <line x1={tx(m.t)} x2={tx(m.t)} y1={PY0 - 2} y2={PY1} className={`tone-${m.tone}`} style={{ stroke: 'var(--tone)', strokeDasharray: '2 3', opacity: 0.8 }} />
          <Label x={tx(m.t)} y={i % 2 === 0 ? 62 : 75} size={11} anchor="middle" tone={m.tone}>
            {m.text}
          </Label>
        </g>
      ))}
      {[840, 870, 900, 930, 960, 990].map((t) => (
        <Label key={t} x={tx(t)} y={193} size={11} anchor="middle" tone="muted">
          {hhmm(t)}
        </Label>
      ))}
      <Label x={PX1} y={PY1 - 6} size={11} anchor="end" tone="muted">
        {`x2k4q: ${Math.round(cur.mem)}Mi`}
      </Label>
    </g>
  );
}

function BudgetBar({ s }: { s: S }) {
  const b = s.budget;
  const x0 = 34;
  const w = 512;
  const scale = Math.max(600, b.limit + 90);
  const px = (v: number) => (v / scale) * w;
  const segs: { v: number; tone: Tone; light?: boolean }[] = [
    { v: b.heapUsed, tone: 'app' },
    { v: b.heapFree, tone: 'app', light: true },
    { v: b.meta, tone: 'dns' },
    { v: b.code, tone: 'dns', light: true },
    { v: b.threads, tone: 'kernel' },
    { v: b.other, tone: 'muted' },
    { v: b.native, tone: 'danger' },
  ];
  let x = x0;
  const total = bTotal(b);
  const over = total >= b.limit - 2;
  const heapMaxX = x0 + px(Math.min(b.heapMax, scale - 10));
  return (
    <g>
      <Box x={20} y={208} w={540} h={96} title={`Bộ nhớ một pod: ${total}Mi / limit ${b.limit}Mi`} tone={over ? 'danger' : 'muted'} />
      {segs.map((g, i) => {
        const el = (
          <rect
            key={i}
            x={x}
            y={240}
            width={Math.max(0, px(g.v))}
            height={22}
            className={`tone-${g.tone}`}
            style={{ fill: g.light ? 'var(--tone-bg)' : 'var(--tone)', stroke: 'var(--tone)', strokeWidth: 0.8, opacity: g.light ? 1 : 0.85, transition: 'width var(--dur), x var(--dur)' }}
          />
        );
        x += px(g.v);
        return el;
      })}
      <line x1={x0 + px(b.limit)} x2={x0 + px(b.limit)} y1={232} y2={270} className="tone-danger" style={{ stroke: 'var(--tone)', strokeWidth: 2.4 }} />
      <line x1={heapMaxX} x2={heapMaxX} y1={234} y2={268} className="tone-app" style={{ stroke: 'var(--tone)', strokeWidth: 1.6, strokeDasharray: '3 3' }} />
      <Label x={20 + 528} y={222} size={11} anchor="end" tone={b.heapMax > b.limit ? 'danger' : 'app'}>
        {`heap max ${b.heapMax}Mi${b.heapMax > scale - 10 ? ' →' : ''}`}
      </Label>
      <Label x={34} y={282} size={11} tone="muted">
        {`heap ${b.heapUsed}+${b.heapFree} · metaspace ${b.meta} · code ${b.code} · thread ${b.threads} · khác ${b.other} · native ${b.native}`}
      </Label>
      <Label x={34} y={296} size={11} tone="muted">
        {'vạch đỏ: limit cgroup · vạch xanh đứt: trần heap của JVM'}
      </Label>
    </g>
  );
}

const ST_TEXT: Record<PodSt, string> = { run: 'Running', oom: 'OOMKilled', crash: 'CrashLoopBackOff', boot: 'Starting', liveness: 'Running · OOME' };
const ST_TONE: Record<PodSt, Tone> = { run: 'ok', oom: 'danger', crash: 'danger', boot: 'kernel', liveness: 'danger' };

function Pods({ s }: { s: S }) {
  return (
    <g>
      {s.pods.map((p, i) => {
        const x = 20 + (i % 5) * 109;
        const y = 312 + Math.floor(i / 5) * 47;
        return (
          <Box key={POD_IDS[i]} x={x} y={y} w={104} h={43} title={`${POD_IDS[i]} · ${p.ver}`} sub={`${ST_TEXT[p.st]} · ↻${p.restarts}`} tone={ST_TONE[p.st]} active={p.st !== 'run'} />
        );
      })}
    </g>
  );
}

const red = (t: ReactNode) => <span style={{ color: 'var(--c-danger)', fontWeight: 700 }}>{t}</span>;
const okc = (t: ReactNode) => <span style={{ color: 'var(--c-ok)', fontWeight: 700 }}>{t}</span>;
const cell: CSSProperties = { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };

function Tbl({ title, tone, head, rows, widths, hl = -1, foot }: { title: string; tone: Tone; head: string[]; rows: ReactNode[][]; widths: number[]; hl?: number; foot?: ReactNode }) {
  return (
    <Html x={576} y={48} w={364} h={356}>
      <div className={`minitable tone-${tone}`} style={{ height: '100%' }}>
        <div className="minitable-title">{title}</div>
        <table style={{ tableLayout: 'fixed' }}>
          <colgroup>
            {widths.map((w, i) => (
              <col key={i} style={w ? { width: w } : undefined} />
            ))}
          </colgroup>
          {head.length > 0 && (
            <thead>
              <tr>
                {head.map((h, i) => (
                  <th key={i}>{h}</th>
                ))}
              </tr>
            </thead>
          )}
          <tbody>
            {rows.map((row, i) => (
              <tr key={i} className={i === hl ? 'is-hl' : undefined}>
                {row.map((c, j) => (
                  <td key={j} style={cell}>
                    {c}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {foot && <div style={{ padding: '6px 10px', fontSize: 13, lineHeight: 1.45 }}>{foot}</div>}
      </div>
    </Html>
  );
}

function Term({ title, tone, lines, hl = -1, foot }: { title: string; tone: Tone; lines: string[]; hl?: number; foot?: ReactNode }) {
  return (
    <Html x={576} y={48} w={364} h={356}>
      <div className={`minitable tone-${tone}`} style={{ height: '100%' }}>
        <div className="minitable-title">{title}</div>
        <div style={{ fontFamily: 'var(--mono)', fontSize: 11.5, lineHeight: '19px', padding: '4px 8px' }}>
          {lines.map((l, i) => (
            <div
              key={i}
              style={{
                ...cell,
                background: i === hl ? 'color-mix(in srgb, var(--tone) 25%, transparent)' : undefined,
                color: l.startsWith('#') ? 'var(--muted)' : undefined,
              }}
            >
              {l || ' '}
            </div>
          ))}
        </div>
        {foot && <div style={{ padding: '4px 10px', fontSize: 13, lineHeight: 1.45 }}>{foot}</div>}
      </div>
    </Html>
  );
}

function SidePanel({ s, cause, action }: { s: S; cause: Cause; action: Action }) {
  switch (s.panel) {
    case 'pods':
      return (
        <Tbl
          title="$ kubectl get pods -l app=catalog"
          tone={s.pods.some((p) => p.st !== 'run') ? 'danger' : 'ok'}
          head={['NAME', 'STATUS', 'RESTARTS']}
          widths={[118, 0, 80]}
          hl={s.hl}
          rows={s.pods.map((p, i) => [`…-${POD_IDS[i]}`, p.st === 'run' ? okc(ST_TEXT[p.st]) : red(ST_TEXT[p.st]), String(p.restarts)])}
        />
      );
    case 'describe':
      return (
        <Term
          title="$ kubectl describe pod catalog-7d9f6c-x2k4q"
          tone="danger"
          hl={s.hl}
          lines={[
            'State:          Running',
            '  Started:      Tue, 14:36:02',
            'Last State:     Terminated',
            '  Reason:       OOMKilled',
            '  Exit Code:    137',
            '  Started:      Tue, 14:20:31',
            '  Finished:     Tue, 14:35:58',
            'Ready:          False',
            'Restart Count:  3',
            'Limits:   cpu: 1   memory: 512Mi',
            'Requests: cpu: 500m memory: 384Mi',
            'Events:',
            '  Warning BackOff  Back-off restarting',
          ]}
          foot={<>137 = 128 + 9 (SIGKILL). Không bắt được, không có shutdown hook.</>}
        />
      );
    case 'logs':
      return cause === 'cache' && action === 'limit' && s.now > T_AGAIN ? (
        <Term
          title="$ kubectl logs catalog-…-x2k4q (limit 1Gi)"
          tone="danger"
          hl={s.hl}
          lines={[
            '[GC (G1 Evacuation Pause) 761M->758M(768M) 412ms]',
            'ERROR o.a.c.c.C.[dispatcherServlet] Servlet.service()',
            'java.lang.OutOfMemoryError: Java heap space',
            '  at java.util.HashMap.resize(HashMap.java:710)',
            '  at c.s.catalog.SearchController.search(…:41)',
            '[Full GC (Allocation Failure) 767M->766M(768M) 2.9s]',
            'WARN  Liveness probe failed: timeout 1s',
          ]}
          foot={<>Giờ là OOM của <b>runtime</b>: có stack trace, tiến trình vẫn sống, GC chạy liên tục.</>}
        />
      ) : (
        <Term
          title="$ kubectl logs …-x2k4q --previous --tail=6"
          tone="kernel"
          hl={s.hl}
          lines={[
            '14:35:57.204 INFO  GET /search?q=giay… 200 38ms',
            '14:35:57.611 INFO  GET /category/12 200 22ms',
            '14:35:57.902 INFO  GET /search?q=ao+thun&page=37… 200 41ms',
            '(hết: không có dòng nào sau đây)',
            '',
            '# so sánh: OOM của runtime để lại dấu vết',
            'java.lang.OutOfMemoryError: Java heap space',
            'FATAL ERROR: Reached heap limit … JavaScript heap out of memory',
          ]}
          foot={<>Log dừng giữa chừng, không lỗi, không stack trace: bị giết từ bên ngoài.</>}
        />
      );
    case 'kernel':
      return (
        <Term
          title="$ journalctl -k · memory.events"
          tone="danger"
          hl={s.hl}
          lines={[
            'oom-kill:constraint=CONSTRAINT_MEMCG,task=java,pid=4021',
            'Memory cgroup out of memory: Killed process 4021 (java)',
            '  total-vm:3215400kB, anon-rss:505812kB, file-rss:21004kB',
            '',
            '$ cat /sys/fs/cgroup/memory.max',
            '536870912',
            '$ cat /sys/fs/cgroup/memory.events',
            'max 1843',
            'oom 3',
            'oom_kill 3',
          ]}
          foot={<>CONSTRAINT_MEMCG: giết vì giới hạn của cgroup, không phải node hết RAM (node còn 9 GB).</>}
        />
      );
    case 'ws':
      return (
        <Tbl
          title="Grafana · working set theo pod"
          tone="net"
          head={['pod', 'ver', 'hiện tại', 'xu hướng']}
          widths={[66, 50, 88, 0]}
          hl={s.hl}
          rows={[
            ['x2k4q', 'v1.8', `${s.m.ws}Mi`, red('↗ +12Mi/ph')],
            ['b7m2d', 'v1.8', '468Mi', red('↗ +13Mi/ph')],
            ['q9t1z', 'v1.8', '301Mi', red('↗ (vừa restart)')],
            ['h4w8c', 'v1.8', '497Mi', red('↗ +12Mi/ph')],
            ['(v1.7 hôm qua)', '', '340Mi', okc('→ phẳng')],
          ]}
          foot={<>Đường thẳng đi lên ở <b>mọi</b> pod mới: tích luỹ theo request, không phải đỉnh nhọn ngẫu nhiên.</>}
        />
      );
    case 'decide':
      return (
        <Tbl
          title="Lựa chọn giảm thiểu"
          tone="kernel"
          head={['cách', 'kết quả thật']}
          widths={[138, 0]}
          hl={s.hl}
          rows={[
            ['rollback v1.7', okc('dừng ngay, không cần biết gốc')],
            ['tăng limit 1Gi', red('hoãn ~50 phút')],
            ['scale 10 → 20 pod', red('mỗi pod vẫn leo, chỉ chậm hơn')],
            ['CronJob restart 15 ph', red('che triệu chứng, mất dấu')],
          ]}
          foot={<>Sự cố trùng thời điểm deploy + bản cũ đã ổn định: rollback trước, hỏi “vì sao” sau.</>}
        />
      );
    case 'diff':
      return cause === 'cache' ? (
        <Term
          title="$ git diff v1.7..v1.8 SearchController.java"
          tone="net"
          hl={1}
          lines={[
            '+ private final Map<String, SearchResult> cache',
            '+     = new ConcurrentHashMap<>();',
            '  @GetMapping("/search")',
            '  public SearchResult search(HttpServletRequest req, …) {',
            '+   String key = req.getQueryString();',
            '+   return cache.computeIfAbsent(key,',
            '+       k -> repo.search(q));',
            '  }',
          ]}
          foot={<>Map chỉ thêm, khoá từ input người dùng: số khoá không có trần.</>}
        />
      ) : cause === 'heap' ? (
        <Term
          title="$ git diff v1.7..v1.8 deploy/deployment.yaml"
          tone="net"
          hl={3}
          lines={[
            '   env:',
            '     - name: JAVA_TOOL_OPTIONS',
            '-      value: "-XX:MaxRAMPercentage=75"',
            '+      value: "-Xmx1g -XX:+UseG1GC"',
            '   resources:',
            '     limits: { memory: 512Mi }',
          ]}
          foot={<>Heap được phép 1024Mi trong container 512Mi.</>}
        />
      ) : (
        <Term
          title="$ git diff v1.7..v1.8 FeedClient.java"
          tone="net"
          hl={2}
          lines={[
            '+ import com.github.luben.zstd.ZstdInputStream;',
            '  byte[] fetchFeed(URI uri) throws IOException {',
            '+   var in = new ZstdInputStream(http.get(uri).body());',
            '+   return in.readAllBytes();   // không close()',
            '  }',
          ]}
          foot={<>Mỗi stream chưa close giữ ~128 KB bộ đệm native tới khi GC dọn đối tượng Java.</>}
        />
      );
    case 'budget': {
      const b = s.budget;
      return (
        <Tbl
          title="Ngân sách bộ nhớ (limit 512Mi)"
          tone={bTotal(b) >= b.limit - 2 ? 'danger' : 'kernel'}
          head={['vùng', 'Mi', 'ghi chú']}
          widths={[110, 54, 0]}
          hl={s.hl}
          rows={[
            ['heap (trần)', String(b.heapMax), cause === 'heap' ? red('-Xmx1g') : 'MaxRAMPercentage=75'],
            ['metaspace', String(b.meta), 'class của Spring, Hibernate'],
            ['code cache', String(b.code), 'JIT'],
            ['thread stack', String(b.threads), '~200 thread'],
            ['GC + khác', String(b.other), 'card table, symbol…'],
            ['native/direct', cause === 'native' ? red(`↗ ${b.native}`) : String(b.native), cause === 'native' ? red('zstd chưa close') : 'NIO, zlib'],
          ]}
          foot={
            <>
              Trần có thể chạm: <b>{b.heapMax + 180}Mi</b> {'>'} 512Mi. Quy tắc: heap ≈ 60–65% limit, phần còn lại cho ngoài heap.
            </>
          }
        />
      );
    }
    case 'canary':
      return (
        <Term
          title="Pod canary để tái hiện (5% traffic)"
          tone="dns"
          lines={[
            'JAVA_TOOL_OPTIONS=',
            '  -XX:MaxRAMPercentage=50',
            '  -XX:+HeapDumpOnOutOfMemoryError',
            '  -XX:HeapDumpPath=/dumps',
            '  -XX:NativeMemoryTracking=summary',
            '',
            '$ jcmd 1 GC.heap_dump /dumps/catalog.hprof',
            'Dumped heap to /dumps/catalog.hprof (291 MB)',
            '$ kubectl cp catalog-canary:/dumps/catalog.hprof .',
          ]}
          foot={<>Heap 50% để JVM chạm trần heap trước kernel: có dump thay vì chết im lặng.</>}
        />
      );
    case 'dump':
      return cause === 'cache' ? (
        <Tbl
          title="Eclipse MAT · Dominator tree"
          tone="danger"
          head={['đối tượng', 'retained']}
          widths={[0, 90]}
          hl={0}
          rows={[
            ['ConcurrentHashMap (SearchController.cache)', red('247 MB 86%')],
            ['  820.000 × SearchResult', '123 MB'],
            ['  820.000 × String (khoá)', '90 MB'],
            ['  Node + Node[1.048.576]', '34 MB'],
            ['HikariPool', '3 MB'],
            ['Hibernate SessionFactory', '9 MB'],
          ]}
          foot={<>Khoá mẫu: q=ao+thun&amp;page=37&amp;sort=price_asc&amp;utm_source=fb&amp;fbclid=… · hit rate 3%</>}
        />
      ) : cause === 'heap' ? (
        <Tbl
          title="Eclipse MAT · Dominator tree"
          tone="ok"
          head={['đối tượng', 'retained']}
          widths={[0, 90]}
          hl={-1}
          rows={[
            ['Hibernate SessionFactory', '9 MB'],
            ['Spring ApplicationContext', '7 MB'],
            ['HikariPool', '3 MB'],
            ['live set sau full GC', okc('148 MB')],
            ['heap đã commit', red('337 MB')],
          ]}
          foot={<>Không ai “giữ” bộ nhớ. JVM chỉ đơn giản là được phép lớn tới 1 GiB.</>}
        />
      ) : (
        <Tbl
          title="jcmd VM.native_memory summary vs RSS"
          tone="danger"
          head={['vùng', 'committed']}
          widths={[0, 100]}
          hl={6}
          rows={[
            ['Java Heap', '182 MB'],
            ['Class (metaspace)', '92 MB'],
            ['Code', '34 MB'],
            ['Thread', '28 MB'],
            ['GC + Other', '19 MB'],
            ['Tổng JVM theo dõi', '355 MB'],
            ['RSS thật của tiến trình', red('505 MB')],
          ]}
          foot={<>150 MB ngoài tầm JVM = malloc của thư viện native · 1.170 ZstdInputStream chưa close.</>}
        />
      );
    case 'fix':
      return (
        <Tbl
          title="Trước / sau"
          tone="ok"
          head={['', 'v1.8', 'v1.8.1']}
          widths={[110, 0, 0]}
          rows={
            cause === 'cache'
              ? [
                  ['cache', red('Map không trần'), okc('LRU 10.000 + TTL 5ph')],
                  ['khoá', red('query thô'), okc('chuẩn hoá')],
                  ['bộ nhớ cache', red('vô hạn'), okc('~3 MB')],
                  ['hit rate', '3%', okc('61%')],
                ]
              : cause === 'heap'
                ? [
                    ['heap', red('-Xmx1g'), okc('60% limit')],
                    ['trần heap', red('1024Mi'), okc('307Mi')],
                    ['CI', '—', okc('chặn Xmx > 70% limit')],
                  ]
                : [
                    ['stream zstd', red('không close'), okc('try-with-resources')],
                    ['glibc arena', '8 × core', okc('MALLOC_ARENA_MAX=2')],
                    ['native', red('↗ không trần'), okc('~10 MB phẳng')],
                  ]
          }
          foot={<>Mọi bộ nhớ sống lâu trong tiến trình phải có trần đo được.</>}
        />
      );
    case 'config':
      return (
        <Tbl
          title="deployment.yaml v1.8.1"
          tone="ok"
          head={['thiết lập', 'giá trị']}
          widths={[196, 0]}
          rows={[
            ['requests.memory', okc('512Mi (= limit)')],
            ['limits.memory', '512Mi'],
            ['MaxRAMPercentage', okc('60 → heap 307Mi')],
            ['ExitOnOutOfMemoryError', okc('bật')],
            ['HeapDumpOnOutOfMemoryError', okc('/dumps (emptyDir)')],
            ['NativeMemoryTracking', 'summary'],
            ['Node.js tương đương', '--max-old-space-size=300'],
          ]}
          foot={<>307 + ~180 = 487Mi {'<'} 512Mi: heap rò thì JVM báo lỗi và để lại dump trước khi kernel ra tay.</>}
        />
      );
    case 'alerts':
      return (
        <Tbl
          title="PrometheusRule · catalog-memory"
          tone="kernel"
          head={['luật', 'điều kiện']}
          widths={[150, 0]}
          rows={[
            ['NearLimit', 'working set / limit > 85% · 10m'],
            ['WillHitLimit', 'predict_linear 30m → limit trong 1h'],
            ['OOMKilled', 'restart + last reason OOMKilled'],
          ]}
          foot={
            <>
              Hôm sự cố: WillHitLimit sẽ kêu lúc <b>14:05</b>, NearLimit lúc 14:13, sớm 15–30 phút so với cảnh báo restart.
              <br />
              <span style={{ color: 'var(--muted)' }}>Vạch cam trên biểu đồ: ngưỡng 85% = 435Mi.</span>
            </>
          }
        />
      );
    case 'soak':
      return (
        <Tbl
          title="Soak test 2 giờ · khoá đuôi dài"
          tone="ok"
          head={['phút', 'working set', 'mục cache', 'p99']}
          widths={[54, 0, 90, 64]}
          rows={[
            ['0', '240Mi', '0', '95 ms'],
            ['30', '352Mi', '10.000', '72 ms'],
            ['60', '358Mi', '10.000', '70 ms'],
            ['90', '361Mi', '10.000', '71 ms'],
            ['120', '360Mi', '10.000', '70 ms'],
          ]}
          foot={<>Test cũ: 20 query lặp 5 phút, cache chỉ thấy 20 khoá. Test mới: 1,9 triệu khoá khác nhau, 2 giờ.</>}
        />
      );
    case 'postmortem':
      return (
        <Tbl
          title="Postmortem INC-1438"
          tone="app"
          head={['', '']}
          widths={[96, 0]}
          rows={[
            ['Tác động', action === 'rollback' ? '14:20–14:47 · p99 1,3 s · lỗi 3%' : '14:20–15:42 · 2 dịch vụ bị evict'],
            ['Gốc', CAUSE_NAME[cause]],
            ['Phát hiện', 'cảnh báo restart, muộn 15 phút'],
            ['Giảm thiểu', action === 'rollback' ? 'rollback 7 phút sau ack' : 'tăng limit (sai) → rollback 15:40'],
            ['Hành động', 'cache có trần · heap 60% · req = limit'],
            ['', 'cảnh báo 85% + predict_linear'],
            ['', 'soak test khoá đuôi dài 2h'],
          ]}
        />
      );
  }
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const cause = parseCause(inputs.cause);
  const action = parseAction(inputs.action);
  const m = s.m;
  const tiles: { label: string; value: string; tone: Tone }[] = [
    { label: 'Giờ', value: hhmm(s.now), tone: 'app' },
    { label: 'Restart / giờ', value: String(m.restartsH), tone: m.restartsH ? 'danger' : 'ok' },
    { label: 'p99', value: msText(m.p99), tone: m.p99 >= 1000 ? 'danger' : m.p99 >= 300 ? 'kernel' : 'ok' },
    { label: 'Lỗi 5xx', value: `${dec(m.err, m.err >= 1 ? 1 : 2)}%`, tone: m.err >= 1 ? 'danger' : 'ok' },
    { label: 'Working set x2k4q', value: `${m.ws}Mi`, tone: m.ws >= m.limit * 0.85 ? 'danger' : 'net' },
    { label: 'Pod Ready', value: `${m.ready}/10`, tone: m.ready < 10 ? 'danger' : 'ok' },
  ];
  return (
    <Stage label="Điều tra sự cố pod OOMKilled">
      <Label x={20} y={32} size={18} weight={700}>
        {`catalog-service · ${s.now >= T_END ? 'hôm sau' : hhmm(s.now)} · ${s.head}`}
      </Label>
      <Pill x={940 - (s.phase.text.length * 6.7 + 14)} y={16} text={s.phase.text} tone={s.phase.tone} solid />
      <Chart s={s} cause={cause} action={action} />
      <BudgetBar s={s} />
      <Pods s={s} />
      <SidePanel s={s} cause={cause} action={action} />
      {tiles.map((t, i) => (
        <Html key={i} x={20 + i * 155} y={414} w={147} h={60}>
          <div className={`minitable tone-${t.tone}`} style={{ height: '100%', padding: '3px 10px' }}>
            <div style={{ fontSize: 13, color: 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{t.label}</div>
            <div style={{ fontSize: 22, fontWeight: 700, color: 'var(--tone)', whiteSpace: 'nowrap', lineHeight: 1.2 }}>{t.value}</div>
          </div>
        </Html>
      ))}
      <Label x={20} y={508} size={15} tone="muted">
        {s.caption}
      </Label>
      {s.verdict && <Pill x={940 - (s.verdict.text.length * 6.7 + 14)} y={494} text={s.verdict.text} tone={s.verdict.tone} solid />}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần</h2>
      <p>
        “Pod restart liên tục sau deploy” là một trong những sự cố hay gặp nhất khi chạy dịch vụ trên Kubernetes. Triệu chứng giống hệt nhau (exit
        137, OOMKilled) nhưng gốc rất khác: cache không trần, heap đặt sai so với limit, rò bộ nhớ native. Người chưa vận hành thường làm hai việc
        sai: tăng limit, hoặc mở code ra đoán. Bài này đi theo trình tự người đã trực sự cố thật hay làm: đọc tín hiệu, giảm thiểu, rồi mới tìm
        gốc bằng bằng chứng. Cơ chế rò bộ nhớ nói chung ở bài <a href="#/lesson/memory-leak">Memory leak</a>; GC ở{' '}
        <a href="#/lesson/garbage-collection">Garbage collection</a>.
      </p>

      <h2>Cách hoạt động: ai giết tiến trình?</h2>
      <ul>
        <li>
          <code>limits.memory</code> trở thành <code>memory.max</code> của cgroup. Khi cgroup cần thêm trang mà không đòi lại được (page cache đã
          dọn hết), kernel chạy OOM killer <i>trong phạm vi cgroup</i> và gửi SIGKILL. Exit code 128 + 9 = <b>137</b>, Reason <b>OOMKilled</b>.
        </li>
        <li>
          <code>requests.memory</code> chỉ dùng để xếp lịch (và tính QoS, oom_score_adj). Request thấp hơn limit nhiều thì node bị overcommit; khi
          node thật sự thiếu, kubelet evict pod dùng vượt request trước.
        </li>
        <li>
          Runtime có trần riêng: <code>-Xmx</code>/<code>MaxRAMPercentage</code> (JVM), <code>--max-old-space-size</code> (Node), GCHeapHardLimit
          (.NET), <code>GOMEMLIMIT</code> (Go, giới hạn mềm). Trần runtime + phần ngoài heap phải nhỏ hơn limit, nếu không kernel giết trước khi runtime
          kịp báo lỗi.
        </li>
        <li>
          CrashLoopBackOff: kubelet chờ 10 s, 20 s, 40 s… tối đa 5 phút giữa các lần khởi động lại; reset khi container chạy được 10 phút.
        </li>
      </ul>

      <h2>Phân biệt nhanh</h2>
      <table>
        <thead>
          <tr>
            <th>Dấu hiệu</th>
            <th>Kernel/cgroup giết</th>
            <th>Runtime hết heap</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Exit code</td>
            <td>137, Reason OOMKilled</td>
            <td>Java: 1 hoặc 3 (ExitOnOutOfMemoryError), có thể không thoát; Node: 134 (abort)</td>
          </tr>
          <tr>
            <td>Log</td>
            <td>Dừng đột ngột, không lỗi</td>
            <td>OutOfMemoryError + stack trace; “JavaScript heap out of memory”</td>
          </tr>
          <tr>
            <td>Bằng chứng</td>
            <td>
              <code>journalctl -k</code>, <code>memory.events</code> oom_kill
            </td>
            <td>Heap dump / heap snapshot, GC log</td>
          </tr>
          <tr>
            <td>Hướng điều tra</td>
            <td>So trần runtime + ngoài heap với limit; NMT vs RSS</td>
            <td>Dominator tree, so sánh hai snapshot</td>
          </tr>
        </tbody>
      </table>

      <h2>Tương đương trên các runtime</h2>
      <table>
        <thead>
          <tr>
            <th>Runtime</th>
            <th>Đặt trần heap</th>
            <th>Chụp bộ nhớ</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>JVM</td>
            <td>
              <code>-XX:MaxRAMPercentage=60</code>
            </td>
            <td>
              <code>jcmd 1 GC.heap_dump</code>, HeapDumpOnOutOfMemoryError, NMT, Eclipse MAT
            </td>
          </tr>
          <tr>
            <td>Node.js</td>
            <td>
              <code>--max-old-space-size</code> (MB), khoảng 60–70% limit
            </td>
            <td>
              <code>--heapsnapshot-near-heap-limit</code>, <code>--heapsnapshot-signal</code>, Chrome DevTools
            </td>
          </tr>
          <tr>
            <td>Go</td>
            <td>
              <code>GOMEMLIMIT</code> ~80–90% limit (mềm)
            </td>
            <td>
              <code>pprof</code> heap (<code>/debug/pprof/heap</code>)
            </td>
          </tr>
          <tr>
            <td>.NET</td>
            <td>
              <code>DOTNET_GCHeapHardLimitPercent</code> (mặc định 75% limit)
            </td>
            <td>
              <code>dotnet-gcdump</code>, <code>dotnet-dump</code>
            </td>
          </tr>
          <tr>
            <td>Rust</td>
            <td>Không có GC: tự đặt trần cho cache/hàng đợi</td>
            <td>jemalloc heap profiling, heaptrack</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp & hiểu nhầm</h2>
      <ul>
        <li>
          <b>“OOMKilled thì tăng limit.”</b> Chỉ đúng khi bộ nhớ phẳng ở mức cao ổn định. Đường đi lên đều thì limit nào cũng chỉ hoãn, lại còn
          làm node overcommit nếu request không tăng theo.
        </li>
        <li>
          <b>Đặt <code>-Xmx</code> bằng limit.</b> Bỏ quên metaspace, thread stack, code cache, direct buffer: JVM Spring Boot thường cần 150–250Mi ngoài
          heap.
        </li>
        <li>
          <b>Tìm OutOfMemoryError trong log của pod 137.</b> Sẽ không có: tiến trình bị SIGKILL. Dùng <code>--previous</code> và log kernel.
        </li>
        <li>
          <b>Đọc <code>top</code> bên trong container.</b> Số liệu là của cả node. Đọc <code>/sys/fs/cgroup/memory.current</code> hoặc metric
          working set.
        </li>
        <li>
          <b>Cache “tạm thời” bằng Map.</b> Bộ nhớ tỉ lệ với số khoá khác nhau từng gặp. Khoá từ input người dùng thì không có trần. Mọi cache cần
          kích thước tối đa, TTL và metric (bài <a href="#/lesson/lru-cache">LRU cache</a>).
        </li>
        <li>
          <b>Test tải lặp vài query.</b> Không bao giờ thấy lỗi phụ thuộc số khoá khác nhau. Dùng phân phối thật và chạy đủ lâu.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <pre>
        <code>{`kubectl get pods -l app=catalog -w
kubectl describe pod <pod> | grep -A6 "Last State"
kubectl logs <pod> --previous
kubectl top pod -l app=catalog --containers
kubectl get events --field-selector reason=OOMKilling      # có trên một số bản/nhà cung cấp
cat /sys/fs/cgroup/memory.current /sys/fs/cgroup/memory.max /sys/fs/cgroup/memory.events
jcmd 1 VM.flags | tr ' ' '\\n' | grep -E "MaxHeapSize|MaxRAMPercentage"
jcmd 1 VM.native_memory summary
# PromQL
container_memory_working_set_bytes{container="catalog"} / on(pod) kube_pod_container_resource_limits{resource="memory", container="catalog"}
increase(kube_pod_container_status_restarts_total{container="catalog"}[1h])`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/docker-container">Docker container (cgroup)</a>, <a href="#/lesson/k8s-deployment">Kubernetes Deployment</a>,{' '}
        <a href="#/lesson/prometheus-grafana">Prometheus & Grafana</a>, <a href="#/lesson/slow-api-incident">Sự cố API chậm</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'oom-incident',
  section: 'capstone',
  order: 929,
  level: 'Middle',
  title: 'Sự cố: pod bị OOMKilled liên tục sau bản deploy mới',
  short: 'Sự cố OOMKilled',
  summary:
    'Sau deploy, pod khởi động lại 30 lần mỗi giờ: đọc exit code 137, so heap với giới hạn container, tìm cache không giới hạn bằng heap dump, sửa và đặt request/limit hợp lý.',
  code: [
    { name: 'cache', lang: 'go', source: '', variants: CACHE, caption: 'Cache sai (v1.8) và cache có giới hạn (v1.8.1)' },
    { name: 'deploy.yaml', lang: 'yaml', source: YAML, caption: 'Deployment trước/sau và luật cảnh báo' },
    { name: 'investigate.sh', lang: 'shell', source: SH, caption: 'Các lệnh điều tra và giảm thiểu' },
  ],
  inputs: [
    {
      key: 'cause',
      label: 'Nguyên nhân thật',
      type: 'select',
      options: [
        { value: 'cache', label: 'Cache theo query string không giới hạn' },
        { value: 'heap', label: 'Heap đặt lớn hơn limit (-Xmx1g)' },
        { value: 'native', label: 'Rò bộ nhớ native/off-heap' },
      ],
    },
    {
      key: 'action',
      label: 'Hành động đầu tiên',
      type: 'select',
      options: [
        { value: 'rollback', label: 'Rollback v1.7 rồi sửa gốc' },
        { value: 'limit', label: 'Chỉ tăng limit lên 1Gi' },
      ],
    },
  ],
  defaults: { cause: 'cache', action: 'rollback' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'net', label: 'Working set, điều tra' },
    { tone: 'app', label: 'Heap JVM' },
    { tone: 'dns', label: 'Metaspace, code cache, canary' },
    { tone: 'danger', label: 'Limit, OOMKilled, native' },
    { tone: 'ok', label: 'Ổn định, đã sửa' },
  ],
};

export default lesson;
