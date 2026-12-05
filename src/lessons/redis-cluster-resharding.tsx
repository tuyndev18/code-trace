import type { ReactNode } from 'react';
import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Scenario = 'normal' | 'bigkey' | 'noask';

interface NodeDef {
  id: string;
  ip: string;
  nid: string;
  tone: Tone;
}
const NODES: NodeDef[] = [
  { id: 'A', ip: '10.0.0.1', nid: 'a1f3c2d4', tone: 'app' },
  { id: 'B', ip: '10.0.0.2', nid: 'b7e90a11', tone: 'net' },
  { id: 'C', ip: '10.0.0.3', nid: 'c40d5e2f', tone: 'dns' },
  { id: 'D', ip: '10.0.0.4', nid: 'd29c7b03', tone: 'kernel' },
];
const B_ID = `${NODES[1].nid}...`;
const D_ID = `${NODES[3].nid}...`;
const SLOT = 5543;
const MOVE = 1366; // slot 5461–6826 chuyển từ B sang D
const KEYS_IN_SLOT = 348;
const ADDR_B = '10.0.0.2:6379';
const ADDR_D = '10.0.0.4:6379';
/** Các key thật sự rơi vào slot 5543 (CRC16 mod 16384). */
const K_MOVED = 'cart:3715';
const K_STAY = 'cart:23288';
const K_NEW = 'cart:42655';
const BATCH1 = ['cart:3715', 'cart:6067', 'cart:15539', 'cart:23288', 'cart:47127'];

interface NodeS {
  st: string;
  tone: Tone;
  on: boolean;
  mem: string;
  memTone: Tone;
}
interface Hop {
  to: number;
  tone: Tone;
  dashed?: boolean;
}
interface TermLine {
  t: string;
  k?: 'cmd' | 'err' | 'ok' | 'dim';
}
interface Tbl {
  title: string;
  head: string[];
  rows: string[][];
  hl: number[];
  tone: Tone;
}
interface S {
  joined: boolean;
  /** Số slot (tính từ 5461) đã thuộc D. */
  moved: number;
  /** Trạng thái slot 5543: '' | 'mig' (MIGRATING/IMPORTING) | 'done'. */
  mig: '' | 'mig' | 'done';
  keysDone: number;
  client: string;
  cache: [string, Tone];
  lines: [string, Tone][];
  nodes: NodeS[];
  hops: Hop[];
  term: TermLine[];
  tbl: Tbl;
  hl: string[];
}

/* ---------------- Code ---------------- */

const RUNBOOK = `# 0. Trước khi reshard: tìm big key (nên chạy trên replica)
redis-cli -h 10.0.0.2 --bigkeys -i 0.01
redis-cli -h 10.0.0.2 MEMORY USAGE user:index SAMPLES 0
# 1. Thêm master mới (trống) vào cluster
redis-cli --cluster add-node 10.0.0.4:6379 10.0.0.1:6379
# 2. Chuyển 1366 slot từ B sang D
redis-cli --cluster reshard 10.0.0.1:6379 \\
  --cluster-from ${B_ID} --cluster-to ${D_ID} \\
  --cluster-slots 1366 --cluster-yes --cluster-pipeline 10
# --- redis-cli làm gì cho TỪNG slot ---
# 2a. Đích nhận trước, nguồn chuyển sau
redis-cli -h 10.0.0.4 CLUSTER SETSLOT 5543 IMPORTING ${B_ID}
redis-cli -h 10.0.0.2 CLUSTER SETSLOT 5543 MIGRATING ${D_ID}
# 2b. Lặp: lấy 10 key, MIGRATE nguyên lô, tới khi slot rỗng
redis-cli -h 10.0.0.2 CLUSTER GETKEYSINSLOT 5543 10
redis-cli -h 10.0.0.2 MIGRATE 10.0.0.4 6379 "" 0 60000 KEYS cart:3715 cart:6067 ...
# 2c. Chốt chủ mới: đích, nguồn, rồi mọi master khác
redis-cli -h 10.0.0.4 CLUSTER SETSLOT 5543 NODE ${D_ID}
redis-cli -h 10.0.0.2 CLUSTER SETSLOT 5543 NODE ${D_ID}
# 3. Kiểm tra, cân bằng nốt
redis-cli --cluster check 10.0.0.1:6379
redis-cli --cluster rebalance 10.0.0.1:6379
# 4. Bị dừng giữa chừng: slot kẹt MIGRATING/IMPORTING
redis-cli --cluster fix 10.0.0.1:6379
redis-cli -h 10.0.0.2 SLOWLOG GET 1
`;

const FLOW = `# Slot 5543 đang MIGRATING (B → D). Client gửi GET tới B
> GET cart:3715                  → B
< -ASK 5543 10.0.0.4:6379        (key đã sang D)
> ASKING                         → D   (cờ chỉ dùng cho lệnh kế tiếp)
< +OK
> GET cart:3715                  → D
< "{\\"items\\":[...]}"
# Bảng slot của client KHÔNG đổi: lệnh sau vẫn gửi B trước

# Key chưa chuyển: B trả lời như thường
> GET cart:23288                 → B
< "{\\"items\\":[...]}"

# Key chưa tồn tại (ghi mới): B không có → ASK, key được tạo ở D
> SET cart:42655 ...             → B
< -ASK 5543 10.0.0.4:6379

# Nhiều key, một phần đã chuyển
> MGET cart:3715 cart:23288      → B
< -TRYAGAIN Multiple keys request during rehashing of slot

# Gửi thẳng D mà không ASKING: D chưa là chủ slot
> GET cart:3715                  → D
< -MOVED 5543 10.0.0.2:6379

# Sau CLUSTER SETSLOT 5543 NODE <D>
> GET cart:23288                 → B
< -MOVED 5543 10.0.0.4:6379      (client cập nhật bảng slot)
`;

const ln = (src: string, s: string) => src.split('\n').findIndex((l) => l.includes(s)) + 1;
const R = (a: string, b?: string) => `reshard.sh:${ln(RUNBOOK, a)}${b ? `-${ln(RUNBOOK, b)}` : ''}`;
const F = (a: string, b?: string) => `ask-flow.txt:${ln(FLOW, a)}${b ? `-${ln(FLOW, b)}` : ''}`;

/* ---------------- Mô phỏng ---------------- */

const TERM_MAX = 11;

function getScenario(v: unknown): Scenario {
  return (['normal', 'bigkey', 'noask'] as const).find((x) => x === v) ?? 'normal';
}

const MEM0: [string, Tone][] = [
  ['11,8 / 14 GB', 'kernel'],
  ['11,9 / 14 GB', 'kernel'],
  ['11,8 / 14 GB', 'kernel'],
  ['—', 'muted'],
];

function build(inputs: Record<string, unknown>) {
  const sc = getScenario(inputs.scenario);
  const r = recorder<S>({
    joined: false,
    moved: 0,
    mig: '',
    keysDone: 0,
    client: sc === 'noask' ? 'app: client cũ (không hiểu ASK)' : 'app: client cluster',
    cache: ['slot 5543 → B', 'net'],
    lines: [],
    nodes: NODES.map((_, i) => ({ st: i === 3 ? 'chưa có' : 'sẵn sàng', tone: (i === 3 ? 'muted' : 'ok') as Tone, on: false, mem: MEM0[i][0], memTone: MEM0[i][1] })),
    hops: [],
    term: [],
    tbl: { title: '', head: [], rows: [], hl: [], tone: 'muted' },
    hl: [],
  });
  const s = r.state;
  const term = (cmd: string, out: (string | TermLine)[]) => {
    s.term = [...s.term, { t: cmd, k: 'cmd' as const }, ...out.map((o) => (typeof o === 'string' ? { t: o } : o))].slice(-TERM_MAX);
  };
  const tbl = (title: string, head: string[], rows: string[][], hl: number[] = [], tone: Tone = 'muted') => {
    s.tbl = { title, head, rows, hl, tone };
  };
  const quiet = () => {
    s.nodes = s.nodes.map((n) => ({ ...n, on: false, st: n.st, tone: n.tone }));
    s.hops = [];
  };
  const node = (i: number, st: string, tone: Tone) => {
    s.nodes[i] = { ...s.nodes[i], st, tone, on: true };
  };
  const idle = (i: number, st: string, tone: Tone = 'ok') => {
    s.nodes[i] = { ...s.nodes[i], st, tone, on: false };
  };

  /* ---------- Phần chung ---------- */
  r.step(
    {
      title: '3 master đã dùng 84% bộ nhớ',
      note: (
        <>
          <p>
            Cluster ở bài <a href="#/lesson/redis-cluster-slots">hash slot</a>: 3 master, mỗi node khoảng 1,9 triệu key, <code>used_memory</code> 11,8
            GB trên <code>maxmemory</code> 14 GB. Thêm 15% dữ liệu nữa là bắt đầu evict hoặc báo OOM khi ghi.
          </p>
          <p>
            Cần master thứ 4 và chuyển khoảng 1/4 số slot sang nó, <b>trong lúc app vẫn đọc ghi 30.000 lệnh/giây</b>. Không có cửa sổ bảo trì.
          </p>
        </>
      ),
      log: log.warn('used_memory 11.8G / maxmemory 14G (84%) trên cả 3 master'),
    },
    () => {
      s.hl = ['nodes'];
      tbl('Trước khi mở rộng', ['node', 'slot', 'bộ nhớ'], [
        ['A 10.0.0.1', '5461', '84%'],
        ['B 10.0.0.2', '5462', '85%'],
        ['C 10.0.0.3', '5461', '84%'],
      ], [1], 'kernel');
    },
  );

  r.step(
    {
      title: 'add-node: D vào cluster với 0 slot',
      note: (
        <>
          <p>
            <code>redis-cli --cluster add-node</code> gửi <code>CLUSTER MEET</code> để D bắt tay các node khác qua cổng bus (16379). D đã là thành viên
            nhưng <b>chưa giữ slot nào</b>, nên chưa nhận lệnh đọc ghi nào: client gửi tới D sẽ bị MOVED đi chỗ khác.
          </p>
        </>
      ),
      code: R('--cluster add-node'),
      log: log.os('CLUSTER MEET 10.0.0.4:6379 · D: 0 slot'),
    },
    () => {
      s.joined = true;
      idle(3, 'master · 0 slot', 'muted');
      s.nodes[3].mem = '0,1 / 14 GB';
      s.nodes[3].memTone = 'ok';
      term('$ redis-cli --cluster add-node 10.0.0.4:6379 10.0.0.1:6379', [
        '>>> Adding node 10.0.0.4:6379 to cluster 10.0.0.1:6379',
        '>>> Send CLUSTER MEET to node 10.0.0.4:6379 to make it join the cluster.',
        { t: '[OK] New node added correctly.', k: 'ok' },
      ]);
      s.hl = ['nodes'];
    },
  );

  r.step(
    {
      title: 'reshard 1366 slot từ B sang D, từng slot một',
      note: (
        <>
          <p>
            <code>redis-cli --cluster reshard</code> lấy 1366 slot đầu tiên của B (5461–6826) và chuyển <b>lần lượt từng slot</b>. Ở đây ta dừng lại
            ở slot <b>{SLOT}</b> (82 slot trước đã xong) để xem bên trong một lần chuyển. Slot này có {KEYS_IN_SLOT} key giỏ hàng.
          </p>
          <p className="muted">
            Muốn chia đều từ cả 3 node thì dùng <code>--cluster rebalance --cluster-use-empty-masters</code> ngay sau add-node; cơ chế bên dưới y hệt.
          </p>
        </>
      ),
      code: R('redis-cli --cluster reshard', '--cluster-slots 1366'),
      log: log.os(`Moving slot 5461..5542 from ${ADDR_B} to ${ADDR_D}: xong`),
    },
    () => {
      s.moved = 82;
      idle(3, '82 slot', 'kernel');
      term(`$ redis-cli --cluster reshard 10.0.0.1:6379 --cluster-from ${B_ID} ...`, [
        `Moving slot 5541 from ${ADDR_B} to ${ADDR_D}: ...................................`,
        `Moving slot 5542 from ${ADDR_B} to ${ADDR_D}: ..................................`,
        `Moving slot ${SLOT} from ${ADDR_B} to ${ADDR_D}: ...`,
      ]);
      s.hl = ['bar'];
    },
  );

  r.step(
    {
      title: 'SETSLOT IMPORTING ở D, rồi MIGRATING ở B',
      note: (
        <>
          <p>Hai cờ trạng thái, đặt theo đúng thứ tự:</p>
          <ul>
            <li>
              D: <code>
                CLUSTER SETSLOT {SLOT} IMPORTING {'<B>'}
              </code>{' '}
              — "tôi sẵn sàng nhận slot này, nhưng chỉ phục vụ lệnh có ASKING".
            </li>
            <li>
              B: <code>
                CLUSTER SETSLOT {SLOT} MIGRATING {'<D>'}
              </code>{' '}
              — "key nào tôi không còn thì bảo client hỏi D".
            </li>
          </ul>
          <p className="muted">
            Đặt MIGRATING trước thì trong khoảnh khắc đó B gửi client sang D, mà D chưa IMPORTING nên đẩy ngược lại bằng MOVED. Chủ chính thức của slot
            vẫn là B cho tới bước cuối.
          </p>
        </>
      ),
      code: R('SETSLOT 5543 IMPORTING', 'SETSLOT 5543 MIGRATING'),
      log: [log.os(`D: SETSLOT ${SLOT} IMPORTING ${B_ID}`), log.os(`B: SETSLOT ${SLOT} MIGRATING ${D_ID}`)],
    },
    () => {
      s.mig = 'mig';
      node(1, `MIGRATING ${SLOT}`, 'kernel');
      node(3, `IMPORTING ${SLOT}`, 'kernel');
      term(`10.0.0.4:6379> CLUSTER SETSLOT ${SLOT} IMPORTING ${B_ID}`, ['OK']);
      term(`10.0.0.2:6379> CLUSTER SETSLOT ${SLOT} MIGRATING ${D_ID}`, ['OK']);
      s.hl = ['bar', 'nodes'];
    },
  );

  r.step(
    {
      title: 'MIGRATE từng lô 10 key',
      note: (
        <>
          <p>
            redis-cli lặp: <code>CLUSTER GETKEYSINSLOT {SLOT} 10</code> lấy 10 key trên B, rồi một lệnh{' '}
            <code>MIGRATE 10.0.0.4 6379 "" 0 60000 KEYS …</code> chuyển cả lô (số 10 là <code>--cluster-pipeline</code>). Với mỗi lô, B serialize
            key (như DUMP), gửi sang D, D <code>RESTORE</code>, trả OK, rồi B mới xoá bản của mình.
          </p>
          <p>
            MIGRATE <b>chặn B</b> trong suốt thời gian đó (Redis đơn luồng), nên không client nào thấy key "ở giữa đường". Với key giỏ hàng vài KB,
            mỗi lô chỉ mất 1–3 ms.
          </p>
        </>
      ),
      code: R('CLUSTER GETKEYSINSLOT 5543', 'MIGRATE 10.0.0.4'),
      log: log.os('MIGRATE 12 lô × 10 key → D · ~2 ms mỗi lô'),
    },
    () => {
      s.keysDone = 120;
      node(1, 'MIGRATE lô 10 key', 'kernel');
      node(3, 'RESTORE lô 10 key', 'kernel');
      s.hops = [];
      term(`10.0.0.2:6379> CLUSTER GETKEYSINSLOT ${SLOT} 10`, [`1) "${BATCH1[0]}"  2) "${BATCH1[1]}"  3) "${BATCH1[2]}" ...`]);
      term(`10.0.0.2:6379> MIGRATE 10.0.0.4 6379 "" 0 60000 KEYS ${BATCH1[0]} ${BATCH1[1]} ...`, [{ t: 'OK', k: 'ok' }]);
      tbl(`Slot ${SLOT} lúc này`, ['ở đâu', 'số key'], [
        ['đã sang D', '120'],
        ['còn ở B', String(KEYS_IN_SLOT - 120)],
      ], [0], 'kernel');
    },
  );

  /* ---------- Nhánh ---------- */
  if (sc === 'normal' || sc === 'noask') {
    r.step(
      {
        title: 'Key chưa chuyển: B trả lời như thường',
        note: (
          <>
            <p>
              App đọc <code>{K_STAY}</code>. Bảng slot của client vẫn ghi slot {SLOT} → B. Key này chưa tới lượt chuyển, B còn giữ nên trả lời ngay,
              không có gì khác thường.
            </p>
          </>
        ),
        code: F('# Key chưa chuyển', '> GET cart:23288'),
        log: log.ok(`GET ${K_STAY} → B · có key · trả lời`),
      },
      () => {
        quiet();
        node(1, 'trả giá trị', 'ok');
        s.hops = [{ to: 1, tone: 'ok' }];
        s.lines = [[`GET ${K_STAY}`, 'app'], [`slot ${SLOT} → B (bảng slot)`, 'net'], ['B còn key → trả lời', 'ok']];
        s.hl = ['client'];
      },
    );
  }

  if (sc === 'normal') {
    r.step(
      {
        title: 'Key đã chuyển: -ASK, rồi ASKING ở D',
        note: (
          <>
            <p>
              App đọc <code>{K_MOVED}</code>, key đã sang D ở lô đầu. B thấy slot đang MIGRATING và mình không còn key đó, trả{' '}
              <code>
                -ASK {SLOT} {ADDR_D}
              </code>
              . Client gửi <code>ASKING</code> rồi <code>GET</code> tới D trên cùng kết nối. D đang IMPORTING và thấy cờ ASKING nên phục vụ.
            </p>
            <p>
              Khác biệt then chốt với MOVED: ASK nghĩa là "<b>chỉ lần này</b> hỏi D". Client <b>không</b> sửa bảng slot, vì phần lớn key của slot vẫn
              còn ở B.
            </p>
          </>
        ),
        code: F('> GET cart:3715                  → B', 'Bảng slot của client KHÔNG đổi'),
        log: [log.warn(`B → -ASK ${SLOT} ${ADDR_D}`), log.ok(`ASKING + GET ${K_MOVED} → D · trả lời`)],
      },
      () => {
        quiet();
        node(1, `-ASK ${SLOT} → D`, 'kernel');
        node(3, 'ASKING → trả lời', 'ok');
        s.hops = [{ to: 1, tone: 'kernel' }, { to: 3, tone: 'ok', dashed: true }];
        s.lines = [[`GET ${K_MOVED}`, 'app'], [`B: -ASK ${SLOT} ${ADDR_D}`, 'kernel'], ['ASKING + GET → D', 'ok'], ['bảng slot giữ nguyên', 'muted']];
        term(`10.0.0.2:6379> GET ${K_MOVED}`, [{ t: `(error) ASK ${SLOT} ${ADDR_D}`, k: 'err' }]);
        term('10.0.0.4:6379> ASKING', ['OK']);
        term(`10.0.0.4:6379> GET ${K_MOVED}`, [{ t: '"{\\"items\\":[{\\"sku\\":991,\\"qty\\":1}]}"', k: 'ok' }]);
      },
    );
    r.step(
      {
        title: 'Ghi key mới vào slot đang chuyển → tạo ở D',
        note: (
          <>
            <p>
              <code>SET {K_NEW}</code> (giỏ hàng mới, cùng slot {SLOT}). B không có key này nên cũng trả ASK: key mới được tạo thẳng ở D. Nhờ vậy slot
              trên B chỉ có thể <b>vơi dần</b>, vòng lặp MIGRATE chắc chắn kết thúc.
            </p>
            <p>
              Lệnh nhiều key mà một phần đã sang D, một phần còn ở B (<code>
                MGET {K_MOVED} {K_STAY}
              </code>
              ) nhận <code>-TRYAGAIN</code>: client nên chờ vài ms rồi thử lại, khi cả hai đã sang D.
            </p>
          </>
        ),
        code: F('# Key chưa tồn tại', '< -TRYAGAIN'),
        log: [log.warn(`SET ${K_NEW} → B → -ASK → tạo ở D`), log.warn('MGET (1 đã chuyển, 1 chưa) → -TRYAGAIN')],
      },
      () => {
        quiet();
        node(1, '-ASK / -TRYAGAIN', 'kernel');
        node(3, `tạo ${K_NEW}`, 'ok');
        s.hops = [{ to: 1, tone: 'kernel' }, { to: 3, tone: 'ok', dashed: true }];
        s.keysDone = 230;
        s.lines = [[`SET ${K_NEW}: ASK → D`, 'ok'], [`MGET ${K_MOVED} ${K_STAY}`, 'app'], ['← TRYAGAIN, thử lại sau', 'kernel']];
        term(`10.0.0.2:6379> MGET ${K_MOVED} ${K_STAY}`, [{ t: '(error) TRYAGAIN Multiple keys request during rehashing of slot', k: 'err' }]);
        tbl(`Slot ${SLOT} lúc này`, ['ở đâu', 'số key'], [
          ['đã sang D', '230 (+1 mới)'],
          ['còn ở B', String(KEYS_IN_SLOT - 230)],
        ], [0], 'kernel');
      },
    );
    r.step(
      {
        title: 'Slot rỗng: SETSLOT NODE chốt chủ mới',
        note: (
          <>
            <p>
              Khi <code>GETKEYSINSLOT</code> trả về rỗng, redis-cli gửi <code>CLUSTER SETSLOT {SLOT} NODE {'<D>'}</code> tới D trước (D tăng config
              epoch, xoá cờ IMPORTING, tự nhận là chủ), rồi tới B (xoá MIGRATING), rồi các master còn lại. Gossip lan tin cho mọi node trong vài trăm
              mili giây.
            </p>
          </>
        ),
        code: R('SETSLOT 5543 NODE', 'redis-cli -h 10.0.0.2 CLUSTER SETSLOT 5543 NODE'),
        log: log.ok(`slot ${SLOT}: chủ mới D · config epoch 7`),
      },
      () => {
        quiet();
        s.mig = 'done';
        s.moved = 83;
        s.keysDone = KEYS_IN_SLOT + 1;
        node(3, `chủ slot ${SLOT}`, 'ok');
        node(1, 'hết MIGRATING', 'muted');
        term(`10.0.0.4:6379> CLUSTER SETSLOT ${SLOT} NODE ${D_ID}`, ['OK']);
        term(`10.0.0.2:6379> CLUSTER SETSLOT ${SLOT} NODE ${D_ID}`, ['OK']);
        s.lines = [];
        tbl(`Slot ${SLOT}`, ['ở đâu', 'số key'], [
          ['D (chủ mới)', String(KEYS_IN_SLOT + 1)],
          ['B', '0'],
        ], [0], 'ok');
        s.hl = ['bar', 'nodes'];
      },
    );
    r.step(
      {
        title: 'Client còn bảng cũ: -MOVED, cập nhật, xong',
        note: (
          <>
            <p>
              Client vẫn tưởng slot {SLOT} thuộc B. B giờ trả <code>
                -MOVED {SLOT} {ADDR_D}
              </code>
              : lần này là thay đổi <b>vĩnh viễn</b>, client sửa bảng slot và mọi lệnh sau cho slot này đi thẳng D.
            </p>
            <p>Mỗi client chỉ trả giá một round-trip thừa cho mỗi slot đã chuyển.</p>
          </>
        ),
        code: F('# Sau CLUSTER SETSLOT', '(client cập nhật bảng slot)'),
        log: log.ok(`B → -MOVED ${SLOT} ${ADDR_D} · client cập nhật bảng`),
      },
      () => {
        quiet();
        node(1, `-MOVED ${SLOT} → D`, 'kernel');
        node(3, 'trả giá trị', 'ok');
        s.hops = [{ to: 1, tone: 'kernel' }, { to: 3, tone: 'ok', dashed: true }];
        s.cache = [`slot ${SLOT} → D (đã cập nhật)`, 'kernel'];
        s.lines = [[`GET ${K_STAY}`, 'app'], [`B: -MOVED ${SLOT} ${ADDR_D}`, 'kernel'], ['sửa bảng slot → D', 'ok']];
        term(`10.0.0.2:6379> GET ${K_STAY}`, [{ t: `(error) MOVED ${SLOT} ${ADDR_D}`, k: 'err' }]);
        s.hl = ['client'];
      },
    );
    r.step(
      {
        title: 'Lặp cho 1366 slot, rồi kiểm tra',
        note: (
          <>
            <p>
              1366 slot × khoảng 348 key ≈ 475.000 key, khoảng 2,8 GB. Với lô 10 key, mỗi lô 1–3 ms, toàn bộ mất vài phút; app chỉ thấy vài nghìn
              lệnh ASK/MOVED rải rác. <code>redis-cli --cluster check</code> xác nhận mọi slot có chủ và không còn slot nào kẹt ở trạng thái "open".
            </p>
            <p className="muted">
              Muốn 4 node bằng nhau (4096 slot mỗi node) thì chạy tiếp <code>--cluster rebalance</code> để A và C cũng nhường slot cho D.
            </p>
          </>
        ),
        code: R('redis-cli --cluster check', 'redis-cli --cluster rebalance'),
        log: log.ok('[OK] All 16384 slots covered. · D: 1366 slot'),
      },
      () => {
        quiet();
        s.moved = MOVE;
        s.mig = '';
        idle(1, '4096 slot', 'ok');
        idle(3, '1366 slot', 'ok');
        s.nodes[1].mem = '8,9 / 14 GB';
        s.nodes[1].memTone = 'ok';
        s.nodes[3].mem = '3,0 / 14 GB';
        s.cache = ['bảng slot: đã cập nhật', 'ok'];
        s.lines = [];
        term('$ redis-cli --cluster check 10.0.0.1:6379', [
          '10.0.0.2:6379 (b7e90a11...) -> 1427011 keys | 4096 slots | 1 slaves.',
          '10.0.0.4:6379 (d29c7b03...) -> 475402 keys | 1366 slots | 0 slaves.',
          { t: '[OK] All 16384 slots covered.', k: 'ok' },
        ]);
        tbl('Sau reshard B → D', ['node', 'slot', 'bộ nhớ'], [
          ['A', '5461', '84%'],
          ['B', '4096', '64%'],
          ['C', '5461', '84%'],
          ['D', '1366', '21%'],
        ], [1, 3], 'ok');
        s.hl = ['bar', 'nodes'];
      },
    );
  } else if (sc === 'bigkey') {
    r.step(
      {
        title: 'Lô tiếp theo có user:index: hash 3,2 triệu field',
        note: (
          <>
            <p>
              Trong slot {SLOT} có <code>user:index</code>, một hash ánh xạ email → user id mà ai đó tạo từ năm trước:{' '}
              <b>3,2 triệu field, khoảng 290 MB</b>. MIGRATE chuyển nguyên một key trong một lần, không chia nhỏ được.
            </p>
            <p>
              B phải serialize 290 MB, gửi qua mạng, chờ D <code>RESTORE</code> xong (D dựng lại 3,2 triệu field), rồi xoá bản cũ. Toàn bộ thời gian đó B
              đơn luồng <b>không phục vụ lệnh nào khác</b>.
            </p>
          </>
        ),
        code: R('MEMORY USAGE user:index'),
        log: log.warn('MIGRATE ... KEYS user:index (290 MB) · B bắt đầu chặn'),
      },
      () => {
        quiet();
        node(1, 'MIGRATE 290 MB…', 'danger');
        node(3, 'RESTORE 3,2 tr field', 'danger');
        term('10.0.0.2:6379> MEMORY USAGE user:index SAMPLES 0', ['(integer) 304087040']);
        term('10.0.0.2:6379> HLEN user:index', ['(integer) 3200000']);
        s.hl = ['nodes'];
      },
    );
    r.step(
      {
        title: 'B đứng 3,8 giây: mọi slot của B timeout',
        note: (
          <>
            <p>
              Không chỉ slot {SLOT}: <b>toàn bộ 5380 slot</b> còn lại của B, khoảng 1/3 lưu lượng, đứng chờ. Client có timeout 1 s nên báo lỗi hàng loạt;
              p99 của cả hệ thống nhảy từ 1,2 ms lên gần 4 giây. D cũng bị chặn trong lúc RESTORE.
            </p>
            <p className="muted">
              Nếu lần chặn dài hơn <code>cluster-node-timeout</code> (mặc định 15 s), các node khác đánh dấu B là FAIL và replica của B được nâng lên
              master giữa lúc đang chuyển slot (bài <a href="#/lesson/redis-cluster-failover">failover</a>).
            </p>
          </>
        ),
        log: [log.warn('p99 1,2 ms → 3.900 ms'), log.warn('app: redis: i/o timeout × 31.200')],
      },
      () => {
        quiet();
        node(1, 'chặn 3,8 s', 'danger');
        node(3, 'chặn khi RESTORE', 'danger');
        s.hops = [{ to: 1, tone: 'danger' }];
        s.lines = [[`GET ${K_STAY}`, 'app'], ['B không trả lời…', 'danger'], ['timeout 1 s → lỗi', 'danger']];
        tbl('Trong 3,8 giây', ['chỉ số', 'giá trị'], [
          ['lệnh tới B bị timeout', '~31.000'],
          ['p99 toàn cluster', '1,2 ms → 3,9 s'],
          ['slot bị ảnh hưởng', '5380 (cả node B)'],
        ], [0, 1], 'danger');
        s.hl = ['client', 'nodes'];
      },
    );
    r.step(
      {
        title: 'SLOWLOG: MIGRATE 3.842.117 µs',
        note: (
          <>
            <p>
              Dấu vết rõ nhất: <code>SLOWLOG GET</code> trên B có một dòng MIGRATE gần 4 giây (đơn vị micro giây). <code>LATENCY LATEST</code> cũng ghi
              một đỉnh trùng giờ. Lúc điều tra, đối chiếu thời điểm đỉnh p99 với log của <code>redis-cli --cluster reshard</code>.
            </p>
          </>
        ),
        code: R('SLOWLOG GET 1'),
        log: log.warn('slowlog: MIGRATE 3842117 µs'),
      },
      () => {
        quiet();
        idle(1, 'đã trả lời lại', 'kernel');
        idle(3, 'nhận user:index', 'kernel');
        s.lines = [];
        term('10.0.0.2:6379> SLOWLOG GET 1', [
          '1) 1) (integer) 1033',
          '   2) (integer) 1796457605',
          { t: '   3) (integer) 3842117', k: 'err' },
          '   4) 1) "MIGRATE"  2) "10.0.0.4"  3) "6379"  4) ""',
        ]);
        s.hl = ['term'];
      },
    );
    r.step(
      {
        title: 'Tệ hơn: D hết bộ nhớ, slot kẹt giữa chừng',
        note: (
          <>
            <p>
              Nếu D không đủ chỗ cho 290 MB đó, RESTORE thất bại, MIGRATE báo lỗi và redis-cli <b>dừng giữa chừng</b>. Slot {SLOT} kẹt ở trạng thái
              MIGRATING/IMPORTING: client tiếp tục bị ASK qua lại cho tới khi có người dọn.
            </p>
            <p>
              <code>redis-cli --cluster fix</code> phát hiện slot "open" và đưa nó về một chủ duy nhất. Sau đó mới xử lý big key rồi chạy reshard tiếp.
            </p>
          </>
        ),
        code: R('redis-cli --cluster fix'),
        log: log.warn('[ERR] Calling MIGRATE: ERR Target instance replied with error: OOM ...'),
      },
      () => {
        quiet();
        node(1, `MIGRATING ${SLOT} (kẹt)`, 'danger');
        node(3, `IMPORTING ${SLOT} (kẹt)`, 'danger');
        term('$ redis-cli --cluster reshard ...', [
          { t: "[ERR] Calling MIGRATE: ERR Target instance replied with error: OOM command not allowed when used memory > 'maxmemory'.", k: 'err' },
        ]);
        term('$ redis-cli --cluster check 10.0.0.1:6379', [{ t: `[WARNING] Node 10.0.0.2:6379 has slots in migrating state ${SLOT}.`, k: 'err' }]);
      },
    );
    r.step(
      {
        title: 'Phòng ngừa: tìm và chia nhỏ big key trước',
        note: (
          <>
            <p>
              Trước mọi đợt reshard: <code>redis-cli --bigkeys</code> (đếm phần tử) và <code>--memkeys</code> (đo bộ nhớ) trên replica, hoặc{' '}
              <code>MEMORY USAGE</code> cho key nghi ngờ. Ngưỡng hay dùng: key &gt; 10 MB hoặc &gt; 100.000 phần tử là phải xử lý.
            </p>
            <p>
              Chia <code>user:index</code> thành 1024 hash <code>user:index:0</code>…<code>user:index:1023</code> theo <code>crc32(email) % 1024</code>:
              mỗi hash khoảng 3.100 field, 300 KB, rải ra nhiều slot. MIGRATE từng cái chỉ mất vài ms.
            </p>
          </>
        ),
        code: R('--bigkeys', 'MEMORY USAGE user:index'),
        log: log.ok('user:index → 1024 bucket · mỗi bucket ~300 KB'),
      },
      () => {
        quiet();
        idle(1, 'sẵn sàng', 'ok');
        idle(3, 'sẵn sàng', 'ok');
        term('$ redis-cli -h 10.0.0.2 --bigkeys -i 0.01', [{ t: "Biggest   hash found '\"user:index\"' has 3200000 fields", k: 'err' }]);
        tbl('Một key → 1024 bucket', ['', 'trước', 'sau'], [
          ['số key', '1', '1024'],
          ['mỗi key', '290 MB', '~300 KB'],
          ['MIGRATE chặn', '3,8 s', '~4 ms'],
        ], [2], 'ok');
        s.lines = [];
      },
    );
  } else {
    r.step(
      {
        title: 'Client cũ coi ASK như MOVED',
        note: (
          <>
            <p>
              App đọc <code>{K_MOVED}</code> (đã sang D). B trả <code>-ASK</code>. Thư viện cũ không phân biệt ASK với MOVED: nó <b>sửa bảng slot</b>{' '}
              thành slot {SLOT} → D và gửi <code>GET</code> tới D, <b>không kèm ASKING</b>.
            </p>
            <p>
              D đang IMPORTING nhưng chưa là chủ slot. Không có ASKING thì D trả{' '}
              <code>
                -MOVED {SLOT} {ADDR_B}
              </code>
              : "hỏi B đi".
            </p>
          </>
        ),
        code: F('# Gửi thẳng D mà không ASKING', '< -MOVED 5543 10.0.0.2:6379'),
        log: [log.warn(`B → -ASK ${SLOT} ${ADDR_D} (client hiểu thành MOVED)`), log.warn(`D → -MOVED ${SLOT} ${ADDR_B}`)],
      },
      () => {
        quiet();
        node(1, `-ASK ${SLOT} → D`, 'kernel');
        node(3, `-MOVED ${SLOT} → B`, 'danger');
        s.hops = [{ to: 1, tone: 'kernel' }, { to: 3, tone: 'danger', dashed: true }];
        s.cache = [`slot ${SLOT} → D (sai)`, 'danger'];
        s.lines = [[`GET ${K_MOVED}`, 'app'], ['B: ASK → coi như MOVED', 'kernel'], ['D (không ASKING): MOVED → B', 'danger']];
        term(`10.0.0.4:6379> GET ${K_MOVED}`, [{ t: `(error) MOVED ${SLOT} ${ADDR_B}`, k: 'err' }]);
        s.hl = ['client', 'nodes'];
      },
    );
    r.step(
      {
        title: 'Bóng bàn B ↔ D: "too many redirects"',
        note: (
          <>
            <p>
              Client quay lại B, B lại ASK sang D, D lại MOVED về B… Sau <code>MaxRedirects</code> lần (go-redis mặc định 3, ioredis 16), thư viện bỏ
              cuộc và báo lỗi. Mọi key <b>đã chuyển</b> của slot đang MIGRATING đều không đọc được cho tới khi slot chuyển xong.
            </p>
            <p className="muted">
              Thư viện khác coi ASK là lỗi luôn, app nhận chuỗi <code>ASK 5543 10.0.0.4:6379</code>. Cùng kết cục: lỗi suốt thời gian reshard.
            </p>
          </>
        ),
        log: log.warn('redis: too many redirects (B → D → B → D)'),
      },
      () => {
        quiet();
        node(1, '-ASK → D', 'danger');
        node(3, '-MOVED → B', 'danger');
        s.hops = [{ to: 1, tone: 'danger' }, { to: 3, tone: 'danger', dashed: true }, { to: 1, tone: 'danger', dashed: true }];
        s.lines = [['B → D → B → D', 'danger'], ['vượt MaxRedirects', 'danger'], ['← lỗi: too many redirects', 'danger']];
        term('app.log', [{ t: `ERROR GET ${K_MOVED}: Too many Cluster redirections.`, k: 'err' }, { t: `  Last error: MOVED ${SLOT} ${ADDR_B}`, k: 'err' }]);
      },
    );
    r.step(
      {
        title: 'Thiệt hại kéo dài suốt đợt reshard',
        note: (
          <>
            <p>
              Mỗi slot đang chuyển có một phần key đã sang D. Với 1366 slot chuyển trong vài phút, luôn có một slot ở trạng thái đó: lỗi rải rác, khó tái
              hiện, và còn nhân đôi lượng lệnh vì bóng bàn. Trên server, <code>errorstat_ASK</code> và <code>errorstat_MOVED</code> cùng tăng vọt.
            </p>
          </>
        ),
        log: log.warn('errorstat_ASK + errorstat_MOVED tăng vọt trong lúc reshard'),
      },
      () => {
        quiet();
        term('$ redis-cli -h 10.0.0.2 INFO errorstats', [{ t: 'errorstat_ASK:count=184220', k: 'err' }, 'errorstat_MOVED:count=1377']);
        tbl('Client đúng vs client cũ', ['', 'đúng', 'cũ'], [
          ['gặp ASK', 'ASKING, 1 lần', 'sửa bảng slot'],
          ['key đã chuyển', 'đọc được', 'too many redirects'],
          ['khi slot xong', '1 MOVED', '1 MOVED'],
        ], [1], 'danger');
        s.lines = [];
      },
    );
    r.step(
      {
        title: 'Sửa: nâng thư viện, diễn tập reshard trên staging',
        note: (
          <>
            <p>
              Mọi thư viện cluster hiện đại (go-redis, ioredis, Lettuce, StackExchange.Redis, redis-rs) xử lý ASK đúng: gửi ASKING một lần, không sửa bảng
              slot. Lỗi thường đến từ thư viện tự viết, bản quá cũ, hoặc một lớp proxy tự chế.
            </p>
            <p>
              Trước khi reshard production: chạy reshard trên staging <b>trong lúc có tải giả lập</b>, theo dõi tỉ lệ lỗi của app. Nếu lỗi tăng, dừng
              reshard (Ctrl+C) rồi <code>--cluster fix</code>.
            </p>
          </>
        ),
        code: F('> GET cart:3715                  → B', 'Bảng slot của client KHÔNG đổi'),
        log: log.ok('client mới: ASK → ASKING + GET → D · 0 lỗi'),
      },
      () => {
        quiet();
        node(1, `-ASK ${SLOT} → D`, 'kernel');
        node(3, 'ASKING → trả lời', 'ok');
        s.hops = [{ to: 1, tone: 'kernel' }, { to: 3, tone: 'ok', dashed: true }];
        s.client = 'app: client cluster (bản mới)';
        s.cache = [`slot ${SLOT} → B`, 'net'];
        s.lines = [[`GET ${K_MOVED}`, 'app'], ['B: ASK → ASKING + GET → D', 'ok'], ['bảng slot giữ nguyên', 'muted']];
        s.hl = ['client'];
      },
    );
  }

  const sum: Record<Scenario, ReactNode> = {
    normal:
      'Mỗi slot: IMPORTING ở đích → MIGRATING ở nguồn → MIGRATE từng lô → SETSLOT NODE. Trong lúc chuyển, key còn ở nguồn thì nguồn trả lời, key đã đi thì ASK (một lần, không sửa bảng slot); xong thì MOVED (vĩnh viễn).',
    bigkey:
      'MIGRATE chuyển nguyên một key và chặn cả node nguồn. Một big key 290 MB làm cả shard đứng vài giây, có thể làm đích OOM và kẹt slot. Tìm big key bằng --bigkeys/--memkeys và chia nhỏ trước khi reshard.',
    noask:
      'ASK khác MOVED: chỉ áp cho một lệnh và phải kèm ASKING. Client coi ASK như MOVED tạo vòng B ↔ D và lỗi suốt đợt reshard. Diễn tập reshard có tải trên staging để phát hiện sớm.',
  };
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>{sum[sc]}</p>
          <p>
            Thử đổi <b>Tình huống</b> trong Inputs. Bài liên quan: <a href="#/lesson/redis-cluster-failover">failover</a>,{' '}
            <a href="#/lesson/redis-cluster-hotkey">hot key</a>.
          </p>
        </>
      ),
      log: log.ok('IMPORTING → MIGRATING → MIGRATE → SETSLOT NODE'),
    },
    () => {
      quiet();
      s.hl = [];
      tbl('ASK hay MOVED?', ['', 'ASK', 'MOVED'], [
        ['khi nào', 'slot đang chuyển', 'slot đã đổi chủ'],
        ['client làm', 'ASKING, 1 lần', 'sửa bảng slot'],
        ['kéo dài', '1 lệnh', 'vĩnh viễn'],
      ], [], 'ok');
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const BAR_X = 12; // toạ độ bên trong Box (đã dịch 12,12)
const BAR_W = 912;
const BAR_Y = 14;
const sx = (slot: number) => BAR_X + (slot / 16384) * BAR_W;
const NX = (i: number) => 330 + i * 156;
const NY = 190;
const NW = 146;
const NH = 108;

const TERM_COLOR: Record<string, string> = {
  cmd: 'var(--c-app)',
  err: 'var(--c-danger)',
  ok: 'var(--c-ok)',
  dim: 'var(--muted)',
};

function segments(moved: number): { lo: number; hi: number; node: number }[] {
  const segs = [{ lo: 0, hi: 5460, node: 0 }];
  if (moved > 0) segs.push({ lo: 5461, hi: 5460 + moved, node: 3 });
  segs.push({ lo: 5461 + moved, hi: 10922, node: 1 }, { lo: 10923, hi: 16383, node: 2 });
  return segs;
}
function slotCount(moved: number, i: number): number {
  return [5461, 5462 - moved, 5461, moved][i];
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const h = (k: string) => s.hl.includes(k);
  const segs = segments(s.moved);
  const pct = Math.min(1, s.keysDone / KEYS_IN_SLOT);
  const migTone: Tone = s.mig === 'done' ? 'ok' : s.mig === 'mig' ? 'kernel' : 'muted';
  return (
    <Stage label="Redis Cluster: thêm node và di chuyển slot">
      <Box x={12} y={12} w={936} h={86} tone="muted" active={h('bar')}>
        {segs.map((g) => {
          const n = NODES[g.node];
          const w = sx(g.hi + 1) - sx(g.lo);
          const text = w > 250 ? `${n.id} · ${g.lo}–${g.hi}` : w > 30 ? n.id : '';
          return (
            <g key={`${g.node}-${g.lo}`} className={`tone-${n.tone}`}>
              <rect x={sx(g.lo)} y={BAR_Y} width={w} height={24} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
              {text && (
                <text x={sx(g.lo) + w / 2} y={BAR_Y + 16} textAnchor="middle" className="label mono" fontSize={12} style={{ fill: 'var(--tone)' }}>
                  {text}
                </text>
              )}
            </g>
          );
        })}
        <Label x={BAR_X} y={66} size={13} mono tone={migTone}>
          slot {SLOT}
        </Label>
        <rect x={90} y={53} width={300} height={18} rx={4} style={{ fill: 'none', stroke: 'var(--line-2)' }} />
        <g className={`tone-${migTone}`}>
          <rect x={90} y={53} width={300 * pct} height={18} rx={4} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
        </g>
        <Label x={402} y={66} size={12.5} mono tone={migTone}>
          {s.keysDone > KEYS_IN_SLOT ? `${s.keysDone} key, tất cả ở D` : s.keysDone > 0 ? `${s.keysDone}/${KEYS_IN_SLOT} key đã sang D` : `${KEYS_IN_SLOT} key ở B`}
        </Label>
        {s.mig === 'mig' && <Pill x={640} y={52} text="B: MIGRATING · D: IMPORTING" tone="kernel" />}
        {s.mig === 'done' && <Pill x={640} y={52} text="chủ mới: D" tone="ok" solid />}
        {s.mig === '' && s.moved >= MOVE && <Pill x={640} y={52} text="1366 slot đã sang D" tone="ok" solid />}
      </Box>

      <Box x={12} y={110} w={300} h={188} title={s.client} sub={s.cache[0]} tone="app" active={h('client')}>
        <circle cx={286} cy={33} r={5} className={`tone-${s.cache[1]}`} style={{ fill: 'var(--tone)', stroke: 'none' }} />
        {s.lines.map(([t, tone], i) => (
          <Label key={i} x={14} y={68 + i * 26} size={12.5} mono tone={tone === 'muted' ? undefined : tone}>
            {t}
          </Label>
        ))}
      </Box>

      {s.hops.map((hp, i) => (
        <Wire
          key={`${hp.to}-${i}`}
          from={[312, 146 + i * 14]}
          to={[NX(hp.to) + NW / 2 - 10 + i * 10, NY]}
          tone={hp.tone}
          active
          dashed={hp.dashed}
          arrow="end"
        />
      ))}

      {NODES.map((n, i) => {
        const st = s.nodes[i];
        const absent = i === 3 && !s.joined;
        return (
          <Box
            key={n.id}
            x={NX(i)}
            y={NY}
            w={NW}
            h={NH}
            title={`${n.id} · ${n.ip}`}
            sub={absent ? 'chưa vào cluster' : `${slotCount(s.moved, i)} slot`}
            tone={n.tone}
            active={st.on && h('nodes')}
            dim={absent || (!st.on && s.hops.length > 0)}
            dashed={absent}
          >
            <Label x={10} y={68} size={11.5} mono tone={st.tone}>
              {st.st}
            </Label>
            <Label x={10} y={92} size={11.5} mono tone={st.memTone}>
              {st.mem}
            </Label>
          </Box>
        );
      })}

      <Html x={12} y={310} w={560} h={218}>
        <div
          style={{
            height: '100%',
            border: `1.5px solid ${h('term') ? 'var(--c-app)' : 'var(--line-2)'}`,
            borderRadius: 10,
            background: 'var(--panel-2)',
            padding: '6px 10px',
            fontFamily: 'var(--mono)',
            fontSize: 11,
            lineHeight: 1.45,
            whiteSpace: 'pre',
            overflow: 'hidden',
          }}
        >
          <div style={{ fontFamily: 'var(--hand)', fontSize: 14, color: 'var(--muted)', lineHeight: 1.3 }}>terminal · redis-cli</div>
          {s.term.length === 0 ? (
            <div style={{ color: 'var(--muted)' }}>$ _</div>
          ) : (
            s.term.map((l, i) => (
              <div key={i} style={{ color: l.k ? TERM_COLOR[l.k] : undefined }}>
                {l.t}
              </div>
            ))
          )}
        </div>
      </Html>

      <Html x={586} y={310} w={362} h={218}>
        {s.tbl.head.length > 0 ? <MiniTable title={s.tbl.title} head={s.tbl.head} rows={s.tbl.rows} highlight={s.tbl.hl} tone={s.tbl.tone} /> : <div />}
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần hiểu resharding?</h2>
      <p>
        Redis Cluster mở rộng bằng cách thêm master và chuyển slot sang đó, không cần dừng hệ thống. Nhưng "không downtime" chỉ đúng khi client xử lý
        đúng ASK, khi không có big key và khi người vận hành biết dọn dẹp lúc lệnh reshard bị dừng giữa chừng. Đây là thao tác Senior phải tự tin làm
        trên production.
      </p>

      <h2>Cách hoạt động</h2>
      <ol>
        <li>
          <code>--cluster add-node</code>: node mới vào cluster qua <code>CLUSTER MEET</code>, giữ 0 slot.
        </li>
        <li>
          Với từng slot: đích <code>CLUSTER SETSLOT &lt;slot&gt; IMPORTING &lt;nguồn&gt;</code>, nguồn{' '}
          <code>CLUSTER SETSLOT &lt;slot&gt; MIGRATING &lt;đích&gt;</code>.
        </li>
        <li>
          Lặp <code>CLUSTER GETKEYSINSLOT</code> + <code>MIGRATE host port "" 0 timeout KEYS k1 k2 …</code> cho tới khi slot rỗng. Mỗi lệnh MIGRATE
          nguyên tử và chặn nguồn trong lúc chạy.
        </li>
        <li>
          <code>CLUSTER SETSLOT &lt;slot&gt; NODE &lt;đích&gt;</code> gửi tới đích, nguồn, rồi các master khác. Đích tăng config epoch, gossip lan
          bảng slot mới.
        </li>
      </ol>
      <table>
        <thead>
          <tr>
            <th>Lệnh tới nguồn (MIGRATING)</th>
            <th>Kết quả</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Key còn ở nguồn</td>
            <td>Nguồn trả lời bình thường</td>
          </tr>
          <tr>
            <td>Key không có (đã chuyển, hoặc key mới)</td>
            <td>
              <code>-ASK slot ip:port</code> → client gửi <code>ASKING</code> + lệnh tới đích
            </td>
          </tr>
          <tr>
            <td>Nhiều key, một phần đã chuyển</td>
            <td>
              <code>-TRYAGAIN</code>, thử lại sau
            </td>
          </tr>
          <tr>
            <td>Sau SETSLOT NODE</td>
            <td>
              <code>-MOVED slot ip:port</code>, client sửa bảng slot
            </td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp / hiểu nhầm</h2>
      <ul>
        <li>
          <b>Coi ASK như MOVED</b>: sửa bảng slot theo ASK, rồi gửi tới đích không kèm ASKING, nhận MOVED về nguồn: vòng lặp tới "too many redirects".
        </li>
        <li>
          <b>Không kiểm big key trước</b>: một key hàng trăm MB làm MIGRATE chặn nguồn vài giây, có thể vượt timeout của MIGRATE (redis-cli mặc định
          60 s), làm đích OOM, hoặc vượt <code>cluster-node-timeout</code> và gây failover.
        </li>
        <li>
          <b>Ctrl+C giữa chừng rồi bỏ đó</b>: slot kẹt MIGRATING/IMPORTING. Chạy <code>redis-cli --cluster check</code> rồi <code>--cluster fix</code>.
        </li>
        <li>
          <b>Quên thêm replica cho master mới</b>: D giữ 1366 slot mà không có replica, chết là mất dữ liệu của các slot đó. Thêm bằng{' '}
          <code>add-node --cluster-slave --cluster-master-id &lt;D&gt;</code>.
        </li>
        <li>
          <b>Reshard lúc cao điểm</b>: MIGRATE thêm tải CPU và mạng cho cả nguồn lẫn đích; chọn giờ thấp điểm và theo dõi p99.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <ul>
        <li>
          Dịch vụ quản lý (ElastiCache, Memorystore…) có nút "thêm shard" chạy đúng quy trình này phía sau; big key vẫn là thủ phạm kéo dài thời gian và
          gây tăng độ trễ.
        </li>
        <li>
          So với sharding SQL tự làm (bài <a href="#/lesson/sharding">sharding</a>): Redis đã có sẵn đơn vị di chuyển (slot) và giao thức chuyển hướng
          (ASK/MOVED), nên không cần CDC hay cutover thủ công.
        </li>
        <li>
          Liên quan: <a href="#/lesson/redis-cluster-slots">hash slot</a>, <a href="#/lesson/consistent-hashing">consistent hashing</a>,{' '}
          <a href="#/lesson/redis-cluster-failover">failover</a>, <a href="#/lesson/redis-cluster-hotkey">hot key</a>.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Cluster thử: utils/create-cluster trong mã nguồn Redis (cổng 30001-30006)
redis-server --port 30007 --cluster-enabled yes --cluster-config-file n7.conf --daemonize yes
redis-cli --cluster add-node 127.0.0.1:30007 127.0.0.1:30001
# Chạy tải song song (redis-benchmark) rồi reshard 100 slot
redis-benchmark -p 30001 --cluster -t set,get -n 1000000 -r 100000 &
redis-cli --cluster reshard 127.0.0.1:30001 --cluster-from <id-30002> \\
  --cluster-to <id-30007> --cluster-slots 100 --cluster-yes
redis-cli -p 30002 INFO errorstats          # errorstat_ASK, errorstat_MOVED
redis-cli -p 30002 SLOWLOG GET 5            # MIGRATE nào chậm?`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'redis-cluster-resharding',
  section: 'scale',
  order: 736,
  level: 'Senior',
  title: 'Redis Cluster: thêm node & di chuyển slot',
  short: 'Reshard không downtime: MIGRATING, IMPORTING và ASK',
  summary:
    'Thêm master thứ 4 rồi chuyển slot đang có traffic: key di chuyển từng lô, client nhận ASK cho key đã sang node mới, MOVED khi slot chuyển xong; big key làm MIGRATE chặn cả shard.',
  code: [
    { name: 'reshard.sh', lang: 'shell', source: RUNBOOK, caption: 'Runbook: thêm node, reshard, kiểm tra' },
    { name: 'ask-flow.txt', lang: 'text', source: FLOW, caption: 'Client nói gì với node trong lúc slot đang chuyển' },
  ],
  inputs: [
    {
      key: 'scenario',
      label: 'Tình huống',
      type: 'select',
      options: [
        { value: 'normal', label: 'Reshard bình thường: ASK rồi MOVED' },
        { value: 'bigkey', label: 'Big key: hash 3,2 triệu field' },
        { value: 'noask', label: 'Client không xử lý ASK' },
      ],
    },
  ],
  defaults: { scenario: 'normal' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'net', label: 'Node B (nguồn)' },
    { tone: 'kernel', label: 'Node D (đích) / đang chuyển' },
    { tone: 'danger', label: 'Chặn, lỗi, vòng chuyển hướng' },
    { tone: 'ok', label: 'Phục vụ đúng' },
  ],
};

export default lesson;
