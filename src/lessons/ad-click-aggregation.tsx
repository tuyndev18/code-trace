import type { CSSProperties, ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, MiniTable, Packet, Pill, Stage, Wire, textWidth, type PacketLayer } from '../viz/primitives';

/* ================================================================
   Code hiển thị
   ================================================================ */

const AGG: CodeFile['variants'] = {
  java: {
    file: 'ClickAgg.java',
    source: `// ClickAgg.java: job Flink đếm click theo (ad, phút): event time, chống trùng, exactly-once
env.enableCheckpointing(30_000, CheckpointingMode.EXACTLY_ONCE); // 30 s: offset + state chụp cùng lúc «ckpt»
WatermarkStrategy<Click> wm = WatermarkStrategy.<Click>forBoundedOutOfOrderness(Duration.ofSeconds(10)) «watermark»
    .withTimestampAssigner((c, ts) -> c.eventTimeMs()); // giờ click trên thiết bị, không phải giờ tới «watermark»
OutputTag<Click> tooLate = new OutputTag<>("too-late") {};

SingleOutputStreamOperator<AdCount> perMinute = env.fromSource(kafkaClicks, wm, "clicks")
    .keyBy(Click::clickId).filter(new SeenBefore())       // bỏ click_id đã thấy «dedupe»
    .keyBy(c -> c.adId() + "#" + Math.floorMod(c.clickId().hashCode(), 8)) // salt: 1 ad → 8 khoá «salt»
    .window(TumblingEventTimeWindows.of(Duration.ofMinutes(1))) «window»
    .allowedLateness(Duration.ofMinutes(1))               // muộn ≤ 1 phút: phát lại kết quả đã sửa «late»
    .sideOutputLateData(tooLate)                          // muộn hơn: ra luồng riêng cho batch «late»
    .aggregate(new CountAgg(), new TagWindow()) «window»
    .keyBy(AdCount::adMinute).process(new LatestPerSalt()); // tầng 2: cộng bản MỚI NHẤT của 8 salt «salt»

perMinute.sinkTo(new ClickHouseUpsertSink("ad_clicks_1m")); // ghi giá trị TUYỆT ĐỐI theo (ad, phút) «emit»
perMinute.getSideOutput(tooLate).sinkTo(lateTopic);
// Cách khác: KafkaSink 2PC, kết quả chỉ lộ ra khi checkpoint xong (consumer đọc read_committed)
KafkaSink.<AdCount>builder().setDeliveryGuarantee(DeliveryGuarantee.EXACTLY_ONCE) «ckpt»
    .setTransactionalIdPrefix("click-agg"); «ckpt»

class SeenBefore extends RichFilterFunction<Click> { «dedupe»
  private transient ValueState<Boolean> seen;             // nằm trong RocksDB, đi theo checkpoint «dedupe»
  @Override public void open(OpenContext ctx) {
    var d = new ValueStateDescriptor<>("seen", Boolean.class);
    d.enableTimeToLive(StateTtlConfig.newBuilder(Duration.ofMinutes(10)).build()); // không phình mãi «dedupe»
    seen = getRuntimeContext().getState(d);
  }
  @Override public boolean filter(Click c) throws Exception { «dedupe»
    if (seen.value() != null) return false; «dedupe»
    seen.update(true); «dedupe»
    return true;
  }
}

// SAI: mỗi click một UPDATE +1 vào Postgres «naive»
void naiveClick(long adId) { «naive»
  jdbc.update("UPDATE ad_stats SET clicks = clicks + 1 WHERE ad_id = ? AND minute = date_trunc('minute', now())", adId); «naive»
}
`,
  },
  go: {
    file: 'aggregator.go',
    source: `// aggregator.go: lõi logic của job đếm click, tự viết bằng franz-go
// (Flink làm sẵn mọi thứ dưới đây VÀ lưu seen/counts vào checkpoint; đây là để thấy bên trong)
const wmDelay = 10 * time.Second // watermark = giờ sự kiện lớn nhất − 10 s «watermark»
const lateness = time.Minute     // nhận muộn thêm 1 phút sau khi cửa sổ đóng «late»

func (a *Agg) OnClick(c Click) {
	if a.seen.Has(c.ClickID) { // click_id đã thấy trong 10 phút: bỏ «dedupe»
		return «dedupe»
	}
	a.seen.Put(c.ClickID, 10*time.Minute) «dedupe»
	if c.EventTime.After(a.maxTs) { «watermark»
		a.maxTs = c.EventTime «watermark»
	}
	wm := a.maxTs.Add(-wmDelay) «watermark»
	win := c.EventTime.Truncate(time.Minute) // cửa sổ theo GIỜ SỰ KIỆN «window»
	if !win.Add(time.Minute + lateness).After(wm) { // quá muộn: không sửa nữa «late»
		a.tooLate = append(a.tooLate, c) // → topic clicks-late, batch đối soát lo «late»
		return
	}
	salt := fnv32(c.ClickID) % 8 // cùng click_id → cùng salt → dedupe vẫn đúng «salt»
	a.counts[win][Key{c.AdID, salt}]++ «window»
	a.dirty[win] = true «window»
}

// Mỗi 30 s: phát kết quả VÀ commit offset trong CÙNG một Kafka transaction «ckpt»
func (a *Agg) Checkpoint(ctx context.Context, s *kgo.GroupTransactSession) error { «ckpt»
	if err := s.Begin(); err != nil { «ckpt»
		return err
	}
	for win := range a.dirty { «emit»
		for ad, n := range a.sumSalts(win) { // cộng 8 phần salt về 1 ad «emit,salt»
			s.Produce(ctx, adCount(ad, win, n), nil) // giá trị TUYỆT ĐỐI, không phải +n «emit»
		}
	}
	clear(a.dirty)
	_, err := s.End(ctx, kgo.TryCommit) // output + offset cùng thành công hoặc cùng huỷ «ckpt»
	return err
}

// SAI: mỗi click một UPDATE +1 vào Postgres «naive»
func naiveClick(ctx context.Context, db *pgxpool.Pool, adID int64) error { «naive»
	_, err := db.Exec(ctx, "UPDATE ad_stats SET clicks = clicks + 1 WHERE ad_id = $1 AND minute = date_trunc('minute', now())", adID) «naive»
	return err
}
`,
  },
  node: {
    file: 'aggregator.ts',
    source: `// aggregator.ts: lõi logic của job đếm click, tự viết bằng kafkajs
// (Flink làm sẵn mọi thứ dưới đây VÀ lưu seen/counts vào checkpoint; đây là để thấy bên trong)
const WM_DELAY = 10_000;   // watermark = giờ sự kiện lớn nhất − 10 s «watermark»
const LATENESS = 60_000;   // nhận muộn thêm 1 phút sau khi cửa sổ đóng «late»

export function onClick(a: Agg, c: Click) {
  if (a.seen.has(c.clickId)) return;          // click_id đã thấy trong 10 phút: bỏ «dedupe»
  a.seen.set(c.clickId, Date.now() + 600_000); «dedupe»
  a.maxTs = Math.max(a.maxTs, c.eventTime); «watermark»
  const wm = a.maxTs - WM_DELAY; «watermark»
  const win = c.eventTime - (c.eventTime % 60_000); // cửa sổ theo GIỜ SỰ KIỆN «window»
  if (win + 60_000 + LATENESS <= wm) {        // quá muộn: không sửa nữa «late»
    a.tooLate.push(c);                        // → topic clicks-late, batch đối soát lo «late»
    return;
  }
  const salt = fnv32(c.clickId) % 8;          // cùng click_id → cùng salt → dedupe vẫn đúng «salt»
  bump(a.counts, win, \`\${c.adId}#\${salt}\`); «window»
  a.dirty.add(win); «window»
}

// Mỗi 30 s: phát kết quả VÀ commit offset trong CÙNG một Kafka transaction «ckpt»
export async function checkpoint(a: Agg, producer: Producer, offsets: TopicOffsets[]) { «ckpt»
  const tx = await producer.transaction(); // producer có transactionalId, idempotent «ckpt»
  try {
    for (const win of a.dirty) { «emit»
      for (const [adId, n] of sumSalts(a.counts, win)) { // cộng 8 phần salt về 1 ad «emit,salt»
        await tx.send({ topic: "ad-counts", messages: [{ key: \`\${adId}:\${win}\`, value: JSON.stringify({ adId, win, n }) }] }); // giá trị TUYỆT ĐỐI «emit»
      }
    }
    await tx.sendOffsets({ consumerGroupId: "click-agg", topics: offsets }); «ckpt»
    await tx.commit();                       // output + offset cùng thành công «ckpt»
    a.dirty.clear();
  } catch (e) {
    await tx.abort();                        // hoặc cùng huỷ: lần sau đọc lại từ offset cũ «ckpt»
    throw e;
  }
}

// SAI: mỗi click một UPDATE +1 vào Postgres «naive»
export async function naiveClick(pool: Pool, adId: number) { «naive»
  await pool.query("UPDATE ad_stats SET clicks = clicks + 1 WHERE ad_id = $1 AND minute = date_trunc('minute', now())", [adId]); «naive»
}
`,
  },
  csharp: {
    file: 'Aggregator.cs',
    source: `// Aggregator.cs: lõi logic của job đếm click, tự viết bằng Confluent.Kafka
// (Flink làm sẵn mọi thứ dưới đây VÀ lưu seen/counts vào checkpoint; đây là để thấy bên trong)
static readonly TimeSpan WmDelay = TimeSpan.FromSeconds(10); // watermark = giờ sự kiện lớn nhất − 10 s «watermark»
static readonly TimeSpan Lateness = TimeSpan.FromMinutes(1); // nhận muộn thêm 1 phút «late»

public void OnClick(Click c)
{
    if (seen.TryGetValue(c.ClickId, out _)) return;          // click_id đã thấy: bỏ «dedupe»
    seen.Set(c.ClickId, true, TimeSpan.FromMinutes(10));     // MemoryCache có TTL «dedupe»
    if (c.EventTime > maxTs) maxTs = c.EventTime; «watermark»
    var wm = maxTs - WmDelay; «watermark»
    var win = c.EventTime.AddTicks(-(c.EventTime.Ticks % TimeSpan.TicksPerMinute)); // cửa sổ theo GIỜ SỰ KIỆN «window»
    if (win + TimeSpan.FromMinutes(1) + Lateness <= wm)      // quá muộn: không sửa nữa «late»
    {
        tooLate.Add(c);                                      // → topic clicks-late, batch lo «late»
        return;
    }
    var salt = Fnv32(c.ClickId) % 8;                         // cùng click_id → cùng salt «salt»
    counts.Bump(win, (c.AdId, salt)); «window»
    dirty.Add(win); «window»
}

// Mỗi 30 s: phát kết quả VÀ commit offset trong CÙNG một Kafka transaction «ckpt»
public void Checkpoint(IProducer<string, AdCount> producer, IConsumer<string, Click> consumer) «ckpt»
{
    producer.BeginTransaction(); «ckpt»
    foreach (var win in dirty) «emit»
        foreach (var (adId, n) in counts.SumSalts(win))      // cộng 8 phần salt về 1 ad «emit,salt»
            producer.Produce("ad-counts", new() { Key = $"{adId}:{win:HHmm}", Value = new(adId, win, n) }); // giá trị TUYỆT ĐỐI «emit»
    producer.SendOffsetsToTransaction(consumer.Position(consumer.Assignment), consumer.ConsumerGroupMetadata, TimeSpan.FromSeconds(10)); «ckpt»
    producer.CommitTransaction();                            // output + offset cùng thành công «ckpt»
    dirty.Clear();
}

// SAI: mỗi click một UPDATE +1 vào Postgres «naive»
public Task NaiveClick(NpgsqlDataSource db, long adId) => «naive»
    db.CreateCommand("UPDATE ad_stats SET clicks = clicks + 1 WHERE ad_id = $1 AND minute = date_trunc('minute', now())") «naive»
      .WithParam(adId).ExecuteNonQueryAsync(); «naive»
`,
  },
  rust: {
    file: 'aggregator.rs',
    source: `// aggregator.rs: lõi logic của job đếm click, tự viết bằng rdkafka
// (Flink làm sẵn mọi thứ dưới đây VÀ lưu seen/counts vào checkpoint; đây là để thấy bên trong)
const WM_DELAY_MS: i64 = 10_000; // watermark = giờ sự kiện lớn nhất − 10 s «watermark»
const LATENESS_MS: i64 = 60_000; // nhận muộn thêm 1 phút sau khi cửa sổ đóng «late»

impl Agg {
    fn on_click(&mut self, c: Click) {
        if self.seen.contains_key(&c.click_id) { return; } // click_id đã thấy: bỏ «dedupe»
        self.seen.insert(c.click_id.clone(), ());          // moka::Cache với TTL 10 phút «dedupe»
        self.max_ts = self.max_ts.max(c.event_time_ms); «watermark»
        let wm = self.max_ts - WM_DELAY_MS; «watermark»
        let win = c.event_time_ms - c.event_time_ms % 60_000; // cửa sổ theo GIỜ SỰ KIỆN «window»
        if win + 60_000 + LATENESS_MS <= wm {              // quá muộn: không sửa nữa «late»
            self.too_late.push(c);                         // → topic clicks-late, batch lo «late»
            return;
        }
        let salt = fnv32(&c.click_id) % 8;                 // cùng click_id → cùng salt «salt»
        *self.counts.entry((win, c.ad_id, salt)).or_default() += 1; «window»
        self.dirty.insert(win); «window»
    }

    // Mỗi 30 s: phát kết quả VÀ commit offset trong CÙNG một Kafka transaction «ckpt»
    fn checkpoint(&mut self, p: &BaseProducer, c: &BaseConsumer) -> KafkaResult<()> { «ckpt»
        p.begin_transaction()?; «ckpt»
        for win in self.dirty.drain() { «emit»
            for (ad, n) in sum_salts(&self.counts, win) { // cộng 8 phần salt về 1 ad «emit,salt»
                let v = format!("{{\\"ad\\":{ad},\\"win\\":{win},\\"n\\":{n}}}"); // giá trị TUYỆT ĐỐI «emit»
                p.send(BaseRecord::to("ad-counts").key(&format!("{ad}:{win}")).payload(&v)).map_err(|(e, _)| e)?; «emit»
            }
        }
        p.send_offsets_to_transaction(&c.position()?, &c.group_metadata().unwrap(), Duration::from_secs(10))?; «ckpt»
        p.commit_transaction(Duration::from_secs(10)) // output + offset cùng thành công «ckpt»
    }
}

// SAI: mỗi click một UPDATE +1 vào Postgres «naive»
async fn naive_click(db: &PgPool, ad_id: i64) -> sqlx::Result<()> { «naive»
    sqlx::query("UPDATE ad_stats SET clicks = clicks + 1 WHERE ad_id = $1 AND minute = date_trunc('minute', now())") «naive»
        .bind(ad_id).execute(db).await?; «naive»
    Ok(())
}
`,
  },
};

const SQL = `-- clicks.sql: ClickHouse (bảng tổng hợp, đối soát) + bản ngây thơ trên PostgreSQL
-- (1) NGÂY THƠ, PostgreSQL: mỗi click một UPDATE vào cùng một hàng
UPDATE ad_stats SET clicks = clicks + 1
 WHERE ad_id = 777 AND minute = date_trunc('minute', now());

-- (2) ClickHouse: sink ghi GIÁ TRỊ TUYỆT ĐỐI; ghi lại cùng khoá thì thay thế
CREATE TABLE ad_clicks_1m (
  ad_id    UInt64,
  minute   DateTime,          -- phút theo GIỜ SỰ KIỆN
  clicks   UInt64,
  version  UInt64             -- lần phát; bản mới hơn thắng khi merge
) ENGINE = ReplicatedReplacingMergeTree('/ch/{shard}/ad_clicks_1m', '{replica}', version)
PARTITION BY toYYYYMMDD(minute)
ORDER BY (ad_id, minute);

-- Đọc: FINAL gộp những bản cùng khoá chưa kịp merge
SELECT minute, clicks FROM ad_clicks_1m FINAL
 WHERE ad_id = 42 AND minute >= now() - INTERVAL 1 HOUR
 ORDER BY minute;

-- (3) SAI khi sink at-least-once: SummingMergeTree CỘNG mọi lần ghi
CREATE TABLE ad_clicks_sum (ad_id UInt64, minute DateTime, clicks UInt64)
ENGINE = SummingMergeTree ORDER BY (ad_id, minute);  -- replay = cộng 2 lần

-- (4) Đối soát mỗi giờ: đếm lại từ raw trên S3 rồi so với stream
--     raw phân vùng theo GIỜ SỰ KIỆN; uniqExact bỏ click_id trùng
SELECT ad_id, r.clicks AS batch, s.clicks AS stream,
       round(100 * (r.clicks - s.clicks) / r.clicks, 4) AS diff_pct
FROM (SELECT ad_id, uniqExact(click_id) AS clicks
        FROM s3('s3://ads-raw/clicks/dt=2026-11-30/hr=10/*.parquet')
       GROUP BY ad_id) AS r
JOIN (SELECT ad_id, sum(clicks) AS clicks FROM ad_clicks_1m FINAL
       WHERE minute >= '2026-11-30 10:00:00' AND minute < '2026-11-30 11:00:00'
       GROUP BY ad_id) AS s USING (ad_id)
WHERE abs(r.clicks - s.clicks) > 0.0001 * r.clicks;  -- lệch > 0,01%: báo động
`;

const SRC: Record<string, string> = { 'clicks.sql': SQL };

/** Tìm số dòng theo nội dung. 'a..b' = khoảng từ dòng chứa a tới dòng chứa b. */
function at(file: string, ...needles: string[]): string {
  const lines = SRC[file].split('\n');
  const find = (n: string, from = 0) => {
    const i = lines.findIndex((l, k) => k >= from && l.includes(n));
    if (i < 0) throw new Error(`${file}: không thấy "${n}"`);
    return i + 1;
  };
  const parts = needles.map((n) => {
    if (!n.includes('..')) return String(find(n));
    const [a, b] = n.split('..');
    const x = find(a);
    return `${x}-${find(b, x - 1)}`;
  });
  return `${file}:${parts.join(',')}`;
}

/* ================================================================
   Số liệu (tính thật)
   ================================================================ */

const fmt = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const k = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1).replace('.', ',')}M` : n >= 1000 ? `${(n / 1000).toFixed(n >= 1e4 ? 0 : 1).replace('.', ',')}k` : String(Math.round(n)));

const E = (() => {
  const perDay = 1e9;
  const avg = perDay / 86_400;
  const peak = 50_000;
  const evBytes = 200;
  const ingestMBs = (peak * evBytes) / 1e6;
  const rawDayGB = (perDay * evBytes) / 1e9;
  const kafkaTB = (rawDayGB * 7 * 3) / 1000;
  const partitions = 64;
  const perPart = peak / partitions;
  const s3YearTB = ((rawDayGB / 5) * 365) / 1000;
  const adMinutes = 150e6;
  const aggDayGB = (adMinutes * 40) / 1e9;
  const dedupeGB = (peak * 600 * 50) / 1e9;
  const slotCap = 10_000;
  const slots = Math.ceil((peak * 2) / slotCap);
  const tms = Math.ceil(slots / 4);
  return { perDay, avg, peak, evBytes, ingestMBs, rawDayGB, kafkaTB, partitions, perPart, s3YearTB, adMinutes, aggDayGB, dedupeGB, slotCap, slots, tms };
})();

const EST_ROWS = [
  { what: 'Click/s', calc: `1 tỷ ÷ 86.400 s; cao điểm ×4`, val: `≈ ${k(E.avg)}/s TB · ${k(E.peak)}/s đỉnh`, so: 'Không ghi DB từng click: cần log (Kafka) + stream' },
  { what: 'Băng thông vào', calc: `${k(E.peak)}/s × ${E.evBytes} B`, val: `≈ ${E.ingestMBs} MB/s`, so: 'Nhỏ. Cái khó là đếm ĐÚNG, không phải chở dữ liệu' },
  { what: 'Kafka', calc: `${E.rawDayGB} GB/ngày × 7 ngày × RF 3`, val: `≈ ${E.kafkaTB.toFixed(1)} TB`, so: `6 broker, ${E.partitions} partition (~${Math.round(E.perPart)} msg/s mỗi cái)` },
  { what: 'Raw trên S3', calc: `${E.rawDayGB} GB ÷ 5 (Parquet) × 365`, val: `≈ ${E.s3YearTB.toFixed(1)} TB/năm`, so: 'Rẻ: giữ để đối soát, tính lại, giải quyết khiếu nại' },
  { what: 'Bảng tổng hợp', calc: `${E.adMinutes / 1e6} triệu (ad, phút)/ngày × 40 B`, val: `≈ ${E.aggDayGB} GB/ngày thô`, so: 'ClickHouse nén ~10×: vài trăm MB/ngày, query nhanh' },
  { what: 'State chống trùng', calc: `${k(E.peak)}/s × 600 s × 50 B`, val: `≈ ${E.dedupeGB} GB`, so: 'Vừa RocksDB của Flink; TTL 10 phút giữ nó không phình' },
  { what: 'Flink', calc: `${k(E.peak)}/s × 2 ÷ ${k(E.slotCap)}/s mỗi slot`, val: `${E.slots} slot → ${E.tms} TaskManager`, so: 'Parallelism 16 cho dễ chia 64 partition' },
];

/* ================================================================
   Mô phỏng thời gian sự kiện (một quảng cáo, ad 42)
   ================================================================ */

type TimeMode = 'event' | 'strict' | 'processing';
type Delivery = 'idem' | 'txn' | 'atleast';

interface Ev {
  id: string;
  ev: number; // giây kể từ 10:00:00 theo giờ sự kiện
  arr: number; // giây kể từ 10:00:00 lúc tới Flink
}
const EVS: Ev[] = [
  { id: 'a1', ev: 5, arr: 6 },
  { id: 'a2', ev: 22, arr: 23 },
  { id: 'a3', ev: 41, arr: 43 },
  { id: 'a4', ev: 57, arr: 62 },
  { id: 'a5', ev: 66, arr: 67 },
  { id: 'a6', ev: 74, arr: 75 },
  { id: 'a7', ev: 88, arr: 89 },
  { id: 'L1', ev: 48, arr: 100 },
  { id: 'a8', ev: 105, arr: 106 },
  { id: 'a9', ev: 118, arr: 119 },
  { id: 'a10', ev: 131, arr: 132 },
  { id: 'a11', ev: 150, arr: 151 },
  { id: 'L2', ev: 52, arr: 170 },
  { id: 'a12', ev: 178, arr: 179 },
  { id: 'a13', ev: 192, arr: 193 },
];
const WM_D = 10;
const TRUTH = [0, 1, 2].map((w) => EVS.filter((e) => Math.floor(e.ev / 60) === w).length);

type EvStatus = 'ok' | 'late' | 'drop' | 'wrong';
interface TimeSim {
  wm: number;
  cnt: number[];
  emitted: (number | null)[];
  fires: number[];
  status: Record<string, EvStatus>;
  dropped: number;
}

function simTime(mode: TimeMode, tNow: number): TimeSim {
  const lateness = mode === 'event' ? 60 : 0;
  const cnt = [0, 0, 0, 0];
  const emitted: (number | null)[] = [null, null, null, null];
  const fires = [0, 0, 0, 0];
  const status: Record<string, EvStatus> = {};
  let maxEv = -1e9;
  let dropped = 0;
  for (const e of EVS) {
    if (e.arr > tNow) break;
    if (mode === 'processing') {
      const w = Math.floor(e.arr / 60);
      cnt[w]++;
      status[e.id] = Math.floor(e.ev / 60) === w ? 'ok' : 'wrong';
      continue;
    }
    const wmBefore = maxEv - WM_D;
    const w = Math.floor(e.ev / 60);
    const end = (w + 1) * 60;
    if (wmBefore >= end + lateness) {
      status[e.id] = 'drop';
      dropped++;
    } else {
      cnt[w]++;
      if (wmBefore >= end) {
        status[e.id] = 'late';
        emitted[w] = cnt[w];
        fires[w]++;
      } else status[e.id] = 'ok';
    }
    maxEv = Math.max(maxEv, e.ev);
    const wm = maxEv - WM_D;
    for (let i = 0; i < 4; i++) {
      if (emitted[i] === null && wm >= (i + 1) * 60) {
        emitted[i] = cnt[i];
        fires[i]++;
      }
    }
  }
  if (mode === 'processing') {
    for (let i = 0; i < 4; i++) if (tNow >= (i + 1) * 60) {
      emitted[i] = cnt[i];
      fires[i] = 1;
    }
  }
  return { wm: mode === 'processing' ? tNow : maxEv - WM_D, cnt, emitted, fires, status, dropped };
}

const clock = (sec: number) => {
  const s = Math.max(0, Math.round(sec));
  return `10:${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

/* ================================================================
   Mô hình trạng thái
   ================================================================ */

type Node = 'user' | 'tracker' | 'kafka' | 'flink' | 'ch' | 'bill' | 's3' | 'spark';
type View = 'req' | 'est' | 'naive' | 'arch' | 'time' | 'eos' | 'hot' | 'recon' | 'cost' | 'pv';

interface Stat {
  v: string;
  tone: Tone;
}
interface Pk {
  key: string;
  at: Node;
  layers: PacketLayer[];
  caption?: string;
  dy?: number;
}
type OffS = 'wait' | 'done' | 'ckpt' | 'replay' | 'gone';
interface S {
  phase: number;
  view: View;
  req: number;
  est: number;
  naive: number;
  shown: Node[];
  hl: Node[];
  pkts: Pk[];
  parts: number[];
  flinkRows: string[];
  chRows: string[][];
  chTone: Tone;
  tNow: number;
  timeTable: boolean;
  offs: OffS[];
  ckptAt: number;
  eosState: string[][];
  eosCkpt: string[][];
  eosSink: string[][];
  eosSinkTone: Tone;
  eosRead: Stat;
  eosCmp: boolean;
  eosCrash: boolean;
  hotLoads: number[];
  hotCpu: number[];
  hotSalt: boolean;
  recon: number;
  cost: number;
  tiles: { rate: Stat; lag: Stat; val: Stat; dup: Stat; fresh: Stat };
  status: Stat;
}

const st = (v: string, tone: Tone = 'muted'): Stat => ({ v, tone });
const PHASES = ['Yêu cầu', 'Ước lượng', 'Ngây thơ', 'Kiến trúc', 'Thời gian', 'Không trùng', 'Sự cố', 'Chi phí'];

const TIME_NAME: Record<TimeMode, string> = {
  event: 'Event time + watermark + cho muộn 1 phút',
  strict: 'Event time + watermark, không cho muộn',
  processing: 'Processing time (giờ tới máy)',
};
const DEL_NAME: Record<Delivery, string> = {
  idem: 'Chống trùng + sink idempotent (upsert)',
  txn: 'Chống trùng + sink 2PC (Kafka transaction)',
  atleast: 'At-least-once, sink cộng dồn',
};

const parseTime = (v: unknown): TimeMode => (v === 'strict' || v === 'processing' ? v : 'event');
const parseDel = (v: unknown): Delivery => (v === 'txn' || v === 'atleast' ? v : 'idem');

/* Offsets trên partition p7 cho phần exactly-once: 1000..1009, 1003 và 1004 là cùng click c-7f2 */
const OFFS = ['c-1a', 'c-2b', 'c-3c', 'c-7f2', 'c-7f2', 'c-5e', 'c-6f', 'c-8g', 'c-9h', 'c-0i'];

function build(inputs: Record<string, unknown>) {
  const time = parseTime(inputs.time);
  const del = parseDel(inputs.delivery);
  const crash = inputs.crash === true;
  const hot = inputs.hot === true;
  const dedupe = del !== 'atleast';
  const uniq = dedupe ? 9 : 10;

  const r = recorder<S>({
    phase: 0,
    view: 'req',
    req: 0,
    est: 0,
    naive: 0,
    shown: [],
    hl: [],
    pkts: [],
    parts: [0.8, 0.7, 0.9, 0.8, 0.7, 0.8, 0.9, 0.8],
    flinkRows: [],
    chRows: [],
    chTone: 'kernel',
    tNow: 0,
    timeTable: false,
    offs: OFFS.map(() => 'wait' as OffS),
    ckptAt: -1,
    eosState: [],
    eosCkpt: [],
    eosSink: [],
    eosSinkTone: 'kernel',
    eosRead: st('—'),
    eosCmp: false,
    eosCrash: false,
    hotLoads: [0.8, 0.7, 0.9, 0.8, 0.7, 0.8, 0.9, 0.8],
    hotCpu: [8, 7, 9, 8, 7, 8, 9, 8],
    hotSalt: false,
    recon: 0,
    cost: 0,
    tiles: { rate: st('—'), lag: st('—'), val: st('—'), dup: st('—'), fresh: st('—') },
    status: st('Đề bài: đếm click để tính tiền nhà quảng cáo'),
  });
  const s = r.state;
  const say = (v: string, tone: Tone = 'muted') => {
    s.status = { v, tone };
  };

  /* ---------------- 1. Yêu cầu ---------------- */
  r.step({
    title: 'Đề bài: 1 tỷ click mỗi ngày, mỗi click là tiền',
    note: (
      <>
        <p>
          Nền tảng quảng cáo tính tiền theo <b>CPC</b> (cost per click). Mỗi ngày có khoảng <b>1 tỷ click</b>. Nhà quảng cáo xem dashboard
          click theo từng phút, và cuối mỗi giờ hệ thống chốt số click để trừ ngân sách và xuất hoá đơn.
        </p>
        <p>
          Đếm thiếu là mất tiền của mình. Đếm thừa là thu sai tiền của khách, và khách sẽ kiện. Vì vậy câu hỏi chính của bài không phải "đếm
          nhanh" mà là <b>đếm đúng, chứng minh được là đúng</b>.
        </p>
        <p>
          Bạn đang xem: thời gian = <b>{TIME_NAME[time]}</b>, giao nhận = <b>{DEL_NAME[del]}</b>
          {crash ? ', có Flink chết giữa chừng' : ''}
          {hot ? ', có quảng cáo viral' : ''}. Đổi trong Inputs.
        </p>
      </>
    ),
    log: log.app('đề bài: ad click aggregation, 1B click/ngày'),
  });

  r.step(
    {
      title: 'Yêu cầu chức năng',
      note: (
        <>
          <p>
            Người dùng bấm quảng cáo → trình duyệt gọi <code>/c/&#123;click_id&#125;</code> của click tracker → tracker ghi nhận rồi trả{' '}
            <code>302</code> sang trang đích. <code>click_id</code> do server sinh lúc hiển thị quảng cáo và ký kèm, nên một lần bấm chỉ có
            một id dù trình duyệt gửi lại bao nhiêu lần.
          </p>
          <p>Đầu ra: số click theo (ad, phút), truy vấn được theo giờ, ngày, campaign; số chốt mỗi giờ để tính tiền.</p>
        </>
      ),
      log: log.app('chức năng: ghi click, đếm theo (ad, phút), chốt theo giờ'),
    },
    () => {
      s.req = 1;
    },
  );

  r.step(
    {
      title: 'Yêu cầu phi chức năng: SLO',
      note: (
        <>
          <p>
            Redirect phải nhanh (p99 &lt; 50 ms): người dùng đang chờ trang đích. Dashboard được phép trễ tới <b>2 phút</b>. Số tính tiền được
            phép chốt muộn hơn (sau 1 giờ) nhưng phải lệch <b>dưới 0,01%</b> so với sự thật.
          </p>
          <p>
            Hai yêu cầu "nhanh" và "chính xác" có hạn chót khác nhau. Đây là gợi ý quan trọng: ta có thể dùng <b>một đường nhanh gần đúng</b>{' '}
            cho dashboard và <b>một đường chậm chính xác</b> để đối soát hoá đơn.
          </p>
        </>
      ),
      log: log.app('SLO: redirect p99<50ms · tươi ≤2 phút · lệch hoá đơn <0,01%'),
    },
    () => {
      s.req = 2;
      say('Nhanh cho dashboard, chính xác cho hoá đơn: hai hạn chót khác nhau', 'app');
    },
  );

  /* ---------------- 2. Ước lượng ---------------- */
  r.step(
    {
      title: `Ước lượng: ${k(E.avg)} click/s trung bình, ${k(E.peak)}/s cao điểm`,
      note: (
        <>
          <p>
            1 tỷ chia 86.400 giây ≈ <b>{fmt(E.avg)} click/s</b>. Lưu lượng quảng cáo theo giờ người dùng thức, nên đỉnh tối khoảng ×4:{' '}
            <b>{fmt(E.peak)}/s</b>. Mỗi sự kiện ~{E.evBytes} byte (click_id, ad_id, campaign, thời điểm, IP, user agent) →{' '}
            {E.ingestMBs} MB/s.
          </p>
          <p>Băng thông nhỏ. Con số đáng sợ là 50.000 lần ghi mỗi giây nếu mỗi click là một câu UPDATE.</p>
        </>
      ),
      log: log.app(`${fmt(E.avg)}/s TB · ${fmt(E.peak)}/s đỉnh · ${E.ingestMBs} MB/s`),
    },
    () => {
      s.phase = 1;
      s.view = 'est';
      s.est = 2;
      s.tiles.rate = st(`${k(E.peak)}/s đỉnh`, 'app');
    },
  );

  r.step(
    {
      title: 'Ước lượng: lưu trữ',
      note: (
        <>
          <p>
            Kafka giữ 7 ngày để có thể chạy lại: {E.rawDayGB} GB × 7 × 3 bản sao ≈ <b>{E.kafkaTB.toFixed(1)} TB</b>. Raw đẩy sang S3 dạng
            Parquet (nén ~5×), giữ lâu dài: ~{E.s3YearTB.toFixed(1)} TB/năm, rẻ.
          </p>
          <p>
            Bảng tổng hợp nhỏ hơn nhiều: chỉ những (ad, phút) có click, ~{E.adMinutes / 1e6} triệu hàng/ngày. Đó là thứ dashboard đọc, nên
            chọn kho <b>cột</b> (ClickHouse) để quét theo khoảng thời gian thật nhanh.
          </p>
        </>
      ),
      log: log.app(`kafka ≈ ${E.kafkaTB.toFixed(1)} TB · s3 ≈ ${E.s3YearTB.toFixed(1)} TB/năm`),
    },
    () => {
      s.est = 5;
    },
  );

  r.step(
    {
      title: `Ước lượng: ${E.slots} slot Flink, state chống trùng ${E.dedupeGB} GB`,
      note: (
        <>
          <p>
            Chống trùng cần nhớ mọi click_id trong 10 phút gần nhất: {fmt(E.peak)} × 600 × ~50 byte ≈ <b>{E.dedupeGB} GB</b>, chia cho các
            máy. Vừa RocksDB, và checkpoint chỉ mất vài giây vì Flink chụp tăng dần (incremental).
          </p>
          <p>
            Một slot xử lý thoải mái ~{fmt(E.slotCap)} sự kiện/s (giải mã, tra state, cộng). Gấp đôi đỉnh để dư cho lúc bắt kịp sau sự cố →{' '}
            <b>{E.slots} slot</b>, tức {E.tms} TaskManager × 4 slot.
          </p>
        </>
      ),
      log: log.ok(`flink ${E.slots} slot · dedupe state ${E.dedupeGB} GB`),
    },
    () => {
      s.est = 7;
      say('Đủ số: ghi từng click vào DB là hết đường; cần log + stream', 'ok');
    },
  );

  /* ---------------- 3. Ngây thơ ---------------- */
  r.step(
    {
      title: 'Thiết kế ngây thơ: mỗi click một UPDATE +1',
      note: (
        <>
          <p>
            Cách đầu tiên ai cũng nghĩ ra: click tracker chạy <code>UPDATE ad_stats SET clicks = clicks + 1</code> vào Postgres. Ở 500 click/s
            nó chạy tốt. Ở {fmt(E.peak)}/s, một Postgres primary chỉ chịu cỡ 10.000 lần ghi nhỏ mỗi giây (WAL, fsync, index).
          </p>
          <p>
            Tệ hơn: quảng cáo viral 777 nhận 15.000 click/s, tất cả UPDATE <b>cùng một hàng</b>. Hàng đó bị khoá lần lượt, mỗi lần ~1 ms → trần
            ~1.000/s cho hàng đó. Hàng đợi khoá dài ra, connection pool cạn, redirect của <b>mọi</b> quảng cáo chậm theo.
          </p>
        </>
      ),
      code: 'agg:@naive',
      log: log.warn('UPDATE ad_stats: 50k/s vào 1 primary · hàng 777: lock wait 900 ms'),
    },
    () => {
      s.phase = 2;
      s.view = 'naive';
      s.naive = 1;
      s.tiles.rate = st(`${k(E.peak)}/s`, 'danger');
      s.tiles.lag = st('lock wait 900 ms', 'danger');
      say('Một primary, một hàng nóng: trần ~1.000 UPDATE/s cho quảng cáo viral', 'danger');
    },
  );

  r.step(
    {
      title: 'Chỗ gãy thứ hai: timeout → thử lại → đếm 2 lần',
      note: (
        <>
          <p>
            UPDATE chờ khoá quá 2 s thì tracker timeout và <b>thử lại</b>. Nhưng câu UPDATE cũ có thể đã commit: click bị cộng 2 lần. Không có
            click_id nào được lưu, nên <b>không có cách nào biết</b> lần nào trùng.
          </p>
          <p>
            Thêm nữa: <code>now()</code> là giờ server lúc UPDATE chạy, không phải giờ người dùng bấm. Và khi khách khiếu nại "tôi bị tính
            12.000 click", ta chỉ có một con số, không có dữ liệu gốc để đếm lại. Ba bài học: <b>giữ raw event</b>, <b>đếm theo giờ sự kiện</b>
            , <b>chống trùng bằng id</b>.
          </p>
        </>
      ),
      code: at('clicks.sql', 'UPDATE ad_stats..date_trunc'),
      log: log.warn('timeout → retry → +2 · không có raw để đối soát'),
    },
    () => {
      s.naive = 2;
      s.tiles.dup = st('không biết', 'danger');
      s.tiles.val = st('sai, không kiểm được', 'danger');
      say('Không raw event, không click_id, không event time: không chứng minh được hoá đơn', 'danger');
    },
  );

  /* ---------------- 4. Kiến trúc ---------------- */
  r.step(
    {
      title: 'Kiến trúc ①: click tracker chỉ ghi log rồi redirect',
      note: (
        <>
          <p>
            Tracker không đếm gì cả. Nó kiểm tra chữ ký của click_id, gắn thêm giờ server, gửi sự kiện vào Kafka, rồi trả <code>302</code>.
            Không còn DB trên đường nóng: redirect chỉ chờ Kafka ack (~5 ms).
          </p>
          <p>
            Producer bật <code>acks=all</code> + <code>enable.idempotence=true</code>: broker ghi đủ bản sao mới ack, và producer tự thử lại
            mà <b>không tạo bản trùng</b> trong Kafka (broker khử trùng theo producer id + số thứ tự).
          </p>
        </>
      ),
      log: log.app('+ click tracker ×12 · acks=all · idempotent producer'),
    },
    () => {
      s.phase = 3;
      s.view = 'arch';
      s.shown = ['user', 'tracker'];
      s.hl = ['user', 'tracker'];
      s.pkts = [{ key: 'c1', at: 'tracker', layers: [{ text: 'GET', tone: 'app' }, { text: '/c/c-7f2', tone: 'net' }], caption: '302 → trang đích' }];
      s.tiles = { rate: st(`${k(E.peak)}/s`, 'app'), lag: st('—'), val: st('—'), dup: st('—'), fresh: st('—') };
      say('Đường nóng chỉ còn: kiểm chữ ký → gửi Kafka → 302', 'app');
    },
  );

  r.step(
    {
      title: `Kiến trúc ②: Kafka topic clicks, ${E.partitions} partition, key = ad_id`,
      note: (
        <>
          <p>
            Kafka là <b>log bền, đọc lại được</b>: mọi thứ phía sau có thể chạy lại từ một offset cũ. Đây là điều kiện đầu tiên của
            exactly-once: nguồn phải replay được.
          </p>
          <p>
            Key = <code>ad_id</code>: mọi click của một quảng cáo vào cùng partition, giữ thứ tự và tiện gom nhóm. {E.partitions} partition cho
            ~{Math.round(E.perPart)} msg/s mỗi cái lúc đỉnh, dư chỗ để tăng consumer. Cái giá của key = ad_id sẽ lộ ra khi có quảng cáo viral.
          </p>
        </>
      ),
      log: log.app(`+ kafka clicks: ${E.partitions} partition · RF 3 · giữ 7 ngày`),
    },
    () => {
      s.shown.push('kafka');
      s.hl = ['tracker', 'kafka'];
      s.pkts = [{ key: 'c1', at: 'kafka', layers: [{ text: 'p7', tone: 'kernel' }, { text: 'ad 42 · c-7f2', tone: 'app' }], caption: 'offset 1003' }];
      say('Log bền + đọc lại được = nền móng cho đếm đúng', 'ok');
    },
  );

  r.step(
    {
      title: 'Kiến trúc ③: Flink: chống trùng → cửa sổ 1 phút → sink',
      note: (
        <>
          <p>
            Job Flink đọc <code>clicks</code>, làm ba việc: <b>①</b> bỏ click_id đã thấy (state có TTL 10 phút), <b>②</b> gom theo ad_id vào{' '}
            <b>cửa sổ tumbling 1 phút theo giờ sự kiện</b>, <b>③</b> khi cửa sổ đóng thì ghi số đếm ra ClickHouse.
          </p>
          <p>
            Mỗi 30 giây Flink chụp <b>checkpoint</b>: offset Kafka đang đọc + toàn bộ state (tập click_id, số đếm dở) lưu lên S3. Chết thì
            quay về checkpoint gần nhất và đọc lại từ offset đã lưu.
          </p>
        </>
      ),
      code: 'agg:@dedupe,@window',
      log: log.app(`+ flink: ${E.slots} slot · checkpoint 30 s → S3`),
    },
    () => {
      s.shown.push('flink');
      s.hl = ['kafka', 'flink'];
      s.flinkRows = ['① dedupe click_id · TTL 10′', '② keyBy ad → cửa sổ 1′', '③ sink → ClickHouse'];
      s.pkts = [{ key: 'c1', at: 'flink', layers: [{ text: 'ad 42', tone: 'app' }, { text: 'win 10:00', tone: 'dns' }] }];
      s.tiles.lag = st('0', 'ok');
      say('Flink giữ state và checkpoint; offset đi cùng state', 'app');
    },
  );

  r.step(
    {
      title: 'Kiến trúc ④: ClickHouse cho dashboard, S3 + batch cho đối soát',
      note: (
        <>
          <p>
            Kết quả mỗi phút vào <b>ClickHouse</b> (bảng <code>ReplacingMergeTree</code>, khoá (ad_id, minute)): dashboard quét 30 ngày của một
            campaign dưới 1 giây. Song song, Kafka Connect đổ raw sang <b>S3</b> theo giờ sự kiện.
          </p>
          <p>
            Mỗi giờ, một job batch (Spark hoặc ClickHouse đọc thẳng S3) đếm lại từ raw và so với stream. Đây là kiểu <b>Lambda</b>: đường
            stream nhanh cho dashboard, đường batch chậm mà chắc cho hoá đơn.
          </p>
        </>
      ),
      code: at('clicks.sql', 'CREATE TABLE ad_clicks_1m..ORDER BY (ad_id, minute)'),
      log: log.app('+ clickhouse ad_clicks_1m · + s3 raw · + batch đối soát mỗi giờ'),
    },
    () => {
      s.shown.push('ch', 'bill', 's3', 'spark');
      s.hl = ['flink', 'ch', 's3', 'spark', 'bill'];
      s.chRows = [
        ['42', '09:58', '7'],
        ['42', '09:59', '6'],
        ['777', '09:59', '412'],
      ];
      s.pkts = [];
      s.tiles.fresh = st('~70 s', 'ok');
      say('Đủ hộp: tracker → Kafka → Flink → ClickHouse, và raw → S3 → đối soát', 'ok');
    },
  );

  r.step(
    {
      title: 'Một click đi hết đường: ~70 giây tới dashboard',
      note: (
        <>
          <p>
            Click c-7f2 lúc 10:00:22 → Kafka (5 ms) → Flink đọc ngay, cộng vào cửa sổ 10:00. Cửa sổ chỉ đóng khi <b>watermark</b> vượt 10:01:00
            (phần sau giải thích), tức khoảng 10:01:10. Sink ghi, ClickHouse thấy sau vài giây.
          </p>
          <p>
            Độ tươi ~70 s, trong SLO 2 phút. Muốn nhanh hơn thì phát kết quả tạm mỗi 10 s (early firing) trước khi cửa sổ đóng: dashboard nhanh
            hơn, đổi lại phải chịu số liệu "đang chạy".
          </p>
        </>
      ),
      code: 'agg:@emit',
      log: log.ok('click 10:00:22 → dashboard ~10:01:12'),
    },
    () => {
      s.hl = ['flink', 'ch'];
      s.chRows = [
        ['42', '09:59', '6'],
        ['42', '10:00', '6'],
        ['777', '10:00', '15.320'],
      ];
      s.chTone = 'ok';
      s.pkts = [{ key: 'c1', at: 'ch', layers: [{ text: 'ad 42', tone: 'app' }, { text: '10:00 = 6', tone: 'ok' }], caption: '~10:01:12' }];
      s.tiles.val = st('6', 'ok');
      s.tiles.fresh = st('~70 s', 'ok');
    },
  );

  /* ---------------- 5. Thời gian ---------------- */
  const sim62 = simTime(time, 62);
  r.step(
    {
      title: 'Đi sâu ①: hai đồng hồ: giờ sự kiện và giờ tới',
      note: (
        <>
          <p>
            Mỗi đường nối một click từ <b>giờ bấm</b> (trục trên, event time) tới <b>giờ tới Flink</b> (trục dưới, processing time). Phần lớn
            tới sau 1–2 giây. Click a4 bấm lúc 10:00:57 nhưng tới lúc 10:01:02: nó thuộc phút 10:00, dù tới trong phút 10:01.
          </p>
          <p>
            Đang chọn: <b>{TIME_NAME[time]}</b>.{' '}
            {time === 'processing'
              ? 'Cửa sổ chia theo giờ tới (vạch xanh ở trục dưới), nên a4 bị đếm vào phút 10:01.'
              : 'Cửa sổ chia theo giờ bấm (dải ở trục trên), nên a4 vẫn vào phút 10:00.'}
          </p>
        </>
      ),
      code: time === 'processing' ? 'agg:@window' : 'agg:@watermark,@window',
      log: log.app('a4: bấm 10:00:57 · tới 10:01:02'),
    },
    () => {
      s.phase = 4;
      s.view = 'time';
      s.tNow = 62;
      s.tiles.val = st(String(sim62.cnt[0]), 'app');
      say(time === 'processing' ? 'Processing time: a4 rơi sang phút sau' : 'Event time: a4 vẫn ở phút 10:00', time === 'processing' ? 'danger' : 'ok');
    },
  );

  const sim75 = simTime(time, 75);
  r.step(
    {
      title: time === 'processing' ? 'Processing time: cửa sổ đóng đúng 10:01:00 theo đồng hồ máy' : 'Watermark vượt 10:01:00: cửa sổ 10:00 phát kết quả',
      note:
        time === 'processing' ? (
          <>
            <p>
              Cửa sổ đóng khi đồng hồ máy chạm 10:01:00, phát <b>{sim75.emitted[0]}</b>. Đơn giản, không phải chờ ai. Nhưng con số phụ thuộc
              vào <b>lúc dữ liệu tới</b>: mạng chậm, consumer lag, hay chạy lại sau sự cố đều ra số khác. Cùng dữ liệu, hai lần chạy, hai kết
              quả: không dùng để tính tiền được.
            </p>
          </>
        ) : (
          <>
            <p>
              Flink không biết còn click nào của phút 10:00 đang trên đường. <b>Watermark</b> là lời hứa: "giờ sự kiện ≤ W đã tới đủ". Ở đây W
              = giờ sự kiện lớn nhất đã thấy − 10 s. Khi a6 (bấm 10:01:14) tới, W = 10:01:04 ≥ 10:01:00 → cửa sổ 10:00 đóng, phát{' '}
              <b>{sim75.emitted[0]}</b>.
            </p>
            <p>
              10 giây là đánh đổi: lớn hơn thì ít click bị muộn hơn nhưng dashboard trễ hơn; nhỏ hơn thì ngược lại. Chọn theo phân bố độ trễ
              đo được (p99 của <i>arrival − event</i>).
            </p>
          </>
        ),
      code: time === 'processing' ? 'agg:@window' : 'agg:@watermark',
      log: log.app(`cửa sổ 10:00 phát ${sim75.emitted[0]} lúc ${time === 'processing' ? '10:01:00' : clock(75)}`),
    },
    () => {
      s.tNow = 75;
      s.tiles.val = st(String(sim75.emitted[0]), 'app');
      s.tiles.fresh = st(time === 'processing' ? '~60 s' : '~70 s', 'ok');
    },
  );

  const sim100 = simTime(time, 100);
  const l1 = sim100.status.L1;
  r.step(
    {
      title: 'Click L1 tới muộn 52 giây, sau khi cửa sổ đã đóng',
      note: (
        <>
          <p>
            L1 bấm lúc 10:00:48 trên điện thoại mất sóng, tới lúc 10:01:40. Watermark lúc đó là {clock(sim100.wm)}: cửa sổ 10:00 đã phát rồi.
          </p>
          <p>
            {l1 === 'late' && (
              <>
                Có <b>allowed lateness 1 phút</b>: Flink còn giữ state của cửa sổ tới khi watermark qua 10:02:00, nên cộng L1 vào và{' '}
                <b>phát lại</b> 10:00 = {sim100.emitted[0]}. Sink phải chịu được việc cùng khoá được ghi nhiều lần (upsert, không cộng dồn).
              </>
            )}
            {l1 === 'drop' && (
              <>
                Không cho muộn: L1 bị <b>loại khỏi stream</b>, đẩy ra luồng phụ <code>too-late</code> (vẫn còn trong raw trên S3). Dashboard
                thiếu 1, chờ batch đối soát sửa.
              </>
            )}
            {l1 === 'wrong' && (
              <>
                Processing time: L1 được đếm vào phút <b>10:01</b> (lúc tới). Phút 10:00 thiếu, phút 10:01 thừa. Tổng ngày có thể khớp, nhưng
                ngân sách theo giờ và báo cáo theo phút đều sai, và sai khác nhau mỗi lần chạy lại.
              </>
            )}
          </p>
        </>
      ),
      code: time === 'processing' ? 'agg:@window' : 'agg:@late',
      log: l1 === 'late' ? log.ok(`L1 muộn → phát lại 10:00 = ${sim100.emitted[0]}`) : l1 === 'drop' ? log.warn('L1 → too-late (side output)') : log.warn('L1 → đếm vào 10:01 (sai phút)'),
    },
    () => {
      s.tNow = 100;
      s.tiles.val = st(String(sim100.emitted[0]), l1 === 'late' ? 'ok' : 'danger');
      say(l1 === 'late' ? 'Cho muộn có hạn: sửa được, đổi lại giữ state lâu hơn' : l1 === 'drop' ? 'Muộn quá: bỏ khỏi stream, batch sẽ sửa' : 'Sai phút: số phụ thuộc lúc dữ liệu tới', l1 === 'late' ? 'ok' : 'danger');
    },
  );

  const simEnd = simTime(time, 200);
  r.step(
    {
      title: 'Click L2 tới muộn 2 phút; so kết quả với sự thật',
      note: (
        <>
          <p>
            L2 bấm 10:00:52, tới 10:02:50. {time === 'processing'
              ? 'Processing time đếm nó vào phút 10:02.'
              : time === 'event'
                ? 'Watermark đã qua 10:02:00 (hết hạn cho muộn): L2 ra luồng too-late.'
                : 'Bị loại như L1.'}{' '}
            Bảng dưới so số stream phát ra với sự thật (đếm từ raw).
          </p>
          <p>
            Không cấu hình nào làm stream <b>đúng 100%</b>: luôn có click tới muộn hơn mọi ngưỡng. Vì vậy hoá đơn không lấy thẳng số stream mà
            qua <b>đối soát</b>: stream lo độ tươi, batch lo độ đúng. Event time + cho muộn có hạn làm phần lệch nhỏ nhất và, quan trọng hơn,{' '}
            <b>tất định</b>: chạy lại ra cùng một số.
          </p>
        </>
      ),
      code: time === 'processing' ? 'agg:@window' : 'agg:@late',
      log: log.app(`stream ${simEnd.emitted.slice(0, 3).join('/')} · đúng ${TRUTH.join('/')}`),
    },
    () => {
      s.tNow = 200;
      s.timeTable = true;
      const okAll = simEnd.emitted.slice(0, 3).every((v, i) => v === TRUTH[i]);
      s.tiles.val = st(`${simEnd.emitted[0]} (đúng ${TRUTH[0]})`, okAll ? 'ok' : time === 'processing' ? 'danger' : 'kernel');
      say(
        time === 'processing' ? 'Processing time: sai phút và không tất định' : `Lệch còn ${TRUTH[0] - (simEnd.emitted[0] ?? 0)} click ở phút 10:00: batch sẽ bù`,
        time === 'processing' ? 'danger' : 'kernel',
      );
    },
  );

  /* ---------------- 6. Không trùng ---------------- */
  r.step(
    {
      title: 'Đi sâu ②: trùng lặp đến từ ba chỗ',
      note: (
        <>
          <p>
            Phóng to partition p7, offset 1000–1009, mọi click của ad 42 phút 10:00. Offset 1003 và 1004 cùng là <b>c-7f2</b>: trình duyệt gửi
            lại vì mạng chập chờn, tracker ghi hai lần. Đây là nguồn trùng thứ nhất: <b>phía client</b>.
          </p>
          <p>
            Nguồn thứ hai, producer thử lại tạo bản trùng trong Kafka, đã bị <code>enable.idempotence</code> chặn. Nguồn thứ ba nguy hiểm nhất:{' '}
            <b>pipeline chạy lại</b> sau sự cố, đọc lại những offset đã xử lý.
          </p>
        </>
      ),
      log: log.warn('offset 1003, 1004: cùng click_id c-7f2'),
    },
    () => {
      s.phase = 5;
      s.view = 'eos';
      s.offs = OFFS.map(() => 'wait' as OffS);
      s.eosState = [];
      s.eosCkpt = [];
      s.eosSink = [];
      s.eosRead = st('—');
      s.tiles.val = st('—');
      s.tiles.dup = st('1 (c-7f2)', 'kernel');
      say('Trùng từ client, từ producer, và từ replay của chính pipeline', 'kernel');
    },
  );

  r.step(
    {
      title: dedupe ? 'Chống trùng theo click_id: state có TTL' : 'Không chống trùng: c-7f2 được đếm 2 lần',
      note: dedupe ? (
        <>
          <p>
            Trước cửa sổ, luồng được <code>keyBy(click_id)</code>; mỗi khoá có một cờ "đã thấy" trong state. c-7f2 lần hai bị bỏ. TTL 10 phút
            giữ state ~{E.dedupeGB} GB thay vì phình vô hạn.
          </p>
          <p className="muted">
            TTL là đánh đổi: click trùng tới cách nhau hơn 10 phút sẽ lọt. Hiếm, và batch đối soát (đếm <code>uniqExact(click_id)</code> trên
            cả giờ) bắt nốt.
          </p>
        </>
      ) : (
        <>
          <p>
            Bỏ qua bước dedupe cho nhanh: offset 1004 được cộng như một click mới. Cửa sổ 10:00 của p7 đếm <b>10</b> thay vì 9. Với 1 tỷ click,
            tỉ lệ gửi lại 0,5% là 5 triệu click thu tiền oan mỗi ngày.
          </p>
        </>
      ),
      code: 'agg:@dedupe',
      log: dedupe ? log.ok('c-7f2 lần 2: đã thấy → bỏ') : log.warn('c-7f2 đếm 2 lần'),
    },
    () => {
      s.offs = OFFS.map((_, i) => (i <= 5 ? 'done' : 'wait'));
      s.eosState = [
        ['seen', dedupe ? '5 id (c-1a…c-5e)' : '(không dùng)'],
        ['ad42@10:00', dedupe ? '5' : '6'],
      ];
      s.tiles.dup = st(dedupe ? '0' : '+1', dedupe ? 'ok' : 'danger');
    },
  );

  r.step(
    {
      title: 'Checkpoint #41: chụp offset + state cùng một lúc',
      note: (
        <>
          <p>
            Sau offset 1005, JobManager chèn một <b>barrier</b> vào luồng. Mỗi operator khi gặp barrier thì chụp state của mình lên S3. Khi mọi
            operator xong, checkpoint #41 hoàn tất: <i>"đã đọc tới 1005, tập seen = …, ad42@10:00 = {dedupe ? 5 : 6}"</i>.
          </p>
          <p>
            Điểm mấu chốt: offset và state được chụp <b>nhất quán với nhau</b>. Khôi phục từ #41 là trở về đúng thời điểm đó, như thể chưa đọc
            1006 trở đi. Exactly-once của Flink nghĩa là: <b>mỗi sự kiện tác động lên state đúng một lần</b>, không phải "mỗi sự kiện chỉ được
            xử lý một lần".
          </p>
        </>
      ),
      code: 'agg:@ckpt',
      log: log.ok(`checkpoint #41: offset 1005 · count ${dedupe ? 5 : 6}`),
    },
    () => {
      s.offs = OFFS.map((_, i) => (i <= 5 ? 'ckpt' : 'wait'));
      s.ckptAt = 5;
      s.eosCkpt = [
        ['#41', 'offset ≤ 1005'],
        ['seen', dedupe ? '5 id' : '—'],
        ['count', dedupe ? '5' : '6'],
      ];
    },
  );

  const sinkNote: Record<Delivery, ReactNode> = {
    idem: (
      <>
        <p>
          Cửa sổ đóng sau offset 1009, phát <b>ad42@10:00 = {uniq}</b>. Sink ghi <b>giá trị tuyệt đối</b> theo khoá (ad, phút) vào{' '}
          <code>ReplacingMergeTree</code>: ghi lại bao nhiêu lần thì vẫn là {uniq}. Dashboard thấy ngay.
        </p>
        <p className="muted">
          Điều kiện để upsert đúng: tính lại phải ra <b>cùng con số</b>. Event time + state khôi phục từ checkpoint cho điều đó; processing time
          thì không.
        </p>
      </>
    ),
    txn: (
      <>
        <p>
          Cửa sổ đóng sau offset 1009, phát <b>ad42@10:00 = {uniq}</b> vào topic <code>ad-counts</code> trong một <b>Kafka transaction</b> đang
          mở. Transaction chỉ commit khi checkpoint kế tiếp (#42) hoàn tất (two-phase commit). Consumer phía sau đọc{' '}
          <code>isolation.level=read_committed</code> nên chưa thấy gì.
        </p>
        <p className="muted">
          Đúng ngay cả với sink chỉ biết cộng dồn, đổi lại kết quả trễ thêm tới một chu kỳ checkpoint (30 s), và transaction treo lâu có thể
          chặn consumer đọc tiếp (LSO).
        </p>
      </>
    ),
    atleast: (
      <>
        <p>
          Cửa sổ đóng sau offset 1009, phát <b>ad42@10:00 = {uniq}</b>. Sink chèn một hàng vào <code>SummingMergeTree</code>: bảng này{' '}
          <b>cộng</b> mọi hàng cùng khoá. Chạy bình thường thì vẫn ổn, vì mỗi cửa sổ chỉ phát một lần.
        </p>
        <p className="muted">Vấn đề chỉ lộ ra khi pipeline phải chạy lại. Bật "Flink chết giữa chừng" để xem.</p>
      </>
    ),
  };
  r.step(
    {
      title: del === 'txn' ? 'Sink: ghi trong transaction, commit theo checkpoint' : del === 'idem' ? 'Sink: upsert giá trị tuyệt đối' : 'Sink: chèn và cộng dồn',
      note: sinkNote[del],
      code: del === 'atleast' ? at('clicks.sql', 'CREATE TABLE ad_clicks_sum..ENGINE = SummingMergeTree') : del === 'txn' ? 'agg:@ckpt,@emit' : 'agg:@emit',
      log: log.app(`sink ad42@10:00 = ${uniq}${del === 'txn' ? ' (txn mở, chưa lộ)' : ''}`),
    },
    () => {
      s.offs = OFFS.map((_, i) => (i <= 5 ? 'ckpt' : 'done'));
      s.eosState = [
        ['seen', dedupe ? '9 id' : '(không dùng)'],
        ['ad42@10:00', `${uniq} → phát`],
      ];
      s.eosSink = del === 'txn' ? [['42', '10:00', String(uniq), 'txn mở']] : [['42', '10:00', String(uniq), del === 'idem' ? 'v1' : 'hàng 1']];
      s.eosSinkTone = del === 'txn' ? 'kernel' : 'ok';
      s.eosRead = del === 'txn' ? st('(chưa thấy)', 'kernel') : st(String(uniq), dedupe ? 'ok' : 'danger');
      s.tiles.val = st(del === 'txn' ? 'chờ ckpt #42' : String(uniq), del === 'txn' ? 'kernel' : dedupe ? 'ok' : 'danger');
      s.tiles.fresh = st(del === 'txn' ? '~70 s + 30 s' : '~70 s', 'ok');
    },
  );

  /* ---------------- 7. Sự cố ---------------- */
  const replayVal = del === 'atleast' ? uniq * 2 : uniq;
  if (crash) {
    r.step(
      {
        title: 'TaskManager chết sau khi phát, trước checkpoint #42',
        note: (
          <>
            <p>
              10:01:20, máy chạy subtask của p7 mất (spot instance bị thu hồi). Checkpoint gần nhất là #41 (offset 1005). Mọi thứ sau đó, kể cả
              việc đã phát ad42@10:00 = {uniq}, <b>không nằm trong checkpoint nào</b>.
            </p>
            <p>
              {del === 'txn'
                ? 'Transaction chứa kết quả chưa commit: khi khôi phục, Flink abort nó. Không ai từng thấy con số đó.'
                : 'Nhưng sink đã nhận con số đó rồi: ClickHouse không biết gì về checkpoint của Flink.'}
            </p>
          </>
        ),
        log: log.warn('TaskManager tm-3 lost · last checkpoint #41 (offset 1005)'),
      },
      () => {
        s.phase = 6;
        s.eosCrash = true;
        s.eosState = [['(mất)', 'TaskManager chết']];
        s.tiles.lag = st('tăng 50k/s', 'danger');
        s.tiles.fresh = st('đứng', 'danger');
        say('Flink chết: state trong RAM mất, chỉ còn checkpoint #41', 'danger');
      },
    );

    r.step(
      {
        title: 'Khôi phục từ #41: đọc lại offset 1006–1009',
        note: (
          <>
            <p>
              JobManager xin slot mới (~20 s), nạp state của #41 từ S3, tua consumer về offset 1006 và đọc lại 4 sự kiện. Cửa sổ đóng lần nữa
              và phát lại ad42@10:00 = {uniq}: state trước đó + 4 sự kiện, tất định nên ra đúng con số cũ.
            </p>
            <p>
              {del === 'atleast' && (
                <>
                  SummingMergeTree nhận hàng thứ hai và <b>cộng</b>: {uniq} + {uniq} = <b>{replayVal}</b>. Đây là "at-least-once": không mất,
                  nhưng trùng.
                </>
              )}
              {del === 'idem' && (
                <>
                  ReplacingMergeTree nhận bản v2 cùng khoá, cùng giá trị: vẫn <b>{uniq}</b>. Sink idempotent biến at-least-once của việc ghi
                  thành exactly-once của kết quả.
                </>
              )}
              {del === 'txn' && (
                <>
                  Kết quả đi vào transaction mới, commit khi checkpoint #42 xong. Consumer chỉ thấy <b>một</b> bản: {uniq}.
                </>
              )}
            </p>
          </>
        ),
        code: del === 'atleast' ? at('clicks.sql', 'ENGINE = SummingMergeTree') : del === 'txn' ? 'agg:@ckpt' : 'agg:@emit',
        log: del === 'atleast' ? log.warn(`replay → ad42@10:00 = ${replayVal} (đếm 2 lần)`) : log.ok(`replay → ad42@10:00 = ${uniq}`),
      },
      () => {
        s.offs = OFFS.map((_, i) => (i <= 5 ? 'ckpt' : 'replay'));
        s.eosState = [
          ['seen', dedupe ? '9 id (5 từ #41 + 4)' : '(không dùng)'],
          ['ad42@10:00', `${uniq} → phát lại`],
        ];
        if (del === 'atleast')
          s.eosSink = [
            ['42', '10:00', String(uniq), 'hàng 1'],
            ['42', '10:00', String(uniq), 'hàng 2 (replay)'],
          ];
        else if (del === 'idem')
          s.eosSink = [
            ['42', '10:00', String(uniq), 'v1'],
            ['42', '10:00', String(uniq), 'v2 thay v1'],
          ];
        else
          s.eosSink = [
            ['42', '10:00', String(uniq), 'txn cũ: abort'],
            ['42', '10:00', String(uniq), 'txn mới: commit'],
          ];
        s.eosSinkTone = del === 'atleast' ? 'danger' : 'ok';
        s.eosRead = st(String(replayVal), del === 'atleast' ? 'danger' : 'ok');
        s.tiles.val = st(String(replayVal), del === 'atleast' ? 'danger' : 'ok');
        s.tiles.dup = st(del === 'atleast' ? `+${uniq}` : '0', del === 'atleast' ? 'danger' : 'ok');
        say(del === 'atleast' ? 'At-least-once + sink cộng dồn = đếm trùng sau mỗi lần khôi phục' : 'Replay vô hại: kết quả không đổi', del === 'atleast' ? 'danger' : 'ok');
      },
    );

    const down = 40;
    const backlog = E.peak * down;
    const catchup = backlog / (E.slots * E.slotCap - E.peak);
    r.step(
      {
        title: `Bắt kịp: ${k(backlog)} sự kiện tồn, xả trong ~${Math.round(catchup)} s`,
        note: (
          <>
            <p>
              Gián đoạn ~{down} s (phát hiện + xin slot + nạp state) lúc đỉnh {fmt(E.peak)}/s → tồn <b>{fmt(backlog)}</b> sự kiện trong Kafka.
              Kafka giữ chúng an toàn; tracker không hề biết có sự cố.
            </p>
            <p>
              Đây là lúc phần dư ×2 trong ước lượng phát huy: {E.slots} slot × {k(E.slotCap)}/s = {k(E.slots * E.slotCap)}/s, trừ{' '}
              {k(E.peak)}/s đang vào → xả {k(E.slots * E.slotCap - E.peak)}/s → ~{Math.round(catchup)} s. Dashboard trễ khoảng 1,5 phút, vẫn
              gần SLO. Không dư thì lag không bao giờ về 0.
            </p>
          </>
        ),
        log: log.ok(`lag ${fmt(backlog)} → 0 sau ~${Math.round(catchup)} s`),
      },
      () => {
        s.eosCrash = false;
        s.tiles.lag = st(`${k(backlog)} → 0`, 'ok');
        s.tiles.fresh = st(`~${Math.round(70 + down + catchup)} s rồi về 70`, 'kernel');
        say('Kafka giữ tồn đọng; phần dư công suất quyết định bao lâu thì hết trễ', 'ok');
      },
    );
  } else {
    r.step(
      {
        title: 'Câu hỏi bắt buộc: Flink chết giữa chừng thì sao?',
        note: (
          <>
            <p>
              Người phỏng vấn sẽ hỏi: "consumer chết sau khi đã ghi kết quả nhưng trước checkpoint thì sao?" Câu trả lời phụ thuộc vào sink:
              cộng dồn thì trùng, upsert tất định hoặc transaction thì không.
            </p>
            <p>
              Bật <b>Flink chết giữa chừng</b> trong Inputs để xem replay với từng kiểu sink, và thời gian bắt kịp lag.
            </p>
          </>
        ),
        code: 'agg:@ckpt',
        log: log.app('bật "Flink chết" để xem replay'),
      },
      () => {
        s.phase = 6;
        say('Bật "Flink chết giữa chừng" để xem khôi phục từ checkpoint', 'app');
      },
    );
  }

  r.step(
    {
      title: 'So sánh ba kiểu giao nhận',
      note: (
        <>
          <p>
            "Exactly-once" luôn có <b>phạm vi</b>. Kafka idempotent producer: không trùng trong log. Flink checkpoint: mỗi sự kiện tác động lên
            state một lần. Từ đầu tới cuối: chỉ khi <b>nguồn replay được</b> + <b>state nhất quán với offset</b> + <b>sink transaction hoặc
            idempotent</b>. Click gửi lại từ trình duyệt thì ngoài phạm vi đó: phải chặn bằng click_id.
          </p>
          <p>
            Mặc định nên chọn: dedupe + upsert idempotent (đơn giản, tươi). Dùng 2PC khi sink chỉ biết append, hoặc khi kết quả là đầu vào của
            một job Kafka khác.
          </p>
        </>
      ),
      log: log.ok('exactly-once = nguồn replay + state nhất quán + sink idempotent/2PC'),
    },
    () => {
      s.eosCmp = true;
      say('Exactly-once là thuộc tính của cả đường ống, không của một thành phần', 'ok');
    },
  );

  /* hot key */
  if (hot) {
    r.step(
      {
        title: 'Quảng cáo 777 viral: 15.000 click/s dồn vào một partition',
        note: (
          <>
            <p>
              Một video quảng cáo lên xu hướng: ad 777 chiếm 30% lưu lượng, <b>15.000/s</b>. Key = ad_id nên tất cả vào p3, và sau{' '}
              <code>keyBy(ad)</code> tất cả vào <b>một subtask</b>. Subtask đó chịu ~{k(E.slotCap)}/s: CPU 150%, backpressure lan ngược về
              nguồn.
            </p>
            <p>
              Lag tăng ~5.000 sự kiện/s, tức 18 triệu sau một giờ. Dashboard của <b>mọi</b> quảng cáo chung subtask đó đứng hình. Thêm máy không
              giúp: một khoá không chia được cho nhiều subtask.
            </p>
          </>
        ),
        log: log.warn('p3: 15k/s · subtask 3: 150% · lag +5k/s'),
      },
      () => {
        s.view = 'hot';
        s.hotLoads = [0.8, 0.7, 0.9, 15.6, 0.7, 0.8, 0.9, 0.8];
        s.hotCpu = [8, 7, 9, 156, 7, 8, 9, 8];
        s.hotSalt = false;
        s.tiles.rate = st('ad 777: 15k/s', 'danger');
        s.tiles.lag = st('+5k/s', 'danger');
        s.tiles.fresh = st('đứng', 'danger');
        say('Hot key: một khoá = một subtask, thêm máy không giúp', 'danger');
      },
    );

    r.step(
      {
        title: 'Salting + gộp hai tầng: 1 khoá thành 8',
        note: (
          <>
            <p>
              Thêm salt vào khoá: <code>777#0 … 777#7</code>, với salt = <code>hash(click_id) % 8</code>. Tầng 1 đếm theo khoá có salt (8
              subtask chia tải); tầng 2 gom theo ad, cộng <b>bản mới nhất</b> của 8 phần (không cộng dồn, kẻo cửa sổ phát lại bị cộng 2 lần).
            </p>
            <p>
              Salt lấy từ click_id chứ không random: cùng click luôn cùng salt, nên chống trùng và replay vẫn tất định. Tầng 2 chỉ nhận 8 số mỗi
              phút cho ad 777, rẻ. Chỉ nên salt các khoá nóng (danh sách cập nhật động) để không nhân 8 số hàng của mọi quảng cáo.
            </p>
          </>
        ),
        code: 'agg:@salt',
        log: log.ok('777 → 8 salt · mỗi subtask ~1,9k/s · lag về 0'),
      },
      () => {
        s.hotLoads = [2.7, 2.6, 2.8, 2.7, 2.6, 2.7, 2.8, 2.7];
        s.hotCpu = [27, 26, 28, 27, 26, 27, 28, 27];
        s.hotSalt = true;
        s.tiles.rate = st('ad 777: 8 × 1,9k/s', 'ok');
        s.tiles.lag = st('→ 0', 'ok');
        s.tiles.fresh = st('~70 s', 'ok');
        say('Salt theo click_id: chia tải mà vẫn tất định', 'ok');
      },
    );
  } else {
    r.step(
      {
        title: 'Câu hỏi tiếp: một quảng cáo viral thì sao?',
        note: (
          <>
            <p>
              Key = ad_id cho thứ tự và gom nhóm tiện, nhưng một quảng cáo chiếm 30% lưu lượng sẽ dồn hết vào một subtask. Cách gỡ quen thuộc:
              salting + gộp hai tầng.
            </p>
            <p>
              Bật <b>Quảng cáo viral (hot key)</b> trong Inputs để xem tải từng partition trước và sau khi salt.
            </p>
          </>
        ),
        code: 'agg:@salt',
        log: log.app('bật "hot key" để xem salting'),
      },
      () => {
        say('Bật "Quảng cáo viral" để xem hot partition', 'app');
      },
    );
  }

  /* ---------------- 8. Đối soát, chi phí ---------------- */
  r.step(
    {
      title: 'Đối soát mỗi giờ: batch đếm lại từ raw',
      note: (
        <>
          <p>
            11:05, job batch đọc raw của giờ 10 trên S3 (phân vùng theo giờ sự kiện), đếm <code>uniqExact(click_id)</code> theo ad, so với tổng
            60 phút trong ClickHouse. Click muộn đã bị stream bỏ (luồng too-late) giờ được đếm đủ.
          </p>
          <p>
            Lệch dưới 0,01%: hoá đơn dùng số batch, dashboard ghi đè bằng số batch. Lệch lớn hơn: <b>báo động</b>, vì đó là dấu hiệu bug (mất
            partition, dedupe hỏng), không phải click muộn. Số liệu tính tiền chỉ "chốt" sau bước này.
          </p>
        </>
      ),
      code: at('clicks.sql', '(4) Đối soát..0.0001'),
      log: log.ok('giờ 10: lệch 0,0030% < 0,01% → chốt số batch'),
    },
    () => {
      s.phase = 7;
      s.view = 'recon';
      s.recon = 1;
      s.tiles.rate = st(`${k(E.peak)}/s`, 'app');
      s.tiles.val = st('chốt theo batch', 'ok');
      s.tiles.dup = st('0', 'ok');
      s.tiles.lag = st('0', 'ok');
      s.tiles.fresh = st('~70 s', 'ok');
      say('Stream cho độ tươi, batch cho độ đúng: hoá đơn chỉ chốt sau đối soát', 'ok');
    },
  );

  r.step(
    {
      title: 'Chi phí: ~$10.000 mỗi tháng cho 30 tỷ click',
      note: (
        <>
          <p>
            Phần lớn tiền nằm ở ClickHouse (query của nhà quảng cáo) và Kafka (giữ 7 ngày, 3 bản sao). Flink rẻ vì state nhỏ. Raw trên S3 gần
            như miễn phí so với giá trị pháp lý của nó.
          </p>
          <p>Tính ra ~$0,35 cho mỗi triệu click: rất nhỏ so với tiền thu được từ một triệu click. Ở bài này, sai một phần nghìn còn đắt hơn cả hạ tầng.</p>
        </>
      ),
      log: log.app('≈ $10,6k/tháng · ≈ $0,35 / triệu click'),
    },
    () => {
      s.view = 'cost';
      s.cost = 1;
    },
  );

  r.step(
    {
      title: 'Bảng đánh đổi',
      note: (
        <>
          <p>
            Mỗi lựa chọn trong bài là một núm vặn giữa <b>độ tươi</b>, <b>độ đúng</b> và <b>độ phức tạp</b>. Đọc bảng theo cột "khi nào": không
            có lựa chọn nào luôn thắng.
          </p>
          <p className="muted">
            Kappa (chỉ stream, sửa bằng cách replay từ Kafka) đơn giản hơn Lambda vì chỉ có một bộ code. Nó cần Kafka giữ đủ lâu và job replay
            đủ nhanh; nhiều nơi vẫn giữ một bước đối soát batch cho tiền.
          </p>
        </>
      ),
      log: log.app('event time · lateness · sink · Lambda/Kappa · salt · checkpoint'),
    },
    () => {
      s.cost = 2;
    },
  );

  r.step(
    {
      title: 'Nếu phỏng vấn: những điểm phải nói',
      note: (
        <>
          <p>
            Đi theo thứ tự: con số → vì sao không ghi DB từng click → log bền + stream → event time và watermark → exactly-once có phạm vi →
            hot key → đối soát. Mỗi điểm nói kèm một con số hoặc một kịch bản lỗi.
          </p>
          <p>Câu kết mạnh: "stream để nhanh, batch để đúng, click_id để chứng minh".</p>
        </>
      ),
      log: log.app('talking points'),
    },
    () => {
      s.view = 'pv';
      say('Stream để nhanh, batch để đúng, click_id để chứng minh', 'ok');
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            1 tỷ click/ngày → {fmt(E.peak)}/s đỉnh → không thể UPDATE từng click. Tracker ghi Kafka (idempotent) → Flink chống trùng theo
            click_id, cửa sổ 1 phút theo event time, watermark 10 s, cho muộn 1 phút → sink idempotent hoặc 2PC → ClickHouse cho dashboard; raw
            trên S3 → đối soát mỗi giờ để chốt hoá đơn.
          </p>
          <p>
            Bạn vừa xem: {TIME_NAME[time]} · {DEL_NAME[del]}
            {crash ? ' · Flink chết' : ''}
            {hot ? ' · hot key' : ''}. Đổi Inputs để so sánh, nhất là "At-least-once" + "Flink chết".
          </p>
        </>
      ),
      log: log.ok('thiết kế xong: ad click aggregation'),
    },
    () => {
      s.view = 'arch';
      s.hl = [];
      s.pkts = [];
      s.chTone = 'ok';
      s.chRows = [
        ['42', '10:00', String(TRUTH[0])],
        ['42', '10:01', String(TRUTH[1])],
        ['777', '10:00', '15.320'],
      ];
      s.flinkRows = ['① dedupe click_id · TTL 10′', '② keyBy ad(#salt) → cửa sổ 1′', del === 'txn' ? '③ sink 2PC → Kafka' : del === 'idem' ? '③ upsert → ClickHouse' : '③ append (cộng dồn)'];
      say(`Đang xem: ${TIME_NAME[time]} · ${DEL_NAME[del]}`, 'ok');
    },
  );

  return r.frames;
}

/* ================================================================
   Hiển thị
   ================================================================ */

const card = (tone: Tone, on = true): CSSProperties => ({
  border: `${on ? 2 : 1.5}px solid var(--c-${tone})`,
  borderRadius: 12,
  padding: '6px 12px',
  background: 'var(--panel)',
  opacity: on ? 1 : 0.35,
});
const mono: CSSProperties = { fontFamily: 'var(--mono)', fontSize: 12 };
const ul: CSSProperties = { margin: '4px 0 0', paddingLeft: 18 };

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
                padding: '2px 9px',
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

function Tile({ label, s }: { label: string; s: Stat }) {
  return (
    <div
      style={{
        flex: 1,
        minWidth: 0,
        border: `1.5px solid var(--c-${s.tone})`,
        background: `color-mix(in srgb, var(--c-${s.tone}) 10%, transparent)`,
        borderRadius: 10,
        padding: '2px 8px',
      }}
    >
      <div style={{ fontSize: 12.5, color: 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</div>
      <div style={{ fontSize: 15.5, fontWeight: 700, color: `var(--c-${s.tone})`, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
        {s.v}
      </div>
    </div>
  );
}

function ReqView({ req }: { req: number }) {
  return (
    <Html x={15} y={50} w={930} h={392}>
      <div style={{ display: 'grid', gap: 10 }}>
        <div style={card('dns')}>
          <b>Đề bài:</b> "Thiết kế hệ thống đếm click quảng cáo cho 1 tỷ click/ngày. Nhà quảng cáo xem số click theo phút; hệ thống tính tiền
          theo click, chốt mỗi giờ. Không được đếm thiếu, không được đếm thừa."
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 0.75fr', gap: 10 }}>
          <div style={card('app', req >= 1)}>
            <b>Chức năng</b>
            <ul style={ul}>
              <li>Ghi nhận click qua /c/&#123;click_id&#125; rồi 302</li>
              <li>Đếm theo (ad, phút); xem theo giờ/ngày/campaign</li>
              <li>Dashboard cho nhà quảng cáo</li>
              <li>Số chốt mỗi giờ để trừ ngân sách, xuất hoá đơn</li>
              <li>Bỏ click trùng (cùng click_id)</li>
            </ul>
          </div>
          <div style={card('kernel', req >= 2)}>
            <b>Phi chức năng (SLO)</b>
            <ul style={ul}>
              <li>Redirect p99 &lt; 50 ms, ingest 99,99%</li>
              <li>Không mất click đã ack</li>
              <li>Hoá đơn lệch &lt; 0,01% so với sự thật</li>
              <li>Dashboard tươi: p99 ≤ 2 phút</li>
              <li>Query 30 ngày một campaign &lt; 1 s</li>
            </ul>
          </div>
          <div style={card('muted', req >= 1)}>
            <b>Ngoài phạm vi</b>
            <ul style={ul}>
              <li>Chống gian lận bằng ML</li>
              <li>Đấu giá quảng cáo (RTB)</li>
              <li>Đếm lượt hiển thị</li>
            </ul>
          </div>
        </div>
        <div style={{ ...card('ok', req >= 2), fontSize: 14 }}>
          <b>Câu hỏi nên hỏi lại:</b> click muộn tối đa bao lâu vẫn được tính? Số nào là "sự thật" khi stream và batch lệch nhau? Dashboard cần
          chính xác tới đâu? Có cần lọc bot ngay trong luồng không?
        </div>
      </div>
    </Html>
  );
}

function EstView({ n }: { n: number }) {
  const th: CSSProperties = { textAlign: 'left', padding: '3px 8px', color: 'var(--muted)', fontWeight: 400 };
  const td: CSSProperties = { padding: '4px 8px', borderTop: '1px solid var(--line-2)', verticalAlign: 'top' };
  return (
    <Html x={15} y={50} w={930} h={392}>
      <div style={{ ...card('dns'), padding: '6px 10px' }}>
        <div style={{ marginBottom: 4 }}>
          <b>Giả định:</b> 1 tỷ click/ngày · đỉnh ×4 · 200 B/sự kiện · giữ Kafka 7 ngày · chống trùng trong 10 phút
        </div>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5 }}>
          <thead>
            <tr>
              <th style={{ ...th, width: 130 }}>Đại lượng</th>
              <th style={{ ...th, width: 250 }}>Phép tính</th>
              <th style={{ ...th, width: 190 }}>Kết quả</th>
              <th style={th}>→ Hệ quả thiết kế</th>
            </tr>
          </thead>
          <tbody>
            {EST_ROWS.map((row, i) => (
              <tr
                key={row.what}
                style={{
                  opacity: i < n ? 1 : 0.15,
                  background: i >= n - 3 && i < n ? 'color-mix(in srgb, var(--c-dns) 12%, transparent)' : undefined,
                }}
              >
                <td style={td}>{row.what}</td>
                <td style={{ ...td, fontFamily: 'var(--mono)', fontSize: 11.5 }}>{row.calc}</td>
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

function Bar({ label, value, max, cap, tone, note }: { label: string; value: number; max: number; cap?: number; tone: Tone; note: string }) {
  return (
    <div style={{ marginTop: 8 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13.5 }}>
        <span>{label}</span>
        <b style={{ color: `var(--c-${tone})` }}>{note}</b>
      </div>
      <div style={{ position: 'relative', height: 14, borderRadius: 7, background: 'var(--panel-2)', border: '1px solid var(--line-2)' }}>
        <div style={{ width: `${Math.min(100, (value / max) * 100)}%`, height: '100%', borderRadius: 7, background: `var(--c-${tone})`, opacity: 0.75 }} />
        {cap != null && <div style={{ position: 'absolute', left: `${(cap / max) * 100}%`, top: -3, bottom: -3, borderLeft: '2px dashed var(--text)' }} />}
      </div>
    </div>
  );
}

function NaiveView({ n }: { n: number }) {
  return (
    <Html x={15} y={50} w={930} h={392}>
      <div style={{ display: 'grid', gridTemplateColumns: '0.9fr 1.1fr', gap: 12 }}>
        <div style={card('app')}>
          <b>Click tracker ×12</b> <span style={{ color: 'var(--muted)' }}>mỗi click:</span>
          <div style={{ ...mono, whiteSpace: 'pre', marginTop: 4, lineHeight: 1.5 }}>
            {`UPDATE ad_stats
   SET clicks = clicks + 1
 WHERE ad_id = $1
   AND minute = date_trunc(
         'minute', now())`}
          </div>
          <div style={{ marginTop: 8, fontSize: 14 }}>
            Rồi mới trả <code>302</code>: người dùng chờ DB.
          </div>
          {n >= 2 && (
            <div style={{ marginTop: 8, padding: '4px 8px', borderRadius: 8, border: '1.5px solid var(--c-danger)', fontSize: 14 }}>
              timeout 2 s → <b>thử lại</b> → UPDATE cũ đã commit? → <b>+2</b>
              <br />
              không lưu click_id → không biết lần nào trùng
            </div>
          )}
        </div>
        <div style={card('danger')}>
          <b>PostgreSQL primary</b> <span style={{ color: 'var(--muted)' }}>bảng ad_stats</span>
          <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 4, ...mono }}>
            <tbody>
              {[
                ['42', '10:00', '6', ''],
                ['777', '10:00', '9.880', 'đang khoá · 4.200 chờ'],
                ['901', '10:00', '31', ''],
              ].map((rw) => (
                <tr key={rw[0]} style={{ borderTop: '1px solid var(--line-2)', background: rw[3] ? 'color-mix(in srgb, var(--c-danger) 18%, transparent)' : undefined }}>
                  <td style={{ padding: '2px 4px' }}>{rw[0]}</td>
                  <td style={{ padding: '2px 4px' }}>{rw[1]}</td>
                  <td style={{ padding: '2px 4px', fontWeight: 700 }}>{rw[2]}</td>
                  <td style={{ padding: '2px 4px', color: 'var(--c-danger)', fontSize: 11 }}>{rw[3]}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Bar label="Ghi cần / DB chịu (cả bảng)" value={50} max={60} cap={10} tone="danger" note="50k/s ≫ ~10k/s" />
          <Bar label="Ghi vào hàng 777 / trần một hàng" value={15} max={18} cap={1} tone="danger" note="15k/s ≫ ~1k/s" />
          <Bar label="Pool kết nối đang chờ khoá" value={n >= 2 ? 100 : 92} max={100} tone="danger" note={n >= 2 ? '100% · redirect timeout' : '92%'} />
          {n >= 2 && (
            <div style={{ marginTop: 8, fontSize: 14, color: 'var(--c-danger)' }}>
              now() = giờ server lúc UPDATE, không phải giờ bấm · không có raw để đếm lại
            </div>
          )}
        </div>
      </div>
    </Html>
  );
}

/* --- Sơ đồ kiến trúc --- */
const G: Record<Node, [number, number, number, number]> = {
  user: [15, 62, 110, 92],
  tracker: [142, 62, 150, 112],
  kafka: [310, 54, 180, 218],
  flink: [508, 54, 236, 218],
  ch: [760, 54, 188, 186],
  bill: [760, 262, 188, 78],
  s3: [310, 300, 180, 100],
  spark: [508, 300, 236, 100],
};
const AT: Record<Node, [number, number]> = {
  user: [70, 196],
  tracker: [217, 200],
  kafka: [400, 250],
  flink: [626, 250],
  ch: [854, 372],
  bill: [854, 340],
  s3: [400, 420],
  spark: [626, 420],
};
const WIRES: [Node, Node, [number, number], [number, number]][] = [
  ['user', 'tracker', [125, 108], [142, 108]],
  ['tracker', 'kafka', [292, 118], [310, 118]],
  ['kafka', 'flink', [490, 140], [508, 140]],
  ['flink', 'ch', [744, 130], [760, 130]],
  ['ch', 'bill', [854, 240], [854, 262]],
  ['kafka', 's3', [400, 272], [400, 300]],
  ['s3', 'spark', [490, 350], [508, 350]],
  ['spark', 'bill', [744, 350], [790, 340]],
];

function clampX(x: number, layers: PacketLayer[], caption?: string) {
  const w = Math.max(layers.reduce((a, l) => a + textWidth(typeof l === 'string' ? l : l.text) + 12, 0) + 6, caption ? textWidth(caption) + 12 : 0);
  return Math.min(Math.max(x, w / 2 + 6), 954 - w / 2);
}

function ArchView({ s }: { s: S }) {
  const on = (n: Node) => s.shown.includes(n);
  const h = (n: Node) => s.hl.includes(n);
  const box = (n: Node, title: string, sub: string, tone: Tone, children?: ReactNode) => {
    if (!on(n)) return null;
    const [x, y, w, hh] = G[n];
    return (
      <Box key={n} x={x} y={y} w={w} h={hh} title={title} sub={sub} tone={tone} active={h(n)}>
        {children}
      </Box>
    );
  };
  const maxP = Math.max(1, ...s.parts);
  return (
    <>
      {WIRES.map(([a, b, f, t]) => (on(a) && on(b) ? <Wire key={a + b} from={f} to={t} tone={b === 's3' || b === 'spark' ? 'hw' : 'net'} arrow="end" active={h(a) && h(b)} /> : null))}
      {box('user', 'Người dùng', 'bấm quảng cáo', 'app')}
      {box(
        'tracker',
        'Click tracker',
        '×12 · ký click_id',
        'app',
        <>
          <text x={12} y={62} className="label mono" fontSize={11}>
            acks=all
          </text>
          <text x={12} y={80} className="label mono" fontSize={11}>
            idempotence=true
          </text>
        </>,
      )}
      {box(
        'kafka',
        'Kafka: clicks',
        `${E.partitions} partition · key=ad_id`,
        'kernel',
        <>
          {s.parts.map((p, i) => {
            const hgt = Math.max(3, (p / maxP) * 110);
            return (
              <g key={i}>
                <rect x={14 + i * 20} y={170 - hgt} width={14} height={hgt} rx={3} style={{ fill: 'var(--c-kernel)', opacity: 0.6 }} />
                <text x={21 + i * 20} y={186} textAnchor="middle" className="label mono" fontSize={9.5} style={{ fill: 'var(--muted)' }}>
                  p{i}
                </text>
              </g>
            );
          })}
          <text x={12} y={206} className="label" fontSize={12} style={{ fill: 'var(--muted)' }}>
            8/{E.partitions} partition · RF 3 · 7 ngày
          </text>
        </>,
      )}
      {box(
        'flink',
        'Flink job',
        `${E.slots} slot · checkpoint 30 s`,
        'dns',
        <>
          {s.flinkRows.map((t, i) => (
            <Pill key={i} x={10} y={50 + i * 28} text={t} tone="dns" />
          ))}
          {s.flinkRows.length > 0 && (
            <text x={12} y={150} className="label" fontSize={12.5} style={{ fill: 'var(--muted)' }}>
              state: RocksDB → checkpoint S3
            </text>
          )}
        </>,
      )}
      {box(
        'ch',
        'ClickHouse',
        'ad_clicks_1m (Replacing)',
        'ok',
        <Html x={8} y={46} w={172} h={134}>
          <MiniTable head={['ad', 'phút', 'click']} rows={s.chRows} tone={s.chTone} highlight={s.chTone === 'ok' ? [1] : []} />
        </Html>,
      )}
      {box('bill', 'Billing / Dashboard', 'chốt theo giờ', 'app')}
      {box('s3', 'S3 raw (Parquet)', 'theo giờ sự kiện · 2 năm', 'hw')}
      {box('spark', 'Batch đối soát', 'mỗi giờ: đếm lại từ raw', 'hw')}
      {s.pkts.map((p) => (
        <Packet key={p.key} x={clampX(AT[p.at][0], p.layers, p.caption)} y={AT[p.at][1] + (p.dy ?? 0)} layers={p.layers} caption={p.caption} />
      ))}
    </>
  );
}

/* --- Timeline event time / processing time --- */
const TX = (sec: number) => 80 + sec * 4.1;
const YT = 100;
const YB = 262;

function TimeView({ s, mode }: { s: S; mode: TimeMode }) {
  const sim = simTime(mode, s.tNow);
  const shown = EVS.filter((e) => e.arr <= s.tNow);
  const toneOf = (st: EvStatus | undefined): Tone => (st === 'drop' || st === 'wrong' ? 'danger' : st === 'late' ? 'kernel' : 'app');
  const bandY = mode === 'processing' ? YB - 46 : YT - 30;
  return (
    <>
      <text x={20} y={YT - 38} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
        giờ bấm
      </text>
      <text x={20} y={YT - 24} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
        (event)
      </text>
      <text x={20} y={YB + 22} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
        giờ tới
      </text>
      <text x={20} y={YB + 36} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
        (process)
      </text>
      {[0, 1, 2, 3].map((w) => {
        const x0 = TX(w * 60);
        const x1 = TX(Math.min(200, (w + 1) * 60));
        const fired = sim.emitted[w] !== null;
        return (
          <g key={w}>
            <rect
              x={x0}
              y={bandY}
              width={x1 - x0}
              height={30}
              style={{
                fill: `color-mix(in srgb, var(--c-${mode === 'processing' ? 'net' : 'dns'}) ${w % 2 ? 14 : 7}%, transparent)`,
                stroke: 'var(--line-2)',
                strokeDasharray: '4 4',
              }}
            />
            <text x={x0 + 6} y={bandY + 19} className="label" fontSize={12.5}>
              {`10:0${w}`}
              {fired && w < 3 ? ` → phát ${sim.emitted[w]}${sim.fires[w] > 1 ? ' (lại)' : ''}` : ''}
            </text>
          </g>
        );
      })}
      <line x1={TX(0)} y1={YT} x2={TX(200)} y2={YT} style={{ stroke: 'var(--text)', strokeWidth: 1.5 }} />
      <line x1={TX(0)} y1={YB} x2={TX(200)} y2={YB} style={{ stroke: 'var(--text)', strokeWidth: 1.5 }} />
      {[0, 60, 120, 180].map((t) => (
        <g key={t}>
          <text x={TX(t)} y={YT + 15} textAnchor="middle" className="label mono" fontSize={10} style={{ fill: 'var(--muted)' }}>
            {clock(t).slice(0, 5)}
          </text>
          <text x={TX(t)} y={YB - 6} textAnchor="middle" className="label mono" fontSize={10} style={{ fill: 'var(--muted)' }}>
            {clock(t).slice(0, 5)}
          </text>
        </g>
      ))}
      {shown.map((e) => {
        const t = toneOf(sim.status[e.id]);
        const isLate = e.id.startsWith('L') || e.id === 'a4';
        return (
          <g key={e.id}>
            <line x1={TX(e.ev)} y1={YT + 18} x2={TX(e.arr)} y2={YB - 16} style={{ stroke: `var(--c-${t})`, strokeWidth: isLate ? 2.2 : 1.3, opacity: isLate ? 1 : 0.6 }} />
            <circle cx={TX(e.ev)} cy={YT} r={4.5} style={{ fill: `var(--c-${t})` }} />
            <circle cx={TX(e.arr)} cy={YB} r={4.5} style={{ fill: `var(--c-${t})` }} />
            {isLate && (
              <text x={TX(e.arr) + 7} y={YB + 16} className="label" fontSize={12} style={{ fill: `var(--c-${t})` }}>
                {e.id}
              </text>
            )}
          </g>
        );
      })}
      {mode !== 'processing' && (
        <g>
          <line x1={TX(Math.max(0, sim.wm))} y1={YT - 2} x2={TX(Math.max(0, sim.wm))} y2={YT + 40} style={{ stroke: 'var(--c-kernel)', strokeWidth: 2, strokeDasharray: '5 3' }} />
          <text x={Math.min(TX(Math.max(0, sim.wm)) + 5, 860)} y={YT + 36} className="label" fontSize={12.5} style={{ fill: 'var(--c-kernel)' }}>
            W = {clock(Math.max(0, sim.wm))}
          </text>
        </g>
      )}
      <line x1={TX(s.tNow)} y1={YB - 2} x2={TX(s.tNow)} y2={YB + 26} style={{ stroke: 'var(--c-app)', strokeWidth: 2 }} />
      <text x={Math.min(TX(s.tNow) + 5, 870)} y={YB + 40} className="label" fontSize={12.5} style={{ fill: 'var(--c-app)' }}>
        bây giờ {clock(s.tNow)}
      </text>
      <Html x={15} y={318} w={930} h={124}>
        {s.timeTable ? (
          <div style={{ ...card('muted'), padding: '2px 10px' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5 }}>
              <thead>
                <tr style={{ color: 'var(--muted)', textAlign: 'left' }}>
                  <th style={{ fontWeight: 400, padding: '1px 6px' }}>Cách</th>
                  <th style={{ fontWeight: 400, padding: '1px 6px' }}>10:00</th>
                  <th style={{ fontWeight: 400, padding: '1px 6px' }}>10:01</th>
                  <th style={{ fontWeight: 400, padding: '1px 6px' }}>10:02</th>
                  <th style={{ fontWeight: 400, padding: '1px 6px' }}>bị loại</th>
                </tr>
              </thead>
              <tbody>
                {(['processing', 'strict', 'event'] as TimeMode[]).map((m) => {
                  const r = simTime(m, 200);
                  return (
                    <tr key={m} style={{ fontWeight: m === mode ? 700 : 400, background: m === mode ? 'color-mix(in srgb, var(--c-dns) 14%, transparent)' : undefined }}>
                      <td style={{ padding: '1px 6px' }}>{TIME_NAME[m]}</td>
                      {[0, 1, 2].map((w) => (
                        <td key={w} style={{ padding: '1px 6px', fontFamily: 'var(--mono)', fontSize: 12, color: r.emitted[w] === TRUTH[w] ? 'var(--c-ok)' : 'var(--c-danger)' }}>
                          {r.emitted[w]}
                        </td>
                      ))}
                      <td style={{ padding: '1px 6px', fontFamily: 'var(--mono)', fontSize: 12 }}>{r.dropped}</td>
                    </tr>
                  );
                })}
                <tr>
                  <td style={{ padding: '1px 6px' }}>Sự thật (đếm từ raw)</td>
                  {TRUTH.map((t, i) => (
                    <td key={i} style={{ padding: '1px 6px', fontFamily: 'var(--mono)', fontSize: 12, fontWeight: 700 }}>
                      {t}
                    </td>
                  ))}
                  <td style={{ padding: '1px 6px' }}>—</td>
                </tr>
              </tbody>
            </table>
          </div>
        ) : (
          <div style={{ ...card('muted'), fontSize: 14 }}>
            <b>{TIME_NAME[mode]}.</b>{' '}
            {mode === 'processing'
              ? 'Cửa sổ là các phút của đồng hồ máy (dải xanh ở trục dưới). Không chờ ai, nhưng kết quả đổi theo lúc dữ liệu tới.'
              : `Cửa sổ là các phút theo giờ bấm (dải tím ở trục trên). Watermark W = giờ bấm lớn nhất đã thấy − ${WM_D} s; cửa sổ phát khi W vượt mép phải. ${mode === 'event' ? 'Còn nhận muộn thêm 1 phút và phát lại.' : 'Tới sau khi phát là bị loại.'}`}
            <span style={{ color: 'var(--muted)' }}> Màu: xanh = đúng chỗ, cam = muộn nhưng sửa được, đỏ = bị loại / sai phút.</span>
          </div>
        )}
      </Html>
    </>
  );
}

/* --- Offsets + checkpoint + sink --- */
const OFF_TONE: Record<OffS, Tone> = { wait: 'muted', done: 'app', ckpt: 'ok', replay: 'kernel', gone: 'danger' };

function EosView({ s, del }: { s: S; del: Delivery }) {
  const x0 = 70;
  const w = 78;
  return (
    <>
      <text x={20} y={72} className="label" fontSize={13.5}>
        Kafka clicks · partition p7 · ad 42, phút 10:00
      </text>
      {OFFS.map((id, i) => {
        const t = OFF_TONE[s.offs[i]];
        const dup = i === 3 || i === 4;
        return (
          <g key={i} transform={`translate(${x0 + i * (w + 4)},84)`}>
            <rect width={w} height={44} rx={7} style={{ fill: `color-mix(in srgb, var(--c-${t}) 16%, transparent)`, stroke: `var(--c-${dup ? 'danger' : t})`, strokeWidth: dup ? 2 : 1.3 }} />
            <text x={w / 2} y={18} textAnchor="middle" className="label mono" fontSize={11}>
              {1000 + i}
            </text>
            <text x={w / 2} y={35} textAnchor="middle" className="label mono" fontSize={11} style={{ fill: dup ? 'var(--c-danger)' : undefined }}>
              {id}
            </text>
          </g>
        );
      })}
      {s.ckptAt >= 0 && (
        <g>
          <line x1={x0 + (s.ckptAt + 1) * (w + 4) - 2} y1={78} x2={x0 + (s.ckptAt + 1) * (w + 4) - 2} y2={140} style={{ stroke: 'var(--c-ok)', strokeWidth: 3 }} />
          <text x={x0 + (s.ckptAt + 1) * (w + 4) + 2} y={152} className="label" fontSize={12.5} style={{ fill: 'var(--c-ok)' }}>
            barrier · checkpoint #41
          </text>
        </g>
      )}
      <Box x={20} y={168} w={280} h={140} title="Flink state (RAM/RocksDB)" sub={s.eosCrash ? '✗ TaskManager chết' : 'subtask đọc p7'} tone={s.eosCrash ? 'danger' : 'dns'} active>
        <Html x={8} y={46} w={264} h={88}>
          <MiniTable head={[]} rows={s.eosState} tone={s.eosCrash ? 'danger' : 'dns'} empty="(chưa đọc)" />
        </Html>
      </Box>
      <Box x={316} y={168} w={260} h={140} title="Checkpoint trên S3" sub="offset + state, cùng lúc" tone="ok" active={s.ckptAt >= 0}>
        <Html x={8} y={46} w={244} h={88}>
          <MiniTable head={[]} rows={s.eosCkpt} tone="ok" empty="(chưa có)" />
        </Html>
      </Box>
      <Box x={592} y={168} w={354} h={140} title={del === 'txn' ? 'Kafka ad-counts → ClickHouse' : del === 'idem' ? 'ClickHouse ReplacingMergeTree' : 'ClickHouse SummingMergeTree'} sub={`SELECT → ${s.eosRead.v}`} tone={s.eosSinkTone} active={s.eosSink.length > 0}>
        <Html x={8} y={46} w={338} h={88}>
          <MiniTable head={['ad', 'phút', 'click', 'ghi chú']} rows={s.eosSink} tone={s.eosSinkTone} empty="(chưa ghi)" />
        </Html>
      </Box>
      <Html x={15} y={318} w={930} h={124}>
        {s.eosCmp ? (
          <div style={{ ...card('muted'), padding: '2px 10px' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5 }}>
              <thead>
                <tr style={{ color: 'var(--muted)', textAlign: 'left' }}>
                  <th style={{ fontWeight: 400, padding: '1px 6px' }}>Kiểu</th>
                  <th style={{ fontWeight: 400, padding: '1px 6px' }}>Không crash</th>
                  <th style={{ fontWeight: 400, padding: '1px 6px' }}>Sau replay</th>
                  <th style={{ fontWeight: 400, padding: '1px 6px' }}>Trễ thêm</th>
                  <th style={{ fontWeight: 400, padding: '1px 6px' }}>Điều kiện</th>
                </tr>
              </thead>
              <tbody>
                {(
                  [
                    ['atleast', '10', '20', '0', 'không có: trùng client + trùng replay'],
                    ['idem', '9', '9', '0', 'tính lại phải tất định (event time)'],
                    ['txn', '9', '9', '≤ 30 s', 'sink hỗ trợ transaction, read_committed'],
                  ] as [Delivery, string, string, string, string][]
                ).map((rw) => (
                  <tr key={rw[0]} style={{ fontWeight: rw[0] === del ? 700 : 400, background: rw[0] === del ? 'color-mix(in srgb, var(--c-dns) 14%, transparent)' : undefined }}>
                    <td style={{ padding: '1px 6px' }}>{DEL_NAME[rw[0]]}</td>
                    <td style={{ padding: '1px 6px', fontFamily: 'var(--mono)', fontSize: 12, color: rw[1] === '9' ? 'var(--c-ok)' : 'var(--c-danger)' }}>{rw[1]}</td>
                    <td style={{ padding: '1px 6px', fontFamily: 'var(--mono)', fontSize: 12, color: rw[2] === '9' ? 'var(--c-ok)' : 'var(--c-danger)' }}>{rw[2]}</td>
                    <td style={{ padding: '1px 6px', fontFamily: 'var(--mono)', fontSize: 12 }}>{rw[3]}</td>
                    <td style={{ padding: '1px 6px' }}>{rw[4]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div style={{ ...card('muted'), fontSize: 14 }}>
            <b>{DEL_NAME[del]}.</b> Đúng là <b>9</b> click (10 offset, c-7f2 lặp). Màu offset: xám = chưa đọc, xanh dương = đã xử lý, xanh lá =
            nằm trong checkpoint, cam = đọc lại sau sự cố. Viền đỏ = cùng click_id.
          </div>
        )}
      </Html>
    </>
  );
}

/* --- Hot key --- */
function HotView({ s }: { s: S }) {
  const maxL = 16;
  const bx = 40;
  return (
    <>
      <text x={bx} y={70} className="label" fontSize={13.5}>
        Tải vào mỗi subtask cửa sổ (nghìn sự kiện/s) · vạch đỏ: sức chịu ~{k(E.slotCap)}/s
      </text>
      {s.hotLoads.map((v, i) => {
        const hh = (v / maxL) * 190;
        const over = v > E.slotCap / 1000;
        return (
          <g key={i}>
            <rect x={bx + 10 + i * 52} y={280 - hh} width={36} height={hh} rx={4} style={{ fill: `var(--c-${over ? 'danger' : 'kernel'})`, opacity: 0.7 }} />
            <text x={bx + 28 + i * 52} y={274 - hh} textAnchor="middle" className="label mono" fontSize={10.5}>
              {v.toFixed(1).replace('.', ',')}
            </text>
            <text x={bx + 28 + i * 52} y={298} textAnchor="middle" className="label mono" fontSize={10.5} style={{ fill: 'var(--muted)' }}>
              {s.hotSalt ? `#${i}` : `st${i}`}
            </text>
            <text x={bx + 28 + i * 52} y={314} textAnchor="middle" className="label mono" fontSize={10} style={{ fill: over ? 'var(--c-danger)' : 'var(--muted)' }}>
              {s.hotCpu[i]}%
            </text>
          </g>
        );
      })}
      <line x1={bx} y1={280 - (10 / maxL) * 190} x2={bx + 430} y2={280 - (10 / maxL) * 190} style={{ stroke: 'var(--c-danger)', strokeWidth: 1.5, strokeDasharray: '6 4' }} />
      <line x1={bx} y1={280} x2={bx + 430} y2={280} style={{ stroke: 'var(--line-2)' }} />
      <Html x={500} y={80} w={445} h={240}>
        <div style={{ ...card(s.hotSalt ? 'ok' : 'danger'), fontSize: 14 }}>
          {s.hotSalt ? (
            <>
              <b>Hai tầng</b>
              <div style={{ ...mono, whiteSpace: 'pre', lineHeight: 1.55, marginTop: 4 }}>
                {`click c-… → salt = hash(click_id) % 8
tầng 1: keyBy("777#salt") → cửa sổ 1′
        777#0 = 1.930   …   777#7 = 1.905
tầng 2: keyBy(777) → cộng bản MỚI NHẤT
        của 8 salt → 777@10:00 = 15.320`}
              </div>
              <div style={{ marginTop: 6 }}>Chỉ salt khoá nóng (top-N theo tốc độ), cập nhật mỗi phút.</div>
            </>
          ) : (
            <>
              <b>Key = ad_id</b>: ad 777 = 30% lưu lượng = 15,6k/s, tất cả vào subtask st3.
              <ul style={ul}>
                <li>st3: CPU 156%, backpressure lan về nguồn</li>
                <li>lag tăng ~5k/s → 18 triệu sau 1 giờ</li>
                <li>mọi quảng cáo cùng st3 cũng đứng</li>
                <li>thêm máy không giúp: 1 khoá = 1 subtask</li>
              </ul>
            </>
          )}
        </div>
      </Html>
    </>
  );
}

function ReconView() {
  const th: CSSProperties = { textAlign: 'left', padding: '3px 8px', color: 'var(--muted)', fontWeight: 400 };
  const td: CSSProperties = { padding: '4px 8px', borderTop: '1px solid var(--line-2)', fontFamily: 'var(--mono)', fontSize: 12 };
  const rows = [
    ['42', '312', '313', '0,32%', 'L2 muộn 2 phút', 'kernel'],
    ['777', '612.408', '612.431', '0,0038%', 'click muộn', 'ok'],
    ['901', '1.877', '1.877', '0', '', 'ok'],
    ['Cả giờ 10', '41.666.120', '41.667.370', '0,0030%', '< 0,01% → chốt', 'ok'],
  ];
  return (
    <Html x={15} y={50} w={930} h={392}>
      <div style={{ display: 'grid', gridTemplateColumns: '1.35fr 1fr', gap: 12 }}>
        <div style={card('hw')}>
          <b>Đối soát giờ 10:00–11:00</b> <span style={{ color: 'var(--muted)' }}>(chạy lúc 11:05)</span>
          <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 4, fontSize: 13.5 }}>
            <thead>
              <tr>
                <th style={th}>ad</th>
                <th style={th}>stream</th>
                <th style={th}>batch (raw)</th>
                <th style={th}>lệch</th>
                <th style={th}>vì sao</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r[0]}>
                  <td style={{ ...td, fontFamily: 'var(--hand)', fontSize: 14 }}>{r[0]}</td>
                  <td style={td}>{r[1]}</td>
                  <td style={{ ...td, fontWeight: 700 }}>{r[2]}</td>
                  <td style={{ ...td, color: `var(--c-${r[5]})` }}>{r[3]}</td>
                  <td style={{ ...td, fontFamily: 'var(--hand)', fontSize: 13.5 }}>{r[4]}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ marginTop: 8, fontSize: 14 }}>
            Một quảng cáo nhỏ có thể lệch % lớn vì vài click muộn; ngưỡng báo động đặt trên <b>tổng</b> và trên <b>số tiền</b>, không trên từng
            hàng.
          </div>
        </div>
        <div style={{ display: 'grid', gap: 10, alignContent: 'start' }}>
          <div style={card('ok')}>
            <b>Lệch &lt; 0,01%</b>: hoá đơn dùng số batch; ghi đè số batch vào ClickHouse cho giờ đó.
          </div>
          <div style={card('danger')}>
            <b>Lệch lớn</b>: báo động, dừng xuất hoá đơn. Thường là bug: dedupe hỏng, mất partition, sink lỗi.
          </div>
          <div style={card('muted')}>
            <b>Lambda</b>: hai đường (stream + batch), hai bộ code phải khớp nhau. <b>Kappa</b>: chỉ stream, sửa bằng replay từ Kafka.
          </div>
        </div>
      </div>
    </Html>
  );
}

const COST = [
  ['Click tracker', '12 node nhỏ, sau LB', 1200],
  ['Kafka', '6 broker, ~4,2 TB, RF 3', 3000],
  ['Flink', `${E.tms} TaskManager + 2 JobManager (HA)`, 1500],
  ['ClickHouse', '3 shard × 2 replica', 4000],
  ['S3 raw', `~${E.s3YearTB.toFixed(1)} TB/năm, tích luỹ`, 340],
  ['Batch đối soát', 'Spark spot, ~1 h/ngày', 600],
] as const;
const COST_SUM = COST.reduce((a, c) => a + c[2], 0);

const TRADE = [
  ['Event time + watermark', 'Đúng phút, tất định khi replay', 'Phải chờ watermark: trễ +10 s', 'Luôn, khi số liệu là tiền'],
  ['Cho muộn 1 phút', 'Ít click bị loại hơn', 'Giữ state lâu hơn, phát lại nhiều lần', 'Khi có client di động'],
  ['Upsert idempotent', 'Đơn giản, tươi ngay', 'Cần tính lại tất định', 'Mặc định cho bảng tổng hợp'],
  ['Sink 2PC (Kafka txn)', 'Đúng cả với sink append', 'Trễ +1 chu kỳ checkpoint', 'Khi đầu ra là input của job khác'],
  ['Lambda (stream + batch)', 'Hoá đơn có bằng chứng', 'Hai bộ code phải khớp', 'Tiền, kiểm toán'],
  ['Salt × 8 khoá nóng', 'Chia tải hot key', 'Thêm một tầng gộp', 'Khi top-1 khoá > sức một slot'],
  ['Checkpoint 30 s (vs 5 s)', 'Ít overhead', 'Replay nhiều hơn, 2PC trễ hơn', 'Tuỳ SLO độ tươi'],
];

function CostView({ n }: { n: number }) {
  const th: CSSProperties = { textAlign: 'left', padding: '2px 8px', color: 'var(--muted)', fontWeight: 400 };
  const td: CSSProperties = { padding: '3px 8px', borderTop: '1px solid var(--line-2)', verticalAlign: 'top' };
  return (
    <Html x={15} y={50} w={930} h={392}>
      {n === 1 ? (
        <div style={card('dns')}>
          <b>Chi phí ước tính mỗi tháng</b> <span style={{ color: 'var(--muted)' }}>(on-demand, số tròn để so sánh)</span>
          <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 4, fontSize: 14 }}>
            <tbody>
              {COST.map((c) => (
                <tr key={c[0]}>
                  <td style={{ ...td, width: 160 }}>{c[0]}</td>
                  <td style={td}>{c[1]}</td>
                  <td style={{ ...td, textAlign: 'right', fontFamily: 'var(--mono)', fontSize: 12.5 }}>${fmt(c[2])}</td>
                  <td style={{ ...td, width: 220 }}>
                    <div style={{ height: 10, width: `${(c[2] / 4000) * 100}%`, background: 'var(--c-dns)', opacity: 0.6, borderRadius: 5, marginTop: 4 }} />
                  </td>
                </tr>
              ))}
              <tr>
                <td style={{ ...td, fontWeight: 700 }}>Tổng</td>
                <td style={td}>30 tỷ click/tháng</td>
                <td style={{ ...td, textAlign: 'right', fontFamily: 'var(--mono)', fontSize: 12.5, fontWeight: 700 }}>${fmt(COST_SUM)}</td>
                <td style={{ ...td, fontWeight: 700 }}>≈ ${((COST_SUM / 30e9) * 1e6).toFixed(2)} / triệu click</td>
              </tr>
            </tbody>
          </table>
        </div>
      ) : (
        <div style={{ ...card('dns'), padding: '4px 10px' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5 }}>
            <thead>
              <tr>
                <th style={th}>Lựa chọn</th>
                <th style={th}>Được</th>
                <th style={th}>Mất</th>
                <th style={th}>Khi nào</th>
              </tr>
            </thead>
            <tbody>
              {TRADE.map((t) => (
                <tr key={t[0]}>
                  <td style={{ ...td, fontWeight: 700 }}>{t[0]}</td>
                  <td style={td}>{t[1]}</td>
                  <td style={td}>{t[2]}</td>
                  <td style={td}>{t[3]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Html>
  );
}

const PV = [
  ['Con số trước', '1 tỷ/ngày → 11,6k/s TB, 50k/s đỉnh. Một hàng nóng chỉ chịu ~1k UPDATE/s.'],
  ['Log bền, replay được', 'Tracker chỉ ghi Kafka (acks=all, idempotent) rồi 302. Mọi thứ sau đó tính lại được.'],
  ['Event time', 'Cửa sổ theo giờ bấm, watermark = max − 10 s, cho muộn 1 phút, muộn hơn ra side output.'],
  ['Exactly-once có phạm vi', 'Nguồn replay + checkpoint (offset cùng state) + sink idempotent hoặc 2PC. Click gửi lại: click_id.'],
  ['Hot key', 'Salt theo hash(click_id), gộp hai tầng bằng bản mới nhất; chỉ salt khoá nóng.'],
  ['Đối soát', 'Raw trên S3 theo giờ sự kiện, batch mỗi giờ, lệch > 0,01% là bug → báo động.'],
  ['Sự cố', 'Flink chết: khôi phục checkpoint, Kafka giữ lag, dư công suất ×2 để bắt kịp.'],
  ['Câu hỏi ngược', 'Click muộn bao lâu còn tính? Số nào là sự thật cho hoá đơn? Dashboard cần tươi tới đâu?'],
];

function PvView() {
  return (
    <Html x={15} y={50} w={930} h={392}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        {PV.map((p, i) => (
          <div key={p[0]} style={{ ...card(i === 7 ? 'ok' : 'dns'), fontSize: 14, padding: '4px 10px' }}>
            <b>
              {i + 1}. {p[0]}
            </b>
            <div>{p[1]}</div>
          </div>
        ))}
      </div>
    </Html>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const time = parseTime(inputs.time);
  const del = parseDel(inputs.delivery);
  return (
    <Stage label="Đếm click quảng cáo">
      <PhaseBar phase={s.phase} />
      {s.view === 'req' && <ReqView req={s.req} />}
      {s.view === 'est' && <EstView n={s.est} />}
      {s.view === 'naive' && <NaiveView n={s.naive} />}
      {s.view === 'arch' && <ArchView s={s} />}
      {s.view === 'time' && <TimeView s={s} mode={time} />}
      {s.view === 'eos' && <EosView s={s} del={del} />}
      {s.view === 'hot' && <HotView s={s} />}
      {s.view === 'recon' && <ReconView />}
      {s.view === 'cost' && <CostView n={s.cost} />}
      {s.view === 'pv' && <PvView />}
      <Html x={10} y={448} w={940} h={50}>
        <div style={{ display: 'flex', gap: 8, height: '100%' }}>
          <Tile label="Click vào" s={s.tiles.rate} />
          <Tile label="Kafka lag" s={s.tiles.lag} />
          <Tile label="ad 42 · 10:00" s={s.tiles.val} />
          <Tile label="Đếm trùng" s={s.tiles.dup} />
          <Tile label="Độ tươi dashboard" s={s.tiles.fresh} />
        </div>
      </Html>
      <Html x={10} y={502} w={940} h={34}>
        <div
          style={{
            borderTop: '1.5px dashed var(--line-2)',
            paddingTop: 4,
            fontSize: 15,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            color: s.status.tone === 'muted' ? 'var(--text)' : `var(--c-${s.status.tone})`,
          }}
        >
          {s.status.v}
        </div>
      </Html>
    </Stage>
  );
}

/* ================================================================
   Giải thích
   ================================================================ */

function Explain() {
  return (
    <>
      <h2>Yêu cầu &amp; SLO</h2>
      <p>
        Nền tảng quảng cáo tính tiền theo click. 1 tỷ click mỗi ngày. Nhà quảng cáo xem số click theo phút; hệ thống trừ ngân sách và xuất hoá
        đơn theo giờ. Đây là bài toán <b>đếm</b>, nhưng đếm tiền: thiếu là mất doanh thu, thừa là thu oan và mất uy tín.
      </p>
      <ul>
        <li>Redirect p99 &lt; 50 ms; ingest sẵn sàng 99,99%; không mất click đã ack.</li>
        <li>Dashboard tươi ≤ 2 phút. Hoá đơn chốt sau 1 giờ, lệch &lt; 0,01% so với đếm lại từ raw.</li>
        <li>Query 30 ngày của một campaign &lt; 1 s.</li>
      </ul>
      <p>
        Điểm mấu chốt khi đọc SLO: "tươi" và "đúng" có <b>hạn chót khác nhau</b>, nên không cần một đường ống vừa nhanh vừa đúng tuyệt đối.
      </p>

      <h2>Ước lượng</h2>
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

      <h2>Thiết kế ngây thơ và chỗ gãy</h2>
      <p>
        <code>UPDATE ad_stats SET clicks = clicks + 1</code> cho mỗi click. Gãy ở ba chỗ: (1) 50k ghi/s vượt sức một primary, và một quảng cáo
        viral dồn mọi UPDATE vào <b>một hàng</b> (khoá hàng tuần tự hoá, trần ~1k/s); (2) timeout + thử lại = đếm hai lần mà không biết; (3)
        không có raw event, không có click_id, dùng giờ server: không chứng minh được hoá đơn.
      </p>

      <h2>Kiến trúc</h2>
      <ol>
        <li>
          <b>Click tracker</b>: kiểm chữ ký click_id, gửi Kafka với <code>acks=all</code>, <code>enable.idempotence=true</code>, rồi 302.
        </li>
        <li>
          <b>Kafka</b> topic <code>clicks</code>: 64 partition, RF 3, giữ 7 ngày. Nguồn replay được.
        </li>
        <li>
          <b>Flink</b>: dedupe theo click_id (state TTL 10 phút) → cửa sổ tumbling 1 phút theo event time → sink. Checkpoint 30 s lên S3.
        </li>
        <li>
          <b>ClickHouse</b> <code>ReplacingMergeTree</code> khoá (ad_id, minute) cho dashboard; đọc bằng <code>FINAL</code> hoặc{' '}
          <code>argMax</code>.
        </li>
        <li>
          <b>S3 raw</b> (Kafka Connect, Parquet, phân vùng theo giờ sự kiện) + <b>batch đối soát</b> mỗi giờ.
        </li>
      </ol>

      <h2>Đi sâu 1: event time, watermark, sự kiện muộn</h2>
      <p>
        <b>Processing time</b> chia cửa sổ theo đồng hồ máy: đơn giản, nhưng click tới muộn rơi sang phút sau, và chạy lại sau sự cố ra số
        khác. <b>Event time</b> chia theo giờ bấm; vì không biết còn click nào trên đường, Flink dùng <b>watermark</b> (ở đây: giờ sự kiện lớn
        nhất − 10 s) để quyết định lúc đóng cửa sổ. <b>Allowed lateness</b> giữ state thêm một lúc để sửa kết quả khi có click muộn (phát lại,
        sink phải upsert). Muộn hơn nữa: <b>side output</b>, để batch xử lý.
      </p>
      <p>
        Lưu ý: watermark đơn giản theo "max − 10 s" bị một partition im lặng giữ lại (watermark của job là min của các nguồn). Flink có{' '}
        <code>withIdleness</code> để bỏ qua nguồn rảnh. Đồng hồ thiết bị có thể sai: tracker nên kẹp giờ sự kiện vào khoảng hợp lý quanh giờ
        server.
      </p>

      <h2>Đi sâu 2: exactly-once thật sự nghĩa là gì</h2>
      <table>
        <thead>
          <tr>
            <th>Tầng</th>
            <th>Cơ chế</th>
            <th>Bảo đảm</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Client → tracker</td>
            <td>click_id ký sẵn + dedupe</td>
            <td>Không có bảo đảm sẵn; phải tự khử trùng</td>
          </tr>
          <tr>
            <td>Tracker → Kafka</td>
            <td>Idempotent producer (PID + sequence)</td>
            <td>Thử lại không tạo bản trùng trong một partition</td>
          </tr>
          <tr>
            <td>Kafka → Flink state</td>
            <td>Checkpoint barrier: offset + state chụp cùng lúc</td>
            <td>Mỗi sự kiện tác động lên state đúng một lần</td>
          </tr>
          <tr>
            <td>Flink → sink</td>
            <td>Upsert tất định, hoặc 2PC (Kafka transaction, read_committed)</td>
            <td>Kết quả đúng một lần, dù sink được ghi nhiều lần</td>
          </tr>
        </tbody>
      </table>
      <p>
        Không có thành phần nào "exactly-once" một mình. Nói trong phỏng vấn: <i>effectively-once end-to-end = nguồn replay được + state nhất
        quán với offset + sink idempotent hoặc transactional</i>.
      </p>

      <h2>Đi sâu 3: hot key</h2>
      <p>
        Key = ad_id dồn quảng cáo viral vào một subtask. Salt khoá bằng <code>hash(click_id) % N</code> (không random, để dedupe và replay
        vẫn tất định), gộp tầng 2 bằng <b>bản mới nhất</b> của từng salt. Chỉ salt khoá nóng (phát hiện bằng đếm top-N mỗi phút).
      </p>

      <h2>Kịch bản lỗi</h2>
      <ul>
        <li>
          <b>Flink chết</b>: khôi phục từ checkpoint, đọc lại từ offset đã lưu. Sink cộng dồn → đếm trùng; sink upsert/2PC → đúng. Kafka giữ
          lag; dư công suất ×2 để bắt kịp trong ~30–60 s.
        </li>
        <li>
          <b>Sự kiện muộn sau khi cửa sổ đóng</b>: allowed lateness hoặc side output → batch.
        </li>
        <li>
          <b>Hot partition</b>: salt + gộp hai tầng.
        </li>
        <li>
          <b>Một AZ mất</b>: Kafka RF 3 trải 3 AZ, <code>min.insync.replicas=2</code>; Flink khôi phục ở AZ khác từ checkpoint trên S3.
        </li>
        <li>
          <b>Retry storm từ tracker</b> khi Kafka chậm: buffer có giới hạn trong producer, trả 302 trước khi ack (đánh đổi: mất click khi
          tracker chết) hoặc sau ack (đánh đổi: redirect chậm). Với tiền: sau ack.
        </li>
      </ul>

      <h2>Chi phí &amp; đánh đổi</h2>
      <p>
        ≈ ${fmt(COST_SUM)}/tháng, ≈ ${((COST_SUM / 30e9) * 1e6).toFixed(2)} cho mỗi triệu click. ClickHouse và Kafka chiếm phần lớn.
      </p>
      <table>
        <thead>
          <tr>
            <th>Lựa chọn</th>
            <th>Được</th>
            <th>Mất</th>
            <th>Khi nào</th>
          </tr>
        </thead>
        <tbody>
          {TRADE.map((t) => (
            <tr key={t[0]}>
              <td>{t[0]}</td>
              <td>{t[1]}</td>
              <td>{t[2]}</td>
              <td>{t[3]}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Dùng processing time cho số liệu tính tiền, rồi ngạc nhiên vì chạy lại ra số khác.</li>
        <li>Sink cộng dồn (INSERT … +n, SummingMergeTree, Redis INCRBY) sau một job "exactly-once": replay vẫn cộng hai lần.</li>
        <li>Salt bằng số ngẫu nhiên: replay đưa cùng click vào salt khác, dedupe hỏng.</li>
        <li>Tầng gộp thứ hai dùng <code>sum</code> trên luồng kết quả có phát lại: đếm chồng.</li>
        <li>Dedupe state không có TTL: RocksDB phình tới khi checkpoint chậm hơn chu kỳ checkpoint.</li>
        <li>Tin "exactly-once" của Kafka bao cả việc trình duyệt gửi lại: không, đó là trùng ở tầng ứng dụng.</li>
      </ul>

      <h2>Kiểm tra bằng tay</h2>
      <pre>
        <code>{`# Lag của consumer group (job Flink dùng group click-agg để báo offset)
kafka-consumer-groups.sh --bootstrap-server kafka:9092 --describe --group click-agg

# Xem producer có bật idempotence / transaction không
kafka-console-consumer.sh --topic ad-counts --isolation-level read_committed --from-beginning

# Flink: chụp savepoint trước khi deploy bản mới, chạy lại từ đó
flink savepoint <jobId> s3://ckpt/savepoints
flink run -s s3://ckpt/savepoints/savepoint-xxxx click-agg.jar

# ClickHouse: so FINAL và không FINAL để thấy bản trùng chưa merge
clickhouse-client -q "SELECT count() FROM ad_clicks_1m WHERE ad_id=42"
clickhouse-client -q "SELECT count() FROM ad_clicks_1m FINAL WHERE ad_id=42"

# Tạo click muộn và trùng để thử: gửi cùng click_id 2 lần, và 1 click lùi 3 phút
kcat -P -b kafka:9092 -t clicks -k 42 <<< '{"click_id":"c-7f2","ad_id":42,"ts":"2026-11-30T10:00:22Z"}'`}</code>
      </pre>

      <h2>Nếu phỏng vấn</h2>
      <ul>
        {PV.map((p) => (
          <li key={p[0]}>
            <b>{p[0]}</b>: {p[1]}
          </li>
        ))}
      </ul>

      <h2>Bài tập tự làm</h2>
      <p>
        Dựng bằng Docker Compose: Kafka (1 broker), Flink (1 JobManager, 1 TaskManager), ClickHouse. Viết job đếm theo (ad, phút) với event
        time, watermark 10 s, allowed lateness 1 phút, dedupe theo click_id. Viết script sinh 1.000 click/s với 1% gửi lại và 0,5% muộn 2 phút.
        Giết TaskManager giữa chừng (<code>docker kill</code>) và chứng minh số trong ClickHouse vẫn bằng đếm lại từ file raw. Thử đổi sink
        sang SummingMergeTree để thấy số bị nhân đôi.
      </p>

      <h2>Liên kết bài khác</h2>
      <ul>
        <li>
          <a href="/courses/infrastructure-devops/kafka">Kafka</a>, <a href="/courses/distributed-systems/message-queue">Message queue</a>,{' '}
          <a href="/courses/api-security/idempotency-key">Idempotency key</a>.
        </li>
        <li>
          <a href="/courses/distributed-systems/clocks-ordering">Đồng hồ và thứ tự sự kiện</a>,{' '}
          <a href="/courses/distributed-systems/two-phase-commit">Two-phase commit</a>,{' '}
          <a href="/courses/distributed-systems/transactional-outbox">Transactional outbox</a>.
        </li>
        <li>
          <a href="/courses/scalability-reliability/cqrs-event-sourcing">CQRS &amp; event sourcing</a>,{' '}
          <a href="/courses/database/lsm-tree">LSM tree</a>, <a href="/courses/capstone/like-counter">Đếm like</a>.
        </li>
        <li>
          Cùng chặng: <a href="/courses/capstone/distributed-scheduler">Bộ lập lịch 100 triệu job</a>,{' '}
          <a href="/courses/capstone/multi-region-failover">Chạy hai region</a>.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'ad-click-aggregation',
  section: 'capstone',
  order: 933,
  level: 'Senior',
  title: 'Đếm click quảng cáo để tính tiền: không thiếu, không thừa',
  short: 'Kafka, cửa sổ thời gian, sự kiện đến muộn, chống trùng và đối soát',
  summary:
    '1 tỷ click/ngày: thu qua Kafka, gộp theo cửa sổ 1 phút, watermark và sự kiện muộn, chống trùng theo click id, exactly-once trong pipeline, lưu kết quả OLAP và đối soát batch với stream.',
  code: [
    { name: 'agg', lang: 'go', source: '', variants: AGG, caption: 'Lõi job đếm: dedupe, watermark, cửa sổ, salt, checkpoint' },
    { name: 'clicks.sql', lang: 'sql', source: SQL, caption: 'ClickHouse: bảng tổng hợp, đối soát; bản ngây thơ trên PostgreSQL' },
  ],
  inputs: [
    {
      key: 'time',
      label: 'Đi sâu 1: thời gian',
      type: 'select',
      options: [
        { value: 'event', label: 'Event time + watermark + muộn 1′' },
        { value: 'strict', label: 'Event time, không cho muộn' },
        { value: 'processing', label: 'Processing time' },
      ],
    },
    {
      key: 'delivery',
      label: 'Đi sâu 2: giao nhận',
      type: 'select',
      options: [
        { value: 'idem', label: 'Dedupe + upsert idempotent' },
        { value: 'txn', label: 'Dedupe + 2PC (Kafka txn)' },
        { value: 'atleast', label: 'At-least-once, cộng dồn' },
      ],
    },
    { key: 'crash', label: 'Flink chết giữa chừng', type: 'toggle', hint: 'TaskManager mất sau khi phát kết quả, trước checkpoint' },
    { key: 'hot', label: 'Quảng cáo viral (hot key)', type: 'toggle', hint: '1 quảng cáo = 30% lưu lượng' },
  ],
  defaults: { time: 'event', delivery: 'idem', crash: false, hot: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Click / tracker / sự kiện đúng chỗ' },
    { tone: 'kernel', label: 'Kafka / muộn nhưng sửa được' },
    { tone: 'dns', label: 'Flink / bước hiện tại' },
    { tone: 'ok', label: 'ClickHouse / checkpoint / đúng' },
    { tone: 'hw', label: 'S3 raw / batch đối soát' },
    { tone: 'danger', label: 'Trùng, bị loại, quá tải' },
  ],
};

export default lesson;
