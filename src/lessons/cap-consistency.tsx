import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Mode = 'CP' | 'AP';
type P = 'A' | 'B' | 'C' | 'alice' | 'bob';
type RepId = 'A' | 'B' | 'C';

interface Rep {
  x: number;
  t: number;
  note: string;
  tone: Tone;
}

interface Msg {
  key: string;
  from: P;
  to: P;
  text: string;
  tone: Tone;
  drop?: boolean;
}

interface Row {
  t: string;
  who: string;
  op: string;
  res: string;
  tone: Tone;
}

interface S {
  reps: Record<RepId, Rep>;
  part: boolean;
  slowC: boolean;
  msgs: Msg[];
  rows: Row[];
  hlRow: number;
  alice: { text: string; tone: Tone };
  bob: { text: string; tone: Tone };
  model: string | null;
}

const QUORUM: CodeFile['variants'] = {
  go: {
    file: 'quorum.go',
    source: `// quorum.go: coordinator của một kho key-value kiểu Dynamo / Cassandra
const N, W, R = 3, 2, 2 «config»
const Mode = "CP" // CP: thiếu quorum thì từ chối · AP: vẫn nhận «config»

func (c *Coord) Write(ctx context.Context, key, value string) (string, error) { «write»
	ver := Version{TS: c.hlc.Now(), Node: c.me} // version để so sánh «write»
	acks := c.sendToReplicas(ctx, key, value, ver, W) // gửi cả N, chờ W ack «send»
	if acks >= W { «ackOk»
		return "OK", nil
	}
	if Mode == "AP" { «hint»
		c.storeHint(key, value, ver) // ghi tạm, chuyển lại sau (hinted handoff) «hint»
		return "OK (sloppy)", nil
	}
	return "", fmt.Errorf("503: không đủ %d replica", W) // CP: từ chối «rejectW»
}

func (c *Coord) Read(ctx context.Context, key string) (string, error) { «read»
	replies := c.askReplicas(ctx, key, R) «ask»
	if len(replies) < R {
		if Mode == "AP" {
			return newest(replies).Value, nil // có thể là bản cũ «apRead»
		}
		return "", fmt.Errorf("503: không đủ %d replica", R) «rejectR»
	}
	best := newest(replies) // version lớn nhất thắng «best»
	go c.readRepair(olderThan(replies, best.Ver), best) «repair»
	return best.Value, nil «ret»
}

func (c *Coord) OnPartitionHealed() { «healed»
	c.antiEntropy() // so Merkle tree, chép bản mới hơn sang bản cũ «antiEntropy»
	// ghi cùng lúc ở hai phía: last-write-wins theo ts (mất 1 bản), hoặc giữ cả 2 (siblings) «lww»
}
`,
  },
  node: {
    file: 'quorum.ts',
    source: `// quorum.ts: coordinator của một kho key-value kiểu Dynamo / Cassandra
const N = 3, W = 2, R = 2; «config»
const MODE: "CP" | "AP" = "CP"; // CP: thiếu quorum thì từ chối · AP: vẫn nhận «config»

export async function write(key: string, value: string): Promise<string> { «write»
  const ver: Version = { ts: hlc.now(), node: ME };          // version để so sánh «write»
  const acks = await sendToReplicas(key, value, ver, { waitFor: W }); «send»
  if (acks >= W) return "OK"; «ackOk»
  if (MODE === "AP") { storeHint(key, value, ver); return "OK (sloppy)"; } «hint»
  throw new HttpError(503, "không đủ " + W + " replica");    // CP: từ chối «rejectW»
}

export async function read(key: string): Promise<string> { «read»
  const replies = await askReplicas(key, { waitFor: R }); «ask»
  if (replies.length < R) {
    if (MODE === "AP") return newest(replies).value;          // có thể là bản cũ «apRead»
    throw new HttpError(503, "không đủ " + R + " replica"); «rejectR»
  }
  const best = newest(replies);                               // version lớn nhất thắng «best»
  void readRepair(replies.filter((r) => r.ver < best.ver), best); «repair»
  return best.value; «ret»
}

export function onPartitionHealed(): void { «healed»
  antiEntropy(); // so Merkle tree, chép bản mới hơn sang bản cũ «antiEntropy»
  // ghi cùng lúc ở hai phía: last-write-wins theo ts (mất 1 bản), hoặc giữ cả 2 (siblings) «lww»
}
`,
  },
  java: {
    file: 'QuorumCoordinator.java',
    source: `// QuorumCoordinator.java: coordinator của một kho key-value kiểu Dynamo / Cassandra
@Service
class QuorumCoordinator {
  static final int N = 3, W = 2, R = 2; «config»
  static final Mode MODE = Mode.CP; // CP: thiếu quorum thì từ chối · AP: vẫn nhận «config»

  String write(String key, String value) { «write»
    var ver = new Version(hlc.now(), me); // version để so sánh «write»
    int acks = replicas.send(key, value, ver, W); // gửi cả N, chờ W ack «send»
    if (acks >= W) return "OK"; «ackOk»
    if (MODE == Mode.AP) { hints.store(key, value, ver); return "OK (sloppy)"; } «hint»
    throw new ResponseStatusException(SERVICE_UNAVAILABLE, "không đủ " + W + " replica"); «rejectW»
  }

  String read(String key) { «read»
    List<Reply> replies = replicas.ask(key, R); «ask»
    if (replies.size() < R) {
      if (MODE == Mode.AP) return newest(replies).value(); // có thể là bản cũ «apRead»
      throw new ResponseStatusException(SERVICE_UNAVAILABLE, "không đủ " + R + " replica"); «rejectR»
    }
    Reply best = newest(replies); // version lớn nhất thắng «best»
    readRepair(replies.stream().filter(r -> r.ver().before(best.ver())).toList(), best); «repair»
    return best.value(); «ret»
  }

  void onPartitionHealed() { «healed»
    antiEntropy(); // so Merkle tree, chép bản mới hơn sang bản cũ «antiEntropy»
    // ghi cùng lúc ở hai phía: last-write-wins theo ts (mất 1 bản), hoặc giữ cả 2 (siblings) «lww»
  }
}
`,
  },
  csharp: {
    file: 'QuorumCoordinator.cs',
    source: `// QuorumCoordinator.cs: coordinator của một kho key-value kiểu Dynamo / Cassandra
class QuorumCoordinator(IReplicaClient replicas, Hlc hlc, string me)
{
    const int N = 3, W = 2, R = 2; «config»
    static readonly Mode Mode = Mode.CP; // CP: thiếu quorum thì từ chối · AP: vẫn nhận «config»

    public async Task<string> WriteAsync(string key, string value) «write»
    {
        var ver = new Version(hlc.Now(), me); // version để so sánh «write»
        int acks = await replicas.SendAsync(key, value, ver, waitFor: W); «send»
        if (acks >= W) return "OK"; «ackOk»
        if (Mode == Mode.AP) { StoreHint(key, value, ver); return "OK (sloppy)"; } «hint»
        throw new QuorumException(503, $"không đủ {W} replica"); // CP: từ chối «rejectW»
    }

    public async Task<string> ReadAsync(string key) «read»
    {
        var replies = await replicas.AskAsync(key, waitFor: R); «ask»
        if (replies.Count < R)
        {
            if (Mode == Mode.AP) return Newest(replies).Value; // có thể là bản cũ «apRead»
            throw new QuorumException(503, $"không đủ {R} replica"); «rejectR»
        }
        var best = Newest(replies); // version lớn nhất thắng «best»
        _ = ReadRepairAsync(replies.Where(r => r.Ver < best.Ver), best); «repair»
        return best.Value; «ret»
    }

    public void OnPartitionHealed() «healed»
    {
        AntiEntropy(); // so Merkle tree, chép bản mới hơn sang bản cũ «antiEntropy»
        // ghi cùng lúc ở hai phía: last-write-wins theo ts (mất 1 bản), hoặc giữ cả 2 (siblings) «lww»
    }
}
`,
  },
  rust: {
    file: 'quorum.rs',
    source: `// quorum.rs: coordinator của một kho key-value kiểu Dynamo / Cassandra
const N: usize = 3; const W: usize = 2; const R: usize = 2; «config»
const MODE: Mode = Mode::Cp; // CP: thiếu quorum thì từ chối · AP: vẫn nhận «config»

impl Coordinator {
    async fn write(&self, key: &str, value: Bytes) -> Result<&'static str, Error> { «write»
        let ver = Version { ts: self.hlc.now(), node: self.me }; // version để so sánh «write»
        let acks = self.send_to_replicas(key, &value, ver, W).await; // gửi cả N, chờ W «send»
        if acks >= W { return Ok("OK"); } «ackOk»
        if MODE == Mode::Ap { self.store_hint(key, value, ver); return Ok("OK (sloppy)"); } «hint»
        Err(Error::Unavailable(format!("503: không đủ {W} replica"))) // CP: từ chối «rejectW»
    }

    async fn read(&self, key: &str) -> Result<Bytes, Error> { «read»
        let replies = self.ask_replicas(key, R).await; «ask»
        if replies.len() < R {
            if MODE == Mode::Ap { return Ok(newest(&replies).value.clone()); } // có thể là bản cũ «apRead»
            return Err(Error::Unavailable(format!("503: không đủ {R} replica"))); «rejectR»
        }
        let best = newest(&replies); // version lớn nhất thắng «best»
        self.read_repair(replies.iter().filter(|r| r.ver < best.ver), best); «repair»
        Ok(best.value.clone()) «ret»
    }

    fn on_partition_healed(&self) { «healed»
        self.anti_entropy(); // so Merkle tree, chép bản mới hơn sang bản cũ «antiEntropy»
        // ghi cùng lúc ở hai phía: last-write-wins theo ts (mất 1 bản), hoặc giữ cả 2 (siblings) «lww»
    }
}
`,
  },
};

const SESSION: CodeFile['variants'] = {
  go: {
    file: 'session.go',
    source: `// session.go: read-your-writes cho một user
type Session struct {
	LastWritten int64 // version lớn nhất user này đã ghi
}

func (s *Session) Save(ctx context.Context, v string) error { «save»
	res, err := db.Write(ctx, "x", v) «save»
	if err != nil {
		return err
	}
	s.LastWritten = res.Version // nhớ trong session / cookie / token «save»
	return nil
}

func (s *Session) Load(ctx context.Context) (string, error) { «load»
	// replica nào cũ hơn LastWritten thì phải chờ bắt kịp hoặc chuyển sang replica khác «load»
	return db.Read(ctx, "x", ReadOpts{MinVersion: s.LastWritten}) «load»
}
`,
  },
  node: {
    file: 'session.ts',
    source: `// session.ts: read-your-writes cho một user
let lastWritten = 0; // version lớn nhất user này đã ghi

export async function save(v: string): Promise<void> { «save»
  const res = await db.write("x", v); «save»
  lastWritten = res.version; // nhớ trong session / cookie / token «save»
}

export async function load(): Promise<string> { «load»
  // replica nào cũ hơn lastWritten thì phải chờ bắt kịp hoặc chuyển sang replica khác «load»
  return db.read("x", { minVersion: lastWritten }); «load»
}
`,
  },
  java: {
    file: 'ProfileSession.java',
    source: `// ProfileSession.java: read-your-writes cho một user
@Component
@SessionScope
class ProfileSession {
  private long lastWritten = 0; // version lớn nhất user này đã ghi

  void save(String v) { «save»
    WriteResult res = db.write("x", v); «save»
    lastWritten = res.version(); // nhớ trong session / cookie / token «save»
  }

  String load() { «load»
    // replica nào cũ hơn lastWritten thì phải chờ bắt kịp hoặc chuyển sang replica khác «load»
    return db.read("x", ReadOptions.minVersion(lastWritten)); «load»
  }
}
`,
  },
  csharp: {
    file: 'ProfileSession.cs',
    source: `// ProfileSession.cs: read-your-writes cho một user
class ProfileSession(IKvStore db)
{
    long lastWritten = 0; // version lớn nhất user này đã ghi

    public async Task SaveAsync(string v) «save»
    {
        var res = await db.WriteAsync("x", v); «save»
        lastWritten = res.Version; // nhớ trong session / cookie / token «save»
    }

    public Task<string> LoadAsync() «load»
    {
        // replica nào cũ hơn lastWritten thì phải chờ bắt kịp hoặc chuyển sang replica khác «load»
        return db.ReadAsync("x", new ReadOptions { MinVersion = lastWritten }); «load»
    }
}
`,
  },
  rust: {
    file: 'session.rs',
    source: `// session.rs: read-your-writes cho một user
struct Session {
    last_written: u64, // version lớn nhất user này đã ghi
}

impl Session {
    async fn save(&mut self, db: &Kv, v: &str) -> Result<(), Error> { «save»
        let res = db.write("x", v).await?; «save»
        self.last_written = res.version; // nhớ trong session / cookie / token «save»
        Ok(())
    }

    async fn load(&self, db: &Kv) -> Result<String, Error> { «load»
        // replica nào cũ hơn last_written thì phải chờ bắt kịp hoặc chuyển sang replica khác «load»
        db.read("x", ReadOpts { min_version: self.last_written }).await «load»
    }
}
`,
  },
};

const PT: Record<P, [number, number]> = {
  alice: [120, 100],
  bob: [460, 100],
  A: [120, 195],
  B: [120, 385],
  C: [460, 255],
};

const fmt = (r: Rep) => `x=${r.x} @t${r.t}`;

function build(inputs: Record<string, unknown>) {
  const mode: Mode = inputs.choice === 'AP' ? 'AP' : 'CP';
  const W = Math.max(1, Math.min(3, Number(inputs.w ?? 2)));
  const R = Math.max(1, Math.min(3, Number(inputs.r ?? 2)));
  const overlap = R + W > 3;

  const r = recorder<S>({
    reps: {
      A: { x: 0, t: 0, note: '', tone: 'muted' },
      B: { x: 0, t: 0, note: '', tone: 'muted' },
      C: { x: 0, t: 0, note: '', tone: 'muted' },
    },
    part: false,
    slowC: false,
    msgs: [],
    rows: [],
    hlRow: -1,
    alice: { text: 'chưa làm gì', tone: 'muted' },
    bob: { text: 'chưa làm gì', tone: 'muted' },
    model: null,
  });
  const s = r.state;
  const row = (t: number, who: string, op: string, res: string, tone: Tone) => {
    s.rows.push({ t: `t${t}`, who, op, res, tone });
    s.hlRow = s.rows.length - 1;
  };
  const set = (id: RepId, x: number, t: number, note = '', tone: Tone = 'app') => {
    s.reps[id] = { x, t, note, tone };
  };
  const calm = () => {
    for (const id of ['A', 'B', 'C'] as RepId[]) {
      s.reps[id].note = '';
      s.reps[id].tone = 'muted';
    }
  };
  let staleReads = 0;

  /* ---------- 1. Giới thiệu ---------- */
  r.step({
    title: `3 bản sao, N=3 · W=${W} · R=${R}`,
    note: (
      <>
        <p>
          Một kho key-value lưu khoá <code>x</code> trên <b>3 replica</b> A, B, C (N = 3), mỗi bản đặt ở một máy khác nhau. Alice làm việc
          với A, Bob ở khu vực gần C. Mỗi giá trị kèm một <b>version</b> (ở đây là thời điểm ghi <code>@t</code>) để biết bản nào mới hơn.
        </p>
        <p>
          <b>W</b> = số replica phải xác nhận thì lệnh ghi mới coi là thành công. <b>R</b> = số replica phải hỏi khi đọc. Với W={W}, R={R}: R + W
          = {R + W} {overlap ? '>' : '≤'} 3,{' '}
          {overlap
            ? 'nên nhóm đọc và nhóm ghi luôn chung ít nhất một replica: lần đọc nào cũng gặp bản mới nhất.'
            : 'nên nhóm đọc có thể không chạm replica nào đã nhận bản ghi mới: có thể đọc ra giá trị cũ.'}
        </p>
        <p>
          Khi mạng bị chia cắt, hệ thống chọn: <b>{mode}</b>.{' '}
          {mode === 'CP'
            ? 'Không đủ W hoặc R replica thì từ chối (giữ nhất quán, mất sẵn sàng).'
            : 'Vẫn nhận ghi và trả lời đọc bằng replica còn liên lạc được (giữ sẵn sàng, chấp nhận lệch).'}
        </p>
      </>
    ),
    code: 'quorum:@config',
    log: log.app(`N=3 W=${W} R=${R} mode=${mode}`),
  });

  /* ---------- 2. Ghi bình thường ---------- */
  r.step(
    {
      title: 'Alice ghi x=1: gửi tới cả 3 replica',
      note: (
        <p>
          Coordinator (A) gửi lệnh ghi tới <b>cả 3</b> replica, nhưng chỉ chờ <b>W = {W}</b> xác nhận rồi trả lời Alice. Mạng đang tốt nên cả 3
          đều lưu <code>x=1 @t1</code>. W không quyết định có bao nhiêu bản được ghi, nó quyết định phải chờ bao nhiêu bản trước khi báo "OK".
        </p>
      ),
      code: 'quorum:@write,@send,@ackOk',
      log: [log.net('A → A,B,C: put x=1 @t1'), log.ok(`3 ack (cần ${W}) → OK`)],
    },
    () => {
      set('A', 1, 1, '✓ ack', 'ok');
      set('B', 1, 1, '✓ ack', 'ok');
      set('C', 1, 1, '✓ ack', 'ok');
      s.msgs = [
        { key: 'w1-b', from: 'A', to: 'B', text: 'x=1', tone: 'app' },
        { key: 'w1-c', from: 'A', to: 'C', text: 'x=1', tone: 'app' },
      ];
      s.alice = { text: 'ghi x=1 → OK', tone: 'ok' };
      row(1, 'Alice', 'ghi x=1', 'OK', 'ok');
    },
  );

  r.step(
    {
      title: `Alice ghi x=2 trong lúc C chậm`,
      note:
        W <= 2 ? (
          <>
            <p>
              Đường tới C đang nghẽn. A và B lưu <code>x=2 @t2</code> và xác nhận ngay; {W} ack là đủ, Alice nhận OK sau ~5 ms. Gói tới C vẫn
              đang trên đường: <b>C còn giữ x=1</b>.
            </p>
            <p className="muted">Hệ thống đang ở trạng thái "đã xác nhận nhưng chưa đồng bộ hết". Đọc lúc này có ra x=2 không thì tuỳ R.</p>
          </>
        ) : (
          <>
            <p>
              Đường tới C nghẽn. A và B lưu ngay nhưng W = 3 nên coordinator phải <b>chờ C</b>. Alice nhận OK sau ~300 ms thay vì ~5 ms. Đổi
              lại, cả 3 bản đều có <code>x=2 @t2</code>.
            </p>
            <p className="muted">W = N mua nhất quán bằng độ trễ: replica chậm nhất quyết định tốc độ ghi, và chết 1 replica là không ghi được.</p>
          </>
        ),
      code: 'quorum:@send,@ackOk',
      log: W <= 2 ? [log.net('A,B: ack x=2'), log.warn('C: chậm, vẫn x=1'), log.ok(`${W} ack → OK (5ms)`)] : [log.warn('C chậm: chờ ack thứ 3'), log.ok('3 ack → OK (300ms)')],
    },
    () => {
      calm();
      s.slowC = true;
      set('A', 2, 2, '✓ ack', 'ok');
      set('B', 2, 2, '✓ ack', 'ok');
      if (W === 3) set('C', 2, 2, '✓ ack (chậm)', 'kernel');
      else s.reps.C = { ...s.reps.C, note: 'chưa nhận', tone: 'kernel' };
      s.msgs = [
        { key: 'w2-b', from: 'A', to: 'B', text: 'x=2', tone: 'app' },
        { key: 'w2-c', from: 'A', to: 'C', text: 'x=2 …', tone: 'kernel' },
      ];
      s.alice = { text: `ghi x=2 → OK (${W <= 2 ? '5ms' : '300ms'})`, tone: 'ok' };
      row(2, 'Alice', 'ghi x=2', W <= 2 ? 'OK, 5ms' : 'OK, 300ms', 'ok');
    },
  );

  /* ---------- 3. Đọc quorum ---------- */
  const order: RepId[] = ['C', 'B', 'A'].slice(0, R) as RepId[];
  const cStale = W <= 2;
  const readStale = cStale && R === 1;
  if (readStale) staleReads++;
  r.step(
    {
      title: `Bob đọc x qua C, hỏi R=${R} replica: ${readStale ? 'ra x=1 (cũ!)' : 'ra x=2'}`,
      note: (
        <>
          <p>
            Bob hỏi {order.join(', ')} (gần nhất trước). {cStale ? 'C trả x=1 @t1' : 'C trả x=2 @t2'}
            {R >= 2 ? ', B trả x=2 @t2' : ''}
            {R >= 3 ? ', A trả x=2 @t2' : ''}. Coordinator chọn bản có <b>version lớn nhất</b>.
          </p>
          {readStale ? (
            <p>
              Bob nhận <b>x=1</b> dù Alice đã được báo ghi x=2 thành công: một lần <b>đọc cũ</b> (stale read). Nguyên nhân: R + W = {R + W} ≤ 3,
              nhóm đọc {'{C}'} không giao với nhóm ghi {'{A, B}'}.
            </p>
          ) : (
            <p>
              Bob nhận <b>x=2</b>. {overlap ? `R + W = ${R + W} > 3: nhóm đọc chắc chắn chạm ít nhất một replica trong nhóm đã ghi.` : 'Lần này may: C đã có bản mới.'}
            </p>
          )}
        </>
      ),
      code: 'quorum:@read,@ask,@best,@ret',
      log: readStale ? log.warn('read x @C (R=1) → 1 · STALE') : log.ok(`read x (R=${R}) → 2`),
    },
    () => {
      calm();
      s.msgs = order.filter((id) => id !== 'C').map((id) => ({ key: `rd-${id}`, from: id as P, to: 'C' as P, text: `x=${s.reps[id].x}`, tone: 'net' as Tone }));
      s.msgs.push({ key: 'rd-bob', from: 'C', to: 'bob', text: readStale ? 'x=1' : 'x=2', tone: readStale ? 'danger' : 'ok' });
      for (const id of order) s.reps[id].note = 'được hỏi';
      for (const id of order) s.reps[id].tone = 'net';
      s.bob = { text: `đọc x → ${readStale ? '1 (cũ!)' : '2'}`, tone: readStale ? 'danger' : 'ok' };
      row(3, 'Bob', `đọc x (R=${R})`, readStale ? '1 · CŨ' : '2', readStale ? 'danger' : 'ok');
    },
  );

  r.step(
    {
      title: cStale && R >= 2 ? 'Read repair: C được cập nhật x=2' : 'Replication bắt kịp: C nhận x=2',
      note:
        cStale && R >= 2 ? (
          <p>
            Lúc đọc, coordinator thấy C trả bản cũ hơn B, nên gửi luôn <code>x=2 @t2</code> cho C. Đây là <b>read repair</b>: chính lần đọc
            giúp sửa replica bị lệch. Bản ghi bị nghẽn cũng đã tới nơi. Ba replica lại khớp nhau.
          </p>
        ) : (
          <p>
            {cStale
              ? 'Gói x=2 bị nghẽn cuối cùng cũng tới C. Không ai làm gì đặc biệt, các replica tự hội tụ: đó là nhất quán cuối cùng (eventual consistency). Câu hỏi chỉ là "bao lâu" và "trong lúc đó ai đọc phải bản cũ".'
              : 'C đã có x=2 từ trước (W=3 bắt buộc phải chờ C). Ba replica khớp nhau.'}
          </p>
        ),
      code: cStale && R >= 2 ? 'quorum:@repair' : 'quorum:@antiEntropy',
      log: log.ok('A,B,C: x=2 @t2'),
    },
    () => {
      calm();
      s.slowC = false;
      set('C', 2, 2, cStale ? (R >= 2 ? 'read repair' : 'bắt kịp') : '', cStale ? 'ok' : 'muted');
      s.msgs = cStale ? [{ key: 'rr', from: R >= 2 ? 'B' : 'A', to: 'C', text: 'x=2', tone: 'ok' }] : [];
    },
  );

  /* ---------- 4. Partition ---------- */
  r.step(
    {
      title: 'Mạng bị chia cắt: {A, B} | {C}',
      note: (
        <>
          <p>
            Đường truyền giữa hai datacenter đứt. A, B vẫn thấy nhau; C bị cô lập. Alice ở phía A, Bob ở phía C, cả hai <b>vẫn kết nối được</b>{' '}
            tới replica gần mình. Không replica nào hỏng: chỉ là chúng không nói chuyện được với nhau.
          </p>
          <p>
            Định lý <b>CAP</b>: khi có partition (P), một hệ phân tán chỉ có thể giữ một trong hai: <b>C</b>onsistency (mọi lần đọc thấy bản
            ghi mới nhất, hoặc báo lỗi) hoặc <b>A</b>vailability (mọi request tới replica còn sống đều được trả lời). Partition không phải lựa
            chọn, nó sẽ xảy ra; lựa chọn là phản ứng thế nào.
          </p>
        </>
      ),
      log: log.warn('network partition: {A,B} | {C}'),
    },
    () => {
      calm();
      s.part = true;
      s.msgs = [
        { key: 'p-ac', from: 'A', to: 'C', text: 'ping', tone: 'danger', drop: true },
        { key: 'p-bc', from: 'B', to: 'C', text: 'ping', tone: 'danger', drop: true },
      ];
    },
  );

  // Bob ghi x=3 ở phía thiểu số (1 replica)
  const bobOk = W <= 1 || mode === 'AP';
  const bobSloppy = bobOk && W > 1;
  r.step(
    {
      title: `Bob ghi x=3 qua C (chỉ liên lạc được 1 replica): ${bobOk ? (bobSloppy ? 'AP vẫn nhận' : 'OK vì W=1') : 'CP từ chối'}`,
      note: bobOk ? (
        <>
          <p>
            {bobSloppy ? (
              <>
                C chỉ thu được 1 ack, thiếu W = {W}. Ở chế độ <b>AP</b>, nó vẫn lưu <code>x=3 @t7</code> (ghi tạm, gọi là sloppy quorum /
                hinted handoff) và trả OK cho Bob. Hệ thống <b>sẵn sàng</b>, nhưng giờ phía C có dữ liệu mà phía A, B không biết.
              </>
            ) : (
              <>
                W = 1 nên chỉ cần 1 ack: C lưu <code>x=3 @t7</code> và trả OK. Chú ý: với W = 1, ngay cả khi bạn nghĩ mình chọn {mode}, hai phía của
                partition <b>đều</b> ghi được. W phải là đa số (W &gt; N/2) thì mới có tối đa một phía ghi được.
              </>
            )}
          </p>
        </>
      ) : (
        <>
          <p>
            C chỉ liên lạc được chính nó: 1 ack &lt; W = {W}. Ở chế độ <b>CP</b>, coordinator trả <code>503</code>. Bob không ghi được, nhưng
            không có dữ liệu nào bị lệch. Bob có thể thử lại sau hoặc ứng dụng báo "đang bảo trì".
          </p>
          <p className="muted">Đây là cái giá của C: phía thiểu số mất khả năng phục vụ ghi trong suốt thời gian partition.</p>
        </>
      ),
      code: bobOk
        ? bobSloppy
          ? 'quorum:@hint'
          : 'quorum:@ackOk'
        : 'quorum:@rejectW',
      log: bobOk ? log.warn(`C: x=3 @t7 ${bobSloppy ? '(sloppy, 1/' + W + ' ack)' : '(W=1)'}`) : log.warn(`C: 1/${W} ack → 503`),
    },
    () => {
      calm();
      if (bobOk) set('C', 3, 7, bobSloppy ? 'ghi tạm (hint)' : 'ghi', 'kernel');
      else s.reps.C = { ...s.reps.C, note: 'từ chối ghi', tone: 'danger' };
      s.msgs = [
        { key: 'b3', from: 'bob', to: 'C', text: 'put x=3', tone: 'app' },
        { key: 'b3-a', from: 'C', to: 'A', text: 'x=3', tone: 'danger', drop: true },
      ];
      s.bob = { text: bobOk ? 'ghi x=3 → OK' : 'ghi x=3 → 503', tone: bobOk ? 'kernel' : 'danger' };
      row(7, 'Bob', 'ghi x=3 @C', bobOk ? (bobSloppy ? 'OK (sloppy)' : 'OK') : '503', bobOk ? 'kernel' : 'danger');
    },
  );

  // Alice ghi x=4 ở phía đa số (2 replica)
  const aliceOk = W <= 2 || mode === 'AP';
  const aliceSloppy = aliceOk && W > 2;
  r.step(
    {
      title: `Alice ghi x=4 qua A (2 replica): ${aliceOk ? (aliceSloppy ? 'AP vẫn nhận' : 'OK') : 'CP từ chối'}`,
      note: aliceOk ? (
        <p>
          A và B lưu <code>x=4 @t8</code>.{' '}
          {aliceSloppy
            ? 'Thiếu W = 3 nhưng chế độ AP vẫn trả OK.'
            : `2 ack ≥ W = ${W}: phía đa số vẫn ghi bình thường.`}{' '}
          {bobOk
            ? 'Giờ hai phía có hai giá trị khác nhau cho cùng một khoá: x=3 ở C, x=4 ở A, B. Đây là xung đột (conflict) sẽ phải xử lý khi nối mạng.'
            : 'C không biết gì về bản ghi này cho tới khi mạng nối lại.'}
        </p>
      ) : (
        <p>
          W = 3 cần cả C, mà C ở bên kia partition. Chế độ CP từ chối luôn cả phía <b>đa số</b>. W = N nghĩa là chỉ một replica mất liên lạc là
          cả hệ thống không ghi được: nhất quán tối đa, sẵn sàng tối thiểu.
        </p>
      ),
      code: aliceOk ? (aliceSloppy ? 'quorum:@hint' : 'quorum:@ackOk') : 'quorum:@rejectW',
      log: aliceOk ? log.ok(`A,B: x=4 @t8 (2 ack, cần ${W})`) : log.warn('A: 2/3 ack → 503'),
    },
    () => {
      calm();
      if (aliceOk) {
        set('A', 4, 8, 'ghi', aliceSloppy ? 'kernel' : 'ok');
        set('B', 4, 8, 'ghi', aliceSloppy ? 'kernel' : 'ok');
      } else {
        s.reps.A = { ...s.reps.A, note: 'từ chối ghi', tone: 'danger' };
      }
      s.msgs = [
        { key: 'a4', from: 'alice', to: 'A', text: 'put x=4', tone: 'app' },
        { key: 'a4-b', from: 'A', to: 'B', text: 'x=4', tone: 'app' },
        { key: 'a4-c', from: 'A', to: 'C', text: 'x=4', tone: 'danger', drop: true },
      ];
      s.alice = { text: aliceOk ? 'ghi x=4 → OK' : 'ghi x=4 → 503', tone: aliceOk ? 'ok' : 'danger' };
      row(8, 'Alice', 'ghi x=4 @A', aliceOk ? (aliceSloppy ? 'OK (sloppy)' : 'OK') : '503', aliceOk ? 'ok' : 'danger');
    },
  );

  // Bob đọc ở phía thiểu số
  const bobReadOk = R <= 1 || mode === 'AP';
  const bobVal = s.reps.C.x;
  const latestCommitted = aliceOk ? 4 : bobOk ? 3 : 2;
  const bobReadStale = bobReadOk && bobVal !== latestCommitted;
  if (bobReadStale) staleReads++;
  r.step(
    {
      title: `Bob đọc x qua C: ${bobReadOk ? `x=${bobVal}${bobReadStale ? ' (không phải bản mới nhất)' : ''}` : '503'}`,
      note: bobReadOk ? (
        <p>
          {R <= 1 ? 'R = 1 nên C tự trả lời được.' : `Thiếu R = ${R}, nhưng AP trả luôn bản C đang có.`} Bob nhận <b>x={bobVal}</b>.{' '}
          {bobReadStale
            ? `Trong khi phía bên kia đã xác nhận x=${latestCommitted}. Hệ thống trả lời (sẵn sàng), nhưng câu trả lời không nhất quán với thế giới bên ngoài: Alice và Bob, gọi điện cho nhau, sẽ thấy hai con số khác nhau.`
            : 'Lần này nó trùng với bản mới nhất, nhưng hệ thống không có cách nào chắc chắn điều đó khi đang bị cô lập.'}
        </p>
      ) : (
        <p>
          Đọc cần R = {R} replica, C chỉ liên lạc được chính nó. CP trả <code>503</code> thay vì có nguy cơ trả bản cũ. Chú ý: <b>đọc</b> cũng
          bị ảnh hưởng, không chỉ ghi.
        </p>
      ),
      code: bobReadOk ? (R <= 1 ? 'quorum:@best,@repair,@ret' : 'quorum:@apRead') : 'quorum:@rejectR',
      log: bobReadOk ? (bobReadStale ? log.warn(`read @C → ${bobVal} · STALE`) : log.ok(`read @C → ${bobVal}`)) : log.warn(`read @C: 1/${R} → 503`),
    },
    () => {
      calm();
      s.reps.C = { ...s.reps.C, note: bobReadOk ? 'trả lời' : 'từ chối đọc', tone: bobReadOk ? (bobReadStale ? 'danger' : 'net') : 'danger' };
      s.msgs = [{ key: 'b-rd', from: 'C', to: 'bob', text: bobReadOk ? `x=${bobVal}` : '503', tone: bobReadOk && !bobReadStale ? 'net' : 'danger' }];
      s.bob = { text: bobReadOk ? `đọc x → ${bobVal}${bobReadStale ? ' (cũ)' : ''}` : 'đọc x → 503', tone: bobReadOk && !bobReadStale ? 'ok' : 'danger' };
      row(9, 'Bob', 'đọc x @C', bobReadOk ? `${bobVal}${bobReadStale ? ' · CŨ' : ''}` : '503', bobReadOk && !bobReadStale ? 'ok' : 'danger');
    },
  );

  const aliceReadOk = R <= 2 || mode === 'AP';
  const aliceVal = s.reps.A.x;
  r.step(
    {
      title: `Alice đọc x qua A: ${aliceReadOk ? `x=${aliceVal}` : '503'}`,
      note: aliceReadOk ? (
        <p>
          Phía đa số có 2 replica, {R <= 2 ? `đủ R = ${R}` : 'thiếu R = 3 nhưng AP vẫn trả lời'}. Alice nhận <b>x={aliceVal}</b>.{' '}
          {bobOk ? 'Cô không hề biết Bob đã ghi x=3 ở phía bên kia.' : ''}
        </p>
      ) : (
        <p>R = 3 cần cả C: ngay cả phía đa số cũng không đọc được. CP trả 503.</p>
      ),
      code: aliceReadOk ? 'quorum:@best,@repair,@ret' : 'quorum:@rejectR',
      log: aliceReadOk ? log.ok(`read @A → ${aliceVal}`) : log.warn('read @A: 2/3 → 503'),
    },
    () => {
      calm();
      s.msgs = [
        { key: 'a-rdb', from: 'B', to: 'A', text: `x=${s.reps.B.x}`, tone: 'net' },
        { key: 'a-rd', from: 'A', to: 'alice', text: aliceReadOk ? `x=${aliceVal}` : '503', tone: aliceReadOk ? 'net' : 'danger' },
      ];
      s.alice = { text: aliceReadOk ? `đọc x → ${aliceVal}` : 'đọc x → 503', tone: aliceReadOk ? 'ok' : 'danger' };
      row(10, 'Alice', 'đọc x @A', aliceReadOk ? `${aliceVal}` : '503', aliceReadOk ? 'ok' : 'danger');
    },
  );

  /* ---------- 5. Nối mạng, hoà giải ---------- */
  r.step(
    {
      title: 'Mạng nối lại',
      note: (
        <p>
          Đường truyền phục hồi. Các replica chạy <b>anti-entropy</b>: so sánh dữ liệu (thường bằng Merkle tree để không phải chép hết) và tìm ra
          các khoá đang lệch. Hiện tại: A = {fmt(s.reps.A)}, B = {fmt(s.reps.B)}, C = {fmt(s.reps.C)}.
        </p>
      ),
      code: 'quorum:@healed,@antiEntropy',
      log: log.ok('partition healed'),
    },
    () => {
      calm();
      s.part = false;
      s.msgs = [
        { key: 'ae-1', from: 'A', to: 'C', text: 'merkle', tone: 'dns' },
        { key: 'ae-2', from: 'C', to: 'B', text: 'merkle', tone: 'dns' },
      ];
    },
  );

  const conflict = bobOk && aliceOk;
  r.step(
    {
      title: conflict ? 'Xung đột: last-write-wins giữ x=4, mất x=3 của Bob' : aliceOk ? 'C bắt kịp: x=4' : 'Không có gì để hoà giải',
      note: conflict ? (
        <>
          <p>
            Cùng khoá, hai giá trị ghi song song ở hai phía. Chiến lược mặc định của nhiều hệ thống (Cassandra) là <b>last-write-wins</b>: so
            timestamp, @t8 &gt; @t7, nên x=4 thắng. Bản ghi x=3 của Bob <b>biến mất lặng lẽ</b>, dù Bob đã nhận OK.
          </p>
          <p>
            Các cách khác: giữ cả hai bản (siblings, như Riak / DynamoDB thời đầu) và để ứng dụng tự gộp, dùng vector clock để phát hiện ghi song
            song, hoặc dùng <b>CRDT</b> (bộ đếm, tập hợp) tự gộp được mà không mất dữ liệu. Đây là cái giá phải trả cho chữ A.
          </p>
        </>
      ) : aliceOk ? (
        <p>
          Chỉ phía đa số ghi được nên không có xung đột. C nhận <code>x=4 @t8</code> từ A. Ở chế độ CP với W là đa số, mọi bản ghi đã được xác
          nhận đều có mặt ở phía đa số, nên hoà giải chỉ là "bản cũ chép bản mới".
        </p>
      ) : (
        <p>Không lệnh ghi nào thành công trong lúc partition, nên không có gì phải hoà giải. Hệ thống nhất quán, nhưng đã từ chối mọi lệnh ghi.</p>
      ),
      code: 'quorum:@lww',
      log: conflict ? log.warn('LWW: x=4@t8 thắng, x=3@t7 bị loại') : log.ok('A,B,C đồng bộ'),
    },
    () => {
      calm();
      if (aliceOk) {
        set('C', 4, 8, conflict ? 'x=3 bị ghi đè' : 'bắt kịp', conflict ? 'danger' : 'ok');
        s.msgs = [{ key: 'heal', from: 'A', to: 'C', text: 'x=4 @t8', tone: conflict ? 'danger' : 'ok' }];
      } else s.msgs = [];
      if (conflict) row(11, 'hệ thống', 'hoà giải (LWW)', 'mất x=3', 'danger');
    },
  );

  /* ---------- 6. Mô hình nhất quán ---------- */
  r.step(
    {
      title: 'Strong consistency (linearizable)',
      note: (
        <>
          <p>
            <b>Strong / linearizable</b>: hệ thống cư xử như thể chỉ có <b>một bản</b> dữ liệu. Ghi đã được xác nhận thì mọi lần đọc sau đó (của
            bất kỳ ai) đều thấy nó. Trong lần chạy này có <b>{staleReads}</b> lần đọc cũ ở bảng bên phải
            {staleReads ? ', nên cấu hình này không cho strong consistency.' : '.'}
          </p>
          <p>
            R + W &gt; N chỉ bảo đảm tập đọc giao tập ghi trong mô hình replica cố định. W là đa số cũng chưa đủ để có linearizability:
            còn cần quy tắc cấp version, xử lý ghi dở và đọc phù hợp. Hệ thống như etcd/CockroachDB dùng <a href="#/lesson/raft">Raft</a>;
            Spanner dùng Paxos. Không có lần đọc cũ trong một kịch bản chưa chứng minh một cấu hình là CP.
          </p>
        </>
      ),
      log: log.app(`stale reads trong lần chạy: ${staleReads}`),
    },
    () => {
      calm();
      s.msgs = [];
      s.model = 'strong';
      s.hlRow = -1;
    },
  );
  r.step(
    {
      title: 'Eventual consistency',
      note: (
        <>
          <p>
            <b>Eventual</b>: nếu ngừng ghi, sớm hay muộn mọi replica sẽ giống nhau. Không hứa gì về lúc đang ghi: đọc có thể ra bản cũ, thậm
            chí lần đọc sau ra bản cũ hơn lần trước (nếu lần lượt rơi vào hai replica khác nhau).
          </p>
          <p>
            Rẻ và nhanh: W = R = 1, chịu partition tốt. Hợp với số lượt xem, like, feed, cache. Không hợp với số dư tài khoản hay tồn kho đang
            bán.
          </p>
        </>
      ),
    },
    (st) => {
      st.model = 'eventual';
    },
  );

  // Read-your-writes
  const wset: RepId[] = (['A', 'B', 'C'] as RepId[]).slice(0, W);
  const rset: RepId[] = (['C', 'B', 'A'] as RepId[]).slice(0, R);
  const sees = rset.some((id) => wset.includes(id));
  r.step(
    {
      title: `Read-your-writes: Alice ghi x=5 rồi đọc lại qua C`,
      note: (
        <>
          <p>
            Alice sửa avatar (x=5) qua A, {W} replica xác nhận ({wset.join(', ')}). Lần tải trang tiếp theo, load balancer đưa cô tới C, hỏi{' '}
            {rset.join(', ')}.{' '}
            {sees ? (
              <>
                Có replica chung nên cô thấy <b>x=5</b>. Quorum chồng nhau tự đảm bảo read-your-writes.
              </>
            ) : (
              <>
                Không replica nào trong đó có bản mới: cô thấy <b>x=4</b>, avatar cũ. Với user, trông như "lưu không được", và họ bấm lưu lại
                lần nữa.
              </>
            )}
          </p>
          <p className="muted">
            <b>Read-your-writes</b> chỉ hứa cho <i>chính người ghi</i>: tôi luôn thấy thay đổi của tôi. Người khác vẫn có thể thấy bản cũ một
            lúc. Rất hay gặp khi đọc từ read replica của Postgres/MySQL.
          </p>
        </>
      ),
      code: 'session:@save',
      log: sees ? log.ok('Alice read @C → 5 (thấy bản của mình)') : log.warn('Alice read @C → 4 · không thấy bản vừa ghi'),
    },
    (st) => {
      calm();
      st.model = 'ryw';
      for (const id of wset) set(id, 5, 12, 'ghi', 'ok');
      st.msgs = [
        { key: 'a5', from: 'alice', to: 'A', text: 'put x=5', tone: 'app' },
        { key: 'a5-r', from: 'C', to: 'alice', text: sees ? 'x=5' : 'x=4', tone: sees ? 'ok' : 'danger' },
      ];
      st.alice = { text: `ghi 5, đọc lại → ${sees ? '5' : '4 (!)'}`, tone: sees ? 'ok' : 'danger' };
      row(12, 'Alice', 'ghi x=5 @A', 'OK', 'ok');
      row(13, 'Alice', `đọc x @C (R=${R})`, sees ? '5' : '4 · CŨ', sees ? 'ok' : 'danger');
    },
  );
  r.step(
    {
      title: 'Giữ read-your-writes bằng version trong session',
      note: (
        <>
          <p>
            Client nhớ <code>lastWritten = t12</code> (trong session, cookie hoặc token). Khi đọc, nó gửi kèm <code>minVersion = t12</code>.
            Replica nào cũ hơn thì chờ bắt kịp hoặc chuyển request sang replica đủ mới. {sees ? 'Cấu hình hiện tại không cần tới, nhưng' : 'Lần này C thấy mình cũ hơn t12 nên hỏi A và trả x=5.'}{' '}
            {sees ? 'khi đọc từ một replica bất đồng bộ duy nhất (R=1) thì đây là cách phổ biến.' : ''}
          </p>
          <p>
            Cách khác: đọc từ primary trong vài giây sau khi user ghi (sticky), hoặc định tuyến user luôn về cùng một replica. MongoDB có{' '}
            <i>causal consistency session</i>, DynamoDB có tuỳ chọn <code>ConsistentRead</code>.
          </p>
        </>
      ),
      code: 'session:@load',
      log: log.ok('read(minVersion=t12) → 5'),
    },
    (st) => {
      calm();
      set('C', 5, 12, 'bắt kịp', 'ok');
      if (!wset.includes('B')) set('B', 5, 12, 'bắt kịp', 'ok');
      st.msgs = [
        { key: 'ryw-1', from: 'A', to: 'C', text: 'x=5 @t12', tone: 'ok' },
        { key: 'ryw-2', from: 'C', to: 'alice', text: 'x=5', tone: 'ok' },
      ];
      st.alice = { text: 'đọc x (minVersion t12) → 5', tone: 'ok' };
      row(14, 'Alice', 'đọc x, min t12', '5', 'ok');
    },
  );

  r.step(
    {
      title: 'Không có partition vẫn phải chọn: PACELC',
      note: (
        <>
          <p>
            CAP chỉ nói về lúc partition. <b>PACELC</b> bổ sung: nếu có <b>P</b>artition thì chọn <b>A</b> hoặc <b>C</b>; <b>E</b>lse (bình
            thường) chọn <b>L</b>atency hoặc <b>C</b>onsistency. Ở bước 3 bạn đã thấy: W = 3 nhất quán hơn nhưng mỗi lần ghi chờ replica chậm
            nhất.
          </p>
          <p>
            Cassandra cho chọn consistency level như <code>ONE</code>, <code>LOCAL_QUORUM</code> theo từng truy vấn; driver và ứng dụng quyết
            định mặc định. DynamoDB có API và cơ chế riêng: đọc strong có thể chọn trên bảng/LSI trong vùng, còn GSI chỉ đọc eventual.
            Không suy ra hành vi partition chỉ từ tên sản phẩm. Postgres một primary + replica async: đọc replica có thể cũ, còn primary
            mới sau failover có thể thiếu ghi đã xác nhận nếu không có cơ chế đồng bộ và fencing phù hợp.
          </p>
        </>
      ),
      log: log.app('PACELC: lúc bình thường cũng đánh đổi latency ↔ consistency'),
    },
    (st) => {
      st.model = null;
      st.msgs = [];
      calm();
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Với {mode}, W={W}, R={R}: {staleReads} lần đọc cũ, Bob {bobOk ? 'ghi được' : 'bị từ chối'} ở phía thiểu số
            {conflict ? ', và một bản ghi đã xác nhận bị mất khi hoà giải' : ''}. Quy tắc nhớ: <b>R + W &gt; N</b> tạo giao giữa tập đọc và tập
            ghi trên cùng N replica; <b>W &gt; N/2</b> ngăn hai phía rời nhau cùng đủ ack. Các điều kiện này chưa tự tạo linearizability.
          </p>
          <p>
            Thử đổi Inputs: AP với W=2 R=2 (sẵn sàng nhưng mất ghi khi hoà giải), CP với W=1 R=1 (tưởng CP nhưng không phải), CP với W=3 (không
            ghi được cả ở phía đa số).
          </p>
        </>
      ),
      log: log.ok('A,B,C: x=5 @t12'),
    },
    (st) => {
      set('A', 5, 12);
      set('B', 5, 12);
      set('C', 5, 12);
      calm();
      st.hlRow = -1;
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const REP_BOX: Record<RepId, [number, number]> = { A: [30, 150], B: [30, 340], C: [370, 210] };

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const mode = inputs.choice === 'AP' ? 'AP' : 'CP';
  const W = Number(inputs.w ?? 2);
  const R = Number(inputs.r ?? 2);
  const overlap = R + W > 3;
  const maxRows = s.model ? 7 : 10;
  const msgPos = (m: Msg): [number, number] => {
    const a = PT[m.from];
    const b = PT[m.to];
    const pair = [m.from, m.to].sort().join("-");
    if (pair === "A-alice") return [120, 126];
    if (pair === "C-bob") return [460, 156];
    const f = m.drop ? 0.4 : 0.55;
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  };
  const models: { key: string; name: string; desc: string }[] = [
    { key: 'strong', name: 'Strong', desc: 'đọc luôn thấy ghi mới nhất' },
    { key: 'ryw', name: 'Read-your-writes', desc: 'tôi thấy bản tôi ghi' },
    { key: 'eventual', name: 'Eventual', desc: 'rồi sẽ giống nhau' },
  ];
  return (
    <Stage label="CAP và quorum">
      <Box x={20} y={20} w={200} h={80} title="Alice" sub={s.alice.text} tone={s.alice.tone === 'muted' ? 'app' : s.alice.tone} />
      <Box x={360} y={20} w={200} h={80} title="Bob" sub={s.bob.text} tone={s.bob.tone === 'muted' ? 'app' : s.bob.tone} />

      <Wire from={PT.alice} to={PT.A} tone="app" />
      <Wire from={PT.bob} to={PT.C} tone="app" />
      <Wire from={PT.A} to={PT.B} tone="muted" dashed />
      <Wire from={PT.A} to={PT.C} tone={s.part ? 'danger' : 'muted'} dashed />
      <Wire from={PT.B} to={PT.C} tone={s.part ? 'danger' : 'muted'} dashed />
      {s.msgs.map((m) => (
        <Wire key={`w-${m.key}`} from={PT[m.from]} to={PT[m.to]} tone={m.drop ? 'danger' : m.tone} active={!m.drop} />
      ))}

      {(['A', 'B', 'C'] as RepId[]).map((id) => {
        const rp = s.reps[id];
        const [x, y] = REP_BOX[id];
        return (
          <Box key={id} x={x} y={y} w={180} h={92} title={`Replica ${id}`} tone={rp.tone === 'muted' ? 'net' : rp.tone} active={rp.tone !== 'muted'}>
            <Label x={12} y={56} size={16} mono weight={700}>
              {fmt(rp)}
            </Label>
            {rp.note && (
              <Label x={12} y={80} size={12} tone={rp.tone}>
                {rp.note}
              </Label>
            )}
          </Box>
        );
      })}
      {s.slowC && (
        <Label x={460} y={322} size={12} anchor="middle" tone="kernel">
          🐢 đường tới C đang nghẽn
        </Label>
      )}

      {s.part && (
        <g>
          <Wire from={[300, 112]} to={[300, 470]} tone="danger" dashed />
          <Label x={300} y={490} size={13} anchor="middle" tone="danger" weight={700}>
            ✂ partition
          </Label>
          <Label x={120} y={460} size={13} anchor="middle" tone="muted">
            phía đa số {'{A, B}'}
          </Label>
          <Label x={460} y={340} size={13} anchor="middle" tone="muted">
            phía thiểu số {'{C}'}
          </Label>
        </g>
      )}

      {s.msgs.map((m) => {
        const [x, y] = msgPos(m);
        return <Packet key={m.key} x={x} y={y} layers={[{ text: m.drop ? `✗ ${m.text}` : m.text, tone: m.drop ? 'danger' : m.tone }]} />;
      })}

      {/* Bảng quorum */}
      <Html x={590} y={14} w={350} h={150}>
        <div className={`minitable tone-${mode === 'CP' ? 'app' : 'kernel'}`} style={{ padding: '6px 10px', fontSize: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <b>N=3 · W={W} · R={R}</b>
            <span
              style={{
                fontFamily: 'var(--mono)',
                fontSize: 12,
                padding: '1px 8px',
                borderRadius: 99,
                background: `var(--c-${mode === 'CP' ? 'app' : 'kernel'})`,
                color: 'var(--bg)',
                fontWeight: 700,
              }}
            >
              chọn {mode}
            </span>
          </div>
          <div style={{ marginTop: 4, lineHeight: 1.5 }}>
            <div style={{ color: overlap ? 'var(--c-ok)' : 'var(--c-danger)' }}>
              R+W = {R + W} {overlap ? '> 3 ✓ đọc thấy bản mới nhất' : '≤ 3 ✗ có thể đọc cũ'}
            </div>
            <div style={{ color: W >= 2 ? 'var(--c-ok)' : 'var(--c-danger)' }}>
              W {W >= 2 ? '> N/2 ✓ tối đa 1 phía ghi được' : '≤ N/2 ✗ hai phía đều ghi được'}
            </div>
            <div style={{ color: 'var(--muted)', fontSize: 13 }}>
              thiếu quorum: {mode === 'CP' ? 'từ chối (503)' : 'vẫn nhận, hoà giải sau'}
            </div>
          </div>
        </div>
      </Html>

      {s.model ? (
        <Html x={590} y={174} w={350} h={70}>
          <div style={{ display: 'flex', gap: 6 }}>
            {models.map((m) => (
              <div
                key={m.key}
                className={`minitable tone-${m.key === s.model ? 'dns' : 'muted'}`}
                style={{ flex: 1, padding: '3px 6px', fontSize: 12, lineHeight: 1.3, opacity: m.key === s.model ? 1 : 0.55 }}
              >
                <b>{m.name}</b>
                <div style={{ fontSize: 11.5 }}>{m.desc}</div>
              </div>
            ))}
          </div>
        </Html>
      ) : null}

      <Html x={590} y={s.model ? 252 : 174} w={350} h={s.model ? 280 : 358}>
        <MiniTable
          title="Dòng thời gian client"
          head={['t', 'ai', 'thao tác', 'kết quả']}
          rows={s.rows.slice(-maxRows).map((x) => [
            x.t,
            x.who,
            x.op,
            <span key="r" style={{ color: `var(--c-${x.tone})`, fontWeight: 600 }}>
              {x.res}
            </span>,
          ])}
          highlight={[s.hlRow - Math.max(0, s.rows.length - maxRows)]}
          tone="dns"
          empty="(chưa có thao tác)"
        />
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao phải hiểu CAP?</h2>
      <p>
        Ngay khi dữ liệu nằm trên hơn một máy (replica, nhiều datacenter, cache), bạn phải trả lời: khi các máy không nói chuyện được với nhau,
        hệ thống làm gì? Từ chối request để không trả sai, hay trả lời bằng dữ liệu có thể đã cũ? Không có đáp án đúng cho mọi trường hợp: số
        dư ngân hàng và số lượt like cần hai lựa chọn khác nhau. Câu hỏi phỏng vấn "hệ thống của bạn chọn C hay A?" là để xem bạn có biết mình
        đang đánh đổi gì không.
      </p>

      <h2>CAP nói gì (và không nói gì)</h2>
      <ul>
        <li>
          <b>C</b> (consistency) trong CAP là <b>linearizability</b>: mọi thao tác như chạy trên một bản dữ liệu duy nhất. Không phải chữ C
          trong ACID.
        </li>
        <li>
          <b>A</b> (availability): mọi request tới một node còn sống đều nhận được câu trả lời không phải lỗi.
        </li>
        <li>
          <b>P</b>: mạng có thể mất gói, chia cắt tuỳ ý. Khi có partition, hệ thống sao chép dữ liệu không thể đồng thời giữ cả C và A theo
          định nghĩa CAP. Nói "CA" là đang giả định không có partition, không có nghĩa chỉ một máy mới có C và A trong điều kiện mạng tốt.
        </li>
        <li>CAP chỉ nói về lúc partition. Lúc bình thường, đánh đổi là latency với consistency (PACELC).</li>
      </ul>

      <h2>Quorum: N, W, R</h2>
      <table>
        <thead>
          <tr>
            <th>Cấu hình (N=3)</th>
            <th>Đọc thấy bản mới?</th>
            <th>Chịu được</th>
            <th>Ghi chú</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>W=1, R=1</td>
            <td>Không chắc</td>
            <td>2 node chết vẫn đọc/ghi</td>
            <td>nhanh nhất, eventual</td>
          </tr>
          <tr>
            <td>W=2, R=2</td>
            <td>Có (R+W=4)</td>
            <td>1 node chết</td>
            <td>QUORUM, cân bằng phổ biến</td>
          </tr>
          <tr>
            <td>W=3, R=1</td>
            <td>Có</td>
            <td>ghi: 0 node chết · đọc: 2</td>
            <td>đọc nhiều ghi ít</td>
          </tr>
          <tr>
            <td>W=1, R=3</td>
            <td>Có</td>
            <td>ghi: 2 · đọc: 0</td>
            <td>ghi nhiều đọc ít</td>
          </tr>
        </tbody>
      </table>

      <p className="muted">Bảng quorum giả định replica cố định, không sloppy quorum, ghi không chồng lấn và version tăng theo thứ tự ghi. Giao tập không bảo đảm chọn đúng lần ghi mới nhất nếu LWW dùng đồng hồ lệch.</p>

      <h2>Các mô hình nhất quán</h2>
      <ul>
        <li>
          <b>Linearizable (strong)</b>: mọi thao tác có một thứ tự toàn phần phù hợp với thứ tự thời gian thực. Đọc bắt đầu sau một ghi đã
          xong phải thấy ghi đó hoặc ghi mới hơn. Giao tập quorum đơn thuần chưa đủ.
        </li>
        <li>
          <b>Sequential</b>: mọi người quan sát cùng một thứ tự toàn phần, giữ thứ tự thao tác của từng tiến trình, nhưng không bắt buộc
          theo thời gian thực giữa các tiến trình.
        </li>
        <li>
          <b>Causal</b>: giữ thứ tự nhân quả (trả lời comment sau comment gốc); các thao tác đồng thời có thể được thấy theo thứ tự khác nhau.
        </li>
        <li>
          <b>Session guarantees</b>: read-your-writes, monotonic reads (không bao giờ đọc ra bản cũ hơn lần trước), monotonic writes.
        </li>
        <li>
          <b>Eventual</b>: ngừng ghi thì rồi sẽ giống nhau. Dùng cho đếm view, feed, cache, DNS.
        </li>
      </ul>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"Hệ thống của tôi luôn có cả C và A."</b> Phải nói rõ giả định lỗi mạng. Một cụm có thể giữ cả hai khi liên lạc tốt, nhưng khi
          partition thì phải quyết định chờ/từ chối hay tiếp tục với dữ liệu có thể lệch.
        </li>
        <li>
          <b>"MongoDB/Cassandra là AP/CP."</b> Phần lớn database cho chỉnh theo từng truy vấn: Cassandra <code>CONSISTENCY ONE</code> vs{' '}
          <code>QUORUM</code>, MongoDB <code>writeConcern</code>/<code>readConcern</code>.
        </li>
        <li>
          <b>"R+W&gt;N là linearizable."</b> Sai: đây chỉ là điều kiện giao tập. Còn phải xử lý version, ghi thất bại một phần, đọc đồng thời
          và read repair; sloppy quorum còn có thể phá chính điều kiện giao tập.
        </li>
        <li>
          <b>Last-write-wins an toàn.</b> Nó lặng lẽ vứt bản ghi "thua", và phụ thuộc đồng hồ các máy.
        </li>
      </ul>

      <h2>Tự thử</h2>
      <pre>
        <code>{`-- Cassandra: chỉnh mức nhất quán theo phiên cqlsh
CONSISTENCY QUORUM;
INSERT INTO kv (k, v) VALUES ('x', '4');
CONSISTENCY ONE;
SELECT v FROM kv WHERE k = 'x';

// MongoDB: ghi đa số, đọc dữ liệu đã được đa số xác nhận
db.kv.insertOne({ _id: "x", v: 4 }, { writeConcern: { w: "majority" } })
db.kv.find({ _id: "x" }).readConcern("majority")

# Postgres: trên primary, đo WAL chưa được replica phát lại (byte)
SELECT application_name, replay_lag,
       pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn) AS bytes_behind
FROM pg_stat_replication;
-- now() - pg_last_xact_replay_timestamp() là tuổi giao dịch replay cuối,
-- vẫn tăng khi primary không ghi, nên không dùng riêng làm replication lag.

# Giả lập partition giữa hai container
docker network disconnect mynet node-c`}</code>
      </pre>
      <p>
        Xem thêm: <a href="#/lesson/raft">Raft</a> (chọn CP bằng đồng thuận), <a href="#/lesson/replication">Replication</a> (độ trễ replica,
        read-your-writes), <a href="#/lesson/two-phase-commit">Two-phase commit</a>, <a href="#/lesson/consistent-hashing">Consistent hashing</a>{' '}
        (chọn N replica cho mỗi khoá), <a href="#/lesson/distributed-lock">Distributed lock</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'cap-consistency',
  section: 'dist',
  order: 607,
  level: 'Senior',
  title: 'CAP & các mô hình nhất quán',
  short: 'CAP & consistency',
  summary: 'Khi mạng bị chia cắt phải chọn giữa nhất quán và sẵn sàng. Strong, eventual, read-your-writes và quorum.',
  code: [
    { name: 'quorum', lang: 'go', source: '', variants: QUORUM, caption: 'Coordinator đọc/ghi theo quorum, chế độ CP hoặc AP' },
    { name: 'session', lang: 'go', source: '', variants: SESSION, caption: 'Read-your-writes bằng version trong session' },
  ],
  inputs: [
    {
      key: 'choice',
      label: 'Khi partition, chọn',
      type: 'select',
      options: [
        { value: 'CP', label: 'CP: từ chối nếu thiếu quorum' },
        { value: 'AP', label: 'AP: vẫn nhận, hoà giải sau' },
      ],
    },
    { key: 'w', label: 'W (số replica xác nhận ghi)', type: 'range', min: 1, max: 3, step: 1 },
    { key: 'r', label: 'R (số replica hỏi khi đọc)', type: 'range', min: 1, max: 3, step: 1 },
  ],
  defaults: { choice: 'CP', w: 2, r: 2 },
  build,
  View,
  Explain,
  legend: [
    { tone: 'net', label: 'Replica · đọc' },
    { tone: 'app', label: 'Client · lệnh ghi' },
    { tone: 'ok', label: 'Xác nhận · bản mới nhất' },
    { tone: 'kernel', label: 'Chậm · ghi tạm (AP)' },
    { tone: 'danger', label: 'Partition · từ chối · đọc cũ' },
    { tone: 'dns', label: 'Mô hình nhất quán · anti-entropy' },
  ],
};

export default lesson;
