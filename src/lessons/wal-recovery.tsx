import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Pill, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type PageId = 'P1' | 'P2';
type Kind = 'BEGIN' | 'UPDATE' | 'COMMIT' | 'CKPT' | 'CLR' | 'END';

interface LogRec {
  lsn: number;
  tx: string;
  kind: Kind;
  page?: PageId;
  key?: string;
  old?: number;
  nw?: number;
  /** Đã nằm trên đĩa (fsync) chưa. */
  durable: boolean;
  lost?: boolean;
}

interface Page {
  vals: Record<string, number>;
  lsn: number;
  dirty: boolean;
}

type Phase = 'run' | 'crash' | 'analysis' | 'redo' | 'undo' | 'done';

interface S {
  log: LogRec[];
  flushed: number;
  buf: Record<PageId, Page | null>;
  disk: Record<PageId, Page>;
  att: { tx: string; last: number; st: 'chạy' | 'commit' | 'loser' }[] | null;
  dpt: { page: PageId; rec: number }[] | null;
  phase: Phase;
  cur: number[];
  hlPage: PageId | null;
  hlKey: string | null;
  hlDisk: PageId | null;
  decision: { text: string; tone: Tone }[];
}

const PAGE_OF: Record<string, PageId> = { A: 'P1', B: 'P1', C: 'P2' };

const CODE: CodeFile['variants'] = {
  go: {
    file: 'recovery.go',
    source: `func write(tx TxID, key string, val int) {     // chạy bình thường «write»
	page := bufferPool.Fetch(pageOf(key)) «apply»
	rec := wal.Append(Update{tx, page.ID, key, page.Vals[key], val}) // 1. ghi log TRƯỚC «apply»
	page.Vals[key] = val                    // 2. rồi mới sửa trang trong RAM «apply»
	page.LSN, page.Dirty = rec.LSN, true «apply»
}
func commit(tx TxID) { «commit»
	rec := wal.Append(Commit{tx}) «commit»
	wal.Flush(rec.LSN)                      // fsync: commit = log đã trên đĩa «commit»
}
func checkpoint() {                         // fuzzy: không ghi trang nào «ckpt»
	wal.Append(Checkpoint{ATT: clone(att), DPT: clone(dpt)}) «ckpt»
	wal.FlushAll() «ckpt»
}
func evict(page *Page) {                    // buffer pool cần chỗ trống «evict»
	wal.Flush(page.LSN)                     // LUẬT WAL: log trước, trang sau «evict»
	disk.Write(page) «evict»
}

func recoverAfterCrash() {
	// 1. ANALYSIS: từ checkpoint, dựng lại 2 bảng đã mất
	att, dpt := lastCheckpoint().Tables() «analysis-load»
	for _, rec := range wal.Scan(checkpointLSN) { «analysis»
		updateTables(att, dpt, rec)         // COMMIT → bỏ tx khỏi att «analysis»
	}
	// 2. REDO: lặp lại lịch sử, kể cả tx chưa commit
	for _, rec := range wal.Scan(dpt.MinRecLSN()) { «redo-scan»
		page := bufferPool.Fetch(rec.Page) «redo»
		if page.LSN < rec.LSN {             // trang chưa có thay đổi này «redo»
			page.Vals[rec.Key] = rec.New «redo»
			page.LSN = rec.LSN «redo»
		}
	}
	// 3. UNDO: hoàn tác tx thua, mới nhất trước
	for _, rec := range reversed(recordsOf(att.Losers())) { «undo-scan»
		page := bufferPool.Fetch(rec.Page) «undo»
		clr := wal.Append(CLR{UndoOf: rec}) // ghi lại cả việc hoàn tác «undo»
		page.Vals[rec.Key] = rec.Old «undo»
		page.LSN = clr.LSN «undo»
	}
	wal.Append(End{att.Losers()}); wal.FlushAll() «end»
}
`,
  },
  node: {
    file: 'recovery.ts',
    source: `function write(tx: TxId, key: string, val: number) {  // chạy bình thường «write»
  const page = bufferPool.fetch(pageOf(key)); «apply»
  const rec = wal.append({ tx, page: page.id, key, old: page.vals[key], new: val }); // 1. ghi log TRƯỚC «apply»
  page.vals[key] = val;                  // 2. rồi mới sửa trang trong RAM «apply»
  page.lsn = rec.lsn; page.dirty = true; «apply»
}
function commit(tx: TxId) { «commit»
  const rec = wal.append({ tx, type: "COMMIT" }); «commit»
  wal.flush(rec.lsn);                    // fsync: commit = log đã trên đĩa «commit»
}
function checkpoint() {                  // fuzzy: không ghi trang nào «ckpt»
  wal.append({ type: "CKPT", att: structuredClone(att), dpt: structuredClone(dpt) }); «ckpt»
  wal.flush(); «ckpt»
}
function evict(page: Page) {             // buffer pool cần chỗ trống «evict»
  wal.flush(page.lsn);                   // LUẬT WAL: log trước, trang sau «evict»
  disk.write(page); «evict»
}

function recover() {
  // 1. ANALYSIS: từ checkpoint, dựng lại 2 bảng đã mất
  const { att, dpt } = lastCheckpoint().tables(); «analysis-load»
  for (const rec of wal.scan(checkpointLsn)) «analysis»
    updateTables(att, dpt, rec);         // COMMIT → bỏ tx khỏi att «analysis»
  // 2. REDO: lặp lại lịch sử, kể cả tx chưa commit
  for (const rec of wal.scan(Math.min(...dpt.recLsns()))) { «redo-scan»
    const page = bufferPool.fetch(rec.page); «redo»
    if (page.lsn < rec.lsn) {            // trang chưa có thay đổi này «redo»
      page.vals[rec.key] = rec.new; «redo»
      page.lsn = rec.lsn; «redo»
    }
  }
  // 3. UNDO: hoàn tác tx thua, mới nhất trước
  for (const rec of recordsOf(att.losers()).reverse()) { «undo-scan»
    const page = bufferPool.fetch(rec.page); «undo»
    const clr = wal.append({ type: "CLR", undoOf: rec }); // ghi lại cả việc hoàn tác «undo»
    page.vals[rec.key] = rec.old; «undo»
    page.lsn = clr.lsn; «undo»
  }
  wal.append({ type: "END", txs: att.losers() }); wal.flush(); «end»
}
`,
  },
  java: {
    file: 'Recovery.java',
    source: `void write(TxId tx, String key, int val) {      // chạy bình thường «write»
  Page page = bufferPool.fetch(pageOf(key)); «apply»
  LogRec rec = wal.append(new Update(tx, page.id(), key, page.get(key), val)); // 1. ghi log TRƯỚC «apply»
  page.put(key, val);                         // 2. rồi mới sửa trang trong RAM «apply»
  page.setLsn(rec.lsn()); page.setDirty(true); «apply»
}
void commit(TxId tx) { «commit»
  LogRec rec = wal.append(new Commit(tx)); «commit»
  wal.flush(rec.lsn());                       // fsync: commit = log đã trên đĩa «commit»
}
void checkpoint() {                           // fuzzy: không ghi trang nào «ckpt»
  wal.append(new Checkpoint(Map.copyOf(att), Map.copyOf(dpt))); «ckpt»
  wal.flushAll(); «ckpt»
}
void evict(Page page) {                       // buffer pool cần chỗ trống «evict»
  wal.flush(page.lsn());                      // LUẬT WAL: log trước, trang sau «evict»
  disk.write(page); «evict»
}

void recover() {
  // 1. ANALYSIS: từ checkpoint, dựng lại 2 bảng đã mất
  var t = lastCheckpoint().tables(); var att = t.att(); var dpt = t.dpt(); «analysis-load»
  for (LogRec rec : wal.scan(checkpointLsn)) «analysis»
    updateTables(att, dpt, rec);              // COMMIT → bỏ tx khỏi att «analysis»
  // 2. REDO: lặp lại lịch sử, kể cả tx chưa commit
  for (LogRec rec : wal.scan(dpt.minRecLsn())) { «redo-scan»
    Page page = bufferPool.fetch(rec.page()); «redo»
    if (page.lsn() < rec.lsn()) {             // trang chưa có thay đổi này «redo»
      page.put(rec.key(), rec.newVal()); «redo»
      page.setLsn(rec.lsn()); «redo»
    }
  }
  // 3. UNDO: hoàn tác tx thua, mới nhất trước
  for (LogRec rec : recordsOf(att.losers()).reversed()) { «undo-scan»
    Page page = bufferPool.fetch(rec.page()); «undo»
    LogRec clr = wal.append(new Clr(rec));    // ghi lại cả việc hoàn tác «undo»
    page.put(rec.key(), rec.oldVal()); «undo»
    page.setLsn(clr.lsn()); «undo»
  }
  wal.append(new End(att.losers())); wal.flushAll(); «end»
}
`,
  },
  csharp: {
    file: 'Recovery.cs',
    source: `void Write(TxId tx, string key, int val) {      // chạy bình thường «write»
    var page = bufferPool.Fetch(PageOf(key)); «apply»
    var rec = wal.Append(new Update(tx, page.Id, key, page[key], val)); // 1. ghi log TRƯỚC «apply»
    page[key] = val;                          // 2. rồi mới sửa trang trong RAM «apply»
    (page.Lsn, page.Dirty) = (rec.Lsn, true); «apply»
}
void Commit(TxId tx) { «commit»
    var rec = wal.Append(new CommitRec(tx)); «commit»
    wal.Flush(rec.Lsn);                       // fsync: commit = log đã trên đĩa «commit»
}
void Checkpoint() {                           // fuzzy: không ghi trang nào «ckpt»
    wal.Append(new CheckpointRec(new(att), new(dpt))); «ckpt»
    wal.FlushAll(); «ckpt»
}
void Evict(Page page) {                       // buffer pool cần chỗ trống «evict»
    wal.Flush(page.Lsn);                      // LUẬT WAL: log trước, trang sau «evict»
    disk.Write(page); «evict»
}

void Recover() {
    // 1. ANALYSIS: từ checkpoint, dựng lại 2 bảng đã mất
    var (att, dpt) = LastCheckpoint().Tables(); «analysis-load»
    foreach (var rec in wal.Scan(checkpointLsn)) «analysis»
        UpdateTables(att, dpt, rec);          // COMMIT → bỏ tx khỏi att «analysis»
    // 2. REDO: lặp lại lịch sử, kể cả tx chưa commit
    foreach (var rec in wal.Scan(dpt.Values.Min())) { «redo-scan»
        var page = bufferPool.Fetch(rec.Page); «redo»
        if (page.Lsn < rec.Lsn) {             // trang chưa có thay đổi này «redo»
            page[rec.Key] = rec.New; «redo»
            page.Lsn = rec.Lsn; «redo»
        }
    }
    // 3. UNDO: hoàn tác tx thua, mới nhất trước
    foreach (var rec in RecordsOf(att.Losers()).Reverse()) { «undo-scan»
        var page = bufferPool.Fetch(rec.Page); «undo»
        var clr = wal.Append(new Clr(rec));   // ghi lại cả việc hoàn tác «undo»
        page[rec.Key] = rec.Old; «undo»
        page.Lsn = clr.Lsn; «undo»
    }
    wal.Append(new EndRec(att.Losers())); wal.FlushAll(); «end»
}
`,
  },
  rust: {
    file: 'recovery.rs',
    source: `fn write(&mut self, tx: TxId, key: &str, val: i64) {   // chạy bình thường «write»
    let page = self.buffer_pool.fetch(page_of(key)); «apply»
    let rec = self.wal.append(Rec::Update { tx, page: page.id, key: key.into(), old: page.vals[key], new: val }); // 1. ghi log TRƯỚC «apply»
    page.vals.insert(key.into(), val);        // 2. rồi mới sửa trang trong RAM «apply»
    (page.lsn, page.dirty) = (rec.lsn, true); «apply»
}
fn commit(&mut self, tx: TxId) { «commit»
    let rec = self.wal.append(Rec::Commit { tx }); «commit»
    self.wal.flush(rec.lsn);                  // fsync: commit = log đã trên đĩa «commit»
}
fn checkpoint(&mut self) {                    // fuzzy: không ghi trang nào «ckpt»
    self.wal.append(Rec::Checkpoint { att: self.att.clone(), dpt: self.dpt.clone() }); «ckpt»
    self.wal.flush_all(); «ckpt»
}
fn evict(&mut self, page: &Page) {            // buffer pool cần chỗ trống «evict»
    self.wal.flush(page.lsn);                 // LUẬT WAL: log trước, trang sau «evict»
    self.disk.write(page); «evict»
}

fn recover(&mut self) {
    // 1. ANALYSIS: từ checkpoint, dựng lại 2 bảng đã mất
    let (mut att, mut dpt) = self.last_checkpoint().tables(); «analysis-load»
    for rec in self.wal.scan(self.checkpoint_lsn) { «analysis»
        update_tables(&mut att, &mut dpt, &rec); // COMMIT → bỏ tx khỏi att «analysis»
    }
    // 2. REDO: lặp lại lịch sử, kể cả tx chưa commit
    for rec in self.wal.scan(*dpt.values().min().unwrap()) { «redo-scan»
        let page = self.buffer_pool.fetch(rec.page); «redo»
        if page.lsn < rec.lsn {               // trang chưa có thay đổi này «redo»
            page.vals.insert(rec.key.clone(), rec.new); «redo»
            page.lsn = rec.lsn; «redo»
        }
    }
    // 3. UNDO: hoàn tác tx thua, mới nhất trước
    for rec in self.records_of(&att.losers()).into_iter().rev() { «undo-scan»
        let clr = self.wal.append(Rec::Clr { undo_of: rec.lsn }); // ghi lại cả việc hoàn tác «undo»
        let page = self.buffer_pool.fetch(rec.page); «undo»
        page.vals.insert(rec.key.clone(), rec.old); «undo»
        page.lsn = clr.lsn; «undo»
    }
    self.wal.append(Rec::End { txs: att.losers() }); self.wal.flush_all(); «end»
}
`,
  },
};


const CRASH_NAME: Record<string, string> = {
  c1: 'T1 đã commit, T2 dở dang, đuôi log còn trong RAM',
  c2: 'trang chứa dữ liệu chưa commit đã xuống đĩa',
  c3: 'cả T1 và T2 đã commit',
};

function recText(r: LogRec): string {
  if (r.kind === 'UPDATE') return `${r.key}: ${r.old}→${r.nw} (${r.page})`;
  if (r.kind === 'CLR') return `CLR ${r.key}→${r.nw} (${r.page})`;
  if (r.kind === 'CKPT') return 'CHECKPOINT';
  return r.kind;
}

function build(inputs: Record<string, unknown>) {
  const crash = ['c1', 'c2', 'c3'].includes(String(inputs.crash)) ? String(inputs.crash) : 'c2';
  const r = recorder<S>({
    log: [],
    flushed: 0,
    buf: { P1: null, P2: null },
    disk: { P1: { vals: { A: 100, B: 50 }, lsn: 0, dirty: false }, P2: { vals: { C: 200 }, lsn: 0, dirty: false } },
    att: [],
    dpt: [],
    phase: 'run',
    cur: [],
    hlPage: null,
    hlKey: null,
    hlDisk: null,
    decision: [],
  });
  const s = r.state;
  let nextLsn = 10;
  const clearHl = () => {
    s.cur = [];
    s.hlPage = null;
    s.hlKey = null;
    s.hlDisk = null;
    s.decision = [];
  };
  const append = (rec: Omit<LogRec, 'lsn' | 'durable'>): LogRec => {
    const full: LogRec = { ...rec, lsn: nextLsn, durable: false };
    nextLsn += 10;
    s.log.push(full);
    s.cur = [full.lsn];
    return full;
  };
  const flush = (upto: number) => {
    for (const l of s.log) if (l.lsn <= upto && !l.lost) l.durable = true;
    s.flushed = Math.max(s.flushed, upto);
  };
  const fetch = (p: PageId): Page => {
    if (!s.buf[p]) s.buf[p] = structuredClone(s.disk[p]);
    return s.buf[p]!;
  };
  const attSet = (tx: string, last: number, st: 'chạy' | 'commit' | 'loser' = 'chạy') => {
    const row = s.att!.find((a) => a.tx === tx);
    if (row) {
      row.last = last;
      row.st = st;
    } else s.att!.push({ tx, last, st });
  };
  const dptAdd = (p: PageId, lsn: number) => {
    if (!s.dpt!.some((d) => d.page === p)) s.dpt!.push({ page: p, rec: lsn });
  };

  r.step({
    title: 'Trước khi chạy: dữ liệu nằm trên đĩa',
    note: (
      <>
        <p>
          Database có 2 trang dữ liệu trên đĩa: <b>P1</b> chứa A, B và <b>P2</b> chứa C. Mọi thay đổi đều diễn ra trên bản sao của trang trong{' '}
          <b>buffer pool</b> (RAM), và chỉ được ghi xuống đĩa "khi nào tiện". RAM nhanh nhưng mất sạch khi mất điện.
        </p>
        <p>
          Vậy làm sao vừa nhanh, vừa đảm bảo: transaction đã COMMIT thì không bao giờ mất, transaction chưa COMMIT thì không để lại dấu vết?
          Câu trả lời: <b>Write-Ahead Log</b>. Kịch bản crash: <b>{CRASH_NAME[crash]}</b>.
        </p>
      </>
    ),
    log: log.app(`crash point: ${crash}`),
  });

  /* ---------- Chạy bình thường ---------- */
  const doBegin = (tx: string) => {
    clearHl();
    const rec = append({ tx, kind: 'BEGIN' });
    attSet(tx, rec.lsn);
    r.step({
      title: `${tx} BEGIN (LSN ${rec.lsn})`,
      note: (
        <p>
          Mỗi bản ghi log có một <b>LSN</b> (Log Sequence Number) tăng dần, chính là vị trí của nó trong file log. Bản ghi mới nằm trong{' '}
          <b>log buffer</b> (RAM) trước; ghi xuống đĩa theo lô cho rẻ. Bảng giao dịch (ATT) ghi nhận {tx} đang chạy.
        </p>
      ),
      code: 'recovery:@write',
      log: log.os(`LSN ${rec.lsn}: ${tx} BEGIN`),
    });
  };
  const doUpdate = (tx: string, key: string, nw: number, extra?: string) => {
    clearHl();
    const p = PAGE_OF[key];
    const wasLoaded = !!s.buf[p];
    const page = fetch(p);
    const old = page.vals[key];
    const rec = append({ tx, kind: 'UPDATE', page: p, key, old, nw });
    page.vals[key] = nw;
    page.lsn = rec.lsn;
    page.dirty = true;
    attSet(tx, rec.lsn);
    dptAdd(p, rec.lsn);
    s.hlPage = p;
    s.hlKey = key;
    r.step({
      title: `${tx}: ${key} ${old} → ${nw} (LSN ${rec.lsn})`,
      note: (
        <>
          <p>
            {wasLoaded ? '' : `Trang ${p} được nạp từ đĩa vào buffer pool. `}Thứ tự là bắt buộc: <b>(1)</b> ghi bản ghi log{' '}
            <code>
              {key}: {old}→{nw}
            </code>{' '}
            gồm cả giá trị cũ (để undo) và mới (để redo), <b>(2)</b> mới sửa trang trong RAM và đặt <code>pageLSN = {rec.lsn}</code>. Trang
            giờ "dirty": khác bản trên đĩa.
          </p>
          {extra && <p>{extra}</p>}
        </>
      ),
      code: 'recovery:@apply',
      log: log.os(`LSN ${rec.lsn}: ${tx} ${key} ${old}→${nw} · ${p}.pageLSN=${rec.lsn}`),
    });
  };
  const doCommit = (tx: string) => {
    clearHl();
    const rec = append({ tx, kind: 'COMMIT' });
    flush(rec.lsn);
    s.att = s.att!.filter((a) => a.tx !== tx);
    r.step({
      title: `${tx} COMMIT: fsync log tới LSN ${rec.lsn}`,
      note: (
        <>
          <p>
            COMMIT = ghi bản ghi COMMIT và <b>fsync log</b> tới LSN {rec.lsn}. Chỉ khi fsync xong, database mới trả "OK" cho client. Các trang dữ
            liệu của {tx} có thể <b>vẫn chưa</b> xuống đĩa: không sao, log đủ để làm lại (redo).
          </p>
          <p className="muted">
            Ghi log là ghi tuần tự vào cuối một file, rẻ hơn nhiều so với ghi ngẫu nhiên từng trang. Đó là lý do WAL vừa an toàn vừa nhanh.
          </p>
        </>
      ),
      code: 'recovery:@commit',
      log: log.ok(`LSN ${rec.lsn}: ${tx} COMMIT · flushedLSN=${rec.lsn}`),
    });
  };

  doBegin('T1');
  doUpdate('T1', 'A', 70);
  doUpdate('T1', 'C', 230, 'Bảng trang bẩn (DPT) ghi nhớ recLSN: LSN đầu tiên làm bẩn mỗi trang. Đó là chỗ redo sẽ phải bắt đầu xem.');
  doBegin('T2');
  doUpdate('T2', 'B', 20);

  clearHl();
  const ck = append({ tx: '-', kind: 'CKPT' });
  flush(ck.lsn);
  const ckAtt = structuredClone(s.att!);
  const ckDpt = structuredClone(s.dpt!);
  r.step({
    title: `CHECKPOINT (LSN ${ck.lsn}): chụp lại ATT và DPT`,
    note: (
      <>
        <p>
          Checkpoint ghi vào log bản sao của bảng giao dịch đang chạy (ATT: {ckAtt.map((a) => `${a.tx}@${a.last}`).join(', ')}) và bảng trang
          bẩn (DPT: {ckDpt.map((d) => `${d.page}@${d.rec}`).join(', ')}). Khi khôi phục, chỉ cần bắt đầu đọc log từ đây, không phải từ đầu
          file log (có thể dài nhiều GB).
        </p>
        <p className="muted">
          Đây là fuzzy checkpoint kiểu ARIES: nó không ép ghi trang nào xuống đĩa, nên không làm database khựng lại (InnoDB làm tương tự).
          PostgreSQL thì khác: checkpoint ghi <i>mọi</i> trang dirty xuống đĩa, dàn trải theo <code>checkpoint_completion_target</code>, nên
          khôi phục chỉ cần redo từ điểm REDO của checkpoint cuối và không cần DPT.
        </p>
      </>
    ),
    code: 'recovery:@ckpt',
    log: log.os(`LSN ${ck.lsn}: CHECKPOINT att=[${ckAtt.map((a) => a.tx).join(',')}] dpt=[${ckDpt.map((d) => d.page).join(',')}]`),
  });

  doCommit('T1');
  doUpdate('T2', 'C', 260, 'Bản ghi LSN 80 mới nằm trong log buffer (RAM), chưa fsync. T2 chưa commit nên chưa cần.');

  if (crash !== 'c1') {
    clearHl();
    const p2 = s.buf.P2!;
    const needFlush = p2.lsn > s.flushed;
    flush(p2.lsn);
    s.disk.P2 = { vals: { ...p2.vals }, lsn: p2.lsn, dirty: false };
    s.buf.P2 = null;
    s.dpt = s.dpt!.filter((d) => d.page !== 'P2');
    s.hlDisk = 'P2';
    s.cur = [p2.lsn];
    r.step({
      title: 'Buffer pool đuổi P2: luật WAL ép flush log trước',
      note: (
        <>
          <p>
            Buffer pool cần chỗ, chọn đuổi trang P2 (đang dirty, pageLSN {p2.lsn}). Trước khi ghi trang, phải đảm bảo log tới LSN {p2.lsn} đã
            trên đĩa{needFlush ? `: flushedLSN mới là 70 nên log được fsync tới ${p2.lsn} trước` : ''}. Đây là <b>luật WAL</b>: log của một
            thay đổi luôn xuống đĩa trước chính thay đổi đó.
          </p>
          <p>
            Để ý: P2 trên đĩa giờ chứa <code>C=260</code> của T2, <b>chưa commit</b>. Cho phép điều này gọi là chính sách <b>steal</b>. Nó giúp
            buffer pool linh hoạt, nhưng có nghĩa là recovery phải biết <i>undo</i>.
          </p>
        </>
      ),
      code: 'recovery:@evict',
      log: [log.os(`log flush → ${p2.lsn}`), log.os(`write P2 (pageLSN ${p2.lsn}) → disk`)],
    });
  }
  if (crash === 'c3') doCommit('T2');

  /* ---------- Crash ---------- */
  clearHl();
  s.phase = 'crash';
  const lostRecs = s.log.filter((l) => !l.durable);
  for (const l of s.log) if (!l.durable) l.lost = true;
  s.buf = { P1: null, P2: null };
  s.att = null;
  s.dpt = null;
  r.step({
    title: 'CRASH: mất điện, RAM mất sạch',
    note: (
      <>
        <p>
          Buffer pool, log buffer, bảng ATT và DPT đều biến mất. Chỉ còn lại những gì trên đĩa: các trang dữ liệu (P1 vẫn là bản gốc{' '}
          <code>A=100, B=50</code>, P2 là <code>C={s.disk.P2.vals.C}</code>) và log tới LSN {s.flushed}.
        </p>
        <p>
          {lostRecs.length > 0 ? (
            <>
              Bản ghi LSN {lostRecs.map((l) => l.lsn).join(', ')} chưa kịp fsync nên mất. Không sao: theo luật WAL, thay đổi tương ứng cũng chưa
              thể nằm trên đĩa. T2 chưa commit nên cũng chưa ai được hứa gì về nó.
            </>
          ) : (
            'Không có bản ghi log nào bị mất: mọi thứ tới LSN cuối đều đã fsync.'
          )}{' '}
          Trạng thái trên đĩa giờ là một mớ lộn xộn: thiếu thay đổi đã commit, thừa thay đổi chưa commit. Khởi động lại và khôi phục.
        </p>
      </>
    ),
    log: log.warn(`CRASH · durable log tới LSN ${s.flushed}${lostRecs.length ? ` · mất LSN ${lostRecs.map((l) => l.lsn).join(',')}` : ''}`),
  });

  /* ---------- Analysis ---------- */
  s.phase = 'analysis';
  // Bản ghi chưa fsync đã mất: log trên đĩa kết thúc ở flushedLSN, bản ghi mới tiếp nối từ đó.
  s.log = s.log.filter((l) => !l.lost);
  nextLsn = s.flushed + 10;
  s.att = structuredClone(ckAtt);
  s.dpt = structuredClone(ckDpt);
  s.cur = [ck.lsn];
  r.step({
    title: `Analysis: tìm checkpoint gần nhất (LSN ${ck.lsn})`,
    note: (
      <p>
        Khởi động lại, việc đầu tiên là đọc checkpoint cuối cùng trong log và nạp lại bản sao ATT, DPT đã lưu trong đó. Đây là điểm xuất phát
        để biết lúc crash ai đang chạy, trang nào có thể chưa kịp ghi.
      </p>
    ),
    code: 'recovery:@analysis-load',
    log: log.os(`analysis: load checkpoint LSN ${ck.lsn}`),
  });

  const after = s.log.filter((l) => l.lsn > ck.lsn && l.durable);
  const notes: string[] = [];
  for (const l of after) {
    if (l.kind === 'COMMIT') {
      s.att = s.att!.filter((a) => a.tx !== l.tx);
      notes.push(`LSN ${l.lsn}: ${l.tx} COMMIT → bỏ ${l.tx} khỏi ATT`);
    } else if (l.kind === 'UPDATE') {
      attSet(l.tx, l.lsn);
      const had = s.dpt!.some((d) => d.page === l.page);
      dptAdd(l.page!, l.lsn);
      notes.push(`LSN ${l.lsn}: ${l.tx} sửa ${l.page} → lastLSN=${l.lsn}${had ? '' : `, thêm ${l.page} vào DPT`}`);
    }
  }
  for (const a of s.att!) a.st = 'loser';
  s.cur = after.map((l) => l.lsn);
  const losers = s.att!.map((a) => a.tx);
  const redoFrom = Math.min(...s.dpt!.map((d) => d.rec));
  r.step({
    title: `Analysis: quét tới cuối log → ${losers.length ? `kẻ thua: ${losers.join(', ')}` : 'không còn tx dở dang'}`,
    note: (
      <>
        <p>Đọc tiếp từ checkpoint tới hết log để cập nhật hai bảng:</p>
        <ul>
          {notes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
        <p>
          Kết quả: transaction còn trong ATT là <b>{losers.length ? losers.join(', ') : '(không có)'}</b>: chưa commit, cần undo. Redo sẽ bắt
          đầu từ recLSN nhỏ nhất trong DPT = <b>{redoFrom}</b>.
        </p>
      </>
    ),
    code: 'recovery:@analysis',
    log: log.os(`analysis done: losers=[${losers.join(',')}], redo from LSN ${redoFrom}`),
  });

  /* ---------- Redo ---------- */
  s.phase = 'redo';
  clearHl();
  s.cur = [redoFrom];
  r.step({
    title: `Redo: lặp lại lịch sử từ LSN ${redoFrom}`,
    note: (
      <>
        <p>
          Redo phát lại <b>mọi</b> thay đổi trong log từ LSN {redoFrom}, kể cả của transaction sẽ bị undo sau đó. Mục tiêu: đưa database về đúng
          trạng thái ngay trước lúc crash ("repeating history"), rồi mới dọn.
        </p>
        <p className="muted">Bản ghi BEGIN, COMMIT, CHECKPOINT không sửa trang nào nên được bỏ qua.</p>
      </>
    ),
    code: 'recovery:@redo-scan',
    log: log.os(`redo from LSN ${redoFrom}`),
  });

  for (const l of s.log.filter((x) => x.durable && x.kind === 'UPDATE' && x.lsn >= redoFrom)) {
    clearHl();
    const p = l.page!;
    const loaded = !!s.buf[p];
    const page = fetch(p);
    s.cur = [l.lsn];
    s.hlPage = p;
    s.hlKey = l.key!;
    const apply = page.lsn < l.lsn;
    const before = page.lsn;
    if (apply) {
      page.vals[l.key!] = l.nw!;
      page.lsn = l.lsn;
      page.dirty = true;
    }
    s.decision = [
      { text: `LSN ${l.lsn}: ${l.key}→${l.nw} trên ${p}`, tone: 'kernel' },
      { text: `pageLSN ${before} ${apply ? '<' : '≥'} ${l.lsn}`, tone: apply ? 'kernel' : 'ok' },
      { text: apply ? '→ áp dụng lại' : '→ bỏ qua, đĩa đã có', tone: apply ? 'kernel' : 'ok' },
    ];
    r.step({
      title: apply ? `Redo LSN ${l.lsn}: ${p} chưa có thay đổi, áp dụng ${l.key}=${l.nw}` : `Redo LSN ${l.lsn}: ${p} đã có rồi, bỏ qua`,
      note: apply ? (
        <p>
          {loaded ? '' : `Nạp ${p} từ đĩa. `}pageLSN của {p} là {before}, nhỏ hơn {l.lsn}: thay đổi này chưa từng tới được đĩa. Ghi lại{' '}
          <code>
            {l.key}={l.nw}
          </code>{' '}
          và đặt pageLSN = {l.lsn}. {!losers.includes(l.tx) ? 'Đây là dữ liệu đã commit suýt bị mất.' : `Dù ${l.tx} sẽ bị undo, vẫn redo trước cho đúng lịch sử.`}
        </p>
      ) : (
        <p>
          {loaded ? '' : `Nạp ${p} từ đĩa. `}pageLSN của {p} là {before} ≥ {l.lsn}: trang trên đĩa đã chứa thay đổi này (vì P2 từng được ghi
          xuống trước crash). Nhờ pageLSN, redo biết bỏ qua; áp dụng lại cũng không sai, nhưng phí công.
        </p>
      ),
      code: 'recovery:@redo',
      log: apply ? log.os(`redo LSN ${l.lsn}: ${p}.${l.key}=${l.nw}`) : log.ok(`redo LSN ${l.lsn}: skip (pageLSN ${before})`),
    });
  }

  /* ---------- Undo ---------- */
  s.phase = 'undo';
  const toUndo = s.log.filter((x) => x.durable && x.kind === 'UPDATE' && losers.includes(x.tx)).sort((a, b) => b.lsn - a.lsn);
  if (toUndo.length === 0) {
    clearHl();
    r.step({
      title: 'Undo: không có gì để hoàn tác',
      note: (
        <p>
          ATT trống: mọi transaction đều đã commit trước crash. Sau redo, database đã đúng: mọi thay đổi đã commit đều có mặt, không có gì
          dở dang.
        </p>
      ),
      code: 'recovery:@undo-scan',
      log: log.ok('undo: nothing'),
    });
  }
  for (const l of toUndo) {
    clearHl();
    const p = l.page!;
    const page = fetch(p);
    const clr = append({ tx: l.tx, kind: 'CLR', page: p, key: l.key, old: l.nw, nw: l.old });
    page.vals[l.key!] = l.old!;
    page.lsn = clr.lsn;
    page.dirty = true;
    s.cur = [l.lsn, clr.lsn];
    s.hlPage = p;
    s.hlKey = l.key!;
    s.decision = [
      { text: `${l.tx} thua: hoàn tác LSN ${l.lsn}`, tone: 'danger' },
      { text: `${l.key}: ${l.nw} → ${l.old}`, tone: 'danger' },
      { text: `ghi CLR LSN ${clr.lsn}`, tone: 'dns' },
    ];
    attSet(l.tx, clr.lsn, 'loser');
    r.step({
      title: `Undo LSN ${l.lsn}: ${l.key} ${l.nw} → ${l.old}, ghi CLR ${clr.lsn}`,
      note: (
        <>
          <p>
            {l.tx} chưa commit nên mọi dấu vết của nó phải biến mất. Đi ngược từ bản ghi mới nhất của {l.tx}, dùng <b>giá trị cũ</b> lưu trong log:{' '}
            <code>
              {l.key}={l.old}
            </code>
            .
          </p>
          <p>
            Trước khi sửa, ghi một <b>CLR</b> (Compensation Log Record) LSN {clr.lsn}. Nếu máy lại crash ngay giữa lúc khôi phục, lần sau redo
            sẽ phát lại cả CLR và biết phần này đã undo xong, không undo hai lần.
          </p>
          <p className="muted">
            CLR chỉ được redo, không bao giờ bị undo. Trong ARIES thật, CLR còn mang con trỏ <code>undoNextLSN</code> tới bản ghi kế tiếp
            cần hoàn tác (theo chuỗi prevLSN của transaction), nên lần khôi phục sau nhảy thẳng qua phần đã undo.
          </p>
        </>
      ),
      code: 'recovery:@undo-scan,@undo',
      log: log.warn(`undo LSN ${l.lsn} (${l.tx}): ${p}.${l.key}=${l.old} · CLR ${clr.lsn}`),
    });
  }
  if (toUndo.length) {
    clearHl();
    const ends: number[] = [];
    for (const tx of losers) ends.push(append({ tx, kind: 'END' }).lsn);
    flush(nextLsn - 10);
    s.att = [];
    s.cur = ends;
    r.step({
      title: `Ghi END cho ${losers.join(', ')}, fsync log`,
      note: (
        <p>
          {losers.join(', ')} đã được hoàn tác hoàn toàn. Bản ghi END đánh dấu nó đã kết thúc, ATT giờ trống. Log được fsync để công sức khôi
          phục không bị mất nếu lại crash.
        </p>
      ),
      code: 'recovery:@end',
      log: log.ok(`END ${losers.join(',')} · flushedLSN=${s.flushed}`),
    });
  }

  /* ---------- Done ---------- */
  s.phase = 'done';
  clearHl();
  const P1 = s.buf.P1 ?? s.disk.P1;
  const P2 = s.buf.P2 ?? s.disk.P2;
  const final = `A=${P1.vals.A}, B=${P1.vals.B}, C=${P2.vals.C}`;
  s.decision = [
    { text: `A=${P1.vals.A} · B=${P1.vals.B} · C=${P2.vals.C}`, tone: 'ok' },
    { text: crash === 'c3' ? 'T1 ✓ và T2 ✓ đều còn' : 'T1 ✓ còn, T2 ✗ biến mất', tone: 'ok' },
  ];
  r.step({
    title: `Khôi phục xong: ${final}`,
    note: (
      <>
        <p>
          {crash === 'c3' ? (
            <>
              Cả T1 (<code>A=70, C=230</code>) và T2 (<code>B=20, C=260</code>) đều đã commit nên đều có mặt.
            </>
          ) : (
            <>
              T1 đã commit: <code>A=70, C=230</code> có mặt dù trước crash chưa trang nào của nó xuống đĩa. T2 chưa commit:{' '}
              <code>B=50</code> và <code>C=230</code> như thể T2 chưa từng chạy, kể cả phần đã lỡ nằm trên đĩa.
            </>
          )}
        </p>
        <p>
          Database mở cửa nhận kết nối. Các trang dirty trong buffer pool sẽ được ghi xuống đĩa dần dần như bình thường, kèm một checkpoint mới.
        </p>
      </>
    ),
    log: log.ok(`recovered: ${final}`),
  });

  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Hai luật: <b>(1)</b> log của một thay đổi phải xuống đĩa trước trang chứa thay đổi đó; <b>(2)</b> COMMIT chỉ trả về sau khi log đã fsync.
          Khôi phục gồm 3 pha: Analysis (dựng lại ATT/DPT từ checkpoint), Redo (lặp lại lịch sử, dùng pageLSN để bỏ qua), Undo (hoàn tác tx
          thua, ghi CLR).
        </p>
        <p>
          Thử đổi <b>thời điểm crash</b> trong Inputs: crash sớm thì mất đuôi log, crash sau khi P2 xuống đĩa thì redo bỏ qua và undo phải sửa
          cả dữ liệu trên đĩa, crash sau khi cả hai commit thì không cần undo.
        </p>
      </>
    ),
    log: log.ok('WAL: log trước, dữ liệu sau'),
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const PHASES: { id: Phase; text: string }[] = [
  { id: 'run', text: 'chạy' },
  { id: 'crash', text: 'CRASH' },
  { id: 'analysis', text: 'analysis' },
  { id: 'redo', text: 'redo' },
  { id: 'undo', text: 'undo' },
  { id: 'done', text: 'xong' },
];

function PageCard({ x, y, id, page, hl, hlKey, where }: { x: number; y: number; id: PageId; page: Page | null; hl: boolean; hlKey: string | null; where: 'ram' | 'disk' }) {
  if (!page)
    return (
      <Box x={x} y={y} w={200} h={84} title={id} sub={where === 'ram' ? 'chưa nạp' : ''} tone="muted" dashed dim />
    );
  const tone: Tone = where === 'ram' ? (page.dirty ? 'danger' : 'app') : 'hw';
  return (
    <Box x={x} y={y} w={200} h={84} title={id} sub={`pageLSN ${page.lsn}${where === 'ram' && page.dirty ? ' · dirty' : ''}`} tone={tone} active={hl}>
      {Object.entries(page.vals).map(([k, v], i) => (
        <text
          key={k}
          x={14 + i * 92}
          y={68}
          fontSize={16}
          fontWeight={hl && hlKey === k ? 700 : 500}
          className="mono"
          style={{ fill: hl && hlKey === k ? 'var(--c-kernel)' : 'var(--text)' }}
        >
          {k} = {v}
        </text>
      ))}
    </Box>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const crash = ['c1', 'c2', 'c3'].includes(String(inputs.crash)) ? String(inputs.crash) : 'c2';
  const pending = s.log.filter((l) => !l.durable && !l.lost);
  const crashed = s.phase !== 'run';

  let px = 940;
  const pills = [...PHASES].reverse().map((p) => {
    const w = p.text.length * 6.7 + 14;
    px -= w;
    const x = px;
    px -= 6;
    const idx = PHASES.findIndex((q) => q.id === s.phase);
    const my = PHASES.findIndex((q) => q.id === p.id);
    const tone: Tone = p.id === 'crash' ? 'danger' : my < idx ? 'ok' : my === idx ? 'kernel' : 'muted';
    return <Pill key={p.id} x={x} y={14} text={p.text} tone={tone} solid={my === idx} />;
  });

  return (
    <Stage label="Mô phỏng WAL và khôi phục sau sự cố">
      <Label x={20} y={30} size={18} weight={700}>
        WAL & recovery (ARIES rút gọn)
      </Label>
      {pills}

      {/* RAM */}
      <Box x={20} y={48} w={440} h={228} title="RAM" sub={crashed && s.phase === 'crash' ? 'đã mất sạch' : 'buffer pool + log buffer'} tone="app" dim={s.phase === 'crash'} />
      {s.phase !== 'crash' && (
        <>
          <PageCard x={34} y={98} id="P1" page={s.buf.P1} hl={s.hlPage === 'P1'} hlKey={s.hlKey} where="ram" />
          <PageCard x={246} y={98} id="P2" page={s.buf.P2} hl={s.hlPage === 'P2'} hlKey={s.hlKey} where="ram" />
        </>
      )}
      <Label x={34} y={212} size={13} tone="muted">
        Log buffer (chưa fsync):
      </Label>
      {pending.length === 0 ? (
        <Label x={34} y={240} size={13} tone="muted">
          (trống)
        </Label>
      ) : (
        pending.map((l, i) => <Pill key={l.lsn} x={34 + i * 64} y={226} text={`LSN ${l.lsn}`} tone="kernel" />)
      )}
      {s.phase === 'crash' && (
        <Label x={240} y={160} anchor="middle" size={40} weight={700} tone="danger">
          ⚡ CRASH
        </Label>
      )}

      {/* Disk */}
      <Box x={20} y={292} w={440} h={238} title="Đĩa (bền vững)" sub="trang dữ liệu + file log" tone="hw" />
      <PageCard x={34} y={344} id="P1" page={s.disk.P1} hl={s.hlDisk === 'P1'} hlKey={null} where="disk" />
      <PageCard x={246} y={344} id="P2" page={s.disk.P2} hl={s.hlDisk === 'P2'} hlKey={null} where="disk" />
      <Label x={34} y={462} size={15} weight={600} tone="hw" mono>
        flushedLSN = {s.flushed}
      </Label>
      <Label x={34} y={488} size={13} tone="muted">
        Log trên đĩa: mọi bản ghi có LSN ≤ flushedLSN.
      </Label>
      <Label x={34} y={510} size={13} tone="muted">
        Trang trên đĩa có thể cũ hơn hoặc mới hơn log đã commit.
      </Label>

      {/* Log */}
      <Box x={476} y={48} w={250} h={482} title="WAL (log)" sub="LSN · tx · nội dung" tone="kernel" />
      <Html x={486} y={96} w={230} h={428}>
        <div style={{ fontFamily: 'var(--mono)', fontSize: 12 }}>
          {s.log.length === 0 && <div style={{ color: 'var(--muted)', fontFamily: 'var(--hand)', fontSize: 14 }}>(trống)</div>}
          {s.log.map((l) => {
            const on = s.cur.includes(l.lsn);
            const tone = l.kind === 'CLR' || l.kind === 'END' ? 'var(--c-dns)' : l.kind === 'COMMIT' ? 'var(--c-ok)' : l.kind === 'CKPT' ? 'var(--c-hw)' : 'var(--text)';
            return (
              <div
                key={l.lsn}
                style={{
                  display: 'flex',
                  gap: 8,
                  lineHeight: '23px',
                  padding: '0 6px',
                  borderRadius: 5,
                  background: on ? 'color-mix(in srgb, var(--c-kernel) 25%, transparent)' : 'transparent',
                  fontWeight: on ? 700 : 400,
                  opacity: l.lost ? 0.45 : l.durable ? 1 : 0.75,
                  textDecoration: l.lost ? 'line-through' : 'none',
                  fontStyle: l.durable ? 'normal' : 'italic',
                  whiteSpace: 'nowrap',
                }}
              >
                <span style={{ width: 28, textAlign: 'right', color: 'var(--muted)' }}>{l.lsn}</span>
                <span style={{ width: 18 }}>{l.tx}</span>
                <span style={{ color: tone }}>{recText(l)}</span>
              </div>
            );
          })}
        </div>
      </Html>

      {/* ATT / DPT */}
      <Box x={742} y={48} w={198} h={150} title="Bảng giao dịch (ATT)" tone="app" dim={s.att === null} />
      <Html x={752} y={80} w={178} h={112}>
        <div style={{ fontFamily: 'var(--mono)', fontSize: 12, lineHeight: '22px' }}>
          {s.att === null ? (
            <div style={{ color: 'var(--c-danger)', fontFamily: 'var(--hand)', fontSize: 14 }}>(mất cùng RAM)</div>
          ) : s.att.length === 0 ? (
            <div style={{ color: 'var(--muted)', fontFamily: 'var(--hand)', fontSize: 14 }}>(không có tx dở dang)</div>
          ) : (
            s.att.map((a) => (
              <div key={a.tx} style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>{a.tx}</span>
                <span>last {a.last}</span>
                <span style={{ color: a.st === 'loser' ? 'var(--c-danger)' : 'var(--muted)' }}>{a.st === 'loser' ? 'thua' : 'chạy'}</span>
              </div>
            ))
          )}
        </div>
      </Html>
      <Box x={742} y={212} w={198} h={130} title="Trang bẩn (DPT)" tone="danger" dim={s.dpt === null} />
      <Html x={752} y={244} w={178} h={92}>
        <div style={{ fontFamily: 'var(--mono)', fontSize: 12, lineHeight: '22px' }}>
          {s.dpt === null ? (
            <div style={{ color: 'var(--c-danger)', fontFamily: 'var(--hand)', fontSize: 14 }}>(mất cùng RAM)</div>
          ) : s.dpt.length === 0 ? (
            <div style={{ color: 'var(--muted)', fontFamily: 'var(--hand)', fontSize: 14 }}>(trống)</div>
          ) : (
            s.dpt.map((d) => (
              <div key={d.page} style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>{d.page}</span>
                <span>recLSN {d.rec}</span>
              </div>
            ))
          )}
        </div>
      </Html>
      <Box x={742} y={356} w={198} h={174} title="Quyết định" sub={`crash: ${crash}`} tone="dns" active={s.decision.length > 0} />
      <Html x={752} y={406} w={178} h={118}>
        <div style={{ fontFamily: 'var(--mono)', fontSize: 12, lineHeight: '20px' }}>
          {s.decision.length === 0 ? (
            <div style={{ color: 'var(--muted)', fontFamily: 'var(--hand)', fontSize: 14 }}>
              {s.phase === 'run' ? 'Đang chạy bình thường' : '(chờ redo/undo)'}
            </div>
          ) : (
            s.decision.map((d, i) => (
              <div key={i} style={{ color: `var(--c-${d.tone})`, fontWeight: i === s.decision.length - 1 ? 700 : 400 }}>
                {d.text}
              </div>
            ))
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
      <h2>Vì sao cần WAL?</h2>
      <p>
        Database hứa hai điều (chữ A và D trong ACID): transaction đã COMMIT thì <b>bền</b> (durability), transaction chưa xong thì{' '}
        <b>không để lại gì</b> (atomicity). Cách ngây thơ là ghi mọi trang bị sửa xuống đĩa trước khi trả lời COMMIT: chậm (nhiều lần ghi ngẫu
        nhiên) và vẫn không an toàn (mất điện giữa chừng khi mới ghi được nửa số trang). WAL giải quyết bằng cách ghi <b>nhật ký</b> tuần tự,
        nhỏ gọn, và chỉ cần nhật ký đó xuống đĩa lúc COMMIT.
      </p>

      <h2>Hai luật và ba pha</h2>
      <ul>
        <li>
          <b>Luật WAL</b>: trước khi một trang dirty được ghi xuống đĩa, log tới pageLSN của nó phải xuống đĩa trước.
        </li>
        <li>
          <b>Luật commit</b>: COMMIT chỉ trả về khi bản ghi COMMIT đã được fsync.
        </li>
      </ul>
      <table>
        <thead>
          <tr>
            <th>Pha</th>
            <th>Làm gì</th>
            <th>Vì sao</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Analysis</td>
            <td>Từ checkpoint, dựng lại ATT (tx dở dang) và DPT (trang có thể chưa ghi)</td>
            <td>Biết phải redo từ đâu và undo ai</td>
          </tr>
          <tr>
            <td>Redo</td>
            <td>Phát lại mọi UPDATE/CLR từ min recLSN, bỏ qua nếu pageLSN ≥ LSN</td>
            <td>Lấy lại thay đổi đã commit chưa kịp xuống đĩa</td>
          </tr>
          <tr>
            <td>Undo</td>
            <td>Hoàn tác tx thua từ mới tới cũ, ghi CLR</td>
            <td>Xoá dấu vết tx chưa commit (kể cả phần đã lỡ xuống đĩa)</td>
          </tr>
        </tbody>
      </table>

      <h2>Steal / No-force</h2>
      <p>
        <b>Steal</b>: cho phép ghi trang chứa dữ liệu chưa commit xuống đĩa (cần undo). <b>No-force</b>: không bắt ghi trang lúc commit (cần
        redo). Đây là tổ hợp linh hoạt và nhanh nhất, và là lý do ARIES cần cả redo lẫn undo.
      </p>

      <h2>PostgreSQL và InnoDB thật làm gì</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>PostgreSQL</th>
            <th>MySQL InnoDB</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Undo khi khôi phục</td>
            <td>
              Không có pha undo. Nhờ <a href="#/lesson/mvcc">MVCC</a>, phiên bản của tx chưa commit cứ nằm đó; xid không có COMMIT bị coi là
              aborted, người đọc tự bỏ qua, VACUUM dọn sau
            </td>
            <td>Redo log trước, rồi rollback các tx dở dang bằng undo log (chạy nền, DB mở cửa sớm)</td>
          </tr>
          <tr>
            <td>Checkpoint</td>
            <td>Ghi mọi trang dirty (dàn trải); redo từ điểm REDO của checkpoint</td>
            <td>Fuzzy: checkpoint LSN = LSN cũ nhất còn dirty, flush dần</td>
          </tr>
          <tr>
            <td>Chống trang ghi dở (torn page)</td>
            <td>
              <code>full_page_writes</code>: lần đầu sửa một trang sau checkpoint, ghi cả trang vào WAL (WAL tăng vọt ngay sau mỗi checkpoint)
            </td>
            <td>Doublewrite buffer: ghi trang ra vùng đệm trước, rồi mới ghi vào chỗ thật</td>
          </tr>
          <tr>
            <td>Độ bền lúc COMMIT</td>
            <td>
              <code>synchronous_commit</code> (on/off/remote_apply…)
            </td>
            <td>
              <code>innodb_flush_log_at_trx_commit</code> (1 = fsync mỗi commit; 2, 0 = có thể mất ~1 giây) và <code>sync_binlog=1</code>
            </td>
          </tr>
        </tbody>
      </table>
      <p>
        Cả hai đều dùng <b>group commit</b>: nhiều transaction commit cùng lúc chia nhau một lần fsync, nên thông lượng commit không bị giới
        hạn bởi số fsync/giây của đĩa.
      </p>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"COMMIT xong là dữ liệu đã ở trong file bảng."</b> Không. Nó ở trong log; file bảng được cập nhật sau (checkpoint, background
          writer).
        </li>
        <li>
          <b>"Tắt fsync cho nhanh cũng được."</b> <code>fsync=off</code> có thể làm hỏng cả database khi mất điện. Muốn đánh đổi an toàn, dùng{' '}
          <code>synchronous_commit=off</code>: chỉ có thể mất vài transaction cuối, không hỏng dữ liệu.
        </li>
        <li>
          <b>"Checkpoint càng thưa càng tốt."</b> Thưa thì ít I/O lúc chạy (và ít full-page write), nhưng khôi phục lâu hơn vì phải redo nhiều
          log hơn, và tốn chỗ chứa WAL. Ở Postgres, checkpoint đến sớm vì đầy <code>max_wal_size</code> (thấy "checkpoints are occurring too
          frequently" trong log) là dấu hiệu nên tăng giá trị này.
        </li>
        <li>
          <b>"Transaction dài không ảnh hưởng WAL."</b> Một transaction sửa hàng triệu hàng sinh hàng GB WAL, làm replica trễ và (ở InnoDB) undo
          log phình. Chia nhỏ batch: mỗi transaction vài nghìn hàng.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <p>
        WAL cũng là nền của replication: Postgres streaming replication gửi chính WAL sang replica để redo. MySQL thì khác: replication dùng{' '}
        <b>binlog</b>, một log logic riêng ở tầng server, tách khỏi redo log của InnoDB; hai log được giữ nhất quán bằng commit hai pha nội bộ.
        Ý tưởng "log trước, dữ liệu sau" xuất hiện cả ở <a href="#/lesson/lsm-tree">LSM tree</a>, file system journaling (
        <a href="#/lesson/file-system">File system</a>), Kafka, và <a href="#/lesson/raft">Raft</a>.
      </p>
      <pre>
        <code>{`-- Postgres
SELECT pg_current_wal_lsn();                 -- LSN hiện tại
SHOW synchronous_commit;  SHOW checkpoint_timeout;  SHOW max_wal_size;
SELECT wal_records, wal_fpi, wal_bytes FROM pg_stat_wal;   -- fpi = full-page image
SELECT * FROM pg_stat_checkpointer;          -- PG 17+ (bản cũ: pg_stat_bgwriter)
ALTER SYSTEM SET log_checkpoints = on;       -- ghi thời gian mỗi checkpoint vào log

-- Replica trễ bao nhiêu byte WAL?
SELECT client_addr, state,
       pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn) AS lag_bytes
FROM pg_stat_replication;

-- xem các bản ghi WAL (shell)
pg_waldump $PGDATA/pg_wal/000000010000000000000001 | head

-- MySQL InnoDB
SHOW ENGINE INNODB STATUS\\G                  -- mục LOG: Log sequence number, Last checkpoint at
SHOW VARIABLES LIKE 'innodb_flush_log_at_trx_commit';`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'wal-recovery',
  section: 'db',
  order: 510,
  level: 'Middle',
  title: 'WAL & khôi phục sau sự cố',
  short: 'WAL & recovery',
  summary: 'Ghi log trước khi ghi dữ liệu. Mất điện giữa chừng vẫn khôi phục đúng nhờ redo và undo.',
  code: [{ name: 'recovery', lang: 'go', source: '', variants: CODE, caption: 'WAL + khôi phục kiểu ARIES rút gọn' }],
  inputs: [
    {
      key: 'crash',
      label: 'Thời điểm crash',
      type: 'select',
      options: [
        { value: 'c1', label: 'Sau T1 COMMIT, đuôi log của T2 còn trong RAM' },
        { value: 'c2', label: 'Sau khi trang P2 (dữ liệu chưa commit) xuống đĩa' },
        { value: 'c3', label: 'Sau khi cả T1 và T2 đã COMMIT' },
      ],
    },
  ],
  defaults: { crash: 'c2' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'RAM / trang sạch' },
    { tone: 'danger', label: 'Trang dirty / undo' },
    { tone: 'hw', label: 'Đĩa' },
    { tone: 'kernel', label: 'Log / redo' },
    { tone: 'dns', label: 'CLR / quyết định' },
    { tone: 'ok', label: 'COMMIT / bỏ qua an toàn' },
  ],
};

export default lesson;
