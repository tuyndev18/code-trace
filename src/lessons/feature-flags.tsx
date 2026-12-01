import type { CodeFile, InputValues, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Strategy = 'all' | 'percent' | 'internal';
type Panel = 'dash' | 'sticky' | 'outage' | 'types' | 'debt' | 'schema';

interface Row {
  k: string;
  on: string;
  off: string;
}
interface Pt {
  label: string;
  total: number;
  on: number | null;
}

interface S {
  pods: string[];
  flag: boolean;
  on: boolean;
  pct: number;
  internal: boolean;
  cfg: number;
  push: boolean;
  down: boolean;
  cold: boolean;
  focus: string[];
  panel: Panel;
  pts: Pt[];
  rows: Row[] | null;
  rowsHl: number[];
  bad: number;
  clock: string;
  status: string;
  tone: Tone;
}

/** Bốn người dùng mẫu. bucket = sha1("checkout-v2:" + id) 4 byte đầu (big-endian) mod 100, tính thật. */
const USERS: { id: string; b: number; hex: string }[] = [
  { id: 'u-1524', b: 0, hex: '8b1746e4' },
  { id: 'u-1141', b: 7, hex: 'a60e25af' },
  { id: 'u-1023', b: 33, hex: 'be2fa989' },
  { id: 'u-1014', b: 81, hex: '5fb80665' },
];

/** Số liệu nền: 1.200 lượt checkout/phút, 38.700 phiên vào giỏ/phút. */
const T = 1200;
const E0 = 0.3;
const EBUG = 8.3;

const STRAT_NAME: Record<Strategy, string> = {
  all: 'bật 100% một lần',
  percent: 'bật dần 1 → 10 → 50 → 100%',
  internal: 'nội bộ trước, rồi theo %',
};

const fmt = (n: number, d = 1) => n.toFixed(d).replace('.', ',');
const pctTxt = (n: number) => `${fmt(n, n < 1 && n > 0 ? 2 : 1)}%`;

function rows(onShare: number, on: { e: number; p99: number; cv: string }, off: { e: number; p99: number; cv: string } | null): Row[] {
  const nOn = Math.round(T * onShare);
  return [
    { k: 'Người dùng', on: `${onShare * 100}%`, off: off ? `${100 - onShare * 100}%` : '-' },
    { k: 'Checkout/phút', on: nOn.toLocaleString('vi-VN'), off: off ? (T - nOn).toLocaleString('vi-VN') : '-' },
    { k: 'Error rate', on: pctTxt(on.e), off: off ? pctTxt(off.e) : '-' },
    { k: 'p99', on: `${on.p99} ms`, off: off ? `${off.p99} ms` : '-' },
    { k: 'Chuyển đổi', on: on.cv, off: off ? off.cv : '-' },
  ];
}

/* ---------------- Code ---------------- */

const FLAGS_YAML = `# flags.yaml: cấu hình flag, review qua pull request như code
flags:
  checkout-v2:
    type: release              # release | ops | experiment | permission
    owner: team-checkout
    expires: 2026-12-31        # quá hạn → CI đỏ, tự tạo ticket gỡ flag
    on: true                   # kill switch: false → mọi người về luồng cũ
    default: false             # SDK chưa có cấu hình → dùng giá trị này
    rules:
      - segment: internal      # nhân viên (email @shop.vn) luôn bật
        serve: true
      - rollout:               # còn lại: theo % người dùng
          percentage: 10       # 0 → 1 → 10 → 50 → 100
          bucketBy: userId     # sha1("checkout-v2:" + userId) mod 100
    guard:                     # điều kiện dừng, kiểm tra mỗi 5 phút
      minSamples: 120          # nhóm bật đủ 120 checkout mới kết luận
      maxErrorRate: 0.03       # error nhóm bật > 3% → báo động
      maxP99Ms: 800            # p99 nhóm bật > 800 ms → báo động
  payments-enabled:
    type: ops                  # kill switch dài hạn, không hết hạn
    on: true
    default: true              # flag service lỗi vẫn phải bán hàng được
`;

const FLAGS: CodeFile['variants'] = {
  go: {
    file: 'flags.go',
    source: `// flags.go: đánh giá flag hoàn toàn trong RAM, chia nhóm ổn định
var cfg atomic.Pointer[Config] // bản cấu hình mới nhất «init»

func init() { go streamFlags("https://flags.internal/stream", &cfg) } // SSE đẩy thay đổi «init,stream»

func bucket(key, userID string) uint32 {
	sum := sha1.Sum([]byte(key + ":" + userID)) // flagKey làm muối: mỗi flag chọn nhóm khác «bucket»
	return binary.BigEndian.Uint32(sum[:4]) % 100 «bucket»
}

func Enabled(key string, u User) bool {
	f, ok := cfg.Load().Get(key) // đọc map trong RAM, không gọi mạng (Get chịu được nil) «eval»
	if !ok || !f.On { // chưa có cấu hình → default; On=false → kill switch «default,kill»
		return false // luồng cũ, đã được chứng minh «default,kill»
	}
	if u.Internal && f.ServeInternal { «internal»
		return true «internal»
	}
	return bucket(key, u.ID) < f.Percentage «rollout»
}

func checkout(w http.ResponseWriter, r *http.Request) {
	u := userFrom(r)
	on := Enabled("checkout-v2", u) «call»
	checkoutTotal.WithLabelValues(strconv.FormatBool(on)).Inc() «metric»
	if on {
		checkoutV2(w, r, u) «v2»
		return
	}
	checkoutV1(w, r, u) «v1»
}
`,
  },
  node: {
    file: 'flags.ts',
    source: `// flags.ts: đánh giá flag hoàn toàn trong RAM, chia nhóm ổn định
import { createHash } from 'node:crypto';

let cfg: FlagConfig | null = null; // bản cấu hình mới nhất «init»
streamFlags('https://flags.internal/stream', (c) => { cfg = c; }); // SSE đẩy thay đổi «init,stream»

function bucket(key: string, userId: string): number {
  const d = createHash('sha1').update(\`\${key}:\${userId}\`).digest(); // flagKey làm muối «bucket»
  return d.readUInt32BE(0) % 100; «bucket»
}

export function enabled(key: string, u: User): boolean {
  const f = cfg?.flags[key]; // đọc object trong RAM, không gọi mạng «eval»
  if (!f) return false; // chưa có cấu hình → mặc định an toàn: luồng cũ «default»
  if (!f.on) return false; // kill switch «kill»
  if (u.internal && f.serveInternal) return true; «internal»
  return bucket(key, u.id) < f.percentage; «rollout»
}

app.post('/checkout', async (req, res) => {
  const on = enabled('checkout-v2', req.user); «call»
  checkoutTotal.inc({ variant: on ? 'on' : 'off' }); «metric»
  if (on) return checkoutV2(req, res); «v2»
  return checkoutV1(req, res); «v1»
});
`,
  },
  java: {
    file: 'FeatureFlags.java',
    source: `// FeatureFlags.java: đánh giá flag hoàn toàn trong RAM, chia nhóm ổn định
@Component
public class FeatureFlags {
    private final AtomicReference<FlagConfig> cfg = new AtomicReference<>(); «init»

    public FeatureFlags(FlagStream stream) { stream.subscribe(cfg::set); } // SSE đẩy thay đổi «init,stream»

    static long bucket(String key, String userId) {
        try {
            byte[] d = MessageDigest.getInstance("SHA-1").digest((key + ":" + userId).getBytes(UTF_8)); «bucket»
            return Integer.toUnsignedLong(ByteBuffer.wrap(d).getInt()) % 100; «bucket»
        } catch (NoSuchAlgorithmException e) { throw new IllegalStateException(e); } // JDK luôn có SHA-1
    }

    public boolean enabled(String key, User u) {
        Flag f = Optional.ofNullable(cfg.get()).map(c -> c.flags().get(key)).orElse(null); // RAM «eval»
        if (f == null) return false; // chưa có cấu hình → mặc định an toàn «default»
        if (!f.on()) return false; // kill switch «kill»
        if (u.internal() && f.serveInternal()) return true; «internal»
        return bucket(key, u.id()) < f.percentage(); «rollout»
    }
}

// CheckoutController.java
@PostMapping("/checkout")
public Receipt checkout(@AuthenticationPrincipal User u, @RequestBody Cart cart) {
    boolean on = flags.enabled("checkout-v2", u); «call»
    meter.counter("checkout", "variant", on ? "on" : "off").increment(); «metric»
    return on ? checkoutV2.run(u, cart) «v2»
              : checkoutV1.run(u, cart); «v1»
}
`,
  },
  csharp: {
    file: 'FeatureFlags.cs',
    source: `// FeatureFlags.cs: đánh giá flag hoàn toàn trong RAM, chia nhóm ổn định
public sealed class FeatureFlags
{
    private volatile FlagConfig? _cfg; // bản cấu hình mới nhất «init»
    public FeatureFlags(FlagStream stream) => stream.OnChange += c => _cfg = c; // SSE đẩy thay đổi «init,stream»

    static uint Bucket(string key, string userId)
    {
        var d = SHA1.HashData(Encoding.UTF8.GetBytes($"{key}:{userId}")); // flagKey làm muối «bucket»
        return BinaryPrimitives.ReadUInt32BigEndian(d) % 100; «bucket»
    }

    public bool Enabled(string key, User u)
    {
        var f = _cfg?.Flags.GetValueOrDefault(key); // đọc trong RAM, không gọi mạng «eval»
        if (f is null) return false; // chưa có cấu hình → mặc định an toàn «default»
        if (!f.On) return false; // kill switch «kill»
        if (u.Internal && f.ServeInternal) return true; «internal»
        return Bucket(key, u.Id) < f.Percentage; «rollout»
    }
}

app.MapPost("/checkout", (User u, Cart cart, FeatureFlags flags) =>
{
    var on = flags.Enabled("checkout-v2", u); «call»
    CheckoutTotal.Add(1, new KeyValuePair<string, object?>("variant", on ? "on" : "off")); «metric»
    return on ? CheckoutV2.Run(u, cart) «v2»
              : CheckoutV1.Run(u, cart); «v1»
});
`,
  },
  rust: {
    file: 'flags.rs',
    source: `// flags.rs: đánh giá flag hoàn toàn trong RAM, chia nhóm ổn định
static CFG: ArcSwapOption<FlagConfig> = ArcSwapOption::const_empty(); «init»
// lúc khởi động: tokio::spawn(stream_flags(URL, &CFG)) nhận thay đổi qua SSE «init,stream»

fn bucket(key: &str, user_id: &str) -> u32 {
    let d = Sha1::digest(format!("{key}:{user_id}")); // flagKey làm muối «bucket»
    u32::from_be_bytes([d[0], d[1], d[2], d[3]]) % 100 «bucket»
}

pub fn enabled(key: &str, u: &User) -> bool {
    let cfg = CFG.load(); // đọc trong RAM, không gọi mạng «eval»
    let Some(f) = cfg.as_ref().and_then(|c| c.flags.get(key)) else {
        return false; // chưa có cấu hình → mặc định an toàn «default»
    };
    if !f.on { return false; } // kill switch «kill»
    if u.internal && f.serve_internal { return true; } «internal»
    bucket(key, &u.id) < f.percentage «rollout»
}

async fn checkout(user: User, Json(cart): Json<Cart>) -> Result<Json<Receipt>, AppError> {
    let on = enabled("checkout-v2", &user); «call»
    counter!("checkout_total", "variant" => if on { "on" } else { "off" }).increment(1); «metric»
    if on { checkout_v2(&user, cart).await } «v2»
    else { checkout_v1(&user, cart).await } «v1»
}
`,
  },
};

/* ---------------- Build ---------------- */

function build(inputs: InputValues) {
  const st: Strategy = (['all', 'percent', 'internal'] as const).includes(inputs.strategy as Strategy)
    ? (inputs.strategy as Strategy)
    : 'percent';
  const bug = inputs.bug === undefined ? true : Boolean(inputs.bug);
  const stop = inputs.stop === 'rollback' ? 'rollback' : 'kill';

  const r = recorder<S>({
    pods: Array(6).fill('v41'),
    flag: false,
    on: false,
    pct: 0,
    internal: false,
    cfg: 16,
    push: false,
    down: false,
    cold: false,
    focus: [],
    panel: 'dash',
    pts: [{ label: 'v41', total: E0, on: null }],
    rows: null,
    rowsHl: [],
    bad: 0,
    clock: 'Thứ 3 09:00',
    status: 'v41 đang chạy · checkout cũ (v1)',
    tone: 'app',
  });
  const s = r.state;
  const reset = () => {
    s.push = false;
    s.focus = [];
  };

  /* ---- Phần chung: deploy ≠ release ---- */
  r.step({
    title: 'Checkout mới viết xong: đưa lên thế nào?',
    note: (
      <>
        <p>
          Shop đang chạy bản <b>v41</b> trên 30 pod, 1.200 lượt checkout mỗi phút, error rate nền <b>0,3%</b>. Đội vừa viết lại toàn bộ
          luồng checkout (v2): gộp 3 trang thành 1, tính phí ship ngay trong giỏ.
        </p>
        <p>
          Cách cũ: merge vào nhánh chính, deploy, và <i>deploy chính là release</i>. Mọi người dùng nhận v2 cùng lúc, nếu hỏng thì phải
          deploy lại bản cũ. Bài này tách hai việc đó ra bằng <b>feature flag</b>: một câu <code>if</code> mà giá trị điều khiển được từ
          bên ngoài, lúc runtime, theo từng người dùng.
        </p>
      </>
    ),
    code: 'flags:@v1',
    log: log.app('deploy/api v41 · 30/30 pod ready · checkout error 0.30%'),
  });

  r.step(
    {
      title: 'Deploy v42: code mới có mặt, flag đang tắt',
      note: (
        <>
          <p>
            v42 chứa cả checkout cũ và mới, rẽ nhánh bằng <code>Enabled("checkout-v2", user)</code>. Flag được tạo với giá trị{' '}
            <b>tắt</b>, nên sau khi 30 pod chạy v42 vẫn <b>0%</b> người dùng thấy v2. Error rate vẫn 0,3%.
          </p>
          <p>
            Đây là <b>deploy ≠ release</b>: deploy là đưa code lên máy (việc của pipeline, làm nhiều lần mỗi ngày, rủi ro thấp vì hành vi
            không đổi); release là cho người dùng thấy tính năng (quyết định sản phẩm, làm từ từ). Nhờ vậy code dở dang vẫn merge vào
            nhánh chính hằng ngày (trunk-based) thay vì sống 2 tháng trên một nhánh riêng rồi merge một cục.
          </p>
        </>
      ),
      code: 'flags:@call,@v1',
      log: [log.os('rollout deploy/api v42: 30/30 updated'), log.app('flag checkout-v2 created: on=false default=false')],
    },
    (s) => {
      s.pods = Array(6).fill('v42');
      s.flag = true;
      s.cfg = 17;
      s.pts.push({ label: 'deploy', total: E0, on: null });
      s.clock = 'Thứ 3 10:00';
      s.status = 'v42 đã deploy · flag tắt · 0% thấy checkout mới';
      s.tone = 'ok';
    },
  );

  r.step(
    {
      title: 'Cấu hình flag là dữ liệu, sống ở flag service',
      note: (
        <>
          <p>
            Flag không nằm trong biến môi trường hay file đóng trong image: đổi những thứ đó lại phải deploy. Nó nằm ở <b>flag service</b>{' '}
            (LaunchDarkly, Unleash, Flagsmith, flagd…), có giao diện, phân quyền và audit log: ai bật, lúc nào, từ bao nhiêu lên bao nhiêu.
          </p>
          <p>
            Ba trường hay bị bỏ qua nhưng quan trọng nhất: <code>owner</code> (ai chịu trách nhiệm gỡ), <code>expires</code> (flag release
            phải chết) và <code>default</code> (giá trị khi không đọc được cấu hình). <code>on</code> là công tắc tổng: tắt nó thì mọi luật
            bên dưới bị bỏ qua.
          </p>
        </>
      ),
      code: 'flags.yaml:3-8',
      log: log.app('GET /api/flags/checkout-v2 → {on:false, rules:2, version:17}'),
    },
    () => {},
  );

  r.step(
    {
      title: 'SDK giữ cấu hình trong RAM, nhận thay đổi qua stream',
      note: (
        <>
          <p>
            30 pod × 400 request/giây = <b>12.000 lần đánh giá flag mỗi giây</b>. Nếu mỗi lần gọi mạng sang flag service (2 ms) thì mọi
            request chậm thêm 2 ms, và flag service thành điểm chết chung: nó chậm là checkout chậm.
          </p>
          <p>
            Vì vậy SDK tải toàn bộ cấu hình một lần lúc khởi động, giữ trong RAM, rồi mở một kết nối <b>SSE/streaming</b> để nhận thay đổi
            (hoặc polling mỗi 30 giây). Đánh giá flag chỉ là đọc map và băm chuỗi: cỡ <b>1 µs</b>, không I/O. Thay đổi trên giao diện tới
            mọi pod trong 1–2 giây.
          </p>
        </>
      ),
      code: 'flags:@init,@stream,@eval',
      log: [log.net('SSE /stream: 30 subscribers'), log.app('flag eval p99 = 0.9µs (in-memory)')],
    },
    (s) => {
      s.push = true;
    },
  );

  reset();
  r.step(
    {
      title: 'Chia người dùng vào 100 bucket',
      note: (
        <>
          <p>
            “Bật cho 10%” nghĩa là chọn <i>người</i> nào? SDK tính <code>sha1("checkout-v2:" + userId)</code>, lấy 4 byte đầu thành số
            nguyên rồi <code>mod 100</code>: mỗi người dùng rơi vào một bucket 0–99 cố định. Rollout 10% nghĩa là bucket 0–9 được bật.
          </p>
          <p>
            Bốn người mẫu (số tính thật): u-1524 → <code>0x8b1746e4</code> mod 100 = <b>0</b>, u-1141 → <b>7</b>, u-1023 → <b>33</b>,
            u-1014 → <b>81</b>. Hash phân bố đều nên mỗi bucket chứa ~1% người dùng. Mọi SDK (Go, Node, Java…) phải dùng{' '}
            <b>cùng một công thức</b>, nếu không cùng một người sẽ được bật ở service này và tắt ở service kia.
          </p>
        </>
      ),
      code: 'flags:@bucket',
      log: USERS.map((u) => log.app(`sha1(checkout-v2:${u.id})[0:4]=0x${u.hex} → bucket ${u.b}`)),
    },
    (s) => {
      s.focus = USERS.map((u) => u.id);
    },
  );

  r.step(
    {
      title: 'Sticky: một người luôn ở cùng một nhóm',
      note: (
        <>
          <p>
            Cách sai hay gặp: <code>Math.random() &lt; 0.10</code> cho mỗi request. Luồng checkout có ~5 lần tải trang/API, mỗi lần tung
            đồng xu lại: xác suất một người thấy <b>cả hai</b> giao diện trong một lần mua là 1 − 0,9⁵ − 0,1⁵ ≈ <b>41%</b>. Giỏ hàng v2 gửi
            dữ liệu mà bước thanh toán v1 không hiểu, và số liệu so sánh trở nên vô nghĩa vì không ai thuộc hẳn nhóm nào.
          </p>
          <p>
            Với hash, u-1524 (bucket 0) bật ở mọi request, u-1014 (bucket 81) tắt ở mọi request. Hai tính chất nữa: tăng % chỉ{' '}
            <b>thêm</b> người (bucket &lt; 10 chứa bucket &lt; 1), không đổi nhóm người cũ; và vì flagKey nằm trong chuỗi băm, flag khác
            chọn 1% khác (cùng u-1524, flag <code>new-search</code> cho bucket 80), nên không có một nhóm “chuột bạch” chịu mọi bản thử.
          </p>
        </>
      ),
      code: 'flags:@rollout',
      log: [log.warn('random(): u-1524 thấy v1,v2,v1,v1,v2'), log.ok('hash: u-1524 → v2 ×5 · u-1014 → v1 ×5')],
    },
    (s) => {
      s.panel = 'sticky';
      s.focus = ['u-1524', 'u-1014'];
    },
  );

  r.step(
    {
      title: 'Gắn nhãn variant vào metric',
      note: (
        <>
          <p>
            Muốn biết v2 có tốt hơn không thì phải đo <b>riêng</b> nhóm bật và nhóm tắt, trong cùng khoảng thời gian, cùng loại người dùng.
            Mỗi request checkout tăng counter có nhãn <code>variant="on|off"</code>; dashboard chia error rate, p99 và tỉ lệ chuyển đổi
            theo nhãn đó.
          </p>
          <p>
            Không có bước này, ở 1% bạn chỉ nhìn được số tổng, và số tổng gần như không nhúc nhích dù v2 hỏng nặng (bạn sẽ thấy ngay sau
            đây). Nhớ giữ nhãn ít giá trị (on/off), đừng gắn userId vào metric.
          </p>
        </>
      ),
      code: 'flags:@metric',
      log: log.app('checkout_total{variant="off"} 1200/min · {variant="on"} 0/min'),
    },
    (s) => {
      s.panel = 'dash';
      s.focus = [];
      s.rows = rows(0, { e: 0, p99: 0, cv: '-' }, { e: E0, p99: 420, cv: '3,1%' }).map((x, i) => (i >= 2 ? { ...x, on: '-' } : x));
    },
  );

  r.step(
    {
      title: 'Viết kế hoạch phát hành và điều kiện dừng trước',
      note: (
        <>
          <p>
            Điều kiện dừng phải viết ra <b>trước</b> khi bật, không quyết lúc 2 giờ sáng. Kế hoạch: {STRAT_NAME[st]}. Guard: khi nhóm bật
            có ít nhất <b>120 checkout</b>, error rate &gt; 3% hoặc p99 &gt; 800 ms thì báo động.
          </p>
          <p>
            Vì sao cần ngưỡng mẫu tối thiểu? Với error nền 0,3%, 100 checkout chỉ kỳ vọng 0,3 lỗi. Một lỗi ngẫu nhiên đã là 1%: so tỉ lệ
            trên vài chục mẫu sẽ báo động giả liên tục. Với 120 mẫu, nhóm khoẻ vượt 3% (≥ 4 lỗi) có xác suất ~0,06%; nhóm có bug 8% thì
            gần như chắc chắn vượt.
          </p>
        </>
      ),
      code: 'flags.yaml:12-18',
      log: log.app(`release plan: ${STRAT_NAME[st]} · guard minSamples=120 maxErrorRate=3%`),
    },
    () => {},
  );

  /* ---- Vòng 0: nội bộ ---- */
  if (st === 'internal') {
    r.step(
      {
        title: 'Vòng 0: bật cho nhân viên',
        note: (
          <>
            <p>
              Luật đầu tiên: segment <code>internal</code> (email @shop.vn) luôn bật. 150 nhân viên dùng checkout mới khi tự mua hàng
              (dogfooding). Rollout % vẫn là 0 nên khách hàng chưa ai thấy. Luật được duyệt theo thứ tự: khớp luật nào trước thì trả luôn.
            </p>
            <p>Đây là vòng rẻ nhất để bắt lỗi giao diện, lỗi luồng hiển nhiên: người gặp lỗi là đồng nghiệp, họ báo thẳng vào kênh chat.</p>
          </>
        ),
        code: 'flags:@internal',
        log: log.app('checkout-v2: on=true · internal → true · rollout 0%'),
      },
      (s) => {
        s.on = true;
        s.internal = true;
        s.cfg = 18;
        s.push = true;
        s.clock = 'Thứ 3 11:00';
        s.pts.push({ label: 'nội bộ', total: E0, on: 0 });
        s.status = 'Vòng 0: 150 nhân viên dùng checkout mới';
        s.tone = 'kernel';
      },
    );
    reset();
    r.step(
      {
        title: '2 ngày dogfood: 46 đơn, 0 lỗi',
        note: bug ? (
          <>
            <p>
              Nhân viên đặt 46 đơn, không lỗi nào, chỉ góp 2 ý về giao diện. Nhưng v2 thật ra có bug: nó gọi API phí ship với{' '}
              <code>ward_code</code> lấy từ địa chỉ đã lưu, và địa chỉ lưu <b>trước 2021</b> không có trường này. Tài khoản nhân viên đều
              mới, địa chỉ đủ trường, nên không ai chạm vào bug.
            </p>
            <p>
              Bài học: vòng nội bộ bắt lỗi luồng, không bắt được lỗi phụ thuộc <b>hình dạng dữ liệu thật</b> của khách cũ. Vì vậy vẫn phải
              mở dần theo % khách thật.
            </p>
          </>
        ) : (
          <>
            <p>
              Nhân viên đặt 46 đơn, không lỗi nào, góp 2 ý về giao diện (sửa trong ngày, deploy bình thường vì flag vẫn đóng với khách).
            </p>
            <p>
              150 nhân viên vẫn khác khách thật: tài khoản mới, ít dữ liệu cũ, mạng văn phòng nhanh. Qua vòng 0 chưa phải bằng chứng, chỉ
              là loại bỏ lỗi hiển nhiên. Bước tiếp theo vẫn là 1% khách thật.
            </p>
          </>
        ),
        code: 'flags.yaml:10-11',
        log: log.ok('internal: 46 orders · 0 errors · 2 UX feedback'),
      },
      (s) => {
        s.rows = rows(0, { e: 0, p99: 390, cv: '-' }, { e: E0, p99: 420, cv: '3,1%' }).map((x, i) =>
          i === 0 ? { ...x, on: '150 NV' } : i === 1 ? { ...x, on: '46 đơn/2 ngày' } : x,
        );
        s.clock = 'Thứ 5 11:00';
      },
    );
  }

  /* ---- Bật cho khách ---- */
  let detectAt = 0; // phút
  let exposure = 0; // tỉ lệ người dùng bị bug
  if (st === 'all') {
    r.step(
      {
        title: 'Bật 100% một lần',
        note: (
          <>
            <p>
              Đổi <code>percentage</code> từ 0 lên 100. Trong 2 giây mọi pod nhận cấu hình mới, cả 4 người mẫu và tất cả 1.200 checkout
              mỗi phút chuyển sang v2. Không cần deploy, đúng, nhưng đây là release kiểu “big bang”, chỉ khác là nhanh hơn.
            </p>
            <p>Lưu ý: từ giờ không còn nhóm tắt. Mọi so sánh chỉ có thể là “trước” và “sau”.</p>
          </>
        ),
        code: 'flags.yaml:13',
        log: log.app('checkout-v2: percentage 0 → 100 (by an.nguyen)'),
      },
      (s) => {
        s.on = true;
        s.pct = 100;
        s.cfg++;
        s.push = true;
        s.clock = 'Thứ 5 14:00';
        s.pts.push({ label: '100%', total: E0, on: null });
        s.status = 'checkout-v2 = 100%';
        s.tone = 'kernel';
      },
    );
    reset();
    if (bug) {
      exposure = 1;
      detectAt = 4;
      r.step(
        {
          title: '2 phút sau: alert error rate bắn',
          note: (
            <>
              <p>
                8% khách có địa chỉ lưu trước 2021 bị lỗi 500 ở bước tính phí ship. Error rate tổng nhảy từ 0,3% lên <b>8,3%</b>: khoảng{' '}
                <b>96 đơn hỏng mỗi phút</b>. Alert <code>error_rate &gt; 1% for 2m</code> bắn sau đúng 2 phút, đã có ~192 đơn hỏng thêm.
              </p>
              <p>Không có nhóm tắt để so, nhưng thời điểm khớp hoàn toàn với lúc bật flag.</p>
            </>
          ),
          code: 'flags:@metric',
          log: [log.warn('ALERT CheckoutErrorRate 8.3% > 1% for 2m'), log.warn('shipping-fee 400: ward_code is required')],
        },
        (s) => {
          s.pts.push({ label: '+2 phút', total: EBUG, on: EBUG });
          s.rows = rows(1, { e: EBUG, p99: 460, cv: '2,8%' }, null);
          s.rowsHl = [2];
          s.bad = Math.round(T * (EBUG - E0) / 100 * 2);
          s.clock = 'Thứ 5 14:02';
          s.status = 'ALERT: error rate 8,3% · 96 đơn hỏng/phút';
          s.tone = 'danger';
        },
      );
      r.step(
        {
          title: 'Phút thứ 4: tìm ra thủ phạm',
          note: (
            <>
              <p>
                On-call mở dashboard, thấy annotation “checkout-v2 → 100%” lúc 14:00 trùng điểm gãy. Log cho thấy lỗi
                <code>ward_code is required</code> chỉ ở đường v2. Mất 4 phút để chắc chắn: <b>{Math.round(T * 0.08 * 4)}</b> đơn hỏng
                thêm.
              </p>
              <p>
                Đây là lý do flag service phải ghi audit log và đẩy annotation vào Grafana: khi số liệu gãy, câu hỏi đầu tiên là “vừa có
                gì thay đổi?”, và thay đổi flag cũng là thay đổi production như deploy.
              </p>
            </>
          ),
          code: 'flags.yaml:7',
          log: log.app('audit: 14:00:03 checkout-v2 percentage 0→100 by an.nguyen'),
        },
        (s) => {
          s.pts.push({ label: '+4 phút', total: EBUG, on: EBUG });
          s.bad = Math.round(T * 0.08 * 4);
          s.clock = 'Thứ 5 14:04';
          s.status = 'Thủ phạm: checkout-v2 (địa chỉ cũ thiếu ward_code)';
        },
      );
    } else {
      r.step(
        {
          title: 'Chỉ số ổn: lần này may mắn',
          note: (
            <>
              <p>
                Error 0,3%, p99 410 ms, chuyển đổi 3,4%. Không có gì gãy. Nhưng rủi ro không biến mất, nó chỉ không xảy ra: nếu có bug thì
                100% khách gặp nó ngay phút đầu.
              </p>
              <p>
                Với 1.200 checkout/phút, một bug làm hỏng 8% đơn sẽ là ~96 đơn mỗi phút. Ở 1% thì chỉ ~1 đơn mỗi phút trong lúc chờ guard
                kết luận. Rollout dần không làm code tốt hơn, nó giới hạn <b>bán kính vụ nổ</b>.
              </p>
            </>
          ),
          code: 'flags:@metric',
          log: log.ok('checkout error 0.30% · p99 410ms'),
        },
        (s) => {
          s.pts.push({ label: '+1 giờ', total: E0, on: E0 });
          s.rows = rows(1, { e: E0, p99: 410, cv: '3,4%' }, null);
          s.clock = 'Thứ 5 15:00';
          s.status = 'v2 = 100% · chỉ số ổn';
          s.tone = 'ok';
        },
      );
      r.step(
        {
          title: 'Không có nhóm đối chứng: v2 có tốt hơn không?',
          note: (
            <>
              <p>
                Chuyển đổi 3,4% so với 3,1% tuần trước. Có phải nhờ v2? Không biết: tuần này có đợt giảm giá 11/11, thời tiết, chiến dịch
                quảng cáo… đều đổi cùng lúc. So “trước/sau” trộn mọi thứ vào nhau.
              </p>
              <p>
                Nếu giữ 50/50 trong một ngày, hai nhóm cùng chịu đợt giảm giá, khác nhau đúng một thứ là checkout. Đó là lý do flag kiểu
                experiment luôn giữ nhóm đối chứng, và bật 100% ngay là bỏ đi cơ hội đo duy nhất.
              </p>
            </>
          ),
          code: 'flags:@metric',
          log: log.warn('conversion 3.4% vs last week 3.1% · no control group'),
        },
        (s) => {
          s.rowsHl = [4];
          s.clock = 'Thứ 6 15:00';
        },
      );
      r.step(
        {
          title: 'Cứu vãn phép đo: giữ lại 5% holdback',
          note: (
            <>
              <p>
                Đội hạ <code>percentage</code> về 95: bucket 95–99 quay lại v1 và làm nhóm đối chứng (holdback) trong 2 tuần. Người dùng
                bucket 0–94 không bị đổi gì, vì bucket cố định. u-1014 (bucket 81) vẫn ở v2.
              </p>
              <p>
                Cái giá: 5% người dùng bị đổi giao diện một lần (v2 → v1), nhánh v1 phải sống thêm 2 tuần, và 5% chỉ có ~1.900 phiên/phút nên
                cần vài giờ mới đủ ~53.000 phiên để thấy chênh 0,3 điểm chuyển đổi. Rẻ hơn nhiều nếu ngay từ đầu đi theo nấc và giữ 50/50 một
                ngày.
              </p>
            </>
          ),
          code: 'flags.yaml:13',
          log: log.app('checkout-v2: percentage 100 → 95 (holdback 5%, 14 ngày)'),
        },
        (s) => {
          s.pct = 95;
          s.cfg++;
          s.push = true;
          s.focus = ['u-1014'];
          s.pts.push({ label: 'giữ 5%', total: E0, on: E0 });
          s.rows = rows(0.95, { e: E0, p99: 410, cv: '3,4%' }, { e: E0, p99: 420, cv: '3,1%' });
          s.clock = 'Thứ 6 16:00';
          s.status = 'Holdback: 95% v2 · 5% v1 làm đối chứng';
        },
      );
      reset();
    }
  } else {
    r.step(
      {
        title: 'Bật 1%: bucket 0',
        note: (
          <>
            <p>
              <code>percentage: 1</code>: chỉ bucket 0 được bật. u-1524 (bucket 0) từ request kế tiếp thấy checkout mới, ba người còn lại
              không đổi. 1% của 1.200 là <b>12 checkout mỗi phút</b> đi qua v2.
            </p>
            <p>
              Vì sao 1% chứ không phải 10%? Lúc này chưa biết gì về v2 trên dữ liệu thật; 1% là đủ để lỗi lộ ra mà người bị ảnh hưởng ít
              nhất có thể.
            </p>
          </>
        ),
        code: 'flags.yaml:12-14',
        log: log.app('checkout-v2: percentage 0 → 1'),
      },
      (s) => {
        s.on = true;
        s.pct = 1;
        s.cfg++;
        s.push = true;
        s.focus = ['u-1524'];
        s.clock = 'Thứ 5 14:00';
        s.pts.push({ label: '1%', total: E0, on: null });
        s.rows = rows(0.01, { e: 0, p99: 0, cv: '-' }, { e: E0, p99: 420, cv: '3,1%' }).map((x, i) => (i >= 2 ? { ...x, on: 'chưa đủ mẫu' } : x));
        s.status = 'checkout-v2 = 1% (12 checkout/phút)';
        s.tone = 'kernel';
      },
    );
    reset();
    if (bug) {
      exposure = 0.01;
      detectAt = 10;
      r.step(
        {
          title: 'Sau 10 phút: số tổng vẫn xanh',
          note: (
            <>
              <p>
                Nhìn đường tổng: 0,3% → <b>0,38%</b>. Alert <code>error_rate &gt; 1%</code> im lặng, và mắt người nhìn đồ thị cũng không
                thấy gì. Lỗi của 1% bị <b>pha loãng</b> trong 99% khoẻ mạnh: 0,99 × 0,3% + 0,01 × 8,3% = 0,38%.
              </p>
              <p>Nếu chỉ có dashboard tổng, bạn sẽ yên tâm tăng lên 10%, rồi 50%, và phát hiện ra lỗi khi nó đã to.</p>
            </>
          ),
          code: 'flags:@metric',
          log: log.ok('checkout error_rate (all) 0.38% < 1% · alert OK'),
        },
        (s) => {
          s.pts.push({ label: '+10 phút', total: E0 * 0.99 + EBUG * 0.01, on: EBUG });
          s.clock = 'Thứ 5 14:10';
          s.status = 'Số tổng 0,38%: dưới ngưỡng alert 1%';
          s.tone = 'ok';
        },
      );
      r.step(
        {
          title: 'Tách theo variant: 8,3% so với 0,3%',
          note: (
            <>
              <p>
                Guard kiểm tra lần hai: nhóm bật đã có <b>120 checkout</b> (12/phút × 10 phút), <b>10 lỗi = 8,3%</b>, gấp ~28 lần nhóm
                tắt và vượt ngưỡng 3%. Báo động. Log nhóm bật: <code>shipping-fee 400: ward_code is required</code>, toàn bộ từ khách có
                địa chỉ lưu trước 2021.
              </p>
              <p>
                Thiệt hại tới lúc này: 12 × 8% × 10 phút ≈ <b>10 đơn</b> hỏng thêm. Cùng bug đó ở 100% sẽ là 96 đơn mỗi phút.
              </p>
            </>
          ),
          code: 'flags.yaml:15-17',
          log: [log.warn('guard checkout-v2: on 8.3% (n=120) > 3% · off 0.30%'), log.warn('shipping-fee 400: ward_code is required')],
        },
        (s) => {
          s.rows = rows(0.01, { e: EBUG, p99: 460, cv: '2,9%' }, { e: E0, p99: 420, cv: '3,1%' });
          s.rowsHl = [2];
          s.bad = Math.round(T * 0.01 * 0.08 * 10);
          s.status = 'Guard: nhóm bật 8,3% > 3% → báo động';
          s.tone = 'danger';
        },
      );
    } else {
      r.step(
        {
          title: '1% sau 30 phút: khoẻ, nhưng chưa nói được gì về chuyển đổi',
          note: (
            <>
              <p>
                360 checkout qua v2: error 0,28% (1 lỗi) so với 0,30%, p99 410 so với 420 ms. Guard qua. Còn chuyển đổi 3,3% so với 3,1%
                thì <b>chưa có ý nghĩa</b>.
              </p>
              <p>
                Muốn phân biệt 3,1% với 3,4% (chênh 0,3 điểm) cần khoảng 16·p(1−p)/δ² ≈ <b>53.000 phiên mỗi nhóm</b>. 1% chỉ có ~390 phiên
                mỗi phút: phải đợi hơn 2 giờ. Nấc 1% để bắt lỗi to; đo tác động kinh doanh là việc của nấc lớn hơn.
              </p>
            </>
          ),
          code: 'flags:@metric',
          log: log.ok('guard ok: on 0.28% (n=360) · p99 410ms'),
        },
        (s) => {
          s.pts.push({ label: '+30 phút', total: E0, on: 0.28 });
          s.rows = rows(0.01, { e: 0.28, p99: 410, cv: '3,3% (?)' }, { e: E0, p99: 420, cv: '3,1%' });
          s.rowsHl = [4];
          s.clock = 'Thứ 5 14:30';
          s.status = '1% khoẻ · guard qua';
          s.tone = 'ok';
        },
      );
      r.step(
        {
          title: 'Lên 10%: người cũ giữ nguyên nhóm',
          note: (
            <>
              <p>
                <code>percentage: 10</code> → bucket 0–9. u-1141 (bucket 7) được thêm vào; u-1524 vẫn bật vì bucket 0 &lt; 10. Không ai
                đang ở v2 bị đẩy về v1: đây là lợi ích của bucket cố định so với chọn ngẫu nhiên lại mỗi nấc.
              </p>
              <p>
                Sau 1 giờ: 232.000 phiên ở nhóm bật, đủ để thấy chuyển đổi <b>3,4% so với 3,1%</b> là khác biệt thật. p99 410 so với 420 ms.
              </p>
            </>
          ),
          code: 'flags:@rollout',
          log: log.app('checkout-v2: percentage 1 → 10'),
        },
        (s) => {
          s.pct = 10;
          s.cfg++;
          s.push = true;
          s.focus = ['u-1141'];
          s.pts.push({ label: '10%', total: E0, on: 0.31 });
          s.rows = rows(0.1, { e: 0.31, p99: 410, cv: '3,4%' }, { e: E0, p99: 420, cv: '3,1%' });
          s.rowsHl = [4];
          s.clock = 'Thứ 5 15:30';
          s.status = '10% · chuyển đổi 3,4% vs 3,1%';
        },
      );
      reset();
      r.step(
        {
          title: '50% trong một ngày: chịu tải thật',
          note: (
            <>
              <p>
                Bucket 0–49, u-1023 (bucket 33) vào nhóm bật. Giữ 50% qua một chu kỳ ngày đầy đủ, gồm giờ cao điểm 20–22h. Một số lỗi chỉ
                lộ ra khi tải lớn: v2 gọi API phí ship ngay trong giỏ, nên ở 50% API đó nhận gấp 5 lần lượt gọi so với nấc 10%.
              </p>
              <p>
                Theo dõi cả <b>phụ thuộc</b> chứ không chỉ checkout: p99 của shipping-fee lên 180 ms, vẫn trong ngân sách. Nếu cần, đây là
                lúc phát hiện và tăng cache trước khi lên 100%.
              </p>
            </>
          ),
          code: 'flags.yaml:13',
          log: [log.app('checkout-v2: percentage 10 → 50'), log.ok('shipping-fee p99 180ms (budget 300ms)')],
        },
        (s) => {
          s.pct = 50;
          s.cfg++;
          s.push = true;
          s.focus = ['u-1023'];
          s.pts.push({ label: '50%', total: E0, on: 0.3 });
          s.rows = rows(0.5, { e: 0.3, p99: 415, cv: '3,4%' }, { e: E0, p99: 425, cv: '3,1%' });
          s.rowsHl = [];
          s.clock = 'Thứ 6 15:30';
          s.status = '50% qua một ngày cao điểm · ổn';
        },
      );
      reset();
      r.step(
        {
          title: '100%: phát hành xong, nhưng flag chưa xong',
          note: (
            <>
              <p>
                u-1014 (bucket 81) cuối cùng cũng thấy checkout mới. Từ lúc deploy tới lúc release xong mất 3 ngày, nhưng tại mọi thời điểm
                có thể quay lui trong 2 giây.
              </p>
              <p>
                Flag vẫn còn trong code, nhánh v1 vẫn còn. Giữ thêm 1–2 tuần làm đường lui, sau đó <b>phải gỡ</b>: phần cuối bài nói vì sao.
              </p>
            </>
          ),
          code: 'flags:@v2',
          log: log.ok('checkout-v2: percentage 50 → 100'),
        },
        (s) => {
          s.pct = 100;
          s.cfg++;
          s.push = true;
          s.focus = ['u-1014'];
          s.pts.push({ label: '100%', total: E0, on: E0 });
          s.rows = rows(1, { e: 0.3, p99: 410, cv: '3,4%' }, null);
          s.clock = 'Thứ 2 10:00';
          s.status = 'checkout-v2 = 100% · release xong';
        },
      );
      reset();
    }
  }

  /* ---- Dừng (chỉ khi có bug) ---- */
  if (bug) {
    const perMin = T * exposure * 0.08;
    if (stop === 'kill') {
      const total = Math.round(perMin * (detectAt + 5 / 60));
      r.step(
        {
          title: 'Kill switch: tắt flag, 5 giây sau mọi pod về v1',
          note: (
            <>
              <p>
                On-call bấm tắt <code>checkout-v2</code> (<code>on: false</code>). Flag service đẩy cấu hình v{s.cfg + 1} qua stream, 30 pod
                nhận trong ~2 giây, request kế tiếp đã đi nhánh v1. Không build, không deploy, không restart pod.
              </p>
              <p>
                Tổng thiệt hại: ~<b>{total}</b> đơn hỏng thêm. Thời gian khắc phục (bấm → hết lỗi) gần như bằng 0, nên thiệt hại chỉ còn
                phụ thuộc vào việc phát hiện nhanh tới đâu. v42 vẫn chạy, các thay đổi khác trong v42 vẫn giữ.
              </p>
            </>
          ),
          code: 'flags:@kill',
          log: [log.app('checkout-v2: on true → false (kill switch)'), log.ok('30/30 SDK applied config in 1.8s · error 0.30%')],
        },
        (s) => {
          s.on = false;
          s.cfg++;
          s.push = true;
          s.focus = [];
          s.pts.push({ label: 'kill', total: E0, on: null });
          s.rows = rows(0, { e: 0, p99: 0, cv: '-' }, { e: E0, p99: 420, cv: '3,1%' }).map((x, i) => (i >= 2 ? { ...x, on: '-' } : x));
          s.rowsHl = [];
          s.bad = total;
          s.status = 'Kill switch: 0% v2 sau 5 giây';
          s.tone = 'ok';
        },
      );
    } else {
      const mid = Math.round(perMin * (detectAt + 5));
      const total = Math.round(perMin * (detectAt + 10));
      r.step(
        {
          title: 'Rollback deploy v42 → v41: bắt đầu',
          note: (
            <>
              <p>
                Đội không dùng flag để dừng mà chạy pipeline rollback: xin duyệt, <code>kubectl rollout undo</code>, rolling 30 pod với
                readiness probe 40 giây mỗi đợt. Ước tính <b>10 phút</b>. Trong suốt thời gian đó những pod còn v42 vẫn phục vụ v2 cho nhóm
                bật: lỗi tiếp tục chảy, {fmt(perMin, perMin < 10 ? 2 : 0)} đơn hỏng mỗi phút.
              </p>
              <p>
                Rollback còn kéo theo mọi thứ khác trong v42: bản sửa lỗi hoá đơn PDF deploy cùng đợt cũng biến mất. Rollback là công cụ
                cho “binary hỏng”; còn “tính năng hỏng” đã có công tắc riêng.
              </p>
            </>
          ),
          code: 'flags:@call',
          log: [log.os('kubectl rollout undo deploy/api → v41'), log.warn(`still failing: ${fmt(perMin, 2)} orders/min`)],
        },
        (s) => {
          s.pods = ['v41', 'v41', 'v41', 'v42', 'v42', 'v42'];
          s.focus = [];
          s.pts.push({ label: '+5 phút', total: E0 + (EBUG - E0) * exposure * 0.5, on: EBUG });
          s.bad = mid;
          s.status = 'Đang rollback: 15/30 pod về v41';
          s.tone = 'danger';
        },
      );
      r.step(
        {
          title: '10 phút sau: hết lỗi, nhưng flag vẫn đang BẬT',
          note: (
            <>
              <p>
                30 pod đã về v41, code v41 không biết flag <code>checkout-v2</code> nên mọi người về luồng cũ. Tổng thiệt hại ~
                <b>{total}</b> đơn, trong đó một nửa xảy ra <i>sau</i> khi đã biết nguyên nhân.
              </p>
              <p>
                Cái bẫy: trên flag service, <code>checkout-v2</code> vẫn bật {exposure === 1 ? '100' : '1'}%. Lần deploy v42/v43 tiếp theo
                sẽ lập tức bật lại v2 cho nhóm đó, kể cả khi bug chưa được sửa. Sau rollback phải tắt flag luôn, tức là đằng nào cũng dùng
                tới công tắc.
              </p>
            </>
          ),
          code: 'flags.yaml:7',
          log: [log.os('deploy/api v41: 30/30 ready'), log.warn(`checkout-v2 vẫn on=true, ${exposure === 1 ? 100 : 1}%`)],
        },
        (s) => {
          s.pods = Array(6).fill('v41');
          s.pts.push({ label: 'v41', total: E0, on: null });
          s.rows = rows(0, { e: 0, p99: 0, cv: '-' }, { e: E0, p99: 420, cv: '3,1%' }).map((x, i) => (i >= 2 ? { ...x, on: '-' } : x));
          s.rowsHl = [];
          s.bad = total;
          s.clock = `Thứ 5 14:${String(detectAt + 10).padStart(2, '0')}`;
          s.status = 'v41 đã chạy lại · flag vẫn bật trên flag service';
          s.tone = 'kernel';
        },
      );
    }
    reset();
    r.step(
      {
        title: 'Sửa bug ở v43, bật lại từ 1%',
        note: (
          <>
            <p>
              v43 xử lý địa chỉ thiếu <code>ward_code</code> (tra theo tên phường, hỏi lại khách nếu không ra). Deploy v43 khi flag đang
              tắt: an toàn như mọi deploy khác. Sau đó bắt đầu lại từ 1%, lần này guard qua sau 30 phút.
            </p>
            <p>
              Postmortem ghi lại: thêm test với địa chỉ lưu trước 2021, và thêm một segment “tài khoản trên 3 năm” vào kế hoạch rollout để
              lần sau bắt được loại lỗi phụ thuộc dữ liệu cũ sớm hơn.
            </p>
          </>
        ),
        code: 'flags:@rollout',
        log: [log.os('rollout deploy/api v43: 30/30 updated'), log.ok('checkout-v2 1%: on 0.29% (n=360) · guard ok')],
      },
      (s) => {
        s.pods = Array(6).fill('v43');
        s.on = true;
        s.pct = 1;
        s.cfg++;
        s.push = true;
        s.focus = ['u-1524'];
        s.pts.push({ label: 'v43 1%', total: E0, on: 0.29 });
        s.rows = rows(0.01, { e: 0.29, p99: 410, cv: '3,3% (?)' }, { e: E0, p99: 420, cv: '3,1%' });
        s.clock = 'Thứ 6 10:00';
        s.status = 'v43 · checkout-v2 = 1% · guard qua';
        s.tone = 'ok';
      },
    );
    reset();
  }

  /* ---- Phần chung: vận hành và nợ ---- */
  r.step(
    {
      title: 'Flag service sập: SDK làm gì?',
      note: (
        <>
          <p>
            Flag service mất kết nối lúc 14:02. Pod đang chạy <b>không bị ảnh hưởng</b>: chúng giữ bản cấu hình v{s.cfg} trong RAM và tiếp
            tục đánh giá như cũ, chỉ không nhận được thay đổi mới. SDK tự kết nối lại với backoff.
          </p>
          <p>
            Pod mới do HPA bật lên thì không có cấu hình: SDK chờ khởi tạo tối đa 2 giây rồi trả <code>default</code>. Vì vậy default của
            flag release phải là <b>luồng cũ đã chứng minh</b> (false), còn default của kill switch ops như <code>payments-enabled</code>{' '}
            phải là trạng thái bình thường (true). Đừng bao giờ để pod chặn khởi động vô thời hạn chờ flag service.
          </p>
        </>
      ),
      code: 'flags:@default',
      log: [log.warn('flag stream disconnected · retry in 1s, 2s, 4s…'), log.app('pod api-7f9c: init timeout 2s → using defaults')],
    },
    (s) => {
      s.down = true;
      s.cold = true;
      s.panel = 'outage';
      s.focus = [];
      s.status = 'Flag service sập · pod cũ dùng bản trong RAM';
      s.tone = 'danger';
    },
  );

  r.step(
    {
      title: 'Bốn loại flag, bốn tuổi thọ',
      note: (
        <>
          <p>
            Flag service hoạt động lại. Không phải flag nào cũng giống nhau. <b>Release</b> (checkout-v2): sống vài ngày tới vài tuần rồi
            gỡ. <b>Ops/kill switch</b> (payments-enabled, tắt gợi ý sản phẩm khi DB quá tải): sống lâu, là một phần của runbook.{' '}
            <b>Experiment</b>: A/B test, sống đúng tới khi đủ mẫu. <b>Permission</b>: gói trả phí, khách hàng beta, có thể sống mãi.
          </p>
          <p>
            Ghi rõ <code>type</code> giúp công cụ xử lý đúng: release quá hạn thì báo đỏ, ops thì không bao giờ tự xoá. Permission flag sống
            lâu thường nên chuyển dần thành cấu hình quyền thật (RBAC/entitlement) thay vì nằm trong flag service.
          </p>
        </>
      ),
      code: 'flags.yaml:4,19-22',
      log: log.ok('flag stream reconnected · config v' + s.cfg),
    },
    (s) => {
      s.down = false;
      s.cold = false;
      s.panel = 'types';
      s.status = 'release · ops · experiment · permission';
      s.tone = 'dns';
    },
  );

  r.step(
    {
      title: 'Nợ kỹ thuật: 3 năm sau có 214 flag',
      note: (
        <>
          <p>
            Không ai gỡ flag thì chúng tích lại: 61 flag đã ở 100% hơn 90 ngày, 9 flag ở 0% hơn nửa năm (code chết vẫn được biên dịch và
            đọc). 10 flag cùng chạm luồng checkout tạo ra 2¹⁰ = <b>1.024 tổ hợp</b>; CI chỉ test vài chục.
          </p>
          <p>
            Ví dụ đắt nhất: năm 2012 Knight Capital dùng lại tên một flag cũ cho tính năng mới; một trong 8 server không được deploy bản
            mới nên flag bật lại đoạn code chết từ 2003. 45 phút, mất khoảng 440 triệu USD. Flag cũ không chỉ xấu, nó là rủi ro.
          </p>
        </>
      ),
      code: 'flags.yaml:6',
      log: log.warn('flag-audit: 214 flags · 61 stale at 100% · 9 dead at 0%'),
    },
    (s) => {
      s.panel = 'debt';
      s.status = '214 flag · 70 flag đáng lẽ đã phải gỡ';
      s.tone = 'danger';
    },
  );

  r.step(
    {
      title: 'Gỡ flag là một phần của việc phát hành',
      note: (
        <>
          <p>
            Quy trình: tạo flag kèm <code>expires</code> và ticket gỡ ngay từ đầu; CI chạy một lint đọc flags.yaml, flag release quá hạn thì
            build đỏ; một job hằng tuần liệt kê flag ở 100% hoặc 0% lâu không đổi và không còn được đánh giá.
          </p>
          <p>
            Gỡ theo hai PR: (1) xoá câu <code>if</code>, nhánh v1 và code chỉ v1 dùng, deploy; (2) xoá flag trên flag service. Làm ngược thứ
            tự thì flag biến mất trong khi code cũ vẫn gọi nó và rơi về <code>default</code>.
          </p>
        </>
      ),
      code: 'flags:@call,@v1',
      log: [log.warn('lint: checkout-v2 expired 2026-12-31 (owner team-checkout)'), log.ok('PR #4182: remove checkout-v2 (-412 lines)')],
    },
    (s) => {
      s.status = 'Flag release: tạo kèm ngày hết hạn, gỡ bằng 2 PR';
      s.tone = 'ok';
    },
  );

  r.step(
    {
      title: 'Thứ flag không giấu được: schema database',
      note: (
        <>
          <p>
            Flag chọn <i>nhánh code</i>, còn database thì chỉ có một. Nếu migration đi kèm v2 đặt <code>ward_code NOT NULL</code>, thì nhánh
            v1 (vẫn chạy cho 99% người dùng, và cho tất cả khi bấm kill switch) sẽ insert lỗi ngay. Tắt flag không cứu được.
          </p>
          <p>
            Schema phải đi theo <b>expand → contract</b>: thêm cột nullable, cả v1 và v2 chạy được với nó; v2 ghi cột mới, backfill dữ liệu
            cũ; chỉ khi đã gỡ flag và nhánh v1 mới siết NOT NULL. Dữ liệu v2 ghi ra cũng phải đọc được bởi v1, vì kill switch có thể đưa
            người dùng đó về v1 bất cứ lúc nào.
          </p>
        </>
      ),
      code: 'flags:@v2,@v1',
      log: log.warn('ERROR: null value in column "ward_code" violates not-null constraint (v1 path)'),
    },
    (s) => {
      s.panel = 'schema';
      s.status = 'Schema đổi theo expand → contract, không theo flag';
      s.tone = 'kernel';
    },
  );

  const summary =
    bug && stop === 'kill'
      ? `Có bug, dừng bằng kill switch: ~${s.bad} đơn hỏng.`
      : bug
        ? `Có bug, dừng bằng rollback deploy: ~${s.bad} đơn hỏng.`
        : 'Không có bug: phát hành trọn vẹn.';
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Chiến lược “{STRAT_NAME[st]}”. {summary}
          </p>
          <ul>
            <li>Deploy đưa code lên máy, flag quyết định ai thấy nó: tách hai việc thì deploy trở nên nhàm chán, đó là điều tốt.</li>
            <li>Chia người dùng bằng hash(flagKey:userId) mod 100: ổn định, tăng % chỉ thêm người, mỗi flag một nhóm khác nhau.</li>
            <li>Đo theo variant, không theo số tổng; điều kiện dừng có ngưỡng mẫu tối thiểu, viết trước khi bật.</li>
            <li>Kill switch dừng trong giây, rollback dừng trong phút và kéo theo mọi thay đổi khác.</li>
            <li>SDK đánh giá trong RAM, default an toàn; flag release phải có ngày hết hạn; schema không trốn sau flag.</li>
          </ul>
          <p>
            Thử đổi Inputs: <b>bật 100% một lần</b> có bug rồi so số đơn hỏng giữa <b>kill switch</b> và <b>rollback</b>; hoặc chọn{' '}
            <b>nội bộ trước</b> để thấy vì sao vòng nhân viên không bắt được bug dữ liệu cũ.
          </p>
        </>
      ),
      code: 'flags:@call',
      log: log.ok(`kết thúc · đơn hỏng thêm: ${s.bad}`),
    },
    (s) => {
      s.panel = 'dash';
      s.status = bug ? `Kết thúc · ${stop === 'kill' ? 'kill switch' : 'rollback'} · ${s.bad} đơn hỏng` : 'Kết thúc · phát hành xong';
      s.tone = bug ? (stop === 'kill' ? 'ok' : 'danger') : 'ok';
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const CHART = { x0: 80, x1: 590, y0: 256, y1: 410, max: 10 };
const yOf = (v: number) => CHART.y1 - (Math.min(v, CHART.max) / CHART.max) * (CHART.y1 - CHART.y0);
const xOf = (i: number) => CHART.x0 + 20 + i * 70;

function Dash({ s }: { s: S }) {
  const seg = (key: 'total' | 'on') => {
    const out: string[] = [];
    let cur: string[] = [];
    s.pts.forEach((p, i) => {
      const v = key === 'total' ? p.total : p.on;
      if (v == null) {
        if (cur.length) out.push(cur.join(' '));
        cur = [];
      } else cur.push(`${xOf(i)},${yOf(v)}`);
    });
    if (cur.length) out.push(cur.join(' '));
    return out;
  };
  return (
    <>
      <Box x={20} y={210} w={600} h={250} title="Dashboard · error rate checkout" tone="muted" />
      <g fontSize={12}>
        <line x1={372} x2={392} y1={228} y2={228} className="tone-app" style={{ stroke: 'var(--tone)', strokeWidth: 2.5 }} />
        <Label x={396} y={232} size={12}>
          tổng
        </Label>
        <line x1={432} x2={452} y1={228} y2={228} className="tone-kernel" style={{ stroke: 'var(--tone)', strokeWidth: 2.5, strokeDasharray: '5 3' }} />
        <Label x={456} y={232} size={12}>
          nhóm bật
        </Label>
        <line x1={518} x2={538} y1={228} y2={228} className="tone-danger" style={{ stroke: 'var(--tone)', strokeWidth: 1.5, strokeDasharray: '2 3' }} />
        <Label x={542} y={232} size={12}>
          alert 1%
        </Label>
      </g>
      {[0, 2.5, 5, 7.5, 10].map((v) => (
        <g key={v}>
          <line x1={CHART.x0} x2={CHART.x1} y1={yOf(v)} y2={yOf(v)} style={{ stroke: 'var(--line-2)', strokeWidth: 0.7, strokeDasharray: '2 4' }} />
          <text x={CHART.x0 - 8} y={yOf(v) + 4} textAnchor="end" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
            {String(v).replace('.', ',')}%
          </text>
        </g>
      ))}
      <line x1={CHART.x0} x2={CHART.x1} y1={yOf(1)} y2={yOf(1)} className="tone-danger" style={{ stroke: 'var(--tone)', strokeWidth: 1.5, strokeDasharray: '2 3' }} />
      {seg('total').map((p, i) => (
        <polyline key={`t${i}`} points={p} className="tone-app" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2.5 }} />
      ))}
      {seg('on').map((p, i) => (
        <polyline key={`o${i}`} points={p} className="tone-kernel" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2.5, strokeDasharray: '6 4' }} />
      ))}
      {s.pts.map((p, i) => (
        <g key={i}>
          <circle cx={xOf(i)} cy={yOf(p.total)} r={3.5} className="tone-app" style={{ fill: 'var(--tone)' }} />
          {p.on != null && <circle cx={xOf(i)} cy={yOf(p.on)} r={3.5} className="tone-kernel" style={{ fill: 'var(--tone)' }} />}
          <text x={xOf(i)} y={432} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
            {p.label}
          </text>
        </g>
      ))}
    </>
  );
}

function Chip({ x, y, w, text, tone }: { x: number; y: number; w: number; text: string; tone: Tone }) {
  return (
    <g className={`tone-${tone}`}>
      <rect x={x} y={y} width={w} height={26} rx={6} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.5 }} />
      <text x={x + w / 2} y={y + 17} textAnchor="middle" fontSize={12} className="mono">
        {text}
      </text>
    </g>
  );
}

function Sticky() {
  const rowsDef: { label: string; seq: string[] }[] = [
    { label: 'random() mỗi request · u-1524', seq: ['v1', 'v2', 'v1', 'v1', 'v2'] },
    { label: 'hash · u-1524 (bucket 0)', seq: ['v2', 'v2', 'v2', 'v2', 'v2'] },
    { label: 'hash · u-1014 (bucket 81)', seq: ['v1', 'v1', 'v1', 'v1', 'v1'] },
  ];
  return (
    <>
      <Box x={20} y={210} w={600} h={250} title="Rollout 10%: 5 lần tải trang của cùng một người" tone="muted" />
      {rowsDef.map((r, i) => (
        <g key={i}>
          <Label x={34} y={276 + i * 46} size={13} tone={i === 0 ? 'danger' : 'ok'}>
            {r.label}
          </Label>
          {r.seq.map((v, j) => (
            <Chip key={j} x={250 + j * 72} y={258 + i * 46} w={62} text={`${j + 1}: ${v}`} tone={v === 'v2' ? 'kernel' : 'app'} />
          ))}
        </g>
      ))}
      <Label x={34} y={412} size={14} tone="danger">
        random: 1 − 0,9⁵ − 0,1⁵ ≈ 41% người thấy cả hai giao diện
      </Label>
      <Label x={34} y={440} size={14} tone="ok">
        hash: 0% · tăng % chỉ thêm người, không đổi nhóm người cũ
      </Label>
    </>
  );
}

function Outage() {
  const items: { k: string; v1: string; v2: string; tone: Tone }[] = [
    { k: 'Pod đang chạy', v1: 'giữ cấu hình trong RAM, phục vụ bình thường', v2: 'chỉ không nhận thay đổi mới', tone: 'ok' },
    { k: 'Pod mới (HPA)', v1: 'không có cấu hình: chờ init tối đa 2 s', v2: 'rồi dùng default = false (luồng cũ)', tone: 'kernel' },
    { k: 'Nếu gọi mạng mỗi lần', v1: '12.000 lần/giây chờ timeout 2 s', v2: 'checkout sập theo flag service', tone: 'danger' },
  ];
  return (
    <>
      <Box x={20} y={210} w={600} h={250} title="Flag service sập: ai bị ảnh hưởng?" tone="danger" />
      {items.map((it, i) => (
        <g key={i}>
          <rect x={34} y={252 + i * 68} width={150} height={56} rx={8} className={`tone-${it.tone}`} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.5 }} />
          <text x={109} y={285 + i * 68} textAnchor="middle" fontSize={14}>
            {it.k}
          </text>
          <Label x={198} y={274 + i * 68} size={14}>
            {it.v1}
          </Label>
          <Label x={198} y={296 + i * 68} size={13} tone="muted">
            {it.v2}
          </Label>
        </g>
      ))}
    </>
  );
}

function Types() {
  const cards: { t: string; life: string; ex: string; who: string; tone: Tone }[] = [
    { t: 'Release', life: 'vài ngày → vài tuần', ex: 'checkout-v2: bật dần rồi GỠ', who: 'đội sản phẩm bật', tone: 'kernel' },
    { t: 'Ops / kill switch', life: 'nhiều năm', ex: 'payments-enabled, tắt gợi ý', who: 'on-call bật/tắt', tone: 'danger' },
    { t: 'Experiment', life: 'tới khi đủ mẫu', ex: 'A/B: nút mua màu cam', who: 'đội tăng trưởng', tone: 'dns' },
    { t: 'Permission', life: 'có thể mãi mãi', ex: 'gói Pro, khách beta', who: 'gắn với hợp đồng', tone: 'app' },
  ];
  return (
    <>
      <Box x={20} y={210} w={600} h={250} title="Bốn loại flag" tone="muted" />
      {cards.map((c, i) => {
        const x = 32 + (i % 2) * 292;
        const y = 244 + Math.floor(i / 2) * 106;
        return (
          <Box key={i} x={x} y={y} w={284} h={98} title={c.t} sub={c.life} tone={c.tone}>
            <text x={12} y={64} fontSize={14}>
              {c.ex}
            </text>
            <text x={12} y={86} fontSize={13} style={{ fill: 'var(--muted)' }}>
              {c.who}
            </text>
          </Box>
        );
      })}
    </>
  );
}

function Debt() {
  const bars: { k: string; n: number; tone: Tone }[] = [
    { k: 'release ở 100% > 90 ngày', n: 61, tone: 'danger' },
    { k: 'release ở 0% > 180 ngày', n: 9, tone: 'danger' },
    { k: 'release đang rollout', n: 12, tone: 'kernel' },
    { k: 'ops / kill switch', n: 38, tone: 'ok' },
    { k: 'experiment', n: 20, tone: 'dns' },
    { k: 'permission', n: 74, tone: 'app' },
  ];
  return (
    <>
      <Box x={20} y={210} w={600} h={250} title="3 năm sau: 214 flag" tone="danger" />
      {bars.map((b, i) => (
        <g key={i}>
          <Label x={34} y={266 + i * 26} size={13}>
            {b.k}
          </Label>
          <rect x={232} y={254 + i * 26} width={b.n * 4} height={16} rx={3} className={`tone-${b.tone}`} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.3 }} />
          <text x={240 + b.n * 4} y={267 + i * 26} fontSize={12} className="mono">
            {b.n}
          </text>
        </g>
      ))}
      <Label x={34} y={438} size={14} tone="danger">
        10 flag cùng chạm checkout → 2¹⁰ = 1.024 tổ hợp, CI test vài chục
      </Label>
    </>
  );
}

function Schema() {
  return (
    <>
      <Box x={20} y={210} w={600} h={250} title="Một database, hai nhánh code" tone="muted" />
      <Box x={36} y={250} w={200} h={120} title="addresses" sub="bảng dùng chung" tone="hw">
        <text x={12} y={64} fontSize={12} className="mono">
          id, user_id, street
        </text>
        <text x={12} y={84} fontSize={12} className="mono" style={{ fill: 'var(--c-danger)' }}>
          ward_code NOT NULL ✗
        </text>
        <text x={12} y={104} fontSize={12} className="mono" style={{ fill: 'var(--c-ok)' }}>
          ward_code NULL ✓
        </text>
      </Box>
      <Box x={330} y={250} w={274} h={54} title="v1: không biết ward_code" tone="app" />
      <Box x={330} y={316} w={274} h={54} title="v2: đọc/ghi ward_code" tone="kernel" />
      <Wire from={[330, 277]} to={[238, 300]} tone="app" arrow="end" />
      <Wire from={[330, 343]} to={[238, 320]} tone="kernel" arrow="end" />
      <Label x={34} y={404} size={14} tone="danger">
        NOT NULL ngay từ đầu → nhánh v1 insert lỗi, kill switch vô dụng
      </Label>
      <Label x={34} y={432} size={14} tone="ok">
        expand (nullable) → v2 ghi → backfill → gỡ flag → contract
      </Label>
    </>
  );
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const flagTxt = !s.flag ? 'chưa có' : s.on ? `BẬT ${s.pct}%` : 'TẮT';
  const grid = Array.from({ length: 100 }, (_, b) => b);
  const cellOn = (b: number) => s.flag && s.on && b < s.pct;
  const cellX = (b: number) => 652 + (b % 20) * 14;
  const cellY = (b: number) => 70 + Math.floor(b / 20) * 14;
  const userOn = (b: number) => cellOn(b);
  return (
    <Stage label="Feature flag: rollout theo phần trăm và kill switch">
      {/* Flag service */}
      <Box
        x={20}
        y={20}
        w={250}
        h={176}
        title="Flag service"
        sub={s.flag ? 'checkout-v2 · release' : 'chưa tạo flag'}
        tone={s.down ? 'danger' : 'dns'}
        dashed={s.down}
        active={s.push}
      >
        <text x={12} y={84} fontSize={24} fontWeight={700} style={{ fill: s.on ? 'var(--c-kernel)' : 'var(--muted)' }}>
          {flagTxt}
        </text>
        {s.down && (
          <text x={238} y={84} fontSize={18} textAnchor="end" style={{ fill: 'var(--c-danger)' }}>
            ✕ sập
          </text>
        )}
        <text x={12} y={112} fontSize={14}>
          nhân viên: {s.internal && s.on ? 'bật' : '-'}
        </text>
        <text x={12} y={134} fontSize={14}>
          mặc định: false
        </text>
        <text x={12} y={160} fontSize={12} className="mono" style={{ fill: 'var(--muted)' }}>
          cấu hình v{s.cfg}
        </text>
      </Box>
      <Wire from={[270, 108]} to={[300, 108]} tone={s.down ? 'danger' : 'dns'} arrow="end" dashed={s.down} active={s.push} />
      <Packet key="cfg" x={s.push ? 285 : 145} y={108} layers={[{ text: `cfg v${s.cfg}`, tone: 'dns' }]} visible={s.push} />

      {/* Pods */}
      <Box x={300} y={20} w={320} h={176} title="API · 30 pod" sub="SDK giữ cấu hình flag trong RAM" tone="app">
        {s.pods.map((v, i) => {
          const x = 12 + (i % 3) * 102;
          const y = 50 + Math.floor(i / 3) * 62;
          const cold = s.cold && i === 5;
          const t: Tone = cold ? 'danger' : v === 'v41' ? 'app' : 'kernel';
          const knows = v !== 'v41' && s.flag;
          const chip = cold ? 'default=false' : !knows ? 'không có flag' : `v${s.cfg} · ${s.on ? `${s.pct}%` : 'tắt'}`;
          return (
            <g key={i} className={`tone-${t}`}>
              <rect
                x={x}
                y={y}
                width={96}
                height={54}
                rx={8}
                style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.5, strokeDasharray: cold ? '4 3' : undefined }}
              />
              <text x={x + 48} y={y + 21} textAnchor="middle" fontSize={13} fontWeight={700} className="mono">
                {cold ? 'pod mới' : v}
              </text>
              <text x={x + 48} y={y + 41} textAnchor="middle" fontSize={10.5} className="mono" style={{ fill: 'var(--muted)' }}>
                {chip}
              </text>
            </g>
          );
        })}
      </Box>

      {/* Buckets */}
      <Box x={640} y={20} w={300} h={176} title="100 bucket người dùng" sub="sha1(flagKey:userId) mod 100" tone="kernel">
        {null}
      </Box>
      {grid.map((b) => (
        <rect
          key={b}
          x={cellX(b)}
          y={cellY(b)}
          width={12}
          height={12}
          rx={2}
          className={cellOn(b) ? 'tone-kernel' : 'tone-muted'}
          style={{ fill: cellOn(b) ? 'var(--tone)' : 'transparent', stroke: 'var(--tone)', strokeWidth: 0.8, transition: 'fill .3s' }}
        />
      ))}
      {USERS.map((u, k) => {
        const hl = s.focus.includes(u.id);
        const on = userOn(u.b);
        return (
          <g key={u.id}>
            <circle
              cx={cellX(u.b) + 6}
              cy={cellY(u.b) + 6}
              r={hl ? 10 : 8}
              className={on ? 'tone-kernel' : 'tone-app'}
              style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: hl ? 2.5 : 1.5 }}
            />
            <text x={652 + k * 72} y={160} fontSize={11} fontWeight={hl ? 700 : 400} className="mono">
              {u.id}→{u.b}
            </text>
            <text x={652 + k * 72} y={180} fontSize={12} fontWeight={700} className="mono" style={{ fill: on ? 'var(--c-kernel)' : 'var(--c-app)' }}>
              {on ? 'v2' : 'v1'}
            </text>
          </g>
        );
      })}

      {/* Panel giữa */}
      {s.panel === 'dash' && <Dash s={s} />}
      {s.panel === 'sticky' && <Sticky />}
      {s.panel === 'outage' && <Outage />}
      {s.panel === 'types' && <Types />}
      {s.panel === 'debt' && <Debt />}
      {s.panel === 'schema' && <Schema />}

      <Html x={640} y={210} w={300} h={250}>
        <MiniTable
          title="Nhóm bật (v2) · nhóm tắt (v1)"
          tone={s.rowsHl.length && s.tone === 'danger' ? 'danger' : 'kernel'}
          head={['', 'Bật', 'Tắt']}
          rows={(s.rows ?? []).map((x) => [x.k, x.on, x.off])}
          highlight={s.rowsHl}
          empty="chưa có flag"
        />
      </Html>

      <Box x={20} y={472} w={920} h={48} title={s.status} tone={s.tone} active={s.tone === 'danger'} />
      <Label x={928} y={502} anchor="end" size={13} tone="muted">
        {s.clock} · đơn hỏng thêm: {s.bad}
      </Label>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần feature flag</h2>
      <p>
        Khi deploy cũng là release, mỗi lần deploy là một lần đánh cược: mọi người dùng nhận thay đổi cùng lúc, và đường lui duy nhất là
        deploy lại bản cũ (vài phút tới vài chục phút, kéo theo mọi thay đổi khác cùng đợt). Đội sẽ phản ứng bằng cách deploy ít đi, gom
        nhiều thay đổi hơn mỗi lần, và rủi ro mỗi lần càng lớn.
      </p>
      <p>
        Feature flag tách hai việc: <b>deploy</b> đưa code lên máy (thường xuyên, hành vi không đổi), <b>release</b> cho người dùng thấy
        (từ từ, theo từng nhóm, tắt được trong vài giây). Nó cũng cho phép trunk-based development: code dở dang merge hằng ngày nhưng nằm
        sau flag tắt, thay vì sống hàng tháng trên một nhánh dài.
      </p>

      <h2>Cách hoạt động</h2>
      <ul>
        <li>
          <b>Cấu hình</b> nằm ở flag service (LaunchDarkly, Unleash, Flagsmith, GrowthBook, ConfigCat, flagd…), có phân quyền và audit log.
          Mỗi flag có công tắc tổng, danh sách luật (segment, phần trăm), giá trị mặc định.
        </li>
        <li>
          <b>SDK</b> trong service tải toàn bộ cấu hình lúc khởi động, giữ trong RAM, nhận thay đổi qua streaming (SSE) hoặc polling. Đánh
          giá flag là phép tính cục bộ cỡ micro giây, không có I/O.
        </li>
        <li>
          <b>Chia nhóm</b>: <code>hash(flagKey + ":" + userId) mod 100</code> (LaunchDarkly dùng SHA-1, Unleash dùng MurmurHash3). Cùng
          người luôn cùng bucket; tăng phần trăm chỉ thêm bucket; flagKey làm muối nên mỗi flag chọn một nhóm khác.
        </li>
        <li>
          <b>OpenFeature</b> (dự án CNCF) là API chung cho mọi nhà cung cấp: code gọi <code>client.getBooleanValue("checkout-v2", false,
          ctx)</code>, đổi nhà cung cấp chỉ là đổi provider. Đối số <code>false</code> chính là default an toàn.
        </li>
      </ul>

      <h2>So sánh các cách dừng một thay đổi hỏng</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Rollback deploy</th>
            <th>Canary (theo traffic)</th>
            <th>Feature flag</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Đơn vị chọn</td>
            <td>Cả binary</td>
            <td>% request vào pod mới</td>
            <td>Từng người dùng / segment</td>
          </tr>
          <tr>
            <td>Thời gian dừng</td>
            <td>5–15 phút</td>
            <td>Giây (đặt weight 0)</td>
            <td>1–5 giây</td>
          </tr>
          <tr>
            <td>Kéo theo thay đổi khác</td>
            <td>Có, mọi thứ trong bản deploy</td>
            <td>Có, cả bản canary</td>
            <td>Không, chỉ tính năng đó</td>
          </tr>
          <tr>
            <td>Sticky theo người dùng</td>
            <td>-</td>
            <td>Thường không (mỗi request một pod)</td>
            <td>Có</td>
          </tr>
          <tr>
            <td>Bắt được</td>
            <td>Mọi lỗi</td>
            <td>Lỗi binary, crash, rò rỉ bộ nhớ</td>
            <td>Lỗi tính năng; không cứu được crash lúc khởi động</td>
          </tr>
        </tbody>
      </table>
      <p>
        Canary và flag bổ sung cho nhau: canary (bài <a href="#/lesson/cicd-deploy">CI/CD & chiến lược deploy</a>) kiểm tra binary mới, flag
        kiểm tra tính năng mới. Một bản deploy có thể đi canary với mọi flag tắt, rồi tính năng mới được bật dần sau đó.
      </p>

      <h2>Lỗi hay gặp & hiểu nhầm</h2>
      <ul>
        <li>
          <b>Random mỗi request</b> thay vì hash theo người dùng: người dùng nhảy qua lại giữa hai giao diện, số liệu so sánh vô nghĩa.
        </li>
        <li>
          <b>Bucket theo session/requestId</b> cho tính năng cần đăng nhập: đăng xuất/đăng nhập lại là đổi nhóm. Với khách vãng lai dùng
          một anonymous id lưu trong cookie, và cân nhắc chuyện ghép id khi họ đăng nhập.
        </li>
        <li>
          <b>Hai service dùng hai thuật toán băm khác nhau</b>: cùng một người được bật ở frontend nhưng tắt ở backend.
        </li>
        <li>
          <b>Chỉ nhìn số tổng</b>: ở 1%, lỗi nhóm bật bị pha loãng 100 lần. Luôn chia metric theo variant (bài{' '}
          <a href="#/lesson/prometheus-grafana">Prometheus & Grafana</a>, <a href="#/lesson/slo-alerting">SLO & alerting</a>).
        </li>
        <li>
          <b>Gọi flag service qua mạng mỗi request</b>, hoặc chặn khởi động vô hạn chờ nó: biến một hệ phụ trợ thành điểm chết chung.
        </li>
        <li>
          <b>Default không an toàn</b>: default <code>true</code> cho tính năng chưa xong nghĩa là flag service sập thì tính năng dở bật cho
          100% người dùng.
        </li>
        <li>
          <b>Giấu thay đổi schema sau flag</b>: không được. Đổi schema theo expand → contract (bài{' '}
          <a href="#/lesson/zero-downtime-migration">Migration không downtime</a>), cả hai nhánh code phải chạy được trên mọi trạng thái của
          schema.
        </li>
        <li>
          <b>Đánh giá flag ở trình duyệt với luật nhạy cảm</b>: SDK phía client tải luật về máy người dùng, ai cũng đọc được tên tính năng
          sắp ra và danh sách segment. Đánh giá ở server, chỉ gửi kết quả.
        </li>
        <li>
          <b>Không gỡ flag, dùng lại tên flag cũ</b>: code chết sống dậy (Knight Capital 2012).
        </li>
      </ul>

      <h2>Tự làm thử</h2>
      <pre>
        <code>{`# flagd: flag service mã nguồn mở, cấu hình bằng file JSON, nói giao thức OpenFeature
docker run -p 8013:8013 -v $PWD:/etc/flagd ghcr.io/open-feature/flagd:latest \\
  start --uri file:/etc/flagd/flags.flagd.json

# Đánh giá thử một flag qua API
curl -X POST localhost:8013/flagd.evaluation.v1.Service/ResolveBoolean \\
  -H 'Content-Type: application/json' \\
  -d '{"flagKey":"checkout-v2","context":{"targetingKey":"u-1524"}}'

# PromQL: error rate tách theo variant
sum by (variant) (rate(checkout_errors_total[5m]))
  / sum by (variant) (rate(checkout_total[5m]))

# Tìm flag còn sót trong code
git grep -n '"checkout-v2"'`}</code>
      </pre>
      <p>
        Trên Kubernetes, flag không thay thế được rolling update và probe (bài <a href="#/lesson/k8s-deployment">K8s Deployment</a>): flag
        quyết định ai thấy tính năng, Deployment quyết định binary nào đang chạy.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'feature-flags',
  section: 'eng',
  order: 855,
  level: 'Middle',
  title: 'Feature flag: tách deploy khỏi release',
  short: 'Feature flag',
  summary:
    'Đưa code mới lên production nhưng chưa bật: bật dần theo phần trăm người dùng, tắt tức thì khi lỗi, và nợ kỹ thuật khi flag không được dọn.',
  code: [
    { name: 'flags', lang: 'go', source: '', variants: FLAGS, caption: 'SDK rút gọn: đánh giá trong RAM, chia bucket ổn định' },
    { name: 'flags.yaml', lang: 'yaml', source: FLAGS_YAML, caption: 'Cấu hình flag trên flag service' },
  ],
  inputs: [
    {
      key: 'strategy',
      label: 'Chiến lược phát hành',
      type: 'select',
      options: [
        { value: 'all', label: 'Bật 100% một lần' },
        { value: 'percent', label: 'Bật dần 1 → 10 → 50 → 100%' },
        { value: 'internal', label: 'Nội bộ trước, rồi theo %' },
      ],
    },
    { key: 'bug', label: 'Bản mới có bug', type: 'toggle', hint: '8% khách (địa chỉ lưu trước 2021) bị lỗi 500 ở checkout v2' },
    {
      key: 'stop',
      label: 'Cơ chế dừng khi lỗi',
      type: 'select',
      options: [
        { value: 'kill', label: 'Kill switch (tắt flag)' },
        { value: 'rollback', label: 'Rollback deploy (~10 phút)' },
      ],
    },
  ],
  defaults: { strategy: 'percent', bug: true, stop: 'kill' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'kernel', label: 'Checkout mới (v2) / nhóm bật' },
    { tone: 'app', label: 'Checkout cũ (v1) / số tổng' },
    { tone: 'dns', label: 'Flag service, cấu hình' },
    { tone: 'danger', label: 'Lỗi, alert, ngưỡng' },
    { tone: 'ok', label: 'Ổn định' },
  ],
};

export default lesson;
