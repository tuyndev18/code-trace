import type { ReactNode } from 'react';
import type { CodeFile, InputValues, Lesson, LogEntry, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Mover, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Actor = 'A' | 'B' | 'C' | 'O';
type Who = 'A' | 'B' | 'C';

interface Msg {
  id: string;
  from: Actor;
  to: Actor;
  text: string;
  tone: Tone;
  /** Ghi chú tại chỗ (cache hit): không có mũi tên. */
  self?: boolean;
}
interface Row {
  who: string;
  ver: string;
  age: string;
  state: string;
}
interface Chip {
  id: string;
  label: string;
  text: string;
  tone: Tone;
}
interface S {
  now: number;
  msgs: Msg[];
  rows: Row[];
  rowHl: number[];
  hdrTitle: string;
  hdrs: [string, string][];
  active: Actor[];
  originVer: string;
  originHits: number;
  bytes: number;
  chips: Chip[];
}

type Preset = 'max-age' | 'no-cache' | 'no-store' | 'private' | 's-maxage' | 'immutable' | 'swr';
interface Policy {
  cc: string;
  url: string;
  url2?: string;
  kb: number;
  store: boolean;
  shared: boolean;
  life: number;
  sLife: number;
  swr: number;
  noCache: boolean;
  immutable: boolean;
}
const YEAR = 31536000;
const POLICIES: Record<Preset, Policy> = {
  'max-age': { cc: 'public, max-age=60', url: '/products.json', kb: 120, store: true, shared: true, life: 60, sLife: 60, swr: 0, noCache: false, immutable: false },
  'no-cache': { cc: 'no-cache', url: '/index.html', kb: 30, store: true, shared: true, life: 0, sLife: 0, swr: 0, noCache: true, immutable: false },
  'no-store': { cc: 'no-store', url: '/api/me/balance', kb: 2, store: false, shared: false, life: 0, sLife: 0, swr: 0, noCache: false, immutable: false },
  private: { cc: 'private, max-age=60', url: '/api/me/cart', kb: 8, store: true, shared: false, life: 60, sLife: 0, swr: 0, noCache: false, immutable: false },
  's-maxage': { cc: 'public, max-age=60, s-maxage=600', url: '/products.json', kb: 120, store: true, shared: true, life: 60, sLife: 600, swr: 0, noCache: false, immutable: false },
  immutable: {
    cc: 'public, max-age=31536000, immutable',
    url: '/static/app.3f9a1c.js',
    url2: '/static/app.7b2e4d.js',
    kb: 300,
    store: true,
    shared: true,
    life: YEAR,
    sLife: YEAR,
    swr: 0,
    noCache: false,
    immutable: true,
  },
  swr: { cc: 'max-age=60, stale-while-revalidate=120', url: '/products.json', kb: 120, store: true, shared: true, life: 60, sLife: 60, swr: 120, noCache: false, immutable: false },
};

const DEPLOY = 100;
const LAT_CDN = 20;
const LAT_ORIGIN = 220;

const SERVER: CodeFile['variants'] = {
  go: {
    file: 'server.go',
    source: `// server.go (net/http): origin quyết định cache bằng header
const policy = "public, max-age=60" // ← đổi theo Inputs «policy»

func products(w http.ResponseWriter, r *http.Request) {
	body, _ := json.Marshal(loadProducts())
	etag := \`"\` + hash(body) + \`"\` // "phiên bản" nội dung «etag»
	w.Header().Set("Cache-Control", policy) «cc»
	w.Header().Set("ETag", etag)
	w.Header().Set("Vary", "Accept-Encoding") // key = URL + kiểu nén «vary»
	if r.Header.Get("If-None-Match") == etag {
		w.WriteHeader(http.StatusNotModified) // "bản bạn có vẫn đúng" «r304»
		return
	}
	w.Write(body) // 200 kèm toàn bộ body «r200»
}

func main() {
	http.HandleFunc("GET /products.json", products)
	// file build có hash trong tên: cache 1 năm, không bao giờ hỏi lại
	files := http.StripPrefix("/static", http.FileServer(http.Dir("dist")))
	http.Handle("/static/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { «static»
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable") «static»
		files.ServeHTTP(w, r)
	}))
	log.Fatal(http.ListenAndServe(":80", nil))
}
`,
  },
  node: {
    file: 'server.ts',
    source: `// server.ts (Express): origin quyết định cache bằng header
import express from "express";

const app = express();
const POLICY = "public, max-age=60"; // ← đổi theo Inputs «policy»

app.get("/products.json", (req, res) => {
  const body = JSON.stringify(loadProducts());
  const etag = '"' + hash(body) + '"'; // "phiên bản" nội dung «etag»
  res.set("Cache-Control", POLICY); «cc»
  res.set("ETag", etag);
  res.set("Vary", "Accept-Encoding"); // key = URL + kiểu nén «vary»
  if (req.headers["if-none-match"] === etag) {
    return res.status(304).end(); // "bản bạn có vẫn đúng" «r304»
  }
  res.status(200).send(body); // 200 kèm toàn bộ body «r200»
});

// file build có hash trong tên: cache 1 năm, không bao giờ hỏi lại
app.use("/static", express.static("dist", { maxAge: "1y", immutable: true })); «static»
app.listen(80);
`,
  },
  java: {
    file: 'ProductController.java',
    source: `// ProductController.java (Spring Boot): origin quyết định cache bằng header
@RestController
class ProductController implements WebMvcConfigurer {
  static final CacheControl POLICY = CacheControl.maxAge(Duration.ofSeconds(60)).cachePublic(); // ← đổi theo Inputs «policy»

  @GetMapping("/products.json")
  ResponseEntity<String> products(@RequestHeader(name = "If-None-Match", required = false) String inm) throws Exception {
    String body = json.writeValueAsString(loadProducts());
    String etag = "\\"" + hash(body) + "\\""; // "phiên bản" nội dung «etag»
    var res = (etag.equals(inm) ? ResponseEntity.status(304) : ResponseEntity.ok())
        .cacheControl(POLICY) «cc»
        .eTag(etag)
        .varyBy("Accept-Encoding"); // key = URL + kiểu nén «vary»
    if (etag.equals(inm)) {
      return res.build(); // 304: "bản bạn có vẫn đúng" «r304»
    }
    return res.body(body); // 200 kèm toàn bộ body «r200»
  }

  // file build có hash trong tên: cache 1 năm, không bao giờ hỏi lại
  @Override
  public void addResourceHandlers(ResourceHandlerRegistry reg) {
    reg.addResourceHandler("/static/**").addResourceLocations("classpath:/dist/") «static»
        .setCacheControl(CacheControl.maxAge(Duration.ofDays(365)).cachePublic().immutable()); «static»
  }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs (ASP.NET Core): origin quyết định cache bằng header
var app = WebApplication.CreateBuilder(args).Build();
const string Policy = "public, max-age=60"; // ← đổi theo Inputs «policy»

app.MapGet("/products.json", (HttpContext ctx) =>
{
    var body = JsonSerializer.Serialize(LoadProducts());
    var etag = $"\\"{Hash(body)}\\""; // "phiên bản" nội dung «etag»
    ctx.Response.Headers.CacheControl = Policy; «cc»
    ctx.Response.Headers.ETag = etag;
    ctx.Response.Headers.Vary = "Accept-Encoding"; // key = URL + kiểu nén «vary»
    if (ctx.Request.Headers.IfNoneMatch == etag)
        return Results.StatusCode(304); // "bản bạn có vẫn đúng" «r304»
    return Results.Text(body, "application/json"); // 200 kèm toàn bộ body «r200»
});

// file build có hash trong tên: cache 1 năm, không bao giờ hỏi lại
app.UseStaticFiles(new StaticFileOptions «static»
{
    RequestPath = "/static",
    FileProvider = new PhysicalFileProvider(Path.Combine(app.Environment.ContentRootPath, "dist")),
    OnPrepareResponse = c => c.Context.Response.Headers.CacheControl = "public, max-age=31536000, immutable", «static»
});
app.Run("http://0.0.0.0:80");
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs (axum + tower-http): origin quyết định cache bằng header
const POLICY: &str = "public, max-age=60"; // ← đổi theo Inputs «policy»

async fn products(headers: HeaderMap) -> Response {
    let body = serde_json::to_string(&load_products()).unwrap();
    let etag = format!("\\"{}\\"", hash(&body)); // "phiên bản" nội dung «etag»
    let cache = [
        (CACHE_CONTROL, POLICY.to_string()), «cc»
        (ETAG, etag.clone()),
        (VARY, "Accept-Encoding".to_string()), // key = URL + kiểu nén «vary»
    ];
    if headers.get(IF_NONE_MATCH).is_some_and(|v| v == etag.as_str()) {
        return (StatusCode::NOT_MODIFIED, cache).into_response(); // "bản bạn có vẫn đúng" «r304»
    }
    (StatusCode::OK, cache, body).into_response() // 200 kèm toàn bộ body «r200»
}

#[tokio::main]
async fn main() {
    // file build có hash trong tên: cache 1 năm, không bao giờ hỏi lại
    let assets = ServiceBuilder::new() «static»
        .layer(SetResponseHeaderLayer::overriding(CACHE_CONTROL, HeaderValue::from_static("public, max-age=31536000, immutable"))) «static»
        .service(ServeDir::new("dist"));
    let app = Router::new().route("/products.json", get(products)).nest_service("/static", assets);
    let listener = tokio::net::TcpListener::bind("0.0.0.0:80").await.unwrap();
    axum::serve(listener, app).await.unwrap();
}
`,
  },
};

const RULES = `# Một cache (trình duyệt hoặc CDN) nhận GET (giản lược)
key   = method + URL (+ giá trị các header trong Vary)
entry = cache[key]
if entry is None: hỏi upstream bằng GET thường
age = Age (lúc nhận) + thời gian đã nằm trong cache
lifetime = s-maxage (chỉ cache chung) ?? max-age
if no-cache: phải hỏi lại mỗi lần (vẫn được lưu)
elif age < lifetime: FRESH → trả ngay, không gọi mạng
elif age < lifetime + stale-while-revalidate:
    trả bản cũ ngay, hỏi lại ở nền
else: STALE → hỏi lại kèm If-None-Match: <ETag>
on 304: giữ body cũ, đặt lại thời gian (age)
on 200: thay entry nếu được phép lưu:
    no-store → không cache nào được lưu
    private  → chỉ trình duyệt lưu, CDN thì không
`;



/* ---------------- Mô phỏng ---------------- */

interface Entry {
  url: string;
  ver: string;
  t: number;
  age0: number;
}

const fmtLife = (n: number) => (n >= YEAR ? '1 năm' : `${n} s`);
const WHO_NAME: Record<Who, string> = { A: 'Trình duyệt A', B: 'Trình duyệt B', C: 'CDN' };
const SHORT_NAME: Record<Who, string> = { A: 'A', B: 'B', C: 'CDN' };

function build(inputs: InputValues) {
  const raw = String(inputs.preset ?? 'max-age');
  const preset: Preset = raw in POLICIES ? (raw as Preset) : 'max-age';
  const pol = POLICIES[preset];

  const ent: Record<Who, Entry | null> = { A: null, B: null, C: null };
  const lifeOf = (w: Who) => (w === 'C' ? pol.sLife : pol.life);
  const ageOf = (e: Entry, now: number) => e.age0 + (now - e.t);
  const fresh = (w: Who, e: Entry, now: number) => !pol.noCache && ageOf(e, now) < lifeOf(w);
  const canStore = (w: Who) => pol.store && (w !== 'C' || pol.shared);
  const originVerFor = (url: string, now: number) => (pol.url2 ? (url === pol.url2 ? 'v2' : 'v1') : now >= DEPLOY ? 'v2' : 'v1');
  const etagOf = (ver: string) => `"${ver}"`;

  const r = recorder<S>({
    now: 0,
    msgs: [],
    rows: [],
    rowHl: [],
    hdrTitle: 'Response từ origin',
    hdrs: [],
    active: [],
    originVer: 'v1',
    originHits: 0,
    bytes: 0,
    chips: [],
  });
  const s = r.state;
  let mid = 0;
  const send = (from: Actor, to: Actor, text: string, tone: Tone) => s.msgs.push({ id: `m${mid++}`, from, to, text, tone });
  const self = (at: Actor, text: string, tone: Tone) => s.msgs.push({ id: `m${mid++}`, from: at, to: at, text, tone, self: true });
  const rowsFor = (now: number): Row[] =>
    (['A', 'B', 'C'] as Who[]).map((w) => {
      const e = ent[w];
      if (!e) return { who: SHORT_NAME[w], ver: '-', age: '-', state: w === 'C' && !canStore('C') ? 'không lưu' : !pol.store ? 'không lưu' : 'trống' };
      const a = ageOf(e, now);
      const st = pol.noCache ? 'phải hỏi lại' : a < lifeOf(w) ? 'fresh' : pol.swr && a < lifeOf(w) + pol.swr ? 'stale (swr)' : 'stale';
      const ver = pol.url2 ? `${e.ver} ${e.url.slice(12, 18)}` : e.ver;
      return { who: SHORT_NAME[w], ver, age: `${a} / ${fmtLife(lifeOf(w))}`, state: st };
    });
  const refresh = (now: number, hl: Who[] = []) => {
    s.now = now;
    s.rows = rowsFor(now);
    s.rowHl = hl.map((w) => ['A', 'B', 'C'].indexOf(w));
    s.originVer = pol.url2 ? (now >= DEPLOY ? 'build mới 7b2e4d' : 'build 3f9a1c') : now >= DEPLOY ? 'v2' : 'v1';
  };
  const respHdrs = (status: string, ver: string | null, age?: number): [string, string][] => {
    const h: [string, string][] = [['', status]];
    h.push(['Cache-Control', pol.cc]);
    if (ver) h.push(['ETag', etagOf(ver)]);
    h.push(['Vary', 'Accept-Encoding']);
    if (age !== undefined) h.push(['Age', String(age)]);
    h.push(['Body', status.includes('304') ? '(không có)' : `${pol.kb} KB`]);
    return h;
  };
  const reqHdrs = (url: string, inm: string | null): [string, string][] => {
    const h: [string, string][] = [['', `GET ${url}`]];
    h.push(['Accept-Encoding', 'gzip, br']);
    if (inm) h.push(['If-None-Match', inm]);
    return h;
  };
  const step = (o: { title: string; note: ReactNode; code?: string; log?: LogEntry | LogEntry[] }, m?: () => void) => r.step(o, m ? () => m() : undefined);

  const seen = new Set<string>();
  const first = (k: string) => {
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  };
  const chip = (who: Who, t: number, text: string, tone: Tone) => {
    s.chips.push({ id: `c${t}`, label: `t=${t}s · ${who}`, text, tone });
  };

  /* ---- Mở đầu ---- */
  step(
    {
      title: `Tài nguyên ${pol.url}: Cache-Control: ${pol.cc}`,
      note: (
        <>
          <p>
            Một tài nguyên đi qua <b>ba tầng</b>: cache riêng của <b>trình duyệt</b> (mỗi người dùng một cái), <b>cache chung</b> (CDN hoặc reverse proxy, phục vụ mọi
            người dùng) và <b>origin</b> (server của bạn). Cache gần người dùng nhất trả lời được thì càng nhanh, origin càng nhẹ.
          </p>
          <p>
            Ai được lưu, lưu bao lâu, khi nào phải hỏi lại: <b>origin quyết định</b> bằng header <code>Cache-Control</code>. Kịch bản: A tải lúc 0 s, 30 s, 90 s và
            130 s; B (người khác) tải lúc 45 s; ở giây {DEPLOY} có deploy bản mới.
          </p>
        </>
      ),
      code: 'server:@policy',
      log: log.app(`Cache-Control: ${pol.cc}`),
    },
    () => {
      refresh(0);
      s.hdrs = respHdrs('HTTP/1.1 200 OK', 'v1');
    },
  );
  const meaning: Record<Preset, ReactNode> = {
    'max-age': (
      <>
        <code>public</code>: cả trình duyệt lẫn CDN được lưu. <code>max-age=60</code>: trong 60 giây kể từ lúc origin tạo response, bản lưu là <b>fresh</b>, dùng
        thẳng không cần hỏi. Hết 60 s thì <b>stale</b>: phải hỏi lại, kèm ETag để có thể nhận 304.
      </>
    ),
    'no-cache': (
      <>
        <code>no-cache</code>: được lưu, nhưng <b>mỗi lần dùng phải hỏi lại origin</b> (validation). Nhờ ETag, câu trả lời thường là 304 không body. Kiểu này hợp với
        HTML: luôn mới, mà vẫn tiết kiệm băng thông.
      </>
    ),
    'no-store': (
      <>
        <code>no-store</code>: <b>không cache nào được lưu</b>, kể cả trình duyệt. Mọi request đều về origin và nhận body đầy đủ.
      </>
    ),
    private: (
      <>
        <code>private</code>: chỉ cache <b>riêng</b> (trình duyệt của chính người dùng) được lưu; cache chung như CDN phải chuyển tiếp mà không lưu.{' '}
        <code>max-age=60</code> áp dụng cho trình duyệt.
      </>
    ),
    's-maxage': (
      <>
        Hai hạn khác nhau: trình duyệt theo <code>max-age=60</code>, còn cache chung (CDN) theo <code>s-maxage=600</code>. CDN giữ lâu để đỡ origin, trình duyệt hỏi
        lại CDN thường xuyên hơn.
      </>
    ),
    immutable: (
      <>
        Tên file chứa <b>hash nội dung</b> (<code>3f9a1c</code>). <code>max-age=31536000</code> (1 năm) + <code>immutable</code>: trong suốt thời gian đó không bao giờ
        hỏi lại, kể cả khi reload. An toàn vì nội dung đổi thì tên file đổi.
      </>
    ),
    swr: (
      <>
        <code>max-age=60</code> như thường, cộng <code>stale-while-revalidate=120</code>: trong 120 s sau khi hết hạn, cache được <b>trả ngay bản cũ</b> rồi tự hỏi
        lại ở nền.
      </>
    ),
  };
  step(
    {
      title: 'Đọc header Cache-Control',
      note: <p>{meaning[preset]}</p>,
      code: 'server:@cc',
    },
    () => {
      s.rowHl = [];
    },
  );
  step(
    {
      title: 'Cache key: URL + Vary',
      note: (
        <>
          <p>
            Mỗi cache tra theo một <b>key</b>: method + URL, cộng giá trị các header request mà response liệt kê trong <code>Vary</code>. Ở đây{' '}
            <code>Vary: Accept-Encoding</code>: bản nén gzip và bản br là hai mục khác nhau, client không hỗ trợ br sẽ không bao giờ nhận nhầm bản br.
          </p>
          <p>
            <code>ETag</code> là "phiên bản" của nội dung (thường là hash). Nó cho phép hỏi lại rẻ: "tôi có bản <code>"v1"</code>, còn đúng không?".
          </p>
        </>
      ),
      code: 'server:@vary,@etag',
    },
    () => {},
  );

  /* ---- Một request ---- */
  const request = (who: 'A' | 'B', t: number) => {
    const url = pol.url2 && t >= DEPLOY ? pol.url2 : pol.url;
    const mine = ent[who] && ent[who]!.url === url ? ent[who] : null;
    const label = `t=${t}s: ${WHO_NAME[who]} cần ${url}`;

    // 1) Trình duyệt tự trả lời được?
    if (mine && fresh(who, mine, t)) {
      const a = ageOf(mine, t);
      const stale = t >= DEPLOY && !pol.url2 && mine.ver === 'v1';
      step(
        {
          title: `${label} → HIT ngay trong trình duyệt (0 ms)`,
          note: (
            <>
              <p>
                Cache của trình duyệt có bản <b>{mine.ver}</b>, tuổi (age) {a} s &lt; {fmtLife(pol.life)}: còn <b>fresh</b>. Trình duyệt dùng luôn,{' '}
                <b>không gửi gì</b> lên mạng: 0 ms, 0 byte, origin không biết có request này.
              </p>
              {pol.immutable && (
                <p>
                  Với <code>immutable</code>, kể cả khi người dùng bấm F5, trình duyệt cũng không hỏi lại: file có hash trong tên thì nội dung không bao giờ đổi.
                </p>
              )}
              {stale && (
                <p>
                  <b>Nhưng origin đã deploy v2 từ giây {DEPLOY}!</b> Người dùng A vẫn thấy v1 cho tới khi hết {fmtLife(pol.life)}. Đây là cái giá của max-age: trong
                  thời gian fresh, không có cách nào bảo trình duyệt "bỏ bản cũ đi". Với file tĩnh, cách chữa là đổi URL (preset immutable); với HTML, dùng no-cache.
                </p>
              )}
            </>
          ),
          code: 'cache_rules.txt:8',
          log: stale ? log.warn(`${who}: HIT nhưng là bản cũ v1 (origin có v2)`) : log.ok(`${who}: HIT (age ${a}s) · 0 ms`),
        },
        () => {
          refresh(t, [who]);
          s.active = [who];
          self(who, `HIT ${mine.ver} · age ${a}s`, stale ? 'danger' : 'ok');
          s.hdrTitle = `Cache ${WHO_NAME[who]} trả lời`;
          s.hdrs = [
            ['', `${mine.ver} lấy từ cache`],
            ['age', `${a} s`],
            ['lifetime', fmtLife(pol.life)],
            ['mạng', 'không gửi gì'],
          ];
          chip(who, t, stale ? 'HIT cũ · 0 ms' : 'HIT · 0 ms', stale ? 'danger' : 'ok');
        },
      );
      return;
    }

    // 1b) stale-while-revalidate
    let background = false;
    if (mine && pol.swr && ageOf(mine, t) < pol.life + pol.swr) {
      const a = ageOf(mine, t);
      background = true;
      step(
        {
          title: `${label} → stale-while-revalidate: trả bản cũ ngay`,
          note: (
            <>
              <p>
                Age {a} s đã quá max-age {pol.life} s, nhưng còn trong cửa sổ <code>stale-while-revalidate={pol.swr}</code>. Trình duyệt <b>trả ngay bản cũ</b> cho
                trang (0 ms), đồng thời gửi một request hỏi lại <b>ở nền</b>. Người dùng không phải chờ; lần sau sẽ có bản mới.
              </p>
              <p className="muted">Đánh đổi: lần này có thể hiển thị dữ liệu cũ thêm tối đa {pol.swr} s. Hợp với danh sách sản phẩm, không hợp với số dư tài khoản.</p>
            </>
          ),
          code: 'cache_rules.txt:10',
          log: log.ok(`${who}: trả stale ngay (0 ms), revalidate ở nền`),
        },
        () => {
          refresh(t, [who]);
          s.active = [who];
          self(who, `trả stale ${mine.ver} ngay`, 'dns');
          chip(who, t, 'SWR · 0 ms', 'ok');
        },
      );
    }

    // 2) Trình duyệt hỏi CDN
    const inm = mine ? etagOf(mine.ver) : null;
    const cdn = ent.C && ent.C.url === url ? ent.C : null;
    const reqText = inm ? `GET + If-None-Match ${inm}` : `GET ${url.length > 16 ? url.slice(0, 15) + '…' : url}`;
    const whyAsk = !mine
      ? pol.store
        ? 'Cache của trình duyệt chưa có gì cho URL này'
        : 'no-store: trình duyệt không bao giờ lưu, nên lần nào cũng phải hỏi'
      : pol.noCache
        ? `Trình duyệt có bản ${mine.ver}, nhưng no-cache bắt buộc hỏi lại origin trước khi dùng`
        : `Bản ${mine.ver} trong trình duyệt đã stale (age ${ageOf(mine, t)} s ≥ ${fmtLife(pol.life)})`;

    if (!cdn) {
      // CDN không có → đi thẳng tới origin
      const ver = originVerFor(url, t);
      const is304 = inm !== null && inm === etagOf(ver);
      step(
        {
          title: `${background ? `t=${t}s (nền)` : label} → CDN không có → origin`,
          note: (
            <>
              <p>
                {whyAsk}. Request đi tới CDN{inm ? <> kèm <code>If-None-Match: {inm}</code> (request <b>có điều kiện</b>: "tôi đang có bản {inm}")</> : ''}.
              </p>
              <p>
                CDN cũng không có bản nào
                {!canStore('C') ? (pol.store ? ' (private: CDN không được phép lưu)' : ' (no-store)') : ' (lần đầu tiên có người hỏi URL này)'}, nên chuyển
                tiếp nguyên request tới origin: đường dài nhất.
              </p>
            </>
          ),
          code: inm ? 'cache_rules.txt:11' : 'cache_rules.txt:4',
          log: [log.net(`${who} → CDN: ${reqText}`), log.net(`CDN → origin (miss)`)],
        },
        () => {
          refresh(t, [who, 'C']);
          s.active = [who, 'C', 'O'];
          send(who, 'C', reqText, 'app');
          send('C', 'O', inm ? `If-None-Match ${inm}` : 'GET (miss)', 'app');
          s.hdrTitle = `Request của ${WHO_NAME[who]}`;
          s.hdrs = reqHdrs(url, inm);
        },
      );
      const storeC = canStore('C');
      const storeB = pol.store;
      step(
        {
          title: is304 ? 'Origin: ETag khớp → 304, trả về trình duyệt' : `Origin: 200 ${ver} (${pol.kb} KB) → ${storeC ? 'CDN lưu, ' : ''}trình duyệt ${storeB ? 'lưu' : 'không lưu'}`,
          note: (
            <>
              {is304 ? (
                <p>
                  Origin tính lại ETag: vẫn là <code>{inm}</code>. Trả <b>304 Not Modified</b>, không có body: vài trăm byte thay vì {pol.kb} KB. Trình duyệt giữ body cũ
                  và đặt lại tuổi về 0.
                </p>
              ) : (
                <p>
                  Origin chạy handler, gửi <b>200</b> kèm toàn bộ {pol.kb} KB, <code>ETag: "{ver}"</code> và <code>Cache-Control: {pol.cc}</code>.
                </p>
              )}
              {preset === 'private' && first('private') && (
                <p>
                  <code>private</code>: dữ liệu riêng của một người. CDN <b>chuyển tiếp nhưng không lưu</b>; chỉ trình duyệt của chính người đó được lưu. Nếu quên{' '}
                  <code>private</code> và CDN lưu giỏ hàng của A, thì B sẽ thấy giỏ hàng của A: sự cố rò rỉ dữ liệu có thật ở nhiều công ty.
                </p>
              )}
              {preset === 'no-store' && first('nostore') && (
                <p>
                  <code>no-store</code>: không cache nào được lưu, kể cả ổ đĩa trình duyệt. Dùng cho dữ liệu nhạy cảm (số dư, thông tin cá nhân). Cái giá: mọi request
                  đều về tới origin.
                </p>
              )}
              {storeC && first('cdnstore') && (
                <p>
                  CDN lưu một bản để phục vụ <b>mọi người dùng khác</b>. Key của nó là URL cộng giá trị các header trong <code>Vary</code> (ở đây{' '}
                  <code>Accept-Encoding</code>: bản gzip và bản br được lưu riêng).
                </p>
              )}
            </>
          ),
          code: is304 ? 'server:@r304' : 'server:@r200',
          log: [
            log.net(is304 ? 'origin → 304 Not Modified' : `origin → 200 ${ver} (${pol.kb} KB)`),
            ...(storeC ? [log.os(`CDN lưu ${ver}`)] : []),
            log.ok(`${who}: ${is304 ? '304' : '200'} · ${LAT_ORIGIN} ms${background ? ' (nền)' : ''}`),
          ],
        },
        () => {
          s.originHits += 1;
          s.bytes += is304 ? 0 : pol.kb;
          if (storeC) ent.C = { url, ver, t, age0: 0 };
          if (storeB) ent[who] = { url, ver: is304 ? mine!.ver : ver, t, age0: 0 };
          refresh(t, [who, 'C']);
          s.active = ['O', 'C', who];
          send('O', 'C', is304 ? '304 (không body)' : `200 ${ver} · ${pol.kb} KB`, is304 ? 'dns' : 'ok');
          send('C', who, is304 ? '304' : `200 ${ver}`, is304 ? 'dns' : 'ok');
          s.hdrTitle = 'Response từ origin';
          s.hdrs = respHdrs(is304 ? 'HTTP/1.1 304 Not Modified' : 'HTTP/1.1 200 OK', ver);
          if (!background) chip(who, t, `origin · ${LAT_ORIGIN} ms`, is304 ? 'dns' : 'danger');
        },
      );
      return;
    }

    // CDN có bản
    const cAge = ageOf(cdn, t);
    if (fresh('C', cdn, t)) {
      const is304 = inm !== null && inm === etagOf(cdn.ver);
      step(
        {
          title: `${background ? `t=${t}s (nền)` : label} → hỏi CDN`,
          note: (
            <p>
              {whyAsk}. Request tới CDN{inm ? <> kèm <code>If-None-Match: {inm}</code></> : ''}. CDN có bản <b>{cdn.ver}</b>, tuổi {cAge} s, hạn với cache chung là{' '}
              {fmtLife(pol.sLife)}
              {pol.sLife !== pol.life ? <> (lấy từ <code>s-maxage</code>, ưu tiên hơn max-age ở cache chung)</> : ''}: còn fresh.
            </p>
          ),
          code: 'cache_rules.txt:6',
          log: log.net(`${who} → CDN: ${reqText}`),
        },
        () => {
          refresh(t, [who, 'C']);
          s.active = [who, 'C'];
          send(who, 'C', reqText, 'app');
          s.hdrTitle = `Request của ${WHO_NAME[who]}`;
          s.hdrs = reqHdrs(url, inm);
        },
      );
      const ageStale = cAge >= pol.life && !pol.noCache;
      step(
        {
          title: `CDN HIT: ${is304 ? '304' : `200 ${cdn.ver}`} kèm Age: ${cAge} (${LAT_CDN} ms)`,
          note: (
            <>
              <p>
                CDN trả lời ngay, <b>origin không biết gì</b>. {is304 ? <>ETag khớp nên chỉ cần <b>304</b>, không body.</> : <>Gửi 200 kèm {pol.kb} KB từ bộ nhớ CDN.</>}{' '}
                Header <code>Age: {cAge}</code> cho biết bản này đã nằm ở cache chung {cAge} giây.
              </p>
              {first('age') && (
                <p>
                  Trình duyệt tính tuổi = Age + thời gian nằm ở trình duyệt. Nên bản {WHO_NAME[who]} vừa nhận chỉ còn fresh thêm {Math.max(0, pol.life - cAge)} s chứ
                  không phải trọn {pol.life} s.
                </p>
              )}
              {ageStale && (
                <p>
                  <b>Age {cAge} ≥ max-age {pol.life}</b>: bản này tới trình duyệt là đã stale ngay. Từ giờ trình duyệt sẽ hỏi lại CDN mỗi lần (rẻ, nhưng vẫn tốn 1
                  round-trip), cho tới khi CDN tự làm mới.
                </p>
              )}
              {t >= DEPLOY && !pol.url2 && cdn.ver === 'v1' && (
                <p>
                  <b>Origin đã có v2</b>, nhưng CDN còn giữ v1 tới khi hết s-maxage ({fmtLife(pol.sLife)}). Mọi người dùng thấy bản cũ. Deploy phải đi kèm{' '}
                  <b>purge</b> (xoá cache CDN theo URL hoặc tag), hoặc dùng URL mới.
                </p>
              )}
            </>
          ),
          code: 'cache_rules.txt:8',
          log: [
            log.net(`CDN → ${who}: ${is304 ? '304' : '200'} Age: ${cAge}`),
            t >= DEPLOY && !pol.url2 && cdn.ver === 'v1' ? log.warn('CDN trả v1 dù origin đã có v2') : log.ok(`${who}: CDN HIT · ${LAT_CDN} ms`),
          ],
        },
        () => {
          s.bytes += is304 ? 0 : pol.kb;
          if (canStore(who)) ent[who] = { url, ver: cdn.ver, t, age0: cAge };
          refresh(t, [who, 'C']);
          s.active = ['C', who];
          send('C', who, is304 ? `304 · Age ${cAge}` : `200 ${cdn.ver} · Age ${cAge}`, is304 ? 'dns' : 'ok');
          s.hdrTitle = 'Response từ CDN';
          s.hdrs = respHdrs(is304 ? 'HTTP/1.1 304 Not Modified' : 'HTTP/1.1 200 OK', cdn.ver, cAge);
          if (!background) chip(who, t, `CDN · ${LAT_CDN} ms`, t >= DEPLOY && !pol.url2 && cdn.ver === 'v1' ? 'danger' : 'kernel');
        },
      );
      return;
    }

    // CDN có bản nhưng stale / no-cache → hỏi lại origin
    step(
      {
        title: `${background ? `t=${t}s (nền)` : label} → CDN phải hỏi lại origin`,
        note: (
          <>
            <p>
              {whyAsk}. Request tới CDN{inm ? <> kèm <code>If-None-Match: {inm}</code></> : ''}.
            </p>
            <p>
              CDN có bản <b>{cdn.ver}</b> nhưng {pol.noCache ? <><code>no-cache</code> bắt nó cũng phải hỏi lại</> : <>tuổi {cAge} s đã quá {fmtLife(pol.sLife)}</>}. Nó
              gửi request có điều kiện tới origin: <code>If-None-Match: "{cdn.ver}"</code>.
              {first('nocache') && pol.noCache && (
                <>
                  {' '}
                  Chú ý: <code>no-cache</code> <b>không</b> có nghĩa "đừng lưu" (đó là no-store). Nó nghĩa là "lưu được, nhưng lần nào dùng cũng phải hỏi lại".
                </>
              )}
            </p>
          </>
        ),
        code: pol.noCache ? 'cache_rules.txt:7' : 'cache_rules.txt:11',
        log: [log.net(`${who} → CDN: ${reqText}`), log.net(`CDN → origin: If-None-Match "${cdn.ver}"`)],
      },
      () => {
        refresh(t, [who, 'C']);
        s.active = [who, 'C', 'O'];
        send(who, 'C', reqText, 'app');
        send('C', 'O', `If-None-Match "${cdn.ver}"`, 'app');
        s.hdrTitle = 'Request của CDN tới origin';
        s.hdrs = reqHdrs(url, `"${cdn.ver}"`);
      },
    );
    const ver = originVerFor(url, t);
    const originSame = etagOf(ver) === etagOf(cdn.ver);
    const toClient304 = inm !== null && inm === etagOf(ver);
    step(
      {
        title: originSame
          ? `Origin: 304 → CDN làm mới → ${toClient304 ? '304' : '200'} cho ${who}`
          : `Origin: đã đổi → 200 ${ver} → CDN thay bản mới → ${who}`,
        note: (
          <>
            {originSame ? (
              <p>
                Nội dung chưa đổi: origin trả <b>304</b> (không body). CDN giữ body cũ, đặt tuổi về 0, rồi trả cho {WHO_NAME[who]}{' '}
                {toClient304 ? <>một <b>304</b> (nó cũng đã có bản này)</> : <>bản đầy đủ <b>200</b> (nó chưa có gì)</>}. Đường truyền dài nhất chỉ mang vài trăm byte.
              </p>
            ) : (
              <p>
                Deploy lúc {DEPLOY} s đã đổi nội dung: ETag mới <code>"{ver}"</code> khác <code>"{cdn.ver}"</code>, nên origin trả <b>200</b> kèm body mới. CDN thay bản,
                trình duyệt nhận ngay <b>{ver}</b>. Đây là ưu điểm của no-cache/ETag: người dùng thấy nội dung mới ngay sau deploy.
              </p>
            )}
            {first('304') && originSame && (
              <p className="muted">
                Thay cho ETag, server có thể dùng <code>Last-Modified</code>; client hỏi lại bằng <code>If-Modified-Since</code>. ETag chính xác hơn (độ phân giải
                giây, nhiều server cùng file khác mtime…).
              </p>
            )}
          </>
        ),
        code: originSame ? 'server:@r304' : 'server:@r200',
        log: [
          log.net(originSame ? 'origin → CDN: 304' : `origin → CDN: 200 ${ver} (${pol.kb} KB)`),
          log.ok(`${who}: ${toClient304 ? '304' : '200'} · ${LAT_ORIGIN} ms${background ? ' (nền)' : ''}`),
        ],
      },
      () => {
        s.originHits += 1;
        s.bytes += (originSame ? 0 : pol.kb) + (toClient304 ? 0 : pol.kb);
        ent.C = { url, ver, t, age0: 0 };
        if (canStore(who)) ent[who] = { url, ver, t, age0: 0 };
        refresh(t, [who, 'C']);
        s.active = ['O', 'C', who];
        send('O', 'C', originSame ? '304 (không body)' : `200 ${ver} · ${pol.kb} KB`, originSame ? 'dns' : 'ok');
        send('C', who, toClient304 ? '304' : `200 ${ver}`, toClient304 ? 'dns' : 'ok');
        s.hdrTitle = 'Response từ origin';
        s.hdrs = respHdrs(originSame ? 'HTTP/1.1 304 Not Modified' : 'HTTP/1.1 200 OK', ver);
        if (!background) chip(who, t, `${toClient304 ? '304' : '200'} · ${LAT_ORIGIN} ms`, toClient304 ? 'dns' : 'danger');
      },
    );
  };

  request('A', 0);
  request('A', 30);
  request('B', 45);
  request('A', 90);
  step(
    {
      title: `t=${DEPLOY}s: deploy bản mới`,
      note: pol.url2 ? (
        <>
          <p>
            Build mới sinh file <code>app.7b2e4d.js</code>: hash trong tên lấy từ nội dung, nội dung đổi thì tên đổi. File HTML (để <code>no-cache</code>) giờ trỏ
            tới tên mới. Bản cũ <code>app.3f9a1c.js</code> vẫn nằm trong các cache, nhưng không ai hỏi tới nó nữa.
          </p>
          <p>Đây là <b>cache busting</b>: không cần xoá cache, chỉ cần đổi URL.</p>
        </>
      ) : (
        <p>
          Origin giờ trả <b>v2</b> cho <code>{pol.url}</code>, ETag <code>"v2"</code>. Các cache không hề được báo. Câu hỏi: người dùng thấy v2 lúc nào?
        </p>
      ),
      code: pol.url2 ? 'server:@static' : 'server:@etag',
      log: log.app(pol.url2 ? 'deploy: app.3f9a1c.js → app.7b2e4d.js' : 'deploy: origin trả v2'),
    },
    () => {
      refresh(DEPLOY);
      s.active = ['O'];
      self('O', pol.url2 ? 'deploy: app.7b2e4d.js' : 'deploy v2', 'dns');
      s.chips.push({ id: 'deploy', label: `t=${DEPLOY}s`, text: 'deploy', tone: 'dns' });
      s.hdrTitle = 'Origin sau deploy';
      s.hdrs = pol.url2
        ? [
            ['', 'index.html (no-cache) trỏ tới'],
            ['script', '/static/app.7b2e4d.js'],
            ['bản cũ', 'app.3f9a1c.js: bỏ'],
          ]
        : [
            ['', `${pol.url}: v2`],
            ['ETag', '"v2"'],
            ['cache', 'không được báo gì'],
          ];
    },
  );
  request('A', 130);

  const seesNew: Record<Preset, string> = {
    'max-age': 'tối đa 60 s sau deploy (tới khi bản trong trình duyệt hết hạn), cộng thời gian CDN còn giữ bản cũ',
    'no-cache': 'ngay lần tải đầu tiên sau deploy, vì lần nào cũng hỏi lại origin',
    'no-store': 'ngay lập tức, vì không ai lưu gì',
    private: 'tối đa 60 s (bản trong trình duyệt), CDN không giữ gì',
    's-maxage': 'tới khi CDN hết s-maxage (600 s) hoặc bạn purge CDN; trình duyệt hỏi lại cũng chỉ nhận bản cũ từ CDN',
    immutable: 'ngay khi HTML trỏ tới tên file mới; bản cũ nằm yên trong cache mà không gây hại',
    swr: 'chậm nhất max-age + một lần tải (lần tải "stale" kích hoạt làm mới ở nền)',
  };
  step(
    {
      title: 'Sau deploy: ai thấy bản mới, khi nào?',
      note: (
        <>
          <p>
            Với <code>{pol.cc}</code>, người dùng thấy nội dung mới {seesNew[preset]}.
          </p>
          <p>
            Không có cách nào "gọi" trình duyệt của người dùng để xoá cache. Bạn chỉ điều khiển được hai thứ: thời hạn lúc trả response (đặt trước, không sửa được), và
            URL (đổi tên là cache mới). CDN thì khác: nó là của bạn, purge được.
          </p>
        </>
      ),
      code: 'cache_rules.txt:8',
      log: log.app(`thấy bản mới: ${seesNew[preset].split(',')[0]}`),
    },
    () => {
      s.active = [];
    },
  );

  /* ---- Kết ---- */
  const outcome: Record<Preset, ReactNode> = {
    'max-age': (
      <>
        Trong 60 s trình duyệt tự trả lời (0 ms); hết hạn thì hỏi lại bằng ETag (304 rất nhẹ). Nhược điểm: sau deploy, người dùng có thể thấy bản cũ tới 60 s.
      </>
    ),
    'no-cache': <>Lần nào cũng hỏi lại (tốn 1 round-trip) nhưng hầu hết là 304 nhẹ, và nội dung mới tới người dùng ngay sau deploy. Hợp với HTML.</>,
    'no-store': <>Không cache nào lưu, mọi request về origin với body đầy đủ. Đúng cho dữ liệu nhạy cảm, đắt cho mọi thứ khác.</>,
    private: <>Trình duyệt cache dữ liệu riêng, CDN không bao giờ lưu: không rò rỉ giữa người dùng. Request của B vẫn về origin.</>,
    's-maxage': (
      <>
        CDN giữ lâu (600 s), trình duyệt hỏi lại CDN thường xuyên: origin rất nhẹ. Nhưng sau deploy, mọi người thấy bản cũ tới khi CDN hết hạn, trừ khi bạn purge.
      </>
    ),
    immutable: <>File tĩnh có hash: cache 1 năm, không bao giờ hỏi lại; deploy đổi tên file nên người dùng nhận bản mới ngay. Chiến lược tốt nhất cho JS/CSS/ảnh build.</>,
    swr: <>Hết hạn vẫn trả ngay bản cũ và làm mới ở nền: người dùng hầu như không phải chờ, đổi lại có thể thấy dữ liệu cũ thêm một nhịp.</>,
  };
  step(
    {
      title: `Kết quả: origin xử lý ${s.originHits} request, truyền ${s.bytes} KB`,
      note: (
        <>
          <p>
            Với <code>{pol.cc}</code>: {outcome[preset]}
          </p>
          <p>Hàng chip dưới cùng là từng lần tải: ai trả lời và mất bao lâu (ước lượng: trình duyệt 0 ms, CDN 20 ms, origin 220 ms).</p>
        </>
      ),
      code: 'server:@cc',
      log: log.ok(`origin: ${s.originHits} request · ${s.bytes} KB qua mạng`),
    },
    () => {
      s.active = [];
      s.rowHl = [];
    },
  );
  step(
    {
      title: 'Tổng kết: chọn Cache-Control theo loại tài nguyên',
      note: (
        <>
          <p>
            File build có hash: <code>max-age=31536000, immutable</code>. HTML: <code>no-cache</code> + ETag. API công khai: <code>max-age</code> ngắn hoặc{' '}
            <code>s-maxage</code> + purge. Dữ liệu của từng người: <code>private</code>. Dữ liệu nhạy cảm: <code>no-store</code>.
          </p>
          <p>Thử đổi Inputs sang các preset khác và so sánh hàng chip, số request tới origin, và việc ai thấy v2 sau deploy.</p>
        </>
      ),
      log: log.ok('freshness (max-age) + validation (ETag/304)'),
    },
    () => {},
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const AX: Record<Actor, number> = { A: 69, B: 182, C: 330, O: 480 };
const TOP = 112;
const ROW = 29;
const WIN = 11;

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const raw = String(inputs.preset ?? 'max-age');
  const pol = POLICIES[(raw in POLICIES ? raw : 'max-age') as Preset];
  const vis = s.msgs.slice(-WIN);
  const last = s.msgs[s.msgs.length - 1]?.id;
  const isOn = (a: Actor) => s.active.includes(a);

  return (
    <Stage label="HTTP caching qua trình duyệt, CDN và origin">
      <Label x={14} y={22} size={14} weight={700}>
        {pol.url} · Cache-Control: {pol.cc}
      </Label>

      <Box x={14} y={34} w={110} h={50} title="Trình duyệt A" sub="cache riêng" tone="app" active={isOn('A')} />
      <Box x={128} y={34} w={110} h={50} title="Trình duyệt B" sub="cache riêng" tone="app" active={isOn('B')} />
      <Box x={262} y={34} w={136} h={50} title="CDN / proxy" sub="cache chung" tone="kernel" active={isOn('C')} />
      <Box x={414} y={34} w={132} h={50} title="Origin" sub={`có: ${s.originVer}`} tone="net" active={isOn('O')} />
      {(['A', 'B', 'C', 'O'] as Actor[]).map((a) => (
        <line key={a} x1={AX[a]} x2={AX[a]} y1={86} y2={432} style={{ stroke: 'var(--line-2)', strokeDasharray: '4 5' }} />
      ))}

      {vis.map((m, i) => {
        const y = TOP + i * ROW;
        if (m.self) {
          const w = m.text.length * 6.7 + 14;
          const x0 = m.from === 'O' ? AX.O - w + 30 : AX[m.from] - 12;
          return (
            <Mover key={m.id} x={0} y={y}>
              <g className={`tone-${m.tone}`}>
                <rect x={x0} y={-2} width={w} height={20} rx={10} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: m.id === last ? 2 : 1 }} />
                <text x={x0 + w / 2} y={12} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--text)' }}>
                  {m.text}
                </text>
              </g>
            </Mover>
          );
        }
        const [a, b] = [AX[m.from], AX[m.to]];
        const dir = b > a ? 1 : -1;
        return (
          <Mover key={m.id} x={0} y={y}>
            <Wire from={[a + 4 * dir, 0]} to={[b - 4 * dir, 14]} arrow="end" tone={m.tone} label={m.text} active={m.id === last} />
          </Mover>
        );
      })}

      {/* Bảng bên phải */}
      <Html x={560} y={8} w={390} h={222}>
        <MiniTable title={s.hdrTitle} head={['Header', 'Giá trị']} rows={s.hdrs.map(([k, v]) => [k, v])} highlight={[0]} tone="net" />
      </Html>
      <Html x={560} y={236} w={390} h={146}>
        <MiniTable title={`Các cache lúc t = ${s.now} s`} head={['Cache', 'Bản', 'Age / hạn (s)', 'Trạng thái']} rows={s.rows.map((r) => [r.who, r.ver, r.age, r.state])} highlight={s.rowHl} tone="kernel" />
      </Html>
      <Label x={564} y={404} size={13.5}>
        Origin đã xử lý: {s.originHits} request · body đã truyền: {s.bytes} KB
      </Label>
      <Label x={564} y={428} size={12.5} tone="muted">
        ước lượng: trình duyệt 0 ms · CDN 20 ms · origin 220 ms
      </Label>

      {/* Hàng chip: từng lần tải */}
      <line x1={20} x2={940} y1={448} y2={448} style={{ stroke: 'var(--line-2)' }} />
      {s.chips.map((c, i) => {
        const x = 24 + i * 153;
        return (
          <Mover key={c.id} x={x} y={456}>
            <text x={70} y={14} textAnchor="middle" fontSize={13} style={{ fill: 'var(--muted)' }}>
              {c.label}
            </text>
            <g className={`tone-${c.tone}`}>
              <rect x={0} y={22} width={140} height={26} rx={8} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.5 }} />
              <text x={70} y={40} textAnchor="middle" fontSize={11.5} className="mono" style={{ fill: 'var(--text)' }}>
                {c.text}
              </text>
            </g>
          </Mover>
        );
      })}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cache HTTP quan trọng?</h2>
      <p>
        Request nhanh nhất là request không phải gửi. Một trang web tải hàng chục file JS, CSS, ảnh; một app gọi lặp lại cùng một API danh mục. Nếu trình duyệt hay CDN
        trả lời được, người dùng đỡ một round-trip (hoặc cả trăm ms tới origin), băng thông giảm, origin đỡ tải. Ngược lại, cache sai thì người dùng thấy dữ liệu cũ,
        hoặc tệ hơn, thấy dữ liệu của người khác.
      </p>
      <p>
        Cache HTTP có hai ý tưởng tách biệt: <b>freshness</b> (bản này còn dùng được bao lâu mà không cần hỏi: <code>max-age</code>) và <b>validation</b> (hết hạn
        rồi thì hỏi "bản tôi có còn đúng không?" bằng <code>ETag</code>/<code>If-None-Match</code>, được <code>304</code> rất nhẹ).
      </p>

      <h2>Các chỉ thị Cache-Control</h2>
      <table>
        <thead>
          <tr>
            <th>Chỉ thị</th>
            <th>Nghĩa</th>
            <th>Dùng cho</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <code>max-age=N</code>
            </td>
            <td>Fresh trong N giây kể từ lúc origin tạo response</td>
            <td>Mọi thứ có thể cũ một chút</td>
          </tr>
          <tr>
            <td>
              <code>s-maxage=N</code>
            </td>
            <td>Như max-age nhưng chỉ cho cache chung (CDN), ưu tiên hơn max-age ở đó</td>
            <td>API công khai: CDN giữ lâu, trình duyệt ngắn</td>
          </tr>
          <tr>
            <td>
              <code>no-cache</code>
            </td>
            <td>Được lưu, nhưng phải hỏi lại origin trước mỗi lần dùng</td>
            <td>HTML, dữ liệu cần mới nhưng muốn 304</td>
          </tr>
          <tr>
            <td>
              <code>no-store</code>
            </td>
            <td>Không cache nào được lưu</td>
            <td>Dữ liệu nhạy cảm</td>
          </tr>
          <tr>
            <td>
              <code>private</code>
            </td>
            <td>Chỉ cache riêng (trình duyệt) được lưu</td>
            <td>Dữ liệu theo người dùng</td>
          </tr>
          <tr>
            <td>
              <code>public</code>
            </td>
            <td>Cho phép cache chung lưu, kể cả khi request có Authorization</td>
            <td>Tài nguyên công khai</td>
          </tr>
          <tr>
            <td>
              <code>immutable</code>
            </td>
            <td>Trong thời gian fresh, đừng hỏi lại kể cả khi người dùng reload</td>
            <td>File có hash trong tên</td>
          </tr>
          <tr>
            <td>
              <code>stale-while-revalidate=N</code>
            </td>
            <td>Hết hạn trong vòng N giây: trả bản cũ ngay, làm mới ở nền</td>
            <td>Dữ liệu chấp nhận cũ một nhịp</td>
          </tr>
          <tr>
            <td>
              <code>stale-if-error=N</code>
            </td>
            <td>Origin lỗi (5xx) thì được dùng bản cũ thêm N giây</td>
            <td>Tăng độ sẵn sàng</td>
          </tr>
          <tr>
            <td>
              <code>must-revalidate</code>
            </td>
            <td>Hết hạn thì bắt buộc hỏi lại, không được tự ý dùng bản cũ</td>
            <td>Dữ liệu không chấp nhận cũ</td>
          </tr>
        </tbody>
      </table>

      <h2>Validation: ETag, Last-Modified và 304</h2>
      <pre>
        <code>{`# Lần đầu
GET /products.json
← 200 OK
  Cache-Control: max-age=60
  ETag: "v7"
  (120 KB body)

# Sau 60 s, bản đã stale: hỏi có điều kiện
GET /products.json
If-None-Match: "v7"
← 304 Not Modified          (không body: dùng bản cũ, đặt lại tuổi)`}</code>
      </pre>
      <p>
        <code>Last-Modified</code> + <code>If-Modified-Since</code> là cách cũ hơn, theo thời gian sửa (độ phân giải 1 giây). Nếu response không có Cache-Control lẫn
        Expires nhưng có Last-Modified, cache được phép tự đoán thời hạn (<b>heuristic freshness</b>, thường 10% khoảng thời gian từ lần sửa cuối): một nguồn gây "cache
        lâu không hiểu vì sao". Hãy luôn đặt Cache-Control rõ ràng.
      </p>

      <h2>Vary: cache key không chỉ là URL</h2>
      <p>
        Nếu response khác nhau theo header của request (nén gzip/br, ngôn ngữ), origin phải nói rõ bằng <code>Vary: Accept-Encoding</code>. Cache sẽ lưu một bản cho
        mỗi giá trị. Quên Vary: client không hỗ trợ br có thể nhận bản br. Lạm dụng <code>Vary: User-Agent</code> hay <code>Vary: Cookie</code> thì gần như mỗi người
        một bản, tỷ lệ hit về 0.
      </p>

      <h2>Chiến lược theo loại tài nguyên</h2>
      <table>
        <thead>
          <tr>
            <th>Tài nguyên</th>
            <th>Header gợi ý</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>JS/CSS/ảnh build có hash (app.3f9a1c.js)</td>
            <td>
              <code>public, max-age=31536000, immutable</code>
            </td>
          </tr>
          <tr>
            <td>index.html, trang SSR</td>
            <td>
              <code>no-cache</code> + ETag (hoặc max-age vài giây ở CDN + purge khi deploy)
            </td>
          </tr>
          <tr>
            <td>API công khai (danh mục, bài viết)</td>
            <td>
              <code>public, max-age=30, s-maxage=300, stale-while-revalidate=60</code>
            </td>
          </tr>
          <tr>
            <td>API theo người dùng (giỏ hàng, hồ sơ)</td>
            <td>
              <code>private, max-age=0</code> hoặc <code>private, no-cache</code>
            </td>
          </tr>
          <tr>
            <td>Số dư, token, dữ liệu nhạy cảm</td>
            <td>
              <code>no-store</code>
            </td>
          </tr>
        </tbody>
      </table>
      <p className="muted">
        Giản lược trong mô phỏng: mỗi cache chỉ giữ một bản cho mỗi người; CDN với stale-while-revalidate được mô phỏng như hỏi lại đồng bộ; bỏ qua bộ nhớ "back/forward
        cache" của trình duyệt và hành vi riêng khi người dùng bấm reload (reload thường gửi request có điều kiện với mọi tài nguyên không immutable).
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>CDN cache response cá nhân</b>: quên <code>private</code>, hoặc CDN được cấu hình "cache mọi thứ 5 phút". Người dùng B thấy trang tài khoản của A. Luôn
          đặt <code>private</code>/<code>no-store</code> cho response phụ thuộc cookie hay token, và cấu hình CDN không cache response có <code>Set-Cookie</code>.
        </li>
        <li>
          <b>Hiểu nhầm no-cache là "không lưu"</b>. Muốn không lưu thì dùng <code>no-store</code>.
        </li>
        <li>
          <b>Đặt max-age dài cho file không có hash</b> (<code>/app.js</code>): deploy xong người dùng vẫn chạy JS cũ, gọi API mới, lỗi khó hiểu. Chỉ cache dài khi
          URL đổi theo nội dung.
        </li>
        <li>
          <b>HTML bị cache lâu</b>: HTML cũ trỏ tới file JS đã bị xoá sau deploy → trang trắng. Giữ file cũ thêm một thời gian và để HTML no-cache.
        </li>
        <li>
          <b>Cache cả lỗi</b>: CDN lưu 500 hay 404 tạm thời rồi phát cho mọi người. Kiểm tra cấu hình "negative caching" của CDN.
        </li>
        <li>
          <b>ETag khác nhau giữa các server</b> sau load balancer (ETag dựa trên inode/mtime): 304 không bao giờ xảy ra. Dùng ETag từ hash nội dung.
        </li>
      </ul>

      <h2>Góc senior</h2>
      <ul>
        <li>
          <b>Purge và surrogate key</b>: CDN cho gắn tag vào response (<code>Surrogate-Key</code>, <code>Cache-Tag</code>), deploy hoặc cập nhật sản phẩm thì purge theo
          tag thay vì từng URL. Đây là cách giữ s-maxage dài mà vẫn cập nhật nhanh.
        </li>
        <li>
          <b>Request collapsing</b>: khi một URL hot hết hạn, hàng nghìn request cùng lúc có thể đổ về origin (thundering herd). CDN và nginx (
          <code>proxy_cache_lock on</code>) gộp chúng thành một request; stale-while-revalidate cũng giúp.
        </li>
        <li>
          <b>Thiết kế cache key</b>: bỏ query string không ảnh hưởng nội dung (utm_*), chuẩn hoá thứ tự tham số, cẩn thận với cookie trong key.
        </li>
        <li>
          <b>Đo tỷ lệ hit</b> (cache hit ratio) và bytes từ origin; header <code>Age</code>, <code>X-Cache: HIT/MISS</code>, <code>CF-Cache-Status</code> giúp debug.
        </li>
        <li>
          <b>stale-if-error</b> biến CDN thành lớp chống sập: origin lỗi vài phút người dùng vẫn đọc được nội dung.
        </li>
        <li>
          Cache HTTP là tầng ngoài cùng; bên trong còn cache ứng dụng (<a href="#/lesson/redis-cache">Redis</a>, <a href="#/lesson/cache-aside">cache-aside</a>) với
          các vấn đề vô hiệu hoá tương tự.
        </li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>no-cache khác no-store thế nào?</b> no-cache: lưu được, phải hỏi lại trước khi dùng. no-store: không được lưu.
        </li>
        <li>
          <b>ETag và 304 tiết kiệm được gì, không tiết kiệm được gì?</b> Tiết kiệm băng thông body và công render (nếu server kiểm tra ETag trước khi tính toán), nhưng
          vẫn tốn 1 round-trip.
        </li>
        <li>
          <b>Làm sao cache file JS 1 năm mà vẫn deploy được bản mới?</b> Đặt hash nội dung vào tên file; HTML no-cache trỏ tới tên mới.
        </li>
        <li>
          <b>max-age và s-maxage khác gì?</b> s-maxage chỉ áp dụng cho cache chung và ghi đè max-age ở đó.
        </li>
        <li>
          <b>Vì sao trang cá nhân của user A lại hiện cho user B?</b> Cache chung lưu response cá nhân: thiếu private/no-store hoặc thiếu Vary phù hợp.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Xem header cache của một URL
curl -sI https://example.com/ | grep -iE 'cache-control|etag|last-modified|age|vary|x-cache'

# Gửi request có điều kiện: mong đợi 304
curl -sI https://example.com/ -H 'If-None-Match: "<etag ở trên>"'

# DevTools → Network: cột Size hiện "(memory cache)", "(disk cache)", "304"
#   tick "Disable cache" để bỏ qua cache khi debug

# nginx làm cache chung trước app
proxy_cache_path /var/cache/nginx keys_zone=api:10m max_size=1g;
location /api/public/ {
    proxy_pass http://app;
    proxy_cache api;
    proxy_cache_lock on;                         # gộp request khi miss
    proxy_cache_use_stale error timeout updating; # stale-if-error / swr
    add_header X-Cache $upstream_cache_status;   # HIT / MISS / EXPIRED
}`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/http-basics">HTTP cơ bản</a>, <a href="#/lesson/cdn">CDN</a>, <a href="#/lesson/redis-cache">Redis cache</a>,{' '}
        <a href="#/lesson/cache-aside">Cache-aside</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'http-caching',
  section: 'net',
  order: 175,
  stage: 7,
  level: 'Junior',
  title: 'HTTP caching: Cache-Control, ETag & 304',
  short: 'HTTP caching',
  summary: 'Trình duyệt và proxy cache phản hồi thế nào: max-age, no-cache, ETag, If-None-Match, Vary và cache busting.',
  code: [
    { name: 'server', lang: 'go', source: '', variants: SERVER, caption: 'Origin đặt Cache-Control, ETag, trả 304' },
    { name: 'cache_rules.txt', lang: 'text', source: RULES, caption: 'Một cache quyết định thế nào' },
  ],
  inputs: [
    {
      key: 'preset',
      label: 'Cache-Control của response',
      type: 'select',
      options: [
        { value: 'max-age', label: 'public, max-age=60' },
        { value: 'no-cache', label: 'no-cache + ETag (HTML)' },
        { value: 'no-store', label: 'no-store (dữ liệu nhạy cảm)' },
        { value: 'private', label: 'private, max-age=60 (theo user)' },
        { value: 's-maxage', label: 'max-age=60, s-maxage=600' },
        { value: 'immutable', label: 'max-age=1 năm, immutable + hash' },
        { value: 'swr', label: 'max-age=60, stale-while-revalidate' },
      ],
      hint: 'Cùng kịch bản 5 lần tải + 1 lần deploy, khác header',
    },
  ],
  defaults: { preset: 'max-age' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Request' },
    { tone: 'ok', label: '200 kèm body / cache HIT' },
    { tone: 'dns', label: '304 Not Modified / deploy' },
    { tone: 'kernel', label: 'Cache chung (CDN)' },
    { tone: 'danger', label: 'Về tới origin / bản cũ sau deploy' },
  ],
};

export default lesson;
