import type { ReactNode } from 'react';
import type { Lesson, ViewProps } from '../engine/types';
import { recorder, log, type StepOpts } from '../engine/recorder';
import { Box, Html, Label, Mover, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Op = 'PUSH' | 'LOAD' | 'STORE' | 'ADD' | 'SUB' | 'MUL' | 'LT' | 'LE' | 'GT' | 'JUMP' | 'JUMP_IF_FALSE' | 'PRINT' | 'HALT';
interface Ins {
  op: Op;
  arg?: string | number;
  /** Dòng source tương ứng. */
  line: number;
}
interface Prog {
  name: string;
  source: string;
  code: Ins[];
  labels: Record<number, string>;
  intro: ReactNode;
}

type Val = number | boolean;
interface Item {
  id: string;
  v: Val;
}

interface S {
  pc: number;
  /** Lệnh vừa thực thi (-1: chưa). */
  last: number;
  /** Các lệnh vừa chạy trong bước tua nhanh. */
  ran: number[];
  stack: Item[];
  locals: [string, Val][];
  changed: string | null;
  out: string[];
  executed: number;
  jumps: number;
  iter: number;
  halted: boolean;
}

const I = (op: Op, arg: string | number | undefined, line: number): Ins => ({ op, arg, line });

const PROGS: Record<string, Prog> = {
  sum: {
    name: 'Tổng 1..3 (while)',
    source: `let sum = 0;
let i = 1;
while (i <= 3) {
  sum = sum + i;
  i = i + 1;
}
print(sum);`,
    code: [
      I('PUSH', 0, 1),
      I('STORE', 'sum', 1),
      I('PUSH', 1, 2),
      I('STORE', 'i', 2),
      I('LOAD', 'i', 3),
      I('PUSH', 3, 3),
      I('LE', undefined, 3),
      I('JUMP_IF_FALSE', 17, 3),
      I('LOAD', 'sum', 4),
      I('LOAD', 'i', 4),
      I('ADD', undefined, 4),
      I('STORE', 'sum', 4),
      I('LOAD', 'i', 5),
      I('PUSH', 1, 5),
      I('ADD', undefined, 5),
      I('STORE', 'i', 5),
      I('JUMP', 4, 6),
      I('LOAD', 'sum', 7),
      I('PRINT', undefined, 7),
      I('HALT', undefined, 7),
    ],
    labels: { 4: 'loop:', 17: 'end:' },
    intro: (
      <p>
        Vòng <code>while</code> cộng dồn 1 + 2 + 3. Để ý: bytecode <b>không có</b> lệnh "while". Vòng lặp được dựng từ hai cú nhảy:{' '}
        <code>JUMP_IF_FALSE</code> để thoát và <code>JUMP</code> để quay lại đầu.
      </p>
    ),
  },
  fact: {
    name: 'Giai thừa 4! (while)',
    source: `let n = 4;
let acc = 1;
while (n > 1) {
  acc = acc * n;
  n = n - 1;
}
print(acc);`,
    code: [
      I('PUSH', 4, 1),
      I('STORE', 'n', 1),
      I('PUSH', 1, 2),
      I('STORE', 'acc', 2),
      I('LOAD', 'n', 3),
      I('PUSH', 1, 3),
      I('GT', undefined, 3),
      I('JUMP_IF_FALSE', 17, 3),
      I('LOAD', 'acc', 4),
      I('LOAD', 'n', 4),
      I('MUL', undefined, 4),
      I('STORE', 'acc', 4),
      I('LOAD', 'n', 5),
      I('PUSH', 1, 5),
      I('SUB', undefined, 5),
      I('STORE', 'n', 5),
      I('JUMP', 4, 6),
      I('LOAD', 'acc', 7),
      I('PRINT', undefined, 7),
      I('HALT', undefined, 7),
    ],
    labels: { 4: 'loop:', 17: 'end:' },
    intro: (
      <p>
        Tính 4! = 4 × 3 × 2 bằng vòng <code>while</code> đếm lùi. Chú ý lệnh <code>SUB</code>: thứ tự hai giá trị trên stack quyết định kết
        quả là <code>n - 1</code> hay <code>1 - n</code>.
      </p>
    ),
  },
  max: {
    name: 'Lớn hơn (if/else)',
    source: `let a = 5;
let b = 9;
if (a > b) {
  print(a);
} else {
  print(b);
}`,
    code: [
      I('PUSH', 5, 1),
      I('STORE', 'a', 1),
      I('PUSH', 9, 2),
      I('STORE', 'b', 2),
      I('LOAD', 'a', 3),
      I('LOAD', 'b', 3),
      I('GT', undefined, 3),
      I('JUMP_IF_FALSE', 11, 3),
      I('LOAD', 'a', 4),
      I('PRINT', undefined, 4),
      I('JUMP', 13, 5),
      I('LOAD', 'b', 6),
      I('PRINT', undefined, 6),
      I('HALT', undefined, 7),
    ],
    labels: { 11: 'else:', 13: 'end:' },
    intro: (
      <p>
        Không có vòng lặp, chỉ có <code>if/else</code>. Cũng hai lệnh nhảy, nhưng cả hai đều nhảy <b>tới</b>: một để bỏ qua nhánh{' '}
        <code>if</code>, một để bỏ qua nhánh <code>else</code>.
      </p>
    ),
  },
};

const VM = `const BINOP = {
  ADD: (a, b) => a + b,  SUB: (a, b) => a - b,  MUL: (a, b) => a * b,
  LT: (a, b) => a < b,   LE: (a, b) => a <= b,  GT: (a, b) => a > b,
};

function run(code) {
  const stack = [];                         // operand stack
  const locals = {};                        // biến cục bộ
  let pc = 0;                               // program counter
  while (true) {
    const [op, arg] = code[pc++];           // FETCH, rồi tăng pc
    switch (op) {                           // DECODE + EXECUTE
      case 'PUSH':  stack.push(arg); break;
      case 'LOAD':  stack.push(locals[arg]); break;
      case 'STORE': locals[arg] = stack.pop(); break;
      case 'JUMP':  pc = arg; break;
      case 'JUMP_IF_FALSE':
        if (!stack.pop()) pc = arg;
        break;
      case 'PRINT': console.log(stack.pop()); break;
      case 'HALT':  return;
      default: {                            // ADD SUB MUL LT LE GT
        const b = stack.pop();              // đỉnh stack là vế PHẢI
        const a = stack.pop();
        stack.push(BINOP[op](a, b));
      }
    }
  }
}
`;

const ln = (marker: string) => VM.split('\n').findIndex((l) => l.includes(marker)) + 1;
const L = {
  init: ln('const stack = []'),
  fetch: ln('const [op, arg]'),
  sw: ln('switch (op)'),
  PUSH: ln("case 'PUSH'"),
  LOAD: ln("case 'LOAD'"),
  STORE: ln("case 'STORE'"),
  JUMP: ln("case 'JUMP':"),
  JIF: ln("case 'JUMP_IF_FALSE'"),
  PRINT: ln("case 'PRINT'"),
  HALT: ln("case 'HALT'"),
  bin: ln('default: {'),
};

const SYM: Partial<Record<Op, string>> = { ADD: '+', SUB: '-', MUL: '*', LT: '<', LE: '<=', GT: '>' };
const fmt = (v: Val) => String(v);
const insText = (ins: Ins) => `${ins.op}${ins.arg !== undefined ? ' ' + ins.arg : ''}`;

/** Trạng thái thô của máy ảo (để chạy thử khi tua nhanh). */
interface Raw {
  pc: number;
  stack: Item[];
  locals: [string, Val][];
  out: string[];
  halted: boolean;
}

interface Effect {
  ins: Ins;
  at: number;
  popped: Val[];
  pushed?: Val;
  jumped: boolean;
  stored?: string;
}

let uid = 0;
function exec(m: Raw, code: Ins[]): Effect {
  const at = m.pc;
  const ins = code[m.pc++];
  const eff: Effect = { ins, at, popped: [], jumped: false };
  const push = (v: Val) => {
    m.stack.push({ id: `v${++uid}`, v });
    eff.pushed = v;
  };
  const pop = () => {
    const it = m.stack.pop()!;
    eff.popped.push(it.v);
    return it.v;
  };
  switch (ins.op) {
    case 'PUSH':
      push(ins.arg as number);
      break;
    case 'LOAD':
      push(m.locals.find((l) => l[0] === ins.arg)![1]);
      break;
    case 'STORE': {
      const v = pop();
      const row = m.locals.find((l) => l[0] === ins.arg);
      if (row) row[1] = v;
      else m.locals.push([String(ins.arg), v]);
      eff.stored = String(ins.arg);
      break;
    }
    case 'JUMP':
      m.pc = ins.arg as number;
      eff.jumped = true;
      break;
    case 'JUMP_IF_FALSE':
      if (!pop()) {
        m.pc = ins.arg as number;
        eff.jumped = true;
      }
      break;
    case 'PRINT':
      m.out.push(fmt(pop()));
      break;
    case 'HALT':
      m.halted = true;
      break;
    default: {
      const b = pop() as number;
      const a = pop() as number;
      const r =
        ins.op === 'ADD' ? a + b : ins.op === 'SUB' ? a - b : ins.op === 'MUL' ? a * b : ins.op === 'LT' ? a < b : ins.op === 'LE' ? a <= b : a > b;
      push(r);
    }
  }
  return eff;
}

function explain(e: Effect, first: boolean, iterNo: number): { title: string; note: ReactNode; line: number } {
  const { ins } = e;
  switch (ins.op) {
    case 'PUSH':
      return {
        title: `PUSH ${ins.arg}: đẩy hằng số`,
        line: L.PUSH,
        note: (
          <p>
            Hằng số <b>{ins.arg}</b> nằm ngay trong lệnh. Máy ảo đẩy nó lên đỉnh operand stack.
            {first && ' Operand stack là "bàn nháp" của máy ảo: mọi phép tính lấy dữ liệu từ đây và trả kết quả về đây.'}
          </p>
        ),
      };
    case 'LOAD':
      return {
        title: `LOAD ${ins.arg}: đọc biến (= ${fmt(e.pushed!)})`,
        line: L.LOAD,
        note: (
          <p>
            Đọc biến <code>{ins.arg}</code> trong bảng locals (đang là <b>{fmt(e.pushed!)}</b>) và đẩy một <b>bản sao</b> lên stack. Biến vẫn
            giữ nguyên giá trị.{first && ' Trong CPython lệnh này tên là LOAD_FAST, trong JVM là iload.'}
          </p>
        ),
      };
    case 'STORE':
      return {
        title: `STORE ${ins.arg}: ${ins.arg} = ${fmt(e.popped[0])}`,
        line: L.STORE,
        note: (
          <p>
            Lấy (pop) giá trị trên đỉnh stack là <b>{fmt(e.popped[0])}</b> và ghi vào biến <code>{ins.arg}</code>. Stack ngắn lại một ô.
            {first && ' Sau mỗi câu lệnh gán hoàn chỉnh, stack quay về đúng độ cao ban đầu.'}
          </p>
        ),
      };
    case 'JUMP':
      return {
        title: `JUMP ${ins.arg}: pc = ${ins.arg}`,
        line: L.JUMP,
        note: (
          <p>
            Nhảy vô điều kiện: ghi đè <code>pc = {ins.arg}</code>.{' '}
            {(ins.arg as number) < e.at
              ? `Đây là cú nhảy ngược về đầu vòng lặp (hết vòng ${iterNo}). Vòng lặp trong bytecode chỉ là một lệnh nhảy lùi; JIT compiler cũng nhận ra vòng lặp "nóng" nhờ đếm những cú nhảy lùi này.`
              : 'Nhảy tới để bỏ qua nhánh else: nhánh if đã chạy xong.'}
          </p>
        ),
      };
    case 'JUMP_IF_FALSE':
      return {
        title: e.jumped ? `JUMP_IF_FALSE: false → nhảy tới ${ins.arg}` : `JUMP_IF_FALSE: true → đi tiếp`,
        line: L.JIF,
        note: e.jumped ? (
          <p>
            Pop được <b>false</b>, nên máy ảo nhảy: <code>pc = {ins.arg}</code>. Toàn bộ phần thân phía sau bị bỏ qua.
          </p>
        ) : (
          <p>
            Pop được <b>true</b>, nên <b>không</b> nhảy: pc đã tự tăng ở bước fetch, máy ảo chạy tiếp lệnh ngay sau.{' '}
            {first && 'Lệnh nhảy có điều kiện là cách duy nhất để rẽ nhánh: if, while, for, &&, || đều biên dịch thành nó.'}
          </p>
        ),
      };
    case 'PRINT':
      return {
        title: `PRINT: in ${fmt(e.popped[0])}`,
        line: L.PRINT,
        note: (
          <p>
            Pop giá trị đỉnh stack và in ra: <b>{fmt(e.popped[0])}</b>. Với runtime thật, đây là lúc gọi xuống thư viện C và cuối cùng là system
            call <code>write(1, …)</code>.
          </p>
        ),
      };
    case 'HALT':
      return {
        title: 'HALT: dừng máy',
        line: L.HALT,
        note: <p>Vòng lặp fetch–decode–execute kết thúc. Stack rỗng, chương trình hoàn tất.</p>,
      };
    default: {
      const [b, a] = e.popped;
      const sym = SYM[ins.op]!;
      const cmp = typeof e.pushed === 'boolean';
      return {
        title: `${ins.op}: ${fmt(a)} ${sym} ${fmt(b)} = ${fmt(e.pushed!)}`,
        line: L.bin,
        note: (
          <p>
            Pop <b>{fmt(b)}</b> (đỉnh, là vế <b>phải</b>), rồi pop <b>{fmt(a)}</b> (vế trái). Tính {fmt(a)} {sym} {fmt(b)} ={' '}
            <b>{fmt(e.pushed!)}</b> và đẩy kết quả lên.{' '}
            {cmp
              ? 'Kết quả so sánh là boolean, nằm trên stack chờ lệnh nhảy có điều kiện dùng.'
              : first && 'Hai toán hạng biến mất, một kết quả xuất hiện: stack ngắn đi một ô.'}
          </p>
        ),
      };
    }
  }
}

function build(inputs: Record<string, unknown>) {
  const prog = PROGS[String(inputs.program ?? 'sum')] ?? PROGS.sum;
  const fast = inputs.fast === undefined ? true : Boolean(inputs.fast);
  const code = prog.code;
  uid = 0;
  const r = recorder<S>({
    pc: 0,
    last: -1,
    ran: [],
    stack: [],
    locals: [],
    changed: null,
    out: [],
    executed: 0,
    jumps: 0,
    iter: 0,
    halted: false,
  });
  const s = r.state;
  const step = (o: StepOpts) => r.step(o);

  // Đầu vòng lặp = đích của các cú nhảy lùi
  const heads = new Set(code.flatMap((c, i) => (c.op === 'JUMP' && (c.arg as number) < i ? [c.arg as number] : [])));

  step({
    title: `${prog.name}: ${code.length} lệnh bytecode`,
    note: (
      <>
        <p>
          Bên trái là bytecode mà trình biên dịch sinh ra từ đoạn source ở giữa (xem cách sinh ở bài{' '}
          <a href="#/lesson/ast-codegen">Từ AST sinh mã</a>). Mỗi lệnh có số thứ tự: đó là "địa chỉ" để lệnh nhảy trỏ tới.
        </p>
        {prog.intro}
      </>
    ),
    code: `vm.js:${L.init}-${L.init + 2}`,
    log: log.app(`load ${code.length} lệnh`),
  });
  step({
    title: 'Máy ảo: pc, operand stack, locals',
    note: (
      <>
        <p>
          Máy ảo chỉ có ba thứ: <b>pc</b> (program counter, lệnh kế tiếp), <b>operand stack</b> (bàn nháp để tính toán) và <b>locals</b>{' '}
          (biến). Nó lặp mãi một chu trình: <b>fetch</b> lệnh tại pc, tăng pc, <b>decode</b> xem là lệnh gì, <b>execute</b>.
        </p>
        <p className="muted">
          Giống hệt chu trình lệnh của CPU thật (bài <a href="#/lesson/instruction-cycle">Chu trình lệnh</a>), chỉ là viết bằng phần mềm.
        </p>
      </>
    ),
    code: `vm.js:${L.fetch}-${L.sw}`,
    log: log.os('pc = 0, stack = [], locals = {}'),
  });

  const m: Raw = { pc: 0, stack: [], locals: [], out: [], halted: false };
  const sync = () => {
    s.pc = m.pc;
    s.stack = structuredClone(m.stack);
    s.locals = structuredClone(m.locals);
    s.out = [...m.out];
    s.halted = m.halted;
  };
  const seen = new Set<Op>();
  let guard = 0;
  while (!m.halted && guard++ < 400) {
    if (heads.has(m.pc)) s.iter += 1;
    // Tua nhanh: từ vòng thứ 2, nếu vòng này không thoát thì gộp cả vòng thành 1 bước
    if (fast && heads.has(m.pc) && s.iter >= 2) {
      const trial: Raw = structuredClone(m);
      const saveUid = uid;
      const effs: Effect[] = [];
      let exits = false;
      do {
        const e = exec(trial, code);
        effs.push(e);
        if (e.ins.op === 'JUMP_IF_FALSE' && e.jumped) exits = true;
      } while (!exits && !trial.halted && trial.pc !== effs[0].at);
      if (!exits) {
        Object.assign(m, trial);
        sync();
        s.last = effs[effs.length - 1].at;
        s.ran = effs.map((e) => e.at);
        s.executed += effs.length;
        s.jumps += effs.filter((e) => e.jumped).length;
        const stores = effs.filter((e) => e.stored).map((e) => `${e.stored} = ${fmt(e.popped[0])}`);
        s.changed = null;
        step({
          title: `Tua nhanh vòng ${s.iter}: ${effs.length} lệnh, ${stores.join(', ')}`,
          note: (
            <>
              <p>
                Vòng {s.iter} chạy đúng {effs.length} lệnh giống vòng 1: điều kiện đúng, <code>JUMP_IF_FALSE</code> không nhảy, thân vòng lặp
                chạy, <code>JUMP</code> quay về đầu. Kết quả: <b>{stores.join(', ')}</b>.
              </p>
              <p className="muted">Tắt "Tua nhanh vòng lặp" trong Inputs để xem từng lệnh của mọi vòng.</p>
            </>
          ),
          code: `vm.js:${L.fetch}-${L.bin + 3}`,
          log: log.os(`vòng ${s.iter}: ${effs.length} lệnh (${stores.join(', ')})`),
        });
        continue;
      }
      uid = saveUid;
    }
    const e = exec(m, code);
    sync();
    s.last = e.at;
    s.ran = [e.at];
    s.executed += 1;
    if (e.jumped) s.jumps += 1;
    s.changed = e.stored ?? null;
    const ex = explain(e, !seen.has(e.ins.op), s.iter);
    seen.add(e.ins.op);
    step({
      title: `[${e.at}] ${ex.title}`,
      note: ex.note,
      code: `vm.js:${L.fetch},${ex.line}${e.ins.op === 'JUMP_IF_FALSE' ? `-${L.JIF + 2}` : ''}${ex.line === L.bin ? `-${L.bin + 3}` : ''}`,
      log:
        e.ins.op === 'PRINT'
          ? log.ok(`stdout: ${m.out[m.out.length - 1]}`)
          : e.jumped
            ? log.warn(`${insText(e.ins)} → pc=${m.pc}`)
            : log.os(`${insText(e.ins)}  stack=[${m.stack.map((x) => fmt(x.v)).join(', ')}]`),
    });
  }

  s.ran = [];
  s.changed = null;
  step({
    title: `Kết thúc: ${s.executed} lệnh đã chạy, ${s.jumps} lần nhảy`,
    note: (
      <>
        <p>
          Source {prog.source.split('\n').length} dòng biến thành {code.length} lệnh tĩnh, nhưng máy ảo đã thực thi <b>{s.executed}</b> lệnh vì
          {heads.size ? ' thân vòng lặp chạy nhiều lần' : ' có những lệnh bị nhảy qua'}. Kết quả in ra: <b>{s.out.join(', ')}</b>.
        </p>
        <p>
          Mỗi lệnh tốn một lượt fetch–decode–execute, thường vài chục chu kỳ CPU. Vì vậy runtime hiện đại (V8, JVM HotSpot, PyPy) đếm vòng
          lặp nóng rồi <b>JIT</b> biên dịch chúng thành mã máy. Thử chương trình khác trong tab <b>Inputs</b>.
        </p>
      </>
    ),
    log: log.ok(`halt: ${s.executed} lệnh, output = ${s.out.join(', ')}`),
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const prog = PROGS[String(inputs.program ?? 'sum')] ?? PROGS.sum;
  const code = prog.code;
  const lastIns = s.last >= 0 ? code[s.last] : null;
  const srcLines = prog.source.split('\n');
  const curLines = new Set(s.ran.map((i) => code[i].line));

  return (
    <Stage label="Máy ảo stack chạy bytecode">
      {/* Bytecode */}
      <Html x={20} y={20} w={270} h={505}>
        <div className="minitable tone-app" style={{ height: '100%', boxSizing: 'border-box' }}>
          <div className="minitable-title">Bytecode</div>
          <div style={{ fontFamily: 'var(--mono)', fontSize: 12, padding: '4px 0' }}>
            {code.map((c, i) => {
              const ran = s.ran.includes(i);
              const isPc = i === s.pc && !s.halted;
              return (
                <div
                  key={i}
                  style={{
                    display: 'flex',
                    gap: 6,
                    lineHeight: '21px',
                    padding: '0 8px',
                    background: ran ? 'color-mix(in srgb, var(--c-app) 26%, transparent)' : 'transparent',
                    fontWeight: i === s.last ? 700 : 400,
                  }}
                >
                  <span style={{ width: 12, color: 'var(--c-danger)' }}>{isPc ? '▶' : ''}</span>
                  <span style={{ width: 20, textAlign: 'right', color: 'var(--muted)' }}>{i}</span>
                  <span style={{ width: 44, color: 'var(--c-dns)', fontSize: 11 }}>{prog.labels[i] ?? ''}</span>
                  <span>{insText(c)}</span>
                </div>
              );
            })}
          </div>
        </div>
      </Html>

      {/* Source */}
      <Html x={310} y={20} w={320} h={190}>
        <div className="minitable tone-muted" style={{ height: '100%', boxSizing: 'border-box' }}>
          <div className="minitable-title">Source (chỉ để đối chiếu)</div>
          <div style={{ fontFamily: 'var(--mono)', fontSize: 12, padding: '4px 0' }}>
            {srcLines.map((l, i) => (
              <div
                key={i}
                style={{
                  lineHeight: '20px',
                  padding: '0 8px',
                  whiteSpace: 'pre',
                  background: curLines.has(i + 1) ? 'color-mix(in srgb, var(--c-app) 22%, transparent)' : 'transparent',
                }}
              >
                <span style={{ color: 'var(--muted)', display: 'inline-block', width: 18 }}>{i + 1}</span>
                {l}
              </div>
            ))}
          </div>
        </div>
      </Html>

      {/* Thanh ghi */}
      <Html x={650} y={20} w={290} h={190}>
        <div className="minitable tone-kernel" style={{ height: '100%', boxSizing: 'border-box', padding: '6px 10px' }}>
          <div style={{ marginBottom: 4 }}>Máy ảo</div>
          <div style={{ fontFamily: 'var(--mono)', fontSize: 13, lineHeight: 1.7 }}>
            <div>
              pc = <b>{s.halted ? '—' : s.pc}</b>
              {!s.halted && <span style={{ color: 'var(--muted)' }}> (lệnh kế: {insText(code[s.pc])})</span>}
            </div>
            <div>
              vừa chạy:{' '}
              <b>{s.ran.length > 1 ? `${s.ran.length} lệnh (cả vòng)` : lastIns ? `[${s.last}] ${insText(lastIns)}` : '(chưa)'}</b>
            </div>
            <div>
              số lệnh đã chạy: <b>{s.executed}</b>
            </div>
            <div>
              số lần nhảy: <b>{s.jumps}</b>
            </div>
            {s.iter > 0 && (
              <div>
                lượt tới đầu vòng: <b>{s.iter}</b>
              </div>
            )}
          </div>
        </div>
      </Html>

      {/* Operand stack */}
      <Box x={310} y={230} w={200} h={295} title="Operand stack" sub="đỉnh ở trên" tone="app" active={s.stack.length > 0} />
      {s.stack.length === 0 && (
        <Label x={410} y={500} anchor="middle" size={13} tone="muted">
          (rỗng)
        </Label>
      )}
      {s.stack.map((it, i) => (
        <Mover key={it.id} x={410} y={490 - i * 40}>
          <g className={typeof it.v === 'boolean' ? 'tone-dns' : 'tone-app'}>
            <rect
              x={-75}
              y={-16}
              width={150}
              height={32}
              rx={7}
              style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: i === s.stack.length - 1 ? 2.6 : 1.4 }}
            />
            <text y={5} textAnchor="middle" fontSize={14} fontWeight={700} className="mono">
              {fmt(it.v)}
            </text>
          </g>
        </Mover>
      ))}

      {/* Locals */}
      <Html x={530} y={230} w={190} h={180}>
        <div className="minitable tone-dns" style={{ height: '100%', boxSizing: 'border-box' }}>
          <div className="minitable-title">Locals (biến)</div>
          <table>
            <tbody>
              {s.locals.length === 0 ? (
                <tr>
                  <td className="minitable-empty">(chưa có biến)</td>
                </tr>
              ) : (
                s.locals.map(([k, v]) => (
                  <tr key={k} className={s.changed === k ? 'is-hl' : undefined}>
                    <td>{k}</td>
                    <td style={{ fontWeight: 700 }}>{fmt(v)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Html>

      {/* Output */}
      <Html x={740} y={230} w={200} h={180}>
        <div className="minitable tone-ok" style={{ height: '100%', boxSizing: 'border-box' }}>
          <div className="minitable-title">Output (PRINT)</div>
          <div style={{ fontFamily: 'var(--mono)', fontSize: 16, padding: '6px 10px', fontWeight: 700 }}>
            {s.out.length ? s.out.map((o, i) => <div key={i}>{o}</div>) : <span style={{ color: 'var(--muted)', fontSize: 12 }}>(chưa in)</span>}
          </div>
        </div>
      </Html>

      <Html x={530} y={425} w={410} h={100}>
        <div style={{ fontSize: 13, lineHeight: 1.45, color: 'var(--muted)', padding: '4px 2px' }}>
          Chu trình mỗi lệnh: <b style={{ color: 'var(--text)' }}>fetch</b> lệnh tại pc → <b style={{ color: 'var(--text)' }}>pc++</b> →{' '}
          <b style={{ color: 'var(--text)' }}>decode</b> → <b style={{ color: 'var(--text)' }}>execute</b>. Lệnh nhảy chỉ đơn giản là ghi đè pc.
          Ô sáng bên trái là lệnh vừa chạy, ▶ là lệnh kế tiếp.
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao lại có máy ảo?</h2>
      <p>
        Mã máy x86 hay ARM phụ thuộc vào CPU, và biên dịch thẳng ra mã máy thì chậm và phức tạp. Python, Java, C#, Lua, Ruby và cả JavaScript
        (ở tầng đầu tiên) chọn cách khác: biên dịch source sang <b>bytecode</b> cho một CPU tưởng tượng, rồi viết một chương trình (máy ảo) giả
        lập CPU đó. Cùng một file <code>.class</code> hay <code>.pyc</code> chạy được trên mọi máy có máy ảo.
      </p>

      <h2>Cách hoạt động</h2>
      <p>Lõi của mọi máy ảo là một vòng lặp vô hạn quanh một câu lệnh switch, đúng như file vm.js trong tab Code:</p>
      <ol>
        <li>
          <b>Fetch</b>: đọc lệnh tại <code>pc</code>, tăng <code>pc</code>.
        </li>
        <li>
          <b>Decode</b>: <code>switch (op)</code> chọn đoạn code xử lý.
        </li>
        <li>
          <b>Execute</b>: thao tác trên operand stack, locals, hoặc ghi đè <code>pc</code> (lệnh nhảy).
        </li>
      </ol>
      <table>
        <thead>
          <tr>
            <th>Source</th>
            <th>Bytecode</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <code>x = a + 1</code>
            </td>
            <td>
              <code>LOAD a; PUSH 1; ADD; STORE x</code>
            </td>
          </tr>
          <tr>
            <td>
              <code>if (c) A else B</code>
            </td>
            <td>
              <code>c; JUMP_IF_FALSE else; A; JUMP end; else: B; end:</code>
            </td>
          </tr>
          <tr>
            <td>
              <code>while (c) body</code>
            </td>
            <td>
              <code>loop: c; JUMP_IF_FALSE end; body; JUMP loop; end:</code>
            </td>
          </tr>
        </tbody>
      </table>

      <h2>Máy ảo thật nhanh hơn bằng cách nào?</h2>
      <ul>
        <li>
          <b>Threaded dispatch</b>: thay switch bằng bảng địa chỉ nhảy (<code>computed goto</code> trong CPython) để CPU đoán nhánh tốt hơn
          (bài <a href="#/lesson/branch-prediction">Branch prediction</a>).
        </li>
        <li>
          <b>Lệnh chuyên biệt</b>: CPython 3.11+ tự thay <code>BINARY_OP</code> bằng phiên bản riêng cho int khi thấy kiểu ổn định (adaptive
          interpreter).
        </li>
        <li>
          <b>JIT</b>: đếm số lần chạy (đặc biệt là các cú nhảy lùi của vòng lặp); khi đủ "nóng", dịch đoạn bytecode đó sang mã máy. V8 có
          Ignition (interpreter) → Sparkplug (baseline, dịch nhanh không tối ưu) → Maglev → TurboFan (tối ưu mạnh); JVM HotSpot có C1/C2 (tiered
          compilation). Vòng lặp đang chạy dở được chuyển sang mã máy giữa chừng nhờ <b>OSR</b> (on-stack replacement).
        </li>
        <li>
          <b>Register VM</b>: VM trong bài là stack machine như JVM và CPython. V8 Ignition lại là <b>register machine</b> có một thanh ghi
          tích luỹ (accumulator): <code>a + 1</code> thành <code>Ldar a; AddSmi [1]</code>, ít lệnh hơn, ít đẩy/lấy hơn. Lua 5 và Dalvik cũng
          dùng thanh ghi.
        </li>
      </ul>

      <h2>JIT và hiệu năng service thật</h2>
      <ul>
        <li>
          <b>Đoán kiểu rồi kiểm tra (speculation).</b> TurboFan/C2 sinh mã máy dựa trên kiểu đã quan sát (inline cache): "hàm này luôn nhận
          object có cùng shape <code>{'{'}id, price{'}'}</code>". Nếu một lời gọi sau đó truyền shape khác, mã máy bị vứt và quay về
          interpreter: <b>deoptimization</b>. Code nóng nhận object nhiều hình dạng (thêm thuộc tính theo thứ tự khác nhau,{' '}
          <code>delete obj.x</code>, trộn số nguyên và chuỗi) trở thành <i>megamorphic</i> và chậm hẳn.
        </li>
        <li>
          <b>Warm-up sau deploy.</b> Instance mới chạy bằng interpreter nên vài nghìn request đầu chậm hơn và tốn CPU hơn (JIT cũng ăn CPU).
          Với JVM rõ nhất: p99 cao ngay sau rollout, càng tệ nếu container bị giới hạn CPU. Cách xử lý: gửi traffic giả để làm nóng trước khi
          readiness probe báo sẵn sàng, tăng dần traffic (bài <a href="#/lesson/k8s-deployment">Kubernetes Deployment</a>).
        </li>
        <li>
          <b>Python</b>: CPython 3.11 thêm adaptive interpreter (nhanh hơn ~25%), 3.13 có JIT thử nghiệm; GIL làm thread Python không chạy
          bytecode song song (3.13 có bản free-threaded thử nghiệm). Việc CPU nặng thường dùng multiprocessing hoặc thư viện C (NumPy).
        </li>
      </ul>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"Python là ngôn ngữ thông dịch nên không biên dịch."</b> CPython luôn biên dịch sang bytecode trước (file <code>.pyc</code> trong{' '}
          <code>__pycache__</code>), rồi mới thông dịch bytecode.
        </li>
        <li>
          <b>"Vòng lặp là một lệnh đặc biệt."</b> Không. Chỉ là lệnh nhảy có điều kiện cộng một lệnh nhảy lùi.
        </li>
        <li>
          <b>"Stack ở đây là call stack."</b> Đây là <i>operand stack</i> trong một frame. Mỗi lần gọi hàm, máy ảo tạo một frame mới có operand
          stack và locals riêng; các frame xếp chồng thành call stack.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Python: bytecode của vòng while
python -c "import dis; dis.dis('''
s = 0
i = 1
while i <= 3:
    s = s + i
    i = i + 1
''')"

# Java: bytecode JVM (iload, iadd, if_icmpgt, goto…)
javap -c -p Main.class

# Node: bytecode V8 Ignition (Ldar, Add, JumpLoop…)
node --print-bytecode --print-bytecode-filter=sum app.js

# Node: hàm nào được tối ưu, hàm nào bị deopt và vì sao
node --trace-opt --trace-deopt app.js 2>&1 | grep sum

# Java: xem JIT biên dịch gì, và thời gian khởi động
java -XX:+PrintCompilation -jar app.jar | head

# Hồ sơ CPU thật (thấy cả hàm JIT nếu bật perf map)
node --perf-basic-prof app.js & perf record -g -p $! -- sleep 10 && perf report`}</code>
      </pre>
      <p>
        Bài liên quan: <a href="#/lesson/ast-codegen">Từ AST sinh mã</a>, <a href="#/lesson/garbage-collection">Garbage collection</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'bytecode-vm',
  section: 'runtime',
  order: 404,
  level: 'Mid',
  title: 'Máy ảo bytecode (stack VM)',
  short: 'Bytecode VM',
  summary: 'Từng lệnh PUSH, ADD, JUMP chạy trên ngăn xếp. Đây là cách Python, Java, JS engine thực thi code.',
  code: [{ name: 'vm.js', lang: 'js', source: VM, caption: 'Máy ảo stack: vòng lặp fetch–decode–execute' }],
  inputs: [
    {
      key: 'program',
      label: 'Chương trình',
      type: 'select',
      options: Object.entries(PROGS).map(([value, p]) => ({ value, label: p.name })),
    },
    { key: 'fast', label: 'Tua nhanh vòng lặp (từ vòng 2)', type: 'toggle', hint: 'Gộp mỗi vòng lặp sau vòng đầu thành 1 bước.' },
  ],
  defaults: { program: 'sum', fast: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Số trên stack / lệnh vừa chạy' },
    { tone: 'dns', label: 'Boolean / biến' },
    { tone: 'kernel', label: 'Trạng thái máy ảo' },
    { tone: 'ok', label: 'Output' },
  ],
};

export default lesson;
