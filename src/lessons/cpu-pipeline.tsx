import type { ReactNode } from 'react';
import type { CodeFile, Lesson, LogEntry, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Label, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

interface Instr {
  id: string;
  text: string;
  dst: string;
  srcs: string[];
  load: boolean;
  desc: string;
}

const PROG: Instr[] = [
  { id: 'I1', text: 'ADD R1, R2, R3', dst: 'R1', srcs: ['R2', 'R3'], load: false, desc: 'R1 = R2 + R3' },
  { id: 'I2', text: 'SUB R4, R1, R5', dst: 'R4', srcs: ['R1', 'R5'], load: false, desc: 'R4 = R1 − R5' },
  { id: 'I3', text: 'AND R6, R1, R7', dst: 'R6', srcs: ['R1', 'R7'], load: false, desc: 'R6 = R1 & R7' },
  { id: 'I4', text: 'LW  R8, 0(R4)', dst: 'R8', srcs: ['R4'], load: true, desc: 'R8 = RAM[R4]' },
  { id: 'I5', text: 'ADD R9, R8, R1', dst: 'R9', srcs: ['R8', 'R1'], load: false, desc: 'R9 = R8 + R1' },
];

interface Fwd {
  reg: string;
  from: number;
  path: 'EX/MEM' | 'MEM/WB';
}
interface Sched {
  IF: number;
  ID: number;
  EX: number;
  MEM: number;
  WB: number;
  /** lệnh gây stall (nếu EX bị đẩy lùi vì phụ thuộc dữ liệu) */
  cause: { p: number; reg: string } | null;
  fwd: Fwd[];
}

function schedule(fwdOn: boolean): Sched[] {
  const out: Sched[] = [];
  PROG.forEach((ins, i) => {
    const IF = i === 0 ? 1 : out[i - 1].ID;
    const ID = i === 0 ? 2 : Math.max(IF + 1, out[i - 1].EX);
    const structural = Math.max(ID + 1, i === 0 ? 0 : out[i - 1].EX + 1);
    let EX = structural;
    let cause: Sched['cause'] = null;
    const producers: { p: number; reg: string }[] = [];
    for (const reg of ins.srcs) {
      for (let p = i - 1; p >= 0; p--) {
        if (PROG[p].dst === reg) {
          producers.push({ p, reg });
          break;
        }
      }
    }
    for (const { p, reg } of producers) {
      const ps = out[p];
      const need = fwdOn ? (PROG[p].load ? ps.EX + 2 : ps.EX + 1) : ps.EX + 3;
      if (need > EX) {
        EX = need;
        cause = { p, reg };
      }
    }
    const fwd: Fwd[] = [];
    if (fwdOn) {
      for (const { p, reg } of producers) {
        const ps = out[p];
        if (EX < ps.EX + 3) fwd.push({ reg, from: p, path: EX - ps.EX === 1 ? 'EX/MEM' : 'MEM/WB' });
      }
    }
    out.push({ IF, ID, EX, MEM: EX + 1, WB: EX + 2, cause, fwd });
  });
  return out;
}

type Cell = { stage: string; stall: boolean } | null;
function cellAt(sc: Sched, c: number): Cell {
  if (c >= sc.IF && c < sc.ID) return { stage: 'IF', stall: c > sc.IF };
  if (c >= sc.ID && c < sc.EX) return { stage: 'ID', stall: c > sc.ID };
  if (c === sc.EX) return { stage: 'EX', stall: false };
  if (c === sc.MEM) return { stage: 'MEM', stall: false };
  if (c === sc.WB) return { stage: 'WB', stall: false };
  return null;
}

const STAGES = ['IF', 'ID', 'EX', 'MEM', 'WB'];
const STAGE_SUB: Record<string, string> = {
  IF: 'lấy lệnh',
  ID: 'giải mã, đọc thanh ghi',
  EX: 'ALU tính',
  MEM: 'đọc/ghi RAM',
  WB: 'ghi thanh ghi',
};
const STAGE_TONE: Record<string, Tone> = { IF: 'app', ID: 'kernel', EX: 'ok', MEM: 'net', WB: 'dns' };

interface S {
  cycle: number;
  events: { text: string; tone?: Tone }[];
  stalls: number;
  done: number;
  showFwdIdea: boolean;
}

const ASM = `; 5 lệnh, đường ống 5 tầng
ADD R1, R2, R3     ; I1: R1 = R2 + R3
SUB R4, R1, R5     ; I2: cần R1 của I1 ngay lập tức
AND R6, R1, R7     ; I3: cũng cần R1
LW  R8, 0(R4)      ; I4: nạp từ RAM, cần R4 của I2
ADD R9, R8, R1     ; I5: cần R8 vừa nạp (load-use)
`;

const HAZARD: CodeFile['variants'] = {
  go: {
    file: 'hazard.go',
    source: `// hazard.go: lệnh được vào EX ở chu kỳ này chưa?
func ExReady(in Instr, cycle int, older []Instr, forwarding bool) bool {
	for _, p := range older { // các lệnh trước còn trong ống
		if !slices.Contains(in.Srcs, p.Dst) {
			continue // không phụ thuộc
		}
		if !forwarding { «nofwd»
			// phải chờ p ghi thanh ghi (WB) rồi mới đọc ở ID «nofwd»
			if cycle <= p.WBCycle { «nofwd»
				return false // → STALL «nofwd»
			}
		} else if p.IsLoad { «load»
			// dữ liệu load chỉ có sau tầng MEM «load»
			if cycle <= p.MEMCycle { «load»
				return false // → STALL 1 chu kỳ «load»
			}
		} else { «alu»
			if cycle <= p.EXCycle { // kết quả ALU có ngay sau EX «alu»
				return false «alu»
			}
		}
	}
	return true // đủ dữ liệu (từ thanh ghi hoặc đường forwarding) «ready»
}
`,
  },
  node: {
    file: 'hazard.ts',
    source: `// hazard.ts: lệnh được vào EX ở chu kỳ này chưa?
export function exReady(instr: Instr, cycle: number, older: Instr[], forwarding: boolean): boolean {
  for (const p of older) {                 // các lệnh trước còn trong ống
    if (!instr.srcs.includes(p.dst)) continue; // không phụ thuộc
    if (!forwarding) { «nofwd»
      // phải chờ p ghi thanh ghi (WB) rồi mới đọc ở ID «nofwd»
      if (cycle <= p.wbCycle) return false;  // → STALL «nofwd»
    } else if (p.isLoad) { «load»
      // dữ liệu load chỉ có sau tầng MEM «load»
      if (cycle <= p.memCycle) return false; // → STALL 1 chu kỳ «load»
    } else { «alu»
      if (cycle <= p.exCycle) return false;  // kết quả ALU có ngay sau EX «alu»
    }
  }
  return true; // đủ dữ liệu (từ thanh ghi hoặc đường forwarding) «ready»
}
`,
  },
  java: {
    file: 'Hazard.java',
    source: `// Hazard.java: lệnh được vào EX ở chu kỳ này chưa?
record Instr(Set<String> srcs, String dst, boolean isLoad, int exCycle, int memCycle, int wbCycle) {}

final class Hazard {
  static boolean exReady(Instr instr, int cycle, List<Instr> older, boolean forwarding) {
    for (Instr p : older) {                          // các lệnh trước còn trong ống
      if (!instr.srcs().contains(p.dst())) continue; // không phụ thuộc
      if (!forwarding) { «nofwd»
        // phải chờ p ghi thanh ghi (WB) rồi mới đọc ở ID «nofwd»
        if (cycle <= p.wbCycle()) return false;      // → STALL «nofwd»
      } else if (p.isLoad()) { «load»
        // dữ liệu load chỉ có sau tầng MEM «load»
        if (cycle <= p.memCycle()) return false;     // → STALL 1 chu kỳ «load»
      } else { «alu»
        if (cycle <= p.exCycle()) return false;      // kết quả ALU có ngay sau EX «alu»
      }
    }
    return true; // đủ dữ liệu (từ thanh ghi hoặc đường forwarding) «ready»
  }
}
`,
  },
  csharp: {
    file: 'Hazard.cs',
    source: `// Hazard.cs: lệnh được vào EX ở chu kỳ này chưa?
public record Instr(string[] Srcs, string Dst, bool IsLoad, int ExCycle, int MemCycle, int WbCycle);

public static class Hazard
{
    public static bool ExReady(Instr instr, int cycle, IEnumerable<Instr> older, bool forwarding)
    {
        foreach (var p in older)                       // các lệnh trước còn trong ống
        {
            if (!instr.Srcs.Contains(p.Dst)) continue; // không phụ thuộc
            if (!forwarding) «nofwd»
            {
                // phải chờ p ghi thanh ghi (WB) rồi mới đọc ở ID «nofwd»
                if (cycle <= p.WbCycle) return false;  // → STALL «nofwd»
            }
            else if (p.IsLoad) «load»
            {
                // dữ liệu load chỉ có sau tầng MEM «load»
                if (cycle <= p.MemCycle) return false; // → STALL 1 chu kỳ «load»
            }
            else if (cycle <= p.ExCycle) return false; // kết quả ALU có ngay sau EX «alu»
        }
        return true; // đủ dữ liệu (từ thanh ghi hoặc đường forwarding) «ready»
    }
}
`,
  },
  rust: {
    file: 'hazard.rs',
    source: `// hazard.rs: lệnh được vào EX ở chu kỳ này chưa?
fn ex_ready(instr: &Instr, cycle: u32, older: &[Instr], forwarding: bool) -> bool {
    for p in older {                         // các lệnh trước còn trong ống
        if !instr.srcs.contains(&p.dst) {
            continue;                        // không phụ thuộc
        }
        if !forwarding { «nofwd»
            // phải chờ p ghi thanh ghi (WB) rồi mới đọc ở ID «nofwd»
            if cycle <= p.wb_cycle { return false; }  // → STALL «nofwd»
        } else if p.is_load { «load»
            // dữ liệu load chỉ có sau tầng MEM «load»
            if cycle <= p.mem_cycle { return false; } // → STALL 1 chu kỳ «load»
        } else if cycle <= p.ex_cycle { «alu»
            return false;                    // kết quả ALU có ngay sau EX «alu»
        }
    }
    true // đủ dữ liệu (từ thanh ghi hoặc đường forwarding) «ready»
}
`,
  },
};

const asmLine = (i: number) => i + 2;

function build(inputs: Record<string, unknown>) {
  const fwdOn = Boolean(inputs.forwarding ?? false);
  const sc = schedule(fwdOn);
  const N = sc[sc.length - 1].WB;
  const totalStalls = sc.reduce((a, x) => a + x.EX - x.ID - 1, 0);

  const r = recorder<S>({ cycle: 0, events: [], stalls: 0, done: 0, showFwdIdea: false });
  const s = r.state;

  r.step(
    {
      title: 'Không có pipeline: 5 lệnh × 5 tầng = 25 chu kỳ',
      note: (
        <>
          <p>
            Mỗi lệnh đi qua 5 tầng: <b>IF</b> (lấy lệnh), <b>ID</b> (giải mã, đọc thanh ghi), <b>EX</b> (ALU), <b>MEM</b> (truy cập
            RAM), <b>WB</b> (ghi kết quả). Đây là chu trình lệnh của bài <a href="#/lesson/instruction-cycle">trước</a>, tách nhỏ hơn.
          </p>
          <p>
            Nếu lệnh sau chờ lệnh trước xong hẳn, mỗi lúc chỉ có <b>một tầng</b> làm việc, 4 tầng kia ngồi chơi. 5 lệnh tốn 25 chu kỳ.
          </p>
        </>
      ),
      code: 'program.asm:1-6',
      log: log.os('không pipeline: 25 chu kỳ'),
    },
    () => {},
  );
  r.step(
    {
      title: 'Ý tưởng: dây chuyền lắp ráp',
      note: (
        <>
          <p>
            Giống tiệm giặt: máy giặt xong mẻ 1 thì chuyển sang máy sấy, và máy giặt nhận <i>ngay</i> mẻ 2. Pipeline làm vậy với lệnh:
            khi I1 sang ID, I2 vào IF. Lý tưởng là <b>mỗi chu kỳ xong một lệnh</b>: 5 lệnh tốn 5 + 4 = 9 chu kỳ.
          </p>
          <p>
            Mỗi lệnh vẫn mất 5 chu kỳ (độ trễ không giảm), nhưng <b>thông lượng</b> tăng gần 5 lần.
          </p>
        </>
      ),
      code: 'program.asm:2-3',
      log: log.os('lý tưởng: 9 chu kỳ, CPI = 1'),
    },
    () => {},
  );
  r.step(
    {
      title: 'Vấn đề: I2 cần R1 trước khi I1 ghi xong',
      note: (
        <>
          <p>
            I1 tính R1 ở tầng EX nhưng chỉ <b>ghi vào thanh ghi ở WB</b> (chu kỳ 5). I2 lại đọc R1 ở tầng ID (chu kỳ 3). Đọc lúc đó sẽ ra
            giá trị <b>cũ</b>. Đây là <b>data hazard</b> loại RAW (read after write).
          </p>
          <p>
            {fwdOn ? (
              <>
                Đang bật <b>forwarding</b>: phần cứng có thêm dây "đường tắt" đưa kết quả ALU từ thanh ghi đệm EX/MEM hoặc MEM/WB thẳng
                về đầu vào ALU, không chờ WB.
              </>
            ) : (
              <>
                Đang <b>tắt forwarding</b>: bộ phát hiện hazard chỉ còn cách <b>stall</b>: giữ I2 lại ở ID và chèn "bong bóng"
                (bubble, lệnh rỗng) vào EX cho tới khi R1 được ghi.
              </>
            )}
          </p>
        </>
      ),
      code: 'program.asm:2-3',
      log: log.warn('RAW hazard: I2 đọc R1 trước khi I1 ghi'),
    },
    () => {
      s.showFwdIdea = fwdOn;
    },
  );

  for (let c = 1; c <= N; c++) {
    const evs: { text: string; tone?: Tone }[] = [];
    const notes: ReactNode[] = [];
    const logs: LogEntry[] = [];
    let codeRef = '';
    let stallsNow = 0;
    PROG.forEach((ins, i) => {
      const x = sc[i];
      if (x.IF === c) {
        notes.push(
          <p key={`if${i}`}>
            {ins.id} <code>{ins.text}</code> được nạp (IF).
          </p>,
        );
        if (!codeRef) codeRef = `program.asm:${asmLine(i)}`;
      }
      const cell = cellAt(x, c);
      if (cell?.stall && cell.stage === 'ID') {
        stallsNow++;
        const ca = x.cause;
        const why = ca
          ? fwdOn
            ? PROG[ca.p].load
              ? `${ins.id} cần ${ca.reg} do ${PROG[ca.p].id} (LW) nạp, nhưng dữ liệu chỉ có sau tầng MEM. Kể cả có forwarding vẫn phải chờ 1 chu kỳ (load-use hazard).`
              : `${ins.id} chờ ${ca.reg} từ ${PROG[ca.p].id}.`
            : `${ins.id} cần ${ca.reg} nhưng ${PROG[ca.p].id} chưa ghi (WB ở chu kỳ ${sc[ca.p].WB}). ${ins.id} bị giữ ở ID, chèn bubble vào EX.`
          : `${ins.id} chờ lệnh trước rời EX.`;
        notes.push(
          <p key={`st${i}`}>
            <b style={{ color: 'var(--c-danger)' }}>STALL:</b> {why}
          </p>,
        );
        evs.push({ text: `STALL ${ins.id}: chờ ${ca ? `${ca.reg} của ${PROG[ca.p].id}` : 'tầng trước'}`, tone: 'danger' });
        logs.push(log.warn(`c${c}: stall ${ins.id} (chờ ${ca?.reg ?? '?'})`));
        codeRef = fwdOn && ca && PROG[ca.p].load ? 'hazard:@load' : 'hazard:@nofwd';
      }
      if (cell?.stall && cell.stage === 'IF') {
        notes.push(
          <p key={`sif${i}`} className="muted">
            {ins.id} kẹt ở IF vì {PROG[i - 1].id} vẫn đang chiếm tầng ID.
          </p>,
        );
      }
      if (!fwdOn && x.cause && c === x.EX - 1) {
        notes.push(
          <p key={`rd${i}`}>
            {PROG[x.cause.p].id} ghi {x.cause.reg} ở <b>nửa đầu</b> chu kỳ {c}, {ins.id} đọc ở <b>nửa sau</b>: hết hazard, chu kỳ sau{' '}
            {ins.id} được vào EX.
          </p>,
        );
      }
      if (x.EX === c) {
        if (x.fwd.length) {
          for (const f of x.fwd) {
            notes.push(
              <p key={`fw${i}${f.reg}`}>
                <b style={{ color: 'var(--c-ok)' }}>FORWARD:</b> {ins.id} vào EX, lấy {f.reg} trực tiếp từ thanh ghi đệm <b>{f.path}</b>{' '}
                của {PROG[f.from].id}, không chờ WB.
              </p>,
            );
            evs.push({ text: `FORWARD ${f.reg}: ${PROG[f.from].id} → ${ins.id} (${f.path})`, tone: 'ok' });
            logs.push(log.ok(`c${c}: forward ${f.reg} ${PROG[f.from].id}→${ins.id} qua ${f.path}`));
          }
          codeRef = 'hazard:@ready';
        }
      }
      if (x.WB === c) {
        notes.push(
          <p key={`wb${i}`}>
            {ins.id} ghi {ins.dst} (WB) và <b>hoàn thành</b>.
          </p>,
        );
        logs.push(log.os(`c${c}: ${ins.id} xong`));
      }
    });
    if (stallsNow) {
      notes.push(
        <p key="bub" className="muted">
          Tầng EX nhận một bubble: chu kỳ này phần sau đường ống không làm việc gì có ích.
        </p>,
      );
    }
    if (!notes.length) notes.push(<p key="none">Các lệnh tiến lên một tầng.</p>);
    const done = sc.filter((x) => x.WB <= c).length;
    r.step(
      {
        title: `Chu kỳ ${c}${stallsNow ? ': stall' : sc.some((x) => x.EX === c && x.fwd.length) ? ': forwarding' : ''}`,
        note: <>{notes}</>,
        code: codeRef || undefined,
        log: logs,
      },
      () => {
        s.cycle = c;
        s.events = evs;
        s.stalls += stallsNow;
        s.done = done;
      },
    );

    if (!fwdOn && c === sc[1].EX - 1) {
      // sau khi I2 hết stall: giới thiệu forwarding
      r.step(
        {
          title: 'Có cách nào khỏi chờ không?',
          note: (
            <>
              <p>
                Thật ra giá trị R1 đã <b>có sẵn</b> ở đầu ra ALU từ cuối chu kỳ 3, chỉ là chưa được ghi vào thanh ghi. Nếu nối một dây từ đó
                thẳng về đầu vào ALU (forwarding / bypassing), I2 không cần chờ.
              </p>
              <p>
                Xem nốt mô phỏng, rồi bật <b>Forwarding</b> trong tab Inputs để so sánh số chu kỳ.
              </p>
            </>
          ),
          code: 'hazard:@alu,@ready',
        },
        () => {
          s.showFwdIdea = true;
        },
      );
    }
  }

  const cpi = N / PROG.length;
  r.step(
    {
      title: `Kết thúc: ${N} chu kỳ cho 5 lệnh`,
      note: (
        <>
          <p>
            {fwdOn ? 'Có forwarding' : 'Không forwarding'}: <b>{N}</b> chu kỳ, {totalStalls} chu kỳ stall. So với 25 chu kỳ không
            pipeline và 9 chu kỳ lý tưởng.
            {fwdOn
              ? ' Forwarding xoá gần hết stall; chỉ còn load-use hazard (I4 → I5) vì dữ liệu từ RAM về muộn hơn.'
              : ' Hầu hết thời gian mất là do chờ kết quả của lệnh trước.'}
          </p>
          <p>
            Trình biên dịch còn giúp thêm: sắp xếp lại lệnh (instruction scheduling) để chèn lệnh độc lập vào giữa LW và lệnh dùng
            kết quả. Thử {fwdOn ? 'tắt' : 'bật'} <b>Forwarding</b> trong Inputs. Bài tiếp theo: hazard do lệnh rẽ nhánh (
            <a href="#/lesson/branch-prediction">dự đoán rẽ nhánh</a>).
          </p>
        </>
      ),
      log: log.ok(`${N} chu kỳ, CPI ≈ ${cpi.toFixed(1)} (không pipeline: 5.0)`),
    },
    () => {
      s.events = [{ text: `${N} chu kỳ · ${totalStalls} stall · CPI ≈ ${cpi.toFixed(1)}`, tone: fwdOn ? 'ok' : 'kernel' }];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const GX = 210;
const CW = 52;
const GY = 254;
const RH = 32;
const gx = (c: number) => GX + (c - 1) * CW;
const gy = (i: number) => GY + i * RH;

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const fwdOn = Boolean(inputs.forwarding ?? false);
  const sc = schedule(fwdOn);
  const N = sc[sc.length - 1].WB;
  const cols = 14;
  const c = s.cycle;

  const occupant = (st: string): { text: string; tone: Tone; stall?: boolean } => {
    if (c === 0) return { text: '—', tone: 'muted' };
    for (let i = 0; i < PROG.length; i++) {
      const cell = cellAt(sc[i], c);
      if (cell && cell.stage === st) return { text: `${PROG[i].id}${cell.stall ? ' (chờ)' : ''}`, tone: cell.stall ? 'danger' : STAGE_TONE[st], stall: cell.stall };
    }
    const k = STAGES.indexOf(st);
    const before = sc.some((x) => [x.IF, x.ID, x.EX, x.MEM, x.WB][k] < c);
    const after = sc.some((x) => [x.IF, x.ID, x.EX, x.MEM, x.WB][k] > c);
    return before && after ? { text: 'bubble', tone: 'danger' } : { text: '—', tone: 'muted' };
  };

  return (
    <Stage label="Pipeline 5 tầng">
      <Label x={20} y={30} size={18} weight={700}>
        Pipeline 5 tầng · forwarding {fwdOn ? 'BẬT' : 'TẮT'}
      </Label>
      <Label x={940} y={30} size={18} weight={700} anchor="end" mono>
        chu kỳ {c}
      </Label>

      {STAGES.map((st, k) => {
        const o = occupant(st);
        const x = 40 + k * 180;
        return (
          <g key={st}>
            <Box x={x} y={48} w={150} h={100} title={st} sub={STAGE_SUB[st]} tone={STAGE_TONE[st]} active={o.tone !== 'muted' && !o.stall && o.text !== 'bubble'} />
            <g className={`tone-${o.tone}`}>
              <rect x={x + 30} y={108} width={90} height={28} rx={8} style={{ fill: o.tone === 'muted' ? 'transparent' : 'var(--tone-bg)', stroke: 'var(--tone)', strokeDasharray: o.text === 'bubble' ? '4 3' : undefined }} />
              <text x={x + 75} y={127} textAnchor="middle" fontSize={13} fontWeight={700} className="mono" style={{ fill: 'var(--tone)' }}>
                {o.text}
              </text>
            </g>
            {k < 4 && <path d={`M${x + 152},98 L${x + 178},98`} className="tone-muted" style={{ stroke: 'var(--tone)', strokeWidth: 1.6 }} markerEnd="url(#arrow-muted)" />}
          </g>
        );
      })}
      {s.showFwdIdea && (
        <g className="tone-ok">
          <path d="M655,150 C655,196 440,196 440,152" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2.2, strokeDasharray: '6 4' }} markerEnd="url(#arrow-ok)" />
          <text x={548} y={212} textAnchor="middle" fontSize={13} style={{ fill: 'var(--tone)' }}>
            đường tắt (forwarding): kết quả EX/MEM, MEM/WB → đầu vào ALU
          </text>
        </g>
      )}

      {/* Lưới */}
      <text x={20} y={GY - 14} fontSize={13} style={{ fill: 'var(--muted)' }}>
        lệnh \ chu kỳ
      </text>
      {Array.from({ length: cols }).map((_, k) => (
        <text key={k} x={gx(k + 1) + CW / 2} y={GY - 14} textAnchor="middle" fontSize={12} className="mono" style={{ fill: k + 1 === c ? 'var(--c-app)' : 'var(--muted)', fontWeight: k + 1 === c ? 700 : 500 }}>
          {k + 1}
        </text>
      ))}
      {c > 0 && <rect x={gx(c) - 1} y={GY - 4} width={CW + 2} height={RH * 5 + 6} rx={6} className="tone-app" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2 }} />}
      {PROG.map((ins, i) => (
        <g key={ins.id}>
          <text x={20} y={gy(i) + 20} fontSize={13} fontWeight={700} className="mono">
            {ins.id}
          </text>
          <text x={46} y={gy(i) + 20} fontSize={12} className="mono" style={{ fill: 'var(--muted)' }}>
            {ins.text}
          </text>
          {Array.from({ length: cols }).map((_, k) => {
            const cc = k + 1;
            const cell = cc <= c ? cellAt(sc[i], cc) : null;
            const tone: Tone = cell ? (cell.stall ? 'danger' : STAGE_TONE[cell.stage]) : 'muted';
            return (
              <g key={k} className={`tone-${tone}`}>
                <rect
                  x={gx(cc) + 2}
                  y={gy(i) + 2}
                  width={CW - 4}
                  height={RH - 4}
                  rx={5}
                  style={{
                    fill: cell ? 'var(--tone-bg)' : 'transparent',
                    stroke: cell ? 'var(--tone)' : 'var(--line-2)',
                    strokeWidth: cell ? 1.5 : 0.6,
                    strokeDasharray: cell?.stall ? '4 3' : undefined,
                    opacity: cell ? 1 : 0.5,
                  }}
                />
                {cell && (
                  <text x={gx(cc) + CW / 2} y={gy(i) + 20} textAnchor="middle" fontSize={11} fontWeight={700} className="mono" style={{ fill: 'var(--tone)' }}>
                    {cell.stall ? 'stall' : cell.stage}
                  </text>
                )}
              </g>
            );
          })}
        </g>
      ))}
      {/* mũi tên forwarding / đọc sau ghi */}
      {sc.map((x, i) =>
        x.EX <= c
          ? x.fwd.map((f) => {
              const p = f.from;
              const x1 = gx(x.EX - 1) + CW - 6;
              const y1 = gy(p) + RH / 2 + 6;
              const x2 = gx(x.EX) + 8;
              const y2 = gy(i) + 8;
              return (
                <path
                  key={`${i}${f.reg}`}
                  d={`M${x1},${y1} C${x1 + 14},${y1 + 10} ${x2 - 10},${y2 - 12} ${x2},${y2}`}
                  className="tone-ok"
                  style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2, opacity: x.EX === c ? 1 : 0.5 }}
                  markerEnd="url(#arrow-ok)"
                />
              );
            })
          : null,
      )}
      {!fwdOn &&
        sc.map((x, i) =>
          x.cause && x.EX - 1 <= c ? (
            <path
              key={`rd${i}`}
              d={`M${gx(x.EX - 1) + CW / 2},${gy(x.cause.p) + RH - 3} L${gx(x.EX - 1) + CW / 2},${gy(i) + 4}`}
              className="tone-dns"
              style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 1.8, opacity: x.EX - 1 === c ? 1 : 0.45 }}
              markerEnd="url(#arrow-dns)"
            />
          ) : null,
        )}

      {/* Thống kê + hazard unit */}
      <Box x={20} y={428} w={420} h={102} title="Thống kê" tone="app" />
      <text x={36} y={484} fontSize={13} className="mono">
        lệnh xong: {s.done}/5 · stall: {s.stalls}
      </text>
      <text x={36} y={508} fontSize={13} className="mono" style={{ fill: 'var(--muted)' }}>
        tổng: {N} chu kỳ (không pipeline 25, lý tưởng 9)
      </text>
      <Box x={460} y={428} w={480} h={102} title="Hazard unit" tone={s.events.some((e) => e.tone === 'danger') ? 'danger' : 'kernel'} />
      {s.events.length === 0 && (
        <text x={476} y={484} fontSize={13} style={{ fill: 'var(--muted)' }}>
          {c === 0 ? '(chưa chạy)' : 'không có hazard ở chu kỳ này'}
        </text>
      )}
      {s.events.slice(0, 2).map((e, i) => (
        <text key={i} x={476} y={484 + i * 24} fontSize={13} fontWeight={700} className={`mono ${e.tone ? `tone-${e.tone}` : ''}`} style={{ fill: e.tone ? 'var(--tone)' : 'var(--text)' }}>
          {e.text}
        </text>
      ))}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần pipeline?</h2>
      <p>
        Xung nhịp CPU không tăng mãi được (nhiệt, điện năng). Cách tăng tốc là làm nhiều việc cùng lúc. Pipeline chia việc xử lý một
        lệnh thành nhiều tầng ngắn và cho các lệnh liên tiếp chồng lên nhau, nên mỗi chu kỳ có thể hoàn thành một lệnh dù mỗi lệnh
        vẫn mất 5 chu kỳ. CPU x86/ARM hiện đại có khoảng 14–20 tầng, giải mã và chạy 4–8 lệnh mỗi chu kỳ (superscalar).
      </p>

      <h2>Các loại hazard</h2>
      <table>
        <thead>
          <tr>
            <th>Loại</th>
            <th>Nguyên nhân</th>
            <th>Cách xử lý</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Data hazard (RAW)</td>
            <td>Lệnh sau đọc thanh ghi mà lệnh trước chưa ghi</td>
            <td>Stall, forwarding, sắp xếp lại lệnh</td>
          </tr>
          <tr>
            <td>Load-use (một dạng RAW)</td>
            <td>Dữ liệu từ RAM/cache chỉ có sau tầng MEM</td>
            <td>Stall 1 chu kỳ kể cả có forwarding; compiler chèn lệnh độc lập vào giữa</td>
          </tr>
          <tr>
            <td>WAR, WAW</td>
            <td>Hai lệnh dùng chung tên thanh ghi dù không phụ thuộc dữ liệu thật</td>
            <td>Không xảy ra trong ống 5 tầng chạy đúng thứ tự; CPU out-of-order xử lý bằng register renaming</td>
          </tr>
          <tr>
            <td>Control hazard</td>
            <td>Chưa biết lệnh rẽ nhánh đi đâu thì chưa biết nạp lệnh nào</td>
            <td>
              <a href="#/lesson/branch-prediction">Dự đoán rẽ nhánh</a>, xả pipeline khi sai
            </td>
          </tr>
          <tr>
            <td>Structural hazard</td>
            <td>Hai lệnh cùng cần một bộ phận phần cứng</td>
            <td>Nhân đôi phần cứng (ví dụ cache lệnh và cache dữ liệu riêng)</td>
          </tr>
        </tbody>
      </table>
      <p>
        Con số trong mô phỏng (không forwarding 14 chu kỳ, có forwarding 10 chu kỳ) giả định thanh ghi được ghi ở nửa đầu chu kỳ và đọc ở
        nửa sau, nên lệnh phụ thuộc được ở ID đúng chu kỳ WB của lệnh trước.
      </p>

      <h2>CPU thật còn làm gì nữa?</h2>
      <ul>
        <li>
          <b>Out-of-order execution</b>: lệnh đang chờ dữ liệu được để sang bên, các lệnh độc lập phía sau chạy trước. Một "cửa sổ" vài
          trăm lệnh (reorder buffer) đảm bảo kết quả vẫn được ghi nhận theo đúng thứ tự chương trình.
        </li>
        <li>
          <b>Register renaming</b>: hàng trăm thanh ghi vật lý ẩn sau 16 thanh ghi kiến trúc (x86-64), xoá WAR/WAW.
        </li>
        <li>
          Vì vậy thứ làm CPU đứng chờ lâu nhất thường không phải hazard 1 chu kỳ mà là <b>cache miss</b> (hàng trăm chu kỳ, xem bài{' '}
          <a href="#/lesson/cache-hierarchy">Cache</a>) và <b>đoán nhánh sai</b> (~15–20 chu kỳ). Các số này là gần đúng, tuỳ đời CPU.
        </li>
      </ul>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          "Pipeline làm từng lệnh nhanh hơn." Không, nó tăng thông lượng; độ trễ mỗi lệnh thậm chí hơi tăng (thêm thanh ghi đệm giữa các
          tầng).
        </li>
        <li>"Nhiều tầng hơn luôn tốt hơn." Ống càng dài, mỗi lần đoán nhánh sai càng phải xả nhiều lệnh (Pentium 4 với 20–31 tầng là ví dụ).</li>
        <li>"Forwarding xoá mọi stall." Load-use và cache miss vẫn bắt ống phải chờ.</li>
        <li>
          "CPU 100% nghĩa là đang tính toán hết công suất." Lõi có thể đang đứng chờ RAM (stall) mà OS vẫn tính là bận. IPC thấp (dưới
          ~1) là dấu hiệu.
        </li>
      </ul>

      <h2>Liên hệ thực tế với backend</h2>
      <p>
        Backend hiếm khi tối ưu ở mức lệnh máy, nhưng hiểu pipeline giúp đọc đúng số liệu profiling và hiểu vì sao một số đoạn code nóng
        (parse JSON, nén, hash, mã hoá, vòng lặp tổng hợp số liệu) nhanh hay chậm:
      </p>
      <ul>
        <li>
          Chuỗi phụ thuộc dài (mỗi phép tính cần kết quả phép trước) làm CPU không chồng lệnh được. Cộng dồn một mảng bằng 4 biến tích
          luỹ độc lập thường nhanh hơn 1 biến, vì 4 chuỗi cộng chạy xen kẽ. Với số nguyên, compiler <code>-O2</code>/<code>-O3</code>{' '}
          thường tự làm việc này; với float thì không, vì đổi thứ tự cộng làm đổi kết quả.
        </li>
        <li>
          Duyệt linked list là một chuỗi load-use dài: phải có <code>node.next</code> mới biết đọc gì tiếp. Mảng liền nhau cho phép CPU
          nạp nhiều phần tử song song.
        </li>
        <li>
          Đừng đoán, hãy đo IPC (instructions per cycle). IPC cao (2–4) là pipeline đang được tận dụng; IPC thấp là đang chờ bộ nhớ
          hoặc đoán nhánh sai.
        </li>
      </ul>
      <pre>
        <code>{`# IPC: dòng "insn per cycle" trong kết quả
perf stat -e cycles,instructions ./app
perf stat -p <pid> sleep 10       # đo một process đang chạy (Node, JVM...)

# Chu kỳ bị phí vào đâu: frontend / bad speculation / backend / retiring
perf stat --topdown ./app         # hoặc: perf stat -M TopdownL1 ./app

# Xem compiler sắp xếp lệnh
gcc -O2 -S loop.c -o -`}</code>
      </pre>
      <p className="muted">
        Sự kiện <code>stalled-cycles-frontend/backend</code> không có trên nhiều CPU Intel đời mới; nếu perf báo "not supported" thì
        dùng topdown như trên.
      </p>
      <p>
        Liên quan: <a href="#/lesson/instruction-cycle">Chu trình lệnh</a>, <a href="#/lesson/branch-prediction">Dự đoán rẽ nhánh</a>,{' '}
        <a href="#/lesson/cache-hierarchy">Cache</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'cpu-pipeline',
  section: 'arch',
  order: 306,
  level: 'Middle',
  title: 'Pipeline CPU & hazard',
  short: 'Pipeline',
  summary: 'Chồng các giai đoạn của nhiều lệnh lên nhau để tăng thông lượng. Xem data hazard, stall và forwarding.',
  code: [
    { name: 'program.asm', lang: 'text', source: ASM, caption: '5 lệnh có phụ thuộc dữ liệu' },
    { name: 'hazard', lang: 'go', source: '', variants: HAZARD, caption: 'Bộ phát hiện hazard quyết định stall hay chạy tiếp' },
  ],
  inputs: [{ key: 'forwarding', label: 'Forwarding (bypass)', type: 'toggle', hint: 'Tắt: phải chờ WB. Bật: lấy kết quả qua đường tắt.' }],
  defaults: { forwarding: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'IF' },
    { tone: 'kernel', label: 'ID' },
    { tone: 'ok', label: 'EX / forwarding' },
    { tone: 'net', label: 'MEM' },
    { tone: 'dns', label: 'WB / ghi rồi đọc' },
    { tone: 'danger', label: 'Stall / bubble' },
  ],
};

export default lesson;
