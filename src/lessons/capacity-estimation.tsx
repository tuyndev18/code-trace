import type { ReactNode } from 'react';
import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Html, Label, MiniTable, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type SysKey = 'photo' | 'chat' | 'url';
type Panel = 'intro' | 'powers' | 'latency' | 'assume' | 'qps' | 'storage' | 'bw' | 'cache' | 'machines' | 'cost' | 'decide';

interface Line {
  k: string;
  f: string;
  v: string;
  step: number;
}

interface S {
  step: number;
  lines: Line[];
  panel: Panel;
  /** Các đại lượng đã được tính tới bước này (để panel hiện dần). */
  show: string[];
  latHl: number[];
}

interface Sys {
  name: string;
  wName: string;
  w: number;
  rName: string;
  r: number;
  wSize: number;
  rSize: number;
  cacheItem: number;
  cacheWhat: string;
  /** Mỗi lượt đọc sinh ra bao nhiêu request vào app server (ảnh: 1 trang feed = 10 ảnh). */
  apiPerRead: number;
  perServer: number;
  objectStore: boolean;
  egressPrice: number;
  conn?: number;
  connPerServer?: number;
}

const SYS: Record<SysKey, Sys> = {
  photo: {
    name: 'App chia sẻ ảnh',
    wName: 'đăng ảnh',
    w: 0.2,
    rName: 'xem ảnh',
    r: 100,
    wSize: 1e6,
    rSize: 200e3,
    cacheItem: 1e3,
    cacheWhat: 'metadata ảnh 1 KB (file ảnh nằm ở CDN)',
    apiPerRead: 0.1,
    perServer: 2000,
    objectStore: true,
    egressPrice: 0.02,
  },
  chat: {
    name: 'Ứng dụng chat',
    wName: 'gửi tin',
    w: 40,
    rName: 'nhận tin',
    r: 60,
    wSize: 300,
    rSize: 300,
    cacheItem: 300,
    cacheWhat: 'tin nhắn gần đây 300 B',
    apiPerRead: 1,
    perServer: 10000,
    objectStore: false,
    egressPrice: 0.05,
    conn: 0.25,
    connPerServer: 50000,
  },
  url: {
    name: 'URL shortener',
    wName: 'tạo link',
    w: 0.1,
    rName: 'bấm link',
    r: 10,
    wSize: 500,
    rSize: 500,
    cacheItem: 500,
    cacheWhat: 'bản ghi link 500 B',
    apiPerRead: 1,
    perServer: 5000,
    objectStore: false,
    egressPrice: 0.05,
  },
};

const DAU: Record<string, number> = { '1m': 1e6, '10m': 1e7, '100m': 1e8 };
const PG_WRITE = 5000;
const CACHE_NODE = 50e9; // node 64 GB, dùng ~50 GB cho dữ liệu
const PRICE = { app: 250, cache: 400, dbNode: 400, objTB: 20, ssdTB: 100 };

/* ---------------- Định dạng số ---------------- */

const sig = (n: number, p = 2) => Number(n.toPrecision(p));
const vnNum = (n: number) => n.toLocaleString('vi-VN', { maximumFractionDigits: 1 }).replace(/\./g, ' ');

function fmtN(n: number): string {
  if (n === 0) return '0';
  if (n < 10) return vnNum(Math.round(n * 10) / 10);
  if (n < 1e4) return vnNum(sig(n));
  if (n < 1e6) return `${vnNum(sig(n) / 1e3)} nghìn`;
  if (n < 1e9) return `${vnNum(sig(n) / 1e6)} triệu`;
  if (n < 1e12) return `${vnNum(sig(n) / 1e9)} tỉ`;
  return `${vnNum(sig(n) / 1e12)} nghìn tỉ`;
}

function fmtB(b: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB'];
  let i = 0;
  let v = b;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${vnNum(v < 10 ? Math.round(v * 10) / 10 : sig(v))} ${units[i]}`;
}

function fmtUsd(n: number): string {
  if (n >= 1e6) return `$${vnNum(sig(n) / 1e6)}M`;
  if (n >= 1e3) return `$${vnNum(sig(n) / 1e3)}k`;
  return `$${Math.round(n)}`;
}

/* ---------------- Tính toán ---------------- */

function calc(inputs: Record<string, unknown>) {
  const key = (String(inputs.system ?? 'photo') in SYS ? String(inputs.system ?? 'photo') : 'photo') as SysKey;
  const sys = SYS[key];
  const dau = DAU[String(inputs.dau ?? '10m')] ?? 1e7;
  const peak = Number(inputs.peak ?? 2) === 5 ? 5 : 2;
  const wDay = dau * sys.w;
  const rDay = dau * sys.r;
  const avgW = wDay / 1e5;
  const avgR = rDay / 1e5;
  const peakW = avgW * peak;
  const peakR = avgR * peak;
  const ratio = sys.r / sys.w;
  const perDay = wDay * sys.wSize;
  const y5 = perDay * 1800;
  const raw = y5 * 3;
  const inB = avgW * sys.wSize;
  const outB = avgR * sys.rSize;
  const outPeak = outB * peak;
  const origin = key === 'photo' ? outB * 0.05 : outB;
  const cache = 0.2 * rDay * sys.cacheItem;
  const apiPeak = peakR * sys.apiPerRead + peakW;
  const app = Math.max(1, Math.ceil(apiPeak / sys.perServer)) + 2;
  const conn = sys.conn ? dau * sys.conn : 0;
  const gw = sys.conn ? Math.ceil(conn / (sys.connPerServer ?? 50000)) + 2 : 0;
  const db = Math.max(1, Math.ceil(peakW / PG_WRITE));
  const cacheNodes = Math.max(1, Math.ceil(cache / CACHE_NODE));
  const links5y = wDay * 1800;
  const egressGBmo = (origin * 2.6e6) / 1e9;
  const cost = {
    servers: (app + gw) * PRICE.app,
    cache: cacheNodes * PRICE.cache,
    db: db * 3 * PRICE.dbNode,
    storage: sys.objectStore ? (y5 / 1e12) * PRICE.objTB : (raw / 1e12) * PRICE.ssdTB,
    egress: key === 'photo' ? ((outB * 2.6e6) / 1e9) * sys.egressPrice : egressGBmo * sys.egressPrice,
  };
  const total = cost.servers + cost.cache + cost.db + cost.storage + cost.egress;
  return {
    key, sys, dau, peak, wDay, rDay, avgW, avgR, peakW, peakR, ratio, perDay, y5, raw, inB, outB, outPeak, origin,
    cache, apiPeak, app, conn, gw, db, cacheNodes, links5y, cost, total,
  };
}
type Calc = ReturnType<typeof calc>;

function decisions(c: Calc): { tone: Tone; text: string }[] {
  const out: { tone: Tone; text: string }[] = [];
  if (c.peakW > PG_WRITE)
    out.push({
      tone: 'danger',
      text: `Ghi đỉnh ${fmtN(c.peakW)}/s > một PostgreSQL (~5 nghìn/s): chia shard (${c.db} shard) theo ${c.key === 'chat' ? 'conversation_id' : 'user_id'}, hoặc store ghi ngang như Cassandra/ScyllaDB; đặt queue đệm trước DB.`,
    });
  else out.push({ tone: 'ok', text: `Ghi đỉnh ${fmtN(c.peakW)}/s: một primary PostgreSQL + replica là đủ, chưa cần shard.` });
  if (c.ratio >= 10) out.push({ tone: 'app', text: `Đọc gấp ${fmtN(c.ratio)} lần ghi: cache-aside trước DB, read replica, đường đọc tách khỏi đường ghi.` });
  else out.push({ tone: 'app', text: `Đọc chỉ gấp ${fmtN(c.ratio)} lần ghi: cache ít tác dụng hơn; tối ưu đường ghi và đẩy tin bằng kết nối giữ sẵn.` });
  if (c.outB > 1e9) out.push({ tone: 'danger', text: `Băng thông ra ${fmtB(c.outB)}/s: CDN bắt buộc, origin chỉ nhận phần trượt cache.` });
  if (c.raw > 100e12)
    out.push({
      tone: 'kernel',
      text: c.sys.objectStore
        ? `Lưu ${fmtB(c.y5)} sau 5 năm: object storage (S3/GCS), DB chỉ giữ metadata.`
        : `Lưu thô ${fmtB(c.raw)}: dữ liệu cũ sang tầng lạnh (object storage rẻ hơn ~5 lần), DB giữ phần nóng.`,
    });
  else out.push({ tone: 'ok', text: `Lưu thô ${fmtB(c.raw)} sau 5 năm: vài node DB thường là đủ.` });
  if (c.cache > CACHE_NODE) out.push({ tone: 'net', text: `Cache ${fmtB(c.cache)} > 1 node: Redis Cluster ${c.cacheNodes} node.` });
  else out.push({ tone: 'net', text: `Cache ${fmtB(c.cache)}: một node Redis (cộng replica) là đủ.` });
  if (c.gw) out.push({ tone: 'dns', text: `${fmtN(c.conn)} kết nối đồng thời: tầng gateway WebSocket ${c.gw} máy, có trạng thái, cần registry "user → gateway".` });
  return out;
}

/* ---------------- Code (một ngôn ngữ) ---------------- */

const ESTIMATE = `# Ước lượng nhanh: mỗi dòng một phép tính, làm tròn mạnh tay, nói to giả định
1 ngày = 86 400 s ≈ 10^5 s         5 năm ≈ 365 × 5 ≈ 1 800 ngày
2^10 ≈ 10^3 (KB)  2^20 ≈ 10^6 (MB)  2^30 ≈ 10^9 (GB)  2^40 ≈ 10^12 (TB)  2^50 ≈ 10^15 (PB)

[giả định]     DAU, ghi/người/ngày, đọc/người/ngày, cỡ bản ghi, cỡ một lần đọc, hệ số đỉnh
ghi/ngày       = DAU × ghi/người/ngày
đọc/ngày       = DAU × đọc/người/ngày
QPS TB         = số/ngày ÷ 10^5
QPS đỉnh       = QPS TB × hệ số đỉnh (2–5)
đọc : ghi      = đọc/ngày ÷ ghi/ngày             → > 10: cache, replica, CDN
lưu/ngày       = ghi/ngày × cỡ bản ghi
lưu 5 năm      = lưu/ngày × 1 800
lưu thô        = lưu 5 năm × 3 (nhân bản)
vào (ingress)  = QPS ghi × cỡ bản ghi
ra (egress)    = QPS đọc × cỡ trả về             → > 1 GB/s: CDN
cache          = 20% × đọc/ngày × cỡ mục cache   → > 64 GB: cụm cache
máy app        = ⌈QPS đỉnh ÷ QPS một máy⌉ + 2    (N+2: 1 máy bảo trì, 1 máy hỏng)
node DB ghi    = ⌈QPS ghi đỉnh ÷ ~5 000⌉         → > 1: shard hoặc queue
chi phí/tháng  ≈ máy × giá + TB × giá/TB + GB ra × giá/GB
sanity check   : so với số liệu công khai; đổi về "mỗi người dùng làm gì mỗi giây"
`;

const NUMBERS = `# Độ trễ nên thuộc (bậc độ lớn, phần cứng hiện nay)
L1 cache                            ~1 ns
L2 cache                            ~4 ns
khoá/mở mutex không tranh chấp     ~20 ns
RAM                                ~100 ns
đọc tuần tự 1 MB từ RAM            ~30 µs  (vài chục µs)
SSD NVMe đọc ngẫu nhiên 4 KB       ~100 µs
đọc tuần tự 1 MB từ SSD NVMe       ~200 µs
round trip cùng data center        ~0,5 ms
HDD seek                           ~10 ms
đọc tuần tự 1 MB từ HDD            ~5 ms
round trip xuyên lục địa           ~150 ms

# Lũy thừa 2 và 10
2^10 = 1 024 ≈ 10^3      KB   nghìn
2^20 ≈ 10^6              MB   triệu
2^30 ≈ 10^9              GB   tỉ
2^40 ≈ 10^12             TB   nghìn tỉ
2^50 ≈ 10^15             PB   triệu tỉ
1 triệu/ngày ≈ 12/s      1 tỉ/ngày ≈ 12 nghìn/s      1 tháng ≈ 2,6 × 10^6 s
`;

const LAT: { label: string; ns: number; v: string; tone: Tone }[] = [
  { label: 'L1 cache', ns: 1, v: '1 ns', tone: 'hw' },
  { label: 'L2 cache', ns: 4, v: '4 ns', tone: 'hw' },
  { label: 'mutex không tranh chấp', ns: 20, v: '20 ns', tone: 'hw' },
  { label: 'RAM', ns: 100, v: '100 ns', tone: 'hw' },
  { label: 'đọc tuần tự 1 MB từ RAM', ns: 3e4, v: '~30 µs', tone: 'hw' },
  { label: 'SSD đọc ngẫu nhiên 4 KB', ns: 1e5, v: '~100 µs', tone: 'kernel' },
  { label: 'đọc tuần tự 1 MB từ SSD', ns: 2e5, v: '~200 µs', tone: 'kernel' },
  { label: 'round trip cùng DC', ns: 5e5, v: '~0,5 ms', tone: 'net' },
  { label: 'HDD seek', ns: 1e7, v: '~10 ms', tone: 'kernel' },
  { label: 'đọc tuần tự 1 MB từ HDD', ns: 5e6, v: '~5 ms', tone: 'kernel' },
  { label: 'round trip xuyên lục địa', ns: 1.5e8, v: '~150 ms', tone: 'net' },
];

/* ---------------- Mô phỏng ---------------- */

function build(inputs: Record<string, unknown>) {
  const c = calc(inputs);
  const { sys } = c;
  const r = recorder<S>({ step: 0, lines: [], panel: 'intro', show: [], latHl: [] });
  let n = 0;
  const step = (
    title: string,
    note: ReactNode,
    code: string,
    logs: ReturnType<typeof log.os> | ReturnType<typeof log.os>[],
    panel: Panel,
    lines: [string, string, string][] = [],
    show: string[] = [],
    latHl: number[] = [],
  ) => {
    n++;
    r.step({ title, note, code, log: logs }, (s) => {
      s.step = n;
      s.panel = panel;
      s.latHl = latHl;
      for (const sh of show) if (!s.show.includes(sh)) s.show.push(sh);
      for (const [k, f, v] of lines) s.lines.push({ k, f, v, step: n });
    });
  };
  const dauTxt = fmtN(c.dau);

  step(
    `Đề bài: ${sys.name} cho ${dauTxt} người dùng mỗi ngày`,
    <>
      <p>
        Người phỏng vấn (hoặc sếp) hỏi: "Thiết kế {sys.name.toLowerCase()} cho {dauTxt} DAU". Trước khi vẽ hộp nào, một senior dành 5 phút
        tính nháp: <b>bao nhiêu request mỗi giây, bao nhiêu byte mỗi ngày, bao nhiêu máy</b>. Kết quả quyết định kiến trúc: một PostgreSQL có
        gánh nổi không, có cần CDN không, cache bao lớn.
      </p>
      <p>
        Ba quy tắc: <b>nói to giả định</b> (để người nghe sửa nếu sai), <b>làm tròn mạnh tay</b> (86 400 thành 10<sup>5</sup>, sai 15% không
        đổi kết luận), và <b>kiểm tra tính hợp lý</b> sau mỗi con số. Mục tiêu là đúng bậc độ lớn (10 nghìn hay 1 triệu QPS?), không phải đúng
        tới đơn vị.
      </p>
    </>,
    'estimate.txt:1',
    log.app(`bài toán: ${sys.name}, DAU=${dauTxt}, hệ số đỉnh ×${c.peak}`),
    'intro',
  );
  step(
    'Lũy thừa 2 và 10: đổi đơn vị trong đầu',
    <>
      <p>
        2<sup>10</sup> = 1 024 ≈ 10<sup>3</sup>, nên KB, MB, GB, TB, PB cách nhau đúng 3 chữ số 0. Nhân "triệu người × 1 KB" thành "10
        <sup>6</sup> × 10<sup>3</sup> = 10<sup>9</sup> byte = 1 GB" mà không cần máy tính. Sai số 2,4% mỗi bậc không đáng kể so với sai số của
        giả định.
      </p>
      <p>
        Một ngày có 86 400 giây ≈ <b>10<sup>5</sup></b>. Từ đó: <b>1 triệu việc/ngày ≈ 12/giây</b>, 1 tỉ việc/ngày ≈ 12 nghìn/giây. Thuộc
        hai mốc này là đổi được mọi con số "mỗi ngày" sang QPS trong vài giây.
      </p>
    </>,
    'numbers.txt:14-20',
    log.os('86 400 s/ngày ≈ 10^5 · 1 tháng ≈ 2,6 × 10^6 s'),
    'powers',
  );
  step(
    'Độ trễ nên thuộc: bộ nhớ và đĩa',
    <>
      <p>
        Trục ngang là <b>thang log</b>: mỗi vạch gấp 10 lần. L1 ~1 ns, RAM ~100 ns, SSD đọc ngẫu nhiên ~100 µs (gấp 1 000 lần RAM), HDD seek ~10
        ms (gấp 100 lần SSD). Đọc tuần tự 1 MB từ RAM chỉ vài chục µs.
      </p>
      <p>
        Hệ quả cho thiết kế: dữ liệu đọc nhiều phải nằm trong RAM (cache, buffer pool); một request chạm đĩa ngẫu nhiên 100 lần đã tốn 10 ms
        trên SSD, 1 giây trên HDD. Đó là lý do index và cache quan trọng tới vậy.
      </p>
    </>,
    'numbers.txt:2-10',
    log.os('RAM 100 ns · SSD 100 µs · HDD 10 ms'),
    'latency',
    [],
    [],
    [0, 1, 2, 3, 4, 5, 6, 8, 9],
  );
  step(
    'Độ trễ nên thuộc: mạng',
    <>
      <p>
        Round trip trong cùng data center ~0,5 ms, <b>gấp 5 000 lần</b> đọc RAM. Một API gọi tuần tự 20 service/truy vấn là 10 ms chỉ riêng
        mạng: gộp lô, gọi song song, và tránh N+1 query.
      </p>
      <p>
        Xuyên lục địa ~150 ms (giới hạn vật lý: ánh sáng trong cáp quang đi ~200 km/ms, Hà Nội – Frankfurt ~9 000 km đường chim bay, cáp
        thực tế dài hơn). Không tối ưu code nào thắng được: muốn người dùng ở xa nhanh thì phải đặt dữ liệu gần họ (CDN, nhiều region), và
        một transaction ghi đồng bộ qua hai lục địa tốn ít nhất 150 ms.
      </p>
    </>,
    'numbers.txt:9,12',
    log.net('RTT cùng DC 0,5 ms · xuyên lục địa 150 ms'),
    'latency',
    [],
    [],
    [7, 10],
  );
  step(
    'Nói to giả định',
    <>
      <p>
        Giả định cho {sys.name.toLowerCase()}: mỗi người dùng {sys.wName} <b>{vnNum(sys.w)}</b> lần/ngày và {sys.rName} <b>{vnNum(sys.r)}</b>{' '}
        lần/ngày; mỗi bản ghi lưu <b>{fmtB(sys.wSize)}</b>, mỗi lần đọc trả về <b>{fmtB(sys.rSize)}</b>; giờ cao điểm gấp <b>×{c.peak}</b>{' '}
        trung bình.
      </p>
      <p>
        {c.key === 'photo'
          ? 'Ảnh điện thoại gốc 3–5 MB, nhưng server nén lại và sinh vài cỡ thu nhỏ: tổng ~1 MB mỗi ảnh. Feed tải bản ~200 KB. Đối chiếu: Instagram từng công bố ~100 triệu ảnh/ngày với ~500 triệu DAU, tức ~0,2 ảnh/người/ngày.'
          : c.key === 'chat'
            ? 'Tin nhắn văn bản ~100 byte, cộng metadata (id, người gửi, thời gian, trạng thái) và index thành ~300 B. Mỗi tin giao tới trung bình 1,5 người (đa số 1–1, một ít nhóm).'
            : 'Một link dài ~100–200 ký tự, cộng mã ngắn, chủ sở hữu, thời gian, index: ~500 B. Đọc (bấm link) gấp ~100 lần ghi (tạo link): đặc trưng của shortener.'}
      </p>
      <p className="muted">Người nghe không đồng ý con số nào thì sửa ngay lúc này, rẻ hơn nhiều so với sửa sau khi đã vẽ kiến trúc.</p>
    </>,
    'estimate.txt:5',
    log.app(`giả định: ${sys.w} ${sys.wName}, ${sys.r} ${sys.rName}/người/ngày`),
    'assume',
    [
      ['DAU', 'giả định', dauTxt],
      ['ghi/người/ngày', sys.wName, vnNum(sys.w)],
      ['đọc/người/ngày', sys.rName, vnNum(sys.r)],
      ['cỡ ghi / đọc', 'bản ghi / một lần đọc', `${fmtB(sys.wSize)} / ${fmtB(sys.rSize)}`],
      ['hệ số đỉnh', 'giờ cao điểm', `×${c.peak}`],
    ],
  );
  step(
    'Số request mỗi ngày',
    <>
      <p>
        Ghi: {dauTxt} × {vnNum(sys.w)} = <b>{fmtN(c.wDay)}</b> lần/ngày. Đọc: {dauTxt} × {vnNum(sys.r)} = <b>{fmtN(c.rDay)}</b> lần/ngày.
        Tách đọc và ghi ngay từ đầu, vì hai đường này được thiết kế khác hẳn nhau.
      </p>
    </>,
    'estimate.txt:6-7',
    log.os(`ghi/ngày=${fmtN(c.wDay)} đọc/ngày=${fmtN(c.rDay)}`),
    'assume',
    [
      ['ghi/ngày', `${dauTxt} × ${vnNum(sys.w)}`, fmtN(c.wDay)],
      ['đọc/ngày', `${dauTxt} × ${vnNum(sys.r)}`, fmtN(c.rDay)],
    ],
  );
  step(
    'QPS trung bình: chia cho 10^5',
    <>
      <p>
        {fmtN(c.wDay)} ÷ 10<sup>5</sup> = <b>{fmtN(c.avgW)} ghi/giây</b>; {fmtN(c.rDay)} ÷ 10<sup>5</sup> = <b>{fmtN(c.avgR)} đọc/giây</b>.
        Dùng 10<sup>5</sup> thay 86 400 làm kết quả thấp hơn ~14%, vô hại vì bước sau còn nhân hệ số đỉnh.
      </p>
      <p>
        Thanh bên phải dùng thang log. Hai đường đứt là mốc so sánh: một máy app chịu ~{fmtN(sys.perServer)} request/giây cho loại việc này,
        một PostgreSQL ghi bền vững ~5 nghìn transaction/giây (con số an toàn để lập kế hoạch, không phải benchmark đỉnh).
      </p>
    </>,
    'estimate.txt:8',
    log.os(`QPS TB: ghi ${fmtN(c.avgW)}/s, đọc ${fmtN(c.avgR)}/s`),
    'qps',
    [
      ['QPS ghi TB', `${fmtN(c.wDay)} ÷ 10^5`, `${fmtN(c.avgW)}/s`],
      ['QPS đọc TB', `${fmtN(c.rDay)} ÷ 10^5`, `${fmtN(c.avgR)}/s`],
    ],
    ['avg'],
  );
  step(
    `QPS đỉnh: nhân ×${c.peak}`,
    <>
      <p>
        Lưu lượng không đều: buổi tối, sự kiện, push notification gửi hàng loạt. Thiết kế cho <b>đỉnh</b>, không cho trung bình: ghi{' '}
        <b>{fmtN(c.peakW)}/s</b>, đọc <b>{fmtN(c.peakR)}/s</b>.
      </p>
      <p>
        {c.peak === 5
          ? 'Hệ số ×5 hợp với sản phẩm có cao điểm gắt (giải trí buổi tối, flash sale, một quốc gia một múi giờ). Sự kiện đặc biệt (giao thừa, chung kết) còn có thể ×10 trở lên: lúc đó cần queue và load shedding chứ không chỉ thêm máy.'
          : 'Hệ số ×2 hợp với sản phẩm phủ nhiều múi giờ, tải trải đều. Một quốc gia một múi giờ thường gắt hơn: thử đổi sang ×5 ở Inputs.'}
      </p>
    </>,
    'estimate.txt:9',
    log.warn(`QPS đỉnh: ghi ${fmtN(c.peakW)}/s, đọc ${fmtN(c.peakR)}/s`),
    'qps',
    [
      ['QPS ghi đỉnh', `${fmtN(c.avgW)} × ${c.peak}`, `${fmtN(c.peakW)}/s`],
      ['QPS đọc đỉnh', `${fmtN(c.avgR)} × ${c.peak}`, `${fmtN(c.peakR)}/s`],
    ],
    ['peak'],
  );
  step(
    'Tỉ lệ đọc : ghi',
    <>
      <p>
        {vnNum(sys.r)} ÷ {vnNum(sys.w)} = <b>{fmtN(c.ratio)} : 1</b>.{' '}
        {c.ratio >= 10
          ? 'Hệ thống nặng về đọc: mỗi lần ghi được đọc lại rất nhiều lần, nên cache, read replica và CDN mang lại lợi ích lớn nhất. Đường ghi có thể chậm hơn một chút mà không ai thấy.'
          : 'Đọc và ghi gần ngang nhau: cache không cứu được nhiều, mỗi tin gần như chỉ được đọc một lần ngay sau khi ghi. Phải tối ưu đường ghi (append-only, chia partition) và đẩy dữ liệu qua kết nối giữ sẵn thay vì để client hỏi liên tục.'}
      </p>
    </>,
    'estimate.txt:10',
    log.os(`read:write = ${fmtN(c.ratio)}:1`),
    'qps',
    [['đọc : ghi', `${vnNum(sys.r)} ÷ ${vnNum(sys.w)}`, `${fmtN(c.ratio)} : 1`]],
    ['ratio'],
  );
  step(
    'Lưu trữ mỗi ngày',
    <>
      <p>
        {fmtN(c.wDay)} bản ghi × {fmtB(sys.wSize)} = <b>{fmtB(c.perDay)}/ngày</b>. Chỉ tính dữ liệu chính; index, log, bản sao lưu cộng thêm
        sau.
      </p>
    </>,
    'estimate.txt:11',
    log.os(`lưu/ngày = ${fmtB(c.perDay)}`),
    'storage',
    [['lưu/ngày', `${fmtN(c.wDay)} × ${fmtB(sys.wSize)}`, fmtB(c.perDay)]],
    ['day'],
  );
  step(
    'Lưu trữ sau 5 năm',
    <>
      <p>
        365 × 5 ≈ 1 800 ngày: {fmtB(c.perDay)} × 1 800 = <b>{fmtB(c.y5)}</b>. Ước cho 5 năm vì đó là quãng đời hợp lý của một thiết kế
        trước khi phải làm lại; giả định tăng trưởng người dùng thì nhân thêm (tăng 2 lần mỗi năm thì 5 năm gấp ~30 lần, khác hẳn).
      </p>
    </>,
    'estimate.txt:12',
    log.os(`lưu 5 năm = ${fmtB(c.y5)}`),
    'storage',
    [['lưu 5 năm', `${fmtB(c.perDay)} × 1 800`, fmtB(c.y5)]],
    ['y5'],
  );
  step(
    'Nhân bản ×3',
    <>
      <p>
        Mỗi byte được giữ 3 bản (primary + 2 replica, hoặc replication factor 3 của Cassandra/Kafka): <b>{fmtB(c.raw)}</b> dung lượng thô.
      </p>
      <p>
        {sys.objectStore
          ? 'Với ảnh, dùng object storage (S3, GCS): nhà cung cấp tự lo độ bền bằng erasure coding (~1,3–1,5 lần thay vì 3 lần) và giá đã gồm phần đó. Con số ×3 ở đây là cận trên nếu tự vận hành.'
          : 'Đây là tiền SSD thật: DB thường chỉ nên giữ phần dữ liệu nóng, dữ liệu cũ chuyển sang tầng rẻ hơn.'}
      </p>
    </>,
    'estimate.txt:13',
    log.os(`lưu thô = ${fmtB(c.raw)}`),
    'storage',
    [['lưu thô ×3', `${fmtB(c.y5)} × 3`, fmtB(c.raw)]],
    ['raw'],
  );
  step(
    'Băng thông vào và ra',
    <>
      <p>
        Vào: {fmtN(c.avgW)}/s × {fmtB(sys.wSize)} = <b>{fmtB(c.inB)}/s</b>. Ra: {fmtN(c.avgR)}/s × {fmtB(sys.rSize)} = <b>{fmtB(c.outB)}/s</b>{' '}
        ({vnNum(sig((c.outB * 8) / 1e9))} Gbps), lúc đỉnh {fmtB(c.outPeak)}/s.
      </p>
      <p>
        Mốc: một card mạng 10 Gbps ≈ 1,25 GB/s.{' '}
        {c.outB > 1e9
          ? 'Ra vượt cả card mạng của một máy: không thể phục vụ từ vài server gốc, cần CDN.'
          : 'Băng thông nhỏ so với một card mạng: không phải điểm nghẽn, nhưng vẫn là tiền (egress tính theo GB).'}
      </p>
    </>,
    'estimate.txt:14-15',
    log.net(`ingress ${fmtB(c.inB)}/s · egress ${fmtB(c.outB)}/s`),
    'bw',
    [
      ['vào', `${fmtN(c.avgW)}/s × ${fmtB(sys.wSize)}`, `${fmtB(c.inB)}/s`],
      ['ra', `${fmtN(c.avgR)}/s × ${fmtB(sys.rSize)}`, `${fmtB(c.outB)}/s`],
    ],
    ['bw'],
  );
  step(
    'Cache 20% dữ liệu nóng',
    <>
      <p>
        Quy tắc 80/20: khoảng 20% dữ liệu nhận 80% lượt đọc. Cache 20% khối đọc mỗi ngày: 20% × {fmtN(c.rDay)} × {fmtB(sys.cacheItem)} ={' '}
        <b>{fmtB(c.cache)}</b> ({sys.cacheWhat}). Đây là cận trên: nhiều lượt đọc trùng cùng một mục, nên số mục khác nhau ít hơn.
      </p>
      <p>
        Một node Redis 64 GB dùng được ~50 GB cho dữ liệu (chừa chỗ cho fork khi snapshot, phân mảnh bộ nhớ):{' '}
        {c.cacheNodes > 1 ? <b>cần {c.cacheNodes} node, tức Redis Cluster.</b> : <b>một node là đủ.</b>}
      </p>
    </>,
    'estimate.txt:16',
    log.os(`cache = ${fmtB(c.cache)} → ${c.cacheNodes} node`),
    'cache',
    [['cache', `20% × ${fmtN(c.rDay)} × ${fmtB(sys.cacheItem)}`, fmtB(c.cache)]],
    ['cache'],
  );
  if (c.key === 'photo') {
    step(
      'Đặc thù ảnh: CDN gánh phần nặng',
      <>
        <p>
          File ảnh không đi qua app server: client lấy từ CDN. Với tỉ lệ trúng cache CDN ~95%, origin (object storage) chỉ phải trả{' '}
          <b>{fmtB(c.origin)}/s</b> thay vì {fmtB(c.outB)}/s. App server chỉ trả metadata feed: 1 request cho mỗi trang 10 ảnh.
        </p>
        <p>Upload cũng nên đi thẳng lên object storage bằng presigned URL, app server chỉ ghi metadata.</p>
      </>,
      'estimate.txt:15',
      log.net(`origin egress = 5% × ${fmtB(c.outB)}/s = ${fmtB(c.origin)}/s`),
      'bw',
      [['ra từ origin', `5% × ${fmtB(c.outB)}/s`, `${fmtB(c.origin)}/s`]],
      ['origin'],
    );
  } else if (c.key === 'chat') {
    step(
      'Đặc thù chat: kết nối đồng thời',
      <>
        <p>
          Chat đẩy tin qua WebSocket giữ sẵn, nên giới hạn thường là <b>số kết nối</b>, không phải QPS. Giả định 25% DAU online cùng lúc lúc
          cao điểm: <b>{fmtN(c.conn)}</b> kết nối. Một gateway giữ ~50 nghìn kết nối thoải mái (mỗi kết nối vài chục KB buffer, giới hạn fd và
          RAM): {c.gw - 2} máy + 2 dự phòng = <b>{c.gw} máy</b>.
        </p>
        <p>
          Gateway có trạng thái (biết user nào đang nối vào đâu), nên cần registry "user → gateway" (Redis) để route tin, và khi deploy phải
          rút kết nối từ từ để tránh hàng triệu client reconnect cùng lúc.
        </p>
      </>,
      'estimate.txt:17',
      log.net(`${fmtN(c.conn)} kết nối / 50 nghìn = ${c.gw - 2} gateway + 2`),
      'machines',
      [
        ['kết nối online', `25% × ${dauTxt}`, fmtN(c.conn)],
        ['gateway WS', `⌈${fmtN(c.conn)} ÷ 50 nghìn⌉ + 2`, `${c.gw} máy`],
      ],
      ['gw'],
    );
  } else {
    step(
      'Đặc thù shortener: mã 7 ký tự có đủ?',
      <>
        <p>
          5 năm tạo {fmtN(c.wDay)} × 1 800 = <b>{fmtN(c.links5y)}</b> link. Base62 với 7 ký tự cho 62<sup>7</sup> ≈ 3,5 × 10<sup>12</sup> mã,
          gấp {fmtN(3.5e12 / c.links5y)} lần nhu cầu: <b>7 ký tự là đủ</b>, còn chỗ để mã trông ngẫu nhiên mà ít va chạm.
        </p>
        <p>
          Toàn bộ link còn sống chỉ {fmtB(c.y5)}: vừa RAM của vài máy. Tập nóng thì càng nhỏ. Đây là hệ thống mà cache gần như gánh hết đường
          đọc.
        </p>
      </>,
      'estimate.txt:12',
      log.os(`links 5 năm = ${fmtN(c.links5y)} ≪ 62^7`),
      'cache',
      [
        ['link 5 năm', `${fmtN(c.wDay)} × 1 800`, fmtN(c.links5y)],
        ['base62 7 ký tự', '62^7 ≈ 3,5 × 10^12', 'đủ'],
      ],
      ['links'],
    );
  }
  step(
    'Số máy app: N + 2',
    <>
      <p>
        Request vào app lúc đỉnh ≈ <b>{fmtN(c.apiPeak)}/s</b>
        {c.key === 'photo' ? ' (metadata: đọc ÷ 10 vì một trang feed chứa 10 ảnh, cộng ghi)' : ''}. Một máy chịu ~{fmtN(sys.perServer)}/s ở
        mức CPU ~60% (đo bằng load test, đừng đoán): cần {c.app - 2} máy, cộng <b>2 dự phòng</b> = <b>{c.app} máy</b>.
      </p>
      <p>
        N+2: một máy có thể đang deploy/bảo trì, một máy khác hỏng đúng lúc đó, hệ thống vẫn chịu được đỉnh. Chạy nhiều zone thì tính sao cho
        mất một zone vẫn còn đủ N máy.
      </p>
    </>,
    'estimate.txt:17',
    log.os(`app: ⌈${fmtN(c.apiPeak)} ÷ ${fmtN(sys.perServer)}⌉ + 2 = ${c.app}`),
    'machines',
    [['máy app', `⌈${fmtN(c.apiPeak)} ÷ ${fmtN(sys.perServer)}⌉ + 2`, `${c.app} máy`]],
    ['app', 'gw'],
  );
  step(
    c.peakW > PG_WRITE ? 'DB: một PostgreSQL không đủ' : 'DB: một PostgreSQL là đủ',
    <>
      <p>
        Ghi đỉnh {fmtN(c.peakW)}/s ÷ ~5 nghìn/s một node = <b>{c.db} node ghi</b>.{' '}
        {c.peakW > PG_WRITE ? (
          <>
            Đây là chỗ con số <b>quyết định kiến trúc</b>: không thể chỉ "nâng cấu hình". Phải chia shard (theo{' '}
            {c.key === 'chat' ? 'conversation_id để tin một cuộc trò chuyện nằm chung' : 'user_id'}), hoặc chọn store sinh ra để ghi ngang như
            Cassandra/ScyllaDB, và đặt queue (Kafka) phía trước để hấp thụ đỉnh.
          </>
        ) : (
          <>
            Một primary với 2 replica là đủ, còn dư nhiều lần. Đừng thiết kế sharding cho tải chưa tồn tại: nó làm mọi truy vấn, migration và
            vận hành khó hơn.
          </>
        )}
      </p>
      <p className="muted">
        Mỗi node tính 3 máy (primary + 2 replica): {c.db * 3} máy DB. Đọc thì đã có cache và replica gánh.
      </p>
    </>,
    'estimate.txt:18',
    c.peakW > PG_WRITE ? log.warn(`DB: ${fmtN(c.peakW)} ghi/s → ${c.db} shard`) : log.ok(`DB: ${fmtN(c.peakW)} ghi/s → 1 primary`),
    'machines',
    [['node DB ghi', `⌈${fmtN(c.peakW)} ÷ 5 nghìn⌉`, `${c.db} node`]],
    ['db', 'cachen'],
  );
  step(
    'Chi phí sơ bộ mỗi tháng',
    <>
      <p>
        Giá giả định (cỡ cloud công cộng): máy app ${PRICE.app}/tháng, node cache 64 GB ${PRICE.cache}, máy DB ${PRICE.dbNode}, object
        storage ${PRICE.objTB}/TB-tháng, SSD ${PRICE.ssdTB}/TB-tháng, egress {fmtUsd(sys.egressPrice * 1000)}/TB. Tính ở mức lưu trữ năm thứ
        5: tổng ≈ <b>{fmtUsd(c.total)}/tháng</b>.
      </p>
      <p>
        Nhìn cột lớn nhất: đó là chỗ đáng tối ưu.{' '}
        {c.cost.egress > c.total * 0.4
          ? 'Ở đây là băng thông ra: nén ảnh tốt hơn (WebP/AVIF), cỡ ảnh theo màn hình, hợp đồng CDN.'
          : c.cost.storage > c.total * 0.4
            ? 'Ở đây là lưu trữ: chính sách giữ dữ liệu, nén, tầng lạnh.'
            : 'Ở đây là máy: tối ưu CPU mỗi request, autoscale theo giờ.'}
      </p>
    </>,
    'estimate.txt:19',
    log.app(`chi phí ≈ ${fmtUsd(c.total)}/tháng`),
    'cost',
    [['chi phí/tháng', 'máy + lưu trữ + băng thông', `≈ ${fmtUsd(c.total)}`]],
    ['cost'],
  );
  const perUser = (c.avgW + c.avgR) / c.dau;
  step(
    'Kiểm tra tính hợp lý',
    <>
      <p>
        Đổi về một người: mỗi người dùng tạo trung bình {vnNum(sig(perUser * 86400))} lượt/ngày, tức cứ ~
        {fmtN(1 / perUser / 60)} phút một lượt. Có hợp với cách người ta dùng {sys.name.toLowerCase()} không?{' '}
        {c.key === 'photo'
          ? 'Lướt 100 ảnh/ngày là vài phút lướt feed: hợp lý.'
          : c.key === 'chat'
            ? 'Đối chiếu: WhatsApp công bố ~100 tỉ tin/ngày với ~2 tỉ người dùng, ~50 tin/người: cùng bậc với 40.'
            : 'Bấm 10 link rút gọn/ngày là hơi cao cho người dùng phổ thông, nhưng DAU ở đây là người bấm link, không phải người tạo: chấp nhận được.'}
      </p>
      <p>
        Thêm hai câu hỏi kiểm tra: con số có lớn hơn công ty lớn nhất trong ngành không (nếu có, giả định sai)? Và kết quả có nhạy với giả định
        nào nhất? Ở đây là <b>{c.key === 'photo' ? 'cỡ ảnh phục vụ' : c.key === 'chat' ? 'số tin mỗi người' : 'tỉ lệ đọc/ghi'}</b>: sai gấp đôi
        thì con số kéo theo cũng gấp đôi.
      </p>
    </>,
    'estimate.txt:20',
    log.ok(`sanity: ${vnNum(sig(perUser * 86400))} lượt/người/ngày`),
    'cost',
    [['sanity', 'lượt/người/ngày', vnNum(sig(perUser * 86400))]],
  );
  step(
    'Con số → quyết định kiến trúc',
    <>
      <p>
        Ước lượng chỉ có giá trị khi mỗi con số dẫn tới một quyết định. Danh sách bên phải được suy ra trực tiếp từ các dòng trong sổ nháp, và
        đổi theo Inputs: cùng là {sys.name.toLowerCase()}, 1 triệu DAU và 100 triệu DAU là hai kiến trúc khác hẳn.
      </p>
      <p>
        Khi trình bày, nói theo dạng: "ghi đỉnh {fmtN(c.peakW)}/s, nên…". Người phỏng vấn đánh giá cao việc bạn <i>dùng</i> con số, hơn là
        tính đúng chữ số thứ ba.
      </p>
    </>,
    'estimate.txt:10,15,16,18',
    decisions(c).map((d) => (d.tone === 'danger' ? log.warn(d.text.slice(0, 70)) : log.ok(d.text.slice(0, 70)))),
    'decide',
  );
  step(
    'Tổng kết',
    <>
      <p>
        Quy trình: giả định → request/ngày → QPS trung bình (÷10<sup>5</sup>) → QPS đỉnh → đọc/ghi → lưu trữ ngày, 5 năm, ×3 → băng thông →
        cache → số máy → chi phí → kiểm tra hợp lý → quyết định. Mười phút, một trang giấy.
      </p>
      <p>
        Thử đổi Inputs: <b>hệ thống</b> chat để thấy ghi chiếm ưu thế và kết nối đồng thời mới là giới hạn; <b>DAU</b> 1 triệu với URL
        shortener để thấy "một PostgreSQL + một Redis" là đủ; 100 triệu với hệ số đỉnh ×5 để thấy khi nào bắt buộc phải shard và dùng CDN.
      </p>
    </>,
    'estimate.txt:1-20',
    log.ok('done'),
    'decide',
  );
  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const PX = 582;
const PW = 358;

function LogBars({
  title,
  rows,
  min,
  max,
  ticks,
}: {
  title: string;
  rows: { label: string; value: number; text: string; tone: Tone; ref?: boolean }[];
  min: number;
  max: number;
  ticks: { v: number; t: string }[];
}) {
  const x0 = PX + 10;
  const w = PW - 20;
  const lx = (v: number) => x0 + (Math.log10(Math.max(v, min) / min) / Math.log10(max / min)) * w;
  return (
    <g>
      <Label x={PX} y={62} size={14} weight={600}>
        {title}
      </Label>
      {rows.map((r, i) => {
        const y = 86 + i * 46;
        return (
          <g key={r.label} className={`tone-${r.tone}`}>
            <text x={x0} y={y} fontSize={13}>
              {r.label}
            </text>
            <text x={x0 + w} y={y} fontSize={12} textAnchor="end" className="mono" style={{ fill: 'var(--tone)' }}>
              {r.text}
            </text>
            <rect x={x0} y={y + 6} width={w} height={14} rx={3} style={{ fill: 'transparent', stroke: 'var(--line-2)' }} />
            <rect
              x={x0}
              y={y + 6}
              width={Math.max(2, lx(r.value) - x0)}
              height={14}
              rx={3}
              style={{
                fill: r.ref ? 'transparent' : 'var(--tone-bg)',
                stroke: 'var(--tone)',
                strokeDasharray: r.ref ? '4 3' : undefined,
                strokeWidth: 1.4,
                transition: 'width var(--dur)',
              }}
            />
          </g>
        );
      })}
      {ticks.map((t) => (
        <g key={t.t}>
          <line x1={lx(t.v)} x2={lx(t.v)} y1={496} y2={502} style={{ stroke: 'var(--muted)' }} />
          <text x={lx(t.v)} y={516} fontSize={11} textAnchor="middle" className="mono" style={{ fill: 'var(--muted)' }}>
            {t.t}
          </text>
        </g>
      ))}
      <line x1={x0} x2={x0 + w} y1={496} y2={496} style={{ stroke: 'var(--muted)' }} />
    </g>
  );
}

function Icons({ x, y, n, spare, tone, label }: { x: number; y: number; n: number; spare: number; tone: Tone; label: string }) {
  const cap = 44;
  const drawn = Math.min(n, cap);
  const per = 22;
  return (
    <g className={`tone-${tone}`}>
      <text x={x} y={y} fontSize={13} style={{ fill: 'var(--tone)' }}>
        {label}
      </text>
      {Array.from({ length: drawn }).map((_, i) => {
        const isSpare = i >= drawn - Math.min(spare, drawn);
        return (
          <rect
            key={i}
            x={x + (i % per) * 15}
            y={y + 8 + Math.floor(i / per) * 20}
            width={11}
            height={16}
            rx={2}
            style={{ fill: isSpare ? 'transparent' : 'var(--tone-bg)', stroke: 'var(--tone)', strokeDasharray: isSpare ? '3 2' : undefined }}
          />
        );
      })}
      {n > cap && (
        <text x={x + PW - 24} y={y} fontSize={12} textAnchor="end" className="mono" style={{ fill: 'var(--tone)' }}>
          (vẽ {cap}/{n})
        </text>
      )}
    </g>
  );
}

function RightPanel({ s, c }: { s: S; c: Calc }) {
  const has = (k: string) => s.show.includes(k);
  if (s.panel === 'intro') {
    const steps = ['Giả định', 'Request/ngày', 'QPS TB, QPS đỉnh', 'Đọc : ghi', 'Lưu trữ 5 năm ×3', 'Băng thông', 'Cache', 'Số máy', 'Chi phí', 'Kiểm tra hợp lý → quyết định'];
    return (
      <Html x={PX} y={44} w={PW} h={330}>
        <div className="minitable tone-dns" style={{ padding: '8px 12px' }}>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>Quy trình 10 phút</div>
          <ol style={{ margin: 0, paddingLeft: 22 }}>
            {steps.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ol>
        </div>
      </Html>
    );
  }
  if (s.panel === 'assume') {
    return (
      <Html x={PX} y={44} w={PW} h={300}>
        <MiniTable
          title={`Giả định: ${c.sys.name}`}
          tone="app"
          head={['đại lượng', 'giá trị']}
          rows={[
            ['DAU', fmtN(c.dau)],
            [`${c.sys.wName}/người/ngày`, vnNum(c.sys.w)],
            [`${c.sys.rName}/người/ngày`, vnNum(c.sys.r)],
            ['cỡ bản ghi', fmtB(c.sys.wSize)],
            ['cỡ một lần đọc', fmtB(c.sys.rSize)],
            ['hệ số đỉnh', `×${c.peak}`],
          ]}
        />
      </Html>
    );
  }
  if (s.panel === 'qps') {
    const rows = [
      { label: 'ghi trung bình', value: c.avgW, text: `${fmtN(c.avgW)}/s`, tone: 'kernel' as Tone },
      { label: 'đọc trung bình', value: c.avgR, text: `${fmtN(c.avgR)}/s`, tone: 'app' as Tone },
      ...(has('peak')
        ? [
            { label: 'ghi đỉnh', value: c.peakW, text: `${fmtN(c.peakW)}/s`, tone: (c.peakW > PG_WRITE ? 'danger' : 'kernel') as Tone },
            { label: 'đọc đỉnh', value: c.peakR, text: `${fmtN(c.peakR)}/s`, tone: 'app' as Tone },
          ]
        : []),
      { label: '1 máy app chịu', value: c.sys.perServer, text: `~${fmtN(c.sys.perServer)}/s`, tone: 'muted' as Tone, ref: true },
      { label: '1 PostgreSQL ghi', value: PG_WRITE, text: '~5 nghìn/s', tone: 'muted' as Tone, ref: true },
    ];
    return (
      <LogBars
        title={has('ratio') ? `QPS (thang log) · đọc : ghi = ${fmtN(c.ratio)} : 1` : 'QPS (thang log)'}
        rows={rows}
        min={1}
        max={1e7}
        ticks={[1, 10, 100, 1e3, 1e4, 1e5, 1e6, 1e7].map((v) => ({ v, t: v >= 1e6 ? `${v / 1e6}M` : v >= 1e3 ? `${v / 1e3}k` : String(v) }))}
      />
    );
  }
  if (s.panel === 'storage') {
    const rows = [
      { label: 'mỗi ngày', value: c.perDay, text: fmtB(c.perDay), tone: 'app' as Tone },
      ...(has('y5') ? [{ label: 'sau 5 năm', value: c.y5, text: fmtB(c.y5), tone: 'kernel' as Tone }] : []),
      ...(has('raw') ? [{ label: 'thô ×3 nhân bản', value: c.raw, text: fmtB(c.raw), tone: (c.raw > 100e12 ? 'danger' : 'kernel') as Tone }] : []),
      { label: '1 ổ NVMe', value: 8e12, text: '8 TB', tone: 'muted' as Tone, ref: true },
      { label: '1 PB', value: 1e15, text: '1 PB', tone: 'muted' as Tone, ref: true },
    ];
    return (
      <LogBars
        title="Lưu trữ (thang log)"
        rows={rows}
        min={1e8}
        max={1e17}
        ticks={[
          { v: 1e9, t: 'GB' },
          { v: 1e11, t: '100GB' },
          { v: 1e12, t: 'TB' },
          { v: 1e14, t: '100TB' },
          { v: 1e15, t: 'PB' },
          { v: 1e17, t: '100PB' },
        ]}
      />
    );
  }
  if (s.panel === 'bw') {
    const rows = [
      { label: 'vào (ingress)', value: c.inB, text: `${fmtB(c.inB)}/s`, tone: 'kernel' as Tone },
      { label: 'ra (egress) TB', value: c.outB, text: `${fmtB(c.outB)}/s`, tone: (c.outB > 1.25e9 ? 'danger' : 'app') as Tone },
      { label: 'ra lúc đỉnh', value: c.outPeak, text: `${fmtB(c.outPeak)}/s`, tone: (c.outPeak > 1.25e9 ? 'danger' : 'app') as Tone },
      ...(has('origin') ? [{ label: 'ra từ origin (sau CDN)', value: c.origin, text: `${fmtB(c.origin)}/s`, tone: 'ok' as Tone }] : []),
      { label: 'card mạng 10 Gbps', value: 1.25e9, text: '1,25 GB/s', tone: 'muted' as Tone, ref: true },
    ];
    return (
      <LogBars
        title="Băng thông (byte/giây, thang log)"
        rows={rows}
        min={1e3}
        max={1e11}
        ticks={[
          { v: 1e3, t: 'KB/s' },
          { v: 1e5, t: '100KB' },
          { v: 1e6, t: 'MB/s' },
          { v: 1e8, t: '100MB' },
          { v: 1e9, t: 'GB/s' },
          { v: 1e11, t: '100GB' },
        ]}
      />
    );
  }
  if (s.panel === 'cache') {
    const rows = [
      { label: 'cache 20% khối đọc/ngày', value: c.cache, text: fmtB(c.cache), tone: (c.cache > CACHE_NODE ? 'danger' : 'net') as Tone },
      ...(has('links') ? [{ label: 'toàn bộ link 5 năm', value: c.y5, text: fmtB(c.y5), tone: 'kernel' as Tone }] : []),
      { label: '1 node Redis (dùng ~50 GB)', value: CACHE_NODE, text: '50 GB', tone: 'muted' as Tone, ref: true },
      { label: 'RAM một máy lớn', value: 512e9, text: '512 GB', tone: 'muted' as Tone, ref: true },
    ];
    return (
      <LogBars
        title={`Cache: ${c.cacheNodes} node Redis`}
        rows={rows}
        min={1e8}
        max={1e14}
        ticks={[
          { v: 1e8, t: '100MB' },
          { v: 1e9, t: 'GB' },
          { v: 1e10, t: '10GB' },
          { v: 1e11, t: '100GB' },
          { v: 1e12, t: 'TB' },
          { v: 1e14, t: '100TB' },
        ]}
      />
    );
  }
  if (s.panel === 'machines') {
    let y = 86;
    const groups: ReactNode[] = [];
    const add = (key: string, n: number, spare: number, tone: Tone, label: string) => {
      const rowsN = Math.ceil(Math.min(n, 44) / 22);
      groups.push(<Icons key={key} x={PX + 10} y={y} n={n} spare={spare} tone={tone} label={label} />);
      y += 28 + rowsN * 20;
    };
    if (has('gw') && c.gw) add('gw', c.gw, 2, 'dns', `gateway WebSocket: ${c.gw} máy`);
    if (has('app')) add('app', c.app, 2, 'app', `app server: ${c.app} máy (viền đứt = dự phòng)`);
    if (has('db')) add('db', c.db * 3, 0, c.db > 1 ? 'danger' : 'kernel', `DB: ${c.db} node ghi × 3 = ${c.db * 3} máy`);
    if (has('cachen')) add('cache', c.cacheNodes, 0, 'net', `Redis: ${c.cacheNodes} node`);
    return (
      <g>
        <Label x={PX} y={62} size={14} weight={600}>
          Số máy lúc đỉnh
        </Label>
        {groups}
      </g>
    );
  }
  if (s.panel === 'cost') {
    const items: [string, number][] = [
      ['máy (app, gateway)', c.cost.servers],
      ['cache', c.cost.cache],
      ['DB', c.cost.db],
      [c.sys.objectStore ? 'object storage' : 'lưu trữ SSD ×3', c.cost.storage],
      ['băng thông ra', c.cost.egress],
    ];
    const max = Math.max(...items.map((i) => i[1]));
    return (
      <g>
        <Label x={PX} y={62} size={14} weight={600}>
          {`Chi phí/tháng ≈ ${fmtUsd(c.total)} (năm thứ 5)`}
        </Label>
        {items.map(([k, v], i) => {
          const y = 90 + i * 48;
          const tone: Tone = v === max ? 'danger' : 'app';
          return (
            <g key={k} className={`tone-${tone}`}>
              <text x={PX + 10} y={y} fontSize={13}>
                {k}
              </text>
              <text x={PX + PW - 10} y={y} fontSize={12} textAnchor="end" className="mono" style={{ fill: 'var(--tone)' }}>
                {fmtUsd(v)}
              </text>
              <rect
                x={PX + 10}
                y={y + 6}
                width={Math.max(2, ((PW - 20) * v) / max)}
                height={14}
                rx={3}
                style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', transition: 'width var(--dur)' }}
              />
            </g>
          );
        })}
      </g>
    );
  }
  if (s.panel === 'decide') {
    return (
      <Html x={PX} y={44} w={PW} h={480}>
        <div className="minitable tone-dns" style={{ padding: '6px 10px', fontSize: 13.5, lineHeight: 1.35 }}>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>Quyết định kiến trúc</div>
          {decisions(c).map((d, i) => (
            <div key={i} style={{ borderLeft: `3px solid var(--c-${d.tone})`, paddingLeft: 7, margin: '5px 0' }}>
              {d.text}
            </div>
          ))}
        </div>
      </Html>
    );
  }
  return null;
}

function Sheet({ s }: { s: S }) {
  if (s.panel === 'powers') {
    return (
      <Html x={20} y={44} w={920} h={480}>
        <MiniTable
          title="Lũy thừa 2 ≈ lũy thừa 10"
          tone="dns"
          head={['lũy thừa 2', 'xấp xỉ', 'đơn vị', 'đọc là', 'ví dụ']}
          rows={[
            ['2^10 = 1 024', '10^3', 'KB', 'nghìn', 'một bản ghi JSON nhỏ ~1 KB'],
            ['2^20', '10^6', 'MB', 'triệu', 'một ảnh nén ~200 KB–1 MB'],
            ['2^30', '10^9', 'GB', 'tỉ', 'RAM một container 1–4 GB'],
            ['2^40', '10^12', 'TB', 'nghìn tỉ', 'một ổ NVMe 4–8 TB'],
            ['2^50', '10^15', 'PB', 'triệu tỉ', 'kho ảnh của mạng xã hội lớn'],
          ]}
        />
        <div className="minitable tone-app" style={{ marginTop: 12, padding: '8px 12px' }}>
          <div>
            1 ngày = 86 400 s ≈ <b>10^5 s</b> · 1 tháng ≈ 2,6 × 10^6 s · 1 năm ≈ 3 × 10^7 s · 5 năm ≈ 1 800 ngày
          </div>
          <div>
            1 triệu việc/ngày ≈ <b>12/s</b> · 1 tỉ việc/ngày ≈ <b>12 nghìn/s</b> · 1 Gbps = 125 MB/s
          </div>
        </div>
      </Html>
    );
  }
  // latency
  const x0 = 260;
  const w = 600;
  const lx = (ns: number) => x0 + (Math.log10(ns) / 9) * w;
  return (
    <g>
      <Label x={20} y={60} size={14} weight={600}>
        Độ trễ (thang log: mỗi vạch gấp 10 lần)
      </Label>
      {LAT.map((l, i) => {
        const y = 92 + i * 36;
        const on = s.latHl.includes(i);
        return (
          <g key={l.label} className={`tone-${l.tone}`} opacity={on ? 1 : 0.35}>
            <text x={20} y={y + 4} fontSize={14}>
              {l.label}
            </text>
            <rect
              x={x0}
              y={y - 8}
              width={Math.max(3, lx(l.ns) - x0)}
              height={16}
              rx={3}
              style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: on ? 1.6 : 1 }}
            />
            <text x={lx(l.ns) + 8} y={y + 4} fontSize={12} className="mono" style={{ fill: 'var(--tone)' }}>
              {l.v}
            </text>
          </g>
        );
      })}
      {['1 ns', '10 ns', '100 ns', '1 µs', '10 µs', '100 µs', '1 ms', '10 ms', '100 ms', '1 s'].map((t, i) => (
        <g key={t}>
          <line x1={x0 + (i / 9) * w} x2={x0 + (i / 9) * w} y1={496} y2={502} style={{ stroke: 'var(--muted)' }} />
          <text x={x0 + (i / 9) * w} y={518} fontSize={11} textAnchor="middle" className="mono" style={{ fill: 'var(--muted)' }}>
            {t}
          </text>
        </g>
      ))}
      <line x1={x0} x2={x0 + w} y1={496} y2={496} style={{ stroke: 'var(--muted)' }} />
    </g>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const c = calc(inputs);
  const sheet = s.panel === 'powers' || s.panel === 'latency';
  const MAXL = 14;
  const lines = s.lines.slice(-MAXL);
  return (
    <Stage label="Sổ tính nháp ước lượng dung lượng">
      <Label x={20} y={28} size={17} weight={700}>
        {`Sổ tính nháp: ${c.sys.name} · ${fmtN(c.dau)} DAU · đỉnh ×${c.peak}`}
      </Label>
      {sheet ? (
        <Sheet s={s} />
      ) : (
        <>
          <g className="tone-muted">
            <rect x={20} y={44} width={544} height={482} rx={8} style={{ fill: 'var(--panel-2)', stroke: 'var(--line-2)' }} />
            <line x1={164} x2={164} y1={48} y2={522} style={{ stroke: 'var(--c-danger)', opacity: 0.35 }} />
            {Array.from({ length: MAXL }).map((_, i) => (
              <line key={i} x1={24} x2={560} y1={86 + i * 31} y2={86 + i * 31} style={{ stroke: 'var(--line-2)', opacity: 0.6 }} />
            ))}
          </g>
          <text x={34} y={68} fontSize={12} style={{ fill: 'var(--muted)' }}>
            đại lượng
          </text>
          <text x={174} y={68} fontSize={12} style={{ fill: 'var(--muted)' }}>
            phép tính
          </text>
          <text x={550} y={68} fontSize={12} textAnchor="end" style={{ fill: 'var(--muted)' }}>
            kết quả
          </text>
          {lines.length === 0 && (
            <text x={292} y={140} fontSize={14} textAnchor="middle" style={{ fill: 'var(--muted)' }}>
              (sổ còn trống: bắt đầu từ giả định)
            </text>
          )}
          {lines.map((l, i) => {
            const y = 106 + i * 31;
            const cur = l.step === s.step;
            return (
              <g key={`${l.step}-${l.k}`} className={`tone-${cur ? 'app' : 'muted'}`}>
                {cur && <rect x={24} y={y - 17} width={536} height={26} rx={4} style={{ fill: 'var(--tone-bg)' }} />}
                <text x={34} y={y} fontSize={14} style={{ fill: cur ? 'var(--tone)' : 'var(--text)' }}>
                  {l.k}
                </text>
                <text x={174} y={y} fontSize={12} className="mono" style={{ fill: 'var(--muted)' }}>
                  {l.f}
                </text>
                <text x={550} y={y} fontSize={14} fontWeight={700} textAnchor="end" style={{ fill: cur ? 'var(--tone)' : 'var(--text)' }}>
                  {l.v}
                </text>
              </g>
            );
          })}
          <RightPanel s={s} c={c} />
        </>
      )}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần ước lượng?</h2>
      <p>
        Kiến trúc cho 1 nghìn request/giây và cho 1 triệu request/giây khác nhau về chất, không chỉ về số máy. Không ước lượng thì hoặc bạn
        thiết kế thừa (sharding, Kafka, microservice cho một hệ thống một PostgreSQL gánh dư), hoặc thiếu (một DB duy nhất cho tải ghi gấp
        mười lần sức nó). Năm phút tính nháp đầu buổi system design là thứ phân biệt người "vẽ hộp theo thói quen" với người thiết kế theo
        số liệu.
      </p>

      <h2>Cách làm</h2>
      <ol>
        <li>
          <b>Nói giả định</b>: DAU, mỗi người làm gì bao nhiêu lần, mỗi thứ nặng bao nhiêu, cao điểm gấp mấy lần.
        </li>
        <li>
          <b>Đổi sang mỗi giây</b>: chia 10<sup>5</sup>, nhân hệ số đỉnh. Tách đọc và ghi.
        </li>
        <li>
          <b>Lưu trữ</b>: ghi/ngày × cỡ × 1 800 ngày × 3 bản.
        </li>
        <li>
          <b>Băng thông, cache, số máy, chi phí</b>, mỗi thứ một dòng.
        </li>
        <li>
          <b>Kiểm tra hợp lý</b> rồi <b>rút ra quyết định</b>.
        </li>
      </ol>

      <h2>Ví dụ: ba hệ thống, cùng 10 triệu DAU, đỉnh ×2</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Ảnh</th>
            <th>Chat</th>
            <th>URL shortener</th>
          </tr>
        </thead>
        <tbody>
          {(
            [
              ['QPS ghi đỉnh', (c: Calc) => `${fmtN(c.peakW)}/s`],
              ['QPS đọc đỉnh', (c: Calc) => `${fmtN(c.peakR)}/s`],
              ['đọc : ghi', (c: Calc) => `${fmtN(c.ratio)} : 1`],
              ['lưu 5 năm', (c: Calc) => fmtB(c.y5)],
              ['băng thông ra', (c: Calc) => `${fmtB(c.outB)}/s`],
              ['cache', (c: Calc) => fmtB(c.cache)],
              ['máy app', (c: Calc) => `${c.app + c.gw}`],
              ['giới hạn chính', (c: Calc) => (c.key === 'photo' ? 'băng thông, lưu trữ' : c.key === 'chat' ? 'ghi, kết nối' : 'không có: 1 DB + cache')],
            ] as [string, (c: Calc) => string][]
          ).map(([label, f]) => (
            <tr key={label}>
              <td>{label}</td>
              {(['photo', 'chat', 'url'] as SysKey[]).map((k) => (
                <td key={k}>{f(calc({ system: k, dau: '10m', peak: 2 }))}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>

      <h2>Con số nên thuộc</h2>
      <table>
        <thead>
          <tr>
            <th>Việc</th>
            <th>Độ trễ</th>
          </tr>
        </thead>
        <tbody>
          {LAT.map((l) => (
            <tr key={l.label}>
              <td>{l.label}</td>
              <td>{l.v}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        Mốc năng lực (để lập kế hoạch, luôn kiểm lại bằng load test): một PostgreSQL ghi bền vững vài nghìn tới vài chục nghìn transaction/giây
        tuỳ phần cứng và cỡ transaction; một node Redis ~100 nghìn lệnh/giây; một server app stateless vài nghìn request/giây cho API đơn
        giản; một gateway WebSocket vài chục nghìn tới vài trăm nghìn kết nối; card mạng 10 Gbps ≈ 1,25 GB/s.
      </p>

      <h2>Lỗi hay gặp & hiểu nhầm</h2>
      <ul>
        <li>
          <b>Thiết kế theo trung bình</b>: hệ thống sập vào giờ cao điểm, không phải lúc trung bình.
        </li>
        <li>
          <b>Tính quá chi tiết</b>: 86 400 hay 10<sup>5</sup> không đổi kết luận; mất thời gian tính chữ số thứ ba là mất thời gian thiết kế.
        </li>
        <li>
          <b>Giả định im lặng</b>: người nghe không biết bạn coi "1 ảnh = 1 MB" thì không thể sửa khi họ biết ảnh thật 5 MB.
        </li>
        <li>
          <b>Tính xong không dùng</b>: con số phải dẫn tới quyết định (shard, CDN, cụm cache), nếu không thì phần ước lượng vô nghĩa.
        </li>
        <li>
          <b>Quên nhân bản, index, tăng trưởng</b>: dung lượng thật thường gấp 3–5 lần "dữ liệu thô × số bản ghi".
        </li>
        <li>
          <b>Nhầm bit và byte</b>: nhà mạng bán Gbps (bit), dashboard hiện MB/s (byte): chênh 8 lần.
        </li>
        <li>
          <b>Đoán năng lực một máy</b> thay vì đo: con số "1 máy chịu X QPS" phải đến từ load test của chính service đó.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <p>
        Lấy số thật thay vì giả định: <code>pg_stat_database</code> (xact_commit theo thời gian), <code>pg_stat_statements</code> (truy vấn
        nào chiếm thời gian), <code>pg_total_relation_size()</code> theo ngày để ra tốc độ tăng; Prometheus{' '}
        <code>sum(rate(http_requests_total[5m]))</code> và <code>max_over_time</code> để có hệ số đỉnh thật; <code>redis-cli INFO memory</code>{' '}
        cho cỡ cache; <code>k6</code> hoặc <code>wrk</code> để đo một máy chịu bao nhiêu. Xem thêm{' '}
        <a href="#/lesson/load-testing">Load testing</a>, <a href="#/lesson/sharding">Sharding</a>,{' '}
        <a href="#/lesson/url-shortener">URL shortener</a>, <a href="#/lesson/news-feed">News feed</a>,{' '}
        <a href="#/lesson/chat-realtime">Chat realtime</a>, <a href="#/lesson/file-storage">Lưu trữ file</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'capacity-estimation',
  section: 'design',
  order: 769,
  level: 'Senior',
  title: 'Ước lượng dung lượng: back-of-the-envelope',
  short: 'Ước lượng tải',
  summary:
    'Trước khi vẽ kiến trúc: từ DAU ra QPS trung bình và đỉnh, dung lượng lưu trữ 5 năm, băng thông, số máy và bộ nhớ cache; các con số độ trễ mọi kỹ sư nên thuộc.',
  code: [
    { name: 'estimate.txt', lang: 'text', source: ESTIMATE, caption: 'Các phép tính, mỗi dòng một bước' },
    { name: 'numbers.txt', lang: 'text', source: NUMBERS, caption: 'Con số độ trễ và lũy thừa 2/10 nên thuộc' },
  ],
  inputs: [
    {
      key: 'system',
      label: 'Hệ thống',
      type: 'select',
      options: [
        { value: 'photo', label: 'App chia sẻ ảnh' },
        { value: 'chat', label: 'Ứng dụng chat' },
        { value: 'url', label: 'URL shortener' },
      ],
    },
    {
      key: 'dau',
      label: 'Người dùng hoạt động mỗi ngày (DAU)',
      type: 'select',
      options: [
        { value: '1m', label: '1 triệu' },
        { value: '10m', label: '10 triệu' },
        { value: '100m', label: '100 triệu' },
      ],
    },
    {
      key: 'peak',
      label: 'Hệ số đỉnh',
      type: 'select',
      options: [
        { value: '2', label: '×2 (tải trải đều)' },
        { value: '5', label: '×5 (cao điểm gắt)' },
      ],
    },
  ],
  defaults: { system: 'photo', dau: '10m', peak: '2' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Đọc / dòng đang tính' },
    { tone: 'kernel', label: 'Ghi / lưu trữ' },
    { tone: 'net', label: 'Mạng, cache' },
    { tone: 'danger', label: 'Vượt sức một máy' },
    { tone: 'muted', label: 'Mốc so sánh' },
  ],
};

export default lesson;
