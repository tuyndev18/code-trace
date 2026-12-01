import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Strat = 'none' | 'pess' | 'opt' | 'atomic';
type Mode = 'two' | 'fifty';
/** Trạng thái một request ở chế độ 50 request. */
type RS = 'queue' | 'run' | 'lock' | 'retry' | 'ok' | 'sold' | 'err' | 'over';

interface Form {
  price: number;
  stock: number;
  /** Version client đang giữ (chỉ khoá lạc quan). */
  ver: number | null;
  dirty: ('price' | 'stock')[];
  /** Dòng mô tả thứ form sẽ gửi đi. */
  send: string;
}
interface Cl {
  form: Form | null;
  status: string;
  stTone: Tone;
  pkt: string | null;
  pktAt: 0 | 1;
  res: string | null;
  resTone: Tone;
}
interface Row {
  price: number;
  stock: number;
  version: number;
}
interface Stats {
  ok: number;
  sold: number;
  err: number;
  upd: number;
  wasted: number;
  ms: number;
}
interface S {
  clock: string;
  row: Row;
  /** Bản chưa commit đang nằm trong transaction của ai đó. */
  pending: (Row & { by: string }) | null;
  hl: ('price' | 'stock' | 'version')[];
  lock: { holder: string | null; waiters: string[] };
  a: Cl;
  b: Cl;
  events: { text: string; tone: Tone }[];
  verdict: { text: string; tone: Tone } | null;
  /* chế độ 50 request */
  reqs: RS[];
  stats: Stats;
  compare: boolean;
}

const STRAT_NAME: Record<Strat, string> = {
  none: 'Không gì cả',
  pess: 'Khoá bi quan (FOR UPDATE)',
  opt: 'Khoá lạc quan (version)',
  atomic: 'Cập nhật nguyên tử',
};

const N = 50;
const POOL = 10;
const STOCK50 = 30;
const MAX_TRY = 3;

const P0 = 500000;
const S0 = 10;
const V0 = 7;
const PA = 450000;
const SB = 15;

const vnd = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const rn = (i: number) => `R${i + 1}`;

/* ---------------- Code ---------------- */

const FORM: CodeFile['variants'] = {
  go: {
    file: 'product.go',
    source: `// product.go: sửa sản phẩm qua form (net/http Go 1.22 + pgx)
func getProduct(w http.ResponseWriter, r *http.Request) {
	var p Product
	err := db.QueryRow(r.Context(), \`SELECT id, price, stock, version FROM products WHERE id = $1\`, «get»
		r.PathValue("id")).Scan(&p.ID, &p.Price, &p.Stock, &p.Version) «get»
	if err != nil { http.Error(w, "not found", http.StatusNotFound); return }
	w.Header().Set("ETag", strconv.Quote(strconv.FormatInt(p.Version, 10))) // ETag: "7" «etag»
	json.NewEncoder(w).Encode(p)
}
// ❌ 1. Ghi đè cả hàng bằng dữ liệu form (chụp lúc mở form)
func putNaive(ctx context.Context, id int64, f Product) error {
	_, err := db.Exec(ctx, \`UPDATE products SET price = $2, stock = $3 WHERE id = $1\`, id, f.Price, f.Stock) «naive»
	return err
}
// 2. Khoá bi quan lúc lưu: xếp hàng vài ms, nhưng form vẫn là dữ liệu cũ
func putLocked(ctx context.Context, id int64, f Product) error {
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error { // trả nil → COMMIT, nhả khoá «lockWrite»
		if _, err := tx.Exec(ctx, \`SELECT 1 FROM products WHERE id = $1 FOR UPDATE\`, id); err != nil { return err } «lock»
		_, err := tx.Exec(ctx, \`UPDATE products SET price = $2, stock = $3 WHERE id = $1\`, id, f.Price, f.Stock) «lockWrite»
		return err
	})
}
// 3. Khoá lạc quan: chỉ ghi nếu version vẫn là version client đã thấy
func putVersioned(ctx context.Context, id int64, f Product, ifMatch int64) error { // ifMatch lấy từ header If-Match «ifmatch»
	tag, err := db.Exec(ctx, \`UPDATE products SET price = $2, stock = $3, version = version + 1 WHERE id = $1 AND version = $4\`, «ver»
		id, f.Price, f.Stock, ifMatch) «ver»
	if err == nil && tag.RowsAffected() == 0 { return ErrPreconditionFailed } // handler trả 412 «conflict»
	return err
}
// 4. PATCH chỉ phần đổi; phép cộng do DB làm, không đọc trước
func patchProduct(ctx context.Context, id int64, price *int64, stockDelta int) error {
	_, err := db.Exec(ctx, \`UPDATE products SET price = COALESCE($2, price), stock = stock + $3 WHERE id = $1\`, «atomic»
		id, price, stockDelta) «atomic»
	return err
}
`,
  },
  node: {
    file: 'product.ts',
    source: `// product.ts: sửa sản phẩm qua form (express + pg)
app.get("/products/:id", async (req, res) => {
  const { rows: [p] } = await pool.query( «get»
    "SELECT id, price, stock, version FROM products WHERE id = $1", [req.params.id]); «get»
  if (!p) return res.sendStatus(404);
  res.set("ETag", \`"\${p.version}"\`).json(p); // ETag: "7" «etag»
});
// ❌ 1. Ghi đè cả hàng bằng dữ liệu form (chụp lúc mở form)
async function putNaive(id: number, f: Form) {
  await pool.query("UPDATE products SET price = $2, stock = $3 WHERE id = $1", [id, f.price, f.stock]); «naive»
}
// 2. Khoá bi quan lúc lưu: xếp hàng vài ms, nhưng form vẫn là dữ liệu cũ
async function putLocked(id: number, f: Form) {
  await withTx(async (c) => { // BEGIN … COMMIT; COMMIT nhả khoá «lockWrite»
    await c.query("SELECT 1 FROM products WHERE id = $1 FOR UPDATE", [id]); «lock»
    await c.query("UPDATE products SET price = $2, stock = $3 WHERE id = $1", [id, f.price, f.stock]); «lockWrite»
  });
}
// 3. Khoá lạc quan: chỉ ghi nếu version vẫn là version client đã thấy
async function putVersioned(id: number, f: Form, ifMatch: number) { // ifMatch lấy từ header If-Match «ifmatch»
  const r = await pool.query(
    "UPDATE products SET price = $2, stock = $3, version = version + 1 WHERE id = $1 AND version = $4", «ver»
    [id, f.price, f.stock, ifMatch]); «ver»
  if (r.rowCount === 0) throw new HttpError(412, "Đã có người sửa, hãy tải lại"); «conflict»
}
// 4. PATCH chỉ phần đổi; phép cộng do DB làm, không đọc trước
async function patchProduct(id: number, price: number | null, stockDelta: number) {
  await pool.query("UPDATE products SET price = COALESCE($2, price), stock = stock + $3 WHERE id = $1", «atomic»
    [id, price, stockDelta]); «atomic»
}
`,
  },
  java: {
    file: 'ProductController.java',
    source: `// Product.java + ProductController.java (Spring Boot 3 + Spring Data JPA)
@Entity class Product {
    @Id Long id; long price; int stock;
    @Version long version; // Hibernate tự thêm "AND version = ?" và tăng version khi flush «ver»
}
interface ProductRepo extends JpaRepository<Product, Long> {
    @Modifying @Query("update Product p set p.price = :price, p.stock = :stock where p.id = :id") «naive»
    int overwrite(long id, long price, int stock); // ❌ 1. ghi đè cả hàng bằng dữ liệu form «naive»
    @Lock(LockModeType.PESSIMISTIC_WRITE) Optional<Product> findLockedById(long id); // SELECT … FOR UPDATE «lock»
    @Modifying @Query("update Product p set p.price = coalesce(:price, p.price), p.stock = p.stock + :delta where p.id = :id") «atomic»
    int patch(long id, Long price, int delta); // 4. phép cộng do DB làm «atomic»
}

@GetMapping("/products/{id}")
ResponseEntity<Product> get(@PathVariable long id) {
    Product p = repo.findById(id).orElseThrow(); «get»
    return ResponseEntity.ok().eTag(String.valueOf(p.version)).body(p); // ETag: "7" «etag»
}
@Transactional // 2. khoá lúc lưu: xếp hàng vài ms, nhưng form vẫn là dữ liệu cũ
public void putLocked(long id, ProductForm f) {
    Product p = repo.findLockedById(id).orElseThrow(); «lock»
    p.price = f.price(); p.stock = f.stock(); // COMMIT: UPDATE rồi nhả khoá «lockWrite»
}
@PutMapping("/products/{id}") @Transactional // 3. khoá lạc quan
public void putVersioned(@PathVariable long id, @RequestHeader("If-Match") String ifMatch, @RequestBody ProductForm f) { «ifmatch»
    Product p = repo.findById(id).orElseThrow();
    if (p.version != Long.parseLong(ifMatch.replaceAll("[^0-9]", ""))) // so với version client đã thấy «conflict»
        throw new ResponseStatusException(HttpStatus.PRECONDITION_FAILED); // 412 «conflict»
    p.price = f.price(); p.stock = f.stock(); // flush: UPDATE … WHERE id = ? AND version = ? «ver»
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: ASP.NET Core minimal API + EF Core (Npgsql)
public class Product {
    public long Id { get; set; } public long Price { get; set; } public int Stock { get; set; }
    [ConcurrencyCheck] public long Version { get; set; } // EF thêm "AND version = @gốc" vào UPDATE «ver»
}
app.MapGet("/products/{id}", async (long id, AppDb db, HttpResponse res) => {
    var p = await db.Products.FindAsync(id); «get»
    if (p is null) return Results.NotFound();
    res.Headers.ETag = $"\\"{p.Version}\\""; // ETag: "7" «etag»
    return Results.Ok(p);
});
// ❌ 1. Ghi đè cả hàng bằng dữ liệu form (chụp lúc mở form)
static Task PutNaive(AppDb db, long id, ProductForm f) => db.Products.Where(p => p.Id == id) «naive»
    .ExecuteUpdateAsync(s => s.SetProperty(p => p.Price, f.Price).SetProperty(p => p.Stock, f.Stock)); «naive»
// 2. Khoá bi quan lúc lưu: xếp hàng vài ms, nhưng form vẫn là dữ liệu cũ
static async Task PutLocked(AppDb db, long id, ProductForm f) {
    await using var tx = await db.Database.BeginTransactionAsync();
    await db.Database.ExecuteSqlAsync($"SELECT 1 FROM products WHERE id = {id} FOR UPDATE"); «lock»
    await db.Database.ExecuteSqlAsync($"UPDATE products SET price = {f.Price}, stock = {f.Stock} WHERE id = {id}"); «lockWrite»
    await tx.CommitAsync(); // nhả khoá «lockWrite»
}
// 3. Khoá lạc quan: version từ If-Match làm "giá trị gốc" để EF so trong WHERE
static async Task<IResult> PutVersioned(AppDb db, long id, ProductForm f, long ifMatch) { «ifmatch»
    var p = await db.Products.FindAsync(id);
    if (p is null) return Results.NotFound();
    db.Entry(p).Property(x => x.Version).OriginalValue = ifMatch; «ver»
    p.Price = f.Price; p.Stock = f.Stock; p.Version = ifMatch + 1; «ver»
    try { await db.SaveChangesAsync(); return Results.NoContent(); } «ver»
    catch (DbUpdateConcurrencyException) { return Results.StatusCode(412); } // UPDATE 0 dòng «conflict»
}
// 4. PATCH chỉ phần đổi; phép cộng do DB làm, không đọc trước
static Task PatchProduct(AppDb db, long id, long? price, int delta) => db.Products.Where(p => p.Id == id) «atomic»
    .ExecuteUpdateAsync(s => s.SetProperty(p => p.Price, p => price ?? p.Price).SetProperty(p => p.Stock, p => p.Stock + delta)); «atomic»
`,
  },
  rust: {
    file: 'product.rs',
    source: `// product.rs: axum + sqlx (PostgreSQL)
async fn get_product(State(db): State<PgPool>, Path(id): Path<i64>) -> Result<impl IntoResponse, AppError> {
    let p: Product = sqlx::query_as("SELECT id, price, stock, version FROM products WHERE id = $1") «get»
        .bind(id).fetch_one(&db).await?; «get»
    Ok(([(header::ETAG, format!("\\"{}\\"", p.version))], Json(p))) // ETag: "7" «etag»
}
// ❌ 1. Ghi đè cả hàng bằng dữ liệu form (chụp lúc mở form)
async fn put_naive(db: &PgPool, id: i64, f: &Form) -> sqlx::Result<()> {
    sqlx::query("UPDATE products SET price = $2, stock = $3 WHERE id = $1") «naive»
        .bind(id).bind(f.price).bind(f.stock).execute(db).await?; «naive»
    Ok(())
}
// 2. Khoá bi quan lúc lưu: xếp hàng vài ms, nhưng form vẫn là dữ liệu cũ
async fn put_locked(db: &PgPool, id: i64, f: &Form) -> sqlx::Result<()> {
    let mut tx = db.begin().await?;
    sqlx::query("SELECT 1 FROM products WHERE id = $1 FOR UPDATE").bind(id).execute(&mut *tx).await?; «lock»
    sqlx::query("UPDATE products SET price = $2, stock = $3 WHERE id = $1") «lockWrite»
        .bind(id).bind(f.price).bind(f.stock).execute(&mut *tx).await?; «lockWrite»
    tx.commit().await // nhả khoá «lockWrite»
}
// 3. Khoá lạc quan: chỉ ghi nếu version vẫn là version client đã thấy
async fn put_versioned(db: &PgPool, id: i64, f: &Form, if_match: i64) -> Result<(), AppError> { «ifmatch»
    let r = sqlx::query("UPDATE products SET price = $2, stock = $3, version = version + 1 WHERE id = $1 AND version = $4") «ver»
        .bind(id).bind(f.price).bind(f.stock).bind(if_match).execute(db).await?; «ver»
    if r.rows_affected() == 0 { return Err(AppError::PreconditionFailed); } // 412 «conflict»
    Ok(())
}
// 4. PATCH chỉ phần đổi; phép cộng do DB làm, không đọc trước
async fn patch_product(db: &PgPool, id: i64, price: Option<i64>, delta: i32) -> sqlx::Result<()> {
    sqlx::query("UPDATE products SET price = COALESCE($2, price), stock = stock + $3 WHERE id = $1") «atomic»
        .bind(id).bind(price).bind(delta).execute(db).await?; «atomic»
    Ok(())
}
`,
  },
};

const BUY: CodeFile['variants'] = {
  go: {
    file: 'buy.go',
    source: `// buy.go: trừ kho khi đặt hàng (pgx)
// ❌ 1. Đọc rồi ghi, không khoá
func buyNaive(ctx context.Context, id int64) error {
	var stock int
	if err := db.QueryRow(ctx, \`SELECT stock FROM products WHERE id = $1\`, id).Scan(&stock); err != nil { return err } «nRead»
	if stock < 1 { return ErrSoldOut } «nCheck»
	_, err := db.Exec(ctx, \`UPDATE products SET stock = $2 WHERE id = $1\`, id, stock-1) // ghi một hằng số «naive»
	return err
}
// 2. Khoá bi quan: request sau chờ ở FOR UPDATE tới khi request trước COMMIT/ROLLBACK
func buyLocked(ctx context.Context, id int64) error {
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error { // trả lỗi → ROLLBACK, nil → COMMIT «write»
		var stock int
		if err := tx.QueryRow(ctx, \`SELECT stock FROM products WHERE id = $1 FOR UPDATE\`, id).Scan(&stock); err != nil { return err } «lock»
		if stock < 1 { return ErrSoldOut } «lCheck»
		_, err := tx.Exec(ctx, \`UPDATE products SET stock = $2 WHERE id = $1\`, id, stock-1) «write»
		return err
	})
}
// 3. Khoá lạc quan: thua thì đọc lại, thử tối đa 3 lần
func buyVersioned(ctx context.Context, id int64) error {
	for attempt := 1; attempt <= 3; attempt++ { «retry»
		var stock, ver int64
		if err := db.QueryRow(ctx, \`SELECT stock, version FROM products WHERE id = $1\`, id).Scan(&stock, &ver); err != nil { return err } «oRead»
		if stock < 1 { return ErrSoldOut } «oCheck»
		tag, err := db.Exec(ctx, \`UPDATE products SET stock = $2, version = version + 1 WHERE id = $1 AND version = $3\`, id, stock-1, ver) «ver»
		if err != nil || tag.RowsAffected() == 1 { return err } // 0 dòng: có người ghi trước → thử lại «conflict»
	}
	return ErrConflict // thua 3 lần → 409 «conflict»
}
// 4. Nguyên tử: một câu, DB tự kiểm tra và trừ dưới khoá hàng
func buyAtomic(ctx context.Context, id int64) error {
	tag, err := db.Exec(ctx, \`UPDATE products SET stock = stock - 1 WHERE id = $1 AND stock > 0\`, id) «atomic»
	if err == nil && tag.RowsAffected() == 0 { return ErrSoldOut } «soldout»
	return err
}
`,
  },
  node: {
    file: 'buy.ts',
    source: `// buy.ts: trừ kho khi đặt hàng (pg)
// ❌ 1. Đọc rồi ghi, không khoá
async function buyNaive(id: number) {
  const { rows: [p] } = await pool.query("SELECT stock FROM products WHERE id = $1", [id]); «nRead»
  if (p.stock < 1) throw new SoldOut(); «nCheck»
  await pool.query("UPDATE products SET stock = $2 WHERE id = $1", [id, p.stock - 1]); // ghi một hằng số «naive»
}
// 2. Khoá bi quan: request sau chờ ở FOR UPDATE tới khi request trước COMMIT/ROLLBACK
async function buyLocked(id: number) {
  await withTx(async (c) => { // throw → ROLLBACK, xong → COMMIT «write»
    const { rows: [p] } = await c.query("SELECT stock FROM products WHERE id = $1 FOR UPDATE", [id]); «lock»
    if (p.stock < 1) throw new SoldOut(); «lCheck»
    await c.query("UPDATE products SET stock = $2 WHERE id = $1", [id, p.stock - 1]); «write»
  });
}
// 3. Khoá lạc quan: thua thì đọc lại, thử tối đa 3 lần
async function buyVersioned(id: number) {
  for (let attempt = 1; attempt <= 3; attempt++) { «retry»
    const { rows: [p] } = await pool.query("SELECT stock, version FROM products WHERE id = $1", [id]); «oRead»
    if (p.stock < 1) throw new SoldOut(); «oCheck»
    const r = await pool.query("UPDATE products SET stock = $2, version = version + 1 WHERE id = $1 AND version = $3", «ver»
      [id, p.stock - 1, p.version]); «ver»
    if (r.rowCount === 1) return; // 0 dòng: có người ghi trước → thử lại «conflict»
  }
  throw new HttpError(409, "Đông quá, thử lại sau"); «conflict»
}
// 4. Nguyên tử: một câu, DB tự kiểm tra và trừ dưới khoá hàng
async function buyAtomic(id: number) {
  const r = await pool.query("UPDATE products SET stock = stock - 1 WHERE id = $1 AND stock > 0", [id]); «atomic»
  if (r.rowCount === 0) throw new SoldOut(); «soldout»
}
`,
  },
  java: {
    file: 'OrderService.java',
    source: `// OrderService.java: trừ kho khi đặt hàng (Spring Data JPA, Product có @Version)
@Transactional // ❌ 1. đọc rồi ghi; overwriteStock là @Query "update … set stock = :s"
public void buyNaive(long id) {
    int stock = repo.findStockById(id); «nRead»
    if (stock < 1) throw new SoldOutException(); «nCheck»
    repo.overwriteStock(id, stock - 1); // ghi một hằng số «naive»
}
@Transactional // 2. khoá bi quan: findLockedById = SELECT … FOR UPDATE
public void buyLocked(long id) {
    Product p = repo.findLockedById(id).orElseThrow(); «lock»
    if (p.stock < 1) throw new SoldOutException(); // rollback cũng nhả khoá «lCheck»
    p.stock -= 1; // COMMIT: UPDATE rồi nhả khoá «write»
}
// 3. khoá lạc quan: mỗi lần thử là một transaction mới (@Retryable bọc ngoài @Transactional)
@Retryable(retryFor = ObjectOptimisticLockingFailureException.class, maxAttempts = 3) «retry»
@Transactional
public void buyVersioned(long id) {
    Product p = repo.findById(id).orElseThrow(); «oRead»
    if (p.stock < 1) throw new SoldOutException(); «oCheck»
    p.stock -= 1; // flush: UPDATE … SET stock = ?, version = ? WHERE id = ? AND version = ? «ver»
} // 0 dòng → ObjectOptimisticLockingFailureException; hết 3 lần → @Recover trả 409 «conflict»
// 4. nguyên tử (khai báo trong ProductRepo)
@Modifying @Query("update Product p set p.stock = p.stock - 1 where p.id = :id and p.stock > 0") «atomic»
int decrementIfAvailable(long id); «atomic»
@Transactional
public void buyAtomic(long id) {
    if (repo.decrementIfAvailable(id) == 0) throw new SoldOutException(); «soldout»
}
`,
  },
  csharp: {
    file: 'OrderService.cs',
    source: `// OrderService.cs: trừ kho khi đặt hàng (EF Core, Product.Version là concurrency token)
// ❌ 1. Đọc rồi ghi, không khoá
public async Task BuyNaive(long id) {
    var stock = await db.Products.Where(p => p.Id == id).Select(p => p.Stock).SingleAsync(); «nRead»
    if (stock < 1) throw new SoldOutException(); «nCheck»
    await db.Products.Where(p => p.Id == id).ExecuteUpdateAsync(s => s.SetProperty(p => p.Stock, stock - 1)); // hằng số «naive»
}
// 2. Khoá bi quan: request sau chờ ở FOR UPDATE tới khi request trước COMMIT/ROLLBACK
public async Task BuyLocked(long id) {
    await using var tx = await db.Database.BeginTransactionAsync(); // dispose khi chưa commit = ROLLBACK «write»
    var p = await db.Products.FromSql($"SELECT * FROM products WHERE id = {id} FOR UPDATE").SingleAsync(); «lock»
    if (p.Stock < 1) throw new SoldOutException(); «lCheck»
    p.Stock -= 1; p.Version++; await db.SaveChangesAsync(); await tx.CommitAsync(); «write»
}
// 3. Khoá lạc quan: thua thì đọc lại, thử tối đa 3 lần
public async Task BuyVersioned(long id) {
    for (var attempt = 1; attempt <= 3; attempt++) { «retry»
        db.ChangeTracker.Clear();
        var p = await db.Products.SingleAsync(x => x.Id == id); «oRead»
        if (p.Stock < 1) throw new SoldOutException(); «oCheck»
        p.Stock -= 1; p.Version++; // UPDATE … WHERE id = @id AND version = @gốc «ver»
        try { await db.SaveChangesAsync(); return; } «ver»
        catch (DbUpdateConcurrencyException) { } // 0 dòng: có người ghi trước → thử lại «conflict»
    }
    throw new ConflictException(); // thua 3 lần → 409 «conflict»
}
// 4. Nguyên tử: một câu, DB tự kiểm tra và trừ dưới khoá hàng
public async Task BuyAtomic(long id) {
    var n = await db.Products.Where(p => p.Id == id && p.Stock > 0) «atomic»
        .ExecuteUpdateAsync(s => s.SetProperty(p => p.Stock, p => p.Stock - 1)); «atomic»
    if (n == 0) throw new SoldOutException(); «soldout»
}
`,
  },
  rust: {
    file: 'buy.rs',
    source: `// buy.rs: trừ kho khi đặt hàng (sqlx)
// ❌ 1. Đọc rồi ghi, không khoá
async fn buy_naive(db: &PgPool, id: i64) -> Result<(), AppError> {
    let stock: i32 = sqlx::query_scalar("SELECT stock FROM products WHERE id = $1").bind(id).fetch_one(db).await?; «nRead»
    if stock < 1 { return Err(AppError::SoldOut); } «nCheck»
    sqlx::query("UPDATE products SET stock = $2 WHERE id = $1").bind(id).bind(stock - 1).execute(db).await?; // hằng số «naive»
    Ok(())
}
// 2. Khoá bi quan: request sau chờ ở FOR UPDATE tới khi request trước COMMIT/ROLLBACK
async fn buy_locked(db: &PgPool, id: i64) -> Result<(), AppError> {
    let mut tx = db.begin().await?; // drop khi chưa commit = ROLLBACK «write»
    let stock: i32 = sqlx::query_scalar("SELECT stock FROM products WHERE id = $1 FOR UPDATE").bind(id).fetch_one(&mut *tx).await?; «lock»
    if stock < 1 { return Err(AppError::SoldOut); } «lCheck»
    sqlx::query("UPDATE products SET stock = $2 WHERE id = $1").bind(id).bind(stock - 1).execute(&mut *tx).await?; «write»
    tx.commit().await?; Ok(()) «write»
}
// 3. Khoá lạc quan: thua thì đọc lại, thử tối đa 3 lần
async fn buy_versioned(db: &PgPool, id: i64) -> Result<(), AppError> {
    for _attempt in 1..=3 { «retry»
        let (stock, ver): (i32, i64) = sqlx::query_as("SELECT stock, version FROM products WHERE id = $1").bind(id).fetch_one(db).await?; «oRead»
        if stock < 1 { return Err(AppError::SoldOut); } «oCheck»
        let r = sqlx::query("UPDATE products SET stock = $2, version = version + 1 WHERE id = $1 AND version = $3") «ver»
            .bind(id).bind(stock - 1).bind(ver).execute(db).await?; «ver»
        if r.rows_affected() == 1 { return Ok(()); } // 0 dòng: có người ghi trước → thử lại «conflict»
    }
    Err(AppError::Conflict) // thua 3 lần → 409 «conflict»
}
// 4. Nguyên tử: một câu, DB tự kiểm tra và trừ dưới khoá hàng
async fn buy_atomic(db: &PgPool, id: i64) -> Result<(), AppError> {
    let r = sqlx::query("UPDATE products SET stock = stock - 1 WHERE id = $1 AND stock > 0").bind(id).execute(db).await?; «atomic»
    if r.rows_affected() == 0 { return Err(AppError::SoldOut); } «soldout»
    Ok(())
}
`,
  },
};

const SQL = `-- products: cột version phục vụ khoá lạc quan
CREATE TABLE products (
  id      bigint PRIMARY KEY,
  name    text   NOT NULL,
  price   bigint NOT NULL,                   -- đồng
  stock   int    NOT NULL CHECK (stock >= 0),
  version bigint NOT NULL DEFAULT 1
);

-- ❌ 1. Đọc–sửa–ghi: UPDATE không biết người gửi đã đọc gì
UPDATE products SET price = 500000, stock = 15 WHERE id = 42;

-- 2. Khoá bi quan: phiên thứ hai chờ ở FOR UPDATE
SET lock_timeout = '3s';                     -- chờ quá 3 s → lỗi 55P03
SET idle_in_transaction_session_timeout = '30s';
BEGIN;
SELECT stock FROM products WHERE id = 42 FOR UPDATE;
UPDATE products SET stock = 29 WHERE id = 42;
COMMIT;                                      -- nhả khoá cho người kế tiếp

-- 3. Khoá lạc quan: compare-and-set trên version
UPDATE products SET price = 450000, stock = 10, version = version + 1
 WHERE id = 42 AND version = 7;              -- UPDATE 0 = đã có người ghi

-- 4. Nguyên tử: đọc–kiểm tra–ghi trong một câu, dưới khoá hàng
UPDATE products SET stock = stock - 1 WHERE id = 42 AND stock > 0
RETURNING stock;                             -- 0 dòng = hết hàng

-- Phiên thứ ba: ai đang chờ khoá, bị ai chặn
SELECT pid, state, wait_event_type, wait_event, pg_blocking_pids(pid) AS blocked_by,
       now() - xact_start AS tx_age, left(query, 40) AS query
  FROM pg_stat_activity WHERE datname = current_database();
`;

/* ---------------- Mô phỏng 50 request ---------------- */

interface Snap {
  reqs: RS[];
  stats: Stats;
  stock: number;
  version: number;
  holder: string | null;
  waiters: string[];
}

const zeroStats = (): Stats => ({ ok: 0, sold: 0, err: 0, upd: 0, wasted: 0, ms: 0 });

/** Khoá bi quan / nguyên tử: xử lý tuần tự theo khoá hàng. done = số request đã xong. */
function serialSnap(done: number, msOk: number, msSold: number, soldRunsUpdate: boolean): Snap {
  const reqs: RS[] = [];
  for (let i = 0; i < N; i++) {
    if (i < done) reqs.push(i < STOCK50 ? 'ok' : 'sold');
    else if (i === done) reqs.push('run');
    else if (i < done + POOL) reqs.push('lock');
    else reqs.push('queue');
  }
  const ok = Math.min(done, STOCK50);
  const sold = Math.max(0, done - STOCK50);
  return {
    reqs,
    stats: { ok, sold, err: 0, upd: ok + (soldRunsUpdate ? sold : 0), wasted: 0, ms: +(ok * msOk + sold * msSold).toFixed(1) },
    stock: STOCK50 - ok,
    version: 1,
    holder: done < N ? rn(done) : null,
    waiters: Array.from({ length: Math.max(0, Math.min(N, done + POOL) - done - 1) }, (_, k) => rn(done + 1 + k)),
  };
}

interface OptRound {
  n: number;
  active: number[];
  readStock: number;
  readVer: number;
  winner: number | null;
  gaveUp: number[];
  soldOut: number[];
  before: Snap;
  after: Snap;
}

function simOpt(): OptRound[] {
  const st: RS[] = Array(N).fill('queue');
  const tries: number[] = Array(N).fill(0);
  let active: number[] = [];
  let next = 0;
  let stock = STOCK50;
  let version = 1;
  const stats = zeroStats();
  const rounds: OptRound[] = [];
  const snap = (): Snap => ({ reqs: [...st], stats: { ...stats }, stock, version, holder: null, waiters: [] });
  let guard = 0;
  while ((next < N || active.length) && guard++ < 200) {
    while (active.length < POOL && next < N) active.push(next++);
    for (const i of active) st[i] = tries[i] ? 'retry' : 'run';
    const before = snap();
    const readStock = stock;
    const readVer = version;
    if (stock === 0) {
      for (const i of active) st[i] = 'sold';
      stats.sold += active.length;
      stats.ms += 1;
      rounds.push({ n: rounds.length + 1, active: [...active], readStock, readVer, winner: null, gaveUp: [], soldOut: [...active], before, after: snap() });
      active = [];
      continue;
    }
    const w = active[0];
    st[w] = 'ok';
    stock--;
    version++;
    stats.ok++;
    stats.upd += active.length;
    stats.wasted += active.length - 1;
    stats.ms += 2;
    const gave: number[] = [];
    for (const i of active.slice(1)) {
      tries[i]++;
      if (tries[i] >= MAX_TRY) {
        st[i] = 'err';
        stats.err++;
        gave.push(i);
      } else st[i] = 'retry';
    }
    rounds.push({ n: rounds.length + 1, active: [...active], readStock, readVer, winner: w, gaveUp: gave, soldOut: [], before, after: snap() });
    active = active.filter((i) => st[i] === 'retry');
  }
  return rounds;
}

function noneRound(k: number): Snap {
  // k = số đợt đã xong (0..5); mỗi đợt 10 request đọc cùng một giá trị
  const reqs: RS[] = [];
  for (let i = 0; i < N; i++) {
    if (i < k * POOL) reqs.push('ok');
    else if (i < (k + 1) * POOL) reqs.push('run');
    else reqs.push('queue');
  }
  return {
    reqs,
    stats: { ok: k * POOL, sold: 0, err: 0, upd: k * POOL, wasted: 0, ms: k * 6 },
    stock: STOCK50 - k,
    version: 1,
    holder: null,
    waiters: [],
  };
}

/** Kết quả cuối của cả 4 cách, cho bảng so sánh. */
function finalAll() {
  const opt = simOpt();
  const lastOpt = opt[opt.length - 1].after;
  return {
    none: { ok: N, sold: 0, err: 0, stock: STOCK50 - N / POOL, ms: (N / POOL) * 6, upd: N },
    pess: { ...serialSnap(N, 2, 1, false).stats, stock: 0 },
    opt: { ...lastOpt.stats, stock: lastOpt.stock },
    atomic: { ...serialSnap(N, 0.5, 0.2, true).stats, stock: 0 },
  };
}

/* ---------------- build ---------------- */

const emptyCl = (): Cl => ({ form: null, status: 'chưa mở form', stTone: 'muted', pkt: null, pktAt: 0, res: null, resTone: 'muted' });

function build(inputs: Record<string, unknown>) {
  const strat: Strat = (['none', 'pess', 'opt', 'atomic'] as Strat[]).includes(inputs.strategy as Strat) ? (inputs.strategy as Strat) : 'none';
  const mode: Mode = inputs.contention === 'fifty' ? 'fifty' : 'two';
  const r = recorder<S>({
    clock: '',
    row: mode === 'two' ? { price: P0, stock: S0, version: V0 } : { price: P0, stock: STOCK50, version: 1 },
    pending: null,
    hl: [],
    lock: { holder: null, waiters: [] },
    a: emptyCl(),
    b: emptyCl(),
    events: [],
    verdict: null,
    reqs: Array(N).fill('queue'),
    stats: zeroStats(),
    compare: false,
  });
  if (mode === 'two') buildTwo(r, strat);
  else buildFifty(r, strat);
  return r.frames;
}

type Rec = ReturnType<typeof recorder<S>>;

function buildTwo(r: Rec, strat: Strat) {
  const opt = strat === 'opt';
  const atomic = strat === 'atomic';
  const ev = (s: S, text: string, tone: Tone) => s.events.push({ text, tone });
  const send = (c: Cl, text: string) => {
    c.pkt = text;
    c.pktAt = 1;
    c.res = null;
  };
  const reply = (c: Cl, res: string, tone: Tone) => {
    c.pkt = null;
    c.pktAt = 0;
    c.res = res;
    c.resTone = tone;
  };

  r.step({
    title: 'Hàng 42 trong bảng products',
    note: (
      <>
        <p>
          Sản phẩm 42 (tai nghe) đang có giá <b>500.000 đ</b>, tồn kho <b>10</b>, cột <code>version = 7</code>. Hai nhân viên sắp sửa nó cùng
          lúc: <b>An</b> (phụ trách giá) giảm giá còn <b>450.000</b>; <b>Bình</b> (thủ kho) vừa nhận thêm 5 cái nên sửa tồn thành <b>15</b>.
        </p>
        <p>
          Hai thay đổi nằm ở hai cột khác nhau, không mâu thuẫn gì. Kết quả đúng phải là <b>450.000 · 15</b>. Ta xem cách{' '}
          <i>{STRAT_NAME[strat]}</i> có giữ được cả hai không.
        </p>
      </>
    ),
    code: 'sql:2-8',
    log: log.app('products#42 price=500000 stock=10 version=7'),
  });

  r.step(
    {
      title: '09:00:00 · An mở màn hình sửa',
      note: (
        <>
          <p>
            Trình duyệt gọi <code>GET /products/42</code>. Server chạy một câu <code>SELECT</code> rồi trả JSON
            {opt ? (
              <>
                {' '}
                kèm header <code>ETag: "7"</code> (chính là cột version)
              </>
            ) : null}
            . Form của An bây giờ là một <b>bản chụp</b>: giá 500.000, tồn 10.
          </p>
          <p>
            Request xong thì transaction cũng xong. Database <b>không hề biết</b> An đang "mở" sản phẩm này, không có khoá nào được giữ.
          </p>
        </>
      ),
      code: opt ? 'form:@get,@etag' : 'form:@get',
      log: log.net(`An: GET /products/42 → 200${opt ? ' ETag: "7"' : ''}`),
    },
    (s) => {
      s.clock = '09:00:00';
      s.a.form = { price: P0, stock: S0, ver: opt ? V0 : null, dirty: [], send: '' };
      s.a.status = 'đang sửa';
      s.a.stTone = 'app';
      ev(s, `An đọc 500.000 · 10${opt ? ' (v7)' : ''}`, 'app');
    },
  );

  r.step(
    {
      title: '09:00:05 · Bình mở cùng sản phẩm',
      note: (
        <>
          <p>
            Năm giây sau Bình cũng mở sản phẩm 42 và nhận đúng dữ liệu đó{opt ? ', cùng ETag "7"' : ''}. Bây giờ có <b>hai bản chụp</b> của
            cùng một hàng, nằm trên hai trình duyệt khác nhau.
          </p>
          <p className="muted">
            Không ai sai ở bước này. Đọc dữ liệu thì luôn an toàn; vấn đề chỉ xuất hiện khi ghi ngược bản chụp cũ vào database.
          </p>
        </>
      ),
      code: opt ? 'form:@get,@etag' : 'form:@get',
      log: log.net(`Bình: GET /products/42 → 200${opt ? ' ETag: "7"' : ''}`),
    },
    (s) => {
      s.clock = '09:00:05';
      s.b.form = { price: P0, stock: S0, ver: opt ? V0 : null, dirty: [], send: '' };
      s.b.status = 'đang sửa';
      s.b.stTone = 'net';
      ev(s, `Bình đọc 500.000 · 10${opt ? ' (v7)' : ''}`, 'net');
    },
  );

  r.step(
    {
      title: '25 giây trên giao diện',
      note: atomic ? (
        <>
          <p>
            An đổi giá thành 450.000, Bình đổi tồn kho. Ở cách này form <b>không gửi lại cả object</b> mà chỉ gửi phần thay đổi bằng{' '}
            <code>PATCH</code>: An gửi <code>{'{ price: 450000 }'}</code>, Bình gửi <code>{'{ stockDelta: +5 }'}</code> (nhập thêm 5 cái),
            không phải "tồn = 15".
          </p>
          <p>Gửi "+5" thay vì "15" là điểm mấu chốt: phép cộng sẽ được database làm trên giá trị mới nhất.</p>
        </>
      ) : (
        <>
          <p>
            An sửa ô giá thành <b>450.000</b> nhưng ô tồn kho trên form của An vẫn là <b>10</b>. Bình sửa tồn thành <b>15</b> nhưng ô giá trên
            form của Bình vẫn là <b>500.000</b>.
          </p>
          <p>
            Khi bấm Lưu, form gửi lại <b>toàn bộ object</b> bằng <code>PUT</code>, kể cả những ô người dùng không đụng tới. Đây là cách làm
            mặc định của hầu hết form CRUD và ORM.
          </p>
        </>
      ),
      log: log.app('An: price 500000 → 450000 · Bình: stock 10 → 15'),
    },
    (s) => {
      s.clock = '09:00:05 → 09:00:30';
      s.a.form!.price = PA;
      s.a.form!.dirty = ['price'];
      s.a.form!.send = atomic ? 'PATCH { price: 450000 }' : opt ? 'PUT + If-Match: "7"' : 'PUT cả form (giá + tồn)';
      s.b.form!.stock = SB;
      s.b.form!.dirty = ['stock'];
      s.b.form!.send = atomic ? 'PATCH { stockDelta: +5 }' : opt ? 'PUT + If-Match: "7"' : 'PUT cả form (giá + tồn)';
    },
  );

  if (strat === 'none') twoNone(r, ev, send, reply);
  else if (strat === 'pess') twoPess(r, ev, send, reply);
  else if (strat === 'opt') twoOpt(r, ev, send, reply);
  else twoAtomic(r, ev, send, reply);
}

type Ev = (s: S, text: string, tone: Tone) => void;
type Send = (c: Cl, text: string) => void;
type Reply = (c: Cl, res: string, tone: Tone) => void;

const finalTwo = (s: S): { text: string; tone: Tone } =>
  s.row.price === PA && s.row.stock === SB
    ? { text: 'Đúng: giữ được cả hai thay đổi', tone: 'ok' }
    : s.row.price !== PA
      ? { text: 'Lost update: mất giá mới của An', tone: 'danger' }
      : { text: 'Lost update: mất phần nhập kho của Bình', tone: 'danger' };

function twoNone(r: Rec, ev: Ev, send: Send, reply: Reply) {
  r.step(
    {
      title: '09:00:30.000 · An bấm Lưu',
      note: (
        <p>
          Trình duyệt gửi <code>PUT /products/42</code> với cả form: giá 450.000, tồn 10. Server chạy đúng một câu{' '}
          <code>UPDATE … SET price = 450000, stock = 10 WHERE id = 42</code>. Điều kiện duy nhất là <code>id</code>: câu lệnh không biết An đã
          đọc dữ liệu từ lúc nào.
        </p>
      ),
      code: 'form:@naive',
      log: log.net('An: PUT /products/42 {price:450000, stock:10}'),
    },
    (s) => {
      s.clock = '09:00:30.000';
      send(s.a, 'UPDATE price=450000, stock=10');
      s.pending = { price: PA, stock: S0, version: V0, by: 'An' };
      s.lock.holder = 'An';
    },
  );
  r.step(
    {
      title: '09:00:30.001 · Bình bấm Lưu',
      note: (
        <p>
          Gần như cùng lúc, form của Bình gửi giá <b>500.000</b> (bản chụp lúc 09:00:05) và tồn 15. UPDATE của An chưa commit và đang giữ khoá
          hàng, nên câu <code>UPDATE</code> của Bình chờ khoảng 1 ms. Chờ xong, nó vẫn sẽ ghi đúng những hằng số đã nhận.
        </p>
      ),
      code: 'form:@naive',
      log: log.net('Bình: PUT /products/42 {price:500000, stock:15}'),
    },
    (s) => {
      s.clock = '09:00:30.001';
      send(s.b, 'UPDATE price=500000, stock=15 ⏳');
      s.lock.waiters = ['Bình'];
    },
  );
  r.step(
    {
      title: 'An commit: hàng thành 450.000 · 10',
      note: (
        <p>
          UPDATE của An commit và trả <code>UPDATE 1</code>, An thấy "Đã lưu". Cột stock bị ghi lại giá trị 10 dù An không hề sửa nó. Lúc này
          vô hại vì chưa ai đổi stock, nhưng thói quen "gửi lại cả object" chính là mầm mống của lỗi sắp tới.
        </p>
      ),
      code: 'form:@naive',
      log: log.ok('An: UPDATE 1 → 200 OK'),
    },
    (s) => {
      s.clock = '09:00:30.002';
      s.row = { ...s.row, price: PA, stock: S0 };
      s.pending = null;
      s.hl = ['price'];
      s.lock = { holder: 'Bình', waiters: [] };
      reply(s.a, 'UPDATE 1 · 200', 'ok');
      s.a.status = 'đã lưu ✓';
      s.a.stTone = 'ok';
      ev(s, 'An ghi 450.000 · 10', 'app');
    },
  );
  r.step(
    {
      title: 'UPDATE 1: giá quay về 500.000',
      note: (
        <p>
          Database lại trả <code>UPDATE 1</code>, Bình cũng thấy "Đã lưu". Hàng bây giờ là <b>500.000 · 15</b>. Giá khuyến mãi của An đã bị ghi
          đè bằng giá cũ mà không có lỗi nào, không có log cảnh báo nào.
        </p>
      ),
      code: 'form:@naive',
      log: log.ok('Bình: UPDATE 1 → 200 OK'),
    },
    (s) => {
      s.clock = '09:00:30.003';
      s.row = { ...s.row, price: P0, stock: SB };
      s.hl = ['price', 'stock'];
      s.lock = { holder: null, waiters: [] };
      reply(s.b, 'UPDATE 1 · 200', 'ok');
      s.b.status = 'đã lưu ✓';
      s.b.stTone = 'ok';
      ev(s, 'Bình ghi 500.000 · 15', 'danger');
    },
  );
  r.step(
    {
      title: 'Lost update: thay đổi của An biến mất',
      note: (
        <>
          <p>
            Kỳ vọng 450.000 · 15, thực tế <b>500.000 · 15</b>. Hiện tượng này gọi là <b>lost update</b>: một lần ghi thành công bị lần ghi
            sau xoá mất, cả hai bên đều nhận 200 OK.
          </p>
          <p>
            Hậu quả thật: chương trình khuyến mãi không chạy dù An đã "lưu rồi". Người ta chỉ phát hiện khi khách hỏi, và rất khó chứng minh vì
            database không lưu lại gì về lần ghi đã mất.
          </p>
        </>
      ),
      log: log.warn('lost update: price 450000 của An bị ghi đè'),
    },
    (s) => {
      s.verdict = finalTwo(s);
      s.hl = [];
    },
  );
  r.step({
    title: 'Vì sao: đọc–sửa–ghi dựa trên bản chụp cũ',
    note: (
      <>
        <p>
          Nhìn dòng thời gian bên dưới: An đọc, Bình đọc, An ghi, Bình ghi. Mỗi người tính giá trị mới từ thứ mình đã <b>đọc</b>, rồi <b>ghi</b>{' '}
          đè lên hàng. Giữa lúc đọc và lúc ghi của Bình (25 giây) có người khác đã ghi, nhưng câu UPDATE không kiểm tra điều đó.
        </p>
        <p>
          Mẫu này gọi là <b>read–modify–write</b>. Không có biện pháp gì thì quy tắc thực tế là <b>"ai ghi sau thắng"</b> (last write wins).
        </p>
      </>
    ),
    code: 'sql:10-11',
  });
  r.step(
    {
      title: 'Đảo thứ tự: mất phần nhập kho',
      note: (
        <>
          <p>
            Nếu Bình lưu trước và An lưu sau, thứ bị mất là tồn kho: hàng thành 450.000 · <b>10</b> trong khi kho thật có 15 cái. Hệ thống sẽ báo
            hết hàng sớm hơn 5 cái và lệch kiểm kê cuối tháng.
          </p>
          <p className="muted">Thứ bị mất phụ thuộc vào ai bấm Lưu sau, tức là phụ thuộc may rủi. Đó là dấu hiệu của race condition.</p>
        </>
      ),
      log: log.warn('đảo thứ tự → price=450000 stock=10 (mất +5)'),
    },
    () => {},
  );
  r.step({
    title: 'Nâng mức cô lập cũng không cứu',
    note: (
      <>
        <p>
          Nhiều người nghĩ đặt <code>REPEATABLE READ</code> hay <code>SERIALIZABLE</code> là hết lost update. Ở đây thì không: lần đọc (GET lúc
          09:00:05) và lần ghi (PUT lúc 09:00:30) là <b>hai transaction khác nhau</b>, cách nhau 25 giây và hai request HTTP. Mức cô lập chỉ bảo
          vệ những gì nằm <b>trong cùng một transaction</b>.
        </p>
        <p>
          Câu UPDATE của Bình, xét riêng nó, hoàn toàn hợp lệ ở mọi mức cô lập. Xem thêm <a href="#/lesson/isolation-levels">Mức cô lập</a>.
        </p>
      </>
    ),
    code: 'form:@naive',
  });
  r.step({
    title: 'Khoá hàng của UPDATE cũng không cứu',
    note: (
      <p>
        Mỗi <code>UPDATE</code> đều khoá hàng cho tới khi commit, nên hai câu UPDATE không bao giờ ghi "chồng" lên nhau giữa chừng. Nhưng khoá
        chỉ <b>xếp hàng</b> các lần ghi, không kiểm tra <b>nội dung</b>: người xếp sau vẫn ghi hằng số 500.000 mà form gửi lên.
      </p>
    ),
    code: 'form:@naive',
  });
  r.step({
    title: 'ORM save() cũng y hệt',
    note: (
      <>
        <p>
          Code kiểu <code>repo.save(product)</code> (JPA), <code>db.Update(product)</code> (EF Core) hay <code>Object.assign(p, body)</code> rồi
          lưu đều sinh ra cùng một câu: <code>UPDATE … SET</code> mọi cột <code>WHERE id = ?</code>. Không khai báo cột version thì ORM không có
          gì để so.
        </p>
        <p className="muted">Lỗi này không lộ ra khi test một mình. Nó chỉ xuất hiện khi hai người sửa cùng một bản ghi trong vài chục giây.</p>
      </>
    ),
    code: 'form:@naive',
  });
  r.step({
    title: 'Có hay gặp không?',
    note: (
      <p>
        Một trang quản trị có 20 nhân viên, mỗi người sửa vài trăm sản phẩm mỗi ngày, mỗi lần mở form trung bình 30 giây. Sản phẩm "hot" (đang
        chạy khuyến mãi, vừa nhập hàng) được nhiều người sửa trong cùng giờ. Chỉ cần hai lần mở form chồng nhau là đủ. Với các hệ thống như CRM,
        ticket hỗ trợ, cấu hình, chuyện này xảy ra hằng tuần.
      </p>
    ),
  });
  r.step({
    title: 'Tự tái hiện trong 1 phút',
    note: (
      <>
        <p>
          Mở cùng một sản phẩm ở hai tab trình duyệt. Tab 1 sửa giá, tab 2 sửa tồn kho; lưu tab 1 rồi lưu tab 2. Tải lại: giá đã quay về như
          cũ. Hoặc dùng hai cửa sổ <code>psql</code>, mỗi cửa sổ chạy câu UPDATE với giá trị "đã đọc" của mình.
        </p>
        <p className="muted">Nên biến kịch bản này thành một integration test: hai request PUT với cùng dữ liệu gốc, khẳng định request sau bị từ chối.</p>
      </>
    ),
    code: 'sql:10-11',
  });
  r.step({
    title: 'Hai hướng sửa cho màn hình form',
    note: (
      <>
        <p>
          <b>Phát hiện xung đột</b>: thêm cột <code>version</code>, client gửi lại version đã đọc, UPDATE chỉ chạy khi version chưa đổi. Người
          lưu sau nhận <b>412/409</b> và được xem lại dữ liệu mới. Đây là khoá lạc quan.
        </p>
        <p>
          <b>Tránh xung đột</b>: chỉ gửi phần thay đổi (<code>PATCH</code>) và để database tự cộng trừ. Hai người sửa hai cột khác nhau không
          còn đè nhau. Đây là cập nhật nguyên tử.
        </p>
        <p className="muted">Khoá bi quan không hợp với form, xem lý do khi chọn chiến lược đó trong Inputs.</p>
      </>
    ),
    code: 'form:@ver,@atomic',
  });
  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Không có gì bảo vệ thì đọc–sửa–ghi qua form luôn có thể làm mất dữ liệu, và mất <b>trong im lặng</b>. Database không sai: nó làm đúng
          từng câu lệnh được gửi tới.
        </p>
        <p>
          Đổi <b>Chiến lược</b> trong Inputs để xem từng cách xử lý cùng tình huống này; đổi <b>Mức tranh chấp</b> sang 50 request để thấy lỗi
          này biến thành bán lố hàng.
        </p>
      </>
    ),
  });
}

function twoPess(r: Rec, ev: Ev, send: Send, reply: Reply) {
  r.step(
    {
      title: '09:00:30.000 · An bấm Lưu: BEGIN + FOR UPDATE',
      note: (
        <p>
          Server mở transaction và chạy <code>SELECT 1 FROM products WHERE id = 42 FOR UPDATE</code>. Câu này lấy <b>khoá ghi</b> trên hàng 42:
          từ giờ tới lúc An COMMIT, ai muốn sửa hoặc FOR UPDATE hàng này đều phải chờ.
        </p>
      ),
      code: 'form:@lock',
      log: log.os('tx An: BEGIN; SELECT … FOR UPDATE → khoá hàng 42'),
    },
    (s) => {
      s.clock = '09:00:30.000';
      send(s.a, 'BEGIN; SELECT … FOR UPDATE');
      s.lock.holder = 'An';
    },
  );
  r.step(
    {
      title: '09:00:30.001 · Bình bấm Lưu: phải chờ',
      note: (
        <>
          <p>
            Transaction của Bình chạy đúng câu đó và <b>bị chặn</b>: An đang giữ khoá. Request của Bình đứng yên, vẫn chiếm một connection
            trong pool.
          </p>
          <p>Đây là ý nghĩa của "bi quan": giả định xung đột sẽ xảy ra nên bắt người đến sau xếp hàng ngay từ lúc đọc.</p>
        </>
      ),
      code: 'form:@lock',
      log: log.warn('tx Bình: SELECT … FOR UPDATE → chờ khoá (Lock: transactionid)'),
    },
    (s) => {
      s.clock = '09:00:30.001';
      send(s.b, 'BEGIN; SELECT … FOR UPDATE ⏳');
      s.lock.waiters = ['Bình'];
      s.b.status = 'chờ khoá…';
      s.b.stTone = 'kernel';
    },
  );
  r.step({
    title: 'Nhìn từ phiên thứ ba: ai chặn ai',
    note: (
      <>
        <p>
          Trong <code>pg_stat_activity</code>, phiên của Bình có <code>wait_event_type = Lock</code>, <code>wait_event = transactionid</code>,
          và <code>pg_blocking_pids()</code> trả về pid phiên của An. Đây là câu truy vấn đầu tiên nên chạy khi API "treo" mà CPU database vẫn
          thấp.
        </p>
      </>
    ),
    code: 'sql:29-32',
    log: log.os('pid 4121 (Bình) blocked_by {4120} wait=Lock/transactionid'),
  });
  r.step(
    {
      title: 'An UPDATE giá trị trên form',
      note: (
        <p>
          Trong transaction của An: <code>UPDATE … SET price = 450000, stock = 10</code>. Bản mới mới chỉ nằm trong transaction của An (chưa
          commit), người khác đọc vẫn thấy 500.000.
        </p>
      ),
      code: 'form:@lockWrite',
      log: log.app('tx An: UPDATE price=450000, stock=10 (chưa commit)'),
    },
    (s) => {
      s.pending = { price: PA, stock: S0, version: V0, by: 'An' };
      s.a.pkt = 'UPDATE price=450000, stock=10';
    },
  );
  r.step(
    {
      title: '09:00:30.003 · An COMMIT, nhả khoá',
      note: (
        <p>
          Hàng thành <b>450.000 · 10</b>. Khoá được nhả, transaction của Bình tỉnh dậy sau khoảng 2 ms chờ và lấy được khoá. Câu FOR UPDATE của
          Bình đọc <b>bản mới nhất</b> đã commit (450.000), nên database "biết" giá đã đổi.
        </p>
      ),
      code: 'form:@lockWrite',
      log: [log.ok('tx An: COMMIT → 200 OK'), log.os('tx Bình: lấy được khoá sau 2 ms')],
    },
    (s) => {
      s.clock = '09:00:30.003';
      s.row = { ...s.row, price: PA, stock: S0 };
      s.pending = null;
      s.hl = ['price'];
      reply(s.a, 'COMMIT · 200', 'ok');
      s.a.status = 'đã lưu ✓';
      s.a.stTone = 'ok';
      s.lock = { holder: 'Bình', waiters: [] };
      s.b.status = 'có khoá';
      s.b.stTone = 'net';
      ev(s, 'An ghi 450.000 · 10', 'app');
    },
  );
  r.step(
    {
      title: 'Bình có khoá nhưng vẫn ghi form cũ',
      note: (
        <>
          <p>
            Code của Bình chỉ dùng FOR UPDATE để <b>khoá</b>, rồi ghi đúng những gì form gửi: <code>price = 500000, stock = 15</code>. Giá trị
            500.000 đến từ bản chụp lúc 09:00:05, không phải từ hàng vừa khoá.
          </p>
          <p>Khoá đến quá muộn: thứ cần bảo vệ là khoảng từ lúc Bình <b>đọc</b> (mở form) tới lúc ghi, không phải 2 ms lúc lưu.</p>
        </>
      ),
      code: 'form:@lockWrite',
      log: log.app('tx Bình: UPDATE price=500000, stock=15'),
    },
    (s) => {
      s.hl = [];
      s.pending = { price: P0, stock: SB, version: V0, by: 'Bình' };
      s.b.pkt = 'UPDATE price=500000, stock=15';
    },
  );
  r.step(
    {
      title: 'Bình COMMIT: giá lại về 500.000',
      note: (
        <p>
          Kết quả: <b>500.000 · 15</b>. Vẫn là lost update y như khi không làm gì, chỉ thêm 2 ms chờ. Khoá bi quan <b>đặt sai chỗ</b> thì chỉ
          làm chậm hệ thống mà không sửa được gì.
        </p>
      ),
      code: 'form:@lockWrite',
      log: [log.ok('tx Bình: COMMIT → 200 OK'), log.warn('lost update: price 450000 bị ghi đè')],
    },
    (s) => {
      s.clock = '09:00:30.005';
      s.row = { ...s.row, price: P0, stock: SB };
      s.pending = null;
      s.hl = ['price', 'stock'];
      s.lock = { holder: null, waiters: [] };
      reply(s.b, 'COMMIT · 200', 'ok');
      s.b.status = 'đã lưu ✓';
      s.b.stTone = 'ok';
      ev(s, 'Bình ghi 500.000 · 15', 'danger');
      s.verdict = finalTwo(s);
    },
  );
  r.step(
    {
      title: 'Thử khoá từ lúc mở form',
      note: (
        <>
          <p>
            Muốn khoá bi quan cứu được form thì phải khoá ngay ở <code>GET</code>: mở transaction, <code>SELECT … FOR UPDATE</code>, và{' '}
            <b>giữ transaction mở</b> suốt 25 giây An sửa trên màn hình, tới khi An bấm Lưu.
          </p>
          <p>
            Khi đó Bình bấm mở sản phẩm 42 lúc 09:00:05 sẽ bị treo tới 09:00:30. Dữ liệu đúng, nhưng Bình ngồi nhìn vòng xoay 25 giây.
          </p>
        </>
      ),
      code: 'sql:16-19',
      log: log.warn('tx An mở từ 09:00:00 · Bình chờ khoá 25 s'),
    },
    (s) => {
      s.clock = 'giả sử: khoá từ 09:00:00';
      s.verdict = null;
      s.row = { price: P0, stock: S0, version: V0 };
      s.hl = [];
      s.events = [
        { text: 'An BEGIN + FOR UPDATE', tone: 'app' },
        { text: 'Bình mở form ⏳ 25 s', tone: 'kernel' },
      ];
      s.a.form = { price: PA, stock: S0, ver: null, dirty: ['price'], send: 'giữ transaction mở' };
      s.a.status = 'giữ khoá 25 s';
      s.a.stTone = 'kernel';
      s.a.res = null;
      s.b.form = null;
      s.b.status = 'mở form… ⏳';
      s.b.stTone = 'kernel';
      s.b.res = null;
      s.lock = { holder: 'An', waiters: ['Bình'] };
    },
  );
  r.step(
    {
      title: 'Cái giá: connection bị giữ, "idle in transaction"',
      note: (
        <>
          <p>
            Trong 25 giây đó, phiên của An ở trạng thái <code>idle in transaction</code>: không làm gì nhưng giữ khoá và giữ{' '}
            <b>một connection</b>. Pool có 10 connection thì chỉ cần 10 người mở form là cả API đứng hình. Xem{' '}
            <a href="#/lesson/connection-pool">Connection pool</a>.
          </p>
          <p>
            Tệ hơn, HTTP là stateless: request Lưu có thể rơi vào một instance server khác, không có cách nào "tiếp tục" transaction đã mở ở
            request GET. Transaction mở lâu còn cản VACUUM dọn các phiên bản hàng cũ.
          </p>
        </>
      ),
      code: 'sql:14-15',
      log: log.warn('pg_stat_activity: state=idle in transaction, tx_age=00:00:25'),
    },
    () => {},
  );
  r.step(
    {
      title: 'An đi pha cà phê',
      note: (
        <p>
          Nếu An mở form rồi đi họp 10 phút, khoá bị giữ 10 phút. Database chỉ tự vệ được bằng cấu hình: <code>lock_timeout = '3s'</code> làm câu
          của Bình lỗi <code>55P03 lock_not_available</code> sau 3 giây, còn <code>idle_in_transaction_session_timeout</code> giết phiên ngồi im
          của An (và mọi thứ An đã sửa bị rollback).
        </p>
      ),
      code: 'sql:14-15',
      log: log.warn('ERROR: canceling statement due to lock timeout (55P03)'),
    },
    (s) => {
      s.clock = 'giả sử: 09:00:08';
      s.b.status = 'lỗi sau 3 s';
      s.b.stTone = 'danger';
      s.b.res = '55P03 lock timeout';
      s.b.resTone = 'danger';
      s.lock = { holder: 'An', waiters: [] };
    },
  );
  r.step({
    title: 'Khi nào khoá bi quan hợp?',
    note: (
      <>
        <p>
          Khi <b>cả</b> đọc, tính toán và ghi nằm trong <b>một request phía server</b>, chạy trong vài mili giây, không chờ người dùng: trừ kho,
          chuyển tiền, giữ ghế. Khi đó khoá chỉ giữ vài ms và người sau xếp hàng rất ngắn.
        </p>
        <p className="muted">Đổi Mức tranh chấp sang 50 request để thấy khoá bi quan làm tốt việc của nó.</p>
      </>
    ),
    code: 'sql:16-19',
  });
  r.step({
    title: 'Cách đúng cho màn hình form',
    note: (
      <p>
        Form là "transaction dài" kéo qua thao tác của con người, nên không giữ khoá được. Hai cách phù hợp: <b>khoá lạc quan</b> (version +
        If-Match, người sau nhận 412 và xem lại) hoặc <b>PATCH nguyên tử</b> (chỉ gửi phần đổi, database tự cộng trừ).
      </p>
    ),
    code: 'form:@ver,@atomic',
  });
  r.step({
    title: 'Ghi nhớ: khoá phải bao trùm lúc đọc',
    note: (
      <p>
        Khoá bi quan chỉ đúng khi nó được lấy <b>trước</b> lần đọc mà phép tính dựa vào, và chỉ rẻ khi được nhả sau vài mili giây. Lấy khoá
        lúc lưu (như bước 5) thì vô dụng; giữ khoá qua UI thì nguy hiểm. Trường hợp nhiều hàng còn có nguy cơ deadlock, xem{' '}
        <a href="#/lesson/db-deadlock">Deadlock</a>.
      </p>
    ),
  });
  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Khoá đúng lúc lưu: chờ 2 ms rồi <b>vẫn mất dữ liệu</b>. Khoá từ lúc mở form: đúng dữ liệu nhưng người khác treo 25 giây, connection
          bị giữ, rủi ro timeout. Khoá bi quan không phải công cụ cho form.
        </p>
        <p>
          Thử Chiến lược <i>Khoá lạc quan</i> với cùng tình huống, hoặc giữ chiến lược này và đổi Mức tranh chấp sang 50 request.
        </p>
      </>
    ),
  });
}

function twoOpt(r: Rec, ev: Ev, send: Send, reply: Reply) {
  r.step(
    {
      title: '09:00:30.000 · An lưu với If-Match: "7"',
      note: (
        <p>
          Form của An gửi <code>PUT /products/42</code> kèm header <code>If-Match: "7"</code>, nghĩa là "chỉ ghi nếu bản trên server vẫn là bản
          7 tôi đã thấy". Server chạy <code>UPDATE … SET …, version = version + 1 WHERE id = 42 AND version = 7</code>.
        </p>
      ),
      code: 'form:@ifmatch,@ver',
      log: log.net('An: PUT /products/42 If-Match: "7"'),
    },
    (s) => {
      s.clock = '09:00:30.000';
      send(s.a, 'UPDATE … WHERE version=7');
    },
  );
  r.step(
    {
      title: 'Bình lưu 1 ms sau, cũng If-Match: "7"',
      note: (
        <>
          <p>
            UPDATE của An đang chạy, chưa commit, đang giữ khoá hàng. UPDATE của Bình (<code>WHERE … AND version = 7</code>) tìm thấy hàng 42
            nhưng hàng đang bị khoá nên <b>chờ</b>, chưa trả kết quả.
          </p>
          <p className="muted">Mọi UPDATE đều khoá hàng nó sửa tới khi commit; khoá lạc quan không có nghĩa là "không có khoá nào".</p>
        </>
      ),
      code: 'form:@ver',
      log: log.os('Bình: UPDATE chờ khoá hàng 42 (An chưa commit)'),
    },
    (s) => {
      s.clock = '09:00:30.001';
      s.pending = { price: PA, stock: S0, version: V0 + 1, by: 'An' };
      send(s.b, 'UPDATE … WHERE version=7 ⏳');
      s.lock = { holder: 'An', waiters: ['Bình'] };
    },
  );
  r.step(
    {
      title: 'An commit: version 7 → 8',
      note: (
        <p>
          UPDATE của An trả <code>UPDATE 1</code> và commit. Hàng thành <b>450.000 · 10 · v8</b>; server trả 200 kèm <code>ETag: "8"</code>.
        </p>
      ),
      code: 'form:@ver',
      log: log.ok('An: UPDATE 1 → 200 OK, ETag: "8"'),
    },
    (s) => {
      s.clock = '09:00:30.002';
      s.row = { price: PA, stock: S0, version: V0 + 1 };
      s.pending = null;
      s.hl = ['price', 'version'];
      s.lock = { holder: 'Bình', waiters: [] };
      reply(s.a, 'UPDATE 1 · ETag "8"', 'ok');
      s.a.status = 'đã lưu ✓';
      s.a.stTone = 'ok';
      s.a.form!.ver = V0 + 1;
      ev(s, 'An ghi v7 → v8', 'app');
    },
  );
  r.step(
    {
      title: 'Bình tỉnh dậy, kiểm tra lại WHERE: 0 dòng',
      note: (
        <>
          <p>
            Ở READ COMMITTED (mặc định của PostgreSQL), khi hàng nó chờ đã bị người khác sửa và commit, UPDATE của Bình <b>đánh giá lại điều
            kiện WHERE trên bản mới nhất</b>. Bản mới có <code>version = 8</code>, không khớp <code>version = 7</code>, nên câu lệnh bỏ qua hàng
            này: <code>UPDATE 0</code>.
          </p>
          <p>Đây là compare-and-set: kiểm tra và ghi xảy ra trong <b>một câu lệnh</b>, dưới khoá hàng, nên không có khe hở nào để chen vào.</p>
        </>
      ),
      code: 'form:@ver,@conflict',
      log: log.warn('Bình: UPDATE 0 (version đã là 8)'),
    },
    (s) => {
      s.lock = { holder: null, waiters: [] };
      s.hl = [];
      s.b.pkt = 'UPDATE 0';
    },
  );
  r.step(
    {
      title: 'Bình nhận 412 Precondition Failed',
      note: (
        <p>
          0 dòng bị ảnh hưởng nghĩa là "bản bạn sửa đã cũ". Server trả <b>412 Precondition Failed</b> (điều kiện If-Match không thoả). Không có
          dữ liệu nào bị ghi đè: hàng vẫn là 450.000 · 10 · v8.
        </p>
      ),
      code: 'form:@conflict',
      log: log.warn('Bình: PUT → 412 Precondition Failed'),
    },
    (s) => {
      reply(s.b, '412 Precondition Failed', 'danger');
      s.b.status = 'xung đột: cần tải lại';
      s.b.stTone = 'danger';
      ev(s, 'Bình ghi v7 → 412', 'danger');
    },
  );
  r.step(
    {
      title: 'Giao diện của Bình: tải lại và so sánh',
      note: (
        <>
          <p>
            Giao diện tốt không chỉ báo "lỗi, thử lại". Nó gọi lại <code>GET</code> (nhận v8) và hiện cho Bình: "Giá đã được đổi 500.000 →
            450.000 trong lúc bạn sửa. Thay đổi của bạn: tồn 10 → 15." Bình giữ giá mới, áp lại phần tồn kho của mình.
          </p>
          <p className="muted">Với form, đừng tự động gửi lại form cũ khi gặp 412: làm vậy là quay về "ai ghi sau thắng".</p>
        </>
      ),
      code: 'form:@get,@etag',
      log: log.net('Bình: GET /products/42 → 200 ETag: "8"'),
    },
    (s) => {
      s.clock = '09:00:33';
      s.b.form = { price: PA, stock: SB, ver: V0 + 1, dirty: ['stock'], send: 'PUT + If-Match: "8"' };
      s.b.status = 'đã gộp, lưu lại';
      s.b.stTone = 'net';
      s.b.res = null;
      ev(s, 'Bình đọc lại (v8)', 'net');
    },
  );
  r.step(
    {
      title: 'Bình lưu lại với If-Match: "8"',
      note: (
        <p>
          Lần này <code>WHERE id = 42 AND version = 8</code> khớp. <code>UPDATE 1</code>, version 8 → 9, hàng thành <b>450.000 · 15</b>.
        </p>
      ),
      code: 'form:@ifmatch,@ver',
      log: log.ok('Bình: UPDATE 1 → 200 OK, ETag: "9"'),
    },
    (s) => {
      s.clock = '09:00:41';
      s.row = { price: PA, stock: SB, version: V0 + 2 };
      s.hl = ['stock', 'version'];
      reply(s.b, 'UPDATE 1 · ETag "9"', 'ok');
      s.b.status = 'đã lưu ✓';
      s.b.stTone = 'ok';
      s.b.form!.ver = V0 + 2;
      ev(s, 'Bình ghi v8 → v9', 'ok');
    },
  );
  r.step(
    {
      title: 'Kết quả đúng: 450.000 · 15',
      note: (
        <p>
          Cả hai thay đổi còn nguyên. Cái giá là Bình phải làm thêm một thao tác, và chỉ trong lúc <b>thật sự</b> có xung đột. Phần lớn thời
          gian không ai sửa trùng, khoá lạc quan gần như miễn phí: không khoá thêm, không chờ, chỉ thêm một điều kiện vào WHERE.
        </p>
      ),
      log: log.ok('products#42 price=450000 stock=15 version=9'),
    },
    (s) => {
      s.hl = [];
      s.verdict = finalTwo(s);
    },
  );
  r.step({
    title: 'Vì sao một cột version là đủ',
    note: (
      <>
        <p>
          Mỗi lần ghi thành công tăng version lên 1, nên "version vẫn là 7" tương đương "chưa ai ghi kể từ lúc tôi đọc". Có thể so tất cả các
          cột (<code>WHERE price = 500000 AND stock = 10</code>) nhưng dài, dễ sót cột, và không phát hiện được kiểu A→B→A.
        </p>
        <p className="muted">
          Đừng dùng <code>updated_at</code> thay version nếu độ phân giải thấp (giây) hoặc đồng hồ server có thể lùi; số nguyên tăng dần thì
          không bao giờ trùng.
        </p>
      </>
    ),
    code: 'sql:21-23',
  });
  r.step({
    title: '412 hay 409?',
    note: (
      <>
        <p>
          Version đi qua header <code>If-Match</code> (lấy từ <code>ETag</code>) thì trả <b>412 Precondition Failed</b>, đúng ngữ nghĩa HTTP.
          Version nằm trong body JSON thì thường trả <b>409 Conflict</b>. Client không gửi If-Match mà API bắt buộc có thì trả{' '}
          <b>428 Precondition Required</b>, tránh client cũ lặng lẽ ghi đè.
        </p>
        <p className="muted">
          ETag ở đây dùng cho ghi có điều kiện; cùng giá trị đó cũng dùng cho cache với If-None-Match, xem{' '}
          <a href="#/lesson/http-caching">HTTP caching</a> và <a href="#/lesson/rest-api-design">Thiết kế REST API</a>.
        </p>
      </>
    ),
    code: 'form:@etag,@conflict',
  });
  r.step({
    title: 'Lỗi hay gặp: đọc version lúc lưu',
    note: (
      <>
        <p>
          Lỗi phổ biến nhất khi dùng JPA <code>@Version</code> / EF Core concurrency token: handler PUT tải entity <b>mới</b> từ database, chép
          dữ liệu form vào rồi lưu. Version được so là version vừa đọc ở chính request đó, không phải version người dùng đã thấy 25 giây trước,
          nên gần như luôn khớp. Kết quả: vẫn lost update.
        </p>
        <p>
          Version phải đi <b>từ client</b> (If-Match hoặc trường ẩn trong form) và được dùng làm giá trị so sánh, như code Java/C# bên cạnh làm.
        </p>
      </>
    ),
    code: 'form:@ver,@conflict',
  });
  r.step({
    title: 'Tự động thử lại hay hỏi người dùng?',
    note: (
      <p>
        Với form do người sửa: hỏi người dùng (hiện khác biệt, gộp), vì máy không biết ý định nào đúng. Với thao tác máy làm từ đầu tới cuối
        (trừ kho, tăng bộ đếm): server có thể tự <b>đọc lại, tính lại, ghi lại</b> vài lần, vì phép tính được làm lại trên dữ liệu mới.
      </p>
    ),
  });
  r.step({
    title: 'Khi nhiều người tranh một hàng',
    note: (
      <p>
        Hai người thì xung đột hiếm, khoá lạc quan rất rẻ. Nhưng nếu 50 request cùng sửa một hàng trong vài mili giây, mỗi lượt chỉ một người
        thắng, những người còn lại thử lại liên tục. Đổi Mức tranh chấp sang 50 request để xem chuyện gì xảy ra.
      </p>
    ),
  });
  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Khoá lạc quan = thêm cột version + điều kiện <code>AND version = ?</code> + xử lý "0 dòng" thành 412/409. Không giữ khoá qua giao diện,
          không chờ, người lưu sau được báo thay vì bị mất dữ liệu.
        </p>
        <p>
          Thử Chiến lược <i>Cập nhật nguyên tử</i> để thấy một cách tránh luôn xung đột, hoặc đổi Mức tranh chấp để thấy giới hạn của cách này.
        </p>
      </>
    ),
  });
}

function twoAtomic(r: Rec, ev: Ev, send: Send, reply: Reply) {
  r.step(
    {
      title: '09:00:30.000 · An gửi PATCH { price }',
      note: (
        <p>
          Server chạy <code>UPDATE products SET price = COALESCE(450000, price), stock = stock + 0 WHERE id = 42</code>. Không có bước đọc nào
          trong code: câu lệnh chỉ nói "đặt giá thành 450.000", cột stock giữ nguyên giá trị đang có <b>trong database</b>.
        </p>
      ),
      code: 'form:@atomic',
      log: log.net('An: PATCH /products/42 {price:450000}'),
    },
    (s) => {
      s.clock = '09:00:30.000';
      send(s.a, 'SET price = 450000');
    },
  );
  r.step(
    {
      title: '09:00:30.001 · Bình gửi PATCH { stockDelta: +5 }',
      note: (
        <p>
          Server chạy <code>UPDATE … SET price = COALESCE(NULL, price), stock = stock + 5 WHERE id = 42</code>. UPDATE của An chưa commit và
          đang giữ khoá hàng, nên câu của Bình <b>chờ</b>.
        </p>
      ),
      code: 'form:@atomic',
      log: log.os('Bình: UPDATE chờ khoá hàng 42'),
    },
    (s) => {
      s.clock = '09:00:30.001';
      s.pending = { price: PA, stock: S0, version: V0, by: 'An' };
      send(s.b, 'SET stock = stock + 5 ⏳');
      s.lock = { holder: 'An', waiters: ['Bình'] };
    },
  );
  r.step(
    {
      title: 'An commit: 450.000 · 10',
      note: <p>An nhận 200. Khoá hàng được nhả, câu UPDATE của Bình được chạy tiếp.</p>,
      code: 'form:@atomic',
      log: log.ok('An: UPDATE 1 → 200 OK'),
    },
    (s) => {
      s.clock = '09:00:30.002';
      s.row = { ...s.row, price: PA };
      s.pending = null;
      s.hl = ['price'];
      s.lock = { holder: 'Bình', waiters: [] };
      reply(s.a, 'UPDATE 1 · 200', 'ok');
      s.a.status = 'đã lưu ✓';
      s.a.stTone = 'ok';
      ev(s, 'An: price = 450.000', 'app');
    },
  );
  r.step(
    {
      title: 'Bình chạy trên bản mới nhất',
      note: (
        <>
          <p>
            Ở READ COMMITTED, khi hàng đang chờ đã bị sửa, PostgreSQL <b>tính lại biểu thức trên bản mới nhất</b>: <code>stock + 5</code> = 10 +
            5 = 15, còn <code>COALESCE(NULL, price)</code> lấy giá 450.000 vừa commit.
          </p>
          <p>Database tự làm read–modify–write bên trong một câu lệnh, dưới khoá hàng. Ứng dụng không cần đọc trước nên không có bản chụp cũ.</p>
        </>
      ),
      code: 'form:@atomic',
      log: log.os('Bình: stock = 10 + 5 trên bản đã commit'),
    },
    (s) => {
      s.hl = [];
      s.pending = { price: PA, stock: SB, version: V0, by: 'Bình' };
    },
  );
  r.step(
    {
      title: 'Bình commit: 450.000 · 15',
      note: <p>Cả hai thay đổi còn nguyên, không ai phải chờ quá 1 ms, không ai bị báo lỗi, không cần cột version.</p>,
      code: 'form:@atomic',
      log: log.ok('Bình: UPDATE 1 → 200 OK'),
    },
    (s) => {
      s.clock = '09:00:30.003';
      s.row = { ...s.row, price: PA, stock: SB };
      s.pending = null;
      s.hl = ['stock'];
      s.lock = { holder: null, waiters: [] };
      reply(s.b, 'UPDATE 1 · 200', 'ok');
      s.b.status = 'đã lưu ✓';
      s.b.stTone = 'ok';
      ev(s, 'Bình: stock = stock + 5', 'net');
      s.verdict = finalTwo(s);
    },
  );
  r.step({
    title: 'Vì sao đúng: không có bản chụp cũ',
    note: (
      <p>
        Lost update sinh ra vì ứng dụng ghi lại một giá trị đã tính từ lần đọc cũ. Ở đây ứng dụng không gửi "giá trị mới" của cột stock mà gửi{' '}
        <b>phép biến đổi</b> (+5), và chỉ gửi cột mình sửa. Database áp phép biến đổi lên giá trị hiện tại, nên thứ tự đến không quan trọng.
      </p>
    ),
    code: 'sql:25-27',
  });
  r.step(
    {
      title: 'Phải gửi delta, không gửi số tuyệt đối',
      note: (
        <>
          <p>
            Nếu Bình gõ "15" và server chạy <code>SET stock = 15</code>, mọi thứ lại mong manh: một đơn hàng vừa trừ 1 cái (10 → 9) trong lúc
            Bình đang nhập sẽ bị xoá mất, tồn đúng phải là 14.
          </p>
          <p className="muted">
            Kho hàng thật thường ghi từng phiếu nhập/xuất (bảng stock_movements) và cập nhật tồn bằng phép cộng, không bao giờ gán thẳng.
          </p>
        </>
      ),
      log: log.warn('SET stock = 15 sẽ xoá mất đơn vừa trừ 1'),
    },
    () => {},
  );
  r.step(
    {
      title: 'Giới hạn: hai người cùng sửa giá',
      note: (
        <>
          <p>
            Giả sử Cường cũng đặt giá 480.000 cùng lúc An đặt 450.000. Hai câu <code>SET price = …</code> đều thành công, ai commit sau thắng, và
            không ai được báo. Đây là xung đột <b>ý định</b>: database không thể biết giá nào đúng.
          </p>
          <p>
            Cập nhật nguyên tử <b>tránh</b> xung đột khi hai thay đổi cộng dồn được; khi chúng loại trừ nhau thì cần <b>phát hiện</b>, tức là
            thêm version/If-Match. Hai cách kết hợp tốt: PATCH chỉ phần đổi, kèm If-Match.
          </p>
        </>
      ),
      code: 'form:@ver',
      log: log.warn('An SET 450000 · Cường SET 480000 → ai sau thắng'),
    },
    () => {},
  );
  r.step({
    title: 'Ràng buộc đặt trong WHERE',
    note: (
      <p>
        Cập nhật nguyên tử còn kiểm tra được điều kiện: <code>SET stock = stock - 1 WHERE id = 42 AND stock &gt; 0</code> trả 0 dòng khi hết
        hàng. Điều kiện được đánh giá lại trên bản mới nhất nên không thể trừ xuống âm. Thêm <code>CHECK (stock &gt;= 0)</code> làm lưới an
        toàn cuối cùng.
      </p>
    ),
    code: 'sql:25-27',
  });
  r.step({
    title: 'RETURNING: biết kết quả mà không cần đọc lại',
    note: (
      <p>
        <code>UPDATE … RETURNING price, stock</code> trả về hàng sau khi sửa trong cùng một round trip. API trả luôn giá trị mới cho client.
        Đọc lại bằng một câu SELECT riêng thì có thể thấy dữ liệu của người khác vừa ghi xen vào.
      </p>
    ),
    code: 'sql:25-27',
  });
  r.step({
    title: 'Khoá giữ ngắn nhất có thể',
    note: (
      <p>
        Khoá hàng chỉ giữ trong thời gian chạy một câu lệnh cộng commit, cỡ dưới 1 ms. Không có transaction nhiều bước, không có round trip
        nào giữa lúc đọc và lúc ghi. Vì vậy đây cũng là cách chịu tranh chấp cao tốt nhất (xem chế độ 50 request).
      </p>
    ),
  });
  r.step({
    title: 'Khi nào không dùng được',
    note: (
      <p>
        Khi giá trị mới phụ thuộc logic phức tạp không viết gọn được bằng SQL: đọc nhiều bảng, gọi dịch vụ khác, quy tắc nghiệp vụ dài. Khi đó
        quay về khoá bi quan (transaction ngắn phía server) hoặc khoá lạc quan (đọc, tính, ghi có điều kiện, thử lại).
      </p>
    ),
  });
  r.step({
    title: 'ORM vẫn làm được',
    note: (
      <p>
        EF Core: <code>ExecuteUpdateAsync(s =&gt; s.SetProperty(p =&gt; p.Stock, p =&gt; p.Stock + delta))</code>. JPA:{' '}
        <code>@Modifying @Query("update Product p set p.stock = p.stock + :d …")</code>. Chú ý: các câu cập nhật hàng loạt này đi thẳng xuống
        database, bỏ qua entity đang nằm trong bộ nhớ và không tự tăng <code>@Version</code>.
      </p>
    ),
    code: 'form:@atomic',
  });
  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Gửi phần thay đổi và để database làm phép tính: không lost update, không chờ lâu, không lỗi. Không phát hiện được hai người cùng đặt
          một cột thành hai giá trị khác nhau, khi đó cần thêm version.
        </p>
        <p>Đổi Mức tranh chấp sang 50 request để thấy cách này nhanh thế nào khi cả trăm request tranh một hàng.</p>
      </>
    ),
  });
}

/* ---------- chế độ 50 request ---------- */

function buildFifty(r: Rec, strat: Strat) {
  const apply = (s: S, sn: Snap) => {
    s.reqs = sn.reqs;
    s.stats = sn.stats;
    s.row = { ...s.row, stock: sn.stock, version: sn.version };
    s.lock = { holder: sn.holder, waiters: sn.waiters };
  };
  const codeFirst: Record<Strat, string> = { none: 'buy:@nRead', pess: 'buy:@lock', opt: 'buy:@oRead', atomic: 'buy:@atomic' };

  r.step({
    title: 'Flash sale: 30 tai nghe, 50 người bấm Mua',
    note: (
      <>
        <p>
          Đúng 12:00, 50 request <code>POST /orders</code> cho sản phẩm 42 đến trong khoảng 20 ms. Kho có <b>30</b> cái. Kết quả đúng:{' '}
          <b>30 đơn thành công, 20 người nhận "hết hàng"</b>, tồn kho về 0.
        </p>
        <p>
          Mỗi request phải làm một việc nhỏ: đọc tồn kho, kiểm tra còn hàng, trừ 1. Ta xem cách <i>{STRAT_NAME[strat]}</i> xử lý khi 50
          request cùng sửa một hàng.
        </p>
      </>
    ),
    code: 'sql:2-8',
    log: log.app('products#42 stock=30 version=1 · 50 request trong 20 ms'),
  });
  r.step(
    {
      title: 'Pool chỉ có 10 connection',
      note: (
        <p>
          Server dùng connection pool 10 kết nối. R1–R10 lấy được connection và chạy ngay; R11–R50 xếp hàng chờ pool. Mỗi khi một request xong,
          request kế tiếp mới vào được. Vì vậy tại mỗi thời điểm có tối đa 10 request cùng chạm vào hàng 42.
        </p>
      ),
      code: codeFirst[strat],
      log: log.os('pool: 10/10 đang dùng, 40 đang chờ'),
    },
    (s) => {
      for (let i = 0; i < N; i++) s.reqs[i] = i < POOL ? 'run' : 'queue';
    },
  );

  if (strat === 'none') fiftyNone(r, apply);
  else if (strat === 'pess') fiftySerial(r, apply, 'pess');
  else if (strat === 'opt') fiftyOpt(r, apply);
  else fiftySerial(r, apply, 'atomic');

  const all = finalAll();
  r.step(
    {
      title: 'So sánh 4 cách với 50 request',
      note: (
        <>
          <p>
            Bảng bên phải là kết quả của cả bốn cách với cùng đợt 50 request (thời gian là ước lượng: khoá bi quan ~2 ms/đơn vì 3 round trip
            trong transaction, nguyên tử ~0,5 ms/đơn vì một câu lệnh).
          </p>
          <p>
            Chỉ <b>khoá bi quan</b> và <b>cập nhật nguyên tử</b> cho kết quả đúng. Nguyên tử nhanh nhất vì giữ khoá ngắn nhất. Khoá lạc quan an
            toàn về dữ liệu nhưng bỏ cuộc oan {all.opt.err} người dù kho còn {all.opt.stock} cái.
          </p>
        </>
      ),
    },
    (s) => {
      s.compare = true;
    },
  );
  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Tranh chấp thấp, thao tác kéo dài qua giao diện (form): khoá lạc quan. Tranh chấp cao trên một hàng, thao tác ngắn phía server: cập
          nhật nguyên tử nếu viết được bằng một câu SQL, nếu không thì khoá bi quan trong transaction thật ngắn.
        </p>
        <p>
          Đổi <b>Chiến lược</b> để xem từng cách chạy từng bước; đổi <b>Mức tranh chấp</b> về 2 người để thấy bức tranh ngược lại với form.
        </p>
      </>
    ),
  });
}

function fiftyNone(r: Rec, apply: (s: S, sn: Snap) => void) {
  r.step(
    {
      title: 'Đợt 1: R1–R10 cùng đọc stock = 30',
      note: (
        <p>
          Mười request chạy song song, mỗi request <code>SELECT stock</code> và nhận <b>30</b>. Câu SELECT thường không lấy khoá, nên cả 10
          đọc được ngay cùng một giá trị.
        </p>
      ),
      code: 'buy:@nRead',
      log: log.app('R1..R10: SELECT stock → 30'),
    },
    (s) => apply(s, noneRound(0)),
  );
  r.step({
    title: 'Cả 10 kiểm tra 30 ≥ 1: còn hàng',
    note: <p>Kiểm tra đúng với dữ liệu mỗi request đã đọc. Vấn đề là dữ liệu đó sẽ cũ ngay khi request đầu tiên ghi xong.</p>,
    code: 'buy:@nCheck',
  });
  r.step(
    {
      title: 'Cả 10 UPDATE stock = 29',
      note: (
        <>
          <p>
            Mỗi request gửi <code>UPDATE products SET stock = 29</code>: một <b>hằng số</b> tính sẵn trong ứng dụng (30 − 1). Khoá hàng bắt 10
            câu này xếp hàng, nhưng câu nào cũng ghi 29. Mười đơn hàng được tạo.
          </p>
        </>
      ),
      code: 'buy:@naive',
      log: log.warn('R1..R10: UPDATE stock = 29 (×10)'),
    },
    (s) => {
      s.row.stock = 29;
      s.hl = ['stock'];
    },
  );
  r.step(
    {
      title: 'Hết đợt 1: 10 đơn, kho chỉ giảm 1',
      note: <p>10 cái đã bán nhưng tồn kho chỉ giảm từ 30 xuống 29. Chín lần trừ đã "mất", không có lỗi nào.</p>,
      log: log.warn('10 đơn, stock 30 → 29'),
    },
    (s) => {
      apply(s, noneRound(1));
      s.hl = [];
    },
  );
  for (let k = 1; k < 5; k++) {
    r.step(
      {
        title: `Đợt ${k + 1}: R${k * 10 + 1}–R${k * 10 + 10} đọc ${30 - k}, ghi ${29 - k}`,
        note:
          k === 1 ? (
            <p>
              Mười request tiếp theo lấy connection, cùng đọc 29, cùng ghi 28. Mỗi đợt 10 đơn mà kho chỉ giảm 1.
            </p>
          ) : k === 2 ? (
            <p>Đợt ba: đơn thứ 30 đã được tạo, đáng lẽ kho phải về 0 và mọi request sau đó bị từ chối. Thực tế kho vẫn còn 27.</p>
          ) : k === 3 ? (
            <p>Đợt bốn: request R31–R40 vẫn thấy "còn 27 cái" và bán tiếp. Đây là những đơn hàng không có hàng để giao.</p>
          ) : (
            <p>Đợt cuối: R41–R50 cũng thành công. Không request nào bị báo hết hàng.</p>
          ),
        code: 'buy:@nRead,@naive',
        log: log.warn(`R${k * 10 + 1}..R${k * 10 + 10}: stock ${30 - k} → ${29 - k}`),
      },
      (s) => {
        const sn = noneRound(k + 1);
        apply(s, sn);
        for (let i = 0; i < N; i++) if (sn.reqs[i] === 'ok' && i >= STOCK50) s.reqs[i] = 'over';
        s.hl = ['stock'];
      },
    );
  }
  r.step(
    {
      title: 'Kết thúc: 50 đơn thành công, kho còn 25',
      note: (
        <>
          <p>
            Cả 50 khách nhận "đặt hàng thành công". Thực tế chỉ có 30 cái: <b>bán lố 20</b>. Tồn kho hiển thị 25, lệch 45 so với thật (đáng lẽ
            30 − 50 = −20, không thể có).
          </p>
          <p>Và vì kho còn "25", hệ thống sẽ tiếp tục bán cho đợt khách tiếp theo.</p>
        </>
      ),
      log: log.warn('50 đơn · stock=25 · bán lố 20'),
    },
    (s) => {
      s.hl = [];
      s.lock = { holder: null, waiters: [] };
      for (let i = 0; i < N; i++) s.reqs[i] = i < STOCK50 ? 'ok' : 'over';
      s.verdict = { text: 'Sai: bán 50 cái khi chỉ có 30', tone: 'danger' };
    },
  );
  r.step({
    title: 'CHECK (stock >= 0) không bắt được',
    note: (
      <p>
        Bảng có ràng buộc <code>CHECK (stock &gt;= 0)</code>, nhưng tồn kho chưa bao giờ âm: nó chỉ giảm chậm hơn thực tế. Ràng buộc chỉ kiểm
        tra giá trị được ghi, không kiểm tra giá trị đó có tính từ dữ liệu cũ hay không.
      </p>
    ),
    code: 'sql:6',
  });
  r.step({
    title: 'Hậu quả nghiệp vụ',
    note: (
      <p>
        20 khách đã thanh toán cho hàng không tồn tại: phải huỷ đơn, hoàn tiền, xin lỗi, và thường kèm voucher đền bù. Đội vận hành mất cả ngày
        đối soát vì số liệu trong database "trông vẫn hợp lệ".
      </p>
    ),
  });
  r.step({
    title: 'Vì sao test không thấy',
    note: (
      <>
        <p>
          Một người bấm thử thì đọc và ghi luôn nối tiếp nhau, kết quả đúng. Lỗi chỉ hiện khi nhiều request <b>xen</b> vào giữa lúc đọc và lúc
          ghi của nhau. Muốn thấy phải test đồng thời: bắn 50 request cùng lúc (k6, hey, hoặc 50 goroutine/Task trong integration test) rồi
          khẳng định số đơn + tồn kho = 30.
        </p>
      </>
    ),
  });
  r.step({
    title: 'Đổi sang REPEATABLE READ thì sao?',
    note: (
      <p>
        Nếu SELECT và UPDATE nằm trong cùng một transaction REPEATABLE READ, PostgreSQL phát hiện hàng đã bị sửa sau snapshot và báo{' '}
        <code>40001 could not serialize access due to concurrent update</code> cho 9/10 request. Dữ liệu đúng, nhưng ứng dụng phải bắt lỗi và
        thử lại: thực chất là khoá lạc quan do database làm hộ. Code hiện tại không mở transaction nên mức cô lập không giúp gì.
      </p>
    ),
  });
  r.step({
    title: 'Ba cách sửa',
    note: (
      <>
        <p>
          <b>Khoá bi quan</b>: thêm <code>FOR UPDATE</code> vào câu SELECT, bọc trong transaction. <b>Khoá lạc quan</b>: thêm{' '}
          <code>AND version = ?</code> vào UPDATE và thử lại khi 0 dòng. <b>Nguyên tử</b>: bỏ hẳn bước đọc,{' '}
          <code>SET stock = stock - 1 WHERE stock &gt; 0</code>.
        </p>
        <p className="muted">Bảng so sánh ở bước sau cho thấy ba cách này khác nhau thế nào với đúng 50 request này.</p>
      </>
    ),
    code: 'buy:@lock,@ver,@atomic',
  });
}

function fiftySerial(r: Rec, apply: (s: S, sn: Snap) => void, kind: 'pess' | 'atomic') {
  const pess = kind === 'pess';
  const msOk = pess ? 2 : 0.5;
  const msSold = pess ? 1 : 0.2;
  const snap = (d: number) => serialSnap(d, msOk, msSold, !pess);
  const ms = (d: number) => snap(d).stats.ms;
  const fmtMs = (x: number) => String(x).replace('.', ',');

  if (pess) {
    r.step(
      {
        title: 'R1 lấy khoá: SELECT … FOR UPDATE → 30',
        note: (
          <p>
            Cả 10 request mở transaction và gửi <code>SELECT stock … FOR UPDATE</code>. R1 đến trước, lấy khoá ghi trên hàng 42 và đọc 30.
          </p>
        ),
        code: 'buy:@lock',
        log: log.os('R1: FOR UPDATE → khoá hàng 42, stock=30'),
      },
      (s) => apply(s, snap(0)),
    );
    r.step({
      title: 'R2–R10 đứng chờ khoá',
      note: (
        <>
          <p>
            Chín request còn lại bị chặn ở chính câu SELECT. Trong <code>pg_stat_activity</code> chúng hiện <code>wait_event = transactionid</code>
            . Chúng vẫn giữ connection trong lúc chờ, nên R11–R50 phải chờ pool.
          </p>
          <p className="muted">Người đến sau không đọc được gì cho tới khi người trước xong: không thể có bản chụp cũ.</p>
        </>
      ),
      code: 'sql:29-32',
      log: log.os('R2..R10: wait Lock/transactionid · R11..R50: chờ pool'),
    });
    r.step(
      {
        title: 'R1: 30 ≥ 1 → UPDATE 29 → COMMIT',
        note: (
          <p>
            R1 trừ 1 và commit sau khoảng <b>2 ms</b> (BEGIN, SELECT, UPDATE, COMMIT: vài round trip trong mạng nội bộ). COMMIT nhả khoá.
          </p>
        ),
        code: 'buy:@lCheck,@write',
        log: log.ok('R1: UPDATE stock=29, COMMIT (2 ms)'),
      },
      (s) => {
        apply(s, snap(1));
        s.hl = ['stock'];
      },
    );
    r.step(
      {
        title: 'R2 lấy khoá và đọc 29: bản mới nhất',
        note: (
          <p>
            Ở READ COMMITTED, <code>FOR UPDATE</code> sau khi chờ xong luôn trả bản <b>mới nhất đã commit</b>, không phải bản ở đầu câu lệnh.
            Nên R2 thấy 29, trừ thành 28. R11 lấy được connection R1 vừa trả và vào hàng chờ khoá.
          </p>
        ),
        code: 'buy:@lock',
        log: log.os('R2: FOR UPDATE → stock=29'),
      },
      (s) => {
        s.hl = [];
      },
    );
  } else {
    r.step(
      {
        title: 'R1–R10 gửi một câu UPDATE duy nhất',
        note: (
          <p>
            Mỗi request chỉ gửi <code>UPDATE products SET stock = stock - 1 WHERE id = 42 AND stock &gt; 0</code>. Không SELECT trước, không
            transaction nhiều bước. Đọc, kiểm tra và ghi đều nằm trong câu lệnh này.
          </p>
        ),
        code: 'buy:@atomic',
        log: log.app('R1..R10: UPDATE … stock = stock - 1 WHERE stock > 0'),
      },
      (s) => apply(s, snap(0)),
    );
    r.step({
      title: 'R1 khoá hàng, R2–R10 chờ khoảng 0,5 ms',
      note: (
        <p>
          UPDATE nào cũng phải lấy khoá hàng nên 10 câu vẫn xếp hàng. Khác biệt nằm ở <b>thời gian giữ khoá</b>: chỉ bằng một câu lệnh cộng
          commit, cỡ 0,5 ms, không có round trip nào về ứng dụng ở giữa.
        </p>
      ),
      code: 'buy:@atomic',
      log: log.os('R1: khoá hàng 42 · R2..R10 chờ'),
    });
    r.step(
      {
        title: 'R1 commit: 29. R2 đánh giá lại WHERE',
        note: (
          <>
            <p>
              Khi R1 commit, PostgreSQL cho R2 chạy tiếp và <b>đánh giá lại</b> cả <code>stock &gt; 0</code> lẫn <code>stock - 1</code> trên bản
              mới nhất (29). Cơ chế này (EvalPlanQual) là lý do câu UPDATE có điều kiện an toàn ở READ COMMITTED.
            </p>
          </>
        ),
        code: 'buy:@atomic',
        log: log.ok('R1: UPDATE 1 (stock=29) · R2: kiểm tra lại trên stock=29'),
      },
      (s) => {
        apply(s, snap(1));
        s.hl = ['stock'];
      },
    );
  }

  const marks = [10, 20, 30];
  for (const d of marks) {
    r.step(
      {
        title: `t ≈ ${fmtMs(ms(d))} ms: ${d} đơn xong, kho còn ${STOCK50 - d}`,
        note:
          d === 10 ? (
            <p>
              Mười request đầu xong lần lượt, mỗi request {pess ? 'giữ khoá ~2 ms' : 'giữ khoá ~0,5 ms'}. Connection được trả về pool, R11–R20
              vào thế chỗ và tiếp tục xếp hàng.
            </p>
          ) : d === 20 ? (
            <p>
              Không request nào lỗi, không ai phải thử lại. Cái giá là <b>chờ</b>: request vào sau đứng trong hàng lâu hơn.
            </p>
          ) : (
            <p>
              Đơn thứ 30 commit, tồn kho về <b>0</b>. Từ giờ, request nào lấy được khoá sẽ thấy hết hàng.
            </p>
          ),
        code: pess ? 'buy:@lock,@write' : 'buy:@atomic',
        log: log.ok(`${d} đơn · stock=${STOCK50 - d} · ${fmtMs(ms(d))} ms`),
      },
      (s) => {
        apply(s, snap(d));
        s.hl = d === 30 ? ['stock'] : [];
      },
    );
  }

  r.step(
    {
      title: `R31 thấy hết hàng`,
      note: pess ? (
        <p>
          R31 lấy khoá, đọc 0, kiểm tra thất bại nên ROLLBACK (cũng nhả khoá) và trả "hết hàng". Nhánh này nhanh hơn, khoảng 1 ms, vì không có
          UPDATE.
        </p>
      ) : (
        <p>
          UPDATE của R31 thấy <code>stock &gt; 0</code> sai nên không sửa hàng nào: <code>UPDATE 0</code>. Ứng dụng đọc số dòng bị ảnh hưởng và
          trả "hết hàng". Không cần câu SELECT nào để biết.
        </p>
      ),
      code: pess ? 'buy:@lCheck' : 'buy:@soldout',
      log: log.app(pess ? 'R31: stock=0 → ROLLBACK, hết hàng' : 'R31: UPDATE 0 → hết hàng'),
    },
    (s) => {
      apply(s, snap(31));
      s.hl = [];
    },
  );
  r.step(
    {
      title: `t ≈ ${fmtMs(ms(N))} ms: cả 50 request xong`,
      note: (
        <p>
          <b>30 thành công, 20 hết hàng, 0 lỗi</b>, tồn kho 0. Đúng tuyệt đối. Request chậm nhất chờ khoảng {fmtMs(ms(N - 1))} ms, gần như toàn
          bộ là thời gian xếp hàng sau 49 người khác.
        </p>
      ),
      log: log.ok(`30 đơn · 20 hết hàng · 0 lỗi · ${fmtMs(ms(N))} ms`),
    },
    (s) => {
      apply(s, snap(N));
      s.verdict = { text: 'Đúng: 30 đơn, 20 hết hàng', tone: 'ok' };
    },
  );
  r.step({
    title: 'Độ trễ: người đến sau chờ lâu hơn',
    note: (
      <p>
        Request thứ k chờ khoảng k × {pess ? '2' : '0,5'} ms. Trung vị chỉ cỡ {fmtMs(ms(25))} ms, nhưng p99 là {fmtMs(ms(N - 1))} ms. Đây là
        chi phí xếp hàng bình thường. Nó chỉ thành vấn đề khi số người tranh một hàng hoặc thời gian giữ khoá tăng lên: thời gian chờ tăng
        theo tích của hai thứ đó.
      </p>
    ),
  });

  if (pess) {
    r.step({
      title: 'Thông lượng bị chặn bởi thời gian giữ khoá',
      note: (
        <p>
          Mọi đơn cho sản phẩm 42 đi qua một cửa: tối đa 1 / 2 ms = <b>500 đơn/giây</b> cho một sản phẩm, dù server có bao nhiêu CPU. Muốn
          nhanh hơn chỉ có cách giữ khoá ngắn hơn: bớt round trip trong transaction, hoặc chuyển sang một câu UPDATE nguyên tử.
        </p>
      ),
    });
    r.step({
      title: 'Đừng gọi dịch vụ ngoài khi đang giữ khoá',
      note: (
        <>
          <p>
            Nếu transaction gọi cổng thanh toán (300 ms) trước khi COMMIT, mỗi đơn giữ khoá 300 ms: 50 đơn mất <b>15 giây</b>, request cuối bị
            timeout, pool cạn, các API khác cũng treo theo.
          </p>
          <p className="muted">Trừ kho trong transaction ngắn, gọi thanh toán sau (hoặc giữ hàng có thời hạn), xem <a href="#/lesson/ticket-booking">Đặt vé</a>.</p>
        </>
      ),
      code: 'sql:14',
    });
    r.step({
      title: 'Khoá nhiều hàng: sắp xếp thứ tự',
      note: (
        <p>
          Giỏ hàng có nhiều sản phẩm thì khoá theo một thứ tự cố định (<code>ORDER BY id … FOR UPDATE</code>). Request A khoá 42 rồi chờ 57, request
          B khoá 57 rồi chờ 42 là deadlock; PostgreSQL phát hiện sau <code>deadlock_timeout</code> (1 s) và huỷ một bên. Xem{' '}
          <a href="#/lesson/db-deadlock">Deadlock</a>.
        </p>
      ),
    });
    r.step({
      title: 'NOWAIT và SKIP LOCKED',
      note: (
        <p>
          <code>FOR UPDATE NOWAIT</code> báo lỗi ngay thay vì chờ, hợp với nút "đang có người xử lý". <code>SKIP LOCKED</code> bỏ qua hàng đang bị
          khoá: hợp cho hàng đợi việc (mỗi worker lấy một job khác nhau), không dùng cho trừ kho một sản phẩm. Xem{' '}
          <a href="#/lesson/job-queue-db">Hàng đợi bằng database</a>.
        </p>
      ),
    });
  } else {
    r.step({
      title: 'Vì sao nhanh nhất',
      note: (
        <p>
          Một round trip, khoá giữ ~0,5 ms thay vì ~2 ms của transaction nhiều bước. Cùng một "cửa" hàng 42 nhưng mỗi người đi qua nhanh gấp 4
          lần: khoảng <b>2.000 đơn/giây</b> cho một sản phẩm. Không có lần ghi thừa, không có thử lại.
        </p>
      ),
    });
    r.step({
      title: 'RETURNING để biết còn bao nhiêu',
      note: (
        <p>
          <code>… RETURNING stock</code> trả về tồn kho sau khi trừ, trong cùng câu lệnh. Muốn tạo đơn trong cùng transaction thì UPDATE kho trước,
          INSERT đơn sau và commit ngay: khoá hàng giữ tới COMMIT, nên đừng chen việc chậm vào giữa.
        </p>
      ),
      code: 'sql:25-27',
    });
    r.step({
      title: 'Hàng "nóng" vẫn là giới hạn',
      note: (
        <p>
          Mọi lần ghi vào một hàng vẫn phải tuần tự. Vài nghìn đơn/giây cho <b>một</b> sản phẩm là trần thực tế. Vượt mức đó thì chia kho thành
          nhiều hàng con (10 hàng × 3 cái), hoặc trừ trong Redis bằng <code>DECR</code> rồi ghi DB sau. Xem{' '}
          <a href="#/lesson/flash-sale">Flash sale</a>.
        </p>
      ),
    });
    r.step({
      title: 'Khi nào một câu UPDATE không đủ',
      note: (
        <p>
          Quy tắc "mỗi người mua tối đa 2 cái", "voucher chỉ áp cho hạng Vàng" cần đọc bảng khác. Có thể viết bằng một câu SQL phức tạp hơn
          (UPDATE … FROM, CTE), hoặc quay về khoá bi quan trong transaction ngắn. Xem <a href="#/lesson/voucher-redeem">Dùng voucher</a>.
        </p>
      ),
    });
    r.step({
      title: 'CHECK (stock >= 0): lưới an toàn cuối',
      note: (
        <p>
          Nếu một ngày ai đó viết nhầm câu trừ kho không có <code>AND stock &gt; 0</code>, ràng buộc <code>CHECK (stock &gt;= 0)</code> sẽ làm
          câu đó lỗi <code>23514</code> thay vì để tồn kho âm. Điều kiện trong WHERE là logic; ràng buộc trong bảng là bảo hiểm.
        </p>
      ),
      code: 'sql:6',
    });
  }
}

function fiftyOpt(r: Rec, apply: (s: S, sn: Snap) => void) {
  const rounds = simOpt();
  const last = rounds[rounds.length - 1];
  const r1 = rounds[0];
  const r2 = rounds[1];
  const r3 = rounds[2];

  r.step(
    {
      title: 'Đợt 1: R1–R10 cùng đọc stock = 30, version = 1',
      note: (
        <p>
          Mỗi request đọc <code>stock, version</code> (không khoá), thấy 30 và version 1, kiểm tra còn hàng, rồi gửi{' '}
          <code>UPDATE … SET stock = 29, version = version + 1 WHERE id = 42 AND version = 1</code>.
        </p>
      ),
      code: 'buy:@oRead,@oCheck',
      log: log.app('R1..R10: stock=30 version=1'),
    },
    (s) => apply(s, r1.before),
  );
  r.step(
    {
      title: 'Chỉ R1 thắng; R2–R10 nhận UPDATE 0',
      note: (
        <>
          <p>
            UPDATE của R1 đến trước: version 1 → 2, stock 29. Chín câu còn lại chờ khoá, đánh giá lại <code>version = 1</code> trên bản mới, không
            khớp: <code>UPDATE 0</code>. Dữ liệu <b>không bị sai</b>, đó là điểm mạnh của khoá lạc quan.
          </p>
          <p>Nhưng 9 trên 10 câu UPDATE là công cốc.</p>
        </>
      ),
      code: 'buy:@ver,@conflict',
      log: log.warn('R1: UPDATE 1 · R2..R10: UPDATE 0 (×9)'),
    },
    (s) => {
      apply(s, r1.after);
      s.hl = ['stock', 'version'];
    },
  );
  r.step(
    {
      title: 'Đợt 2: 9 request thử lại lần 2, R11 vào',
      note: (
        <p>
          R2–R10 đọc lại (stock 29, version 2) và thử lại; R11 lấy connection R1 vừa trả. Lại 10 người tranh một chỗ: R2 thắng, 9 người thua.
          R3–R10 đã thua <b>2 lần</b>.
        </p>
      ),
      code: 'buy:@retry,@oRead,@ver',
      log: log.warn('R2: UPDATE 1 · 9 request UPDATE 0'),
    },
    (s) => {
      apply(s, r2.after);
      s.hl = ['stock', 'version'];
    },
  );
  r.step(
    {
      title: `Đợt 3: ${r3.gaveUp.length} request thua lần thứ 3 → 409`,
      note: (
        <>
          <p>
            R3 thắng. {rn(r3.gaveUp[0])}–{rn(r3.gaveUp[r3.gaveUp.length - 1])} thua lần thứ ba, hết lượt thử: server trả{' '}
            <b>409 "Đông quá, thử lại sau"</b> dù kho vẫn còn {r3.after.stock} cái.
          </p>
          <p>Cứ ba đợt như vậy chỉ có 3 đơn thành công, còn 7 người bị đuổi về tay trắng.</p>
        </>
      ),
      code: 'buy:@conflict',
      log: log.warn(`${r3.gaveUp.map(rn).join(',')}: 409 sau 3 lần thử`),
    },
    (s) => {
      apply(s, r3.after);
      s.hl = ['stock', 'version'];
    },
  );
  const groups: [number, number][] = [];
  for (let a = 3; a < rounds.length; a += 3) groups.push([a, Math.min(a + 3, rounds.length)]);
  groups.forEach(([a, b], gi) => {
    const sn = rounds[b - 1].after;
    const gave = rounds.slice(a, b).reduce((x, rr) => x + rr.gaveUp.length, 0);
    const won = rounds.slice(a, b).filter((rr) => rr.winner !== null).length;
    r.step(
      {
        title: `Đợt ${a + 1}–${b}: thêm ${won} đơn, ${gave} người bỏ cuộc`,
        note:
          gi === 0 ? (
            <p>
              Mẫu lặp lại: mỗi đợt chỉ 1 người thắng, ai đứng sau quá lâu thì thua đủ 3 lần. Database vẫn bận rộn: mỗi đợt 10 câu SELECT + 10
              câu UPDATE, trong đó 9 câu UPDATE không làm gì.
            </p>
          ) : gi === 1 ? (
            <p>
              Lúc này {sn.stats.ok} đơn thành công, {sn.stats.err} người nhận 409. Số câu UPDATE thừa đã là {sn.stats.wasted}.
            </p>
          ) : (
            <p>Hàng đợi pool cạn dần, không phải vì hết hàng mà vì người ta bỏ cuộc.</p>
          ),
        code: 'buy:@retry,@ver,@conflict',
        log: log.warn(`đợt ${a + 1}-${b}: +${won} đơn, +${gave} lỗi 409`),
      },
      (s) => {
        apply(s, sn);
        s.hl = [];
      },
    );
  });
  r.step(
    {
      title: `Kết thúc: ${last.after.stats.ok} đơn, ${last.after.stats.err} lỗi 409, kho còn ${last.after.stock}`,
      note: (
        <>
          <p>
            Không bán lố (tốt hơn hẳn cách không làm gì), nhưng chỉ <b>{last.after.stats.ok}</b> trong 30 cái được bán; <b>{last.after.stats.err}</b>{' '}
            khách bị từ chối oan trong khi kho còn {last.after.stock} cái.
          </p>
          <p>Với người dùng, đây là "flash sale lỗi". Với đội vận hành, log đầy cảnh báo xung đột.</p>
        </>
      ),
      log: log.warn(`${last.after.stats.ok} đơn · ${last.after.stats.err}×409 · stock=${last.after.stock}`),
    },
    (s) => {
      apply(s, last.after);
      s.verdict = { text: `Không sai dữ liệu nhưng ${last.after.stats.err} người bị từ chối oan`, tone: 'danger' };
    },
  );
  r.step({
    title: `Tốn bao nhiêu: ${last.after.stats.upd} UPDATE, ${last.after.stats.wasted} công cốc`,
    note: (
      <p>
        Với k request tranh nhau, mỗi đợt chỉ 1 thắng: chi phí ~k câu cho mỗi đơn thành công. Ở đây {last.after.stats.upd} câu UPDATE (cộng chừng
        ấy SELECT) cho {last.after.stats.ok} đơn. Khi tranh chấp tăng, phần lớn công sức của database bị đổ đi.
      </p>
    ),
  });
  r.step({
    title: 'Tăng số lần thử thì sao?',
    note: (
      <p>
        Cho thử 50 lần thì cuối cùng ai cũng tới lượt, nhưng số câu thừa tăng vọt (cỡ hàng trăm) và request chậm nhất phải đọc–ghi hàng chục
        lần. Thêm <b>backoff + jitter</b> (chờ ngẫu nhiên vài ms trước khi thử lại) giúp tản bớt va chạm nhưng tăng độ trễ. Đó là chữa triệu
        chứng; với hàng nóng nên đổi chiến lược.
      </p>
    ),
    code: 'buy:@retry',
  });
  r.step({
    title: 'Khoá lạc quan hợp khi xung đột hiếm',
    note: (
      <p>
        "Lạc quan" nghĩa là đặt cược rằng hiếm khi có người sửa trùng. Đúng với form quản trị (2 người, vài lần một tuần): gần như không tốn gì.
        Sai với flash sale (50 người, cùng một hàng, cùng một mili giây): ở đây khoá bi quan hoặc cập nhật nguyên tử thắng.
      </p>
    ),
  });
  r.step({
    title: 'Đo trên production: đếm xung đột',
    note: (
      <p>
        Đặt một counter cho mỗi lần UPDATE trả 0 dòng (vd <code>optimistic_conflict_total</code>) và một counter cho số lần bỏ cuộc. Nếu tỉ lệ
        xung đột trên một endpoint vượt vài phần trăm, đó là dấu hiệu hàng đó "nóng" và nên đổi sang cập nhật nguyên tử hoặc khoá bi quan.
      </p>
    ),
    code: 'buy:@conflict',
  });
  r.step({
    title: 'Mọi đường ghi phải tăng version',
    note: (
      <p>
        Khoá lạc quan chỉ an toàn khi <b>mọi</b> chỗ sửa hàng đều tăng version. Một job import viết <code>UPDATE products SET stock = …</code>{' '}
        trần, hay một câu JPQL <code>@Modifying</code> hàng loạt (không tự tăng <code>@Version</code>), sẽ sửa dữ liệu mà các request khác không
        hề biết.
      </p>
    ),
    code: 'buy:@ver',
  });
}

/* ---------------- Hiển thị ---------------- */

const RS_STYLE: Record<RS, { tone: Tone; label: string; solid: boolean }> = {
  queue: { tone: 'muted', label: 'chờ pool', solid: false },
  run: { tone: 'app', label: 'đang chạy', solid: false },
  lock: { tone: 'kernel', label: 'chờ khoá', solid: false },
  retry: { tone: 'dns', label: 'thử lại', solid: false },
  ok: { tone: 'ok', label: 'thành công', solid: true },
  sold: { tone: 'hw', label: 'hết hàng', solid: true },
  err: { tone: 'danger', label: 'lỗi 409', solid: false },
  over: { tone: 'danger', label: 'bán lố', solid: true },
};

const BUY_SQL: Record<Strat, string> = {
  none: `SELECT stock FROM products WHERE id = 42;      -- 30
UPDATE products SET stock = 29 WHERE id = 42;   -- hằng số`,
  pess: `BEGIN;
SELECT stock FROM products WHERE id = 42 FOR UPDATE;
UPDATE products SET stock = 29 WHERE id = 42;
COMMIT;`,
  opt: `SELECT stock, version FROM products WHERE id = 42;
UPDATE products SET stock = 29, version = version + 1
 WHERE id = 42 AND version = 1;   -- 0 dòng → thử lại`,
  atomic: `UPDATE products SET stock = stock - 1
 WHERE id = 42 AND stock > 0;     -- 0 dòng → hết hàng`,
};

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const strat: Strat = (['none', 'pess', 'opt', 'atomic'] as Strat[]).includes(inputs.strategy as Strat) ? (inputs.strategy as Strat) : 'none';
  const mode: Mode = inputs.contention === 'fifty' ? 'fifty' : 'two';
  return mode === 'two' ? <ViewTwo s={s} strat={strat} /> : <ViewFifty s={s} strat={strat} />;
}

function FormCard({ c, who, opt }: { c: Cl; who: string; opt: boolean }) {
  const f = c.form;
  if (!f) return <div style={{ color: 'var(--muted)', fontSize: 14 }}>(chưa có dữ liệu)</div>;
  const field = (label: string, val: string, dirty: boolean) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '2px 0' }}>
      <span style={{ color: 'var(--muted)', fontSize: 13.5 }}>{label}</span>
      <span
        className="mono"
        style={{
          fontFamily: 'var(--mono)',
          fontSize: 13,
          padding: '1px 8px',
          border: '1.5px solid var(--line-2)',
          borderRadius: 6,
          minWidth: 82,
          textAlign: 'right',
          background: dirty ? 'color-mix(in srgb, var(--c-dns) 22%, transparent)' : 'var(--bg)',
          fontWeight: dirty ? 700 : 400,
        }}
      >
        {val}
      </span>
    </div>
  );
  return (
    <div>
      {field('Giá (đ)', vnd(f.price), f.dirty.includes('price'))}
      {field('Tồn kho', String(f.stock), f.dirty.includes('stock'))}
      {opt && field('version', f.ver === null ? '-' : `"${f.ver}"`, false)}
      {f.send && (
        <div style={{ marginTop: 4, fontSize: 12.5, color: 'var(--muted)', fontFamily: 'var(--mono)', whiteSpace: 'nowrap', overflow: 'hidden' }} title={who}>
          → {f.send}
        </div>
      )}
    </div>
  );
}

function ViewTwo({ s, strat }: { s: S; strat: Strat }) {
  const opt = strat === 'opt';
  const lanes: { c: Cl; y: number; name: string; role: string; tone: Tone; key: string }[] = [
    { c: s.a, y: 48, name: 'An', role: 'phụ trách giá', tone: 'app', key: 'pa' },
    { c: s.b, y: 244, name: 'Bình', role: 'thủ kho', tone: 'net', key: 'pb' },
  ];
  const rowCell = (k: 'price' | 'stock' | 'version', v: ReactNode) =>
    s.hl.includes(k) ? <b style={{ color: 'var(--c-dns)' }}>{v}</b> : v;
  const actual = `${vnd(s.row.price)} · ${s.row.stock}`;
  return (
    <Stage label="Hai nhân viên cùng sửa một sản phẩm">
      <Label x={20} y={30} size={17} weight={700}>
        {STRAT_NAME[strat]} · 2 nhân viên
      </Label>
      <Label x={940} y={30} size={14} weight={600} anchor="end" mono>
        {s.clock}
      </Label>

      {lanes.map(({ c, y, name, role, tone, key }) => (
        <g key={key}>
          <Box x={20} y={y} w={250} h={180} title={`${name} · ${role}`} tone={tone} active={!!c.pkt}>
            <Html x={12} y={30} w={226} h={24}>
              <span style={{ fontSize: 13.5, color: `var(--c-${c.stTone})`, fontWeight: 600 }}>{c.status}</span>
            </Html>
          </Box>
          <Html x={32} y={y + 58} w={226} h={118}>
            <FormCard c={c} who={name} opt={opt} />
          </Html>
          <Wire from={[272, y + 90]} to={[638, y + 90]} tone={tone} dashed arrow="end" />
          <Packet key={key} x={c.pktAt ? 500 : 410} y={y + 90} layers={[{ text: c.pkt ?? '·', tone }]} visible={!!c.pkt} />
          {c.res && <Pill x={455} y={y + 108} text={c.res} tone={c.resTone} anchor="middle" />}
        </g>
      ))}

      <Box x={640} y={48} w={300} h={252} title="PostgreSQL" sub="bảng products" tone="hw" />
      <Html x={652} y={100} w={276} h={96}>
        <MiniTable
          tone="hw"
          head={['', 'price', 'stock', 'version']}
          rows={[
            ['42', rowCell('price', vnd(s.row.price)), rowCell('stock', s.row.stock), rowCell('version', s.row.version)],
            ...(s.pending
              ? [
                  [
                    <i key="p" style={{ color: 'var(--muted)' }}>
                      {s.pending.by}*
                    </i>,
                    <i key="a">{vnd(s.pending.price)}</i>,
                    <i key="b">{s.pending.stock}</i>,
                    <i key="c">{s.pending.version}</i>,
                  ],
                ]
              : []),
          ]}
        />
      </Html>
      <Html x={652} y={200} w={276} h={94}>
        <div style={{ fontSize: 13.5, lineHeight: 1.45 }}>
          {s.pending && <div style={{ color: 'var(--muted)', fontSize: 12.5 }}>* bản chưa commit của {s.pending.by}</div>}
          <div>
            🔒 Khoá hàng 42:{' '}
            <b style={{ color: s.lock.holder ? 'var(--c-kernel)' : 'var(--muted)' }}>{s.lock.holder ?? 'không ai giữ'}</b>
          </div>
          {s.lock.waiters.length > 0 && (
            <div style={{ color: 'var(--c-danger)' }}>⏳ Đang chờ: {s.lock.waiters.join(', ')}</div>
          )}
        </div>
      </Html>

      <Html x={640} y={314} w={300} h={110}>
        <div className={`minitable tone-${s.verdict?.tone ?? 'muted'}`} style={{ padding: '6px 12px', fontSize: 14, lineHeight: 1.5 }}>
          <div>
            Kỳ vọng: <b className="mono" style={{ fontFamily: 'var(--mono)', fontSize: 13 }}>450.000 · 15</b>
          </div>
          <div>
            Hiện tại: <b className="mono" style={{ fontFamily: 'var(--mono)', fontSize: 13 }}>{actual}</b>
          </div>
          <div style={{ fontWeight: 700, color: s.verdict ? `var(--c-${s.verdict.tone})` : 'var(--muted)' }}>
            {s.verdict?.text ?? '…'}
          </div>
        </div>
      </Html>

      <Label x={20} y={452} size={13} weight={600}>
        Dòng thời gian
      </Label>
      <Html x={20} y={460} w={920} h={72}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {s.events.length === 0 && <span style={{ color: 'var(--muted)', fontSize: 13 }}>(chưa có gì)</span>}
          {s.events.map((e, i) => (
            <span
              key={i}
              className={`tone-${e.tone}`}
              style={{
                fontSize: 13,
                padding: '2px 10px',
                borderRadius: 12,
                border: '1.5px solid var(--tone)',
                background: 'var(--tone-bg)',
                whiteSpace: 'nowrap',
              }}
            >
              {i + 1}. {e.text}
            </span>
          ))}
        </div>
      </Html>
    </Stage>
  );
}

function ViewFifty({ s, strat }: { s: S; strat: Strat }) {
  const all = s.compare ? finalAll() : null;
  const cx = (i: number) => 46 + (i % 10) * 42;
  const cy = (i: number) => 102 + Math.floor(i / 10) * 43;
  const legendKeys: RS[] = ['queue', 'run', 'lock', 'retry', 'ok', 'sold', 'err', 'over'];
  const stat = (label: string, v: ReactNode, tone: Tone) => (
    <div className={`tone-${tone}`} style={{ border: '1.5px solid var(--tone)', background: 'var(--tone-bg)', borderRadius: 10, padding: '4px 8px', textAlign: 'center' }}>
      <div style={{ fontSize: 22, fontWeight: 700, fontFamily: 'var(--mono)', lineHeight: 1.2 }}>{v}</div>
      <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>{label}</div>
    </div>
  );
  return (
    <Stage label="50 request cùng trừ kho một sản phẩm">
      <Label x={20} y={30} size={17} weight={700}>
        {STRAT_NAME[strat]} · 50 request
      </Label>
      <Label x={940} y={30} size={14} weight={600} anchor="end" mono>
        t ≈ {String(s.stats.ms).replace('.', ',')} ms
      </Label>

      <Box x={20} y={48} w={432} h={254} title="50 request POST /orders" tone="app" />
      {s.reqs.map((st, i) => {
        const sty = RS_STYLE[st];
        return (
          <g key={i} className={`tone-${sty.tone}`}>
            <circle
              cx={cx(i)}
              cy={cy(i)}
              r={17}
              style={{
                fill: sty.solid ? 'var(--tone)' : 'var(--tone-bg)',
                stroke: 'var(--tone)',
                strokeWidth: st === 'run' || st === 'lock' || st === 'retry' ? 2.4 : 1.4,
                strokeDasharray: st === 'queue' ? '3 3' : undefined,
                transition: 'fill .3s',
              }}
            />
            <text
              x={cx(i)}
              y={cy(i) + 4}
              textAnchor="middle"
              fontSize={11}
              className="mono"
              style={{ fill: sty.solid ? 'var(--bg)' : 'var(--text)', fontWeight: 600 }}
            >
              {i + 1}
            </text>
          </g>
        );
      })}
      <Html x={20} y={310} w={432} h={56}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 12px', fontSize: 12.5 }}>
          {legendKeys.map((k) => (
            <span key={k} className={`tone-${RS_STYLE[k].tone}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' }}>
              <i
                style={{
                  display: 'inline-block',
                  width: 10,
                  height: 10,
                  borderRadius: 5,
                  border: '1.5px solid var(--tone)',
                  background: RS_STYLE[k].solid ? 'var(--tone)' : 'var(--tone-bg)',
                }}
              />
              {RS_STYLE[k].label}
            </span>
          ))}
        </div>
      </Html>

      <Html x={20} y={370} w={432} h={160}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
          {stat('thành công', s.stats.ok, 'ok')}
          {stat('hết hàng', s.stats.sold, 'hw')}
          {stat('lỗi 409', s.stats.err, s.stats.err ? 'danger' : 'muted')}
          {stat('câu UPDATE', s.stats.upd, 'muted')}
          {stat('UPDATE công cốc', s.stats.wasted, s.stats.wasted ? 'dns' : 'muted')}
          {stat('ms (ước lượng)', String(s.stats.ms).replace('.', ','), 'muted')}
        </div>
      </Html>

      <Box x={476} y={48} w={464} h={160} title="PostgreSQL · products" tone="hw" />
      <Html x={488} y={78} w={440} h={64}>
        <MiniTable
          tone="hw"
          head={['id', 'stock', 'version']}
          rows={[
            [
              '42',
              s.hl.includes('stock') ? <b style={{ color: 'var(--c-dns)' }}>{s.row.stock}</b> : s.row.stock,
              s.hl.includes('version') ? <b style={{ color: 'var(--c-dns)' }}>{s.row.version}</b> : s.row.version,
            ],
          ]}
        />
      </Html>
      <Html x={488} y={146} w={440} h={56}>
        <div style={{ fontSize: 13.5, lineHeight: 1.45 }}>
          <div>
            🔒 Khoá hàng 42: <b style={{ color: s.lock.holder ? 'var(--c-kernel)' : 'var(--muted)' }}>{s.lock.holder ?? '-'}</b>
            {s.lock.waiters.length > 0 && (
              <span style={{ color: 'var(--c-danger)' }}>
                {'  '}⏳ {s.lock.waiters.length} chờ ({s.lock.waiters[0]}
                {s.lock.waiters.length > 1 ? `…${s.lock.waiters[s.lock.waiters.length - 1]}` : ''})
              </span>
            )}
          </div>
          <div style={{ color: 'var(--muted)', fontSize: 12.5 }}>Đúng phải là: 30 thành công · 20 hết hàng · kho 0</div>
        </div>
      </Html>

      {all ? (
        <Html x={476} y={222} w={464} h={308}>
          <MiniTable
            title="Cùng 50 request, 4 cách"
            tone="dns"
            head={['Cách', 'OK', 'Hết', '409', 'Kho', 'ms']}
            rows={(['none', 'pess', 'opt', 'atomic'] as Strat[]).map((k) => {
              const v = all[k];
              const name = { none: 'Không gì cả', pess: 'Bi quan', opt: 'Lạc quan', atomic: 'Nguyên tử' }[k];
              const good = k === 'pess' || k === 'atomic';
              return [
                <b key="n" style={{ color: good ? 'var(--c-ok)' : 'var(--c-danger)' }}>
                  {name}
                </b>,
                v.ok,
                v.sold,
                v.err,
                v.stock,
                String(v.ms).replace('.', ','),
              ];
            })}
            highlight={[(['none', 'pess', 'opt', 'atomic'] as Strat[]).indexOf(strat)]}
          />
        </Html>
      ) : (
        <Html x={476} y={222} w={464} h={308}>
          <div className={`minitable tone-${s.verdict?.tone ?? 'muted'}`} style={{ padding: '8px 12px', fontSize: 14, lineHeight: 1.5 }}>
            <div style={{ fontSize: 15, marginBottom: 4 }}>Đối soát</div>
            <div>
              Đơn đã tạo: <b className="mono" style={{ fontFamily: 'var(--mono)' }}>{s.stats.ok}</b> · Tồn kho:{' '}
              <b className="mono" style={{ fontFamily: 'var(--mono)' }}>{s.row.stock}</b>
            </div>
            <div>
              Đơn + tồn = <b className="mono" style={{ fontFamily: 'var(--mono)' }}>{s.stats.ok + s.row.stock}</b>{' '}
              <span style={{ color: s.stats.ok + s.row.stock === STOCK50 ? 'var(--c-ok)' : 'var(--c-danger)' }}>
                {s.stats.ok + s.row.stock === STOCK50 ? '(= 30 ✓)' : '(≠ 30 ✗)'}
              </span>
            </div>
            <div style={{ fontWeight: 700, marginTop: 4, color: s.verdict ? `var(--c-${s.verdict.tone})` : 'var(--muted)' }}>
              {s.verdict?.text ?? '…'}
            </div>
          </div>
          <div className="minitable tone-app" style={{ padding: '6px 12px', marginTop: 10 }}>
            <div style={{ fontSize: 14, marginBottom: 2 }}>Mỗi request gửi</div>
            <pre style={{ margin: 0, fontFamily: 'var(--mono)', fontSize: 11.5, lineHeight: 1.45, whiteSpace: 'pre-wrap' }}>{BUY_SQL[strat]}</pre>
          </div>
        </Html>
      )}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần?</h2>
      <p>
        Hầu hết thao tác sửa dữ liệu trong backend có dạng <b>đọc – sửa – ghi</b>: đọc bản ghi, tính giá trị mới trong ứng dụng, ghi lại. Khi
        hai luồng làm việc này xen nhau trên cùng một hàng, luồng ghi sau xoá mất kết quả của luồng ghi trước mà không ai được báo. Đó là{' '}
        <b>lost update</b>. Nó xảy ra ở hai quy mô rất khác nhau:
      </p>
      <ul>
        <li>
          <b>Form quản trị</b>: hai người mở cùng bản ghi, sửa vài chục giây, cùng lưu. Lần đọc và lần ghi nằm ở hai request HTTP khác nhau.
        </li>
        <li>
          <b>Thao tác nóng</b>: hàng chục request cùng trừ kho, cộng điểm, tăng bộ đếm trên một hàng trong vài mili giây.
        </li>
      </ul>

      <h2>Bốn cách và cách chúng hoạt động</h2>
      <table>
        <thead>
          <tr>
            <th>Cách</th>
            <th>SQL cốt lõi</th>
            <th>Khi có xung đột</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Không gì cả</td>
            <td>
              <code>UPDATE … SET stock = 29 WHERE id = 42</code>
            </td>
            <td>Ai ghi sau thắng, mất dữ liệu trong im lặng</td>
          </tr>
          <tr>
            <td>Khoá bi quan</td>
            <td>
              <code>BEGIN; SELECT … FOR UPDATE; UPDATE …; COMMIT</code>
            </td>
            <td>Người sau chờ tới khi người trước commit, rồi đọc bản mới nhất</td>
          </tr>
          <tr>
            <td>Khoá lạc quan</td>
            <td>
              <code>UPDATE … SET …, version = version + 1 WHERE id = 42 AND version = 7</code>
            </td>
            <td>0 dòng bị ảnh hưởng → báo 409/412, đọc lại và thử lại</td>
          </tr>
          <tr>
            <td>Cập nhật nguyên tử</td>
            <td>
              <code>UPDATE … SET stock = stock - 1 WHERE id = 42 AND stock &gt; 0</code>
            </td>
            <td>Không có xung đột: database tính trên giá trị mới nhất</td>
          </tr>
        </tbody>
      </table>
      <p>
        Chi tiết quan trọng của PostgreSQL ở READ COMMITTED: khi một UPDATE (hoặc FOR UPDATE) phải chờ hàng đang bị khoá, sau khi người kia
        commit nó <b>đánh giá lại điều kiện WHERE và biểu thức SET trên bản mới nhất</b>. Nhờ vậy <code>AND version = 7</code> và{' '}
        <code>stock = stock - 1</code> đều an toàn mà không cần transaction nhiều bước. Ở REPEATABLE READ, tình huống đó lại báo lỗi{' '}
        <code>40001</code> và ứng dụng phải thử lại cả transaction.
      </p>

      <h2>Chọn cách nào?</h2>
      <table>
        <thead>
          <tr>
            <th>Tình huống</th>
            <th>Nên dùng</th>
            <th>Vì sao</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Form sửa bản ghi, ít người sửa trùng</td>
            <td>Lạc quan (version + ETag/If-Match)</td>
            <td>Không giữ khoá qua giao diện; xung đột hiếm nên gần như miễn phí</td>
          </tr>
          <tr>
            <td>Cộng/trừ số (kho, điểm, lượt dùng)</td>
            <td>Nguyên tử</td>
            <td>Một câu, khoá ngắn nhất, không thử lại</td>
          </tr>
          <tr>
            <td>Logic phức tạp, tranh chấp cao, chạy trọn trong server</td>
            <td>Bi quan trong transaction ngắn</td>
            <td>Không lãng phí công như thử lại; xếp hàng có thứ tự</td>
          </tr>
          <tr>
            <td>Hai người cùng đặt một cột thành hai giá trị khác nhau</td>
            <td>Lạc quan (có thể kèm PATCH)</td>
            <td>Cần phát hiện để người dùng quyết định; máy không biết ý định nào đúng</td>
          </tr>
        </tbody>
      </table>
      <p>
        Với 50 request cùng tranh một hàng (Inputs: 50 request): không gì cả → bán lố 20 cái; lạc quan với 3 lần thử → chỉ bán được 15, 35
        người nhận 409; bi quan → đúng, ~80 ms; nguyên tử → đúng, ~19 ms.
      </p>

      <h2>Lỗi hay gặp & hiểu nhầm</h2>
      <ul>
        <li>
          <b>"Đặt SERIALIZABLE là hết lost update."</b> Chỉ đúng khi đọc và ghi nằm trong cùng một transaction. Form web đọc ở GET, ghi ở PUT:
          hai transaction, mức cô lập không thấy nhau.
        </li>
        <li>
          <b>Khoá lúc lưu cho form.</b> <code>FOR UPDATE</code> trong handler PUT chỉ xếp hàng 2 ms rồi vẫn ghi đè bằng dữ liệu form cũ.
        </li>
        <li>
          <b>Giữ transaction mở qua giao diện.</b> Giữ khoá và connection suốt lúc người dùng suy nghĩ: người khác treo, pool cạn,{' '}
          <code>idle in transaction</code>.
        </li>
        <li>
          <b>Lấy version lúc lưu thay vì từ client.</b> Handler tải entity mới rồi lưu: version luôn khớp, <code>@Version</code> thành vô dụng.
        </li>
        <li>
          <b>Một đường ghi quên tăng version.</b> Job import, câu UPDATE viết tay, JPQL bulk update đều bỏ qua <code>@Version</code>.
        </li>
        <li>
          <b>Tự động gửi lại form khi gặp 412.</b> Thành "ai ghi sau thắng" có thêm bước.
        </li>
        <li>
          <b>Dùng khoá lạc quan cho hàng nóng.</b> Mỗi đợt một người thắng, còn lại thử lại; tốn công và trả lỗi oan.
        </li>
        <li>
          <b>Gửi số tuyệt đối cho thao tác cộng dồn.</b> <code>SET stock = 15</code> thay vì <code>stock = stock + 5</code> mở lại lỗi.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <ul>
        <li>
          JPA/Hibernate: <code>@Version</code> → <code>OptimisticLockException</code> (Spring: <code>ObjectOptimisticLockingFailureException</code>
          ); <code>@Lock(PESSIMISTIC_WRITE)</code> → <code>FOR UPDATE</code>; HQL <code>update versioned …</code> để câu bulk tăng version.
        </li>
        <li>
          EF Core: <code>[ConcurrencyCheck]</code> hoặc <code>IsConcurrencyToken()</code> → <code>DbUpdateConcurrencyException</code>; với
          PostgreSQL có thể dùng cột hệ thống <code>xmin</code> làm token.
        </li>
        <li>
          HTTP: <code>ETag</code> + <code>If-Match</code> → <b>412</b>; thiếu If-Match mà bắt buộc → <b>428</b>. Xem{' '}
          <a href="#/lesson/rest-api-design">Thiết kế REST API</a>, <a href="#/lesson/http-caching">HTTP caching</a>.
        </li>
        <li>
          Cùng ý tưởng compare-and-set ở tầng khác: Redis <code>WATCH</code>/<code>MULTI</code>, DynamoDB condition expression, etcd revision,
          lệnh CAS của CPU (<a href="#/lesson/cas-lockfree">CAS & lock-free</a>).
        </li>
        <li>
          Bài liên quan: <a href="#/lesson/isolation-levels">Mức cô lập</a>, <a href="#/lesson/db-deadlock">Deadlock</a>,{' '}
          <a href="#/lesson/ticket-booking">Đặt vé</a>, <a href="#/lesson/voucher-redeem">Dùng voucher</a>,{' '}
          <a href="#/lesson/flash-sale">Flash sale</a>.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`-- Mở 2 cửa sổ psql. Cửa sổ 1:
BEGIN; SELECT * FROM products WHERE id = 42 FOR UPDATE;
-- Cửa sổ 2 (sẽ treo):
UPDATE products SET stock = stock - 1 WHERE id = 42;
-- Cửa sổ 3: ai chặn ai
SELECT pid, wait_event_type, wait_event, pg_blocking_pids(pid), left(query, 50)
  FROM pg_stat_activity WHERE wait_event_type = 'Lock';
-- Khoá lạc quan: chạy câu này ở 2 cửa sổ, cửa sổ sau nhận UPDATE 0
UPDATE products SET price = 1, version = version + 1 WHERE id = 42 AND version = 7;

# Bắn 50 request cùng lúc rồi đối soát: số đơn + tồn kho phải = kho ban đầu
hey -n 50 -c 50 -m POST http://localhost:8080/products/42/buy`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'optimistic-locking',
  section: 'db',
  order: 523,
  level: 'Junior',
  title: 'Khoá lạc quan vs khoá bi quan',
  short: 'Optimistic locking',
  summary:
    'Hai người cùng sửa một đơn hàng: SELECT … FOR UPDATE bắt người đến sau chờ, còn cột version cho cả hai cùng đọc và chỉ một người ghi thành công. Lost update và khi nào chọn cách nào.',
  code: [
    { name: 'form', lang: 'go', source: '', variants: FORM, caption: 'Màn hình sửa sản phẩm: GET mở form, 4 cách viết phần lưu' },
    { name: 'buy', lang: 'go', source: '', variants: BUY, caption: 'Trừ kho khi đặt hàng: 4 cách' },
    { name: 'sql', lang: 'sql', source: SQL, caption: 'Bảng products và câu SQL mỗi cách sinh ra' },
  ],
  inputs: [
    {
      key: 'strategy',
      label: 'Chiến lược',
      type: 'select',
      options: [
        { value: 'none', label: 'Không gì cả: đọc rồi ghi đè' },
        { value: 'pess', label: 'Khoá bi quan: SELECT … FOR UPDATE' },
        { value: 'opt', label: 'Khoá lạc quan: cột version' },
        { value: 'atomic', label: 'Cập nhật nguyên tử: stock = stock − 1' },
      ],
    },
    {
      key: 'contention',
      label: 'Mức tranh chấp',
      type: 'select',
      options: [
        { value: 'two', label: '2 nhân viên sửa cùng sản phẩm' },
        { value: 'fifty', label: '50 request cùng trừ kho (flash sale)' },
      ],
    },
  ],
  defaults: { strategy: 'none', contention: 'two' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'An / request đang chạy' },
    { tone: 'net', label: 'Bình' },
    { tone: 'kernel', label: 'Khoá / đang chờ khoá' },
    { tone: 'dns', label: 'Giá trị vừa đổi / thử lại' },
    { tone: 'hw', label: 'Database' },
    { tone: 'danger', label: 'Mất dữ liệu / lỗi' },
  ],
};

export default lesson;
