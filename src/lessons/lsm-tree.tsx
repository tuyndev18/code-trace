import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

interface Entry {
  k: string;
  /** null = tombstone (bia mộ: đánh dấu đã xoá). */
  v: number | null;
  seq: number;
}

interface SST {
  id: string;
  level: 0 | 1;
  entries: Entry[];
  bloom: number[];
}

type Op = { op: 'put'; k: string; v: number } | { op: 'del'; k: string } | { op: 'get'; k: string } | { op: 'compact' };

type Check = 'skip' | 'hit' | 'miss' | 'tomb' | 'merge';

interface S {
  opIdx: number;
  results: Record<number, string>;
  seq: number;
  wal: { seq: number; text: string }[];
  mem: Entry[];
  imm: Entry[] | null;
  l0: SST[];
  l1: SST[];
  probe: { key: string; at: string; layers: { text: string; tone: Tone }[]; caption?: string } | null;
  /** Kết quả kiểm tra trên từng thành phần trong lần GET hiện tại. */
  check: Record<string, Check>;
  /** Bit bloom đang được dò. */
  probeBits: number[];
  hlKey: string | null;
  active: string[];
  diskReads: number;
  bloomSkips: number;
  walOn: boolean;
}

const MEM_LIMIT = 4;
const BLOOM_M = 16;

const WORKLOADS: Record<string, Op[]> = {
  mixed: [
    { op: 'put', k: 'an', v: 10 },
    { op: 'put', k: 'binh', v: 7 },
    { op: 'put', k: 'chi', v: 3 },
    { op: 'put', k: 'an', v: 12 },
    { op: 'put', k: 'dung', v: 5 },
    { op: 'put', k: 'em', v: 8 },
    { op: 'del', k: 'binh' },
    { op: 'put', k: 'chi', v: 9 },
    { op: 'put', k: 'an', v: 15 },
    { op: 'get', k: 'chi' },
    { op: 'get', k: 'dung' },
    { op: 'get', k: 'binh' },
    { op: 'get', k: 'giang' },
    { op: 'compact' },
    { op: 'get', k: 'binh' },
  ],
  overwrite: [
    { op: 'put', k: 'an', v: 1 },
    { op: 'put', k: 'binh', v: 5 },
    { op: 'put', k: 'an', v: 2 },
    { op: 'put', k: 'chi', v: 4 },
    { op: 'put', k: 'an', v: 3 },
    { op: 'put', k: 'dung', v: 2 },
    { op: 'put', k: 'an', v: 4 },
    { op: 'put', k: 'binh', v: 6 },
    { op: 'put', k: 'an', v: 5 },
    { op: 'put', k: 'em', v: 1 },
    { op: 'put', k: 'chi', v: 7 },
    { op: 'get', k: 'an' },
    { op: 'get', k: 'dung' },
    { op: 'compact' },
    { op: 'get', k: 'dung' },
  ],
  miss: [
    { op: 'put', k: 'an', v: 1 },
    { op: 'put', k: 'binh', v: 2 },
    { op: 'put', k: 'chi', v: 3 },
    { op: 'put', k: 'dung', v: 4 },
    { op: 'put', k: 'em', v: 5 },
    { op: 'put', k: 'giang', v: 6 },
    { op: 'put', k: 'hoa', v: 7 },
    { op: 'put', k: 'khoa', v: 8 },
    { op: 'get', k: 'xuan' },
    { op: 'get', k: 'lan' },
    { op: 'get', k: 'yen' },
    { op: 'get', k: 'hoa' },
  ],
};

const WL_NAME: Record<string, string> = {
  mixed: 'ghi, xoá, đọc, compaction',
  overwrite: 'ghi đè cùng khóa',
  miss: 'đọc khóa không tồn tại',
};

function bloomBits(k: string): number[] {
  let a = 0;
  let b = 7;
  for (const ch of k) {
    const c = ch.charCodeAt(0);
    a = (a * 31 + c) % 9973;
    b = (b * 17 + c * 3) % 9973;
  }
  const x = a % BLOOM_M;
  let y = b % BLOOM_M;
  if (x === y) y = (y + 5) % BLOOM_M;
  return [x, y];
}

const LSM: CodeFile['variants'] = {
  go: {
    file: 'lsm.go',
    source: `// lsm.go: LSM tree rút gọn: put, delete, flush, get, compact
const memtableLimit = 4 «limit»

func (db *DB) Put(key string, value []byte) {
	db.wal.Append(db.nextSeq(), key, value) // 1. ghi log tuần tự + fsync «wal»
	db.memtable.Set(key, value) // 2. ghi vào map có thứ tự trong RAM «memtable»
	if db.memtable.Len() >= memtableLimit {
		db.flush()
	}
}

func (db *DB) Delete(key string) {
	db.Put(key, Tombstone) // xoá = ghi một "bia mộ" «tombstone»
}

func (db *DB) flush() {
	imm := db.memtable.Freeze() // memtable cũ thành chỉ đọc «freeze»
	db.memtable = NewSortedMap() // ghi mới vào memtable mới «freeze»
	sst := writeSSTable(imm, true) // ghi tuần tự 1 file đã sắp xếp, kèm bloom «write-sst»
	db.level0 = append([]*SSTable{sst}, db.level0...) // file mới nhất đứng đầu «write-sst»
	db.wal.Truncate(imm.MaxSeq) // dữ liệu đã nằm an toàn trong SST «write-sst»
}

func (db *DB) Get(key string) ([]byte, bool) {
	if v, ok := db.memtable.Get(key); ok { // 1. RAM trước «get-mem»
		return valueOrNone(v) «get-mem-hit»
	}
	for _, sst := range append(db.level0, db.level1...) { // 2. từ mới tới cũ
		if !sst.Bloom.MightContain(key) { «bloom»
			continue // chắc chắn không có: khỏi đọc đĩa «bloom»
		} «bloom»
		if e, ok := sst.Read(key); ok { // 1 lần đọc đĩa «read»
			return valueOrNone(e) // tombstone → "không tồn tại" «found»
		}
	}
	return nil, false «miss»
}

func (db *DB) Compact() {
	merged := mergeSorted(append(db.level0, db.level1...)) // bản có seq lớn nhất thắng «merge»
	live := slices.DeleteFunc(merged, func(e Entry) bool { return e.IsTombstone() }) «rewrite»
	db.level1 = []*SSTable{writeSSTable(live, true)} «rewrite»
	db.level0 = nil // xoá các file cũ «rewrite»
}
`,
  },
  node: {
    file: 'lsm.ts',
    source: `// lsm.ts: LSM tree rút gọn: put, delete, flush, get, compact
const MEMTABLE_LIMIT = 4; «limit»

function put(key: string, value: Value) {
  wal.append(nextSeq(), key, value); // 1. ghi log tuần tự + fsync «wal»
  memtable.set(key, value); // 2. ghi vào map có thứ tự trong RAM «memtable»
  if (memtable.size >= MEMTABLE_LIMIT) flush();
}

function del(key: string) {
  put(key, TOMBSTONE); // xoá = ghi một "bia mộ" «tombstone»
}

function flush() {
  const imm = memtable.freeze(); // memtable cũ thành chỉ đọc «freeze»
  memtable = new SortedMap(); // ghi mới vào memtable mới «freeze»
  const sst = writeSSTable(imm, { bloom: true }); // ghi tuần tự 1 file đã sắp xếp «write-sst»
  level0.unshift(sst); // file mới nhất đứng đầu «write-sst»
  wal.truncate(imm.maxSeq); // dữ liệu đã nằm an toàn trong SST «write-sst»
}

function get(key: string): Value | undefined {
  if (memtable.has(key)) // 1. RAM trước «get-mem»
    return valueOrUndefined(memtable.get(key)); «get-mem-hit»
  for (const sst of [...level0, ...level1]) { // 2. từ mới tới cũ
    if (!sst.bloom.mightContain(key)) «bloom»
      continue; // chắc chắn không có: khỏi đọc đĩa «bloom»
    const e = sst.read(key); // 1 lần đọc đĩa «read»
    if (e !== undefined)
      return valueOrUndefined(e); // tombstone → "không tồn tại" «found»
  }
  return undefined; «miss»
}

function compact() {
  const merged = mergeSorted([...level0, ...level1]); // bản có seq lớn nhất thắng «merge»
  const live = merged.filter((e) => e.value !== TOMBSTONE); «rewrite»
  level1 = [writeSSTable(live, { bloom: true })]; «rewrite»
  level0 = []; // xoá các file cũ «rewrite»
}
`,
  },
  java: {
    file: 'LsmTree.java',
    source: `// LsmTree.java: LSM tree rút gọn: put, delete, flush, get, compact
static final int MEMTABLE_LIMIT = 4; «limit»

void put(String key, byte[] value) {
  wal.append(nextSeq(), key, value); // 1. ghi log tuần tự + fsync «wal»
  memtable.put(key, value); // 2. ghi vào map có thứ tự trong RAM «memtable»
  if (memtable.size() >= MEMTABLE_LIMIT) flush();
}

void delete(String key) {
  put(key, TOMBSTONE); // xoá = ghi một "bia mộ" «tombstone»
}

void flush() {
  Memtable imm = memtable.freeze(); // memtable cũ thành chỉ đọc «freeze»
  memtable = new Memtable(); // ghi mới vào memtable mới (bên trong là TreeMap) «freeze»
  SSTable sst = SSTable.write(imm, true); // ghi tuần tự 1 file đã sắp xếp, kèm bloom «write-sst»
  level0.addFirst(sst); // file mới nhất đứng đầu «write-sst»
  wal.truncate(imm.maxSeq()); // dữ liệu đã nằm an toàn trong SST «write-sst»
}

Optional<byte[]> get(String key) {
  if (memtable.containsKey(key)) // 1. RAM trước «get-mem»
    return valueOrEmpty(memtable.get(key)); «get-mem-hit»
  for (SSTable sst : concat(level0, level1)) { // 2. từ mới tới cũ
    if (!sst.bloom().mightContain(key)) «bloom»
      continue; // chắc chắn không có: khỏi đọc đĩa «bloom»
    byte[] e = sst.read(key); // 1 lần đọc đĩa «read»
    if (e != null)
      return valueOrEmpty(e); // tombstone → "không tồn tại" «found»
  }
  return Optional.empty(); «miss»
}

void compact() {
  List<Entry> merged = mergeSorted(concat(level0, level1)); // bản có seq lớn nhất thắng «merge»
  List<Entry> live = merged.stream().filter(e -> e.value() != TOMBSTONE).toList(); «rewrite»
  level1 = List.of(SSTable.write(live, true)); «rewrite»
  level0.clear(); // xoá các file cũ «rewrite»
}
`,
  },
  csharp: {
    file: 'LsmTree.cs',
    source: `// LsmTree.cs: LSM tree rút gọn: put, delete, flush, get, compact
const int MemtableLimit = 4; «limit»

void Put(string key, byte[] value) {
    wal.Append(NextSeq(), key, value); // 1. ghi log tuần tự + fsync «wal»
    memtable[key] = value; // 2. ghi vào map có thứ tự trong RAM «memtable»
    if (memtable.Count >= MemtableLimit) Flush();
}

void Delete(string key) => Put(key, Tombstone); // xoá = ghi một "bia mộ" «tombstone»

void Flush() {
    var imm = memtable.Freeze(); // memtable cũ thành chỉ đọc «freeze»
    memtable = new Memtable(); // ghi mới vào memtable mới (bên trong là SortedDictionary) «freeze»
    var sst = SSTable.Write(imm, bloom: true); // ghi tuần tự 1 file đã sắp xếp «write-sst»
    level0.Insert(0, sst); // file mới nhất đứng đầu «write-sst»
    wal.Truncate(upTo: imm.MaxSeq); // dữ liệu đã nằm an toàn trong SST «write-sst»
}

byte[]? Get(string key) {
    if (memtable.TryGetValue(key, out var v)) // 1. RAM trước «get-mem»
        return ValueOrNull(v); «get-mem-hit»
    foreach (var sst in level0.Concat(level1)) { // 2. từ mới tới cũ
        if (!sst.Bloom.MightContain(key)) «bloom»
            continue; // chắc chắn không có: khỏi đọc đĩa «bloom»
        var e = sst.Read(key); // 1 lần đọc đĩa «read»
        if (e is not null)
            return ValueOrNull(e); // tombstone → "không tồn tại" «found»
    }
    return null; «miss»
}

void Compact() {
    var merged = MergeSorted(level0.Concat(level1)); // bản có seq lớn nhất thắng «merge»
    var live = merged.Where(e => e.Value != Tombstone).ToList(); «rewrite»
    level1 = [SSTable.Write(live, bloom: true)]; «rewrite»
    level0.Clear(); // xoá các file cũ «rewrite»
}
`,
  },
  rust: {
    file: 'lsm.rs',
    source: `// lsm.rs: LSM tree rút gọn: put, delete, flush, get, compact
const MEMTABLE_LIMIT: usize = 4; «limit»

impl Lsm {
    fn put(&mut self, key: &str, value: Value) -> io::Result<()> {
        let seq = self.next_seq(); «wal»
        self.wal.append(seq, key, &value)?; // 1. ghi log tuần tự + fsync «wal»
        self.memtable.insert(key.to_owned(), value); // 2. ghi vào map có thứ tự trong RAM «memtable»
        if self.memtable.len() >= MEMTABLE_LIMIT { self.flush()?; }
        Ok(())
    }

    fn delete(&mut self, key: &str) -> io::Result<()> {
        self.put(key, Value::Tombstone) // xoá = ghi một "bia mộ" «tombstone»
    }

    fn flush(&mut self) -> io::Result<()> {
        // lấy memtable cũ ra (chỉ đọc), để lại một memtable mới rỗng «freeze»
        let imm = std::mem::take(&mut self.memtable); «freeze»
        let sst = SsTable::write(&imm, true)?; // ghi tuần tự 1 file đã sắp xếp, kèm bloom «write-sst»
        self.level0.insert(0, sst); // file mới nhất đứng đầu «write-sst»
        self.wal.truncate(imm.max_seq)?; // dữ liệu đã nằm an toàn trong SST «write-sst»
        Ok(())
    }

    fn get(&self, key: &str) -> Option<Bytes> {
        if let Some(v) = self.memtable.get(key) { // 1. RAM trước «get-mem»
            return v.live(); // Tombstone → None «get-mem-hit»
        }
        for sst in self.level0.iter().chain(&self.level1) { // 2. từ mới tới cũ
            if !sst.bloom.might_contain(key) { «bloom»
                continue; // chắc chắn không có: khỏi đọc đĩa «bloom»
            } «bloom»
            if let Some(e) = sst.read(key) { // 1 lần đọc đĩa «read»
                return e.live(); // tombstone → "không tồn tại" «found»
            }
        }
        None «miss»
    }

    fn compact(&mut self) -> io::Result<()> {
        let merged = merge_sorted(self.level0.iter().chain(&self.level1)); // bản có seq lớn nhất thắng «merge»
        let live: Vec<_> = merged.into_iter().filter(|e| !e.is_tombstone()).collect(); «rewrite»
        self.level1 = vec![SsTable::write(&live, true)?]; «rewrite»
        self.level0.clear(); // xoá các file cũ «rewrite»
        Ok(())
    }
}
`,
  },
};

function opText(o: Op): string {
  if (o.op === 'put') return `PUT ${o.k}=${o.v}`;
  if (o.op === 'del') return `DEL ${o.k}`;
  if (o.op === 'get') return `GET ${o.k}`;
  return 'COMPACT';
}

const fmt = (e: Entry) => `${e.k}=${e.v === null ? '†' : e.v}`;

function build(inputs: Record<string, unknown>) {
  const wl = String(inputs.workload ?? 'mixed');
  const ops = WORKLOADS[wl] ?? WORKLOADS.mixed;
  const useBloom = inputs.bloom !== false;
  let sstCounter = 0;

  const r = recorder<S>({
    opIdx: -1,
    results: {},
    seq: 0,
    wal: [],
    mem: [],
    imm: null,
    l0: [],
    l1: [],
    probe: null,
    check: {},
    probeBits: [],
    hlKey: null,
    active: [],
    diskReads: 0,
    bloomSkips: 0,
    walOn: false,
  });
  const s = r.state;
  const clear = () => {
    s.check = {};
    s.probeBits = [];
    s.hlKey = null;
    s.active = [];
    s.probe = null;
    s.walOn = false;
  };

  r.step({
    title: `LSM tree: memtable giữ tối đa ${MEM_LIMIT} khóa`,
    note: (
      <>
        <p>
          B+ tree sửa dữ liệu <b>tại chỗ</b>: mỗi lần ghi là tìm trang, sửa, ghi lại trang đó, tức là ghi ngẫu nhiên. LSM tree (Log-Structured
          Merge tree) làm ngược lại: <b>không bao giờ sửa file đã ghi</b>. Mọi lần ghi đi vào RAM trước, rồi được xả xuống đĩa thành file
          mới, ghi tuần tự. Ghi tuần tự nhanh hơn ghi ngẫu nhiên rất nhiều, nhất là trên ổ HDD và cả SSD.
        </p>
        <p className="muted">
          Chính xác hơn: B+ tree trong PostgreSQL/InnoDB cũng chỉ fsync WAL lúc commit; phần ngẫu nhiên là việc ghi lại cả trang (8–16 KB)
          xuống đĩa sau đó, dù chỉ sửa vài byte. LSM thay việc đó bằng các lần ghi tuần tự cả file lớn.
        </p>
        <p>
          Workload: <b>{WL_NAME[wl]}</b>. Bloom filter: <b>{useBloom ? 'bật' : 'tắt'}</b>. Hãy để ý hai bộ đếm góc phải: số lần đọc đĩa
          và số file được bloom filter cho bỏ qua.
        </p>
      </>
    ),
    code: 'lsm:@limit',
    log: log.app(`workload=${wl}, memtable limit=${MEM_LIMIT}, bloom=${useBloom ? 'on' : 'off'}`),
  });

  let firstPut = true;

  const doFlush = () => {
    clear();
    s.imm = s.mem;
    s.mem = [];
    s.active = ['imm'];
    r.step({
      title: 'Memtable đầy: đóng băng thành immutable',
      note: (
        <p>
          Memtable đã có {MEM_LIMIT} khóa. Nó được <b>đóng băng</b> (chỉ đọc) và một memtable trống mới thay chỗ ngay lập tức, nên các lệnh
          ghi tiếp theo không phải chờ. Việc ghi xuống đĩa diễn ra ở thread nền.
        </p>
      ),
      code: 'lsm:@freeze',
      log: log.os('memtable full → immutable, new memtable'),
    });
    const imm = s.imm!;
    const sst: SST = {
      id: `SST-${++sstCounter}`,
      level: 0,
      entries: [...imm],
      bloom: [...new Set(imm.flatMap((e) => bloomBits(e.k)))],
    };
    s.l0.unshift(sst);
    s.imm = null;
    const maxSeq = Math.max(...imm.map((e) => e.seq));
    const dropped = s.wal.filter((w) => w.seq <= maxSeq).length;
    s.wal = s.wal.filter((w) => w.seq > maxSeq);
    s.active = [sst.id];
    r.step({
      title: `Flush: ghi ${sst.id} xuống L0, cắt bớt WAL`,
      note: (
        <>
          <p>
            Các khóa vốn đã sắp xếp trong memtable, nên ghi ra một file <b>SSTable</b> (Sorted String Table) chỉ là một lần ghi tuần tự.
            Kèm theo file là một <b>bloom filter</b> ({BLOOM_M} bit ở đây): mỗi khóa bật 2 bit theo 2 hàm băm.
          </p>
          <p>
            Dữ liệu giờ đã nằm bền vững trong {sst.id}, nên {dropped} bản ghi WAL tương ứng bị xoá. WAL chỉ cần giữ những gì còn ở RAM.
          </p>
        </>
      ),
      code: 'lsm:@write-sst',
      log: [log.os(`flush → ${sst.id} (${sst.entries.length} keys, sequential write)`), log.os(`WAL truncate ≤ seq ${maxSeq}`)],
    });
  };

  const readEntry = (sst: SST, k: string) => sst.entries.find((e) => e.k === k) ?? null;

  ops.forEach((o, idx) => {
    s.opIdx = idx;
    clear();

    if (o.op === 'put' || o.op === 'del') {
      const v = o.op === 'put' ? o.v : null;
      const seq = ++s.seq;
      const text = o.op === 'put' ? `#${seq} put ${o.k}=${o.v}` : `#${seq} del ${o.k}`;
      const label = o.op === 'put' ? `PUT ${o.k}=${o.v}` : `DEL ${o.k}`;
      const tone: Tone = o.op === 'put' ? 'app' : 'danger';
      const wasFirst = firstPut;
      if (firstPut) {
        firstPut = false;
        s.wal.push({ seq, text });
        s.walOn = true;
        s.active = ['wal'];
        s.probe = { key: `w${idx}`, at: 'wal', layers: [{ text: label, tone }] };
        r.step({
          title: `${label}: bước 1, nối vào WAL`,
          note: (
            <>
              <p>
                Trước tiên bản ghi được <b>nối vào cuối</b> Write-Ahead Log trên đĩa rồi <code>fsync</code>. Nối vào cuối file là thao tác ghi
                tuần tự, rất rẻ. Nhờ WAL, nếu máy mất điện thì những gì đang nằm trong RAM vẫn dựng lại được (bài{' '}
                <a href="#/lesson/wal-recovery">WAL & recovery</a>).
              </p>
              <p className="muted">Mỗi bản ghi có một số thứ tự seq tăng dần. seq lớn hơn = mới hơn.</p>
            </>
          ),
          code: 'lsm:@wal',
          log: log.os(`WAL append ${text}`),
        });
        s.walOn = false;
      } else {
        s.wal.push({ seq, text });
        s.walOn = true;
      }
      const ex = s.mem.find((e) => e.k === o.k);
      if (ex) {
        ex.v = v;
        ex.seq = seq;
      } else {
        s.mem.push({ k: o.k, v, seq });
        s.mem.sort((a, b) => (a.k < b.k ? -1 : 1));
      }
      s.hlKey = o.k;
      s.active = ['mem'];
      s.probe = { key: `w${idx}`, at: 'mem', layers: [{ text: label, tone }] };
      s.results[idx] = 'ok';
      r.step({
        title:
          o.op === 'del'
            ? `DEL ${o.k}: ghi một tombstone`
            : ex
              ? `PUT ${o.k}=${o.v}: ghi đè ngay trong memtable`
              : `PUT ${o.k}=${o.v}: WAL rồi memtable`,
        note:
          o.op === 'del' ? (
            <>
              <p>
                SSTable cũ là bất biến, không thể vào đó xoá <code>{o.k}</code>. Thay vào đó ta <b>ghi thêm</b> một bản ghi đặc biệt:{' '}
                <b>tombstone</b> (†, "bia mộ"). Khi đọc, gặp tombstone trước nghĩa là khóa đã bị xoá, kể cả khi file cũ hơn vẫn còn giá trị.
              </p>
              <p className="muted">Xoá trong LSM tốn thêm chỗ, không giải phóng chỗ. Chỗ chỉ được thu hồi khi compaction.</p>
            </>
          ) : ex ? (
            <p>
              <code>{o.k}</code> đã có trong memtable nên giá trị cũ bị thay ngay trong RAM. WAL vẫn giữ cả hai bản ghi (log chỉ nối thêm),
              nhưng SSTable sắp tạo sẽ chỉ có bản mới nhất. Memtable hấp thụ các lần ghi đè dồn dập.
            </p>
          ) : (
            <p>
              Ghi WAL (tuần tự) rồi chèn vào memtable: một cấu trúc có thứ tự trong RAM (skiplist hoặc cây đỏ đen). Lệnh ghi trả về{' '}
              <b>thành công ngay</b>, không phải tìm hay sửa trang nào trên đĩa. Đó là lý do LSM ghi nhanh.
            </p>
          ),
        code: o.op === 'del' ? 'lsm:@tombstone' : wasFirst ? 'lsm:@memtable' : 'lsm:@wal,@memtable',
        log: log.app(`${text} → memtable (${s.mem.length}/${MEM_LIMIT})`),
      });
      if (s.mem.length >= MEM_LIMIT) doFlush();
      return;
    }

    if (o.op === 'get') {
      const k = o.k;
      const label = `GET ${k}`;
      const bits = bloomBits(k);
      s.active = ['mem'];
      s.probe = { key: `g${idx}`, at: 'mem', layers: [{ text: label, tone: 'kernel' }] };
      const m = s.mem.find((e) => e.k === k);
      if (m) {
        s.check.mem = m.v === null ? 'tomb' : 'hit';
        s.hlKey = k;
        s.results[idx] = m.v === null ? 'không có' : String(m.v);
        r.step({
          title: `${label}: có trong memtable`,
          note: <p>Tìm thấy ngay trong RAM, không tốn lần đọc đĩa nào. Memtable luôn chứa dữ liệu mới nhất.</p>,
          code: 'lsm:@get-mem,@get-mem-hit',
          log: log.ok(`get ${k} → memtable hit`),
        });
        return;
      }
      s.check.mem = 'miss';
      r.step({
        title: `${label}: memtable không có`,
        note: (
          <p>
            Bước 1 luôn là RAM: memtable chứa các lần ghi mới nhất. Không có <code>{k}</code> ở đây, nên phải xuống đĩa và xem các SSTable theo
            thứ tự <b>từ mới tới cũ</b>: L0 (file mới nhất bên trái), rồi L1. Tìm thấy ở file nào trước thì đó là giá trị mới nhất.
          </p>
        ),
        code: 'lsm:@get-mem',
        log: log.os(`get ${k}: memtable miss`),
      });

      const tables = [...s.l0, ...s.l1];
      let answer: string | null = null;
      for (const t of tables) {
        s.active = [t.id];
        s.probe = { key: `g${idx}`, at: t.id, layers: [{ text: label, tone: 'kernel' }] };
        s.probeBits = bits;
        const maybe = bits.every((b) => t.bloom.includes(b));
        if (useBloom && !maybe) {
          s.check[t.id] = 'skip';
          s.bloomSkips++;
          const off = bits.filter((b) => !t.bloom.includes(b));
          r.step({
            title: `${t.id}: bloom filter nói "chắc chắn không có"`,
            note: (
              <p>
                Băm <code>{k}</code> ra bit {bits.join(' và ')}. Bit {off.join(', ')} của {t.id} đang tắt, mà nếu <code>{k}</code> từng được
                ghi vào file này thì cả hai bit phải bật. Vậy <b>chắc chắn không có</b>: bỏ qua file mà không tốn lần đọc đĩa nào. Bloom filter
                nằm sẵn trong RAM.
              </p>
            ),
            code: 'lsm:@bloom',
            log: log.ok(`${t.id}: bloom → skip`),
          });
          continue;
        }
        s.diskReads++;
        const e = readEntry(t, k);
        if (!e) {
          s.check[t.id] = 'miss';
          r.step({
            title: useBloom ? `${t.id}: bloom nói "có thể có", đọc đĩa mà không thấy` : `${t.id}: không có bloom, phải đọc đĩa`,
            note: useBloom ? (
              <p>
                Bit {bits.join(' và ')} đều đang bật, nhưng là do các khóa <i>khác</i> bật. Đây là <b>dương tính giả</b> (false positive):
                bloom filter chỉ có thể nói "chắc chắn không" hoặc "có thể có", không bao giờ nói sai theo chiều "không". Lần đọc đĩa này
                phí công. Bloom filter thật dùng ~10 bit mỗi khóa để tỉ lệ dương tính giả còn khoảng 1%.
              </p>
            ) : (
              <p>
                Không có bloom filter thì cách duy nhất để biết <code>{k}</code> có trong {t.id} hay không là đọc index của file và trang dữ
                liệu: <b>1 lần đọc đĩa</b>, và lần này không thấy gì.
              </p>
            ),
            code: 'lsm:@read',
            log: log.warn(`${t.id}: disk read, ${k} not here${useBloom ? ' (false positive)' : ''}`),
          });
          continue;
        }
        s.hlKey = k;
        if (e.v === null) {
          s.check[t.id] = 'tomb';
          answer = 'không có';
          s.results[idx] = 'không có (†)';
          const older = tables.slice(tables.indexOf(t) + 1).some((x) => readEntry(x, k));
          r.step({
            title: `${t.id}: gặp tombstone của ${k}, trả về "không tồn tại"`,
            note: (
              <p>
                Đọc đĩa thấy <code>{k}=†</code>. Đây là bản mới nhất của <code>{k}</code> và nó nói khóa đã bị xoá, nên dừng ngay và trả về
                "không có".{' '}
                {older ? (
                  <>
                    File cũ hơn vẫn còn giá trị cũ của <code>{k}</code>, nhưng ta <b>không được</b> nhìn xuống đó. Thiếu tombstone, dữ liệu đã
                    xoá sẽ "sống lại".
                  </>
                ) : null}
              </p>
            ),
            code: 'lsm:@found',
            log: log.warn(`${t.id}: ${k} → tombstone → not found`),
          });
        } else {
          s.check[t.id] = 'hit';
          answer = String(e.v);
          s.results[idx] = String(e.v);
          r.step({
            title: `${t.id}: tìm thấy ${k}=${e.v}`,
            note: (
              <p>
                Đọc đĩa thấy <code>{fmt(e)}</code>. Vì đi từ mới tới cũ, bản đầu tiên tìm thấy chắc chắn là mới nhất, không cần xem các file
                còn lại. Tổng số lần đọc đĩa cho lệnh này: tính trong bộ đếm góc phải.
              </p>
            ),
            code: 'lsm:@found',
            log: log.ok(`get ${k} → ${e.v} (${t.id})`),
          });
        }
        break;
      }
      if (answer === null) {
        s.results[idx] = 'không có';
        s.active = [];
        s.probe = { key: `g${idx}`, at: 'end', layers: [{ text: `${k}: không có`, tone: 'muted' }] };
        r.step({
          title: `${label}: không có ở đâu cả`,
          note: (
            <p>
              Đã xem hết memtable và mọi SSTable. Với khóa không tồn tại, LSM phải hỏi <b>mọi</b> file: đây là điểm yếu của nó.{' '}
              {useBloom
                ? 'Bloom filter cứu phần lớn trường hợp: chỉ những file bị dương tính giả mới tốn lần đọc đĩa.'
                : 'Không có bloom filter, mỗi file là một lần đọc đĩa. Thử bật bloom filter trong Inputs để so sánh.'}
            </p>
          ),
          code: 'lsm:@miss',
          log: log.warn(`get ${k} → not found`),
        });
      }
      return;
    }

    // compact
    const inputsT = [...s.l0, ...s.l1];
    if (inputsT.length === 0) return;
    for (const t of inputsT) s.check[t.id] = 'merge';
    s.active = inputsT.map((t) => t.id);
    const total = inputsT.reduce((a, t) => a + t.entries.length, 0);
    r.step({
      title: `Compaction: gộp ${inputsT.map((t) => t.id).join(' + ')}`,
      note: (
        <>
          <p>
            Theo thời gian số SSTable tăng lên: đọc chậm dần (phải hỏi nhiều file) và tốn chỗ (cùng khóa có nhiều bản, tombstone nằm chờ).
            <b> Compaction</b> chạy nền, đọc các file đã sắp xếp và <b>merge</b> chúng như bước merge của merge sort: tuần tự, không cần
            nhảy lung tung.
          </p>
          <p>Đầu vào: {total} bản ghi.</p>
        </>
      ),
      code: 'lsm:@merge',
      log: log.os(`compaction start: ${inputsT.map((t) => t.id).join(', ')}`),
    });
    const newest = new Map<string, Entry>();
    for (const t of inputsT) for (const e of t.entries) if (!newest.has(e.k) || newest.get(e.k)!.seq < e.seq) newest.set(e.k, e);
    const merged = [...newest.values()].sort((a, b) => (a.k < b.k ? -1 : 1));
    const live = merged.filter((e) => e.v !== null);
    const tombs = merged.filter((e) => e.v === null).map((e) => e.k);
    const out: SST = {
      id: `SST-${++sstCounter}`,
      level: 1,
      entries: live,
      bloom: [...new Set(live.flatMap((e) => bloomBits(e.k)))],
    };
    s.l0 = [];
    s.l1 = [out];
    s.check = {};
    s.active = [out.id];
    s.results[idx] = `${total}→${live.length}`;
    r.step({
      title: `Compaction xong: ${total} bản ghi còn ${live.length}`,
      note: (
        <>
          <p>
            Với mỗi khóa chỉ giữ bản có seq lớn nhất: bỏ {total - merged.length} bản cũ bị ghi đè.
            {tombs.length > 0 && (
              <>
                {' '}
                Tombstone của <code>{tombs.join(', ')}</code> cũng bị bỏ, cùng với giá trị cũ mà nó che: L1 là tầng cuối, không còn file nào cũ
                hơn có thể chứa khóa này, nên bia mộ hết nhiệm vụ.
              </>
            )}
          </p>
          <p>
            Kết quả là một file {out.id} ở L1, rồi các file cũ bị xoá. Cái giá: dữ liệu bị ghi lại nhiều lần (<b>write amplification</b>).
          </p>
          <p className="muted">
            Đơn giản hoá: ở đây gộp tất cả vào một file. RocksDB có nhiều tầng L1…L6, mỗi tầng lớn gấp ~10 lần tầng trên và các file trong
            một tầng không chồng khoảng khóa; mỗi lần compaction chỉ gộp vài file có khoảng khóa giao nhau. Tombstone chỉ được bỏ khi gộp
            xuống <i>tầng cuối</i> (và không còn snapshot nào cần bản cũ).
          </p>
        </>
      ),
      code: 'lsm:@rewrite',
      log: log.ok(`compaction → ${out.id}: ${live.length} keys${tombs.length ? `, dropped tombstone ${tombs.join(',')}` : ''}`),
    });
  });

  s.opIdx = ops.length;
  clear();
  r.step({
    title: `Tổng kết: ${s.diskReads} lần đọc đĩa, bloom bỏ qua ${s.bloomSkips} file`,
    note: (
      <>
        <p>
          Ghi: chỉ có WAL (nối đuôi) và memtable (RAM), rồi thỉnh thoảng một lần ghi tuần tự cả file. Đọc: RAM trước, rồi các SSTable từ mới
          tới cũ, bloom filter giúp bỏ qua file không liên quan. Xoá là ghi tombstone. Compaction dọn bản cũ và tombstone.
        </p>
        <p>
          Thử tắt <b>bloom filter</b> trong Inputs rồi xem bộ đếm đọc đĩa tăng thế nào, hoặc chọn workload <i>đọc khóa không tồn tại</i>.
        </p>
      </>
    ),
    log: log.ok(`disk reads=${s.diskReads}, bloom skips=${s.bloomSkips}`),
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const BUS_Y = 269;
const CARD_W = 148;
const CARD_H = 172;
const CARD_Y = 342;

function sstX(s: S, id: string): number {
  const i0 = s.l0.findIndex((t) => t.id === id);
  if (i0 >= 0) return 250 + i0 * 158;
  return 760;
}

const CHECK_PILL: Record<Check, { text: string; tone: Tone }> = {
  skip: { text: 'bỏ qua', tone: 'ok' },
  hit: { text: 'đọc: có', tone: 'ok' },
  miss: { text: 'đọc: không', tone: 'danger' },
  tomb: { text: 'đọc: †', tone: 'danger' },
  merge: { text: 'gộp', tone: 'dns' },
};

function SstCard({ s, t, useBloom }: { s: S; t: SST; useBloom: boolean }) {
  const x = sstX(s, t.id);
  const chk = s.check[t.id];
  const active = s.active.includes(t.id);
  const seqs = t.entries.map((e) => e.seq);
  return (
    <>
      <Box
        x={x}
        y={CARD_Y}
        w={CARD_W}
        h={CARD_H}
        title={t.id}
        sub={`seq ${Math.min(...seqs)}–${Math.max(...seqs)}`}
        tone={t.level === 0 ? 'net' : 'kernel'}
        active={active}
      >
        {t.entries.map((e, i) => {
          const hl = s.hlKey === e.k && active;
          return (
            <text
              key={e.k}
              x={14}
              y={58 + i * 17}
              fontSize={12.5}
              fontWeight={hl ? 700 : 500}
              className="mono"
              style={{ fill: e.v === null ? 'var(--c-danger)' : hl ? 'var(--c-ok)' : 'var(--text)' }}
            >
              {hl ? '▶ ' : ''}
              {fmt(e)}
            </text>
          );
        })}
        <text x={12} y={146} fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
          {useBloom ? 'bloom filter' : 'bloom: tắt'}
        </text>
        {Array.from({ length: BLOOM_M }).map((_, b) => {
          const on = t.bloom.includes(b);
          const probed = active && s.probeBits.includes(b) && chk !== 'merge';
          return (
            <rect
              key={b}
              x={10 + b * 8}
              y={152}
              width={7}
              height={11}
              rx={1.5}
              className={probed ? (on ? 'tone-ok' : 'tone-danger') : 'tone-muted'}
              style={{
                fill: on && useBloom ? 'var(--tone)' : 'transparent',
                stroke: 'var(--tone)',
                strokeWidth: probed ? 2 : 0.8,
                opacity: useBloom ? 1 : 0.35,
              }}
            />
          );
        })}
      </Box>
      {chk && <Pill x={x + CARD_W - 6 - (CHECK_PILL[chk].text.length * 6.7 + 14)} y={CARD_Y + 8} text={CHECK_PILL[chk].text} tone={CHECK_PILL[chk].tone} solid />}
    </>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const wl = String(inputs.workload ?? 'mixed');
  const ops = WORKLOADS[wl] ?? WORKLOADS.mixed;
  const useBloom = inputs.bloom !== false;

  const at = (where: string): [number, number] => {
    if (where === 'mem') return [343, BUS_Y];
    if (where === 'imm') return [541, BUS_Y];
    if (where === 'wal') return [800, BUS_Y];
    if (where === 'end') return [560, BUS_Y];
    return [sstX(s, where) + CARD_W / 2, BUS_Y];
  };

  const memRows = (es: Entry[]) =>
    es.map((e) => [
      <span key="k" style={{ fontWeight: s.hlKey === e.k ? 700 : 400 }}>
        {e.k}
      </span>,
      <span key="v" style={{ color: e.v === null ? 'var(--c-danger)' : undefined }}>
        {e.v === null ? '† (xoá)' : e.v}
      </span>,
      e.seq,
    ]);

  return (
    <Stage label="Mô phỏng LSM tree">
      <Label x={20} y={30} size={18} weight={700}>
        LSM tree · {WL_NAME[wl]}
      </Label>
      <Label x={940} y={30} size={14} weight={600} anchor="end" mono>
        đọc đĩa: {s.diskReads} · bloom bỏ qua: {s.bloomSkips}
      </Label>

      {/* Danh sách lệnh */}
      <Html x={20} y={48} w={200} h={484}>
        <div className="minitable tone-app" style={{ padding: '6px 8px', height: '100%', boxSizing: 'border-box' }}>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>Lệnh từ client</div>
          {ops.map((o, i) => {
            const now = i === s.opIdx;
            const done = i < s.opIdx;
            const res = s.results[i];
            return (
              <div
                key={i}
                style={{
                  fontFamily: 'var(--mono)',
                  fontSize: 12,
                  lineHeight: '23px',
                  padding: '0 6px',
                  borderRadius: 6,
                  whiteSpace: 'nowrap',
                  background: now ? 'var(--c-app)' : 'transparent',
                  color: now ? 'var(--bg)' : done ? 'var(--muted)' : 'var(--text)',
                  fontWeight: now ? 700 : 400,
                }}
              >
                {opText(o)}
                {res && o.op !== 'put' && o.op !== 'del' ? ` → ${res}` : ''}
              </div>
            );
          })}
        </div>
      </Html>

      {/* RAM */}
      <Box x={236} y={48} w={410} h={200} title="RAM" tone="app" active={s.active.includes('mem') || s.active.includes('imm')} />
      <Html x={248} y={82} w={190} h={156}>
        <MiniTable
          title={`Memtable (${s.mem.length}/${MEM_LIMIT})`}
          tone={s.check.mem === 'miss' ? 'muted' : 'app'}
          head={['khóa', 'giá trị', 'seq']}
          rows={memRows(s.mem)}
          highlight={s.mem.map((e, i) => (e.k === s.hlKey && s.active.includes('mem') ? i : -1)).filter((i) => i >= 0)}
        />
      </Html>
      <Html x={446} y={82} w={190} h={156}>
        <MiniTable title="Immutable (đang xả)" tone="dns" head={['khóa', 'giá trị', 'seq']} rows={s.imm ? memRows(s.imm) : []} empty="(không có)" />
      </Html>

      {/* WAL */}
      <Box x={662} y={48} w={278} h={200} title="WAL trên đĩa" sub="chỉ nối đuôi + fsync" tone="hw" active={s.walOn || s.active.includes('wal')} />
      <Html x={674} y={100} w={254} h={140}>
        <div className="minitable tone-hw" style={{ padding: '4px 8px', height: '100%', boxSizing: 'border-box' }}>
          {s.wal.length === 0 ? (
            <div style={{ color: 'var(--muted)', fontStyle: 'italic' }}>(trống)</div>
          ) : (
            <>
            {s.wal.length > 5 && (
              <div style={{ fontFamily: 'var(--mono)', fontSize: 11, lineHeight: '21px', color: 'var(--muted)' }}>
                … +{s.wal.length - 5} bản ghi cũ hơn
              </div>
            )}
            {s.wal.slice(-5).map((w, i, arr) => (
              <div
                key={w.seq}
                style={{
                  fontFamily: 'var(--mono)',
                  fontSize: 12,
                  lineHeight: '21px',
                  fontWeight: i === arr.length - 1 && s.walOn ? 700 : 400,
                }}
              >
                {w.text}
              </div>
            ))}
            </>
          )}
        </div>
      </Html>

      {/* Bus */}
      <line x1={236} x2={940} y1={BUS_Y} y2={BUS_Y} style={{ stroke: 'var(--line-2)', strokeDasharray: '3 6' }} />

      {/* Đĩa */}
      <Box x={236} y={290} w={704} h={242} title="Đĩa: SSTable (đã sắp xếp, bất biến)" tone="hw" />
      <Label x={250} y={334} size={12} tone="muted">
        L0 · file mới nhất bên trái
      </Label>
      <line x1={738} x2={738} y1={322} y2={522} style={{ stroke: 'var(--line-2)', strokeDasharray: '4 4' }} />
      <Label x={760} y={334} size={12} tone="muted">
        L1 · sau compaction
      </Label>
      {s.l0.length === 0 && (
        <Label x={480} y={430} anchor="middle" size={13} tone="muted">
          (chưa có SSTable)
        </Label>
      )}
      {s.l1.length === 0 && (
        <Label x={835} y={430} anchor="middle" size={13} tone="muted">
          (trống)
        </Label>
      )}
      {[...s.l0, ...s.l1].map((t) => (
        <SstCard key={t.id} s={s} t={t} useBloom={useBloom} />
      ))}

      {s.probe && (
        <Packet key={s.probe.key} x={at(s.probe.at)[0]} y={at(s.probe.at)[1]} layers={s.probe.layers} caption={s.probe.caption} />
      )}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần LSM tree?</h2>
      <p>
        <a href="#/lesson/btree">B+ tree</a> sửa dữ liệu tại chỗ: mỗi lần ghi phải đọc trang, sửa, ghi lại, tức là I/O ngẫu nhiên. Với
        workload ghi dồn dập (log sự kiện, metrics, tin nhắn, IoT), đó là nút cổ chai. LSM tree biến mọi lần ghi thành <b>ghi tuần tự</b>:
        nối vào log và xả cả khối đã sắp xếp. RocksDB, LevelDB, Cassandra, ScyllaDB, HBase, và storage engine MyRocks đều dùng LSM.
      </p>

      <h2>Cách hoạt động</h2>
      <ol>
        <li>
          <b>Ghi</b>: nối vào WAL (để chống mất điện), rồi chèn vào memtable (cấu trúc có thứ tự trong RAM).
        </li>
        <li>
          <b>Flush</b>: memtable đầy thì đóng băng và ghi ra một SSTable mới ở L0, kèm bloom filter và index thưa.
        </li>
        <li>
          <b>Đọc</b>: memtable → các SSTable từ mới tới cũ. Bản đầu tiên tìm thấy là mới nhất. Bloom filter loại các file chắc chắn không chứa
          khóa.
        </li>
        <li>
          <b>Xoá</b>: ghi tombstone. Dữ liệu cũ chỉ thật sự biến mất khi compaction gộp tombstone với nó.
        </li>
        <li>
          <b>Compaction</b>: merge nhiều file thành ít file hơn, giữ bản mới nhất, bỏ tombstone ở tầng cuối.
        </li>
      </ol>

      <h2>Ba loại "khuếch đại"</h2>
      <table>
        <thead>
          <tr>
            <th>Chỉ số</th>
            <th>Ý nghĩa</th>
            <th>LSM so với B+ tree</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Write amplification</td>
            <td>Mỗi byte người dùng ghi bị ghi xuống đĩa bao nhiêu lần</td>
            <td>Compaction ghi lại dữ liệu nhiều lần, nhưng đều là ghi tuần tự</td>
          </tr>
          <tr>
            <td>Read amplification</td>
            <td>Một lần đọc phải xem bao nhiêu chỗ</td>
            <td>Cao hơn: nhiều file, bloom filter giúp giảm</td>
          </tr>
          <tr>
            <td>Space amplification</td>
            <td>Tốn bao nhiêu chỗ so với dữ liệu sống</td>
            <td>Bản cũ và tombstone chiếm chỗ tới khi compaction</td>
          </tr>
        </tbody>
      </table>
      <p>
        Leveled compaction (RocksDB mặc định) ưu tiên đọc và chỗ; size-tiered (Cassandra mặc định) ưu tiên ghi. Không có lựa chọn nào thắng
        mọi mặt.
      </p>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"Xoá thì giải phóng chỗ ngay."</b> Không. Xoá thêm một tombstone. Xoá hàng loạt có thể làm đĩa đầy hơn và đọc chậm đi (quét qua
          hàng triệu tombstone) cho tới khi compaction chạy.
        </li>
        <li>
          <b>"Bloom filter có thể trả lời sai là không có."</b> Không bao giờ. Nó chỉ sai theo chiều "có thể có" (dương tính giả).
        </li>
        <li>
          <b>"LSM luôn nhanh hơn."</b> Ghi nhanh hơn, nhưng đọc điểm và quét khoảng thường chậm hơn B+ tree, và compaction ăn I/O nền, có thể
          gây giật latency.
        </li>
        <li>
          <b>"Bloom filter giúp mọi kiểu đọc."</b> Không. Bloom filter chỉ trả lời "khóa X có trong file không". Quét khoảng (
          <code>k BETWEEN a AND b</code>) vẫn phải mở mọi file có khoảng khóa giao nhau rồi merge (trừ prefix bloom cho truy vấn theo tiền
          tố).
        </li>
      </ul>

      <h2>Vận hành trong thực tế</h2>
      <ul>
        <li>
          <b>Write stall.</b> Nếu ghi nhanh hơn compaction kịp dọn, số file L0 tăng. RocksDB mặc định bắt đầu <i>làm chậm ghi</i> khi L0 có
          20 file (<code>level0_slowdown_writes_trigger</code>) và <i>dừng ghi</i> ở 36 (<code>level0_stop_writes_trigger</code>). Latency ghi
          tăng vọt dù CPU còn rảnh: dấu hiệu "nợ compaction".
        </li>
        <li>
          <b>Tombstone trong Cassandra.</b> Tombstone phải giữ ít nhất <code>gc_grace_seconds</code> (mặc định 10 ngày) để replica nào lỡ
          mất lệnh xoá còn được sửa (repair), nếu không dữ liệu đã xoá sẽ "sống lại". Đọc qua quá nhiều tombstone sẽ bị cảnh báo (mặc định
          1.000) rồi bị huỷ truy vấn (100.000). Vì vậy dùng Cassandra làm hàng đợi (ghi rồi xoá liên tục) là anti-pattern kinh điển.
        </li>
        <li>
          <b>Chọn LSM hay B+ tree?</b> Ghi nhiều, đọc chủ yếu theo khóa, dữ liệu theo thời gian (log, metrics, tin nhắn, event): LSM
          (Cassandra, ScyllaDB, RocksDB). Đọc nhiều, truy vấn phức tạp, cần transaction và index phụ phong phú: B+ tree (PostgreSQL,
          MySQL InnoDB). Đây là đánh đổi cần nêu rõ khi thiết kế hệ thống.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# RocksDB: số file mỗi level, write amplification, stall
#   trong code: db.GetProperty("rocksdb.stats")
#   hoặc đọc phần "Compaction Stats" mà RocksDB ghi định kỳ vào file LOG
grep -A 15 "Compaction Stats" /path/to/db/LOG
ldb --db=/path/to/db manifest_dump      # danh sách SSTable theo level

# Cassandra: số SSTable, tombstone mỗi lần đọc, compaction đang chạy
nodetool tablestats keyspace.table
nodetool compactionstats`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'lsm-tree',
  section: 'db',
  order: 507,
  level: 'Senior',
  title: 'LSM tree',
  short: 'LSM tree',
  summary: 'Ghi vào memtable, xả ra SSTable, rồi compaction. Lý do RocksDB, Cassandra ghi rất nhanh.',
  code: [{ name: 'lsm', lang: 'go', source: '', variants: LSM, caption: 'LSM tree rút gọn: put, delete, flush, get, compact' }],
  inputs: [
    {
      key: 'workload',
      label: 'Workload',
      type: 'select',
      options: [
        { value: 'mixed', label: 'Ghi, xoá, đọc, compaction' },
        { value: 'overwrite', label: 'Ghi đè cùng khóa nhiều lần' },
        { value: 'miss', label: 'Đọc khóa không tồn tại' },
      ],
    },
    { key: 'bloom', label: 'Bloom filter', type: 'toggle', hint: 'Tắt để thấy mỗi SSTable tốn một lần đọc đĩa' },
  ],
  defaults: { workload: 'mixed', bloom: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'RAM: memtable' },
    { tone: 'hw', label: 'Đĩa: WAL' },
    { tone: 'net', label: 'SSTable L0' },
    { tone: 'kernel', label: 'SSTable L1 / đang đọc' },
    { tone: 'danger', label: 'Tombstone / đọc phí' },
    { tone: 'ok', label: 'Bloom cho bỏ qua / tìm thấy' },
  ],
};

export default lesson;
