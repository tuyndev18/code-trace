import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Pos = 'app' | 'stub' | 'rec' | 'root' | 'tld' | 'auth';
const AT: Record<Pos, [number, number]> = {
  app: [131, 292],
  stub: [296, 200],
  rec: [476, 412],
  root: [680, 74],
  tld: [680, 220],
  auth: [680, 366],
};

const RTT = { stub: 12, root: 25, tld: 30, auth: 45 };
const IP = '203.0.113.10';
const REC_IP = '192.0.2.53';

interface Pkt {
  key: string;
  at: Pos;
  layers: PacketLayer[];
  hidden?: boolean;
}

interface S {
  osCache: [string, string][];
  recCache: [string, string][];
  osHl: number[];
  recHl: number[];
  pkts: Pkt[];
  active: string[];
  ms: number;
  hops: { who: string; ms: number }[];
  app: { text: string; tone: Tone };
  reply: Partial<Record<'root' | 'tld' | 'auth', string>>;
  clock: string;
}

const RESOLVE: CodeFile['variants'] = {
  go: {
    file: 'resolve.go',
    source: `// resolve.go: code của bạn
package main

import (
	"fmt"
	"net"
)

func main() {
	// stub resolver: /etc/hosts, cache của OS, rồi nameserver trong resolv.conf «stub»
	addrs, err := net.LookupHost("shop.vn") // resolver thuần Go hoặc getaddrinfo() «lookup»
	if err != nil {
		panic(err)
	}
	fmt.Println("shop.vn =", addrs[0]) // 203.0.113.10 «result»
	conn, _ := net.Dial("tcp", net.JoinHostPort(addrs[0], "443")) «result»
	defer conn.Close()
}
`,
  },
  node: {
    file: 'resolve.ts',
    source: `// resolve.ts: code của bạn (Node.js)
import dns from "node:dns/promises";
import net from "node:net";

// getaddrinfo(): hỏi stub resolver của OS (/etc/hosts, cache, resolv.conf) «stub»
const { address } = await dns.lookup("shop.vn"); «lookup»
console.log("shop.vn =", address); // 203.0.113.10 «result»
const sock = net.connect(443, address); «result»
`,
  },
  java: {
    file: 'Resolve.java',
    source: `// Resolve.java: code của bạn
import java.net.InetAddress;
import java.net.Socket;

public class Resolve {
  public static void main(String[] args) throws Exception {
    // getaddrinfo() của OS (/etc/hosts, cache, resolv.conf); JVM còn cache riêng «stub»
    InetAddress addr = InetAddress.getByName("shop.vn"); «lookup»
    System.out.println("shop.vn = " + addr.getHostAddress()); // 203.0.113.10 «result»
    try (Socket sock = new Socket(addr, 443)) { «result»
      // ... gửi request
    }
  }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: code của bạn (.NET)
using System.Net;
using System.Net.Sockets;

// getaddrinfo(): hỏi stub resolver của OS (/etc/hosts, cache, resolv.conf) «stub»
IPAddress[] addrs = await Dns.GetHostAddressesAsync("shop.vn"); «lookup»
Console.WriteLine($"shop.vn = {addrs[0]}"); // 203.0.113.10 «result»
using var tcp = new TcpClient();
await tcp.ConnectAsync(addrs[0], 443); «result»
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: code của bạn (tokio)
use tokio::net::{lookup_host, TcpStream};

#[tokio::main]
async fn main() -> std::io::Result<()> {
    // getaddrinfo() trên thread blocking: /etc/hosts, cache, resolv.conf «stub»
    let addr = lookup_host("shop.vn:443").await?.next().unwrap(); «lookup»
    println!("shop.vn = {}", addr.ip()); // 203.0.113.10 «result»
    let _conn = TcpStream::connect(addr).await?; «result»
    Ok(())
}
`,
  },
};

const RECURSIVE: CodeFile['variants'] = {
  go: {
    file: 'resolver.go',
    source: `// resolver.go: recursive resolver làm gì (rút gọn, github.com/miekg/dns)
func resolve(name string, qtype uint16) ([]dns.RR, error) {
	if hit, ok := cache.Get(name, qtype); ok && !hit.Expired() { «cache,expired»
		return hit.Records, nil // cache còn hạn: trả ngay «hit»
	}
	server := closestKnownNS(name) // NS gần nhất đã cache, không có thì root «closest»
	for { «query»
		msg := new(dns.Msg).SetQuestion(dns.Fqdn(name), qtype)
		msg.RecursionDesired = false // hỏi kiểu "không đệ quy"
		resp, _, err := client.Exchange(msg, server+":53") // UDP :53 «query»
		if err != nil {
			return nil, err
		}
		cache.PutAll(resp) // mọi bản ghi đều kèm TTL «store»
		if len(resp.Answer) > 0 { «answer»
			return resp.Answer, nil // authoritative trả lời thật «answer,final»
		}
		server = referralNS(resp) // "tôi không biết, hỏi ông này" «referral»
	}
}
`,
  },
  node: {
    file: 'resolver.ts',
    source: `// resolver.ts: recursive resolver làm gì (rút gọn)
async function resolve(name: string, qtype: RRType): Promise<RR[]> {
  const hit = cache.get(name, qtype); «cache»
  if (hit && !hit.expired()) { «expired»
    return hit.records; // cache còn hạn: trả ngay «hit»
  }
  let server = closestKnownNs(name); // NS gần nhất đã cache, không có thì root «closest»
  while (true) { «query»
    const resp = await query(server, name, qtype, { rd: false }); // UDP :53, "không đệ quy" «query»
    cache.putAll(resp.records); // mọi bản ghi đều kèm TTL «store»
    if (resp.answer.length > 0) { «answer»
      return resp.answer; // authoritative trả lời thật «answer,final»
    }
    server = resp.referralNs; // "tôi không biết, hỏi ông này" «referral»
  }
}
`,
  },
  java: {
    file: 'Resolver.java',
    source: `// Resolver.java: recursive resolver làm gì (rút gọn, thư viện dnsjava)
List<Record> resolve(Name name, int qtype) throws IOException {
  CacheEntry hit = cache.get(name, qtype); «cache»
  if (hit != null && !hit.expired()) { «expired»
    return hit.records(); // cache còn hạn: trả ngay «hit»
  }
  InetAddress server = closestKnownNs(name); // NS gần nhất đã cache, không có thì root «closest»
  while (true) { «query»
    Message q = Message.newQuery(Record.newRecord(name, qtype, DClass.IN));
    q.getHeader().unsetFlag(Flags.RD); // hỏi kiểu "không đệ quy"
    Message resp = new SimpleResolver(server).send(q); // UDP :53 «query»
    cache.putAll(resp); // mọi bản ghi đều kèm TTL «store»
    if (!resp.getSection(Section.ANSWER).isEmpty()) { «answer»
      return resp.getSection(Section.ANSWER); // authoritative trả lời thật «answer,final»
    }
    server = referralNs(resp); // "tôi không biết, hỏi ông này" «referral»
  }
}
`,
  },
  csharp: {
    file: 'Resolver.cs',
    source: `// Resolver.cs: recursive resolver làm gì (rút gọn, thư viện DnsClient)
async Task<IReadOnlyList<DnsResourceRecord>> Resolve(string name, QueryType qtype)
{
    var hit = cache.Get(name, qtype); «cache»
    if (hit is not null && !hit.Expired) «expired»
        return hit.Records; // cache còn hạn: trả ngay «hit»
    IPAddress server = ClosestKnownNs(name); // NS gần nhất đã cache, không có thì root «closest»
    while (true) «query»
    {
        var client = new LookupClient(new LookupClientOptions(server) { Recursion = false, UseCache = false });
        var resp = await client.QueryAsync(name, qtype); // UDP :53, "không đệ quy" «query»
        cache.PutAll(resp.AllRecords); // mọi bản ghi đều kèm TTL «store»
        if (resp.Answers.Count > 0) «answer»
            return resp.Answers; // authoritative trả lời thật «answer,final»
        server = ReferralNs(resp); // "tôi không biết, hỏi ông này" «referral»
    }
}
`,
  },
  rust: {
    file: 'resolver.rs',
    source: `// resolver.rs: recursive resolver làm gì (rút gọn, hickory-proto)
async fn resolve(name: &Name, qtype: RecordType) -> io::Result<Vec<Record>> {
    if let Some(hit) = CACHE.get(name, qtype) { «cache»
        if !hit.expired() { «expired»
            return Ok(hit.records); // cache còn hạn: trả ngay «hit»
        }
    }
    let mut server = closest_known_ns(name); // NS gần nhất đã cache, không có thì root «closest»
    loop { «query»
        let resp = query(server, name, qtype, false).await?; // UDP :53, RD=0 «query»
        CACHE.put_all(&resp); // mọi bản ghi đều kèm TTL «store»
        if !resp.answers().is_empty() { «answer»
            return Ok(resp.answers().to_vec()); // authoritative trả lời thật «answer,final»
        }
        server = referral_ns(&resp); // "tôi không biết, hỏi ông này" «referral»
    }
}
`,
  },
};

const DIG = `$ dig +trace shop.vn A        # tự đi từ root giống recursive resolver
.                518400  IN NS  a.root-servers.net.
;; Received 239 bytes from 192.0.2.53#53 in 12 ms
vn.              172800  IN NS  a.dns-servers.vn.
;; Received 702 bytes from 198.41.0.4#53(a.root-servers.net) in 25 ms
shop.vn.         86400   IN NS  ns1.shop.vn.
;; Received 98 bytes from 198.51.100.30#53(a.dns-servers.vn) in 30 ms
shop.vn.         300     IN A   203.0.113.10
;; Received 56 bytes from 203.0.113.53#53(ns1.shop.vn) in 45 ms
`;

const Q: PacketLayer[] = [{ text: 'A? shop.vn', tone: 'dns' }];

function build(inputs: Record<string, unknown>) {
  const mode = String(inputs.cache ?? 'cold');
  const later = Boolean(inputs.later);

  const recInit: [string, string][] = [];
  if (mode !== 'cold') recInit.push(['vn. NS a.dns-servers.vn', '150000']);
  if (mode === 'warm' || mode === 'local') {
    recInit.push(['shop.vn NS ns1.shop.vn', '80000']);
    recInit.push([`shop.vn A ${IP}`, mode === 'local' ? '200' : '180']);
  }
  const r = recorder<S>({
    osCache: mode === 'local' ? [[`shop.vn A ${IP}`, '200']] : [],
    recCache: recInit,
    osHl: [],
    recHl: [],
    pkts: [],
    active: [],
    ms: 0,
    hops: [],
    app: { text: 'dns.lookup("shop.vn")', tone: 'app' },
    reply: {},
    clock: 't = 0',
  });
  const s = r.state;
  const hop = (who: string, ms: number) => {
    s.ms += ms;
    s.hops.push({ who, ms });
  };

  r.step({
    title: 'Ứng dụng cần IP của shop.vn',
    note: (
      <>
        <p>
          Code của bạn muốn kết nối tới <code>shop.vn</code>. Nhưng TCP/IP chỉ hiểu địa chỉ IP. Hàm phân giải tên của thư viện chuẩn
          (Go <code>net.LookupHost</code>, Node <code>dns.lookup</code>, Java <code>InetAddress.getByName</code>, .NET{' '}
          <code>Dns.GetHostAddressesAsync</code>, Rust <code>lookup_host</code>) thường gọi <code>getaddrinfo()</code> của hệ điều hành để
          đổi tên thành IP (resolver thuần Go thì tự đọc đúng các file cấu hình đó). Phần của OS làm việc này gọi là <b>stub resolver</b>: nó không tự
          đi tìm, chỉ hỏi người khác giúp.
        </p>
        <p>
          DNS là một cơ sở dữ liệu phân tán khổng lồ: không máy nào biết hết mọi tên miền. Hãy xem câu hỏi đi qua bao nhiêu nơi.
        </p>
      </>
    ),
    code: 'resolve:@lookup',
    log: log.app('lookup("shop.vn")'),
  });

  if (mode === 'local') {
    r.step(
      {
        title: 'Stub resolver: cache của OS có sẵn',
        note: (
          <p>
            OS xem <code>/etc/hosts</code> (không có), rồi xem cache của chính nó (systemd-resolved, macOS mDNSResponder, Windows DNS
            Client): có <code>shop.vn A {IP}</code>, còn 200 giây. Trả về ngay, <b>không gửi gói nào ra mạng</b>. Thời gian gần như 0.
          </p>
        ),
        code: 'resolve:@stub,@lookup',
        log: log.ok(`OS cache hit: shop.vn → ${IP} (TTL 200)`),
      },
      () => {
        s.active = ['app'];
        s.osHl = [0];
      },
    );
  } else {
    r.step(
      {
        title: 'Stub resolver: /etc/hosts và cache của OS đều trống',
        note: (
          <p>
            OS xem <code>/etc/hosts</code>, rồi cache DNS của máy: không có. Nó đọc <code>/etc/resolv.conf</code> để biết hỏi ai:{' '}
            <code>nameserver {REC_IP}</code>, tức <b>recursive resolver</b> của nhà mạng (do <a href="#/lesson/dhcp">DHCP</a> cấp).
          </p>
        ),
        code: 'resolve:@stub',
        log: log.os(`OS cache miss → hỏi ${REC_IP}`),
      },
      () => {
        s.active = ['app'];
        s.pkts = [{ key: 'q', at: 'app', layers: Q }];
      },
    );
    r.step(
      {
        title: 'Stub gửi câu hỏi tới recursive resolver',
        note: (
          <p>
            Một gói <b>UDP</b> tới cổng <b>53</b>, câu hỏi "<code>shop.vn</code>, kiểu A (IPv4)?", bật cờ <b>RD</b> (recursion desired):
            "làm ơn tìm giúp tôi đến tận cùng". Chỉ một gói nhỏ: phần DNS vài chục byte (header 12 byte + câu hỏi).
          </p>
        ),
        log: log.net(`UDP → ${REC_IP}:53  shop.vn A? (RD=1)`),
      },
      () => {
        s.active = ['stub'];
        s.pkts = [{ key: 'q', at: 'stub', layers: Q }];
      },
    );

    const recHit = mode === 'warm';
    r.step(
      {
        title: recHit ? 'Recursive resolver: cache có rồi!' : mode === 'tld' ? 'Cache có NS của .vn: bỏ qua root' : 'Recursive resolver: cache trống, bắt đầu từ root',
        note: recHit ? (
          <p>
            Ai đó dùng chung resolver này vừa hỏi <code>shop.vn</code> cách đây 2 phút. Bản ghi <code>A {IP}</code> còn <b>180 giây</b>. Resolver
            trả lời ngay mà không hỏi ai cả. Một resolver phục vụ hàng triệu người, nên tên phổ biến gần như luôn nằm sẵn trong cache.
          </p>
        ) : mode === 'tld' ? (
          <p>
            Resolver không có bản ghi A của <code>shop.vn</code>, nhưng nhớ từ trước <b>ai quản lý .vn</b> (bản ghi NS, TTL 2 ngày). Không cần
            hỏi root nữa: đi thẳng tới máy chủ TLD .vn.
          </p>
        ) : (
          <p>
            Cache của resolver trống. Nó bắt đầu từ trên cùng: địa chỉ của 13 nhóm <b>root server</b> được cài sẵn trong phần mềm (root
            hints). Resolver sẽ hỏi theo kiểu <b>lặp</b> (iterative): mỗi nơi chỉ đường cho bước tiếp theo.
          </p>
        ),
        code: recHit ? 'recursive:@cache,@expired,@hit' : 'recursive:@cache,@closest',
        log: recHit ? log.ok('resolver cache hit: shop.vn A (TTL 180)') : log.os(mode === 'tld' ? 'cache: NS vn. → bỏ qua root' : 'cache miss → bắt đầu từ root'),
      },
      () => {
        s.active = ['rec'];
        s.pkts = [{ key: 'q', at: 'rec', layers: Q }];
        s.recHl = recHit ? [2] : mode === 'tld' ? [0] : [];
      },
    );

    if (!recHit) {
      if (mode === 'cold') {
        r.step(
          {
            title: 'Hỏi root server',
            note: (
              <>
                <p>
                  Resolver gửi cùng câu hỏi <code>shop.vn A?</code> tới root <code>198.41.0.4</code> (a.root-servers.net), lần này{' '}
                  <b>không</b> bật cờ RD: nó chỉ cần chỉ đường, tự nó sẽ đi tiếp. Root không lưu tên miền cụ thể nào; nó chỉ biết ai quản lý
                  từng đuôi (TLD): <code>.com</code>, <code>.vn</code>, <code>.org</code>…
                </p>
                <p className="muted">
                  Resolver hiện đại thường bật QNAME minimisation: chỉ hỏi root "NS của vn.?" thay vì cả tên <code>shop.vn</code>, để lộ ít
                  thông tin hơn. Ở đây giữ cách hỏi cũ cho dễ theo dõi.
                </p>
              </>
            ),
            code: 'recursive:@query',
            log: log.net('→ root 198.41.0.4: shop.vn A?'),
          },
          () => {
            s.active = ['root'];
            s.recHl = [];
            s.pkts = [{ key: 'q', at: 'root', layers: Q }];
          },
        );
        r.step(
          {
            title: 'Root: "tôi không biết, hỏi máy chủ .vn"',
            note: (
              <p>
                Root trả về một <b>referral</b> (chỉ đường): danh sách NS của <code>.vn</code> kèm IP của chúng (glue record). Resolver{' '}
                <b>cache</b> thông tin này với TTL 172.800 giây (2 ngày): lần sau hỏi bất kỳ tên <code>.vn</code> nào cũng không cần root.
              </p>
            ),
            code: 'recursive:@store,@referral',
            log: log.net(`root: vn. NS a.dns-servers.vn (${RTT.root} ms)`),
          },
          () => {
            hop('root', RTT.root);
            s.active = ['rec'];
            s.reply.root = 'referral → .vn';
            s.pkts = [{ key: 'q', at: 'rec', layers: [{ text: 'NS vn.', tone: 'dns' }] }];
            s.recCache.push(['vn. NS a.dns-servers.vn', '172800']);
            s.recHl = [s.recCache.length - 1];
          },
        );
      }
      r.step(
        {
          title: 'Hỏi máy chủ TLD .vn',
          note: (
            <p>
              Resolver hỏi máy chủ của <code>.vn</code>. Máy chủ TLD biết mọi tên miền đã đăng ký dưới <code>.vn</code>, nhưng không giữ bản
              ghi A của từng trang web. Nó chỉ biết <b>máy chủ nào là authoritative</b> cho <code>shop.vn</code> (do chủ tên miền khai báo khi
              đăng ký).
            </p>
          ),
          code: 'recursive:@query',
          log: log.net('→ a.dns-servers.vn: shop.vn A?'),
        },
        () => {
          s.active = ['tld'];
          s.recHl = [];
          s.pkts = [{ key: 'q', at: 'tld', layers: Q }];
        },
      );
      r.step(
        {
          title: '.vn: "hỏi ns1.shop.vn"',
          note: (
            <p>
              Lại một referral: <code>shop.vn NS ns1.shop.vn</code>, IP <code>203.0.113.53</code>, TTL 86.400 giây (1 ngày). Resolver cache
              tiếp. Đây là chặng chỉ đường cuối cùng.
            </p>
          ),
          code: 'recursive:@store,@referral',
          log: log.net(`.vn: shop.vn NS ns1.shop.vn (${RTT.tld} ms)`),
        },
        () => {
          hop('.vn', RTT.tld);
          s.active = ['rec'];
          s.reply.tld = 'referral → ns1.shop.vn';
          s.pkts = [{ key: 'q', at: 'rec', layers: [{ text: 'NS shop.vn', tone: 'dns' }] }];
          s.recCache.push(['shop.vn NS ns1.shop.vn', '86400']);
          s.recHl = [s.recCache.length - 1];
        },
      );
      r.step(
        {
          title: 'Hỏi authoritative server của shop.vn',
          note: (
            <p>
              <code>ns1.shop.vn</code> là máy chủ <b>authoritative</b>: nơi chủ website cấu hình bản ghi thật (qua trang quản lý DNS của nhà cung
              cấp, ví dụ Cloudflare, Route 53). Chỉ nó có quyền nói "shop.vn là IP nào".
            </p>
          ),
          code: 'recursive:@query',
          log: log.net('→ ns1.shop.vn: shop.vn A?'),
        },
        () => {
          s.active = ['auth'];
          s.recHl = [];
          s.pkts = [{ key: 'q', at: 'auth', layers: Q }];
        },
      );
      r.step(
        {
          title: `Câu trả lời: shop.vn A ${IP}, TTL 300`,
          note: (
            <>
              <p>
                Authoritative trả lời thật, có cờ <b>AA</b> (authoritative answer): <code>
                  shop.vn 300 IN A {IP}
                </code>
                . Con số <b>300</b> là <b>TTL</b>: được phép cache 300 giây. Chủ website chọn TTL; TTL ngắn thì đổi IP nhanh lan ra, TTL dài thì đỡ
                tải và nhanh hơn cho người dùng.
              </p>
              <p>Resolver cache bản ghi A với TTL 300.</p>
            </>
          ),
          code: 'recursive:@store,@answer',
          log: log.ok(`ns1.shop.vn: A ${IP} TTL 300 (${RTT.auth} ms)`),
        },
        () => {
          hop('authoritative', RTT.auth);
          s.active = ['rec'];
          s.reply.auth = `A ${IP} · AA`;
          s.pkts = [{ key: 'q', at: 'rec', layers: [{ text: `A ${IP}`, tone: 'ok' }] }];
          s.recCache.push([`shop.vn A ${IP}`, '300']);
          s.recHl = [s.recCache.length - 1];
        },
      );
    }

    r.step(
      {
        title: 'Resolver trả lời stub, OS cache lại',
        note: (
          <p>
            Recursive resolver gửi câu trả lời về laptop. Nếu OS có cache DNS, nó cũng lưu lại theo TTL{recHit ? ' còn lại (180 giây)' : ''}.
            Trình duyệt thường còn một lớp cache riêng nữa. Có tới 3–4 tầng cache giữa bạn và authoritative server.
          </p>
        ),
        code: 'recursive:@final',
        log: log.net(`${REC_IP} → stub: A ${IP} (${RTT.stub} ms)`),
      },
      () => {
        hop('stub ⇄ resolver', RTT.stub);
        s.active = ['stub'];
        s.recHl = [];
        s.pkts = [{ key: 'q', at: 'stub', layers: [{ text: `A ${IP}`, tone: 'ok' }] }];
        s.osCache = [[`shop.vn A ${IP}`, recHit ? '180' : '300']];
        s.osHl = [0];
      },
    );
  }

  r.step(
    {
      title: mode === 'local' ? 'Có IP ngay, không tốn gói nào' : `Có IP rồi, sau ${countMs(mode)} ms`,
      note: (
        <>
          <p>
            Lời gọi phân giải trả về <code>{IP}</code>; ứng dụng bắt đầu mở kết nối TCP (bài{' '}
            <a href="#/lesson/tcp-handshake">TCP handshake</a>). Lần tra cứu này tốn <b>{countMs(mode)} ms</b>
            {mode === 'cold' && ' và 4 lần hỏi qua mạng'}
            {mode === 'tld' && ' và 3 lần hỏi qua mạng'}
            {mode === 'warm' && ', chỉ 1 vòng tới resolver'}
            {mode === 'local' && ', không có gói nào'}.
          </p>
          {mode === 'cold' && (
            <p className="muted">Trường hợp "lạnh" hoàn toàn khá hiếm: các NS của root và TLD gần như luôn nằm sẵn trong cache của resolver.</p>
          )}
        </>
      ),
      code: 'resolve:@result',
      log: log.app(`shop.vn = ${IP}`),
    },
    () => {
      s.active = ['app'];
      s.osHl = [];
      s.app = { text: `→ ${IP}`, tone: 'ok' };
      s.pkts = [{ key: 'q', at: 'app', layers: [{ text: `A ${IP}`, tone: 'ok' }] }];
    },
  );

  if (later) {
    const ttlTxt = (n: number) => String(n);
    r.step(
      {
        title: '6 phút sau: bản ghi A hết hạn, NS vẫn còn',
        note: (
          <>
            <p>
              300 giây đã trôi qua. Bản ghi <code>A</code> hết TTL nên bị xoá khỏi cả cache của OS và của resolver. Nhưng các bản ghi{' '}
              <b>NS</b> có TTL dài (1–2 ngày) nên vẫn còn: resolver vẫn nhớ "ai quản lý .vn" và "ai quản lý shop.vn".
            </p>
            <p className="muted">TTL đếm ngược trong cache; khi về 0, bản ghi coi như không tồn tại.</p>
          </>
        ),
        code: 'recursive:@expired',
        log: log.warn(`cache expire: shop.vn A (TTL 300)`),
      },
      () => {
        s.clock = 't = +6 phút';
        s.app = { text: 'dns.lookup("shop.vn")', tone: 'app' };
        s.active = ['rec'];
        s.pkts = [{ key: 'q', at: 'app', layers: Q, hidden: true }];
        s.osCache = [];
        s.recCache = [
          ['vn. NS a.dns-servers.vn', ttlTxt(mode === 'cold' ? 172800 - 360 : 150000 - 360)],
          ['shop.vn NS ns1.shop.vn', ttlTxt(mode === 'warm' || mode === 'local' ? 80000 - 360 : 86400 - 360)],
        ];
        s.recHl = [0, 1];
        s.ms = 0;
        s.hops = [];
        s.reply = {};
      },
    );
    r.step(
      {
        title: 'Hỏi lại: resolver đi thẳng tới authoritative',
        note: (
          <p>
            Ứng dụng hỏi lại <code>shop.vn</code>. OS cache trống → hỏi resolver. Resolver không có A, nhưng có <b>NS gần nhất</b> là{' '}
            <code>ns1.shop.vn</code>, nên hỏi thẳng nó. Bỏ qua root và .vn: chỉ 1 chặng thay vì 3.
          </p>
        ),
        code: 'recursive:@closest,@query',
        log: [log.net(`stub → ${REC_IP}: shop.vn A?`), log.net('→ ns1.shop.vn: shop.vn A? (dùng NS đã cache)')],
      },
      () => {
        s.recHl = [1];
        s.active = ['auth'];
        s.pkts = [{ key: 'q2', at: 'auth', layers: Q }];
      },
    );
    r.step(
      {
        title: `Trả lời lại sau ${RTT.auth + RTT.stub} ms`,
        note: (
          <p>
            Authoritative trả <code>A {IP}</code> với TTL 300 mới; resolver và OS cache lại. Nếu chủ website vừa đổi IP, đây là lúc người dùng
            nhận được IP mới. Vì vậy trước khi chuyển server, người ta thường <b>hạ TTL</b> xuống 60 giây vài ngày trước.
          </p>
        ),
        code: 'recursive:@store,@answer',
        log: log.ok(`A ${IP} TTL 300 (${RTT.auth} + ${RTT.stub} ms)`),
      },
      () => {
        hop('authoritative', RTT.auth);
        hop('stub ⇄ resolver', RTT.stub);
        s.reply.auth = `A ${IP} · AA`;
        s.recCache.push([`shop.vn A ${IP}`, '300']);
        s.recHl = [2];
        s.osCache = [[`shop.vn A ${IP}`, '300']];
        s.osHl = [0];
        s.active = ['app'];
        s.app = { text: `→ ${IP}`, tone: 'ok' };
        s.pkts = [{ key: 'q2', at: 'app', layers: [{ text: `A ${IP}`, tone: 'ok' }] }];
      },
    );
  }

  r.step(
    {
      title: 'Tổng kết: hỏi đường từng bậc, cache ở mọi bậc',
      note: (
        <>
          <p>
            <b>Stub</b> (trong OS) hỏi <b>recursive resolver</b>. Resolver đi lần lượt <b>root → TLD → authoritative</b>, mỗi nơi chỉ đường cho
            bước sau. Mọi câu trả lời được <b>cache theo TTL</b> ở resolver, OS và trình duyệt, nên phần lớn truy vấn được trả lời trong vài
            ms mà không chạm tới root.
          </p>
          <p>
            Thử đổi <b>Trạng thái cache</b> trong Inputs để so sánh thời gian: lạnh hoàn toàn, đã biết .vn, resolver có sẵn, hoặc OS có sẵn.
            Bật/tắt <b>Hỏi lại sau khi TTL hết hạn</b>.
          </p>
        </>
      ),
      log: log.ok('DNS: stub → recursive → root → TLD → authoritative'),
    },
    () => {
      s.active = [];
      s.osHl = [];
      s.recHl = [];
      s.pkts = s.pkts.map((p) => ({ ...p, hidden: true }));
    },
  );

  return r.frames;
}

function countMs(mode: string) {
  if (mode === 'local') return 0;
  if (mode === 'warm') return RTT.stub;
  if (mode === 'tld') return RTT.stub + RTT.tld + RTT.auth;
  return RTT.stub + RTT.root + RTT.tld + RTT.auth;
}

/* ---------------- Hiển thị ---------------- */

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const on = (id: string) => s.active.includes(id);
  const at = (p: Pos) => s.pkts.some((k) => !k.hidden && k.at === p);
  const Srv = ({ id, y, title, sub }: { id: 'root' | 'tld' | 'auth'; y: number; title: string; sub: string }) => (
    <Box x={744} y={y} w={200} h={100} title={title} sub={sub} tone="dns" active={on(id)}>
      {s.reply[id] && <Pill x={12} y={56} text={s.reply[id]!} tone={id === 'auth' ? 'ok' : 'dns'} solid />}
    </Box>
  );
  return (
    <Stage label="Phân giải DNS">
      <Wire from={[256, 200]} to={[336, 200]} tone="dns" active={at('stub')} />
      <Wire from={[616, 160]} to={[744, 74]} tone="dns" active={at('root')} />
      <Wire from={[616, 230]} to={[744, 220]} tone="dns" active={at('tld')} />
      <Wire from={[616, 320]} to={[744, 366]} tone="dns" active={at('auth')} />

      <Box x={16} y={24} w={240} h={300} title="Laptop" sub="ứng dụng + stub resolver (OS)" tone="app" active={on('app') || on('stub')}>
        <Pill x={12} y={50} text={s.app.text} tone={s.app.tone} solid />
        <Label x={12} y={96} size={12} mono tone="muted">
          nameserver {REC_IP}
        </Label>
      </Box>
      <Html x={26} y={130} w={220} h={110}>
        <MiniTable title="Cache của OS" tone="app" head={['Bản ghi', 'TTL']} rows={s.osCache} highlight={s.osHl} />
      </Html>

      <Box x={336} y={110} w={280} h={340} title="Recursive resolver" sub={`${REC_IP} (của nhà mạng)`} tone="dns" active={on('rec')} />
      <Html x={346} y={166} w={260} h={190}>
        <MiniTable title="Cache của resolver" tone="dns" head={['Bản ghi', 'TTL (s)']} rows={s.recCache} highlight={s.recHl} />
      </Html>

      <Srv id="root" y={24} title="Root server (.)" sub="198.41.0.4" />
      <Srv id="tld" y={170} title="TLD server .vn" sub="a.dns-servers.vn" />
      <Srv id="auth" y={316} title="Authoritative shop.vn" sub="ns1.shop.vn · 203.0.113.53" />

      {s.pkts.map((p) => (
        <Packet key={p.key} x={AT[p.at][0]} y={AT[p.at][1]} layers={p.layers} visible={!p.hidden} />
      ))}

      <Html x={16} y={466} w={928} h={68}>
        <div className="minitable tone-muted" style={{ padding: '6px 12px', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 15 }}>{s.clock}</span>
          <span style={{ fontSize: 15 }}>
            Thời gian tra cứu: <b style={{ fontFamily: 'var(--mono)' }}>{s.ms} ms</b>
          </span>
          <span style={{ color: 'var(--muted)', fontSize: 14 }}>·</span>
          {s.hops.length === 0 ? (
            <span style={{ color: 'var(--muted)', fontSize: 14 }}>(chưa có vòng hỏi đáp nào qua mạng)</span>
          ) : (
            s.hops.map((h, i) => (
              <span
                key={i}
                style={{
                  padding: '2px 9px',
                  borderRadius: 999,
                  fontSize: 13,
                  border: '1.5px solid var(--c-dns)',
                  color: 'var(--c-dns)',
                  fontFamily: 'var(--mono)',
                }}
              >
                {h.who} +{h.ms}
              </span>
            ))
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
      <h2>Vì sao cần DNS?</h2>
      <p>
        Người nhớ tên (<code>shop.vn</code>), máy cần số (<code>{IP}</code>). IP của một website có thể đổi (đổi server, đổi nhà cung cấp
        cloud, dùng CDN), còn tên thì giữ nguyên. DNS là lớp gián tiếp giữa hai thứ đó, và vì có hàng trăm triệu tên miền nên nó phải{' '}
        <b>phân tán</b>: mỗi tầng chỉ quản lý một phần.
      </p>

      <h2>Các vai trong một lần tra cứu</h2>
      <table>
        <thead>
          <tr>
            <th>Vai</th>
            <th>Ở đâu</th>
            <th>Biết gì</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Stub resolver</td>
            <td>Trong OS máy bạn</td>
            <td>Chỉ biết hỏi ai (resolv.conf) và cache nhỏ</td>
          </tr>
          <tr>
            <td>Recursive resolver</td>
            <td>Nhà mạng, 8.8.8.8, 1.1.1.1, resolver của VPC</td>
            <td>Không sở hữu tên nào; đi hỏi giúp và cache rất nhiều</td>
          </tr>
          <tr>
            <td>Root server</td>
            <td>13 tên (a–m.root-servers.net), hơn một nghìn máy nhờ anycast</td>
            <td>Ai quản lý mỗi TLD</td>
          </tr>
          <tr>
            <td>TLD server</td>
            <td>Đơn vị quản lý .vn, .com…</td>
            <td>NS của từng tên miền đã đăng ký</td>
          </tr>
          <tr>
            <td>Authoritative</td>
            <td>Nhà cung cấp DNS của chủ website</td>
            <td>Bản ghi thật: A, AAAA, CNAME, MX, TXT…</td>
          </tr>
        </tbody>
      </table>

      <h2>Gõ một tên miền vào trình duyệt: hỏi ai, theo thứ tự nào?</h2>
      <ol>
        <li>
          <b>Cache của trình duyệt</b> (Chrome: <code>chrome://net-internals/#dns</code>). Có thì dùng luôn.
        </li>
        <li>
          <b>Hệ điều hành</b> qua <code>getaddrinfo()</code>: file <code>/etc/hosts</code> (thứ tự theo <code>/etc/nsswitch.conf</code>,
          thường là <code>files dns</code>), rồi cache DNS của OS nếu có (systemd-resolved, mDNSResponder, Windows DNS Client).
        </li>
        <li>
          <b>Recursive resolver</b> ghi trong <code>/etc/resolv.conf</code> (do DHCP cấp: router nhà, nhà mạng, 8.8.8.8, resolver của VPC).
          Stub gửi câu hỏi với cờ RD=1. Resolver có cache thì trả ngay.
        </li>
        <li>
          Resolver hụt cache thì đi lặp: <b>root</b> → <b>TLD</b> (<code>.vn</code>) → <b>authoritative</b> của tên miền, mỗi bậc trả về
          referral (NS + glue), bậc cuối trả bản ghi thật với cờ AA. Nếu gặp CNAME, resolver lặp lại quy trình cho tên đích của CNAME.
        </li>
        <li>Câu trả lời đi ngược về, được cache ở resolver, OS và trình duyệt theo TTL.</li>
      </ol>
      <p className="muted">
        Trình duyệt thường hỏi song song A (IPv4) và AAAA (IPv6), rồi thử kết nối theo kiểu "Happy Eyeballs" để chọn bên nhanh hơn.
      </p>

      <h2>Các loại bản ghi hay gặp</h2>
      <table>
        <thead>
          <tr>
            <th>Loại</th>
            <th>Ý nghĩa</th>
            <th>Ví dụ</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>A / AAAA</td>
            <td>Tên → IPv4 / IPv6</td>
            <td>
              <code>shop.vn A 203.0.113.10</code>
            </td>
          </tr>
          <tr>
            <td>CNAME</td>
            <td>Tên này là bí danh của tên khác (không đặt được ở đỉnh tên miền)</td>
            <td>
              <code>www.shop.vn CNAME shop.cdn.net</code>
            </td>
          </tr>
          <tr>
            <td>NS</td>
            <td>Máy chủ authoritative của một zone</td>
            <td>
              <code>shop.vn NS ns1.shop.vn</code>
            </td>
          </tr>
          <tr>
            <td>MX</td>
            <td>Máy chủ nhận email, có độ ưu tiên</td>
            <td>
              <code>shop.vn MX 10 mail.shop.vn</code>
            </td>
          </tr>
          <tr>
            <td>TXT</td>
            <td>Văn bản tuỳ ý: SPF, DKIM, xác minh tên miền</td>
            <td>
              <code>"v=spf1 include:_spf.google.com ~all"</code>
            </td>
          </tr>
          <tr>
            <td>SRV</td>
            <td>Dịch vụ ở host:port nào (Kubernetes, SIP)</td>
            <td>
              <code>_http._tcp.api SRV 0 5 8080 api-0</code>
            </td>
          </tr>
          <tr>
            <td>PTR</td>
            <td>Tra ngược IP → tên</td>
            <td>
              <code>10.113.0.203.in-addr.arpa PTR shop.vn</code>
            </td>
          </tr>
          <tr>
            <td>SOA</td>
            <td>Thông tin zone, gồm TTL của negative cache</td>
            <td>-</td>
          </tr>
        </tbody>
      </table>

      <h2>Cache và TTL</h2>
      <p>
        Mỗi bản ghi có TTL (giây). Mọi tầng được phép giữ bản ghi tới khi TTL về 0. NS của TLD thường có TTL 1–2 ngày, nên các truy vấn sau
        hiếm khi phải hỏi root. Bản ghi A của website thường 60–3600 giây.
      </p>
      <ul>
        <li>
          <b>TTL ngắn</b>: đổi IP lan nhanh (failover, deploy blue/green), nhưng nhiều truy vấn hơn và người dùng chờ lâu hơn khi cache hụt.
        </li>
        <li>
          <b>TTL dài</b>: nhanh và rẻ, nhưng khi đổi IP, một số người dùng vẫn bị trỏ về IP cũ cho tới khi cache hết hạn.
        </li>
        <li>
          <b>Negative cache</b>: câu trả lời "không tồn tại" (NXDOMAIN) cũng được cache, theo TTL trong bản ghi SOA.
        </li>
      </ul>

      <h2>Lỗi hay gặp với backend</h2>
      <ul>
        <li>
          <b>"Đã đổi DNS mà vẫn trỏ về server cũ"</b>: cache chưa hết TTL. Hạ TTL trước khi chuyển; kiểm tra bằng <code>dig</code> tới nhiều
          resolver.
        </li>
        <li>
          <b>Runtime tự cache DNS, không theo TTL</b>: JVM cache theo <code>networkaddress.cache.ttl</code> (mặc định phụ thuộc JDK và cấu
          hình, không tự đồng nhất với TTL của bản ghi); connection pool thì giữ kết nối tới IP cũ dù DNS đã đổi. Khi dùng ELB/RDS có
          IP thay đổi, đặt TTL cache của runtime hợp lý và giới hạn tuổi thọ kết nối trong pool.
        </li>
        <li>
          <b>Container không có cache DNS của OS</b>: glibc/musl không tự cache; image Alpine/Debian slim không có systemd-resolved, nên
          mỗi lần <code>getaddrinfo()</code> có thể phát sinh nhiều truy vấn (A/AAAA, search domain), trừ khi có cache ở tầng khác. Node.js còn chạy <code>dns.lookup()</code> trong threadpool của
          libuv (mặc định 4 thread): DNS chậm có thể làm nghẽn cả đọc file và crypto. <code>dns.resolve()</code> thì hỏi DNS trực tiếp,
          bỏ qua <code>/etc/hosts</code>.
        </li>
        <li>
          <b>Kubernetes <code>ndots:5</code></b>: tên có ít hơn 5 dấu chấm như <code>api.stripe.com</code> bị ghép lần lượt với các search
          domain (<code>.default.svc.cluster.local</code>…) trước khi hỏi tên thật, mỗi lần hỏi cả A lẫn AAAA: một lookup thành gần chục truy
          vấn. Dùng tên đầy đủ có dấu chấm cuối (<code>api.stripe.com.</code>) hoặc hạ <code>ndots</code>.
        </li>
        <li>
          <b>DNS chậm làm chậm mọi request</b>: mỗi lần mở kết nối mới tới một host là một lần lookup. Dùng keep-alive, connection pool, và
          resolver gần (node-local DNS cache trong Kubernetes).
        </li>
        <li>
          <b>Nhầm "DNS lỗi" với "server lỗi"</b>: <code>ENOTFOUND</code>/<code>EAI_AGAIN</code> là lỗi phân giải tên, chưa hề kết nối tới server.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`dig shop.vn                 # hỏi resolver mặc định; xem TTL đếm ngược nếu chạy lại
dig +short shop.vn          # chỉ in IP
dig +trace shop.vn          # tự đi root → TLD → authoritative
dig @8.8.8.8 shop.vn        # hỏi một resolver cụ thể
dig @ns1.shop.vn shop.vn +norecurse   # hỏi thẳng authoritative, xem cờ "aa"
dig NS vn.                  # ai quản lý .vn
getent hosts shop.vn        # đi đúng đường như ứng dụng (hosts → DNS theo nsswitch)
resolvectl status           # Linux systemd-resolved: resolver nào đang dùng
resolvectl statistics       # số lần cache hit/miss
sudo tcpdump -n -i any port 53   # xem từng câu hỏi DNS ứng dụng gửi ra
nslookup shop.vn            # Windows; ipconfig /displaydns để xem cache`}</code>
      </pre>
      <p>
        Trong kết quả <code>dig</code>, dòng <code>flags: qr rd ra</code> nghĩa là: đây là câu trả lời (qr), bạn xin đệ quy (rd), resolver
        hỗ trợ đệ quy (ra); có thêm <code>aa</code> nghĩa là trả lời từ authoritative. <code>status: NXDOMAIN</code> là tên không tồn tại,{' '}
        <code>SERVFAIL</code> là resolver không hỏi được (authoritative chết, DNSSEC sai…).
      </p>
      <p>
        DNS chạy trên UDP cổng 53. Câu trả lời quá lớn so với kích thước UDP đã thoả thuận (512 byte, hoặc lớn hơn khi có EDNS, thường
        1232 byte) thì server bật cờ TC và client hỏi lại qua TCP 53. DNS mã hoá dùng DoT (TCP 853) hoặc DoH (HTTPS 443). Xem nó trong toàn
        cảnh ở bài{' '}
        <a href="#/lesson/request-journey">Hành trình của một request</a>, và so sánh UDP với TCP ở bài <a href="#/lesson/tcp-udp">TCP vs UDP</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'dns',
  section: 'net',
  order: 125,
  stage: 2,
  title: 'Phân giải DNS',
  short: 'DNS',
  level: 'Fresher',
  summary: 'Từ tên miền ra địa chỉ IP: stub resolver, recursive resolver, root, TLD, authoritative, và vai trò của cache/TTL.',
  code: [
    { name: 'resolve', lang: 'go', source: '', variants: RESOLVE, caption: 'Code của bạn: một lời gọi phân giải tên' },
    { name: 'recursive', lang: 'go', source: '', variants: RECURSIVE, caption: 'Recursive resolver làm gì (rút gọn)' },
    { name: 'dig-trace.txt', lang: 'shell', source: DIG, caption: 'dig +trace: đi lại đúng con đường đó bằng tay' },
  ],
  inputs: [
    {
      key: 'cache',
      label: 'Trạng thái cache',
      type: 'select',
      options: [
        { value: 'cold', label: 'Lạnh: mọi cache trống' },
        { value: 'tld', label: 'Resolver đã biết NS của .vn' },
        { value: 'warm', label: 'Resolver có sẵn shop.vn (ấm)' },
        { value: 'local', label: 'Cache của OS có sẵn' },
      ],
    },
    { key: 'later', label: 'Hỏi lại sau khi TTL hết hạn', type: 'toggle' },
  ],
  defaults: { cache: 'cold', later: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Ứng dụng / OS' },
    { tone: 'dns', label: 'DNS server / bản tin DNS' },
    { tone: 'ok', label: 'Câu trả lời có IP' },
  ],
};

export default lesson;
