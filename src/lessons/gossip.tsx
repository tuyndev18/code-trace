import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Html, Label, MiniTable, Packet, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Mark = 'alive' | 'suspect' | 'dead';

interface GNode {
  id: string;
  up: boolean;
  know: boolean;
  /** Vừa biết tin ở vòng này. */
  fresh: boolean;
  hb: number;
  /** Cụm (theo gossip) đang coi node này là gì. */
  mark: Mark;
  /** Node này đã nghe tin nghi ngờ/chết về N5 chưa. */
  heard: boolean;
}

interface Msg {
  key: string;
  from: number;
  to: number;
  text?: string;
  tone: Tone;
  drop?: boolean;
  wasted?: boolean;
}

interface Row {
  hb: number;
  age: number;
  status: Mark;
}

interface S {
  nodes: GNode[];
  msgs: Msg[];
  round: number;
  hist: number[];
  view: Row[];
  flaky: boolean;
  phase: string;
}

const CODE: CodeFile['variants'] = {
  go: {
    file: 'gossip.go',
    source: `// gossip.go: mỗi node chạy vòng lặp này mỗi giây (rút gọn)
func (n *Node) Run() {
	for range time.Tick(time.Second) { «loop»
		n.self.Heartbeat++ // "tôi còn sống" «heartbeat»
		for _, peer := range n.randomPeers(Fanout) { // chọn ngẫu nhiên vài node «fanout»
			n.send(peer, Gossip{Members: n.table, Rumors: n.rumors}) // bảng thành viên + tin mới «fanout»
		}
		n.detectFailures()
	}
}

func (n *Node) OnGossip(msg Gossip) { «merge»
	for id, m := range msg.Members { // gộp: giữ heartbeat lớn hơn «merge»
		if mine, ok := n.table[id]; !ok || m.Heartbeat > mine.Heartbeat { «merge»
			m.UpdatedAt = time.Now(); n.table[id] = m «merge»
		}
	}
	for _, r := range msg.Rumors { «rumors»
		if !n.seen[r.ID] { n.seen[r.ID] = true; n.rumors = append(n.rumors, r) } «rumors»
	}
}

func (n *Node) detectFailures() { // cách ngây thơ: chỉ nhìn tuổi heartbeat «detect»
	for _, m := range n.table { «detect»
		if time.Since(m.UpdatedAt) > TFail { m.Status = Dead } «detect»
	}
}

// SWIM: chủ động hỏi thăm thay vì chỉ ngồi chờ heartbeat
func (n *Node) probe(ctx context.Context, target string) { «probe»
	if n.ping(ctx, target, 200*time.Millisecond) { return } // ack trực tiếp: còn sống «ping»
	helpers := n.randomPeers(K, target) // nhờ K node khác hỏi giùm «helpers»
	ok := n.anyPingReq(ctx, helpers, target, 500*time.Millisecond) // goroutine mỗi helper, ack đầu tiên thắng «pingReq»
	if ok { return } // có đường khác tới được target «indirectOk»
	n.markSuspect(target, n.table[target].Incarnation) // nghi ngờ, chưa kết luận «suspect»
	n.gossipRumor(Rumor{Type: "suspect", ID: target}) «suspectRumor»
}

func (n *Node) onSuspectTimeout(target string) { // hết hạn mà không ai bác bỏ «dead»
	n.markDead(target) «dead»
	n.gossipRumor(Rumor{Type: "dead", ID: target}) «dead»
}

func (n *Node) onRumorAboutMe(r Rumor) { // bị nghi oan: tự bác bỏ «refute»
	if r.Type == "suspect" { «refute»
		n.me.Incarnation++ «refute»
		n.gossipRumor(Rumor{Type: "alive", Inc: n.me.Incarnation}) «refute»
	}
}
`,
  },
  node: {
    file: 'gossip.ts',
    source: `// gossip.ts: mỗi node chạy vòng lặp này mỗi giây (rút gọn)
setInterval(() => { «loop»
  self.heartbeat += 1;                           // "tôi còn sống" «heartbeat»
  for (const peer of randomPeers(FANOUT)) {      // chọn ngẫu nhiên vài node «fanout»
    send(peer, { members: table, rumors });      // bảng thành viên + tin mới «fanout»
  }
  detectFailures();
}, 1000);

function onGossip(msg: Gossip) { «merge»
  for (const m of msg.members) {                 // gộp: giữ heartbeat lớn hơn «merge»
    const mine = table.get(m.id); «merge»
    if (!mine || m.heartbeat > mine.heartbeat) table.set(m.id, { ...m, updatedAt: Date.now() }); «merge»
  }
  for (const r of msg.rumors) if (!seen.has(r.id)) { seen.add(r.id); rumors.push(r); } «rumors»
}

function detectFailures() {                      // cách ngây thơ: chỉ nhìn tuổi heartbeat «detect»
  for (const m of table.values()) «detect»
    if (Date.now() - m.updatedAt > T_FAIL) m.status = "dead"; «detect»
}

// SWIM: chủ động hỏi thăm thay vì chỉ ngồi chờ heartbeat
async function probe(target: string) { «probe»
  if (await ping(target, 200)) return;           // ack trực tiếp: còn sống «ping»
  const helpers = randomPeers(K, [target]);      // nhờ K node khác hỏi giùm «helpers»
  const ok = await Promise.any(helpers.map((h) => pingReq(h, target, 500))).catch(() => false); «pingReq»
  if (ok) return;                                // có đường khác tới được target «indirectOk»
  markSuspect(target, table.get(target)!.incarnation); // nghi ngờ, chưa kết luận «suspect»
  gossipRumor({ type: "suspect", id: target }); «suspectRumor»
}

function onSuspectTimeout(target: string) {      // hết hạn mà không ai bác bỏ «dead»
  markDead(target); «dead»
  gossipRumor({ type: "dead", id: target }); «dead»
}

function onRumorAboutMe(r: Rumor) {              // bị nghi oan: tự bác bỏ «refute»
  if (r.type === "suspect") gossipRumor({ type: "alive", inc: ++me.incarnation }); «refute»
}
`,
  },
  java: {
    file: 'GossipNode.java',
    source: `// GossipNode.java: mỗi node chạy vòng lặp này mỗi giây (rút gọn)
@Component
class GossipNode {
  @Scheduled(fixedRate = 1000) «loop»
  void tick() {
    self.heartbeat++;                                  // "tôi còn sống" «heartbeat»
    for (String peer : randomPeers(FANOUT))            // chọn ngẫu nhiên vài node «fanout»
      transport.send(peer, new Gossip(table, rumors)); // bảng thành viên + tin mới «fanout»
    detectFailures();
  }

  void onGossip(Gossip msg) { «merge»
    for (Member m : msg.members())                     // gộp: giữ heartbeat lớn hơn «merge»
      table.merge(m.id(), m.touched(), (mine, in) -> in.heartbeat() > mine.heartbeat() ? in : mine); «merge»
    for (Rumor r : msg.rumors()) if (seen.add(r.id())) rumors.add(r); «rumors»
  }

  void detectFailures() {                              // cách ngây thơ: chỉ nhìn tuổi heartbeat «detect»
    for (Member m : table.values()) «detect»
      if (m.age().compareTo(T_FAIL) > 0) m.setStatus(Status.DEAD); «detect»
  }

  // SWIM: chủ động hỏi thăm thay vì chỉ ngồi chờ heartbeat
  void probe(String target) { «probe»
    if (ping(target, Duration.ofMillis(200))) return;  // ack trực tiếp: còn sống «ping»
    List<String> helpers = randomPeers(K, target);     // nhờ K node khác hỏi giùm «helpers»
    boolean ok = helpers.parallelStream().anyMatch(h -> pingReq(h, target, Duration.ofMillis(500))); «pingReq»
    if (ok) return;                                    // có đường khác tới được target «indirectOk»
    markSuspect(target, table.get(target).incarnation()); // nghi ngờ, chưa kết luận «suspect»
    gossipRumor(Rumor.suspect(target)); «suspectRumor»
  }

  void onSuspectTimeout(String target) {               // hết hạn mà không ai bác bỏ «dead»
    markDead(target); «dead»
    gossipRumor(Rumor.dead(target)); «dead»
  }

  void onRumorAboutMe(Rumor r) {                       // bị nghi oan: tự bác bỏ «refute»
    if (r.type() == RumorType.SUSPECT) gossipRumor(Rumor.alive(me.id(), ++me.incarnation)); «refute»
  }
}
`,
  },
  csharp: {
    file: 'GossipNode.cs',
    source: `// GossipNode.cs: mỗi node chạy vòng lặp này mỗi giây (rút gọn)
class GossipNode : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(1)); «loop»
        while (await timer.WaitForNextTickAsync(ct)) «loop»
        {
            self.Heartbeat++;                                   // "tôi còn sống" «heartbeat»
            foreach (var peer in RandomPeers(Fanout))           // chọn ngẫu nhiên vài node «fanout»
                await SendAsync(peer, new Gossip(table, rumors)); // bảng thành viên + tin mới «fanout»
            DetectFailures();
        }
    }

    void OnGossip(Gossip msg) «merge»
    {
        foreach (var m in msg.Members)                          // gộp: giữ heartbeat lớn hơn «merge»
            if (!table.TryGetValue(m.Id, out var mine) || m.Heartbeat > mine.Heartbeat) «merge»
                table[m.Id] = m with { UpdatedAt = DateTime.UtcNow }; «merge»
        foreach (var r in msg.Rumors) if (seen.Add(r.Id)) rumors.Add(r); «rumors»
    }

    void DetectFailures()                                       // cách ngây thơ: chỉ nhìn tuổi heartbeat «detect»
    {
        foreach (var m in table.Values) «detect»
            if (DateTime.UtcNow - m.UpdatedAt > TFail) m.Status = Status.Dead; «detect»
    }

    // SWIM: chủ động hỏi thăm thay vì chỉ ngồi chờ heartbeat
    async Task ProbeAsync(string target) «probe»
    {
        if (await PingAsync(target, 200)) return;               // ack trực tiếp: còn sống «ping»
        var helpers = RandomPeers(K, except: target);           // nhờ K node khác hỏi giùm «helpers»
        var acks = await Task.WhenAll(helpers.Select(h => PingReqAsync(h, target, 500))); «pingReq»
        if (acks.Any(a => a)) return;                           // có đường khác tới được target «indirectOk»
        MarkSuspect(target, table[target].Incarnation);         // nghi ngờ, chưa kết luận «suspect»
        GossipRumor(new Rumor(RumorType.Suspect, target)); «suspectRumor»
    }

    void OnSuspectTimeout(string target)                        // hết hạn mà không ai bác bỏ «dead»
    {
        MarkDead(target); «dead»
        GossipRumor(new Rumor(RumorType.Dead, target)); «dead»
    }

    void OnRumorAboutMe(Rumor r)                                // bị nghi oan: tự bác bỏ «refute»
    {
        if (r.Type == RumorType.Suspect) GossipRumor(new Rumor(RumorType.Alive, me.Id, ++me.Incarnation)); «refute»
    }
}
`,
  },
  rust: {
    file: 'gossip.rs',
    source: `// gossip.rs: mỗi node chạy vòng lặp này mỗi giây (rút gọn, tokio)
impl Node {
    async fn run(&mut self) {
        let mut tick = tokio::time::interval(Duration::from_secs(1)); «loop»
        loop {
            tick.tick().await; «loop»
            self.me.heartbeat += 1;                       // "tôi còn sống" «heartbeat»
            for peer in self.random_peers(FANOUT) {       // chọn ngẫu nhiên vài node «fanout»
                self.send(peer, self.snapshot()).await;   // bảng thành viên + tin mới «fanout»
            }
            self.detect_failures();
        }
    }

    fn on_gossip(&mut self, msg: Gossip) { «merge»
        for m in msg.members {                            // gộp: giữ heartbeat lớn hơn «merge»
            if self.table.get(&m.id).map_or(true, |mine| m.heartbeat > mine.heartbeat) { «merge»
                self.table.insert(m.id, Member { updated_at: Instant::now(), ..m }); «merge»
            }
        }
        for r in msg.rumors { if self.seen.insert(r.id) { self.rumors.push(r); } } «rumors»
    }

    fn detect_failures(&mut self) {                       // cách ngây thơ: chỉ nhìn tuổi heartbeat «detect»
        for m in self.table.values_mut() { «detect»
            if m.updated_at.elapsed() > T_FAIL { m.status = Status::Dead; } «detect»
        }
    }

    // SWIM: chủ động hỏi thăm thay vì chỉ ngồi chờ heartbeat
    async fn probe(&mut self, target: NodeId) { «probe»
        if self.ping(target, ms(200)).await { return; }   // ack trực tiếp: còn sống «ping»
        let helpers = self.random_peers_except(K, target); // nhờ K node khác hỏi giùm «helpers»
        let acks = join_all(helpers.iter().map(|h| self.ping_req(*h, target, ms(500)))).await; «pingReq»
        if acks.contains(&true) { return; }               // có đường khác tới được target «indirectOk»
        self.mark_suspect(target, self.table[&target].incarnation); // nghi ngờ, chưa kết luận «suspect»
        self.gossip_rumor(Rumor::Suspect { id: target }); «suspectRumor»
    }

    fn on_suspect_timeout(&mut self, target: NodeId) {   // hết hạn mà không ai bác bỏ «dead»
        self.mark_dead(target); «dead»
        self.gossip_rumor(Rumor::Dead { id: target }); «dead»
    }

    fn on_rumor_about_me(&mut self, r: &Rumor) {          // bị nghi oan: tự bác bỏ «refute»
        if let Rumor::Suspect { .. } = r { «refute»
            self.me.incarnation += 1; «refute»
            self.gossip_rumor(Rumor::Alive { id: self.me.id, inc: self.me.incarnation }); «refute»
        }
    }
}
`,
  },
};

const N = 8;
const IDS = Array.from({ length: N }, (_, i) => `N${i + 1}`);
const CX = 255;
const CY = 300;
const RAD = 182;
const NR = 32;
const POS: [number, number][] = IDS.map((_, i) => {
  const a = ((-90 + i * 45) * Math.PI) / 180;
  return [Math.round(CX + RAD * Math.cos(a)), Math.round(CY + RAD * Math.sin(a))];
});
const HB0 = [41, 37, 52, 44, 39, 48, 36, 50];
const LAG = [0, 1, 0, 0, 1, 0, 1, 0];
const N5 = 4;
const N3 = 2;
const N7 = 6;

function rng(seed: number) {
  let s = seed % 2147483647 || 1;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

function build(inputs: Record<string, unknown>) {
  const fail = inputs.fail !== false;
  const fanout = Math.max(1, Math.min(3, Number(inputs.fanout ?? 2) || 2));
  const rand = rng(1234 + fanout * 97);

  const r = recorder<S>({
    nodes: IDS.map((id, i) => ({ id, up: true, know: false, fresh: false, hb: HB0[i], mark: 'alive', heard: false })),
    msgs: [],
    round: 0,
    hist: [],
    view: IDS.map((_, i) => ({ hb: HB0[i] - LAG[i], age: LAG[i], status: 'alive' as Mark })),
    flaky: false,
    phase: 'Lan truyền tin',
  });
  const s = r.state;

  /** Một giây trôi qua: node còn sống tăng heartbeat; bảng của N1 cập nhật theo gossip. */
  const tick = () => {
    s.round += 1;
    s.nodes.forEach((n, i) => {
      if (n.up) n.hb += 1;
      const row = s.view[i];
      if (n.up) {
        row.hb = n.hb - LAG[i];
        row.age = LAG[i];
      } else row.age += 1;
    });
  };
  const pick = (from: number, k: number, exclude: number[] = []) => {
    const pool = IDS.map((_, i) => i).filter((i) => i !== from && !exclude.includes(i));
    const out: number[] = [];
    while (out.length < k && pool.length) out.push(pool.splice(Math.floor(rand() * pool.length), 1)[0]);
    return out;
  };

  /* ---------- 1. Lan truyền ---------- */
  r.step({
    title: '8 node, không có ai đứng giữa',
    note: (
      <>
        <p>
          Một cụm 8 node (ví dụ 8 node Cassandra, hoặc 8 agent Consul). Mỗi node cần biết: cụm có những ai, ai còn sống, mỗi người đang giữ
          dữ liệu gì, schema đang là phiên bản nào. Không có server trung tâm nào để hỏi, vì server trung tâm lại là một điểm chết.
        </p>
        <p>
          Cách làm: <b>gossip</b> (lan truyền như tin đồn). Mỗi giây, mỗi node chọn <b>ngẫu nhiên {fanout}</b> node khác (fanout = {fanout}) và
          gửi cho chúng những gì nó biết. Không node nào cần nói chuyện với tất cả.
        </p>
      </>
    ),
    code: 'gossip:@loop,@fanout',
    log: log.os(`cluster: ${N} node, fanout=${fanout}, fail=${fail}`),
  });

  r.step(
    {
      title: 'N1 biết tin mới: schema v2',
      note: (
        <p>
          Admin chạy <code>ALTER TABLE</code> trên N1. Giờ N1 có phiên bản schema <b>v2</b>, 7 node còn lại vẫn ở v1. Cassandra lan truyền
          đúng loại thông tin này qua gossip (schema version, trạng thái, load, token). Xem tin lan bao nhiêu vòng thì tới hết cụm.
        </p>
      ),
      log: log.app('N1: schema → v2'),
    },
    () => {
      s.nodes[0].know = true;
      s.nodes[0].fresh = true;
      s.hist = [1];
    },
  );

  let round = 0;
  while (s.nodes.some((n) => !n.know) && round < 12) {
    round += 1;
    const senders = s.nodes.map((n, i) => (n.know ? i : -1)).filter((i) => i >= 0);
    const msgs: Msg[] = [];
    const newly = new Set<number>();
    for (const i of senders) {
      for (const j of pick(i, fanout)) {
        const wasted = s.nodes[j].know || newly.has(j);
        msgs.push({ key: `g${round}-${i}-${j}`, from: i, to: j, tone: wasted ? 'muted' : 'dns', wasted });
        if (!s.nodes[j].know) newly.add(j);
      }
    }
    const before = s.nodes.filter((n) => n.know).length;
    const after = before + newly.size;
    const wastedCount = msgs.filter((m) => m.wasted).length;
    const isFirst = round === 1;
    r.step(
      {
        title: `Vòng ${round}: ${after}/${N} node biết v2`,
        note: (
          <>
            <p>
              {senders.length} node đang biết tin, mỗi node gửi cho {fanout} node ngẫu nhiên: {msgs.length} message.{' '}
              {newly.size > 0 ? (
                <>
                  {newly.size} node lần đầu nghe tin (
                  {[...newly]
                    .sort((a, b) => a - b)
                    .map((j) => IDS[j])
                    .join(', ')}
                  ).
                </>
              ) : (
                <>Không ai mới nghe tin ở vòng này.</>
              )}{' '}
              {wastedCount > 0 && <>{wastedCount} message tới node đã biết rồi (mũi tên xám): đó là cái giá của việc chọn ngẫu nhiên.</>}
            </p>
            {isFirst && (
              <p className="muted">
                Số node biết tin tăng gần như <b>gấp đôi</b> (hoặc gấp fanout + 1) mỗi vòng, giống dịch bệnh lây lan. Đó là lý do gossip hội tụ
                sau khoảng <b>log N</b> vòng.
              </p>
            )}
          </>
        ),
        code: 'gossip:@fanout,@rumors',
        log: log.net(`round ${round}: ${msgs.length} msg, +${newly.size} node → ${after}/${N}`),
      },
      () => {
        tick();
        s.nodes.forEach((n) => (n.fresh = false));
        for (const j of newly) {
          s.nodes[j].know = true;
          s.nodes[j].fresh = true;
        }
        s.msgs = msgs;
        s.hist.push(after);
      },
    );
  }
  const rounds = round;

  r.step(
    {
      title: `Hội tụ sau ${rounds} vòng (log₂ 8 = 3)`,
      note: (
        <>
          <p>
            Cả 8 node có v2 sau {rounds} vòng, tức khoảng {rounds} giây, dù không node nào nói chuyện với quá {fanout} node mỗi vòng. Với 1.000
            node, gossip cũng chỉ cần khoảng 10–15 vòng: thời gian tăng theo <b>log N</b>, còn tải trên mỗi node thì <b>không đổi</b>.
          </p>
          <p>
            Vì chọn ngẫu nhiên nên đôi khi một node bị "bỏ quên" vài vòng. Hệ thống thật dùng <b>push-pull</b> (hai bên đổi bản tóm tắt rồi bù
            phần thiếu cho nhau) và <b>anti-entropy</b> định kỳ để chắc chắn ai cũng bắt kịp. Thử đổi fanout trong Inputs.
          </p>
          {rounds > 5 && (
            <p className="muted">
              Với fanout 1 và chỉ push, các vòng cuối chậm hẳn: khi gần hết cụm đã biết, phần lớn message rơi vào node đã biết, node cuối cùng
              phải chờ ai đó chọn trúng mình. Pull giải quyết đúng đoạn này: node chưa biết tự đi hỏi.
            </p>
          )}
        </>
      ),
      log: log.ok(`converged: ${N}/${N} sau ${rounds} vòng`),
    },
    () => {
      s.msgs = [];
      s.nodes.forEach((n) => (n.fresh = false));
    },
  );

  /* ---------- 2. Heartbeat ---------- */
  r.step(
    {
      title: 'Bảng thành viên: heartbeat counter',
      note: (
        <>
          <p>
            Cùng cơ chế đó dùng để biết ai còn sống. Mỗi node tự tăng <b>heartbeat counter</b> của mình mỗi giây và gửi cả bảng đi qua gossip.
            Bên nhận giữ giá trị <b>lớn hơn</b> cho từng node và ghi lại lúc thấy nó tăng.
          </p>
          <p>
            Bảng bên phải là góc nhìn của <b>N1</b>. Cột "tuổi" là số giây kể từ lần cuối N1 thấy heartbeat của node đó tăng. Vài node có tuổi
            1 vì tin của chúng tới N1 gián tiếp, qua một vòng gossip: bình thường.
          </p>
        </>
      ),
      code: 'gossip:@heartbeat,@merge',
      log: log.os('N1: membership table 8/8 alive'),
    },
    () => {
      s.phase = 'Phát hiện node chết';
      tick();
    },
  );

  r.step(
    {
      title: 'Cách ngây thơ: heartbeat quá cũ là chết',
      note: (
        <>
          <p>
            Đơn giản nhất: tuổi heartbeat vượt <code>T_FAIL</code> (vd 5 s) thì coi node đó chết. Vấn đề: tuổi tăng không chỉ vì node chết. Một
            đợt GC dừng 6 giây, một đường mạng chập chờn giữa hai node, một node quá tải không gửi kịp gossip... đều làm tuổi tăng, gây{' '}
            <b>báo chết nhầm (false positive)</b>. Báo nhầm thì cụm chuyển dữ liệu, rebalance, client bị đẩy sang node khác, tốn hơn cả lỗi gốc.
          </p>
          <p>
            Cassandra giảm nhầm bằng <b>phi accrual detector</b>: thay vì ngưỡng cứng, nó tính "mức nghi ngờ" phi dựa trên phân phối khoảng cách
            giữa các heartbeat (<code>phi_convict_threshold</code> mặc định 8). Còn <b>SWIM</b> (memberlist của Consul/Serf) chủ động{' '}
            <b>hỏi lại qua đường khác</b>.
          </p>
        </>
      ),
      code: 'gossip:@detect',
      log: log.warn('heartbeat cũ ≠ node chết'),
    },
    () => {
      tick();
    },
  );

  /* ---------- 3. SWIM: đường mạng chập chờn ---------- */
  r.step(
    {
      title: 'SWIM: N1 ping N5, gói bị mất',
      note: (
        <>
          <p>
            Theo SWIM, mỗi chu kỳ (1 s) N1 chọn một node để hỏi thăm, lần này là N5. Đường mạng giữa N1 và N5 đang chập chờn (một switch lỗi,
            hàng đợi tràn): <code>ping</code> không có <code>ack</code> trong 200 ms.
          </p>
          <p>N5 thật ra vẫn sống khoẻ. Nếu N1 kết luận ngay lúc này, đó là báo nhầm.</p>
        </>
      ),
      code: 'gossip:@probe,@ping',
      log: log.warn('N1 → N5: ping timeout (200 ms)'),
    },
    () => {
      s.flaky = true;
      s.msgs = [{ key: 'p1', from: 0, to: N5, text: 'ping', tone: 'app', drop: true }];
    },
  );

  r.step(
    {
      title: 'N1 nhờ N3 và N7 ping giùm (ping-req)',
      note: (
        <p>
          Thay vì kết luận, N1 chọn ngẫu nhiên <b>K</b> node khác (ở đây 2; memberlist mặc định 3) và gửi <code>ping-req(N5)</code>: "hỏi giùm
          tôi xem N5 còn sống không". Các đường N3–N5 và N7–N5 hoàn toàn khác đường N1–N5.
        </p>
      ),
      code: 'gossip:@helpers,@pingReq',
      log: log.net('N1 → N3, N7: ping-req(N5)'),
    },
    () => {
      s.msgs = [
        { key: 'pr3', from: 0, to: N3, text: 'ping-req N5', tone: 'dns' },
        { key: 'pr7', from: 0, to: N7, text: 'ping-req N5', tone: 'dns' },
      ];
    },
  );

  r.step(
    {
      title: 'N5 trả lời qua N3: còn sống, không báo nhầm',
      note: (
        <>
          <p>
            N3 ping N5 và nhận ack, rồi chuyển ack về N1. Chỉ cần <b>một</b> đường thành công là đủ. N1 kết luận N5 còn sống, không có tin đồn
            nào được phát ra.
          </p>
          <p>
            Ý tưởng: một node chỉ bị nghi ngờ khi <b>nhiều node độc lập</b> đều không liên lạc được với nó. Lỗi của một đường mạng hay của chính
            N1 (N1 đang quá tải) không làm hại N5.
          </p>
        </>
      ),
      code: 'gossip:@indirectOk',
      log: log.ok('N3 → N1: ack từ N5 → N5 alive'),
    },
    () => {
      s.msgs = [
        { key: 'pp3', from: N3, to: N5, text: 'ping', tone: 'dns' },
        { key: 'ack3', from: N5, to: N3, text: 'ack', tone: 'ok' },
        { key: 'fw3', from: N3, to: 0, text: 'ack N5', tone: 'ok' },
      ];
    },
  );

  if (fail) {
    r.step(
      {
        title: 'N5 sập thật',
        note: (
          <p>
            Vài phút sau, máy N5 mất điện. Nó ngừng tăng heartbeat, ngừng gửi gossip, ngừng trả lời ping. Lúc này chưa ai biết: thông tin "N5
            chết" phải được <b>phát hiện</b> rồi <b>lan truyền</b>, giống mọi tin khác.
          </p>
        ),
        log: log.warn('N5: power loss'),
      },
      () => {
        s.flaky = false;
        s.msgs = [];
        s.nodes[N5].up = false;
        tick();
      },
    );

    r.step(
      {
        title: 'Heartbeat của N5 đứng yên trong bảng của N1',
        note: (
          <p>
            Ba giây trôi qua. Heartbeat của 7 node khác vẫn tăng, của N5 đứng ở {s.nodes[N5].hb - LAG[N5]}, tuổi tăng dần. Với cách ngây thơ, N1
            chỉ ngồi chờ tuổi vượt ngưỡng. Với SWIM, N1 không chờ: tới lượt N5 trong vòng hỏi thăm là hỏi luôn.
          </p>
        ),
        code: 'gossip:@detect',
        log: log.warn('N1: N5 heartbeat tuổi 4 s'),
      },
      () => {
        tick();
        tick();
        tick();
      },
    );

    r.step(
      {
        title: 'Ping trực tiếp và ping gián tiếp đều thất bại',
        note: (
          <p>
            N1 ping N5: không ack. N1 nhờ N3 và N7 ping-req: cả hai đều không nhận được ack từ N5. Ba đường độc lập cùng thất bại, khả năng N5
            thật sự có vấn đề rất cao.
          </p>
        ),
        code: 'gossip:@ping,@indirectOk',
        log: log.warn('N1: ping N5 ✗, ping-req via N3 ✗, via N7 ✗'),
      },
      () => {
        s.msgs = [
          { key: 'q1', from: 0, to: N5, text: 'ping', tone: 'app', drop: true },
          { key: 'q3', from: N3, to: N5, text: 'ping', tone: 'dns', drop: true },
          { key: 'q7', from: N7, to: N5, text: 'ping', tone: 'dns', drop: true },
        ];
      },
    );

    r.step(
      {
        title: 'N1 đánh dấu N5 là SUSPECT và phát tin',
        note: (
          <>
            <p>
              N1 chưa tuyên bố chết. Nó đánh dấu N5 <b>suspect</b> (nghi ngờ) kèm <b>incarnation</b> hiện tại của N5 (0), và gửi tin này{' '}
              <b>ghép kèm (piggyback)</b> vào các message gossip/ping đang có sẵn. Không tốn message riêng.
            </p>
            <p>
              Nếu N5 còn sống và nghe tin mình bị nghi, nó tăng incarnation lên 1 và phát tin "alive, inc 1". Tin có incarnation lớn hơn thắng,
              mọi node gỡ nghi ngờ. Đây là cách SWIM cho node bị nghi oan <b>tự bác bỏ</b>.
            </p>
          </>
        ),
        code: 'gossip:@suspect,@suspectRumor,@refute',
        log: log.warn('N1: N5 SUSPECT (inc 0)'),
      },
      () => {
        s.msgs = [];
        s.nodes[N5].mark = 'suspect';
        s.nodes[0].heard = true;
        s.view[N5].status = 'suspect';
        tick();
      },
    );

    const spread = pick(0, 3, [N5]);
    r.step(
      {
        title: 'Tin "N5 suspect" lan qua gossip',
        note: (
          <p>
            Tin nghi ngờ đi theo đúng đường gossip như schema v2 lúc nãy: sau 1–2 vòng hầu hết cụm đã nghe. Mỗi node khởi động đồng hồ{' '}
            <b>suspicion timeout</b> riêng (memberlist tính theo log N của cỡ cụm, cỡ vài giây). N5 đã chết nên không có ai bác bỏ.
          </p>
        ),
        code: 'gossip:@suspectRumor',
        log: log.net(`gossip: N5 suspect → ${spread.map((j) => IDS[j]).join(', ')} …`),
      },
      () => {
        s.msgs = spread.map((j) => ({ key: `sp-${j}`, from: 0, to: j, text: 'N5?', tone: 'kernel' as Tone }));
        for (const j of spread) s.nodes[j].heard = true;
        tick();
      },
    );

    r.step(
      {
        title: 'Hết suspicion timeout: N5 bị tuyên bố DEAD',
        note: (
          <>
            <p>
              Không có tin "alive" nào với incarnation lớn hơn. N1 chuyển N5 sang <b>dead</b> (memberlist gọi là confirm) và lan tin này. Tin
              "dead" thắng mọi tin cũ, cả cụm thống nhất: N5 đã rời khỏi cụm.
            </p>
            <p>
              Hành động tiếp theo tuỳ hệ thống: Consul đánh dấu service trên N5 là critical và bỏ khỏi DNS; Cassandra ngừng gửi đọc tới N5 và
              giữ <b>hint</b> cho các lần ghi thuộc N5 để giao lại khi nó quay về.
            </p>
          </>
        ),
        code: 'gossip:@dead',
        log: log.warn('N1: N5 DEAD → gossip'),
      },
      () => {
        s.nodes[N5].mark = 'dead';
        s.view[N5].status = 'dead';
        s.nodes.forEach((n, i) => {
          if (i !== N5) n.heard = true;
        });
        s.msgs = pick(0, 2, [N5, ...spread]).map((j) => ({ key: `dd-${j}`, from: 0, to: j, text: 'N5 ✝', tone: 'danger' as Tone }));
        tick();
      },
    );
  } else {
    r.step(
      {
        title: 'Nếu N5 bị nghi oan: tự bác bỏ bằng incarnation',
        note: (
          <>
            <p>
              Giả sử cả ba đường đều chập chờn và N5 bị đánh dấu <b>suspect</b>. Tin đồn lan tới chính N5. N5 tăng <b>incarnation</b> của nó (0 →
              1) và phát tin "N5 alive, inc 1". Quy tắc: tin có incarnation lớn hơn thắng, nên mọi node gỡ trạng thái nghi ngờ.
            </p>
            <p>
              Đó là lý do có trạng thái <b>suspect</b> chen giữa alive và dead: nó cho node bị nghi một khoảng thời gian để lên tiếng. Bật "Node
              N5 sập" trong Inputs để xem trường hợp không ai bác bỏ.
            </p>
          </>
        ),
        code: 'gossip:@refute',
        log: log.ok('N5: refute suspect → alive (inc 1)'),
      },
      () => {
        s.msgs = [];
        s.flaky = false;
        tick();
      },
    );
  }

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Gossip lan thông tin bằng cách mỗi node nói chuyện với vài node ngẫu nhiên: hội tụ sau khoảng <b>log N</b> vòng, tải mỗi node không
            đổi, không có điểm chết trung tâm. Phát hiện lỗi dùng heartbeat counter đi kèm gossip; <b>SWIM</b> thêm ping gián tiếp và trạng thái
            suspect để không báo chết nhầm.
          </p>
          <p>
            Thử đổi <b>fanout</b> (1 → 3) để xem số vòng hội tụ thay đổi, và bật/tắt <b>Node N5 sập</b>.
          </p>
        </>
      ),
      log: log.ok(fail ? 'cụm thống nhất: 7 alive, N5 dead' : 'cụm thống nhất: 8 alive'),
    },
    () => {
      s.msgs = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

function edge(a: number, b: number, shrink = NR + 4): [[number, number], [number, number]] {
  const [x1, y1] = POS[a];
  const [x2, y2] = POS[b];
  const d = Math.hypot(x2 - x1, y2 - y1) || 1;
  const ux = (x2 - x1) / d;
  const uy = (y2 - y1) / d;
  return [
    [x1 + ux * shrink, y1 + uy * shrink],
    [x2 - ux * shrink, y2 - uy * shrink],
  ];
}

const MARK_TONE: Record<Mark, Tone> = { alive: 'ok', suspect: 'kernel', dead: 'danger' };
const MARK_LABEL: Record<Mark, string> = { alive: 'alive', suspect: 'SUSPECT', dead: 'DEAD' };

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const fanout = Number(inputs.fanout ?? 2) || 2;
  const known = s.nodes.filter((n) => n.know).length;
  const labeled = s.msgs.filter((m) => m.text);
  return (
    <Stage label="Gossip trong cụm 8 node">
      <Label x={20} y={28} size={16} weight={700}>
        Gossip · {s.phase}
      </Label>
      <Label x={20} y={50} size={14} tone="muted">
        giây thứ {s.round} · {known}/{N} node có schema v2 · fanout {fanout}
      </Label>

      {s.flaky && (
        <g>
          <Wire from={POS[0]} to={POS[N5]} tone="danger" dashed />
          <Label x={CX + 8} y={CY + 6} size={12} tone="danger" weight={700}>
            ✂ đường N1–N5 chập chờn
          </Label>
        </g>
      )}

      {s.msgs.map((m) => {
        const [a, b] = edge(m.from, m.to);
        return <Wire key={`w-${m.key}`} from={a} to={b} tone={m.drop ? 'danger' : m.tone} arrow="end" active={!m.wasted && !m.drop} dashed={m.wasted} />;
      })}

      {s.nodes.map((n, i) => {
        const [x, y] = POS[i];
        const tone: Tone = !n.up ? 'danger' : n.mark === 'suspect' ? 'kernel' : n.know ? 'dns' : 'muted';
        return (
          <g key={n.id} className={`tone-${tone}`}>
            <circle
              cx={x}
              cy={y}
              r={NR}
              style={{
                fill: 'var(--tone-bg)',
                stroke: 'var(--tone)',
                strokeWidth: n.fresh ? 3.5 : 1.8,
                strokeDasharray: n.up ? undefined : '6 5',
                transition: 'stroke var(--dur), fill var(--dur)',
              }}
            />
            <text x={x} y={y - 3} textAnchor="middle" fontSize={16} fontWeight={700} className="label">
              {n.id}
            </text>
            <text x={x} y={y + 15} textAnchor="middle" fontSize={11} className="mono">
              {n.up ? (n.know ? 'v2' : 'v1') : 'sập'}
            </text>
            {n.heard && n.up && (
              <circle cx={x + NR - 4} cy={y - NR + 4} r={6} className="tone-kernel" style={{ fill: 'var(--tone)', stroke: 'var(--bg)' }} />
            )}
          </g>
        );
      })}

      {labeled.map((m) => {
        const [a, b] = edge(m.from, m.to);
        const f = m.drop ? 0.4 : 0.5;
        return (
          <Packet
            key={m.key}
            x={a[0] + (b[0] - a[0]) * f}
            y={a[1] + (b[1] - a[1]) * f}
            layers={[{ text: m.drop ? `✗ ${m.text}` : m.text ?? '', tone: m.drop ? 'danger' : m.tone }]}
          />
        );
      })}

      {/* Bảng thành viên của N1 */}
      <Html x={540} y={36} w={400} h={262}>
        <MiniTable
          title="Bảng thành viên theo góc nhìn của N1"
          tone="net"
          head={['node', 'heartbeat', 'tuổi', 'trạng thái']}
          rows={s.view.map((v, i) => [
            IDS[i],
            String(v.hb),
            `${v.age} s`,
            <span key="st" className={`tone-${MARK_TONE[v.status]}`} style={{ color: 'var(--tone)', fontWeight: 700 }}>
              {MARK_LABEL[v.status]}
            </span>,
          ])}
          highlight={s.view.map((v, i) => (v.status !== 'alive' || v.age >= 3 ? i : -1)).filter((i) => i >= 0)}
        />
      </Html>

      {/* Biểu đồ hội tụ */}
      <Label x={540} y={330} size={14} weight={600}>
        Số node biết v2 sau mỗi vòng
      </Label>
      <line x1={560} y1={500} x2={930} y2={500} style={{ stroke: 'var(--line-2)' }} />
      {[0, 4, 8].map((v) => (
        <g key={v}>
          <line x1={560} y1={500 - v * 17} x2={930} y2={500 - v * 17} style={{ stroke: 'var(--line-2)', strokeDasharray: '3 5', opacity: v ? 0.7 : 0 }} />
          <text x={552} y={504 - v * 17} textAnchor="end" className="mono" fontSize={10} style={{ fill: 'var(--muted)' }}>
            {v}
          </text>
        </g>
      ))}
      {s.hist.map((v, i) => {
        const bw = Math.min(30, 360 / s.hist.length - 8);
        const x = 570 + i * (bw + 8);
        return (
          <g key={i} className="tone-dns">
            <rect x={x} y={500 - v * 17} width={bw} height={v * 17} rx={4} style={{ fill: 'var(--tone)', opacity: i === s.hist.length - 1 ? 1 : 0.55, transition: 'all var(--dur)' }} />
            <text x={x + bw / 2} y={516} textAnchor="middle" className="mono" fontSize={10} style={{ fill: 'var(--muted)' }}>
              {i === 0 ? 'đầu' : `v${i}`}
            </text>
          </g>
        );
      })}
      {s.nodes.some((n) => n.heard) && (
        <text x={940} y={330} textAnchor="end" className="label" fontSize={12} style={{ fill: 'var(--muted)' }}>
          chấm cam = đã nghe tin về N5
        </text>
      )}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần gossip?</h2>
      <p>
        Một cụm nhiều node cần một <b>danh sách thành viên</b> chung: ai đang ở trong cụm, địa chỉ, vai trò, ai còn sống. Cách đơn giản là một
        registry trung tâm (ZooKeeper, etcd) mà mọi node đăng ký và hỏi. Cách đó tốt cho cấu hình quan trọng cần nhất quán mạnh, nhưng registry
        là một hệ thống nữa phải vận hành, và mọi node phải nói chuyện với nó.
      </p>
      <p>
        Gossip đi đường khác: thông tin <b>lan dần</b> từ node này sang node kia, giống tin đồn. Không ai giữ bản "chính thức", nhưng mọi node
        sớm muộn đều biết cùng một điều (<b>eventual consistency</b>). Cassandra, ScyllaDB, Consul/Serf (thư viện memberlist của HashiCorp),
        Redis Cluster (cluster bus), Amazon S3 nội bộ, và Akka Cluster đều dùng gossip cho membership và trạng thái.
      </p>

      <h2>Cách hoạt động</h2>
      <h3>Lan truyền</h3>
      <ul>
        <li>Mỗi chu kỳ (thường 200 ms – 1 s), mỗi node chọn ngẫu nhiên vài node (fanout, thường 2–4) để trao đổi.</li>
        <li>
          <b>Push</b>: gửi cái mình biết. <b>Pull</b>: hỏi cái người kia biết. <b>Push-pull</b>: gửi bản tóm tắt (digest: node nào, version bao
          nhiêu), hai bên chỉ gửi phần bên kia thiếu. Cassandra dùng chuỗi SYN → ACK → ACK2 đúng kiểu này.
        </li>
        <li>
          Số node biết tin tăng theo cấp số nhân, nên tin tới cả cụm sau khoảng <b>O(log N)</b> vòng. Mỗi node gửi đúng fanout message mỗi vòng
          bất kể cụm lớn cỡ nào.
        </li>
      </ul>
      <table>
        <thead>
          <tr>
            <th>Số node</th>
            <th>log₂ N</th>
            <th>Số vòng điển hình (fanout 2–3)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>8</td>
            <td>3</td>
            <td>3–5</td>
          </tr>
          <tr>
            <td>100</td>
            <td>6,6</td>
            <td>6–9</td>
          </tr>
          <tr>
            <td>1.000</td>
            <td>10</td>
            <td>10–14</td>
          </tr>
        </tbody>
      </table>
      <p className="muted">
        Bảng chỉ là ước lượng bậc độ lớn; số thật phụ thuộc kiểu gossip (push, pull, push-pull), mất gói và độ trễ mạng.
      </p>

      <h3>Phát hiện node chết</h3>
      <ol>
        <li>
          <b>Heartbeat counter</b>: mỗi node tự tăng bộ đếm, lan qua gossip. Bộ đếm lâu không tăng → đáng ngờ. Cassandra kết hợp với{' '}
          <b>phi accrual failure detector</b>: thay vì ngưỡng cứng, tính mức nghi ngờ φ từ lịch sử khoảng cách heartbeat, quá{' '}
          <code>phi_convict_threshold</code> (mặc định 8) thì coi là down.
        </li>
        <li>
          <b>SWIM</b> (memberlist): mỗi chu kỳ chọn một node để <code>ping</code>; không có ack thì gửi <code>ping-req</code> cho K node khác hỏi
          giùm; vẫn không ai liên lạc được thì đánh dấu <b>suspect</b>, lan tin; hết suspicion timeout mà không ai bác bỏ thì <b>dead</b>.
        </li>
        <li>
          <b>Incarnation number</b>: node bị nghi oan tự tăng incarnation và phát "alive". Tin có incarnation lớn hơn thắng; với cùng incarnation,
          dead &gt; suspect &gt; alive.
        </li>
      </ol>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Timeout quá chặt</b>: GC dừng 2 giây, cụm đã tuyên bố node chết và bắt đầu chuyển dữ liệu; node quay lại thì lại chuyển ngược. Đặt
          timeout theo đuôi phân phối (p99.9) của độ trễ và pause, không theo trung bình.
        </li>
        <li>
          <b>Chặn UDP</b>: memberlist dùng cả UDP (ping, gossip) và TCP (push-pull, fallback). Firewall/security group chỉ mở TCP làm cụm Consul
          "nhấp nháy" thành viên liên tục. Mở cả hai chiều cổng 8301 (LAN) và 8302 (WAN).
        </li>
        <li>
          <b>Seed node sai</b>: node mới cần ít nhất một node đã biết (seed) để bắt đầu gossip. Mọi node đều trỏ seed vào chính nó, hoặc seed
          sai giữa các DC, sinh ra hai cụm tách rời mà cả hai đều "khoẻ".
        </li>
        <li>
          <b>Nhầm gossip với đồng thuận</b>: gossip cho hội tụ <i>sau cùng</i>, không cho thứ tự hay quyết định duy nhất. Hai node có thể tạm
          thời thấy membership khác nhau. Cái gì cần một quyết định duy nhất (leader, khoá, cấu hình) thì dùng <a href="#/lesson/raft">Raft</a>.
          Consul dùng gossip cho membership và Raft cho catalog/KV.
        </li>
        <li>
          <b>Node "zombie"</b>: bị tuyên bố dead nhưng vẫn chạy (bị cô lập mạng) và tiếp tục nhận ghi. Kết hợp với cơ chế khác: fencing, kiểm tra
          quorum trước khi phục vụ.
        </li>
      </ul>

      <h2>Góc senior</h2>
      <ul>
        <li>
          <b>Đánh đổi tốc độ phát hiện và báo nhầm</b>: phát hiện nhanh hơn nghĩa là nhầm nhiều hơn. memberlist có các profile LAN/WAN/Local với
          ProbeInterval, ProbeTimeout, SuspicionMult khác nhau; Lifeguard (mở rộng của HashiCorp) tự giãn timeout khi chính node đo đang quá tải,
          vì node chậm hay tưởng người khác chết.
        </li>
        <li>
          <b>Tải mạng</b>: mỗi message gossip mang một phần bảng membership. Cụm hàng nghìn node cần giới hạn kích thước message và số tin
          piggyback mỗi lần (memberlist ưu tiên tin mới, mỗi tin gửi lại khoảng λ·log N lần rồi thôi).
        </li>
        <li>
          <b>Heartbeat ứng dụng</b> khác gossip: <a href="#/lesson/heartbeat">heartbeat</a> giữa client và server kiểm tra một kết nối; gossip lo
          cho cả cụm biết về nhau. Load balancer vẫn cần health check riêng cho từng instance.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Consul (Serf/memberlist)
consul members                      # Status: alive / failed / left
consul members -detailed            # thêm protocol, tags
consul monitor -log-level=debug     # thấy "Suspect node", "Marking ... as failed"

# Cassandra
nodetool status                     # UN = Up/Normal, DN = Down/Normal
nodetool gossipinfo                 # heartbeat, generation, STATUS, SCHEMA của từng node
nodetool describecluster            # các node có cùng schema version chưa?

# cassandra.yaml
phi_convict_threshold: 8            # tăng (10–12) trên cloud mạng chập chờn`}</code>
      </pre>
      <p>
        Thử: chạy cụm Consul 3–5 node bằng Docker, <code>docker pause</code> một node (giống GC dừng lâu) và xem log các node khác chuyển nó
        sang suspect rồi failed; <code>docker unpause</code> và xem nó tự bác bỏ để quay lại.
      </p>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>Vì sao gossip hội tụ sau O(log N) vòng?</b> Mỗi vòng, số node biết tin nhân lên khoảng (1 + fanout) lần cho tới khi gần bão hoà,
          như dịch bệnh lây lan.
        </li>
        <li>
          <b>SWIM tránh báo chết nhầm thế nào?</b> Ping gián tiếp qua K node khác (loại trừ lỗi một đường mạng hoặc lỗi của chính node đo), trạng
          thái suspect có thời hạn và incarnation để node bị nghi tự bác bỏ.
        </li>
        <li>
          <b>Khi nào dùng gossip, khi nào dùng Raft/etcd?</b> Gossip cho membership và trạng thái chấp nhận hội tụ sau, cụm lớn. Raft cho thứ cần
          một quyết định duy nhất, nhất quán mạnh, cụm nhỏ (3–5 node).
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'gossip',
  section: 'dist',
  order: 611,
  level: 'Senior',
  title: 'Gossip & phát hiện node chết',
  short: 'Gossip',
  summary: 'Các node lan truyền trạng thái cho nhau như tin đồn, phát hiện node chết bằng heartbeat gián tiếp.',
  code: [{ name: 'gossip', lang: 'go', source: '', variants: CODE, caption: 'Vòng gossip và SWIM (rút gọn)' }],
  inputs: [
    { key: 'fail', label: 'Node N5 sập', type: 'toggle', hint: 'N5 mất điện: suspect → dead' },
    { key: 'fanout', label: 'Fanout (số node gửi mỗi vòng)', type: 'range', min: 1, max: 3, step: 1 },
  ],
  defaults: { fail: true, fanout: 2 },
  build,
  View,
  Explain,
  legend: [
    { tone: 'dns', label: 'Đã biết tin · gossip' },
    { tone: 'muted', label: 'Chưa biết · message thừa' },
    { tone: 'app', label: 'Ping trực tiếp' },
    { tone: 'ok', label: 'Ack · alive' },
    { tone: 'kernel', label: 'Suspect' },
    { tone: 'danger', label: 'Mất gói · dead' },
  ],
};

export default lesson;
