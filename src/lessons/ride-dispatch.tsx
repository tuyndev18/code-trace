import type { CSSProperties, ReactNode } from 'react';
import type { CodeFile, InputValues, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, MiniTable, Packet, Pill, Stage, Wire, textWidth, type PacketLayer } from '../viz/primitives';

/* ================= Số liệu (tính thật) ================= */

const E = (() => {
  const drivers = 3_000_000; // tài xế online lúc đỉnh, nhiều nước
  const every = 3; // giây giữa hai lần gửi vị trí
  const ups = drivers / every;
  const wireB = 200; // byte/cập nhật trên dây (TLS + khung + protobuf)
  const ingressGbps = (ups * wireB * 8) / 1e9;
  const payloadB = 50; // protobuf trong Kafka
  const kafkaMBs = (ups * payloadB) / 1e6;
  const kafkaRepl = 3;
  const crossAzMBs = kafkaMBs * 2; // 2 bản sao ở AZ khác
  const idxB = 120; // byte/tài xế trong index (id, toạ độ, cell, trạng thái, ts, con trỏ)
  const idxMB = (drivers * idxB) / 1e6;
  const replicas = 3;
  const historyTBday = (ups * payloadB * 86_400) / 1e12;
  const ridesDay = 20_000_000;
  const rideAvg = ridesDay / 86_400;
  const ridePeak = rideAvg * 5;
  const cands = 15;
  const etaPairs = ridePeak * cands;
  const pgUpdates = 30_000; // UPDATE/s một Postgres primary chịu được (có GiST)
  const pgWalMBs = (ups * 300) / 1e6;
  const connsPerGw = 100_000;
  const gws = Math.ceil(drivers / connsPerGw);
  const shardCap = 250_000; // cập nhật/s một shard in-memory
  const shards = 10;
  const perShard = ups / shards;
  const matrixPerNode = 120; // lời gọi one-to-many 15×1 mỗi node mỗi giây
  const etaNodes = Math.ceil(ridePeak / matrixPerNode);
  // chi phí tháng (USD, giá on-demand xấp xỉ)
  const h = 730;
  const costGw = gws * 0.27 * h;
  const costKafka = 12 * 0.6 * h;
  const costGeo = shards * replicas * 0.13 * h;
  const costEta = etaNodes * 0.54 * h;
  const costDispatch = 10 * 0.17 * h;
  const crossAzGBmonth = (crossAzMBs * 86_400 * 30) / 1e3;
  const costCrossAz = crossAzGBmonth * 0.01;
  const costTotal = costGw + costKafka + costGeo + costEta + costDispatch + costCrossAz;
  const perRide = costTotal / (ridesDay * 30);
  return {
    drivers, every, ups, wireB, ingressGbps, payloadB, kafkaMBs, kafkaRepl, crossAzMBs, idxB, idxMB, replicas, historyTBday, ridesDay, rideAvg,
    ridePeak, cands, etaPairs, pgUpdates, pgWalMBs, connsPerGw, gws, shardCap, shards, perShard, matrixPerNode, etaNodes, costGw, costKafka,
    costGeo, costEta, costDispatch, crossAzGBmonth, costCrossAz, costTotal, perRide,
  };
})();

const fmt = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const k = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(n % 1e6 ? 1 : 0)} triệu` : n >= 1e3 ? `${fmt(n / 1e3)}k` : fmt(n));
const usd = (n: number) => `$${fmt(n)}`;

/* ================= Code hiển thị ================= */

const DISPATCH: CodeFile['variants'] = {
  go: {
    file: 'dispatch.go',
    source: `// dispatch.go: nhận vị trí, tìm ứng viên theo H3, xếp theo ETA, mời có khoá (uber/h3-go, go-redis; rút gọn)
// Mỗi shard giữ các cell H3 được giao (consistent hashing theo cell cha res 5)
func (s *Shard) OnLocation(u LocUpdate) { «ingest»
	d := s.drivers[u.DriverID]
	if d != nil && u.GPSTime <= d.GPSTime { «stale»
		return // gói đến muộn hoặc trùng: bỏ, dùng giờ GPS chứ không dùng đồng hồ máy «stale»
	}
	cell, _ := h3.LatLngToCell(h3.NewLatLng(u.Lat, u.Lng), 8) // ~0,74 km² mỗi cell «cell»
	if d != nil && d.Cell != cell {
		delete(s.cells[d.Cell], u.DriverID) // tài xế sang cell khác «cell»
	}
	s.cells.add(cell, u.DriverID)
	s.drivers[u.DriverID] = &Driver{Loc: u, Cell: cell, GPSTime: u.GPSTime, SeenAt: time.Now()} «ingest»
}

func (d *Dispatcher) Candidates(ctx context.Context, p h3.LatLng) []Driver { «search»
	origin, _ := h3.LatLngToCell(p, 8)
	for k := 1; k <= 4; k++ { // nới vòng: 7 → 19 → 37 → 61 cell «search»
		ring, _ := origin.GridDisk(k)
		ds := d.index.Available(ctx, ring, 15*time.Second) // bỏ tài xế im lặng > 15 s «search,stale»
		if len(ds) >= minCands || k == 4 { «search»
			return ds
		}
	}
	return nil
}

func (d *Dispatcher) Dispatch(ctx context.Context, ride Ride) error {
	cands := d.Candidates(ctx, ride.Pickup)
	etas, _ := d.routing.Matrix(ctx, locs(cands), ride.Pickup) // 1 lời gọi one-to-many «rank»
	sortByETA(cands, etas) // ETA theo đường thật + kẹt xe, không theo đường chim bay «rank»
	for _, c := range top(cands, 5) {
		ok, _ := d.rdb.SetNX(ctx, "lock:driver:"+c.ID, ride.ID, 15*time.Second).Result() // lease 15 s «lock»
		if !ok {
			continue // tài xế đang được mời cho cuốc khác «lock»
		}
		if d.offer(ctx, c, ride, 10*time.Second) == Accepted { // chờ tối đa 10 s «offer»
			return d.trips.Assign(ctx, ride.ID, c.ID) // CAS trong DB, xem trips.sql «offer»
		}
		d.unlock(ctx, c.ID, ride.ID) // Lua: chỉ xoá nếu value = ride.ID «release»
	}
	return ErrNoDriver
}
`,
  },
  node: {
    file: 'dispatch.ts',
    source: `// dispatch.ts: nhận vị trí, tìm ứng viên theo H3, xếp theo ETA, mời có khoá (h3-js, ioredis; rút gọn)
import { latLngToCell, gridDisk } from 'h3-js';

// Mỗi shard giữ các cell H3 được giao (consistent hashing theo cell cha res 5)
export function onLocation(s: Shard, u: LocUpdate) { «ingest»
  const d = s.drivers.get(u.driverId);
  if (d && u.gpsTime <= d.gpsTime) «stale»
    return; // gói đến muộn hoặc trùng: bỏ, dùng giờ GPS chứ không dùng đồng hồ máy «stale»
  const cell = latLngToCell(u.lat, u.lng, 8); // ~0,74 km² mỗi cell «cell»
  if (d && d.cell !== cell) s.cells.get(d.cell)?.delete(u.driverId); // tài xế sang cell khác «cell»
  s.cellSet(cell).add(u.driverId);
  s.drivers.set(u.driverId, { ...u, cell, seenAt: Date.now() }); «ingest»
}

export async function candidates(p: LatLng): Promise<Driver[]> { «search»
  const origin = latLngToCell(p.lat, p.lng, 8);
  for (let k = 1; k <= 4; k++) { // nới vòng: 7 → 19 → 37 → 61 cell «search»
    const ds = await index.available(gridDisk(origin, k), 15_000); // bỏ tài xế im lặng > 15 s «search,stale»
    if (ds.length >= MIN_CANDS || k === 4) return ds; «search»
  }
  return [];
}

export async function dispatch(ride: Ride) {
  const cands = await candidates(ride.pickup);
  const etas = await routing.matrix(cands.map((c) => c.loc), ride.pickup); // 1 lời gọi one-to-many «rank»
  sortByEta(cands, etas); // ETA theo đường thật + kẹt xe, không theo đường chim bay «rank»
  for (const c of cands.slice(0, 5)) {
    const ok = await redis.set(\`lock:driver:\${c.id}\`, ride.id, 'PX', 15_000, 'NX'); // lease 15 s «lock»
    if (!ok) continue; // tài xế đang được mời cho cuốc khác «lock»
    if ((await offer(c, ride, 10_000)) === 'ACCEPTED') // chờ tối đa 10 s «offer»
      return trips.assign(ride.id, c.id); // CAS trong DB, xem trips.sql «offer»
    await unlock(c.id, ride.id); // Lua: chỉ xoá nếu value = ride.id «release»
  }
  throw new Error('no driver');
}
`,
  },
  java: {
    file: 'DispatchService.java',
    source: `// DispatchService.java: nhận vị trí, tìm ứng viên theo H3, xếp theo ETA, mời có khoá (h3-java, Spring Data Redis)
@Service
public class DispatchService {
  // Mỗi shard giữ các cell H3 được giao (consistent hashing theo cell cha res 5)
  public void onLocation(Shard s, LocUpdate u) { «ingest»
    Driver d = s.drivers().get(u.driverId());
    if (d != null && u.gpsTime() <= d.gpsTime()) «stale»
      return; // gói đến muộn hoặc trùng: bỏ, dùng giờ GPS chứ không dùng đồng hồ máy «stale»
    long cell = h3.latLngToCell(u.lat(), u.lng(), 8); // ~0,74 km² mỗi cell «cell»
    if (d != null && d.cell() != cell) s.cells().remove(d.cell(), u.driverId()); // tài xế sang cell khác «cell»
    s.cells().add(cell, u.driverId());
    s.drivers().put(u.driverId(), new Driver(u, cell, Instant.now())); «ingest»
  }

  List<Driver> candidates(LatLng p) { «search»
    long origin = h3.latLngToCell(p.lat(), p.lng(), 8);
    for (int k = 1; k <= 4; k++) { // nới vòng: 7 → 19 → 37 → 61 cell «search»
      List<Driver> ds = index.available(h3.gridDisk(origin, k), Duration.ofSeconds(15)); // bỏ tài xế im lặng > 15 s «search,stale»
      if (ds.size() >= MIN_CANDS || k == 4) return ds; «search»
    }
    return List.of();
  }

  public Trip dispatch(Ride ride) {
    List<Driver> cands = candidates(ride.pickup());
    double[] etas = routing.matrix(locs(cands), ride.pickup()); // 1 lời gọi one-to-many «rank»
    sortByEta(cands, etas); // ETA theo đường thật + kẹt xe, không theo đường chim bay «rank»
    for (Driver c : cands.subList(0, Math.min(5, cands.size()))) {
      Boolean ok = redis.opsForValue().setIfAbsent("lock:driver:" + c.id(), ride.id(), Duration.ofSeconds(15)); // lease «lock»
      if (!Boolean.TRUE.equals(ok)) continue; // tài xế đang được mời cho cuốc khác «lock»
      if (offer(c, ride, Duration.ofSeconds(10)) == Answer.ACCEPTED) // chờ tối đa 10 s «offer»
        return trips.assign(ride.id(), c.id()); // CAS trong DB, xem trips.sql «offer»
      unlock(c.id(), ride.id()); // Lua: chỉ xoá nếu value = ride.id «release»
    }
    throw new NoDriverException();
  }
}
`,
  },
  csharp: {
    file: 'Dispatch.cs',
    source: `// Dispatch.cs: nhận vị trí, tìm ứng viên theo H3, xếp theo ETA, mời có khoá (pocketken.H3, StackExchange.Redis)
public class Dispatch(IDatabase redis, GeoIndex index, Routing routing, Trips trips)
{
    // Mỗi shard giữ các cell H3 được giao (consistent hashing theo cell cha res 5)
    public static void OnLocation(Shard s, LocUpdate u) «ingest»
    {
        s.Drivers.TryGetValue(u.DriverId, out var d);
        if (d is not null && u.GpsTime <= d.GpsTime) «stale»
            return; // gói đến muộn hoặc trùng: bỏ, dùng giờ GPS chứ không dùng đồng hồ máy «stale»
        var cell = H3Index.FromLatLng(new LatLng(u.Lat, u.Lng), 8); // ~0,74 km² mỗi cell «cell»
        if (d is not null && d.Cell != cell) s.Cells[d.Cell].Remove(u.DriverId); // tài xế sang cell khác «cell»
        s.CellSet(cell).Add(u.DriverId);
        s.Drivers[u.DriverId] = new Driver(u, cell, DateTime.UtcNow); «ingest»
    }

    async Task<List<Driver>> CandidatesAsync(LatLng p) «search»
    {
        var origin = H3Index.FromLatLng(p, 8);
        for (var k = 1; k <= 4; k++) { // nới vòng: 7 → 19 → 37 → 61 cell «search»
            var ds = await index.AvailableAsync(origin.GridDiskDistances(k), TimeSpan.FromSeconds(15)); // bỏ tài xế im lặng > 15 s «search,stale»
            if (ds.Count >= MinCands || k == 4) return ds; «search»
        }
        return [];
    }

    public async Task<Trip> DispatchAsync(Ride ride)
    {
        var cands = await CandidatesAsync(ride.Pickup);
        var etas = await routing.MatrixAsync(cands.Select(c => c.Loc), ride.Pickup); // 1 lời gọi one-to-many «rank»
        SortByEta(cands, etas); // ETA theo đường thật + kẹt xe, không theo đường chim bay «rank»
        foreach (var c in cands.Take(5)) {
            var ok = await redis.StringSetAsync($"lock:driver:{c.Id}", ride.Id, TimeSpan.FromSeconds(15), When.NotExists); // lease «lock»
            if (!ok) continue; // tài xế đang được mời cho cuốc khác «lock»
            if (await OfferAsync(c, ride, TimeSpan.FromSeconds(10)) == Answer.Accepted) // chờ tối đa 10 s «offer»
                return await trips.AssignAsync(ride.Id, c.Id); // CAS trong DB, xem trips.sql «offer»
            await UnlockAsync(c.Id, ride.Id); // Lua: chỉ xoá nếu value = ride.Id «release»
        }
        throw new NoDriverException();
    }
}
`,
  },
  rust: {
    file: 'dispatch.rs',
    source: `// dispatch.rs: nhận vị trí, tìm ứng viên theo H3, xếp theo ETA, mời có khoá (h3o, redis-rs; rút gọn)
// Mỗi shard giữ các cell H3 được giao (consistent hashing theo cell cha res 5)
pub fn on_location(s: &mut Shard, u: LocUpdate) { «ingest»
    if let Some(d) = s.drivers.get(&u.driver_id) {
        if u.gps_time <= d.gps_time { «stale»
            return; // gói đến muộn hoặc trùng: bỏ, dùng giờ GPS chứ không dùng đồng hồ máy «stale»
        }
    }
    let cell = LatLng::new(u.lat, u.lng).unwrap().to_cell(Resolution::Eight); // ~0,74 km² mỗi cell «cell»
    if let Some(old) = s.drivers.get(&u.driver_id).map(|d| d.cell).filter(|c| *c != cell) {
        s.cells.remove(old, u.driver_id); // tài xế sang cell khác «cell»
    }
    s.cells.add(cell, u.driver_id);
    s.drivers.insert(u.driver_id, Driver::new(u, cell, Instant::now())); «ingest»
}

async fn candidates(idx: &GeoIndex, p: LatLng) -> Vec<Driver> { «search»
    let origin = p.to_cell(Resolution::Eight);
    for k in 1..=4 { // nới vòng: 7 → 19 → 37 → 61 cell «search»
        let ds = idx.available(origin.grid_disk::<Vec<_>>(k), Duration::from_secs(15)).await; // bỏ tài xế im lặng > 15 s «search,stale»
        if ds.len() >= MIN_CANDS || k == 4 { return ds; } «search»
    }
    vec![]
}

pub async fn dispatch(ctx: &Ctx, ride: &Ride) -> Result<Trip, DispatchErr> {
    let mut cands = candidates(&ctx.index, ride.pickup).await;
    let etas = ctx.routing.matrix(&cands, ride.pickup).await?; // 1 lời gọi one-to-many «rank»
    sort_by_eta(&mut cands, &etas); // ETA theo đường thật + kẹt xe, không theo đường chim bay «rank»
    let mut r = ctx.redis.clone();
    for c in cands.iter().take(5) {
        let ok: Option<String> = redis::cmd("SET").arg(format!("lock:driver:{}", c.id)).arg(&ride.id) «lock»
            .arg("NX").arg("PX").arg(15_000).query_async(&mut r).await?; // lease 15 s «lock»
        if ok.is_none() { continue; } // tài xế đang được mời cho cuốc khác «lock»
        if offer(ctx, c, ride, Duration::from_secs(10)).await == Answer::Accepted { // chờ tối đa 10 s «offer»
            return ctx.trips.assign(&ride.id, c.id).await; // CAS trong DB, xem trips.sql «offer»
        }
        unlock(&mut r, c.id, &ride.id).await?; // Lua: chỉ xoá nếu value = ride.id «release»
    }
    Err(DispatchErr::NoDriver)
}
`,
  },
};

const SQL = `-- trips.sql: cuốc xe và chốt chặn chống gán trùng (PostgreSQL 15)
CREATE TABLE trips (
  id         bigint PRIMARY KEY,
  rider_id   bigint NOT NULL,
  driver_id  bigint,
  status     text   NOT NULL,   -- REQUESTED | OFFERING | ACCEPTED | ON_TRIP | DONE | CANCELLED
  pickup     point  NOT NULL,
  city       text   NOT NULL,
  version    int    NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Một tài xế chỉ có tối đa MỘT cuốc đang chạy: lưới an toàn nếu khoá Redis hỏng
CREATE UNIQUE INDEX one_active_trip_per_driver
  ON trips (driver_id) WHERE status IN ('ACCEPTED', 'ON_TRIP');

-- Chấp nhận: compare-and-set, chỉ khi cuốc vẫn đang chờ tài xế
UPDATE trips SET driver_id = $1, status = 'ACCEPTED', version = version + 1
WHERE id = $2 AND status = 'OFFERING';
-- 0 dòng: khách đã huỷ hoặc cuốc đã có tài xế
-- lỗi unique_violation: tài xế này đã có cuốc khác → báo tài xế "cuốc đã hết"

-- Kiến trúc ngây thơ (đừng làm ở 1 triệu cập nhật/giây):
UPDATE drivers SET geom = ST_MakePoint($2, $3), updated_at = now() WHERE id = $1;
SELECT id FROM drivers
WHERE status = 'IDLE' AND ST_DWithin(geom::geography, ST_MakePoint($1, $2)::geography, 2000)
ORDER BY geom <-> ST_MakePoint($1, $2) LIMIT 10;   -- đường chim bay!

-- Surge: cung/cầu theo cell trong 5 phút (bản batch để đối chiếu với Flink)
SELECT cell,
       count(*) FILTER (WHERE kind = 'request')                AS demand,
       count(DISTINCT driver_id) FILTER (WHERE kind = 'idle')  AS supply
FROM dispatch_events
WHERE at > now() - interval '5 minutes'
GROUP BY cell;
`;

const CAP = `# capacity.txt: ước lượng (số được tính trong code bài học)
tài xế online lúc đỉnh ........ ${fmt(E.drivers)}, gửi vị trí mỗi ${E.every} s
cập nhật vị trí ............... ${fmt(E.ups)}/s
  trên dây ${E.wireB} B/cập nhật ...... ~${E.ingressGbps.toFixed(1)} Gbps vào
  Kafka ${E.payloadB} B (protobuf) ...... ${fmt(E.kafkaMBs)} MB/s × ${E.kafkaRepl} bản sao
  lịch sử thô ................. ${E.historyTBday.toFixed(1)} TB/ngày → chỉ giữ điểm trong cuốc

index trong RAM ${E.idxB} B/tài xế .. ${fmt(E.idxMB)} MB (× ${E.replicas} bản = ${fmt(E.idxMB * E.replicas)} MB)
  → nhỏ: vấn đề là TỐC ĐỘ GHI, không phải dung lượng
shard theo cell ............... ${E.shards} shard × ${fmt(E.perShard)} cập nhật/s (chịu ${fmt(E.shardCap)})
gateway (${k(E.connsPerGw)} kết nối/node) .... ${E.gws} node

cuốc/ngày ..................... ${fmt(E.ridesDay)} → TB ${fmt(E.rideAvg)}/s, đỉnh ×5 = ${fmt(E.ridePeak)}/s
ứng viên/cuốc ................. ${E.cands} → ${fmt(E.etaPairs)} cặp ETA/s
routing (${E.matrixPerNode} matrix/s/node) .... ${E.etaNodes} node

Postgres ngây thơ ............. ${fmt(E.ups)} UPDATE/s vs ~${fmt(E.pgUpdates)}/s, WAL ${fmt(E.pgWalMBs)} MB/s

# Redis GEO (cách "một key mỗi thành phố")
GEOADD drivers:hcm 106.70 10.77 d:42
GEOSEARCH drivers:hcm FROMLONLAT 106.70 10.77 BYRADIUS 2 km ASC COUNT 20

# config.yaml (rút gọn)
geo:      { h3_res: 8, shard_by: h3_res5_parent, replicas: 3, stale_after: 15s }
search:   { min_candidates: 3, max_k_ring: 4, top_for_eta: 15 }
offer:    { timeout: 10s, lock_ttl: 15s, strategy: sequential }
surge:    { window: 5m, cap: 3.0, smooth: 0.5 }
`;

const lineOf = (src: string, needle: string) => {
  const i = src.split('\n').findIndex((l) => l.includes(needle));
  if (i < 0) throw new Error(`không thấy "${needle}"`);
  return i + 1;
};
const sq = (a: string, b?: string) => `trips.sql:${lineOf(SQL, a)}${b ? `-${lineOf(SQL, b)}` : ''}`;
const cp = (a: string, b?: string) => `capacity.txt:${lineOf(CAP, a)}${b ? `-${lineOf(CAP, b)}` : ''}`;

const EST_ROWS = [
  { what: 'Vị trí', calc: `${k(E.drivers)} / ${E.every} s`, val: `${fmt(E.ups)}/s`, so: 'Không DB nào UPDATE nổi: giữ trong RAM' },
  { what: 'Băng thông', calc: `${k(E.ups)} × ${E.wireB} B`, val: `~${E.ingressGbps.toFixed(1)} Gbps vào`, so: `${E.gws} gateway giữ ${k(E.drivers)} kết nối` },
  { what: 'RAM index', calc: `${k(E.drivers)} × ${E.idxB} B`, val: `${fmt(E.idxMB)} MB`, so: 'Vừa một máy, nhưng ghi thì không: chia shard' },
  { what: 'Lịch sử', calc: `${k(E.ups)} × ${E.payloadB} B × 86.400`, val: `${E.historyTBday.toFixed(1)} TB/ngày`, so: 'Không lưu hết: chỉ điểm trong cuốc, nén' },
  { what: 'Cuốc xe', calc: `${k(E.ridesDay)}/ngày × 5 đỉnh`, val: `${fmt(E.ridePeak)}/s`, so: 'Nhỏ so với vị trí: đọc ít, ghi nhiều' },
  { what: 'ETA', calc: `${fmt(E.ridePeak)} × ${E.cands} ứng viên`, val: `${fmt(E.etaPairs)} cặp/s`, so: `Gọi matrix theo lô: ${E.etaNodes} node routing` },
];

/* ================= Lưới H3 (mô phỏng phẳng, hex đầu nhọn) ================= */

const HEX = 27;
const HX0 = 225;
const HY0 = 268;
const hexXY = (q: number, r: number): [number, number] => [HX0 + HEX * Math.sqrt(3) * (q + r / 2), HY0 + HEX * 1.5 * r];
const hexDist = (q: number, r: number) => (Math.abs(q) + Math.abs(r) + Math.abs(q + r)) / 2;
const CELLS: [number, number][] = [];
for (let q = -3; q <= 3; q++) for (let r = -3; r <= 3; r++) if (hexDist(q, r) <= 3) CELLS.push([q, r]);
const hexPath = (cx: number, cy: number, sz: number) =>
  Array.from({ length: 6 }, (_, i) => {
    const a = (Math.PI / 180) * (60 * i - 30);
    return `${i ? 'L' : 'M'}${(cx + sz * Math.cos(a)).toFixed(1)},${(cy + sz * Math.sin(a)).toFixed(1)}`;
  }).join(' ') + ' Z';

type DState = 'idle' | 'stale' | 'busy';
interface Drv {
  id: string;
  q: number;
  r: number;
  st: DState;
  km: number;
  eta: number;
  note: string;
}
const DRV: Drv[] = [
  { id: 'D1', q: 1, r: -1, st: 'idle', km: 0.8, eta: 9, note: 'bên kia sông' },
  { id: 'D2', q: -1, r: 2, st: 'idle', km: 1.6, eta: 4, note: '' },
  { id: 'D3', q: -2, r: 1, st: 'idle', km: 1.6, eta: 5, note: '' },
  { id: 'D4', q: -1, r: 0, st: 'stale', km: 0.8, eta: 3, note: 'im lặng 40 s' },
  { id: 'D5', q: 0, r: 1, st: 'busy', km: 0.8, eta: 3, note: 'đang chở khách' },
  { id: 'D6', q: -3, r: 2, st: 'idle', km: 2.4, eta: 8, note: '' },
  { id: 'D7', q: 2, r: -2, st: 'idle', km: 1.6, eta: 11, note: 'bên kia sông' },
];
const RANKED = DRV.filter((d) => d.st === 'idle' && hexDist(d.q, d.r) <= 2).sort((a, b) => a.eta - b.eta);

/* Surge: cầu/cung theo cell */
function surgeOf(q: number, r: number, rain: boolean) {
  const dist = hexDist(q, r);
  const base = [2.2, 1.6, 1.15, 0.8][dist] ?? 0.8; // trung tâm đông khách hơn
  const tilt = q - r > 2 ? 0.7 : 1; // phía bên kia sông ít khách
  const ratio = base * tilt * (rain ? 2.4 : 1);
  return Math.min(3, Math.max(1, 1 + 0.5 * (ratio - 1)));
}

/* ================= Mô hình ================= */

type Idx = 'h3' | 'redis';
type Offer = 'seq' | 'parallel' | 'batch';
type Incident = 'none' | 'shard' | 'stale' | 'region';
type N = 'drivers' | 'riders' | 'gw' | 'kafka' | 'api' | 'geo' | 'dispatch' | 'eta' | 'surge' | 'trips';
type ViewK = 'req' | 'est' | 'naive' | 'arch' | 'grid' | 'idx' | 'offer' | 'cost' | 'talk';

interface Stat {
  text: string;
  tone: Tone;
}
interface Metric {
  k: string;
  v: string;
  tone: Tone;
}
interface S {
  phase: number;
  view: ViewK;
  req: number;
  est: number;
  naive: number;
  shown: N[];
  hl: N[];
  bad: N[];
  pills: Partial<Record<N, Stat[]>>;
  pkt: null | { key: string; at: N; layers: PacketLayer[]; caption?: string };
  metrics: Metric[];
  shardDown: number;
  ring: number;
  gridMode: 'search' | 'rank' | 'surge' | 'stale';
  dive: number;
  cost: number;
  talk: number;
  status: Stat;
}

const PHASES = ['Yêu cầu', 'Ước lượng', 'Ngây thơ', 'Kiến trúc', 'Đi sâu', 'Sự cố', 'Chi phí', 'Phỏng vấn'];
const IDX_LABEL: Record<Idx, string> = { h3: 'Index trong RAM, shard theo cell H3', redis: 'Redis GEO, một key mỗi thành phố' };
const OFFER_LABEL: Record<Offer, string> = {
  seq: 'Tuần tự: mời từng người, 10 s mỗi người',
  parallel: 'Song song: mời 3 người, ai nhận trước được',
  batch: 'Theo lô 2 s: ghép tối ưu cho cả vùng',
};

/** Tải từng shard của geo index theo cách đánh index. */
function shardLoads(idx: Idx): { id: string; rps: number; cap: number }[] {
  if (idx === 'redis') {
    const cities: [string, number][] = [
      ['hcm', 0.3],
      ['hanoi', 0.2],
      ['jakarta', 0.25],
      ['manila', 0.15],
      ['khác', 0.1],
    ];
    return cities.map(([c, sh]) => ({ id: `drivers:${c}`, rps: E.ups * sh, cap: 150_000 }));
  }
  const sh = [0.12, 0.11, 0.1, 0.1, 0.1, 0.1, 0.1, 0.09, 0.09, 0.09];
  return sh.map((x, i) => ({ id: `geo-${i}`, rps: E.ups * x, cap: E.shardCap }));
}

function build(inputs: InputValues) {
  const idx: Idx = inputs.idx === 'redis' ? 'redis' : 'h3';
  const offer: Offer = inputs.offer === 'parallel' || inputs.offer === 'batch' ? (inputs.offer as Offer) : 'seq';
  const rain = inputs.rain !== false;
  const incident: Incident = (['none', 'shard', 'stale', 'region'] as const).includes(inputs.incident as Incident)
    ? (inputs.incident as Incident)
    : 'shard';
  const worst = shardLoads(idx).reduce((a, b) => (b.rps / b.cap > a.rps / a.cap ? b : a));
  const matchS = offer === 'seq' ? 13 : offer === 'parallel' ? 3 : 5;

  const r = recorder<S>({
    phase: 0,
    view: 'req',
    req: 0,
    est: 0,
    naive: 0,
    shown: [],
    hl: [],
    bad: [],
    pills: {},
    pkt: null,
    metrics: [],
    shardDown: -1,
    ring: 0,
    gridMode: 'search',
    dive: 0,
    cost: 0,
    talk: 0,
    status: { text: 'Đề bài: ghép khách với tài xế trong 3 giây', tone: 'muted' },
  });
  const s = r.state;
  const st = (text: string, tone: Tone = 'muted') => {
    s.status = { text, tone };
  };
  const show = (...n: N[]) => n.forEach((x) => !s.shown.includes(x) && s.shown.push(x));
  const go = (at: N, key: string, layers: PacketLayer[], caption?: string) => {
    s.pkt = { key, at, layers, caption };
  };
  const met = (...rows: [string, string, Tone?][]) => {
    s.metrics = rows.map(([kk, v, t]) => ({ k: kk, v, tone: t ?? 'muted' }));
  };
  const step = (opts: Parameters<typeof r.step>[0], fn?: () => void) =>
    r.step(opts, () => {
      s.hl = [];
      s.pkt = null;
      fn?.();
    });

  /* ================= 1. Yêu cầu ================= */
  step(
    {
      title: 'Đề bài: ghép khách với tài xế trong 3 giây',
      note: (
        <>
          <p>
            Ứng dụng gọi xe ở Đông Nam Á. Lúc đỉnh có <b>{fmt(E.drivers)} tài xế online</b>, mỗi người gửi vị trí mỗi {E.every} giây:{' '}
            <b>{fmt(E.ups)} cập nhật/giây</b>. Khách bấm "Đặt xe", hệ thống phải tìm tài xế phù hợp và gửi lời mời trong vài giây.
          </p>
          <p>
            Hai luồng rất khác nhau: luồng <b>ghi</b> khổng lồ (vị trí) và luồng <b>đọc</b> nhỏ nhưng khó (tìm gần nhất theo đường thật, không tranh
            nhau tài xế).
          </p>
        </>
      ),
      code: cp('tài xế online'),
      log: log.app(`drivers_online=${fmt(E.drivers)} update_every=${E.every}s`),
    },
    () => {
      s.req = 0;
    },
  );
  step(
    {
      title: 'Yêu cầu chức năng',
      note: (
        <>
          <p>
            Tài xế gửi vị trí liên tục. Khách đặt xe với điểm đón; hệ thống chọn tài xế theo <b>thời gian tới (ETA)</b>, gửi lời mời; tài xế có 10 giây
            để nhận. Một tài xế không bao giờ nhận hai cuốc cùng lúc. Giá tăng (surge) khi cung thiếu cầu theo từng khu.
          </p>
          <p>Ngoài phạm vi: thanh toán, chia cuốc (pool), chỉ đường từng bước, đánh giá tài xế.</p>
        </>
      ),
      log: log.app('chức năng: ingest vị trí, tìm ứng viên, ETA, mời/nhận, surge'),
    },
    () => {
      s.req = 1;
    },
  );
  step(
    {
      title: 'SLO: ghép p95 < 3 s tìm ứng viên, 0 tài xế bị gán hai cuốc',
      note: (
        <>
          <p>
            Tìm và xếp hạng ứng viên <b>p95 &lt; 300 ms</b>; lời mời đầu tiên tới tài xế trong <b>3 giây</b>. Vị trí trong index không cũ quá{' '}
            <b>15 giây</b>. <b>0</b> tài xế bị gán hai cuốc (ràng buộc cứng). Dispatch sẵn sàng 99,95% theo từng thành phố.
          </p>
          <p>
            Đánh đổi chính: vị trí là <b>dữ liệu mềm</b>, mất vài giây cũng không sao vì tài xế sẽ gửi lại. Cuốc xe thì là <b>dữ liệu cứng</b>, phải
            nhất quán.
          </p>
        </>
      ),
      log: log.app('SLO: search p95<300ms, offer<3s, staleness<15s, double-assign=0'),
    },
    () => {
      s.req = 2;
      st('Vị trí: mềm, mất được. Cuốc xe: cứng, không được sai', 'app');
    },
  );

  /* ================= 2. Ước lượng ================= */
  step(
    {
      title: `Ước lượng: ${fmt(E.ups)} cập nhật/giây, ~${E.ingressGbps.toFixed(1)} Gbps`,
      note: (
        <>
          <p>
            {k(E.drivers)} tài xế / {E.every} giây = <b>{fmt(E.ups)} cập nhật/giây</b>. Mỗi cập nhật ~{E.wireB} byte trên dây: ~
            {E.ingressGbps.toFixed(1)} Gbps vào. Giữ {k(E.drivers)} kết nối lâu dài cần ~{E.gws} gateway ({k(E.connsPerGw)} kết nối mỗi node).
          </p>
          <p>Một Postgres primary chịu khoảng {fmt(E.pgUpdates)} UPDATE/giây có index không gian. Thiếu {Math.round(E.ups / E.pgUpdates)} lần.</p>
        </>
      ),
      code: cp('cập nhật vị trí', 'Kafka'),
      log: log.app(`updates=${fmt(E.ups)}/s ingress≈${E.ingressGbps.toFixed(1)}Gbps`),
    },
    () => {
      s.phase = 1;
      s.view = 'est';
      s.est = 2;
      st('Luồng ghi lớn gấp ~1.000 lần luồng đặt xe', 'danger');
    },
  );
  step(
    {
      title: `RAM cho index chỉ ~${fmt(E.idxMB)} MB: vấn đề là tốc độ ghi`,
      note: (
        <>
          <p>
            Mỗi tài xế trong index ~{E.idxB} byte: {k(E.drivers)} × {E.idxB} = <b>{fmt(E.idxMB)} MB</b>. Vừa RAM một máy. Nhưng một máy không nhận nổi{' '}
            {fmt(E.ups)} lần ghi/giây kèm truy vấn. Vì vậy chia shard để <b>chia tải ghi</b>, không phải để chia dung lượng.
          </p>
          <p>
            Lịch sử thô {E.historyTBday.toFixed(1)} TB/ngày: không lưu hết. Chỉ giữ điểm trong cuốc (để tính tiền, xử lý khiếu nại), nén và đưa ra kho
            rẻ.
          </p>
        </>
      ),
      code: cp('lịch sử thô', 'shard theo cell'),
      log: log.app(`index ≈ ${fmt(E.idxMB)} MB, history ≈ ${E.historyTBday.toFixed(1)} TB/day`),
    },
    () => {
      s.est = 4;
      st('Dung lượng nhỏ, tốc độ ghi lớn → in-memory, chia shard theo vùng', 'app');
    },
  );
  step(
    {
      title: `Đặt xe: ${fmt(E.ridePeak)} cuốc/giây lúc đỉnh, ${fmt(E.etaPairs)} cặp ETA/giây`,
      note: (
        <>
          <p>
            {k(E.ridesDay)} cuốc/ngày, trung bình {fmt(E.rideAvg)}/s, đỉnh ×5 (giờ tan tầm, mưa): ~{fmt(E.ridePeak)}/s. Mỗi cuốc xếp hạng {E.cands} ứng
            viên theo ETA: {fmt(E.etaPairs)} cặp/giây cho dịch vụ routing (đồ thị đường + kẹt xe).
          </p>
          <p>Gọi routing theo kiểu one-to-many (một lần cho cả {E.cands} ứng viên) thay vì {E.cands} lần: ~{E.etaNodes} node.</p>
        </>
      ),
      code: cp('cuốc/ngày', 'routing ('),
      log: log.app(`rides peak ${fmt(E.ridePeak)}/s, eta pairs ${fmt(E.etaPairs)}/s, ${E.etaNodes} routing nodes`),
    },
    () => {
      s.est = 6;
      st('Phần tốn tiền nhất không phải lưu vị trí, mà là tính ETA', 'app');
    },
  );

  /* ================= 3. Ngây thơ ================= */
  step(
    {
      title: 'Kiến trúc ngây thơ: bảng drivers trong PostGIS',
      note: (
        <>
          <p>
            Bản đầu: bảng <code>drivers(id, geom, status)</code> có GiST index. Mỗi cập nhật là một <code>UPDATE</code>. Đặt xe thì{' '}
            <code>ST_DWithin(…, 2000) ORDER BY geom &lt;-&gt; điểm đón LIMIT 10</code>, lấy người gần nhất, gửi lời mời.
          </p>
          <p>Với 500 tài xế ở một thành phố thử nghiệm, nó chạy hoàn hảo.</p>
        </>
      ),
      code: sq('Kiến trúc ngây thơ', 'ORDER BY geom'),
      log: log.app('naive: UPDATE drivers SET geom=… ; SELECT … ORDER BY geom <-> p LIMIT 10'),
    },
    () => {
      s.phase = 2;
      s.view = 'naive';
      s.naive = 0;
      st('Thử với 3 triệu tài xế', 'muted');
    },
  );
  step(
    {
      title: `${fmt(E.ups)} UPDATE/giây vào một DB chịu ${fmt(E.pgUpdates)}`,
      note: (
        <>
          <p>
            Mỗi UPDATE trong Postgres là tạo một <b>phiên bản dòng mới</b> (MVCC), ghi WAL, cập nhật GiST index. {fmt(E.ups)}/s sinh ~{fmt(E.pgWalMBs)}{' '}
            MB WAL mỗi giây; replica tụt lại hàng phút; autovacuum không theo kịp, bảng phình.
          </p>
          <p>Hàng đợi ghi dài ra, nên vị trí trong DB cũ dần: tài xế đã đi 2 km nhưng DB vẫn thấy ở chỗ cũ.</p>
        </>
      ),
      log: [log.warn(`UPDATE ${fmt(E.ups)}/s > ${fmt(E.pgUpdates)}/s`), log.warn(`WAL ${fmt(E.pgWalMBs)} MB/s, replica lag 180s`)],
    },
    () => {
      s.naive = 1;
      st('Dữ liệu đổi mỗi 3 giây không thuộc về một DB giao dịch', 'danger');
    },
  );
  step(
    {
      title: 'Và kể cả khi DB chịu được: "gần nhất" theo đường chim bay là sai',
      note: (
        <>
          <p>
            <code>ORDER BY geom &lt;-&gt; p</code> chọn D1 cách 0,8 km, nhưng D1 ở <b>bên kia sông</b>: phải vòng qua cầu, 9 phút. D2 cách 1,6 km cùng
            phía, chỉ 4 phút. Khách chờ lâu gấp đôi, tài xế chạy rỗng xa hơn.
          </p>
          <p>Ngoài ra, hai yêu cầu cùng lúc đều chọn D1: không có gì ngăn gửi hai lời mời cho một tài xế.</p>
        </>
      ),
      log: [log.warn('nearest by distance: D1 0.8km → ETA 9 min'), log.warn('2 rides chose D1 at the same time')],
    },
    () => {
      s.naive = 2;
      st('Sai ba chỗ: không chịu ghi, xếp hạng sai, tranh tài xế', 'danger');
    },
  );
  step(
    {
      title: 'Kết luận: tách vị trí (mềm) khỏi cuốc xe (cứng)',
      note: (
        <>
          <p>
            Thiết kế lại theo ba nguyên tắc: (1) vị trí nằm trong <b>RAM, chia shard theo vùng địa lý</b>, đi qua một log (Kafka) để dựng lại được; (2)
            xếp hạng bằng <b>ETA</b> từ routing service; (3) mời tài xế qua <b>khoá có hạn (lease)</b>, chốt cuốc bằng CAS trong DB.
          </p>
          <p>Dựng từng hộp một.</p>
        </>
      ),
      log: log.app('cần: in-memory geo index + ETA ranking + driver lease'),
    },
    () => {
      s.naive = 3;
      st('Vị trí: stream + RAM. Cuốc xe: DB + CAS', 'ok');
    },
  );

  /* ================= 4. Kiến trúc ================= */
  step(
    {
      title: `Hộp 1: location gateway giữ ${k(E.drivers)} kết nối`,
      note: (
        <>
          <p>
            App tài xế giữ một kết nối lâu dài (WebSocket hoặc MQTT qua TLS) tới <b>location gateway</b>. Gateway kiểm token, bỏ gói sai định dạng, rồi
            đẩy tiếp. Cùng kết nối này dùng để <b>đẩy lời mời</b> xuống tài xế.
          </p>
          <p>
            {E.gws} node × {k(E.connsPerGw)} kết nối. Gateway gần như stateless: node chết thì tài xế kết nối lại node khác (có jitter).
          </p>
        </>
      ),
      code: cp('gateway ('),
      log: log.net(`gw-07: 98,412 conns, 33k msg/s`),
    },
    () => {
      s.phase = 3;
      s.view = 'arch';
      show('drivers', 'gw');
      s.hl = ['drivers', 'gw'];
      s.pills = { drivers: [{ text: k(E.drivers), tone: 'app' }], gw: [{ text: `${E.gws} node`, tone: 'net' }, { text: 'WS / MQTT', tone: 'net' }] };
      go('gw', 'p-loc', ['LOC', 'd:42 10.77,106.70'], 'gps_time=08:01:07');
      met(['Cập nhật vị trí', `${fmt(E.ups)}/s`, 'app'], ['Băng thông vào', `~${E.ingressGbps.toFixed(1)} Gbps`, 'net'], ['Kết nối', k(E.drivers), 'net']);
      st('Cùng một kết nối: tài xế gửi vị trí lên, server đẩy lời mời xuống', 'app');
    },
  );
  step(
    {
      title: 'Hộp 2: Kafka, partition theo vùng',
      note: (
        <>
          <p>
            Gateway ghi vào topic <code>driver-locations</code>, key = cell H3 cha độ phân giải 5 (~250 km²). Tài xế cùng vùng vào cùng partition, đúng
            thứ tự. Kafka giữ 1 giờ: đủ để <b>dựng lại</b> index khi một shard chết.
          </p>
          <p>
            {fmt(E.kafkaMBs)} MB/s × {E.kafkaRepl} bản sao. Các consumer khác đọc cùng topic: theo dõi cuốc cho khách, tính surge, lưu lịch sử. Gateway
            không cần biết họ.
          </p>
        </>
      ),
      code: cp('Kafka', 'lịch sử thô'),
      log: log.app('produce driver-locations key=h3r5:8565a… partition=41'),
    },
    () => {
      show('kafka');
      s.hl = ['gw', 'kafka'];
      s.pills.kafka = [{ text: `${fmt(E.kafkaMBs)} MB/s`, tone: 'dns' }];
      go('kafka', 'p-kafka', ['key h3r5', 'p41']);
      met(['Cập nhật vị trí', `${fmt(E.ups)}/s`, 'app'], ['Kafka vào', `${fmt(E.kafkaMBs)} MB/s ×${E.kafkaRepl}`, 'dns'], ['Giữ lại', '1 giờ', 'dns']);
      st('Log là nguồn sự thật cho vị trí: index chỉ là bản dựng từ log', 'app');
    },
  );
  step(
    {
      title: idx === 'h3' ? `Hộp 3: geo index trong RAM, ${E.shards} shard theo cell H3` : 'Hộp 3: geo index bằng Redis GEO, một key mỗi thành phố',
      note: (
        <>
          {idx === 'h3' ? (
            <p>
              Mỗi shard giữ một tập cell H3 (giao bằng consistent hashing trên cell cha). Trong shard: <code>cell → tập tài xế</code> và{' '}
              <code>tài xế → (vị trí, cell, giờ GPS)</code>. Gói đến muộn (giờ GPS cũ hơn) bị bỏ. Mỗi shard có {E.replicas} bản, đọc cùng partition
              Kafka nên giống nhau mà không cần đồng bộ.
            </p>
          ) : (
            <p>
              Mỗi thành phố một key Redis GEO (sorted set, score = geohash 52 bit): <code>GEOADD drivers:hcm lng lat d:42</code>. Tìm bằng{' '}
              <code>GEOSEARCH … BYRADIUS 2 km</code>. Đơn giản, nhưng cả TP.HCM dồn vào <b>một key</b>, tức một shard Redis đơn luồng.
            </p>
          )}
          <p>
            Shard nặng nhất: <b>{worst.id}</b> ở {Math.round((worst.rps / worst.cap) * 100)}% sức chịu.
          </p>
        </>
      ),
      code: idx === 'h3' ? 'dispatch:@ingest,@stale,@cell' : cp('GEOADD', 'GEOSEARCH'),
      log: idx === 'h3' ? log.app(`geo-3: move d:42 cell 88658…a → 88658…b`) : log.app('GEOADD drivers:hcm 106.70 10.77 d:42'),
    },
    () => {
      show('geo');
      s.hl = ['kafka', 'geo'];
      go('geo', 'p-geo', [idx === 'h3' ? 'cell r8' : 'GEOADD', 'd:42']);
      met(
        ['Tài xế trong index', k(E.drivers), 'kernel'],
        ['RAM', `${fmt(E.idxMB)} MB × ${E.replicas}`, 'kernel'],
        ['Shard nặng nhất', `${Math.round((worst.rps / worst.cap) * 100)}%`, worst.rps > worst.cap ? 'danger' : 'ok'],
      );
      st(idx === 'h3' ? 'Chia tải ghi theo vùng địa lý, mỗi vùng một chủ' : 'Một key cho cả thành phố: sẽ thành key nóng', idx === 'h3' ? 'ok' : 'danger');
    },
  );
  step(
    {
      title: 'Hộp 4: khách đặt xe → Ride API → dispatch tìm ứng viên',
      note: (
        <>
          <p>
            Ride API ghi cuốc <code>REQUESTED</code> vào Trip DB, rồi gọi dispatch. Dispatch đổi điểm đón thành cell H3, lấy vòng 1 (7 cell); chưa đủ
            ứng viên thì <b>nới vòng</b> 2 (19 cell), 3 (37 cell)… Mỗi cell biết ngay shard chủ của nó, nên chỉ hỏi vài shard.
          </p>
          <p>Ứng viên phải: đang rảnh, có vị trí mới hơn 15 giây, không bị khoá cho cuốc khác.</p>
        </>
      ),
      code: 'dispatch:@search',
      log: log.app('ride r:901 pickup cell 88658…0 → k=1: 1 cand, k=2: 4 cands'),
    },
    () => {
      show('riders', 'api', 'dispatch', 'trips');
      s.hl = ['riders', 'api', 'dispatch', 'geo'];
      s.pills.riders = [{ text: `${fmt(E.ridePeak)} cuốc/s`, tone: 'app' }];
      s.pills.dispatch = [{ text: 'k=1 → k=2', tone: 'app' }];
      go('dispatch', 'p-req', ['RIDE', 'r:901'], 'pickup = cell 88658…0');
      met(['Cuốc/giây', fmt(E.ridePeak), 'app'], ['Tìm ứng viên p95', '42 ms', 'ok'], ['Ứng viên tìm thấy', '4', 'app']);
      st('Tìm theo cell: hỏi đúng vài shard, không quét cả thành phố', 'app');
    },
  );
  step(
    {
      title: 'Hộp 5: ETA service xếp hạng theo đường thật',
      note: (
        <>
          <p>
            Dispatch gửi một lời gọi <b>one-to-many</b> cho routing service: {E.cands} tài xế → 1 điểm đón. Routing dùng đồ thị đường (contraction
            hierarchies) cộng tốc độ kẹt xe hiện tại. Trả về ETA từng người trong ~30 ms.
          </p>
          <p>Xếp theo ETA (có thể cộng thêm tỷ lệ nhận cuốc, hướng đang chạy). D2 4 phút lên đầu; D1 0,8 km nhưng 9 phút vì phải qua cầu, xuống thứ ba.</p>
        </>
      ),
      code: 'dispatch:@rank',
      log: log.app('routing matrix 4×1: D2 4m, D3 5m, D1 9m, D7 11m'),
    },
    () => {
      show('eta');
      s.hl = ['dispatch', 'eta'];
      s.pills.eta = [{ text: `${E.etaNodes} node`, tone: 'dns' }];
      go('eta', 'p-eta', ['MATRIX', '4×1'], 'D2 4m · D3 5m · D1 9m');
      met(['Cặp ETA/giây', fmt(E.etaPairs), 'dns'], ['Routing p95', '30 ms', 'ok'], ['Ứng viên số 1', 'D2 (4 phút)', 'ok']);
      st('Xếp theo thời gian tới, không theo khoảng cách', 'ok');
    },
  );
  step(
    {
      title: 'Mời có khoá: lease 15 s trên tài xế, chốt cuốc bằng CAS',
      note: (
        <>
          <p>
            Trước khi mời D2, dispatch lấy khoá <code>SET lock:driver:D2 r:901 NX PX 15000</code>. Lấy không được tức là D2 đang được mời cho cuốc khác:
            bỏ qua, xét người tiếp. Khoá có <b>hạn</b>: dispatcher chết giữa chừng thì 15 giây sau D2 tự được thả.
          </p>
          <p>
            D2 bấm nhận → <code>UPDATE trips … WHERE status = 'OFFERING'</code>. Lưới cuối: unique index "mỗi tài xế tối đa một cuốc đang chạy". Khoá
            Redis có hỏng thì DB vẫn chặn gán trùng.
          </p>
        </>
      ),
      code: 'dispatch:@lock,@offer,@release',
      log: [log.app('SET lock:driver:D2 r:901 NX PX 15000 → OK'), log.net('offer → D2 (10s)')],
    },
    () => {
      s.hl = ['dispatch', 'gw', 'drivers', 'trips'];
      s.pills.dispatch = [{ text: 'lock D2 15s', tone: 'kernel' }];
      s.pills.trips = [{ text: 'OFFERING', tone: 'kernel' }];
      go('drivers', 'p-offer', [{ text: 'OFFER', tone: 'kernel' }, '10 s']);
      met(['Tài xế đang bị khoá', '1 (D2)', 'kernel'], ['Gán trùng', '0', 'ok'], ['Lời mời gửi sau', '0,4 s', 'ok']);
      st('Khoá có hạn để không kẹt; DB unique index để không sai', 'ok');
    },
  );
  step(
    {
      title: 'Hộp 6: surge theo cell từ luồng sự kiện',
      note: (
        <>
          <p>
            Một job stream (Flink) đọc vị trí tài xế rảnh và yêu cầu đặt xe, đếm <b>cung/cầu theo cell</b> trong cửa sổ 5 phút, tính hệ số giá. Kết quả
            ghi vào một bảng nhỏ trong Redis để Ride API báo giá ngay.
          </p>
          <p>Surge làm hai việc: giảm cầu (một số khách chờ), tăng cung (tài xế chạy về khu đang thiếu). Chi tiết ở phần Đi sâu.</p>
        </>
      ),
      code: sq('Surge: cung/cầu', 'GROUP BY cell;'),
      log: log.app('flink surge: cell 88658…0 demand=42 supply=11 → ×1.8'),
    },
    () => {
      show('surge');
      s.hl = ['geo', 'surge', 'api'];
      s.pills.surge = [{ text: rain ? 'trung tâm ×2,4' : 'trung tâm ×1,6', tone: 'danger' }];
      s.pills.dispatch = [{ text: 'D2 nhận ✓', tone: 'ok' }];
      s.pills.trips = [{ text: 'ACCEPTED', tone: 'ok' }];
      met(['Cuốc/giây', fmt(E.ridePeak * (rain ? 2 : 1)), rain ? 'danger' : 'app'], ['Hệ số giá trung tâm', rain ? '×2,4' : '×1,6', 'danger'], ['Gán trùng', '0', 'ok']);
      st('Kiến trúc đủ 6 hộp. Giờ đi sâu vào 3 chỗ khó', 'ok');
    },
  );

  /* ================= 5. Đi sâu ================= */
  step(
    {
      title: 'Đi sâu 1: tìm ứng viên bằng vòng H3, vòng 1 chưa đủ',
      note: (
        <>
          <p>
            H3 chia mặt đất thành ô lục giác. Lục giác có ưu điểm: 6 hàng xóm đều cách tâm bằng nhau, nên "vòng k" gần giống hình tròn (khác ô vuông
            của geohash có hàng xóm chéo xa hơn).
          </p>
          <p>
            Vòng 1 (7 cell) có 3 tài xế: D1 rảnh, D4 <b>im lặng 40 giây</b> (bị lọc), D5 <b>đang chở khách</b> (bị lọc). Còn 1 ứng viên, dưới ngưỡng 3:
            nới ra vòng 2.
          </p>
        </>
      ),
      code: 'dispatch:@search',
      log: log.app('k=1: 7 cells, 3 drivers, 1 available (D4 stale, D5 busy)'),
    },
    () => {
      s.phase = 4;
      s.view = 'grid';
      s.gridMode = 'search';
      s.ring = 1;
      st('Vòng 1: 1 ứng viên < 3 → nới vòng', 'app');
    },
  );
  step(
    {
      title: 'Vòng 2: 4 ứng viên, xếp theo ETA chứ không theo khoảng cách',
      note: (
        <>
          <p>
            Vòng 2 (19 cell) thêm D2, D3, D7. Theo đường chim bay, D1 (0,8 km) đứng đầu. Theo ETA: <b>D2 4 phút</b>, D3 5 phút, D1 9 phút (qua cầu), D7
            11 phút.
          </p>
          <p>
            Chi phí: một lời gọi matrix cho 4 ứng viên. Giới hạn số ứng viên gửi đi tính ETA (top {E.cands} theo khoảng cách) để chặn chi phí ở khu rất
            đông tài xế.
          </p>
        </>
      ),
      code: 'dispatch:@rank',
      log: log.app('rank by ETA: D2 4m, D3 5m, D1 9m, D7 11m'),
    },
    () => {
      s.ring = 2;
      s.gridMode = 'rank';
      st('Khoảng cách để lọc nhanh, ETA để quyết định', 'ok');
    },
  );
  step(
    {
      title: `Đi sâu 2: đánh index thế nào? ${IDX_LABEL[idx]}`,
      note: (
        <>
          {idx === 'redis' ? (
            <p>
              Một key mỗi thành phố: TP.HCM chiếm ~30% cập nhật = {fmt(E.ups * 0.3)} <code>GEOADD</code>/giây vào <b>một key</b>. Redis xử lý một key
              trên một luồng, ~150k lệnh/s: quá tải 200%. Thêm node Redis không giúp gì vì key không chia được. Muốn sống phải đổi key thành{' '}
              <code>drivers:hcm:&lt;geohash5&gt;</code>, tức là tự chia theo ô, quay về đúng ý tưởng H3.
            </p>
          ) : (
            <p>
              Shard theo cell cha H3 res 5, giao bằng consistent hashing. TP.HCM trải trên hàng chục cell res 5, tức nhiều shard. Shard nặng nhất ~
              {fmt(worst.rps)}/s trên sức chịu {fmt(worst.cap)}/s. Thêm shard thì chỉ một phần cell phải dời (tính chất của consistent hashing).
            </p>
          )}
          <p>Bài học chung: khoá chia shard phải đi theo <b>đơn vị tải</b> (vùng nhỏ), không theo đơn vị nghiệp vụ (thành phố).</p>
        </>
      ),
      code: idx === 'h3' ? cp('shard theo cell') : cp('GEOADD', 'GEOSEARCH'),
      log: log.app(`hottest: ${worst.id} ${fmt(worst.rps)}/s vs cap ${fmt(worst.cap)}/s`),
    },
    () => {
      s.view = 'idx';
      st(
        worst.rps > worst.cap ? `${worst.id} quá tải ${Math.round((worst.rps / worst.cap) * 100)}%: key nóng` : 'Mọi shard dưới 60%',
        worst.rps > worst.cap ? 'danger' : 'ok',
      );
    },
  );
  step(
    {
      title: `Đi sâu 3: gửi lời mời · ${OFFER_LABEL[offer]}`,
      note: (
        <>
          {offer === 'seq' && (
            <p>
              Mời D2, chờ 10 giây. D2 đang lái xe không bấm được: <b>hết giờ</b>. Mời D3, nhận sau 3 giây. Khách chờ <b>{matchS} giây</b>. Tài xế chỉ
              thấy lời mời dành riêng cho mình, khoá chỉ giữ một người mỗi lúc.
            </p>
          )}
          {offer === 'parallel' && (
            <p>
              Mời D2, D3, D1 cùng lúc (khoá cả ba). D3 nhận ở giây thứ 3: khách chờ <b>{matchS} giây</b>. D2 và D1 thấy "cuốc đã có người nhận": khó chịu,
              và ba tài xế bị khoá cùng lúc nên khu đông khách sẽ thiếu ứng viên. Người nhận nhanh nhất thắng, không phải người gần nhất.
            </p>
          )}
          {offer === 'batch' && (
            <p>
              Gom yêu cầu trong 2 giây cho cả vùng, rồi giải bài toán ghép cặp (Hungarian / min-cost) để <b>tổng ETA</b> nhỏ nhất. Khách A và B ở gần
              nhau: tham lam cho A lấy D2 (4 phút) thì B phải lấy D1 (9 phút), tổng 13; theo lô: A–D3 (5), B–D2 (4), tổng 9. Khách chờ thêm 2 giây gom lô:{' '}
              <b>{matchS} giây</b>.
            </p>
          )}
          <p>Bảng bên phải so sánh ba cách bằng số.</p>
        </>
      ),
      code: 'dispatch:@offer,@release',
      log: log.app(`offer strategy=${offer} matched in ${matchS}s`),
    },
    () => {
      s.view = 'offer';
      s.dive = 0;
      st(`Ghép sau ${matchS} giây`, offer === 'seq' ? 'kernel' : 'ok');
    },
  );
  step(
    {
      title: 'Hai cuốc cùng muốn D2: khoá lease quyết định trong 1 lệnh',
      note: (
        <>
          <p>
            Cuốc r:901 và r:902 cùng lúc xếp D2 lên đầu. Hai dispatcher gửi <code>SET lock:driver:D2 … NX</code> cách nhau 0,3 ms. Redis chạy từng lệnh
            một: r:901 được <b>OK</b>, r:902 nhận <b>nil</b> và chuyển sang D3 ngay, không mất 10 giây chờ.
          </p>
          <p>
            Khi nhả khoá, phải so value: chỉ xoá nếu khoá vẫn là của <code>r:901</code> (Lua). Nếu không, dispatcher chậm có thể xoá nhầm khoá mà người
            khác vừa lấy sau khi khoá cũ hết hạn.
          </p>
        </>
      ),
      code: 'dispatch:@lock,@release',
      log: [log.app('r:901 SET lock:driver:D2 NX → OK'), log.app('r:902 SET lock:driver:D2 NX → (nil) → try D3'), log.app('r:902 SET lock:driver:D3 NX → OK')],
    },
    () => {
      s.dive = 1;
      st('Một tài xế, một lời mời tại một thời điểm', 'ok');
    },
  );
  step(
    {
      title: rain ? 'Mưa giờ tan tầm: cầu gấp 2,4 lần, surge ×2,4 ở trung tâm' : 'Surge theo cell: cầu/cung trong 5 phút',
      note: (
        <>
          <p>
            Hệ số = <code>1 + 0,5 × (cầu/cung − 1)</code>, chặn trong [1; 3], làm mượt để giá không nhảy từng giây. Tính <b>theo cell</b>, không theo
            thành phố: trung tâm thiếu xe nhưng ngoại ô thừa.
          </p>
          <p>
            {rain
              ? 'Mưa: khách tăng gấp đôi, nhiều tài xế xe máy nghỉ. Trung tâm lên ×2,4–3; bên kia sông vẫn ×1. Tài xế thấy bản đồ nhiệt và chạy về trung tâm.'
              : 'Ngày khô: trung tâm ×1,6, phần lớn thành phố ×1.'}{' '}
            Cell có rất ít dữ liệu dễ nhiễu, nên gộp lên cell cha khi cầu + cung quá nhỏ.
          </p>
        </>
      ),
      code: sq('Surge: cung/cầu', 'GROUP BY cell;'),
      log: log.app(`surge center ×${surgeOf(0, 0, rain).toFixed(1)}, across river ×${surgeOf(2, -2, rain).toFixed(1)}`),
    },
    () => {
      s.view = 'grid';
      s.gridMode = 'surge';
      s.ring = 0;
      st('Giá theo cell: kéo cung về đúng chỗ thiếu', rain ? 'danger' : 'app');
    },
  );

  /* ================= 6. Sự cố ================= */
  const resetArch = () => {
    s.view = 'arch';
    s.bad = [];
    s.shardDown = -1;
    s.pills = {
      drivers: [{ text: k(E.drivers), tone: 'app' }],
      riders: [{ text: `${fmt(E.ridePeak)} cuốc/s`, tone: 'app' }],
      gw: [{ text: `${E.gws} node`, tone: 'net' }],
      kafka: [{ text: `${fmt(E.kafkaMBs)} MB/s`, tone: 'dns' }],
      eta: [{ text: `${E.etaNodes} node`, tone: 'dns' }],
      surge: [{ text: rain ? 'trung tâm ×2,4' : 'trung tâm ×1,6', tone: 'danger' }],
      trips: [{ text: 'ACCEPTED', tone: 'ok' }],
    };
  };
  if (incident === 'none') {
    step(
      {
        title: 'Sự cố: chọn một kịch bản trong Inputs',
        note: (
          <p>
            Có ba kịch bản: <b>một shard geo index chết</b>, <b>vị trí cũ</b> (tài xế vào hầm, app bị tắt nền), và <b>cả region mất</b>. Chọn trong
            Inputs → "Sự cố".
          </p>
        ),
        log: log.app('incident = none'),
      },
      () => {
        s.phase = 5;
        resetArch();
        st('Hệ thống ổn định. Thử bật một sự cố', 'muted');
      },
    );
  }
  if (incident === 'shard') {
    step(
      {
        title: 'Sự cố: shard geo-3 chết, quận 1 và 3 không còn tài xế',
        note: (
          <>
            <p>
              08:15, node geo-3 (chủ các cell trung tâm) bị kernel OOM kill. Dispatch hỏi các cell đó: <b>0 ứng viên</b>. Khách ở quận 1 thấy "không có
              tài xế" dù xung quanh đầy xe.
            </p>
            <p>Đây là lỗi tệ nhất kiểu "im lặng": không báo lỗi, chỉ trả kết quả rỗng.</p>
          </>
        ),
        log: [log.warn('geo-3: OOMKilled'), log.warn('dispatch: cells 88658…* → 0 candidates')],
      },
      () => {
        s.phase = 5;
        resetArch();
        s.shardDown = 3;
        s.bad = ['geo'];
        s.hl = ['geo', 'dispatch'];
        s.pills.dispatch = [{ text: '0 ứng viên', tone: 'danger' }];
        met(['Tỷ lệ ghép quận 1', '0%', 'danger'], ['Shard geo-3', 'chết', 'danger'], ['Shard khác', 'bình thường', 'ok']);
        st('Rỗng không phải là lỗi được báo: phải phân biệt "không có xe" với "không hỏi được"', 'danger');
      },
    );
    step(
      {
        title: `Chuyển sang bản sao trong 1 giây`,
        note: (
          <>
            <p>
              Mỗi dải cell có {E.replicas} bản sao, đọc <b>cùng partition Kafka</b> một cách độc lập, nên chúng giống nhau mà không cần giao thức đồng bộ.
              Dispatch thấy geo-3a lỗi (timeout 50 ms) thì hỏi geo-3b. Danh sách chủ cell nằm trong etcd, cập nhật khi node chết.
            </p>
            <p>Dispatch phải coi "shard không trả lời" là lỗi, không phải "0 tài xế": thử bản sao, và nếu tất cả đều chết thì báo lỗi rõ ràng.</p>
          </>
        ),
        code: cp('geo:'),
        log: [log.app('dispatch: geo-3a timeout → geo-3b'), log.ok('candidates restored: 4')],
      },
      () => {
        s.bad = [];
        s.hl = ['geo', 'dispatch'];
        s.pills.dispatch = [{ text: 'đọc geo-3b', tone: 'ok' }];
        met(['Tỷ lệ ghép quận 1', '97%', 'ok'], ['Bản sao còn sống', '2 / 3', 'kernel'], ['Thời gian gián đoạn', '~1 s', 'ok']);
        st('Bản sao đọc cùng log: giống nhau mà không cần đồng bộ', 'ok');
      },
    );
    step(
      {
        title: 'Dựng lại node mới từ Kafka trong vài giây',
        note: (
          <>
            <p>
              Node mới lên, đọc lại partition Kafka từ <b>30 giây trước</b>. Vì tài xế gửi vị trí mỗi {E.every} giây, 30 giây log là quá đủ để có trạng
              thái đầy đủ: {fmt(E.perShard * 30)} bản tin, đọc xong trong ~5 giây. Không cần snapshot, không cần backup.
            </p>
            <p>
              Đây là lợi ích lớn nhất của việc coi vị trí là <b>dữ liệu mềm</b>: trạng thái tự làm mới, nên khôi phục bằng cách nghe lại.
            </p>
          </>
        ),
        code: cp('lịch sử thô'),
        log: log.ok(`geo-3c: replayed ${fmt(E.perShard * 30)} msgs in 5s, serving`),
      },
      () => {
        s.hl = ['kafka', 'geo'];
        go('geo', 'p-replay', ['replay', 'now−30s'], `${k(E.perShard * 30)} bản tin`);
        met(['Bản sao còn sống', '3 / 3', 'ok'], ['Dựng lại', '~5 s', 'ok'], ['Mất dữ liệu cứng', 'không', 'ok']);
        st('Trạng thái mềm: khôi phục bằng cách nghe lại log', 'ok');
      },
    );
  }
  if (incident === 'stale') {
    step(
      {
        title: 'Sự cố: D4 im lặng 40 giây nhưng vẫn được mời',
        note: (
          <>
            <p>
              D4 chạy vào hầm Thủ Thiêm, hoặc Android tắt app chạy nền để tiết kiệm pin. Vị trí cuối cách điểm đón 0,8 km, ETA 3 phút: đứng đầu bảng.
              Nếu index không lọc theo tuổi, dispatch mời D4, chờ 10 giây hết giờ, rồi mới mời người khác.
            </p>
            <p>Mưa giờ cao điểm: hàng nghìn tài xế như D4. Mỗi lời mời vô ích tốn 10 giây của một khách.</p>
          </>
        ),
        log: [log.warn('D4 last gps 40s ago, ranked #1 by ETA'), log.warn('offer D4 → timeout 10s')],
      },
      () => {
        s.phase = 5;
        s.view = 'grid';
        s.gridMode = 'stale';
        s.ring = 1;
        st('Vị trí cũ đứng đầu bảng xếp hạng: mỗi lời mời vô ích tốn 10 s', 'danger');
      },
    );
    step(
      {
        title: 'Lọc theo tuổi: im lặng > 15 s thì không là ứng viên',
        note: (
          <>
            <p>
              Index lưu <code>SeenAt</code> cho mỗi tài xế; <code>Available(…, 15s)</code> bỏ ai im lặng quá 15 giây. Tuổi 5–15 giây thì vẫn dùng nhưng
              <b> trừ điểm</b> trong xếp hạng. Một job dọn dẹp xoá hẳn tài xế im lặng quá 2 phút khỏi index.
            </p>
            <p>
              So thứ tự bằng <b>giờ GPS</b>, không bằng đồng hồ điện thoại: đồng hồ máy có thể lệch vài phút (clock skew), giờ GPS cũng phải được kiểm tra độ hợp lý. Trong production nên dùng session_id + sequence tăng dần theo tài xế để chống gói đảo thứ tự, và giờ server nhận để tính độ tươi; không tin timestamp do client gửi như bằng chứng tuyệt đối.
            </p>
          </>
        ),
        code: 'dispatch:@stale',
        log: log.ok('available(ring, 15s): D4 filtered (age 40s)'),
      },
      () => {
        s.gridMode = 'search';
        s.ring = 2;
        st('Lọc theo tuổi trước, xếp hạng sau', 'ok');
      },
    );
    step(
      {
        title: 'Thêm: đoán vị trí ngắn hạn và hỏi "còn sống không" trước khi mời',
        note: (
          <>
            <p>
              Với khoảng trống 3–10 giây, index <b>ngoại suy</b> vị trí từ tốc độ và hướng (dead reckoning) để ETA đỡ lệch. Trước khi khoá tài xế,
              dispatch kiểm heartbeat của kết nối gateway: kết nối đã đứt thì bỏ qua ngay, không chờ 10 giây.
            </p>
            <p>Đo được: tỷ lệ lời mời hết giờ giảm từ 18% xuống 4% trong giờ mưa.</p>
          </>
        ),
        code: cp('geo:', 'offer:'),
        log: log.ok('offer timeout rate 18% → 4%'),
      },
      () => {
        resetArch();
        s.hl = ['gw', 'geo', 'dispatch'];
        s.pills.dispatch = [{ text: 'kiểm heartbeat', tone: 'ok' }];
        met(['Lời mời hết giờ', '18% → 4%', 'ok'], ['Tuổi vị trí p95', '4 s', 'ok'], ['Thời gian ghép p50', `${matchS} s`, 'ok']);
        st('Dữ liệu mềm cần hạn dùng, như sữa', 'ok');
      },
    );
  }
  if (incident === 'region') {
    step(
      {
        title: 'Sự cố: cả region Singapore mất kết nối',
        note: (
          <>
            <p>
              Sự cố mạng làm mất cả region (3 AZ). Mọi thành phố được phục vụ từ region đó ngừng ghép cuốc. Tài xế và khách mất kết nối, app tự thử lại.
            </p>
            <p>Câu hỏi: RPO và RTO bao nhiêu? Cái gì mất, cái gì tự hồi phục?</p>
          </>
        ),
        log: [log.warn('region ap-southeast-1 unreachable'), log.warn('health checks failing: gw, dispatch, trip-db')],
      },
      () => {
        s.phase = 5;
        resetArch();
        s.bad = ['gw', 'kafka', 'geo', 'dispatch', 'eta', 'trips'];
        s.hl = ['drivers', 'riders'];
        met(['Thành phố bị ảnh hưởng', 'HCM, Hà Nội', 'danger'], ['Cuốc ghép được', '0', 'danger'], ['Cuốc đang chạy', '210.000', 'kernel']);
        st('Mất cả region: không còn gì để failover trong region', 'danger');
      },
    );
    step(
      {
        title: 'Geo-DNS chuyển sang region dự phòng, vị trí tự dựng lại',
        note: (
          <>
            <p>
              Geo-DNS (TTL 30 s) trỏ các thành phố đó sang region dự phòng chạy sẵn ở mức tối thiểu (warm standby), autoscale lên. App kết nối lại với
              backoff có jitter (0–30 s) để không dồn {k(E.drivers)} kết nối vào một giây.
            </p>
            <p>
              Geo index ở region mới <b>rỗng</b>, nhưng chỉ cần {E.every} giây sau khi tài xế kết nối lại là đầy. Vị trí: RPO không quan trọng. RTO thực tế
              2–5 phút, chủ yếu là DNS và kết nối lại.
            </p>
          </>
        ),
        code: cp('geo:'),
        log: [log.app('geo-DNS: hcm.ride → ap-southeast-3'), log.ok('drivers reconnected 80% in 45s, index warm')],
      },
      () => {
        s.bad = ['trips'];
        s.hl = ['gw', 'geo', 'dispatch'];
        s.pills.gw = [{ text: 'region dự phòng', tone: 'ok' }];
        met(['Tài xế đã kết nối lại', '80% sau 45 s', 'ok'], ['RTO ghép cuốc', '~3 phút', 'kernel'], ['Index', 'tự đầy sau 3 s', 'ok']);
        st('Dữ liệu mềm không cần sao chép giữa region', 'ok');
      },
    );
    step(
      {
        title: 'Trip DB: sao chép bất đồng bộ, RPO vài giây, app giữ trạng thái',
        note: (
          <>
            <p>
              Trip DB sao chép <b>bất đồng bộ</b> sang region dự phòng (đồng bộ xuyên region thêm 30–50 ms mỗi ghi). Nên RPO ~ vài giây: vài cuốc vừa
              ACCEPTED có thể mất ở bản sao.
            </p>
            <p>
              Bù lại: app tài xế và khách giữ trạng thái cuốc (id, giá, điểm đón) và <b>gửi lại khi kết nối lại</b>, dùng trip id làm khoá idempotency.
              Cuốc đang chạy không dừng vì xe vẫn chạy; chỉ phần ghi nhận được đối soát sau.
            </p>
          </>
        ),
        code: sq('Chấp nhận: compare-and-set', "WHERE id = $2 AND status = 'OFFERING';"),
        log: [log.warn('trip-db replica lag at failover: 2.1s → 37 trips re-synced from apps'), log.ok('RPO≈2s (reconciled), RTO≈3m')],
      },
      () => {
        s.bad = [];
        s.hl = ['trips', 'drivers'];
        s.pills.trips = [{ text: 'đối soát 37 cuốc', tone: 'kernel' }];
        met(['RPO Trip DB', '~2 s', 'kernel'], ['Cuốc mất hẳn', '0 (app gửi lại)', 'ok'], ['RTO', '~3 phút', 'kernel']);
        st('Dữ liệu cứng: sao chép + idempotency + đối soát', 'ok');
      },
    );
  }

  /* ================= 7. Chi phí ================= */
  step(
    {
      title: `Chi phí: ~${usd(E.costTotal)}/tháng, ~${(E.perRide * 1e3).toFixed(2)} USD cho 1.000 cuốc`,
      note: (
        <>
          <p>
            Routing/ETA ({usd(E.costEta)}) và <b>truyền dữ liệu giữa AZ</b> ({usd(E.costCrossAz)}) là hai khoản lớn, không phải lưu vị trí. Truyền
            {` ${fmt(E.crossAzMBs)}`} MB/s giữa AZ (bản sao Kafka) là ~{fmt(E.crossAzGBmonth / 1e3)} TB/tháng.
          </p>
          <p>
            Cách giảm: Kafka "rack-aware" cho consumer đọc ở cùng AZ; nén batch (zstd) trước khi gửi; giảm tần suất gửi khi tài xế đứng yên (mỗi 10 s thay
            vì 3 s).
          </p>
        </>
      ),
      log: log.app(`cost/month ≈ ${usd(E.costTotal)}, ETA ${usd(E.costEta)}, cross-AZ ${usd(E.costCrossAz)}`),
    },
    () => {
      s.phase = 6;
      s.view = 'cost';
      s.cost = 0;
      st('Tối ưu chỗ tốn thật: ETA và băng thông giữa AZ', 'app');
    },
  );
  step(
    {
      title: 'Bảng đánh đổi',
      note: (
        <>
          <p>
            Index trong RAM nhanh nhưng phải tự viết; Redis GEO có sẵn nhưng dễ key nóng. Mời tuần tự êm cho tài xế nhưng chậm cho khách; song song nhanh
            nhưng làm phiền tài xế; theo lô tối ưu tổng thể nhưng thêm độ trễ và phức tạp.
          </p>
          <p>Nói rõ bạn chọn gì cho thị trường nào: thành phố đông xe hợp theo lô; thị trường thưa xe hợp tuần tự.</p>
        </>
      ),
      log: log.app('trade-offs: in-memory vs redis, seq vs parallel vs batch'),
    },
    () => {
      s.cost = 1;
    },
  );

  /* ================= 8. Phỏng vấn ================= */
  step(
    {
      title: 'Nếu phỏng vấn: 6 ý cần nói',
      note: (
        <>
          <p>
            Thứ tự: số liệu (1 triệu cập nhật/s, 360 MB RAM) → tách dữ liệu mềm/cứng → index theo cell H3 + Kafka → tìm theo vòng + ETA → mời có lease +
            CAS → surge theo cell → sự cố.
          </p>
          <p>Người phỏng vấn thường đào sâu vào "hai cuốc cùng một tài xế" và "shard chết". Chuẩn bị sẵn hai câu đó.</p>
        </>
      ),
      log: log.app('talking points ready'),
    },
    () => {
      s.phase = 7;
      s.view = 'talk';
      s.talk = 6;
      st('Con số + đánh đổi + sự cố = câu trả lời Senior', 'ok');
    },
  );
  step(
    {
      title: 'Tổng kết: thử đổi Inputs',
      note: (
        <>
          <p>
            Bạn vừa xem: index <b>{IDX_LABEL[idx]}</b>, mời <b>{OFFER_LABEL[offer]}</b>, mưa <b>{rain ? 'bật' : 'tắt'}</b>, sự cố{' '}
            <b>{incident === 'none' ? 'không có' : incident === 'shard' ? 'shard chết' : incident === 'stale' ? 'vị trí cũ' : 'mất region'}</b>.
          </p>
          <p>Thử: Redis GEO để thấy key nóng; mời song song và theo lô để so thời gian ghép; sự cố "mất region" để thấy RPO/RTO.</p>
        </>
      ),
      log: log.ok('done'),
    },
    () => {
      resetArch();
      s.hl = ['geo', 'dispatch', 'trips'];
      met(['Cập nhật vị trí', `${fmt(E.ups)}/s`, 'app'], ['Thời gian ghép p50', `${matchS} s`, 'ok'], ['Gán trùng', '0', 'ok']);
      st('1 triệu cập nhật/s trong RAM, ghép theo ETA, khoá có hạn, 0 gán trùng', 'ok');
    },
  );

  return r.frames;
}

/* ================= Hiển thị ================= */

const G: Record<N, [number, number, number, number]> = {
  drivers: [10, 60, 110, 110],
  riders: [10, 300, 110, 110],
  gw: [135, 60, 145, 110],
  kafka: [135, 190, 145, 90],
  api: [135, 300, 145, 110],
  geo: [295, 60, 150, 220],
  dispatch: [295, 300, 150, 110],
  eta: [460, 60, 155, 105],
  surge: [460, 180, 155, 100],
  trips: [460, 300, 155, 110],
};
const AT: Record<N, [number, number]> = {
  drivers: [65, 185],
  riders: [65, 425],
  gw: [208, 180],
  kafka: [208, 290],
  api: [208, 425],
  geo: [370, 292],
  dispatch: [370, 425],
  eta: [538, 172],
  surge: [538, 290],
  trips: [538, 425],
};
const WIRES: [N, N, [number, number], [number, number], Tone][] = [
  ['drivers', 'gw', [120, 115], [135, 115], 'app'],
  ['gw', 'kafka', [208, 170], [208, 190], 'dns'],
  ['kafka', 'geo', [280, 235], [295, 235], 'kernel'],
  ['riders', 'api', [120, 355], [135, 355], 'app'],
  ['api', 'dispatch', [280, 355], [295, 355], 'app'],
  ['dispatch', 'geo', [370, 300], [370, 280], 'kernel'],
  ['dispatch', 'eta', [452, 300], [460, 150], 'dns'],
  ['dispatch', 'trips', [445, 380], [460, 380], 'ok'],
  ['geo', 'surge', [445, 230], [460, 230], 'danger'],
];

function clampX(x: number, layers: PacketLayer[], caption?: string) {
  const w = Math.max(layers.reduce((a, l) => a + textWidth(typeof l === 'string' ? l : l.text) + 12, 0) + 6, caption ? textWidth(caption) + 12 : 0);
  return Math.min(Math.max(x, w / 2 + 6), 954 - w / 2);
}

const card = (tone: Tone, on = true): CSSProperties => ({
  border: `${on ? 2 : 1.5}px solid var(--c-${tone})`,
  borderRadius: 12,
  padding: '6px 12px',
  background: 'var(--panel)',
  opacity: on ? 1 : 0.35,
});
const mono: CSSProperties = { fontFamily: 'var(--mono)', fontSize: 11.5 };
const th: CSSProperties = { textAlign: 'left', padding: '3px 7px', color: 'var(--muted)', fontWeight: 400 };
const td: CSSProperties = { padding: '4px 7px', borderTop: '1px solid var(--line-2)', verticalAlign: 'top' };

function PhaseBar({ phase }: { phase: number }) {
  return (
    <Html x={10} y={6} w={940} h={36}>
      <div style={{ display: 'flex', gap: 5, alignItems: 'center', whiteSpace: 'nowrap' }}>
        {PHASES.map((ph, i) => {
          const done = i < phase;
          const now = i === phase;
          return (
            <span
              key={ph}
              style={{
                padding: '2px 8px',
                borderRadius: 999,
                fontSize: 13.5,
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

function ReqView({ req }: { req: number }) {
  const ul: CSSProperties = { margin: '4px 0 0', paddingLeft: 18 };
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gap: 10 }}>
        <div style={card('dns')}>
          <b>Đề bài:</b> "Thiết kế phần điều phối của một ứng dụng gọi xe: 3 triệu tài xế online gửi vị trí liên tục, khách đặt xe phải được ghép với
          tài xế phù hợp trong vài giây, không tài xế nào nhận hai cuốc cùng lúc."
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.1fr 0.8fr', gap: 10 }}>
          <div style={card('app', req >= 1)}>
            <b>Chức năng</b>
            <ul style={ul}>
              <li>Nhận vị trí tài xế liên tục</li>
              <li>Tìm ứng viên quanh điểm đón</li>
              <li>Xếp hạng theo ETA</li>
              <li>Mời, nhận trong 10 s</li>
              <li>Surge theo khu</li>
            </ul>
          </div>
          <div style={card('kernel', req >= 2)}>
            <b>Phi chức năng (SLO)</b>
            <ul style={ul}>
              <li>Tìm + xếp hạng p95 &lt; 300 ms</li>
              <li>Lời mời đầu tiên &lt; 3 s</li>
              <li>Vị trí không cũ quá 15 s</li>
              <li>Gán trùng = 0 (cứng)</li>
              <li>99,95% theo thành phố</li>
            </ul>
          </div>
          <div style={card('muted', req >= 1)}>
            <b>Ngoài phạm vi</b>
            <ul style={ul}>
              <li>Thanh toán</li>
              <li>Đi chung (pool)</li>
              <li>Chỉ đường từng bước</li>
            </ul>
          </div>
        </div>
        <div style={{ ...card('ok', req >= 2), fontSize: 14 }}>
          <b>Nên hỏi lại:</b> tài xế gửi vị trí bao lâu một lần? thị trường đông hay thưa xe? tài xế được từ chối không, bị phạt không? xe máy hay ô tô
          (ETA khác hẳn)? có cần ghép cuốc nối tiếp (tài xế sắp trả khách)?
        </div>
      </div>
    </Html>
  );
}

function EstView({ n }: { n: number }) {
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ ...card('dns'), padding: '6px 10px' }}>
        <div style={{ marginBottom: 4 }}>
          <b>Giả định:</b> 3 triệu tài xế online, gửi mỗi 3 s · 200 B/cập nhật trên dây · 20 triệu cuốc/ngày, đỉnh ×5 · 15 ứng viên/cuốc
        </div>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
          <thead>
            <tr>
              <th style={{ ...th, width: 90 }}>Đại lượng</th>
              <th style={{ ...th, width: 240 }}>Phép tính</th>
              <th style={{ ...th, width: 170 }}>Kết quả</th>
              <th style={th}>→ Hệ quả thiết kế</th>
            </tr>
          </thead>
          <tbody>
            {EST_ROWS.map((row, i) => (
              <tr key={row.what} style={{ opacity: i < n ? 1 : 0.15 }}>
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

function Bar({ label, v, max, tone, text, lw = 108 }: { label: string; v: number; max: number; tone: Tone; text: string; lw?: number }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: `${lw}px 1fr`, gap: 8, alignItems: 'center', margin: '3px 0' }}>
      <span style={{ fontSize: 13.5 }}>{label}</span>
      <div style={{ position: 'relative', height: 20, borderRadius: 6, background: 'var(--panel-2)' }}>
        <div style={{ width: `${Math.min(100, (v / max) * 100)}%`, height: '100%', borderRadius: 6, background: `var(--c-${tone})`, opacity: 0.75 }} />
        <span style={{ position: 'absolute', left: 6, top: 1, ...mono, fontWeight: 700 }}>{text}</span>
      </div>
    </div>
  );
}

function NaiveView({ n }: { n: number }) {
  const bad = n >= 1;
  const rows: [string, string, Tone][] = [
    ['Ghi', `${k(E.ups)} UPDATE/s vào 1 primary chịu ${k(E.pgUpdates)}`, 'danger'],
    ['WAL', `${fmt(E.pgWalMBs)} MB/s, replica trễ hàng phút`, 'danger'],
    ['Đọc', 'vị trí trong DB cũ dần vì hàng đợi ghi', 'danger'],
    ['Xếp hạng', 'D1 0,8 km nhưng 9 phút (qua cầu)', 'danger'],
    ['Tranh nhau', '2 cuốc cùng mời D1', 'danger'],
  ];
  const shown = n === 0 ? 0 : n === 1 ? 3 : 5;
  return (
    <>
      <Wire from={[150, 140]} to={[190, 140]} tone={bad ? 'danger' : 'app'} arrow="end" active={bad} />
      <Wire from={[150, 330]} to={[190, 330]} tone="app" arrow="end" />
      <Box x={20} y={90} w={130} h={100} title="3 triệu tài xế" sub="mỗi 3 s" tone="app" active={n === 1}>
        {n >= 1 && <Pill x={10} y={52} text={`${k(E.ups)}/s`} tone="danger" />}
      </Box>
      <Box x={20} y={280} w={130} h={100} title="Khách" sub="đặt xe" tone="app" />
      <Box x={190} y={90} w={240} h={100} title="API" sub="UPDATE mỗi vị trí" tone="app" />
      <Box x={190} y={280} w={240} h={100} title="API đặt xe" sub="ORDER BY geom <-> p" tone="app">
        {n >= 2 && <Pill x={10} y={52} text="chọn D1: 9 phút" tone="danger" />}
      </Box>
      <Box x={460} y={150} w={180} h={150} title="Postgres + PostGIS" sub="drivers + GiST" tone={bad ? 'danger' : 'kernel'} active={bad}>
        {n >= 1 && <Pill x={10} y={52} text="CPU 100%" tone="danger" />}
        {n >= 1 && <Pill x={10} y={78} text="WAL 300 MB/s" tone="danger" />}
        {n >= 1 && <Pill x={10} y={104} text="bloat, vacuum" tone="danger" />}
      </Box>
      <Wire from={[430, 140]} to={[460, 190]} tone={bad ? 'danger' : 'kernel'} arrow="end" active={bad} />
      <Wire from={[430, 330]} to={[460, 270]} tone="kernel" arrow="end" />
      <Html x={660} y={52} w={285} h={408}>
        <div style={{ display: 'grid', gap: 8 }}>
          <div style={card(bad ? 'danger' : 'muted')}>
            <b>Ghi vào DB (lần/s)</b>
            <Bar label="Sức chịu" v={E.pgUpdates} max={E.ups} tone="ok" text={fmt(E.pgUpdates)} lw={70} />
            <Bar label="Nhu cầu" v={n >= 1 ? E.ups : 0} max={E.ups} tone="danger" text={n >= 1 ? fmt(E.ups) : '…'} lw={70} />
          </div>
          <div style={card(n >= 3 ? 'ok' : 'muted')}>
            <b>{n >= 3 ? 'Bài học' : 'Chỗ gãy'}</b>
            {n >= 3 ? (
              <div style={{ fontSize: 14 }}>Vị trí → stream + RAM theo cell. Xếp hạng → ETA. Mời → lease + CAS.</div>
            ) : (
              rows.slice(0, shown).map(([a, b, t]) => (
                <div key={a} style={{ fontSize: 13.5, marginTop: 3 }}>
                  <b>{a}:</b> <span style={{ color: `var(--c-${t})` }}>{b}</span>
                </div>
              ))
            )}
          </div>
        </div>
      </Html>
    </>
  );
}

function HexGrid({ ring, mode, rain }: { ring: number; mode: S['gridMode']; rain: boolean }) {
  const [rx1, ry1] = [70, 160];
  const [rx2, ry2] = [400, 350];
  return (
    <g>
      {CELLS.map(([q, r]) => {
        const [cx, cy] = hexXY(q, r);
        const d = hexDist(q, r);
        let tone: Tone = 'muted';
        let fillOp = 0.06;
        if (mode === 'surge') {
          const m = surgeOf(q, r, rain);
          tone = m >= 2 ? 'danger' : m >= 1.3 ? 'kernel' : 'ok';
          fillOp = m >= 2 ? 0.35 : m >= 1.3 ? 0.25 : 0.12;
        } else if (ring > 0 && d <= ring) {
          tone = d === 0 ? 'app' : 'net';
          fillOp = d === ring ? 0.22 : 0.12;
        }
        return (
          <path
            key={`${q},${r}`}
            d={hexPath(cx, cy, HEX - 1.5)}
            className={`tone-${tone}`}
            style={{ fill: 'var(--tone)', fillOpacity: fillOp, stroke: 'var(--tone)', strokeOpacity: 0.55, strokeWidth: 1.2 }}
          />
        );
      })}
      <path
        d={`M${rx1},${ry1} Q${(rx1 + rx2) / 2 + 30},${(ry1 + ry2) / 2 - 40} ${rx2},${ry2}`}
        className="tone-net"
        style={{ fill: 'none', stroke: 'var(--tone)', strokeOpacity: 0.45, strokeWidth: 9, strokeLinecap: 'round' }}
      />
      <text x={56} y={152} className="label tone-net tone-text" fontSize={13}>
        sông
      </text>
      {mode === 'surge'
        ? CELLS.filter(([q, r]) => hexDist(q, r) <= 3 && (q + 2 * r) % 2 === 0).map(([q, r]) => {
            const [cx, cy] = hexXY(q, r);
            return (
              <text key={`m${q},${r}`} x={cx} y={cy + 4} textAnchor="middle" className="label" fontSize={11.5} style={{ fontFamily: 'var(--mono)' }}>
                ×{surgeOf(q, r, rain).toFixed(1)}
              </text>
            );
          })
        : DRV.map((d) => {
            const [cx, cy] = hexXY(d.q, d.r);
            const inRing = ring > 0 && hexDist(d.q, d.r) <= ring;
            const tone: Tone = d.st === 'busy' ? 'muted' : d.st === 'stale' ? (mode === 'stale' ? 'danger' : 'muted') : inRing ? 'ok' : 'app';
            return (
              <g key={d.id} opacity={d.st === 'stale' && mode !== 'stale' ? 0.45 : 1}>
                <circle cx={cx - 6} cy={cy} r={6.5} className={`tone-${tone}`} style={{ fill: 'var(--tone)', stroke: 'var(--bg)', strokeWidth: 1.5 }} />
                <text x={cx + 3} y={cy + 4} className="label" fontSize={12.5}>
                  {d.id}
                </text>
              </g>
            );
          })}
      {mode !== 'surge' && (
        <g>
          <circle cx={HX0} cy={HY0} r={8} className="tone-danger" style={{ fill: 'var(--tone)', stroke: 'var(--bg)', strokeWidth: 2 }} />
          <text x={HX0} y={HY0 + 22} textAnchor="middle" className="label tone-danger tone-text" fontSize={12}>
            khách
          </text>
        </g>
      )}
    </g>
  );
}

function GridView({ ring, mode, rain }: { ring: number; mode: S['gridMode']; rain: boolean }) {
  const inRing = DRV.filter((d) => ring > 0 && hexDist(d.q, d.r) <= ring);
  const avail = inRing.filter((d) => d.st === 'idle');
  return (
    <>
      <text x={40} y={70} className="label" fontSize={14}>
        {mode === 'surge' ? `Hệ số giá theo cell (${rain ? 'mưa giờ tan tầm' : 'ngày khô'})` : `Lưới H3 res 8 · vòng k = ${ring}`}
      </text>
      <HexGrid ring={ring} mode={mode} rain={rain} />
      <Html x={460} y={52} w={485} h={408}>
        {mode === 'surge' ? (
          <div style={{ display: 'grid', gap: 10 }}>
            <div style={card('danger')}>
              <b>Công thức</b>
              <div style={mono}>hệ số = clamp(1 + 0,5 × (cầu/cung − 1), 1, 3)</div>
              <div style={{ fontSize: 13.5, marginTop: 4 }}>Cửa sổ 5 phút, làm mượt theo thời gian. Ít dữ liệu → gộp lên cell cha.</div>
            </div>
            <MiniTable
              title="Ví dụ ba cell"
              tone="kernel"
              head={['cell', 'cầu', 'cung', 'hệ số']}
              rows={[
                ['trung tâm', rain ? '105' : '44', rain ? '20' : '20', `×${surgeOf(0, 0, rain).toFixed(1)}`],
                ['vòng 2', rain ? '58' : '24', '21', `×${surgeOf(-2, 1, rain).toFixed(1)}`],
                ['bên kia sông', rain ? '17' : '7', '12', `×${surgeOf(2, -2, rain).toFixed(1)}`],
              ]}
              highlight={[0]}
            />
            <div style={{ ...card('ok'), fontSize: 13.5 }}>
              Tài xế thấy bản đồ nhiệt → chạy về cell đỏ. Cung tăng, hệ số tự giảm sau 10–15 phút.
            </div>
          </div>
        ) : (
          <div style={{ display: 'grid', gap: 10 }}>
            <MiniTable
              title={`Tài xế trong vòng ${ring} (${inRing.length})`}
              tone="net"
              head={['tài xế', 'trạng thái', 'cách']}
              rows={inRing.map((d) => [
                d.id,
                d.st === 'idle' ? 'rảnh ✓' : d.st === 'busy' ? 'đang chở ✗' : mode === 'stale' ? 'im lặng 40 s (vẫn dùng!)' : 'im lặng 40 s ✗',
                `${d.km} km`,
              ])}
            />
            {(mode === 'rank' || (mode === 'search' && ring >= 2)) && (
              <MiniTable
                title="Xếp hạng theo ETA (routing)"
                tone="ok"
                head={['#', 'tài xế', 'đường chim bay', 'ETA']}
                rows={RANKED.map((d, i) => [String(i + 1), d.id, `${d.km} km`, `${d.eta} phút${d.note ? ` (${d.note})` : ''}`])}
                highlight={[0]}
              />
            )}
            {mode === 'search' && ring === 1 && (
              <div style={card('kernel')}>
                Ứng viên hợp lệ: <b>{avail.length}</b> &lt; 3 → nới sang vòng 2 (19 cell).
              </div>
            )}
            {mode === 'stale' && (
              <div style={card('danger')}>
                Không lọc theo tuổi: D4 (ETA 3 phút theo vị trí cũ) đứng đầu → mời D4 → <b>hết giờ 10 s</b>.
              </div>
            )}
          </div>
        )}
      </Html>
    </>
  );
}

function IdxView({ idx }: { idx: Idx }) {
  const both: Idx[] = ['h3', 'redis'];
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        {both.map((o) => (
          <div key={o} style={card(o === 'h3' ? 'ok' : 'danger', o === idx)}>
            <b>
              {o === idx ? '▶ ' : ''}
              {IDX_LABEL[o]}
            </b>
            {shardLoads(o).map((x) => {
              const p = x.rps / x.cap;
              const tone: Tone = p > 1 ? 'danger' : p > 0.7 ? 'kernel' : 'ok';
              return (
                <div key={x.id} style={{ display: 'grid', gridTemplateColumns: '108px 1fr 52px', gap: 6, alignItems: 'center', margin: '2px 0' }}>
                  <span style={{ ...mono, fontSize: 11 }}>{x.id}</span>
                  <div style={{ height: 14, borderRadius: 5, background: 'var(--panel-2)', overflow: 'hidden' }}>
                    <div style={{ width: `${Math.min(100, p * 100)}%`, height: '100%', background: `var(--c-${tone})`, opacity: 0.75 }} />
                  </div>
                  <span style={{ ...mono, color: `var(--c-${tone})`, fontWeight: 700 }}>{Math.round(p * 100)}%</span>
                </div>
              );
            })}
            <div style={{ fontSize: 13, marginTop: 6 }}>
              {o === 'h3'
                ? 'Đổi lại: tự viết service index, tự lo bản sao và chia lại cell.'
                : 'Đổi lại: có sẵn, ít code; nhưng 1 key = 1 luồng, thêm node không giúp.'}
            </div>
          </div>
        ))}
      </div>
    </Html>
  );
}

const OFFER_ROWS: Record<Offer, { lane: string; bars: [number, number, string, Tone][] }[]> = {
  seq: [
    { lane: 'D2 (4 phút)', bars: [[0, 10, 'mời… hết giờ', 'danger']] },
    { lane: 'D3 (5 phút)', bars: [[10, 13, 'nhận ✓', 'ok']] },
    { lane: 'D1 (9 phút)', bars: [] },
  ],
  parallel: [
    { lane: 'D2 (4 phút)', bars: [[0, 3, 'bị rút', 'muted']] },
    { lane: 'D3 (5 phút)', bars: [[0, 3, 'nhận ✓', 'ok']] },
    { lane: 'D1 (9 phút)', bars: [[0, 3, 'bị rút', 'muted']] },
  ],
  batch: [
    { lane: 'gom lô', bars: [[0, 2, 'gom 2 s', 'kernel']] },
    { lane: 'A → D3', bars: [[2, 5, 'nhận ✓', 'ok']] },
    { lane: 'B → D2', bars: [[2, 6, 'nhận ✓', 'ok']] },
  ],
};
const OFFER_CMP: [Offer, string, string, string, string][] = [
  ['seq', '13 s', 'thấp', '1', 'thị trường thưa xe'],
  ['parallel', '3 s', 'cao', '3', 'cần nhanh, chấp nhận phiền'],
  ['batch', '5 s', 'thấp', '1', 'thành phố đông, tối ưu tổng ETA'],
];

function OfferView({ offer, dive }: { offer: Offer; dive: number }) {
  const T = 15;
  const W = 420;
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gridTemplateColumns: '1.05fr 1fr', gap: 12 }}>
        <div style={{ display: 'grid', gap: 10, alignContent: 'start' }}>
          <div style={card('kernel')}>
            <b>{OFFER_LABEL[offer]}</b>
            {OFFER_ROWS[offer].map((row) => (
              <div key={row.lane} style={{ display: 'grid', gridTemplateColumns: '84px 1fr', alignItems: 'center', gap: 6, marginTop: 6 }}>
                <span style={{ fontSize: 13.5 }}>{row.lane}</span>
                <div style={{ position: 'relative', height: 22, background: 'var(--panel-2)', borderRadius: 5, width: W - 100 }}>
                  {row.bars.map(([a, b, txt, t], i) => (
                    <div
                      key={i}
                      style={{
                        position: 'absolute',
                        left: `${(a / T) * 100}%`,
                        width: `${((b - a) / T) * 100}%`,
                        top: 0,
                        bottom: 0,
                        borderRadius: 5,
                        background: `color-mix(in srgb, var(--c-${t}) 35%, transparent)`,
                        border: `1.5px solid var(--c-${t})`,
                        fontSize: 12,
                        paddingLeft: 4,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                      }}
                    >
                      {txt}
                    </div>
                  ))}
                </div>
              </div>
            ))}
            <div style={{ display: 'grid', gridTemplateColumns: '84px 1fr', gap: 6, ...mono, color: 'var(--muted)', marginTop: 2 }}>
              <span />
              <span style={{ display: 'flex', justifyContent: 'space-between', width: W - 100 }}>
                <span>0 s</span>
                <span>5 s</span>
                <span>10 s</span>
                <span>15 s</span>
              </span>
            </div>
          </div>
          <div style={card('dns', dive >= 1)}>
            <b>Hai cuốc cùng muốn D2</b>
            {[
              ['0,0 ms', 'r:901', 'SET lock:driver:D2 NX → OK', 'ok'],
              ['0,3 ms', 'r:902', 'SET lock:driver:D2 NX → nil', 'danger'],
              ['0,5 ms', 'r:902', 'SET lock:driver:D3 NX → OK', 'ok'],
            ].map(([t, who, cmd, tone]) => (
              <div key={t} style={{ display: 'grid', gridTemplateColumns: '54px 48px 1fr', gap: 4, ...mono, marginTop: 3 }}>
                <span style={{ color: 'var(--muted)' }}>{t}</span>
                <span>{who}</span>
                <span style={{ color: `var(--c-${tone})` }}>{cmd}</span>
              </div>
            ))}
          </div>
        </div>
        <div style={{ ...card('muted'), alignSelf: 'start' }}>
          <b>So sánh</b>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5, marginTop: 4 }}>
            <thead>
              <tr>
                <th style={th}>Cách</th>
                <th style={th}>Ghép</th>
                <th style={th}>Phiền tài xế</th>
                <th style={th}>Khoá</th>
                <th style={th}>Hợp với</th>
              </tr>
            </thead>
            <tbody>
              {OFFER_CMP.map(([o, t, a, l, w]) => (
                <tr key={o} style={{ fontWeight: o === offer ? 700 : 400, background: o === offer ? 'color-mix(in srgb, var(--c-dns) 12%, transparent)' : undefined }}>
                  <td style={td}>{o === 'seq' ? 'Tuần tự' : o === 'parallel' ? 'Song song' : 'Theo lô'}</td>
                  <td style={td}>{t}</td>
                  <td style={td}>{a}</td>
                  <td style={td}>{l}</td>
                  <td style={td}>{w}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ fontSize: 13, marginTop: 6, color: 'var(--muted)' }}>
            Theo lô: tổng ETA cho 2 khách 9 phút, thay vì 13 phút nếu ghép tham lam từng người.
          </div>
        </div>
      </div>
    </Html>
  );
}

const COST_ROWS: [string, string, number][] = [
  ['Location gateway', `${E.gws} node`, E.costGw],
  ['Kafka', '12 broker', E.costKafka],
  ['Geo index', `${E.shards} shard × ${E.replicas}`, E.costGeo],
  ['Routing / ETA', `${E.etaNodes} node CPU lớn`, E.costEta],
  ['Dispatch', '10 node', E.costDispatch],
  ['Truyền giữa AZ', `${fmt(E.crossAzGBmonth / 1e3)} TB × $0,01/GB`, E.costCrossAz],
];
const TRADE: [string, string, string][] = [
  ['Vị trí trong RAM', 'Chịu 1 triệu ghi/s, đọc < 1 ms', 'Mất khi chết: phải dựng lại từ Kafka'],
  ['Shard theo cell H3', 'Không key nóng theo thành phố', 'Truy vấn biên shard hỏi nhiều node'],
  ['ETA thay khoảng cách', 'Ghép đúng hơn, ít chạy rỗng', 'Tốn CPU routing, thêm 30 ms'],
  ['Lease 15 s + CAS', 'Không gán trùng, không kẹt mãi', 'Tài xế bị "giữ" tối đa 15 s'],
  ['Mời theo lô', 'Tổng ETA nhỏ nhất', 'Thêm 2 s chờ, khó giải thích'],
  ['Sao chép async liên region', 'Ghi nhanh', 'RPO vài giây: cần app gửi lại + đối soát'],
];

function CostView({ n }: { n: number }) {
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gridTemplateColumns: '0.85fr 1.15fr', gap: 12 }}>
        <div style={card('ok')}>
          <b>Chi phí mỗi tháng (USD, on-demand)</b>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5, marginTop: 4 }}>
            <tbody>
              {COST_ROWS.map(([a, b, c]) => (
                <tr key={a}>
                  <td style={td}>{a}</td>
                  <td style={{ ...td, ...mono, fontSize: 11 }}>{b}</td>
                  <td style={{ ...td, textAlign: 'right', fontWeight: 700 }}>{usd(c)}</td>
                </tr>
              ))}
              <tr>
                <td style={{ ...td, fontWeight: 700 }}>Tổng</td>
                <td style={td} />
                <td style={{ ...td, textAlign: 'right', fontWeight: 700, color: 'var(--c-ok)' }}>{usd(E.costTotal)}</td>
              </tr>
            </tbody>
          </table>
          <div style={{ fontSize: 13.5, marginTop: 6 }}>
            ≈ ${(E.perRide * 1e3).toFixed(2)} cho 1.000 cuốc ({k(E.ridesDay * 30)} cuốc/tháng).
          </div>
        </div>
        <div style={card('dns', n >= 1)}>
          <b>Đánh đổi</b>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5, marginTop: 4 }}>
            <thead>
              <tr>
                <th style={th}>Quyết định</th>
                <th style={th}>Được</th>
                <th style={th}>Mất</th>
              </tr>
            </thead>
            <tbody>
              {TRADE.map(([a, b, c]) => (
                <tr key={a}>
                  <td style={{ ...td, fontWeight: 700 }}>{a}</td>
                  <td style={td}>{b}</td>
                  <td style={td}>{c}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Html>
  );
}

const TALK: [string, string][] = [
  ['Số liệu trước', `${k(E.ups)} cập nhật/s nhưng chỉ ${fmt(E.idxMB)} MB: bài toán tốc độ ghi, không phải dung lượng.`],
  ['Mềm và cứng', 'Vị trí: stream + RAM, mất thì nghe lại. Cuốc xe: DB, CAS, sao chép.'],
  ['Index theo cell', 'H3 res 8, shard theo cell cha bằng consistent hashing. Tránh key theo thành phố.'],
  ['Tìm rồi xếp hạng', 'Nới vòng k cho tới khi đủ ứng viên, lọc tuổi > 15 s, xếp theo ETA (matrix).'],
  ['Mời an toàn', 'Lease SET NX PX 15 s, nhả bằng Lua so value, unique index một cuốc/tài xế.'],
  ['Sự cố', 'Shard chết → bản sao + replay 30 s. Mất region → geo-DNS, RPO vài giây, app gửi lại.'],
];

function TalkView({ n }: { n: number }) {
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
        {TALK.map(([t, d], i) => (
          <div key={t} style={card(i % 2 ? 'app' : 'dns', i < n)}>
            <b>
              {i + 1}. {t}
            </b>
            <div style={{ fontSize: 14 }}>{d}</div>
          </div>
        ))}
      </div>
    </Html>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const idx: Idx = inputs.idx === 'redis' ? 'redis' : 'h3';
  const offer: Offer = inputs.offer === 'parallel' || inputs.offer === 'batch' ? (inputs.offer as Offer) : 'seq';
  const rain = inputs.rain !== false;
  const on = (n: N) => s.shown.includes(n);
  const h = (n: N) => s.hl.includes(n);
  const bad = (n: N) => s.bad.includes(n);
  const p = s.pkt;
  const box = (n: N, title: string, sub: string, tone: Tone, children?: ReactNode) => {
    if (!on(n)) return null;
    const [x, y, w, hh] = G[n];
    return (
      <Box key={n} x={x} y={y} w={w} h={hh} title={title} sub={sub} tone={bad(n) ? 'danger' : tone} active={h(n) || bad(n)}>
        {children}
      </Box>
    );
  };
  const pills = (n: N) => (s.pills[n] ?? []).map((pl, i) => <Pill key={i} x={10} y={50 + i * 26} text={pl.text} tone={pl.tone} />);
  const loads = shardLoads(idx);

  return (
    <Stage label="Điều phối xe công nghệ">
      <PhaseBar phase={s.phase} />
      {s.view === 'req' && <ReqView req={s.req} />}
      {s.view === 'est' && <EstView n={s.est} />}
      {s.view === 'naive' && <NaiveView n={s.naive} />}
      {s.view === 'grid' && <GridView ring={s.ring} mode={s.gridMode} rain={rain} />}
      {s.view === 'idx' && <IdxView idx={idx} />}
      {s.view === 'offer' && <OfferView offer={offer} dive={s.dive} />}
      {s.view === 'cost' && <CostView n={s.cost} />}
      {s.view === 'talk' && <TalkView n={s.talk} />}
      {s.view === 'arch' && (
        <>
          {WIRES.map(([a, b, f, t, tone]) =>
            on(a) && on(b) ? <Wire key={a + b} from={f} to={t} tone={tone} arrow="end" active={h(a) && h(b)} /> : null,
          )}
          {box('drivers', 'Tài xế', 'app, GPS', 'app', pills('drivers'))}
          {box('riders', 'Khách', 'đặt xe', 'app', pills('riders'))}
          {box('gw', 'Location GW', 'WS · đẩy lời mời', 'net', pills('gw'))}
          {box('kafka', 'Kafka', 'theo vùng', 'dns', pills('kafka'))}
          {box('api', 'Ride API', 'tạo cuốc', 'app')}
          {box(
            'geo',
            'Geo index',
            idx === 'h3' ? 'RAM · shard theo cell' : 'Redis GEO',
            'kernel',
            <Html x={6} y={46} w={138} h={168}>
              <table style={{ width: '100%', borderCollapse: 'collapse', ...mono, fontSize: 10.5 }}>
                <tbody>
                  {loads.slice(0, idx === 'h3' ? 7 : 5).map((x, i) => {
                    const down = s.shardDown === i;
                    const pc = Math.round((x.rps / x.cap) * 100);
                    return (
                      <tr key={x.id} style={{ borderTop: '1px solid var(--line-2)' }}>
                        <td style={{ padding: '1px 2px', whiteSpace: 'nowrap' }}>{idx === 'h3' ? x.id : x.id.replace('drivers:', '')}</td>
                        <td
                          style={{
                            padding: '1px 2px',
                            textAlign: 'right',
                            fontWeight: 700,
                            color: down || pc > 100 ? 'var(--c-danger)' : 'var(--c-ok)',
                          }}
                        >
                          {down ? 'chết' : `${pc}%`}
                        </td>
                      </tr>
                    );
                  })}
                  {idx === 'h3' && (
                    <tr>
                      <td style={{ padding: '1px 2px', color: 'var(--muted)' }}>… ×{E.replicas} bản</td>
                      <td />
                    </tr>
                  )}
                </tbody>
              </table>
            </Html>,
          )}
          {box('dispatch', 'Dispatch', 'tìm · xếp · mời', 'app', pills('dispatch'))}
          {box('eta', 'Routing / ETA', 'đồ thị + kẹt xe', 'dns', pills('eta'))}
          {box('surge', 'Surge', 'Flink · theo cell', 'danger', pills('surge'))}
          {box('trips', 'Trip DB', 'Postgres · CAS', 'ok', pills('trips'))}
          <Html x={630} y={60} w={320} h={390}>
            <div style={{ display: 'grid', gap: 8 }}>
              <MiniTable
                title="Số đo lúc này"
                tone="muted"
                head={[]}
                rows={s.metrics.map((m) => [m.k, <b style={{ color: `var(--c-${m.tone})` }}>{m.v}</b>])}
                empty="(chưa có số)"
              />
              <div style={{ ...card('muted'), fontSize: 13.5 }}>
                <div>
                  Index: <b>{idx === 'h3' ? 'H3 trong RAM' : 'Redis GEO / thành phố'}</b>
                </div>
                <div>
                  Mời: <b>{offer === 'seq' ? 'tuần tự' : offer === 'parallel' ? 'song song ×3' : 'theo lô 2 s'}</b>
                </div>
                <div>
                  Mưa giờ cao điểm: <b style={{ color: rain ? 'var(--c-danger)' : 'var(--c-ok)' }}>{rain ? 'có' : 'không'}</b>
                </div>
              </div>
            </div>
          </Html>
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

/* ================= Giải thích ================= */

function Explain() {
  return (
    <>
      <h2>1. Yêu cầu và SLO</h2>
      <p>
        Ứng dụng gọi xe ở nhiều nước: {fmt(E.drivers)} tài xế online lúc đỉnh, gửi vị trí mỗi {E.every} giây. Khách đặt xe phải nhận lời mời được gửi
        tới tài xế trong 3 giây, và không tài xế nào bị gán hai cuốc.
      </p>
      <ul>
        <li>
          <b>Chức năng</b>: nhận vị trí, tìm ứng viên quanh điểm đón, xếp theo ETA, mời/nhận trong 10 s, surge theo khu.
        </li>
        <li>
          <b>SLO</b>: tìm + xếp hạng p95 &lt; 300 ms; lời mời đầu tiên &lt; 3 s; vị trí không cũ quá 15 s; gán trùng = 0; dispatch 99,95% theo thành
          phố.
        </li>
        <li>
          <b>Hai loại dữ liệu</b>: vị trí là dữ liệu <b>mềm</b> (tự làm mới mỗi 3 s, mất được); cuốc xe là dữ liệu <b>cứng</b> (phải nhất quán, có
          RPO/RTO).
        </li>
      </ul>

      <h2>2. Ước lượng</h2>
      <table>
        <thead>
          <tr>
            <th>Đại lượng</th>
            <th>Phép tính</th>
            <th>Kết quả</th>
            <th>Hệ quả</th>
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
              <td>{r.so}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>3. Kiến trúc ngây thơ và chỗ gãy</h2>
      <p>
        Bảng <code>drivers</code> trong PostGIS, UPDATE mỗi vị trí, <code>ORDER BY geom &lt;-&gt; p LIMIT 10</code> khi đặt xe. Gãy vì: {fmt(E.ups)}{' '}
        UPDATE/s gấp {Math.round(E.ups / E.pgUpdates)} lần sức một primary (MVCC tạo phiên bản dòng mới, WAL ~{fmt(E.pgWalMBs)} MB/s, vacuum không theo
        kịp); đường chim bay chọn sai tài xế bên kia sông; không có gì ngăn hai cuốc cùng mời một tài xế.
      </p>

      <h2>4. Kiến trúc đề xuất</h2>
      <ol>
        <li>
          <b>Location gateway</b> ({E.gws} node, WebSocket/MQTT): nhận vị trí, đẩy lời mời xuống trên cùng kết nối.
        </li>
        <li>
          <b>Kafka</b> <code>driver-locations</code>, key = cell H3 res 5: giữ thứ tự theo vùng, giữ 1 giờ để dựng lại.
        </li>
        <li>
          <b>Geo index trong RAM</b>: shard theo cell cha bằng consistent hashing, {E.replicas} bản sao đọc độc lập cùng partition; bỏ gói có giờ GPS
          cũ.
        </li>
        <li>
          <b>Dispatch</b>: cell của điểm đón → vòng k tăng dần → lọc rảnh, tuổi &lt; 15 s → top {E.cands} → <b>routing matrix</b> → xếp theo ETA.
        </li>
        <li>
          <b>Mời</b>: lease <code>SET lock:driver:id ride NX PX 15000</code>; nhận → <code>UPDATE trips … WHERE status = 'OFFERING'</code>; unique index
          một cuốc đang chạy mỗi tài xế.
        </li>
        <li>
          <b>Surge</b>: Flink đếm cầu/cung theo cell, cửa sổ 5 phút, ghi hệ số vào Redis cho Ride API.
        </li>
      </ol>

      <h2>5. Đi sâu</h2>
      <h3>Index không gian: H3, geohash, quadtree</h3>
      <p>
        Geohash chia ô vuông theo tiền tố chuỗi: dễ dùng (Redis GEO dùng geohash 52 bit làm score), nhưng hàng xóm chéo xa hơn hàng xóm cạnh và ô biến
        dạng theo vĩ độ. H3 dùng lục giác: 6 hàng xóm cách đều, vòng k gần tròn, có phân cấp (cell cha/con) để chia shard và gộp dữ liệu surge.
        Quadtree tự chia theo mật độ, hợp cho dữ liệu ít thay đổi; với 1 triệu cập nhật/s, cấu trúc cố định như H3 rẻ hơn vì không phải tách/gộp
        node.
      </p>
      <h3>Gửi lời mời</h3>
      <table>
        <thead>
          <tr>
            <th>Cách</th>
            <th>Ghép (ví dụ)</th>
            <th>Ưu</th>
            <th>Nhược</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Tuần tự</td>
            <td>13 s</td>
            <td>Một tài xế một lời mời, công bằng cho tài xế</td>
            <td>Mỗi người không trả lời tốn 10 s</td>
          </tr>
          <tr>
            <td>Song song (3)</td>
            <td>3 s</td>
            <td>Nhanh</td>
            <td>Làm phiền tài xế, khoá 3 người, người nhanh tay thắng chứ không phải người gần</td>
          </tr>
          <tr>
            <td>Theo lô (2 s)</td>
            <td>5 s</td>
            <td>Tối ưu tổng ETA cho cả vùng (bài toán ghép cặp)</td>
            <td>Thêm độ trễ gom lô, phức tạp, khó giải thích</td>
          </tr>
        </tbody>
      </table>
      <h3>Khoá tài xế</h3>
      <p>
        Lease có TTL để dispatcher chết không giữ tài xế mãi; nhả khoá bằng Lua so value để không xoá nhầm khoá của người khác; và{' '}
        <b>unique index trong DB</b> là chốt cuối, vì khoá Redis không phải là đảm bảo tuyệt đối (failover Redis có thể mất khoá). Xem{' '}
        <a href="/courses/distributed-systems/distributed-lock">Distributed lock</a>.
      </p>

      <h2>6. Kịch bản lỗi</h2>
      <ul>
        <li>
          <b>Shard geo chết</b>: phân biệt "không trả lời" với "0 tài xế"; đọc bản sao; node mới replay Kafka 30 s (~5 s).
        </li>
        <li>
          <b>Vị trí cũ</b>: lọc tuổi &gt; 15 s, trừ điểm tuổi 5–15 s, so thứ tự bằng giờ GPS (đồng hồ máy có thể lệch), kiểm heartbeat trước khi mời.
        </li>
        <li>
          <b>Mất region</b>: geo-DNS sang region dự phòng; vị trí tự dựng lại sau vài giây; Trip DB sao chép bất đồng bộ (RPO vài giây), app gửi lại
          trạng thái cuốc với trip id idempotent; RTO 2–5 phút.
        </li>
        <li>
          <b>Reconnect storm</b>: {k(E.drivers)} app kết nối lại cùng lúc → backoff có jitter, gateway giới hạn tốc độ nhận kết nối mới, ưu tiên tài
          xế đang chở khách.
        </li>
      </ul>

      <h2>7. Chi phí</h2>
      <p>
        ~{usd(E.costTotal)}/tháng. Lớn nhất là routing ({usd(E.costEta)}) và truyền dữ liệu giữa AZ ({usd(E.costCrossAz)}). Giảm bằng: consumer đọc
        cùng AZ (rack-aware), nén batch, gửi thưa hơn khi tài xế đứng yên, chỉ tính ETA cho top ứng viên theo khoảng cách.
      </p>

      <h2>Vận hành: số cần nhìn</h2>
      <ul>
        <li>Tuổi vị trí p95 theo shard; consumer lag của Kafka theo partition.</li>
        <li>Thời gian tìm ứng viên, số vòng k trung bình, tỷ lệ "0 ứng viên" theo cell.</li>
        <li>Tỷ lệ lời mời hết giờ/từ chối; thời gian ghép p50/p95 theo thành phố.</li>
        <li>Lỗi unique_violation trên <code>one_active_trip_per_driver</code> (phải gần 0: nếu tăng là khoá Redis có vấn đề).</li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Lưu vị trí trong DB giao dịch.</b> Dữ liệu đổi mỗi 3 giây không cần ACID; nó cần ghi nhanh và hết hạn.
        </li>
        <li>
          <b>Shard theo thành phố.</b> Thành phố lớn thành shard nóng; thêm node không giúp.
        </li>
        <li>
          <b>Xếp theo khoảng cách.</b> Sông, đường một chiều, cầu vượt làm khoảng cách vô nghĩa.
        </li>
        <li>
          <b>Khoá không có hạn.</b> Dispatcher chết là tài xế "biến mất" khỏi hệ thống.
        </li>
        <li>
          <b>Tin timestamp từ thiết bị.</b> Kiểm tra khoảng thời gian hợp lý, dùng session + sequence cho thứ tự và giờ server nhận cho độ tươi.
        </li>
      </ul>

      <h2>Kiểm tra bằng tay</h2>
      <pre>
        <code>{`# H3: cell và vòng k (python, pip install h3)
python -c "import h3; c=h3.latlng_to_cell(10.7769,106.7009,8); print(c, len(h3.grid_disk(c,1)), len(h3.grid_disk(c,2)))"

# Redis: khoá tài xế, cuốc thứ hai nhận nil
redis-cli SET lock:driver:D2 r:901 NX PX 15000
redis-cli SET lock:driver:D2 r:902 NX PX 15000

# Redis GEO (cách một key mỗi thành phố)
redis-cli GEOADD drivers:hcm 106.70 10.77 d:42
redis-cli GEOSEARCH drivers:hcm FROMLONLAT 106.70 10.77 BYRADIUS 2 km ASC COUNT 5

-- Postgres: unique index chặn tài xế có hai cuốc đang chạy
UPDATE trips SET driver_id = 42, status = 'ACCEPTED' WHERE id = 902 AND status = 'OFFERING';
-- ERROR: duplicate key value violates unique constraint "one_active_trip_per_driver"

# Kafka: lag của consumer geo index
kafka-consumer-groups --bootstrap-server kafka:9092 --describe --group geo-index`}</code>
      </pre>

      <h2>Nếu phỏng vấn</h2>
      <ol>
        {TALK.map(([t, d]) => (
          <li key={t}>
            <b>{t}</b>: {d}
          </li>
        ))}
      </ol>

      <h2>Bài tập tự làm</h2>
      <p>
        Viết một geo index nhỏ: nhận vị trí giả lập 100.000 tài xế (mỗi 3 s) qua UDP hoặc Kafka, lưu <code>cell → tập tài xế</code> với H3 res 8, trả{' '}
        <code>GET /candidates?lat=&amp;lng=</code> bằng vòng k. Đo p99 khi tăng lên 300.000 cập nhật/s; sau đó chia 2 shard bằng consistent hashing
        và replay Kafka khi tắt một shard.
      </p>

      <h2>Liên kết bài khác</h2>
      <ul>
        <li>
          <a href="/courses/system-design/proximity-service">Proximity service</a>: tìm địa điểm gần, dữ liệu ít thay đổi.
        </li>
        <li>
          <a href="/courses/distributed-systems/consistent-hashing">Consistent hashing</a>, <a href="/courses/database/sharding">Sharding</a>.
        </li>
        <li>
          <a href="/courses/distributed-systems/distributed-lock">Distributed lock</a>, <a href="/courses/capstone/matchmaking">Ghép trận game</a>.
        </li>
        <li>
          <a href="/courses/infrastructure-devops/kafka">Kafka</a>, <a href="/courses/networking/websocket">WebSocket</a>.
        </li>
        <li>
          <a href="/courses/capstone/ticket-surge">Mở bán vé 2 triệu người</a>, <a href="/courses/capstone/live-comments">Bình luận livestream</a>.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'ride-dispatch',
  section: 'capstone',
  order: 931,
  level: 'Senior',
  title: 'Điều phối xe công nghệ: ghép khách với tài xế trong 3 giây',
  short: '1 triệu cập nhật vị trí/giây, chọn tài xế theo ETA, khoá tài xế và mưa giờ cao điểm',
  summary:
    'Ingest vị trí theo cell, tìm ứng viên, xếp hạng theo ETA, gửi lời mời tuần tự hay song song, khoá tài xế, timeout, surge pricing khi cung thiếu cầu và chịu lỗi khi một vùng chết.',
  code: [
    { name: 'dispatch', lang: 'go', source: '', variants: DISPATCH, caption: 'Nhận vị trí theo cell H3, nới vòng tìm ứng viên, xếp theo ETA, mời có lease' },
    { name: 'trips.sql', lang: 'sql', source: SQL, caption: 'Cuốc xe, CAS khi nhận, unique index chống gán trùng, bản PostGIS ngây thơ' },
    { name: 'capacity.txt', lang: 'text', source: CAP, caption: 'Ước lượng (tính trong code), Redis GEO và cấu hình' },
  ],
  inputs: [
    {
      key: 'idx',
      label: 'Geo index',
      type: 'select',
      options: [
        { value: 'h3', label: 'RAM, shard theo cell H3' },
        { value: 'redis', label: 'Redis GEO, một key mỗi thành phố' },
      ],
    },
    {
      key: 'offer',
      label: 'Gửi lời mời',
      type: 'select',
      options: [
        { value: 'seq', label: 'Tuần tự, 10 s mỗi tài xế' },
        { value: 'parallel', label: 'Song song 3 tài xế' },
        { value: 'batch', label: 'Theo lô 2 s, ghép tối ưu' },
      ],
    },
    { key: 'rain', label: 'Mưa giờ tan tầm', type: 'toggle', hint: 'Cầu gấp 2,4 lần, surge cao' },
    {
      key: 'incident',
      label: 'Sự cố',
      type: 'select',
      options: [
        { value: 'shard', label: 'Một shard geo index chết' },
        { value: 'stale', label: 'Vị trí cũ (vào hầm, app bị tắt nền)' },
        { value: 'region', label: 'Mất cả region' },
        { value: 'none', label: 'Không có' },
      ],
    },
  ],
  defaults: { idx: 'h3', offer: 'seq', rain: true, incident: 'shard' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Tài xế, khách, API, dispatch' },
    { tone: 'net', label: 'Gateway, vòng tìm kiếm, sông' },
    { tone: 'dns', label: 'Kafka, routing, giai đoạn hiện tại' },
    { tone: 'kernel', label: 'Geo index, khoá, lời mời' },
    { tone: 'ok', label: 'Ứng viên hợp lệ, Trip DB, an toàn' },
    { tone: 'danger', label: 'Surge, quá tải, sự cố, khách' },
  ],
};

export default lesson;
