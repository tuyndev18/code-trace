import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Label, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

interface TLine {
  text: string;
  tone?: Tone;
}

interface S {
  sign: string | null;
  exp: string | null;
  man: string | null;
  /** chỉ số (trong mantissa) vừa đổi do làm tròn */
  manHl: number[];
  field: 'sign' | 'exp' | 'man' | 'all' | null;
  decoded: string[];
  mul: { text: string; bit: number }[];
  mulHl: number;
  mulNote: string;
  lines: TLine[];
  bottom: 'none' | 'stored' | 'sum';
  blines: TLine[];
  sumStage: number;
}

interface Fmt {
  name: string;
  total: number;
  e: number;
  m: number;
  bias: number;
}
const FMT: Record<string, Fmt> = {
  f32: { name: 'float32', total: 32, e: 8, m: 23, bias: 127 },
  f64: { name: 'float64', total: 64, e: 11, m: 52, bias: 1023 },
};

const FLOAT_BITS: CodeFile['variants'] = {
  go: {
    file: 'floatbits.go',
    source: `// floatbits.go: bóc từng bit của một số float
package main

import (
	"fmt"
	"math"
)

func floatBits(x float64, f32 bool) (sign, exp, man uint64, e int, value float64) { «def»
	bits, eBits, mBits, bias := math.Float64bits(x), 11, 52, 1023 // 8 byte «bits»
	if f32 {
		bits, eBits, mBits, bias = uint64(math.Float32bits(float32(x))), 8, 23, 127 // 4 byte «bits»
	}
	sign = bits >> (eBits + mBits)         // 1 bit dấu «sign»
	exp = (bits >> mBits) & (1<<eBits - 1) // số mũ + bias «exp»
	man = bits & (1<<mBits - 1)            // định trị, bỏ số 1 ẩn «man»
	e = int(exp) - bias                    // số mũ thật «exp»
	value = (1 - 2*float64(sign)) * math.Ldexp(1+float64(man)/math.Exp2(float64(mBits)), e) «value»
	return
}

// phần lẻ = num/den, dùng số nguyên cho khỏi sai số
func fracToBinary(num, den, n int) []int { «fracfn»
	out := []int{}
	for range n {
		num *= 2                   // nhân đôi phần lẻ «frac»
		out = append(out, num/den) // phần nguyên = bit kế tiếp «frac»
		num %= den                 // giữ lại phần lẻ «frac»
	}
	return out
}

func main() {
	x := 0.1                            // đổi ở tab Inputs
	fmt.Println(fracToBinary(1, 10, 8)) // [0 0 0 1 1 0 0 1]
	_, _, _, _, value := floatBits(x, true)
	fmt.Printf("%.55f\\n", value) // giá trị THẬT đang được lưu «value»
	a, b := 0.1, 0.2             // biến float64 (hằng số Go được tính chính xác lúc biên dịch)
	fmt.Println(a + b)           // 0.30000000000000004 «add»
	fmt.Println(a+b == 0.3)      // false «eq»
	fmt.Println(math.Abs(a+b-0.3) < 1e-9) // so sánh đúng cách «cmp»
}
`,
  },
  node: {
    file: 'floatBits.ts',
    source: `// floatBits.ts: bóc từng bit của một số float (Node.js)
function floatBits(x: number, fmt: "f32" | "f64" = "f32") { «def»
  const f32 = fmt === "f32";
  const view = new DataView(new ArrayBuffer(8));
  if (f32) view.setFloat32(0, x); else view.setFloat64(0, x);
  const bits = f32 ? BigInt(view.getUint32(0)) : view.getBigUint64(0); // 4 hoặc 8 byte «bits»
  const eBits = f32 ? 8n : 11n, mBits = f32 ? 23n : 52n, bias = f32 ? 127 : 1023;
  const sign = bits >> (eBits + mBits);               // 1 bit dấu «sign»
  const exp = (bits >> mBits) & ((1n << eBits) - 1n); // số mũ + bias «exp»
  const man = bits & ((1n << mBits) - 1n);            // định trị, bỏ số 1 ẩn «man»
  const e = Number(exp) - bias;                       // số mũ thật «exp»
  const value = (sign ? -1 : 1) * (1 + Number(man) / 2 ** Number(mBits)) * 2 ** e; «value»
  return { sign, exp, man, e, value };
}

// phần lẻ = num/den, dùng số nguyên cho khỏi sai số
function fracToBinary(num: number, den: number, n = 8): number[] { «fracfn»
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    num *= 2;                        // nhân đôi phần lẻ «frac»
    out.push(Math.floor(num / den)); // phần nguyên = bit kế tiếp «frac»
    num %= den;                      // giữ lại phần lẻ «frac»
  }
  return out;
}

const x = 0.1;                             // đổi ở tab Inputs
console.log(fracToBinary(1, 10));          // [0,0,0,1,1,0,0,1]
const { value } = floatBits(x, "f32");
console.log(value.toFixed(55));            // giá trị THẬT đang được lưu «value»
const a = 0.1, b = 0.2;
console.log(a + b);                        // 0.30000000000000004 «add»
console.log(a + b === 0.3);                // false «eq»
console.log(Math.abs(a + b - 0.3) < 1e-9); // so sánh đúng cách «cmp»
`,
  },
  java: {
    file: 'FloatBits.java',
    source: `// FloatBits.java: bóc từng bit của một số float (Java 21)
import java.math.BigDecimal;
import java.util.Arrays;

public class FloatBits {
    record Parts(long sign, long exp, long man, int e, double value) {}

    static Parts floatBits(double x, boolean f32) { «def»
        long bits = f32 ? Float.floatToRawIntBits((float) x) & 0xFFFFFFFFL // 4 byte «bits»
                        : Double.doubleToRawLongBits(x);                   // 8 byte «bits»
        int eBits = f32 ? 8 : 11, mBits = f32 ? 23 : 52, bias = f32 ? 127 : 1023;
        long sign = bits >>> (eBits + mBits);              // 1 bit dấu «sign»
        long exp = (bits >>> mBits) & ((1L << eBits) - 1); // số mũ + bias «exp»
        long man = bits & ((1L << mBits) - 1);             // định trị, bỏ số 1 ẩn «man»
        int e = (int) exp - bias;                          // số mũ thật «exp»
        double value = (1 - 2 * sign) * (1 + man / Math.pow(2, mBits)) * Math.pow(2, e); «value»
        return new Parts(sign, exp, man, e, value);
    }

    // phần lẻ = num/den, dùng số nguyên cho khỏi sai số
    static int[] fracToBinary(long num, long den, int n) { «fracfn»
        int[] out = new int[n];
        for (int i = 0; i < n; i++) {
            num *= 2;                   // nhân đôi phần lẻ «frac»
            out[i] = (int) (num / den); // phần nguyên = bit kế tiếp «frac»
            num %= den;                 // giữ lại phần lẻ «frac»
        }
        return out;
    }

    public static void main(String[] args) {
        double x = 0.1;                                          // đổi ở tab Inputs
        System.out.println(Arrays.toString(fracToBinary(1, 10, 8))); // [0, 0, 0, 1, 1, 0, 0, 1]
        Parts p = floatBits(x, true);
        System.out.println(new BigDecimal(p.value()));           // giá trị THẬT đang được lưu «value»
        double a = 0.1, b = 0.2;
        System.out.println(a + b);                               // 0.30000000000000004 «add»
        System.out.println(a + b == 0.3);                        // false «eq»
        System.out.println(Math.abs(a + b - 0.3) < 1e-9);        // so sánh đúng cách «cmp»
    }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: bóc từng bit của một số float (.NET 8)
double x = 0.1;                                              // đổi ở tab Inputs
Console.WriteLine(string.Join(",", FracToBinary(1, 10, 8))); // 0,0,0,1,1,0,0,1
var (_, _, _, _, value) = FloatBits(x, f32: true);
Console.WriteLine(value.ToString("F55"));         // giá trị THẬT đang được lưu «value»
double a = 0.1, b = 0.2;
Console.WriteLine(a + b);                         // 0.30000000000000004 «add»
Console.WriteLine(a + b == 0.3);                  // False «eq»
Console.WriteLine(Math.Abs(a + b - 0.3) < 1e-9);  // so sánh đúng cách «cmp»

static (ulong sign, ulong exp, ulong man, int e, double value) FloatBits(double x, bool f32) «def»
{
    ulong bits = f32 ? BitConverter.SingleToUInt32Bits((float)x) // 4 byte «bits»
                     : BitConverter.DoubleToUInt64Bits(x);        // 8 byte «bits»
    int eBits = f32 ? 8 : 11, mBits = f32 ? 23 : 52, bias = f32 ? 127 : 1023;
    ulong sign = bits >> (eBits + mBits);               // 1 bit dấu «sign»
    ulong exp = (bits >> mBits) & ((1UL << eBits) - 1); // số mũ + bias «exp»
    ulong man = bits & ((1UL << mBits) - 1);            // định trị, bỏ số 1 ẩn «man»
    int e = (int)exp - bias;                            // số mũ thật «exp»
    double value = (1 - 2.0 * sign) * (1 + man / Math.Pow(2, mBits)) * Math.Pow(2, e); «value»
    return (sign, exp, man, e, value);
}

// phần lẻ = num/den, dùng số nguyên cho khỏi sai số
static int[] FracToBinary(long num, long den, int n) «fracfn»
{
    var bitsOut = new int[n];
    for (int i = 0; i < n; i++)
    {
        num *= 2;                       // nhân đôi phần lẻ «frac»
        bitsOut[i] = (int)(num / den);  // phần nguyên = bit kế tiếp «frac»
        num %= den;                     // giữ lại phần lẻ «frac»
    }
    return bitsOut;
}
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: bóc từng bit của một số float
fn float_bits(x: f64, f32_fmt: bool) -> (u64, u64, u64, i32, f64) { «def»
    let (bits, e_bits, m_bits, bias) = if f32_fmt {
        ((x as f32).to_bits() as u64, 8, 23, 127) // 4 byte «bits»
    } else {
        (x.to_bits(), 11, 52, 1023)                // 8 byte «bits»
    };
    let sign = bits >> (e_bits + m_bits);             // 1 bit dấu «sign»
    let exp = (bits >> m_bits) & ((1 << e_bits) - 1); // số mũ + bias «exp»
    let man = bits & ((1 << m_bits) - 1);             // định trị, bỏ số 1 ẩn «man»
    let e = exp as i32 - bias;                        // số mũ thật «exp»
    let value = (1.0 - 2.0 * sign as f64) * (1.0 + man as f64 / 2f64.powi(m_bits)) * 2f64.powi(e); «value»
    (sign, exp, man, e, value)
}

// phần lẻ = num/den, dùng số nguyên cho khỏi sai số
fn frac_to_binary(mut num: u64, den: u64, n: usize) -> Vec<u64> { «fracfn»
    let mut out = Vec::new();
    for _ in 0..n {
        num *= 2;            // nhân đôi phần lẻ «frac»
        out.push(num / den); // phần nguyên = bit kế tiếp «frac»
        num %= den;          // giữ lại phần lẻ «frac»
    }
    out
}

fn main() {
    let x = 0.1; // đổi ở tab Inputs
    println!("{:?}", frac_to_binary(1, 10, 8)); // [0, 0, 0, 1, 1, 0, 0, 1]
    let (.., value) = float_bits(x, true);
    println!("{value:.55}");                    // giá trị THẬT đang được lưu «value»
    let (a, b) = (0.1_f64, 0.2_f64);
    println!("{}", a + b);                      // 0.30000000000000004 «add»
    println!("{}", a + b == 0.3);               // false «eq»
    println!("{}", (a + b - 0.3).abs() < 1e-9); // so sánh đúng cách «cmp»
}
`,
  },
};
const F = 'float_bits';

/* ---- số học chính xác bằng BigInt ---- */

/** x = m × 2^E (m nguyên) */
function parts(x: number): { m: bigint; E: number } {
  const dv = new DataView(new ArrayBuffer(8));
  dv.setFloat64(0, Math.abs(x));
  const hi = dv.getUint32(0);
  const lo = dv.getUint32(4);
  const e = (hi >>> 20) & 0x7ff;
  let m = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
  if (e === 0) return { m, E: -1074 };
  m |= 1n << 52n;
  return { m, E: e - 1075 };
}
function decOf(m: bigint, E: number): string {
  if (E >= 0) return (m << BigInt(E)).toString();
  const k = -E;
  const s = (m * 5n ** BigInt(k)).toString().padStart(k + 1, '0');
  const out = `${s.slice(0, s.length - k)}.${s.slice(s.length - k)}`.replace(/0+$/, '');
  return out.endsWith('.') ? out.slice(0, -1) : out;
}
const exactDec = (x: number) => decOf(parts(x).m, parts(x).E);
function exactSum(a: number, b: number) {
  const pa = parts(a);
  const pb = parts(b);
  const E = Math.min(pa.E, pb.E);
  return decOf((pa.m << BigInt(pa.E - E)) + (pb.m << BigInt(pb.E - E)), E);
}
/** cắt chuỗi thập phân còn n chữ số sau dấu phẩy */
const cut = (s: string, n: number) => {
  const i = s.indexOf('.');
  if (i < 0 || s.length - i - 1 <= n) return s;
  return `${s.slice(0, i + 1 + n)}…`;
};

function rawBits(x: number, f: Fmt) {
  const dv = new DataView(new ArrayBuffer(8));
  if (f.total === 32) {
    dv.setFloat32(0, x);
    return dv.getUint32(0).toString(2).padStart(32, '0');
  }
  dv.setFloat64(0, x);
  return dv.getUint32(0).toString(2).padStart(32, '0') + dv.getUint32(4).toString(2).padStart(32, '0');
}
const toHex = (bits: string) => {
  let h = '';
  for (let i = 0; i < bits.length; i += 4) h += parseInt(bits.slice(i, i + 4), 2).toString(16).toUpperCase();
  return h;
};
const short = (b: string, n: number) => (b.length <= n ? b : `${b.slice(0, n - 9)}…${b.slice(-8)}`);

function build(inputs: Record<string, unknown>) {
  const raw = String(inputs.value ?? '0.1');
  const f = FMT[String(inputs.fmt ?? 'f32')] ?? FMT.f32;
  const v = Number(raw);
  const neg = raw.startsWith('-');
  const absStr = neg ? raw.slice(1) : raw;
  const [ip, fp = ''] = absStr.split('.');
  const intPart = BigInt(ip || '0');
  const k = fp.length;
  const den = 10n ** BigInt(k);
  const fracNum0 = BigInt(fp || '0');
  const fmtFrac = (num: bigint) => {
    const whole = num / den;
    const rest = (num % den).toString().padStart(k, '0').replace(/0+$/, '');
    return rest ? `${whole}.${rest}` : `${whole}`;
  };

  const stored = f.total === 32 ? Math.fround(v) : v;
  const bits = rawBits(v, f);
  const sBit = bits[0];
  const eBits = bits.slice(1, 1 + f.e);
  const mBits = bits.slice(1 + f.e);
  const eReal = parseInt(eBits, 2) - f.bias;

  const r = recorder<S>({
    sign: null,
    exp: null,
    man: null,
    manHl: [],
    field: null,
    decoded: [],
    mul: [],
    mulHl: -1,
    mulNote: '',
    lines: [],
    bottom: 'none',
    blines: [],
    sumStage: 0,
  });
  const s = r.state;

  /* ---------- Mở đầu ---------- */
  r.step(
    {
      title: `${f.name}: ${f.total} bit chia làm 3 phần`,
      note: (
        <>
          <p>
            Số nguyên thì dễ: mỗi bit một trọng số. Còn số thực như {raw} có phần lẻ, có thể rất lớn hoặc rất nhỏ. Chuẩn{' '}
            <b>IEEE 754</b> giải quyết bằng <b>ký pháp khoa học dạng nhị phân</b>: ±1.xxxx × 2<sup>e</sup>.
          </p>
          <p>
            {f.name} có {f.total} bit: <b>1 bit dấu</b>, <b>{f.e} bit số mũ</b>, <b>{f.m} bit phần định trị</b> (mantissa).{' '}
            {f.total === 32
              ? 'Đây là float32 trong Go, float trong C/Java/C#, f32 trong Rust.'
              : 'Đây là float64 trong Go, double trong C/Java/C#, f64 trong Rust, và là kiểu number của Node.js (JavaScript).'}
          </p>
        </>
      ),
      code: `${F}:@def`,
      log: log.app(`x = ${raw} (${f.name})`),
    },
    () => {
      s.lines = [
        { text: 'thập phân: 6.25  = 6.25 × 10^0' },
        { text: 'nhị phân : 110.01 = 1.1001 × 2^2' },
        { text: '→ chỉ cần lưu: dấu, số mũ, phần sau "1."', tone: 'muted' },
      ];
    },
  );

  r.step(
    {
      title: `Bit dấu: ${neg ? '1 (âm)' : '0 (dương)'}`,
      note: (
        <p>
          Phần dễ nhất. {neg ? `${raw} âm nên bit dấu là 1.` : `${raw} dương nên bit dấu là 0.`} Khác với{' '}
          <a href="#/lesson/twos-complement">bù hai</a>, số thực dùng sign-magnitude: đổi dấu chỉ là lật đúng 1 bit này (nên có cả
          +0 và −0).
        </p>
      ),
      code: `${F}:@sign`,
      log: log.app(`sign = ${sBit}`),
    },
    () => {
      s.sign = sBit;
      s.field = 'sign';
      s.decoded = [neg ? '−' : '+'];
    },
  );

  /* ---------- Phần nguyên ---------- */
  const intBin = intPart.toString(2);
  r.step(
    {
      title: `Phần nguyên ${ip || 0} → ${intBin}`,
      note:
        intPart === 0n ? (
          <p>Phần nguyên bằng 0, nên mọi thứ nằm ở phần lẻ. Phần lẻ đổi sang nhị phân theo cách khác: nhân 2 liên tiếp.</p>
        ) : (
          <p>
            Phần nguyên {ip} đổi như số nguyên thường (chia 2 liên tiếp, xem bài <a href="#/lesson/binary-numbers">Số nhị phân</a>):{' '}
            <code>{intBin}</code>. Phần lẻ thì làm ngược lại: nhân 2 liên tiếp.
          </p>
        ),
      log: log.app(`int: ${ip || 0} = ${intBin}`),
    },
    () => {
      s.field = null;
      s.lines = [{ text: `phần nguyên: ${ip || 0} = ${intBin}` }];
    },
  );

  /* ---------- Phần lẻ ×2 ---------- */
  const seen = new Map<string, number>();
  let num = fracNum0;
  let repeatAt = -1;
  let fracShown = '';
  const MAX = 8;
  for (let i = 0; i < MAX && num !== 0n; i++) {
    seen.set(num.toString(), i);
    const before = fmtFrac(num);
    const dbl = num * 2n;
    const bit = dbl >= den ? 1 : 0;
    const after = fmtFrac(dbl);
    num = bit ? dbl - den : dbl;
    fracShown += bit;
    const first = i === 0;
    const rep = num !== 0n && seen.has(num.toString());
    if (rep) repeatAt = seen.get(num.toString())!;
    r.step(
      {
        title: `${before} × 2 = ${after} → bit ${bit}`,
        note: first ? (
          <>
            <p>
              Nhân phần lẻ với 2. Nếu kết quả ≥ 1 thì bit tiếp theo sau dấu phẩy là <b>1</b> (và bỏ phần 1 đi), ngược lại là{' '}
              <b>0</b>. Lý do: bit đầu sau dấu phẩy có giá trị ½, nhân đôi thì nó "trồi" lên hàng đơn vị.
            </p>
          </>
        ) : (
          <p>
            {after} {bit ? '≥ 1: ghi 1, giữ lại phần lẻ' : '< 1: ghi 0, giữ nguyên'} {fmtFrac(num)}.
            {rep ? ` Phần lẻ ${fmtFrac(num)} đã gặp ở bước ${repeatAt + 1}! Từ đây các bit sẽ lặp lại y hệt.` : ''}
            {num === 0n ? ' Phần lẻ về 0: dừng, biểu diễn chính xác.' : ''}
          </p>
        ),
        code: `${F}:@frac`,
        log: log.app(`${before}×2 = ${after} → ${bit}`),
      },
      () => {
        s.mul.push({ text: `${before} × 2 = ${after}`, bit });
        s.mulHl = s.mul.length - 1;
        s.lines = [
          { text: `phần nguyên: ${intBin}` },
          { text: `phần lẻ    : 0.${fracShown}${num === 0n ? '' : '…'}` },
        ];
      },
    );
    if (rep) break;
  }

  const terminates = num === 0n;
  const period = repeatAt >= 0 ? fracShown.slice(repeatAt) : '';
  // sinh đủ bit cho chuẩn hoá + làm tròn
  let fracAll = '';
  {
    let n2 = fracNum0;
    for (let i = 0; i < 1200 && n2 !== 0n; i++) {
      n2 *= 2n;
      if (n2 >= den) {
        fracAll += '1';
        n2 -= den;
      } else fracAll += '0';
    }
  }
  const fracDisplay = terminates ? fracShown : `${fracShown}${period}${period}`.slice(0, 22);

  r.step(
    {
      title: terminates ? 'Phần lẻ kết thúc: lưu được chính xác' : `Lặp mãi mãi: chu kỳ ${period}`,
      note: terminates ? (
        <p>
          Phần lẻ về 0 sau {fracShown.length} bit. Số {raw} có phần lẻ là tổng các luỹ thừa của ½ (½, ¼, ⅛…), nên máy lưu được{' '}
          <b>chính xác tuyệt đối</b>, không sai số.
        </p>
      ) : (
        <>
          <p>
            Phần lẻ không bao giờ về 0: các bit <code>{period}</code> lặp vô hạn. Giống như ⅓ = 0.333… trong thập phân, {raw}{' '}
            trong nhị phân là một số <b>vô hạn tuần hoàn</b>.
          </p>
          <p>
            Lý do: {raw} = {fp ? `${fp}/${den}` : ''}, mẫu số có thừa số 5. Nhị phân chỉ biểu diễn hữu hạn được các phân số có
            mẫu là luỹ thừa của 2. Bộ nhớ có hạn nên chắc chắn phải <b>cắt bớt</b>.
          </p>
        </>
      ),
      code: `${F}:@fracfn`,
      log: terminates ? log.ok('phần lẻ hữu hạn') : log.warn(`0.${fracShown}${period}… lặp vô hạn`),
    },
    () => {
      s.mulHl = -1;
      s.mulNote = terminates ? 'kết thúc ✓' : `lặp: ${period} ${period} …`;
      s.lines = [{ text: `|x| = ${intBin}.${fracDisplay}${terminates ? '' : '…'}`, tone: 'app' }];
    },
  );

  /* ---------- Chuẩn hoá ---------- */
  let sig: string; // các bit bắt đầu từ số 1 đầu tiên
  let e: number;
  if (intPart > 0n) {
    e = intBin.length - 1;
    sig = intBin + fracAll;
  } else {
    const j = fracAll.indexOf('1');
    e = -(j + 1);
    sig = fracAll.slice(j);
  }
  const lead = `${sig[0]}.${sig.slice(1, 15)}${sig.length > 15 ? '…' : ''}`;
  r.step(
    {
      title: `Chuẩn hoá: 1.${sig.slice(1, 9)}… × 2^${e}`,
      note: (
        <>
          <p>
            Dời dấu phẩy nhị phân sao cho ngay trước nó là đúng <b>một chữ số 1</b>. Dời {Math.abs(e)} vị trí sang{' '}
            {e >= 0 ? 'trái' : 'phải'}, nên số mũ là <b>{e}</b>.
          </p>
          <p>
            Vì số (khác 0) đã chuẩn hoá luôn bắt đầu bằng "1.", IEEE 754 <b>không lưu</b> số 1 đó. Gọi là <b>bit ẩn</b> (hidden
            bit): được thêm 1 bit độ chính xác miễn phí.
          </p>
        </>
      ),
      log: log.app(`|x| = ${lead} × 2^${e}`),
    },
    () => {
      s.lines = [
        { text: `|x| = ${intBin}.${fracDisplay}${terminates ? '' : '…'}`, tone: 'muted' },
        { text: `    = ${lead} × 2^${e}`, tone: 'app' },
        { text: '      ↑ số 1 này không cần lưu', tone: 'muted' },
      ];
    },
  );

  const eStored = e + f.bias;
  r.step(
    {
      title: `Số mũ: ${e} + ${f.bias} = ${eStored}`,
      note: (
        <>
          <p>
            Số mũ có thể âm, nhưng IEEE 754 không dùng bù hai cho nó. Thay vào đó cộng thêm <b>bias</b> = {f.bias} để luôn ra số
            không âm: {e} + {f.bias} = <b>{eStored}</b> = <code>{eBits}</code>.
          </p>
          <p className="muted">
            Lợi ích: so sánh hai số float dương có thể làm như so sánh hai số nguyên. Giá trị toàn 0 và toàn 1 được dành cho số 0,
            số rất nhỏ (subnormal), ∞ và NaN.
          </p>
        </>
      ),
      code: `${F}:@exp`,
      log: log.app(`exp = ${e}+${f.bias} = ${eStored} = ${eBits}`),
    },
    () => {
      s.exp = eBits;
      s.field = 'exp';
      s.decoded = [neg ? '−' : '+', `${eStored} → 2^${e}`];
      s.lines = [
        { text: `    = ${lead} × 2^${e}`, tone: 'muted' },
        { text: `e lưu = ${e} + ${f.bias} = ${eStored}`, tone: 'kernel' },
        { text: `      = ${eBits}`, tone: 'kernel' },
      ];
    },
  );

  /* ---------- Mantissa + làm tròn ---------- */
  const after1 = sig.slice(1);
  const cutBits = after1.slice(0, f.m).padEnd(f.m, '0');
  const guard = after1[f.m] === '1';
  const sticky = after1.slice(f.m + 1).includes('1') || (!terminates && after1.length <= f.m + 1);
  const exact = !guard && !sticky && (terminates ? after1.length <= f.m : false);
  const roundUp = guard && (sticky || cutBits.endsWith('1'));
  const showM = (b: string) => short(b, f.total === 32 ? 23 : 30);

  r.step(
    {
      title: `Phần định trị: lấy ${f.m} bit sau "1."`,
      note: (
        <>
          <p>
            Bỏ bit ẩn, lấy đúng {f.m} bit tiếp theo. {exact ? 'Các bit còn lại đều là 0, không mất gì.' : ''}
            {!exact && (
              <>
                Nhưng dãy bit còn dài vô tận. Bit ngay sau chỗ cắt (<b>guard bit</b>) là <b>{guard ? 1 : 0}</b>
                {sticky ? ', và phía sau còn bit 1' : ''}.
              </>
            )}
          </p>
          {!exact && (
            <p>
              Như làm tròn 0.666… thành 0.67: phần bị cắt {guard ? 'lớn hơn hoặc bằng một nửa' : 'nhỏ hơn một nửa'} đơn vị cuối, nên{' '}
              {roundUp ? <b>làm tròn lên</b> : <b>giữ nguyên (làm tròn xuống)</b>}.
            </p>
          )}
        </>
      ),
      code: `${F}:@man`,
      log: log.app(`mantissa (cắt) = ${showM(cutBits)} | ${guard ? 1 : 0}…`),
    },
    () => {
      s.man = cutBits;
      s.field = 'man';
      s.manHl = [];
      s.lines = [
        { text: `    = 1.${showM(after1.slice(0, f.m))} | ${after1.slice(f.m, f.m + 6) || '000000'}…`, tone: 'muted' },
        { text: `giữ ${f.m} bit   | guard = ${guard ? 1 : 0}`, tone: 'app' },
      ];
    },
  );

  const changed: number[] = [];
  for (let i = 0; i < f.m; i++) if (cutBits[i] !== mBits[i]) changed.push(i);
  r.step(
    {
      title: exact ? 'Không cần làm tròn' : roundUp ? 'Làm tròn lên: +1 vào bit cuối' : 'Làm tròn xuống: bỏ phần thừa',
      note: exact ? (
        <p>Mọi bit đều vừa khít trong {f.m} bit. Giá trị lưu đúng bằng {raw}.</p>
      ) : (
        <>
          <p>
            IEEE 754 mặc định dùng <b>round to nearest, ties to even</b>: chọn số biểu diễn được gần nhất; nếu đúng giữa thì chọn số có
            bit cuối là 0.{' '}
            {roundUp ? `Ở đây phải cộng 1 vào bit cuối (${changed.length} bit đổi).` : 'Ở đây phần bị cắt nhỏ hơn nửa nên bỏ đi.'}
          </p>
          <p>
            Từ giờ, máy <b>không còn lưu {raw}</b> nữa mà lưu một số rất gần nó. Sai số này nhỏ nhưng có thật.
          </p>
        </>
      ),
      log: exact ? log.ok('chính xác') : log.warn(`làm tròn ${roundUp ? 'lên' : 'xuống'}`),
    },
    () => {
      s.man = mBits;
      s.manHl = changed;
      const mant = 1 + parseInt(mBits.slice(0, 30), 2) / 2 ** Math.min(30, f.m);
      s.decoded = [neg ? '−' : '+', `${eStored} → 2^${eReal}`, `1.${mBits.slice(0, 4)}… ≈ ${mant.toFixed(7)}`];
      s.lines = [
        { text: `cắt   : ${showM(cutBits)}`, tone: 'muted' },
        { text: `lưu   : ${showM(mBits)}`, tone: exact ? 'ok' : 'kernel' },
      ];
    },
  );

  const hex = toHex(bits);
  r.step(
    {
      title: `Ghép lại: 0x${hex}`,
      note: (
        <p>
          Dấu + số mũ + định trị = {f.total} bit, viết gọn ở dạng hex là <b>0x{hex}</b>. Đây chính là những byte nằm trong RAM khi bạn
          khai báo <code>{f.total === 32 ? 'float' : 'double'} x = {raw};</code>.
        </p>
      ),
      code: `${F}:@bits`,
      log: log.ok(`${raw} → 0x${hex}`),
    },
    () => {
      s.field = 'all';
      s.manHl = [];
      s.lines = [
        { text: `dấu ${sBit} | mũ ${eBits} | định trị ${showM(mBits).slice(0, 12)}…`, tone: 'muted' },
        { text: `hex = 0x${hex}`, tone: 'ok' },
      ];
    },
  );

  const storedDec = (neg ? '-' : '') + exactDec(stored);
  const absErr = Math.abs(stored - v);
  r.step(
    {
      title: exact ? `Giá trị lưu: đúng ${raw}` : 'Giá trị THẬT đang được lưu',
      note: exact ? (
        <p>Giải mã ngược: (−1)^dấu × 1.định_trị × 2^(mũ − bias) cho lại đúng {raw}. Không có sai số.</p>
      ) : (
        <>
          <p>
            Giải mã ngược: (−1)^dấu × 1.định_trị × 2^(mũ − bias) = <code>{cut(storedDec, 30)}</code>. Lệch khỏi {raw} khoảng{' '}
            {absErr.toExponential(2)}.
          </p>
          <p>
            Khi bạn in {raw} theo mặc định, ngôn ngữ in ra chuỗi <b>ngắn nhất</b> mà đọc lại vẫn ra đúng mẫu bit đó, nên bạn
            thấy "{raw}" và tưởng nó chính xác.{' '}
            Muốn thấy sự thật phải in đủ chữ số: <code>%.55f</code> (Go), <code>toFixed(55)</code> (Node),{' '}
            <code>new BigDecimal(x)</code> (Java), <code>ToString("F55")</code> (C#), <code>{'{:.55}'}</code> (Rust).
            {f.total === 32 ? ' Code giải mã lại từ 32 bit rồi mới in, nên thấy đúng giá trị float32 (đổi float32 → float64 không mất gì).' : ''}
          </p>
        </>
      ),
      code: `${F}:@value`,
      log: exact ? log.ok(`= ${raw}`) : log.warn(`lưu = ${cut(storedDec, 25)}`),
    },
    () => {
      s.bottom = 'stored';
      s.blines = [
        { text: `bạn viết   : ${raw}` },
        { text: `máy lưu    : ${cut(storedDec, 40)}`, tone: exact ? 'ok' : 'kernel' },
        { text: exact ? 'sai số     : 0' : `sai số     : ${absErr.toExponential(3)}`, tone: exact ? 'ok' : 'danger' },
      ];
    },
  );

  /* ---------- 0.1 + 0.2 ---------- */
  const d01 = exactDec(0.1);
  const d02 = exactDec(0.2);
  const dSum = exactSum(0.1, 0.2);
  const d03 = exactDec(0.3);
  const dRes = exactDec(0.1 + 0.2);
  r.step(
    {
      title: 'Kinh điển: 0.1 + 0.2 trong float64',
      note: (
        <>
          <p>
            Kiểu số thực mặc định của cả 5 ngôn ngữ là float64 (<code>float64</code>, <code>number</code>, <code>double</code>,{' '}
            <code>f64</code>){f.total === 32 ? ', nên phần này chuyển sang float64' : ''}. Cả 0.1 và
            0.2 đều không lưu chính xác được: mỗi số đã mang sẵn một chút sai số trước khi cộng.
          </p>
        </>
      ),
      code: `${F}:@add`,
      log: log.app('0.1 + 0.2'),
    },
    () => {
      s.bottom = 'stored';
      s.blines = [
        { text: `0.1 lưu là : ${cut(d01, 30)}` },
        { text: `0.2 lưu là : ${cut(d02, 30)}` },
        { text: 'cả hai đều hơi LỚN hơn giá trị thật', tone: 'muted' },
      ];
    },
  );
  r.step(
    {
      title: 'Cộng chính xác hai số đã lưu',
      note: (
        <p>
          Phần cứng căn số mũ cho bằng nhau rồi cộng phần định trị. Tổng chính xác là <code>{cut(dSum, 25)}</code>. Nhưng tổng này cần
          nhiều hơn 52 bit định trị, nên lại phải <b>làm tròn</b> về một số float64.
        </p>
      ),
      log: log.app(`tổng chính xác = ${cut(dSum, 22)}`),
    },
    () => {
      s.bottom = 'sum';
      s.sumStage = 1;
    },
  );
  r.step(
    {
      title: 'Làm tròn: đúng điểm giữa → chọn số "chẵn"',
      note: (
        <>
          <p>
            Hai số float64 gần nhất là <code>{cut(d03, 20)}</code> và <code>{cut(dRes, 20)}</code>, cách nhau 1 ULP ≈ 5.55e−17. Tổng
            chính xác nằm <b>đúng giữa</b> hai số này!
          </p>
          <p>
            Quy tắc ties-to-even chọn số có bit định trị cuối bằng 0, và đó là số lớn hơn: <b>0.30000000000000004</b>.
          </p>
        </>
      ),
      log: log.warn(`0.1 + 0.2 = ${cut(dRes, 20)}`),
    },
    () => {
      s.sumStage = 2;
    },
  );
  r.step(
    {
      title: '0.1 + 0.2 === 0.3 → false',
      note: (
        <>
          <p>
            Còn khi bạn gõ <code>0.3</code>, máy chọn số float64 gần 0.3 nhất, đó là số <i>nhỏ hơn</i>. Hai vế là hai mẫu bit khác
            nhau 1 ULP, nên phép so sánh bằng trả về <b>false</b>.
          </p>
          <p>
            Không phải lỗi của riêng ngôn ngữ nào: Go, Node.js, Java, C#, Rust (cả C, Python) đều cho cùng kết quả vì cùng dùng
            IEEE 754. Riêng Go: viết thẳng hằng số <code>0.1 + 0.2 == 0.3</code> lại ra <b>true</b>, vì hằng số được tính chính xác
            lúc biên dịch; phải dùng biến <code>float64</code> như trong code.
          </p>
        </>
      ),
      code: `${F}:@eq`,
      log: log.warn('0.1 + 0.2 == 0.3 → false'),
    },
    () => {
      s.sumStage = 3;
    },
  );
  r.step(
    {
      title: 'Xử lý thế nào trong code?',
      note: (
        <ul>
          <li>
            So sánh với sai số cho phép: <code>|a − b| &lt; 1e-9</code> (hoặc sai số tương đối).
          </li>
          <li>
            Tiền tệ: lưu <b>số nguyên</b> đơn vị nhỏ nhất (đồng, cent), hoặc dùng <code>DECIMAL(19,4)</code> trong SQL,{' '}
            <code>BigDecimal</code> trong Java, <code>decimal</code> trong C#, shopspring/decimal (Go), rust_decimal, decimal.js.
          </li>
          <li>Chỉ làm tròn khi hiển thị, không làm tròn ở giữa phép tính.</li>
        </ul>
      ),
      code: `${F}:@cmp`,
      log: log.ok('|a - b| < 1e-9 → true'),
    },
    () => {
      s.sumStage = 4;
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Float = dấu + số mũ (có bias) + phần định trị (bỏ bit 1 ẩn). Số có phần lẻ không phải tổng các luỹ thừa của ½ sẽ bị{' '}
            <b>làm tròn</b> khi lưu, và mỗi phép tính lại làm tròn thêm lần nữa.
          </p>
          <p>
            Thử đổi Inputs: <b>0.375</b> hay <b>−6.25</b> (lưu chính xác), <b>0.3</b> (float32 làm tròn lên, float64 làm tròn xuống), và so sánh float32 với
            float64 để thấy float32 sai số lớn hơn nhiều.
          </p>
        </>
      ),
      log: log.ok(`${raw} → 0x${hex} (${f.name})`),
    },
    () => {
      s.field = 'all';
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const FIELD_TONE = { sign: 'danger', exp: 'kernel', man: 'app' } as const;

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const f = FMT[String(inputs.fmt ?? 'f32')] ?? FMT.f32;
  const raw = String(inputs.value ?? '0.1');
  const is32 = f.total === 32;
  const cw = is32 ? 25 : 12.5;
  const gap = is32 ? 2 : 1.5;
  const x0 = is32 ? 48 : 32;
  const bx = (i: number) => x0 + i * (cw + gap);
  const cellY = 66;
  const cellH = 34;
  const all = (s.sign ?? '-') + (s.exp ?? '-'.repeat(f.e)) + (s.man ?? '-'.repeat(f.m));
  const fieldOf = (i: number): 'sign' | 'exp' | 'man' => (i === 0 ? 'sign' : i <= f.e ? 'exp' : 'man');
  const spans: { k: 'sign' | 'exp' | 'man'; a: number; b: number; label: string }[] = [
    { k: 'sign', a: 0, b: 0, label: 'dấu' },
    { k: 'exp', a: 1, b: f.e, label: `số mũ (${f.e} bit)` },
    { k: 'man', a: f.e + 1, b: f.total - 1, label: `phần định trị / mantissa (${f.m} bit)` },
  ];

  return (
    <Stage label="Biểu diễn số thực IEEE 754">
      <Label x={20} y={30} size={19} weight={700}>
        x = {raw}
      </Label>
      <Label x={940} y={30} size={15} anchor="end" tone="muted">
        {f.name} · 1 + {f.e} + {f.m} bit
      </Label>

      {/* Hàng bit */}
      {spans.map((sp) => {
        const xa = bx(sp.a);
        const xb = bx(sp.b) + cw;
        const on = s.field === sp.k || s.field === 'all';
        return (
          <g key={sp.k} className={`tone-${FIELD_TONE[sp.k]}`}>
            <text
              x={sp.k === 'sign' ? xa : (xa + xb) / 2}
              y={58}
              textAnchor={sp.k === 'sign' ? 'start' : 'middle'}
              fontSize={13}
              fontWeight={on ? 700 : 500}
              style={{ fill: 'var(--tone)' }}
            >
              {sp.label}
            </text>
          </g>
        );
      })}
      {all.split('').map((c, i) => {
        const k = fieldOf(i);
        const on = s.field === k || s.field === 'all';
        const known = c !== '-';
        const hl = k === 'man' && s.manHl.includes(i - f.e - 1);
        return (
          <g key={i} className={`tone-${hl ? 'ok' : FIELD_TONE[k]}`}>
            <rect
              x={bx(i)}
              y={cellY}
              width={cw}
              height={cellH}
              rx={is32 ? 4 : 2}
              style={{
                fill: known && c === '1' ? 'var(--tone-bg)' : 'transparent',
                stroke: 'var(--tone)',
                strokeWidth: hl ? 2.5 : on ? 1.8 : 1,
                strokeDasharray: known ? undefined : '3 3',
                opacity: known ? 1 : 0.5,
                transition: 'all .3s',
              }}
            />
            {known && (
              <text x={bx(i) + cw / 2} y={cellY + (is32 ? 23 : 21)} textAnchor="middle" fontSize={is32 ? 15 : 10} fontWeight={700} className="mono" style={{ fill: c === '1' ? 'var(--tone)' : 'var(--muted)' }}>
                {c}
              </text>
            )}
          </g>
        );
      })}
      {s.decoded.map((d, i) => {
        const sp = spans[i];
        const xa = bx(sp.a);
        const xb = bx(sp.b) + cw;
        return (
          <text key={i} x={i === 0 ? xa + cw / 2 : (xa + xb) / 2} y={122} textAnchor="middle" fontSize={13} className={`mono tone-${FIELD_TONE[sp.k]}`} style={{ fill: 'var(--tone)' }}>
            {d}
          </text>
        );
      })}

      {/* Phần lẻ × 2 */}
      <Box x={20} y={140} w={440} h={232} title="Phần lẻ × 2 liên tiếp" sub="phần nguyên của kết quả = bit tiếp theo" tone="app" active={s.mulHl >= 0} />
      {s.mul.length === 0 && (
        <text x={240} y={270} textAnchor="middle" fontSize={14} style={{ fill: 'var(--muted)' }}>
          (chưa bắt đầu)
        </text>
      )}
      {s.mul.map((m, i) => {
        const y = 210 + i * 20;
        const hl = i === s.mulHl;
        return (
          <g key={i}>
            {hl && <rect x={30} y={y - 15} width={420} height={20} rx={5} className="tone-app" style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />}
            <text x={42} y={y} fontSize={13} className="mono">
              {m.text}
            </text>
            <text x={330} y={y} fontSize={13} style={{ fill: 'var(--muted)' }}>
              → bit
            </text>
            <text x={378} y={y} fontSize={14} fontWeight={700} className={`mono tone-${m.bit ? 'ok' : 'muted'}`} style={{ fill: 'var(--tone)' }}>
              {m.bit}
            </text>
          </g>
        );
      })}
      {s.mulNote && (
        <text x={440} y={364} textAnchor="end" fontSize={14} fontWeight={700} className={s.mulNote.startsWith('kết') ? 'tone-ok' : 'tone-danger'} style={{ fill: 'var(--tone)' }}>
          {s.mulNote}
        </text>
      )}

      {/* Chuẩn hoá */}
      <Box x={480} y={140} w={460} h={232} title="Chuẩn hoá & làm tròn" tone="kernel" />
      {s.lines.map((l, i) => (
        <text
          key={i}
          x={494}
          y={200 + i * 26}
          fontSize={13}
          fontWeight={l.tone && l.tone !== 'muted' ? 700 : 500}
          className={`mono ${l.tone ? `tone-${l.tone}` : ''}`}
          style={{ fill: l.tone === 'muted' ? 'var(--muted)' : l.tone ? 'var(--tone)' : 'var(--text)' }}
        >
          {l.text}
        </text>
      ))}

      {/* Dưới cùng */}
      {s.bottom === 'none' && (
        <>
          <Box x={20} y={388} w={920} h={142} title="Giá trị thật được lưu" tone="muted" dashed />
          <text x={480} y={470} textAnchor="middle" fontSize={14} style={{ fill: 'var(--muted)' }}>
            (sau khi ghép đủ 3 phần)
          </text>
        </>
      )}
      {s.bottom === 'stored' && (
        <>
          <Box x={20} y={388} w={920} h={142} title="Giá trị thật được lưu" tone="dns" />
          {s.blines.map((l, i) => (
            <text
              key={i}
              x={40}
              y={446 + i * 26}
              fontSize={14}
              fontWeight={l.tone && l.tone !== 'muted' ? 700 : 500}
              className={`mono ${l.tone ? `tone-${l.tone}` : ''}`}
              style={{ fill: l.tone === 'muted' ? 'var(--muted)' : l.tone ? 'var(--tone)' : 'var(--text)' }}
            >
              {l.text}
            </text>
          ))}
        </>
      )}
      {s.bottom === 'sum' && <SumLine stage={s.sumStage} />}
    </Stage>
  );
}

function SumLine({ stage }: { stage: number }) {
  const lo = 200;
  const hi = 760;
  const mid = (lo + hi) / 2;
  const y = 470;
  return (
    <>
      <Box x={20} y={388} w={920} h={142} title="0.1 + 0.2 trong float64" tone="dns" />
      <text x={924} y={409} textAnchor="end" fontSize={13} style={{ fill: 'var(--muted)' }}>
        khoảng cách = 1 ULP = 2⁻⁵⁴ ≈ 5.55e−17
      </text>
      <line x1={90} x2={870} y1={y} y2={y} style={{ stroke: 'var(--line-2)', strokeWidth: 2 }} />
      {[lo, hi].map((x, i) => {
        const tone = i === 0 ? (stage >= 3 ? 'app' : 'muted') : stage >= 2 ? 'danger' : 'muted';
        return (
          <g key={i} className={`tone-${tone}`}>
            <line x1={x} x2={x} y1={y - 10} y2={y + 10} style={{ stroke: 'var(--tone)', strokeWidth: 2.5 }} />
            <text x={x} y={y + 26} textAnchor="middle" fontSize={12} fontWeight={700} className="mono" style={{ fill: 'var(--tone)' }}>
              {i === 0 ? '0.29999999999999998890' : '0.30000000000000004441'}
            </text>
            <text x={x} y={y + 44} textAnchor="middle" fontSize={13} style={{ fill: 'var(--tone)' }}>
              {i === 0 ? (stage >= 3 ? '= literal 0.3' : 'float64 gần nhất bên trái') : stage >= 2 ? '= kết quả 0.1 + 0.2' : 'float64 gần nhất bên phải'}
            </text>
          </g>
        );
      })}
      {stage >= 1 && (
        <g className="tone-kernel">
          <circle cx={mid} cy={y} r={6} style={{ fill: 'var(--tone)' }} />
          <text x={mid} y={y - 32} textAnchor="middle" fontSize={12} fontWeight={700} className="mono" style={{ fill: 'var(--tone)' }}>
            tổng chính xác 0.30000000000000001665
          </text>
          <text x={mid} y={y - 16} textAnchor="middle" fontSize={12} style={{ fill: 'var(--tone)' }}>
            {stage >= 2 ? 'đúng giữa hai số → ties to even' : 'không lưu được, phải làm tròn'}
          </text>
        </g>
      )}
      {stage >= 2 && <Wire from={[mid + 10, y + 4]} to={[hi - 8, y + 4]} tone="danger" arrow="end" active bend={-14} />}
      {stage >= 3 && (
        <text x={mid} y={y + 44} textAnchor="middle" fontSize={16} fontWeight={700} className="tone-danger" style={{ fill: 'var(--tone)' }}>
          ≠
        </text>
      )}
    </>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần IEEE 754?</h2>
      <p>
        Số nguyên 64 bit chỉ tới khoảng 9.2 × 10¹⁸ và không có phần lẻ. Khoa học, đồ hoạ, tài chính, máy học cần số từ cực nhỏ (10⁻³⁰⁸)
        tới cực lớn (10³⁰⁸). IEEE 754 dùng ký pháp khoa học nhị phân: đổi một ít độ chính xác lấy một <b>phạm vi khổng lồ</b>, và mọi
        CPU đều tính giống hệt nhau.
      </p>

      <h2>Cách hoạt động</h2>
      <p>
        Giá trị = (−1)<sup>dấu</sup> × 1.định_trị × 2<sup>mũ − bias</sup>
      </p>
      <table>
        <thead>
          <tr>
            <th>Kiểu</th>
            <th>Dấu</th>
            <th>Số mũ</th>
            <th>Định trị</th>
            <th>Bias</th>
            <th>Chữ số thập phân tin cậy</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>float32</td>
            <td>1</td>
            <td>8</td>
            <td>23 (+1 ẩn)</td>
            <td>127</td>
            <td>~7</td>
          </tr>
          <tr>
            <td>float64</td>
            <td>1</td>
            <td>11</td>
            <td>52 (+1 ẩn)</td>
            <td>1023</td>
            <td>~15–17</td>
          </tr>
        </tbody>
      </table>
      <ul>
        <li>Mũ toàn 0: số 0 (±0) và số subnormal (rất gần 0, bỏ bit ẩn).</li>
        <li>Mũ toàn 1: ∞ nếu định trị = 0, NaN nếu khác 0. Vì vậy <code>NaN !== NaN</code>.</li>
        <li>Khoảng cách giữa hai float liền kề (ULP) tăng theo độ lớn: quanh 1 là 2⁻⁵², quanh 10¹⁶ đã là 2.</li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          So sánh bằng <code>==</code> giữa hai số thực đã qua tính toán. Hãy so với sai số cho phép.
        </li>
        <li>
          Lưu tiền bằng <code>FLOAT</code>/<code>DOUBLE</code> trong database. Dùng <code>DECIMAL</code> hoặc số nguyên đơn vị nhỏ nhất.
        </li>
        <li>
          ID lớn trong JSON: JS chỉ giữ chính xác số nguyên tới 2⁵³ − 1 (<code>Number.MAX_SAFE_INTEGER</code>). ID 64 bit (Snowflake,
          Twitter) phải gửi dạng chuỗi.
        </li>
        <li>Cộng nhiều số nhỏ vào một số lớn: các số nhỏ bị "nuốt" mất. Thứ tự cộng ảnh hưởng kết quả.</li>
        <li>
          Lưu timestamp mili giây (~1.7 × 10¹², cần ~41 bit) bằng float32: ULP lúc đó là 2¹⁷ ms ≈ 2 phút. Toạ độ GPS trong float32 chỉ
          còn chính xác cỡ 1 m. float32 chỉ có ~7 chữ số.
        </li>
        <li>
          So với sai số tuyệt đối cố định (<code>1e-9</code>) cho mọi độ lớn: với số cỡ 10⁹, 1e-9 nhỏ hơn cả 1 ULP. Dùng sai số tương
          đối, ví dụ <code>math.isclose(a, b, rel_tol=1e-9)</code>.
        </li>
      </ul>

      <h2>Liên hệ backend</h2>
      <ul>
        <li>
          <b>Tiền:</b> lưu số nguyên đơn vị nhỏ nhất (VND không có phần lẻ, USD có 2 chữ số, KWD có 3) hoặc <code>NUMERIC(19,4)</code>.
          Payment API như Stripe nhận <code>amount: 1999</code> (cent), không nhận 19.99.
        </li>
        <li>
          <b>Làm tròn:</b> Python <code>round(2.5)</code> = 2 (ties-to-even); JS <code>(1.005).toFixed(2)</code> = "1.00" vì 1.005 thật ra
          được lưu là 1.00499999…. Làm tròn tiền bằng <code>Decimal</code>/<code>BigDecimal</code> với chế độ làm tròn ghi rõ.
        </li>
        <li>
          <b>JSON:</b> không có NaN/Infinity (<code>JSON.stringify(NaN)</code> ra <code>null</code>), và số nguyên &gt; 2⁵³ bị làm tròn khi
          <code> JSON.parse</code>. Driver <code>pg</code> của Node trả <code>bigint</code> và <code>numeric</code> dưới dạng chuỗi chính vì
          lý do này.
        </li>
        <li>
          <b>Tổng không ổn định:</b> phép cộng float không có tính kết hợp, nên <code>SUM()</code> trên cột float có thể lệch ở chữ số cuối
          giữa hai lần chạy khi DB cộng song song theo thứ tự khác. Báo cáo tài chính phải dùng <code>numeric</code>.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`python3 -c "from decimal import Decimal; print(Decimal(0.1))"
python3 -c "import struct; print(struct.pack('>d', 0.1).hex())"   # 3fb999999999999a
node -e "console.log(0.1 + 0.2, Number.EPSILON, 2**53 + 1)"
node -e "console.log((1.005).toFixed(2), JSON.parse('9007199254740993'))"  # 1.00 9007199254740992

-- PostgreSQL: so sánh float và numeric
SELECT 0.1::float8 + 0.2::float8 = 0.3::float8;   -- false
SELECT 0.1::numeric + 0.2::numeric = 0.3::numeric; -- true`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/binary-numbers">Số nhị phân</a>, <a href="#/lesson/twos-complement">Bù hai</a>,{' '}
        <a href="#/lesson/logic-gates">Cổng logic & mạch cộng</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'ieee754',
  section: 'arch',
  order: 303,
  level: 'Fresher',
  title: 'Số thực IEEE 754: vì sao 0.1 + 0.2 ≠ 0.3',
  short: 'IEEE 754',
  summary: 'Dấu, số mũ, phần định trị. Xem 0.1 được lưu xấp xỉ ra sao và sai số tích luỹ thế nào.',
  code: [{ name: F, lang: 'go', source: '', variants: FLOAT_BITS, caption: 'Bóc từng bit của một số float' }],
  inputs: [
    {
      key: 'value',
      label: 'Giá trị',
      type: 'select',
      options: [
        { value: '0.1', label: '0.1 (lặp vô hạn)' },
        { value: '0.3', label: '0.3 (lặp vô hạn)' },
        { value: '0.375', label: '0.375 = 3/8 (chính xác)' },
        { value: '5.75', label: '5.75 (chính xác)' },
        { value: '-6.25', label: '−6.25 (số âm)' },
      ],
    },
    {
      key: 'fmt',
      label: 'Định dạng',
      type: 'select',
      options: [
        { value: 'f32', label: 'float32 (float)' },
        { value: 'f64', label: 'float64 (double, number của JS)' },
      ],
    },
  ],
  defaults: { value: '0.1', fmt: 'f32' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'danger', label: 'Bit dấu / sai số' },
    { tone: 'kernel', label: 'Số mũ' },
    { tone: 'app', label: 'Phần định trị' },
    { tone: 'ok', label: 'Bit đổi do làm tròn' },
  ],
};

export default lesson;
