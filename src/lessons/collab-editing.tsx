import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Slots, Stage, Wire } from '../viz/primitives';

/* ================= Mô hình: thao tác, OT, CRDT ================= */

type Site = 'A' | 'B';
type Algo = 'raw' | 'lww' | 'ot' | 'crdt';
type Scen = 'concurrent' | 'same' | 'offline';

/** Thao tác trên chuỗi theo chỉ số: chèn 1 ký tự, xoá 1 ký tự, hoặc no-op (sau transform). */
interface Op {
  k: 'i' | 'd' | 'n';
  pos: number;
  ch?: string;
  site: Site;
}

const BASE = 'HELLO WORLD';

function applyOp(t: string, o: Op): string {
  if (o.k === 'i') {
    const p = Math.min(o.pos, t.length);
    return t.slice(0, p) + (o.ch ?? '') + t.slice(p);
  }
  if (o.k === 'd') return o.pos < t.length ? t.slice(0, o.pos) + t.slice(o.pos + 1) : t;
  return t;
}
const applyAll = (t: string, ops: Op[]) => ops.reduce(applyOp, t);

/** OT: biến đổi a (đến sau) theo b (đã áp trước). Giống hệt hàm Transform trong file merge. */
function xf(a: Op, b: Op): Op {
  if (a.k === 'n' || b.k === 'n') return { ...a };
  const r = { ...a };
  if (a.k === 'i' && b.k === 'i') {
    if (b.pos < a.pos || (b.pos === a.pos && b.site < a.site)) r.pos++;
  } else if (a.k === 'i' && b.k === 'd') {
    if (b.pos < a.pos) r.pos--;
  } else if (a.k === 'd' && b.k === 'i') {
    if (b.pos <= a.pos) r.pos++;
  } else if (a.k === 'd' && b.k === 'd') {
    if (b.pos < a.pos) r.pos--;
    else if (b.pos === a.pos) r.k = 'n';
  }
  return r;
}
/** Biến đổi hai dãy thao tác đồng thời: trả về [A', B'] với A' áp sau B, B' áp sau A. */
function xfSeq(A: Op[], B: Op[]): [Op[], Op[]] {
  const outA: Op[] = [];
  let bs = B.map((b) => ({ ...b }));
  for (const a0 of A) {
    let a = { ...a0 };
    const nb: Op[] = [];
    for (const b of bs) {
      const a2 = xf(a, b);
      nb.push(xf(b, a));
      a = a2;
    }
    bs = nb;
    outA.push(a);
  }
  return [outA, bs];
}
const opStr = (o: Op) => (o.k === 'i' ? `ins(${o.pos},'${o.ch}')` : o.k === 'd' ? `del(${o.pos})` : 'noop');
const opShort = (o: Op) => (o.k === 'i' ? `ins ${o.pos} ${o.ch === ' ' ? '␣' : o.ch}` : o.k === 'd' ? `del ${o.pos}` : 'noop');

/** CRDT kiểu RGA: mỗi ký tự có id (đồng hồ Lamport, site), chèn "sau id", xoá để lại tombstone. */
interface It {
  id: string;
  ctr: number;
  site: string;
  ch: string;
  del: boolean;
}
type COp = { t: 'ins'; origin: string; it: It } | { t: 'del'; id: string };
const after = (x: It, y: It) => x.ctr > y.ctr || (x.ctr === y.ctr && x.site < y.site);
function integrate(list: It[], op: COp): It[] {
  const out = list.map((x) => ({ ...x }));
  if (op.t === 'del') {
    const t = out.find((x) => x.id === op.id);
    if (t) t.del = true;
    return out;
  }
  if (out.some((x) => x.id === op.it.id)) return out; // idempotent: nhận lại không sao
  let i = out.findIndex((x) => x.id === op.origin) + 1;
  while (i < out.length && after(out[i], op.it)) i++;
  out.splice(i, 0, { ...op.it });
  return out;
}
const visible = (l: It[]) => l.filter((x) => !x.del).map((x) => x.ch).join('');
const seedItems = (): It[] => BASE.split('').map((ch, i) => ({ id: `S${i + 1}`, ctr: i + 1, site: 'S', ch, del: false }));
const mk = (site: string, ctr: number, ch: string): It => ({ id: `${site}${ctr}`, ctr, site, ch, del: false });

/** Kịch bản: thao tác theo chỉ số + thao tác CRDT tương ứng. */
function scenario(sc: Scen) {
  const A: Op[] = [{ k: 'i', pos: 5, ch: '!', site: 'A' }];
  const cA: COp[] = [{ t: 'ins', origin: 'S5', it: mk('A', 12, '!') }];
  if (sc === 'concurrent')
    return { A, cA, B: [{ k: 'd', pos: 0, site: 'B' }] as Op[], cB: [{ t: 'del', id: 'S1' }] as COp[], bDesc: "xoá chữ H ở vị trí 0" };
  if (sc === 'same')
    return {
      A,
      cA,
      B: [{ k: 'i', pos: 5, ch: ',', site: 'B' }] as Op[],
      cB: [{ t: 'ins', origin: 'S5', it: mk('B', 12, ',') }] as COp[],
      bDesc: "chèn ',' cũng ở vị trí 5",
    };
  const B: Op[] = [];
  const cB: COp[] = [];
  for (let i = 0; i < 5; i++) B.push({ k: 'd', pos: 6, site: 'B' });
  for (let i = 7; i <= 11; i++) cB.push({ t: 'del', id: `S${i}` });
  let origin = 'S6';
  'THERE'.split('').forEach((ch, i) => {
    B.push({ k: 'i', pos: 6 + i, ch, site: 'B' });
    const it = mk('B', 12 + i, ch);
    cB.push({ t: 'ins', origin, it });
    origin = it.id;
  });
  return { A, cA, B, cB, bDesc: 'xoá WORLD, gõ THERE (10 thao tác)' };
}

/* ================= State ================= */

type At = 'a-s' | 's-a' | 'b-s' | 's-b';
interface Cl {
  text: string;
  rev: number;
  pending: string[];
  status: string;
  tone: Tone;
  online: boolean;
  hash: string;
  verdict: string;
  vTone: Tone;
  cursor: number;
}
interface Line {
  text: string;
  tone?: Tone;
}
interface Panel {
  title: string;
  tone: Tone;
  lines: Line[];
  items?: { id: string; ch: string; del: boolean; hot: boolean }[];
  table?: { title: string; head: string[]; rows: string[][]; hl: number[] };
  infra?: boolean;
}
interface S {
  alice: Cl;
  bob: Cl;
  srv: { rev: number; text: string; log: string[]; mode: string; owner: string };
  db: { ops: number; snap: string };
  pkts: { key: string; at: At; text: string; tone: Tone }[];
  hl: string[];
  panel: Panel;
  cursors: boolean;
}

/* ================= Code ================= */

const SERVER: CodeFile['variants'] = {
  go: {
    file: 'hub.go',
    source: `// hub.go: mỗi tài liệu có MỘT sequencer, trên đúng một instance (gorilla/websocket + pgx)
func (h *Hub) Join(w http.ResponseWriter, r *http.Request) {
	docID, user := r.PathValue("id"), auth(r) «join»
	if !h.acl.CanEdit(r.Context(), user, docID) { http.Error(w, "forbidden", 403); return } «auth»
	conn, err := upgrader.Upgrade(w, r, nil) «join»
	if err != nil { return }
	doc := h.open(docID) // snapshot mới nhất + op sau snapshot, nạp từ DB «load»
	doc.Send(conn, Hello{Rev: doc.Rev, Text: doc.Text}) «load»
	for {
		var m Msg
		if err := conn.ReadJSON(&m); err != nil { doc.Leave(conn); return } «recv»
		if m.Type == "cursor" { doc.Broadcast(m, conn); continue } // presence: không lưu «presence»
		if len(doc.Text) > 1<<20 || doc.Seen(m.Client, m.Seq) { continue } // giới hạn + chống gửi lặp «limit,dedup»
		doc.mu.Lock()
		op := m.Op
		for _, past := range doc.Log[m.Rev:] { op = Transform(op, past) } // đuổi kịp rev server «xform»
		doc.Text, doc.Rev = op.Apply(doc.Text), doc.Rev+1 «apply»
		doc.Log = append(doc.Log, op) «apply»
		h.db.Exec(ctx, "INSERT INTO doc_ops(doc_id, rev, client, seq, op) VALUES ($1,$2,$3,$4,$5)", «persist»
			docID, doc.Rev, m.Client, m.Seq, op) «persist»
		if doc.Rev%500 == 0 { h.saveSnapshot(docID, doc.Rev, doc.Text) } «snap»
		doc.Send(conn, Ack{Rev: doc.Rev, Seq: m.Seq}) «ack»
		doc.Broadcast(Remote{Rev: doc.Rev, Op: op}, conn) // vẫn trong lock: giữ đúng thứ tự rev «bcast»
		doc.mu.Unlock()
	}
}
`,
  },
  node: {
    file: 'server.ts',
    source: `// server.ts: mỗi tài liệu có MỘT sequencer, trên đúng một instance (ws + pg)
wss.on("connection", async (ws, req) => {
  const docId = docIdFrom(req.url!), user = await auth(req); «join»
  if (!(await acl.canEdit(user, docId))) return ws.close(4403, "forbidden"); «auth»
  const doc = await docs.open(docId); // snapshot mới nhất + op sau snapshot «load»
  doc.join(ws, { type: "hello", rev: doc.rev, text: doc.text }); «load»
  ws.on("message", (raw) => doc.serial(async () => { // xử lý tuần tự từng tài liệu «recv»
    const m = JSON.parse(raw.toString());
    if (m.type === "cursor") return doc.broadcast(m, ws); // presence: không lưu «presence»
    if (doc.text.length > 1_000_000 || doc.seen(m.client, m.seq)) return; // giới hạn + chống gửi lặp «limit,dedup»
    let op = m.op;
    for (const past of doc.log.slice(m.rev)) op = transform(op, past); // đuổi kịp rev server «xform»
    doc.text = apply(doc.text, op); doc.rev += 1; doc.log.push(op); «apply»
    await pool.query( «persist»
      "INSERT INTO doc_ops(doc_id, rev, client, seq, op) VALUES ($1,$2,$3,$4,$5)", «persist»
      [docId, doc.rev, m.client, m.seq, op]); «persist»
    if (doc.rev % 500 === 0) await saveSnapshot(docId, doc.rev, doc.text); «snap»
    ws.send(JSON.stringify({ type: "ack", rev: doc.rev, seq: m.seq })); «ack»
    doc.broadcast({ type: "op", rev: doc.rev, op }, ws); «bcast»
  }));
  ws.on("close", () => doc.leave(ws));
});
`,
  },
  java: {
    file: 'DocSocketHandler.java',
    source: `// DocSocketHandler.java: MỘT sequencer cho mỗi tài liệu (Spring WebSocket + JdbcTemplate)
@Component
class DocSocketHandler extends TextWebSocketHandler {
  @Override public void afterConnectionEstablished(WebSocketSession ws) throws Exception {
    String docId = docIdOf(ws); Principal user = ws.getPrincipal(); «join»
    if (!acl.canEdit(user, docId)) { ws.close(new CloseStatus(4403, "forbidden")); return; } «auth»
    Doc doc = docs.open(docId); // snapshot mới nhất + op sau snapshot «load»
    doc.join(ws, new Hello(doc.rev, doc.text)); «load»
  }
  @Override protected void handleTextMessage(WebSocketSession ws, TextMessage msg) throws Exception { «recv»
    Msg m = mapper.readValue(msg.getPayload(), Msg.class);
    Doc doc = docs.get(docIdOf(ws));
    if (m.type().equals("cursor")) { doc.broadcast(msg, ws); return; } // presence: không lưu «presence»
    synchronized (doc) {
      if (doc.text.length() > 1_000_000 || doc.seen(m.client(), m.seq())) return; «limit,dedup»
      Op op = m.op();
      for (Op past : doc.log.subList(m.rev(), doc.rev)) op = Ot.transform(op, past); «xform»
      doc.text = op.apply(doc.text); doc.rev++; doc.log.add(op); «apply»
      jdbc.update("INSERT INTO doc_ops(doc_id, rev, client, seq, op) VALUES (?,?,?,?,?::jsonb)", «persist»
          doc.id, doc.rev, m.client(), m.seq(), json(op)); «persist»
      if (doc.rev % 500 == 0) snapshots.save(doc.id, doc.rev, doc.text); «snap»
      doc.send(ws, new Ack(doc.rev, m.seq())); «ack»
      doc.broadcast(json(new Remote(doc.rev, op)), ws); «bcast»
    }
  }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: MỘT sequencer cho mỗi tài liệu (ASP.NET Core WebSockets + Dapper/Npgsql)
app.Map("/docs/{id}/ws", async (string id, HttpContext ctx, DocRegistry docs, Acl acl, NpgsqlDataSource db) =>
{
    var user = ctx.User; «join»
    if (!await acl.CanEdit(user, id)) { ctx.Response.StatusCode = 403; return; } «auth»
    using var ws = await ctx.WebSockets.AcceptWebSocketAsync(); «join»
    var doc = await docs.Open(id); // snapshot mới nhất + op sau snapshot «load»
    await doc.Join(ws, new Hello(doc.Rev, doc.Text)); «load»
    await foreach (var m in ws.ReadJsonAsync<Msg>(ctx.RequestAborted)) «recv»
    {
        if (m.Type == "cursor") { await doc.Broadcast(m, ws); continue; } // presence: không lưu «presence»
        await doc.Gate.WaitAsync(); // SemaphoreSlim(1): xử lý tuần tự từng tài liệu
        try
        {
            if (doc.Text.Length > 1_000_000 || doc.Seen(m.Client, m.Seq)) continue; «limit,dedup»
            var op = m.Op;
            foreach (var past in doc.Log.Skip(m.Rev)) op = Ot.Transform(op, past); «xform»
            doc.Text = op.Apply(doc.Text); doc.Rev++; doc.Log.Add(op); «apply»
            await using var conn = await db.OpenConnectionAsync(); «persist»
            await conn.ExecuteAsync("INSERT INTO doc_ops(doc_id, rev, client, seq, op) VALUES (@id,@rev,@c,@s,@op::jsonb)", «persist»
                new { id, rev = doc.Rev, c = m.Client, s = m.Seq, op = Json(op) }); «persist»
            if (doc.Rev % 500 == 0) await snapshots.Save(id, doc.Rev, doc.Text); «snap»
            await doc.Send(ws, new Ack(doc.Rev, m.Seq)); «ack»
            await doc.Broadcast(new Remote(doc.Rev, op), ws); «bcast»
        }
        finally { doc.Gate.Release(); }
    }
});
`,
  },
  rust: {
    file: 'ws.rs',
    source: `// ws.rs: MỘT sequencer cho mỗi tài liệu (axum WebSocket + sqlx)
async fn join(ws: WebSocketUpgrade, Path(id): Path<String>, user: User, State(app): State<App>) -> Response { «join»
    if !app.acl.can_edit(&user, &id).await { return StatusCode::FORBIDDEN.into_response(); } «auth»
    ws.on_upgrade(move |socket| session(socket, id, app)) «join»
}
async fn session(socket: WebSocket, id: String, app: App) {
    let doc = app.docs.open(&id).await; // snapshot mới nhất + op sau snapshot «load»
    let (tx, mut rx) = doc.join(socket).await; // gửi Hello { rev, text } «load»
    while let Some(m) = rx.next_msg().await { «recv»
        if m.kind == "cursor" { doc.broadcast(&m, &tx); continue; } // presence: không lưu «presence»
        let mut d = doc.state.lock().await; // Mutex: xử lý tuần tự từng tài liệu
        if d.text.len() > 1_000_000 || d.seen(&m.client, m.seq) { continue; } «limit,dedup»
        let mut op = m.op;
        for past in &d.log[m.rev..] { op = transform(op, past); } «xform»
        d.text = op.apply(&d.text); d.rev += 1; d.log.push(op.clone()); «apply»
        sqlx::query("INSERT INTO doc_ops(doc_id, rev, client, seq, op) VALUES ($1,$2,$3,$4,$5)") «persist»
            .bind(&id).bind(d.rev).bind(&m.client).bind(m.seq).bind(Json(&op)) «persist»
            .execute(&app.db).await.ok(); «persist»
        if d.rev % 500 == 0 { app.save_snapshot(&id, d.rev, &d.text).await; } «snap»
        tx.send(Ack { rev: d.rev, seq: m.seq }); «ack»
        doc.broadcast(&Remote { rev: d.rev, op }, &tx); «bcast»
    }
}
`,
  },
};

const MERGE: CodeFile['variants'] = {
  go: {
    file: 'merge.go',
    source: `// merge.go: hai cách hợp nhất thao tác đồng thời trên một chuỗi
type Op struct { Kind byte; Pos int; Ch rune; Site string } // 'i' chèn, 'd' xoá, 'n' no-op

// OT: biến đổi a (đến sau) theo b (đã áp trước) để giữ nguyên ý định của a
func Transform(a, b Op) Op { «ot»
	switch {
	case a.Kind == 'i' && b.Kind == 'i': «ii»
		if b.Pos < a.Pos || (b.Pos == a.Pos && b.Site < a.Site) { a.Pos++ } // hoà: site nhỏ đứng trước «ii»
	case a.Kind == 'i' && b.Kind == 'd': «id»
		if b.Pos < a.Pos { a.Pos-- } «id»
	case a.Kind == 'd' && b.Kind == 'i': «di»
		if b.Pos <= a.Pos { a.Pos++ } «di»
	case a.Kind == 'd' && b.Kind == 'd': «dd»
		if b.Pos < a.Pos { a.Pos-- } else if b.Pos == a.Pos { a.Kind = 'n' } // cùng xoá một chữ «dd»
	}
	return a
}

// CRDT kiểu RGA: id = (đồng hồ Lamport, site); chèn "sau id", xoá chỉ đánh dấu
type Item struct { Ctr int; Site string; Ch rune; Deleted bool } «crdt»
func before(x, y Item) bool { return x.Ctr > y.Ctr || (x.Ctr == y.Ctr && x.Site < y.Site) } «tie»
func Integrate(doc []Item, origin int, it Item) []Item { // origin: vị trí của id gốc «crdt»
	i := origin + 1
	for i < len(doc) && before(doc[i], it) { i++ } // bỏ qua chèn đồng thời "mạnh" hơn «tie»
	return slices.Insert(doc, i, it) «crdt»
}
func Delete(doc []Item, at int) { doc[at].Deleted = true } // tombstone, không xoá thật «tomb»
`,
  },
  node: {
    file: 'merge.ts',
    source: `// merge.ts: hai cách hợp nhất thao tác đồng thời trên một chuỗi
type Op = { kind: "i" | "d" | "n"; pos: number; ch?: string; site: string };

// OT: biến đổi a (đến sau) theo b (đã áp trước) để giữ nguyên ý định của a
export function transform(a: Op, b: Op): Op { «ot»
  const r = { ...a };
  if (a.kind === "i" && b.kind === "i") { «ii»
    if (b.pos < a.pos || (b.pos === a.pos && b.site < a.site)) r.pos++; // hoà: site nhỏ đứng trước «ii»
  } else if (a.kind === "i" && b.kind === "d") { «id»
    if (b.pos < a.pos) r.pos--; «id»
  } else if (a.kind === "d" && b.kind === "i") { «di»
    if (b.pos <= a.pos) r.pos++; «di»
  } else if (a.kind === "d" && b.kind === "d") { «dd»
    if (b.pos < a.pos) r.pos--; else if (b.pos === a.pos) r.kind = "n"; // cùng xoá một chữ «dd»
  }
  return r;
}

// CRDT kiểu RGA: id = (đồng hồ Lamport, site); chèn "sau id", xoá chỉ đánh dấu
type Item = { ctr: number; site: string; ch: string; deleted: boolean }; «crdt»
const before = (x: Item, y: Item) => x.ctr > y.ctr || (x.ctr === y.ctr && x.site < y.site); «tie»
export function integrate(doc: Item[], origin: number, it: Item) { // origin: vị trí của id gốc «crdt»
  let i = origin + 1;
  while (i < doc.length && before(doc[i], it)) i++; // bỏ qua chèn đồng thời "mạnh" hơn «tie»
  doc.splice(i, 0, it); «crdt»
}
export const remove = (doc: Item[], at: number) => { doc[at].deleted = true; }; // tombstone «tomb»
`,
  },
  java: {
    file: 'Merge.java',
    source: `// Merge.java: hai cách hợp nhất thao tác đồng thời trên một chuỗi
record Op(char kind, int pos, char ch, String site) {} // 'i' chèn, 'd' xoá, 'n' no-op

// OT: biến đổi a (đến sau) theo b (đã áp trước) để giữ nguyên ý định của a
static Op transform(Op a, Op b) { «ot»
  int p = a.pos(); char k = a.kind();
  if (k == 'i' && b.kind() == 'i') { «ii»
    if (b.pos() < p || (b.pos() == p && b.site().compareTo(a.site()) < 0)) p++; // hoà: site nhỏ đứng trước «ii»
  } else if (k == 'i' && b.kind() == 'd') { «id»
    if (b.pos() < p) p--; «id»
  } else if (k == 'd' && b.kind() == 'i') { «di»
    if (b.pos() <= p) p++; «di»
  } else if (k == 'd' && b.kind() == 'd') { «dd»
    if (b.pos() < p) p--; else if (b.pos() == p) k = 'n'; // cùng xoá một chữ «dd»
  }
  return new Op(k, p, a.ch(), a.site());
}

// CRDT kiểu RGA: id = (đồng hồ Lamport, site); chèn "sau id", xoá chỉ đánh dấu
static final class Item { int ctr; String site; char ch; boolean deleted; } «crdt»
static boolean before(Item x, Item y) { return x.ctr > y.ctr || (x.ctr == y.ctr && x.site.compareTo(y.site) < 0); } «tie»
static void integrate(List<Item> doc, int origin, Item it) { // origin: vị trí của id gốc «crdt»
  int i = origin + 1;
  while (i < doc.size() && before(doc.get(i), it)) i++; // bỏ qua chèn đồng thời "mạnh" hơn «tie»
  doc.add(i, it); «crdt»
}
static void delete(List<Item> doc, int at) { doc.get(at).deleted = true; } // tombstone «tomb»
`,
  },
  csharp: {
    file: 'Merge.cs',
    source: `// Merge.cs: hai cách hợp nhất thao tác đồng thời trên một chuỗi
public record Op(char Kind, int Pos, char Ch, string Site); // 'i' chèn, 'd' xoá, 'n' no-op

// OT: biến đổi a (đến sau) theo b (đã áp trước) để giữ nguyên ý định của a
public static Op Transform(Op a, Op b) «ot»
{
    if (a.Kind == 'i' && b.Kind == 'i') «ii»
        return b.Pos < a.Pos || (b.Pos == a.Pos && string.CompareOrdinal(b.Site, a.Site) < 0) // hoà: site nhỏ đứng trước «ii»
            ? a with { Pos = a.Pos + 1 } : a; «ii»
    if (a.Kind == 'i' && b.Kind == 'd') «id»
        return b.Pos < a.Pos ? a with { Pos = a.Pos - 1 } : a; «id»
    if (a.Kind == 'd' && b.Kind == 'i') «di»
        return b.Pos <= a.Pos ? a with { Pos = a.Pos + 1 } : a; «di»
    if (a.Kind == 'd' && b.Kind == 'd') «dd»
        return b.Pos < a.Pos ? a with { Pos = a.Pos - 1 } : b.Pos == a.Pos ? a with { Kind = 'n' } : a; // cùng xoá «dd»
    return a;
}

// CRDT kiểu RGA: id = (đồng hồ Lamport, site); chèn "sau id", xoá chỉ đánh dấu
public sealed class Item { public int Ctr; public string Site = ""; public char Ch; public bool Deleted; } «crdt»
static bool Before(Item x, Item y) => x.Ctr > y.Ctr || (x.Ctr == y.Ctr && string.CompareOrdinal(x.Site, y.Site) < 0); «tie»
public static void Integrate(List<Item> doc, int origin, Item it) // origin: vị trí của id gốc «crdt»
{
    var i = origin + 1;
    while (i < doc.Count && Before(doc[i], it)) i++; // bỏ qua chèn đồng thời "mạnh" hơn «tie»
    doc.Insert(i, it); «crdt»
}
public static void Delete(List<Item> doc, int at) => doc[at].Deleted = true; // tombstone «tomb»
`,
  },
  rust: {
    file: 'merge.rs',
    source: `// merge.rs: hai cách hợp nhất thao tác đồng thời trên một chuỗi
#[derive(Clone)] pub struct Op { pub kind: char, pub pos: usize, pub ch: char, pub site: String } // 'i' 'd' 'n'

// OT: biến đổi a (đến sau) theo b (đã áp trước) để giữ nguyên ý định của a
pub fn transform(mut a: Op, b: &Op) -> Op { «ot»
    match (a.kind, b.kind) {
        ('i', 'i') => if b.pos < a.pos || (b.pos == a.pos && b.site < a.site) { a.pos += 1 }, // hoà: site nhỏ trước «ii»
        ('i', 'd') => if b.pos < a.pos { a.pos -= 1 }, «id»
        ('d', 'i') => if b.pos <= a.pos { a.pos += 1 }, «di»
        ('d', 'd') => if b.pos < a.pos { a.pos -= 1 } else if b.pos == a.pos { a.kind = 'n' }, // cùng xoá «dd»
        _ => {}
    }
    a
}

// CRDT kiểu RGA: id = (đồng hồ Lamport, site); chèn "sau id", xoá chỉ đánh dấu
pub struct Item { pub ctr: u64, pub site: String, pub ch: char, pub deleted: bool } «crdt»
fn before(x: &Item, y: &Item) -> bool { x.ctr > y.ctr || (x.ctr == y.ctr && x.site < y.site) } «tie»
pub fn integrate(doc: &mut Vec<Item>, origin: usize, it: Item) { // origin: vị trí của id gốc «crdt»
    let mut i = origin + 1;
    while i < doc.len() && before(&doc[i], &it) { i += 1; } // bỏ qua chèn đồng thời "mạnh" hơn «tie»
    doc.insert(i, it); «crdt»
}
pub fn delete(doc: &mut [Item], at: usize) { doc[at].deleted = true; } // tombstone, không xoá thật «tomb»
`,
  },
};

const SCHEMA = `-- Lưu bền một tài liệu cộng tác (PostgreSQL)
CREATE TABLE doc_ops (
  doc_id  text    NOT NULL,
  rev     bigint  NOT NULL,          -- thứ tự do sequencer gán
  client  text    NOT NULL,          -- id phiên client
  seq     bigint  NOT NULL,          -- số thứ tự op của client đó
  op      jsonb   NOT NULL,          -- OT: {kind,pos,ch}; CRDT: update nhị phân (bytea)
  at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (doc_id, rev),
  UNIQUE (doc_id, client, seq)       -- client gửi lại sau mất mạng: không ghi trùng
);
CREATE TABLE doc_snapshots (
  doc_id text, rev bigint, body bytea,  -- toàn văn bản (hoặc state CRDT đã nén)
  PRIMARY KEY (doc_id, rev)
);

-- Mở tài liệu = snapshot mới nhất + các op sau nó
SELECT rev, body FROM doc_snapshots WHERE doc_id = $1 ORDER BY rev DESC LIMIT 1;
SELECT rev, op FROM doc_ops WHERE doc_id = $1 AND rev > $2 ORDER BY rev;

-- Dọn log cũ khi đã có snapshot (giữ đủ cho client offline lâu, vd 7 ngày)
DELETE FROM doc_ops WHERE doc_id = $1 AND rev <= $2 AND at < now() - interval '7 days';
`;

function ln(src: string, needle: string, from = 0) {
  return src.split('\n').findIndex((l, k) => k >= from && l.includes(needle)) + 1;
}
const sq = (...parts: string[]) =>
  `schema.sql:${parts
    .map((p) => {
      const [a, b] = p.split('..');
      return b ? `${ln(SCHEMA, a)}-${ln(SCHEMA, b, ln(SCHEMA, a) - 1)}` : String(ln(SCHEMA, a));
    })
    .join(',')}`;

/* ================= Build ================= */

const ALGO_LABEL: Record<Algo, string> = { raw: 'chỉ số thô', lww: 'last-write-wins', ot: 'OT', crdt: 'CRDT' };
const SCEN_LABEL: Record<Scen, string> = { concurrent: 'chèn + xoá đồng thời', same: 'cùng chèn một chỗ', offline: 'Bob offline 10 op' };

function hashOf(t: string) {
  let h = 2166136261;
  for (const c of t) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return (h & 0xffff).toString(16).padStart(4, '0');
}
const q = (t: string) => `"${t}"`;

function build(inputs: Record<string, unknown>) {
  const algo: Algo = (['raw', 'lww', 'ot', 'crdt'] as Algo[]).includes(inputs.algo as Algo) ? (inputs.algo as Algo) : 'ot';
  const sc: Scen = (['concurrent', 'same', 'offline'] as Scen[]).includes(inputs.scen as Scen) ? (inputs.scen as Scen) : 'concurrent';
  const off = sc === 'offline';
  const { A, B, cA, cB, bDesc } = scenario(sc);
  const nB = B.length;

  const cl = (): Cl => ({
    text: BASE,
    rev: 0,
    pending: [],
    status: 'đang mở',
    tone: 'muted',
    online: true,
    hash: '',
    verdict: '',
    vTone: 'muted',
    cursor: -1,
  });
  const r = recorder<S>({
    alice: cl(),
    bob: cl(),
    srv: { rev: 0, text: BASE, log: ['r0 snapshot "HELLO WORLD"'], mode: ALGO_LABEL[algo], owner: 'collab-2' },
    db: { ops: 0, snap: 'r0' },
    pkts: [],
    hl: [],
    panel: { title: '', tone: 'muted', lines: [] },
    cursors: false,
  });
  const s = r.state;
  const P = (title: string, tone: Tone, lines: Line[], extra: Partial<Panel> = {}): Panel => ({ title, tone, lines, ...extra });
  const itemsView = (l: It[], hot: string[] = []) => l.map((x) => ({ id: x.id, ch: x.ch, del: x.del, hot: hot.includes(x.id) }));

  /* ---------- 1. Bối cảnh ---------- */
  r.step(
    {
      title: 'Tài liệu doc-42: Alice và Bob cùng mở',
      note: (
        <>
          <p>
            Tài liệu đang là <code>"HELLO WORLD"</code> (11 ký tự, rev 0). Alice ở Hà Nội, Bob ở TP.HCM, cùng mở <b>doc-42</b> trên trình
            duyệt. Mỗi phím gõ là một thay đổi nhỏ; một người gõ nhanh tạo 5–10 thay đổi mỗi giây.
          </p>
          <p>
            Khó ở chỗ: giữa hai máy là độ trễ mạng 30–150 ms. Trong khoảng đó, cả hai đều có thể sửa cùng một tài liệu mà{' '}
            <b>chưa thấy</b> thay đổi của nhau. Bài này đi qua 4 cách xử lý, từ ngây thơ tới cách Google Docs (OT) và Yjs/Automerge (CRDT)
            làm. Đang chọn: <b>{ALGO_LABEL[algo]}</b>, kịch bản <b>{SCEN_LABEL[sc]}</b>.
          </p>
        </>
      ),
      log: log.os(`algo=${algo} scenario=${sc}`),
    },
    () => {
      s.panel = P('Ba yêu cầu của soạn thảo cộng tác', 'dns', [
        { text: '1. Phản hồi tức thì: phím gõ hiện ngay trên máy mình, không chờ server (0 ms, không phải 150 ms).', tone: 'app' },
        { text: '2. Hội tụ (convergence): khi mọi thao tác đã tới mọi nơi, mọi bản sao giống hệt nhau.', tone: 'ok' },
        { text: '3. Giữ ý định (intention): chữ Alice chèn sau "HELLO" vẫn nằm sau "HELLO", không bị mất, không lạc chỗ.', tone: 'ok' },
        { text: '4. Nhân quả (causality): thao tác B dựa trên A thì mọi nơi phải áp A trước B.', tone: 'kernel' },
        { text: 'Khoá cả tài liệu (ai mở trước được sửa) thoả 2 và 3 nhưng giết mất 1: người kia chỉ được xem.', tone: 'muted' },
      ]);
    },
  );

  r.step(
    {
      title: 'Mở WebSocket, route theo doc id, kiểm quyền',
      note: (
        <>
          <p>
            Mỗi trình duyệt mở một WebSocket tới <code>/docs/42/ws</code>. Load balancer hash theo <b>doc id</b> nên mọi người của doc-42
            đều vào cùng instance <b>collab-2</b>. Lý do: muốn hợp nhất thao tác thì các thao tác của cùng tài liệu phải gặp nhau ở một chỗ
            (bước gần cuối nói về nhiều instance).
          </p>
          <p>
            Quyền kiểm theo <b>tài liệu</b>, không chỉ theo đăng nhập: Bob có thể là editor của doc-42 nhưng chỉ là viewer của doc-43. Kiểm
            lúc nâng cấp kết nối (HTTP 403 trước khi upgrade) và kiểm lại khi quyền bị thu hồi giữa phiên.
          </p>
        </>
      ),
      code: 'server:@join,@auth',
      log: [log.net('GET /docs/42/ws Upgrade: websocket → collab-2'), log.ok('acl: alice=editor bob=editor doc-42')],
    },
    () => {
      s.pkts = [
        { key: 'ja', at: 'a-s', text: 'WS join', tone: 'net' },
        { key: 'jb', at: 'b-s', text: 'WS join', tone: 'net' },
      ];
      s.hl = ['srv', 'alice', 'bob'];
      s.panel = P('Phiên theo tài liệu', 'net', [
        { text: 'LB: hash("doc-42") → collab-2   (mọi kết nối của doc-42 về cùng một nơi)', tone: 'net' },
        { text: 'collab-2: sessions[doc-42] = { alice#w1, bob#w7 }', tone: 'app' },
        { text: 'acl(doc-42): alice = editor, bob = editor, carol = viewer (xem được, op bị từ chối)', tone: 'ok' },
      ]);
    },
  );

  r.step(
    {
      title: 'Server gửi snapshot và rev hiện tại',
      note: (
        <>
          <p>
            Nạp tài liệu từ DB: <b>snapshot gần nhất</b> + các thao tác sau snapshot. Mỗi client nhận <code>{'{rev: 0, text}'}</code>. Từ
            đây client chỉ gửi và nhận <b>thao tác</b>, không gửi lại cả tài liệu.
          </p>
          <p>
            Vì sao thao tác chứ không phải toàn văn? Tài liệu 200 KB, gõ 8 phím/giây: gửi toàn văn là 1,6 MB/s mỗi người, còn thao tác chỉ
            khoảng 40 byte mỗi phím.
          </p>
        </>
      ),
      code: 'server:@load',
      log: log.net('→ alice, bob: hello {rev: 0, len: 11}'),
    },
    () => {
      s.pkts = [
        { key: 'ha', at: 's-a', text: 'hello r0', tone: 'ok' },
        { key: 'hb', at: 's-b', text: 'hello r0', tone: 'ok' },
      ];
      s.alice.status = 'online';
      s.alice.tone = 'ok';
      s.bob.status = 'online';
      s.bob.tone = 'ok';
      s.hl = ['srv', 'db'];
      s.panel = P('Một thao tác trông như thế nào', 'app', [
        { text: 'theo chỉ số:   {"type":"op", "rev":0, "op":{"kind":"i", "pos":5, "ch":"!"}, "client":"alice#w1", "seq":1}' },
        { text: 'theo id (CRDT): {"insert":"!", "id":["A",12], "after":["S",5]}' },
        { text: 'toàn văn (LWW): {"text":"HELLO! WORLD", "ts":"10:00:00.120"}   ← cỡ cả tài liệu, mỗi lần lưu' },
        { text: 'rev = phiên bản tài liệu mà thao tác được tạo ra trên đó: "ngữ cảnh" của chỉ số pos.', tone: 'kernel' },
      ]);
    },
  );

  r.step(
    {
      title: 'Presence: con trỏ của người khác, không cần bền',
      note: (
        <>
          <p>
            Ô màu tím trên mỗi tài liệu là con trỏ của người kia. Vị trí con trỏ đổi liên tục, nhưng <b>mất một bản cập nhật không sao</b>:
            bản sau sẽ đè lên. Nên presence đi đường riêng: không vào op log, không ghi DB, không cần thứ tự chặt.
          </p>
          <p>
            Phải hạn chế tần suất. 50 người cùng mở, mỗi người gửi con trỏ 10 lần/giây, mỗi tin phát cho 49 người còn lại: 50 × 10 × 49 ≈{' '}
            <b>24.500 tin/giây</b> cho một tài liệu. Gom lại mỗi 100 ms và chỉ gửi khi đổi là đủ.
          </p>
        </>
      ),
      code: 'server:@presence',
      log: log.net('cursor alice@5 → bob, cursor bob@0 → alice (không lưu)'),
    },
    () => {
      s.cursors = true;
      s.alice.cursor = sc === 'concurrent' ? 0 : off ? 6 : 5;
      s.bob.cursor = 5;
      s.pkts = [
        { key: 'ca', at: 'a-s', text: 'cursor', tone: 'dns' },
        { key: 'cb', at: 's-b', text: 'cursor', tone: 'dns' },
      ];
      s.hl = ['srv'];
    },
  );

  /* ---------- 2. Thao tác đồng thời ---------- */
  if (off) {
    r.step(
      {
        title: 'Bob vào thang máy: mất kết nối',
        note: (
          <p>
            WebSocket của Bob đứt. Trình soạn thảo vẫn cho Bob gõ: mọi thay đổi được áp ngay vào bản cục bộ và xếp hàng chờ gửi. Đây là yêu
            cầu thật của ứng dụng di động và web: mất sóng 30 giây, hay cả chuyến bay 3 giờ, người dùng vẫn muốn làm việc.
          </p>
        ),
        log: log.warn('bob#w7: ws close 1006 (abnormal), chuyển offline'),
      },
      () => {
        s.pkts = [];
        s.bob.online = false;
        s.bob.status = 'offline';
        s.bob.tone = 'danger';
        s.cursors = false;
        s.hl = ['bob'];
      },
    );
  }

  r.step(
    {
      title: "Alice gõ '!' sau HELLO: áp ngay ở máy mình",
      note: (
        <>
          <p>
            Alice chèn <code>'!'</code> ở vị trí 5. Trình soạn thảo áp <b>ngay lập tức</b> vào bản của Alice: <code>"HELLO! WORLD"</code>.
            Không chờ server xác nhận, vì 150 ms trễ cho mỗi phím là không chịu được.
          </p>
          <p>
            Thao tác <code>{opStr(A[0])}</code> vào hàng <b>chờ ack</b>. Nó được tạo trên rev 0: chỉ số 5 chỉ đúng với tài liệu ở rev 0.
          </p>
        </>
      ),
      log: log.app(`alice: ${opStr(A[0])} @rev0 → "${applyAll(BASE, A)}"`),
    },
    () => {
      s.pkts = [];
      s.alice.text = applyAll(BASE, A);
      s.alice.pending = A.map(opShort);
      s.cursors = false;
      s.hl = ['alice'];
    },
  );

  r.step(
    {
      title: off ? 'Bob sửa offline: 10 thao tác' : `Cùng lúc, Bob ${bDesc}`,
      note: off ? (
        <>
          <p>
            Trong thang máy, Bob xoá <code>"WORLD"</code> (5 lần xoá ở vị trí 6) và gõ <code>"THERE"</code> (5 lần chèn): 10 thao tác, đều
            tạo trên bản rev 0 của Bob. Bản của Bob giờ là <code>"HELLO THERE"</code>.
          </p>
          <p>
            Bob không hề biết dấu <code>'!'</code> của Alice. Khi có mạng lại, 10 thao tác này phải được hợp nhất với một tài liệu đã đổi
            khác đi.
          </p>
        </>
      ) : (
        <>
          <p>
            Bob gõ <code>{opStr(B[0])}</code> trên bản rev 0 của mình, trước khi thao tác của Alice tới. Bản của Bob:{' '}
            <code>{q(applyAll(BASE, B))}</code>.
          </p>
          <p>
            Hai thao tác này <b>đồng thời</b> theo nghĩa nhân quả: không cái nào "biết" cái kia (không có quan hệ happened-before, xem{' '}
            <a href="#/lesson/clocks-ordering">Đồng hồ & thứ tự</a>). Đồng thời không phải là "cùng một mili giây".
          </p>
        </>
      ),
      log: log.app(`bob: ${off ? '5× del(6), ins T,H,E,R,E' : opStr(B[0])} @rev0 → "${applyAll(BASE, B)}"`),
    },
    () => {
      s.bob.text = applyAll(BASE, B);
      s.bob.pending = B.map(opShort);
      s.bob.cursor = -1;
      s.hl = ['bob'];
      s.panel = P('Mỗi bên đã áp thao tác của mình', 'app', [
        { text: `Alice: "HELLO WORLD" --${opStr(A[0])}--> "${applyAll(BASE, A)}"      (chờ ack: 1 op)`, tone: 'app' },
        {
          text: `Bob:   "HELLO WORLD" --${off ? '10 op' : opStr(B[0])}--> "${applyAll(BASE, B)}"      (chờ ${off ? 'mạng' : 'ack'}: ${nB} op)`,
          tone: 'app',
        },
        { text: 'Cả hai thao tác đều tạo trên rev 0. Câu hỏi: mỗi bên áp thao tác của bên kia thế nào?', tone: 'kernel' },
      ]);
    },
  );

  /* ---------- 3. Thuật toán ---------- */
  let finalA = '';
  let finalB = '';

  if (algo === 'raw') {
    const rawA = applyAll(applyAll(BASE, A), B);
    const rawB = applyAll(applyAll(BASE, B), A);
    finalA = rawA;
    finalB = rawB;
    r.step(
      {
        title: off ? 'Bob có mạng lại: hai bên gửi thao tác nguyên văn' : 'Gửi thao tác theo chỉ số, server chuyển tiếp nguyên văn',
        note: (
          <>
            <p>
              Cách ngây thơ: server nhận gì thì ghi log và phát lại đúng như thế. Không ai hỏi "chỉ số này được tính trên bản nào?".
            </p>
            <p>
              Server áp theo thứ tự nhận: Alice trước, Bob sau, nên bản trên server là <code>{q(rawA)}</code>.
            </p>
          </>
        ),
        code: 'server:@recv,@apply,@bcast',
        log: [log.net(`alice → ${opStr(A[0])}`), log.net(`bob → ${off ? '10 op' : opStr(B[0])} (rev bị bỏ qua)`)],
      },
      () => {
        s.bob.online = true;
        s.bob.status = 'online';
        s.bob.tone = 'ok';
        s.pkts = [
          { key: 'opa', at: 'a-s', text: opShort(A[0]), tone: 'app' },
          { key: 'opb', at: 'b-s', text: off ? '10 op' : opShort(B[0]), tone: 'app' },
        ];
        s.srv.rev = 1 + nB;
        s.srv.text = rawA;
        s.srv.log = [...s.srv.log, `r1 A ${opStr(A[0])}`, off ? `r2..r11 B 10 op (nguyên văn)` : `r2 B ${opStr(B[0])}`];
        s.db.ops = 1 + nB;
        s.hl = ['srv', 'db'];
      },
    );
    r.step(
      {
        title: 'Alice áp thao tác của Bob',
        note: (
          <p>
            Alice nhận thao tác của Bob và áp vào bản <code>"HELLO! WORLD"</code>.{' '}
            {sc === 'concurrent' && (
              <>
                <code>del(0)</code> xoá chữ H: đúng ý Bob, vì không có gì chèn trước vị trí 0. Bản Alice: <code>{q(rawA)}</code>.
              </>
            )}
            {sc === 'same' && (
              <>
                <code>ins(5,',')</code> chèn dấu phẩy ở vị trí 5, tức là <b>trước</b> dấu chấm than: <code>{q(rawA)}</code>.
              </>
            )}
            {off && (
              <>
                5 lần <code>del(6)</code> giờ trúng <code>" WORL"</code> (vì dấu '!' đã đẩy mọi thứ sang phải một ô), rồi THERE chèn ở vị trí 6:
                kết quả là <code>{q(rawA)}</code>. Chữ D của WORLD sống sót, dấu cách biến mất.
              </>
            )}
          </p>
        ),
        log: log.app(`alice: áp ${off ? '10 op' : opStr(B[0])} → "${rawA}"`),
      },
      () => {
        s.pkts = [{ key: 'opb', at: 's-a', text: off ? '10 op' : opShort(B[0]), tone: 'app' }];
        s.alice.text = rawA;
        s.alice.pending = [];
        s.hl = ['alice'];
      },
    );
    r.step(
      {
        title: 'Bob áp thao tác của Alice',
        note: (
          <p>
            Bob nhận <code>ins(5,'!')</code> và áp vào bản <code>{q(applyAll(BASE, B))}</code>.{' '}
            {sc === 'concurrent' && (
              <>
                Nhưng chữ H đã bị xoá, mọi ký tự dịch trái một ô: vị trí 5 giờ nằm <b>sau dấu cách</b>. Kết quả <code>{q(rawB)}</code>: dấu
                chấm than lạc chỗ.
              </>
            )}
            {sc === 'same' && (
              <>
                Vị trí 5 nằm trước dấu phẩy, nên bản Bob là <code>{q(rawB)}</code>, ngược thứ tự với bản Alice.
              </>
            )}
            {off && (
              <>
                Bản của Bob chưa đổi gì ở 6 ký tự đầu nên vị trí 5 vẫn đúng: <code>{q(rawB)}</code>. Bob thấy đúng, Alice thấy rác.
              </>
            )}
          </p>
        ),
        log: log.app(`bob: áp ${opStr(A[0])} → "${rawB}"`),
      },
      () => {
        s.pkts = [{ key: 'opa', at: 's-b', text: opShort(A[0]), tone: 'app' }];
        s.bob.text = rawB;
        s.bob.pending = [];
        s.hl = ['bob'];
      },
    );
    r.step(
      {
        title: 'Hai bản đã phân kỳ, và không ai báo lỗi',
        note: (
          <>
            <p>
              Alice thấy <code>{q(rawA)}</code>, Bob thấy <code>{q(rawB)}</code>. Không exception, không log lỗi: mỗi bên đều "áp thao tác
              thành công". Mọi thao tác sau đó tính chỉ số trên hai bản khác nhau, nên lệch càng lúc càng xa.
            </p>
            <p>
              Gốc rễ: chỉ số <code>pos</code> chỉ có nghĩa <b>trong ngữ cảnh</b> của bản tài liệu nơi nó được tạo. Áp nó lên một bản khác
              (đã có thao tác đồng thời chen vào) là dùng sai ngữ cảnh. Khi Bob tải lại trang, anh ta nhận bản của server và thấy chữ mình
              "tự nhảy chỗ".
            </p>
          </>
        ),
        log: log.warn(`alice "${rawA}" ≠ bob "${rawB}"`),
      },
      () => {
        s.pkts = [];
        s.hl = ['alice', 'bob'];
        s.panel = P('Chỉ số thô: áp nguyên văn ở mọi nơi', 'danger', [
          { text: `Alice: "${applyAll(BASE, A)}" + ${off ? '10 op của Bob' : opStr(B[0])} = "${rawA}"`, tone: 'danger' },
          { text: `Bob:   "${applyAll(BASE, B)}" + ${opStr(A[0])} = "${rawB}"`, tone: rawB === rawA ? 'ok' : 'danger' },
          { text: 'Áp A rồi B ≠ áp B rồi A: phép áp thao tác theo chỉ số KHÔNG giao hoán.', tone: 'kernel' },
          { text: 'Cần một trong hai: sửa thao tác đến sau cho khớp ngữ cảnh mới (OT), hoặc bỏ chỉ số, dùng id ổn định (CRDT).' },
        ]);
      },
    );
    r.step(
      {
        title: 'Vá 1: server làm trọng tài, client tải lại toàn văn',
        note: (
          <>
            <p>
              Ý tưởng hay gặp khi phát hiện lệch: cứ nhận thao tác từ xa thì tải lại toàn văn từ server. Mọi người hội tụ về bản của server:{' '}
              <code>{q(rawA)}</code>.
            </p>
            <p>
              Nhưng bản của server cũng được dựng bằng cách áp chỉ số thô theo thứ tự nhận, nên nó chỉ "đúng" khi may mắn.
              {off && ' Với 10 thao tác offline, server giữ chính bản rác "HELLO!THERED".'} Thêm nữa: phím Bob đang gõ dở bị tải lại đè mất,
              và mỗi phím của người khác kéo theo một lần tải cả tài liệu.
            </p>
          </>
        ),
        log: log.warn(`reload: alice = bob = server = "${rawA}"`),
      },
      () => {
        s.pkts = [{ key: 'rl', at: 's-b', text: 'reload', tone: 'kernel' }];
        s.hl = ['bob', 'srv'];
      },
    );
    r.step(
      {
        title: 'Vá 2: khoá tài liệu khi có người gõ',
        note: (
          <>
            <p>
              Khoá cả tài liệu (hay từng đoạn) cho người đang gõ: đúng, nhưng chỉ một người viết tại một thời điểm, người kia thấy "Alice đang
              sửa…". Khoá phải có timeout (người giữ khoá đóng máy thì sao?), và offline thì không xin được khoá.
            </p>
            <p>
              Đây là mô hình check-out/check-in của SharePoint, Word cũ. Muốn nhiều người cùng gõ thật sự, phải hợp nhất thao tác đồng thời:
              đổi Inputs sang OT hoặc CRDT.
            </p>
          </>
        ),
        log: log.os('lock doc-42 owner=alice ttl=30s · bob: chỉ xem'),
      },
      () => {
        s.pkts = [];
        s.hl = ['bob'];
      },
    );
  }

  if (algo === 'lww') {
    const tA = '10:00:00.120';
    const tB = off ? '10:03:41.900' : '10:00:00.180';
    const textA = applyAll(BASE, A);
    const textB = applyAll(BASE, B);
    finalA = textB;
    finalB = textB;
    r.step(
      {
        title: off ? 'Bob có mạng lại: mỗi bên lưu toàn văn bản' : 'Mỗi bên gửi toàn văn bản kèm thời điểm',
        note: (
          <>
            <p>
              Cách "autosave" đơn giản nhất: mỗi lần lưu, client gửi <b>cả tài liệu</b> kèm thời điểm, server giữ bản mới nhất. Với form hồ
              sơ một người sửa thì ổn. Với tài liệu nhiều người cùng gõ thì không.
            </p>
            <p>
              Alice gửi <code>{q(textA)}</code> lúc {tA}. Bob gửi <code>{q(textB)}</code> lúc {tB}
              {off ? ' (ngay khi có mạng lại)' : ''}.
            </p>
          </>
        ),
        log: [log.net(`alice PUT /docs/42 len=${textA.length} ts=${tA}`), log.net(`bob   PUT /docs/42 len=${textB.length} ts=${tB}`)],
      },
      () => {
        s.bob.online = true;
        s.bob.status = 'online';
        s.bob.tone = 'ok';
        s.pkts = [
          { key: 'pa', at: 'a-s', text: 'PUT toàn văn', tone: 'app' },
          { key: 'pb', at: 'b-s', text: 'PUT toàn văn', tone: 'app' },
        ];
        s.hl = ['alice', 'bob', 'srv'];
      },
    );
    r.step(
      {
        title: 'Server nhận bản Alice, rồi bản Bob ghi đè',
        note: (
          <>
            <p>
              Bản của Alice tới trước và được lưu. 60 ms sau, bản của Bob tới với thời điểm muộn hơn nên <b>thắng</b>: server ghi đè cả tài
              liệu bằng <code>{q(textB)}</code>.
            </p>
            <p>
              Bản của Bob được tạo trên rev 0, trước khi có dấu <code>'!'</code>. Ghi đè toàn văn nghĩa là xoá luôn dấu '!' của Alice, dù Bob
              không hề chạm vào chỗ đó.
            </p>
          </>
        ),
        code: sq('doc_snapshots..body'),
        log: [log.app(`store v1 "${textA}" (alice)`), log.warn(`store v2 "${textB}" (bob, ts mới hơn) ghi đè v1`)],
      },
      () => {
        s.pkts = [];
        s.srv.rev = 2;
        s.srv.text = textB;
        s.srv.log = [...s.srv.log, `v1 alice "${textA}"`, `v2 bob ghi đè toàn bộ`];
        s.db.ops = 0;
        s.db.snap = 'v2 (bob)';
        s.hl = ['srv', 'db'];
      },
    );
    r.step(
      {
        title: "Phát bản thắng: hội tụ, nhưng dấu '!' của Alice mất",
        note: (
          <>
            <p>
              Cả hai giờ thấy <code>{q(textB)}</code>. Đúng là <b>hội tụ</b>, nhưng vi phạm yêu cầu <b>giữ ý định</b>: chỉnh sửa của Alice
              biến mất không dấu vết. Alice chỉ phát hiện khi đọc lại, có khi vài ngày sau.
            </p>
          </>
        ),
        log: log.warn(`alice: "${textA}" → "${textB}" (mất 1 ký tự đã gõ)`),
      },
      () => {
        s.pkts = [
          { key: 'wa', at: 's-a', text: 'v2', tone: 'danger' },
          { key: 'wb', at: 's-b', text: 'v2', tone: 'ok' },
        ];
        s.alice.text = textB;
        s.bob.text = textB;
        s.alice.pending = [];
        s.bob.pending = [];
        s.alice.verdict = "mất '!'";
        s.alice.vTone = 'danger';
        s.hl = ['alice', 'bob'];
      },
    );
    r.step(
      {
        title: 'Thời điểm do client gửi: đồng hồ lệch quyết định ai thắng',
        note: (
          <>
            <p>
              "Mới nhất" ở đây là theo <code>ts</code> do trình duyệt tự gắn. Máy Alice chạy nhanh 2 phút (đồng hồ chưa đồng bộ NTP) thì bản
              Alice mang <code>10:02:00</code> và luôn thắng, kể cả khi Bob sửa sau. Người sửa sau cùng chưa chắc là người "thắng".
            </p>
            <p>
              Dùng thời điểm server nhận thì đỡ lệch, nhưng vẫn là "ai tới sau thắng", và vẫn ghi đè cả tài liệu. Thứ tự đúng giữa các máy cần
              đồng hồ logic, không phải đồng hồ treo tường (xem <a href="#/lesson/clocks-ordering">Đồng hồ & thứ tự</a>).
            </p>
          </>
        ),
        log: log.warn('alice ts=10:02:00.120 (đồng hồ nhanh 2 phút) > bob ts=' + tB),
      },
      () => {
        s.pkts = [];
        s.hl = ['alice', 'bob'];
        s.panel = P('Ai "mới nhất"?', 'danger', [
          { text: `bob   gửi sau, ts client = ${tB}`, tone: 'app' },
          { text: 'alice gửi trước, ts client = 10:02:00.120 (đồng hồ nhanh 2 phút)  ← sẽ thắng nếu tin ts client', tone: 'danger' },
          { text: 'Đồng hồ máy khách lệch hàng giây tới hàng phút; NTP không đảm bảo thứ tự giữa hai máy.', tone: 'kernel' },
        ]);
      },
    );
    r.step(
      {
        title: 'LWW theo từng đoạn: giảm va chạm, không hết mất chữ',
        note: (
          <>
            <p>
              Thu nhỏ ô ghi đè: mỗi đoạn văn là một ô LWW. Alice sửa đoạn 1, Bob sửa đoạn 3 thì không ai mất gì. Đây là hướng đúng cho dữ liệu
              có cấu trúc: Figma dùng LWW cho từng thuộc tính của từng hình.
            </p>
            <p>
              Nhưng ở đây Alice và Bob sửa <b>cùng một đoạn</b> ("HELLO WORLD" chỉ có một đoạn), nên vẫn mất. Với văn bản tự do, hai người sửa
              cùng câu là chuyện thường: cần hợp nhất ở mức ký tự.
            </p>
          </>
        ),
        log: log.os('LWW theo đoạn: p1 ← bob (ghi đè alice) · cùng đoạn vẫn mất'),
      },
      () => {
        s.panel = P('Ô ghi đè càng nhỏ, va chạm càng hiếm', 'kernel', [
          { text: 'toàn tài liệu  : mọi sửa đồng thời đều va chạm', tone: 'danger' },
          { text: 'từng đoạn      : chỉ va chạm khi cùng đoạn (ví dụ này: vẫn va chạm)', tone: 'kernel' },
          { text: 'từng thuộc tính: hợp với form, hình vẽ (Figma), không hợp với câu chữ', tone: 'ok' },
          { text: 'từng ký tự     : chính là OT/CRDT', tone: 'ok' },
        ]);
      },
    );
    r.step(
      {
        title: 'Khoá lạc quan chỉ biến "mất chữ" thành "lỗi 409"',
        note: (
          <>
            <p>
              Sửa đầu tiên ai cũng nghĩ tới: gửi kèm version (<code>If-Match: "v1"</code>); server thấy version đã cũ thì trả{' '}
              <b>409 Conflict</b>. Không còn mất dữ liệu im lặng, nhưng Bob bị chặn và phải tự gộp bằng tay.
            </p>
            <p>
              Hợp với form, cấu hình, bài viết một người sửa. Với tài liệu nhiều người gõ cùng lúc, cứ vài trăm ms là có xung đột: người dùng
              sẽ thấy 409 liên tục. LWW chỉ ổn khi đơn vị ghi đè rất nhỏ (từng thuộc tính của một hình, như Figma làm), không phải cả tài
              liệu.
            </p>
          </>
        ),
        log: log.os('PUT If-Match: "v1" → 409 Conflict (version hiện tại v2)'),
      },
      () => {
        s.pkts = [];
        s.hl = ['srv'];
        s.panel = P('Last-write-wins trên toàn văn bản', 'danger', [
          { text: `v1 alice ts=${tA}: "${textA}"`, tone: 'app' },
          { text: `v2 bob   ts=${tB}: "${textB}"   ← thắng, ghi đè toàn bộ v1`, tone: 'danger' },
          { text: `Kết quả: "${textB}" ở mọi nơi. Hội tụ ✓  Giữ ý định ✗ (mất "!" của Alice)`, tone: 'danger' },
          { text: 'Băng thông: tài liệu 200 KB × 3 lần lưu/giây × 20 người = 12 MB/s chỉ cho một tài liệu.', tone: 'kernel' },
          { text: 'LWW ổn khi ô ghi đè đủ nhỏ (một trường, một thuộc tính) để hai người hiếm khi sửa cùng ô.' },
        ]);
      },
    );
  }

  if (algo === 'ot') {
    const [Bp, Ap] = xfSeq(B, A); // Bp: thao tác Bob sau khi biến đổi qua A (server); Ap: A biến đổi qua B (phía Bob)
    const srvText = applyAll(applyAll(BASE, A), Bp);
    const bobText = applyAll(applyAll(BASE, B), Ap);
    finalA = srvText;
    finalB = bobText;
    const kinds = (x: Op[], y: Op[]) => {
      const set = new Set<string>();
      for (const a of x) for (const b of y) set.add(`@${a.k}${b.k}`);
      return [...set].filter((k) => ['@ii', '@id', '@di', '@dd'].includes(k));
    };
    const ruleB = kinds(B, A).join(',');
    const ruleA = kinds(A, B).join(',');
    const bLine = off
      ? `B: 5× del(6) → 5× del(7);  ins(6..10) → ins(7..11)   (mọi thao tác nằm sau vị trí 5 → +1)`
      : `B: ${opStr(B[0])} qua ${opStr(A[0])} → ${opStr(Bp[0])}`;
    r.step(
      {
        title: off ? 'Bob có mạng lại: gửi 10 op kèm rev gốc' : 'Gửi thao tác kèm rev gốc, giữ trong hàng chờ ack',
        note: (
          <>
            <p>
              Với OT (Operational Transformation), mỗi thao tác đi kèm <b>rev</b> mà nó được tạo trên đó: cả hai đều gửi{' '}
              <code>rev: 0</code>. Client giữ thao tác đã gửi trong hàng <b>chờ ack</b>; gõ thêm trong lúc chờ thì gộp vào một bộ đệm, mỗi
              lúc chỉ có một lô đang bay (cách của Google Docs, xuất phát từ hệ Jupiter).
            </p>
            <p>
              Server là <b>sequencer</b>: nó quyết định thứ tự cuối cùng bằng cách gán rev 1, 2, 3… Mọi client tin thứ tự đó.
            </p>
          </>
        ),
        code: 'server:@recv',
        log: [log.net(`alice → {rev:0, op:${opStr(A[0])}, seq:1}`), log.net(`bob   → {rev:0, ops:${off ? '10' : '1'}, seq:1}`)],
      },
      () => {
        s.bob.online = true;
        s.bob.status = 'online';
        s.bob.tone = 'ok';
        s.pkts = [
          { key: 'opa', at: 'a-s', text: 'r0 ' + opShort(A[0]), tone: 'app' },
          { key: 'opb', at: 'b-s', text: off ? 'r0 10 op' : 'r0 ' + opShort(B[0]), tone: 'app' },
        ];
        s.hl = ['alice', 'bob', 'srv'];
      },
    );
    r.step(
      {
        title: 'Thao tác của Alice tới trước: rev khớp, áp luôn',
        note: (
          <>
            <p>
              Thao tác của Alice dựa trên rev 0, server cũng đang ở rev 0: không có gì chen giữa, áp nguyên văn. Server lên <b>rev 1</b>,
              ghi một dòng vào <code>doc_ops</code>, trả ack cho Alice và phát thao tác cho Bob.
            </p>
            <p>
              Ack quan trọng: chỉ khi nhận ack, Alice mới bỏ thao tác khỏi hàng chờ và biết rev hiện tại là 1.
            </p>
          </>
        ),
        code: 'server:@apply,@persist,@ack',
        log: [log.app(`r1 = alice ${opStr(A[0])}`), log.ok('ack alice rev=1')],
      },
      () => {
        s.srv.rev = 1;
        s.srv.text = applyAll(BASE, A);
        s.srv.log = [...s.srv.log, `r1 A ${opStr(A[0])}`];
        s.db.ops = 1;
        s.alice.pending = [];
        s.alice.rev = 1;
        s.pkts = [
          { key: 'acka', at: 's-a', text: 'ack r1', tone: 'ok' },
          { key: 'opb', at: 'b-s', text: off ? 'r0 10 op' : 'r0 ' + opShort(B[0]), tone: 'app' },
        ];
        s.hl = ['srv', 'db'];
      },
    );
    r.step(
      {
        title: 'Thao tác của Bob dựa trên rev 0, server đã ở rev 1: transform',
        note: (
          <>
            <p>
              Thao tác của Bob "không biết" r1. Server lấy các thao tác trong log từ rev 0 tới nay (chỉ r1) và <b>biến đổi</b> thao tác của
              Bob qua từng cái, như thể Bob đã thấy r1 trước khi gõ.
            </p>
            <p>
              {sc === 'concurrent' && (
                <>
                  <code>del(0)</code> qua <code>ins(5,'!')</code>: chữ chèn nằm sau vị trí 0 nên không ảnh hưởng, giữ <code>del(0)</code>.
                </>
              )}
              {sc === 'same' && (
                <>
                  Hai chữ chèn <b>cùng vị trí 5</b>: phải phá hoà bằng một quy tắc mọi nơi đều dùng giống nhau. Ở đây site nhỏ hơn (A) đứng
                  trước, nên <code>ins(5,',')</code> thành <code>ins(6,',')</code>. Quy tắc nào cũng được, miễn tất định.
                </>
              )}
              {off && (
                <>
                  Cả 10 thao tác của Bob nằm từ vị trí 6 trở đi, sau chỗ chèn '!' (vị trí 5), nên mỗi cái dịch +1. Mỗi thao tác của Bob còn
                  được biến đổi qua các thao tác trước nó trong lô: chi phí O(n × m) với n op offline và m op đã chen vào.
                </>
              )}
            </p>
          </>
        ),
        code: `merge:@ot,${ruleB}`,
        log: log.os(bLine),
      },
      () => {
        s.pkts = [];
        s.hl = ['srv'];
        s.panel = P('OT: biến đổi thao tác đến sau theo thao tác đã áp', 'kernel', [
          { text: 'Server log: r1 = A ' + opStr(A[0]), tone: 'app' },
          { text: bLine, tone: 'kernel' },
          { text: 'Quy tắc: chèn/xoá phía trước làm dịch chỉ số ±1; chèn cùng chỗ: site nhỏ đứng trước; cùng xoá một chữ: no-op.' },
          { text: `Server áp B' lên "${applyAll(BASE, A)}" → "${srvText}"`, tone: 'ok' },
        ]);
      },
    );
    r.step(
      {
        title: "Server áp B', lên rev mới, ack Bob, phát B' cho Alice",
        note: (
          <>
            <p>
              Server áp thao tác đã biến đổi, lên <b>rev {1 + nB}</b>. Alice không còn gì chờ ack, nên nhận B' và áp thẳng:{' '}
              <code>{q(srvText)}</code>.
            </p>
            <p>
              Ack và broadcast phải đi ra <b>trong cùng vùng tuần tự</b> với việc gán rev. Nếu phát r2 trước r1 cho ai đó, client đó áp sai
              ngữ cảnh: chính lỗi của cách chỉ số thô quay lại.
            </p>
          </>
        ),
        code: 'server:@xform,@apply,@persist,@bcast',
        log: [log.app(`r${1 + nB} = bob ${off ? '10 op (đã transform)' : opStr(Bp[0])}`), log.net(`→ alice: ${off ? '10 op' : opStr(Bp[0])}`)],
      },
      () => {
        s.srv.rev = 1 + nB;
        s.srv.text = srvText;
        s.srv.log = [...s.srv.log, off ? `r2..r11 B 10 op (+1)` : `r2 B ${opStr(Bp[0])}`];
        s.db.ops = 1 + nB;
        s.alice.text = srvText;
        s.alice.rev = 1 + nB;
        s.pkts = [{ key: 'bpa', at: 's-a', text: off ? "B' 10 op" : "B' " + opShort(Bp[0]), tone: 'kernel' }];
        s.hl = ['srv', 'alice', 'db'];
      },
    );
    r.step(
      {
        title: 'Phía Bob: nhận thao tác của Alice khi op của mình còn chờ ack',
        note: (
          <>
            <p>
              Bob nhận r1 = <code>{opStr(A[0])}</code>. Nhưng bản của Bob đã có {off ? '10 thao tác' : 'thao tác'} của chính mình chưa được
              ack. Client làm đúng phép biến đổi đối xứng: biến đổi r1 qua hàng chờ của mình.
            </p>
            <p>
              <code>{opStr(A[0])}</code> → <code>{opStr(Ap[0])}</code>
              {sc === 'concurrent' && <> (chữ H phía trước đã bị xoá, vị trí lùi 1)</>}
              {sc === 'same' && <> (A có site nhỏ hơn, giữ vị trí 5, đứng trước ',')</>}
              {off && <> (10 thao tác của Bob đều nằm sau vị trí 5, không ảnh hưởng)</>}. Bản Bob: <code>{q(bobText)}</code>. Sau đó ack
              cho thao tác của Bob về, hàng chờ trống.
            </p>
          </>
        ),
        code: `merge:@ot,${ruleA}`,
        log: [log.app(`bob: ${opStr(A[0])} qua hàng chờ → ${opStr(Ap[0])}`), log.ok(`ack bob rev=${1 + nB}`)],
      },
      () => {
        s.bob.text = bobText;
        s.bob.pending = [];
        s.bob.rev = 1 + nB;
        s.pkts = [{ key: 'opa2', at: 's-b', text: "A' " + opShort(Ap[0]), tone: 'kernel' }];
        s.hl = ['bob'];
      },
    );
    r.step(
      {
        title: 'Hội tụ: cùng một bản, ý định của cả hai còn nguyên',
        note: (
          <>
            <p>
              Alice và Bob cùng thấy <code>{q(srvText)}</code>. Điều kiện để OT đúng: áp A rồi B' phải bằng áp B rồi A' (tính chất{' '}
              <b>TP1</b>). TP1 là một điều kiện cần cho cặp thao tác. Server trung tâm chỉ giúp khi giao thức quản lý revision, pending op và thứ tự transform đúng; không đủ để suy ra một hàm transform bất kỳ là thuật toán OT hoàn chỉnh.
            </p>
            <p>
              Không có server trung tâm (ngang hàng) thì cần thêm TP2, và nhiều thuật toán OT ngang hàng từng công bố đã bị chứng minh sai.
              Đó là lý do hệ thống OT thực tế (Google Docs, ShareDB, Etherpad) đều dựa vào server.
              {off && (
                <>
                  {' '}
                  Với offline dài: server phải còn giữ log từ rev Bob rời đi. Nếu log đã bị dọn, không transform được, client phải tải lại và
                  tự gộp.
                </>
              )}
            </p>
          </>
        ),
        log: log.ok(`alice = bob = "${srvText}" @r${1 + nB}`),
      },
      () => {
        s.pkts = [];
        s.hl = ['alice', 'bob'];
      },
    );
  }

  if (algo === 'crdt') {
    let la = seedItems();
    let lb = seedItems();
    for (const o of cA) la = integrate(la, o);
    for (const o of cB) lb = integrate(lb, o);
    const laFinal = cB.reduce(integrate, la);
    const lbFinal = cA.reduce(integrate, lb);
    finalA = visible(laFinal);
    finalB = visible(lbFinal);
    const opsDesc = (ops: COp[]) =>
      ops.length > 2 ? `${ops.length} op` : ops.map((o) => (o.t === 'del' ? `del ${o.id}` : `ins ${o.it.id}↦${o.origin}`)).join(', ');
    const hotB = cB.map((o) => (o.t === 'del' ? o.id : o.it.id));
    r.step(
      {
        title: 'CRDT: mỗi ký tự có một id không bao giờ đổi',
        note: (
          <>
            <p>
              CRDT (Conflict-free Replicated Data Type) bỏ hẳn chỉ số. Mỗi ký tự mang một <b>id duy nhất</b> = (bộ đếm Lamport, site). Chữ H
              ban đầu là S1, O là S5, … Id không đổi dù chữ phía trước bị xoá hay chèn thêm.
            </p>
            <p>
              Thao tác tham chiếu id: Alice "chèn '!' với id A12 <b>ngay sau S5</b>".{' '}
              {sc === 'concurrent' && <>Bob "đánh dấu S1 đã xoá".</>}
              {sc === 'same' && <>Bob "chèn ',' với id B12 ngay sau S5": cùng gốc với Alice.</>}
              {off && <>Bob đánh dấu xoá S7..S11 và chèn T(B12) sau S6, H(B13) sau B12, …</>} Không còn "vị trí 5 của bản nào".
            </p>
          </>
        ),
        code: 'merge:@crdt',
        log: log.app(`alice: ${opsDesc(cA)}; bob: ${opsDesc(cB)}`),
      },
      () => {
        s.hl = ['alice', 'bob'];
        s.panel = P('Chuỗi CRDT kiểu RGA (bản của Alice, gồm cả tombstone)', 'dns', [], {
          items: itemsView(la, ['A12']),
        });
        s.panel.lines = [
          { text: "Ô gạch = tombstone (đã xoá, vẫn giữ id).  id = (bộ đếm, site): S = nội dung ban đầu, A = Alice, B = Bob.", tone: 'muted' },
        ];
      },
    );
    r.step(
      {
        title: off ? 'Bob có mạng lại: server chỉ lưu và chuyển tiếp' : 'Server chỉ lưu và chuyển tiếp, không transform',
        note: (
          <>
            <p>
              Server không cần hiểu thao tác: ghi update vào log (dạng nhị phân, Yjs gọi là <i>update</i>) và phát cho những người khác. Không
              rev, không transform, không cần một sequencer duy nhất.
            </p>
            <p>
              {off ? (
                <>
                  Khi kết nối lại, Bob và server trao đổi <b>state vector</b> (mỗi site: đã có tới bộ đếm nào). Mỗi bên chỉ gửi phần bên kia
                  còn thiếu: Bob nhận A12, server nhận B12..B16 và 5 tombstone.
                </>
              ) : (
                <>Hợp nhất có thể diễn ra ở bất kỳ bản sao nào, theo bất kỳ thứ tự nào, kể cả ngang hàng qua WebRTC.</>
              )}
            </p>
          </>
        ),
        code: 'server:@recv,@persist,@bcast',
        log: [log.net(`alice → update ${opsDesc(cA)}`), log.net(`bob → update ${opsDesc(cB)}`)],
      },
      () => {
        s.bob.online = true;
        s.bob.status = 'online';
        s.bob.tone = 'ok';
        s.pkts = [
          { key: 'ua', at: 'a-s', text: 'upd A12', tone: 'dns' },
          { key: 'ub', at: 'b-s', text: off ? 'upd 10 op' : 'upd ' + (cB[0].t === 'del' ? cB[0].id : cB[0].it.id), tone: 'dns' },
        ];
        s.srv.mode = 'relay + lưu';
        s.srv.text = finalA;
        s.srv.log = [...s.srv.log, 'u A12 (alice)', off ? 'u B12..B16 + 5 xoá (bob)' : `u ${hotB[0]} (bob)`];
        s.db.ops = 2;
        s.hl = ['srv', 'db'];
      },
    );
    r.step(
      {
        title: 'Alice nhận thao tác của Bob',
        note: (
          <p>
            {sc === 'concurrent' && (
              <>
                Đánh dấu S1 (chữ H) là tombstone. Dấu '!' (A12) vẫn nằm sau S5 vì nó gắn với <b>id</b> S5, không gắn với "vị trí 5". Bản Alice:{' '}
                <code>{q(finalA)}</code>.
              </>
            )}
            {sc === 'same' && (
              <>
                B12 chèn sau S5. Ngay sau S5 đã có A12 (cùng bộ đếm 12). Quy tắc hoà: bộ đếm bằng nhau thì site nhỏ (A) đứng gần gốc hơn, nên
                B12 đi sau A12: <code>{q(finalA)}</code>.
              </>
            )}
            {off && (
              <>
                S7..S11 thành tombstone, T(B12) chèn ngay sau S6 (dấu cách), các chữ sau nối tiếp. Bản Alice: <code>{q(finalA)}</code>.
              </>
            )}
          </p>
        ),
        code: off || sc === 'concurrent' ? 'merge:@tomb,@crdt' : 'merge:@crdt,@tie',
        log: log.app(`alice: integrate ${opsDesc(cB)} → "${finalA}"`),
      },
      () => {
        s.pkts = [{ key: 'ub', at: 's-a', text: off ? 'upd 10 op' : 'upd ' + hotB[0], tone: 'dns' }];
        s.alice.text = finalA;
        s.alice.pending = [];
        s.hl = ['alice'];
        s.panel = P('Bản của Alice sau khi hợp nhất', 'dns', [], { items: itemsView(laFinal, hotB) });
        s.panel.lines = [{ text: `Chữ hiện ra = các ô không gạch, đọc trái sang phải: "${finalA}"`, tone: 'ok' }];
      },
    );
    r.step(
      {
        title: 'Bob nhận thao tác của Alice, theo thứ tự ngược lại: cùng kết quả',
        note: (
          <>
            <p>
              Bob áp thao tác theo thứ tự <b>ngược</b> với Alice (của mình trước, của Alice sau), vẫn ra <code>{q(finalB)}</code>. Đó là tính{' '}
              <b>giao hoán</b>: thứ tự nhận không quan trọng. Thêm <b>idempotent</b>: nhận lại A12 lần nữa thì bỏ qua vì id đã có.
            </p>
            <p>
              Nhờ vậy CRDT hợp với offline và ngang hàng: không ai phải xếp thứ tự giùm. Đổi lại, bản thân cấu trúc dữ liệu phải mang đủ
              thông tin (id, gốc chèn, tombstone).
            </p>
          </>
        ),
        code: 'merge:@crdt,@tie',
        log: [log.app(`bob: integrate ${opsDesc(cA)} → "${finalB}"`), log.ok(`alice = bob = "${finalB}"`)],
      },
      () => {
        s.pkts = [{ key: 'ua', at: 's-b', text: 'upd A12', tone: 'dns' }];
        s.bob.text = finalB;
        s.bob.pending = [];
        s.hl = ['bob'];
        s.panel = P('Bản của Bob sau khi hợp nhất (thứ tự nhận khác)', 'ok', [], { items: itemsView(lbFinal, ['A12']) });
        s.panel.lines = [{ text: `Cùng thứ tự ô, cùng tombstone: "${finalB}". Hội tụ không cần server phân xử.`, tone: 'ok' }];
      },
    );
    r.step(
      {
        title: 'Server cũng là một bản sao: người đến sau nhận state đã hợp nhất',
        note: (
          <>
            <p>
              Server (y-websocket, Hocuspocus) giữ một Y.Doc trong bộ nhớ và áp mọi update bằng đúng hàm integrate như client. Carol mở tài
              liệu lúc này gửi <b>state vector</b> rỗng; server trả về toàn bộ state đã hợp nhất, Carol thấy ngay <code>{q(finalA)}</code>.
            </p>
            <p>
              Lưu bền cũng là lưu state này: ghi từng update vào log và định kỳ ghi bản nén <code>encodeStateAsUpdate</code> làm snapshot. Khác
              OT ở chỗ server không phải trọng tài: nó chỉ là bản sao luôn online.
            </p>
          </>
        ),
        code: 'server:@load,@persist',
        log: [log.net('carol join: stateVector={} → full update (1 gói)'), log.ok(`carol: "${finalA}"`)],
      },
      () => {
        s.pkts = [];
        s.hl = ['srv', 'db'];
        s.srv.log = [...s.srv.log, 'carol: sv={} → full state'];
        s.panel = P('Đồng bộ bằng state vector', 'dns', [
          {
            text: `state vector của server: { S: 11, A: 12${sc === 'concurrent' ? '' : `, B: ${off ? 16 : 12}`} }   (mỗi site: đã có tới bộ đếm nào)`,
            tone: 'dns',
          },
          { text: 'carol gửi {}  → server gửi mọi phần tử carol chưa có + tập đã xoá (1 gói nhị phân)', tone: 'app' },
          { text: 'Lệnh xoá không tăng bộ đếm: chúng đi kèm dưới dạng "delete set" (các khoảng id đã xoá).', tone: 'muted' },
          { text: 'Không có rev toàn cục: mỗi bên tự biết thiếu gì, gửi lại thừa cũng không sao.', tone: 'ok' },
        ]);
      },
    );
    const tombs = laFinal.filter((x) => x.del).length;
    r.step(
      {
        title: 'Cái giá: metadata và tombstone',
        note: (
          <>
            <p>
              Tài liệu hiện có {laFinal.length - tombs} chữ hiện nhưng cấu trúc giữ {laFinal.length} phần tử ({tombs} tombstone). Cài đặt ngây
              thơ tốn 16–32 byte metadata cho mỗi ký tự 1 byte. Yjs gộp các ký tự liên tiếp cùng client thành một khối, nên thực tế chỉ vài
              byte mỗi lần gõ.
            </p>
            <p>
              Tombstone chỉ dọn hẳn được khi <b>mọi</b> bản sao đã thấy lệnh xoá (ổn định nhân quả). Một client offline cả tuần giữ chân việc
              dọn đó. Yjs bỏ nội dung của phần tử đã xoá nhưng giữ id; tài liệu sửa nhiều năm vẫn phình, cần snapshot nén định kỳ.
            </p>
          </>
        ),
        code: 'merge:@tomb',
        log: log.os(`items=${laFinal.length} visible=${laFinal.length - tombs} tombstones=${tombs}`),
      },
      () => {
        s.pkts = [];
        s.hl = [];
        s.panel = P('Tombstone và metadata', 'kernel', [], { items: itemsView(laFinal, laFinal.filter((x) => x.del).map((x) => x.id)) });
        s.panel.lines = [
          { text: `${laFinal.length} phần tử, ${tombs} tombstone. Mỗi phần tử: id (ctr, site) + gốc chèn + cờ xoá.`, tone: 'kernel' },
          { text: 'Dọn tombstone cần biết mọi bản sao đã thấy lệnh xoá: client offline lâu chặn việc dọn.', tone: 'muted' },
        ];
      },
    );
  }

  /* ---------- 4. Vận hành ---------- */
  const conv = finalA === finalB;
  r.step(
    {
      title: 'Kiểm chứng hội tụ bằng checksum',
      note: (
        <>
          <p>
            Trong production, đừng tin "chắc là hội tụ". Định kỳ (vd mỗi 50 op), client gửi <code>hash(text)</code> kèm rev; server so với
            hash của mình. Lệch thì ghi metric <code>doc_divergence_total</code> và buộc client tải lại snapshot.
          </p>
          <p>
            {conv ? (
              <>
                Ở đây hai hash bằng nhau: <code>{hashOf(finalA)}</code>.
                {algo === 'lww' && <> Nhưng hash khớp không chứng minh không mất dữ liệu: LWW hội tụ bằng cách vứt chữ của Alice.</>}
              </>
            ) : (
              <>
                Hash lệch: <code>{hashOf(finalA)}</code> ≠ <code>{hashOf(finalB)}</code>. Không có kiểm tra này, lỗi chỉ lộ ra khi người dùng
                báo "chữ tôi tự nhảy chỗ".
              </>
            )}
          </p>
        </>
      ),
      log: conv ? log.ok(`checksum alice=${hashOf(finalA)} bob=${hashOf(finalB)} khớp`) : log.warn(`checksum lệch: ${hashOf(finalA)} ≠ ${hashOf(finalB)}`),
    },
    () => {
      s.alice.hash = hashOf(finalA);
      s.bob.hash = hashOf(finalB);
      if (!s.alice.verdict) {
        s.alice.verdict = conv ? '= khớp' : '≠ lệch';
        s.alice.vTone = conv ? 'ok' : 'danger';
      }
      s.bob.verdict = conv ? '= khớp' : '≠ lệch';
      s.bob.vTone = conv ? 'ok' : 'danger';
      s.hl = ['alice', 'bob'];
      s.pkts = [
        { key: 'hka', at: 'a-s', text: `hash ${hashOf(finalA)}`, tone: conv ? 'ok' : 'danger' },
        { key: 'hkb', at: 'b-s', text: `hash ${hashOf(finalB)}`, tone: conv ? 'ok' : 'danger' },
      ];
    },
  );

  r.step(
    {
      title: 'Mất kết nối ngay sau khi gửi: gửi lại không được nhân đôi',
      note: (
        <>
          <p>
            Tình huống rất hay gặp: client gửi thao tác, server đã ghi, nhưng WebSocket đứt <b>trước khi ack về</b>. Client không biết thao
            tác đã tới chưa, nên kết nối lại và gửi lại.
          </p>
          <p>
            {algo === 'ot' && (
              <>
                Server nhận ra bản gửi lặp nhờ cặp <code>(client, seq)</code> đã có (ràng buộc UNIQUE trong <code>doc_ops</code>), chỉ trả lại
                ack và các op client còn thiếu.
              </>
            )}
            {algo === 'crdt' && (
              <>
                CRDT idempotent sẵn: id đã có thì bỏ qua. Kết nối lại chỉ cần trao đổi state vector, gửi lại bao nhiêu lần cũng không sao.
              </>
            )}
            {algo === 'raw' && (
              <>
                Với chỉ số thô và không có id, server không phân biệt được "gửi lại" với "gõ thêm lần nữa": chữ bị chèn <b>hai lần</b>.
              </>
            )}
            {algo === 'lww' && <>Với LWW toàn văn, gửi lại một bản cũ có thể ghi đè bản mới hơn của người khác lần nữa.</>}
          </p>
        </>
      ),
      code: algo === 'crdt' ? 'merge:@crdt' : 'server:@dedup',
      log:
        algo === 'raw' || algo === 'lww'
          ? log.warn('resend seq=1 → server áp lần 2 (không có khoá chống trùng)')
          : log.ok('resend (alice#w1, seq=1) → đã có, chỉ trả ack'),
    },
    () => {
      s.pkts = [{ key: 'rs', at: 'a-s', text: 'resend seq1', tone: algo === 'raw' || algo === 'lww' ? 'danger' : 'ok' }];
      s.hl = ['srv'];
      s.panel = P('Gửi lại an toàn', algo === 'raw' || algo === 'lww' ? 'danger' : 'ok', [
        { text: 'UNIQUE (doc_id, client, seq) trong doc_ops: lần ghi thứ hai vi phạm ràng buộc → server biết là gửi lặp.' },
        { text: 'Client giữ thao tác trong hàng chờ cho tới khi có ack: đứt mạng lúc nào cũng không mất, không nhân đôi.' },
        { text: 'Ack phải mang seq: client bỏ đúng thao tác đã được xác nhận.', tone: 'kernel' },
      ]);
    },
  );

  r.step(
    {
      title: 'Lưu bền: op log + snapshot định kỳ',
      note: (
        <>
          <p>
            Mỗi thao tác là một dòng trong <code>doc_ops</code> (append-only, ghi rất rẻ). Mở tài liệu bằng cách đọc lại cả log thì chậm dần:
            tài liệu sửa 2 năm có thể có 3 triệu op. Nên cứ 500 op (hoặc 30 giây không ai gõ) lưu một <b>snapshot</b>; mở tài liệu = snapshot
            mới nhất + vài trăm op sau nó.
          </p>
          <p>
            Log cũ không xoá ngay: giữ đủ lâu cho client offline còn transform/đồng bộ được, và cho tính năng "lịch sử phiên bản". Snapshot
            của CRDT là state đã nén (Yjs encodeStateAsUpdate), không chỉ là văn bản.
          </p>
        </>
      ),
      code: sq('CREATE TABLE doc_ops..UNIQUE', 'SELECT rev, body..SELECT rev, op'),
      log: [log.os(`INSERT doc_ops ×${s.db.ops || 1}`), log.os('snapshot mỗi 500 op: doc_snapshots(doc-42, r500)')],
    },
    () => {
      s.pkts = [];
      s.hl = ['db'];
      s.panel = P('Postgres', 'hw', [], {
        table: {
          title: 'doc_ops (doc-42)',
          head: ['rev', 'client', 'seq', 'op'],
          rows: [
            ['1', 'alice#w1', '1', algo === 'crdt' ? 'update A12' : algo === 'lww' ? '(LWW: không có op)' : opStr(A[0])],
            [
              '2',
              'bob#w7',
              '1',
              algo === 'crdt' ? (off ? 'update B12..B16, del S7..S11' : `update ${hotBOf(cB)}`) : algo === 'lww' ? '(ghi đè toàn văn)' : off ? '10 op' : opStr(B[0]),
            ],
            ['…', '', '', ''],
            ['500', '', '', '→ doc_snapshots(rev 500, body)'],
          ],
          hl: [3],
        },
      });
      s.panel.lines = [];
    },
  );

  r.step(
    {
      title: 'Nhiều instance: người của cùng tài liệu phải gặp nhau',
      note: (
        <>
          <p>
            Có 3 instance collab. Nếu Alice vào collab-1 còn Bob vào collab-3, mỗi bên có một "server" riêng cho doc-42. Hai cách nối:
          </p>
          <ul>
            <li>
              <b>Sticky theo doc id</b> (consistent hashing hoặc bảng "doc → owner" có lease): mọi kết nối của doc-42 về collab-2. Bắt buộc
              với OT, vì cần đúng <b>một sequencer</b> gán rev. Instance chết: lease hết hạn, owner mới nạp snapshot + log, client kết nối lại
              và gửi lại hàng chờ.
            </li>
            <li>
              <b>Pub/sub</b> (Redis channel <code>doc:42</code>): ai vào instance nào cũng được, instance chuyển tiếp update qua kênh. Hợp với
              CRDT vì thứ tự nhận không quan trọng; với OT thì vẫn cần một nơi gán rev.
            </li>
          </ul>
        </>
      ),
      log: log.net('route doc-42 → collab-2 (owner lease 10s); pub/sub doc:42 cho fan-out'),
    },
    () => {
      s.hl = ['srv'];
      s.panel = P('Phân phiên tài liệu theo doc id', 'net', [], { infra: true });
      s.panel.lines = [];
    },
  );

  r.step(
    {
      title: 'Giới hạn và phân quyền trên từng thao tác',
      note: (
        <>
          <p>
            Kiểm quyền lúc kết nối chưa đủ: viewer vẫn có thể tự gửi thông điệp <code>op</code> bằng tay qua WebSocket. Server phải kiểm vai
            trò <b>trên mỗi thao tác</b>, và đóng socket ngay khi quyền bị thu hồi.
          </p>
          <p>
            Đặt giới hạn để một client lỗi không làm hỏng cả tài liệu: kích thước tài liệu (vd 1 MB), kích thước một thông điệp (64 KB), tốc độ
            (vd 50 op/giây mỗi client), số người cùng sửa (vd 100, quá thì chế độ chỉ xem). Một script dán 50 MB vào tài liệu sẽ làm mọi
            client đang mở treo, không chỉ người dán.
          </p>
        </>
      ),
      code: 'server:@auth,@limit',
      log: [log.warn('carol (viewer) gửi op → từ chối 4403'), log.warn('client x#w3: 420 op/s > 50 → throttle')],
    },
    () => {
      s.hl = ['srv'];
      s.panel = P('Bảo vệ tài liệu dùng chung', 'danger', [
        { text: 'Quyền theo tài liệu, kiểm trên mỗi op (không chỉ lúc connect); thu hồi quyền → đóng socket.', tone: 'ok' },
        { text: 'Kích thước: tài liệu ≤ 1 MB, thông điệp ≤ 64 KB, số người sửa cùng lúc ≤ 100.', tone: 'kernel' },
        { text: 'Tốc độ: ≤ 50 op/s mỗi client (token bucket), presence ≤ 10 tin/s.', tone: 'kernel' },
        { text: 'Kiểm tra hợp lệ: pos trong [0, len], rev ≤ rev hiện tại; sai → từ chối, không áp.', tone: 'danger' },
      ]);
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Kết quả với <b>{ALGO_LABEL[algo]}</b>: Alice <code>{q(finalA)}</code>, Bob <code>{q(finalB)}</code>.{' '}
            {algo === 'raw' && 'Phân kỳ: chỉ số không mang ngữ cảnh.'}
            {algo === 'lww' && "Hội tụ nhưng mất chỉnh sửa của Alice."}
            {algo === 'ot' && 'Hội tụ và giữ ý định, nhờ server xếp thứ tự và hàm transform.'}
            {algo === 'crdt' && 'Hội tụ và giữ ý định, không cần ai xếp thứ tự; trả giá bằng metadata.'}
          </p>
          <p>
            Thử đổi Inputs: <b>Thuật toán</b> = chỉ số thô với kịch bản <b>Bob offline</b> để thấy rác "HELLO!THERED"; LWW để thấy chữ mất;
            OT và CRDT với <b>cùng chèn một chỗ</b> để thấy quy tắc phá hoà cho cùng kết quả ở mọi bên.
          </p>
        </>
      ),
      log: conv ? log.ok(`kết quả: "${finalA}"`) : log.warn(`kết quả: "${finalA}" ≠ "${finalB}"`),
    },
    () => {
      s.pkts = [];
      s.hl = [];
      s.panel = P('So sánh nhanh', 'dns', [
        { text: 'chỉ số thô  : phân kỳ im lặng, không bao giờ dùng cho nhiều người sửa', tone: 'danger' },
        { text: 'LWW toàn văn: hội tụ nhưng mất chữ; chỉ dùng cho ô nhỏ, một người sửa', tone: 'danger' },
        { text: 'OT          : cần server sequencer; metadata nhẹ; offline dài khó (log phải còn)', tone: 'ok' },
        { text: 'CRDT        : không cần thứ tự, hợp offline/P2P; metadata + tombstone phình, cần nén', tone: 'ok' },
        { text: 'Backend chung: WebSocket theo doc id, op log + snapshot, presence không bền, quyền + giới hạn mỗi op', tone: 'net' },
      ]);
    },
  );

  return r.frames;
}

function hotBOf(cB: COp[]) {
  const o = cB[0];
  return o.t === 'del' ? `del ${o.id}` : `${o.it.id}↦${o.origin}`;
}

/* ================= Hiển thị ================= */

const PKT: Record<At, [number, number]> = {
  'a-s': [320, 112],
  's-a': [320, 172],
  'b-s': [640, 112],
  's-b': [640, 172],
};

function DocCells({ x, y, text, cursor, showCursor }: { x: number; y: number; text: string; cursor: number; showCursor: boolean }) {
  const W = 18;
  return (
    <g>
      {text.split('').map((ch, i) => (
        <g key={i} className="tone-app">
          <rect x={x + i * W} y={y} width={W - 2} height={26} rx={4} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.2 }} />
          <text x={x + i * W + (W - 2) / 2} y={y + 18} textAnchor="middle" className="mono" fontSize={13} fontWeight={700}>
            {ch === ' ' ? '·' : ch}
          </text>
        </g>
      ))}
      {showCursor && cursor >= 0 && (
        <g className="tone-dns">
          <line x1={x + cursor * W - 1} y1={y - 5} x2={x + cursor * W - 1} y2={y + 31} style={{ stroke: 'var(--tone)', strokeWidth: 2.5 }} />
        </g>
      )}
    </g>
  );
}

function ClientBox({ x, name, site, c, active, showCursor }: { x: number; name: string; site: string; c: Cl; active: boolean; showCursor: boolean }) {
  const pend = c.pending.length > 4 ? [...c.pending.slice(0, 3), `+${c.pending.length - 3}`] : c.pending;
  return (
    <Box x={x} y={45} w={250} h={240} title={name} sub={`site ${site} · rev r${c.rev}`} tone="app" active={active} dashed={!c.online}>
      <Pill x={150} y={10} text={c.status} tone={c.tone} solid={c.tone === 'danger'} />
      <DocCells x={10} y={52} text={c.text} cursor={c.cursor} showCursor={showCursor} />
      <text x={10} y={108} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
        chờ gửi / chờ ack
      </text>
      <Slots
        x={10}
        y={116}
        slotW={54}
        slotH={26}
        capacity={4}
        tone="muted"
        items={pend.map((p, i) => ({ id: `${name}-${i}-${p}`, text: p, tone: 'kernel' as Tone }))}
      />
      {c.hash && (
        <text x={10} y={172} className="mono" fontSize={11}>
          hash {c.hash}
        </text>
      )}
      {c.verdict && <Pill x={10} y={184} text={c.verdict} tone={c.vTone} solid />}
    </Box>
  );
}

function InfraPanel() {
  const inst = [
    { n: 'collab-1', docs: 'doc-7, doc-19', hl: false },
    { n: 'collab-2', docs: 'doc-42 (owner)', hl: true },
    { n: 'collab-3', docs: 'doc-3, doc-88', hl: false },
  ];
  return (
    <g>
      <Box x={40} y={336} w={170} h={70} title="Load balancer" sub="hash(doc id)" tone="net" />
      {inst.map((it, i) => (
        <Wire key={`w${it.n}`} from={[210, 372]} to={[335 + i * 200, 420]} tone={it.hl ? 'ok' : 'muted'} arrow="end" active={it.hl} dashed={!it.hl} />
      ))}
      {inst.map((it, i) => (
        <Box key={it.n} x={250 + i * 200} y={420} w={170} h={60} title={it.n} sub={it.docs} tone={it.hl ? 'ok' : 'muted'} active={it.hl} />
      ))}
      <Box x={660} y={330} w={250} h={58} title="Redis pub/sub" sub="kênh doc:42 (fan-out)" tone="dns" dashed />
      <text x={40} y={440} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
        OT: đúng 1 owner gán rev
      </text>
      <text x={40} y={462} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
        CRDT: nhận ở đâu cũng được
      </text>
    </g>
  );
}

function PanelView({ p }: { p: Panel }) {
  const top = 352;
  const items = p.items ?? [];
  const lineY = items.length ? 420 : top;
  return (
    <g>
      <Box x={20} y={300} w={920} h={225} title={p.title} tone={p.tone} />
      {items.length > 0 && (
        <g>
          {items.map((it, i) => {
            const W = Math.min(50, Math.floor(880 / items.length));
            const x = 36 + i * W;
            const tone: Tone = it.hot ? (it.del ? 'danger' : 'ok') : it.del ? 'muted' : 'dns';
            return (
              <g key={it.id} className={`tone-${tone}`}>
                <rect
                  x={x}
                  y={338}
                  width={W - 4}
                  height={48}
                  rx={6}
                  style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: it.hot ? 2.4 : 1.3, strokeDasharray: it.del ? '4 3' : undefined }}
                />
                <text x={x + (W - 4) / 2} y={360} textAnchor="middle" className="mono" fontSize={15} fontWeight={700} style={{ textDecoration: it.del ? 'line-through' : undefined, opacity: it.del ? 0.6 : 1 }}>
                  {it.ch === ' ' ? '·' : it.ch}
                </text>
                <text x={x + (W - 4) / 2} y={379} textAnchor="middle" className="mono" fontSize={10}>
                  {it.id}
                </text>
              </g>
            );
          })}
        </g>
      )}
      {p.lines.map((l, i) => (
        <text
          key={i}
          x={36}
          y={lineY + i * 22}
          className={`mono ${l.tone ? `tone-${l.tone} tone-text` : ''}`}
          fontSize={12}
          fontWeight={l.tone && l.tone !== 'muted' ? 600 : 400}
          style={{ whiteSpace: 'pre' }}
        >
          {l.text}
        </text>
      ))}
      {p.table && (
        <Html x={36} y={334} w={620} h={180}>
          <MiniTable title={p.table.title} tone="hw" head={p.table.head} rows={p.table.rows} highlight={p.table.hl} />
        </Html>
      )}
      {p.table && (
        <g>
          <text x={676} y={360} className="label" fontSize={14}>
            Mở tài liệu:
          </text>
          <text x={676} y={384} className="mono" fontSize={11}>
            snapshot r500 + op r501..
          </text>
          <text x={676} y={412} className="label" fontSize={14}>
            Ghi: 1 INSERT / op
          </text>
          <text x={676} y={436} className="mono" fontSize={11}>
            ~40 byte, append-only
          </text>
          <text x={676} y={464} className="label" fontSize={14}>
            Snapshot: mỗi 500 op
          </text>
          <text x={676} y={488} className="mono" fontSize={11}>
            hoặc 30 s không ai gõ
          </text>
        </g>
      )}
      {p.infra && <InfraPanel />}
    </g>
  );
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const h = (k: string) => s.hl.includes(k);
  const has = (a: At) => s.pkts.some((p) => p.at === a);
  return (
    <Stage label="Soạn thảo cộng tác: hai client, một server, op log">
      <Label x={20} y={30} size={16} weight={700}>
        doc-42 · {s.srv.mode}
      </Label>

      <Wire from={[270, 112]} to={[370, 112]} tone="app" arrow="end" active={has('a-s')} dashed={!s.alice.online} />
      <Wire from={[370, 172]} to={[270, 172]} tone="ok" arrow="end" active={has('s-a')} />
      <Wire from={[690, 112]} to={[590, 112]} tone="app" arrow="end" active={has('b-s')} dashed={!s.bob.online} />
      <Wire from={[590, 172]} to={[690, 172]} tone="ok" arrow="end" active={has('s-b')} dashed={!s.bob.online} />
      <Wire from={[480, 215]} to={[480, 230]} tone="hw" />

      <ClientBox x={20} name="Alice" site="A" c={s.alice} active={h('alice')} showCursor={s.cursors} />
      <ClientBox x={690} name="Bob" site="B" c={s.bob} active={h('bob')} showCursor={s.cursors} />

      <Box
        x={370}
        y={45}
        w={220}
        h={170}
        title={s.srv.owner}
        sub={s.srv.mode === 'relay + lưu' ? 'relay doc-42 · giữ Y.Doc' : s.srv.mode === 'last-write-wins' ? `doc-42 · bản v${s.srv.rev}` : `sequencer doc-42 · rev r${s.srv.rev}`}
        tone="kernel"
        active={h('srv')}
      >
        <text x={12} y={62} className="mono" fontSize={11}>
          {`"${s.srv.text}"`}
        </text>
        {s.srv.log.slice(-4).map((l, i) => (
          <text key={i} x={12} y={88 + i * 18} className="mono" fontSize={10.5} style={{ fill: 'var(--muted)' }}>
            {l}
          </text>
        ))}
      </Box>
      <Box x={370} y={230} w={220} h={55} title="Postgres" sub={`doc_ops ${s.db.ops} dòng · snapshot ${s.db.snap}`} tone="hw" active={h('db')} />

      <PanelView p={s.panel} />

      {s.pkts.map((p) => (
        <Packet key={p.key} x={PKT[p.at][0]} y={PKT[p.at][1]} layers={[{ text: p.text, tone: p.tone }]} />
      ))}
    </Stage>
  );
}

/* ================= Giải thích ================= */

function Explain() {
  return (
    <>
      <h2>Vì sao cần</h2>
      <p>
        Google Docs, Notion, Figma, VS Code Live Share, bảng Kanban nhiều người kéo thả: người dùng mong mọi phím gõ hiện ngay, và mọi người
        thấy cùng một tài liệu sau vài trăm ms. Cái khó không nằm ở WebSocket (xem <a href="#/lesson/websocket">WebSocket</a>,{' '}
        <a href="#/lesson/chat-realtime">Chat realtime</a>) mà ở chỗ: hai người sửa <b>đồng thời</b>, mỗi người áp thay đổi của mình trước,
        thì làm sao để cuối cùng các bản sao giống nhau mà không vứt chữ của ai.
      </p>
      <p>
        Đây là bài toán nhất quán trên dữ liệu được sao chép: mỗi trình duyệt là một replica nhận ghi (multi-leader), giống phần xung đột ghi
        trong <a href="#/lesson/cap-consistency">CAP & nhất quán</a> và <a href="#/lesson/quorum-replication">Quorum</a>, nhưng ở mức từng
        ký tự.
      </p>

      <h2>Cách hoạt động</h2>
      <h3>Operational Transformation (OT)</h3>
      <ul>
        <li>Thao tác theo chỉ số: <code>ins(pos, ch)</code>, <code>del(pos)</code>, kèm rev mà nó được tạo trên đó.</li>
        <li>Server là sequencer: gán rev tăng dần, giữ log. Thao tác đến với rev cũ được biến đổi qua mọi thao tác trong log kể từ rev đó.</li>
        <li>Client áp ngay thao tác của mình, giữ hàng chờ ack; thao tác từ server được biến đổi qua hàng chờ trước khi áp.</li>
        <li>Đúng khi hàm transform thoả TP1: áp A rồi T(B,A) bằng áp B rồi T(A,B). Có server trung tâm vẫn cần giao thức revision/pending/ack và quy tắc transform nhất quán; TP1 một mình không chứng minh một triển khai OT đầy đủ đúng.</li>
      </ul>
      <h3>CRDT cho chuỗi (RGA, YATA)</h3>
      <ul>
        <li>Mỗi ký tự có id duy nhất (site, bộ đếm Lamport). Chèn = "đặt ký tự id X ngay sau id Y". Xoá = đánh dấu tombstone.</li>
        <li>Hai chèn cùng gốc được xếp bằng một quy tắc tất định trên id, nên mọi replica xếp giống nhau.</li>
        <li>State-based CRDT có phép hợp nhất giao hoán, kết hợp, idempotent. Với operation-based CRDT cần đúng giả định giao nhận của thuật toán, thường là causal delivery hoặc buffer thao tác còn thiếu cha; id duy nhất giúp nhận lặp an toàn.</li>
        <li>Đồng bộ lại sau offline bằng state vector: mỗi bên gửi đúng phần bên kia thiếu.</li>
      </ul>

      <h2>So sánh</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Chỉ số thô</th>
            <th>LWW toàn văn</th>
            <th>OT</th>
            <th>CRDT</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Hội tụ</td>
            <td>Không</td>
            <td>Có</td>
            <td>Có</td>
            <td>Có</td>
          </tr>
          <tr>
            <td>Giữ chỉnh sửa của mọi người</td>
            <td>Không (lạc chỗ)</td>
            <td>Không (mất)</td>
            <td>Có</td>
            <td>Có</td>
          </tr>
          <tr>
            <td>Cần server xếp thứ tự</td>
            <td>-</td>
            <td>Có</td>
            <td>Có (1 sequencer / tài liệu)</td>
            <td>Không (server chỉ relay + lưu)</td>
          </tr>
          <tr>
            <td>Offline lâu</td>
            <td>Hỏng</td>
            <td>Mất dữ liệu</td>
            <td>Khó: log phải còn, transform O(n·m)</td>
            <td>Tốt</td>
          </tr>
          <tr>
            <td>Chi phí bộ nhớ</td>
            <td>Thấp</td>
            <td>Thấp</td>
            <td>Thấp (văn bản + log)</td>
            <td>Cao hơn: id + tombstone, cần nén</td>
          </tr>
          <tr>
            <td>Ví dụ</td>
            <td>-</td>
            <td>autosave form</td>
            <td>Google Docs, ShareDB, Etherpad</td>
            <td>Yjs, Automerge, Apple Notes</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp & hiểu nhầm</h2>
      <ul>
        <li>
          <b>"Dùng timestamp để xếp thứ tự là xong."</b> Đồng hồ máy khách lệch nhau hàng giây tới hàng phút, và LWW trên cả tài liệu vẫn mất
          chữ dù đồng hồ chuẩn. Xem <a href="#/lesson/clocks-ordering">Đồng hồ & thứ tự</a>.
        </li>
        <li>
          <b>"CRDT không cần server."</b> Hội tụ không cần server, nhưng vẫn cần server để lưu bền, kiểm quyền, giới hạn kích thước, và làm
          bản sao luôn online cho người đến sau.
        </li>
        <li>
          <b>OT trên nhiều instance không sticky.</b> Hai instance cùng gán rev cho doc-42 thì có hai lịch sử khác nhau. Phải có đúng một
          owner (lease) cho mỗi tài liệu.
        </li>
        <li>
          <b>Phát broadcast ngoài vùng tuần tự.</b> Gán rev trong lock nhưng gửi ra ngoài lock: r2 có thể tới client trước r1.
        </li>
        <li>
          <b>Hội tụ nhưng sai ý.</b> CRDT đảm bảo mọi bản giống nhau, không đảm bảo kết quả "hợp lý": hai người cùng sửa "color" thành "colour"
          và "colors" có thể ra "colours". Hội tụ là tính chất toán học, ý nghĩa vẫn cần người xem lại.
        </li>
        <li>
          <b>Không có checksum.</b> Phân kỳ không gây exception. Không đo thì chỉ biết khi người dùng phàn nàn.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <ul>
        <li>
          <b>Yjs</b> + <code>y-websocket</code> / Hocuspocus: server relay + lưu update vào Postgres/S3; thử <code>Y.encodeStateVector</code> và{' '}
          <code>Y.encodeStateAsUpdate</code> để xem đồng bộ theo state vector.
        </li>
        <li>
          <b>ShareDB</b> (Node, OT cho JSON): op log trong MongoDB/Postgres, snapshot riêng; pub/sub Redis giữa các instance.
        </li>
        <li>
          Figma: server là nguồn chân lý, LWW theo <b>từng thuộc tính</b> của từng đối tượng: LWW ổn khi ô ghi đè đủ nhỏ.
        </li>
        <li>
          Lưu op log và tái dựng trạng thái từ log là cùng ý tưởng với <a href="#/lesson/cqrs-event-sourcing">Event sourcing</a>; fan-out cho
          nhiều người xem giống <a href="#/lesson/live-comments">bình luận trực tiếp</a>.
        </li>
        <li>
          Metric nên có: số phiên mỗi tài liệu, op/s, độ trễ op (gửi → ack), kích thước log từ snapshot cuối, số lần lệch checksum, số lần
          client phải tải lại.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'collab-editing',
  section: 'capstone',
  order: 938,
  level: 'Senior',
  title: 'Soạn thảo cộng tác thời gian thực: OT & CRDT',
  short: 'Soạn thảo cộng tác',
  summary:
    'Hai người cùng gõ vào một tài liệu: vì sao last-write-wins làm mất chữ, Operational Transformation và CRDT hợp nhất thay đổi đồng thời, sửa offline rồi đồng bộ lại.',
  code: [
    { name: 'server', lang: 'go', source: '', variants: SERVER, caption: 'Server WebSocket: sequencer, op log, snapshot' },
    { name: 'merge', lang: 'go', source: '', variants: MERGE, caption: 'Hàm transform (OT) và integrate (CRDT)' },
    { name: 'schema.sql', lang: 'sql', source: SCHEMA, caption: 'Op log + snapshot trong PostgreSQL' },
  ],
  inputs: [
    {
      key: 'algo',
      label: 'Thuật toán',
      type: 'select',
      options: [
        { value: 'raw', label: 'Chỉ số thô (ngây thơ)' },
        { value: 'lww', label: 'Last-write-wins toàn văn' },
        { value: 'ot', label: 'Operational Transformation' },
        { value: 'crdt', label: 'CRDT (RGA/YATA)' },
      ],
      hint: 'Cách hợp nhất thao tác đồng thời',
    },
    {
      key: 'scen',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'concurrent', label: 'Chèn + xoá đồng thời' },
        { value: 'same', label: 'Cùng chèn một vị trí' },
        { value: 'offline', label: 'Bob offline 10 thao tác' },
      ],
    },
  ],
  defaults: { algo: 'ot', scen: 'concurrent' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Client · văn bản cục bộ' },
    { tone: 'kernel', label: 'Sequencer · transform · hàng chờ' },
    { tone: 'dns', label: 'CRDT id · presence' },
    { tone: 'hw', label: 'Postgres: op log + snapshot' },
    { tone: 'ok', label: 'Ack · hội tụ' },
    { tone: 'danger', label: 'Lệch · mất chữ · offline' },
  ],
};

export default lesson;
