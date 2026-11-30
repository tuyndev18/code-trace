import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage, Wire, textWidth, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type HostKey = 'A' | 'B' | 'C' | 'R';
type Pos = HostKey | 'sw';

interface HostDef {
  name: string;
  ip: string;
  mac: string;
  port: number;
  x: number;
  y: number;
}

const HOSTS: Record<HostKey, HostDef> = {
  A: { name: 'Máy A (bạn)', ip: '192.168.1.10', mac: 'a4:5e:60:00:00:aa', port: 1, x: 14, y: 24 },
  B: { name: 'Máy B', ip: '192.168.1.11', mac: 'a4:5e:60:00:00:bb', port: 2, x: 676, y: 24 },
  C: { name: 'Máy C', ip: '192.168.1.12', mac: 'a4:5e:60:00:00:cc', port: 3, x: 14, y: 366 },
  R: { name: 'Router (gateway)', ip: '192.168.1.1', mac: '00:1a:2b:00:00:01', port: 4, x: 676, y: 366 },
};
const HW = 270;
const HH = 160;
const BCAST = 'ff:ff:ff:ff:ff:ff';

const PORT_PT: Record<number, [number, number]> = { 1: [360, 262], 2: [600, 262], 3: [360, 304], 4: [600, 304] };
const HOST_PT: Record<HostKey, [number, number]> = { A: [284, 150], B: [676, 150], C: [284, 400], R: [676, 400] };
const AT: Record<Pos, [number, number]> = { A: [322, 192], B: [638, 192], C: [322, 338], R: [638, 338], sw: [480, 290] };

interface Pkt {
  key: string;
  at: Pos;
  layers: PacketLayer[];
  hidden?: boolean;
}

interface S {
  macTable: { mac: string; port: number; age: number }[];
  macHl: number[];
  arp: Record<HostKey, { ip: string; mac: string }[]>;
  arpHl: HostKey[];
  pkts: Pkt[];
  active: string[];
  frame: null | { title: string; rows: [string, string][]; hl: number[] };
  pending: number;
  tags: Partial<Record<HostKey, { text: string; tone: Tone }>>;
}

const ARP_C = `// Kernel máy A: gửi một gói IP ra LAN
void ip_output(packet *p) {
  ip_t hop = same_subnet(p->dst) ? p->dst : GATEWAY;  // bài Subnet
  mac_t *mac = arp_cache_lookup(hop);
  if (mac == NULL) {                    // chưa biết MAC
    queue_push(&pending[hop], p);       // giữ gói lại
    arp_send_request(hop);              // hỏi cả LAN (broadcast)
    return;
  }
  eth_send(*mac, p);                    // biết MAC: gửi luôn
}

void arp_recv(arp_msg *m) {
  if (m->target_ip != MY_IP) return;               // không hỏi mình: bỏ qua
  arp_cache_update(m->sender_ip, m->sender_mac);   // nhớ luôn người hỏi
  if (m->op == ARP_REQUEST)
    arp_send_reply(m->sender_mac);                 // trả lời unicast
  else
    flush(&pending[m->sender_ip]);                 // gửi các gói đang chờ
}
`;

const SWITCH: CodeFile['variants'] = {
  go: {
    file: 'switch.go',
    source: `// switch.go: logic học MAC của một switch (giả mã)
type entry struct { port int; seen time.Time }

var macTable = map[string]entry{} // MAC → (cổng, lúc thấy lần cuối)

func onFrame(f Frame, inPort int, now time.Time) {
	macTable[f.Src] = entry{inPort, now} // 1. học: MAC nguồn ở cổng này «learn»
	e, ok := macTable[f.Dst] «lookup»
	if f.Dst == Broadcast || !ok { «flood»
		flood(f, inPort) // 2. broadcast/chưa biết: mọi cổng trừ cổng vào «flood»
	} else if e.port != inPort { «send»
		send(f, e.port) // 3. đã biết: đúng 1 cổng «send»
	} // cùng cổng vào/ra thì bỏ (filter)
}

func ageOut(now time.Time, maxAge time.Duration) { // mặc định 300 giây «age»
	for mac, e := range macTable { «age»
		if now.Sub(e.seen) > maxAge { «age»
			delete(macTable, mac) «age»
		}
	}
}
`,
  },
  node: {
    file: 'switch.ts',
    source: `// switch.ts: logic học MAC của một switch (giả mã)
const macTable = new Map<string, { port: number; seen: number }>(); // MAC → (cổng, lúc thấy lần cuối)

function onFrame(frame: Frame, inPort: number, now: number) {
  macTable.set(frame.src, { port: inPort, seen: now }); // 1. học: MAC nguồn ở cổng này «learn»
  const entry = macTable.get(frame.dst); «lookup»
  if (frame.dst === BROADCAST || !entry) { «flood»
    flood(frame, { exceptPort: inPort }); // 2. broadcast/chưa biết: mọi cổng «flood»
  } else if (entry.port !== inPort) { «send»
    send(frame, entry.port); // 3. đã biết: đúng 1 cổng «send»
  } // cùng cổng vào/ra thì bỏ (filter)
}

function ageOut(now: number, maxAge = 300) { // mặc định 300 giây «age»
  for (const [mac, { seen }] of macTable) «age»
    if (now - seen > maxAge) macTable.delete(mac); «age»
}
`,
  },
  java: {
    file: 'Switch.java',
    source: `// Switch.java: logic học MAC của một switch (giả mã)
record Entry(int port, Instant seen) {}

final Map<MacAddress, Entry> macTable = new ConcurrentHashMap<>(); // MAC → (cổng, lúc thấy lần cuối)

void onFrame(Frame frame, int inPort, Instant now) {
    macTable.put(frame.src(), new Entry(inPort, now)); // 1. học: MAC nguồn ở cổng này «learn»
    Entry entry = macTable.get(frame.dst()); «lookup»
    if (frame.dst().isBroadcast() || entry == null) { «flood»
        flood(frame, inPort); // 2. broadcast/chưa biết: mọi cổng trừ cổng vào «flood»
    } else if (entry.port() != inPort) { «send»
        send(frame, entry.port()); // 3. đã biết: đúng 1 cổng «send»
    } // cùng cổng vào/ra thì bỏ (filter)
}

@Scheduled(fixedRate = 1000)
void ageOut() { // mặc định 300 giây «age»
    Instant limit = Instant.now().minusSeconds(300); «age»
    macTable.values().removeIf(e -> e.seen().isBefore(limit)); «age»
}
`,
  },
  csharp: {
    file: 'Switch.cs',
    source: `// Switch.cs: logic học MAC của một switch (giả mã)
record Entry(int Port, DateTime Seen);

readonly Dictionary<PhysicalAddress, Entry> macTable = new(); // MAC → (cổng, lúc thấy lần cuối)

void OnFrame(Frame frame, int inPort, DateTime now)
{
    macTable[frame.Src] = new Entry(inPort, now); // 1. học: MAC nguồn ở cổng này «learn»
    var found = macTable.TryGetValue(frame.Dst, out var entry); «lookup»
    if (frame.Dst.Equals(Broadcast) || !found) «flood»
        Flood(frame, exceptPort: inPort); // 2. broadcast/chưa biết: mọi cổng «flood»
    else if (entry!.Port != inPort) «send»
        Send(frame, entry.Port); // 3. đã biết: đúng 1 cổng «send»
    // cùng cổng vào/ra thì bỏ (filter)
}

void AgeOut(DateTime now, int maxAgeSec = 300) // mặc định 300 giây «age»
{
    foreach (var (mac, e) in macTable.Where(kv => (now - kv.Value.Seen).TotalSeconds > maxAgeSec).ToList()) «age»
        macTable.Remove(mac); «age»
}
`,
  },
  rust: {
    file: 'switch.rs',
    source: `// switch.rs: logic học MAC của một switch (giả mã)
struct Entry { port: u8, seen: Instant }

impl Switch {
    fn on_frame(&mut self, frame: &Frame, in_port: u8, now: Instant) {
        self.mac_table.insert(frame.src, Entry { port: in_port, seen: now }); // 1. học «learn»
        match self.mac_table.get(&frame.dst) { «lookup»
            Some(e) if frame.dst != BROADCAST => { «send»
                if e.port != in_port { self.send(frame, e.port); } // 3. đã biết: đúng 1 cổng «send»
            } // cùng cổng vào/ra thì bỏ (filter)
            _ => self.flood(frame, in_port), // 2. broadcast/chưa biết: mọi cổng trừ cổng vào «flood»
        }
    }

    fn age_out(&mut self, now: Instant, max_age: Duration) { // mặc định 300 giây «age»
        self.mac_table.retain(|_, e| now - e.seen <= max_age); «age»
    }
}
`,
  },
};

const REQ: PacketLayer[] = [{ text: 'ETH→all', tone: 'hw' }, { text: 'ARP ?', tone: 'kernel' }];
const REP: PacketLayer[] = [{ text: 'ETH→A', tone: 'hw' }, { text: 'ARP !', tone: 'kernel' }];
const DATA: PacketLayer[] = ['ETH', 'IP', 'data'];

function build(inputs: Record<string, unknown>) {
  const tKey: HostKey = String(inputs.target ?? 'B') === 'gw' ? 'R' : 'B';
  const warm = Boolean(inputs.cache);
  const A = HOSTS.A;
  const T = HOSTS[tKey];
  const others = (['B', 'C', 'R'] as HostKey[]).filter((k) => k !== tKey);
  const dstIp = tKey === 'R' ? '8.8.8.8' : T.ip;
  const tName = tKey === 'R' ? 'router' : 'B';

  const r = recorder<S>({
    macTable: [],
    macHl: [],
    arp: { A: warm ? [{ ip: T.ip, mac: T.mac }] : [], B: [], C: [], R: [] },
    arpHl: [],
    pkts: [],
    active: [],
    frame: null,
    pending: 0,
    tags: {},
  });
  const s = r.state;
  const learn = (k: HostKey) => {
    const h = HOSTS[k];
    const i = s.macTable.findIndex((e) => e.mac === h.mac);
    if (i >= 0) {
      s.macTable[i].age = 0;
      s.macHl = [i];
    } else {
      s.macTable.push({ mac: h.mac, port: h.port, age: 0 });
      s.macHl = [s.macTable.length - 1];
    }
  };
  const tick = (sec: number) => s.macTable.forEach((e) => (e.age += sec));

  /* ---------- 1. Bối cảnh ---------- */
  r.step({
    title: 'Một LAN, một switch 4 cổng',
    note: (
      <>
        <p>
          Bốn thiết bị cắm vào 4 cổng của một <b>switch</b>. Switch vừa khởi động nên <b>bảng MAC</b> của nó đang trống: nó chưa biết
          máy nào nằm ở cổng nào.
        </p>
        <p>
          {warm ? (
            <>
              Máy A thì đã có sẵn một dòng trong <b>ARP cache</b> (bảng IP → MAC): nó biết MAC của {tName}.
            </>
          ) : (
            <>
              Các máy cũng chưa biết MAC của nhau: <b>ARP cache</b> (bảng IP → MAC) của mọi máy đều trống.
            </>
          )}
        </p>
      </>
    ),
    log: log.os('switch boot: MAC table trống'),
  });
  r.step(
    {
      title: `A muốn gửi một gói tới ${dstIp}`,
      note:
        tKey === 'R' ? (
          <p>
            Ứng dụng trên A gửi gói tới <code>8.8.8.8</code>. Đó là địa chỉ ngoài subnet <code>192.168.1.0/24</code>, nên chặng kế tiếp
            là <b>default gateway</b> <code>{T.ip}</code> (bài <a href="#/lesson/subnet">Subnet</a>). A cần biết <b>MAC của router</b>,
            không phải MAC của 8.8.8.8.
          </p>
        ) : (
          <p>
            Ứng dụng trên A gửi gói tới <code>{T.ip}</code>. Cùng subnet, nên chặng kế tiếp chính là máy đó. Nhưng card mạng chỉ gửi được
            frame có <b>MAC đích</b>. A biết IP của B, còn MAC thì sao?
          </p>
        ),
      code: 'arp.c:2-3',
      log: log.app(`send → ${dstIp} (next hop ${T.ip})`),
    },
    () => {
      s.active = ['A'];
    },
  );

  if (!warm) {
    /* ---------- 2. ARP request ---------- */
    r.step(
      {
        title: 'Tra ARP cache: không có',
        note: (
          <p>
            Kernel tra <b>ARP cache</b> tìm <code>{T.ip}</code>: trống. Nó không vứt gói đi mà <b>giữ lại</b> trong hàng đợi, rồi đi hỏi.
          </p>
        ),
        code: 'arp.c:4-6',
        log: log.warn(`ARP cache miss: ${T.ip}`),
      },
      () => {
        s.pending = 1;
        s.arpHl = ['A'];
      },
    );
    r.step(
      {
        title: `ARP request: "Ai giữ ${T.ip}?"`,
        note: (
          <>
            <p>
              A gửi một bản tin <b>ARP request</b> trong frame có MAC đích <code>{BCAST}</code> (broadcast): "Ai giữ{' '}
              <code>{T.ip}</code>? Hãy báo cho <code>{A.ip}</code>". Không biết hỏi ai nên phải hỏi tất cả.
            </p>
            <p className="muted">Trong bản tin có sẵn IP và MAC của người hỏi, để người được hỏi trả lời thẳng.</p>
          </>
        ),
        code: 'arp.c:7',
        log: log.net(`ARP who-has ${T.ip} tell ${A.ip}`),
      },
      () => {
        s.arpHl = [];
        s.pkts = [
          { key: 'req', at: 'A', layers: REQ },
          { key: 'req2', at: 'A', layers: REQ, hidden: true },
          { key: 'req3', at: 'A', layers: REQ, hidden: true },
        ];
        s.frame = {
          title: 'ARP request',
          rows: [
            ['ETH đích', BCAST],
            ['ETH nguồn', A.mac],
            ['ARP op', 'REQUEST (1)'],
            ['sender', `${A.ip} · ${A.mac}`],
            ['target', `${T.ip} · ??`],
          ],
          hl: [0, 4],
        };
      },
    );
    r.step(
      {
        title: 'Switch học: MAC của A ở cổng 1',
        note: (
          <>
            <p>
              Frame vào switch ở <b>cổng 1</b>. Việc đầu tiên switch làm với <i>mọi</i> frame là nhìn <b>MAC nguồn</b> và ghi vào bảng:{' '}
              <code>{A.mac}</code> → cổng 1. Lần sau có frame gửi tới A, nó biết đẩy ra đâu.
            </p>
            <p className="muted">Switch học hoàn toàn thụ động, không cần ai cấu hình.</p>
          </>
        ),
        code: 'switch:@learn',
        log: log.net(`switch learn ${A.mac} → port 1`),
      },
      () => {
        s.active = ['sw'];
        learn('A');
        s.pkts = s.pkts.map((p) => ({ ...p, at: 'sw' }));
        s.frame!.hl = [1];
      },
    );
    r.step(
      {
        title: 'MAC đích là broadcast → flood ra mọi cổng',
        note: (
          <p>
            MAC đích là <code>{BCAST}</code>, nên switch <b>flood</b>: nhân bản frame ra tất cả các cổng trừ cổng 1 nơi nó đi vào. Cả B, C
            và router đều nhận được câu hỏi.
          </p>
        ),
        code: 'switch:@lookup,@flood',
        log: log.net('switch flood → port 2, 3, 4'),
      },
      () => {
        s.macHl = [];
        s.frame!.hl = [0];
        s.pkts = [
          { key: 'req', at: tKey, layers: REQ },
          { key: 'req2', at: others[0], layers: REQ },
          { key: 'req3', at: others[1], layers: REQ },
        ];
        s.active = ['B', 'C', 'R'];
      },
    );
    r.step(
      {
        title: `${HOSTS[others[0]].name} và ${HOSTS[others[1]].name} bỏ qua`,
        note: (
          <p>
            Card mạng của mọi máy đều nhận frame broadcast và chuyển cho kernel. Kernel đọc bản tin ARP: target là <code>{T.ip}</code>,
            không phải mình, nên <b>bỏ qua</b>. Đó là chi phí của broadcast: mọi máy đều tốn chút CPU để đọc rồi vứt.
          </p>
        ),
        code: 'arp.c:14',
        log: [log.os(`${HOSTS[others[0]].name}: không phải tôi`), log.os(`${HOSTS[others[1]].name}: không phải tôi`)],
      },
      () => {
        s.active = [tKey];
        s.pkts = s.pkts.map((p) => (p.key === 'req' ? p : { ...p, hidden: true }));
        s.tags = { [others[0]]: { text: 'bỏ qua', tone: 'muted' }, [others[1]]: { text: 'bỏ qua', tone: 'muted' } };
      },
    );
    r.step(
      {
        title: `${T.name} nhận ra mình, ghi nhớ A luôn`,
        note: (
          <p>
            Kernel của {tName} thấy target IP <code>{T.ip}</code> là của mình. Trước khi trả lời, nó ghi <code>{A.ip}</code> →{' '}
            <code>{A.mac}</code> vào ARP cache của mình. Hợp lý: A sắp gửi dữ liệu, {tName} sẽ cần trả lời A, đỡ phải hỏi ngược lại.
          </p>
        ),
        code: 'arp.c:15',
        log: log.os(`${tName}: cache ${A.ip} → ${A.mac}`),
      },
      () => {
        s.tags = { [tKey]: { text: 'là tôi!', tone: 'ok' } };
        s.arp[tKey].push({ ip: A.ip, mac: A.mac });
        s.arpHl = [tKey];
      },
    );
    r.step(
      {
        title: `ARP reply: "${T.ip} là ${T.mac}"`,
        note: (
          <p>
            {T.name} gửi <b>ARP reply</b>. Lần này là <b>unicast</b>: MAC đích là MAC của A (lấy từ bản tin request), không làm phiền
            ai khác.
          </p>
        ),
        code: 'arp.c:16-17',
        log: log.net(`ARP ${T.ip} is-at ${T.mac}`),
      },
      () => {
        s.arpHl = [];
        s.tags = {};
        s.pkts = [{ key: 'rep', at: tKey, layers: REP }];
        s.frame = {
          title: 'ARP reply',
          rows: [
            ['ETH đích', A.mac],
            ['ETH nguồn', T.mac],
            ['ARP op', 'REPLY (2)'],
            ['sender', `${T.ip} · ${T.mac}`],
            ['target', `${A.ip} · ${A.mac}`],
          ],
          hl: [0, 3],
        };
      },
    );
    r.step(
      {
        title: `Switch học ${tName} ở cổng ${T.port}, gửi reply đúng cổng 1`,
        note: (
          <>
            <p>
              Switch lại học từ MAC nguồn: <code>{T.mac}</code> → cổng {T.port}. Rồi tra MAC đích <code>{A.mac}</code>: bảng đã có, cổng
              1. Switch chỉ đẩy frame ra <b>đúng cổng 1</b>, không flood nữa.
            </p>
          </>
        ),
        code: 'switch:@learn,@lookup,@send',
        log: log.net(`switch learn ${T.mac} → port ${T.port}; ${A.mac} → port 1`),
      },
      () => {
        s.active = ['sw'];
        learn(tKey);
        s.macHl = [0, 1];
        s.pkts = [{ key: 'rep', at: 'sw', layers: REP }];
      },
    );
    r.step(
      {
        title: 'A nhận reply, ghi vào ARP cache',
        note: (
          <p>
            Kernel của A ghi <code>{T.ip}</code> → <code>{T.mac}</code> vào ARP cache và lấy gói đang chờ ra khỏi hàng đợi. Toàn bộ cuộc
            hỏi đáp mất chưa tới 1 ms trong LAN.
          </p>
        ),
        code: 'arp.c:14-15,18-19',
        log: log.ok(`ARP cache: ${T.ip} → ${T.mac}`),
      },
      () => {
        s.active = ['A'];
        s.macHl = [];
        s.pkts = [{ key: 'rep', at: 'A', layers: REP }];
        s.arp.A.push({ ip: T.ip, mac: T.mac });
        s.arpHl = ['A'];
      },
    );
    r.step(
      {
        title: 'Gửi gói IP đang chờ',
        note: (
          <p>
            Giờ A đóng frame thật: MAC đích <code>{T.mac}</code>, bên trong là gói IP tới <code>{dstIp}</code>. Frame đi vào cổng 1.
          </p>
        ),
        code: 'arp.c:10',
        log: log.net(`eth ${A.mac} → ${T.mac} [IP → ${dstIp}]`),
      },
      () => {
        s.pending = 0;
        s.arpHl = [];
        s.pkts = [
          { key: 'rep', at: 'A', layers: REP, hidden: true },
          { key: 'data', at: 'A', layers: DATA },
        ];
        s.frame = {
          title: 'Frame dữ liệu',
          rows: [
            ['ETH đích', T.mac],
            ['ETH nguồn', A.mac],
            ['IP nguồn', A.ip],
            ['IP đích', dstIp],
          ],
          hl: [0, 3],
        };
      },
    );
    r.step(
      {
        title: `Switch: biết cổng của ${tName} → chỉ gửi cổng ${T.port}`,
        note: (
          <p>
            Bảng MAC đã có cả hai bên. Frame đi thẳng cổng 1 → cổng {T.port}. {HOSTS[others[0]].name} và {HOSTS[others[1]].name} không
            thấy gì. Đây là điểm khác biệt lớn giữa switch và hub đời cũ (hub luôn phát ra mọi cổng).
          </p>
        ),
        code: 'switch:@send',
        log: log.net(`switch: ${T.mac} → port ${T.port}`),
      },
      () => {
        s.active = ['sw'];
        learn('A');
        s.pkts = [{ key: 'data', at: 'sw', layers: DATA }];
      },
    );
    r.step(
      {
        title: tKey === 'R' ? 'Router nhận, chuyển tiếp ra Internet' : 'B nhận được gói',
        note:
          tKey === 'R' ? (
            <p>
              Router nhận frame (MAC đích là của nó), bóc header Ethernet, thấy IP đích <code>8.8.8.8</code> và đẩy ra cổng WAN. Ra khỏi
              LAN, MAC của A không còn ý nghĩa gì nữa (bài <a href="#/lesson/routing">Định tuyến</a>).
            </p>
          ) : (
            <p>B nhận frame, MAC đích khớp, IP đích khớp, giao cho ứng dụng. Xong một lượt gửi đầu tiên: 1 lần ARP + 1 frame dữ liệu.</p>
          ),
        log: log.ok(tKey === 'R' ? 'router → WAN → 8.8.8.8' : 'B nhận gói'),
      },
      () => {
        s.active = [tKey];
        s.macHl = [];
        s.pkts = [{ key: 'data', at: tKey, layers: DATA }];
      },
    );
    r.step(
      {
        title: 'Gói thứ hai: không cần hỏi nữa',
        note: (
          <p>
            Gói tiếp theo tới <code>{dstIp}</code> tra ARP cache là có ngay MAC, gửi luôn. Nhờ cache, ARP chỉ tốn một vòng hỏi đáp cho
            cả nghìn gói sau đó.
          </p>
        ),
        code: 'arp.c:4,10',
        log: log.ok(`ARP cache hit: ${T.ip}`),
      },
      () => {
        s.active = ['A'];
        s.arpHl = ['A'];
        s.pkts = [{ key: 'data', at: tKey, layers: DATA, hidden: true }];
      },
    );
  } else {
    /* ---------- ARP cache có sẵn: thấy flooding unicast ---------- */
    r.step(
      {
        title: 'Tra ARP cache: có rồi, gửi luôn',
        note: (
          <p>
            ARP cache của A đã có <code>{T.ip}</code> → <code>{T.mac}</code> (có thể từ lần nói chuyện trước). Không cần ARP. A đóng frame
            với MAC đích của {tName} và gửi ngay.
          </p>
        ),
        code: 'arp.c:4,10',
        log: log.ok(`ARP cache hit: ${T.ip} → ${T.mac}`),
      },
      () => {
        s.arpHl = ['A'];
        s.pkts = [
          { key: 'data', at: 'A', layers: DATA },
          { key: 'd2', at: 'A', layers: DATA, hidden: true },
          { key: 'd3', at: 'A', layers: DATA, hidden: true },
        ];
        s.frame = {
          title: 'Frame dữ liệu',
          rows: [
            ['ETH đích', T.mac],
            ['ETH nguồn', A.mac],
            ['IP nguồn', A.ip],
            ['IP đích', dstIp],
          ],
          hl: [0],
        };
      },
    );
    r.step(
      {
        title: 'Switch học: MAC của A ở cổng 1',
        note: (
          <p>
            Frame vào cổng 1. Switch ghi MAC nguồn <code>{A.mac}</code> → cổng 1. Đây là bước "học", xảy ra với mọi frame đi qua.
          </p>
        ),
        code: 'switch:@learn',
        log: log.net(`switch learn ${A.mac} → port 1`),
      },
      () => {
        s.arpHl = [];
        s.active = ['sw'];
        learn('A');
        s.pkts = s.pkts.map((p) => ({ ...p, at: 'sw' }));
      },
    );
    r.step(
      {
        title: 'MAC đích chưa có trong bảng → vẫn phải flood',
        note: (
          <>
            <p>
              MAC đích <code>{T.mac}</code> là unicast, nhưng switch <b>chưa biết</b> nó ở cổng nào (bảng vừa trống). Thay vì vứt, switch{' '}
              <b>flood</b> ra mọi cổng còn lại. Hiện tượng này gọi là <b>unknown unicast flooding</b>.
            </p>
          </>
        ),
        code: 'switch:@lookup,@flood',
        log: log.warn(`switch: ${T.mac} chưa biết → flood port 2, 3, 4`),
      },
      () => {
        s.macHl = [];
        s.pkts = [
          { key: 'data', at: tKey, layers: DATA },
          { key: 'd2', at: others[0], layers: DATA },
          { key: 'd3', at: others[1], layers: DATA },
        ];
        s.active = ['B', 'C', 'R'];
      },
    );
    r.step(
      {
        title: 'Card mạng lọc: chỉ đúng máy nhận',
        note: (
          <p>
            Khác broadcast, ở đây <b>card mạng</b> của {HOSTS[others[0]].name} và {HOSTS[others[1]].name} so MAC đích, thấy không phải
            mình và bỏ ngay trong phần cứng, CPU không hề bị làm phiền. Chỉ {tName} nhận.
          </p>
        ),
        log: [log.os(`${HOSTS[others[0]].name} NIC: MAC khác → drop`), log.ok(`${tName}: nhận frame`)],
      },
      () => {
        s.active = [tKey];
        s.pkts = s.pkts.map((p) => (p.key === 'data' ? p : { ...p, hidden: true }));
        s.tags = {
          [others[0]]: { text: 'NIC bỏ', tone: 'muted' },
          [others[1]]: { text: 'NIC bỏ', tone: 'muted' },
          [tKey]: { text: 'nhận', tone: 'ok' },
        };
      },
    );
    r.step(
      {
        title: `${tName} trả lời A`,
        note: (
          <p>
            {T.name} gửi phản hồi (ví dụ một gói TCP ACK) tới A. Frame có MAC nguồn <code>{T.mac}</code>, MAC đích <code>{A.mac}</code>.
          </p>
        ),
        log: log.net(`eth ${T.mac} → ${A.mac}`),
      },
      () => {
        s.tags = {};
        s.pkts = [
          { key: 'data', at: tKey, layers: DATA, hidden: true },
          { key: 'back', at: tKey, layers: DATA },
        ];
        s.frame = {
          title: 'Frame phản hồi',
          rows: [
            ['ETH đích', A.mac],
            ['ETH nguồn', T.mac],
            ['IP nguồn', dstIp === '8.8.8.8' ? '8.8.8.8' : T.ip],
            ['IP đích', A.ip],
          ],
          hl: [1],
        };
      },
    );
    r.step(
      {
        title: `Switch học ${tName} ở cổng ${T.port}, gửi đúng cổng 1`,
        note: (
          <p>
            Switch học MAC nguồn <code>{T.mac}</code> → cổng {T.port}. MAC đích <code>{A.mac}</code> đã có trong bảng → chỉ gửi ra cổng
            1. Từ giờ hai bên nói chuyện qua đúng hai cổng, không flood nữa.
          </p>
        ),
        code: 'switch:@learn,@lookup,@send',
        log: log.net(`switch learn ${T.mac} → port ${T.port}`),
      },
      () => {
        s.active = ['sw'];
        learn(tKey);
        s.pkts = [{ key: 'back', at: 'sw', layers: DATA }];
      },
    );
    r.step(
      {
        title: 'A nhận phản hồi',
        note: <p>Từ lúc này, cả bảng MAC của switch và ARP cache của A đều "ấm". Các frame sau đi thẳng, không ai khác thấy.</p>,
        log: log.ok('A nhận phản hồi'),
      },
      () => {
        s.active = ['A'];
        s.macHl = [];
        s.pkts = [{ key: 'back', at: 'A', layers: DATA }];
      },
    );
  }

  /* ---------- Aging + tổng kết ---------- */
  r.step(
    {
      title: 'Mọi bảng đều có hạn dùng',
      note: (
        <>
          <p>
            Máy có thể rút dây, đổi cổng, đổi card mạng. Vì vậy dòng nào không được "nhìn thấy" lại trong một thời gian sẽ bị xoá: bảng MAC
            của switch thường giữ <b>300 giây</b>. ARP cache trên Linux giữ trạng thái <code>REACHABLE</code> khoảng 30 giây (ngẫu nhiên
            15–45 giây), sau đó chuyển <code>STALE</code>: vẫn dùng được, nhưng lần gửi kế tiếp sẽ hỏi xác nhận lại bằng một ARP unicast.
            Dòng <code>STALE</code> không ai dùng sẽ bị dọn dần.
          </p>
          <p className="muted">Cột "tuổi" trong bảng MAC tăng dần; mỗi frame mới từ máy đó đặt lại tuổi về 0.</p>
        </>
      ),
      code: 'switch:@age',
      log: log.os('aging: switch 300s · ARP REACHABLE ~30s → STALE'),
    },
    () => {
      s.active = ['sw'];
      s.arpHl = [];
      s.pkts = s.pkts.map((p) => ({ ...p, hidden: true }));
      tick(240);
      s.macHl = s.macTable.map((_, i) => i);
    },
  );
  r.step(
    {
      title: 'Tổng kết: switch học MAC, ARP tìm MAC',
      note: (
        <>
          <p>
            <b>Switch</b> học "MAC nào ở cổng nào" từ MAC nguồn của mọi frame; broadcast hoặc MAC chưa biết thì flood, đã biết thì gửi đúng
            một cổng. <b>ARP</b> trả lời câu hỏi "IP này là MAC nào?" bằng một broadcast hỏi và một unicast trả lời, rồi cache lại.
          </p>
          <p>
            Thử đổi Inputs: gửi tới <b>8.8.8.8</b> để thấy A hỏi MAC của <i>router</i>; bật <b>ARP cache có sẵn</b> để thấy switch vẫn
            phải flood khi chưa học được MAC đích.
          </p>
        </>
      ),
      log: log.ok('switch: học + flood + forward · ARP: hỏi broadcast, trả lời unicast'),
    },
    () => {
      s.active = [];
      s.macHl = [];
    },
  );
  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const on = (id: string) => s.active.includes(id);
  const pktAt = (p: Pos) => s.pkts.some((k) => !k.hidden && k.at === p);
  return (
    <Stage label="Switch và ARP">
      {(Object.keys(HOSTS) as HostKey[]).map((k) => (
        <Wire key={k} from={HOST_PT[k]} to={PORT_PT[HOSTS[k].port]} tone="hw" active={pktAt(k)} />
      ))}

      {(Object.keys(HOSTS) as HostKey[]).map((k) => {
        const h = HOSTS[k];
        const tag = s.tags[k];
        const pend = k === 'A' && s.pending > 0;
        const pillText = tag ? tag.text : pend ? `chờ ARP: ${s.pending} gói` : '';
        const pw = textWidth(pillText) + 14;
        return (
          <g key={k}>
            <Box x={h.x} y={h.y} w={HW} h={HH} title={h.name} sub={h.ip} tone={k === 'R' ? 'net' : 'app'} active={on(k)} />
            <Label x={h.x + 12} y={h.y + 58} size={13} mono tone="hw">
              MAC {h.mac}
            </Label>
            {pillText && <Pill x={h.x + HW - 10 - pw} y={h.y + 8} text={pillText} tone={tag ? tag.tone : 'kernel'} solid={!tag} />}
            <Html x={h.x + 10} y={h.y + 68} w={HW - 20} h={86}>
              <div style={{ outline: s.arpHl.includes(k) ? '2px solid var(--c-kernel)' : 'none', borderRadius: 8 }}>
                <MiniTable
                  tone="kernel"
                  head={['ARP cache: IP', 'MAC']}
                  rows={s.arp[k].map((e) => [e.ip, e.mac])}
                  highlight={s.arpHl.includes(k) ? [s.arp[k].length - 1] : []}
                />
              </div>
            </Html>
          </g>
        );
      })}

      <Box x={360} y={215} w={240} h={110} title="Switch (4 cổng)" tone="hw" active={on('sw')} />
      {[1, 2, 3, 4].map((p) => {
        const [px, py] = PORT_PT[p];
        const left = px < 480;
        return (
          <g key={p} className="tone-hw">
            <rect x={px - 9} y={py - 9} width={18} height={18} rx={3} style={{ fill: 'var(--tone)', stroke: 'var(--tone)' }} />
            <text x={px} y={py + 4} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--bg)' }}>
              {p}
            </text>
            <text x={left ? px + 14 : px - 14} y={py + 4} textAnchor={left ? 'start' : 'end'} fontSize={12} style={{ fill: 'var(--muted)' }}>
              cổng {p}
            </text>
          </g>
        );
      })}

      <Html x={300} y={24} w={360} h={170}>
        <MiniTable
          title="Bảng MAC của switch"
          tone="hw"
          head={['MAC', 'Cổng', 'Tuổi (s)']}
          rows={s.macTable.map((e) => [e.mac, e.port, e.age])}
          highlight={s.macHl}
          empty="(trống: chưa học được gì)"
        />
      </Html>

      <Html x={300} y={356} w={360} h={178}>
        <MiniTable
          title={s.frame ? `Frame đang xét: ${s.frame.title}` : 'Frame đang xét'}
          tone="muted"
          head={['Trường', 'Giá trị']}
          rows={s.frame ? s.frame.rows : []}
          highlight={s.frame ? s.frame.hl : []}
          empty="(chưa có)"
        />
      </Html>

      {s.pkts.map((p) => (
        <Packet key={p.key} x={AT[p.at][0]} y={AT[p.at][1]} layers={p.layers} visible={!p.hidden} />
      ))}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần switch và ARP?</h2>
      <p>
        Trong một LAN, frame Ethernet được giao theo <b>MAC</b>. Nhưng ứng dụng và kernel lại nghĩ bằng <b>IP</b>. Cần hai mảnh ghép:
      </p>
      <ul>
        <li>
          <b>ARP</b> (Address Resolution Protocol) trên mỗi máy: dịch IP của chặng kế tiếp thành MAC.
        </li>
        <li>
          <b>Switch</b>: biết MAC nào nằm sau cổng nào để chỉ gửi frame tới đúng một cổng, thay vì làm ồn cả mạng.
        </li>
      </ul>

      <h2>Switch làm gì với mỗi frame</h2>
      <table>
        <thead>
          <tr>
            <th>Tình huống</th>
            <th>Hành động</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Mọi frame</td>
            <td>Học: MAC nguồn → cổng vào, đặt tuổi = 0</td>
          </tr>
          <tr>
            <td>MAC đích = ff:ff:ff:ff:ff:ff</td>
            <td>Flood ra mọi cổng trừ cổng vào</td>
          </tr>
          <tr>
            <td>MAC đích chưa có trong bảng</td>
            <td>Flood (unknown unicast flooding)</td>
          </tr>
          <tr>
            <td>MAC đích đã biết, khác cổng vào</td>
            <td>Gửi ra đúng một cổng</td>
          </tr>
          <tr>
            <td>MAC đích đã biết, cùng cổng vào</td>
            <td>Bỏ (filter)</td>
          </tr>
        </tbody>
      </table>

      <h2>ARP: hỏi to, trả lời nhỏ</h2>
      <ol>
        <li>Tra ARP cache. Có thì dùng luôn.</li>
        <li>Không có: giữ gói lại, gửi <b>ARP request</b> broadcast "who-has IP? tell IP-của-tôi".</li>
        <li>Máy giữ IP đó ghi nhớ người hỏi, gửi <b>ARP reply</b> unicast "IP is-at MAC".</li>
        <li>Người hỏi ghi vào cache, gửi các gói đang chờ.</li>
      </ol>
      <p>
        ARP chỉ hỏi trong LAN. Muốn gửi ra Internet, máy hỏi MAC của <b>default gateway</b>, không bao giờ hỏi MAC của 8.8.8.8.
      </p>

      <h2>Bên trong một bản tin ARP</h2>
      <table>
        <thead>
          <tr>
            <th>Trường</th>
            <th>Giá trị trong request ở bài</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>EtherType (header Ethernet)</td>
            <td>0x0806 = ARP (IPv4 là 0x0800)</td>
          </tr>
          <tr>
            <td>hardware type / protocol type</td>
            <td>1 (Ethernet) / 0x0800 (IPv4)</td>
          </tr>
          <tr>
            <td>opcode</td>
            <td>1 = request, 2 = reply</td>
          </tr>
          <tr>
            <td>sender MAC / sender IP</td>
            <td>MAC và IP của người hỏi</td>
          </tr>
          <tr>
            <td>target MAC / target IP</td>
            <td>00:00:00:00:00:00 (chưa biết) / IP cần hỏi</td>
          </tr>
        </tbody>
      </table>
      <p>
        Phần ARP dài 28 byte, nằm thẳng trong frame Ethernet (không có header IP). Frame quá ngắn nên được đệm thêm cho đủ 60 byte tối
        thiểu. ARP chỉ có ở IPv4; IPv6 dùng <b>NDP</b> (Neighbor Solicitation/Advertisement qua ICMPv6, gửi multicast thay vì broadcast).
      </p>

      <h2>Trạng thái trong ARP cache của Linux</h2>
      <table>
        <thead>
          <tr>
            <th>Trạng thái (ip neigh)</th>
            <th>Nghĩa</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>INCOMPLETE</td>
            <td>Đã gửi request, đang chờ reply (gói chờ nằm trong hàng đợi nhỏ)</td>
          </tr>
          <tr>
            <td>REACHABLE</td>
            <td>Vừa được xác nhận, dùng thoải mái (~30 giây)</td>
          </tr>
          <tr>
            <td>STALE</td>
            <td>Hết hạn xác nhận; vẫn dùng, nhưng sẽ kiểm tra lại (DELAY → PROBE bằng ARP unicast)</td>
          </tr>
          <tr>
            <td>FAILED</td>
            <td>Hỏi 3 lần không ai trả lời: gói bị bỏ, ứng dụng nhận lỗi "No route to host"</td>
          </tr>
          <tr>
            <td>PERMANENT</td>
            <td>Dòng tĩnh do admin thêm (ip neigh add …)</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi và hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"Switch đọc IP."</b> Switch thường (L2) chỉ đọc MAC. Router mới đọc IP.
        </li>
        <li>
          <b>ARP spoofing</b>: ARP không xác thực gì cả. Một máy xấu có thể gửi reply giả "IP của gateway là MAC của tôi" và chen vào giữa
          đường (man-in-the-middle). Switch doanh nghiệp có tính năng Dynamic ARP Inspection để chặn.
        </li>
        <li>
          <b>Đổi IP mà máy khác vẫn gửi nhầm</b>: do ARP cache cũ. Máy thường gửi <i>gratuitous ARP</i> (tự thông báo IP → MAC của mình)
          khi vừa lên mạng hoặc khi một IP ảo (VIP) chuyển sang máy khác, như trong keepalived/VRRP.
        </li>
        <li>
          <b>Vòng lặp switch</b>: nối hai switch bằng hai dây mà không có STP thì broadcast chạy vòng tròn mãi, cả mạng tê liệt
          (broadcast storm).
        </li>
        <li>
          <b>connect() báo "No route to host" (EHOSTUNREACH) dù bảng route đúng</b>: thường là ARP thất bại, máy đích cùng subnet đang
          tắt hoặc sai IP. Xem <code>ip neigh</code>: dòng đó ở trạng thái <code>FAILED</code>/<code>INCOMPLETE</code>.
        </li>
        <li>
          <b>Trên cloud không có broadcast thật</b>: trong VPC của AWS/GCP, ARP được hypervisor trả lời thay, nên gratuitous ARP để
          chuyển VIP kiểu keepalived thường không hoạt động; phải dùng API của cloud (gán lại Elastic IP, secondary IP).
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`ip neigh                      # ARP cache trên Linux (REACHABLE, STALE...)
arp -a                        # Windows / macOS
sudo ip neigh flush all       # xoá cache rồi ping lại để thấy ARP mới
sudo tcpdump -n -e -i eth0 arp
# 12:00:01.101 a4:5e:60:00:00:aa > ff:ff:ff:ff:ff:ff, ethertype ARP (0x0806), length 42:
#     Request who-has 192.168.1.11 tell 192.168.1.10, length 28
# 12:00:01.102 a4:5e:60:00:00:bb > a4:5e:60:00:00:aa, ethertype ARP (0x0806), length 42:
#     Reply 192.168.1.11 is-at a4:5e:60:00:00:bb, length 28
arping -I eth0 192.168.1.11   # hỏi ARP bằng tay: ai giữ IP này?
ip -s neigh show 192.168.1.1  # trạng thái + thời gian dòng của gateway`}</code>
      </pre>
      <p>
        Trên switch có quản lý: <code>show mac address-table</code>. Bài trước: <a href="#/lesson/lan-mac-ip">LAN, MAC & IP</a>. Bài
        sau: <a href="#/lesson/dhcp">DHCP</a>, cũng dựa vào broadcast trong LAN.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'switch-arp',
  section: 'net',
  order: 121,
  stage: 2,
  title: 'Switch & ARP: từ IP tìm ra MAC',
  short: 'Switch & ARP',
  level: 'Fresher',
  summary: 'Switch học MAC của từng cổng để chuyển frame đúng chỗ. ARP hỏi cả LAN để biết IP này ứng với MAC nào.',
  code: [
    { name: 'arp.c', lang: 'c', source: ARP_C, caption: 'Kernel gửi gói và xử lý ARP (giả mã)' },
    { name: 'switch', lang: 'go', source: '', variants: SWITCH, caption: 'Logic học MAC của một switch (giả mã)' },
  ],
  inputs: [
    {
      key: 'target',
      label: 'A gửi tới',
      type: 'select',
      options: [
        { value: 'B', label: 'Máy B 192.168.1.11 (cùng LAN)' },
        { value: 'gw', label: '8.8.8.8 (ngoài Internet, qua router)' },
      ],
    },
    { key: 'cache', label: 'ARP cache của A đã có sẵn MAC', type: 'toggle', hint: 'Bỏ qua ARP, nhưng switch vẫn chưa học MAC.' },
  ],
  defaults: { target: 'B', cache: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'hw', label: 'Switch / Ethernet / MAC' },
    { tone: 'kernel', label: 'ARP / ARP cache' },
    { tone: 'app', label: 'Máy trong LAN' },
    { tone: 'net', label: 'Router' },
  ],
};

export default lesson;
