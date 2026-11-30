import type { CSSProperties, ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, MiniTable, Mover, Packet, Stage, Wire, textWidth, type PacketLayer } from '../viz/primitives';

/* ---------------- Code hiển thị ---------------- */

const EST: CodeFile['variants'] = {
  go: {
    file: 'estimate.go',
    source: `// estimate.go: dịch vụ gọi xe, giờ cao điểm
package main

import "fmt"

func main() {
	const drivers = 500_000                    // tài xế đang online «write»
	const interval = 4                         // mỗi tài xế gửi vị trí 4 giây/lần «write»
	updateQPS := drivers / interval            // ≈ 125,000 ghi/s «write»
	const payload = 100                        // id + lat/lon + ts + hướng + tốc độ (byte) «write»
	ingress := updateQPS * payload             // ≈ 12.5 MB/s «write»

	const searchesPerDay = 20_000_000          // đặt xe + tìm lại + xem xe quanh đây «read»
	searchQPS := searchesPerDay / 86_400.0 * 5 // cao điểm ×5 ≈ 1,200/s «read»
	ratio := float64(updateQPS) / searchQPS    // ghi gấp ~100 lần đọc: WRITE-HEAVY «read»

	latest := drivers * 100                    // chỉ vị trí MỚI NHẤT ≈ 50 MB: vừa RAM «read»
	history := updateQPS * payload * 86_400    // lịch sử ≈ 1 TB/ngày → Kafka → kho lạnh «read»
	const hcmShare = 0.4                       // 40% tài xế ở TP.HCM «hot»
	hcmWrites := float64(updateQPS) * hcmShare // ≈ 50,000 ghi/s vào MỘT thành phố «hot»
	fmt.Println(ingress, ratio, latest, history, hcmWrites)
}
`,
  },
  node: {
    file: 'estimate.ts',
    source: `// estimate.ts: dịch vụ gọi xe, giờ cao điểm
const drivers = 500_000;                     // tài xế đang online «write»
const interval = 4;                          // mỗi tài xế gửi vị trí 4 giây/lần «write»
const updateQps = drivers / interval;        // ≈ 125,000 ghi/s «write»
const payload = 100;                         // id + lat/lon + ts + hướng + tốc độ (byte) «write»
const ingress = updateQps * payload;         // ≈ 12.5 MB/s «write»

const searchesPerDay = 20_000_000;           // đặt xe + tìm lại + xem xe quanh đây «read»
const searchQps = (searchesPerDay / 86_400) * 5; // cao điểm ×5 ≈ 1,200/s «read»
const ratio = updateQps / searchQps;         // ghi gấp ~100 lần đọc: WRITE-HEAVY «read»

const latest = drivers * 100;                // chỉ vị trí MỚI NHẤT ≈ 50 MB: vừa RAM «read»
const history = updateQps * payload * 86_400; // lịch sử ≈ 1 TB/ngày → Kafka → kho lạnh «read»
const hcmShare = 0.4;                        // 40% tài xế ở TP.HCM «hot»
const hcmWrites = updateQps * hcmShare;      // ≈ 50,000 ghi/s vào MỘT thành phố «hot»
console.log({ ingress, ratio, latest, history, hcmWrites });
`,
  },
  java: {
    file: 'Estimate.java',
    source: `// Estimate.java: dịch vụ gọi xe, giờ cao điểm
public class Estimate {
  public static void main(String[] args) {
    double drivers = 500_000;                  // tài xế đang online «write»
    double interval = 4;                       // mỗi tài xế gửi vị trí 4 giây/lần «write»
    double updateQps = drivers / interval;     // ≈ 125,000 ghi/s «write»
    double payload = 100;                      // id + lat/lon + ts + hướng + tốc độ (byte) «write»
    double ingress = updateQps * payload;      // ≈ 12.5 MB/s «write»

    double searchesPerDay = 20_000_000;        // đặt xe + tìm lại + xem xe quanh đây «read»
    double searchQps = searchesPerDay / 86_400 * 5; // cao điểm ×5 ≈ 1,200/s «read»
    double ratio = updateQps / searchQps;      // ghi gấp ~100 lần đọc: WRITE-HEAVY «read»

    double latest = drivers * 100;             // chỉ vị trí MỚI NHẤT ≈ 50 MB: vừa RAM «read»
    double history = updateQps * payload * 86_400; // lịch sử ≈ 1 TB/ngày → Kafka → kho lạnh «read»
    double hcmShare = 0.4;                     // 40% tài xế ở TP.HCM «hot»
    double hcmWrites = updateQps * hcmShare;   // ≈ 50,000 ghi/s vào MỘT thành phố «hot»
    System.out.printf("%.1e B/s, %.0fx, %.1e B, %.1e B, %.0f/s%n", ingress, ratio, latest, history, hcmWrites);
  }
}
`,
  },
  csharp: {
    file: 'Estimate.cs',
    source: `// Estimate.cs: dịch vụ gọi xe, giờ cao điểm
double drivers = 500_000;                    // tài xế đang online «write»
double interval = 4;                         // mỗi tài xế gửi vị trí 4 giây/lần «write»
double updateQps = drivers / interval;       // ≈ 125,000 ghi/s «write»
double payload = 100;                        // id + lat/lon + ts + hướng + tốc độ (byte) «write»
double ingress = updateQps * payload;        // ≈ 12.5 MB/s «write»

double searchesPerDay = 20_000_000;          // đặt xe + tìm lại + xem xe quanh đây «read»
double searchQps = searchesPerDay / 86_400 * 5; // cao điểm ×5 ≈ 1,200/s «read»
double ratio = updateQps / searchQps;        // ghi gấp ~100 lần đọc: WRITE-HEAVY «read»

double latest = drivers * 100;               // chỉ vị trí MỚI NHẤT ≈ 50 MB: vừa RAM «read»
double history = updateQps * payload * 86_400; // lịch sử ≈ 1 TB/ngày → Kafka → kho lạnh «read»
double hcmShare = 0.4;                       // 40% tài xế ở TP.HCM «hot»
double hcmWrites = updateQps * hcmShare;     // ≈ 50,000 ghi/s vào MỘT thành phố «hot»
Console.WriteLine($"{ingress:E1} B/s, {ratio:F0}x, {latest:E1} B, {history:E1} B, {hcmWrites:N0}/s");
`,
  },
  rust: {
    file: 'estimate.rs',
    source: `// estimate.rs: dịch vụ gọi xe, giờ cao điểm
fn main() {
    let drivers = 500_000.0;                   // tài xế đang online «write»
    let interval = 4.0;                        // mỗi tài xế gửi vị trí 4 giây/lần «write»
    let update_qps = drivers / interval;       // ≈ 125,000 ghi/s «write»
    let payload = 100.0;                       // id + lat/lon + ts + hướng + tốc độ (byte) «write»
    let ingress = update_qps * payload;        // ≈ 12.5 MB/s «write»

    let searches_per_day = 20_000_000.0;       // đặt xe + tìm lại + xem xe quanh đây «read»
    let search_qps = searches_per_day / 86_400.0 * 5.0; // cao điểm ×5 ≈ 1,200/s «read»
    let ratio = update_qps / search_qps;       // ghi gấp ~100 lần đọc: WRITE-HEAVY «read»

    let latest = drivers * 100.0;              // chỉ vị trí MỚI NHẤT ≈ 50 MB: vừa RAM «read»
    let history = update_qps * payload * 86_400.0; // lịch sử ≈ 1 TB/ngày → Kafka → kho lạnh «read»
    let hcm_share = 0.4;                       // 40% tài xế ở TP.HCM «hot»
    let hcm_writes = update_qps * hcm_share;   // ≈ 50,000 ghi/s vào MỘT thành phố «hot»
    println!("{ingress:.1e} B/s, {ratio:.0}x, {latest:.1e} B, {history:.1e} B, {hcm_writes:.0}/s");
}
`,
  },
};

const GEO: CodeFile['variants'] = {
  go: {
    file: 'geo.go',
    source: `// geo.go: geohash, quadtree và tìm tài xế gần
const base32 = "0123456789bcdefghjkmnpqrstuvwxyz"

func Encode(lat, lon float64, precision int) string { // xen kẽ bit kinh độ / vĩ độ «encode,encodefn»
	rng := [2][2]float64{{-180, 180}, {-90, 90}} // [0] = lon, [1] = lat «encodefn»
	var out []byte «encodefn»
	ch, bits, axis := 0, 0, 0 «encodefn»
	for len(out) < precision { «encodefn»
		v, mid := [2]float64{lon, lat}[axis], (rng[axis][0]+rng[axis][1])/2 «encodefn»
		if v >= mid { // 1 = nửa trên/phải «encodefn»
			ch, rng[axis][0] = ch*2+1, mid «encodefn»
		} else {
			ch, rng[axis][1] = ch*2, mid «encodefn»
		}
		axis, bits = 1-axis, bits+1 «encodefn»
		if bits == 5 { «encodefn»
			out, ch, bits = append(out, base32[ch]), 0, 0 «encodefn»
		}
	}
	return string(out) // 6 ký tự ≈ ô 1.2 km × 0.6 km «encodefn»
}

func Nearby(lat, lon, radius float64, k, ring int) []Hit { «nearby»
	cells := gridAround(Encode(lat, lon, 6), ring) // ring 1 = ô mình + 8 ô quanh «nearby,cells»
	var hits []Hit
	for _, c := range cells { // chỉ xét tài xế trong các ô đó «nearby,cells»
		for _, d := range index[c] { «nearby,cells»
			if m := dist(lat, lon, d); m <= radius { «filter»
				hits = append(hits, Hit{M: m, D: d}) «filter»
			}
		}
	}
	slices.SortFunc(hits, func(a, b Hit) int { return cmp.Compare(a.M, b.M) }) «filter»
	if len(hits) < 3 && ring == 1 { // vùng thưa: nới ra 2 vòng ô «widen»
		return Nearby(lat, lon, 1200, k, 2) «widen»
	}
	return hits[:min(k, len(hits))]
}

func dist(lat, lon float64, d Driver) float64 { // xấp xỉ mặt phẳng, đủ cho < 10 km
	x := (d.Lon - lon) * 111_320 * math.Cos(lat*math.Pi/180)
	y := (d.Lat - lat) * 110_540
	return math.Hypot(x, y)
}

type Quad struct { // chia 4 khi ô có > 4 tài xế «quad»
	box   Rect
	depth int
	pts   []Driver
	kids  []*Quad
}

func (q *Quad) Insert(p Driver) { «insert»
	if q.kids != nil { «insert»
		q.childFor(p).Insert(p) «insert»
		return
	}
	q.pts = append(q.pts, p) «insert»
	if len(q.pts) > 4 && q.depth < 5 { «insert»
		q.split() «insert»
	}
}

func (q *Quad) Query(c Circle, out []Driver) []Driver { «query»
	if !q.box.Intersects(c) { // bỏ cả nhánh «query»
		return out «query»
	}
	if q.kids == nil { «query»
		return append(out, q.pts...) // ứng viên của lá «query»
	}
	for _, k := range q.kids { «query»
		out = k.Query(c, out) «query»
	}
	return out «query»
}
`,
  },
  node: {
    file: 'geo.ts',
    source: `// geo.ts: geohash, quadtree và tìm tài xế gần
const BASE32 = "0123456789bcdefghjkmnpqrstuvwxyz";

export function encode(lat: number, lon: number, precision = 6): string { // xen kẽ bit kinh độ / vĩ độ «encode,encodefn»
  const rng = { lon: [-180, 180], lat: [-90, 90] }; «encodefn»
  let out = "", ch = 0, bits = 0, axis: "lon" | "lat" = "lon"; «encodefn»
  while (out.length < precision) { «encodefn»
    const [lo, hi] = rng[axis], v = axis === "lon" ? lon : lat; «encodefn»
    const mid = (lo + hi) / 2; «encodefn»
    ch = ch * 2 + (v >= mid ? 1 : 0);            // 1 = nửa trên/phải «encodefn»
    rng[axis] = v >= mid ? [mid, hi] : [lo, mid]; «encodefn»
    axis = axis === "lon" ? "lat" : "lon"; «encodefn»
    if (++bits === 5) { out += BASE32[ch]; ch = 0; bits = 0; } «encodefn»
  }
  return out;                                    // 6 ký tự ≈ ô 1.2 km × 0.6 km «encodefn»
}

export function nearby(lat: number, lon: number, radius = 500, k = 5, ring = 1): Hit[] { «nearby»
  const cells = gridAround(encode(lat, lon, 6), ring);   // ring 1 = ô mình + 8 ô quanh «nearby,cells»
  const cand = cells.flatMap((c) => index.get(c) ?? []); // chỉ xét tài xế trong các ô đó «nearby,cells»
  const hits = cand.map((d) => ({ m: dist(lat, lon, d), d })) «filter»
    .filter((h) => h.m <= radius).sort((a, b) => a.m - b.m); «filter»
  if (hits.length < 3 && ring === 1)                     // vùng thưa: nới ra 2 vòng ô «widen»
    return nearby(lat, lon, 1200, k, 2); «widen»
  return hits.slice(0, k);
}

function dist(lat: number, lon: number, d: Driver) {     // xấp xỉ mặt phẳng, đủ cho < 10 km
  const x = (d.lon - lon) * 111_320 * Math.cos((lat * Math.PI) / 180);
  const y = (d.lat - lat) * 110_540;
  return Math.hypot(x, y);
}

class Quad {                                     // chia 4 khi ô có > 4 tài xế «quad»
  pts: Driver[] = [];
  kids?: Quad[];                                 // childFor(), split(): chia 4 ô con
  constructor(readonly box: Rect, readonly depth = 0) {}
  insert(p: Driver): void { «insert»
    if (this.kids) return this.childFor(p).insert(p); «insert»
    this.pts.push(p); «insert»
    if (this.pts.length > 4 && this.depth < 5) this.split(); «insert»
  }
  query(circle: Circle, out: Driver[] = []): Driver[] { «query»
    if (!this.box.intersects(circle)) return out; // bỏ cả nhánh «query»
    if (this.kids) this.kids.forEach((k) => k.query(circle, out)); «query»
    else out.push(...this.pts);                  // ứng viên của lá «query»
    return out; «query»
  }
}
`,
  },
  java: {
    file: 'Geo.java',
    source: `// Geo.java: geohash, quadtree và tìm tài xế gần
static final String BASE32 = "0123456789bcdefghjkmnpqrstuvwxyz";

static String encode(double lat, double lon, int precision) { // xen kẽ bit kinh độ / vĩ độ «encode,encodefn»
  double[][] rng = {{-180, 180}, {-90, 90}};    // [0] = lon, [1] = lat «encodefn»
  StringBuilder out = new StringBuilder(); «encodefn»
  int ch = 0, bits = 0, axis = 0; «encodefn»
  while (out.length() < precision) { «encodefn»
    double v = axis == 0 ? lon : lat, mid = (rng[axis][0] + rng[axis][1]) / 2; «encodefn»
    ch = ch * 2 + (v >= mid ? 1 : 0);           // 1 = nửa trên/phải «encodefn»
    rng[axis][v >= mid ? 0 : 1] = mid; «encodefn»
    axis = 1 - axis; «encodefn»
    if (++bits == 5) { out.append(BASE32.charAt(ch)); ch = 0; bits = 0; } «encodefn»
  }
  return out.toString();                        // 6 ký tự ≈ ô 1.2 km × 0.6 km «encodefn»
}

static List<Hit> nearby(double lat, double lon, double radius, int k, int ring) { «nearby»
  List<String> cells = gridAround(encode(lat, lon, 6), ring);  // ring 1 = ô mình + 8 ô quanh «nearby,cells»
  Stream<Driver> cand = cells.stream().flatMap(c -> index.getOrDefault(c, List.of()).stream()); // chỉ xét tài xế trong các ô đó «nearby,cells»
  List<Hit> hits = cand.map(d -> new Hit(dist(lat, lon, d), d)) «filter»
      .filter(h -> h.m() <= radius).sorted(Comparator.comparingDouble(Hit::m)).toList(); «filter»
  if (hits.size() < 3 && ring == 1)                     // vùng thưa: nới ra 2 vòng ô «widen»
    return nearby(lat, lon, 1200, k, 2); «widen»
  return hits.subList(0, Math.min(k, hits.size()));
}

static double dist(double lat, double lon, Driver d) { // xấp xỉ mặt phẳng, đủ cho < 10 km
  double x = (d.lon() - lon) * 111_320 * Math.cos(Math.toRadians(lat));
  double y = (d.lat() - lat) * 110_540;
  return Math.hypot(x, y);
}

static final class Quad {                       // chia 4 khi ô có > 4 tài xế «quad»
  final Rect box; final int depth; final List<Driver> pts = new ArrayList<>(); Quad[] kids;
  Quad(Rect box, int depth) { this.box = box; this.depth = depth; }
  void insert(Driver p) { «insert»
    if (kids != null) { childFor(p).insert(p); return; } «insert»
    pts.add(p); «insert»
    if (pts.size() > 4 && depth < 5) split(); «insert»
  }
  List<Driver> query(Circle c, List<Driver> out) { «query»
    if (!box.intersects(c)) return out;         // bỏ cả nhánh «query»
    if (kids != null) for (Quad k : kids) k.query(c, out); «query»
    else out.addAll(pts);                       // ứng viên của lá «query»
    return out; «query»
  }
}
`,
  },
  csharp: {
    file: 'Geo.cs',
    source: `// Geo.cs: geohash, quadtree và tìm tài xế gần
const string Base32 = "0123456789bcdefghjkmnpqrstuvwxyz";

static string Encode(double lat, double lon, int precision = 6) // xen kẽ bit kinh độ / vĩ độ «encode,encodefn»
{
    double[][] rng = [[-180, 180], [-90, 90]];   // [0] = lon, [1] = lat «encodefn»
    var hash = new StringBuilder(); «encodefn»
    int ch = 0, bits = 0, axis = 0; «encodefn»
    while (hash.Length < precision) «encodefn»
    {
        double v = axis == 0 ? lon : lat, mid = (rng[axis][0] + rng[axis][1]) / 2; «encodefn»
        ch = ch * 2 + (v >= mid ? 1 : 0);        // 1 = nửa trên/phải «encodefn»
        rng[axis][v >= mid ? 0 : 1] = mid; «encodefn»
        axis = 1 - axis; «encodefn»
        if (++bits == 5) { hash.Append(Base32[ch]); ch = 0; bits = 0; } «encodefn»
    }
    return hash.ToString();                      // 6 ký tự ≈ ô 1.2 km × 0.6 km «encodefn»
}

static List<Hit> Nearby(double lat, double lon, double radius = 500, int k = 5, int ring = 1) «nearby»
{
    var cells = GridAround(Encode(lat, lon, 6), ring);         // ring 1 = ô mình + 8 ô quanh «nearby,cells»
    var cand = cells.SelectMany(c => index.GetValueOrDefault(c, [])); // chỉ xét tài xế trong các ô đó «nearby,cells»
    var hits = cand.Select(d => new Hit(Dist(lat, lon, d), d)) «filter»
        .Where(h => h.M <= radius).OrderBy(h => h.M).ToList(); «filter»
    if (hits.Count < 3 && ring == 1)                           // vùng thưa: nới ra 2 vòng ô «widen»
        return Nearby(lat, lon, 1200, k, ring: 2); «widen»
    return hits.Take(k).ToList();
}

static double Dist(double lat, double lon, Driver d)         // xấp xỉ mặt phẳng, đủ cho < 10 km
{
    var x = (d.Lon - lon) * 111_320 * Math.Cos(lat * Math.PI / 180);
    var y = (d.Lat - lat) * 110_540;
    return Math.Sqrt(x * x + y * y);
}

class Quad(Rect box, int depth)                  // chia 4 khi ô có > 4 tài xế «quad»
{
    readonly List<Driver> pts = [];
    Quad[]? kids;                                // ChildFor(), Split(): chia 4 ô con
    public void Insert(Driver p) «insert»
    {
        if (kids is not null) { ChildFor(p).Insert(p); return; } «insert»
        pts.Add(p); «insert»
        if (pts.Count > 4 && depth < 5) Split(); «insert»
    }
    public List<Driver> Query(Circle c, List<Driver> found) «query»
    {
        if (!box.Intersects(c)) return found;    // bỏ cả nhánh «query»
        if (kids is not null) foreach (var k in kids) k.Query(c, found); «query»
        else found.AddRange(pts);                // ứng viên của lá «query»
        return found; «query»
    }
}
`,
  },
  rust: {
    file: 'geo.rs',
    source: `// geo.rs: geohash, quadtree và tìm tài xế gần
const BASE32: &[u8] = b"0123456789bcdefghjkmnpqrstuvwxyz";

fn encode(lat: f64, lon: f64, precision: usize) -> String { // xen kẽ bit kinh độ / vĩ độ «encode,encodefn»
    let mut rng = [[-180.0, 180.0], [-90.0, 90.0]];   // [0] = lon, [1] = lat «encodefn»
    let (mut out, mut ch, mut bits, mut axis) = (String::new(), 0usize, 0, 0); «encodefn»
    while out.len() < precision { «encodefn»
        let (v, mid) = ([lon, lat][axis], (rng[axis][0] + rng[axis][1]) / 2.0); «encodefn»
        ch = ch * 2 + (v >= mid) as usize;           // 1 = nửa trên/phải «encodefn»
        rng[axis][if v >= mid { 0 } else { 1 }] = mid; «encodefn»
        axis = 1 - axis; «encodefn»
        bits += 1; «encodefn»
        if bits == 5 { out.push(BASE32[ch] as char); ch = 0; bits = 0; } «encodefn»
    }
    out                                              // 6 ký tự ≈ ô 1.2 km × 0.6 km «encodefn»
}

fn nearby(idx: &Index, lat: f64, lon: f64, radius: f64, k: usize, ring: u32) -> Vec<Hit> { «nearby»
    let cells = grid_around(&encode(lat, lon, 6), ring);  // ring 1 = ô mình + 8 ô quanh «nearby,cells»
    let cand = cells.iter().flat_map(|c| idx.get(c).into_iter().flatten()); // chỉ xét tài xế trong các ô đó «nearby,cells»
    let mut hits: Vec<Hit> = cand.map(|d| Hit { m: dist(lat, lon, d), d: d.clone() }) «filter»
        .filter(|h| h.m <= radius).collect(); «filter»
    hits.sort_by(|a, b| a.m.total_cmp(&b.m)); «filter»
    if hits.len() < 3 && ring == 1 {                      // vùng thưa: nới ra 2 vòng ô «widen»
        return nearby(idx, lat, lon, 1200.0, k, 2); «widen»
    }
    hits.truncate(k);
    hits
}

fn dist(lat: f64, lon: f64, d: &Driver) -> f64 {         // xấp xỉ mặt phẳng, đủ cho < 10 km
    let x = (d.lon - lon) * 111_320.0 * lat.to_radians().cos();
    let y = (d.lat - lat) * 110_540.0;
    x.hypot(y)
}

struct Quad { bounds: Rect, depth: u8, pts: Vec<Driver>, kids: Option<Box<[Quad; 4]>> } // chia 4 khi ô có > 4 tài xế «quad»

impl Quad {
    fn insert(&mut self, p: Driver) { «insert»
        if let Some(kids) = &mut self.kids { return kids[self.bounds.child_index(&p)].insert(p); } «insert»
        self.pts.push(p); «insert»
        if self.pts.len() > 4 && self.depth < 5 { self.split(); } «insert»
    }
    fn query<'a>(&'a self, c: &Circle, out: &mut Vec<&'a Driver>) { «query»
        if !self.bounds.intersects(c) { return; }    // bỏ cả nhánh «query»
        match &self.kids { «query»
            Some(kids) => kids.iter().for_each(|k| k.query(c, out)), «query»
            None => out.extend(self.pts.iter()),     // ứng viên của lá «query»
        }
    }
}
`,
  },
};

const LOC: CodeFile['variants'] = {
  go: {
    file: 'location.go',
    source: `// location.go: location-service, nhận vị trí từ WebSocket gateway (go-redis + kafka-go) «lochead»
func (s *Svc) OnLocation(ctx context.Context, driverID string, p Pos) { «onloc»
	if last, ok := s.lastSeen.Get(driverID); ok && moved(last, p) < 20 { // đứng yên: bỏ qua «dedupe»
		return «dedupe»
	}
	city := cityOf(p.Lat, p.Lon) // "hcm" → shard Redis riêng
	s.rdb.GeoAdd(ctx, "drivers:{"+city+"}", &redis.GeoLocation{ «store,geoadd»
		Name: driverID, Longitude: p.Lon, Latitude: p.Lat}) // GHI ĐÈ vị trí «store,geoadd»
	s.rdb.Set(ctx, "alive:"+driverID, p.TS, 30*time.Second) // 30 s không gửi = offline «store,alive»
	s.kafka.WriteMessages(ctx, kafka.Message{Key: []byte(driverID), Value: p.JSON()}) // Writer{Async: true}: lịch sử, bất đồng bộ «store,history»
	if s.onTrip(driverID) { // khách xem xe chạy «push»
		s.pushToRider(driverID, p) «push»
	}
}

// matching-service: khách bấm "Đặt xe"
func (s *Svc) Match(ctx context.Context, ride Ride) (*Trip, error) { «matchfn»
	near, _ := s.rdb.GeoSearch(ctx, "drivers:{"+ride.City+"}", &redis.GeoSearchQuery{ «geosearch»
		Longitude: ride.Lon, Latitude: ride.Lat, Radius: 500, RadiusUnit: "m", Sort: "ASC", Count: 10}).Result() «geosearch»
	ranked := s.eta.Rank(ctx, near, ride.Pickup) // đường thật, không phải chim bay «rank»
	for _, d := range ranked {
		ok, _ := s.rdb.SetNX(ctx, "lock:"+d.ID, ride.ID, 20*time.Second).Result() «lock»
		if !ok { // đang được mời chuyến khác «lock»
			continue
		}
		ans := s.offer(ctx, d.ID, ride, 15*time.Second) «lock»
		if ans == "accept" { «lock,accept»
			return s.assign(ctx, ride, d) // tạo chuyến, gỡ khỏi chỉ mục «lock,accept»
		}
		s.rdb.Del(ctx, "lock:"+d.ID) // từ chối / im lặng → người kế «lock»
	}
	return nil, s.retryLater(ride) // nới bán kính, thử lại
}
`,
  },
  node: {
    file: 'location.ts',
    source: `// location-service.ts: nhận vị trí từ WebSocket gateway (ioredis + kafkajs) «lochead»
export async function onLocation(driverId: string, { lat, lon, ts }: Pos) { «onloc»
  const last = lastSeen.get(driverId); «dedupe»
  if (last && moved(last, { lat, lon }) < 20) return;      // đứng yên: bỏ qua «dedupe»
  const city = cityOf(lat, lon);                          // "hcm" → shard Redis riêng
  await redis.geoadd("drivers:{" + city + "}", lon, lat, driverId); // GHI ĐÈ vị trí «store,geoadd»
  await redis.set("alive:" + driverId, ts, "EX", 30);      // 30 s không gửi = offline «store,alive»
  producer.send({ topic: "locations", messages: [{ key: driverId, value: JSON.stringify({ lat, lon, ts }) }] }); // lịch sử: không await «store,history»
  if (onTrip(driverId)) pushToRider(driverId, { lat, lon }); // khách xem xe chạy «push»
}

// matching-service.ts: khách bấm "Đặt xe"
export async function match(ride: Ride) { «matchfn»
  const near = await redis.geosearch("drivers:{" + ride.city + "}", «geosearch»
    "FROMLONLAT", ride.lon, ride.lat, "BYRADIUS", 500, "m", "ASC", "COUNT", 10); «geosearch»
  const ranked = await eta.rank(near, ride.pickup);         // đường thật, không phải chim bay «rank»
  for (const d of ranked) {
    const lock = await redis.set("lock:" + d.id, ride.id, "EX", 20, "NX"); «lock»
    if (!lock) continue;                                    // đang được mời chuyến khác «lock»
    const ans = await offer(d.id, ride, { timeout: 15_000 }); «lock»
    if (ans === "accept") return assign(ride, d);           // tạo chuyến, gỡ khỏi chỉ mục «lock,accept»
    await redis.del("lock:" + d.id);                        // từ chối / im lặng → người kế «lock»
  }
  return retryLater(ride);                                  // nới bán kính, thử lại
}
`,
  },
  java: {
    file: 'LocationService.java',
    source: `// LocationService.java: nhận vị trí từ WebSocket gateway (Spring Data Redis + spring-kafka) «lochead»
void onLocation(String driverId, Pos p) { «onloc»
  Pos last = lastSeen.get(driverId); «dedupe»
  if (last != null && moved(last, p) < 20) return;          // đứng yên: bỏ qua «dedupe»
  String city = cityOf(p.lat(), p.lon());                   // "hcm" → shard Redis riêng
  redis.opsForGeo().add("drivers:{" + city + "}", new Point(p.lon(), p.lat()), driverId); // GHI ĐÈ vị trí «store,geoadd»
  redis.opsForValue().set("alive:" + driverId, String.valueOf(p.ts()), Duration.ofSeconds(30)); // 30 s không gửi = offline «store,alive»
  kafka.send("locations", driverId, p);                     // lịch sử: bất đồng bộ, không chờ ack «store,history»
  if (onTrip(driverId)) pushToRider(driverId, p);           // khách xem xe chạy «push»
}

// MatchingService.java: khách bấm "Đặt xe"
Trip match(Ride ride) { «matchfn»
  var near = redis.opsForGeo().search("drivers:{" + ride.city() + "}", «geosearch»
      GeoReference.fromCoordinate(ride.lon(), ride.lat()), new Distance(500, Metrics.METERS), «geosearch»
      GeoSearchCommandArgs.newGeoSearchArgs().sortAscending().limit(10)); «geosearch»
  List<Driver> ranked = eta.rank(near, ride.pickup());      // đường thật, không phải chim bay «rank»
  for (Driver d : ranked) {
    Boolean lock = redis.opsForValue().setIfAbsent("lock:" + d.id(), ride.id(), Duration.ofSeconds(20)); «lock»
    if (!Boolean.TRUE.equals(lock)) continue;               // đang được mời chuyến khác «lock»
    String ans = offer(d.id(), ride, Duration.ofSeconds(15)); «lock»
    if ("accept".equals(ans)) return assign(ride, d);       // tạo chuyến, gỡ khỏi chỉ mục «lock,accept»
    redis.delete("lock:" + d.id());                         // từ chối / im lặng → người kế «lock»
  }
  return retryLater(ride);                                  // nới bán kính, thử lại
}
`,
  },
  csharp: {
    file: 'LocationService.cs',
    source: `// LocationService.cs: nhận vị trí từ WebSocket gateway (StackExchange.Redis + Confluent.Kafka) «lochead»
async Task OnLocationAsync(string driverId, Pos p) «onloc»
{
    if (lastSeen.TryGetValue(driverId, out var last) && Moved(last, p) < 20) return; // đứng yên: bỏ qua «dedupe»
    var city = CityOf(p.Lat, p.Lon);                         // "hcm" → shard Redis riêng
    await db.GeoAddAsync("drivers:{" + city + "}", p.Lon, p.Lat, driverId); // GHI ĐÈ vị trí «store,geoadd»
    await db.StringSetAsync("alive:" + driverId, p.Ts, TimeSpan.FromSeconds(30)); // 30 s không gửi = offline «store,alive»
    producer.Produce("locations", new() { Key = driverId, Value = p }); // lịch sử: bất đồng bộ, không chờ ack «store,history»
    if (OnTrip(driverId)) await PushToRiderAsync(driverId, p); // khách xem xe chạy «push»
}

// MatchingService.cs: khách bấm "Đặt xe"
async Task<Trip?> MatchAsync(Ride ride) «matchfn»
{
    var near = await db.GeoSearchAsync("drivers:{" + ride.City + "}", ride.Lon, ride.Lat, «geosearch»
        new GeoSearchCircle(500, GeoUnit.Meters), count: 10, order: Order.Ascending); «geosearch»
    var ranked = await eta.RankAsync(near, ride.Pickup);     // đường thật, không phải chim bay «rank»
    foreach (var d in ranked)
    {
        var locked = await db.StringSetAsync("lock:" + d.Id, ride.Id, TimeSpan.FromSeconds(20), When.NotExists); «lock»
        if (!locked) continue;                               // đang được mời chuyến khác «lock»
        var ans = await OfferAsync(d.Id, ride, TimeSpan.FromSeconds(15)); «lock»
        if (ans == "accept") return await AssignAsync(ride, d); // tạo chuyến, gỡ khỏi chỉ mục «lock,accept»
        await db.KeyDeleteAsync("lock:" + d.Id);             // từ chối / im lặng → người kế «lock»
    }
    return await RetryLaterAsync(ride);                      // nới bán kính, thử lại
}
`,
  },
  rust: {
    file: 'location.rs',
    source: `// location.rs: location-service, nhận vị trí từ WebSocket gateway (redis-rs + rdkafka) «lochead»
async fn on_location(s: &Svc, driver_id: &str, p: Pos) -> anyhow::Result<()> { «onloc»
    if let Some(last) = s.last_seen.get(driver_id) { «dedupe»
        if moved(&last, &p) < 20.0 { return Ok(()); }       // đứng yên: bỏ qua «dedupe»
    }
    let city = city_of(p.lat, p.lon);                       // "hcm" → shard Redis riêng
    let mut con = s.redis.clone();
    let _: () = con.geo_add(format!("drivers:{{{city}}}"), (Coord::lon_lat(p.lon, p.lat), driver_id)).await?; // GHI ĐÈ vị trí «store,geoadd»
    let _: () = con.set_ex(format!("alive:{driver_id}"), p.ts, 30).await?; // 30 s không gửi = offline «store,alive»
    let _ = s.producer.send_result(FutureRecord::to("locations").key(driver_id).payload(&p.to_json())); // lịch sử: không chờ ack «store,history»
    if s.on_trip(driver_id) { s.push_to_rider(driver_id, &p).await?; } // khách xem xe chạy «push»
    Ok(())
}

// matching-service: khách bấm "Đặt xe"
async fn match_ride(s: &Svc, ride: &Ride) -> anyhow::Result<Option<Trip>> { «matchfn»
    let near: Vec<String> = redis::cmd("GEOSEARCH").arg(format!("drivers:{{{}}}", ride.city)) «geosearch»
        .arg("FROMLONLAT").arg(ride.lon).arg(ride.lat).arg(&["BYRADIUS", "500", "m", "ASC", "COUNT", "10"]) «geosearch»
        .query_async(&mut s.redis.clone()).await?; «geosearch»
    let ranked = s.eta.rank(&near, &ride.pickup).await?;   // đường thật, không phải chim bay «rank»
    for d in ranked {
        let lock: Option<String> = redis::cmd("SET").arg(format!("lock:{}", d.id)).arg(&ride.id) «lock»
            .arg(&["NX", "EX", "20"]).query_async(&mut s.redis.clone()).await?; «lock»
        if lock.is_none() { continue; }                     // đang được mời chuyến khác «lock»
        let ans = s.offer(&d.id, ride, Duration::from_secs(15)).await; «lock»
        if ans == Answer::Accept { return Ok(Some(s.assign(ride, &d).await?)); } // tạo chuyến, gỡ khỏi chỉ mục «lock,accept»
        let _: () = s.redis.clone().del(format!("lock:{}", d.id)).await?; // từ chối / im lặng → người kế «lock»
    }
    s.retry_later(ride).await                               // nới bán kính, thử lại
}
`,
  },
};



/* ---------------- Số liệu (tính thật) ---------------- */

const E = (() => {
  const drivers = 500_000;
  const upd = drivers / 4;
  const ingress = upd * 100;
  const search = (20e6 / 86400) * 5;
  const latest = drivers * 100;
  const history = upd * 100 * 86400;
  const hcm = upd * 0.4;
  return { drivers, upd, ingress, search, ratio: upd / search, latest, history, hcm };
})();
const kq = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(Math.round(n)));

const EST_ROWS = [
  { what: 'Ghi vị trí', calc: '500k tài xế ÷ 4 s', val: `≈ ${kq(E.upd)} ghi/s`, so: 'Không ghi SQL mỗi lần: chỉ giữ vị trí mới nhất trong RAM' },
  { what: 'Băng thông vào', calc: `${kq(E.upd)}/s × 100 B`, val: `≈ ${(E.ingress / 1e6).toFixed(1)} MB/s`, so: 'Nhỏ; cái tốn là số kết nối: WebSocket giữ sẵn' },
  { what: 'Tìm xe', calc: '20 triệu/ngày, cao điểm ×5', val: `≈ ${kq(E.search)}/s`, so: `Ghi gấp ~${Math.round(E.ratio)} lần đọc: tối ưu đường GHI trước` },
  { what: 'Vị trí mới nhất', calc: '500k × 100 B', val: `≈ ${Math.round(E.latest / 1e6)} MB`, so: 'Vừa RAM một máy; vấn đề là QPS, không phải dung lượng' },
  { what: 'Lịch sử', calc: `${kq(E.upd)}/s × 100 B × 86 400`, val: `≈ ${(E.history / 1e12).toFixed(1)} TB/ngày`, so: 'Kafka → kho lạnh (S3/ClickHouse), không nằm trên đường nóng' },
  { what: 'TP.HCM', calc: `40% × ${kq(E.upd)}/s`, val: `≈ ${kq(E.hcm)} ghi/s`, so: 'Một thành phố ≈ một shard đầy: chia nhỏ khu nóng' },
];

/* ---------------- Bản đồ, geohash thật ---------------- */

const B32 = '0123456789bcdefghjkmnpqrstuvwxyz';
function geohash(lat: number, lon: number, precision = 6) {
  const rng: Record<'lat' | 'lon', [number, number]> = { lon: [-180, 180], lat: [-90, 90] };
  let out = '';
  let ch = 0;
  let bits = 0;
  let axis: 'lat' | 'lon' = 'lon';
  while (out.length < precision) {
    const [lo, hi] = rng[axis];
    const v = axis === 'lon' ? lon : lat;
    const mid = (lo + hi) / 2;
    ch = ch * 2 + (v >= mid ? 1 : 0);
    rng[axis] = v >= mid ? [mid, hi] : [lo, mid];
    axis = axis === 'lon' ? 'lat' : 'lon';
    bits++;
    if (bits === 5) {
      out += B32[ch];
      ch = 0;
      bits = 0;
    }
  }
  return out;
}

const DLON = 360 / 2 ** 15;
const DLAT = 180 / 2 ** 15;
const LON0 = -180 + Math.floor((106.662 + 180) / DLON) * DLON;
const LAT_TOP = -90 + Math.ceil((10.805 + 90) / DLAT) * DLAT;
const MAP_X = 15;
const MAP_Y = 52;
const CW = 100; // px mỗi ô theo chiều ngang
const CH = 50; // px mỗi ô theo chiều dọc
const COLS = 4;
const ROWS = 8;
const toLatLon = (px: number, py: number) => ({ lon: LON0 + (px / CW) * DLON, lat: LAT_TOP - (py / CH) * DLAT });
const cellName = (c: number, r: number) => geohash(LAT_TOP - (r + 0.5) * DLAT, LON0 + (c + 0.5) * DLON);
const M_PER_PX = (DLON * 111_320 * Math.cos((10.78 * Math.PI) / 180)) / CW;

function distM(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const x = (b.lon - a.lon) * 111_320 * Math.cos((a.lat * Math.PI) / 180);
  const y = (b.lat - a.lat) * 110_540;
  return Math.sqrt(x * x + y * y);
}

interface Drv {
  id: string;
  px: number;
  py: number;
  lat: number;
  lon: number;
  cell: string;
  c: number;
  r: number;
}

function mulberry(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type RiderKey = 'center' | 'edge' | 'outskirt';
const RIDERS: Record<RiderKey, { px: number; py: number; name: string }> = {
  center: { px: 170, py: 222, name: 'Quận 1 (đông)' },
  edge: { px: 299, py: 151, name: 'sát góc ô' },
  outskirt: { px: 60, py: 370, name: 'ngoại thành (thưa)' },
};

const DRIVERS: Drv[] = (() => {
  const rnd = mulberry(7);
  const pts: [number, number][] = [];
  const gauss = () => {
    const u = Math.max(1e-6, rnd());
    const v = rnd();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  const far = (x: number, y: number) => Math.hypot(x - RIDERS.outskirt.px, y - RIDERS.outskirt.py) > 60 && Math.hypot(x - RIDERS.edge.px, y - RIDERS.edge.py) > 30;
  while (pts.length < 22) {
    const x = 180 + gauss() * 38;
    const y = 232 + gauss() * 38;
    if (x > 8 && x < 392 && y > 8 && y < 392 && far(x, y)) pts.push([x, y]);
  }
  pts.push([306, 146], [312, 160], [287, 139], [292, 171], [322, 132]);
  pts.push([88, 356], [24, 312], [126, 396], [140, 330]);
  let extra = 0;
  while (extra < 7) {
    const x = 10 + rnd() * 380;
    const y = 10 + rnd() * 380;
    if (far(x, y) && Math.hypot(x - 180, y - 232) > 90) {
      pts.push([x, y]);
      extra++;
    }
  }
  return pts.map(([px, py], i) => {
    const { lat, lon } = toLatLon(px, py);
    const c = Math.floor(px / CW);
    const r = Math.floor(py / CH);
    return { id: 'd' + String(i + 1).padStart(2, '0'), px, py, lat, lon, cell: geohash(lat, lon, 6), c, r };
  });
})();

/* --- Quadtree trên toạ độ px --- */
interface QNode {
  x: number;
  y: number;
  s: number;
  depth: number;
  pts: Drv[];
  kids: QNode[] | null;
}
function qInsert(n: QNode, p: Drv) {
  if (n.kids) {
    const h = n.s / 2;
    const i = (p.px >= n.x + h ? 1 : 0) + (p.py >= n.y + h ? 2 : 0);
    qInsert(n.kids[i], p);
    return;
  }
  n.pts.push(p);
  if (n.pts.length > 4 && n.depth < 5) {
    const h = n.s / 2;
    n.kids = [0, 1, 2, 3].map((i) => ({ x: n.x + (i % 2) * h, y: n.y + Math.floor(i / 2) * h, s: h, depth: n.depth + 1, pts: [], kids: null }));
    const old = n.pts;
    n.pts = [];
    old.forEach((q) => qInsert(n, q));
  }
}
const QROOT: QNode = (() => {
  const root: QNode = { x: 0, y: 0, s: 400, depth: 0, pts: [], kids: null };
  DRIVERS.forEach((d) => qInsert(root, d));
  return root;
})();
function leaves(n: QNode, out: QNode[] = []): QNode[] {
  if (n.kids) n.kids.forEach((k) => leaves(k, out));
  else out.push(n);
  return out;
}
const LEAVES = leaves(QROOT);
const leafKey = (n: QNode) => `${n.x},${n.y},${n.s}`;
function rectHitsCircle(n: QNode, cx: number, cy: number, rp: number) {
  const nx = Math.max(n.x, Math.min(cx, n.x + n.s));
  const ny = Math.max(n.y, Math.min(cy, n.y + n.s));
  return Math.hypot(nx - cx, ny - cy) <= rp;
}

/* --- Tìm kiếm --- */
type Index = 'geohash' | 'quadtree' | 'redis';
interface Hit {
  id: string;
  d: number;
}
interface SearchResult {
  ring: number;
  radius: number;
  cells: string[];
  leaves: string[];
  cand: string[];
  hits: Hit[];
  firstHits: number;
}
function search(index: Index, rk: RiderKey): SearchResult {
  const R = RIDERS[rk];
  const rp = toLatLon(R.px, R.py);
  const rc = Math.floor(R.px / CW);
  const rr = Math.floor(R.py / CH);
  const run = (radius: number, ring: number) => {
    if (index === 'quadtree') {
      const rpx = radius / M_PER_PX;
      const ls = LEAVES.filter((l) => rectHitsCircle(l, R.px, R.py, rpx));
      const cand = ls.flatMap((l) => l.pts.map((p) => p.id));
      return { cells: [] as string[], leaves: ls.map(leafKey), cand };
    }
    const cells: string[] = [];
    for (let dc = -ring; dc <= ring; dc++)
      for (let dr = -ring; dr <= ring; dr++) {
        const c = rc + dc;
        const r = rr + dr;
        if (c >= 0 && c < COLS && r >= 0 && r < ROWS) cells.push(`${c},${r}`);
      }
    const cand = DRIVERS.filter((d) => cells.includes(`${d.c},${d.r}`)).map((d) => d.id);
    return { cells, leaves: [] as string[], cand };
  };
  const hitsOf = (cand: string[], radius: number) =>
    cand
      .map((id) => {
        const d = DRIVERS.find((x) => x.id === id)!;
        return { id, d: distM(rp, d) };
      })
      .filter((h) => h.d <= radius)
      .sort((a, b) => a.d - b.d);
  const a = run(500, 1);
  const h1 = hitsOf(a.cand, 500);
  if (h1.length >= 3) return { ring: 1, radius: 500, ...a, hits: h1.slice(0, 5), firstHits: h1.length };
  const b = run(1200, 2);
  return { ring: 2, radius: 1200, ...b, hits: hitsOf(b.cand, 1200).slice(0, 5), firstHits: h1.length };
}

/** ETA giả lập: quãng đường chim bay + phạt cho tài xế phải quay đầu. */
function etaOf(h: Hit, rank: number) {
  const base = h.d / 250 + 1; // ~15 km/h trong phố + 1 phút đón
  return Math.round((base + (rank === 0 ? 4 : 0)) * 10) / 10;
}

const MOVER = DRIVERS.find((d) => d.id === 'd26')!; // tài xế gần ranh giới ô, đi qua ô bên cạnh

/* ---------------- Mô hình ---------------- */

type Node = 'driver' | 'gw' | 'loc' | 'kafka' | 'index' | 'rider' | 'match' | 'trip';

interface Stat {
  text: string;
  tone: Tone;
}

interface S {
  phase: number;
  view: 'req' | 'est' | 'api' | 'arch';
  req: number;
  est: number;
  apiHl: 'api' | 'data';
  shown: Node[];
  hl: Node[];
  pkt: null | { key: string; at: Node; layers: PacketLayer[]; caption?: string };
  showIndex: boolean;
  rider: boolean;
  cells: string[];
  leaves: string[];
  radius: number;
  cand: string[];
  hits: string[];
  moved: boolean;
  moverHl: boolean;
  offers: { id: string; st: 'mời' | 'im lặng' | 'nhận' }[];
  lines: Record<'loc' | 'kafka' | 'index' | 'match' | 'trip', string[]>;
  table: string[][];
  tableTitle: string;
  hot: boolean;
  status: Stat;
}

const PHASES = ['Yêu cầu', 'Ước lượng', 'API', 'Kiến trúc', 'Cập nhật', 'Chỉ mục', 'Tìm xe', 'Ghép', 'Điểm nóng'];

function build(inputs: Record<string, unknown>) {
  const rawI = String(inputs.index ?? 'geohash');
  const index: Index = rawI === 'quadtree' || rawI === 'redis' ? rawI : 'geohash';
  const rawR = String(inputs.rider ?? 'center');
  const rk: RiderKey = rawR === 'edge' || rawR === 'outskirt' ? rawR : 'center';
  const R = RIDERS[rk];
  const res = search(index, rk);
  const riderLL = toLatLon(R.px, R.py);
  const riderCell = geohash(riderLL.lat, riderLL.lon, 6);
  const ixName = index === 'geohash' ? 'geohash' : index === 'quadtree' ? 'quadtree' : 'Redis GEO';
  const ranked = res.hits.map((h, i) => ({ ...h, eta: etaOf(h, i) })).sort((a, b) => a.eta - b.eta);
  const drv = (id: string) => DRIVERS.find((d) => d.id === id)!;
  const movedLL = toLatLon(MOVER.px + 14, MOVER.py);
  const movedCell = geohash(movedLL.lat, movedLL.lon, 6);

  const r = recorder<S>({
    phase: 0,
    view: 'req',
    req: 0,
    est: 0,
    apiHl: 'api',
    shown: [],
    hl: [],
    pkt: null,
    showIndex: false,
    rider: false,
    cells: [],
    leaves: [],
    radius: 0,
    cand: [],
    hits: [],
    moved: false,
    moverHl: false,
    offers: [],
    lines: { loc: [], kafka: [], index: [], match: [], trip: [] },
    table: [],
    tableTitle: 'Ứng viên',
    hot: false,
    status: { text: 'Bắt đầu: hàng trăm nghìn chấm di chuyển, tìm chấm gần nhất', tone: 'muted' },
  });
  const s = r.state;
  const go = (at: Node, key: string, layers: PacketLayer[], caption?: string) => {
    s.pkt = { key, at, layers, caption };
  };
  const st = (text: string, tone: Tone = 'muted') => {
    s.status = { text, tone };
  };
  const indexLines = (): string[] =>
    index === 'geohash'
      ? ['cell → {tài xế}', `${riderCell} → ${DRIVERS.filter((d) => d.cell === riderCell).length} tài xế`, 'ghi = bỏ khỏi ô cũ, thêm vào ô mới']
      : index === 'quadtree'
        ? [`${LEAVES.length} lá, tối đa 4 tài xế/lá`, 'khu đông chia sâu, khu thưa ô to', 'cập nhật = di chuyển giữa các lá']
        : ['ZSET drivers:{hcm}', 'score = geohash 52 bit', 'GEOADD O(log N) · GEOSEARCH'];

  /* ================= 1. Yêu cầu ================= */
  r.step({
    title: 'Đề bài: tìm tài xế gần nhất cho ứng dụng gọi xe',
    note: (
      <>
        <p>
          <i>"Thiết kế phần tìm tài xế của một ứng dụng gọi xe: tài xế gửi vị trí liên tục, khách mở app thấy xe quanh mình và đặt được xe gần
          nhất."</i> Điểm đặc biệt: dữ liệu <b>thay đổi liên tục</b>, và truy vấn là theo <b>không gian</b> chứ không theo khoá.
        </p>
        <p>
          Bạn đang xem chỉ mục <b>{ixName}</b>, khách ở <b>{R.name}</b>. Đổi trong Inputs.
        </p>
      </>
    ),
    log: log.app('đề bài: proximity service (ride-hailing)'),
  });

  r.step(
    {
      title: 'Yêu cầu chức năng',
      note: (
        <p>
          Tài xế gửi vị trí mỗi 4 giây khi online. Khách xem các xe quanh mình (gần đúng là được) và đặt xe: hệ thống tìm tài xế rảnh gần điểm
          đón, mời lần lượt cho tới khi có người nhận. Trong chuyến, khách thấy xe di chuyển. Ngoài phạm vi: tính giá, định tuyến chi tiết, thanh
          toán (bài <a href="#/lesson/payment-system">Thanh toán</a>).
        </p>
      ),
      log: log.app('chức năng: cập nhật vị trí, tìm gần, ghép chuyến'),
    },
    () => {
      s.req = 1;
    },
  );

  r.step(
    {
      title: 'Yêu cầu phi chức năng: ghi rất nhiều, đọc phải nhanh',
      note: (
        <>
          <p>
            Chịu được hàng trăm nghìn cập nhật vị trí mỗi giây; tìm xe dưới ~100–200 ms. Vị trí <b>cũ vài giây chấp nhận được</b> (xe chạy 40 km/h
            đi ~45 m trong 4 s), nhưng một tài xế <b>không được</b> bị mời hai chuyến cùng lúc.
          </p>
          <p>
            Mất một vài điểm vị trí không sao: điểm kế tiếp tới sau 4 s. Đây là dữ liệu "nhanh và dễ thay", khác hẳn tiền trong bài thanh toán.
          </p>
        </>
      ),
      log: log.app('phi chức năng: write-heavy, search < 200ms, cũ vài giây OK'),
    },
    () => {
      s.req = 2;
      st('Ghi nhiều, cũ vài giây OK, nhưng không mời trùng tài xế', 'app');
    },
  );

  /* ================= 2. Ước lượng ================= */
  r.step(
    {
      title: `Ước lượng: ${kq(E.upd)} cập nhật vị trí mỗi giây`,
      note: (
        <p>
          500k tài xế online lúc cao điểm, mỗi người 4 giây gửi một lần: <b>~{kq(E.upd)} ghi/s</b>, ~{(E.ingress / 1e6).toFixed(1)} MB/s. Băng thông
          nhỏ, nhưng 125k lần ghi mỗi giây vào một bảng SQL có index không gian là thảm hoạ (mỗi ghi là cập nhật B-tree/R-tree, WAL, replica).
        </p>
      ),
      code: 'estimate:@write',
      log: log.app(`update ≈ ${kq(E.upd)}/s`),
    },
    () => {
      s.phase = 1;
      s.view = 'est';
      s.est = 2;
    },
  );

  r.step(
    {
      title: `Ghi gấp ~${Math.round(E.ratio)} lần đọc`,
      note: (
        <>
          <p>
            Tìm xe chỉ ~{kq(E.search)}/s lúc cao điểm. Khác với hầu hết hệ thống (đọc nhiều), ở đây <b>ghi áp đảo</b>: thiết kế phải làm đường ghi
            rẻ nhất có thể.
          </p>
          <p>
            Tin tốt: chỉ cần vị trí <b>mới nhất</b>, ~{Math.round(E.latest / 1e6)} MB, vừa RAM. Lịch sử (~{(E.history / 1e12).toFixed(1)} TB/ngày)
            cần cho tranh chấp, huấn luyện ETA, nhưng không cần trên đường nóng.
          </p>
        </>
      ),
      code: 'estimate:@read',
      log: log.app(`search ≈ ${kq(E.search)}/s · latest ≈ ${Math.round(E.latest / 1e6)} MB`),
    },
    () => {
      s.est = 5;
    },
  );

  r.step(
    {
      title: `Một thành phố ≈ ${kq(E.hcm)} ghi/s`,
      note: (
        <p>
          Tài xế không rải đều: ~40% ở TP.HCM, tức ~{kq(E.hcm)} ghi/s vào cùng một vùng địa lý, và trong đó trung tâm đông hơn ngoại thành hàng
          chục lần. Chia shard theo thành phố là bước đầu; điểm nóng trong thành phố cần thêm cách gỡ (cuối bài).
        </p>
      ),
      code: 'estimate:@hot',
      log: log.warn(`TP.HCM ≈ ${kq(E.hcm)} ghi/s`),
    },
    () => {
      s.est = 6;
      st('RAM, không SQL; shard theo thành phố; coi chừng điểm nóng', 'app');
    },
  );

  /* ================= 3. API ================= */
  r.step(
    {
      title: 'API: WebSocket cho tài xế, REST cho khách',
      note: (
        <>
          <p>
            Tài xế giữ một kết nối <b>WebSocket</b> lâu dài: gửi vị trí mỗi 4 s, nhận lời mời chuyến ngay lập tức. Mở HTTP mới mỗi 4 s cho 500k
            máy là lãng phí bắt tay TLS (bài <a href="#/lesson/websocket">WebSocket</a>).
          </p>
          <p>
            Khách: <code>GET /v1/drivers/nearby</code> (vẽ xe quanh mình, gần đúng, cache 2–3 s) và <code>POST /v1/rides</code> (đặt xe thật).
          </p>
        </>
      ),
      code: 'location:@onloc',
      log: log.app('WS loc{lat,lon,ts} mỗi 4s · GET nearby · POST rides'),
    },
    () => {
      s.phase = 2;
      s.view = 'api';
      s.apiHl = 'api';
    },
  );

  r.step(
    {
      title: 'Dữ liệu: vị trí mới nhất trong RAM, lịch sử ra Kafka',
      note: (
        <p>
          Vị trí mới nhất: Redis, chia theo thành phố (<code>drivers:{'{hcm}'}</code>), ghi đè mỗi lần. Trạng thái sống: key có TTL 30 s, tài xế
          mất mạng tự biến mất khỏi kết quả. Lịch sử: Kafka → kho lạnh. Chuyến đi: DB quan hệ, vì đó mới là dữ liệu cần ACID.
        </p>
      ),
      code: 'location:@store',
      log: log.app('Redis (latest) · Kafka (history) · SQL (rides)'),
    },
    () => {
      s.apiHl = 'data';
    },
  );

  /* ================= 4. Kiến trúc ================= */
  r.step(
    {
      title: 'Kiến trúc: tài xế → WebSocket gateway → location service',
      note: (
        <p>
          500k kết nối chia cho ~10 gateway (~50k kết nối mỗi máy). Gateway chỉ giữ kết nối và chuyển tin; location service stateless xử lý cập
          nhật. Bản đồ bên trái: một vùng ~4.8 × 4.9 km quanh trung tâm TP.HCM với {DRIVERS.length} tài xế, đông ở giữa, thưa ở rìa.
        </p>
      ),
      code: 'location:@lochead',
      log: log.app('+ driver app, WS gateway ×10, location service'),
    },
    () => {
      s.phase = 3;
      s.view = 'arch';
      s.shown = ['driver', 'gw', 'loc'];
      s.hl = ['driver', 'gw', 'loc'];
    },
  );

  r.step(
    {
      title: `Thêm chỉ mục vị trí: ${ixName}`,
      note:
        index === 'geohash' ? (
          <p>
            Chia bản đồ thành <b>ô geohash</b> 6 ký tự (~1.2 × 0.6 km), mỗi ô giữ tập tài xế đang ở trong nó. Nhãn trong mỗi ô là geohash{' '}
            <b>thật</b> tính từ toạ độ. Tìm gần = nhìn vài ô quanh khách thay vì cả thành phố.
          </p>
        ) : index === 'quadtree' ? (
          <p>
            Quadtree chia bản đồ thành 4, ô nào có hơn 4 tài xế thì chia tiếp. Khu trung tâm đông nên bị chia sâu (ô nhỏ), ngoại thành giữ ô to. Kết
            quả: {LEAVES.length} lá, mỗi lá ít tài xế.
          </p>
        ) : (
          <p>
            Redis GEO: <code>GEOADD</code> lưu tài xế trong một sorted set, score là geohash 52 bit; <code>GEOSEARCH</code> tìm theo bán kính. Bên
            trong chính là geohash + các ô lân cận, đã được cài sẵn, nhanh, và chạy trong RAM.
          </p>
        ),
      code: index === 'quadtree' ? 'geo:@quad' : 'geo:@encode',
      log: log.app(`+ location index (${ixName})`),
    },
    () => {
      s.shown.push('index');
      s.hl = ['loc', 'index'];
      s.showIndex = true;
      s.lines.index = indexLines();
    },
  );

  r.step(
    {
      title: 'Thêm Kafka cho lịch sử vị trí',
      note: (
        <p>
          Mỗi cập nhật được đẩy vào topic <code>locations</code> (partition theo driver_id) <b>không chờ</b>. Consumer ghi xuống kho lạnh theo lô:
          tính quãng đường, giải quyết khiếu nại, huấn luyện mô hình ETA. Kafka chậm hay lỗi không ảnh hưởng tìm xe (bài{' '}
          <a href="#/lesson/kafka">Kafka</a>).
        </p>
      ),
      code: 'location:@history',
      log: log.app('+ Kafka locations → cold storage'),
    },
    () => {
      s.shown.push('kafka');
      s.hl = ['loc', 'kafka'];
      s.lines.kafka = ['topic locations', 'key driver_id', '→ S3 / OLAP'];
    },
  );

  r.step(
    {
      title: 'Thêm khách, matching service và chuyến đi',
      note: (
        <p>
          Khách đặt xe qua matching service: hỏi chỉ mục lấy ứng viên, xếp hạng theo ETA, mời tài xế qua WebSocket. Chuyến được ghi vào DB chuyến
          đi (SQL). Bảng dưới bên phải sẽ hiện ứng viên của lần tìm.
        </p>
      ),
      code: 'location:@matchfn',
      log: log.app('+ rider app, matching, trips DB'),
    },
    () => {
      s.shown.push('rider', 'match', 'trip');
      s.hl = ['rider', 'match', 'trip'];
      s.lines.match = ['tìm → xếp ETA → mời'];
      s.lines.trip = ['rides (SQL, ACID)'];
      st('Đủ thành phần. Chạy thử luồng ghi trước, vì nó chiếm ~99% tải', 'ok');
    },
  );

  /* ================= 5. Cập nhật vị trí ================= */
  r.step(
    {
      title: `Tài xế ${MOVER.id} gửi vị trí mới`,
      note: (
        <p>
          App của {MOVER.id} gửi <code>{'{lat, lon, ts}'}</code> qua WebSocket. Location service kiểm tra nhanh: nếu xe gần như đứng yên (&lt; 20 m)
          thì bỏ qua, cắt được nhiều cập nhật thừa lúc chờ khách hay kẹt xe. Xe này đã đi ~{Math.round(14 * M_PER_PX)} m về phía đông.
        </p>
      ),
      code: 'location:@dedupe',
      log: log.net(`WS ${MOVER.id} loc(${movedLL.lat.toFixed(5)}, ${movedLL.lon.toFixed(5)})`),
    },
    () => {
      s.phase = 4;
      s.hl = ['driver', 'gw', 'loc'];
      s.moverHl = true;
      s.moved = true;
      s.lines.loc = [`${MOVER.id}: đi ${Math.round(14 * M_PER_PX)} m ≥ 20 m`];
      go('loc', 'u', [{ text: 'loc', tone: 'app' }, { text: MOVER.id, tone: 'net' }], '4 s/lần');
      st('Luồng ghi: 125k lần mỗi giây', 'app');
    },
  );

  r.step(
    {
      title: MOVER.cell === movedCell ? 'Ghi đè vị trí trong chỉ mục' : `Đổi ô: ${MOVER.cell} → ${movedCell}`,
      note: (
        <>
          <p>
            {index === 'quadtree'
              ? 'Với quadtree: tìm lá chứa vị trí cũ, gỡ ra, chèn vào lá mới; lá mới quá đầy thì chia. Phải khoá cây (hoặc dựng lại định kỳ), nên cập nhật quadtree tốn hơn lưới cố định.'
              : index === 'redis'
                ? 'GEOADD ghi đè score của member: Redis tự tính geohash mới và di chuyển phần tử trong sorted set, O(log N). Một lệnh, không phải đọc trước.'
                : 'Với lưới geohash: tính geohash mới; nếu khác ô cũ thì gỡ khỏi tập của ô cũ và thêm vào ô mới. Hai thao tác O(1) trên hash set.'}{' '}
            Không có transaction, không có WAL đồng bộ: mất bản ghi này cũng chỉ lệch vị trí 4 giây.
          </p>
          <p className="muted">Kèm theo: làm mới key "còn sống" với TTL 30 s.</p>
        </>
      ),
      code: index === 'quadtree' ? 'geo:@insert' : 'location:@geoadd,@alive',
      log: log.ok(`${MOVER.id}: ${MOVER.cell} → ${movedCell} · alive EX 30`),
    },
    () => {
      s.hl = ['loc', 'index'];
      s.lines.index = [`${MOVER.id}: ${MOVER.cell} → ${movedCell}`, ...indexLines().slice(1)];
      go('index', 'u', [{ text: index === 'redis' ? 'GEOADD' : 'move', tone: 'kernel' }, { text: MOVER.id, tone: 'net' }]);
    },
  );

  r.step(
    {
      title: 'Lịch sử: đẩy Kafka, không chờ',
      note: (
        <p>
          Cùng lúc, bản ghi đi vào Kafka. Nếu tài xế đang chở khách, location service đẩy vị trí tới app của khách qua WebSocket để vẽ xe chạy trên
          bản đồ. Đường ghi kết thúc: vài chục micro giây CPU, một lệnh Redis, một message Kafka bất đồng bộ.
        </p>
      ),
      code: 'location:@history,@push',
      log: log.app(`kafka locations += ${MOVER.id}`),
    },
    () => {
      s.hl = ['loc', 'kafka'];
      s.moverHl = false;
      go('kafka', 'u', [{ text: 'history', tone: 'dns' }, { text: MOVER.id, tone: 'net' }]);
    },
  );

  /* ================= 6. Chỉ mục ================= */
  if (index === 'quadtree') {
    r.step(
      {
        title: `Quadtree: ${LEAVES.length} lá, tự thích nghi với mật độ`,
        note: (
          <>
            <p>
              Mỗi đường chia trên bản đồ là một lần một ô vượt quá 4 tài xế. Khu trung tâm có ô nhỏ cỡ{' '}
              {Math.round((Math.min(...LEAVES.map((l) => l.s)) * M_PER_PX) / 10) * 10} m, ngoại thành có ô {Math.round((Math.max(...LEAVES.map((l) => l.s)) * M_PER_PX) / 100) / 10}{' '}
              km. Mỗi lá luôn ít tài xế, dù ở đâu: đó là ưu điểm lớn nhất so với lưới cố định.
            </p>
            <p>
              Nhược điểm: cây phải cập nhật khi điểm di chuyển (tách, gộp), khó chia shard và khó làm bền vững; nhiều hệ thống dựng lại cây định kỳ
              từ snapshot thay vì sửa tại chỗ.
            </p>
          </>
        ),
        code: 'geo:@quad,@insert',
        log: log.app(`quadtree: ${LEAVES.length} lá, capacity 4, depth ≤ 5`),
      },
      () => {
        s.phase = 5;
        s.pkt = null;
        s.hl = ['index'];
      },
    );
  } else {
    r.step(
      {
        title: 'Geohash: tiền tố chung = gần nhau',
        note: (
          <>
            <p>
              Geohash xen kẽ bit kinh độ và vĩ độ rồi mã hoá base32. Mỗi ký tự thêm vào chia ô nhỏ hơn 32 lần: 5 ký tự ~4.9 km, 6 ký tự ~1.2 × 0.6
              km, 7 ký tự ~150 m. Các ô trên bản đồ có chung tiền tố <code>{cellName(0, 0).slice(0, 4)}</code> vì cùng nằm trong một ô lớn.
            </p>
            <p>
              Hệ quả hay: "chung tiền tố thì gần nhau", nên một chuỗi geohash có thể làm khoá trong bất kỳ KV store nào, hoặc làm score của sorted
              set (đúng cách Redis GEO làm).
            </p>
          </>
        ),
        code: 'geo:@encodefn',
        log: log.app(`geohash 6 ký tự ≈ 1.2 × 0.6 km · prefix ${cellName(0, 0).slice(0, 4)}`),
      },
      () => {
        s.phase = 5;
        s.pkt = null;
        s.hl = ['index'];
      },
    );
  }

  r.step(
    {
      title: 'Chọn độ phân giải: ô phải lớn hơn bán kính tìm',
      note:
        index === 'quadtree' ? (
          <p>
            Quadtree không cần chọn độ phân giải: truy vấn đi từ gốc, bỏ qua mọi nhánh không giao với vòng tròn tìm kiếm, và chỉ mở các lá giao
            nhau. Bán kính lớn hay nhỏ đều dùng cùng một cây.
          </p>
        ) : (
          <>
            <p>
              Bán kính tìm mặc định 500 m. Ô 6 ký tự rộng ~1.2 km, cao ~0.6 km: cạnh nhỏ nhất vẫn ≥ 500 m, nên vòng tròn 500 m quanh bất kỳ điểm nào
              trong ô chắc chắn nằm gọn trong <b>ô đó + 8 ô xung quanh</b>. Chọn ô nhỏ hơn bán kính thì phải xét nhiều vòng ô hơn; chọn ô quá to thì
              mỗi ô chứa quá nhiều tài xế.
            </p>
          </>
        ),
      code: index === 'quadtree' ? 'geo:@query' : 'geo:@nearby',
      log: log.app(index === 'quadtree' ? 'query: chỉ mở lá giao vòng tròn' : 'R = 500 m ≤ cạnh nhỏ nhất của ô → 3×3 ô'),
    },
    () => {
      s.hl = ['index'];
      st(index === 'quadtree' ? 'Quadtree: cắt tỉa nhánh không giao vòng tìm' : 'Ô ≥ bán kính → chỉ cần 9 ô', 'app');
    },
  );

  /* ================= 7. Tìm xe ================= */
  r.step(
    {
      title: `Khách ở ${R.name} bấm "Đặt xe"`,
      note: (
        <p>
          Khách đứng tại ô <code>{riderCell}</code>. Matching service nhận <code>POST /v1/rides</code> với điểm đón, rồi hỏi chỉ mục: "tài xế rảnh
          nào trong 500 m?".
          {rk === 'edge' ? ' Khách đứng sát góc ô: tài xế gần nhất có thể nằm ở ô bên cạnh.' : ''}
          {rk === 'outskirt' ? ' Ngoại thành rất thưa: hãy xem chuyện gì xảy ra nếu 500 m không đủ.' : ''}
        </p>
      ),
      code: 'location:@matchfn,@geosearch',
      log: log.net(`POST /v1/rides pickup=${riderLL.lat.toFixed(5)},${riderLL.lon.toFixed(5)} (${riderCell})`),
    },
    () => {
      s.phase = 6;
      s.rider = true;
      s.hl = ['rider', 'match'];
      go('match', 's', [{ text: 'POST', tone: 'app' }, { text: '/v1/rides', tone: 'net' }], riderCell);
      st('Luồng đọc: tìm ứng viên', 'app');
    },
  );

  const first = search(index, rk);
  const ringOne = first.ring === 1 ? first : null;
  const c1 = (() => {
    if (ringOne) return ringOne;
    // Lần thử đầu (500 m) khi vùng thưa: tính lại để vẽ
    const rc = Math.floor(R.px / CW);
    const rr = Math.floor(R.py / CH);
    if (index === 'quadtree') {
      const ls = LEAVES.filter((l) => rectHitsCircle(l, R.px, R.py, 500 / M_PER_PX));
      return { cells: [] as string[], leaves: ls.map(leafKey), cand: ls.flatMap((l) => l.pts.map((p) => p.id)) };
    }
    const cells: string[] = [];
    for (let dc = -1; dc <= 1; dc++)
      for (let dr = -1; dr <= 1; dr++) {
        const c = rc + dc;
        const rw = rr + dr;
        if (c >= 0 && c < COLS && rw >= 0 && rw < ROWS) cells.push(`${c},${rw}`);
      }
    return { cells, leaves: [] as string[], cand: DRIVERS.filter((d) => cells.includes(`${d.c},${d.r}`)).map((d) => d.id) };
  })();

  r.step(
    {
      title:
        index === 'quadtree'
          ? `Chỉ mở ${c1.leaves.length} lá giao vòng 500 m: ${c1.cand.length} ứng viên`
          : `Ô của khách + 8 ô lân cận: ${c1.cand.length} ứng viên`,
      note:
        index === 'quadtree' ? (
          <p>
            Duyệt từ gốc: nhánh nào không giao vòng tròn 500 m thì bỏ cả nhánh. Còn {c1.leaves.length}/{LEAVES.length} lá, chứa {c1.cand.length}{' '}
            tài xế. Trong {DRIVERS.length} tài xế trên bản đồ (và hàng trăm nghìn ở cả nước), ta chỉ đo khoảng cách với {c1.cand.length}.
          </p>
        ) : (
          <>
            <p>
              Lấy ô <code>{riderCell}</code> và 8 ô quanh nó ({c1.cells.length} ô nằm trong bản đồ), gom tài xế: {c1.cand.length} ứng viên. Đây là
              tra cứu theo khoá, không quét toàn bộ.
              {index === 'redis' ? ' GEOSEARCH làm đúng việc này bên trong: chọn độ chính xác geohash theo bán kính, rồi quét 9 khoảng score trong sorted set.' : ''}
            </p>
            {rk === 'edge' ? (
              <p>
                Nếu chỉ xét ô của khách, ta sẽ bỏ sót tài xế đứng cách vài chục mét nhưng nằm bên kia ranh giới ô. Đó là lý do <b>luôn</b> phải xét
                ô lân cận.
              </p>
            ) : null}
          </>
        ),
      code: index === 'quadtree' ? 'geo:@query' : index === 'redis' ? 'location:@geosearch' : 'geo:@cells',
      log: log.app(index === 'quadtree' ? `${c1.leaves.length} lá → ${c1.cand.length} ứng viên` : `9 ô → ${c1.cand.length} ứng viên`),
    },
    () => {
      s.hl = ['match', 'index'];
      s.cells = c1.cells;
      s.leaves = c1.leaves;
      s.cand = c1.cand;
      s.radius = 500;
      s.tableTitle = `Ứng viên: ${c1.cand.length}`;
      go('index', 's', [{ text: index === 'redis' ? 'GEOSEARCH' : 'cells', tone: 'kernel' }, { text: '500 m', tone: 'net' }]);
    },
  );

  const firstHits = c1.cand
    .map((id) => ({ id, d: distM(riderLL, drv(id)) }))
    .filter((h) => h.d <= 500)
    .sort((a, b) => a.d - b.d);
  r.step(
    {
      title: `Đo khoảng cách, giữ ≤ 500 m: ${firstHits.length} tài xế`,
      note: (
        <>
          <p>
            Với từng ứng viên, tính khoảng cách (xấp xỉ mặt phẳng, đủ chính xác dưới 10 km) và bỏ những người ngoài vòng tròn: các góc của 9 ô nằm
            ngoài 500 m. Còn {firstHits.length} tài xế, sắp theo khoảng cách.
          </p>
          {rk === 'edge' && firstHits.length > 0 ? (
            <p>
              Người gần nhất là <b>{firstHits[0].id}</b> ({Math.round(firstHits[0].d)} m) ở ô <code>{drv(firstHits[0].id).cell}</code>, khác ô của
              khách (<code>{riderCell}</code>).
            </p>
          ) : null}
        </>
      ),
      code: 'geo:@filter',
      log: log.app(`≤ 500 m: ${firstHits.map((h) => `${h.id}(${Math.round(h.d)}m)`).join(' ') || 'không ai'}`),
    },
    () => {
      s.hits = firstHits.slice(0, 5).map((h) => h.id);
      s.table = firstHits.slice(0, 5).map((h, i) => [String(i + 1), h.id, drv(h.id).cell, `${Math.round(h.d)} m`]);
      s.tableTitle = `≤ 500 m: ${firstHits.length} tài xế`;
      s.hl = ['match', 'index'];
      if (res.ring === 1) st(`${firstHits.length} tài xế trong 500 m`, 'ok');
      else st(`Chỉ ${firstHits.length} tài xế trong 500 m: chưa đủ để ghép tốt`, 'danger');
    },
  );

  if (res.ring === 2) {
    r.step(
      {
        title: `Vùng thưa: nới ra 1.2 km (2 vòng ô) → ${res.hits.length} tài xế`,
        note: (
          <p>
            Dưới 3 ứng viên thì xác suất có người nhận chuyến thấp. Nới bán kính lên 1.2 km: với lưới geohash là xét 2 vòng ô (5 × 5), với quadtree
            là truy vấn lại với vòng tròn lớn hơn. Có thể nới tiếp (2.5 km, 5 km) tới giới hạn tối đa; ngoài đó báo "không có xe".
          </p>
        ),
        code: 'geo:@widen',
        log: log.warn(`expand → 1200 m: ${res.hits.map((h) => `${h.id}(${Math.round(h.d)}m)`).join(' ')}`),
      },
      () => {
        s.cells = res.cells;
        s.leaves = res.leaves;
        s.cand = res.cand;
        s.radius = 1200;
        s.hits = res.hits.map((h) => h.id);
        s.table = res.hits.map((h, i) => [String(i + 1), h.id, drv(h.id).cell, `${Math.round(h.d)} m`]);
        s.tableTitle = `≤ 1.2 km: ${res.hits.length} tài xế`;
        go('index', 's', [{ text: 'mở rộng', tone: 'kernel' }, { text: '1.2 km', tone: 'net' }]);
        st('Nới bán kính khi thưa: đổi độ chính xác lấy khả năng có xe', 'kernel');
      },
    );
  }

  /* ================= 8. Ghép chuyến ================= */
  r.step(
    {
      title: 'Xếp hạng lại theo ETA, không theo chim bay',
      note: (
        <p>
          Khoảng cách đường chim bay nói dối: tài xế gần nhất có thể ở bên kia đường một chiều hay bên kia sông. Matching service gửi top ứng viên
          cho dịch vụ ETA (định tuyến trên bản đồ đường thật). Ở đây <b>{res.hits[0]?.id}</b> gần nhất nhưng phải quay đầu (+4 phút), nên{' '}
          <b>{ranked[0]?.id}</b> lên hạng 1.
        </p>
      ),
      code: 'location:@rank',
      log: log.app(`ETA: ${ranked.map((h) => `${h.id} ${h.eta}′`).join(' · ')}`),
    },
    () => {
      s.phase = 7;
      s.hl = ['match'];
      s.table = ranked.map((h, i) => [String(i + 1), h.id, `${Math.round(h.d)} m`, `${h.eta} phút`]);
      s.tableTitle = 'Xếp theo ETA';
      s.lines.match = [`ETA: ${ranked[0]?.id} ${ranked[0]?.eta}′ tốt nhất`];
      s.pkt = null;
    },
  );

  const best = ranked[0];
  const second = ranked[1] ?? ranked[0];
  r.step(
    {
      title: `Khoá ${best?.id} rồi mời: im lặng 15 s`,
      note: (
        <>
          <p>
            Trước khi mời, matching đặt <code>SET lock:{best?.id} ride_88 NX EX 20</code>. Nếu một matching worker khác cũng vừa chọn {best?.id} cho
            khách khác, chỉ một bên khoá được; bên kia bỏ qua và chọn người kế. Đây là cách đảm bảo một tài xế không nhận hai lời mời cùng lúc (bài{' '}
            <a href="#/lesson/distributed-lock">Distributed lock</a>).
          </p>
          <p>Lời mời đi qua WebSocket. {best?.id} không trả lời trong 15 giây (đang lái xe, mất sóng): mở khoá, chuyển người kế.</p>
        </>
      ),
      code: 'location:@lock',
      log: [log.app(`SET lock:${best?.id} NX EX 20 → OK`), log.warn(`offer ${best?.id}: timeout 15s → unlock`)],
    },
    () => {
      s.hl = ['match', 'gw', 'driver'];
      s.offers = [{ id: best?.id ?? '', st: 'im lặng' }];
      s.lines.match = [`lock ✓ · im lặng 15 s`];
      go('driver', 'o', [{ text: 'offer', tone: 'dns' }, { text: best?.id ?? '', tone: 'net' }], '15 s, không trả lời');
    },
  );

  r.step(
    {
      title: `${second?.id} nhận chuyến: tạo chuyến, gỡ khỏi danh sách rảnh`,
      note: (
        <p>
          {second?.id} bấm nhận. Matching ghi chuyến <code>ride_88</code> vào DB (giao dịch, vì đây là dữ liệu tiền và trách nhiệm), đổi trạng thái
          tài xế sang "bận" để các lần tìm sau bỏ qua (giữ một set tài xế rảnh, hoặc lọc theo trạng thái khi tìm). Từ giờ vị trí của {second?.id}{' '}
          được đẩy tới app của khách mỗi 4 giây.
        </p>
      ),
      code: 'location:@accept',
      log: log.ok(`${second?.id} accept → ride_88 · status=busy`),
    },
    () => {
      s.hl = ['driver', 'match', 'trip', 'rider'];
      s.offers = [
        { id: best?.id ?? '', st: 'im lặng' },
        { id: second?.id ?? '', st: 'nhận' },
      ];
      s.lines.match = [`${second?.id} nhận ✓`];
      s.lines.trip = ['rides (SQL, ACID)', `ride_88: ${second?.id}, ETA ${second?.eta}′`];
      go('trip', 'o', [{ text: 'INSERT', tone: 'kernel' }, { text: 'ride_88', tone: 'ok' }]);
      st(`Ghép xong: ${second?.id} tới đón sau ~${second?.eta} phút`, 'ok');
    },
  );

  /* ================= 9. Điểm nóng ================= */
  r.step(
    {
      title: 'Điểm nóng: trung tâm thành phố',
      note: (
        <>
          <p>
            Ô trung tâm có thể chứa hàng nghìn tài xế và nhận hàng nghìn lượt tìm mỗi giây (tan tầm, sân bay, sau trận bóng). Cách gỡ:
          </p>
          <ul>
            <li>
              <b>Shard theo thành phố</b>, rồi trong thành phố theo tiền tố geohash 4–5 ký tự: ghi rải ra nhiều node Redis, một lần tìm chỉ chạm vài
              key (bài <a href="#/lesson/sharding">Sharding</a>).
            </li>
            <li>
              <b>Ô động</b>: khu đông dùng geohash dài hơn (ô nhỏ), khu thưa dùng ngắn hơn; quadtree làm việc này tự nhiên. Uber dùng lưới lục giác
              H3, Google dùng S2.
            </li>
            <li>
              <b>Đọc từ replica</b> cho "xe quanh đây" (cũ 1–2 s không sao), chỉ đặt xe thật mới hỏi primary.
            </li>
            <li>
              <b>Giảm ghi</b>: tần suất thích ứng (đứng yên 15 s/lần, đang chạy 4 s/lần), bỏ cập nhật dưới 20 m.
            </li>
          </ul>
        </>
      ),
      log: log.app('hot cell: shard city + geohash prefix, adaptive rate, replicas'),
    },
    () => {
      s.phase = 8;
      s.pkt = null;
      s.hot = true;
      s.hl = ['index'];
      st('Điểm nóng: chia nhỏ khu đông, giảm ghi, đọc từ replica', 'app');
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Yêu cầu (ghi liên tục, tìm nhanh, cũ vài giây OK) → ước lượng ({kq(E.upd)} ghi/s, ghi gấp ~{Math.round(E.ratio)} lần đọc, chỉ ~
            {Math.round(E.latest / 1e6)} MB vị trí mới nhất) → WebSocket + location service ghi đè trong RAM, lịch sử ra Kafka → chỉ mục không gian (
            {ixName}) → ô + lân cận → lọc bán kính → xếp ETA → khoá và mời lần lượt → chia nhỏ điểm nóng.
          </p>
          <p>
            Bạn đã xem <b>{ixName}</b> với khách ở <b>{R.name}</b>
            {res.ring === 2 ? ' (phải nới bán kính)' : ''}. Đổi Inputs để so sánh.
          </p>
        </>
      ),
      log: log.ok('thiết kế xong: proximity service'),
    },
    () => {
      s.hl = [];
      s.hot = false;
      st(`Đang xem: ${ixName}, khách ${R.name}. Đổi Inputs để so sánh`, 'ok');
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const G: Record<Node, [number, number, number, number]> = {
  driver: [432, 56, 118, 72],
  gw: [562, 56, 130, 72],
  loc: [704, 56, 241, 72],
  kafka: [432, 140, 118, 100],
  index: [562, 140, 383, 100],
  rider: [432, 250, 118, 66],
  match: [562, 250, 175, 66],
  trip: [749, 250, 196, 66],
};
const AT: Record<Node, [number, number]> = {
  driver: [491, 118],
  gw: [627, 118],
  loc: [824, 118],
  kafka: [491, 228],
  index: [753, 228],
  rider: [491, 302],
  match: [649, 302],
  trip: [847, 302],
};
const WIRES: [Node, Node, [number, number], [number, number], Tone][] = [
  ['driver', 'gw', [550, 92], [562, 92], 'net'],
  ['gw', 'loc', [692, 92], [704, 92], 'net'],
  ['loc', 'index', [824, 128], [824, 140], 'kernel'],
  ['loc', 'kafka', [704, 120], [550, 160], 'dns'],
  ['rider', 'match', [550, 283], [562, 283], 'app'],
  ['match', 'index', [649, 250], [649, 240], 'kernel'],
  ['match', 'trip', [737, 283], [749, 283], 'app'],
];

function clampX(x: number, layers: PacketLayer[], caption?: string) {
  const w = Math.max(
    layers.reduce((a, l) => a + textWidth(typeof l === 'string' ? l : l.text) + 12, 0) + 6,
    caption ? textWidth(caption) + 12 : 0,
  );
  return Math.min(Math.max(x, w / 2 + 6), 954 - w / 2);
}

function PhaseBar({ phase }: { phase: number }) {
  return (
    <Html x={10} y={6} w={940} h={36}>
      <div style={{ display: 'flex', gap: 4, alignItems: 'center', whiteSpace: 'nowrap' }}>
        {PHASES.map((ph, i) => {
          const done = i < phase;
          const now = i === phase;
          return (
            <span
              key={ph}
              style={{
                padding: '2px 8px',
                borderRadius: 999,
                fontSize: 13,
                border: `1.5px solid ${now ? 'var(--c-dns)' : done ? 'var(--c-ok)' : 'var(--line-2)'}`,
                background: now ? 'var(--c-dns)' : 'transparent',
                color: now ? 'var(--bg)' : done ? 'var(--c-ok)' : 'var(--muted)',
              }}
            >
              {done ? '✓ ' : ''}
              {i + 1}. {ph}
            </span>
          );
        })}
      </div>
    </Html>
  );
}

const card = (tone: Tone, on = true): CSSProperties => ({
  border: `${on ? 2 : 1.5}px solid var(--c-${tone})`,
  borderRadius: 12,
  padding: '6px 12px',
  background: 'var(--panel)',
  opacity: on ? 1 : 0.35,
});
const mono: CSSProperties = { fontFamily: 'var(--mono)', fontSize: 11.5 };

function ReqView({ req }: { req: number }) {
  const ul: CSSProperties = { margin: '4px 0 0', paddingLeft: 18 };
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gap: 10 }}>
        <div style={card('dns')}>
          <b>Đề bài:</b> "Ứng dụng gọi xe: tài xế gửi vị trí mỗi 4 giây; khách thấy xe quanh mình và đặt được tài xế gần nhất. Thiết kế phần vị
          trí và ghép chuyến."
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 0.8fr', gap: 10 }}>
          <div style={card('app', req >= 1)}>
            <b>Chức năng</b>
            <ul style={ul}>
              <li>Tài xế cập nhật vị trí mỗi 4 s</li>
              <li>Khách xem xe quanh mình</li>
              <li>Tìm tài xế rảnh gần điểm đón</li>
              <li>Mời lần lượt tới khi có người nhận</li>
              <li>Khách thấy xe chạy trong chuyến</li>
            </ul>
          </div>
          <div style={card('kernel', req >= 2)}>
            <b>Phi chức năng</b>
            <ul style={ul}>
              <li>~125k cập nhật/s lúc cao điểm</li>
              <li>Tìm xe &lt; 100–200 ms</li>
              <li>Vị trí cũ vài giây: chấp nhận</li>
              <li>Không mời trùng một tài xế</li>
              <li>Chịu được điểm nóng trung tâm</li>
            </ul>
          </div>
          <div style={card('muted', req >= 1)}>
            <b>Ngoài phạm vi</b>
            <ul style={ul}>
              <li>Tính giá, surge</li>
              <li>Định tuyến chi tiết</li>
              <li>Thanh toán</li>
            </ul>
          </div>
        </div>
        <div style={{ ...card('ok', req >= 2), fontSize: 14 }}>
          <b>Câu hỏi nên hỏi lại:</b> bao nhiêu tài xế online cùng lúc? cập nhật bao lâu một lần? bán kính tìm mặc định? có cần lưu lịch sử vị trí
          không, bao lâu? một thành phố hay nhiều quốc gia?
        </div>
      </div>
    </Html>
  );
}

function EstView({ n }: { n: number }) {
  const th: CSSProperties = { textAlign: 'left', padding: '4px 8px', color: 'var(--muted)', fontWeight: 400 };
  const td: CSSProperties = { padding: '5px 8px', borderTop: '1px solid var(--line-2)', verticalAlign: 'top' };
  const hi = n === 2 ? [0, 1] : n === 5 ? [2, 3, 4] : [5];
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ ...card('dns'), padding: '6px 10px' }}>
        <div style={{ marginBottom: 4 }}>
          <b>Giả định:</b> 500k tài xế online lúc cao điểm · 4 s/lần · 100 B mỗi cập nhật · 20 triệu lượt tìm/ngày
        </div>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
          <thead>
            <tr>
              <th style={{ ...th, width: 130 }}>Đại lượng</th>
              <th style={{ ...th, width: 230 }}>Phép tính</th>
              <th style={{ ...th, width: 170 }}>Kết quả</th>
              <th style={th}>→ Hệ quả thiết kế</th>
            </tr>
          </thead>
          <tbody>
            {EST_ROWS.map((row, i) => (
              <tr
                key={row.what}
                style={{
                  opacity: i < n ? 1 : 0.15,
                  background: hi.includes(i) && i < n ? 'color-mix(in srgb, var(--c-dns) 14%, transparent)' : undefined,
                }}
              >
                <td style={td}>{row.what}</td>
                <td style={{ ...td, fontFamily: 'var(--mono)', fontSize: 12 }}>{row.calc}</td>
                <td style={{ ...td, fontWeight: 700 }}>{row.val}</td>
                <td style={td}>{row.so}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Html>
  );
}

function ApiView({ hl }: { hl: 'api' | 'data' }) {
  const pre: CSSProperties = { ...mono, whiteSpace: 'pre', lineHeight: 1.5, margin: '4px 0 0' };
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <div style={card('app', hl === 'api')}>
          <b>API</b>
          <div style={pre}>
            {`# tài xế: một WebSocket giữ suốt ca
→ {"t":"loc","lat":10.7769,"lon":106.7009,
   "ts":1733990400,"heading":90,"speed":8}
← {"t":"offer","ride":"ride_88","ttl":15}
→ {"t":"accept","ride":"ride_88"}

# khách: REST
GET  /v1/drivers/nearby?lat=…&lon=…&r=1000
     → [{id, lat, lon}]  (gần đúng, cache 2 s)
POST /v1/rides {pickup:{lat,lon}, dropoff}
     → 202 {ride_id, status:"matching"}`}
          </div>
        </div>
        <div style={card('kernel', hl === 'data')}>
          <b>Dữ liệu</b>
          <div style={pre}>
            {`# Redis (vị trí MỚI NHẤT, ghi đè)
GEOADD drivers:{hcm} 106.7009 10.7769 d07
SET    alive:d07 <ts> EX 30
SET    lock:d07 ride_88 NX EX 20

# Kafka (lịch sử) → S3 / ClickHouse
locations(driver_id, lat, lon, ts)

# SQL (cần ACID)
rides(id, rider_id, driver_id, status,
      pickup, dropoff, created_at)`}
          </div>
          <div style={{ marginTop: 6, fontSize: 14, color: 'var(--muted)' }}>Không có bảng SQL nào bị ghi 125k lần/giây.</div>
        </div>
      </div>
    </Html>
  );
}

function MapView({ s, index, rk }: { s: S; index: Index; rk: RiderKey }) {
  const R = RIDERS[rk];
  const X = (px: number) => MAP_X + px;
  const Y = (py: number) => MAP_Y + py;
  const showGrid = index !== 'quadtree' || !s.showIndex;
  const hotCell = '1,4';
  return (
    <g>
      <defs>
        <clipPath id="prox-map-clip">
          <rect x={MAP_X} y={MAP_Y} width={400} height={400} />
        </clipPath>
      </defs>
      <rect x={MAP_X} y={MAP_Y} width={400} height={400} rx={6} style={{ fill: 'var(--panel)', stroke: 'var(--line-2)' }} />
      <g clipPath="url(#prox-map-clip)">
      {showGrid &&
        Array.from({ length: COLS * ROWS }).map((_, i) => {
          const c = i % COLS;
          const rw = Math.floor(i / COLS);
          const key = `${c},${rw}`;
          const on = s.cells.includes(key);
          const hot = s.hot && key === hotCell;
          return (
            <g key={key}>
              <rect
                x={X(c * CW)}
                y={Y(rw * CH)}
                width={CW}
                height={CH}
                style={{
                  fill: hot ? 'color-mix(in srgb, var(--c-danger) 22%, transparent)' : on ? 'color-mix(in srgb, var(--c-kernel) 18%, transparent)' : 'transparent',
                  stroke: on ? 'var(--c-kernel)' : 'var(--line-2)',
                  strokeWidth: on ? 1.5 : 0.8,
                  strokeDasharray: s.showIndex ? undefined : '3 3',
                }}
              />
              {s.showIndex && (
                <text x={X(c * CW) + 4} y={Y(rw * CH) + 12} className="label mono" fontSize={9.5} style={{ fill: on ? 'var(--c-kernel)' : 'var(--muted)', opacity: on ? 1 : 0.7 }}>
                  {cellName(c, rw)}
                </text>
              )}
            </g>
          );
        })}
      {!showGrid &&
        LEAVES.map((l) => {
          const on = s.leaves.includes(leafKey(l));
          return (
            <rect
              key={leafKey(l)}
              x={X(l.x)}
              y={Y(l.y)}
              width={l.s}
              height={l.s}
              style={{
                fill: on ? 'color-mix(in srgb, var(--c-kernel) 18%, transparent)' : 'transparent',
                stroke: on ? 'var(--c-kernel)' : 'var(--line-2)',
                strokeWidth: on ? 1.5 : 0.8,
              }}
            />
          );
        })}
      {s.radius > 0 && (
        <circle
          cx={X(R.px)}
          cy={Y(R.py)}
          r={s.radius / M_PER_PX}
          style={{ fill: 'color-mix(in srgb, var(--c-dns) 8%, transparent)', stroke: 'var(--c-dns)', strokeWidth: 1.5, strokeDasharray: '5 4' }}
        />
      )}
      {DRIVERS.map((d) => {
        const isMover = d.id === MOVER.id;
        const px = isMover && s.moved ? d.px + 14 : d.px;
        const hit = s.hits.includes(d.id);
        const cand = s.cand.includes(d.id);
        const off = s.offers.find((o) => o.id === d.id);
        const tone: Tone = off ? (off.st === 'nhận' ? 'ok' : 'danger') : hit ? 'ok' : cand ? 'kernel' : 'app';
        return (
          <Mover key={d.id} x={X(px)} y={Y(d.py)}>
            <circle
              r={hit || off ? 5.5 : 4}
              style={{
                fill: `var(--c-${tone})`,
                opacity: s.cand.length && !cand && !hit ? 0.35 : 0.9,
                stroke: isMover && s.moverHl ? 'var(--c-dns)' : 'none',
                strokeWidth: 3,
              }}
            />
          </Mover>
        );
      })}
      {s.hits.map((id, i) => {
        const d = DRIVERS.find((x) => x.id === id)!;
        return (
          <Mover key={'rank' + id} x={X(d.px) + 9} y={Y(d.py) - 6}>
            <text className="label" fontSize={11} fontWeight={700} style={{ fill: 'var(--c-ok)' }}>
              {i + 1}
            </text>
          </Mover>
        );
      })}
      {s.rider && (
        <Mover x={X(R.px)} y={Y(R.py)}>
          <path d="M0,0 L-7,-14 A8,8 0 1 1 7,-14 Z" style={{ fill: 'var(--c-dns)', stroke: 'var(--bg)', strokeWidth: 1.5 }} />
          <circle cx={0} cy={-15} r={3} style={{ fill: 'var(--bg)' }} />
        </Mover>
      )}
      {s.hot && showGrid && (
        <Mover x={X(1 * CW) + 4} y={Y(5 * CH) - 5}>
          <text className="label" fontSize={11} style={{ fill: 'var(--c-danger)' }}>
            ô nóng
          </text>
        </Mover>
      )}
      </g>
    </g>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const rawI = String(inputs.index ?? 'geohash');
  const index: Index = rawI === 'quadtree' || rawI === 'redis' ? rawI : 'geohash';
  const rawR = String(inputs.rider ?? 'center');
  const rk: RiderKey = rawR === 'edge' || rawR === 'outskirt' ? rawR : 'center';
  const on = (n: Node) => s.shown.includes(n);
  const h = (n: Node) => s.hl.includes(n);
  const p = s.pkt;
  const box = (n: Node, title: string, sub: string, tone: Tone, children?: ReactNode) => {
    if (!on(n)) return null;
    const [x, y, w, hh] = G[n];
    return (
      <Box key={n} x={x} y={y} w={w} h={hh} title={title} sub={sub} tone={tone} active={h(n)}>
        {children}
      </Box>
    );
  };
  const lines = (arr: string[], w: number, hh: number) => (
    <Html x={8} y={42} w={w} h={hh}>
      <div style={{ ...mono, fontSize: 11, lineHeight: 1.45 }}>
        {arr.map((t, i) => (
          <div key={i} style={{ whiteSpace: 'nowrap' }}>
            {t}
          </div>
        ))}
      </div>
    </Html>
  );
  const ixTitle = index === 'geohash' ? 'Chỉ mục: lưới geohash' : index === 'quadtree' ? 'Chỉ mục: quadtree' : 'Chỉ mục: Redis GEO';

  return (
    <Stage label="Thiết kế dịch vụ tìm tài xế gần nhất">
      <PhaseBar phase={s.phase} />
      {s.view === 'req' && <ReqView req={s.req} />}
      {s.view === 'est' && <EstView n={s.est} />}
      {s.view === 'api' && <ApiView hl={s.apiHl} />}
      {s.view === 'arch' && (
        <>
          <MapView s={s} index={index} rk={rk} />
          {WIRES.map(([a, b, f, t, tone]) => (on(a) && on(b) ? <Wire key={a + b} from={f} to={t} tone={tone} active={h(a) && h(b)} /> : null))}
          {box('driver', 'App tài xế', '4 s / lần', 'app')}
          {box('gw', 'WS gateway', '×10 · 50k kết nối', 'net')}
          {box('loc', 'Location service', 'stateless · ghi đè vị trí', 'app', s.lines.loc.length ? lines(s.lines.loc, 225, 24) : null)}
          {box('kafka', 'Kafka', 'lịch sử vị trí', 'dns', lines(s.lines.kafka, 102, 62))}
          {box('index', ixTitle, index === 'quadtree' ? 'trong RAM, shard theo thành phố' : 'Redis · shard theo thành phố', 'kernel', lines(s.lines.index, 367, 62))}
          {box('rider', 'App khách', 'đặt xe', 'app')}
          {box('match', 'Matching', 'tìm · ETA · mời', 'app', s.lines.match.length ? lines(s.lines.match, 160, 24) : null)}
          {box('trip', 'Trips DB', 'SQL', 'ok', s.lines.trip.length > 1 ? lines(s.lines.trip.slice(1), 180, 24) : null)}
          {on('rider') && (
            <Html x={432} y={326} w={513} h={132}>
              <div style={{ display: 'grid', gridTemplateColumns: '1.4fr 1fr', gap: 8 }}>
                <MiniTable
                  title={s.tableTitle}
                  tone={s.hits.length ? 'ok' : 'kernel'}
                  head={s.tableTitle === 'Xếp theo ETA' ? ['#', 'tài xế', 'chim bay', 'ETA'] : ['#', 'tài xế', 'ô', 'cách']}
                  rows={s.table.slice(0, 3)}
                  empty={s.cand.length ? `${s.cand.length} ứng viên, chưa lọc` : '(chưa tìm)'}
                />
                <MiniTable
                  title="Lời mời"
                  tone={s.offers.some((o) => o.st === 'nhận') ? 'ok' : s.offers.length ? 'danger' : 'muted'}
                  head={[]}
                  rows={s.offers.map((o) => [o.id, o.st])}
                  empty="(chưa mời)"
                />
              </div>
            </Html>
          )}
          {p && <Packet key={p.key} x={clampX(AT[p.at][0], p.layers, p.caption)} y={AT[p.at][1]} layers={p.layers} caption={p.caption} />}
        </>
      )}
      <Html x={10} y={466} w={940} h={70}>
        <div
          style={{
            borderTop: '1.5px dashed var(--line-2)',
            paddingTop: 6,
            fontSize: 15,
            color: s.status.tone === 'muted' ? 'var(--text)' : `var(--c-${s.status.tone})`,
          }}
        >
          {s.status.text}
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>1. Làm rõ yêu cầu</h2>
      <p>
        "Tìm điểm gần nhất" xuất hiện ở gọi xe, giao đồ ăn, tìm nhà hàng, hẹn hò. Bản gọi xe khó nhất vì điểm <b>di chuyển liên tục</b>. Chốt:
      </p>
      <ul>
        <li>
          <b>Chức năng</b>: cập nhật vị trí mỗi 4 s, xem xe quanh đây, tìm tài xế rảnh gần điểm đón, mời lần lượt.
        </li>
        <li>
          <b>Phi chức năng</b>: ~125k ghi/s, tìm &lt; 200 ms, vị trí cũ vài giây chấp nhận được, không mời trùng tài xế, chịu điểm nóng.
        </li>
        <li>
          <b>Ngoài phạm vi</b>: giá, định tuyến, thanh toán.
        </li>
      </ul>

      <h2>2. Ước lượng</h2>
      <table>
        <thead>
          <tr>
            <th>Đại lượng</th>
            <th>Phép tính</th>
            <th>Kết quả</th>
          </tr>
        </thead>
        <tbody>
          {EST_ROWS.map((r) => (
            <tr key={r.what}>
              <td>{r.what}</td>
              <td>
                <code>{r.calc}</code>
              </td>
              <td>{r.val}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        Hai kết luận định hình kiến trúc: hệ thống <b>ghi nhiều hơn đọc</b> (~{Math.round(E.ratio)} lần), và dữ liệu nóng (vị trí mới nhất){' '}
        <b>rất nhỏ</b>. Vậy: giữ trong RAM, ghi đè, không ghi SQL mỗi cập nhật.
      </p>

      <h2>3. API và dữ liệu</h2>
      <pre>
        <code>{`WS (tài xế):  → loc{lat, lon, ts}  ← offer{ride, ttl}  → accept/decline
GET  /v1/drivers/nearby?lat&lon&r   (gần đúng, cache 2 s)
POST /v1/rides {pickup, dropoff} → 202 {ride_id, status: "matching"}

Redis:  GEOADD drivers:{city} lon lat id   ·  alive:{id} EX 30  ·  lock:{id} NX EX 20
Kafka:  locations(driver_id, lat, lon, ts) → kho lạnh
SQL:    rides(id, rider_id, driver_id, status, …)`}</code>
      </pre>

      <h2>4. Kiến trúc</h2>
      <p>
        App tài xế ↔ <a href="#/lesson/websocket">WebSocket</a> gateway (giữ kết nối) → location service (stateless: lọc cập nhật thừa, ghi đè
        vị trí vào chỉ mục, đẩy lịch sử vào <a href="#/lesson/kafka">Kafka</a>, đẩy vị trí cho khách nếu đang chở) → chỉ mục vị trí (Redis GEO /
        lưới geohash / quadtree, shard theo thành phố). App khách → matching service (tìm ứng viên, xếp ETA, khoá và mời qua WebSocket) → trips
        DB.
      </p>

      <h2>5. Đi sâu: chỉ mục không gian</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Lưới geohash</th>
            <th>Quadtree</th>
            <th>Redis GEO</th>
            <th>S2 / H3</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Ô</td>
            <td>Cố định theo độ dài chuỗi</td>
            <td>Tự chia theo mật độ</td>
            <td>Geohash 52 bit trong sorted set</td>
            <td>Ô cầu (S2) / lục giác (H3), nhiều cấp</td>
          </tr>
          <tr>
            <td>Ghi</td>
            <td>O(1): đổi set</td>
            <td>Tách/gộp nút, khó đồng thời</td>
            <td>O(log N), một lệnh</td>
            <td>O(1) theo id ô</td>
          </tr>
          <tr>
            <td>Mật độ không đều</td>
            <td>Kém: ô trung tâm quá đầy</td>
            <td>Tốt</td>
            <td>Kém như geohash</td>
            <td>Tốt (chọn cấp)</td>
          </tr>
          <tr>
            <td>Shard / lưu KV</td>
            <td>Dễ (khoá = chuỗi)</td>
            <td>Khó</td>
            <td>Theo key (thành phố)</td>
            <td>Dễ (id 64 bit)</td>
          </tr>
          <tr>
            <td>Dùng khi</td>
            <td>Đơn giản, đủ tốt</td>
            <td>Điểm ít di chuyển (nhà hàng)</td>
            <td>Muốn có ngay, quy mô vừa</td>
            <td>Quy mô lớn (Google, Uber)</td>
          </tr>
        </tbody>
      </table>
      <p>
        Quy tắc chọn độ phân giải geohash: cạnh nhỏ nhất của ô ≥ bán kính tìm, thì ô của mình + 8 ô quanh luôn phủ trọn vòng tròn. Ô 6 ký tự ở
        TP.HCM ~1.2 × 0.6 km nên hợp với bán kính ≤ 600 m; bán kính lớn hơn thì dùng 5 ký tự hoặc xét nhiều vòng ô.
      </p>

      <h2>6. Đi sâu: ghép chuyến</h2>
      <ul>
        <li>
          <b>ETA thay vì chim bay</b>: lấy top-N theo khoảng cách rồi xếp lại bằng dịch vụ định tuyến; sông, đường một chiều, cầu vượt làm thứ tự
          thay đổi.
        </li>
        <li>
          <b>Khoá tài xế</b> trước khi mời (<code>SET NX EX</code>) để hai matching worker không mời cùng người (bài{' '}
          <a href="#/lesson/distributed-lock">Distributed lock</a>). Khoá có TTL nên worker chết cũng không giữ tài xế mãi.
        </li>
        <li>
          <b>Mời tuần tự có timeout</b> (đơn giản, công bằng) hay <b>mời song song</b> nhiều người, ai nhận trước được (nhanh hơn nhưng nhiều người
          bấm nhận rồi bị huỷ, trải nghiệm tệ).
        </li>
      </ul>

      <h2>7. Đánh đổi và điểm nóng</h2>
      <ul>
        <li>
          <b>Độ tươi vs tải ghi</b>: 4 s là cân bằng thường gặp; tần suất thích ứng theo tốc độ cắt được nhiều cập nhật.
        </li>
        <li>
          <b>Bền vững</b>: Redis có thể mất vài giây dữ liệu khi failover; chấp nhận được vì 4 s sau mọi tài xế đã gửi lại.
        </li>
        <li>
          <b>Điểm nóng</b>: shard theo thành phố rồi theo tiền tố geohash; ô động (quadtree, S2/H3) cho khu đông; replica cho "xe quanh đây" (bài{' '}
          <a href="#/lesson/sharding">Sharding</a>, <a href="#/lesson/consistent-hashing">Consistent hashing</a>).
        </li>
      </ul>

      <h2>Đơn giản hoá trong mô phỏng</h2>
      <ul>
        <li>{DRIVERS.length} tài xế giả lập trên vùng ~4.8 × 4.9 km; geohash của các ô là thật, tính từ toạ độ.</li>
        <li>Khoảng cách tính theo xấp xỉ mặt phẳng (equirectangular), đủ chính xác dưới vài chục km; ETA là số giả lập có cộng phạt quay đầu.</li>
        <li>Chế độ Redis GEO vẽ cùng lưới 6 ký tự; Redis thật tự chọn độ chính xác theo bán kính.</li>
        <li>Không mô phỏng trạng thái rảnh/bận của từng tài xế khi tìm (giả sử mọi tài xế trên bản đồ đều rảnh).</li>
      </ul>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"Chỉ cần xét ô của khách."</b> Khách sát ranh giới thì tài xế gần nhất nằm ô bên cạnh: luôn xét ô lân cận.
        </li>
        <li>
          <b>"Lưu vị trí vào PostgreSQL + PostGIS là xong."</b> Rất tốt cho điểm ít đổi (nhà hàng); với 125k cập nhật/giây thì WAL, index và
          replica không theo kịp.
        </li>
        <li>
          <b>"Gần nhất theo chim bay là tốt nhất."</b> Cần ETA theo đường thật.
        </li>
        <li>
          <b>"Ghi lịch sử đồng bộ cho chắc."</b> Lịch sử không nằm trên đường nóng; Kafka bất đồng bộ là đủ.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Redis GEO trên máy local
redis-cli GEOADD drivers:{hcm} 106.7009 10.7769 d07 106.6950 10.7800 d12
redis-cli GEOSEARCH drivers:{hcm} FROMLONLAT 106.6980 10.7760 BYRADIUS 500 m ASC WITHDIST COUNT 5
redis-cli GEOHASH drivers:{hcm} d07          # chuỗi geohash 11 ký tự
redis-cli ZSCORE drivers:{hcm} d07           # score = geohash 52 bit

# Python: pip install pygeohash h3
python -c "import pygeohash as g; print(g.encode(10.7769, 106.7009, 6))"`}</code>
      </pre>
      <p>
        Bài liên quan: <a href="#/lesson/redis-cache">Redis</a>, <a href="#/lesson/websocket">WebSocket</a>, <a href="#/lesson/chat-realtime">Chat
        realtime</a>, <a href="#/lesson/news-feed">News feed</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'proximity-service',
  section: 'design',
  level: 'Senior',
  order: 768,
  title: 'System design: tìm tài xế gần nhất',
  short: 'Tìm vị trí gần nhất',
  summary: 'Cập nhật vị trí liên tục và tìm điểm gần nhất bằng geohash/quadtree, chia vùng và xử lý điểm nóng.',
  code: [
    { name: 'estimate', lang: 'go', source: '', variants: EST, caption: 'Ước lượng QPS ghi/đọc, bộ nhớ' },
    { name: 'geo', lang: 'go', source: '', variants: GEO, caption: 'Geohash, tìm lân cận, quadtree' },
    { name: 'location', lang: 'go', source: '', variants: LOC, caption: 'Location service và matching' },
  ],
  inputs: [
    {
      key: 'index',
      label: 'Chỉ mục không gian',
      type: 'select',
      options: [
        { value: 'geohash', label: 'Lưới geohash (6 ký tự)' },
        { value: 'quadtree', label: 'Quadtree (≤ 4 tài xế/lá)' },
        { value: 'redis', label: 'Redis GEO (GEOADD/GEOSEARCH)' },
      ],
    },
    {
      key: 'rider',
      label: 'Vị trí khách',
      type: 'select',
      options: [
        { value: 'center', label: 'Trung tâm (đông tài xế)' },
        { value: 'edge', label: 'Sát góc ô geohash' },
        { value: 'outskirt', label: 'Ngoại thành (thưa)' },
      ],
    },
  ],
  defaults: { index: 'geohash', rider: 'center' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Tài xế / service' },
    { tone: 'kernel', label: 'Chỉ mục / ô đang xét / ứng viên' },
    { tone: 'dns', label: 'Khách, vòng tìm / Kafka' },
    { tone: 'net', label: 'WebSocket gateway' },
    { tone: 'ok', label: 'Trong bán kính / nhận chuyến' },
    { tone: 'danger', label: 'Ô nóng / không trả lời' },
  ],
};

export default lesson;
