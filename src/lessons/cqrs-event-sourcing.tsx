import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type At = 'ui-cmd' | 'cmd-store' | 'store-cmd' | 'store-proj' | 'proj-read' | 'ui-read' | 'read-ui';

interface Row {
  from: number;
  to: number;
  ver: string;
  type: string;
  data: string;
  tone: Tone;
}

interface Agg {
  status: string;
  items: string[];
  total: number;
  version: number;
}

interface Summary {
  id: string;
  items: number;
  total: number;
  status: string;
  version: number;
}

interface S {
  ui: { text: string; tone: Tone };
  cmd: { status: string; tone: Tone };
  agg: Agg | null;
  rows: Row[];
  head: number;
  snapshot: number | null;
  replay: number | null;
  proj: { status: string; tone: Tone; checkpoint: number };
  read: Summary[];
  side: { title: string; head: string[]; rows: string[][] } | null;
  pkts: { key: string; at: At; text: string; tone: Tone }[];
  hl: string[];
}

const COMMAND: CodeFile['variants'] = {
  go: {
    file: 'command.go',
    source: `// command.go: phía ghi, xử lý lệnh trên aggregate Order
func Handle(ctx context.Context, cmd Command) (int, error) { «handle»
	stream := "order-" + cmd.OrderID «handle»
	events, version, err := store.ReadStream(ctx, stream, 0) «handle,read»
	if err != nil { «handle»
		return 0, err «handle»
	} «handle»
	order := Replay(Order{}, events) // replay «handle,replay»
	newEvents, err := Decide(order, cmd) // kiểm tra luật nghiệp vụ «handle»
	if err != nil { «handle»
		return 0, err «handle»
	} «handle»
	err = store.Append(ctx, stream, newEvents, version) // expectedVersion «handle,append»
	return version + len(newEvents), err // trả version cho client «handle»
} «handle»

func Decide(o Order, c Command) ([]Event, error) { // chỉ quyết định, không ghi
	switch c.Type {
	case "CreateOrder": «create»
		return []Event{{Type: "OrderCreated", Customer: c.Customer}}, nil «create»
	case "AddItem": «add»
		if o.Status == "paid" { «add,addguard»
			return nil, ErrConflict("Đơn đã thanh toán") «add,addguard»
		} «add»
		return []Event{{Type: "ItemAdded", SKU: c.SKU, Price: c.Price}}, nil «add»
	case "RemoveItem": «remove»
		return []Event{{Type: "ItemRemoved", SKU: c.SKU, Price: c.Price}}, nil «remove»
	case "Pay": «pay»
		if o.Status == "paid" { «pay,payguard»
			return nil, ErrConflict("Đã thanh toán rồi") «pay,payguard»
		} «pay»
		return []Event{{Type: "Paid", Amount: o.Total}}, nil «pay»
	}
	return nil, fmt.Errorf("lệnh lạ: %s", c.Type)
}

func Apply(s Order, e Event) Order { // hàm thuần: không I/O «apply»
	switch e.Type { «apply»
	case "OrderCreated": «apply»
		return Order{Status: "open"} «apply»
	case "ItemAdded": «apply,added»
		s.Items, s.Total = append(slices.Clone(s.Items), e.SKU), s.Total+e.Price «apply,added»
	case "ItemRemoved": «apply,removed»
		s.Items = slices.DeleteFunc(slices.Clone(s.Items), func(x string) bool { return x == e.SKU }) «apply,removed»
		s.Total -= e.Price «apply,removed»
	case "Paid": «apply»
		s.Status = "paid" «apply»
	} «apply»
	return s «apply»
} «apply»

func Replay(s Order, events []Event) Order { «replay»
	for _, e := range events { «replay»
		s = Apply(s, e) «replay»
	} «replay»
	return s «replay»
} «replay»

// stream dài: nạp snapshot rồi chỉ replay phần đuôi
func Load(ctx context.Context, stream string) (Order, error) { «load»
	snap, err := snapshots.Latest(ctx, stream) // {State, Version}; rỗng nếu chưa có «load»
	if err != nil { «load»
		return Order{}, err «load»
	} «load»
	tail, _, err := store.ReadStream(ctx, stream, snap.Version+1) «load»
	return Replay(snap.State, tail), err «load»
} «load»
`,
  },
  node: {
    file: 'command.ts',
    source: `// command.ts: phía ghi, xử lý lệnh trên aggregate Order
export async function handle(cmd: Command) { «handle»
  const stream = "order-" + cmd.orderId; «handle»
  const { events, version } = await store.readStream(stream); «handle,read»
  const order = events.reduce(apply, initialState()); // replay «handle,replay»
  const newEvents = decide(order, cmd);               // kiểm tra luật nghiệp vụ «handle»
  await store.append(stream, newEvents, { expectedVersion: version }); «handle,append»
  return { version: version + newEvents.length };     // trả version cho client «handle»
} «handle»

function decide(order: Order, cmd: Command): OrderEvent[] { // chỉ quyết định, không ghi
  switch (cmd.type) {
    case "CreateOrder": return [{ type: "OrderCreated", customer: cmd.customer }]; «create»
    case "AddItem": «add»
      if (order.status === "paid") throw new Conflict("Đơn đã thanh toán"); «add,addguard»
      return [{ type: "ItemAdded", sku: cmd.sku, price: cmd.price }]; «add»
    case "RemoveItem": return [{ type: "ItemRemoved", sku: cmd.sku, price: cmd.price }]; «remove»
    case "Pay": «pay»
      if (order.status === "paid") throw new Conflict("Đã thanh toán rồi"); «pay,payguard»
      return [{ type: "Paid", amount: order.total }]; «pay»
  }
}

function apply(s: Order, e: OrderEvent): Order { // hàm thuần: không I/O «apply»
  switch (e.type) { «apply»
    case "OrderCreated": return { status: "open", items: [], total: 0 }; «apply»
    case "ItemAdded": return { ...s, items: [...s.items, e.sku], total: s.total + e.price }; «apply,added»
    case "ItemRemoved": return { ...s, items: s.items.filter((x) => x !== e.sku), total: s.total - e.price }; «apply,removed»
    case "Paid": return { ...s, status: "paid" }; «apply»
  } «apply»
} «apply»

// stream dài: nạp snapshot rồi chỉ replay phần đuôi
async function load(stream: string): Promise<Order> { «load»
  const snap = await snapshots.latest(stream);        // { state, version } hoặc null «load»
  const tail = await store.readStream(stream, { from: (snap?.version ?? 0) + 1 }); «load»
  return tail.events.reduce(apply, snap?.state ?? initialState()); «load»
} «load»
`,
  },
  java: {
    file: 'OrderCommandHandler.java',
    source: `// OrderCommandHandler.java: phía ghi, xử lý lệnh trên aggregate Order
@Service
@RequiredArgsConstructor
class OrderCommandHandler {
  private final EventStore store;
  private final SnapshotStore snapshots;

  long handle(Command cmd) { «handle»
    String stream = "order-" + cmd.orderId(); «handle»
    var read = store.readStream(stream, 0); «handle,read»
    Order order = replay(Order.EMPTY, read.events()); // replay «handle,replay»
    List<Event> newEvents = decide(order, cmd);       // kiểm tra luật nghiệp vụ «handle»
    store.append(stream, newEvents, read.version());  // expectedVersion «handle,append»
    return read.version() + newEvents.size();         // trả version cho client «handle»
  } «handle»

  static List<Event> decide(Order o, Command cmd) { // chỉ quyết định, không ghi
    return switch (cmd) {
      case CreateOrder c -> List.of(new OrderCreated(c.customer())); «create»
      case AddItem c -> { «add»
        if (o.paid()) throw new ConflictException("Đơn đã thanh toán"); «add,addguard»
        yield List.of(new ItemAdded(c.sku(), c.price())); «add»
      } «add»
      case RemoveItem c -> List.of(new ItemRemoved(c.sku(), c.price())); «remove»
      case Pay c -> { «pay»
        if (o.paid()) throw new ConflictException("Đã thanh toán rồi"); «pay,payguard»
        yield List.of(new Paid(o.total())); «pay»
      } «pay»
    };
  }

  static Order apply(Order s, Event e) { // hàm thuần: không I/O; Order là record bất biến «apply»
    return switch (e) { «apply»
      case OrderCreated x -> new Order("open", List.of(), 0); «apply»
      case ItemAdded x -> new Order(s.status(), plus(s.items(), x.sku()), s.total() + x.price()); «apply,added»
      case ItemRemoved x -> new Order(s.status(), minus(s.items(), x.sku()), s.total() - x.price()); «apply,removed»
      case Paid x -> new Order("paid", s.items(), s.total()); «apply»
    }; «apply»
  } «apply»

  static Order replay(Order s, List<Event> events) { «replay»
    for (Event e : events) s = apply(s, e); «replay»
    return s; «replay»
  } «replay»

  // stream dài: nạp snapshot rồi chỉ replay phần đuôi
  Order load(String stream) { «load»
    Snapshot snap = snapshots.latest(stream).orElse(Snapshot.EMPTY); // (state, version) «load»
    return replay(snap.state(), store.readStream(stream, snap.version() + 1).events()); «load»
  } «load»
}
`,
  },
  csharp: {
    file: 'OrderCommands.cs',
    source: `// OrderCommands.cs: phía ghi, xử lý lệnh trên aggregate Order
public class OrderCommands(IEventStore store, ISnapshotStore snapshots)
{
    public async Task<long> Handle(Command cmd) «handle»
    { «handle»
        var stream = $"order-{cmd.OrderId}"; «handle»
        var (events, version) = await store.ReadStreamAsync(stream); «handle,read»
        var order = events.Aggregate(Order.Empty, Apply); // replay «handle,replay»
        var newEvents = Decide(order, cmd);               // kiểm tra luật nghiệp vụ «handle»
        await store.AppendAsync(stream, newEvents, expectedVersion: version); «handle,append»
        return version + newEvents.Count;                 // trả version cho client «handle»
    } «handle»

    static List<IEvent> Decide(Order o, Command cmd) => cmd switch // chỉ quyết định, không ghi
    {
        CreateOrder c => [new OrderCreated(c.Customer)], «create»
        AddItem when o.Status == "paid" => throw new ConflictException("Đơn đã thanh toán"), «add,addguard»
        AddItem c => [new ItemAdded(c.Sku, c.Price)], «add»
        RemoveItem c => [new ItemRemoved(c.Sku, c.Price)], «remove»
        Pay when o.Status == "paid" => throw new ConflictException("Đã thanh toán rồi"), «pay,payguard»
        Pay => [new Paid(o.Total)], «pay»
        _ => throw new ArgumentException("lệnh lạ"),
    };

    static Order Apply(Order s, IEvent e) => e switch // hàm thuần: không I/O «apply»
    { «apply»
        OrderCreated => new Order("open", [], 0), «apply»
        ItemAdded x => s with { Items = [.. s.Items, x.Sku], Total = s.Total + x.Price }, «apply,added»
        ItemRemoved x => s with { Items = s.Items.Where(i => i != x.Sku).ToList(), Total = s.Total - x.Price }, «apply,removed»
        Paid => s with { Status = "paid" }, «apply»
        _ => s, «apply»
    }; «apply»

    // stream dài: nạp snapshot rồi chỉ replay phần đuôi
    public async Task<Order> Load(string stream) «load»
    { «load»
        var snap = await snapshots.LatestAsync(stream); // (State, Version) hoặc null «load»
        var (tail, _) = await store.ReadStreamAsync(stream, from: (snap?.Version ?? 0) + 1); «load»
        return tail.Aggregate(snap?.State ?? Order.Empty, Apply); «load»
    } «load»
}
`,
  },
  rust: {
    file: 'command.rs',
    source: `// command.rs: phía ghi, xử lý lệnh trên aggregate Order
pub async fn handle(store: &EventStore, cmd: Command) -> Result<u64, AppError> { «handle»
    let stream = format!("order-{}", cmd.order_id()); «handle»
    let (events, version) = store.read_stream(&stream, 0).await?; «handle,read»
    let order = events.iter().fold(Order::default(), apply); // replay «handle,replay»
    let new_events = decide(&order, cmd)?; // kiểm tra luật nghiệp vụ «handle»
    store.append(&stream, &new_events, version).await?; // expected_version «handle,append»
    Ok(version + new_events.len() as u64) // trả version cho client «handle»
} «handle»

fn decide(order: &Order, cmd: Command) -> Result<Vec<Event>, AppError> { // chỉ quyết định, không ghi
    Ok(match cmd {
        Command::CreateOrder { customer, .. } => vec![Event::OrderCreated { customer }], «create»
        Command::AddItem { sku, price, .. } => { «add»
            if order.status == Status::Paid { return Err(AppError::Conflict("Đơn đã thanh toán")); } «add,addguard»
            vec![Event::ItemAdded { sku, price }] «add»
        } «add»
        Command::RemoveItem { sku, price, .. } => vec![Event::ItemRemoved { sku, price }], «remove»
        Command::Pay { .. } => { «pay»
            if order.status == Status::Paid { return Err(AppError::Conflict("Đã thanh toán rồi")); } «pay,payguard»
            vec![Event::Paid { amount: order.total }] «pay»
        } «pay»
    })
}

fn apply(mut s: Order, e: &Event) -> Order { // hàm thuần: không I/O «apply»
    match e { «apply»
        Event::OrderCreated { .. } => return Order { status: Status::Open, ..Order::default() }, «apply»
        Event::ItemAdded { sku, price } => { s.items.push(sku.clone()); s.total += price; } «apply,added»
        Event::ItemRemoved { sku, price } => { s.items.retain(|x| x != sku); s.total -= price; } «apply,removed»
        Event::Paid { .. } => s.status = Status::Paid, «apply»
    } «apply»
    s «apply»
} «apply»

// stream dài: nạp snapshot rồi chỉ replay phần đuôi
async fn load(store: &EventStore, snaps: &Snapshots, stream: &str) -> Result<Order, AppError> { «load»
    let snap = snaps.latest(stream).await?.unwrap_or_default(); // { state, version } «load»
    let (tail, _) = store.read_stream(stream, snap.version + 1).await?; «load»
    Ok(tail.iter().fold(snap.state, apply)) «load»
} «load»
`,
  },
};

const PROJECTOR: CodeFile['variants'] = {
  go: {
    file: 'projector.go',
    source: `// projector.go: tiến trình riêng, đọc mọi sự kiện theo thứ tự toàn cục
func project(e Event) (string, []any) { «handlers»
	switch e.Type { «handlers»
	case "OrderCreated": «handlers»
		return "INSERT INTO order_summary VALUES ($1, 0, 0, 'open', $2)", []any{e.OrderID, e.Version} «handlers»
	case "ItemAdded": «handlers»
		return "UPDATE order_summary SET items = items + 1, total = total + $2, version = $3 WHERE id = $1", []any{e.OrderID, e.Price, e.Version} «handlers»
	case "ItemRemoved": «handlers»
		return "UPDATE order_summary SET items = items - 1, total = total - $2, version = $3 WHERE id = $1", []any{e.OrderID, e.Price, e.Version} «handlers»
	case "Paid": «handlers,paid»
		return "UPDATE order_summary SET status = 'paid', version = $2 WHERE id = $1", []any{e.OrderID, e.Version} «handlers,paid»
	} «handlers»
	return "", nil // sự kiện không liên quan «handlers»
} «handlers»

func run(ctx context.Context, db *pgxpool.Pool) error {
	var from int64
	db.QueryRow(ctx, "SELECT position FROM checkpoints WHERE name = $1", name).Scan(&from)
	return store.SubscribeAll(ctx, from, func(e Event) error { «subscribe»
		return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error { «tx»
			if sql, args := project(e); sql != "" { «tx,apply»
				if _, err := tx.Exec(ctx, sql, args...); err != nil { «tx,apply»
					return err «tx,apply»
				} «tx,apply»
			} «tx,apply»
			_, err := tx.Exec(ctx, "UPDATE checkpoints SET position = $2 WHERE name = $1", name, e.Position) «tx,checkpoint»
			return err // read model + checkpoint cùng transaction «tx»
		}) «tx»
	})
}

// dựng lại: bảng mới order_summary_v2, name mới, from = 0; bắt kịp rồi mới đổi chỗ đọc «rebuild»
`,
  },
  node: {
    file: 'projector.ts',
    source: `// projector.ts: tiến trình riêng, đọc mọi sự kiện theo thứ tự toàn cục (pg-promise)
const ON: Record<string, (e: StoredEvent) => [string, unknown[]]> = { «handlers»
  OrderCreated: (e) => ["INSERT INTO order_summary VALUES ($1, 0, 0, 'open', $2)", [e.orderId, e.version]], «handlers»
  ItemAdded: (e) => ["UPDATE order_summary SET items = items + 1, total = total + $2, version = $3 WHERE id = $1", [e.orderId, e.price, e.version]], «handlers»
  ItemRemoved: (e) => ["UPDATE order_summary SET items = items - 1, total = total - $2, version = $3 WHERE id = $1", [e.orderId, e.price, e.version]], «handlers»
  Paid: (e) => ["UPDATE order_summary SET status = 'paid', version = $2 WHERE id = $1", [e.orderId, e.version]], «handlers,paid»
}; «handlers»

const { position } = await db.one("SELECT position FROM checkpoints WHERE name = $1", [NAME]);
store.subscribeAll({ from: position }, async (e) => { «subscribe»
  await db.tx(async (t) => { «tx»
    if (ON[e.type]) await t.none(...ON[e.type](e)); «tx,apply»
    await t.none("UPDATE checkpoints SET position = $2 WHERE name = $1", [NAME, e.position]); «tx,checkpoint»
  }); // read model + checkpoint cùng transaction «tx»
});

// dựng lại: bảng mới order_summary_v2, NAME mới, from = 0; bắt kịp rồi mới đổi chỗ đọc «rebuild»
`,
  },
  java: {
    file: 'OrderSummaryProjector.java',
    source: `// OrderSummaryProjector.java: tiến trình riêng, đọc mọi sự kiện theo thứ tự toàn cục
@Component
@RequiredArgsConstructor
class OrderSummaryProjector {
  private final JdbcTemplate jdbc;
  private final TransactionTemplate tx;
  private final EventStore store;

  @EventListener(ApplicationReadyEvent.class)
  void start() {
    Long from = jdbc.queryForObject("SELECT position FROM checkpoints WHERE name = ?", Long.class, NAME);
    store.subscribeAll(from, this::handle); «subscribe»
  }

  void handle(StoredEvent e) {
    tx.executeWithoutResult(status -> { // read model + checkpoint cùng transaction «tx»
      switch (e.data()) { «handlers,tx,apply»
        case OrderCreated x -> jdbc.update("INSERT INTO order_summary VALUES (?, 0, 0, 'open', ?)", e.orderId(), e.version()); «handlers»
        case ItemAdded x -> jdbc.update("UPDATE order_summary SET items = items + 1, total = total + ?, version = ? WHERE id = ?", x.price(), e.version(), e.orderId()); «handlers»
        case ItemRemoved x -> jdbc.update("UPDATE order_summary SET items = items - 1, total = total - ?, version = ? WHERE id = ?", x.price(), e.version(), e.orderId()); «handlers»
        case Paid x -> jdbc.update("UPDATE order_summary SET status = 'paid', version = ? WHERE id = ?", e.version(), e.orderId()); «handlers,paid»
        default -> {} // sự kiện không liên quan «handlers»
      } «handlers»
      jdbc.update("UPDATE checkpoints SET position = ? WHERE name = ?", e.position(), NAME); «tx,checkpoint»
    }); «tx»
  }
}

// dựng lại: bảng mới order_summary_v2, NAME mới, from = 0; bắt kịp rồi mới đổi chỗ đọc «rebuild»
`,
  },
  csharp: {
    file: 'OrderSummaryProjector.cs',
    source: `// OrderSummaryProjector.cs: BackgroundService đọc mọi sự kiện theo thứ tự toàn cục (Npgsql + Dapper)
public class OrderSummaryProjector(NpgsqlDataSource db, IEventStore store) : BackgroundService
{
    const string Name = "order_summary";

    static (string Sql, object Args)? On(StoredEvent e) => e.Data switch «handlers»
    { «handlers»
        OrderCreated => ("INSERT INTO order_summary VALUES (@Id, 0, 0, 'open', @V)", new { Id = e.OrderId, V = e.Version }), «handlers»
        ItemAdded x => ("UPDATE order_summary SET items = items + 1, total = total + @P, version = @V WHERE id = @Id", new { Id = e.OrderId, P = x.Price, V = e.Version }), «handlers»
        ItemRemoved x => ("UPDATE order_summary SET items = items - 1, total = total - @P, version = @V WHERE id = @Id", new { Id = e.OrderId, P = x.Price, V = e.Version }), «handlers»
        Paid => ("UPDATE order_summary SET status = 'paid', version = @V WHERE id = @Id", new { Id = e.OrderId, V = e.Version }), «handlers,paid»
        _ => null, // sự kiện không liên quan «handlers»
    }; «handlers»

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        await using var conn = await db.OpenConnectionAsync(ct);
        var from = await conn.ExecuteScalarAsync<long>("SELECT position FROM checkpoints WHERE name = @Name", new { Name });
        await foreach (var e in store.SubscribeAll(from, ct)) «subscribe»
        {
            await using var tx = await conn.BeginTransactionAsync(ct); «tx»
            if (On(e) is { } q) await conn.ExecuteAsync(q.Sql, q.Args, tx); «tx,apply»
            await conn.ExecuteAsync("UPDATE checkpoints SET position = @Pos WHERE name = @Name", new { Pos = e.Position, Name }, tx); «tx,checkpoint»
            await tx.CommitAsync(ct); // read model + checkpoint cùng transaction «tx»
        }
    }
}

// dựng lại: bảng mới order_summary_v2, Name mới, from = 0; bắt kịp rồi mới đổi chỗ đọc «rebuild»
`,
  },
  rust: {
    file: 'projector.rs',
    source: `// projector.rs: tiến trình riêng, đọc mọi sự kiện theo thứ tự toàn cục (sqlx)
fn on(e: &StoredEvent) -> Option<Query<'_, Postgres, PgArguments>> { «handlers»
    Some(match &e.data { «handlers»
        Event::OrderCreated { .. } => sqlx::query("INSERT INTO order_summary VALUES ($1, 0, 0, 'open', $2)").bind(&e.order_id).bind(e.version), «handlers»
        Event::ItemAdded { price, .. } => sqlx::query("UPDATE order_summary SET items = items + 1, total = total + $2, version = $3 WHERE id = $1").bind(&e.order_id).bind(*price).bind(e.version), «handlers»
        Event::ItemRemoved { price, .. } => sqlx::query("UPDATE order_summary SET items = items - 1, total = total - $2, version = $3 WHERE id = $1").bind(&e.order_id).bind(*price).bind(e.version), «handlers»
        Event::Paid { .. } => sqlx::query("UPDATE order_summary SET status = 'paid', version = $2 WHERE id = $1").bind(&e.order_id).bind(e.version), «handlers,paid»
        _ => return None, // sự kiện không liên quan «handlers»
    }) «handlers»
} «handlers»

pub async fn run(db: PgPool, store: EventStore) -> anyhow::Result<()> {
    let (from,): (i64,) = sqlx::query_as("SELECT position FROM checkpoints WHERE name = $1").bind(NAME).fetch_one(&db).await?;
    let mut events = store.subscribe_all(from); «subscribe»
    while let Some(e) = events.next().await { «subscribe»
        let mut tx = db.begin().await?; «tx»
        if let Some(q) = on(&e) { q.execute(&mut *tx).await?; } «tx,apply»
        sqlx::query("UPDATE checkpoints SET position = $2 WHERE name = $1").bind(NAME).bind(e.position).execute(&mut *tx).await?; «tx,checkpoint»
        tx.commit().await?; // read model + checkpoint cùng transaction «tx»
    }
    Ok(())
}

// dựng lại: bảng mới order_summary_v2, NAME mới, from = 0; bắt kịp rồi mới đổi chỗ đọc «rebuild»
`,
  },
};

const QUERY: CodeFile['variants'] = {
  go: {
    file: 'query.go',
    source: `// query.go: phía đọc, chỉ đọc read model, không đụng event store
http.HandleFunc("GET /orders/{id}", func(w http.ResponseWriter, r *http.Request) { «route»
	minVersion, _ := strconv.Atoi(r.URL.Query().Get("minVersion")) // version lệnh vừa trả về «wait»
	deadline := time.Now().Add(time.Second) «wait»
	var o OrderSummary «wait»
	for { «wait»
		err := db.QueryRow(r.Context(), "SELECT id, items, total, status, version FROM order_summary WHERE id = $1", «wait»
			r.PathValue("id")).Scan(&o.ID, &o.Items, &o.Total, &o.Status, &o.Version) «wait»
		if (err == nil && o.Version >= minVersion) || time.Now().After(deadline) { «wait»
			break «wait»
		} «wait»
		time.Sleep(50 * time.Millisecond) «wait»
	} «wait»
	json.NewEncoder(w).Encode(o) // hết giờ: trả bản cũ + cờ "đang cập nhật" «respond»
})
`,
  },
  node: {
    file: 'query.ts',
    source: `// query.ts: phía đọc, chỉ đọc read model, không đụng event store
app.get("/orders/:id", async (req, res) => { «route»
  const minVersion = Number(req.query.minVersion ?? 0); // version lệnh vừa trả về «wait»
  const row = await waitUntil( «wait»
    () => db.oneOrNone("SELECT * FROM order_summary WHERE id = $1", [req.params.id]), «wait»
    (r) => r !== null && r.version >= minVersion, «wait»
    { timeoutMs: 1000, everyMs: 50 }, «wait»
  );
  res.json(row); // hết giờ: trả bản cũ + cờ "đang cập nhật" «respond»
});
`,
  },
  java: {
    file: 'OrderQueryController.java',
    source: `// OrderQueryController.java: phía đọc, chỉ đọc read model, không đụng event store
@RestController
@RequiredArgsConstructor
class OrderQueryController {
  private final JdbcTemplate jdbc;

  @GetMapping("/orders/{id}") «route»
  OrderSummary get(@PathVariable String id, «route»
                   @RequestParam(defaultValue = "0") long minVersion) throws InterruptedException { // version lệnh vừa trả về «wait»
    long deadline = System.currentTimeMillis() + 1000; «wait»
    OrderSummary row; «wait»
    do { «wait»
      row = jdbc.query("SELECT * FROM order_summary WHERE id = ?", «wait»
          new DataClassRowMapper<>(OrderSummary.class), id).stream().findFirst().orElse(null); «wait»
      if (row != null && row.version() >= minVersion) break; «wait»
      Thread.sleep(50); «wait»
    } while (System.currentTimeMillis() < deadline); «wait»
    return row; // hết giờ: trả bản cũ + cờ "đang cập nhật" «respond»
  }
}
`,
  },
  csharp: {
    file: 'Query.cs',
    source: `// Query.cs: phía đọc, chỉ đọc read model, không đụng event store (minimal API + Dapper)
app.MapGet("/orders/{id}", async (string id, long? minVersion, NpgsqlDataSource db) => «route»
{
    var deadline = DateTime.UtcNow.AddSeconds(1); «wait»
    await using var conn = await db.OpenConnectionAsync();
    OrderSummary? row; «wait»
    do { «wait»
        row = await conn.QuerySingleOrDefaultAsync<OrderSummary>("SELECT * FROM order_summary WHERE id = @id", new { id }); «wait»
        if (row is not null && row.Version >= (minVersion ?? 0)) break; // version lệnh vừa trả về «wait»
        await Task.Delay(50); «wait»
    } while (DateTime.UtcNow < deadline); «wait»
    return Results.Ok(row); // hết giờ: trả bản cũ + cờ "đang cập nhật" «respond»
});
`,
  },
  rust: {
    file: 'query.rs',
    source: `// query.rs: phía đọc, chỉ đọc read model, không đụng event store (axum + sqlx)
async fn get_order( «route»
    Path(id): Path<String>, Query(q): Query<MinVersion>, State(db): State<PgPool>, «route,wait»
) -> Json<Option<OrderSummary>> { «route»
    let deadline = Instant::now() + Duration::from_secs(1); «wait»
    loop { «wait»
        let row: Option<OrderSummary> = sqlx::query_as("SELECT * FROM order_summary WHERE id = $1") «wait»
            .bind(&id).fetch_optional(&db).await.unwrap_or(None); «wait»
        let fresh = row.as_ref().is_some_and(|r| r.version >= q.min_version.unwrap_or(0)); «wait»
        if fresh || Instant::now() >= deadline { «wait»
            return Json(row); // hết giờ: trả bản cũ + cờ "đang cập nhật" «respond»
        } «wait»
        tokio::time::sleep(Duration::from_millis(50)).await; «wait»
    } «wait»
}
// Router::new().route("/orders/{id}", get(get_order))
`,
  },
};

const fmt = (n: number) => `${n}k`;

function build(inputs: Record<string, unknown>) {
  const focus = String(inputs.focus ?? 'lag') === 'replay' ? 'replay' : 'lag';
  const lag = focus === 'lag';

  const r = recorder<S>({
    ui: { text: 'Trang giỏ hàng', tone: 'app' },
    cmd: { status: 'chờ lệnh', tone: 'muted' },
    agg: null,
    rows: [],
    head: 0,
    snapshot: null,
    replay: null,
    proj: { status: 'chưa chạy', tone: 'muted', checkpoint: 0 },
    read: [],
    side: null,
    pkts: [],
    hl: [],
  });
  const s = r.state;
  let agg: Agg = { status: '-', items: [], total: 0, version: 0 };
  const apply = (a: Agg, type: string, sku = '', price = 0): Agg => {
    if (type === 'OrderCreated') return { status: 'open', items: [], total: 0, version: a.version + 1 };
    if (type === 'ItemAdded') return { ...a, items: [...a.items, sku], total: a.total + price, version: a.version + 1 };
    if (type === 'ItemRemoved') return { ...a, items: a.items.filter((x) => x !== sku), total: a.total - price, version: a.version + 1 };
    return { ...a, status: 'paid', version: a.version + 1 };
  };
  const history: { type: string; sku: string; price: number; pos: number }[] = [];
  const append = (type: string, data: string, sku = '', price = 0, tone: Tone = 'dns') => {
    s.head += 1;
    agg = apply(agg, type, sku, price);
    history.push({ type, sku, price, pos: s.head });
    s.rows.push({ from: s.head, to: s.head, ver: `v${agg.version}`, type, data, tone });
    s.agg = { ...agg, items: [...agg.items] };
  };
  /** Projector áp dụng mọi sự kiện của đơn 1001 tới vị trí `upto`. */
  const project = (upto: number) => {
    let sum: Summary | null = null;
    let a: Agg = { status: '-', items: [], total: 0, version: 0 };
    for (const h of history) {
      if (h.pos > upto) break;
      a = apply(a, h.type, h.sku, h.price);
      sum = { id: '1001', items: a.items.length, total: a.total, status: a.status, version: a.version };
    }
    s.read = sum ? [sum] : [];
    s.proj.checkpoint = upto;
  };

  /* ---------- 1. Ghi bằng sự kiện ---------- */
  r.step({
    title: 'Lưu sự kiện thay vì lưu trạng thái cuối',
    note: (
      <>
        <p>
          Với CRUD, bảng <code>orders</code> chỉ giữ <b>trạng thái hiện tại</b>: mỗi UPDATE ghi đè cái cũ. Khách đã từng thêm rồi bỏ món gì, lúc
          nào, vì sao tổng tiền đổi: mất hết, trừ khi bạn tự viết bảng audit.
        </p>
        <p>
          <b>Event sourcing</b> làm ngược lại: nguồn sự thật là một <b>chuỗi sự kiện chỉ ghi nối thêm</b> (OrderCreated, ItemAdded, Paid...).
          Trạng thái hiện tại chỉ là kết quả "cộng dồn" các sự kiện. <b>CQRS</b> tách tiếp: phía <b>ghi</b> xử lý lệnh trên chuỗi sự kiện,
          phía <b>đọc</b> phục vụ truy vấn từ các bảng dựng sẵn (read model). Đang xem: <b>{lag ? 'độ trễ của projection' : 'replay, snapshot và dựng lại projection'}</b>.
        </p>
      </>
    ),
    log: log.os(`focus=${focus}`),
  });

  r.step(
    {
      title: 'Lệnh CreateOrder → sự kiện OrderCreated (v1)',
      note: (
        <>
          <p>
            UI gửi <b>lệnh</b> (command) <code>CreateOrder</code>: một yêu cầu, có thể bị từ chối. Handler đọc stream <code>order-1001</code>{' '}
            (đang rỗng, version 0), gọi <code>decide</code> để kiểm tra luật, rồi <b>append</b> sự kiện <code>OrderCreated</code>.
          </p>
          <p>
            Sự kiện là <b>sự thật đã xảy ra</b>, đặt tên ở thì quá khứ, và không bao giờ bị sửa hay xoá. Muốn "sửa" thì thêm một sự kiện mới bù
            lại.
          </p>
        </>
      ),
      code: 'command:@handle,@create',
      log: log.app('CreateOrder(1001) → append OrderCreated @v1'),
    },
    () => {
      append('OrderCreated', 'khách An');
      s.cmd = { status: 'CreateOrder ✓', tone: 'ok' };
      s.ui = { text: 'Đã tạo đơn 1001', tone: 'app' };
      s.pkts = [
        { key: 'c1', at: 'ui-cmd', text: 'CreateOrder', tone: 'app' },
        { key: 'a1', at: 'cmd-store', text: 'OrderCreated', tone: 'dns' },
      ];
      s.hl = ['cmd', 'store'];
    },
  );

  r.step(
    {
      title: 'AddItem: đọc lại stream, replay, rồi append',
      note: (
        <>
          <p>
            Lệnh <code>AddItem(sách, 120k)</code>. Handler không có bảng orders nào để đọc: nó đọc <b>các sự kiện</b> của stream và chạy{' '}
            <code>apply</code> lần lượt để dựng lại aggregate trong bộ nhớ (status open, 0 món). Luật cho phép, nó append{' '}
            <code>ItemAdded</code> với <code>expectedVersion: 1</code>.
          </p>
          <p className="muted">
            <code>apply</code> phải là hàm thuần, không gọi API hay đọc giờ hệ thống, vì nó sẽ được chạy lại hàng nghìn lần trên cùng sự kiện.
          </p>
        </>
      ),
      code: 'command:@read,@replay,@add,@added',
      log: log.app('AddItem(sách,120k) → ItemAdded @v2'),
    },
    () => {
      append('ItemAdded', 'sách 120k', 'sách', 120);
      s.cmd = { status: 'AddItem ✓', tone: 'ok' };
      s.ui = { text: 'Giỏ: sách', tone: 'app' };
      s.pkts = [
        { key: 'rd2', at: 'store-cmd', text: 'replay v1', tone: 'dns' },
        { key: 'a2', at: 'cmd-store', text: 'ItemAdded', tone: 'dns' },
      ];
    },
  );

  r.step(
    {
      title: 'Thêm bút, rồi đổi ý bỏ bút',
      note: (
        <>
          <p>
            Hai lệnh nữa: <code>AddItem(bút, 30k)</code> → <code>ItemAdded</code> v3, rồi <code>RemoveItem(bút)</code> →{' '}
            <code>ItemRemoved</code> v4. Trạng thái cuối giống hệt như khách chưa từng thêm bút, nhưng <b>lịch sử vẫn còn</b>: khách đã cân nhắc
            bút rồi bỏ. CRUD đã mất thông tin này ngay khi DELETE dòng order_item.
          </p>
        </>
      ),
      code: 'command:@remove,@removed',
      log: [log.app('AddItem(bút,30k) → ItemAdded @v3'), log.app('RemoveItem(bút) → ItemRemoved @v4')],
    },
    () => {
      append('ItemAdded', 'bút 30k', 'bút', 30);
      append('ItemRemoved', 'bút 30k', 'bút', 30, 'kernel');
      s.cmd = { status: 'RemoveItem ✓', tone: 'ok' };
      s.ui = { text: 'Giỏ: sách · 120k', tone: 'app' };
      s.pkts = [{ key: 'a4', at: 'cmd-store', text: 'ItemAdded, ItemRemoved', tone: 'dns' }];
    },
  );

  r.step(
    {
      title: 'Projector dựng read model order_summary',
      note: (
        <>
          <p>
            Trang "Đơn của tôi" cần một bảng phẳng: số món, tổng tiền, trạng thái. Replay sự kiện cho mỗi lần đọc thì quá chậm, nên một{' '}
            <b>projector</b> chạy riêng, đọc sự kiện theo thứ tự toàn cục và cập nhật bảng <code>order_summary</code>. Bảng này là{' '}
            <b>projection</b> (read model): chỉ để đọc, có thể xoá đi dựng lại bất cứ lúc nào.
          </p>
          <p>
            Projector lưu <b>checkpoint</b> (vị trí sự kiện cuối đã xử lý) <b>cùng transaction</b> với bảng đọc, nên restart không áp dụng một sự
            kiện hai lần.
          </p>
        </>
      ),
      code: 'projector:@handlers,@subscribe,@tx',
      log: log.net(`projector: #1..#${s.head} → order_summary, checkpoint=${s.head}`),
    },
    () => {
      project(s.head);
      s.proj.status = 'đã bắt kịp';
      s.proj.tone = 'ok';
      s.ui = { text: 'Trang đơn: 1 món · 120k · open', tone: 'app' };
      s.pkts = [
        { key: 'p1', at: 'store-proj', text: '#1..#4', tone: 'dns' },
        { key: 'p2', at: 'proj-read', text: 'UPSERT', tone: 'hw' },
      ];
      s.hl = ['proj', 'read'];
    },
  );

  /** Hai tab cùng gửi lệnh: Pay thắng, AddItem bị từ chối. */
  const payWithConflict = () => {
    const base = agg.version;
    r.step(
      {
        title: 'Hai tab cùng lúc: Pay và AddItem(tập)',
        note: (
          <>
            <p>
              Khách mở hai tab. Tab 1 bấm <b>Thanh toán</b>, tab 2 thêm <b>tập 20k</b>, gần như cùng lúc. Cả hai handler đều đọc stream ở
              version {base} và đều thấy đơn đang <code>open</code>: cả hai lệnh đều hợp lệ <i>theo dữ liệu chúng đã đọc</i>.
            </p>
            <p>
              Pay append trước với <code>expectedVersion: {base}</code>: version hiện tại đúng là {base}, nên thành công, stream lên v{base + 1}.
            </p>
          </>
        ),
        code: 'command:@pay,@append',
        log: [log.app(`tab1 Pay, tab2 AddItem(tập): cả hai đọc v${base}`), log.ok(`append Paid expectedVersion=${base} → v${base + 1}`)],
      },
      () => {
        append('Paid', '120k', '', 0, 'ok');
        s.cmd = { status: 'Pay ✓ · AddItem…', tone: 'kernel' };
        s.ui = { text: 'Tab 1: "Thanh toán thành công"', tone: 'ok' };
        s.pkts = [
          { key: 'pay', at: 'ui-cmd', text: 'Pay + AddItem', tone: 'app' },
          { key: 'paid', at: 'cmd-store', text: 'Paid', tone: 'ok' },
        ];
        s.hl = ['cmd', 'store'];
      },
    );
    r.step(
      {
        title: 'AddItem: WrongExpectedVersion → đọc lại → bị từ chối',
        note: (
          <>
            <p>
              AddItem append với <code>expectedVersion: {base}</code> nhưng stream đã là v{base + 1}: event store từ chối (
              <b>optimistic concurrency</b>, giống cột version trong UPDATE … WHERE version = ?). Handler đọc lại, replay thấy <code>Paid</code>,
              và <code>decide</code> ném lỗi "Đơn đã thanh toán". Tab 2 nhận 409.
            </p>
            <p>
              Luật nghiệp vụ được bảo vệ ở <b>phía ghi</b>, trên dữ liệu mới nhất, theo từng aggregate. Đó là lý do aggregate nên nhỏ: mỗi
              stream là một đơn vị nhất quán.
            </p>
          </>
        ),
        code: 'command:@addguard',
        log: log.warn(`AddItem: expected v${base}, actual v${base + 1} → retry → 409 "Đơn đã thanh toán"`),
      },
      () => {
        s.cmd = { status: 'AddItem ✗ 409', tone: 'danger' };
        s.ui = { text: 'Tab 2: "Đơn đã thanh toán"', tone: 'danger' };
        s.pkts = [{ key: 'rej', at: 'store-cmd', text: 'WrongExpectedVersion', tone: 'danger' }];
      },
    );
  };

  if (lag) {
    /* ---------- 2a. Độ trễ projection ---------- */
    r.step(
      {
        title: 'Black Friday: 2.400 sự kiện của đơn khác đổ vào',
        note: (
          <>
            <p>
              Event store có một thứ tự <b>toàn cục</b> cho mọi stream. Trong vài giây, các đơn khác sinh 2.400 sự kiện (#5 tới #2404). Phía ghi
              không sao: append chỉ là ghi nối đuôi. Nhưng projector xử lý từng sự kiện một (một transaction mỗi sự kiện) và đang tụt lại ở{' '}
              <b>#1300</b>.
            </p>
            <p>
              Khoảng cách giữa head của event store và checkpoint của projector là <b>projection lag</b>: số sự kiện (và số giây) mà read model
              đang cũ.
            </p>
          </>
        ),
        code: 'projector:@subscribe',
        log: log.warn('projector: checkpoint #1300, head #2404 (lag 1.104 sự kiện ≈ 2,2 s)'),
      },
      () => {
        s.rows.push({ from: s.head + 1, to: s.head + 2400, ver: '', type: '…đơn khác', data: '2.400 sự kiện', tone: 'muted' });
        s.head += 2400;
        s.proj = { status: 'đang tụt lại', tone: 'kernel', checkpoint: 1300 };
        s.pkts = [{ key: 'bulk', at: 'store-proj', text: '#1300…', tone: 'dns' }];
        s.hl = ['store', 'proj'];
      },
    );

    r.step(
      {
        title: 'Sao không cập nhật read model ngay trong lệnh?',
        note: (
          <>
            <p>
              Có thể: cập nhật projection <b>đồng bộ</b> trong cùng transaction với việc append (Marten gọi là inline projection). Đọc sau ghi
              luôn đúng, không có lag.
            </p>
            <p>
              Cái giá: mỗi lệnh ghi chậm thêm bằng tổng thời gian cập nhật mọi read model; một projection lỗi làm hỏng cả lệnh ghi; read model
              phải nằm cùng DB với event store; không thể dựng read model ở Elasticsearch hay Redis trong cùng transaction. Vì vậy thường chỉ
              vài read model quan trọng chạy đồng bộ, phần còn lại bất đồng bộ, và UI được thiết kế để chịu lag.
            </p>
          </>
        ),
        code: 'projector:@subscribe',
        log: log.os('inline projection: nhất quán ngay, ghi chậm hơn'),
      },
      () => {
        s.pkts = [];
        s.hl = ['proj'];
      },
    );

    payWithConflict();
    const paidPos = s.head;

    r.step(
      {
        title: 'Tab 1 chuyển sang trang đơn: vẫn "chưa thanh toán"!',
        note: (
          <>
            <p>
              Sau khi Pay thành công, UI chuyển hướng tới <code>GET /orders/1001</code>. Query side đọc <code>order_summary</code>, mà projector
              mới tới #1300, chưa tới sự kiện <code>Paid</code> ở #{paidPos}. Trang hiện <b>"open · chưa thanh toán"</b>, dù 1 giây trước khách
              vừa thấy "thành công".
            </p>
            <p>
              Đây là <b>eventual consistency</b> hiện ra trước mắt người dùng: không phải bug của projector, mà là bản chất của việc tách đọc và
              ghi bất đồng bộ.
            </p>
          </>
        ),
        code: 'query:@route,@respond',
        log: log.warn(`GET /orders/1001 → status=open (read model ở #1300 < #${paidPos})`),
      },
      () => {
        s.ui = { text: 'Trang đơn: open · CHƯA thanh toán ?!', tone: 'danger' };
        s.cmd = { status: 'chờ lệnh', tone: 'muted' };
        s.proj.checkpoint = 1900;
        s.pkts = [
          { key: 'q1', at: 'ui-read', text: 'GET /orders/1001', tone: 'app' },
          { key: 'q1r', at: 'read-ui', text: 'status=open', tone: 'danger' },
        ];
        s.hl = ['ui', 'read'];
      },
    );

    r.step(
      {
        title: 'Khách bấm thanh toán lần nữa: phía ghi chặn lại',
        note: (
          <>
            <p>
              Hoảng, khách bấm "Thanh toán" lần nữa. Lệnh đi vào phía ghi, aggregate replay thấy <code>Paid</code>, <code>decide</code> từ chối:
              "Đã thanh toán rồi". Không bị trừ tiền hai lần.
            </p>
            <p>
              Bài học: <b>luật nghiệp vụ không bao giờ được kiểm tra trên read model</b>. Read model có thể cũ; chỉ aggregate ở phía ghi mới có
              dữ liệu mới nhất. (Gọi cổng thanh toán vẫn cần idempotency key riêng, xem{' '}
              <a href="#/lesson/idempotency-key">Idempotency key</a>.)
            </p>
          </>
        ),
        code: 'command:@payguard',
        log: log.ok('Pay(1001) lần 2 → 409 "Đã thanh toán rồi"'),
      },
      () => {
        s.cmd = { status: 'Pay ✗ đã paid', tone: 'ok' };
        s.ui = { text: 'Lỗi: "Đã thanh toán rồi" (?!)', tone: 'kernel' };
        s.proj.checkpoint = 2200;
        s.pkts = [
          { key: 'pay2', at: 'ui-cmd', text: 'Pay lần 2', tone: 'app' },
          { key: 'rd', at: 'store-cmd', text: 'replay: Paid', tone: 'dns' },
        ];
        s.hl = ['cmd'];
      },
    );

    r.step(
      {
        title: 'Sửa trải nghiệm: chờ read model đạt version của lệnh',
        note: (
          <>
            <p>
              Lệnh Pay trả về <code>version: 5</code>. UI gọi <code>GET /orders/1001?minVersion=5</code>; query side chờ (tối đa 1 s) cho tới khi
              dòng trong read model có <code>version ≥ 5</code>. Người vừa ghi luôn đọc được thứ mình vừa ghi: <b>read-your-writes</b>.
            </p>
            <ul>
              <li>Cách khác: UI cập nhật lạc quan (optimistic UI) từ kết quả lệnh, không đọc lại ngay.</li>
              <li>Hoặc trang xác nhận đọc thẳng từ aggregate (phía ghi) cho đúng một đơn đó.</li>
              <li>Và đo lag: cảnh báo khi head − checkpoint vượt ngưỡng.</li>
            </ul>
          </>
        ),
        code: 'query:@wait',
        log: log.app('GET /orders/1001?minVersion=5 → chờ projector…'),
      },
      () => {
        s.ui = { text: 'Đang cập nhật… (chờ v5)', tone: 'kernel' };
        s.proj.checkpoint = paidPos - 1;
        s.pkts = [{ key: 'q2', at: 'ui-read', text: '?minVersion=5', tone: 'app' }];
        s.hl = ['ui', 'read', 'proj'];
      },
    );

    r.step(
      {
        title: 'Projector bắt kịp: read model hiện "paid"',
        note: (
          <p>
            Projector xử lý tới #{paidPos}, cập nhật <code>status = paid, version = 5</code>. Yêu cầu đang chờ thấy version đủ và trả về. Toàn bộ
            độ trễ người dùng cảm thấy: vài trăm ms "đang cập nhật", thay vì một trang sai. Muốn giảm lag tận gốc: xử lý theo lô, chạy nhiều
            projector song song chia theo stream (giữ thứ tự trong mỗi stream), tối ưu SQL của projection.
          </p>
        ),
        code: 'projector:@apply,@checkpoint',
        log: log.ok(`projector: checkpoint #${paidPos} → order_summary(1001).status=paid`),
      },
      () => {
        project(paidPos);
        s.proj = { status: 'đã bắt kịp', tone: 'ok', checkpoint: paidPos };
        s.ui = { text: 'Trang đơn: 1 món · 120k · PAID ✓', tone: 'ok' };
        s.side = {
          title: 'revenue_by_day (projection thứ 2)',
          head: ['ngày', 'đơn', 'doanh thu'],
          rows: [['29/11', '1.201', '184tr']],
        };
        s.pkts = [
          { key: 'p3', at: 'proj-read', text: 'status=paid v5', tone: 'hw' },
          { key: 'q2r', at: 'read-ui', text: 'v5 paid', tone: 'ok' },
        ];
        s.hl = ['proj', 'read', 'ui'];
      },
    );
  } else {
    /* ---------- 2b. Replay, snapshot, dựng lại projection ---------- */
    payWithConflict();

    r.step(
      {
        title: 'Projector áp dụng Paid',
        note: (
          <p>
            Không tải, projector chỉ chậm vài chục ms: <code>order_summary</code> chuyển sang <code>paid</code>. Read model luôn đi sau event store
            một chút; ở đây khoảng cách nhỏ tới mức người dùng không thấy.
          </p>
        ),
        code: 'projector:@paid,@apply,@checkpoint',
        log: log.ok(`projector: #${s.head} Paid → order_summary.status=paid`),
      },
      () => {
        project(s.head);
        s.proj = { status: 'đã bắt kịp', tone: 'ok', checkpoint: s.head };
        s.ui = { text: 'Trang đơn: 1 món · 120k · PAID', tone: 'ok' };
        s.cmd = { status: 'chờ lệnh', tone: 'muted' };
        s.pkts = [{ key: 'p5', at: 'proj-read', text: 'status=paid', tone: 'hw' }];
        s.hl = ['proj', 'read'];
      },
    );

    const steps: [number, string, string][] = [
      [1, 'OrderCreated', 'status=open, 0 món'],
      [3, 'ItemAdded ×2', 'sách + bút = 150k'],
      [5, 'ItemRemoved, Paid', 'chỉ còn sách 120k, paid'],
    ];
    let acc: Agg = { status: '-', items: [], total: 0, version: 0 };
    let done = 0;
    steps.forEach(([upto, label, result], k) => {
      const part = history.filter((h) => h.pos > done && h.pos <= upto);
      done = upto;
      r.step(
        {
          title: `Replay ${k + 1}/3: ${label} → ${result}`,
          note:
            k === 0 ? (
              <>
                <p>
                  Mỗi lần xử lý lệnh, handler dựng lại aggregate từ đầu: bắt đầu từ trạng thái rỗng, <code>apply</code> từng sự kiện theo version.
                  Đây là <b>replay</b>, phép "gấp" (fold/reduce) chuỗi sự kiện thành trạng thái.
                </p>
              </>
            ) : k === 1 ? (
              <p>
                Sau ItemAdded v2, v3: hai món, tổng 150k. Trạng thái trung gian này <b>có thể dựng lại bất cứ lúc nào</b>: "giỏ hàng lúc 10:05 trông
                thế nào?" chỉ là replay tới đúng thời điểm đó (temporal query). Rất có giá trị khi debug hay điều tra tranh chấp.
              </p>
            ) : (
              <p>
                ItemRemoved trừ bút, Paid đổi trạng thái. Kết quả khớp chính xác với read model. Năm sự kiện thì replay tức thì; nhưng một tài
                khoản ngân hàng 10 năm có hàng chục nghìn sự kiện.
              </p>
            ),
          code: 'command:@apply,@replay',
          log: log.os(`replay #${part[0]?.pos ?? upto}..#${upto}: ${result}`),
        },
        () => {
          for (const h of part) acc = apply(acc, h.type, h.sku, h.price);
          s.agg = { ...acc, items: [...acc.items] };
          s.replay = upto;
          s.cmd = { status: 'replay', tone: 'dns' };
          s.pkts = [{ key: `rp${k}`, at: 'store-cmd', text: `apply v${acc.version}`, tone: 'dns' }];
          s.hl = ['cmd', 'store'];
        },
      );
    });

    r.step(
      {
        title: 'Snapshot: lưu trạng thái ở v4, chỉ replay phần đuôi',
        note: (
          <>
            <p>
              <b>Snapshot</b> lưu sẵn trạng thái aggregate tại một version (ví dụ mỗi 100 sự kiện). Lần nạp sau: đọc snapshot v4, rồi chỉ replay
              các sự kiện từ v5. Snapshot chỉ là <b>bộ nhớ đệm</b>: xoá đi hệ thống vẫn đúng, chỉ chậm hơn.
            </p>
            <p className="muted">
              Đổi cấu trúc state (thêm trường) thì snapshot cũ không dùng được: gắn số phiên bản schema vào snapshot và bỏ qua snapshot cũ. Đừng
              snapshot sớm; đo thời gian nạp aggregate trước đã.
            </p>
          </>
        ),
        code: 'command:@load',
        log: log.os('load(order-1001): snapshot@v4 + replay v5'),
      },
      () => {
        s.snapshot = 4;
        s.replay = 5;
        s.cmd = { status: 'snapshot + đuôi', tone: 'dns' };
        s.pkts = [{ key: 'snap', at: 'store-cmd', text: 'snap v4 + v5', tone: 'dns' }];
      },
    );

    r.step(
      {
        title: 'Yêu cầu mới: "món nào hay bị bỏ khỏi giỏ?"',
        note: (
          <>
            <p>
              Team marketing hỏi một câu chưa ai nghĩ tới lúc thiết kế. Với CRUD: không trả lời được, dữ liệu đó chưa từng được lưu. Với event
              sourcing: viết một <b>projection mới</b> <code>removed_items</code>, cho nó đọc lại <b>từ vị trí 0</b>. Nó đi qua toàn bộ lịch sử và
              dựng bảng như thể nó đã chạy từ ngày đầu.
            </p>
          </>
        ),
        code: 'projector:@rebuild',
        log: log.net('projector removed_items: subscribeAll(from=0) → bút: 1'),
      },
      () => {
        s.replay = null;
        s.cmd = { status: 'chờ lệnh', tone: 'muted' };
        s.side = { title: 'removed_items (projection mới)', head: ['sku', 'số lần bị bỏ'], rows: [['bút', '1']] };
        s.pkts = [{ key: 'np', at: 'store-proj', text: 'from #0', tone: 'dns' }];
        s.hl = ['proj', 'side'];
      },
    );

    r.step(
      {
        title: 'Dựng lại projection khi sửa bug: blue/green',
        note: (
          <>
            <p>
              Cùng kỹ thuật dùng để sửa projection sai. Giả sử <code>order_summary</code> từng quên xử lý <code>ItemRemoved</code> nên tổng tiền
              sai. Đừng UPDATE tay: sửa code projector, tạo <code>order_summary_v2</code> với checkpoint mới bằng 0, cho nó replay song song với
              bảng cũ. Khi v2 bắt kịp head, chuyển query sang v2 rồi xoá bảng cũ.
            </p>
            <p>
              Giá phải trả: replay hàng trăm triệu sự kiện có thể mất hàng giờ. Thiết kế projector để chạy theo lô, và giữ event store đọc tuần tự
              nhanh.
            </p>
          </>
        ),
        code: 'projector:@rebuild',
        log: log.ok('order_summary_v2: replay #0..head → swap'),
      },
      () => {
        s.pkts = [{ key: 'rb', at: 'proj-read', text: 'v2 ← replay', tone: 'hw' }];
        s.hl = ['proj', 'read'];
      },
    );
  }

  r.step(
    {
      title: 'Khi nào KHÔNG nên dùng',
      note: (
        <ul>
          <li>CRUD đơn giản (quản trị danh mục, cài đặt người dùng): event sourcing chỉ thêm độ phức tạp.</li>
          <li>
            Team chưa quen eventual consistency: mọi màn hình đọc sau khi ghi đều phải nghĩ tới lag.
          </li>
          <li>
            Dữ liệu phải xoá thật (GDPR "quyền được quên"): sự kiện bất biến làm việc xoá khó; phải mã hoá theo người dùng rồi huỷ khoá
            (crypto-shredding).
          </li>
          <li>
            Không cần lịch sử hay audit. CQRS (tách read model) có thể dùng <b>không cần</b> event sourcing: read model dựng từ CDC hoặc sự kiện
            outbox.
          </li>
        </ul>
      ),
      log: log.os('ES + CQRS: dùng cho miền có lịch sử quan trọng'),
    },
    () => {
      s.pkts = [];
      s.hl = [];
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            <b>Event sourcing</b>: nguồn sự thật là chuỗi sự kiện bất biến, trạng thái = replay (có snapshot để nhanh), xung đột ghi chặn bằng{' '}
            <code>expectedVersion</code>. <b>CQRS</b>: projection dựng read model bất đồng bộ, nên đọc sau ghi có thể thấy dữ liệu cũ; luật nghiệp
            vụ chỉ kiểm tra ở phía ghi.
          </p>
          <p>
            Đổi <b>Trọng tâm</b> trong Inputs để xem {lag ? 'replay, snapshot và dựng lại projection' : 'độ trễ projection mà người dùng nhìn thấy'}.
          </p>
        </>
      ),
      log: log.ok('event store = sự thật · read model = bản sao dựng lại được'),
    },
    () => {
      s.pkts = [];
      s.hl = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const PKT: Record<At, [number, number]> = {
  'ui-cmd': [160, 172],
  'cmd-store': [310, 250],
  'store-cmd': [310, 310],
  'store-proj': [633, 300],
  'proj-read': [790, 250],
  'ui-read': [420, 48],
  'read-ui': [545, 48],
};

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const h = (k: string) => s.hl.includes(k);
  const has = (a: At) => s.pkts.some((p) => p.at === a);
  const cp = s.proj.checkpoint;
  return (
    <Stage label="CQRS và event sourcing">
      {/* Dây */}
      <Wire from={[160, 150]} to={[160, 192]} tone="app" arrow="end" active={has('ui-cmd')} />
      <Wire from={[300, 240]} to={[322, 240]} tone="dns" arrow="end" active={has('cmd-store')} />
      <Wire from={[322, 320]} to={[300, 320]} tone="dns" arrow="end" active={has('store-cmd')} />
      <Wire from={[618, 300]} to={[648, 300]} tone="dns" arrow="end" active={has('store-proj')} />
      <Wire from={[790, 262]} to={[790, 238]} tone="hw" arrow="end" active={has('proj-read')} />
      <Wire from={[300, 60]} to={[648, 60]} tone="app" arrow="both" dashed active={has('ui-read') || has('read-ui')} />
      <Wire from={[790, 116]} to={[790, 130]} tone="net" active={has('ui-read') || has('read-ui')} />

      {/* UI */}
      <Box x={20} y={20} w={280} h={130} title="Khách hàng (UI)" sub="gửi lệnh · xem trang đơn" tone="app" active={h('ui')}>
        <Pill x={12} y={56} text={s.ui.text} tone={s.ui.tone} solid={s.ui.tone !== 'app'} />
        <text x={12} y={112} className="label" fontSize={12} style={{ fill: 'var(--muted)' }}>
          ghi → command side · đọc → query side
        </text>
      </Box>

      {/* Command side */}
      <Box x={20} y={192} w={280} h={328} title="Command side" sub="handler + aggregate Order" tone="kernel" active={h('cmd')}>
        <Pill x={12} y={50} text={s.cmd.status} tone={s.cmd.tone} solid={s.cmd.tone !== 'muted'} />
        <text x={12} y={104} className="label" fontSize={14} fontWeight={600}>
          Aggregate trong bộ nhớ
        </text>
        {s.agg ? (
          <>
            <text x={12} y={128} className="mono" fontSize={12}>
              version: v{s.agg.version}
            </text>
            <text x={12} y={148} className="mono" fontSize={12}>
              status: {s.agg.status}
            </text>
            <text x={12} y={168} className="mono" fontSize={12}>
              items: [{s.agg.items.join(', ')}]
            </text>
            <text x={12} y={188} className="mono" fontSize={12}>
              total: {fmt(s.agg.total)}
            </text>
          </>
        ) : (
          <text x={12} y={128} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
            (chưa nạp)
          </text>
        )}
        <text x={12} y={236} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
          nạp = replay sự kiện của stream
        </text>
        <text x={12} y={256} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
          ghi = append + expectedVersion
        </text>
        {s.snapshot != null && <Pill x={12} y={280} text={`snapshot @v${s.snapshot}`} tone="dns" />}
      </Box>

      {/* Event store */}
      <Box x={322} y={90} w={296} h={430} title="Event store" sub={`chỉ ghi nối thêm · head #${s.head}`} tone="dns" active={h('store')} />
      {s.rows.length === 0 && (
        <Label x={336} y={150} size={13} tone="muted">
          (chưa có sự kiện)
        </Label>
      )}
      {s.rows.map((row, i) => {
        const y = 140 + i * 44;
        const inRange = cp >= row.from && cp <= row.to;
        const replayed = s.replay != null && row.to <= s.replay && row.ver !== '';
        const snap = s.snapshot != null && row.ver === `v${s.snapshot}`;
        return (
          <g key={`${row.from}-${row.type}`} className={`tone-${row.tone}`}>
            <rect
              x={334}
              y={y}
              width={240}
              height={36}
              rx={7}
              style={{
                fill: 'var(--tone-bg)',
                stroke: 'var(--tone)',
                strokeWidth: replayed ? 2.6 : 1.3,
                strokeDasharray: row.ver === '' ? '5 4' : undefined,
              }}
            />
            <text x={342} y={y + 15} className="mono" fontSize={10.5} style={{ fill: 'var(--muted)' }}>
              {row.from === row.to ? `#${row.from}` : `#${row.from}–#${row.to}`} {row.ver ? `order-1001 ${row.ver}` : ''}
            </text>
            <text x={342} y={y + 30} className="mono" fontSize={11.5} fontWeight={700}>
              {row.type}
            </text>
            <text x={566} y={y + 30} className="mono" fontSize={10.5} textAnchor="end" style={{ fill: 'var(--muted)' }}>
              {row.data}
            </text>
            {inRange && (
              <text x={580} y={y + 24} fontSize={16} className="label tone-text tone-hw">
                ◀
              </text>
            )}
            {snap && (
              <text x={578} y={y + 23} fontSize={10} className="mono" style={{ fill: 'var(--muted)' }}>
                snap
              </text>
            )}
          </g>
        );
      })}

      {/* Query side */}
      <Box x={648} y={20} w={292} h={96} title="Query side" sub="GET /orders/:id → read model" tone="net" active={h('ui') || h('read')}>
        <text x={12} y={70} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
          không bao giờ đọc event store
        </text>
      </Box>

      {/* Read model */}
      <Html x={648} y={130} w={292} h={108}>
        <MiniTable
          title="order_summary (read model)"
          tone="hw"
          head={['id', 'món', 'tổng', 'status', 'ver']}
          rows={s.read.map((x) => [x.id, String(x.items), fmt(x.total), x.status, `v${x.version}`])}
          highlight={h('read') ? [0] : []}
        />
      </Html>

      <Label x={334} y={506} size={12} tone="muted">
        ◀ = checkpoint của projector
      </Label>

      {/* Projector */}
      <Box x={648} y={262} w={292} h={100} title="Projector" sub="bất đồng bộ · lưu checkpoint" tone="hw" active={h('proj')}>
        <Pill x={12} y={46} text={s.proj.status} tone={s.proj.tone} solid={s.proj.tone !== 'muted'} />
        <text x={12} y={88} className="mono" fontSize={11.5}>
          checkpoint #{cp} · lag {Math.max(0, s.head - cp)}
        </text>
      </Box>

      {s.side ? (
        <Html x={648} y={380} w={292} h={140}>
          <MiniTable title={s.side.title} tone="net" head={s.side.head} rows={s.side.rows} />
        </Html>
      ) : (
        <Box x={648} y={380} w={292} h={120} title="Projection khác" sub="(thêm bao nhiêu cũng được)" tone="muted" dashed />
      )}

      {s.pkts.map((p) => (
        <Packet key={p.key} x={PKT[p.at][0]} y={PKT[p.at][1]} layers={[{ text: p.text, tone: p.tone }]} />
      ))}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần CQRS và event sourcing?</h2>
      <p>
        Hai vấn đề khác nhau, hay đi cùng nhau. <b>CQRS</b> (Command Query Responsibility Segregation) trả lời: "mô hình dữ liệu tốt cho việc
        ghi đúng luật thường không phải mô hình tốt cho việc đọc nhanh". Trang danh sách đơn cần join 6 bảng, search cần full-text, dashboard cần
        số tổng hợp; còn phía ghi cần kiểm tra luật trên một aggregate nhỏ. Tách hai phía cho phép tối ưu mỗi bên riêng, thậm chí dùng DB khác
        nhau.
      </p>
      <p>
        <b>Event sourcing</b> trả lời: "lưu cái gì làm nguồn sự thật?". Thay vì trạng thái cuối, lưu <b>mọi thay đổi</b> dưới dạng sự kiện bất
        biến. Bạn có audit log miễn phí, xem lại trạng thái ở bất kỳ thời điểm nào, và dựng read model mới từ lịch sử cũ.
      </p>

      <h2>Cách hoạt động</h2>
      <ol>
        <li>
          <b>Command</b> (lệnh, có thể bị từ chối) → handler nạp aggregate bằng cách replay stream (hoặc snapshot + đuôi) → <code>decide</code>{' '}
          sinh sự kiện → <code>append</code> với <code>expectedVersion</code>.
        </li>
        <li>
          <b>Event store</b>: mỗi aggregate một stream có version liên tục; cả store có một thứ tự toàn cục cho projector đọc. Có thể là
          EventStoreDB, Marten (Postgres), Axon Server, hoặc một bảng Postgres tự làm.
        </li>
        <li>
          <b>Projector</b> đọc sự kiện theo thứ tự, cập nhật read model, lưu checkpoint cùng transaction. Mỗi read model một projector, có thể
          dựng lại từ đầu.
        </li>
        <li>
          <b>Query</b> chỉ đọc read model. Read model là <b>eventually consistent</b> so với event store.
        </li>
      </ol>
      <p>Event store tối giản trên Postgres:</p>
      <pre>
        <code>{`CREATE TABLE events (
  position   bigserial PRIMARY KEY,        -- thứ tự toàn cục (xem cảnh báo bên dưới)
  stream_id  text      NOT NULL,
  version    int       NOT NULL,           -- version trong stream
  type       text      NOT NULL,
  data       jsonb     NOT NULL,
  metadata   jsonb,                        -- correlation id, user, schema version
  created_at timestamptz DEFAULT now(),
  UNIQUE (stream_id, version)              -- optimistic concurrency miễn phí
);
-- append với expectedVersion = 4: INSERT version 5; trùng UNIQUE → conflict
INSERT INTO events (stream_id, version, type, data)
VALUES ('order-1001', 5, 'Paid', '{"amount":120000}');`}</code>
      </pre>
      <p className="muted">
        Cảnh báo: <code>bigserial</code> cấp số lúc INSERT, không phải lúc COMMIT, nên projector đọc "position &gt; checkpoint" có thể bỏ sót
        sự kiện của transaction commit muộn (cùng vấn đề với outbox polling). Các thư viện như Marten xử lý bằng "high water mark" chỉ đọc tới
        vị trí mà mọi transaction trước đó đã xong; EventStoreDB không có vấn đề này vì nó tự sắp thứ tự ghi.
      </p>

      <h2>So sánh</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>CRUD</th>
            <th>CQRS (không ES)</th>
            <th>CQRS + event sourcing</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Nguồn sự thật</td>
            <td>Bảng trạng thái</td>
            <td>Bảng trạng thái</td>
            <td>Chuỗi sự kiện</td>
          </tr>
          <tr>
            <td>Read model</td>
            <td>Chính bảng đó</td>
            <td>Bảng/DB riêng, cập nhật qua CDC/sự kiện</td>
            <td>Projection từ sự kiện, dựng lại được</td>
          </tr>
          <tr>
            <td>Lịch sử, audit</td>
            <td>Phải tự làm</td>
            <td>Phải tự làm</td>
            <td>Có sẵn</td>
          </tr>
          <tr>
            <td>Đọc sau ghi</td>
            <td>Nhất quán ngay</td>
            <td>Có độ trễ</td>
            <td>Có độ trễ</td>
          </tr>
          <tr>
            <td>Độ phức tạp</td>
            <td>Thấp</td>
            <td>Trung bình</td>
            <td>Cao</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Kiểm tra luật trên read model</b>: "còn hàng không?" đọc từ projection cũ → bán quá số lượng. Luật phải nằm trong aggregate phía
          ghi.
        </li>
        <li>
          <b>Sự kiện kiểu CRUD</b>: <code>OrderUpdated {'{'}...toàn bộ dòng...{'}'}</code> mất hết ý nghĩa. Đặt tên theo nghiệp vụ:{' '}
          <code>ItemAdded</code>, <code>AddressChanged</code>, <code>Paid</code>.
        </li>
        <li>
          <b>Sửa sự kiện cũ</b>: sự kiện là bất biến. Đổi schema bằng <b>upcasting</b> (chuyển phiên bản cũ sang mới lúc đọc) hoặc sự kiện mới
          (<code>ItemAddedV2</code>), không UPDATE bảng events.
        </li>
        <li>
          <b>Projector không idempotent</b>: lưu checkpoint ngoài transaction của read model thì restart sẽ cộng tiền hai lần.
        </li>
        <li>
          <b>Aggregate quá to</b>: một stream "Shop" chứa mọi đơn sẽ có hàng triệu sự kiện và mọi lệnh tranh nhau một version. Mỗi đơn một
          stream.
        </li>
        <li>
          <b>Gọi side effect trong apply</b>: gửi email trong <code>apply</code> nghĩa là mỗi lần replay lại gửi email. Side effect thuộc về
          projector/handler sự kiện riêng (process manager, <a href="#/lesson/saga">saga</a>).
        </li>
      </ul>

      <h2>Góc senior</h2>
      <ul>
        <li>
          <b>Phát sự kiện ra ngoài</b>: sự kiện nội bộ của aggregate khác "integration event" cho service khác. Map và phát qua{' '}
          <a href="#/lesson/transactional-outbox">outbox</a> hoặc <a href="#/lesson/kafka">Kafka</a>, để đổi cấu trúc nội bộ không làm vỡ consumer
          bên ngoài.
        </li>
        <li>
          <b>Kafka không phải event store tốt cho aggregate</b>: không có optimistic concurrency theo stream và đọc một stream (một key) phải quét
          cả partition. Kafka hợp làm kênh phân phối sự kiện, không hợp làm chỗ nạp aggregate.
        </li>
        <li>
          <b>Đo lag projection</b> như đo consumer lag: <code>head_position − checkpoint</code> và thời gian tương ứng. Đặt SLO (vd p99 &lt; 1 s)
          và thiết kế UI theo đó.
        </li>
        <li>
          <b>Dữ liệu cá nhân</b>: lưu PII ngoài sự kiện (tham chiếu) hoặc mã hoá bằng khoá theo người dùng để "xoá" bằng cách huỷ khoá.
        </li>
        <li>
          Nhiều hệ thống chỉ cần <b>một phần</b>: CQRS với read model từ <a href="#/lesson/cdc">CDC</a>, hoặc bảng audit append-only bên cạnh CRUD.
          Chọn mức tối thiểu giải quyết được bài toán.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`-- Lịch sử của một đơn
SELECT version, type, data, created_at FROM events
WHERE stream_id = 'order-1001' ORDER BY version;

-- Projection lag
SELECT c.name, (SELECT max(position) FROM events) - c.position AS lag
FROM checkpoints c;

-- Trạng thái đơn lúc 10:05 (temporal query): replay tới thời điểm đó
SELECT type, data FROM events
WHERE stream_id = 'order-1001' AND created_at <= '2026-11-29 10:05'
ORDER BY version;`}</code>
      </pre>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>CQRS có bắt buộc đi kèm event sourcing không?</b> Không. CQRS chỉ là tách mô hình đọc và ghi; read model có thể dựng từ CDC, trigger
          hay sự kiện outbox.
        </li>
        <li>
          <b>Người dùng vừa ghi xong đọc lại không thấy, xử lý thế nào?</b> Trả version từ lệnh và cho query chờ tới version đó; hoặc optimistic UI;
          hoặc đọc từ phía ghi cho màn hình xác nhận.
        </li>
        <li>
          <b>Hai lệnh đồng thời trên cùng aggregate?</b> Append với expectedVersion; bên thua nhận conflict, nạp lại và quyết định lại.
        </li>
        <li>
          <b>Stream quá dài thì sao?</b> Snapshot định kỳ; hoặc thiết kế lại ranh giới aggregate (đóng sổ theo kỳ, ví dụ tài khoản theo tháng).
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'cqrs-event-sourcing',
  section: 'scale',
  order: 728,
  level: 'Senior',
  title: 'CQRS & event sourcing',
  short: 'CQRS & event sourcing',
  summary: 'Tách mô hình ghi và đọc, lưu chuỗi sự kiện thay vì trạng thái cuối, và dựng lại view từ sự kiện.',
  code: [
    { name: 'command', lang: 'go', source: '', variants: COMMAND, caption: 'Phía ghi: decide + apply + append' },
    { name: 'projector', lang: 'go', source: '', variants: PROJECTOR, caption: 'Dựng read model từ sự kiện' },
    { name: 'query', lang: 'go', source: '', variants: QUERY, caption: 'Phía đọc: read-your-writes' },
  ],
  inputs: [
    {
      key: 'focus',
      label: 'Trọng tâm',
      type: 'select',
      options: [
        { value: 'lag', label: 'Độ trễ projection (người dùng thấy dữ liệu cũ)' },
        { value: 'replay', label: 'Replay, snapshot, dựng lại projection' },
      ],
    },
  ],
  defaults: { focus: 'lag' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'UI · lệnh' },
    { tone: 'kernel', label: 'Command side · sự kiện bù trừ' },
    { tone: 'dns', label: 'Event store · sự kiện' },
    { tone: 'hw', label: 'Projector · read model' },
    { tone: 'net', label: 'Query side' },
    { tone: 'danger', label: 'Xung đột · dữ liệu cũ' },
  ],
};

export default lesson;
