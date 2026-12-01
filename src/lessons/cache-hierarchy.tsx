import type { ReactNode } from 'react';
import type { CodeFile, Lesson, LogEntry, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, MiniTable, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

const ROWS = 4;
const COLS = 8;
const LINE = 16; // byte
const INTS_PER_LINE = LINE / 4;
const HIT_CY = 4;
const MISS_CY = 200;

interface Way {
  valid: boolean;
  tag: number;
  line: number;
  used: number;
}
interface S {
  cur: { r: number; c: number } | null;
  res: Record<string, 'hit' | 'miss'>;
  sets: Way[][];
  hlSet: number;
  hlWay: number;
  last: 'hit' | 'miss' | null;
  evicted: number | null;
  hits: number;
  misses: number;
  cycles: number;
  level: 'reg' | 'l1' | 'l2' | 'l3' | 'ram' | 'all' | null;
  showLines: boolean;
  showAddr: boolean;
  compare: boolean;
}

const addrOf = (r: number, c: number) => (r * COLS + c) * 4;
const lineOf = (r: number, c: number) => Math.floor(addrOf(r, c) / LINE);
const lineText = (ln: number) => {
  const r = Math.floor((ln * INTS_PER_LINE) / COLS);
  const c0 = (ln * INTS_PER_LINE) % COLS;
  return `a[${r}][${c0}..${c0 + INTS_PER_LINE - 1}]`;
};
const hex2 = (n: number) => `0x${n.toString(16).toUpperCase().padStart(2, '0')}`;
const bin8 = (n: number) => n.toString(2).padStart(8, '0');

function geometry(assoc: string) {
  return assoc === '2way' ? { sets: 2, ways: 2, idxBits: 1 } : { sets: 4, ways: 1, idxBits: 2 };
}

function order(trav: string) {
  const out: { r: number; c: number }[] = [];
  if (trav === 'col') for (let c = 0; c < COLS; c++) for (let r = 0; r < ROWS; r++) out.push({ r, c });
  else for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) out.push({ r, c });
  return out;
}

function makeCache(assoc: string): Way[][] {
  const g = geometry(assoc);
  return Array.from({ length: g.sets }, () => Array.from({ length: g.ways }, () => ({ valid: false, tag: 0, line: -1, used: 0 })));
}

/** Truy cập 1 địa chỉ, sửa cache tại chỗ. */
function access(sets: Way[][], ln: number, t: number) {
  const n = sets.length;
  const index = ln % n;
  const tag = Math.floor(ln / n);
  const ways = sets[index];
  const w = ways.findIndex((x) => x.valid && x.tag === tag);
  if (w >= 0) {
    ways[w].used = t;
    return { hit: true, index, tag, way: w, evicted: null as number | null };
  }
  let victim = ways.findIndex((x) => !x.valid);
  if (victim < 0) victim = ways.reduce((best, x, i) => (x.used < ways[best].used ? i : best), 0);
  const evicted = ways[victim].valid ? ways[victim].line : null;
  ways[victim] = { valid: true, tag, line: ln, used: t };
  return { hit: false, index, tag, way: victim, evicted };
}

function runAll(trav: string, assoc: string) {
  const sets = makeCache(assoc);
  let hits = 0;
  order(trav).forEach(({ r, c }, t) => {
    if (access(sets, lineOf(r, c), t + 1).hit) hits++;
  });
  const misses = ROWS * COLS - hits;
  return { hits, misses, cycles: hits * HIT_CY + misses * MISS_CY };
}

const LAYOUT: CodeFile['variants'] = {
  go: {
    file: 'layout.go',
    source: `// layout.go: cùng phép tính, hai thứ tự duyệt
const R, C = 4, 8

var a [R][C]int32 // mảng cố định: row-major, a[r][c] ở byte (r*C + c) * 4 «array»
var sum int64

func byRow() { // duyệt theo hàng «row»
	for r := 0; r < R; r++ { «row»
		for c := 0; c < C; c++ { «row»
			sum += int64(a[r][c]) // địa chỉ tăng đều +4 byte «row,rowacc»
		}
	}
}

func byCol() { // duyệt theo cột «col»
	for c := 0; c < C; c++ { «col»
		for r := 0; r < R; r++ { «col»
			sum += int64(a[r][c]) // mỗi bước nhảy C*4 = 32 byte «col,colacc»
		}
	}
}

// Cùng lý do: []struct{X, Y, Z float32} (AoS) chỉ đọc X vẫn kéo cả Y, Z lên cache;
// struct{X, Y, Z []float32} (SoA) thì mỗi line toàn X.`,
  },
  node: {
    file: 'layout.ts',
    source: `// layout.ts: cùng phép tính, hai thứ tự duyệt
const R = 4, C = 8;
// number[][] là mảng của mảng, các hàng nằm rải rác trong heap.
// Int32Array phẳng mới liền một khối: a[r*C + c] ở byte (r*C + c) * 4
const a = new Int32Array(R * C); «array»
let sum = 0;

function byRow() {                  // duyệt theo hàng «row»
  for (let r = 0; r < R; r++) «row»
    for (let c = 0; c < C; c++) «row»
      sum += a[r * C + c];          // địa chỉ tăng đều +4 byte «row,rowacc»
}

function byCol() {                  // duyệt theo cột «col»
  for (let c = 0; c < C; c++) «col»
    for (let r = 0; r < R; r++) «col»
      sum += a[r * C + c];          // mỗi bước nhảy C*4 = 32 byte «col,colacc»
}

// Cùng lý do: mảng object {x, y, z} (AoS) chỉ đọc x vẫn kéo cả y, z lên;
// ba Float32Array xs, ys, zs (SoA) thì mỗi line toàn x.`,
  },
  java: {
    file: 'Layout.java',
    source: `// Layout.java: cùng phép tính, hai thứ tự duyệt
class Layout {
  static final int R = 4, C = 8;
  // int[][] là mảng của mảng: mỗi hàng là một object riêng trên heap.
  // Mảng phẳng mới liền một khối: a[r*C + c] ở byte (r*C + c) * 4
  static final int[] a = new int[R * C]; «array»
  static long sum = 0;

  static void byRow() {              // duyệt theo hàng «row»
    for (int r = 0; r < R; r++) «row»
      for (int c = 0; c < C; c++) «row»
        sum += a[r * C + c];         // địa chỉ tăng đều +4 byte «row,rowacc»
  }

  static void byCol() {              // duyệt theo cột «col»
    for (int c = 0; c < C; c++) «col»
      for (int r = 0; r < R; r++) «col»
        sum += a[r * C + c];         // mỗi bước nhảy C*4 = 32 byte «col,colacc»
  }
}
// Cùng lý do: Point[] (AoS) là mảng tham chiếu tới object rải rác;
// float[] xs, ys, zs (SoA) liền nhau và không có header object.`,
  },
  csharp: {
    file: 'Layout.cs',
    source: `// Layout.cs: cùng phép tính, hai thứ tự duyệt
static class Layout
{
    const int R = 4, C = 8;
    // int[,] là mảng chữ nhật thật: row-major, a[r, c] ở byte (r*C + c) * 4
    // (int[][] thì là mảng của mảng, mỗi hàng một object riêng)
    static readonly int[,] a = new int[R, C]; «array»
    static long sum;

    public static void ByRow()           // duyệt theo hàng «row»
    {
        for (int r = 0; r < R; r++) «row»
            for (int c = 0; c < C; c++) «row»
                sum += a[r, c];          // địa chỉ tăng đều +4 byte «row,rowacc»
    }

    public static void ByCol()           // duyệt theo cột «col»
    {
        for (int c = 0; c < C; c++) «col»
            for (int r = 0; r < R; r++) «col»
                sum += a[r, c];          // mỗi bước nhảy C*4 = 32 byte «col,colacc»
    }
}
// Cùng lý do: struct Point[] (AoS) chỉ đọc X vẫn kéo cả Y, Z lên cache;
// float[] Xs, Ys, Zs (SoA) thì mỗi line toàn X.`,
  },
  rust: {
    file: 'layout.rs',
    source: `// layout.rs: cùng phép tính, hai thứ tự duyệt
const R: usize = 4;
const C: usize = 8;

// mảng cố định: row-major, a[r][c] ở byte (r*C + c) * 4
// (Vec<Vec<i32>> thì mỗi hàng là một khối heap riêng)
static A: [[i32; C]; R] = [[0; C]; R]; «array»

fn by_row() -> i64 {                 // duyệt theo hàng «row»
    let mut sum = 0; «row»
    for r in 0..R { «row»
        for c in 0..C { «row»
            sum += A[r][c] as i64;   // địa chỉ tăng đều +4 byte «row,rowacc»
        }
    }
    sum
}

fn by_col() -> i64 {                 // duyệt theo cột «col»
    let mut sum = 0; «col»
    for c in 0..C { «col»
        for r in 0..R { «col»
            sum += A[r][c] as i64;   // mỗi bước nhảy C*4 = 32 byte «col,colacc»
        }
    }
    sum
}
// Cùng lý do: Vec<Point> (AoS) chỉ đọc x vẫn kéo cả y, z lên cache;
// struct { xs: Vec<f32>, ys: Vec<f32> } (SoA) thì mỗi line toàn x.`,
  },
};

const CACHE: CodeFile['variants'] = {
  go: {
    file: 'cache.go',
    source: `// cache.go: phần cứng tra cache thế nào (mô phỏng)
const LineSize = 16 // byte mỗi cache line

type Way struct {
	Valid         bool
	Tag, LastUsed int
}

func Access(sets [][]Way, addr, now int) string {
	offset := addr % LineSize // vị trí byte trong line «split»
	line := addr / LineSize   // số hiệu line trong RAM «split»
	index := line % len(sets) // line này chỉ được vào set này «split»
	tag := line / len(sets)   // phân biệt các line cùng set «split»
	_ = offset                // offset chỉ dùng khi lấy byte ra khỏi line
	ways := sets[index]
	for i := range ways {
		if ways[i].Valid && ways[i].Tag == tag { «hit»
			ways[i].LastUsed = now «hit»
			return "HIT" // ~4 chu kỳ «hit»
		}
	}
	// MISS: chọn ô trống, nếu hết thì đuổi ô lâu chưa dùng nhất (LRU)
	v := 0 «evict»
	for i := range ways { «evict»
		if !ways[i].Valid || (ways[v].Valid && ways[i].LastUsed < ways[v].LastUsed) { «evict»
			v = i «evict»
		}
	}
	ways[v] = Way{Valid: true, Tag: tag, LastUsed: now} «evict»
	return "MISS" // nạp nguyên line từ RAM: ~200 chu kỳ «evict»
}
`,
  },
  node: {
    file: 'cache.ts',
    source: `// cache.ts: phần cứng tra cache thế nào (mô phỏng)
const LINE = 16; // byte mỗi cache line

interface Way { valid: boolean; tag: number; lastUsed: number }

export function access(sets: Way[][], addr: number, now: number): "HIT" | "MISS" {
  const offset = addr % LINE;                 // vị trí byte trong line «split»
  const line = Math.floor(addr / LINE);       // số hiệu line trong RAM «split»
  const index = line % sets.length;           // line này chỉ được vào set này «split»
  const tag = Math.floor(line / sets.length); // phân biệt các line cùng set «split»
  const ways = sets[index];
  const hit = ways.find((w) => w.valid && w.tag === tag); «hit»
  if (hit) { hit.lastUsed = now; return "HIT"; } // ~4 chu kỳ «hit»
  // MISS: chọn ô trống, nếu hết thì đuổi ô lâu chưa dùng nhất (LRU)
  const victim = ways.reduce((a, b) => «evict»
    !a.valid ? a : !b.valid || b.lastUsed < a.lastUsed ? b : a); «evict»
  Object.assign(victim, { valid: true, tag, lastUsed: now }); «evict»
  return "MISS"; // nạp nguyên line từ RAM: ~200 chu kỳ «evict»
}
`,
  },
  java: {
    file: 'Cache.java',
    source: `// Cache.java: phần cứng tra cache thế nào (mô phỏng)
final class Cache {
  static final int LINE = 16; // byte mỗi cache line
  static final class Way { boolean valid; int tag; long lastUsed; }

  private final Way[][] sets;
  Cache(Way[][] sets) { this.sets = sets; }

  String access(int addr, long now) {
    int offset = addr % LINE;       // vị trí byte trong line «split»
    int line = addr / LINE;         // số hiệu line trong RAM «split»
    int index = line % sets.length; // line này chỉ được vào set này «split»
    int tag = line / sets.length;   // phân biệt các line cùng set «split»
    Way[] ways = sets[index];
    for (Way w : ways) {
      if (w.valid && w.tag == tag) { «hit»
        w.lastUsed = now; «hit»
        return "HIT"; // ~4 chu kỳ «hit»
      }
    }
    // MISS: chọn ô trống, nếu hết thì đuổi ô lâu chưa dùng nhất (LRU)
    Way victim = Arrays.stream(ways) «evict»
        .min(Comparator.comparing((Way w) -> w.valid).thenComparingLong(w -> w.lastUsed)).orElseThrow(); «evict»
    victim.valid = true; victim.tag = tag; victim.lastUsed = now; «evict»
    return "MISS"; // nạp nguyên line từ RAM: ~200 chu kỳ «evict»
  }
}
`,
  },
  csharp: {
    file: 'Cache.cs',
    source: `// Cache.cs: phần cứng tra cache thế nào (mô phỏng)
public sealed class Way { public bool Valid; public int Tag; public long LastUsed; }

public sealed class Cache(Way[][] sets)
{
    const int Line = 16; // byte mỗi cache line

    public string Access(int addr, long now)
    {
        int offset = addr % Line;       // vị trí byte trong line «split»
        int line = addr / Line;         // số hiệu line trong RAM «split»
        int index = line % sets.Length; // line này chỉ được vào set này «split»
        int tag = line / sets.Length;   // phân biệt các line cùng set «split»
        Way[] ways = sets[index];
        var hit = Array.Find(ways, w => w.Valid && w.Tag == tag); «hit»
        if (hit is not null) { hit.LastUsed = now; return "HIT"; } // ~4 chu kỳ «hit»
        // MISS: chọn ô trống, nếu hết thì đuổi ô lâu chưa dùng nhất (LRU)
        var victim = ways.OrderBy(w => w.Valid).ThenBy(w => w.LastUsed).First(); «evict»
        (victim.Valid, victim.Tag, victim.LastUsed) = (true, tag, now); «evict»
        return "MISS"; // nạp nguyên line từ RAM: ~200 chu kỳ «evict»
    }
}
`,
  },
  rust: {
    file: 'cache.rs',
    source: `// cache.rs: phần cứng tra cache thế nào (mô phỏng)
const LINE: usize = 16; // byte mỗi cache line

#[derive(Clone, Default)]
struct Way { valid: bool, tag: usize, last_used: u64 }

fn access(sets: &mut [Vec<Way>], addr: usize, now: u64) -> &'static str {
    let _offset = addr % LINE;    // vị trí byte trong line «split»
    let line = addr / LINE;       // số hiệu line trong RAM «split»
    let index = line % sets.len(); // line này chỉ được vào set này «split»
    let tag = line / sets.len();   // phân biệt các line cùng set «split»
    let ways = &mut sets[index];
    if let Some(w) = ways.iter_mut().find(|w| w.valid && w.tag == tag) { «hit»
        w.last_used = now; «hit»
        return "HIT"; // ~4 chu kỳ «hit»
    }
    // MISS: chọn ô trống (valid=false đứng trước), nếu hết thì đuổi ô lâu chưa dùng nhất (LRU)
    let victim = ways.iter_mut().min_by_key(|w| (w.valid, w.last_used)).unwrap(); «evict»
    *victim = Way { valid: true, tag, last_used: now }; «evict»
    "MISS" // nạp nguyên line từ RAM: ~200 chu kỳ «evict»
}
`,
  },
};

function build(inputs: Record<string, unknown>) {
  const trav = String(inputs.order ?? 'row') === 'col' ? 'col' : 'row';
  const assoc = String(inputs.assoc ?? 'direct') === '2way' ? '2way' : 'direct';
  const seq = order(trav);
  const cname = assoc === '2way' ? '2-way set associative (2 set × 2 way)' : 'direct-mapped (4 set × 1 way)';
  const loopLines = trav === 'row' ? '@row' : '@col';
  const accLine = trav === 'row' ? '@rowacc' : '@colacc';

  const r = recorder<S>({
    cur: null,
    res: {},
    sets: makeCache(assoc),
    hlSet: -1,
    hlWay: -1,
    last: null,
    evicted: null,
    hits: 0,
    misses: 0,
    cycles: 0,
    level: null,
    showLines: false,
    showAddr: false,
    compare: false,
  });
  const s = r.state;

  r.step(
    {
      title: 'Bộ nhớ là một kim tự tháp: nhanh thì nhỏ, lớn thì chậm',
      note: (
        <>
          <p>
            CPU chạy một lệnh cộng trong 1 chu kỳ, nhưng lấy dữ liệu từ <b>RAM mất khoảng 200–300 chu kỳ</b> (~60–100 ns). Nếu lần nào
            cũng chờ RAM, CPU sẽ ngồi chơi gần hết thời gian. (Các con số độ trễ trong bài là gần đúng, tuỳ đời CPU; mô phỏng lấy tròn
            miss = 200 chu kỳ.)
          </p>
          <p>
            Giải pháp là các tầng <b>cache</b> bằng SRAM nằm ngay trên chip: L1 nhỏ nhưng chỉ ~4 chu kỳ, L2, L3 lớn dần và chậm dần. Dữ
            liệu hay dùng được giữ ở tầng gần CPU.
          </p>
        </>
      ),
      log: log.os('L1 ~4 · L2 ~12 · L3 ~40 · RAM ~200 chu kỳ'),
    },
    () => {
      s.level = 'all';
    },
  );

  r.step(
    {
      title: 'Cache không chép từng byte mà chép cả "line"',
      note: (
        <>
          <p>
            Đơn vị trao đổi giữa RAM và cache là <b>cache line</b>: một khối byte liền nhau (CPU thật: 64 B; ở đây thu nhỏ còn{' '}
            <b>16 B = 4 số int</b> để dễ vẽ). Đọc 1 int thì cả line chứa nó được kéo lên.
          </p>
          <p>
            Cược của phần cứng: <b>tính cục bộ không gian</b> (đã đọc ô này thì sắp đọc ô bên cạnh) và <b>cục bộ thời gian</b> (vừa dùng
            thì sắp dùng lại).
          </p>
        </>
      ),
      log: log.os(`cache line = ${LINE} B (${INTS_PER_LINE} int)`),
    },
    () => {
      s.level = null;
      s.showLines = true;
    },
  );

  r.step(
    {
      title: 'Mảng 2 chiều nằm trong RAM theo hàng (row-major)',
      note: (
        <>
          <p>
            RAM là một dãy byte một chiều. Mảng 2 chiều cố định (C, Go <code>[4][8]int32</code>, Rust <code>[[i32; 8]; 4]</code>, C#{' '}
            <code>int[,]</code>, NumPy mặc định) xếp <b>hết hàng 0 rồi tới hàng 1</b> (row-major): <code>a[r][c]</code> nằm ở byte{' '}
            <code>(r·8 + c)·4</code>. Java <code>int[][]</code>, JS <code>number[][]</code>, Go <code>[][]int</code> dùng "mảng của mảng":
            mỗi hàng là một mảng liền nhau riêng, nên duyệt theo hàng vẫn là cách đúng (code mẫu Java/Node dùng mảng phẳng{' '}
            <code>a[r*8 + c]</code> để có đúng bố cục này). Fortran, MATLAB, R thì ngược lại (column-major).
          </p>
          <p>Mỗi hàng 8 int = 32 B = đúng 2 cache line. Màu nền trong hình cho biết ô nào chung line.</p>
        </>
      ),
      code: 'layout:@array',
    },
    () => {},
  );

  r.step(
    {
      title: `L1 mô phỏng: 4 line, ${assoc === '2way' ? '2-way' : 'direct-mapped'}`,
      note:
        assoc === '2way' ? (
          <>
            <p>
              Cache 4 line chia thành <b>2 set, mỗi set 2 ô (way)</b>. Line số n chỉ được vào set <code>n mod 2</code>, nhưng chọn ô nào
              trong set cũng được. Set đầy thì đuổi ô <b>lâu chưa dùng nhất</b> (LRU).
            </p>
            <p>
              Địa chỉ tách thành: <b>offset</b> 4 bit (byte nào trong line 16 B), <b>index</b> 1 bit (set nào), <b>tag</b> (còn lại, để
              biết line nào đang nằm trong ô).
            </p>
            <p className="muted">
              Để đơn giản, ta chỉ mô phỏng L1 và coi ma trận rất lớn (như ma trận thật hàng triệu phần tử), nên mỗi miss ở L1 đi thẳng tới
              RAM.
            </p>
          </>
        ) : (
          <>
            <p>
              Cache 4 line, <b>direct-mapped</b>: line số n <i>chỉ</i> được vào ô <code>n mod 4</code>. Tra cứu rất nhanh (chỉ xem 1 ô)
              nhưng hai line cùng ô sẽ đá nhau ra (conflict).
            </p>
            <p>
              Địa chỉ tách thành: <b>offset</b> 4 bit (byte nào trong line 16 B), <b>index</b> 2 bit (ô nào), <b>tag</b> (còn lại, để biết
              line nào đang nằm trong ô).
            </p>
            <p className="muted">
              Để đơn giản, ta chỉ mô phỏng L1 và coi ma trận rất lớn (như ma trận thật hàng triệu phần tử), nên mỗi miss ở L1 đi thẳng tới
              RAM.
            </p>
          </>
        ),
      code: 'cache:@split',
      log: log.os(`L1: ${cname}`),
    },
    () => {
      s.showAddr = true;
    },
  );

  r.step(
    {
      title: trav === 'row' ? 'Duyệt theo hàng: bước nhảy 4 byte' : 'Duyệt theo cột: bước nhảy 32 byte',
      note:
        trav === 'row' ? (
          <p>
            Vòng ngoài chạy theo hàng, vòng trong theo cột: các địa chỉ liên tiếp nhau, tăng đều 4 byte. Đúng kiểu truy cập mà cache
            line "đặt cược".
          </p>
        ) : (
          <p>
            Vòng ngoài chạy theo cột, vòng trong theo hàng: từ <code>a[0][c]</code> sang <code>a[1][c]</code> nhảy 32 byte, tức là{' '}
            <b>sang line khác</b> mỗi lần. Ba int còn lại trong line vừa nạp chưa được dùng ngay.
          </p>
        ),
      code: `layout:${loopLines}`,
    },
    () => {},
  );

  /* ---------- Truy cập ---------- */
  const detailed = 8;
  let t = 0;
  const doAccess = (i: number) => {
    const { r: rr, c } = seq[i];
    const ln = lineOf(rr, c);
    t++;
    const res = access(s.sets, ln, t);
    s.cur = { r: rr, c };
    s.res[`${rr},${c}`] = res.hit ? 'hit' : 'miss';
    s.hlSet = res.index;
    s.hlWay = res.way;
    s.last = res.hit ? 'hit' : 'miss';
    s.evicted = res.evicted;
    if (res.hit) {
      s.hits++;
      s.cycles += HIT_CY;
    } else {
      s.misses++;
      s.cycles += MISS_CY;
    }
    s.level = res.hit ? 'l1' : 'ram';
    return { ...res, ln };
  };

  let firstHit = true;
  let firstEvict = true;
  for (let i = 0; i < detailed; i++) {
    const { r: rr, c } = seq[i];
    const ln = lineOf(rr, c);
    const addr = addrOf(rr, c);
    // xem trước để viết note
    const probe = access(structuredClone(s.sets), ln, t + 1);
    const notes: ReactNode[] = [];
    if (probe.hit) {
      notes.push(
        <p key="h">
          <b style={{ color: 'var(--c-ok)' }}>HIT.</b> Địa chỉ {addr} ({hex2(addr)}) thuộc line {ln}; set {probe.index} đang giữ line này
          {firstHit ? ' vì nó đã được kéo lên cùng ô trước đó' : ''}. Chỉ tốn ~{HIT_CY} chu kỳ.
        </p>,
      );
      firstHit = false;
    } else {
      notes.push(
        <p key="m">
          <b style={{ color: 'var(--c-danger)' }}>MISS.</b> Địa chỉ {addr} ({hex2(addr)}) thuộc line {ln} → index {probe.index}, tag{' '}
          {probe.tag}. Không có trong cache: CPU phải chờ ~{MISS_CY} chu kỳ để kéo cả line <code>{lineText(ln)}</code> từ RAM.
        </p>,
      );
      if (probe.evicted !== null) {
        notes.push(
          <p key="e">
            Set {probe.index} đã đầy nên line {probe.evicted} (<code>{lineText(probe.evicted)}</code>) bị <b>đuổi ra</b>
            {firstEvict ? ' dù 3 int của nó còn chưa kịp dùng. Lần sau cần lại thì lại miss.' : '.'}
          </p>,
        );
        firstEvict = false;
      }
    }
    const lg: LogEntry = probe.hit ? log.ok(`a[${rr}][${c}] ${hex2(addr)}: HIT`) : log.warn(`a[${rr}][${c}] ${hex2(addr)}: MISS → nạp line ${ln}`);
    r.step(
      {
        title: `a[${rr}][${c}]: ${probe.hit ? 'HIT' : 'MISS'}`,
        note: <>{notes}</>,
        code: probe.hit ? 'cache:@hit' : 'cache:@evict',
        log: lg,
      },
      () => {
        doAccess(i);
      },
    );
  }

  // gom phần còn lại theo hàng (row) hoặc theo cột (col)
  const per = trav === 'row' ? COLS : ROWS;
  for (let start = detailed; start < seq.length; start += per) {
    const end = Math.min(seq.length, start + per);
    let h = 0;
    let m = 0;
    const first = seq[start];
    const groupName = trav === 'row' ? `hàng ${first.r}` : `cột ${first.c}`;
    // mô phỏng thử trên bản sao để biết số hit/miss
    const copy = structuredClone(s.sets);
    let tt = t;
    for (let i = start; i < end; i++) {
      tt++;
      if (access(copy, lineOf(seq[i].r, seq[i].c), tt).hit) h++;
      else m++;
    }
    r.step(
      {
        title: `Cả ${groupName}: ${m} miss, ${h} hit`,
        note:
          trav === 'row' ? (
            <p>
              {groupName[0].toUpperCase() + groupName.slice(1)} gồm 2 line: mỗi line miss đúng 1 lần ở int đầu tiên, 3 int sau đều hit.
              Mẫu lặp lại đều đặn: 1 miss, 3 hit. Phần cứng còn có <b>prefetcher</b> đoán trước line kế tiếp nên thực tế còn tốt hơn.
            </p>
          ) : (
            <p>
              {groupName[0].toUpperCase() + groupName.slice(1)}: 4 phần tử nằm ở 4 line khác nhau ({[0, 1, 2, 3].map((rr) => lineOf(rr, first.c)).join(', ')}).{' '}
              {m === end - start
                ? 'Các line này đã bị đuổi ra trước khi được dùng lại, nên lần nào cũng miss. Cache càng nhỏ so với bước nhảy, kịch bản này càng tệ.'
                : `Có ${h} lần hit nhờ line còn nằm lại trong cache.`}
            </p>
          ),
        code: `layout:${accLine}`,
        log: log.app(`${groupName}: ${m} miss, ${h} hit`),
      },
      () => {
        for (let i = start; i < end; i++) doAccess(i);
        t = tt;
        s.cur = null;
        s.level = null;
        s.evicted = null;
      },
    );
  }

  const me = runAll(trav, assoc);
  const other = runAll(trav === 'row' ? 'col' : 'row', assoc);
  const rate = (me.hits / seq.length) * 100;
  r.step(
    {
      title: `Tổng: ${me.hits} hit, ${me.misses} miss (hit rate ${rate.toFixed(0)}%)`,
      note: (
        <>
          <p>
            32 lần đọc tốn khoảng <b>{me.cycles}</b> chu kỳ chờ bộ nhớ ({me.hits} × {HIT_CY} + {me.misses} × {MISS_CY}). Cùng mảng, cùng
            cache, duyệt theo {trav === 'row' ? 'cột' : 'hàng'} thì tốn {other.cycles} chu kỳ:{' '}
            {trav === 'row' ? 'chậm hơn' : 'nhanh hơn'} <b>{(Math.max(me.cycles, other.cycles) / Math.min(me.cycles, other.cycles)).toFixed(1)} lần</b>.
          </p>
          <p>
            Hai vòng lặp làm <b>đúng cùng một phép tính</b>, chỉ khác thứ tự. Với ma trận thật vài nghìn × vài nghìn (lớn hơn cả L3), chênh
            lệch đo được thường 3–10 lần.
          </p>
        </>
      ),
      log: log.ok(`${trav}: ${me.cycles} chu kỳ · ${trav === 'row' ? 'col' : 'row'}: ${other.cycles} chu kỳ`),
    },
    () => {
      s.compare = true;
      s.cur = null;
      s.hlSet = -1;
      s.hlWay = -1;
      s.last = null;
      s.level = null;
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Cache hoạt động theo <b>line</b>, nên truy cập tuần tự gần như miễn phí, còn nhảy cóc làm phí phần lớn dữ liệu đã nạp. Code
            nhanh là code đi theo đúng thứ tự dữ liệu nằm trong bộ nhớ.
          </p>
          <p>
            Thử đổi <b>Thứ tự duyệt</b> và <b>Kiểu cache</b> trong Inputs. Với duyệt theo cột, 2-way vẫn không cứu được vì 4 line cần dùng
            đều rơi vào cùng một set: đó là <b>conflict miss</b>. Thêm về bộ nhớ ảo: bài <a href="#/lesson/virtual-memory">Virtual memory</a>.
          </p>
        </>
      ),
      code: `layout:${loopLines}`,
      log: log.ok(`hit rate ${rate.toFixed(0)}%`),
    },
    () => {},
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const LEVELS: { k: S['level']; title: string; sub: string; tone: Tone }[] = [
  { k: 'reg', title: 'Thanh ghi', sub: '~1 chu kỳ · vài trăm B', tone: 'app' },
  { k: 'l1', title: 'L1 cache', sub: '~4 chu kỳ · 32–48 KB', tone: 'ok' },
  { k: 'l2', title: 'L2 cache', sub: '~12 chu kỳ · 1–2 MB', tone: 'net' },
  { k: 'l3', title: 'L3 cache', sub: '~40 chu kỳ · 16–64 MB', tone: 'kernel' },
  { k: 'ram', title: 'RAM', sub: '~200 chu kỳ · vài chục GB', tone: 'danger' },
];

const MX = 262;
const MY = 98;
const CS = 40;
const cellX = (c: number) => MX + c * (CS + 2);
const cellY = (r: number) => MY + r * (CS + 2);

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const trav = String(inputs.order ?? 'row') === 'col' ? 'col' : 'row';
  const assoc = String(inputs.assoc ?? 'direct') === '2way' ? '2way' : 'direct';
  const g = geometry(assoc);
  const cur = s.cur;
  const addr = cur ? addrOf(cur.r, cur.c) : null;
  const ln = cur ? lineOf(cur.r, cur.c) : null;
  const curLines = s.sets.flat().filter((w) => w.valid).map((w) => w.line);

  const levelOn = (k: S['level']) => s.level === 'all' || s.level === k || (s.level === 'ram' && (k === 'l1' || k === 'reg')) || (s.level === 'l1' && k === 'reg');

  return (
    <Stage label="Phân cấp cache">
      {/* Kim tự tháp */}
      {LEVELS.map((lv, i) => {
        const y = 46 + i * 96;
        const inset = i * 8;
        return (
          <g key={lv.title}>
            <Box x={20 + inset} y={y} w={210 - inset * 2} h={82} title={lv.title} sub={lv.sub} tone={lv.tone} active={levelOn(lv.k)} dim={s.level !== null && !levelOn(lv.k)} />
            {lv.k === 'l1' && (
              <text x={32 + inset} y={y + 64} fontSize={12} style={{ fill: 'var(--muted)' }}>
                (mô phỏng: 4 line × 16 B)
              </text>
            )}
            {i < 4 && <Wire from={[125, y + 82]} to={[125, y + 96]} tone="muted" active={s.level === 'ram' && i >= 1} arrow={s.level === 'ram' ? 'start' : 'none'} />}
          </g>
        );
      })}

      {/* Ma trận */}
      <Box x={250} y={46} w={356} h={232} title="a[4][8] · int32" sub={trav === 'row' ? 'duyệt theo hàng →' : 'duyệt theo cột ↓'} tone="app" />
      {Array.from({ length: ROWS }).map((_, r) =>
        Array.from({ length: COLS }).map((__, c) => {
          const lnx = lineOf(r, c);
          const res = s.res[`${r},${c}`];
          const isCur = cur && cur.r === r && cur.c === c;
          const inCache = curLines.includes(lnx);
          const tone: Tone = res === 'hit' ? 'ok' : res === 'miss' ? 'danger' : lnx % 2 ? 'dns' : 'app';
          return (
            <g key={`${r}${c}`} className={`tone-${tone}`}>
              <rect
                x={cellX(c)}
                y={cellY(r)}
                width={CS}
                height={CS}
                rx={5}
                style={{
                  fill: s.showLines || res ? 'var(--tone-bg)' : 'transparent',
                  stroke: isCur ? 'var(--c-kernel)' : 'var(--tone)',
                  strokeWidth: isCur ? 3.5 : inCache ? 2 : 1,
                  transition: 'all .3s',
                }}
              />
              <text x={cellX(c) + 4} y={cellY(r) + 12} fontSize={9} className="mono" style={{ fill: 'var(--muted)' }}>
                {r},{c}
              </text>
              {res && (
                <text x={cellX(c) + CS / 2} y={cellY(r) + 31} textAnchor="middle" fontSize={14} fontWeight={700} className="mono" style={{ fill: 'var(--tone)' }}>
                  {res === 'hit' ? 'H' : 'M'}
                </text>
              )}
            </g>
          );
        }),
      )}
      {s.showLines &&
        Array.from({ length: (ROWS * COLS) / INTS_PER_LINE }).map((_, l) => {
          const r = Math.floor((l * INTS_PER_LINE) / COLS);
          const c0 = (l * INTS_PER_LINE) % COLS;
          return (
            <rect
              key={l}
              x={cellX(c0) - 2}
              y={cellY(r) - 2}
              width={INTS_PER_LINE * (CS + 2) + 2}
              height={CS + 4}
              rx={7}
              style={{ fill: 'none', stroke: 'var(--line-2)', strokeWidth: 1.4, strokeDasharray: '5 3' }}
            />
          );
        })}

      {/* Dải RAM */}
      {s.showLines && (
        <>
          <text x={250} y={300} fontSize={13} style={{ fill: 'var(--muted)' }}>
            RAM: 8 line liền nhau, mỗi line 16 B = 4 int
          </text>
          {Array.from({ length: 8 }).map((_, l) => {
            const on = ln === l;
            const inC = curLines.includes(l);
            return (
              <g key={l} className={`tone-${on ? 'kernel' : inC ? 'ok' : l % 2 ? 'dns' : 'app'}`}>
                <rect x={250 + l * 44.5} y={308} width={42} height={38} rx={5} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: on ? 2.5 : 1 }} />
                <text x={250 + l * 44.5 + 21} y={324} textAnchor="middle" fontSize={11} fontWeight={700} className="mono">
                  L{l}
                </text>
                <text x={250 + l * 44.5 + 21} y={339} textAnchor="middle" fontSize={9} className="mono" style={{ fill: 'var(--muted)' }}>
                  {hex2(l * LINE)}
                </text>
              </g>
            );
          })}
        </>
      )}

      {/* Địa chỉ */}
      <Box x={250} y={360} w={356} h={170} title="Địa chỉ → tag | index | offset" tone="kernel" dim={!s.showAddr} />
      {s.showAddr && !cur && (
        <text x={266} y={420} fontSize={13} style={{ fill: 'var(--muted)' }}>
          {s.compare ? '(đã duyệt xong)' : '(chưa truy cập)'}
        </text>
      )}
      {s.showAddr && cur && addr !== null && ln !== null && (
        <>
          <text x={266} y={414} fontSize={13} className="mono">
            a[{cur.r}][{cur.c}] → ({cur.r}·8+{cur.c})·4 = {addr} = {hex2(addr)}
          </text>
          <AddrBits addr={addr} idxBits={g.idxBits === 2 ? 2 : 1} />
          <text x={266} y={492} fontSize={13} className="mono">
            line {ln} → set {ln % g.sets} · tag {Math.floor(ln / g.sets)}
          </text>
          <text x={266} y={516} fontSize={14} fontWeight={700} className={`mono tone-${s.last === 'hit' ? 'ok' : 'danger'}`} style={{ fill: 'var(--tone)' }}>
            {s.last === 'hit' ? `HIT · ${HIT_CY} chu kỳ` : `MISS · ${MISS_CY} chu kỳ${s.evicted !== null ? ` · đuổi L${s.evicted}` : ''}`}
          </text>
        </>
      )}

      {/* Cache */}
      <Html x={624} y={46} w={316} h={206}>
        <MiniTable
          title={`L1: ${assoc === '2way' ? '2-way, 2 set × 2 way, LRU' : 'direct-mapped, 4 set'}`}
          tone="ok"
          head={['set', 'way', 'tag', 'dữ liệu']}
          rows={s.sets.flatMap((ways, si) =>
            ways.map((w, wi) => [si, wi, w.valid ? w.tag : '-', w.valid ? `L${w.line}: ${lineText(w.line)}` : '(trống)']),
          )}
          highlight={s.hlSet >= 0 ? [s.hlSet * g.ways + s.hlWay] : []}
        />
      </Html>

      {/* Thống kê */}
      <Box x={624} y={264} w={316} h={266} title="Thống kê" tone="app" />
      <text x={640} y={320} fontSize={15} className="mono">
        hit: {s.hits} · miss: {s.misses}
      </text>
      <text x={640} y={346} fontSize={15} className="mono">
        hit rate: {s.hits + s.misses ? `${((s.hits / (s.hits + s.misses)) * 100).toFixed(0)}%` : '-'}
      </text>
      <text x={640} y={372} fontSize={15} className="mono">
        chu kỳ chờ bộ nhớ: {s.cycles}
      </text>
      {s.compare ? (
        <CompareBars assoc={assoc} trav={trav} />
      ) : (
        <text x={640} y={404} fontSize={12} style={{ fill: 'var(--muted)' }}>
          hit = {HIT_CY} chu kỳ (L1) · miss = {MISS_CY} chu kỳ (RAM)
        </text>
      )}
    </Stage>
  );
}

function AddrBits({ addr, idxBits }: { addr: number; idxBits: number }) {
  const b = bin8(addr);
  const tagBits = 8 - 4 - idxBits;
  const parts: { text: string; tone: Tone; label: string }[] = [
    { text: b.slice(0, tagBits), tone: 'dns', label: 'tag' },
    { text: b.slice(tagBits, tagBits + idxBits), tone: 'kernel', label: 'index' },
    { text: b.slice(4), tone: 'app', label: 'offset' },
  ];
  let x = 266;
  return (
    <>
      {parts.map((p) => {
        const w = p.text.length * 14 + 10;
        const g = (
          <g key={p.label} className={`tone-${p.tone}`}>
            <rect x={x} y={428} width={w} height={26} rx={5} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
            <text x={x + w / 2} y={446} textAnchor="middle" fontSize={15} fontWeight={700} className="mono" style={{ fill: 'var(--tone)', letterSpacing: 3 }}>
              {p.text}
            </text>
            <text x={x + w / 2} y={470} textAnchor="middle" fontSize={11} style={{ fill: 'var(--tone)' }}>
              {p.label}
            </text>
          </g>
        );
        x += w + 6;
        return g;
      })}
    </>
  );
}

function CompareBars({ assoc, trav }: { assoc: string; trav: string }) {
  const row = runAll('row', assoc);
  const col = runAll('col', assoc);
  const max = Math.max(row.cycles, col.cycles);
  return (
    <>
      <text x={640} y={404} fontSize={13} fontWeight={700}>
        So sánh (cùng cache):
      </text>
      {[
        { k: 'row', label: 'theo hàng', v: row },
        { k: 'col', label: 'theo cột', v: col },
      ].map((it, i) => {
        const y = 418 + i * 52;
        const w = (220 * it.v.cycles) / max;
        const tone: Tone = it.v.cycles === max ? 'danger' : 'ok';
        return (
          <g key={it.k} className={`tone-${tone}`}>
            <text x={640} y={y + 12} fontSize={12} style={{ fill: 'var(--text)', fontWeight: it.k === trav ? 700 : 400 }}>
              {it.label}: {it.v.hits} hit / {it.v.misses} miss
            </text>
            <rect x={640} y={y + 18} width={w} height={14} rx={7} style={{ fill: 'var(--tone)' }} />
            <text x={640 + w + 6} y={y + 30} fontSize={12} className="mono" style={{ fill: 'var(--tone)' }}>
              {it.v.cycles}
            </text>
          </g>
        );
      })}
    </>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần cache?</h2>
      <p>
        Trong 30 năm, CPU nhanh lên hàng nghìn lần còn độ trễ RAM chỉ giảm vài lần. Khoảng cách đó gọi là <b>memory wall</b>. Cache là các
        tầng bộ nhớ nhỏ, nhanh, đặt gần lõi CPU để giữ dữ liệu sắp dùng. Một chương trình "chậm" thường không phải do tính toán nhiều
        mà do chờ bộ nhớ.
      </p>

      <h2>Cách hoạt động</h2>
      <p className="muted">Số liệu điển hình cho CPU máy chủ/desktop x86 vài năm gần đây, chỉ để so bậc độ lớn; mỗi đời CPU một khác.</p>
      <table>
        <thead>
          <tr>
            <th>Tầng</th>
            <th>Dung lượng (điển hình)</th>
            <th>Độ trễ (gần đúng)</th>
            <th>Ghi chú</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>L1</td>
            <td>32–48 KB mỗi lõi</td>
            <td>~4–5 chu kỳ (~1 ns)</td>
            <td>Tách L1 lệnh và L1 dữ liệu</td>
          </tr>
          <tr>
            <td>L2</td>
            <td>256 KB–2 MB mỗi lõi</td>
            <td>~12–15 chu kỳ (~4 ns)</td>
            <td></td>
          </tr>
          <tr>
            <td>L3</td>
            <td>16–64 MB, dùng chung</td>
            <td>~40–60 chu kỳ (~10–20 ns)</td>
            <td>Chia sẻ giữa các lõi</td>
          </tr>
          <tr>
            <td>RAM</td>
            <td>GB</td>
            <td>~200–300 chu kỳ (~60–100 ns)</td>
            <td>Đọc theo line 64 B</td>
          </tr>
        </tbody>
      </table>
      <ul>
        <li>
          <b>Cache line</b>: đơn vị nạp, 64 B trên x86 và hầu hết ARM (Apple M dùng 128 B). Địa chỉ chia thành tag | index | offset.
        </li>
        <li>
          <b>Direct-mapped</b>: mỗi line có đúng 1 chỗ. <b>N-way set associative</b>: N chỗ trong một set, đuổi theo LRU (xấp xỉ). L1 thật
          thường 8–12 way.
        </li>
        <li>
          Ba loại miss: <b>compulsory</b> (lần đầu), <b>capacity</b> (cache quá nhỏ), <b>conflict</b> (nhiều line tranh cùng set). Duyệt
          theo cột trong mô phỏng là conflict miss: một cache 4 line <i>fully associative</i> sẽ giữ đủ 4 line của một cột và hit ở cột
          kế tiếp.
        </li>
        <li>
          Nhiều lõi cùng đọc một line thì mỗi lõi giữ một bản; khi một lõi ghi, phần cứng (giao thức coherence, như MESI) huỷ các bản ở lõi
          khác. Đây là gốc của false sharing bên dưới.
        </li>
      </ul>

      <h2>Từ nano giây tới mili giây: đặt cache CPU cạnh I/O</h2>
      <table>
        <thead>
          <tr>
            <th>Thao tác</th>
            <th>Độ trễ gần đúng</th>
            <th>CPU làm gì trong lúc chờ</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Đọc L1 / RAM</td>
            <td>~1 ns / ~100 ns</td>
            <td>Lõi đứng chờ (stall); OS vẫn tính là CPU bận</td>
          </tr>
          <tr>
            <td>Đọc SSD NVMe</td>
            <td>~20–100 µs</td>
            <td rowSpan={3}>Thread bị chặn trong system call, OS cho thread khác chạy: chờ I/O không tốn CPU</td>
          </tr>
          <tr>
            <td>Round trip trong cùng datacenter (Redis GET, query DB đơn giản)</td>
            <td>~0.2–1 ms</td>
          </tr>
          <tr>
            <td>Round trip xuyên lục địa</td>
            <td>~100–150 ms</td>
          </tr>
        </tbody>
      </table>
      <p>
        Một lần gọi Redis qua mạng chậm hơn đọc RAM cục bộ cỡ vạn lần. Vì vậy với dữ liệu nóng, ít đổi (config, feature flag), cache
        ngay trong process (in-memory, LRU có TTL) nhanh hơn hẳn Redis; đổi lại mỗi instance có một bản và phải tự lo làm mới.
      </p>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>"Độ phức tạp O(n) như nhau thì tốc độ như nhau." Hai vòng lặp O(n²) ở đây chênh nhau nhiều lần chỉ vì thứ tự truy cập.</li>
        <li>
          "Linked list và array như nhau khi duyệt." Linked list nhảy lung tung trong heap, mỗi node có thể là một cache miss; array
          tuần tự hưởng trọn cache line và prefetcher.
        </li>
        <li>
          <b>False sharing</b>: hai thread ghi hai biến khác nhau nhưng chung một cache line, các lõi giành line qua lại liên tục. Hay
          gặp với mảng bộ đếm theo thread; cách sửa là đệm (padding) cho mỗi biến một line riêng (Java có <code>@Contended</code>, các
          thư viện như LMAX Disruptor tự đệm).
        </li>
      </ul>

      <h2>Cache CPU ảnh hưởng thế nào tới code backend</h2>
      <ul>
        <li>
          <b>Chọn cấu trúc dữ liệu</b>: mảng/slice liền nhau thường thắng linked list, kể cả khi lý thuyết nói chèn giữa list rẻ hơn,
          vì phần lớn thời gian là duyệt. Hash map kiểu open addressing (Go map, Rust HashMap, Abseil Swiss table) cũng nhờ vậy mà nhanh.
        </li>
        <li>
          <b>Boxing trong Java/C#</b>: <code>ArrayList&lt;Integer&gt;</code> là mảng con trỏ tới các object nằm rải rác; mỗi phần tử có
          thể là một cache miss. <code>int[]</code> hoặc thư viện mảng nguyên thuỷ nhanh hơn nhiều lần khi xử lý hàng triệu phần tử.
        </li>
        <li>
          <b>Struct-of-arrays</b> thay vì array-of-structs khi chỉ cần vài trường của rất nhiều phần tử. Database dạng cột
          (ClickHouse, Parquet, DuckDB) là cùng ý tưởng: quét một cột thì dữ liệu nằm liền nhau.
        </li>
        <li>
          <b>B-tree</b> trong database có node rộng (hàng trăm khoá) để mỗi lần đọc một trang/line lấy được nhiều khoá, thay vì cây nhị
          phân phải nhảy con trỏ ở mỗi tầng. Xem <a href="#/lesson/btree">B-tree</a>.
        </li>
        <li>
          Cùng nguyên lý cục bộ ở tầng cao hơn: page cache của OS, buffer pool của database, Redis đứng trước DB (bài{' '}
          <a href="#/lesson/cache-aside">Cache-aside</a>). Hit/miss, LRU, working set "vừa" cache hay không: tư duy giống hệt.
        </li>
      </ul>
      <pre>
        <code>{`# Xem kích thước cache và line size
lscpu | grep -i cache
getconf LEVEL1_DCACHE_LINESIZE

# Đếm cache miss của chương trình (hoặc của process đang chạy: -p <pid>)
perf stat -e cache-references,cache-misses,L1-dcache-load-misses ./app

# Mô phỏng chi tiết từng tầng cache
valgrind --tool=cachegrind ./app`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/instruction-cycle">Chu trình lệnh</a>, <a href="#/lesson/cpu-pipeline">Pipeline</a>,{' '}
        <a href="#/lesson/virtual-memory">Virtual memory</a>, <a href="#/lesson/page-replacement">Thay trang</a> (LRU ở tầng OS).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'cache-hierarchy',
  section: 'arch',
  order: 308,
  level: 'Middle',
  title: 'Phân cấp cache: L1, L2, L3 & RAM',
  short: 'Cache',
  summary: 'Cache hit, miss, cache line và tính cục bộ. Vì sao duyệt mảng theo hàng nhanh hơn theo cột.',
  code: [
    { name: 'layout', lang: 'go', source: '', variants: LAYOUT, caption: 'Cùng phép tính, hai thứ tự duyệt' },
    { name: 'cache', lang: 'go', source: '', variants: CACHE, caption: 'Phần cứng tra cache thế nào (mô phỏng)' },
  ],
  inputs: [
    {
      key: 'order',
      label: 'Thứ tự duyệt',
      type: 'select',
      options: [
        { value: 'row', label: 'Theo hàng (r ngoài, c trong)' },
        { value: 'col', label: 'Theo cột (c ngoài, r trong)' },
      ],
    },
    {
      key: 'assoc',
      label: 'Kiểu cache L1',
      type: 'select',
      options: [
        { value: 'direct', label: 'Direct-mapped (4 set × 1)' },
        { value: '2way', label: '2-way set associative (2 set × 2)' },
      ],
    },
  ],
  defaults: { order: 'row', assoc: 'direct' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'ok', label: 'Hit / L1' },
    { tone: 'danger', label: 'Miss / RAM' },
    { tone: 'kernel', label: 'Ô đang đọc / index' },
    { tone: 'app', label: 'Line chẵn / offset' },
    { tone: 'dns', label: 'Line lẻ / tag' },
  ],
};

export default lesson;
