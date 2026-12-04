import type { ReactNode } from 'react';
import type { CodeFile, InputValues, Lesson, LogEntry, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Packet, Pill, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Hop = 'c' | 'alb' | 'ngx' | 'app';

interface Card {
  src: string;
  xff: string;
  proto: string;
  note?: string;
  bad?: boolean;
}

interface S {
  hot: Hop[];
  who: 'user' | 'attacker';
  pkt: { key: string; at: Hop; layers: PacketLayer[]; caption?: string } | null;
  cards: Partial<Record<Hop, Card>>;
  remote: string;
  ip: string;
  ipTone: Tone;
  how: string;
  scheme: string;
  buckets: { key: string; n: number; verdict: string; tone: Tone }[];
  hlBucket: number;
}

const USER = '203.0.113.50';
const ATK = '198.51.100.66';
const ALB = '10.0.0.10';
const NGX = '10.0.1.5';
const FAKE = '1.2.3.4';

const XAT: Record<Hop, number> = { c: 120, alb: 330, ngx: 550, app: 820 };
const LANE = 224;

const SERVER: CodeFile['variants'] = {
  go: {
    file: 'clientip.go',
    source: `// Chỉ tin header do proxy của mình thêm: ALB + nginx nằm trong 10.0.0.0/16
var trusted = []netip.Prefix{netip.MustParsePrefix("10.0.0.0/16")} «trust»

func isTrusted(a netip.Addr) bool {
	for _, p := range trusted {
		if p.Contains(a) {
			return true
		}
	}
	return false
}

// Đi từ PHẢI sang trái, bỏ qua IP proxy tin cậy; IP đầu tiên không tin = client
func clientIP(r *http.Request) netip.Addr {
	peer := netip.MustParseAddrPort(r.RemoteAddr).Addr() // luôn là IP nginx
	if !isTrusted(peer) { «trust»
		return peer // gọi thẳng, không qua proxy: bỏ qua mọi header «trust»
	}
	parts := strings.Split(r.Header.Get("X-Forwarded-For"), ",") «ip»
	for i := len(parts) - 1; i >= 0; i-- { «ip»
		a, err := netip.ParseAddr(strings.TrimSpace(parts[i]))
		if err != nil || !isTrusted(a) { «ip»
			if err != nil { return peer }
			return a «ip»
		}
	}
	return peer
}

func isHTTPS(r *http.Request) bool { // chỉ nghe X-Forwarded-Proto từ proxy tin cậy «proto»
	return isTrusted(netip.MustParseAddrPort(r.RemoteAddr).Addr()) && r.Header.Get("X-Forwarded-Proto") == "https" «proto»
}

// limiter.Allow(clientIP(r).String()) trong middleware rate limit «limit»
// SAI: strings.Split(r.Header.Get("X-Forwarded-For"), ",")[0], hay chi middleware.RealIP khi app lộ ra ngoài «naive»
`,
  },
  node: {
    file: 'server.ts',
    source: `import express from "express";
import { rateLimit } from "express-rate-limit";

const app = express();
// Tin đúng các proxy của mình (ALB + nginx trong VPC). Hoặc số tầng: app.set("trust proxy", 2)
app.set("trust proxy", "10.0.0.0/16"); «trust»

// req.ip đi từ phải sang trong X-Forwarded-For, dừng ở IP không thuộc proxy tin cậy «ip»
app.use(rateLimit({ windowMs: 60_000, limit: 100, keyGenerator: (req) => req.ip! })); «limit»

app.post("/login", (req, res) => {
  const ip = req.ip;                        // 203.0.113.50 «ip»
  const peer = req.socket.remoteAddress;    // luôn là nginx: 10.0.1.5
  const https = req.protocol === "https";   // lấy từ X-Forwarded-Proto của proxy tin cậy «proto»
  req.log.info({ ip, peer, https }, "login");
  // ...
});

// SAI: (req.headers["x-forwarded-for"] as string).split(",")[0], app.set("trust proxy", true) «naive»
`,
  },
  java: {
    file: 'LoginController.java',
    source: `// application.properties: để Tomcat (RemoteIpValve) xử lý header từ proxy tin cậy
//   server.forward-headers-strategy=native «trust»
//   server.tomcat.remoteip.internal-proxies=10\\\\.0\\\\.\\\\d{1,3}\\\\.\\\\d{1,3} «trust»
//   server.tomcat.remoteip.remote-ip-header=x-forwarded-for «ip»
//   server.tomcat.remoteip.protocol-header=x-forwarded-proto «proto»
@RestController
class LoginController {
  private final RateLimiterRegistry limiters;

  @PostMapping("/login")
  ResponseEntity<?> login(HttpServletRequest req, @RequestBody LoginReq body) {
    String ip = req.getRemoteAddr(); // Valve đã thay bằng IP client thật «ip»
    boolean https = req.isSecure();  // true nhờ X-Forwarded-Proto: https «proto»
    if (!limiters.rateLimiter("login:" + ip).acquirePermission()) «limit»
      return ResponseEntity.status(429).build(); «limit»
    log.info("login ip={} https={}", ip, https);
    return ResponseEntity.ok(auth.login(body));
  }
  // SAI: req.getHeader("X-Forwarded-For").split(",")[0] «naive»
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `using Microsoft.AspNetCore.HttpOverrides;

builder.Services.Configure<ForwardedHeadersOptions>(o => {
    o.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto; «proto»
    o.KnownNetworks.Add(new IPNetwork(IPAddress.Parse("10.0.0.0"), 16)); // ALB + nginx «trust»
    o.ForwardLimit = 2;                                                    // hai tầng proxy «trust»
});
builder.Services.AddRateLimiter(o => o.AddPolicy("per-ip", ctx =>
    RateLimitPartition.GetFixedWindowLimiter(ctx.Connection.RemoteIpAddress!.ToString(), «limit»
        _ => new() { PermitLimit = 100, Window = TimeSpan.FromMinutes(1) })));

var app = builder.Build();
app.UseForwardedHeaders(); // phải đứng TRƯỚC rate limiter, auth, HTTPS redirect «trust»
app.UseRateLimiter();

app.MapPost("/login", (HttpContext ctx, LoginReq body) => {
    var ip = ctx.Connection.RemoteIpAddress; // đã là IP client thật «ip»
    var https = ctx.Request.IsHttps;          // nhờ X-Forwarded-Proto «proto»
    return Results.Ok();
}).RequireRateLimiting("per-ip");
// SAI: ctx.Request.Headers["X-Forwarded-For"].ToString().Split(',')[0] «naive»
`,
  },
  rust: {
    file: 'main.rs',
    source: `// Chỉ tin header do proxy của mình thêm: ALB + nginx nằm trong 10.0.0.0/16
static TRUSTED: LazyLock<Vec<IpNet>> = LazyLock::new(|| vec!["10.0.0.0/16".parse().unwrap()]); «trust»
fn is_trusted(ip: IpAddr) -> bool { TRUSTED.iter().any(|n| n.contains(&ip)) }

fn client_ip(peer: IpAddr, headers: &HeaderMap) -> IpAddr {
    if !is_trusted(peer) { return peer; } // gọi thẳng: bỏ qua header «trust»
    let xff = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()).unwrap_or(""); «ip»
    for part in xff.rsplit(',') { // từ PHẢI sang trái «ip»
        match part.trim().parse::<IpAddr>() {
            Ok(ip) if is_trusted(ip) => continue,
            Ok(ip) => return ip, «ip»
            Err(_) => break,
        }
    }
    peer
}

async fn login(ConnectInfo(peer): ConnectInfo<SocketAddr>, headers: HeaderMap) -> StatusCode {
    let ip = client_ip(peer.ip(), &headers);
    let https = is_trusted(peer.ip()) && headers.get("x-forwarded-proto").is_some_and(|v| v == "https"); «proto»
    if LIMITER.check_key(&ip).is_err() { return StatusCode::TOO_MANY_REQUESTS; } «limit»
    StatusCode::OK
}
// main: axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
// SAI: headers["x-forwarded-for"].to_str()?.split(',').next() «naive»
`,
  },
};

const NGINX = `# nginx đứng sau ALB (ALB nằm trong 10.0.0.0/16)
server {
  listen 80;
  server_name api.shop.vn;
  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host              $host;
    proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $http_x_forwarded_proto;
    # SAI khi đứng sau ALB: $scheme ở đây là "http"
    # proxy_set_header X-Forwarded-Proto $scheme;
  }
}

# nginx đứng ngoài cùng (tự kết thúc TLS): GHI ĐÈ, không nối
#   proxy_set_header X-Forwarded-For   $remote_addr;
#   proxy_set_header X-Forwarded-Proto $scheme;

# Sau L4 load balancer (NLB, HAProxy mode tcp): PROXY protocol
#   listen 443 ssl proxy_protocol;
#   set_real_ip_from 10.0.0.0/16;
#   real_ip_header proxy_protocol;

log_format real '$remote_addr xff="$http_x_forwarded_for" "$request" $status';
`;
const NL = NGINX.split('\n');
const L = (needle: string) => {
  const i = NL.findIndex((l) => l.includes(needle));
  if (i < 0) throw new Error(`nginx.conf: không thấy "${needle}"`);
  return i + 1;
};
const ng = (...n: string[]) => `nginx.conf:${n.map(L).join(',')}`;

interface Opts {
  title: string;
  note: ReactNode;
  code?: string;
  log?: LogEntry | LogEntry[];
}

function build(inputs: InputValues) {
  const two = String(inputs.hops ?? '2') === '2';
  const spoof = Boolean(inputs.spoof ?? true);
  const trust = String(inputs.trust ?? 'none');
  const edge = two ? 'ALB' : 'nginx';

  const r = recorder<S>({
    hot: [],
    who: 'user',
    pkt: null,
    cards: {},
    remote: '',
    ip: '?',
    ipTone: 'muted',
    how: '',
    scheme: '?',
    buckets: [],
    hlBucket: -1,
  });
  const step = (o: Opts, m?: (s: S) => void) => r.step(o, m);
  const req = (key: string, at: Hop, src: string, xff: boolean): S['pkt'] => ({
    key,
    at,
    layers: [
      { text: `src ${src}`, tone: 'net' },
      { text: xff ? 'HTTP + XFF' : 'HTTPS', tone: 'app' },
    ],
  });

  /** App kết luận IP client theo cấu hình trust. */
  const decide = (xffList: string[], real: string) => {
    if (trust === 'none') return { ip: NGX, tone: 'danger' as Tone, how: 'remoteAddr (không đọc header)' };
    if (trust === 'all') {
      const first = xffList[0];
      return { ip: first, tone: (first === real ? 'ok' : 'danger') as Tone, how: 'phần tử ĐẦU của XFF' };
    }
    return { ip: real, tone: 'ok' as Tone, how: 'từ phải, bỏ IP proxy tin cậy' };
  };
  const scheme = () => (trust === 'none' ? 'http' : 'https');

  step(
    {
      title: 'Sự cố: cả công ty bị 429, log toàn 10.0.1.5',
      note: (
        <>
          <p>
            Tuần trước app chạy thẳng trên VM, rate limit 100 request/phút <b>theo IP</b> hoạt động tốt. Tuần này đội hạ tầng đưa app vào sau{' '}
            {two ? 'ALB và nginx' : 'nginx'}. Từ 9 giờ sáng: mọi người dùng cùng nhận <b>429 Too Many Requests</b>; log truy cập ghi mọi request
            đến từ <code>{NGX}</code>; trang đăng nhập redirect về <code>http://</code> rồi lặp vô hạn.
          </p>
          <p>Ta theo dõi một request qua từng tầng để xem IP thật của người dùng đi đâu mất.</p>
        </>
      ),
      log: [log.warn(`09:02 rate limit: key ${NGX} 100/100 → 429`), log.warn('GET /login → 301 http://api.shop.vn/login')],
    },
    (s) => {
      s.hot = ['app'];
    },
  );

  step(
    {
      title: 'Mỗi tầng proxy là một kết nối TCP riêng',
      note: (
        <>
          <p>
            Reverse proxy không "chuyển tiếp gói tin": nó <b>kết thúc</b> kết nối TCP của bên trước rồi <b>mở kết nối mới</b> tới bên sau. IP nguồn
            của mỗi kết nối là IP của tầng ngay trước đó.
          </p>
          <p>
            Nên ở app, <code>remoteAddr</code> (địa chỉ của socket) luôn là <b>{NGX}</b>, IP của nginx. IP thật của client chỉ còn đi theo dưới dạng{' '}
            <b>header HTTP</b> mà proxy tự thêm vào.
          </p>
        </>
      ),
    },
    (s) => {
      s.hot = two ? ['alb', 'ngx'] : ['ngx'];
    },
  );

  /* ---------- Người dùng bình thường ---------- */
  step(
    {
      title: `Người dùng ${USER} gửi request`,
      note: (
        <p>
          Trình duyệt mở kết nối HTTPS tới <code>api.shop.vn</code>, tức tới {edge}. IP nguồn của gói là IP công khai của văn phòng: <b>{USER}</b>{' '}
          (cả 300 nhân viên ra Internet qua cùng IP này). Request không có header X-Forwarded-For nào.
        </p>
      ),
      log: log.app(`${USER} → POST https://api.shop.vn/login`),
    },
    (s) => {
      s.hot = ['c'];
      s.who = 'user';
      s.pkt = req('u', 'c', USER, false);
      s.cards = { c: { src: USER, xff: '(không có)', proto: 'https (TLS)' } };
    },
  );

  if (two) {
    step(
      {
        title: 'ALB kết thúc TLS, thêm X-Forwarded-For',
        note: (
          <>
            <p>
              ALB giải mã TLS, mở kết nối HTTP mới tới nginx với IP nguồn <b>{ALB}</b>. Để IP thật không mất, nó thêm header:{' '}
              <code>X-Forwarded-For: {USER}</code>, <code>X-Forwarded-Proto: https</code>, <code>X-Forwarded-Port: 443</code>.
            </p>
            <p>
              Quy ước: mỗi proxy <b>nối thêm</b> IP của bên vừa kết nối tới nó vào <b>cuối</b> danh sách. Danh sách đọc từ trái sang phải là đường
              đi của request.
            </p>
          </>
        ),
        log: log.net(`ALB ${ALB} → nginx: XFF="${USER}" proto=https`),
      },
      (s) => {
        s.hot = ['alb'];
        s.pkt = req('u', 'alb', ALB, true);
        s.cards.alb = { src: ALB, xff: USER, proto: 'https' };
      },
    );
  }
  const userXff = two ? [USER, ALB] : [USER];
  step(
    {
      title: two ? 'nginx nối thêm IP của ALB' : 'nginx kết thúc TLS, thêm X-Forwarded-For',
      note: two ? (
        <>
          <p>
            <code>$proxy_add_x_forwarded_for</code> = header XFF nhận được + <code>, $remote_addr</code>. App nhận{' '}
            <code>X-Forwarded-For: {userXff.join(', ')}</code>.
          </p>
          <p>
            Bẫy thường gặp: nginx đặt <code>X-Forwarded-Proto $scheme</code>. Nhưng kết nối ALB → nginx là HTTP thường, nên <code>$scheme</code> ={' '}
            <b>http</b>, ghi đè mất thông tin "https" của ALB. Đứng sau một proxy khác thì chuyển tiếp <code>$http_x_forwarded_proto</code>.
          </p>
        </>
      ) : (
        <p>
          nginx là tầng ngoài cùng: nó giải mã TLS, mở kết nối tới app với nguồn <b>{NGX}</b>, thêm <code>X-Forwarded-For: {USER}</code> và{' '}
          <code>X-Forwarded-Proto: https</code> (<code>$scheme</code> đúng là https ở đây).
        </p>
      ),
      code: ng('$proxy_add_x_forwarded_for', '$http_x_forwarded_proto'),
      log: log.net(`nginx ${NGX} → app: XFF="${userXff.join(', ')}"`),
    },
    (s) => {
      s.hot = ['ngx'];
      s.pkt = req('u', 'ngx', NGX, true);
      s.cards.ngx = { src: NGX, xff: userXff.join(', '), proto: 'https' };
    },
  );

  const du = decide(userXff, USER);
  step(
    {
      title: 'App: remoteAddr là nginx, IP thật nằm trong header',
      note: (
        <>
          <p>
            App nhận request. Socket cho biết <code>remoteAddr = {NGX}</code>. Header cho biết <code>X-Forwarded-For: {userXff.join(', ')}</code>.
          </p>
          <p>
            {trust === 'none' ? (
              <>
                Code chưa cấu hình gì nên dùng <code>remoteAddr</code>: <b>mọi người dùng đều là {NGX}</b>. Rate limit 100/phút giờ áp cho{' '}
                <b>cả hệ thống</b>. App cũng tưởng request là HTTP nên redirect sang https, ALB lại gửi vào dưới dạng http: vòng lặp redirect, cookie{' '}
                <code>Secure</code> không được đặt.
              </>
            ) : trust === 'all' ? (
              <>
                Code lấy phần tử <b>đầu tiên</b> của XFF: được <b>{du.ip}</b>. Với người dùng bình thường thì đúng. Nhưng phần tử đầu là thứ{' '}
                <b>client tự viết được</b>…
              </>
            ) : (
              <>
                Code đi từ <b>phải sang trái</b>, bỏ qua các IP thuộc proxy tin cậy (10.0.0.0/16): {two ? `${ALB} bỏ qua, ` : ''}gặp <b>{USER}</b>{' '}
                không thuộc proxy, đó là client. Proto lấy từ <code>X-Forwarded-Proto</code> vì kết nối đến từ proxy tin cậy.
              </>
            )}
          </p>
        </>
      ),
      code: trust === 'none' ? 'server:@limit' : trust === 'all' ? 'server:@naive' : 'server:@trust,@ip',
      log: trust === 'none' ? log.warn(`req.ip = ${NGX}`) : log.app(`req.ip = ${du.ip}`),
    },
    (s) => {
      s.hot = ['app'];
      s.pkt = req('u', 'app', NGX, true);
      s.remote = NGX;
      s.ip = du.ip;
      s.ipTone = du.tone;
      s.how = du.how;
      s.scheme = scheme();
    },
  );

  step(
    {
      title: trust === 'none' ? 'Rate limit: cả văn phòng, cả Internet chung một xô' : 'Rate limit theo đúng IP người dùng',
      note:
        trust === 'none' ? (
          <p>
            Bộ đếm theo key <code>{NGX}</code> đầy 100/100 sau vài giây giờ cao điểm. Request thứ 101, của <b>bất kỳ ai</b>, đều 429. Rate limit
            chống brute force đăng nhập biến thành công cụ tự DoS. Log và cảnh báo bảo mật ("nhiều lần đăng nhập sai từ 1 IP") cũng vô nghĩa.
          </p>
        ) : (
          <p>
            Bộ đếm giờ theo key <code>{USER}</code>. Lưu ý: 300 nhân viên văn phòng vẫn chung một IP NAT công khai. Rate limit theo IP chỉ là lớp
            thô; với API đã đăng nhập nên giới hạn theo <b>user id / API key</b>, còn theo IP dành cho endpoint chưa đăng nhập như{' '}
            <code>/login</code>.
          </p>
        ),
      code: 'server:@limit',
      log: trust === 'none' ? log.warn(`bucket ${NGX}: 100/100 → 429`) : log.ok(`bucket ${USER}: 37/100`),
    },
    (s) => {
      s.pkt = null;
      s.buckets = trust === 'none' ? [{ key: NGX, n: 100, verdict: '429 cho mọi người', tone: 'danger' }] : [{ key: USER, n: 37, verdict: 'cho qua', tone: 'ok' }];
      s.hlBucket = 0;
    },
  );

  /* ---------- Kẻ tấn công ---------- */
  const atkXff = two ? [FAKE, ATK, ALB] : [FAKE, ATK];
  if (spoof) {
    step(
      {
        title: `Kẻ tấn công tự gửi X-Forwarded-For: ${FAKE}`,
        note: (
          <>
            <p>
              Kẻ tấn công ở <b>{ATK}</b> dò mật khẩu bằng script. Biết app nằm sau proxy, hắn tự thêm header{' '}
              <code>X-Forwarded-For: {FAKE}</code> vào request, mỗi lần một IP ngẫu nhiên khác nhau.
            </p>
            <p>Header HTTP chỉ là chữ do client viết. Không gì ngăn client gửi bất kỳ giá trị nào.</p>
          </>
        ),
        log: log.warn(`${ATK} → POST /login  X-Forwarded-For: ${FAKE}`),
      },
      (s) => {
        s.who = 'attacker';
        s.hot = ['c'];
        s.pkt = req('a', 'c', ATK, true);
        s.cards = { c: { src: ATK, xff: FAKE, proto: 'https', bad: true } };
        s.hlBucket = -1;
      },
    );
    step(
      {
        title: 'Các proxy nối thêm, không xoá phần giả',
        note: (
          <p>
            {two ? 'ALB' : 'nginx'} không biết {FAKE} là giả: nó chỉ nối thêm IP thật của kết nối ({ATK}) vào <b>cuối</b>.{' '}
            {two && <>nginx lại nối {ALB}. </>}App nhận <code>X-Forwarded-For: {atkXff.join(', ')}</code>. Phần bên <b>phải</b> do proxy của bạn
            viết, đáng tin; phần bên <b>trái</b> do client viết.
          </p>
        ),
        code: ng('$proxy_add_x_forwarded_for'),
        log: log.net(`app nhận XFF="${atkXff.join(', ')}"`),
      },
      (s) => {
        s.hot = two ? ['alb', 'ngx'] : ['ngx'];
        s.pkt = req('a', 'ngx', NGX, true);
        if (two) s.cards.alb = { src: ALB, xff: `${FAKE}, ${ATK}`, proto: 'https', bad: true };
        s.cards.ngx = { src: NGX, xff: atkXff.join(', '), proto: 'https', bad: true };
      },
    );
    const da = decide(atkXff, ATK);
    step(
      {
        title:
          trust === 'all' ? `Lấy phần tử đầu → "${FAKE}": rate limit bị lách` : trust === 'none' ? `Vẫn là ${NGX}: kẻ tấn công cũng bị chặn chung` : `Đi từ phải: ${ATK} → bị giới hạn`,
        note:
          trust === 'all' ? (
            <>
              <p>
                App tin phần tử đầu: IP client = <b>{FAKE}</b>. Mỗi request một IP giả mới, mỗi cái một xô rate limit mới: <b>không bao giờ bị 429</b>.
                Dò 10 000 mật khẩu thoải mái, log ghi toàn IP rác.
              </p>
              <p>
                Tệ hơn: nếu trang admin chỉ cho phép "IP nội bộ 10.x", hắn gửi <code>X-Forwarded-For: 10.0.0.1</code> là vào. Đây chính là cấu hình{' '}
                <code>trust proxy = true</code> của Express hay <code>chi/middleware.RealIP</code> dùng sai chỗ.
              </p>
            </>
          ) : trust === 'none' ? (
            <p>
              Không đọc header nên không bị giả mạo, nhưng cũng không phân biệt được ai với ai: kẻ tấn công và người dùng thật chung xô {NGX}. Chặn
              hắn là chặn tất cả.
            </p>
          ) : (
            <>
              <p>
                Đi từ phải: {two ? `${ALB} là proxy tin cậy, bỏ qua; ` : ''}
                <b>{ATK}</b> không thuộc proxy, dừng lại: đó là IP thật. Phần <code>{FAKE}</code> bên trái bị bỏ qua hoàn toàn.
              </p>
              <p>Sau 100 lần thử trong một phút, hắn nhận 429; người dùng ở {USER} không bị ảnh hưởng.</p>
            </>
          ),
        code: trust === 'all' ? 'server:@naive' : trust === 'none' ? 'server:@limit' : 'server:@ip,@limit',
        log: trust === 'all' ? log.warn(`req.ip = ${FAKE} (giả) → bucket mới`) : trust === 'none' ? log.warn(`req.ip = ${NGX}`) : log.ok(`req.ip = ${ATK} → 101/100 → 429`),
      },
      (s) => {
        s.hot = ['app'];
        s.pkt = req('a', 'app', NGX, true);
        s.ip = da.ip;
        s.ipTone = trust === 'all' ? 'danger' : da.tone;
        s.how = da.how;
        s.scheme = scheme();
        if (trust === 'all') {
          s.buckets = [
            { key: USER, n: 37, verdict: 'cho qua', tone: 'ok' },
            { key: FAKE, n: 1, verdict: 'cho qua (giả)', tone: 'danger' },
            { key: '5.6.7.8', n: 1, verdict: 'cho qua (giả)', tone: 'danger' },
            { key: '… 9 998 IP giả', n: 1, verdict: 'không bao giờ 429', tone: 'danger' },
          ];
          s.hlBucket = 1;
        } else if (trust === 'none') {
          s.buckets = [{ key: NGX, n: 100, verdict: '429 cho mọi người', tone: 'danger' }];
          s.hlBucket = 0;
        } else {
          s.buckets = [
            { key: USER, n: 37, verdict: 'cho qua', tone: 'ok' },
            { key: ATK, n: 101, verdict: '429', tone: 'danger' },
          ];
          s.hlBucket = 1;
        }
      },
    );
  } else {
    step(
      {
        title: 'Nếu client tự gửi X-Forwarded-For thì sao?',
        note: (
          <p>
            Header là chữ do client viết. Một script có thể gửi <code>X-Forwarded-For: {FAKE}</code>; proxy chỉ <b>nối thêm</b> vào cuối, nên app
            nhận <code>{atkXff.join(', ')}</code>. Phần bên phải do proxy của bạn viết, phần bên trái thì không. Bật <b>Kẻ tấn công giả header</b> để
            xem từng cấu hình phản ứng ra sao.
          </p>
        ),
        code: 'server:@naive',
      },
      (s) => {
        s.hot = ['c'];
        s.pkt = null;
      },
    );
  }

  /* ---------- Quy tắc ---------- */
  step(
    {
      title: 'Quy tắc: tin từ phải sang, dừng ở IP không tin',
      note: (
        <>
          <p>
            Cấu hình <b>danh sách proxy tin cậy</b> (dải IP của ALB/nginx) hoặc <b>số tầng proxy</b>. Đi từ phải sang trái, bỏ qua IP thuộc proxy
            tin cậy; IP đầu tiên không thuộc là client. Và chỉ làm vậy khi <code>remoteAddr</code> chính là một proxy tin cậy.
          </p>
          <p>
            Framework làm sẵn: Express <code>trust proxy</code>, ASP.NET <code>UseForwardedHeaders</code> + <code>KnownNetworks</code>, Spring{' '}
            <code>server.forward-headers-strategy</code> + <code>internal-proxies</code>. Go và Rust thường tự viết vài dòng như bên trái.
          </p>
        </>
      ),
      code: 'server:@trust,@ip',
    },
    (s) => {
      s.hot = ['app'];
      s.pkt = null;
    },
  );
  step(
    {
      title: 'Tin theo số tầng hay theo dải IP?',
      note: (
        <>
          <p>
            <b>Số tầng</b> (Express <code>trust proxy = {two ? 2 : 1}</code>, ASP.NET <code>ForwardLimit</code>): lấy phần tử thứ N tính từ
            phải. Đơn giản, nhưng sai ngay khi ai đó thêm CDN phía trước hoặc bỏ ALB mà quên sửa code: lệch một tầng là lấy nhầm IP proxy, hoặc
            lấy phần client tự viết.
          </p>
          <p>
            <b>Dải IP</b> (<code>10.0.0.0/16</code>, dải IP công bố của Cloudflare): bền hơn khi hạ tầng thay đổi. Với CDN, nhớ cập nhật danh sách
            dải khi nhà cung cấp đổi.
          </p>
        </>
      ),
      code: 'server:@trust',
    },
    (s) => {
      s.hot = two ? ['alb', 'ngx'] : ['ngx'];
    },
  );
  step(
    {
      title: 'X-Forwarded-Proto và Host: https, domain đúng',
      note: (
        <p>
          Cùng nguyên tắc cho scheme và host: app sau proxy thấy <code>http</code> và <code>Host: 127.0.0.1:3000</code> nếu proxy không gửi{' '}
          <code>X-Forwarded-Proto</code> / <code>Host</code>. Hậu quả: redirect về http, link trong email đặt lại mật khẩu trỏ tới{' '}
          <code>http://127.0.0.1:3000</code>, callback OAuth sai, cookie <code>Secure</code> không được đặt. Chỉ tin hai header này khi request
          đến từ proxy tin cậy.
        </p>
      ),
      code: 'server:@proto',
      log: log.ok(`scheme = https, host = api.shop.vn`),
    },
    (s) => {
      s.scheme = trust === 'none' ? 'http' : 'https';
    },
  );
  step(
    {
      title: 'Header chuẩn Forwarded (RFC 7239)',
      note: (
        <p>
          Bộ X-Forwarded-* là quy ước không chính thức. Chuẩn là một header: <code>Forwarded: for=203.0.113.50;proto=https;host=api.shop.vn</code>,
          nhiều tầng phân cách bằng dấu phẩy, IPv6 phải đặt trong ngoặc kép (<code>for="[2001:db8::1]"</code>). Spring{' '}
          <code>framework</code> strategy và ASP.NET hiểu được; thực tế ALB, nginx, Cloudflare vẫn dùng X-Forwarded-For. Quy tắc tin cậy y hệt.
        </p>
      ),
    },
    (s) => {
      s.hot = [];
    },
  );
  step(
    {
      title: 'Load balancer L4: không có header, dùng PROXY protocol',
      note: (
        <>
          <p>
            NLB, HAProxy <code>mode tcp</code> hay LB chuyển thẳng TLS không đọc được HTTP, nên không thêm header được. PROXY protocol giải quyết
            bằng cách gửi <b>một dòng mở đầu</b> trước dữ liệu: <code>PROXY TCP4 203.0.113.50 10.0.0.10 51234 443</code>.
          </p>
          <p>
            Bên nhận phải bật đúng (<code>listen … proxy_protocol</code>). Chỉ bật một bên là hỏng hết: nginx coi dòng PROXY là request rác (400), hoặc
            chờ dòng PROXY không bao giờ tới.
          </p>
        </>
      ),
      code: ng('listen 443 ssl proxy_protocol', 'real_ip_header proxy_protocol'),
      log: log.net('PROXY TCP4 203.0.113.50 10.0.0.10 51234 443'),
    },
    (s) => {
      s.hot = two ? ['alb'] : ['ngx'];
    },
  );
  step(
    {
      title: 'Đừng để app lộ ra ngoài, bỏ qua proxy',
      note: (
        <p>
          Mọi quy tắc trên giả định request <b>chỉ</b> đến qua proxy. Nếu cổng 3000 của app mở ra Internet (security group 0.0.0.0/0, Service
          NodePort), kẻ tấn công gọi thẳng và tự viết cả X-Forwarded-For. Code kiểu Go/Rust ở đây kiểm <code>remoteAddr</code> trước; còn ở hạ tầng,
          chỉ cho phép cổng app nhận kết nối từ subnet của proxy.
        </p>
      ),
      code: 'server:@trust',
    },
    (s) => {
      s.hot = ['app'];
    },
  );
  step(
    {
      title: 'Tự kiểm bằng curl và log nginx',
      note: (
        <>
          <p>
            Gửi header giả và xem app ghi gì: <code>curl -H "X-Forwarded-For: 1.2.3.4" https://api.shop.vn/debug/ip</code>. Đúng: app in IP thật
            của bạn, không phải 1.2.3.4. Lặp 120 lần với IP giả khác nhau: lần 101 phải nhận 429.
          </p>
          <p>
            Thêm <code>$http_x_forwarded_for</code> vào <code>log_format</code> của nginx để thấy toàn bộ chuỗi khi điều tra.
          </p>
        </>
      ),
      code: ng('log_format real'),
      log: log.app('curl -H "X-Forwarded-For: 1.2.3.4" …/debug/ip'),
    },
    (s) => {
      s.hot = ['c'];
    },
  );
  step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Sau proxy, <code>remoteAddr</code> là proxy. IP thật nằm trong X-Forwarded-For, mỗi tầng nối thêm vào cuối. Phần bên phải do proxy của
            bạn viết; phần bên trái do client viết. Cấu hình proxy tin cậy, đi từ phải sang, và không để app nhận kết nối trực tiếp.
          </p>
          <p>
            Thử đổi Inputs: <b>{two ? '1 tầng (chỉ nginx)' : '2 tầng (ALB + nginx)'}</b>, {spoof ? 'tắt' : 'bật'} header giả, và từng cấu hình{' '}
            <b>tin cậy</b>.
          </p>
        </>
      ),
    },
    (s) => {
      s.hot = [];
    },
  );
  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

function CardView({ title, c }: { title: string; c?: Card }) {
  return (
    <div className={`minitable tone-${c?.bad ? 'danger' : 'net'}`} style={{ height: '100%', opacity: c ? 1 : 0.35 }}>
      <div className="minitable-title" style={{ fontSize: 13.5 }}>
        {title}
      </div>
      <div style={{ padding: '3px 8px', fontFamily: 'var(--mono)', fontSize: 11, lineHeight: 1.45, overflowWrap: 'anywhere' }}>
        {c ? (
          <>
            <div>
              <span style={{ color: 'var(--muted)' }}>TCP src </span>
              {c.src}
            </div>
            <div>
              <span style={{ color: 'var(--muted)' }}>XFF </span>
              {c.xff}
            </div>
            <div>
              <span style={{ color: 'var(--muted)' }}>Proto </span>
              {c.proto}
            </div>
          </>
        ) : (
          <span style={{ color: 'var(--muted)' }}>(chưa có)</span>
        )}
      </div>
    </div>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const two = String(inputs.hops ?? '2') === '2';
  const spoof = Boolean(inputs.spoof ?? true);
  const trust = String(inputs.trust ?? 'none');
  const hot = (h: Hop) => s.hot.includes(h);
  const TRUST_TXT: Record<string, string> = { none: 'chưa cấu hình', all: 'tin mọi header', proxies: 'tin 10.0.0.0/16' };
  return (
    <Stage label="X-Forwarded-For qua các tầng proxy">
      <Label x={20} y={30} size={18} weight={700}>
        {two ? 'Client → ALB → nginx → app' : 'Client → nginx → app'}
      </Label>
      <Label x={940} y={30} anchor="end" size={14} tone="muted">
        app: {TRUST_TXT[trust]}
      </Label>

      <Box x={20} y={56} w={170} h={130} title="Client" sub="người dùng · kẻ tấn công" tone="app" active={hot('c')}>
        <Pill x={12} y={52} text={USER} tone={s.who === 'user' ? 'app' : 'muted'} solid={s.who === 'user'} />
        <Pill x={12} y={84} text={ATK} tone={spoof ? 'danger' : 'muted'} solid={s.who === 'attacker'} />
      </Box>
      <Box x={250} y={56} w={160} h={130} title="ALB" sub={two ? `${ALB} · TLS` : '(không dùng)'} tone="net" active={hot('alb')} dim={!two} dashed={!two}>
        {two && <Pill x={12} y={52} text="nối XFF" tone="net" />}
      </Box>
      <Box x={470} y={56} w={160} h={130} title="nginx" sub={`${NGX}${two ? '' : ' · TLS'}`} tone="net" active={hot('ngx')}>
        <Pill x={12} y={52} text="nối XFF" tone="net" />
      </Box>
      <Box x={700} y={56} w={240} h={130} title="App :3000" sub={`remoteAddr = ${s.remote || '?'}`} tone="kernel" active={hot('app')}>
        <Pill x={12} y={52} text={`IP client = ${s.ip}`} tone={s.ipTone} solid={s.ip !== '?'} />
        <text x={12} y={102} className="box-sub">
          scheme = {s.scheme}
        </text>
      </Box>

      <Wire from={[190, 120]} to={[two ? 250 : 470, 120]} tone="app" arrow="end" />
      {two && <Wire from={[410, 120]} to={[470, 120]} tone="net" arrow="end" />}
      <Wire from={[630, 120]} to={[700, 120]} tone="net" arrow="end" />
      <line x1={XAT.c} x2={XAT.app} y1={LANE} y2={LANE} style={{ stroke: 'var(--line-2)', strokeWidth: 1.2, strokeDasharray: '2 6' }} />
      {s.pkt && <Packet key={s.pkt.key} x={XAT[s.pkt.at]} y={LANE} layers={s.pkt.layers} caption={s.pkt.caption} />}

      <Html x={20} y={250} w={200} h={118}>
        <CardView title="Client gửi" c={s.cards.c} />
      </Html>
      <Html x={240} y={250} w={210} h={118}>
        <CardView title={two ? 'ALB → nginx' : '(không có ALB)'} c={two ? s.cards.alb : undefined} />
      </Html>
      <Html x={470} y={250} w={230} h={118}>
        <CardView title="nginx → app" c={s.cards.ngx} />
      </Html>
      <Html x={720} y={250} w={220} h={118}>
        <div className={`minitable tone-${s.ipTone === 'danger' ? 'danger' : 'kernel'}`} style={{ height: '100%', padding: '4px 8px', fontSize: 13.5, lineHeight: 1.5 }}>
          <div style={{ fontWeight: 600 }}>App kết luận</div>
          <div style={{ color: 'var(--muted)' }}>{s.how || 'chưa nhận request'}</div>
          <div>
            IP: <b style={{ fontFamily: 'var(--mono)', color: `var(--c-${s.ipTone})` }}>{s.ip}</b>
          </div>
          <div>
            scheme: <b style={{ fontFamily: 'var(--mono)', color: s.scheme === 'http' ? 'var(--c-danger)' : undefined }}>{s.scheme}</b>
          </div>
        </div>
      </Html>

      <Html x={20} y={386} w={920} h={148}>
        <div className="minitable tone-app" style={{ height: '100%' }}>
          <div className="minitable-title" style={{ fontSize: 14 }}>
            Rate limit /login: 100 request/phút theo key IP
          </div>
          <table>
            <thead>
              <tr>
                <th>key</th>
                <th>đếm trong phút</th>
                <th>kết quả</th>
              </tr>
            </thead>
            <tbody>
              {s.buckets.length === 0 ? (
                <tr>
                  <td colSpan={3} className="minitable-empty">
                    (chưa có request)
                  </td>
                </tr>
              ) : (
                s.buckets.map((b, i) => (
                  <tr key={b.key} className={i === s.hlBucket ? 'is-hl' : undefined}>
                    <td>{b.key}</td>
                    <td>
                      <span style={{ display: 'inline-block', width: 120, height: 8, background: 'var(--panel-2)', borderRadius: 4, marginRight: 8, verticalAlign: 'middle' }}>
                        <span style={{ display: 'block', width: `${Math.min(100, b.n)}%`, height: 8, background: `var(--c-${b.tone})`, borderRadius: 4 }} />
                      </span>
                      {b.n}/100
                    </td>
                    <td style={{ color: `var(--c-${b.tone})` }}>{b.verdict}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần biết?</h2>
      <p>
        Gần như mọi backend production đều đứng sau ít nhất một reverse proxy: nginx, ALB, Cloudflare, Ingress controller, API gateway. Ngay khi đó,
        IP của socket không còn là IP người dùng. Mọi thứ dựa trên IP (rate limit, chống brute force, khoá tài khoản, log audit, geo-IP, allowlist
        admin) sẽ sai, hoặc tệ hơn: <b>bị kẻ tấn công điều khiển</b> nếu đọc header sai cách.
      </p>

      <h2>Cách hoạt động</h2>
      <ul>
        <li>Mỗi proxy kết thúc kết nối TCP và mở kết nối mới: IP nguồn = IP proxy.</li>
        <li>
          <code>X-Forwarded-For</code>: mỗi proxy nối IP của bên kết nối tới nó vào <b>cuối</b>. Đọc trái → phải là đường đi; chỉ phần bên phải do
          proxy của bạn viết.
        </li>
        <li>
          <code>X-Forwarded-Proto</code>, <code>X-Forwarded-Host</code> / <code>Host</code>: scheme và domain gốc, để app sinh URL và redirect đúng.
        </li>
        <li>
          Chuẩn <code>Forwarded</code> (RFC 7239) gộp cả ba; <b>PROXY protocol</b> dùng cho LB tầng 4 không đọc HTTP.
        </li>
        <li>
          Thuật toán đúng: nếu <code>remoteAddr</code> là proxy tin cậy, đi từ phải sang trái XFF, bỏ qua IP tin cậy, lấy IP đầu tiên không tin.
        </li>
      </ul>

      <h2>So sánh cách lấy IP</h2>
      <table>
        <thead>
          <tr>
            <th>Cách</th>
            <th>Người dùng thường</th>
            <th>Kẻ tấn công giả XFF</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>remoteAddr</td>
            <td>Sai: IP proxy cho tất cả</td>
            <td>Không giả được, nhưng chung xô với mọi người</td>
          </tr>
          <tr>
            <td>Phần tử đầu XFF</td>
            <td>Đúng</td>
            <td>Giả được hoàn toàn: lách rate limit, allowlist</td>
          </tr>
          <tr>
            <td>Từ phải, bỏ proxy tin cậy</td>
            <td>Đúng</td>
            <td>Đúng: ra IP thật của kẻ tấn công</td>
          </tr>
          <tr>
            <td>Phần tử thứ N từ phải (N = số tầng)</td>
            <td>Đúng nếu số tầng không đổi</td>
            <td>Đúng, nhưng sai ngay khi thêm/bớt một tầng proxy (CDN mới)</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp / hiểu nhầm</h2>
      <ul>
        <li>
          <b>Express <code>trust proxy = true</code></b>: tin mọi tầng, <code>req.ip</code> = phần tử trái nhất, giả được. Dùng số tầng hoặc dải IP.
        </li>
        <li>
          <b>ASP.NET quên KnownNetworks/KnownProxies</b>: mặc định chỉ tin loopback, nên header từ nginx ở máy khác bị bỏ qua và IP vẫn là proxy.{' '}
          <code>UseForwardedHeaders</code> phải đặt trước mọi middleware dùng IP/scheme.
        </li>
        <li>
          <b>Spring</b>: <code>internal-proxies</code> mặc định đã tin 10/8, 172.16/12, 192.168/16, 127/8. Ổn trong VPC, nhưng sai nếu proxy của bạn
          có IP công khai (Cloudflare): phải thêm dải đó.
        </li>
        <li>
          <b>nginx sau ALB đặt <code>X-Forwarded-Proto $scheme</code></b>: thành http, gây vòng lặp redirect.
        </li>
        <li>
          <b>Tin <code>X-Real-IP</code> / <code>True-Client-IP</code></b> mà không kiểm proxy nào đã đặt nó: cũng giả được như XFF.
        </li>
        <li>
          <b>Cổng app mở ra ngoài</b>: bỏ qua proxy và mọi quy tắc tin cậy.
        </li>
      </ul>

      <h2>Liên hệ thực tế: lệnh tự kiểm</h2>
      <pre>
        <code>{`# App thấy IP gì khi client tự gửi header giả? (cần endpoint debug in req.ip)
curl -s -H 'X-Forwarded-For: 1.2.3.4' https://api.shop.vn/debug/ip

# Lách rate limit được không? 120 request, mỗi cái một IP giả
for i in $(seq 1 120); do
  curl -s -o /dev/null -w '%{http_code}\\n' -H "X-Forwarded-For: 10.9.$((i/250)).$((i%250))" \\
    -X POST https://api.shop.vn/login -d '{}'
done | sort | uniq -c          # đúng: có ~20 dòng 429

# Xem header thật đến app (trên máy app)
sudo tcpdump -A -ni any 'tcp port 3000' | grep -i 'x-forwarded'

# App có lộ ra ngoài không?
nc -vz <ip-public-cua-may-app> 3000`}</code>
      </pre>

      <h2>Góc Junior: checklist khi đưa app ra sau proxy</h2>
      <ol>
        <li>Liệt kê các tầng proxy và dải IP của chúng.</li>
        <li>Cấu hình framework tin đúng các dải đó (không phải "tin tất cả").</li>
        <li>Kiểm proxy ngoài cùng ghi X-Forwarded-Proto/Host đúng; proxy bên trong chuyển tiếp chứ không ghi đè.</li>
        <li>Rate limit theo IP chỉ cho endpoint chưa đăng nhập; còn lại theo user/API key.</li>
        <li>Chặn truy cập trực tiếp tới cổng app, thử lại bằng curl có header giả.</li>
      </ol>
      <p>
        Bài liên quan: <a href="#/lesson/nginx">Nginx reverse proxy</a>, <a href="#/lesson/http-basics">HTTP cơ bản</a>,{' '}
        <a href="#/lesson/load-balancing">Load balancing</a>, <a href="#/lesson/rate-limiting">Rate limiting</a>,{' '}
        <a href="#/lesson/api-gateway">API gateway</a>, <a href="#/lesson/web-security">Bảo mật web</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'proxy-headers',
  section: 'net',
  order: 179,
  stage: 7,
  level: 'Junior',
  title: 'Reverse proxy & IP thật của client',
  short: 'X-Forwarded-For, Host, tin cậy',
  summary:
    'Sau load balancer, mọi request đều mang IP của proxy: X-Forwarded-For, X-Forwarded-Proto, PROXY protocol, cấu hình proxy tin cậy và lỗi giả mạo IP vượt rate limit.',
  code: [
    { name: 'server', lang: 'go', source: '', variants: SERVER, caption: 'Lấy IP client và scheme đúng cách' },
    { name: 'nginx.conf', lang: 'text', source: NGINX, caption: 'nginx: nối XFF, chuyển tiếp proto' },
  ],
  inputs: [
    {
      key: 'trust',
      label: 'App lấy IP client bằng cách',
      type: 'select',
      options: [
        { value: 'none', label: 'Chưa cấu hình (remoteAddr)' },
        { value: 'all', label: 'Tin mọi header (phần tử đầu XFF)' },
        { value: 'proxies', label: 'Chỉ tin proxy 10.0.0.0/16' },
      ],
    },
    {
      key: 'hops',
      label: 'Số tầng proxy',
      type: 'select',
      options: [
        { value: '2', label: '2 tầng: ALB + nginx' },
        { value: '1', label: '1 tầng: chỉ nginx' },
      ],
    },
    { key: 'spoof', label: 'Kẻ tấn công giả header', type: 'toggle', hint: 'Tự gửi X-Forwarded-For: 1.2.3.4' },
  ],
  defaults: { trust: 'none', hops: '2', spoof: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Client · rate limit' },
    { tone: 'net', label: 'Proxy · header' },
    { tone: 'kernel', label: 'App' },
    { tone: 'danger', label: 'Sai / bị giả mạo' },
    { tone: 'ok', label: 'Đúng' },
  ],
};

export default lesson;
