import type { ReactNode } from 'react';
import type { CodeFile, Lesson, LogEntry, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Kind = 'code' | 'data' | 'heap' | 'stack';
type Where = 'ram' | 'disk' | 'new';

interface PTE {
  vpn: number;
  kind: Kind;
  where: Where;
  frame: number | null;
}

type Phase = 'idle' | 'split' | 'tlb-hit' | 'tlb-miss' | 'walk' | 'fault' | 'load' | 'fill' | 'access' | 'segv' | 'done';

interface S {
  seq: number[];
  idx: number;
  va: number | null;
  pa: number | null;
  phase: Phase;
  tlb: { vpn: number; frame: number; used: number }[];
  tlbHl: number | null;
  pt: PTE[];
  ptHl: number | null;
  frames: { owner: string; label: string }[];
  frameHl: number | null;
  disk: string[];
  stats: { hit: number; miss: number; fault: number; ns: number };
  results: ('hit' | 'miss' | 'fault' | 'segv' | null)[];
  killed: boolean;
}

const KIND_NAME: Record<Kind, string> = { code: 'code', data: 'data', heap: 'heap', stack: 'stack' };

const PT0: PTE[] = [
  { vpn: 0x0, kind: 'code', where: 'ram', frame: 2 },
  { vpn: 0x1, kind: 'code', where: 'ram', frame: 7 },
  { vpn: 0x2, kind: 'data', where: 'ram', frame: 4 },
  { vpn: 0x3, kind: 'heap', where: 'disk', frame: null },
  { vpn: 0x4, kind: 'heap', where: 'new', frame: null },
  { vpn: 0xf, kind: 'stack', where: 'ram', frame: 1 },
];

const FRAMES0 = [
  { owner: 'kernel', label: 'kernel' },
  { owner: 'P', label: 'stack · VPN F' },
  { owner: 'P', label: 'code · VPN 0' },
  { owner: 'other', label: 'tiến trình khác' },
  { owner: 'P', label: 'data · VPN 2' },
  { owner: 'free', label: '(trống)' },
  { owner: 'free', label: '(trống)' },
  { owner: 'P', label: 'code · VPN 1' },
];

const PRESETS: Record<string, number[]> = {
  mixed: [0x2a10, 0x3b04, 0x3b08, 0xf010, 0x4000, 0x2a14],
  locality: [0x0040, 0x2010, 0x0044, 0x2014, 0x0048, 0x2018],
  segv: [0x2a10, 0x2a14, 0x7123],
};

const hex = (n: number, w = 4) => '0x' + n.toString(16).toUpperCase().padStart(w, '0');
const hx = (n: number) => n.toString(16).toUpperCase();

const APP: CodeFile['variants'] = {
  go: {
    file: 'app.go',
    source: `// app.go: mỗi lần đọc/ghi bộ nhớ, CPU phát ra một ĐỊA CHỈ ẢO
package main

import "fmt"

var counter int // vùng data → trang ảo 2 «data»
var buf []byte  // mảng nằm ở heap → trang ảo 3, 4 «data»

func main() { // vùng code → trang ảo 0, 1 «code»
	local := 7 // vùng stack → trang ảo F «stack»
	// heap của Go lớn lên bằng mmap: kernel chỉ ghi nhận vùng địa chỉ,
	// trang chỉ có RAM khi bị chạm lần đầu (lazy)
	buf = make([]byte, 8192) «alloc»
	counter += int(buf[0xB04]) + local // đọc 0x3B04: trang 3 (giả sử đang ở swap) «read»
	buf[4096] = 1                      // lần đầu chạm trang 4 → page fault «touch»
	fmt.Printf("%p\\n", &counter)       // in ra địa chỉ ẢO, không phải RAM thật «print»
}`,
  },
  node: {
    file: 'app.ts',
    source: `// app.ts: mỗi lần đọc/ghi bộ nhớ, CPU phát ra một ĐỊA CHỈ ẢO
let counter = 0;    // biến toàn cục (V8 heap) → trang ảo 2 «data»
let buf: Buffer;    // Buffer nằm ngoài V8 heap → trang ảo 3, 4 «data»

function main() {   // mã máy do JIT sinh → trang ảo 0, 1 «code»
  const local = 7;  // stack → trang ảo F «stack»
  // Buffer.alloc: calloc → vùng lớn đi thẳng mmap, trang có RAM khi bị chạm.
  // Buffer.allocUnsafe: malloc không ghi 0 → có thể chứa dữ liệu cũ của tiến trình
  buf = Buffer.alloc(8192); «alloc»
  counter += buf[0xB04] + local; // đọc 0x3B04: trang 3 (giả sử đang ở swap) «read»
  buf[4096] = 1;                 // lần đầu chạm trang 4 → page fault «touch»
  // JS không lộ con trỏ; RSS chỉ đếm những trang đã thật sự có RAM
  console.log(process.memoryUsage().rss); «print»
}
main();`,
  },
  java: {
    file: 'App.java',
    source: `// App.java: mỗi lần đọc/ghi bộ nhớ, CPU phát ra một ĐỊA CHỈ ẢO
import java.nio.MappedByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.file.Path;
import static java.nio.file.StandardOpenOption.*;

public class App {
  static long counter;            // trường static → trang ảo 2 «data»
  static MappedByteBuffer buf;    // vùng mmap ngoài GC heap → trang ảo 3, 4 «data»

  public static void main(String[] args) throws Exception { // JIT → trang ảo 0, 1 «code»
    int local = 7;                // stack của thread → trang ảo F «stack»
    // ByteBuffer.allocateDirect: malloc + ghi 0 → chạm hết trang ngay lúc cấp.
    // FileChannel.map = mmap thật: trang chỉ có RAM khi bị chạm (lazy)
    try (var ch = FileChannel.open(Path.of("scratch.bin"), CREATE, READ, WRITE)) {
      buf = ch.map(FileChannel.MapMode.READ_WRITE, 0, 8192); «alloc»
    }
    counter += buf.get(0xB04) + local; // đọc 0x3B04: trang 3 (giả sử đang ở swap) «read»
    buf.put(4096, (byte) 1);           // lần đầu chạm trang 4 → page fault «touch»
    System.out.println(counter); // Java không lộ con trỏ; JVM cũng chỉ thấy địa chỉ ảo «print»
  }
}`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: mỗi lần đọc/ghi bộ nhớ, CPU phát ra một ĐỊA CHỈ ẢO
using System.IO.MemoryMappedFiles;

class App {
    static long counter;                          // trường static → trang ảo 2 «data»
    static MemoryMappedViewAccessor buf = null!;  // vùng mmap → trang ảo 3, 4 «data»

    static void Main() {                          // JIT → trang ảo 0, 1 «code»
        int local = 7;                            // stack → trang ảo F «stack»
        // mapName null: vùng nhớ không gắn file (Linux: mmap, Windows: CreateFileMapping).
        // new byte[] lấy từ GC heap; ArrayPool<byte>.Shared.Rent tái dùng mảng cũ
        using var mmf = MemoryMappedFile.CreateNew(null, 8192); «alloc»
        buf = mmf.CreateViewAccessor(); «alloc»
        counter += buf.ReadByte(0xB04) + local;   // đọc 0x3B04: trang 3 (giả sử ở swap) «read»
        buf.Write(4096, (byte)1);                 // lần đầu chạm trang 4 → page fault «touch»
        var va = buf.SafeMemoryMappedViewHandle.DangerousGetHandle();
        Console.WriteLine($"0x{va:X}");           // địa chỉ ẢO, không phải RAM thật «print»
    }
}`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: mỗi lần đọc/ghi bộ nhớ, CPU phát ra một ĐỊA CHỈ ẢO
use memmap2::MmapMut;
use std::sync::atomic::{AtomicU64, Ordering};

static COUNTER: AtomicU64 = AtomicU64::new(0); // vùng data → trang ảo 2 «data»

fn main() -> std::io::Result<()> { // vùng code → trang ảo 0, 1 «code»
    let local = 7u64;               // vùng stack → trang ảo F «stack»
    // Vec::with_capacity(8192): malloc, chưa ghi gì nên kernel chưa cấp trang.
    // memmap2 gọi thẳng mmap(MAP_ANONYMOUS): trang có RAM khi bị chạm lần đầu
    let mut buf = MmapMut::map_anon(8192)?; // → trang ảo 3, 4 «alloc,data»
    COUNTER.fetch_add(buf[0xB04] as u64 + local, Ordering::Relaxed); // đọc 0x3B04 (trang 3, ở swap) «read»
    buf[4096] = 1;                  // lần đầu chạm trang 4 → page fault «touch»
    println!("{:p}", &COUNTER);     // in ra địa chỉ ẢO, không phải RAM thật «print»
    Ok(())
}`,
  },
};

const MMU: CodeFile['variants'] = {
  go: {
    file: 'mmu.go',
    source: `// mmu.go: mô phỏng MMU (phần cứng) và page fault handler (kernel)
const PageSize = 4096 // 4 KB → offset 12 bit

func (m *MMU) Translate(va uint32) (uint32, error) { // MMU làm việc này bằng phần cứng «translate»
	vpn, off := va>>12, va&0xFFF «split»
	frame, hit := m.tlb.Get(vpn) // TLB hit: ~1 ns «tlbhit»
	if !hit { // TLB miss: đọc page table trong RAM «miss»
		pte := m.pageTable[vpn] «pte»
		if !pte.Valid { «invalid»
			return 0, PageFault{VA: va} // trap vào kernel «invalid»
		}
		frame = pte.Frame «frame»
		m.tlb.Insert(vpn, frame) // TLB đầy → bỏ mục lâu chưa dùng «tlbins»
	}
	return frame<<12 | off, nil // địa chỉ vật lý «phys»
}

func (k *Kernel) PageFaultHandler(va uint32, access Access) { // code của kernel «handler»
	vma := k.findVMA(k.current, va) // va có thuộc vùng nhớ đã xin (VMA)? «vma»
	if vma == nil || !vma.Allows(access) { «segv»
		k.kill(k.current, SIGSEGV) // Segmentation fault «segv»
		return «segv»
	}
	pte := &k.current.pageTable[va>>12] // (Linux: do_anonymous_page / do_swap_page) «kpte»
	frame := k.allocFreeFrame() «alloc»
	if pte.OnDisk { «swap»
		k.readFromSwap(pte, frame) // chậm: cỡ mili giây «swap»
	} else { «zero»
		k.zeroFill(frame) // trang mới, lần đầu chạm «zero»
	}
	pte.Frame, pte.Valid = frame, true «map»
	k.restartInstruction() // CPU chạy lại lệnh vừa lỗi «restart»
}
`,
  },
  node: {
    file: 'mmu.ts',
    source: `// mmu.ts: mô phỏng MMU (phần cứng) và page fault handler (kernel)
const PAGE = 4096; // 4 KB → offset 12 bit

function translate(va: number): number { // MMU làm việc này bằng phần cứng «translate»
  const vpn = va >>> 12, off = va & 0xfff; «split»
  let frame = tlb.get(vpn); // TLB hit: ~1 ns «tlbhit»
  if (frame === undefined) { // TLB miss: đọc page table trong RAM «miss»
    const pte = pageTable[vpn]; «pte»
    if (!pte.valid) «invalid»
      throw new PageFault(va); // trap vào kernel «invalid»
    frame = pte.frame; «frame»
    tlb.insert(vpn, frame); // TLB đầy → bỏ mục lâu chưa dùng «tlbins»
  }
  return (frame << 12) | off; // địa chỉ vật lý «phys»
}

function pageFaultHandler(va: number, access: Access) { // code của kernel «handler»
  const vma = findVma(current, va); // va có thuộc vùng nhớ đã xin (VMA)? «vma»
  if (!vma || !vma.allows(access)) «segv»
    return kill(current, "SIGSEGV"); // Segmentation fault «segv»
  const pte = pageTable[va >>> 12]; // (Linux: do_anonymous_page / do_swap_page) «kpte»
  const frame = allocFreeFrame(); «alloc»
  if (pte.onDisk) readFromSwap(pte, frame); // chậm: cỡ mili giây «swap»
  else zeroFill(frame); // trang mới, lần đầu chạm «zero»
  pte.frame = frame; «map»
  pte.valid = true; «map»
  restartInstruction(); // CPU chạy lại lệnh vừa lỗi «restart»
}
`,
  },
  java: {
    file: 'Mmu.java',
    source: `// Mmu.java (Java 21): mô phỏng MMU (phần cứng) và page fault handler (kernel)
static final int PAGE = 4096; // 4 KB → offset 12 bit

int translate(int va) throws PageFault { // MMU làm việc này bằng phần cứng «translate»
    int vpn = va >>> 12, off = va & 0xFFF; «split»
    Integer frame = tlb.get(vpn); // TLB hit: ~1 ns «tlbhit»
    if (frame == null) { // TLB miss: đọc page table trong RAM «miss»
        Pte pte = pageTable[vpn]; «pte»
        if (!pte.valid) «invalid»
            throw new PageFault(va); // trap vào kernel «invalid»
        frame = pte.frame; «frame»
        tlb.put(vpn, frame); // LinkedHashMap kiểu LRU: đầy → bỏ mục lâu chưa dùng «tlbins»
    }
    return (frame << 12) | off; // địa chỉ vật lý «phys»
}

void pageFaultHandler(int va, Access access) { // code của kernel «handler»
    Vma vma = findVma(current, va); // va có thuộc vùng nhớ đã xin (VMA)? «vma»
    if (vma == null || !vma.allows(access)) { «segv»
        kill(current, Signal.SIGSEGV); // Segmentation fault «segv»
        return; «segv»
    }
    Pte pte = pageTable[va >>> 12]; // (Linux: do_anonymous_page / do_swap_page) «kpte»
    int frame = allocFreeFrame(); «alloc»
    if (pte.onDisk) readFromSwap(pte, frame); // chậm: cỡ mili giây «swap»
    else zeroFill(frame); // trang mới, lần đầu chạm «zero»
    pte.frame = frame; «map»
    pte.valid = true; «map»
    restartInstruction(); // CPU chạy lại lệnh vừa lỗi «restart»
}
`,
  },
  csharp: {
    file: 'Mmu.cs',
    source: `// Mmu.cs: mô phỏng MMU (phần cứng) và page fault handler (kernel)
const int Page = 4096; // 4 KB → offset 12 bit

uint Translate(uint va) // MMU làm việc này bằng phần cứng «translate»
{
    uint vpn = va >> 12, off = va & 0xFFF; «split»
    bool hit = tlb.TryGetValue(vpn, out uint frame); // TLB hit: ~1 ns «tlbhit»
    if (!hit) // TLB miss: đọc page table trong RAM «miss»
    {
        var pte = pageTable[vpn]; «pte»
        if (!pte.Valid) «invalid»
            throw new PageFault(va); // trap vào kernel «invalid»
        frame = pte.Frame; «frame»
        tlb.Insert(vpn, frame); // TLB đầy → bỏ mục lâu chưa dùng «tlbins»
    }
    return (frame << 12) | off; // địa chỉ vật lý «phys»
}

void PageFaultHandler(uint va, Access access) // code của kernel «handler»
{
    var vma = FindVma(current, va); // va có thuộc vùng nhớ đã xin (VMA)? «vma»
    if (vma is null || !vma.Allows(access)) «segv»
    {
        Kill(current, Signal.SIGSEGV); // Segmentation fault «segv»
        return; «segv»
    }
    var pte = pageTable[va >> 12]; // (Linux: do_anonymous_page / do_swap_page) «kpte»
    uint frame = AllocFreeFrame(); «alloc»
    if (pte.OnDisk) ReadFromSwap(pte, frame); // chậm: cỡ mili giây «swap»
    else ZeroFill(frame); // trang mới, lần đầu chạm «zero»
    (pte.Frame, pte.Valid) = (frame, true); «map»
    RestartInstruction(); // CPU chạy lại lệnh vừa lỗi «restart»
}
`,
  },
  rust: {
    file: 'mmu.rs',
    source: `// mmu.rs: mô phỏng MMU (phần cứng) và page fault handler (kernel)
const PAGE: u32 = 4096; // 4 KB → offset 12 bit

impl Mmu {
    fn translate(&mut self, va: u32) -> Result<u32, PageFault> { // MMU làm việc này bằng phần cứng «translate»
        let (vpn, off) = (va >> 12, va & 0xFFF); «split»
        let frame = match self.tlb.get(vpn) { «tlbhit»
            Some(frame) => frame, // TLB hit: ~1 ns «tlbhit»
            None => { // TLB miss: đọc page table trong RAM «miss»
                let pte = &self.page_table[vpn as usize]; «pte»
                if !pte.valid { «invalid»
                    return Err(PageFault { va }); // trap vào kernel «invalid»
                }
                self.tlb.insert(vpn, pte.frame); // TLB đầy → bỏ mục lâu chưa dùng «frame,tlbins»
                pte.frame «frame»
            }
        };
        Ok((frame << 12) | off) // địa chỉ vật lý «phys»
    }
}

impl Kernel {
    fn page_fault_handler(&mut self, va: u32, access: Access) { // code của kernel «handler»
        let vma = self.current.find_vma(va); // va có thuộc vùng nhớ đã xin (VMA)? «vma»
        if !vma.is_some_and(|v| v.allows(access)) { «segv»
            return self.kill(Signal::SIGSEGV); // Segmentation fault «segv»
        }
        let frame = self.alloc_free_frame(); // xin frame trước khi mượn &mut pte «alloc»
        let pte = &mut self.current.page_table[(va >> 12) as usize]; // (Linux: do_anonymous_page / do_swap_page) «kpte»
        if pte.on_disk { «swap»
            self.swap.read_into(pte, frame); // chậm: cỡ mili giây «swap»
        } else { «zero»
            self.ram.zero_fill(frame); // trang mới, lần đầu chạm «zero»
        }
        (pte.frame, pte.valid) = (frame, true); «map»
        self.restart_instruction(); // CPU chạy lại lệnh vừa lỗi «restart»
    }
}
`,
  },
};

function fmtTime(ns: number) {
  if (ns >= 1_000_000) return `${(ns / 1_000_000).toFixed(2)} ms`;
  if (ns >= 1000) return `${(ns / 1000).toFixed(2)} µs`;
  return `${ns} ns`;
}

function build(inputs: Record<string, unknown>) {
  const presetKey = String(inputs.preset ?? 'mixed');
  const seq = PRESETS[presetKey] ?? PRESETS.mixed;
  const tlbSize = Number(inputs.tlb ?? 2);

  const r = recorder<S>({
    seq,
    idx: -1,
    va: null,
    pa: null,
    phase: 'idle',
    tlb: [],
    tlbHl: null,
    pt: structuredClone(PT0),
    ptHl: null,
    frames: structuredClone(FRAMES0),
    frameHl: null,
    disk: ['VPN 3 (heap)'],
    stats: { hit: 0, miss: 0, fault: 0, ns: 0 },
    results: seq.map(() => null),
    killed: false,
  });
  const s = r.state;
  let clock = 0;

  r.step({
    title: 'Mỗi tiến trình sống trong không gian địa chỉ ảo',
    note: (
      <>
        <p>
          Con trỏ và tham chiếu trong code của bạn (<code>Con trỏ trong code của bạn (<code>&counter</code>, <code>buf</code>…)counter</code>, <code>buf</code>…) là <b>địa chỉ ảo</b>. Mỗi tiến trình tưởng mình có riêng
          trọn 64 KB (trong bài này, địa chỉ 16 bit) bắt đầu từ 0. RAM thật thì dùng chung cho kernel và mọi tiến trình.
        </p>
        <p className="muted">
          Máy x86-64 thật: địa chỉ ảo 48 bit (256 TB, nửa trên dành cho kernel), page table là cây 4 tầng. Bài này thu nhỏ còn 16 bit và page
          table một tầng cho dễ nhìn; cách tách VPN/offset thì y hệt.
        </p>
        <p>
          Bộ nhớ được chia thành các <b>trang</b> (page) 4 KB. <b>Page table</b> của tiến trình ghi trang ảo nào đang nằm ở <b>frame</b> (ô 4
          KB) nào của RAM. Có trang chưa ở RAM: trang 3 đã bị đẩy ra đĩa (swap), trang 4 vừa được cấp (<code>malloc</code>, <code>make</code>, <code>mmap</code>…) nhưng chưa ai chạm.
        </p>
      </>
    ),
    code: 'app:@data,@code,@stack,@alloc',
    log: log.os(`page 4 KB · RAM 8 frame · TLB ${tlbSize} mục`),
  });
  r.step({
    title: `TLB: bộ nhớ đệm ${tlbSize} mục cho page table`,
    note: (
      <>
        <p>
          Page table nằm trong RAM. Nếu lần truy cập nào cũng phải đọc page table trước, mỗi lệnh load/store tốn ít nhất gấp đôi thời gian
          (gấp 5 với page table 4 tầng). Vì vậy
          MMU (bộ phận dịch địa chỉ trong CPU) có <b>TLB</b>: một cache rất nhỏ, rất nhanh, nhớ vài cặp “trang ảo → frame” vừa dùng.
        </p>
        <p>
          TLB ở đây có <b>{tlbSize}</b> mục và đang trống (giả sử vừa context switch sang tiến trình này; CPU hiện đại gắn
          nhãn PCID cho mục TLB nên không phải lúc nào cũng xoá sạch). Chuỗi địa chỉ sẽ truy cập:{' '}
          <code>{seq.map((v) => hex(v)).join(', ')}</code>.
        </p>
      </>
    ),
    code: 'mmu:@tlbhit',
  });

  const touchTlb = (vpn: number, frame: number): string | null => {
    const hit = s.tlb.find((e) => e.vpn === vpn);
    if (hit) {
      hit.used = ++clock;
      return null;
    }
    let evicted: string | null = null;
    if (s.tlb.length >= tlbSize) {
      const lru = [...s.tlb].sort((a, b) => a.used - b.used)[0];
      evicted = hx(lru.vpn);
      s.tlb = s.tlb.filter((e) => e !== lru);
    }
    s.tlb.push({ vpn, frame, used: ++clock });
    return evicted;
  };

  let firstSplit = true;
  for (let i = 0; i < seq.length; i++) {
    const va = seq[i];
    const vpn = va >> 12;
    const off = va & 0xfff;
    r.step(
      {
        title: `${hex(va)}: VPN = ${hx(vpn)}, offset = ${hex(off, 3)}`,
        note: firstSplit ? (
          <>
            <p>
              CPU cần đọc địa chỉ ảo <b>{hex(va)}</b>. Trang 4 KB = 2<sup>12</sup> byte, nên <b>12 bit thấp</b> (3 chữ số hex cuối) là{' '}
              <b>offset</b>: vị trí trong trang. Các bit còn lại là <b>VPN</b> (virtual page number): số hiệu trang.
            </p>
            <p>
              Offset giữ nguyên khi dịch. Việc của MMU chỉ là đổi VPN {hx(vpn)} thành một số frame.
            </p>
          </>
        ) : (
          <p>
            Địa chỉ ảo {hex(va)}: chữ số hex đầu <b>{hx(vpn)}</b> là VPN, ba chữ số sau <b>{hex(off, 3)}</b> là offset.
          </p>
        ),
        code: 'mmu:@split',
        log: log.app(`truy cập ${hex(va)}`),
      },
      () => {
        s.idx = i;
        s.va = va;
        s.pa = null;
        s.phase = 'split';
        s.tlbHl = null;
        s.ptHl = null;
        s.frameHl = null;
      },
    );
    firstSplit = false;

    const inTlb = s.tlb.find((e) => e.vpn === vpn);
    if (inTlb) {
      const pa = (inTlb.frame << 12) | off;
      r.step(
        {
          title: `TLB hit: VPN ${hx(vpn)} → frame ${inTlb.frame}, đọc RAM ${hex(pa)}`,
          note: (
            <>
              <p>
                TLB có sẵn VPN {hx(vpn)} → frame {inTlb.frame}. Không cần đọc page table. Địa chỉ vật lý = frame {inTlb.frame} ghép offset{' '}
                {hex(off, 3)} = <b>{hex(pa)}</b>, và CPU đọc thẳng RAM.
              </p>
              <p className="muted">Đây là đường nhanh, xảy ra trong &gt;99% truy cập ở chương trình thật nhờ tính cục bộ (locality).</p>
            </>
          ),
          code: 'mmu:@tlbhit,@phys',
          log: log.ok(`TLB hit VPN ${hx(vpn)} → ${hex(pa)}`),
        },
        () => {
          touchTlb(vpn, inTlb.frame);
          s.tlbHl = vpn;
          s.phase = 'tlb-hit';
          s.pa = pa;
          s.frameHl = inTlb.frame;
          s.stats.hit += 1;
          s.stats.ns += 1 + 100;
          s.results[i] = 'hit';
        },
      );
      continue;
    }

    // TLB miss
    r.step(
      {
        title: `TLB miss: chưa biết VPN ${hx(vpn)} ở đâu`,
        note: (
          <p>
            TLB không có VPN {hx(vpn)}. MMU phải đi tra <b>page table</b> trong RAM: thêm một lần truy cập bộ nhớ (cỡ 100 ns) trước khi đọc được dữ
            liệu thật. Trên x86-64 page table có 4 tầng nên một lần miss có thể tốn tới 4 lần đọc.
          </p>
        ),
        code: 'mmu:@miss,@pte',
        log: log.os(`TLB miss VPN ${hx(vpn)}`),
      },
      () => {
        s.phase = 'tlb-miss';
        s.stats.miss += 1;
        s.stats.ns += 1;
      },
    );

    const pte = s.pt.find((p) => p.vpn === vpn);
    if (!pte) {
      r.step(
        {
          title: `Page table: VPN ${hx(vpn)} không thuộc tiến trình`,
          note: (
            <p>
              Dòng VPN {hx(vpn)} không hợp lệ: tiến trình chưa bao giờ xin vùng nhớ này (không phải code, data, heap hay stack). MMU không dịch
              được, nên phát <b>page fault</b> và trap vào kernel.
            </p>
          ),
          code: 'mmu:@pte,@invalid',
          log: log.warn(`PTE[${hx(vpn)}] không tồn tại → page fault`),
        },
        () => {
          s.phase = 'walk';
          s.ptHl = vpn;
          s.stats.ns += 100;
        },
      );
      r.step(
        {
          title: 'Kernel: địa chỉ không hợp lệ → SIGSEGV',
          note: (
            <>
              <p>
                Page fault handler tra danh sách vùng nhớ hợp lệ của tiến trình (VMA, chính là các dòng trong{' '}
                <code>/proc/&lt;pid&gt;/maps</code>): địa chỉ này không thuộc vùng nào. Không có gì để nạp. Kernel
                gửi tín hiệu <b>SIGSEGV</b>, và chương trình chết với dòng quen thuộc <code>Segmentation fault (core dumped)</code>.
              </p>
              <p>
                Thường do con trỏ NULL hoặc rác, hay chỉ số vượt xa ra ngoài mảng. (Truy cập sau <code>free</code> hay tràn mảng một chút
                thường <i>không</i> segfault vì trang đó vẫn hợp lệ: chương trình âm thầm đọc/ghi rác, còn nguy hiểm hơn.) Nhờ bộ nhớ ảo,
                lỗi này chỉ giết tiến trình của bạn: nó không thể đọc nhầm sang RAM của tiến trình khác.
              </p>
            </>
          ),
          code: 'mmu:@handler,@vma,@segv',
          log: log.warn(`SIGSEGV tại ${hex(va)}`),
        },
        () => {
          s.phase = 'segv';
          s.stats.fault += 1;
          s.results[i] = 'segv';
          s.killed = true;
        },
      );
      break;
    }

    let faulted = false;
    if (pte.where !== 'ram') {
      faulted = true;
      const onDisk = pte.where === 'disk';
      r.step(
        {
          title: `PTE ${hx(vpn)}: valid = 0 → page fault`,
          note: (
            <p>
              MMU đọc dòng VPN {hx(vpn)}: bit <b>valid = 0</b>, trang không có trong RAM. MMU không tự giải quyết được: nó phát{' '}
              <b>page fault</b>, CPU dừng lệnh đang chạy và nhảy vào kernel. {onDisk ? 'Trang này từng ở RAM nhưng đã bị đẩy ra swap.' : 'Trang này đã được cấp phát nhưng chưa ai chạm vào lần nào.'}
            </p>
          ),
          code: 'mmu:@pte,@invalid',
          log: log.warn(`page fault VPN ${hx(vpn)} (valid=0)`),
        },
        () => {
          s.phase = 'fault';
          s.ptHl = vpn;
          s.stats.ns += 100;
          s.stats.fault += 1;
        },
      );
      const free = s.frames.findIndex((f) => f.owner === 'free');
      const frame = free >= 0 ? free : 6;
      r.step(
        {
          title: onDisk ? `Kernel đọc trang ${hx(vpn)} từ swap vào frame ${frame}` : `Kernel cấp frame ${frame}, ghi toàn số 0`,
          note: onDisk ? (
            <>
              <p>
                Handler tìm một frame trống (frame {frame}) rồi ra lệnh đọc 4 KB từ vùng swap trên đĩa. Đây là bước <b>cực chậm</b>: SSD cỡ
                0,1 ms, HDD cỡ 5–10 ms (mô phỏng tính 5 ms), tức chậm hơn RAM <b>hàng nghìn tới hàng vạn lần</b>. Loại cần đọc đĩa này gọi
                là <i>major fault</i>. Trong lúc chờ, tiến trình bị BLOCKED, CPU chạy việc khác.
              </p>
              <p className="muted">
                Nếu không còn frame trống, kernel phải đuổi một trang khác ra trước (bài <a href="#/lesson/page-replacement">Thay trang</a>).
              </p>
            </>
          ) : (
            <p>
              Cấp phát (<code>malloc</code>, <code>make</code>, <code>mmap</code>…) chỉ hứa hẹn vùng địa chỉ; RAM thật được cấp <b>lười</b> (lazy), lúc trang bị chạm lần đầu. Kernel lấy frame{' '}
              {frame}, xoá sạch bằng số 0 (để không lộ dữ liệu của tiến trình trước), không cần đọc đĩa. Loại này gọi là <i>minor fault</i>, chỉ
              tốn vài micro giây.
            </p>
          ),
          code: onDisk ? 'mmu:@kpte,@alloc,@swap' : 'mmu:@kpte,@alloc,@zero',
          log: onDisk ? log.os(`swap in VPN ${hx(vpn)} → frame ${frame} (~5 ms)`) : log.os(`zero-fill frame ${frame} cho VPN ${hx(vpn)}`),
        },
        () => {
          s.phase = 'load';
          s.frames[frame] = { owner: 'P', label: `${KIND_NAME[pte.kind]} · VPN ${hx(vpn)}` };
          s.frameHl = frame;
          if (onDisk) s.disk = s.disk.filter((d) => !d.startsWith(`VPN ${hx(vpn)}`));
          s.stats.ns += onDisk ? 5_000_000 : 2_000;
        },
      );
      r.step(
        {
          title: `Cập nhật PTE ${hx(vpn)}: valid = 1, frame = ${frame}; chạy lại lệnh`,
          note: (
            <p>
              Kernel ghi frame {frame} vào page table và bật valid = 1, rồi quay về user mode, cho CPU <b>chạy lại đúng lệnh vừa lỗi</b>. Chương
              trình của bạn không hề biết có page fault, nó chỉ thấy lệnh đó chạy chậm bất thường.
            </p>
          ),
          code: 'mmu:@map,@restart',
          log: log.os(`PTE[${hx(vpn)}] = frame ${frame}, valid=1; restart`),
        },
        () => {
          pte.where = 'ram';
          pte.frame = frame;
          s.phase = 'walk';
          s.frameHl = null;
        },
      );
    }

    const frame = pte.frame!;
    const victim = s.tlb.length >= tlbSize ? [...s.tlb].sort((a, b) => a.used - b.used)[0] : null;
    r.step(
      {
        title: faulted ? `Lần chạy lại: walk ra frame ${frame}, nạp vào TLB` : `Page table: VPN ${hx(vpn)} → frame ${frame} (valid), nạp vào TLB`,
        note: (
          <>
            <p>
              {faulted
                ? `Lệnh chạy lại vẫn TLB miss, nhưng lần này PTE hợp lệ: VPN ${hx(vpn)} → frame ${frame}.`
                : `MMU đọc dòng VPN ${hx(vpn)} trong page table: valid = 1, frame = ${frame}.`}{' '}
              MMU chép cặp này vào TLB để lần sau khỏi phải tra.
            </p>
            {victim && (
              <p>
                TLB đã đầy ({tlbSize} mục), nên phải bỏ mục <b>lâu chưa dùng nhất</b> (LRU): VPN {hx(victim.vpn)} → frame {victim.frame}. Lần
                sau truy cập trang {hx(victim.vpn)} sẽ lại miss.
              </p>
            )}
          </>
        ),
        code: faulted ? 'mmu:@miss,@pte,@frame,@tlbins' : 'mmu:@pte,@frame,@tlbins',
        log: log.os(`walk PTE[${hx(vpn)}] → frame ${frame}; TLB fill`),
      },
      () => {
        const ev = touchTlb(vpn, frame);
        s.phase = 'fill';
        s.ptHl = vpn;
        s.tlbHl = vpn;
        s.stats.ns += faulted ? 101 : 100;
        void ev;
      },
    );
    const pa = (frame << 12) | off;
    const logs: LogEntry[] = [log.ok(`${hex(va)} → ${hex(pa)}`)];
    r.step(
      {
        title: `Địa chỉ vật lý ${hex(pa)}: đọc dữ liệu`,
        note: (
          <p>
            Ghép frame {frame} (= {hex(frame << 12)}) với offset {hex(off, 3)} được <b>{hex(pa)}</b>. Đến giờ CPU mới thực sự đọc dữ liệu từ
            RAM. Tổng cộng lần truy cập này: {faulted ? 'page fault + ' : ''}TLB miss + đọc page table + đọc dữ liệu.
          </p>
        ),
        code: 'mmu:@phys',
        log: logs,
      },
      () => {
        s.phase = 'access';
        s.pa = pa;
        s.frameHl = frame;
        s.ptHl = null;
        s.stats.ns += 100;
        s.results[i] = faulted ? 'fault' : 'miss';
      },
    );
  }

  // Tổng kết
  const st = s.stats;
  const total = st.hit + st.miss;
  const cold = new Set(seq.slice(0, total).map((v) => v >> 12)).size;
  const capacity = st.miss - cold;
  const summary: ReactNode = s.killed ? (
    <>
      <p>
        Tiến trình bị kernel giết vì truy cập một trang không thuộc về nó. Trước đó: {st.hit} TLB hit, {st.miss} TLB miss.
      </p>
      <p>
        Thử chọn chuỗi địa chỉ khác trong <b>Inputs</b>: <i>“Vòng lặp (locality)”</i> để thấy TLB hit liên tục, hoặc <i>“Có page fault”</i>{' '}
        để thấy swap và lazy allocation.
      </p>
    </>
  ) : (
    <>
      <p>
        {total} lần truy cập: <b>{st.hit}</b> TLB hit, <b>{st.miss}</b> TLB miss, <b>{st.fault}</b> page fault. Thời gian ước tính{' '}
        <b>{fmtTime(st.ns)}</b>.{' '}
        {st.fault > 0
          ? 'Gần như toàn bộ là do page fault phải đọc đĩa: một lần swap-in đắt hơn hàng chục nghìn lần đọc RAM.'
          : 'Không có page fault nên mọi thứ chỉ tốn cỡ trăm nano giây mỗi lần.'}
      </p>
      <p>
        Chuỗi này chạm {cold} trang khác nhau nên có {cold} lần miss <b>bắt buộc</b> (lần đầu gặp trang).{' '}
        {capacity > 0
          ? `${capacity} lần miss còn lại là do TLB chỉ có ${tlbSize} mục: trang vừa bị bỏ ra lại được dùng tiếp. Tăng số mục TLB để thấy chúng biến mất.`
          : `Không có miss nào do TLB quá nhỏ: ${tlbSize} mục đủ chứa mọi trang đang dùng xen kẽ. Thử giảm số mục TLB xuống 1 để thấy các trang tranh nhau một ô.`}{' '}
        Chương trình thật cũng vậy: truy cập nhảy lung tung trên vùng nhớ lớn làm TLB miss tăng vọt.
      </p>
    </>
  );
  r.step(
    {
      title: s.killed ? 'Tổng kết: Segmentation fault' : `Tổng kết: ${st.hit}/${total} TLB hit, ${st.fault} page fault`,
      note: summary,
      code: s.killed ? 'mmu:@segv' : 'mmu:@translate,@split,@tlbhit,@miss,@pte,@invalid,@frame,@tlbins,@phys',
      log: s.killed ? log.warn('process killed (SIGSEGV)') : log.ok(`hit=${st.hit} miss=${st.miss} fault=${st.fault} ≈ ${fmtTime(st.ns)}`),
    },
    () => {
      s.phase = s.killed ? 'segv' : 'done';
      s.idx = seq.length;
      s.tlbHl = null;
      s.ptHl = null;
      s.frameHl = null;
    },
  );
  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const RES_TONE: Record<string, Tone> = { hit: 'ok', miss: 'kernel', fault: 'danger', segv: 'danger' };

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const tlbSize = Number(inputs.tlb ?? 2);
  const va = s.va;
  const vpn = va === null ? null : va >> 12;
  const off = va === null ? null : va & 0xfff;
  const ph = s.phase;
  const missPath = ph === 'tlb-miss' || ph === 'walk' || ph === 'fault' || ph === 'fill';
  const faultPath = ph === 'fault' || ph === 'load' || ph === 'segv';

  const ptRows: { key: string; cells: ReactNode[]; vpn: number | null }[] = [];
  for (const p of s.pt) {
    if (p.vpn === 0xf) {
      ptRows.push({
        key: 'gap',
        vpn: null,
        cells: ['5…E', '0', '-', <span style={{ color: 'var(--muted)' }}>không dùng</span>],
      });
    }
    ptRows.push({
      key: String(p.vpn),
      vpn: p.vpn,
      cells: [
        hx(p.vpn),
        <b style={{ color: p.where === 'ram' ? 'var(--c-ok)' : 'var(--c-danger)' }}>{p.where === 'ram' ? '1' : '0'}</b>,
        p.frame ?? '-',
        <span>
          {KIND_NAME[p.kind]}
          {p.where === 'disk' ? ' · swap' : p.where === 'new' ? ' · mới' : ''}
        </span>,
      ],
    });
  }
  const ptHlIdx = ptRows.findIndex((row) => (s.ptHl !== null && row.vpn === s.ptHl) || (s.ptHl !== null && row.key === 'gap' && !s.pt.some((p) => p.vpn === s.ptHl)));

  const frameY = (f: number) => 124 + f * 31;

  return (
    <Stage label="Dịch địa chỉ ảo qua TLB và page table">
      <Label x={20} y={36} size={15} weight={700}>
        Chuỗi truy cập:
      </Label>
      {s.seq.map((a, i) => {
        const res = s.results[i];
        const cur = i === s.idx;
        return (
          <Pill
            key={i}
            x={140 + i * 64}
            y={21}
            text={hex(a)}
            tone={res ? RES_TONE[res] : cur ? 'app' : 'muted'}
            solid={cur}
          />
        );
      })}
      <Label x={850} y={36} size={13} anchor="end" tone="ok" weight={700}>
        hit
      </Label>
      <Label x={895} y={36} size={13} anchor="end" tone="kernel" weight={700}>
        miss
      </Label>
      <Label x={940} y={36} size={13} anchor="end" tone="danger" weight={700}>
        fault
      </Label>

      {/* Địa chỉ ảo */}
      <Box x={20} y={60} w={280} h={140} title="CPU phát địa chỉ ảo" sub="16 bit = VPN 4 bit + offset 12 bit" tone="app" active={ph === 'split'}>
        {va !== null ? (
          <>
            <text x={40} y={92} fontSize={30} fontWeight={700} className="mono">
              0x
              <tspan style={{ fill: 'var(--c-app)' }}>{hx(vpn!)}</tspan>
              <tspan style={{ fill: 'var(--c-kernel)' }}>{hx(off!).padStart(3, '0')}</tspan>
            </text>
            <text x={170} y={80} fontSize={13} style={{ fill: 'var(--c-app)' }}>
              VPN = {hx(vpn!)}
            </text>
            <text x={170} y={98} fontSize={13} style={{ fill: 'var(--c-kernel)' }}>
              offset = {hex(off!, 3)}
            </text>
            <text x={12} y={124} fontSize={11} className="mono">
              <tspan style={{ fill: 'var(--c-app)' }}>{vpn!.toString(2).padStart(4, '0')}</tspan>
              <tspan style={{ fill: 'var(--muted)' }}> | </tspan>
              <tspan style={{ fill: 'var(--c-kernel)' }}>
                {off!
                  .toString(2)
                  .padStart(12, '0')
                  .replace(/(.{4})/g, '$1 ')
                  .trim()}
              </tspan>
            </text>
          </>
        ) : (
          <text x={12} y={90} fontSize={14} style={{ fill: 'var(--muted)' }}>
            (chưa truy cập)
          </text>
        )}
      </Box>
      <Wire from={[160, 202]} to={[160, 226]} tone="app" arrow="end" active={ph === 'split'} />

      {/* TLB */}
      <Box
        x={20}
        y={228}
        w={280}
        h={160}
        title={`TLB · cache trong MMU (${tlbSize} mục)`}
        tone="kernel"
        active={ph === 'tlb-hit' || ph === 'tlb-miss' || ph === 'fill'}
      />
      {(ph === 'tlb-hit' || ph === 'tlb-miss') && (
        <Pill x={238} y={238} anchor="start" text={ph === 'tlb-hit' ? 'HIT' : 'MISS'} tone={ph === 'tlb-hit' ? 'ok' : 'danger'} solid />
      )}
      <Html x={32} y={256} w={256} h={130}>
        <MiniTable
          tone="kernel"
          head={['VPN', 'frame', 'dùng gần nhất']}
          rows={[...s.tlb]
            .sort((a, b) => a.vpn - b.vpn)
            .map((e) => [hx(e.vpn), e.frame, `#${e.used}`])}
          highlight={[...s.tlb]
            .sort((a, b) => a.vpn - b.vpn)
            .map((e, i) => (e.vpn === s.tlbHl ? i : -1))
            .filter((i) => i >= 0)}
          empty="(trống)"
        />
      </Html>

      {/* Địa chỉ vật lý */}
      <Box x={20} y={400} w={280} h={86} title="Địa chỉ vật lý" tone="hw" active={s.pa !== null && (ph === 'access' || ph === 'tlb-hit')}>
        {s.pa !== null && (
          <text x={12} y={68} fontSize={20} fontWeight={700} className="mono">
            {hex(s.pa)}
            <tspan fontSize={12} fontWeight={400} style={{ fill: 'var(--muted)' }}>
              {' '}
              = frame {s.pa >> 12} + {hex(s.pa & 0xfff, 3)}
            </tspan>
          </text>
        )}
      </Box>

      {/* Page table */}
      <Box x={315} y={60} w={300} h={326} title="Page table" sub="V = bit valid · nằm trong RAM" tone="net" active={missPath && ph !== 'tlb-miss'} />
      <Wire from={[302, 300]} to={[313, 300]} tone="net" arrow="end" active={ph === 'tlb-miss'} />
      <Html x={325} y={112} w={280} h={268}>
        <MiniTable
          tone="net"
          head={['VPN', 'V', 'frame', 'nội dung']}
          rows={ptRows.map((row) => row.cells)}
          highlight={ptHlIdx >= 0 ? [ptHlIdx] : []}
        />
      </Html>

      {/* RAM */}
      <Box x={630} y={60} w={310} h={326} title="RAM vật lý" sub="8 frame × 4 KB" tone="hw" active={ph === 'access' || ph === 'tlb-hit'} />
      {s.frames.map((f, i) => {
        const hl = s.frameHl === i;
        const tone: Tone = f.owner === 'P' ? 'app' : f.owner === 'free' ? 'muted' : 'dns';
        return (
          <g key={i} className={`tone-${hl ? (ph === 'load' ? 'danger' : 'ok') : tone}`}>
            <rect
              x={642}
              y={frameY(i)}
              width={286}
              height={26}
              rx={5}
              style={{
                fill: f.owner === 'free' && !hl ? 'transparent' : 'var(--tone-bg)',
                stroke: 'var(--tone)',
                strokeWidth: hl ? 2.5 : 1.2,
                strokeDasharray: f.owner === 'free' ? '4 3' : undefined,
              }}
            />
            <text x={652} y={frameY(i) + 18} fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
              {i} · {hex(i << 12)}
            </text>
            <text x={756} y={frameY(i) + 18} fontSize={13.5}>
              {f.label}
            </text>
          </g>
        );
      })}
      <Wire from={[617, 250]} to={[628, 250]} tone="net" arrow="end" active={ph === 'fill' || ph === 'access'} />

      {/* Đĩa */}
      <Box x={630} y={400} w={310} h={86} title="Ổ đĩa (swap)" tone="muted" active={ph === 'load' && s.disk.length === 0}>
        <text x={12} y={66} fontSize={13.5} style={{ fill: 'var(--muted)' }}>
          {s.disk.length ? s.disk.join(', ') : '(không còn trang nào của tiến trình)'}
        </text>
      </Box>
      {faultPath && (
        <Box x={315} y={400} w={300} h={86} title={ph === 'segv' ? 'SIGSEGV' : 'Page fault → kernel'} tone="danger" active>
          <text x={12} y={66} fontSize={13.5}>
            {ph === 'segv' ? 'tiến trình bị giết' : ph === 'fault' ? 'trap: CPU nhảy vào kernel' : 'handler đang nạp trang'}
          </text>
        </Box>
      )}
      {ph === 'load' && <Wire from={[628, 443]} to={[617, 443]} tone="danger" arrow="end" active />}

      <Label x={480} y={520} anchor="middle" size={14}>
        TLB hit {s.stats.hit} · miss {s.stats.miss} · page fault {s.stats.fault} · thời gian ước tính {fmtTime(s.stats.ns)}
      </Label>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần bộ nhớ ảo?</h2>
      <ul>
        <li>
          <b>Cô lập</b>: mỗi tiến trình có không gian địa chỉ riêng. Con trỏ hỏng chỉ làm chết chính nó, không đọc trộm được mật khẩu trong
          RAM của tiến trình khác.
        </li>
        <li>
          <b>Đơn giản cho trình biên dịch</b>: chương trình nào cũng có thể giả định code bắt đầu ở cùng một địa chỉ, stack ở trên cùng.
        </li>
        <li>
          <b>Dùng RAM hiệu quả</b>: chỉ trang thật sự được chạm mới cần RAM (lazy allocation), trang ít dùng có thể đẩy ra đĩa, thư viện dùng
          chung (libc) chỉ cần một bản trong RAM cho mọi tiến trình.
        </li>
      </ul>

      <h2>Cách dịch một địa chỉ</h2>
      <ol>
        <li>Tách địa chỉ ảo: bit thấp là offset (trang 4 KB → 12 bit), bit cao là VPN.</li>
        <li>Tra TLB. Hit: có ngay số frame.</li>
        <li>Miss: MMU đọc page table trong RAM (x86-64: cây 4 tầng). Nạp kết quả vào TLB.</li>
        <li>PTE có valid = 0: page fault, kernel xử lý rồi cho chạy lại lệnh.</li>
        <li>Địa chỉ vật lý = frame × 4096 + offset.</li>
      </ol>
      <table>
        <thead>
          <tr>
            <th>Trường hợp</th>
            <th>Chi phí cỡ</th>
            <th>Ghi chú</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>TLB hit</td>
            <td>~1 ns</td>
            <td>Song song với việc tra cache L1</td>
          </tr>
          <tr>
            <td>TLB miss</td>
            <td>10–100 ns</td>
            <td>Đọc page table, thường trúng cache CPU</td>
          </tr>
          <tr>
            <td>Minor fault</td>
            <td>~1–5 µs</td>
            <td>Trang mới (zero-fill) hoặc đã có trong page cache</td>
          </tr>
          <tr>
            <td>Major fault</td>
            <td>0,1–10 ms</td>
            <td>Phải đọc đĩa (swap hoặc file mmap)</td>
          </tr>
        </tbody>
      </table>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>“malloc/mmap 1 GB thành công nghĩa là đã có 1 GB RAM.”</b> Không nhất thiết: với demand paging, trang vật lý được cấp khi chạm
          tới. Hàm cấp phát có khởi tạo/ghi dữ liệu có thể chạm trang ngay. Phải xem <code>RES</code>, không suy RAM từ <code>VIRT</code>.
        </li>
        <li>
          <b>“Page fault là lỗi.”</b> Không hẳn. Phần lớn page fault là bình thường (lazy allocation, nạp file mmap). Chỉ truy cập ngoài vùng
          hợp lệ mới thành segfault.
        </li>
        <li>
          <b>“Địa chỉ con trỏ in ra (%p trong C/Go) là địa chỉ RAM.”</b> Đó là địa chỉ ảo; hai tiến trình có thể in ra cùng một giá trị mà trỏ tới hai chỗ
          khác nhau trong RAM.
        </li>
      </ul>

      <h2>Tiến trình, thread và không gian địa chỉ</h2>
      <p>
        Mỗi <b>tiến trình</b> có page table riêng, nên hai tiến trình không nhìn thấy bộ nhớ của nhau (muốn trao đổi phải qua pipe, socket,
        shared memory). Các <b>thread</b> trong cùng tiến trình dùng <i>chung</i> một page table: cùng heap, cùng biến toàn cục, chỉ có stack
        riêng. Vì vậy thread trao đổi dữ liệu rẻ nhưng dễ race (bài <a href="#/lesson/threads-sync">Thread &amp; đồng bộ</a>), và một con trỏ
        hỏng trong một thread làm chết cả tiến trình. Context switch giữa hai tiến trình còn phải đổi page table (TLB có thể bị xoá), nên
        đắt hơn chuyển giữa hai thread.
      </p>
      <p>
        <code>fork()</code> không chép RAM ngay: con dùng chung frame với cha, các trang được đánh dấu chỉ đọc, và chỉ khi một bên{' '}
        <b>ghi</b> thì page fault mới chép riêng trang đó (<b>copy-on-write</b>). Redis dựa vào đó để chụp snapshot (BGSAVE) trong khi vẫn phục
        vụ ghi; nhưng nếu ghi nhiều trong lúc snapshot, số trang bị chép tăng và RAM có thể gần gấp đôi.
      </p>

      <h2>Liên hệ backend</h2>
      <ul>
        <li>
          Khi máy hết RAM và bắt đầu swap, mỗi truy cập vào trang bị đẩy ra là một major fault cỡ mili giây: latency của server tăng vọt dù CPU
          rảnh. Vì vậy nhiều hệ thống (Redis, Elasticsearch, Kubernetes node) khuyên tắt swap hoặc đặt <code>vm.swappiness</code> thấp.
        </li>
        <li>
          Khi thu hồi bộ nhớ không đủ, kernel có thể gọi <b>OOM killer</b>; nạn nhân được chọn theo điểm OOM và cấu hình, không đơn giản là
          tiến trình dùng RAM nhiều nhất. Trong container, chạm <code>memory.max</code> sẽ thử reclaim trước; không giảm được mới có thể
          OOM kill trong cgroup. Xem <code>memory.events</code> và trạng thái <code>OOMKilled</code>.
        </li>
        <li>
          Theo dõi <b>RSS</b> (RAM thật đang chiếm), không phải VIRT. Với Node.js hay JVM, RSS gồm heap do GC quản lý cộng bộ nhớ ngoài heap
          (buffer, thread stack, code JIT); RSS tăng mãi sau mỗi đợt tải là dấu hiệu rò rỉ (bài{' '}
          <a href="#/lesson/garbage-collection">Garbage collection</a>).
        </li>
        <li>
          Database dùng <b>huge pages</b> (2 MB) để một mục TLB phủ được nhiều bộ nhớ hơn, giảm TLB miss. Ngược lại, Redis và MongoDB khuyên tắt{' '}
          <i>Transparent Huge Pages</i>: gộp/tách trang và copy-on-write sau <code>fork</code> có thể gây độ trễ hoặc tăng RAM. Kernel có thể
          chép huge page hoặc tách thành trang nhỏ; cần đối chiếu phiên bản kernel và khuyến nghị của database đang dùng.
        </li>
      </ul>
      <p>
        Xem thêm <a href="#/lesson/page-replacement">Thay trang</a> và <a href="#/lesson/cache-hierarchy">Phân cấp cache</a>.
      </p>
      <pre>
        <code>{`# Số page fault của một lệnh (minor vs major)
/usr/bin/time -v ./app        # "Major (requiring I/O) page faults"
ps -o pid,min_flt,maj_flt,vsz,rss -p <pid>

# Bản đồ không gian địa chỉ ảo và RAM thật của tiến trình
cat /proc/<pid>/maps
pmap -x <pid>
grep -E 'VmRSS|VmSwap|Threads' /proc/<pid>/status

# Toàn máy: RAM, swap-in/out mỗi giây (si, so), OOM
free -h
vmstat 1
dmesg -T | grep -i 'out of memory'
cat /sys/kernel/mm/transparent_hugepage/enabled

# Đếm TLB miss
perf stat -e dTLB-load-misses,iTLB-load-misses ./app`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'virtual-memory',
  section: 'os',
  order: 205,
  level: 'Fresher',
  title: 'Bộ nhớ ảo, page table & TLB',
  short: 'Bộ nhớ ảo',
  summary:
    'Địa chỉ con trỏ trong code của bạn không phải địa chỉ RAM thật. Xem CPU dịch địa chỉ ảo sang vật lý qua TLB và page table.',
  code: [
    { name: 'mmu', lang: 'go', source: '', variants: MMU, caption: 'MMU dịch địa chỉ và kernel xử lý page fault (mô phỏng)' },
    { name: 'app', lang: 'go', source: '', variants: APP, caption: 'Code của bạn chỉ thấy địa chỉ ảo' },
  ],
  inputs: [
    {
      key: 'preset',
      label: 'Chuỗi địa chỉ',
      type: 'select',
      options: [
        { value: 'mixed', label: 'Có page fault (swap + trang mới)' },
        { value: 'locality', label: 'Vòng lặp: code và mảng xen kẽ (locality)' },
        { value: 'segv', label: 'Con trỏ hỏng: segfault' },
      ],
    },
    { key: 'tlb', label: 'Số mục TLB', type: 'range', min: 1, max: 4 },
  ],
  defaults: { preset: 'mixed', tlb: 2 },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Địa chỉ ảo / trang của tiến trình' },
    { tone: 'kernel', label: 'TLB · offset' },
    { tone: 'net', label: 'Page table' },
    { tone: 'hw', label: 'RAM vật lý' },
    { tone: 'danger', label: 'Page fault' },
  ],
};

export default lesson;
