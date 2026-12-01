import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Op = 'encode' | 'cut' | 'mojibake' | 'normalize';

interface Line {
  t: string;
  tone?: Tone;
}

interface Panel {
  title: string;
  tone: Tone;
  head?: string[];
  rows?: string[][];
  hl?: number[];
  lines?: Line[];
}

interface Col {
  glyph: string;
  cp: string;
  bytes: string[];
  units: string[];
  tone: Tone;
  g: number;
}

interface S {
  op: Op;
  text: string;
  cols: Col[];
  known: boolean[];
  showCp: boolean;
  /** Hàng thứ ba dưới UTF-8: code unit UTF-16 hoặc ký tự đọc theo Windows-1252. */
  third: 'units' | 'latin' | null;
  latin: string[];
  /** Hàng NFD (chỉ thao tác chuẩn hoá). */
  nfd: Col[] | null;
  nfdLabel: string;
  graph: boolean;
  hlCols: number[];
  hlNfd: number[];
  hlBytes: number[];
  hlUnits: number[];
  badBytes: number[];
  cut: number | null;
  cutTone: Tone;
  banner: Line | null;
  left: Panel;
  right: Panel;
}

const SAMPLES: Record<string, string> = {
  viet: 'Việt',
  cafe: 'café',
  hanoi: 'Hà Nội 😀',
  pho: 'Phở 🇻🇳',
};
const OPS: Op[] = ['encode', 'cut', 'mojibake', 'normalize'];
const OP_LABEL: Record<Op, string> = {
  encode: 'mã hoá & đếm độ dài',
  cut: 'cắt theo byte',
  mojibake: 'đọc sai bảng mã',
  normalize: 'chuẩn hoá NFC / NFD',
};
const COL_TONES: Tone[] = ['app', 'net', 'dns', 'hw'];

/* ---------------- Mã hoá (tự viết để hiện được từng bit) ---------------- */

interface CPInfo {
  ch: string;
  cp: number;
  bytes: number[];
  units: number[];
  g: number;
}

function utf8(cp: number): number[] {
  if (cp < 0x80) return [cp];
  if (cp < 0x800) return [0xc0 | (cp >> 6), 0x80 | (cp & 63)];
  if (cp < 0x10000) return [0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63)];
  return [0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63)];
}
function utf16(cp: number): number[] {
  if (cp < 0x10000) return [cp];
  const v = cp - 0x10000;
  return [0xd800 + (v >> 10), 0xdc00 + (v & 0x3ff)];
}
const isMark = (cp: number) => cp >= 0x300 && cp <= 0x36f;
const isRI = (cp: number) => cp >= 0x1f1e6 && cp <= 0x1f1ff;

function analyze(str: string): CPInfo[] {
  const out: CPInfo[] = [];
  let g = -1;
  let riRun = 0;
  for (const ch of str) {
    const cp = ch.codePointAt(0) ?? 0;
    const ri = isRI(cp);
    if (out.length > 0 && isMark(cp)) {
      // dấu tổ hợp dính vào ký tự đứng trước
    } else if (ri && riRun % 2 === 1) {
      // chữ cái vùng thứ hai ghép với chữ thứ nhất thành một lá cờ
    } else g++;
    riRun = ri ? riRun + 1 : 0;
    out.push({ ch, cp, bytes: utf8(cp), units: utf16(cp), g });
  }
  return out;
}

const hex2 = (b: number) => b.toString(16).toUpperCase().padStart(2, '0');
const hex4 = (u: number) => u.toString(16).toUpperCase().padStart(4, '0');
const uplus = (cp: number) => 'U+' + hex4(cp);
const bin8 = (b: number) => b.toString(2).padStart(8, '0');

function glyphOf(c: CPInfo): string {
  if (c.ch === ' ') return '␣';
  if (isMark(c.cp)) return '◌' + c.ch;
  return c.ch;
}

function toCols(infos: CPInfo[]): Col[] {
  return infos.map((c, i) => ({
    glyph: glyphOf(c),
    cp: uplus(c.cp),
    bytes: c.bytes.map(hex2),
    units: c.units.map(hex4),
    tone: COL_TONES[i % COL_TONES.length],
    g: c.g,
  }));
}

/** Windows-1252: 0x80–0x9F là ký tự riêng, 5 byte không được định nghĩa. */
const CP1252_HI: Record<number, string> = {
  0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…', 0x86: '†', 0x87: '‡', 0x88: 'ˆ', 0x89: '‰', 0x8a: 'Š',
  0x8b: '‹', 0x8c: 'Œ', 0x8e: 'Ž', 0x91: '‘', 0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—',
  0x98: '˜', 0x99: '™', 0x9a: 'š', 0x9b: '›', 0x9c: 'œ', 0x9e: 'ž', 0x9f: 'Ÿ',
};
function cp1252(b: number): string {
  if (b < 0x80 || b >= 0xa0) return String.fromCharCode(b);
  return CP1252_HI[b] ?? '?';
}
const latinShow = (ch: string) => (ch === ' ' ? 'nbsp' : ch === ' ' ? '␣' : ch);

const MARK_NAME: Record<number, string> = {
  0x300: 'dấu huyền',
  0x301: 'dấu sắc',
  0x302: 'dấu mũ ^',
  0x303: 'dấu ngã',
  0x306: 'dấu trăng ˘',
  0x309: 'dấu hỏi',
  0x31b: 'dấu móc (ơ, ư)',
  0x323: 'dấu nặng',
};

/* ---------------- Code ---------------- */

const TEXT: CodeFile['variants'] = {
  go: {
    file: 'text.go',
    source: `// text.go: đếm và cắt chuỗi UTF-8 an toàn
package text

import (
	"fmt"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/rivo/uniseg"
	"golang.org/x/text/encoding/charmap"
	"golang.org/x/text/unicode/norm"
)

func Inspect(input string, limit int) {
	s := norm.NFC.String(input)              // chuẩn hoá trước khi lưu/so sánh «nfc»
	b := []byte(s)                           // string Go vốn là dãy byte UTF-8 «src»
	nBytes := len(s)                         // số BYTE «bytes»
	nUnits := len(utf16.Encode([]rune(s)))   // số code unit UTF-16 «units»
	nRunes := utf8.RuneCountInString(s)      // số code point (rune) «runes»
	nChars := uniseg.GraphemeClusterCount(s) // số ký tự người thấy «graphemes»

	bad := string(b[:limit])                 // cắt theo byte: có thể rơi giữa ký tự «cut»
	n := limit
	for n > 0 && n < len(b) && !utf8.RuneStart(b[n]) { «safecut»
		n-- // b[n] là 10xxxxxx: lùi về đầu ký tự «safecut»
	}
	safe := s[:n]                            // luôn là UTF-8 hợp lệ «safecut»

	wrong, _ := charmap.Windows1252.NewDecoder().Bytes(b) // đọc nhầm bảng mã «decode»
	fmt.Println(nBytes, nUnits, nRunes, nChars, bad, safe, string(wrong))
}
`,
  },
  node: {
    file: 'text.ts',
    source: `// text.ts: đếm và cắt chuỗi (string JS = dãy code unit UTF-16)
export function inspect(input: string, limit: number) {
  const s = input.normalize("NFC");                  // chuẩn hoá trước khi lưu/so sánh «nfc»
  const b = Buffer.from(s, "utf8");                  // mã hoá ra byte UTF-8 «src»
  const nBytes = b.length;                           // số BYTE «bytes»
  const nUnits = s.length;                           // số code unit: "😀".length === 2 «units»
  const nCodePoints = [...s].length;                 // số code point «runes»
  const seg = new Intl.Segmenter("vi", { granularity: "grapheme" }); «graphemes»
  const nChars = [...seg.segment(s)].length;         // số ký tự người thấy «graphemes»

  const bad = b.subarray(0, limit).toString("utf8"); // cắt theo byte → có thể ra "�" «cut»
  let n = limit;
  while (n > 0 && n < b.length && (b[n] & 0xc0) === 0x80) n--; // 10xxxxxx: lùi «safecut»
  const safe = b.subarray(0, n).toString("utf8");    // luôn hợp lệ «safecut»

  const wrong = new TextDecoder("windows-1252").decode(b); // đọc nhầm bảng mã «decode»
  return { nBytes, nUnits, nCodePoints, nChars, bad, safe, wrong };
}
`,
  },
  java: {
    file: 'TextInspector.java',
    source: `// TextInspector.java: đếm và cắt chuỗi (String Java = dãy char UTF-16)
static void inspect(String input, int limit) {
    String s = Normalizer.normalize(input, Normalizer.Form.NFC);  // chuẩn hoá «nfc»
    byte[] b = s.getBytes(StandardCharsets.UTF_8);                // mã hoá ra byte UTF-8 «src»
    int nBytes = b.length;                                        // số BYTE «bytes»
    int nUnits = s.length();                                      // số char UTF-16 «units»
    int nCodePoints = s.codePointCount(0, s.length());            // số code point «runes»
    BreakIterator it = BreakIterator.getCharacterInstance();      // JDK 20+: theo grapheme «graphemes»
    it.setText(s);
    int nChars = 0;
    while (it.next() != BreakIterator.DONE) nChars++;             // số ký tự người thấy «graphemes»

    String bad = new String(b, 0, limit, StandardCharsets.UTF_8); // cắt theo byte → "�" «cut»
    int n = limit;
    while (n > 0 && n < b.length && (b[n] & 0xC0) == 0x80) n--;   // 10xxxxxx: lùi «safecut»
    String safe = new String(b, 0, n, StandardCharsets.UTF_8);    // luôn hợp lệ «safecut»

    String wrong = new String(b, Charset.forName("windows-1252")); // đọc nhầm bảng mã «decode»
}
`,
  },
  csharp: {
    file: 'TextInspector.cs',
    source: `// TextInspector.cs: đếm và cắt chuỗi (string .NET = dãy char UTF-16)
using System.Globalization;
using System.Linq;
using System.Text;

static void Inspect(string input, int limit)
{
    string s = input.Normalize(NormalizationForm.FormC);          // chuẩn hoá «nfc»
    byte[] b = Encoding.UTF8.GetBytes(s);                         // mã hoá ra byte UTF-8 «src»
    int nBytes = b.Length;                                        // số BYTE «bytes»
    int nUnits = s.Length;                                        // số char UTF-16 «units»
    int nCodePoints = s.EnumerateRunes().Count();                 // số code point (Rune) «runes»
    int nChars = new StringInfo(s).LengthInTextElements;          // .NET 5+: grapheme «graphemes»

    string bad = Encoding.UTF8.GetString(b, 0, limit);            // cắt theo byte → "�" «cut»
    int n = limit;
    while (n > 0 && n < b.Length && (b[n] & 0xC0) == 0x80) n--;   // 10xxxxxx: lùi «safecut»
    string safe = Encoding.UTF8.GetString(b, 0, n);               // luôn hợp lệ «safecut»

    Encoding.RegisterProvider(CodePagesEncodingProvider.Instance); // .NET Core cần thêm bảng 1252 «decode»
    string wrong = Encoding.GetEncoding(1252).GetString(b);       // đọc nhầm bảng mã «decode»
}
`,
  },
  rust: {
    file: 'text.rs',
    source: `// text.rs: đếm và cắt chuỗi (String Rust luôn là UTF-8 hợp lệ)
use unicode_normalization::UnicodeNormalization;
use unicode_segmentation::UnicodeSegmentation;

pub fn inspect(input: &str, limit: usize) {
    let s: String = input.nfc().collect();          // chuẩn hoá «nfc»
    let b = s.as_bytes();                           // byte UTF-8 có sẵn «src»
    let n_bytes = s.len();                          // số BYTE «bytes»
    let n_units = s.encode_utf16().count();         // số code unit UTF-16 «units»
    let n_code_points = s.chars().count();          // số code point (char) «runes»
    let n_chars = s.graphemes(true).count();        // số ký tự người thấy «graphemes»

    // &s[..limit] sẽ panic nếu limit rơi giữa một ký tự «cut»
    let bad = String::from_utf8_lossy(&b[..limit]); // cắt theo byte → "�" «cut»
    let mut n = limit.min(s.len());
    while !s.is_char_boundary(n) { «safecut»
        n -= 1;                                     // lùi về đầu ký tự «safecut»
    }
    let safe = &s[..n];                             // luôn hợp lệ «safecut»

    let (wrong, _, _) = encoding_rs::WINDOWS_1252.decode(b); // đọc nhầm bảng mã «decode»
    println!("{n_bytes} {n_units} {n_code_points} {n_chars} {bad} {safe} {wrong}");
}
`,
  },
};

const SQL = `-- encoding.sql (PostgreSQL): DB tạo với ENCODING 'UTF8'
SHOW server_encoding;              -- UTF8
SHOW client_encoding;              -- driver phải gửi đúng UTF8
CREATE TABLE users (
  name varchar(20) NOT NULL        -- 20 KÝ TỰ (code point), không phải 20 byte
);
SELECT name, length(name) AS chars, octet_length(name) AS bytes
FROM users;                        -- 'Việt': chars = 4, bytes = 6
-- Chuẩn hoá NFC khi ghi, dọn dữ liệu cũ (PostgreSQL 13+)
INSERT INTO users (name) VALUES (normalize($1, NFC));
UPDATE users SET name = normalize(name, NFC)
WHERE name IS NOT NFC NORMALIZED;
-- MySQL: utf8 = utf8mb3, tối đa 3 byte/ký tự → emoji lỗi 1366
-- MySQL: ALTER TABLE users CONVERT TO CHARACTER SET utf8mb4;
`;

/* ---------------- Kịch bản ---------------- */

const L = (t: string, tone?: Tone): Line => ({ t, tone });

function bitLines(c: CPInfo): Line[] {
  const n = c.bytes.length;
  const payload = [7, 11, 16, 21][n - 1];
  const bin = c.cp.toString(2).padStart(payload, '0');
  const groups = [[7], [5, 6], [4, 6, 6], [3, 6, 6, 6]][n - 1];
  const parts: string[] = [];
  let k = 0;
  for (const g of groups) {
    parts.push(bin.slice(k, k + g));
    k += g;
  }
  const pattern = ['0xxxxxxx', '110xxxxx 10xxxxxx', '1110xxxx 10xxxxxx 10xxxxxx', '11110xxx 10xxxxxx 10xxxxxx 10xxxxxx'][n - 1];
  return [
    L(`${glyphOf(c)} = ${uplus(c.cp)} = ${bin} (${payload} bit)`),
    L(`mẫu ${n} byte: ${pattern}`, 'muted'),
    L(`chia bit:     ${parts.join(' ')}`),
    L(`ghép tiền tố: ${c.bytes.map(bin8).join(' ')}`, 'kernel'),
    L(`= hex:        ${c.bytes.map(hex2).join(' ')}`, 'ok'),
  ];
}

function build(inputs: Record<string, unknown>) {
  const sk = String(inputs.text ?? 'viet');
  const str = (SAMPLES[sk] ?? SAMPLES.viet).normalize('NFC');
  const op: Op = OPS.includes(inputs.op as Op) ? (inputs.op as Op) : 'encode';

  const cps = analyze(str);
  const starts: number[] = [];
  let acc = 0;
  for (const c of cps) {
    starts.push(acc);
    acc += c.bytes.length;
  }
  const allBytes = cps.flatMap((c) => c.bytes);
  const nB = allBytes.length;
  const nCp = cps.length;
  const nU = cps.reduce((a, c) => a + c.units.length, 0);
  const nG = cps.length ? cps[cps.length - 1].g + 1 : 0;
  const ascii = cps.map((c, i) => (c.cp < 0x80 ? i : -1)).filter((i) => i >= 0);
  const nonAscii = cps.map((c, i) => (c.cp >= 0x80 ? i : -1)).filter((i) => i >= 0);
  const astral = cps.findIndex((c) => c.cp >= 0x10000);
  const four = cps.findIndex((c) => c.bytes.length === 4);
  const colBytes = (i: number) => cps[i].bytes.map((_, k) => starts[i] + k);
  const asciiShow = ascii
    .filter((i) => cps[i].ch !== ' ')
    .map((i) => cps[i].ch)
    .filter((ch, i, a) => a.indexOf(ch) === i);

  const r = recorder<S>({
    op,
    text: str,
    cols: toCols(cps),
    known: cps.map(() => false),
    showCp: false,
    third: null,
    latin: [],
    nfd: null,
    nfdLabel: 'NFD',
    graph: false,
    hlCols: [],
    hlNfd: [],
    hlBytes: [],
    hlUnits: [],
    badBytes: [],
    cut: null,
    cutTone: 'danger',
    banner: null,
    left: { title: '', tone: 'muted', lines: [] },
    right: { title: '', tone: 'muted', lines: [] },
  });
  const s = r.state;
  const clearHl = () => {
    s.hlCols = [];
    s.hlNfd = [];
    s.hlBytes = [];
    s.hlUnits = [];
  };

  /* ---------- Phần chung: từ ký tự tới byte UTF-8 ---------- */
  r.step(
    {
      title: 'Người thấy chữ, máy chỉ thấy byte',
      note: (
        <>
          <p>
            Bạn thấy chuỗi <b>"{str}"</b> trên màn hình. Nhưng RAM, ổ đĩa và dây mạng chỉ chứa <b>byte</b>: những số từ 0 tới 255
            (8 bit, bài <a href="#/lesson/binary-numbers">Số nhị phân</a>). Chữ "ệ" hay "😀" không tự nằm trong byte được.
          </p>
          <p>
            Vì vậy hai bên phải thống nhất một quy ước: ký tự nào ứng với dãy byte nào. Quy ước đó gọi là <b>bảng mã</b>{' '}
            (character encoding). Câu hỏi của bài: chuỗi này tốn bao nhiêu byte, và vì sao câu trả lời không đơn giản là "số chữ".
          </p>
        </>
      ),
      log: log.app(`s = "${str}"`),
    },
    () => {
      s.left = {
        title: 'Hai góc nhìn',
        tone: 'app',
        lines: [L(`màn hình:  ${str}`), L('RAM / đĩa / mạng:  ?? ?? ?? ?? …', 'muted'), L('mỗi byte: một số 0…255 (8 bit)', 'muted')],
      };
      s.right = {
        title: 'Câu hỏi',
        tone: 'kernel',
        lines: [L(`"${str}" tốn bao nhiêu byte?`), L(`đếm bằng mắt: ${nG} ký tự`, 'muted'), L('nhưng máy không đếm bằng mắt…', 'muted')],
      };
    },
  );

  const asciiRows: string[][] = [
    ['A', '65', '0x41', '0100 0001'],
    ['a', '97', '0x61', '0110 0001'],
    ['0', '48', '0x30', '0011 0000'],
    ['␣ (space)', '32', '0x20', '0010 0000'],
  ];
  for (const ch of asciiShow.slice(0, 2)) {
    if (asciiRows.some((row) => row[0] === ch)) continue;
    const v = ch.charCodeAt(0);
    asciiRows.push([ch, String(v), '0x' + hex2(v), bin8(v).replace(/(\d{4})/, '$1 ')]);
  }
  r.step(
    {
      title: 'ASCII: 128 ký tự đầu tiên, mỗi ký tự 1 byte',
      note: (
        <>
          <p>
            Bảng mã đầu tiên được dùng rộng rãi là <b>ASCII</b> (1963): 7 bit, tức 2⁷ = <b>128</b> ký tự gồm chữ Latin không dấu, chữ
            số, dấu câu và vài ký tự điều khiển như xuống dòng (10). Chữ "A" là 65 = 0x41, chữ "a" là 97 = 0x61.
          </p>
          <p>
            Các ký tự ASCII trong chuỗi ({asciiShow.join(', ') || 'không có'}{ascii.some((i) => cps[i].ch === ' ') ? ', dấu cách' : ''})
            đã có byte ngay. Còn {nonAscii.map((i) => cps[i].ch).join(', ')} thì ASCII không có chỗ: 128 ô đã hết.
          </p>
        </>
      ),
      log: log.os(`ASCII: ${ascii.length}/${nCp} ký tự có sẵn mã`),
    },
    () => {
      ascii.forEach((i) => (s.known[i] = true));
      s.hlCols = [...ascii];
      s.left = { title: 'Bảng ASCII (trích)', tone: 'muted', head: ['ký tự', 'thập phân', 'hex', 'nhị phân'], rows: asciiRows.slice(0, 6) };
      s.right = {
        title: 'ASCII',
        tone: 'kernel',
        lines: [
          L('7 bit → 2⁷ = 128 ký tự'),
          L('bit cao nhất của byte luôn là 0'),
          L('dạng byte: 0xxxxxxx', 'kernel'),
          L(`chưa có mã: ${nonAscii.map((i) => cps[i].ch).join(' ')}`, 'danger'),
        ],
      };
    },
  );

  r.step(
    {
      title: 'Thời loạn bảng mã: mỗi nước một kiểu',
      note: (
        <>
          <p>
            Bit thứ 8 còn trống nên mỗi vùng tự dùng 128 ô còn lại theo cách riêng. Cùng byte <code>0xE9</code>: Tây Âu
            (Windows-1252) đọc là "é", Nga (Windows-1251) đọc là "й", Hy Lạp (Windows-1253) đọc là "ι".
          </p>
          <p>
            Tiếng Việt có tới 134 chữ cái có dấu (67 thường + 67 hoa), không vừa 128 ô, nên từng có hàng loạt bảng mã: TCVN3 (ABC),
            VNI, VISCII, Windows-1258. File gõ bằng VNI mở bằng phông TCVN3 là ra chữ rác. Byte không tự mang theo "tôi thuộc bảng mã
            nào": người đọc phải đoán.
          </p>
        </>
      ),
      log: log.warn('0xE9 = é (1252) = й (1251) = ι (1253)'),
    },
    () => {
      s.hlCols = [];
      s.left = {
        title: 'Cùng một byte 0xE9',
        tone: 'danger',
        head: ['bảng mã', 'vùng', 'đọc ra'],
        rows: [
          ['Windows-1252', 'Tây Âu', 'é'],
          ['Windows-1251', 'Nga', 'й'],
          ['Windows-1253', 'Hy Lạp', 'ι'],
        ],
      };
      s.right = {
        title: 'Tiếng Việt trước Unicode',
        tone: 'kernel',
        lines: [L('TCVN3 (ABC), VNI, VISCII, CP1258…'), L('mỗi bảng đặt chữ có dấu một chỗ khác'), L('gửi sai bảng mã → chữ rác', 'danger'), L('cần MỘT bảng cho mọi chữ viết', 'ok')],
      };
    },
  );

  const cpRows = [...nonAscii, ...ascii.filter((i) => cps[i].ch !== ' ')]
    .filter((i, k, a) => a.findIndex((j) => cps[j].ch === cps[i].ch) === k)
    .slice(0, 5)
    .sort((a, b) => a - b)
    .map((i) => [glyphOf(cps[i]), uplus(cps[i].cp), String(cps[i].cp)]);
  r.step(
    {
      title: 'Unicode: mỗi ký tự một số hiệu (code point)',
      note: (
        <>
          <p>
            <b>Unicode</b> giải quyết bằng cách đánh số <i>mọi</i> ký tự của mọi chữ viết. Số hiệu đó gọi là <b>code point</b>, viết
            dạng <code>U+</code> và hex: "A" là U+0041, "ệ" là U+1EC7, "😀" là U+1F600. Không gian số đi từ U+0000 tới U+10FFFF (khoảng
            1,1 triệu chỗ), hiện đã gán gần 160 nghìn ký tự.
          </p>
          <p>
            128 code point đầu tiên trùng y hệt ASCII. Chữ Việt có dấu được xếp sẵn ở khối U+1EA0…U+1EF9 (cùng vài chữ Latin như à, é ở
            U+00xx). Nhưng chú ý: code point chỉ là một <i>con số</i>, chưa nói gì tới việc lưu số đó bằng mấy byte.
          </p>
        </>
      ),
      log: log.os(cps.map((c) => uplus(c.cp)).join(' ')),
    },
    () => {
      s.showCp = true;
      s.hlCols = [...nonAscii];
      s.left = { title: 'Code point của chuỗi', tone: 'dns', head: ['ký tự', 'code point', 'thập phân'], rows: cpRows };
      s.right = {
        title: 'Unicode',
        tone: 'dns',
        lines: [L('U+0000 … U+10FFFF  (~1,1 triệu chỗ)'), L('đã gán: gần 160 000 ký tự'), L('U+0000…U+007F trùng ASCII'), L('code point = con số, chưa phải byte', 'kernel')],
      };
    },
  );

  const used = new Set(cps.map((c) => c.bytes.length));
  r.step(
    {
      title: 'Từ con số tới byte: UTF-8',
      note: (
        <>
          <p>
            Cách thẳng thắn nhất là lưu mỗi code point bằng 4 byte (UTF-32). Nhưng khi đó "{str}" tốn {nCp * 4} byte, và mọi file ASCII
            phình gấp 4. <b>UTF-8</b> chọn cách thông minh hơn: độ dài thay đổi từ <b>1 tới 4 byte</b> tuỳ độ lớn của code point.
          </p>
          <p>
            Byte đầu báo trước độ dài bằng số bit 1 ở đầu: <code>0</code> là 1 byte, <code>110</code> là 2, <code>1110</code> là 3,{' '}
            <code>11110</code> là 4. Các byte theo sau luôn bắt đầu bằng <code>10</code>. Hơn 98% website ngày nay dùng UTF-8.
          </p>
        </>
      ),
      log: log.os(`UTF-32 sẽ tốn ${nCp * 4} byte; UTF-8 tốn 1–4 byte/ký tự`),
    },
    () => {
      s.hlCols = [];
      s.left = {
        title: 'Luật UTF-8',
        tone: 'kernel',
        head: ['code point', 'byte', 'mẫu bit'],
        rows: [
          ['U+0000–007F', '1', '0xxxxxxx'],
          ['U+0080–07FF', '2', '110xxxxx 10xxxxxx'],
          ['U+0800–FFFF', '3', '1110xxxx 10xxxxxx ×2'],
          ['U+10000–10FFFF', '4', '11110xxx 10xxxxxx ×3'],
        ],
        hl: [1, 2, 3, 4].map((n, i) => (used.has(n) ? i : -1)).filter((i) => i >= 0),
      };
      s.right = {
        title: 'Vì sao không 4 byte cho gọn?',
        tone: 'muted',
        lines: [L(`UTF-32: "${str}" = ${nCp} × 4 = ${nCp * 4} byte`), L('file ASCII phình gấp 4', 'danger'), L('UTF-8: ASCII vẫn 1 byte', 'ok'), L('chữ hiếm hơn → nhiều byte hơn', 'ok')],
      };
    },
  );

  if (ascii.length) {
    const a = ascii.find((i) => cps[i].ch !== ' ') ?? ascii[0];
    r.step(
      {
        title: `Ký tự ASCII: "${cps[a].ch}" vẫn đúng 1 byte`,
        note: (
          <p>
            "{cps[a].ch}" = {uplus(cps[a].cp)} &lt; U+0080 nên dùng mẫu 1 byte <code>0xxxxxxx</code>: byte UTF-8 chính là mã ASCII{' '}
            <code>0x{hex2(cps[a].cp)}</code>. Nhờ vậy mọi file ASCII cũ cũng là file UTF-8 hợp lệ, không cần chuyển đổi gì. Đây là lý
            do UTF-8 thắng thế.
          </p>
        ),
        code: 'text:@src',
        log: log.app(`'${cps[a].ch}' ${uplus(cps[a].cp)} → ${hex2(cps[a].cp)}`),
      },
      () => {
        s.hlCols = [a];
        s.hlBytes = [starts[a]];
        s.left = { title: `Mã hoá "${cps[a].ch}"`, tone: 'kernel', lines: bitLines(cps[a]) };
        s.right = { title: 'Tương thích ASCII', tone: 'ok', lines: [L('code point < 128 → 1 byte'), L('byte = mã ASCII cũ'), L('file ASCII = file UTF-8 hợp lệ', 'ok')] };
      },
    );
  }

  nonAscii.forEach((i, k) => {
    const c = cps[i];
    const n = c.bytes.length;
    const first = k === 0;
    const sameLenBefore = nonAscii.slice(0, k).some((j) => cps[j].bytes.length === n);
    r.step(
      {
        title: `"${glyphOf(c)}" ${uplus(c.cp)} → ${n} byte: ${c.bytes.map(hex2).join(' ')}`,
        note: sameLenBefore ? (
          <p>
            Tương tự: {uplus(c.cp)} nằm trong khoảng {n} byte, tách bit theo mẫu rồi gắn tiền tố, được <b>{c.bytes.map(hex2).join(' ')}</b>.
            {isRI(c.cp) ? ' Đây là chữ cái vùng thứ hai; một mình nó cũng chỉ là một chữ cái, chưa phải cờ.' : ''}
          </p>
        ) : (
          <>
            <p>
              {uplus(c.cp)} {n === 2 ? 'nằm trong U+0080–07FF' : n === 3 ? 'nằm trong U+0800–FFFF' : 'lớn hơn U+FFFF'} nên cần{' '}
              <b>{n} byte</b>. Viết code point ra nhị phân đủ {[7, 11, 16, 21][n - 1]} bit, chia thành các nhóm theo mẫu, rồi gắn tiền tố:
              byte đầu <code>{['0', '110', '1110', '11110'][n - 1]}</code>, các byte sau <code>10</code>.
            </p>
            <p>
              {first ? 'Byte đầu nói "tôi mở đầu một ký tự dài ' + n + ' byte", các byte sau nói "tôi là phần tiếp theo". ' : ''}
              {isRI(c.cp)
                ? 'Cờ 🇻🇳 không có code point riêng: nó là 2 "chữ cái vùng" 🇻 (V) và 🇳 (N) đặt cạnh nhau, mỗi chữ 4 byte.'
                : n === 4
                  ? 'Emoji nằm ngoài vùng 65 536 ký tự đầu (BMP) nên luôn tốn 4 byte UTF-8.'
                  : `Chữ "${c.ch}" tốn ${n} byte trong khi chữ không dấu chỉ 1 byte: văn bản tiếng Việt UTF-8 thường dài hơn số ký tự khoảng 30–50%.`}
            </p>
          </>
        ),
        code: 'text:@src',
        log: log.app(`'${c.ch}' ${uplus(c.cp)} → ${c.bytes.map(hex2).join(' ')}`),
      },
      () => {
        s.known[i] = true;
        s.hlCols = [i];
        s.hlBytes = colBytes(i);
        s.left = { title: `Mã hoá "${glyphOf(c)}"`, tone: 'kernel', lines: bitLines(c) };
        s.right = {
          title: 'Đọc byte',
          tone: 'muted',
          lines: [
            L(`${hex2(c.bytes[0])} = ${bin8(c.bytes[0])}: đầu, dài ${n} byte`, 'kernel'),
            ...c.bytes.slice(1).map((b) => L(`${hex2(b)} = ${bin8(b)}: byte tiếp (10…)`, 'muted')),
          ],
        };
      },
    );
  });

  const sumRows: string[][] = nonAscii
    .filter((i, k, a) => a.findIndex((j) => cps[j].cp === cps[i].cp) === k)
    .slice(0, 4)
    .map((i) => [glyphOf(cps[i]), uplus(cps[i].cp), cps[i].bytes.map(hex2).join(' ')]);
  if (ascii.length) sumRows.push([`ASCII ×${ascii.length}`, '< U+0080', '1 byte mỗi ký tự']);
  r.step(
    {
      title: `Cả chuỗi: ${nCp} code point → ${nB} byte`,
      note: (
        <>
          <p>
            "{str}" có {nCp} code point nhưng tốn <b>{nB} byte</b> UTF-8. Các byte cùng màu thuộc cùng một ký tự.
          </p>
          <p>
            Tính chất quan trọng nhất: chỉ nhìn <i>một byte bất kỳ</i> cũng biết nó là byte đầu (<code>0…</code>, <code>11…</code>) hay
            byte tiếp theo (<code>10…</code>). Nhảy vào giữa dữ liệu, lùi vài byte là tìm được đầu ký tự. Nhờ vậy UTF-8 tự đồng bộ được
            khi lỗi, và ta cắt chuỗi an toàn được.
          </p>
        </>
      ),
      code: 'text:@src',
      log: log.ok(`utf8("${str}") = ${allBytes.map(hex2).join(' ')} (${nB} byte)`),
    },
    () => {
      s.known = cps.map(() => true);
      clearHl();
      s.left = { title: 'Tóm tắt mã hoá', tone: 'kernel', head: ['ký tự', 'code point', 'byte UTF-8'], rows: sumRows };
      s.right = {
        title: 'Nhìn 1 byte là biết vai trò',
        tone: 'ok',
        lines: [L('0xxxxxxx  ký tự 1 byte'), L('110/1110/11110…  đầu ký tự dài'), L('10xxxxxx  byte tiếp theo', 'kernel'), L(`tổng: ${nCp} code point = ${nB} byte`, 'ok')],
      };
    },
  );

  /* ---------- Thao tác riêng ---------- */
  if (op === 'encode') buildEncode();
  else if (op === 'cut') buildCut();
  else if (op === 'mojibake') buildMojibake();
  else buildNormalize();

  return r.frames;

  /* ===== Mã hoá & đếm ===== */
  function buildEncode() {
    const lenRows: string[][] = [];
    const unitList = cps.map((c) => `${glyphOf(c)}=${c.units.map(hex4).join(' ')}`);
    r.step(
      {
        title: 'UTF-16: chuỗi trong RAM của Java, JS, C#',
        note: (
          <>
            <p>
              UTF-8 là chuẩn để <b>lưu và gửi</b>. Nhưng bên trong RAM, Java, JavaScript và C# giữ string bằng <b>UTF-16</b>: mỗi đơn vị
              (code unit) dài 16 bit = 2 byte. Ký tự nào ≤ U+FFFF (vùng BMP, gồm gần hết chữ viết thông dụng) vừa đúng 1 code unit.
            </p>
            <p>
              Go và Rust thì khác: string của chúng chính là dãy byte UTF-8. Vì vậy cùng một câu hỏi "chuỗi dài bao nhiêu" mà mỗi ngôn
              ngữ trả lời một kiểu.
            </p>
          </>
        ),
        code: 'text:@units',
        log: log.os(`UTF-16: ${cps.flatMap((c) => c.units.map(hex4)).join(' ')}`),
      },
      () => {
        s.third = 'units';
        s.hlUnits = cps.flatMap((c, i) => c.units.map((_, k) => i * 4 + k));
        s.left = {
          title: 'Chuỗi lưu thế nào?',
          tone: 'muted',
          head: ['ngôn ngữ', 'string là', 'đơn vị'],
          rows: [
            ['Go, Rust', 'byte UTF-8', '1 byte'],
            ['Java, JS, C#', 'code unit UTF-16', '2 byte'],
            ['Python 3', 'code point', '1 code point'],
          ],
        };
        s.right = { title: 'Code unit UTF-16', tone: 'hw', lines: unitList.slice(0, 7).map((t) => L(t)) };
      },
    );

    if (astral >= 0) {
      const c = cps[astral];
      const v = c.cp - 0x10000;
      const hi = v >> 10;
      const lo = v & 0x3ff;
      r.step(
        {
          title: `"${glyphOf(c)}" vượt U+FFFF: cặp surrogate ${c.units.map(hex4).join(' ')}`,
          note: (
            <>
              <p>
                16 bit chỉ đếm được tới 65 535 (U+FFFF). {uplus(c.cp)} lớn hơn, nên UTF-16 tách nó thành <b>2 code unit</b> gọi là cặp
                surrogate: trừ 0x10000, chia 20 bit còn lại làm hai nửa 10 bit, nửa cao cộng 0xD800, nửa thấp cộng 0xDC00. Vùng
                D800–DFFF được Unicode giữ riêng cho việc này, không ký tự nào dùng.
              </p>
              <p>
                Hệ quả: trong JavaScript <code>"😀".length === 2</code>, Java <code>"😀".length()</code> cũng là 2. Cắt chuỗi bằng{' '}
                <code>slice</code>/<code>substring</code> giữa cặp này là ra nửa ký tự mồ côi.
              </p>
            </>
          ),
          code: 'text:@units',
          log: log.warn(`"${c.ch}".length === 2 (${c.units.map(hex4).join(' ')})`),
        },
        () => {
          s.hlCols = [astral];
          s.hlUnits = [astral * 4, astral * 4 + 1];
          s.left = {
            title: `Tách ${uplus(c.cp)} thành 2 unit`,
            tone: 'kernel',
            lines: [
              L(`${uplus(c.cp)} − 0x10000 = 0x${v.toString(16).toUpperCase()}`),
              L(`= ${v.toString(2).padStart(20, '0')} (20 bit)`, 'muted'),
              L(`10 bit cao 0x${hi.toString(16).toUpperCase()} + D800 = ${c.units.map(hex4)[0]}`, 'kernel'),
              L(`10 bit thấp 0x${lo.toString(16).toUpperCase()} + DC00 = ${c.units.map(hex4)[1]}`, 'kernel'),
              L(`→ ${c.units.map(hex4).join(' ')} (2 unit = 4 byte)`, 'ok'),
            ],
          };
          s.right = {
            title: 'Code unit UTF-16',
            tone: 'hw',
            lines: [L(`"${c.ch}".length === 2   // JS, Java, C#`, 'danger'), L(`[..."${c.ch}"].length === 1`, 'ok'), L('D800–DFFF: chỉ dùng làm surrogate', 'muted')],
          };
        },
      );
    } else {
      r.step(
        {
          title: 'Ký tự ngoài BMP sẽ cần 2 code unit',
          note: (
            <>
              <p>
                Mọi ký tự trong "{str}" đều ≤ U+FFFF nên mỗi ký tự đúng 1 code unit. Nhưng 16 bit chỉ đếm được tới 65 535. Emoji như 😀
                (U+1F600) lớn hơn, UTF-16 phải tách nó thành <b>2 code unit</b> (cặp surrogate <code>D83D DE00</code>).
              </p>
              <p>
                Hệ quả: trong JavaScript <code>"😀".length === 2</code>. Thử chọn chuỗi "Hà Nội 😀" ở Inputs để thấy cặp này.
              </p>
            </>
          ),
          code: 'text:@units',
          log: log.os('"😀".length === 2 (D83D DE00)'),
        },
        () => {
          s.hlUnits = [];
          s.left = {
            title: 'U+1F600 tách thành 2 unit',
            tone: 'kernel',
            lines: [L('U+1F600 − 0x10000 = 0xF600'), L('10 bit cao 0x3D + D800 = D83D', 'kernel'), L('10 bit thấp 0x200 + DC00 = DE00', 'kernel'), L('→ D83D DE00 (2 unit)', 'ok')],
          };
          s.right = { title: `"${str}"`, tone: 'hw', lines: [L(`${nCp} ký tự BMP → ${nU} code unit`, 'ok'), L('"😀".length === 2', 'danger')] };
        },
      );
    }

    lenRows.push(['byte UTF-8', String(nB), 'len(s) Go · s.len() Rust']);
    r.step(
      {
        title: `Độ dài 1: ${nB} byte`,
        note: (
          <>
            <p>
              Con số thứ nhất là <b>số byte</b>: {nB}. Go <code>len(s)</code> và Rust <code>s.len()</code> trả về con số này, vì string
              của chúng là byte UTF-8. Node.js thì phải hỏi <code>Buffer.byteLength(s)</code>.
            </p>
            <p>
              Dùng khi nào: mọi giới hạn về <i>kích thước</i>: header <code>Content-Length</code>, payload tối đa của push notification
              (APNs 4 KB), dung lượng cột, kích thước message Kafka.
            </p>
          </>
        ),
        code: 'text:@bytes',
        log: log.app(`len(s) = ${nB}`),
      },
      () => {
        s.hlUnits = [];
        s.hlCols = [];
        s.hlBytes = allBytes.map((_, i) => i);
        s.banner = L(`${nB} byte`, 'ok');
        s.left = { title: 'Dùng số byte khi', tone: 'muted', lines: [L('Content-Length của HTTP'), L('giới hạn payload (push, SMS, Kafka)'), L('dung lượng lưu trữ, băng thông')] };
        s.right = { title: 'Bốn cách đếm', tone: 'ok', head: ['đếm', 'kết quả', 'API'], rows: [...lenRows] };
      },
    );

    lenRows.push(['code unit UTF-16', String(nU), 'JS .length · Java length()']);
    r.step(
      {
        title: `Độ dài 2: ${nU} code unit UTF-16`,
        note: (
          <p>
            Con số thứ hai là <b>số code unit UTF-16</b>: {nU}. Đây là thứ <code>s.length</code> của JavaScript, <code>length()</code> của
            Java và <code>Length</code> của C# trả về. Nó bằng số ký tự chỉ khi chuỗi không có ký tự ngoài BMP.
            {nU > nCp ? ` Ở đây ${nU} > ${nCp} vì ${cps.filter((c) => c.cp >= 0x10000).map((c) => c.ch).join('')} chiếm 2 unit mỗi ký tự.` : ' Ở chuỗi này hai số trùng nhau, nhưng thêm một emoji là lệch.'}
          </p>
        ),
        code: 'text:@units',
        log: log.app(`s.length = ${nU}`),
      },
      () => {
        s.hlBytes = [];
        s.hlUnits = cps.flatMap((c, i) => c.units.map((_, k) => i * 4 + k));
        s.banner = L(`${nB} byte · ${nU} code unit`, 'ok');
        s.left = { title: 'API trả về số code unit', tone: 'muted', lines: [L('JavaScript: s.length, s.slice(a, b)'), L('Java: length(), substring()'), L('C#: Length, Substring()'), L('→ cắt có thể chia đôi emoji', 'danger')] };
        s.right = { title: 'Bốn cách đếm', tone: 'ok', head: ['đếm', 'kết quả', 'API'], rows: [...lenRows], hl: [1] };
      },
    );

    lenRows.push(['code point', String(nCp), 'RuneCount · [...s].length']);
    r.step(
      {
        title: `Độ dài 3: ${nCp} code point`,
        note: (
          <p>
            Con số thứ ba là <b>số code point</b>: {nCp}. Go <code>utf8.RuneCountInString</code>, Rust <code>s.chars().count()</code>,
            JavaScript <code>[...s].length</code>, Java <code>codePointCount</code>, C# <code>EnumerateRunes()</code>. PostgreSQL{' '}
            <code>length()</code> và <code>varchar(n)</code> cũng đếm theo code point.
          </p>
        ),
        code: 'text:@runes',
        log: log.app(`RuneCount = ${nCp}`),
      },
      () => {
        s.hlUnits = [];
        s.hlCols = cps.map((_, i) => i);
        s.banner = L(`${nB} byte · ${nU} code unit · ${nCp} code point`, 'ok');
        s.left = { title: 'Code point', tone: 'dns', lines: [L('Go: utf8.RuneCountInString(s)'), L('Rust: s.chars().count()'), L('JS: [...s].length'), L('PostgreSQL: length(name)')] };
        s.right = { title: 'Bốn cách đếm', tone: 'ok', head: ['đếm', 'kết quả', 'API'], rows: [...lenRows], hl: [2] };
      },
    );

    lenRows.push(['ký tự người thấy', String(nG), 'Intl.Segmenter · uniseg']);
    r.step(
      {
        title: `Độ dài 4: ${nG} ký tự người thấy (grapheme)`,
        note: (
          <>
            <p>
              Con số người dùng quan tâm là <b>grapheme cluster</b>: cái mắt thấy là "một chữ". Thường mỗi grapheme là 1 code point, nhưng
              không phải luôn luôn: cờ 🇻🇳 là 2 code point, "e" + dấu sắc tổ hợp là 2 code point, emoji gia đình 👨‍👩‍👧 là 5 code point
              (3 người nối bằng 2 ký tự ZWJ U+200D), 18 byte, 8 code unit.
            </p>
            <p>
              {nG < nCp
                ? `Ở đây ${nCp} code point nhưng chỉ ${nG} grapheme: dấu ngoặc phía trên cho thấy cờ 🇻🇳 là một khối.`
                : `Ở "${str}" mỗi code point là một grapheme nên ${nG} = ${nCp}.`}{' '}
              Đếm grapheme cần thư viện theo chuẩn Unicode (UAX #29): <code>Intl.Segmenter</code>, Go <code>uniseg</code>, Rust{' '}
              <code>unicode-segmentation</code>.
            </p>
          </>
        ),
        code: 'text:@graphemes',
        log: log.app(`graphemes = ${nG}`),
      },
      () => {
        s.graph = true;
        s.hlCols = [];
        s.banner = L(`${nB} byte · ${nU} unit · ${nCp} code point · ${nG} chữ`, 'ok');
        s.left = {
          title: 'Ví dụ lệch nhau',
          tone: 'muted',
          head: ['chuỗi', 'byte', 'unit', 'cp', 'thấy'],
          rows: [
            ['😀', '4', '2', '1', '1'],
            ['🇻🇳', '8', '4', '2', '1'],
            ['e + ◌́', '3', '2', '2', '1'],
            ['👨‍👩‍👧', '18', '8', '5', '1'],
          ],
        };
        s.right = { title: 'Bốn cách đếm', tone: 'ok', head: ['đếm', 'kết quả', 'API'], rows: [...lenRows], hl: [3] };
      },
    );

    r.step(
      {
        title: 'VARCHAR(n): n đếm cái gì?',
        note: (
          <>
            <p>
              Database cũng không thống nhất. PostgreSQL <code>varchar(20)</code> là 20 <b>code point</b>; <code>length()</code> đếm ký
              tự, <code>octet_length()</code> đếm byte. MySQL <code>VARCHAR(20)</code> với utf8mb4 cũng là 20 ký tự (tối đa 80 byte).
              Nhưng SQL Server <code>varchar(20)</code> là 20 <b>byte</b>, <code>nvarchar(20)</code> là 20 code unit UTF-16; Oracle{' '}
              <code>VARCHAR2(20)</code> mặc định là 20 byte.
            </p>
            <p>
              Nếu API kiểm tra "tối đa 20 ký tự" bằng <code>.length</code> mà cột lại đếm byte, chuỗi tiếng Việt hợp lệ ở API vẫn bị DB
              từ chối. Hãy chọn một cách đếm và kiểm tra cùng một cách ở mọi tầng.
            </p>
          </>
        ),
        code: 'encoding.sql:4-8',
        log: log.app(`length = ${nCp}, octet_length = ${nB}`),
      },
      () => {
        s.graph = false;
        s.left = {
          title: 'VARCHAR(20) chứa được gì?',
          tone: 'kernel',
          head: ['database', 'n đếm theo'],
          rows: [
            ['PostgreSQL varchar(n)', 'code point'],
            ['MySQL VARCHAR(n) utf8mb4', 'ký tự (≤ 4n byte)'],
            ['SQL Server varchar(n)', 'byte'],
            ['SQL Server nvarchar(n)', 'code unit UTF-16'],
            ['Oracle VARCHAR2(n)', 'byte (mặc định)'],
          ],
        };
        s.right = { title: 'PostgreSQL', tone: 'ok', lines: [L(`length('${str}')       = ${nCp}`), L(`octet_length('${str}') = ${nB}`), L('varchar(n): đếm code point', 'muted')] };
      },
    );

    const fc = four >= 0 ? cps[four] : null;
    r.step(
      {
        title: 'MySQL "utf8" cũ chỉ chứa tối đa 3 byte',
        note: (
          <>
            <p>
              Trong MySQL, charset tên <code>utf8</code> thật ra là <b>utf8mb3</b>: mỗi ký tự tối đa 3 byte, tức chỉ chứa được BMP. Ký tự 4
              byte như emoji bị từ chối với lỗi <code>1366 Incorrect string value</code> (hoặc bị thay bằng "?" nếu tắt strict mode).
              Phải dùng <b>utf8mb4</b> cho bảng, cột <i>và</i> kết nối. MySQL 8 đã lấy utf8mb4 làm mặc định, nhưng DB nâng cấp từ bản cũ vẫn
              còn utf8mb3.
            </p>
            <p>
              {fc
                ? `Chuỗi "${str}" có ${fc.ch} (${fc.bytes.map(hex2).join(' ')}) dài 4 byte, nên INSERT vào cột utf8mb3 sẽ lỗi.`
                : `"${str}" chỉ có ký tự ≤ 3 byte nên lưu được, nhưng chỉ cần người dùng gõ thêm một emoji là INSERT lỗi.`}
            </p>
          </>
        ),
        code: 'encoding.sql:13-14',
        log: fc
          ? log.warn(`ERROR 1366: Incorrect string value: '${fc.bytes.map((b) => '\\x' + hex2(b)).join('')}' for column 'name'`)
          : log.ok('utf8mb3 vẫn chứa được (mọi ký tự ≤ 3 byte)'),
      },
      () => {
        s.hlBytes = fc ? colBytes(four) : [];
        s.badBytes = fc ? colBytes(four) : [];
        s.hlCols = fc ? [four] : [];
        s.left = {
          title: 'Charset của MySQL',
          tone: 'danger',
          head: ['charset', 'tối đa', 'emoji?'],
          rows: [
            ['utf8 (= utf8mb3)', '3 byte', 'không'],
            ['utf8mb4', '4 byte', 'có'],
          ],
          hl: fc ? [0] : [],
        };
        s.right = {
          title: 'Sửa',
          tone: 'ok',
          lines: [L('ALTER TABLE … CHARACTER SET utf8mb4'), L('kết nối: charset=utf8mb4'), L('collation: utf8mb4_0900_ai_ci', 'muted')],
        };
      },
    );

    r.step(
      {
        title: `Qua HTTP: Content-Length = ${nB} (byte, không phải ký tự)`,
        note: (
          <>
            <p>
              Khi server trả chuỗi này, header <code>Content-Length</code> là số <b>byte</b> sau khi mã hoá: {nB}, không phải {nG}. Header{' '}
              <code>Content-Type</code> nói cho bên nhận bảng mã: <code>text/plain; charset=utf-8</code>. JSON thì luôn là UTF-8 theo
              chuẩn (RFC 8259), không cần tham số charset.
            </p>
            <p>
              Tự tính Content-Length bằng <code>s.length</code> trong Node là lỗi kinh điển: với chuỗi có dấu, client nhận thiếu byte và
              chờ mãi hoặc cắt cụt body. Xem thêm <a href="#/lesson/http-basics">HTTP cơ bản</a>.
            </p>
          </>
        ),
        code: 'text:@bytes',
        log: log.net(`HTTP/1.1 200 OK · Content-Length: ${nB}`),
      },
      () => {
        s.hlCols = [];
        s.badBytes = [];
        s.hlBytes = allBytes.map((_, i) => i);
        s.left = {
          title: 'Response',
          tone: 'net',
          lines: [L('HTTP/1.1 200 OK'), L('Content-Type: text/plain; charset=utf-8'), L(`Content-Length: ${nB}`, 'ok'), L(''), L(allBytes.map(hex2).join(' ').slice(0, 52), 'muted')],
        };
        s.right = { title: 'Bốn cách đếm', tone: 'ok', head: ['đếm', 'kết quả', 'API'], rows: [...lenRows], hl: [0] };
      },
    );

    r.step(
      {
        title: 'Tổng kết',
        note: (
          <>
            <p>
              Một chuỗi có <b>bốn độ dài</b>: {nB} byte UTF-8, {nU} code unit UTF-16, {nCp} code point, {nG} ký tự người thấy. Byte dùng cho
              lưu trữ và mạng; grapheme dùng cho giới hạn mà người dùng nhìn thấy; code unit chỉ là chi tiết bên trong Java/JS/C#.
            </p>
            <p>
              Thử đổi <b>Inputs</b>: chuỗi "Phở 🇻🇳" (cờ = 2 code point), thao tác "Cắt theo byte" (vì sao ra "�"), "Đọc sai bảng mã"
              (mojibake) và "Chuẩn hoá NFC / NFD" (hai chữ trông y hệt mà không bằng nhau).
            </p>
          </>
        ),
        code: 'text:@bytes,@units,@runes,@graphemes',
        log: log.ok(`bytes=${nB} units=${nU} codepoints=${nCp} graphemes=${nG}`),
      },
      () => {
        s.graph = true;
        s.hlBytes = [];
        s.left = {
          title: 'Chọn cách đếm theo mục đích',
          tone: 'muted',
          lines: [L('lưu trữ, mạng, payload  → byte'), L('"tối đa 50 ký tự" (UI)  → grapheme'), L('PostgreSQL varchar(n)  → code point'), L('JS/Java/C# .length      → code unit', 'danger')],
        };
        s.right = { title: 'Bốn cách đếm', tone: 'ok', head: ['đếm', 'kết quả', 'API'], rows: [...lenRows] };
      },
    );
  }

  /* ===== Cắt theo byte ===== */
  function buildCut() {
    const m = [...nonAscii].reverse()[0] ?? nCp - 1;
    const mLen = cps[m].bytes.length;
    const LIM = starts[m] + Math.max(1, mLen - 1);
    const prefix = cps.slice(0, m).map((c) => c.ch).join('');
    const badStr = prefix + '�';
    const badBytesLen = utf8Len(prefix) + 3;
    const keptHex = allBytes.slice(0, LIM).map(hex2).join(' ');
    const dropHex = allBytes.slice(LIM).map(hex2).join(' ');

    r.step(
      {
        title: `Yêu cầu: chỉ được giữ ${LIM} byte`,
        note: (
          <>
            <p>
              Rất nhiều chỗ giới hạn theo <b>byte</b>: payload push notification, SMS, một trường trong giao thức nhị phân, cột lưu theo
              byte, dòng log tối đa 4 KB. Giả sử chuỗi {nB} byte này chỉ được giữ <b>{LIM} byte</b>.
            </p>
            <p>Cách nhanh nhất mà ai cũng nghĩ tới: lấy {LIM} byte đầu. Vạch kéo đứt trên hình là chỗ cắt.</p>
          </>
        ),
        log: log.app(`limit = ${LIM} byte, len = ${nB} byte`),
      },
      () => {
        s.cut = LIM;
        s.cutTone = 'danger';
        s.left = { title: 'Byte của chuỗi', tone: 'muted', lines: [L(`giữ:  ${keptHex}`), L(`bỏ:   ${dropHex}`, 'muted')] };
        s.right = { title: 'Giới hạn', tone: 'kernel', lines: [L(`chuỗi gốc: ${nB} byte`), L(`giới hạn:  ${LIM} byte`, 'kernel')] };
      },
    );

    const partial = colBytes(m).filter((b) => b < LIM);
    r.step(
      {
        title: `Cắt ngây thơ: bytes[0:${LIM}]`,
        note: (
          <>
            <p>
              Vạch cắt rơi vào giữa "{glyphOf(cps[m])}": ký tự này cần {mLen} byte nhưng ta chỉ giữ {partial.length} byte đầu (
              {partial.map((b) => hex2(allBytes[b])).join(' ')}). Kết quả không còn là UTF-8 hợp lệ.
            </p>
            <p>
              Code không báo lỗi gì cả: <code>b[:limit]</code>, <code>subarray(0, limit)</code> chỉ là thao tác trên mảng byte, chúng
              không biết gì về ký tự.
            </p>
          </>
        ),
        code: 'text:@cut',
        log: log.warn(`bytes[0:${LIM}] = ${keptHex}`),
      },
      () => {
        s.hlCols = [m];
        s.badBytes = partial;
        s.hlBytes = partial;
      },
    );

    r.step(
      {
        title: `Bộ giải mã gặp ký tự cụt → "${badStr}"`,
        note: (
          <>
            <p>
              Đọc byte <code>{hex2(cps[m].bytes[0])}</code>, bộ giải mã thấy tiền tố{' '}
              <code>{['0', '110', '1110', '11110'][mLen - 1]}</code> nên chờ thêm {mLen - 1} byte tiếp theo, nhưng dữ liệu hết trước đó.
              Chuẩn UTF-8 bắt bộ giải mã không được đoán: nó thay đoạn hỏng bằng ký tự thay thế <b>U+FFFD "�"</b>.
            </p>
            <p>
              Mỗi ngôn ngữ phản ứng khác nhau: Node, Java, C# lặng lẽ thay bằng "�"; Go giữ nguyên byte hỏng trong string, khi in ra mới
              thấy "�"; Rust <code>&amp;s[..{LIM}]</code> thì <b>panic</b> ngay vì không cho phép string UTF-8 hỏng.
            </p>
          </>
        ),
        code: 'text:@cut',
        log: [
          log.warn(`decode → "${badStr}"`),
          log.warn(`rust: byte index ${LIM} is not a char boundary; it is inside '${cps[m].ch}' (bytes ${starts[m]}..${starts[m] + mLen})`),
        ],
      },
      () => {
        s.banner = L(`đọc ra: "${badStr}"`, 'danger');
        s.left = {
          title: 'Bộ giải mã đọc từng byte',
          tone: 'danger',
          lines: [
            L(`${hex2(cps[m].bytes[0])} = ${bin8(cps[m].bytes[0])}: chờ ${mLen - 1} byte nữa`),
            ...partial.slice(1).map((b) => L(`${hex2(allBytes[b])} = ${bin8(allBytes[b])}: byte tiếp ✓`, 'muted')),
            L('hết dữ liệu → chuỗi hỏng', 'danger'),
            L('→ thay bằng U+FFFD "�" (EF BF BD)', 'danger'),
          ],
        };
        s.right = {
          title: 'Mỗi ngôn ngữ một kiểu',
          tone: 'muted',
          lines: [L('Node, Java, C#: thay bằng "�"'), L('Go: giữ byte hỏng, in ra "�"'), L(`Rust &s[..${LIM}]: panic!`, 'danger')],
        };
      },
    );

    r.step(
      {
        title: 'Lưu vào DB: bị từ chối hoặc thành rác vĩnh viễn',
        note: (
          <>
            <p>
              Gửi thẳng {LIM} byte này vào PostgreSQL, server từ chối: <code>invalid byte sequence for encoding "UTF8"</code>. Còn nếu đã
              giải mã thành "{badStr}" rồi mới lưu, thì "�" thành dữ liệu thật, không ai khôi phục được chữ gốc nữa.
            </p>
            <p>
              Trớ trêu hơn: "�" tốn 3 byte, nên chuỗi "đã cắt" giờ dài <b>{badBytesLen} byte</b>
              {badBytesLen > LIM ? `, còn vượt cả giới hạn ${LIM} byte ban đầu.` : badBytesLen === LIM ? `, vừa khít giới hạn nhưng vẫn là rác.` : '.'}
            </p>
          </>
        ),
        log: log.warn(`ERROR: invalid byte sequence for encoding "UTF8": ${partial.map((b) => '0x' + hex2(allBytes[b]).toLowerCase()).join(' ')}`),
      },
      () => {
        s.right = {
          title: 'Hậu quả',
          tone: 'danger',
          lines: [L('PostgreSQL: invalid byte sequence', 'danger'), L(`lưu "${badStr}": mất chữ gốc vĩnh viễn`, 'danger'), L(`"�" = 3 byte → chuỗi ${badBytesLen} byte`, 'kernel'), L(`giới hạn: ${LIM} byte`, 'muted')],
        };
      },
    );

    r.step(
      {
        title: 'Ranh giới ký tự: byte 10xxxxxx',
        note: (
          <>
            <p>
              Cách đúng dựa vào tính chất tự đồng bộ của UTF-8. Nhìn byte <b>ngay sau</b> vạch cắt (vị trí {LIM}): nếu nó có dạng{' '}
              <code>10xxxxxx</code> (byte tiếp theo) thì vạch đang nằm giữa một ký tự. Nếu là byte đầu (<code>0…</code> hoặc{' '}
              <code>11…</code>) thì vạch nằm đúng ranh giới.
            </p>
            <p>Kiểm tra bằng phép AND: <code>(b &amp; 0xC0) == 0x80</code> nghĩa là hai bit đầu là 10.</p>
          </>
        ),
        code: 'text:@safecut',
        log: log.app(`b[${LIM}] = 0x${hex2(allBytes[LIM])} & 0xC0 = 0x${hex2(allBytes[LIM] & 0xc0)}`),
      },
      () => {
        s.banner = null;
        s.badBytes = [];
        s.hlBytes = [LIM];
        s.cutTone = 'kernel';
        s.left = {
          title: 'Byte quanh vạch cắt',
          tone: 'kernel',
          lines: colBytes(m).map((b) =>
            L(`[${b}] ${hex2(allBytes[b])} = ${bin8(allBytes[b])}  ${(allBytes[b] & 0xc0) === 0x80 ? 'tiếp (10…)' : 'đầu ký tự'}${b === LIM ? '  ← vạch' : ''}`, b === LIM ? 'kernel' : undefined),
          ),
        };
        s.right = { title: 'Luật', tone: 'ok', lines: [L('(b & 0xC0) == 0x80 → byte tiếp'), L('→ đang cắt giữa ký tự: lùi lại', 'kernel'), L('ngược lại → ranh giới, dừng', 'ok')] };
      },
    );

    let n = LIM;
    while (n > 0 && n < nB && (allBytes[n] & 0xc0) === 0x80) {
      const cur = n;
      r.step(
        {
          title: `b[${cur}] = ${hex2(allBytes[cur])} là byte tiếp → lùi về ${cur - 1}`,
          note: (
            <p>
              <code>0x{hex2(allBytes[cur])}</code> = <code>{bin8(allBytes[cur])}</code> bắt đầu bằng 10: vẫn đang ở giữa "{glyphOf(cps[m])}".
              Lùi vạch cắt một byte. Vòng lặp chạy tối đa 3 lần vì một ký tự UTF-8 dài nhất 4 byte.
            </p>
          ),
          code: 'text:@safecut',
          log: log.app(`n = ${cur - 1}`),
        },
        () => {
          s.cut = cur - 1;
          s.hlBytes = [cur - 1];
        },
      );
      n--;
    }
    const safeStr = cps.filter((_, i) => starts[i] < n).map((c) => c.ch).join('');
    r.step(
      {
        title: `b[${n}] = ${hex2(allBytes[n])} là byte đầu → dừng, giữ ${n} byte`,
        note: (
          <>
            <p>
              <code>0x{hex2(allBytes[n])}</code> = <code>{bin8(allBytes[n])}</code> là byte đầu của "{glyphOf(cps[m])}", nên vạch cắt giờ nằm
              đúng ranh giới. Ta giữ {n} byte: <b>"{safeStr}"</b>, hợp lệ và không vượt {LIM} byte.
            </p>
            <p>Ký tự bị cắt dở được bỏ hẳn thay vì thành rác. Thiếu một chữ vẫn tốt hơn một chữ hỏng.</p>
          </>
        ),
        code: 'text:@safecut',
        log: log.ok(`safe = "${safeStr}" (${n} byte ≤ ${LIM})`),
      },
      () => {
        s.cut = n;
        s.cutTone = 'ok';
        s.hlBytes = [];
        s.hlCols = [];
        s.banner = L(`giữ ${n} byte: "${safeStr}"`, 'ok');
        s.right = { title: 'Kết quả', tone: 'ok', lines: [L(`cắt ngây thơ: "${badStr}"`, 'danger'), L(`cắt an toàn: "${safeStr}"`, 'ok'), L(`${n} ≤ ${LIM} byte, UTF-8 hợp lệ`, 'ok')] };
      },
    );

    // Có cắt rời một grapheme (vd cờ 🇻🇳) không?
    const j = cps.findIndex((_, i) => starts[i] === n);
    const splitsG = j > 0 && cps[j].g === cps[j - 1].g;
    if (splitsG) {
      const gStart = cps.findIndex((c) => c.g === cps[j].g);
      const gStr = cps.slice(0, gStart).map((c) => c.ch).join('');
      r.step(
        {
          title: `Nguyên code point chưa chắc nguyên chữ: "${safeStr}"`,
          note: (
            <>
              <p>
                Chuỗi đã hợp lệ, nhưng nhìn lại: ta giữ {cps.slice(gStart, j).map((c) => c.ch).join('')} mà bỏ {cps[j].ch}. Cờ 🇻🇳 là{' '}
                <b>một grapheme gồm 2 code point</b>, cắt giữa thì người đọc thấy một chữ cái vùng lẻ loi (thường hiện thành ô chữ "V") chứ
                không phải lá cờ.
              </p>
              <p>Muốn chữ người đọc thấy luôn nguyên vẹn, phải lùi tiếp về ranh giới grapheme.</p>
            </>
          ),
          code: 'text:@graphemes',
          log: log.warn(`"${safeStr}": cờ bị cắt đôi`),
        },
        () => {
          s.graph = true;
          s.cutTone = 'danger';
          s.hlCols = cps.map((c, i) => (c.g === cps[j].g ? i : -1)).filter((i) => i >= 0);
          s.banner = L(`"${safeStr}": cờ chỉ còn một nửa`, 'danger');
        },
      );
      r.step(
        {
          title: `Lùi về ranh giới grapheme: "${gStr}"`,
          note: (
            <p>
              Lùi vạch cắt về đầu grapheme chứa {cps[j].ch}: còn <b>{starts[gStart]} byte</b>, "{gStr}". Ngắn hơn nhưng không chữ nào bị
              vỡ. Đây là cách cắt đúng cho văn bản người đọc: tách theo grapheme (Intl.Segmenter, uniseg…) rồi cộng dồn số byte cho tới khi
              chạm giới hạn.
            </p>
          ),
          code: 'text:@graphemes',
          log: log.ok(`"${gStr}" (${starts[gStart]} byte)`),
        },
        () => {
          s.cut = starts[gStart];
          s.cutTone = 'ok';
          s.hlCols = [];
          s.banner = L(`giữ ${starts[gStart]} byte: "${gStr}"`, 'ok');
        },
      );
    } else {
      r.step(
        {
          title: 'Nguyên code point chưa chắc nguyên chữ',
          note: (
            <>
              <p>
                Ở chuỗi này ranh giới code point cũng là ranh giới chữ, nên kết quả đã ổn. Nhưng không phải lúc nào cũng vậy: "é" dạng tổ
                hợp là "e" + dấu sắc (2 code point), cắt giữa thì mất dấu; cờ 🇻🇳 là 2 code point, cắt giữa còn một chữ cái vùng lẻ; emoji
                gia đình 👨‍👩‍👧 là 5 code point.
              </p>
              <p>
                Với văn bản người đọc, hãy cắt theo <b>grapheme</b> (dấu ngoặc phía trên). Thử chuỗi "Phở 🇻🇳" ở Inputs để thấy cờ bị
                cắt đôi.
              </p>
            </>
          ),
          code: 'text:@graphemes',
          log: log.os('grapheme: e+◌́ · 🇻🇳 · 👨‍👩‍👧'),
        },
        () => {
          s.graph = true;
          s.left = {
            title: 'Cắt đúng code point vẫn vỡ chữ',
            tone: 'danger',
            lines: [L('"e" + ◌́  cắt giữa → "e" (mất dấu)'), L('🇻 + 🇳   cắt giữa → "🇻" (chữ V lẻ)'), L('👨‍👩‍👧   cắt giữa → 👨‍👩 (mất người)')],
          };
        },
      );
    }

    r.step(
      {
        title: 'Thêm "…" cũng tốn byte',
        note: (
          <>
            <p>
              Cắt xong ta thường thêm dấu ba chấm cho người đọc biết còn nữa. Nhưng "…" (U+2026) tốn <b>3 byte</b> (E2 80 A6). Nếu giới hạn
              là {LIM} byte thì phải cắt chuỗi còn tối đa {Math.max(0, LIM - 3)} byte rồi mới nối "…", nếu không kết quả lại vượt giới hạn.
            </p>
            <p>Quy tắc chung: đo lại số byte của kết quả cuối cùng, đừng tin phép tính trên chuỗi gốc.</p>
          </>
        ),
        code: 'text:@bytes',
        log: log.app(`budget = ${LIM} - 3 = ${Math.max(0, LIM - 3)} byte + "…"`),
      },
      () => {
        s.graph = false;
        s.left = { title: 'Ngân sách byte', tone: 'kernel', lines: [L(`giới hạn:        ${LIM} byte`), L('"…" U+2026:      3 byte (E2 80 A6)'), L(`phần chữ còn:    ${Math.max(0, LIM - 3)} byte`, 'ok')] };
      },
    );

    const ast = astral >= 0 ? cps[astral] : null;
    const k = ast ? cps.slice(0, astral).reduce((a, c) => a + c.units.length, 0) + 1 : 0;
    r.step(
      {
        title: 'Java / JS / C#: cắt theo code unit cũng vỡ',
        note: (
          <>
            <p>
              Trong Java, JS, C#, <code>substring</code>/<code>slice</code> cắt theo code unit UTF-16. Cắt giữa một cặp surrogate là còn
              nửa ký tự (lone surrogate). Khi mã hoá ra UTF-8 để gửi đi, nửa đó thành "�"; <code>JSON.stringify</code> thì xuất{' '}
              <code>"\ud83d"</code> và nhiều parser bên kia từ chối.
            </p>
            <p>
              {ast
                ? `Ở đây: s.slice(0, ${k}) cắt giữa ${ast.ch} (${ast.units.map(hex4).join(' ')}), giữ lại nửa ${hex4(ast.units[0])}.`
                : 'Chuỗi này không có ký tự ngoài BMP nên slice không vỡ, nhưng chỉ một emoji là đủ để gặp lỗi này.'}{' '}
              Cách an toàn: dùng API theo code point (<code>[...s]</code>, <code>offsetByCodePoints</code>) hoặc theo grapheme.
            </p>
          </>
        ),
        code: 'text:@units',
        log: ast ? log.warn(`s.slice(0, ${k}) → "…\\u${hex4(ast.units[0]).toLowerCase()}" (nửa ${ast.ch})`) : log.os('"😀".slice(0, 1) → "\\ud83d"'),
      },
      () => {
        s.third = 'units';
        s.hlUnits = ast ? [astral * 4] : [];
        s.badBytes = [];
        s.hlCols = ast ? [astral] : [];
        s.right = {
          title: 'slice theo code unit',
          tone: 'danger',
          lines: [L('"😀".slice(0, 1) → "\\ud83d"'), L('UTF-8 hoá → EF BF BD ("�")', 'danger'), L('[..."😀"].slice(0, 1) → "😀"', 'ok')],
        };
      },
    );

    r.step(
      {
        title: 'Tổng kết',
        note: (
          <>
            <p>
              Cắt chuỗi theo byte là cắt trên mảng số, không biết gì về ký tự. Cách đúng: nếu giới hạn là <b>byte</b>, cắt rồi lùi tới khi
              byte sau vạch không còn dạng <code>10xxxxxx</code>; nếu cần chữ nguyên vẹn cho người đọc, cắt theo <b>grapheme</b>. Luôn trừ
              chỗ cho "…" và đo lại kết quả.
            </p>
            <p>
              Thử đổi <b>Inputs</b>: "Phở 🇻🇳" (cắt đôi lá cờ), "café" (ký tự 2 byte), hoặc thao tác "Đọc sai bảng mã".
            </p>
          </>
        ),
        code: 'text:@cut,@safecut',
        log: log.ok(`ngây thơ "${badStr}" → an toàn "${safeStr}"`),
      },
      () => {
        s.third = null;
        s.hlUnits = [];
        s.hlCols = [];
        s.left = { title: 'Ba cách cắt', tone: 'muted', lines: [L(`bytes[0:${LIM}] → "${badStr}"`, 'danger'), L(`lùi qua 10xxxxxx → "${safeStr}"`, 'ok'), L('theo grapheme → chữ luôn nguyên', 'ok')] };
        s.right = { title: 'Nhớ', tone: 'ok', lines: [L('giới hạn byte: lùi về byte đầu'), L('người đọc: cắt theo grapheme'), L('"…" tốn 3 byte'), L('đo lại kết quả cuối cùng')] };
      },
    );
  }

  /* ===== Đọc sai bảng mã ===== */
  function buildMojibake() {
    const latin = allBytes.map(cp1252);
    const moji = latin.join('');
    const mojiShow = moji.replace(/ /g, ' ');
    const moji2 = utf8Len(moji);

    r.step(
      {
        title: `Server gửi đúng ${nB} byte UTF-8`,
        note: (
          <>
            <p>
              Server lưu và gửi đúng {nB} byte UTF-8 của "{str}". Nhưng header lại khai sai:{' '}
              <code>Content-Type: text/plain; charset=iso-8859-1</code>. Chuyện này xảy ra thật: Servlet API mặc định ISO-8859-1 nếu
              code không đặt charset, nginx/Apache cấu hình <code>charset</code> sai, hoặc thiếu hẳn charset để client tự đoán.
            </p>
            <p>Byte trên dây hoàn toàn đúng. Lỗi nằm ở chỗ bên nhận sẽ dùng bảng mã nào để biến byte lại thành chữ.</p>
          </>
        ),
        log: log.net('Content-Type: text/plain; charset=iso-8859-1'),
      },
      () => {
        s.left = {
          title: 'Response',
          tone: 'net',
          lines: [L('HTTP/1.1 200 OK'), L('Content-Type: text/plain;'), L('    charset=iso-8859-1', 'danger'), L(`Content-Length: ${nB}`), L(''), L(allBytes.map(hex2).join(' ').slice(0, 52), 'muted')],
        };
        s.right = { title: 'Ai đúng, ai sai?', tone: 'muted', lines: [L('byte: đúng UTF-8', 'ok'), L('nhãn: iso-8859-1', 'danger'), L('bên nhận tin nhãn…', 'muted')] };
      },
    );

    r.step(
      {
        title: 'Bên nhận tin nhãn: mỗi byte là một ký tự',
        note: (
          <>
            <p>
              Windows-1252 (trình duyệt coi nhãn <code>iso-8859-1</code> chính là windows-1252) là bảng mã 1 byte: <b>mỗi byte = một ký
              tự</b>, không có khái niệm "byte đầu, byte tiếp". Byte ASCII vẫn ra đúng chữ vì mọi bảng mã đều giữ nguyên ASCII.
            </p>
            <p>Byte từ 0x80 trở lên thì mỗi byte biến thành một chữ Tây Âu riêng lẻ, nhìn hàng dưới cùng.</p>
          </>
        ),
        code: 'text:@decode',
        log: log.app('new TextDecoder("windows-1252").decode(b)'),
      },
      () => {
        s.third = 'latin';
        s.latin = allBytes.map((b, i) => (b < 0x80 ? latinShow(latin[i]) : ''));
        s.hlBytes = ascii.map((i) => starts[i]);
        s.left = {
          title: 'Windows-1252: 1 byte = 1 ký tự',
          tone: 'danger',
          head: ['byte', 'UTF-8 hiểu', '1252 hiểu'],
          rows: [
            ['00–7F', 'ASCII', 'ASCII (giống)'],
            ['80–BF', 'byte tiếp theo', 'một ký tự'],
            ['C0–F7', 'byte đầu', 'một ký tự'],
          ],
        };
        s.right = { title: 'Đã đọc', tone: 'muted', lines: [L(`ASCII: ${ascii.length} byte → đúng chữ`, 'ok'), L(`còn ${nB - ascii.length} byte ≥ 0x80…`, 'danger')] };
      },
    );

    nonAscii.forEach((i, k) => {
      const c = cps[i];
      const bs = colBytes(i);
      const parts = bs.map((b) => latin[b]);
      r.step(
        {
          title: `"${glyphOf(c)}" (${c.bytes.map(hex2).join(' ')}) → "${parts.map(latinShow).join('')}"`,
          note:
            k === 0 ? (
              <p>
                "{c.ch}" là {c.bytes.length} byte UTF-8 nhưng Windows-1252 đọc ra <b>{c.bytes.length} ký tự</b>:{' '}
                {bs.map((b, q) => (
                  <span key={q}>
                    <code>{hex2(allBytes[b])}</code> → "{latinShow(latin[b])}"{q < bs.length - 1 ? ', ' : ''}
                  </span>
                ))}
                . Một chữ thành {c.bytes.length} chữ rác, và vì byte nào cũng có nghĩa trong 1252 nên không có lỗi nào được báo.
              </p>
            ) : (
              <p>
                Tương tự, {c.bytes.length} byte của "{c.ch}" thành {c.bytes.length} ký tự "{parts.map(latinShow).join('')}".
                {c.bytes.length === 4 ? ' Emoji 4 byte luôn bắt đầu bằng "ðŸ" (F0 9F): dấu hiệu dễ nhận ra.' : ''}
              </p>
            ),
          code: 'text:@decode',
          log: log.warn(`${c.bytes.map(hex2).join(' ')} → ${parts.map(latinShow).join(' ')}`),
        },
        () => {
          bs.forEach((b) => (s.latin[b] = latinShow(latin[b])));
          s.hlCols = [i];
          s.hlBytes = bs;
          s.badBytes = [];
          s.left = {
            title: `"${glyphOf(c)}" đọc nhầm`,
            tone: 'danger',
            head: ['byte', '1252 đọc ra', 'code point'],
            rows: bs.map((b) => [hex2(allBytes[b]), latinShow(latin[b]), uplus(latin[b].codePointAt(0) ?? 0)]),
          };
        },
      );
    });

    r.step(
      {
        title: `Mojibake: "${mojiShow}"`,
        note: (
          <>
            <p>
              Ghép lại, người dùng thấy <b>"{mojiShow}"</b>. Tiếng Nhật gọi hiện tượng này là <i>mojibake</i> (文字化け, "chữ biến
              hình"). {nCp} ký tự thành {latin.length} ký tự.
            </p>
            <p>
              Học thuộc vài dấu hiệu để chẩn đoán nhanh: thấy <code>Ã</code> + một ký tự là chữ Latin có dấu 2 byte (é, à); thấy{' '}
              <code>á»</code> hay <code>áº</code> là chữ Việt 3 byte; thấy <code>ðŸ</code> là emoji; thấy <code>â€™</code> là dấu nháy
              cong ’. Chúng đều có nghĩa: <b>byte UTF-8 đang bị đọc như Windows-1252</b>.
            </p>
          </>
        ),
        code: 'text:@decode',
        log: log.warn(`hiển thị: "${mojiShow}"`),
      },
      () => {
        s.hlCols = [];
        s.hlBytes = [];
        s.latin = latin.map(latinShow);
        s.banner = L(`người dùng thấy: "${mojiShow}"`, 'danger');
        s.left = {
          title: 'Dấu hiệu mojibake',
          tone: 'danger',
          head: ['thấy', 'thật ra là'],
          rows: [
            ['Ã + 1 ký tự', 'Latin có dấu 2 byte (é, à)'],
            ['á» / áº + 1 ký tự', 'chữ Việt 3 byte (ệ, ộ, ấ)'],
            ['ðŸ + 2 ký tự', 'emoji 4 byte'],
            ['â€™  â€œ', 'nháy cong ’ “'],
          ],
        };
        s.right = { title: 'Đếm lại', tone: 'muted', lines: [L(`gốc: ${nCp} ký tự, ${nB} byte`), L(`hiển thị: ${latin.length} ký tự`, 'danger')] };
      },
    );

    r.step(
      {
        title: `Lưu nhầm lại: mã hoá kép, ${nB} → ${moji2} byte`,
        note: (
          <>
            <p>
              Tệ hơn: một service đọc sai như trên rồi <b>ghi lại</b> chuỗi "{mojiShow}" vào DB bằng UTF-8. Mỗi ký tự rác giờ được mã hoá
              thành 2–3 byte thật: từ {nB} byte lên <b>{moji2} byte</b>. Gọi là <i>double encoding</i>. Từ đây, mọi hệ thống đọc DB
              "đúng chuẩn UTF-8" cũng đều thấy rác.
            </p>
            <p>
              Dấu hiệu trong DB: <code>octet_length(name)</code> lớn bất thường so với <code>length(name)</code>, hoặc tìm thấy ký tự
              U+00C3 (Ã) trong cột tên người Việt.
            </p>
          </>
        ),
        log: log.warn(`octet_length = ${moji2} (gốc ${nB})`),
      },
      () => {
        s.right = {
          title: 'Mã hoá kép',
          tone: 'danger',
          lines: [L(`gốc:      ${nB} byte UTF-8`), L(`đọc sai:  "${mojiShow}"`, 'danger'), L(`ghi lại:  ${moji2} byte UTF-8`, 'danger'), L('DB giờ chứa rác "hợp lệ"', 'danger')],
        };
      },
    );

    r.step(
      {
        title: 'Còn cứu được không?',
        note: (
          <>
            <p>
              Thường là được, bằng cách làm ngược: mã hoá chuỗi rác lại bằng Windows-1252 (ra đúng {nB} byte ban đầu) rồi giải mã bằng
              UTF-8. Thư viện <code>ftfy</code> (Python) tự nhận diện và sửa kiểu lỗi này. Trong MySQL hay dùng{' '}
              <code>CONVERT(CAST(CONVERT(col USING latin1) AS BINARY) USING utf8mb4)</code>.
            </p>
            <p>
              Nhưng có chỗ mất vĩnh viễn: 5 byte 0x81, 0x8D, 0x8F, 0x90, 0x9D không có ký tự trong 1252. Chữ "ề" (E1 BB <b>81</b>) hay "ờ"
              (E1 BB <b>9D</b>) đi qua đường sai thường thành "?" và không khôi phục được. NBSP (0xA0) cũng hay bị trình soạn thảo đổi thành
              dấu cách. Vì vậy sửa từ gốc vẫn hơn sửa dữ liệu.
            </p>
          </>
        ),
        log: log.ok(`encode1252("${mojiShow}") → ${allBytes.map(hex2).join(' ').slice(0, 30)}… → decode utf-8 = "${str}"`),
      },
      () => {
        s.banner = L(`1252 → byte → UTF-8: "${str}"`, 'ok');
        s.right = {
          title: 'Đảo ngược',
          tone: 'ok',
          lines: [L(`"${mojiShow}"`, 'danger'), L('→ encode windows-1252', 'muted'), L(`→ ${allBytes.map(hex2).join(' ')}`.slice(0, 50)), L(`→ decode UTF-8 = "${str}"`, 'ok'), L('ề = E1 BB 81: 0x81 mất → "?"', 'danger')],
        };
      },
    );

    r.step(
      {
        title: 'Gốc rễ: mỗi ranh giới phải nói rõ bảng mã',
        note: (
          <>
            <p>
              Byte chỉ trở thành chữ khi có ai đó chọn bảng mã. Mỗi lần dữ liệu đi qua một <b>ranh giới</b> (HTTP, file, kết nối DB,
              terminal, Excel), bên đọc phải được <i>nói rõ</i> là UTF-8 thay vì tự đoán hoặc dùng mặc định của hệ điều hành.
            </p>
            <p>
              Ví dụ đoán sai kinh điển: Java trước JDK 18 dùng bảng mã mặc định của máy (Windows là cp1252), nên{' '}
              <code>new FileReader(f)</code> chạy đúng trên Linux mà ra rác trên Windows. JDK 18 (JEP 400) mới đổi mặc định thành UTF-8.
            </p>
          </>
        ),
        log: log.os('HTTP · HTML · DB · file · CSV: khai báo UTF-8'),
      },
      () => {
        s.banner = null;
        s.left = {
          title: 'Ranh giới và cách khai báo',
          tone: 'kernel',
          head: ['ranh giới', 'khai báo'],
          rows: [
            ['HTTP', 'Content-Type: …; charset=utf-8'],
            ['HTML', '<meta charset="utf-8">'],
            ['DB connection', 'utf8mb4 / client_encoding=UTF8'],
            ['đọc/ghi file', 'chỉ rõ UTF-8, không dùng mặc định'],
            ['CSV cho Excel', 'thêm BOM EF BB BF'],
          ],
        };
        s.right = { title: 'Đừng để ai đoán', tone: 'muted', lines: [L('byte không mang tên bảng mã'), L('mặc định hệ điều hành ≠ UTF-8', 'danger'), L('khai báo ở MỌI ranh giới', 'ok')] };
      },
    );

    r.step(
      {
        title: 'Kết nối DB sai charset: lỗi im lặng nhất',
        note: (
          <>
            <p>
              Ca khó nhất là kết nối DB. Nếu app gửi byte UTF-8 nhưng kết nối MySQL khai <code>latin1</code>, MySQL tưởng mỗi byte là một
              ký tự Latin-1 và "dịch" sang charset của cột: dữ liệu bị mã hoá kép ngay lúc INSERT. Đọc ra bằng cùng kết nối sai thì nó dịch
              ngược lại, nên <b>app vẫn thấy đúng</b>, chỉ công cụ khác (BI, export, service mới) thấy rác. Lỗi có thể nằm im nhiều năm.
            </p>
            <p>
              Cách kiểm: <code>SHOW VARIABLES LIKE 'character_set%'</code> (MySQL), <code>SHOW client_encoding</code> (PostgreSQL), và so{' '}
              <code>length</code> với <code>octet_length</code> của vài bản ghi có dấu.
            </p>
          </>
        ),
        code: 'encoding.sql:2-3',
        log: log.warn('character_set_client = latin1 (app gửi UTF-8)'),
      },
      () => {
        s.right = {
          title: 'Kiểm tra kết nối',
          tone: 'kernel',
          lines: [L('SHOW client_encoding;      -- UTF8'), L("SHOW VARIABLES LIKE 'character_set%';"), L('JDBC: characterEncoding=UTF-8', 'muted'), L(`octet_length = ${moji2}? → mã hoá kép`, 'danger')],
        };
      },
    );

    r.step(
      {
        title: 'Khai báo đúng: UTF-8 đọc ra đúng chữ',
        note: (
          <p>
            Sửa header thành <code>charset=utf-8</code>, bên nhận giải mã bằng UTF-8: các byte đầu và byte tiếp ghép lại đúng thành{' '}
            {nCp} ký tự "{str}". Cùng {nB} byte, chỉ khác bảng mã người đọc chọn.
          </p>
        ),
        code: 'text:@src',
        log: log.ok(`Content-Type: text/plain; charset=utf-8 → "${str}"`),
      },
      () => {
        s.third = null;
        s.hlCols = cps.map((_, i) => i);
        s.banner = L(`đọc bằng UTF-8: "${str}"`, 'ok');
        s.left = { title: 'Response', tone: 'net', lines: [L('HTTP/1.1 200 OK'), L('Content-Type: text/plain;'), L('    charset=utf-8', 'ok'), L(`Content-Length: ${nB}`)] };
        s.right = { title: 'Cùng byte, khác bảng mã', tone: 'ok', lines: [L(`UTF-8: "${str}"`, 'ok'), L(`1252:  "${mojiShow}"`, 'danger')] };
      },
    );

    r.step(
      {
        title: 'Tổng kết',
        note: (
          <>
            <p>
              Mojibake không phải dữ liệu hỏng mà là <b>byte đúng, bảng mã sai</b>. Nhận diện bằng dấu hiệu (Ã, á», ðŸ, â€™), sửa từ gốc
              bằng cách khai báo UTF-8 ở mọi ranh giới, và cẩn thận với mã hoá kép vì đó mới là chỗ dữ liệu có thể mất thật.
            </p>
            <p>
              Thử đổi <b>Inputs</b>: "Hà Nội 😀" (đủ cả 2, 3, 4 byte) hoặc thao tác "Chuẩn hoá NFC / NFD": lỗi ngược lại, hai chuỗi trông
              giống hệt nhau mà byte khác nhau.
            </p>
          </>
        ),
        code: 'text:@decode',
        log: log.ok('khai báo UTF-8 ở mọi ranh giới'),
      },
      () => {
        s.hlCols = [];
        s.banner = null;
        s.left = { title: 'Chẩn đoán nhanh', tone: 'danger', lines: [L('Ã  á»  ðŸ  â€™ → UTF-8 đọc như 1252'), L('octet_length lớn bất thường → mã hoá kép'), L('"?" thay cho chữ → đã mất byte', 'danger')] };
        s.right = { title: 'Phòng ngừa', tone: 'ok', lines: [L('HTTP charset=utf-8'), L('DB: utf8mb4 / UTF8 ở cả kết nối'), L('file: ghi rõ UTF-8'), L('CSV cho Excel: BOM')] };
      },
    );
  }

  /* ===== Chuẩn hoá NFC / NFD ===== */
  function buildNormalize() {
    const nfdStr = str.normalize('NFD');
    const nfd = analyze(nfdStr);
    const nfdB = nfd.reduce((a, c) => a + c.bytes.length, 0);
    const nfdU = nfd.reduce((a, c) => a + c.units.length, 0);
    const nfdCols = toCols(nfd);
    // màu: mọi code point NFD của cùng một ký tự gốc dùng màu của ký tự đó
    const owner: number[] = [];
    {
      let j = 0;
      cps.forEach((c, i) => {
        const len = [...c.ch.normalize('NFD')].length;
        for (let q = 0; q < len; q++) owner[j + q] = i;
        j += len;
      });
    }
    nfdCols.forEach((c, k) => (c.tone = COL_TONES[(owner[k] ?? 0) % COL_TONES.length]));
    const decomp = cps.map((c, i) => ({ i, parts: [...c.ch.normalize('NFD')] })).filter((d) => d.parts.length > 1);
    const nfdIdx = (i: number) => owner.map((o, k) => (o === i ? k : -1)).filter((k) => k >= 0);

    r.step(
      {
        title: 'Cùng một chữ, hai cách lưu',
        note: (
          <>
            <p>
              Unicode cho phép viết chữ có dấu theo hai cách. <b>NFC</b> (dựng sẵn): mỗi chữ có dấu là một code point, như hàng trên.{' '}
              <b>NFD</b> (tổ hợp): chữ cái gốc + các <i>dấu tổ hợp</i> (combining mark) đi sau, như hàng dưới. Trên màn hình hai hàng trông
              y hệt nhau.
            </p>
            <p>
              {decomp.length
                ? `Ở đây NFC tốn ${nB} byte (${nCp} code point), NFD tốn ${nfdB} byte (${nfd.length} code point).`
                : `Chuỗi này không có chữ có dấu nên NFC và NFD trùng nhau; thử "Việt" hoặc "café" ở Inputs.`}{' '}
              NFD đến từ đâu: bộ gõ Unikey chọn bảng mã "Unicode tổ hợp", tên file tạo trên macOS, chữ copy từ PDF.
            </p>
          </>
        ),
        log: log.os(`NFC ${nB} byte · NFD ${nfdB} byte`),
      },
      () => {
        s.nfd = nfdCols;
        s.left = { title: 'Hai dạng', tone: 'dns', lines: [L(`NFC: ${nCp} code point, ${nB} byte`), L(`NFD: ${nfd.length} code point, ${nfdB} byte`, 'kernel'), L('mắt thường: giống hệt', 'muted')] };
        s.right = { title: 'NFD đến từ đâu?', tone: 'muted', lines: [L('Unikey: "Unicode tổ hợp"'), L('tên file tạo trên macOS'), L('copy từ PDF, một số bàn phím')] };
      },
    );

    r.step(
      {
        title: 'Vì sao Unicode có hai cách?',
        note: (
          <>
            <p>
              Dấu tổ hợp cho phép ghép <i>bất kỳ</i> chữ nào với <i>bất kỳ</i> dấu nào (kể cả tổ hợp chưa ai đặt tên). Còn chữ dựng sẵn
              có mặt để tương thích với các bảng mã cũ vốn đã có "é", "ệ" thành một ô. Unicode coi hai cách là <b>tương đương chuẩn</b>{' '}
              (canonically equivalent): cùng nghĩa, cùng cách hiển thị.
            </p>
            <p>
              Khi một chữ có nhiều dấu, thứ tự dấu trong NFD được chuẩn hoá theo "lớp tổ hợp": dấu dưới chữ (dấu nặng, lớp 220) đứng trước
              dấu trên chữ (dấu mũ, lớp 230). Nhờ vậy mỗi chuỗi chỉ có đúng một dạng NFD.
            </p>
          </>
        ),
        log: log.os('NFC ≡ NFD (canonical equivalence)'),
      },
      () => {
        s.left = {
          title: 'Hai dạng chuẩn',
          tone: 'dns',
          head: ['dạng', 'cách viết', 'dùng ở'],
          rows: [
            ['NFC', 'dựng sẵn (ệ = 1 cp)', 'web, DB, hầu hết bàn phím'],
            ['NFD', 'tách (e + ◌̣ + ◌̂)', 'macOS (HFS+), xử lý dấu'],
          ],
        };
      },
    );

    decomp.slice(0, 2).forEach((d) => {
      const c = cps[d.i];
      const ks = nfdIdx(d.i);
      r.step(
        {
          title: `"${c.ch}" = ${d.parts.map((p) => (isMark(p.codePointAt(0) ?? 0) ? '◌' + p : p)).join(' + ')}`,
          note: (
            <p>
              NFC lưu "{c.ch}" là {uplus(c.cp)} ({c.bytes.map(hex2).join(' ')}, {c.bytes.length} byte). NFD tách thành{' '}
              {d.parts.length} code point: chữ gốc "{d.parts[0]}" và{' '}
              {d.parts
                .slice(1)
                .map((p) => MARK_NAME[p.codePointAt(0) ?? 0] ?? uplus(p.codePointAt(0) ?? 0))
                .join(', ')}
              . Mỗi dấu tổ hợp nằm trong khối U+0300–036F nên tốn 2 byte UTF-8, tổng cộng{' '}
              {d.parts.reduce((a, p) => a + utf8(p.codePointAt(0) ?? 0).length, 0)} byte.
            </p>
          ),
          log: log.app(`${uplus(c.cp)} → ${d.parts.map((p) => uplus(p.codePointAt(0) ?? 0)).join(' ')}`),
        },
        () => {
          s.hlCols = [d.i];
          s.hlNfd = ks;
          s.left = {
            title: `Tách "${c.ch}"`,
            tone: 'kernel',
            head: ['code point', 'là', 'UTF-8'],
            rows: [
              [uplus(c.cp), `${c.ch} (NFC)`, c.bytes.map(hex2).join(' ')],
              ...d.parts.map((p) => {
                const v = p.codePointAt(0) ?? 0;
                return [uplus(v), isMark(v) ? MARK_NAME[v] ?? 'dấu' : p, utf8(v).map(hex2).join(' ')];
              }),
            ],
            hl: [0],
          };
        },
      );
    });

    const eqRows = [
      ['byte UTF-8', String(nB), String(nfdB)],
      ['code point', String(nCp), String(nfd.length)],
      ['.length (UTF-16)', String(nU), String(nfdU)],
      ['ký tự người thấy', String(nG), String(nG)],
    ];
    r.step(
      {
        title: 'Mắt thấy giống, máy thấy khác',
        note: (
          <>
            <p>
              Máy so sánh chuỗi bằng cách so từng code unit hoặc từng byte. Hai dạng có byte khác nhau nên{' '}
              <code>"{str}" === "{str}"</code> (một NFC, một NFD) cho <b>{decomp.length ? 'false' : 'true'}</b>. Hash khác nhau, độ dài
              khác nhau, chỉ số grapheme là giống.
            </p>
            <p>Đây là lỗi rất khó thấy khi debug: in ra log thì hai chuỗi giống hệt, phải in byte (hex) mới thấy khác.</p>
          </>
        ),
        log: decomp.length ? log.warn(`nfc === nfd → false (${nB} vs ${nfdB} byte)`) : log.ok('nfc === nfd → true'),
      },
      () => {
        s.hlCols = [];
        s.hlNfd = [];
        s.left = { title: 'So sánh', tone: 'danger', lines: [L(`nfc === nfd  → ${decomp.length ? 'false' : 'true'}`, decomp.length ? 'danger' : 'ok'), L(`sha256(nfc) ${decomp.length ? '≠' : '='} sha256(nfd)`), L('in log: hai chuỗi y hệt nhau', 'muted'), L('in hex: mới thấy khác', 'kernel')] };
        s.right = { title: 'Đếm hai dạng', tone: 'kernel', head: ['', 'NFC', 'NFD'], rows: eqRows, hl: decomp.length ? [0, 1, 2] : [] };
      },
    );

    r.step(
      {
        title: 'Lỗi thật: tìm không thấy, "trùng tên" mà vẫn lọt',
        note: (
          <>
            <p>
              Người dùng đăng ký tên "{str}" từ máy Mac (NFD), sau đó tìm "{str}" từ điện thoại (NFC): <code>WHERE name = …</code> trả về 0
              dòng. Index unique trên <code>username</code> cũng không chặn được hai tài khoản "{str}" trông giống hệt nhau, mở đường cho
              giả mạo.
            </p>
            <p>Đăng nhập bằng mật khẩu có dấu cũng hỏng theo cách tương tự: hash của hai dạng khác nhau.</p>
          </>
        ),
        code: 'encoding.sql:7-8',
        log: log.warn(`SELECT … WHERE name = '${str}' → 0 rows`),
      },
      () => {
        s.right = {
          title: 'Bảng users',
          tone: 'danger',
          head: ['id', 'name', 'octet_length'],
          rows: [
            ['1', `${str} (NFC)`, String(nB)],
            ['2', `${str} (NFD)`, String(nfdB)],
          ],
          hl: [1],
        };
        s.left = { title: 'Truy vấn', tone: 'danger', lines: [L(`WHERE name = '${str}' (NFC)`), L('→ chỉ thấy dòng 1', 'danger'), L('unique index: 2 dòng "trùng"', 'danger')] };
      },
    );

    const cutN = nfd.slice(0, nCp).map((c) => c.ch).join('');
    r.step(
      {
        title: 'Lỗi thật: độ dài và cắt chuỗi sai',
        note: (
          <>
            <p>
              Cột <code>varchar({nCp})</code> trong PostgreSQL vừa đủ cho "{str}" dạng NFC ({nCp} code point). Dạng NFD có {nfd.length} code
              point nên {nfd.length > nCp ? <>bị từ chối: <code>value too long for type character varying({nCp})</code></> : 'vẫn vừa'}.
            </p>
            <p>
              Cắt NFD theo code point còn nguy hiểm hơn: lấy {nCp} code point đầu được "{cutN}", dấu bị rơi mất mà không có lỗi nào. Người
              đọc thấy một chữ khác hẳn.
            </p>
          </>
        ),
        log: nfd.length > nCp ? log.warn(`ERROR: value too long for type character varying(${nCp})`) : log.ok('vừa cột'),
      },
      () => {
        s.hlNfd = nfd.map((_, k) => (k >= nCp ? k : -1)).filter((k) => k >= 0);
        s.left = { title: `Cắt ${nCp} code point đầu của NFD`, tone: 'danger', lines: [L(`NFD: ${nfd.length} code point`), L(`[...s].slice(0, ${nCp}) → "${cutN}"`, 'danger'), L('dấu rơi mất, không lỗi nào', 'danger')] };
        s.right = { title: `varchar(${nCp})`, tone: 'kernel', lines: [L(`NFC: ${nCp} ≤ ${nCp} ✓`, 'ok'), L(`NFD: ${nfd.length} ${nfd.length > nCp ? '>' : '≤'} ${nCp}`, nfd.length > nCp ? 'danger' : 'ok')] };
      },
    );

    r.step(
      {
        title: 'Sửa: chuẩn hoá NFC ở cửa vào',
        note: (
          <>
            <p>
              Quy tắc: <b>chuẩn hoá về NFC ngay khi dữ liệu đi vào hệ thống</b> (request API, import file), trước khi validate, lưu, hash
              hay so sánh. Sau đó mọi tầng phía sau chỉ còn một dạng. NFC được chọn vì gọn hơn và là dạng hầu hết bàn phím, web và W3C
              khuyến nghị.
            </p>
            <p>
              Mỗi ngôn ngữ có sẵn: JS <code>s.normalize("NFC")</code>, Java <code>Normalizer.normalize</code>, C# <code>Normalize()</code>,
              Go <code>norm.NFC.String</code>, Rust <code>.nfc()</code>.
            </p>
          </>
        ),
        code: 'text:@nfc',
        log: log.ok(`normalize("NFC") → ${nB} byte, nfc === nfd → true`),
      },
      () => {
        s.nfd = toCols(cps);
        s.nfdLabel = 'NFD→NFC';
        s.hlNfd = cps.map((_, i) => i);
        s.left = { title: 'Sau khi chuẩn hoá', tone: 'ok', lines: [L(`hàng dưới: ${nCp} code point, ${nB} byte`, 'ok'), L('nfc === normalize(nfd) → true', 'ok'), L('chuẩn hoá TRƯỚC validate/lưu/hash', 'kernel')] };
        s.right = { title: 'Đếm hai dạng', tone: 'ok', head: ['', 'NFC', 'đã chuẩn hoá'], rows: eqRows.map((row) => [row[0], row[1], row[1]]) };
      },
    );

    r.step(
      {
        title: 'Trong DB: normalize() và dọn dữ liệu cũ',
        note: (
          <>
            <p>
              Dữ liệu đã lỡ lưu thì sửa trong DB. PostgreSQL 13+ có <code>normalize(text, NFC)</code> và điều kiện{' '}
              <code>IS NFC NORMALIZED</code> (cần DB encoding UTF8): đếm trước bao nhiêu dòng chưa chuẩn rồi <code>UPDATE</code>. Nếu cột có
              index unique, phải xử lý các cặp trùng trước khi update, không thì lệnh lỗi giữa chừng.
            </p>
            <p>Có thể thêm <code>CHECK (name IS NFC NORMALIZED)</code> để DB tự chặn từ nay về sau.</p>
          </>
        ),
        code: 'encoding.sql:9-12',
        log: log.app('UPDATE users SET name = normalize(name, NFC) WHERE name IS NOT NFC NORMALIZED'),
      },
      () => {
        s.hlNfd = [];
        s.right = {
          title: 'Bảng users sau khi dọn',
          tone: 'ok',
          head: ['id', 'name', 'octet_length'],
          rows: [
            ['1', `${str} (NFC)`, String(nB)],
            ['2', `${str} (NFC)`, String(nB)],
          ],
          hl: [1],
        };
      },
    );

    r.step(
      {
        title: 'NFC chưa phải là tìm kiếm',
        note: (
          <>
            <p>
              NFC chỉ đảm bảo cùng chữ thì cùng byte. Người dùng gõ "viet" muốn thấy "Việt" là chuyện khác: cần <b>bỏ dấu và bỏ hoa thường</b>{' '}
              khi so sánh. Cách làm: collation không phân biệt dấu (MySQL <code>utf8mb4_0900_ai_ci</code>), extension <code>unaccent</code>{' '}
              của PostgreSQL, hoặc full-text search (bài <a href="#/lesson/full-text-search">Tìm kiếm toàn văn</a>).
            </p>
            <p>
              Với username, nhiều hệ thống dùng <b>NFKC</b> (chuẩn hoá cả ký tự "tương thích"): "ﬁ" thành "fi", chữ toàn khổ "Ａ" thành "A",
              để chặn tên giả mạo trông giống nhau.
            </p>
          </>
        ),
        log: log.os('NFC: cùng chữ cùng byte · ai_ci/unaccent: bỏ dấu khi tìm'),
      },
      () => {
        s.left = {
          title: 'So sánh ở mức nào?',
          tone: 'dns',
          head: ['mức', 'coi là bằng nhau'],
          rows: [
            ['byte', 'chỉ khi y hệt byte'],
            ['NFC', 'ệ (1 cp) = e + ◌̣ + ◌̂'],
            ['NFKC', 'ﬁ = fi, Ａ = A'],
            ['bỏ dấu + hoa thường', 'Việt = viet = VIET'],
          ],
        };
        s.right = { title: 'Công cụ', tone: 'muted', lines: [L('MySQL: utf8mb4_0900_ai_ci'), L('PostgreSQL: unaccent, ICU collation'), L('search: analyzer bỏ dấu')] };
      },
    );

    r.step(
      {
        title: 'Tổng kết',
        note: (
          <>
            <p>
              Hai chuỗi trông y hệt chưa chắc bằng nhau: NFC và NFD khác byte, khác độ dài, khác hash. Chuẩn hoá NFC ở cửa vào, kiểm tra
              bằng <code>IS NFC NORMALIZED</code>, và dùng collation/bỏ dấu cho tìm kiếm.
            </p>
            <p>
              Thử đổi <b>Inputs</b>: "Hà Nội 😀" (hai chữ bị tách, emoji không đổi) hoặc thao tác "Cắt theo byte" và "Mã hoá & đếm độ dài".
            </p>
          </>
        ),
        code: 'text:@nfc',
        log: log.ok('normalize NFC trước khi lưu và so sánh'),
      },
      () => {
        s.left = { title: 'Nhớ', tone: 'ok', lines: [L('trông giống ≠ bằng nhau'), L('chuẩn hoá NFC ở cửa vào', 'ok'), L('DB: IS NFC NORMALIZED (PG 13+)'), L('tìm kiếm: bỏ dấu, bỏ hoa thường')] };
        s.right = { title: 'Đếm hai dạng', tone: 'kernel', head: ['', 'NFC', 'NFD'], rows: eqRows };
      },
    );
  }
}

function utf8Len(str: string): number {
  let n = 0;
  for (const ch of str) n += utf8(ch.codePointAt(0) ?? 0).length;
  return n;
}

/* ---------------- Hiển thị ---------------- */

const AREA_X = 128;
const AREA_W = 812;

function PanelView({ x, y, w, h, p }: { x: number; y: number; w: number; h: number; p: Panel }) {
  if (p.rows) {
    return (
      <Html x={x} y={y} w={w} h={h}>
        <MiniTable title={p.title} head={p.head ?? []} rows={p.rows} highlight={p.hl ?? []} tone={p.tone} />
      </Html>
    );
  }
  return (
    <Box x={x} y={y} w={w} h={h} title={p.title} tone={p.tone}>
      {(p.lines ?? []).slice(0, 7).map((l, i) => (
        <text
          key={i}
          x={14}
          y={58 + i * 20}
          fontSize={12}
          className={`mono ${l.tone ? `tone-${l.tone}` : ''}`}
          style={{ fill: l.tone && l.tone !== 'muted' ? 'var(--tone)' : l.tone === 'muted' ? 'var(--muted)' : 'var(--text)', whiteSpace: 'pre' }}
        >
          {l.t}
        </text>
      ))}
    </Box>
  );
}

function Strip({
  cols,
  x0,
  cw,
  y,
  gh,
  gsize,
  known,
  showCp,
  hl,
  hlBytes,
  badBytes,
  cut,
  prefix,
}: {
  cols: Col[];
  x0: number;
  cw: number;
  y: number;
  gh: number;
  gsize: number;
  known: boolean[] | null;
  showCp: boolean;
  hl: number[];
  hlBytes: number[];
  badBytes: number[];
  cut: number | null;
  prefix: string;
}) {
  let b = 0;
  const out: ReactNode[] = [];
  cols.forEach((c, i) => {
    const bx = x0 + b * cw;
    const w = c.bytes.length * cw;
    const isKnown = known ? known[i] : true;
    const isHl = hl.includes(i);
    out.push(
      <g key={`${prefix}g${i}`} className={`tone-${c.tone}`}>
        <rect
          x={bx + 2}
          y={y}
          width={w - 4}
          height={gh}
          rx={8}
          style={{ fill: 'var(--tone-bg)', stroke: isHl ? 'var(--c-kernel)' : 'var(--tone)', strokeWidth: isHl ? 3 : 1.4, transition: 'all .3s' }}
        />
        <text x={bx + w / 2} y={y + gh / 2 + gsize * 0.36} textAnchor="middle" fontSize={gsize} fontWeight={600}>
          {c.glyph}
        </text>
        {showCp && (
          <text x={bx + w / 2} y={y + gh + 15} textAnchor="middle" fontSize={10} className="mono" style={{ fill: 'var(--muted)' }}>
            {c.cp}
          </text>
        )}
      </g>,
    );
    c.bytes.forEach((h, k) => {
      const idx = b + k;
      const x = x0 + idx * cw;
      const by = y + gh + 22;
      const dropped = cut != null && idx >= cut;
      const bad = badBytes.includes(idx);
      const tone: Tone = bad ? 'danger' : isKnown ? c.tone : 'muted';
      const hb = hlBytes.includes(idx);
      out.push(
        <g key={`${prefix}b${idx}`} className={`tone-${tone}`} style={{ opacity: dropped && !bad ? 0.3 : 1, transition: 'opacity .3s' }}>
          <rect
            x={x + 2}
            y={by}
            width={cw - 4}
            height={32}
            rx={6}
            style={{
              fill: isKnown ? 'var(--tone-bg)' : 'transparent',
              stroke: hb ? 'var(--c-kernel)' : 'var(--tone)',
              strokeWidth: hb ? 2.6 : 1.3,
              strokeDasharray: isKnown ? undefined : '4 3',
              transition: 'all .3s',
            }}
          />
          <text x={x + cw / 2} y={by + 21} textAnchor="middle" fontSize={14} fontWeight={600} className="mono" style={{ fill: isKnown ? 'var(--text)' : 'var(--muted)' }}>
            {isKnown ? h : '?'}
          </text>
        </g>,
      );
    });
    b += c.bytes.length;
  });
  return <>{out}</>;
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const nbTop = s.cols.reduce((a, c) => a + c.bytes.length, 0);
  const nbNfd = s.nfd ? s.nfd.reduce((a, c) => a + c.bytes.length, 0) : 0;
  const nb = Math.max(nbTop, nbNfd, 1);
  const cw = Math.min(60, Math.floor(AREA_W / nb));
  const x0 = AREA_X + (AREA_W - nb * cw) / 2;
  const isNorm = s.op === 'normalize';
  const starts: number[] = [];
  let acc = 0;
  for (const c of s.cols) {
    starts.push(acc);
    acc += c.bytes.length;
  }

  // ngoặc grapheme
  const groups: { a: number; b: number; n: number }[] = [];
  s.cols.forEach((c, i) => {
    const last = groups[groups.length - 1];
    if (last && s.cols[i - 1].g === c.g) {
      last.b = starts[i] + c.bytes.length;
      last.n++;
    } else groups.push({ a: starts[i], b: starts[i] + c.bytes.length, n: 1 });
  });

  return (
    <Stage label="Ký tự, code point và byte UTF-8">
      <Label x={16} y={32} size={20} weight={700}>
        Chuỗi: “{s.text}”
      </Label>
      <Label x={944} y={32} size={14} anchor="end" tone="muted">
        thao tác: {OP_LABEL[s.op]}
      </Label>

      {/* nhãn hàng */}
      <Label x={16} y={96} size={14} tone="muted">
        {isNorm ? 'NFC' : 'ký tự'}
      </Label>
      {s.showCp && (
        <Label x={16} y={128} size={13} tone="muted">
          code point
        </Label>
      )}
      <Label x={16} y={158} size={14} tone="muted">
        UTF-8
      </Label>

      {s.graph &&
        groups.map((g, i) => (
          <path
            key={`gr${i}`}
            d={`M${x0 + g.a * cw + 4},${64} L${x0 + g.a * cw + 4},${57} L${x0 + g.b * cw - 4},${57} L${x0 + g.b * cw - 4},${64}`}
            className={g.n > 1 ? 'tone-danger' : 'tone-ok'}
            style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: g.n > 1 ? 2.5 : 1.5 }}
          />
        ))}

      <Strip
        cols={s.cols}
        x0={x0}
        cw={cw}
        y={68}
        gh={46}
        gsize={26}
        known={s.known}
        showCp={s.showCp}
        hl={s.hlCols}
        hlBytes={s.hlBytes}
        badBytes={s.badBytes}
        cut={s.cut}
        prefix="t"
      />

      {/* hàng thứ ba */}
      {s.third === 'units' && (
        <>
          <Label x={16} y={206} size={14} tone="muted">
            UTF-16
          </Label>
          {s.cols.map((c, i) => {
            const bx = x0 + starts[i] * cw;
            const w = (c.bytes.length * cw) / c.units.length;
            return c.units.map((u, k) => {
              const hl = s.hlUnits.includes(i * 4 + k);
              const sur = c.units.length > 1;
              return (
                <g key={`u${i}-${k}`} className={`tone-${sur ? 'danger' : c.tone}`}>
                  <rect
                    x={bx + k * w + 2}
                    y={186}
                    width={w - 4}
                    height={30}
                    rx={6}
                    style={{ fill: 'var(--tone-bg)', stroke: hl ? 'var(--c-kernel)' : 'var(--tone)', strokeWidth: hl ? 2.6 : 1.2 }}
                  />
                  <text x={bx + k * w + w / 2} y={206} textAnchor="middle" fontSize={12} className="mono">
                    {u}
                  </text>
                </g>
              );
            });
          })}
        </>
      )}
      {s.third === 'latin' && (
        <>
          <Label x={16} y={206} size={14} tone="muted">
            đọc 1252
          </Label>
          {s.latin.map((ch, i) => {
            const x = x0 + i * cw;
            if (!ch) {
              return <rect key={`l${i}`} x={x + 2} y={186} width={cw - 4} height={30} rx={6} style={{ fill: 'none', stroke: 'var(--line-2)', strokeDasharray: '4 3' }} />;
            }
            const asc = ch === '␣' || (ch.length === 1 && ch.charCodeAt(0) < 0x80);
            return (
              <g key={`l${i}`} className={`tone-${asc ? 'ok' : 'danger'}`}>
                <rect x={x + 2} y={186} width={cw - 4} height={30} rx={6} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.3 }} />
                <text x={x + cw / 2} y={207} textAnchor="middle" fontSize={ch.length > 1 ? 10 : 17} fontWeight={600} className={ch.length > 1 ? 'mono' : undefined}>
                  {ch}
                </text>
              </g>
            );
          })}
        </>
      )}

      {/* hàng NFD */}
      {s.nfd && (
        <>
          <Label x={16} y={222} size={14} tone="muted">
            {s.nfdLabel}
          </Label>
          <Label x={16} y={282} size={14} tone="muted">
            UTF-8
          </Label>
          <Strip
            cols={s.nfd}
            x0={x0}
            cw={cw}
            y={196}
            gh={40}
            gsize={22}
            known={null}
            showCp
            hl={s.hlNfd}
            hlBytes={[]}
            badBytes={[]}
            cut={null}
            prefix="n"
          />
        </>
      )}

      {/* vạch cắt */}
      {s.cut != null && (
        <g className={`tone-${s.cutTone}`}>
          <line
            x1={x0 + s.cut * cw}
            x2={x0 + s.cut * cw}
            y1={60}
            y2={s.third ? 224 : 190}
            style={{ stroke: 'var(--tone)', strokeWidth: 2.5, strokeDasharray: '6 4', transition: 'all .4s' }}
          />
          <text
            x={Math.max(70, Math.min(890, x0 + s.cut * cw))}
            y={s.third ? 244 : 210}
            textAnchor="middle"
            fontSize={14}
            fontWeight={600}
            style={{ fill: 'var(--tone)', transition: 'all .4s' }}
          >
            ✂ giữ {s.cut} byte
          </text>
        </g>
      )}

      {s.banner && (
        <g className={`tone-${s.banner.tone ?? 'muted'}`}>
          <rect x={150} y={256} width={660} height={40} rx={10} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.6 }} />
          <text x={480} y={283} textAnchor="middle" fontSize={20} fontWeight={700} style={{ fill: 'var(--tone)' }}>
            {s.banner.t}
          </text>
        </g>
      )}

      <PanelView x={16} y={316} w={452} h={208} p={s.left} />
      <PanelView x={484} y={316} w={460} h={208} p={s.right} />
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần hiểu bảng mã?</h2>
      <p>
        Backend nào cũng nhận chữ từ người dùng, lưu vào DB, gửi qua HTTP, ghi log, xuất CSV. Mỗi bước là một chỗ byte được biến thành chữ
        hoặc ngược lại. Hiểu UTF-8 giúp bạn trả lời những câu hỏi rất thực tế: vì sao tên khách hàng thành "Nguyá»…n", vì sao INSERT emoji
        bị lỗi 1366, vì sao validate "tối đa 20 ký tự" ở API khác với DB, vì sao tìm "Việt" không ra dù dữ liệu có.
      </p>

      <h2>Cách hoạt động</h2>
      <ul>
        <li>
          <b>Ký tự → code point</b>: Unicode gán cho mỗi ký tự một số U+0000…U+10FFFF. 128 số đầu trùng ASCII.
        </li>
        <li>
          <b>Code point → byte</b>: một <i>cách mã hoá</i>. UTF-8 dùng 1–4 byte, byte đầu báo độ dài (<code>0</code>, <code>110</code>,{' '}
          <code>1110</code>, <code>11110</code>), byte tiếp theo luôn là <code>10xxxxxx</code>. UTF-16 dùng 1 hoặc 2 đơn vị 16 bit; ký tự
          &gt; U+FFFF thành cặp surrogate.
        </li>
        <li>
          <b>Code point → chữ người thấy</b>: một grapheme có thể gồm nhiều code point (chữ + dấu tổ hợp, cờ, emoji nối bằng ZWJ).
        </li>
      </ul>

      <h2>Bảng so sánh: cùng chuỗi, bốn độ dài</h2>
      <table>
        <thead>
          <tr>
            <th>Chuỗi</th>
            <th>Byte UTF-8</th>
            <th>Code unit UTF-16 (JS .length)</th>
            <th>Code point</th>
            <th>Grapheme</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Viet</td>
            <td>4</td>
            <td>4</td>
            <td>4</td>
            <td>4</td>
          </tr>
          <tr>
            <td>Việt (NFC)</td>
            <td>6</td>
            <td>4</td>
            <td>4</td>
            <td>4</td>
          </tr>
          <tr>
            <td>Việt (NFD)</td>
            <td>8</td>
            <td>6</td>
            <td>6</td>
            <td>4</td>
          </tr>
          <tr>
            <td>😀</td>
            <td>4</td>
            <td>2</td>
            <td>1</td>
            <td>1</td>
          </tr>
          <tr>
            <td>🇻🇳</td>
            <td>8</td>
            <td>4</td>
            <td>2</td>
            <td>1</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp và hiểu nhầm</h2>
      <ul>
        <li>
          <b>"Unicode là 2 byte mỗi ký tự."</b> Sai. Unicode là bảng đánh số; số byte tuỳ cách mã hoá. UTF-8 dùng 1–4 byte, UTF-16 dùng 2
          hoặc 4.
        </li>
        <li>
          <b>Cắt theo byte hoặc theo code unit</b> giữa một ký tự: ra "�" hoặc nửa surrogate. Rust panic, các ngôn ngữ khác im lặng.
        </li>
        <li>
          <b>MySQL <code>utf8</code></b> chỉ là utf8mb3 (tối đa 3 byte): emoji lỗi 1366. Dùng <code>utf8mb4</code> cho bảng, cột và kết nối.
        </li>
        <li>
          <b>Mojibake</b> ("Viá»‡t", "cafÃ©"): byte UTF-8 bị đọc như Windows-1252. Không phải dữ liệu hỏng, nhưng ghi lại thì thành mã hoá kép.
        </li>
        <li>
          <b>NFC vs NFD</b>: hai chuỗi trông giống hệt mà <code>===</code> trả false. Chuẩn hoá NFC ở cửa vào.
        </li>
        <li>
          <b>Content-Length</b> tính bằng <code>s.length</code> thay vì số byte.
        </li>
        <li>
          <b>CSV mở bằng Excel</b> ra chữ rác: Excel đoán bảng mã theo máy, thêm BOM (EF BB BF) ở đầu file UTF-8 để nó nhận ra.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <pre>
        <code>{`# Xem byte của một chuỗi
printf 'Việt' | xxd            # 00000000: 5669 e1bb 8774   Vi...t
printf 'Việt' | wc -c          # 6 (byte)
printf 'Việt' | wc -m          # 4 (ký tự, cần locale UTF-8)

# Đoán bảng mã của file, chuyển bảng mã
file -i data.csv               # text/plain; charset=utf-8
iconv -f WINDOWS-1258 -t UTF-8 old.txt > new.txt

# PostgreSQL
SELECT length(name), octet_length(name), name IS NFC NORMALIZED FROM users;

# Node: bốn độ dài
node -e 's="🇻🇳";console.log(Buffer.byteLength(s),s.length,[...s].length)'`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/binary-numbers">Số nhị phân &amp; hex</a> (đọc byte), <a href="#/lesson/http-basics">HTTP cơ bản</a>{' '}
        (header Content-Type), <a href="#/lesson/schema-design">Thiết kế schema</a> (chọn kiểu cột),{' '}
        <a href="#/lesson/full-text-search">Tìm kiếm toàn văn</a> (bỏ dấu khi tìm).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'text-encoding',
  section: 'arch',
  order: 309,
  level: 'Fresher',
  title: 'Ký tự: ASCII, Unicode & UTF-8',
  short: 'Unicode & UTF-8',
  summary:
    'Chữ "Việt" tốn bao nhiêu byte? Từ ASCII tới code point Unicode và mã hoá UTF-8 độ dài thay đổi: vì sao cắt chuỗi theo byte làm vỡ chữ, emoji dài 2 trong JavaScript và MySQL cần utf8mb4.',
  code: [
    { name: 'text', lang: 'go', source: '', variants: TEXT, caption: 'Đếm 4 loại độ dài, cắt an toàn, đọc sai bảng mã' },
    { name: 'encoding.sql', lang: 'sql', source: SQL, caption: 'Độ dài và chuẩn hoá trong PostgreSQL' },
  ],
  inputs: [
    {
      key: 'text',
      label: 'Chuỗi mẫu',
      type: 'select',
      options: [
        { value: 'viet', label: 'Việt' },
        { value: 'cafe', label: 'café' },
        { value: 'hanoi', label: 'Hà Nội 😀' },
        { value: 'pho', label: 'Phở 🇻🇳' },
      ],
    },
    {
      key: 'op',
      label: 'Thao tác',
      type: 'select',
      options: [
        { value: 'encode', label: 'Mã hoá & đếm độ dài' },
        { value: 'cut', label: 'Cắt theo byte' },
        { value: 'mojibake', label: 'Đọc sai bảng mã (mojibake)' },
        { value: 'normalize', label: 'Chuẩn hoá NFC / NFD' },
      ],
    },
  ],
  defaults: { text: 'viet', op: 'encode' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Byte cùng màu = cùng một ký tự' },
    { tone: 'kernel', label: 'Đang xét' },
    { tone: 'danger', label: 'Byte hỏng / đọc sai / surrogate' },
    { tone: 'ok', label: 'Kết quả đúng' },
  ],
};

export default lesson;
