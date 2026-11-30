import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Pill, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

interface Version {
  id: string;
  name: string;
  bal: number;
  xmin: number;
  xmax: number | null;
  gone: boolean;
}

interface Stmt {
  text: string;
  res?: string;
  tone?: Tone;
}

interface Snap {
  xmax: number;
  active: number[];
}

type XStatus = 'running' | 'committed' | 'aborted';

interface S {
  versions: Version[];
  clog: Record<number, XStatus>;
  nextXid: number;
  t1: Stmt[];
  t2: Stmt[];
  t1xid: number | null;
  t1state: 'idle' | 'open' | 'error' | 'done';
  t2state: 'idle' | 'open' | 'done';
  /** Snapshot T1 đang giữ (null = không giữ snapshot nào). */
  snap: Snap | null;
  snapNote: string;
  /** Ai đang "nhìn" bảng ở bước này, và nhìn thấy gì. */
  viewer: string | null;
  checks: Record<string, { ok: boolean; why: string }>;
  result: { text: string; tone: Tone } | null;
  focus: 't1' | 't2' | 'vac' | null;
  lock: string | null;
  vacuum: string[];
  hlVersion: string[];
}

const SQL = `-- Bảng accounts(name, balance). Mỗi phiên bản hàng có 2 cột ẩn: xmin, xmax

-- T1: báo cáo, mở transaction khá lâu
BEGIN ISOLATION LEVEL REPEATABLE READ;   -- hoặc READ COMMITTED
SELECT balance FROM accounts WHERE name = 'An';   -- lần đọc 1
SELECT balance FROM accounts WHERE name = 'An';   -- lần đọc 2
SELECT balance FROM accounts WHERE name = 'An';   -- lần đọc 3
UPDATE accounts SET balance = balance - 10 WHERE name = 'An';
COMMIT;

-- T2: chạy xen giữa T1
BEGIN;
UPDATE accounts SET balance = 80 WHERE name = 'An';
SELECT balance FROM accounts WHERE name = 'An';
COMMIT;

-- Dọn dẹp (autovacuum cũng làm việc này)
VACUUM accounts;
`;

const VIS: CodeFile['variants'] = {
  go: {
    file: 'visibility.go',
    source: `// visibility.go: database quyết định phiên bản nào nhìn thấy được (đơn giản hoá)
func visible(v *Version, snap Snapshot, me XID) bool { «visible»
	// thấy v nếu: người tạo ra v "đã xong" theo snapshot «visible»
	// VÀ người xoá/thay v (nếu có) "chưa xong" theo snapshot «visible»
	return xidVisible(v.Xmin, snap, me) && «visible»
		!(v.Xmax != 0 && xidVisible(v.Xmax, snap, me)) «visible»
} «visible»

func xidVisible(xid XID, snap Snapshot, me XID) bool {
	switch {
	case xid == me: «own»
		return true // thay đổi của chính mình «own»
	case xid >= snap.Xmax:
		return false // bắt đầu sau khi chụp snapshot
	case snap.Active[xid]:
		return false // lúc chụp còn đang chạy
	}
	return clog[xid] == Committed // đã commit, không phải rollback
}

func takeSnapshot() Snapshot { return Snapshot{Xmax: nextXID, Active: runningXIDs()} }

func update(row RowID, newValue int, me XID) { «update»
	old := latestVersion(row) // khoá hàng: ghi-ghi vẫn phải chờ «update»
	old.Xmax = me // đánh dấu bản cũ "bị thay bởi me" «update»
	insert(&Version{Value: newValue, Xmin: me}) // Xmax = 0: chưa bị thay «update»
} «update»

func vacuum(t *Table) { «vacuum»
	horizon := min(oldestSnapshotXmin(), nextXID) «vacuum»
	for _, v := range t.Versions { «vacuum»
		if v.Xmax != 0 && committed(v.Xmax) && v.Xmax < horizon { «vacuum»
			t.Free(v) // không snapshot nào còn thấy v «vacuum»
		} «vacuum»
	} «vacuum»
} «vacuum»
`,
  },
  node: {
    file: 'visibility.ts',
    source: `// visibility.ts: database quyết định phiên bản nào nhìn thấy được (đơn giản hoá)
function visible(v: Version, snap: Snapshot, me: Xid): boolean { «visible»
  // thấy v nếu: người tạo ra v "đã xong" theo snapshot «visible»
  // VÀ người xoá/thay v (nếu có) "chưa xong" theo snapshot «visible»
  return xidVisible(v.xmin, snap, me) && «visible»
    !(v.xmax !== null && xidVisible(v.xmax, snap, me)); «visible»
} «visible»

function xidVisible(xid: Xid, snap: Snapshot, me: Xid): boolean {
  if (xid === me) return true; // thay đổi của chính mình «own»
  if (xid >= snap.xmax) return false; // bắt đầu sau khi chụp snapshot
  if (snap.active.has(xid)) return false; // lúc chụp còn đang chạy
  return clog.get(xid) === "committed"; // đã commit, không phải rollback
}

const takeSnapshot = (): Snapshot => ({ xmax: nextXid, active: runningXids() });

function update(row: RowId, newValue: number, me: Xid) { «update»
  const old = latestVersion(row); // khoá hàng: ghi-ghi vẫn phải chờ «update»
  old.xmax = me; // đánh dấu bản cũ "bị thay bởi me" «update»
  insert({ value: newValue, xmin: me, xmax: null }); «update»
} «update»

function vacuum(table: Table) { «vacuum»
  const horizon = Math.min(...openSnapshots().map((s) => s.xmin), nextXid); «vacuum»
  for (const v of table.versions) «vacuum»
    if (v.xmax !== null && committed(v.xmax) && v.xmax < horizon) «vacuum»
      table.free(v); // không snapshot nào còn thấy v «vacuum»
} «vacuum»
`,
  },
  java: {
    file: 'Visibility.java',
    source: `// Visibility.java: database quyết định phiên bản nào nhìn thấy được (đơn giản hoá)
boolean visible(Version v, Snapshot snap, long me) { «visible»
  // thấy v nếu: người tạo ra v "đã xong" theo snapshot «visible»
  // VÀ người xoá/thay v (nếu có) "chưa xong" theo snapshot «visible»
  return xidVisible(v.xmin, snap, me) && «visible»
      !(v.xmax != null && xidVisible(v.xmax, snap, me)); «visible»
} «visible»

boolean xidVisible(long xid, Snapshot snap, long me) {
  if (xid == me) return true; // thay đổi của chính mình «own»
  if (xid >= snap.xmax()) return false; // bắt đầu sau khi chụp snapshot
  if (snap.active().contains(xid)) return false; // lúc chụp còn đang chạy
  return clog.get(xid) == Status.COMMITTED; // đã commit, không phải rollback
}

Snapshot takeSnapshot() { return new Snapshot(nextXid, runningXids()); }

void update(RowId row, int newValue, long me) { «update»
  Version old = latestVersion(row); // khoá hàng: ghi-ghi vẫn phải chờ «update»
  old.xmax = me; // đánh dấu bản cũ "bị thay bởi me" «update»
  insert(new Version(newValue, me, null)); // xmin = me, xmax = null «update»
} «update»

void vacuum(Table table) { «vacuum»
  long horizon = openSnapshots().stream().mapToLong(Snapshot::xmin).min().orElse(nextXid); «vacuum»
  table.versions().removeIf(v -> // không snapshot nào còn thấy v «vacuum»
      v.xmax != null && committed(v.xmax) && v.xmax < horizon); «vacuum»
} «vacuum»
`,
  },
  csharp: {
    file: 'Visibility.cs',
    source: `// Visibility.cs: database quyết định phiên bản nào nhìn thấy được (đơn giản hoá)
bool Visible(Version v, Snapshot snap, long me) => «visible»
    // thấy v nếu: người tạo ra v "đã xong" theo snapshot «visible»
    // VÀ người xoá/thay v (nếu có) "chưa xong" theo snapshot «visible»
    XidVisible(v.Xmin, snap, me) && «visible»
    !(v.Xmax is long x && XidVisible(x, snap, me)); «visible»

bool XidVisible(long xid, Snapshot snap, long me) {
    if (xid == me) return true; // thay đổi của chính mình «own»
    if (xid >= snap.Xmax) return false; // bắt đầu sau khi chụp snapshot
    if (snap.Active.Contains(xid)) return false; // lúc chụp còn đang chạy
    return clog[xid] == Status.Committed; // đã commit, không phải rollback
}

Snapshot TakeSnapshot() => new(Xmax: nextXid, Active: RunningXids());

void Update(RowId row, int newValue, long me) { «update»
    var old = LatestVersion(row); // khoá hàng: ghi-ghi vẫn phải chờ «update»
    old.Xmax = me; // đánh dấu bản cũ "bị thay bởi me" «update»
    Insert(new Version { Value = newValue, Xmin = me, Xmax = null }); «update»
} «update»

void Vacuum(Table table) { «vacuum»
    var horizon = OpenSnapshots().Select(s => s.Xmin).Append(nextXid).Min(); «vacuum»
    table.Versions.RemoveAll(v => // không snapshot nào còn thấy v «vacuum»
        v.Xmax is long x && Committed(x) && x < horizon); «vacuum»
} «vacuum»
`,
  },
  rust: {
    file: 'visibility.rs',
    source: `// visibility.rs: database quyết định phiên bản nào nhìn thấy được (đơn giản hoá)
impl Db {
    fn visible(&self, v: &Version, snap: &Snapshot, me: Xid) -> bool { «visible»
        // thấy v nếu: người tạo ra v "đã xong" theo snapshot «visible»
        // VÀ người xoá/thay v (nếu có) "chưa xong" theo snapshot «visible»
        self.xid_visible(v.xmin, snap, me) «visible»
            && !v.xmax.is_some_and(|x| self.xid_visible(x, snap, me)) «visible»
    } «visible»

    fn xid_visible(&self, xid: Xid, snap: &Snapshot, me: Xid) -> bool {
        if xid == me { return true; } // thay đổi của chính mình «own»
        if xid >= snap.xmax { return false; } // bắt đầu sau khi chụp snapshot
        if snap.active.contains(&xid) { return false; } // lúc chụp còn đang chạy
        self.clog[&xid] == Status::Committed // đã commit, không phải rollback
    }

    fn take_snapshot(&self) -> Snapshot {
        Snapshot { xmax: self.next_xid, active: self.running_xids() }
    }

    fn update(&mut self, row: RowId, new_value: i64, me: Xid) { «update»
        let old = self.latest_version_mut(row); // khoá hàng: ghi-ghi vẫn phải chờ «update»
        old.xmax = Some(me); // đánh dấu bản cũ "bị thay bởi me" «update»
        self.insert(Version { value: new_value, xmin: me, xmax: None }); «update»
    } «update»

    fn vacuum(&mut self) { «vacuum»
        let horizon = self.open_snapshots().map(|s| s.xmin).min().unwrap_or(self.next_xid); «vacuum»
        let clog = &self.clog; «vacuum»
        self.versions.retain(|v| !matches!(v.xmax, «vacuum»
            Some(x) if clog[&x] == Status::Committed && x < horizon)); // không snapshot nào còn thấy v «vacuum»
    } «vacuum»
}
`,
  },
};

function lineIn(src: string, needle: string, from = 1): number {
  const lines = src.split('\n');
  for (let i = from - 1; i < lines.length; i++) if (lines[i].includes(needle)) return i + 1;
  return 1;
}
const sql = (needle: string, nth = 1) => {
  let at = 0;
  for (let i = 0; i < nth; i++) at = lineIn(SQL, needle, at + 1);
  return `session.sql:${at}`;
};

const LEVEL_NAME: Record<string, string> = { rc: 'READ COMMITTED', rr: 'REPEATABLE READ' };

function build(inputs: Record<string, unknown>) {
  const iso = String(inputs.isolation ?? 'rr') === 'rc' ? 'rc' : 'rr';
  const LV = LEVEL_NAME[iso];

  const r = recorder<S>({
    versions: [
      { id: 'b100', name: 'Bình', bal: 50, xmin: 100, xmax: null, gone: false },
      { id: 'a100', name: 'An', bal: 100, xmin: 100, xmax: null, gone: false },
    ],
    clog: { 100: 'committed' },
    nextXid: 101,
    t1: [],
    t2: [],
    t1xid: null,
    t1state: 'idle',
    t2state: 'idle',
    snap: null,
    snapNote: '',
    viewer: null,
    checks: {},
    result: null,
    focus: null,
    lock: null,
    vacuum: [],
    hlVersion: [],
  });
  const s = r.state;

  const xidVisible = (x: number, snap: Snap, me: number | null) =>
    x === me || (x < snap.xmax && !snap.active.includes(x) && s.clog[x] === 'committed');
  const whyXid = (x: number, snap: Snap, me: number | null): string => {
    if (x === me) return `${x} là chính mình`;
    if (x >= snap.xmax) return `${x} sau snapshot`;
    if (snap.active.includes(x)) return `${x} đang chạy lúc chụp`;
    if (s.clog[x] === 'aborted') return `${x} đã rollback`;
    return `${x} đã commit`;
  };
  /** Kiểm tra mọi phiên bản của An theo snapshot, trả về giá trị nhìn thấy. */
  const look = (who: string, snap: Snap, me: number | null): number | null => {
    s.viewer = who;
    s.checks = {};
    let seen: number | null = null;
    for (const v of s.versions) {
      if (v.gone || v.name !== 'An') continue;
      const a = xidVisible(v.xmin, snap, me);
      const d = v.xmax !== null && xidVisible(v.xmax, snap, me);
      const ok = a && !d;
      const why = !a
        ? `xmin ${whyXid(v.xmin, snap, me)} ✗`
        : v.xmax === null
          ? `xmin ${whyXid(v.xmin, snap, me)} ✓, xmax trống`
          : d
            ? `xmax ${whyXid(v.xmax, snap, me)} ✗`
            : `xmax ${whyXid(v.xmax, snap, me)}: vẫn sống ✓`;
      s.checks[v.id] = { ok, why };
      if (ok) seen = v.bal;
    }
    return seen;
  };
  const snapNow = (): Snap => ({
    xmax: s.nextXid,
    active: Object.entries(s.clog)
      .filter(([, st]) => st === 'running')
      .map(([x]) => Number(x)),
  });
  const snapText = (sn: Snap) => `xmax=${sn.xmax}, active={${sn.active.join(',')}}`;
  const reset = () => {
    s.checks = {};
    s.viewer = null;
    s.result = null;
    s.hlVersion = [];
  };

  /* 0 */
  r.step({
    title: 'Bảng accounts: mỗi hàng là một phiên bản có xmin, xmax',
    note: (
      <>
        <p>
          Với MVCC (Multi-Version Concurrency Control), database không ghi đè dữ liệu tại chỗ. Mỗi hàng trong heap thực ra là một{' '}
          <b>phiên bản</b>, kèm hai cột ẩn: <code>xmin</code> = transaction (xid) đã tạo ra nó, <code>xmax</code> = transaction đã xoá hoặc
          thay thế nó (trống nếu còn sống).
        </p>
        <p>
          Hai hàng hiện tại đều do xid 100 tạo và 100 đã commit. Bảng <b>commit log</b> bên phải ghi trạng thái của từng xid. Chế độ cô lập
          của T1: <b>{LV}</b>.
        </p>
      </>
    ),
    code: sql('Bảng accounts'),
    log: log.app(`isolation=${LV}`),
  });

  /* 1 */
  s.t1.push({ text: `BEGIN ${iso === 'rr' ? 'REPEATABLE READ' : 'READ COMMITTED'}` });
  s.t1state = 'open';
  s.focus = 't1';
  r.step({
    title: 'T1 BEGIN: chưa có xid',
    note: (
      <p>
        T1 là transaction báo cáo, chỉ đọc. Postgres chỉ cấp xid thật khi transaction <b>ghi</b> lần đầu, nên T1 chưa có xid. Một
        transaction chỉ đọc không cần xid, nó chỉ cần một <b>snapshot</b>: bức ảnh chụp "lúc này những xid nào đã xong".
      </p>
    ),
    code: sql('BEGIN ISOLATION'),
    log: log.app('T1: BEGIN'),
  });

  /* 2 */
  const snap1 = snapNow();
  s.snap = snap1;
  s.snapNote = iso === 'rr' ? 'chụp ở câu lệnh đầu, giữ tới hết transaction' : 'chụp lại ở mỗi câu lệnh';
  let v = look('T1', snap1, null);
  s.t1.push({ text: 'SELECT An', res: String(v) });
  s.result = { text: `T1 đọc An = ${v}`, tone: 'app' };
  s.hlVersion = ['a100'];
  r.step({
    title: `T1 đọc An lần 1: chụp snapshot, thấy ${v}`,
    note: (
      <>
        <p>
          Câu lệnh đầu tiên chụp snapshot: <code>{snapText(snap1)}</code>. Nghĩa là: mọi xid &lt; {snap1.xmax} đã commit thì thấy được,
          xid ≥ {snap1.xmax} (chưa bắt đầu) thì không.
        </p>
        <p>
          Phiên bản <code>An=100</code> có xmin 100 đã commit, xmax trống: T1 thấy nó. Kết quả 100.
        </p>
        <p className="muted">
          Snapshot thật của PostgreSQL có ba phần <code>xmin:xmax:xip_list</code>; <code>xmin</code> là xid cũ nhất còn đang chạy, dùng để
          tính mốc dọn dẹp cho VACUUM. Mô phỏng chỉ giữ xmax và danh sách đang chạy cho gọn.
        </p>
      </>
    ),
    code: sql('lần đọc 1'),
    log: log.app(`T1: snapshot ${snapText(snap1)} → An=${v}`),
  });

  /* 3 */
  reset();
  s.t2.push({ text: 'BEGIN' });
  s.t2state = 'open';
  s.focus = 't2';
  r.step({
    title: 'T2 BEGIN',
    note: (
      <p>
        Một request khác mở T2 để sửa số dư của An. T1 vẫn đang mở. Trong hệ thống dùng khóa đọc/ghi kiểu cũ, đây là lúc hai bên bắt đầu
        chặn nhau. Với MVCC thì không.
      </p>
    ),
    code: sql('BEGIN;'),
    log: log.app('T2: BEGIN'),
  });

  /* 4 */
  s.clog[101] = 'running';
  s.nextXid = 102;
  const a100 = s.versions.find((x) => x.id === 'a100')!;
  a100.xmax = 101;
  s.versions.push({ id: 'a80', name: 'An', bal: 80, xmin: 101, xmax: null, gone: false });
  s.t2.push({ text: 'UPDATE An = 80', res: 'xid 101' });
  s.lock = 'Hàng An: khóa ghi bởi T2 (101)';
  s.hlVersion = ['a100', 'a80'];
  r.step({
    title: 'T2 UPDATE An = 80: thêm phiên bản mới, không ghi đè',
    note: (
      <>
        <p>
          Lần ghi đầu tiên nên T2 nhận <b>xid 101</b> (commit log: đang chạy). UPDATE trong MVCC = hai việc: đặt <code>xmax = 101</code> cho
          bản cũ (<i>"bị 101 thay thế"</i>) và chèn bản mới <code>An=80</code> với <code>xmin = 101</code>. Bản cũ vẫn nằm nguyên trên đĩa.
        </p>
        <p className="muted">T2 cũng giữ khóa ghi trên hàng An: một transaction khác muốn GHI hàng này sẽ phải chờ. Đọc thì không.</p>
      </>
    ),
    code: 'visibility:@update',
    log: log.os('T2 = xid 101: a100.xmax=101, insert a80 (xmin=101)'),
  });

  /* 5 */
  const snapT2 = snapNow();
  v = look('T2', snapT2, 101);
  s.t2.push({ text: 'SELECT An', res: String(v) });
  s.result = { text: `T2 đọc An = ${v}`, tone: 'net' };
  s.hlVersion = [];
  r.step({
    title: `T2 tự đọc lại: thấy ${v}`,
    note: (
      <p>
        Với T2, bản <code>An=80</code> có xmin là chính nó nên thấy được; bản <code>An=100</code> có xmax là chính nó nên coi như đã bị
        thay. Transaction luôn thấy thay đổi của chính mình, dù chưa commit.
      </p>
    ),
    code: 'visibility:@own',
    log: log.app(`T2: An=${v} (own write)`),
  });

  /* 6 */
  let snap2: Snap;
  if (iso === 'rc') {
    snap2 = snapNow();
    s.snap = snap2;
  } else snap2 = snap1;
  v = look('T1', snap2, null);
  s.focus = 't1';
  s.t1.push({ text: 'SELECT An', res: String(v) });
  s.result = { text: `T1 đọc An = ${v}`, tone: 'app' };
  r.step({
    title: `T1 đọc lần 2 (T2 chưa commit): vẫn ${v}, không phải chờ`,
    note: (
      <>
        <p>
          {iso === 'rc' ? (
            <>
              READ COMMITTED chụp snapshot mới cho câu lệnh này: <code>{snapText(snap2)}</code>. xid 101 nằm trong danh sách đang chạy.
            </>
          ) : (
            <>
              REPEATABLE READ dùng lại snapshot cũ <code>{snapText(snap2)}</code>: với nó, xid 101 thậm chí còn chưa bắt đầu.
            </>
          )}{' '}
          Bản <code>An=80</code> bị ẩn; bản <code>An=100</code> có xmax 101 nhưng 101 "chưa xong" nên bản cũ vẫn sống với T1.
        </p>
        <p>
          Quan trọng: T1 <b>không chờ</b> khóa của T2 và cũng không đọc dữ liệu chưa commit (không có dirty read). Đọc không chặn ghi, ghi
          không chặn đọc.
        </p>
      </>
    ),
    code: iso === 'rc' ? sql('lần đọc 2') : sql('lần đọc 2'),
    log: log.app(`T1: ${snapText(snap2)} → An=${v} (không chờ khóa)`),
  });

  /* 7 */
  reset();
  s.clog[101] = 'committed';
  s.t2.push({ text: 'COMMIT', res: '✓', tone: 'ok' });
  s.t2state = 'done';
  s.lock = null;
  s.focus = 't2';
  r.step({
    title: 'T2 COMMIT: chỉ cần đổi 1 ô trong commit log',
    note: (
      <p>
        COMMIT không phải sửa lại hàng nào: chỉ ghi "101 = committed" vào commit log (và WAL). Từ giờ, snapshot <b>mới</b> nào chụp sau thời
        điểm này đều coi 101 đã xong. Snapshot cũ thì vẫn giữ góc nhìn cũ. Khóa ghi trên hàng An được nhả.
      </p>
    ),
    code: sql('COMMIT;', 2),
    log: log.ok('T2 (101) COMMIT'),
  });

  /* 8 */
  let snap3: Snap;
  if (iso === 'rc') {
    snap3 = snapNow();
    s.snap = snap3;
  } else snap3 = snap1;
  v = look('T1', snap3, null);
  s.focus = 't1';
  s.t1.push({ text: 'SELECT An', res: String(v), tone: iso === 'rc' ? 'danger' : 'ok' });
  s.result = { text: `T1 đọc An = ${v}`, tone: iso === 'rc' ? 'danger' : 'ok' };
  r.step({
    title:
      iso === 'rc' ? `T1 đọc lần 3: giờ thấy ${v} (non-repeatable read)` : `T1 đọc lần 3: vẫn ${v}, kết quả lặp lại được`,
    note:
      iso === 'rc' ? (
        <>
          <p>
            Snapshot mới <code>{snapText(snap3)}</code>: 101 đã commit. Bản <code>An=80</code> giờ hiện ra; bản <code>An=100</code> bị coi là
            đã thay. Cùng một câu SELECT, trong cùng một transaction, cho hai kết quả khác nhau: <b>non-repeatable read</b>.
          </p>
          <p>
            Với một báo cáo cộng nhiều con số, điều này có thể làm tổng bị lệch: số đầu đọc trước khi chuyển tiền, số sau đọc sau khi chuyển.
          </p>
        </>
      ) : (
        <>
          <p>
            T1 vẫn dùng snapshot <code>{snapText(snap3)}</code>. Với snapshot đó, 101 ≥ xmax nên bị coi là "sau snapshot", dù thực tế đã
            commit. T1 tiếp tục thấy 100.
          </p>
          <p>
            Cả transaction nhìn một thế giới <b>đóng băng</b> tại lúc câu lệnh đầu chạy: báo cáo nhất quán, không cần khóa bảng.
          </p>
        </>
      ),
    code: sql('lần đọc 3'),
    log: iso === 'rc' ? log.warn(`T1: snapshot mới → An=${v} (khác lần trước)`) : log.ok(`T1: snapshot cũ → An=${v}`),
  });

  /* 9: VACUUM khi T1 còn mở */
  reset();
  s.focus = 'vac';
  const horizon1 = iso === 'rr' ? snap1.xmax : s.nextXid;
  if (iso === 'rc') s.snap = null;
  const dead1 = s.versions.filter((x) => !x.gone && x.xmax !== null && s.clog[x.xmax] === 'committed' && x.xmax < horizon1);
  for (const d of dead1) d.gone = true;
  s.vacuum = [
    `horizon = ${horizon1}`,
    dead1.length ? `dọn: ${dead1.map((d) => `${d.name}=${d.bal}`).join(', ')}` : `giữ An=100 (xmax 101 ≥ ${horizon1})`,
  ];
  s.hlVersion = iso === 'rr' ? ['a100'] : [];
  r.step({
    title: iso === 'rc' ? 'VACUUM: bản An=100 đã chết, thu hồi chỗ' : 'VACUUM: chưa được dọn An=100, T1 còn cần nó',
    note:
      iso === 'rc' ? (
        <>
          <p>
            Bản <code>An=100</code> đã bị thay bởi 101 (đã commit). Nó còn cần không? Chỉ khi có snapshot đang mở mà vẫn nhìn thấy nó.
            READ COMMITTED chỉ giữ snapshot <i>trong lúc</i> câu lệnh chạy, giữa các câu lệnh T1 không giữ snapshot nào.
          </p>
          <p>
            Horizon = {horizon1}, xmax 101 &lt; {horizon1}: bản này là <b>dead tuple</b>, VACUUM thu hồi chỗ để các lần INSERT/UPDATE sau dùng
            lại. (VACUUM thường không trả dung lượng về cho hệ điều hành; muốn thu nhỏ file phải <code>VACUUM FULL</code>, lệnh này khoá cả
            bảng.)
          </p>
        </>
      ) : (
        <>
          <p>
            Bản <code>An=100</code> đã bị thay bởi 101 (đã commit), nhưng snapshot của T1 (<code>xmax={snap1.xmax}</code>) vẫn nhìn thấy nó.
            Horizon = {horizon1}, xmax 101 không nhỏ hơn {horizon1}, nên VACUUM <b>phải bỏ qua</b>.
          </p>
          <p>
            Đây là cái giá của snapshot dài: một transaction mở lâu (báo cáo chạy hàng giờ, hoặc session "idle in transaction") giữ lại mọi
            phiên bản cũ của <i>cả database</i>, bảng phình to (bloat). Tìm thủ phạm bằng <code>pg_stat_activity</code> (cột{' '}
            <code>backend_xmin</code>, <code>xact_start</code>); xem tab Giải thích.
          </p>
        </>
      ),
    code: 'visibility:@vacuum',
    log: iso === 'rc' ? log.ok(`VACUUM: horizon=${horizon1}, freed An=100`) : log.warn(`VACUUM: horizon=${horizon1}, An=100 còn được T1 thấy → giữ`),
  });

  /* 10: T1 UPDATE */
  reset();
  s.focus = 't1';
  if (iso === 'rc') {
    s.t1xid = 102;
    s.clog[102] = 'running';
    s.nextXid = 103;
    const a80 = s.versions.find((x) => x.id === 'a80')!;
    a80.xmax = 102;
    s.versions.push({ id: 'a70', name: 'An', bal: 70, xmin: 102, xmax: null, gone: false });
    s.t1.push({ text: 'UPDATE An -= 10', res: '70 (xid 102)' });
    s.lock = 'Hàng An: khóa ghi bởi T1 (102)';
    s.hlVersion = ['a80', 'a70'];
    r.step({
      title: 'T1 UPDATE An = An - 10: sửa trên bản mới nhất → 70',
      note: (
        <>
          <p>
            T1 ghi lần đầu nên nhận xid 102. Khi <b>ghi</b>, READ COMMITTED không dùng snapshot cũ mà lấy <b>bản mới nhất đã commit</b> của
            hàng (<code>An=80</code>), tính lại <code>80 − 10 = 70</code>. Nếu T2 còn chưa commit, T1 sẽ phải chờ khóa ghi của T2.
          </p>
          <p className="muted">Kết quả hợp lý ở đây, nhưng lưu ý: T1 vừa đọc 100 ở lần 1 mà lại ghi dựa trên 80.</p>
        </>
      ),
      code: sql('UPDATE accounts SET balance = balance - 10'),
      log: log.os('T1 = xid 102: a80.xmax=102, insert a70'),
    });
  } else {
    s.t1state = 'error';
    s.t1.push({ text: 'UPDATE An -= 10', res: 'ERROR 40001', tone: 'danger' });
    s.hlVersion = ['a100', 'a80'];
    r.step({
      title: 'T1 UPDATE: lỗi "could not serialize access"',
      note: (
        <>
          <p>
            T1 muốn sửa hàng An dựa trên bản nó thấy (<code>An=100</code>). Nhưng bản đó đã bị một transaction khác (101) thay thế và commit
            <i> sau</i> snapshot của T1. Nếu cứ ghi <code>100 − 10 = 90</code> thì cập nhật của T2 bị mất (<b>lost update</b>).
          </p>
          <p>
            REPEATABLE READ trong Postgres từ chối: <code>ERROR: could not serialize access due to concurrent update</code> (SQLSTATE 40001).
            Ứng dụng phải ROLLBACK và <b>chạy lại cả transaction</b>.
          </p>
          <p className="muted">
            Nếu lúc đó T2 còn chưa commit, T1 sẽ đứng chờ khóa hàng: T2 commit thì T1 nhận lỗi này, T2 rollback thì T1 sửa tiếp bình thường.
            MySQL InnoDB ở REPEATABLE READ thì <b>không</b> báo lỗi: UPDATE luôn đọc bản mới nhất đã commit (80 − 10 = 70), dù SELECT trước đó
            thấy 100.
          </p>
        </>
      ),
      code: sql('UPDATE accounts SET balance = balance - 10'),
      log: log.warn('T1: ERROR 40001 could not serialize access due to concurrent update'),
    });
  }

  /* 11: T1 kết thúc */
  reset();
  s.lock = null;
  if (iso === 'rc') {
    s.clog[102] = 'committed';
    s.t1.push({ text: 'COMMIT', res: '✓', tone: 'ok' });
  } else {
    s.t1.push({ text: 'ROLLBACK', res: 'thử lại sau', tone: 'danger' });
  }
  s.t1state = 'done';
  s.snap = null;
  s.snapNote = '';
  r.step({
    title: iso === 'rc' ? 'T1 COMMIT' : 'T1 ROLLBACK, nhả snapshot',
    note:
      iso === 'rc' ? (
        <p>
          102 = committed. Bản <code>An=80</code> giờ cũng trở thành bản cũ đã bị thay. Mỗi UPDATE để lại một xác chết, chờ VACUUM.
        </p>
      ) : (
        <p>
          T1 kết thúc, snapshot <code>xmax={snap1.xmax}</code> được thả ra. Không còn ai cần nhìn thế giới "trước 101" nữa. (Ứng dụng sẽ mở
          transaction mới, đọc thấy 80 và trừ thành 70.)
        </p>
      ),
    code: iso === 'rc' ? sql('COMMIT;', 1) : sql('COMMIT;', 1),
    log: iso === 'rc' ? log.ok('T1 (102) COMMIT') : log.warn('T1 ROLLBACK'),
  });

  /* 12: VACUUM lần 2 */
  s.focus = 'vac';
  const horizon2 = s.nextXid;
  const dead2 = s.versions.filter((x) => !x.gone && x.xmax !== null && s.clog[x.xmax] === 'committed' && x.xmax < horizon2);
  for (const d of dead2) d.gone = true;
  s.vacuum = [`horizon = ${horizon2}`, dead2.length ? `dọn: ${dead2.map((d) => `${d.name}=${d.bal}`).join(', ')}` : 'không có gì để dọn'];
  r.step({
    title: `VACUUM lần 2: dọn ${dead2.map((d) => `An=${d.bal}`).join(', ') || 'không có gì'}`,
    note: (
      <p>
        Không còn snapshot nào mở, horizon = {horizon2}. Mọi phiên bản có xmax đã commit và nhỏ hơn horizon đều chết hẳn:{' '}
        {dead2.length ? (
          <>
            thu hồi <code>{dead2.map((d) => `An=${d.bal}`).join(', ')}</code>.
          </>
        ) : (
          'nhưng lần trước đã dọn hết rồi.'
        )}{' '}
        Mỗi hàng giờ chỉ còn một phiên bản sống.
      </p>
    ),
    code: 'visibility:@vacuum',
    log: log.ok(`VACUUM: horizon=${horizon2}, freed ${dead2.length}`),
  });

  /* 13: bản đọc mới */
  const snap4 = snapNow();
  v = look('T3', snap4, null);
  s.focus = null;
  s.result = { text: `T3 (mới) đọc An = ${v}`, tone: 'ok' };
  r.step({
    title: `Một transaction mới đọc An: thấy ${v}`,
    note: (
      <p>
        T3 bắt đầu sau tất cả, snapshot <code>{snapText(snap4)}</code>. Chỉ có đúng một phiên bản của An thỏa điều kiện nhìn thấy. Quy tắc
        kiểm tra luôn chỉ dựa vào xmin, xmax, snapshot và commit log: không cần khóa.
      </p>
    ),
    code: 'visibility:@visible',
    log: log.app(`T3: An=${v}`),
  });

  /* 14 */
  reset();
  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          MVCC: UPDATE = thêm phiên bản mới + đánh dấu xmax cho bản cũ. Mỗi transaction đọc qua một snapshot nên không bao giờ chờ người
          ghi. READ COMMITTED chụp snapshot mỗi câu lệnh; REPEATABLE READ chụp một lần cho cả transaction. Phiên bản cũ chỉ được VACUUM dọn
          khi không snapshot nào còn thấy nó.
        </p>
        <p>
          Đổi <b>mức cô lập</b> trong Inputs để so sánh lần đọc 3, bước VACUUM đầu tiên và câu UPDATE của T1. Tiếp theo: bài{' '}
          <a href="#/lesson/write-skew">Write skew</a> cho thấy snapshot cũng có lỗ hổng.
        </p>
      </>
    ),
    log: log.ok(iso === 'rc' ? 'RC: đọc 100, 100, 80' : 'RR: đọc 100, 100, 100; UPDATE → 40001'),
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

function Lane({ x, y, w, h, title, sub, tone, stmts, active }: { x: number; y: number; w: number; h: number; title: string; sub: string; tone: Tone; stmts: Stmt[]; active: boolean }) {
  return (
    <>
      <Box x={x} y={y} w={w} h={h} title={title} sub={sub} tone={tone} active={active} />
      <Html x={x + 10} y={y + 48} w={w - 20} h={h - 56}>
        <div style={{ fontFamily: 'var(--mono)', fontSize: 12 }}>
          {stmts.length === 0 ? (
            <div style={{ color: 'var(--muted)', fontFamily: 'var(--hand)', fontSize: 14 }}>(chưa chạy)</div>
          ) : (
            stmts.map((st, i) => (
              <div
                key={i}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  gap: 8,
                  lineHeight: '22px',
                  padding: '0 6px',
                  borderRadius: 5,
                  background: i === stmts.length - 1 && active ? 'color-mix(in srgb, var(--tone, var(--c-app)) 22%, transparent)' : 'transparent',
                  fontWeight: i === stmts.length - 1 && active ? 700 : 400,
                }}
                className={`tone-${tone}`}
              >
                <span style={{ whiteSpace: 'nowrap' }}>{st.text}</span>
                {st.res && (
                  <span style={{ whiteSpace: 'nowrap', color: st.tone ? `var(--c-${st.tone})` : 'var(--muted)' }}>→ {st.res}</span>
                )}
              </div>
            ))
          )}
        </div>
      </Html>
    </>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const iso = String(inputs.isolation ?? 'rr') === 'rc' ? 'rc' : 'rr';
  const t1sub =
    s.t1state === 'idle'
      ? 'chưa bắt đầu'
      : s.t1xid
        ? `xid ${s.t1xid}`
        : s.t1state === 'error'
          ? 'lỗi: phải rollback'
          : s.t1state === 'done'
            ? 'đã kết thúc'
            : 'chỉ đọc · chưa có xid';
  const t2sub = s.t2state === 'idle' ? 'chưa bắt đầu' : 'xid 101';

  return (
    <Stage label="Mô phỏng MVCC">
      <Label x={20} y={30} size={18} weight={700}>
        MVCC · T1 chạy {LEVEL_NAME[iso]}
      </Label>
      <Label x={940} y={30} size={14} anchor="end" tone="muted" mono>
        xid kế tiếp: {s.nextXid}
      </Label>

      <Lane x={20} y={48} w={320} h={196} title="T1 · báo cáo" sub={t1sub} tone="app" stmts={s.t1} active={s.focus === 't1'} />
      <Lane x={20} y={258} w={320} h={150} title="T2 · sửa số dư" sub={t2sub} tone="net" stmts={s.t2} active={s.focus === 't2'} />

      {s.lock && <Pill x={20} y={420} text={s.lock} tone="danger" />}
      {s.result && (
        <Html x={20} y={452} w={320} h={78}>
          <div
            className={`minitable tone-${s.result.tone}`}
            style={{ padding: '10px 12px', fontSize: 20, fontWeight: 700, textAlign: 'center', height: '100%', boxSizing: 'border-box' }}
          >
            {s.result.text}
          </div>
        </Html>
      )}

      {/* Heap */}
      <Box x={360} y={48} w={340} h={482} title="Heap: bảng accounts" sub="mỗi UPDATE thêm 1 phiên bản" tone="hw" />
      {s.versions.map((v, i) => {
        const y = 102 + i * 104;
        const chk = s.checks[v.id];
        const hl = s.hlVersion.includes(v.id);
        if (v.gone)
          return (
            <Box key={v.id} x={374} y={y} w={312} h={90} title="(chỗ trống)" sub={`đã dọn: ${v.name}=${v.bal}`} tone="muted" dashed dim />
          );
        const dead = v.xmax !== null && s.clog[v.xmax] === 'committed';
        const tone: Tone = dead ? 'muted' : v.xmax !== null ? 'kernel' : v.name === 'An' ? 'app' : 'hw';
        return (
          <g key={v.id}>
            <Box
              x={374}
              y={y}
              w={312}
              h={90}
              title={`${v.name} · balance ${v.bal}`}
              sub={`xmin ${v.xmin} · xmax ${v.xmax ?? '—'}${dead ? ' · đã bị thay' : ''}`}
              tone={tone}
              active={hl}
            >
              {chk && (
                <text x={12} y={70} fontSize={11.5} className="mono" style={{ fill: chk.ok ? 'var(--c-ok)' : 'var(--c-danger)' }}>
                  {chk.why}
                </text>
              )}
            </Box>
            {chk && (
              <Pill
                x={674 - ((chk.ok ? `${s.viewer} thấy` : `${s.viewer}: ẩn`).length * 6.7 + 14)}
                y={y + 8}
                text={chk.ok ? `${s.viewer} thấy` : `${s.viewer}: ẩn`}
                tone={chk.ok ? 'ok' : 'danger'}
                solid
              />
            )}
          </g>
        );
      })}

      {/* Commit log */}
      <Box x={720} y={48} w={220} h={150} title="Commit log" sub="trạng thái từng xid" tone="kernel" />
      <Html x={732} y={98} w={196} h={94}>
        <div style={{ fontFamily: 'var(--mono)', fontSize: 12, lineHeight: '21px' }}>
          {Object.entries(s.clog).map(([x, st]) => (
            <div key={x} style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>xid {x}</span>
              <span style={{ color: st === 'committed' ? 'var(--c-ok)' : st === 'running' ? 'var(--c-kernel)' : 'var(--c-danger)' }}>
                {st === 'committed' ? 'committed' : st === 'running' ? 'đang chạy' : 'aborted'}
              </span>
            </div>
          ))}
        </div>
      </Html>

      {/* Snapshot */}
      <Box x={720} y={212} w={220} h={196} title="Snapshot của T1" tone="dns" active={!!s.snap && s.focus === 't1'} />
      <Html x={732} y={242} w={196} h={160}>
        <div style={{ fontSize: 13, lineHeight: 1.35 }}>
          {s.snap ? (
            <>
              <div style={{ fontFamily: 'var(--mono)', fontSize: 12.5, fontWeight: 700 }}>
                xmax = {s.snap.xmax}, active = {'{'}
                {s.snap.active.join(',')}
                {'}'}
              </div>
              <div style={{ color: 'var(--muted)', margin: '2px 0 6px' }}>{s.snapNote}</div>
            </>
          ) : (
            <div style={{ color: 'var(--muted)', marginBottom: 6 }}>(không giữ snapshot nào)</div>
          )}
          <div>
            Thấy một phiên bản nếu <b>xmin</b> đã commit trước snapshot và <b>xmax</b> trống hoặc chưa commit trước snapshot.
          </div>
        </div>
      </Html>

      {/* VACUUM */}
      <Box x={720} y={422} w={220} h={108} title="VACUUM" tone="ok" active={s.focus === 'vac'} />
      <Html x={732} y={452} w={196} h={72}>
        <div style={{ fontFamily: 'var(--mono)', fontSize: 12, lineHeight: '20px' }}>
          {s.vacuum.length === 0 ? (
            <div style={{ color: 'var(--muted)', fontFamily: 'var(--hand)', fontSize: 14 }}>(chưa chạy)</div>
          ) : (
            s.vacuum.map((t, i) => <div key={i}>{t}</div>)
          )}
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần MVCC?</h2>
      <p>
        Nếu chỉ có một bản dữ liệu, người đọc phải khóa để không thấy dữ liệu đang sửa dở, và người ghi phải chờ mọi người đọc xong. Một báo
        cáo chạy 5 phút sẽ chặn mọi lệnh UPDATE trong 5 phút. MVCC giữ <b>nhiều phiên bản</b> của cùng một hàng: người ghi tạo phiên bản mới,
        người đọc tiếp tục nhìn phiên bản cũ phù hợp với snapshot của mình. Postgres, MySQL InnoDB, Oracle, SQL Server (snapshot isolation)
        đều dùng ý tưởng này, cách lưu khác nhau.
      </p>

      <h2>Cách hoạt động (kiểu Postgres)</h2>
      <ul>
        <li>
          Mỗi phiên bản hàng có <code>xmin</code> (ai tạo) và <code>xmax</code> (ai xoá/thay).
        </li>
        <li>
          <b>Snapshot</b> = (xmax, danh sách xid đang chạy). Một xid "đã xong" theo snapshot nếu nhỏ hơn xmax, không nằm trong danh sách đang
          chạy và đã commit.
        </li>
        <li>
          UPDATE = DELETE + INSERT: đặt xmax cho bản cũ, chèn bản mới. COMMIT chỉ đổi trạng thái trong commit log.
        </li>
        <li>
          VACUUM dọn các phiên bản mà không snapshot nào còn thấy được.
        </li>
      </ul>

      <h2>So sánh hai mức cô lập</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>READ COMMITTED</th>
            <th>REPEATABLE READ</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Chụp snapshot</td>
            <td>Mỗi câu lệnh</td>
            <td>Câu lệnh đầu tiên, giữ tới hết transaction</td>
          </tr>
          <tr>
            <td>Đọc lại cùng hàng</td>
            <td>Có thể ra giá trị khác (non-repeatable read)</td>
            <td>Luôn giống nhau</td>
          </tr>
          <tr>
            <td>Ghi vào hàng vừa bị người khác sửa</td>
            <td>Chờ rồi sửa trên bản mới nhất</td>
            <td>Lỗi 40001, phải chạy lại</td>
          </tr>
          <tr>
            <td>Giữ phiên bản cũ</td>
            <td>Chỉ trong lúc câu lệnh chạy</td>
            <td>Suốt transaction</td>
          </tr>
          <tr>
            <td>Mặc định ở</td>
            <td>Postgres, Oracle, SQL Server</td>
            <td>MySQL InnoDB (cách hiện thực khác)</td>
          </tr>
        </tbody>
      </table>

      <h2>MySQL InnoDB làm khác thế nào</h2>
      <ul>
        <li>
          InnoDB sửa hàng <b>tại chỗ</b> và chép bản cũ vào <b>undo log</b>; người đọc cần bản cũ thì dựng lại từ undo. Không có VACUUM, thay
          vào đó là <i>purge thread</i> dọn undo. Transaction dài làm undo phình (theo dõi <code>History list length</code> trong{' '}
          <code>SHOW ENGINE INNODB STATUS</code>), đúng vấn đề tương tự Postgres.
        </li>
        <li>
          Ở REPEATABLE READ, SELECT thường đọc theo snapshot, nhưng UPDATE/DELETE và <code>SELECT … FOR UPDATE</code> đọc <b>bản mới nhất</b>{' '}
          và khoá hàng (kèm gap lock). Không có lỗi 40001 như Postgres, nên mẫu "SELECT rồi UPDATE theo giá trị đã đọc" ở ứng dụng vẫn có thể
          mất cập nhật.
        </li>
      </ul>

      <h2>Chọn mức cô lập trong thực tế</h2>
      <ul>
        <li>
          <b>READ COMMITTED</b> (mặc định Postgres) đủ cho phần lớn API CRUD, miễn là: cập nhật bằng biểu thức nguyên tử (
          <code>SET balance = balance - 10</code>), dùng <code>SELECT … FOR UPDATE</code> khi đọc-rồi-ghi, và để ràng buộc (UNIQUE, CHECK,
          FK) giữ bất biến.
        </li>
        <li>
          <b>REPEATABLE READ</b> cho báo cáo/export cần một ảnh nhất quán qua nhiều câu lệnh (khai báo thêm <code>READ ONLY</code>), hoặc
          logic chấp nhận retry 40001.
        </li>
        <li>
          <b>SERIALIZABLE</b> khi bất biến trải nhiều hàng mà khó khoá đúng (bài <a href="#/lesson/write-skew">Write skew</a>). Bắt buộc có
          vòng retry.
        </li>
        <li>
          Mức mặc định đặt cho cả DB bằng <code>default_transaction_isolation</code>, nhưng nên khai báo rõ ở từng transaction cần mức cao
          hơn.
        </li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Transaction mở quá lâu</b> ("idle in transaction": code mở transaction rồi đi gọi API khác, hoặc quên commit): VACUUM không dọn
          được gì, bảng và index phình to, truy vấn chậm dần. Đặt <code>idle_in_transaction_session_timeout</code> và{' '}
          <code>statement_timeout</code>; đừng giữ transaction trong lúc chờ mạng. Ngoài transaction dài, replication slot bị bỏ quên,
          prepared transaction (2PC) treo và <code>hot_standby_feedback</code> từ replica cũng giữ horizon lại.
        </li>
        <li>
          <b>Mỗi UPDATE là một phiên bản mới.</b> Bảng bị UPDATE liên tục (counter, last_seen) sinh dead tuple rất nhanh. Giảm{' '}
          <code>fillfactor</code> để còn chỗ cho HOT update (bản mới nằm cùng trang, không thêm mục index) và chỉnh autovacuum riêng cho bảng
          đó.
        </li>
        <li>
          <b>Tắt hoặc làm chậm autovacuum.</b> Ngoài bloat, xid 32-bit sẽ quay vòng: Postgres phải "freeze" hàng cũ định kỳ. Autovacuum bị
          chặn quá lâu thì database có thể buộc phải dừng nhận ghi để chống wraparound.
        </li>
        <li>
          <b>Nghĩ REPEATABLE READ là an toàn tuyệt đối.</b> Ở Postgres nó chặn lost update trên cùng hàng (bằng lỗi 40001), nhưng không chặn{' '}
          <a href="#/lesson/write-skew">write skew</a> khi hai transaction sửa hai hàng khác nhau.
        </li>
        <li>
          <b>Không retry lỗi 40001.</b> Ở REPEATABLE READ và SERIALIZABLE, lỗi này là chuyện bình thường; code phải chạy lại cả transaction.
        </li>
        <li>
          <b>Đọc-sửa-ghi ở tầng ứng dụng</b> (<code>SELECT</code> rồi <code>UPDATE ... SET balance = 90</code>) ở READ COMMITTED: có thể mất
          cập nhật. Dùng <code>SET balance = balance - 10</code> hoặc <code>SELECT ... FOR UPDATE</code>.
        </li>
      </ul>

      <h2>Tự quan sát trong Postgres</h2>
      <pre>
        <code>{`SHOW transaction_isolation;                     -- mức của transaction hiện tại
SELECT xmin, xmax, ctid, * FROM accounts;      -- xem cột ẩn
SELECT pg_current_xact_id();                    -- xid hiện tại (bản cũ: txid_current())
SELECT pg_current_snapshot();                   -- snapshot: xmin:xmax:xip_list

-- Dead tuple và lần autovacuum gần nhất
SELECT relname, n_live_tup, n_dead_tup, last_autovacuum
FROM pg_stat_user_tables ORDER BY n_dead_tup DESC LIMIT 10;

-- Transaction nào đang giữ horizon (chặn VACUUM)?
SELECT pid, usename, state, now() - xact_start AS tx_age,
       age(backend_xmin) AS xmin_age, left(query, 60) AS query
FROM pg_stat_activity
WHERE backend_xmin IS NOT NULL
ORDER BY age(backend_xmin) DESC LIMIT 5;

-- Ai đang chờ khóa của ai? (UPDATE cùng hàng phải chờ)
SELECT pid, pg_blocking_pids(pid) AS blocked_by, wait_event_type, left(query, 60)
FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid)) > 0;
SELECT locktype, relation::regclass, mode, granted, pid FROM pg_locks WHERE NOT granted;

-- Xem VACUUM thực sự dọn được gì
VACUUM (VERBOSE) accounts;
-- "... are dead but not yet removable" = còn snapshot cũ giữ lại`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'mvcc',
  section: 'db',
  order: 508,
  level: 'Middle',
  title: 'MVCC: đọc không chặn ghi',
  short: 'MVCC',
  summary: 'Mỗi transaction thấy một snapshot riêng nhờ nhiều phiên bản của cùng một hàng.',
  code: [
    { name: 'session.sql', lang: 'sql', source: SQL, caption: 'Hai transaction chạy xen kẽ' },
    { name: 'visibility', lang: 'go', source: '', variants: VIS, caption: 'Database quyết định "phiên bản nào nhìn thấy được" thế nào' },
  ],
  inputs: [
    {
      key: 'isolation',
      label: 'Mức cô lập của T1',
      type: 'select',
      options: [
        { value: 'rc', label: 'READ COMMITTED: snapshot mỗi câu lệnh' },
        { value: 'rr', label: 'REPEATABLE READ: một snapshot cho cả transaction' },
      ],
    },
  ],
  defaults: { isolation: 'rr' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'T1 / phiên bản sống của An' },
    { tone: 'net', label: 'T2' },
    { tone: 'kernel', label: 'Phiên bản đang bị thay (xmax chưa commit) / commit log' },
    { tone: 'muted', label: 'Phiên bản đã bị thay (chờ VACUUM)' },
    { tone: 'dns', label: 'Snapshot' },
  ],
};

export default lesson;
