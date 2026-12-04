import type { CSSProperties, ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Packet, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Code hiển thị ---------------- */

const CHUNK: CodeFile['variants'] = {
  go: {
    file: 'chunk.go',
    source: `// chunk.go: nén một series kiểu Gorilla (Facebook 2015); Prometheus dùng biến thể này
type XORChunk struct {
	bw                BitWriter
	n                 int
	tPrev, tDelta     int64
	vPrev             uint64
	leading, trailing int
	hasWindow         bool // đã có cửa sổ bit từ lần trước
}

func (c *XORChunk) Append(t int64, v float64) { «append»
	vb := math.Float64bits(v)
	switch c.n {
	case 0: // điểm đầu: ghi nguyên 64 bit thời gian + 64 bit giá trị «first»
		c.bw.WriteBits(uint64(t), 64) «first»
		c.bw.WriteBits(vb, 64) «first»
	case 1:
		c.tDelta = t - c.tPrev
		c.bw.WriteBits(uint64(c.tDelta), 14) // delta đầu tiên «first»
		c.writeValue(vb)
	default:
		delta := t - c.tPrev
		dod := delta - c.tDelta // scrape đều 10 s → dod = 0 «dod»
		switch { «dod»
		case dod == 0:
			c.bw.WriteBits(0b0, 1) // chỉ 1 bit «dod»
		case -63 <= dod && dod <= 64:
			c.bw.WriteBits(0b10, 2); c.bw.WriteBits(uint64(dod), 7) «dod»
		case -255 <= dod && dod <= 256:
			c.bw.WriteBits(0b110, 3); c.bw.WriteBits(uint64(dod), 9) «dod»
		default:
			c.bw.WriteBits(0b1111, 4); c.bw.WriteBits(uint64(dod), 32)
		}
		c.tDelta = delta
		c.writeValue(vb)
	}
	c.tPrev, c.vPrev = t, vb
	c.n++
}

func (c *XORChunk) writeValue(vb uint64) { «xor»
	x := vb ^ c.vPrev // giá trị không đổi → x = 0 «xor»
	if x == 0 {
		c.bw.WriteBits(0, 1) // chỉ 1 bit «xor»
		return
	}
	lead, trail := min(bits.LeadingZeros64(x), 31), bits.TrailingZeros64(x)
	c.bw.WriteBits(1, 1)
	if c.hasWindow && lead >= c.leading && trail >= c.trailing { // lọt cửa sổ cũ «xor»
		c.bw.WriteBits(0, 1)
		c.bw.WriteBits(x>>c.trailing, 64-c.leading-c.trailing) «xor»
		return
	}
	c.leading, c.trailing, c.hasWindow = lead, trail, true
	sig := 64 - lead - trail
	c.bw.WriteBits(1, 1); c.bw.WriteBits(uint64(lead), 5); c.bw.WriteBits(uint64(sig), 6) «xor»
	c.bw.WriteBits(x>>trail, sig) // chỉ ghi phần bit có nghĩa «xor»
}
`,
  },
  node: {
    file: 'chunk.ts',
    source: `// chunk.ts: nén một series kiểu Gorilla (Facebook 2015); Prometheus dùng biến thể này
export class XorChunk {
  private bw = new BitWriter(); // write(value: bigint, nbits) tự cắt về nbits
  private n = 0;
  private tPrev = 0;
  private tDelta = 0;
  private vPrev = 0n;
  private leading = 0;
  private trailing = 0;
  private hasWindow = false; // đã có cửa sổ bit từ lần trước

  append(t: number, v: number) { «append»
    const vb = f64bits(v); // new DataView(...).setFloat64 → getBigUint64
    if (this.n === 0) { «first»
      this.bw.write(BigInt(t), 64); // điểm đầu: 64 bit thời gian «first»
      this.bw.write(vb, 64);        // + 64 bit giá trị «first»
    } else if (this.n === 1) {
      this.tDelta = t - this.tPrev;
      this.bw.write(BigInt(this.tDelta), 14); // delta đầu tiên «first»
      this.writeValue(vb);
    } else {
      const delta = t - this.tPrev;
      const dod = delta - this.tDelta; // scrape đều 10 s → dod = 0 «dod»
      if (dod === 0) this.bw.write(0n, 1); // chỉ 1 bit «dod»
      else if (dod >= -63 && dod <= 64) { this.bw.write(0b10n, 2); this.bw.write(BigInt(dod), 7); } «dod»
      else if (dod >= -255 && dod <= 256) { this.bw.write(0b110n, 3); this.bw.write(BigInt(dod), 9); } «dod»
      else { this.bw.write(0b1111n, 4); this.bw.write(BigInt(dod), 32); }
      this.tDelta = delta;
      this.writeValue(vb);
    }
    this.tPrev = t;
    this.vPrev = vb;
    this.n++;
  }

  private writeValue(vb: bigint) { «xor»
    const x = vb ^ this.vPrev; // giá trị không đổi → x = 0 «xor»
    if (x === 0n) return this.bw.write(0n, 1); // chỉ 1 bit «xor»
    const lead = Math.min(clz64(x), 31), trail = ctz64(x);
    this.bw.write(1n, 1);
    if (this.hasWindow && lead >= this.leading && trail >= this.trailing) { // lọt cửa sổ cũ «xor»
      this.bw.write(0n, 1);
      return this.bw.write(x >> BigInt(this.trailing), 64 - this.leading - this.trailing); «xor»
    }
    this.leading = lead;
    this.trailing = trail;
    this.hasWindow = true;
    const sig = 64 - lead - trail;
    this.bw.write(1n, 1); this.bw.write(BigInt(lead), 5); this.bw.write(BigInt(sig), 6); «xor»
    this.bw.write(x >> BigInt(trail), sig); // chỉ ghi phần bit có nghĩa «xor»
  }
}
`,
  },
  java: {
    file: 'XorChunk.java',
    source: `// XorChunk.java: nén một series kiểu Gorilla (Facebook 2015); Prometheus dùng biến thể này
final class XorChunk {
  private final BitWriter bw = new BitWriter();
  private int n, leading, trailing;
  private long tPrev, tDelta, vPrev;
  private boolean hasWindow; // đã có cửa sổ bit từ lần trước

  void append(long t, double v) { «append»
    long vb = Double.doubleToRawLongBits(v);
    if (n == 0) { «first»
      bw.write(t, 64);  // điểm đầu: 64 bit thời gian «first»
      bw.write(vb, 64); // + 64 bit giá trị «first»
    } else if (n == 1) {
      tDelta = t - tPrev;
      bw.write(tDelta, 14); // delta đầu tiên «first»
      writeValue(vb);
    } else {
      long delta = t - tPrev;
      long dod = delta - tDelta; // scrape đều 10 s → dod = 0 «dod»
      if (dod == 0) bw.write(0b0, 1); // chỉ 1 bit «dod»
      else if (dod >= -63 && dod <= 64) { bw.write(0b10, 2); bw.write(dod, 7); } «dod»
      else if (dod >= -255 && dod <= 256) { bw.write(0b110, 3); bw.write(dod, 9); } «dod»
      else { bw.write(0b1111, 4); bw.write(dod, 32); }
      tDelta = delta;
      writeValue(vb);
    }
    tPrev = t;
    vPrev = vb;
    n++;
  }

  private void writeValue(long vb) { «xor»
    long x = vb ^ vPrev; // giá trị không đổi → x = 0 «xor»
    if (x == 0) { bw.write(0, 1); return; } // chỉ 1 bit «xor»
    int lead = Math.min(Long.numberOfLeadingZeros(x), 31), trail = Long.numberOfTrailingZeros(x);
    bw.write(1, 1);
    if (hasWindow && lead >= leading && trail >= trailing) { // lọt cửa sổ cũ «xor»
      bw.write(0, 1);
      bw.write(x >>> trailing, 64 - leading - trailing); «xor»
      return;
    }
    leading = lead;
    trailing = trail;
    hasWindow = true;
    int sig = 64 - lead - trail;
    bw.write(1, 1); bw.write(lead, 5); bw.write(sig, 6); «xor»
    bw.write(x >>> trail, sig); // chỉ ghi phần bit có nghĩa «xor»
  }
}
`,
  },
  csharp: {
    file: 'XorChunk.cs',
    source: `// XorChunk.cs: nén một series kiểu Gorilla (Facebook 2015); Prometheus dùng biến thể này
sealed class XorChunk
{
    readonly BitWriter _bw = new();
    int _n, _leading, _trailing;
    long _tPrev, _tDelta;
    ulong _vPrev;
    bool _hasWindow; // đã có cửa sổ bit từ lần trước

    public void Append(long t, double v) «append»
    {
        ulong vb = BitConverter.DoubleToUInt64Bits(v);
        if (_n == 0) «first»
        {
            _bw.Write((ulong)t, 64); // điểm đầu: 64 bit thời gian «first»
            _bw.Write(vb, 64);       // + 64 bit giá trị «first»
        }
        else if (_n == 1)
        {
            _tDelta = t - _tPrev;
            _bw.Write((ulong)_tDelta, 14); // delta đầu tiên «first»
            WriteValue(vb);
        }
        else
        {
            long delta = t - _tPrev;
            long dod = delta - _tDelta; // scrape đều 10 s → dod = 0 «dod»
            if (dod == 0) _bw.Write(0b0, 1); // chỉ 1 bit «dod»
            else if (dod is >= -63 and <= 64) { _bw.Write(0b10, 2); _bw.Write((ulong)dod, 7); } «dod»
            else if (dod is >= -255 and <= 256) { _bw.Write(0b110, 3); _bw.Write((ulong)dod, 9); } «dod»
            else { _bw.Write(0b1111, 4); _bw.Write((ulong)dod, 32); }
            _tDelta = delta;
            WriteValue(vb);
        }
        _tPrev = t; _vPrev = vb; _n++;
    }

    void WriteValue(ulong vb) «xor»
    {
        ulong x = vb ^ _vPrev; // giá trị không đổi → x = 0 «xor»
        if (x == 0) { _bw.Write(0, 1); return; } // chỉ 1 bit «xor»
        int lead = Math.Min(BitOperations.LeadingZeroCount(x), 31), trail = BitOperations.TrailingZeroCount(x);
        _bw.Write(1, 1);
        if (_hasWindow && lead >= _leading && trail >= _trailing) // lọt cửa sổ cũ «xor»
        {
            _bw.Write(0, 1); _bw.Write(x >> _trailing, 64 - _leading - _trailing); «xor»
            return;
        }
        _leading = lead; _trailing = trail; _hasWindow = true;
        int sig = 64 - lead - trail;
        _bw.Write(1, 1); _bw.Write((ulong)lead, 5); _bw.Write((ulong)sig, 6); «xor»
        _bw.Write(x >> trail, sig); // chỉ ghi phần bit có nghĩa «xor»
    }
}
`,
  },
  rust: {
    file: 'chunk.rs',
    source: `// chunk.rs: nén một series kiểu Gorilla (Facebook 2015); Prometheus dùng biến thể này
#[derive(Default)]
pub struct XorChunk {
    bw: BitWriter,
    n: usize,
    t_prev: i64,
    t_delta: i64,
    v_prev: u64,
    leading: u32,
    trailing: u32,
    has_window: bool, // đã có cửa sổ bit từ lần trước
}

impl XorChunk {
    pub fn append(&mut self, t: i64, v: f64) { «append»
        let vb = v.to_bits();
        match self.n {
            0 => { «first»
                self.bw.write(t as u64, 64); // điểm đầu: 64 bit thời gian «first»
                self.bw.write(vb, 64);       // + 64 bit giá trị «first»
            }
            1 => {
                self.t_delta = t - self.t_prev;
                self.bw.write(self.t_delta as u64, 14); // delta đầu tiên «first»
                self.write_value(vb);
            }
            _ => {
                let delta = t - self.t_prev;
                let dod = delta - self.t_delta; // scrape đều 10 s → dod = 0 «dod»
                match dod { «dod»
                    0 => self.bw.write(0b0, 1), // chỉ 1 bit «dod»
                    -63..=64 => { self.bw.write(0b10, 2); self.bw.write(dod as u64, 7); } «dod»
                    -255..=256 => { self.bw.write(0b110, 3); self.bw.write(dod as u64, 9); } «dod»
                    _ => { self.bw.write(0b1111, 4); self.bw.write(dod as u64, 32); }
                }
                self.t_delta = delta;
                self.write_value(vb);
            }
        }
        self.t_prev = t;
        self.v_prev = vb;
        self.n += 1;
    }

    fn write_value(&mut self, vb: u64) { «xor»
        let x = vb ^ self.v_prev; // giá trị không đổi → x = 0 «xor»
        if x == 0 { return self.bw.write(0, 1); } // chỉ 1 bit «xor»
        let (lead, trail) = (x.leading_zeros().min(31), x.trailing_zeros());
        self.bw.write(1, 1);
        if self.has_window && lead >= self.leading && trail >= self.trailing { // lọt cửa sổ cũ «xor»
            self.bw.write(0, 1);
            return self.bw.write(x >> self.trailing, 64 - self.leading - self.trailing); «xor»
        }
        (self.leading, self.trailing, self.has_window) = (lead, trail, true);
        let sig = 64 - lead - trail;
        self.bw.write(1, 1); self.bw.write(lead as u64, 5); self.bw.write(sig as u64, 6); «xor»
        self.bw.write(x >> trail, sig); // chỉ ghi phần bit có nghĩa «xor»
    }
}
`,
  },
};

const QUERY_TXT = `# 1) Một series = tên metric + bộ nhãn (định dạng exposition)
http_requests_total{service="cart",pod="cart-7",route="/checkout",status="500"} 1027

# 2) Dashboard: tỉ lệ lỗi theo route trong 30 ngày
sum by (route) (rate(http_requests_total{service="cart",status=~"5.."}[5m]))
  / sum by (route) (rate(http_requests_total{service="cart"}[5m]))

# 3) Recording rule: tính trước biểu thức nặng mỗi phút
- record: route:http_errors:ratio_rate5m
  expr: sum by (route) (rate(http_requests_total{status=~"5.."}[5m]))
        / sum by (route) (rate(http_requests_total[5m]))

# 4) Chặn nhãn cardinality cao ngay lúc scrape
metric_relabel_configs:
  - action: labeldrop
    regex: user_id|request_id|session_id
sample_limit: 50000      # target vượt quá → cả lần scrape bị từ chối

# 5) Truy vấn tìm kẻ gây bùng nổ series
topk(10, count by (__name__) ({__name__=~".+"}))
`;

const SRC: Record<string, string> = { 'query.txt': QUERY_TXT };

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

/* ---------------- Gorilla thật (để hiện số bit đúng) ---------------- */

const SAMPLES: [number, number][] = [
  [1000, 12.0],
  [1010, 12.0],
  [1020, 12.5],
  [1030, 12.5],
  [1041, 12.5],
  [1051, 13.0],
];

const f64bits = (v: number) => {
  const dv = new DataView(new ArrayBuffer(8));
  dv.setFloat64(0, v);
  return dv.getBigUint64(0);
};
const clz64 = (x: bigint) => (x === 0n ? 64 : 64 - x.toString(2).length);
const ctz64 = (x: bigint) => {
  let n = 0;
  while (n < 64 && ((x >> BigInt(n)) & 1n) === 0n) n++;
  return n;
};

interface EncRow {
  t: number;
  v: number;
  delta: string;
  dod: string;
  tBits: number;
  vBits: number;
  vNote: string;
}
function gorilla(samples: [number, number][]): EncRow[] {
  const out: EncRow[] = [];
  let tPrev = 0;
  let tDelta = 0;
  let vPrev = 0n;
  let lead0 = 0;
  let trail0 = 0;
  let has = false;
  samples.forEach(([t, v], n) => {
    const vb = f64bits(v);
    let tBits = 0;
    let delta = '';
    let dodS = '';
    const valueBits = (): [number, string] => {
      const x = vb ^ vPrev;
      if (x === 0n) return [1, 'XOR = 0'];
      const lead = Math.min(clz64(x), 31);
      const trail = ctz64(x);
      if (has && lead >= lead0 && trail >= trail0) return [2 + 64 - lead0 - trail0, 'cửa sổ cũ'];
      lead0 = lead;
      has = true;
      trail0 = trail;
      return [2 + 5 + 6 + (64 - lead - trail), `${64 - lead - trail} bit có nghĩa`];
    };
    let vBits = 64;
    let vNote = 'nguyên 64 bit';
    if (n === 0) {
      tBits = 64;
    } else if (n === 1) {
      tDelta = t - tPrev;
      delta = String(tDelta);
      tBits = 14;
      [vBits, vNote] = valueBits();
    } else {
      const d = t - tPrev;
      const dod = d - tDelta;
      delta = String(d);
      dodS = String(dod);
      tBits = dod === 0 ? 1 : dod >= -63 && dod <= 64 ? 9 : dod >= -255 && dod <= 256 ? 12 : 36;
      tDelta = d;
      [vBits, vNote] = valueBits();
    }
    out.push({ t, v, delta, dod: dodS, tBits, vBits, vNote });
    tPrev = t;
    vPrev = vb;
  });
  return out;
}
const ENC = gorilla(SAMPLES);
const ENC_BITS = ENC.reduce((a, r) => a + r.tBits + r.vBits, 0);

/* ---------------- Số liệu (tính thật) ---------------- */

const E = (() => {
  const series = 50_000 * 2_000; // 100 triệu
  const pps = series / 10; // 10 triệu điểm/s
  const rawBps = pps * 16;
  const zBps = pps * 1.3;
  const rawDayTB = (rawBps * 86400) / 1e12;
  const zDayTB = (zBps * 86400) / 1e12;
  const ramGB = (series * 2e3) / 1e9;
  const pts30 = (30 * 86400) / 10; // 259 200
  return { series, pps, rawBps, zBps, rawDayTB, zDayTB, ramGB, pts30 };
})();
const num = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

const EST_ROWS = [
  { what: 'Series', calc: '50 000 host × 2 000 series', val: '100 triệu series đang sống', so: 'Index nhãn và RAM head tính theo series, không theo điểm' },
  { what: 'Ghi', calc: '100 triệu ÷ 10 s', val: '10 triệu điểm/s', so: 'Không ghi từng điểm vào B-tree: gom theo series, ghi tuần tự' },
  { what: 'Byte thô', calc: '10 tr × 16 B (8 ts + 8 float)', val: `160 MB/s ≈ ${E.rawDayTB.toFixed(1)} TB/ngày`, so: 'Không nén thì 15 ngày đã ~207 TB' },
  { what: 'Nén', calc: '10 tr × ~1.3 B (Gorilla)', val: `13 MB/s ≈ ${E.zDayTB.toFixed(1)} TB/ngày`, so: 'Gấp ~12 lần ít hơn: 15 ngày ≈ 17 TB' },
  { what: 'RAM head', calc: '100 tr series × ~2 KB', val: `≈ ${E.ramGB} GB`, so: 'Không một máy nào: chia shard theo series' },
  { what: '30 ngày / series', calc: '30 × 86 400 ÷ 10', val: `${num(E.pts30)} điểm`, so: 'Panel 1 000 series = 259 triệu điểm: phải downsample' },
  { what: 'Bản 1 giờ', calc: '30 × 24', val: '720 điểm / series', so: '1 000 series = 720 nghìn điểm: dashboard vài chục ms' },
];

/* ---------------- Mô hình ---------------- */

type NodeK = 'agent' | 'dist' | 'index' | 'ingest' | 'compact' | 'blocks' | 'grafana' | 'query';
const NODES: NodeK[] = ['agent', 'dist', 'index', 'ingest', 'compact', 'blocks', 'grafana', 'query'];
const BW = 160;
const BH = 90;
const COLX = [15, 195];
const ROWY = [56, 158, 260, 362];
const POS: Record<NodeK, [number, number]> = {
  agent: [0, 0],
  dist: [1, 0],
  index: [0, 1],
  ingest: [1, 1],
  compact: [0, 2],
  blocks: [1, 2],
  grafana: [0, 3],
  query: [1, 3],
};
const rect = (k: NodeK) => {
  const [c, r] = POS[k];
  return { x: COLX[c], y: ROWY[r] };
};
const center = (k: NodeK): [number, number] => {
  const b = rect(k);
  return [b.x + BW / 2, b.y + 66];
};
const META: Record<NodeK, { title: string; sub: string; tone: Tone }> = {
  agent: { title: 'Host + agent', sub: '50 000 máy', tone: 'app' },
  dist: { title: 'Distributor', sub: 'hash(series) → shard', tone: 'net' },
  index: { title: 'Inverted index', sub: 'nhãn → series id', tone: 'dns' },
  ingest: { title: 'Ingester', sub: 'head RAM + WAL', tone: 'kernel' },
  compact: { title: 'Compactor', sub: 'gộp, downsample', tone: 'kernel' },
  blocks: { title: 'Block 2 giờ', sub: 'object storage', tone: 'hw' },
  grafana: { title: 'Dashboard', sub: 'Grafana', tone: 'app' },
  query: { title: 'Querier', sub: 'PromQL', tone: 'net' },
};
const EDGES: { a: NodeK; b: NodeK; from: [number, number]; to: [number, number]; tone: Tone }[] = [
  { a: 'agent', b: 'dist', from: [175, 101], to: [195, 101], tone: 'app' },
  { a: 'dist', b: 'ingest', from: [275, 146], to: [275, 158], tone: 'net' },
  { a: 'ingest', b: 'index', from: [195, 203], to: [175, 203], tone: 'dns' },
  { a: 'ingest', b: 'blocks', from: [275, 248], to: [275, 260], tone: 'kernel' },
  { a: 'blocks', b: 'compact', from: [195, 305], to: [175, 305], tone: 'kernel' },
  { a: 'blocks', b: 'query', from: [275, 350], to: [275, 362], tone: 'hw' },
  { a: 'query', b: 'grafana', from: [195, 407], to: [175, 407], tone: 'net' },
];

type Panel =
  | { k: 'none' }
  | { k: 'series' }
  | { k: 'pushpull' }
  | { k: 'shard'; stage: 1 | 2 }
  | { k: 'index' }
  | { k: 'head' }
  | { k: 'enc'; stage: 'ts' | 'val' | 'sum' }
  | { k: 'blocks'; stage: 1 | 2 | 3 }
  | { k: 'query'; stage: 1 | 2 }
  | { k: 'card'; stage: 1 | 2 }
  | { k: 'oom' };

interface Pk {
  key: string;
  at: NodeK;
  layers: PacketLayer[];
}
interface S {
  phase: number;
  view: 'req' | 'est' | 'arch';
  req: number;
  est: number;
  hl: NodeK[];
  subs: Partial<Record<NodeK, string>>;
  pkts: Pk[];
  panel: Panel;
  status: { text: string; tone: Tone };
}

const PHASES = ['Yêu cầu', 'Ước lượng', 'Mô hình', 'Ghi', 'Nén', 'Block', 'Truy vấn', 'Scale'];

function build(inputs: Record<string, unknown>) {
  const zip = String(inputs.enc ?? 'gorilla') !== 'raw';
  const hicard = inputs.card === true;
  const long = String(inputs.range ?? '30d') !== '1h';
  const bpp = zip ? (ENC_BITS / 8 / SAMPLES.length).toFixed(1) : '16';

  const r = recorder<S>({
    phase: 0,
    view: 'req',
    req: 0,
    est: 0,
    hl: [],
    subs: {},
    pkts: [],
    panel: { k: 'none' },
    status: { text: 'Đề bài: hệ thống metrics cho toàn bộ hạ tầng', tone: 'muted' },
  });
  const s = r.state;
  const st = (text: string, tone: Tone = 'muted') => {
    s.status = { text, tone };
  };
  const arch = (hl: NodeK[]) => {
    s.view = 'arch';
    s.hl = hl;
  };

  /* ================= 1. Yêu cầu ================= */
  r.step({
    title: 'Đề bài: metrics cho 50 000 máy',
    note: (
      <>
        <p>
          <i>"Thiết kế hệ thống metrics kiểu Prometheus/Datadog: 50 000 host, mỗi host ~2 000 series, lấy mẫu mỗi 10 giây; dashboard và cảnh báo phải
          nhanh; giữ dữ liệu 1 năm."</i>
        </p>
        <p>
          Đây là bài về <b>dữ liệu chuỗi thời gian</b>: ghi rất nhiều, gần như không sửa, đọc theo khoảng thời gian. Bạn đang xem với: {zip ? <b>có nén</b> : <b>không nén</b>},{' '}
          {hicard ? <b>có nhãn user_id</b> : <b>nhãn bình thường</b>}, truy vấn <b>{long ? '30 ngày' : '1 giờ'}</b>.
        </p>
      </>
    ),
    log: log.app('đề bài: 50k host × 2k series, 10 s'),
  });

  r.step(
    {
      title: 'Chức năng và phi chức năng',
      note: (
        <>
          <p>
            Chức năng: nhận điểm (series, thời gian, giá trị), truy vấn theo nhãn và khoảng thời gian, hàm tổng hợp (rate, sum by, quantile), cảnh báo.
            Ngoài phạm vi: log, trace, sự kiện từng request.
          </p>
          <p>
            Phi chức năng: <b>ghi không bao giờ chặn</b> app, dashboard &lt; 1 giây, cảnh báo trễ &lt; 1 phút, rẻ khi giữ lâu. Chấp nhận mất vài điểm
            khi sự cố: metrics là số liệu thống kê, không phải giao dịch tiền.
          </p>
        </>
      ),
      log: log.app('phi chức năng: ghi rẻ, đọc theo khoảng, giữ lâu'),
    },
    () => {
      s.req = 1;
      st('Ghi dồn dập, chỉ thêm, đọc theo khoảng thời gian: không phải bài của DB quan hệ', 'app');
    },
  );

  /* ================= 2. Ước lượng ================= */
  r.step(
    {
      title: 'Ước lượng: 10 triệu điểm mỗi giây',
      note: (
        <>
          <p>
            50 000 × 2 000 = <b>100 triệu series</b>. Mỗi series một điểm mỗi 10 s → <b>10 triệu điểm/s</b>. Mỗi điểm thô 16 byte (timestamp 8 + float64 8)
            → 160 MB/s ≈ {E.rawDayTB.toFixed(1)} TB/ngày.
          </p>
          <p>Một INSERT mỗi điểm vào PostgreSQL thì cần hàng trăm máy chỉ để chịu ghi, và chỉ mục B-tree sẽ phình gấp nhiều lần dữ liệu.</p>
        </>
      ),
      log: log.app('100M series, 10M điểm/s, 160 MB/s thô'),
    },
    () => {
      s.phase = 1;
      s.view = 'est';
      s.est = 3;
    },
  );

  r.step(
    {
      title: 'Ước lượng: nén và RAM',
      note: (
        <>
          <p>
            Nén Gorilla còn ~1.3 byte/điểm: 13 MB/s, <b>{E.zDayTB.toFixed(1)} TB/ngày</b>, gấp ~12 lần ít hơn. Đây là khác biệt giữa 17 TB và 207 TB cho 15
            ngày.
          </p>
          <p>
            Mỗi series đang sống tốn ~2 KB RAM (nhãn, index, chunk đang ghi) → ~{E.ramGB} GB. Không máy nào giữ hết: phải chia shard. Chi phí RAM tỉ lệ
            với <b>số series</b>, nên cardinality là con số phải canh chừng.
          </p>
        </>
      ),
      log: log.app(`nén → ${E.zDayTB.toFixed(1)} TB/ngày, RAM head ~${E.ramGB} GB`),
    },
    () => {
      s.est = 5;
    },
  );

  r.step(
    {
      title: 'Ước lượng: truy vấn 30 ngày',
      note: (
        <>
          <p>
            30 ngày một series = {num(E.pts30)} điểm. Một panel <code>sum by (route)</code> trên 1 000 series phải giải nén 259 triệu điểm: vài giây CPU
            mỗi lần refresh, nhân với hàng trăm người đang mở dashboard.
          </p>
          <p>Bản downsample 1 giờ chỉ có 720 điểm/series: 720 nghìn điểm cho cả panel. Màn hình rộng 1 500 pixel, nên vẽ nhiều hơn vài nghìn điểm cũng vô ích.</p>
        </>
      ),
      log: log.app('30d raw: 259M điểm; 1h rollup: 720k điểm'),
    },
    () => {
      s.est = 7;
    },
  );

  /* ================= 3. Mô hình ================= */
  r.step(
    {
      title: 'Kiến trúc tổng thể',
      note: (
        <>
          <p>
            Agent trên host → <b>distributor</b> (chia theo series) → <b>ingester</b> giữ dữ liệu mới trong RAM + WAL, cập nhật <b>inverted index</b> → mỗi 2
            giờ cắt <b>block</b> bất biến lên object storage → <b>compactor</b> gộp và downsample. <b>Querier</b> đọc cả head (mới) lẫn block (cũ).
          </p>
          <p>Đây là bố cục của Cortex, Mimir, Thanos, VictoriaMetrics; Prometheus đơn lẻ gộp tất cả vào một tiến trình.</p>
        </>
      ),
      log: log.app('agent → distributor → ingester → block → compactor; querier'),
    },
    () => {
      s.phase = 2;
      arch([...NODES]);
      st('Dữ liệu mới ở RAM, dữ liệu cũ thành block bất biến', 'app');
    },
  );

  r.step(
    {
      title: 'Series = tên + nhãn',
      note: (
        <>
          <p>
            Mỗi <b>bộ nhãn khác nhau</b> là một series riêng. <code>http_requests_total{'{'}service="cart", pod="cart-7", route="/checkout", status="500"{'}'}</code>{' '}
            là một series; đổi <code>status="200"</code> là series khác. Series được băm thành id, mọi điểm sau chỉ mang id + (t, v).
          </p>
          <p>Số series = tích số giá trị của các nhãn. Đó là lý do một nhãn tưởng vô hại có thể nhân số series lên hàng nghìn lần.</p>
        </>
      ),
      code: at('query.txt', '# 1)..1027'),
      log: log.app('series id 0x7a1c = hash(name + labels đã sắp xếp)'),
    },
    () => {
      arch(['agent']);
      s.panel = { k: 'series' };
      s.pkts = [{ key: 'pt', at: 'agent', layers: ['1027', '@t'] }];
      st('Bộ nhãn xác định series; số series = tích các nhãn', 'dns');
    },
  );

  /* ================= 4. Ghi ================= */
  r.step(
    {
      title: 'Pull hay push',
      note: (
        <>
          <p>
            <b>Pull</b> (Prometheus): server gọi <code>GET /metrics</code> mỗi 10 s. Biết ngay target chết (<code>up == 0</code>), app không cần biết server ở
            đâu. <b>Push</b> (OTel, StatsD, remote_write): agent gửi đi. Đi qua NAT/firewall dễ, hợp job ngắn hạn và serverless.
          </p>
          <p>Ở quy mô 50 000 host thường kết hợp: agent cục bộ pull app trên máy rồi push theo lô (nén snappy) lên distributor.</p>
        </>
      ),
      log: log.net('agent: scrape localhost:9100 → remote_write 1 lô/5 s'),
    },
    () => {
      s.phase = 3;
      arch(['agent', 'dist']);
      s.panel = { k: 'pushpull' };
      s.pkts = [{ key: 'pt', at: 'dist', layers: ['remote', 'write'] }];
      st('Pull cục bộ, push theo lô lên trung tâm', 'net');
    },
  );

  r.step(
    {
      title: 'Distributor chia theo series',
      note: (
        <>
          <p>
            Distributor băm <code>hash(tên + nhãn)</code> trên vòng consistent hashing để chọn ingester, ghi tới <b>3 bản</b> và trả OK khi đủ 2. Mọi điểm của
            một series luôn về cùng ingester: chunk nén nằm gọn một chỗ.
          </p>
          <p>Distributor cũng là chốt chặn: kiểm tra giới hạn series mỗi tenant, nhãn quá dài, điểm quá cũ.</p>
        </>
      ),
      log: log.app('series 0x7a1c → ingester-2, -5, -7 (RF=3)'),
    },
    () => {
      arch(['dist', 'ingest']);
      s.panel = { k: 'shard', stage: 1 };
      s.pkts = [{ key: 'pt', at: 'ingest', layers: ['0x7a1c', '×3'] }];
      st('Một series → một nhóm ingester cố định', 'net');
    },
  );

  r.step(
    {
      title: 'Inverted index: nhãn → series id',
      note: (
        <>
          <p>
            Giống công cụ tìm kiếm: mỗi cặp nhãn=giá trị trỏ tới danh sách series id đã sắp xếp (<b>postings list</b>). Truy vấn{' '}
            <code>{'{'}service="cart", status="500"{'}'}</code> = giao hai danh sách. Series mới chỉ thêm id vào vài danh sách.
          </p>
          <p>Index nằm trong RAM ở head; khi cắt block, nó được ghi ra file index của block.</p>
        </>
      ),
      log: log.app('postings: service=cart ∩ status=500 → {5, 9}'),
    },
    () => {
      arch(['ingest', 'index']);
      s.panel = { k: 'index' };
      s.pkts = [{ key: 'pt', at: 'index', layers: ['postings'] }];
      st('Tìm series theo nhãn = giao các danh sách id', 'dns');
    },
  );

  r.step(
    {
      title: 'Head block + WAL',
      note: (
        <>
          <p>
            Điểm mới được nối vào <b>chunk đang mở</b> của series trong RAM (head), đồng thời ghi tuần tự vào <b>WAL</b> trên đĩa. Ghi tuần tự nên 10 triệu
            điểm/s chia trên vài chục ingester vẫn nhẹ nhàng. Ingester khởi động lại thì phát lại WAL để dựng lại head.
          </p>
          <p>Mỗi chunk chứa ~120 điểm (20 phút) của một series rồi đóng lại. Giống memtable + log của <a href="#/lesson/lsm-tree">LSM-tree</a>.</p>
        </>
      ),
      code: 'chunk:@append',
      log: [log.os('wal: append segment 000184'), log.app('series 0x7a1c: chunk#3 +1 điểm (37/120)')],
    },
    () => {
      arch(['ingest']);
      s.panel = { k: 'head' };
      s.pkts = [{ key: 'pt', at: 'ingest', layers: ['append'] }];
      s.subs = { ingest: 'head: 2 giờ gần nhất' };
      st('Ghi = nối vào chunk trong RAM + WAL tuần tự', 'kernel');
    },
  );

  /* ================= 5. Nén ================= */
  r.step(
    {
      title: zip ? 'Nén thời gian: delta-of-delta' : 'Không nén: 8 byte mỗi timestamp',
      note: zip ? (
        <>
          <p>
            Scrape đều 10 s nên delta luôn ≈ 10 và <b>delta của delta</b> gần như luôn 0. dod = 0 chỉ tốn <b>1 bit</b>. Điểm 1041 bị trễ 1 giây: dod = +1, tốn
            9 bit; điểm sau dod = −1, lại 9 bit.
          </p>
          <p>Thay vì 64 bit mỗi timestamp, trung bình còn ~1–2 bit.</p>
        </>
      ) : (
        <>
          <p>
            Mỗi timestamp ghi nguyên 64 bit, dù nó chỉ hơn cái trước đúng 10 giây. Trong 6 điểm ví dụ, phần thời gian tốn 384 bit.
          </p>
          <p>Chọn "có nén" để xem delta-of-delta đưa con số này về vài chục bit.</p>
        </>
      ),
      code: zip ? 'chunk:@first,@dod' : 'chunk:@first',
      log: zip ? log.app('t: 1000 → Δ10 → dod 0,0,+1,−1') : log.warn('t: 6 × 64 bit = 384 bit'),
    },
    () => {
      s.phase = 4;
      arch(['ingest']);
      s.panel = { k: 'enc', stage: 'ts' };
      s.pkts = [];
      s.subs = {};
      st(zip ? 'Timestamp đều → dod = 0 → 1 bit' : 'Mỗi timestamp 8 byte', zip ? 'ok' : 'danger');
    },
  );

  r.step(
    {
      title: zip ? 'Nén giá trị: XOR với giá trị trước' : 'Không nén: 8 byte mỗi giá trị',
      note: zip ? (
        <>
          <p>
            Giá trị metric thường không đổi hoặc đổi ít. XOR float64 với giá trị trước: giống hệt → 0 → <b>1 bit</b>. Khác ít → kết quả XOR có nhiều bit 0 ở
            đầu và cuối; chỉ ghi phần bit có nghĩa ở giữa, kèm vị trí (hoặc tái dùng "cửa sổ" của lần trước).
          </p>
          <p>12.0 → 12.5 chỉ khác 1 bit có nghĩa. Counter tăng đều thì XOR kém hơn, nhưng vẫn thường dưới 2 byte.</p>
        </>
      ) : (
        <>
          <p>Mỗi giá trị float64 ghi nguyên 8 byte, kể cả khi nó y hệt giá trị trước (12.0, 12.0, 12.5, 12.5…).</p>
          <p>Gauge như nhiệt độ CPU, số kết nối thường giữ nguyên nhiều lần liên tiếp: phí phạm lớn nhất nằm ở đây.</p>
        </>
      ),
      code: zip ? 'chunk:@xor' : 'chunk:@append',
      log: zip ? log.app('v: 12.0 → XOR 0 (1 bit) → 12.5 (1 bit có nghĩa)') : log.warn('v: 6 × 64 bit = 384 bit'),
    },
    () => {
      s.panel = { k: 'enc', stage: 'val' };
      st(zip ? 'Giá trị lặp lại → 1 bit' : 'Mỗi giá trị 8 byte', zip ? 'ok' : 'danger');
    },
  );

  r.step(
    {
      title: `Kết quả: ${bpp} byte mỗi điểm`,
      note: (
        <>
          <p>
            6 điểm ví dụ: {zip ? `${ENC_BITS} bit` : '768 bit'} ({zip ? `${(ENC_BITS / 8).toFixed(0)} byte` : '96 byte'}). Điểm đầu luôn đắt (16 byte); trong chunk 120 điểm
            chi phí đó chia đều, nên thực tế Gorilla đạt ~1.3 byte/điểm.
          </p>
          <p>
            {zip
              ? `Ở 10 triệu điểm/s: ~${E.zDayTB.toFixed(1)} TB/ngày thay vì ${E.rawDayTB.toFixed(1)} TB. Nén còn giúp RAM head, cache trang và băng thông đọc.`
              : `Không nén: ${E.rawDayTB.toFixed(1)} TB/ngày, RAM head và băng thông đọc đều gấp ~12 lần.`}
          </p>
        </>
      ),
      log: zip ? log.ok(`${ENC_BITS} bit / 6 điểm; chunk 120 điểm ≈ 1.3 B/điểm`) : log.warn('16 B/điểm → 13.8 TB/ngày'),
    },
    () => {
      s.panel = { k: 'enc', stage: 'sum' };
      st(zip ? '~1.3 byte/điểm: rẻ hơn ~12 lần' : '16 byte/điểm', zip ? 'ok' : 'danger');
    },
  );

  /* ================= 6. Block ================= */
  r.step(
    {
      title: 'Cắt block 2 giờ',
      note: (
        <>
          <p>
            Mỗi 2 giờ, head cũ được ghi thành một <b>block bất biến</b>: file chunk + file index + meta (khoảng thời gian). Block đẩy lên object storage, WAL
            phần đó được xoá. Bất biến nghĩa là cache thoải mái, sao lưu đơn giản, xoá theo retention = xoá cả thư mục.
          </p>
          <p>Truy vấn chỉ mở block có khoảng thời gian giao với khoảng hỏi: chỉ mục theo thời gian miễn phí.</p>
        </>
      ),
      log: log.os('block 01JE…: 08:00–10:00, 100M series, 2.3 GB'),
    },
    () => {
      s.phase = 5;
      arch(['ingest', 'blocks']);
      s.panel = { k: 'blocks', stage: 1 };
      s.pkts = [{ key: 'blk', at: 'blocks', layers: ['block', '2h'] }];
      st('Head → block 2 giờ bất biến trên object storage', 'hw');
    },
  );

  r.step(
    {
      title: 'Compaction và downsampling',
      note: (
        <>
          <p>
            Compactor gộp nhiều block 2 giờ thành block lớn hơn (ít file, index gọn hơn), và tạo bản <b>downsample</b>: mỗi 5 phút / 1 giờ giữ min, max, sum,
            count (và counter để tính rate đúng). Bản 5 phút nhỏ hơn ~30 lần, bản 1 giờ nhỏ hơn ~360 lần.
          </p>
          <p>Giữ đủ min/max/sum/count để vẽ được cả đỉnh: nếu chỉ lấy trung bình, đỉnh CPU 100% trong 30 giây sẽ biến mất trên biểu đồ.</p>
        </>
      ),
      log: [log.app('compact 12 × 2h → 1 × 24h'), log.app('downsample 5m, 1h (min,max,sum,count)')],
    },
    () => {
      arch(['blocks', 'compact']);
      s.panel = { k: 'blocks', stage: 2 };
      s.pkts = [{ key: 'blk', at: 'compact', layers: ['5m', '1h'] }];
      st('Bản thô cho chi tiết gần, bản rollup cho khoảng dài', 'kernel');
    },
  );

  r.step(
    {
      title: 'Retention theo độ phân giải',
      note: (
        <>
          <p>
            Thô giữ 15 ngày, 5 phút giữ 90 ngày, 1 giờ giữ 1 năm. Với nén: thô ~17 TB, bản 5 phút 90 ngày ~4 TB, bản 1 giờ 1 năm ~1.4 TB (mỗi điểm rollup mang
            4 giá trị). Không downsample mà giữ thô 1 năm: ~400 TB.
          </p>
          <p>Retention thực hiện bằng cách xoá cả block hết hạn: không có DELETE từng dòng, không phân mảnh.</p>
        </>
      ),
      log: log.app('retention: raw 15d · 5m 90d · 1h 365d'),
    },
    () => {
      s.panel = { k: 'blocks', stage: 3 };
      s.pkts = [];
      st('Càng cũ càng thô: chi phí lưu trữ gần như phẳng', 'ok');
    },
  );

  /* ================= 7. Truy vấn ================= */
  r.step(
    {
      title: 'Thực thi một truy vấn PromQL',
      note: (
        <>
          <p>
            Querier: (1) dùng index tìm series khớp <code>service="cart", status=~"5.."</code>, (2) chọn head và các block giao khoảng thời gian, (3) giải nén
            chunk, (4) tính <code>rate</code> theo cửa sổ 5 phút rồi <code>sum by (route)</code>.
          </p>
          <p>Biểu thức nặng mà dashboard nào cũng hỏi thì tính trước bằng <b>recording rule</b> mỗi phút, dashboard chỉ đọc kết quả.</p>
        </>
      ),
      code: at('query.txt', '# 2)..route:http_errors'),
      log: log.app('match 1 000 series · 3 block + head'),
    },
    () => {
      s.phase = 6;
      arch(['grafana', 'query', 'blocks', 'index']);
      s.panel = { k: 'query', stage: 1 };
      s.pkts = [{ key: 'q', at: 'query', layers: ['PromQL'] }];
      st('Index → chọn block theo thời gian → giải nén → tính', 'net');
    },
  );

  r.step(
    {
      title: long ? 'Dashboard 30 ngày: dùng bản 1 giờ' : 'Dashboard 1 giờ: đọc thô từ head',
      note: long ? (
        <>
          <p>
            Querier thấy khoảng 30 ngày với độ phân giải màn hình ~1 giờ mỗi pixel, nên chọn bản downsample 1 giờ: 1 000 × 720 = 720 nghìn điểm, ~40 ms.
            Đọc thô sẽ là 259 triệu điểm, ~3 giây và hàng trăm MB I/O, cho cùng một bức hình.
          </p>
          <p>Thanos/Mimir làm việc này tự động (auto downsampling); Grafana gửi kèm <code>step</code> để server biết độ phân giải cần.</p>
        </>
      ) : (
        <>
          <p>
            1 giờ gần nhất nằm trong head ở RAM: 1 000 × 360 = 360 nghìn điểm thô, ~20 ms, không chạm object storage. Dashboard sự cố dùng loại truy vấn này.
          </p>
          <p>Chọn "30 ngày" để xem vì sao khoảng dài phải dùng bản downsample.</p>
        </>
      ),
      log: long ? [log.app('range 30d, step 1h → rollup 1h'), log.ok('720k điểm, 40 ms')] : log.ok('range 1h → head, 360k điểm, 20 ms'),
    },
    () => {
      arch(long ? ['grafana', 'query', 'blocks'] : ['grafana', 'query', 'ingest']);
      s.panel = { k: 'query', stage: 2 };
      s.pkts = [{ key: 'q', at: 'grafana', layers: [long ? '30d · 1h' : '1h · raw'] }];
      st(long ? 'Khoảng dài → bản rollup: nhanh hơn ~360 lần' : 'Khoảng ngắn → head trong RAM', 'ok');
    },
  );

  r.step(
    {
      title: hicard ? 'Bùng nổ cardinality: nhãn user_id' : 'Cardinality: ngân sách series',
      note: hicard ? (
        <>
          <p>
            Một dev thêm <code>user_id</code> vào <code>http_requests_total</code> để "xem theo người dùng". 1 triệu người dùng hoạt động × vài route × status →
            <b> ~20 triệu series mới</b> trong một ngày, phần lớn chỉ có 1–2 điểm. RAM head tăng ~40 GB, index phình, mỗi truy vấn{' '}
            <code>{'{'}service="cart"{'}'}</code> phải duyệt danh sách dài gấp 500 lần.
          </p>
          <p>Ingester OOM, khởi động lại phải phát lại WAL chứa chính những series đó: OOM lần nữa.</p>
        </>
      ) : (
        <>
          <p>
            Metric của service cart: 200 pod × 40 route × 5 status = 40 000 series. Ổn. Nhãn chỉ nên có tập giá trị nhỏ, ổn định: route mẫu (<code>/sp/:id</code>,
            không phải <code>/sp/123</code>), mã trạng thái, region.
          </p>
          <p>Bật "có nhãn user_id" để xem một nhãn sai có thể đánh sập hệ thống ra sao.</p>
        </>
      ),
      log: hicard ? [log.warn('series: 100M → 120M trong 6 giờ'), log.warn('ingester-5: OOMKilled')] : log.ok('cart: 40 000 series'),
    },
    () => {
      arch(hicard ? ['agent', 'dist', 'ingest', 'index'] : ['index']);
      s.panel = { k: 'card', stage: 1 };
      s.pkts = hicard ? [{ key: 'q', at: 'ingest', layers: ['+20M', 'series'] }] : [];
      s.subs = hicard ? { ingest: 'OOMKilled', index: 'phình ×500' } : {};
      st(hicard ? 'Một nhãn sai = hàng chục triệu series' : 'Số series = tích giá trị các nhãn', hicard ? 'danger' : 'dns');
    },
  );

  r.step(
    {
      title: 'Chặn cardinality từ cửa vào',
      note: (
        <>
          <p>
            (1) <code>labeldrop</code> các nhãn cấm như <code>user_id</code>, <code>request_id</code> ngay lúc scrape; (2) <code>sample_limit</code> mỗi target và
            giới hạn series mỗi tenant ở distributor: vượt thì từ chối ghi <i>của kẻ vi phạm</i>, không làm sập cả cụm; (3) cảnh báo trên tốc độ tạo series
            mới; (4) thông tin theo từng người dùng đưa vào log/trace (có exemplar trỏ sang trace), không vào metrics.
          </p>
        </>
      ),
      code: at('query.txt', '# 4)..sample_limit', '# 5)..topk'),
      log: [log.app('distributor: tenant cart vượt 2M series → 429'), log.ok('labeldrop user_id: series về 40 000')],
    },
    () => {
      arch(['agent', 'dist']);
      s.panel = { k: 'card', stage: 2 };
      s.pkts = [];
      s.subs = hicard ? { dist: 'limit: 429' } : {};
      st('Giới hạn theo tenant: kẻ vi phạm bị chặn, cụm vẫn sống', 'ok');
    },
  );

  /* ================= 8. Scale ================= */
  r.step(
    {
      title: 'Scale ngang và chịu lỗi',
      note: (
        <>
          <p>
            Cụm ~40 ingester (mỗi cái ~2.5 triệu series, ~15 GB RAM head có dư), RF = 3 nên mất một ingester không mất dữ liệu; querier đọc cả ba bản và gộp
            khử trùng. Thêm ingester: vòng consistent hashing chỉ chuyển một phần series.
          </p>
          <p>
            Ghi và đọc tách nhau: query nặng không làm chậm ghi. Querier song song theo block và theo shard; cache kết quả theo khoảng thời gian (ngày cũ không đổi).
          </p>
        </>
      ),
      log: log.app('40 ingester × 2.5M series, RF=3; querier fan-out'),
    },
    () => {
      s.phase = 7;
      arch(['dist', 'ingest', 'query']);
      s.panel = { k: 'shard', stage: 2 };
      s.subs = {};
      st('Chia theo series, sao 3 bản, đọc gộp', 'net');
    },
  );

  r.step(
    {
      title: 'Sự cố thường gặp và cách nhận ra',
      note: (
        <>
          <p>
            Hệ thống metrics cần được giám sát bởi... một hệ thống khác (meta-monitoring), vì khi nó chết bạn mất luôn cảnh báo. Theo dõi: series đang sống, tốc
            độ tạo series, độ trễ ghi, thời gian phát lại WAL, độ trễ compaction, truy vấn chậm nhất.
          </p>
        </>
      ),
      log: log.app('meta-monitoring: cụm Prometheus nhỏ giám sát cụm chính'),
    },
    () => {
      arch(['ingest', 'compact', 'query']);
      s.panel = { k: 'oom' };
      st('Ai giám sát hệ thống giám sát? Một cụm nhỏ, tách biệt', 'kernel');
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Series = tên + nhãn; inverted index nhãn → id; ghi vào head RAM + WAL; nén delta-of-delta + XOR còn ~1.3 B/điểm; block 2 giờ bất biến lên object
            storage; compaction + downsampling 5m/1h; retention theo độ phân giải; truy vấn dài đọc bản rollup; chia shard theo hash(series) với RF 3; chặn
            cardinality từ cửa vào.
          </p>
          <p>Thử đổi: bỏ nén, bật nhãn user_id, đổi khoảng truy vấn 1 giờ / 30 ngày.</p>
        </>
      ),
      log: log.ok('xong: ghi → nén → block → downsample → truy vấn'),
    },
    () => {
      arch([...NODES]);
      s.panel = { k: 'none' };
      s.pkts = [];
      st('Metrics rẻ nhờ: nén, bất biến, downsample, và kỷ luật về nhãn', 'ok');
    },
  );

  return r.frames;
}

/* ---------------- Hình vẽ ---------------- */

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
          <b>Đề bài:</b> "Hệ thống metrics cho 50 000 host, mỗi host ~2 000 series, lấy mẫu 10 giây; dashboard và cảnh báo nhanh; giữ 1 năm."
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 0.8fr', gap: 10 }}>
          <div style={card('app', req >= 1)}>
            <b>Chức năng</b>
            <ul style={ul}>
              <li>Nhận điểm (series, t, v)</li>
              <li>Lọc theo nhãn, khoảng thời gian</li>
              <li>rate, sum by, quantile</li>
              <li>Cảnh báo theo luật</li>
            </ul>
          </div>
          <div style={card('kernel', req >= 1)}>
            <b>Phi chức năng</b>
            <ul style={ul}>
              <li>Ghi không chặn app</li>
              <li>Dashboard &lt; 1 s</li>
              <li>Cảnh báo trễ &lt; 1 phút</li>
              <li>Giữ 1 năm, chi phí thấp</li>
              <li>Chấp nhận mất vài điểm</li>
            </ul>
          </div>
          <div style={card('muted', req >= 1)}>
            <b>Ngoài phạm vi</b>
            <ul style={ul}>
              <li>Log, trace</li>
              <li>Sự kiện từng request</li>
              <li>Phân tích theo người dùng</li>
            </ul>
          </div>
        </div>
        <div style={{ ...card('ok', req >= 1), fontSize: 14 }}>
          <b>Câu nên hỏi lại:</b> bao nhiêu series đang sống? tần suất lấy mẫu? giữ dữ liệu chi tiết bao lâu? có nhiều tenant (team) không? truy vấn dài nhất
          là bao nhiêu ngày? pull hay push?
        </div>
      </div>
    </Html>
  );
}

function EstView({ n }: { n: number }) {
  const th: CSSProperties = { textAlign: 'left', padding: '3px 8px', color: 'var(--muted)', fontWeight: 400 };
  const td: CSSProperties = { padding: '4px 8px', borderTop: '1px solid var(--line-2)', verticalAlign: 'top' };
  const hi = n === 3 ? [0, 1, 2] : n === 5 ? [3, 4] : [5, 6];
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ ...card('dns'), padding: '6px 10px' }}>
        <div style={{ marginBottom: 4 }}>
          <b>Giả định:</b> 50 000 host · 2 000 series/host · 1 điểm/10 s · điểm thô 16 byte · Gorilla ~1.3 byte · ~2 KB RAM mỗi series đang sống
        </div>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5 }}>
          <thead>
            <tr>
              <th style={{ ...th, width: 110 }}>Đại lượng</th>
              <th style={{ ...th, width: 230 }}>Phép tính</th>
              <th style={{ ...th, width: 215 }}>Kết quả</th>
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

function ZoomPanel({ p, zip, hicard, long }: { p: Panel; zip: boolean; hicard: boolean; long: boolean }) {
  const box: CSSProperties = { ...card('dns'), height: 396, boxSizing: 'border-box', overflow: 'hidden' };
  const td: CSSProperties = { padding: '3px 6px', borderTop: '1px solid var(--line-2)' };
  const th: CSSProperties = { textAlign: 'left', padding: '2px 6px', color: 'var(--muted)', fontWeight: 400 };
  const table = (head: string[], rows: ReactNode[][], hl: number[] = [], fs = 13.5, hlTone: Tone = 'dns') => (
    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: fs, marginTop: 6 }}>
      <thead>
        <tr>
          {head.map((h) => (
            <th key={h} style={th}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((rw, i) => (
          <tr key={i} style={{ background: hl.includes(i) ? `color-mix(in srgb, var(--c-${hlTone}) 16%, transparent)` : undefined }}>
            {rw.map((c, j) => (
              <td key={j} style={td}>
                {c}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
  const m = (t: string, tone?: Tone) => <span style={{ ...mono, color: tone ? `var(--c-${tone})` : undefined }}>{t}</span>;

  if (p.k === 'series')
    return (
      <div style={box}>
        <b>Một điểm dữ liệu</b>
        <div style={{ ...mono, marginTop: 6, lineHeight: 1.6 }}>
          <div>
            <span style={{ color: 'var(--c-app)' }}>http_requests_total</span>
            {'{'}
          </div>
          <div style={{ paddingLeft: 16, color: 'var(--c-dns)' }}>service="cart", pod="cart-7",</div>
          <div style={{ paddingLeft: 16, color: 'var(--c-dns)' }}>route="/checkout", status="500"</div>
          <div>
            {'}'} <span style={{ color: 'var(--c-kernel)' }}>1027 @ 1733303560</span>
          </div>
        </div>
        {table(
          ['Phần', 'Ý nghĩa', 'Lưu ở đâu'],
          [
            ['tên + nhãn', 'định danh series → id 0x7a1c', 'index (1 lần / series)'],
            ['t, v', 'một điểm', 'chunk nén (mỗi 10 s)'],
          ],
        )}
        <div style={{ marginTop: 10 }}>
          <b>Số series của metric này</b>
        </div>
        <div style={{ ...mono, marginTop: 4 }}>200 pod × 40 route × 5 status = 40 000</div>
        {hicard && <div style={{ ...mono, color: 'var(--c-danger)' }}>× user_id (1 triệu) → hàng chục triệu</div>}
      </div>
    );
  if (p.k === 'pushpull')
    return (
      <div style={box}>
        <b>Pull hay push</b>
        {table(
          ['', 'Pull (scrape)', 'Push (remote write, OTel)'],
          [
            ['Ai chủ động', 'server gọi /metrics', 'agent gửi đi'],
            ['Target chết', 'biết ngay: up == 0', 'phải suy từ "im lặng"'],
            ['Mạng', 'server phải gọi được app', 'đi ra ngoài: qua NAT dễ'],
            ['Job ngắn', 'dễ lỡ (cần Pushgateway)', 'tự nhiên'],
            ['Kiểm soát tải', 'server chọn nhịp', 'cần giới hạn ở cửa vào'],
          ],
          [],
          13,
        )}
        <div style={{ marginTop: 10, fontSize: 14 }}>
          Thiết kế ở đây: agent trên mỗi host <b>pull</b> các app cục bộ, gom lô 5 s, nén snappy rồi <b>push</b> lên distributor. 50 000 host × 2 000 series ÷ 10 s
          = 10 triệu điểm/s ≈ 10 000 lô/s.
        </div>
      </div>
    );
  if (p.k === 'shard') {
    if (p.stage === 1)
      return (
        <div style={box}>
          <b>Distributor: hash(series) trên vòng</b>
          {table(
            ['Series', 'hash', 'Ingester (RF = 3)'],
            [
              [m('cart{pod=cart-7,status=500}'), m('0x7a1c'), 'ing-2, ing-5, ing-7'],
              [m('cart{pod=cart-7,status=200}'), m('0x13f0'), 'ing-1, ing-4, ing-6'],
              [m('node_cpu{host=web-17,cpu=3}'), m('0xc2e9'), 'ing-3, ing-6, ing-8'],
            ],
            [0],
            12.5,
          )}
          <div style={{ marginTop: 10, fontSize: 14 }}>
            Ghi tới 3 ingester, OK khi đủ 2 (quorum). Cùng series → cùng ingester → chunk nén liền mạch. Kiểm tra giới hạn tenant tại đây trước khi tốn RAM ở sau.
          </div>
        </div>
      );
    return (
      <div style={box}>
        <b>Cụm khi chạy thật</b>
        {table(
          ['Thành phần', 'Số lượng', 'Ghi chú'],
          [
            ['distributor', '10', 'stateless, sau load balancer'],
            ['ingester', '40', '2.5M series mỗi cái ×3 bản'],
            ['querier', '12', 'stateless, fan-out theo shard/block'],
            ['compactor', '4', 'chia theo tenant / khoảng thời gian'],
            ['object storage', '~25 TB', 'block thô 15 ngày + rollup'],
          ],
        )}
        <div style={{ marginTop: 10, fontSize: 14 }}>
          100M series × 3 bản ÷ 40 = 7.5M series mỗi ingester × 2 KB ≈ 15 GB RAM. Mất một ingester: hai bản còn lại vẫn đủ đọc; WAL phát lại khi nó quay về.
        </div>
      </div>
    );
  }
  if (p.k === 'index')
    return (
      <div style={box}>
        <b>Postings list (đã sắp xếp)</b>
        {table(
          ['nhãn = giá trị', 'series id'],
          [
            [m('service="cart"'), m('1 2 5 7 9 12')],
            [m('status="500"'), m('5 9 31 44')],
            [m('route="/checkout"'), m('2 5 9')],
            [m('__name__="http_requests_total"'), m('1 2 5 7 9 12 31 44')],
          ],
          [0, 1],
        )}
        <div style={{ marginTop: 10 }}>
          <b>{'{service="cart", status="500"}'}</b>
        </div>
        <div style={{ ...mono, marginTop: 4 }}>
          [1 2 5 7 9 12] ∩ [5 9 31 44] = <span style={{ color: 'var(--c-ok)' }}>[5 9]</span>
        </div>
        <div style={{ marginTop: 8, fontSize: 14 }}>
          Giao hai danh sách đã sắp xếp: một lượt duyệt song song. Regex (<span style={mono}>status=~"5.."</span>) = hợp các danh sách của mọi giá trị khớp.
        </div>
      </div>
    );
  if (p.k === 'head')
    return (
      <div style={box}>
        <b>Ingester: head block (2 giờ gần nhất)</b>
        {table(
          ['Series', 'Chunk đã đóng', 'Chunk đang mở'],
          [
            [m('0x7a1c'), 'chunk#1, #2 (120 điểm)', '37/120 điểm'],
            [m('0x13f0'), 'chunk#1, #2', '37/120 điểm'],
            [m('0xc2e9'), 'chunk#1, #2', '36/120 điểm'],
          ],
          [0],
        )}
        <div style={{ marginTop: 10 }}>
          <b>WAL</b> <span style={{ color: 'var(--muted)' }}>(ghi tuần tự, segment 128 MB)</span>
        </div>
        <div style={{ ...mono, marginTop: 4, lineHeight: 1.6 }}>
          <div>…000183 [series 0x7a1c = labels…]</div>
          <div>…000184 [0x7a1c t=1733303560 v=1027]</div>
          <div style={{ color: 'var(--c-kernel)' }}>…000184 [0x13f0 t=1733303560 v=88411] ← mới</div>
        </div>
        <div style={{ marginTop: 8, fontSize: 14 }}>Ghi WAL theo lô + fsync định kỳ: mất điện chỉ mất vài giây cuối, chấp nhận được với metrics.</div>
      </div>
    );
  if (p.k === 'enc') {
    const showT = p.stage === 'ts' || p.stage === 'sum';
    const showV = p.stage === 'val' || p.stage === 'sum';
    const tb = zip ? ENC.reduce((a, r) => a + r.tBits, 0) : 384;
    const vb = zip ? ENC.reduce((a, r) => a + r.vBits, 0) : 384;
    return (
      <div style={box}>
        <b>{zip ? 'Gorilla: 6 điểm của một series' : 'Không nén: 6 điểm của một series'}</b>
        {table(
          zip ? ['t', 'Δ', 'dod', 'bit t', 'v', 'bit v', 'cách ghi v'] : ['t', 'bit t', 'v', 'bit v'],
          ENC.map((r) =>
            zip
              ? [
                  m(String(r.t)),
                  m(r.delta || '–'),
                  m(r.dod || '–', r.dod && r.dod !== '0' ? 'danger' : undefined),
                  <b key="tb" style={{ opacity: showT ? 1 : 0.2 }}>{r.tBits}</b>,
                  m(r.v.toFixed(1)),
                  <b key="vb" style={{ opacity: showV ? 1 : 0.2 }}>{r.vBits}</b>,
                  <span key="vn" style={{ opacity: showV ? 1 : 0.2 }}>{r.vNote}</span>,
                ]
              : [m(String(r.t)), <b key="tb" style={{ opacity: showT ? 1 : 0.2 }}>64</b>, m(r.v.toFixed(1)), <b key="vb" style={{ opacity: showV ? 1 : 0.2 }}>64</b>],
          ),
          [],
          13,
        )}
        <div style={{ marginTop: 10, fontSize: 14.5 }}>
          Tổng: thời gian <b>{tb}</b> bit · giá trị <b>{vb}</b> bit · cả chunk <b>{tb + vb}</b> bit = <b>{((tb + vb) / 8).toFixed(0)} byte</b> cho 6 điểm.
        </div>
        {p.stage === 'sum' && (
          <div style={{ marginTop: 6, fontSize: 14, color: zip ? 'var(--c-ok)' : 'var(--c-danger)' }}>
            {zip ? 'Bỏ điểm đầu (16 byte, chia đều cho 120 điểm của chunk): 5 điểm sau trung bình ~' + ((tb + vb - 128) / 8 / 5).toFixed(1) + ' byte.' : '16 byte mỗi điểm, mãi mãi.'}
          </div>
        )}
      </div>
    );
  }
  if (p.k === 'blocks') {
    const lane = (label: string, n: number, w: number, tone: Tone, text: string, on: boolean) => (
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6, opacity: on ? 1 : 0.2 }}>
        <span style={{ width: 92, fontSize: 13.5 }}>{label}</span>
        {Array.from({ length: n }).map((_, i) => (
          <span
            key={i}
            style={{
              ...mono,
              width: w,
              height: 24,
              lineHeight: '24px',
              textAlign: 'center',
              borderRadius: 5,
              border: `1.5px solid var(--c-${tone})`,
              background: `color-mix(in srgb, var(--c-${tone}) 14%, transparent)`,
              fontSize: 10.5,
            }}
          >
            {i === n - 1 ? text : ''}
          </span>
        ))}
      </div>
    );
    return (
      <div style={box}>
        <b>Block theo thời gian</b>
        {lane('head (RAM)', 1, 60, 'kernel', 'now', true)}
        {lane('block 2h', 6, 52, 'hw', '2h', true)}
        {lane('gộp 24h', 3, 120, 'hw', '24h', p.stage >= 2)}
        {lane('rollup 5m', 3, 120, 'dns', '÷30', p.stage >= 2)}
        {lane('rollup 1h', 3, 120, 'ok', '÷360', p.stage >= 2)}
        {p.stage === 1 && (
          <div style={{ marginTop: 12, fontSize: 14 }}>
            Một block: <span style={mono}>chunks/000001</span>, <span style={mono}>index</span>, <span style={mono}>meta.json</span> (minTime, maxTime). Bất biến sau khi ghi.
          </div>
        )}
        {p.stage >= 2 && (
          <div style={{ marginTop: 12, fontSize: 14 }}>
            Mỗi điểm rollup giữ <span style={mono}>min, max, sum, count</span>: vẽ được trung bình và cả đỉnh.
          </div>
        )}
        {p.stage === 3 &&
          table(
            ['Độ phân giải', 'Giữ', 'Dung lượng (nén)'],
            [
              ['thô 10 s', '15 ngày', '~17 TB'],
              ['5 phút', '90 ngày', '~4 TB'],
              ['1 giờ', '1 năm', '~1.4 TB'],
              ['(thô cả năm)', '1 năm', '~400 TB'],
            ],
            [3],
            13.5,
            'danger',
          )}
      </div>
    );
  }
  if (p.k === 'query') {
    if (p.stage === 1)
      return (
        <div style={box}>
          <b>Các bước của querier</b>
          {table(
            ['Bước', 'Việc', 'Chi phí'],
            [
              ['1. index', 'service=cart ∩ status=~5..', '1 000 series'],
              ['2. block', 'chọn block giao [start, end]', 'bỏ qua block ngoài khoảng'],
              ['3. chunk', 'giải nén điểm', 'tỉ lệ với số điểm'],
              ['4. tính', 'rate[5m] rồi sum by (route)', 'CPU'],
            ],
          )}
          <div style={{ marginTop: 10, fontSize: 14 }}>
            Bước 3 chiếm gần hết thời gian với khoảng dài: số điểm phải giải nén = số series × số điểm mỗi series trong khoảng.
          </div>
        </div>
      );
    return (
      <div style={box}>
        <b>Panel 1 000 series, khoảng {long ? '30 ngày' : '1 giờ'}</b>
        {table(
          ['Nguồn', 'Điểm phải đọc', 'Thời gian (ước)'],
          long
            ? [
                ['thô 10 s', '1 000 × 259 200 = 259 tr', '~3 s, ~340 MB'],
                ['rollup 5 phút', '1 000 × 8 640 = 8.6 tr', '~120 ms'],
                ['rollup 1 giờ', '1 000 × 720 = 720 k', '~40 ms'],
              ]
            : [
                ['head (RAM)', '1 000 × 360 = 360 k', '~20 ms'],
                ['rollup 1 giờ', '1 000 × 1 = 1 k', 'quá thô, vô dụng'],
              ],
          long ? [2] : [0],
          13.5,
          'ok',
        )}
        <div style={{ marginTop: 10, fontSize: 14 }}>
          Quy tắc chọn: độ phân giải nguồn ≤ step của truy vấn. 30 ngày trên 1 500 pixel ≈ 29 phút mỗi pixel → bản 5 phút hay 1 giờ đều đủ.
        </div>
      </div>
    );
  }
  if (p.k === 'card') {
    if (p.stage === 1)
      return (
        <div style={box}>
          <b>http_requests_total của service cart</b>
          {table(
            ['Nhãn', 'Số giá trị', 'Series'],
            [
              ['pod', '200', '200'],
              ['× route (mẫu)', '40', '8 000'],
              ['× status', '5', '40 000'],
              ...(hicard ? [[<span key="u" style={{ color: 'var(--c-danger)' }}>× user_id</span>, '1 triệu', <b key="s" style={{ color: 'var(--c-danger)' }}>~20 triệu (thưa)</b>]] : []),
            ],
            hicard ? [3] : [2],
            13.5,
            hicard ? 'danger' : 'dns',
          )}
          <div style={{ marginTop: 10, fontSize: 14 }}>
            {hicard
              ? '20 triệu × 2 KB ≈ 40 GB RAM thêm. Người dùng đổi mỗi ngày → series cũ "chết" nhưng vẫn nằm trong index tới khi block hết hạn (churn).'
              : 'Nhãn tốt: ít giá trị, ổn định. Nhãn xấu: user_id, request_id, email, URL đầy đủ, timestamp, thông báo lỗi.'}
          </div>
        </div>
      );
    return (
      <div style={box}>
        <b>Phòng thủ nhiều lớp</b>
        {table(
          ['Ở đâu', 'Cơ chế'],
          [
            ['code / thư viện', 'review metric mới; route mẫu, không đưa id vào nhãn'],
            ['scrape', 'labeldrop user_id|request_id; sample_limit mỗi target'],
            ['distributor', 'max series mỗi tenant / metric → 429 cho kẻ vi phạm'],
            ['cảnh báo', 'tốc độ tạo series mới; topk(count by __name__)'],
            ['thay thế', 'chi tiết theo người dùng → log/trace, exemplar trỏ sang trace'],
          ],
          [1, 2],
          13,
        )}
      </div>
    );
  }
  if (p.k === 'oom')
    return (
      <div style={box}>
        <b>Sự cố và tín hiệu</b>
        {table(
          ['Triệu chứng', 'Nguyên nhân thường gặp', 'Xử lý'],
          [
            ['ingester OOM lặp lại', 'cardinality tăng vọt', 'giới hạn tenant, drop nhãn, tăng RAM tạm'],
            ['khởi động lại rất lâu', 'WAL lớn phải phát lại', 'checkpoint WAL, chia nhỏ ingester'],
            ['dashboard chậm dần', 'đọc thô khoảng dài, thiếu rollup', 'downsample, recording rule, cache'],
            ['block chồng lấn tăng', 'compactor tụt lại', 'thêm compactor, cảnh báo độ trễ'],
            ['rate() nhảy vọt', 'counter reset / điểm trùng', 'rate xử lý reset; khử trùng RF'],
          ],
          [],
          12.5,
        )}
      </div>
    );
  return (
    <div style={box}>
      <b>Toàn cảnh</b>
      <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 14.5, lineHeight: 1.55 }}>
        <li>Series = tên + nhãn; inverted index nhãn → id</li>
        <li>Head RAM + WAL: ghi tuần tự, chỉ thêm</li>
        <li>Delta-of-delta + XOR: ~1.3 byte/điểm</li>
        <li>Block 2 giờ bất biến trên object storage</li>
        <li>Compaction + rollup 5m/1h; retention theo độ phân giải</li>
        <li>Truy vấn dài đọc rollup; recording rule cho biểu thức nặng</li>
        <li>Chia theo hash(series), RF 3; chặn cardinality từ cửa vào</li>
      </ul>
    </div>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const zip = String(inputs.enc ?? 'gorilla') !== 'raw';
  const hicard = inputs.card === true;
  const long = String(inputs.range ?? '30d') !== '1h';
  const h = (k: NodeK) => s.hl.includes(k);
  return (
    <Stage label="Thiết kế hệ thống metrics">
      <PhaseBar phase={s.phase} />
      {s.view === 'req' && <ReqView req={s.req} />}
      {s.view === 'est' && <EstView n={s.est} />}
      {s.view === 'arch' && (
        <>
          {EDGES.map((e, i) => (
            <Wire key={i} from={e.from} to={e.to} tone={e.tone} arrow="end" active={h(e.a) && h(e.b)} />
          ))}
          {NODES.map((k) => {
            const b = rect(k);
            const mt = META[k];
            const danger = s.subs[k] === 'OOMKilled';
            return <Box key={k} x={b.x} y={b.y} w={BW} h={BH} title={mt.title} sub={s.subs[k] ?? mt.sub} tone={danger ? 'danger' : mt.tone} active={h(k)} />;
          })}
          {s.pkts.map((p) => {
            const [x, y] = center(p.at);
            return <Packet key={p.key} x={x} y={y} layers={p.layers} />;
          })}
          <Html x={375} y={52} w={575} h={404}>
            <ZoomPanel p={s.panel} zip={zip} hicard={hicard} long={long} />
          </Html>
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
      <h2>1. Vì sao cần một CSDL chuỗi thời gian</h2>
      <p>
        Metrics có hình dạng rất riêng: ghi dồn dập (10 triệu điểm/s), chỉ thêm, gần như không sửa, đọc theo khoảng thời gian và nhóm theo nhãn, dữ liệu
        càng cũ càng ít người đọc. DB quan hệ với một dòng mỗi điểm và B-tree sẽ tốn gấp hàng chục lần đĩa và CPU. TSDB (Prometheus, VictoriaMetrics,
        M3, InfluxDB) khai thác đúng các tính chất đó.
      </p>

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
        Cách ước lượng chung: <a href="#/lesson/capacity-estimation">Ước lượng dung lượng</a>.
      </p>

      <h2>3. Cách hoạt động</h2>
      <ul>
        <li>
          <b>Mô hình</b>: series = tên + bộ nhãn, băm thành id; inverted index nhãn → postings list. Dùng Prometheus hằng ngày thì xem{' '}
          <a href="#/lesson/prometheus-grafana">Prometheus & Grafana</a>.
        </li>
        <li>
          <b>Ghi</b>: distributor băm series (<a href="#/lesson/consistent-hashing">consistent hashing</a>), RF 3; ingester nối điểm vào chunk trong RAM + WAL,
          cùng ý tưởng memtable + log của <a href="#/lesson/lsm-tree">LSM-tree</a>.
        </li>
        <li>
          <b>Nén</b>: timestamp bằng delta-of-delta (dod = 0 → 1 bit), giá trị bằng XOR với giá trị trước (giống nhau → 1 bit). Trung bình ~1.3 byte/điểm.
        </li>
        <li>
          <b>Block</b>: mỗi 2 giờ cắt block bất biến lên object storage; compactor gộp và tạo rollup 5m/1h (min, max, sum, count). Lưu theo cột và theo
          thời gian giống <a href="#/lesson/olap-columnar">OLAP dạng cột</a>.
        </li>
        <li>
          <b>Đọc</b>: index → block giao khoảng → giải nén → tính; khoảng dài đọc rollup; recording rule tính trước biểu thức nặng.
        </li>
      </ul>

      <h2>4. So sánh lựa chọn</h2>
      <table>
        <thead>
          <tr>
            <th>Vấn đề</th>
            <th>Lựa chọn A</th>
            <th>Lựa chọn B</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Thu thập</td>
            <td>Pull: biết target chết, server chọn nhịp</td>
            <td>Push: qua NAT dễ, hợp job ngắn, cần giới hạn cửa vào</td>
          </tr>
          <tr>
            <td>Lưu trữ</td>
            <td>Thô 16 B/điểm: đơn giản, truy cập ngẫu nhiên</td>
            <td>Gorilla ~1.3 B/điểm: phải giải nén cả chunk khi đọc</td>
          </tr>
          <tr>
            <td>Khoảng dài</td>
            <td>Đọc thô: chính xác tuyệt đối, chậm</td>
            <td>Rollup: nhanh, mất chi tiết dưới độ phân giải</td>
          </tr>
          <tr>
            <td>Theo người dùng</td>
            <td>Nhãn user_id: tiện, bùng nổ series</td>
            <td>Log/trace + exemplar: rẻ, đúng công cụ</td>
          </tr>
        </tbody>
      </table>

      <h2>5. Lỗi hay gặp</h2>
      <ul>
        <li>Đưa id (user_id, request_id, email, URL đầy đủ) vào nhãn: bùng nổ cardinality, ingester OOM.</li>
        <li>Downsample chỉ bằng trung bình: mất đỉnh, cảnh báo dựa trên rollup bỏ sót sự cố ngắn.</li>
        <li>Dashboard 30 ngày đọc dữ liệu thô: chậm và đè tải lên cả cụm.</li>
        <li>Tính <code>rate</code> của gauge hoặc <code>sum</code> trước rồi mới <code>rate</code>: counter reset làm số liệu sai.</li>
        <li>Không có giới hạn theo tenant: một team cấu hình sai làm sập metrics của cả công ty.</li>
        <li>Không có meta-monitoring: hệ thống giám sát chết trong im lặng.</li>
      </ul>

      <h2>6. Liên hệ thực tế</h2>
      <ul>
        <li>
          <code>curl -s localhost:9090/api/v1/status/tsdb | jq</code>: số series trong head, nhãn và metric có nhiều series nhất.
        </li>
        <li>
          <code>promtool tsdb analyze /prometheus</code>: phân tích cardinality của từng block.
        </li>
        <li>
          PromQL <code>topk(10, count by (__name__) ({'{'}__name__=~".+"{'}'}))</code>: metric nào nhiều series nhất.
        </li>
        <li>
          Metric tự thân: <code>prometheus_tsdb_head_series</code>, <code>prometheus_tsdb_head_series_created_total</code>,{' '}
          <code>prometheus_tsdb_wal_fsync_duration_seconds</code>, <code>prometheus_tsdb_compactions_failed_total</code>.
        </li>
        <li>Hệ thống thật: Prometheus + Thanos/Mimir (block trên S3, downsample), VictoriaMetrics, M3 (Uber), Gorilla/Beringei (Facebook).</li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'metrics-tsdb',
  section: 'design',
  level: 'Senior',
  order: 769.3,
  title: 'Thiết kế hệ thống metrics',
  short: 'Time-series, nén, downsampling',
  summary: 'Thu 10 triệu điểm dữ liệu mỗi giây từ toàn bộ hạ tầng: mô hình time-series, nén delta-of-delta, cardinality, downsampling và truy vấn dashboard nhanh.',
  code: [
    { name: 'chunk', lang: 'go', source: '', variants: CHUNK, caption: 'Ghi sample nén: delta-of-delta + XOR' },
    { name: 'query.txt', lang: 'text', source: QUERY_TXT, caption: 'Series, PromQL, recording rule, chặn cardinality' },
  ],
  inputs: [
    {
      key: 'enc',
      label: 'Cách lưu điểm',
      type: 'select',
      options: [
        { value: 'gorilla', label: 'Nén Gorilla (~1.3 B/điểm)' },
        { value: 'raw', label: 'Không nén (16 B/điểm)' },
      ],
    },
    { key: 'card', label: 'Có nhãn user_id (cardinality cao)', type: 'toggle', hint: 'Xem bùng nổ series' },
    {
      key: 'range',
      label: 'Khoảng truy vấn dashboard',
      type: 'select',
      options: [
        { value: '30d', label: '30 ngày' },
        { value: '1h', label: '1 giờ' },
      ],
    },
  ],
  defaults: { enc: 'gorilla', card: false, range: '30d' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Host, agent, dashboard' },
    { tone: 'net', label: 'Distributor, querier' },
    { tone: 'dns', label: 'Index nhãn' },
    { tone: 'kernel', label: 'Ingester, compactor' },
    { tone: 'hw', label: 'Block trên object storage' },
    { tone: 'ok', label: 'Rollup / kết quả tốt' },
    { tone: 'danger', label: 'Lỗi / bùng nổ series' },
  ],
};

export default lesson;
