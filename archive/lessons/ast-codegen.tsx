import type { ReactNode } from 'react';
import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Stage, textWidth } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Kind = 'num' | 'var' | 'op' | 'assign';
interface ANode {
  id: string;
  label: string;
  kind: Kind;
  kids: string[];
}

interface Ins {
  op: string;
  arg: string;
  node: string;
  /** Ngăn xếp (dạng ký hiệu) sau khi lệnh này chạy. */
  stack: string;
}

interface S {
  /** Các node đang nằm trên call stack của gen(), gốc ở đầu. */
  gen: string[];
  /** Node đã sinh xong code. */
  done: string[];
  /** Node vừa được gấp hằng số (constant folding). */
  folded: string[];
  /** Chỉ số lệnh (trong code) do node sinh ra. */
  insOf: Record<string, number>;
  code: Ins[];
  hlIns: number[];
  cur: string | null;
  phase: 'intro' | 'walk' | 'done';
}

const EXPRS: Record<string, { src: string; label: string }> = {
  prec: { src: 'x = 2 + 3 * (4 - 1)', label: 'x = 2 + 3 * (4 - 1)' },
  vars: { src: 'total = price * qty + tax', label: 'total = price * qty + tax' },
  left: { src: 'r = 10 - 4 - 3', label: 'r = 10 - 4 - 3' },
  paren: { src: 'y = (a + b) * c', label: 'y = (a + b) * c' },
};

const OPCODE: Record<string, string> = { '+': 'ADD', '-': 'SUB', '*': 'MUL', '/': 'DIV' };

const CODEGEN = `const OPCODE = { '+': 'ADD', '-': 'SUB', '*': 'MUL', '/': 'DIV' };

function gen(node, out) {
  switch (node.type) {
    case 'Num':
      out.push(['PUSH', node.value]);
      return;
    case 'Var':
      out.push(['LOAD', node.name]);
      return;
    case 'Binary':
      gen(node.left, out);             // 1. vế trái trước
      gen(node.right, out);            // 2. rồi vế phải
      out.push([OPCODE[node.op]]);     // 3. phép toán sau cùng
      return;
    case 'Assign':
      gen(node.value, out);            // tính giá trị vế phải
      out.push(['STORE', node.name]);  // rồi cất vào biến
      return;
  }
}

// Tối ưu tuỳ chọn: gấp hằng số (constant folding)
function fold(node) {
  if (node.type !== 'Binary') return node;
  const l = fold(node.left), r = fold(node.right);
  if (l.type === 'Num' && r.type === 'Num')
    return { type: 'Num', value: apply(node.op, l.value, r.value) };
  return { ...node, left: l, right: r };
}
`;

const ln = (src: string, marker: string) => src.split('\n').findIndex((l) => l.includes(marker)) + 1;
const L = {
  num: ln(CODEGEN, "case 'Num'"),
  vr: ln(CODEGEN, "case 'Var'"),
  binL: ln(CODEGEN, '1. vế trái'),
  binR: ln(CODEGEN, '2. rồi vế phải'),
  binOp: ln(CODEGEN, '3. phép toán'),
  asV: ln(CODEGEN, 'tính giá trị vế phải'),
  asS: ln(CODEGEN, "['STORE'"),
  fold: ln(CODEGEN, "l.type === 'Num' && r.type === 'Num'"),
};

/* ----- lexer + parser rút gọn (xem bài Lexer & parser) ----- */

interface Tok {
  type: string;
  text: string;
}
function lex(src: string): Tok[] {
  const out: Tok[] = [];
  const re = /\s*(\d+|[a-z]+|[-+*/=()])/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const t = m[1];
    out.push({ type: /\d/.test(t) ? 'NUM' : /[a-z]/i.test(t) ? 'IDENT' : t, text: t });
  }
  out.push({ type: 'EOF', text: '' });
  return out;
}
function parse(src: string) {
  const toks = lex(src);
  let p = 0;
  let n = 0;
  const nodes: Record<string, ANode> = {};
  const mk = (label: string, kind: Kind, kids: string[] = []) => {
    const id = `n${n++}`;
    nodes[id] = { id, label, kind, kids };
    return id;
  };
  const factor = (): string => {
    const t = toks[p++];
    if (t.type === '(') {
      const e = expr();
      p++;
      return e;
    }
    return mk(t.text, t.type === 'NUM' ? 'num' : 'var');
  };
  const level = (ops: string[], sub: () => string) => {
    let left = sub();
    while (ops.includes(toks[p].type)) {
      const op = toks[p++].type;
      left = mk(op, 'op', [left, sub()]);
    }
    return left;
  };
  const term = () => level(['*', '/'], factor);
  const expr = (): string => level(['+', '-'], term);
  const target = mk(toks[p++].text, 'var');
  p++;
  const v = expr();
  const root = mk('=', 'assign', [target, v]);
  return { nodes, root };
}

function text(nodes: Record<string, ANode>, id: string): string {
  const nd = nodes[id];
  if (nd.kind === 'num' || nd.kind === 'var') return nd.label;
  if (nd.kind === 'assign') return `${nodes[nd.kids[0]].label} = ${text(nodes, nd.kids[1])}`;
  const [l, r] = nd.kids.map((k) => (nodes[k].kind === 'op' ? `(${text(nodes, k)})` : text(nodes, k)));
  return `${l} ${nd.label} ${r}`;
}

const apply = (op: string, a: number, b: number) => (op === '+' ? a + b : op === '-' ? a - b : op === '*' ? a * b : Math.trunc(a / b));

function build(inputs: Record<string, unknown>) {
  const ex = EXPRS[String(inputs.expr ?? 'prec')] ?? EXPRS.prec;
  const foldOn = Boolean(inputs.fold);
  const { nodes, root } = parse(ex.src);
  const r = recorder<S>({ gen: [], done: [], folded: [], insOf: {}, code: [], hlIns: [], cur: null, phase: 'intro' });
  const s = r.state;
  const nm = (id: string) => text(nodes, id);

  // ngăn xếp ký hiệu để điền cột "stack sau lệnh"
  const vstack: { v: string; num: boolean }[] = [];
  const showStack = () => (vstack.length ? vstack.map((x) => x.v).join(' | ') : '(rỗng)');
  const emit = (op: string, arg: string, node: string) => {
    if (op === 'PUSH') vstack.push({ v: arg, num: true });
    else if (op === 'LOAD') vstack.push({ v: arg, num: false });
    else if (op === 'STORE') vstack.pop();
    else {
      const b = vstack.pop()!;
      const a = vstack.pop()!;
      const sym = Object.keys(OPCODE).find((k) => OPCODE[k] === op)!;
      if (a.num && b.num) vstack.push({ v: String(apply(sym, Number(a.v), Number(b.v))), num: true });
      else vstack.push({ v: `${a.v}${sym}${b.v}`, num: false });
    }
    s.code.push({ op, arg, node, stack: showStack() });
    s.insOf[node] = s.code.length - 1;
    s.hlIns = [s.code.length - 1];
  };

  r.step({
    title: `AST của "${ex.src}"`,
    note: (
      <>
        <p>
          Bài <a href="#/lesson/lexer-parser">Lexer & parser</a> đã biến chuỗi thành cây này. Giờ ta muốn một danh sách <b>lệnh phẳng</b> để
          máy ảo chạy tuần tự từ trên xuống. Máy ảo ở đây là <b>stack machine</b>: lệnh lấy toán hạng từ đỉnh ngăn xếp và đặt kết quả trở
          lại.
        </p>
        <p>
          Bí quyết chỉ một câu: muốn tính một node, phải có giá trị của <b>các con</b> trước. Vậy ta duyệt cây theo thứ tự{' '}
          <b>post-order</b> (con trái → con phải → chính nó).
        </p>
        {foldOn && <p className="muted">Đang bật gấp hằng số: phép toán giữa hai hằng số sẽ được tính sẵn lúc biên dịch.</p>}
      </>
    ),
    code: 'codegen.js:3-4',
    log: log.app(`gen(${ex.src})`),
  });

  const isConst: Record<string, number> = {};

  const gen = (id: string): void => {
    const nd = nodes[id];
    s.phase = 'walk';
    s.gen.push(id);
    s.cur = id;
    if (nd.kind === 'num' || nd.kind === 'var') {
      const op = nd.kind === 'num' ? 'PUSH' : 'LOAD';
      emit(op, nd.label, id);
      s.done.push(id);
      if (nd.kind === 'num') isConst[id] = Number(nd.label);
      r.step({
        title: `gen(${nd.label}): lá → ${op} ${nd.label}`,
        note:
          nd.kind === 'num' ? (
            <p>
              Node lá là hằng số: không có con nào phải đợi, sinh ngay <code>PUSH {nd.label}</code> (đẩy số {nd.label} lên đỉnh stack). Cột
              bên phải cho thấy stack <i>sẽ</i> trông thế nào khi máy ảo chạy tới lệnh này.
            </p>
          ) : (
            <p>
              Node lá là biến: giá trị chỉ biết lúc chạy, nên sinh <code>LOAD {nd.label}</code>: đọc biến <code>{nd.label}</code> từ bảng
              biến và đẩy lên stack.
            </p>
          ),
        code: `codegen.js:${nd.kind === 'num' ? L.num : L.vr}-${(nd.kind === 'num' ? L.num : L.vr) + 2}`,
        log: log.os(`emit ${op} ${nd.label}`),
      });
      s.gen.pop();
      return;
    }
    if (nd.kind === 'assign') {
      s.hlIns = [];
      r.step({
        title: `gen(=): đi xuống vế phải trước`,
        note: (
          <p>
            Gốc là phép gán. Nhưng chưa thể <code>STORE {nodes[nd.kids[0]].label}</code> khi chưa có giá trị để cất. Nên <code>gen</code> gọi
            đệ quy cho vế phải <code>{nm(nd.kids[1])}</code>. Node tên biến <code>{nodes[nd.kids[0]].label}</code> không sinh code: nó chỉ là
            đích đến.
          </p>
        ),
        code: `codegen.js:${L.asV}`,
        log: log.os('gen(Assign) → gen(value)'),
      });
      gen(nd.kids[1]);
      s.cur = id;
      emit('STORE', nodes[nd.kids[0]].label, id);
      s.done.push(id, nd.kids[0]);
      r.step({
        title: `Quay về gen(=): STORE ${nodes[nd.kids[0]].label}`,
        note: (
          <p>
            Toàn bộ vế phải đã có code; khi chạy, kết quả của nó nằm trên đỉnh stack. <code>STORE {nodes[nd.kids[0]].label}</code> lấy giá trị
            đó ra và cất vào biến. Stack trở lại rỗng: dấu hiệu code sinh ra cân bằng.
          </p>
        ),
        code: `codegen.js:${L.asS}`,
        log: log.os(`emit STORE ${nodes[nd.kids[0]].label}`),
      });
      s.gen.pop();
      return;
    }
    // Binary
    s.hlIns = [];
    const [lk, rk] = nd.kids;
    r.step({
      title: `gen(${nd.label}): chưa sinh được, xuống con trái`,
      note: (
        <p>
          Node <code>{nd.label}</code> ({nm(id)}) cần hai giá trị. Thứ tự là cố định: sinh code cho <b>vế trái</b> <code>{nm(lk)}</code>, rồi{' '}
          <b>vế phải</b> <code>{nm(rk)}</code>, cuối cùng mới tới <code>{OPCODE[nd.label]}</code>. Node đang đợi được tô viền trên cây, và
          hiện trên call stack của <code>gen()</code>.
        </p>
      ),
      code: `codegen.js:${L.binL}`,
      log: log.os(`gen(${nd.label}) → trái`),
    });
    gen(lk);
    s.cur = id;
    s.hlIns = [];
    r.step({
      title: `Về gen(${nd.label}): vế trái xong, sang vế phải`,
      note: (
        <p>
          <code>gen({nodes[lk].label})</code> đã return. Code của vế trái <code>{nm(lk)}</code> nằm sẵn trong danh sách; khi chạy, giá trị của
          nó sẽ nằm <b>chờ</b> trên stack. Node <code>{nd.label}</code> vẫn chưa sinh được gì: giờ tới lượt vế phải <code>{nm(rk)}</code>.
        </p>
      ),
      code: `codegen.js:${L.binR}`,
      log: log.os(`gen(${nd.label}) → phải`),
    });
    gen(rk);
    s.cur = id;
    if (foldOn && isConst[lk] !== undefined && isConst[rk] !== undefined) {
      const v = apply(nd.label, isConst[lk], isConst[rk]);
      // bỏ 2 lệnh PUSH của hai con, thay bằng 1 PUSH kết quả
      s.code.splice(s.code.length - 2, 2);
      vstack.pop();
      vstack.pop();
      for (const k of [lk, rk]) delete s.insOf[k];
      emit('PUSH', String(v), id);
      isConst[id] = v;
      s.done.push(id);
      s.folded.push(id);
      r.step({
        title: `Gấp hằng số: ${nm(id)} = ${v}`,
        note: (
          <p>
            Cả hai vế đều là hằng số, nên trình biên dịch tự tính <code>{nm(id)}</code> = <b>{v}</b> ngay lúc biên dịch. Hai lệnh{' '}
            <code>PUSH</code> vừa sinh bị xoá và thay bằng một <code>PUSH {v}</code>. Ít lệnh hơn, máy ảo chạy nhanh hơn, kết quả không đổi.
          </p>
        ),
        code: `codegen.js:${L.fold}-${L.fold + 1}`,
        log: log.ok(`fold ${nm(id)} → PUSH ${v}`),
      });
    } else {
      emit(OPCODE[nd.label], '', id);
      s.done.push(id);
      r.step({
        title: `Quay về gen(${nd.label}): ${OPCODE[nd.label]}`,
        note: (
          <p>
            Code cho hai vế đã xong, nên lúc chạy hai giá trị sẽ nằm sẵn trên đỉnh stack. Bây giờ mới sinh <code>{OPCODE[nd.label]}</code>:
            lấy 2 giá trị trên cùng ra, tính <code>{nd.label}</code>, đẩy kết quả lại. Đây chính là bước <b>post</b> của post-order.
          </p>
        ),
        code: `codegen.js:${L.binR}-${L.binOp}`,
        log: log.os(`emit ${OPCODE[nd.label]}`),
      });
    }
    s.gen.pop();
  };

  gen(root);

  s.phase = 'done';
  s.cur = null;
  s.hlIns = [];
  const maxDepth = Math.max(...s.code.map((c) => (c.stack === '(rỗng)' ? 0 : c.stack.split(' | ').length)));
  const rpn = s.code
    .filter((c) => c.op !== 'STORE')
    .map((c) => (c.op === 'PUSH' || c.op === 'LOAD' ? c.arg : Object.keys(OPCODE).find((k) => OPCODE[k] === c.op)))
    .join(' ');
  r.step({
    title: `Đọc lại: ${rpn}`,
    note: (
      <>
        <p>
          Bỏ chữ PUSH/LOAD đi, dãy lệnh chính là <b>ký pháp Ba Lan ngược</b> (RPN): <code>{rpn}</code>. Toán hạng đứng trước, toán tử đứng
          sau. Máy tính bỏ túi HP đời cũ bắt người dùng gõ đúng kiểu này, vì nó chạy được bằng một stack mà không cần ngoặc.
        </p>
        <p>
          Cột <i>stack sau lệnh</i> cho thấy mỗi phép toán luôn tìm đủ hai giá trị trên đỉnh stack, và stack kết thúc rỗng sau{' '}
          <code>STORE</code>. Nếu sinh sai thứ tự (ví dụ pre-order), máy ảo sẽ lấy phải giá trị rác hoặc stack rỗng.
        </p>
      </>
    ),
    code: `codegen.js:${L.binL}-${L.binOp}`,
  });
  const summary: ReactNode = (
    <>
      <p>
        Từ cây {Object.keys(nodes).length} node, ta có <b>{s.code.length} lệnh</b> bytecode, đúng thứ tự post-order của cây. Stack sâu nhất là{' '}
        <b>{maxDepth}</b> ô; trình biên dịch thật tính sẵn con số này để máy ảo cấp đủ chỗ cho mỗi hàm.
      </p>
      <p>
        Không cần ngoặc, không cần độ ưu tiên: mọi thông tin đó đã nằm trong <b>thứ tự</b> các lệnh. Xem máy ảo chạy chúng ở bài{' '}
        <a href="#/lesson/bytecode-vm">Máy ảo bytecode</a>. Thử bật <b>gấp hằng số</b> hoặc đổi biểu thức trong tab <b>Inputs</b>.
      </p>
    </>
  );
  r.step({
    title: `Xong: ${s.code.length} lệnh, stack tối đa ${maxDepth}`,
    note: summary,
    code: 'codegen.js:3-21',
    log: log.ok(s.code.map((c) => `${c.op}${c.arg ? ' ' + c.arg : ''}`).join('; ')),
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const cache = new Map<string, { nodes: Record<string, ANode>; root: string; pos: Record<string, { x: number; y: number }> }>();
function treeOf(src: string) {
  const hit = cache.get(src);
  if (hit) return hit;
  const { nodes, root } = parse(src);
  const order: { id: string; d: number }[] = [];
  const walk = (id: string, d: number) => {
    const nd = nodes[id];
    if (nd.kids.length === 2) {
      walk(nd.kids[0], d + 1);
      order.push({ id, d });
      walk(nd.kids[1], d + 1);
    } else order.push({ id, d });
  };
  walk(root, 0);
  const pos: Record<string, { x: number; y: number }> = {};
  order.forEach((o, i) => {
    pos[o.id] = { x: 40 + (i + 0.5) * (520 / order.length), y: 128 + o.d * 84 };
  });
  const res = { nodes, root, pos };
  cache.set(src, res);
  return res;
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const ex = EXPRS[String(inputs.expr ?? 'prec')] ?? EXPRS.prec;
  const { nodes, pos } = treeOf(ex.src);
  // Node bị gấp thì con của nó biến mất khỏi cây
  const hidden = new Set<string>();
  const hide = (id: string) => nodes[id].kids.forEach((k) => (hidden.add(k), hide(k)));
  s.folded.forEach(hide);

  return (
    <Stage label="Sinh bytecode từ AST">
      <Label x={20} y={32} size={18} weight={700}>
        {ex.src}
      </Label>
      <Box x={20} y={50} w={560} h={470} title="AST" sub="duyệt post-order: trái → phải → node" tone="app" />

      {Object.values(nodes).map((n) =>
        hidden.has(n.id)
          ? null
          : n.kids
              .filter((k) => !hidden.has(k))
              .map((k) => {
                const onPath = s.gen.includes(n.id) && (s.gen.includes(k) || s.cur === k);
                return (
                  <line
                    key={`${n.id}-${k}`}
                    x1={pos[n.id].x}
                    y1={pos[n.id].y + 16}
                    x2={pos[k].x}
                    y2={pos[k].y - 16}
                    style={{ stroke: onPath ? 'var(--c-app)' : 'var(--line-2)', strokeWidth: onPath ? 2.6 : 1.5 }}
                  />
                );
              }),
      )}
      {Object.values(nodes).map((n) => {
        if (hidden.has(n.id)) return null;
        const p = pos[n.id];
        const folded = s.folded.includes(n.id);
        const label = folded ? s.code[s.insOf[n.id]]?.arg ?? n.label : n.label;
        const w = Math.max(38, textWidth(label, 13) + 18);
        const isTarget = nodes[Object.keys(nodes).find((k) => nodes[k].kind === 'assign')!].kids[0] === n.id;
        const done = s.done.includes(n.id);
        const onStack = s.gen.includes(n.id);
        const cur = s.cur === n.id;
        const tone: Tone = cur ? 'dns' : done ? 'ok' : onStack ? 'app' : 'muted';
        const ins = s.insOf[n.id];
        return (
          <g key={n.id} className={`tone-${tone}`}>
            <rect
              x={p.x - w / 2}
              y={p.y - 16}
              width={w}
              height={32}
              rx={16}
              style={{
                fill: 'var(--tone-bg)',
                stroke: 'var(--tone)',
                strokeWidth: cur ? 3.2 : onStack ? 2.4 : 1.4,
                strokeDasharray: isTarget && !done ? '4 3' : undefined,
              }}
            />
            <text x={p.x} y={p.y + 5} textAnchor="middle" fontSize={13} fontWeight={700} className="mono">
              {label}
            </text>
            {ins !== undefined && (
              <text x={p.x + w / 2 + 5} y={p.y - 8} fontSize={11} className="mono" style={{ fill: 'var(--c-ok)' }}>
                #{ins}
              </text>
            )}
            {isTarget && !done && (
              <text x={p.x + w / 2 + 5} y={p.y - 8} fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
                đích
              </text>
            )}
          </g>
        );
      })}

      <Html x={600} y={50} w={340} h={340}>
        <MiniTable
          title="Bytecode sinh ra"
          tone="ok"
          head={['#', 'lệnh', 'stack sau lệnh']}
          rows={s.code.map((c, i) => [i, `${c.op}${c.arg ? ' ' + c.arg : ''}`, c.stack])}
          highlight={s.hlIns}
          empty="(chưa có lệnh nào)"
        />
      </Html>

      <Html x={600} y={405} w={340} h={115}>
        <div className="minitable tone-app" style={{ padding: '6px 10px', height: '100%', boxSizing: 'border-box' }}>
          <div style={{ marginBottom: 6 }}>Call stack của gen() (đệ quy)</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, alignItems: 'center' }}>
            {s.gen.length === 0 && <span style={{ color: 'var(--muted)' }}>{s.phase === 'done' ? '(đã trả về hết)' : '(chưa gọi)'}</span>}
            {s.gen.map((id, i) => (
              <span key={i} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                {i > 0 && <span style={{ color: 'var(--muted)' }}>›</span>}
                <span
                  style={{
                    fontFamily: 'var(--mono)',
                    fontSize: 12,
                    padding: '2px 7px',
                    borderRadius: 6,
                    border: `1.5px solid ${i === s.gen.length - 1 ? 'var(--c-dns)' : 'var(--c-app)'}`,
                  }}
                >
                  gen({nodes[id].label})
                </span>
              </span>
            ))}
          </div>
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao phải sinh mã?</h2>
      <p>
        AST rất tiện để phân tích (kiểm tra kiểu, tìm lỗi) nhưng chậm nếu chạy trực tiếp: mỗi node là một object, phải lần theo con trỏ và
        gọi đệ quy. Hầu hết runtime (CPython, JVM, V8 Ignition, Lua, .NET) chuyển cây thành <b>bytecode</b>: một mảng lệnh nhỏ gọn, chạy
        tuần tự bằng một vòng lặp đơn giản.
      </p>

      <h2>Post-order và stack machine sinh ra để dành cho nhau</h2>
      <p>
        Trên stack machine, lệnh <code>ADD</code> lấy hai giá trị trên đỉnh stack. Vậy trước <code>ADD</code> phải có code đẩy vế trái rồi
        vế phải lên stack. Đó đúng là post-order: <b>trái, phải, rồi node</b>. Kết quả chính là ký pháp <b>Ba Lan ngược</b> (RPN):{' '}
        <code>2 3 4 1 - * +</code>.
      </p>
      <table>
        <thead>
          <tr>
            <th>Node</th>
            <th>Sinh code</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Số</td>
            <td>
              <code>PUSH n</code>
            </td>
          </tr>
          <tr>
            <td>Biến (đọc)</td>
            <td>
              <code>LOAD tên</code>
            </td>
          </tr>
          <tr>
            <td>Phép toán hai ngôi</td>
            <td>
              code(trái); code(phải); <code>ADD/SUB/MUL/DIV</code>
            </td>
          </tr>
          <tr>
            <td>Gán</td>
            <td>
              code(vế phải); <code>STORE tên</code>
            </td>
          </tr>
          <tr>
            <td>
              <code>if</code>, <code>while</code>
            </td>
            <td>
              code(điều kiện); <code>JUMP_IF_FALSE</code> nhãn; … <code>JUMP</code> (xem bài <a href="#/lesson/bytecode-vm">Bytecode VM</a>)
            </td>
          </tr>
        </tbody>
      </table>

      <h2>Stack machine và register machine</h2>
      <p>
        Bytecode kiểu stack (JVM, CPython, WebAssembly) dễ sinh: không cần chọn thanh ghi. Kiểu register (Lua 5, Dalvik của Android, V8
        Ignition dùng accumulator + register) cần ít lệnh hơn vì không phải đẩy/lấy liên tục, nhưng trình biên dịch phải cấp phát thanh ghi.
        Mã máy thật (x86, ARM) là register machine; JIT compiler chuyển từ bytecode sang đó.
      </p>

      <h2>Tối ưu: gấp hằng số</h2>
      <p>
        Bật input <b>Gấp hằng số</b> để thấy <code>2 + 3 * (4 - 1)</code> thành một lệnh <code>PUSH 11</code>. Trình biên dịch thật còn làm nhiều
        hơn: loại code chết, lan truyền hằng số, gộp lệnh (peephole). Nhưng chỉ gấp được khi chắc chắn kết quả không đổi:{' '}
        <code>price * qty</code> phụ thuộc giá trị lúc chạy nên phải giữ nguyên.
      </p>
      <p className="muted">
        Máy ảo trong bài chỉ có số nguyên, nên phép chia được gấp kiểu chia nguyên. Trình biên dịch thật phải gấp đúng ngữ nghĩa của ngôn
        ngữ: số thực IEEE 754 (<code>0.1 + 0.2</code>), tràn số nguyên trong Java, chia cho 0 (không được gấp thành lỗi lúc biên dịch), hay{' '}
        <code>"1" + 2</code> trong JavaScript là nối chuỗi.
      </p>

      <h2>Liên hệ backend: "AST → mã" bạn dùng hằng ngày</h2>
      <ul>
        <li>
          <b>TypeScript, Babel, esbuild, SWC</b> đều là lexer + parser + codegen: parse TS/JSX thành AST, biến đổi cây, rồi sinh lại JS (kèm{' '}
          <i>source map</i> để stack trace chỉ đúng dòng TS). Codemod như <code>jscodeshift</code> sửa code hàng loạt trên AST thay vì dùng
          regex.
        </li>
        <li>
          <b>ORM và query builder</b> (Prisma, Knex, SQLAlchemy) dựng một cây truy vấn rồi "sinh mã" thành SQL có tham số. Database lại parse SQL
          thành cây rồi sinh query plan: <code>EXPLAIN</code> chính là xem "bytecode" của câu truy vấn.
        </li>
        <li>
          <b>Template engine</b> (Handlebars, Jinja2) compile template thành hàm một lần rồi cache. Compile lại ở mỗi request là lỗi hiệu
          năng hay gặp.
        </li>
        <li>
          Đọc được bytecode giúp trả lời câu hỏi kiểu "cách viết A hay B nhanh hơn?" bằng bằng chứng thay vì đoán: so sánh số lệnh bằng{' '}
          <code>dis</code> hoặc <code>--print-bytecode</code>, rồi đo thật bằng benchmark.
        </li>
      </ul>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"Ngoặc sinh ra lệnh."</b> Không. Ngoặc chỉ ảnh hưởng hình dạng cây, nên chỉ ảnh hưởng <i>thứ tự</i> lệnh.
        </li>
        <li>
          <b>"Duyệt pre-order cũng được."</b> Với stack machine thì không: lệnh phép toán sẽ chạy khi toán hạng chưa có trên stack.
        </li>
        <li>
          <b>"Thứ tự vế trái/phải không quan trọng."</b> Với <code>-</code> và <code>/</code> thì có; với lời gọi hàm có side effect thì thứ tự
          tính là một phần của đặc tả ngôn ngữ (JS và Java quy định trái trước phải).
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Python: xem bytecode CPython sinh ra
python -c "import dis; dis.dis('x = 2 + 3 * (4 - 1)')"   # thấy LOAD_CONST 11: đã gấp hằng số
python -c "import dis; dis.dis('t = price * qty + tax')"

# Java: xem bytecode JVM
javac Main.java && javap -c Main

# Node/V8: bytecode Ignition của một hàm
node --print-bytecode --print-bytecode-filter=calc app.js

# Xem JS mà TypeScript sinh ra từ AST
npx tsc --target es2017 --outDir out src/app.ts && cat out/app.js`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'ast-codegen',
  section: 'runtime',
  order: 403,
  level: 'Mid',
  title: 'Từ AST sinh mã',
  short: 'AST → code',
  summary: 'Duyệt cây cú pháp để sinh bytecode cho máy ảo stack.',
  code: [{ name: 'codegen.js', lang: 'js', source: CODEGEN, caption: 'Sinh bytecode bằng duyệt post-order' }],
  inputs: [
    {
      key: 'expr',
      label: 'Biểu thức',
      type: 'select',
      options: Object.entries(EXPRS).map(([value, e]) => ({ value, label: e.label })),
    },
    { key: 'fold', label: 'Gấp hằng số (constant folding)', type: 'toggle', hint: 'Tính sẵn phép toán giữa hai hằng số lúc biên dịch.' },
  ],
  defaults: { expr: 'prec', fold: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'dns', label: 'Node đang thăm' },
    { tone: 'app', label: 'Đang chờ con (trên call stack)' },
    { tone: 'ok', label: 'Đã sinh code' },
    { tone: 'muted', label: 'Chưa thăm' },
  ],
};

export default lesson;
