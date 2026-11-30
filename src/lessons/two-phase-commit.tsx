import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Label, Packet, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type PState = 'idle' | 'working' | 'prepared' | 'committed' | 'aborted' | 'blocked';

interface Part {
  name: string;
  db: string;
  work: string;
  lock: string;
  state: PState;
  vote: 'YES' | 'NO' | null;
  locked: boolean;
}

interface Msg {
  key: string;
  /** -1 = coordinator. */
  from: number;
  to: number;
  text: string;
  tone: Tone;
  drop?: boolean;
}

interface S {
  coord: { state: string; tone: Tone; down: boolean };
  clog: string[];
  ps: Part[];
  msgs: Msg[];
  other: { text: string; tone: Tone } | null;
  clock: number;
  hl: number[];
}

const COORD: CodeFile['variants'] = {
  go: {
    file: 'coordinator.go',
    source: `// coordinator.go
func (c *Coordinator) CommitTx(ctx context.Context, tx Tx, parts []Participant) { «begin»
	c.log.Write("BEGIN", tx.ID) «begin»
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second) // im lặng quá hạn = NO «prepare»
	defer cancel()
	votes := make([]Vote, len(parts)) «prepare»
	var wg sync.WaitGroup
	for i, p := range parts { // pha 1: gửi PREPARE song song «prepare»
		wg.Go(func() { votes[i] = p.Prepare(ctx, tx.ID) }) // lỗi/timeout → No «prepare»
	}
	wg.Wait() «prepare»
	decision := Commit «decide»
	if slices.Contains(votes, No) { «decide»
		decision = Abort «decide»
	} «decide»
	c.log.WriteSync(decision, tx.ID) // ĐIỂM QUYẾT ĐỊNH (fsync) «commitpoint»
	for _, p := range parts { // pha 2: thông báo kết quả «phase2»
		retryForever(func() error { return p.Finish(tx.ID, decision) }) «phase2»
	} «phase2»
	c.log.Write("END", tx.ID) «end»
}
`,
  },
  node: {
    file: 'coordinator.ts',
    source: `// coordinator.ts
async function commitTx(tx: Tx, participants: Participant[]) { «begin»
  await log.write("BEGIN", tx.id); «begin»
  const votes = await Promise.all(participants.map((p) => // pha 1: PREPARE song song «prepare»
    p.prepare(tx.id, AbortSignal.timeout(5000)).catch(() => "NO"))); // lỗi hoặc im lặng = NO «prepare»
  const decision = votes.every((v) => v === "YES") ? "COMMIT" : "ABORT"; «decide»
  await log.writeSync(decision, tx.id);          // ĐIỂM QUYẾT ĐỊNH (fsync) «commitpoint»
  for (const p of participants)                  // pha 2: thông báo kết quả «phase2»
    await retryForever(() => p.finish(tx.id, decision)); «phase2»
  await log.write("END", tx.id); «end»
}
`,
  },
  java: {
    file: 'Coordinator.java',
    source: `// Coordinator.java
void commitTx(Tx tx, List<Participant> parts) { «begin»
  log.write("BEGIN", tx.id()); «begin»
  List<CompletableFuture<Vote>> votes = parts.stream()      // pha 1: PREPARE song song «prepare»
      .map(p -> CompletableFuture.supplyAsync(() -> p.prepare(tx.id())) «prepare»
          .completeOnTimeout(Vote.NO, 5, TimeUnit.SECONDS)  // im lặng = NO «prepare»
          .exceptionally(e -> Vote.NO)) «prepare»
      .toList(); «prepare»
  boolean allYes = votes.stream().allMatch(f -> f.join() == Vote.YES); «decide»
  Decision decision = allYes ? Decision.COMMIT : Decision.ABORT; «decide»
  log.writeSync(decision, tx.id());              // ĐIỂM QUYẾT ĐỊNH (fsync) «commitpoint»
  for (Participant p : parts)                    // pha 2: thông báo kết quả «phase2»
    retryForever(() -> p.finish(tx.id(), decision)); «phase2»
  log.write("END", tx.id()); «end»
}
`,
  },
  csharp: {
    file: 'Coordinator.cs',
    source: `// Coordinator.cs
async Task CommitTxAsync(Tx tx, IReadOnlyList<IParticipant> parts) «begin»
{
    await log.WriteAsync("BEGIN", tx.Id); «begin»
    var votes = await Task.WhenAll(parts.Select(async p => // pha 1: PREPARE song song «prepare»
    { «prepare»
        try { return await p.PrepareAsync(tx.Id).WaitAsync(TimeSpan.FromSeconds(5)); } «prepare»
        catch { return Vote.No; }                   // lỗi hoặc im lặng = NO «prepare»
    })); «prepare»
    var decision = votes.All(v => v == Vote.Yes) ? Decision.Commit : Decision.Abort; «decide»
    await log.WriteSyncAsync(decision, tx.Id);     // ĐIỂM QUYẾT ĐỊNH (fsync) «commitpoint»
    foreach (var p in parts)                       // pha 2: thông báo kết quả «phase2»
        await RetryForeverAsync(() => p.FinishAsync(tx.Id, decision)); «phase2»
    await log.WriteAsync("END", tx.Id); «end»
}
`,
  },
  rust: {
    file: 'coordinator.rs',
    source: `// coordinator.rs (tokio + futures)
async fn commit_tx(&self, tx: &Tx, parts: &[Participant]) { «begin»
    self.log.write("BEGIN", tx.id).await; «begin»
    let votes = join_all(parts.iter().map(|p| async { // pha 1: PREPARE song song «prepare»
        // lỗi hoặc im lặng quá 5s = NO «prepare»
        matches!(timeout(Duration::from_secs(5), p.prepare(tx.id)).await, Ok(Ok(Vote::Yes))) «prepare»
    })).await; «prepare»
    let decision = if votes.iter().all(|&yes| yes) { Decision::Commit } else { Decision::Abort }; «decide»
    self.log.write_sync(decision, tx.id).await;    // ĐIỂM QUYẾT ĐỊNH (fsync) «commitpoint»
    for p in parts {                               // pha 2: thông báo kết quả «phase2»
        retry_forever(|| p.finish(tx.id, decision)).await; «phase2»
    } «phase2»
    self.log.write("END", tx.id).await; «end»
}
`,
  },
};

const PART: CodeFile['variants'] = {
  go: {
    file: 'participant.go',
    source: `// participant.go (mỗi DB một bản)
func (p *Participant) Prepare(ctx context.Context, txID string) Vote { «vote»
	if !p.canCommit(ctx, txID) { «vote»
		p.rollback(txID) // còn tự huỷ được «vote»
		return No «vote»
	} «vote»
	p.wal.WriteSync("PREPARED", txID) // fsync: hứa sẽ commit nếu được bảo «prepared»
	return Yes                         // từ đây KHÔNG được tự quyết nữa «yes»
}

func (p *Participant) Finish(txID string, d Decision) error { «finish»
	if d == Commit { «finish»
		p.wal.WriteSync("COMMIT", txID) «finish»
	} else { «finish»
		p.rollback(txID) «finish»
	} «finish»
	p.releaseLocks(txID) «finish»
	return nil «finish»
}

func (p *Participant) onTimeoutWhilePrepared(txID string) { «timeout»
	if d, ok := p.askPeers(txID); ok { // có ai biết quyết định không? «ask»
		p.Finish(txID, d) «ask»
		return «ask»
	} «ask»
	// không ai biết → chờ coordinator: BLOCKED, vẫn giữ khoá «blocked»
}
`,
  },
  node: {
    file: 'participant.ts',
    source: `// participant.ts (mỗi DB một bản)
async function prepare(txId: string): Promise<Vote> { «vote»
  if (!(await canCommit(txId))) { await rollback(txId); return "NO"; } // còn tự huỷ được «vote»
  await wal.writeSync("PREPARED", txId);   // fsync: hứa sẽ commit nếu được bảo «prepared»
  return "YES";                            // từ đây KHÔNG được tự quyết nữa «yes»
}

async function finish(txId: string, decision: Decision) { «finish»
  if (decision === "COMMIT") await wal.writeSync("COMMIT", txId); else await rollback(txId); «finish»
  releaseLocks(txId); «finish»
} «finish»

async function onTimeoutWhilePrepared(txId: string) { «timeout»
  const d = await askPeers(txId);          // có ai biết quyết định không? «ask»
  if (d) return finish(txId, d); «ask»
  // không ai biết → chờ coordinator: BLOCKED, vẫn giữ khoá «blocked»
}
`,
  },
  java: {
    file: 'Participant.java',
    source: `// Participant.java (mỗi DB một bản)
Vote prepare(String txId) { «vote»
  if (!canCommit(txId)) { rollback(txId); return Vote.NO; } // còn tự huỷ được «vote»
  wal.writeSync("PREPARED", txId);   // fsync: hứa sẽ commit nếu được bảo «prepared»
  return Vote.YES;                   // từ đây KHÔNG được tự quyết nữa «yes»
}

void finish(String txId, Decision d) { «finish»
  if (d == Decision.COMMIT) wal.writeSync("COMMIT", txId); else rollback(txId); «finish»
  releaseLocks(txId); «finish»
} «finish»

void onTimeoutWhilePrepared(String txId) { «timeout»
  Optional<Decision> d = askPeers(txId); // có ai biết quyết định không? «ask»
  d.ifPresent(x -> finish(txId, x)); «ask»
  // rỗng: không ai biết → chờ coordinator: BLOCKED, vẫn giữ khoá «blocked»
}
`,
  },
  csharp: {
    file: 'Participant.cs',
    source: `// Participant.cs (mỗi DB một bản)
async Task<Vote> PrepareAsync(string txId) «vote»
{ «vote»
    if (!await CanCommitAsync(txId)) { await RollbackAsync(txId); return Vote.No; } // còn tự huỷ được «vote»
    await wal.WriteSyncAsync("PREPARED", txId); // fsync: hứa sẽ commit nếu được bảo «prepared»
    return Vote.Yes;                            // từ đây KHÔNG được tự quyết nữa «yes»
}

async Task FinishAsync(string txId, Decision d) «finish»
{ «finish»
    if (d == Decision.Commit) await wal.WriteSyncAsync("COMMIT", txId); else await RollbackAsync(txId); «finish»
    ReleaseLocks(txId); «finish»
} «finish»

async Task OnTimeoutWhilePreparedAsync(string txId) «timeout»
{
    if (await AskPeersAsync(txId) is { } d)     // có ai biết quyết định không? «ask»
        await FinishAsync(txId, d); «ask»
    // null: không ai biết → chờ coordinator: BLOCKED, vẫn giữ khoá «blocked»
}
`,
  },
  rust: {
    file: 'participant.rs',
    source: `// participant.rs (mỗi DB một bản)
async fn prepare(&self, tx_id: TxId) -> Result<Vote> { «vote»
    if !self.can_commit(tx_id).await? { self.rollback(tx_id).await?; return Ok(Vote::No); } // còn tự huỷ được «vote»
    self.wal.write_sync("PREPARED", tx_id).await?; // fsync: hứa sẽ commit nếu được bảo «prepared»
    Ok(Vote::Yes)                                  // từ đây KHÔNG được tự quyết nữa «yes»
}

async fn finish(&self, tx_id: TxId, d: Decision) -> Result<()> { «finish»
    match d { «finish»
        Decision::Commit => self.wal.write_sync("COMMIT", tx_id).await?, «finish»
        Decision::Abort => self.rollback(tx_id).await?, «finish»
    } «finish»
    self.release_locks(tx_id); «finish»
    Ok(()) «finish»
}

async fn on_timeout_while_prepared(&self, tx_id: TxId) -> Result<()> { «timeout»
    if let Some(d) = self.ask_peers(tx_id).await { // có ai biết quyết định không? «ask»
        return self.finish(tx_id, d).await; «ask»
    } «ask»
    Ok(()) // không ai biết → chờ coordinator: BLOCKED, vẫn giữ khoá «blocked»
}
`,
  },
};

const STATE_TONE: Record<PState, Tone> = {
  idle: 'muted',
  working: 'app',
  prepared: 'kernel',
  committed: 'ok',
  aborted: 'danger',
  blocked: 'danger',
};
const STATE_LABEL: Record<PState, string> = {
  idle: 'IDLE',
  working: 'ĐANG LÀM',
  prepared: 'PREPARED',
  committed: 'COMMITTED',
  aborted: 'ABORTED',
  blocked: 'BLOCKED',
};

function build(inputs: Record<string, unknown>) {
  const p2No = String(inputs.votes ?? 'yes') === 'p2no';
  const crash = String(inputs.crash ?? 'prepare');

  const r = recorder<S>({
    coord: { state: 'chờ', tone: 'muted', down: false },
    clog: [],
    ps: [
      { name: 'P1 · Kho', db: 'inventory-db', work: 'stock[sku-42] − 1', lock: 'sku-42', state: 'idle', vote: null, locked: false },
      { name: 'P2 · Ví', db: 'wallet-db', work: 'balance[u7] − 450k', lock: 'ví u7', state: 'idle', vote: null, locked: false },
      { name: 'P3 · Giao hàng', db: 'shipping-db', work: 'INSERT shipment', lock: 'đơn 1001', state: 'idle', vote: null, locked: false },
    ],
    msgs: [],
    other: null,
    clock: 0,
    hl: [],
  });
  const s = r.state;
  const all = [0, 1, 2];
  const toAll = (text: string, tone: Tone, tag: string, only?: number[]) => {
    s.msgs = all
      .filter((i) => !only || only.includes(i))
      .map((i) => ({ key: `${tag}-${i}`, from: -1, to: i, text, tone }));
  };
  const finish = (i: number, d: 'COMMIT' | 'ABORT') => {
    s.ps[i].state = d === 'COMMIT' ? 'committed' : 'aborted';
    s.ps[i].locked = false;
  };

  /* ---------- 0. Bối cảnh ---------- */
  r.step({
    title: 'Một giao dịch, ba database',
    note: (
      <>
        <p>
          Đặt đơn 1001 cần ba việc ở <b>ba database khác nhau</b>: trừ kho, trừ tiền trong ví, tạo vận đơn. Yêu cầu: hoặc cả ba cùng xảy ra,
          hoặc không việc nào xảy ra (atomicity). Mỗi DB tự đảm bảo được điều đó cho riêng mình, nhưng không DB nào biết hai DB kia làm gì.
        </p>
        <p>
          <b>Two-phase commit (2PC)</b> thêm một <b>coordinator</b> đứng ra hỏi ý kiến rồi tuyên bố kết quả chung.
        </p>
      </>
    ),
    log: log.os(`votes=${p2No ? 'P2 NO' : 'all YES'}, crash=${crash}`),
  });

  r.step(
    {
      title: 'Coordinator ghi BEGIN T1 vào log',
      note: (
        <p>
          Coordinator đặt id cho giao dịch (T1) và ghi <code>BEGIN T1</code> xuống log trên đĩa của chính nó. Log này là trí nhớ của
          coordinator: nếu nó sập và khởi động lại, nó đọc log để biết mình đang dở dang những giao dịch nào.
        </p>
      ),
      code: 'coordinator:@begin',
      log: log.app('coordinator: BEGIN T1'),
    },
    () => {
      s.clog.push('BEGIN T1');
      s.coord = { state: 'BEGIN T1', tone: 'app', down: false };
    },
  );

  r.step(
    {
      title: 'Mỗi participant làm phần việc của mình và giữ khoá',
      note: (
        <>
          <p>
            Mỗi participant thực hiện phần việc trong một transaction cục bộ <b>chưa commit</b>. Để không ai khác chen vào, chúng{' '}
            <b>giữ khoá</b> trên các dòng liên quan (sku-42, ví u7…).
          </p>
          <p>Khoá giữ càng lâu, các request khác muốn đụng vào cùng dòng càng phải chờ lâu.</p>
        </>
      ),
      log: log.os('P1,P2,P3: làm việc, giữ khoá'),
    },
    () => {
      for (const p of s.ps) {
        p.state = 'working';
        p.locked = true;
      }
      s.hl = all;
    },
  );

  /* ---------- Pha 1 ---------- */
  r.step(
    {
      title: 'Pha 1: coordinator gửi PREPARE',
      note: (
        <p>
          Câu hỏi PREPARE nghĩa là: "Nếu tôi bảo commit, bạn có <b>chắc chắn</b> commit được không, kể cả khi bạn vừa mất điện rồi khởi động
          lại?" Trả lời YES là một <b>lời hứa</b>, không phải ý kiến.
        </p>
      ),
      code: 'coordinator:@prepare',
      log: log.net('coordinator → P1,P2,P3: PREPARE T1'),
    },
    () => {
      s.clock = 1;
      s.coord.state = 'chờ phiếu';
      toAll('PREPARE', 'app', 'prep');
      s.hl = [];
    },
  );

  r.step(
    {
      title: p2No ? 'P1, P3 bỏ phiếu YES; P2 bỏ phiếu NO' : 'Cả ba ghi PREPARED xuống đĩa và bỏ phiếu YES',
      note: (
        <>
          <p>
            Participant kiểm tra mọi ràng buộc, rồi ghi bản ghi <code>PREPARED</code> vào WAL của nó và fsync. Nhờ vậy, kể cả mất điện, khi
            khởi động lại nó vẫn nhớ mình đã hứa, và vẫn giữ các khoá. Sau đó trả lời <b>YES</b>.
          </p>
          {p2No ? (
            <p>
              P2 phát hiện số dư ví u7 không đủ 450k. Nó trả lời <b>NO</b> và tự rollback ngay, thả khoá. Bỏ phiếu NO thì được tự huỷ, vì
              chắc chắn kết quả chung sẽ là ABORT.
            </p>
          ) : (
            <p>
              Một khi đã trả lời YES, participant <b>mất quyền tự quyết</b>: không được tự commit (có thể bên khác nói NO), cũng không được tự
              abort (có thể coordinator đã quyết COMMIT).
            </p>
          )}
        </>
      ),
      code: p2No ? 'participant:@vote,@prepared,@yes' : 'participant:@prepared,@yes',
      log: p2No ? [log.ok('P1, P3: PREPARED → YES'), log.warn('P2: số dư không đủ → NO, rollback')] : log.ok('P1, P2, P3: PREPARED → YES'),
    },
    () => {
      s.clock = 2;
      s.msgs = all.map((i) => {
        const no = p2No && i === 1;
        const p = s.ps[i];
        p.vote = no ? 'NO' : 'YES';
        if (no) {
          p.state = 'aborted';
          p.locked = false;
        } else p.state = 'prepared';
        return { key: `vote-${i}`, from: i, to: -1, text: no ? 'NO' : 'YES', tone: no ? 'danger' : 'ok' };
      });
      s.hl = all;
    },
  );

  r.step(
    {
      title: 'Một request khác bị chặn vì khoá',
      note: (
        <p>
          Đúng lúc này một khách khác muốn mua sku-42. Câu <code>UPDATE stock … WHERE sku='sku-42'</code> trên inventory-db phải{' '}
          <b>chờ khoá</b> mà T1 đang giữ. Bình thường T1 chỉ giữ vài mili giây nên không ai để ý.
        </p>
      ),
      log: log.os('inventory-db: UPDATE sku-42 … waiting for lock (T1)'),
    },
    () => {
      s.clock = 3;
      s.msgs = [];
      s.other = { text: 'chờ khoá sku-42 …', tone: 'kernel' };
      s.hl = [0];
    },
  );

  const decision: 'COMMIT' | 'ABORT' = p2No ? 'ABORT' : 'COMMIT';

  if (crash === 'prepare') {
    /* ---------- Coordinator chết trước khi quyết ---------- */
    r.step(
      {
        title: 'Coordinator sập trước khi ghi quyết định',
        note: (
          <>
            <p>
              Coordinator nhận đủ phiếu nhưng sập <b>trước dòng ghi quyết định</b> (fsync), tức là trước khi quyết định nằm trên đĩa. Không ai trên đời biết kết quả
              của T1, vì kết quả chưa từng tồn tại.
            </p>
          </>
        ),
        code: 'coordinator:@decide,@commitpoint',
        log: log.warn('coordinator: crashed (chưa ghi quyết định)'),
      },
      () => {
        s.clock = 4;
        s.coord = { state: 'SẬP', tone: 'danger', down: true };
        s.hl = [];
      },
    );
    const waiting = all.filter((i) => s.ps[i].state === 'prepared');
    r.step(
      {
        title: 'Participant chờ… và chờ',
        note: (
          <p>
            {waiting.map((i) => s.ps[i].name.split(' ')[0]).join(', ')} đang PREPARED và đợi pha 2. Không có tin gì. Chúng không được tự commit,
            cũng không được tự abort, nên cứ <b>giữ khoá</b>. Request mua sku-42 vẫn đang treo.
          </p>
        ),
        code: 'participant:@timeout',
        log: log.warn('PREPARED, không có quyết định… timeout'),
      },
      () => {
        s.clock = 30;
        s.other = { text: 'chờ khoá sku-42 … 30s', tone: 'danger' };
        s.hl = waiting;
      },
    );
    if (p2No) {
      r.step(
        {
          title: 'P3 hỏi các participant khác: P2 đã bỏ phiếu NO',
          note: (
            <>
              <p>
                Hết timeout, P3 hỏi các participant khác (<b>cooperative termination</b>). P2 trả lời: "Tôi đã bỏ phiếu NO và rollback rồi". Thế
                thì kết quả chung <b>chắc chắn</b> là ABORT. P1 và P3 tự abort an toàn, thả khoá.
              </p>
              <p>Hỏi nhau chỉ giúp được khi có ai đó biết hoặc suy ra được kết quả.</p>
            </>
          ),
          code: 'participant:@ask',
          log: [log.net('P3 → P2: T1 thế nào?'), log.ok('P2: đã NO → P1, P3 abort, thả khoá')],
        },
        () => {
          s.clock = 31;
          s.msgs = [
            { key: 'ask-2', from: 2, to: 1, text: 'T1?', tone: 'dns' },
            { key: 'ans-2', from: 1, to: 2, text: 'đã NO', tone: 'danger' },
          ];
          finish(0, 'ABORT');
          finish(2, 'ABORT');
          s.other = { text: 'có khoá, chạy tiếp ✓', tone: 'ok' };
          s.hl = [0, 2];
        },
      );
    } else {
      r.step(
        {
          title: 'P3 hỏi P1, P2: không ai biết',
          note: (
            <>
              <p>
                P3 hỏi các participant khác. P1, P2 đều trả lời: "Tôi cũng PREPARED, cũng đang chờ". Cả ba đã bỏ phiếu YES, nhưng như thế{' '}
                <b>chưa đủ</b> để commit: chỉ coordinator mới có quyền quyết. Có thể nó đã ghi ABORT (ví dụ vì timeout chờ một phiếu đến
                muộn) hoặc COMMIT xuống log rồi mới chết. Khi khởi động lại, nó sẽ thi hành đúng quyết định trong log. Đoán bừa lúc này có
                thể ngược với quyết định đó.
              </p>
              <p>
                Không ai dám quyết. Cả ba chuyển sang <b>BLOCKED</b>. Đây là điểm yếu chí mạng của 2PC: nó là giao thức <b>blocking</b>.
              </p>
            </>
          ),
          code: 'participant:@ask,@blocked',
          log: [log.net('P3 → P1, P2: T1 thế nào?'), log.warn('P1, P2: cũng PREPARED → không ai biết → BLOCKED')],
        },
        () => {
          s.clock = 31;
          s.msgs = [
            { key: 'ask-0', from: 2, to: 0, text: 'T1?', tone: 'dns' },
            { key: 'ask-1', from: 2, to: 1, text: '?', tone: 'dns' },
          ];
          for (const i of all) s.ps[i].state = 'blocked';
          s.hl = all;
        },
      );
      r.step(
        {
          title: 'Hậu quả: khoá bị giữ cho tới khi coordinator quay lại',
          note: (
            <>
              <p>
                Coordinator có thể mất 5 phút để khởi động lại, hoặc vài giờ nếu máy hỏng ổ. Suốt thời gian đó: sku-42 không bán được, ví u7
                không trả được, mọi request đụng vào các dòng này xếp hàng, connection pool cạn dần.
              </p>
              <p className="muted">Không thể "cứ thế abort cho xong": nếu coordinator thực ra đã ghi COMMIT, dữ liệu ba DB sẽ lệch nhau vĩnh viễn.</p>
            </>
          ),
          log: log.warn('inventory-db: 47 queries waiting on lock (T1)'),
        },
        () => {
          s.clock = 300;
          s.msgs = [];
          s.other = { text: 'chờ khoá sku-42 … 5 phút!', tone: 'danger' };
          s.hl = all;
        },
      );
      r.step(
        {
          title: 'Thử nghĩ: nếu P1 mất kiên nhẫn và tự abort?',
          note: (
            <>
              <p>
                Giả sử P1 tự rollback để thả khoá sku-42. Có hai khả năng về điều coordinator đã làm trước khi chết:
              </p>
              <ul>
                <li>Chưa quyết gì → về sau sẽ ABORT, P1 đoán đúng.</li>
                <li>
                  Đã ghi COMMIT và gửi cho P2 (gói tin đang trên đường) → P2 trừ tiền, P1 không trừ kho. Khách mất tiền mà đơn không có hàng.
                </li>
              </ul>
              <p>
                P1 không phân biệt được hai trường hợp này. Đó là lý do 2PC chọn <b>chờ</b>: chậm nhưng không bao giờ sai. (Một số hệ thống cho
                phép quản trị viên "heuristic commit/abort" bằng tay, chấp nhận rủi ro lệch dữ liệu.)
              </p>
            </>
          ),
          code: 'participant:@yes',
          log: log.os('P1 tự abort? → có thể lệch với P2 → không được phép'),
        },
        () => {
          s.hl = [0];
        },
      );
    }
    r.step(
      {
        title: 'Coordinator khởi động lại, đọc log',
        note: (
          <p>
            Coordinator đọc log: có <code>BEGIN T1</code> nhưng <b>không có</b> bản ghi COMMIT. Vì quyết định chưa bao giờ được ghi, nó có thể
            chọn ABORT một cách an toàn (<b>presumed abort</b>) rồi gửi cho mọi participant.
          </p>
        ),
        code: 'coordinator:@commitpoint,@phase2',
        log: [log.os('coordinator: restart, log = [BEGIN T1]'), log.app('coordinator: T1 → ABORT')],
      },
      () => {
        s.clock = p2No ? 120 : 301;
        s.coord = { state: 'ABORT T1', tone: 'danger', down: false };
        s.clog.push('ABORT T1');
        toAll('ABORT', 'danger', 'abort-r');
        s.hl = [];
      },
    );
    r.step(
      {
        title: 'Mọi participant rollback, thả khoá',
        note: (
          <p>
            {p2No
              ? 'P1 và P3 đã tự abort từ trước, nên lệnh ABORT chỉ là xác nhận (thao tác idempotent). Coordinator ghi END.'
              : 'Ba participant rollback và thả khoá. Request mua sku-42 cuối cùng cũng chạy, sau 5 phút. Coordinator ghi END T1.'}
          </p>
        ),
        code: 'participant:@finish',
        log: log.ok('P1,P2,P3: ABORTED, locks released; coordinator: END T1'),
      },
      () => {
        for (const i of all) finish(i, 'ABORT');
        s.clog.push('END T1');
        s.coord.state = 'END T1';
        s.msgs = all.map((i) => ({ key: `ack-${i}`, from: i, to: -1, text: 'ACK', tone: 'ok' as Tone }));
        s.other = { text: 'có khoá, chạy tiếp ✓', tone: 'ok' };
        s.hl = all;
      },
    );
  } else {
    /* ---------- Coordinator quyết định ---------- */
    r.step(
      {
        title: `Coordinator ghi ${decision} T1 xuống log: điểm quyết định`,
        note: (
          <>
            <p>
              {p2No
                ? 'Có một phiếu NO, nên kết quả là ABORT.'
                : 'Cả ba phiếu đều YES, nên kết quả là COMMIT.'}{' '}
              Coordinator ghi quyết định vào log của nó và fsync. Đây là <b>commit point</b> của cả giao dịch phân tán: khoảnh khắc bản ghi này
              nằm trên đĩa, kết quả đã được định đoạt, dù chưa ai khác biết.
            </p>
          </>
        ),
        code: 'coordinator:@decide,@commitpoint',
        log: log.app(`coordinator: log ${decision} T1 (fsync)`),
      },
      () => {
        s.clock = 4;
        s.clog.push(`${decision} T1`);
        s.coord = { state: `${decision} T1`, tone: p2No ? 'danger' : 'ok', down: false };
        s.hl = [];
      },
    );

    if (crash === 'decision') {
      r.step(
        {
          title: `Pha 2: gửi ${decision} cho P1… rồi coordinator sập`,
          note: (
            <p>
              Coordinator kịp gửi {decision} cho P1 thì sập. P1 làm theo và thả khoá. Những participant còn lại không nhận được gì.
            </p>
          ),
          code: 'coordinator:@phase2',
          log: [log.net(`coordinator → P1: ${decision}`), log.warn('coordinator: crashed')],
        },
        () => {
          s.clock = 5;
          toAll(decision, p2No ? 'danger' : 'ok', 'dec', [0]);
          finish(0, decision);
          s.coord = { state: 'SẬP', tone: 'danger', down: true };
          if (!p2No) s.other = { text: 'có khoá, chạy tiếp ✓', tone: 'ok' };
          s.hl = [0];
        },
      );
      const stuck = all.filter((i) => s.ps[i].state === 'prepared');
      r.step(
        {
          title: `${stuck.map((i) => `P${i + 1}`).join(', ')} chờ, rồi hỏi P1`,
          note: (
            <>
              <p>
                Hết timeout, các participant còn PREPARED hỏi những participant khác. P1 trả lời: "T1 đã {decision}". Biết được quyết định thì
                làm theo ngay, không cần chờ coordinator.
              </p>
              <p>
                Lần này may: có người nhận được quyết định trước khi coordinator chết. Nếu coordinator sập trước khi gửi cho <i>bất kỳ ai</i> thì
                quay về tình huống blocked (chọn Inputs → crash "sau khi gửi PREPARE").
              </p>
            </>
          ),
          code: 'participant:@ask',
          log: [log.net('P3 → P1: T1 thế nào?'), log.ok(`P1: ${decision} → ${stuck.map((i) => `P${i + 1}`).join(', ')} làm theo`)],
        },
        () => {
          s.clock = 35;
          s.msgs = [
            { key: 'ask-2', from: 2, to: 0, text: 'T1?', tone: 'dns' },
            { key: 'ans-0', from: 0, to: 2, text: decision, tone: p2No ? 'danger' : 'ok' },
          ];
          for (const i of stuck) finish(i, decision);
          s.other = { text: 'có khoá, chạy tiếp ✓', tone: 'ok' };
          s.hl = stuck;
        },
      );
      r.step(
        {
          title: 'Coordinator khởi động lại, gửi lại quyết định',
          note: (
            <p>
              Coordinator đọc log: có <code>{decision} T1</code> mà chưa có END, nên nó gửi lại {decision} cho tất cả (thử lại mãi tới khi được
              ACK). Participant đã xong thì chỉ trả ACK: pha 2 phải <b>idempotent</b>. Có đủ ACK, coordinator ghi END T1 và quên giao dịch này.
            </p>
          ),
          code: 'coordinator:@phase2,@end',
          log: [log.os(`coordinator: restart, log = [BEGIN, ${decision}]`), log.ok('ACK ×3 → END T1')],
        },
        () => {
          s.clock = 120;
          s.coord = { state: 'END T1', tone: p2No ? 'danger' : 'ok', down: false };
          s.clog.push('END T1');
          s.msgs = all.map((i) => ({ key: `ack-${i}`, from: i, to: -1, text: 'ACK', tone: 'ok' as Tone }));
          s.hl = all;
        },
      );
    } else {
      r.step(
        {
          title: `Pha 2: gửi ${decision} cho mọi participant`,
          note: (
            <p>
              Coordinator gửi {decision} cho tất cả. Nếu ai đó không trả lời, nó thử lại mãi: kết quả đã chốt, chỉ còn việc thông báo.
              {p2No ? ' P2 đã tự huỷ từ trước, nhận ABORT thì chỉ việc trả ACK.' : ''}
            </p>
          ),
          code: 'coordinator:@phase2',
          log: log.net(`coordinator → P1,P2,P3: ${decision} T1`),
        },
        () => {
          s.clock = 5;
          toAll(decision, p2No ? 'danger' : 'ok', 'dec');
          s.hl = [];
        },
      );
      r.step(
        {
          title: p2No ? 'Mọi bên rollback, thả khoá' : 'Mọi bên commit, thả khoá',
          note: (
            <p>
              Mỗi participant {p2No ? 'rollback phần việc của mình' : 'ghi COMMIT vào WAL cục bộ'}, <b>thả khoá</b> và trả ACK. Request mua
              sku-42 đang chờ được chạy tiếp. Kể từ lúc nhận PREPARE, khoá bị giữ thêm khoảng 1,5 round-trip mạng + 3 lần fsync (PREPARED,
              quyết định của coordinator, COMMIT), so với 1 lần fsync của transaction thường.
            </p>
          ),
          code: 'participant:@finish',
          log: log.ok(`P1,P2,P3: ${p2No ? 'ABORTED' : 'COMMITTED'}, locks released`),
        },
        () => {
          s.clock = 6;
          for (const i of all) finish(i, decision);
          s.msgs = all.map((i) => ({ key: `ack-${i}`, from: i, to: -1, text: 'ACK', tone: 'ok' as Tone }));
          s.other = { text: 'có khoá, chạy tiếp ✓', tone: 'ok' };
          s.hl = all;
        },
      );
      r.step(
        {
          title: 'Coordinator ghi END T1',
          note: <p>Đủ ACK, coordinator ghi END để biết không cần thử lại nữa và có thể dọn log.</p>,
          code: 'coordinator:@end',
          log: log.ok('coordinator: END T1'),
        },
        () => {
          s.clock = 7;
          s.clog.push('END T1');
          s.coord.state = 'END T1';
          s.msgs = [];
          s.hl = [];
        },
      );
    }
  }

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            2PC đảm bảo <b>atomicity</b> qua nhiều database: mọi bên cùng commit hoặc cùng abort. Cái giá: hai vòng mạng, các lần fsync, khoá
            bị giữ suốt giao thức, và <b>blocking</b> khi coordinator chết sau khi mọi người đã PREPARED.
          </p>
          <p>
            Thử các tổ hợp trong Inputs: "P2 bỏ phiếu NO" + crash "sau PREPARE" (hỏi nhau là đủ), và "tất cả YES" + crash "sau PREPARE" (bị
            kẹt).
          </p>
        </>
      ),
      log: log.ok(`T1 kết thúc sau ${s.clock}s`),
    },
    () => {
      s.msgs = [];
      s.hl = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const PX = [30, 345, 660];
const PW = 270;
const PY = 330;
const COORD_PT: [number, number] = [480, 190];
const partTop = (i: number): [number, number] => [PX[i] + PW / 2, PY];

function msgPos(m: Msg): [number, number] {
  if (m.from >= 0 && m.to >= 0) {
    // participant ↔ participant: đi vòng phía trên các hộp
    const [x1] = partTop(m.from);
    const [x2] = partTop(m.to);
    return [(x1 + x2) / 2, m.from > m.to ? 290 : 316];
  }
  const a = m.from < 0 ? COORD_PT : partTop(m.from);
  const b = m.to < 0 ? COORD_PT : partTop(m.to);
  const f = 0.5;
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const c = s.coord;
  return (
    <Stage label="Two-phase commit với 3 participant">
      <Label x={20} y={30} size={16} weight={700}>
        T1: đặt đơn 1001 trên 3 database
      </Label>
      <Label x={940} y={30} size={14} tone="muted" anchor="end" mono>
        t = {s.clock}s
      </Label>

      {/* Log coordinator */}
      <Box x={20} y={50} w={280} h={140} title="Log coordinator (đĩa)" tone="muted">
        {s.clog.length === 0 && (
          <text x={12} y={56} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
            (trống)
          </text>
        )}
        {s.clog.map((l, i) => (
          <text key={i} x={12} y={56 + i * 22} className="mono" fontSize={13} fontWeight={i === s.clog.length - 1 ? 700 : 400}>
            {i + 1}. {l}
          </text>
        ))}
      </Box>

      {/* Coordinator */}
      <Box x={330} y={50} w={300} h={140} title="Coordinator" sub="transaction manager" tone={c.down ? 'danger' : 'dns'} active={!c.down && s.msgs.some((m) => m.from < 0)} dashed={c.down}>
        <Pill x={12} y={50} text={c.state} tone={c.tone} solid={c.tone !== 'muted'} />
        <text x={12} y={112} className="label" fontSize={13}>
          phiếu:{' '}
          {s.ps.map((p, i) => `P${i + 1} ${p.vote === 'YES' ? '✓' : p.vote === 'NO' ? '✗' : '·'}`).join('   ')}
        </text>
      </Box>

      {/* Request khác */}
      <Box x={660} y={50} w={280} h={140} title="Request khác" sub="UPDATE stock sku-42" tone={s.other?.tone ?? 'muted'} dashed={!s.other}>
        <text x={12} y={80} className="label" fontSize={14}>
          {s.other?.text ?? '(chưa có)'}
        </text>
        <text x={12} y={112} className="label" fontSize={12} style={{ fill: 'var(--muted)' }}>
          cùng dòng mà P1 đang khoá
        </text>
      </Box>

      {/* Dây */}
      {[0, 1, 2].map((i) => {
        const active = s.msgs.some((m) => (m.from === -1 && m.to === i) || (m.to === -1 && m.from === i));
        return <Wire key={i} from={COORD_PT} to={partTop(i)} tone="dns" active={active} dashed={!active} />;
      })}
      {s.msgs.some((m) => m.from >= 0 && m.to >= 0) && (
        <Wire from={partTop(2)} to={partTop(0)} tone="dns" bend={68} active dashed />
      )}

      {s.ps.map((p, i) => (
        <Box
          key={p.name}
          x={PX[i]}
          y={PY}
          w={PW}
          h={190}
          title={p.name}
          sub={p.db}
          tone={STATE_TONE[p.state] === 'muted' ? 'hw' : STATE_TONE[p.state]}
          active={s.hl.includes(i)}
        >
          <Pill x={12} y={50} text={STATE_LABEL[p.state]} tone={STATE_TONE[p.state]} solid={p.state !== 'idle'} />
          {p.vote && <Pill x={PW - 12 - 70} y={50} text={`vote ${p.vote}`} tone={p.vote === 'YES' ? 'ok' : 'danger'} />}
          <text x={12} y={106} className="mono" fontSize={12}>
            {p.work}
          </text>
          <text x={12} y={132} className="label" fontSize={14} style={{ fill: p.locked ? 'var(--c-danger)' : 'var(--muted)' }}>
            {p.locked ? `khoá: ${p.lock} (đang giữ)` : 'không giữ khoá'}
          </text>
          <text x={12} y={170} className="label" fontSize={12} style={{ fill: 'var(--muted)' }}>
            {p.state === 'blocked' ? 'không dám commit, không dám abort' : p.state === 'prepared' ? 'đã hứa, chờ quyết định' : ''}
          </text>
        </Box>
      ))}

      {s.msgs.map((m) => {
        const [x, y] = msgPos(m);
        return <Packet key={m.key} x={x} y={y} layers={[{ text: m.text, tone: m.tone }]} />;
      })}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần 2PC?</h2>
      <p>
        Transaction trong một database dựa vào WAL để đảm bảo all-or-nothing (bài <a href="#/lesson/wal-recovery">WAL & recovery</a>). Khi dữ
        liệu nằm ở nhiều database (nhiều shard, nhiều service, DB + message broker hỗ trợ XA), không còn một WAL chung. 2PC dựng một giao
        thức trên mạng để nhiều bên cùng commit hoặc cùng abort.
      </p>

      <h2>Cách hoạt động</h2>
      <ol>
        <li>
          <b>Pha 1 (prepare/vote)</b>: coordinator hỏi từng participant. Participant kiểm tra, ghi PREPARED xuống đĩa, giữ khoá, trả YES; hoặc
          trả NO và tự rollback.
        </li>
        <li>
          <b>Quyết định</b>: tất cả YES → COMMIT, có một NO (hoặc timeout) → ABORT. Coordinator ghi quyết định xuống log: đây là commit point.
        </li>
        <li>
          <b>Pha 2 (commit/abort)</b>: coordinator gửi quyết định, thử lại tới khi mọi bên ACK, rồi ghi END.
        </li>
      </ol>

      <h2>Ai biết gì, khi nào?</h2>
      <table>
        <thead>
          <tr>
            <th>Coordinator chết khi…</th>
            <th>Participant làm được gì</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Trước khi gửi PREPARE</td>
            <td>Chưa ai hứa gì: timeout rồi tự abort.</td>
          </tr>
          <tr>
            <td>Sau PREPARE, có participant bỏ phiếu NO</td>
            <td>Hỏi nhau, thấy có NO → abort an toàn.</td>
          </tr>
          <tr>
            <td>Sau PREPARE, tất cả YES, chưa ai nhận quyết định</td>
            <td>
              <b>Kẹt</b>. Giữ khoá chờ coordinator quay lại.
            </td>
          </tr>
          <tr>
            <td>Sau khi gửi quyết định cho ít nhất một bên</td>
            <td>Hỏi bên đó, làm theo.</td>
          </tr>
        </tbody>
      </table>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"Participant timeout thì cứ abort."</b> Chỉ được khi chưa bỏ phiếu YES. Sau YES, tự abort có thể làm DB lệch nhau.
        </li>
        <li>
          <b>"2PC là đồng thuận như Raft."</b> Không. Raft chỉ cần đa số và tiếp tục khi thiểu số chết; 2PC cần <i>mọi</i> participant đồng ý và
          kẹt khi coordinator chết. Hệ thống hiện đại chạy 2PC mà mỗi participant và coordinator là một nhóm đồng thuận (Paxos ở Spanner,{' '}
          <a href="#/lesson/raft">Raft</a> ở CockroachDB, TiDB, YugabyteDB), nên "coordinator chết hẳn" gần như không xảy ra: leader mới của
          nhóm đọc lại trạng thái giao dịch và đi tiếp.
        </li>
        <li>
          <b>"Microservice nên dùng 2PC."</b> Thường không: khoá giữ xuyên service làm giảm thông lượng và gắn chặt độ sẵn sàng của các service.
          Thay vào đó dùng saga + <a href="#/lesson/transactional-outbox">transactional outbox</a>, chấp nhận nhất quán sau cùng.
        </li>
        <li>
          <b>"Three-phase commit (3PC) sửa được blocking."</b> Chỉ trên giấy, với giả định mạng không bị chia cắt và timeout đáng tin. Thực tế
          gần như không ai dùng; cách chữa blocking thật là làm coordinator chịu lỗi bằng đồng thuận (xem trên).
        </li>
      </ul>

      <h2>Trả lời câu hỏi: 2PC bị kẹt khi nào?</h2>
      <p>
        Khi một participant <b>đã bỏ phiếu YES</b> (đang PREPARED) mà <b>không liên lạc được coordinator</b> và cũng <b>không participant nào
        khác biết quyết định</b> (không ai bỏ NO, không ai nhận COMMIT/ABORT). Nó không được tự commit, không được tự abort, nên giữ khoá cho
        tới khi coordinator quay lại hoặc con người can thiệp. Coordinator chết trước khi gửi PREPARE, hay sau khi đã báo quyết định cho ít
        nhất một bên, thì không kẹt.
      </p>

      <h2>Vì sao microservice hiếm khi dùng 2PC</h2>
      <ul>
        <li>
          <b>Mọi bên phải hỗ trợ prepare.</b> PostgreSQL, MySQL (XA), Oracle thì có; nhưng Redis, phần lớn message broker, và đặc biệt là API
          HTTP của service khác hoặc bên thứ ba (cổng thanh toán, email) thì không.
        </li>
        <li>
          <b>Độ sẵn sàng nhân với nhau.</b> Giao dịch chỉ thành công khi <i>mọi</i> participant và coordinator cùng sống: 3 service 99,9% →
          khoảng 99,7%.
        </li>
        <li>
          <b>Khoá giữ qua mạng.</b> p99 latency của service chậm nhất trở thành thời gian khoá của mọi bên; một service treo làm hàng đợi khoá ở
          DB của service khác dài ra.
        </li>
        <li>
          <b>Gắn chặt</b>: các team không còn deploy và scale độc lập được vì cùng dính vào một transaction manager.
        </li>
      </ul>
      <p>
        Thay thế phổ biến: <b>saga</b> (chuỗi transaction cục bộ + bước bù trừ), <b>outbox + consumer idempotent</b> để sự kiện không mất và không
        xử lý trùng, hoặc <b>TCC</b> (Try-Confirm-Cancel: tạm giữ chỗ có hạn, rồi xác nhận hay huỷ) khi cần giữ chỗ tài nguyên như ghế, tồn
        kho. 2PC vẫn sống tốt <i>bên trong</i> một hệ thống: database phân tán (Spanner, CockroachDB), Kafka transactions (ghi nhiều partition
        + offset cùng commit), JTA/XA trong ứng dụng Java nguyên khối dùng hai DB.
      </p>

      <h2>Quan sát trong thực tế</h2>
      <p>PostgreSQL hỗ trợ 2PC trực tiếp. Giao dịch đã PREPARE sống sót qua restart và vẫn giữ khoá:</p>
      <pre>
        <code>{`-- cần max_prepared_transactions > 0
BEGIN;
UPDATE stock SET qty = qty - 1 WHERE sku = 'sku-42';
PREPARE TRANSACTION 't1';

-- Xem các giao dịch đang "treo" ở trạng thái prepared
SELECT gid, prepared, owner FROM pg_prepared_xacts;

-- Coordinator (hoặc bạn, bằng tay) chốt kết quả
COMMIT PREPARED 't1';     -- hoặc ROLLBACK PREPARED 't1';`}</code>
      </pre>
      <p>
        Một dòng bị quên trong <code>pg_prepared_xacts</code> sẽ giữ khoá mãi mãi và giữ <code>xmin</code> lại nên VACUUM không dọn được dòng
        chết (lâu dài có thể dẫn tới transaction ID wraparound). Đó chính là trạng thái BLOCKED trong bài. Nên đặt cảnh báo khi có giao dịch
        prepared quá vài phút:
      </p>
      <pre>
        <code>{`SELECT gid, now() - prepared AS age FROM pg_prepared_xacts
WHERE prepared < now() - interval '5 minutes';`}</code>
      </pre>
      <p>MySQL/InnoDB dùng cú pháp XA tương tự:</p>
      <pre>
        <code>{`XA START 't1';
UPDATE stock SET qty = qty - 1 WHERE sku = 'sku-42';
XA END 't1';
XA PREPARE 't1';
XA RECOVER;            -- liệt kê giao dịch đang PREPARED
XA COMMIT 't1';        -- hoặc XA ROLLBACK 't1';`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'two-phase-commit',
  section: 'dist',
  order: 605,
  level: 'Senior',
  title: 'Two-phase commit',
  short: '2PC',
  summary: 'Coordinator hỏi mọi bên “sẵn sàng chưa?” rồi mới commit. Xem điều gì xảy ra khi coordinator chết.',
  code: [
    { name: 'coordinator', lang: 'go', source: '', variants: COORD, caption: 'Coordinator: hai pha' },
    { name: 'participant', lang: 'go', source: '', variants: PART, caption: 'Mỗi database tham gia' },
  ],
  inputs: [
    {
      key: 'votes',
      label: 'Phiếu bầu',
      type: 'select',
      options: [
        { value: 'yes', label: 'Cả ba bỏ phiếu YES' },
        { value: 'p2no', label: 'P2 bỏ phiếu NO (không đủ tiền)' },
      ],
    },
    {
      key: 'crash',
      label: 'Coordinator sập',
      type: 'select',
      options: [
        { value: 'none', label: 'Không sập' },
        { value: 'prepare', label: 'Sau khi nhận phiếu, trước khi quyết định' },
        { value: 'decision', label: 'Sau khi gửi quyết định cho P1' },
      ],
    },
  ],
  defaults: { votes: 'yes', crash: 'prepare' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'dns', label: 'Coordinator / tin nhắn giao thức' },
    { tone: 'app', label: 'Đang thực hiện' },
    { tone: 'kernel', label: 'PREPARED (đã hứa, giữ khoá)' },
    { tone: 'ok', label: 'YES · COMMITTED · ACK' },
    { tone: 'danger', label: 'NO · ABORT · BLOCKED · sập' },
  ],
};

export default lesson;
