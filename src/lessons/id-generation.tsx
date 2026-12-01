import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import type { ReactNode } from 'react';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Mover, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Strategy = 'seq' | 'uuid4' | 'uuid7' | 'snowflake';

interface Leaf {
  keys: number[];
  /** Đã bị sửa từ lần checkpoint gần nhất → lần sửa đầu đã ghi full-page image 8 KB vào WAL. */
  touched: boolean;
  /** Vừa tham gia page split ở bước này. */
  split: boolean;
}

interface Bits {
  kind: 'sf' | 'int' | 'u4' | 'u7';
  /** 'sf' | 'int': 64 ký tự 0/1. 'u4' | 'u7': 32 ký tự hex. */
  text: string;
  decode: string;
}

interface Api {
  sub: string;
  line: string;
  tone: Tone;
  active: boolean;
}

interface S {
  clock: number;
  apis: Api[];
  wire: null | { from: number; label: string; tone: Tone; back?: boolean };
  db: { sub: string; rows: string[]; tone: Tone };
  issued: { who: string; id: string; note: string }[];
  hl: number;
  bits: Bits | null;
  alert: null | { tone: Tone; text: string };
  leaves: Leaf[];
  last: number | null;
  stats: { ins: number; splits: number; fpi: number; wal: number };
  compare: boolean;
}

const CAP = 4;
const EPOCH = 1704067200000n; // 2024-01-01T00:00:00Z
const T0 = 1796004000123; // 2026-11-30T02:00:00.123Z

const NAME: Record<Strategy, string> = {
  seq: 'Auto-increment · sequence của PostgreSQL',
  uuid4: 'UUIDv4 · 128 bit ngẫu nhiên',
  uuid7: 'UUIDv7 · 48 bit thời gian + ngẫu nhiên',
  snowflake: 'Snowflake · 64 bit',
};

/* ---------------- Code ---------------- */

const SNOWFLAKE: CodeFile['variants'] = {
  go: {
    file: 'snowflake.go',
    source: `// snowflake.go: 1 bit dấu | 41 bit ms | 10 bit worker | 12 bit sequence
const epoch = 1704067200000 // 2024-01-01T00:00:00Z, đơn vị ms «layout»
const maxBackMs = 10        // lùi quá 10 ms thì báo lỗi thay vì chờ

type Snowflake struct {
	mu     sync.Mutex
	worker int64 // 0..1023, mỗi instance một số, cấp qua lease «state»
	lastMs int64 «state»
	seq    int64 «state»
}

func nowMs() int64 { return time.Now().UnixMilli() - epoch }

func (s *Snowflake) Next() (int64, error) {
	s.mu.Lock() // nhiều goroutine gọi cùng lúc: tuần tự hoá «lock»
	defer s.mu.Unlock()
	now := nowMs() «now»
	if now < s.lastMs { // đồng hồ chạy lùi (NTP step) «back»
		if s.lastMs-now > maxBackMs {
			return 0, fmt.Errorf("clock moved back %dms", s.lastMs-now) «refuse»
		}
		for now <= s.lastMs { time.Sleep(time.Millisecond); now = nowMs() } «waitback»
	}
	if now == s.lastMs { «same»
		s.seq = (s.seq + 1) & 4095 «same»
		if s.seq == 0 { for now <= s.lastMs { now = nowMs() } } // hết 4096 id «overflow»
	} else {
		s.seq = 0 «reset»
	}
	s.lastMs = now
	return now<<22 | s.worker<<12 | s.seq, nil «compose»
}
`,
  },
  node: {
    file: 'snowflake.ts',
    source: `// snowflake.ts: 1 bit dấu | 41 bit ms | 10 bit worker | 12 bit sequence
const EPOCH = 1704067200000n; // 2024-01-01T00:00:00Z, đơn vị ms «layout»
const MAX_BACK_MS = 10n;
const nowMs = () => BigInt(Date.now()) - EPOCH;

export class Snowflake {
  private lastMs = -1n; «state»
  private seq = 0n; «state»
  constructor(private readonly worker: bigint) {} // 0..1023, cấp qua lease «state»

  // Hàm đồng bộ: event loop không chen vào giữa nên không cần mutex.
  // Dùng worker_threads thì mỗi thread phải có worker id riêng. «lock»
  next(): string {
    let now = nowMs(); «now»
    if (now < this.lastMs) { «back»
      if (this.lastMs - now > MAX_BACK_MS) throw new Error(\`clock moved back \${this.lastMs - now}ms\`); «refuse»
      while (now <= this.lastMs) now = nowMs(); // chờ bận vài ms «waitback»
    }
    if (now === this.lastMs) { «same»
      this.seq = (this.seq + 1n) & 4095n; «same»
      if (this.seq === 0n) while (now <= this.lastMs) now = nowMs(); // hết 4096 id «overflow»
    } else {
      this.seq = 0n; «reset»
    }
    this.lastMs = now;
    // trả chuỗi: số 64 bit vượt 2^53, JSON number sẽ bị làm tròn
    return ((now << 22n) | (this.worker << 12n) | this.seq).toString(); «compose»
  }
}
`,
  },
  java: {
    file: 'Snowflake.java',
    source: `// Snowflake.java: 1 bit dấu | 41 bit ms | 10 bit worker | 12 bit sequence
@Component
public class Snowflake {
  private static final long EPOCH = 1704067200000L; // 2024-01-01T00:00:00Z «layout»
  private static final long MAX_BACK_MS = 10;
  private final long worker; // 0..1023, cấp qua lease «state»
  private long lastMs = -1, seq = 0; «state»

  public Snowflake(@Value("\${idgen.worker-id}") long worker) { this.worker = worker; }

  private static long nowMs() { return System.currentTimeMillis() - EPOCH; }

  public synchronized long next() { // mỗi lúc chỉ một thread vào «lock»
    long now = nowMs(); «now»
    if (now < lastMs) { // đồng hồ chạy lùi (NTP step) «back»
      if (lastMs - now > MAX_BACK_MS)
        throw new IllegalStateException("clock moved back " + (lastMs - now) + "ms"); «refuse»
      while (now <= lastMs) { Thread.onSpinWait(); now = nowMs(); } «waitback»
    }
    if (now == lastMs) { «same»
      seq = (seq + 1) & 4095; «same»
      if (seq == 0) while (now <= lastMs) now = nowMs(); // hết 4096 id «overflow»
    } else {
      seq = 0; «reset»
    }
    lastMs = now;
    return (now << 22) | (worker << 12) | seq; «compose»
  }
}
`,
  },
  csharp: {
    file: 'Snowflake.cs',
    source: `// Snowflake.cs: 1 bit dấu | 41 bit ms | 10 bit worker | 12 bit sequence
public sealed class Snowflake(long worker) // worker 0..1023, cấp qua lease «state»
{
    const long Epoch = 1704067200000; // 2024-01-01T00:00:00Z «layout»
    const long MaxBackMs = 10;
    readonly Lock _gate = new();      // System.Threading.Lock (.NET 9)
    long _lastMs = -1, _seq; «state»

    static long NowMs() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - Epoch;

    public long Next()
    {
        lock (_gate) // nhiều thread gọi cùng lúc: tuần tự hoá «lock»
        {
            var now = NowMs(); «now»
            if (now < _lastMs) // đồng hồ chạy lùi (NTP step) «back»
            {
                if (_lastMs - now > MaxBackMs)
                    throw new InvalidOperationException($"clock moved back {_lastMs - now}ms"); «refuse»
                while (now <= _lastMs) { Thread.SpinWait(100); now = NowMs(); } «waitback»
            }
            if (now == _lastMs) «same»
            {
                _seq = (_seq + 1) & 4095; «same»
                if (_seq == 0) while (now <= _lastMs) now = NowMs(); // hết 4096 id «overflow»
            }
            else _seq = 0; «reset»
            _lastMs = now;
            return (now << 22) | (worker << 12) | _seq; «compose»
        }
    }
}
`,
  },
  rust: {
    file: 'snowflake.rs',
    source: `// snowflake.rs: 1 bit dấu | 41 bit ms | 10 bit worker | 12 bit sequence
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

const EPOCH: i64 = 1_704_067_200_000; // 2024-01-01T00:00:00Z «layout»
const MAX_BACK_MS: i64 = 10;

// worker 0..1023 cấp qua lease; state = (last_ms, seq) «state»
pub struct Snowflake { worker: i64, state: Mutex<(i64, i64)> } «state»

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() as i64 - EPOCH
}

impl Snowflake {
    pub fn next(&self) -> Result<i64, String> {
        let mut st = self.state.lock().unwrap(); // tuần tự hoá giữa các thread «lock»
        let (last, seq) = &mut *st;
        let mut now = now_ms(); «now»
        if now < *last { // đồng hồ chạy lùi (NTP step) «back»
            if *last - now > MAX_BACK_MS { return Err(format!("clock moved back {}ms", *last - now)); } «refuse»
            while now <= *last { std::hint::spin_loop(); now = now_ms(); } «waitback»
        }
        if now == *last { «same»
            *seq = (*seq + 1) & 4095; «same»
            if *seq == 0 { while now <= *last { now = now_ms(); } } // hết 4096 id «overflow»
        } else { *seq = 0; } «reset»
        *last = now;
        Ok(now << 22 | self.worker << 12 | *seq) «compose»
    }
}
`,
  },
};

const UUIDS: CodeFile['variants'] = {
  go: {
    file: 'ids.go',
    source: `// ids.go: sinh UUID ngay trong app, không cần hỏi DB
import (
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

func newOrderID(timeOrdered bool) (uuid.UUID, error) {
	if !timeOrdered {
		return uuid.NewRandom() // v4: 122 bit ngẫu nhiên từ crypto/rand «v4»
	}
	return uuid.NewV7() // v7: 48 bit ms + bit ngẫu nhiên, tăng dần trong process «v7»
}

func CreateOrder(ctx context.Context, db *pgxpool.Pool, userID, total int64, v7 bool) (uuid.UUID, error) {
	id, err := newOrderID(v7) «gen»
	if err != nil {
		return uuid.Nil, err
	}
	_, err = db.Exec(ctx, "INSERT INTO orders (id, user_id, total) VALUES ($1, $2, $3)", id, userID, total) «insert»
	return id, err
}
`,
  },
  node: {
    file: 'ids.ts',
    source: `// ids.ts: sinh UUID ngay trong app (gói "uuid" từ v10 có v7)
import { randomUUID } from "node:crypto";
import { v7 as uuidv7 } from "uuid";
import { Pool } from "pg";

const pool = new Pool();

export function newOrderId(timeOrdered: boolean): string {
  if (!timeOrdered) return randomUUID(); // v4: 122 bit ngẫu nhiên «v4»
  return uuidv7(); // v7: 48 bit ms + bit ngẫu nhiên, tăng dần trong process «v7»
}

export async function createOrder(userId: number, total: number, v7 = true) {
  const id = newOrderId(v7); «gen»
  await pool.query("INSERT INTO orders (id, user_id, total) VALUES ($1, $2, $3)", [id, userId, total]); «insert»
  return id; // UUID đi qua JSON dạng chuỗi 36 ký tự, không mất chính xác
}
`,
  },
  java: {
    file: 'OrderService.java',
    source: `// OrderService.java: sinh UUID ngay trong app
import com.github.f4b6a3.uuid.UuidCreator; // thư viện uuid-creator

@Service
class OrderService {
  private final JdbcTemplate jdbc;
  OrderService(JdbcTemplate jdbc) { this.jdbc = jdbc; }

  static UUID newOrderId(boolean timeOrdered) {
    if (!timeOrdered) return UUID.randomUUID(); // v4: SecureRandom, 122 bit «v4»
    return UuidCreator.getTimeOrderedEpoch();  // v7 theo RFC 9562 «v7»
  }

  UUID create(long userId, BigDecimal total, boolean v7) {
    UUID id = newOrderId(v7); «gen»
    jdbc.update("INSERT INTO orders (id, user_id, total) VALUES (?, ?, ?)", id, userId, total); «insert»
    return id;
  }
}
`,
  },
  csharp: {
    file: 'OrderService.cs',
    source: `// OrderService.cs: sinh UUID ngay trong app (.NET 9+)
using Npgsql;

public sealed class OrderService(NpgsqlDataSource db)
{
    public static Guid NewOrderId(bool timeOrdered) =>
        timeOrdered
            ? Guid.CreateVersion7()   // v7: 48 bit ms + bit ngẫu nhiên «v7»
            : Guid.NewGuid();         // v4: 122 bit ngẫu nhiên «v4»

    public async Task<Guid> CreateAsync(long userId, decimal total, bool v7 = true)
    {
        var id = NewOrderId(v7); «gen»
        await using var cmd = db.CreateCommand(
            "INSERT INTO orders (id, user_id, total) VALUES ($1, $2, $3)"); «insert»
        cmd.Parameters.Add(new() { Value = id });
        cmd.Parameters.Add(new() { Value = userId });
        cmd.Parameters.Add(new() { Value = total });
        await cmd.ExecuteNonQueryAsync(); «insert»
        return id;
    }
}
`,
  },
  rust: {
    file: 'ids.rs',
    source: `// ids.rs: sinh UUID ngay trong app (crate uuid, feature "v4", "v7")
use sqlx::PgPool;
use uuid::Uuid;

pub fn new_order_id(time_ordered: bool) -> Uuid {
    if time_ordered {
        Uuid::now_v7() // v7: 48 bit ms + bit ngẫu nhiên «v7»
    } else {
        Uuid::new_v4() // v4: 122 bit ngẫu nhiên «v4»
    }
}

pub async fn create_order(db: &PgPool, user_id: i64, total: i64, v7: bool) -> sqlx::Result<Uuid> {
    let id = new_order_id(v7); «gen»
    sqlx::query("INSERT INTO orders (id, user_id, total) VALUES ($1, $2, $3)") «insert»
        .bind(id).bind(user_id).bind(total)
        .execute(db).await?; «insert»
    Ok(id)
}
`,
  },
};

const SCHEMA = `-- (1) Sequence: DB cấp số, mọi INSERT phải về một primary
CREATE TABLE orders (
  id      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,  -- tạo orders_id_seq
  user_id bigint NOT NULL,
  total   numeric(12,2) NOT NULL
);
INSERT INTO orders (user_id, total) VALUES (42, 199000) RETURNING id;  -- nextval()
SELECT last_value, log_cnt FROM orders_id_seq;  -- WAL ghi trước 32 số một lần
-- nextval() không bị ROLLBACK hoàn lại → có khoảng trống là bình thường
-- Hai shard, hai sequence: cho bước nhảy khác pha để không bao giờ trùng
CREATE SEQUENCE orders_id_seq_a START 1 INCREMENT 2;   -- shard A: số lẻ
CREATE SEQUENCE orders_id_seq_b START 2 INCREMENT 2;   -- shard B: số chẵn
-- Cấp theo khối (hi/lo): mỗi lần lấy 1 000 số, app tự đếm trong khối
CREATE SEQUENCE order_blocks INCREMENT 1000;

-- (2) UUID: lưu kiểu uuid 16 byte, đừng lưu text 36 ký tự
CREATE TABLE orders_u (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ...);  -- v4
ALTER TABLE orders_u ALTER COLUMN id SET DEFAULT uuidv7();                  -- PostgreSQL 18
SELECT uuid_extract_version(id), uuid_extract_timestamp(id) FROM orders_u LIMIT 3;

-- (3) Snowflake: app sinh, DB chỉ lưu bigint 8 byte
CREATE TABLE orders_s (id bigint PRIMARY KEY, ...);
SELECT to_timestamp(((id >> 22) + 1704067200000) / 1000.0) FROM orders_s LIMIT 3;

-- Đo hậu quả lên index và WAL
CREATE EXTENSION pgstattuple;
SELECT avg_leaf_density, leaf_fragmentation FROM pgstatindex('orders_u_pkey');
SELECT pg_current_wal_lsn();  -- chạy trước/sau 100 000 INSERT rồi pg_wal_lsn_diff()
SELECT wal_fpi, wal_bytes FROM pg_stat_wal;  -- số full-page image đã ghi
`;

/* ---------------- Tiện ích ---------------- */

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const iso = (ms: number) => new Date(ms).toISOString().slice(11, 23);
const fmtUuid = (h: string) => `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
const vn = (n: number) => n.toLocaleString('vi-VN');

function sfId(ms: number, worker: number, seq: number) {
  return ((BigInt(ms) - EPOCH) << 22n) | (BigInt(worker) << 12n) | BigInt(seq);
}

/* ---------------- Mô phỏng ---------------- */

function initLeaves(strategy: Strategy): Leaf[] {
  if (strategy === 'uuid4') {
    return Array.from({ length: 6 }, (_, i) => ({
      keys: (i % 2 ? [0.4, 1.6] : [0.3, 1.2, 2.1]).map((d) => (i * 3 + d) / 18),
      touched: false,
      split: false,
    }));
  }
  const base = strategy === 'seq' ? 10216 : 1;
  const sizes = [4, 4, 4, 4, 2];
  let k = base;
  return sizes.map((n) => ({ keys: Array.from({ length: n }, () => k++), touched: false, split: false }));
}

function insertKey(st: S, k: number) {
  const L = st.leaves;
  let i = 0;
  for (let j = 0; j < L.length; j++) if (L[j].keys.length && L[j].keys[0] <= k) i = j;
  const leaf = L[i];
  st.stats.ins++;
  st.stats.wal += 0.1;
  const touch = (l: Leaf) => {
    if (!l.touched) {
      l.touched = true;
      st.stats.fpi++;
      st.stats.wal += 8;
    }
  };
  touch(leaf);
  if (leaf.keys.length >= CAP) {
    st.stats.splits++;
    st.stats.wal += 8; // trang mới được ghi nguyên trang trong bản ghi split
    leaf.split = true;
    if (i === L.length - 1 && k > leaf.keys[leaf.keys.length - 1]) {
      // Split ở mép phải: trang cũ giữ đầy, trang mới chỉ nhận khoá mới
      L.push({ keys: [k], touched: true, split: true });
    } else {
      // Split giữa: chia đôi, mỗi nửa còn 50%
      const right: Leaf = { keys: leaf.keys.slice(2), touched: true, split: true };
      leaf.keys = leaf.keys.slice(0, 2);
      L.splice(i + 1, 0, right);
      const target = k >= right.keys[0] ? right : leaf;
      target.keys.push(k);
      target.keys.sort((a, b) => a - b);
    }
  } else {
    leaf.keys.push(k);
    leaf.keys.sort((a, b) => a - b);
  }
  st.last = k;
}

function density(st: S) {
  const keys = st.leaves.reduce((a, l) => a + l.keys.length, 0);
  return Math.round((keys / (st.leaves.length * CAP)) * 100);
}

function build(inputs: Record<string, unknown>) {
  const strategy = (['seq', 'uuid4', 'uuid7', 'snowflake'].includes(String(inputs.strategy))
    ? String(inputs.strategy)
    : 'snowflake') as Strategy;
  const burst = String(inputs.rate ?? 'low') === 'burst';
  const clockBack = inputs.clock === true || inputs.clock === 'true';
  const rnd = mulberry(strategy.length * 7919 + (burst ? 13 : 0) + (clockBack ? 101 : 0));
  const hex = (n: number) => Array.from({ length: n }, () => Math.floor(rnd() * 16).toString(16)).join('');

  const apiSub: Record<Strategy, string> = {
    seq: 'xin số từ DB',
    uuid4: 'tự sinh UUIDv4',
    uuid7: 'tự sinh UUIDv7',
    snowflake: 'worker = ?',
  };
  const r = recorder<S>({
    clock: T0,
    apis: [0, 1, 2].map(() => ({ sub: apiSub[strategy], line: '', tone: 'app' as Tone, active: false })),
    wire: null,
    db: {
      sub: 'bảng orders',
      rows:
        strategy === 'seq'
          ? ['id bigint (8 byte)', 'orders_id_seq', 'last_value = 10233', 'log_cnt = 12']
          : strategy === 'snowflake'
            ? ['id bigint (8 byte)', 'app gửi id sẵn', 'DB chỉ kiểm tra UNIQUE']
            : ['id uuid (16 byte)', 'app gửi id sẵn', 'DB chỉ kiểm tra UNIQUE'],
      tone: 'kernel',
    },
    issued: [],
    hl: -1,
    bits: null,
    alert: null,
    leaves: initLeaves(strategy),
    last: null,
    stats: { ins: 0, splits: 0, fpi: 0, wal: 0 },
    compare: false,
  });

  type Logs = ReturnType<typeof log.os>[] | ReturnType<typeof log.os>;
  const step = (title: string, note: ReactNode, code: string, logs: Logs, fn?: (s: S) => void) =>
    r.step({ title, note, code, log: logs }, (s) => {
      s.alert = null;
      s.wire = null;
      s.hl = -1;
      s.apis.forEach((a) => (a.active = false));
      s.leaves.forEach((l) => (l.split = false));
      fn?.(s);
    });
  const issue = (s: S, who: string, id: string, note = '') => {
    s.issued.push({ who, id, note });
    if (s.issued.length > 5) s.issued.shift();
    s.hl = s.issued.length - 1;
  };
  const intBits = (n: number): Bits => ({
    kind: 'int',
    text: BigInt(n).toString(2).padStart(64, '0'),
    decode: `= ${n} · bigint 8 byte, ${n.toString(2).length} bit thấp đang dùng, ${64 - n.toString(2).length} bit cao toàn 0`,
  });
  const sfBits = (ms: number, w: number, seq: number): Bits => {
    const id = sfId(ms, w, seq);
    return {
      kind: 'sf',
      text: id.toString(2).padStart(64, '0'),
      decode: `= ${id} · ts ${ms - Number(EPOCH)} ms → ${new Date(ms).toISOString().slice(0, 23)} · worker ${w} · seq ${seq}`,
    };
  };
  const v4 = (pos: number) => {
    const top = Math.floor(pos * 0xffffffff)
      .toString(16)
      .padStart(8, '0');
    const h = top + hex(4) + '4' + hex(3) + '89ab'[Math.floor(rnd() * 4)] + hex(15);
    return h;
  };
  const v7 = (ms: number, randA?: string) => ms.toString(16).padStart(12, '0') + '7' + (randA ?? hex(3)) + '89ab'[Math.floor(rnd() * 4)] + hex(15);
  const u4Bits = (h: string): Bits => ({ kind: 'u4', text: h, decode: `= ${fmtUuid(h)} · version 4 · 122 bit ngẫu nhiên, không chứa thời gian` });
  const u7Bits = (h: string): Bits => ({
    kind: 'u7',
    text: h,
    decode: `= ${fmtUuid(h)} · ts 0x${h.slice(0, 12)} = ${parseInt(h.slice(0, 12), 16)} ms → ${iso(parseInt(h.slice(0, 12), 16))} UTC`,
  });
  const shortU = (h: string) => fmtUuid(h).slice(0, 18) + '…';

  /* ---------- Phần chung ---------- */

  step(
    'Bài toán: 3 instance API cùng tạo đơn',
    <>
      <p>
        Ba instance <b>api-1, api-2, api-3</b> sau load balancer cùng nhận request "đặt hàng". Mỗi đơn cần một <b>khoá chính</b> không bao
        giờ trùng, kể cả khi hai instance tạo đơn trong cùng một mili-giây. ID còn đi ra ngoài: nằm trong URL <code>/orders/:id</code>, trong
        event Kafka, trong log, trong JSON gửi cho app mobile.
      </p>
      <p>
        Một chiến lược sinh ID tốt cần cân 5 thứ: <b>không trùng</b>, <b>không cần hỏi một điểm trung tâm</b> mỗi lần, <b>thân thiện với
        index B+ tree</b> (chèn vào cuối thay vì rải khắp nơi), <b>gọn</b> (8 hay 16 byte, nhân với mọi khoá ngoại và index), và <b>không
        lộ thông tin</b> kinh doanh. Không có cách nào thắng cả 5.
      </p>
    </>,
    'schema.sql:2-6',
    log.app(`3 instance api, chiến lược: ${NAME[strategy]}`),
  );

  step(
    'Một đơn hàng, bốn kiểu ID',
    <>
      <p>
        Bảng bên phải là ID của <i>cùng một đơn</i> theo bốn cách. <b>Sequence</b>: số nguyên nhỏ, tăng dần, do DB cấp.{' '}
        <b>UUIDv4</b>: 128 bit gần như toàn ngẫu nhiên. <b>UUIDv7</b>: 128 bit, 12 ký tự hex đầu là thời điểm tạo tính bằng mili-giây.{' '}
        <b>Snowflake</b>: 64 bit ghép từ thời gian, số hiệu máy và bộ đếm.
      </p>
      <p>
        UUIDv7 bắt đầu bằng <code>01a22a2e317b</code>: đó chính là thời điểm tạo viết bằng hex, nên mọi UUIDv7 tạo cùng lúc có tiền tố
        gần giống nhau và sắp xếp theo giá trị cũng là sắp theo thời gian. UUIDv4 thì không có trật tự nào. Bài này đi sâu vào cách bạn chọn ở Inputs:{' '}
        <b>{NAME[strategy]}</b>.
      </p>
    </>,
    'schema.sql:3,17,18,22',
    log.os('4 kiểu ID: bigint 8 B · uuid 16 B · uuid 16 B · bigint 8 B'),
    (s) => {
      s.issued = [
        { who: 'sequence', id: '10234', note: '8 B' },
        { who: 'UUIDv4', id: '9f1c2a7e-41b0-4d…', note: '16 B' },
        { who: 'UUIDv7', id: '01a22a2e-317b-7c…', note: '16 B' },
        { who: 'Snowflake', id: String(sfId(T0, 1, 0)), note: '8 B' },
      ];
    },
  );

  step(
    'Index khoá chính ngay sau checkpoint',
    <>
      <p>
        Hàng ô phía dưới là các <b>trang lá</b> (leaf page, 8 KB) của B+ tree khoá chính, xếp theo thứ tự khoá từ trái sang phải. Trang
        thật chứa khoảng 360 khoá <code>bigint</code> hoặc 290 khoá <code>uuid</code>; ở đây vẽ 4 ô cho dễ nhìn. Chèn một khoá nghĩa là
        tìm đúng trang có khoảng giá trị đó; trang đầy thì phải <b>page split</b>.
      </p>
      <p>
        Checkpoint vừa chạy xong. Với PostgreSQL, lần đầu một trang bị sửa sau checkpoint, WAL phải ghi <b>nguyên trang 8 KB</b>{' '}
        (full-page image, FPI) để chống trang bị ghi dở khi mất điện. Các lần sửa sau trên cùng trang chỉ ghi vài chục byte. Vì vậy{' '}
        <b>số trang khác nhau bị chạm</b> quyết định WAL phình to cỡ nào. Chấm đỏ góc trang = đã ghi FPI.
      </p>
    </>,
    strategy === 'uuid4' || strategy === 'uuid7' ? 'schema.sql:17' : strategy === 'seq' ? 'schema.sql:3' : 'schema.sql:22',
    log.os('checkpoint complete: wrote 18234 buffers'),
    (s) => {
      s.issued = [];
    },
  );

  /* ---------- Sequence ---------- */
  if (strategy === 'seq') {
    step(
      'api-1 INSERT, chờ DB cấp id',
      <>
        <p>
          Với <code>GENERATED ALWAYS AS IDENTITY</code>, app không tự chọn id. Nó gửi <code>INSERT … RETURNING id</code>, PostgreSQL gọi{' '}
          <code>nextval('orders_id_seq')</code> rồi trả số về. Mỗi đơn mới đều cần <b>một round trip tới primary</b> trước khi app biết id
          của chính nó.
        </p>
        <p>
          Đơn giản là điểm mạnh lớn nhất: không cần thư viện, không cần cấp worker id, số nhỏ dễ đọc khi hỗ trợ khách ("đơn 10234").
        </p>
      </>,
      'schema.sql:2-7',
      log.app('api-1: INSERT INTO orders (user_id, total) … RETURNING id'),
      (s) => {
        s.apis[0].active = true;
        s.apis[0].line = 'INSERT … RETURNING id';
        s.wire = { from: 0, label: 'INSERT', tone: 'app' };
      },
    );
    step(
      'nextval() = 10234',
      <>
        <p>
          Sequence chỉ là một bộ đếm: tăng <code>last_value</code> lên 1 và trả về <b>10234</b>. Khoá mới lớn hơn mọi khoá cũ nên luôn rơi
          vào <b>trang lá phải cùng</b> của index. Trang đó vừa bị chạm lần đầu sau checkpoint nên WAL ghi một FPI 8 KB.
        </p>
        <p>
          Trong 64 bit của <code>bigint</code>, 10234 chỉ dùng 14 bit thấp. Còn dư chỗ tới 9,2 × 10<sup>18</sup>, không bao giờ cạn. (Đừng
          dùng <code>integer</code> 32 bit: 2,1 tỉ đơn là trần, và đổi kiểu một bảng lớn về sau là một cuộc di trú đau đớn.)
        </p>
      </>,
      'schema.sql:7-8',
      [log.os('nextval(orders_id_seq) = 10234'), log.ok('api-1 ← id=10234')],
      (s) => {
        s.apis[0].active = true;
        s.apis[0].line = 'id = 10234';
        s.wire = { from: 0, label: '10234', tone: 'ok', back: true };
        s.db.rows = ['id bigint (8 byte)', 'orders_id_seq', 'last_value = 10234', 'log_cnt = 11'];
        s.bits = intBits(10234);
        issue(s, 'api-1', '10234');
        insertKey(s, 10234);
      },
    );
    step(
      'api-2, api-3: 10235, 10236',
      <>
        <p>
          Hai instance khác cũng xin số và nhận 10235, 10236. Ba instance không biết gì về nhau, <b>DB là điểm phối hợp duy nhất</b> và
          đảm bảo không trùng. Trang lá phải cùng đầy, nên khoá 10236 làm trang <b>split ở mép phải</b>.
        </p>
        <p>
          PostgreSQL nhận ra kiểu chèn tăng dần này: khi split trang phải cùng, nó để trang cũ đầy (theo fillfactor 90%) và chỉ chuyển khoá
          mới sang trang mới, thay vì chia đôi 50/50. Kết quả: index của khoá tăng dần đặc, gọn.
        </p>
      </>,
      'schema.sql:7',
      [log.os('nextval = 10235 (api-2)'), log.os('nextval = 10236 (api-3)'), log.os('btree: rightmost leaf split')],
      (s) => {
        s.apis[1].active = true;
        s.apis[2].active = true;
        s.apis[1].line = 'id = 10235';
        s.apis[2].line = 'id = 10236';
        s.wire = { from: 2, label: '10236', tone: 'ok', back: true };
        s.db.rows = ['id bigint (8 byte)', 'orders_id_seq', 'last_value = 10236', 'log_cnt = 9'];
        s.bits = intBits(10236);
        issue(s, 'api-2', '10235');
        insertKey(s, 10235);
        issue(s, 'api-3', '10236');
        insertKey(s, 10236);
      },
    );
    step(
      'ROLLBACK: số 10237 mất luôn',
      <>
        <p>
          api-1 mở transaction, nhận 10237, rồi phát hiện hết hàng và <code>ROLLBACK</code>. Dòng đơn biến mất, nhưng sequence{' '}
          <b>không lùi lại</b>: số 10237 không bao giờ được cấp nữa.
        </p>
        <p>
          Đây là thiết kế có chủ đích. Nếu nextval chịu transaction thì mọi transaction khác phải chờ transaction đang giữ số commit hay
          rollback, tức là xếp hàng tuần tự toàn hệ thống. Nên đừng bao giờ dùng id làm "số hoá đơn liên tục không được hở" theo luật kế
          toán; cần dãy liền mạch thì phải có bảng đếm riêng, khoá dòng, và chấp nhận ghi tuần tự.
        </p>
      </>,
      'schema.sql:9',
      [log.os('nextval = 10237 (api-1)'), log.warn('api-1: ROLLBACK (out of stock) → 10237 bỏ trống')],
      (s) => {
        s.apis[0].active = true;
        s.apis[0].line = 'id = 10237 → ROLLBACK';
        s.apis[0].tone = 'danger';
        s.db.rows = ['id bigint (8 byte)', 'orders_id_seq', 'last_value = 10237', 'log_cnt = 8'];
        s.bits = intBits(10237);
        issue(s, 'api-1', '10237', 'rollback');
        s.alert = { tone: 'danger', text: 'khoảng trống: 10236 → 10238, không ai dùng 10237' };
      },
    );
    step(
      'Commit muộn: id nhỏ hơn xuất hiện sau',
      <>
        <p>
          api-2 nhận <b>10238</b> nhưng transaction của nó còn gọi cổng thanh toán 300 ms. Trong lúc đó api-3 nhận <b>10239</b> và commit
          ngay. Một job đồng bộ chạy <code>SELECT … WHERE id &gt; 10236 ORDER BY id</code> chỉ thấy 10239, rồi lưu con trỏ = 10239.
        </p>
        <p>
          Khi 10238 commit, nó nằm <i>sau</i> con trỏ: job <b>bỏ sót vĩnh viễn</b> đơn này. ID tăng dần theo thứ tự <i>cấp số</i>, không
          theo thứ tự <i>commit</i>. Đây là lỗi kinh điển của outbox poller hay đồng bộ "theo id lớn nhất". Cách sửa: đọc thay đổi qua
          WAL (CDC), hoặc chỉ đọc tới id cũ hơn vài giây và chấp nhận trễ.
        </p>
      </>,
      'schema.sql:7',
      [log.os('nextval = 10238 (api-2, tx còn mở)'), log.os('nextval = 10239 (api-3) COMMIT'), log.warn('poller: last_id=10239, 10238 chưa thấy')],
      (s) => {
        s.apis[0].tone = 'app';
        s.apis[1].active = true;
        s.apis[2].active = true;
        s.apis[1].line = 'id = 10238 · chờ thanh toán';
        s.apis[1].tone = 'kernel';
        s.apis[2].line = 'id = 10239 · COMMIT';
        s.db.rows = ['id bigint (8 byte)', 'orders_id_seq', 'last_value = 10239', 'log_cnt = 6'];
        s.bits = intBits(10239);
        issue(s, 'api-3', '10239', 'commit trước');
        insertKey(s, 10239);
        s.alert = { tone: 'danger', text: 'poller: WHERE id > 10236 → thấy 10239, lưu con trỏ 10239 → sẽ bỏ sót 10238' };
      },
    );
    step(
      '10238 commit: chèn ngay sát mép phải',
      <>
        <p>
          10238 được chèn vào trang lá cuối, ngay trước 10239. Với index thì không sao: vẫn là trang nóng duy nhất ở mép phải. Nhưng với
          dữ liệu thì thứ tự <code>ORDER BY id</code> và thứ tự commit đã lệch nhau.
        </p>
        <p className="muted">
          Bài học: "id tăng dần" chỉ đúng theo nghĩa xấp xỉ. Với nhiều transaction song song, không chiến lược sinh ID nào (kể cả Snowflake,
          UUIDv7) cho bạn thứ tự commit.
        </p>
      </>,
      'schema.sql:7',
      log.ok('api-2: COMMIT id=10238 (muộn 300 ms)'),
      (s) => {
        s.apis[1].tone = 'app';
        s.apis[1].active = true;
        s.apis[1].line = 'id = 10238 · COMMIT';
        issue(s, 'api-2', '10238', 'commit muộn');
        insertKey(s, 10238);
      },
    );
    step(
      'Primary crash: sequence nhảy cóc ~32 số',
      <>
        <p>
          Để không ghi WAL cho từng nextval, PostgreSQL ghi trước "đã dùng tới last_value + 32" rồi đếm ngược <code>log_cnt</code>. Primary
          crash (hoặc failover sang replica) thì sequence khôi phục từ giá trị đã ghi trước đó: số tiếp theo là <b>10272</b>, nhảy qua
          10240–10271.
        </p>
        <p>
          Không mất dữ liệu nào, chỉ là khoảng trống. Nhưng ai giả định "id liền nhau" (báo cáo đếm đơn bằng <code>max(id) - min(id)</code>)
          sẽ ra số sai.
        </p>
      </>,
      'schema.sql:8',
      [log.warn('primary crashed, recovery from WAL'), log.os('nextval = 10272 (bỏ 10240..10271)')],
      (s) => {
        s.db.rows = ['id bigint (8 byte)', 'orders_id_seq', 'last_value = 10272', 'log_cnt = 32'];
        s.db.tone = 'danger';
        s.apis[0].active = true;
        s.apis[0].line = 'id = 10272';
        s.bits = intBits(10272);
        issue(s, 'api-1', '10272', 'sau crash');
        insertKey(s, 10272);
      },
    );
    step(
      'Lộ số liệu kinh doanh qua URL',
      <>
        <p>
          Đối thủ đặt một đơn lúc 9 giờ, thấy <code>/orders/10234</code>; đặt thêm một đơn lúc 9 giờ hôm sau, thấy{' '}
          <code>/orders/13834</code>. Hiệu số 3 600 ≈ <b>số đơn mỗi ngày</b> của bạn. Khoảng trống do rollback chỉ làm sai vài phần trăm.
        </p>
        <p>
          Thứ hai là bài toán đoán URL: ai đó thử <code>/orders/10235</code>, <code>/orders/10236</code>… Phòng thủ đúng là{' '}
          <b>kiểm tra quyền</b> ở mọi endpoint (lỗi IDOR), không phải giấu ID. Nhưng ID dễ đoán làm lỗ hổng phân quyền nào cũng bị khai thác
          ngay. Nhiều hệ thống giữ <code>bigint</code> làm khoá nội bộ và đưa ra ngoài một mã công khai khác (UUID hoặc mã ngắn).
        </p>
      </>,
      'schema.sql:7',
      log.warn('GET /orders/10235 → 403 (đúng ra phải luôn kiểm tra chủ sở hữu)'),
      (s) => {
        s.db.tone = 'kernel';
        s.alert = { tone: 'danger', text: '13834 − 10234 = 3 600 đơn trong 24 giờ: đối thủ biết doanh số của bạn' };
      },
    );
    step(
      burst ? '5 000 id/ms: một primary không gánh nổi' : 'Tải thấp: một primary dư sức',
      burst ? (
        <>
          <p>
            Đợt flash sale đẩy <b>5 000 đơn mỗi mili-giây</b> = 5 triệu INSERT/giây, tất cả phải đi qua <b>một</b> primary. Một PostgreSQL
            khoẻ trên NVMe commit từng dòng được cỡ 10–50 nghìn transaction/giây (nhờ group commit gộp fsync); kể cả COPY theo lô cũng chỉ
            vài trăm nghìn dòng/giây. Thiếu 100 lần.
          </p>
          <p>
            Bản thân <code>nextval</code> không phải nút thắt (nó nhanh, có thể <code>CACHE 100</code> cho mỗi session), mà là{' '}
            <b>mọi thứ phải về một máy</b>: ghi, WAL, round trip. Muốn vượt mức này phải chia shard, và lúc đó sequence một máy hết dùng
            được.
          </p>
        </>
      ) : (
        <>
          <p>
            Vài đơn mỗi giây, thậm chí vài nghìn đơn mỗi giây: một primary PostgreSQL xử lý thoải mái, round trip trong cùng data center ~0,5
            ms. Đa số hệ thống <b>không bao giờ</b> vượt mức này, và sequence là lựa chọn đúng đắn: đơn giản, 8 byte, index đẹp.
          </p>
          <p className="muted">Đổi Inputs sang tốc độ "5 000 id/ms" để xem khi nào nó vỡ.</p>
        </>
      ),
      'schema.sql:7',
      burst ? log.warn('primary: 5 000 000 INSERT/s yêu cầu, ~30 000 commit/s khả năng') : log.ok('primary: 40 INSERT/s, CPU 3%'),
      (s) => {
        s.db.tone = burst ? 'danger' : 'ok';
        s.wire = { from: 1, label: burst ? '5M/s' : '40/s', tone: burst ? 'danger' : 'app' };
        s.alert = burst ? { tone: 'danger', text: 'mọi INSERT xin số ở một primary: nút thắt và điểm hỏng duy nhất' } : null;
      },
    );
    step(
      'Chia shard: hai sequence cấp trùng số',
      <>
        <p>
          Bảng orders được chia làm hai shard, mỗi shard một PostgreSQL với sequence riêng. Cả hai đều đang ở 10272, nên đơn tiếp theo ở
          shard A và shard B <b>cùng nhận 10273</b>. Mỗi shard vẫn hợp lệ, nhưng ID không còn duy nhất toàn cục: event Kafka, kho phân tích,
          hay việc dời dữ liệu giữa các shard sẽ đụng nhau.
        </p>
        <p>Multi-region còn tệ hơn: ghi phải chạy về region chứa primary, thêm ~150 ms round trip xuyên lục địa cho mỗi đơn.</p>
      </>,
      'schema.sql:10',
      [log.os('shard A: nextval = 10273'), log.os('shard B: nextval = 10273'), log.warn('kafka consumer: duplicate order_id=10273')],
      (s) => {
        s.db.sub = 'hai shard';
        s.db.rows = ['shard A: orders_id_seq', '  nextval = 10273', 'shard B: orders_id_seq', '  nextval = 10273'];
        s.db.tone = 'danger';
        s.apis[0].active = true;
        s.apis[1].active = true;
        s.apis[0].line = 'shard A → 10273';
        s.apis[1].line = 'shard B → 10273';
        issue(s, 'api-1', '10273', 'shard A');
        issue(s, 'api-2', '10273', 'shard B, TRÙNG');
        s.bits = intBits(10273);
        s.alert = { tone: 'danger', text: 'hai shard, hai bộ đếm độc lập → cùng cấp 10273' };
      },
    );
    step(
      'Vá: bước nhảy khác pha, hoặc cấp theo khối',
      <>
        <p>
          Cách cổ điển (Flickr "ticket server"): shard A dùng <code>INCREMENT 2 START 1</code> (số lẻ), shard B <code>START 2</code> (số
          chẵn). Không bao giờ trùng, nhưng thêm shard thứ ba là phải đổi cả sơ đồ.
        </p>
        <p>
          Cách thực dụng hơn là <b>hi/lo</b>: mỗi instance xin một <b>khối 1 000 số</b> (<code>nextval('order_blocks')</code> trả 11000 →
          dùng 11000–11999), rồi tự đếm trong bộ nhớ. 1 round trip cho 1 000 đơn. Đổi lại: instance khởi động lại thì bỏ phí phần còn lại
          của khối, và id <b>không còn theo thời gian</b> giữa các instance (api-2 có thể đang cấp 12005 trong khi api-1 cấp 11999).
        </p>
      </>,
      'schema.sql:11-14',
      [log.os('api-1: block 11000..11999'), log.os('api-2: block 12000..12999'), log.os('api-3: block 13000..13999')],
      (s) => {
        s.db.sub = 'cấp theo khối';
        s.db.rows = ['order_blocks', 'last_value = 13000', 'mỗi lần cấp 1 000 số', 'app tự đếm trong khối'];
        s.db.tone = 'ok';
        s.apis.forEach((a, i) => {
          a.active = true;
          a.line = `khối ${11 + i}000..${11 + i}999`;
        });
        issue(s, 'api-1', '11000', 'khối 11');
        issue(s, 'api-2', '12000', 'khối 12');
        s.bits = intBits(12000);
        insertKey(s, 11000);
        insertKey(s, 12000);
      },
    );
    step(
      clockBack ? 'NTP lùi đồng hồ 5 ms: sequence không hay biết' : 'Đồng hồ không tham gia',
      clockBack ? (
        <>
          <p>
            chrony vừa <b>step</b> đồng hồ của primary lùi 5 ms. Sequence là bộ đếm thuần, không đọc giờ, nên ID vẫn tăng và không trùng.
          </p>
          <p>
            Thứ bị ảnh hưởng là cột <code>created_at DEFAULT now()</code>: đơn id lớn hơn có thể có <code>created_at</code> nhỏ hơn đơn
            trước. Đừng giả định <code>ORDER BY id</code> và <code>ORDER BY created_at</code> luôn cho cùng thứ tự.
          </p>
        </>
      ) : (
        <>
          <p>
            Sequence không đọc đồng hồ, nên đồng hồ chạy sai hay bị NTP chỉnh lùi đều không làm id trùng. Đây là một ưu điểm thật so với
            Snowflake và UUIDv7.
          </p>
          <p className="muted">Bật "Đồng hồ lùi 5 ms" ở Inputs để so sánh, và thử chiến lược Snowflake để thấy cùng sự cố nguy hiểm thế nào.</p>
        </>
      ),
      'schema.sql:7',
      clockBack ? [log.warn('chronyd: System clock was stepped by -0.005 seconds'), log.ok('nextval = 12001, không ảnh hưởng')] : log.os('sequence: không dùng đồng hồ'),
      (s) => {
        if (clockBack) s.clock -= 5;
        s.apis[1].active = true;
        s.apis[1].line = 'id = 12001';
        issue(s, 'api-2', '12001', clockBack ? 'đồng hồ lùi' : '');
        insertKey(s, 12001);
        s.bits = intBits(12001);
      },
    );
    step(
      'Index: luôn chèn vào mép phải',
      <>
        <p>
          Sau {r.state.stats.ins} lần chèn, index chỉ có vài trang bị chạm, mật độ lá cao. Trang nóng ở mép phải luôn nằm trong
          shared_buffers nên chèn không cần đọc đĩa.
        </p>
        <p>
          Mặt trái ở tải rất cao: mọi INSERT đồng thời tranh nhau khoá cùng <b>một trang</b> (right-most leaf contention), thấy được qua{' '}
          <code>wait_event = 'BufferContent'</code> trong <code>pg_stat_activity</code>. Thường chỉ gặp khi vượt vài chục nghìn insert/giây
          trên một bảng.
        </p>
      </>,
      'schema.sql:27-29',
      log.ok('pgstatindex: avg_leaf_density ≈ 90%'),
    );
  }

  /* ---------- UUIDv4 ---------- */
  if (strategy === 'uuid4') {
    const u = [0.42, 0.12, 0.45, 0.78, 0.3, 0.95, 0.62, 0.05, 0.47].map((p) => v4(p + (rnd() - 0.5) * 0.012));
    const pos = u.map((h) => parseInt(h.slice(0, 8), 16) / 4294967296);
    step(
      'api-1 tự sinh UUIDv4, không hỏi ai',
      <>
        <p>
          api-1 gọi <code>randomUUID()</code>: lấy 16 byte từ bộ sinh số ngẫu nhiên mật mã của OS (<code>getrandom()</code>), không cần
          mạng, không cần đồng hồ, không cần biết instance khác tồn tại. App biết id <b>trước khi</b> chạm DB, nên có thể dùng nó làm khoá
          idempotency, gắn vào event, trả cho client ngay.
        </p>
      </>,
      'ids:@v4',
      log.app(`api-1: id=${fmtUuid(u[0])}`),
      (s) => {
        s.apis[0].active = true;
        s.apis[0].line = shortU(u[0]);
        s.bits = u4Bits(u[0]);
        issue(s, 'api-1', shortU(u[0]));
      },
    );
    step(
      'Bên trong 128 bit: chỉ 6 bit là cố định',
      <>
        <p>
          Nibble thứ 13 luôn là <b>4</b> (version), 2 bit đầu của nibble thứ 17 là <code>10</code> (variant, nên ký tự đó luôn là 8, 9, a
          hoặc b). Còn lại <b>122 bit ngẫu nhiên</b>: 2<sup>122</sup> ≈ 5,3 × 10<sup>36</sup> giá trị.
        </p>
        <p>
          Lưu bằng kiểu <code>uuid</code> thì tốn 16 byte. Lưu bằng <code>text</code>/<code>varchar(36)</code> thì tốn 37 byte, so sánh
          chậm hơn (theo collation), và index to gấp đôi: một lỗi rất hay gặp.
        </p>
      </>,
      'schema.sql:16-17',
      log.os('uuid: 16 byte, version=4, variant=RFC 9562'),
      (s) => {
        s.bits = u4Bits(u[0]);
      },
    );
    step(
      'INSERT: khoá rơi vào giữa index',
      <>
        <p>
          Giá trị ngẫu nhiên nghĩa là vị trí trong index cũng ngẫu nhiên: khoá của api-1 rơi vào <b>trang lá thứ 3</b>, ở giữa cây. Trang
          này bị chạm lần đầu sau checkpoint: <b>FPI 8 KB</b> vào WAL cho một dòng dữ liệu chưa tới 100 byte.
        </p>
      </>,
      'ids:@insert',
      log.os('btree insert → leaf #3, full-page image 8192 B'),
      (s) => {
        s.apis[0].active = true;
        s.wire = { from: 0, label: 'INSERT', tone: 'app' };
        insertKey(s, pos[0]);
      },
    );
    step(
      'api-2: một trang khác',
      <>
        <p>
          Khoá của api-2 rơi vào trang lá đầu tiên. Lại một trang mới bị chạm, lại một FPI 8 KB. Hai đơn hàng liên tiếp đã làm bẩn hai
          trang ở hai đầu index.
        </p>
      </>,
      'ids:@gen,@insert',
      log.os('btree insert → leaf #1, full-page image 8192 B'),
      (s) => {
        s.apis[1].active = true;
        s.apis[1].line = shortU(u[1]);
        s.wire = { from: 1, label: 'INSERT', tone: 'app' };
        s.bits = u4Bits(u[1]);
        issue(s, 'api-2', shortU(u[1]));
        insertKey(s, pos[1]);
      },
    );
    step(
      'api-3 trúng trang đã đầy → page split',
      <>
        <p>
          Khoá của api-3 rơi đúng vào trang thứ 3, trang đã đầy. PostgreSQL phải <b>split</b>: cấp một trang mới, chuyển một nửa số khoá
          sang, cập nhật trang cha, và ghi cả hai trang vào WAL. Vì chèn ở giữa, nó chia <b>50/50</b>: hai trang mỗi trang chỉ còn nửa đầy.
        </p>
        <p>
          Một INSERT bình thường tốn vài chục byte WAL; một INSERT gây split tốn vài trang. Với khoá ngẫu nhiên, split xảy ra rải rác khắp
          cây, liên tục.
        </p>
      </>,
      'ids:@gen,@insert',
      [log.os('btree insert → leaf #3 full'), log.warn('btree: page split 50/50, new page allocated')],
      (s) => {
        s.apis[2].active = true;
        s.apis[2].line = shortU(u[2]);
        s.wire = { from: 2, label: 'INSERT', tone: 'app' };
        s.bits = u4Bits(u[2]);
        issue(s, 'api-3', shortU(u[2]));
        insertKey(s, pos[2]);
        s.alert = { tone: 'danger', text: 'page split giữa cây: hai trang, mỗi trang còn 50%' };
      },
    );
    step(
      '4 đơn tiếp theo: 4 trang khác nhau',
      <>
        <p>
          Bốn đơn nữa từ ba instance rơi vào bốn trang rải khắp index. Đếm ở dưới: gần như <b>mỗi INSERT chạm một trang mới</b>, mỗi
          trang mới là một FPI 8 KB.
        </p>
        <p>
          Trên index thật có hàng trăm nghìn trang lá, xác suất hai INSERT liên tiếp trúng cùng trang gần bằng 0. Nên giữa hai checkpoint
          (mặc định <code>checkpoint_timeout = 5min</code>), số FPI xấp xỉ <b>số INSERT</b>, cho tới khi gần như mọi trang đã bẩn.
        </p>
      </>,
      'ids:@gen,@insert',
      log.os('4 inserts → 4 leaf pages touched'),
      (s) => {
        s.apis.forEach((a) => (a.active = true));
        s.apis[0].line = shortU(u[3]);
        s.apis[1].line = shortU(u[4]);
        s.apis[2].line = shortU(u[6]);
        for (let i = 3; i <= 6; i++) {
          issue(s, ['api-1', 'api-2', 'api-1', 'api-3'][i - 3], shortU(u[i]));
          insertKey(s, pos[i]);
        }
        s.bits = u4Bits(u[6]);
      },
    );
    step(
      'Mật độ lá tụt về ~69%',
      <>
        <p>
          Với khoá ngẫu nhiên, mỗi split để lại hai trang nửa đầy, trang lại đầy dần rồi split tiếp. Lý thuyết và đo thực tế đều cho mật độ
          trung bình quanh <b>ln 2 ≈ 69%</b>, so với ~90% của khoá tăng dần. Cùng dữ liệu, index UUIDv4 to hơn khoảng <b>1,3 lần</b> vì
          trang rỗng, và còn gấp đôi vì khoá 16 byte thay vì 8.
        </p>
        <p>
          Đo trên bảng thật: <code>pgstatindex('orders_u_pkey')</code> trả <code>avg_leaf_density</code>. REINDEX làm index đặc lại,
          nhưng chèn ngẫu nhiên sẽ đưa nó về ~70% sau vài ngày. (Mô phỏng chỉ có vài chục khoá nên con số ở dưới còn dao động; hãy nhìn
          các trang 2 ô trống sau split.)
        </p>
      </>,
      'schema.sql:26-27',
      log.os(`pgstatindex: avg_leaf_density ≈ 69% (đang mô phỏng: ${density(r.state)}%)`),
    );
    step(
      'Cả index phải nằm trong RAM',
      <>
        <p>
          Khoá tăng dần chỉ cần vài trang ở mép phải "nóng". Khoá ngẫu nhiên cần <b>bất kỳ trang nào</b>, nên working set là cả index. Bảng
          200 triệu đơn: 200 triệu × ~28 byte mỗi mục ÷ 0,69 ≈ <b>8 GB</b> chỉ cho trang lá của khoá chính.
        </p>
        <p>
          Còn vừa <code>shared_buffers</code> + page cache thì chỉ tốn CPU và WAL. Vượt quá thì mỗi INSERT kèm một lần đọc ngẫu nhiên từ SSD
          (~100 µs): throughput ghi tụt hẳn khi bảng lớn lên, dù tải không đổi. Đây là kiểu sự cố "chạy tốt 6 tháng rồi tự nhiên chậm".
        </p>
      </>,
      'schema.sql:17',
      log.warn('buffer hit ratio orders_u_pkey: 99.8% → 91% khi index vượt RAM'),
      (s) => {
        s.alert = { tone: 'kernel', text: 'working set = toàn bộ index, không chỉ mép phải' };
      },
    );
    step(
      'WAL phình vì full-page image',
      <>
        <p>
          10 000 INSERT/giây với khoá tăng dần: vài MB WAL mỗi giây. Với UUIDv4 ngay sau checkpoint, gần như mỗi INSERT kéo theo một FPI 8
          KB: <b>~80 MB/giây</b> WAL chỉ riêng index khoá chính. Hậu quả dây chuyền: replica lag, đĩa WAL đầy nhanh, backup và lưu trữ WAL
          tốn gấp nhiều lần.
        </p>
        <p>
          Cách tự đo: ghi <code>pg_current_wal_lsn()</code> trước và sau 100 000 INSERT rồi <code>pg_wal_lsn_diff()</code>; xem{' '}
          <code>wal_fpi</code> trong <code>pg_stat_wal</code>. Chạy lại với UUIDv7 để thấy chênh lệch.
        </p>
      </>,
      'schema.sql:28-29',
      log.warn(`pg_stat_wal: wal_fpi tăng ${r.state.stats.fpi}/${r.state.stats.ins} insert`),
    );
    step(
      burst ? '5 000 id/ms: sinh dễ, ghi không nổi' : 'Tải thấp: chưa thấy đau',
      burst ? (
        <>
          <p>
            Sinh 5 000 UUIDv4 mỗi mili-giây không khó: mỗi cái chỉ là 16 byte ngẫu nhiên, vài trăm nano giây. Phía DB mới là vấn đề: 5 triệu
            INSERT/giây vào <b>5 triệu trang khác nhau</b>, mỗi trang có thể cần đọc từ đĩa và ghi FPI. Không hệ nào chịu được; kể cả ở 50
            nghìn/giây, index ngẫu nhiên đã là nút thắt chính.
          </p>
          <p>Hai khoá nữa vừa vào: một split nữa ở trang đầu cây.</p>
        </>
      ) : (
        <>
          <p>
            Ở vài chục đơn mỗi giây với bảng vài triệu dòng, index vẫn vừa RAM và WAL vẫn nhỏ: UUIDv4 hoàn toàn ổn. Vấn đề chỉ lộ ra khi
            bảng lớn và tải ghi cao. Nhiều hệ thống dùng UUIDv4 cả chục năm không sao.
          </p>
          <p className="muted">Đổi tốc độ sang "5 000 id/ms" để xem phần DB chịu gì.</p>
        </>
      ),
      'ids:@gen,@insert',
      burst ? log.warn('5 000 000 random leaf writes/s') : log.ok('40 insert/s, index 120 MB nằm gọn trong RAM'),
      (s) => {
        if (burst) {
          s.apis[0].active = true;
          s.apis[0].line = '5 000 UUID / ms';
          s.wire = { from: 0, label: '5M/s', tone: 'danger' };
          issue(s, 'api-1', shortU(u[7]));
          insertKey(s, pos[7]);
          issue(s, 'api-1', shortU(u[8]));
          insertKey(s, pos[8]);
          s.bits = u4Bits(u[8]);
        }
      },
    );
    step(
      clockBack ? 'Đồng hồ lùi 5 ms: v4 không quan tâm' : 'Đồng hồ: không liên quan',
      <>
        <p>
          UUIDv4 không chứa thời gian nên NTP chỉnh giờ thế nào cũng không ảnh hưởng tính duy nhất hay vị trí trong index (vốn đã ngẫu nhiên
          sẵn).
          {clockBack ? ' Đồng hồ vừa lùi 5 ms, và không có gì xảy ra.' : ''}
        </p>
        <p>
          Đổi lại, bạn mất khả năng sắp xếp theo thời gian từ id: phân trang "mới nhất trước" phải dựa vào một cột <code>created_at</code>{' '}
          có index riêng, thêm một index nữa phải duy trì.
        </p>
      </>,
      'ids:@v4',
      clockBack ? log.warn('chronyd: System clock was stepped by -0.005 seconds') : log.os('uuid v4: không đọc đồng hồ'),
      (s) => {
        if (clockBack) s.clock -= 5;
      },
    );
    step(
      'Có bao giờ trùng không?',
      <>
        <p>
          Bài toán ngày sinh: với 122 bit ngẫu nhiên, sinh <b>1 tỉ UUID mỗi giây suốt ~86 năm</b> mới có 50% khả năng một cặp trùng. Một
          hệ thống tạo 1 tỉ đơn trong cả đời có xác suất trùng cỡ 10<sup>-19</sup>.
        </p>
        <p>
          Nguy cơ thật là <b>bộ sinh ngẫu nhiên kém</b>: thư viện tự chế dựa trên <code>Math.random()</code>, máy ảo nhân bản từ snapshot
          mang theo cùng trạng thái RNG, tiến trình fork không gieo lại hạt. Dùng hàm chuẩn của ngôn ngữ (đọc từ OS) và vẫn giữ ràng buộc{' '}
          <code>PRIMARY KEY</code> để DB chặn lại nếu điều không tưởng xảy ra.
        </p>
      </>,
      'ids:@v4',
      log.os('P(trùng) ≈ n² / 2^123'),
    );
    step(
      '16 byte nhân lên khắp nơi',
      <>
        <p>
          Khoá chính 16 byte thay vì 8: mọi khoá ngoại (<code>order_items.order_id</code>, <code>payments.order_id</code>…) và mọi index
          trên các cột đó đều gấp đôi. Với MySQL InnoDB còn nặng hơn: bảng được <b>sắp theo khoá chính</b> (clustered index), nên chèn UUIDv4
          ngẫu nhiên làm split chính trang dữ liệu, và mọi index phụ đều mang theo 16 byte khoá chính.
        </p>
        <p>
          Bù lại, UUIDv4 có điểm mạnh thật: <b>không lộ gì</b>, sinh offline (cả ở client), gộp dữ liệu từ nhiều DB không đụng nhau. Hợp làm
          mã công khai, token, khoá idempotency; kém hợp làm khoá chính của bảng ghi nhiều.
        </p>
      </>,
      'schema.sql:17',
      log.os('order_items.order_id uuid: +8 byte/dòng so với bigint'),
    );
  }

  /* ---------- UUIDv7 ---------- */
  if (strategy === 'uuid7') {
    const k = (ms: number, sub: number) => (ms - T0 + 100) * 10000 + sub;
    const a = v7(T0, '0a3');
    const b = v7(T0, '5c1');
    const c = v7(T0 + 1, '112');
    step(
      'api-1 sinh UUIDv7: thời gian đứng đầu',
      <>
        <p>
          api-1 gọi <code>uuidv7()</code>. 12 ký tự hex đầu <code>{a.slice(0, 12)}</code> chính là{' '}
          <b>{vn(T0)}</b> mili-giây Unix, tức {new Date(T0).toISOString().slice(0, 23)} UTC. Phần còn lại vẫn ngẫu nhiên. Giống v4, app tự
          sinh, không cần hỏi ai.
        </p>
        <p>
          Vì thời gian nằm ở các bit cao nhất, so sánh hai UUIDv7 theo byte (cách PostgreSQL so kiểu <code>uuid</code>) cũng là so theo
          thời điểm tạo.
        </p>
      </>,
      'ids:@v7',
      log.app(`api-1: id=${fmtUuid(a)}`),
      (s) => {
        s.apis[0].active = true;
        s.apis[0].line = shortU(a);
        s.bits = u7Bits(a);
        issue(s, 'api-1', shortU(a));
      },
    );
    step(
      'Bố cục theo RFC 9562',
      <>
        <p>
          RFC 9562 (5/2024) định nghĩa: <b>48 bit unix_ts_ms</b> | 4 bit version = 7 | <b>12 bit rand_a</b> | 2 bit variant |{' '}
          <b>62 bit rand_b</b>. 48 bit mili-giây đủ tới năm 10889.
        </p>
        <p>
          rand_a được phép dùng làm bộ đếm hoặc phần lẻ dưới mili-giây để giữ thứ tự trong cùng một ms. Vẫn còn ít nhất 62 bit ngẫu nhiên:
          hai instance cùng sinh trong một ms gần như không thể trùng.
        </p>
      </>,
      'ids:@v7',
      log.os('uuid v7: ts=48 bit, rand_a=12 bit, rand_b=62 bit'),
    );
    step(
      'INSERT: vào trang lá phải cùng',
      <>
        <p>
          Khoá mới lớn hơn mọi khoá đã có nên nằm ở <b>mép phải</b> của index, giống hệt sequence. Một FPI cho trang đó, các INSERT sau trên
          cùng trang chỉ ghi vài chục byte WAL.
        </p>
      </>,
      'ids:@insert',
      log.os('btree insert → rightmost leaf, full-page image 8192 B'),
      (s) => {
        s.apis[0].active = true;
        s.wire = { from: 0, label: 'INSERT', tone: 'app' };
        insertKey(s, k(T0, 0x0a3));
      },
    );
    step(
      'api-2 cùng mili-giây',
      <>
        <p>
          api-2 sinh id trong <b>cùng mili-giây</b>: 12 ký tự hex đầu giống hệt, phần ngẫu nhiên khác. Thứ tự giữa hai id của hai instance
          trong cùng 1 ms là ngẫu nhiên, nên UUIDv7 chỉ "gần như sắp xếp" (k-sorted) giữa các máy: đủ cho index, không đủ làm thứ tự sự kiện
          chính xác.
        </p>
      </>,
      'ids:@gen,@insert',
      log.os(`api-2: id=${fmtUuid(b)} (cùng ms)`),
      (s) => {
        s.apis[1].active = true;
        s.apis[1].line = shortU(b);
        s.wire = { from: 1, label: 'INSERT', tone: 'app' };
        s.bits = u7Bits(b);
        issue(s, 'api-2', shortU(b), 'cùng ms');
        insertKey(s, k(T0, 0x5c1));
      },
    );
    step(
      'api-3, ms kế tiếp: thêm trang ở mép phải',
      <>
        <p>
          Trang phải cùng đầy. Khoá mới lớn hơn tất cả nên PostgreSQL split ở mép phải: trang cũ giữ nguyên đầy, trang mới nhận khoá mới.
          Không có trang nửa rỗng nào bị bỏ lại giữa cây.
        </p>
      </>,
      'ids:@gen,@insert',
      [log.os(`api-3: id=${fmtUuid(c)}`), log.os('btree: rightmost leaf split')],
      (s) => {
        s.clock = T0 + 1;
        s.apis[2].active = true;
        s.apis[2].line = shortU(c);
        s.wire = { from: 2, label: 'INSERT', tone: 'app' };
        s.bits = u7Bits(c);
        issue(s, 'api-3', shortU(c));
        insertKey(s, k(T0 + 1, 0x112));
      },
    );
    step(
      '4 đơn nữa: vẫn chỉ chạm mép phải',
      <>
        <p>
          Bốn đơn tiếp theo đều đi vào một hai trang cuối. So với UUIDv4 cùng số INSERT (gần như mỗi INSERT một FPI), ở đây số FPI gần như
          đứng yên. Working set của index chỉ là vài trang nóng cuối cây, bảng có 2 tỉ dòng cũng vậy.
        </p>
        <p>
          Đó là lý do chính để chọn v7 thay v4 làm khoá chính: giữ mọi ưu điểm "tự sinh ở app", lấy lại hành vi index của sequence.
        </p>
      </>,
      'ids:@gen,@insert',
      log.ok('4 inserts → rightmost leaf only'),
      (s) => {
        s.clock = T0 + 3;
        s.apis.forEach((x) => (x.active = true));
        for (let i = 0; i < 4; i++) {
          const h = v7(T0 + 2 + (i >> 1));
          issue(s, `api-${(i % 3) + 1}`, shortU(h));
          insertKey(s, k(T0 + 2 + (i >> 1), 100 + i * 900));
          if (i === 3) s.bits = u7Bits(h);
          s.apis[i % 3].line = shortU(h);
        }
      },
    );
    step(
      'Trong một process: giữ thứ tự đơn điệu',
      <>
        <p>
          Nếu một process sinh nhiều id trong cùng 1 ms mà rand_a là ngẫu nhiên, các id đó lộn xộn trong ms đó. Các bản cài đặt tốt dùng
          rand_a để giữ <b>đơn điệu</b>: PostgreSQL 18 đặt 12 bit này là phần lẻ dưới mili-giây (bước ~244 ns) và đảm bảo tăng dần trong một
          backend; <code>google/uuid</code> (Go), <code>uuid</code> (Node), <code>uuid-creator</code> (Java), crate <code>uuid</code>{' '}
          (Rust) cũng có bộ đếm tương tự.
        </p>
        <p>
          Ngoại lệ đáng nhớ: <code>Guid.CreateVersion7()</code> của .NET 9 điền rand_a ngẫu nhiên, không đơn điệu trong cùng ms. Với index
          thì không sao; nếu cần thứ tự chặt trong process, dùng thư viện khác hoặc tự giữ bộ đếm.
        </p>
      </>,
      'ids:@v7',
      log.os('uuidv7(): rand_a = sub-ms fraction, monotonic per backend'),
    );
    step(
      'PostgreSQL 18: uuidv7() có sẵn',
      <>
        <p>
          Từ PostgreSQL 18, đặt <code>DEFAULT uuidv7()</code> là xong; <code>uuid_extract_timestamp(id)</code> đọc lại thời điểm tạo (có từ
          PG17). Bản cũ hơn: sinh ở app hoặc dùng extension. Sinh ở app tốt hơn khi bạn muốn biết id trước INSERT (gắn vào event outbox, trả
          cho client).
        </p>
        <p>
          Kiểu cột vẫn là <code>uuid</code>, nên chuyển một bảng đang dùng v4 sang v7 chỉ cần đổi DEFAULT/ code sinh; dữ liệu cũ v4 vẫn nằm
          rải trong cây, dữ liệu mới dồn về mép phải.
        </p>
      </>,
      'schema.sql:18-19',
      log.os('ALTER TABLE orders_u ALTER COLUMN id SET DEFAULT uuidv7()'),
    );
    step(
      burst ? '5 000 id/ms trong một process' : 'Tải thấp: mỗi ms vài id',
      burst ? (
        <>
          <p>
            12 bit phần lẻ chia 1 ms thành 4 096 khe. 5 000 id trong 1 ms nhiều hơn số khe: PostgreSQL vẫn tăng giá trị thêm một bước nhỏ
            nhất mỗi lần, nên dấu thời gian trong id <b>chạy trước đồng hồ thật</b> một chút (vài trăm µs) thay vì đứng chờ. Thư viện dùng
            bộ đếm khi tràn thì tăng luôn phần mili-giây (RFC cho phép).
          </p>
          <p>
            Không có chuyện phải "chờ ms sau" như Snowflake, và không trùng vì còn 62 bit ngẫu nhiên. Nút thắt dời sang chỗ khác: tốc độ ghi
            của DB.
          </p>
        </>
      ) : (
        <>
          <p>
            Vài id mỗi ms: phần lẻ dưới ms hay bộ đếm chẳng bao giờ tràn. Dù có tràn, v7 vẫn không trùng nhờ 62 bit ngẫu nhiên; khác với
            Snowflake, nơi bộ đếm là thứ duy nhất phân biệt hai id cùng ms.
          </p>
          <p className="muted">Đổi tốc độ sang "5 000 id/ms" để xem.</p>
        </>
      ),
      'ids:@v7',
      burst ? log.warn('uuidv7: 5 000 ids in 1 ms > 4 096 sub-ms slots → timestamp runs ahead ~0.2 ms') : log.ok('uuidv7: 3 ids/ms'),
      (s) => {
        if (burst) {
          const h = v7(T0 + 4, 'fff');
          s.apis[0].active = true;
          s.apis[0].line = '5 000 id / ms';
          s.wire = { from: 0, label: '5M/s', tone: 'danger' };
          s.bits = u7Bits(h);
          issue(s, 'api-1', shortU(h), 'khe cuối');
          insertKey(s, k(T0 + 4, 0xfff));
        }
      },
    );
    step(
      clockBack ? 'Đồng hồ lùi 5 ms: id mới nhỏ hơn id cũ' : 'Nếu đồng hồ chạy lùi?',
      clockBack ? (
        <>
          <p>
            NTP step đồng hồ của api-2 lùi 5 ms. Thư viện không giữ trạng thái sẽ sinh id có dấu thời gian <b>nhỏ hơn</b> id api-2 vừa cấp.
            Nhờ 74 bit ngẫu nhiên nên <b>không trùng</b>, chỉ là thứ tự sai: khoá chèn lùi vào bên trái mép phải một chút. Trang đó đã
            đầy nên phải split một lần, nhưng chỉ là chuyện thỉnh thoảng, không phải mỗi INSERT như v4.
          </p>
          <p>
            PostgreSQL 18 nhớ giá trị cuối trong backend nên vẫn tăng dần; nhưng giữa các instance thì không ai giữ được thứ tự. Đừng dùng
            UUIDv7 làm "thứ tự sự kiện tuyệt đối".
          </p>
        </>
      ) : (
        <>
          <p>
            Khác Snowflake, đồng hồ lùi <b>không gây trùng</b> với v7: id phân biệt nhau bằng 74 bit ngẫu nhiên, không chỉ bằng thời gian +
            bộ đếm. Hệ quả duy nhất là vài id mới nhỏ hơn id cũ.
          </p>
          <p className="muted">Bật "Đồng hồ lùi 5 ms" ở Inputs để xem khoá chèn lùi vào đâu.</p>
        </>
      ),
      'ids:@v7',
      clockBack ? [log.warn('chronyd: System clock was stepped by -0.005 seconds'), log.os('api-2: new id < previous id (không trùng)')] : log.os('uuidv7: 74 bit ngẫu nhiên chống trùng'),
      (s) => {
        if (clockBack) {
          s.clock = T0 + 4 - 5 + 2;
          const h = v7(T0 + 1);
          s.apis[1].active = true;
          s.apis[1].line = shortU(h) + ' (lùi)';
          s.apis[1].tone = 'kernel';
          s.wire = { from: 1, label: 'INSERT', tone: 'kernel' };
          s.bits = u7Bits(h);
          issue(s, 'api-2', shortU(h), 'lùi 5 ms');
          insertKey(s, k(T0 + 1, 0x900));
          s.alert = { tone: 'kernel', text: 'id mới < id cũ: chèn lùi một chút, không trùng nhờ 74 bit ngẫu nhiên' };
        }
      },
    );
    step(
      'Lộ thời điểm tạo, không lộ số lượng',
      <>
        <p>
          Ai có id cũng đọc được thời điểm tạo tới mili-giây (<code>uuid_extract_timestamp</code>). Với đơn hàng thường không sao. Với id
          người dùng thì có thể lộ "tài khoản này tạo lúc 03:12 sáng ngày ra mắt", hay khớp với log bên ngoài. Cần giấu thì dùng v4 làm mã
          công khai, v7 làm khoá nội bộ.
        </p>
        <p>
          v7 không lộ số đơn mỗi ngày như sequence: phần còn lại ngẫu nhiên, không đếm được. Kích thước vẫn 16 byte, và vẫn đi qua JSON dạng
          chuỗi nên không có bẫy làm tròn số như Snowflake.
        </p>
      </>,
      'schema.sql:19',
      log.os(`uuid_extract_timestamp → ${new Date(T0).toISOString()}`),
      (s) => {
        s.apis[1].tone = 'app';
        s.alert = { tone: 'dns', text: `0x${a.slice(0, 12)} → ${new Date(T0).toISOString().slice(0, 23)}: ai cũng đọc được` };
      },
    );
    step(
      'Phân trang "mới nhất trước" bằng chính id',
      <>
        <p>
          Vì id tăng theo thời gian, danh sách đơn mới nhất dùng được keyset pagination ngay trên khoá chính:{' '}
          <code>WHERE user_id = $1 AND id &lt; $cursor ORDER BY id DESC LIMIT 20</code>. Không cần thêm index <code>created_at</code>, không
          OFFSET chậm dần theo số trang.
        </p>
        <p>
          Lưu ý: thứ tự chỉ đúng tới mili-giây và giữa các instance chỉ xấp xỉ. Đủ cho màn hình "đơn của tôi", không đủ cho sổ cái hay việc
          đồng bộ "đã đọc tới đâu" (dùng CDC cho việc đó).
        </p>
      </>,
      'ids:@gen,@insert',
      log.os('Index Scan Backward using orders_u_pkey … rows=20'),
      (s) => {
        s.alert = null;
      },
    );
    step(
      'Index sau cùng: chỉ mép phải nóng',
      <>
        <p>
          Sau {r.state.stats.ins} lần chèn, chỉ {r.state.stats.fpi} trang phải ghi full-page image và hầu hết split xảy ra ở mép phải. Cùng số
          INSERT với UUIDv4, gần như mỗi INSERT kéo theo một FPI 8 KB và các trang lá chỉ đầy ~70%.
        </p>
        <p>
          Tự đo trên máy bạn: tạo hai bảng <code>DEFAULT gen_random_uuid()</code> và <code>DEFAULT uuidv7()</code>, chèn 1 triệu dòng mỗi
          bảng sau <code>CHECKPOINT</code>, rồi so <code>pg_wal_lsn_diff</code>, <code>pg_relation_size</code> của index và{' '}
          <code>avg_leaf_density</code>.
        </p>
      </>,
      'schema.sql:27-29',
      log.ok(`inserts=${r.state.stats.ins} fpi=${r.state.stats.fpi} splits=${r.state.stats.splits}`),
    );
  }

  /* ---------- Snowflake ---------- */
  if (strategy === 'snowflake') {
    const kk = (ms: number, w: number, seq: number) => (ms - T0 + 100) * 1e7 + w * 1e4 + seq;
    const line = (w: number, last: number | null, seq: number | null) =>
      `w=${w} last=${last == null ? '-' : '…' + String(last - Number(EPOCH)).slice(-3)} seq=${seq ?? '-'}`;
    step(
      'Cấp worker id: mỗi instance một số',
      <>
        <p>
          Snowflake (Twitter, 2010) đẩy việc phối hợp ra khỏi đường nóng: chỉ cần mỗi instance có một <b>worker id 0–1023 không trùng</b>,
          sau đó tự sinh id hoàn toàn cục bộ. Việc cấp số chỉ làm <i>lúc khởi động</i>.
        </p>
        <p>
          Cách cấp: số thứ tự của StatefulSet (<code>api-0, api-1…</code>), hoặc <b>lease có TTL</b> trong etcd/ZooKeeper/Redis, hoặc một
          bảng <code>worker_leases</code> trong DB với <code>SELECT … FOR UPDATE SKIP LOCKED</code>. Lease hết hạn khi instance chết, số
          được tái dùng. Lấy từ biến môi trường cố định thì rất dễ hai pod mang cùng số (xem phía sau).
        </p>
      </>,
      'snowflake:@state',
      [log.os('api-1: lease worker_id=1 (ttl 30s)'), log.os('api-2: lease worker_id=2'), log.os('api-3: lease worker_id=3')],
      (s) => {
        s.apis.forEach((a, i) => {
          a.active = true;
          a.sub = `worker = ${i + 1}`;
          a.line = line(i + 1, null, null);
        });
      },
    );
    step(
      'Bố cục 64 bit: 1 + 41 + 10 + 12',
      <>
        <p>
          <b>1 bit dấu</b> luôn 0 (để id là số dương trong <code>bigint</code>/<code>long</code>). <b>41 bit</b> mili-giây tính từ một
          epoch tự chọn: 2<sup>41</sup> ms ≈ <b>69,7 năm</b>, chọn epoch 2024-01-01 thì dùng tới năm 2093. <b>10 bit</b> worker: 1 024
          máy. <b>12 bit</b> sequence: 4 096 id mỗi ms mỗi worker, tức tối đa ~4,1 triệu id/giây/worker.
        </p>
        <p>
          Có thể chia lại cho hợp nhu cầu (vd 5 bit datacenter + 5 bit máy, hoặc ít bit worker hơn để thêm sequence), miễn tổng là 63.
        </p>
      </>,
      'snowflake:@layout',
      log.os('layout: sign 1 | ts 41 | worker 10 | seq 12'),
      (s) => {
        s.bits = sfBits(T0, 1, 0);
      },
    );
    step(
      'api-1 Next(): khoá, đọc đồng hồ',
      <>
        <p>
          Nhiều thread trong api-1 có thể gọi <code>Next()</code> cùng lúc, nên phần đọc–sửa <code>lastMs</code>, <code>seq</code> phải nằm
          trong mutex (Node.js chạy hàm đồng bộ trên event loop nên tự tuần tự). Đọc giờ: {vn(T0 - Number(EPOCH))} ms kể từ epoch.
        </p>
        <p>
          Mutex này chỉ giữ vài chục nano giây; mỗi instance có bộ sinh riêng nên không có tranh chấp giữa các máy.
        </p>
      </>,
      'snowflake:@lock,@now',
      log.app(`api-1: now=${T0 - Number(EPOCH)} lastMs=-1`),
      (s) => {
        s.apis[0].active = true;
        s.apis[0].line = `now=…${String(T0 - Number(EPOCH)).slice(-3)} last=- seq=-`;
      },
    );
    step(
      'Mili-giây mới: seq = 0, ghép bit',
      <>
        <p>
          <code>now</code> khác <code>lastMs</code> nên đây là mili-giây mới: <code>seq = 0</code>. Ghép:{' '}
          <code>now &lt;&lt; 22 | worker &lt;&lt; 12 | seq</code>. Kết quả là số 18 chữ số <b>{String(sfId(T0, 1, 0))}</b>, vừa trong một{' '}
          <code>bigint</code> 8 byte.
        </p>
      </>,
      'snowflake:@reset,@compose',
      log.ok(`api-1: id=${sfId(T0, 1, 0)}`),
      (s) => {
        s.apis[0].active = true;
        s.apis[0].line = line(1, T0, 0);
        s.bits = sfBits(T0, 1, 0);
        issue(s, 'api-1', String(sfId(T0, 1, 0)), 'w1 s0');
      },
    );
    step(
      'INSERT bigint: vào mép phải',
      <>
        <p>
          Thời gian ở các bit cao nên id mới lớn hơn mọi id cũ: chèn vào trang lá phải cùng, như sequence. 8 byte thay vì 16 của UUID: index
          và mọi khoá ngoại gọn bằng một nửa.
        </p>
      </>,
      'schema.sql:22',
      log.os('btree insert → rightmost leaf, full-page image 8192 B'),
      (s) => {
        s.apis[0].active = true;
        s.wire = { from: 0, label: 'INSERT', tone: 'app' };
        insertKey(s, kk(T0, 1, 0));
      },
    );
    step(
      'Cùng mili-giây: seq = 1',
      <>
        <p>
          Request thứ hai tới api-1 trong cùng mili-giây: <code>now == lastMs</code> nên tăng <code>seq</code> lên 1. Hai id chỉ khác nhau ở
          bit cuối. Bộ đếm là thứ duy nhất phân biệt id cùng ms trên cùng worker, nên nó phải nằm trong mutex.
        </p>
      </>,
      'snowflake:@same,@compose',
      log.ok(`api-1: id=${sfId(T0, 1, 1)}`),
      (s) => {
        s.apis[0].active = true;
        s.apis[0].line = line(1, T0, 1);
        s.wire = { from: 0, label: 'INSERT', tone: 'app' };
        s.bits = sfBits(T0, 1, 1);
        issue(s, 'api-1', String(sfId(T0, 1, 1)), 'w1 s1');
        insertKey(s, kk(T0, 1, 1));
      },
    );
    step(
      'api-2 cùng ms: worker khác nên không trùng',
      <>
        <p>
          api-2 cũng đang ở mili-giây đó và cũng có <code>seq = 0</code>. Nhưng 10 bit worker là 2 thay vì 1, nên id khác hẳn. Không cần
          nói chuyện với api-1: <b>tính duy nhất đến từ việc cấp worker id</b>, không phải từ đồng hồ.
        </p>
      </>,
      'snowflake:@reset,@compose',
      log.ok(`api-2: id=${sfId(T0, 2, 0)}`),
      (s) => {
        s.apis[1].active = true;
        s.apis[1].line = line(2, T0, 0);
        s.wire = { from: 1, label: 'INSERT', tone: 'app' };
        s.bits = sfBits(T0, 2, 0);
        issue(s, 'api-2', String(sfId(T0, 2, 0)), 'w2 s0');
        insertKey(s, kk(T0, 2, 0));
      },
    );
    step(
      'api-3, ms kế tiếp: thêm trang ở mép phải',
      <>
        <p>
          Trang phải cùng đầy; khoá mới lớn nhất nên PostgreSQL split ở mép phải, trang cũ giữ đầy. Index tăng trưởng gọn như sequence, mà
          không instance nào phải hỏi DB xin số.
        </p>
      </>,
      'snowflake:@reset,@compose',
      [log.ok(`api-3: id=${sfId(T0 + 1, 3, 0)}`), log.os('btree: rightmost leaf split')],
      (s) => {
        s.clock = T0 + 1;
        s.apis[2].active = true;
        s.apis[2].line = line(3, T0 + 1, 0);
        s.wire = { from: 2, label: 'INSERT', tone: 'app' };
        s.bits = sfBits(T0 + 1, 3, 0);
        issue(s, 'api-3', String(sfId(T0 + 1, 3, 0)), 'w3 s0');
        insertKey(s, kk(T0 + 1, 3, 0));
      },
    );
    if (burst) {
      step(
        '5 000 request dồn vào api-1 trong 1 ms',
        <>
          <p>
            Flash sale: load balancer dồn 5 000 request vào api-1 trong mili-giây T+2. Mỗi lần gọi, <code>seq</code> tăng 1. Tới id thứ 4
            096, <code>seq = 4095</code>: 12 bit đã đầy (<code>111111111111</code>).
          </p>
        </>,
        'snowflake:@same,@compose',
        log.os(`api-1: ms=…${String(T0 + 2 - Number(EPOCH)).slice(-3)} seq 0 → 4095`),
        (s) => {
          s.clock = T0 + 2;
          s.apis[0].active = true;
          s.apis[0].line = line(1, T0 + 2, 4095);
          s.wire = { from: 0, label: '5000/ms', tone: 'danger' };
          s.bits = sfBits(T0 + 2, 1, 4095);
          issue(s, 'api-1', String(sfId(T0 + 2, 1, 0)), 'w1 s0');
          issue(s, 'api-1', String(sfId(T0 + 2, 1, 4095)), 'w1 s4095');
          insertKey(s, kk(T0 + 2, 1, 0));
          insertKey(s, kk(T0 + 2, 1, 4095));
        },
      );
      step(
        'Hết sequence: chờ sang mili-giây sau',
        <>
          <p>
            Request thứ 4 097 làm <code>seq</code> quay về 0. Nếu dùng luôn sẽ trùng với id đầu tiên của ms này, nên code <b>đứng chờ</b> tới
            khi đồng hồ sang ms T+3 rồi mới cấp. 904 request còn lại được cấp ở ms T+3 với seq 0–903.
          </p>
          <p>
            Trần cứng: <b>4 096 id/ms/worker</b> ≈ 4,1 triệu id/giây. Hầu như không ai chạm tới trần này trên một instance; nếu chạm, độ trễ
            tăng tối đa 1 ms chứ không lỗi. Muốn hơn thì thêm worker hoặc dành nhiều bit hơn cho sequence.
          </p>
        </>,
        'snowflake:@overflow,@compose',
        [log.warn('api-1: sequence exhausted in this ms, waiting for next ms'), log.ok(`api-1: id=${sfId(T0 + 3, 1, 0)}`)],
        (s) => {
          s.clock = T0 + 3;
          s.apis[0].active = true;
          s.apis[0].line = line(1, T0 + 3, 903);
          s.apis[0].tone = 'kernel';
          s.wire = { from: 0, label: 'INSERT', tone: 'app' };
          s.bits = sfBits(T0 + 3, 1, 0);
          issue(s, 'api-1', String(sfId(T0 + 3, 1, 0)), 'chờ 1 ms');
          insertKey(s, kk(T0 + 3, 1, 0));
          s.alert = { tone: 'kernel', text: 'seq 4095 → 0 trong cùng ms: chờ ms kế tiếp, không cấp trùng' };
        },
      );
    } else {
      step(
        'Tải thấp: seq gần như luôn bằng 0',
        <>
          <p>
            Mỗi instance chỉ vài request mỗi giây, nên gần như mọi id đều rơi vào một ms mới: <code>seq = 0</code>, 12 bit cuối toàn 0. Mọi
            id của api-1 đều chia hết cho 4 096.
          </p>
          <p>
            Bẫy: chia shard bằng <code>id % 4</code> thì <b>mọi đơn đều về shard 0</b>. Đây là lỗi thật trong các hệ dùng Snowflake. Sửa:
            shard theo <code>hash(id)</code>, hoặc bắt đầu seq của mỗi ms bằng một số ngẫu nhiên nhỏ.
          </p>
        </>,
        'snowflake:@reset,@compose',
        [log.os('api-1: 6 ids, seq=0 cả 6'), log.warn('shard = id % 4 → shard 0: 6/6')],
        (s) => {
          s.clock = T0 + 7;
          s.apis[0].active = true;
          s.apis[0].line = line(1, T0 + 7, 0);
          s.wire = { from: 0, label: 'INSERT', tone: 'app' };
          for (const d of [2, 7]) {
            issue(s, 'api-1', String(sfId(T0 + d, 1, 0)), '%4 = 0');
            insertKey(s, kk(T0 + d, 1, 0));
          }
          s.bits = sfBits(T0 + 7, 1, 0);
          s.alert = { tone: 'danger', text: '12 bit cuối = 0 → id % 4 luôn 0 → một shard gánh hết' };
        },
      );
    }
    if (clockBack) {
      const last = T0 + 7;
      step(
        'NTP lùi đồng hồ 5 ms',
        <>
          <p>
            api-1 vừa cấp id ở ms T+7. Đồng hồ hệ thống bị NTP <b>step lùi 5 ms</b>, nên lần gọi tiếp theo đọc được <code>now</code> = T+2,{' '}
            <b>nhỏ hơn</b> <code>lastMs</code>.
          </p>
          <p>
            Bộ sinh ngây thơ (không kiểm tra) sẽ coi T+2 là ms mới, đặt <code>seq = 0</code> và ghép ra <b>{String(sfId(T0 + 2, 1, 0))}</b>:
            đúng y id api-1 đã cấp ở T+2. INSERT nổ <code>duplicate key</code>, hoặc tệ hơn, nếu id dùng cho event thì hai event khác nhau
            mang cùng id.
          </p>
        </>,
        'snowflake:@now,@back',
        [log.warn('chronyd: System clock was stepped by -0.005 seconds'), log.warn(`api-1: now=T+2 < lastMs=T+7`)],
        (s) => {
          s.clock = last - 5;
          s.apis[0].active = true;
          s.apis[0].tone = 'danger';
          s.apis[0].line = `now=T+2 < last=T+7`;
          s.bits = sfBits(T0 + 2, 1, 0);
          s.alert = { tone: 'danger', text: `bản ngây thơ sẽ cấp ${sfId(T0 + 2, 1, 0)} = id đã cấp ở T+2 → TRÙNG` };
        },
      );
      step(
        'Chờ 5 ms rồi mới cấp tiếp',
        <>
          <p>
            Code phát hiện <code>now &lt; lastMs</code>. Lùi 5 ms ≤ ngưỡng 10 ms nên nó <b>đứng chờ</b> tới khi đồng hồ vượt T+7, rồi cấp id
            ở ms T+8 với seq 0. Request này chậm thêm ~6 ms, nhưng không có id trùng.
          </p>
          <p>
            Lùi nhiều hơn ngưỡng (ví dụ 2 giây sau khi máy ảo resume) thì <b>từ chối</b>: trả lỗi, health check báo hỏng, load balancer rút
            instance ra cho tới khi đồng hồ ổn. Phòng từ gốc: cấu hình chrony chỉ <i>slew</i> (chỉnh dần) sau khi khởi động, không{' '}
            <i>step</i>; hoặc tính thời gian từ đồng hồ monotonic cộng mốc đọc lúc khởi động.
          </p>
        </>,
        'snowflake:@back,@refuse,@waitback',
        [log.warn('api-1: clock moved back 5ms, waiting'), log.ok(`api-1: id=${sfId(T0 + 8, 1, 0)}`)],
        (s) => {
          s.clock = T0 + 8;
          s.apis[0].active = true;
          s.apis[0].tone = 'kernel';
          s.apis[0].line = line(1, T0 + 8, 0);
          s.wire = { from: 0, label: 'INSERT', tone: 'app' };
          s.bits = sfBits(T0 + 8, 1, 0);
          issue(s, 'api-1', String(sfId(T0 + 8, 1, 0)), 'chờ 6 ms');
          insertKey(s, kk(T0 + 8, 1, 0));
        },
      );
    } else {
      step(
        'Nếu đồng hồ chạy lùi?',
        <>
          <p>
            Snowflake dựa vào giả định "đồng hồ chỉ đi tới". NTP có thể <b>step</b> giờ lùi lại (sau khi máy ảo resume, khi lệch quá lớn),
            và khi đó cùng (ms, worker, seq) có thể được ghép lại lần thứ hai: <b>trùng id</b>.
          </p>
          <p>
            Vì vậy code luôn so <code>now</code> với <code>lastMs</code>: lùi ít thì chờ, lùi nhiều thì từ chối. Nhưng nếu instance{' '}
            <i>khởi động lại</i> trong lúc đồng hồ đang lùi thì <code>lastMs</code> mất theo; một số hệ lưu mốc cuối vào lease để chặn cả
            trường hợp đó.
          </p>
          <p className="muted">Bật "Đồng hồ lùi 5 ms" ở Inputs để xem tình huống này từng bước.</p>
        </>,
        'snowflake:@back,@refuse,@waitback',
        log.os('clock check: now >= lastMs'),
      );
    }
    step(
      'Hai pod cùng một worker id',
      <>
        <p>
          Deployment scale từ 3 lên 4 pod, cả hai pod mới đọc cùng <code>WORKER_ID=3</code> từ ConfigMap. Hai bộ sinh giống hệt nhau: cùng
          ms, cùng worker, cùng seq 0 → <b>cùng id</b>. Không mutex nào cứu được, vì mutex chỉ có tác dụng trong một process.
        </p>
        <p>
          Sửa tận gốc: worker id phải được <b>cấp phát độc quyền</b> (lease có TTL, gia hạn định kỳ; mất lease thì ngừng sinh id) chứ không
          phải cấu hình tĩnh. Ràng buộc <code>PRIMARY KEY</code> vẫn là lưới an toàn cuối cùng.
        </p>
      </>,
      'snowflake:@state',
      [log.warn('api-3 và api-4: WORKER_ID=3'), log.warn(`ERROR: duplicate key value violates unique constraint "orders_s_pkey"`)],
      (s) => {
        s.apis[0].tone = 'app';
        s.apis[2].active = true;
        s.apis[2].tone = 'danger';
        s.apis[2].sub = 'worker = 3 (api-3 và api-4)';
        s.apis[2].line = line(3, T0 + 9, 0);
        s.bits = sfBits(T0 + 9, 3, 0);
        s.alert = { tone: 'danger', text: `api-3 và api-4 cùng ghép ${sfId(T0 + 9, 3, 0)} → duplicate key` };
      },
    );
    const big = sfId(T0 + 9, 2, 1);
    const rounded = BigInt(Number(big));
    step(
      'Gửi id cho JavaScript: phải là chuỗi',
      <>
        <p>
          Kiểu <code>number</code> của JavaScript là double, chỉ biểu diễn chính xác số nguyên tới 2<sup>53</sup> ≈ 9 × 10<sup>15</sup>. Id
          này là {big.toString().length} chữ số, lớn hơn nhiều. <code>JSON.parse</code> ở trình duyệt đọc <code>{String(big)}</code> thành{' '}
          <b>{String(rounded)}</b>: lệch {String(rounded - big)}, và id liền kề có thể bị làm tròn về cùng một số.
        </p>
        <p>
          Cách làm chuẩn (như Twitter có <code>id_str</code>): API trả id dạng <b>chuỗi</b>. Jackson dùng <code>@JsonSerialize(using =
          ToStringSerializer.class)</code>, System.Text.Json dùng <code>JsonNumberHandling.WriteAsString</code>, Go dùng tag{' '}
          <code>json:",string"</code>. UUID không có vấn đề này vì vốn là chuỗi.
        </p>
      </>,
      'snowflake:@compose',
      log.warn(`JSON.parse('{"id":${big}}').id === ${rounded}`),
      (s) => {
        s.apis[2].tone = 'app';
        s.apis[2].sub = 'worker = 3';
        s.apis[1].active = true;
        s.apis[1].line = line(2, T0 + 9, 1);
        s.bits = sfBits(T0 + 9, 2, 1);
        issue(s, 'api-2', String(big), 'JSON → chuỗi');
        insertKey(s, kk(T0 + 9, 2, 1));
        s.alert = { tone: 'danger', text: `JS number: ${big} → ${rounded}` };
      },
    );
    step(
      'Giải mã id: lộ thời điểm và số máy',
      <>
        <p>
          <code>id &gt;&gt; 22</code> cộng epoch là thời điểm tạo; 10 bit giữa là worker. Rất tiện khi điều tra sự cố ("đơn này sinh lúc
          nào, ở instance nào") và cho phép phân trang theo thời gian mà không cần index <code>created_at</code>.
        </p>
        <p>
          Cùng lý do, người ngoài cũng giải mã được: họ biết thời điểm tạo, số worker đang chạy, và nhìn seq còn ước được lưu lượng trong
          những ms bận. Không lộ tổng số đơn như sequence, nhưng không "mù" như UUIDv4.
        </p>
      </>,
      'schema.sql:23',
      log.os(`to_timestamp(...) → ${new Date(T0 + 9).toISOString()}`),
      (s) => {
        s.alert = { tone: 'dns', text: `id >> 22 = ${T0 + 9 - Number(EPOCH)} ms → ${new Date(T0 + 9).toISOString().slice(0, 23)}, worker 2` };
      },
    );
  }

  /* ---------- Kết ---------- */
  const st = r.state.stats;
  step(
    'So sánh bốn cách',
    <>
      <p>
        Kết quả lần chạy này ({NAME[strategy]}): <b>{st.ins}</b> lần chèn, <b>{st.splits}</b> page split, <b>{st.fpi}</b> trang ghi
        full-page image, WAL ≈ <b>{Math.round(st.wal)} KB</b>, mật độ lá {density(r.state)}%.
      </p>
      <p>
        Bảng trên tóm tắt đánh đổi. Không có cách thắng tuyệt đối: sequence đơn giản nhất nếu chỉ có một primary; UUIDv7 là mặc định tốt khi
        cần sinh ở app mà không muốn quản lý worker id; Snowflake khi cần 8 byte, sinh ở app và tải rất cao; UUIDv4 làm mã công khai không
        lộ gì.
      </p>
    </>,
    'schema.sql:3,17,18,22',
    log.ok(`inserts=${st.ins} splits=${st.splits} fpi=${st.fpi} wal≈${Math.round(st.wal)}KB`),
    (s) => {
      s.compare = true;
      s.bits = null;
    },
  );
  step(
    'Tổng kết',
    <>
      <p>
        ID tốt phải trả lời 4 câu: ai đảm bảo không trùng (DB, worker id, hay xác suất)? Nó có tăng theo thời gian để index chèn ở mép phải
        không? Nó tốn mấy byte nhân với mọi khoá ngoại? Nó lộ gì ra ngoài?
      </p>
      <p>
        Thử đổi Inputs: <b>chiến lược</b> UUIDv4 để thấy page split rải khắp cây và FPI tăng theo số INSERT; Snowflake với <b>tốc độ 5 000
        id/ms</b> để thấy sequence cạn và phải chờ ms sau; bật <b>đồng hồ lùi 5 ms</b> với Snowflake để thấy vì sao phải kiểm tra{' '}
        <code>now &lt; lastMs</code>, rồi so với UUIDv7 và sequence.
      </p>
    </>,
    strategy === 'snowflake' ? 'snowflake:@back,@compose' : strategy === 'seq' ? 'schema.sql:7' : 'ids:@gen',
    log.ok('done'),
    (s) => {
      s.compare = true;
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const API_Y = [46, 112, 178];

function fieldsOf(b: Bits): { from: number; to: number; label: string; tone: Tone }[] {
  if (b.kind === 'sf')
    return [
      { from: 0, to: 1, label: 'dấu', tone: 'muted' },
      { from: 1, to: 42, label: '41 bit: mili-giây kể từ epoch 2024-01-01', tone: 'app' },
      { from: 42, to: 52, label: '10 bit worker', tone: 'net' },
      { from: 52, to: 64, label: '12 bit sequence', tone: 'kernel' },
    ];
  if (b.kind === 'int') {
    const used = Math.max(1, b.text.replace(/^0+/, '').length);
    return [
      { from: 0, to: 64 - used, label: `${64 - used} bit cao: toàn 0`, tone: 'muted' },
      { from: 64 - used, to: 64, label: `${used} bit đang dùng`, tone: 'app' },
    ];
  }
  if (b.kind === 'u4')
    return [
      { from: 0, to: 12, label: '48 bit ngẫu nhiên', tone: 'hw' },
      { from: 12, to: 13, label: 'ver', tone: 'dns' },
      { from: 13, to: 16, label: 'rand', tone: 'hw' },
      { from: 16, to: 17, label: 'var', tone: 'dns' },
      { from: 17, to: 32, label: '62 bit ngẫu nhiên', tone: 'hw' },
    ];
  return [
    { from: 0, to: 12, label: '48 bit unix_ts_ms', tone: 'app' },
    { from: 12, to: 13, label: 'ver', tone: 'dns' },
    { from: 13, to: 16, label: 'rand_a', tone: 'kernel' },
    { from: 16, to: 17, label: 'var', tone: 'dns' },
    { from: 17, to: 32, label: '62 bit rand_b', tone: 'hw' },
  ];
}

function BitsView({ b }: { b: Bits }) {
  const hexMode = b.kind === 'u4' || b.kind === 'u7';
  const n = hexMode ? 32 : 64;
  const cw = hexMode ? 27 : 14;
  const gap = (i: number) => (hexMode ? [8, 12, 16, 20].filter((g) => i >= g).length * 6 : 0);
  const x0 = hexMode ? 24 : 32;
  const cx = (i: number) => x0 + i * cw + gap(i);
  const fields = fieldsOf(b);
  const toneAt = (i: number) => fields.find((f) => i >= f.from && i < f.to)?.tone ?? 'muted';
  return (
    <g>
      <Label x={20} y={258} size={13} weight={600}>
        {hexMode ? 'ID vừa sinh: 32 chữ số hex = 128 bit' : 'ID vừa sinh: 64 bit'}
      </Label>
      {Array.from({ length: n }).map((_, i) => {
        const ch = b.text[i];
        const t = toneAt(i);
        const on = hexMode ? true : ch === '1';
        return (
          <g key={i} className={`tone-${t}`}>
            <rect
              x={cx(i) + 1}
              y={266}
              width={cw - 2}
              height={24}
              rx={3}
              style={{ fill: on ? 'var(--tone-bg)' : 'transparent', stroke: 'var(--tone)', strokeWidth: on && !hexMode ? 1.6 : 0.8 }}
            />
            <text x={cx(i) + cw / 2} y={283} textAnchor="middle" fontSize={hexMode ? 14 : 10} className="mono" style={{ fill: 'var(--tone)' }}>
              {ch}
            </text>
          </g>
        );
      })}
      {fields.map((f) => {
        const a = cx(f.from) + 1;
        const z = cx(f.to - 1) + cw - 1;
        return (
          <g key={f.from} className={`tone-${f.tone}`}>
            <path d={`M${a},294 L${a},299 L${z},299 L${z},294`} style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 1.4 }} />
            <text x={(a + z) / 2} y={313} textAnchor="middle" fontSize={12} style={{ fill: 'var(--tone)' }}>
              {f.label}
            </text>
          </g>
        );
      })}
      <text x={20} y={334} fontSize={11.5} className="mono" style={{ fill: 'var(--muted)' }}>
        {b.decode}
      </text>
    </g>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const strategy = String(inputs.strategy ?? 'snowflake') as Strategy;
  const n = s.leaves.length;
  const lw = Math.min(70, (912 - (n - 1) * 6) / n);
  const lx = (i: number) => 24 + i * (lw + 6);
  const sw = (lw - 10) / CAP;
  let lastLeaf = -1;
  s.leaves.forEach((l, i) => {
    if (s.last != null && l.keys.includes(s.last)) lastLeaf = i;
  });
  const dbTitle = strategy === 'seq' ? 'PostgreSQL primary' : 'PostgreSQL';

  return (
    <Stage label="Mô phỏng sinh ID phân tán">
      <Label x={20} y={28} size={17} weight={700}>
        {NAME[NAME[strategy] ? strategy : 'snowflake']}
      </Label>
      <Label x={940} y={28} size={13} anchor="end" mono tone="muted">
        đồng hồ {iso(s.clock)} UTC
      </Label>

      {s.apis.map((a, i) => (
        <Box key={i} x={20} y={API_Y[i]} w={250} h={60} title={`api-${i + 1}`} sub={a.sub} tone={a.tone} active={a.active}>
          <text x={12} y={54} fontSize={11} className="mono" style={{ fill: 'var(--tone)' }}>
            {a.line}
          </text>
        </Box>
      ))}

      {!s.compare && (
        <>
          {API_Y.map((y, i) => (
            <Wire
              key={i}
              from={[272, y + 30]}
              to={[328, 142]}
              tone={s.wire?.from === i ? s.wire.tone : 'muted'}
              active={s.wire?.from === i}
              arrow={s.wire?.from === i ? (s.wire.back ? 'start' : 'end') : 'none'}
              dashed={s.wire?.from !== i}
            />
          ))}
          {s.wire && (
            <Pill x={300} y={API_Y[s.wire.from] + (s.wire.from === 2 ? 4 : 32)} text={s.wire.label} tone={s.wire.tone} anchor="middle" />
          )}
          <Box x={330} y={46} w={240} h={192} title={dbTitle} sub={s.db.sub} tone={s.db.tone}>
            {s.db.rows.map((row, i) => (
              <text key={i} x={14} y={66 + i * 26} fontSize={12} className="mono">
                {row}
              </text>
            ))}
          </Box>
          <Html x={590} y={44} w={350} h={196}>
            <MiniTable
              title="ID đã cấp (mới nhất ở dưới)"
              tone="app"
              head={['từ', 'id', '']}
              rows={s.issued.map((x) => [x.who, x.id, x.note])}
              highlight={s.hl >= 0 ? [s.hl] : []}
              empty="(chưa có)"
            />
          </Html>
        </>
      )}

      {s.compare && (
        <Html x={290} y={40} w={650} h={300}>
          <MiniTable
            title="Bốn cách sinh ID"
            tone="dns"
            head={['cách', 'cỡ', 'phối hợp', 'thứ tự', 'index', 'lộ ra']}
            rows={[
              ['sequence', '8 B', 'mỗi INSERT qua 1 DB', 'cấp số', 'mép phải', 'số đơn/ngày'],
              ['UUIDv4', '16 B', 'không', 'không', 'rải, split 50/50', 'không'],
              ['UUIDv7', '16 B', 'không', 'theo ms', 'mép phải', 'thời điểm tạo'],
              ['Snowflake', '8 B', 'cấp worker id', 'theo ms', 'mép phải', 'thời điểm, worker'],
            ]}
            highlight={[['seq', 'uuid4', 'uuid7', 'snowflake'].indexOf(strategy)]}
          />
        </Html>
      )}

      {s.bits && <BitsView b={s.bits} />}

      {s.alert && <Pill x={480} y={346} text={s.alert.text} tone={s.alert.tone} anchor="middle" />}

      <Label x={20} y={390} size={13} weight={600}>
        Trang lá B+ tree của khoá chính (mỗi ô = 1 khoá, trang thật 8 KB chứa ~300 khoá)
      </Label>
      {s.leaves.map((l, i) => (
        <g key={i} className={`tone-${l.split ? 'danger' : l.touched ? 'kernel' : 'muted'}`}>
          <rect
            x={lx(i)}
            y={400}
            width={lw}
            height={46}
            rx={5}
            style={{ fill: 'var(--panel-2)', stroke: 'var(--tone)', strokeWidth: l.split ? 2.4 : 1.3 }}
          />
          {Array.from({ length: CAP }).map((_, j) => {
            const k = l.keys[j];
            const isLast = k !== undefined && k === s.last;
            return (
              <rect
                key={j}
                x={lx(i) + 5 + j * sw + 1}
                y={410}
                width={sw - 2}
                height={26}
                rx={2}
                className={`tone-${isLast ? 'ok' : 'app'}`}
                style={{
                  fill: k === undefined ? 'transparent' : isLast ? 'var(--tone)' : 'var(--tone-bg)',
                  stroke: k === undefined ? 'var(--line-2)' : 'var(--tone)',
                  strokeWidth: 1,
                }}
              />
            );
          })}
          {l.touched && <circle cx={lx(i) + lw - 4} cy={404} r={3.5} style={{ fill: 'var(--c-danger)' }} />}
        </g>
      ))}
      <Mover x={lastLeaf >= 0 ? lx(lastLeaf) + lw / 2 : 480} y={0} visible={lastLeaf >= 0}>
        <path d="M0,450 L-7,462 L7,462 Z" style={{ fill: 'var(--c-ok)' }} />
      </Mover>

      <Label x={20} y={492} size={14}>
        {`chèn ${s.stats.ins} · page split ${s.stats.splits} · trang ghi full-page image ${s.stats.fpi} · WAL ≈ ${Math.round(s.stats.wal)} KB · mật độ lá ${density(s)}% · ${n} trang`}
      </Label>
      <Label x={20} y={516} size={12} tone="muted">
        ● đỏ: trang đã ghi nguyên 8 KB vào WAL sau checkpoint · ▲ khoá vừa chèn · viền đỏ: vừa page split
      </Label>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần nghĩ về cách sinh ID?</h2>
      <p>
        Với một server và một database, <code>bigserial</code> là đủ và không ai nghĩ thêm. Vấn đề đến khi hệ thống lớn lên: nhiều instance
        cần biết id <i>trước</i> khi ghi (để gắn vào event, khoá idempotency), dữ liệu bị chia shard hoặc chạy nhiều region, bảng có hàng tỉ
        dòng nên kiểu chèn vào index ảnh hưởng thẳng tới throughput ghi, và id lọt ra ngoài qua URL, JSON, log. Đổi chiến lược id của một bảng
        lớn sau này rất tốn kém (mọi khoá ngoại phải đổi theo), nên đáng chọn đúng từ đầu.
      </p>

      <h2>Cách hoạt động</h2>
      <ul>
        <li>
          <b>Sequence/identity</b>: một bộ đếm trong DB. <code>nextval()</code> không theo transaction (rollback để lại khoảng trống), ghi WAL
          trước 32 giá trị một lần (crash làm nhảy cóc). Duy nhất vì chỉ có một chỗ cấp.
        </li>
        <li>
          <b>UUIDv4</b>: 122 bit ngẫu nhiên từ RNG của OS. Duy nhất theo xác suất. Không chứa thời gian.
        </li>
        <li>
          <b>UUIDv7</b> (RFC 9562): 48 bit Unix ms ở đầu, 74 bit còn lại ngẫu nhiên (12 bit rand_a thường dùng làm bộ đếm/phần lẻ ms để
          giữ thứ tự trong process). Duy nhất theo xác suất, tăng dần theo thời gian.
        </li>
        <li>
          <b>Snowflake</b>: <code>ms &lt;&lt; 22 | worker &lt;&lt; 12 | seq</code> trong 63 bit. Duy nhất <i>một cách chắc chắn</i>, với
          điều kiện worker id không trùng và đồng hồ không chạy lùi.
        </li>
      </ul>

      <h2>So sánh</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Sequence</th>
            <th>UUIDv4</th>
            <th>UUIDv7</th>
            <th>Snowflake</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Kích thước</td>
            <td>8 B</td>
            <td>16 B</td>
            <td>16 B</td>
            <td>8 B</td>
          </tr>
          <tr>
            <td>Cần phối hợp</td>
            <td>mọi INSERT qua 1 DB</td>
            <td>không</td>
            <td>không</td>
            <td>cấp worker id lúc khởi động</td>
          </tr>
          <tr>
            <td>Biết id trước khi ghi</td>
            <td>có, gọi nextval trước (vẫn cần DB)</td>
            <td>có</td>
            <td>có</td>
            <td>có</td>
          </tr>
          <tr>
            <td>Chèn vào index</td>
            <td>mép phải</td>
            <td>ngẫu nhiên, mật độ ~69%</td>
            <td>mép phải</td>
            <td>mép phải</td>
          </tr>
          <tr>
            <td>Phụ thuộc đồng hồ</td>
            <td>không</td>
            <td>không</td>
            <td>chỉ ảnh hưởng thứ tự</td>
            <td>lùi giờ có thể gây trùng</td>
          </tr>
          <tr>
            <td>Lộ thông tin</td>
            <td>số lượng, dễ đoán</td>
            <td>không</td>
            <td>thời điểm tạo</td>
            <td>thời điểm, worker</td>
          </tr>
          <tr>
            <td>An toàn với JS number</td>
            <td>có (tới 2^53)</td>
            <td>chuỗi</td>
            <td>chuỗi</td>
            <td>không, phải gửi chuỗi</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp & hiểu nhầm</h2>
      <ul>
        <li>
          <b>"ID tăng dần = thứ tự commit"</b>. Sai với mọi chiến lược. Poller đọc <code>WHERE id &gt; :last</code> sẽ bỏ sót transaction
          commit muộn. Dùng CDC theo vị trí WAL hoặc outbox với cờ chưa xử lý; một khoảng chồng lấn thời gian cố định không bảo đảm đủ nếu
          transaction có thể kéo dài hơn khoảng đó. Nếu dùng polling chồng lấn, cần chặn tuổi transaction, dedup và đối soát.
        </li>
        <li>
          <b>Dùng id làm số hoá đơn liên tục</b>: sequence luôn có lỗ (rollback, crash, cache). Cần dãy liền thì bảng đếm riêng, khoá dòng.
        </li>
        <li>
          <b>Lưu UUID kiểu text</b>: 37 byte thay vì 16, so sánh theo collation, index to gấp đôi.
        </li>
        <li>
          <b>Snowflake id gửi cho trình duyệt dạng number</b>: bị làm tròn sau 2<sup>53</sup>, hai đơn khác nhau có thể hiện cùng id.
        </li>
        <li>
          <b>Worker id từ biến môi trường cố định</b>: scale deployment có thể làm hai pod cùng số. Dùng bộ cấp worker id và quản lý vòng đời;
          nếu dùng lease có TTL thì generator phải dừng khi mất lease và không được tái sử dụng cùng worker trong cùng khoảng ms/sequence.
          Một worker pause qua TTL rồi chạy tiếp vẫn có thể sinh ID trùng; lease tự nó chưa giải quyết được.
        </li>
        <li>
          <b>Shard theo <code>id % N</code> với Snowflake</b>: tải thấp thì 12 bit cuối toàn 0, mọi bản ghi về một shard. Shard theo hash.
        </li>
        <li>
          <b>Nghĩ UUIDv4 tuyệt đối không trùng</b>: xác suất cực nhỏ với RNG tốt nhưng không bằng 0. Vẫn đặt PRIMARY KEY/UNIQUE và xử lý
          collision; trong phần lớn workload, chi phí index đáng quan tâm hơn xác suất ngẫu nhiên này.
        </li>
        <li>
          <b>Nghĩ ID khó đoán thay được kiểm tra quyền</b>: không. ID dễ đoán chỉ làm lỗi phân quyền bị khai thác nhanh hơn.
        </li>
      </ul>

      <h2>Liên hệ thực tế: tự quan sát</h2>
      <pre>
        <code>{`-- So sánh index v4 và v7 trên PostgreSQL 18
CREATE TABLE t4 (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), v int);
CREATE TABLE t7 (id uuid PRIMARY KEY DEFAULT uuidv7(), v int);
CHECKPOINT;
SELECT pg_current_wal_lsn();               -- ghi lại
INSERT INTO t4 (v) SELECT g FROM generate_series(1, 1000000) g;
SELECT pg_current_wal_lsn();               -- pg_wal_lsn_diff(sau, trước)
-- lặp lại cho t7, rồi so:
SELECT pg_size_pretty(pg_relation_size('t4_pkey')), pg_size_pretty(pg_relation_size('t7_pkey'));
CREATE EXTENSION pgstattuple;
SELECT avg_leaf_density FROM pgstatindex('t4_pkey');   -- ~70%
SELECT avg_leaf_density FROM pgstatindex('t7_pkey');   -- ~90%

-- Đồng hồ trên Linux
chronyc tracking            # lệch giờ hiện tại
grep -i makestep /etc/chrony/chrony.conf   # cho phép step khi nào`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/btree">B+ tree</a> (vì sao chèn mép phải rẻ), <a href="#/lesson/indexing">Index</a>,{' '}
        <a href="#/lesson/sharding">Sharding</a> (shard key và phân bố), <a href="#/lesson/clocks-ordering">Đồng hồ & thứ tự sự kiện</a>{' '}
        (vì sao timestamp không cho thứ tự tuyệt đối), <a href="#/lesson/url-shortener">URL shortener</a> (biến id thành mã ngắn),{' '}
        <a href="#/lesson/serialization">Serialization</a> (số 64 bit trong JSON).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'id-generation',
  section: 'dist',
  order: 612,
  level: 'Middle',
  title: 'Sinh ID phân tán: auto-increment, UUID & Snowflake',
  short: 'Sinh ID',
  summary:
    'Nhiều server cùng tạo đơn cần ID không trùng: auto-increment nghẽn một điểm, UUIDv4 làm phân mảnh index, UUIDv7 và Snowflake sắp xếp được theo thời gian, cùng bẫy đồng hồ chạy lùi.',
  code: [
    { name: 'snowflake', lang: 'go', source: '', variants: SNOWFLAKE, caption: 'Bộ sinh Snowflake an toàn đa luồng, xử lý đồng hồ lùi' },
    { name: 'ids', lang: 'go', source: '', variants: UUIDS, caption: 'Sinh UUIDv4/v7 bằng thư viện và INSERT' },
    { name: 'schema.sql', lang: 'sql', source: SCHEMA, caption: 'PostgreSQL: sequence, uuid, bigint và cách đo' },
  ],
  inputs: [
    {
      key: 'strategy',
      label: 'Chiến lược',
      type: 'select',
      options: [
        { value: 'seq', label: 'Auto-increment (sequence của DB)' },
        { value: 'uuid4', label: 'UUIDv4 ngẫu nhiên' },
        { value: 'uuid7', label: 'UUIDv7 theo thời gian' },
        { value: 'snowflake', label: 'Snowflake 64 bit' },
      ],
    },
    {
      key: 'rate',
      label: 'Tốc độ tạo đơn',
      type: 'select',
      options: [
        { value: 'low', label: 'Thấp: vài id mỗi ms' },
        { value: 'burst', label: 'Dồn dập: 5 000 id/ms vào một instance' },
      ],
    },
    { key: 'clock', label: 'Đồng hồ lùi 5 ms (NTP step)', type: 'toggle' },
  ],
  defaults: { strategy: 'snowflake', rate: 'low', clock: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Thời gian / khoá trong index' },
    { tone: 'net', label: 'Worker id' },
    { tone: 'kernel', label: 'Sequence, bộ đếm' },
    { tone: 'hw', label: 'Bit ngẫu nhiên' },
    { tone: 'dns', label: 'Version / variant' },
    { tone: 'danger', label: 'Trùng, split, sự cố' },
  ],
};

export default lesson;
