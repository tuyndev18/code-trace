import type { ReactNode } from 'react';
import type { CodeFile, Lesson, LogEntry, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Label, Mover, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Op = 'LOAD' | 'STORE' | 'MOVI' | 'ADD' | 'SUBI' | 'JNZ' | 'HALT';
interface Ins {
  op: Op;
  r?: string;
  r2?: string;
  addr?: number;
  imm?: number;
  text: string;
  why: string;
}
type Stg = 'fetch' | 'decode' | 'execute' | 'writeback';
type Spot = 'pc' | 'ir' | 'cu' | 'alu' | `mem${number}` | `reg${string}`;

interface S {
  pc: number;
  ir: string;
  regs: Record<string, number>;
  z: number;
  ram: number[];
  stage: Stg | 'halt' | null;
  memHl: number;
  memWrite: boolean;
  regHl: string;
  alu: { op: string; a: string; b: string; out: string } | null;
  decoded: string[];
  tok: { at: Spot; text: string; tone: Tone } | null;
  busA: string;
  busD: string;
  count: number;
}

const PROGRAMS: Record<string, { name: string; file: string; ins: Ins[]; data: number[] }> = {
  add: {
    name: 'Cộng hai số: z = x + y',
    file: 'add.asm',
    data: [7, 5, 0, 0],
    ins: [
      { op: 'LOAD', r: 'R1', addr: 8, text: 'LOAD  R1, [8]', why: 'R1 ← RAM[8] (x)' },
      { op: 'LOAD', r: 'R2', addr: 9, text: 'LOAD  R2, [9]', why: 'R2 ← RAM[9] (y)' },
      { op: 'ADD', r: 'R1', r2: 'R2', text: 'ADD   R1, R2', why: 'R1 ← R1 + R2' },
      { op: 'STORE', r: 'R1', addr: 10, text: 'STORE R1, [10]', why: 'RAM[10] ← R1 (z)' },
      { op: 'HALT', text: 'HALT', why: 'dừng' },
    ],
  },
  loop: {
    name: 'Vòng lặp: sum = 3 + 2 + 1',
    file: 'loop.asm',
    data: [0, 0, 0, 0],
    ins: [
      { op: 'MOVI', r: 'R1', imm: 3, text: 'MOVI  R1, 3', why: 'i = 3' },
      { op: 'MOVI', r: 'R2', imm: 0, text: 'MOVI  R2, 0', why: 'sum = 0' },
      { op: 'ADD', r: 'R2', r2: 'R1', text: 'ADD   R2, R1', why: 'sum += i' },
      { op: 'SUBI', r: 'R1', imm: 1, text: 'SUBI  R1, 1', why: 'i -= 1 (đặt cờ Z)' },
      { op: 'JNZ', addr: 2, text: 'JNZ   2', why: 'nếu Z = 0 thì nhảy về 2' },
      { op: 'STORE', r: 'R2', addr: 10, text: 'STORE R2, [10]', why: 'RAM[10] ← sum' },
      { op: 'HALT', text: 'HALT', why: 'dừng' },
    ],
  },
};

const asmSource = (p: (typeof PROGRAMS)[string]) => {
  const lines = [`; ${p.name}`, '; địa chỉ: lệnh            ; ý nghĩa'];
  p.ins.forEach((ins, i) => lines.push(`${i}:  ${ins.text.padEnd(16)}; ${ins.why}`));
  p.data.forEach((d, i) => lines.push(`${8 + i}:  .data ${d}`));
  return lines.join('\n') + '\n';
};

const CPU: CodeFile['variants'] = {
  go: {
    file: 'cpu.go',
    source: `// cpu.go: vòng fetch–decode–execute viết bằng phần mềm
// lệnh máy là số 16 bit: [opcode 4 bit][thanh ghi 4 bit][toán hạng 8 bit]
const (HALT = iota; LOAD; STORE; MOVI; ADD; SUBI; JNZ)

func Run(ram []int) {
	pc, z := 0, false
	var regs [4]int // R1..R3 (R0 bỏ trống)
	for { «loop»
		ir := ram[pc] // FETCH: đọc lệnh tại địa chỉ PC «fetch»
		pc++          //        PC trỏ sang lệnh kế tiếp «fetch»
		op, r, x := ir>>12, (ir>>8)&0xF, ir&0xFF // DECODE: tách opcode và toán hạng «decode»
		switch op { // EXECUTE + WRITEBACK
		case HALT:
			return
		case LOAD:
			regs[r] = ram[x]
		case STORE:
			ram[x] = regs[r]
		case MOVI:
			regs[r] = x
		case ADD:
			regs[r] += regs[x] // ALU «alu»
			z = regs[r] == 0   // cờ Zero «alu»
		case SUBI:
			regs[r] -= x     // ALU «alu»
			z = regs[r] == 0 // cờ Zero «alu»
		case JNZ:
			if !z { «jump»
				pc = x // nhảy = ghi đè PC «jump»
			}
		}
	}
}
`,
  },
  node: {
    file: 'cpu.ts',
    source: `// cpu.ts: vòng fetch–decode–execute viết bằng phần mềm
// lệnh máy là số 16 bit: [opcode 4 bit][thanh ghi 4 bit][toán hạng 8 bit]
enum Op { HALT, LOAD, STORE, MOVI, ADD, SUBI, JNZ }

export function run(ram: number[]): void {
  let pc = 0, z = false;
  const regs = [0, 0, 0, 0];             // R1..R3 (R0 bỏ trống)
  while (true) { «loop»
    const ir = ram[pc];                  // FETCH: đọc lệnh tại địa chỉ PC «fetch»
    pc += 1;                             //        PC trỏ sang lệnh kế tiếp «fetch»
    const op = ir >> 12, r = (ir >> 8) & 0xf, x = ir & 0xff; // DECODE: tách opcode và toán hạng «decode»
    switch (op) {                        // EXECUTE + WRITEBACK
      case Op.HALT: return;
      case Op.LOAD: regs[r] = ram[x]; break;
      case Op.STORE: ram[x] = regs[r]; break;
      case Op.MOVI: regs[r] = x; break;
      case Op.ADD: regs[r] += regs[x]; z = regs[r] === 0; break; // ALU + cờ Zero «alu»
      case Op.SUBI: regs[r] -= x; z = regs[r] === 0; break;      // ALU + cờ Zero «alu»
      case Op.JNZ: if (!z) pc = x; break; // nhảy = ghi đè PC «jump»
    }
  }
}
`,
  },
  java: {
    file: 'Cpu.java',
    source: `// Cpu.java: vòng fetch–decode–execute viết bằng phần mềm
// lệnh máy là số 16 bit: [opcode 4 bit][thanh ghi 4 bit][toán hạng 8 bit]
final class Cpu {
  static final int HALT = 0, LOAD = 1, STORE = 2, MOVI = 3, ADD = 4, SUBI = 5, JNZ = 6;

  static void run(int[] ram) {
    int pc = 0;
    boolean z = false;
    int[] regs = new int[4];                // R1..R3 (R0 bỏ trống)
    while (true) { «loop»
      int ir = ram[pc];                     // FETCH: đọc lệnh tại địa chỉ PC «fetch»
      pc++;                                 //        PC trỏ sang lệnh kế tiếp «fetch»
      int op = ir >> 12, r = (ir >> 8) & 0xF, x = ir & 0xFF; // DECODE: tách opcode và toán hạng «decode»
      switch (op) {                         // EXECUTE + WRITEBACK
        case HALT -> { return; }
        case LOAD -> regs[r] = ram[x];
        case STORE -> ram[x] = regs[r];
        case MOVI -> regs[r] = x;
        case ADD -> { regs[r] += regs[x]; z = regs[r] == 0; } // ALU + cờ Zero «alu»
        case SUBI -> { regs[r] -= x; z = regs[r] == 0; }      // ALU + cờ Zero «alu»
        case JNZ -> { if (!z) pc = x; }     // nhảy = ghi đè PC «jump»
        default -> throw new IllegalStateException("opcode lạ: " + op);
      }
    }
  }
}
`,
  },
  csharp: {
    file: 'Cpu.cs',
    source: `// Cpu.cs: vòng fetch–decode–execute viết bằng phần mềm
// lệnh máy là số 16 bit: [opcode 4 bit][thanh ghi 4 bit][toán hạng 8 bit]
public static class Cpu
{
    const int Halt = 0, Load = 1, Store = 2, Movi = 3, Add = 4, Subi = 5, Jnz = 6;

    public static void Run(int[] ram)
    {
        int pc = 0;
        bool z = false;
        var regs = new int[4];                // R1..R3 (R0 bỏ trống)
        while (true) «loop»
        {
            int ir = ram[pc];                 // FETCH: đọc lệnh tại địa chỉ PC «fetch»
            pc++;                             //        PC trỏ sang lệnh kế tiếp «fetch»
            int op = ir >> 12, r = (ir >> 8) & 0xF, x = ir & 0xFF; // DECODE: tách opcode và toán hạng «decode»
            switch (op)                       // EXECUTE + WRITEBACK
            {
                case Halt: return;
                case Load: regs[r] = ram[x]; break;
                case Store: ram[x] = regs[r]; break;
                case Movi: regs[r] = x; break;
                case Add: regs[r] += regs[x]; z = regs[r] == 0; break; // ALU + cờ Zero «alu»
                case Subi: regs[r] -= x; z = regs[r] == 0; break;      // ALU + cờ Zero «alu»
                case Jnz: if (!z) pc = x; break; // nhảy = ghi đè PC «jump»
            }
        }
    }
}
`,
  },
  rust: {
    file: 'cpu.rs',
    source: `// cpu.rs: vòng fetch–decode–execute viết bằng phần mềm
// lệnh máy là số 16 bit: [opcode 4 bit][thanh ghi 4 bit][toán hạng 8 bit]
const HALT: u16 = 0; const LOAD: u16 = 1; const STORE: u16 = 2; const MOVI: u16 = 3;
const ADD: u16 = 4; const SUBI: u16 = 5; const JNZ: u16 = 6;

fn run(ram: &mut [u16]) {
    let (mut pc, mut z) = (0usize, false);
    let mut regs = [0u16; 4];              // R1..R3 (R0 bỏ trống)
    loop { «loop»
        let ir = ram[pc];                  // FETCH: đọc lệnh tại địa chỉ PC «fetch»
        pc += 1;                           //        PC trỏ sang lệnh kế tiếp «fetch»
        let (op, r, x) = (ir >> 12, ((ir >> 8) & 0xF) as usize, (ir & 0xFF) as usize); // DECODE «decode»
        match op {                         // EXECUTE + WRITEBACK
            HALT => return,
            LOAD => regs[r] = ram[x],
            STORE => ram[x] = regs[r],
            MOVI => regs[r] = x as u16,
            ADD => { regs[r] += regs[x]; z = regs[r] == 0; }       // ALU + cờ Zero «alu»
            SUBI => { regs[r] -= x as u16; z = regs[r] == 0; }     // ALU + cờ Zero «alu»
            JNZ => if !z { pc = x },       // nhảy = ghi đè PC «jump»
            _ => panic!("opcode lạ: {op}"),
        }
    }
}
`,
  },
};

const asmLine = (src: string, addr: number) => src.split('\n').findIndex((l) => l.startsWith(`${addr}:`)) + 1;

const STAGE_NAME: Record<Stg, string> = { fetch: 'FETCH', decode: 'DECODE', execute: 'EXECUTE', writeback: 'WRITEBACK' };

function build(inputs: Record<string, unknown>) {
  const prog = PROGRAMS[String(inputs.program ?? 'add')] ?? PROGRAMS.add;
  const src = asmSource(prog);
  const F = prog.file;
  const ram = [...prog.ins.map(() => 0), ...Array(8 - prog.ins.length).fill(0), ...prog.data];

  const r = recorder<S>({
    pc: 0,
    ir: '',
    regs: { R1: 0, R2: 0, R3: 0 },
    z: 0,
    ram,
    stage: null,
    memHl: -1,
    memWrite: false,
    regHl: '',
    alu: null,
    decoded: [],
    tok: null,
    busA: '',
    busD: '',
    count: 0,
  });
  const s = r.state;
  const clear = () => {
    s.memHl = -1;
    s.memWrite = false;
    s.regHl = '';
    s.busA = '';
    s.busD = '';
  };

  r.step(
    {
      title: 'CPU, thanh ghi và RAM',
      note: (
        <>
          <p>
            Chương trình đã được nạp vào <b>RAM</b>: địa chỉ 0–{prog.ins.length - 1} chứa lệnh, 8–11 chứa dữ liệu. Lệnh và dữ liệu nằm
            chung một bộ nhớ: đó là kiến trúc <b>von Neumann</b>.
          </p>
          <p>
            CPU có vài <b>thanh ghi</b> (ô nhớ siêu nhanh ngay trong chip): <b>PC</b> (program counter) giữ địa chỉ lệnh kế tiếp,{' '}
            <b>IR</b> (instruction register) giữ lệnh đang chạy, R1–R3 giữ dữ liệu. CPU lặp mãi một chu trình 4 bước: <b>fetch →
            decode → execute → writeback</b>.
          </p>
        </>
      ),
      code: 'cpu:@loop',
      log: log.os(`nạp ${prog.file}, PC = 0`),
    },
    () => {},
  );

  const seen = new Set<number>();
  let guard = 0;
  while (guard++ < 60) {
    const pc = s.pc;
    const ins = prog.ins[pc];
    const detailed = !seen.has(pc);
    seen.add(pc);
    const ln = `${F}:${asmLine(src, pc)}`;

    // tính trước kết quả
    let res = 0;
    let aV = 0;
    let bV = 0;
    let newPc = pc + 1;
    let jumped = false;
    if (ins.op === 'ADD' || ins.op === 'SUBI') {
      aV = s.regs[ins.r!];
      bV = ins.op === 'ADD' ? s.regs[ins.r2!] : ins.imm!;
      res = ins.op === 'ADD' ? aV + bV : aV - bV;
    }
    if (ins.op === 'JNZ' && s.z === 0) {
      newPc = ins.addr!;
      jumped = true;
    }

    const doFetch = () => {
      clear();
      s.stage = 'fetch';
      s.memHl = pc;
      s.busA = String(pc);
      s.busD = ins.text;
      s.ir = ins.text;
      s.pc = pc + 1;
      s.alu = null;
      s.decoded = [];
      s.tok = { at: 'ir', text: ins.text, tone: 'app' };
    };
    const decodeFields = (): string[] => {
      switch (ins.op) {
        case 'LOAD':
          return [`op: LOAD (đọc RAM)`, `đích: ${ins.r}`, `địa chỉ: ${ins.addr}`];
        case 'STORE':
          return [`op: STORE (ghi RAM)`, `nguồn: ${ins.r}`, `địa chỉ: ${ins.addr}`];
        case 'MOVI':
          return [`op: MOVI (nạp hằng)`, `đích: ${ins.r}`, `hằng số: ${ins.imm}`];
        case 'ADD':
          return [`op: ADD (ALU cộng)`, `đích: ${ins.r}`, `nguồn: ${ins.r}, ${ins.r2}`];
        case 'SUBI':
          return [`op: SUB (ALU trừ)`, `đích: ${ins.r}`, `nguồn: ${ins.r}, ${ins.imm}`];
        case 'JNZ':
          return [`op: JNZ (nhảy nếu Z=0)`, `đích nhảy: ${ins.addr}`, `đọc cờ Z = ${s.z}`];
        default:
          return ['op: HALT', 'dừng CPU'];
      }
    };
    const doDecode = () => {
      clear();
      s.stage = 'decode';
      s.decoded = decodeFields();
      s.tok = { at: 'cu', text: ins.op, tone: 'kernel' };
    };
    const doExecute = () => {
      clear();
      s.stage = 'execute';
      switch (ins.op) {
        case 'LOAD':
          s.memHl = ins.addr!;
          s.busA = String(ins.addr);
          s.busD = String(s.ram[ins.addr!]);
          s.tok = { at: `mem${ins.addr!}`, text: String(s.ram[ins.addr!]), tone: 'net' };
          break;
        case 'STORE':
          s.regHl = ins.r!;
          s.tok = { at: `reg${ins.r!}`, text: String(s.regs[ins.r!]), tone: 'net' };
          break;
        case 'MOVI':
          s.alu = { op: 'MOV', a: String(ins.imm), b: '', out: String(ins.imm) };
          s.tok = { at: 'alu', text: String(ins.imm), tone: 'ok' };
          break;
        case 'ADD':
        case 'SUBI':
          s.alu = { op: ins.op === 'ADD' ? 'ADD' : 'SUB', a: String(aV), b: String(bV), out: String(res) };
          s.z = res === 0 ? 1 : 0;
          s.tok = { at: 'alu', text: String(res), tone: 'ok' };
          break;
        case 'JNZ':
          s.alu = { op: 'Z = 0 ?', a: `Z=${s.z}`, b: '', out: jumped ? 'nhảy' : 'không nhảy' };
          s.tok = { at: 'alu', text: jumped ? `→ ${ins.addr}` : 'đi tiếp', tone: jumped ? 'kernel' : 'muted' };
          break;
        default:
          s.stage = 'halt';
          s.tok = null;
      }
    };
    const doWriteback = () => {
      clear();
      s.stage = 'writeback';
      switch (ins.op) {
        case 'LOAD':
          s.regs[ins.r!] = s.ram[ins.addr!];
          s.regHl = ins.r!;
          s.tok = { at: `reg${ins.r!}`, text: String(s.regs[ins.r!]), tone: 'net' };
          break;
        case 'STORE':
          s.ram[ins.addr!] = s.regs[ins.r!];
          s.memHl = ins.addr!;
          s.memWrite = true;
          s.busA = String(ins.addr);
          s.busD = String(s.regs[ins.r!]);
          s.tok = { at: `mem${ins.addr!}`, text: String(s.regs[ins.r!]), tone: 'net' };
          break;
        case 'MOVI':
          s.regs[ins.r!] = ins.imm!;
          s.regHl = ins.r!;
          s.tok = { at: `reg${ins.r!}`, text: String(ins.imm), tone: 'ok' };
          break;
        case 'ADD':
        case 'SUBI':
          s.regs[ins.r!] = res;
          s.regHl = ins.r!;
          s.tok = { at: `reg${ins.r!}`, text: String(res), tone: 'ok' };
          break;
        case 'JNZ':
          s.pc = newPc;
          s.tok = { at: 'pc', text: String(newPc), tone: jumped ? 'kernel' : 'muted' };
          break;
      }
      s.count += 1;
    };

    if (ins.op === 'HALT') {
      r.step(
        {
          title: `[${pc}] HALT: CPU dừng`,
          note: (
            <p>
              Fetch đọc lệnh tại địa chỉ {pc}, decode thấy opcode <b>HALT</b>, nên không còn execute hay writeback nữa: CPU dừng
              vòng lặp. Trên máy thật, chương trình kết thúc bằng system call <code>exit()</code> và hệ điều hành chuyển CPU cho tiến
              trình khác.
            </p>
          ),
          code: ln,
          log: log.ok(`HALT sau ${s.count} lệnh`),
        },
        () => {
          doFetch();
          s.decoded = decodeFields();
          s.stage = 'halt';
          s.tok = { at: 'cu', text: 'HALT', tone: 'danger' };
          s.count += 1;
        },
      );
      break;
    }

    if (!detailed) {
      const summary: Record<Op, string> = {
        LOAD: `${ins.r} ← RAM[${ins.addr}] = ${s.ram[ins.addr ?? 0]}`,
        STORE: `RAM[${ins.addr}] ← ${s.regs[ins.r ?? 'R1']}`,
        MOVI: `${ins.r} ← ${ins.imm}`,
        ADD: `${ins.r} ← ${aV} + ${bV} = ${res}`,
        SUBI: `${ins.r} ← ${aV} − ${bV} = ${res}${res === 0 ? ' → Z = 1' : ''}`,
        JNZ: jumped ? `Z = 0 → PC ← ${ins.addr}` : 'Z = 1 → không nhảy, đi tiếp',
        HALT: '',
      };
      r.step(
        {
          title: `[${pc}] ${ins.text.replace(/\s+/g, ' ')}: ${summary[ins.op]}`,
          note: (
            <p>
              Lệnh này đã gặp ở vòng trước nên ta chạy gọn cả 4 bước: fetch tại PC = {pc}, decode, execute, writeback.{' '}
              {ins.op === 'JNZ' && !jumped && <b>Z = 1 (i đã về 0) nên vòng lặp kết thúc, PC đi tiếp tới {newPc}.</b>}
              {ins.op === 'JNZ' && jumped && <>Vẫn còn lặp: PC bị ghi đè thành {ins.addr}.</>}
            </p>
          ),
          code: ln,
          log: log.app(`[${pc}] ${summary[ins.op]}`),
        },
        () => {
          doFetch();
          doDecode();
          doExecute();
          doWriteback();
          s.stage = 'writeback';
        },
      );
      if (ins.op === 'JNZ' && !jumped) seen.clear();
      continue;
    }

    /* ---- chi tiết 4 bước ---- */
    const firstFetch = s.count === 0;
    r.step(
      {
        title: `[${pc}] FETCH: đọc lệnh tại địa chỉ ${pc}`,
        note: firstFetch ? (
          <>
            <p>
              CPU đặt giá trị PC = {pc} lên <b>bus địa chỉ</b>. RAM trả nội dung ô {pc} qua <b>bus dữ liệu</b>, CPU chép vào <b>IR</b>.
            </p>
            <p>
              Ngay sau đó PC tăng lên {pc + 1} để trỏ tới lệnh kế tiếp. Chạy tuần tự chỉ đơn giản là "PC cứ tăng dần".
            </p>
          </>
        ) : (
          <p>
            PC = {pc} → RAM trả <code>{ins.text}</code> vào IR, PC ← {pc + 1}.
          </p>
        ),
        code: firstFetch ? 'cpu:@fetch' : ln,
        log: log.os(`fetch [${pc}] → IR = "${ins.text}"`),
      },
      doFetch,
    );
    r.step(
      {
        title: `[${pc}] DECODE: ${ins.op}`,
        note:
          firstFetch ? (
            <p>
              <b>Control unit</b> đọc các bit trong IR: phần đầu là <b>opcode</b> (làm gì), phần sau là <b>toán hạng</b> (với cái
              gì). Nó bật các tín hiệu điều khiển tương ứng: chọn thanh ghi nào, ALU làm phép gì, có đụng RAM không.
            </p>
          ) : (
            <p>
              Opcode <b>{ins.op}</b>: {ins.why}.{' '}
              {ins.op === 'JNZ' ? 'Lệnh nhảy không tính toán dữ liệu; nó quyết định giá trị kế tiếp của PC.' : ''}
              {ins.op === 'STORE' ? 'Lệnh này đi theo chiều ngược lại: từ thanh ghi ra RAM.' : ''}
            </p>
          ),
        code: firstFetch ? 'cpu:@decode' : ln,
        log: log.os(`decode: ${ins.op}`),
      },
      doDecode,
    );

    const exNote: Record<Op, ReactNode> = {
      LOAD: (
        <p>
          Lệnh LOAD cần dữ liệu ở RAM: CPU đặt địa chỉ {ins.addr} lên bus, RAM trả về <b>{s.ram[ins.addr ?? 0]}</b>. Truy cập RAM chậm
          hơn thanh ghi hàng trăm lần, vì thế mới có <a href="#/lesson/cache-hierarchy">cache</a>.
        </p>
      ),
      STORE: (
        <p>
          CPU đọc {ins.r} = <b>{s.regs[ins.r ?? 'R1']}</b> từ register file, chuẩn bị đưa lên bus dữ liệu cùng địa chỉ {ins.addr}.
        </p>
      ),
      MOVI: (
        <p>
          Hằng số {ins.imm} nằm ngay trong lệnh (immediate), không cần đọc RAM. Nó đi thẳng qua ALU.
        </p>
      ),
      ADD: (
        <p>
          Hai giá trị {aV} và {bV} được đưa vào hai cổng của <b>ALU</b>. Mạch cộng (xem bài <a href="#/lesson/logic-gates">Cổng logic</a>)
          cho ra <b>{res}</b>. ALU cũng cập nhật cờ: Z = {res === 0 ? 1 : 0} (kết quả {res === 0 ? 'bằng' : 'khác'} 0).
        </p>
      ),
      SUBI: (
        <p>
          ALU tính {aV} − {bV} = <b>{res}</b> (trừ = cộng bù hai). Kết quả {res === 0 ? 'bằng 0 nên cờ Z = 1' : 'khác 0 nên cờ Z = 0'}.
          Lệnh nhảy ngay sau sẽ đọc cờ này.
        </p>
      ),
      JNZ: (
        <p>
          Kiểm tra cờ Z = {s.z}. {jumped ? `Z = 0 nên điều kiện đúng: sẽ nhảy về địa chỉ ${ins.addr}.` : 'Z = 1 nên không nhảy.'} Đây
          chính là cách <code>if</code>, <code>while</code>, <code>for</code> được biên dịch: phép so sánh đặt cờ, rồi lệnh nhảy có điều
          kiện đọc cờ.
        </p>
      ),
      HALT: null,
    };
    r.step(
      {
        title: `[${pc}] EXECUTE: ${ins.why}`,
        note: exNote[ins.op],
        code:
          ins.op === 'ADD' || ins.op === 'SUBI'
            ? 'cpu:@alu'
            : ins.op === 'JNZ'
              ? 'cpu:@jump'
              : ln,
        log:
          ins.op === 'ADD' || ins.op === 'SUBI'
            ? log.app(`ALU: ${aV} ${ins.op === 'ADD' ? '+' : '-'} ${bV} = ${res}, Z=${res === 0 ? 1 : 0}`)
            : ins.op === 'LOAD'
              ? log.os(`RAM[${ins.addr}] → ${s.ram[ins.addr!]}`)
              : log.app(`execute ${ins.op}`),
      },
      doExecute,
    );

    const wbNote: Record<Op, ReactNode> = {
      LOAD: (
        <p>
          Giá trị vừa đọc được ghi vào <b>{ins.r}</b>. Từ giờ các lệnh sau dùng {ins.r} mà không phải đụng tới RAM.
        </p>
      ),
      STORE: (
        <p>
          RAM[{ins.addr}] ← <b>{s.regs[ins.r ?? 'R1']}</b>. Đây là kết quả "nhìn thấy được" của chương trình: biến trong RAM.
        </p>
      ),
      MOVI: (
        <p>
          {ins.r} ← <b>{ins.imm}</b>.
        </p>
      ),
      ADD: (
        <p>
          Kết quả ALU ghi đè vào {ins.r}: <b>{res}</b>. Giá trị cũ của {ins.r} mất. Một lệnh "nhỏ" như <code>a = a + b</code> trong code
          của bạn là đúng 1 lệnh như thế này (nếu biến đã nằm sẵn trong thanh ghi).
        </p>
      ),
      SUBI: (
        <p>
          {ins.r} ← <b>{res}</b>.
        </p>
      ),
      JNZ: jumped ? (
        <p>
          Ghi đè <b>PC ← {ins.addr}</b>. Lần fetch tới sẽ đọc lệnh ở địa chỉ {ins.addr} thay vì {pc + 1}: vòng lặp quay lại.
        </p>
      ) : (
        <p>PC giữ nguyên {pc + 1}, chương trình chạy tiếp xuống dưới.</p>
      ),
      HALT: null,
    };
    const wbLog: LogEntry =
      ins.op === 'STORE'
        ? log.ok(`RAM[${ins.addr}] ← ${s.regs[ins.r!]}`)
        : ins.op === 'JNZ'
          ? log.os(`PC ← ${newPc}`)
          : log.app(`${ins.r} ← ${ins.op === 'LOAD' ? s.ram[ins.addr!] : ins.op === 'MOVI' ? ins.imm : res}`);
    r.step(
      {
        title: `[${pc}] WRITEBACK: ${
          ins.op === 'STORE' ? `RAM[${ins.addr}] ← ${s.regs[ins.r!]}` : ins.op === 'JNZ' ? `PC ← ${newPc}` : `${ins.r} ← ${ins.op === 'LOAD' ? s.ram[ins.addr!] : ins.op === 'MOVI' ? ins.imm : res}`
        }`,
        note: wbNote[ins.op],
        code: ln,
        log: wbLog,
      },
      doWriteback,
    );
  }

  r.step(
    {
      title: `Tổng kết: ${s.count} lệnh, mỗi lệnh 4 bước`,
      note: (
        <>
          <p>
            Mọi chương trình, từ Node.js tới database, cuối cùng đều là dòng lệnh máy chạy theo đúng chu trình này: <b>fetch</b> (đọc
            lệnh tại PC) → <b>decode</b> → <b>execute</b> (ALU hoặc RAM) → <b>writeback</b>. Rẽ nhánh và vòng lặp chỉ là ghi đè PC.
          </p>
          <p>
            Ở đây mỗi lệnh chiếm trọn 4 bước rồi lệnh sau mới bắt đầu. CPU thật chồng các bước của nhiều lệnh lên nhau: xem bài{' '}
            <a href="#/lesson/cpu-pipeline">Pipeline</a>. Thử đổi chương trình trong <b>Inputs</b> để xem vòng lặp.
          </p>
        </>
      ),
      code: 'cpu:@loop,@fetch',
      log: log.ok(`xong: RAM[10] = ${s.ram[10]}`),
    },
    () => {
      clear();
      s.stage = 'halt';
      s.tok = null;
      s.memHl = 10;
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const rowY = (a: number) => 114 + a * 31;
const REGS = ['R1', 'R2', 'R3'];
const regY = (r: string) => 252 + REGS.indexOf(r) * 30;

function spotXY(at: Spot): [number, number] {
  if (at === 'pc') return [100, 146];
  if (at === 'ir') return [295, 146];
  if (at === 'cu') return [230, 216];
  if (at === 'alu') return [270, 486];
  if (at.startsWith('mem')) return [850, rowY(Number(at.slice(3))) - 5];
  return [520, regY(at.slice(3)) - 5];
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const prog = PROGRAMS[String(inputs.program ?? 'add')] ?? PROGRAMS.add;
  const stages: Stg[] = ['fetch', 'decode', 'execute', 'writeback'];
  const memOn = !!s.busA;
  const tokW = s.tok ? Math.max(30, s.tok.text.length * 7.4 + 14) : 0;
  const pcRow = s.stage === 'halt' && !s.tok ? -1 : s.pc;

  return (
    <Stage label="Chu trình lệnh của CPU">
      <Label x={20} y={30} size={17} weight={700}>
        {prog.name}
      </Label>
      {stages.map((st, i) => {
        const on = s.stage === st;
        return <Pill key={st} x={600 + [0, 66, 142, 226][i]} y={14} text={STAGE_NAME[st]} tone={on ? 'app' : 'muted'} solid={on} />;
      })}

      {/* CPU */}
      <Box x={20} y={50} w={560} h={474} title="CPU" sub={`đã chạy ${s.count} lệnh`} tone="hw" />
      <Box x={40} y={100} w={120} h={66} title="PC" tone="kernel" active={s.stage === 'fetch' || (s.stage === 'writeback' && s.tok?.at === 'pc')} />
      <text x={150} y={156} textAnchor="end" fontSize={22} fontWeight={700} className="mono">
        {s.pc}
      </text>
      <Box x={175} y={100} w={240} h={66} title="IR (lệnh đang chạy)" tone="app" active={s.stage === 'fetch'} />
      <text x={190} y={156} fontSize={15} fontWeight={700} className="mono">
        {s.tok?.at === 'ir' ? '' : s.ir || '—'}
      </text>
      <Box x={430} y={100} w={130} h={66} title="Cờ Z" sub="kết quả = 0?" tone="dns" active={s.stage === 'execute' && (s.alu?.op === 'ADD' || s.alu?.op === 'SUB' || s.alu?.op === 'Z = 0 ?')} />
      <text x={545} y={128} textAnchor="end" fontSize={22} fontWeight={700} className="mono">
        {s.z}
      </text>

      <Box x={40} y={186} w={250} h={160} title="Control unit" sub="giải mã opcode" tone="kernel" active={s.stage === 'decode' || s.stage === 'halt'} />
      {s.decoded.map((d, i) => (
        <text key={i} x={56} y={262 + i * 24} fontSize={13} className="mono">
          {d}
        </text>
      ))}

      <Box x={305} y={186} w={255} h={160} title="Register file" tone="net" />
      {REGS.map((rg) => {
        const hl = s.regHl === rg;
        return (
          <g key={rg} className={`tone-${hl ? 'ok' : 'net'}`}>
            <rect x={320} y={regY(rg) - 20} width={225} height={26} rx={5} style={{ fill: hl ? 'var(--tone-bg)' : 'transparent', stroke: 'var(--tone)', strokeWidth: hl ? 2.5 : 1 }} />
            <text x={332} y={regY(rg) - 2} fontSize={14} fontWeight={700} className="mono">
              {rg}
            </text>
            <text x={420} y={regY(rg) - 2} fontSize={15} className="mono">
              {s.regs[rg]}
            </text>
          </g>
        );
      })}

      {/* ALU */}
      <g className={`tone-${s.alu ? 'ok' : 'muted'}`}>
        <path
          d="M110,372 L230,372 L270,402 L310,372 L430,372 L370,462 L170,462 Z"
          style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: s.stage === 'execute' && s.alu ? 3 : 1.6 }}
        />
        <text x={270} y={430} textAnchor="middle" fontSize={16} fontWeight={700} style={{ fill: 'var(--tone)' }}>
          ALU {s.alu ? `· ${s.alu.op}` : ''}
        </text>
      </g>
      {s.alu && (
        <>
          <text x={170} y={392} textAnchor="middle" fontSize={14} fontWeight={700} className="mono">
            {s.alu.a}
          </text>
          {s.alu.b && (
            <text x={370} y={392} textAnchor="middle" fontSize={14} fontWeight={700} className="mono">
              {s.alu.b}
            </text>
          )}
        </>
      )}
      <Label x={130} y={362} size={12} tone="muted">
        vào A
      </Label>
      <Label x={410} y={362} size={12} tone="muted" anchor="end">
        vào B
      </Label>
      <Label x={320} y={512} size={12} tone="muted">
        kết quả {s.alu ? `= ${s.alu.out}` : ''}
      </Label>

      {/* Bus */}
      <Wire from={[580, 120]} to={[650, 120]} tone="kernel" active={memOn} arrow="end" label="địa chỉ" />
      <Wire from={[650, 170]} to={[580, 170]} tone="net" active={memOn} arrow={s.memWrite ? 'start' : 'end'} label="dữ liệu" />

      {/* RAM */}
      <Box x={650} y={50} w={290} h={474} title="RAM" sub="lệnh 0–7 · dữ liệu 8–11" tone="hw" />
      {s.ram.map((v, a) => {
        const isIns = a < prog.ins.length;
        const isData = a >= 8;
        const hl = s.memHl === a;
        return (
          <g key={a} className={`tone-${hl ? (s.memWrite ? 'ok' : 'kernel') : isIns ? 'app' : 'muted'}`}>
            <rect x={662} y={rowY(a) - 19} width={266} height={28} rx={5} style={{ fill: hl ? 'var(--tone-bg)' : 'transparent', stroke: 'var(--tone)', strokeWidth: hl ? 2.5 : 0.8, opacity: isIns || isData || hl ? 1 : 0.4 }} />
            <text x={672} y={rowY(a)} fontSize={12} className="mono" style={{ fill: 'var(--muted)' }}>
              {a}
            </text>
            <text x={700} y={rowY(a)} fontSize={13} fontWeight={isIns ? 600 : 500} className="mono" style={{ fill: isIns || isData ? 'var(--text)' : 'var(--muted)' }}>
              {isIns ? prog.ins[a].text : isData ? String(v) : '·'}
            </text>
          </g>
        );
      })}
      {pcRow >= 0 && pcRow < prog.ins.length && (
        <Mover x={0} y={rowY(pcRow)}>
          <text x={920} y={0} textAnchor="end" fontSize={13} fontWeight={700} className="tone-kernel" style={{ fill: 'var(--tone)' }}>
            ◀ PC
          </text>
        </Mover>
      )}

      {/* Token di chuyển */}
      {s.tok && (
        <Mover key="tok" x={spotXY(s.tok.at)[0]} y={spotXY(s.tok.at)[1]}>
          <g className={`tone-${s.tok.tone}`}>
            <rect x={-tokW / 2} y={-13} width={tokW} height={24} rx={7} style={{ fill: 'var(--tone)', stroke: 'var(--bg)', strokeWidth: 1.5 }} />
            <text x={0} y={4} textAnchor="middle" fontSize={12} fontWeight={700} className="mono" style={{ fill: 'var(--bg)' }}>
              {s.tok.text}
            </text>
          </g>
        </Mover>
      )}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần hiểu chu trình lệnh?</h2>
      <p>
        Code bạn viết (JS, Python, Go…) cuối cùng được dịch hoặc thông dịch thành <b>lệnh máy</b>. CPU không hiểu biến, hàm hay
        object: nó chỉ lặp lại một vòng đơn giản là đọc lệnh, giải mã, thực thi, ghi kết quả. Hiểu vòng này giúp bạn hình dung chi
        phí thật của code: truy cập RAM đắt, phép cộng trên thanh ghi rẻ, rẽ nhánh khó đoán làm chậm pipeline.
      </p>

      <h2>Cách hoạt động</h2>
      <table>
        <thead>
          <tr>
            <th>Bước</th>
            <th>Việc làm</th>
            <th>Bộ phận</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Fetch</td>
            <td>Đọc lệnh tại địa chỉ PC vào IR, PC += 1 lệnh</td>
            <td>PC, bus, RAM/cache lệnh</td>
          </tr>
          <tr>
            <td>Decode</td>
            <td>Tách opcode và toán hạng, đọc thanh ghi nguồn, bật tín hiệu điều khiển</td>
            <td>Control unit, register file</td>
          </tr>
          <tr>
            <td>Execute</td>
            <td>ALU tính toán, tính địa chỉ, hoặc so sánh cho lệnh nhảy</td>
            <td>ALU, cờ trạng thái</td>
          </tr>
          <tr>
            <td>Memory / Writeback</td>
            <td>Đọc/ghi RAM nếu cần, ghi kết quả vào thanh ghi đích hoặc PC</td>
            <td>Register file, RAM</td>
          </tr>
        </tbody>
      </table>
      <p>
        Lệnh nhảy (<code>JNZ</code>, <code>JMP</code>, <code>CALL</code>, <code>RET</code>) chỉ khác ở chỗ chúng ghi vào PC. Gọi hàm là
        lưu PC cũ lên stack rồi ghi PC mới; <code>return</code> lấy PC cũ ra.
      </p>
      <p>
        Mô hình ở đây đã đơn giản hoá: mỗi lệnh chiếm 1 ô nên PC tăng 1. Trên x86 lệnh dài 1–15 byte nên PC (tên thật là{' '}
        <code>RIP</code>) tăng theo độ dài lệnh; ARM64 mỗi lệnh 4 byte. Lệnh và dữ liệu vẫn chung một RAM (von Neumann), nhưng ở tầng
        L1 cache được tách làm hai (L1 lệnh, L1 dữ liệu) để fetch và load chạy song song.
      </p>

      <h2>Liên hệ thực tế với backend</h2>
      <ul>
        <li>
          <b>Thread = một bộ PC + thanh ghi + stack riêng.</b> Hai thread của cùng một process dùng chung RAM (code, heap) nhưng mỗi
          thread có PC riêng. Khi OS chuyển thread (context switch), nó lưu PC và các thanh ghi của thread cũ vào bộ nhớ rồi nạp của
          thread mới: CPU tiếp tục vòng fetch ở đúng chỗ thread kia dừng. Xem <a href="#/lesson/process-scheduling">Lập lịch tiến trình</a>{' '}
          và <a href="#/lesson/threads-sync">Thread & đồng bộ</a>.
        </li>
        <li>
          <b>System call cũng là đổi PC.</b> Lệnh <code>syscall</code> nhảy vào code của kernel ở chế độ đặc quyền. Khi bạn{' '}
          <code>read()</code> một socket chưa có dữ liệu, kernel đánh dấu thread là "đang chờ" và cho CPU chạy thread khác, nên chờ I/O
          không tốn CPU. Xem <a href="#/lesson/syscall">System call</a>.
        </li>
        <li>
          <b>counter++ không phải một lệnh nguyên tử.</b> Nó thường là load, add, store. Hai thread xen kẽ giữa các bước đó sẽ làm mất
          cập nhật; cần mutex hoặc lệnh atomic (<code>lock xadd</code> trên x86).
        </li>
        <li>
          <b>Interpreter cũng là một vòng fetch–decode–execute</b>, chỉ là viết bằng phần mềm: CPython đọc bytecode, <code>switch</code>{' '}
          theo opcode, thực thi rồi lặp lại. Mỗi bytecode tốn hàng chục lệnh máy, nên JIT (V8, HotSpot JVM, PyPy) dịch đoạn code nóng
          thẳng ra lệnh máy để bỏ lớp vòng lặp này. Xem Bytecode VM.
        </li>
      </ul>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>"Một dòng code = một lệnh máy." Không: <code>total += prices[i]</code> có thể là 3–5 lệnh (tính địa chỉ, load, add, store).</li>
        <li>"CPU làm xong lệnh này mới bắt đầu lệnh sau." CPU hiện đại chồng nhiều lệnh (pipeline) và chạy không theo thứ tự (out-of-order).</li>
        <li>"Biến nằm trong RAM." Trình biên dịch giữ biến hay dùng trong thanh ghi; RAM chỉ được đụng khi cần.</li>
        <li>
          "CPU 3 GHz chạy 3 tỉ lệnh mỗi giây." Có thể nhiều hơn (nhiều lệnh mỗi chu kỳ) hoặc ít hơn rất nhiều (chờ RAM). Chỉ số đúng là
          IPC, đo bằng <code>perf stat</code>.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Xem lệnh máy mà C biên dịch ra (cú pháp Intel)
echo 'int f(int a,int b){return a+b;}' > f.c
gcc -O1 -S -masm=intel f.c -o - | grep -A3 '^f:'   # lea eax, [rdi+rsi] ; ret

# Xem bytecode của Python (một "CPU ảo")
python3 -c "import dis; dis.dis(lambda a, b: a + b)"

# Xem hàm nào của Node.js được V8 JIT dịch ra mã máy
node --trace-opt app.js | grep -i "completed optimizing"

# Đếm số lệnh, số chu kỳ và IPC của một chương trình (Linux)
perf stat -e instructions,cycles ./a.out

# Đếm số lần context switch của một process đang chạy
pidstat -w -p <pid> 1`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/logic-gates">Cổng logic</a> (ALU), <a href="#/lesson/cpu-pipeline">Pipeline</a>,{' '}
        <a href="#/lesson/branch-prediction">Dự đoán rẽ nhánh</a>, <a href="#/lesson/cache-hierarchy">Cache</a>,{' '}
        Bytecode VM.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'instruction-cycle',
  section: 'arch',
  order: 305,
  level: 'Fresher',
  title: 'Chu trình lệnh: fetch, decode, execute',
  short: 'Chu trình lệnh',
  summary:
    'CPU đọc lệnh tại PC, giải mã, thực thi, ghi kết quả vào thanh ghi. Theo từng bước một chương trình assembly nhỏ.',
  code: [
    { name: 'add.asm', lang: 'text', source: asmSource(PROGRAMS.add), caption: 'Chương trình 1: cộng hai biến trong RAM' },
    { name: 'loop.asm', lang: 'text', source: asmSource(PROGRAMS.loop), caption: 'Chương trình 2: vòng lặp có nhảy' },
    { name: 'cpu', lang: 'go', source: '', variants: CPU, caption: 'Vòng fetch–decode–execute viết bằng phần mềm' },
  ],
  inputs: [
    {
      key: 'program',
      label: 'Chương trình',
      type: 'select',
      options: [
        { value: 'add', label: 'Cộng hai số (LOAD, ADD, STORE)' },
        { value: 'loop', label: 'Vòng lặp 3 + 2 + 1 (JNZ)' },
      ],
    },
  ],
  defaults: { program: 'add' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'kernel', label: 'PC / control unit / địa chỉ' },
    { tone: 'app', label: 'Lệnh' },
    { tone: 'net', label: 'Dữ liệu / thanh ghi' },
    { tone: 'ok', label: 'Kết quả ALU / vừa ghi' },
  ],
};

export default lesson;
