import type { ReactNode } from 'react';
import type { CodeFile, InputValues, Lesson, LogEntry, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

interface WireFrame {
  id: string;
  lane: number;
  x: number;
  layers: PacketLayer[];
}
interface Lane {
  id: number;
  label: string;
  state: string;
  tone: Tone;
}
interface Cell {
  b: string;
  tone: Tone;
}
interface Group {
  a: number;
  b: number;
  text: string;
  tone: Tone;
}
interface ProtoV {
  title: string;
  json: string;
  jsonBytes: number;
  cells: Cell[];
  groups: Group[];
  foot: string;
}
interface CallV {
  method: string;
  kind: string;
  deadline: number;
  t: number;
  status: string | null;
  statusTone: Tone;
  sent: number;
  recv: number;
  note: string;
}
interface LbV {
  mode: 'l4' | 'l7';
  loads: number[];
  streams: number[][];
}
interface S {
  lanes: Lane[];
  wire: WireFrame[];
  cLines: { t: string; tone?: Tone }[];
  sLines: { t: string; tone?: Tone }[];
  active: ('c' | 's')[];
  proto: ProtoV | null;
  detail: { title: string; head: string[]; rows: string[][]; hl: number[]; tone: Tone } | null;
  call: CallV;
  lb: LbV | null;
}

/* ---------------- Protobuf: mã hoá thật ---------------- */

type FieldV = { no: number; name: string; v: string | number };
const hx = (n: number) => n.toString(16).padStart(2, '0');
function varint(n: number): number[] {
  const out: number[] = [];
  let v = n;
  do {
    let b = v & 0x7f;
    v = Math.floor(v / 128);
    if (v > 0) b |= 0x80;
    out.push(b);
  } while (v > 0);
  return out;
}
function encode(fields: FieldV[]): { bytes: number[]; groups: Group[] } {
  const bytes: number[] = [];
  const groups: Group[] = [];
  for (const f of fields) {
    const a = bytes.length;
    if (typeof f.v === 'string') {
      const data = [...new TextEncoder().encode(f.v)];
      bytes.push((f.no << 3) | 2, ...varint(data.length), ...data);
      groups.push({ a, b: bytes.length - 1, text: `${f.name} (#${f.no}, LEN ${data.length}) = "${f.v}"`, tone: 'app' });
    } else {
      bytes.push((f.no << 3) | 0, ...varint(f.v));
      groups.push({ a, b: bytes.length - 1, text: `${f.name} (#${f.no}) = ${f.v}`, tone: 'net' });
    }
  }
  return { bytes, groups };
}
function jsonOf(fields: FieldV[]) {
  return JSON.stringify(Object.fromEntries(fields.map((f) => [f.name, f.v])));
}
function protoView(title: string, fields: FieldV[], framed: boolean, foot: string): ProtoV {
  const { bytes, groups } = encode(fields);
  const json = jsonOf(fields);
  const cells: Cell[] = [];
  const gs: Group[] = [];
  if (framed) {
    const len = bytes.length;
    [0, (len >>> 24) & 255, (len >>> 16) & 255, (len >>> 8) & 255, len & 255].forEach((b) => cells.push({ b: hx(b), tone: 'kernel' }));
    gs.push({ a: 0, b: 4, text: `prefix: dài ${len}`, tone: 'kernel' });
  }
  const off = cells.length;
  bytes.forEach((b, i) => {
    const g = groups.find((x) => i >= x.a && i <= x.b)!;
    const isTag = i === g.a;
    cells.push({ b: hx(b), tone: isTag ? 'dns' : g.tone });
  });
  groups.forEach((g) => gs.push({ ...g, a: g.a + off, b: g.b + off }));
  return { title, json, jsonBytes: new TextEncoder().encode(json).length, cells, groups: gs, foot };
}
const msgSize = (fields: FieldV[]) => encode(fields).bytes.length;

const REQ: FieldV[] = [
  { no: 1, name: 'sku', v: 'TS-042' },
  { no: 2, name: 'warehouse', v: 7 },
];
const stockMsg = (qty: number): FieldV[] => [
  { no: 1, name: 'sku', v: 'TS-042' },
  { no: 2, name: 'qty', v: qty },
];
const SALE = (qty: number): FieldV[] => [
  { no: 1, name: 'sku', v: 'TS-042' },
  { no: 2, name: 'qty', v: qty },
];

/* ---------------- Code ---------------- */

const PROTO = `syntax = "proto3";
package shop;

service Inventory {
  rpc GetStock (StockRequest) returns (Stock);            // unary
  rpc WatchStock (StockRequest) returns (stream Stock);   // server streaming
  rpc ReportSales (stream Sale) returns (Summary);        // client streaming
  rpc Sync (stream Stock) returns (stream Stock);         // bidi streaming
}

message StockRequest {
  string sku = 1;        // số field: KHÔNG BAO GIỜ đổi hay dùng lại
  int32 warehouse = 2;
}
message Stock {
  string sku = 1;
  int32 qty = 2;
  reserved 3;            // field đã xoá: cấm dùng lại số 3
}
message Sale { string sku = 1; int32 qty = 2; }
message Summary { int32 total = 1; }
`;

const CLIENT: CodeFile['variants'] = {
  go: {
    file: 'client.go',
    source: `// client.go (grpc-go): stub sinh từ inventory.proto (protoc-gen-go-grpc)
conn, _ := grpc.NewClient("inventory:50051", grpc.WithTransportCredentials(creds))
client := pb.NewInventoryClient(conn)
ctx, cancel := context.WithTimeout(ctx, 300*time.Millisecond) // 300 ms cho CẢ call «deadline»
defer cancel()
req := &pb.StockRequest{Sku: "TS-042", Warehouse: 7}

// unary: gọi như một hàm
stock, err := client.GetStock(ctx, req) «unary»
if err != nil {
	log.Println(status.Code(err), status.Convert(err).Message()) «status»
	return
}
fmt.Println(stock.Qty) «print»

// server streaming: gửi 1, nhận nhiều
watch, _ := client.WatchStock(ctx, req) «watch»
for s, err := watch.Recv(); err == nil; s, err = watch.Recv() {
	render(s.Qty)
}

// client streaming: gửi nhiều, nhận 1
report, _ := client.ReportSales(ctx) «report»
for _, s := range sales {
	report.Send(s) «salesWrite»
}
sum, _ := report.CloseAndRecv() // half-close: END_STREAM, rồi chờ Summary «reportEnd,summary»

// bidi: hai chiều độc lập trên cùng một stream
sync, _ := client.Sync(ctx) «sync»
go func() { for r, err := sync.Recv(); err == nil; r, err = sync.Recv() { apply(r) } }()
sync.Send(localChange) «syncWrite»
`,
  },
  node: {
    file: 'client.ts',
    source: `// client.ts (@grpc/grpc-js): stub sinh từ inventory.proto
const client = new shop.Inventory("inventory:50051", creds);
const deadline = Date.now() + 300; // 300 ms cho CẢ call «deadline»

// unary: gọi như một hàm
client.getStock({ sku: "TS-042", warehouse: 7 }, { deadline }, (err, stock) => { «unary»
  if (err) return console.error(grpc.status[err.code], err.details); «status»
  console.log(stock.qty); «print»
});

// server streaming: gửi 1, nhận nhiều
const watch = client.watchStock({ sku: "TS-042", warehouse: 7 }, { deadline }); «watch»
watch.on("data", (stock) => render(stock.qty));

// client streaming: gửi nhiều, nhận 1
const report = client.reportSales({ deadline }, (err, sum) => log(sum.total)); «report,summary»
sales.forEach((s) => report.write(s)); «salesWrite»
report.end(); // half-close: END_STREAM «reportEnd»

// bidi: hai chiều độc lập trên cùng một stream
const sync = client.sync({ deadline }); «sync»
sync.on("data", (remote) => apply(remote));
sync.write(localChange); «syncWrite»
`,
  },
  java: {
    file: 'InventoryClient.java',
    source: `// InventoryClient.java (grpc-java): stub sinh từ inventory.proto
var channel = ManagedChannelBuilder.forTarget("inventory:50051").useTransportSecurity().build();
var stub = InventoryGrpc.newBlockingStub(channel)
    .withDeadlineAfter(300, TimeUnit.MILLISECONDS); // 300 ms cho CẢ call «deadline»
var async = InventoryGrpc.newStub(channel).withDeadlineAfter(300, TimeUnit.MILLISECONDS);
var req = StockRequest.newBuilder().setSku("TS-042").setWarehouse(7).build();

// unary: gọi như một hàm
try {
  Stock stock = stub.getStock(req); «unary»
  System.out.println(stock.getQty()); «print»
} catch (StatusRuntimeException e) {
  System.err.println(e.getStatus().getCode() + " " + e.getStatus().getDescription()); «status»
}

// server streaming: gửi 1, nhận nhiều
stub.watchStock(req).forEachRemaining(s -> render(s.getQty())); «watch»

// client streaming: gửi nhiều, nhận 1 (observer(): helper tạo StreamObserver)
StreamObserver<Sale> report = async.reportSales(observer(sum -> log(sum.getTotal()))); «report,summary»
sales.forEach(report::onNext); «salesWrite»
report.onCompleted(); // half-close: END_STREAM «reportEnd»

// bidi: hai chiều độc lập trên cùng một stream
StreamObserver<Stock> sync = async.sync(observer(remote -> apply(remote))); «sync»
sync.onNext(localChange); «syncWrite»
`,
  },
  csharp: {
    file: 'Client.cs',
    source: `// Client.cs (Grpc.Net.Client): stub sinh từ inventory.proto (Grpc.Tools)
using var channel = GrpcChannel.ForAddress("https://inventory:50051");
var client = new Inventory.InventoryClient(channel);
var deadline = DateTime.UtcNow.AddMilliseconds(300); // 300 ms cho CẢ call «deadline»
var req = new StockRequest { Sku = "TS-042", Warehouse = 7 };

// unary: gọi như một hàm
try {
    var stock = await client.GetStockAsync(req, deadline: deadline); «unary»
    Console.WriteLine(stock.Qty); «print»
} catch (RpcException e) {
    Console.Error.WriteLine($"{e.StatusCode} {e.Status.Detail}"); «status»
}

// server streaming: gửi 1, nhận nhiều
using var watch = client.WatchStock(req, deadline: deadline); «watch»
await foreach (var s in watch.ResponseStream.ReadAllAsync()) Render(s.Qty);

// client streaming: gửi nhiều, nhận 1
using var report = client.ReportSales(deadline: deadline); «report»
foreach (var s in sales) await report.RequestStream.WriteAsync(s); «salesWrite»
await report.RequestStream.CompleteAsync(); // half-close: END_STREAM «reportEnd»
Console.WriteLine((await report).Total); «summary»

// bidi: hai chiều độc lập trên cùng một stream
using var sync = client.Sync(deadline: deadline); «sync»
_ = Task.Run(async () => { await foreach (var r in sync.ResponseStream.ReadAllAsync()) Apply(r); });
await sync.RequestStream.WriteAsync(localChange); «syncWrite»
`,
  },
  rust: {
    file: 'client.rs',
    source: `// client.rs (tonic): stub sinh từ inventory.proto (tonic-build)
let mut client = InventoryClient::connect("https://inventory:50051").await?;
let req = || {
    let mut r = Request::new(StockRequest { sku: "TS-042".into(), warehouse: 7 });
    r.set_timeout(Duration::from_millis(300)); // 300 ms cho CẢ call «deadline»
    r
};

// unary: gọi như một hàm
match client.get_stock(req()).await { «unary»
    Ok(stock) => println!("{}", stock.into_inner().qty), «print»
    Err(st) => eprintln!("{:?} {}", st.code(), st.message()), «status»
}

// server streaming: gửi 1, nhận nhiều
let mut watch = client.watch_stock(req()).await?.into_inner(); «watch»
while let Some(s) = watch.message().await? { render(s.qty); }

// client streaming: gửi nhiều, nhận 1
let (tx, rx) = mpsc::channel(8);
let call = client.report_sales(ReceiverStream::new(rx)); «report»
for s in sales { tx.send(s).await?; } «salesWrite»
drop(tx); // hết stream = half-close: END_STREAM «reportEnd»
let sum = call.await?.into_inner(); «summary»

// bidi: hai chiều độc lập trên cùng một stream
let (tx, rx) = mpsc::channel(8);
tx.send(local_change).await?; «syncWrite»
let mut sync = client.sync(ReceiverStream::new(rx)).await?.into_inner(); «sync»
while let Some(remote) = sync.message().await? { apply(remote); }
`,
  },
};

const SERVER: CodeFile['variants'] = {
  go: {
    file: 'server.go',
    source: `// server.go (grpc-go): handler cho từng RPC
type inventory struct{ pb.UnimplementedInventoryServer }

func (inventory) GetStock(ctx context.Context, r *pb.StockRequest) (*pb.Stock, error) {
	// ctx mang deadline từ header grpc-timeout → truyền tiếp xuống DB
	qty, err := db.Stock(ctx, r.Sku) «db»
	return &pb.Stock{Sku: r.Sku, Qty: qty}, err // trailers: grpc-status 0 «reply»
}
func (inventory) WatchStock(r *pb.StockRequest, s pb.Inventory_WatchStockServer) error {
	for qty := range feed.Watch(s.Context(), r.Sku) { // dừng khi ctx bị huỷ
		s.Send(&pb.Stock{Sku: r.Sku, Qty: qty}) «push»
	}
	return s.Context().Err() // client huỷ / hết deadline «cancelled»
}
func (inventory) ReportSales(s pb.Inventory_ReportSalesServer) error {
	var total int32
	for {
		sale, err := s.Recv()
		if err == io.EOF { // client đã half-close «sumEnd»
			return s.SendAndClose(&pb.Summary{Total: total}) «sumEnd»
		} else if err != nil {
			return err
		}
		total += sale.Qty
	}
}
func (inventory) Sync(s pb.Inventory_SyncServer) error {
	for {
		c, err := s.Recv()
		if err != nil {
			return nil // io.EOF: client half-close → trailers grpc-status 0 «bidiEnd»
		}
		s.Send(merge(c)) // đọc và ghi đan xen «bidi»
	}
}
`,
  },
  node: {
    file: 'server.ts',
    source: `// server.ts (@grpc/grpc-js): handler cho từng RPC
server.addService(shop.Inventory.service, {
  async getStock(call, callback) {
    // deadline client gửi qua header grpc-timeout → truyền tiếp xuống DB
    const qty = await db.stock(call.request.sku, { deadline: call.getDeadline() }); «db»
    callback(null, { sku: call.request.sku, qty }); // trailers: grpc-status 0 «reply»
  },
  watchStock(call) {
    const off = feed.on(call.request.sku, (qty) => call.write({ sku: call.request.sku, qty })); «push»
    call.on("cancelled", off); // client huỷ / hết deadline «cancelled»
  },
  reportSales(call, callback) {
    let total = 0;
    call.on("data", (sale) => (total += sale.qty));
    call.on("end", () => callback(null, { total })); // client đã half-close «sumEnd»
  },
  sync(call) {
    call.on("data", (c) => call.write(merge(c))); // đọc và ghi đan xen «bidi»
    call.on("end", () => call.end()); «bidiEnd»
  },
});
server.bindAsync("0.0.0.0:50051", serverCreds, () => {});
`,
  },
  java: {
    file: 'InventoryService.java',
    source: `// InventoryService.java (Spring gRPC / grpc-java): handler cho từng RPC
@Service
class InventoryService extends InventoryGrpc.InventoryImplBase {
  @Override public void getStock(StockRequest r, StreamObserver<Stock> out) {
    // Context.current() mang deadline từ grpc-timeout → truyền tiếp xuống DB
    int qty = db.stock(r.getSku(), Context.current().getDeadline()); «db»
    out.onNext(Stock.newBuilder().setSku(r.getSku()).setQty(qty).build()); «reply»
    out.onCompleted(); // trailers: grpc-status 0 «reply»
  }
  @Override public void watchStock(StockRequest r, StreamObserver<Stock> out) {
    var sub = feed.on(r.getSku(), qty -> out.onNext(stock(r.getSku(), qty))); «push»
    ((ServerCallStreamObserver<Stock>) out).setOnCancelHandler(sub::close); // client huỷ / hết deadline «cancelled»
  }
  @Override public StreamObserver<Sale> reportSales(StreamObserver<Summary> out) {
    return new StreamObserver<>() {
      int total = 0;
      public void onNext(Sale s) { total += s.getQty(); }
      public void onError(Throwable t) {}
      public void onCompleted() { // client đã half-close «sumEnd»
        out.onNext(Summary.newBuilder().setTotal(total).build()); out.onCompleted(); «sumEnd»
      }
    };
  }
  @Override public StreamObserver<Stock> sync(StreamObserver<Stock> out) {
    return new StreamObserver<>() {
      public void onNext(Stock c) { out.onNext(merge(c)); } // đọc và ghi đan xen «bidi»
      public void onError(Throwable t) {}
      public void onCompleted() { out.onCompleted(); } «bidiEnd»
    };
  }
}
`,
  },
  csharp: {
    file: 'InventoryService.cs',
    source: `// InventoryService.cs (Grpc.AspNetCore): handler cho từng RPC
public class InventoryService(Db db, Feed feed) : Inventory.InventoryBase
{
    public override async Task<Stock> GetStock(StockRequest r, ServerCallContext ctx)
    {
        // ctx.CancellationToken bị huỷ khi hết grpc-timeout → truyền tiếp xuống DB
        var qty = await db.StockAsync(r.Sku, ctx.CancellationToken); «db»
        return new Stock { Sku = r.Sku, Qty = qty }; // trailers: grpc-status 0 «reply»
    }
    public override async Task WatchStock(StockRequest r, IServerStreamWriter<Stock> res, ServerCallContext ctx)
    {
        // vòng lặp dừng khi client huỷ / hết deadline «cancelled»
        await foreach (var qty in feed.Watch(r.Sku, ctx.CancellationToken)) «cancelled»
            await res.WriteAsync(new Stock { Sku = r.Sku, Qty = qty }); «push»
    }
    public override async Task<Summary> ReportSales(IAsyncStreamReader<Sale> sales, ServerCallContext ctx)
    {
        var total = 0;
        await foreach (var s in sales.ReadAllAsync()) total += s.Qty;
        return new Summary { Total = total }; // client đã half-close «sumEnd»
    }
    public override async Task Sync(IAsyncStreamReader<Stock> inbox, IServerStreamWriter<Stock> outbox, ServerCallContext ctx)
    {
        await foreach (var c in inbox.ReadAllAsync())
            await outbox.WriteAsync(Merge(c)); // đọc và ghi đan xen «bidi»
    } // client half-close → hết vòng lặp → trailers grpc-status 0 «bidiEnd»
}
`,
  },
  rust: {
    file: 'server.rs',
    source: `// server.rs (tonic): handler cho từng RPC
#[tonic::async_trait]
impl Inventory for InventorySvc {
    async fn get_stock(&self, req: Request<StockRequest>) -> Result<Response<Stock>, Status> {
        // hết grpc-timeout: tonic drop future này → truy vấn DB bị huỷ theo
        let r = req.into_inner();
        let qty = self.db.stock(&r.sku).await?; «db»
        Ok(Response::new(Stock { sku: r.sku, qty })) // trailers: grpc-status 0 «reply»
    }
    type WatchStockStream = ReceiverStream<Result<Stock, Status>>;
    async fn watch_stock(&self, req: Request<StockRequest>) -> Result<Response<Self::WatchStockStream>, Status> {
        let (tx, rx) = mpsc::channel(16);
        let sku = req.into_inner().sku;
        let mut updates = self.feed.watch(&sku);
        tokio::spawn(async move {
            while let Some(qty) = updates.recv().await {
                if tx.send(Ok(Stock { sku: sku.clone(), qty })).await.is_err() { «push»
                    break; // client huỷ / hết deadline: rx bị drop «cancelled»
                }
            }
        });
        Ok(Response::new(ReceiverStream::new(rx)))
    }
    async fn report_sales(&self, req: Request<Streaming<Sale>>) -> Result<Response<Summary>, Status> {
        let (mut sales, mut total) = (req.into_inner(), 0);
        while let Some(s) = sales.message().await? { total += s.qty; }
        Ok(Response::new(Summary { total })) // client đã half-close «sumEnd»
    }
    type SyncStream = Pin<Box<dyn Stream<Item = Result<Stock, Status>> + Send>>;
    async fn sync(&self, req: Request<Streaming<Stock>>) -> Result<Response<Self::SyncStream>, Status> {
        let out = req.into_inner().map(|c| c.map(merge)); // đọc và ghi đan xen «bidi»
        Ok(Response::new(Box::pin(out))) // client half-close → hết stream → trailers grpc-status 0 «bidiEnd»
    }
}
`,
  },
};

const SRC: Record<string, string> = { 'inventory.proto': PROTO };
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
  const i = lines.findIndex((l) => l.includes(a)) + 1;
  const j = lines.findIndex((l) => l.includes(b)) + 1;
  return `${file}:${i}-${j}`;
}

/* ---------------- Kịch bản ---------------- */

type Kind = 'unary' | 'server' | 'client' | 'bidi';
const KIND: Record<Kind, { method: string; label: string; rpcLine: string; anchor: string }> = {
  unary: { method: 'GetStock', label: 'unary', rpcLine: 'rpc GetStock', anchor: '@unary' },
  server: { method: 'WatchStock', label: 'server streaming', rpcLine: 'rpc WatchStock', anchor: '@watch' },
  client: { method: 'ReportSales', label: 'client streaming', rpcLine: 'rpc ReportSales', anchor: '@report' },
  bidi: { method: 'Sync', label: 'bidi streaming', rpcLine: 'rpc Sync', anchor: '@sync' },
};

const DEADLINE = 300;
const OW = 10;

function build(inputs: InputValues) {
  const raw = String(inputs.call ?? 'unary');
  const kind: Kind = raw === 'server' || raw === 'client' || raw === 'bidi' ? raw : 'unary';
  const slow = inputs.slow === true;
  const K = KIND[kind];

  const r = recorder<S>({
    lanes: [],
    wire: [],
    cLines: [{ t: 'stub Inventory' }, { t: 'kết nối HTTP/2: sẵn sàng' }],
    sLines: [{ t: 'Inventory handlers' }, { t: slow ? 'DB: đang chậm ~400 ms' : 'DB: bình thường ~20 ms', tone: slow ? 'danger' : undefined }],
    active: [],
    proto: null,
    detail: null,
    call: { method: K.method, kind: K.label, deadline: DEADLINE, t: 0, status: null, statusTone: 'muted', sent: 0, recv: 0, note: 'chưa gọi' },
    lb: null,
  });
  const s = r.state;
  const step = (o: { title: string; note: ReactNode; code?: string; log?: LogEntry | LogEntry[] }, m?: () => void) => r.step(o, m ? () => m() : undefined);
  let fid = 0;
  const fr = (lane: number, x: number, layers: PacketLayer[]): WireFrame => ({ id: `f${fid++}`, lane, x, layers });
  const C2S = [440, 600];
  const S2C = [600, 440];
  const HDR = (txt: string): PacketLayer[] => [
    { text: 'HEADERS', tone: 'dns' },
    { text: txt, tone: 'app' },
  ];
  const DATA = (n: number, end = false): PacketLayer[] => [
    { text: 'DATA', tone: 'net' },
    { text: `${n + 5} B${end ? ' END' : ''}`, tone: 'app' },
  ];
  const TRAILER = (code: string, tone: Tone): PacketLayer[] => [
    { text: 'HEADERS END', tone: 'dns' },
    { text: code, tone },
  ];
  const setLane = (state: string, tone: Tone) => {
    s.lanes = s.lanes.map((l) => (l.id === 1 ? { ...l, state, tone } : l));
  };
  const reqHeaders = (): string[][] => [
    [':method / :scheme', 'POST · http'],
    [':path', `/shop.Inventory/${K.method}`],
    ['content-type', 'application/grpc'],
    ['te', 'trailers'],
    ['grpc-timeout', `${DEADLINE}m  (= ${DEADLINE} ms)`],
  ];
  const firstMsg = kind === 'client' ? SALE(2) : kind === 'bidi' ? stockMsg(150) : REQ;
  const firstName = kind === 'client' ? 'Sale' : kind === 'bidi' ? 'Stock' : 'StockRequest';

  /* ---- Chung: hợp đồng, mã hoá, đóng khung, mở stream ---- */
  step(
    {
      title: `Hợp đồng trước: inventory.proto · ${K.method} (${K.label})`,
      note: (
        <>
          <p>
            gRPC bắt đầu bằng một file <code>.proto</code>: khai báo service, các method và kiểu message. Đây là <b>hợp đồng</b> giữa client và server, viết một lần,
            sinh code cho mọi ngôn ngữ (<code>protoc</code>). Không ai phải đoán JSON có trường gì, kiểu gì.
          </p>
          <p>
            Bài này theo dõi method <code>{K.method}</code>, kiểu <b>{K.label}</b>
            {slow ? '. Ở phía server, DB đang chậm khoảng 400 ms trong khi client chỉ cho phép 300 ms.' : '.'}
          </p>
        </>
      ),
      code: at('inventory.proto', K.rpcLine),
      log: log.app(`rpc ${K.method}: ${K.label}`),
    },
    () => {
      s.active = [];
    },
  );
  step(
    {
      title: 'Code sinh ra: gọi từ xa như gọi hàm',
      note: (
        <p>
          Từ file proto, <code>protoc</code> (hoặc loader động như <code>@grpc/proto-loader</code>) sinh ra <b>stub</b> phía client và khung <b>service</b> phía server.
          Client gọi <code>{K.method}(…)</code> trên stub như một hàm bình thường; thư viện lo mã hoá, gửi qua HTTP/2, đợi kết quả, ánh xạ lỗi. Server chỉ việc
          viết handler.
        </p>
      ),
      code: `client:${K.anchor}`,
    },
    () => {
      s.active = ['c'];
      s.cLines = [{ t: `stub.${K.method[0].toLowerCase() + K.method.slice(1)}()` }, { t: 'kết nối HTTP/2: sẵn sàng' }];
    },
  );
  step(
    {
      title: `Mã hoá ${firstName}: protobuf ${msgSize(firstMsg)} B vs JSON ${new TextEncoder().encode(jsonOf(firstMsg)).length} B`,
      note: (
        <>
          <p>
            Message đầu tiên của call được mã hoá bằng <b>Protocol Buffers</b>. JSON phải mang <b>tên</b> từng trường (<code>"sku"</code>, <code>"warehouse"</code>) và
            số dạng chữ. Protobuf chỉ mang <b>số thứ tự field</b> và giá trị nhị phân: nhỏ hơn khoảng 3 lần, parse nhanh hơn nhiều (không phải đọc chuỗi).
          </p>
          <p className="muted">Đổi lại, mắt người không đọc được: cần file .proto (hoặc server reflection) để giải mã.</p>
        </>
      ),
      code: kind === 'client' ? at('inventory.proto', 'message Sale') : kind === 'bidi' ? range('inventory.proto', 'message Stock {', 'int32 qty = 2;') : range('inventory.proto', 'message StockRequest', 'int32 warehouse = 2'),
      log: log.app(`${firstName}: ${jsonOf(firstMsg)}`),
    },
    () => {
      s.proto = protoView(`${firstName} trên dây`, firstMsg, false, 'Mỗi field = tag (số field + wire type) + giá trị. Không có tên trường.');
    },
  );
  const tagNote = firstMsg[1].v as number;
  step(
    {
      title: 'Đọc từng byte: tag, độ dài, varint',
      note: (
        <>
          <p>
            Byte <code>0a</code> = <code>(1 &lt;&lt; 3) | 2</code>: field số <b>1</b>, wire type <b>2</b> (LEN: theo sau là độ dài rồi dữ liệu). <code>06</code> là độ
            dài, 6 byte sau là chuỗi UTF-8 <code>TS-042</code>.
          </p>
          <p>
            Byte <code>10</code> = <code>(2 &lt;&lt; 3) | 0</code>: field số <b>2</b>, wire type 0 (<b>varint</b>). Varint dùng 7 bit mỗi byte, bit cao = "còn byte
            sau": số {tagNote} mã hoá thành <code>{varint(tagNote).map(hx).join(' ')}</code>
            {tagNote >= 128 ? ' (hai byte, vì lớn hơn 127)' : ' (một byte)'}. Số nhỏ tốn ít byte.
          </p>
          <p className="muted">
            Proto3 không gửi field có giá trị mặc định (0, chuỗi rỗng): bên nhận thiếu field thì hiểu là mặc định. Field lạ (số chưa biết) thì bỏ qua: nhờ vậy thêm
            field mới không làm hỏng client cũ.
          </p>
        </>
      ),
      code: kind === 'unary' || kind === 'server' ? at('inventory.proto', 'KHÔNG BAO GIỜ') : at('inventory.proto', 'int32 qty = 2;'),
    },
    () => {
      s.proto = { ...s.proto!, foot: `0a = (1<<3)|2: field 1, LEN · 10 = (2<<3)|0: field 2, varint · ${tagNote} = ${varint(tagNote).map(hx).join(' ')}` };
    },
  );
  step(
    {
      title: 'Đóng khung gRPC: thêm 5 byte phía trước',
      note: (
        <p>
          Mỗi message gRPC trên dây có <b>5 byte prefix</b>: 1 byte "có nén không" và 4 byte độ dài (big-endian). Nhờ vậy nhiều message nối đuôi nhau trong một stream
          vẫn tách được: đây chính là <b>framing</b> mà TCP thuần không có. Tổng: {msgSize(firstMsg) + 5} byte.
        </p>
      ),
    },
    () => {
      s.proto = protoView(`${firstName} đã đóng khung gRPC`, firstMsg, true, `Message dài ${msgSize(firstMsg)} B → prefix 00 00 00 00 ${hx(msgSize(firstMsg))}`);
    },
  );
  step(
    {
      title: 'Mở stream 1 trên kết nối HTTP/2: HEADERS',
      note: (
        <>
          <p>
            gRPC chạy trên <b>HTTP/2</b>. Kết nối TCP (và TLS) tới server đã có sẵn từ trước và được dùng chung. <b>Mỗi call là một stream</b>: client mở stream mới (id
            lẻ: 1, 3, 5…) bằng frame <b>HEADERS</b>. Method gọi nằm trong <code>:path</code>: <code>/shop.Inventory/{K.method}</code>.
          </p>
          <p>
            Deadline đi theo header <code>grpc-timeout: {DEADLINE}m</code> (m = mili giây). Server biết client còn kiên nhẫn bao lâu, và có thể truyền tiếp xuống các
            service sau.
          </p>
        </>
      ),
      code: 'client:@deadline',
      log: log.net(`→ HEADERS stream=1 :path=/shop.Inventory/${K.method} grpc-timeout=${DEADLINE}m`),
    },
    () => {
      s.lanes = [{ id: 1, label: 'stream 1', state: 'open', tone: 'app' }];
      s.wire = [fr(1, C2S[0], HDR(K.method))];
      s.detail = { title: 'Frame HEADERS (stream 1)', head: ['Header', 'Giá trị'], rows: reqHeaders(), hl: [1, 4], tone: 'dns' };
      s.call = { ...s.call, note: 'stream 1 đã mở' };
      s.active = ['c'];
    },
  );

  let t = 0;
  const callT = (tt: number) => {
    t = tt;
    s.call = { ...s.call, t };
  };
  const dataDetail = (name: string, fields: FieldV[], end: boolean, dir: string) => ({
    title: `Frame DATA ${dir} (stream 1)`,
    head: ['Phần', 'Giá trị'],
    rows: [
      ['flags', end ? 'END_STREAM (bên gửi đã xong)' : '(stream còn mở)'],
      ['prefix', `nén=0, dài=${msgSize(fields)}`],
      ['message', `${name} ${jsonOf(fields)}`],
    ],
    hl: [0],
    tone: 'net' as Tone,
  });
  const trailers = (code: string, msg: string) => ({
    title: 'Trailers (HEADERS + END_STREAM)',
    head: ['Header', 'Giá trị'],
    rows: [
      ['grpc-status', code],
      ['grpc-message', msg],
    ],
    hl: [0],
    tone: (code === '0' ? 'ok' : 'danger') as Tone,
  });

  /** Hết deadline: client huỷ, RST_STREAM. */
  const deadlineHit = (got: string) => {
    step(
      {
        title: `t=${DEADLINE} ms: hết deadline → DEADLINE_EXCEEDED`,
        note: (
          <>
            <p>
              Đã {DEADLINE} ms mà server chưa xong ({got}). Thư viện gRPC phía client <b>tự</b> kết thúc call với status <b>4 DEADLINE_EXCEEDED</b>, không cần server
              trả lời, và gửi frame <b>RST_STREAM (CANCEL)</b> để báo server dừng. Kết nối HTTP/2 vẫn sống, chỉ stream 1 bị huỷ.
            </p>
            <p>
              Phía server, call được đánh dấu huỷ (Go: <code>ctx.Done()</code>, Node: sự kiện <code>"cancelled"</code>, .NET: <code>CancellationToken</code>). Vì deadline đã được <b>truyền xuống DB</b>, truy vấn đang
              chạy cũng bị huỷ thay vì chạy tiếp cho một người không còn chờ.
            </p>
          </>
        ),
        code: 'client:@status',
        log: [log.warn(`client: DEADLINE_EXCEEDED sau ${DEADLINE} ms`), log.net('→ RST_STREAM stream=1 CANCEL')],
      },
      () => {
        callT(DEADLINE);
        s.wire = [fr(1, C2S[0], [{ text: 'RST_STREAM', tone: 'danger' }, { text: 'CANCEL', tone: 'danger' }])];
        s.call = { ...s.call, status: '4 DEADLINE_EXCEEDED', statusTone: 'danger', note: 'client đã bỏ cuộc' };
        setLane('huỷ (RST_STREAM)', 'danger');
        s.detail = {
          title: 'Kết thúc call phía client',
          head: ['', ''],
          rows: [
            ['status', '4 DEADLINE_EXCEEDED'],
            ['frame gửi đi', 'RST_STREAM error=CANCEL'],
            ['server', 'call bị huỷ (ctx / CancellationToken)'],
            ['DB', 'truy vấn bị huỷ (deadline truyền xuống)'],
          ],
          hl: [0],
          tone: 'danger',
        };
        s.sLines = [{ t: 'Inventory handlers' }, { t: 'cancelled → dừng DB', tone: 'danger' }];
        s.active = ['c', 's'];
      },
    );
    step(
      {
        title: 'Retry? Cẩn thận',
        note: (
          <p>
            DEADLINE_EXCEEDED không cho biết server <b>đã làm xong hay chưa</b>. Đọc dữ liệu thì retry được; ghi dữ liệu thì chỉ retry khi method idempotent (hoặc có
            idempotency key). Và đừng retry ngay với cùng deadline ngắn khi DB đang chậm: mỗi lần retry thêm tải cho chính DB đó (retry storm).
          </p>
        ),
        log: log.warn('retry chỉ khi idempotent + có backoff'),
      },
      () => {
        s.wire = [];
      },
    );
  };

  /* ---- Theo từng kiểu call ---- */
  if (kind === 'unary') {
    step(
      {
        title: 'DATA: message request, END_STREAM',
        note: (
          <p>
            Frame <b>DATA</b> mang 15 byte (5 prefix + 10 protobuf) và cờ <b>END_STREAM</b>: client đã gửi xong phía mình (half-close). Unary nghĩa là đúng một message
            mỗi chiều.
          </p>
        ),
        code: 'client:@unary',
        log: log.net('→ DATA stream=1 15 B END_STREAM'),
      },
      () => {
        s.wire = [fr(1, C2S[1], DATA(msgSize(REQ), true))];
        s.detail = dataDetail('StockRequest', REQ, true, 'client → server');
        s.call = { ...s.call, sent: 1, note: 'đã gửi request' };
        setLane('half-closed (client)', 'app');
      },
    );
    step(
      {
        title: `t=${OW} ms: server nhận, route theo :path, gọi handler`,
        note: (
          <>
            <p>
              Server đọc <code>:path</code> → handler <code>getStock</code>, giải mã protobuf thành object. Nó tính deadline của riêng mình từ <code>grpc-timeout</code>:
              còn khoảng {DEADLINE - OW} ms.
            </p>
            <p>
              Handler gọi DB và <b>truyền deadline xuống</b> (Go: <code>ctx</code>, Node: <code>call.getDeadline()</code>, .NET: <code>CancellationToken</code>): mỗi chặng sau chỉ được dùng phần thời gian còn lại, không phải một
              timeout cố định mới.
            </p>
          </>
        ),
        code: 'server:@db',
        log: log.app(`server: getStock(sku=TS-042), deadline còn ${DEADLINE - OW} ms`),
      },
      () => {
        callT(OW);
        s.wire = [];
        s.active = ['s'];
        s.sLines = [{ t: 'getStock(TS-042)' }, { t: `→ DB, deadline còn ${DEADLINE - OW} ms`, tone: slow ? 'danger' : 'kernel' }];
      },
    );
    if (slow) deadlineHit('DB vẫn đang chạy');
    else {
      step(
        {
          title: 't=40 ms: response HEADERS + DATA (Stock 11 B)',
          note: (
            <>
              <p>
                DB trả qty = 150 sau 30 ms. Server gửi frame <b>HEADERS</b> (<code>:status 200</code>) rồi <b>DATA</b> mang message <code>Stock</code>. Chú ý qty = 150 &gt;
                127 nên varint cần 2 byte: <code>96 01</code>.
              </p>
            </>
          ),
          code: 'server:@reply',
          log: log.net('← HEADERS :status 200 · DATA 16 B'),
        },
        () => {
          callT(40);
          s.wire = [fr(1, S2C[1], HDR('200')), fr(1, S2C[0], DATA(msgSize(stockMsg(150))))];
          s.proto = protoView('Stock (response) đã đóng khung', stockMsg(150), true, '150 = 1001 0110 → varint 96 01 (7 bit thấp trước, bit cao = còn tiếp)');
          s.detail = dataDetail('Stock', stockMsg(150), false, 'server → client');
          s.active = ['s'];
          s.sLines = [{ t: 'getStock(TS-042)' }, { t: 'DB: qty = 150 (30 ms)', tone: 'ok' }];
        },
      );
      step(
        {
          title: 'Trailers: grpc-status 0 (OK)',
          note: (
            <>
              <p>
                Kết quả của call nằm trong <b>trailers</b>: một frame HEADERS cuối cùng với END_STREAM, mang <code>grpc-status: 0</code>. HTTP status luôn là 200 kể cả khi
                call lỗi; lỗi thật nằm ở <code>grpc-status</code> và <code>grpc-message</code>.
              </p>
              <p className="muted">
                Đây là lý do gRPC cần HTTP/2 end-to-end và proxy phải hỗ trợ trailers. Trình duyệt không cho JavaScript đọc trailers, nên web phải dùng gRPC-Web qua một
                proxy (Envoy).
              </p>
            </>
          ),
          code: 'server:@reply',
          log: log.net('← HEADERS(trailers) grpc-status=0 END_STREAM'),
        },
        () => {
          s.wire = [fr(1, S2C[1], TRAILER('grpc-status 0', 'ok'))];
          s.detail = trailers('0', '(rỗng)');
          setLane('closed', 'ok');
        },
      );
      step(
        {
          title: 't=50 ms: client nhận stock.qty = 150',
          note: (
            <p>
              Client giải mã, lời gọi trả về <code>stock.qty = 150</code>. Tổng 50 ms: 1 RTT + 30 ms DB. Không có bắt tay TCP/TLS vì kết nối HTTP/2 được dùng lại cho
              mọi call.
            </p>
          ),
          code: 'client:@print',
          log: log.ok('GetStock OK: qty=150 · 50 ms'),
        },
        () => {
          callT(50);
          s.wire = [];
          s.call = { ...s.call, recv: 1, status: '0 OK', statusTone: 'ok', note: 'xong' };
          s.active = ['c'];
        },
      );
      step(
        {
          title: 'Nhiều call song song trên MỘT kết nối',
          note: (
            <>
              <p>
                Gọi thêm 3 lần <code>getStock</code> cùng lúc: chúng thành stream 3, 5, 7. Frame của các stream <b>đan xen</b> trên cùng kết nối TCP, không cái nào phải chờ
                cái nào xong (khác HTTP/1.1 phải mở nhiều kết nối).
              </p>
              <p className="muted">Mặt trái: tất cả vẫn đi chung một TCP, mất một gói thì mọi stream đều chờ gửi lại (head-of-line blocking ở tầng TCP).</p>
            </>
          ),
          code: 'client:@unary',
          log: log.net('stream 3, 5, 7 chạy song song'),
        },
        () => {
          s.lanes = [
            { id: 1, label: 'stream 1', state: 'closed', tone: 'ok' },
            { id: 3, label: 'stream 3', state: 'open', tone: 'app' },
            { id: 5, label: 'stream 5', state: 'open', tone: 'app' },
            { id: 7, label: 'stream 7', state: 'open', tone: 'app' },
          ];
          s.wire = [fr(3, 380, HDR('GetStock')), fr(5, 520, DATA(10, true)), fr(7, 440, HDR('GetStock')), fr(3, 600, DATA(10, true))];
        },
      );
    }
  }

  if (kind === 'server') {
    step(
      {
        title: 'DATA: một request, END_STREAM',
        note: (
          <p>
            Client gửi đúng một <code>StockRequest</code> và half-close (END_STREAM). Từ đây chỉ còn chiều server → client: server sẽ đẩy <b>nhiều</b> message
            <code> Stock</code> mỗi khi tồn kho thay đổi.
          </p>
        ),
        code: 'client:@watch',
        log: log.net('→ DATA stream=1 15 B END_STREAM'),
      },
      () => {
        s.wire = [fr(1, C2S[1], DATA(msgSize(REQ), true))];
        s.detail = dataDetail('StockRequest', REQ, true, 'client → server');
        s.call = { ...s.call, sent: 1, note: 'chờ các message' };
        setLane('half-closed (client)', 'app');
      },
    );
    const qtys = [150, 149, 147];
    qtys.forEach((q, i) => {
      const tt = OW + 10 + i * (slow ? 400 : 50);
      if (slow && tt > DEADLINE) return;
      step(
        {
          title: i === 0 ? `t=${tt} ms: HEADERS + DATA #1 (qty ${q})` : `t=${tt} ms: DATA #${i + 1} (qty ${q})`,
          note:
            i === 0 ? (
              <p>
                Server gửi HEADERS rồi message đầu tiên. Stream <b>vẫn mở</b>: không có trailers, client tiếp tục đọc từ stream (vòng <code>Recv()</code> / sự kiện <code>"data"</code>). Mỗi message có 5
                byte prefix riêng nên client tách được từng cái dù chúng tới dồn trong một gói TCP.
              </p>
            ) : (
              <p>
                Tồn kho đổi, server ghi thêm một message vào stream (<code>Send</code> / <code>write</code>). Không có request mới, không có polling: server đẩy khi có dữ liệu.{' '}
                {i === 1 && 'Nếu client đọc chậm, flow control của HTTP/2 (cửa sổ theo từng stream) làm lệnh ghi phía server phải chờ: backpressure tự nhiên.'}
              </p>
            ),
          code: 'server:@push',
          log: log.net(`← DATA stream=1 Stock qty=${q}`),
        },
        () => {
          callT(tt);
          s.wire = i === 0 ? [fr(1, S2C[1], HDR('200')), fr(1, S2C[0], DATA(msgSize(stockMsg(q))))] : [fr(1, S2C[0], DATA(msgSize(stockMsg(q))))];
          s.proto = protoView(`Stock #${i + 1} đã đóng khung`, stockMsg(q), true, `qty ${q} → varint ${varint(q).map(hx).join(' ')}`);
          s.detail = dataDetail('Stock', stockMsg(q), false, `#${i + 1} server → client`);
          s.call = { ...s.call, recv: i + 1, note: `đã nhận ${i + 1} message` };
          s.active = ['s', 'c'];
          s.sLines = [{ t: 'watchStock(TS-042)' }, { t: slow ? 'DB chậm: message kế ~400 ms' : `feed: qty=${q}`, tone: slow ? 'danger' : 'kernel' }];
          setLane('server đang gửi', 'net');
        },
      );
    });
    if (slow) deadlineHit('mới nhận 1 message');
    else
      step(
        {
          title: 't=130 ms: trailers grpc-status 0 → stream đóng',
          note: (
            <p>
              Server kết thúc (ví dụ feed đóng) bằng trailers <code>grpc-status: 0</code>. Với stream "theo dõi mãi", thường là <b>client</b> chủ động huỷ khi không cần nữa
              (huỷ context / <code>cancel()</code>) và server dọn dẹp khi call bị huỷ. Chú ý deadline áp dụng cho <b>cả</b> stream: stream dài cần deadline
              dài.
            </p>
          ),
          code: 'server:@cancelled',
          log: log.ok('WatchStock: 3 message, grpc-status 0'),
        },
        () => {
          callT(130);
          s.wire = [fr(1, S2C[1], TRAILER('grpc-status 0', 'ok'))];
          s.detail = trailers('0', '(rỗng)');
          s.call = { ...s.call, status: '0 OK', statusTone: 'ok', note: 'stream đóng' };
          setLane('closed', 'ok');
        },
      );
  }

  if (kind === 'client') {
    const sales = [2, 1, 3];
    sales.forEach((q, i) => {
      const end = i === sales.length - 1;
      step(
        {
          title: `client gửi Sale #${i + 1}${end ? ' rồi half-close: END_STREAM' : ''}`,
          note:
            i === 0 ? (
              <p>
                Client streaming: client gửi <b>nhiều</b> message trên cùng stream, server chỉ trả lời một lần ở cuối. Hợp với upload theo lô, gom sự kiện, gửi số liệu đo.
                Mỗi lệnh gửi là một message có prefix riêng (có thể nhiều message chung một frame DATA).
              </p>
            ) : end ? (
              <p>
                Client đóng chiều gửi (Go: <code>CloseAndRecv()</code>, Node: <code>end()</code>, Java: <code>onCompleted()</code>) → END_STREAM: <b>half-close</b>, "tôi gửi xong rồi". Phía server, vòng đọc kết thúc (hết stream / sự kiện <code>"end"</code>). Stream vẫn mở chiều ngược lại
                để server trả kết quả.
              </p>
            ) : (
              <p>Message thứ hai. Server cộng dồn từng message đọc được, chưa trả lời gì.</p>
            ),
          code: end ? 'client:@reportEnd' : 'client:@salesWrite',
          log: log.net(`→ DATA stream=1 Sale qty=${q}${end ? ' END_STREAM' : ''}`),
        },
        () => {
          callT(i * 20);
          s.wire = [fr(1, C2S[1], DATA(msgSize(SALE(q)), end))];
          s.proto = protoView(`Sale #${i + 1} đã đóng khung`, SALE(q), true, `qty ${q} → varint ${hx(q)}`);
          s.detail = dataDetail('Sale', SALE(q), end, `#${i + 1} client → server`);
          s.call = { ...s.call, sent: i + 1, note: end ? 'đã half-close' : `đã gửi ${i + 1}` };
          s.active = ['c'];
          if (end) setLane('half-closed (client)', 'app');
          s.sLines = [{ t: 'reportSales' }, { t: `total đang cộng: ${sales.slice(0, i + 1).reduce((a, b) => a + b, 0)}`, tone: 'kernel' }];
        },
      );
    });
    step(
      {
        title: `t=50 ms: server thấy hết stream, ${slow ? 'ghi DB…' : 'tính tổng'}`,
        note: slow ? (
          <p>Server nhận đủ 3 sale, cần ghi tổng vào DB trước khi trả lời. DB đang chậm 400 ms; deadline của call chỉ còn khoảng 250 ms.</p>
        ) : (
          <p>
            Server nhận END_STREAM, vòng đọc kết thúc, trả về <code>Summary {'{ total: 6 }'}</code>.
          </p>
        ),
        code: 'server:@sumEnd',
        log: log.app('server: end → total = 6'),
      },
      () => {
        callT(50);
        s.wire = [];
        s.active = ['s'];
        s.sLines = [{ t: 'reportSales: end' }, { t: slow ? 'ghi DB… (chậm)' : 'total = 6', tone: slow ? 'danger' : 'ok' }];
      },
    );
    if (slow) deadlineHit('DB chưa ghi xong');
    else
      step(
        {
          title: 't=70 ms: một response + trailers OK',
          note: (
            <p>
              Server gửi HEADERS, một DATA mang <code>Summary {'{ total: 6 }'}</code>, rồi trailers <code>grpc-status: 0</code>. Phía client nhận được{' '}
              <code>sum.total = 6</code>.
            </p>
          ),
          code: 'client:@summary',
          log: log.ok('ReportSales OK: total=6'),
        },
        () => {
          callT(70);
          s.wire = [fr(1, S2C[1], DATA(msgSize([{ no: 1, name: 'total', v: 6 }]))), fr(1, S2C[0], TRAILER('grpc-status 0', 'ok'))];
          s.proto = protoView('Summary đã đóng khung', [{ no: 1, name: 'total', v: 6 }], true, 'Một field varint: 08 06');
          s.detail = trailers('0', '(rỗng)');
          s.call = { ...s.call, recv: 1, status: '0 OK', statusTone: 'ok', note: 'xong' };
          setLane('closed', 'ok');
          s.active = ['c'];
        },
      );
  }

  if (kind === 'bidi') {
    step(
      {
        title: 'client: gửi thay đổi cục bộ lên stream',
        note: (
          <p>
            Bidi: cả hai bên gửi <b>bao nhiêu message cũng được, lúc nào cũng được</b>, độc lập nhau, trên cùng stream 1. Client gửi một thay đổi tồn kho (qty 150) mà không
            chờ gì.
          </p>
        ),
        code: 'client:@syncWrite',
        log: log.net('→ DATA stream=1 Stock qty=150'),
      },
      () => {
        s.wire = [fr(1, C2S[1], DATA(msgSize(stockMsg(150))))];
        s.detail = dataDetail('Stock', stockMsg(150), false, 'client → server');
        s.call = { ...s.call, sent: 1, note: 'stream mở 2 chiều' };
        setLane('mở 2 chiều', 'app');
      },
    );
    step(
      {
        title: 't=10 ms: server đẩy thay đổi từ kho khác',
        note: (
          <p>
            Server gửi HEADERS và một message của riêng nó (qty 149 từ kho khác), không phải "trả lời" message của client. Hai chiều là hai dòng message độc lập; thứ tự
            chỉ được giữ <b>trong từng chiều</b>.
          </p>
        ),
        code: 'server:@bidi',
        log: log.net('← HEADERS · DATA Stock qty=149'),
      },
      () => {
        callT(10);
        s.wire = [fr(1, S2C[1], HDR('200')), fr(1, S2C[0], DATA(msgSize(stockMsg(149))))];
        s.proto = protoView('Stock từ server', stockMsg(149), true, 'Chiều server → client có dãy message riêng');
        s.detail = dataDetail('Stock', stockMsg(149), false, 'server → client');
        s.call = { ...s.call, recv: 1 };
        s.active = ['s'];
      },
    );
    step(
      {
        title: 't=30 ms: hai chiều cùng lúc',
        note: (
          <p>
            Client gửi thêm (qty 147) đúng lúc server gửi (qty 148): hai frame DATA đi ngược chiều trên cùng stream, không ai chờ ai. Đây là thứ REST không làm được; gần
            với WebSocket nhưng có schema, có deadline, có status code.
          </p>
        ),
        log: [log.net('→ DATA qty=147'), log.net('← DATA qty=148')],
      },
      () => {
        callT(30);
        s.wire = [fr(1, C2S[0], DATA(msgSize(stockMsg(147)))), fr(1, S2C[0], DATA(msgSize(stockMsg(148))))];
        s.call = { ...s.call, sent: 2, recv: 2 };
        s.active = ['c', 's'];
      },
    );
    if (slow) {
      step(
        {
          title: 'Server cần DB để merge, DB đang chậm',
          note: <p>Mỗi message của client cần đọc DB trước khi server trả bản merge. DB chậm 400 ms, stream đứng chờ trong khi deadline 300 ms của cả stream trôi đi.</p>,
          log: log.warn('server chờ DB…'),
        },
        () => {
          callT(120);
          s.wire = [];
          s.sLines = [{ t: 'sync: merge' }, { t: 'chờ DB… (chậm)', tone: 'danger' }];
        },
      );
      deadlineHit('còn message chưa merge');
    } else {
      step(
        {
          title: 'client: đóng chiều gửi → half-close',
          note: (
            <p>
              Client không còn gì để gửi: đóng chiều gửi → END_STREAM chiều client. Server thấy hết stream vào, gửi nốt những gì còn lại rồi đóng bằng trailers.
            </p>
          ),
          log: log.net('→ END_STREAM (client)'),
        },
        () => {
          callT(40);
          s.wire = [fr(1, C2S[1], [{ text: 'DATA', tone: 'net' }, { text: '0 B END', tone: 'app' }])];
          setLane('half-closed (client)', 'app');
        },
      );
      step(
        {
          title: 't=50 ms: trailers grpc-status 0',
          note: (
            <p>
              Handler kết thúc (trả về / <code>end()</code> / <code>onCompleted()</code>): trailers <code>grpc-status: 0</code>. Stream bidi thường sống lâu (chat, đồng bộ, game): đặt deadline dài hoặc không, và
              bật <b>keepalive</b> (HTTP/2 PING) để phát hiện kết nối chết qua NAT/LB cắt kết nối rảnh.
            </p>
          ),
          code: 'server:@bidiEnd',
          log: log.ok('Sync: đóng, grpc-status 0'),
        },
        () => {
          callT(50);
          s.wire = [fr(1, S2C[1], TRAILER('grpc-status 0', 'ok'))];
          s.detail = trailers('0', '(rỗng)');
          s.call = { ...s.call, status: '0 OK', statusTone: 'ok', note: 'stream đóng' };
          setLane('closed', 'ok');
        },
      );
    }
  }

  /* ---- Chung: status, load balancing, tổng kết ---- */
  step(
    {
      title: 'Status code của gRPC',
      note: (
        <>
          <p>
            gRPC có bộ status riêng (17 mã), nằm trong trailers. Vài mã hay gặp ở bảng dưới. Client nên phân biệt: lỗi do request (<code>INVALID_ARGUMENT</code>,{' '}
            <code>NOT_FOUND</code>: đừng retry), lỗi tạm thời (<code>UNAVAILABLE</code>: retry có backoff), và hết giờ (<code>DEADLINE_EXCEEDED</code>: cân nhắc).
          </p>
        </>
      ),
      code: 'client:@status',
    },
    () => {
      s.wire = [];
      s.active = [];
      s.detail = {
        title: 'grpc-status hay gặp',
        head: ['Mã', 'Tên', 'Khi nào'],
        rows: [
          ['0', 'OK', 'thành công'],
          ['3', 'INVALID_ARGUMENT', 'request sai, đừng retry'],
          ['4', 'DEADLINE_EXCEEDED', 'hết thời gian'],
          ['5 / 7', 'NOT_FOUND / PERMISSION_DENIED', 'như 404 / 403'],
          ['14', 'UNAVAILABLE', 'server tạm không gọi được: retry'],
          ['1 / 13', 'CANCELLED / INTERNAL', 'client huỷ / lỗi server'],
        ],
        hl: [slow ? 2 : 0],
        tone: 'muted',
      };
    },
  );
  step(
    {
      title: 'Sau load balancer L4: mọi call dính một backend',
      note: (
        <>
          <p>
            Có 3 instance inventory sau một load balancer <b>L4</b> (chia theo kết nối TCP, như Kubernetes Service ClusterIP mặc định). Client gRPC mở <b>một</b> kết nối
            HTTP/2 và giữ nó rất lâu. LB chỉ chọn backend lúc mở kết nối, nên <b>mọi</b> call (mọi stream) đổ vào instance 1. Instance 2 và 3 ngồi chơi.
          </p>
          <p>Scale lên 10 instance cũng không giúp gì: kết nối cũ không tự chuyển sang instance mới.</p>
        </>
      ),
      log: log.warn('L4 LB: 1 kết nối HTTP/2 → 100% tải vào 1 backend'),
    },
    () => {
      s.proto = null;
      s.detail = null;
      s.lb = { mode: 'l4', loads: [100, 0, 0], streams: [[1, 3, 5, 7, 9, 11], [], []] };
    },
  );
  step(
    {
      title: 'L7 (hiểu HTTP/2) hoặc client-side LB: chia theo từng call',
      note: (
        <>
          <p>
            LB <b>L7</b> hiểu HTTP/2 (Envoy, Linkerd, nginx grpc_pass, ALB hỗ trợ gRPC): nó kết thúc kết nối của client và phân phối <b>từng stream</b> tới backend
            khác nhau. Hoặc dùng <b>client-side LB</b>: client hỏi DNS (headless Service trả IP từng pod) và tự mở kết nối tới tất cả, chọn round-robin cho từng call.
          </p>
          <p className="muted">
            Thêm biện pháp phụ: <code>MAX_CONNECTION_AGE</code> phía server buộc client định kỳ mở lại kết nối để tải được chia lại.
          </p>
        </>
      ),
      log: log.ok('L7 LB: mỗi stream chọn backend riêng'),
    },
    () => {
      s.lb = { mode: 'l7', loads: [34, 33, 33], streams: [[1, 7], [3, 9], [5, 11]] };
    },
  );
  step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            gRPC = hợp đồng <code>.proto</code> + mã hoá protobuf gọn + mỗi call một stream HTTP/2 + deadline đi theo request + status trong trailers. Bốn kiểu call:
            unary, server streaming, client streaming, bidi. Đặt sau LB L7 hoặc dùng client-side LB, nếu không tải sẽ dồn vào một instance.
          </p>
          <p>Đổi Inputs: chọn kiểu call khác, hoặc bật "DB chậm" để xem deadline hoạt động.</p>
        </>
      ),
      log: log.ok(`${K.method}: ${slow ? 'DEADLINE_EXCEEDED' : 'OK'}`),
    },
    () => {},
  );
  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const PIPE_X0 = 196;
const PIPE_X1 = 764;
const laneY = (i: number) => 70 + i * 30;

function ProtoPanel({ p }: { p: ProtoV }) {
  const x = 14;
  const y = 180;
  const w = 932;
  const cw = 30;
  const gap = 4;
  const x0 = x + 16;
  const cy = y + 54;
  return (
    <g className="fit-box">
      <rect className="fit-frame" x={x} y={y} width={w} height={140} rx={10} style={{ fill: 'var(--panel-2)', stroke: 'var(--line-2)', strokeWidth: 1.5 }} />
      <Label x={x + 14} y={y + 22} size={15} weight={600}>
        {p.title}
      </Label>
      <Label x={x + w - 14} y={y + 22} size={13} anchor="end" mono tone="muted">
        JSON {p.jsonBytes} B: {p.json}
      </Label>
      {p.cells.map((c, i) => {
        const cx = x0 + i * (cw + gap);
        return (
          <g key={i} className={`tone-${c.tone}`}>
            <rect x={cx} y={cy} width={cw} height={26} rx={4} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.3 }} />
            <text x={cx + cw / 2} y={cy + 17} textAnchor="middle" fontSize={12} className="mono" style={{ fill: 'var(--text)' }}>
              {c.b}
            </text>
          </g>
        );
      })}
      <Label x={x0 + p.cells.length * (cw + gap) + 10} y={cy + 18} size={14} weight={700} tone="ok">
        = {p.cells.length} B
      </Label>
      {p.groups.map((g, i) => {
        const xa = x0 + g.a * (cw + gap);
        const xb = x0 + g.b * (cw + gap) + cw;
        return (
          <g key={i} className={`tone-${g.tone}`}>
            <path d={`M${xa},${cy + 32} v5 H${xb} v-5`} style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 1.3 }} />
            <text x={xa} y={cy + 52} fontSize={12.5} style={{ fill: 'var(--tone)' }}>
              {g.text}
            </text>
          </g>
        );
      })}
      <Label x={x + 14} y={y + 130} size={13} tone="muted">
        {p.foot}
      </Label>
    </g>
  );
}

function CallPanel({ c }: { c: CallV }) {
  const x = 566;
  const y = 330;
  const w = 380;
  const bw = w - 28;
  const frac = Math.min(1, c.t / c.deadline);
  return (
    <g>
      <rect x={x} y={y} width={w} height={200} rx={10} style={{ fill: 'var(--panel-2)', stroke: 'var(--line-2)', strokeWidth: 1.5 }} />
      <Label x={x + 14} y={y + 24} size={15} weight={600}>
        Call {c.method} ({c.kind})
      </Label>
      <Label x={x + 14} y={y + 50} size={13} tone="muted">
        deadline {c.deadline} ms · đã trôi {c.t} ms
      </Label>
      <rect x={x + 14} y={y + 58} width={bw} height={16} rx={5} style={{ fill: 'var(--bg)', stroke: 'var(--line-2)' }} />
      <rect
        x={x + 14}
        y={y + 58}
        width={Math.max(2, bw * frac)}
        height={16}
        rx={5}
        className={`tone-${frac >= 1 ? 'danger' : 'kernel'}`}
        style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', transition: 'all var(--dur)' }}
      />
      <Label x={x + 14} y={y + 100} size={13.5}>
        message đã gửi: {c.sent} · đã nhận: {c.recv}
      </Label>
      <Label x={x + 14} y={y + 124} size={13.5} tone="muted">
        {c.note}
      </Label>
      <Label x={x + 14} y={y + 156} size={13.5}>
        grpc-status:
      </Label>
      <Pill x={x + 104} y={y + 142} text={c.status ?? 'chưa có'} tone={c.status ? c.statusTone : 'muted'} solid={!!c.status} />
    </g>
  );
}

function LbView({ lb }: { lb: LbV }) {
  const bx = 690;
  const by = (i: number) => 196 + i * 112;
  return (
    <g>
      <Box x={20} y={300} w={170} h={90} title="Client gRPC" sub="1 kết nối HTTP/2" tone="app" />
      <Box x={330} y={290} w={180} h={110} title={lb.mode === 'l4' ? 'LB L4 (TCP)' : 'LB L7 / Envoy'} sub={lb.mode === 'l4' ? 'chọn backend theo kết nối' : 'chọn backend theo stream'} tone="net" active />
      <Wire from={[190, 345]} to={[330, 345]} tone="app" arrow="end" label="stream 1,3,5,7,9,11" />
      {[0, 1, 2].map((i) => {
        const load = lb.loads[i];
        const busy = lb.streams[i].length > 0;
        return (
          <g key={i}>
            <Wire from={[510, 345]} to={[bx, by(i) + 40]} tone={busy ? 'kernel' : 'muted'} arrow={busy ? 'end' : 'none'} dashed={!busy} active={busy} />
            <Box x={bx} y={by(i)} w={250} h={92} title={`inventory #${i + 1}`} sub={busy ? `stream ${lb.streams[i].join(', ')}` : 'không có call nào'} tone={busy ? 'kernel' : 'muted'} dim={!busy}>
              <rect x={12} y={52} width={226} height={14} rx={4} style={{ fill: 'var(--bg)', stroke: 'var(--line-2)' }} />
              <rect
                x={12}
                y={52}
                width={Math.max(2, (226 * load) / 100)}
                height={14}
                rx={4}
                className={`tone-${load > 80 ? 'danger' : 'ok'}`}
                style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }}
              />
              <text x={12} y={84} fontSize={12.5} style={{ fill: 'var(--muted)' }}>
                CPU {load}%
              </text>
            </Box>
          </g>
        );
      })}
      <Label x={20} y={440} size={14} tone={lb.mode === 'l4' ? 'danger' : 'ok'} weight={600}>
        {lb.mode === 'l4' ? 'L4: một kết nối dài = một backend' : 'L7: mỗi call một lựa chọn'}
      </Label>
      <Label x={20} y={462} size={13} tone="muted">
        {lb.mode === 'l4' ? 'K8s Service ClusterIP, NLB, iptables' : 'Envoy, Linkerd, Istio, client-side LB'}
      </Label>
    </g>
  );
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  return (
    <Stage label="gRPC trên HTTP/2">
      <Box x={14} y={40} w={176} h={130} title="orders-svc" sub="client (stub)" tone="app" active={s.active.includes('c')}>
        {s.cLines.map((l, i) => (
          <text key={i} x={12} y={62 + i * 20} fontSize={11.5} className={`mono ${l.tone ? `tone-${l.tone}` : ''}`} style={{ fill: l.tone ? 'var(--tone)' : 'var(--text)' }}>
            {l.t}
          </text>
        ))}
      </Box>
      <Box x={770} y={40} w={176} h={130} title="inventory-svc" sub="server :50051" tone="kernel" active={s.active.includes('s')}>
        {s.sLines.map((l, i) => (
          <text key={i} x={12} y={62 + i * 20} fontSize={11.5} className={`mono ${l.tone ? `tone-${l.tone}` : ''}`} style={{ fill: l.tone ? 'var(--tone)' : 'var(--text)' }}>
            {l.t}
          </text>
        ))}
      </Box>

      {/* Kết nối HTTP/2 */}
      <rect x={PIPE_X0} y={44} width={PIPE_X1 - PIPE_X0} height={132} rx={14} style={{ fill: 'var(--panel-2)', stroke: 'var(--line-2)', strokeWidth: 1.5 }} />
      <Label x={480} y={36} anchor="middle" size={13.5} tone="muted">
        1 kết nối TCP + HTTP/2 (dùng chung cho mọi call)
      </Label>
      {s.lanes.map((l, i) => (
        <g key={l.id}>
          <line x1={PIPE_X0 + 8} x2={PIPE_X1 - 8} y1={laneY(i)} y2={laneY(i)} style={{ stroke: 'var(--line-2)', strokeDasharray: '3 5' }} />
          <Label x={PIPE_X0 + 10} y={laneY(i) - 4} size={12.5} weight={600}>
            {l.label}
          </Label>
          <Label x={PIPE_X0 + 10} y={laneY(i) + 12} size={11} tone={l.tone}>
            {l.state}
          </Label>
        </g>
      ))}
      {s.wire.map((f) => {
        const li = Math.max(0, s.lanes.findIndex((l) => l.id === f.lane));
        return <Packet key={f.id} x={f.x} y={laneY(li)} layers={f.layers} />;
      })}

      {s.lb ? (
        <LbView lb={s.lb} />
      ) : (
        <>
          {s.proto ? (
            <ProtoPanel p={s.proto} />
          ) : (
            <Label x={480} y={250} anchor="middle" size={15} tone="muted">
              (message chưa được mã hoá)
            </Label>
          )}
          {s.detail && (
            <Html x={14} y={330} w={540} h={202}>
              <MiniTable title={s.detail.title} head={s.detail.head} rows={s.detail.rows} highlight={s.detail.hl} tone={s.detail.tone} />
            </Html>
          )}
          <CallPanel c={s.call} />
        </>
      )}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao có gRPC?</h2>
      <p>
        Trong hệ thống microservice, các service gọi nhau hàng nghìn lần mỗi giây. REST + JSON dễ đọc nhưng có những điểm yếu khi gọi nội bộ: không có hợp đồng bắt buộc
        (trường nào, kiểu gì, ai giữ tài liệu), JSON tốn byte và CPU để parse, mỗi team tự viết client, timeout và lỗi mỗi nơi một kiểu, streaming phải tự chế. gRPC gom
        tất cả vào một chuẩn: <b>hợp đồng .proto</b> → sinh code client/server → mã hoá <b>protobuf</b> → chạy trên <b>HTTP/2</b> với deadline, status code và streaming
        sẵn có.
      </p>

      <h2>Protobuf trên dây</h2>
      <p>
        Mỗi field = <b>tag</b> (một varint: <code>số_field &lt;&lt; 3 | wire_type</code>) + giá trị. Wire type 0 = varint (int32, int64, bool, enum), 2 = LEN (string,
        bytes, message lồng, repeated packed), 1/5 = số cố định 64/32 bit (double, float, fixed64). Varint: 7 bit mỗi byte, bit cao = còn tiếp; 1 → <code>01</code>, 150
        → <code>96 01</code>. Số âm với int32 tốn 10 byte; dùng <code>sint32</code> (ZigZag) nếu hay âm.
      </p>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>JSON</th>
            <th>Protobuf</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <code>{'{sku:"TS-042", warehouse:7}'}</code>
            </td>
            <td>30 B</td>
            <td>10 B</td>
          </tr>
          <tr>
            <td>Tên trường</td>
            <td>gửi theo mỗi message</td>
            <td>chỉ gửi số field</td>
          </tr>
          <tr>
            <td>Schema</td>
            <td>tuỳ chọn (OpenAPI)</td>
            <td>bắt buộc (.proto)</td>
          </tr>
          <tr>
            <td>Đọc bằng mắt</td>
            <td>có</td>
            <td>cần .proto hoặc --decode_raw</td>
          </tr>
        </tbody>
      </table>
      <p>
        <b>Tiến hoá schema</b>: thêm field mới với số mới là an toàn (client cũ bỏ qua field lạ, server mới thấy field thiếu thì dùng giá trị mặc định). Không bao giờ đổi
        số hay kiểu của field đang dùng; xoá field thì đánh dấu <code>reserved</code> để không ai dùng lại số đó.
      </p>

      <h2>Một call trên HTTP/2</h2>
      <pre>
        <code>{`HEADERS  :method POST  :path /shop.Inventory/GetStock
         content-type application/grpc  te trailers  grpc-timeout 300m
DATA     [00 00 00 00 0a] 0a 06 54 53 2d 30 34 32 10 07     (END_STREAM)
                ← HEADERS  :status 200  content-type application/grpc
                ← DATA     [00 00 00 00 0b] 0a 06 ... 10 96 01
                ← HEADERS  grpc-status 0                    (trailers, END_STREAM)`}</code>
      </pre>
      <p className="muted">
        Giản lược trong mô phỏng: bỏ qua SETTINGS/WINDOW_UPDATE/PING, nén header HPACK, TLS; độ trễ là số minh hoạ. Trên dây thật header được nén bằng HPACK nên các call
        sau trên cùng kết nối gửi header rất nhỏ.
      </p>

      <h2>Bốn kiểu call</h2>
      <table>
        <thead>
          <tr>
            <th>Kiểu</th>
            <th>Client gửi</th>
            <th>Server trả</th>
            <th>Ví dụ</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Unary</td>
            <td>1</td>
            <td>1</td>
            <td>GetUser, CreateOrder</td>
          </tr>
          <tr>
            <td>Server streaming</td>
            <td>1</td>
            <td>nhiều</td>
            <td>theo dõi giá, tải danh sách lớn từng phần</td>
          </tr>
          <tr>
            <td>Client streaming</td>
            <td>nhiều</td>
            <td>1</td>
            <td>upload theo lô, gửi metric</td>
          </tr>
          <tr>
            <td>Bidi streaming</td>
            <td>nhiều</td>
            <td>nhiều (độc lập)</td>
            <td>chat, đồng bộ, điều khiển realtime</td>
          </tr>
        </tbody>
      </table>

      <h2>REST, gRPC, GraphQL</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>REST/JSON</th>
            <th>gRPC</th>
            <th>GraphQL</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Hợp với</td>
            <td>API công khai, trình duyệt</td>
            <td>service ↔ service nội bộ, mobile</td>
            <td>frontend cần lấy dữ liệu linh hoạt</td>
          </tr>
          <tr>
            <td>Hợp đồng</td>
            <td>OpenAPI (tuỳ chọn)</td>
            <td>.proto (bắt buộc)</td>
            <td>schema (bắt buộc)</td>
          </tr>
          <tr>
            <td>Streaming</td>
            <td>SSE/WebSocket riêng</td>
            <td>có sẵn 4 kiểu</td>
            <td>subscription</td>
          </tr>
          <tr>
            <td>Cache HTTP</td>
            <td>dễ (GET + Cache-Control)</td>
            <td>khó (mọi thứ là POST)</td>
            <td>khó</td>
          </tr>
          <tr>
            <td>Debug</td>
            <td>curl, trình duyệt</td>
            <td>grpcurl, cần schema</td>
            <td>GraphiQL</td>
          </tr>
        </tbody>
      </table>

      <h2>Deadline và huỷ</h2>
      <ul>
        <li>
          Deadline là <b>thời điểm</b> (không phải timeout từng chặng) và đi theo request qua header <code>grpc-timeout</code>. Service giữa đường phải truyền tiếp phần
          còn lại cho lời gọi xuống dưới (Go: <code>ctx</code>; Java: <code>Context</code>; Node: <code>call.getDeadline()</code>).
        </li>
        <li>Hết deadline: client nhận DEADLINE_EXCEEDED ngay, gửi RST_STREAM; server thấy call bị huỷ và nên dừng việc đang làm.</li>
        <li>Không đặt deadline = chờ vô hạn: một service chậm có thể giữ hết luồng/kết nối của cả chuỗi gọi.</li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Đặt gRPC sau LB L4</b> (K8s Service thường, NLB): toàn bộ tải dồn vào vài pod, scale thêm pod không có tác dụng. Dùng L7 LB, service mesh, hoặc client-side
          LB với headless Service.
        </li>
        <li>
          <b>Đổi số field hoặc dùng lại số đã xoá</b>: client cũ giải mã ra dữ liệu sai mà không báo lỗi.
        </li>
        <li>
          <b>Không đặt deadline</b>, hoặc đặt deadline mới cố định ở mỗi chặng thay vì truyền tiếp: tổng thời gian vượt xa những gì người dùng chờ.
        </li>
        <li>
          <b>Retry mọi lỗi</b>: retry INVALID_ARGUMENT vô ích; retry DEADLINE_EXCEEDED cho method ghi có thể làm hai lần. Cấu hình retry policy chỉ cho mã phù hợp, có
          backoff và giới hạn.
        </li>
        <li>
          <b>Message quá lớn</b>: mặc định nhận tối đa 4 MB, vượt là RESOURCE_EXHAUSTED. Dữ liệu lớn thì stream thành nhiều phần.
        </li>
        <li>
          <b>Proxy/ingress không hỗ trợ HTTP/2 end-to-end hoặc trailers</b>: call hỏng với lỗi khó hiểu.
        </li>
      </ul>

      <h2>Góc senior</h2>
      <ul>
        <li>
          <b>Ngân sách deadline</b>: API gateway nhận 1 s; trừ dần qua mỗi chặng. Đặt deadline gốc từ SLO của người dùng, không phải từ cảm giác.
        </li>
        <li>
          <b>Health checking</b> chuẩn (<code>grpc.health.v1</code>) và <b>server reflection</b> giúp LB và công cụ như grpcurl hoạt động không cần file .proto.
        </li>
        <li>
          <b>Keepalive</b> (HTTP/2 PING) để phát hiện kết nối chết sau NAT/LB; <code>MAX_CONNECTION_AGE</code> để tải được chia lại khi scale.
        </li>
        <li>
          <b>Quản lý .proto</b> như API công khai: repo chung, kiểm tra breaking change trong CI (<code>buf breaking</code>), version theo package (<code>shop.v1</code>).
        </li>
        <li>
          <b>gRPC-Web / Connect / transcoding</b> khi cần gọi từ trình duyệt hoặc mở REST cho bên ngoài từ cùng một .proto.
        </li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>Vì sao protobuf nhỏ hơn JSON?</b> Không gửi tên trường, số nguyên dạng varint, không có dấu ngoặc/nháy.
        </li>
        <li>
          <b>gRPC báo lỗi ở đâu khi HTTP status luôn 200?</b> Trong trailers: grpc-status, grpc-message.
        </li>
        <li>
          <b>Vì sao gRPC sau K8s Service bị lệch tải?</b> Service là L4, chia theo kết nối; gRPC giữ một kết nối HTTP/2 lâu dài cho mọi call.
        </li>
        <li>
          <b>Thêm field vào message có làm hỏng client cũ?</b> Không, nếu dùng số field mới; client cũ bỏ qua field lạ.
        </li>
        <li>
          <b>Deadline khác timeout thế nào?</b> Deadline là mốc tuyệt đối truyền qua cả chuỗi gọi; timeout thường là khoảng thời gian cục bộ của một chặng.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Liệt kê service (cần server reflection) và gọi thử
grpcurl -plaintext localhost:50051 list
grpcurl -plaintext localhost:50051 describe shop.Inventory
grpcurl -plaintext -d '{"sku":"TS-042","warehouse":7}' \\
  -max-time 0.3 localhost:50051 shop.Inventory/GetStock

# Giải mã protobuf thô không cần .proto
printf '\\x0a\\x06TS-042\\x10\\x07' | protoc --decode_raw
#   1: "TS-042"
#   2: 7

# Log chi tiết của thư viện
GRPC_TRACE=all GRPC_VERBOSITY=DEBUG node client.js     # grpc-js / C-core
GODEBUG=http2debug=2 ./client                          # Go

# Xem frame HTTP/2: Wireshark (bộ lọc "grpc" hoặc "http2")`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/http-versions">HTTP/1.1 vs 2 vs 3</a>, <a href="#/lesson/rest-api-design">REST API design</a>,{' '}
        <a href="#/lesson/load-balancing">Load balancing</a>, <a href="#/lesson/graphql">GraphQL</a>, <a href="#/lesson/service-mesh">Service mesh</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'grpc',
  section: 'net',
  order: 176,
  stage: 7,
  level: 'Middle',
  title: 'gRPC & Protocol Buffers',
  short: 'gRPC',
  summary: 'Gọi hàm từ xa trên HTTP/2: protobuf mã hoá nhị phân, 4 kiểu streaming, deadline và so sánh với REST.',
  code: [
    { name: 'inventory.proto', lang: 'text', source: PROTO, caption: 'Hợp đồng: service và message' },
    { name: 'client', lang: 'go', source: '', variants: CLIENT, caption: 'Client gọi qua stub sinh sẵn' },
    { name: 'server', lang: 'go', source: '', variants: SERVER, caption: 'Server cài đặt từng RPC' },
  ],
  inputs: [
    {
      key: 'call',
      label: 'Kiểu call',
      type: 'select',
      options: [
        { value: 'unary', label: 'Unary (1 → 1)' },
        { value: 'server', label: 'Server streaming (1 → nhiều)' },
        { value: 'client', label: 'Client streaming (nhiều → 1)' },
        { value: 'bidi', label: 'Bidi streaming (nhiều ↔ nhiều)' },
      ],
    },
    { key: 'slow', label: 'DB chậm 400 ms (deadline 300 ms)', type: 'toggle', hint: 'Xem DEADLINE_EXCEEDED và RST_STREAM' },
  ],
  defaults: { call: 'unary', slow: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'dns', label: 'HEADERS / tag protobuf' },
    { tone: 'net', label: 'DATA / số varint' },
    { tone: 'app', label: 'Client / chuỗi' },
    { tone: 'kernel', label: 'Server / gRPC prefix' },
    { tone: 'ok', label: 'grpc-status 0' },
    { tone: 'danger', label: 'Lỗi / huỷ' },
  ],
};

export default lesson;
