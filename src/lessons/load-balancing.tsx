import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Slots, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Algo = 'rr' | 'lc' | 'hash';
type Where = 'c0' | 'c1' | 'c2' | 'c3' | 'lb' | 's0' | 's1' | 's2';

interface Active {
  id: string;
  text: string;
  end: number;
  tone: Tone;
}
interface Srv {
  /** Theo LB: còn trong pool hay không. */
  up: boolean;
  /** Thực tế: tiến trình còn sống không. */
  alive: boolean;
  fails: number;
  active: Active[];
}
interface S {
  srv: Srv[];
  rr: number;
  pkt: null | { key: string; at: Where; layers: PacketLayer[]; caption?: string };
  hl: string[];
  algo: [string, string];
  hc: string;
  hcTone: Tone;
  hist: { id: string; who: string; to: string; tone: Tone }[];
  wsOn: number | null;
}

const CLIENTS = [
  { name: 'A', ip: '14.161.2.11', hash: 7 },
  { name: 'B', ip: '27.72.9.40', hash: 9 },
  { name: 'C', ip: '113.22.5.7', hash: 5 },
  { name: 'D', ip: '171.244.3.8', hash: 4 },
];
const SRV_IP = ['10.0.0.1', '10.0.0.2', '10.0.0.3'];

interface Req {
  id: string;
  c: number;
  path: string;
  dur: number;
  short: string;
  ws?: boolean;
}
const REQS: Req[] = [
  { id: 'r1', c: 0, path: '/api/report', dur: 8, short: 'rpt' },
  { id: 'r2', c: 1, path: '/api/cart', dur: 1, short: 'cart' },
  { id: 'r3', c: 2, path: '/api/cart', dur: 1, short: 'cart' },
  { id: 'r4', c: 3, path: '/ws/chat', dur: 99, short: 'ws', ws: true },
  { id: 'r5', c: 0, path: '/api/cart', dur: 1, short: 'cart' },
  { id: 'r6', c: 1, path: '/api/report', dur: 8, short: 'rpt' },
  { id: 'r7', c: 2, path: '/api/cart', dur: 1, short: 'cart' },
  { id: 'r8', c: 1, path: '/api/cart', dur: 1, short: 'cart' },
];

const ALGO_NAME: Record<Algo, string> = { rr: 'round robin', lc: 'least connections', hash: 'IP hash' };

const NGINX = `# nginx.conf: load balancer L7 đứng trước 3 server Node
upstream api {      # max_fails/fail_timeout = health check THỤ ĐỘNG
    # (trống) = round robin, mặc định
    # least_conn;   = ít kết nối nhất
    # ip_hash;      = cùng IP → cùng server
    server 10.0.0.1:8080 max_fails=2 fail_timeout=10s;
    server 10.0.0.2:8080 max_fails=2 fail_timeout=10s;
    server 10.0.0.3:8080 max_fails=2 fail_timeout=10s;
}

server {
    listen 443 ssl;        # LB giải mã TLS → thấy HTTP (L7)
    location /api/ {
        proxy_pass http://api;
        proxy_next_upstream error timeout;  # lỗi → thử server khác
    }
    location /ws/ {
        proxy_pass http://api;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 3600s;           # WebSocket sống lâu
    }
}
`;

const LB: CodeFile['variants'] = {
  go: {
    file: 'lb.go',
    source: `// lb.go: ba cách chọn server (rút gọn)
func pick(r *http.Request, servers []*Server, algo string) *Server {
	up := healthy(servers) // chỉ chọn trong các server đang UP «up»
	switch algo {
	case "round_robin":
		return up[next.Add(1)%uint64(len(up))] // lần lượt «rr»
	case "least_conn":
		return minBy(up, func(s *Server) int64 { return s.Active.Load() }) // ít việc nhất «lc»
	case "ip_hash":
		return up[hash(clientIP(r))%uint32(len(up))] «hash»
	}
	return nil
}

// health check chủ động: mỗi 2 giây hỏi từng server
func healthLoop(servers []*Server) {
	client := http.Client{Timeout: time.Second}
	for range time.Tick(2 * time.Second) { «health»
		for _, s := range servers {
			res, err := client.Get(s.URL + "/healthz") «probe»
			if err == nil && res.StatusCode == 200 { «fails»
				s.Fails = 0
			} else {
				s.Fails++
			}
			s.Healthy = s.Fails < 2 // 2 lần lỗi liên tiếp → DOWN «healthy»
		}
	}
}
`,
  },
  node: {
    file: 'lb.ts',
    source: `// lb.ts: ba cách chọn server (rút gọn)
function pick(req: Req, servers: Server[], algo: Algo): Server {
  const up = servers.filter((s) => s.healthy); «up»
  switch (algo) {
    case "round_robin": return up[rr++ % up.length];             // lần lượt «rr»
    case "least_conn":  return minBy(up, (s) => s.activeConns);  // ít việc nhất «lc»
    case "ip_hash":     return up[hash(req.clientIp) % up.length]; «hash»
  }
}

// health check chủ động: mỗi 2 giây hỏi từng server
setInterval(async () => { «health»
  for (const s of servers) {
    const ok = await fetch(s.url + "/healthz", { signal: AbortSignal.timeout(1000) }) «probe»
      .then((r) => r.ok, () => false);
    s.fails = ok ? 0 : s.fails + 1; «fails»
    s.healthy = s.fails < 2;     // 2 lần lỗi liên tiếp → DOWN «healthy»
  }
}, 2000);
`,
  },
  java: {
    file: 'LoadBalancer.java',
    source: `// LoadBalancer.java: ba cách chọn server (rút gọn, Spring Boot)
@Component
class LoadBalancer {
  private final List<Backend> servers;
  private final AtomicLong next = new AtomicLong();
  private final RestClient http; // timeout 1 s

  Backend pick(HttpServletRequest req, Algo algo) {
    var up = servers.stream().filter(Backend::isHealthy).toList(); «up»
    return switch (algo) {
      case ROUND_ROBIN -> up.get((int) (next.getAndIncrement() % up.size())); // lần lượt «rr»
      case LEAST_CONN -> Collections.min(up, Comparator.comparingInt(Backend::getActiveConns)); «lc»
      case IP_HASH -> up.get(Math.floorMod(req.getRemoteAddr().hashCode(), up.size())); «hash»
    };
  }

  // health check chủ động: mỗi 2 giây hỏi từng server
  @Scheduled(fixedRate = 2000) «health»
  void healthCheck() {
    for (Backend s : servers) {
      boolean ok;
      try {
        ok = http.get().uri(s.getUrl() + "/healthz").retrieve() «probe»
            .toBodilessEntity().getStatusCode().is2xxSuccessful();
      } catch (RestClientException e) { ok = false; }
      s.setFails(ok ? 0 : s.getFails() + 1); «fails»
      s.setHealthy(s.getFails() < 2); // 2 lần lỗi liên tiếp → DOWN «healthy»
    }
  }
}
`,
  },
  csharp: {
    file: 'LoadBalancer.cs',
    source: `// LoadBalancer.cs: ba cách chọn server (rút gọn, .NET)
class LoadBalancer(List<Backend> servers, HttpClient http) // http.Timeout = 1 s
{
    long next;

    public Backend Pick(HttpContext ctx, Algo algo)
    {
        var up = servers.Where(s => s.Healthy).ToList(); «up»
        return algo switch
        {
            Algo.RoundRobin => up[(int)(Interlocked.Increment(ref next) % up.Count)], // lần lượt «rr»
            Algo.LeastConn => up.MinBy(s => s.ActiveConns)!, // ít việc nhất «lc»
            _ => up[(int)(Hash(ctx.Connection.RemoteIpAddress!) % (uint)up.Count)], // ip_hash «hash»
        };
    }

    // health check chủ động: mỗi 2 giây hỏi từng server
    public async Task HealthLoop(CancellationToken ct)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(2)); «health»
        while (await timer.WaitForNextTickAsync(ct))
            foreach (var s in servers)
            {
                bool ok;
                try { ok = (await http.GetAsync(s.Url + "/healthz", ct)).IsSuccessStatusCode; } «probe»
                catch (HttpRequestException) { ok = false; }
                s.Fails = ok ? 0 : s.Fails + 1; «fails»
                s.Healthy = s.Fails < 2; // 2 lần lỗi liên tiếp → DOWN «healthy»
            }
    }
}
`,
  },
  rust: {
    file: 'lb.rs',
    source: `// lb.rs: ba cách chọn server (rút gọn, tokio + reqwest)
fn pick<'a>(ip: IpAddr, servers: &'a [Backend], algo: Algo) -> Option<&'a Backend> {
    let up: Vec<&Backend> = servers.iter().filter(|s| s.healthy.load(Relaxed)).collect(); «up»
    if up.is_empty() { return None; }
    match algo {
        Algo::RoundRobin => Some(up[NEXT.fetch_add(1, Relaxed) % up.len()]), // lần lượt «rr»
        Algo::LeastConn => up.into_iter().min_by_key(|s| s.active.load(Relaxed)), // ít việc nhất «lc»
        Algo::IpHash => Some(up[hash(&ip) as usize % up.len()]), «hash»
    }
}

// health check chủ động: mỗi 2 giây hỏi từng server
async fn health_loop(servers: Arc<Vec<Backend>>) {
    let http = reqwest::Client::builder().timeout(Duration::from_secs(1)).build().unwrap();
    let mut tick = tokio::time::interval(Duration::from_secs(2)); «health»
    loop {
        tick.tick().await;
        for s in servers.iter() {
            let res = http.get(format!("{}/healthz", s.url)).send().await; «probe»
            let ok = matches!(res, Ok(ref r) if r.status().is_success());
            if ok { s.fails.store(0, Relaxed) } else { s.fails.fetch_add(1, Relaxed); } «fails»
            s.healthy.store(s.fails.load(Relaxed) < 2, Relaxed); // 2 lần lỗi → DOWN «healthy»
        }
    }
}
`,
  },
};

const PICK_LINES: Record<Algo, string> = { rr: 'lb:@up,@rr', lc: 'lb:@up,@lc', hash: 'lb:@up,@hash' };

function build(inputs: Record<string, unknown>) {
  const algo = (String(inputs.algo ?? 'rr') as Algo) in ALGO_NAME ? (String(inputs.algo ?? 'rr') as Algo) : 'rr';
  const kill = inputs.kill === undefined ? true : Boolean(inputs.kill);
  const aname = ALGO_NAME[algo];

  const r = recorder<S>({
    srv: [0, 1, 2].map(() => ({ up: true, alive: true, fails: 0, active: [] })),
    rr: 0,
    pkt: null,
    hl: [],
    algo: ['', ''],
    hc: 'GET /healthz mỗi 2s: S1 ✓ S2 ✓ S3 ✓',
    hcTone: 'ok',
    hist: [],
    wsOn: null,
  });
  const s = r.state;
  const sname = (i: number) => `S${i + 1}`;
  const counts = () => s.srv.map((v, i) => `${sname(i)}=${v.active.length}`).join(' · ');
  const reqLayers = (q: Req, tone?: Tone): PacketLayer[] => [
    { text: `${q.ws ? 'WS' : 'GET'} ${q.path}`, tone: tone ?? (q.ws ? 'dns' : 'app') },
  ];

  const setAlgoIdle = () => {
    if (algo === 'rr') s.algo = ['lần lượt S1 → S2 → S3 → S1…', `lượt tới: ${sname(s.rr)}`];
    else if (algo === 'lc') s.algo = ['chọn server ít kết nối nhất', `hiện tại: ${counts()}`];
    else s.algo = ['server = hash(IP client) mod N', `N = ${s.srv.filter((v) => v.up).length} server đang UP`];
  };

  /** Chọn server theo thuật toán (theo góc nhìn của LB). Trả về chỉ số và lời giải thích. */
  const pick = (q: Req, exclude: number[] = []): { idx: number; why: ReactNode } => {
    const up = [0, 1, 2].filter((i) => s.srv[i].up && !exclude.includes(i));
    if (algo === 'rr') {
      let idx = s.rr;
      for (let k = 0; k < 3 && !up.includes(idx); k++) idx = (idx + 1) % 3;
      const skipped = idx !== s.rr;
      const from = s.rr;
      s.rr = (idx + 1) % 3;
      s.algo = [`đến lượt ${sname(from)}${skipped ? ` (bỏ qua, chọn ${sname(idx)})` : ''}`, `lượt tới: ${sname(s.rr)}`];
      return {
        idx,
        why: (
          <>
            Round robin không nhìn request hay tải: tới lượt ai thì người đó nhận. Lượt này là <b>{sname(idx)}</b>
            {skipped ? `, vì ${sname(from)} không dùng được` : ''}.
          </>
        ),
      };
    }
    if (algo === 'lc') {
      const before = counts();
      let idx = up[0];
      for (const i of up) if (s.srv[i].active.length < s.srv[idx].active.length) idx = i;
      s.algo = [`kết nối: ${before}`, `ít nhất → ${sname(idx)}`];
      return {
        idx,
        why: (
          <>
            Least connections đếm số kết nối đang mở tới từng server ({before}) và chọn server ít nhất: <b>{sname(idx)}</b>
            {up.filter((i) => s.srv[i].active.length === s.srv[idx].active.length).length > 1 ? ' (hoà thì lấy server đứng trước)' : ''}.
          </>
        ),
      };
    }
    const h = CLIENTS[q.c].hash;
    const idx = up[h % up.length];
    s.algo = [`hash(${CLIENTS[q.c].ip}) = ${h}`, `${h} mod ${up.length} = ${h % up.length} → ${sname(idx)}`];
    return {
      idx,
      why: (
        <>
          IP hash băm IP của client {CLIENTS[q.c].name}: {h} mod {up.length} = {h % up.length}, nên luôn về <b>{sname(idx)}</b> chừng nào số
          server không đổi.
        </>
      ),
    };
  };

  const expire = (t: number) => {
    for (const v of s.srv) v.active = v.active.filter((a) => a.end > t);
  };
  const assign = (q: Req, idx: number, t: number, id = q.id) => {
    s.srv[idx].active.push({ id, text: `${CLIENTS[q.c].name}·${q.short}`, end: t + q.dur, tone: q.ws ? 'dns' : 'app' });
    if (q.ws) s.wsOn = idx;
    s.hist.push({ id, who: CLIENTS[q.c].name, to: sname(idx), tone: q.ws ? 'dns' : 'ok' });
  };

  /* ---------- Mở đầu ---------- */
  setAlgoIdle();
  r.step({
    title: 'Một tên miền, ba server phía sau',
    note: (
      <>
        <p>
          Một server Node chỉ chịu được chừng ấy request. Muốn phục vụ nhiều hơn, ta chạy <b>3 bản</b> giống nhau (S1, S2, S3) và đặt một{' '}
          <b>load balancer</b> (LB) phía trước. DNS của <code>shop.vn</code> trỏ tới IP của LB; client không biết, cũng không cần biết, có
          bao nhiêu server phía sau.
        </p>
        <p>
          LB phải trả lời hai câu hỏi cho mỗi request: <b>gửi cho ai?</b> (thuật toán, ở đây là <b>{aname}</b>) và{' '}
          <b>ai còn sống?</b> (health check).
        </p>
      </>
    ),
    code: 'nginx.conf:2-9',
    log: log.app(`upstream api: 3 server, thuật toán = ${aname}`),
  });

  /* ---------- r1: chi tiết 3 bước + L4/L7 ---------- */
  const q1 = REQS[0];
  r.step(
    {
      title: `Client A gửi GET ${q1.path}`,
      note: (
        <p>
          Client A mở kết nối TCP + TLS tới IP của LB, rồi gửi request. Đây là một báo cáo nặng, server sẽ mất khá lâu để xử lý (giữ kết nối
          mở trong nhiều nhịp).
        </p>
      ),
      log: log.net(`A ${CLIENTS[0].ip} → LB :443`),
    },
    () => {
      s.pkt = { key: q1.id, at: 'c0', layers: reqLayers(q1) };
      s.hl = ['c0'];
    },
  );
  r.step(
    {
      title: 'LB nhìn thấy gì? L4 và L7',
      note: (
        <>
          <p>
            Tuỳ loại LB mà nó "đọc" được tới đâu trong gói tin:
          </p>
          <ul>
            <li>
              <b>L4 (tầng transport)</b>: chỉ nhìn IP và cổng. Nó chọn server ngay khi thấy gói SYN rồi chuyển tiếp nguyên luồng byte (thường
              là TLS đã mã hoá). Nhanh, rẻ, xử lý được mọi giao thức TCP/UDP, nhưng không biết URL, cookie hay header. Ví dụ: AWS NLB, LVS.
            </li>
            <li>
              <b>L7 (tầng ứng dụng)</b>: giải mã TLS, đọc HTTP, nên route được theo đường dẫn (<code>/ws/</code> khác <code>/api/</code>),
              thêm header <code>X-Forwarded-For</code>, retry request lỗi. Tốn CPU hơn. Ví dụ: nginx, HAProxy, AWS ALB, Envoy.
            </li>
          </ul>
          <p>LB trong bài này là L7.</p>
        </>
      ),
      code: 'nginx.conf:12-14',
      log: log.os('L7: TLS terminate → HTTP GET /api/report'),
    },
    () => {
      s.pkt = {
        key: q1.id,
        at: 'lb',
        layers: [{ text: 'IP', tone: 'net' }, { text: 'TCP :443', tone: 'kernel' }, ...reqLayers(q1)],
        caption: 'L4 chỉ thấy IP + TCP',
      };
      s.hl = ['lb'];
    },
  );
  expire(1);
  const p1 = pick(q1);
  assign(q1, p1.idx, 1);
  r.step(
    {
      title: `${aname}: request 1 → ${sname(p1.idx)}`,
      note: (
        <>
          <p>{p1.why}</p>
          <p>
            LB mở (hoặc dùng lại) một kết nối riêng tới <code>{SRV_IP[p1.idx]}:8080</code> và chuyển request đi. Với server, "client" là LB;
            IP thật của A nằm trong header <code>X-Forwarded-For</code>.
          </p>
        </>
      ),
      code: PICK_LINES[algo],
      log: log.net(`r1 A ${q1.path} → ${sname(p1.idx)}`),
    },
    () => {
      s.pkt = { key: q1.id, at: `s${p1.idx}` as Where, layers: reqLayers(q1), caption: 'X-Forwarded-For: ' + CLIENTS[0].ip };
      s.hl = ['lb', `s${p1.idx}`];
    },
  );

  /* ---------- Request thường ---------- */
  const handle = (q: Req, t: number, extra?: ReactNode) => {
    expire(t);
    const p = pick(q);
    let target = p.idx;
    if (!s.srv[target].alive) {
      // Server đã chết nhưng LB chưa biết → 502 → retry
      const dead = target;
      r.step(
        {
          title: `${CLIENTS[q.c].name} → ${sname(dead)}: kết nối bị từ chối!`,
          note: (
            <>
              <p>
                {p.why} Nhưng {sname(dead)} đã chết; LB chưa biết vì health check chưa đủ 2 lần lỗi. Kết nối tới{' '}
                <code>{SRV_IP[dead]}:8080</code> bị từ chối (<code>ECONNREFUSED</code>).
              </p>
              {algo === 'lc' && (
                <p>
                  Least connections còn <b>thích</b> server chết: nó có 0 kết nối vì mọi kết nối cũ đã bị cắt. Một server lỗi nhưng trả lời
                  nhanh có thể hút hết traffic. Đây là lý do health check quan trọng.
                </p>
              )}
              <p className="muted">
                Nhờ <code>proxy_next_upstream error</code>, LB không trả 502 ngay mà thử server khác. An toàn vì GET là idempotent; với POST,
                retry có thể làm đặt hàng hai lần, nên nginx mặc định <b>không</b> thử lại POST/PATCH (trừ khi thêm{' '}
                <code>non_idempotent</code>). Riêng lỗi "kết nối bị từ chối" thì request chưa tới server nào, retry luôn an toàn.
              </p>
            </>
          ),
          code: 'nginx.conf:15',
          log: [log.warn(`${q.id} → ${sname(dead)}: ECONNREFUSED`), log.os(`proxy_next_upstream: thử server khác`)],
        },
        () => {
          s.pkt = { key: q.id, at: `s${dead}` as Where, layers: reqLayers(q, 'danger'), caption: 'ECONNREFUSED' };
          s.hl = ['lb', `s${dead}`];
        },
      );
      const p2 = pick(q, [dead]);
      target = p2.idx;
      assign(q, target, t);
      r.step(
        {
          title: `Retry: ${q.id} chuyển sang ${sname(target)}`,
          note: (
            <p>
              LB chọn lại trong số server còn lại: <b>{sname(target)}</b>. Client {CLIENTS[q.c].name} không thấy lỗi, chỉ thấy request chậm hơn
              một chút. Nếu không có retry, client sẽ nhận <code>502 Bad Gateway</code>.
            </p>
          ),
          code: 'nginx.conf:14-15',
          log: log.ok(`${q.id} retry → ${sname(target)} 200 OK`),
        },
        () => {
          s.pkt = { key: q.id, at: `s${target}` as Where, layers: reqLayers(q), caption: 'retry' };
          s.hl = ['lb', `s${target}`];
        },
      );
      return target;
    }
    assign(q, target, t);
    r.step(
      {
        title: `Request ${t}: ${CLIENTS[q.c].name} ${q.ws ? 'mở WebSocket' : `GET ${q.path}`} → ${sname(target)}`,
        note: (
          <>
            <p>{p.why}</p>
            {extra}
          </>
        ),
        code: PICK_LINES[algo],
        log: log.net(`${q.id} ${CLIENTS[q.c].name} ${q.path} → ${sname(target)}`),
      },
      () => {
        s.pkt = { key: q.id, at: `s${target}` as Where, layers: reqLayers(q) };
        s.hl = [`c${q.c}`, 'lb', `s${target}`];
      },
    );
    return target;
  };

  handle(
    REQS[1],
    2,
    <p className="muted">
      Request nhẹ, xử lý xong ngay trong nhịp này. Các request ngắn đến rồi đi, request báo cáo vẫn giữ kết nối.
    </p>,
  );
  handle(REQS[2], 3);

  /* ---------- r4: WebSocket ---------- */
  const wsIdx = handle(
    REQS[3],
    4,
    <p>
      Đây không phải request bình thường: <code>GET /ws/chat</code> với header <code>Upgrade: websocket</code>. Server trả{' '}
      <code>101 Switching Protocols</code> và kết nối TCP này được giữ mở hàng giờ.
    </p>,
  );
  r.step(
    {
      title: `WebSocket: mọi tin nhắn của D đều tới ${sname(wsIdx)}`,
      note: (
        <>
          <p>
            Khi D gửi tin nhắn, nó là một <b>frame</b> trên kết nối đã mở, không phải request mới. LB không chọn lại server: nó chỉ chuyển byte
            qua kết nối đã ghép sẵn tới {sname(wsIdx)}. Kết nối WebSocket tự nhiên "dính" một server.
          </p>
          <p>
            Vấn đề là những thứ <b>trước</b> khi có kết nối đó. Ví dụ Socket.IO bắt tay bằng vài request HTTP polling liên tiếp; nếu round
            robin gửi chúng tới 3 server khác nhau, server thứ hai không biết session do server thứ nhất tạo và báo lỗi. Cần{' '}
            <b>sticky session</b>: LB gắn cookie (<code>SERVERID=s{wsIdx + 1}</code>) hoặc dùng IP hash để mọi request của một client về cùng
            server.
          </p>
          <p className="muted">
            Kết nối WebSocket cũng làm round robin lệch tải: một kết nối tính là "1 lượt" nhưng chiếm server hàng giờ. Least connections xử lý
            tốt hơn.
          </p>
        </>
      ),
      code: 'nginx.conf:17-22',
      log: log.app(`D: WS frame "chào cả nhà" → ${sname(wsIdx)}`),
    },
    () => {
      s.pkt = { key: 'wsf', at: `s${wsIdx}` as Where, layers: [{ text: 'WS frame "chào"', tone: 'dns' }] };
      s.hl = ['c3', 'lb', `s${wsIdx}`];
    },
  );

  /* ---------- Server 2 chết ---------- */
  if (kill) {
    const lost = s.srv[1].active.map((a) => a.text);
    const wsLost = s.wsOn === 1;
    r.step(
      {
        title: 'Server 2 sập',
        note: (
          <>
            <p>
              Tiến trình Node trên S2 chết (hết bộ nhớ, deploy lỗi, máy mất điện…). Mọi kết nối đang mở tới nó bị cắt
              {lost.length ? (
                <>
                  : <b>{lost.join(', ')}</b> mất
                </>
              ) : (
                ' (lúc này nó không có kết nối nào)'
              )}
              .{wsLost && ' WebSocket của D bị đứt, app chat bên D sẽ phải kết nối lại.'}
            </p>
            <p>
              Nhưng LB <b>chưa biết</b>. Trong pool, S2 vẫn là UP. LB chỉ biết khi health check thất bại hoặc khi chính nó gửi request vào và bị
              lỗi.
            </p>
          </>
        ),
        log: log.warn('S2: process exited (code 137)'),
      },
      () => {
        s.srv[1].alive = false;
        s.srv[1].active = [];
        if (wsLost) s.wsOn = null;
        s.pkt = null;
        s.hl = ['s1'];
      },
    );
    r.step(
      {
        title: 'Health check lần 1: S2 không trả lời',
        note: (
          <p>
            Cứ 2 giây LB gọi <code>GET /healthz</code> tới từng server. S1 và S3 trả <code>200</code>; S2 timeout. Một lần lỗi chưa đủ: mạng
            có thể chập chờn một chút, loại server quá vội sẽ làm pool "nhấp nháy". LB ghi nhận <b>fails = 1</b> và vẫn để S2 trong pool.
          </p>
        ),
        code: 'lb:@health,@probe,@fails,@healthy',
        log: [log.ok('healthz S1 200, S3 200'), log.warn('healthz S2 timeout (1/2)')],
      },
      () => {
        s.srv[1].fails = 1;
        s.hc = 'healthz: S1 ✓ · S2 ✗ (1/2) · S3 ✓';
        s.hcTone = 'kernel';
        s.pkt = { key: 'hc1', at: 's1', layers: [{ text: 'GET /healthz', tone: 'ok' }], caption: 'timeout' };
        s.hl = ['lb', 's1'];
      },
    );
  }

  handle(REQS[4], 5);

  if (kill) {
    r.step(
      {
        title: 'Health check lần 2: S2 bị đánh dấu DOWN',
        note: (
          <>
            <p>
              Lỗi lần thứ hai liên tiếp: LB rút S2 khỏi pool. Từ giờ thuật toán chỉ chọn trong <b>S1 và S3</b>. LB vẫn tiếp tục kiểm tra S2;
              khi nó sống lại và trả <code>200</code> vài lần liên tiếp, nó được đưa trở lại.
            </p>
            {algo === 'hash' && (
              <p>
                Với IP hash kiểu <code>hash % N</code> như trong code lb, N đổi từ 3 xuống 2 nên <b>phép mod đổi kết quả</b> với hầu hết
                client, kể cả những client vốn ở server còn sống. Xem các request tiếp theo. (<code>ip_hash</code> của nginx khôn hơn: chỉ
                băm lại client của server chết; consistent hashing cũng vậy.)
              </p>
            )}
          </>
        ),
        code: 'lb:@fails,@healthy',
        log: log.warn('S2 DOWN: loại khỏi pool'),
      },
      () => {
        s.srv[1].fails = 2;
        s.srv[1].up = false;
        s.hc = 'healthz: S1 ✓ · S2 DOWN · S3 ✓';
        s.hcTone = 'danger';
        s.pkt = { key: 'hc2', at: 's1', layers: [{ text: 'GET /healthz', tone: 'ok' }], caption: 'timeout lần 2' };
        s.hl = ['lb', 's1'];
        setAlgoIdle();
      },
    );
    if (s.wsOn === null) {
      const re: Req = { ...REQS[3], id: 'r4b' };
      expire(5);
      const p = pick(re);
      assign(re, p.idx, 5, 'r4b');
      r.step(
        {
          title: `D kết nối lại WebSocket → ${sname(p.idx)}`,
          note: (
            <>
              <p>
                App chat của D phát hiện kết nối đứt (nhờ heartbeat hoặc lỗi đọc) và tự kết nối lại sau vài giây. LB đưa nó tới{' '}
                <b>{sname(p.idx)}</b>. {p.why}
              </p>
              <p>
                Mọi trạng thái nằm trong RAM của S2 (ai đang online, tin nhắn chưa gửi) đã mất. Vì vậy server WebSocket nên để trạng thái dùng
                chung ở ngoài (Redis pub/sub, DB) để server nào nhận kết nối cũng phục vụ được. Xem bài{' '}
                <a href="#/lesson/chat-realtime">Chat & P2P</a> và <a href="#/lesson/heartbeat">Heartbeat</a>.
              </p>
            </>
          ),
          code: PICK_LINES[algo],
          log: log.app(`D reconnect /ws/chat → ${sname(p.idx)}`),
        },
        () => {
          s.pkt = { key: 'r4b', at: `s${p.idx}` as Where, layers: reqLayers(re) };
          s.hl = ['c3', 'lb', `s${p.idx}`];
        },
      );
    }
  } else {
    r.step(
      {
        title: 'Health check định kỳ: cả ba đều khoẻ',
        note: (
          <p>
            Cứ 2 giây LB gọi <code>GET /healthz</code> tới từng server và đều nhận <code>200</code>. Một endpoint health tốt nên kiểm tra cả
            thứ server thật sự cần (kết nối DB, dung lượng đĩa) nhưng phải <b>nhanh</b> và <b>rẻ</b>. Bật "Server 2 chết" trong Inputs để xem
            chuyện gì xảy ra khi một server sập.
          </p>
        ),
        code: 'lb:@health,@probe,@fails,@healthy',
        log: log.ok('healthz S1 200, S2 200, S3 200'),
      },
      () => {
        s.pkt = { key: 'hc1', at: 's1', layers: [{ text: 'GET /healthz', tone: 'ok' }], caption: '200 OK' };
        s.hl = ['lb'];
      },
    );
  }

  const hashBefore = (c: number) => CLIENTS[c].hash % 3;
  for (let i = 5; i < REQS.length; i++) {
    const q = REQS[i];
    const t = i + 1;
    let extra: ReactNode = null;
    if (algo === 'hash' && kill) {
      const was = hashBefore(q.c);
      const up = [0, 2];
      const now = up[CLIENTS[q.c].hash % 2];
      if (was !== now)
        extra = (
          <p>
            Trước khi S2 sập, client {CLIENTS[q.c].name} luôn về <b>{sname(was)}</b>. Giờ N = 2 nên nó về <b>{sname(now)}</b>
            {was !== 1 ? ' dù server cũ vẫn sống. Session trong RAM của server cũ coi như mất' : ''}. Consistent hashing (bài{' '}
            <a href="#/lesson/consistent-hashing">Consistent hashing</a>) giảm số client bị dời chỗ khi thêm bớt server.
          </p>
        );
    }
    if (algo === 'rr' && i === 6)
      extra = (
        <p className="muted">
          Để ý: round robin chia đều <i>số lượt</i>, không chia đều <i>công việc</i>. Server nào dính request báo cáo hay WebSocket sẽ bận hơn
          hẳn mà vẫn nhận đủ phần.
        </p>
      );
    if (algo === 'lc' && i === 6)
      extra = (
        <p className="muted">
          Least connections tự né server đang ôm request dài hoặc WebSocket. Nó vẫn chỉ đếm kết nối chứ không đo CPU, nhưng thường là xấp xỉ
          tốt.
        </p>
      );
    handle(q, t, extra);
  }

  r.step(
    {
      title: 'Rút server có kế hoạch: draining thay vì "sập"',
      note: (
        <>
          <p>
            {kill ? 'S2 sập bất ngờ nên request đang chạy trên nó bị mất. ' : ''}Khi chủ động gỡ một server (deploy bản mới, scale
            in), đừng để nó "sập": <b>(1)</b> báo LB ngừng gửi request mới (readiness trả 503 hoặc deregister),{' '}
            <b>(2)</b> chờ request đang chạy xong (connection draining, AWS gọi là deregistration delay, mặc định 300 s),{' '}
            <b>(3)</b> với WebSocket, gửi close 1001/1012 để client nối sang server khác, <b>(4)</b> rồi mới tắt tiến trình.
          </p>
          <p className="muted">
            Server mới thêm vào cũng không nên nhận ngay đủ phần: cache còn lạnh, JIT chưa ấm. LB có chế độ <i>slow start</i> tăng dần
            trọng số trong vài chục giây. Xem bài <a href="#/lesson/graceful-shutdown">Graceful shutdown</a>.
          </p>
        </>
      ),
      code: 'lb:@health,@probe,@fails,@healthy',
      log: log.app('drain: ngừng nhận mới → chờ request cũ → tắt'),
    },
    () => {
      s.pkt = null;
      s.hl = ['lb'];
    },
  );

  /* ---------- Tổng kết ---------- */
  r.step(
    {
      title: 'Nhìn lại: tải đã được chia thế nào?',
      note: (
        <>
          <p>
            Dải phía dưới ghi lại mỗi request đã đi đâu. Số kết nối đang mở bây giờ: <b>{counts()}</b>.
          </p>
          <p>
            {algo === 'rr' &&
              'Round robin đơn giản, không cần trạng thái, tốt khi các request giống nhau. Nhưng nó mù với request dài và kết nối WebSocket.'}
            {algo === 'lc' &&
              'Least connections thích nghi với request dài/ngắn và kết nối sống lâu. Cái giá: LB phải đếm kết nối, và nhiều LB song song thì mỗi cái chỉ thấy phần của mình.'}
            {algo === 'hash' &&
              'IP hash cho sticky miễn phí, không cần cookie. Nhưng nhiều người dùng sau cùng một NAT (công ty, nhà mạng di động) dồn vào một server, và thêm bớt server làm xáo trộn mọi thứ.'}
          </p>
        </>
      ),
      log: log.ok(`kết nối đang mở: ${counts()}`),
    },
    () => {
      s.pkt = null;
      s.hl = ['lb'];
      setAlgoIdle();
    },
  );
  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Load balancer = <b>thuật toán chọn server</b> + <b>health check</b> + (khi cần) <b>sticky session</b>. L4 nhanh và không hiểu nội
          dung; L7 hiểu HTTP nên route, retry và gắn cookie được.
        </p>
        <p>
          Thử đổi thuật toán trong Inputs và so sánh dải lịch sử ở dưới. Bật/tắt "Server 2 chết" để xem health check, retry và (với IP hash)
          việc client bị dời sang server khác.
        </p>
      </>
    ),
    log: log.ok(`${aname}${kill ? ' + S2 sập' : ''}: xong`),
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const CY = (i: number) => 50 + i * 110;
const SY = (i: number) => 50 + i * 145;
const AT: Record<Where, [number, number]> = {
  c0: [105, CY(0) + 64],
  c1: [105, CY(1) + 64],
  c2: [105, CY(2) + 64],
  c3: [105, CY(3) + 64],
  lb: [440, 362],
  s0: [830, SY(0) + 106],
  s1: [830, SY(1) + 106],
  s2: [830, SY(2) + 106],
};

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const algo = String(inputs.algo ?? 'rr') as Algo;
  const h = (k: string) => s.hl.includes(k);
  const p = s.pkt;
  const pktC = p && p.at.startsWith('c') ? Number(p.at[1]) : -1;
  const pktS = p && p.at.startsWith('s') ? Number(p.at[1]) : -1;

  return (
    <Stage label="Load balancer chia request cho 3 server">
      {/* Clients */}
      {CLIENTS.map((c, i) => (
        <g key={c.name}>
          <Box x={20} y={CY(i)} w={170} h={84} title={`Client ${c.name}`} sub={c.ip} tone="app" active={h(`c${i}`)} />
          {i === 3 && s.wsOn !== null && <Pill x={120} y={CY(i) + 8} text="WS mở" tone="dns" solid />}
          <Wire from={[190, CY(i) + 42]} to={[300, 275]} tone="app" active={pktC === i || (h(`c${i}`) && h('lb'))} />
        </g>
      ))}

      {/* LB */}
      <Box x={300} y={110} w={280} h={330} title="Load balancer (L7)" sub={ALGO_NAME[algo] ?? ''} tone="net" active={h('lb')} />
      <Html x={312} y={160} w={256} h={112}>
        <MiniTable
          tone="net"
          head={['server', 'trạng thái', 'kết nối']}
          rows={s.srv.map((v, i) => [
            `S${i + 1}`,
            <b key="st" style={{ color: v.up ? 'var(--c-ok)' : 'var(--c-danger)' }}>
              {v.up ? (v.fails ? `UP (lỗi ${v.fails})` : 'UP') : 'DOWN'}
            </b>,
            v.active.length,
          ])}
          highlight={pktS >= 0 ? [pktS] : []}
        />
      </Html>
      <Label x={314} y={296} size={14}>
        {s.algo[0]}
      </Label>
      <Label x={314} y={318} size={14} tone="net">
        {s.algo[1]}
      </Label>
      <Label x={314} y={424} size={13} tone={s.hcTone}>
        {s.hc}
      </Label>

      {/* Servers */}
      {s.srv.map((v, i) => {
        const y = SY(i);
        return (
          <g key={i}>
            <Wire from={[580, 275]} to={[720, y + 65]} tone="net" active={pktS === i} dashed={!v.up} />
            <Box
              x={720}
              y={y}
              w={220}
              h={130}
              title={`Server ${i + 1}`}
              sub={`${SRV_IP[i]} · ${v.active.length} kết nối`}
              tone={v.alive ? 'kernel' : 'danger'}
              active={h(`s${i}`)}
              dim={!v.alive && !h(`s${i}`)}
            />
            <Pill
              x={872}
              y={8 + y}
              text={!v.alive ? 'SẬP' : v.up ? 'UP' : 'DOWN'}
              tone={!v.alive ? 'danger' : v.up ? 'ok' : 'danger'}
              solid
            />
            <Slots x={728} y={y + 50} items={v.active.map((a) => ({ id: a.id, text: a.text, tone: a.tone }))} capacity={4} slotW={48} slotH={26} tone="kernel" />
          </g>
        );
      })}

      {p && <Packet key={p.key} x={AT[p.at][0]} y={AT[p.at][1]} layers={p.layers} caption={p.caption} />}

      {/* Lịch sử */}
      <Html x={20} y={484} w={920} h={50}>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ color: 'var(--muted)', marginRight: 4 }}>đã đi đâu:</span>
          {s.hist.length === 0 && <span style={{ color: 'var(--muted)' }}>(chưa có request)</span>}
          {s.hist.map((x) => (
            <span
              key={x.id}
              style={{
                padding: '1px 8px',
                borderRadius: 999,
                fontSize: 13,
                border: `1.5px solid var(--c-${x.tone})`,
                fontFamily: 'var(--mono)',
              }}
            >
              {x.id} {x.who}→{x.to}
            </span>
          ))}
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần load balancer?</h2>
      <p>
        Một server có giới hạn về CPU, RAM, số kết nối. Muốn chịu tải lớn hơn, ta <b>scale ngang</b>: chạy nhiều bản giống nhau. Load
        balancer là "người điều phối" đứng trước, cho cả cụm một địa chỉ duy nhất, chia request ra các server và tránh gửi vào server đang
        chết. Nhờ nó bạn deploy từng server một mà không downtime (rolling deploy).
      </p>

      <h2>L4 và L7</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>L4 (TCP/UDP)</th>
            <th>L7 (HTTP)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Nhìn thấy</td>
            <td>IP, cổng</td>
            <td>URL, header, cookie, body</td>
          </tr>
          <tr>
            <td>TLS</td>
            <td>Chuyển nguyên (server tự giải mã)</td>
            <td>Thường giải mã tại LB</td>
          </tr>
          <tr>
            <td>Chọn server khi</td>
            <td>Mỗi kết nối TCP mới</td>
            <td>Mỗi request HTTP (một kết nối có thể chia nhiều server)</td>
          </tr>
          <tr>
            <td>Làm được</td>
            <td>Mọi giao thức, rất nhanh, ít tốn CPU</td>
            <td>Route theo path/host, retry, sticky cookie, nén, cache</td>
          </tr>
          <tr>
            <td>Ví dụ</td>
            <td>AWS NLB, LVS, HAProxy mode tcp</td>
            <td>nginx, HAProxy mode http, AWS ALB, Envoy, Traefik</td>
          </tr>
        </tbody>
      </table>

      <h2>Các thuật toán</h2>
      <ul>
        <li>
          <b>Round robin</b>: lần lượt. Không trạng thái, công bằng theo số lượt. Có biến thể <i>weighted</i> cho server mạnh yếu khác nhau.
        </li>
        <li>
          <b>Least connections</b>: chọn server ít kết nối đang mở nhất. Hợp với request dài ngắn lẫn lộn và WebSocket.
        </li>
        <li>
          <b>IP hash / hash theo key</b>: cùng client (hoặc cùng user id, cùng session) luôn về cùng server. Hợp khi server giữ cache hoặc
          trạng thái cục bộ. Nên dùng consistent hashing để thêm bớt server ít xáo trộn.
        </li>
        <li>
          <b>Power of two choices</b>: chọn ngẫu nhiên 2 server, lấy server nhẹ hơn. Gần tốt như least connections mà không cần nhìn toàn bộ
          cụm. Envoy, nhiều service mesh dùng cách này.
        </li>
      </ul>

      <h2>Health check</h2>
      <ul>
        <li>
          <b>Chủ động (active)</b>: LB tự gọi <code>/healthz</code> định kỳ. Cần ngưỡng (ví dụ 2 lần lỗi → DOWN, 3 lần OK → UP) để không
          nhấp nháy.
        </li>
        <li>
          <b>Thụ động (passive)</b>: LB để ý lỗi của request thật (timeout, 502) và tạm loại server. nginx mã nguồn mở chỉ có loại này qua{' '}
          <code>max_fails</code>/<code>fail_timeout</code>.
        </li>
        <li>
          Endpoint health nên phân biệt <i>liveness</i> (tiến trình còn chạy) và <i>readiness</i> (sẵn sàng nhận traffic, ví dụ đã kết nối
          DB xong). Đừng để health check gọi sâu vào nhiều dịch vụ khác: một dịch vụ phụ chậm sẽ làm cả cụm bị đánh dấu DOWN.
        </li>
      </ul>

      <h2>Sticky session và WebSocket</h2>
      <p>
        Một kết nối WebSocket đã mở thì luôn đi qua cùng một server. Sticky session cần thiết cho các bước <i>trước</i> đó (Socket.IO polling,
        đăng nhập lưu session trong RAM). Cách làm: cookie do LB gắn, hoặc hash theo IP/user. Tốt nhất là làm server <b>stateless</b>: đưa
        session ra Redis, dùng pub/sub để server nào cũng gửi được tin tới mọi client. Khi đó sticky chỉ còn là tối ưu, không phải điều kiện
        để chạy đúng.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Quên rằng server chỉ thấy IP của LB. Đọc IP thật từ <code>X-Forwarded-For</code> (và chỉ tin header này nếu nó do LB của bạn gắn).</li>
        <li>
          <code>proxy_read_timeout</code> mặc định 60s cắt WebSocket đang im lặng. Tăng timeout hoặc gửi heartbeat (bài{' '}
          <a href="#/lesson/heartbeat">Heartbeat</a>).
        </li>
        <li>Retry request không idempotent (POST thanh toán) khi server timeout: có thể bị trừ tiền hai lần.</li>
        <li>Bản thân LB là điểm chết duy nhất: chạy 2 LB với IP ảo (keepalived/VRRP) hoặc dùng LB được quản lý của cloud.</li>
        <li>
          <b>Retry khuếch đại</b>: client retry 3 lần, LB retry 2 lần, service gọi tiếp cũng retry 3 lần: một request gốc thành 18 request
          lúc hệ thống đang yếu. Chỉ retry ở một tầng, có backoff + jitter và <i>retry budget</i> (vd tối đa 10% lưu lượng là retry).
        </li>
        <li>
          Timeout không khớp giữa các tầng: idle timeout của backend phải <b>dài hơn</b> của LB (nếu không sẽ có 502 lác đác), còn
          timeout request của client phải dài hơn tổng timeout + retry phía sau.
        </li>
        <li>
          gRPC/HTTP/2 sau LB L4: mọi request đi trên một kết nối sống lâu, nên dồn hết vào một backend. Cần LB L7 hoặc load balancing phía
          client.
        </li>
      </ul>

      <h2>HAProxy với health check chủ động</h2>
      <pre>
        <code>{`backend api
    balance leastconn
    option httpchk GET /healthz
    http-check expect status 200
    default-server inter 2s fall 2 rise 3 slowstart 30s
    server s1 10.0.0.1:8080 check
    server s2 10.0.0.2:8080 check
    server s3 10.0.0.3:8080 check
    # fall 2: 2 lần lỗi liên tiếp → DOWN; rise 3: 3 lần OK → UP lại
    # slowstart: server vừa UP nhận tải tăng dần trong 30 s

# nginx: hash nhất quán theo user thay cho ip_hash
upstream api { hash $cookie_uid consistent; server 10.0.0.1:8080; server 10.0.0.2:8080; }`}</code>
      </pre>

      <h2>Bức tranh lớn: nhiều tầng cân bằng tải</h2>
      <ol>
        <li>
          <b>DNS / GeoDNS / anycast</b>: chọn vùng (region) hoặc PoP gần người dùng. Chậm đổi (TTL), thô.
        </li>
        <li>
          <b>L4</b> (NLB, Maglev, LVS, có thể Direct Server Return): chia kết nối cho nhiều LB L7, xử lý hàng triệu gói/giây, dùng
          consistent hashing để mỗi luồng TCP luôn tới cùng LB L7.
        </li>
        <li>
          <b>L7</b> (Envoy, nginx, ALB): TLS, route theo path/host, retry, rate limit, chia request cho từng instance.
        </li>
        <li>
          <b>Phía client / service mesh</b>: sidecar hoặc thư viện tự chọn instance (P2C, outlier detection: tạm loại instance trả 5xx
          liên tục).
        </li>
      </ol>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>L4 khác L7? Khi nào chọn L4?</b> L4 nhanh, mọi giao thức, giữ nguyên TLS; L7 hiểu HTTP để route, retry, sticky. Chọn L4 cho
          lưu lượng không phải HTTP, throughput cực lớn, hoặc cần TLS đầu-cuối.
        </li>
        <li>
          <b>Health check gọi DB có nên không?</b> Readiness có thể kiểm tra phụ thuộc thiết yếu, nhưng nếu DB chậm mà mọi instance cùng
          báo DOWN thì LB không còn server nào: cả cụm sập theo. Liveness chỉ nên kiểm tra chính tiến trình.
        </li>
        <li>
          <b>Làm sao deploy không rớt request?</b> Readiness → draining → graceful shutdown; rolling từng phần; LB slow start cho bản
          mới.
        </li>
        <li>
          <b>Sticky session có nhược điểm gì?</b> Tải lệch, mất session khi server chết, khó scale in. Ưu tiên server stateless + session ở
          Redis.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Gọi nhiều lần, xem server nào trả lời (giả sử server trả header X-Server)
for i in $(seq 6); do curl -s -o /dev/null -w '%header{x-server}\\n' https://shop.vn/api/ping; done

# Trên server: kết nối tới từ đâu? (sẽ toàn là IP của LB)
ss -tn state established '( sport = :8080 )'

# HAProxy: xem trạng thái UP/DOWN và số kết nối của từng server
echo "show stat" | socat stdio /run/haproxy.sock | cut -d, -f1,2,5,18`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'load-balancing',
  section: 'net',
  order: 183,
  stage: 8,
  level: 'Middle',
  title: 'Load balancing: chia tải cho nhiều server',
  short: 'Load balancing',
  summary: 'L4 và L7, round robin, least connections, hash, health check và sticky session cho kết nối WebSocket.',
  code: [
    { name: 'nginx.conf', lang: 'text', source: NGINX, caption: 'Cấu hình LB thật (nginx)' },
    { name: 'lb', lang: 'go', source: '', variants: LB, caption: 'Bên trong LB: chọn server và health check' },
  ],
  inputs: [
    {
      key: 'algo',
      label: 'Thuật toán',
      type: 'select',
      options: [
        { value: 'rr', label: 'Round robin: lần lượt' },
        { value: 'lc', label: 'Least connections: ít kết nối nhất' },
        { value: 'hash', label: 'IP hash: cùng IP → cùng server' },
      ],
    },
    { key: 'kill', label: 'Server 2 chết giữa chừng', type: 'toggle', hint: 'Xem health check, retry và dời client' },
  ],
  defaults: { algo: 'rr', kill: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Client / request HTTP' },
    { tone: 'dns', label: 'WebSocket' },
    { tone: 'net', label: 'Load balancer' },
    { tone: 'kernel', label: 'Server' },
    { tone: 'danger', label: 'Sập / DOWN' },
    { tone: 'ok', label: 'Khoẻ / health check' },
  ],
};

export default lesson;
