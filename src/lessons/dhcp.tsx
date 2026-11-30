import type { CodeFile, Lesson, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Mover, Packet, Pill, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Pos = 'c' | 'sw' | 's' | 'p';
const AT: Record<Pos, [number, number]> = { c: [333, 142], sw: [475, 192], s: [620, 142], p: [475, 298] };

interface Pkt {
  key: string;
  at: Pos;
  layers: PacketLayer[];
  hidden?: boolean;
}

interface S {
  phase: number;
  cstate: string;
  config: [string, string][];
  cfgHl: number[];
  pool: [string, string, string][];
  poolHl: number[];
  other: string;
  otherTone: 'muted' | 'danger' | 'ok';
  pkts: Pkt[];
  active: string[];
  msg: null | { title: string; rows: [string, string][]; hl: number[] };
  time: number | null;
}

const MAC = '3c:22:fb:7a:10:05';
const XID = '0x3903f326';
const BC = 'ff:ff:ff:ff:ff:ff';
const NEW_IP = '192.168.1.102';
const ROGUE_IP = '192.168.1.201';

const CLIENT: CodeFile['variants'] = {
  go: {
    file: 'dhcp_client.go',
    source: `// dhcp_client.go: máy trạng thái DHCP phía client (rút gọn)
func dhcpClient(nic *Nic) error { «xid»
	xid := rand.Uint32() // mã giao dịch «xid»
	sendBroadcast(Discover, xid, nic.MAC) // INIT → SELECTING «discover»
	offer, ok := waitFirst(Offer, xid, 4*time.Second) // lấy offer đến trước «offer»
	if !ok { «retry»
		return retryThenLinkLocal(nic) // 169.254.x.x «linklocal»
	}
	sendBroadcast(Request, xid, offer.YIAddr, «request»
		offer.ServerID) // REQUESTING «request»
	ack := wait(AckOrNak, xid) «ack»
	if ack.Type == Nak { «ack»
		return dhcpClient(nic) // làm lại từ đầu «ack»
	}
	nic.Configure(ack.YIAddr, ack.SubnetMask, «configure»
		ack.Router, ack.DNS) // BOUND «configure»
	time.Sleep(ack.Lease / 2) // T1 = 50% lease «t1»
	return sendUnicast(ack.ServerID, Request, ack.YIAddr) // RENEWING (ciaddr) «renew»
}
`,
  },
  node: {
    file: 'dhcpClient.ts',
    source: `// dhcpClient.ts: máy trạng thái DHCP phía client (rút gọn)
async function dhcpClient(nic: Nic): Promise<void> { «xid»
  const xid = randomInt(2 ** 32); // mã giao dịch «xid»
  await sendBroadcast("DISCOVER", xid, { chaddr: nic.mac }); // INIT → SELECTING «discover»
  const offer = await waitFirst("OFFER", xid, 4_000); // lấy offer đến trước «offer»
  if (!offer) { «retry»
    return retryThenLinkLocal(nic); // 169.254.x.x «linklocal»
  }
  await sendBroadcast("REQUEST", xid, { requestedIp: offer.yiaddr, «request»
    serverId: offer.serverId }); // REQUESTING «request»
  const ack = await wait(["ACK", "NAK"], xid); «ack»
  if (ack.type === "NAK") { «ack»
    return dhcpClient(nic); // làm lại từ đầu «ack»
  }
  nic.configure({ ip: ack.yiaddr, mask: ack.subnetMask, «configure»
    gateway: ack.router, dns: ack.dns }); // BOUND «configure»
  await sleep(ack.leaseSec * 1000 * 0.5); // T1 = 50% lease «t1»
  await sendUnicast(ack.serverId, "REQUEST", { ciaddr: ack.yiaddr }); // RENEWING «renew»
}
`,
  },
  java: {
    file: 'DhcpClient.java',
    source: `// DhcpClient.java: máy trạng thái DHCP phía client (rút gọn)
void dhcpClient(Nic nic) throws Exception { «xid»
  int xid = random.nextInt(); // mã giao dịch «xid»
  sendBroadcast(DISCOVER, xid, nic.mac()); // INIT → SELECTING «discover»
  Optional<Offer> offer = waitFirst(OFFER, xid, Duration.ofSeconds(4)); // offer đến trước «offer»
  if (offer.isEmpty()) { «retry»
    retryThenLinkLocal(nic); return; // 169.254.x.x «linklocal»
  }
  sendBroadcast(REQUEST, xid, offer.get().yiaddr(), «request»
      offer.get().serverId()); // REQUESTING «request»
  Reply ack = waitAckOrNak(xid); «ack»
  if (ack.type() == NAK) { «ack»
    dhcpClient(nic); return; // làm lại từ đầu «ack»
  }
  nic.configure(ack.yiaddr(), ack.subnetMask(), «configure»
      ack.router(), ack.dns()); // BOUND «configure»
  Thread.sleep(ack.lease().dividedBy(2)); // T1 = 50% lease «t1»
  sendUnicast(ack.serverId(), REQUEST, ack.yiaddr()); // RENEWING (ciaddr) «renew»
}
`,
  },
  csharp: {
    file: 'DhcpClient.cs',
    source: `// DhcpClient.cs: máy trạng thái DHCP phía client (rút gọn)
async Task DhcpClient(Nic nic) «xid»
{
    uint xid = (uint)Random.Shared.NextInt64(1L << 32); // mã giao dịch «xid»
    await SendBroadcast(Msg.Discover, xid, chaddr: nic.Mac); // INIT → SELECTING «discover»
    var offer = await WaitFirst(Msg.Offer, xid, TimeSpan.FromSeconds(4)); // offer đến trước «offer»
    if (offer is null) «retry»
    {
        await RetryThenLinkLocal(nic); return; // 169.254.x.x «linklocal»
    }
    await SendBroadcast(Msg.Request, xid, requestedIp: offer.YiAddr, «request»
        serverId: offer.ServerId); // REQUESTING «request»
    var ack = await WaitAckOrNak(xid); «ack»
    if (ack.Type == Msg.Nak) { await DhcpClient(nic); return; } // làm lại từ đầu «ack»
    nic.Configure(ack.YiAddr, ack.SubnetMask, «configure»
        ack.Router, ack.Dns); // BOUND «configure»
    await Task.Delay(ack.Lease / 2); // T1 = 50% lease «t1»
    await SendUnicast(ack.ServerId, Msg.Request, ciaddr: ack.YiAddr); // RENEWING «renew»
}
`,
  },
  rust: {
    file: 'dhcp_client.rs',
    source: `// dhcp_client.rs: máy trạng thái DHCP phía client (rút gọn, tokio)
async fn dhcp_client(nic: &mut Nic) -> io::Result<()> { «xid»
    loop {
        let xid: u32 = rand::random(); // mã giao dịch «xid»
        send_broadcast(Msg::Discover, xid, nic.mac).await?; // INIT → SELECTING «discover»
        let Some(offer) = wait_first(Msg::Offer, xid, Duration::from_secs(4)).await else { «offer,retry»
            return retry_then_link_local(nic).await; // 169.254.x.x «linklocal»
        };
        send_broadcast_request(xid, offer.yiaddr, «request»
            offer.server_id).await?; // REQUESTING «request»
        let ack = wait_ack_or_nak(xid).await?; «ack»
        if ack.kind == Msg::Nak { «ack»
            continue; // làm lại từ đầu «ack»
        }
        nic.configure(ack.yiaddr, ack.subnet_mask, «configure»
            ack.router, &ack.dns)?; // BOUND «configure»
        tokio::time::sleep(ack.lease / 2).await; // T1 = 50% lease «t1»
        return send_unicast(ack.server_id, Msg::Request, ack.yiaddr).await; // RENEWING «renew»
    }
}
`,
  },
};

const DHCPD_CONF = `# /etc/dhcp/dhcpd.conf trên router nhà (ISC dhcpd)
subnet 192.168.1.0 netmask 255.255.255.0 {
  range 192.168.1.100 192.168.1.199;        # pool cấp động
  option subnet-mask 255.255.255.0;
  option routers 192.168.1.1;               # default gateway
  option domain-name-servers 192.168.1.1, 8.8.8.8;
  default-lease-time 86400;                 # 24 giờ
  max-lease-time 172800;
}
`;

const EMPTY_CFG: [string, string][] = [
  ['IP', '0.0.0.0 (chưa có)'],
  ['Mask', '—'],
  ['Gateway', '—'],
  ['DNS', '—'],
  ['Lease', '—'],
];

const L = (name: string, server: boolean): PacketLayer[] => [
  { text: 'UDP', tone: 'kernel' },
  { text: name, tone: server ? 'net' : 'app' },
];

function build(inputs: Record<string, unknown>) {
  const scenario = String(inputs.scenario ?? 'normal');
  const renew = Boolean(inputs.renew) && scenario !== 'full';
  const rogue = scenario === 'rogue';
  const full = scenario === 'full';

  const r = recorder<S>({
    phase: -1,
    cstate: 'INIT',
    config: EMPTY_CFG,
    cfgHl: [],
    pool: full
      ? [
          ['.100', 'điện thoại', 'BOUND'],
          ['.101', 'smart TV', 'BOUND'],
          ['.102', 'camera', 'BOUND'],
          ['…', '97 máy khác', 'BOUND'],
        ]
      : [
          ['.100', 'điện thoại', 'BOUND'],
          ['.101', 'smart TV', 'BOUND'],
          ['.102', '—', 'trống'],
        ],
    poolHl: [],
    other: rogue ? 'chờ' : '',
    otherTone: 'muted',
    pkts: [],
    active: [],
    msg: null,
    time: null,
  });
  const s = r.state;

  r.step({
    title: 'Laptop vừa vào mạng: có MAC, chưa có IP',
    note: (
      <>
        <p>
          Bạn mở laptop và kết nối Wi-Fi. Card mạng có sẵn MAC <code>{MAC}</code>, nhưng máy <b>chưa có IP</b>, chưa biết subnet mask,
          gateway hay DNS server. Không có những thứ đó, nó không thể gửi một gói IP bình thường nào.
        </p>
        <p>
          Tự chọn bừa một IP thì sao? Có thể trùng máy khác, sai subnet. Cần ai đó <b>quản lý</b> việc cấp phát: đó là{' '}
          <b>DHCP server</b>, thường nằm sẵn trong router nhà.
          {rogue && ' Nhưng hôm nay trong LAN còn có một máy lạ cũng đang chạy DHCP server.'}
        </p>
      </>
    ),
    code: 'dhcp-client:@xid',
    log: log.os(`wlan0 up · MAC ${MAC} · no IP`),
  });

  r.step(
    {
      title: '① DISCOVER: "có DHCP server nào không?"',
      note: (
        <>
          <p>
            Máy không biết server ở đâu, nên gửi <b>broadcast</b>: MAC đích <code>{BC}</code>, IP đích <code>255.255.255.255</code>. IP
            nguồn là <code>0.0.0.0</code> vì chưa có IP. Gói đi bằng <b>UDP</b>, cổng nguồn 68 (client) → cổng đích 67 (server).
          </p>
          <p>
            Trong gói có <code>xid</code> (số ngẫu nhiên để ghép câu hỏi với câu trả lời) và <code>chaddr</code> = MAC của bạn, để server
            biết đang nói chuyện với ai.
          </p>
        </>
      ),
      code: 'dhcp-client:@discover',
      log: log.net('DHCPDISCOVER 0.0.0.0:68 → 255.255.255.255:67'),
    },
    () => {
      s.phase = 0;
      s.cstate = 'SELECTING';
      s.active = ['c'];
      s.pkts = [
        { key: 'd1', at: 'c', layers: L('DISCOVER', false) },
        { key: 'd2', at: 'c', layers: L('DISCOVER', false), hidden: true },
      ];
      s.msg = {
        title: 'DHCP DISCOVER (client → mọi người)',
        rows: [
          ['MAC đích', BC],
          ['IP nguồn → đích', '0.0.0.0 → 255.255.255.255'],
          ['UDP', '68 → 67'],
          ['xid', XID],
          ['chaddr', MAC],
          ['option 53', 'DHCPDISCOVER'],
        ],
        hl: [0, 1],
      };
    },
  );
  r.step(
    {
      title: 'Switch phát broadcast tới mọi cổng',
      note: (
        <p>
          Frame broadcast được switch/Wi-Fi AP nhân bản ra mọi cổng (bài <a href="#/lesson/switch-arp">Switch & ARP</a>). Router và{' '}
          {rogue ? 'máy lạ' : 'máy in'} đều nhận được. Broadcast không đi ra khỏi LAN, nên DHCP server phải nằm <b>trong cùng LAN</b> (hoặc
          router phải bật DHCP relay).
        </p>
      ),
      log: log.net('switch: broadcast → mọi cổng'),
    },
    () => {
      s.active = ['sw'];
      s.pkts = s.pkts.map((p) => ({ ...p, at: 'sw' }));
    },
  );
  r.step(
    {
      title: rogue ? 'Cả hai DHCP server đều nghe thấy' : 'Máy in bỏ qua, DHCP server lắng nghe',
      note: rogue ? (
        <p>
          Router nhà có tiến trình DHCP server mở UDP cổng 67. Máy lạ <b>cũng vậy</b>. Giao thức DHCP không có cách nào để client biết
          server nào là "chính chủ": ai trả lời cũng được tin.
        </p>
      ) : (
        <p>
          Máy in nhận frame nhưng không có tiến trình nào nghe UDP cổng 67, nên kernel của nó bỏ gói. Router nhà có tiến trình DHCP
          server đang <code>bind</code> cổng 67: nó nhận được Discover.
        </p>
      ),
      log: rogue ? log.warn('2 server nhận DISCOVER') : [log.os('máy in: không ai nghe :67 → bỏ'), log.ok('router: dhcpd nhận DISCOVER')],
    },
    () => {
      s.active = ['s', 'p'];
      s.pkts = [
        { key: 'd1', at: 's', layers: L('DISCOVER', false) },
        { key: 'd2', at: 'p', layers: L('DISCOVER', false) },
      ];
      if (!rogue) s.other = 'bỏ qua';
    },
  );

  if (full) {
    r.step(
      {
        title: 'Pool đã hết IP: server im lặng',
        note: (
          <>
            <p>
              Server tìm trong pool <code>.100–.199</code>: cả 100 địa chỉ đều đang được thuê (<b>BOUND</b>). Không còn gì để đề nghị, server{' '}
              <b>không gửi Offer</b>. Từ phía laptop, chuyện này trông giống hệt "không có server nào".
            </p>
            <p className="muted">Hay gặp ở quán cà phê đông người, hoặc khi lease quá dài khiến IP của khách đã về vẫn bị giữ.</p>
          </>
        ),
        code: 'dhcpd.conf:3,7',
        log: log.warn('dhcpd: no free leases on subnet 192.168.1.0'),
      },
      () => {
        s.active = ['s'];
        s.poolHl = [0, 1, 2, 3];
        s.pkts = s.pkts.map((p) => ({ ...p, hidden: true }));
      },
    );
    r.step(
      {
        title: 'Client chờ rồi gửi lại, khoảng chờ tăng dần',
        note: (
          <p>
            Hết 4 giây không có Offer, client gửi lại Discover, rồi chờ 8 giây, 16 giây… tối đa 64 giây, mỗi lần lệch ngẫu nhiên ±1 giây
            (exponential backoff, RFC 2131: để hàng trăm máy mất mạng cùng lúc không đồng loạt làm ngập mạng). Vẫn im lặng.
          </p>
        ),
        code: 'dhcp-client:@offer,@retry',
        log: [log.net('DHCPDISCOVER interval 4'), log.net('DHCPDISCOVER interval 8'), log.net('DHCPDISCOVER interval 16')],
      },
      () => {
        s.active = ['c'];
        s.poolHl = [];
        s.pkts = [{ key: 'd1', at: 'c', layers: L('DISCOVER ×3', false) }];
      },
    );
    r.step(
      {
        title: 'Bỏ cuộc: tự đặt IP 169.254.x.x',
        note: (
          <>
            <p>
              Sau một lúc (vài giây tới một phút tuỳ hệ điều hành), Windows và macOS tự gán một địa chỉ <b>link-local</b> trong dải{' '}
              <code>169.254.0.0/16</code> (Windows gọi là APIPA), dùng ARP để chắc không trùng ai. Linux server thường không làm vậy:
              card mạng đơn giản là không có IPv4. Máy chỉ nói chuyện được với máy khác cũng đang ở 169.254, không có gateway, không có DNS, <b>không ra được
              Internet</b>.
            </p>
            <p>
              Mẹo debug: thấy IP <code>169.254.x.x</code> ⇒ DHCP thất bại. Hãy kiểm tra dây, Wi-Fi, hoặc DHCP server.
            </p>
          </>
        ),
        code: 'dhcp-client:@linklocal',
        log: log.warn('No DHCPOFFERS received → link-local 169.254.37.120'),
      },
      () => {
        s.cstate = 'LINK-LOCAL';
        s.pkts = [{ key: 'd1', at: 'c', layers: L('DISCOVER ×3', false), hidden: true }];
        s.config = [
          ['IP', '169.254.37.120'],
          ['Mask', '255.255.0.0'],
          ['Gateway', '— (không có)'],
          ['DNS', '— (không có)'],
          ['Lease', '—'],
        ];
        s.cfgHl = [0, 2, 3];
      },
    );
  } else {
    r.step(
      {
        title: 'Server chọn một IP trống và giữ chỗ',
        note: (
          <>
            <p>
              Router tìm trong pool <code>192.168.1.100–199</code> (cấu hình <code>range</code>) một địa chỉ chưa ai thuê: <code>.102</code>.
              Nó đánh dấu "đang đề nghị" để không đưa trùng cho máy khác trong lúc chờ.
            </p>
            {rogue && (
              <p>
                Máy lạ cũng làm vậy với pool riêng của nó và giữ <code>{ROGUE_IP}</code>.
              </p>
            )}
            <p className="muted">Nhiều server còn ping thử IP đó trước để chắc chắn không ai đang tự đặt tay trùng.</p>
          </>
        ),
        code: 'dhcpd.conf:2-3',
        log: log.os(`dhcpd: chọn ${NEW_IP} cho ${MAC}`),
      },
      () => {
        s.active = rogue ? ['s', 'p'] : ['s'];
        s.pool[2] = ['.102', 'laptop', 'OFFERED'];
        s.poolHl = [2];
        s.pkts = s.pkts.map((p) => ({ ...p, hidden: true }));
        if (rogue) {
          s.other = `giữ ${ROGUE_IP}`;
          s.otherTone = 'danger';
        }
      },
    );

    const offerRows = (ip: string, srv: string, gw: string, dns: string): [string, string][] => [
      ['yiaddr (IP cho bạn)', ip],
      ['option 54 server id', srv],
      ['option 1 subnet mask', '255.255.255.0'],
      ['option 3 router', gw],
      ['option 6 DNS', dns],
      ['option 51 lease', '86400 s (24 giờ)'],
    ];
    if (rogue) {
      r.step(
        {
          title: '② OFFER từ máy lạ tới trước',
          note: (
            <>
              <p>
                Cả hai server gửi <b>Offer</b>. Máy lạ ở gần và nhanh hơn, nên Offer của nó tới trước: IP <code>{ROGUE_IP}</code>,
                gateway và DNS là <b>chính máy lạ</b> <code>192.168.1.2</code>.
              </p>
              <p>Client theo thói quen nhận Offer <b>đến trước</b>. Nó không có cách nào phân biệt thật giả.</p>
            </>
          ),
          code: 'dhcp-client:@offer',
          log: [log.warn(`DHCPOFFER of ${ROGUE_IP} from 192.168.1.2`), log.net(`DHCPOFFER of ${NEW_IP} from 192.168.1.1 (tới sau)`)],
        },
        () => {
          s.phase = 1;
          s.active = ['c'];
          s.pkts = [
            { key: 'o2', at: 'c', layers: L('OFFER (lạ)', true) },
            { key: 'o1', at: 'sw', layers: L('OFFER', true) },
          ];
          s.msg = { title: 'DHCP OFFER (máy lạ → client)', rows: offerRows(ROGUE_IP, '192.168.1.2', '192.168.1.2', '192.168.1.2'), hl: [0, 3, 4] };
        },
      );
    } else {
      r.step(
        {
          title: `② OFFER: "tôi đề nghị ${NEW_IP}"`,
          note: (
            <>
              <p>
                Server gửi <b>Offer</b> kèm toàn bộ cấu hình: IP đề nghị (<code>yiaddr</code>), subnet mask, gateway (option{' '}
                <code>router</code>), DNS server và thời hạn thuê. Client chưa có IP nên Offer thường cũng được gửi broadcast (hoặc unicast
                tới MAC), và client nhận ra Offer của mình nhờ <code>xid</code> và <code>chaddr</code>.
              </p>
            </>
          ),
          code: 'dhcpd.conf:4-7',
          log: log.net(`DHCPOFFER of ${NEW_IP} from 192.168.1.1`),
        },
        () => {
          s.phase = 1;
          s.active = ['c'];
          s.pkts = [{ key: 'o1', at: 'c', layers: L('OFFER', true) }];
          s.msg = { title: 'DHCP OFFER (server → client)', rows: offerRows(NEW_IP, '192.168.1.1', '192.168.1.1', '192.168.1.1, 8.8.8.8'), hl: [0] };
        },
      );
    }
    const chosen = rogue ? ROGUE_IP : NEW_IP;
    const chosenSrv = rogue ? '192.168.1.2' : '192.168.1.1';
    r.step(
      {
        title: 'Client nhận Offer: đúng xid, đúng MAC',
        note: (
          <p>
            Trong LAN có thể có nhiều máy cùng đang xin IP. Client so <code>xid</code> trong Offer với số ngẫu nhiên nó đã gửi (
            <code>{XID}</code>) và <code>chaddr</code> với MAC của mình: khớp, vậy Offer này dành cho nó. Client <b>chưa</b> dùng IP ngay;
            đây mới là lời đề nghị.
          </p>
        ),
        code: 'dhcp-client:@offer',
        log: log.os(`offer xid=${XID} khớp → chọn ${chosen}`),
      },
      () => {
        s.msg = {
          title: 'Client kiểm tra Offer',
          rows: [
            ['xid đã gửi', XID],
            ['xid trong Offer', XID],
            ['chaddr', `${MAC} (là tôi)`],
            ['IP đề nghị', chosen],
          ],
          hl: [0, 1, 2],
        };
      },
    );
    r.step(
      {
        title: '③ REQUEST: vẫn là broadcast!',
        note: (
          <>
            <p>
              Client gửi <b>Request</b> xin chính thức <code>{chosen}</code>, ghi rõ <b>server id</b> <code>{chosenSrv}</code> là server nó
              chọn. Vẫn gửi broadcast, dù đã biết server, vì client vẫn chưa được phép dùng IP, và để <b>mọi server</b> cùng nghe thấy lựa
              chọn.
            </p>
            {rogue ? (
              <p>
                Router nhà nghe Request, thấy server id không phải mình, nên <b>huỷ</b> giữ chỗ <code>.102</code>.
              </p>
            ) : (
              <p className="muted">Nếu có nhiều server cùng Offer, những server không được chọn sẽ biết để thu hồi IP đã giữ.</p>
            )}
          </>
        ),
        code: 'dhcp-client:@request',
        log: log.net(`DHCPREQUEST for ${chosen} (server ${chosenSrv}) → 255.255.255.255`),
      },
      () => {
        s.phase = 2;
        s.cstate = 'REQUESTING';
        s.active = ['sw'];
        s.pkts = [
          { key: 'o2', at: 'c', layers: L('OFFER (lạ)', true), hidden: true },
          { key: 'o1', at: 'c', layers: L('OFFER', true), hidden: true },
          { key: 'rq', at: 'sw', layers: L('REQUEST', false) },
        ];
        s.msg = {
          title: 'DHCP REQUEST (client → mọi người)',
          rows: [
            ['IP nguồn → đích', '0.0.0.0 → 255.255.255.255'],
            ['xid', XID],
            ['option 50 requested IP', chosen],
            ['option 54 server id', chosenSrv],
            ['option 55 xin thêm', 'mask, router, DNS'],
          ],
          hl: [2, 3],
        };
        if (rogue) {
          s.pool[2] = ['.102', '—', 'trống'];
          s.poolHl = [2];
        }
      },
    );
    r.step(
      {
        title: '④ ACK: hợp đồng thuê được ký',
        note: rogue ? (
          <p>
            Máy lạ trả <b>ACK</b>. Từ giờ, máy lạ ghi nhận laptop thuê <code>{ROGUE_IP}</code>. Mọi thứ trông hoàn toàn bình thường với người
            dùng.
          </p>
        ) : (
          <p>
            Server ghi vào bảng lease: <code>.102</code> → MAC <code>{MAC}</code>, hết hạn sau 24 giờ, rồi gửi <b>ACK</b> xác nhận. Nếu vì
            lý do nào đó IP không còn hợp lệ (ví dụ vừa cấp cho máy khác), server gửi <b>NAK</b> và client làm lại từ đầu.
          </p>
        ),
        code: 'dhcp-client:@ack',
        log: log.ok(`DHCPACK of ${chosen} from ${chosenSrv}`),
      },
      () => {
        s.phase = 3;
        s.active = ['c'];
        s.pkts = [{ key: 'rq', at: 'c', layers: L('ACK', true) }];
        if (rogue) {
          s.other = `cấp ${ROGUE_IP}`;
          s.poolHl = [];
        } else {
          s.pool[2] = ['.102', 'laptop', 'BOUND 24h'];
          s.poolHl = [2];
        }
        s.msg = {
          title: `DHCP ACK (${rogue ? 'máy lạ' : 'server'} → client)`,
          rows: [
            ['yiaddr', chosen],
            ['option 51 lease', '86400 s'],
            ['option 58 T1 (renew)', '43200 s (12 giờ)'],
            ['option 59 T2 (rebind)', '75600 s (21 giờ)'],
          ],
          hl: [0, 1],
        };
      },
    );
    r.step(
      {
        title: 'ARP probe: có ai đang dùng IP này không?',
        note: (
          <p>
            Trước khi nhận IP, client gửi một <a href="#/lesson/switch-arp">ARP</a> request hỏi "ai giữ <code>{chosen}</code>?" với IP nguồn
            0.0.0.0. Nếu có máy trả lời (ví dụ ai đó tự đặt tay IP này), client gửi <b>DHCPDECLINE</b> và xin lại từ đầu. Không ai trả lời:
            an toàn để dùng.
          </p>
        ),
        log: log.os(`ARP probe who-has ${chosen}: không ai trả lời`),
      },
      () => {
        s.pkts = [{ key: 'rq', at: 'sw', layers: [{ text: 'ETH→all', tone: 'hw' }, { text: 'ARP ?', tone: 'kernel' }] }];
        s.active = ['sw'];
        s.msg = {
          title: 'ARP probe (client → mọi người)',
          rows: [
            ['MAC đích', BC],
            ['sender IP', '0.0.0.0'],
            ['target IP', chosen],
            ['kết quả', 'không ai trả lời → dùng được'],
          ],
          hl: [2, 3],
        };
      },
    );
    r.step(
      {
        title: 'Laptop tự cấu hình mạng',
        note: rogue ? (
          <>
            <p>
              Laptop cấu hình gateway và DNS là <code>192.168.1.2</code>, tức là <b>máy lạ</b>. Từ giờ mọi gói ra Internet và mọi câu hỏi
              DNS đều đi qua máy đó: nó có thể đọc trộm, hoặc trả IP giả cho <code>bank.vn</code>.
            </p>
            <p>
              Đây là tấn công <b>rogue DHCP</b>. Switch doanh nghiệp chống lại bằng <b>DHCP snooping</b>: chỉ cho phép Offer/Ack đi ra từ
              cổng nối server tin cậy. HTTPS vẫn bảo vệ nội dung, nhưng DNS giả vẫn gây hại.
            </p>
          </>
        ) : (
          <>
            <p>
              Client áp dụng cấu hình: gán IP cho card mạng, thêm <b>route mặc định</b> qua <code>192.168.1.1</code>, ghi DNS server vào{' '}
              <code>/etc/resolv.conf</code>. Trạng thái chuyển sang <b>BOUND</b>.
            </p>
            <p className="muted">
              Trên Linux dùng systemd-resolved, <code>/etc/resolv.conf</code> chỉ trỏ về <code>127.0.0.53</code>; DNS thật do DHCP cấp xem
              bằng <code>resolvectl status</code>.
            </p>
          </>
        ),
        code: 'dhcp-client:@configure',
        log: [log.os(`ip addr add ${chosen}/24 dev wlan0`), log.os(`ip route add default via ${chosenSrv}`)],
      },
      () => {
        s.cstate = 'BOUND';
        s.pkts = [{ key: 'rq', at: 'c', layers: L('ACK', true), hidden: true }];
        s.config = [
          ['IP', `${chosen}/24`],
          ['Mask', '255.255.255.0'],
          ['Gateway', chosenSrv],
          ['DNS', rogue ? '192.168.1.2' : '192.168.1.1, 8.8.8.8'],
          ['Lease', '24 giờ'],
        ];
        s.cfgHl = rogue ? [2, 3] : [0, 1, 2, 3, 4];
        s.time = 0;
        s.poolHl = [];
      },
    );
    r.step(
      {
        title: 'Lease: thuê có thời hạn, không phải mua',
        note: (
          <p>
            IP chỉ được <b>thuê</b> trong 24 giờ. Nếu laptop rời đi mà không báo, IP sẽ tự về pool khi hết hạn. Client không đợi tới phút
            chót: tới <b>T1</b> (50%) nó xin gia hạn với đúng server đã cấp; nếu server không trả lời, tới <b>T2</b> (87,5%) nó broadcast hỏi
            bất kỳ server nào.
          </p>
        ),
        code: 'dhcp-client:@t1',
        log: log.os('lease 24h · T1 12h · T2 21h'),
      },
      () => {
        s.cfgHl = [4];
        s.time = 1;
      },
    );
    if (renew) {
      r.step(
        {
          title: '12 giờ sau (T1): xin gia hạn bằng unicast',
          note: (
            <p>
              Tới T1, client gửi Request <b>unicast</b> thẳng tới <code>{chosenSrv}</code>, lần này dùng IP thật{' '}
              <code>{chosen}</code> làm nguồn (<code>ciaddr</code>). Không cần broadcast nữa vì nó đã có IP và biết server ở đâu. Kết nối
              đang mở không hề bị gián đoạn.
            </p>
          ),
          code: 'dhcp-client:@renew',
          log: log.net(`DHCPREQUEST ${chosen} → ${chosenSrv} (renew)`),
        },
        () => {
          s.cstate = 'RENEWING';
          s.time = 12;
          s.active = ['c'];
          s.pkts = [{ key: 'rn', at: 'c', layers: L('REQUEST', false) }];
          s.msg = {
            title: 'DHCP REQUEST (gia hạn, unicast)',
            rows: [
              ['IP nguồn → đích', `${chosen} → ${chosenSrv}`],
              ['ciaddr', chosen],
              ['xid', '0x7c1e02aa'],
            ],
            hl: [0, 1],
          };
        },
      );
      r.step(
        {
          title: 'ACK: lease được làm mới thêm 24 giờ',
          note: (
            <p>
              Server trả ACK, đồng hồ lease quay về 0. Máy nào bật liên tục sẽ giữ cùng một IP mãi, nhờ gia hạn đều đặn. Vì vậy IP từ DHCP
              trông "cố định" dù thực ra không phải.
            </p>
          ),
          log: log.ok(`DHCPACK ${chosen} · renewal in 43200 seconds`),
        },
        () => {
          s.cstate = 'BOUND';
          s.time = 0;
          s.active = [rogue ? 'p' : 's'];
          s.pkts = [{ key: 'rn', at: rogue ? 'p' : 's', layers: L('ACK', true) }];
          s.msg = {
            title: 'DHCP ACK (gia hạn)',
            rows: [
              ['yiaddr', chosen],
              ['option 51 lease', '86400 s'],
            ],
            hl: [1],
          };
        },
      );
    }
  }

  r.step(
    {
      title: full ? 'Tổng kết: không có DHCP thì không có mạng' : 'Tổng kết: DORA trong 4 gói tin',
      note: (
        <>
          <p>
            <b>D</b>iscover (broadcast hỏi) → <b>O</b>ffer (server đề nghị) → <b>R</b>equest (client chọn, vẫn broadcast) → <b>A</b>ck
            (xác nhận). Kết quả: IP, subnet mask, default gateway, DNS server và thời hạn thuê. Tất cả những gì bạn cần cho{' '}
            <a href="#/lesson/subnet">Subnet</a>, <a href="#/lesson/routing">Định tuyến</a> và <a href="#/lesson/dns">DNS</a>.
          </p>
          <p>
            Thử đổi <b>Tình huống</b>: có DHCP server lạ trong LAN, hoặc pool đã hết IP. Bật <b>Xem gia hạn lease</b> để thấy bước T1.
          </p>
        </>
      ),
      log: log.ok(full ? 'DHCP thất bại → 169.254.x.x' : 'DORA xong: BOUND'),
    },
    () => {
      s.active = [];
      s.pkts = s.pkts.map((p) => ({ ...p, hidden: true }));
      s.cfgHl = [];
      s.poolHl = [];
    },
  );
  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const DORA = ['Discover', 'Offer', 'Request', 'Ack'];

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const on = (id: string) => s.active.includes(id);
  const rogue = String(inputs.scenario ?? 'normal') === 'rogue';
  const pktAt = (p: Pos) => s.pkts.some((k) => !k.hidden && k.at === p);
  const stTone = s.cstate === 'BOUND' ? 'ok' : s.cstate === 'LINK-LOCAL' ? 'danger' : 'kernel';
  // Trục lease
  const tx0 = 560;
  const tw = 360;
  const tX = (h: number) => tx0 + (h / 24) * tw;
  return (
    <Stage label="DHCP">
      <Wire from={[266, 142]} to={[400, 142]} tone="hw" active={pktAt('c')} />
      <Wire from={[550, 142]} to={[690, 142]} tone="hw" active={pktAt('s')} />
      <Wire from={[475, 174]} to={[475, 210]} tone="hw" active={pktAt('p') || pktAt('sw')} />

      <Box x={16} y={24} w={250} h={268} title="Laptop của bạn" sub={`MAC ${MAC}`} tone="app" active={on('c')}>
        <Pill x={12} y={48} text={`trạng thái: ${s.cstate}`} tone={stTone} solid />
      </Box>
      <Html x={26} y={104} w={230} h={180}>
        <MiniTable title="Cấu hình mạng" tone="app" head={['Mục', 'Giá trị']} rows={s.config} highlight={s.cfgHl} />
      </Html>

      <Box x={400} y={110} w={150} h={64} title="Switch / Wi-Fi AP" tone="hw" active={on('sw')} />
      {rogue ? (
        <Box x={390} y={210} w={170} h={72} title="Máy lạ (DHCP!)" sub="192.168.1.2" tone="danger" active={on('p')}>
          {s.other && <Pill x={12} y={46} text={s.other} tone={s.otherTone} solid />}
        </Box>
      ) : (
        <Box x={390} y={210} w={170} h={72} title="Máy in" sub="192.168.1.50" tone="muted" active={on('p')}>
          {s.other && <Pill x={12} y={46} text={s.other} tone="muted" />}
        </Box>
      )}

      <Box x={690} y={24} w={254} h={268} title="Router nhà" sub="DHCP server · 192.168.1.1" tone="net" active={on('s')} />
      <Html x={700} y={74} w={234} h={210}>
        <MiniTable
          title="Pool 192.168.1.100–199"
          tone="net"
          head={['IP', 'Máy', 'Trạng thái']}
          rows={s.pool}
          highlight={s.poolHl}
        />
      </Html>

      {s.pkts.map((p) => (
        <Packet key={p.key} x={AT[p.at][0]} y={AT[p.at][1]} layers={p.layers} visible={!p.hidden} />
      ))}

      <Html x={16} y={310} w={500} h={226}>
        <MiniTable
          title={s.msg ? s.msg.title : 'Bản tin DHCP'}
          tone="kernel"
          head={['Trường', 'Giá trị']}
          rows={s.msg ? s.msg.rows : []}
          highlight={s.msg ? s.msg.hl : []}
          empty="(chưa gửi gì)"
        />
      </Html>

      <Box x={530} y={310} w={414} h={224} title="Tiến trình DORA & lease" tone="muted" />
      {DORA.map((d, i) => {
        const done = i < s.phase;
        const now = i === s.phase;
        return (
          <Pill
            key={d}
            x={548 + i * 98}
            y={356}
            text={`${i + 1}. ${d}`}
            tone={now ? 'app' : done ? 'ok' : 'muted'}
            solid={now}
          />
        );
      })}
      <g style={{ opacity: s.time === null ? 0.25 : 1, transition: 'opacity .4s' }}>
        <Label x={548} y={410} size={14}>
          Lease 24 giờ
        </Label>
        <rect x={tx0} y={430} width={tw} height={14} rx={7} style={{ fill: 'var(--panel-2)', stroke: 'var(--line-2)' }} />
        <rect x={tx0} y={430} width={tw / 2} height={14} rx={7} className="tone-ok" style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
        {[
          { h: 0, t: '0h' },
          { h: 12, t: 'T1 12h' },
          { h: 21, t: 'T2 21h' },
          { h: 24, t: '24h' },
        ].map((m) => (
          <g key={m.h}>
            <line x1={tX(m.h)} x2={tX(m.h)} y1={424} y2={450} style={{ stroke: 'var(--muted)', strokeWidth: 1.5 }} />
            <text x={tX(m.h)} y={468} textAnchor={m.h >= 21 ? 'end' : m.h === 0 ? 'start' : 'middle'} fontSize={13} style={{ fill: 'var(--muted)' }}>
              {m.t}
            </text>
          </g>
        ))}
        <Mover x={tX(s.time ?? 0)} y={0}>
          <path d="M0,428 L-6,416 L6,416 Z" style={{ fill: 'var(--c-danger)' }} />
        </Mover>
        <Label x={548} y={500} size={13} tone="muted">
          T1: gia hạn unicast với server cũ · T2: broadcast hỏi server bất kỳ
        </Label>
      </g>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần DHCP?</h2>
      <p>
        Mỗi máy cần ít nhất 4 thông số để dùng mạng: IP, subnet mask, default gateway, DNS server. Đặt tay cho từng máy thì chậm và dễ
        trùng. DHCP (Dynamic Host Configuration Protocol) để một server quản lý tập trung: máy mới vào mạng chỉ việc hỏi.
      </p>

      <h2>Bốn bước DORA</h2>
      <table>
        <thead>
          <tr>
            <th>Bước</th>
            <th>Ai gửi</th>
            <th>Gửi tới</th>
            <th>Nội dung chính</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Discover</td>
            <td>Client (0.0.0.0:68)</td>
            <td>255.255.255.255:67</td>
            <td>xid, MAC của client</td>
          </tr>
          <tr>
            <td>Offer</td>
            <td>Server (:67)</td>
            <td>Client (:68)</td>
            <td>IP đề nghị, mask, router, DNS, lease</td>
          </tr>
          <tr>
            <td>Request</td>
            <td>Client</td>
            <td>255.255.255.255 (broadcast)</td>
            <td>IP muốn lấy + server id đã chọn</td>
          </tr>
          <tr>
            <td>Ack</td>
            <td>Server</td>
            <td>Client</td>
            <td>Xác nhận, thời hạn lease, T1, T2</td>
          </tr>
        </tbody>
      </table>
      <p>
        Vì sao dùng broadcast? Vì client <b>chưa có IP</b> và <b>chưa biết server ở đâu</b>. Hệ quả: DHCP chỉ chạy trong một LAN
        (broadcast domain). Mạng lớn nhiều subnet dùng <b>DHCP relay</b> (ví dụ <code>ip helper-address</code> trên router Cisco): router
        nhận broadcast, ghi IP cổng của mình vào trường <code>giaddr</code> rồi gửi <b>unicast</b> tới server trung tâm. Nhờ{' '}
        <code>giaddr</code>, server biết client ở subnet nào để cấp IP từ đúng pool.
      </p>
      <p className="muted">
        Server gửi Offer/Ack broadcast hay unicast tuỳ cờ <i>broadcast</i> trong bản tin của client: client nào không nhận được gói unicast
        khi chưa có IP thì bật cờ này. Bản tin DHCP thực chất là định dạng BOOTP cũ, loại bản tin nằm ở option 53: 1 DISCOVER, 2 OFFER, 3
        REQUEST, 4 DECLINE, 5 ACK, 6 NAK, 7 RELEASE, 8 INFORM.
      </p>

      <h2>Trạng thái của client</h2>
      <table>
        <thead>
          <tr>
            <th>Trạng thái</th>
            <th>Chuyện gì đang xảy ra</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>INIT → SELECTING</td>
            <td>Gửi Discover, gom các Offer</td>
          </tr>
          <tr>
            <td>REQUESTING</td>
            <td>Đã chọn một Offer, gửi Request broadcast, chờ Ack/Nak</td>
          </tr>
          <tr>
            <td>BOUND</td>
            <td>Đang dùng IP, đếm giờ tới T1</td>
          </tr>
          <tr>
            <td>RENEWING (T1 = 50%)</td>
            <td>Request unicast tới đúng server đã cấp</td>
          </tr>
          <tr>
            <td>REBINDING (T2 = 87,5%)</td>
            <td>Server cũ im lặng: Request broadcast cho server bất kỳ</td>
          </tr>
          <tr>
            <td>INIT-REBOOT</td>
            <td>Máy khởi động lại, nhớ IP cũ: gửi thẳng Request xin lại IP đó (bỏ qua Discover/Offer)</td>
          </tr>
        </tbody>
      </table>
      <p>
        Hết hạn mà vẫn không gia hạn được: client phải bỏ IP và quay về INIT. Mọi kết nối TCP đang mở trên IP đó sẽ chết. Khi tắt máy đúng
        cách, client có thể gửi <b>DHCPRELEASE</b> để trả IP sớm.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>IP 169.254.x.x</b>: không nhận được Offer. Kiểm tra cáp, Wi-Fi, VLAN, hoặc server hết pool.
        </li>
        <li>
          <b>Hai DHCP server trong một LAN</b> (ví dụ cắm thêm một router Wi-Fi cũ mà quên tắt DHCP): máy nhận gateway sai, mạng chập chờn.
        </li>
        <li>
          <b>Server cần IP cố định</b>: đừng để DHCP cấp ngẫu nhiên. Dùng <i>DHCP reservation</i> (gắn MAC → IP) hoặc đặt tĩnh ngoài
          pool.
        </li>
        <li>
          <b>Đặt tay một IP nằm trong pool</b>: sớm muộn DHCP sẽ cấp trùng cho máy khác.
        </li>
      </ul>

      <h2>Liên hệ thực tế với backend</h2>
      <p>
        Trên cloud, mỗi VM nhận IP riêng trong VPC qua DHCP của nhà cung cấp. Trên AWS, DHCP option set mặc định trỏ DNS về{' '}
        <i>AmazonProvidedDNS</i>, tức địa chỉ thứ hai của VPC (ví dụ <code>10.0.0.2</code>; cũng gọi được qua{' '}
        <code>169.254.169.253</code>). IP của VM do cloud gán cố định suốt đời instance, DHCP chỉ là cách giao nó cho OS. Container Docker
        thì khác: Docker tự cấp IP trong bridge network mà không cần DHCP.
      </p>
      <pre>
        <code>{`ip -4 addr show wlan0           # "dynamic ... valid_lft 86123sec": IP từ DHCP, còn bao lâu
nmcli device show wlan0 | grep -i -e IP4 -e DHCP   # NetworkManager: IP, gateway, DNS nhận được
networkctl status eth0          # systemd-networkd (server)
sudo dhclient -v wlan0          # (nếu có dhclient) chạy DORA bằng tay, in từng bước
journalctl -u NetworkManager | grep -i dhcp
ipconfig /all                   # Windows: xem "Lease Obtained/Expires"
ipconfig /release && ipconfig /renew
sudo tcpdump -n -v -i wlan0 port 67 or port 68   # -v in cả option 53, 50, 54...`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'dhcp',
  section: 'net',
  order: 122,
  stage: 2,
  title: 'DHCP: máy nhận IP khi vừa cắm mạng',
  short: 'DHCP',
  level: 'Fresher',
  summary: 'Discover, Offer, Request, Ack: máy mới vào mạng xin IP, subnet mask, gateway và DNS server.',
  code: [
    { name: 'dhcp-client', lang: 'go', source: '', variants: CLIENT, caption: 'Phía client: máy trạng thái DHCP (rút gọn)' },
    { name: 'dhcpd.conf', lang: 'text', source: DHCPD_CONF, caption: 'Phía server: cấu hình pool và các option sẽ gửi cho client' },
  ],
  inputs: [
    {
      key: 'scenario',
      label: 'Tình huống',
      type: 'select',
      options: [
        { value: 'normal', label: 'Bình thường: 1 DHCP server' },
        { value: 'rogue', label: 'Có thêm một DHCP server lạ trong LAN' },
        { value: 'full', label: 'Pool đã hết IP' },
      ],
    },
    { key: 'renew', label: 'Xem gia hạn lease (T1)', type: 'toggle' },
  ],
  defaults: { scenario: 'normal', renew: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Client / bản tin của client' },
    { tone: 'net', label: 'DHCP server / bản tin của server' },
    { tone: 'kernel', label: 'UDP / trạng thái' },
    { tone: 'hw', label: 'Switch, Ethernet' },
  ],
};

export default lesson;
