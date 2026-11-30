import type { ReactNode } from 'react';
import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Label, Mover, Pill, Stage, textWidth } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

interface Tok {
  type: string; // NUM | IDENT | + - * / = ( ) | EOF
  text: string;
  start: number;
  end: number;
}

type Kind = 'num' | 'var' | 'op' | 'assign';
interface ANode {
  id: string;
  label: string;
  kind: Kind;
  kids: string[];
}

interface S {
  phase: 'lex' | 'parse' | 'done';
  /** Các ký tự của token đang đọc (lexer). */
  span: [number, number] | null;
  toks: Tok[];
  /** Token parser vừa đọc (-1: chưa). */
  cur: number;
  /** Số token parser đã tiêu thụ. */
  used: number;
  calls: string[];
  nodes: ANode[];
  hl: string[];
}

const EXPRS: Record<string, { src: string; label: string }> = {
  prec: { src: 'x = 2 + 3 * (4 - 1)', label: 'x = 2 + 3 * (4 - 1)' },
  vars: { src: 'total = price * qty + tax', label: 'total = price * qty + tax' },
  left: { src: 'r = 10 - 4 - 3', label: 'r = 10 - 4 - 3 (kết hợp trái)' },
  paren: { src: 'y = (a + b) * c', label: 'y = (a + b) * c (ngoặc)' },
};

const LEXER = `function lex(src) {
  const tokens = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === ' ') { i++; continue; }        // bỏ khoảng trắng
    if (isDigit(c)) {                        // số: đọc hết các chữ số
      let j = i;
      while (isDigit(src[j])) j++;
      tokens.push({ type: 'NUM', value: Number(src.slice(i, j)) });
      i = j; continue;
    }
    if (isLetter(c)) {                       // tên biến
      let j = i;
      while (isLetter(src[j])) j++;
      tokens.push({ type: 'IDENT', value: src.slice(i, j) });
      i = j; continue;
    }
    if ('+-*/=()'.includes(c)) {             // ký hiệu 1 ký tự
      tokens.push({ type: c });
      i++; continue;
    }
    throw new SyntaxError('Ký tự lạ: ' + c);
  }
  tokens.push({ type: 'EOF' });              // đánh dấu hết input
  return tokens;
}
`;

const PARSER = `// Ngữ pháp: mỗi tầng là một mức ưu tiên (thấp → cao)
//   statement := IDENT '=' expr
//   expr      := term   (('+' | '-') term)*
//   term      := factor (('*' | '/') factor)*
//   factor    := NUM | IDENT | '(' expr ')'
function statement() {
  const name = expect('IDENT');
  expect('=');
  const value = expr();
  return { type: 'Assign', name, value };
}
function expr() {
  let left = term();
  while (peek() === '+' || peek() === '-') {
    const op = next().type;
    const right = term();
    left = { type: 'Binary', op, left, right };
  }
  return left;
}
function term() {
  let left = factor();
  while (peek() === '*' || peek() === '/') {
    const op = next().type;
    const right = factor();
    left = { type: 'Binary', op, left, right };
  }
  return left;
}
function factor() {
  const t = next();
  if (t.type === 'NUM') return { type: 'Num', value: t.value };
  if (t.type === 'IDENT') return { type: 'Var', name: t.value };
  if (t.type === '(') {
    const inner = expr();
    expect(')');
    return inner;
  }
  throw new SyntaxError('Không mong đợi ' + t.type);
}
`;

/** Số dòng (từ 1) của dòng đầu tiên chứa marker. */
const ln = (src: string, marker: string) => src.split('\n').findIndex((l) => l.includes(marker)) + 1;
const L = {
  space: ln(LEXER, "if (c === ' ')"),
  num: ln(LEXER, 'if (isDigit(c))'),
  numPush: ln(LEXER, "type: 'NUM'"),
  id: ln(LEXER, 'if (isLetter(c))'),
  idPush: ln(LEXER, "type: 'IDENT'"),
  sym: ln(LEXER, "'+-*/=()'.includes"),
  eof: ln(LEXER, "type: 'EOF'"),
  stName: ln(PARSER, "expect('IDENT')"),
  stEq: ln(PARSER, "expect('=')"),
  stVal: ln(PARSER, 'const value = expr()'),
  stRet: ln(PARSER, "type: 'Assign'"),
  exWhile: ln(PARSER, "peek() === '+'"),
  exBin: ln(PARSER, "peek() === '+'") + 3,
  tmWhile: ln(PARSER, "peek() === '*'"),
  tmBin: ln(PARSER, "peek() === '*'") + 3,
  fNext: ln(PARSER, 'const t = next()'),
  fNum: ln(PARSER, "t.type === 'NUM'"),
  fId: ln(PARSER, "t.type === 'IDENT'"),
  fParen: ln(PARSER, "t.type === '('"),
  fClose: ln(PARSER, "expect(')')"),
};

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === ' ') {
      i++;
      continue;
    }
    let j = i + 1;
    let type = c;
    if (/[0-9]/.test(c)) {
      while (j < src.length && /[0-9]/.test(src[j])) j++;
      type = 'NUM';
    } else if (/[a-z]/i.test(c)) {
      while (j < src.length && /[a-z]/i.test(src[j])) j++;
      type = 'IDENT';
    }
    out.push({ type, text: src.slice(i, j), start: i, end: j });
    i = j;
  }
  out.push({ type: 'EOF', text: '', start: src.length, end: src.length });
  return out;
}

type PEv =
  | { k: 'target'; node: ANode; tok: number; calls: string[] }
  | { k: 'eq'; tok: number; calls: string[] }
  | { k: 'leaf'; node: ANode; tok: number; calls: string[] }
  | { k: 'op'; op: string; where: 'expr' | 'term'; tok: number; calls: string[]; left: string }
  | { k: 'lparen'; tok: number; calls: string[] }
  | { k: 'rparen'; tok: number; calls: string[] }
  | { k: 'bin'; node: ANode; calls: string[]; chained: boolean }
  | { k: 'assign'; node: ANode; calls: string[] };

/** Parser đệ quy xuống (recursive descent). Gọi ev() tại mỗi sự kiện đáng xem. */
function parse(toks: Tok[], ev: (e: PEv) => void) {
  let p = 0;
  let n = 0;
  const calls: string[] = [];
  const nodes: Record<string, ANode> = {};
  const snap = () => [...calls];
  const mk = (label: string, kind: Kind, kids: string[] = []) => {
    const node: ANode = { id: `n${n++}`, label, kind, kids };
    nodes[node.id] = node;
    return node;
  };

  function factor(): string {
    calls.push('factor()');
    const t = toks[p++];
    let id: string;
    if (t.type === 'NUM' || t.type === 'IDENT') {
      const node = mk(t.text, t.type === 'NUM' ? 'num' : 'var');
      ev({ k: 'leaf', node, tok: p - 1, calls: snap() });
      id = node.id;
    } else {
      ev({ k: 'lparen', tok: p - 1, calls: snap() });
      id = expr();
      p++;
      ev({ k: 'rparen', tok: p - 1, calls: snap() });
    }
    calls.pop();
    return id;
  }
  function level(name: 'expr' | 'term', ops: string[], sub: () => string): string {
    calls.push(`${name}()`);
    let left = sub();
    let chained = false;
    while (ops.includes(toks[p].type)) {
      const op = toks[p++].type;
      ev({ k: 'op', op, where: name, tok: p - 1, calls: snap(), left });
      const right = sub();
      const b = mk(op, 'op', [left, right]);
      ev({ k: 'bin', node: b, calls: snap(), chained });
      left = b.id;
      chained = true;
    }
    calls.pop();
    return left;
  }
  function term() {
    return level('term', ['*', '/'], factor);
  }
  function expr(): string {
    return level('expr', ['+', '-'], term);
  }
  calls.push('statement()');
  const target = mk(toks[p++].text, 'var');
  ev({ k: 'target', node: target, tok: p - 1, calls: snap() });
  p++;
  ev({ k: 'eq', tok: p - 1, calls: snap() });
  const v = expr();
  const a = mk('=', 'assign', [target.id, v]);
  ev({ k: 'assign', node: a, calls: snap() });
  return { nodes, root: a.id };
}

function nodeText(nodes: Record<string, ANode>, id: string): string {
  const nd = nodes[id];
  if (nd.kind === 'num' || nd.kind === 'var') return nd.label;
  const [l, r] = nd.kids.map((k) => (nodes[k].kind === 'op' ? `(${nodeText(nodes, k)})` : nodeText(nodes, k)));
  return `${l} ${nd.label} ${r}`;
}

function evalNum(nodes: Record<string, ANode>, id: string): number | null {
  const nd = nodes[id];
  if (nd.kind === 'num') return Number(nd.label);
  if (nd.kind === 'var') return null;
  if (nd.kind === 'assign') return evalNum(nodes, nd.kids[1]);
  const a = evalNum(nodes, nd.kids[0]);
  const b = evalNum(nodes, nd.kids[1]);
  if (a === null || b === null) return null;
  return nd.label === '+' ? a + b : nd.label === '-' ? a - b : nd.label === '*' ? a * b : a / b;
}

const tokChip = (t: Tok) => (t.type === 'NUM' || t.type === 'IDENT' ? `${t.type} ${t.text}` : t.type);

function build(inputs: Record<string, unknown>) {
  const ex = EXPRS[String(inputs.expr ?? 'prec')] ?? EXPRS.prec;
  const src = ex.src;
  const all = lex(src);
  const r = recorder<S>({ phase: 'lex', span: null, toks: [], cur: -1, used: 0, calls: [], nodes: [], hl: [] });
  const s = r.state;

  r.step({
    title: `Input: chuỗi "${src}"`,
    note: (
      <>
        <p>
          Với máy tính, dòng code này lúc đầu chỉ là <b>{src.length} ký tự</b> rời rạc. Nó chưa biết đâu là số, đâu là tên biến, càng không
          biết phép nào làm trước.
        </p>
        <p>
          Trình biên dịch (hay engine JS, Python) xử lý qua hai bước: <b>lexer</b> cắt chuỗi thành các <b>token</b> có nghĩa, rồi{' '}
          <b>parser</b> xếp token thành <b>cây cú pháp</b> (AST) theo luật ngữ pháp.
        </p>
      </>
    ),
    code: 'lexer.js:1-4',
    log: log.app(`src = "${src}"`),
  });

  /* ---------- Lexer ---------- */
  all.forEach((t, i) => {
    const prev = i === 0 ? 0 : all[i - 1].end;
    const skipped = t.start > prev;
    s.span = t.type === 'EOF' ? null : [t.start, t.end];
    s.toks.push(t);
    let title: string;
    let body: ReactNode;
    let code: string;
    if (t.type === 'NUM') {
      title = `Token NUM ${t.text}`;
      code = `lexer.js:${L.num}-${L.numPush}`;
      body =
        t.text.length > 1 ? (
          <p>
            Gặp chữ số nên lexer đọc <b>tiếp</b> cho tới khi hết chữ số: "{t.text}" thành <b>một</b> token NUM giá trị {t.text}, không phải{' '}
            {t.text.length} token. Đây là lý do cần lexer: parser không phải bận tâm từng ký tự.
          </p>
        ) : (
          <p>
            Ký tự <code>{t.text}</code> là chữ số. Lexer đọc tới hết dãy chữ số liên tiếp và tạo token <b>NUM</b> với giá trị số {t.text}.
          </p>
        );
    } else if (t.type === 'IDENT') {
      title = `Token IDENT ${t.text}`;
      code = `lexer.js:${L.id}-${L.idPush}`;
      body = (
        <p>
          Gặp chữ cái nên đọc hết các chữ cái liền nhau: <code>{t.text}</code> là một <b>IDENT</b> (identifier, tên biến). Ở các ngôn ngữ thật,
          lexer còn kiểm tra xem chữ đó có phải từ khoá (<code>if</code>, <code>while</code>, <code>return</code>…) không.
        </p>
      );
    } else if (t.type === 'EOF') {
      title = 'Hết chuỗi: thêm token EOF';
      code = `lexer.js:${L.eof}`;
      body = (
        <p>
          Lexer xong: {all.length - 1} token thật cộng một token <b>EOF</b> (end of file) để parser biết khi nào dừng. Khoảng trắng đã bị bỏ
          đi; chúng chỉ để người đọc dễ nhìn.
        </p>
      );
    } else {
      title = `Token ${t.type}`;
      code = `lexer.js:${L.sym}-${L.sym + 1}`;
      body = (
        <p>
          <code>{t.type}</code> là ký hiệu một ký tự nên thành token ngay.{' '}
          {t.type === '(' || t.type === ')'
            ? 'Dấu ngoặc cũng là token: lexer chưa hiểu ý nghĩa của nó, việc đó để parser lo.'
            : t.type === '='
              ? 'Lexer không biết đây là phép gán; nó chỉ ghi nhận "có dấu =".'
              : 'Lexer không quan tâm độ ưu tiên của toán tử: nó chỉ cắt chữ.'}
        </p>
      );
    }
    r.step({
      title,
      note: (
        <>
          {body}
          {skipped && <p className="muted">(Trước đó có khoảng trắng, lexer bỏ qua bằng dòng {L.space}.)</p>}
        </>
      ),
      code,
      log: log.os(`token: ${tokChip(t)}`),
    });
  });

  /* ---------- Parser ---------- */
  s.phase = 'parse';
  s.span = null;
  r.step({
    title: 'Parser bắt đầu: statement()',
    note: (
      <>
        <p>
          Parser đọc token từ trái sang phải, mỗi lần một token, theo <b>ngữ pháp</b> ở đầu file <code>parser.js</code>. Mỗi luật ngữ pháp là
          một hàm; hàm gọi lẫn nhau (cả gọi chính nó). Kiểu parser này gọi là <b>recursive descent</b> (đệ quy xuống).
        </p>
        <p>
          Bí quyết độ ưu tiên: <code>expr</code> lo <code>+ -</code>, <code>term</code> lo <code>* /</code>, <code>factor</code> lo số, tên và
          ngoặc. Tầng càng sâu thì gắn càng chặt.
        </p>
      </>
    ),
    code: 'parser.js:1-6',
    log: log.os('parse: statement()'),
  });

  let firstLeaf = true;
  const nodes: Record<string, ANode> = {};
  const name = (id: string) => nodeText(nodes, id);
  parse(all, (e) => {
    s.calls = e.calls;
    s.hl = [];
    if ('tok' in e) {
      s.cur = e.tok;
      s.used = e.tok + 1;
    }
    if ('node' in e) {
      nodes[e.node.id] = e.node;
      s.nodes.push(structuredClone(e.node));
      s.hl = [e.node.id];
    }
    switch (e.k) {
      case 'target':
        r.step({
          title: `statement(): IDENT ${e.node.label} là vế trái`,
          note: (
            <p>
              Luật <code>statement</code> đòi đầu tiên phải là một tên biến. Token đầu khớp, parser tạo node lá <b>{e.node.label}</b>: đây là
              chỗ sẽ nhận giá trị.
            </p>
          ),
          code: `parser.js:${L.stName}`,
          log: log.app(`node Var ${e.node.label}`),
        });
        break;
      case 'eq':
        r.step({
          title: "expect('='): khớp dấu gán",
          note: (
            <p>
              <code>expect</code> đọc token tiếp và báo lỗi cú pháp nếu không đúng loại. Viết thiếu dấu <code>=</code> thì lỗi{' '}
              <i>"Unexpected token"</i> sinh ra từ đúng chỗ này. Tiếp theo <code>statement</code> gọi <code>expr()</code> để đọc vế phải.
            </p>
          ),
          code: `parser.js:${L.stEq}-${L.stVal}`,
        });
        break;
      case 'leaf': {
        const first = firstLeaf;
        firstLeaf = false;
        r.step({
          title: `factor(): ${e.node.kind === 'num' ? 'NUM' : 'IDENT'} ${e.node.label} → node lá`,
          note: first ? (
            <p>
              Để đọc một <code>expr</code>, parser phải đi xuống từng tầng: <code>expr()</code> gọi <code>term()</code>, <code>term()</code>{' '}
              gọi <code>factor()</code> (xem call stack bên trái). Chỉ <code>factor</code> mới thực sự "ăn" token số: nó tạo node lá{' '}
              <b>{e.node.label}</b>.
            </p>
          ) : (
            <p>
              <code>factor()</code> đọc token <code>{e.node.label}</code> và trả về node lá. Node lá không có con: nó là giá trị có sẵn
              {e.node.kind === 'var' ? ' (đọc từ biến lúc chạy)' : ''}.
            </p>
          ),
          code: `parser.js:${L.fNext},${e.node.kind === 'num' ? L.fNum : L.fId}`,
          log: log.app(`node ${e.node.kind === 'num' ? 'Num' : 'Var'} ${e.node.label}`),
        });
        break;
      }
      case 'op':
        r.step({
          title:
            e.where === 'expr'
              ? `expr(): thấy '${e.op}' → đọc vế phải bằng term()`
              : `term(): thấy '${e.op}' → gom ngay với ${name(e.left)}`,
          note:
            e.where === 'expr' ? (
              <p>
                <code>term()</code> đã trả về <b>{name(e.left)}</b> vì token kế là <code>{e.op}</code>, không phải <code>*</code> hay{' '}
                <code>/</code>. Về tới <code>expr()</code>, vòng <code>while</code> nhận ra <code>{e.op}</code>. Vế phải được đọc bằng{' '}
                <code>term()</code>, nên nếu bên phải có phép nhân/chia, cả cụm sẽ được gom lại trước khi quay về đây.
              </p>
            ) : (
              <p>
                Đây là chỗ độ ưu tiên được quyết định. <code>term()</code> đang giữ <b>{name(e.left)}</b> và thấy <code>{e.op}</code>, nên{' '}
                {name(e.left)} trở thành vế trái của phép <code>{e.op}</code> ngay tại tầng này.{' '}
                {e.calls.includes('expr()') && 'Phép cộng/trừ ở tầng expr bên dưới phải đợi cả cụm nhân/chia xong.'}
              </p>
            ),
          code: `parser.js:${e.where === 'expr' ? L.exWhile : L.tmWhile}-${(e.where === 'expr' ? L.exWhile : L.tmWhile) + 2}`,
          log: log.os(`${e.where}: op ${e.op}`),
        });
        break;
      case 'lparen':
        r.step({
          title: "factor(): gặp '(' → gọi lại expr() (đệ quy)",
          note: (
            <p>
              Theo ngữ pháp, <code>factor</code> có thể là <code>'(' expr ')'</code>. Vì vậy <code>factor()</code> gọi ngược lên{' '}
              <code>expr()</code>: call stack sâu thêm một vòng (xem bên trái). Bên trong ngoặc là một biểu thức hoàn chỉnh mới, bắt đầu lại từ
              mức ưu tiên thấp nhất. Đó là cách ngoặc "phá" độ ưu tiên.
            </p>
          ),
          code: `parser.js:${L.fParen}-${L.fParen + 1}`,
          log: log.os('factor: ( → expr()'),
        });
        break;
      case 'rparen':
        r.step({
          title: "expect(')'): đóng ngoặc",
          note: (
            <p>
              Biểu thức trong ngoặc đã xong. <code>factor()</code> nuốt dấu <code>)</code> và trả về <b>cây con bên trong</b>. Không có node
              nào cho dấu ngoặc: trong AST, việc nhóm được thể hiện bằng <b>hình dạng cây</b>, ngoặc không còn cần nữa.
            </p>
          ),
          code: `parser.js:${L.fClose}-${L.fClose + 1}`,
        });
        break;
      case 'bin': {
        const [lk, rk] = e.node.kids;
        r.step({
          title: `Dựng node ${e.node.label}: ${name(e.node.id)}`,
          note: (
            <>
              <p>
                Có đủ vế trái <b>{name(lk)}</b> và vế phải <b>{name(rk)}</b>, parser tạo node <code>Binary {e.node.label}</code> với hai con.
                Cây con này sẽ được tính trước mọi node nằm phía trên nó.
              </p>
              {e.chained && (
                <p>
                  Chú ý: vế trái là node <code>{nodes[lk].label}</code> vừa dựng. Vòng <code>while</code> lấy kết quả cũ làm vế trái cho phép
                  mới, nên <code>{name(e.node.id)}</code> được tính từ <b>trái sang phải</b> (kết hợp trái). Nếu dùng đệ quy bên phải, phép
                  trừ sẽ sai: 10 − (4 − 3) = 9.
                </p>
              )}
            </>
          ),
          code: `parser.js:${e.calls[e.calls.length - 1] === 'expr()' ? L.exBin : L.tmBin}`,
          log: log.app(`node Binary ${e.node.label}`),
        });
        break;
      }
      case 'assign': {
        const v = evalNum(nodes, e.node.id);
        r.step({
          title: `Dựng node gán: ${name(e.node.kids[0])} = …`,
          note: (
            <p>
              <code>expr()</code> đã trả về cả vế phải. <code>statement()</code> gói lại thành node <code>Assign</code>: gốc của cây. Token còn
              lại là <code>EOF</code>, vậy là parse xong{v !== null ? `. Giá trị vế phải sẽ là ${v}` : ''}. (Parser đầy đủ sẽ gọi thêm{' '}
              <code>expect('EOF')</code> để báo lỗi nếu còn token thừa như <code>x = 1 2</code>.)
            </p>
          ),
          code: `parser.js:${L.stRet}`,
          log: log.ok('parse xong: AST hoàn chỉnh'),
        });
        break;
      }
    }
  });

  s.phase = 'done';
  s.calls = [];
  s.cur = all.length - 1;
  s.used = all.length;
  s.hl = [];
  const root = s.nodes[s.nodes.length - 1].id;
  const val = evalNum(nodes, root);
  r.step({
    title: 'Tổng kết: chữ → token → cây',
    note: (
      <>
        <p>
          AST giữ đúng <b>cấu trúc</b> của biểu thức: phép nằm càng sâu càng được tính trước. Đọc cây từ dưới lên ta được{' '}
          <code>{name(root)}</code>
          {val !== null && (
            <>
              {' '}
              = <b>{val}</b>
            </>
          )}
          .
        </p>
        <p>
          Từ đây trình biên dịch duyệt cây để sinh mã: xem bài <a href="#/lesson/ast-codegen">Từ AST sinh mã</a>. Thử đổi biểu thức trong
          tab <b>Inputs</b>, nhất là <i>10 - 4 - 3</i> để thấy kết hợp trái.
        </p>
      </>
    ),
    log: log.ok(`AST: ${name(root)}`),
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const layoutCache = new Map<string, Record<string, { x: number; y: number }>>();

/** Vị trí cuối cùng của mọi node: x theo thứ tự in-order, y theo độ sâu. */
function layout(src: string) {
  const hit = layoutCache.get(src);
  if (hit) return hit;
  const { nodes, root } = parse(lex(src), () => {});
  const order: { id: string; depth: number }[] = [];
  const walk = (id: string, d: number) => {
    const nd = nodes[id];
    if (nd.kids.length === 2) {
      walk(nd.kids[0], d + 1);
      order.push({ id, depth: d });
      walk(nd.kids[1], d + 1);
    } else order.push({ id, depth: d });
  };
  walk(root, 0);
  const span = 640;
  const pos: Record<string, { x: number; y: number }> = {};
  order.forEach((o, i) => {
    pos[o.id] = { x: 275 + (i + 0.5) * (span / order.length), y: 254 + o.depth * 60 };
  });
  layoutCache.set(src, pos);
  return pos;
}

const KIND_TONE: Record<Kind, Tone> = { num: 'ok', var: 'dns', op: 'app', assign: 'kernel' };
const CELL = 28;
const SRC_X = 92;

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const ex = EXPRS[String(inputs.expr ?? 'prec')] ?? EXPRS.prec;
  const src = ex.src;
  const pos = layout(src);
  const byId = Object.fromEntries(s.nodes.map((n) => [n.id, n]));

  // vị trí chip token
  let tx = SRC_X;
  const chips = s.toks.map((t, i) => {
    const text = t.type === 'EOF' ? 'EOF' : tokChip(t);
    const w = textWidth(text, 12) + 16;
    const c = { t, i, text, x: tx, w };
    tx += w + 6;
    return c;
  });

  const nodeW = (n: ANode) => Math.max(38, textWidth(n.label, 13) + 18);

  return (
    <Stage label="Lexer và parser">
      {/* Chuỗi nguồn */}
      <Label x={20} y={74} size={15} weight={600}>
        Nguồn
      </Label>
      {src.split('').map((c, i) => {
        const on = s.span && i >= s.span[0] && i < s.span[1];
        return (
          <g key={i} className={on ? 'tone-app' : 'tone-muted'}>
            <rect
              x={SRC_X + i * CELL}
              y={50}
              width={CELL - 3}
              height={34}
              rx={5}
              style={{
                fill: on ? 'var(--tone-bg)' : 'transparent',
                stroke: on ? 'var(--tone)' : 'var(--line-2)',
                strokeWidth: on ? 2.2 : 1,
                strokeDasharray: c === ' ' ? '3 3' : undefined,
              }}
            />
            <text x={SRC_X + i * CELL + (CELL - 3) / 2} y={72} textAnchor="middle" fontSize={15} fontWeight={700} className="mono">
              {c === ' ' ? '·' : c}
            </text>
            <text
              x={SRC_X + i * CELL + (CELL - 3) / 2}
              y={98}
              textAnchor="middle"
              fontSize={9}
              className="mono"
              style={{ fill: 'var(--muted)' }}
            >
              {i}
            </text>
          </g>
        );
      })}

      {/* Pha */}
      {(['lex', 'parse', 'done'] as const).map((ph, i) => {
        const text = ['1. Lexer', '2. Parser', '3. AST xong'][i];
        const on = s.phase === ph;
        return <Pill key={ph} x={690 + i * 86} y={14} text={text} tone={on ? 'app' : 'muted'} solid={on} />;
      })}

      {/* Token */}
      <Label x={20} y={143} size={15} weight={600}>
        Token
      </Label>
      {s.toks.length === 0 && (
        <Label x={SRC_X} y={143} size={13} tone="muted">
          (chưa có token)
        </Label>
      )}
      {chips.map((c) => {
        const isNew = s.phase === 'lex' && c.i === s.toks.length - 1;
        const isCur = s.phase !== 'lex' && c.i === s.cur;
        const used = s.phase !== 'lex' && c.i < s.used && !isCur;
        const tone: Tone = c.t.type === 'NUM' ? 'ok' : c.t.type === 'IDENT' ? 'dns' : c.t.type === 'EOF' ? 'muted' : 'app';
        return (
          <g key={c.i} className={`tone-${tone}`} opacity={used ? 0.45 : 1}>
            <rect
              x={c.x}
              y={124}
              width={c.w}
              height={28}
              rx={6}
              style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: isNew || isCur ? 2.8 : 1.3 }}
            />
            <text x={c.x + c.w / 2} y={143} textAnchor="middle" fontSize={12} fontWeight={600} className="mono">
              {c.text}
            </text>
          </g>
        );
      })}
      {s.phase === 'parse' && s.cur >= 0 && chips[s.cur] && (
        <Mover x={chips[s.cur].x + chips[s.cur].w / 2} y={0}>
          <path d="M0,156 L-6,166 L6,166 z" style={{ fill: 'var(--c-danger)' }} />
        </Mover>
      )}

      {/* Call stack của parser */}
      <Box x={20} y={185} w={210} h={340} title="Call stack parser" sub="hàm đang chạy ở trên" tone="kernel" active={s.calls.length > 0} />
      {s.calls.length === 0 && (
        <Label x={125} y={500} anchor="middle" size={13} tone="muted">
          {s.phase === 'lex' ? '(chưa parse)' : '(đã trả về hết)'}
        </Label>
      )}
      {s.calls.map((c, i) => {
        const top = i === s.calls.length - 1;
        const y = 490 - i * 36;
        return (
          <g key={i} className={top ? 'tone-kernel' : 'tone-muted'}>
            <rect x={35} y={y} width={180} height={30} rx={6} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: top ? 2.4 : 1.2 }} />
            <text x={125} y={y + 20} textAnchor="middle" fontSize={12} fontWeight={top ? 700 : 400} className="mono">
              {c}
            </text>
          </g>
        );
      })}

      {/* AST */}
      <Box x={250} y={185} w={690} h={340} title="AST (cây cú pháp)" sub="node mới được tô đậm" tone="app" />
      <Label x={925} y={207} anchor="end" size={13} tone="muted">
        ưu tiên: ( ) &gt; * / &gt; + - &gt; =
      </Label>
      {s.nodes.map((n) =>
        n.kids
          .filter((k) => byId[k])
          .map((k) => (
            <line
              key={`${n.id}-${k}`}
              x1={pos[n.id].x}
              y1={pos[n.id].y + 16}
              x2={pos[k].x}
              y2={pos[k].y - 16}
              style={{ stroke: 'var(--line-2)', strokeWidth: 1.6 }}
            />
          )),
      )}
      {s.nodes.map((n) => {
        const p = pos[n.id];
        const w = nodeW(n);
        const hl = s.hl.includes(n.id);
        return (
          <g key={n.id} className={`tone-${KIND_TONE[n.kind]}`}>
            <rect
              x={p.x - w / 2}
              y={p.y - 16}
              width={w}
              height={32}
              rx={16}
              style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: hl ? 3 : 1.5 }}
            />
            <text x={p.x} y={p.y + 5} textAnchor="middle" fontSize={13} fontWeight={700} className="mono">
              {n.label}
            </text>
          </g>
        );
      })}
      {s.nodes.length === 0 && (
        <Label x={595} y={360} anchor="middle" size={14} tone="muted">
          {s.phase === 'lex' ? 'Cây sẽ mọc ở đây khi parser chạy' : '(chưa có node)'}
        </Label>
      )}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần lexer và parser?</h2>
      <p>
        Mọi ngôn ngữ lập trình đều bắt đầu từ một chuỗi ký tự. Trước khi chạy được, chuỗi đó phải được hiểu: đâu là số, đâu là tên biến,
        phép nào làm trước. Công việc này chia hai tầng để mỗi tầng đơn giản:
      </p>
      <table>
        <thead>
          <tr>
            <th>Tầng</th>
            <th>Input → Output</th>
            <th>Biết gì</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Lexer (tokenizer)</td>
            <td>ký tự → token</td>
            <td>Hình dạng của từ: số, tên, ký hiệu, chuỗi, comment</td>
          </tr>
          <tr>
            <td>Parser</td>
            <td>token → AST</td>
            <td>Ngữ pháp: thứ tự, lồng nhau, độ ưu tiên</td>
          </tr>
        </tbody>
      </table>

      <h2>Độ ưu tiên nằm ở cấu trúc ngữ pháp</h2>
      <p>
        Parser trong bài không có bảng "* lớn hơn +". Độ ưu tiên đến từ việc mỗi mức là một hàm, và hàm mức thấp gọi hàm mức cao để lấy
        toán hạng. <code>expr</code> (cộng/trừ) lấy toán hạng bằng <code>term</code> (nhân/chia), nên một phép nhân luôn được gom thành một
        cục trước khi phép cộng nhìn thấy nó. Thêm một mức ưu tiên mới (ví dụ <code>**</code> hay so sánh <code>&lt;</code>) chỉ cần thêm một
        hàm vào đúng tầng.
      </p>
      <p>
        Vòng <code>while</code> trong mỗi tầng tạo ra <b>kết hợp trái</b>: <code>10 - 4 - 3</code> thành <code>(10 - 4) - 3</code>. Phép luỹ
        thừa thường kết hợp phải, khi đó dùng đệ quy thay cho vòng lặp.
      </p>

      <h2>Parser thật trông thế nào?</h2>
      <ul>
        <li>V8 (JavaScript), CPython 3.9+ (PEG), Go, Rust, Clang/GCC đều viết parser theo kiểu recursive descent bằng tay hoặc sinh tự động.</li>
        <li>
          Nhiều parser dùng <b>Pratt parsing</b> hoặc <b>precedence climbing</b> (hai kỹ thuật họ hàng): một hàm duy nhất với bảng độ ưu
          tiên, gọn hơn khi có hàng chục toán tử như JavaScript.
        </li>
        <li>
          V8 còn <b>parse lười</b> (lazy parsing): hàm chưa được gọi chỉ được <i>pre-parse</i> để kiểm tra cú pháp, chưa dựng AST. Vì vậy
          bundle JS khổng lồ vẫn khởi động được khá nhanh, và hàm được gọi lần đầu phải parse lại đầy đủ.
        </li>
        <li>
          Lexer thật phức tạp hơn bài: luật <b>ăn dài nhất</b> (maximal munch) nên <code>a+++b</code> thành <code>a ++ + b</code>; trong
          JavaScript <code>/</code> có thể là phép chia hoặc đầu một regex tuỳ token đứng trước, nên lexer phải nhận gợi ý từ parser.
        </li>
        <li>Công cụ sinh parser: yacc/bison (LALR), ANTLR (LL(*)), tree-sitter (dùng trong editor để tô màu cú pháp).</li>
      </ul>

      <h2>Hiểu nhầm và lỗi hay gặp</h2>
      <ul>
        <li>
          <b>"Lexer hiểu ngữ pháp."</b> Không. Lexer không biết <code>)</code> có khớp <code>(</code> không. Lỗi thiếu ngoặc do parser phát
          hiện.
        </li>
        <li>
          <b>"AST có giữ dấu ngoặc."</b> Thường là không. Cây đã thể hiện việc nhóm; ngoặc chỉ cần lúc đọc. (Công cụ format code dùng cây đầy
          đủ hơn gọi là CST để giữ cả ngoặc và comment.)
        </li>
        <li>
          Thông báo <code>SyntaxError: Unexpected token</code> sinh ra khi <code>expect()</code> hay <code>factor()</code> gặp token không
          hợp lệ ở vị trí đó.
        </li>
      </ul>

      <h2>Liên hệ backend: parser có mặt khắp nơi</h2>
      <ul>
        <li>
          <b>SQL injection và prepared statement.</b> Database cũng lex và parse câu SQL. Nối chuỗi{' '}
          <code>"... WHERE name = '" + input + "'"</code> nghĩa là dữ liệu người dùng đi qua <i>lexer</i>: một dấu <code>'</code> trong input
          kết thúc chuỗi và phần còn lại thành token SQL thật. Với parameterized query, câu SQL được parse <b>trước</b> với chỗ trống{' '}
          <code>$1</code>, giá trị gửi riêng và không bao giờ được lex, nên không thể biến thành cú pháp (bài{' '}
          <a href="#/lesson/web-security">Bảo mật web</a>). Bonus: Postgres có thể dùng lại kết quả parse/plan cho lần sau.
        </li>
        <li>
          <b>JSON.parse là parser chạy đồng bộ.</b> Body 50 MB tốn hàng trăm ms CPU và chặn event loop Node (bài{' '}
          <a href="#/lesson/js-event-loop">Event loop JS</a>). Luôn giới hạn kích thước body (ví dụ <code>express.json({'{'} limit: '1mb'{' '}
          {'}'})</code>), dùng streaming parser cho file lớn.
        </li>
        <li>
          <b>Regex cũng là một "máy parse".</b> Engine regex backtracking (JS, Java, Python, PCRE) có thể tốn thời gian mũ với mẫu như{' '}
          <code>^(a+)+$</code> trên input xấu: đó là <b>ReDoS</b>, một request làm treo cả server. Tránh lượng từ lồng nhau, giới hạn độ dài
          input, hoặc dùng engine tuyến tính (RE2, Go <code>regexp</code>).
        </li>
        <li>
          Lỗi parse phải trả <b>400 Bad Request</b> kèm vị trí lỗi, không phải 500: parser tốt báo được token và cột gây lỗi, như{' '}
          <code>expect()</code> trong bài.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Python: xem token và AST của một dòng code
python -m tokenize <<< "x = 2 + 3 * (4 - 1)"
python -c "import ast; print(ast.dump(ast.parse('x = 2 + 3 * (4 - 1)'), indent=2))"

# JavaScript: dán code vào https://astexplorer.net để xem cây
# Node: in bytecode mà V8 sinh ra từ AST
node --print-bytecode --print-bytecode-filter=f app.js`}</code>
      </pre>
      <p>
        Bài tiếp theo: <a href="#/lesson/ast-codegen">Từ AST sinh mã</a> và <a href="#/lesson/bytecode-vm">Máy ảo bytecode</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'lexer-parser',
  section: 'runtime',
  order: 402,
  level: 'Mid',
  title: 'Lexer & parser: từ chữ thành cây cú pháp',
  short: 'Lexer & parser',
  summary: 'Chuỗi ký tự được cắt thành token rồi dựng thành AST theo độ ưu tiên toán tử.',
  code: [
    { name: 'lexer.js', lang: 'js', source: LEXER, caption: 'Lexer: cắt chuỗi thành token' },
    { name: 'parser.js', lang: 'js', source: PARSER, caption: 'Parser đệ quy xuống: mỗi luật ngữ pháp là một hàm' },
  ],
  inputs: [
    {
      key: 'expr',
      label: 'Biểu thức',
      type: 'select',
      options: Object.entries(EXPRS).map(([value, e]) => ({ value, label: e.label })),
    },
  ],
  defaults: { expr: 'prec' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'ok', label: 'Số (NUM)' },
    { tone: 'dns', label: 'Tên biến (IDENT)' },
    { tone: 'app', label: 'Toán tử' },
    { tone: 'kernel', label: 'Phép gán / call stack parser' },
  ],
};

export default lesson;
