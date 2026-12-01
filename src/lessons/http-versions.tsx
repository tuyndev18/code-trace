import { Fragment, type ReactNode } from 'react';
import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Label, Packet, Pill, Slots, Stage, textWidth } from '../viz/primitives';
import type { LogEntry } from '../engine/types';

/* ---------------- Mô hình ---------------- */

type Mode = 'h1' | 'h1x6' | 'h2' | 'h3';
type Dir = 'cs' | 'sc';
interface Pk {
  id: string;
  text: string;
  tone: Tone;
  lost?: boolean;
}
interface Flight {
  t: number;
  lane: number;
  dir: Dir;
  pk: Pk[];
}
interface Plan {
  lanes: number;
  quic: boolean;
  rs: number;
  flights: Flight[];
  reqT: (number | null)[];
  doneT: number[];
  stall: (number | null)[];
  /** Gói bị TCP giữ lại trong buffer (chưa giao cho app) theo thời điểm. */
  held: Record<number, string[]>;
}

interface Shown {
  key: string;
  text: string;
  tone: Tone;
  x: number;
  y: number;
}
interface S {
  t: number;
  pk: Shown[];
  laneSt: { text: string; tone: Tone }[];
  held: string[];
  res: { req: number | null; done: number | null; stall: number | null }[];
  hsEnd: number | null;
}

const RES = [
  { name: 'style.css', s: 'c', tone: 'app' as Tone },
  { name: 'app.js', s: 'j', tone: 'net' as Tone },
  { name: 'logo.png', s: 'p', tone: 'dns' as Tone },
  { name: 'data.json', s: 'd', tone: 'hw' as Tone },
];
const MODE_NAME: Record<Mode, string> = {
  h1: 'HTTP/1.1 · 1 kết nối',
  h1x6: 'HTTP/1.1 · nhiều kết nối',
  h2: 'HTTP/2 · 1 kết nối TCP',
  h3: 'HTTP/3 · QUIC trên UDP',
};
const MAX_T = 14;
const rtt = (t: number) => `${t / 2} RTT`;

function plan(mode: Mode, loss: boolean): Plan {
  const quic = mode === 'h3';
  const lanes = mode === 'h1x6' ? 4 : 1;
  const flights: Flight[] = [];
  const add = (t: number, lane: number, dir: Dir, pk: Pk[]) => flights.push({ t, lane, dir, pk });
  const ctl = (id: string, text: string): Pk => ({ id, text, tone: 'kernel' });
  const dp = (r: number, part: number, lost = false): Pk => ({ id: `${RES[r].s}${part}`, text: `${RES[r].s}${part}`, tone: RES[r].tone, lost });
  for (let L = 0; L < lanes; L++) {
    if (quic) {
      add(0, L, 'cs', [ctl(`hs0-${L}`, 'Initial (TLS hello)')]);
      add(1, L, 'sc', [ctl(`hs1-${L}`, 'Initial + Handshake')]);
    } else {
      add(0, L, 'cs', [ctl(`hs0-${L}`, 'SYN')]);
      add(1, L, 'sc', [ctl(`hs1-${L}`, 'SYN-ACK')]);
      add(2, L, 'cs', [ctl(`hs2-${L}`, 'TLS ClientHello')]);
      add(3, L, 'sc', [ctl(`hs3-${L}`, 'TLS ServerHello…')]);
    }
  }
  const rs = quic ? 2 : 4;
  const reqT: (number | null)[] = [null, null, null, null];
  const doneT = [0, 0, 0, 0];
  const stall: (number | null)[] = [null, null, null, null];
  const held: Record<number, string[]> = {};

  if (mode === 'h1') {
    let t = rs;
    for (let r = 0; r < 4; r++) {
      reqT[r] = t;
      add(t, 0, 'cs', [{ id: `g${r}`, text: `GET ${RES[r].name}`, tone: 'app' }]);
      const lose = loss && r === 0;
      add(t + 1, 0, 'sc', [dp(r, 1), dp(r, 2, lose)]);
      if (lose) {
        stall[r] = t + 2;
        add(t + 2, 0, 'cs', [ctl('dack', 'ACK (thiếu c2)')]);
        add(t + 3, 0, 'sc', [{ ...dp(r, 2), id: 'c2r' }]);
        t += 2;
      }
      doneT[r] = t + 2;
      t += 2;
    }
  } else if (mode === 'h1x6') {
    for (let r = 0; r < 4; r++) {
      reqT[r] = rs;
      add(rs, r, 'cs', [{ id: `g${r}`, text: `GET ${RES[r].name}`, tone: 'app' }]);
      const lose = loss && r === 0;
      add(rs + 1, r, 'sc', [dp(r, 1), dp(r, 2, lose)]);
      if (lose) {
        stall[r] = rs + 2;
        add(rs + 2, r, 'cs', [ctl('dack', 'ACK (thiếu c2)')]);
        add(rs + 3, r, 'sc', [{ ...dp(r, 2), id: 'c2r' }]);
        doneT[r] = rs + 4;
      } else doneT[r] = rs + 2;
    }
  } else {
    for (let r = 0; r < 4; r++) reqT[r] = rs;
    add(rs, 0, 'cs', [{ id: 'g', text: quic ? '4 stream: GET×4' : 'HEADERS×4 (stream 1,3,5,7)', tone: 'app' }]);
    add(rs + 1, 0, 'sc', [dp(0, 1), dp(1, 1), dp(2, 1), dp(3, 1), dp(0, 2, loss), dp(1, 2), dp(2, 2), dp(3, 2)]);
    if (!loss) for (let r = 0; r < 4; r++) doneT[r] = rs + 2;
    else {
      add(rs + 2, 0, 'cs', [ctl('dack', quic ? 'ACK (thiếu gói 5)' : 'ACK (thiếu c2)')]);
      add(rs + 3, 0, 'sc', [{ ...dp(0, 2), id: 'c2r' }]);
      if (quic) {
        stall[0] = rs + 2;
        doneT[0] = rs + 4;
        for (let r = 1; r < 4; r++) doneT[r] = rs + 2;
      } else {
        for (let r = 0; r < 4; r++) {
          stall[r] = rs + 2;
          doneT[r] = rs + 4;
        }
        held[rs + 2] = ['j2', 'p2', 'd2'];
        held[rs + 3] = ['j2', 'p2', 'd2'];
      }
    }
  }
  return { lanes, quic, rs, flights, reqT, doneT, stall, held };
}

/* ---------------- Vị trí gói tin ---------------- */

const PIPE_L = 236;
const PIPE_R = 754;
function laneY(lanes: number, i: number) {
  return lanes === 1 ? 170 : 85 + i * 62;
}
function pkW(text: string) {
  return textWidth(text) + 12;
}
/** Xếp một "đoàn" gói tin: neo bên trái tại `left` hoặc bên phải tại `right`. */
function train(pk: Pk[], anchor: { left?: number; right?: number }): number[] {
  const ws = pk.map((p) => pkW(p.text));
  const total = ws.reduce((a, b) => a + b, 0) + 4 * (pk.length - 1);
  let x = anchor.left ?? anchor.right! - total;
  return ws.map((w) => {
    const c = x + w / 2;
    x += w + 4;
    return c;
  });
}

function snapshot(p: Plan, t: number, mode: Mode): S {
  const pk: Shown[] = [];
  for (const f of p.flights) {
    const y = laneY(p.lanes, f.lane) + (f.dir === 'cs' ? -14 : 14);
    if (f.t === t) {
      const xs = f.dir === 'sc' ? train(f.pk, { right: PIPE_R - 14 }) : train(f.pk, { left: PIPE_L + 14 });
      f.pk.forEach((k, i) => pk.push({ key: `${f.lane}-${k.id}`, text: k.text, tone: k.tone, x: xs[i], y }));
    } else if (f.t === t - 1) {
      const xs = f.dir === 'sc' ? train(f.pk, { left: PIPE_L + 14 }) : train(f.pk, { right: PIPE_R - 14 });
      f.pk.forEach((k, i) =>
        pk.push(
          k.lost
            ? { key: `${f.lane}-${k.id}`, text: `${k.text} ✗ mất`, tone: 'danger', x: (PIPE_L + PIPE_R) / 2 + 40, y }
            : { key: `${f.lane}-${k.id}`, text: k.text, tone: k.tone, x: xs[i], y },
        ),
      );
    }
  }
  const est = p.rs;
  const laneSt = Array.from({ length: p.lanes }, (_, L) => {
    const r = mode === 'h1x6' ? L : -1;
    const name = p.quic ? 'QUIC/UDP' : `TCP #${L + 1}`;
    if (t < 0) return { text: `${name}: chưa mở`, tone: 'muted' as Tone };
    if (t < est) return { text: `${name}: bắt tay`, tone: 'kernel' as Tone };
    if (r >= 0 && p.doneT[r] <= t) return { text: `${name}: rảnh`, tone: 'muted' as Tone };
    if (p.held[t]) return { text: `${name}: chặn HOL`, tone: 'danger' as Tone };
    return { text: `${name}: sẵn sàng`, tone: 'ok' as Tone };
  });
  return {
    t,
    pk,
    laneSt,
    held: p.held[t] ?? [],
    res: RES.map((_, r) => ({
      req: p.reqT[r] !== null && p.reqT[r]! <= t ? p.reqT[r] : null,
      done: p.doneT[r] <= t ? p.doneT[r] : null,
      stall: p.stall[r] !== null && p.stall[r]! <= t ? p.stall[r] : null,
    })),
    hsEnd: est,
  };
}

/* ---------------- Code ---------------- */

const PAGE = `<!-- index.html: trang cần 4 tài nguyên từ cùng một host -->
<link rel="stylesheet" href="/style.css">
<script src="/app.js"></script>
<img src="/logo.png">
<script>
  fetch("/data.json").then((r) => r.json()).then(render);
</script>
`;

const WIRE = `# HTTP/1.1: trên MỘT kết nối, gửi request, chờ response xong mới gửi tiếp
GET /style.css HTTP/1.1      → đợi trọn response
GET /app.js HTTP/1.1         → rồi mới tới cái này
# Cách chữa: trình duyệt mở tới 6 kết nối TCP song song cho mỗi host

# HTTP/2: một kết nối TCP, dữ liệu cắt thành FRAME nhị phân có stream id
HEADERS stream=1  GET /style.css
HEADERS stream=3  GET /app.js
HEADERS stream=5  GET /logo.png
HEADERS stream=7  GET /data.json
DATA stream=1 | DATA stream=3 | DATA stream=5 | ...   (xen kẽ)
# Nhưng TCP giao byte ĐÚNG THỨ TỰ: mất 1 gói → mọi byte phía sau phải chờ

# HTTP/3: QUIC chạy trên UDP, mỗi stream tự sắp xếp byte của riêng nó
QUIC Initial = bắt tay transport + TLS 1.3 cùng lúc (1 RTT)
STREAM id=0 GET /style.css | STREAM id=4 GET /app.js | ...
# Ví dụ này: gói mất chỉ chứa stream 0 → stream không thiếu byte vẫn đi tiếp
`;

const SRC: Record<string, string> = { 'index.html': PAGE, 'wire.txt': WIRE };
function at(file: string, ...needles: string[]): string {
  const lines = SRC[file].split('\n');
  const nums = needles.map((n) => {
    const i = lines.findIndex((l) => l.includes(n));
    if (i < 0) throw new Error(`không thấy "${n}" trong ${file}`);
    return i + 1;
  });
  return `${file}:${nums.join(',')}`;
}
function range(file: string, a: string, b: string): string {
  const lines = SRC[file].split('\n');
  return `${file}:${lines.findIndex((l) => l.includes(a)) + 1}-${lines.findIndex((l) => l.includes(b)) + 1}`;
}

/* ---------------- Kịch bản ---------------- */

function build(inputs: Record<string, unknown>) {
  const mode = (['h1', 'h1x6', 'h2', 'h3'].includes(String(inputs.version)) ? String(inputs.version) : 'h2') as Mode;
  const loss = inputs.loss === true;
  const p = plan(mode, loss);
  const T = Math.max(...p.doneT);
  const r = recorder<S>(snapshot(p, -5, mode));
  const tcp = !p.quic;

  r.step({
    title: `Trang cần 4 file · ${MODE_NAME[mode]}${loss ? ' · có mất gói' : ''}`,
    note: (
      <>
        <p>
          Trình duyệt tải <code>index.html</code> và thấy cần thêm 4 file từ cùng server: <code>style.css</code>, <code>app.js</code>,{' '}
          <code>logo.png</code>, <code>data.json</code>. Mỗi response nặng 2 gói tin (ví dụ <b>c1, c2</b> cho style.css).
        </p>
        <p>
          Đơn vị thời gian là nửa RTT (thời gian một chiều). Thanh "waterfall" phía dưới giống tab Network của DevTools: mỗi hàng là
          một file, kéo dài từ lúc gửi request tới lúc nhận đủ.
          {loss && (
            <>
              {' '}
              Lần này gói <b>c2</b> (nửa sau của style.css) sẽ <b>bị mất</b> trên đường.
            </>
          )}
        </p>
      </>
    ),
    code: range('index.html', 'style.css', 'data.json'),
    log: log.app(`${MODE_NAME[mode]}, loss=${loss}`),
  });

  for (let t = 0; t <= T; t++) {
    const paras: ReactNode[] = [];
    const titles: string[] = [];
    const logs: LogEntry[] = [];
    let code: string | undefined;
    const extra: { title: string; note: ReactNode; code?: string; log?: LogEntry }[] = [];

    /* Bắt tay */
    if (tcp) {
      if (t === 0) {
        titles.push(p.lanes > 1 ? `Mở ${p.lanes} kết nối TCP cùng lúc` : 'Mở kết nối TCP: SYN');
        paras.push(
          p.lanes > 1 ? (
            <p>
              HTTP/1.1 chỉ cho <b>một request đang chờ</b> trên mỗi kết nối. Để tải song song, trình duyệt mở nhiều kết nối TCP tới cùng
              host (tối đa <b>6</b>; ở đây cần 4). Mỗi kết nối phải bắt tay TCP và TLS <b>riêng</b>: gấp 4 lần công việc cho cả client
              lẫn server.
            </p>
          ) : (
            <p>
              Trước khi gửi được HTTP nào, cần một kết nối TCP: SYN đi tới server.{' '}
              {mode === 'h2' ? 'HTTP/2 cố tình chỉ dùng một kết nối cho mọi request tới host này.' : ''}
            </p>
          ),
        );
        logs.push(log.net(p.lanes > 1 ? `${p.lanes}× SYN` : 'SYN →'));
      }
      if (t === 1) {
        titles.push('SYN-ACK');
        paras.push(<p>Server trả SYN-ACK. Một nửa RTT đã trôi qua mà chưa có byte dữ liệu nào.</p>);
      }
      if (t === 2) {
        titles.push('TCP xong, bắt đầu TLS');
        paras.push(
          <p>
            Kết nối TCP sẵn sàng sau 1 RTT. Nhưng web thật là HTTPS, nên còn phải bắt tay TLS 1.3 (thêm 1 RTT, xem bài{' '}
            <a href="#/lesson/tls-handshake">HTTPS & TLS</a>). Hai lớp bắt tay nối tiếp nhau vì TCP và TLS là hai giao thức riêng biệt.
          </p>,
        );
        logs.push(log.net('TCP ESTABLISHED → TLS ClientHello'));
      }
      if (t === 3) {
        titles.push('TLS ServerHello…Finished');
        paras.push(<p>Server trả ServerHello, chứng chỉ, Finished. Client sẽ có khoá mã hoá khi nhận được.</p>);
      }
    } else {
      if (t === 0) {
        titles.push('QUIC Initial: transport + TLS cùng lúc');
        paras.push(
          <p>
            HTTP/3 không dùng TCP. Nó chạy trên <b>QUIC</b>, một giao thức truyền tải xây trên <b>UDP</b>. Gói đầu tiên (Initial) chứa
            luôn TLS ClientHello: bắt tay kết nối và bắt tay mã hoá được <b>gộp làm một</b>.
          </p>,
        );
        logs.push(log.net('UDP :443 → QUIC Initial (ClientHello)'));
      }
      if (t === 1) {
        titles.push('Server: Initial + Handshake');
        paras.push(<p>Server trả ServerHello, chứng chỉ và Finished trong các gói QUIC. Chưa hết 1 RTT mà phía server đã sẵn sàng.</p>);
      }
    }
    if (t === p.rs) {
      titles.push(`Sẵn sàng sau ${rtt(p.rs)}`);
      if (p.quic)
        extra.push({
          title: 'QUIC nằm ở user space, kernel chỉ thấy UDP',
          note: (
            <>
              <p>
                Kernel chỉ thấy các datagram UDP tới cổng 443. Việc đánh số gói, ACK, gửi lại, kiểm soát tắc nghẽn... đều do thư viện
                QUIC trong tiến trình (trình duyệt, Nginx, Caddy) tự làm. Nhờ vậy QUIC đổi mới nhanh mà không cần sửa kernel hay router.
              </p>
              <p className="muted">
                Mặt trái: một số mạng doanh nghiệp chặn UDP 443. Khi đó trình duyệt lặng lẽ quay về HTTP/2 trên TCP.
              </p>
            </>
          ),
          code: at('wire.txt', 'QUIC Initial'),
        });
    }

    /* Request / response */
    for (const f of p.flights) {
      if (f.t !== t) continue;
      const ids = f.pk.map((k) => k.id);
      if (f.dir === 'cs' && ids[0].startsWith('g')) {
        if (mode === 'h1') {
          const rr = Number(ids[0].slice(1));
          titles.push(`GET ${RES[rr].name}`);
          paras.push(
            rr === 0 ? (
              <p>
                Gửi request đầu tiên. Ba file còn lại phải <b>xếp hàng</b>: HTTP/1.1 không gắn nhãn response, chỉ dựa vào thứ tự. Chuẩn
                có <i>pipelining</i> (gửi liền nhiều request) nhưng response vẫn phải về đúng thứ tự, nhiều proxy làm sai, nên trình
                duyệt tắt nó. Thực tế mỗi kết nối chỉ có một request đang chờ. Đây là <b>head-of-line blocking ở tầng HTTP</b>.
              </p>
            ) : (
              <p>
                Response trước đã về đủ, giờ mới tới lượt <code>{RES[rr].name}</code>. Mỗi file tốn trọn 1 RTT nối tiếp nhau.
              </p>
            ),
          );
          code = at('index.html', RES[rr].name);
          logs.push(log.app(`→ GET /${RES[rr].name}`));
        } else if (mode === 'h1x6') {
          if (f.lane === 0) {
            titles.push('4 request trên 4 kết nối');
            paras.push(<p>Mỗi kết nối mang đúng một request. Bốn request đi song song nên không ai phải xếp hàng sau ai.</p>);
            code = range('wire.txt', 'Cách chữa', 'Cách chữa');
            logs.push(log.app('→ 4× GET (mỗi kết nối 1 cái)'));
          }
        } else {
          titles.push(p.quic ? 'Gửi 4 request trên 4 stream QUIC' : 'Gửi cả 4 request cùng lúc (4 stream)');
          paras.push(
            p.quic ? (
              <p>
                Request đi ngay sau khi client nhận handshake, sớm hơn HTTP/2 tròn 1 RTT. Mỗi request là một <b>stream QUIC</b> riêng.
                Khác với HTTP/2, QUIC biết stream là gì: mỗi stream tự đánh số byte và tự sắp xếp.
              </p>
            ) : (
              <p>
                HTTP/2 cắt mọi thứ thành <b>frame</b> nhị phân, mỗi frame mang một <b>stream id</b>. Bốn request thành bốn frame HEADERS
                (stream 1, 3, 5, 7) nằm chung một gói. Không còn xếp hàng ở tầng HTTP: đó là <b>multiplexing</b>.
              </p>
            ),
          );
          code = p.quic ? at('wire.txt', 'STREAM id=0') : range('wire.txt', 'HEADERS stream=1', 'HEADERS stream=7');
          logs.push(log.app(p.quic ? '→ STREAM 0,4,8,12: GET×4' : '→ HEADERS stream 1,3,5,7'));
          if (!p.quic)
            extra.push({
              title: 'HTTP/2 còn nén header (HPACK)',
              note: (
                <p>
                  Ở HTTP/1.1 mỗi request lặp lại nguyên văn Cookie, User-Agent... (thường 500–800 byte). HTTP/2 nén header bằng HPACK:
                  header đã gửi được thay bằng chỉ số trong một bảng chung. Request thứ hai trở đi chỉ còn vài chục byte.
                </p>
              ),
              code: range('wire.txt', 'HTTP/2: một kết nối', 'HTTP/2: một kết nối'),
            });
        }
      }
      if (f.dir === 'sc' && f.pk.length > 1 && !ids[0].endsWith('r')) {
        if (mode === 'h2' || mode === 'h3') {
          titles.push('Response xen kẽ: 8 gói trên 1 kết nối');
          paras.push(
            <p>
              Server gửi dữ liệu của cả 4 file <b>xen kẽ</b>: c1, j1, p1, d1, c2, j2, p2, d2. Một kết nối duy nhất, nhưng không file nào
              phải đợi file khác tải xong.
            </p>,
          );
          code = p.quic ? at('wire.txt', 'STREAM id=0') : at('wire.txt', 'DATA stream=1');
          logs.push(log.net('← 8 gói (xen kẽ 4 stream)'));
        } else if (f.lane === 0 || mode === 'h1') {
          const rr = RES.findIndex((x) => x.s === ids[0][0]);
          titles.push(mode === 'h1' ? `Response ${RES[rr].name}` : 'Server trả 4 response song song');
          paras.push(<p>Server gửi response: 2 gói cho mỗi file.</p>);
          logs.push(log.net(mode === 'h1' ? `← ${RES[rr].name} (2 gói)` : '← 4 response'));
        }
      }
      if (f.dir === 'sc' && ids[0] === 'c2r') {
        titles.push('Server gửi lại c2');
        paras.push(
          <p>
            Nhận ACK báo thiếu, server <b>gửi lại</b> c2. Mất trọn thêm khoảng 1 RTT cho việc phát hiện và gửi lại (thực tế có thể lâu
            hơn nếu phải chờ hết timeout).
          </p>,
        );
        logs.push(log.net('← retransmit c2'));
      }
    }

    /* Gói đến / mất */
    for (const f of p.flights) {
      if (f.t !== t - 1) continue;
      const lost = f.pk.find((k) => k.lost);
      if (lost) {
        titles.push('Gói c2 bị mất!');
        logs.push(log.warn('c2 bị rơi trên đường'));
        if (mode === 'h2') {
          paras.push(
            <>
              <p>
                c1, j1, p1, d1 tới nơi và được giao cho trình duyệt. Nhưng c2 bị mất, nên j2, p2, d2 tuy <b>đã nằm trong máy</b> vẫn bị
                kernel <b>giữ lại</b> trong buffer TCP.
              </p>
              <p>
                Lý do: TCP hứa giao một dòng byte <b>đúng thứ tự</b>. Nó không biết j2 thuộc "stream khác"; với TCP, j2 chỉ là các byte
                đứng sau c2. Mất một gói của style.css làm <b>cả 4 file</b> đứng chờ: <b>head-of-line blocking ở tầng TCP</b>.
              </p>
            </>,
          );
          code = at('wire.txt', 'TCP giao byte');
        } else if (mode === 'h3') {
          paras.push(
            <>
              <p>
                c2 bị mất. Nhưng QUIC biết j2, p2, d2 thuộc các stream khác, nên giao chúng cho trình duyệt <b>ngay</b>.{' '}
                <code>app.js</code>, <code>logo.png</code>, <code>data.json</code> hoàn tất đúng hạn.
              </p>
              <p>
                Trong ví dụ, gói mất chỉ chứa <code>style.css</code>, nên chỉ stream đó chờ byte gửi lại. Gói QUIC thật có thể mang nhiều
                stream; congestion control vẫn dùng chung nên các stream khác cũng có thể chậm đi.
              </p>
            </>,
          );
          code = at('wire.txt', 'Ví dụ này:');
        } else {
          paras.push(
            <p>
              c1 tới, c2 mất. Client gửi ACK chỉ xác nhận tới c1 để báo server biết đang thiếu.{' '}
              {mode === 'h1'
                ? 'Mọi file sau vẫn đang xếp hàng, nên tất cả cùng bị đẩy lùi.'
                : 'Chỉ kết nối #1 bị ảnh hưởng; ba kết nối kia là ba dòng TCP độc lập nên vẫn chạy bình thường.'}
            </p>,
          );
        }
      }
    }

    /* Hoàn tất */
    const done = RES.map((_, i) => i).filter((i) => p.doneT[i] === t);
    if (done.length) {
      titles.push(done.length === 4 ? 'Cả 4 file xong' : `Xong: ${done.map((i) => RES[i].name).join(', ')}`);
      if (p.held[t - 1] && mode === 'h2')
        paras.push(<p>c2 gửi lại đã tới. Lỗ hổng được lấp, TCP xả cả buffer một lượt và cả 4 file hoàn tất cùng lúc, trễ 1 RTT.</p>);
      for (const i of done) logs.push(log.ok(`${RES[i].name} xong @ ${rtt(t)}`));
    }
    if (paras.length === 0) paras.push(<p>Các gói đang trên đường.</p>);

    /* Các bước giải thích thêm (không làm trôi thời gian) */
    if (mode === 'h1x6' && t === p.rs)
      extra.push({
        title: 'Cái giá của nhiều kết nối',
        note: (
          <>
            <p>
              Song song thì nhanh, nhưng mỗi kết nối tốn: một lần bắt tay TCP + TLS (CPU cho mật mã), bộ nhớ socket ở cả hai đầu, và một
              cửa sổ tắc nghẽn riêng phải "ấm lên" từ đầu (slow start). Vì vậy trình duyệt giới hạn <b>6 kết nối mỗi host</b>.
            </p>
            <p className="muted">
              Thời HTTP/1.1, người ta còn chia file ra nhiều tên miền (img1.shop.vn, img2.shop.vn) để được thêm 6 kết nối nữa: mẹo
              "domain sharding".
            </p>
          </>
        ),
        code: at('wire.txt', 'Cách chữa'),
      });
    if (mode === 'h2' && t === p.rs + 2)
      extra.push({
        title: loss ? 'Vì sao không sửa TCP cho hết HOL?' : 'Nếu có gói bị mất thì sao?',
        note: loss ? (
          <p>
            TCP nằm trong kernel của hàng tỷ thiết bị, và vô số middlebox (firewall, NAT, load balancer) đọc và "hiểu" header TCP. Đổi cách
            TCP hoạt động gần như không thể triển khai. Lời giải là làm một giao thức mới trên <b>UDP</b>, thứ middlebox để yên: đó là
            QUIC, nền của HTTP/3.
          </p>
        ) : (
          <p>
            Không mất gói, HTTP/2 tốt hơn hẳn HTTP/1.1: một kết nối, một lần bắt tay, 4 file xong cùng lúc. Bật "Mất gói" trong Inputs để
            thấy điểm yếu: một kết nối TCP duy nhất nghĩa là một gói mất làm cả 4 file đứng chờ.
          </p>
        ),
        code: at('wire.txt', 'TCP giao byte'),
      });
    if (mode === 'h3' && t === p.rs + 2)
      extra.push({
        title: 'Connection ID: đổi mạng vẫn giữ kết nối',
        note: (
          <p>
            Kết nối TCP được nhận diện bằng 4 giá trị (IP, cổng hai đầu). Điện thoại đi từ Wi-Fi sang 4G là đổi IP, mọi kết nối TCP chết và
            phải bắt tay lại. QUIC nhận diện kết nối bằng một <b>Connection ID</b> nằm trong mỗi gói, nên đổi mạng xong vẫn tiếp tục được
            ngay.
          </p>
        ),
        code: at('wire.txt', 'HTTP/3: QUIC'),
      });

    const snap = snapshot(p, t, mode);
    r.step(
      {
        title: `t = ${rtt(t)}: ${titles.join(' · ') || 'chờ'}`,
        note: <>{paras.map((x, i) => <Fragment key={i}>{x}</Fragment>)}</>,
        code,
        log: logs,
      },
      (s) => Object.assign(s, structuredClone(snap)),
    );
    for (const e of extra) r.step({ title: e.title, note: e.note, code: e.code, log: e.log });
  }

  /* Tổng kết */
  const rows = (['h1', 'h1x6', 'h2', 'h3'] as Mode[]).map((m) => {
    const q = plan(m, loss);
    return { m, d: q.doneT, conns: q.lanes };
  });
  r.step({
    title: `Tổng kết: xong cả trang sau ${rtt(T)}`,
    note: (
      <>
        <p>
          Cùng 4 file, {loss ? 'có mất gói c2' : 'không mất gói'} (tính cả bắt tay TLS):
        </p>
        <table>
          <thead>
            <tr>
              <th>Phiên bản</th>
              <th>style.css</th>
              <th>3 file kia</th>
              <th>Kết nối</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((x) => (
              <tr key={x.m} style={{ fontWeight: x.m === mode ? 700 : 400 }}>
                <td>{MODE_NAME[x.m]}</td>
                <td>{rtt(x.d[0])}</td>
                <td>{rtt(Math.max(x.d[1], x.d[2], x.d[3]))}</td>
                <td>{x.conns}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>
          Thử đổi phiên bản và bật/tắt mất gói trong Inputs. Chú ý HTTP/2 không mất gói rất tốt, nhưng khi mất gói thì mọi stream cùng
          chờ; HTTP/3 giữ được lợi thế của cả hai.
        </p>
      </>
    ),
    log: log.ok(`${MODE_NAME[mode]}: ${rtt(T)}`),
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const mode = (['h1', 'h1x6', 'h2', 'h3'].includes(String(inputs.version)) ? String(inputs.version) : 'h2') as Mode;
  const lanes = mode === 'h1x6' ? 4 : 1;
  const quic = mode === 'h3';
  const gx = 130;
  const gw = 800;
  const unit = gw / MAX_T;
  const gy = 352;
  const rowH = 30;
  const now = Math.max(0, s.t);
  return (
    <Stage label="So sánh HTTP/1.1, HTTP/2, HTTP/3">
      <Box x={20} y={28} w={210} h={286} title="Trình duyệt" tone="app" />
      <Box x={760} y={28} w={180} h={286} title="Server" sub="shop.vn:443" tone="kernel" />
      <Label x={495} y={22} anchor="middle" size={16} weight={700}>
        {MODE_NAME[mode]} · t = {s.t < 0 ? '0' : rtt(s.t)}
      </Label>
      {RES.map((rr, i) => (
        <g key={rr.s}>
          <rect x={776} y={86 + i * 28} width={12} height={12} rx={3} className={`tone-${rr.tone}`} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
          <Label x={796} y={97 + i * 28} size={13} mono>
            {rr.s}: {rr.name}
          </Label>
        </g>
      ))}
      <Label x={776} y={222} size={12.5} tone="muted">
        {quic ? 'tầng truyền tải: QUIC' : 'tầng truyền tải: TCP'}
      </Label>
      <Label x={776} y={240} size={12.5} tone="muted">
        {quic ? 'kernel chỉ thấy UDP' : 'kernel giữ thứ tự byte'}
      </Label>

      {Array.from({ length: lanes }).map((_, L) => {
        const y = laneY(lanes, L);
        const st = s.laneSt[L];
        return (
          <g key={L}>
            <rect
              x={PIPE_L}
              y={y - 30}
              width={PIPE_R - PIPE_L}
              height={60}
              rx={14}
              className={`tone-${quic ? 'net' : 'kernel'}`}
              style={{ fill: 'transparent', stroke: 'var(--tone)', strokeDasharray: '6 5', opacity: 0.6 }}
            />
            {st && <Pill x={34} y={y - (lanes === 1 ? 50 : 24)} text={st.text} tone={st.tone} solid={st.tone === 'danger'} />}
          </g>
        );
      })}
      {quic && (
        <>
          <Label x={34} y={216} size={13} tone="muted">
            QUIC: mỗi stream tự sắp xếp,
          </Label>
          <Label x={34} y={236} size={13} tone="muted">
            stream không thiếu byte vẫn nhận tiếp
          </Label>
        </>
      )}
      {lanes === 1 && !quic && (
        <>
          <Label x={34} y={206} size={13} tone="muted">
            buffer TCP (chưa giao app):
          </Label>
          <Slots
            x={34}
            y={216}
            slotW={34}
            slotH={26}
            capacity={3}
            items={s.held.map((h) => ({ id: h, text: h, tone: RES.find((x) => x.s === h[0])!.tone }))}
          />
          {s.held.length > 0 && (
            <Label x={34} y={262} size={13} tone="danger">
              chờ c2 mới giao được!
            </Label>
          )}
        </>
      )}

      {s.pk.map((k) => (
        <Packet key={k.key} x={k.x} y={k.y} layers={[{ text: k.text, tone: k.tone }]} />
      ))}

      {/* Waterfall */}
      <Label x={20} y={340} size={14} weight={600}>
        Waterfall (như tab Network)
      </Label>
      {[{ name: quic ? 'QUIC+TLS' : 'TCP+TLS', tone: 'kernel' as Tone }, ...RES].map((rr, i) => (
        <Label key={i} x={20} y={gy + i * rowH + 20} size={13} mono>
          {rr.name}
        </Label>
      ))}
      {Array.from({ length: MAX_T / 2 + 1 }).map((_, i) => (
        <g key={i}>
          <line x1={gx + i * 2 * unit} x2={gx + i * 2 * unit} y1={gy - 2} y2={gy + 5 * rowH} style={{ stroke: 'var(--line-2)', strokeDasharray: '2 4' }} />
          <text x={gx + i * 2 * unit} y={gy + 5 * rowH + 16} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
            {i} RTT
          </text>
        </g>
      ))}
      {s.t >= 0 && s.hsEnd !== null && (
        <rect
          x={gx}
          y={gy + 6}
          width={Math.min(now, s.hsEnd) * unit}
          height={rowH - 12}
          rx={4}
          className="tone-kernel"
          style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', transition: 'width var(--dur)' }}
        />
      )}
      {s.res.map((x, i) => {
        if (x.req === null) return null;
        const end = x.done ?? now;
        const y = gy + (i + 1) * rowH + 6;
        return (
          <g key={i} className={`tone-${RES[i].tone}`}>
            <rect x={gx + x.req * unit} y={y} width={Math.max(2, (end - x.req) * unit)} height={rowH - 12} rx={4} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', transition: 'width var(--dur)' }} />
            {x.stall !== null && (
              <rect
                x={gx + x.stall * unit}
                y={y}
                width={Math.max(2, (end - x.stall) * unit)}
                height={rowH - 12}
                rx={4}
                className="tone-danger"
                style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeDasharray: '4 3', transition: 'width var(--dur)' }}
              />
            )}
            {x.done !== null && (
              <text x={Math.min(gx + end * unit + 6, 902)} y={y + 13} fontSize={12} className="mono" style={{ fill: 'var(--c-ok)' }}>
                ✓ {rtt(x.done)}
              </text>
            )}
          </g>
        );
      })}
      {s.t >= 0 && <line x1={gx + now * unit} x2={gx + now * unit} y1={gy - 4} y2={gy + 5 * rowH} style={{ stroke: 'var(--c-danger)', strokeWidth: 2 }} />}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao HTTP phải đổi phiên bản?</h2>
      <p>
        Một trang web hiện đại cần hàng chục tới hàng trăm file. HTTP/1.1 được thiết kế khi trang chỉ có vài file, và cách nó dùng TCP
        trở thành nút cổ chai. Mỗi phiên bản sau giải một kiểu <b>head-of-line (HOL) blocking</b>: "thằng đứng đầu hàng bị kẹt thì cả
        hàng kẹt theo".
      </p>

      <h2>Ba kiểu HOL blocking</h2>
      <table>
        <thead>
          <tr>
            <th>Phiên bản</th>
            <th>Cách tải nhiều file</th>
            <th>HOL ở tầng HTTP</th>
            <th>HOL ở tầng truyền tải</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>HTTP/1.1, 1 kết nối</td>
            <td>Lần lượt từng request</td>
            <td>Có: response chậm chặn mọi request sau</td>
            <td>Có</td>
          </tr>
          <tr>
            <td>HTTP/1.1, 6 kết nối</td>
            <td>6 request song song</td>
            <td>Có, trong từng kết nối</td>
            <td>Chỉ trong kết nối bị mất gói</td>
          </tr>
          <tr>
            <td>HTTP/2</td>
            <td>Nhiều stream trên 1 kết nối TCP</td>
            <td>Không</td>
            <td>Có: mất 1 gói chặn mọi stream</td>
          </tr>
          <tr>
            <td>HTTP/3 (QUIC)</td>
            <td>Nhiều stream trên 1 kết nối QUIC</td>
            <td>Không</td>
            <td>Không bắt mọi stream chờ cùng một lỗ hổng byte</td>
          </tr>
        </tbody>
      </table>

      <h2>HTTP/2: multiplexing</h2>
      <p>
        HTTP/2 giữ nguyên ngữ nghĩa (method, header, status code) nhưng đổi cách mã hoá trên dây: thay vì văn bản, mọi thứ thành{' '}
        <b>frame nhị phân</b> gắn <b>stream id</b>. Nhiều request/response xen kẽ trên một kết nối; header được nén bằng HPACK. Một kết
        nối nghĩa là chỉ bắt tay TCP + TLS một lần và cửa sổ tắc nghẽn được dùng chung, ấm lên nhanh.
      </p>
      <p>
        Điểm yếu: TCP không biết gì về stream. Trên mạng di động hay Wi-Fi yếu (mất 1–2% gói), HTTP/2 có thể chậm hơn HTTP/1.1 với 6
        kết nối, vì một gói mất làm đứng cả trang.
      </p>

      <h2>HTTP/3: QUIC trên UDP</h2>
      <ul>
        <li>
          <b>Stream giữ thứ tự riêng</b>: stream không thiếu byte vẫn có thể giao dữ liệu. Một gói có thể chứa nhiều stream, và chúng vẫn
          chia sẻ congestion control; ở tầng HTTP/3 còn có thể chờ trạng thái nén header QPACK.
        </li>
        <li>
          <b>Bắt tay 1 RTT</b> cho cả kết nối lẫn mã hoá (TLS 1.3 nằm trong QUIC), 0-RTT khi kết nối lại.
        </li>
        <li>
          <b>Connection ID</b>: kết nối không gắn với IP/port. Điện thoại chuyển từ Wi-Fi sang 4G vẫn giữ kết nối (với TCP thì phải kết
          nối lại).
        </li>
        <li>Chạy trong user space: cập nhật nhanh, nhưng tốn CPU hơn TCP (kernel đã tối ưu TCP hàng chục năm).</li>
      </ul>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"HTTP/2 luôn nhanh hơn."</b> Không hẳn: khi mất gói nhiều, một kết nối TCP duy nhất là điểm yếu.
        </li>
        <li>
          <b>"Domain sharding và sprite vẫn cần với HTTP/2."</b> Đó là mẹo cho HTTP/1.1. Với HTTP/2/3, sharding còn có hại vì phá việc dùng
          chung một kết nối. Bundle thì vẫn có ích ở mức vừa phải (nén tốt hơn, ít request hơn), chỉ không cần gộp tất cả thành một file
          khổng lồ nữa.
        </li>
        <li>
          <b>"Backend phải viết lại cho HTTP/2."</b> Không: thường chỉ load balancer/CDN nói HTTP/2 hay HTTP/3 với trình duyệt, còn nói
          HTTP/1.1 với backend phía sau.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Phiên bản HTTP mà curl thương lượng được (qua ALPN trong TLS)
curl -sI --http2 https://example.com -o /dev/null -w '%{http_version}\\n'
curl -sI --http3 https://example.com -o /dev/null -w '%{http_version}\\n'   # cần curl build có HTTP/3

# Server quảng cáo HTTP/3 qua header Alt-Svc
curl -sI https://example.com | grep -i alt-svc

# DevTools → Network → bật cột "Protocol": h1.1 / h2 / h3

# Giả lập mất gói 2% để thấy HOL (Linux, cẩn thận: áp dụng cho cả card mạng)
sudo tc qdisc add dev eth0 root netem loss 2%
sudo tc qdisc del dev eth0 root              # gỡ khi thử xong

# Xem frame HTTP/2 (SETTINGS, HEADERS, DATA, WINDOW_UPDATE...) bằng nghttp2
nghttp -nv https://example.com/`}</code>
      </pre>

      <h2>HTTP/2 sâu hơn một chút</h2>
      <ul>
        <li>
          <b>Frame</b>: <code>HEADERS</code>, <code>DATA</code>, <code>SETTINGS</code>, <code>WINDOW_UPDATE</code>,{' '}
          <code>RST_STREAM</code> (huỷ một stream, kết nối vẫn sống), <code>PING</code>, <code>GOAWAY</code> (server báo "đừng mở stream
          mới, hãy sang kết nối khác": dùng khi deploy, graceful shutdown).
        </li>
        <li>
          <b>HPACK</b>: bảng tĩnh 61 header phổ biến + bảng động theo từng kết nối + mã Huffman. Header lặp lại (Cookie, User-Agent)
          chỉ còn một chỉ số vài byte.
        </li>
        <li>
          <b>Flow control theo từng stream</b> (và cả kết nối) bằng <code>WINDOW_UPDATE</code>: một client tải file lớn chậm không làm
          nghẽn các stream khác. Đây là backpressure ở tầng HTTP (bài <a href="#/lesson/backpressure">Backpressure</a>).
        </li>
        <li>
          <b>SETTINGS_MAX_CONCURRENT_STREAMS</b>: server giới hạn số stream song song mỗi kết nối (thường 100–128). Vượt quá thì client
          phải xếp hàng.
        </li>
        <li>
          <b>Server push</b> đã bị trình duyệt bỏ (Chrome gỡ năm 2022): khó dùng đúng, thường đẩy thừa thứ client đã có trong cache.
          Thay bằng <code>103 Early Hints</code> + <code>Link: rel=preload</code>.
        </li>
        <li>
          <b>Rapid Reset (CVE-2023-44487)</b>: client mở rồi <code>RST_STREAM</code> ngay hàng loạt stream, server tốn công mà giới hạn
          stream đồng thời không chặn được. Cần bản vá và giới hạn tốc độ reset.
        </li>
      </ul>

      <h2>Hệ quả cho backend</h2>
      <ul>
        <li>
          Trình duyệt chỉ dùng HTTP/2 qua TLS (ALPN <code>h2</code>). Giữa các service nội bộ có thể dùng <code>h2c</code> (không TLS),
          ví dụ gRPC.
        </li>
        <li>
          <b>Kết nối sống lâu làm lệch tải</b>: gRPC/HTTP2 giữ một kết nối cho mọi request. Load balancer L4 chỉ chia theo kết nối, nên
          một client có thể dồn hết request vào một backend. Cần LB L7 (Envoy, nginx <code>grpc_pass</code>) hoặc load balancing phía
          client, và đặt tuổi thọ tối đa cho kết nối (<code>max_connection_age</code>).
        </li>
        <li>
          HTTP/3 cần mở <b>UDP 443</b> trên firewall/security group và quảng cáo bằng <code>Alt-Svc</code> (hoặc bản ghi DNS{' '}
          <code>HTTPS</code>). Nếu chỉ biết HTTP/3 qua Alt-Svc thì thường kết nối trước bằng HTTP/2; bản ghi HTTPS/SVCB hoặc thông tin đã
          cache có thể giúp client thử HTTP/3 ngay.
        </li>
        <li>
          QUIC mã hoá gần hết header truyền tải (kể cả số thứ tự gói, ACK): middlebox không "nhìn trộm" được, nhưng công cụ như tcpdump
          cũng thấy ít hơn; cần qlog/keylog để debug.
        </li>
      </ul>
      <pre>
        <code>{`# nginx: HTTP/2 và HTTP/3 cho trình duyệt, HTTP/1.1 keep-alive tới backend
server {
    listen 443 ssl;
    listen 443 quic reuseport;                    # HTTP/3 (nginx >= 1.25)
    http2 on;
    add_header Alt-Svc 'h3=":443"; ma=86400';     # "lần sau thử HTTP/3"
    location / {
        proxy_pass http://app;                    # backend vẫn là HTTP/1.1
        proxy_http_version 1.1;
        proxy_set_header Connection "";
    }
}`}</code>
      </pre>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>HTTP/2 giải quyết HOL blocking ở đâu và chưa giải quyết ở đâu?</b> Giải ở tầng HTTP nhờ multiplexing; còn ở tầng TCP vì TCP
          giao byte đúng thứ tự cho cả kết nối.
        </li>
        <li>
          <b>Vì sao QUIC chạy trên UDP chứ không sửa TCP?</b> TCP nằm trong kernel và bị middlebox "đóng băng"; UDP đi qua được hầu hết
          nơi, còn logic tin cậy được làm lại ở user space.
        </li>
        <li>
          <b>Khi nào HTTP/2 chậm hơn HTTP/1.1?</b> Mạng mất gói nhiều: một kết nối duy nhất chịu HOL và một cửa sổ tắc nghẽn bị giảm
          chung.
        </li>
      </ul>
      <p>
        Liên quan: <a href="#/lesson/http-basics">HTTP cơ bản</a>, <a href="#/lesson/tls-handshake">HTTPS & TLS</a>,{' '}
        <a href="#/lesson/tcp-udp">TCP vs UDP</a>, <a href="#/lesson/congestion-control">Kiểm soát tắc nghẽn</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'http-versions',
  section: 'net',
  order: 173,
  stage: 7,
  level: 'Middle',
  title: 'HTTP/1.1 vs HTTP/2 vs HTTP/3',
  short: 'HTTP/1.1, 2, 3',
  summary: 'Head-of-line blocking ở tầng HTTP và tầng TCP, multiplexing, và vì sao HTTP/3 chạy trên QUIC/UDP.',
  code: [
    { name: 'index.html', lang: 'text', source: PAGE, caption: 'Trang cần 4 file' },
    { name: 'wire.txt', lang: 'text', source: WIRE, caption: 'Mỗi phiên bản gửi gì trên dây' },
  ],
  inputs: [
    {
      key: 'version',
      label: 'Phiên bản',
      type: 'select',
      options: [
        { value: 'h1', label: 'HTTP/1.1, 1 kết nối (tuần tự)' },
        { value: 'h1x6', label: 'HTTP/1.1, nhiều kết nối song song' },
        { value: 'h2', label: 'HTTP/2: multiplexing trên 1 TCP' },
        { value: 'h3', label: 'HTTP/3: QUIC trên UDP' },
      ],
    },
    { key: 'loss', label: 'Mất gói c2 (một nửa style.css)', type: 'toggle' },
  ],
  defaults: { version: 'h2', loss: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'kernel', label: 'Bắt tay / ACK' },
    { tone: 'app', label: 'style.css / request' },
    { tone: 'net', label: 'app.js' },
    { tone: 'dns', label: 'logo.png' },
    { tone: 'hw', label: 'data.json' },
    { tone: 'danger', label: 'Mất gói / bị chặn' },
  ],
};

export default lesson;
