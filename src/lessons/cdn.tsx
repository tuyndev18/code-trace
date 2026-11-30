import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Label, Packet, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Region = 'vn' | 'eu' | 'us';
type Preset = 'swr' | 'nocache' | 'nostore' | 'immutable';
type Mark = 'miss' | 'hit' | 'reval' | 'stale' | 'purge' | 'new' | null;

interface Entry {
  key: string;
  ver: string;
  born: number;
  ttl: number;
  mark: Mark;
}

interface UserS {
  status: string;
  tone: Tone;
  line1: string;
  line2: string;
}

interface Part {
  t: string;
  ms: number;
  tone: Tone;
}

interface S {
  t: number;
  edges: Record<Region, Entry[]>;
  users: Record<Region, UserS>;
  origin: { ver: string; reqs: number; status: string; tone: Tone; cc: string[] };
  hl: string[];
  pkt: { key: string; region: Region; seg: 'ue' | 'eo'; text: string; tone: Tone } | null;
  lat: { who: string; rows: { label: string; parts: Part[] }[] } | null;
}

const REG: Record<Region, { user: string; pop: string; ue: number; eo: number }> = {
  vn: { user: 'Hà Nội', pop: 'PoP Hà Nội', ue: 6, eo: 40 },
  eu: { user: 'Berlin', pop: 'PoP Frankfurt', ue: 8, eo: 160 },
  us: { user: 'New York', pop: 'PoP Ashburn', ue: 7, eo: 220 },
};
const REGIONS: Region[] = ['vn', 'eu', 'us'];

const PRESET: Record<Preset, { path: string; cc: string[]; edgeTtl: number; browserTtl: number; store: boolean; reval: boolean; proc: number }> = {
  swr: { path: '/p/42', cc: ['public, max-age=60', 's-maxage=600'], edgeTtl: 600, browserTtl: 60, store: true, reval: false, proc: 40 },
  nocache: { path: '/p/42', cc: ['no-cache'], edgeTtl: 0, browserTtl: 0, store: true, reval: true, proc: 40 },
  nostore: { path: '/p/42', cc: ['private, no-store'], edgeTtl: 0, browserTtl: 0, store: false, reval: false, proc: 40 },
  immutable: { path: '/app.3f9a.js', cc: ['public, immutable', 'max-age=31536000'], edgeTtl: 31536000, browserTtl: 31536000, store: true, reval: false, proc: 2 },
};

/* ---------------- Code ---------------- */

const ORIGIN: CodeFile['variants'] = {
  go: {
    file: 'server.go',
    source: `// server.go: origin ở Singapore, đặt header cache cho CDN
package main

import (
	"net/http"
)

func product(w http.ResponseWriter, r *http.Request) {
	p := db.GetProduct(r.Context(), r.PathValue("id"))
	etag := \`"\` + p.Version + \`"\`                 // "v1", "v2"… «etag»
	h := w.Header()
	h.Set("Cache-Control", cachePreset)      // vd "public, max-age=60, s-maxage=600" «cc»
	h.Set("ETag", etag) «setetag»
	h.Set("Surrogate-Key", "product-"+p.ID)  // tag để purge «skey»
	if r.Header.Get("If-None-Match") == etag { «inm»
		w.WriteHeader(http.StatusNotModified) // 304: không gửi lại body «r304»
		return
	}
	w.Write(renderProductPage(p))            // 200 + HTML ~40 ms «send»
}

func main() {
	http.HandleFunc("GET /p/{id}", product)
	// file build có hash trong tên: cache 1 năm, không bao giờ cần purge
	files := http.FileServer(http.Dir("dist"))
	http.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable") «static»
		files.ServeHTTP(w, r)
	})
	http.ListenAndServe(":8080", nil)
}
`,
  },
  node: {
    file: 'server.ts',
    source: `// server.ts: origin ở Singapore, đặt header cache cho CDN (Express)
import express from "express";
const app = express();

app.get("/p/:id", async (req, res) => {
  const product = await db.getProduct(req.params.id);
  const etag = '"' + product.version + '"';      // "v1", "v2"… «etag»
  res.set("Cache-Control", CACHE_PRESET);   // vd "public, max-age=60, s-maxage=600" «cc»
  res.set("ETag", etag); «setetag»
  res.set("Surrogate-Key", "product-" + product.id); // tag để purge «skey»
  if (req.headers["if-none-match"] === etag) { «inm»
    return res.status(304).end();            // 304: không gửi lại body «r304»
  }
  res.send(renderProductPage(product));      // 200 + HTML ~40 ms «send»
});

// file build có hash trong tên: cache 1 năm, không bao giờ cần purge
app.use("/", express.static("dist", { immutable: true, maxAge: "1y" })); «static»
app.listen(8080);
`,
  },
  java: {
    file: 'ProductController.java',
    source: `// ProductController.java: origin ở Singapore (Spring Boot)
@RestController
class ProductController {
  @Autowired ProductRepository db;

  @GetMapping("/p/{id}")
  ResponseEntity<String> page(@PathVariable String id,
      @RequestHeader(value = "If-None-Match", required = false) String ifNoneMatch) {
    Product p = db.findById(id).orElseThrow();
    String etag = '"' + p.version() + '"';           // "v1", "v2"… «etag»
    if (etag.equals(ifNoneMatch)) { «inm»
      return ResponseEntity.status(304).eTag(etag).build(); // 304: không gửi lại body «r304»
    }
    return ResponseEntity.ok()
        .header("Cache-Control", CACHE_PRESET)  // vd "public, max-age=60, s-maxage=600" «cc»
        .eTag(etag) «setetag»
        .header("Surrogate-Key", "product-" + p.id()) // tag để purge «skey»
        .body(renderProductPage(p));           // 200 + HTML ~40 ms «send»
  }
}

// file build có hash trong tên: cache 1 năm, không bao giờ cần purge
@Configuration
class StaticConfig implements WebMvcConfigurer {
  public void addResourceHandlers(ResourceHandlerRegistry reg) {
    reg.addResourceHandler("/**").addResourceLocations("classpath:/dist/")
       .setCacheControl(CacheControl.maxAge(365, TimeUnit.DAYS).cachePublic().immutable()); «static»
  }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: origin ở Singapore (ASP.NET Core minimal API)
var app = WebApplication.CreateBuilder(args).Build();

app.MapGet("/p/{id}", async (string id, HttpContext ctx, ProductDb db) =>
{
    var p = await db.GetProductAsync(id);
    var etag = '"' + p.Version + '"';              // "v1", "v2"… «etag»
    var h = ctx.Response.Headers;
    h.CacheControl = CachePreset;           // vd "public, max-age=60, s-maxage=600" «cc»
    h.ETag = etag; «setetag»
    h["Surrogate-Key"] = $"product-{p.Id}"; // tag để purge «skey»
    if (ctx.Request.Headers.IfNoneMatch == etag) «inm»
        return Results.StatusCode(304);     // 304: không gửi lại body «r304»
    return Results.Content(RenderProductPage(p), "text/html"); // 200 + HTML ~40 ms «send»
});

// file build có hash trong tên: cache 1 năm, không bao giờ cần purge
app.UseStaticFiles(new StaticFileOptions {
    OnPrepareResponse = f => f.Context.Response.Headers.CacheControl =
        "public, max-age=31536000, immutable" «static»
});
app.Run("http://0.0.0.0:8080");
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: origin ở Singapore (axum + tower-http)
use axum::{extract::{Path, State}, http::{header, HeaderMap, HeaderValue, StatusCode},
           response::{Html, IntoResponse}, routing::get, Router};
use tower_http::{services::ServeDir, set_header::SetResponseHeaderLayer};

async fn product(Path(id): Path<String>, State(db): State<Db>, req: HeaderMap) -> impl IntoResponse {
    let p = db.get_product(&id).await;
    let etag = format!(r#""{}""#, p.version);              // "v1", "v2"… «etag»
    let headers = [
        (header::CACHE_CONTROL, CACHE_PRESET.to_string()), // vd "public, max-age=60, s-maxage=600" «cc»
        (header::ETAG, etag.clone()), «setetag»
        (header::HeaderName::from_static("surrogate-key"), format!("product-{}", p.id)), // tag để purge «skey»
    ];
    if req.get(header::IF_NONE_MATCH).is_some_and(|v| v == etag.as_str()) { «inm»
        return (StatusCode::NOT_MODIFIED, headers).into_response(); // 304: không gửi lại body «r304»
    }
    (headers, Html(render_product_page(&p))).into_response() // 200 + HTML ~40 ms «send»
}

#[tokio::main]
async fn main() {
    // file build có hash trong tên: cache 1 năm, không bao giờ cần purge
    let assets = Router::new().fallback_service(ServeDir::new("dist")).layer(
        SetResponseHeaderLayer::overriding(header::CACHE_CONTROL,
            HeaderValue::from_static("public, max-age=31536000, immutable"))); «static»
    let app = Router::new().route("/p/{id}", get(product)).with_state(Db::connect().await).merge(assets);
    let listener = tokio::net::TcpListener::bind("0.0.0.0:8080").await.unwrap();
    axum::serve(listener, app).await.unwrap();
}
`,
  },
};

const EDGE_TXT = `# Logic một edge PoP (giả mã, giống Varnish/Cloudflare)
key   = host + path + query            # cache key mặc định
entry = cache.get(key)
if entry and entry.age < entry.ttl:    # còn tươi
    return entry                       # X-Cache: HIT, Age: entry.age
if entry:                              # hết hạn hoặc no-cache → hỏi lại
    resp = origin.get(key, If-None-Match: entry.etag)
    if resp.status == 304:
        entry.age = 0; return entry    # REVALIDATED, chỉ tốn 1 RTT
else:
    resp = origin.get(key)             # MISS: đi về origin
if not ("private" in resp.cc or "no-store" in resp.cc):
    ttl = resp.s_maxage ?? resp.max_age   # s-maxage chỉ cho cache chung
    cache.set(key, resp, ttl)
return resp                            # X-Cache: MISS
`;

const TERM_SH = `$ dig +short cdn.shop.vn
shop.vn.cdn.example.net.
203.0.113.1                    # cùng một IP ở mọi nơi: anycast
$ curl -sI https://cdn.shop.vn/p/42
HTTP/2 200
cache-control: public, max-age=60, s-maxage=600
etag: "v1"
x-cache: MISS
$ curl -sI https://cdn.shop.vn/p/42          # người thứ hai
x-cache: HIT
age: 20
$ curl -sI -H 'If-None-Match: "v1"' https://cdn.shop.vn/p/42
HTTP/2 304
$ curl -X POST https://api.cdn.example/purge -d '{"tags":["product-42"]}'
{"success": true}
`;

function ref(file: string, src: string, ...frags: string[]) {
  const lines = src.split('\n');
  const nums = frags.map((raw) => {
    const m = /^([\s\S]*)@(\d+)$/.exec(raw);
    const f = m ? m[1] : raw;
    let n = m ? Number(m[2]) : 1;
    const i = lines.findIndex((l) => l.includes(f) && --n === 0);
    if (i < 0) throw new Error(`${file}: không thấy "${raw}"`);
    return i + 1;
  });
  return `${file}:${nums.join(',')}`;
}
const sv = (...anchors: string[]) => `origin:${anchors.map((a) => '@' + a).join(',')}`;
const ed = (...f: string[]) => ref('edge.txt', EDGE_TXT, ...f);
const tm = (...f: string[]) => ref('terminal.sh', TERM_SH, ...f);

/* ---------------- Mô phỏng ---------------- */

function build(inputs: Record<string, unknown>) {
  const rv = String(inputs.region ?? 'vn');
  const me: Region = rv === 'eu' || rv === 'us' ? rv : 'vn';
  const pv = String(inputs.preset ?? 'swr');
  const preset: Preset = pv === 'nocache' || pv === 'nostore' || pv === 'immutable' ? pv : 'swr';
  const P = PRESET[preset];
  const other: Region = me === 'vn' ? 'eu' : 'vn';
  const R = REG[me];
  const O = REG[other];
  const path = P.path;
  const asset = preset === 'immutable';
  const ccText = P.cc.join(', ');

  const idle = (): UserS => ({ status: 'rảnh', tone: 'muted', line1: '', line2: '' });
  const r = recorder<S>({
    t: 0,
    edges: { vn: [], eu: [], us: [] },
    users: { vn: idle(), eu: idle(), us: idle() },
    origin: { ver: 'v1', reqs: 0, status: 'chạy v1', tone: 'net', cc: P.cc },
    hl: [],
    pkt: null,
    lat: null,
  });
  const s = r.state;
  const clear = () => {
    REGIONS.forEach((g) => {
      s.edges[g] = s.edges[g].filter((e) => e.mark !== 'purge');
      s.edges[g].forEach((e) => (e.mark = null));
    });
  };
  const user = (g: Region, status: string, tone: Tone, line1 = '', line2 = '') => {
    s.users[g] = { status, tone, line1, line2 };
  };
  const pk = (region: Region, seg: 'ue' | 'eo', text: string, tone: Tone, key: string) => {
    s.pkt = { key, region, seg, text, tone };
  };
  const hs = (g: Region): Part => ({ t: 'TCP+TLS', ms: 2 * REG[g].ue, tone: 'kernel' });
  const missParts = (g: Region, handshake = true): Part[] => [
    ...(handshake ? [hs(g)] : []),
    { t: 'tới edge', ms: REG[g].ue, tone: 'net' },
    { t: 'edge ↔ origin', ms: REG[g].eo, tone: 'danger' },
    { t: 'origin xử lý', ms: P.proc, tone: 'app' },
  ];
  const hitParts = (g: Region, handshake = true): Part[] => [
    ...(handshake ? [hs(g)] : []),
    { t: 'tới edge', ms: REG[g].ue, tone: 'ok' },
  ];
  const revalParts = (g: Region, handshake = true): Part[] => [
    ...(handshake ? [hs(g)] : []),
    { t: 'tới edge', ms: REG[g].ue, tone: 'net' },
    { t: 'edge ↔ origin (304)', ms: REG[g].eo, tone: 'kernel' },
    { t: '304', ms: 3, tone: 'app' },
  ];
  const direct = (g: Region): Part[] => {
    const d = REG[g].ue + REG[g].eo;
    return [
      { t: 'TCP+TLS qua biển', ms: 2 * d, tone: 'danger' },
      { t: 'request ↔ origin', ms: d, tone: 'danger' },
      { t: 'origin xử lý', ms: P.proc, tone: 'app' },
    ];
  };
  const sum = (ps: Part[]) => ps.reduce((a, b) => a + b.ms, 0);

  /* ---------- 1. Bối cảnh ---------- */
  r.step(
    {
      title: 'Origin ở Singapore, người dùng ở khắp nơi',
      note: (
        <>
          <p>
            Server gốc (<b>origin</b>) của shop.vn đặt ở Singapore. Người dùng ở Hà Nội, Berlin, New York. Ánh sáng trong cáp quang đi ~200 km mỗi
            mili giây, nên khoảng cách là độ trễ không thể tối ưu bằng code: Berlin ↔ Singapore ~{REG.eu.ue + REG.eu.eo} ms RTT, New York ↔ Singapore
            ~{REG.us.ue + REG.us.eo} ms.
          </p>
          <p>
            Không có CDN, người dùng {R.user} phải bắt tay TCP, bắt tay TLS rồi mới gửi request, mỗi bước là một vòng qua biển: tổng{' '}
            <b>~{sum(direct(me))} ms</b> trước khi thấy byte đầu tiên (thanh dưới).
          </p>
          <p>
            <b>CDN</b> (Content Delivery Network) đặt hàng trăm máy chủ <b>edge</b> (gọi là PoP, point of presence) gần người dùng. Edge giữ bản
            sao nội dung và chỉ về origin khi cần.
          </p>
        </>
      ),
      log: log.net(`RTT ${R.user} ↔ Singapore ≈ ${R.ue + R.eo} ms`),
    },
    () => {
      s.hl = ['origin', `u-${me}`];
      s.lat = { who: `${R.user}, không có CDN`, rows: [{ label: 'thẳng origin', parts: direct(me) }] };
    },
  );

  r.step(
    {
      title: 'DNS + anycast: đưa người dùng tới PoP gần nhất',
      note: (
        <>
          <p>
            Trình duyệt hỏi DNS <code>cdn.shop.vn</code>. Bản ghi là CNAME trỏ sang tên của nhà cung cấp CDN, và cuối cùng trả về{' '}
            <code>203.0.113.1</code>. Điều thú vị: <b>mọi PoP đều quảng bá cùng một IP</b> này qua BGP (<b>anycast</b>). Router trên Internet tự
            đưa gói tin tới PoP "gần" nhất theo định tuyến, ở đây là <b>{R.pop}</b>.
          </p>
          <p className="muted">
            Cách khác là <b>GeoDNS</b>: DNS trả IP khác nhau tuỳ vị trí resolver. Nhiều CDN kết hợp cả hai. Xem bài{' '}
            <a href="#/lesson/dns">DNS</a> và <a href="#/lesson/routing">Định tuyến</a>.
          </p>
        </>
      ),
      code: tm('dig +short', '203.0.113.1'),
      log: [log.net('dig cdn.shop.vn → CNAME shop.vn.cdn.example.net → 203.0.113.1'), log.net(`BGP anycast → ${R.pop} (${R.ue} ms)`)],
    },
    () => {
      s.hl = [`u-${me}`, `e-${me}`];
      user(me, 'DNS → 203.0.113.1', 'dns', `tới ${R.pop}`, `RTT chỉ ${R.ue} ms`);
      pk(me, 'ue', 'DNS: 203.0.113.1', 'dns', 'dns');
    },
  );

  r.step(
    {
      title: 'Bắt tay TCP + TLS với edge, không phải với origin',
      note: (
        <>
          <p>
            TCP handshake và TLS handshake kết thúc <b>ở edge</b> (edge giữ chứng chỉ của shop.vn). Hai vòng bắt tay giờ tốn {2 * R.ue} ms thay vì{' '}
            {2 * (R.ue + R.eo)} ms. Đây là lợi ích CDN mang lại <b>ngay cả khi cache miss</b>.
          </p>
          <p>
            Edge giữ sẵn kết nối keep-alive tới origin (đã bắt tay từ trước), nên request về origin chỉ tốn đúng một vòng đi về. Xem{' '}
            <a href="#/lesson/tls-handshake">TLS</a>.
          </p>
        </>
      ),
      log: log.net(`TCP + TLS 1.3 với ${R.pop}: ${2 * R.ue} ms`),
    },
    () => {
      user(me, 'TLS ✓ với edge', 'kernel', `bắt tay: ${2 * R.ue} ms`, '');
      pk(me, 'ue', 'SYN · TLS hello', 'kernel', 'hs');
    },
  );

  /* ---------- 2. Miss → origin ---------- */
  r.step(
    {
      title: `GET ${path}: edge tra cache → MISS`,
      note: (
        <>
          <p>
            Edge tính <b>cache key</b> từ request, mặc định gồm host + path + query string: <code>cdn.shop.vn{path}</code>. PoP {R.pop} chưa từng
            thấy key này (cache lạnh), nên <b>MISS</b>.
          </p>
          <p>Mỗi PoP có bộ nhớ cache riêng. Có thể Frankfurt đã có bản này rồi, nhưng {R.pop} không biết.</p>
        </>
      ),
      code: ed('key   =', 'entry = cache.get', 'resp = origin.get(key)  '),
      log: log.net(`${R.pop}: lookup ${path} → MISS`),
    },
    () => {
      s.hl = [`u-${me}`, `e-${me}`];
      user(me, `GET ${path}`, 'app', 'chờ…', '');
      pk(me, 'ue', `GET ${path}`, 'app', 'get1');
    },
  );

  r.step(
    {
      title: 'Edge hỏi origin; origin trả 200 kèm Cache-Control',
      note: (
        <>
          <p>
            Edge chuyển request về origin. Origin dựng trang ({P.proc} ms) và trả <b>200</b> với header:
          </p>
          <p>
            <code>Cache-Control: {ccText}</code>
            <br />
            <code>ETag: "v1"</code>
          </p>
          <p>
            {preset === 'swr' && (
              <>
                <code>max-age=60</code>: trình duyệt được dùng lại 60 giây. <code>s-maxage=600</code>: <b>cache chung</b> (CDN, proxy) được giữ
                600 giây. Tách hai con số giúp CDN giữ lâu hơn, vì CDN purge được còn trình duyệt người dùng thì không.
              </>
            )}
            {preset === 'nocache' && (
              <>
                <code>no-cache</code> <b>không</b> có nghĩa là "đừng cache". Nó nghĩa là: được lưu, nhưng <b>mỗi lần dùng phải hỏi lại origin</b>{' '}
                (revalidate) bằng ETag.
              </>
            )}
            {preset === 'nostore' && (
              <>
                <code>private</code>: chỉ trình duyệt được lưu, CDN thì không. <code>no-store</code>: không ai được lưu. Đúng cho dữ liệu cá nhân
                (giỏ hàng, tài khoản), nhưng đặt nhầm cho trang công khai thì CDN thành vô dụng.
              </>
            )}
            {asset && (
              <>
                File build có <b>hash nội dung trong tên</b> (<code>app.3f9a.js</code>). Nội dung đổi thì tên đổi, nên file với tên này{' '}
                <b>không bao giờ đổi</b>: cache 1 năm, <code>immutable</code> bảo trình duyệt khỏi hỏi lại kể cả khi bấm reload.
              </>
            )}
          </p>
        </>
      ),
      code: asset ? sv('static') : sv('cc', 'setetag', 'send'),
      log: [log.net(`${R.pop} → origin: GET ${path} (${R.eo} ms RTT)`), log.app(`origin: 200 · cache-control: ${ccText} · etag "v1"`)],
    },
    () => {
      s.origin.reqs += 1;
      s.origin.status = `200 ${path}`;
      s.hl = [`e-${me}`, 'origin'];
      pk(me, 'eo', `200 · ${P.cc[P.cc.length - 1]}`, 'net', 'o1');
    },
  );

  r.step(
    {
      title: P.store ? 'Edge lưu bản sao rồi trả về: X-Cache: MISS' : 'Edge KHÔNG lưu (private/no-store), chỉ chuyển tiếp',
      note: P.store ? (
        <>
          <p>
            Response được phép lưu ở cache chung, nên edge cất vào cache với TTL{' '}
            {preset === 'nocache' ? '0 (lưu nhưng lần sau phải hỏi lại)' : asset ? '1 năm' : '600 giây (lấy s-maxage, ưu tiên hơn max-age)'}, rồi trả
            cho người dùng kèm <code>X-Cache: MISS</code>.
          </p>
          <p>
            Lần này người dùng đợi <b>{sum(missParts(me))} ms</b>, so với {sum(direct(me))} ms nếu không có CDN: nhanh hơn dù miss, nhờ bắt tay ở
            gần.
          </p>
        </>
      ) : (
        <>
          <p>
            Thấy <code>private</code>/<code>no-store</code>, edge chỉ chuyển tiếp, không lưu gì. Người dùng đợi {sum(missParts(me))} ms. Mọi
            request sau, của bất kỳ ai, đều sẽ đi về origin.
          </p>
        </>
      ),
      code: P.store ? ed('if not ("private"', 'ttl = resp.s_maxage', 'cache.set(key', 'return resp ') : ed('if not ("private"', 'return resp '),
      log: P.store
        ? [log.os(`${R.pop}: cache.set ${path} ttl=${P.edgeTtl}s`), log.net(`→ user: 200 · x-cache: MISS · ${sum(missParts(me))} ms`)]
        : [log.warn(`${R.pop}: không lưu (${ccText})`), log.net(`→ user: 200 · ${sum(missParts(me))} ms`)],
    },
    () => {
      if (P.store) s.edges[me].push({ key: path, ver: 'v1', born: 0, ttl: P.edgeTtl, mark: 'miss' });
      s.origin.status = 'rảnh';
      s.hl = [`u-${me}`, `e-${me}`];
      user(me, 'X-Cache: MISS', 'danger', `đợi ${sum(missParts(me))} ms`, P.browserTtl ? `browser lưu ${asset ? '1 năm' : '60s'}` : 'browser: không lưu');
      pk(me, 'ue', '200 · v1', 'net', 'r1');
      s.lat = {
        who: `${R.user}, lần đầu`,
        rows: [
          { label: 'qua CDN', parts: missParts(me) },
          { label: 'thẳng origin', parts: direct(me) },
        ],
      };
    },
  );

  /* ---------- 3. Browser cache ---------- */
  r.step(
    {
      title: 'Người dùng bấm sang trang khác rồi quay lại (t = 10s)',
      note:
        P.browserTtl > 0 ? (
          <>
            <p>
              Trình duyệt còn bản sao tươi ({asset ? 'max-age 1 năm' : 'max-age=60, mới 10 giây'}), nên dùng luôn mà <b>không gửi request
              nào</b>: 0 ms mạng. DevTools ghi "(disk cache)" hoặc "(memory cache)". Đây là tầng cache nhanh nhất và rẻ nhất.
            </p>
          </>
        ) : preset === 'nocache' ? (
          <>
            <p>
              Trình duyệt có bản sao nhưng <code>no-cache</code> buộc phải hỏi lại: gửi <code>If-None-Match: "v1"</code>. Edge cũng phải hỏi lại
              origin. Origin so ETag: không đổi → <b>304 Not Modified</b>, không có body. Tiết kiệm băng thông, nhưng vẫn tốn một vòng tới tận origin
              ({sum(revalParts(me, false))} ms).
            </p>
          </>
        ) : (
          <>
            <p>
              <code>no-store</code>: trình duyệt không giữ gì, nên tải lại toàn bộ, edge cũng không có, lại về origin: {sum(missParts(me, false))}{' '}
              ms cho mỗi lần quay lại trang.
            </p>
          </>
        ),
      code: P.browserTtl > 0 ? undefined : preset === 'nocache' ? sv('inm', 'r304') : ed('resp = origin.get(key)  '),
      log:
        P.browserTtl > 0
          ? log.ok(`browser: ${path} from disk cache (0 ms)`)
          : preset === 'nocache'
            ? [log.net('If-None-Match: "v1" → edge → origin'), log.ok(`304 Not Modified · ${sum(revalParts(me, false))} ms`)]
            : log.warn(`MISS lần nữa → origin · ${sum(missParts(me, false))} ms`),
    },
    () => {
      clear();
      s.t = 10;
      if (P.browserTtl > 0) {
        s.pkt = null;
        s.hl = [`u-${me}`];
        user(me, 'disk cache: 0 ms', 'ok', 'không gửi request', '');
        s.lat = { who: `${R.user}, quay lại trang`, rows: [{ label: 'browser cache', parts: [{ t: '0 ms', ms: 0.5, tone: 'ok' }] }] };
      } else if (preset === 'nocache') {
        s.origin.reqs += 1;
        s.edges[me][0].mark = 'reval';
        s.edges[me][0].born = 10;
        s.hl = [`u-${me}`, `e-${me}`, 'origin'];
        user(me, '304 Not Modified', 'kernel', `${sum(revalParts(me, false))} ms, không body`, '');
        pk(me, 'eo', 'If-None-Match → 304', 'kernel', 'rv0');
        s.lat = { who: `${R.user}, quay lại trang`, rows: [{ label: 'qua CDN', parts: revalParts(me, false) }] };
      } else {
        s.origin.reqs += 1;
        s.hl = [`u-${me}`, `e-${me}`, 'origin'];
        user(me, 'MISS (no-store)', 'danger', `${sum(missParts(me, false))} ms`, '');
        pk(me, 'eo', `GET ${path} lại`, 'danger', 'ns0');
        s.lat = { who: `${R.user}, quay lại trang`, rows: [{ label: 'qua CDN', parts: missParts(me, false) }] };
      }
    },
  );

  /* ---------- 4. Người khác cùng vùng ---------- */
  const hit2 = P.store && !P.reval;
  r.step(
    {
      title: hit2 ? `Người thứ hai ở ${R.user}: HIT, Age: 20` : P.reval ? `Người thứ hai ở ${R.user}: vẫn phải hỏi origin` : `Người thứ hai ở ${R.user}: lại MISS`,
      note: hit2 ? (
        <>
          <p>
            Một người khác ở {R.user} mở cùng {asset ? 'file' : 'trang'}. Edge có bản tươi: <b>HIT</b>, trả ngay với <code>Age: 20</code> (bản sao đã
            20 giây tuổi). Không có gì đi về origin. Thời gian: <b>{sum(hitParts(me))} ms</b> thay vì {sum(missParts(me))} ms.
          </p>
          <p>
            Với 10.000 người xem trong 10 phút, origin chỉ nhận <b>1 request</b> từ PoP này. Tỉ lệ hit (cache hit ratio) là chỉ số quan trọng nhất
            của CDN.
          </p>
        </>
      ) : P.reval ? (
        <p>
          Edge có bản sao nhưng <code>no-cache</code> buộc revalidate: gửi <code>If-None-Match</code> về origin, nhận 304. Mỗi lượt xem vẫn tốn
          một vòng {R.pop} ↔ Singapore ({sum(revalParts(me))} ms). Origin không phải gửi body, nhưng vẫn nhận toàn bộ lượng request.
        </p>
      ) : (
        <p>
          Edge không có gì để trả: MISS, về origin, {sum(missParts(me))} ms. Origin nhận 100% lượng request như thể không có CDN; CDN chỉ còn
          giúp phần bắt tay TLS ở gần. Với trang công khai, đây là lỗi cấu hình hay gặp.
        </p>
      ),
      code: hit2 ? ed('if entry and entry.age', 'return entry  ') : P.reval ? ed('if entry:', 'resp = origin.get(key, If-None-Match', 'if resp.status == 304') : ed('resp = origin.get(key)  '),
      log: hit2
        ? [log.ok(`${R.pop}: HIT ${path} · age 20 · ${sum(hitParts(me))} ms`)]
        : P.reval
          ? [log.net(`${R.pop} → origin: If-None-Match "v1"`), log.ok('304 · body 0 byte')]
          : [log.warn(`${R.pop}: MISS (không được lưu) → origin`)],
    },
    () => {
      clear();
      s.t = 20;
      user(me, '', 'muted');
      if (hit2) {
        s.edges[me][0].mark = 'hit';
        s.pkt = { key: 'h2', region: me, seg: 'ue', text: `200 · Age: 20`, tone: 'ok' };
        s.hl = [`u-${me}`, `e-${me}`];
        user(me, 'X-Cache: HIT', 'ok', `người thứ 2: ${sum(hitParts(me))} ms`, 'Age: 20');
        s.lat = { who: `${R.user}, người thứ hai`, rows: [{ label: 'qua CDN', parts: hitParts(me) }] };
      } else if (P.reval) {
        s.origin.reqs += 1;
        s.edges[me][0].mark = 'reval';
        s.edges[me][0].born = 20;
        pk(me, 'eo', 'If-None-Match → 304', 'kernel', 'rv1');
        s.hl = [`u-${me}`, `e-${me}`, 'origin'];
        user(me, 'REVALIDATED', 'kernel', `người thứ 2: ${sum(revalParts(me))} ms`, '');
        s.lat = { who: `${R.user}, người thứ hai`, rows: [{ label: 'qua CDN', parts: revalParts(me) }] };
      } else {
        s.origin.reqs += 1;
        pk(me, 'eo', `GET ${path}`, 'danger', 'ns1');
        s.hl = [`u-${me}`, `e-${me}`, 'origin'];
        user(me, 'X-Cache: MISS', 'danger', `người thứ 2: ${sum(missParts(me))} ms`, '');
        s.lat = { who: `${R.user}, người thứ hai`, rows: [{ label: 'qua CDN', parts: missParts(me) }] };
      }
    },
  );

  /* ---------- 5. Vùng khác ---------- */
  r.step(
    {
      title: `Người dùng ở ${O.user}: ${O.pop} còn lạnh → MISS`,
      note: (
        <>
          <p>
            Người ở {O.user} được anycast đưa tới <b>{O.pop}</b>. PoP này có cache riêng và chưa có {path}: MISS, đi về Singapore ({O.eo} ms RTT).
            Cache ở {R.pop} không giúp gì cho {O.user}.
          </p>
          <p>
            Với hàng trăm PoP, nội dung ít người xem gần như luôn miss. Giải pháp: <b>tiered cache / origin shield</b>, các PoP hỏi một PoP "cha"
            ở gần origin trước, nên origin chỉ nhận một request cho mỗi nội dung thay vì một request cho mỗi PoP.
          </p>
        </>
      ),
      code: ed('resp = origin.get(key)  ', 'cache.set(key'),
      log: [log.net(`${O.pop}: MISS ${path} → origin (${O.eo} ms)`), log.os(`origin: request #${s.origin.reqs + 1}`)],
    },
    () => {
      clear();
      s.t = 30;
      user(me, 'rảnh', 'muted');
      s.origin.reqs += 1;
      if (P.store) s.edges[other].push({ key: path, ver: 'v1', born: 30, ttl: P.edgeTtl, mark: 'miss' });
      pk(other, 'eo', `GET ${path} · MISS`, 'danger', 'o2');
      s.hl = [`u-${other}`, `e-${other}`, 'origin'];
      user(other, 'X-Cache: MISS', 'danger', `đợi ${sum(missParts(other))} ms`, '');
      s.lat = { who: `${O.user}, lần đầu`, rows: [{ label: 'qua CDN', parts: missParts(other) }] };
    },
  );

  r.step(
    {
      title: hit2 ? `Người tiếp theo ở ${O.user}: HIT, chênh lệch rất lớn` : `Người tiếp theo ở ${O.user}: lại về Singapore`,
      note: hit2 ? (
        <p>
          Người thứ hai ở {O.user} chỉ chờ <b>{sum(hitParts(other))} ms</b>, so với {sum(missParts(other))} ms của người đầu tiên. PoP càng xa origin
          thì giá trị của một cache hit càng lớn: với người dùng xa, CDN là khác biệt giữa trang "tức thì" và trang "ì ạch".
        </p>
      ) : (
        <p>
          {P.reval ? 'no-cache buộc revalidate' : 'Không có gì được lưu'}, nên người thứ hai ở {O.user} vẫn phải chờ vòng {O.pop} ↔ Singapore:{' '}
          {P.reval ? sum(revalParts(other)) : sum(missParts(other))} ms. Với người dùng ở xa, đây là toàn bộ lý do trang "ì ạch".
        </p>
      ),
      code: hit2 ? ed('if entry and entry.age', 'return entry  ') : P.reval ? ed('if entry:', 'if resp.status == 304') : ed('resp = origin.get(key)  '),
      log: hit2 ? log.ok(`${O.pop}: HIT ${path} · ${sum(hitParts(other))} ms`) : log.warn(`${O.pop}: về origin (${O.eo} ms RTT)`),
    },
    () => {
      clear();
      s.t = 40;
      if (hit2) {
        s.edges[other][0].mark = 'hit';
        pk(other, 'ue', '200 · HIT', 'ok', 'o3');
        user(other, 'X-Cache: HIT', 'ok', `người thứ 2: ${sum(hitParts(other))} ms`, '');
        s.lat = {
          who: O.user,
          rows: [
            { label: 'người đầu', parts: missParts(other) },
            { label: 'người sau', parts: hitParts(other) },
          ],
        };
      } else {
        s.origin.reqs += 1;
        if (P.reval) s.edges[other][0].mark = 'reval';
        pk(other, 'eo', P.reval ? 'If-None-Match → 304' : `GET ${path}`, P.reval ? 'kernel' : 'danger', 'o3');
        user(other, P.reval ? 'REVALIDATED' : 'X-Cache: MISS', P.reval ? 'kernel' : 'danger', `người thứ 2: ${P.reval ? sum(revalParts(other)) : sum(missParts(other))} ms`, '');
        s.lat = { who: `${O.user}, người thứ hai`, rows: [{ label: 'qua CDN', parts: P.reval ? revalParts(other) : missParts(other) }] };
      }
    },
  );

  /* ---------- 6. Hết hạn → revalidate ---------- */
  const expires = P.store && !asset;
  r.step(
    {
      title: asset ? 't = 700s: file immutable vẫn tươi → HIT' : expires ? 't = 700s: hết s-maxage → hỏi lại bằng ETag → 304' : 't = 700s: vẫn MISS như mọi lần',
      note: asset ? (
        <p>
          700 giây sau, file vẫn còn tươi (TTL 1 năm): HIT. Với file có hash trong tên, TTL dài không bao giờ gây dữ liệu cũ, vì nội dung mới sẽ có tên
          mới.
        </p>
      ) : expires ? (
        <>
          <p>
            {preset === 'swr' ? 'Bản sao ở edge đã quá 600 giây (s-maxage): giờ là ' : 'Như mọi lần, bản sao '}
            <b>stale</b>. Edge không vứt bỏ mà gửi <b>conditional request</b>: <code>If-None-Match: "v1"</code>. Origin thấy ETag hiện tại vẫn là{' '}
            <code>"v1"</code> nên trả <b>304 Not Modified</b>, không có body. Edge đặt lại tuổi về 0 và dùng tiếp bản cũ.
          </p>
          <p>
            304 vẫn tốn một vòng về origin, nhưng rẻ: không render, không truyền lại hàng trăm KB. <code>Last-Modified</code> /{' '}
            <code>If-Modified-Since</code> là cơ chế tương tự dựa trên thời gian.
          </p>
        </>
      ) : (
        <p>Không có gì được lưu, nên không có gì để hết hạn: lại về origin. Origin đã nhận {s.origin.reqs + 1} request cho cùng một nội dung.</p>
      ),
      code: asset
        ? ed('if entry and entry.age', 'return entry  ')
        : expires
          ? ed('if entry:', 'resp = origin.get(key, If-None-Match', 'if resp.status == 304', 'entry.age = 0')
          : ed('resp = origin.get(key)  '),
      log: asset
        ? log.ok(`${R.pop}: HIT ${path} (age 700 / 1y)`)
        : expires
          ? [log.net(`${R.pop} → origin: If-None-Match "v1"`), log.ok('origin: 304 Not Modified (0 byte body)')]
          : log.warn(`${R.pop}: MISS → origin`),
    },
    () => {
      clear();
      s.t = 700;
      user(other, 'rảnh', 'muted');
      const e = s.edges[me][0];
      s.hl = [`u-${me}`, `e-${me}`];
      if (asset) {
        e.mark = 'hit';
        pk(me, 'ue', '200 · HIT', 'ok', 'h3');
        user(me, 'X-Cache: HIT', 'ok', `${sum(hitParts(me, false))} ms`, '');
        s.lat = { who: `${R.user}, t = 700s`, rows: [{ label: 'qua CDN', parts: hitParts(me, false) }] };
      } else if (expires) {
        s.origin.reqs += 1;
        e.mark = 'reval';
        e.born = 700;
        s.hl.push('origin');
        pk(me, 'eo', 'If-None-Match "v1" → 304', 'kernel', 'rv2');
        user(me, 'REVALIDATED', 'kernel', `${sum(revalParts(me, false))} ms`, 'origin: 304, 0 byte');
        s.lat = { who: `${R.user}, t = 700s`, rows: [{ label: 'qua CDN', parts: revalParts(me, false) }] };
      } else {
        s.origin.reqs += 1;
        s.hl.push('origin');
        pk(me, 'eo', `GET ${path}`, 'danger', 'ns2');
        user(me, 'X-Cache: MISS', 'danger', `${sum(missParts(me, false))} ms`, '');
        s.lat = { who: `${R.user}, t = 700s`, rows: [{ label: 'qua CDN', parts: missParts(me, false) }] };
      }
    },
  );

  /* ---------- 7. Query string ---------- */
  r.step(
    {
      title: 'Chiến dịch quảng cáo: ?utm=fb, ?utm=zalo → mỗi URL một cache key',
      note: (
        <>
          <p>
            Marketing chạy quảng cáo, link có thêm <code>?utm=fb</code>, <code>?utm=zalo</code>. Nội dung giống hệt, nhưng cache key mặc định gồm cả
            query string, nên edge coi đây là <b>hai tài nguyên mới</b>: MISS, MISS, về origin cả hai.
            {P.store ? ' Bảng cache của PoP giờ có ba bản sao của cùng một thứ.' : ' (Với no-store thì vốn đã miss hết.)'}
          </p>
          <p>
            Tệ hơn: kẻ tấn công thêm <code>?x=random</code> để mọi request đều miss, đánh thẳng vào origin (cache busting). Cách chữa: cấu hình cache
            key <b>bỏ qua</b> các tham số không ảnh hưởng nội dung (utm_*, fbclid), hoặc chỉ giữ whitelist tham số thật sự dùng, và sắp xếp thứ tự tham
            số.
          </p>
        </>
      ),
      code: ed('key   ='),
      log: [log.warn(`${R.pop}: MISS ${path}?utm=fb`), log.warn(`${R.pop}: MISS ${path}?utm=zalo`), log.os('origin +2 request cho cùng nội dung')],
    },
    () => {
      clear();
      s.t = 710;
      s.origin.reqs += 2;
      if (P.store) {
        s.edges[me].push(
          { key: `${path}?utm=fb`, ver: 'v1', born: 710, ttl: P.edgeTtl, mark: 'miss' },
          { key: `${path}?utm=zalo`, ver: 'v1', born: 710, ttl: P.edgeTtl, mark: 'miss' },
        );
      }
      s.hl = [`u-${me}`, `e-${me}`, 'origin'];
      pk(me, 'eo', 'GET ?utm=… ×2', 'danger', 'q1');
      user(me, 'X-Cache: MISS ×2', 'danger', 'cùng nội dung,', 'khác cache key');
      s.lat = { who: `${R.user}, link có ?utm`, rows: [{ label: 'qua CDN', parts: missParts(me, false) }] };
    },
  );

  /* ---------- 8. Deploy + purge ---------- */
  r.step(
    {
      title: asset ? 'Deploy v2: build ra app.7c1d.js (tên mới)' : 'Deploy v2: origin đã đổi, edge vẫn giữ v1',
      note: asset ? (
        <>
          <p>
            Deploy bản mới, bundler tạo file <code>app.7c1d.js</code> (hash mới). HTML (TTL ngắn hoặc no-cache) trỏ tới tên mới. Với CDN, đây là một{' '}
            <b>cache key hoàn toàn mới</b>: miss một lần ở mỗi PoP rồi hit mãi mãi. File cũ <code>app.3f9a.js</code> nằm lại trong cache vô hại, tự bị
            đuổi khi không ai dùng.
          </p>
          <p>
            Đó là lý do quy ước chuẩn là: <b>asset có hash → cache 1 năm, immutable</b>; <b>HTML → TTL ngắn hoặc no-cache</b>.
          </p>
        </>
      ) : preset === 'swr' ? (
        <>
          <p>
            Admin đổi giá sản phẩm 42, origin giờ trả <code>ETag: "v2"</code>. Nhưng các PoP vẫn còn bản v1 tươi, TTL còn tới 600 giây. Người dùng ở{' '}
            {R.user} nhận <b>giá cũ</b> (HIT v1). Trình duyệt nào đã có bản sao còn giữ thêm tối đa 60 giây nữa.
          </p>
          <p>Chờ TTL tự hết là cách đơn giản nhất. Muốn cập nhật ngay thì phải <b>purge</b>.</p>
        </>
      ) : (
        <p>
          Admin đổi giá, origin trả <code>ETag: "v2"</code>.{' '}
          {preset === 'nocache'
            ? 'Vì mỗi lượt xem đều revalidate, lần hỏi kế tiếp ETag không khớp → origin trả 200 với nội dung v2. Người dùng thấy giá mới ngay, không cần purge. Cái giá là mọi lượt xem đều chạm origin.'
            : 'Vì không có gì được cache, người dùng thấy v2 ngay. Cái giá: origin gánh toàn bộ lượng truy cập.'}
        </p>
      ),
      code: asset ? sv('static') : sv('etag'),
      log: asset ? [log.app('deploy v2: dist/app.7c1d.js'), log.net(`${R.pop}: MISS /app.7c1d.js → origin → cache 1y`)] : preset === 'swr' ? [log.app('deploy v2: product 42 price 120k'), log.warn(`${R.pop}: HIT v1 (stale nội dung, TTL còn 590s)`)] : [log.app('deploy v2'), log.ok(`${R.pop}: 200 v2`)],
    },
    () => {
      clear();
      s.t = 720;
      s.origin.ver = 'v2';
      s.origin.status = 'chạy v2';
      s.hl = ['origin', `e-${me}`, `u-${me}`];
      if (asset) {
        s.origin.reqs += 1;
        s.edges[me].push({ key: '/app.7c1d.js', ver: 'v2', born: 720, ttl: P.edgeTtl, mark: 'miss' });
        pk(me, 'eo', 'GET /app.7c1d.js', 'net', 'd1');
        user(me, 'tải app.7c1d.js', 'net', 'file mới, key mới', '');
      } else if (preset === 'swr') {
        s.edges[me][0].mark = 'hit';
        pk(me, 'ue', '200 · v1 (giá cũ!)', 'danger', 'd1');
        user(me, 'HIT nhưng là v1', 'danger', 'thấy giá cũ', 'origin đã là v2');
      } else {
        s.origin.reqs += 1;
        if (P.store) {
          s.edges[me][0].ver = 'v2';
          s.edges[me][0].born = 720;
          s.edges[me][0].mark = 'new';
        }
        pk(me, 'eo', 'ETag đổi → 200 v2', 'ok', 'd1');
        user(me, 'thấy v2 ngay', 'ok', 'nhưng lại chạm origin', '');
      }
    },
  );

  if (preset === 'swr') {
    r.step(
      {
        title: 'Purge theo tag: xoá bản sao ở mọi PoP',
        note: (
          <>
            <p>
              Pipeline deploy (hoặc code cập nhật giá) gọi API purge của CDN. Purge theo <b>URL</b> chỉ xoá đúng <code>/p/42</code> và bỏ sót{' '}
              <code>/p/42?utm=fb</code>. Vì thế origin gắn header <code>Surrogate-Key: product-42</code> (Fastly) / <code>Cache-Tag</code>{' '}
              (Cloudflare) và purge theo <b>tag</b>: mọi biến thể ở mọi PoP bị xoá trong vài giây.
            </p>
            <p className="muted">
              "Soft purge" chỉ đánh dấu stale thay vì xoá, để edge vẫn có bản cũ phục vụ trong lúc revalidate, tránh dồn hết về origin cùng lúc.
            </p>
          </>
        ),
        code: tm('curl -X POST'),
        log: [log.app('POST /purge {"tags":["product-42"]}'), log.os('purge: 4 object ở 2 PoP')],
      },
      () => {
        clear();
        s.t = 725;
        REGIONS.forEach((g) => s.edges[g].forEach((e) => (e.mark = 'purge')));
        s.pkt = null;
        s.hl = ['e-vn', 'e-eu', 'e-us'];
        user(me, 'rảnh', 'muted');
      },
    );
    r.step(
      {
        title: 'Request kế tiếp: MISS → lấy v2 → cache lại',
        note: (
          <p>
            Lượt xem tiếp theo ở {R.user} miss, edge lấy v2 từ origin và cache lại 600 giây. Người dùng thấy giá mới. Lưu ý: ai đã có bản v1 trong{' '}
            <b>trình duyệt</b> vẫn thấy giá cũ tối đa 60 giây, vì không ai purge được trình duyệt. Đó là lý do <code>max-age</code> nên ngắn hơn{' '}
            <code>s-maxage</code>.
          </p>
        ),
        code: ed('resp = origin.get(key)  ', 'cache.set(key'),
        log: [log.net(`${R.pop}: MISS → origin → 200 v2`), log.ok('user thấy giá mới')],
      },
      () => {
        clear();
        s.t = 730;
        s.origin.reqs += 1;
        s.edges[me].push({ key: path, ver: 'v2', born: 730, ttl: 600, mark: 'miss' });
        pk(me, 'eo', '200 · ETag "v2"', 'net', 'p2');
        s.hl = [`u-${me}`, `e-${me}`, 'origin'];
        user(me, 'X-Cache: MISS', 'ok', 'thấy v2 (giá mới)', '');
        s.lat = { who: `${R.user}, sau purge`, rows: [{ label: 'qua CDN', parts: missParts(me, false) }] };
      },
    );
  }

  /* ---------- 9. Số liệu ---------- */
  const rowsLat = [
    { label: 'CDN hit', parts: hitParts(me) },
    { label: 'CDN miss', parts: missParts(me) },
    { label: 'thẳng origin', parts: direct(me) },
  ];
  r.step(
    {
      title: `So sánh độ trễ cho người dùng ${R.user}`,
      note: (
        <>
          <p>
            Lần đầu vào trang (gồm bắt tay): CDN hit <b>{sum(hitParts(me))} ms</b>, CDN miss <b>{sum(missParts(me))} ms</b>, không CDN{' '}
            <b>{sum(direct(me))} ms</b>. Origin đã nhận <b>{s.origin.reqs}</b> request trong suốt bài với preset này.
          </p>
          <p>
            Đổi <b>Vùng người dùng</b> sang Berlin hoặc New York để thấy khoảng cách tới Singapore làm chênh lệch lớn tới mức nào. Đổi{' '}
            <b>Cache headers</b> để thấy origin phải gánh bao nhiêu request.
          </p>
        </>
      ),
      log: log.ok(`hit ${sum(hitParts(me))} ms · miss ${sum(missParts(me))} ms · no CDN ${sum(direct(me))} ms · origin requests ${s.origin.reqs}`),
    },
    () => {
      clear();
      s.pkt = null;
      s.hl = [`u-${me}`, `e-${me}`];
      user(me, 'so sánh', 'net', `hit ${sum(hitParts(me))} ms`, `không CDN ${sum(direct(me))} ms`);
      s.lat = { who: R.user, rows: rowsLat };
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            CDN đưa nội dung tới gần người dùng: DNS/anycast chọn PoP gần nhất, TLS kết thúc ở edge, cache hit trả trong vài ms. Origin điều khiển
            mọi thứ bằng header: <code>max-age</code> cho trình duyệt, <code>s-maxage</code> cho CDN, <code>ETag</code> để revalidate rẻ bằng 304,{' '}
            <code>private/no-store</code> cho dữ liệu cá nhân.
          </p>
          <p>
            Cập nhật nội dung bằng <b>purge theo tag</b> hoặc tốt hơn, <b>tên file có hash</b>. Coi chừng query string làm vỡ cache key. Thử các
            preset khác trong Inputs.
          </p>
        </>
      ),
      log: log.ok(`preset: ${ccText}`),
    },
    () => {
      s.hl = [];
      user(me, 'rảnh', 'muted');
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const ROW_Y: Record<Region, number> = { vn: 66, eu: 196, us: 326 };
const ROW_H = 118;
const UX = 20;
const UW = 180;
const EX = 300;
const EW = 300;
const OX = 720;
const OY = 120;
const OW = 220;
const OH = 260;

function originPort(g: Region): [number, number] {
  return [OX, g === 'vn' ? OY + 70 : g === 'eu' ? OY + 130 : OY + 190];
}

function fmtTtl(sec: number) {
  if (sec >= 31536000) return '1y';
  return `${sec}s`;
}

const MARK: Record<string, { text: string; tone: Tone }> = {
  miss: { text: 'MISS', tone: 'danger' },
  hit: { text: 'HIT', tone: 'ok' },
  reval: { text: '304', tone: 'kernel' },
  purge: { text: 'PURGED', tone: 'danger' },
  new: { text: 'NEW', tone: 'net' },
};

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const p = s.pkt;
  const pktPos = (): [number, number] => {
    if (!p) return [0, 0];
    const y = ROW_Y[p.region] + 60;
    if (p.seg === 'ue') return [(UX + UW + EX) / 2, y];
    const [ox, oy] = originPort(p.region);
    const f = 0.38;
    return [EX + EW + (ox - EX - EW) * f, y + (oy - y) * f];
  };
  const [px, py] = pktPos();
  return (
    <Stage label="CDN: edge cache, origin và độ trễ">
      <Label x={20} y={30} size={16} weight={700}>
        CDN · cdn.shop.vn
      </Label>
      <Label x={20} y={50} size={12} tone="muted" mono>
        t = {s.t}s · origin đã nhận {s.origin.reqs} request
      </Label>

      {REGIONS.map((g) => {
        const y = ROW_Y[g] + 60;
        const [ox, oy] = originPort(g);
        const ue = p?.region === g && p.seg === 'ue';
        const eo = p?.region === g && p.seg === 'eo';
        return (
          <g key={g}>
            <Wire from={[UX + UW, y]} to={[EX, y]} tone="net" active={ue} dashed={!ue} />
            <Wire from={[EX + EW, y]} to={[ox, oy]} tone="danger" active={eo} dashed={!eo} />
          </g>
        );
      })}

      {REGIONS.map((g) => {
        const u = s.users[g];
        const R = REG[g];
        return (
          <Box key={`u${g}`} x={UX} y={ROW_Y[g]} w={UW} h={ROW_H} title={R.user} sub="trình duyệt" tone="app" active={s.hl.includes(`u-${g}`)}>
            <Pill x={10} y={48} text={u.status} tone={u.tone} solid={u.tone !== 'muted'} />
            <text x={12} y={88} className="label" fontSize={13.5}>
              {u.line1}
            </text>
            <text x={12} y={107} className="label" fontSize={13.5} style={{ fill: 'var(--muted)' }}>
              {u.line2}
            </text>
          </Box>
        );
      })}

      {REGIONS.map((g) => {
        const R = REG[g];
        const es = s.edges[g].slice(-3);
        return (
          <Box
            key={`e${g}`}
            x={EX}
            y={ROW_Y[g]}
            w={EW}
            h={ROW_H}
            title={R.pop}
            sub={`anycast 203.0.113.1 · ${R.eo} ms→SG`}
            tone="net"
            active={s.hl.includes(`e-${g}`)}
          >
            {es.length === 0 && (
              <text x={12} y={70} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
                (cache trống)
              </text>
            )}
            {es.map((e, i) => {
              const yy = 62 + i * 19;
              const age = Math.max(0, s.t - e.born);
              const fresh = age < e.ttl;
              const m = e.mark ? MARK[e.mark] : fresh ? { text: 'fresh', tone: 'ok' as Tone } : { text: 'stale', tone: 'kernel' as Tone };
              const strike = e.mark === 'purge';
              return (
                <g key={e.key + i}>
                  <text x={12} y={yy} className="label mono" fontSize={11} style={{ textDecoration: strike ? 'line-through' : undefined }}>
                    {e.key}
                  </text>
                  <text x={160} y={yy} className={`label mono tone-${e.ver === 'v2' ? 'ok' : 'muted'} tone-text`} fontSize={11}>
                    {e.ver}
                  </text>
                  <text x={182} y={yy} className="label mono" fontSize={11} style={{ fill: 'var(--muted)' }}>
                    {age}s/{fmtTtl(e.ttl)}
                  </text>
                  <text x={288} y={yy} className={`label mono tone-${m.tone} tone-text`} fontSize={11} fontWeight={700} textAnchor="end">
                    {m.text}
                  </text>
                </g>
              );
            })}
          </Box>
        );
      })}

      <Box x={OX} y={OY} w={OW} h={OH} title="Origin · Singapore" sub="shop.vn · Express" tone="app" active={s.hl.includes('origin')}>
        <Pill x={12} y={50} text={s.origin.status} tone={s.origin.ver === 'v2' ? 'ok' : 'app'} solid />
        <text x={12} y={100} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
          Cache-Control:
        </text>
        {s.origin.cc.map((c, i) => (
          <text key={i} x={12} y={119 + i * 17} className="label mono" fontSize={11}>
            {c}
          </text>
        ))}
        <text x={12} y={170} className="label mono" fontSize={11}>
          ETag: "{s.origin.ver}"
        </text>
        <text x={12} y={205} className="label" fontSize={14}>
          request đã nhận:
        </text>
        <text x={12} y={234} className="label mono" fontSize={20} fontWeight={700}>
          {s.origin.reqs}
        </text>
      </Box>

      {s.lat && <LatencyBars lat={s.lat} />}

      {p && <Packet key={p.key} x={px} y={py} layers={[{ text: p.text, tone: p.tone }]} />}
    </Stage>
  );
}

function LatencyBars({ lat }: { lat: NonNullable<S['lat']> }) {
  const totals = lat.rows.map((r) => r.parts.reduce((a, b) => a + b.ms, 0));
  const max = Math.max(...totals, 50);
  const X0 = 116;
  const W = 690;
  const rowH = lat.rows.length > 2 ? 17 : 22;
  const gap = lat.rows.length > 2 ? 3 : 4;
  const top = 474;
  return (
    <g>
      <Label x={20} y={466} size={13} weight={600}>
        Độ trễ · {lat.who}
      </Label>
      {lat.rows.map((row, ri) => {
        const y = top + ri * (rowH + gap);
        let x = X0;
        const total = totals[ri];
        return (
          <g key={ri}>
            <text x={X0 - 8} y={y + rowH - 5} className="label" fontSize={12.5} textAnchor="end">
              {row.label}
            </text>
            {row.parts.map((pt, i) => {
              const w = Math.max(2, (pt.ms / max) * W);
              const x0 = x;
              x += w;
              const lbl = `${pt.t} ${Math.round(pt.ms)}`;
              const show = w > lbl.length * 6.4 + 8;
              return (
                <g key={i}>
                  <rect x={x0} y={y} width={w} height={rowH} className={`tone-${pt.tone}`} style={{ fill: 'var(--tone)', opacity: 0.8, stroke: 'var(--bg)' }} />
                  {show && (
                    <text x={x0 + w / 2} y={y + rowH - 5} textAnchor="middle" className="label mono" fontSize={10.5} style={{ fill: 'var(--bg)' }}>
                      {lbl}
                    </text>
                  )}
                </g>
              );
            })}
            <text x={x + 6} y={y + rowH - 5} className="label mono" fontSize={12} fontWeight={700}>
              {total < 1 ? '0 ms' : `${Math.round(total)} ms`}
            </text>
          </g>
        );
      })}
    </g>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần CDN?</h2>
      <p>
        Độ trễ mạng bị chặn dưới bởi tốc độ ánh sáng: Hà Nội ↔ Singapore ~40 ms, châu Âu ↔ Singapore ~170 ms một vòng. Một trang cần vài vòng (DNS,
        TCP, TLS, request), nên người ở xa chờ nửa giây trước khi thấy byte đầu tiên. CDN giải quyết ba việc cùng lúc:
      </p>
      <ul>
        <li>
          <b>Giảm độ trễ</b>: cache hit trả từ PoP cách vài ms; kể cả miss thì bắt tay TCP/TLS cũng diễn ra ở gần.
        </li>
        <li>
          <b>Giảm tải origin</b>: 10.000 lượt xem có thể chỉ thành 1 request về origin cho mỗi PoP (hoặc mỗi shield).
        </li>
        <li>
          <b>Hấp thụ tấn công và đột biến</b>: băng thông của CDN lớn hơn origin rất nhiều; WAF, rate limit chạy ở edge.
        </li>
      </ul>

      <h2>Cách hoạt động</h2>
      <ol>
        <li>DNS: CNAME sang tên của CDN; IP trả về là anycast (cùng IP ở mọi PoP) hoặc GeoDNS (IP theo vùng).</li>
        <li>Người dùng bắt tay TCP + TLS với edge gần nhất. Edge giữ kết nối keep-alive sẵn tới origin.</li>
        <li>Edge tính cache key (mặc định host + path + query), tra cache: HIT trả ngay; stale thì revalidate; MISS thì về origin.</li>
        <li>Origin trả response kèm header cache. Edge lưu nếu được phép, rồi trả cho người dùng.</li>
      </ol>

      <h2>Header Cache-Control: bảng tra nhanh</h2>
      <table>
        <thead>
          <tr>
            <th>Header</th>
            <th>Nghĩa</th>
            <th>Dùng cho</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <code>public, max-age=31536000, immutable</code>
            </td>
            <td>Mọi cache giữ 1 năm, không cần hỏi lại</td>
            <td>JS/CSS/ảnh có hash trong tên file</td>
          </tr>
          <tr>
            <td>
              <code>public, max-age=60, s-maxage=600</code>
            </td>
            <td>Trình duyệt 60s, CDN 600s</td>
            <td>Trang công khai, API đọc nhiều; purge khi đổi</td>
          </tr>
          <tr>
            <td>
              <code>no-cache</code> + <code>ETag</code>
            </td>
            <td>Được lưu nhưng mỗi lần dùng phải revalidate (304)</td>
            <td>HTML entry (index.html) cần luôn mới</td>
          </tr>
          <tr>
            <td>
              <code>private, no-store</code>
            </td>
            <td>CDN không lưu; no-store: không ai lưu</td>
            <td>Giỏ hàng, tài khoản, dữ liệu theo người dùng</td>
          </tr>
          <tr>
            <td>
              <code>stale-while-revalidate=30</code>
            </td>
            <td>Hết hạn rồi vẫn trả bản cũ thêm 30s trong lúc làm mới ở nền</td>
            <td>Giấu độ trễ revalidate khỏi người dùng</td>
          </tr>
          <tr>
            <td>
              <code>stale-if-error=86400</code>
            </td>
            <td>Origin lỗi thì trả bản cũ tối đa 1 ngày</td>
            <td>Tăng độ sẵn sàng khi origin sập</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          Hiểu <code>no-cache</code> là "không cache". Thật ra là "cache nhưng hỏi lại". Muốn không lưu thì dùng <code>no-store</code>.
        </li>
        <li>
          Cache response có <code>Set-Cookie</code> hoặc dữ liệu cá nhân ở CDN: người A thấy giỏ hàng của người B. Luôn đặt <code>private</code>{' '}
          cho response theo người dùng, và cẩn thận với header <code>Vary</code>.
        </li>
        <li>
          Framework mặc định gửi <code>private</code>/<code>no-store</code> cho mọi trang: CDN đứng đó mà hit ratio 0%.
        </li>
        <li>Query string (utm, fbclid) hoặc cookie nằm trong cache key: mỗi người dùng một key, hit ratio sụp.</li>
        <li>
          TTL dài cho file <b>không</b> có hash (<code>/app.js</code>): sau deploy, người dùng chạy JS cũ với HTML mới.
        </li>
        <li>Purge theo URL nhưng quên các biến thể (query, ngôn ngữ, thiết bị). Dùng purge theo tag/surrogate key.</li>
        <li>
          Chỉ purge CDN mà quên trình duyệt: không ai xoá được cache trình duyệt, nên <code>max-age</code> phải ngắn cho nội dung có thể đổi.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`dig +short cdn.example.com                 # thấy CNAME sang CDN
curl -sI https://cdn.example.com/x | grep -iE "cache-control|age|x-cache|cf-cache-status|etag"
curl -sI -H 'If-None-Match: "v1"' https://cdn.example.com/x   # mong đợi 304
curl -w "dns=%{time_namelookup} tls=%{time_appconnect} ttfb=%{time_starttransfer}\\n" -o /dev/null -s https://cdn.example.com/x
# Chrome DevTools → Network: cột Size hiện "(disk cache)", "(memory cache)" hoặc 304`}</code>
      </pre>
      <p>
        Bài liên quan: <a href="#/lesson/http-basics">HTTP cơ bản</a> (header, status code),{' '}
        <a href="#/lesson/request-journey">Hành trình một request</a> (DNS → TCP → TLS → HTTP), <a href="#/lesson/redis-cache">Redis cache</a> (cache
        phía sau origin), <a href="#/lesson/cache-aside">Cache-aside</a>, <a href="#/lesson/load-balancing">Load balancing</a> (sau CDN là LB).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'cdn',
  section: 'scale',
  order: 722,
  level: 'Middle',
  title: 'CDN: phục vụ nội dung từ gần người dùng',
  short: 'CDN',
  summary: 'Request tới edge gần nhất, cache hit trả ngay, miss thì về origin. Cache-Control, TTL và purge.',
  code: [
    { name: 'origin', lang: 'go', source: '', variants: ORIGIN, caption: 'Origin: đặt Cache-Control, ETag, Surrogate-Key' },
    { name: 'edge.txt', lang: 'text', source: EDGE_TXT, caption: 'Edge PoP quyết định HIT / MISS / 304' },
    { name: 'terminal.sh', lang: 'shell', source: TERM_SH, caption: 'Tự kiểm tra bằng dig và curl' },
  ],
  inputs: [
    {
      key: 'preset',
      label: 'Cache headers',
      type: 'select',
      options: [
        { value: 'swr', label: 'public, max-age=60, s-maxage=600' },
        { value: 'nocache', label: 'no-cache + ETag (luôn revalidate)' },
        { value: 'nostore', label: 'private, no-store' },
        { value: 'immutable', label: 'immutable 1 năm (file có hash)' },
      ],
      hint: 'Header origin gửi kèm response',
    },
    {
      key: 'region',
      label: 'Vùng người dùng',
      type: 'select',
      options: [
        { value: 'vn', label: 'Hà Nội (gần origin)' },
        { value: 'eu', label: 'Berlin (xa)' },
        { value: 'us', label: 'New York (rất xa)' },
      ],
      hint: 'Origin đặt ở Singapore',
    },
  ],
  defaults: { preset: 'swr', region: 'vn' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Người dùng · origin' },
    { tone: 'net', label: 'Edge PoP · mạng gần' },
    { tone: 'danger', label: 'Đường dài về origin · MISS' },
    { tone: 'ok', label: 'HIT · nội dung mới' },
    { tone: 'kernel', label: 'Bắt tay · revalidate 304' },
    { tone: 'dns', label: 'DNS / anycast' },
  ],
};

export default lesson;
