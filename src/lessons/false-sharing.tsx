import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Mover, Pill, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Mode = 'atomic' | 'packed' | 'padded' | 'striped';
type LineState = 'M' | 'E' | 'S' | 'I' | '-';
interface Core {
  line: LineState;
  busy: boolean;
  note: string;
  noteTone: Tone;
}
interface Line {
  text: string;
  tone?: Tone;
}
interface S {
  cores: Core[];
  owner: number | null;
  showLayout: boolean;
  layoutMode: Mode;
  slotHl: number[];
  mesiTitle: string;
  event: Line[];
  chart: boolean;
  chartMode: Mode;
  chartHl: boolean;
  termTitle: string;
  term: Line[];
  transfers: number;
}

/** Mô hình minh hoạ (triệu lần ++ mỗi giây), không phải benchmark của một máy cụ thể. */
const TPUT: Record<Mode, Record<number, number>> = {
  atomic: { 1: 160, 2: 48, 4: 30, 8: 22 },
  packed: { 1: 160, 2: 55, 4: 36, 8: 26 },
  padded: { 1: 160, 2: 318, 4: 630, 8: 1250 },
  striped: { 1: 120, 2: 236, 4: 466, 8: 920 },
};
const CORE_COUNTS = [1, 2, 4, 8];
const MODE_NAME: Record<Mode, string> = {
  atomic: 'một AtomicLong chung',
  packed: 'mảng counter[8] sát nhau',
  padded: 'mảng có padding 128 byte',
  striped: 'LongAdder / striped, gộp khi đọc',
};
const shared = (m: Mode) => m === 'atomic' || m === 'packed';

const COUNTER: CodeFile['variants'] = {
  go: {
    file: 'counter.go',
    source: `// counter.go: đếm request, mỗi worker goroutine (ghim theo P) một ô
package metrics

import "sync/atomic"

var total atomic.Int64 // 1 biến chung cho mọi core «shared»

// SAI: 8 ô int64 = 64 byte = đúng 1 cache line
var packed [8]atomic.Int64 «packed»

// ĐÚNG: mỗi ô chiếm trọn 128 byte (có thể dùng cpu.CacheLinePad)
type paddedCounter struct {
	n atomic.Int64
	_ [120]byte «padded»
}

var shards [8]paddedCounter «padded»

func Inc(worker int) {
	shards[worker].n.Add(1) // chỉ core này ghi vào line này «inc»
}

func Read() (sum int64) { // gộp khi Prometheus scrape «read»
	for i := range shards {
		sum += shards[i].n.Load() «read»
	}
	return sum
}`,
  },
  node: {
    file: 'counter.ts',
    source: `// counter.ts: worker_threads cùng đếm request vào SharedArrayBuffer
const total = new BigInt64Array(new SharedArrayBuffer(8)); // 1 ô chung «shared»

// SAI: 8 ô BigInt64 sát nhau = 64 byte = 1 cache line
const packed = new BigInt64Array(new SharedArrayBuffer(8 * 8)); «packed»

// ĐÚNG: mỗi worker cách nhau 128 byte (16 phần tử BigInt64)
const STRIDE = 16; «padded»
const shards = new BigInt64Array(new SharedArrayBuffer(8 * 8 * STRIDE)); «padded»

export function inc(worker: number) {
  Atomics.add(shards, worker * STRIDE, 1n); // chỉ worker này ghi vào line này «inc»
}

export function read(): bigint { // gộp khi scrape /metrics «read»
  let sum = 0n;
  for (let w = 0; w < 8; w++) sum += Atomics.load(shards, w * STRIDE); «read»
  return sum;
}

export { total, packed };`,
  },
  java: {
    file: 'RequestCounter.java',
    source: `// RequestCounter.java: đếm request từ nhiều thread của Tomcat
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicLongArray;
import java.util.concurrent.atomic.LongAdder;
import org.springframework.stereotype.Component;

@Component
public class RequestCounter {
  final AtomicLong total = new AtomicLong(); // 1 biến chung «shared»

  // SAI: 8 long sát nhau trong 1 mảng = 64 byte, chung cache line
  final AtomicLongArray packed = new AtomicLongArray(8); «packed»

  // ĐÚNG: LongAdder chia ô theo thread, mỗi ô có @Contended (padding)
  final LongAdder requests = new LongAdder(); «padded»

  public void inc() {
    requests.increment(); // thường chỉ chạm ô của thread này «inc»
  }

  public long read() { // gộp các ô khi scrape /actuator/prometheus «read»
    return requests.sum(); «read»
  }
}`,
  },
  csharp: {
    file: 'RequestCounter.cs',
    source: `// RequestCounter.cs: đếm request từ thread pool của ASP.NET Core
using System.Runtime.InteropServices;

public sealed class RequestCounter
{
    long _total; // 1 biến chung: Interlocked.Increment(ref _total) «shared»

    // SAI: 8 long sát nhau = 64 byte = 1 cache line
    readonly long[] _packed = new long[8]; «packed»

    // ĐÚNG: mỗi ô 128 byte, không chung line với ô khác
    [StructLayout(LayoutKind.Explicit, Size = 128)] «padded»
    struct PaddedLong { [FieldOffset(0)] public long Value; } «padded»
    readonly PaddedLong[] _shards = new PaddedLong[Environment.ProcessorCount];

    public void Inc() =>
        Interlocked.Increment(ref _shards[Thread.GetCurrentProcessorId() % _shards.Length].Value); «inc»

    public long Read() // gộp khi scrape /metrics «read»
    {
        long sum = 0;
        for (int i = 0; i < _shards.Length; i++) sum += Volatile.Read(ref _shards[i].Value); «read»
        return sum;
    }
}`,
  },
  rust: {
    file: 'counter.rs',
    source: `// counter.rs: đếm request từ các worker thread của tokio
use crossbeam_utils::CachePadded;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};

static TOTAL: AtomicU64 = AtomicU64::new(0); // 1 biến chung «shared»

// SAI: [AtomicU64; 8] = 64 byte = 1 cache line
static PACKED: [AtomicU64; 8] = [const { AtomicU64::new(0) }; 8]; «packed»

// ĐÚNG: CachePadded căn mỗi ô theo 128 byte trên x86-64
static SHARDS: [CachePadded<AtomicU64>; 8] = «padded»
    [const { CachePadded::new(AtomicU64::new(0)) }; 8]; «padded»

pub fn inc(worker: usize) {
    SHARDS[worker % 8].fetch_add(1, Relaxed); // chỉ worker này ghi line này «inc»
}

pub fn read() -> u64 { // gộp khi scrape /metrics «read»
    SHARDS.iter().map(|c| c.load(Relaxed)).sum() «read»
}`,
  },
};

const PERF = `# 1) Ghi lại truy cập cache line giữa các core (cần root, Intel/AMD)
sudo perf c2c record -F 20000 -p $(pgrep -f order-api) -- sleep 10
sudo perf c2c report --stdio | head -60
# Bảng "Shared Data Cache Line Table": line nào nhiều HITM nhất
# HITM = đọc trúng line đang Modified trong cache của core khác
# 2) Benchmark trước/sau với số core khác nhau
go test -bench=Inc -cpu=1,2,4,8 ./metrics
# Java: JMH với @Threads(8) · .NET: BenchmarkDotNet · Rust: criterion`;

/* ---------------- Kịch bản ---------------- */

function build(inputs: Record<string, unknown>) {
  const N = Math.max(2, Number(inputs.cores ?? 4));
  const mode = String(inputs.counter ?? 'packed') as Mode;
  const sh = shared(mode);
  const label = (i: number) => (mode === 'atomic' ? 'total' : mode === 'striped' ? `cell${i}` : `c[${i}]`);
  const tp = TPUT[mode][N];

  const blank = (): Core => ({ line: '-', busy: false, note: '', noteTone: 'muted' });
  const r = recorder<S>({
    cores: Array.from({ length: N }, blank),
    owner: null,
    showLayout: false,
    layoutMode: mode,
    slotHl: [],
    mesiTitle: 'Hiện tượng',
    event: [],
    chart: true,
    chartMode: 'packed',
    chartHl: false,
    termTitle: 'Benchmark',
    term: [],
    transfers: 0,
  });

  const setCore = (s: S, i: number, line: LineState, note = '', tone: Tone = 'muted', busy = false) => {
    s.cores[i] = { line, note, noteTone: tone, busy };
  };

  r.step(
    {
      title: 'Sự cố: thêm core, throughput lại giảm',
      note: (
        <>
          <p>
            Team tự viết thư viện metric: mỗi worker thread đếm request vào ô riêng <code>counter[i]</code> của một mảng 8 phần tử, khi
            Prometheus scrape thì cộng lại. Ý tưởng hợp lý: không thread nào ghi chung biến, không cần lock.
          </p>
          <p>
            Nâng pod từ 4 lên 8 vCPU, benchmark bộ đếm lại <b>chậm đi</b>: 1 core đếm 160 triệu lần/giây, 8 core chỉ còn 26 triệu. CPU vẫn
            100% nhưng phần lớn thời gian là chờ. Biểu đồ dưới là mô hình của trường hợp này.
          </p>
        </>
      ),
      code: 'counter:@packed',
      log: log.warn('8 core: 26M/s < 1 core: 160M/s'),
    },
    (s) => {
      s.term = [
        { text: '$ go test -bench=Packed -cpu=1,4,8' },
        { text: 'BenchmarkPacked-1   6.3 ns/op' },
        { text: 'BenchmarkPacked-4  27.8 ns/op', tone: 'danger' },
        { text: 'BenchmarkPacked-8  38.5 ns/op', tone: 'danger' },
      ];
      s.event = [
        { text: 'mỗi thread một ô riêng, không lock' },
        { text: 'thêm core → chậm hơn', tone: 'danger' },
        { text: 'CPU 100% nhưng chủ yếu là chờ', tone: 'muted' },
      ];
    },
  );

  r.step(
    {
      title: 'CPU không đọc từng biến, mà cả cache line 64 byte',
      note: (
        <>
          <p>
            Giữa core và RAM, dữ liệu di chuyển theo đơn vị <b>cache line 64 byte</b> (x86-64, đa số ARM; Apple M có line 128 byte). Đọc
            hay ghi 8 byte thì cả 64 byte quanh nó được kéo về L1.
          </p>
          <p>
            Bạn đang xem kiểu bộ đếm <b>{MODE_NAME[mode]}</b>.{' '}
            {mode === 'atomic'
              ? 'Mọi thread ghi đúng một biến 8 byte: cả hệ thống tranh nhau một line.'
              : mode === 'packed'
                ? `8 ô × 8 byte = 64 byte: cả ${N} ô của ${N} thread nằm trong CÙNG MỘT line.`
                : mode === 'padded'
                  ? 'Mỗi ô được đệm thêm byte trống để chiếm trọn line riêng: không ô nào chung line với ô khác.'
                  : 'Mỗi cell có padding (@Contended) nên nằm ở line riêng; thread được băm vào một cell.'}
          </p>
        </>
      ),
      code: `counter:@${mode === 'atomic' ? 'shared' : mode === 'packed' ? 'packed' : 'padded'}`,
      log: log.os('cache line = 64 B'),
    },
    (s) => {
      s.showLayout = true;
      s.slotHl = sh ? [0] : [];
      s.event = [
        { text: 'đơn vị di chuyển: 64 byte' },
        sh ? { text: `${N} thread → 1 line chung`, tone: 'danger' } : { text: `${N} thread → ${N} line riêng`, tone: 'ok' },
      ];
    },
  );

  r.step(
    {
      title: `${N} core, mỗi core một L1 riêng`,
      note: (
        <p>
          Mỗi core có L1/L2 riêng, L3 dùng chung. Cùng một line có thể nằm trong nhiều L1 cùng lúc, nên phần cứng phải giữ chúng{' '}
          <b>nhất quán</b>: không được để core 0 thấy giá trị cũ trong khi core 1 đã ghi giá trị mới. Giao thức làm việc này trên x86 là
          họ <b>MESI</b> (Intel dùng MESIF, AMD dùng MOESI).
        </p>
      ),
      log: log.os(`${N} core · L1 riêng · L3 chung`),
    },
    (s) => {
      s.mesiTitle = 'Giao thức MESI';
      s.event = [{ text: 'mỗi line trong L1 có 1 trạng thái' }, { text: 'phần cứng tự đồng bộ, không cần code', tone: 'muted' }];
    },
  );

  r.step(
    {
      title: 'MESI: bốn trạng thái của một line',
      note: (
        <ul>
          <li>
            <b>M</b>odified: chỉ core này có, đã sửa, RAM đang cũ.
          </li>
          <li>
            <b>E</b>xclusive: chỉ core này có, chưa sửa. Ghi được ngay.
          </li>
          <li>
            <b>S</b>hared: nhiều core cùng có bản đọc. Muốn ghi phải báo các core khác huỷ bản của họ.
          </li>
          <li>
            <b>I</b>nvalid: bản trong cache đã bị huỷ, đọc/ghi phải xin lại line.
          </li>
        </ul>
      ),
      log: log.os('M · E · S · I'),
    },
    (s) => {
      s.event = [
        { text: 'M: của tôi, đã sửa', tone: 'ok' },
        { text: 'E: của tôi, chưa sửa', tone: 'ok' },
        { text: 'S: nhiều core cùng đọc', tone: 'net' },
        { text: 'I: đã bị huỷ, phải xin lại', tone: 'danger' },
      ];
    },
  );

  /* ---------- Mô phỏng vài lần ++ ---------- */
  if (sh) {
    r.step(
      {
        title: `T0 ghi ${label(0)}: core 0 lấy line, trạng thái M`,
        note: (
          <p>
            Lần đầu, core 0 đọc line từ L3/RAM rồi ghi: line chuyển sang <b>M</b>. Từ giờ, nếu chỉ core 0 dùng line này, mỗi lần{' '}
            <code>++</code> chỉ tốn vài ns trong L1.
          </p>
        ),
        code: 'counter:@inc',
        log: log.os('core0: line → M'),
      },
      (s) => {
        s.mesiTitle = 'Diễn biến';
        setCore(s, 0, 'M', 'ghi ~5 ns', 'ok', true);
        s.owner = 0;
        s.slotHl = mode === 'atomic' ? [0] : [0];
        s.event = [{ text: 'core0: đọc line từ L3 → ghi → M' }];
      },
    );
    r.step(
      {
        title: `T1 ghi ${label(1)}: line bị kéo sang core 1`,
        note: (
          <>
            <p>
              Core 1 muốn ghi{mode === 'packed' ? <> <code>c[1]</code>, một ô khác hẳn <code>c[0]</code></> : ' cùng biến'}. Nhưng đơn vị
              sở hữu là cả line, nên core 1 gửi yêu cầu <b>RFO</b> (read for ownership): core 0 phải đẩy bản M của nó sang và chuyển
              thành <b>I</b>. Core 1 có line ở trạng thái M rồi mới ghi được.
            </p>
            <p>Một lần chuyển line giữa hai core cùng socket tốn khoảng 40–100 ns, khác socket còn hơn. Lẽ ra chỉ cần ~1 ns.</p>
          </>
        ),
        code: 'counter:@inc',
        log: log.warn('RFO: core0 M → I, core1 → M (~70 ns)'),
      },
      (s) => {
        setCore(s, 0, 'I', 'bị huỷ', 'danger');
        setCore(s, 1, 'M', 'chờ ~70 ns', 'danger', true);
        s.owner = 1;
        s.transfers += 1;
        s.slotHl = mode === 'atomic' ? [0] : [1];
        s.event = [
          { text: 'core1 gửi RFO cho cả line' },
          { text: 'core0: M → I (đẩy dữ liệu sang)', tone: 'danger' },
          { text: 'core1: I → M, rồi mới ghi' },
        ];
      },
    );
    if (N >= 3) {
      r.step(
        {
          title: `T2 ghi ${label(2)}: line lại bay sang core 2`,
          note: (
            <p>
              Core 2 lặp lại kịch bản: RFO, core 1 về <b>I</b>, line sang core 2. Không thread nào đọc dữ liệu của thread khác
              {mode === 'packed' ? '' : ' (với biến chung thì có)'}, nhưng cả ba đang xếp hàng chờ cùng một line.
            </p>
          ),
          code: 'counter:@inc',
          log: log.warn('RFO: core1 → I, core2 → M'),
        },
        (s) => {
          setCore(s, 1, 'I', 'bị huỷ', 'danger');
          setCore(s, 2, 'M', 'chờ ~70 ns', 'danger', true);
          s.owner = 2;
          s.transfers += 1;
          s.slotHl = mode === 'atomic' ? [0] : [2];
          s.event = [{ text: 'core2 gửi RFO' }, { text: 'core1: M → I', tone: 'danger' }, { text: `số lần chuyển line: ${s.transfers}`, tone: 'muted' }];
        },
      );
    }
    const prev = N >= 3 ? 2 : 1;
    r.step(
      {
        title: `T0 ghi tiếp: line quay về core 0`,
        note: (
          <p>
            Core 0 đang giữ bản <b>I</b>, nên lần ghi thứ hai cũng là miss: lại RFO, lại chờ. Mỗi <code>++</code> đáng lẽ là L1 hit giờ
            thành một chuyến đi của cả line. Càng nhiều core, line càng bị giành giật, mỗi core càng chờ lâu.
          </p>
        ),
        code: 'counter:@inc',
        log: log.warn(`RFO: core${prev} → I, core0 → M`),
      },
      (s) => {
        setCore(s, prev, 'I', 'bị huỷ', 'danger');
        setCore(s, 0, 'M', 'chờ ~70 ns', 'danger', true);
        s.owner = 0;
        s.transfers += 1;
        s.slotHl = [0];
        s.event = [
          { text: 'core0 đang giữ bản I → miss', tone: 'danger' },
          { text: 'mỗi ++ = một lần chuyển line' },
          { text: `số lần chuyển line: ${s.transfers}`, tone: 'muted' },
        ];
      },
    );
    r.step(
      {
        title: `Cả ${N} core cùng ghi: line ping-pong`,
        note: (
          <p>
            Ở tải thật, cả {N} core ghi liên tục. Tại mỗi thời điểm chỉ một core giữ line ở trạng thái M; {N - 1} core còn lại đứng chờ.
            Bộ đếm thực chất chạy <b>tuần tự</b>, cộng thêm chi phí chuyển line. Đó là lý do tổng throughput còn thấp hơn khi chạy 1 core.
          </p>
        ),
        code: 'counter:@inc',
        log: log.warn(`${N} core tranh 1 line → chạy tuần tự`),
      },
      (s) => {
        for (let i = 0; i < N; i++) setCore(s, i, i === 0 ? 'M' : 'I', i === 0 ? 'đang giữ' : 'đang chờ', i === 0 ? 'ok' : 'danger', true);
        s.slotHl = mode === 'atomic' ? [0] : Array.from({ length: N }, (_, i) => i);
        s.event = [
          { text: '1 core M, các core khác I', tone: 'danger' },
          { text: 'thực chất chạy tuần tự' },
          { text: 'cộng thêm 40–100 ns mỗi lần chuyển', tone: 'muted' },
        ];
      },
    );
  } else {
    r.step(
      {
        title: `T0 ghi ${label(0)}: line 0 ở core 0, trạng thái M`,
        note: (
          <p>
            Core 0 kéo line chứa {label(0)} về L1 và ghi: trạng thái <b>M</b>. Phần còn lại của line là byte đệm, không ai khác dùng.
          </p>
        ),
        code: 'counter:@inc',
        log: log.os('core0: line0 → M'),
      },
      (s) => {
        s.mesiTitle = 'Diễn biến';
        setCore(s, 0, 'M', 'ghi ~5 ns', 'ok', true);
        s.slotHl = [0];
        s.event = [{ text: 'core0: line0 → M' }];
      },
    );
    r.step(
      {
        title: `T1 ghi ${label(1)}: line khác, không ai bị huỷ`,
        note: (
          <p>
            Core 1 ghi {label(1)} nằm ở line khác. Không có RFO nào nhắm vào line của core 0: hai core cùng giữ line riêng ở trạng thái M,
            chạy song song thật sự.
          </p>
        ),
        code: 'counter:@inc',
        log: log.ok('core1: line1 → M, core0 vẫn M'),
      },
      (s) => {
        setCore(s, 1, 'M', 'ghi ~5 ns', 'ok', true);
        s.slotHl = [1];
        s.event = [{ text: 'core1: line1 → M' }, { text: 'core0 vẫn M: không bị đụng', tone: 'ok' }];
      },
    );
    r.step(
      {
        title: `Cả ${N} core: mỗi core một line`,
        note: (
          <p>
            Mỗi core có line riêng ở trạng thái M. Lần <code>++</code> tiếp theo là L1 hit, vài ns, không có giao tiếp nào giữa các core.
            Throughput tăng gần tuyến tính theo số core.
            {mode === 'striped' ? ' LongAdder tốn thêm một chút để chọn cell theo thread và có thể tạo thêm cell khi phát hiện tranh chấp.' : ''}
          </p>
        ),
        code: 'counter:@inc',
        log: log.ok(`${N} line, ${N} core, 0 lần chuyển line`),
      },
      (s) => {
        for (let i = 0; i < N; i++) setCore(s, i, 'M', 'L1 hit', 'ok', true);
        s.slotHl = Array.from({ length: N }, (_, i) => i);
        s.event = [{ text: `${N} core đều M, line riêng`, tone: 'ok' }, { text: 'số lần chuyển line: 0' }, { text: 'chạy song song thật sự', tone: 'muted' }];
      },
    );
  }

  r.step(
    {
      title: `Kết quả: ${tp} triệu lần/giây với ${N} core`,
      note: (
        <p>
          Theo mô hình, {MODE_NAME[mode]} đạt <b>{tp} triệu</b> lần <code>++</code> mỗi giây với {N} core (1 core: {TPUT[mode][1]} triệu).{' '}
          {sh
            ? 'Thêm core chỉ làm tranh chấp tệ hơn. Đường gạch là mức lý tưởng nếu các core không cản nhau.'
            : 'Gần đường lý tưởng vì các core không cản nhau.'}{' '}
          Con số cụ thể tuỳ CPU, nhưng hình dạng đường cong thì gặp ở mọi máy.
        </p>
      ),
      log: sh ? log.warn(`${N} core: ${tp}M/s`) : log.ok(`${N} core: ${tp}M/s`),
    },
    (s) => {
      s.chartMode = mode;
      s.chartHl = true;
      s.term = [
        { text: `$ go test -bench=Inc -cpu=1,2,4,8` },
        ...CORE_COUNTS.map((c) => ({
          text: `BenchmarkInc-${c}  ${(1000 / TPUT[mode][c]).toFixed(c > 1 && !sh ? 2 : 1)} ns/op`,
          tone: (c === N ? (sh ? 'danger' : 'ok') : undefined) as Tone | undefined,
        })),
      ];
    },
  );

  r.step(
    {
      title: mode === 'packed' ? 'Vì sao gọi là false sharing' : mode === 'atomic' ? 'Đây là true sharing' : 'False sharing là gì (bạn đã tránh)',
      note:
        mode === 'atomic' ? (
          <p>
            Với một biến chung, các thread <b>thật sự</b> chia sẻ dữ liệu: tranh chấp là đương nhiên (true sharing). Với mảng{' '}
            <code>counter[8]</code>, mỗi thread chỉ chạm ô của mình nhưng kết quả gần như y hệt: đó là <b>false sharing</b>, chia sẻ
            &quot;giả&quot; do các ô tình cờ chung line. Thử Inputs <b>Kiểu bộ đếm</b> = mảng sát nhau.
          </p>
        ) : (
          <p>
            Các thread không hề dùng chung dữ liệu theo logic chương trình (<code>c[0]</code> ≠ <code>c[1]</code>), nhưng phần cứng chia
            sẻ theo cache line. Chia sẻ &quot;giả&quot; này đủ để biến code không lock thành code chạy tuần tự. Code review không thấy, race
            detector không báo, chỉ có profiler và benchmark nhiều core mới lộ ra.
          </p>
        ),
      log: log.os(mode === 'atomic' ? 'true sharing: cùng biến' : 'false sharing: khác biến, chung line'),
    },
    (s) => {
      s.event = [
        { text: 'khác biến, chung line → false sharing', tone: 'danger' },
        { text: 'cùng biến → true sharing', tone: 'kernel' },
        { text: 'race detector không báo', tone: 'muted' },
      ];
    },
  );

  r.step(
    {
      title: 'Đo bằng perf c2c',
      note: (
        <>
          <p>
            <code>perf c2c</code> (cache-to-cache) trên Linux ghi lại các lần một core đọc trúng line đang <b>M</b> trong cache của core khác
            (<b>HITM</b>). Báo cáo xếp các line nóng nhất và liệt kê <i>offset</i> trong line mà từng CPU chạm vào.
          </p>
          <p>
            {sh
              ? mode === 'packed'
                ? 'Nhiều offset khác nhau (0x00, 0x08, 0x10…) trong cùng một line, mỗi offset một CPU ghi: chữ ký kinh điển của false sharing.'
                : 'Mọi CPU cùng ghi offset 0x00: tranh chấp thật trên một biến (true sharing).'
              : 'Không còn line nào có HITM đáng kể: các bộ đếm đã nằm ở line riêng.'}
          </p>
        </>
      ),
      code: 'perf:1-5',
      log: sh ? log.warn('perf c2c: HITM cao trên 1 line') : log.ok('perf c2c: không có line nóng'),
    },
    (s) => {
      s.termTitle = 'perf c2c report';
      s.term = sh
        ? [
            { text: 'Shared Data Cache Line Table' },
            { text: '#0 0xc000012040  HITM 41.2%', tone: 'danger' },
            ...Array.from({ length: Math.min(N, 3) }, (_, i) => ({
              text: `  off ${mode === 'atomic' ? '0x00' : `0x${(i * 8).toString(16).padStart(2, '0')}`}  metrics.Inc  cpu${i}`,
            })),
            { text: mode === 'packed' ? '→ khác offset, cùng line: false sharing' : '→ cùng offset: true sharing', tone: 'muted' },
          ]
        : [
            { text: 'Shared Data Cache Line Table' },
            { text: '#0 0x7f3a…  HITM 0.4%  (sync.Pool)', tone: 'ok' },
            { text: 'metrics.Inc không còn trong top 10', tone: 'ok' },
          ];
    },
  );

  r.step(
    {
      title: 'Sửa 1: padding mỗi ô một line',
      note: (
        <>
          <p>
            Đệm mỗi ô cho đủ 128 byte (không phải 64: trên Intel, <i>spatial prefetcher</i> kéo cả cặp line liền kề nên 2 line cạnh nhau vẫn
            ảnh hưởng nhau). Go dùng mảng <code>[120]byte</code> hoặc <code>cpu.CacheLinePad</code>, Rust <code>CachePadded</code>
            (crossbeam), C# <code>StructLayout(Size = 128)</code>, Java <code>@jdk.internal.vm.annotation.Contended</code> (cần{' '}
            <code>-XX:-RestrictContended</code>) hoặc dùng luôn LongAdder.
          </p>
        </>
      ),
      code: 'counter:@padded',
      log: log.ok('mỗi ô 128 B → không còn chung line'),
    },
    (s) => {
      s.layoutMode = 'padded';
      s.slotHl = [];
      s.event = [
        { text: 'mỗi ô: 8 byte dữ liệu + 120 byte đệm' },
        { text: '128 B vì prefetcher kéo cặp line', tone: 'muted' },
      ];
      for (let i = 0; i < N; i++) setCore(s, i, '-');
      s.owner = null;
    },
  );

  r.step(
    {
      title: 'Sửa 2: bộ đếm phân mảnh, gộp khi đọc',
      note: (
        <>
          <p>
            Metric request được <b>ghi</b> hàng triệu lần mỗi giây nhưng chỉ <b>đọc</b> mỗi 15 giây khi Prometheus scrape. Vậy hãy làm ghi rẻ
            và đọc đắt: mỗi thread/core ghi vào cell riêng, <code>read()</code> cộng tất cả cell. Đây chính là <code>LongAdder</code> (Java),
            striped counter trong client Prometheus của Go/Rust, per-CPU counter trong kernel Linux.
          </p>
          <p>
            Giá phải trả: <code>sum()</code> không phải snapshot nguyên tử (đang cộng thì cell khác vẫn tăng). Với metric thì chấp nhận được;
            với số dư tài khoản hay giới hạn tồn kho thì không.
          </p>
        </>
      ),
      code: 'counter:@inc,@read',
      log: log.ok('ghi: cell riêng · đọc: sum() khi scrape'),
    },
    (s) => {
      s.layoutMode = 'striped';
      s.event = [
        { text: 'ghi: chỉ chạm cell của mình', tone: 'ok' },
        { text: 'đọc: cộng mọi cell (mỗi 15 s)' },
        { text: 'sum() không phải snapshot nguyên tử', tone: 'muted' },
      ];
    },
  );

  r.step(
    {
      title: 'Đánh đổi: bộ nhớ nhân lên',
      note: (
        <p>
          Padding không miễn phí. Mỗi bộ đếm 128 byte × {N} core. Một service có 20 000 time series (counter theo route × status × method)
          mà đệm hết: 20 000 × {N} × 128 B = <b>{((20000 * N * 128) / 1e6).toFixed(1)} MB</b> thay vì 160 KB, và các bộ đếm ít dùng còn
          làm bẩn cache. Chỉ đệm những biến <b>bị nhiều core ghi liên tục</b>; biến chủ yếu đọc thì chia sẻ ở trạng thái S hoàn toàn
          ổn.
        </p>
      ),
      log: log.os(`20k series × ${N} × 128 B = ${((20000 * N * 128) / 1e6).toFixed(1)} MB`),
    },
    (s) => {
      s.mesiTitle = 'Đánh đổi';
      s.event = [
        { text: `1 bộ đếm: ${N} × 128 B = ${N * 128} B` },
        { text: `20k series: ${((20000 * N * 128) / 1e6).toFixed(1)} MB (vs 160 KB)`, tone: 'danger' },
        { text: 'chỉ đệm biến ghi nóng, nhiều core', tone: 'ok' },
      ];
    },
  );

  r.step(
    {
      title: 'Không chỉ bộ đếm: các chỗ hay gặp',
      note: (
        <ul>
          <li>
            Ring buffer / queue không lock: <code>head</code> (consumer ghi) và <code>tail</code> (producer ghi) nằm cạnh nhau. LMAX
            Disruptor, JCTools đều đệm hai biến này.
          </li>
          <li>Struct thống kê per-worker đặt trong một mảng: mỗi phần tử 24 byte, 2–3 worker chung một line.</li>
          <li>Mutex nằm sát dữ liệu nóng mà thread khác ghi liên tục.</li>
          <li>Rate limiter, connection pool có biến trạng thái chung được cập nhật mỗi request.</li>
        </ul>
      ),
      log: log.os('head/tail, per-worker stats, lock + data'),
    },
    (s) => {
      s.event = [
        { text: 'queue: head và tail cạnh nhau', tone: 'danger' },
        { text: 'mảng struct thống kê per-worker', tone: 'danger' },
        { text: 'mutex sát dữ liệu nóng', tone: 'danger' },
      ];
    },
  );

  r.step(
    {
      title: 'Benchmark trước và sau',
      note: (
        <p>
          Luôn đo với nhiều mức core (<code>-cpu=1,2,4,8</code>, JMH <code>@Threads</code>, BenchmarkDotNet với nhiều thread). Benchmark chạy
          1 thread không bao giờ thấy false sharing. Sau khi đệm, ns/op ở 8 core giảm từ 38,5 xuống ~0,8 (mô hình): nhanh hơn khoảng 48 lần
          mà logic không đổi một dòng.
        </p>
      ),
      code: 'perf:6-8',
      log: log.ok('Packed-8 38.5 ns/op → Padded-8 0.80 ns/op'),
    },
    (s) => {
      s.termTitle = 'Benchmark';
      s.chartMode = 'padded';
      s.term = [
        { text: '$ go test -bench=. -cpu=1,8' },
        { text: 'BenchmarkPacked-1   6.3 ns/op' },
        { text: 'BenchmarkPacked-8  38.5 ns/op', tone: 'danger' },
        { text: 'BenchmarkPadded-1   6.3 ns/op' },
        { text: 'BenchmarkPadded-8   0.80 ns/op', tone: 'ok' },
        { text: 'BenchmarkAdder-8    1.09 ns/op', tone: 'ok' },
      ];
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Phần cứng chia sẻ dữ liệu theo cache line 64 byte, không theo biến. Hai thread ghi hai biến khác nhau trong cùng line sẽ đẩy line
            qua lại giữa các core (MESI), mỗi lần 40–100 ns, và thêm core chỉ làm chậm hơn. Cách chữa: padding 128 byte cho biến ghi nóng,
            hoặc bộ đếm phân mảnh (LongAdder, CachePadded, per-core) rồi gộp khi đọc. Kiểm chứng bằng <code>perf c2c</code> và benchmark
            nhiều core.
          </p>
          <p>
            Thử đổi Inputs: <b>Kiểu bộ đếm</b> giữa mảng sát nhau và có padding, và <b>Số core</b> 2 ↔ 8 để thấy đường cong đảo chiều.
          </p>
        </>
      ),
      log: log.ok('line 64 B · MESI · padding / striped · perf c2c'),
    },
    (s) => {
      s.chartMode = mode;
      s.mesiTitle = 'Ghi nhớ';
      s.event = [
        { text: 'chia sẻ theo line, không theo biến' },
        { text: 'đệm 128 B cho biến ghi nóng', tone: 'ok' },
        { text: 'ghi rẻ, đọc đắt: gộp khi scrape', tone: 'ok' },
        { text: 'đo: perf c2c, bench nhiều core', tone: 'muted' },
      ];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const STATE_TONE: Record<LineState, Tone> = { M: 'ok', E: 'ok', S: 'net', I: 'danger', '-': 'muted' };

function coreGeom(n: number) {
  const w = Math.min(200, (920 - (n - 1) * 12) / n);
  const total = n * w + (n - 1) * 12;
  const x0 = 20 + (920 - total) / 2;
  return { w, x: (i: number) => x0 + i * (w + 12) };
}

function Layout({ s, n }: { s: S; n: number }) {
  const m = s.layoutMode;
  if (shared(m)) {
    return (
      <g>
        {Array.from({ length: 8 }).map((_, i) => {
          const used = m === 'atomic' ? i === 0 : i < n;
          const hl = s.slotHl.includes(i) && used;
          const tone: Tone = used ? (m === 'atomic' ? 'danger' : 'app') : 'muted';
          return (
            <g key={i} className={`tone-${tone}`}>
              <rect
                x={40 + i * 70}
                y={222}
                width={64}
                height={42}
                rx={6}
                style={{ fill: used ? 'var(--tone-bg)' : 'transparent', stroke: hl ? 'var(--c-danger)' : 'var(--tone)', strokeWidth: hl ? 3 : 1.5 }}
              />
              <text x={40 + i * 70 + 32} y={248} textAnchor="middle" fontSize={13} fontWeight={700} className="mono" style={{ fill: used ? 'var(--tone)' : 'var(--muted)' }}>
                {m === 'atomic' ? (i === 0 ? 'total' : '·') : `c[${i}]`}
              </text>
            </g>
          );
        })}
        <path d="M40,274 L40,282 L594,282 L594,274" style={{ fill: 'none', stroke: 'var(--c-danger)', strokeWidth: 2 }} />
        <text x={317} y={304} textAnchor="middle" fontSize={14} className="tone-danger" style={{ fill: 'var(--tone)' }}>
          {m === 'atomic' ? '1 biến 8 byte: mọi core ghi vào đây' : `8 ô × 8 byte = 64 byte = MỘT cache line`}
        </text>
      </g>
    );
  }
  return (
    <g>
      {Array.from({ length: n }).map((_, i) => {
        const x = 40 + i * 72;
        const hl = s.slotHl.includes(i);
        return (
          <g key={i}>
            <text x={x + 31} y={216} textAnchor="middle" fontSize={12} fontWeight={700} className="mono" style={{ fill: 'var(--c-app)' }}>
              {m === 'striped' ? `cell${i}` : `c[${i}]`}
            </text>
            <rect x={x} y={224} width={62} height={40} rx={6} style={{ fill: 'transparent', stroke: hl ? 'var(--c-ok)' : 'var(--line-2)', strokeWidth: hl ? 3 : 1.5 }} />
            <rect x={x + 3} y={227} width={12} height={34} rx={3} className="tone-app" style={{ fill: 'var(--tone)', opacity: 0.7 }} />
            <text x={x + 39} y={249} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
              pad
            </text>
            <text x={x + 31} y={282} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
              line {i}
            </text>
          </g>
        );
      })}
      <text x={40} y={310} fontSize={14} className="tone-ok" style={{ fill: 'var(--tone)' }}>
        {m === 'striped' ? 'mỗi cell một line riêng · read() = cộng mọi cell' : 'mỗi ô 8 byte + 120 byte đệm = line riêng'}
      </text>
    </g>
  );
}

function Chart({ s, n }: { s: S; n: number }) {
  const m = s.chartMode;
  const MAX = 1300;
  const base = 500;
  const H = 96;
  return (
    <g>
      {CORE_COUNTS.map((c, i) => {
        const v = TPUT[m][c];
        const h = Math.max(2, (v / MAX) * H);
        const ideal = Math.min(MAX, 160 * c);
        const ih = (ideal / MAX) * H;
        const x = 70 + i * 128;
        const hl = s.chartHl && c === n;
        const tone: Tone = shared(m) && c > 1 ? 'danger' : 'ok';
        return (
          <g key={c}>
            <line x1={x - 8} y1={base - ih} x2={x + 58} y2={base - ih} style={{ stroke: 'var(--muted)', strokeDasharray: '4 3' }} />
            <g className={`tone-${tone}`}>
              <rect x={x} y={base - h} width={50} height={h} rx={3} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: hl ? 3 : 1.5, transition: 'all .4s' }} />
              <text x={x + 25} y={base - Math.max(h, ih) - 6} textAnchor="middle" fontSize={13} fontWeight={700} className="mono" style={{ fill: 'var(--tone)' }}>
                {v}
              </text>
            </g>
            <text x={x + 25} y={base + 18} textAnchor="middle" fontSize={13} style={{ fill: hl ? 'var(--text)' : 'var(--muted)', fontWeight: hl ? 700 : 400 }}>
              {c} core
            </text>
          </g>
        );
      })}
      <line x1={50} y1={base} x2={560} y2={base} style={{ stroke: 'var(--line-2)' }} />
    </g>
  );
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const n = s.cores.length;
  const g = coreGeom(n);
  return (
    <Stage label="False sharing giữa các core">
      {s.cores.map((c, i) => (
        <Box key={i} x={g.x(i)} y={12} w={g.w} h={112} title={`Core ${i}`} sub={`T${i} ghi`} tone="hw" active={c.busy}>
          <Pill x={12} y={52} text={c.line === '-' ? 'L1: trống' : `L1: ${c.line}`} tone={STATE_TONE[c.line]} solid={c.line === 'M'} />
          {c.note && (
            <text x={12} y={96} fontSize={13} className={`tone-${c.noteTone}`} style={{ fill: c.noteTone === 'muted' ? 'var(--muted)' : 'var(--tone)' }}>
              {c.note}
            </text>
          )}
        </Box>
      ))}
      <Mover x={s.owner === null ? g.x(0) + g.w / 2 - 34 : g.x(s.owner) + g.w / 2 - 34} y={130} visible={s.owner !== null && shared(s.layoutMode)}>
        <g className="tone-danger">
          <rect width={68} height={22} rx={6} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
          <text x={34} y={15} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--tone)' }}>
            line 64B
          </text>
        </g>
      </Mover>

      <Box x={20} y={162} w={600} h={170} title="Các bộ đếm trong bộ nhớ" sub={MODE_NAME[s.layoutMode]} tone="app" dim={!s.showLayout} />
      {s.showLayout ? (
        <Layout s={s} n={n} />
      ) : (
        <text x={320} y={262} textAnchor="middle" fontSize={14} style={{ fill: 'var(--muted)' }}>
          (sắp xem layout)
        </text>
      )}

      <Box x={640} y={162} w={300} h={170} title={s.mesiTitle} tone="dns">
        {s.event.map((l, i) => (
          <text
            key={i}
            x={16}
            y={60 + i * 26}
            fontSize={14}
            className={l.tone ? `tone-${l.tone}` : ''}
            style={{ fill: l.tone === 'muted' ? 'var(--muted)' : l.tone ? 'var(--tone)' : 'var(--text)' }}
          >
            {l.text}
          </text>
        ))}
      </Box>

      <Box x={20} y={346} w={560} h={184} title="Throughput bộ đếm (mô hình)" sub={`triệu lần ++/giây · ${MODE_NAME[s.chartMode]}`} tone="kernel" />
      {s.chart && <Chart s={s} n={n} />}

      <Box x={600} y={346} w={340} h={184} title={s.termTitle} tone="muted">
        {s.term.map((l, i) => (
          <text
            key={i}
            x={14}
            y={58 + i * 20}
            fontSize={11}
            className={`mono ${l.tone ? `tone-${l.tone}` : ''}`}
            style={{ fill: l.tone === 'muted' ? 'var(--muted)' : l.tone ? 'var(--tone)' : 'var(--text)' }}
          >
            {l.text}
          </text>
        ))}
      </Box>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần biết false sharing?</h2>
      <p>
        Code đa luồng &quot;không chia sẻ gì&quot; vẫn có thể chạy chậm hơn khi thêm core. Thủ phạm hay gặp nhất ở backend là các biến được
        nhiều thread ghi liên tục và nằm gần nhau: bộ đếm metric, thống kê per-worker, head/tail của queue. Code review và race detector không
        thấy được; chỉ benchmark nhiều core và profiler phần cứng mới lộ ra.
      </p>

      <h2>Cách hoạt động</h2>
      <ul>
        <li>Cache line 64 byte là đơn vị core nhận, giữ và trả dữ liệu.</li>
        <li>
          MESI: muốn ghi, core phải giữ line ở trạng thái M/E; mọi bản sao ở core khác bị chuyển về I. Ghi xen kẽ từ nhiều core làm line di
          chuyển qua lại (ping-pong), mỗi lần 40–100 ns.
        </li>
        <li>
          <b>False sharing</b>: các thread ghi các biến khác nhau nhưng chung line. <b>True sharing</b>: cùng ghi một biến (một AtomicLong
          chung).
        </li>
        <li>Intel còn kéo theo line kề bên (spatial prefetcher), nên padding an toàn là 128 byte.</li>
      </ul>

      <h2>So sánh các kiểu bộ đếm</h2>
      <table>
        <thead>
          <tr>
            <th>Kiểu</th>
            <th>Ghi</th>
            <th>Đọc</th>
            <th>Bộ nhớ</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Một atomic chung</td>
            <td>tranh chấp thật, không scale</td>
            <td>1 lệnh load</td>
            <td>8 B</td>
          </tr>
          <tr>
            <td>Mảng counter[8] sát nhau</td>
            <td>false sharing, không scale</td>
            <td>cộng 8 ô</td>
            <td>64 B</td>
          </tr>
          <tr>
            <td>Mảng có padding 128 B</td>
            <td>L1 hit, scale tuyến tính</td>
            <td>cộng N ô</td>
            <td>128 B × N</td>
          </tr>
          <tr>
            <td>LongAdder / striped / per-CPU</td>
            <td>gần tuyến tính, tự giãn khi tranh chấp</td>
            <td>sum() không nguyên tử</td>
            <td>tăng theo mức tranh chấp</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp / hiểu nhầm</h2>
      <ul>
        <li>Nghĩ &quot;mỗi thread một biến riêng&quot; là đủ để không tranh chấp. Phải là mỗi thread một cache line riêng.</li>
        <li>Benchmark với 1 thread rồi kết luận code nhanh. False sharing chỉ xuất hiện khi nhiều core ghi đồng thời.</li>
        <li>
          Padding 64 byte nhưng quên rằng đầu mảng/struct có thể không căn theo 64: ô đầu vẫn chung line với biến khác. Dùng kiểu có align
          (CachePadded, <code>@Contended</code>) thay vì tự đếm byte.
        </li>
        <li>Đệm mọi thứ: tốn RAM, làm loãng cache. Chỉ đệm biến ghi nóng từ nhiều core.</li>
        <li>
          Dùng LongAdder cho giá trị cần chính xác tại một thời điểm (giới hạn tồn kho, rate limit cứng): <code>sum()</code> không phải
          snapshot.
        </li>
      </ul>

      <h2>Liên hệ backend & tự quan sát</h2>
      <pre>
        <code>{`# Line nào bị HITM nhiều nhất, offset nào do CPU nào ghi
sudo perf c2c record -F 20000 -p $(pgrep -f order-api) -- sleep 10
sudo perf c2c report --stdio | head -60
# Benchmark nhiều mức core
go test -bench=Inc -cpu=1,2,4,8 ./metrics
# Java: JMH @Threads(8) và -prof perfasm; xem LongAdder vs AtomicLong`}</code>
      </pre>
      <ul>
        <li>
          Client Prometheus của Java (Micrometer) dùng LongAdder cho counter; nếu tự viết metric, đừng dùng một AtomicLong chung trên hot
          path (<a href="#/lesson/prometheus-grafana">Prometheus & Grafana</a>).
        </li>
        <li>
          Tìm điểm nóng CPU trước bằng profiler thông thường (<a href="#/lesson/profiling">Profiling</a>), rồi mới đào xuống cache line.
        </li>
        <li>
          Nền tảng: <a href="#/lesson/cache-hierarchy">Cache CPU</a>, <a href="#/lesson/cas-lockfree">CAS & lock-free</a>,{' '}
          <a href="#/lesson/memory-model">Memory model</a>, <a href="#/lesson/threads-sync">Thread & đồng bộ</a>.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'false-sharing',
  section: 'arch',
  order: 312,
  level: 'Middle',
  title: 'False sharing & bộ đếm đa luồng',
  short: 'Cache line bị tranh chấp',
  summary:
    'Bộ đếm metric mỗi thread một biến mà vẫn chậm khi thêm core: cache line, giao thức coherence, padding và bộ đếm phân mảnh.',
  code: [
    { name: 'counter', lang: 'go', source: '', variants: COUNTER, caption: 'Bộ đếm request đa luồng: sai và đúng' },
    { name: 'perf', lang: 'shell', source: PERF, caption: 'Đo false sharing trên máy thật' },
  ],
  inputs: [
    {
      key: 'cores',
      label: 'Số core',
      type: 'select',
      options: [
        { value: '2', label: '2 core' },
        { value: '4', label: '4 core' },
        { value: '8', label: '8 core' },
      ],
    },
    {
      key: 'counter',
      label: 'Kiểu bộ đếm',
      type: 'select',
      options: [
        { value: 'atomic', label: 'một AtomicLong chung' },
        { value: 'packed', label: 'mảng counter[8] sát nhau' },
        { value: 'padded', label: 'mảng có padding 128 byte' },
        { value: 'striped', label: 'LongAdder / per-core, gộp khi đọc' },
      ],
    },
  ],
  defaults: { cores: '4', counter: 'packed' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'ok', label: 'Line ở trạng thái M/E, chạy nhanh' },
    { tone: 'danger', label: 'Line bị huỷ (I) / tranh chấp' },
    { tone: 'net', label: 'Shared (S)' },
    { tone: 'hw', label: 'Core' },
    { tone: 'dns', label: 'Diễn biến MESI' },
  ],
};

export default lesson;
