import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Label, Packet, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Scene = 'mem' | 'frame' | 'formats';
interface Line {
  text: string;
  tone?: Tone;
}
interface S {
  scene: Scene;
  /** Giá trị đang xét ở thanh trên cùng. */
  val: number;
  valName: string;
  hlBytes: number[];
  be: 'hidden' | 'empty' | 'full';
  le: 'hidden' | 'empty' | 'full';
  mine: 'be' | 'le' | null;
  beNote: Line | null;
  leNote: Line | null;
  /** Ô nhớ được tô (địa chỉ 0..3) trong hộp big/little. */
  cellHl: { box: 'be' | 'le'; cells: number[] } | null;
  term: Line[];
  facts: Line[];
  /* frame */
  sent: boolean;
  pkt: 'none' | 'wire' | 'gone';
  recv: boolean;
  recvBytes: number[];
  decodeFn: string;
  decoded: { value: number; tone: Tone } | null;
  result: Line | null;
  verdict: Line | null;
  mark: { value: number; tone: Tone } | null;
  /* formats */
  cards: number;
  cardHl: number;
}

const MAX_FRAME = 16 * 1024 * 1024;
const BYTE_TONE: Tone[] = ['dns', 'net', 'hw', 'app'];

const bytesOf = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const fromBytes = (b: number[]) => b.reduce((acc, x) => acc * 256 + x, 0);
const hx = (b: number) => b.toString(16).toUpperCase().padStart(2, '0');
const hex8 = (n: number) => '0x' + n.toString(16).toUpperCase().padStart(8, '0');
const grp = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
function human(n: number) {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GiB`;
  if (n >= 1024 ** 2) return `${Math.round(n / 1024 ** 2)} MiB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KiB`;
  return `${n} B`;
}

const FRAME: CodeFile['variants'] = {
  go: {
    file: 'frame.go',
    source: `// frame.go: giao thức tự định nghĩa [độ dài 4 byte][payload]
package frame

import (
	"encoding/binary"
	"errors"
	"io"
)

const maxFrame = 16 << 20 // 16 MiB: trần độ dài «limitc»

func WriteFrame(w io.Writer, payload []byte) error {
	hdr := make([]byte, 4)
	binary.BigEndian.PutUint32(hdr, uint32(len(payload))) // network byte order «write»
	if _, err := w.Write(hdr); err != nil { «send»
		return err
	}
	_, err := w.Write(payload) «send»
	return err
}

func ReadFrame(r io.Reader) ([]byte, error) {
	hdr := make([]byte, 4)
	if _, err := io.ReadFull(r, hdr); err != nil { «readhdr»
		return nil, err
	}
	n := binary.BigEndian.Uint32(hdr) «decode»
	// SAI: binary.NativeEndian.Uint32(hdr) hay ép con trỏ *(*uint32) «wrong»
	if n > maxFrame { «limit»
		return nil, errors.New("frame too large") «limit»
	}
	buf := make([]byte, n) «alloc»
	_, err := io.ReadFull(r, buf) «payload»
	return buf, err
}`,
  },
  node: {
    file: 'frame.ts',
    source: `// frame.ts: giao thức [độ dài 4 byte][payload] trên net.Socket
import type { Socket } from 'node:net';

const MAX_FRAME = 16 * 1024 * 1024; // 16 MiB: trần độ dài «limitc»

export function writeFrame(sock: Socket, payload: Buffer) {
  const hdr = Buffer.alloc(4);
  hdr.writeUInt32BE(payload.length, 0); // network byte order «write»
  sock.write(Buffer.concat([hdr, payload])); «send»
}

// Gọi trong sock.on('data'); acc là phần dữ liệu còn dư từ lần trước
export function readFrames(acc: Buffer, onFrame: (b: Buffer) => void): Buffer {
  while (acc.length >= 4) { «readhdr»
    const n = acc.readUInt32BE(0); «decode»
    // SAI: acc.readUInt32LE(0), hoặc chọn hàm theo os.endianness() «wrong»
    if (n > MAX_FRAME) throw new Error('frame too large'); «limit»
    if (acc.length < 4 + n) break; // chưa đủ payload: chờ thêm data «alloc»
    onFrame(acc.subarray(4, 4 + n)); «payload»
    acc = acc.subarray(4 + n);
  }
  return acc;
}`,
  },
  java: {
    file: 'FrameCodec.java',
    source: `// FrameCodec.java: giao thức [độ dài 4 byte][payload]
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;

public final class FrameCodec {
  static final int MAX_FRAME = 16 << 20; // 16 MiB: trần độ dài «limitc»

  public static void write(DataOutputStream out, byte[] payload) throws IOException {
    out.writeInt(payload.length); // DataOutputStream luôn ghi big-endian «write»
    out.write(payload); «send»
    out.flush(); «send»
  }

  public static byte[] read(DataInputStream in) throws IOException {
    byte[] hdr = in.readNBytes(4); «readhdr»
    int n = ByteBuffer.wrap(hdr).getInt(); // ByteBuffer mặc định BIG_ENDIAN «decode»
    // SAI: .order(ByteOrder.LITTLE_ENDIAN) hay ByteOrder.nativeOrder() «wrong»
    if (n < 0 || n > MAX_FRAME) throw new IOException("frame too large"); «limit»
    byte[] buf = new byte[n]; «alloc»
    in.readFully(buf); «payload»
    return buf;
  }
}`,
  },
  csharp: {
    file: 'FrameCodec.cs',
    source: `// FrameCodec.cs: giao thức [độ dài 4 byte][payload] trên NetworkStream
using System.Buffers.Binary;

public static class FrameCodec
{
    const int MaxFrame = 16 << 20; // 16 MiB: trần độ dài «limitc»

    public static async Task WriteAsync(Stream s, byte[] payload)
    {
        var hdr = new byte[4];
        BinaryPrimitives.WriteUInt32BigEndian(hdr, (uint)payload.Length); «write»
        await s.WriteAsync(hdr); «send»
        await s.WriteAsync(payload); «send»
    }

    public static async Task<byte[]> ReadAsync(Stream s)
    {
        var hdr = new byte[4];
        await s.ReadExactlyAsync(hdr); «readhdr»
        uint n = BinaryPrimitives.ReadUInt32BigEndian(hdr); «decode»
        // SAI: BitConverter.ToUInt32(hdr) đọc theo thứ tự của máy «wrong»
        if (n > MaxFrame) throw new InvalidDataException("frame too large"); «limit»
        var buf = new byte[n]; «alloc»
        await s.ReadExactlyAsync(buf); «payload»
        return buf;
    }
}`,
  },
  rust: {
    file: 'frame.rs',
    source: `// frame.rs: giao thức [độ dài 4 byte][payload] với tokio
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

const MAX_FRAME: u32 = 16 << 20; // 16 MiB: trần độ dài «limitc»

pub async fn write_frame(s: &mut TcpStream, payload: &[u8]) -> std::io::Result<()> {
    let hdr = (payload.len() as u32).to_be_bytes(); // network byte order «write»
    s.write_all(&hdr).await?; «send»
    s.write_all(payload).await «send»
}

pub async fn read_frame(s: &mut TcpStream) -> std::io::Result<Vec<u8>> {
    let mut hdr = [0u8; 4];
    s.read_exact(&mut hdr).await?; «readhdr»
    let n = u32::from_be_bytes(hdr); «decode»
    // SAI: u32::from_le_bytes(hdr) hay u32::from_ne_bytes(hdr) «wrong»
    if n > MAX_FRAME { «limit»
        return Err(std::io::Error::other("frame too large")); «limit»
    }
    let mut buf = vec![0u8; n as usize]; «alloc»
    s.read_exact(&mut buf).await?; «payload»
    Ok(buf)
}`,
  },
};

const XXD = `# Máy này little hay big-endian?
lscpu | grep "Byte Order"        # Byte Order: Little Endian
# Ghi 0x0A0B0C0D theo thứ tự big-endian rồi xem từng byte
printf '\\x0a\\x0b\\x0c\\x0d' > be.bin
xxd be.bin                       # 00000000: 0a0b 0c0d
# Bẫy: hexdump mặc định gộp 2 byte và in theo thứ tự của máy
hexdump be.bin                   # 0000000 0b0a 0d0c
hexdump -C be.bin                # 00000000  0a 0b 0c 0d
# Xem 4 byte độ dài frame thật trên dây
sudo tcpdump -i lo -X 'tcp port 9000'`;

/* ---------------- Kịch bản ---------------- */

function build(inputs: Record<string, unknown>) {
  const N = parseInt(String(inputs.num ?? '0x0A0B0C0D'), 16) >>> 0;
  const LEN = Number(inputs.len ?? 42);
  const cpu = String(inputs.cpu ?? 'little') as 'little' | 'big';
  const read = String(inputs.read ?? 'be') as 'be' | 'native';

  const B = bytesOf(N);
  const NB = B.map(hx).join(' ');
  const LEb = [...B].reverse();
  const asWrong = fromBytes(LEb);
  const cpuName = cpu === 'little' ? 'x86-64 / ARM64 (little-endian)' : 'máy big-endian (s390x)';
  const mine: 'be' | 'le' = cpu === 'little' ? 'le' : 'be';
  const low16 = (B[2] << 8) | B[3];

  const r = recorder<S>({
    scene: 'mem',
    val: N,
    valName: 'uint32 n',
    hlBytes: [],
    be: 'hidden',
    le: 'hidden',
    mine: null,
    beNote: null,
    leNote: null,
    cellHl: null,
    term: [],
    facts: [],
    sent: false,
    pkt: 'none',
    recv: false,
    recvBytes: [],
    decodeFn: '',
    decoded: null,
    result: null,
    verdict: null,
    mark: null,
    cards: 0,
    cardHl: -1,
  });

  /* ---------- Phần 1: một số trong bộ nhớ ---------- */
  r.step(
    {
      title: `Số ${hex8(N)} cần 4 byte`,
      note: (
        <>
          <p>
            Một <code>uint32</code> có 32 bit, tức 4 byte: <b>{NB}</b>. Byte bên trái nhất (0x{hx(B[0])}) nhân với 2²⁴ nên gọi là
            byte cao nhất (<b>MSB</b>); byte bên phải (0x{hx(B[3])}) nhân với 1, là byte thấp nhất (<b>LSB</b>).
          </p>
          <p>
            Nhưng RAM, file và socket chỉ biết từng byte nối tiếp nhau. Phải có một quy ước: byte nào được ghi trước? Quy ước đó gọi là{' '}
            <b>endianness</b> (thứ tự byte).
          </p>
        </>
      ),
      log: log.app(`n = ${hex8(N)} = ${grp(N)}`),
    },
    (s) => {
      s.facts = [
        { text: `${hex8(N)} = ${grp(N)}` },
        { text: `MSB = 0x${hx(B[0])}  (nhân 2²⁴)`, tone: BYTE_TONE[0] },
        { text: `LSB = 0x${hx(B[3])}  (nhân 1)`, tone: BYTE_TONE[3] },
        { text: 'Ghi ra RAM / socket: byte nào trước?', tone: 'muted' },
      ];
    },
  );

  r.step(
    {
      title: 'RAM là dãy ô 1 byte có địa chỉ',
      note: (
        <p>
          Biến <code>n</code> chiếm 4 ô liên tiếp, giả sử từ địa chỉ 0x1000 tới 0x1003. Lệnh <code>mov</code> đọc cả 4 ô một lần,
          nhưng phần cứng vẫn phải quyết định ô 0x1000 chứa byte nào. Có hai cách, và cả hai đang được dùng song song ngoài đời.
        </p>
      ),
    },
    (s) => {
      s.be = 'empty';
      s.le = 'empty';
      s.facts = [
        { text: 'n chiếm 0x1000 … 0x1003' },
        { text: 'CPU đọc 4 ô bằng một lệnh mov' },
        { text: 'Ô 0x1000 chứa MSB hay LSB?', tone: 'muted' },
      ];
    },
  );

  r.step(
    {
      title: 'Big-endian: byte cao ở địa chỉ thấp',
      note: (
        <>
          <p>
            <b>Big-endian</b> đặt MSB ở địa chỉ thấp nhất: RAM chứa <code>{NB}</code>, đọc từ trái sang phải đúng như ta viết số trên
            giấy. Hex dump nhìn rất dễ hiểu.
          </p>
          <p>Ai dùng: header TCP/IP, Java (DataOutputStream, ByteBuffer), PNG, JPEG, Kafka, PostgreSQL wire protocol.</p>
        </>
      ),
      log: log.os(`big-endian: ${NB}`),
    },
    (s) => {
      s.be = 'full';
      s.hlBytes = [0];
      s.cellHl = { box: 'be', cells: [0] };
      s.beNote = { text: 'đọc trái → phải, như viết trên giấy', tone: 'ok' };
    },
  );

  r.step(
    {
      title: 'Little-endian: byte thấp ở địa chỉ thấp',
      note: (
        <>
          <p>
            <b>Little-endian</b> làm ngược lại: LSB (0x{hx(B[3])}) nằm ở 0x1000, nên RAM chứa <code>{LEb.map(hx).join(' ')}</code>. Trông
            như bị đảo, nhưng CPU không quan tâm: nó biết quy ước của chính nó.
          </p>
          <p>Ai dùng: x86-64 (Intel, AMD), ARM64 (Graviton, Apple M), RISC-V. Gần như mọi server bạn deploy đều little-endian.</p>
        </>
      ),
      log: log.os(`little-endian: ${LEb.map(hx).join(' ')}`),
    },
    (s) => {
      s.le = 'full';
      s.hlBytes = [3];
      s.cellHl = { box: 'le', cells: [0] };
      s.leNote = { text: 'byte thấp trước: trông như bị đảo', tone: 'muted' };
    },
  );

  r.step(
    {
      title: `Máy này: ${cpu === 'little' ? 'little-endian' : 'big-endian'}`,
      note: (
        <p>
          Bạn đang mô phỏng {cpuName}. Biến <code>n</code> trong RAM của máy này có dạng của hộp được đánh dấu{' '}
          <b>máy này</b>. Kiểm tra máy thật bằng <code>lscpu</code>: laptop, VM trên AWS/GCP, container trong Kubernetes đều sẽ in{' '}
          <i>Little Endian</i>. Máy big-endian còn gặp ở mainframe IBM Z (s390x) và một số router cũ.
        </p>
      ),
      code: 'xxd:1-2',
      log: log.os(`Byte Order: ${cpu === 'little' ? 'Little' : 'Big'} Endian`),
    },
    (s) => {
      s.mine = mine;
      s.hlBytes = [];
      s.cellHl = null;
      s.term = [{ text: '$ lscpu | grep "Byte Order"' }, { text: `Byte Order:   ${cpu === 'little' ? 'Little' : 'Big'} Endian`, tone: 'ok' }];
    },
  );

  r.step(
    {
      title: 'Nhìn tận mắt bằng xxd',
      note: (
        <>
          <p>
            Ghi 4 byte theo big-endian vào file rồi xem bằng <code>xxd</code>. xxd in byte <b>theo đúng thứ tự trong file</b>, nên ta thấy{' '}
            <code>0a0b 0c0d</code>. Nếu chương trình ghi bằng thứ tự của máy x86 (vd <code>memcpy</code> nguyên biến ra file), xxd sẽ
            in <code>0d0c 0b0a</code>.
          </p>
          <p>Đây là cách nhanh nhất để biết một file nhị phân hay một payload đang dùng thứ tự nào.</p>
        </>
      ),
      code: 'xxd:3-5',
      log: log.app('xxd be.bin → 0a0b 0c0d'),
    },
    (s) => {
      s.term.push(
        { text: "$ printf '\\x0a\\x0b\\x0c\\x0d' > be.bin" },
        { text: '$ xxd be.bin' },
        { text: '00000000: 0a0b 0c0d       ....', tone: 'ok' },
      );
    },
  );

  r.step(
    {
      title: 'Vì sao CPU chọn little-endian?',
      note: (
        <>
          <p>
            Với little-endian, phần thấp của số luôn nằm ở <b>cùng một địa chỉ</b> dù đọc 1, 2, 4 hay 8 byte. Ép{' '}
            <code>(uint16)n</code> chỉ cần đọc 2 ô đầu: 0x{hx(B[2])}{hx(B[3])}, không phải tính lại địa chỉ.
          </p>
          <p>
            Phép cộng nhiều byte cũng bắt đầu từ byte thấp (để mang số nhớ lên), nên phần cứng đọc byte thấp trước là thuận. Đây là lý do
            lịch sử; ngày nay khác biệt tốc độ không đáng kể, chỉ còn lại quy ước.
          </p>
        </>
      ),
      log: log.os(`(uint16)n @0x1000 = 0x${low16.toString(16).toUpperCase().padStart(4, '0')}`),
    },
    (s) => {
      s.cellHl = { box: 'le', cells: [0, 1] };
      s.hlBytes = [2, 3];
      s.facts = [
        { text: `(uint16)n đọc 2 ô đầu = 0x${hx(B[2])}${hx(B[3])}` },
        { text: 'u8/u16/u32/u64: cùng địa chỉ bắt đầu' },
        { text: 'phép cộng bắt đầu từ byte thấp' },
        { text: 'ngày nay: chỉ còn là quy ước', tone: 'muted' },
      ];
    },
  );

  r.step(
    {
      title: `Đọc nhầm thứ tự: ${grp(asWrong)}`,
      note: (
        <>
          <p>
            Rắc rối bắt đầu khi bytes rời khỏi máy. Service x86 ghi nguyên biến ra socket (4 byte <code>{LEb.map(hx).join(' ')}</code>),
            bên nhận lại đọc theo big-endian: ra <b>{hex8(asWrong)} = {grp(asWrong)}</b>, không phải {grp(N)}.
          </p>
          <p>
            Không có lỗi nào được ném ra: 4 byte nào cũng là một số hợp lệ. Chương trình chạy tiếp với con số sai, và lỗi chỉ lộ ra ở
            chỗ khác (cấp phát khổng lồ, ID không tồn tại, giá tiền sai).
          </p>
        </>
      ),
      log: log.warn(`${LEb.map(hx).join(' ')} đọc BE → ${grp(asWrong)}`),
    },
    (s) => {
      s.cellHl = { box: 'le', cells: [0, 1, 2, 3] };
      s.hlBytes = [];
      s.leNote = { text: `đọc như BE → ${hex8(asWrong)} ✗`, tone: 'danger' };
      s.facts = [
        { text: `đúng: ${grp(N)}`, tone: 'ok' },
        { text: `đọc nhầm: ${grp(asWrong)}`, tone: 'danger' },
        { text: 'không exception, không cảnh báo' },
        { text: 'lỗi lộ ra ở chỗ khác, rất khó lần', tone: 'muted' },
      ];
    },
  );

  r.step(
    {
      title: 'Network byte order = big-endian',
      note: (
        <>
          <p>
            Để hai máy khác kiến trúc hiểu nhau, các giao thức Internet chốt một quy ước: mọi số nhiều byte trên dây là{' '}
            <b>big-endian</b>, gọi là <i>network byte order</i>. Cổng 8080 = 0x1F90 nằm trong header TCP là <code>1F 90</code>.
          </p>
          <p>
            Trong C có <code>htons/htonl</code> (host to network) khi gửi và <code>ntohs/ntohl</code> khi nhận; trên máy big-endian chúng
            không làm gì, trên x86 chúng đảo byte. Ngôn ngữ hiện đại cho hàm tường minh: <code>BigEndian.Uint32</code>,{' '}
            <code>readUInt32BE</code>, <code>from_be_bytes</code>.
          </p>
        </>
      ),
      log: log.net('port 8080 trên dây: 1F 90'),
    },
    (s) => {
      s.cellHl = { box: 'be', cells: [0, 1, 2, 3] };
      s.facts = [
        { text: 'IP, TCP, UDP, DNS: số trên dây là BE', tone: 'net' },
        { text: 'gửi: htonl(n) · nhận: ntohl(buf)' },
        { text: 'cổng 8080 = 0x1F90 → 1F 90' },
        { text: 'giao thức tự viết: cũng nên chọn BE', tone: 'muted' },
      ];
    },
  );

  r.step(
    {
      title: 'Bẫy: hexdump đảo từng cặp byte',
      note: (
        <p>
          <code>hexdump</code> không có cờ sẽ gộp mỗi 2 byte thành một số 16 bit và in theo thứ tự của máy, nên file{' '}
          <code>0a 0b 0c 0d</code> hiện thành <code>0b0a 0d0c</code>. Rất nhiều người đã &quot;tìm ra bug&quot; không có thật vì đọc
          kiểu này. Luôn dùng <code>hexdump -C</code> hoặc <code>xxd</code> để thấy từng byte đúng thứ tự.
        </p>
      ),
      code: 'xxd:6-8',
      log: log.warn('hexdump (mặc định) in theo word 16 bit của máy'),
    },
    (s) => {
      s.cellHl = null;
      s.term = [
        { text: '$ hexdump be.bin' },
        { text: '0000000 0b0a 0d0c              ← từng cặp bị đảo', tone: 'danger' },
        { text: '$ hexdump -C be.bin' },
        { text: '00000000  0a 0b 0c 0d      |....|', tone: 'ok' },
        { text: '$ xxd be.bin' },
        { text: '00000000: 0a0b 0c0d             ....', tone: 'ok' },
      ];
    },
  );

  /* ---------- Phần 2: tự parse frame nhị phân ---------- */
  const LB = bytesOf(LEN);
  const LBs = LB.map(hx).join(' ');
  const wrongLen = fromBytes([...LB].reverse());
  const nativeRead = read === 'native';
  const gotLen = nativeRead && cpu === 'little' ? wrongLen : LEN;
  const ok = gotLen === LEN;
  const fnName =
    read === 'be' ? 'BigEndian.Uint32(hdr)' : cpu === 'little' ? 'NativeEndian.Uint32 (LE)' : 'NativeEndian.Uint32 (BE)';

  r.step(
    {
      title: 'Giao thức tự định nghĩa: [độ dài][payload]',
      note: (
        <>
          <p>
            Hai service nội bộ nói chuyện qua TCP thô (kiểu gateway thanh toán, game server, agent thu log). TCP là{' '}
            <b>dòng byte</b>, không có ranh giới message, nên ta đặt trước mỗi message 4 byte độ dài. Kafka, PostgreSQL, gRPC, Redis
            Cluster bus đều làm giống vậy.
          </p>
          <p>
            Service A gửi payload {LEN} byte. Service B chạy trên {cpuName}, giải mã bằng{' '}
            {read === 'be' ? 'hàm big-endian tường minh' : 'thứ tự byte của máy (native)'}.
          </p>
        </>
      ),
      code: 'frame:@limitc',
      log: log.app(`frame = [len:4][payload:${LEN}]`),
    },
    (s) => {
      s.scene = 'frame';
      s.val = LEN;
      s.valName = 'len (độ dài payload)';
      s.hlBytes = [];
      s.term = [];
      s.facts = [];
    },
  );

  r.step(
    {
      title: 'Ghi độ dài bằng big-endian',
      note: (
        <p>
          Bên gửi dùng hàm big-endian tường minh, không phụ thuộc máy đang chạy: {LEN} = {hex8(LEN)} → header <code>{LBs}</code>. Byte cao
          (0x{hx(LB[0])}) đi trước. Java <code>DataOutputStream.writeInt</code> cũng luôn ghi big-endian.
        </p>
      ),
      code: 'frame:@write',
      log: log.app(`PutUint32BE(${LEN}) → ${LBs}`),
    },
    (s) => {
      s.sent = true;
      s.hlBytes = [0, 1, 2, 3];
    },
  );

  r.step(
    {
      title: 'Gửi lên socket',
      note: (
        <p>
          Kernel đẩy byte lên dây theo đúng thứ tự trong buffer: <code>{LBs}</code> rồi tới {LEN} byte payload. Trên dây không còn khái niệm
          &quot;số&quot;, chỉ còn dãy byte. Ý nghĩa của chúng hoàn toàn do bên nhận quyết định.
        </p>
      ),
      code: 'frame:@send',
      log: log.net(`tcp: ${4 + LEN} byte → service B`),
    },
    (s) => {
      s.pkt = 'wire';
      s.hlBytes = [];
    },
  );

  r.step(
    {
      title: 'Đọc đủ 4 byte header',
      note: (
        <p>
          Bên nhận đọc <b>đúng</b> 4 byte (<code>io.ReadFull</code>, <code>readNBytes</code>, <code>read_exact</code>). Một lần{' '}
          <code>read()</code> có thể chỉ trả về 1–2 byte vì TCP cắt dòng byte tuỳ ý; đọc thiếu header cũng là một lỗi parser kinh điển.
        </p>
      ),
      code: 'frame:@readhdr',
      log: log.os(`recv 4 byte: ${LBs}`),
    },
    (s) => {
      s.pkt = 'gone';
      s.recv = true;
      s.recvBytes = LB;
    },
  );

  r.step(
    {
      title: ok ? `Giải mã: ${grp(gotLen)} byte` : `Giải mã sai: ${grp(gotLen)} byte`,
      note: ok ? (
        read === 'be' ? (
          <p>
            <code>BigEndian.Uint32</code> ghép byte theo quy ước big-endian, bất kể máy là gì: {LBs} → <b>{grp(LEN)}</b>. Khớp với bên
            gửi.
          </p>
        ) : (
          <p>
            Hàm native trên máy big-endian ghép byte theo big-endian, nên tình cờ ra đúng <b>{grp(LEN)}</b>. Đúng vì may, không phải vì
            code đúng.
          </p>
        )
      ) : (
        <>
          <p>
            Hàm native trên x86 coi byte đầu tiên là byte <i>thấp</i>: {LBs} → {hex8(wrongLen)} = <b>{grp(wrongLen)}</b> ({human(wrongLen)}
            ). Byte 0x{hx(LB[3])} vốn có trọng số 1 giờ nhân với 2²⁴.
          </p>
          <p>
            Lỗi kiểu này hay đến từ: ép con trỏ <code>*(uint32_t*)buf</code>, <code>BitConverter.ToUInt32</code>,{' '}
            <code>readUInt32LE</code> chép từ ví dụ khác, hoặc <code>ByteOrder.nativeOrder()</code>.
          </p>
        </>
      ),
      code: read === 'be' ? 'frame:@decode' : 'frame:@wrong',
      log: ok ? log.ok(`len = ${grp(gotLen)}`) : log.warn(`len = ${grp(gotLen)} (${human(gotLen)})`),
    },
    (s) => {
      s.decodeFn = fnName;
      s.decoded = { value: gotLen, tone: ok ? 'ok' : 'danger' };
      s.result = { text: `n = ${fnName.split(' ')[0]} → ${hex8(gotLen)} = ${grp(gotLen)} byte`, tone: ok ? 'ok' : 'danger' };
      s.mark = { value: gotLen, tone: ok ? 'ok' : 'danger' };
    },
  );

  if (ok) {
    r.step(
      {
        title: `Kiểm tra trần: ${grp(LEN)} ≤ 16 MiB`,
        note: (
          <p>
            Trước khi cấp phát, so độ dài với trần <code>maxFrame</code> = 16 MiB. {grp(LEN)} byte nhỏ hơn nhiều nên đi tiếp. Trần này
            không phải để bắt lỗi endian, mà để không bao giờ tin một con số do mạng gửi tới.
          </p>
        ),
        code: 'frame:@limit,@limitc',
        log: log.ok(`${LEN} ≤ ${MAX_FRAME}`),
      },
      (s) => {
        s.verdict = { text: 'qua kiểm tra trần', tone: 'ok' };
      },
    );
    r.step(
      {
        title: `Cấp phát ${grp(LEN)} byte, đọc payload`,
        note: (
          <p>
            Cấp phát đúng {LEN} byte rồi đọc đủ payload. Frame kế tiếp sẽ bắt đầu ngay sau, nên header tiếp theo cũng được đọc đúng chỗ.
            Hai đầu dùng cùng quy ước, giao thức chạy ổn.
          </p>
        ),
        code: 'frame:@alloc,@payload',
        log: log.ok(`payload ${LEN} byte ✓`),
      },
      (s) => {
        s.verdict = { text: `payload ${LEN} byte đọc xong, frame kế tiếp đúng vị trí ✓`, tone: 'ok' };
      },
    );
    if (nativeRead) {
      r.step(
        {
          title: 'Đúng vì may: lỗi ẩn',
          note: (
            <>
              <p>
                Code này qua mọi test trên máy big-endian. Chuyển service sang x86 hay ARM64 (chạy trên Graviton để tiết kiệm chi phí),
                cùng code sẽ đọc ra {grp(wrongLen)}. Lỗi không nằm ở dòng nào bị sửa, nên rất khó review ra.
              </p>
              <p>
                Thử đổi <b>Máy nhận</b> sang little-endian để xem hậu quả. Quy tắc: định dạng trên dây/file phải được chốt trong spec,
                code luôn gọi hàm có chữ BE/LE tường minh.
              </p>
            </>
          ),
          code: 'frame:@wrong',
          log: log.warn('native order: đúng trên máy này, sai trên x86/ARM64'),
        },
        (s) => {
          s.verdict = { text: 'chạy đúng ở đây, sai ngay khi đổi sang máy x86/ARM64', tone: 'kernel' };
        },
      );
    }
    r.step(
      {
        title: 'Trần vẫn bắt buộc',
        note: (
          <p>
            Một client lỗi hoặc kẻ tấn công gửi 4 byte <code>FF FF FF FF</code>: đọc đúng big-endian vẫn ra 4 294 967 295 byte (4 GiB).
            Không có dòng kiểm tra trần, server cấp phát 4 GiB cho mỗi kết nối như vậy và bị OOMKilled. Đây là lỗ hổng DoS kinh điển
            của parser nhị phân.
          </p>
        ),
        code: 'frame:@limit',
        log: log.warn('FF FF FF FF → 4 GiB > 16 MiB → đóng kết nối'),
      },
      (s) => {
        s.recvBytes = [255, 255, 255, 255];
        s.decoded = { value: 0xffffffff, tone: 'danger' };
        s.result = { text: 'client xấu gửi FF FF FF FF → 4 294 967 295 byte', tone: 'danger' };
        s.mark = { value: 0xffffffff, tone: 'danger' };
        s.verdict = { text: 'trần 16 MiB từ chối: "frame too large", đóng kết nối', tone: 'ok' };
      },
    );
  } else if (wrongLen > MAX_FRAME) {
    r.step(
      {
        title: 'Trần 16 MiB chặn lại',
        note: (
          <p>
            {human(wrongLen)} vượt trần 16 MiB, server trả lỗi <code>frame too large</code> và đóng kết nối. Hệ thống không chết, nhưng
            mọi request từ service A đều thất bại: log đầy &quot;frame too large&quot; dù A chỉ gửi {LEN} byte. Nhìn số trong log
            ({hex8(wrongLen)}) với các byte 00 nằm cuối là dấu hiệu đọc ngược thứ tự.
          </p>
        ),
        code: 'frame:@limit,@limitc',
        log: log.warn(`frame too large: ${grp(wrongLen)}`),
      },
      (s) => {
        s.verdict = { text: 'bị trần chặn: mọi frame đều lỗi "frame too large"', tone: 'kernel' };
      },
    );
    r.step(
      {
        title: 'Không có trần thì sao?',
        note: (
          <>
            <p>
              Thiếu dòng kiểm tra, <code>make([]byte, {grp(wrongLen)})</code> xin {human(wrongLen)} cho <b>mỗi</b> kết nối. Pod giới
              hạn 512 MiB: chỉ vài kết nối là bị kernel OOM-kill, Kubernetes khởi động lại, client kết nối lại và vòng lặp CrashLoopBackOff
              bắt đầu.
            </p>
            <p>Đây đúng là kiểu sự cố &quot;service chết khi đối tác nâng cấp SDK&quot;: một đầu đổi cách ghi số, đầu kia không kiểm tra.</p>
          </>
        ),
        code: 'frame:@alloc',
        log: log.warn(`alloc ${human(wrongLen)} × N kết nối → OOMKilled`),
      },
      (s) => {
        s.verdict = { text: `không trần: ${human(wrongLen)} mỗi kết nối → OOMKilled, CrashLoopBackOff`, tone: 'danger' };
      },
    );
  } else {
    r.step(
      {
        title: `Trần không bắt được ${human(wrongLen)}`,
        note: (
          <p>
            {grp(wrongLen)} byte vẫn nhỏ hơn 16 MiB nên qua kiểm tra. Đây là kiểu lỗi nguy hiểm hơn: không có log lỗi nào ngay lúc
            này.
          </p>
        ),
        code: 'frame:@limit',
        log: log.warn(`${grp(wrongLen)} ≤ 16 MiB: qua trần`),
      },
      (s) => {
        s.verdict = { text: 'qua kiểm tra trần, không có log lỗi nào', tone: 'kernel' };
      },
    );
    r.step(
      {
        title: 'Treo chờ payload, rồi lệch khung',
        note: (
          <>
            <p>
              Server chờ {grp(wrongLen)} byte nhưng A chỉ gửi {LEN}. Kết nối treo tới khi timeout. Nếu A gửi nhiều frame liên tiếp, B
              &quot;nuốt&quot; luôn các frame sau vào payload này, rồi đọc header tiếp theo từ giữa một payload: từ đó mọi độ dài đều
              là rác (<b>lệch khung</b>, desync).
            </p>
            <p>Triệu chứng ngoài đời: p99 tăng vọt, timeout lẻ tẻ, thỉnh thoảng một message bị ghép lẫn dữ liệu của message khác.</p>
          </>
        ),
        code: 'frame:@payload',
        log: log.warn(`chờ ${grp(wrongLen)} byte, chỉ có ${LEN} → timeout / desync`),
      },
      (s) => {
        s.verdict = { text: 'chờ mãi payload → timeout; nhiều frame → lệch khung', tone: 'danger' };
      },
    );
  }

  if (!ok) {
    r.step(
      {
        title: 'Sửa: hàm big-endian tường minh ở cả hai đầu',
        note: (
          <p>
            Thay dòng native bằng <code>binary.BigEndian.Uint32</code> (Node <code>readUInt32BE</code>, Java <code>ByteBuffer</code> mặc
            định, C# <code>ReadUInt32BigEndian</code>, Rust <code>from_be_bytes</code>). Viết thêm một test cố định:{' '}
            <code>decode([00 00 00 2A]) == 42</code>. Test với byte cụ thể bắt được lỗi endian, test &quot;ghi rồi đọc lại&quot; bằng
            cùng hàm sai thì không.
          </p>
        ),
        code: 'frame:@decode',
        log: log.ok(`BigEndian.Uint32(${LBs}) = ${LEN}`),
      },
      (s) => {
        s.decodeFn = 'BigEndian.Uint32(hdr)';
        s.decoded = { value: LEN, tone: 'ok' };
        s.result = { text: `n = BigEndian.Uint32 → ${hex8(LEN)} = ${grp(LEN)} byte`, tone: 'ok' };
        s.mark = { value: LEN, tone: 'ok' };
        s.verdict = { text: 'đọc đúng, frame kế tiếp đúng vị trí ✓', tone: 'ok' };
      },
    );
  }

  /* ---------- Phần 3: định dạng thật ---------- */
  r.step(
    {
      title: 'PNG: chiều rộng ảnh là big-endian',
      note: (
        <p>
          Service resize ảnh tự đọc kích thước để từ chối ảnh quá lớn. Chunk IHDR chứa chiều rộng ở offset 16–19:{' '}
          <code>00 00 07 80</code>. Đọc big-endian ra 1920 px. Đọc little-endian ra hơn 2 tỉ px: service từ chối mọi ảnh hợp lệ, hoặc tệ
          hơn, cấp phát bộ đệm theo con số đó.
        </p>
      ),
      log: log.app('IHDR width: 00 00 07 80 → 1920'),
    },
    (s) => {
      s.scene = 'formats';
      s.cards = 1;
      s.cardHl = 0;
    },
  );
  r.step(
    {
      title: 'TCP header: cổng là big-endian',
      note: (
        <p>
          Byte 2–3 của TCP header là cổng đích: <code>1F 90</code> = 8080. Wireshark và <code>tcpdump</code> hiện đúng vì chúng đọc theo
          network byte order. Agent giám sát tự parse gói bằng hàm little-endian sẽ log cổng 36895: dashboard đầy &quot;traffic lạ&quot;
          không có thật.
        </p>
      ),
      log: log.net('dst port: 1F 90 → 8080'),
    },
    (s) => {
      s.cards = 2;
      s.cardHl = 1;
    },
  );
  r.step(
    {
      title: 'Không phải giao thức nào cũng big-endian',
      note: (
        <>
          <p>
            Kafka, PostgreSQL, gRPC (độ dài message), PNG, Java serialization dùng big-endian. Nhưng <b>MySQL wire protocol</b>, protobuf{' '}
            <code>fixed32/fixed64</code>, <code>BinaryWriter</code> của .NET lại là little-endian. Không đoán được: mỗi định dạng tự chốt
            thứ tự trong spec.
          </p>
          <p>Quy tắc: tìm dòng &quot;byte order&quot; trong spec trước khi viết parser, rồi viết test với byte mẫu lấy từ file/gói thật.</p>
        </>
      ),
      log: log.app('Kafka/Postgres/gRPC: BE · MySQL/protobuf fixed32: LE'),
    },
    (s) => {
      s.cards = 3;
      s.cardHl = 2;
    },
  );
  r.step(
    {
      title: 'Chọn hàm đúng trong mỗi ngôn ngữ',
      note: (
        <ul>
          <li>
            Go: <code>binary.BigEndian.Uint32(b)</code>, <code>PutUint32</code>; tránh <code>NativeEndian</code> cho dữ liệu đi ra ngoài.
          </li>
          <li>
            Node.js: <code>buf.readUInt32BE(0)</code> / <code>writeUInt32BE</code>; <code>DataView.getUint32(0)</code> mặc định BE.
          </li>
          <li>
            Java: <code>ByteBuffer</code> mặc định BIG_ENDIAN; Netty <code>LengthFieldBasedFrameDecoder</code> cũng mặc định BE.
          </li>
          <li>
            C#: <code>BinaryPrimitives.ReadUInt32BigEndian</code>; <code>BitConverter</code> và <code>BinaryReader</code> là
            little-endian.
          </li>
          <li>
            Rust: <code>u32::from_be_bytes</code>, <code>to_be_bytes</code>; crate <code>bytes</code> có <code>get_u32()</code> (BE)
            và <code>get_u32_le()</code>.
          </li>
        </ul>
      ),
      code: 'frame:@decode,@write',
      log: log.ok('luôn gọi hàm có BE/LE trong tên'),
    },
    (s) => {
      s.cardHl = -1;
    },
  );
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Endianness là thứ tự <b>byte</b> (không phải bit) của số nhiều byte. CPU server ngày nay là little-endian; mạng và đa số định
            dạng file là big-endian. Bên trong một máy không bao giờ cần nghĩ tới nó; chỉ khi byte đi ra file, socket hay sang ngôn ngữ
            khác thì phải dùng hàm BE/LE tường minh, kiểm tra trần độ dài, và test bằng byte cụ thể.
          </p>
          <p>
            Thử đổi Inputs: <b>Đọc bằng</b> = native với <b>Máy nhận</b> little-endian, rồi đổi độ dài 42 ↔ 1024 để thấy hai kiểu hậu
            quả (bị trần chặn và treo/lệch khung).
          </p>
        </>
      ),
      log: log.ok('BE trên dây · LE trong RAM · hàm tường minh · có trần'),
    },
    (s) => {
      s.cards = 3;
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

function Chip({ x, y, w, h, v, idx, hl, size = 18 }: { x: number; y: number; w: number; h: number; v: number | null; idx: number; hl?: boolean; size?: number }) {
  const t = BYTE_TONE[idx];
  return (
    <g className={`tone-${v === null ? 'muted' : t}`}>
      <rect
        x={x}
        y={y}
        width={w}
        height={h}
        rx={7}
        style={{
          fill: v === null ? 'transparent' : 'var(--tone-bg)',
          stroke: hl ? 'var(--c-danger)' : 'var(--tone)',
          strokeWidth: hl ? 3 : 1.5,
          strokeDasharray: v === null ? '4 4' : undefined,
          transition: 'all .3s',
        }}
      />
      <text x={x + w / 2} y={y + h / 2 + size * 0.36} textAnchor="middle" fontSize={size} fontWeight={700} className="mono" style={{ fill: 'var(--tone)' }}>
        {v === null ? '?' : hx(v)}
      </text>
    </g>
  );
}

function Lines({ x, y, lines, size = 14, gap = 22, mono }: { x: number; y: number; lines: Line[]; size?: number; gap?: number; mono?: boolean }) {
  return (
    <>
      {lines.map((l, i) => (
        <text
          key={i}
          x={x}
          y={y + i * gap}
          fontSize={size}
          className={[mono ? 'mono' : '', l.tone ? `tone-${l.tone}` : ''].join(' ')}
          style={{ fill: l.tone === 'muted' ? 'var(--muted)' : l.tone ? 'var(--tone)' : 'var(--text)' }}
        >
          {l.text}
        </text>
      ))}
    </>
  );
}

function TopBar({ s }: { s: S }) {
  if (s.scene === 'formats')
    return <Box x={20} y={12} w={920} h={96} title="Số nhiều byte trong định dạng thật" sub="cùng các byte đó, đọc sai thứ tự là ra một số khác hẳn" tone="app" />;
  const B = bytesOf(s.val);
  return (
    <Box x={20} y={12} w={920} h={96} title={`Giá trị cần ghi: ${s.valName}`} sub="4 byte; byte cao nhất (MSB) mang trọng số lớn nhất" tone="app">
      <text x={20} y={80} fontSize={24} fontWeight={700} className="mono">
        {hex8(s.val)}
      </text>
      <text x={196} y={80} fontSize={16} className="mono" style={{ fill: 'var(--muted)' }}>
        = {grp(s.val)}
      </text>
      <text x={528} y={74} fontSize={13} textAnchor="end" style={{ fill: 'var(--muted)' }}>
        MSB
      </text>
      {B.map((b, i) => (
        <Chip key={i} x={540 + i * 84} y={48} w={74} h={38} v={b} idx={i} hl={s.hlBytes.includes(i)} size={20} />
      ))}
      <text x={882} y={74} fontSize={13} style={{ fill: 'var(--muted)' }}>
        LSB
      </text>
    </Box>
  );
}

function MemBox({ x, kind, s }: { x: number; kind: 'be' | 'le'; s: S }) {
  const st = kind === 'be' ? s.be : s.le;
  if (st === 'hidden') return null;
  const B = bytesOf(s.val);
  const order = kind === 'be' ? [0, 1, 2, 3] : [3, 2, 1, 0];
  const hl = s.cellHl?.box === kind ? s.cellHl.cells : [];
  const note = kind === 'be' ? s.beNote : s.leNote;
  return (
    <Box
      x={x}
      y={124}
      w={450}
      h={176}
      title={kind === 'be' ? 'Big-endian' : 'Little-endian'}
      sub={kind === 'be' ? 'byte cao ở địa chỉ thấp nhất' : 'byte thấp ở địa chỉ thấp nhất'}
      tone={kind === 'be' ? 'net' : 'kernel'}
      active={s.mine === kind}
    >
      {s.mine === kind && <Pill x={362} y={10} text="máy này" tone="ok" solid />}
      {order.map((bi, i) => (
        <g key={i}>
          <text x={20 + i * 104 + 47} y={66} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
            0x{(0x1000 + i).toString(16).toUpperCase()}
          </text>
          <Chip x={20 + i * 104} y={74} w={94} h={48} v={st === 'full' ? B[bi] : null} idx={bi} hl={hl.includes(i)} size={22} />
        </g>
      ))}
      {note && st === 'full' && (
        <text x={20} y={152} fontSize={14} className={note.tone ? `tone-${note.tone}` : ''} style={{ fill: note.tone === 'muted' ? 'var(--muted)' : 'var(--tone)' }}>
          {note.text}
        </text>
      )}
    </Box>
  );
}

const BAR_X0 = 60;
const BAR_X1 = 900;
const barX = (v: number) => BAR_X0 + (Math.log2(Math.max(1, v)) / 32) * (BAR_X1 - BAR_X0);

function FrameScene({ s }: { s: S }) {
  const LB = bytesOf(s.val);
  const ticks: { v: number; t: string; anchor?: 'start' | 'end' }[] = [
    { v: 1, t: '1 B', anchor: 'start' },
    { v: 1024, t: '1 KiB' },
    { v: 1024 ** 2, t: '1 MiB' },
    { v: MAX_FRAME, t: 'trần 16 MiB' },
    { v: 512 * 1024 ** 2, t: 'pod 512 MiB' },
    { v: 0xffffffff, t: '4 GiB', anchor: 'end' },
  ];
  const mx = s.mark ? barX(s.mark.value) : 0;
  return (
    <>
      <Box x={20} y={124} w={260} h={210} title="Service A · gửi" sub="x86-64, ghi bằng hàm BE" tone="app" active={s.sent && s.pkt !== 'gone'}>
        <text x={16} y={70} fontSize={14}>
          payload: {s.val} byte
        </text>
        <text x={16} y={94} fontSize={12} className="mono">
          PutUint32BE(hdr, {s.val})
        </text>
        {LB.map((b, i) => (
          <Chip key={i} x={16 + i * 58} y={108} w={50} h={36} v={s.sent ? b : null} idx={i} size={16} />
        ))}
        <text x={16} y={170} fontSize={13} style={{ fill: 'var(--muted)' }}>
          header 4 byte, rồi tới payload
        </text>
      </Box>

      <text x={480} y={176} textAnchor="middle" fontSize={13} style={{ fill: 'var(--muted)' }}>
        TCP: byte đi theo thứ tự trong buffer →
      </text>
      <Wire from={[282, 229]} to={[678, 229]} tone="net" arrow="end" active={s.pkt === 'wire'} />
      <Packet
        key="frame"
        x={s.pkt === 'none' ? 390 : s.pkt === 'wire' ? 480 : 580}
        y={229}
        visible={s.pkt === 'wire'}
        layers={[...LB.map((b, i) => ({ text: hx(b), tone: BYTE_TONE[i] })), { text: `payload ${s.val}B`, tone: 'muted' as Tone }]}
        caption={`${4 + s.val} byte`}
      />
      <text x={480} y={296} textAnchor="middle" fontSize={13} style={{ fill: 'var(--muted)' }}>
        trên dây không có &quot;số&quot;, chỉ có dãy byte
      </text>

      <Box x={680} y={124} w={260} h={210} title="Service B · nhận" sub={s.decodeFn ? 'giải mã header' : 'đọc 4 byte header'} tone="kernel" active={s.recv}>
        {(s.recvBytes.length ? s.recvBytes : [0, 0, 0, 0]).map((b, i) => (
          <Chip key={i} x={16 + i * 58} y={56} w={50} h={36} v={s.recv ? b : null} idx={i} size={16} />
        ))}
        {s.decodeFn && (
          <text x={16} y={124} fontSize={12} className="mono">
            {s.decodeFn}
          </text>
        )}
        {s.decoded && (
          <>
            <text x={16} y={152} fontSize={17} fontWeight={700} className={`mono tone-${s.decoded.tone}`} style={{ fill: 'var(--tone)' }}>
              = {grp(s.decoded.value)}
            </text>
            <text x={16} y={176} fontSize={12} className="mono" style={{ fill: 'var(--muted)' }}>
              {hex8(s.decoded.value)} · {human(s.decoded.value)}
            </text>
          </>
        )}
      </Box>

      <Box x={20} y={350} w={920} h={180} title="Độ dài được giải mã" sub="thang log: 1 byte → 4 GiB" tone={s.mark?.tone === 'danger' ? 'danger' : 'muted'}>
        {s.result && (
          <text x={20} y={56} fontSize={16} fontWeight={700} className={`mono tone-${s.result.tone}`} style={{ fill: 'var(--tone)' }}>
            {s.result.text}
          </text>
        )}
      </Box>
      <rect x={BAR_X0} y={446} width={BAR_X1 - BAR_X0} height={12} rx={6} style={{ fill: 'var(--panel-2)', stroke: 'var(--line-2)' }} />
      {s.mark && (
        <g className={`tone-${s.mark.tone}`}>
          <rect x={BAR_X0} y={446} width={Math.max(6, mx - BAR_X0)} height={12} rx={6} style={{ fill: 'var(--tone)', opacity: 0.55, transition: 'width .4s' }} />
          <path d={`M${mx - 7},${428} L${mx + 7},${428} L${mx},${442} z`} style={{ fill: 'var(--tone)' }} />
        </g>
      )}
      {ticks.map((t) => (
        <g key={t.t}>
          <line x1={barX(t.v)} y1={442} x2={barX(t.v)} y2={464} style={{ stroke: t.v === MAX_FRAME || t.v === 512 * 1024 ** 2 ? 'var(--c-danger)' : 'var(--line-2)', strokeWidth: 1.5 }} />
          <text x={barX(t.v)} y={482} fontSize={12} textAnchor={t.anchor ?? 'middle'} style={{ fill: 'var(--muted)' }}>
            {t.t}
          </text>
        </g>
      ))}
      {s.verdict && (
        <text x={40} y={514} fontSize={14} className={`tone-${s.verdict.tone}`} style={{ fill: 'var(--tone)' }}>
          {s.verdict.text}
        </text>
      )}
    </>
  );
}

const CARDS: { title: string; sub: string; bytes: number[]; unit: string; lines: string[] }[] = [
  {
    title: 'PNG: chiều rộng ảnh',
    sub: 'chunk IHDR, offset 16–19',
    bytes: [0x00, 0x00, 0x07, 0x80],
    unit: 'px',
    lines: ['spec PNG: mọi số nguyên là BE', 'đọc nhầm → ảnh 2 tỉ px', '→ từ chối ảnh thật / cấp phát GB'],
  },
  {
    title: 'TCP header: cổng đích',
    sub: 'byte 2–3 của TCP header',
    bytes: [0x1f, 0x90],
    unit: '',
    lines: ['Wireshark hiện 8080: đọc BE', 'C: ntohs() · Go: BigEndian.Uint16', 'parse sai → log cổng 36895'],
  },
  {
    title: 'Kafka / Postgres: độ dài',
    sub: '4 byte đầu mỗi message',
    bytes: [0x00, 0x00, 0x00, 0x1c],
    unit: 'byte',
    lines: ['Kafka, Postgres, gRPC: BE', 'MySQL, protobuf fixed32: LE', '→ đừng đoán, đọc spec'],
  },
];

function FormatsScene({ s }: { s: S }) {
  return (
    <>
      {CARDS.map((c, i) => {
        const x = 20 + i * 310;
        const shown = i < s.cards;
        const be = fromBytes(c.bytes);
        const le = fromBytes([...c.bytes].reverse());
        const off = (4 - c.bytes.length) as number;
        return (
          <Box key={i} x={x} y={124} w={300} h={406} title={shown ? c.title : '…'} sub={shown ? c.sub : ''} tone={i === 2 ? 'dns' : i === 1 ? 'net' : 'app'} active={s.cardHl === i} dim={!shown}>
            {shown && (
              <>
                {c.bytes.map((b, j) => (
                  <Chip key={j} x={20 + j * 64} y={58} w={56} h={40} v={b} idx={j + off} size={18} />
                ))}
                <text x={20} y={136} fontSize={14} style={{ fill: 'var(--muted)' }}>
                  đọc big-endian:
                </text>
                <text x={20} y={162} fontSize={17} fontWeight={700} className="mono tone-ok" style={{ fill: 'var(--tone)' }}>
                  {grp(be)} {c.unit} ✓
                </text>
                <text x={20} y={196} fontSize={14} style={{ fill: 'var(--muted)' }}>
                  đọc little-endian:
                </text>
                <text x={20} y={222} fontSize={17} fontWeight={700} className="mono tone-danger" style={{ fill: 'var(--tone)' }}>
                  {grp(le)} {c.unit} ✗
                </text>
                <Lines x={20} y={268} lines={c.lines.map((t) => ({ text: t }))} size={14} gap={26} />
              </>
            )}
          </Box>
        );
      })}
    </>
  );
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  let body: ReactNode = null;
  if (s.scene === 'mem')
    body = (
      <>
        {s.be === 'hidden' && (
          <Label x={480} y={214} anchor="middle" size={15} tone="muted">
            (chưa đặt byte nào vào RAM)
          </Label>
        )}
        <MemBox x={20} kind="be" s={s} />
        <MemBox x={490} kind="le" s={s} />
        <Box x={20} y={316} w={560} h={214} title="Terminal" sub="tự kiểm chứng trên máy thật" tone="muted">
          {s.term.length === 0 ? (
            <text x={16} y={80} fontSize={13} style={{ fill: 'var(--muted)' }}>
              (chưa chạy lệnh nào)
            </text>
          ) : (
            <Lines x={16} y={62} lines={s.term} size={12} gap={22} mono />
          )}
        </Box>
        <Box x={600} y={316} w={340} h={214} title="Ghi nhớ" tone="dns">
          <Lines x={16} y={56} lines={s.facts} size={14} gap={26} />
        </Box>
      </>
    );
  else if (s.scene === 'frame') body = <FrameScene s={s} />;
  else body = <FormatsScene s={s} />;
  return (
    <Stage label="Thứ tự byte: big-endian và little-endian">
      <TopBar s={s} />
      {body}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao backend developer cần biết endianness?</h2>
      <p>
        Bên trong một chương trình bạn không bao giờ thấy thứ tự byte: <code>n + 1</code> luôn đúng. Nó chỉ xuất hiện khi số rời khỏi bộ
        nhớ dưới dạng byte thô: tự viết giao thức TCP, đọc header file (PNG, Parquet, WAV), parse gói tin, ghi số vào Redis dạng binary,
        trao đổi dữ liệu giữa service Go và Java. Lúc đó đọc nhầm thứ tự không ném lỗi nào, chỉ ra một con số sai rất to.
      </p>

      <h2>Cách hoạt động</h2>
      <ul>
        <li>
          Số 0x0A0B0C0D có 4 byte. <b>Big-endian</b> ghi byte cao trước: <code>0A 0B 0C 0D</code>. <b>Little-endian</b> ghi byte thấp
          trước: <code>0D 0C 0B 0A</code>.
        </li>
        <li>Endianness là thứ tự byte, không phải thứ tự bit trong một byte. Một byte đơn lẻ (uint8, ký tự ASCII, UTF-8) không có endianness.</li>
        <li>x86-64, ARM64, RISC-V: little-endian. Mạng (TCP/IP) và đa số định dạng file/giao thức: big-endian (network byte order).</li>
        <li>Đọc 4 byte LE như BE: 0x0A0B0C0D (168 496 141) biến thành 0x0D0C0B0A (218 893 066).</li>
      </ul>

      <h2>Bảng tra nhanh</h2>
      <table>
        <thead>
          <tr>
            <th>Định dạng / API</th>
            <th>Thứ tự</th>
            <th>Ghi chú</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>IP, TCP, UDP, DNS header</td>
            <td>BE</td>
            <td>htons/ntohs, htonl/ntohl</td>
          </tr>
          <tr>
            <td>Kafka, PostgreSQL wire, gRPC length prefix</td>
            <td>BE</td>
            <td>4 byte độ dài trước mỗi message</td>
          </tr>
          <tr>
            <td>PNG, JPEG, Java DataOutputStream/ByteBuffer</td>
            <td>BE</td>
            <td>ByteBuffer có thể đổi bằng .order()</td>
          </tr>
          <tr>
            <td>MySQL wire protocol, protobuf fixed32/fixed64</td>
            <td>LE</td>
            <td>varint của protobuf không có khái niệm này</td>
          </tr>
          <tr>
            <td>C# BitConverter, BinaryReader/Writer</td>
            <td>LE</td>
            <td>dùng BinaryPrimitives khi cần BE</td>
          </tr>
          <tr>
            <td>UTF-16 / UTF-32</td>
            <td>cả hai</td>
            <td>BOM FE FF (BE) hoặc FF FE (LE)</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          Ép con trỏ hoặc <code>memcpy</code> nguyên struct ra socket/file: dữ liệu mang thứ tự của máy ghi (và cả padding của struct).
        </li>
        <li>
          Dùng hàm &quot;native&quot; (<code>NativeEndian</code>, <code>BitConverter</code>, <code>ByteOrder.nativeOrder()</code>) cho dữ
          liệu đi ra ngoài. Chạy đúng cho tới khi một đầu đổi kiến trúc hoặc đổi ngôn ngữ.
        </li>
        <li>Test kiểu &quot;encode rồi decode lại&quot; bằng chính code của mình: hai hàm cùng sai thì test vẫn xanh. Hãy test bằng byte mẫu cố định.</li>
        <li>Không có trần độ dài: một header lỗi hoặc độc hại (FF FF FF FF) khiến server cấp phát 4 GiB.</li>
        <li>
          Đọc <code>hexdump</code> không cờ: nó in theo word 16 bit của máy, đảo từng cặp byte. Dùng <code>hexdump -C</code> hoặc{' '}
          <code>xxd</code>.
        </li>
      </ul>

      <h2>Liên hệ thực tế & tự quan sát</h2>
      <pre>
        <code>{`lscpu | grep "Byte Order"                  # Little Endian
printf '\\x00\\x00\\x00\\x2a' | xxd           # 00000000: 0000 002a
head -c 24 anh.png | xxd                      # IHDR: width/height ở byte 16–23
sudo tcpdump -i lo -X 'tcp port 9000'         # 4 byte độ dài trước mỗi frame
# Wireshark: chuột phải field → "Copy as Hex" để làm byte mẫu cho test`}</code>
      </pre>
      <ul>
        <li>
          Khi tự thiết kế giao thức, chọn big-endian và ghi rõ trong spec; hoặc tốt hơn, dùng định dạng có sẵn (protobuf, MessagePack, CBOR)
          để thư viện lo việc này. Xem <a href="#/lesson/serialization">Serialization</a>.
        </li>
        <li>
          Khi đọc từ socket, nhớ TCP là dòng byte: phải gom đủ header rồi đủ payload (<a href="#/lesson/socket-api">Socket API</a>,{' '}
          <a href="#/lesson/tcp-udp">TCP và UDP</a>).
        </li>
        <li>
          Nền tảng: <a href="#/lesson/binary-numbers">Số nhị phân & hex</a>, <a href="#/lesson/twos-complement">Bù hai</a> (số âm ghi ra
          byte cũng phải chọn thứ tự).
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'endianness',
  section: 'arch',
  order: 310,
  level: 'Fresher',
  title: 'Thứ tự byte & giao thức nhị phân',
  short: 'Big-endian, little-endian',
  summary:
    'Đọc một gói tin nhị phân hay file ảnh: số nhiều byte được xếp thế nào, network byte order, và lỗi đọc nhầm thứ tự byte khi tự viết parser.',
  code: [
    { name: 'frame', lang: 'go', source: '', variants: FRAME, caption: 'Đọc/ghi frame [độ dài 4 byte][payload]' },
    { name: 'xxd', lang: 'shell', source: XXD, caption: 'Tự kiểm chứng trên máy thật' },
  ],
  inputs: [
    {
      key: 'num',
      label: 'Số cần ghi vào RAM',
      type: 'select',
      options: [
        { value: '0x0A0B0C0D', label: '0x0A0B0C0D (dễ nhìn)' },
        { value: '0x00001F90', label: '0x00001F90 (8080)' },
        { value: '0xCAFEBABE', label: '0xCAFEBABE' },
      ],
    },
    {
      key: 'len',
      label: 'Độ dài payload của frame',
      type: 'select',
      options: [
        { value: '42', label: '42 byte' },
        { value: '1024', label: '1024 byte' },
      ],
    },
    {
      key: 'cpu',
      label: 'Máy nhận',
      type: 'select',
      options: [
        { value: 'little', label: 'x86-64 / ARM64 (little-endian)' },
        { value: 'big', label: 'big-endian (s390x)' },
      ],
    },
    {
      key: 'read',
      label: 'Đọc header bằng',
      type: 'select',
      options: [
        { value: 'be', label: 'hàm big-endian tường minh' },
        { value: 'native', label: 'thứ tự của máy (native)' },
      ],
      hint: 'native = ép con trỏ, BitConverter, NativeEndian…',
    },
  ],
  defaults: { num: '0x0A0B0C0D', len: '42', cpu: 'little', read: 'native' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'dns', label: 'Byte cao nhất (MSB)' },
    { tone: 'app', label: 'Byte thấp nhất (LSB)' },
    { tone: 'ok', label: 'Đọc đúng' },
    { tone: 'danger', label: 'Đọc sai / nguy hiểm' },
  ],
};

export default lesson;
