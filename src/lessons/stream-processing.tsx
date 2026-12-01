import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage, Wire, textWidth } from '../viz/primitives';

/* ================================================================
   Code hiển thị
   ================================================================ */

const JOB: CodeFile['variants'] = {
  java: {
    file: 'OrdersPerMinute.java',
    source: `// OrdersPerMinute.java: Flink DataStream API, đếm đơn mỗi phút theo event time
env.enableCheckpointing(60_000, CheckpointingMode.EXACTLY_ONCE); // offset Kafka + state chụp theo cùng barrier «ckpt»
env.setStateBackend(new EmbeddedRocksDBStateBackend(true));      // state trên đĩa, checkpoint tăng dần «ckpt»

WatermarkStrategy<Order> wm = WatermarkStrategy
    .<Order>forBoundedOutOfOrderness(Duration.ofSeconds(10))      // W = max event time − 10 s «watermark»
    .withTimestampAssigner((o, kafkaTs) -> o.placedAtMs())          // giờ đặt trên điện thoại «assign»
    .withIdleness(Duration.ofSeconds(30));                          // partition im 30 s: bỏ khỏi phép min «idle»
OutputTag<Order> tooLate = new OutputTag<>("too-late") {};

SingleOutputStreamOperator<MinuteCount> perMinute = env
    .fromSource(kafkaOrders, wm, "orders")       // KafkaSource: watermark tính riêng từng partition «source»
    .keyBy(Order::city)
    .window(TumblingEventTimeWindows.of(Duration.ofMinutes(1))) «window»
    .allowedLateness(Duration.ofMinutes(2))      // đã chốt vẫn nhận muộn ≤ 2 phút, phát lại «late»
    .sideOutputLateData(tooLate)                 // muộn hơn nữa: ra luồng riêng, không mất im lặng «side»
    .aggregate(new CountAgg(), new TagWindow()); // giữ 1 con số/cửa sổ, phát khi W ≥ cuối cửa sổ «aggregate,fire»

perMinute.addSink(JdbcSink.sink( // khoá (city, minute): phát lại thì ghi đè, không cộng dồn «sink»
    "INSERT INTO orders_per_minute VALUES (?, ?, ?) ON CONFLICT (city, minute) DO UPDATE SET n = EXCLUDED.n", «sink»
    (ps, c) -> { ps.setString(1, c.city()); ps.setTimestamp(2, c.minute()); ps.setLong(3, c.n()); }, jdbcOpts));
perMinute.getSideOutput(tooLate).sinkTo(lateTopicSink); «side»
`,
  },
  go: {
    file: 'window.go',
    source: `// window.go: cửa sổ 1 phút theo event time trên consumer Kafka (segmentio/kafka-go), bản tối giản
const delay, lateness, idleAfter = 10 * time.Second, 2 * time.Minute, 30 * time.Second «watermark,late»
counts, fired := map[time.Time]int{}, map[time.Time]bool{}
maxTs, lastSeen := map[int]time.Time{}, map[int]time.Time{} «watermark»
var wm time.Time

for { «source»
	m, err := r.FetchMessage(ctx) «source»
	if err != nil { return err }
	var o Order
	_ = json.Unmarshal(m.Value, &o)
	ts := o.PlacedAt // event time: giờ đặt trên điện thoại, không phải m.Time «assign»
	win := ts.Truncate(time.Minute) «window»
	switch end := win.Add(time.Minute); {
	case end.After(wm): // cửa sổ còn mở «aggregate»
		counts[win]++ «aggregate»
	case end.Add(lateness).After(wm): // đã chốt, còn trong allowed lateness «late»
		counts[win]++; upsert(win, counts[win]) // phát lại, sink ghi đè «late,sink»
	default: // quá muộn: đẩy ra topic riêng «side»
		_ = lateW.WriteMessages(ctx, kafka.Message{Value: m.Value}) «side»
	}
	if ts.After(maxTs[m.Partition]) { maxTs[m.Partition] = ts } «watermark»
	lastSeen[m.Partition] = time.Now() «idle»
	if w, ok := minActive(maxTs, lastSeen, idleAfter); ok && w.Add(-delay).After(wm) { wm = w.Add(-delay) } «watermark,idle»
	for w, n := range counts { «fire»
		if !fired[w] && !w.Add(time.Minute).After(wm) { upsert(w, n); fired[w] = true } «fire,sink»
	}
	_ = r.CommitMessages(ctx, m) // state nằm trong RAM: chết là mất số đếm, Flink giữ nó trong checkpoint «ckpt»
}
`,
  },
  node: {
    file: 'window.ts',
    source: `// window.ts: cửa sổ 1 phút theo event time trên consumer Kafka (kafkajs), bản tối giản
const DELAY = 10_000, LATENESS = 120_000, IDLE_AFTER = 30_000; «watermark,late»
const counts = new Map<number, number>(), fired = new Set<number>();
const maxTs = new Map<number, number>(), lastSeen = new Map<number, number>(); «watermark»
let wm = -Infinity;
const bump = (w: number) => counts.set(w, (counts.get(w) ?? 0) + 1).get(w)!;

// autoCommit: offset được commit, nhưng state nằm trong RAM: sập là mất số đếm «ckpt»
await consumer.run({ autoCommit: true, eachMessage: async ({ partition, message }) => { «source»
  const ts = Date.parse(JSON.parse(message.value!.toString()).placedAt); // không dùng message.timestamp «assign»
  const win = ts - (ts % 60_000), end = win + 60_000; «window»
  if (end > wm) bump(win); // cửa sổ còn mở «aggregate»
  else if (end + LATENESS > wm) await upsert(win, bump(win)); // đã chốt, còn trong allowed lateness «late,sink»
  else await producer.send({ topic: "orders-too-late", messages: [message] }); «side»
  maxTs.set(partition, Math.max(maxTs.get(partition) ?? -Infinity, ts)); «watermark»
  lastSeen.set(partition, Date.now()); «idle»
  wm = Math.max(wm, minActive(maxTs, lastSeen, IDLE_AFTER) - DELAY); «watermark,idle»
  for (const [w, n] of counts) «fire»
    if (!fired.has(w) && w + 60_000 <= wm) { await upsert(w, n); fired.add(w); } «fire,sink»
}});
`,
  },
  csharp: {
    file: 'Window.cs',
    source: `// Window.cs: cửa sổ 1 phút theo event time trên consumer Kafka (Confluent.Kafka), bản tối giản
var delay = TimeSpan.FromSeconds(10); var lateness = TimeSpan.FromMinutes(2); «watermark,late»
var counts = new Dictionary<DateTime, int>(); var fired = new HashSet<DateTime>();
var maxTs = new Dictionary<int, DateTime>(); var lastSeen = new Dictionary<int, DateTime>(); «watermark»
var wm = DateTime.MinValue;

while (!ct.IsCancellationRequested) «source»
{
    var cr = consumer.Consume(ct); // EnableAutoCommit = false «source»
    var ts = JsonSerializer.Deserialize<Order>(cr.Message.Value)!.PlacedAt; // không dùng Message.Timestamp «assign»
    var win = new DateTime(ts.Ticks - ts.Ticks % TimeSpan.TicksPerMinute, DateTimeKind.Utc); var end = win.AddMinutes(1); «window»
    if (end > wm) counts[win] = counts.GetValueOrDefault(win) + 1; // cửa sổ còn mở «aggregate»
    else if (end + lateness > wm) { counts[win] = counts.GetValueOrDefault(win) + 1; await Upsert(win, counts[win]); } «late,sink»
    else await lateProducer.ProduceAsync("orders-too-late", cr.Message); «side»
    int p = cr.Partition.Value;
    if (ts > maxTs.GetValueOrDefault(p)) maxTs[p] = ts; «watermark»
    lastSeen[p] = DateTime.UtcNow; «idle»
    if (MinActive(maxTs, lastSeen, TimeSpan.FromSeconds(30)) is { } m && m - delay > wm) wm = m - delay; «watermark,idle»
    foreach (var (w, n) in counts) «fire»
        if (!fired.Contains(w) && w.AddMinutes(1) <= wm) { await Upsert(w, n); fired.Add(w); } «fire,sink»
    consumer.Commit(cr); // state nằm trong RAM: sập là mất số đếm, Flink giữ nó trong checkpoint «ckpt»
}
`,
  },
  rust: {
    file: 'window.rs',
    source: `// window.rs: cửa sổ 1 phút theo event time trên consumer Kafka (rdkafka), bản tối giản
const DELAY: i64 = 10_000; const LATENESS: i64 = 120_000; const IDLE_AFTER: i64 = 30_000; «watermark,late»
let (mut counts, mut fired) = (BTreeMap::<i64, u64>::new(), HashSet::<i64>::new());
let (mut max_ts, mut last_seen) = (HashMap::<i32, i64>::new(), HashMap::<i32, i64>::new()); «watermark»
let mut wm = i64::MIN;

loop { «source»
    let m = consumer.recv().await?; // enable.auto.commit = false «source»
    let o: Order = serde_json::from_slice(m.payload().unwrap_or_default())?;
    let ts = o.placed_at_ms; // event time, không dùng m.timestamp() «assign»
    let (win, end) = (ts - ts.rem_euclid(60_000), ts - ts.rem_euclid(60_000) + 60_000); «window»
    if end > wm { *counts.entry(win).or_default() += 1; } // cửa sổ còn mở «aggregate»
    else if end + LATENESS > wm { let n = counts.entry(win).or_default(); *n += 1; upsert(&db, win, *n).await?; } «late,sink»
    else { let _ = late_tx.send(FutureRecord::<(), _>::to("orders-too-late").payload(m.payload().unwrap_or_default()), Duration::ZERO).await; } «side»
    let e = max_ts.entry(m.partition()).or_insert(i64::MIN); *e = (*e).max(ts); «watermark»
    last_seen.insert(m.partition(), now_ms()); «idle»
    if let Some(min) = min_active(&max_ts, &last_seen, IDLE_AFTER) { wm = wm.max(min - DELAY); } «watermark,idle»
    for (&w, &n) in &counts { «fire»
        if !fired.contains(&w) && w + 60_000 <= wm { upsert(&db, w, n).await?; fired.insert(w); } «fire,sink»
    }
    consumer.commit_message(&m, CommitMode::Async)?; // state trong RAM: sập là mất, Flink dùng checkpoint «ckpt»
}
`,
  },
};

const FLINK_SQL = `-- Flink SQL: cùng job, watermark khai báo ngay trên bảng nguồn
SET 'table.exec.source.idle-timeout' = '30 s';   -- partition im lặng thì bỏ khỏi phép min

CREATE TABLE orders (
  order_id   STRING,
  city       STRING,
  placed_at  TIMESTAMP_LTZ(3),                    -- event time: giờ đặt trên điện thoại
  WATERMARK FOR placed_at AS placed_at - INTERVAL '10' SECOND
) WITH (
  'connector' = 'kafka',
  'topic' = 'orders',
  'properties.bootstrap.servers' = 'kafka:9092',
  'properties.group.id' = 'orders-per-minute',
  'scan.startup.mode' = 'group-offsets',
  'format' = 'json'
);

-- Window TVF: TUMBLE 1 phút; HOP(..., slide, size) cho sliding; SESSION cho session
SELECT city, window_start, COUNT(*) AS n
FROM TABLE(TUMBLE(TABLE orders, DESCRIPTOR(placed_at), INTERVAL '1' MINUTE))
GROUP BY city, window_start, window_end;
`;

/* ================================================================
   Dữ liệu & mô phỏng
   ================================================================ */

type Mode = 'processing' | 'event';
type Late = 'drop' | 'side' | 'update';
type Idle = 'stuck' | 'idleness';
interface Cfg {
  mode: Mode;
  delay: number;
  late: Late;
  idle: Idle;
}

/** et = event time (giây kể từ 10:00:00, giờ đặt trên điện thoại), at = lúc tới Flink, p = partition. */
interface Ev {
  id: string;
  et: number;
  at: number;
  p: 0 | 1;
}

const EVENTS: Ev[] = (
  [
    ['a1', 4, 5, 0], ['a2', 15, 16, 1], ['a3', 27, 29, 0], ['a4', 38, 39, 1], ['a5', 44, 45, 0], ['a6', 56, 58, 1],
    ['b1', 62, 63, 0], ['b2', 70, 71, 1], ['m1', 50, 73, 0], ['b3', 81, 82, 0], ['b4', 93, 95, 1], ['b5', 104, 105, 0],
    ['m2', 46, 106, 1], ['b6', 116, 118, 1], ['c1', 123, 124, 0], ['c2', 131, 132, 1], ['c3', 142, 143, 0],
    ['c4', 155, 156, 0], ['c5', 168, 169, 0], ['c6', 177, 178, 0], ['d1', 185, 186, 0], ['d2', 199, 200, 0],
    ['d3', 214, 215, 0], ['d4', 228, 229, 0], ['d5', 243, 244, 0], ['d6', 256, 257, 0], ['m3', 21, 261, 0],
  ] as [string, number, number, 0 | 1][]
).map(([id, et, at, p]) => ({ id, et, at, p }));

const NW = 5; // cửa sổ 10:00 … 10:04
const END = 270;
const ALLOWED = 120; // allowed lateness 2 phút
const IDLE_AFTER = 30;
const TRUTH = Array.from({ length: NW }, (_, w) => EVENTS.filter((e) => Math.floor(e.et / 60) === w).length);

type Fate = 'ok' | 'upd' | 'side' | 'drop' | 'wrong';
interface Win {
  count: number;
  fired: boolean;
  firedAt: number | null;
  purged: boolean;
}
interface Emit {
  t: number;
  w: number;
  v: number;
  upd: boolean;
}
interface Sim {
  wm: number | null;
  /** Các điểm watermark tăng: [lúc, giá trị]. */
  hist: [number, number][];
  pmax: (number | null)[];
  plast: (number | null)[];
  pidle: boolean[];
  wins: Win[];
  fate: Record<string, Fate>;
  emits: Emit[];
  side: string[];
  dropped: string[];
}

function simulate(c: Cfg, tNow: number): Sim {
  const s: Sim = {
    wm: null,
    hist: [],
    pmax: [null, null],
    plast: [null, null],
    pidle: [false, false],
    wins: Array.from({ length: NW }, () => ({ count: 0, fired: false, firedAt: null, purged: false })),
    fate: {},
    emits: [],
    side: [],
    dropped: [],
  };
  const fire = (w: number, t: number) => {
    const win = s.wins[w];
    win.fired = true;
    win.firedAt = t;
    s.emits.push({ t, w, v: win.count, upd: false });
  };
  for (let t = 0; t <= tNow; t++) {
    const arrivals = EVENTS.filter((e) => e.at === t);
    if (c.mode === 'processing') {
      for (let w = 0; w < NW; w++) if (!s.wins[w].fired && (w + 1) * 60 <= t) fire(w, t);
      for (const e of arrivals) {
        const w = Math.floor(e.at / 60);
        s.wins[w].count++;
        s.fate[e.id] = Math.floor(e.et / 60) === w ? 'ok' : 'wrong';
        s.plast[e.p] = t;
        s.pmax[e.p] = Math.max(s.pmax[e.p] ?? -1e9, e.et);
      }
      continue;
    }
    for (const e of arrivals) {
      const w = Math.floor(e.et / 60);
      const win = s.wins[w];
      const end = (w + 1) * 60;
      const wm = s.wm ?? -1e9;
      if (end <= wm) {
        if (c.late === 'update' && wm < end + ALLOWED) {
          win.count++;
          s.emits.push({ t, w, v: win.count, upd: true });
          s.fate[e.id] = 'upd';
        } else if (c.late === 'drop') {
          s.dropped.push(e.id);
          s.fate[e.id] = 'drop';
        } else {
          s.side.push(e.id);
          s.fate[e.id] = 'side';
        }
      } else {
        win.count++;
        s.fate[e.id] = 'ok';
      }
      s.pmax[e.p] = Math.max(s.pmax[e.p] ?? -1e9, e.et);
      s.plast[e.p] = t;
    }
    for (const p of [0, 1]) {
      const last = s.plast[p];
      s.pidle[p] = c.idle === 'idleness' && last !== null && t - last >= IDLE_AFTER;
    }
    const active = [0, 1].filter((p) => !s.pidle[p]);
    if (active.length && active.every((p) => s.pmax[p] !== null)) {
      const cand = Math.min(...active.map((p) => s.pmax[p]!)) - c.delay;
      if (s.wm === null || cand > s.wm) {
        s.wm = cand;
        s.hist.push([t, cand]);
      }
    }
    if (s.wm !== null) {
      for (let w = 0; w < NW; w++) {
        const win = s.wins[w];
        if (!win.fired && win.count > 0 && (w + 1) * 60 <= s.wm) fire(w, t);
        if (win.fired && !win.purged && s.wm >= (w + 1) * 60 + (c.late === 'update' ? ALLOWED : 0)) win.purged = true;
      }
    }
  }
  return s;
}

/** Giây kể từ 10:00:00 → "10:01:13". */
function fmt(sec: number | null) {
  if (sec === null) return '—';
  const total = 36000 + Math.round(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
const winName = (w: number) => `10:0${w}`;

function cfgOf(inputs: Record<string, unknown>): Cfg {
  const mode = (String(inputs.mode ?? 'event') === 'processing' ? 'processing' : 'event') as Mode;
  const d = Number(inputs.delay ?? 10);
  const late = String(inputs.late ?? 'update');
  const idle = String(inputs.idle ?? 'idleness');
  return {
    mode,
    delay: d === 0 || d === 60 ? d : 10,
    late: (late === 'drop' || late === 'side' ? late : 'update') as Late,
    idle: (idle === 'stuck' ? 'stuck' : 'idleness') as Idle,
  };
}

/* ================================================================
   Kịch bản
   ================================================================ */

interface S {
  t: number;
  view: 'chart' | 'kinds' | 'ckpt';
  kind: 'sliding' | 'session';
  ck: number;
  focus: string;
}

const LATE_NAME: Record<Late, string> = { drop: 'bỏ', side: 'side output', update: 'cập nhật (allowed lateness 2 phút)' };

function build(inputs: Record<string, unknown>) {
  const c = cfgOf(inputs);
  const ev = c.mode === 'event';
  const r = recorder<S>({ t: 0, view: 'chart', kind: 'sliding', ck: 0, focus: '' });
  const s = r.state;
  const final = simulate(c, END);
  const at = (t: number) => simulate(c, t);
  const cfgText = ev
    ? `event time · độ trễ ${c.delay} s · đến muộn: ${LATE_NAME[c.late]} · ${c.idle === 'idleness' ? 'có withIdleness(30 s)' : 'không cấu hình idleness'}`
    : 'processing time (độ trễ, chính sách muộn và idleness không áp dụng)';

  /* ---------- 1. Đề bài ---------- */
  r.step({
    title: 'Đề bài: đếm đơn mỗi phút trên một luồng không bao giờ kết thúc',
    note: (
      <>
        <p>
          App mobile gửi sự kiện <code>order_placed</code> lên API, API ghi vào topic Kafka <code>orders</code> (2 partition, khoá{' '}
          <code>order_id</code>). Một job Flink đếm số đơn mỗi phút của từng thành phố, ghi vào bảng <code>orders_per_minute</code> để
          dashboard điều phối shipper. Bài theo dõi một thành phố, 27 đơn trong 4 phút rưỡi.
        </p>
        <p>
          Với batch, "phút 10:00 có bao nhiêu đơn" là câu hỏi dễ: đọc hết file rồi đếm. Với stream, dữ liệu <b>không bao giờ hết</b>: job
          phải tự quyết <b>lúc nào</b> đủ tin để chốt con số, trong khi điện thoại mất sóng vẫn gửi đơn cũ tới sau vài giây, vài phút.
        </p>
        <p className="muted">Cấu hình đang chọn: {cfgText}.</p>
      </>
    ),
    code: 'job:@source',
    log: log.app(`job orders-per-minute RUNNING · ${ev ? `watermark delay=${c.delay}s` : 'processing-time windows'}`),
  });

  /* ---------- 2. Hai đồng hồ ---------- */
  r.step(
    {
      title: 'Đơn a1: đặt lúc 10:00:04, tới Flink lúc 10:00:05',
      note: (
        <>
          <p>
            Mỗi đơn có hai mốc. <b>Event time</b>: lúc khách bấm đặt, điện thoại ghi vào trường <code>placed_at</code>.{' '}
            <b>Processing time</b>: lúc job đọc được nó, theo đồng hồ máy chạy Flink. Hình vẽ đặt processing time ở trục ngang, event time ở
            trục dọc. Đơn tới ngay thì nằm trên đường chéo; tới muộn bao nhiêu thì lệch sang phải bấy nhiêu.
          </p>
          <p>
            Bẫy hay gặp: timestamp của record Kafka (<code>CreateTime</code>) là lúc <i>API</i> gửi record, không phải lúc khách đặt. Đơn
            nằm trong hàng đợi offline của app 3 phút thì timestamp Kafka sai đúng 3 phút. Vì vậy code lấy <code>placedAt</code> trong
            payload.
          </p>
        </>
      ),
      code: 'job:@assign',
      log: log.app('a1 placed_at=10:00:04 arrival=10:00:05 partition=0'),
    },
    () => {
      s.t = 6;
      s.focus = 'a1';
    },
  );

  /* ---------- 3. Watermark ---------- */
  const s40 = at(40);
  r.step(
    {
      title: ev ? `Watermark: lời hứa "event time ≤ W đã tới đủ", lúc này W = ${fmt(s40.wm)}` : 'Processing time: không cần đoán gì, đồng hồ máy quyết',
      note: ev ? (
        <>
          <p>
            Job không biết còn đơn nào đang trên đường. <b>Watermark</b> W là một ước đoán đi kèm luồng: "từ giờ trở đi, sẽ không còn sự kiện
            nào có event time ≤ W". Cửa sổ [10:00, 10:01) chỉ được <b>chốt</b> (fire) khi W ≥ 10:01:00.
          </p>
          <p>
            Cách tính của <code>forBoundedOutOfOrderness({c.delay} s)</code>: mỗi partition nhớ event time lớn nhất đã thấy, trừ đi {c.delay}{' '}
            s. Source có nhiều partition thì W chung là <b>giá trị nhỏ nhất</b>, vì partition chậm nhất vẫn có thể còn đơn cũ. Lúc này p0 đã thấy
            tới {fmt(s40.pmax[0])}, p1 tới {fmt(s40.pmax[1])}, nên W = {fmt(s40.wm)}. Đường xanh trên hình là W theo thời gian.
          </p>
        </>
      ) : (
        <>
          <p>
            Gom theo processing time: cửa sổ [10:00, 10:01) chứa mọi đơn <b>tới</b> trong khoảng đó, theo đồng hồ máy Flink. Hết phút là chốt,
            không chờ ai, không giữ state lâu. Rất rẻ và kết quả tới nhanh nhất có thể.
          </p>
          <p>
            Cái giá: con số phụ thuộc <b>lúc dữ liệu tới</b>, không phụ thuộc lúc đơn được đặt. Mạng chậm, consumer lag, hay chạy lại job sau
            sự cố đều ra số khác cho cùng một phút.
          </p>
        </>
      ),
      code: ev ? 'job:@watermark' : 'job:@window',
      log: ev ? log.os(`watermark p0=${fmt(s40.pmax[0])}−${c.delay}s p1=${fmt(s40.pmax[1])}−${c.delay}s → W=${fmt(s40.wm)}`) : log.os('window assigner = processing time'),
    },
    () => {
      s.t = 40;
      s.focus = 'a4';
    },
  );

  /* ---------- 4. 10:01:00 trên đồng hồ ---------- */
  const s60 = at(60);
  r.step(
    {
      title: ev ? `Đồng hồ máy chạm 10:01:00 nhưng W mới ${fmt(s60.wm)}: chưa chốt` : `Đồng hồ máy chạm 10:01:00: cửa sổ 10:00 chốt = ${s60.wins[0].count}`,
      note: ev ? (
        <>
          <p>
            Job event time <b>không nhìn đồng hồ</b>. Phút 10:00 trên tường đã hết, nhưng W = {fmt(s60.wm)} &lt; 10:01:00 nên cửa sổ 10:00 vẫn
            mở. Thủ phạm là p0: đơn mới nhất nó thấy đặt lúc {fmt(s60.pmax[0])}, p1 đã tới {fmt(s60.pmax[1])}. Phép min để partition chậm nhất
            quyết định.
          </p>
          <p>
            Hệ quả hay bị quên: chạy lại job trên dữ liệu cũ (replay 1 ngày trong 10 phút) thì W chạy theo dữ liệu chứ không theo đồng hồ, và
            ra <b>đúng cùng kết quả</b>. Đó là tính tất định mà processing time không có.
          </p>
        </>
      ) : (
        <>
          <p>
            Cửa sổ 10:00 phát <b>{s60.wins[0].count}</b> đơn. Đúng ra phút 10:00 có <b>{TRUTH[0]}</b> đơn: ba đơn m1, m2, m3 đặt trong phút này
            vẫn đang kẹt trên điện thoại mất sóng. Khi tới, chúng sẽ bị đếm vào phút khác.
          </p>
        </>
      ),
      code: ev ? 'job:@watermark' : 'job:@window,@fire',
      log: ev ? log.os(`10:01:00 wall clock · W=${fmt(s60.wm)} < 10:01:00 → window 10:00 still open`) : log.ok(`window 10:00 (processing) FIRE count=${s60.wins[0].count}`),
    },
    () => {
      s.t = 60;
      s.focus = '';
    },
  );

  /* ---------- Các mốc thời gian ---------- */
  type MS = { t: number; pri: number; kind: string; w?: number };
  const ms: MS[] = [
    { t: 73, pri: 1, kind: 'm1' },
    { t: 106, pri: 1, kind: 'm2' },
    { t: 261, pri: 1, kind: 'm3' },
  ];
  if (ev) {
    final.wins.forEach((w, i) => {
      if (w.firedAt !== null) ms.push({ t: w.firedAt, pri: 0, kind: 'fire', w: i });
    });
    ms.push({ t: 150, pri: 2, kind: 'silent' });
    ms.push(c.idle === 'idleness' ? { t: 162, pri: 2, kind: 'idle' } : { t: 230, pri: 2, kind: 'stuck' });
  } else {
    [1, 2, 3].forEach((w) => ms.push({ t: (w + 1) * 60, pri: 0, kind: 'fire', w }));
  }
  ms.sort((a, b) => a.t - b.t || a.pri - b.pri);

  const lateNote = (id: string, sim: Sim, e: Ev): ReactNode => {
    const f = sim.fate[id];
    const w = Math.floor(e.et / 60);
    const wmBefore = (() => {
      const h = sim.hist.filter(([t]) => t < e.at);
      return h.length ? h[h.length - 1][1] : null;
    })();
    if (f === 'wrong')
      return (
        <p>
          Processing time xếp {id} vào cửa sổ <b>{winName(Math.floor(e.at / 60))}</b> (phút nó tới), dù khách đặt trong phút {winName(w)}.
          Phút {winName(w)} thiếu một đơn, phút {winName(Math.floor(e.at / 60))} thừa một đơn. Tổng cả ngày vẫn khớp, nhưng biểu đồ theo phút
          sai, và sai khác nhau mỗi lần chạy lại.
        </p>
      );
    if (f === 'ok')
      return (
        <p>
          Lúc {id} tới, W = {fmt(wmBefore)} &lt; {fmt((w + 1) * 60)}: cửa sổ {winName(w)} <b>chưa chốt</b>, nên {id} được cộng vào bình thường.
          Điều quyết định không phải {id} tới trễ bao nhiêu giây so với đồng hồ, mà event time của nó còn nằm trên W hay không.
        </p>
      );
    if (f === 'upd')
      return (
        <p>
          Cửa sổ {winName(w)} đã chốt (W = {fmt(wmBefore)}), nhưng còn trong <b>allowed lateness 2 phút</b>: Flink còn giữ state, cộng {id} vào
          và <b>phát lại</b> {winName(w)} = {sim.wins[w].count}. Sink nhận cùng khoá (city, {winName(w)}) lần thứ hai nên phải là upsert ghi đè
          giá trị tuyệt đối; sink kiểu <code>n = n + delta</code> hay append sẽ đếm đôi.
        </p>
      );
    if (f === 'side')
      return (
        <p>
          W = {fmt(wmBefore)} đã vượt cuối cửa sổ {winName(w)}
          {c.late === 'update' ? ' cộng cả 2 phút allowed lateness' : ''}: {id} quá muộn. Nó đi ra <b>side output</b> (topic{' '}
          <code>orders-too-late</code>), không bị mất: một job batch đối soát hằng giờ sẽ cộng bù vào bảng.
        </p>
      );
    return (
      <p>
        W = {fmt(wmBefore)} đã vượt cuối cửa sổ {winName(w)}: {id} bị <b>bỏ</b>. Flink mặc định bỏ im lặng, chỉ tăng metric{' '}
        <code>numLateRecordsDropped</code>. Nếu không ai cảnh báo trên metric đó, dashboard thiếu đơn mà không ai biết.
      </p>
    );
  };
  const lateCode = (f: Fate) => (f === 'upd' ? 'job:@late,@sink' : f === 'side' ? 'job:@side' : f === 'ok' ? 'job:@window,@aggregate' : 'job:@window');
  const lateLog = (id: string, f: Fate, sim: Sim, w: number) =>
    f === 'upd'
      ? log.ok(`${id} late → window ${winName(w)} re-FIRE count=${sim.wins[w].count}`)
      : f === 'side'
        ? log.warn(`${id} too late → side output orders-too-late`)
        : f === 'drop'
          ? log.warn(`${id} dropped · numLateRecordsDropped+1`)
          : f === 'wrong'
            ? log.warn(`${id} → processing window ${winName(Math.floor(EVENTS.find((e) => e.id === id)!.at / 60))} (đặt lúc ${fmt(EVENTS.find((e) => e.id === id)!.et)})`)
            : log.app(`${id} → window ${winName(w)} (still open)`);

  for (const m of ms) {
    const sim = at(m.t);
    if (m.kind === 'm1' || m.kind === 'm2' || m.kind === 'm3') {
      const e = EVENTS.find((x) => x.id === m.kind)!;
      const f = sim.fate[e.id];
      const lateBy = e.at - e.et;
      const cause =
        m.kind === 'm1'
          ? 'Khách ở trong thang máy, app gửi lại sau 23 giây.'
          : m.kind === 'm2'
            ? 'Điện thoại rớt 3G, app giữ đơn trong hàng đợi offline đúng 1 phút.'
            : 'Máy hết pin ngay sau khi bấm; 4 phút sau sạc lại, app mới gửi được.';
      r.step(
        {
          title: `${e.id} tới muộn ${lateBy >= 60 ? `${Math.round(lateBy / 60)} phút` : `${lateBy} giây`}: đặt ${fmt(e.et)}, tới ${fmt(e.at)}`,
          note: (
            <>
              <p>{cause}</p>
              {lateNote(e.id, sim, e)}
            </>
          ),
          code: lateCode(f),
          log: lateLog(e.id, f, sim, Math.floor(e.et / 60)),
        },
        () => {
          s.t = m.t;
          s.focus = e.id;
        },
      );
      continue;
    }
    if (m.kind === 'fire') {
      const w = m.w!;
      const win = sim.wins[w];
      const first = sim.emits.find((x) => x.w === w && !x.upd)!;
      const v = first.v;
      const right = v === TRUTH[w];
      const trigger = EVENTS.find((x) => x.at === m.t);
      r.step(
        {
          title: ev
            ? `W = ${fmt(sim.wm)} vượt ${fmt((w + 1) * 60)}: cửa sổ ${winName(w)} chốt = ${v}`
            : `Đồng hồ ${fmt(m.t)}: cửa sổ ${winName(w)} (processing) chốt = ${v}${right ? '' : `, đúng ra ${TRUTH[w]}`}`,
          note: ev ? (
            <>
              <p>
                {trigger ? `Đơn ${trigger.id} tới (đặt lúc ${fmt(trigger.et)}) đẩy` : 'Đẩy'} W lên {fmt(sim.wm)}. Cửa sổ {winName(w)} chốt và
                phát <b>{v}</b>, {m.t - (w + 1) * 60} giây sau khi phút đó kết thúc trên đồng hồ.{' '}
                {right ? 'Khớp với số đơn thật.' : `Số thật là ${TRUTH[w]}: ${TRUTH[w] - v} đơn của phút này vẫn chưa tới.`}
              </p>
              {w === 0 && (
                <p>
                  Đây là đánh đổi cốt lõi của độ trễ watermark. Độ trễ {c.delay} s: kết quả đầu tiên có lúc {fmt(m.t)}, chứa {v}/{TRUTH[0]} đơn.
                  Độ trễ nhỏ thì dashboard tươi nhưng hụt nhiều; độ trễ lớn thì đủ hơn nhưng chậm, và mỗi cửa sổ phải nằm trong state lâu hơn.
                  Đổi Inputs "độ trễ" để so: 0 s chốt lúc 10:01:11, 60 s chốt lúc 10:02:12.
                </p>
              )}
              {w > 0 && c.late === 'update' && <p className="muted">Cửa sổ đã chốt vẫn giữ state thêm 2 phút event time để nhận đơn muộn.</p>}
            </>
          ) : (
            <>
              <p>
                Hết phút trên đồng hồ là chốt: {winName(w)} = <b>{v}</b>
                {right ? ', khớp với sự thật vì không có đơn nào của phút này tới muộn.' : `, nhưng phút ${winName(w)} thật chỉ có ${TRUTH[w]} đơn.`}
              </p>
              {!right && (
                <p>
                  Hai đơn thừa là m1 và m2, đặt từ phút 10:00 nhưng tới trong phút {winName(w)}. Không có cách nào "sửa sau" vì processing time
                  không giữ thông tin đơn thuộc phút nào.
                </p>
              )}
            </>
          ),
          code: 'job:@fire,@sink',
          log: log.ok(`window ${winName(w)} FIRE count=${v}${ev ? ` at W=${fmt(sim.wm)}` : ''} → upsert`),
        },
        () => {
          s.t = m.t;
          s.focus = '';
        },
      );
      void win;
      continue;
    }
    if (m.kind === 'silent') {
      r.step(
        {
          title: `p1 im lặng từ ${fmt(132)}: W đứng ở ${fmt(sim.wm)}`,
          note: (
            <>
              <p>
                Giờ thấp điểm, khoá <code>order_id</code> rơi hết vào p0; p1 không nhận đơn nào kể từ c2 ({fmt(132)}). p0 đã thấy tới{' '}
                {fmt(sim.pmax[0])}, nhưng W = min(p0, p1) − {c.delay} s vẫn bị p1 giữ ở <b>{fmt(sim.wm)}</b>.
              </p>
              <p>
                Cửa sổ {winName(final.wins.findIndex((x) => x.firedAt === null || x.firedAt > 150))} không thể chốt dù đơn vẫn chảy đều. Không
                có lỗi nào, không exception nào: chỉ là dashboard ngừng cập nhật.
              </p>
            </>
          ),
          code: 'job:@watermark',
          log: log.warn(`partition 1: no records for ${150 - 132}s · W stuck at ${fmt(sim.wm)}`),
        },
        () => {
          s.t = 150;
          s.focus = '';
        },
      );
      continue;
    }
    if (m.kind === 'idle') {
      r.step(
        {
          title: `30 s không có dữ liệu: p1 bị đánh dấu idle, W nhảy lên ${fmt(sim.wm)}`,
          note: (
            <>
              <p>
                <code>withIdleness(30 s)</code>: partition không có record trong 30 s thì bị loại khỏi phép min. W giờ chỉ theo p0:{' '}
                {fmt(sim.pmax[0])} − {c.delay} s = <b>{fmt(sim.wm)}</b>. Các cửa sổ phía sau lại chốt bình thường.
              </p>
              <p>
                Cái giá: khi p1 có dữ liệu trở lại, nó được tính lại vào phép min, nhưng W không bao giờ đi lùi. Đơn đầu tiên của p1 mà cũ hơn W
                sẽ thành đơn muộn. Timeout quá ngắn thì partition chỉ hơi thưa cũng bị coi là idle.
              </p>
            </>
          ),
          code: 'job:@idle',
          log: log.ok(`partition 1 marked IDLE · W=${fmt(sim.wm)}`),
        },
        () => {
          s.t = 162;
          s.focus = '';
        },
      );
      continue;
    }
    if (m.kind === 'stuck') {
      const firedList = sim.wins.map((w, i) => (w.fired ? winName(i) : null)).filter(Boolean).join(', ');
      r.step(
        {
          title: `${fmt(230)}: dashboard vẫn đứng ở ${firedList || 'không có phút nào'}`,
          note: (
            <>
              <p>
                Đã 98 giây p1 không có đơn. W vẫn = {fmt(sim.wm)}. Cửa sổ đã chốt: {firedList || 'chưa có'}. Các phút sau đó nằm trong state, đủ
                đơn nhưng không được phát, và state cứ phình ra theo số cửa sổ đang mở.
              </p>
              <p>
                Sự cố thật hay gặp kiểu này: topic 48 partition nhưng producer chỉ ghi vào vài partition, một partition bị bỏ trống sau khi đổi
                khoá, hay ban đêm ít đơn. Cách sửa: <code>withIdleness</code> (hoặc <code>table.exec.source.idle-timeout</code> trong SQL), và
                cảnh báo khi <code>currentTime − watermark</code> vượt ngưỡng.
              </p>
            </>
          ),
          code: 'job:@watermark,@idle',
          log: log.warn(`watermark lag ${230 - (sim.wm ?? 0)}s · windows waiting: ${sim.wins.filter((w) => !w.fired && w.count > 0).length}`),
        },
        () => {
          s.t = 230;
          s.focus = '';
        },
      );
    }
  }

  /* ---------- Kết quả cuối ---------- */
  const wrong = final.wins.slice(0, 4).map((w, i) => ({ i, v: w.count, ok: w.fired && w.count === TRUTH[i], fired: w.fired }));
  r.step(
    {
      title: `${fmt(END)}: so kết quả với sự thật`,
      note: (
        <>
          <p>
            {wrong
              .map((x) => `${winName(x.i)}: ${x.fired ? x.v : 'chưa chốt'} / đúng ${TRUTH[x.i]}`)
              .join(' · ')}
            .
          </p>
          <p>
            {ev
              ? 'Không cấu hình nào làm stream đúng 100%: m3 tới muộn 4 phút, muộn hơn mọi ngưỡng hợp lý. Event time làm sai số nhỏ và tất định; phần đuôi đi ra side output cho batch đối soát.'
              : 'Processing time sai ở đúng những phút có đơn tới muộn, và sai khác nhau mỗi lần chạy. Chạy lại job từ offset cũ (replay 4 phút dữ liệu trong 2 giây) sẽ dồn tất cả vào một cửa sổ processing duy nhất.'}{' '}
            {ev && final.side.length > 0 && `Side output đang giữ: ${final.side.join(', ')}.`}
            {ev && final.dropped.length > 0 && `Đã bỏ mất: ${final.dropped.join(', ')}.`}
          </p>
        </>
      ),
      code: ev ? 'job:@side' : 'job:@window',
      log: log.app(`final ${final.wins.slice(0, 4).map((w, i) => `${winName(i)}=${w.fired ? w.count : '?'}`).join(' ')} · truth ${TRUTH.slice(0, 4).join('/')}`),
    },
    () => {
      s.t = END;
      s.focus = '';
    },
  );

  /* ---------- Chọn độ trễ ---------- */
  const rows = [0, 10, 60].map((d) => {
    const f = simulate({ ...c, mode: 'event', delay: d, idle: 'idleness' }, END);
    const w0 = f.wins[0];
    const first = f.emits.find((x) => x.w === 0 && !x.upd);
    const open = Math.max(...Array.from({ length: END + 1 }, (_, t) => t).filter((t) => t % 10 === 0).map((t) => simulate({ ...c, mode: 'event', delay: d, idle: 'idleness' }, t).wins.filter((w) => w.count > 0 && !w.purged).length));
    return { d, at: w0.firedAt, first: first?.v ?? 0, last: w0.count, open };
  });
  r.step(
    {
      title: 'Chọn độ trễ watermark bằng số đo, không bằng cảm giác',
      note: (
        <>
          <p>Cùng 27 đơn, chính sách muộn "{LATE_NAME[c.late]}", có idleness. Cửa sổ 10:00 (đúng {TRUTH[0]} đơn):</p>
          <table>
            <thead>
              <tr>
                <th>Độ trễ</th>
                <th>Chốt lần đầu</th>
                <th>Giá trị đầu</th>
                <th>Giá trị cuối</th>
                <th>Cửa sổ giữ state tối đa</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((x) => (
                <tr key={x.d}>
                  <td>{x.d} s</td>
                  <td>{fmt(x.at)}</td>
                  <td>{x.first}</td>
                  <td>{x.last}</td>
                  <td>{x.open}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p>
            Cách làm thật: log <code>arrival − placed_at</code> vài ngày, lấy phân vị. Ví dụ p99 = 8 s, p99,9 = 45 s, đuôi dài tới vài giờ (máy
            tắt nguồn). Đặt độ trễ phủ p99 để kết quả đầu đã gần đủ, allowed lateness phủ p99,9 để sửa, phần còn lại ra side output. Không ai
            đặt độ trễ = "lớn nhất từng thấy".
          </p>
        </>
      ),
      code: 'job:@watermark,@late,@side',
      log: log.app(rows.map((x) => `delay=${x.d}s first=${x.first}@${fmt(x.at)}`).join(' · ')),
    },
    () => {
      s.t = END;
    },
  );

  /* ---------- State ---------- */
  r.step(
    {
      title: 'State: mỗi cửa sổ giữ gì, và giữ bao lâu',
      note: (
        <>
          <p>
            <code>.aggregate(new CountAgg())</code> cộng dồn ngay khi đơn tới: mỗi (thành phố, phút) chỉ giữ <b>một số long</b>. 500 thành phố ×
            khoảng 4 cửa sổ đang mở (1 phút + độ trễ + 2 phút allowed lateness) ≈ 2.000 bộ đếm, vài trăm KB.
          </p>
          <p>
            Viết <code>.process(new ProcessWindowFunction…)</code> thay vào thì Flink phải <b>giữ mọi sự kiện</b> của cửa sổ tới khi chốt. 2.000
            đơn/s × 300 byte × 190 s sống của mỗi cửa sổ ≈ 114 MB, và nhân lên nhiều lần với sliding window. Cùng kết quả, chênh nhau ba bậc độ
            lớn về state, checkpoint và thời gian khôi phục.
          </p>
        </>
      ),
      code: 'job:@aggregate',
      log: log.os('state.backend=rocksdb · window state ≈ 2k accumulators'),
    },
    () => {
      s.t = END;
    },
  );

  /* ---------- Sliding & session ---------- */
  r.step(
    {
      title: 'Sliding window: một đơn thuộc nhiều cửa sổ',
      note: (
        <>
          <p>
            Hình trên cùng là tumbling 1 phút: các ô nối đuôi, mỗi đơn thuộc đúng một ô. Sliding (Flink gọi là <i>hopping</i> trong SQL) có hai
            tham số: kích thước 2 phút, trượt 1 phút. Mỗi đơn thuộc 2 / 1 = <b>2 cửa sổ</b>. Dùng cho "số đơn 5 phút gần nhất, cập nhật mỗi
            phút".
          </p>
          <p>
            Cẩn thận tỉ lệ kích thước / bước trượt: cửa sổ 1 giờ trượt mỗi 10 giây là 360 cửa sổ cho mỗi sự kiện. Thay bằng cách đếm theo phút
            rồi cộng 60 phút gần nhất ở tầng đọc.
          </p>
        </>
      ),
      code: 'flink-sql:18-21',
      log: log.os('HOP(size=2m, slide=1m): 2 windows/event'),
    },
    () => {
      s.view = 'kinds';
      s.kind = 'sliding';
    },
  );
  r.step(
    {
      title: 'Session window: cửa sổ do khoảng lặng quyết định',
      note: (
        <>
          <p>
            Session không có ranh giới cố định: các sự kiện cách nhau dưới khoảng lặng (gap = 30 s) gộp thành một phiên; im quá 30 s thì phiên
            đóng. Dùng cho phiên duyệt app, "giỏ hàng bị bỏ quên". Phiên thứ hai ở đây dài 60 s, phiên thứ ba chỉ có một sự kiện.
          </p>
          <p>
            Về cài đặt, mỗi sự kiện mở một cửa sổ [t, t + 30 s) rồi Flink <b>gộp</b> các cửa sổ chồng nhau. Một sự kiện tới muộn có thể nối hai
            phiên đã tách thành một: kết quả cũ phải bị thay, nên sink lại cần upsert theo khoá phiên.
          </p>
        </>
      ),
      code: 'flink-sql:18-21',
      log: log.os('SESSION(gap=30s): 4 sessions'),
    },
    () => {
      s.kind = 'session';
    },
  );

  /* ---------- Checkpoint ---------- */
  r.step(
    {
      title: 'Checkpoint 42: JobManager chèn barrier vào luồng',
      note: (
        <>
          <p>
            Mỗi 60 s, JobManager bảo mọi source chèn một <b>barrier</b> vào luồng ngay sau record đang đọc, và ghi lại offset của mình (p0 =
            1203, p1 = 988). Barrier là ranh giới: mọi record trước nó thuộc checkpoint 42, sau nó thuộc 43. Luồng không dừng.
          </p>
        </>
      ),
      code: 'job:@ckpt',
      log: log.os('Triggering checkpoint 42 · source offsets p0=1203 p1=988'),
    },
    () => {
      s.view = 'ckpt';
      s.ck = 1;
    },
  );
  r.step(
    {
      title: 'Căn barrier rồi chụp state (RocksDB, incremental)',
      note: (
        <>
          <p>
            Operator cửa sổ nhận dữ liệu từ hai subtask source. Barrier từ kênh 1 tới trước: kênh đó bị tạm giữ cho tới khi barrier kênh 2 tới
            (<b>aligned checkpoint</b>), để state chụp được không lẫn record của checkpoint sau. Rồi operator chụp state: với RocksDB incremental
            chỉ tải lên S3 các file SST mới từ lần trước.
          </p>
          <p>
            Khi backpressure nặng, barrier xếp hàng sau buffer đầy và checkpoint kéo dài hàng phút. <b>Unaligned checkpoint</b> cho barrier vượt
            lên và lưu luôn các record đang nằm trong buffer, đổi lại checkpoint to hơn.
          </p>
        </>
      ),
      code: 'job:@ckpt,@aggregate',
      log: log.os('window[1/2] aligned barrier 42 · snapshot rocksdb: 3 new SST, 4.1 MB'),
    },
    () => {
      s.ck = 2;
    },
  );
  r.step(
    {
      title: 'Checkpoint hoàn tất → sink mới commit',
      note: (
        <>
          <p>
            Khi mọi operator báo xong, JobManager ghi metadata chk-42 rồi gọi <code>notifyCheckpointComplete</code>. Sink giao dịch (Kafka
            transactional, JDBC XA) chỉ commit lúc này, theo two-phase commit: pre-commit khi barrier tới, commit khi checkpoint xong. Người đọc
            topic đầu ra phải đặt <code>isolation.level=read_committed</code>, và kết quả chỉ hiện sau mỗi chu kỳ checkpoint.
          </p>
          <p>
            Cách rẻ hơn, như bài này: sink <b>idempotent</b>, upsert theo (city, minute). Ghi lại bao nhiêu lần cũng ra cùng một dòng.
          </p>
        </>
      ),
      code: 'job:@ckpt,@sink',
      log: log.ok('Completed checkpoint 42 (4.1 MB, 820 ms) · sink commit txn-42'),
    },
    () => {
      s.ck = 3;
    },
  );
  r.step(
    {
      title: 'TaskManager chết: tua offset, nạp state, chạy lại',
      note: (
        <>
          <p>
            TaskManager chết 40 s sau chk-42. Flink khởi động lại job từ chk-42: nạp state cửa sổ, tua source về p0 = 1203, p1 = 988, rồi đọc lại
            40 s dữ liệu. State và offset cùng một thời điểm nên mỗi đơn được cộng vào state <b>đúng một lần</b>.
          </p>
          <p>
            Exactly-once đầu–cuối cần đủ ba mảnh: source <b>phát lại được</b> (Kafka giữ offset), state <b>chụp cùng offset</b>, sink{' '}
            <b>giao dịch hoặc idempotent</b>. Thiếu mảnh thứ ba, các kết quả đã phát trong 40 s đó sẽ được phát lại lần nữa. Bản Go/Node/C#/Rust
            tối giản trong panel code thiếu mảnh thứ hai: state nằm trong RAM, sập là mất.
          </p>
        </>
      ),
      code: 'job:@ckpt,@source',
      log: log.warn('TaskManager lost · restoring from chk-42 · rewind p0→1203 p1→988'),
    },
    () => {
      s.ck = 4;
    },
  );

  /* ---------- Đo trên production ---------- */
  r.step(
    {
      title: 'Đo trên production: watermark lag, late records, checkpoint',
      note: (
        <>
          <p>Ba con số cần có trên dashboard của job stream, kèm cảnh báo:</p>
          <ul>
            <li>
              <b>Watermark lag</b> = đồng hồ − <code>currentOutputWatermark</code>. Bình thường ≈ độ trễ + vài giây; tăng đều là có partition
              idle, consumer lag, hoặc một event time bị kẹt.
            </li>
            <li>
              <b>Late records</b>: <code>numLateRecordsDropped</code> và tốc độ ghi vào side output. Tăng vọt nghĩa là độ trễ không còn phủ phân
              bố thật (app phát hành bản mới gom gửi theo lô chẳng hạn).
            </li>
            <li>
              <b>Checkpoint</b>: thời lượng, kích thước, số lần thất bại liên tiếp. Checkpoint 5 phút cho job chu kỳ 60 s là đang có
              backpressure.
            </li>
          </ul>
        </>
      ),
      code: 'job:@watermark,@side,@ckpt',
      log: log.os('flink_taskmanager_job_task_operator_currentOutputWatermark · numLateRecordsDropped'),
    },
    () => {
      s.view = 'chart';
      s.t = END;
    },
  );

  /* ---------- Tổng kết ---------- */
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Processing time rẻ và nhanh nhưng đếm theo lúc tới. Event time + watermark đếm theo lúc xảy ra và tất định; độ trễ watermark đổi độ
            tươi lấy độ đủ; allowed lateness và side output xử lý phần đuôi; idleness gỡ watermark khỏi partition im lặng; checkpoint + sink
            idempotent cho exactly-once.
          </p>
          <p>
            Thử đổi Inputs: <b>độ trễ 0 s</b> để thấy m1 thành đơn muộn; <b>60 s</b> để thấy kết quả đủ hơn nhưng chậm; <b>bỏ</b> để thấy đơn
            biến mất không dấu vết; <b>không cấu hình idleness</b> để thấy dashboard đứng hình; và <b>processing time</b> để thấy sai phút.
          </p>
        </>
      ),
      code: 'job:@window,@late',
      log: log.ok('done'),
    },
  );

  return r.frames;
}

/* ================================================================
   Hình vẽ
   ================================================================ */

const X0 = 70;
const XS = 2;
const Y0 = 468;
const YS = 1.42;
const px = (t: number) => X0 + t * XS;
const py = (e: number) => Y0 - Math.max(0, Math.min(END, e)) * YS;

const FATE_TONE: Record<Fate, Tone> = { ok: 'app', upd: 'kernel', side: 'dns', drop: 'danger', wrong: 'danger' };

function Chart({ s, c, sim }: { s: S; c: Cfg; sim: Sim }) {
  const ev = c.mode === 'event';
  const top = py(END);
  // watermark dạng bậc thang
  let wmPath = '';
  if (ev && sim.hist.length) {
    const pts: [number, number][] = [];
    sim.hist.forEach(([t, w], i) => {
      if (i > 0) pts.push([t, sim.hist[i - 1][1]]);
      pts.push([t, w]);
    });
    pts.push([s.t, sim.hist[sim.hist.length - 1][1]]);
    wmPath = pts.map(([t, w], i) => `${i ? 'L' : 'M'}${px(t).toFixed(1)},${py(w).toFixed(1)}`).join(' ');
  }
  return (
    <g>
      {/* dải cửa sổ */}
      {Array.from({ length: NW }, (_, w) => {
        const a = w * 60;
        const b = Math.min(END, a + 60);
        const win = sim.wins[w];
        const tone: Tone = win.fired ? 'ok' : 'muted';
        return ev ? (
          <rect
            key={`band${w}`}
            className={`tone-${tone}`}
            x={X0}
            y={py(b)}
            width={END * XS}
            height={(b - a) * YS}
            style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeOpacity: 0.35, opacity: win.fired ? 0.9 : w % 2 ? 0.45 : 0.2, transition: 'opacity .3s' }}
          />
        ) : (
          <rect
            key={`band${w}`}
            className={`tone-${tone}`}
            x={px(a)}
            y={top}
            width={(b - a) * XS}
            height={Y0 - top}
            style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeOpacity: 0.35, opacity: win.fired ? 0.9 : w % 2 ? 0.45 : 0.2, transition: 'opacity .3s' }}
          />
        );
      })}
      {/* trục */}
      <line x1={X0} y1={Y0} x2={px(END)} y2={Y0} style={{ stroke: 'var(--line-2)', strokeWidth: 1.5 }} />
      <line x1={X0} y1={Y0} x2={X0} y2={top} style={{ stroke: 'var(--line-2)', strokeWidth: 1.5 }} />
      {[0, 1, 2, 3, 4].map((k) => (
        <text key={`xt${k}`} x={px(k * 60)} y={Y0 + 16} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
          {`10:0${k}`}
        </text>
      ))}
      {[0, 1, 2, 3, 4].map((k) => (
        <text key={`yt${k}`} x={X0 - 6} y={py(k * 60 + 30) + 4} textAnchor="end" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
          {`10:0${k}`}
        </text>
      ))}
      <Label x={px(END)} y={Y0 + 34} anchor="end" size={13} tone="muted">
        processing time: lúc tới Flink →
      </Label>
      <Label x={X0 - 50} y={Y0 + 34} size={13} tone="muted">
        {ev ? '↕ dải ngang = cửa sổ event time' : '↔ dải dọc = cửa sổ processing time'}
      </Label>
      <Label x={X0 + 6} y={top - 6} size={13} tone="muted">
        ↑ event time: lúc đặt trên điện thoại
      </Label>
      {/* đường chéo không trễ */}
      <line x1={px(0)} y1={py(0)} x2={px(END)} y2={py(END)} style={{ stroke: 'var(--line-2)', strokeDasharray: '5 5' }} />
      {/* watermark */}
      {ev && wmPath && <path d={wmPath} className="tone-net" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2.5 }} />}
      {ev && sim.wm !== null && (
        <circle cx={px(s.t)} cy={py(sim.wm)} r={4.5} className="tone-net" style={{ fill: 'var(--tone)', stroke: 'none' }} />
      )}
      {/* đơn muộn: vạch từ "lẽ ra tới" tới "thực tế tới" */}
      {EVENTS.filter((e) => e.id.startsWith('m') && e.at <= s.t).map((e) => (
        <line
          key={`lag${e.id}`}
          x1={px(e.et)}
          y1={py(e.et)}
          x2={px(e.at) - 6}
          y2={py(e.et)}
          className={`tone-${FATE_TONE[sim.fate[e.id]]}`}
          style={{ stroke: 'var(--tone)', strokeDasharray: '3 4', strokeWidth: 1.5 }}
        />
      ))}
      {/* sự kiện */}
      {EVENTS.filter((e) => e.at <= s.t).map((e) => {
        const f = sim.fate[e.id] ?? 'ok';
        const isFocus = s.focus === e.id;
        return (
          <g key={e.id} className={`tone-${FATE_TONE[f]}`}>
            <circle cx={px(e.at)} cy={py(e.et)} r={isFocus ? 7 : 5} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: isFocus ? 3 : 1.8 }} />
            {(e.id.startsWith('m') || isFocus) && (
              <text x={px(e.at) + 9} y={py(e.et) + 4} fontSize={11} className="mono tone-text" fontWeight={700}>
                {e.id}
              </text>
            )}
          </g>
        );
      })}
      {/* lúc phát kết quả */}
      {sim.emits.map((m, i) => (
        <circle key={`em${i}`} cx={px(m.t)} cy={Y0} r={4} className={m.upd ? 'tone-kernel' : 'tone-ok'} style={{ fill: 'var(--tone)', stroke: 'none' }} />
      ))}
      {/* bây giờ */}
      <line x1={px(s.t)} y1={top} x2={px(s.t)} y2={Y0} style={{ stroke: 'var(--c-danger)', strokeWidth: 1.5, transition: 'all var(--dur)' }} />
    </g>
  );
}

const KX = (sec: number) => 80 + sec * 1.7;
const K_EVENTS = [10, 25, 40, 130, 150, 160, 200, 290];

function Kinds({ kind }: { kind: S['kind'] }) {
  const cnt = (a: number, b: number) => K_EVENTS.filter((e) => e >= a && e < b).length;
  const dots = (y: number, tone: Tone) =>
    K_EVENTS.map((e, i) => <circle key={`d${y}${i}`} cx={KX(e)} cy={y} r={5} className={`tone-${tone}`} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.8 }} />);
  const bar = (key: string, a: number, b: number, y: number, h: number, tone: Tone, text: string, dashed?: boolean) => {
    const x1 = KX(Math.max(0, a));
    const x2 = KX(Math.min(300, b));
    return (
      <g key={key} className={`tone-${tone}`}>
        <rect x={x1 + 1} y={y} width={x2 - x1 - 2} height={h} rx={5} style={{ fill: dashed ? 'none' : 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.5, strokeDasharray: dashed ? '4 4' : undefined }} />
        <text x={(x1 + x2) / 2} y={y + h / 2 + 4} textAnchor="middle" fontSize={11} className="mono">
          {text}
        </text>
      </g>
    );
  };
  const tum: Tone = 'muted';
  const sl: Tone = kind === 'sliding' ? 'app' : 'muted';
  const se: Tone = kind === 'session' ? 'kernel' : 'muted';
  const sessions: [number, number][] = [
    [10, 70],
    [130, 190],
    [200, 230],
    [290, 320],
  ];
  return (
    <g>
      <Label x={30} y={118} size={15} weight={700}>
        Tumbling 1 phút: nối đuôi, mỗi sự kiện thuộc đúng 1 cửa sổ
      </Label>
      {[0, 1, 2, 3, 4].map((k) => {
        const n = cnt(k * 60, k * 60 + 60);
        return bar(`t${k}`, k * 60, k * 60 + 60, 130, 26, tum, n ? `${n}` : 'không tạo', !n);
      })}
      {dots(172, 'muted')}

      <Label x={30} y={214} size={15} weight={700} tone={kind === 'sliding' ? 'app' : undefined}>
        Sliding: dài 2 phút, trượt 1 phút → mỗi sự kiện thuộc 2 cửa sổ
      </Label>
      {[-1, 0, 1, 2, 3, 4].map((k) => bar(`s${k}`, k * 60, k * 60 + 120, k % 2 === 0 ? 226 : 256, 24, sl, `${cnt(k * 60, k * 60 + 120)}`))}
      {dots(298, sl)}

      <Label x={30} y={342} size={15} weight={700} tone={kind === 'session' ? 'kernel' : undefined}>
        Session, khoảng lặng 30 s: ranh giới do dữ liệu quyết định
      </Label>
      {sessions.map(([a, b], i) => bar(`se${i}`, a, b, 354, 26, se, `${cnt(a, b)}`))}
      {dots(396, se)}

      <line x1={KX(0)} y1={430} x2={KX(300)} y2={430} style={{ stroke: 'var(--line-2)', strokeWidth: 1.5 }} />
      {[0, 1, 2, 3, 4, 5].map((k) => (
        <text key={`kt${k}`} x={KX(k * 60)} y={446} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
          {`10:0${k}`}
        </text>
      ))}
      <Label x={KX(300)} y={470} anchor="end" size={13} tone="muted">
        event time →
      </Label>
    </g>
  );
}

function Ckpt({ ck }: { ck: number }) {
  const crash = ck === 4;
  const barrierPos: Record<number, [number, number]> = { 1: [330, 175], 2: [425, 240], 3: [570, 240], 4: [570, 240] };
  const [bx, by] = barrierPos[ck] ?? [330, 175];
  return (
    <g>
      <Box x={24} y={100} w={130} h={160} title="Kafka" sub="topic orders" tone="kernel" active={crash}>
        <text x={12} y={74} fontSize={12} className="mono">
          p0 … 1203 ▏
        </text>
        <text x={12} y={96} fontSize={12} className="mono">
          p1 … 988 ▏
        </text>
        {crash && (
          <text x={12} y={130} fontSize={12} className="mono tone-text tone-danger">
            ← tua lại
          </text>
        )}
      </Box>
      <Box x={196} y={100} w={110} h={160} title="Source ×2" sub="đọc p0, p1" tone="app" active={ck === 1} />
      <Box x={360} y={100} w={130} h={160} title="Window" sub="keyBy city" tone={crash ? 'danger' : 'app'} active={ck === 2 || crash}>
        <rect x={14} y={92} width={102} height={34} rx={6} className="tone-dns" style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
        <text x={65} y={114} textAnchor="middle" fontSize={12} className="mono">
          RocksDB
        </text>
        {crash && (
          <text x={65} y={148} textAnchor="middle" fontSize={12} className="mono tone-text tone-danger">
            TM chết
          </text>
        )}
      </Box>
      <Box x={530} y={100} w={84} h={160} title="Sink" sub="upsert" tone="ok" active={ck === 3} />
      <Wire from={[156, 180]} to={[194, 180]} arrow="end" tone="kernel" />
      <Wire from={[308, 180]} to={[358, 180]} arrow="end" tone="app" />
      <Wire from={[492, 180]} to={[528, 180]} arrow="end" tone="ok" />
      <Box x={196} y={340} w={418} h={130} title="Checkpoint storage (S3)" sub="chk-41 ✓ · chk-42 đang chụp" tone="dns" active={ck >= 2}>
        <text x={12} y={64} fontSize={12} className="mono">
          {ck >= 1 ? 'chk-42 offsets: p0=1203, p1=988' : ''}
        </text>
        <text x={12} y={84} fontSize={12} className="mono">
          {ck >= 2 ? 'window state: +3 SST (4.1 MB, incremental)' : ''}
        </text>
        <text x={12} y={104} fontSize={12} className="mono">
          {ck >= 3 ? (crash ? 'restore ← chk-42 (state + offsets)' : 'metadata ✓ → sink commit') : ''}
        </text>
      </Box>
      {ck >= 2 && <Wire from={[425, 262]} to={[425, 338]} arrow="end" tone="dns" dashed />}
      {crash && <Wire from={[230, 338]} to={[90, 262]} arrow="end" tone="danger" />}
      {ck >= 1 && (
        <Packet x={bx} y={by} layers={[{ text: '‖ CP 42', tone: 'dns' }]} caption={ck === 2 ? 'chờ kênh 2' : undefined} key="barrier" />
      )}
      <Label x={24} y={505} size={13} tone="muted">
        Barrier đi cùng dữ liệu: record trước barrier thuộc chk-42, sau barrier thuộc chk-43.
      </Label>
    </g>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const c = cfgOf(inputs);
  const ev = c.mode === 'event';
  const sim = simulate(c, s.t);
  const pills: { text: string; tone: Tone }[] = ev
    ? [
        { text: 'event time', tone: 'app' },
        { text: `trễ ${c.delay}s`, tone: 'net' },
        { text: `muộn: ${c.late === 'update' ? 'cập nhật' : c.late === 'side' ? 'side output' : 'bỏ'}`, tone: 'kernel' },
        { text: c.idle === 'idleness' ? 'idleness 30s' : 'không idleness', tone: c.idle === 'idleness' ? 'ok' : 'danger' },
      ]
    : [{ text: 'processing time', tone: 'danger' }];
  let pxp = 20;
  const title = s.view === 'kinds' ? 'Ba kiểu cửa sổ' : s.view === 'ckpt' ? 'Checkpoint: state + offset cùng một mốc' : 'Đơn đã đặt mỗi phút';

  const winRows = sim.wins.map((w, i) => {
    const st = w.fired ? (ev && c.late === 'update' && !w.purged ? 'chốt, chờ muộn' : 'đã chốt') : w.count > 0 ? 'mở' : '—';
    const bad = w.fired && w.count !== TRUTH[i];
    return [
      winName(i),
      st,
      <b key="n" style={{ color: bad ? 'var(--c-danger)' : w.fired ? 'var(--c-ok)' : undefined }}>
        {w.count}
      </b>,
      TRUTH[i],
    ];
  });
  const emits = sim.emits.slice(-3);
  const minP = ev && sim.wm !== null ? [0, 1].filter((p) => !sim.pidle[p]).sort((a, b) => (sim.pmax[a] ?? 0) - (sim.pmax[b] ?? 0))[0] : -1;

  return (
    <Stage label="Mô phỏng cửa sổ event time và watermark">
      <Label x={20} y={30} size={18} weight={700}>
        {title}
      </Label>
      <Label x={940} y={30} size={16} weight={700} anchor="end" mono>
        {`đồng hồ ${fmt(s.t)}`}
      </Label>
      {pills.map((p, i) => {
        const x = pxp;
        pxp += textWidth(p.text) + 22;
        return <Pill key={i} x={x} y={42} text={p.text} tone={p.tone} />;
      })}

      {s.view === 'chart' && <Chart s={s} c={c} sim={sim} />}
      {s.view === 'kinds' && <Kinds kind={s.kind} />}
      {s.view === 'ckpt' && <Ckpt ck={s.ck} />}

      <Html x={632} y={66} w={318} h={106}>
        {ev ? (
          <MiniTable
            title={`Watermark W = ${fmt(sim.wm)}`}
            tone="net"
            head={['', 'max event', '− trễ', 'trạng thái']}
            rows={[0, 1].map((p) => [
              `p${p}`,
              fmt(sim.pmax[p]),
              sim.pmax[p] === null ? '—' : fmt(sim.pmax[p]! - c.delay),
              sim.pidle[p] ? 'idle, bỏ qua' : sim.pmax[p] === null ? 'chưa có' : p === minP ? 'kéo W' : 'hoạt động',
            ])}
            highlight={minP >= 0 ? [minP] : []}
          />
        ) : (
          <MiniTable
            title="Không có watermark: đồng hồ máy chốt cửa sổ"
            tone="muted"
            head={['', 'đơn cuối tới', 'max event']}
            rows={[0, 1].map((p) => [`p${p}`, fmt(sim.plast[p]), fmt(sim.pmax[p])])}
          />
        )}
      </Html>
      <Html x={632} y={175} w={318} h={178}>
        <MiniTable title={`Cửa sổ 1 phút (${ev ? 'event' : 'processing'} time)`} tone="ok" head={['Cửa sổ', 'Trạng thái', 'Đếm', 'Đúng']} rows={winRows} />
      </Html>
      <Html x={632} y={357} w={318} h={180}>
        <div>
          <MiniTable
            title="Sink: upsert theo (city, phút)"
            tone="app"
            head={['lúc', 'cửa sổ', 'giá trị']}
            rows={emits.map((m) => [fmt(m.t), winName(m.w), m.upd ? `${m.v} (sửa)` : `${m.v}`])}
            empty="(chưa phát gì)"
          />
          <div style={{ fontSize: 13, marginTop: 4, color: 'var(--muted)' }}>
            {ev
              ? `side output: ${sim.side.length ? sim.side.join(', ') : '—'} · bỏ: ${sim.dropped.length ? sim.dropped.join(', ') : '—'}`
              : 'đơn sai phút: ' + (Object.entries(sim.fate).filter(([, f]) => f === 'wrong').map(([id]) => id).join(', ') || '—')}
          </div>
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
      <h2>Vì sao cần</h2>
      <p>
        Mọi bài toán "bao nhiêu X mỗi phút" trên luồng sự kiện (đơn hàng, click, giao dịch, log lỗi) đều vướng cùng một chuyện: sự kiện{' '}
        <b>không tới theo thứ tự</b> và <b>không tới đúng giờ</b>. Điện thoại mất sóng, app gom gửi theo lô, consumer lag sau deploy, replay dữ
        liệu cũ. Nếu đếm theo lúc tới, con số phụ thuộc vào chất lượng mạng chứ không phụ thuộc vào thực tế kinh doanh. Bài{' '}
        <a href="#/lesson/ad-click-aggregation">Đếm click quảng cáo</a> dùng các công cụ này trong một thiết kế đầy đủ; bài này mổ xẻ chính cơ chế:
        watermark tính thế nào, khi nào kẹt, và cái giá của từng lựa chọn.
      </p>

      <h2>Cách hoạt động</h2>
      <ul>
        <li>
          <b>Event time</b> lấy từ dữ liệu (<code>placed_at</code>); <b>processing time</b> là đồng hồ máy xử lý. Timestamp record Kafka là lúc
          producer gửi, thường không phải cả hai.
        </li>
        <li>
          <b>Watermark</b> W(t) là ước đoán "event time ≤ W đã tới đủ". Bounded out-of-orderness: W = max event time − độ trễ, tính{' '}
          <b>riêng từng partition</b>, rồi lấy <b>min</b> qua các partition và qua các kênh vào của mỗi operator. W không bao giờ giảm.
        </li>
        <li>
          Cửa sổ [a, b) <b>chốt</b> khi W ≥ b. Sự kiện tới sau đó là <b>muộn</b>: mặc định bị bỏ; với <code>allowedLateness</code> thì cửa sổ
          giữ state thêm một khoảng và phát lại kết quả mỗi lần có đơn muộn; quá ngưỡng thì vào <code>sideOutputLateData</code> nếu có.
        </li>
        <li>
          <b>Idleness</b>: partition không có dữ liệu sau một khoảng timeout bị loại khỏi phép min, để W không bị kẹt.
        </li>
        <li>
          <b>Checkpoint</b>: barrier chạy cùng dữ liệu, mỗi operator chụp state khi nhận đủ barrier, source lưu offset. Khôi phục = nạp state +
          tua offset. Exactly-once đầu–cuối còn cần sink giao dịch (2PC) hoặc idempotent.
        </li>
      </ul>

      <h2>So sánh các lựa chọn (27 đơn của bài)</h2>
      <table>
        <thead>
          <tr>
            <th>Cấu hình</th>
            <th>Cửa sổ 10:00 chốt lúc</th>
            <th>Giá trị đầu / đúng</th>
            <th>Đánh đổi</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Processing time</td>
            <td>10:01:00</td>
            <td>6 / 9 (và 10:01 thừa 2)</td>
            <td>Nhanh, rẻ, không tất định</td>
          </tr>
          <tr>
            <td>Event time, trễ 0 s</td>
            <td>10:01:11</td>
            <td>6 / 9</td>
            <td>Tươi nhất, hầu hết đơn chậm thành đơn muộn</td>
          </tr>
          <tr>
            <td>Event time, trễ 10 s</td>
            <td>10:01:22</td>
            <td>7 / 9</td>
            <td>Cân bằng; m2 cần allowed lateness</td>
          </tr>
          <tr>
            <td>Event time, trễ 60 s</td>
            <td>10:02:12</td>
            <td>8 / 9</td>
            <td>Đủ nhất, chậm hơn 1 phút, state giữ lâu hơn</td>
          </tr>
        </tbody>
      </table>
      <p>
        Sliding window kích thước S trượt P nhân state và số lần phát lên S/P lần. Session window có ranh giới động và phải gộp cửa sổ khi đơn
        muộn nối hai phiên.
      </p>

      <h2>Lỗi hay gặp & hiểu nhầm</h2>
      <ul>
        <li>
          <b>Đồng hồ điện thoại sai.</b> Một máy đặt giờ nhanh 1 ngày gửi đơn có event time tương lai: max của partition nhảy vọt, W nhảy theo,
          mọi đơn bình thường sau đó thành "muộn". Phải chặn event time trong khoảng hợp lý quanh giờ server nhận (vd không quá +5 phút).
        </li>
        <li>
          <b>Quên idleness</b>: dashboard đứng ban đêm hoặc khi topic có partition không ai ghi. Không có exception nào.
        </li>
        <li>
          <b>Sink cộng dồn với allowed lateness</b>: mỗi lần phát lại là cộng thêm cả cửa sổ. Sink phải upsert giá trị tuyệt đối.
        </li>
        <li>
          <b>Dùng ProcessWindowFunction thuần</b> cho phép đếm: giữ toàn bộ sự kiện trong state thay vì một bộ đếm.
        </li>
        <li>
          <b>Nghĩ độ trễ lớn là an toàn</b>: không bao giờ có ngưỡng phủ 100%; độ trễ lớn chỉ làm mọi kết quả chậm đi. Phần đuôi phải có đường
          riêng (side output + đối soát batch, xem <a href="#/lesson/batch-mapreduce">batch & MapReduce</a>).
        </li>
        <li>
          <b>Nhầm exactly-once của Flink với exactly-once đầu–cuối</b>: Flink đảm bảo state; sink không giao dịch/idempotent vẫn ghi trùng
          sau khi khôi phục.
        </li>
        <li>
          <b>Partition chạy nhanh bỏ xa partition chậm</b> (sau khi consumer lag): state phình vì nhiều cửa sổ mở. Flink có watermark alignment
          (<code>withWatermarkAlignment</code>) để tạm dừng partition chạy trước.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <ul>
        <li>
          Flink Web UI: tab <i>Watermarks</i> của từng operator, tab <i>Checkpoints</i> (thời lượng, kích thước, alignment time); metric{' '}
          <code>currentOutputWatermark</code>, <code>numLateRecordsDropped</code>.
        </li>
        <li>
          Kafka: <code>kafka-consumer-groups.sh --describe --group orders-per-minute</code> để xem lag từng partition; partition lag = 0 và không
          có record mới là ứng viên idle.
        </li>
        <li>
          Kafka Streams: <code>TimeWindows.ofSizeAndGrace(Duration.ofMinutes(1), Duration.ofSeconds(10))</code>, grace period đóng vai trò độ trễ
          + allowed lateness; <code>suppress(untilWindowCloses)</code> để chỉ phát một lần.
        </li>
        <li>
          Bài liên quan: <a href="#/lesson/kafka">Kafka</a>, <a href="#/lesson/clocks-ordering">Đồng hồ & thứ tự sự kiện</a>,{' '}
          <a href="#/lesson/transactional-outbox">Transactional outbox</a> (đưa sự kiện vào Kafka không mất).
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'stream-processing',
  section: 'bigdata',
  order: 773,
  level: 'Senior',
  title: 'Stream processing: window, watermark & dữ liệu đến muộn',
  short: 'Stream processing',
  summary:
    'Đếm đơn mỗi phút trên luồng sự kiện không bao giờ kết thúc: event time khác processing time, tumbling/sliding window, watermark quyết định khi nào chốt kết quả, và sự kiện đến muộn.',
  code: [
    { name: 'job', lang: 'go', source: '', variants: JOB, caption: 'Job đếm đơn/phút: Flink (Java) là bản chuẩn; các ngôn ngữ khác tự làm cửa sổ + watermark trên consumer Kafka' },
    { name: 'flink-sql', lang: 'text', source: FLINK_SQL, caption: 'Cùng job viết bằng Flink SQL' },
  ],
  inputs: [
    {
      key: 'mode',
      label: 'Gom cửa sổ theo',
      type: 'select',
      options: [
        { value: 'event', label: 'Event time (lúc đặt)' },
        { value: 'processing', label: 'Processing time (lúc tới)' },
      ],
    },
    {
      key: 'delay',
      label: 'Độ trễ watermark',
      type: 'select',
      options: [
        { value: '0', label: '0 s' },
        { value: '10', label: '10 s' },
        { value: '60', label: '60 s' },
      ],
    },
    {
      key: 'late',
      label: 'Đơn đến sau khi đã chốt',
      type: 'select',
      options: [
        { value: 'drop', label: 'Bỏ (mặc định của Flink)' },
        { value: 'side', label: 'Side output' },
        { value: 'update', label: 'Allowed lateness 2 phút: cập nhật kết quả' },
      ],
    },
    {
      key: 'idle',
      label: 'Partition p1 im lặng',
      type: 'select',
      options: [
        { value: 'idleness', label: 'Có withIdleness(30 s)' },
        { value: 'stuck', label: 'Không cấu hình idleness' },
      ],
    },
  ],
  defaults: { mode: 'event', delay: '10', late: 'update', idle: 'idleness' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Đơn vào đúng cửa sổ' },
    { tone: 'kernel', label: 'Đơn muộn, được cập nhật' },
    { tone: 'dns', label: 'Side output' },
    { tone: 'danger', label: 'Bị bỏ / sai phút' },
    { tone: 'net', label: 'Watermark' },
    { tone: 'ok', label: 'Cửa sổ đã chốt' },
  ],
};

export default lesson;
