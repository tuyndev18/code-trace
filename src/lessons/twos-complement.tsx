import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Label, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

interface WorkLine {
  label: string;
  bits: string;
  note?: string;
  tone?: Tone;
}

interface S {
  /** Chuỗi 8 ký tự theo thứ tự hiển thị (bit 7 → bit 0), '' nếu chưa có. */
  a: string;
  b: string;
  /** Bit tổng theo thứ tự hiển thị, null = chưa tính. */
  sum: (number | null)[];
  /** carry[d] = bit nhớ đi VÀO cột hiển thị d. */
  carry: (number | null)[];
  carryOut: number | null;
  col: number;
  signedW: boolean;
  aVal: string;
  bVal: string;
  sumVal: string;
  workTitle: string;
  work: WorkLine[];
  ovfTitle: string;
  ovf: WorkLine[];
  marks: { a: boolean; b: boolean; sum: boolean };
}

const ADD: CodeFile['variants'] = {
  go: {
    file: 'add.go',
    source: `// add.go: mạch cộng 8 bit, từng bit một
package main

import "fmt"

func negate(x int8) int8 { «negate»
	return ^x + 1 // đảo mọi bit (Go viết ^x) rồi cộng 1 «invert»
}

func add8(a, b int8) (int8, bool) {
	ua, ub := uint8(a), uint8(b) // cùng 8 bit, đọc như số không dấu «widen»
	var sum, carry, cMsb uint8 «widen»
	for i := 0; i < 8; i++ { // cột phải → trái «widen»
		x, y := (ua>>i)&1, (ub>>i)&1 «bit»
		sum |= (x ^ y ^ carry) << i // bit tổng «bit»
		if i == 7 { «bit»
			cMsb = carry // nhớ VÀO bit dấu «bit»
		} «bit»
		carry = (x & y) | (carry & (x ^ y)) // nhớ sang cột sau «bit»
	}
	// carry ra khỏi bit 7 bị bỏ đi (thanh ghi chỉ có 8 bit) «drop»
	overflow := cMsb != carry // tràn: nhớ vào ≠ nhớ ra «ovf»
	return int8(sum), overflow «ret»
}

func main() {
	var a, b int8 = A, B // chọn ở tab Inputs «input»
	s, ovf := add8(a, b)
	fmt.Printf("%d + %d = %d (overflow=%v)\\n", a, b, s, ovf) «print»
	fmt.Println(a + b) // Go: int8 quay vòng im lặng, không báo lỗi «print»
}`,
  },
  node: {
    file: 'add.ts',
    source: `// add.ts: mạch cộng 8 bit, từng bit một
// number của JS là float64: 100 + 50 = 150, không bao giờ "tràn 8 bit".
// Muốn số nguyên cố định phải tự ép: Int8Array, x | 0 (32 bit), BigInt.asIntN(n, x)
const toInt8 = (n: number) => (n << 24) >> 24; // giữ 8 bit thấp, đọc như số có dấu

function negate(x: number): number { «negate»
  return toInt8(~x + 1); // đảo mọi bit rồi cộng 1 «invert»
}

function add8(a: number, b: number): [number, boolean] {
  const ua = a & 0xff, ub = b & 0xff; // cùng 8 bit, đọc như số không dấu «widen»
  let sum = 0, carry = 0, cMsb = 0; «widen»
  for (let i = 0; i < 8; i++) {       // cột phải → trái «widen»
    const x = (ua >> i) & 1, y = (ub >> i) & 1; «bit»
    sum |= (x ^ y ^ carry) << i;         // bit tổng «bit»
    if (i === 7) cMsb = carry;           // nhớ VÀO bit dấu «bit»
    carry = (x & y) | (carry & (x ^ y)); // nhớ sang cột sau «bit»
  }
  // carry ra khỏi bit 7 bị bỏ đi (chỉ giữ 8 bit) «drop»
  const overflow = cMsb !== carry;    // tràn: nhớ vào ≠ nhớ ra «ovf»
  return [toInt8(sum), overflow]; «ret»
}

const a = A, b = B;                   // chọn ở tab Inputs «input»
const [s, ovf] = add8(a, b);
console.log(\`\${a} + \${b} = \${s} (overflow=\${ovf})\`); «print»
console.log(a + b, Int8Array.of(a + b)[0]); // 100 + 50 → 150 và -106 «print»
console.log((2 ** 31 - 1 + 1) | 0);         // |0 ép về int32: -2147483648 «print»`,
  },
  java: {
    file: 'Add8.java',
    source: `// Add8.java: mạch cộng 8 bit, từng bit một
public class Add8 {
  static byte negate(byte x) { «negate»
    return (byte) (~x + 1); // đảo mọi bit rồi cộng 1 (tính ở int, ép về byte) «invert»
  }

  static byte add8(byte a, byte b, boolean[] overflow) {
    int ua = a & 0xFF, ub = b & 0xFF; // byte có dấu → & 0xFF để đọc không dấu «widen»
    int sum = 0, carry = 0, cMsb = 0; «widen»
    for (int i = 0; i < 8; i++) {             // cột phải → trái «widen»
      int x = (ua >> i) & 1, y = (ub >> i) & 1; «bit»
      sum |= (x ^ y ^ carry) << i;            // bit tổng «bit»
      if (i == 7) cMsb = carry;               // nhớ VÀO bit dấu «bit»
      carry = (x & y) | (carry & (x ^ y));    // nhớ sang cột sau «bit»
    }
    // carry ra khỏi bit 7 bị bỏ đi (thanh ghi chỉ có 8 bit) «drop»
    overflow[0] = cMsb != carry;  // tràn: nhớ vào ≠ nhớ ra «ovf»
    return (byte) sum; «ret»
  }

  public static void main(String[] args) {
    byte a = A, b = B;            // chọn ở tab Inputs «input»
    boolean[] ovf = new boolean[1];
    byte s = add8(a, b, ovf);
    System.out.printf("%d + %d = %d (overflow=%b)%n", a, b, s, ovf[0]); «print»
    System.out.println((byte) (a + b)); // byte + byte ra int; ép về byte thì quay vòng im lặng «print»
    // int/long cũng quay vòng im lặng; Math.addExact(x, y) thì ném ArithmeticException
  }
}`,
  },
  csharp: {
    file: 'Add8.cs',
    source: `// Add8.cs: mạch cộng 8 bit, từng bit một
static class Add8
{
    static sbyte Negate(sbyte x) «negate»
        => unchecked((sbyte)(~x + 1)); // đảo mọi bit rồi cộng 1 «invert»

    static sbyte Add(sbyte a, sbyte b, out bool overflow)
    {
        int ua = a & 0xFF, ub = b & 0xFF; // cùng 8 bit, đọc như số không dấu «widen»
        int sum = 0, carry = 0, cMsb = 0; «widen»
        for (int i = 0; i < 8; i++)       // cột phải → trái «widen»
        {
            int x = (ua >> i) & 1, y = (ub >> i) & 1; «bit»
            sum |= (x ^ y ^ carry) << i;          // bit tổng «bit»
            if (i == 7) cMsb = carry;             // nhớ VÀO bit dấu «bit»
            carry = (x & y) | (carry & (x ^ y));  // nhớ sang cột sau «bit»
        }
        // carry ra khỏi bit 7 bị bỏ đi (thanh ghi chỉ có 8 bit) «drop»
        overflow = cMsb != carry;  // tràn: nhớ vào ≠ nhớ ra «ovf»
        return unchecked((sbyte)sum); «ret»
    }

    public static void Main()
    {
        sbyte a = A, b = B;        // chọn ở tab Inputs «input»
        sbyte s = Add(a, b, out bool ovf);
        Console.WriteLine($"{a} + {b} = {s} (overflow={ovf})"); «print»
        Console.WriteLine(unchecked((sbyte)(a + b))); // mặc định: quay vòng im lặng «print»
        Console.WriteLine(checked((sbyte)(a + b)));   // checked: tràn thì ném OverflowException «print»
    }
}`,
  },
  rust: {
    file: 'add8.rs',
    source: `// add8.rs: mạch cộng 8 bit, từng bit một
fn negate(x: i8) -> i8 { «negate»
    (!x).wrapping_add(1) // đảo mọi bit (Rust viết !x) rồi cộng 1 «invert»
}

fn add8(a: i8, b: i8) -> (i8, bool) {
    let (ua, ub) = (a as u8, b as u8); // cùng 8 bit, đọc như số không dấu «widen»
    let (mut sum, mut carry, mut c_msb) = (0u8, 0u8, 0u8); «widen»
    for i in 0..8 {                     // cột phải → trái «widen»
        let (x, y) = ((ua >> i) & 1, (ub >> i) & 1); «bit»
        sum |= (x ^ y ^ carry) << i;         // bit tổng «bit»
        if i == 7 { c_msb = carry; }         // nhớ VÀO bit dấu «bit»
        carry = (x & y) | (carry & (x ^ y)); // nhớ sang cột sau «bit»
    }
    // carry ra khỏi bit 7 bị bỏ đi (thanh ghi chỉ có 8 bit) «drop»
    let overflow = c_msb != carry; // tràn: nhớ vào ≠ nhớ ra «ovf»
    (sum as i8, overflow) «ret»
}

fn main() {
    let (a, b): (i8, i8) = (A, B); // chọn ở tab Inputs «input»
    let (s, ovf) = add8(a, b);
    println!("{a} + {b} = {s} (overflow={ovf})"); «print»
    println!("{:?}", a.overflowing_add(b)); // giống add8: (kết quả quay vòng, cờ tràn) «print»
    // a + b: build debug thì panic "attempt to add with overflow", release thì quay vòng.
    // a.wrapping_add(b) luôn quay vòng; a.checked_add(b) trả None khi tràn
}`,
  },
};

const bits8 = (v: number) => ((v + 256) & 255).toString(2).padStart(8, '0');
const invert = (s: string) =>
  s
    .split('')
    .map((c) => (c === '1' ? '0' : '1'))
    .join('');
const signedOf = (s: string) => {
  const u = parseInt(s, 2);
  return u >= 128 ? u - 256 : u;
};
const WEIGHTS_U = [128, 64, 32, 16, 8, 4, 2, 1];
const WEIGHTS_S = [-128, 64, 32, 16, 8, 4, 2, 1];
const clamp = (v: number) => Math.max(-128, Math.min(127, Math.round(v)));

function build(inputs: Record<string, unknown>) {
  const A = clamp(Number(inputs.a ?? 13));
  const B = clamp(Number(inputs.b ?? -5));
  const r = recorder<S>({
    a: '',
    b: '',
    sum: Array(8).fill(null),
    carry: Array(8).fill(null),
    carryOut: null,
    col: -1,
    signedW: false,
    aVal: '',
    bVal: '',
    sumVal: '',
    workTitle: 'Nháp',
    work: [],
    ovfTitle: 'Phát hiện overflow',
    ovf: [],
    marks: { a: false, b: false, sum: false },
  });
  const s = r.state;

  /* ---------- Mở đầu ---------- */
  r.step(
    {
      title: '8 bit chỉ có 256 mẫu',
      note: (
        <>
          <p>
            Thanh ghi 8 bit có đúng 2⁸ = 256 mẫu bit. Nếu coi tất cả là số <b>không dấu</b> (unsigned), ta có 0…255. Nhưng chương
            trình cần cả số âm: nhiệt độ, chênh lệch, số dư tài khoản.
          </p>
          <p>
            Câu hỏi: chia 256 mẫu đó cho số âm và số dương thế nào, sao cho mạch cộng trong CPU <b>vẫn dùng y nguyên</b>?
          </p>
        </>
      ),
      log: log.app(`a = ${A}, b = ${B} (int8)`),
    },
    () => {
      s.workTitle = 'Không dấu (unsigned)';
      s.work = [
        { label: 'nhỏ nhất', bits: '00000000', note: '= 0' },
        { label: 'lớn nhất', bits: '11111111', note: '= 255' },
      ];
    },
  );

  r.step(
    {
      title: 'Cách ngây thơ: dành 1 bit làm dấu',
      note: (
        <>
          <p>
            Ý tưởng đầu tiên: bit trái nhất là dấu (0 = dương, 1 = âm), 7 bit còn lại là độ lớn. Gọi là <b>sign-magnitude</b>.
          </p>
          <p>
            Vấn đề: có hai số 0 (<code>00000000</code> và <code>10000000</code>), và cộng bằng mạch thường thì sai: +5 + (−5) ra{' '}
            <code>10001010</code> = −10. CPU sẽ cần mạch riêng cho số âm. Không ổn.
          </p>
        </>
      ),
      log: log.warn('sign-magnitude: 5 + (-5) = -10 ✗'),
    },
    () => {
      s.workTitle = 'Sign-magnitude (không dùng)';
      s.work = [
        { label: '+5', bits: '00000101' },
        { label: '−5', bits: '10000101', note: 'bit dấu = 1' },
        { label: 'cộng thường', bits: '10001010', note: '= −10 ✗', tone: 'danger' },
      ];
    },
  );

  r.step(
    {
      title: 'Bù hai: bit cao nhất mang giá trị −128',
      note: (
        <>
          <p>
            Bù hai (two's complement) chỉ đổi <b>một</b> chỗ: bit 7 không còn là +128 mà là <b>−128</b>. Các bit khác giữ nguyên
            giá trị dương. Vậy <code>10000000</code> = −128, <code>11111111</code> = −128 + 127 = −1.
          </p>
          <p>
            Phạm vi thành <b>−128 … 127</b>. Bit trái nhất vẫn cho biết dấu (1 là âm), chỉ có một số 0, và quan trọng nhất: mạch
            cộng không cần biết số có dấu hay không.
          </p>
        </>
      ),
      log: log.os('int8: bit7 = -128, phạm vi -128..127'),
    },
    () => {
      s.signedW = true;
      s.workTitle = 'Bù hai: trọng số −128, 64, …, 1';
      s.work = [
        { label: 'lớn nhất', bits: '01111111', note: '= 127' },
        { label: '−1', bits: '11111111', note: '= −128 + 127' },
        { label: 'nhỏ nhất', bits: '10000000', note: '= −128' },
      ];
    },
  );

  /* ---------- Mã hoá a và b ---------- */
  const encode = (name: 'a' | 'b', v: number) => {
    const full = bits8(v);
    if (v >= 0) {
      r.step(
        {
          title: `${name} = ${v} ≥ 0: viết nhị phân bình thường`,
          note: (
            <p>
              Số không âm thì bù hai giống hệt nhị phân thường: {v} = <code>{full}</code>. Bit dấu là 0. (Cách đổi xem bài{' '}
              <a href="#/lesson/binary-numbers">Số nhị phân</a>.)
            </p>
          ),
          code: 'add:@input',
          log: log.app(`${name} = ${v} = ${full}`),
        },
        () => {
          s[name] = full;
          if (name === 'a') s.aVal = String(v);
          else s.bVal = String(v);
          s.marks[name] = true;
          s.workTitle = `Mã hoá ${name} = ${v}`;
          s.work = [{ label: `${name} = ${v}`, bits: full, note: 'bit dấu 0', tone: 'ok' }];
        },
      );
      return;
    }
    const mag = Math.abs(v);
    const magBits = mag === 128 ? '10000000' : bits8(mag);
    const inv = invert(magBits);
    r.step(
      {
        title: `${name} = ${v}: bắt đầu từ |${name}| = ${mag}`,
        note: (
          <p>
            Để có −{mag}, viết {mag} dưới dạng nhị phân trước: <code>{magBits}</code>.
            {mag === 128 ? ' (128 không vừa trong int8 có dấu, nhưng mẫu bit vẫn viết được.)' : ''}
          </p>
        ),
        code: 'add:@negate',
        log: log.app(`|${name}| = ${mag} = ${magBits}`),
      },
      () => {
        s.workTitle = `Đổi dấu: ${mag} → ${v}`;
        s.work = [{ label: `${mag}`, bits: magBits }];
      },
    );
    r.step(
      {
        title: 'Bước 1: đảo mọi bit',
        note: (
          <>
            <p>
              Đổi 0 thành 1 và 1 thành 0: <code>{inv}</code>. Thao tác này gọi là bù một (<code>~x</code> trong C, JS, Java, C#; <code>^x</code> trong Go; <code>!x</code> trong Rust).
            </p>
            <p className="muted">
              Vì sao? x + ~x luôn là <code>11111111</code>, mà trong bù hai <code>11111111</code> = −1. Vậy ~x = −1 − x.
            </p>
          </>
        ),
        code: 'add:@invert',
        log: log.app(`~${magBits} = ${inv}`),
      },
      () => {
        s.work.push({ label: 'đảo bit', bits: inv, note: `= ${signedOf(inv)}` });
      },
    );
    r.step(
      {
        title: `Bước 2: cộng 1 → ${full}`,
        note: (
          <>
            <p>
              ~x = −1 − x, nên ~x + 1 = <b>−x</b>. Kết quả <code>{full}</code> chính là {v}. Kiểm tra bằng trọng số: −128 +{' '}
              {v + 128} = {v}.
            </p>
            {mag === 128 && <p>Riêng −128: đảo rồi cộng 1 lại ra chính nó, vì +128 không tồn tại trong 8 bit có dấu.</p>}
          </>
        ),
        code: 'add:@invert',
        log: log.ok(`${name} = ${v} = ${full}`),
      },
      () => {
        s.work.push({ label: '+1', bits: full, note: `= ${v}`, tone: 'ok' });
        s[name] = full;
        if (name === 'a') s.aVal = String(v);
        else s.bVal = String(v);
        s.marks[name] = true;
      },
    );
  };
  encode('a', A);
  encode('b', B);

  /* ---------- Cộng ---------- */
  const aBits = bits8(A);
  const bBits = bits8(B);
  r.step(
    {
      title: 'Cộng bằng đúng mạch cộng không dấu',
      note: (
        <>
          <p>
            Giờ cộng {A} + ({B}). CPU <b>không</b> có mạch riêng cho số âm: nó cộng hai mẫu bit như hai số không dấu, từng cột từ
            phải sang trái, mang theo bit nhớ (carry). Mạch đó xem ở bài <a href="#/lesson/logic-gates">Cổng logic</a>.
          </p>
          <p>Bit nhớ vào cột đầu tiên là 0.</p>
        </>
      ),
      code: 'add:@widen',
      log: log.app(`add8(${aBits}, ${bBits})`),
    },
    () => {
      s.carry[7] = 0;
      s.col = 7;
      s.workTitle = 'Cộng cột: a + b + nhớ';
      s.work = [];
    },
  );

  let carry = 0;
  let cMsb = 0;
  for (let i = 0; i < 8; i++) {
    const d = 7 - i;
    const x = Number(aBits[d]);
    const y = Number(bBits[d]);
    const cin = carry;
    const tot = x + y + cin;
    const bit = tot & 1;
    const cout = tot >> 1;
    if (i === 7) cMsb = cin;
    carry = cout;
    const w = i === 7 ? '−128 (bit dấu)' : String(2 ** i);
    r.step(
      {
        title: `Cột ${i} (${w}): ${x} + ${y} + ${cin} = ${tot}`,
        note: (
          <p>
            {x} + {y} + nhớ {cin} = <b>{tot}</b> = <code>{tot.toString(2).padStart(2, '0')}</code>₂: ghi <b>{bit}</b>, nhớ{' '}
            <b>{cout}</b> sang {i === 7 ? 'bên ngoài thanh ghi' : `cột ${i + 1}`}.
            {i === 7 ? ' Đây là cột bit dấu, nhưng mạch cộng xử lý nó y như mọi cột khác.' : ''}
          </p>
        ),
        code: 'add:@bit',
        log: log.app(`bit${i}: ${x}+${y}+${cin} → ${bit}, carry ${cout}`),
      },
      () => {
        s.col = d;
        s.sum[d] = bit;
        if (d > 0) s.carry[d - 1] = cout;
        else s.carryOut = cout;
        s.work = [
          { label: `cột ${i}`, bits: `${x} + ${y} + ${cin}`, note: `= ${tot}` },
          { label: 'ghi / nhớ', bits: `${bit} / ${cout}`, tone: 'ok' },
        ];
      },
    );
  }

  const sumBits = bits8(A + B);
  const res = signedOf(sumBits);
  const trueSum = A + B;
  const overflow = cMsb !== carry;

  r.step(
    {
      title: carry ? 'Bit nhớ thứ 9 bị bỏ đi' : 'Không có bit nhớ ra ngoài',
      note: carry ? (
        <p>
          Cột 7 sinh ra bit nhớ 1, nhưng thanh ghi chỉ có 8 ô nên bit này <b>rơi mất</b>. Với số có dấu, đó <i>không</i> phải lỗi:
          việc bỏ bit này chính là phép cộng modulo 256, và bù hai được thiết kế để kết quả vẫn đúng.
        </p>
      ) : (
        <p>Cột 7 không sinh bit nhớ. Kết quả 8 bit nằm trọn trong thanh ghi.</p>
      ),
      code: 'add:@drop',
      log: carry ? log.os('carry out = 1 → bỏ') : log.os('carry out = 0'),
    },
    () => {
      s.col = -1;
      s.work = [
        { label: 'a', bits: aBits },
        { label: 'b', bits: bBits },
        { label: 'a + b', bits: sumBits, note: carry ? 'nhớ 1 bị bỏ' : '', tone: 'ok' },
      ];
    },
  );

  r.step(
    {
      title: `Đọc kết quả theo bù hai: ${sumBits} = ${res}`,
      note: (
        <>
          <p>
            Dùng trọng số có dấu: {sumBits[0] === '1' ? `−128 + ${res + 128}` : `0 + ${res}`} = <b>{res}</b>.
            {overflow ? '' : ` Đúng bằng ${A} + (${B}) = ${trueSum}.`}
          </p>
          {!overflow && (A < 0 || B < 0) && (
            <p>
              Ta vừa cộng một số âm mà không cần mạch trừ. Phép trừ <code>a − b</code> trong CPU cũng làm đúng như vậy: a + (~b + 1).
            </p>
          )}
          {overflow && <p>Nhưng {A} + ({B}) phải bằng {trueSum}, không phải {res}. Có gì đó sai…</p>}
        </>
      ),
      code: 'add:@ret',
      log: overflow ? log.warn(`kết quả = ${res}, đúng ra = ${trueSum}`) : log.ok(`${A} + (${B}) = ${res}`),
    },
    () => {
      s.sumVal = String(res);
      s.marks.sum = true;
    },
  );

  r.step(
    {
      title: overflow ? 'Overflow! Kết quả vượt phạm vi −128…127' : 'Kiểm tra overflow: không tràn',
      note: overflow ? (
        <>
          <p>
            {trueSum} nằm ngoài phạm vi int8 nên 8 bit không chứa nổi. Kết quả "quay vòng" sang phía bên kia. Đó là{' '}
            <b>tràn số có dấu</b>.
          </p>
          <p>
            CPU phát hiện bằng một phép so sánh rẻ: bit nhớ <b>vào</b> bit dấu ({cMsb}) khác bit nhớ <b>ra</b> ({carry}). Cách nhìn
            khác: cộng hai số cùng dấu mà ra kết quả khác dấu. CPU bật cờ <code>OF</code> (overflow flag) để chương trình biết.
          </p>
          <p>
            Nhưng phần lớn ngôn ngữ <b>không</b> nhìn cờ này: Go, Java, C# quay vòng im lặng; Rust bản release cũng vậy (bản debug thì panic); C coi là undefined behavior. Bộ đếm, số dư
            hay ID có thể âm mà không ai báo lỗi.
          </p>
        </>
      ) : (
        <>
          <p>
            Nhớ vào bit dấu = {cMsb}, nhớ ra = {carry}: bằng nhau nên <b>không tràn</b>.
            {A >= 0 !== B >= 0 ? ' Thực ra cộng hai số khác dấu thì không bao giờ tràn: kết quả luôn nằm giữa hai số.' : ''}
          </p>
          <p>
            Thử a = 100, b = 50 trong tab <b>Inputs</b>: 150 vượt 127 nên sẽ tràn thành −106.
          </p>
        </>
      ),
      code: 'add:@ovf',
      log: overflow ? log.warn(`OVERFLOW: nhớ vào ${cMsb} ≠ nhớ ra ${carry}`) : log.ok(`không tràn (nhớ vào ${cMsb} = nhớ ra ${carry})`),
    },
    () => {
      s.ovfTitle = overflow ? 'Phát hiện overflow: TRÀN' : 'Phát hiện overflow: không tràn';
      s.ovf = [
        { label: 'nhớ vào bit 7', bits: String(cMsb) },
        { label: 'nhớ ra bit 7', bits: String(carry) },
        {
          label: 'vào ≠ ra ?',
          bits: overflow ? 'có' : 'không',
          note: overflow ? `${trueSum} ∉ [−128, 127]` : 'kết quả đúng',
          tone: overflow ? 'danger' : 'ok',
        },
      ];
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Bù hai: bit cao nhất mang trọng số âm. Đổi dấu = <b>đảo bit + 1</b>. Cộng/trừ dùng chung một mạch cộng, bit nhớ ra ngoài bị
            bỏ. Tràn số có dấu xảy ra khi nhớ vào bit dấu khác nhớ ra.
          </p>
          <p>
            Thử trong <b>Inputs</b>: a = 100, b = 50 (tràn dương); a = −100, b = −50 (tràn âm); a = −128, b = −1. Bài tiếp theo:{' '}
            <a href="#/lesson/ieee754">số thực IEEE 754</a>.
          </p>
        </>
      ),
      code: 'add:@print',
      log: log.ok(`${A} + (${B}) → ${res}${overflow ? ' (overflow)' : ''}`),
    },
    () => {
      s.work = [
        { label: 'a', bits: aBits, note: `= ${A}` },
        { label: 'b', bits: bBits, note: `= ${B}` },
        { label: 'a + b', bits: sumBits, note: `= ${res}`, tone: overflow ? 'danger' : 'ok' },
      ];
      s.workTitle = 'Kết quả';
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const GX = 262;
const CW = 58;
const CG = 6;
const cx = (d: number) => GX + d * (CW + CG);
const ROW_A = 116;
const ROW_B = 170;
const ROW_S = 236;
const ROW_H = 44;
const NL_X0 = 60;
const NL_X1 = 900;
const nlx = (v: number) => NL_X0 + ((v + 128) / 255) * (NL_X1 - NL_X0);

function BitRow({ y, bits, col, tone }: { y: number; bits: (number | null)[]; col: number; tone: Tone }) {
  return (
    <>
      {bits.map((b, d) => (
        <g key={d} className={`tone-${b === 1 ? tone : 'muted'}`}>
          <rect
            x={cx(d)}
            y={y}
            width={CW}
            height={ROW_H}
            rx={7}
            style={{
              fill: b === 1 ? 'var(--tone-bg)' : 'transparent',
              stroke: col === d ? 'var(--c-kernel)' : 'var(--tone)',
              strokeWidth: col === d ? 3 : 1.4,
              strokeDasharray: b === null ? '4 4' : undefined,
              transition: 'all .3s',
            }}
          />
          <text x={cx(d) + CW / 2} y={y + 30} textAnchor="middle" fontSize={22} fontWeight={700} className="mono" style={{ fill: b === 1 ? 'var(--tone)' : 'var(--text)' }}>
            {b === null ? '' : b}
          </text>
        </g>
      ))}
    </>
  );
}

function Panel({ x, title, lines, tone }: { x: number; title: string; lines: WorkLine[]; tone: Tone }) {
  return (
    <>
      <Box x={x} y={296} w={450} h={142} title={title} tone={tone} />
      {lines.length === 0 && (
        <text x={x + 225} y={380} textAnchor="middle" fontSize={14} style={{ fill: 'var(--muted)' }}>
          (chưa có gì)
        </text>
      )}
      {lines.map((l, i) => {
        const y = 352 + i * 26;
        const t = l.tone;
        return (
          <g key={i}>
            <text x={x + 16} y={y} fontSize={14} style={{ fill: 'var(--muted)' }}>
              {l.label}
            </text>
            <text x={x + 150} y={y} fontSize={16} fontWeight={700} className={`mono ${t ? `tone-${t}` : ''}`} style={{ fill: t ? 'var(--tone)' : 'var(--text)' }}>
              {l.bits}
            </text>
            {l.note && (
              <text x={x + 260} y={y} fontSize={14} className={t ? `tone-${t}` : ''} style={{ fill: t ? 'var(--tone)' : 'var(--text)' }}>
                {l.note}
              </text>
            )}
          </g>
        );
      })}
    </>
  );
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const toArr = (str: string) => (str ? str.split('').map(Number) : Array(8).fill(null));
  const weights = s.signedW ? WEIGHTS_S : WEIGHTS_U;
  const aV = s.aVal === '' ? null : Number(s.aVal);
  const bV = s.bVal === '' ? null : Number(s.bVal);
  const trueSum = aV !== null && bV !== null ? aV + bV : null;
  const sV = s.sumVal === '' ? null : Number(s.sumVal);

  const rowLabel = (y: number, text: string, val: string, sub?: string) => (
    <>
      <text x={244} y={y + 29} textAnchor="end" fontSize={19} fontWeight={700}>
        {text}
      </text>
      {val !== '' && (
        <>
          <text x={800} y={y + 24} fontSize={20} fontWeight={700} className="mono">
            = {val}
          </text>
          {sub && (
            <text x={800} y={y + 40} fontSize={12} className="mono" style={{ fill: 'var(--muted)' }}>
              {sub}
            </text>
          )}
        </>
      )}
    </>
  );

  return (
    <Stage label="Cộng hai số bù hai 8 bit">
      <Label x={20} y={30} size={18} weight={700}>
        int8: 8 bit có dấu
      </Label>

      {/* trọng số */}
      <text x={800} y={70} fontSize={13} style={{ fill: 'var(--muted)' }}>
        ← trọng số
      </text>
      {weights.map((w, d) => (
        <text
          key={d}
          x={cx(d) + CW / 2}
          y={70}
          textAnchor="middle"
          fontSize={14}
          fontWeight={w < 0 ? 700 : 500}
          className={`mono ${w < 0 ? 'tone-danger' : ''}`}
          style={{ fill: w < 0 ? 'var(--tone)' : 'var(--text)' }}
        >
          {w}
        </text>
      ))}

      {/* carry */}
      <text x={800} y={99} fontSize={13} style={{ fill: 'var(--muted)' }}>
        ← bit nhớ (carry)
      </text>
      {s.carry.map((c, d) =>
        c === null ? null : (
          <g key={d} className={`tone-${c ? 'kernel' : 'muted'}`}>
            <circle cx={cx(d) + CW / 2} cy={94} r={10} style={{ fill: c ? 'var(--tone-bg)' : 'transparent', stroke: 'var(--tone)' }} />
            <text x={cx(d) + CW / 2} y={98.5} textAnchor="middle" fontSize={12} fontWeight={700} className="mono">
              {c}
            </text>
          </g>
        ),
      )}
      {s.carryOut !== null && (
        <g className={`tone-${s.carryOut ? 'danger' : 'muted'}`}>
          <circle cx={cx(0) - 26} cy={94} r={10} style={{ fill: s.carryOut ? 'var(--tone-bg)' : 'transparent', stroke: 'var(--tone)', strokeDasharray: '3 3' }} />
          <text x={cx(0) - 26} y={98.5} textAnchor="middle" fontSize={12} fontWeight={700} className="mono">
            {s.carryOut}
          </text>
          <text x={cx(0) - 42} y={98} textAnchor="end" fontSize={12} style={{ fill: 'var(--tone)' }}>
            {s.carryOut ? 'rơi ra ngoài' : 'nhớ ra'}
          </text>
        </g>
      )}

      {rowLabel(ROW_A, 'a', s.aVal)}
      <BitRow y={ROW_A} bits={toArr(s.a)} col={s.col} tone="app" />
      {rowLabel(ROW_B, 'b', s.bVal, s.b && s.b[0] === '1' ? `(unsigned: ${parseInt(s.b, 2)})` : undefined)}
      <BitRow y={ROW_B} bits={toArr(s.b)} col={s.col} tone="dns" />
      <line x1={cx(0) - 30} x2={cx(7) + CW + 8} y1={226} y2={226} style={{ stroke: 'var(--text)', strokeWidth: 1.6 }} />
      <text x={cx(0) - 40} y={222} fontSize={20} fontWeight={700}>
        +
      </text>
      {rowLabel(ROW_S, 'a + b', s.sumVal)}
      <BitRow y={ROW_S} bits={s.sum} col={s.col} tone="ok" />

      <Panel x={20} title={s.workTitle} lines={s.work} tone="app" />
      <Panel x={490} title={s.ovfTitle} lines={s.ovf} tone={s.ovf.length && s.ovf[2]?.tone === 'danger' ? 'danger' : 'kernel'} />

      {/* trục số */}
      <line x1={NL_X0} x2={NL_X1} y1={500} y2={500} style={{ stroke: 'var(--line-2)', strokeWidth: 2 }} />
      {[-128, -64, 0, 64, 127].map((v) => (
        <g key={v}>
          <line x1={nlx(v)} x2={nlx(v)} y1={494} y2={506} style={{ stroke: 'var(--line-2)', strokeWidth: 1.5 }} />
          <text x={nlx(v)} y={524} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
            {v}
          </text>
        </g>
      ))}
      <text x={NL_X1 + 8} y={504} fontSize={12} style={{ fill: 'var(--muted)' }}>
        int8
      </text>
      {s.marks.a && aV !== null && <Marker x={nlx(aV)} y={484} text={`a=${aV}`} tone="app" />}
      {s.marks.b && bV !== null && <Marker x={nlx(bV)} y={470} text={`b=${bV}`} tone="dns" />}
      {s.marks.sum && sV !== null && <Marker x={nlx(sV)} y={456} text={`a+b=${sV}`} tone={sV !== trueSum ? 'danger' : 'ok'} />}
      {s.marks.sum && trueSum !== null && sV !== trueSum && (
        <text x={trueSum > 127 ? NL_X1 : NL_X0} y={456} textAnchor={trueSum > 127 ? 'end' : 'start'} fontSize={12} className="tone-danger" style={{ fill: 'var(--tone)' }}>
          {trueSum > 127 ? `đúng ra ${trueSum} →` : `← đúng ra ${trueSum}`}
        </text>
      )}
    </Stage>
  );
}

function Marker({ x, y, text, tone }: { x: number; y: number; text: string; tone: Tone }) {
  return (
    <g className={`tone-${tone}`}>
      <line x1={x} x2={x} y1={y + 2} y2={500} style={{ stroke: 'var(--tone)', strokeWidth: 1.5, strokeDasharray: '3 2' }} />
      <circle cx={x} cy={500} r={5} style={{ fill: 'var(--tone)' }} />
      <text x={x} y={y} textAnchor="middle" fontSize={12} fontWeight={700} className="mono" style={{ fill: 'var(--tone)' }}>
        {text}
      </text>
    </g>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần bù hai?</h2>
      <p>
        Phần cứng chỉ lưu mẫu bit. Muốn có số âm, ta phải quy ước mẫu nào là âm. Bù hai là quy ước được mọi CPU hiện đại chọn vì
        phép cộng, trừ, nhân (phần thấp) dùng <b>chung mạch</b> với số không dấu, chỉ có một số 0, và kiểm tra dấu chỉ cần nhìn
        bit cao nhất.
      </p>

      <h2>Cách hoạt động</h2>
      <ul>
        <li>
          Với <i>n</i> bit, bit cao nhất có trọng số <b>−2<sup>n−1</sup></b>, các bit còn lại dương như thường. 8 bit: −128 … 127.
        </li>
        <li>
          Đổi dấu: <code>−x = ~x + 1</code> (đảo bit rồi cộng 1). Lý do: x + ~x = 111…1 = −1.
        </li>
        <li>Cộng: cộng như số không dấu, bỏ bit nhớ ra khỏi bit cao nhất (tức là cộng modulo 2ⁿ).</li>
        <li>
          Trừ: <code>a − b = a + (~b + 1)</code>. ALU chỉ cần đảo b và đặt bit nhớ vào ban đầu = 1.
        </li>
        <li>
          Tràn có dấu: nhớ <b>vào</b> bit dấu ≠ nhớ <b>ra</b>. Tương đương: hai số cùng dấu cộng ra số khác dấu.
        </li>
      </ul>

      <h2>Bảng so sánh (8 bit)</h2>
      <table>
        <thead>
          <tr>
            <th>Mẫu bit</th>
            <th>Không dấu</th>
            <th>Sign-magnitude</th>
            <th>Bù hai</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>0000 0000</td>
            <td>0</td>
            <td>+0</td>
            <td>0</td>
          </tr>
          <tr>
            <td>0111 1111</td>
            <td>127</td>
            <td>127</td>
            <td>127</td>
          </tr>
          <tr>
            <td>1000 0000</td>
            <td>128</td>
            <td>−0</td>
            <td>−128</td>
          </tr>
          <tr>
            <td>1111 1011</td>
            <td>251</td>
            <td>−123</td>
            <td>−5</td>
          </tr>
          <tr>
            <td>1111 1111</td>
            <td>255</td>
            <td>−127</td>
            <td>−1</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          Nghĩ rằng "bit nhớ ra = tràn". Với số có dấu, nhớ ra là bình thường (ví dụ 13 + (−5)). Bit nhớ ra chỉ báo tràn cho số{' '}
          <b>không dấu</b> (cờ <code>CF</code>); số có dấu xem cờ <code>OF</code>.
        </li>
        <li>
          <code>abs(INT_MIN)</code> vẫn âm: −128 không có số dương tương ứng trong 8 bit. Trong C đây là undefined behavior.
        </li>
        <li>
          Trộn signed và unsigned: trong C, <code>-1 &lt; 1u</code> là <b>false</b> vì −1 bị đổi thành 4294967295.
        </li>
        <li>
          Tràn số nguyên trong backend: ID kiểu <code>INT</code> 32 bit hết chỗ ở 2 147 483 647, bộ đếm âm bất ngờ. Dùng{' '}
          <code>BIGINT</code> cho khoá chính tăng dần.
        </li>
        <li>
          Tính trung điểm <code>(lo + hi) / 2</code> trong binary search: với mảng rất lớn, <code>lo + hi</code> tràn int32 thành số âm
          (lỗi từng nằm nhiều năm trong thư viện Java). Viết <code>lo + (hi - lo) / 2</code>.
        </li>
        <li>
          Java <code>byte</code> là số có dấu: <code>(byte) 0xFF == -1</code>. Đọc byte từ socket/file mà quên <code>b &amp; 0xFF</code>{' '}
          thì 200 thành −56.
        </li>
      </ul>

      <h2>Mỗi ngôn ngữ xử lý tràn khác nhau</h2>
      <table>
        <thead>
          <tr>
            <th>Ngôn ngữ / hệ thống</th>
            <th>Khi cộng tràn số nguyên có dấu</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>C / C++</td>
            <td>Undefined behavior: compiler được phép giả định không bao giờ tràn và tối ưu bỏ luôn câu kiểm tra của bạn.</td>
          </tr>
          <tr>
            <td>Java, Go, C#</td>
            <td>
              Quay vòng im lặng (bù hai). Muốn báo lỗi: <code>Math.addExact</code> (Java), <code>checked</code> (C#).
            </td>
          </tr>
          <tr>
            <td>Rust</td>
            <td>
              Bản debug: panic. Bản release: quay vòng. Dùng <code>checked_add</code> / <code>saturating_add</code> khi cần rõ ràng.
            </td>
          </tr>
          <tr>
            <td>JavaScript</td>
            <td>
              <code>number</code> là float64, không tràn kiểu này; nhưng phép bit ép về int32: <code>(2**31) | 0</code> = −2147483648.
              Số nguyên lớn dùng <code>BigInt</code>.
            </td>
          </tr>
          <tr>
            <td>Python</td>
            <td>int không giới hạn độ dài, không tràn (nhưng NumPy int32/int64 vẫn quay vòng).</td>
          </tr>
          <tr>
            <td>PostgreSQL</td>
            <td>
              Báo lỗi <code>integer out of range</code>; sequence của cột <code>serial</code> hết số thì mọi INSERT đều lỗi.
            </td>
          </tr>
        </tbody>
      </table>
      <p>
        Bài học production: theo dõi sequence sắp cạn trước khi nó thành sự cố. Đổi <code>INT</code> sang <code>BIGINT</code> trên bảng
        lớn phải ghi lại cả bảng và khoá bảng lâu, nên chọn <code>BIGINT</code> ngay từ đầu cho khoá chính và bộ đếm.
      </p>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Python: xem mẫu bit 8 bit của số âm
python3 -c "print(format(-5 & 0xFF, '08b'))"      # 11111011

# JS: >>> 0 ép về unsigned 32 bit; | 0 ép về int32 có dấu
node -e "console.log((-5 >>> 0).toString(2), (2**31) | 0)"

# C: tràn int có dấu là UB; -fsanitize=undefined báo lúc chạy
echo 'int main(void){volatile int x = 2147483647; return x + 1;}' > ovf.c
gcc -fsanitize=undefined ovf.c && ./a.out   # runtime error: signed integer overflow

-- PostgreSQL: xem sequence đã dùng tới đâu
SELECT last_value FROM orders_id_seq;
SELECT 2147483647::int + 1;                  -- ERROR: integer out of range`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/binary-numbers">Số nhị phân</a>, <a href="#/lesson/logic-gates">Cổng logic & mạch cộng</a>,{' '}
        <a href="#/lesson/instruction-cycle">Chu trình lệnh</a> (ALU và cờ trạng thái).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'twos-complement',
  section: 'arch',
  order: 302,
  level: 'Fresher',
  title: 'Số âm: bù hai (two’s complement)',
  short: 'Bù hai',
  summary: 'Biểu diễn số âm sao cho phép cộng vẫn dùng chung mạch. Xem tràn số (overflow) xảy ra thế nào.',
  code: [{ name: 'add', lang: 'go', source: '', variants: ADD, caption: 'Mạch cộng 8 bit, từng bit một' }],
  inputs: [
    { key: 'a', label: 'a (−128 … 127)', type: 'range', min: -128, max: 127 },
    { key: 'b', label: 'b (−128 … 127)', type: 'range', min: -128, max: 127, hint: 'Thử a=100, b=50 để thấy overflow' },
  ],
  defaults: { a: 13, b: -5 },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'a' },
    { tone: 'dns', label: 'b' },
    { tone: 'ok', label: 'Kết quả' },
    { tone: 'kernel', label: 'Cột đang cộng / bit nhớ' },
    { tone: 'danger', label: 'Bit dấu (−128) / tràn' },
  ],
};

export default lesson;
