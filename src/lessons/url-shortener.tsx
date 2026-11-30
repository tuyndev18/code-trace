import type { CSSProperties, ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, MiniTable, Packet, Pill, Slots, Stage, Wire, textWidth, type PacketLayer } from '../viz/primitives';

/* ---------------- Code hiển thị ---------------- */

const ESTIMATE: CodeFile['variants'] = {
  go: {
    file: 'estimate.go',
    source: `// estimate.go: ước lượng nhanh "trên mặt sau phong bì" (go run estimate.go)
func main() {
	const linksPerMonth = 100_000_000 // đề bài: 100 triệu link mới/tháng «write»
	const secPerMonth = 30 * 24 * 3600 // ≈ 2.6 triệu giây «write»
	writeQPS := float64(linksPerMonth) / secPerMonth // ≈ 39 link/s «write»
	peakWrite := writeQPS * 3 // giờ cao điểm ≈ 116/s «write»

	const readRatio = 100 // mỗi link được bấm ~100 lần «read»
	readQPS := writeQPS * readRatio // ≈ 3,900 redirect/s «read»
	peakRead := readQPS * 3 // ≈ 11,600/s «read»

	const years = 5 «storage»
	const linksTotal = linksPerMonth * 12 * years // 6 tỉ link «storage»
	const bytesPerLink = 500 // url ~200 B + code + metadata + index «storage»
	storage := float64(linksTotal * bytesPerLink) // ≈ 3 TB (chưa nhân bản) «storage»
	fmt.Println(math.Pow(62, 6) < linksTotal*10, linksTotal*10 < math.Pow(62, 7)) // 7 ký tự base62 ≈ 3.5 nghìn tỉ mã «storage»

	readsPerDay := readQPS * 86400 // ≈ 333 triệu redirect/ngày «cache»
	cacheBytes := 0.2 * readsPerDay * bytesPerLink // 80/20 → ≈ 33 GB RAM «cache»
	bandwidth := readQPS * bytesPerLink // ≈ 2 MB/s: không đáng lo «cache»
	fmt.Printf("write %.0f/s (peak %.0f) · read %.0f/s (peak %.0f)\\n", writeQPS, peakWrite, readQPS, peakRead)
	fmt.Printf("storage %.1f TB · cache %.0f GB · bw %.1f MB/s\\n", storage/1e12, cacheBytes/1e9, bandwidth/1e6)
}
`,
  },
  node: {
    file: 'estimate.ts',
    source: `// estimate.ts: ước lượng nhanh "trên mặt sau phong bì" (npx tsx estimate.ts)
const linksPerMonth = 100_000_000; // đề bài: 100 triệu link mới/tháng «write»
const secPerMonth = 30 * 24 * 3600; // ≈ 2.6 triệu giây «write»
const writeQps = linksPerMonth / secPerMonth; // ≈ 39 link/s «write»
const peakWrite = writeQps * 3; // giờ cao điểm ≈ 116/s «write»

const readRatio = 100; // mỗi link được bấm ~100 lần «read»
const readQps = writeQps * readRatio; // ≈ 3,900 redirect/s «read»
const peakRead = readQps * 3; // ≈ 11,600/s «read»

const years = 5; «storage»
const linksTotal = linksPerMonth * 12 * years; // 6 tỉ link «storage»
const bytesPerLink = 500; // url ~200 B + code + metadata + index «storage»
const storage = linksTotal * bytesPerLink; // ≈ 3 TB (chưa nhân bản) «storage»
console.assert(62 ** 6 < linksTotal * 10 && linksTotal * 10 < 62 ** 7); // 7 ký tự base62 ≈ 3.5 nghìn tỉ mã «storage»

const readsPerDay = readQps * 86400; // ≈ 333 triệu redirect/ngày «cache»
const cacheBytes = 0.2 * readsPerDay * bytesPerLink; // 80/20 → ≈ 33 GB RAM «cache»
const bandwidth = readQps * bytesPerLink; // ≈ 2 MB/s: không đáng lo «cache»
console.table({ writeQps, peakWrite, readQps, peakRead, storage, cacheBytes, bandwidth });
`,
  },
  java: {
    file: 'Estimate.java',
    source: `// Estimate.java: ước lượng nhanh "trên mặt sau phong bì" (java -ea Estimate.java)
public class Estimate {
  public static void main(String[] args) {
    long linksPerMonth = 100_000_000L; // đề bài: 100 triệu link mới/tháng «write»
    long secPerMonth = 30 * 24 * 3600; // ≈ 2.6 triệu giây «write»
    double writeQps = (double) linksPerMonth / secPerMonth; // ≈ 39 link/s «write»
    double peakWrite = writeQps * 3; // giờ cao điểm ≈ 116/s «write»

    int readRatio = 100; // mỗi link được bấm ~100 lần «read»
    double readQps = writeQps * readRatio; // ≈ 3,900 redirect/s «read»
    double peakRead = readQps * 3; // ≈ 11,600/s «read»

    int years = 5; «storage»
    long linksTotal = linksPerMonth * 12 * years; // 6 tỉ link «storage»
    int bytesPerLink = 500; // url ~200 B + code + metadata + index «storage»
    long storage = linksTotal * bytesPerLink; // ≈ 3 TB (chưa nhân bản) «storage»
    assert Math.pow(62, 6) < linksTotal * 10 && linksTotal * 10 < Math.pow(62, 7); // 7 ký tự base62 ≈ 3.5 nghìn tỉ mã «storage»

    double readsPerDay = readQps * 86400; // ≈ 333 triệu redirect/ngày «cache»
    double cacheBytes = 0.2 * readsPerDay * bytesPerLink; // 80/20 → ≈ 33 GB RAM «cache»
    double bandwidth = readQps * bytesPerLink; // ≈ 2 MB/s: không đáng lo «cache»
    System.out.printf("write %.0f/s (peak %.0f) · read %.0f/s (peak %.0f)%n", writeQps, peakWrite, readQps, peakRead);
    System.out.printf("storage %.1f TB · cache %.0f GB · bw %.1f MB/s%n", storage / 1e12, cacheBytes / 1e9, bandwidth / 1e6);
  }
}
`,
  },
  csharp: {
    file: 'Estimate.cs',
    source: `// Estimate.cs: ước lượng nhanh "trên mặt sau phong bì" (dotnet run)
const long linksPerMonth = 100_000_000; // đề bài: 100 triệu link mới/tháng «write»
const double secPerMonth = 30 * 24 * 3600; // ≈ 2.6 triệu giây «write»
var writeQps = linksPerMonth / secPerMonth; // ≈ 39 link/s «write»
var peakWrite = writeQps * 3; // giờ cao điểm ≈ 116/s «write»

const int readRatio = 100; // mỗi link được bấm ~100 lần «read»
var readQps = writeQps * readRatio; // ≈ 3,900 redirect/s «read»
var peakRead = readQps * 3; // ≈ 11,600/s «read»

const int years = 5; «storage»
const long linksTotal = linksPerMonth * 12 * years; // 6 tỉ link «storage»
const int bytesPerLink = 500; // url ~200 B + code + metadata + index «storage»
const long storage = linksTotal * bytesPerLink; // ≈ 3 TB (chưa nhân bản) «storage»
Debug.Assert(Math.Pow(62, 6) < linksTotal * 10 && linksTotal * 10 < Math.Pow(62, 7)); // 7 ký tự base62 ≈ 3.5 nghìn tỉ mã «storage»

var readsPerDay = readQps * 86400; // ≈ 333 triệu redirect/ngày «cache»
var cacheBytes = 0.2 * readsPerDay * bytesPerLink; // 80/20 → ≈ 33 GB RAM «cache»
var bandwidth = readQps * bytesPerLink; // ≈ 2 MB/s: không đáng lo «cache»
Console.WriteLine($"write {writeQps:F0}/s (peak {peakWrite:F0}) · read {readQps:F0}/s (peak {peakRead:F0})");
Console.WriteLine($"storage {storage / 1e12:F1} TB · cache {cacheBytes / 1e9:F0} GB · bw {bandwidth / 1e6:F1} MB/s");
`,
  },
  rust: {
    file: 'estimate.rs',
    source: `// estimate.rs: ước lượng nhanh "trên mặt sau phong bì" (cargo run)
fn main() {
    let links_per_month = 100_000_000.0; // đề bài: 100 triệu link mới/tháng «write»
    let sec_per_month = (30 * 24 * 3600) as f64; // ≈ 2.6 triệu giây «write»
    let write_qps = links_per_month / sec_per_month; // ≈ 39 link/s «write»
    let peak_write = write_qps * 3.0; // giờ cao điểm ≈ 116/s «write»

    let read_ratio = 100.0; // mỗi link được bấm ~100 lần «read»
    let read_qps = write_qps * read_ratio; // ≈ 3,900 redirect/s «read»
    let peak_read = read_qps * 3.0; // ≈ 11,600/s «read»

    let years = 5.0; «storage»
    let links_total = links_per_month * 12.0 * years; // 6 tỉ link «storage»
    let bytes_per_link = 500.0; // url ~200 B + code + metadata + index «storage»
    let storage = links_total * bytes_per_link; // ≈ 3 TB (chưa nhân bản) «storage»
    assert!(62f64.powi(6) < links_total * 10.0 && links_total * 10.0 < 62f64.powi(7)); // 7 ký tự base62 ≈ 3.5 nghìn tỉ mã «storage»

    let reads_per_day = read_qps * 86_400.0; // ≈ 333 triệu redirect/ngày «cache»
    let cache_bytes = 0.2 * reads_per_day * bytes_per_link; // 80/20 → ≈ 33 GB RAM «cache»
    let bandwidth = read_qps * bytes_per_link; // ≈ 2 MB/s: không đáng lo «cache»
    println!("write {write_qps:.0}/s (peak {peak_write:.0}) · read {read_qps:.0}/s (peak {peak_read:.0})");
    println!("storage {:.1} TB · cache {:.0} GB · bw {:.1} MB/s", storage / 1e12, cache_bytes / 1e9, bandwidth / 1e6);
}
`,
  },
};

const API_TXT = `# ---------- API (REST, JSON) ----------
POST /api/v1/links                        tạo link ngắn
  Authorization: Bearer <api_key>         rate limit theo key
  body { "long_url": "https://...", "alias"?: "tet", "expire_at"?: "..." }
  201 { "code": "2crtgcn", "short_url": "https://s.vn/2crtgcn" }
  400 URL không hợp lệ · 409 alias đã có người dùng · 429 quá nhanh

GET /{code}                               đường nóng: redirect
  302 Found (hoặc 301)  Location: https://shop.vn/...
  404 mã không tồn tại hoặc đã hết hạn

GET /api/v1/links/{code}/stats            số click theo ngày

# ---------- Mô hình dữ liệu ----------
CREATE TABLE links (
  code        VARCHAR(7) PRIMARY KEY,     -- cũng là shard key
  long_url    TEXT        NOT NULL,
  user_id     BIGINT,
  created_at  TIMESTAMP   NOT NULL,
  expire_at   TIMESTAMP
);
-- đường nóng chỉ có MỘT truy vấn: SELECT long_url WHERE code = ?
-- không JOIN, không quét → hợp với KV store hoặc SQL chia shard

-- click ở kho phân tích (ClickHouse), không ở DB chính:
-- clicks_per_minute(code, minute, count)
`;

const SERVICE: CodeFile['variants'] = {
  go: {
    file: 'service.go',
    source: `// service.go: API server (stateless), net/http + go-redis + kafka-go «svc»
func createLink(w http.ResponseWriter, r *http.Request) { // POST /api/v1/links «create»
	longURL, err := validate(r) // URL hợp lệ? không phải spam? «validate»
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	save := saveWithID
	if strategy == "hash" {
		save = saveWithHash
	}
	code, err := save(r.Context(), longURL)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusCreated) «created»
	json.NewEncoder(w).Encode(map[string]string{"short_url": "https://s.vn/" + code}) «created»
}

// Cách A: base62 của một ID duy nhất → không bao giờ trùng «byid»
func saveWithID(ctx context.Context, longURL string) (string, error) { «byid»
	id := idGen.Next() // lấy từ khối ID đã xin sẵn / Snowflake «nextid»
	code := base62(id) // 125000000007 → "2crtgcn" «b62»
	return code, db.Shard(code).Insert(ctx, code, longURL) «insert»
}

// Cách B: băm URL, lấy 7 ký tự, trùng thì thêm muối rồi băm lại «hash»
func saveWithHash(ctx context.Context, longURL string) (string, error) { «hash»
	for salt := 0; salt < 5; salt++ { «retry»
		code := base62(hash(longURL + "#" + strconv.Itoa(salt)))[:7] «hashcode»
		ok, err := db.Shard(code).InsertIfAbsent(ctx, code, longURL) «ifabsent»
		if err != nil || ok { «retry»
			return code, err // ok=false: mã đã thuộc URL khác, thử muối khác «retry»
		}
	}
	return "", errors.New("quá nhiều va chạm")
}

func redirect(w http.ResponseWriter, r *http.Request) { // GET /{code} «redirect»
	code, ctx := r.PathValue("code"), r.Context()
	url, err := rdb.Get(ctx, "u:"+code).Result() // 1. cache (~1 ms) «cacheget»
	if err == redis.Nil {
		if url, err = db.Shard(code).Get(ctx, code); err != nil { // 2. cache miss → DB «dbget»
			http.NotFound(w, r)
			return
		}
		rdb.Set(ctx, "u:"+code, url, 24*time.Hour) // cache-aside, TTL 1 ngày «cacheset»
	}
	clicks.WriteMessages(ctx, kafka.Message{Key: []byte(code)}) // Writer{Async: true}: gửi đi, KHÔNG chờ «click»
	http.Redirect(w, r, url, redirectCode) // 301 hay 302 «respond»
}

// click-worker: gom lô rồi mới ghi «worker»
func clickWorker(ctx context.Context, rd *kafka.Reader) { «worker»
	for { «worker»
		batch := fetchBatch(ctx, rd, 500) // tối đa 500 click (FetchMessage lặp) «worker»
		olap.Increment(ctx, countBy(batch)) // 1 lần ghi cho 500 click «worker»
		rd.CommitMessages(ctx, batch...) // commit offset SAU khi ghi «worker»
	}
}
`,
  },
  node: {
    file: 'service.ts',
    source: `// service.ts: API server (stateless), express + ioredis + kafkajs «svc»
app.post("/api/v1/links", async (req, res) => { «create»
  const { longUrl } = validate(req.body); // URL hợp lệ? không phải spam? «validate»
  const code = STRATEGY === "id" ? await saveWithId(longUrl) : await saveWithHash(longUrl);
  res.status(201).json({ shortUrl: "https://s.vn/" + code }); «created»
});

// Cách A: base62 của một ID duy nhất → không bao giờ trùng «byid»
async function saveWithId(longUrl: string) { «byid»
  const id = await idGen.next(); // lấy từ khối ID đã xin sẵn / Snowflake «nextid»
  const code = base62(id); // 125000000007 → "2crtgcn" «b62»
  await db.shard(code).insert({ code, longUrl }); «insert»
  return code;
}

// Cách B: băm URL, lấy 7 ký tự, trùng thì thêm muối rồi băm lại «hash»
async function saveWithHash(longUrl: string) { «hash»
  for (let salt = 0; salt < 5; salt++) { «retry»
    const code = base62(hash(longUrl + "#" + salt)).slice(0, 7); «hashcode»
    const ok = await db.shard(code).insertIfAbsent({ code, longUrl }); «ifabsent»
    if (ok) return code; // false = mã đã thuộc URL khác «retry»
  }
  throw new Error("quá nhiều va chạm");
}

app.get("/:code", async (req, res) => { «redirect»
  const { code } = req.params;
  let url = await redis.get("u:" + code); // 1. cache (~1 ms) «cacheget»
  if (!url) {
    url = await db.shard(code).get(code); // 2. cache miss → DB «dbget»
    if (!url) return res.status(404).end();
    await redis.set("u:" + code, url, "EX", 86400); // cache-aside, TTL 1 ngày «cacheset»
  }
  void producer.send({ topic: "clicks", messages: [{ key: code, value: String(Date.now()) }] }); // 3. gửi đi, KHÔNG chờ «click»
  res.redirect(REDIRECT_CODE, url); // 301 hay 302 «respond»
});

// click-worker: gom lô rồi mới ghi «worker»
await consumer.run({ «worker»
  eachBatchAutoResolve: false, «worker»
  eachBatch: async ({ batch, resolveOffset }) => { «worker»
    await olap.increment(countBy(batch.messages)); // 1 lần ghi cho cả lô (~500 click) «worker»
    resolveOffset(batch.lastOffset()); // offset chỉ được commit SAU khi ghi «worker»
  },
});
`,
  },
  java: {
    file: 'LinkController.java',
    source: `// LinkController.java: API server (stateless), Spring Boot + Spring Data Redis + spring-kafka «svc»
@RestController
@RequiredArgsConstructor
class LinkController {
  private final StringRedisTemplate redis;
  private final ShardedLinkRepo db;
  private final IdGenerator idGen;
  private final KafkaTemplate<String, Long> kafka;
  private final OlapClient olap;

  @PostMapping("/api/v1/links") «create»
  ResponseEntity<Map<String, String>> createLink(@RequestBody @Valid CreateLink req) { // URL hợp lệ? không phải spam? «create,validate»
    String code = STRATEGY.equals("id") ? saveWithId(req.longUrl()) : saveWithHash(req.longUrl());
    return ResponseEntity.status(201).body(Map.of("shortUrl", "https://s.vn/" + code)); «created»
  }

  // Cách A: base62 của một ID duy nhất → không bao giờ trùng «byid»
  String saveWithId(String longUrl) { «byid»
    long id = idGen.next(); // lấy từ khối ID đã xin sẵn / Snowflake «nextid»
    String code = Base62.encode(id); // 125000000007 → "2crtgcn" «b62»
    db.shard(code).insert(code, longUrl); «insert»
    return code;
  }

  // Cách B: băm URL, lấy 7 ký tự, trùng thì thêm muối rồi băm lại «hash»
  String saveWithHash(String longUrl) { «hash»
    for (int salt = 0; salt < 5; salt++) { «retry»
      String code = Base62.encode(hash(longUrl + "#" + salt)).substring(0, 7); «hashcode»
      boolean ok = db.shard(code).insertIfAbsent(code, longUrl); «ifabsent»
      if (ok) return code; // false = mã đã thuộc URL khác «retry»
    }
    throw new IllegalStateException("quá nhiều va chạm");
  }

  @GetMapping("/{code}") «redirect»
  ResponseEntity<Void> redirect(@PathVariable String code) { «redirect»
    String url = redis.opsForValue().get("u:" + code); // 1. cache (~1 ms) «cacheget»
    if (url == null) {
      url = db.shard(code).get(code); // 2. cache miss → DB «dbget»
      if (url == null) return ResponseEntity.notFound().build();
      redis.opsForValue().set("u:" + code, url, Duration.ofDays(1)); // cache-aside, TTL 1 ngày «cacheset»
    }
    kafka.send("clicks", code, System.currentTimeMillis()); // 3. gửi đi, KHÔNG chờ (trả về future) «click»
    return ResponseEntity.status(REDIRECT_CODE).location(URI.create(url)).build(); // 301 hay 302 «respond»
  }

  // click-worker: gom lô rồi mới ghi (listener batch, ack thủ công) «worker»
  @KafkaListener(topics = "clicks", batch = "true", properties = "max.poll.records=500") «worker»
  void onClicks(List<ConsumerRecord<String, Long>> batch, Acknowledgment ack) { «worker»
    olap.increment(countBy(batch)); // 1 lần ghi cho 500 click «worker»
    ack.acknowledge(); // commit offset SAU khi ghi «worker»
  }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: API server (stateless), ASP.NET Core + StackExchange.Redis + Confluent.Kafka «svc»
// redis, db, idGen, producer, consumer, olap: lấy từ DI ở phần khởi tạo
app.MapPost("/api/v1/links", async (CreateLink req) => { «create»
    var longUrl = Validate(req); // URL hợp lệ? không phải spam? «validate»
    var code = Strategy == "id" ? await SaveWithId(longUrl) : await SaveWithHash(longUrl);
    return Results.Created($"https://s.vn/{code}", new { shortUrl = $"https://s.vn/{code}" }); «created»
});

// Cách A: base62 của một ID duy nhất → không bao giờ trùng «byid»
async Task<string> SaveWithId(string longUrl) { «byid»
    var id = await idGen.NextAsync(); // lấy từ khối ID đã xin sẵn / Snowflake «nextid»
    var code = Base62.Encode(id); // 125000000007 → "2crtgcn" «b62»
    await db.Shard(code).InsertAsync(code, longUrl); «insert»
    return code;
}

// Cách B: băm URL, lấy 7 ký tự, trùng thì thêm muối rồi băm lại «hash»
async Task<string> SaveWithHash(string longUrl) { «hash»
    for (var salt = 0; salt < 5; salt++) { «retry»
        var code = Base62.Encode(Hash($"{longUrl}#{salt}"))[..7]; «hashcode»
        var ok = await db.Shard(code).InsertIfAbsentAsync(code, longUrl); «ifabsent»
        if (ok) return code; // false = mã đã thuộc URL khác «retry»
    }
    throw new InvalidOperationException("quá nhiều va chạm");
}

app.MapGet("/{code}", async (string code) => { «redirect»
    string? url = await redis.StringGetAsync("u:" + code); // 1. cache (~1 ms) «cacheget»
    if (url is null) {
        url = await db.Shard(code).GetAsync(code); // 2. cache miss → DB «dbget»
        if (url is null) return Results.NotFound();
        await redis.StringSetAsync("u:" + code, url, TimeSpan.FromDays(1)); // cache-aside, TTL 1 ngày «cacheset»
    }
    producer.Produce("clicks", new Message<string, long> { Key = code, Value = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() }); // 3. gửi đi, KHÔNG chờ «click»
    return Results.Redirect(url, permanent: RedirectCode == 301); // 301 hay 302 «respond»
});

// click-worker: gom lô rồi mới ghi (EnableAutoCommit = false) «worker»
async Task ClickWorker(CancellationToken ct) { «worker»
    while (!ct.IsCancellationRequested) { «worker»
        var batch = ConsumeBatch(consumer, max: 500, TimeSpan.FromSeconds(1)); // gọi Consume() tới 500 lần «worker»
        await olap.IncrementAsync(CountBy(batch)); // 1 lần ghi cho 500 click «worker»
        consumer.Commit(); // commit offset SAU khi ghi «worker»
    }
}
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: API server (stateless), axum + redis-rs + rdkafka «svc»
async fn create_link(State(app): State<App>, Json(req): Json<CreateLink>) -> Result<(StatusCode, Json<Value>), AppError> { «create»
    let long_url = validate(&req)?; // URL hợp lệ? không phải spam? «validate»
    let code = if STRATEGY == "id" { save_with_id(&app, &long_url).await? } else { save_with_hash(&app, &long_url).await? };
    Ok((StatusCode::CREATED, Json(json!({ "short_url": format!("https://s.vn/{code}") })))) «created»
}

// Cách A: base62 của một ID duy nhất → không bao giờ trùng «byid»
async fn save_with_id(app: &App, long_url: &str) -> anyhow::Result<String> { «byid»
    let id = app.id_gen.next().await?; // lấy từ khối ID đã xin sẵn / Snowflake «nextid»
    let code = base62(id); // 125000000007 → "2crtgcn" «b62»
    app.db.shard(&code).insert(&code, long_url).await?; «insert»
    Ok(code)
}

// Cách B: băm URL, lấy 7 ký tự, trùng thì thêm muối rồi băm lại «hash»
async fn save_with_hash(app: &App, long_url: &str) -> anyhow::Result<String> { «hash»
    for salt in 0..5 { «retry»
        let code: String = base62(hash(&format!("{long_url}#{salt}"))).chars().take(7).collect(); «hashcode»
        let ok = app.db.shard(&code).insert_if_absent(&code, long_url).await?; «ifabsent»
        if ok { return Ok(code); } // false = mã đã thuộc URL khác «retry»
    }
    anyhow::bail!("quá nhiều va chạm")
}

async fn redirect(State(app): State<App>, Path(code): Path<String>) -> Result<Response, AppError> { «redirect»
    let mut rdb = app.redis.clone();
    let url = match rdb.get::<_, Option<String>>(format!("u:{code}")).await? { // 1. cache (~1 ms) «cacheget»
        Some(url) => url,
        None => {
            let Some(url) = app.db.shard(&code).get(&code).await? else { return Ok(StatusCode::NOT_FOUND.into_response()) }; // 2. cache miss → DB «dbget»
            let _: () = rdb.set_ex(format!("u:{code}"), &url, 86_400).await?; // cache-aside, TTL 1 ngày «cacheset»
            url
        }
    };
    let ts = now_ms().to_string();
    let _ = app.kafka.send_result(FutureRecord::to("clicks").key(&code).payload(&ts)); // 3. gửi đi, KHÔNG chờ «click»
    Ok((StatusCode::from_u16(REDIRECT_CODE)?, [(LOCATION, url)]).into_response()) // 301 hay 302 «respond»
}

// click-worker: gom lô rồi mới ghi «worker»
async fn click_worker(consumer: StreamConsumer, olap: Olap) -> anyhow::Result<()> { «worker»
    let mut stream = consumer.stream().ready_chunks(500); // tối đa 500 click mỗi lô «worker»
    while let Some(batch) = stream.next().await { «worker»
        olap.increment(count_by(&batch)).await?; // 1 lần ghi cho 500 click «worker»
        consumer.commit_consumer_state(CommitMode::Async)?; // commit offset SAU khi ghi «worker»
    }
    Ok(())
}
`,
  },
};

const SRC: Record<string, string> = { 'api.txt': API_TXT };

/** Tìm số dòng theo nội dung để không phải đếm tay. 'a..b' = khoảng từ dòng chứa a tới dòng chứa b. */
function at(file: string, ...needles: string[]): string {
  const lines = SRC[file].split('\n');
  const find = (n: string, from = 0) => {
    const i = lines.findIndex((l, k) => k >= from && l.includes(n));
    if (i < 0) throw new Error(`${file}: không thấy "${n}"`);
    return i + 1;
  };
  const parts = needles.map((n) => {
    if (!n.includes('..')) return String(find(n));
    const [a, b] = n.split('..');
    const x = find(a);
    return `${x}-${find(b, x - 1)}`;
  });
  return `${file}:${parts.join(',')}`;
}

/* ---------------- Số liệu (tính thật) ---------------- */

const ALPH = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
function base62(n: number) {
  let s = '';
  do {
    s = ALPH[n % 62] + s;
    n = Math.floor(n / 62);
  } while (n > 0);
  return s;
}
/** Hàm băm 53-bit nhỏ (cyrb53), đủ để minh hoạ "băm rồi cắt 7 ký tự". */
function hash53(str: string) {
  let h1 = 0xdeadbeef,
    h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}
const shardOf = (code: string) => 's' + (hash53('shard:' + code) % 4);

const LONG_URL = 'https://shop.vn/sale/ao-khoac-nam?utm_source=fb&utm_campaign=tet';
const LONG_SHORT = 'shop.vn/sale/ao-kh…';
const NEXT_ID = 125_000_000_007;
const CODE_ID = base62(NEXT_ID);
const CODE_H0 = base62(hash53(LONG_URL + '#0')).slice(0, 7);
const CODE_H1 = base62(hash53(LONG_URL + '#1')).slice(0, 7);

const E = (() => {
  const perMonth = 100e6;
  const secMonth = 30 * 24 * 3600;
  const wq = perMonth / secMonth;
  const rq = wq * 100;
  const total = perMonth * 12 * 5;
  const storage = total * 500;
  const readsDay = rq * 86400;
  const cache = 0.2 * readsDay * 500;
  const bw = rq * 500;
  return { wq, rq, total, storage, readsDay, cache, bw, secMonth };
})();
const qps = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)));
const bytes = (n: number) =>
  n >= 1e12 ? `${(n / 1e12).toFixed(1)} TB` : n >= 1e9 ? `${Math.round(n / 1e9)} GB` : `${(n / 1e6).toFixed(1)} MB`;
const big = (n: number) =>
  n >= 1e12 ? `${(n / 1e12).toFixed(1)} nghìn tỉ` : n >= 1e9 ? `${(n / 1e9).toFixed(1)} tỉ` : `${Math.round(n / 1e6)} triệu`;

const EST_ROWS: { what: string; calc: string; val: string; so: string }[] = [
  { what: 'QPS ghi', calc: `100 triệu / ${(E.secMonth / 1e6).toFixed(1)} triệu giây`, val: `≈ ${qps(E.wq)}/s (đỉnh ~${qps(E.wq * 3)}/s)`, so: 'Ghi rất nhẹ: một DB primary chịu thoải mái' },
  { what: 'QPS đọc', calc: 'QPS ghi × 100', val: `≈ ${qps(E.rq)}/s (đỉnh ~${qps(E.rq * 3)}/s)`, so: 'Read-heavy → đặt cache trước DB, scale ngang API server' },
  { what: 'Lưu trữ 5 năm', calc: `${big(E.total)} link × 500 B`, val: `≈ ${bytes(E.storage)} (×3 bản sao)`, so: 'Lớn dần mãi → chia shard theo code ngay từ thiết kế' },
  { what: 'Độ dài mã', calc: '62^6 ≈ 56.8 tỉ · 62^7 ≈ 3.5 nghìn tỉ', val: '7 ký tự base62', so: '6 ký tự chỉ dư ~9 lần, 7 ký tự dư ~590 lần' },
  { what: 'Cache', calc: `20% × ${big(E.readsDay)} × 500 B`, val: `≈ ${bytes(E.cache)} RAM`, so: 'Vừa vài node Redis; 20% link nóng nhận 80% lượt đọc' },
  { what: 'Băng thông', calc: `${qps(E.rq)}/s × 500 B`, val: `≈ ${bytes(E.bw)}/s`, so: 'Không phải nút thắt' },
];

/* ---------------- Mô hình ---------------- */

type Node = 'dest' | 'client' | 'lb' | 'api' | 'idgen' | 'cache' | 'db' | 'kafka' | 'worker';

interface Stat {
  text: string;
  tone: Tone;
}
interface Row {
  code: string;
  url: string;
  tag?: 'new' | 'clash';
}

interface S {
  phase: number;
  view: 'req' | 'est' | 'api' | 'arch';
  req: number;
  est: number;
  apiHl: 'api' | 'schema';
  shown: Node[];
  hl: Node[];
  pkt: null | { key: string; at: Node; layers: PacketLayer[]; caption?: string };
  pills: Stat[];
  gen: string[];
  rows: Row[];
  rowHl: number;
  cache: string[];
  cacheHl: number;
  events: string[];
  counts: string[];
  real: number;
  seen: number;
  browser: string;
  status: Stat;
}

const PHASES = ['Yêu cầu', 'Ước lượng', 'API & dữ liệu', 'Kiến trúc', 'Tạo link', 'Redirect', 'Đếm click', 'Scale'];

function build(inputs: Record<string, unknown>) {
  const byHash = String(inputs.gen ?? 'id') === 'hash';
  const perm = String(inputs.redirect ?? '302') === '301';
  const RC = perm ? '301' : '302';
  const code = byHash ? CODE_H1 : CODE_ID;

  const r = recorder<S>({
    phase: 0,
    view: 'req',
    req: 0,
    est: 0,
    apiHl: 'api',
    shown: [],
    hl: [],
    pkt: null,
    pills: [],
    gen: [],
    rows: [
      { code: 'aZ3kP9q', url: 'news.vn/the-thao/…' },
      byHash ? { code: CODE_H0, url: 'blog.vn/review-…' } : { code: '0Kx81Tb', url: 'blog.vn/review-…' },
    ],
    rowHl: -1,
    cache: ['u:aZ3kP9q → news.vn/the-thao/…'],
    cacheHl: -1,
    events: [],
    counts: [],
    real: 0,
    seen: 0,
    browser: '',
    status: { text: 'Bắt đầu: làm rõ đề bài trước khi vẽ bất cứ hộp nào', tone: 'muted' },
  });
  const s = r.state;
  const go = (at: Node, key: string, layers: PacketLayer[], caption?: string) => {
    s.pkt = { key, at, layers, caption };
  };
  const st = (text: string, tone: Tone = 'muted') => {
    s.status = { text, tone };
  };

  /* ================= 1. Yêu cầu ================= */
  r.step({
    title: 'Đề bài: thiết kế một dịch vụ rút gọn link',
    note: (
      <>
        <p>
          Người phỏng vấn nói: <i>"Hãy thiết kế một dịch vụ kiểu bit.ly."</i> Sai lầm phổ biến nhất là lao vào vẽ hộp ngay. Một senior sẽ
          dành 5 phút đầu để <b>hỏi lại</b>: hệ thống làm gì, cho bao nhiêu người, cái gì quan trọng nhất. Câu trả lời quyết định gần như
          mọi lựa chọn phía sau.
        </p>
        <p>
          Bài này đi đúng trình tự một buổi phỏng vấn: yêu cầu → ước lượng → API & dữ liệu → kiến trúc → chạy thử từng luồng → scale. Bạn
          đang xem với cách sinh mã <b>{byHash ? 'băm URL' : 'base62 của ID'}</b> và redirect <b>{RC}</b> (đổi trong Inputs).
        </p>
      </>
    ),
    log: log.app('đề bài: "thiết kế bit.ly"'),
  });

  r.step(
    {
      title: 'Yêu cầu chức năng: hệ thống phải làm được gì',
      note: (
        <>
          <p>
            Chốt phạm vi với người phỏng vấn. Hai việc cốt lõi: <b>tạo link ngắn</b> từ URL dài và <b>redirect</b> khi ai đó mở link ngắn.
            Thêm vài thứ hay được hỏi: alias tuỳ chọn, hạn sử dụng, thống kê click.
          </p>
          <p>
            Cũng nói rõ cái gì <b>ngoài phạm vi</b> (sửa link, giao diện quản lý, tài khoản) để không tốn thời gian vào chúng. Thu hẹp phạm
            vi là kỹ năng, không phải né tránh.
          </p>
        </>
      ),
      log: log.app('chức năng: shorten, redirect, alias, expiry, stats'),
    },
    () => {
      s.req = 1;
      st('Đã chốt chức năng. Tiếp theo: yêu cầu phi chức năng');
    },
  );

  r.step(
    {
      title: 'Yêu cầu phi chức năng: cái gì không được hỏng',
      note: (
        <>
          <p>
            Link ngắn được in lên poster, gửi qua SMS, nhúng trong email. Nếu dịch vụ chết, <b>mọi link ở khắp nơi cùng chết</b>. Vì vậy
            redirect phải <b>sẵn sàng rất cao</b> và <b>nhanh</b> (p99 dưới ~50 ms), còn tạo link chậm một chút không sao.
          </p>
          <p>
            Link đã tạo không bao giờ được mất (bền vững), mã không nên đoán được dễ dàng, và tỉ lệ đọc:ghi khoảng <b>100:1</b>. Con số cuối
            cùng này sẽ định hình cả kiến trúc.
          </p>
        </>
      ),
      log: log.app('phi chức năng: HA, p99 < 50ms, durable, read:write = 100:1'),
    },
    () => {
      s.req = 2;
      st('Read-heavy 100:1, redirect phải luôn sống: hai điều này dẫn dắt thiết kế', 'app');
    },
  );

  /* ================= 2. Ước lượng ================= */
  r.step(
    {
      title: 'Ước lượng: QPS ghi',
      note: (
        <>
          <p>
            Giả định: <b>100 triệu link mới mỗi tháng</b>. Một tháng có khoảng 2.6 triệu giây, nên trung bình chỉ{' '}
            <b>~{qps(E.wq)} link/giây</b>. Nhân 3 cho giờ cao điểm: ~{qps(E.wq * 3)}/s.
          </p>
          <p>
            Không cần chính xác tới hàng đơn vị. Mục tiêu là biết <b>bậc độ lớn</b>: 40/s hay 40 nghìn/s dẫn tới hai thiết kế rất khác nhau.
            40/s thì một Postgres bình thường ghi thoải mái.
          </p>
        </>
      ),
      code: 'estimate:@write',
      log: log.app(`write_qps ≈ ${qps(E.wq)}/s, đỉnh ≈ ${qps(E.wq * 3)}/s`),
    },
    () => {
      s.phase = 1;
      s.view = 'est';
      s.est = 1;
      st(`Ghi ~${qps(E.wq)}/s: nhỏ. Ghi không phải nút thắt`, 'ok');
    },
  );

  r.step(
    {
      title: 'Ước lượng: QPS đọc (redirect)',
      note: (
        <>
          <p>
            Mỗi link trung bình được bấm 100 lần, nên redirect khoảng <b>~{qps(E.rq)}/s</b>, cao điểm ~{qps(E.rq * 3)}/s. Hầu hết lượt đọc
            dồn vào một số ít link đang hot (một bài viral có thể nhận hàng triệu click trong vài giờ).
          </p>
          <p>
            Kết luận thiết kế: phải có <b>cache</b> trước DB, và API server phải <b>stateless</b> để thêm máy khi tải tăng.
          </p>
        </>
      ),
      code: 'estimate:@read',
      log: log.app(`read_qps ≈ ${qps(E.rq)}/s → cần cache`),
    },
    () => {
      s.est = 2;
      st('Đọc gấp 100 lần ghi → tối ưu đường đọc trước', 'app');
    },
  );

  r.step(
    {
      title: 'Ước lượng: lưu trữ và độ dài mã',
      note: (
        <>
          <p>
            Giữ link 5 năm: 100 triệu × 12 × 5 = <b>{big(E.total)} link</b>. Mỗi link ~500 byte (URL dài ~200 B, mã, thời gian, user, cộng
            chi phí index) → <b>~{bytes(E.storage)}</b>, nhân 3 bản sao là ~9 TB. Một máy chứa được, nhưng index to dần, backup lâu dần:
            nên thiết kế sẵn <b>chia shard</b>.
          </p>
          <p>
            Mã dùng base62 (<code>0-9a-zA-Z</code>). 6 ký tự cho 56.8 tỉ mã, chỉ gấp ~9 lần số link cần: với cách băm, va chạm sẽ dày.{' '}
            <b>7 ký tự</b> cho 3.5 nghìn tỉ mã, dư rất xa.
          </p>
        </>
      ),
      code: 'estimate:@storage',
      log: log.app(`storage ≈ ${bytes(E.storage)}, code = 7 ký tự base62`),
    },
    () => {
      s.est = 4;
      st(`${big(E.total)} link, ~${bytes(E.storage)}: thiết kế sẵn shard theo code`, 'app');
    },
  );

  r.step(
    {
      title: 'Ước lượng: cache và băng thông',
      note: (
        <>
          <p>
            Mỗi ngày ~{big(E.readsDay)} lượt redirect. Theo quy tắc 80/20, cache 20% lượng đó là đủ phục vụ phần lớn lượt đọc:{' '}
            <b>~{bytes(E.cache)}</b>. Con số này vừa với RAM của vài node Redis. (Thực tế còn ít hơn vì nhiều lượt đọc trùng link.)
          </p>
          <p>
            Băng thông chỉ ~{bytes(E.bw)}/s vì response redirect rất nhỏ (vài trăm byte, không có body). Bảng bên cạnh giờ đã cho ta khung
            của kiến trúc.
          </p>
        </>
      ),
      code: 'estimate:@cache',
      log: log.ok(`cache ≈ ${bytes(E.cache)} RAM, bandwidth ≈ ${bytes(E.bw)}/s`),
    },
    () => {
      s.est = 6;
      st('Đủ số liệu. Mỗi con số đều dẫn tới một quyết định thiết kế (cột cuối)', 'ok');
    },
  );

  /* ================= 3. API & dữ liệu ================= */
  r.step(
    {
      title: 'Định nghĩa API',
      note: (
        <>
          <p>
            Hai endpoint chính. <code>POST /api/v1/links</code> tạo link, yêu cầu API key để <b>rate limit</b> (chống kẻ xấu tạo hàng triệu
            link spam). <code>GET /{'{code}'}</code> là đường nóng: không body, chỉ trả status redirect và header <code>Location</code>.
          </p>
          <p>
            Chú ý mã lỗi: <code>409</code> khi alias đã bị lấy, <code>404</code> khi mã không tồn tại hoặc hết hạn, <code>429</code> khi gọi
            quá nhanh. Xem <a href="#/lesson/rest-api-design">Thiết kế REST API</a>.
          </p>
        </>
      ),
      code: at('api.txt', 'POST /api/v1/links..GET /api/v1/links/{code}/stats'),
      log: log.app('API: POST /api/v1/links, GET /{code}'),
    },
    () => {
      s.phase = 2;
      s.view = 'api';
      s.apiHl = 'api';
      st('Đường nóng là GET /{code}: phải cực nhanh và cực ổn định', 'app');
    },
  );

  r.step(
    {
      title: 'Mô hình dữ liệu: một bảng, một kiểu truy vấn',
      note: (
        <>
          <p>
            Bảng <code>links</code> với khoá chính là <code>code</code>. Đường nóng chỉ có đúng một truy vấn:{' '}
            <code>SELECT long_url WHERE code = ?</code>. Không JOIN, không quét khoảng. Đây là mẫu truy cập <b>key-value</b> thuần tuý, nên
            cả KV store (DynamoDB, Cassandra) lẫn SQL chia shard đều hợp.
          </p>
          <p>
            Vì mọi truy vấn đều theo <code>code</code>, đó cũng là <b>shard key</b> tự nhiên: <code>shard = hash(code) % N</code> rải đều
            dữ liệu và mỗi truy vấn chỉ chạm đúng một shard. Click thì để ở kho phân tích riêng, không làm nặng DB chính.
          </p>
        </>
      ),
      code: at('api.txt', 'CREATE TABLE links..clicks_per_minute'),
      log: log.app('links(code PK, long_url, ...) · shard key = code'),
    },
    () => {
      s.apiHl = 'schema';
      st('Truy vấn duy nhất theo code → code là PK và shard key', 'app');
    },
  );

  /* ================= 4. Kiến trúc ================= */
  r.step(
    {
      title: 'Kiến trúc: client → load balancer → API server',
      note: (
        <>
          <p>
            Bắt đầu từ khung đơn giản nhất. Load balancer kết thúc TLS và chia request cho nhiều <b>API server stateless</b>: không giữ gì
            trong RAM giữa các request, nên thêm/bớt máy tuỳ ý (bài <a href="#/lesson/stateless-scaling">Stateless scaling</a>,{' '}
            <a href="#/lesson/load-balancing">Load balancing</a>).
          </p>
          <p>Với ~{qps(E.rq * 3)} request/s lúc cao điểm, vài chục máy nhỏ là đủ; quan trọng là thêm được khi cần.</p>
        </>
      ),
      code: 'service:@svc',
      log: log.app('+ client, LB, API server ×N'),
    },
    () => {
      s.phase = 3;
      s.view = 'arch';
      s.shown = ['client', 'dest', 'lb', 'api'];
      s.hl = ['client', 'lb', 'api'];
      st('Khung cơ bản: mọi request vào qua LB, API server không giữ trạng thái');
    },
  );

  r.step(
    {
      title: 'Thêm database: chia 4 shard theo code',
      note: (
        <>
          <p>
            DB lưu bảng <code>links</code>, chia shard theo <code>hash(code)</code>. Mỗi shard có replica để chịu lỗi và chia tải đọc (bài{' '}
            <a href="#/lesson/sharding">Sharding</a>, <a href="#/lesson/replication">Replication</a>). Bảng nhỏ trong hộp DB là vài dòng
            đang có, cột cuối là shard chứa dòng đó.
          </p>
          <p className="muted">
            Muốn thêm shard sau này mà không phải dời gần hết dữ liệu, dùng <a href="#/lesson/consistent-hashing">consistent hashing</a> thay
            vì <code>% N</code>.
          </p>
        </>
      ),
      code: at('api.txt', 'code        VARCHAR(7)'),
      log: log.app('+ DB links: 4 shard theo hash(code)'),
    },
    () => {
      s.shown.push('db');
      s.hl = ['api', 'db'];
      st('DB chia shard: mỗi truy vấn theo code chỉ chạm một shard');
    },
  );

  r.step(
    {
      title: 'Thêm cache: vì đọc gấp 100 lần ghi',
      note: (
        <>
          <p>
            Redis đứng trước DB theo kiểu <b>cache-aside</b>: đọc cache trước, trượt thì đọc DB rồi ghi vào cache (bài{' '}
            <a href="#/lesson/cache-aside">Cache-aside</a>). Ánh xạ <code>code → long_url</code> gần như không bao giờ đổi, nên cache rất
            an toàn: không lo dữ liệu cũ.
          </p>
          <p>
            Ước lượng ~{bytes(E.cache)} RAM. Tỉ lệ hit 90%+ nghĩa là DB chỉ còn nhận vài trăm truy vấn/s thay vì hàng chục nghìn.
          </p>
        </>
      ),
      code: 'service:@cacheget',
      log: log.app('+ Redis cache (cache-aside, TTL 1 ngày)'),
    },
    () => {
      s.shown.push('cache');
      s.hl = ['api', 'cache'];
      st('Cache trước DB: hầu hết redirect không bao giờ chạm DB');
    },
  );

  r.step(
    {
      title: byHash ? 'Thêm bộ sinh mã: băm URL' : 'Thêm bộ sinh mã: ID generator',
      note: byHash ? (
        <>
          <p>
            Cách B: mã được <b>tính từ chính URL</b>: băm URL, đổi sang base62, lấy 7 ký tự đầu. Không cần dịch vụ phụ nào, và cùng một URL
            luôn ra cùng một mã (có thể tận dụng để không tạo link trùng).
          </p>
          <p>
            Cái giá: 7 ký tự chỉ là một phần nhỏ của giá trị băm, nên <b>hai URL khác nhau có thể ra cùng mã</b>. Phải kiểm tra trùng mỗi
            lần ghi, và kiểm tra đó phải là thao tác nguyên tử ở DB.
          </p>
        </>
      ) : (
        <>
          <p>
            Cách A: mỗi link nhận một <b>ID số nguyên duy nhất</b>, rồi đổi sang base62. Không bao giờ trùng, nên không cần kiểm tra. Nguồn
            ID có thể là:
          </p>
          <ul>
            <li>
              <b>Sequence cấp theo khối</b>: mỗi API server xin một khối 1000 ID (một lần ghi DB), dùng dần trong RAM. Ít điểm nghẽn.
            </li>
            <li>
              <b>Snowflake</b>: ID 64-bit = thời gian + mã máy + bộ đếm, mỗi máy tự sinh không cần hỏi ai.
            </li>
          </ul>
        </>
      ),
      code: byHash ? 'service:@hash' : 'service:@byid',
      log: log.app(byHash ? '+ hash(url) → base62 → 7 ký tự' : '+ ID generator (range / Snowflake)'),
    },
    () => {
      s.shown.push('idgen');
      s.hl = ['api', 'idgen'];
      s.gen = byHash ? ['hash(url + "#salt")', '→ base62 → [:7]'] : ['khối đang dùng:', '125000000001…1000'];
      st(byHash ? 'Sinh mã bằng băm: không cần dịch vụ phụ, nhưng phải xử lý va chạm' : 'Sinh mã từ ID duy nhất: không va chạm, cần nguồn ID');
    },
  );

  r.step(
    {
      title: 'Thêm Kafka và click worker: đếm click bất đồng bộ',
      note: (
        <>
          <p>
            Đếm click là yêu cầu phụ, nhưng nếu làm sai sẽ phá đường nóng. <code>UPDATE links SET clicks = clicks + 1</code> ngay trong
            request redirect nghĩa là mỗi click một lần ghi DB, và một link viral biến thành <b>một dòng bị khoá liên tục</b> (hot row).
          </p>
          <p>
            Thay vào đó: API server bắn một event vào Kafka rồi trả redirect ngay. Worker đọc theo lô, gộp, ghi vào kho phân tích. Redirect
            không bao giờ phải chờ thống kê (bài <a href="#/lesson/kafka">Kafka</a>, <a href="#/lesson/message-queue">Message queue</a>).
          </p>
        </>
      ),
      code: 'service:@click',
      log: log.app('+ Kafka topic clicks + click worker → OLAP'),
    },
    () => {
      s.shown.push('kafka', 'worker');
      s.hl = ['api', 'kafka', 'worker'];
      st('Kiến trúc đủ thành phần. Giờ chạy thử từng luồng trên sơ đồ', 'ok');
    },
  );

  /* ================= 5. Tạo link ================= */
  r.step(
    {
      title: 'Người dùng gửi URL dài',
      note: (
        <p>
          Một shop muốn rút gọn link khuyến mãi dài 64 ký tự để đăng lên Facebook. Client gửi <code>POST /api/v1/links</code> kèm API key. LB
          chọn một API server bất kỳ: vì server stateless, chọn máy nào cũng được.
        </p>
      ),
      code: 'service:@create',
      log: log.net('POST /api/v1/links {long_url: "https://shop.vn/sale/…"}'),
    },
    () => {
      s.phase = 4;
      s.hl = ['client', 'lb'];
      go('lb', 'create', [{ text: 'POST', tone: 'app' }, { text: '/api/v1/links', tone: 'net' }], 'long_url 64 ký tự');
      st('Luồng ghi: tạo link ngắn', 'app');
    },
  );

  r.step(
    {
      title: 'API server kiểm tra đầu vào',
      note: (
        <p>
          Kiểm tra URL hợp lệ (có scheme http/https, không quá dài), không nằm trong danh sách lừa đảo, và API key chưa vượt hạn mức (bài{' '}
          <a href="#/lesson/rate-limiting">Rate limiting</a>). Dịch vụ rút gọn link là công cụ yêu thích của kẻ phát tán phishing, nên bước
          này quan trọng hơn bạn nghĩ.
        </p>
      ),
      code: 'service:@validate',
      log: log.app('validate: URL ok, rate limit ok'),
    },
    () => {
      s.hl = ['lb', 'api'];
      go('api', 'create', [{ text: 'POST', tone: 'app' }, { text: 'long_url', tone: 'app' }]);
      s.pills = [{ text: 'validate ✓', tone: 'ok' }];
    },
  );

  if (!byHash) {
    r.step(
      {
        title: 'Lấy ID tiếp theo: không cần đi đâu cả',
        note: (
          <>
            <p>
              Server này đã xin sẵn khối ID <code>125000000001…125000001000</code> từ trước, nên <code>idGen.next()</code> chỉ là tăng một
              biến đếm trong RAM: <code>{NEXT_ID}</code>. Hết khối mới phải hỏi nguồn ID (một lần ghi cho 1000 link).
            </p>
            <p className="muted">
              Nếu server chết giữa chừng, các ID còn lại trong khối bị bỏ phí. Không sao: không gian ID còn thừa rất nhiều; ta chỉ cần{' '}
              <b>duy nhất</b>, không cần <b>liên tục</b>.
            </p>
          </>
        ),
        code: 'service:@nextid',
        log: log.app(`idGen.next() → ${NEXT_ID}`),
      },
      () => {
        s.hl = ['api', 'idgen'];
        go('idgen', 'create', [{ text: 'next()', tone: 'dns' }, { text: String(NEXT_ID), tone: 'app' }]);
        s.gen = ['next() →', String(NEXT_ID)];
      },
    );
    r.step(
      {
        title: `base62(${NEXT_ID}) = "${CODE_ID}"`,
        note: (
          <>
            <p>
              Đổi số sang hệ 62 giống đổi sang hệ 16: chia liên tục cho 62, lấy số dư làm chữ số. {NEXT_ID} cần đúng 7 chữ số base62:{' '}
              <code>{CODE_ID}</code>. Vì ID không bao giờ lặp, mã cũng không bao giờ lặp: <b>không cần kiểm tra trùng</b>.
            </p>
            <p>
              Mặt trái: ID tăng dần nên mã <b>đoán được</b>. Đối thủ thử <code>2crtgco</code>, <code>2crtgcp</code>… và đếm được bạn tạo bao
              nhiêu link mỗi ngày, hoặc mò ra link riêng tư. Cách chữa: trộn ID bằng một hoán vị bí mật (vd Feistel, XOR với khoá) trước khi
              đổi base62, vẫn đảm bảo duy nhất.
            </p>
          </>
        ),
        code: 'service:@b62',
        log: log.app(`base62(${NEXT_ID}) = "${CODE_ID}"`),
      },
      () => {
        s.hl = ['api'];
        go('api', 'create', [{ text: 'code', tone: 'dns' }, { text: CODE_ID, tone: 'app' }]);
        s.pills = [{ text: 'validate ✓', tone: 'ok' }, { text: `code = ${CODE_ID}`, tone: 'dns' }];
        s.gen = ['next() →', `${NEXT_ID} → ${CODE_ID}`];
      },
    );
    r.step(
      {
        title: `Ghi vào shard ${shardOf(CODE_ID)}`,
        note: (
          <p>
            <code>hash("{CODE_ID}") % 4</code> chỉ ra shard <b>{shardOf(CODE_ID)}</b>. Một lệnh <code>INSERT</code> đơn giản. Ghi chỉ ~
            {qps(E.wq)}/s chia cho 4 shard, nhẹ tênh. Không cần ghi vào cache lúc này: link mới chưa chắc đã được bấm, cứ để lượt đọc đầu
            tiên nạp cache.
          </p>
        ),
        code: 'service:@insert',
        log: log.app(`INSERT links (${CODE_ID}, shop.vn/…) → shard ${shardOf(CODE_ID)}`),
      },
      () => {
        s.hl = ['api', 'db'];
        go('db', 'create', [{ text: 'INSERT', tone: 'kernel' }, { text: CODE_ID, tone: 'app' }]);
        s.rows.push({ code: CODE_ID, url: LONG_SHORT, tag: 'new' });
        s.rowHl = 2;
      },
    );
  } else {
    r.step(
      {
        title: `Băm URL, lấy 7 ký tự: "${CODE_H0}"`,
        note: (
          <>
            <p>
              <code>hash(long_url + "#0")</code> cho một số rất lớn; đổi sang base62 rồi lấy 7 ký tự đầu: <code>{CODE_H0}</code>. Không cần
              gọi dịch vụ nào, mọi API server tự tính được.
            </p>
            <p>
              Nhưng 7 ký tự chỉ giữ lại ~42 bit của giá trị băm. Với {big(E.total)} link, xác suất có hai URL trùng mã là chắc chắn (nghịch lý
              ngày sinh). Vì vậy bước tiếp theo bắt buộc là kiểm tra.
            </p>
          </>
        ),
        code: 'service:@hashcode',
        log: log.app(`base62(hash(url#0))[:7] = "${CODE_H0}"`),
      },
      () => {
        s.hl = ['api', 'idgen'];
        go('idgen', 'create', [{ text: 'hash', tone: 'dns' }, { text: CODE_H0, tone: 'app' }]);
        s.gen = ['salt 0 →', CODE_H0];
      },
    );
    r.step(
      {
        title: `Va chạm! "${CODE_H0}" đã thuộc về URL khác`,
        note: (
          <>
            <p>
              <code>insertIfAbsent</code> tới shard {shardOf(CODE_H0)} thất bại: mã <code>{CODE_H0}</code> đã trỏ tới{' '}
              <code>blog.vn/review-…</code> (ta cố tình tạo sẵn tình huống này để xem cách xử lý; ngoài đời nó hiếm nhưng chắc chắn xảy ra).
            </p>
            <p>
              Quan trọng: kiểm tra phải là <b>một thao tác nguyên tử</b> (<code>INSERT … ON CONFLICT DO NOTHING</code>, hay conditional put
              của DynamoDB). Nếu làm "SELECT xem có chưa, rồi INSERT", hai request đồng thời có thể cùng thấy "chưa có" và ghi đè nhau.
            </p>
          </>
        ),
        code: 'service:@ifabsent',
        log: log.warn(`insertIfAbsent(${CODE_H0}) → false: đã có URL khác`),
      },
      () => {
        s.hl = ['api', 'db'];
        go('db', 'create', [{ text: 'INSERT?', tone: 'kernel' }, { text: CODE_H0, tone: 'danger' }], 'trùng mã');
        s.rows[1].tag = 'clash';
        s.rowHl = 1;
        s.pills = [{ text: 'validate ✓', tone: 'ok' }, { text: `${CODE_H0} trùng ✗`, tone: 'danger' }];
        st('Băm phải trả giá: thêm một vòng đi DB khi va chạm', 'danger');
      },
    );
    r.step(
      {
        title: `Thêm muối, băm lại: "${CODE_H1}"`,
        note: (
          <p>
            Thử <code>hash(long_url + "#1")</code> → <code>{CODE_H1}</code>, ghi vào shard {shardOf(CODE_H1)}: thành công. Mỗi lần va chạm
            tốn thêm một round-trip DB. Bảng ước lượng cho thấy với 7 ký tự xác suất va chạm mỗi lần ghi còn rất nhỏ, nhưng sẽ tăng dần khi
            số link tích luỹ; với 6 ký tự thì va chạm sẽ dày hơn nhiều.
          </p>
        ),
        code: 'service:@retry',
        log: log.ok(`insertIfAbsent(${CODE_H1}) → true (shard ${shardOf(CODE_H1)})`),
      },
      () => {
        s.hl = ['api', 'db', 'idgen'];
        go('db', 'create', [{ text: 'INSERT', tone: 'kernel' }, { text: CODE_H1, tone: 'app' }]);
        s.gen = ['salt 0 → ' + CODE_H0 + ' ✗', 'salt 1 → ' + CODE_H1 + ' ✓'];
        s.rows[1].tag = undefined;
        s.rows.push({ code: CODE_H1, url: LONG_SHORT, tag: 'new' });
        s.rowHl = 2;
        s.pills = [{ text: 'validate ✓', tone: 'ok' }, { text: `code = ${CODE_H1}`, tone: 'dns' }];
        st('Đã ghi sau 1 lần va chạm', 'ok');
      },
    );
  }

  r.step(
    {
      title: `201 Created: https://s.vn/${code}`,
      note: (
        <p>
          API trả <code>201</code> kèm <code>short_url</code>. Toàn bộ luồng ghi {byHash ? 'tốn 2 lần ghi DB (vì va chạm)' : 'tốn đúng 1 lần ghi DB'}
          . Với ~{qps(E.wq)} link/s, luồng ghi gần như không bao giờ là vấn đề; mọi công sức tối ưu nên dành cho luồng đọc.
        </p>
      ),
      code: 'service:@created',
      log: log.ok(`201 {short_url: "https://s.vn/${code}"}`),
    },
    () => {
      s.hl = ['api', 'lb', 'client'];
      s.rowHl = -1;
      go('client', 'create', [{ text: '201', tone: 'ok' }, { text: 's.vn/' + code, tone: 'app' }]);
      st(`Link ngắn s.vn/${code} đã sẵn sàng`, 'ok');
    },
  );

  /* ================= 6. Redirect ================= */
  r.step(
    {
      title: `Ai đó bấm s.vn/${code}`,
      note: (
        <p>
          Bài đăng lên Facebook, một người bấm vào. Trình duyệt gửi <code>GET /{code}</code>. Đây là đường nóng, sẽ chạy ~{qps(E.rq)} lần
          mỗi giây. Mỗi mili giây ở đây đều đáng giá.
        </p>
      ),
      code: 'service:@redirect',
      log: log.net(`GET /${code}`),
    },
    () => {
      s.phase = 5;
      s.real = 1;
      s.pills = [];
      s.gen = byHash ? ['hash(url + "#salt")', '→ base62 → [:7]'] : ['khối đang dùng:', '125000000001…1000'];
      s.hl = ['client', 'lb', 'api'];
      go('api', 'click1', [{ text: 'GET', tone: 'app' }, { text: '/' + code, tone: 'net' }], 'click #1');
      st('Luồng đọc: redirect', 'app');
    },
  );

  r.step(
    {
      title: 'Hỏi cache: trượt (miss)',
      note: (
        <p>
          <code>GET u:{code}</code> tới Redis trả về rỗng: link mới tạo, chưa ai đọc nên chưa có trong cache. Mất ~1 ms. Nếu là link đang hot,
          ta đã có kết quả ở đây và bỏ qua DB hoàn toàn.
        </p>
      ),
      code: 'service:@cacheget',
      log: log.warn(`redis GET u:${code} → (nil)`),
    },
    () => {
      s.hl = ['api', 'cache'];
      go('cache', 'click1', [{ text: 'GET', tone: 'danger' }, { text: 'u:' + code, tone: 'app' }], 'miss');
      s.pills = [{ text: 'cache miss', tone: 'danger' }];
    },
  );

  r.step(
    {
      title: `Đọc DB shard ${shardOf(code)}, rồi nạp vào cache`,
      note: (
        <>
          <p>
            Tra theo khoá chính ở đúng một shard: vài ms. Sau đó ghi vào Redis với TTL 1 ngày để các lượt sau không phải xuống DB. Đây chính
            là cache-aside.
          </p>
          <p className="muted">
            Nếu một link viral vừa hết hạn trong cache, hàng nghìn request cùng trượt và cùng đổ xuống DB một lúc (cache stampede). Chữa:
            chỉ cho một request nạp lại (lock/single-flight), các request khác chờ (bài <a href="#/lesson/redis-cache">Redis cache</a>).
          </p>
        </>
      ),
      code: 'service:@dbget,@cacheset',
      log: [log.app(`SELECT long_url FROM links WHERE code='${code}' → shop.vn/…`), log.app(`redis SET u:${code} EX 86400`)],
    },
    () => {
      s.hl = ['api', 'db', 'cache'];
      go('db', 'click1', [{ text: 'SELECT', tone: 'kernel' }, { text: code, tone: 'app' }], `shard ${shardOf(code)}`);
      s.rowHl = 2;
      s.rows[2].tag = undefined;
      s.cache.push(`u:${code} → ${LONG_SHORT}`);
      s.cacheHl = 1;
      s.pills = [{ text: 'cache miss', tone: 'danger' }, { text: 'DB → set cache', tone: 'kernel' }];
    },
  );

  r.step(
    {
      title: `Trả ${RC} ${perm ? 'Moved Permanently' : 'Found'}`,
      note: perm ? (
        <>
          <p>
            <code>301</code> nói với trình duyệt: "link này <b>đã chuyển vĩnh viễn</b>". Trình duyệt lưu lại ánh xạ đó (thường không hết
            hạn), và lần sau người này bấm cùng link, trình duyệt <b>tự đi thẳng</b> tới trang đích mà không hỏi server nữa.
          </p>
          <p>Tốt cho tải server và độ trễ. Nhưng hãy để ý ô "Click" bên phải ở các bước tới.</p>
        </>
      ) : (
        <>
          <p>
            <code>302</code> nói: "tạm thời hãy sang chỗ kia". Trình duyệt <b>không cache</b> ánh xạ này (trừ khi có header cache), nên
            mỗi lần bấm đều quay về server. Tốn tải hơn, nhưng server <b>thấy mọi click</b>: đếm được, đổi được đích, chặn được link độc hại
            đã bị báo cáo.
          </p>
          <p>Đó là lý do hầu hết dịch vụ rút gọn link thương mại dùng 302 (hoặc 307).</p>
        </>
      ),
      code: 'service:@respond',
      log: log.net(`${RC} Location: ${LONG_URL.slice(0, 40)}…`),
    },
    () => {
      s.hl = ['api', 'lb', 'client'];
      s.rowHl = -1;
      s.cacheHl = -1;
      go('client', 'click1', [{ text: RC, tone: 'ok' }, { text: 'Location', tone: 'net' }], 'không body');
      if (perm) s.browser = `${code} → shop.vn (301)`;
      s.pills = [];
    },
  );

  r.step(
    {
      title: 'Trình duyệt sang trang đích',
      note: (
        <p>
          Trình duyệt đọc header <code>Location</code> và mở <code>shop.vn/sale/…</code>. Người dùng chỉ thấy trang shop hiện ra; cả vòng qua
          dịch vụ rút gọn tốn thêm một round-trip (vài chục ms). Đó là lý do redirect phải nhanh: nó cộng thẳng vào thời gian tải trang của
          người khác.
        </p>
      ),
      log: log.ok('GET shop.vn/sale/ao-khoac-nam → 200'),
    },
    () => {
      s.hl = ['client', 'dest'];
      go('dest', 'click1', [{ text: 'GET', tone: 'app' }, { text: 'shop.vn/sale/…', tone: 'net' }]);
      st(perm ? 'Đã redirect bằng 301: trình duyệt đã nhớ ánh xạ' : 'Đã redirect bằng 302: lần sau vẫn hỏi lại server', 'ok');
    },
  );

  /* ================= 7. Đếm click ================= */
  r.step(
    {
      title: 'Bắn event click vào Kafka (không chờ)',
      note: (
        <>
          <p>
            Ngay trước khi trả redirect, API server gửi <code>{'{code, ts}'}</code> vào topic <code>clicks</code>. Producer Kafka gom nhiều
            message vào một lô và gửi bất đồng bộ, nên request redirect <b>không chờ</b> ghi xong.
          </p>
          <p className="muted">
            Đánh đổi: nếu server sập trước khi lô được gửi, vài click bị mất. Với thống kê, mất 0.01% là chấp nhận được; với tiền thì không
            (khi đó cần <a href="#/lesson/transactional-outbox">transactional outbox</a>).
          </p>
        </>
      ),
      code: 'service:@click',
      log: log.app(`produce → topic clicks {code: "${code}"}`),
    },
    () => {
      s.phase = 6;
      s.hl = ['api', 'kafka'];
      s.events = ['c#1'];
      go('kafka', 'ev1', [{ text: 'click', tone: 'dns' }, { text: code, tone: 'app' }]);
      st('Thống kê đi đường vòng, không chặn đường nóng');
    },
  );

  r.step(
    {
      title: 'Worker gom lô, ghi một lần',
      note: (
        <>
          <p>
            Click worker đọc tối đa 500 event một lần, đếm theo <code>(code, phút)</code>, rồi ghi một lệnh tăng vào kho phân tích
            (ClickHouse, hoặc counter của Cassandra). 500 click thành 1 lần ghi. Sau khi ghi xong mới <b>commit offset</b>: nếu worker chết
            giữa chừng, lô được đọc lại (at-least-once).
          </p>
          <p className="muted">
            At-least-once có thể đếm dư vài click khi worker đọc lại một lô. Muốn chính xác tuyệt đối, ghi kèm offset của lô và bỏ qua lô đã
            ghi (bài <a href="#/lesson/idempotency-key">Idempotency</a>).
          </p>
        </>
      ),
      code: 'service:@worker',
      log: log.ok(`olap: (${code}, 14:05) += 1`),
    },
    () => {
      s.hl = ['kafka', 'worker'];
      s.events = [];
      s.seen = 1;
      s.counts = [`${code} · 14:05 → 1 click`];
      go('worker', 'ev1', [{ text: 'batch', tone: 'dns' }, { text: '+1', tone: 'ok' }]);
    },
  );

  if (perm) {
    r.step(
      {
        title: 'Người đó bấm lại link: server không hề biết',
        note: (
          <>
            <p>
              Hôm sau người này bấm lại link trong tin nhắn cũ. Trình duyệt tra cache của nó, thấy ánh xạ 301 vĩnh viễn, và{' '}
              <b>đi thẳng tới shop.vn</b>. Request không bao giờ tới LB, không tới API server, không có event click.
            </p>
            <p>
              Ô "Click" bên phải: người dùng bấm 2 lần, server chỉ đếm được 1. Tệ hơn: nếu link bị báo là lừa đảo và bạn muốn chặn, những
              trình duyệt đã cache 301 vẫn đi thẳng tới trang độc. Đổi Inputs sang 302 để so sánh.
            </p>
          </>
        ),
        log: log.warn('browser cache 301 → đi thẳng, server không thấy click #2'),
      },
      () => {
        s.real = 2;
        s.hl = ['client', 'dest'];
        go('dest', 'click2', [{ text: 'GET', tone: 'app' }, { text: 'shop.vn (cache 301)', tone: 'danger' }], 'click #2');
        st('301: nhẹ cho server, nhưng mất số liệu và mất quyền kiểm soát link', 'danger');
      },
    );
  } else {
    r.step(
      {
        title: 'Bấm lần hai: cache hit, ~1 ms',
        note: (
          <p>
            Người thứ hai bấm link. Với 302, request lại về server. Lần này <code>GET</code> tới Redis trả ngay <code>shop.vn/…</code>:{' '}
            <b>cache hit</b>, không chạm DB. Đây là con đường của 90%+ lượt redirect.
          </p>
        ),
        code: 'service:@cacheget',
        log: log.ok(`redis GET u:${code} → hit`),
      },
      () => {
        s.real = 2;
        s.hl = ['client', 'lb', 'api', 'cache'];
        s.cacheHl = 1;
        s.pills = [{ text: 'cache hit ✓', tone: 'ok' }];
        go('cache', 'click2', [{ text: 'GET', tone: 'ok' }, { text: 'u:' + code, tone: 'app' }], 'hit, click #2');
        st('302 + cache hit: server thấy mọi click mà DB vẫn nhàn', 'ok');
      },
    );
    r.step(
      {
        title: 'Redirect lần hai và đếm thêm một click',
        note: (
          <p>
            Trả <code>302</code>, đồng thời đẩy event thứ hai vào Kafka; worker cộng lên 2. Ô "Click" bên phải: bấm 2, đếm 2. Cái giá của 302 là
            mọi click đều tốn một request tới hệ thống của bạn, đúng như con số ~{qps(E.rq)}/s ta đã ước lượng.
          </p>
        ),
        code: 'service:@click,@respond',
        log: [log.net('302 Location: shop.vn/…'), log.ok(`olap: (${code}, 14:06) += 1`)],
      },
      () => {
        s.seen = 2;
        s.cacheHl = -1;
        s.pills = [];
        s.counts = [`${code} · 14:05 → 1 click`, `${code} · 14:06 → 1 click`];
        s.hl = ['api', 'kafka', 'worker'];
        go('worker', 'click2', [{ text: 'batch', tone: 'dns' }, { text: '+1', tone: 'ok' }]);
      },
    );
  }

  /* ================= 8. Scale ================= */
  r.step(
    {
      title: 'Đi sâu: điểm nghẽn và cách gỡ',
      note: (
        <>
          <ul>
            <li>
              <b>Link viral (hot key)</b>: một key Redis nhận 50k request/s, dồn vào một node. Chữa: cache tại chỗ trong RAM mỗi API server
              vài giây, hoặc đặt redirect ở CDN edge (bài <a href="#/lesson/cdn">CDN</a>).
            </li>
            <li>
              <b>Quét mã ngẫu nhiên</b>: kẻ xấu gửi hàng triệu mã không tồn tại, mỗi mã đều trượt cache và chạm DB. Chữa: cache luôn kết quả
              404 trong thời gian ngắn, hoặc Bloom filter chứa mọi mã đã cấp, cộng rate limit theo IP.
            </li>
            <li>
              <b>Hết hạn link</b>: không xoá ngay trong request; job nền quét <code>expire_at</code> và xoá dần, redirect thì kiểm tra hạn
              trước khi trả.
            </li>
            <li>
              <b>Sập một shard</b>: replica được nâng lên primary; trong lúc đó redirect vẫn chạy nhờ cache.
            </li>
          </ul>
        </>
      ),
      log: log.app('deep dive: hot key, 404 scan, expiry, failover'),
    },
    () => {
      s.phase = 7;
      s.pkt = null;
      s.hl = ['cache', 'db'];
      s.pills = [];
      st('Mỗi điểm nghẽn có một cách gỡ cụ thể: nói được điều này là dấu hiệu của senior', 'app');
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Từ đề bài một dòng, ta đi qua: yêu cầu (redirect phải luôn sống, đọc 100:1) → ước lượng (~{qps(E.wq)} ghi/s, ~{qps(E.rq)} đọc/s,{' '}
            {bytes(E.storage)}, 7 ký tự) → API & bảng một khoá → kiến trúc LB + API stateless + Redis + DB chia shard + Kafka.
          </p>
          <p>
            Bạn đã xem <b>{byHash ? 'băm URL (có va chạm phải thử lại)' : 'base62 của ID (không va chạm, nhưng đoán được nếu không trộn)'}</b>{' '}
            và <b>{RC}</b>{' '}
            {perm ? '(server mất dấu click lặp lại)' : '(mọi click đều về server và được đếm)'}. Đổi Inputs để xem cách còn lại.
          </p>
        </>
      ),
      log: log.ok('thiết kế xong: URL shortener'),
    },
    () => {
      s.hl = [];
      st(`Đang xem: ${byHash ? 'băm URL' : 'base62(ID)'} + ${RC}. Đổi Inputs để so sánh`, 'ok');
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const G: Record<Node, [number, number, number, number]> = {
  dest: [15, 55, 110, 95],
  client: [15, 195, 110, 110],
  lb: [148, 195, 110, 110],
  api: [282, 180, 165, 140],
  idgen: [282, 55, 165, 100],
  cache: [475, 55, 270, 110],
  db: [475, 185, 270, 150],
  kafka: [282, 350, 165, 105],
  worker: [475, 350, 270, 105],
};
const AT: Record<Node, [number, number]> = {
  dest: [70, 128],
  client: [70, 285],
  lb: [203, 285],
  api: [364, 300],
  idgen: [364, 140],
  cache: [640, 75],
  db: [640, 205],
  kafka: [364, 335],
  worker: [640, 372],
};
const WIRES: [Node, Node, [number, number], [number, number]][] = [
  ['client', 'dest', [70, 195], [70, 150]],
  ['client', 'lb', [125, 250], [148, 250]],
  ['lb', 'api', [258, 250], [282, 250]],
  ['api', 'idgen', [364, 180], [364, 155]],
  ['api', 'cache', [447, 205], [475, 140]],
  ['api', 'db', [447, 260], [475, 260]],
  ['api', 'kafka', [364, 320], [364, 350]],
  ['kafka', 'worker', [447, 402], [475, 402]],
];

/** Giữ gói tin trong sân khấu. */
function clampX(x: number, layers: PacketLayer[], caption?: string) {
  const w = Math.max(
    layers.reduce((a, l) => a + textWidth(typeof l === 'string' ? l : l.text) + 12, 0) + 6,
    caption ? textWidth(caption) + 12 : 0,
  );
  return Math.min(Math.max(x, w / 2 + 6), 954 - w / 2);
}

function PhaseBar({ phase }: { phase: number }) {
  return (
    <Html x={10} y={6} w={940} h={36}>
      <div style={{ display: 'flex', gap: 5, alignItems: 'center', whiteSpace: 'nowrap' }}>
        {PHASES.map((ph, i) => {
          const done = i < phase;
          const now = i === phase;
          return (
            <span
              key={ph}
              style={{
                padding: '2px 9px',
                borderRadius: 999,
                fontSize: 13.5,
                border: `1.5px solid ${now ? 'var(--c-dns)' : done ? 'var(--c-ok)' : 'var(--line-2)'}`,
                background: now ? 'var(--c-dns)' : 'transparent',
                color: now ? 'var(--bg)' : done ? 'var(--c-ok)' : 'var(--muted)',
              }}
            >
              {done ? '✓ ' : ''}
              {i + 1}. {ph}
            </span>
          );
        })}
      </div>
    </Html>
  );
}

const card = (tone: Tone, on = true): CSSProperties => ({
  border: `${on ? 2 : 1.5}px solid var(--c-${tone})`,
  borderRadius: 12,
  padding: '6px 12px',
  background: 'var(--panel)',
  opacity: on ? 1 : 0.35,
});

function ReqView({ req }: { req: number }) {
  const ul: CSSProperties = { margin: '4px 0 0', paddingLeft: 18 };
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gap: 10 }}>
        <div style={card('dns')}>
          <b>Đề bài:</b> "Thiết kế dịch vụ rút gọn link kiểu bit.ly." Người dùng đưa vào URL dài, nhận lại link dạng{' '}
          <code>s.vn/2crtgcn</code>; ai mở link ngắn sẽ được chuyển tới URL gốc.
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 0.8fr', gap: 10 }}>
          <div style={card('app', req >= 1)}>
            <b>Chức năng</b>
            <ul style={ul}>
              <li>Tạo link ngắn từ URL dài (mã 7 ký tự)</li>
              <li>Mở link ngắn → redirect tới URL gốc</li>
              <li>Alias tuỳ chọn: s.vn/tet-sale</li>
              <li>Hạn sử dụng (tuỳ chọn)</li>
              <li>Thống kê số click theo ngày</li>
            </ul>
          </div>
          <div style={card('kernel', req >= 2)}>
            <b>Phi chức năng</b>
            <ul style={ul}>
              <li>Redirect luôn sống (HA): link in trên poster không được chết</li>
              <li>Redirect nhanh: p99 &lt; 50 ms</li>
              <li>Link đã tạo không bao giờ mất</li>
              <li>Mã khó đoán (không lộ link riêng)</li>
              <li>
                Đọc : ghi ≈ <b>100 : 1</b>
              </li>
            </ul>
          </div>
          <div style={card('muted', req >= 1)}>
            <b>Ngoài phạm vi</b>
            <ul style={ul}>
              <li>Sửa đích của link</li>
              <li>Trang quản trị, tài khoản</li>
              <li>Thống kê thời gian thực tới từng giây</li>
            </ul>
          </div>
        </div>
        <div style={{ ...card('ok', req >= 2), fontSize: 14 }}>
          <b>Câu hỏi nên hỏi lại:</b> bao nhiêu link mới mỗi tháng? giữ link bao lâu? có cần thống kê chính xác tuyệt đối không? cùng một URL
          tạo hai lần thì ra một mã hay hai?
        </div>
      </div>
    </Html>
  );
}

function EstView({ n }: { n: number }) {
  const th: CSSProperties = { textAlign: 'left', padding: '4px 8px', color: 'var(--muted)', fontWeight: 400 };
  const td: CSSProperties = { padding: '5px 8px', borderTop: '1px solid var(--line-2)', verticalAlign: 'top' };
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ ...card('dns'), padding: '6px 10px' }}>
        <div style={{ marginBottom: 4 }}>
          <b>Giả định:</b> 100 triệu link mới/tháng · đọc:ghi = 100:1 · giữ 5 năm · ~500 byte/link · cao điểm = 3 × trung bình
        </div>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
          <thead>
            <tr>
              <th style={{ ...th, width: 120 }}>Đại lượng</th>
              <th style={{ ...th, width: 250 }}>Phép tính</th>
              <th style={{ ...th, width: 210 }}>Kết quả</th>
              <th style={th}>→ Hệ quả thiết kế</th>
            </tr>
          </thead>
          <tbody>
            {EST_ROWS.map((row, i) => (
              <tr
                key={row.what}
                style={{
                  opacity: i < n ? 1 : 0.15,
                  background: i >= n - (n === 4 ? 2 : n === 6 ? 2 : 1) && i < n ? 'color-mix(in srgb, var(--c-dns) 14%, transparent)' : undefined,
                }}
              >
                <td style={td}>{row.what}</td>
                <td style={{ ...td, fontFamily: 'var(--mono)', fontSize: 12 }}>{row.calc}</td>
                <td style={{ ...td, fontWeight: 700 }}>{row.val}</td>
                <td style={td}>{row.so}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div style={{ ...card('muted'), marginTop: 10, fontSize: 14 }}>
        <b>Mẹo nhẩm:</b> 1 ngày ≈ 86 400 s ≈ 10<sup>5</sup> s · 1 tháng ≈ 2.6 triệu s · "X triệu/tháng" ≈ X / 2.6 mỗi giây · 1 tỉ × 1 KB = 1 TB.
        Chỉ cần đúng bậc độ lớn; mỗi con số phải dẫn tới một quyết định ở cột cuối.
      </div>
    </Html>
  );
}

function ApiView({ hl }: { hl: 'api' | 'schema' }) {
  const m = (method: string, tone: Tone) => (
    <span
      style={{
        fontFamily: 'var(--mono)',
        fontSize: 11.5,
        padding: '0 6px',
        borderRadius: 5,
        background: `var(--c-${tone})`,
        color: 'var(--bg)',
        marginRight: 6,
      }}
    >
      {method}
    </span>
  );
  const mono: CSSProperties = { fontFamily: 'var(--mono)', fontSize: 12 };
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gridTemplateColumns: '1.1fr 1fr', gap: 12 }}>
        <div style={card('app', hl === 'api')}>
          <b>API</b>
          <div style={{ marginTop: 6 }}>
            {m('POST', 'app')}
            <span style={mono}>/api/v1/links</span>
          </div>
          <div style={{ ...mono, color: 'var(--muted)', margin: '2px 0 0 10px' }}>{'{ long_url, alias?, expire_at? }'}</div>
          <div style={{ ...mono, margin: '2px 0 0 10px' }}>→ 201 {'{ code, short_url }'}</div>
          <div style={{ ...mono, color: 'var(--c-danger)', margin: '2px 0 8px 10px' }}>400 · 409 alias trùng · 429</div>
          <div>
            {m('GET', 'ok')}
            <span style={mono}>/{'{code}'}</span> <i style={{ color: 'var(--muted)' }}>(đường nóng)</i>
          </div>
          <div style={{ ...mono, margin: '2px 0 0 10px' }}>→ 302/301 Location: long_url</div>
          <div style={{ ...mono, color: 'var(--c-danger)', margin: '2px 0 8px 10px' }}>404 không có / hết hạn</div>
          <div>
            {m('GET', 'ok')}
            <span style={mono}>/api/v1/links/{'{code}'}/stats</span>
          </div>
          <div style={{ marginTop: 10, fontSize: 14, color: 'var(--muted)' }}>
            API key ở header Authorization → rate limit theo key, chống tạo link spam.
          </div>
        </div>
        <div style={card('kernel', hl === 'schema')}>
          <b>Bảng links</b> <span style={{ color: 'var(--muted)' }}>(DB chính)</span>
          <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 6, ...mono }}>
            <tbody>
              {[
                ['code', 'VARCHAR(7)', 'PK, shard key'],
                ['long_url', 'TEXT', ''],
                ['user_id', 'BIGINT', ''],
                ['created_at', 'TIMESTAMP', ''],
                ['expire_at', 'TIMESTAMP', 'có thể null'],
              ].map((c) => (
                <tr key={c[0]}>
                  <td style={{ padding: '2px 4px', fontWeight: 700 }}>{c[0]}</td>
                  <td style={{ padding: '2px 4px' }}>{c[1]}</td>
                  <td style={{ padding: '2px 4px', color: 'var(--muted)' }}>{c[2]}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ marginTop: 8, fontSize: 14 }}>
            Truy vấn nóng duy nhất: <span style={mono}>WHERE code = ?</span>
            <br />→ key-value, chia shard theo <span style={mono}>hash(code)</span>.
          </div>
          <div style={{ marginTop: 8, fontSize: 14, color: 'var(--muted)' }}>
            Click: kho phân tích riêng, <span style={mono}>(code, minute) → count</span>
          </div>
        </div>
      </div>
    </Html>
  );
}

function SidePanel({ s, byHash, rc }: { s: S; byHash: boolean; rc: string }) {
  return (
    <Html x={760} y={52} w={190} h={408}>
      <div style={{ display: 'grid', gap: 8 }}>
        <MiniTable
          title="Số liệu ước lượng"
          tone="dns"
          head={[]}
          rows={[
            ['ghi', `~${qps(E.wq)}/s`],
            ['đọc', `~${qps(E.rq)}/s`],
            ['5 năm', bytes(E.storage)],
            ['cache', bytes(E.cache)],
            ['mã', '7 ký tự'],
          ]}
        />
        <MiniTable
          title="Cấu hình"
          tone="app"
          head={[]}
          rows={[
            ['sinh mã', byHash ? 'hash' : 'base62(ID)'],
            ['redirect', rc],
          ]}
        />
        <MiniTable
          title="Click"
          tone={s.real > s.seen ? 'danger' : 'ok'}
          head={[]}
          rows={[
            ['người bấm', String(s.real)],
            ['server đếm', String(s.seen)],
          ]}
        />
        <MiniTable title="Cache trình duyệt" tone={s.browser ? 'kernel' : 'muted'} head={[]} rows={s.browser ? [[s.browser]] : []} />
      </div>
    </Html>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const byHash = String(inputs.gen ?? 'id') === 'hash';
  const rc = String(inputs.redirect ?? '302');
  const on = (n: Node) => s.shown.includes(n);
  const h = (n: Node) => s.hl.includes(n);
  const p = s.pkt;
  const box = (n: Node, title: string, sub: string, tone: Tone, children?: ReactNode) => {
    if (!on(n)) return null;
    const [x, y, w, hh] = G[n];
    return (
      <Box key={n} x={x} y={y} w={w} h={hh} title={title} sub={sub} tone={tone} active={h(n)}>
        {children}
      </Box>
    );
  };
  const mono: CSSProperties = { fontFamily: 'var(--mono)', fontSize: 11.5, lineHeight: 1.45 };

  return (
    <Stage label="Thiết kế dịch vụ rút gọn link">
      <PhaseBar phase={s.phase} />
      {s.view === 'req' && <ReqView req={s.req} />}
      {s.view === 'est' && <EstView n={s.est} />}
      {s.view === 'api' && <ApiView hl={s.apiHl} />}
      {s.view === 'arch' && (
        <>
          {WIRES.map(([a, b, f, t]) =>
            on(a) && on(b) ? <Wire key={a + b} from={f} to={t} tone={b === 'kafka' || b === 'worker' ? 'dns' : 'net'} active={h(a) && h(b)} /> : null,
          )}
          {box('dest', 'Trang đích', 'shop.vn', 'muted')}
          {box('client', 'Trình duyệt', 'người dùng', 'app')}
          {box('lb', 'LB', 'TLS · L7', 'net')}
          {box(
            'api',
            'API server',
            'stateless × N',
            'app',
            s.pills.map((pl, i) => <Pill key={i} x={10} y={50 + i * 26} text={pl.text} tone={pl.tone} />),
          )}
          {box(
            'idgen',
            byHash ? 'Hash + check' : 'ID generator',
            byHash ? 'không cần dịch vụ riêng' : 'khối ID / Snowflake',
            'dns',
            <Html x={8} y={46} w={149} h={48}>
              <div style={mono}>
                {s.gen.map((g, i) => (
                  <div key={i}>{g}</div>
                ))}
              </div>
            </Html>,
          )}
          {box(
            'cache',
            'Redis cache',
            'u:{code} → long_url · TTL 1 ngày',
            'kernel',
            <Html x={8} y={46} w={254} h={58}>
              <div style={mono}>
                {s.cache.map((c, i) => (
                  <div key={i} style={{ background: i === s.cacheHl ? 'color-mix(in srgb, var(--c-kernel) 25%, transparent)' : undefined }}>
                    {c}
                  </div>
                ))}
              </div>
            </Html>,
          )}
          {box(
            'db',
            'DB links',
            '4 shard theo hash(code) + replica',
            'net',
            <Html x={8} y={46} w={254} h={100}>
              <table style={{ width: '100%', borderCollapse: 'collapse', ...mono, whiteSpace: 'nowrap' }}>
                <thead>
                  <tr style={{ color: 'var(--muted)', fontFamily: 'var(--hand)', fontSize: 13 }}>
                    <td style={{ padding: '1px 4px', width: 70 }}>code</td>
                    <td style={{ padding: '1px 4px' }}>long_url</td>
                    <td style={{ padding: '1px 4px', width: 34 }}>shard</td>
                  </tr>
                </thead>
                <tbody>
                  {s.rows.map((rw, i) => (
                    <tr
                      key={i}
                      style={{
                        borderTop: '1px solid color-mix(in srgb, var(--c-net) 30%, transparent)',
                        background: i === s.rowHl ? `color-mix(in srgb, var(--c-${rw.tag === 'clash' ? 'danger' : 'net'}) 25%, transparent)` : undefined,
                      }}
                    >
                      <td style={{ padding: '2px 4px', color: rw.tag === 'clash' ? 'var(--c-danger)' : undefined, fontWeight: rw.tag ? 700 : 400 }}>
                        {rw.code}
                      </td>
                      <td style={{ padding: '2px 4px', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 140 }}>{rw.url}</td>
                      <td style={{ padding: '2px 4px' }}>{shardOf(rw.code)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Html>,
          )}
          {box(
            'kafka',
            'Kafka',
            'topic: clicks',
            'dns',
            <Slots x={12} y={58} items={s.events.map((e) => ({ id: e, text: e, tone: 'dns' as Tone }))} capacity={3} slotW={44} slotH={28} />,
          )}
          {box(
            'worker',
            'Click worker → OLAP',
            'gộp theo (code, phút)',
            'ok',
            <Html x={8} y={46} w={254} h={52}>
              <div style={mono}>
                {s.counts.length ? s.counts.map((c, i) => <div key={i}>{c}</div>) : <i style={{ color: 'var(--muted)' }}>(chưa có click)</i>}
              </div>
            </Html>,
          )}
          {p && (
            <Packet key={p.key} x={clampX(AT[p.at][0], p.layers, p.caption)} y={AT[p.at][1]} layers={p.layers} caption={p.caption} />
          )}
          <SidePanel s={s} byHash={byHash} rc={rc} />
        </>
      )}
      <Html x={10} y={466} w={940} h={70}>
        <div
          style={{
            borderTop: '1.5px dashed var(--line-2)',
            paddingTop: 6,
            fontSize: 15,
            color: s.status.tone === 'muted' ? 'var(--text)' : `var(--c-${s.status.tone})`,
          }}
        >
          {s.status.text}
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>1. Làm rõ yêu cầu</h2>
      <p>
        Rút gọn link là câu hỏi system design "khởi động" kinh điển vì nó nhỏ nhưng chạm đủ các chủ đề: sinh ID, lưu trữ key-value, cache,
        sharding, HTTP redirect và xử lý bất đồng bộ. Trước khi vẽ, chốt với người phỏng vấn:
      </p>
      <ul>
        <li>
          <b>Chức năng</b>: tạo link ngắn, redirect, alias tuỳ chọn, hạn sử dụng, thống kê click.
        </li>
        <li>
          <b>Phi chức năng</b>: redirect sẵn sàng rất cao và nhanh (p99 &lt; 50 ms); link không mất; mã khó đoán; đọc gấp ~100 lần ghi.
        </li>
        <li>
          <b>Ngoài phạm vi</b>: sửa link, trang quản trị, thống kê thời gian thực.
        </li>
      </ul>

      <h2>2. Ước lượng (100 triệu link/tháng)</h2>
      <table>
        <thead>
          <tr>
            <th>Đại lượng</th>
            <th>Phép tính</th>
            <th>Kết quả</th>
          </tr>
        </thead>
        <tbody>
          {EST_ROWS.map((r) => (
            <tr key={r.what}>
              <td>{r.what}</td>
              <td>
                <code>{r.calc}</code>
              </td>
              <td>{r.val}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        Mẹo nhớ: 1 ngày ≈ 86 400 giây ≈ 10<sup>5</sup>; 1 tháng ≈ 2.6 × 10<sup>6</sup> giây. "X triệu mỗi tháng" ≈ X/2.6 mỗi giây. Ước lượng
        không cần đúng tới đơn vị, chỉ cần đúng bậc độ lớn, và <b>mỗi con số phải dẫn tới một quyết định</b> (cache, shard, độ dài mã).
      </p>

      <h2>3. API và mô hình dữ liệu</h2>
      <pre>
        <code>{`POST /api/v1/links   { long_url, alias?, expire_at? }  → 201 { code, short_url }
GET  /{code}                                             → 302 Location: long_url | 404
GET  /api/v1/links/{code}/stats                          → click theo ngày

links(code PK, long_url, user_id, created_at, expire_at)`}</code>
      </pre>
      <p>
        Đường nóng chỉ có <code>WHERE code = ?</code>: đây là mẫu key-value thuần, nên <code>code</code> vừa là khoá chính vừa là shard key.
        Click không lưu ở bảng này (xem mục 6).
      </p>

      <h2>4. Kiến trúc tổng thể</h2>
      <p>
        Client → Load balancer → API server stateless → Redis (cache-aside) → DB chia shard theo <code>hash(code)</code>. Bên cạnh: bộ sinh
        mã (ID generator hoặc hàm băm), Kafka + click worker → kho phân tích (ClickHouse). Liên quan:{' '}
        <a href="#/lesson/load-balancing">Load balancing</a>, <a href="#/lesson/stateless-scaling">Stateless scaling</a>,{' '}
        <a href="#/lesson/cache-aside">Cache-aside</a>, <a href="#/lesson/sharding">Sharding</a>.
      </p>

      <h2>5. Đi sâu: sinh mã</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Base62 của ID (sequence/Snowflake)</th>
            <th>Băm URL + kiểm tra trùng</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Va chạm</td>
            <td>Không bao giờ</td>
            <td>Có, phải insert nguyên tử và thử lại với muối</td>
          </tr>
          <tr>
            <td>Cần dịch vụ phụ</td>
            <td>Nguồn ID (cấp theo khối để không nghẽn) hoặc Snowflake</td>
            <td>Không</td>
          </tr>
          <tr>
            <td>Đoán được mã</td>
            <td>Có nếu dùng thẳng ID tăng dần → trộn bằng hoán vị bí mật</td>
            <td>Không</td>
          </tr>
          <tr>
            <td>Cùng URL → cùng mã</td>
            <td>Không (mỗi lần tạo một ID mới)</td>
            <td>Có (muối 0), tiện khi muốn chống tạo trùng</td>
          </tr>
          <tr>
            <td>Chi phí ghi</td>
            <td>1 lần ghi</td>
            <td>1 lần + mỗi va chạm thêm 1 round-trip</td>
          </tr>
        </tbody>
      </table>
      <p>
        Phương án thứ ba hay gặp: <b>sinh sẵn mã ngẫu nhiên</b> vào một bảng "mã chưa dùng" (key generation service), API server lấy ra theo
        lô. Không va chạm, không đoán được, đổi lại phải quản lý thêm một kho mã.
      </p>

      <h2>6. Đi sâu: 301 hay 302, và đếm click</h2>
      <ul>
        <li>
          <b>301 Moved Permanently</b>: trình duyệt (và đôi khi proxy) nhớ ánh xạ, lần sau đi thẳng. Giảm tải, nhưng mất số liệu click lặp
          lại và <b>không thu hồi được</b> link đã bị báo độc hại ở những trình duyệt đã cache.
        </li>
        <li>
          <b>302 Found / 307</b>: mỗi click đều qua server. Tốn tải hơn nhưng đếm được, đổi đích được, chặn được. Lựa chọn phổ biến khi thống
          kê là tính năng bán được tiền.
        </li>
      </ul>
      <p>
        Đếm click <b>không</b> nằm trên đường nóng: <code>UPDATE … clicks = clicks + 1</code> mỗi request biến link viral thành hot row bị khoá
        liên tục. Bắn event vào Kafka (không chờ), worker gom lô theo <code>(code, phút)</code> rồi ghi một lần. Xem{' '}
        <a href="#/lesson/kafka">Kafka</a>, <a href="#/lesson/message-queue">Message queue</a>.
      </p>

      <h2>7. Đánh đổi</h2>
      <ul>
        <li>SQL chia shard hay KV store (DynamoDB/Cassandra): KV scale ngang sẵn, SQL quen thuộc và có ràng buộc UNIQUE cho alias.</li>
        <li>Đếm click bất đồng bộ: nhanh, nhưng có thể mất vài click khi server sập, hoặc đếm dư khi worker đọc lại lô (at-least-once).</li>
        <li>TTL cache dài: ít trượt hơn, nhưng link bị xoá/chặn vẫn còn sống trong cache tới khi hết hạn → xoá cache chủ động khi chặn.</li>
      </ul>

      <h2>8. Điểm nghẽn và sự cố</h2>
      <ul>
        <li>
          <b>Hot key</b>: cache cục bộ vài giây trong mỗi API server, nhân bản key nóng, hoặc phục vụ redirect từ{' '}
          <a href="#/lesson/cdn">CDN</a> edge.
        </li>
        <li>
          <b>Cache stampede</b> khi key nóng hết hạn: single-flight / lock khi nạp lại (bài <a href="#/lesson/redis-cache">Redis cache</a>).
        </li>
        <li>
          <b>Quét mã ngẫu nhiên</b>: negative cache cho 404, Bloom filter, <a href="#/lesson/rate-limiting">rate limit</a> theo IP.
        </li>
        <li>
          <b>Thêm shard</b>: <code>% N</code> buộc dời gần hết dữ liệu; dùng <a href="#/lesson/consistent-hashing">consistent hashing</a>.
        </li>
        <li>
          <b>Sập Redis</b>: redirect vẫn chạy (chậm hơn) nhờ DB và replica; cần giới hạn kết nối để DB không bị đánh sập dây chuyền.
        </li>
      </ul>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"Băm MD5 rồi lấy 7 ký tự là đủ, không cần kiểm tra."</b> Với hàng tỉ link, va chạm là chắc chắn. Phải insert nguyên tử.
        </li>
        <li>
          <b>"Dùng auto-increment của một DB là xong."</b> Một DB duy nhất cấp ID là điểm nghẽn và điểm chết; mã còn đoán được.
        </li>
        <li>
          <b>"301 luôn tốt hơn vì nhanh hơn."</b> Nhanh hơn cho lần bấm lặp lại, nhưng bạn mất quyền kiểm soát link vĩnh viễn.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Xem status và Location của một link rút gọn thật
curl -sI https://bit.ly/3xyz | grep -iE "^(HTTP|location|cache-control)"

# Xem Redis đang nhận gì (chỉ dùng ở máy dev)
redis-cli MONITOR | grep "u:"

# Truy vấn theo khoá chính có dùng index không
EXPLAIN ANALYZE SELECT long_url FROM links WHERE code = '2crtgcn';`}</code>
      </pre>
      <p>
        Bài tiếp theo trong chặng: <a href="#/lesson/news-feed">News feed</a>, <a href="#/lesson/notification-system">Hệ thống thông báo</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'url-shortener',
  section: 'design',
  level: 'Senior',
  order: 761,
  title: 'System design: URL shortener',
  short: 'URL shortener',
  summary: 'Thiết kế dịch vụ rút gọn link: sinh mã, lưu trữ, cache, redirect 301/302, đếm click, và scale tới hàng tỉ link.',
  code: [
    { name: 'estimate', lang: 'go', source: '', variants: ESTIMATE, caption: 'Ước lượng tải và dung lượng' },
    { name: 'api.txt', lang: 'text', source: API_TXT, caption: 'API và schema' },
    { name: 'service', lang: 'go', source: '', variants: SERVICE, caption: 'API server: tạo link, redirect, đếm click' },
  ],
  inputs: [
    {
      key: 'gen',
      label: 'Cách sinh mã ngắn',
      type: 'select',
      options: [
        { value: 'id', label: 'Base62 của ID (sequence / Snowflake)' },
        { value: 'hash', label: 'Băm URL + kiểm tra trùng' },
      ],
    },
    {
      key: 'redirect',
      label: 'Kiểu redirect',
      type: 'select',
      options: [
        { value: '302', label: '302 Found (mỗi click về server)' },
        { value: '301', label: '301 Moved Permanently (trình duyệt nhớ)' },
      ],
    },
  ],
  defaults: { gen: 'id', redirect: '302' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Client / API server / request' },
    { tone: 'net', label: 'Load balancer / DB' },
    { tone: 'kernel', label: 'Cache (Redis)' },
    { tone: 'dns', label: 'Sinh mã / Kafka / bước hiện tại' },
    { tone: 'ok', label: 'Thành công / đếm click' },
    { tone: 'danger', label: 'Va chạm / cache miss / mất số liệu' },
  ],
};

export default lesson;
