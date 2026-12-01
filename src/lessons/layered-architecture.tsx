import type { CSSProperties, ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Packet, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Layer = 'caller' | 'ctl' | 'svc' | 'repo' | 'db';
type Style = 'fat' | 'layered';
type Wiring = 'new' | 'inject';
type Scen = 'http' | 'job' | 'test';

interface Line {
  t: string;
  tone?: Tone;
}
interface Card {
  title: string;
  tone: Tone;
  lines: Line[];
}
interface S {
  pkt: { at: Layer; text: string; tone: Tone } | null;
  hot: Layer[];
  done: { ctl: number; svc: number; repo: number };
  stock: number;
  orders: number;
  tx: 'none' | 'open' | 'commit' | 'rollback';
  dbErr: string | null;
  out: Card | null;
  depHl: string[];
}

/* ---------------- Code 5 ngôn ngữ ---------------- */

const FAT: CodeFile['variants'] = {
  go: {
    file: 'order_handler.go',
    source: `// order_handler.go: "fat controller", HTTP + luật + SQL chung một hàm
var db *sql.DB // biến toàn cục, mở trong main() «db»

func createOrder(w http.ResponseWriter, r *http.Request) { «route»
	var in struct{ SKU string; Qty int64; Coupon string } «parse»
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil || in.Qty <= 0 { «parse»
		http.Error(w, "bad request", http.StatusBadRequest) «parse»
		return
	}
	var price int64
	db.QueryRow("SELECT price FROM products WHERE sku = $1", in.SKU).Scan(&price) «sql»
	total := price * in.Qty «rules»
	if in.Coupon == "SALE20" { total -= min(total/5, 100_000) } // luật giảm giá nằm ở đây «rules,discount»
	tx, _ := db.Begin() // (bỏ qua xử lý lỗi cho gọn) «tx»
	res, _ := tx.Exec("UPDATE products SET stock = stock - $1 WHERE sku = $2 AND stock >= $1", in.Qty, in.SKU) «sql,tx»
	if n, _ := res.RowsAffected(); n == 0 { «rules»
		tx.Rollback(); http.Error(w, "out of stock", http.StatusConflict); return «rules»
	}
	var id int64
	tx.QueryRow("INSERT INTO orders(sku, qty, total) VALUES ($1, $2, $3) RETURNING id", in.SKU, in.Qty, total).Scan(&id) «sql,tx»
	tx.Commit() «tx»
	w.WriteHeader(http.StatusCreated) «respond»
	json.NewEncoder(w).Encode(map[string]int64{"id": id, "total": total}) «respond»
}
`,
  },
  node: {
    file: 'orders.route.ts',
    source: `// orders.route.ts: "fat controller", HTTP + luật + SQL chung một hàm
import { pool } from "./db"; // pool dùng chung, import thẳng «db»

app.post("/orders", async (req, res) => { «route»
  const { sku, qty, coupon } = req.body; «parse»
  if (!Number.isInteger(qty) || qty <= 0) return res.status(400).json({ error: "bad_request" }); «parse»
  const { rows } = await pool.query("SELECT price FROM products WHERE sku = $1", [sku]); «sql»
  let total = rows[0].price * qty; «rules»
  if (coupon === "SALE20") total -= Math.min(total / 5, 100_000); // luật giảm giá nằm ở đây «rules,discount»
  const client = await pool.connect(); «tx»
  try {
    await client.query("BEGIN"); «tx»
    const r = await client.query("UPDATE products SET stock = stock - $1 WHERE sku = $2 AND stock >= $1", [qty, sku]); «sql,tx»
    if (r.rowCount === 0) { «rules»
      await client.query("ROLLBACK"); «rules»
      return res.status(409).json({ error: "out_of_stock" }); «rules»
    }
    const o = await client.query("INSERT INTO orders(sku, qty, total) VALUES ($1, $2, $3) RETURNING id", [sku, qty, total]); «sql,tx»
    await client.query("COMMIT"); «tx»
    res.status(201).json({ id: o.rows[0].id, total }); «respond»
  } finally {
    client.release();
  }
});
`,
  },
  java: {
    file: 'OrderController.java',
    source: `// OrderController.java: "fat controller", HTTP + luật + SQL chung một hàm
@RestController
public class OrderController {
    @Autowired JdbcTemplate jdbc; // field injection, dính chặt vào JDBC «db»

    @PostMapping("/orders") @Transactional «route,tx»
    public ResponseEntity<?> create(@RequestBody Map<String, Object> body) { «route»
        String sku = (String) body.get("sku"); «parse»
        int qty = (Integer) body.get("qty"); «parse»
        if (qty <= 0) return ResponseEntity.badRequest().build(); «parse»
        long price = jdbc.queryForObject("SELECT price FROM products WHERE sku = ?", Long.class, sku); «sql»
        long total = price * qty; «rules»
        if ("SALE20".equals(body.get("coupon"))) total -= Math.min(total / 5, 100_000); // luật nằm ở đây «rules,discount»
        int n = jdbc.update("UPDATE products SET stock = stock - ? WHERE sku = ? AND stock >= ?", qty, sku, qty); «sql,tx»
        if (n == 0) return ResponseEntity.status(409).body(Map.of("error", "out_of_stock")); «rules»
        Long id = jdbc.queryForObject("INSERT INTO orders(sku, qty, total) VALUES (?, ?, ?) RETURNING id", «sql,tx»
                Long.class, sku, qty, total); «sql,tx»
        return ResponseEntity.status(201).body(Map.of("id", id, "total", total)); «respond»
    }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: "fat controller", HTTP + luật + SQL chung một endpoint (Dapper)
var dataSource = NpgsqlDataSource.Create(builder.Configuration.GetConnectionString("Db")!); «db»

app.MapPost("/orders", async (CreateOrder body) => «route»
{
    if (body.Qty <= 0) return Results.BadRequest(); «parse»
    await using var conn = await dataSource.OpenConnectionAsync(); «sql»
    var price = await conn.ExecuteScalarAsync<long>("SELECT price FROM products WHERE sku = @Sku", body); «sql»
    var total = price * body.Qty; «rules»
    if (body.Coupon == "SALE20") total -= Math.Min(total / 5, 100_000); // luật giảm giá nằm ở đây «rules,discount»
    await using var tx = await conn.BeginTransactionAsync(); «tx»
    var n = await conn.ExecuteAsync("UPDATE products SET stock = stock - @Qty WHERE sku = @Sku AND stock >= @Qty", body, tx); «sql,tx»
    if (n == 0) return Results.Conflict(new { error = "out_of_stock" }); // tx bị dispose → rollback «rules»
    var id = await conn.ExecuteScalarAsync<long>( «sql,tx»
        "INSERT INTO orders(sku, qty, total) VALUES (@Sku, @Qty, @total) RETURNING id", new { body.Sku, body.Qty, total }, tx); «sql,tx»
    await tx.CommitAsync(); «tx»
    return Results.Created($"/orders/{id}", new { id, total }); «respond»
});
`,
  },
  rust: {
    file: 'handlers.rs',
    source: `// handlers.rs: "fat controller", HTTP + luật + SQL chung một hàm (axum + sqlx)
async fn create_order(State(pool): State<PgPool>, «route,db»
                      Json(b): Json<CreateOrder>) -> Result<Response, AppError> { «route,parse»
    if b.qty <= 0 { return Ok(StatusCode::BAD_REQUEST.into_response()); } «parse»
    let price: i64 = sqlx::query_scalar("SELECT price FROM products WHERE sku = $1") «sql»
        .bind(&b.sku).fetch_one(&pool).await?; «sql»
    let mut total = price * b.qty; «rules»
    if b.coupon.as_deref() == Some("SALE20") { total -= (total / 5).min(100_000); } // luật nằm ở đây «rules,discount»
    let mut tx = pool.begin().await?; «tx»
    let n = sqlx::query("UPDATE products SET stock = stock - $1 WHERE sku = $2 AND stock >= $1") «sql,tx»
        .bind(b.qty).bind(&b.sku).execute(&mut *tx).await?.rows_affected(); «sql,tx»
    if n == 0 { return Ok((StatusCode::CONFLICT, "out_of_stock").into_response()); } // tx drop → rollback «rules»
    let id: i64 = sqlx::query_scalar("INSERT INTO orders(sku, qty, total) VALUES ($1, $2, $3) RETURNING id") «sql,tx»
        .bind(&b.sku).bind(b.qty).bind(total).fetch_one(&mut *tx).await?; «sql,tx»
    tx.commit().await?; «tx»
    Ok((StatusCode::CREATED, Json(json!({ "id": id, "total": total }))).into_response()) «respond»
}
`,
  },
};

const LAYERS: CodeFile['variants'] = {
  go: {
    file: 'order.go',
    source: `// controller: chỉ lo HTTP (net/http)
type OrderController struct{ svc *OrderService } «controller»

func (c *OrderController) Create(w http.ResponseWriter, r *http.Request) { «controller»
	var req CreateOrderRequest // DTO của HTTP «bind»
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Qty <= 0 { «bind,validate»
		writeJSON(w, 400, ErrBody{"invalid_body"}); return «validate»
	}
	o, err := c.svc.PlaceOrder(r.Context(), req.SKU, req.Qty, req.Coupon) «call»
	switch { «status»
	case errors.Is(err, ErrOutOfStock): writeJSON(w, 409, ErrBody{"out_of_stock"}) «status»
	case err != nil: writeJSON(w, 500, ErrBody{"internal"}) «status»
	default: writeJSON(w, 201, OrderResponse{ID: o.ID, Total: o.Total}) «status»
	}
}

// service: luật nghiệp vụ, không biết HTTP lẫn SQL
type OrderService struct{ repo OrderRepository; tx TxRunner } «service»

func (s *OrderService) PlaceOrder(ctx context.Context, sku string, qty int64, coupon string) (o Order, err error) { «service»
	err = s.tx.InTx(ctx, func(ctx context.Context) error { // ranh giới transaction «tx»
		p, err := s.repo.FindProduct(ctx, sku) «rules»
		if err != nil { return err }
		o = Order{SKU: sku, Qty: qty, Total: applyCoupon(p.Price*qty, coupon)} «rules,price»
		if ok, err := s.repo.ReserveStock(ctx, sku, qty); err != nil || !ok { «stock»
			return cmp.Or(err, ErrOutOfStock) // hết hàng: lỗi nghiệp vụ → rollback «stock»
		}
		return s.repo.Save(ctx, &o) «save»
	})
	return o, err
}

func applyCoupon(total int64, code string) int64 { «price»
	if code == "SALE20" { return total - min(total/5, 100_000) } // tối đa 100k «price»
	return total
}
`,
  },
  node: {
    file: 'orders.ts',
    source: `// controller: chỉ lo HTTP (Express 5 + zod)
export class OrderController { «controller»
  constructor(private readonly svc: OrderService) {} «controller»
  create = async (req: Request, res: Response) => { «controller»
    const body = CreateOrderDto.safeParse(req.body); // DTO: sku, qty, coupon? «bind»
    if (!body.success) return res.status(400).json({ error: "invalid_body" }); // qty > 0 «validate»
    try {
      const o = await this.svc.placeOrder(body.data.sku, body.data.qty, body.data.coupon); «call»
      res.status(201).json({ id: o.id, total: o.total }); «status»
    } catch (e) {
      if (e instanceof OutOfStockError) return res.status(409).json({ error: "out_of_stock" }); «status»
      throw e; // middleware lỗi chung trả 500 «status»
    }
  };
}

// service: luật nghiệp vụ, không biết HTTP lẫn SQL
export class OrderService { «service»
  constructor(private readonly repo: OrderRepository, private readonly tx: TxRunner) {} «service»
  placeOrder(sku: string, qty: number, coupon?: string): Promise<Order> { «service»
    return this.tx.run(async () => { // ranh giới transaction «tx»
      const p = await this.repo.findProduct(sku); «rules»
      const total = applyCoupon(p.price * qty, coupon); «rules,price»
      if (!(await this.repo.reserveStock(sku, qty))) throw new OutOfStockError(sku); // → rollback «stock»
      return this.repo.save({ sku, qty, total }); «save»
    });
  }
}

export const applyCoupon = (total: number, code?: string) => «price»
  code === "SALE20" ? total - Math.min(total / 5, 100_000) : total; // tối đa 100k «price»
`,
  },
  java: {
    file: 'OrderService.java',
    source: `// Controller: chỉ lo HTTP
@RestController «controller»
class OrderController { «controller»
    private final OrderService svc; «controller»
    OrderController(OrderService svc) { this.svc = svc; } // constructor injection «controller»

    @PostMapping("/orders") «controller»
    ResponseEntity<OrderResponse> create(@Valid @RequestBody CreateOrderRequest req) { // DTO, @Positive qty «bind,validate»
        Order o = svc.placeOrder(req.sku(), req.qty(), req.coupon()); «call»
        return ResponseEntity.status(201).body(new OrderResponse(o.id(), o.total())); «status»
    }
    @ExceptionHandler(OutOfStockException.class) «status»
    ResponseEntity<Map<String, String>> outOfStock() { return ResponseEntity.status(409).body(Map.of("error", "out_of_stock")); } «status»
}

// Service: luật nghiệp vụ, không biết HTTP lẫn SQL
@Service «service»
class OrderService { «service»
    private final OrderRepository repo; «service»
    OrderService(OrderRepository repo) { this.repo = repo; } «service»

    @Transactional // ranh giới transaction: RuntimeException → rollback «tx»
    public Order placeOrder(String sku, int qty, String coupon) { «service»
        Product p = repo.findProduct(sku); «rules»
        long total = applyCoupon(p.price() * qty, coupon); «rules,price»
        if (!repo.reserveStock(sku, qty)) throw new OutOfStockException(sku); «stock»
        return repo.save(new Order(null, sku, qty, total)); «save»
    }
    static long applyCoupon(long total, String code) { «price»
        return "SALE20".equals(code) ? total - Math.min(total / 5, 100_000) : total; // tối đa 100k «price»
    }
}
`,
  },
  csharp: {
    file: 'OrderService.cs',
    source: `// Controller (minimal API): chỉ lo HTTP; OrderService được tiêm từ container
app.MapPost("/orders", async (CreateOrderRequest req, OrderService svc) => «controller,bind»
{
    if (req.Qty <= 0) return Results.ValidationProblem(new Dictionary<string, string[]> { ["qty"] = ["phải > 0"] }); «validate»
    try
    {
        var o = await svc.PlaceOrderAsync(req.Sku, req.Qty, req.Coupon); «call»
        return Results.Created($"/orders/{o.Id}", new OrderResponse(o.Id, o.Total)); «status»
    }
    catch (OutOfStockException) { return Results.Conflict(new { error = "out_of_stock" }); } «status»
});

// Service: luật nghiệp vụ, không biết HTTP lẫn SQL
public class OrderService(IOrderRepository repo, IUnitOfWork uow) // primary constructor = constructor injection «service»
{
    public async Task<Order> PlaceOrderAsync(string sku, int qty, string? coupon) «service»
    {
        await using var tx = await uow.BeginAsync(); // ranh giới transaction «tx»
        var p = await repo.FindProductAsync(sku); «rules»
        var total = ApplyCoupon(p.Price * qty, coupon); «rules,price»
        if (!await repo.ReserveStockAsync(sku, qty)) throw new OutOfStockException(sku); // chưa commit → rollback «stock»
        var order = await repo.SaveAsync(new Order(0, sku, qty, total)); «save»
        await tx.CommitAsync(); «tx»
        return order;
    }

    public static long ApplyCoupon(long total, string? code) => «price»
        code == "SALE20" ? total - Math.Min(total / 5, 100_000) : total; // tối đa 100k «price»
}
`,
  },
  rust: {
    file: 'order.rs',
    source: `// controller: chỉ lo HTTP (axum)
async fn create_order(State(svc): State<Arc<OrderService>>, «controller»
                      Json(req): Json<CreateOrderRequest>) -> Result<(StatusCode, Json<OrderResponse>), ApiError> { «controller,bind»
    req.validate()?; // crate validator: qty >= 1, sai → 400 «validate»
    let o = svc.place_order(&req.sku, req.qty, req.coupon.as_deref()).await?; «call»
    Ok((StatusCode::CREATED, Json(OrderResponse { id: o.id, total: o.total }))) «status»
}
// impl From<DomainError> for ApiError: OutOfStock → 409, còn lại → 500 «status»

// service: luật nghiệp vụ, không biết HTTP lẫn SQL
pub struct OrderService { repo: Arc<dyn OrderRepo> } «service»

impl OrderService { «service»
    pub fn new(repo: Arc<dyn OrderRepo>) -> Self { Self { repo } } // constructor injection «service»
    pub async fn place_order(&self, sku: &str, qty: i64, coupon: Option<&str>) -> Result<Order, DomainError> { «service»
        let mut tx = self.repo.begin().await?; // ranh giới transaction «tx»
        let p = tx.find_product(sku).await?; «rules»
        let total = apply_coupon(p.price * qty, coupon); «rules,price»
        if !tx.reserve_stock(sku, qty).await? { return Err(DomainError::OutOfStock); } // tx drop → rollback «stock»
        let order = tx.save(sku, qty, total).await?; «save»
        tx.commit().await?; «tx»
        Ok(order)
    }
}

fn apply_coupon(total: i64, code: Option<&str>) -> i64 { «price»
    if code == Some("SALE20") { total - (total / 5).min(100_000) } else { total } // tối đa 100k «price»
}
`,
  },
};

const WIRING: CodeFile['variants'] = {
  go: {
    file: 'main.go',
    source: `// port: interface do tầng service định nghĩa, theo nhu cầu của nó «port»
type OrderRepository interface { «port»
	FindProduct(ctx context.Context, sku string) (Product, error) «port»
	ReserveStock(ctx context.Context, sku string, qty int64) (bool, error) «port»
	Save(ctx context.Context, o *Order) error «port»
}

// adapter Postgres (pgx): chỉ chứa SQL; conn(ctx) lấy tx trong ctx nếu có
func (r *PgOrderRepo) ReserveStock(ctx context.Context, sku string, qty int64) (bool, error) { «repo»
	tag, err := r.conn(ctx).Exec(ctx, "UPDATE products SET stock = stock - $1 WHERE sku = $2 AND stock >= $1", qty, sku) «repo,sql»
	return tag.RowsAffected() == 1, err «repo»
}

// composition root: nối mọi thứ MỘT lần, trong main()
func main() { «root»
	pool := must(pgxpool.New(context.Background(), os.Getenv("DATABASE_URL"))) «root»
	svc := &OrderService{repo: &PgOrderRepo{pool}, tx: PgTx{pool}} // constructor injection «inject»
	go runMarketplaceSync(svc) // job nền dùng lại đúng service đó «job»
	http.HandleFunc("POST /orders", (&OrderController{svc}).Create) «root»
	log.Fatal(http.ListenAndServe(":8080", nil)) «root»
}

// ✗ new trực tiếp: service tự tạo repo bên trong, không ai thay được
// func NewOrderService() *OrderService { pool := must(pgxpool.New(…, os.Getenv("DATABASE_URL"))); … } «hardwired»

// unit test: tiêm fake in-memory, không cần Postgres
func TestSale20Capped(t *testing.T) { «test»
	svc := &OrderService{repo: NewFakeRepo(Product{SKU: "TSHIRT-01", Price: 250_000, Stock: 5}), tx: NoTx{}} «test,fake»
	o, err := svc.PlaceOrder(context.Background(), "TSHIRT-01", 4, "SALE20") «test»
	if err != nil || o.Total != 900_000 { t.Fatalf("total = %d, err = %v; want 900000", o.Total, err) } «test»
}
`,
  },
  node: {
    file: 'main.ts',
    source: `// port: interface do tầng service định nghĩa, theo nhu cầu của nó «port»
export interface OrderRepository { «port»
  findProduct(sku: string): Promise<Product>; «port»
  reserveStock(sku: string, qty: number): Promise<boolean>; «port»
  save(o: NewOrder): Promise<Order>; «port»
}

// adapter Postgres (pg): chỉ chứa SQL; db() lấy client của transaction hiện tại
export class PgOrderRepo implements OrderRepository { «repo»
  constructor(private readonly pool: Pool) {} «repo»
  async reserveStock(sku: string, qty: number) { «repo»
    const r = await this.db().query("UPDATE products SET stock = stock - $1 WHERE sku = $2 AND stock >= $1", [qty, sku]); «repo,sql»
    return r.rowCount === 1; «repo»
  } // findProduct, save tương tự
}

// composition root: nối mọi thứ MỘT lần, khi khởi động
const pool = new Pool({ connectionString: process.env.DATABASE_URL }); «root»
const svc = new OrderService(new PgOrderRepo(pool), new PgTx(pool)); // constructor injection «inject»
app.post("/orders", new OrderController(svc).create); «root»
startMarketplaceSync(svc); // job nền dùng lại đúng service đó «job»

// ✗ new trực tiếp, trong constructor của OrderService:
//   this.repo = new PgOrderRepo(new Pool({ connectionString: process.env.DATABASE_URL })); «hardwired»

// unit test (vitest): tiêm fake in-memory, không cần Postgres
test("SALE20 giảm tối đa 100k", async () => { «test»
  const svc = new OrderService(new FakeOrderRepo([{ sku: "TSHIRT-01", price: 250_000, stock: 5 }]), noTx); «test,fake»
  const o = await svc.placeOrder("TSHIRT-01", 4, "SALE20"); «test»
  expect(o.total).toBe(900_000); «test»
});
`,
  },
  java: {
    file: 'Wiring.java',
    source: `// Port: interface do tầng service định nghĩa, theo nhu cầu của nó «port»
public interface OrderRepository { «port»
    Product findProduct(String sku); «port»
    boolean reserveStock(String sku, int qty); «port»
    Order save(Order o); «port»
}

// Adapter Postgres (JdbcClient): chỉ chứa SQL
@Repository «repo»
class JdbcOrderRepository implements OrderRepository { «repo»
    private final JdbcClient jdbc; «repo»
    JdbcOrderRepository(JdbcClient jdbc) { this.jdbc = jdbc; } «repo»
    public boolean reserveStock(String sku, int qty) { «repo»
        return jdbc.sql("UPDATE products SET stock = stock - :q WHERE sku = :s AND stock >= :q") «repo,sql»
                .param("q", qty).param("s", sku).update() == 1; «repo,sql»
    } // findProduct, save tương tự
}

// Composition root: Spring quét @Service/@Repository, tự gọi constructor và tiêm «root,inject»
@SpringBootApplication class ShopApplication { public static void main(String[] a) { SpringApplication.run(ShopApplication.class, a); } } «root»

// Job nền dùng lại đúng service đó (MarketplaceSync nhận OrderService qua constructor)
@Scheduled(fixedDelay = 60_000) void sync() { marketplace.pull().forEach(m -> svc.placeOrder(m.sku(), m.qty(), m.coupon())); } «job»

// ✗ new trực tiếp, trong OrderService: repo = new JdbcOrderRepository(JdbcClient.create(dataSourceFromEnv())); «hardwired»

// Unit test (JUnit 5): tiêm fake in-memory, không cần Spring lẫn Postgres
@Test void sale20IsCappedAt100k() { «test»
    var svc = new OrderService(new FakeOrderRepository(new Product("TSHIRT-01", 250_000, 5))); «test,fake»
    assertEquals(900_000, svc.placeOrder("TSHIRT-01", 4, "SALE20").total()); «test»
}
`,
  },
  csharp: {
    file: 'Wiring.cs',
    source: `// Port: interface do tầng service định nghĩa, theo nhu cầu của nó «port»
public interface IOrderRepository «port»
{
    Task<Product> FindProductAsync(string sku); «port»
    Task<bool> ReserveStockAsync(string sku, int qty); «port»
    Task<Order> SaveAsync(Order o); «port»
}

// Adapter Postgres (Dapper): chỉ chứa SQL
public class PgOrderRepository(DbSession db) : IOrderRepository «repo»
{
    public async Task<bool> ReserveStockAsync(string sku, int qty) => «repo»
        await db.Conn.ExecuteAsync("UPDATE products SET stock = stock - @qty WHERE sku = @sku AND stock >= @qty", «repo,sql»
            new { sku, qty }, db.Tx) == 1; «repo,sql»
    // FindProductAsync, SaveAsync tương tự
}

// Composition root: đăng ký một lần, container tự nối theo constructor «root»
builder.Services.AddNpgsqlDataSource(builder.Configuration.GetConnectionString("Db")!); «root»
builder.Services.AddScoped<DbSession>().AddScoped<IUnitOfWork>(sp => sp.GetRequiredService<DbSession>()); «root»
builder.Services.AddScoped<IOrderRepository, PgOrderRepository>().AddScoped<OrderService>(); «inject»
builder.Services.AddHostedService<MarketplaceSync>(); // job nền: mỗi lượt tạo scope, lấy OrderService «job»

// ✗ new trực tiếp, trong OrderService: repo = new PgOrderRepository(new DbSession(Environment.GetEnvironmentVariable("DB"))); «hardwired»

// Unit test (xUnit): tiêm fake in-memory, không cần Postgres
[Fact] public async Task Sale20_IsCappedAt100k() «test»
{
    var svc = new OrderService(new FakeOrderRepository(new Product("TSHIRT-01", 250_000, 5)), new NoopUnitOfWork()); «test,fake»
    Assert.Equal(900_000, (await svc.PlaceOrderAsync("TSHIRT-01", 4, "SALE20")).Total); «test»
}
`,
  },
  rust: {
    file: 'main.rs',
    source: `// port: trait do tầng service định nghĩa, theo nhu cầu của nó «port»
#[async_trait] pub trait OrderRepo: Send + Sync { «port»
    async fn begin(&self) -> Result<Box<dyn OrderTx>, DomainError>; «port»
}
#[async_trait] pub trait OrderTx: Send { // find_product, reserve_stock, save, commit «port»
    async fn reserve_stock(&mut self, sku: &str, qty: i64) -> Result<bool, DomainError>; «port»
}

// adapter Postgres (sqlx): chỉ chứa SQL
#[async_trait] impl OrderTx for PgOrderTx { «repo»
    async fn reserve_stock(&mut self, sku: &str, qty: i64) -> Result<bool, DomainError> { «repo»
        let r = sqlx::query("UPDATE products SET stock = stock - $1 WHERE sku = $2 AND stock >= $1") «repo,sql»
            .bind(qty).bind(sku).execute(&mut *self.tx).await?; «repo,sql»
        Ok(r.rows_affected() == 1) «repo»
    } // find_product, save, commit tương tự
}

// composition root: nối tay một lần trong main(), không cần DI container
let pool = PgPool::connect(&std::env::var("DATABASE_URL")?).await?; «root»
let svc = Arc::new(OrderService::new(Arc::new(PgOrderRepo::new(pool)))); // constructor injection «inject»
tokio::spawn(marketplace_sync(svc.clone())); // job nền dùng lại đúng service đó «job»
let app = Router::new().route("/orders", post(create_order)).with_state(svc); «root»

// ✗ new trực tiếp, trong OrderService::new(): Self { repo: Arc::new(PgOrderRepo::from_env()) } «hardwired»

// unit test: tiêm fake in-memory, không cần Postgres
#[tokio::test] async fn sale20_is_capped_at_100k() { «test»
    let svc = OrderService::new(Arc::new(FakeRepo::with(Product::new("TSHIRT-01", 250_000, 5)))); «test,fake»
    assert_eq!(svc.place_order("TSHIRT-01", 4, Some("SALE20")).await.unwrap().total, 900_000); «test»
}
`,
  },
};

/* ---------------- Kịch bản ---------------- */

const L = (t: string, tone?: Tone): Line => ({ t, tone });
const vnd = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const PRICE = 250_000;
const CAP = 100_000;

function build(inputs: Record<string, unknown>) {
  const style: Style = inputs.style === 'fat' ? 'fat' : 'layered';
  const wiring: Wiring = inputs.wiring === 'new' ? 'new' : 'inject';
  const scen: Scen = inputs.scenario === 'job' ? 'job' : inputs.scenario === 'test' ? 'test' : 'http';
  const fat = style === 'fat';
  const fake = !fat && wiring === 'inject' && scen === 'test';

  const r = recorder<S>({
    pkt: null,
    hot: [],
    done: { ctl: 0, svc: 0, repo: 0 },
    stock: 5,
    orders: 1041,
    tx: 'none',
    dbErr: null,
    out: null,
    depHl: [],
  });
  const s = r.state;
  const pk = (at: Layer, text: string, tone: Tone) => {
    s.pkt = { at, text, tone };
    s.hot = [at];
  };
  const out = (title: string, tone: Tone, lines: Line[]) => {
    s.out = { title, tone, lines };
  };

  const qty = scen === 'http' ? 2 : 4;
  const gross = PRICE * qty;
  const disc = Math.min(gross / 5, CAP);
  const total = gross - disc;

  /* ---------- Mở đầu (chung) ---------- */
  const who =
    scen === 'http'
      ? 'Lần này request đến từ app mobile.'
      : scen === 'job'
        ? 'Lần này đơn hàng không đến qua HTTP mà từ một job nền đồng bộ đơn từ sàn thương mại điện tử.'
        : 'Lần này không có request thật: ta viết unit test để chắc luật giảm giá đúng.';
  r.step(
    {
      title: 'Bài toán: tạo đơn hàng POST /orders',
      note: (
        <>
          <p>
            API bán áo nhận <code>{'{ sku, qty, coupon }'}</code>. Luật: giá lấy từ database (250 000đ/áo); mã <b>SALE20</b> giảm 20% nhưng{' '}
            <b>tối đa 100 000đ</b>; không bán quá tồn kho (đang còn 5); giữ hàng và ghi đơn phải cùng thành công hoặc cùng thất bại.
          </p>
          <p>
            {who} Code đang được viết theo kiểu <b>{fat ? 'fat controller: mọi thứ trong một handler' : 'phân tầng controller → service → repository'}</b>
            {fat ? '' : wiring === 'inject' ? ', phụ thuộc được tiêm qua constructor' : ', nhưng service tự new repository bên trong'}.
          </p>
        </>
      ),
      code: fat ? 'fat:@route' : 'layers:@controller,@service',
      log: log.app(`POST /orders sku=TSHIRT-01 qty=${qty} coupon=SALE20`),
    },
    () => {
      out('Yêu cầu', 'app', [
        L('POST /orders', 'app'),
        L(`{ "sku": "TSHIRT-01", "qty": ${qty}, "coupon": "SALE20" }`),
        L(''),
        L('Luật nghiệp vụ:', 'kernel'),
        L('• giá = products.price × qty', 'kernel'),
        L('• SALE20: −20%, tối đa 100 000đ', 'kernel'),
        L('• qty > tồn kho → từ chối (409)', 'kernel'),
        L('• giữ hàng + ghi đơn: một transaction', 'kernel'),
      ]);
    },
  );

  r.step(
    {
      title: 'Ba loại việc khác nhau trong một request',
      note: (
        <>
          <p>
            Tạo một đơn hàng cần ba loại việc: <b>HTTP</b> (đọc JSON, kiểm tra đầu vào, chọn status code), <b>nghiệp vụ</b> (tính giá, áp mã, kiểm
            tồn kho) và <b>lưu trữ</b> (SQL, transaction). Chúng thay đổi vì những lý do khác nhau, bởi những người khác nhau: app mobile cần thêm
            field → sửa HTTP; marketing đổi mã giảm giá → sửa luật; DBA tách bảng → sửa SQL.
          </p>
          <p>
            {fat
              ? 'Fat controller nhét cả ba vào một hàm. Hình bên trên: một hộp duy nhất, ba cột việc không có ranh giới.'
              : 'Kiến trúc phân tầng cho mỗi loại một chỗ: Controller (HTTP), Service (luật), Repository (SQL). Tầng trên gọi tầng dưới, không bao giờ ngược lại.'}
          </p>
        </>
      ),
      code: fat ? 'fat:@parse,@rules,@sql' : 'layers:@bind,@price,@save',
      log: log.app('concerns: HTTP | business rules | persistence'),
    },
    (st) => {
      st.hot = ['ctl', 'svc', 'repo'];
      out('Mỗi loại việc đổi vì ai?', 'muted', [
        L('HTTP        ← team mobile, chuẩn API', 'app'),
        L('  JSON, validate, status code', 'muted'),
        L('Nghiệp vụ   ← marketing, kế toán', 'kernel'),
        L('  giá, giảm giá, tồn kho', 'muted'),
        L('Lưu trữ     ← DBA, hiệu năng', 'hw'),
        L('  SQL, index, transaction', 'muted'),
        L(''),
        L(fat ? 'Fat controller: cả ba trong 1 hàm ~20 dòng' : 'Phân tầng: mỗi loại một nơi', fat ? 'danger' : 'ok'),
      ]);
    },
  );

  r.step(
    {
      title: 'Ai tạo ra các đối tượng?',
      note: fat ? (
        <>
          <p>
            Handler cần một kết nối database.{' '}
            {wiring === 'new'
              ? 'Ở đây nó dùng thẳng một biến toàn cục db được mở trong main(): ai cũng đọc/ghi được, test nào cũng dùng chung.'
              : 'Ở đây pool được truyền vào handler từ main() (giống State<PgPool> của axum). Tốt hơn biến toàn cục một chút: test có thể trỏ handler tới một database khác.'}
          </p>
          <p>Nhưng dù được tiêm hay không, handler vẫn cần một Postgres thật để chạy, vì SQL nằm ngay trong nó. Không có chỗ nào để thay bằng thứ khác.</p>
        </>
      ) : wiring === 'inject' ? (
        <>
          <p>
            <b>Dependency injection</b>: OrderService không tự tạo thứ nó cần. Nó khai báo "tôi cần một <code>OrderRepository</code>" trong
            constructor, và ai đó đưa vào. "Ai đó" là <b>composition root</b>: một chỗ duy nhất (thường là <code>main()</code>) tạo pool, tạo
            PgOrderRepo, tiêm vào service, tiêm service vào controller.
          </p>
          <p>
            Spring và ASP.NET Core có <b>DI container</b> làm việc này tự động theo constructor. Go và Rust thường nối tay trong main: vài dòng,
            đọc là hiểu, lỗi thiếu phụ thuộc bị compiler bắt.
          </p>
        </>
      ) : (
        <>
          <p>
            Service ở đây tự <code>new PgOrderRepo(...)</code> bên trong constructor, tự đọc <code>DATABASE_URL</code>. Nhìn thì gọn: ai dùng chỉ
            cần <code>new OrderService()</code>.
          </p>
          <p>
            Cái giá: service <b>dính chặt</b> vào Postgres. Interface <code>OrderRepository</code> có đó nhưng vô dụng, vì không ai từ bên ngoài
            đưa được một bản khác vào. Mỗi nơi new service còn tạo thêm một connection pool riêng.
          </p>
        </>
      ),
      code: fat ? 'fat:@db' : wiring === 'inject' ? 'wiring:@root,@inject' : 'wiring:@hardwired',
      log: log.os(fat ? (wiring === 'new' ? 'db: global *sql.DB' : 'db: pool injected into handler') : wiring === 'inject' ? 'wire: pool → PgOrderRepo → OrderService → OrderController' : 'OrderService(): new PgOrderRepo(env DATABASE_URL)'),
    },
    (st) => {
      st.hot = [];
      st.depHl = ['root'];
      out(
        'Đồ thị phụ thuộc (hình bên trái)',
        fat ? 'muted' : wiring === 'inject' ? 'ok' : 'danger',
        fat
          ? [L('handler → db pool → Postgres', 'hw'), L(''), L('Muốn chạy handler: phải có Postgres.', 'danger'), L('Muốn đổi DB: sửa handler.', 'danger')]
          : wiring === 'inject'
            ? [
                L('main():', 'muted'),
                L('  pool = Pool(DATABASE_URL)'),
                L('  repo = PgOrderRepo(pool)', 'hw'),
                L('  svc  = OrderService(repo)   ← tiêm', 'kernel'),
                L('  ctl  = OrderController(svc) ← tiêm', 'app'),
                L(''),
                L('Service chỉ biết interface OrderRepository.', 'ok'),
              ]
            : [
                L('OrderService():', 'muted'),
                L('  this.repo = new PgOrderRepo(', 'danger'),
                L('      Pool(env.DATABASE_URL))', 'danger'),
                L(''),
                L('Không ai từ ngoài đổi được repo.', 'danger'),
                L('Mỗi lần new service = thêm 1 pool.', 'danger'),
              ],
      );
    },
  );

  if (!fat) {
    r.step(
      wiring === 'inject'
        ? {
            title: 'Vòng đời: tạo một lần, dùng cho mọi request',
            note: (
              <>
                <p>
                  Pool, PgOrderRepo, OrderService, OrderController được tạo <b>một lần</b> lúc khởi động và dùng chung cho hàng nghìn request đồng
                  thời. Chúng làm được vậy vì <b>không giữ trạng thái của request</b>: dữ liệu từng request đi qua tham số (sku, qty, ctx), còn
                  transaction sống trong một lời gọi <code>PlaceOrder</code>.
                </p>
                <p>
                  Bẫy kinh điển: thêm field <code>lastOrder</code> vào một service singleton cho "tiện". Hai request song song ghi đè field của nhau
                  và một khách thấy đơn của khách khác. Container có thêm vòng đời <b>scoped</b> (một instance mỗi request, ví dụ{' '}
                  <code>AddScoped</code> trong ASP.NET Core) cho những thứ như DbContext.
                </p>
              </>
            ),
            code: 'wiring:@root,@inject',
            log: log.os('startup: 1 pool (10 conns), 1 repo, 1 service, 1 controller'),
          }
        : {
            title: 'Mỗi lần new service là một connection pool mới',
            note: (
              <>
                <p>
                  Vì service tự mở pool bên trong, mọi nơi <code>new OrderService()</code> đều mở thêm một pool. API một cái, job nền một cái nữa,
                  mỗi cái đọc cấu hình riêng.
                </p>
                <p>
                  Tệ hơn khi ai đó new service <b>trong mỗi request</b>: pool mặc định 10 kết nối (node-pg, HikariCP), 30 request đồng thời là 30
                  pool, có thể tới 300 kết nối, trong khi Postgres mặc định <code>max_connections = 100</code>. Kết quả:{' '}
                  <code>FATAL: sorry, too many clients already</code> đúng lúc đông khách nhất. Xem{' '}
                  <a href="#/lesson/connection-pool">Connection pool</a>.
                </p>
              </>
            ),
            code: 'wiring:@hardwired',
            log: log.warn('FATAL: sorry, too many clients already (max_connections=100)'),
          },
      () =>
        out(
          wiring === 'inject' ? 'Vòng đời các đối tượng' : 'Pool sinh ra ở đâu?',
          wiring === 'inject' ? 'ok' : 'danger',
          wiring === 'inject'
            ? [
                L('pool            1 cho cả app', 'hw'),
                L('PgOrderRepo     1, không giữ state', 'hw'),
                L('OrderService    1, không giữ state', 'kernel'),
                L('OrderController 1', 'app'),
                L('transaction     mỗi lời gọi PlaceOrder', 'muted'),
                L('DTO, Order      mỗi request', 'muted'),
                L(''),
                L('✗ field lastOrder trong singleton → race', 'danger'),
              ]
            : [
                L('API:  new OrderService() → pool #1', 'danger'),
                L('Job:  new OrderService() → pool #2', 'danger'),
                L(''),
                L('new mỗi request (30 đồng thời):', 'muted'),
                L('  30 pool × 10 kết nối = 300', 'danger'),
                L('  Postgres max_connections = 100', 'hw'),
                L('  → too many clients already', 'danger'),
              ],
        ),
    );
  }

  /* ---------- Kịch bản: request HTTP ---------- */
  if (scen === 'http' && !fat) {
    r.step(
      {
        title: 'Controller: JSON → DTO',
        note: (
          <>
            <p>
              Request tới <b>controller</b>. Việc đầu tiên: đọc body JSON thành một <b>DTO</b> (Data Transfer Object):{' '}
              <code>CreateOrderRequest</code>, một kiểu dữ liệu chỉ mô tả hình dạng của request HTTP. Framework làm phần lớn việc này
              (<code>@RequestBody</code>, model binding, <code>Json&lt;T&gt;</code>).
            </p>
          </>
        ),
        code: 'layers:@bind',
        log: log.app('bind CreateOrderRequest{sku:TSHIRT-01, qty:2, coupon:SALE20}'),
      },
      (st) => {
        pk('ctl', 'POST /orders', 'app');
        st.done.ctl = 1;
        st.depHl = ['ctl'];
      },
    );

    r.step(
      {
        title: 'DTO ở biên, entity ở trong',
        note: (
          <>
            <p>
              Cùng một "đơn hàng" có ba hình dạng: <code>CreateOrderRequest</code> (client gửi gì), <code>Order</code> (nghiệp vụ hiểu gì),
              dòng trong bảng <code>orders</code> (database lưu gì). Controller dịch DTO ↔ entity ở biên.
            </p>
            <p>
              Vì sao không dùng thẳng entity làm DTO? Client sẽ gửi được cả <code>total</code> hay <code>status</code> (mass assignment: tự đặt giá
              0đ), và response lộ những cột nội bộ như giá vốn. Đổi tên một cột DB cũng làm vỡ API của app mobile.
            </p>
          </>
        ),
        code: 'layers:@bind,@status',
        log: log.app('DTO in: sku, qty, coupon | DTO out: id, total'),
      },
      () =>
        out('Ba hình dạng của một đơn hàng', 'app', [
          L('CreateOrderRequest  (HTTP vào)', 'app'),
          L('  sku, qty, coupon'),
          L('Order               (nghiệp vụ)', 'kernel'),
          L('  id, sku, qty, total, status'),
          L('orders              (bảng SQL)', 'hw'),
          L('  id, sku, qty, total, cost, created_at'),
          L('OrderResponse       (HTTP ra)', 'app'),
          L('  id, total     ← không lộ cost', 'ok'),
        ]),
    );

    r.step(
      {
        title: 'Validate ở controller: sai thì 400, không chạm DB',
        note: (
          <>
            <p>
              <code>qty = 2 &gt; 0</code>, sku có mặt: hợp lệ. Nếu client gửi <code>qty: -3</code> hay JSON hỏng, controller trả <b>400</b> ngay,
              không một câu SQL nào chạy, service không bị gọi.
            </p>
            <p>
              Lưu ý ranh giới: controller kiểm tra <b>hình dạng</b> (kiểu, bắt buộc, &gt; 0). Còn "còn đủ hàng không" là luật nghiệp vụ, cần dữ liệu
              thật, thuộc về service.
            </p>
          </>
        ),
        code: 'layers:@validate',
        log: log.ok('validate: ok'),
      },
      (st) => {
        st.done.ctl = 2;
      },
    );

    r.step(
      {
        title: 'Controller gọi service bằng giá trị thuần',
        note: (
          <>
            <p>
              Controller gọi <code>PlaceOrder("TSHIRT-01", 2, "SALE20")</code>. Không truyền <code>http.Request</code>, không truyền DTO HTTP: chỉ
              giá trị thuần. Nhờ vậy service <b>không biết</b> mình đang được gọi từ HTTP, từ job nền, từ gRPC hay từ test.
            </p>
          </>
        ),
        code: 'layers:@call',
        log: log.app('OrderService.PlaceOrder(TSHIRT-01, 2, SALE20)'),
      },
      (st) => {
        pk('svc', 'PlaceOrder(…, 2, …)', 'kernel');
        st.done.ctl = 3;
        st.depHl = ['ctl', 'svc'];
      },
    );
  }

  if (scen === 'job' && !fat) {
    r.step(
      {
        title: 'Job nền: một kênh gọi thứ hai',
        note: (
          <>
            <p>
              Cửa hàng bắt đầu bán trên sàn. Job <code>MarketplaceSync</code> chạy mỗi phút, kéo đơn mới từ API của sàn: đơn #88123,{' '}
              <b>4 áo, mã SALE20</b>. Không có HTTP request nào từ client, không có JSON body, không có header.
            </p>
            <p>Job cần đúng những luật như API: giá, mã giảm giá, tồn kho, transaction.</p>
          </>
        ),
        code: 'wiring:@job',
        log: log.app('marketplace-sync: pulled order #88123 (TSHIRT-01 × 4, SALE20)'),
      },
      (st) => {
        pk('caller', 'đơn sàn #88123', 'dns');
        st.depHl = ['job'];
      },
    );

    r.step(
      {
        title: 'Job gọi thẳng service, bỏ qua controller',
        note: (
          <>
            <p>
              Vì service nhận giá trị thuần, job gọi <code>PlaceOrder("TSHIRT-01", 4, "SALE20")</code> trực tiếp. Controller không tham gia (mờ
              đi trong hình): đó là việc của HTTP, job không cần.
            </p>
            <p>
              Job dùng <b>cùng một instance</b> service do composition root tạo, nên dùng chung connection pool, chung cấu hình. Không copy dòng
              luật nào.
            </p>
          </>
        ),
        code: 'layers:@service',
        log: log.app('OrderService.PlaceOrder(TSHIRT-01, 4, SALE20)'),
      },
      (st) => {
        pk('svc', 'PlaceOrder(…, 4, …)', 'kernel');
        st.depHl = ['job', 'svc'];
      },
    );
  }

  if (scen === 'test' && !fat) {
    if (wiring === 'inject') {
      r.step(
        {
          title: 'Unit test là một composition root khác',
          note: (
            <>
              <p>
                Test muốn kiểm luật "SALE20 tối đa 100k": 4 áo = 1 000 000đ, giảm 20% là 200 000đ nhưng bị chặn ở 100 000đ, mong đợi{' '}
                <b>900 000đ</b>.
              </p>
              <p>
                Test tự nối phụ thuộc theo cách của nó: tạo <code>FakeOrderRepo</code> giữ dữ liệu trong một map (TSHIRT-01: 250 000đ, còn 5),
                một <code>NoTx</code> không làm gì, rồi tiêm vào <code>OrderService</code>. Service không nhận ra khác biệt: nó chỉ biết interface.
              </p>
            </>
          ),
          code: 'wiring:@test,@fake',
          log: log.app('test: svc = OrderService(FakeOrderRepo{TSHIRT-01: 250000, stock 5}, NoTx)'),
        },
        (st) => {
          pk('caller', 'TestSale20', 'ok');
          st.depHl = ['root', 'impl', 'svc'];
        },
      );
    } else {
      r.step(
        {
          title: 'Unit test: không có chỗ để đưa fake vào',
          note: (
            <>
              <p>
                Test muốn kiểm "SALE20 tối đa 100k" (4 áo → mong đợi 900 000đ). Nhưng <code>new OrderService()</code> không nhận tham số: bên trong
                nó tự tạo <code>PgOrderRepo</code> từ <code>DATABASE_URL</code>.
              </p>
              <p>Test không thể thay repository. Muốn chạy được, nó phải có một Postgres thật với đúng dữ liệu.</p>
            </>
          ),
          code: 'wiring:@hardwired',
          log: log.warn('test: svc = NewOrderService()  // dials DATABASE_URL'),
        },
        (st) => {
          pk('caller', 'TestSale20', 'ok');
          st.depHl = ['root', 'svc', 'impl'];
        },
      );
    }
    r.step(
      {
        title: 'Test gọi service trực tiếp',
        note: (
          <>
            <p>
              Test gọi <code>PlaceOrder("TSHIRT-01", 4, "SALE20")</code>. Không dựng HTTP server, không tạo request giả, không parse JSON: luật
              nghiệp vụ nằm ở service nên test chạm thẳng vào nó.
            </p>
          </>
        ),
        code: 'wiring:@test',
        log: log.app('PlaceOrder(TSHIRT-01, 4, SALE20)'),
      },
      (st) => {
        pk('svc', 'PlaceOrder(…, 4, …)', 'kernel');
      },
    );
  }

  /* ---------- Luồng service → repository (phân tầng) ---------- */
  if (!fat) {
    const viaFake = fake;
    const laptop = !fake && scen === 'test';
    r.step(
      {
        title: 'Service mở transaction',
        note: (
          <>
            <p>
              Service quyết định <b>ranh giới transaction</b>, vì chỉ nó biết những bước nào phải cùng thành công: giữ hàng và ghi đơn. Repository
              không biết điều đó: mỗi hàm của nó chỉ là một câu SQL.
            </p>
            <p>
              {viaFake
                ? 'Trong test, NoTx chỉ gọi thẳng hàm bên trong: không có transaction nào để mở.'
                : 'Ở production đây là BEGIN trên một connection lấy từ pool; các lệnh SQL sau đều chạy trên connection đó.'}
            </p>
          </>
        ),
        code: 'layers:@tx',
        log: viaFake ? log.app('NoTx.InTx: run fn directly') : log.os('BEGIN'),
      },
      (st) => {
        st.done.svc = 1;
        if (!viaFake) st.tx = 'open';
      },
    );

    r.step(
      {
        title: viaFake ? 'repo.FindProduct: đọc từ map trong RAM' : 'repo.FindProduct: SELECT price',
        note: viaFake ? (
          <>
            <p>
              Service gọi <code>repo.FindProduct</code>. Fake trả về <code>{'{price: 250000, stock: 5}'}</code> từ một map: vài trăm nano giây,
              không mạng, không đĩa, không phụ thuộc dữ liệu của ai.
            </p>
          </>
        ) : (
          <>
            <p>
              Service gọi <code>repo.FindProduct("TSHIRT-01")</code>. Repository là nơi duy nhất biết SQL:{' '}
              <code>SELECT price FROM products WHERE sku = $1</code>, rồi map dòng kết quả thành <code>Product</code>.
            </p>
            {laptop && <p>Trên laptop của bạn, DATABASE_URL trỏ tới database dev dùng chung của cả nhóm. Kết nối + truy vấn mất ~0.4 s.</p>}
          </>
        ),
        code: 'layers:@rules',
        log: viaFake ? log.app('fake.FindProduct → {price:250000, stock:5}') : log.os("SELECT price FROM products WHERE sku = 'TSHIRT-01'"),
      },
      (st) => {
        pk(viaFake ? 'repo' : 'db', viaFake ? 'FindProduct' : 'SELECT price', 'hw');
        st.done.repo = 1;
        st.depHl = viaFake ? ['impl'] : ['impl', 'db'];
      },
    );

    r.step(
      {
        title: `Service tính tiền: ${vnd(total)}đ`,
        note: (
          <>
            <p>
              Giá về service: {vnd(PRICE)} × {qty} = <b>{vnd(gross)}đ</b>. SALE20 giảm 20% = {vnd(gross / 5)}đ,{' '}
              {gross / 5 > CAP ? (
                <>
                  <b>vượt trần</b> 100 000đ nên chỉ giảm 100 000đ
                </>
              ) : (
                'chưa vượt trần 100 000đ'
              )}
              . Tổng: <b>{vnd(total)}đ</b>.
            </p>
            <p>
              <code>applyCoupon</code> là hàm thuần: vào số, ra số, không I/O. Đây là phần đáng test kỹ nhất và cũng dễ test nhất. Nó không cần
              interface, không cần mock.
            </p>
          </>
        ),
        code: 'layers:@price',
        log: log.app(`price: ${gross} − min(${gross / 5}, ${CAP}) = ${total}`),
      },
      (st) => {
        pk('svc', `total = ${vnd(total)}`, 'kernel');
        st.done.svc = 3;
        st.depHl = ['svc'];
        out('Tính tiền ở service', 'kernel', [
          L(`giá       ${vnd(PRICE)} × ${qty} = ${vnd(gross)}`),
          L(`SALE20    20% = ${vnd(gross / 5)}`),
          L(`trần      min(${vnd(gross / 5)}, ${vnd(CAP)}) = ${vnd(disc)}`, gross / 5 > CAP ? 'danger' : undefined),
          L(`tổng      ${vnd(gross)} − ${vnd(disc)} = ${vnd(total)}`, 'ok'),
          L(''),
          L('applyCoupon: hàm thuần, không I/O', 'muted'),
        ]);
      },
    );

    r.step(
      {
        title: viaFake ? 'Giữ hàng trong fake: stock 5 → 1' : 'repo.ReserveStock: UPDATE có điều kiện',
        note: viaFake ? (
          <>
            <p>Fake trừ tồn kho trong map: 5 → 1 và trả về true. Fake vẫn phải làm đúng "hợp đồng" của interface: nếu không đủ hàng thì trả false.</p>
            <p>
              Fake khác mock: fake là một bản cài đặt đơn giản chạy thật (map), mock thì kiểm "hàm X được gọi với tham số Y". Với repository, fake
              thường cho test ít giòn hơn.
            </p>
          </>
        ) : (
          <>
            <p>
              <code>UPDATE products SET stock = stock - {qty} WHERE sku = $2 AND stock &gt;= {qty}</code>. Điều kiện <code>stock &gt;= qty</code>{' '}
              nằm ngay trong câu UPDATE nên hai request đồng thời không thể cùng giữ món hàng cuối cùng. 1 dòng bị ảnh hưởng: đủ hàng, stock 5 →{' '}
              {5 - qty}.
            </p>
            <p>
              Repository trả về <code>true/false</code>. Còn "hết hàng thì làm gì" (báo lỗi, xếp hàng chờ) là quyết định của service.
            </p>
          </>
        ),
        code: viaFake ? 'layers:@stock' : 'wiring:@repo,@sql',
        log: viaFake ? log.app(`fake.ReserveStock → true (stock 5 → ${5 - qty})`) : log.os(`UPDATE products … AND stock >= ${qty} → UPDATE 1`),
      },
      (st) => {
        pk(viaFake ? 'repo' : 'db', viaFake ? 'ReserveStock(4)' : 'UPDATE stock', 'hw');
        st.stock = 5 - qty;
        st.done.repo = 2;
        st.done.svc = 4;
        st.depHl = viaFake ? ['impl'] : ['impl', 'db'];
      },
    );

    r.step(
      {
        title: viaFake ? 'Lưu đơn vào fake' : 'repo.Save: INSERT … RETURNING id',
        note: viaFake ? (
          <p>Fake gán id = 1 và cất đơn vào một danh sách, để test có thể đọc lại nếu cần kiểm "đã lưu đúng đơn chưa".</p>
        ) : (
          <>
            <p>
              <code>INSERT INTO orders(sku, qty, total) VALUES (…, {qty}, {total}) RETURNING id</code> trả về id 1042. Câu này chạy trên{' '}
              <b>cùng connection, cùng transaction</b> với câu UPDATE: nếu INSERT lỗi, tồn kho cũng được trả lại.
            </p>
          </>
        ),
        code: 'layers:@save',
        log: viaFake ? log.app('fake.Save → id=1') : log.os(`INSERT INTO orders … RETURNING id → 1042`),
      },
      (st) => {
        pk(viaFake ? 'repo' : 'db', viaFake ? 'Save(order)' : 'INSERT orders', 'hw');
        st.orders += 1;
        st.done.repo = 3;
      },
    );

    r.step(
      {
        title: viaFake ? 'Xong, service trả Order' : 'COMMIT: cả hai thay đổi cùng có hiệu lực',
        note: viaFake ? (
          <p>Hàm trong NoTx kết thúc không lỗi; service trả về Order với total {vnd(total)}đ cho test.</p>
        ) : (
          <>
            <p>
              Hàm bên trong transaction kết thúc không lỗi nên service <b>COMMIT</b>. Nếu ở giữa có lỗi (hết hàng, mất kết nối), mọi thứ{' '}
              <b>ROLLBACK</b>: không có chuyện trừ kho mà không có đơn.
            </p>
            <p>
              Đặt transaction ở service thay vì ở controller: job nền và test gọi service cũng được hưởng đúng ranh giới đó. Đặt ở repository thì mỗi
              câu SQL một transaction, mất tính "cùng thành công". Xem thêm <a href="#/lesson/transactions-acid">Transaction & ACID</a>.
            </p>
          </>
        ),
        code: 'layers:@tx',
        log: viaFake ? log.ok(`PlaceOrder → Order{id:1, total:${total}}`) : log.os('COMMIT'),
      },
      (st) => {
        pk('svc', `Order{total:${total}}`, 'ok');
        st.done.svc = 5;
        if (!viaFake) st.tx = 'commit';
        st.depHl = ['svc'];
      },
    );
  }

  /* ---------- Kết thúc từng kịch bản (phân tầng) ---------- */
  if (!fat && scen === 'http') {
    r.step(
      {
        title: 'Controller: Order → 201 Created',
        note: (
          <>
            <p>
              Controller nhận <code>Order</code>, dịch sang <code>OrderResponse {'{ id: 1042, total: 400000 }'}</code> và chọn status{' '}
              <b>201 Created</b>. Chọn status code là việc của HTTP, nên nằm ở controller.
            </p>
          </>
        ),
        code: 'layers:@status',
        log: log.ok('201 Created {"id":1042,"total":400000}'),
      },
      (st) => {
        pk('caller', '201 Created', 'ok');
        st.done.ctl = 4;
        st.tx = 'none';
        st.depHl = ['ctl'];
        out('Kết quả', 'ok', [
          L('POST /orders  → 201 Created', 'ok'),
          L('{ "id": 1042, "total": 400000 }'),
          L(''),
          L('Đã chạy: 3 câu SQL trong 1 transaction', 'hw'),
          L('Controller: 0 câu SQL, 0 luật', 'app'),
          L('Service:    0 câu SQL, 0 status code', 'kernel'),
          L('Repository: 0 luật, 0 status code', 'hw'),
        ]);
      },
    );

    r.step(
      {
        title: 'Nếu hết hàng: lỗi nghiệp vụ → 409',
        note: (
          <>
            <p>
              Giả sử client đặt 9 áo. <code>ReserveStock</code> cập nhật 0 dòng, trả false. Service trả lỗi nghiệp vụ <code>ErrOutOfStock</code>,
              transaction rollback. Controller dịch lỗi đó thành <b>409 Conflict</b>.
            </p>
            <p>
              Service không viết "409" ở đâu cả. Cùng lỗi đó, job nền có thể dịch thành "đánh dấu đơn chờ hàng", gRPC dịch thành{' '}
              <code>FAILED_PRECONDITION</code>. Mỗi kênh tự trình bày lỗi theo cách của nó.
            </p>
          </>
        ),
        code: 'layers:@stock,@status',
        log: [log.warn('qty=9: UPDATE 0 → ErrOutOfStock → ROLLBACK'), log.warn('409 Conflict {"error":"out_of_stock"}')],
      },
      () =>
        out('Lỗi đi qua các tầng', 'danger', [
          L('repo:    UPDATE … stock >= 9 → 0 dòng', 'hw'),
          L('         → false'),
          L('service: return ErrOutOfStock', 'kernel'),
          L('         → ROLLBACK'),
          L('ctl:     ErrOutOfStock → 409 Conflict', 'app'),
          L('         { "error": "out_of_stock" }'),
          L(''),
          L('job nền: cùng lỗi → "chờ hàng"', 'dns'),
        ]),
    );
  }

  if (!fat && scen === 'job') {
    r.step(
      {
        title: `Job lưu đơn đúng luật: ${vnd(total)}đ`,
        note: (
          <>
            <p>
              Job ghi log "synced #88123 → order 1042, total 900000". Đơn từ sàn và đơn từ app đi qua <b>cùng một dòng</b>{' '}
              <code>applyCoupon</code>, nên cùng bị chặn ở 100 000đ.
            </p>
            <p>
              Khi gặp <code>ErrOutOfStock</code>, job không trả 409 cho ai cả: nó đánh dấu đơn sàn là "chờ hàng" và thử lại sau. Cùng lỗi nghiệp vụ,
              khác cách trình bày.
            </p>
          </>
        ),
        code: 'wiring:@job',
        log: log.ok('marketplace-sync: #88123 → order 1042 total=900000'),
      },
      (st) => {
        pk('caller', 'order 1042', 'ok');
        st.tx = 'none';
        st.depHl = ['job'];
      },
    );

    r.step(
      {
        title: 'Marketing đổi trần còn 80k: sửa một dòng',
        note: (
          <>
            <p>
              Tháng sau, marketing đổi trần SALE20 từ 100k xuống 80k. Bạn sửa <b>một dòng</b> trong <code>applyCoupon</code>, unit test bắt ngay nếu
              sai, và cả API lẫn job đều theo luật mới trong cùng một lần deploy.
            </p>
            <p>Đây là lợi ích lớn nhất của tách service: luật nghiệp vụ có đúng một nơi ở, mọi kênh gọi vào đó.</p>
          </>
        ),
        code: 'layers:@price',
        log: log.app('diff: min(total/5, 100_000) → min(total/5, 80_000)  (1 file, 1 dòng)'),
      },
      (st) => {
        st.pkt = null;
        st.hot = ['svc'];
        st.depHl = ['svc', 'ctl', 'job'];
        out('Hai kênh, một luật', 'ok', [
          L('                 qty 4 + SALE20', 'muted'),
          L(`App (HTTP)   →  ${vnd(total)}đ`, 'app'),
          L(`Job sàn      →  ${vnd(total)}đ`, 'dns'),
          L(''),
          L('Đổi trần 100k → 80k:', 'kernel'),
          L('  sửa 1 dòng trong applyCoupon', 'kernel'),
          L('  cả hai kênh: 920 000đ', 'ok'),
        ]);
      },
    );
  }

  if (!fat && scen === 'test') {
    if (fake) {
      r.step(
        {
          title: 'assert total == 900 000 → PASS trong 3 ms',
          note: (
            <>
              <p>
                Service trả 900 000đ, đúng mong đợi. Cả test chạy khoảng <b>3 ms</b>, không cần Docker, không cần mạng, chạy song song thoải mái vì
                mỗi test có fake riêng.
              </p>
              <p>
                Viết 50 ca cho luật giá (không mã, đúng 500k, qty lớn, hết hàng trả <code>ErrOutOfStock</code>…) tốn khoảng 0.1 s: chạy được mỗi lần
                lưu file. Xem <a href="#/lesson/unit-testing">Unit test, mock & kim tự tháp kiểm thử</a>.
              </p>
            </>
          ),
          code: 'wiring:@test',
          log: log.ok('--- PASS: TestSale20Capped (0.00s)  ok  shop/order  0.003s'),
        },
        (st) => {
          pk('caller', 'PASS 3 ms', 'ok');
          out('Kết quả test', 'ok', [
            L('=== RUN   TestSale20Capped'),
            L('--- PASS: TestSale20Capped (0.00s)', 'ok'),
            L('ok    shop/order   0.003s', 'ok'),
            L(''),
            L('50 ca luật giá  ≈ 0.1 s', 'ok'),
            L('cần Postgres?   không', 'ok'),
            L('chạy song song? được', 'ok'),
          ]);
        },
      );

      r.step(
        {
          title: 'Fake không thay được integration test',
          note: (
            <>
              <p>
                Unit test chứng minh <b>luật</b> đúng. Nó không chứng minh câu SQL trong <code>PgOrderRepo</code> đúng: sai tên cột, thiếu{' '}
                <code>AND stock &gt;= $1</code>, vi phạm ràng buộc… chỉ lộ ra với Postgres thật.
              </p>
              <p>
                Vì thế mỗi adapter cần vài <a href="#/lesson/integration-testing">integration test</a> chạy với database thật (Testcontainers), còn
                hàng chục biến thể của luật thì để unit test lo.
              </p>
            </>
          ),
          code: 'wiring:@repo,@sql',
          log: log.app('unit: rules (fake) | integration: PgOrderRepo (real Postgres)'),
        },
        (st) => {
          st.pkt = null;
          st.hot = ['repo', 'db'];
          out('Mỗi loại test kiểm một thứ', 'muted', [
            L('Unit test + fake repo', 'ok'),
            L('  luật giá, giảm giá, lỗi hết hàng'),
            L('  ms/test, hàng chục ca'),
            L('Integration test + Postgres thật', 'hw'),
            L('  SQL, ràng buộc, transaction'),
            L('  ~50 ms/test, vài ca cho mỗi repo'),
          ]);
        },
      );
    } else {
      r.step(
        {
          title: 'Lần 1 trên laptop: PASS sau 1.2 s, nhưng làm bẩn DB',
          note: (
            <>
              <p>
                Test pass: 900 000đ. Nhưng nó mất <b>1.2 s</b> (mở pool, 3 câu SQL qua mạng) và đã <b>ghi thật</b> vào database dev dùng chung:
                tồn kho TSHIRT-01 còn 1, thêm một đơn rác.
              </p>
            </>
          ),
          code: 'wiring:@hardwired',
          log: log.ok('--- PASS: TestSale20Capped (1.21s)'),
        },
        (st) => {
          pk('caller', 'PASS 1.2 s', 'ok');
          out('Lần chạy 1 (laptop)', 'kernel', [
            L('--- PASS: TestSale20Capped (1.21s)', 'ok'),
            L(''),
            L('DB dev dùng chung sau test:', 'muted'),
            L('  products TSHIRT-01: stock 1', 'danger'),
            L('  orders: +1 đơn rác', 'danger'),
          ]);
        },
      );

      r.step(
        {
          title: 'Lần 2: FAIL vì lần 1 đã trừ kho',
          note: (
            <>
              <p>
                Chạy lại: stock chỉ còn 1, đặt 4 → <code>ErrOutOfStock</code>. Test đỏ dù không ai sửa code. Đây là <b>flaky test</b>: kết quả phụ
                thuộc dữ liệu còn sót lại, thứ tự chạy, và việc đồng nghiệp có đang dùng DB dev không.
              </p>
            </>
          ),
          code: 'layers:@stock',
          log: log.warn('--- FAIL: TestSale20Capped: err = out of stock'),
        },
        (st) => {
          pk('db', 'UPDATE → 0 dòng', 'danger');
          st.tx = 'rollback';
          out('Lần chạy 2 (laptop)', 'danger', [
            L('--- FAIL: TestSale20Capped (0.41s)', 'danger'),
            L('    total = 0, err = out of stock;', 'danger'),
            L('    want 900000', 'danger'),
            L(''),
            L('Code không đổi, kết quả đổi: flaky.', 'muted'),
          ]);
        },
      );

      r.step(
        {
          title: 'Trên CI: không có Postgres → connection refused',
          note: (
            <>
              <p>
                CI runner không có Postgres, <code>DATABASE_URL</code> rỗng nên driver thử <code>localhost:5432</code>:{' '}
                <code>connection refused</code>. Cả pipeline đỏ vì một test chỉ muốn kiểm một phép nhân.
              </p>
              <p>
                Cách sửa không phải "cài Postgres lên CI cho unit test", mà là cho OrderService <b>nhận repository qua constructor</b>. Đổi input
                "Cách nối phụ thuộc" sang constructor injection để thấy khác biệt.
              </p>
            </>
          ),
          code: 'wiring:@hardwired',
          log: log.warn('dial tcp 127.0.0.1:5432: connect: connection refused'),
        },
        (st) => {
          pk('caller', 'FAIL', 'danger');
          st.tx = 'none';
          st.dbErr = 'CI: connection refused';
          out('CI pipeline', 'danger', [
            L('--- FAIL: TestSale20Capped (0.00s)', 'danger'),
            L('    failed to connect to', 'danger'),
            L('    `host=localhost user=… database=…`:', 'danger'),
            L('    dial tcp 127.0.0.1:5432:', 'danger'),
            L('    connect: connection refused', 'danger'),
            L('FAIL  shop/order  0.012s', 'danger'),
          ]);
        },
      );
    }
  }

  /* ---------- Fat controller ---------- */
  if (fat && scen === 'http') {
    r.step(
      {
        title: 'Handler đọc body và validate',
        note: (
          <>
            <p>
              Request vào thẳng hàm <code>createOrder</code>. Dòng đầu đọc JSON, dòng sau kiểm <code>qty &gt; 0</code>. Đến đây chưa có gì sai:
              đó đúng là việc của tầng HTTP.
            </p>
          </>
        ),
        code: 'fat:@parse',
        log: log.app('createOrder: parse body ok'),
      },
      (st) => {
        pk('ctl', 'POST /orders', 'app');
        st.done.ctl = 1;
      },
    );
    r.step(
      {
        title: 'Câu SELECT nằm ngay trong handler',
        note: (
          <>
            <p>
              Ngay dòng tiếp theo, handler tự viết SQL: <code>SELECT price FROM products WHERE sku = $1</code>. Hàm xử lý HTTP giờ phải biết tên
              bảng, tên cột, cách lấy connection.
            </p>
          </>
        ),
        code: 'fat:@sql',
        log: log.os("SELECT price FROM products WHERE sku = 'TSHIRT-01'"),
      },
      (st) => {
        pk('db', 'SELECT price', 'hw');
        st.done.repo = 1;
      },
    );
    r.step(
      {
        title: `Luật giảm giá cũng ở đây: ${vnd(total)}đ`,
        note: (
          <>
            <p>
              {vnd(PRICE)} × {qty} = {vnd(gross)}đ, SALE20 giảm {vnd(disc)}đ → <b>{vnd(total)}đ</b>. Kết quả đúng. Nhưng luật nghiệp vụ quan trọng
              nhất của cửa hàng giờ nằm giữa đoạn đọc JSON và đoạn viết SQL, trong một hàm nhận <code>http.Request</code>.
            </p>
          </>
        ),
        code: 'fat:@rules,@discount',
        log: log.app(`total = ${gross} - min(${gross / 5}, ${CAP}) = ${total}`),
      },
      (st) => {
        pk('svc', `total = ${vnd(total)}`, 'kernel');
        st.done.svc = 2;
      },
    );
    r.step(
      {
        title: 'BEGIN, UPDATE tồn kho',
        note: (
          <p>
            Handler tự mở transaction và trừ kho với điều kiện <code>stock &gt;= qty</code>: 5 → 3. Hết hàng thì nó tự rollback và tự viết 409.
            Transaction, SQL, luật và status code đan vào nhau trong 4 dòng.
          </p>
        ),
        code: 'fat:@tx',
        log: [log.os('BEGIN'), log.os('UPDATE products … AND stock >= 2 → UPDATE 1')],
      },
      (st) => {
        pk('db', 'UPDATE stock', 'hw');
        st.tx = 'open';
        st.stock = 3;
        st.done.repo = 2;
        st.done.svc = 3;
      },
    );
    r.step(
      {
        title: 'INSERT, COMMIT',
        note: <p>Ghi đơn, lấy id 1042, commit. Về mặt chức năng, mọi thứ chạy đúng y như bản phân tầng.</p>,
        code: 'fat:@tx',
        log: [log.os('INSERT INTO orders … RETURNING id → 1042'), log.os('COMMIT')],
      },
      (st) => {
        pk('db', 'INSERT orders', 'hw');
        st.orders += 1;
        st.tx = 'commit';
        st.done.repo = 3;
      },
    );
    r.step(
      {
        title: '201 Created: chạy đúng, vậy vấn đề ở đâu?',
        note: (
          <>
            <p>
              Client nhận <code>201 {'{ id: 1042, total: 400000 }'}</code>. Với một endpoint, fat controller chạy tốt và ngắn hơn. Vấn đề không
              nằm ở lúc chạy, mà ở lúc <b>thay đổi</b>: hàm này có ba lý do để bị sửa, và luật nghiệp vụ bị nhốt trong một hàm chỉ gọi được qua
              HTTP.
            </p>
            <p>Đổi kịch bản sang "gọi lại từ job nền" hoặc "chạy unit test" để thấy cái giá thật.</p>
          </>
        ),
        code: 'fat:@respond',
        log: log.ok('201 Created {"id":1042,"total":400000}'),
      },
      (st) => {
        pk('caller', '201 Created', 'ok');
        st.done.ctl = 3;
        st.tx = 'none';
        out('Một hàm, ba lý do để sửa', 'danger', [
          L('createOrder() ~20 dòng:', 'muted'),
          L('  HTTP     5 dòng  (parse, 400, 409, 201)', 'app'),
          L('  luật     4 dòng  (giá, SALE20, hết hàng)', 'kernel'),
          L('  SQL/tx   7 dòng  (SELECT, BEGIN, UPDATE…)', 'hw'),
          L(''),
          L('Gọi luật từ chỗ khác?  phải qua HTTP', 'danger'),
          L('Test luật?             cần HTTP + Postgres', 'danger'),
        ]);
      },
    );
    r.step(
      {
        title: 'Endpoint thứ hai cũng cần giá: copy lần một',
        note: (
          <>
            <p>
              App cần màn hình giỏ hàng hiện "tạm tính" trước khi đặt: <code>GET /cart/preview</code>. Không có hàm nào để gọi, nên dev copy đoạn
              SELECT + tính SALE20 sang handler mới. Ngay trong tầng HTTP, luật đã có <b>hai bản</b>.
            </p>
            <p>
              Lần sau sửa luật mà quên một bản, khách thấy giỏ hàng 800 000đ nhưng bị trừ 900 000đ lúc thanh toán: lỗi khách hàng gọi tổng đài
              nhiều nhất.
            </p>
          </>
        ),
        code: 'fat:@rules,@discount',
        log: log.warn('grep -rn "SALE20" → order_handler.go:12, cart_handler.go:9'),
      },
      (st) => {
        st.pkt = null;
        st.hot = ['svc'];
        out('grep -rn "SALE20" .', 'danger', [
          L('order_handler.go:12:', 'app'),
          L('  total -= min(total/5, 100_000)'),
          L('cart_handler.go:9:', 'app'),
          L('  total -= min(total/5, 100_000)'),
          L(''),
          L('2 bản của 1 luật, chưa kể job nền.', 'danger'),
        ]);
      },
    );
  }

  if (fat && scen === 'job') {
    r.step(
      {
        title: 'Job nền cần tạo đơn, nhưng luật nằm trong handler HTTP',
        note: (
          <>
            <p>
              Job <code>MarketplaceSync</code> kéo đơn #88123 từ sàn: 4 áo, SALE20. Nó cần đúng luật của API. Nhưng luật nằm trong{' '}
              <code>createOrder(w, r)</code>, một hàm đòi <code>http.Request</code> và ghi kết quả vào <code>ResponseWriter</code>. Job không gọi
              được.
            </p>
            <p>
              Hai lối thoát tệ: job tự gọi API của chính mình qua HTTP (thêm token, timeout, retry, một vòng mạng), hoặc <b>copy-paste</b> đoạn
              luật + SQL sang job. Sáu tháng trước, nhóm đã chọn copy-paste.
            </p>
          </>
        ),
        code: 'fat:@route',
        log: log.app('marketplace-sync: pulled order #88123 (TSHIRT-01 × 4, SALE20)'),
      },
      (st) => {
        pk('caller', 'đơn sàn #88123', 'dns');
        st.hot = ['caller'];
        st.depHl = ['job'];
      },
    );
    r.step(
      {
        title: 'Lối thoát 1: job gọi API của chính mình qua HTTP?',
        note: (
          <>
            <p>
              Job có thể <code>POST http://localhost:8080/orders</code>. Luật không bị copy, nhưng job giờ cần token dịch vụ, timeout, xử lý lỗi
              mạng, thêm 5–20 ms mỗi đơn, và phải parse JSON lỗi để biết "hết hàng" hay "lỗi server".
            </p>
            <p>
              Nguy hiểm nhất: timeout xong retry trong khi request đầu thực ra đã thành công → <b>tạo đơn hai lần</b>, trừ kho hai lần, trừ khi API
              có Idempotency-Key. Nhóm thấy phiền, nên chọn lối thoát 2: copy-paste.
            </p>
          </>
        ),
        code: 'fat:@route',
        log: log.warn('POST /orders → timeout 2s → retry → 2 orders for #88123'),
      },
      (st) => {
        st.hot = ['caller', 'ctl'];
        out('Hai lối thoát, đều tệ', 'danger', [
          L('1. Job gọi HTTP vào chính API', 'muted'),
          L('   + token, timeout, retry, parse lỗi'),
          L('   + 5–20 ms/đơn, nguy cơ tạo đơn 2 lần', 'danger'),
          L('2. Copy luật + SQL sang job', 'muted'),
          L('   + nhanh, đơn giản lúc đầu'),
          L('   + hai bản sẽ lệch nhau', 'danger'),
          L(''),
          L('Lối thoát đúng: tách service', 'ok'),
        ]);
      },
    );
    r.step(
      {
        title: 'Hai tháng trước: trần 100k chỉ được thêm vào handler',
        note: (
          <>
            <p>
              Sau một đợt khuyến mãi lỗ, kế toán yêu cầu SALE20 giảm tối đa 100 000đ. Dev sửa đúng chỗ mình biết: dòng <code>min(total/5, 100_000)</code>{' '}
              trong handler. Không ai nhớ job có một bản copy.
            </p>
            <p>Code review không bắt được: diff chỉ có một file, và trông hoàn toàn đúng.</p>
          </>
        ),
        code: 'fat:@discount',
        log: log.warn('git log: "discount: cap SALE20 at 100k" (1 file changed: order_handler.go)'),
      },
      (st) => {
        st.hot = ['caller', 'svc'];
        out('Hai bản của cùng một luật', 'danger', [
          L('order_handler.go (HTTP):', 'app'),
          L('  total -= min(total/5, 100_000)', 'ok'),
          L(''),
          L('marketplace_sync.go (job, bản copy):', 'dns'),
          L('  total -= total / 5', 'danger'),
          L('  // chưa có trần, không ai nhớ', 'danger'),
        ]);
      },
    );
    r.step(
      {
        title: 'Job tự SELECT giá bằng SQL của riêng nó',
        note: <p>Job chạy câu SELECT copy từ handler, lấy giá 250 000đ. Câu SQL cũng có hai bản: đổi tên cột thì phải nhớ sửa cả hai.</p>,
        code: 'fat:@sql',
        log: log.os("SELECT price FROM products WHERE sku = 'TSHIRT-01'"),
      },
      (st) => {
        pk('db', 'SELECT price', 'hw');
      },
    );
    r.step(
      {
        title: 'Job tính theo luật cũ: 800 000đ thay vì 900 000đ',
        note: (
          <>
            <p>
              1 000 000 − 20% = <b>800 000đ</b>. Đúng ra là 1 000 000 − min(200 000, 100 000) = <b>900 000đ</b>. Mỗi đơn từ sàn có SALE20 bị giảm
              dư 100 000đ.
            </p>
          </>
        ),
        code: 'fat:@discount',
        log: log.warn('marketplace-sync: total = 1000000 - 200000 = 800000  (thiếu trần)'),
      },
      (st) => {
        pk('caller', 'total = 800 000', 'danger');
        st.hot = ['caller'];
      },
    );
    r.step(
      {
        title: 'UPDATE kho, INSERT đơn: lưu số sai',
        note: <p>Job trừ kho (5 → 1), ghi đơn 1042 với total 800 000đ, commit. Không có lỗi nào, không có cảnh báo nào: dữ liệu sai một cách im lặng.</p>,
        code: 'fat:@tx',
        log: [log.os('BEGIN'), log.os('UPDATE products … → UPDATE 1'), log.os('INSERT INTO orders … total=800000'), log.os('COMMIT')],
      },
      (st) => {
        pk('db', 'INSERT orders', 'hw');
        st.stock = 1;
        st.orders += 1;
        st.tx = 'commit';
      },
    );
    r.step(
      {
        title: 'Cuối tháng: đối soát lệch 360 triệu',
        note: (
          <>
            <p>
              Sàn gửi khoảng 120 đơn SALE20 mỗi ngày. 120 × 100 000đ × 30 ngày = <b>360 000 000đ</b> giảm dư, phát hiện khi kế toán đối soát cuối
              tháng. Bug không nằm ở dòng nào sai, mà ở chỗ một luật có <b>hai nơi ở</b>.
            </p>
            <p>Hướng sửa: tách luật ra một service nhận giá trị thuần; handler và job cùng gọi nó. Chọn kiểu code "phân tầng" để xem.</p>
          </>
        ),
        code: 'fat:@rules',
        log: log.warn('reconcile 2024-11: marketplace SALE20 over-discount = 360,000,000đ'),
      },
      (st) => {
        st.pkt = null;
        st.hot = [];
        st.tx = 'none';
        out('Đối soát cuối tháng', 'danger', [
          L('                  qty 4 + SALE20', 'muted'),
          L('App (HTTP)   →  900 000đ', 'app'),
          L('Job sàn      →  800 000đ  ✗', 'danger'),
          L(''),
          L('120 đơn/ngày × 100 000đ × 30 ngày', 'muted'),
          L('= 360 000 000đ giảm dư', 'danger'),
        ]);
      },
    );
  }

  if (fat && scen === 'test') {
    r.step(
      {
        title: 'Muốn test luật giá: phải dựng cả HTTP lẫn DB',
        note: (
          <>
            <p>
              Bạn chỉ muốn kiểm một phép tính: 4 áo + SALE20 = 900 000đ. Nhưng phép tính nằm trong handler, nên test phải tạo request HTTP giả (
              <code>httptest</code>, MockMvc, <code>WebApplicationFactory</code>, supertest) và handler sẽ chạy SQL thật.
            </p>
            <p>
              {wiring === 'new'
                ? 'Biến db là toàn cục: test phải gán nó trỏ tới một Postgres thật trước khi chạy, và các test không thể chạy song song vì dùng chung biến đó.'
                : 'Handler nhận pool từ ngoài nên test có thể trỏ tới một Postgres riêng (Testcontainers, khởi động ~3 s). Đỡ hơn, nhưng vẫn là Postgres thật.'}
            </p>
          </>
        ),
        code: 'fat:@route',
        log: log.app(wiring === 'new' ? 'test: db = sql.Open(TEST_DATABASE_URL)  // global' : 'test: start postgres:16 container (3.1s)'),
      },
      (st) => {
        pk('caller', 'TestCreateOrder', 'ok');
        st.hot = ['caller', 'db'];
        st.depHl = ['root', 'db'];
      },
    );
    r.step(
      {
        title: 'Seed dữ liệu: INSERT sản phẩm',
        note: <p>Test phải tạo bảng (chạy migration) và INSERT sản phẩm TSHIRT-01 giá 250 000đ, tồn 5, rồi dọn dẹp sau mỗi test.</p>,
        code: 'fat:@sql',
        log: log.os("INSERT INTO products(sku, price, stock) VALUES ('TSHIRT-01', 250000, 5)"),
      },
      (st) => {
        pk('db', 'seed products', 'hw');
      },
    );
    r.step(
      {
        title: 'Dựng request HTTP giả cho một phép nhân',
        note: (
          <>
            <p>
              Test tạo body JSON <code>{'{"sku":"TSHIRT-01","qty":4,"coupon":"SALE20"}'}</code>, một request giả và một response recorder, rồi
              gọi handler. Phần lớn code test lo chuyện HTTP, không liên quan gì tới luật giảm giá cần kiểm.
            </p>
          </>
        ),
        code: 'fat:@route,@parse',
        log: log.app('httptest.NewRequest("POST", "/orders", body) → createOrder(rec, req)'),
      },
      (st) => {
        pk('ctl', 'POST /orders (giả)', 'app');
        st.hot = ['caller', 'ctl'];
        st.depHl = ['root', 'ctl'];
      },
    );
    r.step(
      {
        title: 'Request giả đi qua handler, chạy 3 câu SQL thật',
        note: <p>POST giả vào handler: parse, SELECT, tính tiền, BEGIN, UPDATE, INSERT, COMMIT, viết response. Mọi thứ thật, trừ cái client.</p>,
        code: 'fat:@tx',
        log: [log.os('SELECT price … ; BEGIN; UPDATE products …; INSERT INTO orders …; COMMIT')],
      },
      (st) => {
        pk('db', 'SELECT/UPDATE/INSERT', 'hw');
        st.done.ctl = 1;
        st.done.svc = 2;
        st.done.repo = 3;
        st.stock = 1;
        st.orders += 1;
      },
    );
    r.step(
      {
        title: 'Parse JSON response, so total → PASS sau 1.4 s',
        note: (
          <>
            <p>
              Test đọc body JSON, lấy <code>total</code>, so với 900 000. Pass. Đây thực chất là một <b>integration test</b>: có giá trị, nhưng
              mỗi ca ~40 ms + khởi động DB. 50 ca luật giá ≈ <b>5 s</b>, so với ~0.1 s nếu luật nằm trong service với fake repository.
            </p>
            <p>
              Integration test nên dành cho SQL và ràng buộc (xem <a href="#/lesson/integration-testing">bài integration test</a>), không phải cho 50
              biến thể của một phép tính.
            </p>
          </>
        ),
        code: 'fat:@respond',
        log: log.ok('--- PASS: TestCreateOrder (1.42s)'),
      },
      (st) => {
        pk('caller', 'PASS 1.4 s', 'ok');
        out('Kết quả test', 'kernel', [
          L('--- PASS: TestCreateOrder (1.42s)', 'ok'),
          L(''),
          L('cần Postgres?    có', 'danger'),
          L('cần HTTP giả?    có', 'danger'),
          L(wiring === 'new' ? 'chạy song song?  không (biến toàn cục)' : 'chạy song song?  khó (chung DB)', 'danger'),
          L('50 ca luật giá   ≈ 5 s (+3 s khởi động)', 'danger'),
        ]);
      },
    );
    r.step(
      {
        title: 'Chạy song song: hai test tranh nhau một tồn kho',
        note: (
          <>
            <p>
              Thêm test "SALE20 với 2 áo" và bật chạy song song để nhanh hơn. Hai test cùng seed TSHIRT-01 stock 5 vào <b>cùng một database</b>:
              test này đặt 4, test kia đặt 2, một trong hai nhận 409 tuỳ thứ tự. Lúc xanh lúc đỏ.
            </p>
            <p>
              Cách chữa trong thế giới fat controller là mỗi test một schema/database riêng, hoặc chạy tuần tự: chậm hơn nữa. Với luật nằm trong
              service + fake repository, mỗi test có một map riêng và vấn đề này không tồn tại.
            </p>
          </>
        ),
        code: 'fat:@sql,@rules',
        log: log.warn('--- FAIL: TestSale20TwoItems: got 409, want 201 (parallel run)'),
      },
      (st) => {
        pk('db', 'UPDATE → 0 dòng', 'danger');
        st.tx = 'rollback';
        out('go test -parallel 8 ./...', 'danger', [
          L('--- PASS: TestSale20Capped (1.38s)', 'ok'),
          L('--- FAIL: TestSale20TwoItems (1.41s)', 'danger'),
          L('    status = 409, want 201', 'danger'),
          L('    (stock còn 1 sau test kia)', 'muted'),
          L('FAIL  shop/order  4.6s', 'danger'),
        ]);
      },
    );
  }

  /* ---------- Kết ---------- */
  if (!fat) {
    r.step(
      {
        title: 'Interface thuộc về ai? Port & adapter',
        note: (
          <>
            <p>
              <code>OrderRepository</code> được viết <b>theo nhu cầu của service</b> (cần tìm sản phẩm, giữ hàng, lưu đơn) và nằm cạnh service.{' '}
              <code>PgOrderRepo</code> là một bản cài đặt ở tầng hạ tầng. Mũi tên phụ thuộc trong code chỉ <b>vào trong</b>: hạ tầng phụ thuộc vào
              nghiệp vụ, không ngược lại. Kiến trúc hexagonal gọi interface đó là <b>port</b>, bản cài đặt là <b>adapter</b>.
            </p>
            <p>
              Đừng làm quá: không cần interface cho mọi class. Đặt interface ở <b>ranh giới với thế giới bên ngoài</b> (database, cổng thanh toán,
              gửi email, đồng hồ) nơi bạn thật sự cần thay bằng fake. <code>applyCoupon</code> là hàm thuần, gọi thẳng.
              {wiring === 'new' ? ' Với kiểu new trực tiếp, interface có đó nhưng bị đi vòng qua, nên chỉ là trang trí.' : ''}
            </p>
          </>
        ),
        code: 'wiring:@port',
        log: log.app('port: OrderRepository (service) ← adapter: PgOrderRepo (infra)'),
      },
      (st) => {
        st.pkt = null;
        st.hot = ['svc', 'repo'];
        st.tx = 'none';
        st.dbErr = null;
        st.depHl = ['port', 'impl'];
      },
    );
  } else {
    r.step(
      {
        title: 'Tách fat controller thế nào cho an toàn',
        note: (
          <>
            <p>
              Không cần viết lại từ đầu. (1) Viết vài integration test chụp lại hành vi hiện tại của endpoint. (2) Chuyển từng câu SQL thành hàm của{' '}
              <code>OrderRepository</code>. (3) Chuyển đoạn tính tiền + giữ hàng + lưu đơn vào <code>OrderService.PlaceOrder</code> nhận giá trị
              thuần, đặt transaction ở đó. (4) Handler chỉ còn parse → validate → gọi service → chọn status.
            </p>
            <p>Mỗi bước đều chạy lại test cũ. Code bên tab Code (file "layers") là đích đến.</p>
          </>
        ),
        code: 'layers:@controller,@service',
        log: log.app('refactor: handler → controller + OrderService + OrderRepository'),
      },
      (st) => {
        st.pkt = null;
        st.hot = ['ctl', 'svc', 'repo'];
        st.tx = 'none';
      },
    );
  }

  const summary: Line[] = [
    L(`Kiểu code:   ${fat ? 'fat controller' : 'phân tầng'}`, fat ? 'danger' : 'ok'),
    L(`Nối phụ thuộc: ${wiring === 'inject' ? 'constructor injection' : 'new trực tiếp / toàn cục'}`, wiring === 'inject' ? 'ok' : 'danger'),
    L(''),
    L(`Luật SALE20 ở: ${fat && scen === 'job' ? '2 nơi (lệch nhau)' : fat ? 'giữa handler HTTP' : '1 nơi: applyCoupon'}`, fat ? 'danger' : 'ok'),
    L(`Kênh thứ 2 (job): ${fat ? 'copy-paste hoặc gọi vòng HTTP' : 'gọi thẳng service'}`, fat ? 'danger' : 'ok'),
    L(`Unit test luật: ${fake || (!fat && wiring === 'inject') ? '~3 ms, không cần DB' : fat ? '~1.4 s, cần HTTP + DB' : 'cần DB thật, flaky'}`, !fat && wiring === 'inject' ? 'ok' : 'danger'),
  ];
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Phân tầng không làm request chạy nhanh hơn hay đúng hơn: cả hai kiểu đều trả 201 với cùng con số. Nó làm code <b>dễ thay đổi</b>: mỗi
            loại việc một nơi ở, luật nghiệp vụ gọi được từ mọi kênh, và nhờ dependency injection, test được trong vài mili giây.
          </p>
          <ul>
            <li>Controller: HTTP vào/ra, DTO, validate hình dạng, map lỗi → status.</li>
            <li>Service: luật nghiệp vụ, ranh giới transaction, không biết HTTP lẫn SQL.</li>
            <li>Repository: SQL, map dòng ↔ object, không chứa luật.</li>
            <li>Phụ thuộc vào interface ở ranh giới, được tiêm qua constructor từ một composition root.</li>
          </ul>
          <p>
            Thử đổi Inputs: {fat ? 'chuyển sang "phân tầng"' : 'chuyển sang "fat controller"'}, đổi kịch bản sang{' '}
            {scen === 'http' ? 'job nền hoặc unit test' : scen === 'job' ? 'unit test' : 'job nền'}
            {!fat ? `, hoặc đổi cách nối phụ thuộc sang ${wiring === 'inject' ? '"new trực tiếp"' : '"constructor injection"'}` : ''}.
          </p>
        </>
      ),
      code: fat ? 'fat:@route' : 'wiring:@root,@inject',
      log: log.ok('done'),
    },
    (st) => {
      st.pkt = null;
      st.hot = [];
      st.depHl = [];
      out('So sánh với lựa chọn hiện tại', fat || wiring === 'new' ? 'danger' : 'ok', summary);
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const LX: Record<Layer, number> = { caller: 91, ctl: 273, svc: 468, repo: 663, db: 857 };
const PY = 214;

const mono: CSSProperties = { fontFamily: 'var(--mono)', fontSize: 11.5, lineHeight: 1.45, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' };
const toneColor = (t?: Tone) => (t ? `var(--c-${t})` : undefined);

function CardView({ card, h }: { card: Card | null; h: number }) {
  if (!card) return null;
  return (
    <div className={`minitable tone-${card.tone}`} style={{ height: h, boxSizing: 'border-box' }}>
      <div className="minitable-title">{card.title}</div>
      <div style={{ padding: '4px 8px' }}>
        {card.lines.map((l, i) => (
          <div key={i} style={{ ...mono, color: toneColor(l.tone), minHeight: 16 }}>
            {l.t}
          </div>
        ))}
      </div>
    </div>
  );
}

function Duties({ x, items, done, tones }: { x: number; items: string[]; done: number; tones?: Tone[] }) {
  return (
    <>
      {items.map((t, i) => (
        <Label key={i} x={x} y={70 + i * 21} size={13} tone={i < done ? (tones?.[i] ?? 'ok') : 'muted'}>
          {i < done ? '✓ ' : '· '}
          {t}
        </Label>
      ))}
    </>
  );
}

interface DNode {
  id: string;
  x: number;
  y: number;
  name: string;
  sub: string;
  tone: Tone;
  dim?: boolean;
  dashed?: boolean;
}
interface DEdge {
  a: string;
  b: string;
  tone: Tone;
  dashed?: boolean;
  label?: string;
}
const NW = 124;
const NH = 40;
const COLX = [30, 174, 318];
const ROWY = [300, 382, 464];

function depGraph(style: Style, wiring: Wiring, scen: Scen): { nodes: DNode[]; edges: DEdge[]; sub: string } {
  const rootName = scen === 'test' ? (style === 'fat' ? 'TestCreateOrder' : 'TestSale20') : 'main()';
  const rootSub = scen === 'test' ? 'test tự nối' : 'composition root';
  if (style === 'fat') {
    const nodes: DNode[] = [
      { id: 'ctl', x: COLX[0], y: ROWY[0], name: 'createOrder()', sub: 'HTTP + luật + SQL', tone: 'danger', dim: scen === 'job' },
      { id: 'pool', x: COLX[2], y: ROWY[0], name: 'db pool', sub: wiring === 'new' ? 'biến toàn cục' : 'tiêm vào handler', tone: 'hw' },
      { id: 'db', x: COLX[2], y: ROWY[1], name: 'Postgres', sub: 'bắt buộc phải có', tone: 'hw' },
      { id: 'root', x: COLX[0], y: ROWY[2], name: rootName, sub: rootSub, tone: scen === 'test' ? 'ok' : 'muted' },
    ];
    const edges: DEdge[] = [
      { a: 'ctl', b: 'pool', tone: 'hw' },
      { a: 'pool', b: 'db', tone: 'hw' },
      { a: 'root', b: 'ctl', tone: 'muted', dashed: true, label: scen === 'test' ? 'HTTP giả' : 'route' },
    ];
    if (scen === 'job') {
      nodes.push({ id: 'job', x: COLX[1], y: ROWY[1], name: 'MarketplaceSync', sub: 'bản copy luật + SQL', tone: 'danger' });
      edges.push({ a: 'job', b: 'pool', tone: 'danger' }, { a: 'ctl', b: 'job', tone: 'danger', dashed: true, label: 'copy' });
    }
    return { nodes, edges, sub: 'handler dính thẳng vào database' };
  }
  const isFake = wiring === 'inject' && scen === 'test';
  const nodes: DNode[] = [
    { id: 'ctl', x: COLX[0], y: ROWY[0], name: 'OrderController', sub: 'HTTP', tone: 'app', dim: scen !== 'http' },
    { id: 'svc', x: COLX[1], y: ROWY[0], name: 'OrderService', sub: 'luật nghiệp vụ', tone: 'kernel' },
    {
      id: 'port',
      x: COLX[2],
      y: ROWY[0],
      name: 'OrderRepository',
      sub: wiring === 'new' ? 'interface, bị bỏ qua' : 'interface (port)',
      tone: 'hw',
      dashed: true,
      dim: wiring === 'new',
    },
    {
      id: 'impl',
      x: COLX[2],
      y: ROWY[1],
      name: isFake ? 'FakeOrderRepo' : 'PgOrderRepo',
      sub: isFake ? 'map trong RAM' : 'adapter: SQL',
      tone: isFake ? 'ok' : wiring === 'new' ? 'danger' : 'hw',
    },
    { id: 'root', x: COLX[0], y: ROWY[2], name: rootName, sub: rootSub, tone: scen === 'test' ? 'ok' : 'muted' },
  ];
  if (!isFake) nodes.push({ id: 'db', x: COLX[2], y: ROWY[2], name: 'Postgres', sub: scen === 'test' ? 'test cần DB thật' : 'pool kết nối', tone: scen === 'test' ? 'danger' : 'hw' });
  if (scen === 'job') nodes.push({ id: 'job', x: COLX[1], y: ROWY[2], name: 'MarketplaceSync', sub: 'job nền', tone: 'dns' });
  const edges: DEdge[] = [
    { a: 'ctl', b: 'svc', tone: 'app' },
    wiring === 'inject' ? { a: 'svc', b: 'port', tone: 'kernel' } : { a: 'svc', b: 'impl', tone: 'danger', label: 'new bên trong' },
    { a: 'impl', b: 'port', tone: 'hw', dashed: true, label: wiring === 'inject' ? 'implements' : undefined },
  ];
  if (!isFake) edges.push({ a: 'impl', b: 'db', tone: 'hw' });
  if (scen === 'job') edges.push({ a: 'job', b: 'svc', tone: 'dns' });
  if (wiring === 'inject') edges.push({ a: 'root', b: 'impl', tone: 'ok', dashed: true, label: scen === 'job' ? undefined : 'new + tiêm' });
  edges.push({ a: 'root', b: scen === 'http' ? 'ctl' : 'svc', tone: 'muted', dashed: true });
  return { nodes, edges, sub: wiring === 'inject' ? 'mọi thứ được nối ở một chỗ' : 'service tự tạo repository' };
}

function anchorOf(n: DNode, toward: DNode): [number, number] {
  const cx = n.x + NW / 2;
  const cy = n.y + NH / 2;
  const tx = toward.x + NW / 2;
  const ty = toward.y + NH / 2;
  if (Math.abs(ty - cy) < 10) return [tx > cx ? n.x + NW : n.x, cy];
  if (Math.abs(tx - cx) < 10) return [cx, ty > cy ? n.y + NH : n.y];
  return [cx + (tx > cx ? 30 : -30), ty > cy ? n.y + NH : n.y];
}

function DepView({ style, wiring, scen, hl }: { style: Style; wiring: Wiring; scen: Scen; hl: string[] }) {
  const g = depGraph(style, wiring, scen);
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  return (
    <g>
      <Box x={16} y={250} w={454} h={282} title="Ai tạo ra ai?" sub={g.sub} tone="muted" />
      {g.edges.map((e) => {
        const a = byId.get(e.a);
        const b = byId.get(e.b);
        if (!a || !b) return null;
        return <Wire key={`${e.a}-${e.b}`} from={anchorOf(a, b)} to={anchorOf(b, a)} arrow="end" tone={e.tone} dashed={e.dashed} label={e.label} />;
      })}
      {g.nodes.map((n) => {
        const on = hl.includes(n.id);
        return (
          <g key={n.id} className={`tone-${n.tone} fit-box`} opacity={n.dim ? 0.45 : 1}>
            <rect
              className="fit-frame"
              x={n.x}
              y={n.y}
              width={NW}
              height={NH}
              rx={8}
              style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: on ? 3 : 1.5, strokeDasharray: n.dashed ? '5 4' : undefined, transition: 'stroke-width .3s' }}
            />
            <text x={n.x + NW / 2} y={n.y + 17} textAnchor="middle" fontSize={11.5} fontWeight={700} className="mono">
              {n.name}
            </text>
            <text x={n.x + NW / 2} y={n.y + 33} textAnchor="middle" fontSize={12} style={{ fill: 'var(--muted)' }}>
              {n.sub}
            </text>
          </g>
        );
      })}
    </g>
  );
}

const CALLER: Record<Scen, { title: string; sub: string; tone: Tone; lines: string[] }> = {
  http: { title: 'Client', sub: 'app mobile', tone: 'app', lines: ['POST /orders', 'TSHIRT-01 × 2', 'coupon SALE20'] },
  job: { title: 'Job nền', sub: 'chạy mỗi phút', tone: 'dns', lines: ['đơn sàn #88123', 'TSHIRT-01 × 4', 'coupon SALE20'] },
  test: { title: 'Test', sub: 'go test / JUnit…', tone: 'ok', lines: ['TSHIRT-01 × 4', 'coupon SALE20', 'mong đợi 900 000'] },
};

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const style: Style = inputs.style === 'fat' ? 'fat' : 'layered';
  const wiring: Wiring = inputs.wiring === 'new' ? 'new' : 'inject';
  const scen: Scen = inputs.scenario === 'job' ? 'job' : inputs.scenario === 'test' ? 'test' : 'http';
  const fat = style === 'fat';
  const isFake = !fat && wiring === 'inject' && scen === 'test';
  const hot = (l: Layer) => s.hot.includes(l);
  const caller = CALLER[scen];
  const txTone: Tone = s.tx === 'open' ? 'kernel' : s.tx === 'commit' ? 'ok' : 'danger';
  const txText = s.tx === 'open' ? 'tx: BEGIN …' : s.tx === 'commit' ? 'tx: COMMIT' : 'tx: ROLLBACK';

  let layers: ReactNode;
  if (fat) {
    layers = (
      <>
        <Box x={186} y={14} w={565} h={222} title="createOrder(): fat controller" sub="một hàm làm cả ba việc" tone="danger" active={hot('ctl') || hot('svc') || hot('repo')} dim={scen === 'job' && !hot('svc')} />
        <line x1={375} y1={58} x2={375} y2={226} style={{ stroke: 'var(--line-2)', strokeDasharray: '4 5' }} />
        <line x1={565} y1={58} x2={565} y2={226} style={{ stroke: 'var(--line-2)', strokeDasharray: '4 5' }} />
        <Duties x={200} items={['HTTP: parse body', 'HTTP: qty > 0', 'HTTP: 201 / 409']} done={s.done.ctl} tones={['app', 'app', 'app']} />
        <Duties x={389} items={['luật: giá × qty', 'luật: SALE20', 'luật: hết hàng?']} done={s.done.svc} tones={['kernel', 'kernel', 'kernel']} />
        <Duties x={579} items={['SQL: SELECT price', 'SQL: BEGIN, UPDATE', 'SQL: INSERT, COMMIT']} done={s.done.repo} tones={['hw', 'hw', 'hw']} />
      </>
    );
  } else {
    layers = (
      <>
        <Box x={186} y={14} w={175} h={222} title="Controller" sub="HTTP" tone="app" active={hot('ctl')} dim={scen !== 'http'} />
        <Duties x={198} items={['JSON → DTO', 'validate qty > 0', 'gọi service', 'lỗi → status code']} done={s.done.ctl} tones={['app', 'app', 'app', 'app']} />
        <Box x={381} y={14} w={175} h={222} title="Service" sub="luật nghiệp vụ" tone="kernel" active={hot('svc')} />
        <Duties x={393} items={['BEGIN transaction', 'giá × số lượng', 'SALE20, trần 100k', 'giữ hàng, lưu đơn', 'COMMIT']} done={s.done.svc} tones={['kernel', 'kernel', 'kernel', 'kernel', 'kernel']} />
        <Box
          x={576}
          y={14}
          w={175}
          h={222}
          title={isFake ? 'FakeOrderRepo' : 'Repository'}
          sub={isFake ? 'map trong RAM' : 'SQL (PgOrderRepo)'}
          tone={isFake ? 'ok' : 'hw'}
          active={hot('repo')}
        />
        <Duties
          x={588}
          items={isFake ? ['đọc giá từ map', 'map: stock -= qty', 'thêm đơn vào list'] : ['SELECT price', 'UPDATE stock … ≥ qty', 'INSERT orders']}
          done={s.done.repo}
          tones={isFake ? ['ok', 'ok', 'ok'] : ['hw', 'hw', 'hw']}
        />
        <Wire from={[362, 190]} to={[380, 190]} arrow="end" tone="app" />
        <Wire from={[557, 190]} to={[575, 190]} arrow="end" tone="kernel" />
      </>
    );
  }

  return (
    <Stage label="Controller, service, repository và dependency injection">
      {/* người gọi */}
      <Box x={16} y={14} w={150} h={222} title={caller.title} sub={caller.sub} tone={caller.tone} active={hot('caller')} />
      {caller.lines.map((t, i) => (
        <Label key={i} x={28} y={70 + i * 21} size={13}>
          {t}
        </Label>
      ))}
      {fat && scen === 'job' && (
        <Label x={28} y={70 + 3 * 21} size={13} tone="danger">
          + bản copy luật cũ
        </Label>
      )}

      {layers}

      {/* database */}
      <Box
        x={771}
        y={14}
        w={173}
        h={222}
        title="Postgres"
        sub={isFake ? 'không dùng tới' : scen === 'test' && !fat && wiring === 'new' ? 'DB dev dùng chung' : 'products, orders'}
        tone={s.dbErr ? 'danger' : 'hw'}
        active={hot('db')}
        dim={isFake}
      />
      {s.dbErr ? (
        <>
          <Label x={783} y={74} size={13} tone="danger">
            ✗ connection
          </Label>
          <Label x={783} y={94} size={13} tone="danger">
            refused :5432
          </Label>
        </>
      ) : (
        <>
          <Label x={783} y={70} size={12} mono>
            TSHIRT-01
          </Label>
          <Label x={783} y={90} size={12} mono>
            price 250000
          </Label>
          <Label x={783} y={110} size={12} mono tone={s.stock < 5 ? 'kernel' : undefined}>
            stock {isFake ? 5 : s.stock}
          </Label>
          <Label x={783} y={130} size={12} mono>
            orders {isFake ? 1041 : s.orders}
          </Label>
        </>
      )}
      {s.tx !== 'none' && <Pill x={783} y={146} text={txText} tone={txTone} />}
      {!fat && <Wire from={[752, 190]} to={[770, 190]} arrow="end" tone="hw" dashed={isFake} />}
      {fat && <Wire from={[752, 190]} to={[770, 190]} arrow="end" tone="hw" />}
      <Wire from={[167, 190]} to={[185, 190]} arrow="end" tone={caller.tone} />

      {s.pkt && <Packet key="req" x={LX[s.pkt.at]} y={PY} layers={[{ text: s.pkt.text, tone: s.pkt.tone }]} />}

      <DepView style={style} wiring={wiring} scen={scen} hl={s.depHl} />

      <Html x={490} y={250} w={454} h={282}>
        <CardView card={s.out} h={282} />
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần phân tầng?</h2>
      <p>
        Endpoint đầu tiên viết kiểu nào cũng chạy. Vấn đề đến ở endpoint thứ 20, kênh gọi thứ hai (job nền, consumer Kafka, gRPC, CLI admin) và
        lần thứ 50 marketing đổi luật giảm giá. Khi HTTP, luật nghiệp vụ và SQL trộn trong một hàm, mỗi thay đổi nhỏ phải đọc cả hàm, luật bị
        copy sang kênh khác rồi lệch nhau, và muốn test một phép nhân phải dựng cả server lẫn database.
      </p>

      <h2>Ba tầng, mỗi tầng một lý do để thay đổi</h2>
      <table>
        <thead>
          <tr>
            <th>Tầng</th>
            <th>Làm</th>
            <th>Không làm</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Controller / handler</td>
            <td>Parse JSON → DTO, validate hình dạng, gọi service, map kết quả/lỗi → status code, auth ở mức route</td>
            <td>SQL, luật nghiệp vụ, mở transaction</td>
          </tr>
          <tr>
            <td>Service (use case)</td>
            <td>Luật nghiệp vụ, điều phối nhiều repository, ranh giới transaction, lỗi nghiệp vụ (OutOfStock)</td>
            <td>Biết HTTP (request, status code), viết SQL</td>
          </tr>
          <tr>
            <td>Repository</td>
            <td>SQL, map dòng ↔ object, xử lý chi tiết của driver</td>
            <td>Quyết định nghiệp vụ ("hết hàng thì sao"), tự commit giữa chừng</td>
          </tr>
        </tbody>
      </table>
      <p>
        Luồng gọi chỉ đi một chiều: controller → service → repository. Repository không bao giờ gọi ngược lên service, service không import
        package HTTP.
      </p>

      <h2>Dependency injection và composition root</h2>
      <ul>
        <li>
          <b>Constructor injection</b>: class khai báo thứ nó cần trong constructor (<code>OrderService(OrderRepository repo)</code>). Đọc
          constructor là biết hết phụ thuộc; không thể tạo object thiếu phụ thuộc.
        </li>
        <li>
          <b>Composition root</b>: một chỗ duy nhất, lúc khởi động, tạo và nối mọi thứ. Production nối PgOrderRepo, test nối FakeOrderRepo.
        </li>
        <li>
          <b>DI container</b> (Spring, ASP.NET Core <code>IServiceCollection</code>, NestJS) làm việc nối tự động theo constructor và quản lý
          vòng đời (singleton, scoped theo request, transient). Go và Rust thường nối tay trong <code>main</code>: vài chục dòng, rõ ràng, compiler
          bắt lỗi thiếu phụ thuộc. Cả hai đều là DI; container chỉ là công cụ.
        </li>
        <li>
          Tránh <b>service locator</b> (<code>Container.get(OrderRepository)</code> rải trong code) và field injection (<code>@Autowired</code> trên
          field): phụ thuộc bị giấu đi, test phải dựng container.
        </li>
      </ul>

      <h2>Port & adapter (hexagonal) trong một đoạn</h2>
      <p>
        Interface ở ranh giới (<code>OrderRepository</code>, <code>PaymentGateway</code>, <code>Clock</code>) được định nghĩa theo nhu cầu của
        nghiệp vụ và nằm cạnh nghiệp vụ: đó là <b>port</b>. Bản cài đặt cụ thể (Postgres, Stripe, đồng hồ hệ thống) là <b>adapter</b>, nằm ở tầng
        hạ tầng và phụ thuộc vào port. Kết quả: lõi nghiệp vụ không import thư viện database nào, và có thể chạy trọn vẹn trong unit test.
      </p>

      <h2>Đặt transaction ở đâu?</h2>
      <p>
        Ở <b>service</b>, quanh đúng nhóm thao tác phải cùng thành công (giữ hàng + ghi đơn). Ở controller thì job nền và test không được hưởng;
        ở repository thì mỗi câu SQL một transaction riêng. Giữ transaction ngắn: đừng gọi HTTP ra ngoài (cổng thanh toán, gửi email) khi đang mở
        transaction, vì connection bị giữ suốt thời gian chờ. Xem <a href="#/lesson/transactions-acid">Transaction & ACID</a>.
      </p>

      <h2>Lỗi hay gặp và hiểu nhầm</h2>
      <ul>
        <li>
          <b>Over-engineering</b>: interface cho mọi class, mỗi interface đúng một implementation, năm tầng cho một CRUD. Chỉ tạo interface ở
          ranh giới I/O hoặc nơi thật sự có hai bản cài đặt (production + fake).
        </li>
        <li>
          <b>Service "chuyển tiếp"</b>: service chỉ gọi lại repository, còn luật thì vẫn nằm trong controller. Phân tầng hình thức, lợi ích bằng
          không.
        </li>
        <li>
          <b>Rò rỉ tầng</b>: service nhận <code>HttpServletRequest</code>, trả <code>ResponseEntity</code>, hoặc repository ném lỗi "409".
        </li>
        <li>
          <b>Trả entity ra API</b>: lộ cột nội bộ, cho client gán field không được phép (mass assignment). Dùng DTO ở biên.
        </li>
        <li>
          <b>Mock mọi thứ</b>: test kiểm "hàm X được gọi" thay vì kết quả, vỡ mỗi lần refactor. Với repository, fake in-memory thường tốt hơn
          mock; và vẫn cần <a href="#/lesson/integration-testing">integration test</a> cho SQL thật.
        </li>
        <li>
          <b>new trong constructor</b> hoặc đọc biến môi trường sâu trong service: không thay được, mỗi chỗ tạo một connection pool riêng.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <ul>
        <li>
          Cấu trúc thư mục hay gặp: <code>handler/</code> hoặc <code>api/</code>, <code>service/</code> hoặc <code>usecase/</code>,{' '}
          <code>repository/</code> hoặc <code>store/</code>; hoặc chia theo tính năng (<code>order/handler.go</code>, <code>order/service.go</code>,{' '}
          <code>order/postgres.go</code>), thường dễ điều hướng hơn khi dự án lớn.
        </li>
        <li>
          Đo nhanh: <code>go test ./order/... -run Sale20 -v</code>, <code>mvn -Dtest=OrderServiceTest test</code>, <code>dotnet test --filter
          Sale20</code>, <code>npx vitest run order</code>. Unit test luật nghiệp vụ nên chạy trong mili giây; nếu cần Docker để chạy, đó là
          integration test.
        </li>
        <li>
          Kiểm tra hướng phụ thuộc: <code>go list -deps ./order/service</code> không được chứa <code>pgx</code>; ArchUnit (Java) và
          NetArchTest (.NET) viết được luật "package service không phụ thuộc package web".
        </li>
        <li>
          Liên quan: <a href="#/lesson/rest-api-design">Thiết kế REST API</a> cho phần controller, <a href="#/lesson/unit-testing">Unit test</a> cho
          fake/mock.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'layered-architecture',
  section: 'eng',
  order: 854,
  level: 'Junior',
  title: 'Controller, service, repository & dependency injection',
  short: 'Phân tầng & DI',
  summary:
    'Một request đi qua controller, service, repository: mỗi tầng một trách nhiệm, phụ thuộc vào interface và được tiêm từ ngoài vào để dễ test, dễ thay.',
  code: [
    { name: 'layers', lang: 'go', source: '', variants: LAYERS, caption: 'Controller + service (bản phân tầng)' },
    { name: 'wiring', lang: 'go', source: '', variants: WIRING, caption: 'Interface, adapter Postgres, composition root, unit test' },
    { name: 'fat', lang: 'go', source: '', variants: FAT, caption: 'Bản "fat controller" để so sánh' },
  ],
  inputs: [
    {
      key: 'style',
      label: 'Kiểu code',
      type: 'select',
      options: [
        { value: 'layered', label: 'Phân tầng: controller / service / repository' },
        { value: 'fat', label: 'Fat controller: mọi thứ trong handler' },
      ],
    },
    {
      key: 'wiring',
      label: 'Cách nối phụ thuộc',
      type: 'select',
      options: [
        { value: 'inject', label: 'Constructor injection' },
        { value: 'new', label: 'new trực tiếp / biến toàn cục' },
      ],
    },
    {
      key: 'scenario',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'http', label: 'Request HTTP thường' },
        { value: 'job', label: 'Gọi lại từ job nền' },
        { value: 'test', label: 'Chạy unit test' },
      ],
    },
  ],
  defaults: { style: 'layered', wiring: 'inject', scenario: 'http' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'HTTP / controller' },
    { tone: 'kernel', label: 'Luật nghiệp vụ / service' },
    { tone: 'hw', label: 'SQL / repository / database' },
    { tone: 'dns', label: 'Job nền' },
    { tone: 'ok', label: 'Test, fake, thành công' },
    { tone: 'danger', label: 'Lỗi, phụ thuộc cứng' },
  ],
};

export default lesson;
