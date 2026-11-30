import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Label, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

interface Line {
  text: string;
  tone?: Tone;
  big?: boolean;
}

interface S {
  n: number;
  /** Các dòng chia cho 2 đã làm. */
  div: { n: number; q: number; r: number }[];
  divHl: number;
  /** 8 bit, chỉ số 0 = bit cao nhất (2^7). null = chưa biết. */
  bits: (number | null)[];
  bitHl: number[];
  showPlaces: boolean;
  readArrow: boolean;
  calc: Line[];
  /** 0: chưa chia nibble, 1: đã tô nibble cao, 2: cả hai */
  nib: number;
  hexHl: number[];
}

const PLACES = [128, 64, 32, 16, 8, 4, 2, 1];
const SUP = ['⁷', '⁶', '⁵', '⁴', '³', '²', '¹', '⁰'];
const HEX = '0123456789ABCDEF';

const BINARY: CodeFile['variants'] = {
  go: {
    file: 'binary.go',
    source: `// binary.go: ba hàm đổi cơ số viết tay
package main

import (
	"fmt"
	"os"
	"slices"
	"strconv"
	"strings"
)

// Thập phân → nhị phân: chia liên tiếp cho 2
func toBinary(n int) string {
	bits := []byte{}
	for n > 0 { «loop»
		bits = append(bits, byte('0'+n%2)) // phần dư = bit thấp nhất «divmod»
		n /= 2                             // lấy thương chia tiếp «divmod»
	}
	// phần dư đọc từ dưới lên, đệm 0 cho đủ 8 bit
	slices.Reverse(bits) «reverse»
	return strings.Repeat("0", 8-len(bits)) + string(bits) «reverse»
}

// Nhị phân → thập phân: cộng giá trị vị trí
func toDecimal(bin string) int {
	sum := 0 «sum0»
	for i := range bin {
		place := 1 << (len(bin) - 1 - i) // 128, 64, ..., 1 «place»
		if bin[i] == '1' { «place»
			sum += place «place»
		}
	}
	return sum «retsum»
}

// Nhị phân → hex: mỗi nhóm 4 bit (nibble) = 1 chữ số
func toHex(bin string) string { «tohex»
	const HEX = "0123456789ABCDEF"
	hi, _ := strconv.ParseUint(bin[:4], 2, 8) «hi»
	lo, _ := strconv.ParseUint(bin[4:8], 2, 8) «lo»
	return "0x" + string(HEX[hi]) + string(HEX[lo]) «rethex»
}

func main() {
	n, _ := strconv.Atoi(os.Args[1]) // số bạn chọn ở Inputs
	bin := toBinary(n)
	fmt.Println(bin, toDecimal(bin), toHex(bin)) «main»
}
`,
  },
  node: {
    file: 'binary.ts',
    source: `// binary.ts: ba hàm đổi cơ số viết tay (Node.js)
// Thập phân → nhị phân: chia liên tiếp cho 2
function toBinary(n: number): string {
  const bits: number[] = [];
  while (n > 0) { «loop»
    bits.push(n % 2);        // phần dư = bit thấp nhất «divmod»
    n = Math.floor(n / 2);   // lấy thương chia tiếp «divmod»
  }
  // phần dư đọc từ dưới lên, đệm 0 cho đủ 8 bit
  return bits.reverse().join("").padStart(8, "0"); «reverse»
}

// Nhị phân → thập phân: cộng giá trị vị trí
function toDecimal(bin: string): number {
  let sum = 0; «sum0»
  for (let i = 0; i < bin.length; i++) {
    const place = 2 ** (bin.length - 1 - i); // 128, 64, ..., 1 «place»
    if (bin[i] === "1") sum += place; «place»
  }
  return sum; «retsum»
}

// Nhị phân → hex: mỗi nhóm 4 bit (nibble) = 1 chữ số
function toHex(bin: string): string { «tohex»
  const HEX = "0123456789ABCDEF";
  const hi = parseInt(bin.slice(0, 4), 2); «hi»
  const lo = parseInt(bin.slice(4, 8), 2); «lo»
  return "0x" + HEX[hi] + HEX[lo]; «rethex»
}

const n = Number(process.argv[2]); // số bạn chọn ở Inputs
const bin = toBinary(n);
console.log(bin, toDecimal(bin), toHex(bin)); «main»
`,
  },
  java: {
    file: 'Binary.java',
    source: `// Binary.java: ba hàm đổi cơ số viết tay (Java 21)
public class Binary {
    // Thập phân → nhị phân: chia liên tiếp cho 2
    static String toBinary(int n) {
        var bits = new StringBuilder();
        while (n > 0) { «loop»
            bits.append(n % 2); // phần dư = bit thấp nhất «divmod»
            n = n / 2;          // lấy thương chia tiếp «divmod»
        }
        // phần dư đọc từ dưới lên, đệm 0 cho đủ 8 bit
        String s = bits.reverse().toString(); «reverse»
        return "0".repeat(8 - s.length()) + s; «reverse»
    }

    // Nhị phân → thập phân: cộng giá trị vị trí
    static int toDecimal(String bin) {
        int sum = 0; «sum0»
        for (int i = 0; i < bin.length(); i++) {
            int place = 1 << (bin.length() - 1 - i); // 128, 64, ..., 1 «place»
            if (bin.charAt(i) == '1') sum += place; «place»
        }
        return sum; «retsum»
    }

    // Nhị phân → hex: mỗi nhóm 4 bit (nibble) = 1 chữ số
    static String toHex(String bin) { «tohex»
        final String HEX = "0123456789ABCDEF";
        int hi = Integer.parseInt(bin.substring(0, 4), 2); «hi»
        int lo = Integer.parseInt(bin.substring(4, 8), 2); «lo»
        return "0x" + HEX.charAt(hi) + HEX.charAt(lo); «rethex»
    }

    public static void main(String[] args) {
        int n = Integer.parseInt(args[0]); // số bạn chọn ở Inputs
        String bin = toBinary(n);
        System.out.println(bin + " " + toDecimal(bin) + " " + toHex(bin)); «main»
    }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: ba hàm đổi cơ số viết tay (.NET 8)
int n = int.Parse(args[0]); // số bạn chọn ở Inputs
string bin = ToBinary(n);
Console.WriteLine($"{bin} {ToDecimal(bin)} {ToHex(bin)}"); «main»

// Thập phân → nhị phân: chia liên tiếp cho 2
static string ToBinary(int n)
{
    var bits = new List<char>();
    while (n > 0) «loop»
    {
        bits.Add((char)('0' + n % 2)); // phần dư = bit thấp nhất «divmod»
        n /= 2;                        // lấy thương chia tiếp «divmod»
    }
    // phần dư đọc từ dưới lên, đệm 0 cho đủ 8 bit
    bits.Reverse(); «reverse»
    return new string(bits.ToArray()).PadLeft(8, '0'); «reverse»
}

// Nhị phân → thập phân: cộng giá trị vị trí
static int ToDecimal(string bin)
{
    int sum = 0; «sum0»
    for (int i = 0; i < bin.Length; i++)
    {
        int place = 1 << (bin.Length - 1 - i); // 128, 64, ..., 1 «place»
        if (bin[i] == '1') sum += place; «place»
    }
    return sum; «retsum»
}

// Nhị phân → hex: mỗi nhóm 4 bit (nibble) = 1 chữ số
static string ToHex(string bin) «tohex»
{
    const string HEX = "0123456789ABCDEF";
    int hi = Convert.ToInt32(bin[..4], 2); «hi»
    int lo = Convert.ToInt32(bin[4..8], 2); «lo»
    return "0x" + HEX[hi] + HEX[lo]; «rethex»
}
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: ba hàm đổi cơ số viết tay
// Thập phân → nhị phân: chia liên tiếp cho 2
fn to_binary(mut n: u32) -> String {
    let mut bits = Vec::new();
    while n > 0 { «loop»
        bits.push(n % 2); // phần dư = bit thấp nhất «divmod»
        n /= 2;           // lấy thương chia tiếp «divmod»
    }
    // phần dư đọc từ dưới lên, đệm 0 cho đủ 8 bit
    let s: String = bits.iter().rev().map(|b| b.to_string()).collect(); «reverse»
    format!("{s:0>8}") «reverse»
}

// Nhị phân → thập phân: cộng giá trị vị trí
fn to_decimal(bin: &str) -> u32 {
    let mut sum = 0; «sum0»
    for (i, c) in bin.chars().enumerate() {
        let place = 1 << (bin.len() - 1 - i); // 128, 64, ..., 1 «place»
        if c == '1' { sum += place; } «place»
    }
    sum «retsum»
}

// Nhị phân → hex: mỗi nhóm 4 bit (nibble) = 1 chữ số
fn to_hex(bin: &str) -> String { «tohex»
    const HEX: &[u8] = b"0123456789ABCDEF";
    let hi = usize::from_str_radix(&bin[0..4], 2).unwrap(); «hi»
    let lo = usize::from_str_radix(&bin[4..8], 2).unwrap(); «lo»
    format!("0x{}{}", HEX[hi] as char, HEX[lo] as char) «rethex»
}

fn main() {
    let n: u32 = std::env::args().nth(1).unwrap().parse().unwrap(); // số bạn chọn ở Inputs
    let bin = to_binary(n);
    println!("{} {} {}", bin, to_decimal(&bin), to_hex(&bin)); «main»
}
`,
  },
};

const bin8 = (n: number) => n.toString(2).padStart(8, '0');

function build(inputs: Record<string, unknown>) {
  const N = Math.max(0, Math.min(255, Number(inputs.n ?? 156)));
  const bin = bin8(N);
  const r = recorder<S>({
    n: N,
    div: [],
    divHl: -1,
    bits: Array(8).fill(null),
    bitHl: [],
    showPlaces: false,
    readArrow: false,
    calc: [],
    nib: 0,
    hexHl: [],
  });
  const s = r.state;
  const digits = String(N).split('');
  const decTerms = digits.map((d, i) => `${d}×${10 ** (digits.length - 1 - i)}`).join(' + ');

  /* ---------- Mở đầu ---------- */
  r.step(
    {
      title: `Số ${N} viết theo cơ số 10`,
      note: (
        <>
          <p>
            Ta viết <b>{N}</b> mà ít khi nghĩ về nó. Thật ra mỗi chữ số được nhân với một <b>giá trị vị trí</b>: hàng đơn vị,
            hàng chục, hàng trăm. Mỗi vị trí lớn gấp <b>10 lần</b> vị trí bên phải vì ta có 10 chữ số (0–9).
          </p>
          <p>Nhị phân dùng đúng ý tưởng đó, chỉ khác là mỗi vị trí lớn gấp <b>2 lần</b> và chỉ có 2 chữ số: 0 và 1.</p>
        </>
      ),
      log: log.app(`n = ${N}`),
    },
    () => {
      s.calc = [{ text: `${N} = ${decTerms}`, big: true }];
    },
  );

  r.step(
    {
      title: 'Vì sao máy tính chỉ dùng 0 và 1?',
      note: (
        <>
          <p>
            Bên trong chip là hàng tỉ <b>transistor</b>, mỗi cái như một công tắc: có điện hoặc không. Phân biệt 2 mức điện áp thì
            dễ và chắc chắn; phân biệt 10 mức thì nhiễu một chút là đọc sai. Vì vậy phần cứng chọn cơ số 2.
          </p>
          <p>
            Một chữ số nhị phân gọi là <b>bit</b>. 8 bit ghép lại thành <b>1 byte</b>. Giá trị vị trí từ phải sang trái là 1, 2, 4,
            8, … 128: mỗi ô gấp đôi ô bên phải.
          </p>
        </>
      ),
      log: log.os('1 byte = 8 bit, vị trí: 2⁷ … 2⁰'),
    },
    () => {
      s.showPlaces = true;
      s.calc = [
        { text: `${N} = ${decTerms}`, tone: 'muted' },
        { text: 'cơ số 2: …  128  64  32  16  8  4  2  1', big: true },
      ];
    },
  );

  /* ---------- Chia liên tiếp ---------- */
  let n = N;
  let k = 0;
  if (N === 0) {
    r.step(
      {
        title: 'Số 0: không cần chia',
        note: <p>0 viết trong nhị phân vẫn là 0. Cả 8 bit đều tắt.</p>,
        code: 'binary:@loop',
      },
      () => {
        s.bits = Array(8).fill(0);
      },
    );
  }
  while (n > 0) {
    const q = Math.floor(n / 2);
    const rem = n % 2;
    const pos = 7 - k;
    const first = k === 0;
    const cur = n;
    r.step(
      {
        title: `${cur} ÷ 2 = ${q} dư ${rem}`,
        note: first ? (
          <>
            <p>
              Chia {cur} cho 2. Phần dư chỉ có thể là 0 hoặc 1, và nó chính là <b>bit thấp nhất</b> (vị trí 2⁰ = 1): số chẵn thì
              bit cuối là 0, số lẻ thì là 1.
            </p>
            <p>Thương {q} chứa phần còn lại của số. Ta lặp lại với thương cho tới khi thương bằng 0.</p>
          </>
        ) : (
          <p>
            {cur} {rem ? 'lẻ' : 'chẵn'} nên dư <b>{rem}</b>. Phần dư này là bit ở vị trí 2{SUP[pos]} = {PLACES[pos]}. Mỗi lần chia
            cho 2 giống như dịch số sang phải một bit: bit vừa rơi ra chính là phần dư.
            {q === 0 ? ' Thương đã bằng 0, dừng lại.' : ''}
          </p>
        ),
        code: 'binary:@divmod',
        log: log.app(`${cur} / 2 = ${q} dư ${rem} → bit ${k}`),
      },
      () => {
        s.div.push({ n: cur, q, r: rem });
        s.divHl = s.div.length - 1;
        s.bits[pos] = rem;
        s.bitHl = [pos];
      },
    );
    n = q;
    k++;
  }

  r.step(
    {
      title: `Đọc phần dư từ dưới lên: ${bin}`,
      note: (
        <>
          <p>
            Phần dư đầu tiên là bit <i>thấp nhất</i>, phần dư cuối cùng là bit <i>cao nhất</i>. Nên ta đọc từ dưới lên:{' '}
            <code>{N.toString(2)}</code>.
          </p>
          {k < 8 ? (
            <p>
              Chỉ cần {k} bit, nhưng một byte có 8 ô, nên ta đệm {8 - k} số 0 bên trái: <code>{bin}</code>. Số 0 bên trái không đổi
              giá trị, giống 007 vẫn là 7.
            </p>
          ) : (
            <p>Dùng đủ 8 bit, không cần đệm thêm số 0.</p>
          )}
        </>
      ),
      code: 'binary:@reverse',
      log: log.ok(`${N} = 0b${bin}`),
    },
    () => {
      s.divHl = -1;
      s.readArrow = true;
      s.bits = s.bits.map((b) => (b === null ? 0 : b));
      s.bitHl = [];
      s.calc = [{ text: `${N} (thập phân) = ${bin} (nhị phân)`, big: true, tone: 'ok' }];
    },
  );

  /* ---------- Nhị phân → thập phân ---------- */
  const ones = bin
    .split('')
    .map((b, i) => (b === '1' ? i : -1))
    .filter((i) => i >= 0);
  r.step(
    {
      title: 'Chiều ngược lại: nhị phân → thập phân',
      note: (
        <p>
          Để kiểm tra, ta đi ngược: duyệt 8 ô từ trái sang phải. Ô nào là <b>1</b> thì cộng giá trị vị trí của ô đó, ô là <b>0</b>{' '}
          thì bỏ qua. Bit 0 không đóng góp gì cả.
        </p>
      ),
      code: 'binary:@sum0',
      log: log.app(`toDecimal("${bin}")`),
    },
    () => {
      s.readArrow = false;
      s.calc = [{ text: 'sum = 0', big: true }];
    },
  );

  let sum = 0;
  const terms: number[] = [];
  for (const i of ones) {
    sum += PLACES[i];
    terms.push(PLACES[i]);
    const cur = sum;
    const t = [...terms];
    r.step(
      {
        title: `Bit 2${SUP[i]} bật → cộng ${PLACES[i]}`,
        note: (
          <p>
            Ô vị trí 2{SUP[i]} có giá trị {PLACES[i]} đang là 1, nên cộng vào: tổng = <b>{cur}</b>.
            {i === ones[0] && ones.length > 1 ? ' Các ô 0 nằm giữa thì bỏ qua.' : ''}
          </p>
        ),
        code: 'binary:@place',
        log: log.app(`+${PLACES[i]} → ${cur}`),
      },
      () => {
        s.bitHl = [i];
        s.calc = [{ text: `sum = ${t.join(' + ')}`, big: true }, { text: `    = ${cur}`, tone: 'muted' }];
      },
    );
  }
  r.step(
    {
      title: `Tổng = ${N}, khớp với số ban đầu`,
      note: (
        <p>
          {terms.length ? terms.join(' + ') : '0'} = <b>{N}</b>. Hai chiều chuyển đổi là cùng một ý tưởng: mỗi bit "bật" thì góp
          đúng giá trị vị trí của nó.
        </p>
      ),
      code: 'binary:@retsum',
      log: log.ok(`toDecimal = ${N} ✓`),
    },
    () => {
      s.bitHl = [...ones];
      s.calc = [
        { text: `${terms.length ? terms.join(' + ') : '0'} = ${N}`, big: true, tone: 'ok' },
        { text: `${bin} → ${N}  ✓`, tone: 'muted' },
      ];
    },
  );

  /* ---------- Hex ---------- */
  const hi = N >> 4;
  const lo = N & 15;
  r.step(
    {
      title: 'Chuỗi 0 và 1 dài quá: chia thành nibble',
      note: (
        <>
          <p>
            Người đọc <code>{bin}</code> rất dễ đếm nhầm. Mẹo: chia byte thành 2 nhóm 4 bit. Mỗi nhóm 4 bit gọi là{' '}
            <b>nibble</b>, có 2⁴ = 16 giá trị (0–15).
          </p>
          <p>
            Hệ <b>thập lục phân</b> (hex, cơ số 16) có đúng 16 chữ số: 0–9 rồi A–F. Vì vậy mỗi nibble khớp đúng một chữ số hex,
            không cần chia gì cả.
          </p>
        </>
      ),
      code: 'binary:@tohex',
    },
    () => {
      s.bitHl = [];
      s.nib = 0;
      s.calc = [{ text: `${bin.slice(0, 4)} ${bin.slice(4)}`, big: true }];
    },
  );
  r.step(
    {
      title: `Nibble cao ${bin.slice(0, 4)} = ${hi} = ${HEX[hi]}`,
      note: (
        <p>
          Bốn bit bên trái có giá trị vị trí 8, 4, 2, 1 (tính riêng trong nhóm). {bin.slice(0, 4)} = {hi}, tra bảng hex được chữ số{' '}
          <b>{HEX[hi]}</b>.
        </p>
      ),
      code: 'binary:@hi',
      log: log.app(`hi = ${bin.slice(0, 4)} = ${HEX[hi]}`),
    },
    () => {
      s.nib = 1;
      s.bitHl = [0, 1, 2, 3];
      s.hexHl = [hi];
      s.calc = [{ text: `${bin.slice(0, 4)} → ${HEX[hi]}`, big: true }];
    },
  );
  r.step(
    {
      title: `Nibble thấp ${bin.slice(4)} = ${lo} = ${HEX[lo]}`,
      note: (
        <p>
          Bốn bit bên phải: {bin.slice(4)} = {lo} → <b>{HEX[lo]}</b>.
          {lo >= 10 ? ` Vì ${lo} ≥ 10, ta dùng chữ cái: A=10, B=11, … F=15.` : ''}
        </p>
      ),
      code: 'binary:@lo',
      log: log.app(`lo = ${bin.slice(4)} = ${HEX[lo]}`),
    },
    () => {
      s.nib = 2;
      s.bitHl = [4, 5, 6, 7];
      s.hexHl = [hi, lo];
      s.calc = [
        { text: `${bin.slice(0, 4)} → ${HEX[hi]}`, tone: 'muted' },
        { text: `${bin.slice(4)} → ${HEX[lo]}`, big: true },
      ];
    },
  );
  r.step(
    {
      title: `${N} = 0b${bin} = 0x${HEX[hi]}${HEX[lo]}`,
      note: (
        <>
          <p>
            Ghép hai chữ số: <b>0x{HEX[hi]}{HEX[lo]}</b>. Tiền tố <code>0x</code> báo đây là hex, <code>0b</code> là nhị phân.
            Kiểm tra: {HEX[hi]}×16 + {HEX[lo]} = {hi * 16} + {lo} = {N}.
          </p>
          <p>
            Vì vậy dev đọc bộ nhớ, màu CSS (<code>#FF8800</code>), địa chỉ MAC hay hash đều ở dạng hex: 1 byte luôn đúng 2 ký tự,
            gọn hơn 8 ký tự nhị phân.
          </p>
        </>
      ),
      code: 'binary:@rethex',
      log: log.ok(`toHex = 0x${HEX[hi]}${HEX[lo]}`),
    },
    () => {
      s.bitHl = [];
      s.calc = [
        { text: `0x${HEX[hi]}${HEX[lo]} = ${hi}×16 + ${lo} = ${N}`, big: true, tone: 'ok' },
        { text: `thập phân ${N}  ·  nhị phân ${bin}  ·  hex ${HEX[hi]}${HEX[lo]}`, tone: 'muted' },
      ];
    },
  );

  /* ---------- 256 giá trị ---------- */
  r.step(
    {
      title: '1 byte chứa được bao nhiêu giá trị?',
      note: (
        <>
          <p>
            Mỗi bit có 2 trạng thái, 8 bit độc lập nên có 2 × 2 × … × 2 = 2⁸ = <b>256</b> tổ hợp: từ <code>00000000</code> (0) tới{' '}
            <code>11111111</code> (255). Thêm 1 bit thì số giá trị gấp đôi: 16 bit = 65 536, 32 bit ≈ 4,3 tỉ.
          </p>
          <p>
            Nếu cộng 1 vào 255, kết quả cần bit thứ 9. Thanh ghi 8 bit không có chỗ, bit đó rơi mất và kết quả quay về 0. Đây là{' '}
            <b>tràn số</b>, xem thêm ở bài <a href="#/lesson/twos-complement">Bù hai</a>.
          </p>
        </>
      ),
      log: log.warn('255 + 1 = 1_00000000 → giữ 8 bit = 0'),
    },
    () => {
      s.bits = [1, 1, 1, 1, 1, 1, 1, 1];
      s.bitHl = [0, 1, 2, 3, 4, 5, 6, 7];
      s.nib = 0;
      s.hexHl = [15];
      s.calc = [
        { text: '11111111 = 255 = 0xFF (lớn nhất)', big: true },
        { text: '255 + 1 = 1 00000000  → giữ 8 bit → 0', tone: 'danger' },
        { text: '8 bit → 2⁸ = 256 giá trị (0 … 255)', tone: 'muted' },
      ];
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Thập phân → nhị phân: <b>chia 2 liên tiếp</b>, đọc phần dư từ dưới lên. Nhị phân → thập phân: <b>cộng giá trị vị trí</b>{' '}
            của các bit 1. Nhị phân → hex: <b>gom 4 bit</b> thành 1 chữ số.
          </p>
          <p>
            Thử chọn số khác trong tab <b>Inputs</b>: 13 (ít bit), 255 (đủ 8 bit bật). Bài tiếp theo: số âm được biểu diễn thế nào
            (<a href="#/lesson/twos-complement">bù hai</a>).
          </p>
        </>
      ),
      code: 'binary:@main',
      log: log.ok(`${N} = 0b${bin} = 0x${HEX[hi]}${HEX[lo]}`),
    },
    () => {
      s.bits = bin.split('').map(Number);
      s.bitHl = [];
      s.nib = 2;
      s.hexHl = [hi, lo];
      s.calc = [
        { text: `${N}  =  0b${bin}  =  0x${HEX[hi]}${HEX[lo]}`, big: true, tone: 'ok' },
        { text: 'chia 2 → bit · cộng vị trí → số · 4 bit → 1 chữ số hex', tone: 'muted' },
      ];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const CELL_W = 62;
const CELL_GAP = 6;
const REG_X = 371;
const REG_Y = 132;
const cellX = (i: number) => REG_X + i * (CELL_W + CELL_GAP);

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const rowY = (i: number) => 128 + i * 33;
  const lastRow = s.div.length - 1;

  return (
    <Stage label="Đổi số thập phân sang nhị phân và hex">
      <Label x={20} y={32} size={20} weight={700}>
        n = {s.n}
      </Label>
      <Label x={110} y={32} size={14} tone="muted">
        (thập phân, cơ số 10)
      </Label>

      {/* Chia liên tiếp */}
      <Box x={20} y={50} w={300} h={362} title="Chia liên tiếp cho 2" sub="ghi lại phần dư" tone="app" active={s.divHl >= 0} />
      {s.div.length === 0 && (
        <Label x={170} y={230} anchor="middle" size={14} tone="muted">
          (chưa chia)
        </Label>
      )}
      {s.div.map((d, i) => {
        const y = rowY(i);
        const hl = i === s.divHl;
        return (
          <g key={i} opacity={hl || s.divHl < 0 ? 1 : 0.6}>
            {hl && <rect x={30} y={y - 21} width={280} height={30} rx={6} className="tone-app" style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />}
            <text x={42} y={y} fontSize={15} className="mono">
              {d.n} ÷ 2 = {d.q}
            </text>
            <text x={208} y={y} fontSize={14} style={{ fill: 'var(--muted)' }}>
              dư
            </text>
            <g className={`tone-${d.r ? 'ok' : 'muted'}`}>
              <circle cx={248} cy={y - 5} r={12} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.5 }} />
              <text x={248} y={y} textAnchor="middle" fontSize={14} fontWeight={700} className="mono">
                {d.r}
              </text>
            </g>
          </g>
        );
      })}
      {s.readArrow && lastRow > 0 && (
        <>
          <Wire from={[285, rowY(lastRow) - 2]} to={[285, rowY(0) - 16]} tone="ok" arrow="end" active />
          <text x={300} y={rowY(lastRow) + 26} textAnchor="end" fontSize={14} className="tone-ok" style={{ fill: 'var(--tone)' }}>
            đọc từ dưới lên ↑
          </text>
        </>
      )}

      {/* Thanh ghi 8 bit */}
      <Box x={340} y={50} w={600} h={212} title="1 byte = 8 bit" sub="mỗi ô là một bit; vị trí quyết định giá trị" tone="hw" />
      {PLACES.map((p, i) => {
        const b = s.bits[i];
        const hl = s.bitHl.includes(i);
        const tone: Tone = b === 1 ? 'ok' : b === 0 ? 'muted' : 'muted';
        return (
          <g key={i}>
            <text x={cellX(i) + CELL_W / 2} y={REG_Y - 8} textAnchor="middle" fontSize={14} className="mono" style={{ fill: s.showPlaces ? 'var(--text)' : 'var(--muted)', opacity: s.showPlaces ? 1 : 0.35 }}>
              {p}
            </text>
            <g className={`tone-${tone}`}>
              <rect
                x={cellX(i)}
                y={REG_Y}
                width={CELL_W}
                height={54}
                rx={8}
                style={{
                  fill: b === 1 ? 'var(--tone-bg)' : 'transparent',
                  stroke: hl ? 'var(--c-kernel)' : 'var(--tone)',
                  strokeWidth: hl ? 3 : 1.5,
                  strokeDasharray: b === null ? '4 4' : undefined,
                  transition: 'all .3s',
                }}
              />
              <text x={cellX(i) + CELL_W / 2} y={REG_Y + 37} textAnchor="middle" fontSize={28} fontWeight={700} className="mono" style={{ fill: b === 1 ? 'var(--tone)' : 'var(--text)' }}>
                {b === null ? '' : b}
              </text>
            </g>
            <text x={cellX(i) + CELL_W / 2} y={REG_Y + 74} textAnchor="middle" fontSize={13} style={{ fill: 'var(--muted)' }}>
              2<tspan dy={-6} fontSize={10}>{7 - i}</tspan>
            </text>
          </g>
        );
      })}
      {s.nib > 0 &&
        [0, 1].map((g) => {
          if (g === 1 && s.nib < 2) return null;
          const x1 = cellX(g * 4) + 4;
          const x2 = cellX(g * 4 + 3) + CELL_W - 4;
          const y = REG_Y + 84;
          const val = g === 0 ? s.bits.slice(0, 4) : s.bits.slice(4);
          const v = parseInt(val.map((b) => b ?? 0).join(''), 2);
          return (
            <g key={g} className="tone-kernel">
              <path d={`M${x1},${y} L${x1},${y + 8} L${x2},${y + 8} L${x2},${y}`} style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2 }} />
              <text x={(x1 + x2) / 2} y={y + 26} textAnchor="middle" fontSize={15} fontWeight={700} style={{ fill: 'var(--tone)' }}>
                {g === 0 ? 'nibble cao' : 'nibble thấp'} = {v} = {HEX[v]}
              </text>
            </g>
          );
        })}

      {/* Phép tính */}
      <Box x={340} y={278} w={600} h={134} title="Phép tính" tone="app" />
      {s.calc.map((c, i) => (
        <text
          key={i}
          x={360}
          y={340 + i * 26}
          fontSize={c.big ? 17 : 14}
          fontWeight={c.big ? 700 : 500}
          className={`mono ${c.tone ? `tone-${c.tone}` : ''}`}
          style={{ fill: c.tone && c.tone !== 'muted' ? 'var(--tone)' : c.tone === 'muted' ? 'var(--muted)' : 'var(--text)' }}
        >
          {c.text}
        </text>
      ))}

      {/* Bảng hex */}
      <Label x={32} y={440} size={14} weight={600}>
        Bảng hex: 16 chữ số, mỗi chữ số đúng bằng 4 bit
      </Label>
      {Array.from({ length: 16 }).map((_, i) => {
        const hl = s.hexHl.includes(i);
        const x = 32 + i * 56;
        return (
          <g key={i} className={`tone-${hl ? 'kernel' : 'muted'}`}>
            <rect x={x} y={450} width={52} height={74} rx={6} style={{ fill: hl ? 'var(--tone-bg)' : 'transparent', stroke: 'var(--tone)', strokeWidth: hl ? 2.5 : 1 }} />
            <text x={x + 26} y={476} textAnchor="middle" fontSize={19} fontWeight={700} className="mono" style={{ fill: hl ? 'var(--tone)' : 'var(--text)' }}>
              {HEX[i]}
            </text>
            <text x={x + 26} y={496} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--text)' }}>
              {i.toString(2).padStart(4, '0')}
            </text>
            <text x={x + 26} y={514} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
              {i}
            </text>
          </g>
        );
      })}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần hiểu nhị phân?</h2>
      <p>
        Mọi thứ trong máy tính (số, chữ, ảnh, gói tin) cuối cùng đều là dãy bit. Khi bạn đọc một hex dump, đặt quyền file{' '}
        <code>chmod 644</code>, tính subnet mask hay dùng cờ bit (<code>flags &amp; 0x04</code>), bạn đang làm việc trực tiếp với biểu
        diễn nhị phân. Hiểu nó giúp đọc log, debug giao thức và hiểu giới hạn của kiểu dữ liệu.
      </p>

      <h2>Cách hoạt động</h2>
      <h3>Hệ cơ số vị trí</h3>
      <p>
        Trong cơ số <i>b</i>, chữ số ở vị trí <i>k</i> (đếm từ 0, bên phải) có giá trị <i>chữ số × b<sup>k</sup></i>. Cơ số 10: 1, 10,
        100… Cơ số 2: 1, 2, 4, 8… Cơ số 16: 1, 16, 256…
      </p>
      <h3>Thập phân → nhị phân</h3>
      <p>
        Chia liên tiếp cho 2. Phần dư mỗi lần là bit tiếp theo, bắt đầu từ bit thấp nhất. Vì vậy phải đọc ngược (từ dưới lên).
      </p>
      <h3>Nhị phân → thập phân</h3>
      <p>Cộng giá trị vị trí của những bit bằng 1.</p>
      <h3>Nhị phân ⇄ hex</h3>
      <p>16 = 2⁴ nên mỗi chữ số hex ứng đúng 4 bit. Đổi qua lại chỉ là gom/tách từng nhóm 4 bit, không cần tính toán.</p>

      <h2>Bảng so sánh</h2>
      <table>
        <thead>
          <tr>
            <th>Thập phân</th>
            <th>Nhị phân</th>
            <th>Hex</th>
            <th>Ghi chú</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>10</td>
            <td>0000 1010</td>
            <td>0x0A</td>
            <td>ký tự xuống dòng \n</td>
          </tr>
          <tr>
            <td>65</td>
            <td>0100 0001</td>
            <td>0x41</td>
            <td>chữ 'A' trong ASCII</td>
          </tr>
          <tr>
            <td>127</td>
            <td>0111 1111</td>
            <td>0x7F</td>
            <td>lớn nhất của số có dấu 8 bit</td>
          </tr>
          <tr>
            <td>255</td>
            <td>1111 1111</td>
            <td>0xFF</td>
            <td>lớn nhất của 1 byte; mask /24 là 255.255.255.0</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Đọc phần dư từ trên xuống, ra số bị đảo ngược.</li>
        <li>Quên rằng hex dùng A–F cho 10–15; nhầm 0x10 là 10 (thật ra là 16).</li>
        <li>
          Nghĩ rằng <code>0x0A</code> và <code>10</code> là hai giá trị khác nhau. Chúng là <b>cùng một số</b>, chỉ là cách viết.
        </li>
        <li>Quên giới hạn: 1 byte không có số 256. Cộng tràn sẽ quay vòng về 0 (unsigned).</li>
        <li>
          Nghĩ <code>chmod 644</code> là thập phân hay hex. Nó là <b>bát phân</b> (cơ số 8): mỗi chữ số = 3 bit <code>rwx</code>, nên 6 ={' '}
          <code>110</code> = rw-, 4 = <code>100</code> = r--.
        </li>
      </ul>

      <h2>Liên hệ backend</h2>
      <ul>
        <li>
          <b>Hex ở khắp nơi:</b> UUID là 128 bit = 32 ký tự hex; SHA-256 là 256 bit = 64 ký tự hex. Hex làm dữ liệu dài gấp 2 lần, base64
          chỉ gấp ~4/3, nên token/chữ ký trong HTTP header thường dùng base64.
        </li>
        <li>
          <b>KB và KiB:</b> 1 KiB = 2¹⁰ = 1024 byte, 1 KB = 1000 byte. Docker/Kubernetes viết <code>memory: 512Mi</code> (2²⁰) khác với{' '}
          <code>512M</code> (10⁶): chênh ~5%.
        </li>
        <li>
          <b>Cờ bit:</b> lưu nhiều trạng thái bật/tắt trong 1 số (<code>flags &amp; 0x04</code>). Redis bitmap (<code>SETBIT</code>,{' '}
          <code>BITCOUNT</code>) đếm user hoạt động theo ngày: 10 triệu user chỉ tốn ~1.2 MB.
        </li>
        <li>
          <b>Thứ tự byte (endianness):</b> giao thức mạng gửi số nhiều byte theo big-endian ("network byte order"), còn CPU x86/ARM lưu
          little-endian. Số 0x1F90 (cổng 8080) nằm trong RAM x86 là <code>90 1F</code>; vì vậy C có <code>htons()</code>.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Đổi cơ số nhanh
python3 -c "print(bin(156), hex(156), int('10011100', 2))"
printf '%x %d\\n' 156 0x9C
node -e "console.log((156).toString(2), parseInt('9C', 16))"

# Xem file dưới dạng hex + ASCII
xxd file.bin | head
hexdump -C file.bin | head`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/subnet">Subnet</a> (mask là các bit 1 liên tiếp), <a href="#/lesson/twos-complement">Bù hai</a>{' '}
        (số âm), <a href="#/lesson/ieee754">IEEE 754</a> (số thực), <a href="#/lesson/logic-gates">Cổng logic</a> (phần cứng cộng các
        bit).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'binary-numbers',
  section: 'arch',
  order: 301,
  level: 'Fresher',
  title: 'Số nhị phân & hệ cơ số',
  short: 'Số nhị phân',
  summary:
    'Máy tính chỉ có bit 0 và 1. Đổi qua lại giữa thập phân, nhị phân và hex, và vì sao 1 byte chứa được 256 giá trị.',
  code: [{ name: 'binary', lang: 'go', source: '', variants: BINARY, caption: 'Ba hàm đổi cơ số viết tay' }],
  inputs: [
    {
      key: 'n',
      label: 'Số cần đổi',
      type: 'select',
      options: [
        { value: '13', label: '13 (ít bit)' },
        { value: '42', label: '42' },
        { value: '156', label: '156' },
        { value: '255', label: '255 (cả 8 bit bật)' },
      ],
    },
  ],
  defaults: { n: '156' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'ok', label: 'Bit 1 (bật)' },
    { tone: 'kernel', label: 'Đang xét / nibble' },
    { tone: 'app', label: 'Phép tính' },
  ],
};

export default lesson;
