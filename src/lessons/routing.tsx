import type { CodeFile, Lesson, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type RId = 'A' | 'R1' | 'R2' | 'R3' | 'R4';
type Pos = RId | 'S' | 'ISP' | 'm42' | 'm43' | 'm21' | 'm31';

interface Route {
  prefix: string;
  len: number;
  via: string;
  port: string;
  metric: string;
  next: RId | 'S' | 'ISP' | null;
}

const AT: Record<Pos, [number, number]> = {
  A: [86, 300],
  R1: [251, 286],
  R2: [465, 160],
  R3: [465, 262],
  R4: [685, 286],
  S: [872, 300],
  ISP: [265, 150],
  m42: [575, 150],
  m43: [575, 290],
  m21: [358, 150],
  m31: [358, 290],
};

const NAME: Record<RId | 'S' | 'ISP', string> = { A: 'máy A', R1: 'R1', R2: 'R2', R3: 'R3', R4: 'R4', S: 'Server', ISP: 'ISP' };

const ipInt = (ip: string) => ip.split('.').reduce((a, o) => a * 256 + Number(o), 0) >>> 0;
const maskOf = (len: number) => (len === 0 ? 0 : (0xffffffff << (32 - len)) >>> 0);
const matches = (dst: string, r: Route) => ((ipInt(dst) & maskOf(r.len)) >>> 0) === ipInt(r.prefix.split('/')[0]);

const rt = (prefix: string, via: string, port: string, metric: string, next: Route['next']): Route => ({
  prefix,
  len: Number(prefix.split('/')[1]),
  via,
  port,
  metric,
  next,
});

const R4_NET = rt('10.4.0.0/24', 'trực tiếp', 'eth0', '0', 'S');
const TABLES: Record<RId, Route[]> = {
  A: [rt('10.1.0.0/24', 'trực tiếp', 'eth0', '-', null), rt('0.0.0.0/0', 'R1 · 10.1.0.1', 'eth0', '-', 'R1')],
  R1: [
    rt('10.1.0.0/24', 'trực tiếp', 'eth0', '0', 'A'),
    rt('10.0.0.0/8', 'R2 · 172.16.12.2', 'eth1', 'tĩnh', 'R2'),
    rt('10.4.0.0/24', 'R3 · 172.16.13.2', 'eth2', '2', 'R3'),
    rt('0.0.0.0/0', 'ISP · 100.64.0.1', 'eth3', 'tĩnh', 'ISP'),
  ],
  R2: [rt('10.1.0.0/24', 'R1 · 172.16.12.1', 'eth0', '1', 'R1'), rt('10.4.0.0/24', 'R4 · 172.16.24.2', 'eth1', '5', 'R4')],
  R3: [
    rt('10.1.0.0/24', 'R1 · 172.16.13.1', 'eth0', '1', 'R1'),
    rt('10.4.0.0/24', 'R4 · 172.16.34.2', 'eth1', '1', 'R4'),
    rt('0.0.0.0/0', 'R1 · 172.16.13.1', 'eth0', 'tĩnh', 'R1'),
  ],
  R4: [R4_NET, rt('10.1.0.0/24', 'R3 · 172.16.34.1', 'eth2', '2', 'R3'), rt('0.0.0.0/0', 'R3 · 172.16.34.1', 'eth2', 'tĩnh', 'R3')],
};

interface Pkt {
  key: string;
  at: Pos;
  layers: PacketLayer[];
  hidden?: boolean;
}

interface S {
  tables: Record<RId, Route[]>;
  focus: RId;
  match: string[] | null;
  chosen: number[];
  pkts: Pkt[];
  active: string[];
  hdr: null | { dst: string; ttl: number; mac: string; ttlHl: boolean };
  hops: number;
  dvCost: boolean;
}

const ROUTER: CodeFile['variants'] = {
  go: {
    file: 'router.go',
    source: `// router.go: mỗi router làm việc này với từng gói (giả mã)
func (r *Router) forward(p *Packet) { «fwd»
	p.TTL-- // mỗi router trừ 1 «ttl»
	if p.TTL == 0 { «expire»
		r.sendICMP(p.Src, "Time Exceeded") // traceroute dựa vào đây «expire,icmp»
		r.drop(p) «expire»
		return
	}
	var best *Route «lpm»
	for _, rt := range r.Table { // longest prefix match «lpm»
		if rt.Prefix.Contains(p.Dst) && (best == nil || rt.Prefix.Bits() > best.Prefix.Bits()) { «lpm»
			best = rt «lpm»
		}
	}
	if best == nil { «noroute»
		r.sendICMP(p.Src, "Destination Unreachable") «noroute,unreach»
		r.drop(p) «noroute»
		return
	}
	var mac net.HardwareAddr
	if best.Direct { «direct»
		mac = r.arp(p.Dst) // đích ở ngay LAN này «direct»
	} else { «via»
		mac = r.arp(best.NextHop) // giao cho router kế «via»
	}
	r.sendFrame(best.Port, mac, p) // frame Ethernet mới «frame»
}
`,
  },
  node: {
    file: 'router.ts',
    source: `// router.ts: mỗi router làm việc này với từng gói (giả mã)
function forward(router: Router, pkt: Packet) { «fwd»
  pkt.ttl -= 1; // mỗi router trừ 1 «ttl»
  if (pkt.ttl === 0) { «expire»
    sendIcmp(pkt.src, "Time Exceeded"); // traceroute dựa vào đây «expire,icmp»
    return drop(pkt); «expire»
  }
  let best: Route | undefined; «lpm»
  for (const route of router.table) { // longest prefix match «lpm»
    if ((pkt.dst & route.mask) === route.prefix && (!best || route.len > best.len)) «lpm»
      best = route; «lpm»
  }
  if (!best) { «noroute»
    sendIcmp(pkt.src, "Destination Unreachable"); «noroute,unreach»
    return drop(pkt); «noroute»
  }
  let mac: string;
  if (best.nextHop === "trực tiếp") mac = arp(pkt.dst); // đích ở ngay LAN này «direct»
  else mac = arp(best.nextHop); // giao cho router kế «via»
  sendFrame(best.port, { dstMac: mac, payload: pkt }); // frame Ethernet mới «frame»
}
`,
  },
  java: {
    file: 'Router.java',
    source: `// Router.java: mỗi router làm việc này với từng gói (giả mã)
class Router {
    List<Route> table;

    void forward(Packet pkt) { «fwd»
        pkt.ttl--; // mỗi router trừ 1 «ttl»
        if (pkt.ttl == 0) { «expire»
            sendIcmp(pkt.src, "Time Exceeded"); // traceroute dựa vào đây «expire,icmp»
            drop(pkt); return; «expire»
        }
        Optional<Route> best = table.stream() // longest prefix match «lpm»
            .filter(r -> (pkt.dst & r.mask()) == r.prefix()) «lpm»
            .max(Comparator.comparingInt(Route::len)); «lpm»
        if (best.isEmpty()) { «noroute»
            sendIcmp(pkt.src, "Destination Unreachable"); «noroute,unreach»
            drop(pkt); return; «noroute»
        }
        Route route = best.get();
        MacAddress mac;
        if (route.isDirect()) mac = arp(pkt.dst); // đích ở ngay LAN này «direct»
        else mac = arp(route.nextHop()); // giao cho router kế «via»
        sendFrame(route.port(), mac, pkt); // frame Ethernet mới «frame»
    }
}
`,
  },
  csharp: {
    file: 'Router.cs',
    source: `// Router.cs: mỗi router làm việc này với từng gói (giả mã)
class Router
{
    List<Route> table = new();

    void Forward(Packet pkt) «fwd»
    {
        pkt.Ttl--; // mỗi router trừ 1 «ttl»
        if (pkt.Ttl == 0) «expire»
        {
            SendIcmp(pkt.Src, "Time Exceeded"); // traceroute dựa vào đây «expire,icmp»
            Drop(pkt); return; «expire»
        }
        var best = table // longest prefix match «lpm»
            .Where(r => (pkt.Dst & r.Mask) == r.Prefix) «lpm»
            .MaxBy(r => r.Len); «lpm»
        if (best is null) «noroute»
        {
            SendIcmp(pkt.Src, "Destination Unreachable"); «noroute,unreach»
            Drop(pkt); return; «noroute»
        }
        var mac = best.IsDirect
            ? Arp(pkt.Dst)           // đích ở ngay LAN này «direct»
            : Arp(best.NextHop!);    // giao cho router kế «via»
        SendFrame(best.Port, mac, pkt); // frame Ethernet mới «frame»
    }
}
`,
  },
  rust: {
    file: 'router.rs',
    source: `// router.rs: mỗi router làm việc này với từng gói (giả mã)
impl Router {
    fn forward(&self, mut pkt: Packet) { «fwd»
        pkt.ttl -= 1; // mỗi router trừ 1 «ttl»
        if pkt.ttl == 0 { «expire»
            self.send_icmp(pkt.src, "Time Exceeded"); // traceroute dựa vào đây «expire,icmp»
            return self.drop(pkt); «expire»
        }
        let best = self.table.iter() // longest prefix match «lpm»
            .filter(|r| u32::from(pkt.dst) & r.mask == r.prefix) «lpm»
            .max_by_key(|r| r.len); «lpm»
        let Some(best) = best else { «noroute»
            self.send_icmp(pkt.src, "Destination Unreachable"); «noroute,unreach»
            return self.drop(pkt); «noroute»
        };
        let mac = match best.next_hop {
            NextHop::Direct => self.arp(pkt.dst), // đích ở ngay LAN này «direct»
            NextHop::Via(gw) => self.arp(gw),     // giao cho router kế «via»
        };
        self.send_frame(best.port, mac, pkt); // frame Ethernet mới «frame»
    }
}
`,
  },
};

const DV: CodeFile['variants'] = {
  go: {
    file: 'dv.go',
    source: `// Distance-vector: mỗi router chỉ nói chuyện với hàng xóm «dv»
func (r *Router) onAdvert(neighbor string, linkCost int, adverts []Advert) { «advert»
	for _, a := range adverts { // "tôi tới prefix với cost" «merge»
		newCost := a.Cost + linkCost «merge»
		cur, ok := r.Table[a.Prefix] «merge»
		if !ok || newCost < cur.Metric { «better»
			r.Table[a.Prefix] = Route{Prefix: a.Prefix, Via: neighbor, Metric: newCost} «better»
			r.changed = true // sẽ quảng bá tiếp «changed»
		}
	}
}

func (r *Router) every30s() { «gossip»
	for range time.Tick(30 * time.Second) {
		r.sendToNeighbors(r.Table.AsAdverts()) // kiểu RIP «gossip»
	}
}
`,
  },
  node: {
    file: 'dv.ts',
    source: `// Distance-vector: mỗi router chỉ nói chuyện với hàng xóm «dv»
function onAdvert(router: Router, neighbor: string, linkCost: number, adverts: Advert[]) { «advert»
  for (const { prefix, cost } of adverts) { // "tôi tới prefix với cost" «merge»
    const newCost = cost + linkCost; «merge»
    const cur = router.table.get(prefix); «merge»
    if (!cur || newCost < cur.metric) { «better»
      router.table.set(prefix, { prefix, via: neighbor, metric: newCost }); «better»
      router.changed = true; // sẽ quảng bá tiếp «changed»
    }
  }
}

setInterval(() => { «gossip»
  sendToNeighbors(router.table.asAdverts()); // kiểu RIP «gossip»
}, 30_000);
`,
  },
  java: {
    file: 'DistanceVector.java',
    source: `// Distance-vector: mỗi router chỉ nói chuyện với hàng xóm «dv»
void onAdvert(String neighbor, int linkCost, List<Advert> adverts) { «advert»
    for (Advert a : adverts) { // "tôi tới prefix với cost" «merge»
        int newCost = a.cost() + linkCost; «merge»
        Route cur = table.get(a.prefix()); «merge»
        if (cur == null || newCost < cur.metric()) { «better»
            table.put(a.prefix(), new Route(a.prefix(), neighbor, newCost)); «better»
            changed = true; // sẽ quảng bá tiếp «changed»
        }
    }
}

@Scheduled(fixedRate = 30_000) «gossip»
void every30s() {
    sendToNeighbors(asAdverts(table)); // kiểu RIP «gossip»
}
`,
  },
  csharp: {
    file: 'DistanceVector.cs',
    source: `// Distance-vector: mỗi router chỉ nói chuyện với hàng xóm «dv»
void OnAdvert(string neighbor, int linkCost, IEnumerable<Advert> adverts) «advert»
{
    foreach (var (prefix, cost) in adverts) // "tôi tới prefix với cost" «merge»
    {
        var newCost = cost + linkCost; «merge»
        if (!table.TryGetValue(prefix, out var cur) || newCost < cur.Metric) «merge,better»
        {
            table[prefix] = new Route(prefix, Via: neighbor, Metric: newCost); «better»
            changed = true; // sẽ quảng bá tiếp «changed»
        }
    }
}

async Task Every30sAsync() «gossip»
{
    using var timer = new PeriodicTimer(TimeSpan.FromSeconds(30));
    while (await timer.WaitForNextTickAsync())
        SendToNeighbors(table.AsAdverts()); // kiểu RIP «gossip»
}
`,
  },
  rust: {
    file: 'dv.rs',
    source: `// Distance-vector: mỗi router chỉ nói chuyện với hàng xóm «dv»
fn on_advert(&mut self, neighbor: RouterId, link_cost: u32, adverts: &[Advert]) { «advert»
    for a in adverts { // "tôi tới prefix với cost" «merge»
        let new_cost = a.cost + link_cost; «merge»
        let cur = self.table.get(&a.prefix); «merge»
        if cur.map_or(true, |c| new_cost < c.metric) { «better»
            self.table.insert(a.prefix, Route { prefix: a.prefix, via: neighbor, metric: new_cost }); «better»
            self.changed = true; // sẽ quảng bá tiếp «changed»
        }
    }
}

async fn every_30s(&self) { «gossip»
    let mut tick = tokio::time::interval(Duration::from_secs(30));
    loop {
        tick.tick().await;
        self.send_to_neighbors(self.table.as_adverts()).await; // kiểu RIP «gossip»
    }
}
`,
  },
};

const SRC = '10.1.0.10';

function build(inputs: Record<string, unknown>) {
  const dstKey = String(inputs.dst ?? 'server');
  const dst = dstKey === 'nomatch' ? '10.9.9.9' : dstKey === 'inet' ? '8.8.8.8' : '10.4.0.20';
  const ttl0 = Number(inputs.ttl ?? 64);
  const dv = Boolean(inputs.dv);

  const init: Record<RId, Route[]> = structuredClone(TABLES);
  if (dv) {
    init.R1 = init.R1.filter((x) => x.prefix !== '10.4.0.0/24');
    init.R2 = init.R2.filter((x) => x.prefix !== '10.4.0.0/24');
    init.R3 = init.R3.filter((x) => x.prefix !== '10.4.0.0/24');
  }
  const r = recorder<S>({
    tables: init,
    focus: 'R1',
    match: null,
    chosen: [],
    pkts: [],
    active: [],
    hdr: null,
    hops: 0,
    dvCost: dv,
  });
  const s = r.state;
  const L = (ttl: number): PacketLayer[] => [{ text: 'ETH', tone: 'hw' }, 'IP', { text: `TTL ${ttl}`, tone: 'kernel' }];

  r.step({
    title: 'Bốn router, hai mạng LAN, một đường ra Internet',
    note: (
      <>
        <p>
          Máy A ở mạng <code>10.1.0.0/24</code>, server ở mạng <code>10.4.0.0/24</code>. Giữa chúng là 4 <b>router</b> nối với nhau thành
          hình thoi, mỗi đường nối có một <b>cost</b> (đường R2–R4 chậm nên cost 5). R1 còn có đường ra Internet qua ISP.
        </p>
        <p>
          Router là máy tính có nhiều cổng mạng, làm đúng một việc: nhận gói, đọc <b>IP đích</b>, tra <b>bảng định tuyến</b> và đẩy gói ra
          cổng phù hợp. Không router nào biết toàn bộ đường đi; mỗi router chỉ quyết định <b>chặng kế tiếp</b>.
        </p>
      </>
    ),
    log: log.net('topology: A — R1 — {R2, R3} — R4 — Server'),
  });

  /* ---------- Distance-vector (tuỳ chọn) ---------- */
  if (dv) {
    r.step(
      {
        title: 'Bảng định tuyến từ đâu ra?',
        note: (
          <>
            <p>
              Lúc đầu mỗi router chỉ biết các mạng <b>nối trực tiếp</b> với nó, cộng vài tuyến <b>tĩnh</b> do admin gõ tay (như{' '}
              <code>10.0.0.0/8 → R2</code> và tuyến mặc định ra ISP của R1). R1 chưa hề biết mạng <code>10.4.0.0/24</code> nằm ở đâu.
            </p>
            <p>Các router sẽ tự kể cho nhau nghe bằng một giao thức định tuyến. Ở đây là kiểu đơn giản nhất: <b>distance-vector</b>.</p>
          </>
        ),
        code: 'dv:@dv',
        log: log.os('R1: chưa có tuyến tới 10.4.0.0/24'),
      },
      () => {
        s.focus = 'R1';
        s.active = ['R1'];
      },
    );
    r.step(
      {
        title: 'R4 quảng bá: "tôi tới 10.4.0.0/24 với cost 0"',
        note: (
          <p>
            Mạng <code>10.4.0.0/24</code> nối trực tiếp vào R4 nên khoảng cách là 0. Định kỳ (RIP: 30 giây), R4 gửi cho <b>hàng xóm</b>{' '}
            của nó, R2 và R3, danh sách "mạng nào, cost bao nhiêu". Nó không gửi cho cả thế giới, chỉ cho router nối thẳng với mình.
          </p>
        ),
        code: 'dv:@gossip',
        log: log.net('R4 → R2, R3: 10.4.0.0/24 cost 0'),
      },
      () => {
        s.focus = 'R4';
        s.active = ['R4'];
        const adv: PacketLayer[] = [{ text: '10.4/24 · 0', tone: 'dns' }];
        s.pkts = [
          { key: 'dv1', at: 'm42', layers: adv },
          { key: 'dv2', at: 'm43', layers: adv },
        ];
      },
    );
    r.step(
      {
        title: 'R2 và R3 cộng thêm cost của đường nối',
        note: (
          <p>
            R2 nhận tin qua đường cost 5: tới <code>10.4.0.0/24</code> qua R4 tốn 0 + 5 = <b>5</b>. R3 nhận qua đường cost 1: 0 + 1 = <b>1</b>.
            Mỗi bên ghi một dòng mới vào bảng (bảng của R3 hiện bên dưới). Router không biết đường phía sau R4 trông ra sao, nó chỉ tin con
            số hàng xóm báo.
          </p>
        ),
        code: 'dv:@merge,@better,@changed',
        log: [log.os('R2: 10.4.0.0/24 via R4 cost 5'), log.os('R3: 10.4.0.0/24 via R4 cost 1')],
      },
      () => {
        s.focus = 'R3';
        s.active = ['R2', 'R3'];
        s.pkts = s.pkts.map((p) => ({ ...p, hidden: true }));
        s.tables.R2.push(TABLES.R2[1]);
        s.tables.R3.splice(1, 0, TABLES.R3[1]);
        s.chosen = [1];
      },
    );
    r.step(
      {
        title: 'R2, R3 quảng bá tiếp cho R1',
        note: (
          <p>
            Bảng thay đổi thì quảng bá tiếp. R2 nói với R1: "10.4.0.0/24, cost 5". R3 nói: "10.4.0.0/24, cost 1". Thông tin lan dần từng chặng
            như tin đồn, mỗi chặng cộng thêm cost của đường nối.
          </p>
        ),
        code: 'dv:@changed,@gossip',
        log: [log.net('R2 → R1: 10.4.0.0/24 cost 5'), log.net('R3 → R1: 10.4.0.0/24 cost 1')],
      },
      () => {
        s.chosen = [];
        s.active = ['R2', 'R3'];
        s.pkts = [
          { key: 'dv3', at: 'm21', layers: [{ text: '10.4/24 · 5', tone: 'dns' }] },
          { key: 'dv4', at: 'm31', layers: [{ text: '10.4/24 · 1', tone: 'dns' }] },
        ];
      },
    );
    r.step(
      {
        title: 'R1 chọn đường rẻ hơn: qua R3, cost 2',
        note: (
          <>
            <p>
              Qua R2: 5 + 1 = 6. Qua R3: 1 + 1 = <b>2</b>. R1 giữ đường rẻ nhất và ghi <code>10.4.0.0/24 → R3, metric 2</code>. Đường qua R2
              chỉ được dùng nếu R3 hỏng và thôi quảng bá.
            </p>
            <p className="muted">
              Internet thật dùng BGP (giữa các nhà mạng) và OSPF (trong một tổ chức). Ý tưởng chung giống nhau: router trao đổi thông tin để tự
              xây bảng.
            </p>
          </>
        ),
        code: 'dv:@better',
        log: log.ok('R1: 10.4.0.0/24 via R3 metric 2'),
      },
      () => {
        s.focus = 'R1';
        s.active = ['R1'];
        s.pkts = s.pkts.map((p) => ({ ...p, hidden: true }));
        s.tables.R1.splice(2, 0, TABLES.R1[2]);
        s.chosen = [2];
      },
    );
  }

  /* ---------- Gửi gói ---------- */
  let ttl = ttl0;
  const evalTable = (id: RId) => {
    const tb = s.tables[id];
    const m = tb.map((x) => matches(dst, x));
    let best = -1;
    tb.forEach((x, i) => {
      if (m[i] && (best < 0 || x.len > tb[best].len)) best = i;
    });
    return { m: tb.map((x, i) => (m[i] ? `✓ /${x.len}` : '✗')), best };
  };

  {
    const ev = evalTable('A');
    r.step(
      {
        title: `Máy A gửi tới ${dst}: tra bảng của chính nó`,
        note: (
          <>
            <p>
              Máy A cũng có bảng định tuyến, chỉ 2 dòng. <code>{dst}</code> không thuộc <code>10.1.0.0/24</code>, nên chỉ khớp dòng{' '}
              <code>0.0.0.0/0</code>: <b>default gateway</b> R1 (bài <a href="#/lesson/subnet">Subnet</a>).
            </p>
            <p>
              Kernel đặt <b>TTL = {ttl0}</b> vào header IP. TTL (time to live) là "số chặng còn được đi"; nó ngăn gói chạy vòng mãi mãi
              nếu các router cấu hình sai tạo thành vòng lặp.
            </p>
          </>
        ),
        code: 'router:@lpm',
        log: log.os(`ip route get ${dst} → via 10.1.0.1 (TTL ${ttl0})`),
      },
      () => {
        s.focus = 'A';
        s.active = ['A'];
        s.match = ev.m;
        s.chosen = [ev.best];
        s.hdr = { dst, ttl, mac: 'A → R1', ttlHl: true };
        s.pkts = [{ key: 'p', at: 'A', layers: L(ttl) }];
      },
    );
  }

  let at: RId = 'R1';
  let from: RId = 'A';
  let outcome: 'deliver' | 'ttl' | 'none' | 'isp' = 'deliver';
  let guard = 0;
  while (guard++ < 8) {
    const here = at;
    const prev = from;
    // Nhận + trừ TTL
    ttl -= 1;
    const dead = ttl === 0;
    r.step(
      {
        title: dead ? `${here}: TTL ${ttl + 1} → 0, gói bị huỷ` : `${here} nhận gói, TTL ${ttl + 1} → ${ttl}`,
        note: dead ? (
          <>
            <p>
              {here} bóc frame, trừ TTL đi 1 và được <b>0</b>. Gói đã hết "số chặng được đi" nên bị <b>huỷ</b> ngay tại đây, dù đích có thể
              chỉ còn cách một bước.
            </p>
          </>
        ) : (
          <>
            <p>
              Frame từ {NAME[prev]} tới với MAC đích là cổng của {here}. {here} bóc header Ethernet (chỉ có giá trị cho chặng vừa rồi), đọc
              header IP: đích <code>{dst}</code> không phải mình, vậy phải chuyển tiếp.
            </p>
            <p>
              Việc đầu tiên: <b>trừ TTL</b> đi 1, còn <b>{ttl}</b>. Mọi router trên đường đều làm vậy.
            </p>
          </>
        ),
        code: dead ? 'router:@ttl,@expire' : 'router:@fwd,@ttl',
        log: dead ? log.warn(`${here}: TTL exceeded, drop`) : log.net(`${here}: rx từ ${NAME[prev]}, TTL → ${ttl}`),
      },
      () => {
        s.focus = here;
        s.active = [here];
        s.match = null;
        s.chosen = [];
        s.hops += 1;
        s.hdr = { dst, ttl, mac: '(đã bóc)', ttlHl: true };
        s.pkts = [{ key: 'p', at: here, layers: dead ? [{ text: '✕ TTL 0', tone: 'danger' }] : L(ttl) }];
      },
    );
    if (dead) {
      outcome = 'ttl';
      r.step(
        {
          title: `${here} báo lỗi về A: ICMP Time Exceeded`,
          note: (
            <>
              <p>
                {here} gửi một gói <b>ICMP Time Exceeded</b> về địa chỉ nguồn <code>{SRC}</code>, kèm IP của chính {here}. Máy A biết gói đã
                chết ở đâu.
              </p>
              <p>
                Đây chính là mẹo của <code>traceroute</code>: gửi gói với TTL = 1, 2, 3… Router thứ <i>n</i> sẽ trả ICMP, lộ ra địa chỉ của
                nó. Ghép lại là cả đường đi.
              </p>
            </>
          ),
          code: 'router:@icmp',
          log: log.warn(`ICMP time exceeded từ ${here} → ${SRC}`),
        },
        () => {
          s.active = ['A'];
          s.hdr = { dst: SRC, ttl: 64, mac: `${here} → … → A`, ttlHl: false };
          s.pkts = [
            { key: 'p', at: here, layers: [{ text: '✕ TTL 0', tone: 'danger' }], hidden: true },
            { key: 'icmp', at: 'A', layers: [{ text: 'ICMP', tone: 'danger' }, { text: 'Time Exceeded', tone: 'danger' }] },
          ];
        },
      );
      break;
    }
    // Longest prefix match
    const ev = evalTable(here);
    const best = ev.best >= 0 ? s.tables[here][ev.best] : null;
    const matched = s.tables[here].filter((x) => matches(dst, x));
    r.step(
      {
        title: best ? `${here} tra bảng: khớp dài nhất là ${best.prefix}` : `${here} tra bảng: không dòng nào khớp`,
        note: best ? (
          <>
            <p>
              {here} so <code>{dst}</code> với từng dòng: lấy IP đích AND mask của dòng, xem có ra đúng prefix không.{' '}
              {matched.length > 1 ? (
                <>
                  Có <b>{matched.length} dòng khớp</b> ({matched.map((x) => x.prefix).join(', ')}). Quy tắc{' '}
                  <b>longest prefix match</b>: chọn dòng có prefix <b>dài nhất</b>, vì nó mô tả cụ thể nhất.
                </>
              ) : (
                <>Chỉ một dòng khớp.</>
              )}
            </p>
            <p>
              Kết quả: <code>{best.prefix}</code> →{' '}
              {best.via === 'trực tiếp' ? (
                <>
                  <b>nối trực tiếp</b> qua {best.port}. Đây là chặng cuối.
                </>
              ) : (
                <>
                  next hop <b>{best.via}</b>, ra cổng {best.port}.
                </>
              )}
              {here === 'R1' && best.prefix === '10.4.0.0/24' && ' Dòng 10.0.0.0/8 (qua R2) cũng khớp nhưng chỉ dài 8 bit, nên thua.'}
            </p>
          </>
        ) : (
          <p>
            Không dòng nào trong bảng của {here} chứa <code>{dst}</code>, và {here} không có tuyến mặc định <code>0.0.0.0/0</code>. Router
            không đoán: nó <b>huỷ</b> gói và gửi <b>ICMP Destination Unreachable</b> (type 3, code 0 "net unreachable") về{' '}
            <code>{SRC}</code>. Nếu đang <code>connect()</code>, Linux huỷ ngay và ứng dụng thấy <code>ENETUNREACH</code> "Network is
            unreachable" (code 1 "host unreachable" thì là <code>EHOSTUNREACH</code> "No route to host"). Nhiều router/firewall không gửi
            ICMP: khi đó ứng dụng chỉ thấy timeout.
          </p>
        ),
        code: best ? 'router:@lpm' : 'router:@noroute',
        log: best ? log.os(`${here}: LPM ${dst} → ${best.prefix} via ${best.via}`) : log.warn(`${here}: no route to ${dst} → ICMP unreachable`),
      },
      () => {
        s.match = ev.m;
        s.chosen = ev.best >= 0 ? [ev.best] : [];
        if (s.hdr) s.hdr.ttlHl = false;
        if (!best) s.pkts = [{ key: 'p', at: here, layers: [{ text: '✕ no route', tone: 'danger' }] }];
      },
    );
    if (!best) {
      outcome = 'none';
      r.step(
        {
          title: 'A nhận ICMP Destination Unreachable',
          note: (
            <p>
              Gói báo lỗi đi ngược về A. Lý do gốc: R1 có tuyến <b>tổng hợp</b> <code>10.0.0.0/8 → R2</code> rất rộng, nhưng R2 lại không biết
              chi tiết <code>10.9.0.0/…</code>. Tuyến tổng hợp tiết kiệm bảng, nhưng có thể dẫn gói vào ngõ cụt.
            </p>
          ),
          code: 'router:@unreach',
          log: log.warn(`ICMP net unreachable từ ${here} → ${SRC}`),
        },
        () => {
          s.active = ['A'];
          s.pkts = [
            { key: 'p', at: here, layers: [{ text: '✕ no route', tone: 'danger' }], hidden: true },
            { key: 'icmp', at: 'A', layers: [{ text: 'ICMP', tone: 'danger' }, { text: 'Unreachable', tone: 'danger' }] },
          ];
          s.hdr = { dst: SRC, ttl: 64, mac: `${here} → … → A`, ttlHl: false };
        },
      );
      break;
    }
    if (best.next === 'ISP') {
      outcome = 'isp';
      r.step(
        {
          title: 'Ra Internet qua ISP',
          note: (
            <p>
              <code>8.8.8.8</code> chỉ khớp tuyến mặc định <code>0.0.0.0/0</code> (dài 0 bit, khớp mọi địa chỉ). R1 đẩy gói cho router của
              ISP. Từ đó, hàng chục router khác của các nhà mạng lặp lại đúng thuật toán này, mỗi router trừ TTL đi 1. (Thường R1 còn phải{' '}
              <a href="#/lesson/nat">NAT</a> vì 10.x là địa chỉ riêng.)
            </p>
          ),
          code: 'router:@via,@frame',
          log: log.net(`R1 → ISP: ${dst} (TTL ${ttl})`),
        },
        () => {
          s.active = ['ISP'];
          s.hdr = { dst, ttl, mac: 'R1 → ISP', ttlHl: false };
          s.pkts = [{ key: 'p', at: 'ISP', layers: L(ttl) }];
        },
      );
      break;
    }
    if (best.next === 'S') {
      r.step(
        {
          title: `${here} giao gói cho Server`,
          note: (
            <p>
              Mạng đích nối trực tiếp, nên {here} dùng <a href="#/lesson/switch-arp">ARP</a> tìm MAC của chính <code>{dst}</code> và đóng frame
              cuối cùng. Server nhận gói với <b>TTL = {ttl}</b>: nhìn TTL còn lại, có thể đoán gói đã qua {ttl0 - ttl} router.
            </p>
          ),
          code: 'router:@direct,@frame',
          log: log.ok(`Server nhận gói từ ${SRC} (TTL ${ttl}, ${ttl0 - ttl} hop)`),
        },
        () => {
          s.active = ['S'];
          s.hdr = { dst, ttl, mac: `${here} → Server`, ttlHl: false };
          s.pkts = [{ key: 'p', at: 'S', layers: L(ttl) }];
        },
      );
      outcome = 'deliver';
      break;
    }
    // Chuyển sang router kế tiếp: bước tiếp theo sẽ là "nhận"
    const nx = best.next as RId;
    s.hdr = { dst, ttl, mac: `${here} → ${nx}`, ttlHl: false };
    from = here;
    at = nx;
  }

  if (outcome === 'deliver') {
    r.step(
      {
        title: 'Phản hồi đi ngược: mỗi router lại tra bảng',
        note: (
          <p>
            Server trả lời về <code>{SRC}</code>. Không có "đường đã đi" nào được ghi lại; gói phản hồi được định tuyến lại từ đầu: R4 tra{' '}
            <code>10.1.0.0/24 → R3</code>, R3 tra <code>10.1.0.0/24 → R1</code>… Đường về <b>có thể khác</b> đường đi (định tuyến bất đối
            xứng), và điều đó hoàn toàn bình thường trên Internet.
          </p>
        ),
        log: log.net('reply: Server → R4 → R3 → R1 → A'),
      },
      () => {
        s.focus = 'R4';
        s.active = ['R4'];
        s.match = s.tables.R4.map((x) => (matches(SRC, x) ? `✓ /${x.len}` : '✗'));
        s.chosen = [s.tables.R4.findIndex((x) => x.prefix === '10.1.0.0/24')];
        s.hdr = { dst: SRC, ttl: 64, mac: 'Server → R4', ttlHl: false };
        s.pkts = [{ key: 'p', at: 'R4', layers: [{ text: 'ETH', tone: 'hw' }, 'IP', { text: 'reply', tone: 'app' }] }];
      },
    );
  }

  r.step(
    {
      title: 'Tổng kết: mỗi router chỉ lo một chặng',
      note: (
        <>
          <p>
            Ở mỗi router: bóc frame → <b>trừ TTL</b> (về 0 thì huỷ, báo ICMP) → <b>longest prefix match</b> trên IP đích → đóng frame mới
            gửi tới next hop. Header IP gần như giữ nguyên suốt đường (chỉ TTL và checksum đổi); header Ethernet thay mới ở mỗi chặng.
          </p>
          <p>
            Thử đổi Inputs: <b>TTL = 2</b> để thấy gói chết giữa đường như traceroute, đích <b>10.9.9.9</b> để thấy "no route", đích{' '}
            <b>8.8.8.8</b> để thấy tuyến mặc định. Bật/tắt <b>distance-vector</b> để xem bảng được xây ra sao.
          </p>
        </>
      ),
      code: 'router:@fwd,@ttl,@expire,@lpm,@noroute,@direct,@via,@frame',
      log: log.ok(`kết quả: ${outcome === 'deliver' ? 'tới server' : outcome === 'ttl' ? 'TTL hết' : outcome === 'isp' ? 'ra Internet' : 'không có route'}`),
    },
    () => {
      s.active = [];
      s.pkts = s.pkts.map((p) => ({ ...p, hidden: true }));
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const on = (id: string) => s.active.includes(id);
  const tb = s.tables[s.focus];
  const at = (p: Pos) => s.pkts.some((k) => !k.hidden && k.at === p);
  const cost = (c: number) => (s.dvCost ? `cost ${c}` : undefined);
  const RB = (id: RId, x: number, y: number, sub: string) => (
    <Box x={x} y={y} w={110} h={70} title={id} sub={sub} tone="net" active={on(id)} />
  );
  return (
    <Stage label="Định tuyến">
      <Wire from={[156, 238]} to={[196, 231]} tone="net" active={at('A') || at('R1')} />
      <Wire from={[306, 214]} to={[410, 112]} tone="net" label={cost(1)} active={at('m21')} />
      <Wire from={[306, 250]} to={[410, 312]} tone="net" label={cost(1)} active={at('m31') || at('R3')} />
      <Wire from={[520, 112]} to={[630, 214]} tone="net" label={cost(5)} active={at('m42')} />
      <Wire from={[520, 312]} to={[630, 250]} tone="net" label={cost(1)} active={at('m43') || at('R4')} />
      <Wire from={[740, 231]} to={[800, 238]} tone="net" active={at('S')} />
      <Wire from={[251, 196]} to={[265, 104]} tone="net" active={at('ISP')} dashed />

      <Box x={16} y={196} w={140} h={84} title="Máy A" sub="10.1.0.10/24" tone="app" active={on('A')} />
      <Box x={190} y={40} w={150} h={64} title="ISP → Internet" sub="100.64.0.1" tone="muted" dashed active={on('ISP')} />
      {RB('R1', 196, 196, '10.1.0.1')}
      {RB('R2', 410, 70, '172.16.12.2')}
      {RB('R3', 410, 280, '172.16.13.2')}
      {RB('R4', 630, 196, '10.4.0.1')}
      <Box x={800} y={196} w={144} h={84} title="Server" sub="10.4.0.20/24" tone="app" active={on('S')} />
      <Label x={86} y={186} anchor="middle" size={13} tone="muted">
        LAN 10.1.0.0/24
      </Label>
      <Label x={872} y={186} anchor="middle" size={13} tone="muted">
        LAN 10.4.0.0/24
      </Label>

      {s.pkts.map((p) => (
        <Packet key={p.key} x={AT[p.at][0]} y={AT[p.at][1]} layers={p.layers} visible={!p.hidden} />
      ))}

      <Html x={16} y={360} w={600} h={176}>
        <MiniTable
          title={s.focus === 'A' ? 'Bảng định tuyến của máy A' : `Bảng định tuyến của ${s.focus}`}
          tone="net"
          head={['Đích (prefix)', 'Next hop', 'Cổng', 'Metric', 'Khớp?']}
          rows={tb.map((x, i) => [x.prefix, x.via, x.port, x.metric, s.match ? s.match[i] ?? '' : ''])}
          highlight={s.chosen}
        />
      </Html>
      <Html x={630} y={360} w={314} h={176}>
        <div className="minitable tone-kernel" style={{ padding: '6px 12px', height: '100%', boxSizing: 'border-box' }}>
          <div style={{ fontSize: 15, marginBottom: 4 }}>Header gói tin</div>
          {s.hdr ? (
            <div style={{ fontSize: 13.5, lineHeight: 1.75 }}>
              <div>
                IP nguồn → đích:{' '}
                <b className="mono" style={{ fontFamily: 'var(--mono)', fontSize: 12 }}>
                  {s.hdr.dst === SRC ? `… → ${SRC}` : `${SRC} → ${s.hdr.dst}`}
                </b>
              </div>
              <div>
                Chặng Ethernet:{' '}
                <b className="mono" style={{ fontFamily: 'var(--mono)', fontSize: 12 }}>
                  {s.hdr.mac}
                </b>
              </div>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
                TTL:
                <span
                  style={{
                    fontFamily: 'var(--mono)',
                    fontSize: 26,
                    fontWeight: 700,
                    color: s.hdr.ttl === 0 ? 'var(--c-danger)' : s.hdr.ttlHl ? 'var(--c-kernel)' : 'var(--text)',
                  }}
                >
                  {s.hdr.ttl}
                </span>
                <span style={{ color: 'var(--muted)' }}>số router đã qua: {s.hops}</span>
              </div>
            </div>
          ) : (
            <div style={{ color: 'var(--muted)', fontSize: 13.5 }}>(chưa gửi gói nào)</div>
          )}
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần router?</h2>
      <p>
        Switch chỉ chuyển frame trong một LAN. Muốn đi từ mạng này sang mạng khác, gói phải qua <b>router</b>: thiết bị đứng giữa nhiều mạng,
        mỗi cổng thuộc một mạng. Internet là hàng trăm nghìn mạng nối với nhau bằng router; không ai có bản đồ đầy đủ, mỗi router chỉ biết
        "gói tới đích X thì đưa cho hàng xóm nào".
      </p>

      <h2>Default gateway</h2>
      <p>
        Máy tính thường chỉ có hai dòng route: mạng LAN của mình (gửi thẳng) và <code>0.0.0.0/0</code> qua <b>default gateway</b> (mọi thứ
        còn lại). Gateway chính là cổng của router nằm trong LAN của bạn.
      </p>

      <h2>Longest prefix match</h2>
      <p>Khi nhiều dòng cùng khớp, dòng có prefix dài nhất thắng, vì nó cụ thể hơn:</p>
      <table>
        <thead>
          <tr>
            <th>Dòng</th>
            <th>10.4.0.20 khớp?</th>
            <th>Độ dài</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>0.0.0.0/0 → ISP</td>
            <td>✓ (mọi IP)</td>
            <td>0</td>
          </tr>
          <tr>
            <td>10.0.0.0/8 → R2</td>
            <td>✓</td>
            <td>8</td>
          </tr>
          <tr>
            <td>10.4.0.0/24 → R3</td>
            <td>✓</td>
            <td>
              <b>24 ← thắng</b>
            </td>
          </tr>
          <tr>
            <td>10.1.0.0/24 → eth0</td>
            <td>✗</td>
            <td>-</td>
          </tr>
        </tbody>
      </table>

      <h2>TTL</h2>
      <p>
        Mỗi router trừ TTL đi 1; về 0 thì huỷ gói và gửi ICMP Time Exceeded về nguồn. TTL chặn gói chạy vòng vô tận khi có vòng lặp định
        tuyến, và là nền tảng của <code>traceroute</code>. Linux mặc định TTL = 64, Windows = 128.
      </p>
      <table>
        <thead>
          <tr>
            <th>ICMP</th>
            <th>Khi nào</th>
            <th>Bạn thấy gì</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Type 11 code 0: Time Exceeded</td>
            <td>Router trừ TTL về 0</td>
            <td>Một dòng trong traceroute</td>
          </tr>
          <tr>
            <td>Type 3 code 0/1: Net/Host Unreachable</td>
            <td>Router không có route / không ARP được máy đích</td>
            <td>
              <code>ENETUNREACH</code>, <code>EHOSTUNREACH</code>
            </td>
          </tr>
          <tr>
            <td>Type 3 code 3: Port Unreachable</td>
            <td>Máy đích nhận gói UDP nhưng không ai nghe cổng đó</td>
            <td>Dòng cuối của traceroute (Linux), <code>ECONNREFUSED</code> với UDP</td>
          </tr>
          <tr>
            <td>Type 3 code 4: Fragmentation Needed</td>
            <td>Gói lớn hơn MTU mà có cờ DF</td>
            <td>Path MTU discovery; bị firewall chặn thì request lớn treo</td>
          </tr>
          <tr>
            <td>Type 8 / 0: Echo Request / Reply</td>
            <td>
              <code>ping</code>
            </td>
            <td>
              <code>64 bytes from …: ttl=117 time=24 ms</code>
            </td>
          </tr>
        </tbody>
      </table>
      <p>
        <b>traceroute</b> trên Linux gửi gói UDP tới cổng cao (33434 trở lên) với TTL = 1, 2, 3…; mỗi router trả Time Exceeded, máy đích
        trả Port Unreachable là biết đã tới nơi. <code>tracert</code> của Windows dùng ICMP Echo. Dòng <code>* * *</code> chỉ nghĩa là
        router đó không trả ICMP (thường do chính sách), không có nghĩa gói bị mất ở đó.
      </p>

      <h2>Bảng định tuyến được xây thế nào?</h2>
      <ul>
        <li>
          <b>Connected</b>: mạng nối trực tiếp vào cổng, tự có khi đặt IP cho cổng.
        </li>
        <li>
          <b>Static</b>: admin gõ tay (<code>ip route add 10.0.0.0/8 via 172.16.12.2</code>).
        </li>
        <li>
          <b>Dynamic</b>: học qua giao thức. Distance-vector (RIP) kể cho hàng xóm "tôi tới X với cost bao nhiêu"; link-state (OSPF) mỗi
          router biết toàn bộ bản đồ rồi tự chạy Dijkstra; BGP nối các nhà mạng với nhau dựa trên chính sách.
        </li>
      </ul>
      <p>
        Khi hai dòng <b>dài bằng nhau</b> cùng khớp, prefix dài nhất không phân xử được nữa: router so độ ưu tiên của nguồn (administrative
        distance: connected &gt; static &gt; OSPF &gt; RIP trên Cisco), rồi tới metric (Linux: <code>metric 100</code> trong{' '}
        <code>ip route</code>, số nhỏ thắng). Nhiều đường bằng nhau hoàn toàn thì có thể chia tải (ECMP). Thứ tự luôn là: prefix dài nhất
        trước, rồi mới tới metric.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Quên route về</b>: gói đi được tới server nhưng server không có route quay lại mạng của bạn ⇒ timeout, trông như "server không
          trả lời".
        </li>
        <li>
          <b>Vòng lặp định tuyến</b>: R2 trỏ về R1, R1 trỏ về R2. Gói chạy qua lại đến khi TTL hết. traceroute sẽ thấy hai IP lặp đi lặp lại.
        </li>
        <li>
          <b>Distance-vector "đếm tới vô cực"</b>: khi một đường đứt, tin xấu lan chậm và router có thể tin lẫn nhau về một đường không còn
          tồn tại. RIP giới hạn cost tối đa 15 để cắt vòng này.
        </li>
        <li>
          <b>Dải mạng Docker/VPN trùng với mạng công ty</b>: Docker tạo <code>172.17.0.0/16</code> (và các bridge 172.18+), nếu VPC hay
          VPN cũng dùng 172.17.x thì longest prefix match gửi gói vào <code>docker0</code> thay vì ra ngoài. Triệu chứng: "cài Docker xong
          không vào được DB công ty". Kiểm tra bằng <code>ip route get &lt;IP DB&gt;</code>.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`ip route                      # bảng định tuyến của máy bạn
ip route get 8.8.8.8          # dòng nào được chọn cho đích này
traceroute -n 8.8.8.8         # Windows: tracert -d 8.8.8.8
mtr 8.8.8.8                   # traceroute liên tục, kèm % mất gói
ping -t 3 8.8.8.8             # Linux, TTL=3: router thứ 3 báo Time Exceeded
                              # (macOS: ping -m 3 · Windows: ping -i 3)
sudo tcpdump -n -i eth0 icmp  # xem các gói ICMP Time Exceeded / Unreachable về tới máy`}</code>
      </pre>
      <p>
        Trên cloud, "route table" của VPC chính là bảng này: <code>10.0.0.0/16 → local</code>, <code>0.0.0.0/0 → igw-…</code> (internet
        gateway) hoặc <code>nat-…</code>. Xem thêm <a href="#/lesson/nat">NAT</a> và <a href="#/lesson/request-journey">Hành trình request</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'routing',
  section: 'net',
  order: 123,
  stage: 2,
  title: 'Router, gateway & bảng định tuyến',
  short: 'Router & gateway',
  level: 'Fresher',
  summary: 'Gói tin đi qua nhiều router, mỗi router tra bảng định tuyến (longest prefix match) để chọn chặng kế tiếp.',
  code: [
    { name: 'router', lang: 'go', source: '', variants: ROUTER, caption: 'Mỗi router làm việc này với từng gói (giả mã)' },
    { name: 'dv', lang: 'go', source: '', variants: DV, caption: 'Distance-vector: router tự xây bảng bằng cách nghe hàng xóm' },
  ],
  inputs: [
    {
      key: 'dst',
      label: 'IP đích',
      type: 'select',
      options: [
        { value: 'server', label: '10.4.0.20 (server, qua 3 router)' },
        { value: 'nomatch', label: '10.9.9.9 (không router nào biết)' },
        { value: 'inet', label: '8.8.8.8 (Internet, tuyến mặc định)' },
      ],
    },
    {
      key: 'ttl',
      label: 'TTL ban đầu',
      type: 'select',
      options: [
        { value: '64', label: '64 (mặc định Linux)' },
        { value: '3', label: '3' },
        { value: '2', label: '2' },
        { value: '1', label: '1' },
      ],
    },
    { key: 'dv', label: 'Xem distance-vector xây bảng trước', type: 'toggle' },
  ],
  defaults: { dst: 'server', ttl: '64', dv: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'net', label: 'Router / IP' },
    { tone: 'kernel', label: 'TTL' },
    { tone: 'dns', label: 'Bản tin distance-vector' },
    { tone: 'hw', label: 'Ethernet (mỗi chặng)' },
    { tone: 'danger', label: 'Gói bị huỷ / ICMP lỗi' },
  ],
};

export default lesson;
