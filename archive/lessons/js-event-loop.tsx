import type { ReactNode } from 'react';
import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log, type StepOpts } from '../engine/recorder';
import { Box, Html, Label, Mover, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

/** Một "câu lệnh" trong đoạn code mẫu, đủ để mô phỏng thứ tự chạy. */
type Stmt =
  | { k: 'log'; text: string; line: number }
  | { k: 'timeout'; cb: string; ms: number; line: number }
  | { k: 'then'; cbs: string[]; line: number }
  | { k: 'qm'; cb: string; line: number }
  | { k: 'call'; fn: string; line: number }
  | { k: 'await'; line: number }
  | { k: 'skip'; text: string; line: number };

interface Fn {
  /** Nhãn hiện trên frame / ô trong hàng đợi (≤ 20 ký tự). */
  label: string;
  /** Nhãn khi hàm async chạy tiếp sau await. */
  resume?: string;
  /** Dòng code của callback (để tô sáng khi bắt đầu chạy). */
  lines: string;
  body: Stmt[];
}

interface Snippet {
  file: string;
  name: string;
  source: string;
  main: Stmt[];
  fns: Record<string, Fn>;
  intro: ReactNode;
  outro: ReactNode;
}

interface Tok {
  id: string;
  label: string;
  tone: Tone;
  ms?: number;
}

type Phase = 'script' | 'micro' | 'timer' | 'macro' | 'done';

interface S {
  stack: Tok[];
  /** Frame tạm (console.log, setTimeout…) nằm trên đỉnh stack trong đúng 1 bước. */
  temp: string | null;
  webapi: Tok[];
  micro: Tok[];
  macro: Tok[];
  out: string[];
  phase: Phase;
  hl: string | null;
}

const BASIC = `console.log('A');

setTimeout(() => {
  console.log('B');
}, 0);

Promise.resolve().then(() => {
  console.log('C');
});

console.log('D');
`;

const ASYNC = `async function load() {
  console.log('load: trước await');
  await null;
  console.log('load: sau await');
}

console.log('script start');
setTimeout(() => console.log('timeout'), 0);
load();
Promise.resolve()
  .then(() => console.log('then 1'))
  .then(() => console.log('then 2'));
console.log('script end');
`;

const NESTED = `setTimeout(() => {
  console.log('T1');
  Promise.resolve().then(() => console.log('P2'));
}, 0);

setTimeout(() => console.log('T2'), 0);

Promise.resolve().then(() => {
  console.log('P1');
  setTimeout(() => console.log('T3'), 0);
});

console.log('sync');
`;

const STARVE = `setTimeout(() => console.log('timeout'), 0);

function tick(n) {
  console.log('micro ' + n);
  if (n < 3) queueMicrotask(() => tick(n + 1));
}

queueMicrotask(() => tick(1));
console.log('sync');
`;

const SNIPPETS: Record<string, Snippet> = {
  basic: {
    file: 'co-ban.js',
    name: 'Cơ bản',
    source: BASIC,
    main: [
      { k: 'log', text: 'A', line: 1 },
      { k: 'timeout', cb: 'tB', ms: 0, line: 3 },
      { k: 'then', cbs: ['pC'], line: 7 },
      { k: 'log', text: 'D', line: 11 },
    ],
    fns: {
      tB: { label: "() => log('B')", lines: '3-5', body: [{ k: 'log', text: 'B', line: 4 }] },
      pC: { label: "() => log('C')", lines: '7-9', body: [{ k: 'log', text: 'C', line: 8 }] },
    },
    intro: (
      <p>
        Đoạn code có 4 lệnh in. Hãy đoán trước thứ tự in ra rồi bấm ▶ để kiểm tra. Gợi ý: <code>setTimeout(…, 0)</code> và{' '}
        <code>.then</code> đều <b>không</b> chạy callback ngay.
      </p>
    ),
    outro: (
      <p>
        <b>A</b> và <b>D</b> là code đồng bộ nên in trước. <b>C</b> là microtask nên chạy ngay khi script xong. <b>B</b> là macrotask
        (timer) nên phải đợi microtask queue rỗng, dù thời gian chờ là 0 ms.
      </p>
    ),
  },
  async: {
    file: 'async-await.js',
    name: 'async/await',
    source: ASYNC,
    main: [
      { k: 'log', text: 'script start', line: 7 },
      { k: 'timeout', cb: 'tmo', ms: 0, line: 8 },
      { k: 'call', fn: 'load', line: 9 },
      { k: 'then', cbs: ['th1', 'th2'], line: 10 },
      { k: 'log', text: 'script end', line: 13 },
    ],
    fns: {
      load: {
        label: 'load()',
        resume: 'load() sau await',
        lines: '1-5',
        body: [
          { k: 'log', text: 'load: trước await', line: 2 },
          { k: 'await', line: 3 },
          { k: 'log', text: 'load: sau await', line: 4 },
        ],
      },
      tmo: { label: "() => log('timeout')", lines: '8', body: [{ k: 'log', text: 'timeout', line: 8 }] },
      th1: { label: "() => log('then 1')", lines: '11', body: [{ k: 'log', text: 'then 1', line: 11 }] },
      th2: { label: "() => log('then 2')", lines: '12', body: [{ k: 'log', text: 'then 2', line: 12 }] },
    },
    intro: (
      <p>
        Có thêm một hàm <code>async</code> với <code>await</code> và một chuỗi <code>.then().then()</code>. Câu hỏi khó: dòng{' '}
        <i>"load: sau await"</i> in trước hay sau <i>"script end"</i>? Trước hay sau <i>"then 1"</i>?
      </p>
    ),
    outro: (
      <p>
        <code>await</code> chia hàm <code>load</code> làm hai: nửa đầu chạy đồng bộ, nửa sau thành một microtask. Nó được xếp hàng{' '}
        <i>trước</i> <code>then 1</code> nên chạy trước. <code>then 2</code> chỉ được xếp hàng khi <code>then 1</code> xong. Timer luôn
        đứng sau tất cả.
      </p>
    ),
  },
  nested: {
    file: 'long-nhau.js',
    name: 'Lồng nhau',
    source: NESTED,
    main: [
      { k: 'timeout', cb: 'T1', ms: 0, line: 1 },
      { k: 'timeout', cb: 'T2', ms: 0, line: 6 },
      { k: 'then', cbs: ['P1'], line: 8 },
      { k: 'log', text: 'sync', line: 13 },
    ],
    fns: {
      T1: {
        label: '() => { T1 … }',
        lines: '1-4',
        body: [
          { k: 'log', text: 'T1', line: 2 },
          { k: 'then', cbs: ['P2'], line: 3 },
        ],
      },
      T2: { label: "() => log('T2')", lines: '6', body: [{ k: 'log', text: 'T2', line: 6 }] },
      P1: {
        label: '() => { P1 … }',
        lines: '8-11',
        body: [
          { k: 'log', text: 'P1', line: 9 },
          { k: 'timeout', cb: 'T3', ms: 0, line: 10 },
        ],
      },
      T3: { label: "() => log('T3')", lines: '10', body: [{ k: 'log', text: 'T3', line: 10 }] },
      P2: { label: "() => log('P2')", lines: '3', body: [{ k: 'log', text: 'P2', line: 3 }] },
    },
    intro: (
      <p>
        Callback sinh ra callback: timer T1 tạo một promise, promise P1 tạo thêm timer T3. Điểm mấu chốt: <b>P2</b> (sinh ra trong T1)
        sẽ chạy trước hay sau <b>T2</b> (đã nằm sẵn trong hàng đợi)?
      </p>
    ),
    outro: (
      <p>
        Sau <b>mỗi</b> macrotask, event loop xả sạch microtask queue. Vì vậy P2 chen lên trước T2 dù T2 xếp hàng từ trước. Còn T3 đăng ký
        muộn nhất nên đứng cuối hàng timer.
      </p>
    ),
  },
  starve: {
    file: 'microtask-lien-tuc.js',
    name: 'Microtask liên tục',
    source: STARVE,
    main: [
      { k: 'timeout', cb: 'tmo', ms: 0, line: 1 },
      { k: 'qm', cb: 'k1', line: 8 },
      { k: 'log', text: 'sync', line: 9 },
    ],
    fns: {
      tmo: { label: "() => log('timeout')", lines: '1', body: [{ k: 'log', text: 'timeout', line: 1 }] },
      k1: {
        label: 'tick(1)',
        lines: '3-6',
        body: [
          { k: 'log', text: 'micro 1', line: 4 },
          { k: 'qm', cb: 'k2', line: 5 },
        ],
      },
      k2: {
        label: 'tick(2)',
        lines: '3-6',
        body: [
          { k: 'log', text: 'micro 2', line: 4 },
          { k: 'qm', cb: 'k3', line: 5 },
        ],
      },
      k3: {
        label: 'tick(3)',
        lines: '3-6',
        body: [
          { k: 'log', text: 'micro 3', line: 4 },
          { k: 'skip', text: 'n < 3 sai, không xếp thêm', line: 5 },
        ],
      },
    },
    intro: (
      <p>
        Mỗi microtask lại xếp thêm một microtask mới. Timer đã đăng ký từ dòng đầu tiên. Nó có chen được vào giữa các microtask không?
      </p>
    ),
    outro: (
      <p>
        Microtask sinh ra trong lúc xả hàng đợi vẫn được chạy <b>trong cùng lượt xả</b>. Nếu điều kiện dừng không bao giờ đúng, timer, sự
        kiện click và cả việc vẽ lại màn hình sẽ bị <b>đói</b> mãi mãi: trang treo dù không có vòng <code>while</code> nào.
      </p>
    ),
  },
};

interface Task {
  fn: string;
  start: number;
  chain: string[];
  label: string;
}

function build(inputs: Record<string, unknown>) {
  const sn = SNIPPETS[String(inputs.snippet ?? 'basic')] ?? SNIPPETS.basic;
  const at = (line: number | string) => `${sn.file}:${line}`;
  const r = recorder<S>({ stack: [], temp: null, webapi: [], micro: [], macro: [], out: [], phase: 'script', hl: null });
  const s = r.state;
  const tasks = new Map<string, Task>();
  let seq = 0;

  /** Ghi một bước rồi dọn frame tạm (frame tạm chỉ sống trong 1 bước). */
  const step = (o: StepOpts) => {
    r.step(o);
    s.temp = null;
    s.hl = null;
  };

  const enqueueMicro = (fn: string, start: number, chain: string[], label: string) => {
    const id = `m${++seq}`;
    tasks.set(id, { fn, start, chain, label });
    s.micro.push({ id, label, tone: 'dns' });
    s.hl = id;
    return id;
  };

  const exec = (fnKey: string | null, start: number): 'done' | 'await' => {
    const body = fnKey ? sn.fns[fnKey].body : sn.main;
    for (let i = start; i < body.length; i++) {
      const st = body[i];
      switch (st.k) {
        case 'log': {
          s.temp = `console.log('${st.text.length > 8 ? '…' : st.text}')`;
          s.out.push(st.text);
          step({
            title: `console.log → in "${st.text}"`,
            note: (
              <p>
                <code>console.log</code> là code <b>đồng bộ</b>: nó được push lên đỉnh call stack, in ra <b>"{st.text}"</b> ngay lập tức
                rồi pop. Không có hàng đợi nào dính vào đây.
              </p>
            ),
            code: at(st.line),
            log: log.app(st.text),
          });
          break;
        }
        case 'timeout': {
          const fn = sn.fns[st.cb];
          const id = `t${++seq}`;
          tasks.set(id, { fn: st.cb, start: 0, chain: [], label: fn.label });
          s.temp = `setTimeout(cb, ${st.ms})`;
          s.webapi.push({ id, label: fn.label, tone: 'net', ms: st.ms });
          s.hl = id;
          step({
            title: `setTimeout: giao callback cho Web API`,
            note: (
              <>
                <p>
                  <code>setTimeout</code> <b>không</b> chạy callback. Nó chỉ nhờ môi trường (trình duyệt, hoặc libuv trong Node) đếm{' '}
                  {st.ms} ms rồi trả về ngay. JavaScript đi tiếp sang dòng sau, không đứng chờ.
                </p>
                <p className="muted">
                  0 ms nghĩa là "sớm nhất có thể", không phải "ngay lập tức": callback vẫn phải xếp hàng trong macrotask queue.
                </p>
              </>
            ),
            code: at(st.line),
            log: log.os(`timer #${id.slice(1)} đăng ký, ${st.ms} ms`),
          });
          break;
        }
        case 'then': {
          const fn = sn.fns[st.cbs[0]];
          enqueueMicro(st.cbs[0], 0, st.cbs.slice(1), fn.label);
          s.temp = '.then(cb)';
          step({
            title: `.then(): callback vào microtask queue`,
            note: (
              <>
                <p>
                  <code>Promise.resolve()</code> tạo một promise <b>đã resolve sẵn</b>, nên callback của <code>.then</code> được xếp
                  ngay vào <b>microtask queue</b>. Nhưng nó vẫn chưa chạy: microtask chỉ chạy khi call stack trống.
                </p>
                {st.cbs.length > 1 && (
                  <p>
                    Chỉ <code>.then</code> đầu tiên được xếp hàng. <code>.then</code> thứ hai gắn vào promise <i>mà .then đầu trả về</i>,
                    promise đó chỉ resolve sau khi callback đầu chạy xong.
                  </p>
                )}
              </>
            ),
            code: at(st.line),
            log: log.os(`microtask += ${fn.label}`),
          });
          break;
        }
        case 'qm': {
          const fn = sn.fns[st.cb];
          enqueueMicro(st.cb, 0, [], fn.label);
          s.temp = 'queueMicrotask(cb)';
          step({
            title: `queueMicrotask: xếp ${fn.label}`,
            note: (
              <p>
                <code>queueMicrotask</code> đặt callback thẳng vào <b>microtask queue</b>, không cần promise. Nó sẽ chạy ngay khi call
                stack trống, trước mọi timer.
              </p>
            ),
            code: at(st.line),
            log: log.os(`microtask += ${fn.label}`),
          });
          break;
        }
        case 'call': {
          const fn = sn.fns[st.fn];
          const id = `f${++seq}`;
          s.stack.push({ id, label: fn.label, tone: 'app' });
          s.hl = id;
          step({
            title: `Gọi ${fn.label}: push frame mới`,
            note: (
              <p>
                Gọi một hàm <code>async</code> giống hệt gọi hàm thường: push frame lên call stack và chạy <b>đồng bộ</b> từng dòng cho tới{' '}
                <code>await</code> đầu tiên. Từ khoá <code>async</code> không làm hàm chạy "ở luồng khác".
              </p>
            ),
            code: at(st.line),
          });
          const res = exec(st.fn, 0);
          if (res === 'done') {
            s.stack.pop();
            step({ title: `${fn.label} return`, note: <p>Hàm chạy hết thân, frame bị pop.</p>, code: at(st.line) });
          }
          break;
        }
        case 'await': {
          const fn = sn.fns[fnKey!];
          enqueueMicro(fnKey!, i + 1, [], fn.resume ?? fn.label);
          s.stack.pop();
          step({
            title: `await: tạm dừng, phần còn lại thành microtask`,
            note: (
              <>
                <p>
                  <code>await</code> không chặn thread. Nó <b>cắt</b> hàm làm đôi: phần còn lại (từ dòng sau <code>await</code>) được
                  đóng gói thành một microtask, chạy khi giá trị chờ đã sẵn sàng. Ở đây <code>null</code> có sẵn nên microtask được xếp
                  hàng ngay.
                </p>
                <p>
                  Frame <code>{fn.label}</code> bị <b>pop</b> và quyền điều khiển trả về chỗ gọi nó. Script chính chạy tiếp như chưa có gì
                  xảy ra.
                </p>
              </>
            ),
            code: at(st.line),
            log: log.os(`await → microtask += ${fn.resume ?? fn.label}`),
          });
          return 'await';
        }
        case 'skip': {
          step({ title: st.text, note: <p>Điều kiện sai nên không xếp thêm microtask nào. Chuỗi microtask dừng ở đây.</p>, code: at(st.line) });
          break;
        }
      }
    }
    return 'done';
  };

  const runTask = (id: string, kind: 'micro' | 'macro') => {
    const t = tasks.get(id)!;
    const fn = sn.fns[t.fn];
    const tok = (kind === 'micro' ? s.micro : s.macro).find((x) => x.id === id)!;
    if (kind === 'micro') s.micro = s.micro.filter((x) => x.id !== id);
    else s.macro = s.macro.filter((x) => x.id !== id);
    s.stack.push(tok);
    s.phase = kind;
    s.hl = id;
    step({
      title: `Lấy ${kind === 'micro' ? 'microtask' : 'macrotask'}: ${t.label}`,
      note:
        kind === 'micro' ? (
          <p>
            Call stack đang trống, nên event loop rút <b>microtask đầu hàng</b> và push lên stack. Microtask queue được xả <b>hết</b>, kể
            cả microtask mới sinh ra trong lúc xả, rồi mới tới lượt macrotask.
          </p>
        ) : (
          <p>
            Microtask queue đã rỗng nên event loop được phép lấy <b>một</b> macrotask (callback của timer). Chạy xong nó, event loop sẽ
            quay lại xả microtask trước khi lấy macrotask tiếp theo.
          </p>
        ),
      code: at(t.start > 0 ? String(fn.body[t.start].line) : fn.lines),
      log: log.os(`event loop: chạy ${kind === 'micro' ? 'microtask' : 'macrotask'} ${t.label}`),
    });
    const res = exec(t.fn, t.start);
    if (res === 'done') {
      s.stack.pop();
      let extra: ReactNode = null;
      const logs = [];
      if (t.chain.length) {
        const nfn = sn.fns[t.chain[0]];
        enqueueMicro(t.chain[0], 0, t.chain.slice(1), nfn.label);
        extra = (
          <p>
            Callback return làm promise của <code>.then</code> này resolve. Vì vậy <code>.then</code> kế tiếp (
            <code>{nfn.label}</code>) <b>bây giờ</b> mới được xếp vào cuối microtask queue.
          </p>
        );
        logs.push(log.os(`microtask += ${nfn.label}`));
      }
      step({
        title: `${t.label} xong, pop khỏi stack`,
        note: (
          <>
            <p>Callback chạy hết thân và return. Frame bị pop, call stack lại trống.</p>
            {extra}
          </>
        ),
        code: at(fn.lines),
        log: logs,
      });
    }
  };

  /* ---------- Script chính là macrotask đầu tiên ---------- */
  s.stack.push({ id: 'main', label: '(script chính)', tone: 'app' });
  step({
    title: `Đoạn "${sn.name}": script chính bắt đầu chạy`,
    note: (
      <>
        {sn.intro}
        <p className="muted">
          Bản thân việc chạy file script cũng là một macrotask: frame <code>(script chính)</code> nằm ở đáy call stack cho tới dòng cuối.
        </p>
      </>
    ),
    code: at(1),
    log: log.os('event loop: chạy script (macrotask đầu tiên)'),
  });
  exec(null, 0);
  s.stack.pop();
  s.phase = 'micro';
  step({
    title: 'Script chạy xong: call stack rỗng',
    note: (
      <>
        <p>
          Dòng cuối đã chạy, frame <code>(script chính)</code> bị pop. Đến đây console mới có:{' '}
          <b>{s.out.map((o) => `"${o}"`).join(', ')}</b>.
        </p>
        <p>
          Call stack rỗng là thời điểm event loop được làm việc. Luật số 1: <b>xả hết microtask queue</b> trước (đang có {s.micro.length}{' '}
          microtask).
        </p>
      </>
    ),
    log: log.os(`stack rỗng; microtask=${s.micro.length}, timer=${s.webapi.length}`),
  });

  let guard = 0;
  while (guard++ < 40) {
    while (s.micro.length) runTask(s.micro[0].id, 'micro');
    if (s.webapi.length) {
      const moved = s.webapi;
      s.macro.push(...moved);
      s.webapi = [];
      s.phase = 'timer';
      step({
        title: `Microtask hết. Timer hết hạn → macrotask queue`,
        note: (
          <>
            <p>
              Timer {moved.length > 1 ? `(${moved.length} cái)` : ''} 0 ms đã hết hạn từ lâu. Web API đẩy callback vào{' '}
              <b>macrotask queue</b> (còn gọi là task queue), theo đúng thứ tự hết hạn.
            </p>
            <p className="muted">
              Trên thực tế việc này xảy ra song song, ngay khi timer hết giờ. Nhưng dù vào hàng sớm, callback vẫn phải đợi call stack trống{' '}
              <i>và</i> microtask queue rỗng.
            </p>
          </>
        ),
        log: log.os(`macrotask += ${moved.map((m) => m.label).join(', ')}`),
      });
    }
    if (!s.macro.length) break;
    runTask(s.macro[0].id, 'macro');
    s.phase = 'micro';
  }

  s.phase = 'done';
  step({
    title: `Thứ tự in: ${s.out.join(' → ')}`,
    note: (
      <>
        {sn.outro}
        <p>
          Quy tắc gói gọn: <b>code đồng bộ</b> → <b>toàn bộ microtask</b> → <b>một macrotask</b> → toàn bộ microtask → một macrotask… Thử các
          đoạn code khác trong tab <b>Inputs</b>.
        </p>
      </>
    ),
    log: log.ok(`output: ${s.out.join(', ')}`),
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const TW = 156;
const TH = 32;
const STACK_X = 140;
const STACK_Y = 352;

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const sn = SNIPPETS[String(inputs.snippet ?? 'basic')] ?? SNIPPETS.basic;
  const items: { t: Tok; x: number; y: number; where: 'stack' | 'webapi' | 'micro' | 'macro' }[] = [
    ...s.stack.map((t, i) => ({ t, x: STACK_X, y: STACK_Y - i * 42, where: 'stack' as const })),
    ...s.webapi.map((t, i) => ({ t, x: 372 + (i % 2) * 164, y: 113 + Math.floor(i / 2) * 40, where: 'webapi' as const })),
    ...s.micro.map((t, i) => ({ t, x: 510 + i * 164, y: 240, where: 'micro' as const })),
    ...s.macro.map((t, i) => ({ t, x: 510 + i * 164, y: 335, where: 'macro' as const })),
  ];
  const loopLine = s.phase === 'script' || s.phase === 'macro' ? 0 : s.phase === 'micro' ? 1 : s.phase === 'timer' ? 2 : -1;
  const LOOP = ['1. chạy MỘT macrotask (script, timer…)', '2. xả HẾT microtask queue', '3. render nếu cần, lấy task kế'];

  return (
    <Stage label="Mô phỏng event loop của JavaScript">
      <Label x={20} y={32} size={18} weight={700}>
        Đoạn code: {sn.name}
      </Label>
      <Label x={940} y={32} size={14} anchor="end" mono tone="muted">
        {sn.file} · 1 thread JS
      </Label>
      <Box x={20} y={50} w={240} h={330} title="Call stack" sub="đỉnh ở trên, chạy đồng bộ" tone="app" active={s.stack.length > 0} />
      {s.stack.length === 0 && (
        <Label x={STACK_X} y={STACK_Y + 4} anchor="middle" size={14} tone="muted">
          (rỗng)
        </Label>
      )}
      <Box x={280} y={50} w={340} h={130} title="Web APIs / libuv" sub="đếm giờ ngoài JS (timer 0 ms)" tone="hw" active={s.webapi.length > 0} />
      <Box x={640} y={50} w={300} h={130} title="Event loop" tone="kernel" active={s.phase !== 'done'} />
      {LOOP.map((t, i) => (
        <Label key={i} x={656} y={100 + i * 26} size={14} tone={i === loopLine ? 'kernel' : 'muted'} weight={i === loopLine ? 700 : 400}>
          {i === loopLine ? '▶ ' : '   '}
          {t}
        </Label>
      ))}

      <Box x={280} y={200} w={660} h={80} title="Microtask queue" sub="ưu tiên cao" tone="dns" active={s.phase === 'micro' && s.micro.length > 0} />
      <Box x={280} y={295} w={660} h={80} title="Macrotask queue" sub="setTimeout, I/O…" tone="net" active={s.phase === 'timer'} />
      {s.micro.length === 0 && (
        <Label x={432} y={245} size={13} tone="muted">
          (trống)
        </Label>
      )}
      {s.macro.length === 0 && (
        <Label x={432} y={340} size={13} tone="muted">
          (trống)
        </Label>
      )}
      <Wire from={[279, 240]} to={[263, 240]} tone="dns" arrow="end" active={s.phase === 'micro'} />
      <Wire from={[279, 335]} to={[263, 335]} tone="net" arrow="end" active={s.phase === 'macro'} />

      {items.map(({ t, x, y }) => {
        const hl = s.hl === t.id;
        return (
          <Mover key={t.id} x={x} y={y}>
            <g className={`tone-${t.tone}`}>
              <rect
                x={-TW / 2}
                y={-TH / 2}
                width={TW}
                height={TH}
                rx={7}
                style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: hl ? 2.8 : 1.4 }}
              />
              <text y={4} textAnchor="middle" fontSize={11} className="mono">
                {t.label}
              </text>
            </g>
          </Mover>
        );
      })}

      {s.temp && (
        <g className="tone-muted">
          <rect
            x={STACK_X - TW / 2}
            y={STACK_Y - s.stack.length * 42 - TH / 2}
            width={TW}
            height={TH}
            rx={7}
            style={{ fill: 'var(--panel-2)', stroke: 'var(--line-2)', strokeDasharray: '4 3' }}
          />
          <text x={STACK_X} y={STACK_Y - s.stack.length * 42 + 4} textAnchor="middle" fontSize={11} className="mono">
            {s.temp}
          </text>
        </g>
      )}

      <Html x={20} y={395} w={920} h={135}>
        <div className="minitable tone-ok" style={{ padding: '6px 10px', height: '100%', boxSizing: 'border-box' }}>
          <div style={{ marginBottom: 6 }}>Console (thứ tự in ra)</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {s.out.length === 0 && <span style={{ color: 'var(--muted)' }}>(chưa in gì)</span>}
            {s.out.map((o, i) => (
              <span
                key={i}
                style={{
                  fontFamily: 'var(--mono)',
                  fontSize: 12,
                  padding: '3px 9px',
                  borderRadius: 999,
                  border: '1.5px solid var(--c-ok)',
                  background: i === s.out.length - 1 && frameIsLog(s) ? 'var(--c-ok)' : 'transparent',
                  color: i === s.out.length - 1 && frameIsLog(s) ? 'var(--bg)' : 'var(--text)',
                }}
              >
                {i + 1}. {o}
              </span>
            ))}
          </div>
        </div>
      </Html>
    </Stage>
  );
}

/** Bước hiện tại có vừa in ra không (frame tạm là console.log). */
function frameIsLog(s: S) {
  return !!s.temp && s.temp.startsWith('console.log');
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần event loop?</h2>
      <p>
        JavaScript chạy code của bạn trên <b>một thread</b> duy nhất với một <b>call stack</b>. Nếu mỗi lần chờ mạng hay chờ timer mà thread
        phải đứng yên, trang web sẽ đơ và server Node chỉ phục vụ được một request mỗi lúc. Giải pháp: những việc phải chờ được giao cho môi
        trường bên ngoài (trình duyệt, hoặc libuv trong Node). Khi xong, môi trường xếp <b>callback</b> vào hàng đợi. Event loop là vòng lặp
        lấy callback từ hàng đợi đưa lên call stack, <i>chỉ khi stack trống</i>.
      </p>

      <h2>Cách hoạt động</h2>
      <ol>
        <li>Chạy <b>một</b> macrotask tới khi call stack trống. Lần đầu tiên, macrotask chính là file script.</li>
        <li>
          Xả <b>toàn bộ</b> microtask queue, kể cả microtask được thêm vào trong lúc xả.
        </li>
        <li>Trình duyệt có thể vẽ lại màn hình (render). Rồi quay lại bước 1.</li>
      </ol>
      <p className="muted">
        Mô phỏng đã đơn giản hoá: spec HTML có <i>nhiều</i> task queue (timer, input, mạng…) và trình duyệt được chọn queue nào trước; chỉ
        có một microtask queue. Node không theo spec HTML mà dùng các <i>phase</i> của libuv (xem bên dưới), nhưng luật "xả hết microtask
        sau mỗi callback" thì giống nhau (từ Node 11).
      </p>
      <p>
        Không có gì chen ngang được một callback đang chạy: callback luôn chạy <b>tới hết</b> (run-to-completion). Vì vậy hai callback không
        bao giờ chạy song song trên cùng một thread JS.
      </p>

      <h2>Macrotask và microtask đến từ đâu?</h2>
      <table>
        <thead>
          <tr>
            <th>Loại</th>
            <th>Nguồn</th>
            <th>Khi nào chạy</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Macrotask (task)</td>
            <td>
              script, <code>setTimeout</code>, <code>setInterval</code>, sự kiện I/O, click chuột, <code>MessageChannel</code>,{' '}
              <code>setImmediate</code> (Node)
            </td>
            <td>Mỗi vòng lặp lấy một cái</td>
          </tr>
          <tr>
            <td>Microtask</td>
            <td>
              <code>.then/.catch/.finally</code>, phần sau <code>await</code>, <code>queueMicrotask</code>, <code>MutationObserver</code>
            </td>
            <td>Sau mỗi macrotask, xả sạch</td>
          </tr>
          <tr>
            <td>Node: nextTick</td>
            <td>
              <code>process.nextTick</code>
            </td>
            <td>Hàng riêng, xả trước microtask Promise (sau mỗi callback)</td>
          </tr>
        </tbody>
      </table>

      <h2>Node.js: các phase của event loop</h2>
      <p>
        Mỗi vòng lặp libuv đi qua các phase: <b>timers</b> (<code>setTimeout/setInterval</code> đã hết hạn) → <b>pending callbacks</b> →{' '}
        <b>poll</b> (chờ I/O bằng <code>epoll_wait</code>, chạy callback I/O) → <b>check</b> (<code>setImmediate</code>) → <b>close</b>{' '}
        (<code>socket.on('close')</code>). Sau <i>mỗi</i> callback, Node xả hàng <code>nextTick</code> rồi tới microtask Promise.
      </p>
      <ul>
        <li>
          <code>setTimeout(fn, 0)</code> trong Node thực chất là <b>1 ms</b>. Ở script chính, thứ tự giữa nó và <code>setImmediate</code>{' '}
          <b>không cố định</b> (tuỳ máy đã qua 1 ms chưa). Bên trong một callback I/O thì <code>setImmediate</code> luôn chạy trước.
        </li>
        <li>
          <code>process.nextTick</code> chạy trước Promise trong file CommonJS. Trong ES module (<code>.mjs</code> hoặc{' '}
          <code>"type": "module"</code>) script chính tự nó chạy trong một promise job, nên <code>Promise.then</code> in trước{' '}
          <code>nextTick</code>. Thử cùng một đoạn code với đuôi <code>.cjs</code> và <code>.mjs</code>.
        </li>
        <li>
          Gọi <code>nextTick</code> đệ quy bỏ đói I/O y như microtask đệ quy. Khi chia nhỏ một việc dài, dùng <code>setImmediate</code> để
          nhường lượt cho I/O.
        </li>
      </ul>

      <h2>async/await chỉ là Promise khoác áo mới</h2>
      <p>
        Hàm <code>async</code> chạy đồng bộ cho tới <code>await</code> đầu tiên. Tại đó engine cắt phần còn lại thành một callback và gắn
        vào promise đang chờ, giống hệt <code>.then</code>. Viết <code>await x; foo();</code> gần như tương đương{' '}
        <code>Promise.resolve(x).then(() =&gt; foo())</code>.
      </p>
      <ul>
        <li>
          <code>await</code> một promise gốc (native) hoặc giá trị thường tốn đúng <b>1 lượt microtask</b> (từ ES2019 / V8 7.2; trước đó là
          3). <code>await</code> một thenable tự viết tốn thêm lượt.
        </li>
        <li>
          Hàm async <code>return</code> một promise khác (<code>return fetchX()</code>) tốn thêm 2 lượt so với trả giá trị thường. Đừng dựa
          vào số lượt để sắp thứ tự logic: cần thứ tự thì <code>await</code> tường minh.
        </li>
        <li>
          Promise bị reject mà không ai <code>.catch</code>: từ Node 15 mặc định <b>crash tiến trình</b> (<code>unhandledRejection</code>).
          Luôn bắt lỗi ở biên request.
        </li>
      </ul>

      <h2>Trả lời câu hỏi tự kiểm tra</h2>
      <p>
        <i>"Thứ tự in ra của setTimeout, Promise.then và console.log là gì, vì sao?"</i> Với đoạn <b>Cơ bản</b>: <code>A D C B</code>. A và
        D là code đồng bộ của macrotask đầu tiên (script). Khi stack trống, event loop xả microtask nên C in ra. Chỉ sau đó mới lấy macrotask
        kế tiếp là timer B, dù timer đặt 0 ms. Tự kiểm chứng: lưu từng đoạn trong tab Code thành file rồi chạy <code>node co-ban.js</code>;
        cả bốn đoạn cho kết quả trùng mô phỏng trên Node và trình duyệt.
      </p>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"setTimeout 0 chạy ngay."</b> Sai. Nó chạy sau toàn bộ code đồng bộ và toàn bộ microtask. Trình duyệt còn ép tối thiểu ~4 ms
          khi timer lồng nhau nhiều cấp.
        </li>
        <li>
          <b>"await làm thread đứng chờ."</b> Sai. Chỉ hàm async đó tạm dừng; thread đi làm việc khác.
        </li>
        <li>
          <b>"Promise chạy song song."</b> Promise không tạo thread. Nó chỉ là cách sắp lịch callback. Việc chạy song song thật do bên ngoài
          JS làm: I/O mạng do kernel lo (<code>epoll</code>, không tốn thread nào), còn đọc file, <code>dns.lookup</code>,{' '}
          <code>crypto.pbkdf2</code>, <code>zlib</code> chạy trên <b>thread pool của libuv</b> (mặc định 4 thread,{' '}
          <code>UV_THREADPOOL_SIZE</code>). 100 lệnh <code>fs.readFile</code> cùng lúc vẫn chỉ có 4 cái chạy một lúc.
        </li>
        <li>
          <b>Microtask vô tận làm treo trang.</b> Đoạn "Microtask liên tục" cho thấy timer phải chờ chuỗi microtask kết thúc. Nếu chuỗi không
          bao giờ dừng, không timer, click hay render nào được chạy.
        </li>
      </ul>

      <h2>Liên hệ backend (Node.js)</h2>
      <p>
        Một server Node phục vụ hàng nghìn kết nối trên một thread vì phần chờ mạng nằm ở kernel (<code>epoll</code>), xem bài{' '}
        <a href="#/lesson/event-loop">Event loop & epoll</a> và <a href="#/lesson/io-models">Các mô hình I/O</a>. Hệ quả: một đoạn code
        CPU nặng (vòng lặp lớn, <code>JSON.parse</code> chuỗi khổng lồ, mã hoá đồng bộ, regex backtracking, <code>fs.readFileSync</code>)
        sẽ chặn <b>mọi</b> request khác. Ví dụ: một handler tốn 200 ms CPU thì trong 200 ms đó health check, các request khác và cả timer
        đều đứng chờ; p99 latency của <i>cả</i> service tăng vọt dù CPU trung bình thấp. Cách tự quan sát:
      </p>
      <pre>
        <code>{`// Đo độ trễ event loop trong Node
const { monitorEventLoopDelay } = require('perf_hooks');
const h = monitorEventLoopDelay(); h.enable();
setInterval(() => console.log('p99 lag ms:', h.percentile(99) / 1e6), 1000);

// Tìm hàm chặn loop
node --cpu-prof server.js          # ghi file .cpuprofile, mở bằng Chrome DevTools
node --inspect server.js           # chrome://inspect → tab Performance / Memory
node --trace-sync-io server.js     # cảnh báo mỗi lần gọi API *Sync sau tick đầu
UV_THREADPOOL_SIZE=16 node app.js  # nhiều fs/crypto chạy song song hơn
strace -f -e trace=epoll_wait -p <pid>   # loop rảnh thì ngủ ở epoll_wait`}</code>
      </pre>
      <p>
        Việc CPU nặng nên chuyển sang <code>worker_threads</code>, tiến trình riêng hoặc hàng đợi job (bài{' '}
        <a href="#/lesson/threads-sync">Thread & đồng bộ</a>). JS của một tiến trình Node chỉ dùng 1 core: muốn tận dụng nhiều core thì chạy
        nhiều tiến trình (<code>cluster</code>, PM2, nhiều pod) sau load balancer. Event loop lag p99 vượt vài chục ms là tín hiệu nên cảnh
        báo.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'js-event-loop',
  section: 'runtime',
  order: 401,
  level: 'Junior',
  title: 'JavaScript event loop: macrotask & microtask',
  short: 'Event loop JS',
  summary: 'Call stack, task queue, microtask queue. Đoán đúng thứ tự in ra của setTimeout, Promise và await.',
  code: Object.values(SNIPPETS).map((sn) => ({ name: sn.file, lang: 'js' as const, source: sn.source, caption: `Đoạn code "${sn.name}"` })),
  inputs: [
    {
      key: 'snippet',
      label: 'Đoạn code',
      type: 'select',
      options: [
        { value: 'basic', label: 'Cơ bản: log, setTimeout, then' },
        { value: 'async', label: 'async/await và chuỗi .then' },
        { value: 'nested', label: 'Lồng nhau: timer ⇄ promise' },
        { value: 'starve', label: 'Microtask sinh microtask' },
      ],
      hint: 'Mỗi đoạn code có một file riêng trong tab Code.',
    },
  ],
  defaults: { snippet: 'basic' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Code đồng bộ / frame trên stack' },
    { tone: 'hw', label: 'Web API (ngoài JS)' },
    { tone: 'dns', label: 'Microtask' },
    { tone: 'net', label: 'Macrotask (timer)' },
    { tone: 'ok', label: 'Output' },
  ],
};

export default lesson;
