import type { ReactNode } from 'react';
import type { CodeFile, Lesson, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type GateKind = 'NOT' | 'AND' | 'OR' | 'XOR';

interface S {
  scene: 'gates' | 'half' | 'full' | 'ripple';
  card: GateKind | null;
  shown: GateKind[];
  half: number;
  full: number;
  fullCol: number;
  /** số bit đã tính trong mạch 4 bit (0..4) */
  ripple: number;
  crit: boolean;
}

const ADDER: CodeFile['variants'] = {
  go: {
    file: 'adder.go',
    source: `// adder.go: mô phỏng cổng và mạch cộng
package main

import "fmt"

func NOT(a int) int    { return 1 - a } «not»
func AND(a, b int) int { return a & b } «and»
func OR(a, b int) int  { return a | b } «or»
func XOR(a, b int) int { return a ^ b } «xor»

func halfAdder(a, b int) (s, c int) { «half»
	s = XOR(a, b) // tổng: 1 khi đúng một bit là 1 «halfbody»
	c = AND(a, b) // nhớ: 1 khi cả hai bit là 1 «halfbody»
	return
}

func fullAdder(a, b, cin int) (s, cout int) {
	p := XOR(a, b)                    // nửa cộng thứ nhất «p»
	s = XOR(p, cin)                   // nửa cộng thứ hai → bit tổng «s2»
	cout = OR(AND(a, b), AND(p, cin)) // có nhớ nếu một nửa sinh nhớ «cout»
	return
}

func rippleAdd4(A, B int) (out []int, carry int) { «ripple»
	for i := 0; i < 4; i++ { // bit thấp → bit cao
		a, b := (A>>i)&1, (B>>i)&1 «col»
		var s int «col»
		s, carry = fullAdder(a, b, carry) // carry "gợn" sang bit sau «col»
		out = append(out, s) «col»
	}
	return out, carry // carry cuối = bit thứ 5 «ret»
}

func main() {
	fmt.Println(rippleAdd4(0b1011, 0b0110)) // A, B chọn ở tab Inputs «main»
}
`,
  },
  node: {
    file: 'adder.ts',
    source: `// adder.ts: mô phỏng cổng và mạch cộng (Node.js)
const NOT = (a: number) => 1 - a; «not»
const AND = (a: number, b: number) => a & b; «and»
const OR = (a: number, b: number) => a | b; «or»
const XOR = (a: number, b: number) => a ^ b; «xor»

function halfAdder(a: number, b: number): [number, number] { «half»
  const s = XOR(a, b); // tổng: 1 khi đúng một bit là 1 «halfbody»
  const c = AND(a, b); // nhớ: 1 khi cả hai bit là 1 «halfbody»
  return [s, c];
}

function fullAdder(a: number, b: number, cin: number): [number, number] {
  const p = XOR(a, b);                     // nửa cộng thứ nhất «p»
  const s = XOR(p, cin);                   // nửa cộng thứ hai → bit tổng «s2»
  const cout = OR(AND(a, b), AND(p, cin)); // có nhớ nếu một nửa sinh nhớ «cout»
  return [s, cout];
}

function rippleAdd4(A: number, B: number): [number[], number] { «ripple»
  let carry = 0; «ripple»
  const out: number[] = []; «ripple»
  for (let i = 0; i < 4; i++) {            // bit thấp → bit cao
    const a = (A >> i) & 1, b = (B >> i) & 1; «col»
    const [s, c] = fullAdder(a, b, carry); «col»
    carry = c;                             // carry "gợn" sang bit sau «col»
    out.push(s); «col»
  }
  return [out, carry];                     // carry cuối = bit thứ 5 «ret»
}

console.log(rippleAdd4(0b1011, 0b0110));  // A, B chọn ở tab Inputs «main»
`,
  },
  java: {
    file: 'Adder.java',
    source: `// Adder.java: mô phỏng cổng và mạch cộng (Java 21)
import java.util.ArrayList;
import java.util.List;

public class Adder {
    static int NOT(int a)        { return 1 - a; } «not»
    static int AND(int a, int b) { return a & b; } «and»
    static int OR(int a, int b)  { return a | b; } «or»
    static int XOR(int a, int b) { return a ^ b; } «xor»

    record Pair(int s, int c) {}
    record Sum(List<Integer> bits, int carry) {}

    static Pair halfAdder(int a, int b) { «half»
        int s = XOR(a, b); // tổng: 1 khi đúng một bit là 1 «halfbody»
        int c = AND(a, b); // nhớ: 1 khi cả hai bit là 1 «halfbody»
        return new Pair(s, c);
    }

    static Pair fullAdder(int a, int b, int cin) {
        int p = XOR(a, b);                     // nửa cộng thứ nhất «p»
        int s = XOR(p, cin);                   // nửa cộng thứ hai → bit tổng «s2»
        int cout = OR(AND(a, b), AND(p, cin)); // có nhớ nếu một nửa sinh nhớ «cout»
        return new Pair(s, cout);
    }

    static Sum rippleAdd4(int A, int B) { «ripple»
        int carry = 0; «ripple»
        List<Integer> out = new ArrayList<>(); «ripple»
        for (int i = 0; i < 4; i++) {          // bit thấp → bit cao
            int a = (A >> i) & 1, b = (B >> i) & 1; «col»
            Pair r = fullAdder(a, b, carry); «col»
            carry = r.c();                     // carry "gợn" sang bit sau «col»
            out.add(r.s()); «col»
        }
        return new Sum(out, carry);            // carry cuối = bit thứ 5 «ret»
    }

    public static void main(String[] args) {
        System.out.println(rippleAdd4(0b1011, 0b0110)); // A, B chọn ở tab Inputs «main»
    }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: mô phỏng cổng và mạch cộng (.NET 8)
var (sum, cout) = RippleAdd4(0b1011, 0b0110); // A, B chọn ở tab Inputs «main»
Console.WriteLine($"[{string.Join(", ", sum)}] carry={cout}"); «main»

static int NOT(int a) => 1 - a; «not»
static int AND(int a, int b) => a & b; «and»
static int OR(int a, int b) => a | b; «or»
static int XOR(int a, int b) => a ^ b; «xor»

static (int s, int c) HalfAdder(int a, int b) «half»
{
    int s = XOR(a, b); // tổng: 1 khi đúng một bit là 1 «halfbody»
    int c = AND(a, b); // nhớ: 1 khi cả hai bit là 1 «halfbody»
    return (s, c);
}

static (int s, int cout) FullAdder(int a, int b, int cin)
{
    int p = XOR(a, b);                     // nửa cộng thứ nhất «p»
    int s = XOR(p, cin);                   // nửa cộng thứ hai → bit tổng «s2»
    int cout = OR(AND(a, b), AND(p, cin)); // có nhớ nếu một nửa sinh nhớ «cout»
    return (s, cout);
}

static (List<int> bits, int carry) RippleAdd4(int A, int B) «ripple»
{
    int carry = 0; «ripple»
    var bits = new List<int>(); «ripple»
    for (int i = 0; i < 4; i++)            // bit thấp → bit cao
    {
        int a = (A >> i) & 1, b = (B >> i) & 1; «col»
        (int s, carry) = FullAdder(a, b, carry); // carry "gợn" sang bit sau «col»
        bits.Add(s); «col»
    }
    return (bits, carry);                  // carry cuối = bit thứ 5 «ret»
}
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: mô phỏng cổng và mạch cộng
fn not(a: u8) -> u8 { 1 - a } «not»
fn and(a: u8, b: u8) -> u8 { a & b } «and»
fn or(a: u8, b: u8) -> u8 { a | b } «or»
fn xor(a: u8, b: u8) -> u8 { a ^ b } «xor»

fn half_adder(a: u8, b: u8) -> (u8, u8) { «half»
    let s = xor(a, b); // tổng: 1 khi đúng một bit là 1 «halfbody»
    let c = and(a, b); // nhớ: 1 khi cả hai bit là 1 «halfbody»
    (s, c)
}

fn full_adder(a: u8, b: u8, cin: u8) -> (u8, u8) {
    let p = xor(a, b);                     // nửa cộng thứ nhất «p»
    let s = xor(p, cin);                   // nửa cộng thứ hai → bit tổng «s2»
    let cout = or(and(a, b), and(p, cin)); // có nhớ nếu một nửa sinh nhớ «cout»
    (s, cout)
}

fn ripple_add4(x: u8, y: u8) -> (Vec<u8>, u8) { «ripple»
    let (mut carry, mut out) = (0, Vec::new()); «ripple»
    for i in 0..4 {                        // bit thấp → bit cao
        let (a, b) = ((x >> i) & 1, (y >> i) & 1); «col»
        let (s, c) = full_adder(a, b, carry); «col»
        carry = c;                         // carry "gợn" sang bit sau «col»
        out.push(s); «col»
    }
    (out, carry)                           // carry cuối = bit thứ 5 «ret»
}

fn main() {
    println!("{:?}", ripple_add4(0b1011, 0b0110)); // A, B chọn ở tab Inputs «main»
}
`,
  },
};
const F = 'adder';

const OPS: Record<GateKind, (a: number, b: number) => number> = {
  NOT: (a) => 1 - a,
  AND: (a, b) => a & b,
  OR: (a, b) => a | b,
  XOR: (a, b) => a ^ b,
};

function fa(a: number, b: number, c: number) {
  const p = a ^ b;
  const g = a & b;
  const pc = p & c;
  return { p, g, pc, s: p ^ c, cout: g | pc };
}

function ripple(A: number, B: number) {
  const cols: { a: number; b: number; cin: number; s: number; cout: number }[] = [];
  let c = 0;
  for (let i = 0; i < 4; i++) {
    const a = (A >> i) & 1;
    const b = (B >> i) & 1;
    const r = fa(a, b, c);
    cols.push({ a, b, cin: c, s: r.s, cout: r.cout });
    c = r.cout;
  }
  return cols;
}

const b4 = (n: number) => n.toString(2).padStart(4, '0');
const clamp = (v: unknown, d: number) => Math.max(0, Math.min(15, Math.round(Number(v ?? d)) || 0));

function build(inputs: Record<string, unknown>) {
  const A = clamp(inputs.a, 11);
  const B = clamp(inputs.b, 6);
  const a0 = A & 1;
  const b0 = B & 1;
  const cols = ripple(A, B);
  let fullCol = cols.findIndex((c, i) => i >= 1 && c.cin === 1);
  if (fullCol < 0) fullCol = 1;
  const fc = cols[fullCol];
  const fr = fa(fc.a, fc.b, fc.cin);

  const r = recorder<S>({
    scene: 'gates',
    card: null,
    shown: [],
    half: 0,
    full: 0,
    fullCol,
    ripple: 0,
    crit: false,
  });
  const s = r.state;

  r.step(
    {
      title: 'Transistor: công tắc điều khiển bằng điện',
      note: (
        <>
          <p>
            Bit 1 là "có điện áp", bit 0 là "không". Một <b>transistor</b> là công tắc mà chân điều khiển của nó cũng là một tín hiệu
            điện. Nối vài transistor theo kiểu nối tiếp hoặc song song, ta được <b>cổng logic</b>: mạch nhỏ nhận vài bit và cho ra 1
            bit.
          </p>
          <p>
            Bài này dùng A = {A} (<code>{b4(A)}</code>) và B = {B} (<code>{b4(B)}</code>). Bốn cổng bên dưới nhận bit thấp nhất: A₀ ={' '}
            {a0}, B₀ = {b0}. Dây sáng xanh là 1, dây xám là 0.
          </p>
        </>
      ),
      log: log.app(`A = ${b4(A)}, B = ${b4(B)}`),
    },
    () => {},
  );

  const gateNote: Record<GateKind, ReactNode> = {
    NOT: (
      <p>
        Cổng <b>NOT</b> chỉ có 1 đầu vào và đảo nó: 0 → 1, 1 → 0. Hai transistor là đủ để làm. A₀ = {a0} nên ra <b>{1 - a0}</b>.
      </p>
    ),
    AND: (
      <p>
        <b>AND</b> ra 1 chỉ khi <i>cả hai</i> đầu vào là 1. Hình dung hai công tắc mắc <b>nối tiếp</b>: phải đóng cả hai thì đèn mới
        sáng. {a0} AND {b0} = <b>{a0 & b0}</b>.
      </p>
    ),
    OR: (
      <p>
        <b>OR</b> ra 1 khi <i>ít nhất một</i> đầu vào là 1: hai công tắc mắc <b>song song</b>. {a0} OR {b0} = <b>{a0 | b0}</b>.
      </p>
    ),
    XOR: (
      <>
        <p>
          <b>XOR</b> (exclusive or) ra 1 khi hai đầu vào <i>khác nhau</i>. {a0} XOR {b0} = <b>{a0 ^ b0}</b>.
        </p>
        <p>
          Nhìn bảng chân trị của XOR: đó chính là <b>bit cuối của phép cộng 2 bit</b>: 0+0=0, 0+1=1, 1+0=1, 1+1=<b>1</b>0. Còn bit nhớ
          (chữ số 1 đứng trước) thì giống hệt AND.
        </p>
      </>
    ),
  };
  for (const g of ['NOT', 'AND', 'OR', 'XOR'] as GateKind[]) {
    const out = OPS[g](a0, b0);
    r.step(
      {
        title: g === 'NOT' ? `NOT A₀ = ${out}` : `A₀ ${g} B₀ = ${out}`,
        note: gateNote[g],
        code: `${F}:@${g.toLowerCase()}`,
        log: log.app(g === 'NOT' ? `NOT ${a0} = ${out}` : `${a0} ${g} ${b0} = ${out}`),
      },
      () => {
        s.card = g;
        s.shown.push(g);
      },
    );
  }

  /* ---------- Half adder ---------- */
  const hs = a0 ^ b0;
  const hc = a0 & b0;
  r.step(
    {
      title: 'Ghép XOR + AND: mạch cộng nửa (half adder)',
      note: (
        <p>
          Đưa cùng hai bit A₀, B₀ vào một cổng XOR và một cổng AND đặt song song. XOR cho bit <b>tổng S</b>, AND cho bit{' '}
          <b>nhớ C</b>. Hai bit đầu vào được "tách dây" (fan-out) để cấp cho cả hai cổng.
        </p>
      ),
      code: `${F}:@half`,
    },
    () => {
      s.scene = 'half';
      s.card = null;
      s.half = 0;
    },
  );
  r.step(
    {
      title: `${a0} + ${b0} = ${hc}${hs} (nhị phân)`,
      note: (
        <p>
          Tín hiệu đi qua một cổng chỉ mất cỡ vài chục picogiây. S = {a0} XOR {b0} = <b>{hs}</b>, C = {a0} AND {b0} = <b>{hc}</b>. Đọc C rồi S:{' '}
          <code>
            {hc}
            {hs}
          </code>{' '}
          = {a0 + b0}. Đúng bằng {a0} + {b0}.
        </p>
      ),
      code: `${F}:@halfbody`,
      log: log.ok(`half_adder(${a0}, ${b0}) → S=${hs}, C=${hc}`),
    },
    () => {
      s.half = 1;
    },
  );
  r.step(
    {
      title: 'Thiếu một đầu vào: bit nhớ từ cột trước',
      note: (
        <p>
          Cộng số nhiều bit giống cộng tay: từ cột thứ hai trở đi, mỗi cột phải cộng <b>ba</b> bit: a, b và bit nhớ từ cột bên phải.
          Half adder chỉ có hai đầu vào nên chỉ dùng được cho cột đầu tiên. Cần một mạch "đủ".
        </p>
      ),
    },
    () => {
      s.half = 2;
    },
  );

  /* ---------- Full adder ---------- */
  r.step(
    {
      title: `Mạch cộng đủ (full adder), ví dụ cột ${fullCol}`,
      note: (
        <>
          <p>
            Full adder = <b>hai half adder + một cổng OR</b>. Ta lấy cột {fullCol} của phép {A} + {B}: a = {fc.a}, b = {fc.b}, nhớ
            vào Cin = {fc.cin}.
          </p>
          <p>
            Half adder thứ nhất cộng a + b: P = a XOR b = <b>{fr.p}</b>, G = a AND b = <b>{fr.g}</b>.
          </p>
        </>
      ),
      code: `${F}:@p`,
      log: log.app(`cột ${fullCol}: a=${fc.a}, b=${fc.b}, cin=${fc.cin}`),
    },
    () => {
      s.scene = 'full';
      s.full = 1;
    },
  );
  r.step(
    {
      title: `Half adder thứ hai: S = P XOR Cin = ${fr.s}`,
      note: (
        <p>
          Kết quả tạm P = {fr.p} được cộng tiếp với Cin = {fc.cin}: S = {fr.p} XOR {fc.cin} = <b>{fr.s}</b> là bit tổng của cột. AND
          thứ hai cho P AND Cin = <b>{fr.pc}</b>: có nhớ phát sinh ở nửa sau hay không.
        </p>
      ),
      code: `${F}:@s2`,
      log: log.app(`S = ${fr.p} XOR ${fc.cin} = ${fr.s}`),
    },
    () => {
      s.full = 2;
    },
  );
  r.step(
    {
      title: `Cout = G OR (P AND Cin) = ${fr.cout}`,
      note: (
        <p>
          Cột này sinh nhớ nếu <i>một trong hai</i> nửa sinh nhớ (không bao giờ cả hai cùng lúc), nên chỉ cần một cổng OR: Cout ={' '}
          {fr.g} OR {fr.pc} = <b>{fr.cout}</b>. Kiểm tra: {fc.a} + {fc.b} + {fc.cin} = {fc.a + fc.b + fc.cin} ={' '}
          <code>
            {fr.cout}
            {fr.s}
          </code>
          ₂.
        </p>
      ),
      code: `${F}:@cout`,
      log: log.ok(`full_adder(${fc.a},${fc.b},${fc.cin}) → S=${fr.s}, Cout=${fr.cout}`),
    },
    () => {
      s.full = 3;
    },
  );

  /* ---------- Ripple carry ---------- */
  r.step(
    {
      title: '4 full adder nối đuôi: mạch cộng 4 bit',
      note: (
        <p>
          Đặt 4 full adder cạnh nhau, mỗi cái lo một cột. Dây Cout của cột i nối vào Cin của cột i+1. Cin của cột 0 nối đất (= 0).
          Đây là <b>ripple-carry adder</b>: bit nhớ "gợn sóng" từ phải sang trái.
        </p>
      ),
      code: `${F}:@ripple`,
      log: log.app(`ripple_add4(${b4(A)}, ${b4(B)})`),
    },
    () => {
      s.scene = 'ripple';
      s.ripple = 0;
    },
  );
  cols.forEach((c, i) => {
    r.step(
      {
        title: `Cột ${i}: ${c.a} + ${c.b} + ${c.cin} → S${i} = ${c.s}, nhớ ${c.cout}`,
        note: (
          <p>
            FA{i} nhận a = {c.a}, b = {c.b} và Cin = {c.cin}
            {i === 0 ? ' (nối đất)' : ` từ FA${i - 1}`}. Ra S{i} = <b>{c.s}</b>, Cout = <b>{c.cout}</b>
            {i < 3 ? ` đi sang FA${i + 1}` : ' đi ra ngoài thành bit thứ 5'}.
            {i > 0 ? ` Chú ý: FA${i} phải chờ carry của FA${i - 1} ổn định mới cho kết quả đúng.` : ''}
          </p>
        ),
        code: `${F}:@col`,
        log: log.app(`bit${i}: ${c.a}+${c.b}+${c.cin} → s=${c.s} c=${c.cout}`),
      },
      () => {
        s.ripple = i + 1;
      },
    );
  });
  const sum = A + B;
  const cout = cols[3].cout;
  r.step(
    {
      title: `Kết quả: ${b4(A)} + ${b4(B)} = ${cout}${b4(sum & 15)} = ${sum}`,
      note: cout ? (
        <p>
          Kết quả {sum} cần 5 bit. Nếu thanh ghi chỉ có 4 bit, bit nhớ cuối rơi ra ngoài và ta chỉ giữ <code>{b4(sum & 15)}</code> ={' '}
          {sum & 15}. CPU giữ bit đó trong <b>cờ carry (CF)</b> để chương trình kiểm tra tràn không dấu. Xem thêm bài{' '}
          <a href="#/lesson/twos-complement">Bù hai</a>.
        </p>
      ) : (
        <p>
          {A} + {B} = {sum} vừa trong 4 bit, bit nhớ cuối = 0. Toàn bộ phép cộng chỉ là các cổng AND, OR, XOR. ALU trong CPU làm
          đúng như vậy, chỉ là với 64 bit.
        </p>
      ),
      code: `${F}:@ret`,
      log: cout ? log.warn(`carry out = 1 → ${sum} cần 5 bit`) : log.ok(`${A} + ${B} = ${sum}`),
    },
    () => {
      s.ripple = 4;
    },
  );
  r.step(
    {
      title: 'Cái giá: carry phải đi qua từng cột',
      note: (
        <>
          <p>
            Mỗi cổng có độ trễ nhỏ. Bit nhớ đi qua 2 tầng cổng ở mỗi full adder, nên cộng n bit mất khoảng <b>2n</b> độ trễ cổng. Với
            64 bit, sóng carry quá chậm cho một chu kỳ xung nhịp vài trăm picogiây.
          </p>
          <p>
            CPU thật dùng <b>carry-lookahead</b>: tính trước "cột này sinh nhớ (G)" và "cột này truyền nhớ (P)" cho cả nhóm bit cùng
            lúc, đổi thêm cổng lấy tốc độ (khoảng log n tầng).
          </p>
        </>
      ),
      log: log.os('ripple: độ trễ ~ 2 × n tầng cổng'),
    },
    () => {
      s.crit = true;
    },
  );
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            4 cổng cơ bản → half adder (XOR + AND) → full adder (2 half adder + OR) → mạch cộng n bit. Trừ là cộng với bù hai; nhân về nguyên lý là cộng
            các bản dịch bit của số bị nhân (CPU thật cộng chúng song song bằng cây mạch cộng, ~3 chu kỳ). Đó là lõi của <b>ALU</b>.
          </p>
          <p>
            Thử đổi A, B trong <b>Inputs</b>: 15 + 1 (carry chạy suốt 4 cột), 5 + 2 (không nhớ lần nào). Bài tiếp theo: CPU dùng ALU
            này trong <a href="#/lesson/instruction-cycle">chu trình lệnh</a>.
          </p>
        </>
      ),
      code: `${F}:@main`,
      log: log.ok(`${A} + ${B} = ${sum}`),
    },
    () => {
      s.crit = false;
    },
  );

  return r.frames;
}

/* ---------------- Vẽ cổng ---------------- */

const sigStyle = (v: number | null) =>
  v === 1
    ? { stroke: 'var(--c-ok)', strokeWidth: 3.2, fill: 'none', transition: 'stroke .3s' }
    : v === 0
      ? { stroke: 'var(--c-muted)', strokeWidth: 1.8, fill: 'none', transition: 'stroke .3s' }
      : { stroke: 'var(--line-2)', strokeWidth: 1.5, fill: 'none', strokeDasharray: '4 4' };

function Sig({ pts, v }: { pts: [number, number][]; v: number | null }) {
  return <polyline points={pts.map((p) => p.join(',')).join(' ')} style={sigStyle(v)} strokeLinejoin="round" />;
}
function Dot({ x, y, v }: { x: number; y: number; v: number | null }) {
  return <circle cx={x} cy={y} r={3.5} style={{ fill: v === 1 ? 'var(--c-ok)' : v === 0 ? 'var(--c-muted)' : 'var(--line-2)' }} />;
}
function Val({ x, y, text, v, anchor = 'start' }: { x: number; y: number; text: string; v: number | null; anchor?: 'start' | 'middle' | 'end' }) {
  return (
    <text x={x} y={y} textAnchor={anchor} fontSize={14} fontWeight={700} className="mono" style={{ fill: v === 1 ? 'var(--c-ok)' : v === 0 ? 'var(--muted)' : 'var(--muted)' }}>
      {text}
    </text>
  );
}

/** Vẽ cổng; (x, y) là góc trên trái, cao 44. */
function Gate({ kind, x, y, active }: { kind: GateKind; x: number; y: number; active?: boolean }) {
  const st = {
    fill: 'var(--tone-bg)',
    stroke: 'var(--tone)',
    strokeWidth: active ? 3 : 1.8,
    transition: 'stroke-width .3s',
  };
  let body;
  if (kind === 'AND') body = <path d={`M${x},${y} L${x + 30},${y} A22,22 0 0 1 ${x + 30},${y + 44} L${x},${y + 44} Z`} style={st} />;
  else if (kind === 'NOT')
    body = (
      <>
        <path d={`M${x},${y} L${x + 40},${y + 22} L${x},${y + 44} Z`} style={st} />
        <circle cx={x + 45} cy={y + 22} r={5} style={st} />
      </>
    );
  else {
    const ox = kind === 'XOR' ? x + 8 : x;
    body = (
      <>
        {kind === 'XOR' && <path d={`M${x},${y} Q${x + 14},${y + 22} ${x},${y + 44}`} style={{ ...st, fill: 'none' }} />}
        <path d={`M${ox},${y} Q${ox + 35},${y} ${ox + 56},${y + 22} Q${ox + 35},${y + 44} ${ox},${y + 44} Q${ox + 14},${y + 22} ${ox},${y} Z`} style={st} />
      </>
    );
  }
  return (
    <g className="tone-hw">
      {body}
      <text x={x + (kind === 'NOT' ? 15 : kind === 'XOR' ? 32 : 24)} y={y + 27} textAnchor="middle" fontSize={10} fontWeight={700} className="mono" style={{ fill: 'var(--tone)' }}>
        {kind}
      </text>
    </g>
  );
}
/** điểm vào/ra của cổng */
const gin = (kind: GateKind, x: number, y: number, k: 0 | 1): [number, number] =>
  kind === 'NOT' ? [x, y + 22] : [kind === 'AND' ? x : x + 5, y + (k === 0 ? 12 : 32)];
const gout = (kind: GateKind, x: number, y: number): [number, number] =>
  kind === 'NOT' ? [x + 50, y + 22] : [x + (kind === 'AND' ? 52 : kind === 'OR' ? 56 : 64), y + 22];

/* ---------------- Các cảnh ---------------- */

function GateCard({ kind, x, y, a, b, active, shown }: { kind: GateKind; x: number; y: number; a: number; b: number; active: boolean; shown: boolean }) {
  const out = OPS[kind](a, b);
  const gx = x + 110;
  const gy = y + 96;
  const sub = { NOT: 'đảo bit', AND: 'cả hai là 1', OR: 'ít nhất một là 1', XOR: 'hai bit khác nhau' }[kind];
  const rows = kind === 'NOT' ? [[0], [1]] : [[0, 0], [0, 1], [1, 0], [1, 1]];
  const hl = rows.findIndex((r) => (kind === 'NOT' ? r[0] === a : r[0] === a && r[1] === b));
  const va = shown ? a : null;
  const vb = shown ? b : null;
  const vo = shown ? out : null;
  const [ox, oy] = gout(kind, gx, gy);
  return (
    <>
      <Box x={x} y={y} w={450} h={226} title={kind} sub={sub} tone={active ? 'app' : 'muted'} active={active} dim={!shown} />
      {kind === 'NOT' ? (
        <>
          <Sig pts={[[x + 50, gy + 22], gin(kind, gx, gy, 0)]} v={va} />
          <Val x={x + 20} y={gy + 27} text={`A${shown ? `=${a}` : ''}`} v={va} />
        </>
      ) : (
        <>
          <Sig pts={[[x + 50, gy + 12], gin(kind, gx, gy, 0)]} v={va} />
          <Sig pts={[[x + 50, gy + 32], gin(kind, gx, gy, 1)]} v={vb} />
          <Val x={x + 16} y={gy + 10} text={`A${shown ? `=${a}` : ''}`} v={va} />
          <Val x={x + 16} y={gy + 44} text={`B${shown ? `=${b}` : ''}`} v={vb} />
        </>
      )}
      <Gate kind={kind} x={gx} y={gy} active={active} />
      <Sig pts={[[ox, oy], [x + 240, oy]]} v={vo} />
      <Val x={x + 244} y={oy + 5} text={`Q${shown ? `=${out}` : ''}`} v={vo} />
      <Html x={x + 300} y={y + 46} w={136} h={170}>
        <MiniTable
          tone={active ? 'app' : 'muted'}
          head={kind === 'NOT' ? ['A', 'Q'] : ['A', 'B', 'Q']}
          rows={rows.map((r) => [...r, OPS[kind](r[0], r[1] ?? 0)])}
          highlight={shown ? [hl] : []}
        />
      </Html>
    </>
  );
}

function HalfScene({ a, b, step }: { a: number; b: number; step: number }) {
  const on = step >= 1;
  const s = a ^ b;
  const c = a & b;
  const X: [number, number] = [380, 180];
  const N: [number, number] = [380, 330];
  return (
    <>
      <Label x={20} y={32} size={18} weight={700}>
        Half adder: cộng 2 bit
      </Label>
      <Box x={300} y={120} w={220} h={290} title="half adder" tone="hw" dashed />
      <Sig pts={[[110, 192], gin('XOR', ...X, 0)]} v={a} />
      <Sig pts={[[230, 192], [230, 342], gin('AND', ...N, 0)]} v={a} />
      <Dot x={230} y={192} v={a} />
      <Sig pts={[[110, 362], gin('AND', ...N, 1)]} v={b} />
      <Sig pts={[[270, 362], [270, 212], gin('XOR', ...X, 1)]} v={b} />
      <Dot x={270} y={362} v={b} />
      <Val x={60} y={197} text={`A₀=${a}`} v={a} />
      <Val x={60} y={367} text={`B₀=${b}`} v={b} />
      <Gate kind="XOR" x={X[0]} y={X[1]} active={on} />
      <Gate kind="AND" x={N[0]} y={N[1]} active={on} />
      <Sig pts={[gout('XOR', ...X), [600, 202]]} v={on ? s : null} />
      <Sig pts={[gout('AND', ...N), [600, 352]]} v={on ? c : null} />
      <Val x={608} y={207} text={on ? `S = ${s}  (tổng)` : 'S = ?'} v={on ? s : null} />
      <Val x={608} y={357} text={on ? `C = ${c}  (nhớ)` : 'C = ?'} v={on ? c : null} />
      <Html x={700} y={120} w={220} h={170}>
        <MiniTable
          title="Bảng chân trị"
          tone="app"
          head={['A', 'B', 'C', 'S']}
          rows={[
            [0, 0, 0, 0],
            [0, 1, 0, 1],
            [1, 0, 0, 1],
            [1, 1, 1, 0],
          ]}
          highlight={on ? [a * 2 + b] : []}
        />
      </Html>
      {step >= 2 && (
        <g className="tone-danger">
          <rect x={60} y={440} width={840} height={60} rx={10} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeDasharray: '6 4' }} />
          <text x={480} y={476} textAnchor="middle" fontSize={16} style={{ fill: 'var(--tone)' }}>
            Thiếu đầu vào thứ ba: bit nhớ Cin từ cột bên phải → cần full adder
          </text>
        </g>
      )}
    </>
  );
}

function FullScene({ a, b, cin, step, col }: { a: number; b: number; cin: number; step: number; col: number }) {
  const r = fa(a, b, cin);
  const X1: [number, number] = [240, 158];
  const A1: [number, number] = [240, 380];
  const X2: [number, number] = [440, 188];
  const A2: [number, number] = [440, 290];
  const O: [number, number] = [580, 340];
  const v1 = step >= 1;
  const v2 = step >= 2;
  const v3 = step >= 3;
  const rows: number[][] = [];
  for (let i = 0; i < 8; i++) {
    const x = (i >> 2) & 1;
    const y = (i >> 1) & 1;
    const z = i & 1;
    const t = fa(x, y, z);
    rows.push([x, y, z, t.cout, t.s]);
  }
  return (
    <>
      <Label x={20} y={32} size={18} weight={700}>
        Full adder: cộng 3 bit (cột {col})
      </Label>
      <text x={272} y={128} textAnchor="middle" fontSize={13} style={{ fill: 'var(--muted)' }}>
        nửa cộng 1
      </text>
      <text x={472} y={160} textAnchor="middle" fontSize={13} style={{ fill: 'var(--muted)' }}>
        nửa cộng 2
      </text>
      {/* đầu vào */}
      <Sig pts={[[110, 150], [200, 150], [200, 170], gin('XOR', ...X1, 0)]} v={a} />
      <Sig pts={[[200, 170], [200, 392], gin('AND', ...A1, 0)]} v={a} />
      <Dot x={200} y={170} v={a} />
      <Sig pts={[[110, 190], gin('XOR', ...X1, 1)]} v={b} />
      <Sig pts={[[220, 190], [220, 412], gin('AND', ...A1, 1)]} v={b} />
      <Dot x={220} y={190} v={b} />
      <Sig pts={[[110, 322], gin('AND', ...A2, 1)]} v={cin} />
      <Sig pts={[[400, 322], [400, 220], gin('XOR', ...X2, 1)]} v={cin} />
      <Dot x={400} y={322} v={cin} />
      <Val x={40} y={155} text={`a=${a}`} v={a} />
      <Val x={40} y={195} text={`b=${b}`} v={b} />
      <Val x={40} y={327} text={`Cin=${cin}`} v={cin} />
      {/* tầng 1 */}
      <Gate kind="XOR" x={X1[0]} y={X1[1]} active={step === 1} />
      <Gate kind="AND" x={A1[0]} y={A1[1]} active={step === 1} />
      <Sig pts={[gout('XOR', ...X1), [360, 180], [360, 200], gin('XOR', ...X2, 0)]} v={v1 ? r.p : null} />
      <Sig pts={[[360, 200], [360, 302], gin('AND', ...A2, 0)]} v={v1 ? r.p : null} />
      <Dot x={360} y={200} v={v1 ? r.p : null} />
      <Val x={314} y={172} text={`P=${v1 ? r.p : '?'}`} v={v1 ? r.p : null} />
      <Sig pts={[gout('AND', ...A1), [560, 402], [560, 372], gin('OR', ...O, 1)]} v={v1 ? r.g : null} />
      <Val x={300} y={396} text={`G=${v1 ? r.g : '?'}`} v={v1 ? r.g : null} />
      {/* tầng 2 */}
      <Gate kind="XOR" x={X2[0]} y={X2[1]} active={step === 2} />
      <Gate kind="AND" x={A2[0]} y={A2[1]} active={step === 2} />
      <Sig pts={[gout('XOR', ...X2), [660, 210]]} v={v2 ? r.s : null} />
      <Sig pts={[gout('AND', ...A2), [540, 312], [540, 352], gin('OR', ...O, 0)]} v={v2 ? r.pc : null} />
      <Val x={498} y={306} text={`${v2 ? r.pc : '?'}`} v={v2 ? r.pc : null} />
      {/* tầng 3 */}
      <Gate kind="OR" x={O[0]} y={O[1]} active={step === 3} />
      <Sig pts={[gout('OR', ...O), [660, 362]]} v={v3 ? r.cout : null} />
      <Val x={668} y={215} text={v2 ? `S = ${r.s}` : 'S = ?'} v={v2 ? r.s : null} />
      <Val x={668} y={367} text={v3 ? `Cout = ${r.cout}` : 'Cout = ?'} v={v3 ? r.cout : null} />
      <Html x={740} y={60} w={200} h={260}>
        <MiniTable
          title="Bảng chân trị"
          tone="app"
          head={['a', 'b', 'Cin', 'Cout', 'S']}
          rows={rows}
          highlight={v3 ? [a * 4 + b * 2 + cin] : []}
        />
      </Html>
      <text x={40} y={480} fontSize={15} className="mono" style={{ fill: 'var(--text)' }}>
        {a} + {b} + {cin} = {v3 ? `${a + b + cin} = ${r.cout}${r.s}₂` : '…'}
      </text>
      <text x={40} y={506} fontSize={13} style={{ fill: 'var(--muted)' }}>
        S = a ⊕ b ⊕ Cin · Cout = (a·b) + ((a ⊕ b)·Cin)
      </text>
    </>
  );
}

function RippleScene({ A, B, done, crit }: { A: number; B: number; done: number; crit: boolean }) {
  const cols = ripple(A, B);
  const fx = (i: number) => 690 - i * 200;
  const y = 210;
  const sum = A + B;
  const known = (i: number) => i < done;
  return (
    <>
      <Label x={20} y={32} size={18} weight={700}>
        Ripple-carry adder 4 bit
      </Label>
      <text x={940} y={32} textAnchor="end" fontSize={16} className="mono">
        A = {b4(A)} ({A}) · B = {b4(B)} ({B})
      </text>
      {cols.map((c, i) => {
        const x = fx(i);
        const k = known(i);
        const cinKnown = i === 0 || known(i - 1);
        const cur = i === done - 1;
        return (
          <g key={i}>
            <Sig pts={[[x + 45, 110], [x + 45, y]]} v={c.a} />
            <Sig pts={[[x + 105, 110], [x + 105, y]]} v={c.b} />
            <Val x={x + 45} y={100} text={`A${i}=${c.a}`} v={c.a} anchor="middle" />
            <Val x={x + 105} y={100} text={`B${i}=${c.b}`} v={c.b} anchor="middle" />
            <Box
              x={x}
              y={y}
              w={150}
              h={110}
              title={`FA${i}`}
              sub={k ? `${c.a}+${c.b}+${c.cin} = ${c.cout}${c.s}₂` : cinKnown ? 'đang tính…' : 'chờ carry…'}
              tone={crit ? 'danger' : k ? 'ok' : 'muted'}
              active={cur || crit}
            />
            <Sig pts={[[x + 75, y + 110], [x + 75, 380]]} v={k ? c.s : null} />
            <Val x={x + 75} y={402} text={k ? `S${i}=${c.s}` : `S${i}=?`} v={k ? c.s : null} anchor="middle" />
            {/* carry vào */}
            {i === 0 && (
              <>
                <Sig pts={[[900, y + 70], [x + 150, y + 70]]} v={0} />
                <Val x={905} y={y + 75} text="0" v={0} />
              </>
            )}
            <Sig pts={[[x, y + 70], [i === 3 ? 40 : fx(i + 1) + 150, y + 70]]} v={k ? c.cout : null} />
            <Val x={i === 3 ? 40 : x - 25} y={y + 62} text={k ? `c=${c.cout}` : 'c=?'} v={k ? c.cout : null} anchor="middle" />
          </g>
        );
      })}
      <text x={20} y={y + 92} fontSize={13} style={{ fill: 'var(--muted)' }}>
        Cout
      </text>
      <rect x={60} y={430} width={840} height={56} rx={10} className={`tone-${done >= 4 ? 'ok' : 'muted'}`} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeDasharray: done >= 4 ? undefined : '6 4' }} />
      <text x={480} y={465} textAnchor="middle" fontSize={18} fontWeight={700} className="mono">
        {done >= 4
          ? `Cout S3 S2 S1 S0 = ${cols[3].cout} ${b4(sum & 15)} = ${sum}`
          : `S = ${cols
              .map((c, i) => (known(i) ? String(c.s) : '?'))
              .reverse()
              .join('')}`}
      </text>
      {crit && (
        <text x={480} y={516} textAnchor="middle" fontSize={15} className="tone-danger" style={{ fill: 'var(--tone)' }}>
          ← carry phải đi qua cả 4 FA: đường găng (critical path) dài nhất của mạch
        </text>
      )}
    </>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const A = clamp(inputs.a, 11);
  const B = clamp(inputs.b, 6);
  const a0 = A & 1;
  const b0 = B & 1;
  const cols = ripple(A, B);
  const fc = cols[s.fullCol];
  return (
    <Stage label="Cổng logic và mạch cộng">
      {s.scene === 'gates' && (
        <>
          {(['NOT', 'AND', 'OR', 'XOR'] as GateKind[]).map((g, i) => (
            <GateCard
              key={g}
              kind={g}
              x={20 + (i % 2) * 470}
              y={46 + Math.floor(i / 2) * 248}
              a={a0}
              b={b0}
              active={s.card === g}
              shown={s.shown.includes(g)}
            />
          ))}
          <Label x={20} y={30} size={16} weight={700}>
            4 cổng cơ bản · đầu vào A₀ = {a0}, B₀ = {b0}
          </Label>
        </>
      )}
      {s.scene === 'half' && <HalfScene a={a0} b={b0} step={s.half} />}
      {s.scene === 'full' && <FullScene a={fc.a} b={fc.b} cin={fc.cin} step={s.full} col={s.fullCol} />}
      {s.scene === 'ripple' && <RippleScene A={A} B={B} done={s.ripple} crit={s.crit} />}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần cổng logic?</h2>
      <p>
        Mọi phép tính trong CPU (cộng, so sánh, dịch bit, chọn dữ liệu) đều được xây từ vài loại cổng logic. Hiểu cách ghép cổng thành
        mạch cộng giúp bạn thấy vì sao phép cộng số nguyên chỉ tốn 1 chu kỳ, vì sao chia chậm hơn nhiều, và vì sao các phép bit (
        <code>&amp;</code>, <code>|</code>, <code>^</code>, <code>~</code>) trong code rẻ như vậy: chúng ánh xạ thẳng xuống cổng.
      </p>

      <h2>Cách hoạt động</h2>
      <table>
        <thead>
          <tr>
            <th>Cổng</th>
            <th>Ra 1 khi</th>
            <th>Toán tử trong code</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>NOT</td>
            <td>đầu vào là 0</td>
            <td>
              <code>~x</code>, <code>!x</code>
            </td>
          </tr>
          <tr>
            <td>AND</td>
            <td>cả hai là 1</td>
            <td>
              <code>a &amp; b</code>
            </td>
          </tr>
          <tr>
            <td>OR</td>
            <td>ít nhất một là 1</td>
            <td>
              <code>a | b</code>
            </td>
          </tr>
          <tr>
            <td>XOR</td>
            <td>hai đầu vào khác nhau</td>
            <td>
              <code>a ^ b</code>
            </td>
          </tr>
        </tbody>
      </table>
      <ul>
        <li>Half adder: S = a XOR b, C = a AND b.</li>
        <li>Full adder: hai half adder nối tiếp, OR hai bit nhớ lại.</li>
        <li>Ripple-carry: n full adder nối đuôi; đơn giản nhưng độ trễ tăng tuyến tính theo số bit.</li>
        <li>Carry-lookahead / prefix adder: tính nhớ song song theo cây, độ trễ ~log n. CPU 64 bit dùng loại này.</li>
      </ul>
      <p>
        Trong thực tế chip CMOS thường xây từ NAND và NOR (mỗi cái 4 transistor), vì chỉ riêng NAND đã đủ để tạo ra mọi cổng khác.
      </p>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          Nhầm <code>&amp;&amp;</code> (logic, có short-circuit, trả về giá trị) với <code>&amp;</code> (AND từng bit).
        </li>
        <li>
          Nghĩ XOR là "OR loại đặc biệt" ít dùng. XOR là phép cộng không nhớ, có mặt khắp nơi: checksum, RAID 5 parity, mã hoá
          stream cipher, hoán đổi không cần biến tạm.
        </li>
        <li>Nghĩ rằng mạch "tính" tuần tự từng cổng. Thực ra mọi cổng chạy song song liên tục; ta chỉ chờ tín hiệu ổn định.</li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <pre>
        <code>{`# Cờ quyền dạng bit (giống chmod)
READ, WRITE, EXEC = 0b100, 0b010, 0b001
perm = READ | WRITE              # bật cờ
can_exec = (perm & EXEC) != 0    # kiểm tra cờ
perm &= ~WRITE                   # tắt cờ
perm ^= WRITE                    # lật cờ

# Parity kiểu RAID 5: mất 1 khối vẫn khôi phục được
p = d1 ^ d2 ^ d3
d2_lost = p ^ d1 ^ d3`}</code>
      </pre>
      <ul>
        <li>
          Luôn đặt ngoặc khi kiểm tra cờ. Trong C và JavaScript, <code>==</code>/<code>!=</code> ưu tiên <b>cao hơn</b> <code>&amp;</code>,
          nên <code>perm &amp; EXEC != 0</code> thành <code>perm &amp; (EXEC != 0)</code>: sai mà không báo lỗi. Java, C#, TypeScript cùng
          thứ tự đó nhưng báo lỗi kiểu (int &amp; bool); Go, Rust, Python thì <code>&amp;</code> ưu tiên cao hơn.
        </li>
        <li>
          Cột <code>flags</code> dạng bitmask trong DB tiết kiệm chỗ, nhưng <code>WHERE flags &amp; 4 &lt;&gt; 0</code> không dùng được
          B-tree index thường. Cờ hay lọc nên tách thành cột riêng (hoặc dùng partial index).
        </li>
        <li>
          Các cấu trúc dữ liệu backend dựa trên phép bit: Redis bitmap (<code>SETBIT</code>, <code>BITCOUNT</code>, <code>BITOP AND</code>{' '}
          để tìm user hoạt động cả hai ngày), Bloom filter (bật k bit, kiểm tra bằng AND), <code>hash &amp; (n − 1)</code> thay cho{' '}
          <code>hash % n</code> khi n là luỹ thừa của 2 (HashMap của Java làm vậy).
        </li>
      </ul>
      <p>
        Liên quan: <a href="#/lesson/binary-numbers">Số nhị phân</a>, <a href="#/lesson/twos-complement">Bù hai</a> (trừ bằng mạch
        cộng), <a href="#/lesson/instruction-cycle">Chu trình lệnh</a> (ALU trong CPU).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'logic-gates',
  section: 'arch',
  order: 304,
  level: 'Fresher',
  title: 'Cổng logic & mạch cộng',
  short: 'Cổng logic',
  summary: 'AND, OR, XOR, NOT ghép thành mạch cộng nửa và mạch cộng đủ, nền móng của ALU.',
  code: [{ name: F, lang: 'go', source: '', variants: ADDER, caption: 'Mô phỏng cổng và mạch cộng' }],
  inputs: [
    { key: 'a', label: 'A (4 bit: 0–15)', type: 'range', min: 0, max: 15 },
    { key: 'b', label: 'B (4 bit: 0–15)', type: 'range', min: 0, max: 15, hint: 'Thử 15 + 1 để carry chạy hết 4 cột' },
  ],
  defaults: { a: 11, b: 6 },
  build,
  View,
  Explain,
  legend: [
    { tone: 'ok', label: 'Dây mang bit 1' },
    { tone: 'muted', label: 'Dây mang bit 0' },
    { tone: 'hw', label: 'Cổng logic' },
    { tone: 'app', label: 'Đang xét' },
  ],
};

export default lesson;
