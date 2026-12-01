import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Store = 'sql' | 'redis' | 'mongo' | 'cassandra';
type Access = 'order' | 'user_orders' | 'category';
type St = 'idle' | 'ok' | 'warn' | 'bad';

interface S {
  /** Các dòng đang được nhấn trong danh sách truy vấn. */
  qs: number[];
  score: St[];
  cmd: string[];
  stats: string;
  result: string[];
  resultTone: Tone;
  hl: string[];
  bad: string[];
  /** Cờ: 'idx' (đã thêm cấu trúc cho câu hỏi mới), 'o104' (đã ghi đơn mới), 'rename' (đã đổi tên p1). */
  extra: string[];
  /** MongoDB: document đang mở ra xem. */
  doc: string | null;
  msg: string;
  msgTone: Tone;
}

interface Product {
  id: string;
  name: string;
  cat: string;
  price: number;
}
interface Order {
  id: string;
  user: string;
  at: string;
  total: number;
  items: [string, number][];
}

const PRODUCTS: Product[] = [
  { id: 'p1', name: 'Áo thun', cat: 'ao', price: 150 },
  { id: 'p2', name: 'Quần jean', cat: 'quan', price: 400 },
  { id: 'p3', name: 'Áo khoác', cat: 'ao', price: 600 },
  { id: 'p4', name: 'Áo sơ mi', cat: 'ao', price: 250 },
];
const P = (id: string) => PRODUCTS.find((p) => p.id === id)!;
const ORDERS: Order[] = [
  { id: 'o101', user: 'u1', at: '11-02', total: 700, items: [['p1', 2], ['p2', 1]] },
  { id: 'o102', user: 'u2', at: '11-05', total: 600, items: [['p3', 1]] },
  { id: 'o103', user: 'u1', at: '11-20', total: 400, items: [['p1', 1], ['p4', 1]] },
];
const NEW_ORDER: Order = { id: 'o104', user: 'u1', at: '11-28', total: 450, items: [['p1', 3]] };
const USERS = [
  { id: 'u1', name: 'An' },
  { id: 'u2', name: 'Bình' },
];
/** Node sở hữu partition (băm giả lập, RF = 1 cho gọn). */
const NODE: Record<string, string> = { u1: 'A', u2: 'C', ao: 'B', quan: 'A', o101: 'C', o102: 'B', o103: 'A', o104: 'B', p1: 'C' };

const Q_LABEL = ['Chi tiết đơn o101', 'Đơn của An, mới nhất trước', 'Áo, giá tăng dần', 'Đơn nào có mua p1?', 'Ghi: tạo đơn o104'];
const ACC_I: Record<Access, number> = { order: 0, user_orders: 1, category: 2 };
const ACC_NAME: Record<Access, string> = {
  order: 'chi tiết đơn o101',
  user_orders: 'đơn của An, mới nhất trước',
  category: 'áo theo giá tăng dần',
};
const STORE_NAME: Record<Store, string> = {
  sql: 'PostgreSQL (quan hệ)',
  redis: 'Redis (key-value)',
  mongo: 'MongoDB (document)',
  cassandra: 'Cassandra (wide-column)',
};
const STORE_SUB: Record<Store, string> = {
  sql: 'chuẩn hoá · ghép bằng JOIN lúc đọc',
  redis: 'chỉ tra theo khoá · giá trị là hộp đen',
  mongo: 'document JSON · nhúng hoặc tham chiếu',
  cassandra: 'partition key → node · clustering → thứ tự',
};

const RESULT: Record<Access, string[]> = {
  order: ['o101 · u1 · 11-02 · tổng 700', 'p1 Áo thun   ×2 · 150', 'p2 Quần jean ×1 · 400'],
  user_orders: ['o103 · 11-20 · 400', 'o101 · 11-02 · 700'],
  category: ['p1 Áo thun  · 150', 'p4 Áo sơ mi · 250', 'p3 Áo khoác · 600'],
};

/* ---------------- Code ---------------- */

const SQL = `-- PostgreSQL: chuẩn hoá, mỗi sự thật lưu đúng một chỗ
CREATE TABLE users    (id text PRIMARY KEY, name text);
CREATE TABLE products (id text PRIMARY KEY, name text,
                       category text, price int);
CREATE TABLE orders   (id text PRIMARY KEY, user_id text REFERENCES users,
                       created_at timestamptz, total int);
CREATE TABLE order_items (
  order_id   text REFERENCES orders,
  product_id text REFERENCES products,
  qty int, price int,                 -- giá lúc mua (cố ý chép lại)
  PRIMARY KEY (order_id, product_id));

-- Index cho các truy vấn đã biết
CREATE INDEX ON orders (user_id, created_at DESC);
CREATE INDEX ON products (category, price);

-- (1) Chi tiết đơn: ghép 3 bảng lúc ĐỌC
SELECT o.id, o.created_at, p.name, i.qty, i.price
FROM orders o
JOIN order_items i ON i.order_id = o.id
JOIN products p    ON p.id = i.product_id
WHERE o.id = 'o101';

-- (2) Đơn của một user, mới nhất trước
SELECT * FROM orders WHERE user_id = 'u1'
ORDER BY created_at DESC LIMIT 10;

-- (3) Sản phẩm trong danh mục, giá tăng dần
SELECT * FROM products WHERE category = 'ao' ORDER BY price;

-- Câu hỏi chưa lường trước: đơn nào có p1?
SELECT order_id FROM order_items WHERE product_id = 'p1';
CREATE INDEX CONCURRENTLY ON order_items (product_id);

-- Ghi: tạo đơn mới trong MỘT transaction
BEGIN;
INSERT INTO orders VALUES ('o104', 'u1', now(), 450);
INSERT INTO order_items VALUES ('o104', 'p1', 3, 150);
COMMIT;

-- Đổi tên sản phẩm: sửa đúng một hàng
UPDATE products SET name = 'Áo thun basic' WHERE id = 'p1';
`;

const KV: CodeFile['variants'] = {
  go: {
    file: 'store.go',
    source: `// ===== Redis (go-redis): key-value. Khoá = thứ bạn sẽ GET ===== «redis»
rdb.Set(ctx, "order:o101", orderJSON, 0) // {user, at, total, items: [p1 x2 "Áo thun" 150, p2 x1 ...]} «r-model»
rdb.HSet(ctx, "product:p1", "name", "Áo thun", "cat", "ao", "price", 150) «r-model»
// "Index" phụ: tự dựng bằng sorted set (ZSET) «r-index»
rdb.ZAdd(ctx, "user:u1:orders", redis.Z{Score: 1793577600, Member: "o101"}) // score = thời điểm «r-index»
rdb.ZAdd(ctx, "cat:ao:by_price", redis.Z{Score: 150, Member: "p1"})        // score = giá «r-index»
// (1) Chi tiết đơn: một lệnh, O(1)
rdb.Get(ctx, "order:o101") «r-get»
// (2) Đơn của user: lấy id từ ZSET, rồi MGET các đơn
ids, _ := rdb.ZRevRange(ctx, "user:u1:orders", 0, 9).Result() «r-zrev»
rdb.MGet(ctx, withPrefix("order:", ids)...) «r-mget»
// (3) Danh mục theo giá: ZSET rồi pipeline HGETALL
pids, _ := rdb.ZRange(ctx, "cat:ao:by_price", 0, -1).Result() «r-zrange»
rdb.Pipelined(ctx, func(p redis.Pipeliner) error { for _, id := range pids { p.HGetAll(ctx, "product:"+id) }; return nil }) «r-pipe»
// Chưa lường trước: không khoá nào trả lời "đơn nào có p1" «r-scan»
//   SCAN 0 MATCH order:* ... rồi parse từng JSON: O(N) «r-scan»
rdb.SAdd(ctx, "product:p1:orders", "o101", "o103") // index tự dựng thêm «r-sadd»
// Ghi đơn mới: nhiều khoá → MULTI/EXEC (hoặc Lua) chạy liền một khối
rdb.TxPipelined(ctx, func(p redis.Pipeliner) error { «r-multi»
	p.Set(ctx, "order:o104", o104JSON, 0) «r-multi»
	p.ZAdd(ctx, "user:u1:orders", redis.Z{Score: ts, Member: "o104"}) «r-multi»
	p.SAdd(ctx, "product:p1:orders", "o104"); return nil «r-multi»
}) «r-multi»
rdb.HSet(ctx, "product:p1", "name", "Áo thun basic") // đổi tên «r-rename»

// ===== MongoDB (mongo-go-driver): document. Nhúng thứ luôn đọc cùng nhau ===== «mongo»
orders.InsertOne(ctx, bson.M{"_id": "o101", "userId": "u1", "createdAt": at, "total": 700, «m-order»
	"items": bson.A{bson.M{"productId": "p1", "name": "Áo thun", "qty": 2, "price": 150}, «m-order»
		bson.M{"productId": "p2", "name": "Quần jean", "qty": 1, "price": 400}}}) «m-order»
products.InsertOne(ctx, bson.M{"_id": "p1", "name": "Áo thun", "category": "ao", «m-product»
	"price": 150, "attrs": bson.M{"size": bson.A{"S", "M", "L"}}}) «m-product»
// KHÔNG: users.UpdateOne(ctx, {_id: "u1"}, {$push: {orders: o}}) «m-unbounded»
orders.Indexes().CreateOne(ctx, mongo.IndexModel{Keys: bson.D{{"userId", 1}, {"createdAt", -1}}}) «m-index»
products.Indexes().CreateOne(ctx, mongo.IndexModel{Keys: bson.D{{"category", 1}, {"price", 1}}}) «m-index»
// (1) Chi tiết đơn: một document
orders.FindOne(ctx, bson.M{"_id": "o101"}) «m-findone»
// (2) Đơn của user, mới nhất trước
orders.Find(ctx, bson.M{"userId": "u1"}, options.Find().SetSort(bson.D{{"createdAt", -1}}).SetLimit(10)) «m-byuser»
// (3) Danh mục theo giá
products.Find(ctx, bson.M{"category": "ao"}, options.Find().SetSort(bson.D{{"price", 1}})) «m-bycat»
// Chưa lường trước: tìm trong mảng nhúng
orders.Find(ctx, bson.M{"items.productId": "p1"}) // COLLSCAN nếu chưa index «m-items»
orders.Indexes().CreateOne(ctx, mongo.IndexModel{Keys: bson.D{{"items.productId", 1}}}) // multikey index «m-items-idx»
// Ghi đơn mới: một document = một thao tác nguyên tử
orders.InsertOne(ctx, bson.M{"_id": "o104", "userId": "u1", "items": itemsP1x3}) «m-insert»
// Đổi tên: sửa products; tên trong đơn cũ là ảnh chụp lúc mua
products.UpdateOne(ctx, bson.M{"_id": "p1"}, bson.M{"$set": bson.M{"name": "Áo thun basic"}}) «m-rename»
`,
  },
  node: {
    file: 'store.ts',
    source: `// ===== Redis (ioredis): key-value. Khoá = thứ bạn sẽ GET ===== «redis»
await redis.set("order:o101", JSON.stringify({ «r-model»
  user: "u1", at: "2026-11-02", total: 700, «r-model»
  items: [{ p: "p1", name: "Áo thun", qty: 2, price: 150 }, «r-model»
          { p: "p2", name: "Quần jean", qty: 1, price: 400 }] })); «r-model»
await redis.hset("product:p1", { name: "Áo thun", cat: "ao", price: 150 }); «r-model»
// "Index" phụ: tự dựng bằng sorted set (ZSET) «r-index»
await redis.zadd("user:u1:orders", 1793577600, "o101");  // score = thời điểm «r-index»
await redis.zadd("cat:ao:by_price", 150, "p1");          // score = giá «r-index»
// (1) Chi tiết đơn: một lệnh, O(1)
await redis.get("order:o101"); «r-get»
// (2) Đơn của user: lấy id từ ZSET, rồi lấy từng đơn
const ids = await redis.zrevrange("user:u1:orders", 0, 9); «r-zrev»
await redis.mget(ids.map((id) => "order:" + id)); «r-mget»
// (3) Danh mục theo giá: ZSET rồi pipeline HGETALL
const pids = await redis.zrange("cat:ao:by_price", 0, -1); «r-zrange»
await redis.pipeline(pids.map((id) => ["hgetall", "product:" + id])).exec(); «r-pipe»
// Chưa lường trước: không khoá nào trả lời "đơn nào có p1" «r-scan»
//   SCAN 0 MATCH order:* ... rồi parse từng JSON: O(N) «r-scan»
await redis.sadd("product:p1:orders", "o101", "o103");   // index tự dựng thêm «r-sadd»
// Ghi đơn mới: nhiều khoá → MULTI/EXEC (hoặc Lua) chạy liền một khối
await redis.multi() «r-multi»
  .set("order:o104", orderJson) «r-multi»
  .zadd("user:u1:orders", ts, "o104") «r-multi»
  .sadd("product:p1:orders", "o104") «r-multi»
  .exec(); «r-multi»
await redis.hset("product:p1", "name", "Áo thun basic");  // đổi tên «r-rename»

// ===== MongoDB (driver mongodb): document. Nhúng thứ luôn đọc cùng nhau ===== «mongo»
await orders.insertOne({ _id: "o101", userId: "u1", «m-order»
  createdAt: new Date("2026-11-02"), total: 700, «m-order»
  items: [ { productId: "p1", name: "Áo thun", qty: 2, price: 150 }, «m-order»
           { productId: "p2", name: "Quần jean", qty: 1, price: 400 } ] }); «m-order»
await products.insertOne({ _id: "p1", name: "Áo thun", category: "ao", «m-product»
  price: 150, attrs: { size: ["S", "M", "L"] } }); «m-product»
// KHÔNG: users.updateOne({ _id: "u1" }, { $push: { orders: o } }) «m-unbounded»
await orders.createIndex({ userId: 1, createdAt: -1 }); «m-index»
await products.createIndex({ category: 1, price: 1 }); «m-index»
// (1) Chi tiết đơn: một document
await orders.findOne({ _id: "o101" }); «m-findone»
// (2) Đơn của user, mới nhất trước
await orders.find({ userId: "u1" }).sort({ createdAt: -1 }).limit(10).toArray(); «m-byuser»
// (3) Danh mục theo giá
await products.find({ category: "ao" }).sort({ price: 1 }).toArray(); «m-bycat»
// Chưa lường trước: tìm trong mảng nhúng
await orders.find({ "items.productId": "p1" }).toArray();  // COLLSCAN nếu chưa index «m-items»
await orders.createIndex({ "items.productId": 1 });         // multikey index «m-items-idx»
// Ghi đơn mới: một document = một thao tác nguyên tử
await orders.insertOne({ _id: "o104", userId: "u1", items: [ /* p1 x3 */ ] }); «m-insert»
// Đổi tên: sửa products; tên trong đơn cũ là ảnh chụp lúc mua
await products.updateOne({ _id: "p1" }, { $set: { name: "Áo thun basic" } }); «m-rename»
`,
  },
  java: {
    file: 'OrderStore.java',
    source: `// ===== Redis (Spring Data Redis): key-value. Khoá = thứ bạn sẽ GET ===== «redis»
redis.opsForValue().set("order:o101", json.writeValueAsString(order101)); // kèm items: tên + giá «r-model»
redis.opsForHash().putAll("product:p1", Map.of("name", "Áo thun", "cat", "ao", "price", "150")); «r-model»
// "Index" phụ: tự dựng bằng sorted set (ZSET) «r-index»
redis.opsForZSet().add("user:u1:orders", "o101", 1793577600); // score = thời điểm «r-index»
redis.opsForZSet().add("cat:ao:by_price", "p1", 150);         // score = giá «r-index»
// (1) Chi tiết đơn: một lệnh, O(1)
redis.opsForValue().get("order:o101"); «r-get»
// (2) Đơn của user: lấy id từ ZSET, rồi MGET các đơn
Set<String> ids = redis.opsForZSet().reverseRange("user:u1:orders", 0, 9); «r-zrev»
redis.opsForValue().multiGet(ids.stream().map(id -> "order:" + id).toList()); «r-mget»
// (3) Danh mục theo giá: ZSET rồi pipeline HGETALL
Set<String> pids = redis.opsForZSet().range("cat:ao:by_price", 0, -1); «r-zrange»
redis.executePipelined((RedisCallback<?>) c -> { pids.forEach(id -> c.hashCommands().hGetAll(("product:" + id).getBytes())); return null; }); «r-pipe»
// Chưa lường trước: không khoá nào trả lời "đơn nào có p1" «r-scan»
//   SCAN 0 MATCH order:* ... rồi parse từng JSON: O(N) «r-scan»
redis.opsForSet().add("product:p1:orders", "o101", "o103"); // index tự dựng thêm «r-sadd»
// Ghi đơn mới: nhiều khoá → MULTI/EXEC chạy liền một khối
redis.execute(new SessionCallback<List<Object>>() { public List<Object> execute(RedisOperations ops) { «r-multi»
  ops.multi(); «r-multi»
  ops.opsForValue().set("order:o104", o104Json); ops.opsForZSet().add("user:u1:orders", "o104", ts); «r-multi»
  ops.opsForSet().add("product:p1:orders", "o104"); return ops.exec(); }}); «r-multi»
redis.opsForHash().put("product:p1", "name", "Áo thun basic"); // đổi tên «r-rename»

// ===== MongoDB (MongoTemplate / Java driver): document. Nhúng thứ luôn đọc cùng nhau ===== «mongo»
orders.insertOne(new Document("_id", "o101").append("userId", "u1").append("createdAt", at).append("total", 700) «m-order»
    .append("items", List.of(new Document("productId", "p1").append("name", "Áo thun").append("qty", 2).append("price", 150), «m-order»
                             new Document("productId", "p2").append("name", "Quần jean").append("qty", 1).append("price", 400)))); «m-order»
products.insertOne(new Document("_id", "p1").append("name", "Áo thun").append("category", "ao") «m-product»
    .append("price", 150).append("attrs", new Document("size", List.of("S", "M", "L")))); «m-product»
// KHÔNG: users.updateOne(eq("_id", "u1"), push("orders", o)) «m-unbounded»
orders.createIndex(Indexes.compoundIndex(ascending("userId"), descending("createdAt"))); «m-index»
products.createIndex(ascending("category", "price")); «m-index»
// (1) Chi tiết đơn: một document
orders.find(eq("_id", "o101")).first(); «m-findone»
// (2) Đơn của user, mới nhất trước
orders.find(eq("userId", "u1")).sort(descending("createdAt")).limit(10); «m-byuser»
// (3) Danh mục theo giá
products.find(eq("category", "ao")).sort(ascending("price")); «m-bycat»
// Chưa lường trước: tìm trong mảng nhúng
orders.find(eq("items.productId", "p1"));          // COLLSCAN nếu chưa index «m-items»
orders.createIndex(ascending("items.productId"));  // multikey index «m-items-idx»
// Ghi đơn mới: một document = một thao tác nguyên tử
orders.insertOne(new Document("_id", "o104").append("userId", "u1").append("items", itemsP1x3)); «m-insert»
// Đổi tên: sửa products; tên trong đơn cũ là ảnh chụp lúc mua
products.updateOne(eq("_id", "p1"), set("name", "Áo thun basic")); «m-rename»
`,
  },
  csharp: {
    file: 'OrderStore.cs',
    source: `// ===== Redis (StackExchange.Redis): key-value. Khoá = thứ bạn sẽ GET ===== «redis»
await db.StringSetAsync("order:o101", JsonSerializer.Serialize(order101)); // kèm items: tên + giá «r-model»
await db.HashSetAsync("product:p1", [new("name", "Áo thun"), new("cat", "ao"), new("price", 150)]); «r-model»
// "Index" phụ: tự dựng bằng sorted set (ZSET) «r-index»
await db.SortedSetAddAsync("user:u1:orders", "o101", 1793577600); // score = thời điểm «r-index»
await db.SortedSetAddAsync("cat:ao:by_price", "p1", 150);         // score = giá «r-index»
// (1) Chi tiết đơn: một lệnh, O(1)
await db.StringGetAsync("order:o101"); «r-get»
// (2) Đơn của user: lấy id từ ZSET, rồi MGET các đơn
var ids = await db.SortedSetRangeByRankAsync("user:u1:orders", 0, 9, Order.Descending); «r-zrev»
await db.StringGetAsync(ids.Select(id => (RedisKey)("order:" + id)).ToArray()); «r-mget»
// (3) Danh mục theo giá: ZSET rồi pipeline HGETALL
var pids = await db.SortedSetRangeByRankAsync("cat:ao:by_price", 0, -1); «r-zrange»
var batch = db.CreateBatch(); var tasks = pids.Select(id => batch.HashGetAllAsync("product:" + id)).ToList(); batch.Execute(); «r-pipe»
// Chưa lường trước: không khoá nào trả lời "đơn nào có p1" «r-scan»
//   SCAN 0 MATCH order:* ... rồi parse từng JSON: O(N) «r-scan»
await db.SetAddAsync("product:p1:orders", ["o101", "o103"]); // index tự dựng thêm «r-sadd»
// Ghi đơn mới: nhiều khoá → MULTI/EXEC chạy liền một khối
var tx = db.CreateTransaction(); «r-multi»
_ = tx.StringSetAsync("order:o104", o104Json); «r-multi»
_ = tx.SortedSetAddAsync("user:u1:orders", "o104", ts); «r-multi»
_ = tx.SetAddAsync("product:p1:orders", "o104"); «r-multi»
await tx.ExecuteAsync(); «r-multi»
await db.HashSetAsync("product:p1", "name", "Áo thun basic"); // đổi tên «r-rename»

// ===== MongoDB (MongoDB.Driver): document. Nhúng thứ luôn đọc cùng nhau ===== «mongo»
await orders.InsertOneAsync(new BsonDocument { { "_id", "o101" }, { "userId", "u1" }, { "createdAt", at }, { "total", 700 }, «m-order»
    { "items", new BsonArray { new BsonDocument { { "productId", "p1" }, { "name", "Áo thun" }, { "qty", 2 }, { "price", 150 } }, «m-order»
                               new BsonDocument { { "productId", "p2" }, { "name", "Quần jean" }, { "qty", 1 }, { "price", 400 } } } } }); «m-order»
await products.InsertOneAsync(new BsonDocument { { "_id", "p1" }, { "name", "Áo thun" }, { "category", "ao" }, «m-product»
    { "price", 150 }, { "attrs", new BsonDocument("size", new BsonArray { "S", "M", "L" }) } }); «m-product»
// KHÔNG: users.UpdateOne(u => u.Id == "u1", Update.Push(u => u.Orders, o)) «m-unbounded»
await orders.Indexes.CreateOneAsync(new(Builders<BsonDocument>.IndexKeys.Ascending("userId").Descending("createdAt"))); «m-index»
await products.Indexes.CreateOneAsync(new(Builders<BsonDocument>.IndexKeys.Ascending("category").Ascending("price"))); «m-index»
// (1) Chi tiết đơn: một document
await orders.Find(F.Eq("_id", "o101")).FirstOrDefaultAsync(); «m-findone»
// (2) Đơn của user, mới nhất trước
await orders.Find(F.Eq("userId", "u1")).SortByDescending(o => o["createdAt"]).Limit(10).ToListAsync(); «m-byuser»
// (3) Danh mục theo giá
await products.Find(F.Eq("category", "ao")).SortBy(p => p["price"]).ToListAsync(); «m-bycat»
// Chưa lường trước: tìm trong mảng nhúng
await orders.Find(F.Eq("items.productId", "p1")).ToListAsync(); // COLLSCAN nếu chưa index «m-items»
await orders.Indexes.CreateOneAsync(new(Builders<BsonDocument>.IndexKeys.Ascending("items.productId"))); // multikey «m-items-idx»
// Ghi đơn mới: một document = một thao tác nguyên tử
await orders.InsertOneAsync(new BsonDocument { { "_id", "o104" }, { "userId", "u1" }, { "items", itemsP1x3 } }); «m-insert»
// Đổi tên: sửa products; tên trong đơn cũ là ảnh chụp lúc mua
await products.UpdateOneAsync(F.Eq("_id", "p1"), Builders<BsonDocument>.Update.Set("name", "Áo thun basic")); «m-rename»
`,
  },
  rust: {
    file: 'store.rs',
    source: `// ===== Redis (crate redis, async): key-value. Khoá = thứ bạn sẽ GET ===== «redis»
con.set::<_, _, ()>("order:o101", serde_json::to_string(&order101)?).await?; // kèm items: tên + giá «r-model»
con.hset_multiple::<_, _, _, ()>("product:p1", &[("name", "Áo thun"), ("cat", "ao"), ("price", "150")]).await?; «r-model»
// "Index" phụ: tự dựng bằng sorted set (ZSET) «r-index»
con.zadd::<_, _, _, ()>("user:u1:orders", "o101", 1793577600).await?; // score = thời điểm «r-index»
con.zadd::<_, _, _, ()>("cat:ao:by_price", "p1", 150).await?;         // score = giá «r-index»
// (1) Chi tiết đơn: một lệnh, O(1)
let o: String = con.get("order:o101").await?; «r-get»
// (2) Đơn của user: lấy id từ ZSET, rồi MGET các đơn
let ids: Vec<String> = con.zrevrange("user:u1:orders", 0, 9).await?; «r-zrev»
let os: Vec<String> = con.mget(ids.iter().map(|id| format!("order:{id}")).collect::<Vec<_>>()).await?; «r-mget»
// (3) Danh mục theo giá: ZSET rồi pipeline HGETALL
let pids: Vec<String> = con.zrange("cat:ao:by_price", 0, -1).await?; «r-zrange»
let mut p = redis::pipe(); for id in &pids { p.hgetall(format!("product:{id}")); } p.query_async::<()>(&mut con).await?; «r-pipe»
// Chưa lường trước: không khoá nào trả lời "đơn nào có p1" «r-scan»
//   SCAN 0 MATCH order:* ... rồi parse từng JSON: O(N) «r-scan»
con.sadd::<_, _, ()>("product:p1:orders", &["o101", "o103"]).await?; // index tự dựng thêm «r-sadd»
// Ghi đơn mới: nhiều khoá → MULTI/EXEC chạy liền một khối
redis::pipe().atomic() «r-multi»
    .set("order:o104", &o104_json) «r-multi»
    .zadd("user:u1:orders", "o104", ts) «r-multi»
    .sadd("product:p1:orders", "o104") «r-multi»
    .query_async::<()>(&mut con).await?; «r-multi»
con.hset::<_, _, _, ()>("product:p1", "name", "Áo thun basic").await?; // đổi tên «r-rename»

// ===== MongoDB (crate mongodb): document. Nhúng thứ luôn đọc cùng nhau ===== «mongo»
orders.insert_one(doc! { "_id": "o101", "userId": "u1", "createdAt": at, "total": 700, «m-order»
    "items": [ { "productId": "p1", "name": "Áo thun", "qty": 2, "price": 150 }, «m-order»
               { "productId": "p2", "name": "Quần jean", "qty": 1, "price": 400 } ] }).await?; «m-order»
products.insert_one(doc! { "_id": "p1", "name": "Áo thun", "category": "ao", «m-product»
    "price": 150, "attrs": { "size": ["S", "M", "L"] } }).await?; «m-product»
// KHÔNG: users.update_one(doc! {"_id": "u1"}, doc! {"$push": {"orders": o}}) «m-unbounded»
orders.create_index(IndexModel::builder().keys(doc! { "userId": 1, "createdAt": -1 }).build()).await?; «m-index»
products.create_index(IndexModel::builder().keys(doc! { "category": 1, "price": 1 }).build()).await?; «m-index»
// (1) Chi tiết đơn: một document
orders.find_one(doc! { "_id": "o101" }).await?; «m-findone»
// (2) Đơn của user, mới nhất trước
orders.find(doc! { "userId": "u1" }).sort(doc! { "createdAt": -1 }).limit(10).await?; «m-byuser»
// (3) Danh mục theo giá
products.find(doc! { "category": "ao" }).sort(doc! { "price": 1 }).await?; «m-bycat»
// Chưa lường trước: tìm trong mảng nhúng
orders.find(doc! { "items.productId": "p1" }).await?; // COLLSCAN nếu chưa index «m-items»
orders.create_index(IndexModel::builder().keys(doc! { "items.productId": 1 }).build()).await?; // multikey «m-items-idx»
// Ghi đơn mới: một document = một thao tác nguyên tử
orders.insert_one(doc! { "_id": "o104", "userId": "u1", "items": items_p1_x3 }).await?; «m-insert»
// Đổi tên: sửa products; tên trong đơn cũ là ảnh chụp lúc mua
products.update_one(doc! { "_id": "p1" }, doc! { "$set": { "name": "Áo thun basic" } }).await?; «m-rename»
`,
  },
};

const CQL = `-- Cassandra: liệt kê truy vấn trước, mỗi truy vấn một bảng
CREATE TABLE order_items_by_order (
  order_id text, product_id text,
  user_id text STATIC, created_at timestamp STATIC, total int STATIC,
  name text, qty int, price int,          -- chép tên + giá vào đây
  PRIMARY KEY ((order_id), product_id));

CREATE TABLE orders_by_user (
  user_id text, created_at timestamp, order_id text, total int,
  PRIMARY KEY ((user_id), created_at, order_id)
) WITH CLUSTERING ORDER BY (created_at DESC, order_id ASC);

CREATE TABLE products_by_category (
  category text, price int, product_id text, name text,
  PRIMARY KEY ((category), price, product_id));
-- ((...)) = partition key: băm ra token → chọn node
-- phần còn lại = clustering key: thứ tự hàng trong partition

-- (1) Chi tiết đơn: đúng một partition
SELECT * FROM order_items_by_order WHERE order_id = 'o101';
-- (2) Đơn của user: một partition, đã sắp sẵn
SELECT * FROM orders_by_user WHERE user_id = 'u1' LIMIT 10;
-- (3) Danh mục theo giá: một partition, sắp theo price
SELECT * FROM products_by_category WHERE category = 'ao';

-- Chưa lường trước: lọc theo cột không thuộc partition key
SELECT * FROM order_items_by_order WHERE product_id = 'p1';
--   InvalidRequest: ... might involve data filtering ... ALLOW FILTERING
CREATE TABLE orders_by_product (
  product_id text, created_at timestamp, order_id text,
  PRIMARY KEY ((product_id), created_at, order_id));

-- Ghi đơn mới: ghi vào MỌI bảng có chứa đơn
BEGIN BATCH            -- logged batch: rồi sẽ đủ cả, nhưng không cô lập
  INSERT INTO order_items_by_order (order_id, product_id, user_id,
    created_at, total, name, qty, price)
    VALUES ('o104', 'p1', 'u1', '2026-11-28', 450, 'Áo thun', 3, 150);
  INSERT INTO orders_by_user (user_id, created_at, order_id, total)
    VALUES ('u1', '2026-11-28', 'o104', 450);
  INSERT INTO orders_by_product (product_id, created_at, order_id)
    VALUES ('p1', '2026-11-28', 'o104');
APPLY BATCH;

-- Đổi tên: tự sửa MỌI bản sao (cần đủ primary key)
UPDATE products_by_category SET name = 'Áo thun basic'
  WHERE category = 'ao' AND price = 150 AND product_id = 'p1';
`;

function lineFrom(src: string, needle: string, from = 1): number {
  const lines = src.split('\n');
  for (let i = from - 1; i < lines.length; i++) if (lines[i].includes(needle)) return i + 1;
  return from;
}
const mk = (file: string, src: string) => (a: string, b?: string) => {
  const x = lineFrom(src, a);
  return b ? `${file}:${x}-${lineFrom(src, b, x)}` : `${file}:${x}`;
};
const sqlRef = mk('relational.sql', SQL);
const cqlRef = mk('cassandra.cql', CQL);

const parseStore = (inputs: Record<string, unknown>): Store => {
  const v = String(inputs.store ?? 'cassandra');
  return v === 'sql' || v === 'redis' || v === 'mongo' ? v : 'cassandra';
};
const parseAccess = (inputs: Record<string, unknown>): Access => {
  const v = String(inputs.access ?? 'user_orders');
  return v === 'order' || v === 'category' ? v : 'user_orders';
};

/* ---------------- Mô phỏng ---------------- */

interface StepDef {
  title: string;
  note: ReactNode;
  code?: string;
  log?: ReturnType<typeof log.app>;
  apply?: (s: S) => void;
}

function build(inputs: Record<string, unknown>) {
  const store = parseStore(inputs);
  const acc = parseAccess(inputs);
  const ai = ACC_I[acc];
  const r = recorder<S>({
    qs: [],
    score: ['idle', 'idle', 'idle', 'idle', 'idle'],
    cmd: [],
    stats: '',
    result: [],
    resultTone: 'ok',
    hl: [],
    bad: [],
    extra: [],
    doc: null,
    msg: '',
    msgTone: 'muted',
  });
  const s = r.state;
  const run = (d: StepDef) => {
    r.step({ title: d.title, note: d.note, code: d.code, log: d.log }, d.apply);
  };
  const firstLine = { sql: 'relational.sql:1', redis: 'redis-mongo:@redis', mongo: 'redis-mongo:@mongo', cassandra: 'cassandra.cql:1' }[store];

  /* ---- A. Chung ---- */
  run({
    title: 'Một miền dữ liệu: users, products, orders, order_items',
    note: (
      <>
        <p>
          Một shop quần áo nhỏ: An (u1) có hai đơn, Bình (u2) có một đơn, bốn sản phẩm thuộc hai danh mục <code>ao</code> và{' '}
          <code>quan</code>. Mỗi đơn có vài dòng hàng (sản phẩm, số lượng, giá lúc mua). Giá tính bằng nghìn đồng.
        </p>
        <p>
          Bài này lưu <b>cùng dữ liệu đó</b> bằng <b>{STORE_NAME[store]}</b> và chạy truy vấn <b>{ACC_NAME[acc]}</b>. Đổi "Kho dữ liệu" và
          "Truy vấn" ở tab Thử nghiệm để so sánh bốn cách lưu.
        </p>
        <p className="muted">
          Đơn giản hoá: dữ liệu tí hon, lệnh viết gọn, mỗi partition Cassandra vẽ trên một node (thực tế có 3 bản sao). Mục tiêu là thấy{' '}
          <i>hình dạng</i> dữ liệu và đường đi của truy vấn, không phải đo hiệu năng.
        </p>
      </>
    ),
    code: firstLine,
    log: log.app(`store=${store}, access=${acc}`),
    apply: (st) => {
      st.msg = 'Cùng một dữ liệu, bốn cách lưu. Cách lưu quyết định truy vấn nào rẻ, truy vấn nào gần như không làm được.';
      st.msgTone = 'muted';
    },
  });

  run({
    title: 'Câu hỏi đầu tiên: ứng dụng sẽ hỏi gì?',
    note: (
      <>
        <p>
          Với database quan hệ, ta thiết kế theo <b>dữ liệu</b>: thực thể nào, quan hệ ra sao, chuẩn hoá để mỗi sự thật nằm một chỗ. Câu hỏi
          nào đến sau cũng trả lời được bằng JOIN và index.
        </p>
        <p>
          Với phần lớn NoSQL (Redis, Cassandra, DynamoDB, và MongoDB ở mức độ ít hơn) ta làm ngược lại: thiết kế theo <b>truy vấn</b> (access
          pattern). Dữ liệu thường được <i>ghép sẵn lúc ghi</i> theo truy vấn để giảm trao đổi qua nhiều node. MongoDB vẫn có thể JOIN bằng
          <code>$lookup</code>; chi phí và khả năng hỗ trợ khác Cassandra/Redis. Vì vậy
          bước 1 luôn là liệt kê truy vấn: ba truy vấn chính ở khung trái.
        </p>
        <p className="muted">
          Dòng 4 là câu hỏi sẽ "rơi xuống" sau khi hệ thống chạy được nửa năm. Dòng 5 là thao tác ghi. Cuối bài sẽ chấm điểm cả năm dòng.
        </p>
      </>
    ),
    code: firstLine,
    log: log.app('access patterns: order, user_orders, category'),
    apply: (st) => {
      st.qs = [0, 1, 2];
      st.msg = 'Liệt kê truy vấn trước khi vẽ bảng: SQL hỏi "dữ liệu là gì", NoSQL hỏi "sẽ đọc thế nào".';
      st.msgTone = 'kernel';
    },
  });

  /* ---- B. Bố cục dữ liệu theo từng kho ---- */
  const layout: Record<Store, StepDef[]> = {
    sql: [
      {
        title: 'Bốn bảng chuẩn hoá: tên sản phẩm chỉ nằm ở products',
        note: (
          <>
            <p>
              Mỗi thực thể một bảng, nối nhau bằng khoá ngoại. <code>order_items</code> chỉ giữ <code>product_id</code>; muốn biết tên thì JOIN
              sang <code>products</code>. Đổi tên sản phẩm chỉ cần sửa một hàng, không bao giờ có hai bản sao lệch nhau.
            </p>
            <p className="muted">
              <code>order_items.price</code> là ngoại lệ có chủ ý: giá lúc mua là một sự thật khác với giá hiện tại. Ngay cả trong SQL, chép dữ
              liệu là quyết định nghiệp vụ, không phải lỗi thiết kế.
            </p>
          </>
        ),
        code: sqlRef('PostgreSQL: chuẩn hoá', 'PRIMARY KEY (order_id, product_id)'),
        log: log.os('4 bảng, 3 khoá ngoại'),
        apply: (st) => {
          st.qs = [];
          st.hl = ['tbl'];
          st.msg = 'Thiết kế không phụ thuộc truy vấn: bất kỳ câu hỏi nào cũng ghép lại được lúc đọc.';
          st.msgTone = 'app';
        },
      },
      {
        title: 'Thêm index cho các truy vấn đã biết',
        note: (
          <p>
            Truy vấn ảnh hưởng tới <i>index</i>, không ảnh hưởng tới <i>bảng</i>. Index <code>orders(user_id, created_at DESC)</code> phục vụ
            "đơn của user mới nhất trước", <code>products(category, price)</code> phục vụ "danh mục theo giá". Khoá chính của mọi bảng tự có
            index B-tree (bài <a href="#/lesson/indexing">Index</a>). Thiếu index thì truy vấn vẫn chạy được, chỉ chậm.
          </p>
        ),
        code: sqlRef('Index cho các', 'products (category, price)'),
        log: log.os('CREATE INDEX x2'),
        apply: (st) => {
          st.hl = ['x:pk', 'x:orders', 'x:products'];
          st.msg = 'Index là thứ duy nhất "theo truy vấn" trong mô hình quan hệ, và thêm/bớt lúc nào cũng được.';
        },
      },
    ],
    redis: [
      {
        title: 'Khoá = thứ sẽ GET: order:o101 chứa sẵn mọi dòng hàng',
        note: (
          <>
            <p>
              Redis là một bảng băm khổng lồ trong RAM: đưa khoá, nhận giá trị, O(1). Nó không biết bên trong giá trị có gì, nên không có{' '}
              <code>WHERE</code>, không có JOIN. Vì vậy giá trị của <code>order:o101</code> chứa <b>sẵn</b> tên và giá từng sản phẩm: dữ liệu đã
              được JOIN lúc ghi.
            </p>
            <p className="muted">
              Ở đây đơn lưu dạng chuỗi JSON, sản phẩm dạng HASH. Có thể dùng module RedisJSON / RediSearch để truy vấn bên trong, nhưng bài này
              dùng Redis thuần.
            </p>
          </>
        ),
        code: 'redis-mongo:@r-model',
        log: log.os('SET order:* · HSET product:*'),
        apply: (st) => {
          st.qs = [];
          st.hl = ['k:order:o101', 'k:order:o102', 'k:order:o103', 'k:product:p1', 'k:product:p2', 'k:product:p3', 'k:product:p4'];
          st.msg = 'Thiết kế khoá trước: tên khoá chính là "câu truy vấn" duy nhất Redis hiểu.';
          st.msgTone = 'app';
        },
      },
      {
        title: 'Index phụ phải tự dựng: sorted set theo thời gian và theo giá',
        note: (
          <>
            <p>
              "Đơn của An" không phải là một khoá. Ta tự tạo một <b>sorted set</b> <code>user:u1:orders</code>: thành viên là id đơn, score là
              thời điểm tạo. Tương tự <code>cat:ao:by_price</code> với score là giá. ZSET giữ thành viên đã sắp theo score (skip list), lấy
              một khoảng tốn O(log N + M).
            </p>
            <p>
              Database quan hệ tự cập nhật index mỗi lần INSERT. Ở đây <b>code ứng dụng</b> phải nhớ ZADD mỗi khi tạo đơn; quên một chỗ là
              đơn "biến mất" khỏi danh sách mà không có lỗi nào.
            </p>
          </>
        ),
        code: 'redis-mongo:@r-index',
        log: log.os('ZADD user:*:orders · ZADD cat:*:by_price'),
        apply: (st) => {
          st.hl = ['k:user:u1:orders', 'k:user:u2:orders', 'k:cat:ao:by_price', 'k:cat:quan:by_price'];
          st.msg = 'Index trong Redis = một cấu trúc dữ liệu khác do chính bạn ghi và giữ đồng bộ.';
        },
      },
    ],
    mongo: [
      {
        title: 'orders: nhúng (embed) dòng hàng vào trong đơn',
        note: (
          <>
            <p>
              Một document đơn chứa luôn mảng <code>items</code>, kèm tên và giá lúc mua. Nhúng hợp lý khi ba điều cùng đúng: (1) luôn đọc
              cùng nhau, (2) số lượng <b>có giới hạn</b> (một đơn vài chục dòng), (3) vòng đời thuộc về cha (xoá đơn thì xoá dòng hàng).
            </p>
            <p className="muted">Bên phải là document o101 đúng như MongoDB lưu (BSON), không cần bảng order_items.</p>
          </>
        ),
        code: 'redis-mongo:@m-order',
        log: log.os('orders: items nhúng trong document'),
        apply: (st) => {
          st.qs = [];
          st.hl = ['o:o101', 'o:o102', 'o:o103'];
          st.doc = 'o101';
          st.msg = 'Embed: thứ luôn đọc cùng nhau thì lưu cùng nhau, đọc một lần là đủ.';
          st.msgTone = 'app';
        },
      },
      {
        title: 'products tách riêng, đơn chỉ tham chiếu productId',
        note: (
          <>
            <p>
              Sản phẩm được <b>nhiều</b> đơn dùng chung và thay đổi độc lập (đổi giá, đổi mô tả), nên để ở collection riêng và tham chiếu bằng{' '}
              <code>productId</code> (reference). Mỗi sản phẩm có thể mang thuộc tính riêng (<code>attrs.size</code> cho áo, sau này{' '}
              <code>attrs.storage</code> cho điện thoại) mà không cần ALTER TABLE: đây là điểm mạnh của schema linh hoạt.
            </p>
            <p className="muted">
              Ghép hai collection lúc đọc dùng <code>$lookup</code> trong aggregation. Có, nhưng tốn như một JOIN và không nên là đường đi nóng.
            </p>
          </>
        ),
        code: 'redis-mongo:@m-product',
        log: log.os('products: reference bằng productId'),
        apply: (st) => {
          st.hl = ['p:p1', 'p:p2', 'p:p3', 'p:p4'];
          st.doc = 'p1';
          st.msg = 'Reference: thứ dùng chung, thay đổi độc lập, hoặc tăng không giới hạn thì tách ra.';
        },
      },
      {
        title: 'Đừng nhúng orders vào users: mảng tăng mãi',
        note: (
          <>
            <p>
              Cám dỗ: "user và đơn của user luôn đi cùng nhau, nhúng luôn!". Nhưng số đơn của một user <b>không có giới hạn</b>. Document lớn
              dần: mỗi lần đọc user (đăng nhập, hiện avatar) phải kéo theo hàng nghìn đơn, mỗi lần thêm đơn phải ghi lại document to, và chạm
              trần <b>16 MB</b> mỗi document thì ghi bị từ chối.
            </p>
            <p>
              Quy tắc: quan hệ một-nhiều mà "nhiều" không giới hạn thì để phía con giữ id của cha (<code>orders.userId</code>) và đánh index,
              như bên trái.
            </p>
          </>
        ),
        code: 'redis-mongo:@m-unbounded',
        log: log.warn('anti-pattern: unbounded array trong users'),
        apply: (st) => {
          st.hl = [];
          st.doc = 'u1embed';
          st.msg = 'Mảng không giới hạn trong document: chậm dần, rồi chạm trần 16 MB.';
          st.msgTone = 'danger';
        },
      },
    ],
    cassandra: [
      {
        title: 'Mỗi truy vấn một bảng: dữ liệu bị chép nhiều lần',
        note: (
          <>
            <p>
              Cassandra không có JOIN, và <code>WHERE</code> chỉ được lọc theo khoá. Nên ta đi từ danh sách truy vấn: ba truy vấn, ba bảng.{' '}
              <code>order_items_by_order</code> chứa sẵn tên sản phẩm; <code>orders_by_user</code> và <code>products_by_category</code> lặp lại
              một phần dữ liệu đó theo hình dạng khác. Trùng lặp ở đây là <b>chủ đích</b>: đĩa rẻ, đọc chéo node đắt.
            </p>
            <p className="muted">
              Cột <code>STATIC</code> (user_id, ngày, tổng) lưu một lần cho cả partition, không lặp ở từng dòng hàng.
            </p>
          </>
        ),
        code: cqlRef('Cassandra: liệt kê', 'PRIMARY KEY ((category)'),
        log: log.os('3 bảng cho 3 truy vấn'),
        apply: (st) => {
          st.qs = [];
          st.hl = ['tbl'];
          st.msg = 'Query-first: số bảng = số truy vấn. Dữ liệu được ghép sẵn lúc ghi.';
          st.msgTone = 'app';
        },
      },
      {
        title: 'Partition key chọn node, clustering key chọn thứ tự',
        note: (
          <>
            <p>
              <code>PRIMARY KEY ((user_id), created_at, order_id)</code>: phần trong ngoặc kép là <b>partition key</b>. Cassandra băm nó ra
              token để chọn node (bài <a href="#/lesson/consistent-hashing">Consistent hashing</a>): mọi đơn của u1 nằm cùng một chỗ. Phần còn
              lại là <b>clustering key</b>: các hàng trong partition được lưu <i>đã sắp</i> theo nó (ở đây created_at giảm dần).
            </p>
            <p>
              Một truy vấn tốt trong Cassandra = chỉ đúng một partition + đọc một đoạn liên tiếp. Giống một index tổng hợp, nhưng dữ liệu nằm
              ngay trong index (bên dưới là <a href="#/lesson/lsm-tree">LSM tree</a>).
            </p>
          </>
        ),
        code: cqlRef('((...)) = partition key', 'phần còn lại = clustering'),
        log: log.os('hash(partition key) → token → node'),
        apply: (st) => {
          st.hl = ['P:items:o101', 'P:items:o102', 'P:items:o103', 'P:user:u1', 'P:user:u2', 'P:cat:ao', 'P:cat:quan'];
          st.msg = 'Partition = đơn vị phân tán và đơn vị đọc. Chọn sai partition key là chọn sai cả hệ thống.';
        },
      },
    ],
  };
  layout[store].forEach(run);

  /* ---- C. Chạy truy vấn đã chọn ---- */
  const okResult = (st: S) => {
    st.result = RESULT[acc];
    st.resultTone = 'ok';
    st.score[ai] = 'ok';
  };
  const reset = (st: S) => {
    st.qs = [ai];
    st.doc = null;
    st.result = [];
    st.bad = [];
  };

  const accessSteps: Record<Store, Record<Access, StepDef[]>> = {
    sql: {
      order: [
        {
          title: 'Tìm o101 qua khoá chính của orders',
          note: (
            <p>
              Planner thấy <code>WHERE o.id = 'o101'</code>: dùng index khoá chính, vài trang B-tree là tới hàng. Đây mới là bảng đầu tiên trong
              ba bảng cần ghép.
            </p>
          ),
          code: sqlRef('(1) Chi tiết', "WHERE o.id = 'o101'"),
          log: log.app('Index Scan orders_pkey (id = o101)'),
          apply: (st) => {
            reset(st);
            st.cmd = ['SELECT o.id, p.name, i.qty, i.price', 'FROM orders o', 'JOIN order_items i ON i.order_id=o.id', 'JOIN products p ON p.id=i.product_id', "WHERE o.id='o101'"];
            st.stats = 'round trip: 1 · đang đọc: orders';
            st.hl = ['o:o101'];
            st.msg = 'Bước 1/3 của JOIN: orders → o101.';
            st.msgTone = 'app';
          },
        },
        {
          title: 'JOIN order_items: lấy 2 dòng hàng của o101',
          note: (
            <p>
              Khoá chính <code>(order_id, product_id)</code> bắt đầu bằng order_id, nên mọi dòng của o101 nằm liền nhau trong index: đọc được
              2 hàng. Đây là Nested Loop với index ở vòng trong (bài <a href="#/lesson/join-algorithms">Thuật toán JOIN</a>).
            </p>
          ),
          code: sqlRef('JOIN order_items i'),
          log: log.app('Index Scan order_items_pkey (order_id = o101) → 2 rows'),
          apply: (st) => {
            st.stats = 'round trip: 1 · đang đọc: order_items';
            st.hl = ['o:o101', 'i:o101:p1', 'i:o101:p2'];
            st.msg = 'Bước 2/3: order_items → (o101, p1), (o101, p2).';
          },
        },
        {
          title: 'JOIN products theo khoá chính → có tên, trả kết quả',
          note: (
            <>
              <p>
                Với mỗi dòng hàng, tra <code>products</code> theo id để lấy tên. Tổng cộng 1 round trip, 3 bảng, 5 hàng. Trên một máy, với
                index đúng, việc này chỉ tốn vài phần mười mili giây.
              </p>
              <p>
                JOIN chỉ thành vấn đề khi dữ liệu <b>không còn nằm trên một máy</b>: orders chia shard theo user, products ở shard khác, mỗi
                JOIN thành nhiều lượt gọi mạng (bài <a href="#/lesson/sharding">Sharding</a>). NoSQL tránh điều đó bằng cách ghép sẵn lúc ghi.
              </p>
            </>
          ),
          code: sqlRef('JOIN products p'),
          log: log.ok('3 rows, 1 round trip'),
          apply: (st) => {
            st.stats = 'round trip: 1 · đọc: 3 bảng, 5 hàng';
            st.hl = ['o:o101', 'i:o101:p1', 'i:o101:p2', 'p:p1', 'p:p2'];
            okResult(st);
            st.msg = 'JOIN lúc đọc: dữ liệu lưu một chỗ, ghép lại khi cần. Rẻ trên một máy.';
            st.msgTone = 'ok';
          },
        },
      ],
      user_orders: [
        {
          title: 'Index (user_id, created_at DESC): nhảy tới vùng u1',
          note: (
            <p>
              Index tổng hợp bắt đầu bằng <code>user_id</code>, nên các đơn của u1 nằm liền nhau và <b>đã sắp</b> theo created_at giảm dần.
              Planner chọn Index Scan, không cần bước Sort.
            </p>
          ),
          code: sqlRef('(2) Đơn của', 'ORDER BY created_at DESC LIMIT'),
          log: log.app('Index Scan orders_user_id_created_at_idx'),
          apply: (st) => {
            reset(st);
            st.cmd = ["SELECT * FROM orders WHERE user_id='u1'", 'ORDER BY created_at DESC LIMIT 10'];
            st.stats = 'round trip: 1 · đang đọc: index';
            st.hl = ['x:orders'];
            st.msg = "Seek tới ('u1', +∞) rồi đọc lùi theo thời gian.";
            st.msgTone = 'app';
          },
        },
        {
          title: 'Đọc o103 rồi o101 theo thứ tự index',
          note: (
            <p>
              Mỗi mục index trỏ về một hàng trong heap. Đọc o103 (11-20) trước, rồi o101 (11-02). Hết vùng u1 thì dừng; có 1 triệu đơn của
              người khác cũng không ảnh hưởng.
            </p>
          ),
          code: sqlRef('ORDER BY created_at DESC LIMIT'),
          log: log.app('o103, o101'),
          apply: (st) => {
            st.hl = ['x:orders', 'o:o103', 'o:o101'];
            st.stats = 'round trip: 1 · đọc: 2 mục index, 2 hàng';
            st.msg = 'Đọc theo thứ tự đã sắp, LIMIT dừng sớm.';
          },
        },
        {
          title: 'Kết quả: 2 đơn. Muốn kèm dòng hàng thì JOIN thêm',
          note: (
            <>
              <p>
                Màn hình "lịch sử đơn" thường cần cả dòng hàng. SQL chỉ cần JOIN thêm <code>order_items</code> (hoặc một truy vấn{' '}
                <code>WHERE order_id IN (...)</code>). Đừng lặp từng đơn rồi query từng cái: đó là <a href="#/lesson/n-plus-one">N+1</a>.
              </p>
            </>
          ),
          code: sqlRef('(2) Đơn của', 'ORDER BY created_at DESC LIMIT'),
          log: log.ok('2 rows'),
          apply: (st) => {
            okResult(st);
            st.msg = 'Truy vấn mới chỉ cần index mới. Bảng không đổi.';
            st.msgTone = 'ok';
          },
        },
      ],
      category: [
        {
          title: "Index (category, price): nhảy tới vùng 'ao'",
          note: (
            <p>
              Cột so bằng (<code>category</code>) đứng đầu, cột sắp xếp (<code>price</code>) đứng sau: các áo nằm liền nhau và đã sắp theo giá.
              Planner không cần Sort.
            </p>
          ),
          code: sqlRef('(3) Sản phẩm', "WHERE category = 'ao'"),
          log: log.app('Index Scan products_category_price_idx'),
          apply: (st) => {
            reset(st);
            st.cmd = ['SELECT * FROM products', "WHERE category='ao' ORDER BY price"];
            st.stats = 'round trip: 1 · đang đọc: index';
            st.hl = ['x:products'];
            st.msg = "Seek tới ('ao', -∞), đọc tiến theo giá.";
            st.msgTone = 'app';
          },
        },
        {
          title: 'Đọc p1 (150), p4 (250), p3 (600)',
          note: <p>Ba mục index liền nhau, ba lần theo con trỏ về heap. Tới mục ('quan', 400) thì ra khỏi vùng: dừng.</p>,
          code: sqlRef("WHERE category = 'ao'"),
          log: log.app('p1, p4, p3'),
          apply: (st) => {
            st.hl = ['x:products', 'p:p1', 'p:p4', 'p:p3'];
            st.stats = 'round trip: 1 · đọc: 3 mục index, 3 hàng';
            st.msg = 'Đoạn liên tiếp trong index, đã đúng thứ tự giá.';
          },
        },
        {
          title: 'Kết quả: 3 áo. Thêm bộ lọc mới cũng dễ',
          note: (
            <p>
              Mai sếp muốn lọc thêm "còn hàng" hay "size M"? Chỉ cần thêm điều kiện vào WHERE, thêm index nếu cần. Đây là sức mạnh lớn nhất của
              mô hình quan hệ: <b>câu hỏi mới không đòi bố cục mới</b>.
            </p>
          ),
          code: sqlRef("WHERE category = 'ao'"),
          log: log.ok('3 rows'),
          apply: (st) => {
            okResult(st);
            st.msg = 'Linh hoạt: bảng giữ nguyên, câu hỏi thay đổi tuỳ ý.';
            st.msgTone = 'ok';
          },
        },
      ],
    },
    redis: {
      order: [
        {
          title: 'GET order:o101',
          note: (
            <p>
              Ứng dụng biết id đơn, nên biết luôn tên khoá. Redis băm khoá, tìm trong bảng băm trong RAM, trả chuỗi JSON. Không có planner,
              không có index, không có đĩa.
            </p>
          ),
          code: 'redis-mongo:@r-get',
          log: log.app('GET order:o101'),
          apply: (st) => {
            reset(st);
            st.cmd = ['GET order:o101'];
            st.stats = 'round trip: 1 · đọc: 1 khoá';
            st.hl = ['k:order:o101'];
            st.msg = 'O(1): một lần băm, một lần tra.';
            st.msgTone = 'app';
          },
        },
        {
          title: 'Một khoá đã đủ: tên sản phẩm có sẵn bên trong',
          note: (
            <p>
              Giá trị chứa sẵn <code>Áo thun ×2</code>, <code>Quần jean ×1</code>: không cần tra <code>product:p1</code> nữa. Đây là JOIN đã
              được làm <b>lúc ghi</b>. Đọc rẻ nhất có thể; cái giá là tên sản phẩm giờ tồn tại ở nhiều nơi.
            </p>
          ),
          code: 'redis-mongo:@r-get',
          log: log.ok('1 key, ~0.1 ms'),
          apply: (st) => {
            okResult(st);
            st.msg = 'Đọc một khoá là xong: không JOIN, không index.';
            st.msgTone = 'ok';
          },
        },
        {
          title: 'Cái giá: RAM, độ bền, và phải biết khoá trước',
          note: (
            <>
              <p>
                Mọi dữ liệu nằm trong RAM: 100 GB đơn hàng là 100 GB RAM (cộng overhead). Độ bền tuỳ cấu hình persistence (RDB snapshot, AOF{' '}
                <code>appendfsync everysec</code> có thể mất khoảng 1 giây dữ liệu khi sập). Và chỉ trả lời được câu hỏi mà bạn đã biết khoá.
              </p>
              <p className="muted">
                Vì vậy Redis thường là cache hoặc lưu dữ liệu phụ (session, bộ đếm, bảng xếp hạng), còn nguồn sự thật nằm ở database khác (bài{' '}
                <a href="#/lesson/redis-cache">Redis cache</a>).
              </p>
            </>
          ),
          code: 'redis-mongo:@r-get',
          log: log.os('used_memory tăng theo số đơn'),
          apply: (st) => {
            st.msg = 'Nhanh nhất cho câu hỏi đã biết khoá; không dùng được cho câu hỏi chưa biết.';
            st.msgTone = 'kernel';
          },
        },
      ],
      user_orders: [
        {
          title: 'ZREVRANGE user:u1:orders 0 9 → [o103, o101]',
          note: (
            <p>
              Lệnh 1: lấy 10 thành viên có score lớn nhất (mới nhất) từ sorted set. Kết quả mới chỉ là <b>danh sách id</b>, chưa có nội dung
              đơn.
            </p>
          ),
          code: 'redis-mongo:@r-zrev',
          log: log.app('ZREVRANGE user:u1:orders 0 9 → o103, o101'),
          apply: (st) => {
            reset(st);
            st.cmd = ['ZREVRANGE user:u1:orders 0 9', '→ o103, o101'];
            st.stats = 'round trip: 1 · đọc: 1 ZSET';
            st.hl = ['k:user:u1:orders'];
            st.msg = 'ZSET đóng vai index: id đã sắp theo thời gian.';
            st.msgTone = 'app';
          },
        },
        {
          title: 'MGET order:o103 order:o101',
          note: (
            <>
              <p>Lệnh 2: lấy nội dung các đơn bằng một lệnh nhiều khoá. Tổng 2 round trip, tất cả trong RAM.</p>
              <p className="muted">
                Với Redis Cluster, hai khoá khác hash slot thì MGET báo lỗi <code>CROSSSLOT</code>; client phải tách theo slot (pipeline), hoặc
                đặt hash tag như <code>order:{'{u1}'}:o101</code> để mọi đơn của u1 cùng slot.
              </p>
            </>
          ),
          code: 'redis-mongo:@r-mget',
          log: log.app('MGET order:o103 order:o101'),
          apply: (st) => {
            st.cmd = ['ZREVRANGE user:u1:orders 0 9', '→ o103, o101', 'MGET order:o103 order:o101'];
            st.stats = 'round trip: 2 · đọc: 1 ZSET + 2 khoá';
            st.hl = ['k:user:u1:orders', 'k:order:o103', 'k:order:o101'];
            st.msg = 'Lệnh 2: lấy nội dung từng đơn theo id.';
          },
        },
        {
          title: 'Kết quả đúng, nếu ứng dụng chưa từng quên ZADD',
          note: (
            <p>
              Kết quả đúng thứ tự, kèm luôn dòng hàng (đã nhúng trong mỗi đơn). Nhưng tính đúng phụ thuộc vào việc <b>mọi</b> đường ghi đều
              ZADD/ZREM đúng. Một job cũ, một script sửa dữ liệu tay quên cập nhật ZSET là danh sách lệch với dữ liệu, im lặng.
            </p>
          ),
          code: 'redis-mongo:@r-zrev,@r-mget',
          log: log.ok('2 orders, 2 round trips'),
          apply: (st) => {
            okResult(st);
            st.msg = 'Index tự quản lý: nhanh, nhưng không ai kiểm tra nó đúng giúp bạn.';
            st.msgTone = 'ok';
          },
        },
      ],
      category: [
        {
          title: 'ZRANGE cat:ao:by_price 0 -1 → [p1, p4, p3]',
          note: (
            <p>
              Sorted set theo giá trả id đã đúng thứ tự tăng dần. Muốn lọc khoảng giá thì dùng{' '}
              <code>ZRANGE cat:ao:by_price 0 300 BYSCORE</code>.
            </p>
          ),
          code: 'redis-mongo:@r-zrange',
          log: log.app('ZRANGE cat:ao:by_price 0 -1 → p1, p4, p3'),
          apply: (st) => {
            reset(st);
            st.cmd = ['ZRANGE cat:ao:by_price 0 -1', '→ p1, p4, p3'];
            st.stats = 'round trip: 1 · đọc: 1 ZSET';
            st.hl = ['k:cat:ao:by_price'];
            st.msg = 'ZSET theo giá: id đã sắp tăng dần.';
            st.msgTone = 'app';
          },
        },
        {
          title: 'Pipeline HGETALL product:p1, p4, p3',
          note: (
            <p>
              Ba lệnh HGETALL gửi chung một lượt (pipeline) để không trả 3 lần độ trễ mạng. Tổng 2 round trip.
            </p>
          ),
          code: 'redis-mongo:@r-pipe',
          log: log.app('pipeline: HGETALL x3'),
          apply: (st) => {
            st.cmd = ['ZRANGE cat:ao:by_price 0 -1', '→ p1, p4, p3', 'HGETALL product:p1 (+p4, p3)', '  (pipeline, 1 lượt)'];
            st.stats = 'round trip: 2 · đọc: 1 ZSET + 3 hash';
            st.hl = ['k:cat:ao:by_price', 'k:product:p1', 'k:product:p4', 'k:product:p3'];
            st.msg = 'Pipeline gộp nhiều lệnh vào một lượt mạng.';
          },
        },
        {
          title: 'Kết quả đúng. Nhưng thêm bộ lọc "size M" thì sao?',
          note: (
            <p>
              Mỗi tổ hợp bộ lọc cần một ZSET riêng (<code>cat:ao:size:M:by_price</code>…) hoặc phép giao <code>ZINTERSTORE</code> tốn kém lúc
              đọc. Số cấu trúc tăng theo tổ hợp. Redis không phải engine truy vấn; trang danh mục nhiều bộ lọc nên ở SQL hoặc search engine.
            </p>
          ),
          code: 'redis-mongo:@r-zrange,@r-pipe',
          log: log.ok('3 products, 2 round trips'),
          apply: (st) => {
            okResult(st);
            st.msg = 'Nhanh cho đúng một kiểu sắp xếp đã chuẩn bị; mỗi kiểu mới là một cấu trúc mới.';
            st.msgTone = 'ok';
          },
        },
      ],
    },
    mongo: {
      order: [
        {
          title: "findOne({ _id: 'o101' })",
          note: (
            <p>
              Mọi collection có sẵn index trên <code>_id</code>. MongoDB tra index (IXSCAN), lấy đúng một document từ đĩa/cache.
            </p>
          ),
          code: 'redis-mongo:@m-findone',
          log: log.app('IXSCAN _id_ → 1 doc'),
          apply: (st) => {
            reset(st);
            st.cmd = ["db.orders.findOne({ _id: 'o101' })"];
            st.stats = 'round trip: 1 · đọc: 1 document';
            st.hl = ['o:o101'];
            st.doc = 'o101';
            st.msg = 'Một document = một đơn hoàn chỉnh.';
            st.msgTone = 'app';
          },
        },
        {
          title: 'Một document có đủ items, tên, giá',
          note: (
            <p>
              Không có bước ghép: <code>items</code> nằm trong chính document. So với SQL: 1 document thay cho 1 + 2 + 2 hàng ở 3 bảng. Dữ liệu
              liên quan nằm gần nhau trên đĩa, đọc một lần.
            </p>
          ),
          code: 'redis-mongo:@m-findone',
          log: log.ok('1 doc'),
          apply: (st) => {
            okResult(st);
            st.msg = 'Embed biến JOIN thành một lần đọc.';
            st.msgTone = 'ok';
          },
        },
        {
          title: 'Thêm một lợi ích: nguyên tử trên một document',
          note: (
            <p>
              Mọi thao tác ghi trên <b>một</b> document là nguyên tử: thêm dòng hàng và cập nhật <code>total</code> trong cùng một{' '}
              <code>updateOne</code> thì không ai thấy trạng thái nửa vời. Đây là lý do sâu nhất để nhúng: gom những thứ phải nhất quán với
              nhau vào cùng một document.
            </p>
          ),
          code: 'redis-mongo:@m-findone',
          log: log.os('single-document atomicity'),
          apply: (st) => {
            st.msg = 'Ranh giới document = ranh giới nguyên tử rẻ nhất.';
            st.msgTone = 'kernel';
          },
        },
      ],
      user_orders: [
        {
          title: 'Index { userId: 1, createdAt: -1 } → IXSCAN',
          note: (
            <p>
              Giống index tổng hợp trong SQL: các đơn của u1 nằm liền nhau, đã sắp theo createdAt giảm dần. MongoDB có secondary index đầy đủ,
              nên gần SQL hơn Redis/Cassandra về độ linh hoạt khi truy vấn.
            </p>
          ),
          code: 'redis-mongo:@m-byuser',
          log: log.app('IXSCAN { userId: 1, createdAt: -1 }'),
          apply: (st) => {
            reset(st);
            st.cmd = ["db.orders.find({ userId: 'u1' })", '  .sort({ createdAt: -1 })', '  .limit(10)'];
            st.stats = 'round trip: 1 · đang đọc: index';
            st.hl = ['x:user'];
            st.msg = "Seek tới userId = 'u1', đọc theo thứ tự thời gian giảm dần.";
            st.msgTone = 'app';
          },
        },
        {
          title: 'Lấy document o103 rồi o101, dòng hàng có sẵn',
          note: (
            <p>
              Mỗi mục index trỏ tới một document; document mang theo mảng items. Không cần truy vấn thứ hai cho dòng hàng như SQL hay Cassandra.
            </p>
          ),
          code: 'redis-mongo:@m-byuser',
          log: log.app('FETCH o103, o101'),
          apply: (st) => {
            st.hl = ['x:user', 'o:o103', 'o:o101'];
            st.doc = 'o103';
            st.stats = 'round trip: 1 · đọc: 2 key, 2 document';
            st.msg = 'Index → document; dòng hàng đi kèm.';
          },
        },
        {
          title: "Kết quả, kiểm bằng explain('executionStats')",
          note: (
            <p>
              <code>explain('executionStats')</code> cho thấy <code>IXSCAN</code>, <code>totalKeysExamined: 2</code>,{' '}
              <code>totalDocsExamined: 2</code>, <code>nReturned: 2</code>: lý tưởng. Thiếu index thì thấy <code>COLLSCAN</code> + một stage{' '}
              <code>SORT</code> trong bộ nhớ (vượt 100 MB thì phải tràn ra đĩa).
            </p>
          ),
          code: 'redis-mongo:@m-byuser',
          log: log.ok('nReturned 2, keys 2, docs 2'),
          apply: (st) => {
            okResult(st);
            st.msg = 'keysExamined ≈ docsExamined ≈ nReturned: truy vấn khoẻ.';
            st.msgTone = 'ok';
          },
        },
      ],
      category: [
        {
          title: 'Index { category: 1, price: 1 } → IXSCAN',
          note: <p>Cột so bằng trước, cột sắp xếp sau, y như quy tắc index trong SQL. Các áo nằm liền nhau, đã sắp theo giá.</p>,
          code: 'redis-mongo:@m-bycat',
          log: log.app('IXSCAN { category: 1, price: 1 }'),
          apply: (st) => {
            reset(st);
            st.cmd = ["db.products.find({ category: 'ao' })", '  .sort({ price: 1 })'];
            st.stats = 'round trip: 1 · đang đọc: index';
            st.hl = ['x:cat'];
            st.msg = "Seek tới category = 'ao', đọc tiến theo giá.";
            st.msgTone = 'app';
          },
        },
        {
          title: 'Lấy p1, p4, p3: mỗi document một kiểu thuộc tính',
          note: (
            <p>
              Mỗi sản phẩm là một document, có thể mang <code>attrs</code> khác nhau (size cho áo, màu cho quần…). Trong SQL ta sẽ phải chọn
              giữa nhiều cột NULL, bảng EAV, hoặc cột JSONB.
            </p>
          ),
          code: 'redis-mongo:@m-bycat',
          log: log.app('FETCH p1, p4, p3'),
          apply: (st) => {
            st.hl = ['x:cat', 'p:p1', 'p:p4', 'p:p3'];
            st.doc = 'p1';
            st.stats = 'round trip: 1 · đọc: 3 key, 3 document';
            st.msg = 'Schema linh hoạt: mỗi document tự mô tả.';
          },
        },
        {
          title: 'Kết quả: 3 áo, thêm bộ lọc chỉ cần thêm index',
          note: (
            <p>
              Thêm điều kiện <code>{"'attrs.size': 'M'"}</code> vẫn là một câu <code>find</code> bình thường, có thể đánh index. Với kiểu dữ
              liệu "catalog nhiều thuộc tính khác nhau", document model rất hợp; Postgres với cột JSONB + index GIN cũng làm được điều tương tự.
            </p>
          ),
          code: 'redis-mongo:@m-bycat',
          log: log.ok('3 docs'),
          apply: (st) => {
            okResult(st);
            st.msg = 'Truy vấn linh hoạt nhờ secondary index, gần với SQL.';
            st.msgTone = 'ok';
          },
        },
      ],
    },
    cassandra: {
      order: [
        {
          title: "Coordinator băm 'o101' → node C",
          note: (
            <p>
              Client gửi tới một node bất kỳ (coordinator). Nó băm partition key <code>'o101'</code> ra token, biết ngay node nào giữ partition
              này. Không có planner thông minh: Cassandra chỉ chấp nhận câu hỏi chỉ đúng partition.
            </p>
          ),
          code: cqlRef('(1) Chi tiết đơn', "WHERE order_id = 'o101'"),
          log: log.net("token('o101') → node C"),
          apply: (st) => {
            reset(st);
            st.cmd = ['SELECT * FROM order_items_by_order', "  WHERE order_id = 'o101'"];
            st.stats = 'round trip: 1 · partition: 1 (node C)';
            st.hl = ['P:items:o101'];
            st.msg = 'Partition key → token → node. Một partition, một chỗ.';
            st.msgTone = 'app';
          },
        },
        {
          title: 'Đọc 2 hàng + cột static của partition o101',
          note: (
            <p>
              Partition o101 chứa 2 hàng (p1, p2) đã sắp theo clustering key <code>product_id</code>, cộng cột static (u1, 11-02, 700) lưu một
              lần. Tên sản phẩm có sẵn. Một lần đọc tuần tự trên một node.
            </p>
          ),
          code: cqlRef("WHERE order_id = 'o101'"),
          log: log.app('partition o101: 2 rows'),
          apply: (st) => {
            st.hl = ['P:items:o101', 'r:items:o101:p1', 'r:items:o101:p2'];
            st.stats = 'round trip: 1 · đọc: 1 partition, 2 hàng';
            st.msg = 'Header đơn (static) + dòng hàng nằm chung một partition.';
          },
        },
        {
          title: 'Kết quả. Thực tế: 3 bản sao và mức nhất quán',
          note: (
            <p>
              Thực tế mỗi partition có 3 bản sao (RF = 3). Với <code>CONSISTENCY QUORUM</code>, coordinator chờ 2/3 bản sao trả lời; ghi cũng
              QUORUM thì đọc luôn thấy bản ghi mới nhất (R + W &gt; RF). Với <code>ONE</code> thì nhanh hơn nhưng có thể đọc bản cũ (bài{' '}
              <a href="#/lesson/cap-consistency">CAP</a>).
            </p>
          ),
          code: cqlRef("WHERE order_id = 'o101'"),
          log: log.ok('1 partition, 2 rows'),
          apply: (st) => {
            okResult(st);
            st.msg = 'Truy vấn lý tưởng: một partition, một đoạn liên tiếp.';
            st.msgTone = 'ok';
          },
        },
      ],
      user_orders: [
        {
          title: "Coordinator băm 'u1' → node A",
          note: (
            <p>
              Partition key của <code>orders_by_user</code> là <code>user_id</code>. Mọi đơn của An nằm trong một partition trên node A (và
              các bản sao).
            </p>
          ),
          code: cqlRef('(2) Đơn của user', "WHERE user_id = 'u1'"),
          log: log.net("token('u1') → node A"),
          apply: (st) => {
            reset(st);
            st.cmd = ['SELECT * FROM orders_by_user', "  WHERE user_id = 'u1' LIMIT 10"];
            st.stats = 'round trip: 1 · partition: 1 (node A)';
            st.hl = ['P:user:u1'];
            st.msg = 'Một partition cho mỗi user.';
            st.msgTone = 'app';
          },
        },
        {
          title: 'Hàng đã sắp sẵn created_at DESC: đọc từ đầu, dừng ở 10',
          note: (
            <p>
              <code>CLUSTERING ORDER BY (created_at DESC)</code> nghĩa là trên đĩa, đơn mới nhất đứng đầu partition. "10 đơn mới nhất" chỉ là
              đọc 10 hàng đầu tiên. Không có bước sắp xếp nào lúc đọc.
            </p>
          ),
          code: cqlRef('WITH CLUSTERING ORDER BY'),
          log: log.app('partition u1: o103, o101'),
          apply: (st) => {
            st.hl = ['P:user:u1', 'r:user:u1:o103', 'r:user:u1:o101'];
            st.stats = 'round trip: 1 · đọc: 1 partition, 2 hàng';
            st.msg = 'Thứ tự được quyết định lúc thiết kế bảng, không phải lúc truy vấn.';
          },
        },
        {
          title: 'Kết quả: chỉ có tổng tiền, không có dòng hàng',
          note: (
            <>
              <p>
                Bảng này chỉ chứa header đơn. Muốn hiện kèm dòng hàng thì hoặc chép luôn items vào <code>orders_by_user</code> (thêm trùng lặp),
                hoặc gọi song song <code>order_items_by_order</code> cho từng đơn.
              </p>
              <p className="muted">
                Một user có hàng triệu đơn (tài khoản doanh nghiệp) làm partition phình to. Cách chữa: thêm bucket vào partition key,{' '}
                <code>PRIMARY KEY ((user_id, month), created_at)</code>, và đọc lần lượt từng tháng.
              </p>
            </>
          ),
          code: cqlRef("WHERE user_id = 'u1'"),
          log: log.ok('2 rows'),
          apply: (st) => {
            okResult(st);
            st.msg = 'Thứ bảng không chứa thì phải đọc thêm bảng khác, hoặc chép vào.';
            st.msgTone = 'ok';
          },
        },
      ],
      category: [
        {
          title: "Coordinator băm 'ao' → node B",
          note: <p>Partition key là category: mọi áo nằm trong một partition trên node B.</p>,
          code: cqlRef('(3) Danh mục', "WHERE category = 'ao'"),
          log: log.net("token('ao') → node B"),
          apply: (st) => {
            reset(st);
            st.cmd = ['SELECT * FROM products_by_category', "  WHERE category = 'ao'"];
            st.stats = 'round trip: 1 · partition: 1 (node B)';
            st.hl = ['P:cat:ao'];
            st.msg = 'Một partition cho mỗi danh mục.';
            st.msgTone = 'app';
          },
        },
        {
          title: 'Hàng sắp theo price: 150, 250, 600',
          note: (
            <p>
              Clustering key <code>(price, product_id)</code>: hàng đã sắp theo giá. Lọc khoảng giá trên clustering key được phép:{' '}
              <code>AND price &lt;= 300</code>.
            </p>
          ),
          code: cqlRef("WHERE category = 'ao'"),
          log: log.app('partition ao: p1, p4, p3'),
          apply: (st) => {
            st.hl = ['P:cat:ao', 'r:cat:ao:p1', 'r:cat:ao:p4', 'r:cat:ao:p3'];
            st.stats = 'round trip: 1 · đọc: 1 partition, 3 hàng';
            st.msg = 'Đọc một đoạn đã sắp sẵn.';
          },
        },
        {
          title: 'Kết quả. Coi chừng hot partition',
          note: (
            <>
              <p>
                Đúng, nhưng partition <code>ao</code> có thể chứa hàng triệu sản phẩm và nhận phần lớn lượt xem: toàn bộ tải dồn vào đúng 3 bản
                sao giữ partition đó, cả cụm 50 node cũng không giúp được. Đây là <b>hot partition</b>.
              </p>
              <p className="muted">
                Chữa: chia nhỏ partition key (<code>(category, bucket)</code>), cache trang danh mục, hoặc đưa tính năng duyệt danh mục sang
                search engine.
              </p>
            </>
          ),
          code: cqlRef("WHERE category = 'ao'"),
          log: log.ok('3 rows'),
          apply: (st) => {
            okResult(st);
            st.msg = 'Partition key ít giá trị (category) dễ tạo partition to và nóng.';
            st.msgTone = 'ok';
          },
        },
      ],
    },
  };
  accessSteps[store][acc].forEach(run);

  /* ---- D. Hai truy vấn còn lại ---- */
  const others = [0, 1, 2].filter((i) => i !== ai);
  const otherNote: Record<Store, ReactNode> = {
    sql: (
      <p>
        Hai truy vấn còn lại dùng cùng bốn bảng: một câu JOIN theo khoá chính, hai câu dùng hai index đã tạo. Không phải chép dữ liệu đi đâu.
      </p>
    ),
    redis: (
      <p>
        Hai truy vấn còn lại chạy được vì ta đã <b>chuẩn bị trước</b>: <code>order:*</code> cho chi tiết đơn, hai họ sorted set cho danh sách
        theo user và theo giá. Mỗi access pattern tương ứng một (hoặc một họ) khoá.
      </p>
    ),
    mongo: (
      <p>
        Hai truy vấn còn lại dùng <code>_id</code> và hai secondary index đã tạo. Mỗi document đơn tự đủ dòng hàng, nên không truy vấn nào phải
        ghép collection.
      </p>
    ),
    cassandra: (
      <p>
        Hai truy vấn còn lại mỗi cái có bảng riêng, đều là "một partition + một đoạn liên tiếp". Ba truy vấn, ba bảng, ba bản sao (một phần) của
        cùng dữ liệu.
      </p>
    ),
  };
  run({
    title: 'Hai truy vấn còn lại: cũng được phục vụ',
    note: otherNote[store],
    code: { sql: sqlRef('Index cho các', 'products (category, price)'), redis: 'redis-mongo:@r-index', mongo: 'redis-mongo:@m-index', cassandra: cqlRef('(1) Chi tiết đơn', "WHERE category = 'ao'") }[store],
    log: log.ok('3/3 access patterns đã biết: OK'),
    apply: (st) => {
      st.qs = others;
      for (const i of others) st.score[i] = 'ok';
      st.hl = [];
      st.doc = store === 'mongo' ? 'o101' : null;
      st.msg = 'Ba truy vấn đã biết đều rẻ. Giờ thử một câu hỏi chưa ai lường trước.';
      st.msgTone = 'ok';
    },
  });

  /* ---- E. Câu hỏi chưa lường trước ---- */
  const mis: Record<Store, StepDef[]> = {
    sql: [
      {
        title: 'Câu hỏi mới: đơn nào có p1? → chạy được ngay (Seq Scan)',
        note: (
          <>
            <p>
              Bộ phận chất lượng cần thu hồi lô Áo thun: "những đơn nào có p1?". SQL trả lời ngay, không cần đổi gì. Khoá chính{' '}
              <code>(order_id, product_id)</code> không bắt đầu bằng product_id nên planner quét cả <code>order_items</code>.
            </p>
            <p className="muted">Đúng nhưng chậm khi bảng lớn: đọc mọi dòng hàng để tìm vài dòng.</p>
          </>
        ),
        code: sqlRef("WHERE product_id = 'p1'"),
        log: log.warn('Seq Scan on order_items, Filter: product_id = p1'),
        apply: (st) => {
          st.qs = [3];
          st.doc = null;
          st.cmd = ['SELECT order_id FROM order_items', "  WHERE product_id = 'p1'"];
          st.stats = 'round trip: 1 · đọc: 5/5 hàng (Seq Scan)';
          st.hl = ['i:o101:p1', 'i:o101:p2', 'i:o102:p3', 'i:o103:p1', 'i:o103:p4'];
          st.result = ['o101, o103'];
          st.resultTone = 'kernel';
          st.score[3] = 'warn';
          st.msg = 'Câu hỏi mới chạy được ngay, chỉ là chưa có index nên chậm.';
          st.msgTone = 'kernel';
        },
      },
      {
        title: 'CREATE INDEX CONCURRENTLY: xong, không đổi bảng',
        note: (
          <p>
            Thêm index trên <code>order_items(product_id)</code> là đủ. Dùng <code>CONCURRENTLY</code> để không chặn ghi trên production (bài{' '}
            <a href="#/lesson/zero-downtime-migration">Migration không downtime</a>). Không phải chép dữ liệu, không phải sửa code ghi. Đây là
            điểm mạnh khó thay thế của mô hình quan hệ.
          </p>
        ),
        code: sqlRef('CREATE INDEX CONCURRENTLY'),
        log: log.ok('Index Scan order_items_product_id_idx'),
        apply: (st) => {
          st.extra.push('idx');
          st.stats = 'round trip: 1 · đọc: 2 hàng (Index Scan)';
          st.hl = ['x:items_pid', 'i:o101:p1', 'i:o103:p1'];
          st.resultTone = 'ok';
          st.score[3] = 'ok';
          st.msg = 'Câu hỏi mới = index mới. Dữ liệu và code ghi giữ nguyên.';
          st.msgTone = 'ok';
        },
      },
    ],
    redis: [
      {
        title: 'Câu hỏi mới: đơn nào có p1? → không khoá nào trả lời',
        note: (
          <>
            <p>
              Không có khoá nào tên "đơn có p1". Cách duy nhất: <code>SCAN</code> toàn bộ keyspace với <code>MATCH order:*</code>, tải từng
              JSON về ứng dụng và parse. O(N) trên <i>toàn bộ</i> dữ liệu, kể cả các khoá không phải đơn.
            </p>
            <p>
              Tệ hơn nữa là <code>KEYS order:*</code>: Redis chạy lệnh trên một luồng, KEYS duyệt hết keyspace trong một lần và{' '}
              <b>chặn mọi client khác</b> tới khi xong. Trên production với chục triệu khoá, đó là vài giây treo toàn hệ thống.
            </p>
          </>
        ),
        code: 'redis-mongo:@r-scan',
        log: log.warn('SCAN MATCH order:* → đọc mọi đơn, O(N)'),
        apply: (st) => {
          st.qs = [3];
          st.cmd = ['SCAN 0 MATCH order:* COUNT 100', '... lặp tới khi cursor = 0', 'GET từng khoá, parse JSON'];
          st.stats = 'round trip: nhiều · đọc: mọi khoá order:*';
          st.hl = [];
          st.bad = ['k:order:o101', 'k:order:o102', 'k:order:o103'];
          st.result = ['o101, o103 (sau khi đọc hết)'];
          st.resultTone = 'danger';
          st.score[3] = 'bad';
          st.msg = 'Không có khoá cho câu hỏi → phải quét toàn bộ. KEYS * thì chặn cả server.';
          st.msgTone = 'danger';
        },
      },
      {
        title: 'Chữa: thêm SET product:p1:orders, backfill một lần',
        note: (
          <>
            <p>
              Tạo thêm một cấu trúc: <code>product:&lt;id&gt;:orders</code> là SET các id đơn. Chạy một job SCAN <b>một lần</b> để backfill dữ
              liệu cũ, rồi sửa mọi đường ghi để SADD mỗi khi tạo đơn.
            </p>
            <p className="muted">
              Câu hỏi mới trong SQL = 1 câu CREATE INDEX. Ở đây = cấu trúc mới + job backfill + sửa code ghi + lo cho trường hợp job và ghi mới
              chạy chồng nhau.
            </p>
          </>
        ),
        code: 'redis-mongo:@r-sadd',
        log: log.ok('SMEMBERS product:p1:orders → o101, o103'),
        apply: (st) => {
          st.extra.push('idx');
          st.cmd = ['SMEMBERS product:p1:orders'];
          st.stats = 'round trip: 1 · đọc: 1 SET';
          st.bad = [];
          st.hl = ['k:product:p1:orders'];
          st.result = ['o101, o103'];
          st.resultTone = 'ok';
          st.score[3] = 'ok';
          st.msg = 'Mỗi câu hỏi mới = một cấu trúc mới + backfill + sửa mọi đường ghi.';
          st.msgTone = 'kernel';
        },
      },
    ],
    mongo: [
      {
        title: "Câu hỏi mới: find({ 'items.productId': 'p1' }) → COLLSCAN",
        note: (
          <p>
            MongoDB hiểu cấu trúc bên trong document, nên câu hỏi này viết được ngay, kể cả trường nằm trong mảng nhúng. Chưa có index thì{' '}
            <code>explain()</code> báo <code>COLLSCAN</code>: đọc mọi document đơn.
          </p>
        ),
        code: 'redis-mongo:@m-items',
        log: log.warn('COLLSCAN orders, docsExamined = 3'),
        apply: (st) => {
          st.qs = [3];
          st.doc = 'o103';
          st.cmd = ["db.orders.find({", "  'items.productId': 'p1' })"];
          st.stats = 'round trip: 1 · đọc: 3/3 document (COLLSCAN)';
          st.hl = ['o:o101', 'o:o102', 'o:o103'];
          st.result = ['o101, o103'];
          st.resultTone = 'kernel';
          st.score[3] = 'warn';
          st.msg = 'Truy vấn được ngay; chỉ thiếu index.';
          st.msgTone = 'kernel';
        },
      },
      {
        title: 'Multikey index trên items.productId',
        note: (
          <p>
            Index trên một trường nằm trong mảng là <b>multikey index</b>: mỗi phần tử mảng sinh một mục index (o101 sinh 2 mục: p1, p2). Từ
            đây truy vấn dùng IXSCAN. Giống SQL: câu hỏi mới = index mới, không phải dựng lại dữ liệu.
          </p>
        ),
        code: 'redis-mongo:@m-items-idx',
        log: log.ok('IXSCAN items.productId_1 → 2 docs'),
        apply: (st) => {
          st.extra.push('idx');
          st.stats = 'round trip: 1 · đọc: 2 key, 2 document';
          st.hl = ['x:items', 'o:o101', 'o:o103'];
          st.resultTone = 'ok';
          st.score[3] = 'ok';
          st.msg = 'Secondary index linh hoạt: MongoDB gần SQL ở điểm này.';
          st.msgTone = 'ok';
        },
      },
    ],
    cassandra: [
      {
        title: "Câu hỏi mới: WHERE product_id = 'p1' → bị từ chối",
        note: (
          <>
            <p>
              <code>product_id</code> là clustering key, không phải partition key. Không có partition key, Cassandra không biết hỏi node nào, nên
              từ chối: <code>InvalidRequest: Cannot execute this query as it might involve data filtering… use ALLOW FILTERING</code>.
            </p>
            <p>
              Thêm <code>ALLOW FILTERING</code> thì chạy, nhưng coordinator phải hỏi <b>mọi node</b>, đọc <b>mọi partition</b> rồi lọc. Với
              hàng tỷ dòng hàng, câu này timeout và kéo theo cả cụm. Lỗi này là Cassandra đang bảo vệ bạn.
            </p>
          </>
        ),
        code: cqlRef("WHERE product_id = 'p1'", 'InvalidRequest'),
        log: log.warn('InvalidRequest: ... ALLOW FILTERING'),
        apply: (st) => {
          st.qs = [3];
          st.cmd = ['SELECT * FROM order_items_by_order', "  WHERE product_id = 'p1'", '→ InvalidRequest (cần', '  ALLOW FILTERING)'];
          st.stats = 'ALLOW FILTERING: quét mọi partition, mọi node';
          st.hl = [];
          st.bad = ['P:items:o101', 'P:items:o102', 'P:items:o103'];
          st.result = ['(từ chối)'];
          st.resultTone = 'danger';
          st.score[3] = 'bad';
          st.msg = 'Không có partition key trong WHERE = không biết hỏi node nào = quét cả cụm.';
          st.msgTone = 'danger';
        },
      },
      {
        title: 'Chữa: bảng mới orders_by_product + backfill',
        note: (
          <>
            <p>
              Cách Cassandra: câu hỏi mới → <b>bảng mới</b> với partition key là <code>product_id</code>. Dữ liệu cũ phải backfill bằng một job
              (thường dùng Spark đọc toàn bộ bảng cũ một lần), và mọi đường ghi đơn phải ghi thêm vào bảng này.
            </p>
            <p className="muted">
              Lựa chọn khác: Materialized View (Cassandra tự duy trì, nhưng bị gắn nhãn thử nghiệm vì lỗi nhất quán) hoặc SAI index (Cassandra
              5.0), vẫn chậm hơn đọc đúng một partition. Mô hình chuẩn vẫn là bảng mới.
            </p>
          </>
        ),
        code: cqlRef('CREATE TABLE orders_by_product', 'PRIMARY KEY ((product_id)'),
        log: log.ok("orders_by_product: partition 'p1' → o101, o103"),
        apply: (st) => {
          st.extra.push('idx');
          st.cmd = ['SELECT * FROM orders_by_product', "  WHERE product_id = 'p1'"];
          st.stats = 'round trip: 1 · partition: 1 (node C)';
          st.bad = [];
          st.hl = ['P:prod:p1', 'r:prod:p1:o101', 'r:prod:p1:o103'];
          st.result = ['o101, o103'];
          st.resultTone = 'ok';
          st.score[3] = 'ok';
          st.msg = 'Câu hỏi mới = bảng mới + backfill + ghi thêm một chỗ ở mọi lần tạo đơn.';
          st.msgTone = 'kernel';
        },
      },
    ],
  };
  mis[store].forEach(run);

  /* ---- F. Ghi: tạo đơn, rồi đổi tên sản phẩm ---- */
  const writes: Record<Store, StepDef[]> = {
    sql: [
      {
        title: 'Tạo đơn o104: 2 INSERT trong một transaction',
        note: (
          <p>
            Một hàng vào <code>orders</code>, một hàng vào <code>order_items</code>. Index tự được cập nhật bởi database (kể cả index mới trên
            product_id). Ứng dụng không phải nhớ gì thêm.
          </p>
        ),
        code: sqlRef('BEGIN;', 'COMMIT;'),
        log: log.app('INSERT orders, INSERT order_items'),
        apply: (st) => {
          st.qs = [4];
          st.extra.push('o104');
          st.cmd = ['BEGIN;', "INSERT INTO orders ('o104', 'u1', …);", "INSERT INTO order_items ('o104','p1',3,150);", 'COMMIT;'];
          st.stats = 'ghi: 2 hàng, index cập nhật tự động';
          st.hl = ['o:o104', 'i:o104:p1'];
          st.result = [];
          st.msg = 'Ghi một chỗ; mọi index do database lo.';
          st.msgTone = 'app';
        },
      },
      {
        title: 'ACID: cả hai hàng, hoặc không hàng nào',
        note: (
          <p>
            Sập giữa chừng thì transaction rollback, không bao giờ có đơn thiếu dòng hàng. Khoá ngoại chặn dòng hàng trỏ tới sản phẩm không tồn
            tại. Người khác đọc ở giữa không thấy trạng thái nửa vời (bài <a href="#/lesson/isolation-levels">Mức cô lập</a>). Trừ kho trong
            cùng transaction cũng được.
          </p>
        ),
        code: sqlRef('BEGIN;', 'COMMIT;'),
        log: log.ok('COMMIT'),
        apply: (st) => {
          st.score[4] = 'ok';
          st.result = ['COMMIT ✓'];
          st.resultTone = 'ok';
          st.msg = 'Transaction nhiều hàng, nhiều bảng: thứ SQL làm tốt nhất.';
          st.msgTone = 'ok';
        },
      },
      {
        title: 'Đổi tên p1: UPDATE đúng một hàng',
        note: (
          <p>
            Tên chỉ nằm ở <code>products</code>, nên sửa một hàng là mọi truy vấn JOIN thấy tên mới ngay, kể cả đơn cũ. Nếu nghiệp vụ muốn
            hoá đơn cũ giữ tên lúc mua, phải chủ động thêm cột <code>name</code> vào order_items: tức là chọn denormalize.
          </p>
        ),
        code: sqlRef('UPDATE products'),
        log: log.ok('UPDATE 1'),
        apply: (st) => {
          st.extra.push('rename');
          st.cmd = ["UPDATE products SET name='Áo thun basic'", "  WHERE id='p1';"];
          st.stats = 'ghi: 1 hàng';
          st.hl = ['p:p1'];
          st.result = ['UPDATE 1'];
          st.msg = 'Một sự thật, một chỗ: đổi một lần là nhất quán ở mọi nơi.';
        },
      },
    ],
    redis: [
      {
        title: 'Tạo đơn o104: ghi 3 khoá',
        note: (
          <p>
            <code>SET order:o104</code>, <code>ZADD user:u1:orders</code>, và từ giờ thêm <code>SADD product:p1:orders</code>. Mỗi access
            pattern là một chỗ phải ghi. Thêm câu hỏi thì thêm chỗ ghi: đó là <b>write amplification</b> của denormalization.
          </p>
        ),
        code: 'redis-mongo:@r-multi',
        log: log.app('SET + ZADD + SADD'),
        apply: (st) => {
          st.qs = [4];
          st.extra.push('o104');
          st.cmd = ['MULTI', 'SET order:o104 {…}', 'ZADD user:u1:orders <ts> o104', 'SADD product:p1:orders o104', 'EXEC'];
          st.stats = 'ghi: 3 khoá, 1 round trip';
          st.hl = ['k:order:o104', 'k:user:u1:orders', 'k:product:p1:orders'];
          st.result = [];
          st.msg = 'Ứng dụng tự ghi mọi bản sao và mọi "index".';
          st.msgTone = 'app';
        },
      },
      {
        title: 'MULTI/EXEC: chạy liền một khối, nhưng không rollback',
        note: (
          <>
            <p>
              MULTI/EXEC đảm bảo ba lệnh chạy liền nhau, không client nào chen vào giữa. Nhưng nếu một lệnh lỗi lúc chạy (ví dụ sai kiểu dữ
              liệu), các lệnh khác <b>vẫn được áp dụng</b>: Redis không có rollback. Cần kiểm tra-rồi-ghi thì dùng <code>WATCH</code> (optimistic)
              hoặc script Lua (chạy nguyên khối trên server).
            </p>
            <p className="muted">
              Redis Cluster: mọi khoá trong một MULTI hoặc Lua phải cùng hash slot. order:o104 và product:p1:orders gần như chắc chắn khác
              slot, nên phải thiết kế hash tag ngay từ đầu, hoặc chấp nhận ghi không nguyên tử.
            </p>
          </>
        ),
        code: 'redis-mongo:@r-multi',
        log: log.warn('EXEC: không rollback, cluster cần cùng slot'),
        apply: (st) => {
          st.score[4] = 'warn';
          st.result = ['EXEC → [OK, 1, 1]'];
          st.resultTone = 'kernel';
          st.msg = 'Nguyên tử theo nghĩa "không bị chen ngang", không phải "tất cả hoặc không gì".';
          st.msgTone = 'kernel';
        },
      },
      {
        title: 'Đổi tên p1: product:p1 đổi, đơn cũ giữ tên cũ',
        note: (
          <p>
            <code>HSET product:p1 name …</code> chỉ sửa hash sản phẩm. Các <code>order:*</code> vẫn ghi "Áo thun": với đơn hàng thì đó là đúng
            (ảnh chụp lúc mua). Nhưng nếu tên được chép vào chỗ cần luôn mới (giỏ hàng, danh sách yêu thích…), ứng dụng phải tự tìm và sửa
            từng bản sao.
          </p>
        ),
        code: 'redis-mongo:@r-rename',
        log: log.os('HSET product:p1 name'),
        apply: (st) => {
          st.extra.push('rename');
          st.cmd = ["HSET product:p1 name 'Áo thun basic'"];
          st.stats = 'ghi: 1 khoá (bản sao khác giữ nguyên)';
          st.hl = ['k:product:p1', 'k:order:o101', 'k:order:o103', 'k:order:o104'];
          st.result = ['(integer) 0'];
          st.resultTone = 'ok';
          st.msg = 'Bản gốc đổi, các bản chép giữ nguyên: đúng hay sai tuỳ nghiệp vụ.';
          st.msgTone = 'kernel';
        },
      },
    ],
    mongo: [
      {
        title: 'Tạo đơn o104: insertOne một document',
        note: (
          <p>
            Cả đơn lẫn dòng hàng là một document, nên chỉ một lệnh ghi. MongoDB tự cập nhật mọi index (userId, items.productId…). Đơn giản như
            SQL, ít bước hơn.
          </p>
        ),
        code: 'redis-mongo:@m-insert',
        log: log.app('insertOne o104'),
        apply: (st) => {
          st.qs = [4];
          st.extra.push('o104');
          st.doc = 'o104';
          st.cmd = ["db.orders.insertOne({ _id: 'o104',", "  userId: 'u1', items: [p1 x3] })"];
          st.stats = 'ghi: 1 document, index tự cập nhật';
          st.hl = ['o:o104'];
          st.result = [];
          st.msg = 'Một document, một lệnh ghi.';
          st.msgTone = 'app';
        },
      },
      {
        title: 'Nguyên tử trên một document; nhiều document thì cần transaction',
        note: (
          <>
            <p>
              Insert một document là nguyên tử. Nhưng nếu cùng lúc phải trừ tồn kho trong <code>products</code>, đó là <b>hai</b> document:
              cần multi-document transaction (có từ MongoDB 4.0 cho replica set, 4.2 cho cluster shard). Dùng được, nhưng chậm hơn, có giới
              hạn thời gian (mặc định 60 giây) và phải retry khi xung đột.
            </p>
            <p className="muted">
              Lời khuyên của chính MongoDB: thiết kế để phần lớn thao tác chỉ chạm một document; transaction là ngoại lệ, không phải mặc định.
            </p>
          </>
        ),
        code: 'redis-mongo:@m-insert',
        log: log.ok("{ acknowledged: true, insertedId: 'o104' }"),
        apply: (st) => {
          st.score[4] = 'ok';
          st.result = ["insertedId: 'o104'"];
          st.resultTone = 'ok';
          st.msg = 'Ranh giới document là ranh giới nhất quán rẻ nhất.';
          st.msgTone = 'ok';
        },
      },
      {
        title: 'Đổi tên p1: products đổi, đơn giữ ảnh chụp',
        note: (
          <p>
            <code>updateOne</code> trên products. Các đơn giữ tên lúc mua (đúng nghiệp vụ). Nếu bạn chép tên vào nơi cần luôn mới, phải{' '}
            <code>updateMany</code> với <code>arrayFilters</code> trên mọi document chứa bản sao: có thể là hàng triệu document, không nguyên tử
            với nhau.
          </p>
        ),
        code: 'redis-mongo:@m-rename',
        log: log.ok('modifiedCount: 1'),
        apply: (st) => {
          st.extra.push('rename');
          st.doc = 'p1';
          st.cmd = ["db.products.updateOne({ _id: 'p1' },", "  { $set: { name: 'Áo thun basic' } })"];
          st.stats = 'ghi: 1 document';
          st.hl = ['p:p1'];
          st.result = ['modifiedCount: 1'];
          st.msg = 'Tham chiếu: sửa một chỗ. Bản chép: tự đi sửa từng nơi.';
          st.msgTone = 'kernel';
        },
      },
    ],
    cassandra: [
      {
        title: 'Tạo đơn o104: ghi vào 3 bảng',
        note: (
          <p>
            Đơn mới phải xuất hiện ở <code>order_items_by_order</code>, <code>orders_by_user</code> và (từ khi có câu hỏi mới){' '}
            <code>orders_by_product</code>. Ba partition, có thể trên ba node. Ghi trong Cassandra rất rẻ (append vào commit log + memtable),
            nên đây là đánh đổi chấp nhận được: ghi nhiều, đọc một partition.
          </p>
        ),
        code: cqlRef('BEGIN BATCH', 'APPLY BATCH'),
        log: log.app('BATCH: 3 bảng, 3 partition'),
        apply: (st) => {
          st.qs = [4];
          st.extra.push('o104');
          st.cmd = ['BEGIN BATCH', '  INSERT … order_items_by_order', '  INSERT … orders_by_user', '  INSERT … orders_by_product', 'APPLY BATCH;'];
          st.stats = 'ghi: 3 bảng, 3 partition (node B, A, C)';
          st.hl = ['r:items:o104:p1', 'P:items:o104', 'r:user:u1:o104', 'r:prod:p1:o104'];
          st.result = [];
          st.msg = 'Số chỗ phải ghi = số bảng chứa đơn. Mỗi câu hỏi mới làm ghi nặng thêm.';
          st.msgTone = 'app';
        },
      },
      {
        title: 'Logged batch: rồi sẽ đủ cả, nhưng không cô lập',
        note: (
          <>
            <p>
              Logged batch ghi vào batchlog trước, nên nếu coordinator sập giữa chừng thì phần còn lại sẽ được ghi tiếp: cuối cùng đủ cả ba
              bảng. Nhưng không có cô lập: người đọc có thể thấy đơn trong <code>orders_by_user</code> trước khi nó có trong{' '}
              <code>order_items_by_order</code>. Không có rollback, không có khoá ngoại.
            </p>
            <p className="muted">
              Cần "chỉ ghi nếu chưa có" (chống trùng id đơn) thì dùng lightweight transaction <code>INSERT … IF NOT EXISTS</code>: chạy Paxos,
              khoảng 4 round trip, chậm hơn nhiều, chỉ trong một partition.
            </p>
          </>
        ),
        code: cqlRef('BEGIN BATCH'),
        log: log.warn('batch: atomic (cuối cùng), không isolated'),
        apply: (st) => {
          st.score[4] = 'warn';
          st.result = ['APPLY BATCH ✓ (không cô lập)'];
          st.resultTone = 'kernel';
          st.msg = 'Không có transaction nhiều partition kiểu ACID. Thiết kế để chịu được trạng thái tạm lệch.';
          st.msgTone = 'kernel';
        },
      },
      {
        title: 'Đổi tên p1: tự sửa mọi bản sao, cần đủ primary key',
        note: (
          <>
            <p>
              Tên p1 nằm trong <code>products_by_category</code> (và bảng chi tiết sản phẩm, lược bớt ở đây). UPDATE trong Cassandra cần{' '}
              <b>đủ</b> primary key: phải biết category và price của p1 để tìm đúng hàng. Đơn cũ giữ tên lúc mua.
            </p>
            <p className="muted">
              Đổi <b>giá</b> còn khó hơn: price là clustering key, không UPDATE được, phải DELETE hàng cũ rồi INSERT hàng mới (hai thao tác, có
              lúc lệch).
            </p>
          </>
        ),
        code: cqlRef('UPDATE products_by_category', "AND product_id = 'p1'"),
        log: log.os('UPDATE products_by_category (+ products_by_id)'),
        apply: (st) => {
          st.extra.push('rename');
          st.cmd = ['UPDATE products_by_category', "  SET name = 'Áo thun basic'", "  WHERE category='ao' AND price=150", "  AND product_id='p1'"];
          st.stats = 'ghi: mọi bảng có tên p1';
          st.hl = ['r:cat:ao:p1'];
          st.result = ['(không trả về gì)'];
          st.resultTone = 'ok';
          st.msg = 'Denormalize: mỗi bản sao là một chỗ phải nhớ sửa.';
          st.msgTone = 'kernel';
        },
      },
    ],
  };
  writes[store].forEach(run);

  /* ---- G. Mở rộng ---- */
  const scaleNote: Record<Store, ReactNode> = {
    sql: (
      <>
        <p>
          Một node Postgres tốt chịu được hàng chục nghìn truy vấn mỗi giây và vài TB dữ liệu; thêm read replica cho tải đọc (bài{' '}
          <a href="#/lesson/replication">Replication</a>). Khi một node ghi không đủ, phải sharding (Citus, Vitess cho MySQL, hoặc tự chia ở
          ứng dụng): JOIN và transaction <i>giữa</i> các shard trở nên đắt.
        </p>
        <p className="muted">
          Mẹo: chọn shard key sao cho các bảng hay JOIN cùng nằm một shard (orders, order_items theo user_id). Lúc đó bạn đang... thiết kế theo
          truy vấn, giống NoSQL.
        </p>
      </>
    ),
    redis: (
      <p>
        Redis Cluster chia keyspace thành 16384 hash slot, mỗi master giữ một phần. Lệnh một khoá mở rộng gần như tuyến tính; lệnh nhiều khoá
        chỉ chạy được khi các khoá cùng slot. Giới hạn thật là RAM và độ bền: dùng Redis làm nguồn sự thật chỉ khi dữ liệu vừa RAM và chấp nhận
        được mức mất dữ liệu của persistence đã cấu hình.
      </p>
    ),
    mongo: (
      <p>
        Sharding theo <b>shard key</b> (ví dụ <code>{'{ userId: "hashed" }'}</code>): truy vấn có userId đi thẳng tới một shard (targeted),
        truy vấn không có shard key (<code>items.productId</code>) phải hỏi mọi shard rồi gộp (scatter-gather). Shard key khó đổi về sau, nên
        chọn theo truy vấn nóng nhất. Mỗi shard là một replica set; <code>writeConcern: majority</code> để không mất ghi khi failover.
      </p>
    ),
    cassandra: (
      <p>
        Không có master: mọi node ngang hàng, thêm node là dữ liệu tự chia lại theo token, ghi mở rộng gần tuyến tính và chạy được nhiều data
        center. Đổi lại: không JOIN, không transaction nhiều partition, WHERE chỉ theo khoá, và mọi câu hỏi mới là một bảng mới. Nhất quán
        điều chỉnh theo từng truy vấn (ONE, QUORUM, LOCAL_QUORUM, ALL).
      </p>
    ),
  };
  run({
    title: 'Khi dữ liệu không còn vừa một máy',
    note: scaleNote[store],
    log: log.os(
      { sql: 'scale: replica đọc, sharding khó', redis: 'scale: 16384 hash slots', mongo: 'scale: shard key', cassandra: 'scale: ring ngang hàng' }[store],
    ),
    apply: (st) => {
      st.qs = [];
      st.hl = [];
      st.cmd = [];
      st.stats = '';
      st.result = [];
      st.msg = {
        sql: 'SQL mở rộng đọc dễ, mở rộng ghi khó; NoSQL ngược lại nhờ đã bỏ JOIN.',
        redis: 'Redis mở rộng theo slot, bị giới hạn bởi RAM.',
        mongo: 'MongoDB mở rộng theo shard key: truy vấn có shard key thì rẻ.',
        cassandra: 'Cassandra mở rộng ghi gần tuyến tính, đổi bằng sự cứng nhắc khi truy vấn.',
      }[store];
      st.msgTone = 'kernel';
    },
  });

  /* ---- H. Tổng kết ---- */
  const verdict: Record<Store, string> = {
    sql: 'Hợp với: dữ liệu quan hệ, câu hỏi thay đổi thường xuyên, cần transaction nhiều bảng. Đây là mặc định hợp lý cho phần lớn backend.',
    redis: 'Hợp với: cache, session, bộ đếm, rate limit, bảng xếp hạng, hàng đợi nhỏ: truy cập theo khoá đã biết, cần độ trễ dưới mili giây.',
    mongo: 'Hợp với: dữ liệu dạng cây đọc theo cụm (đơn + dòng hàng, bài viết + bình luận gần nhất), thuộc tính đa dạng (catalog), schema đổi nhanh.',
    cassandra: 'Hợp với: ghi cực lớn, truy vấn biết trước và ít thay đổi (timeline, IoT, log sự kiện, lịch sử đơn theo user), chạy nhiều data center.',
  };
  run({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          SQL lưu mỗi sự thật một chỗ và ghép lúc đọc; NoSQL ghép sẵn lúc ghi theo đúng truy vấn sẽ đọc. Đổi lại cho việc đọc rẻ và mở rộng dễ
          là: không JOIN, dữ liệu trùng lặp phải tự giữ đồng bộ, và mỗi câu hỏi mới có thể cần một cấu trúc mới kèm backfill.
        </p>
        <p>
          <b>{STORE_NAME[store]}:</b> {verdict[store]}
        </p>
        <p>
          Đổi "Kho dữ liệu" để so sánh dòng 4 (câu hỏi chưa lường trước) và dòng 5 (ghi) giữa bốn kho. Xem tab Giải thích để biết khi nào nên
          rời Postgres.
        </p>
      </>
    ),
    log: log.ok(`${store}: ${['ok', 'warn', 'bad'].map((k) => `${k}=${s.score.filter((x) => x === k).length}`).join(' ')}`),
    apply: (st) => {
      st.qs = [0, 1, 2, 3, 4];
      st.hl = [];
      st.bad = [];
      st.doc = store === 'mongo' ? 'o101' : null;
      st.msg = 'Thiết kế NoSQL = liệt kê truy vấn → dựng cấu trúc cho từng truy vấn → chấp nhận trùng lặp và tự giữ đồng bộ.';
      st.msgTone = 'ok';
    },
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

interface TRow {
  id: string;
  cells: ReactNode[];
}

function Tbl({ title, tone, head, rows, widths, hl, bad }: { title: ReactNode; tone: Tone; head: string[]; rows: TRow[]; widths: string[]; hl: string[]; bad: string[] }) {
  const cell = { padding: '0 6px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } as const;
  return (
    <div
      className={`tone-${tone}`}
      style={{ border: '1.5px solid var(--tone)', background: 'var(--tone-bg)', borderRadius: 8, overflow: 'hidden', marginBottom: 6 }}
    >
      <div
        style={{
          fontSize: 13.5,
          lineHeight: '19px',
          padding: '0 8px',
          borderBottom: '1px solid color-mix(in srgb, var(--tone) 40%, transparent)',
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {title}
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', fontFamily: 'var(--mono)', fontSize: 11 }}>
        <colgroup>
          {widths.map((w, i) => (
            <col key={i} style={{ width: w }} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {head.map((h, i) => (
              <th key={i} style={{ ...cell, textAlign: 'left', fontFamily: 'var(--hand)', fontWeight: 400, fontSize: 12.5, color: 'var(--muted)', lineHeight: '17px' }}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr
              key={r.id}
              style={{
                background: bad.includes(r.id)
                  ? 'color-mix(in srgb, var(--c-danger) 26%, transparent)'
                  : hl.includes(r.id)
                    ? 'color-mix(in srgb, var(--tone) 30%, transparent)'
                    : 'transparent',
                fontWeight: hl.includes(r.id) || bad.includes(r.id) ? 700 : 400,
              }}
            >
              {r.cells.map((c, j) => (
                <td key={j} style={{ ...cell, lineHeight: '18px', borderTop: '1px solid color-mix(in srgb, var(--tone) 18%, transparent)' }}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function IdxList({ title, items, hl }: { title: string; items: { id: string; text: string }[]; hl: string[] }) {
  return (
    <div
      className="tone-dns"
      style={{ border: '1.5px solid var(--tone)', background: 'var(--tone-bg)', borderRadius: 8, overflow: 'hidden', padding: '0 8px 2px' }}
    >
      <div style={{ fontSize: 13.5, lineHeight: '20px' }}>{title}</div>
      {items.map((it) => (
        <div
          key={it.id}
          style={{
            fontFamily: 'var(--mono)',
            fontSize: 11,
            lineHeight: '18px',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            borderRadius: 4,
            padding: '0 4px',
            fontWeight: hl.includes(it.id) ? 700 : 400,
            background: hl.includes(it.id) ? 'color-mix(in srgb, var(--tone) 30%, transparent)' : 'transparent',
          }}
        >
          {it.text}
        </div>
      ))}
    </div>
  );
}

const pname = (s: S, id: string) => (id === 'p1' && s.extra.includes('rename') ? 'Áo thun basic' : P(id).name);
const ordersOf = (s: S) => (s.extra.includes('o104') ? [...ORDERS, NEW_ORDER] : ORDERS);

function SqlStore({ s }: { s: S }) {
  const os = ordersOf(s);
  const items = os.flatMap((o) => o.items.map(([p, q]) => ({ id: `i:${o.id}:${p}`, o: o.id, p, q, price: P(p).price })));
  const hlTbl = s.hl.includes('tbl');
  return (
    <div style={{ display: 'flex', gap: 10 }}>
      <div style={{ width: 300 }}>
        <Tbl
          title="orders"
          tone="app"
          head={['id', 'user_id', 'created_at', 'total']}
          widths={['22%', '24%', '30%', '24%']}
          rows={os.map((o) => ({ id: `o:${o.id}`, cells: [o.id, o.user, o.at, o.total] }))}
          hl={hlTbl ? os.map((o) => `o:${o.id}`) : s.hl}
          bad={s.bad}
        />
        <Tbl
          title="order_items  PK (order_id, product_id)"
          tone="app"
          head={['order_id', 'product_id', 'qty', 'price']}
          widths={['28%', '32%', '16%', '24%']}
          rows={items.map((i) => ({ id: i.id, cells: [i.o, i.p, i.q, i.price] }))}
          hl={s.hl}
          bad={s.bad}
        />
      </div>
      <div style={{ width: 290 }}>
        <Tbl
          title="products"
          tone="hw"
          head={['id', 'name', 'category', 'price']}
          widths={['16%', '42%', '22%', '20%']}
          rows={PRODUCTS.map((p) => ({ id: `p:${p.id}`, cells: [p.id, pname(s, p.id), p.cat, p.price] }))}
          hl={hlTbl ? PRODUCTS.map((p) => `p:${p.id}`) : s.hl}
          bad={s.bad}
        />
        <Tbl
          title="users"
          tone="hw"
          head={['id', 'name']}
          widths={['30%', '70%']}
          rows={USERS.map((u) => ({ id: `u:${u.id}`, cells: [u.id, u.name] }))}
          hl={hlTbl ? ['u:u1', 'u:u2'] : s.hl}
          bad={s.bad}
        />
        <IdxList
          title="Index (B-tree)"
          hl={s.hl}
          items={[
            { id: 'x:pk', text: 'PRIMARY KEY của mọi bảng' },
            { id: 'x:orders', text: 'orders (user_id, created_at DESC)' },
            { id: 'x:products', text: 'products (category, price)' },
            ...(s.extra.includes('idx') ? [{ id: 'x:items_pid', text: '+ order_items (product_id)' }] : []),
          ]}
        />
      </div>
    </div>
  );
}

function RedisStore({ s }: { s: S }) {
  const os = ordersOf(s);
  const short = (o: Order) => `{${o.user}, ${o.at}, ${o.total}, [${o.items.map(([p, q]) => `${P(p).name}×${q}`).join(', ')}]}`;
  const zUser = (u: string) =>
    os
      .filter((o) => o.user === u)
      .map((o) => `${o.id} @${o.at}`)
      .join(' · ');
  const zCat = (c: string) =>
    PRODUCTS.filter((p) => p.cat === c)
      .sort((a, b) => a.price - b.price)
      .map((p) => `${p.id} @${p.price}`)
      .join(' · ');
  const rows: TRow[] = [
    ...os.map((o) => ({ id: `k:order:${o.id}`, cells: [`order:${o.id}`, 'STRING', short(o)] })),
    ...PRODUCTS.map((p) => ({ id: `k:product:${p.id}`, cells: [`product:${p.id}`, 'HASH', `name=${pname(s, p.id)} cat=${p.cat} price=${p.price}`] })),
    { id: 'k:user:u1:orders', cells: ['user:u1:orders', 'ZSET', zUser('u1')] },
    { id: 'k:user:u2:orders', cells: ['user:u2:orders', 'ZSET', zUser('u2')] },
    { id: 'k:cat:ao:by_price', cells: ['cat:ao:by_price', 'ZSET', zCat('ao')] },
    { id: 'k:cat:quan:by_price', cells: ['cat:quan:by_price', 'ZSET', zCat('quan')] },
    ...(s.extra.includes('idx')
      ? [{ id: 'k:product:p1:orders', cells: ['product:p1:orders', 'SET', `{${os.filter((o) => o.items.some(([p]) => p === 'p1')).map((o) => o.id).join(', ')}}`] }]
      : []),
  ];
  return (
    <div>
      <Tbl title="keyspace (một bảng băm trong RAM)" tone="net" head={['key', 'type', 'value']} widths={['30%', '12%', '58%']} rows={rows} hl={s.hl} bad={s.bad} />
      <div style={{ fontSize: 13, color: 'var(--muted)', lineHeight: 1.3 }}>
        Redis chỉ hiểu khoá. Không có WHERE trên giá trị; mọi "index" (ZSET, SET) là khoá do ứng dụng tự ghi.
      </div>
    </div>
  );
}

function docText(id: string, s: S): string[] {
  if (id === 'u1embed')
    return [
      '{ _id: "u1", name: "An",',
      '  orders: [',
      '    { _id: "o101", items: [...] },',
      '    { _id: "o103", items: [...] },',
      '    { _id: "o104", items: [...] },',
      '    ... mỗi đơn mới đẩy thêm',
      '  ] }',
      '',
      '← tăng mãi; trần 16 MB',
      '  mỗi document',
    ];
  if (id.startsWith('p')) {
    const p = P(id);
    return [
      `{ _id: "${p.id}",`,
      `  name: "${pname(s, p.id)}",`,
      `  category: "${p.cat}",`,
      `  price: ${p.price},`,
      '  attrs: {',
      '    size: ["S", "M", "L"]',
      '  } }',
    ];
  }
  const o = [...ORDERS, NEW_ORDER].find((x) => x.id === id)!;
  const lines = [`{ _id: "${o.id}",`, `  userId: "${o.user}",`, `  createdAt: "2026-${o.at}",`, `  total: ${o.total},`, '  items: ['];
  o.items.forEach(([p, q], i) => {
    lines.push(`    { productId: "${p}",`, `      name: "${P(p).name}",`, `      qty: ${q}, price: ${P(p).price} }${i === o.items.length - 1 ? ' ] }' : ','}`);
  });
  return lines;
}

function MongoStore({ s }: { s: S }) {
  const os = ordersOf(s);
  const danger = s.doc === 'u1embed';
  return (
    <div style={{ display: 'flex', gap: 10 }}>
      <div style={{ width: 352 }}>
        <Tbl
          title="db.orders (items nhúng bên trong)"
          tone="app"
          head={['_id', 'userId', 'createdAt', 'items']}
          widths={['17%', '17%', '22%', '44%']}
          rows={os.map((o) => ({ id: `o:${o.id}`, cells: [o.id, o.user, o.at, `[${o.items.map(([p, q]) => `${p}×${q}`).join(', ')}]`] }))}
          hl={s.hl}
          bad={s.bad}
        />
        <Tbl
          title="db.products (tham chiếu bằng productId)"
          tone="hw"
          head={['_id', 'name', 'category', 'price']}
          widths={['15%', '43%', '22%', '20%']}
          rows={PRODUCTS.map((p) => ({ id: `p:${p.id}`, cells: [p.id, pname(s, p.id), p.cat, p.price] }))}
          hl={s.hl}
          bad={s.bad}
        />
        <IdxList
          title="Index"
          hl={s.hl}
          items={[
            { id: 'x:id', text: '_id (mọi collection)' },
            { id: 'x:user', text: 'orders { userId: 1, createdAt: -1 }' },
            { id: 'x:cat', text: 'products { category: 1, price: 1 }' },
            ...(s.extra.includes('idx') ? [{ id: 'x:items', text: "+ orders { 'items.productId': 1 }" }] : []),
          ]}
        />
      </div>
      <div style={{ width: 240 }}>
        <div
          className={`tone-${danger ? 'danger' : 'dns'}`}
          style={{ border: '1.5px solid var(--tone)', background: 'var(--tone-bg)', borderRadius: 8, padding: '0 8px 4px', height: 312, overflow: 'hidden' }}
        >
          <div style={{ fontSize: 13.5, lineHeight: '20px' }}>{danger ? 'Anti-pattern: users nhúng orders' : 'Document (BSON)'}</div>
          {s.doc ? (
            <pre style={{ margin: 0, fontFamily: 'var(--mono)', fontSize: 10.5, lineHeight: '16px', whiteSpace: 'pre' }}>{docText(s.doc, s).join('\n')}</pre>
          ) : (
            <div style={{ fontSize: 13, color: 'var(--muted)' }}>(chưa mở document nào)</div>
          )}
        </div>
      </div>
    </div>
  );
}

interface CPart {
  pid: string;
  head: string;
  node: string;
  rows: { id: string; text: string }[];
}

function CTable({ name, pk, parts, s, foot }: { name: string; pk: string; parts: CPart[]; s: S; foot?: string }) {
  return (
    <div
      className="tone-kernel"
      style={{ border: '1.5px solid var(--tone)', background: 'var(--tone-bg)', borderRadius: 8, overflow: 'hidden', marginBottom: 6, padding: '0 6px 3px' }}
    >
      <div style={{ fontSize: 13.5, lineHeight: '18px', whiteSpace: 'nowrap' }}>{name}</div>
      <div style={{ fontFamily: 'var(--mono)', fontSize: 10, lineHeight: '14px', color: 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
        {pk}
      </div>
      {parts.map((p) => {
        const isBad = s.bad.includes(p.pid);
        const isHl = s.hl.includes(p.pid);
        return (
          <div
            key={p.pid}
            style={{
              marginTop: 2,
              borderRadius: 5,
              border: `1px solid ${isBad ? 'var(--c-danger)' : isHl ? 'var(--tone)' : 'color-mix(in srgb, var(--tone) 35%, transparent)'}`,
              background: isBad ? 'color-mix(in srgb, var(--c-danger) 20%, transparent)' : isHl ? 'color-mix(in srgb, var(--tone) 18%, transparent)' : 'transparent',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', fontFamily: 'var(--mono)', fontSize: 10.5, lineHeight: '16px', padding: '0 5px', fontWeight: 700 }}>
              <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.head}</span>
              <span style={{ whiteSpace: 'nowrap', color: 'var(--c-dns)' }}>node {p.node}</span>
            </div>
            {p.rows.map((r) => (
              <div
                key={r.id}
                style={{
                  fontFamily: 'var(--mono)',
                  fontSize: 10.5,
                  lineHeight: '15px',
                  padding: '0 5px 0 14px',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  fontWeight: s.hl.includes(r.id) ? 700 : 400,
                  background: s.hl.includes(r.id) ? 'color-mix(in srgb, var(--c-ok) 30%, transparent)' : 'transparent',
                }}
              >
                {r.text}
              </div>
            ))}
          </div>
        );
      })}
      {foot && <div style={{ fontSize: 12, color: 'var(--muted)', lineHeight: '16px' }}>{foot}</div>}
    </div>
  );
}

function CassandraStore({ s }: { s: S }) {
  const os = ordersOf(s);
  const itemsParts: CPart[] = os.map((o) => ({
    pid: `P:items:${o.id}`,
    head: `${o.id} │ static: ${o.user} ${o.at} ${o.total}`,
    node: NODE[o.id],
    rows: o.items
      .slice()
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([p, q]) => ({ id: `r:items:${o.id}:${p}`, text: `${p} · ${P(p).name} · ${q} × ${P(p).price}` })),
  }));
  const userParts: CPart[] = USERS.map((u) => ({
    pid: `P:user:${u.id}`,
    head: `user_id = ${u.id}`,
    node: NODE[u.id],
    rows: os
      .filter((o) => o.user === u.id)
      .sort((a, b) => b.at.localeCompare(a.at))
      .map((o) => ({ id: `r:user:${u.id}:${o.id}`, text: `${o.at} · ${o.id} · ${o.total}` })),
  }));
  const catParts: CPart[] = ['ao', 'quan'].map((c) => ({
    pid: `P:cat:${c}`,
    head: `category = ${c}`,
    node: NODE[c],
    rows: PRODUCTS.filter((p) => p.cat === c)
      .sort((a, b) => a.price - b.price)
      .map((p) => ({ id: `r:cat:${c}:${p.id}`, text: `${p.price} · ${p.id} · ${pname(s, p.id)}` })),
  }));
  const prodParts: CPart[] = [
    {
      pid: 'P:prod:p1',
      head: 'product_id = p1',
      node: NODE.p1,
      rows: os.filter((o) => o.items.some(([p]) => p === 'p1')).map((o) => ({ id: `r:prod:p1:${o.id}`, text: `${o.at} · ${o.id}` })),
    },
  ];
  return (
    <div style={{ display: 'flex', gap: 10 }}>
      <div style={{ width: 300 }}>
        <CTable name="order_items_by_order" pk="PRIMARY KEY ((order_id), product_id)" parts={itemsParts} s={s} />
        <CTable name="products_by_category" pk="PRIMARY KEY ((category), price, product_id)" parts={catParts} s={s} />
      </div>
      <div style={{ width: 292 }}>
        <CTable name="orders_by_user" pk="PK ((user_id), created_at DESC, order_id)" parts={userParts} s={s} />
        {s.extra.includes('idx') ? (
          <CTable name="+ orders_by_product" pk="PK ((product_id), created_at, order_id)" parts={prodParts} s={s} foot="p2, p3, p4: mỗi sản phẩm một partition" />
        ) : (
          <div style={{ fontSize: 13, color: 'var(--muted)', lineHeight: 1.35, padding: '4px 2px' }}>
            Mỗi khung con là một <b>partition</b>: nằm trọn trên một node (thực tế 3 bản sao), các hàng bên trong đã sắp theo clustering key.
          </div>
        )}
      </div>
    </div>
  );
}

const ST_STYLE: Record<St, { c: string; t: string }> = {
  idle: { c: 'var(--line-2)', t: '·' },
  ok: { c: 'var(--c-ok)', t: '✓' },
  warn: { c: 'var(--c-kernel)', t: '!' },
  bad: { c: 'var(--c-danger)', t: '✗' },
};

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const store = parseStore(inputs);
  const acc = parseAccess(inputs);
  return (
    <Stage label="Mô hình dữ liệu NoSQL">
      <Label x={20} y={30} size={18} weight={700}>
        {STORE_NAME[store]}
      </Label>
      <Label x={940} y={30} size={14} anchor="end" tone="muted">
        truy vấn chính: {ACC_NAME[acc]}
      </Label>

      {/* Danh sách truy vấn */}
      <Box x={20} y={48} w={280} h={160} title="Truy vấn ứng dụng cần" tone="app" />
      <Html x={28} y={78} w={264} h={124}>
        <div style={{ fontSize: 14 }}>
          {Q_LABEL.map((q, i) => {
            const st = ST_STYLE[s.score[i]];
            const on = s.qs.includes(i);
            return (
              <div
                key={i}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  lineHeight: '21px',
                  marginBottom: 2,
                  padding: '0 4px',
                  borderRadius: 6,
                  background: on ? 'color-mix(in srgb, var(--c-app) 20%, transparent)' : 'transparent',
                  fontWeight: on ? 700 : 400,
                }}
              >
                <span
                  style={{
                    display: 'inline-block',
                    width: 18,
                    textAlign: 'center',
                    borderRadius: 9,
                    border: `1.5px solid ${st.c}`,
                    color: st.c,
                    fontFamily: 'var(--mono)',
                    fontSize: 11,
                    lineHeight: '15px',
                    flex: 'none',
                  }}
                >
                  {st.t}
                </span>
                <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {i + 1}. {q}
                  {i === ACC_I[acc] && <span style={{ color: 'var(--muted)', fontWeight: 400 }}> (chính)</span>}
                  {i === 3 && <span style={{ color: 'var(--muted)', fontWeight: 400 }}> (mới)</span>}
                </span>
              </div>
            );
          })}
        </div>
      </Html>

      {/* Lệnh */}
      <Box x={20} y={218} w={280} h={250} title="Lệnh gửi tới database" tone="kernel" />
      <Html x={28} y={248} w={264} h={214}>
        <div>
          {s.cmd.length ? (
            <pre
              style={{
                margin: 0,
                fontFamily: 'var(--mono)',
                fontSize: 11,
                lineHeight: '16px',
                whiteSpace: 'pre-wrap',
                overflowWrap: 'anywhere',
              }}
            >
              {s.cmd.join('\n')}
            </pre>
          ) : (
            <div style={{ color: 'var(--muted)', fontSize: 14 }}>(chưa có lệnh)</div>
          )}
          {s.stats && <div style={{ fontSize: 13, color: 'var(--c-kernel)', marginTop: 6, lineHeight: 1.25 }}>{s.stats}</div>}
          {s.result.length > 0 && (
            <div
              className={`tone-${s.resultTone}`}
              style={{ marginTop: 6, border: '1.5px solid var(--tone)', background: 'var(--tone-bg)', borderRadius: 6, padding: '2px 6px' }}
            >
              {s.result.map((l, i) => (
                <div key={i} style={{ fontFamily: 'var(--mono)', fontSize: 11, lineHeight: '16px', whiteSpace: 'pre', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {l}
                </div>
              ))}
            </div>
          )}
        </div>
      </Html>

      {/* Kho dữ liệu */}
      <Box
        x={316}
        y={48}
        w={624}
        h={420}
        title={{ sql: 'PostgreSQL', redis: 'Redis', mongo: 'MongoDB', cassandra: 'Cassandra' }[store]}
        sub={STORE_SUB[store]}
        tone={store === 'sql' ? 'hw' : store === 'redis' ? 'net' : store === 'mongo' ? 'dns' : 'kernel'}
      />
      <Html x={326} y={98} w={606} h={364}>
        {store === 'sql' ? <SqlStore s={s} /> : store === 'redis' ? <RedisStore s={s} /> : store === 'mongo' ? <MongoStore s={s} /> : <CassandraStore s={s} />}
      </Html>

      {/* Thông điệp */}
      <Html x={20} y={478} w={920} h={54}>
        <div className={`minitable tone-${s.msgTone}`} style={{ padding: '5px 12px', fontSize: 14, lineHeight: 1.35 }}>
          {s.msg || 'Bấm ▶ để bắt đầu.'}
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao có NoSQL?</h2>
      <p>
        Database quan hệ được thiết kế cho một máy: dữ liệu chuẩn hoá, JOIN lúc đọc, transaction ACID trên nhiều bảng. Khi một công ty cần ghi
        hàng triệu sự kiện mỗi giây, chạy trên hàng trăm máy ở nhiều data center, hai thứ đắt nhất lại chính là JOIN và transaction{' '}
        <i>giữa các máy</i>. Các hệ NoSQL (Dynamo, Bigtable, rồi Cassandra, MongoDB, Redis…) chọn bỏ bớt hai thứ đó để đổi lấy khả năng chia
        dữ liệu ra nhiều máy dễ dàng, độ trễ thấp và mô hình dữ liệu gần với code hơn.
      </p>
      <p>
        "NoSQL" không phải một công nghệ mà là nhiều họ khác nhau. Thiết kế theo access pattern thường giúp tránh JOIN qua nhiều node,
        nhưng không có luật mọi NoSQL đều không JOIN: MongoDB có <code>$lookup</code> và transaction nhiều document. Cần xem tính năng và
        giới hạn cụ thể của engine thay vì suy từ nhãn NoSQL.
      </p>

      <h2>Tư duy ngược: thiết kế theo truy vấn</h2>
      <ol>
        <li>
          <b>Liệt kê access pattern</b> trước, kèm tần suất và yêu cầu độ trễ: "chi tiết đơn theo id (nhiều nhất)", "20 đơn gần nhất của user",
          "sản phẩm trong danh mục theo giá".
        </li>
        <li>
          <b>Với mỗi truy vấn, chọn khoá</b> để nó thành một lần tra khoá hoặc một lần đọc đoạn liên tiếp: khoá Redis, <code>_id</code>/index
          MongoDB, partition key + clustering key Cassandra.
        </li>
        <li>
          <b>Chép dữ liệu</b> vào mọi cấu trúc cần nó (denormalization) và viết rõ đường ghi: tạo đơn thì ghi những chỗ nào.
        </li>
        <li>
          <b>Kiểm tra kích thước</b>: partition/document lớn nhất là bao nhiêu sau 3 năm? Có khoá nào nhận phần lớn traffic không?
        </li>
      </ol>
      <p>
        Database quan hệ cũng có "theo truy vấn", nhưng chỉ ở <i>index</i>, và index thì database tự duy trì. Ở NoSQL, "index" thường là dữ liệu
        do ứng dụng tự ghi và tự giữ đồng bộ.
      </p>

      <h2>Bốn họ, cùng một miền dữ liệu</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Quan hệ (Postgres)</th>
            <th>Key-value (Redis)</th>
            <th>Document (MongoDB)</th>
            <th>Wide-column (Cassandra)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Đơn vị dữ liệu</td>
            <td>Hàng trong bảng</td>
            <td>Khoá → giá trị (string, hash, zset…)</td>
            <td>Document JSON/BSON</td>
            <td>Partition chứa các hàng đã sắp</td>
          </tr>
          <tr>
            <td>Tra cứu theo</td>
            <td>Bất kỳ cột nào (có index thì nhanh)</td>
            <td>Chỉ khoá</td>
            <td>Bất kỳ trường nào, có secondary index</td>
            <td>Partition key (+ khoảng trên clustering key)</td>
          </tr>
          <tr>
            <td>JOIN</td>
            <td>Có, tối ưu tốt</td>
            <td>Không</td>
            <td>$lookup (đắt, tránh ở đường nóng)</td>
            <td>Không</td>
          </tr>
          <tr>
            <td>Transaction</td>
            <td>ACID nhiều bảng</td>
            <td>MULTI/EXEC, Lua (không rollback)</td>
            <td>Một document: luôn; nhiều document: từ 4.0</td>
            <td>Một partition; LWT (Paxos) cho điều kiện</td>
          </tr>
          <tr>
            <td>Câu hỏi mới</td>
            <td>Thêm index</td>
            <td>Cấu trúc mới + backfill</td>
            <td>Thêm index (thường đủ)</td>
            <td>Bảng mới + backfill</td>
          </tr>
          <tr>
            <td>Mở rộng ghi</td>
            <td>Khó (sharding thủ công / Citus)</td>
            <td>Cluster theo hash slot, giới hạn RAM</td>
            <td>Sharding theo shard key</td>
            <td>Gần tuyến tính, nhiều DC</td>
          </tr>
        </tbody>
      </table>

      <h2>MongoDB: nhúng (embed) hay tham chiếu (reference)?</h2>
      <ul>
        <li>
          <b>Nhúng</b> khi: luôn đọc cùng nhau, số lượng có giới hạn, thuộc về cha (đơn và dòng hàng, user và vài địa chỉ giao hàng). Lợi
          thêm: ghi một document là nguyên tử.
        </li>
        <li>
          <b>Tham chiếu</b> khi: dùng chung bởi nhiều cha (sản phẩm), thay đổi độc lập, hoặc tăng không giới hạn (đơn của user, bình luận của
          bài viết nổi tiếng). Phía "nhiều" giữ id của phía "một" và đánh index.
        </li>
        <li>
          Mẫu lai: <i>subset pattern</i> (nhúng 10 bình luận mới nhất, phần còn lại ở collection riêng), <i>extended reference</i> (nhúng vài
          trường hay dùng của đối tượng tham chiếu, ví dụ tên sản phẩm), <i>bucket pattern</i> (gom dữ liệu chuỗi thời gian theo giờ).
        </li>
        <li>
          Giới hạn cứng: 16 MB mỗi document. Giới hạn mềm quan trọng hơn: document to thì mỗi lần đọc/ghi đều tốn RAM, băng thông và cache.
        </li>
      </ul>

      <h2>Cassandra: chọn partition key và clustering key</h2>
      <ul>
        <li>
          <b>Partition key</b> quyết định tập replica; truy vấn chính nên có đủ partition key để đi thẳng tới dữ liệu. Truy vấn theo index
          (như SAI), token range hoặc filtering có quy tắc và chi phí khác. Key cần đủ phân tán, đồng thời tránh một partition quá nóng/lớn.
        </li>
        <li>
          <b>Clustering key</b> quyết định thứ tự hàng trong partition, cho phép lọc khoảng và <code>LIMIT</code> rẻ. Thứ tự là cố định lúc tạo
          bảng.
        </li>
        <li>
          <b>Kích thước partition</b>: nên giữ ở mức vài chục MB, vài trăm nghìn hàng trở xuống (con số hay được khuyên là dưới ~100 MB). Dữ
          liệu tăng theo thời gian thì thêm bucket: <code>((user_id, month), created_at)</code>.
        </li>
        <li>
          Clustering key không UPDATE được: đổi giá trị (ví dụ price trong <code>products_by_category</code>) phải DELETE + INSERT, để lại
          tombstone.
        </li>
        <li>DynamoDB dùng cùng ý tưởng: partition key + sort key, GSI cho truy vấn phụ, single-table design.</li>
      </ul>

      <h2>Redis: thiết kế khoá</h2>
      <ul>
        <li>
          Tên khoá có cấu trúc <code>loại:id[:thuộc tính]</code>, ví dụ <code>order:o101</code>, <code>user:u1:orders</code>. Đặt TTL cho mọi
          thứ là cache.
        </li>
        <li>
          Chọn đúng kiểu: HASH cho object, ZSET cho danh sách có thứ tự (timeline, bảng xếp hạng), SET cho quan hệ thành viên, STREAM cho log
          sự kiện.
        </li>
        <li>
          Cluster: các khoá cần thao tác cùng nhau (MULTI, Lua, MGET) phải cùng hash slot, dùng hash tag <code>{'{u1}'}</code> trong tên khoá.
        </li>
      </ul>

      <h2>Denormalization và cái giá của nó</h2>
      <ul>
        <li>
          <b>Write amplification</b>: một đơn mới ghi vào N cấu trúc. Thêm một access pattern là thêm một chỗ ghi cho mọi lần tạo đơn.
        </li>
        <li>
          <b>Nhất quán giữa các bản sao</b>: không có transaction bao trùm, nên có lúc bản này đã có, bản kia chưa. Thiết kế UI và nghiệp vụ
          chịu được trạng thái tạm lệch, hoặc dùng một nguồn sự thật và đẩy thay đổi đi bằng <a href="#/lesson/cdc">CDC</a> /{' '}
          <a href="#/lesson/transactional-outbox">outbox</a>.
        </li>
        <li>
          <b>Backfill</b>: mỗi cấu trúc mới phải đổ dữ liệu cũ vào, trong khi ghi mới vẫn đang chạy. Cần job có thể chạy lại (idempotent).
        </li>
        <li>
          <b>Snapshot vs bản sao sống</b>: tên/giá sản phẩm trong đơn là <i>ảnh chụp</i> (không bao giờ sửa, đúng nghiệp vụ). Tên trong giỏ hàng
          là bản sao <i>sống</i> (phải cập nhật). Phân biệt rõ hai loại trước khi chép.
        </li>
      </ul>

      <h2>Khi nào chọn NoSQL, khi nào ở lại Postgres?</h2>
      <p>
        Mặc định hợp lý cho phần lớn sản phẩm là Postgres (hoặc MySQL): dữ liệu có quan hệ, câu hỏi còn thay đổi, cần transaction. Postgres còn
        có <code>JSONB</code> + index GIN cho phần dữ liệu bán cấu trúc, nên "schema linh hoạt" một mình không phải lý do đủ để đổi database.
      </p>
      <ul>
        <li>
          <b>Redis</b>: cache, session, rate limit, bộ đếm, bảng xếp hạng, khoá phân tán, hàng đợi nhẹ. Thường đi <i>kèm</i> database chính.
        </li>
        <li>
          <b>MongoDB</b>: dữ liệu dạng cây đọc theo cụm, thuộc tính đa dạng (catalog, CMS, hồ sơ), team muốn schema đi theo code và cần
          sharding sẵn có.
        </li>
        <li>
          <b>Cassandra / ScyllaDB / DynamoDB</b>: ghi rất lớn và liên tục (IoT, log, tin nhắn, timeline), truy vấn biết trước và ổn định, cần
          chạy nhiều region, chấp nhận nhất quán điều chỉnh được.
        </li>
        <li>
          <b>Không nên</b> chọn NoSQL chỉ vì "nghe nói nhanh hơn": với dữ liệu vài trăm GB, một Postgres có index đúng nhanh hơn và rẻ hơn nhiều
          so với một cụm phân tán thiết kế sai.
        </li>
      </ul>

      <h2>Góc senior</h2>
      <ul>
        <li>
          Câu hỏi đúng không phải "SQL hay NoSQL" mà là "<b>access pattern nào, quy mô bao nhiêu, nhất quán cần đến đâu</b>". Nhiều hệ thống lớn
          dùng cả hai: Postgres là nguồn sự thật, Redis làm cache, Elasticsearch cho tìm kiếm, Cassandra cho dữ liệu sự kiện khối lượng lớn,
          đồng bộ bằng CDC (polyglot persistence).
        </li>
        <li>
          Mô hình NoSQL "đóng băng" giả định về truy vấn. Trước khi chọn, hãy hỏi product: 12 tháng tới có thêm báo cáo, bộ lọc, màn hình quản
          trị nào không? Mỗi cái là một bảng/cấu trúc mới. Báo cáo ad-hoc thường nên đẩy sang kho phân tích (data warehouse) thay vì hỏi thẳng
          Cassandra.
        </li>
        <li>
          Partition key / shard key là quyết định gần như không đảo ngược: đổi nghĩa là chép toàn bộ dữ liệu sang bảng/cluster mới. Đầu tư thời
          gian ở đây nhiều hơn bất kỳ chỗ nào khác.
        </li>
        <li>
          Ước lượng trước: số partition, partition lớn nhất, phân phối truy cập (luật 80/20 có biến một khoá thành nóng không?), chi phí ghi
          khuếch đại. Một bảng tính đơn giản tiết kiệm nhiều tháng sửa sai.
        </li>
        <li>
          Đọc <a href="#/lesson/sharding">Sharding</a>, <a href="#/lesson/consistent-hashing">Consistent hashing</a>,{' '}
          <a href="#/lesson/lsm-tree">LSM tree</a> và <a href="#/lesson/cap-consistency">CAP</a> để hiểu vì sao các lựa chọn trên tồn tại.
        </li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Thiết kế NoSQL như SQL</b>: tạo collection/bảng theo thực thể rồi "JOIN" trong code bằng vòng lặp. Kết quả là N+1 qua mạng, chậm
          hơn cả SQL.
        </li>
        <li>
          <b>Hot partition / hot key</b>: partition key ít giá trị (category, status, ngày) hoặc một khoá Redis cực nóng (sản phẩm flash sale).
          Một node cháy trong khi cả cụm rảnh. Chữa bằng bucket, chia nhỏ khoá, cache cục bộ.
        </li>
        <li>
          <b>Partition/document không giới hạn</b>: <code>((user_id))</code> cho dữ liệu tăng mãi, mảng nhúng tăng mãi. Chạy tốt lúc demo, sập
          sau một năm (đọc chậm, compaction nặng, chạm 16 MB).
        </li>
        <li>
          <b>ALLOW FILTERING</b> không có giới hạn rõ: có thể quét rất nhiều partition; ngay trong một partition cũng có thể đọc rất nhiều
          hàng trước LIMIT. Nó không luôn quét toàn cụm. Đo số hàng/partition được đọc và cân nhắc bảng theo truy vấn hoặc index phù hợp.
        </li>
        <li>
          <b>KEYS *</b> trên Redis production: chặn server đơn luồng. Dùng <code>SCAN</code>, và tốt hơn nữa là đừng cần duyệt keyspace.
        </li>
        <li>
          <b>Quên một đường ghi</b>: job import, script sửa tay, consumer khác không cập nhật bản sao/index tự dựng. Gom logic ghi vào một chỗ
          (repository/service), hoặc dùng CDC để tự lan truyền.
        </li>
        <li>
          <b>Dùng secondary index của Cassandra như index SQL</b>: index cục bộ trên mỗi node, truy vấn vẫn phải hỏi nhiều node. Chỉ hợp cho
          cột có độ chọn lọc vừa phải, kết hợp với partition key.
        </li>
        <li>
          <b>Tin "schemaless" là không cần schema</b>: schema chuyển từ database sang code. Dùng JSON Schema validation của MongoDB và versioning
          cho document.
        </li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ol>
        <li>
          <b>Thiết kế bảng Cassandra cho "50 tin nhắn mới nhất của một cuộc hội thoại".</b> Partition key <code>(conversation_id, bucket)</code>{' '}
          với bucket theo tháng hoặc theo số lượng; clustering key <code>message_id</code> (timeuuid) DESC. Đọc một partition, LIMIT 50; nếu
          chưa đủ thì đọc bucket trước.
        </li>
        <li>
          <b>Khi nào nhúng, khi nào tham chiếu trong MongoDB?</b> Nhúng khi đọc cùng nhau, có giới hạn, cùng vòng đời; tham chiếu khi dùng chung,
          đổi độc lập hoặc không giới hạn.
        </li>
        <li>
          <b>Vì sao Cassandra có thể từ chối WHERE trên cột không phải khoá?</b> Khi không có access path bằng key/index phù hợp, truy vấn cần
          filtering với chi phí khó đoán. Index như SAI hỗ trợ thêm truy vấn; <code>ALLOW FILTERING</code> chỉ là cho phép lọc, không tối ưu nó.
        </li>
        <li>
          <b>Denormalize thì giữ nhất quán thế nào?</b> Một nguồn sự thật; cập nhật bản sao qua batch (cùng partition), outbox/CDC, job đối soát
          định kỳ; chấp nhận nhất quán cuối cùng ở chỗ nghiệp vụ cho phép.
        </li>
        <li>
          <b>Redis MULTI có giống transaction SQL không?</b> Không: không rollback, chỉ đảm bảo không bị chen ngang; cần điều kiện thì WATCH hoặc
          Lua; trong cluster các khoá phải cùng slot.
        </li>
        <li>
          <b>Hệ thống đang dùng Postgres, team muốn chuyển sang MongoDB "cho nhanh". Bạn hỏi gì?</b> Truy vấn nào chậm và vì sao (EXPLAIN)? Đã
          thử index, JSONB, replica, cache chưa? Có cần transaction nhiều bảng không? Chi phí migration và vận hành hai hệ?
        </li>
      </ol>

      <h2>Lệnh để tự quan sát</h2>
      <pre>
        <code>{`# Redis
redis-cli --bigkeys                 # khoá lớn nhất theo từng kiểu
redis-cli --hotkeys                 # khoá nóng (cần maxmemory-policy LFU)
redis-cli SCAN 0 MATCH 'order:*' COUNT 100    # duyệt từng đợt, KHÔNG dùng KEYS
redis-cli MEMORY USAGE order:o101
redis-cli OBJECT ENCODING user:u1:orders      # listpack hay skiplist
redis-cli SLOWLOG GET 10
redis-cli CLUSTER KEYSLOT 'order:{u1}:o101'   # khoá nằm slot nào

// MongoDB (mongosh)
db.orders.find({ userId: 'u1' }).sort({ createdAt: -1 }).explain('executionStats')
//   winningPlan.stage: IXSCAN / COLLSCAN, totalKeysExamined, totalDocsExamined, nReturned
db.orders.getIndexes()
Object.bsonsize(db.orders.findOne({ _id: 'o101' }))   // kích thước document (byte)
db.orders.aggregate([{ $indexStats: {} }])              // index nào có người dùng
db.setProfilingLevel(1, { slowms: 50 }); db.system.profile.find().sort({ ts: -1 }).limit(5)

-- Cassandra (cqlsh)
TRACING ON;
SELECT * FROM orders_by_user WHERE user_id = 'u1' LIMIT 10;   -- xem node nào, đọc bao nhiêu SSTable
CONSISTENCY QUORUM;

# nodetool
nodetool tablestats shop.orders_by_user      # "Compacted partition maximum bytes"
nodetool tablehistograms shop.orders_by_user # phân bố kích thước partition, độ trễ
nodetool getendpoints shop orders_by_user u1 # partition 'u1' nằm ở node nào`}</code>
      </pre>
      <p className="muted">
        Đơn giản hoá trong mô phỏng: dữ liệu vài hàng, mỗi partition Cassandra vẽ trên một node (thực tế RF = 3), Redis lưu đơn dạng chuỗi JSON,
        thời gian rút gọn thành tháng-ngày. Hành vi được mô tả (lỗi ALLOW FILTERING, MULTI không rollback, giới hạn 16 MB, multikey index) là
        hành vi thật của các hệ thống.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'nosql-modeling',
  section: 'db',
  order: 518,
  level: 'Senior',
  title: 'NoSQL: key-value, document & wide-column',
  short: 'NoSQL',
  summary: 'Mô hình dữ liệu theo truy vấn thay vì theo bảng: Redis, MongoDB, Cassandra, và khi nào chọn NoSQL.',
  code: [
    { name: 'relational.sql', lang: 'sql', source: SQL, caption: 'PostgreSQL: chuẩn hoá, JOIN lúc đọc' },
    { name: 'redis-mongo', lang: 'go', source: '', variants: KV, caption: 'Redis và MongoDB gọi từ code ứng dụng' },
    { name: 'cassandra.cql', lang: 'text', source: CQL, caption: 'Cassandra: một bảng cho mỗi truy vấn' },
  ],
  inputs: [
    {
      key: 'store',
      label: 'Kho dữ liệu',
      type: 'select',
      options: [
        { value: 'sql', label: 'PostgreSQL (quan hệ, để so sánh)' },
        { value: 'redis', label: 'Redis (key-value)' },
        { value: 'mongo', label: 'MongoDB (document)' },
        { value: 'cassandra', label: 'Cassandra (wide-column)' },
      ],
    },
    {
      key: 'access',
      label: 'Truy vấn chính',
      type: 'select',
      options: [
        { value: 'order', label: 'Chi tiết đơn theo id' },
        { value: 'user_orders', label: 'Đơn của một user, mới nhất trước' },
        { value: 'category', label: 'Sản phẩm trong danh mục, theo giá' },
      ],
    },
  ],
  defaults: { store: 'cassandra', access: 'user_orders' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Truy vấn / dữ liệu đơn hàng' },
    { tone: 'kernel', label: 'Lệnh gửi DB / Cassandra partition' },
    { tone: 'dns', label: 'Index / document / node' },
    { tone: 'ok', label: 'Phục vụ tốt (✓)' },
    { tone: 'danger', label: 'Quét toàn bộ / bị từ chối (✗)' },
  ],
};

export default lesson;
