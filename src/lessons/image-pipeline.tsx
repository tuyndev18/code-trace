import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Ack = 'auto' | 'after';
type WSt = 'idle' | 'busy' | 'crash' | 'backoff' | 'off';

interface Stat {
  v: string;
  tone: Tone;
}
interface Series {
  label: string;
  tone: Tone;
  pts: [number, number][];
  dashed?: boolean;
}
interface Chart {
  title: string;
  xMax: number;
  yMax: number;
  xL: string;
  xR: string;
  yTop: string;
  series: Series[];
  vline?: { x: number; label: string; tone: Tone };
  dot?: { x: number; y: number; tone: Tone };
}
interface Cell {
  t: string;
  tone?: Tone;
}
interface Side {
  title: string;
  head: string[];
  rows: Cell[][];
  tone: Tone;
  hl?: number;
}
interface S {
  phase: string;
  mode: 'sim' | 'compare' | 'choose';
  async: boolean;
  seller: string;
  api: { sub: string; tone: Tone };
  q: { sub: string; tone: Tone };
  workers: WSt[];
  wSub: string;
  s3img: string;
  db: string;
  dlq: { sub: string; tone: Tone };
  retry: string;
  flow: string[];
  chart: Chart | null;
  tl: { t: string; e: string; tone?: Tone }[];
  side: Side | null;
  stats: { arr: Stat; cap: Stat; backlog: Stat; wait: Stat; lost: Stat; dlq: Stat };
}

const LAMBDA = 167; // ảnh/giây lúc cao điểm (10.000/phút)
const LAMBDA_OFF = 33; // ngoài cao điểm (2.000/phút)
const PEAK_MIN = 60; // cao điểm 19:00–20:00
const PER_POD = 6; // ảnh/giây mỗi worker pod (2 vCPU, prefetch 4)
const CPU_S = 0.3; // giây CPU mỗi ảnh (decode + 3 cỡ + encode)
const API_CORES = 12; // 6 pod × 2 vCPU
const NEED = Math.ceil(LAMBDA / PER_POD); // 28 pod
const T_CRASH = 20; // phút: một worker chết
const T_POISON = 10; // phút: ảnh bom tới
const T_FIX = 25; // phút: on-call xoá tay message độc
const LOOP_CAP = 0.35; // công suất còn lại khi poison lặp

const fmt = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const dec = (n: number, d = 1) => n.toFixed(d).replace('.', ',');
const clock = (min: number, sec = 0) => {
  const t = 19 * 3600 + Math.round(min * 60 + sec);
  return `${Math.floor(t / 3600)}:${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
};
const hm = (min: number) => clock(min).slice(0, -3);
function mins(sec: number) {
  if (sec < 90) return `${Math.round(sec)} s`;
  const m = sec / 60;
  return m < 90 ? `${Math.round(m)} phút` : `${dec(m / 60)} giờ`;
}

interface Sim {
  pts: [number, number][];
  at: (m: number) => number;
  peak: number;
  peakAt: number;
  drainAt: number | null;
  pods: number[];
}
/** Mô phỏng theo phút từ 19:00 tới 21:00. cap(m, B) = ảnh/giây xử lý được ở phút m. */
function simulate(cap: (m: number, b: number) => number, until = 120): Sim {
  let b = 0;
  const pts: [number, number][] = [[0, 0]];
  const arr = [0];
  const pods: number[] = [];
  let peak = 0;
  let peakAt = 0;
  let drainAt: number | null = null;
  for (let m = 0; m < until; m++) {
    const lam = m < PEAK_MIN ? LAMBDA : LAMBDA_OFF;
    const c = cap(m, b);
    pods.push(c / PER_POD);
    b = Math.max(0, b + (lam - c) * 60);
    pts.push([m + 1, b / 1000]);
    arr.push(b);
    if (b > peak) {
      peak = b;
      peakAt = m + 1;
    }
    if (drainAt === null && peak > 0 && b === 0 && m + 1 > peakAt) drainAt = m + 1;
  }
  return { pts, at: (m) => arr[Math.max(0, Math.min(arr.length - 1, Math.round(m)))], peak, peakAt, drainAt, pods };
}
function kedaPods(prevDesired: number) {
  return Math.max(4, Math.min(40, prevDesired));
}
function simKeda() {
  let desired = 6;
  return simulate((m, b) => {
    const pods = kedaPods(desired);
    const lam = m < PEAK_MIN ? LAMBDA : LAMBDA_OFF;
    desired = Math.max(Math.ceil(lam / PER_POD), Math.ceil(b / 100));
    return pods * PER_POD;
  });
}

/* ---------------- Code ---------------- */

const UPLOAD: CodeFile['variants'] = {
  go: {
    file: 'upload.go',
    source: `// upload.go: API nhận ảnh (net/http + pgx + aws-sdk-go-v2 + amqp091-go)

// ❌ Ngây thơ: resize ngay trong request
func uploadNaive(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 20<<20)
	file, _, err := r.FormFile("image") // ảnh gốc ~4 MB nằm trong RAM pod API «nRecv»
	if err != nil { http.Error(w, "bad image", 400); return }
	orig, _ := io.ReadAll(file) «nRecv»
	id := newID()
	for _, size := range []int{320, 1024, 2048} { // ~0,3 s CPU / ảnh, giải nén 12 MP ≈ 48 MB RAM «nResize»
		out, err := resizeJPEG(orig, size) «nResize»
		if err != nil { http.Error(w, "resize failed", 500); return }
		s3c.PutObject(r.Context(), &s3.PutObjectInput{Bucket: &bucket, Key: aws.String(fmt.Sprintf("img/%s/%d.jpg", id, size)), Body: bytes.NewReader(out)}) «nStore»
	}
	db.Exec(r.Context(), "INSERT INTO images (id, seller_id, status) VALUES ($1, $2, 'ready')", id, sellerOf(r)) «nStore»
	writeJSON(w, 201, map[string]string{"id": id})
}

// ✅ Bước 1: cấp URL ký sẵn, app của người bán PUT ảnh gốc thẳng lên S3
func presignUpload(w http.ResponseWriter, r *http.Request) {
	id, key := newID(), "orig/"+newID()
	req, _ := presigner.PresignPutObject(r.Context(), &s3.PutObjectInput{Bucket: &bucket, Key: &key, ContentType: aws.String("image/jpeg")}, s3.WithPresignExpires(10*time.Minute)) «preSign»
	db.Exec(r.Context(), "INSERT INTO images (id, seller_id, status, orig_key) VALUES ($1, $2, 'uploading', $3)", id, sellerOf(r), key) «preSign»
	writeJSON(w, 200, map[string]string{"id": id, "url": req.URL})
}

// ✅ Bước 2: app báo đã upload xong → đổi trạng thái, đẩy việc vào hàng đợi, trả 202
func completeUpload(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	tag, _ := db.Exec(r.Context(), "UPDATE images SET status = 'processing', queued_at = now() WHERE id = $1 AND seller_id = $2 AND status = 'uploading'", id, sellerOf(r)) «complete»
	if tag.RowsAffected() == 0 { w.WriteHeader(409); return } // gọi lần 2: không đẩy việc trùng «complete»
	body, _ := json.Marshal(Job{ImageID: id})
	err := ch.PublishWithContext(r.Context(), "", "images", true, false, amqp.Publishing{DeliveryMode: amqp.Persistent, MessageId: id, Body: body}) // kênh bật publisher confirm «publish»
	if err != nil { slog.Warn("publish lỗi, sweeper sẽ đẩy lại", "id", id) } // ảnh 'processing' quá 10 phút → đẩy lại «publish»
	writeJSON(w, 202, map[string]string{"id": id, "status": "processing"}) «publish»
}
`,
  },
  node: {
    file: 'upload.ts',
    source: `// upload.ts: API nhận ảnh (express + multer + sharp + pg + amqplib + @aws-sdk/client-s3)

// ❌ Ngây thơ: resize ngay trong request
app.post("/images", multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 << 20 } }).single("image"), async (req, res) => {
  const orig = req.file!.buffer; // ảnh gốc ~4 MB nằm trong RAM pod API «nRecv»
  const id = newId();
  for (const size of [320, 1024, 2048]) { // ~0,3 s CPU / ảnh trên threadpool của libuv (mặc định 4 luồng) «nResize»
    const out = await sharp(orig).resize(size, size, { fit: "inside" }).jpeg({ quality: 80 }).toBuffer(); «nResize»
    await s3.send(new PutObjectCommand({ Bucket, Key: \`img/\${id}/\${size}.jpg\`, Body: out })); «nStore»
  }
  await pool.query("INSERT INTO images (id, seller_id, status) VALUES ($1, $2, 'ready')", [id, req.sellerId]); «nStore»
  res.status(201).json({ id });
});

// ✅ Bước 1: cấp URL ký sẵn, app của người bán PUT ảnh gốc thẳng lên S3
app.post("/images/presign", async (req, res) => {
  const id = newId(), Key = \`orig/\${newId()}\`;
  const url = await getSignedUrl(s3, new PutObjectCommand({ Bucket, Key, ContentType: "image/jpeg" }), { expiresIn: 600 }); «preSign»
  await pool.query("INSERT INTO images (id, seller_id, status, orig_key) VALUES ($1, $2, 'uploading', $3)", [id, req.sellerId, Key]); «preSign»
  res.json({ id, url });
});

// ✅ Bước 2: app báo đã upload xong → đổi trạng thái, đẩy việc vào hàng đợi, trả 202
app.post("/images/:id/complete", async (req, res) => {
  const { rowCount } = await pool.query( «complete»
    "UPDATE images SET status = 'processing', queued_at = now() WHERE id = $1 AND seller_id = $2 AND status = 'uploading'", [req.params.id, req.sellerId]); «complete»
  if (rowCount === 0) return res.sendStatus(409); // gọi lần 2: không đẩy việc trùng «complete»
  const ok = ch.sendToQueue("images", Buffer.from(JSON.stringify({ imageId: req.params.id })), { persistent: true, messageId: req.params.id }); «publish»
  if (!ok) await once(ch, "drain"); // buffer kênh đầy: chờ (ConfirmChannel để chắc broker đã nhận) «publish»
  res.status(202).json({ id: req.params.id, status: "processing" }); «publish»
});
`,
  },
  java: {
    file: 'ImageController.java',
    source: `// ImageController.java: API nhận ảnh (Spring Boot + Thumbnailator + AWS SDK v2 + spring-amqp)
@RestController
@RequiredArgsConstructor
class ImageController {
  // ❌ Ngây thơ: resize ngay trong request
  @PostMapping("/images")
  ResponseEntity<?> uploadNaive(@RequestParam("image") MultipartFile file, @RequestAttribute long sellerId) throws IOException {
    byte[] orig = file.getBytes(); // ảnh gốc ~4 MB nằm trong heap «nRecv»
    String id = newId();
    for (int size : new int[] {320, 1024, 2048}) { // ~0,3 s CPU / ảnh, chiếm 1 trong 200 luồng Tomcat «nResize»
      var out = new ByteArrayOutputStream();
      Thumbnails.of(new ByteArrayInputStream(orig)).size(size, size).outputFormat("jpg").toOutputStream(out); «nResize»
      s3.putObject(b -> b.bucket(BUCKET).key("img/%s/%d.jpg".formatted(id, size)), RequestBody.fromBytes(out.toByteArray())); «nStore»
    }
    jdbc.update("INSERT INTO images (id, seller_id, status) VALUES (?, ?, 'ready')", id, sellerId); «nStore»
    return ResponseEntity.status(201).body(Map.of("id", id));
  }

  // ✅ Bước 1: cấp URL ký sẵn, app của người bán PUT ảnh gốc thẳng lên S3
  @PostMapping("/images/presign")
  Map<String, String> presign(@RequestAttribute long sellerId) {
    String id = newId(), key = "orig/" + newId();
    var req = presigner.presignPutObject(b -> b.signatureDuration(Duration.ofMinutes(10)) «preSign»
        .putObjectRequest(p -> p.bucket(BUCKET).key(key).contentType("image/jpeg"))); «preSign»
    jdbc.update("INSERT INTO images (id, seller_id, status, orig_key) VALUES (?, ?, 'uploading', ?)", id, sellerId, key); «preSign»
    return Map.of("id", id, "url", req.url().toString());
  }

  // ✅ Bước 2: app báo đã upload xong → đổi trạng thái, đẩy việc vào hàng đợi, trả 202
  @PostMapping("/images/{id}/complete")
  ResponseEntity<?> complete(@PathVariable String id, @RequestAttribute long sellerId) {
    int n = jdbc.update("UPDATE images SET status = 'processing', queued_at = now() WHERE id = ? AND seller_id = ? AND status = 'uploading'", «complete»
        id, sellerId); «complete»
    if (n == 0) return ResponseEntity.status(409).build(); // gọi lần 2: không đẩy việc trùng «complete»
    rabbit.convertAndSend("images", new Job(id)); // persistent; bật publisher-confirm-type=correlated «publish»
    return ResponseEntity.accepted().body(Map.of("id", id, "status", "processing")); «publish»
  }
}
`,
  },
  csharp: {
    file: 'ImageEndpoints.cs',
    source: `// ImageEndpoints.cs: API nhận ảnh (ASP.NET Core + ImageSharp + AWSSDK.S3 + RabbitMQ.Client + Dapper)

// ❌ Ngây thơ: resize ngay trong request
app.MapPost("/images", async (IFormFile image, HttpContext ctx, IAmazonS3 s3, NpgsqlDataSource db) => {
    using var img = await Image.LoadAsync(image.OpenReadStream()); // giải nén 12 MP ≈ 48 MB ngay trong request «nRecv»
    var id = NewId();
    foreach (var size in new[] { 320, 1024, 2048 }) { // ~0,3 s CPU / ảnh, chiếm 1 luồng ThreadPool «nResize»
        using var copy = img.Clone(x => x.Resize(new ResizeOptions { Size = new Size(size, size), Mode = ResizeMode.Max })); «nResize»
        var dst = new MemoryStream(); await copy.SaveAsJpegAsync(dst); dst.Position = 0;
        await s3.PutObjectAsync(new PutObjectRequest { BucketName = Bucket, Key = $"img/{id}/{size}.jpg", InputStream = dst }); «nStore»
    }
    await using var conn = await db.OpenConnectionAsync();
    await conn.ExecuteAsync("INSERT INTO images (id, seller_id, status) VALUES (@id, @s, 'ready')", new { id, s = ctx.SellerId() }); «nStore»
    return Results.Created($"/images/{id}", new { id });
}).DisableAntiforgery();

// ✅ Bước 1: cấp URL ký sẵn, app của người bán PUT ảnh gốc thẳng lên S3
app.MapPost("/images/presign", async (HttpContext ctx, IAmazonS3 s3, NpgsqlDataSource db) => {
    var (id, key) = (NewId(), $"orig/{NewId()}");
    var url = await s3.GetPreSignedURLAsync(new GetPreSignedUrlRequest { BucketName = Bucket, Key = key, Verb = HttpVerb.PUT, Expires = DateTime.UtcNow.AddMinutes(10) }); «preSign»
    await using var conn = await db.OpenConnectionAsync();
    await conn.ExecuteAsync("INSERT INTO images (id, seller_id, status, orig_key) VALUES (@id, @s, 'uploading', @key)", new { id, s = ctx.SellerId(), key }); «preSign»
    return Results.Ok(new { id, url });
});

// ✅ Bước 2: app báo đã upload xong → đổi trạng thái, đẩy việc vào hàng đợi, trả 202
app.MapPost("/images/{id}/complete", async (string id, HttpContext ctx, NpgsqlDataSource db, IChannel ch) => {
    await using var conn = await db.OpenConnectionAsync();
    var n = await conn.ExecuteAsync( «complete»
        "UPDATE images SET status = 'processing', queued_at = now() WHERE id = @id AND seller_id = @s AND status = 'uploading'", new { id, s = ctx.SellerId() }); «complete»
    if (n == 0) return Results.Conflict(); // gọi lần 2: không đẩy việc trùng «complete»
    var props = new BasicProperties { Persistent = true, MessageId = id };
    await ch.BasicPublishAsync("", "images", true, props, JsonSerializer.SerializeToUtf8Bytes(new Job(id))); // kênh bật publisher confirm «publish»
    return Results.Accepted($"/images/{id}", new { id, status = "processing" }); «publish»
});
`,
  },
  rust: {
    file: 'upload.rs',
    source: `// upload.rs: API nhận ảnh (axum + image + aws-sdk-s3 + sqlx + lapin)

// ❌ Ngây thơ: resize ngay trong request
async fn upload_naive(State(app): State<App>, Seller(seller): Seller, mut mp: Multipart) -> Result<Json<Value>, AppError> {
    let field = mp.next_field().await?.ok_or(AppError::BadRequest)?;
    let orig = field.bytes().await?; // ảnh gốc ~4 MB trong RAM pod API «nRecv»
    let id = new_id();
    let img = image::load_from_memory(&orig)?; // giải nén 12 MP ≈ 48 MB ngay trên luồng của tokio! «nResize»
    for size in [320u32, 1024, 2048] { // ~0,3 s CPU / ảnh: chặn worker thread của runtime «nResize»
        let mut out = Cursor::new(Vec::new());
        img.thumbnail(size, size).write_to(&mut out, ImageFormat::Jpeg)?; «nResize»
        app.s3.put_object().bucket(BUCKET).key(format!("img/{id}/{size}.jpg")).body(out.into_inner().into()).send().await?; «nStore»
    }
    sqlx::query("INSERT INTO images (id, seller_id, status) VALUES ($1, $2, 'ready')").bind(&id).bind(seller).execute(&app.db).await?; «nStore»
    Ok(Json(json!({ "id": id })))
}

// ✅ Bước 1: cấp URL ký sẵn, app của người bán PUT ảnh gốc thẳng lên S3
async fn presign(State(app): State<App>, Seller(seller): Seller) -> Result<Json<Value>, AppError> {
    let (id, key) = (new_id(), format!("orig/{}", new_id()));
    let req = app.s3.put_object().bucket(BUCKET).key(&key).content_type("image/jpeg") «preSign»
        .presigned(PresigningConfig::expires_in(Duration::from_secs(600))?).await?; «preSign»
    sqlx::query("INSERT INTO images (id, seller_id, status, orig_key) VALUES ($1, $2, 'uploading', $3)").bind(&id).bind(seller).bind(&key).execute(&app.db).await?; «preSign»
    Ok(Json(json!({ "id": id, "url": req.uri() })))
}

// ✅ Bước 2: app báo đã upload xong → đổi trạng thái, đẩy việc vào hàng đợi, trả 202
async fn complete(State(app): State<App>, Seller(seller): Seller, Path(id): Path<String>) -> Result<StatusCode, AppError> {
    let n = sqlx::query("UPDATE images SET status = 'processing', queued_at = now() WHERE id = $1 AND seller_id = $2 AND status = 'uploading'") «complete»
        .bind(&id).bind(seller).execute(&app.db).await?.rows_affected(); «complete»
    if n == 0 { return Ok(StatusCode::CONFLICT); } // gọi lần 2: không đẩy việc trùng «complete»
    let props = BasicProperties::default().with_delivery_mode(2).with_message_id(id.clone().into());
    app.ch.basic_publish("", "images", BasicPublishOptions::default(), &serde_json::to_vec(&Job { image_id: id })?, props).await?.await?; // chờ confirm «publish»
    Ok(StatusCode::ACCEPTED) «publish»
}
`,
  },
};

const WORKER: CodeFile['variants'] = {
  go: {
    file: 'worker.go',
    source: `// worker.go: worker resize ảnh (amqp091-go + govips + aws-sdk-go-v2 + pgx)
func run(ctx context.Context, autoAck bool) {
	if autoAck {
		msgs, _ := ch.Consume("images", "worker", true, false, false, false, nil) // ❌ autoAck: broker coi là xong ngay khi GỬI, prefetch bị bỏ qua «autoAck»
		for m := range msgs { _ = handle(ctx, m) } // worker chết = mất mọi message đang nằm trong buffer «autoAck»
		return
	}
	ch.Qos(4, 0, false) // ✅ tối đa 4 message chưa ack mỗi worker «qos»
	msgs, _ := ch.Consume("images", "worker", false, false, false, false, nil) «qos»
	go func() { <-ctx.Done(); ch.Cancel("worker", false) }() // SIGTERM: ngừng nhận việc mới, làm nốt ≤ 4 ảnh rồi thoát «shutdown»
	for m := range msgs {
		switch err := handle(ctx, m); {
		case err == nil:
			m.Ack(false) // ack SAU khi ảnh đã lên S3 và DB đã ghi «ack»
		case errors.Is(err, errPermanent):
			markRejected(ctx, m, err); m.Ack(false) // ảnh hỏng: không retry, báo người bán «dead»
		default:
			retryLater(ctx, m); m.Ack(false) // lỗi tạm: chuyển sang hàng đợi trễ 10 s / 60 s / 5 phút «retry»
		}
	}
}

func handle(ctx context.Context, m amqp.Delivery) error {
	job := parseJob(m.Body)
	orig, err := download(ctx, job.OrigKey)
	if err != nil { return err }
	cfg, _, err := image.DecodeConfig(bytes.NewReader(orig)) // chỉ đọc header, chưa giải nén «validate»
	if err != nil || cfg.Width*cfg.Height > 50_000_000 { return fmt.Errorf("%w: %dx%d", errPermanent, cfg.Width, cfg.Height) } // chặn ảnh bom «validate»
	for _, size := range []int{320, 1024, 2048} {
		out, err := resizeJPEG(orig, size) // govips: Thumbnail + ExportJpeg «resize»
		if err != nil { return err }
		key := fmt.Sprintf("img/%s/%d.jpg", job.ImageID, size) // khoá cố định theo ảnh: chạy lại = ghi đè, không sinh file rác «outKey»
		if err := put(ctx, key, out); err != nil { return err } «outKey»
	}
	_, err = db.Exec(ctx, "UPDATE images SET status = 'ready', ready_at = now() WHERE id = $1 AND status <> 'ready'", job.ImageID) // chạy lại vô hại «dbReady»
	return err
}

func retryLater(ctx context.Context, m amqp.Delivery) {
	n, _ := m.Headers["x-retry"].(int32)
	if n >= 3 { ch.PublishWithContext(ctx, "", "images.dlq", false, false, withHeader(m, "x-error", "hết lượt thử")); return } «retry»
	q := []string{"images.retry.10s", "images.retry.60s", "images.retry.300s"}[n] // hết TTL → DLX đưa về "images" «retry»
	ch.PublishWithContext(ctx, "", q, false, false, withHeader(m, "x-retry", n+1)) «retry»
}
`,
  },
  node: {
    file: 'worker.ts',
    source: `// worker.ts: worker resize ảnh (amqplib + sharp + @aws-sdk/client-s3 + pg)
export async function run() {
  // ❌ { noAck: true }: broker coi là xong ngay khi GỬI, prefetch bị bỏ qua; worker chết = mất cả buffer «autoAck»
  await ch.prefetch(4); // ✅ tối đa 4 message chưa ack mỗi worker «qos»
  const { consumerTag } = await ch.consume("images", async (m) => { «qos»
    try {
      await handle(m!);
      ch.ack(m!); // ack SAU khi ảnh đã lên S3 và DB đã ghi «ack»
    } catch (e) {
      if (e instanceof PermanentError) { await markRejected(m!, e); ch.ack(m!); } // ảnh hỏng: không retry, báo người bán «dead»
      else { retryLater(m!); ch.ack(m!); } // lỗi tạm: chuyển sang hàng đợi trễ 10 s / 60 s / 5 phút «retry»
    }
  }, { noAck: false }); «qos»
  process.once("SIGTERM", () => ch.cancel(consumerTag)); // ngừng nhận việc mới, làm nốt ≤ 4 ảnh rồi thoát «shutdown»
}

async function handle(m: ConsumeMessage) {
  const job = JSON.parse(m.content.toString());
  const orig = await download(job.origKey);
  const meta = await sharp(orig).metadata(); // chỉ đọc header, chưa giải nén «validate»
  if (!meta.width || !meta.height || meta.width * meta.height > 50_000_000) throw new PermanentError(\`\${meta.width}x\${meta.height}\`); // chặn ảnh bom «validate»
  for (const size of [320, 1024, 2048]) {
    const out = await sharp(orig, { limitInputPixels: 50_000_000 }).resize(size, size, { fit: "inside" }).jpeg({ quality: 80 }).toBuffer(); «resize»
    await s3.send(new PutObjectCommand({ Bucket, Key: \`img/\${job.imageId}/\${size}.jpg\`, Body: out })); // khoá cố định: chạy lại = ghi đè «outKey»
  }
  await pool.query("UPDATE images SET status = 'ready', ready_at = now() WHERE id = $1 AND status <> 'ready'", [job.imageId]); // chạy lại vô hại «dbReady»
}

function retryLater(m: ConsumeMessage) {
  const n = Number(m.properties.headers?.["x-retry"] ?? 0);
  if (n >= 3) return ch.sendToQueue("images.dlq", m.content, { persistent: true, headers: { ...m.properties.headers, "x-error": "hết lượt thử" } }); «retry»
  const q = ["images.retry.10s", "images.retry.60s", "images.retry.300s"][n]; // hết TTL → DLX đưa về "images" «retry»
  ch.sendToQueue(q, m.content, { persistent: true, headers: { ...m.properties.headers, "x-retry": n + 1 } }); «retry»
}
`,
  },
  java: {
    file: 'ImageWorker.java',
    source: `// ImageWorker.java: worker resize ảnh (Spring AMQP + Thumbnailator + AWS SDK v2 + JdbcTemplate)
// application.yml: spring.rabbitmq.listener.simple: { acknowledge-mode: manual, prefetch: 4 } «qos»
// ❌ acknowledge-mode: none = autoAck: broker coi là xong ngay khi GỬI; worker chết = mất cả buffer «autoAck»
@Component
@RequiredArgsConstructor
class ImageWorker {
  @RabbitListener(queues = "images", concurrency = "2") «qos»
  void onMessage(Job job, Message msg, Channel ch) throws IOException {
    long tag = msg.getMessageProperties().getDeliveryTag();
    try {
      handle(job);
      ch.basicAck(tag, false); // ack SAU khi ảnh đã lên S3 và DB đã ghi «ack»
    } catch (PermanentImageException e) {
      markRejected(job, e); ch.basicAck(tag, false); // ảnh hỏng: không retry, báo người bán «dead»
    } catch (Exception e) {
      retryLater(msg); ch.basicAck(tag, false); // lỗi tạm: chuyển sang hàng đợi trễ 10 s / 60 s / 5 phút «retry»
    }
  }

  void handle(Job job) throws IOException {
    byte[] orig = s3.getObjectAsBytes(b -> b.bucket(BUCKET).key(job.origKey())).asByteArray();
    try (var in = ImageIO.createImageInputStream(new ByteArrayInputStream(orig))) { «validate»
      var reader = ImageIO.getImageReaders(in).next(); reader.setInput(in); // chỉ đọc header, chưa giải nén «validate»
      if ((long) reader.getWidth(0) * reader.getHeight(0) > 50_000_000L) throw new PermanentImageException("quá 50 MP"); // chặn ảnh bom «validate»
    }
    for (int size : new int[] {320, 1024, 2048}) {
      var out = new ByteArrayOutputStream();
      Thumbnails.of(new ByteArrayInputStream(orig)).size(size, size).outputFormat("jpg").outputQuality(0.8).toOutputStream(out); «resize»
      s3.putObject(b -> b.bucket(BUCKET).key("img/%s/%d.jpg".formatted(job.imageId(), size)), RequestBody.fromBytes(out.toByteArray())); // khoá cố định «outKey»
    }
    jdbc.update("UPDATE images SET status = 'ready', ready_at = now() WHERE id = ? AND status <> 'ready'", job.imageId()); // chạy lại vô hại «dbReady»
  }

  void retryLater(Message msg) {
    var props = msg.getMessageProperties();
    int n = (int) props.getHeaders().getOrDefault("x-retry", 0);
    if (n >= 3) { rabbit.send("images.dlq", msg); return; } «retry»
    props.setHeader("x-retry", n + 1);
    rabbit.send(List.of("images.retry.10s", "images.retry.60s", "images.retry.300s").get(n), msg); // hết TTL → DLX đưa về "images" «retry»
  }
  // SIGTERM: Spring dừng listener container, chờ message đang xử lý xong (shutdown-timeout) rồi mới đóng kênh «shutdown»
}
`,
  },
  csharp: {
    file: 'ImageWorker.cs',
    source: `// ImageWorker.cs: worker resize ảnh (RabbitMQ.Client 7 + ImageSharp + AWSSDK.S3 + Dapper)
public class ImageWorker(IChannel ch, IAmazonS3 s3, NpgsqlDataSource db) : BackgroundService {
    protected override async Task ExecuteAsync(CancellationToken stop) {
        // ❌ autoAck: true → broker coi là xong ngay khi GỬI, prefetch bị bỏ qua; worker chết = mất cả buffer «autoAck»
        await ch.BasicQosAsync(0, 4, false); // ✅ tối đa 4 message chưa ack mỗi worker «qos»
        var consumer = new AsyncEventingBasicConsumer(ch);
        consumer.ReceivedAsync += async (_, ea) => {
            try {
                await Handle(JsonSerializer.Deserialize<Job>(ea.Body.Span)!);
                await ch.BasicAckAsync(ea.DeliveryTag, false); // ack SAU khi ảnh đã lên S3 và DB đã ghi «ack»
            } catch (PermanentImageException e) {
                await MarkRejected(ea, e); await ch.BasicAckAsync(ea.DeliveryTag, false); // ảnh hỏng: không retry «dead»
            } catch {
                await RetryLater(ea); await ch.BasicAckAsync(ea.DeliveryTag, false); // lỗi tạm: hàng đợi trễ 10 s / 60 s / 5 phút «retry»
            }
        };
        var tag = await ch.BasicConsumeAsync("images", autoAck: false, consumer); «qos»
        await Task.Delay(Timeout.Infinite, stop).ContinueWith(_ => { });
        await ch.BasicCancelAsync(tag); // SIGTERM: ngừng nhận việc mới, làm nốt ≤ 4 ảnh rồi thoát «shutdown»
    }

    async Task Handle(Job job) {
        var orig = await Download(job.OrigKey);
        var info = Image.Identify(orig); // chỉ đọc header, chưa giải nén «validate»
        if ((long)info.Width * info.Height > 50_000_000) throw new PermanentImageException($"{info.Width}x{info.Height}"); // chặn ảnh bom «validate»
        using var img = Image.Load(orig); «resize»
        foreach (var size in new[] { 320, 1024, 2048 }) {
            using var copy = img.Clone(x => x.Resize(new ResizeOptions { Size = new Size(size, size), Mode = ResizeMode.Max })); «resize»
            var dst = new MemoryStream(); await copy.SaveAsJpegAsync(dst); dst.Position = 0;
            await s3.PutObjectAsync(new PutObjectRequest { BucketName = Bucket, Key = $"img/{job.ImageId}/{size}.jpg", InputStream = dst }); // khoá cố định «outKey»
        }
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync("UPDATE images SET status = 'ready', ready_at = now() WHERE id = @ImageId AND status <> 'ready'", job); // chạy lại vô hại «dbReady»
    }

    async Task RetryLater(BasicDeliverEventArgs ea) {
        var n = ea.BasicProperties.Headers?.TryGetValue("x-retry", out var v) == true ? Convert.ToInt32(v) : 0;
        var q = n >= 3 ? "images.dlq" : new[] { "images.retry.10s", "images.retry.60s", "images.retry.300s" }[n]; // hết TTL → DLX đưa về "images" «retry»
        var props = new BasicProperties { Persistent = true, Headers = new Dictionary<string, object?> { ["x-retry"] = n + 1 } }; «retry»
        await ch.BasicPublishAsync("", q, true, props, ea.Body); «retry»
    }
}
`,
  },
  rust: {
    file: 'worker.rs',
    source: `// worker.rs: worker resize ảnh (lapin + image + aws-sdk-s3 + sqlx)
pub async fn run(ch: Channel, app: App) -> anyhow::Result<()> {
    // ❌ no_ack: true = autoAck: broker coi là xong ngay khi GỬI, prefetch bị bỏ qua; worker chết = mất cả buffer «autoAck»
    let opts = BasicConsumeOptions { no_ack: false, ..Default::default() }; «autoAck»
    ch.basic_qos(4, BasicQosOptions::default()).await?; // ✅ tối đa 4 message chưa ack mỗi worker «qos»
    let mut consumer = ch.basic_consume("images", "worker", opts, FieldTable::default()).await?; «qos»
    while let Some(Ok(d)) = consumer.next().await { // SIGTERM → basic_cancel("worker") → vòng lặp dừng sau ≤ 4 ảnh «shutdown»
        match handle(&app, &d).await {
            Ok(()) => d.ack(BasicAckOptions::default()).await?, // ack SAU khi ảnh đã lên S3 và DB đã ghi «ack»
            Err(e) if e.is::<Permanent>() => { mark_rejected(&app, &d, &e).await?; d.ack(BasicAckOptions::default()).await? } // ảnh hỏng «dead»
            Err(_) => { retry_later(&ch, &d).await?; d.ack(BasicAckOptions::default()).await? } // lỗi tạm: hàng đợi trễ «retry»
        }
    }
    Ok(())
}

async fn handle(app: &App, d: &Delivery) -> anyhow::Result<()> {
    let job: Job = serde_json::from_slice(&d.data)?;
    let orig = download(app, &job.orig_key).await?;
    let (w, h) = ImageReader::new(Cursor::new(&orig)).with_guessed_format()?.into_dimensions()?; // chỉ đọc header «validate»
    if (w as u64) * (h as u64) > 50_000_000 { return Err(Permanent(format!("{w}x{h}")).into()); } // chặn ảnh bom «validate»
    let img = image::load_from_memory(&orig)?; «resize»
    for size in [320u32, 1024, 2048] {
        let mut out = Cursor::new(Vec::new());
        img.thumbnail(size, size).write_to(&mut out, ImageFormat::Jpeg)?; «resize»
        put(app, &format!("img/{}/{}.jpg", job.image_id, size), out.into_inner()).await?; // khoá cố định: chạy lại = ghi đè «outKey»
    }
    sqlx::query("UPDATE images SET status = 'ready', ready_at = now() WHERE id = $1 AND status <> 'ready'") «dbReady»
        .bind(&job.image_id).execute(&app.db).await?; // chạy lại vô hại «dbReady»
    Ok(())
}

async fn retry_later(ch: &Channel, d: &Delivery) -> anyhow::Result<()> {
    let n = retry_count(d);
    let q = if n >= 3 { "images.dlq" } else { ["images.retry.10s", "images.retry.60s", "images.retry.300s"][n as usize] }; // hết TTL → DLX về "images" «retry»
    ch.basic_publish("", q, BasicPublishOptions::default(), &d.data, props_with_retry(d, n + 1)).await?.await?; «retry»
    Ok(())
}
`,
  },
};

const YAML = `# topology.yaml: hàng đợi RabbitMQ (messaging-topology-operator), worker, KEDA
# 1) Hàng đợi chính: quorum queue, giao tối đa 3 lần rồi dead-letter
apiVersion: rabbitmq.com/v1beta1
kind: Queue
metadata: { name: images }
spec:
  name: images
  type: quorum
  durable: true
  arguments:
    x-delivery-limit: 3                     # giao quá 3 lần → dead-letter (chặn poison message)
    x-dead-letter-exchange: ""
    x-dead-letter-routing-key: images.dlq
    x-dead-letter-strategy: at-least-once   # không mất message trên đường sang DLQ
    x-overflow: reject-publish              # bắt buộc khi dùng at-least-once
  rabbitmqClusterReference: { name: rabbit }
---
# 2) Hàng đợi trễ cho retry: hết TTL → về lại "images" (tương tự .60s, .300s)
apiVersion: rabbitmq.com/v1beta1
kind: Queue
metadata: { name: images-retry-10s }
spec:
  name: images.retry.10s
  type: quorum
  arguments:
    x-message-ttl: 10000
    x-dead-letter-exchange: ""
    x-dead-letter-routing-key: images
  rabbitmqClusterReference: { name: rabbit }
---
# 3) DLQ: không ai consume tự động; có cảnh báo và công cụ redrive
apiVersion: rabbitmq.com/v1beta1
kind: Queue
metadata: { name: images-dlq }
spec: { name: images.dlq, type: quorum, rabbitmqClusterReference: { name: rabbit } }
---
# 4) Worker: CPU-bound, giới hạn RAM, có thời gian làm nốt việc khi bị tắt
apiVersion: apps/v1
kind: Deployment
metadata: { name: image-worker }
spec:
  template:
    spec:
      terminationGracePeriodSeconds: 60
      containers:
        - name: worker
          image: registry.local/image-worker:1.8.2
          resources:
            requests: { cpu: "2", memory: 768Mi }
            limits: { memory: 1Gi }
---
# 5) KEDA: số worker theo tốc độ ảnh vào và độ dài hàng đợi
apiVersion: keda.sh/v1alpha1
kind: ScaledObject
metadata: { name: image-worker }
spec:
  scaleTargetRef: { name: image-worker }
  minReplicaCount: 4
  maxReplicaCount: 40
  pollingInterval: 15
  triggers:
    - type: rabbitmq          # 6 ảnh/giây mỗi pod
      metadata: { protocol: http, queueName: images, mode: MessageRate, value: "6" }
      authenticationRef: { name: rabbit-mgmt }
    - type: rabbitmq          # 100 ảnh tồn mỗi pod
      metadata: { protocol: http, queueName: images, mode: QueueLength, value: "100" }
      authenticationRef: { name: rabbit-mgmt }
  advanced:
    horizontalPodAutoscalerConfig:
      behavior:
        scaleDown: { stabilizationWindowSeconds: 300 }
`;

/* ---------------- Kịch bản ---------------- */

const ACK_NAME: Record<Ack, string> = { auto: 'autoAck (ack khi nhận)', after: 'ack sau khi xong' };
const parseAck = (v: unknown): Ack => (v === 'auto' ? 'auto' : 'after');
const parseW = (v: unknown) => Math.max(10, Math.min(40, Math.round((Number(v ?? 20) || 20) / 5) * 5));
const st = (v: string, tone: Tone = 'muted'): Stat => ({ v, tone });
const C = (t: string, tone?: Tone): Cell => ({ t, tone });

function build(inputs: Record<string, unknown>) {
  const ack = parseAck(inputs.ack);
  const W = parseW(inputs.workers);
  const poison = inputs.poison !== false;
  const mu = W * PER_POD;
  const enough = mu >= LAMBDA;
  const fixed = simulate(() => mu);
  const keda = simKeda();
  const loop = simulate((m) => (m >= T_POISON && m < T_FIX ? mu * LOOP_CAP : mu));
  const bCrash = fixed.at(T_CRASH);
  const lostAuto = Math.max(40, Math.round(bCrash / W));
  const lostPoisonAuto = Math.max(40, Math.round(fixed.at(T_POISON) / W));
  const kedaPeakPods = Math.max(...keda.pods.slice(0, PEAK_MIN + 5));
  const podHoursFixed = W * 24;
  const podHoursKeda = Math.round(6 * 22.5 + (keda.pods.slice(0, 90).reduce((a, b) => a + b, 0) / 60));
  const maxWait = (sim: Sim, cap: number) => (sim.peak / cap) * 1;

  const r = recorder<S>({
    phase: '① Bài toán',
    mode: 'sim',
    async: false,
    seller: '167 ảnh/s',
    api: { sub: 'CPU 30%', tone: 'app' },
    q: { sub: '(chưa dùng)', tone: 'muted' },
    workers: Array.from({ length: 40 }, () => 'off' as WSt),
    wSub: '(chưa dùng)',
    s3img: 'img/{id}/320.jpg …',
    db: 'images',
    dlq: { sub: '(chưa có)', tone: 'muted' },
    retry: '(chưa có)',
    flow: [],
    chart: null,
    tl: [],
    side: null,
    stats: {
      arr: st('167 /s', 'app'),
      cap: st('–'),
      backlog: st('–'),
      wait: st('–'),
      lost: st('0'),
      dlq: st('0'),
    },
  });
  const ev = (t: string, e: string, tone?: Tone) => r.state.tl.push({ t, e, tone });
  const setWorkers = (s: S, n: number, f: (i: number) => WSt) => {
    s.workers = Array.from({ length: 40 }, (_, i) => (i < n ? f(i) : 'off'));
  };

  /* ---------- ① Bài toán ---------- */
  r.step(
    {
      title: '10.000 ảnh mỗi phút lúc 19:00',
      note: (
        <>
          <p>
            Sàn thương mại điện tử: người bán đăng sản phẩm kèm ảnh chụp từ điện thoại (JPEG ~4 MB, 12 megapixel). Mỗi ảnh cần 3 cỡ: 320, 1024,
            2048 px. Cao điểm 19:00–20:00 có <b>10.000 ảnh/phút</b>, tức khoảng <b>{LAMBDA} ảnh/giây</b>; ngoài giờ đó khoảng 2.000 ảnh/phút.
          </p>
          <p>
            Hệ thống: 6 pod API (2 vCPU mỗi pod) sau load balancer, Postgres, RabbitMQ, S3, Prometheus/Grafana. Yêu cầu: upload trả lời nhanh,
            ảnh đã resize sẵn sàng trong <b>30 giây</b> (p95), <b>không mất ảnh nào</b>, và các API khác không bị ảnh hưởng.
          </p>
        </>
      ),
      log: log.app(`peak ${LAMBDA} ảnh/s · 3 cỡ mỗi ảnh · SLO 30 s`),
    },
    (s) => {
      s.side = {
        title: 'Hạ tầng',
        head: ['thành phần', 'cấu hình'],
        rows: [
          [C('API'), C('6 pod × 2 vCPU · LB')],
          [C('Lưu trữ'), C('S3 (gốc + 3 cỡ) · Postgres')],
          [C('Hàng đợi'), C('RabbitMQ 3 node, quorum queue')],
          [C('Hạ tầng'), C('Kubernetes · KEDA · Grafana')],
        ],
        tone: 'muted',
      };
    },
  );

  r.step(
    {
      title: 'Ước lượng CPU: cần khoảng 50 core lúc cao điểm',
      note: (
        <>
          <p>
            Giải nén một ảnh 12 MP, thu nhỏ 3 lần và nén JPEG tốn khoảng <b>{CPU_S} giây CPU</b> với libvips (ImageMagick chậm hơn vài lần). Ảnh
            giải nén nằm trong RAM: 12 MP × 4 byte ≈ <b>48 MB</b> mỗi ảnh đang xử lý.
          </p>
          <p>
            {LAMBDA} ảnh/giây × {CPU_S} s = <b>{fmt(LAMBDA * CPU_S)} core</b> phải bận liên tục lúc cao điểm. Cả 6 pod API cộng lại có{' '}
            {API_CORES} core, và chúng còn phải phục vụ mọi API khác. Chỉ riêng phép nhân này đã cho biết: resize không thể nằm trong API.
          </p>
        </>
      ),
      log: log.app(`${LAMBDA} × ${CPU_S} s = ${fmt(LAMBDA * CPU_S)} core · API có ${API_CORES} core`),
    },
    (s) => {
      s.side = {
        title: 'Ước lượng',
        head: ['đại lượng', 'giá trị'],
        rows: [
          [C('Ảnh vào (cao điểm)'), C(`${LAMBDA} /s`)],
          [C('CPU mỗi ảnh'), C(`${CPU_S} s`)],
          [C('CPU cần'), C(`${fmt(LAMBDA * CPU_S)} core`, 'danger')],
          [C('CPU của API'), C(`${API_CORES} core`, 'kernel')],
          [C('RAM mỗi ảnh đang xử lý'), C('~48 MB')],
        ],
        tone: 'kernel',
        hl: 2,
      };
    },
  );

  /* ---------- ② Ngây thơ ---------- */
  const latChart = (upTo: number): Chart => {
    const up: [number, number][] = [
      [0, 0.35],
      [2, 3],
      [4, 8],
      [6, 10],
      [10, 10],
    ];
    const pr: [number, number][] = [
      [0, 0.08],
      [2, 0.9],
      [4, 4],
      [6, 6.5],
      [10, 7],
    ];
    const cut = (pts: [number, number][]) => {
      const out: [number, number][] = [];
      for (let i = 0; i < pts.length; i++) {
        if (pts[i][0] <= upTo) out.push(pts[i]);
        else {
          const [x0, y0] = pts[i - 1];
          const [x1, y1] = pts[i];
          out.push([upTo, y0 + ((y1 - y0) * (upTo - x0)) / (x1 - x0)]);
          break;
        }
      }
      return out;
    };
    return {
      title: 'p99 latency của API (giây)',
      xMax: 10,
      yMax: 10,
      xL: '19:00',
      xR: '19:10',
      yTop: '10 s',
      series: [
        { label: 'POST /images', tone: 'danger', pts: cut(up) },
        { label: 'GET /products', tone: 'kernel', pts: cut(pr) },
      ],
    };
  };

  r.step(
    {
      title: 'Code ngây thơ: nhận ảnh, resize, lưu, trả 201',
      note: (
        <>
          <p>
            Handler nhận file multipart, giải nén, thu nhỏ 3 cỡ, đẩy lên S3, ghi DB, trả <code>201</code>. Trên máy dev: 350 ms, ảnh hiện ngay.
            Code gọn, dễ test, không cần hàng đợi.
          </p>
          <p>
            Vấn đề nằm ở chỗ không nhìn thấy trên máy dev: mỗi request giữ <b>một core trong 0,3 s</b> và <b>48 MB RAM</b>, trên cùng process
            đang phục vụ giỏ hàng, tìm kiếm, thanh toán.
          </p>
        </>
      ),
      code: 'upload:@nRecv,@nResize,@nStore',
      log: log.app('POST /images → resize 3 cỡ → S3 → 201 (350 ms)'),
    },
    (s) => {
      s.phase = '② Code ngây thơ: resize trong request';
      s.flow = ['sel-api', 'api-s3'];
      s.side = null;
    },
  );

  r.step(
    {
      title: '19:00: cao điểm tới, CPU của API chạm trần',
      note: (
        <>
          <p>
            Lượng upload tăng từ 33 lên {LAMBDA} ảnh/giây. 12 core của API xử lý được tối đa {fmt(API_CORES / CPU_S)} ảnh/giây <i>nếu không làm
            gì khác</i>. CPU lên 100%, request upload bắt đầu xếp hàng.
          </p>
          <p>
            Mỗi runtime nghẹt theo kiểu riêng: Node chỉ có 4 luồng libuv cho sharp nên upload xếp hàng ở đó; Java/C# dùng hết luồng của Tomcat /
            ThreadPool; Go và Rust (tokio) sinh thêm goroutine/task, nhưng core vẫn chỉ có 12 và RAM tăng theo số ảnh đang giải nén.
          </p>
        </>
      ),
      code: 'upload:@nResize',
      log: [log.warn('19:00:30 API CPU 100% · run queue 40'), log.warn('POST /images p99 0,35 s → 3 s')],
    },
    (s) => {
      ev('19:00:00', 'upload 33 → 167 ảnh/s', 'app');
      ev('19:02:00', 'API CPU 100% · upload p99 3 s', 'danger');
      s.api = { sub: 'CPU 100%', tone: 'danger' };
      s.chart = latChart(2);
      s.seller = 'chờ…';
      s.stats.cap = st(`≤ ${fmt(API_CORES / CPU_S)} /s`, 'danger');
      s.side = {
        title: 'Grafana: API',
        head: ['metric', 'giá trị'],
        rows: [
          [C('CPU (6 pod)'), C('100%', 'danger')],
          [C('p99 POST /images'), C('3 s', 'danger')],
          [C('p99 GET /products'), C('0,9 s', 'kernel')],
          [C('RAM mỗi pod'), C('1,3 GB', 'kernel')],
        ],
        tone: 'danger',
      };
    },
  );

  r.step(
    {
      title: '19:04: các API không liên quan cũng chậm theo',
      note: (
        <>
          <p>
            <code>GET /products</code> không resize gì, nhưng nó chạy trên cùng CPU, cùng thread pool, cùng event loop. p99 của nó từ 80 ms lên{' '}
            <b>4 giây</b>. Khách đang mua sắm thấy trang trắng. Một tính năng nặng đã kéo cả sản phẩm xuống: đó là <b>không cô lập tài nguyên</b>.
          </p>
          <p>
            RAM cũng phình: 30 ảnh đang giải nén cùng lúc × 48 MB = 1,4 GB mỗi pod. Pod có limit 1,5 GiB bắt đầu bị OOMKilled.
          </p>
        </>
      ),
      log: [log.warn('19:04 GET /products p99 80 ms → 4 s'), log.warn('api-4 OOMKilled (RSS 1,5 GiB)')],
    },
    (s) => {
      ev('19:04:00', 'GET /products p99 4 s', 'danger');
      ev('19:04:20', 'api-4 OOMKilled', 'danger');
      s.chart = latChart(4);
      s.side!.rows = [
        [C('CPU (6 pod)'), C('100%', 'danger')],
        [C('p99 POST /images'), C('8 s', 'danger')],
        [C('p99 GET /products'), C('4 s', 'danger')],
        [C('RAM mỗi pod'), C('1,5 GiB → OOM', 'danger')],
      ];
      s.stats.wait = st('upload 8 s', 'danger');
    },
  );

  r.step(
    {
      title: '19:06: health check fail, pod bị restart, sập dây chuyền',
      note: (
        <>
          <p>
            Liveness probe <code>/healthz</code> có timeout 1 giây. Pod quá tải trả lời chậm hơn thế, kubelet coi là chết và <b>restart</b>. Tải
            của pod đó dồn sang 5 pod còn lại, chúng quá tải nhanh hơn, cũng bị restart. Đây là <b>cascading failure</b>.
          </p>
          <p>
            Người bán thấy upload lỗi thì bấm lại, app mobile tự retry 3 lần: tải còn tăng thêm. Lúc 19:08, 30% request của toàn sàn trả 5xx. Và
            mọi ảnh đang upload dở trong pod bị restart đều mất.
          </p>
        </>
      ),
      log: [log.warn('19:06 liveness probe failed ×3 → restart api-2, api-5'), log.warn('19:08 5xx 30% · retry từ app mobile ×3')],
    },
    (s) => {
      ev('19:06:00', 'liveness fail → restart api-2, api-5', 'danger');
      ev('19:08:00', '5xx toàn sàn 30% · app retry ×3', 'danger');
      s.chart = latChart(10);
      s.api = { sub: '3/6 pod sống', tone: 'danger' };
      s.seller = 'lỗi, thử lại';
      s.side!.rows = [
        [C('pod sẵn sàng'), C('3 / 6', 'danger')],
        [C('restarts (10 phút)'), C('7', 'danger')],
        [C('5xx toàn sàn'), C('30%', 'danger')],
        [C('upload bị mất'), C('~2.400', 'danger')],
      ];
      s.stats.lost = st('~2.400 upload', 'danger');
      s.stats.wait = st('timeout', 'danger');
    },
  );

  r.step(
    {
      title: 'Gốc rễ: việc nặng nằm trên đường đi của request',
      note: (
        <>
          <p>
            Năng lực của API đang bị buộc bằng năng lực resize. Hai thứ này có hình dạng tải khác hẳn nhau: API cần độ trễ thấp, resize cần nhiều
            CPU và chịu được trễ vài giây. Cách chữa kinh điển:
          </p>
          <ul>
            <li>
              <b>Nhận nhanh, làm sau</b>: API chỉ ghi nhận việc (vài ms), đẩy vào hàng đợi.
            </li>
            <li>
              <b>Worker riêng</b>: deployment riêng, scale riêng, chết riêng. API không bao giờ chạm vào pixel nữa.
            </li>
            <li>
              <b>Hàng đợi là bộ đệm</b>: lúc ảnh vào nhanh hơn worker làm, hàng đợi dài ra thay vì API sập.
            </li>
          </ul>
        </>
      ),
      log: log.app('tách: API ghi nhận → RabbitMQ → worker resize'),
    },
    (s) => {
      s.api = { sub: 'CPU 30%', tone: 'app' };
      s.seller = '167 ảnh/s';
      s.flow = [];
    },
  );

  /* ---------- ③ Hàng đợi + worker ---------- */
  const yNice = (v: number) => {
    const steps = [5, 10, 20, 50, 100, 200, 400];
    return steps.find((x) => x >= v) ?? Math.ceil(v / 100) * 100;
  };
  const backlogChart = (series: { sim: Sim; label: string; tone: Tone; dashed?: boolean }[], upTo = 120): Chart => {
    const ymax = yNice(Math.max(5, ...series.map((x) => x.sim.peak / 1000)) * 1.05);
    return {
      title: 'Ảnh tồn trong hàng đợi (nghìn)',
      xMax: 120,
      yMax: ymax,
      xL: '19:00',
      xR: '21:00',
      yTop: `${fmt(ymax)}k`,
      series: series.map((x) => ({ label: x.label, tone: x.tone, dashed: x.dashed, pts: x.sim.pts.filter(([m]) => m <= upTo) })),
      vline: { x: PEAK_MIN, label: 'hết cao điểm', tone: 'muted' },
    };
  };

  r.step(
    {
      title: 'Ảnh gốc đi thẳng lên S3, API trả 202 trong 20 ms',
      note: (
        <>
          <p>
            Luồng mới gồm hai lời gọi nhỏ. (1) <code>POST /images/presign</code>: API ghi dòng <code>images</code> trạng thái{' '}
            <code>uploading</code> và trả một <b>presigned PUT URL</b>; app PUT 4 MB thẳng lên S3, không đi qua pod nào. (2){' '}
            <code>POST /images/:id/complete</code>: API đổi trạng thái sang <code>processing</code> bằng một UPDATE có điều kiện (gọi lần 2 không
            đẩy việc trùng), publish message persistent vào hàng đợi <code>images</code>, trả <b>202</b>.
          </p>
          <p>
            Giữa ghi DB và publish có một khe hở: publish lỗi thì ảnh kẹt ở <code>processing</code>. Một sweeper mỗi 5 phút đẩy lại các ảnh{' '}
            <code>processing</code> quá 10 phút (hoặc dùng transactional outbox). App hiện ảnh mờ tạm thời trong lúc chờ.
          </p>
        </>
      ),
      code: 'upload:@preSign,@complete,@publish',
      log: [log.app('POST /images/presign → 200 {url} (8 ms)'), log.app('PUT s3://…/orig/… (app → S3)'), log.ok('POST /images/:id/complete → 202 (12 ms)')],
    },
    (s) => {
      s.phase = '③ Hàng đợi + worker riêng';
      s.tl = [];
      s.async = true;
      s.flow = ['sel-s3o', 'sel-api', 'api-q'];
      s.q = { sub: 'ready 0', tone: 'hw' };
      setWorkers(s, W, () => 'idle');
      s.wSub = `${W} pod · rảnh`;
      s.chart = null;
      ev('19:00:00', 'presign → PUT S3 → complete → 202', 'ok');
      s.side = {
        title: 'Bảng images',
        head: ['id', 'status', 'cỡ'],
        rows: [
          [C('im_81a'), C('uploading', 'muted'), C('–')],
          [C('im_81b'), C('processing', 'kernel'), C('–')],
          [C('im_81c'), C('ready', 'ok'), C('320 · 1024 · 2048')],
        ],
        tone: 'kernel',
      };
      s.stats = { arr: st('167 /s', 'app'), cap: st('–'), backlog: st('0'), wait: st('202 sau 12 ms', 'ok'), lost: st('0'), dlq: st('0') };
    },
  );

  r.step(
    {
      title: `Worker: prefetch 4, resize, ghi S3, ack. Mỗi pod ${PER_POD} ảnh/giây`,
      note: (
        <>
          <p>
            Deployment <b>image-worker</b> riêng: mỗi pod 2 vCPU, limit 1 GiB. Worker nhận tối đa <b>4 message chưa ack</b> (prefetch), tải ảnh
            gốc từ S3, kiểm tra kích thước, resize 3 cỡ, ghi lên S3, cập nhật DB <code>ready</code>, rồi mới <b>ack</b>. 4 ảnh xen kẽ CPU và I/O
            giúp 2 core luôn bận: khoảng <b>{PER_POD} ảnh/giây mỗi pod</b>.
          </p>
          <p>
            Prefetch nhỏ có chủ đích: message đang nằm ở worker này thì worker khác không lấy được. Prefetch 1.000 nghĩa là một worker ôm 1.000 ảnh
            trong khi worker mới scale lên ngồi chơi.
          </p>
        </>
      ),
      code: 'worker:@qos,@resize,@outKey,@dbReady,@ack',
      log: log.app(`worker × ${W}: prefetch 4 · ~${PER_POD} ảnh/s mỗi pod → ${fmt(mu)} ảnh/s`),
    },
    (s) => {
      s.flow = ['q-w', 's3o-w', 'w-s3', 'w-db'];
      setWorkers(s, W, () => 'busy');
      s.wSub = `${W} pod · ${fmt(mu)} ảnh/s`;
      s.q = { sub: `ready ${fmt(fixed.at(2))}`, tone: 'hw' };
      s.stats.cap = st(`${fmt(mu)} /s`, enough ? 'ok' : 'kernel');
      s.side = {
        title: 'RabbitMQ: images',
        head: ['ready', 'unacked', 'consumer', 'vào/s', 'ra/s'],
        rows: [[C(fmt(fixed.at(2))), C(fmt(W * 4)), C(String(W)), C(String(LAMBDA)), C(fmt(Math.min(mu, LAMBDA)))]],
        tone: 'hw',
      };
    },
  );

  r.step(
    {
      title: enough
        ? `${W} worker = ${fmt(mu)} ảnh/s ≥ ${LAMBDA}: hàng đợi gần như rỗng`
        : `${W} worker = ${fmt(mu)} ảnh/s < ${LAMBDA}: hàng đợi dài thêm ${fmt((LAMBDA - mu) * 60)} mỗi phút`,
      note: enough ? (
        <>
          <p>
            Công suất {fmt(mu)} ảnh/giây lớn hơn lượng vào {LAMBDA}/giây, nên mỗi ảnh chỉ chờ vài trăm ms trong hàng đợi. SLO 30 giây đạt dễ dàng.
          </p>
          <p>
            Cái giá: {W} pod × 24 giờ = <b>{fmt(podHoursFixed)} giờ-pod mỗi ngày</b>, trong khi 22 giờ ngoài cao điểm chỉ cần khoảng 6 pod. Thử kéo
            "Số worker" xuống 20 để thấy toán học của backlog, rồi xem autoscale ở phần ⑥.
          </p>
        </>
      ) : (
        <>
          <p>
            Phép toán đơn giản nhưng hay bị quên: khi <b>lượng vào &gt; công suất</b>, hàng đợi dài thêm ({LAMBDA} − {fmt(mu)}) ={' '}
            <b>{fmt(LAMBDA - mu)} ảnh mỗi giây</b>, không bao giờ tự ngắn lại cho tới khi lượng vào giảm. Sau 60 phút cao điểm: tồn{' '}
            <b>{fmt(fixed.at(PEAK_MIN))} ảnh</b>. Ảnh vào lúc 20:00 phải chờ khoảng <b>{mins(maxWait(fixed, mu))}</b> mới tới lượt. SLO 30 giây vỡ
            từ phút đầu tiên.
          </p>
          <p>
            Sau 20:00 lượng vào còn {LAMBDA_OFF}/giây, hàng đợi rút với tốc độ {fmt(mu - LAMBDA_OFF)} ảnh/giây:{' '}
            {fixed.drainAt ? `hết tồn lúc ${hm(fixed.drainAt)}` : 'vẫn chưa hết lúc 21:00'}. Nhưng hệ thống <b>không sập</b>: API vẫn 20 ms,
            không mất ảnh nào. Hàng đợi đã biến "sập" thành "chậm".
          </p>
        </>
      ),
      log: enough
        ? log.ok(`backlog ≈ 0 · ${fmt(podHoursFixed)} giờ-pod/ngày`)
        : log.warn(`backlog +${fmt((LAMBDA - mu) * 60)}/phút · 20:00 tồn ${fmt(fixed.at(PEAK_MIN))} · chờ ~${mins(maxWait(fixed, mu))}`),
    },
    (s) => {
      s.chart = backlogChart([{ sim: fixed, label: `${W} worker cố định`, tone: enough ? 'ok' : 'danger' }]);
      ev('20:00:00', enough ? 'hàng đợi ~0, SLO đạt' : `tồn ${fmt(fixed.at(PEAK_MIN))} ảnh`, enough ? 'ok' : 'danger');
      if (!enough) ev(fixed.drainAt ? hm(fixed.drainAt) + ':00' : '21:00:00', fixed.drainAt ? 'hết tồn' : 'vẫn còn tồn', 'kernel');
      s.q = { sub: `ready ${fmt(fixed.at(PEAK_MIN))}`, tone: enough ? 'hw' : 'danger' };
      s.stats.backlog = st(fmt(fixed.at(PEAK_MIN)), enough ? 'ok' : 'danger');
      s.stats.wait = st(enough ? '< 1 s' : `~${mins(maxWait(fixed, mu))}`, enough ? 'ok' : 'danger');
      s.side!.rows = [[C(fmt(fixed.at(PEAK_MIN)), enough ? 'ok' : 'danger'), C(fmt(W * 4)), C(String(W)), C(String(LAMBDA)), C(fmt(Math.min(mu, LAMBDA)))]];
    },
  );

  /* ---------- ④ Ack ---------- */
  r.step(
    ack === 'auto'
      ? {
          title: 'autoAck: broker coi là xong ngay khi gửi đi',
          note: (
            <>
              <p>
                Với <code>autoAck</code> (noAck), RabbitMQ xoá message <b>ngay khi gửi</b> cho consumer. Nó cũng <b>bỏ qua prefetch</b>: broker đẩy
                message nhanh nhất có thể, và khi hàng đợi đang tồn, mỗi worker ôm trong buffer của client hàng nghìn message mà chưa làm.
              </p>
              <p>
                Lúc 19:20, hàng đợi tồn {fmt(bCrash)} ảnh. Chia cho {W} consumer, mỗi worker đang giữ khoảng <b>{fmt(lostAuto)} message</b> mà
                broker đã quên mất. Nhanh hơn một chút, đơn giản hơn một chút. Và rất nguy hiểm.
              </p>
            </>
          ),
          code: 'worker:@autoAck',
          log: log.warn(`worker-7 buffer: ${fmt(lostAuto)} message (broker đã xoá)`),
        }
      : {
          title: 'Ack sau khi xong: broker giữ message tới khi worker xác nhận',
          note: (
            <>
              <p>
                Với manual ack, message được giao cho worker nhưng vẫn nằm trong broker ở trạng thái <b>unacked</b>. Chỉ khi worker gọi{' '}
                <code>ack</code> (sau khi ảnh đã trên S3 và DB đã ghi) broker mới xoá. Nếu kết nối của worker đứt trước đó, mọi message unacked của
                nó quay lại hàng đợi.
              </p>
              <p>
                Cùng với <code>prefetch 4</code>, mỗi worker chỉ giữ tối đa 4 message. Lúc 19:20 hàng đợi tồn {fmt(bCrash)} ảnh, nhưng chúng nằm{' '}
                <b>trong broker</b> (đã nhân bản 3 node với quorum queue), không nằm trong RAM của worker.
              </p>
            </>
          ),
          code: 'worker:@qos,@ack',
          log: log.ok('worker-7: 4 unacked · còn lại nằm an toàn trong broker'),
        },
    (s) => {
      s.phase = `④ Ack: ${ACK_NAME[ack]}`;
      s.tl = [];
      s.flow = ['q-w'];
      s.chart = backlogChart([{ sim: fixed, label: `${W} worker cố định`, tone: enough ? 'ok' : 'danger' }], T_CRASH);
      s.q = { sub: ack === 'auto' ? `ready ${fmt(bCrash - lostAuto * W)}` : `ready ${fmt(bCrash)}`, tone: 'hw' };
      s.side = {
        title: 'RabbitMQ: consumer',
        head: ['consumer', 'unacked', 'trong buffer'],
        rows:
          ack === 'auto'
            ? [
                [C('worker-3'), C('0 (autoAck)'), C(fmt(lostAuto), 'danger')],
                [C('worker-7'), C('0 (autoAck)'), C(fmt(lostAuto), 'danger')],
                [C(`… ${W - 2} khác`), C('0'), C(`~${fmt(lostAuto)} mỗi pod`, 'danger')],
              ]
            : [
                [C('worker-3'), C('4', 'ok'), C('4')],
                [C('worker-7'), C('4', 'ok'), C('4')],
                [C(`… ${W - 2} khác`), C('4 mỗi pod', 'ok'), C('4')],
              ],
        tone: ack === 'auto' ? 'danger' : 'ok',
      };
      s.stats.backlog = st(fmt(bCrash), enough ? 'ok' : 'kernel');
    },
  );

  r.step(
    {
      title: ack === 'auto' ? `19:20: worker-7 chết, ${fmt(lostAuto)} ảnh biến mất` : '19:20: worker-7 chết, 4 message quay lại hàng đợi',
      note:
        ack === 'auto' ? (
          <>
            <p>
              Worker-7 bị OOMKilled (hoặc chỉ đơn giản là deploy bản mới). {fmt(lostAuto)} message trong buffer của nó <b>biến mất</b>: broker đã
              xoá từ lúc gửi. Không có lỗi nào trong log của RabbitMQ. {fmt(lostAuto)} ảnh ở trạng thái <code>processing</code> mãi mãi, người
              bán thấy ô xám.
            </p>
            <p>Mỗi lần deploy worker (rolling update {W} pod) là một lần mất hàng nghìn ảnh nếu đang có tồn. Chỉ sweeper mới cứu được, và trễ cả chục phút.</p>
          </>
        ) : (
          <>
            <p>
              Worker-7 bị OOMKilled khi đang xử lý 4 ảnh. Kết nối AMQP đứt, broker thấy 4 message unacked của nó và đưa chúng <b>quay lại hàng
              đợi</b> với cờ <code>redelivered = true</code>. Vài giây sau worker-3 nhận và làm lại.
            </p>
            <p>
              Không mất ảnh nào. Nhưng có điều cần để ý: ảnh <code>im_81f</code> đã kịp lên S3 cả 3 cỡ, chỉ chưa kịp ack. Worker-3 sẽ{' '}
              <b>làm lại từ đầu</b>. At-least-once nghĩa là: mỗi việc có thể chạy nhiều hơn một lần.
            </p>
          </>
        ),
      code: ack === 'auto' ? 'worker:@autoAck' : 'worker:@ack',
      log:
        ack === 'auto'
          ? [log.warn('19:20:00 worker-7 OOMKilled'), log.warn(`${fmt(lostAuto)} message mất (đã autoAck)`)]
          : [log.warn('19:20:00 worker-7 OOMKilled'), log.ok('4 message → ready (redelivered=true) → worker-3')],
    },
    (s) => {
      ev('19:20:00', 'worker-7 OOMKilled', 'danger');
      if (ack === 'auto') ev('19:20:00', `${fmt(lostAuto)} message mất cùng pod`, 'danger');
      else ev('19:20:03', '4 message giao lại cho worker-3', 'ok');
      setWorkers(s, W, (i) => (i === 6 ? 'crash' : 'busy'));
      s.stats.lost = st(ack === 'auto' ? `${fmt(lostAuto)} ảnh` : '0', ack === 'auto' ? 'danger' : 'ok');
      s.side!.rows =
        ack === 'auto'
          ? [
              [C('worker-3'), C('0 (autoAck)'), C(fmt(lostAuto), 'danger')],
              [C('worker-7'), C('(chết)', 'danger'), C(`${fmt(lostAuto)} → mất`, 'danger')],
              [C(`… ${W - 2} khác`), C('0'), C(`~${fmt(lostAuto)} mỗi pod`, 'danger')],
            ]
          : [
              [C('worker-3'), C('4 (1 ảnh giao lại)', 'ok'), C('4')],
              [C('worker-7'), C('(chết)', 'danger'), C('4 → về hàng đợi', 'ok')],
              [C(`… ${W - 2} khác`), C('4 mỗi pod', 'ok'), C('4')],
            ];
    },
  );

  r.step(
    {
      title: 'Không mất thì phải ack sau; ack sau thì việc phải idempotent',
      note: (
        <>
          <p>
            Hai lựa chọn: <b>at-most-once</b> (autoAck: nhanh, có thể mất) hoặc <b>at-least-once</b> (ack sau: không mất, có thể chạy lại). Với ảnh
            của khách hàng, mất là không chấp nhận được, nên chọn at-least-once, và làm cho việc chạy lại <b>vô hại</b>:
          </p>
          <ul>
            <li>
              Khoá S3 cố định theo ảnh: <code>img/{'{id}'}/320.jpg</code>. Chạy lại thì ghi đè đúng file đó bằng nội dung y hệt. Nếu dùng UUID ngẫu
              nhiên cho khoá, mỗi lần chạy lại sinh thêm 3 file rác và DB trỏ lung tung.
            </li>
            <li>
              <code>UPDATE … SET status = 'ready' WHERE id = $1 AND status &lt;&gt; 'ready'</code>: chạy hai lần vẫn một kết quả. Tránh kiểu{' '}
              <code>photo_count = photo_count + 1</code> trong worker: chạy lại là đếm đôi.
            </li>
          </ul>
        </>
      ),
      code: 'worker:@outKey,@dbReady',
      log: log.ok('chạy lại im_81f: ghi đè img/im_81f/{320,1024,2048}.jpg · UPDATE 0 dòng'),
    },
    (s) => {
      ev('19:20:05', 'im_81f làm lại: ghi đè cùng khoá', 'ok');
      setWorkers(s, W, (i) => (i === 6 ? 'backoff' : 'busy'));
      s.flow = ['q-w', 'w-s3', 'w-db'];
      s.side = {
        title: 'S3 + bảng images (im_81f)',
        head: ['khoá / cột', 'lần 1', 'lần 2'],
        rows: [
          [C('img/im_81f/320.jpg'), C('ghi'), C('ghi đè, y hệt', 'ok')],
          [C('img/im_81f/2048.jpg'), C('ghi'), C('ghi đè, y hệt', 'ok')],
          [C('images.status'), C('processing'), C('ready (1 lần)', 'ok')],
        ],
        tone: 'ok',
      };
    },
  );

  /* ---------- ⑤ Retry, poison, DLQ ---------- */
  r.step(
    {
      title: 'Lỗi tạm thời: retry có backoff qua hàng đợi trễ',
      note: (
        <>
          <p>
            S3 trả <code>503 SlowDown</code>, Postgres timeout lúc failover: lỗi tạm, thử lại sau sẽ được. Sai lầm hay gặp là{' '}
            <code>nack(requeue = true)</code>: message quay về <b>gần đầu</b> hàng đợi, worker nhận lại ngay, lỗi ngay, lặp hàng trăm lần mỗi giây
            và còn dội thêm tải vào S3 đang quá tải.
          </p>
          <p>
            Cách làm: ack message gốc, publish một bản sang hàng đợi trễ <code>images.retry.10s</code> (rồi 60 s, 5 phút) với header{' '}
            <code>x-retry</code>. Hàng đợi trễ không có consumer; hết TTL, message được dead-letter <b>về lại</b> <code>images</code>. Quá 3 lần thì
            vào <code>images.dlq</code>.
          </p>
        </>
      ),
      code: 'worker:@retry',
      log: [log.warn('im_9c2: S3 503 SlowDown'), log.app('→ images.retry.10s (x-retry=1) → 10 s sau về images → ok')],
    },
    (s) => {
      s.phase = '⑤ Retry, poison message, DLQ';
      s.tl = [];
      ev('19:12:00', 'im_9c2: S3 503 → retry.10s', 'kernel');
      ev('19:12:10', 'im_9c2 về lại images → ok', 'ok');
      s.retry = '10s · 60s · 5m';
      s.dlq = { sub: '0 message', tone: 'hw' };
      s.flow = ['w-retry', 'q-w'];
      setWorkers(s, W, () => 'busy');
      s.side = {
        title: 'Phân loại lỗi',
        head: ['lỗi', 'loại', 'xử lý'],
        rows: [
          [C('S3 503, DB timeout'), C('tạm thời', 'kernel'), C('retry 10s → 60s → 5m')],
          [C('ảnh hỏng, sai định dạng'), C('vĩnh viễn', 'danger'), C('rejected, báo người bán')],
          [C('worker crash khi xử lý'), C('không biết', 'dns'), C('đếm số lần giao')],
        ],
        tone: 'muted',
      };
    },
  );

  if (poison) {
    r.step(
      {
        title: '19:10: một "ảnh bom" 30.000 × 30.000 px',
        note: (
          <>
            <p>
              Một người bán (cố ý hoặc không) upload file PNG chỉ 8 MB nhưng kích thước 30.000 × 30.000 px: <b>decompression bomb</b>. Giải nén ra
              900 megapixel × 4 byte = <b>3,6 GB</b>. Worker có limit 1 GiB: <b>OOMKilled</b> ngay khi decode. Không có exception nào để bắt, không
              có <code>catch</code> nào chạy. Đây là <b>poison message</b>: message làm chết chính consumer xử lý nó.
            </p>
            <p>
              {ack === 'after'
                ? 'Với ack sau khi xong: message chưa ack, kết nối đứt, broker đưa nó quay lại hàng đợi. Và giao cho worker kế tiếp.'
                : 'Với autoAck: message đã bị xoá khi gửi. Worker chết, mang theo cả buffer của nó.'}
            </p>
          </>
        ),
        code: 'worker:@resize',
        log: log.warn('19:10:04 worker-2 OOMKilled khi decode im_bomb (30000×30000)'),
      },
      (s) => {
        s.tl = [];
        ev('19:10:00', 'im_bomb 30000×30000 vào hàng đợi', 'kernel');
        ev('19:10:04', 'worker-2 OOMKilled', 'danger');
        setWorkers(s, W, (i) => (i === 1 ? 'crash' : 'busy'));
        s.flow = ['q-w'];
        s.stats.dlq = st('1 crash', 'danger');
      },
    );
    r.step(
      ack === 'after'
        ? {
            title: 'Vòng lặp chết: message độc đi từ worker này sang worker khác',
            note: (
              <>
                <p>
                  Message quay lại, worker-9 nhận, chết. Quay lại, worker-14 nhận, chết. Mỗi vòng mất khoảng 4 giây. Mỗi lần chết còn kéo theo 3
                  message khác đang xử lý dở (được giao lại, không mất, nhưng làm lại). Pod bị restart liên tục rơi vào{' '}
                  <code>CrashLoopBackOff</code>: chờ 10 s, 20 s, 40 s… tới 5 phút trước khi được chạy lại.
                </p>
                <p>
                  Sau 15 phút: hơn 200 lần OOM, công suất chỉ còn khoảng <b>{Math.round(LOOP_CAP * 100)}%</b>, hàng đợi phình nhanh (đường đỏ đứt).
                  Hàng đợi cổ điển chỉ có cờ <code>redelivered</code> (true/false), không đếm số lần. Không gì tự dừng vòng lặp này. Lúc 19:25
                  on-call mới tìm ra và xoá tay message.
                </p>
              </>
            ),
            code: 'worker:@ack',
            log: [log.warn('19:10–19:25: 214 lần OOMKilled · 11 pod CrashLoopBackOff'), log.warn(`công suất còn ~${Math.round(LOOP_CAP * 100)}%`)],
          }
        : {
            title: `autoAck: không lặp, nhưng mất ${fmt(lostPoisonAuto)} ảnh trong buffer`,
            note: (
              <>
                <p>
                  Với autoAck, message độc đã bị xoá lúc gửi nên <b>không lặp</b>: chỉ một worker chết. Nghe có vẻ tốt hơn? Không: worker-2 mang theo{' '}
                  {fmt(lostPoisonAuto)} message trong buffer, tất cả biến mất. Người bán ảnh bom không nhận được thông báo lỗi nào; ảnh của họ và{' '}
                  {fmt(lostPoisonAuto)} ảnh của người khác nằm <code>processing</code> mãi mãi.
                </p>
                <p>
                  autoAck không "xử lý" poison message, nó chỉ giấu nó đi cùng với dữ liệu của người vô tội. Bật "ack sau khi xong" để xem vòng lặp
                  chết, và cách chặn nó đúng.
                </p>
              </>
            ),
            code: 'worker:@autoAck',
            log: log.warn(`worker-2 chết · ${fmt(lostPoisonAuto)} message trong buffer mất`),
          },
      (s) => {
        if (ack === 'after') {
          ev('19:10:08', 'giao lại → worker-9 OOMKilled', 'danger');
          ev('19:10:12', 'giao lại → worker-14 OOMKilled', 'danger');
          ev('19:25:00', 'on-call xoá tay message độc', 'kernel');
          setWorkers(s, W, (i) => (i % 3 === 1 ? 'backoff' : i % 5 === 2 ? 'crash' : 'busy'));
          s.chart = backlogChart([
            { sim: fixed, label: `${W} worker`, tone: enough ? 'ok' : 'kernel', dashed: true },
            { sim: loop, label: 'poison lặp', tone: 'danger' },
          ]);
          s.q = { sub: `ready ${fmt(loop.at(T_FIX))}`, tone: 'danger' };
          s.stats.cap = st(`~${fmt(mu * LOOP_CAP)} /s`, 'danger');
          s.stats.dlq = st('214 crash', 'danger');
          s.stats.backlog = st(fmt(loop.at(T_FIX)), 'danger');
          s.side = {
            title: 'kubectl get pods -l app=image-worker',
            head: ['pod', 'trạng thái', 'restart'],
            rows: [
              [C('worker-2'), C('CrashLoopBackOff', 'danger'), C('19')],
              [C('worker-9'), C('CrashLoopBackOff', 'danger'), C('17')],
              [C('worker-14'), C('OOMKilled', 'danger'), C('16')],
              [C(`… ${W - 3} khác`), C(`${Math.round(W * 0.55)} đang chạy`, 'kernel'), C('≥ 8')],
            ],
            tone: 'danger',
          };
        } else {
          ev('19:10:04', `${fmt(lostPoisonAuto)} message trong buffer mất`, 'danger');
          s.stats.lost = st(`${fmt(lostPoisonAuto + lostAuto)} ảnh`, 'danger');
          s.side = {
            title: 'Bảng images',
            head: ['trạng thái', 'số ảnh', 'ghi chú'],
            rows: [
              [C('processing > 10 phút'), C(fmt(lostPoisonAuto + lostAuto + 1), 'danger'), C('không ai làm nữa')],
              [C('rejected'), C('0'), C('người bán không biết lỗi')],
            ],
            tone: 'danger',
          };
        }
      },
    );
  } else {
    r.step(
      {
        title: 'Ảnh hỏng thường: lỗi vĩnh viễn, không retry',
        note: (
          <>
            <p>
              File cắt dở, HEIC không hỗ trợ, header sai: decode báo lỗi ngay. Retry bao nhiêu lần cũng vậy, nên worker phân loại là{' '}
              <b>vĩnh viễn</b>: đặt <code>status = 'rejected'</code> kèm lý do, ack message, đẩy thông báo cho người bán "ảnh lỗi, vui lòng tải lại".
            </p>
            <p>
              Nhưng có loại ảnh hỏng không kịp báo lỗi: nó làm <b>chết</b> worker trước khi code kịp bắt exception. Bật "Có ảnh độc (poison)" để
              xem.
            </p>
          </>
        ),
        code: 'worker:@dead',
        log: log.app('im_7d1: invalid JPEG marker → rejected, ack, báo người bán'),
      },
      (s) => {
        ev('19:15:00', 'im_7d1 lỗi decode → rejected', 'kernel');
      },
    );
  }

  r.step(
    {
      title: 'Chặn poison: đếm số lần giao, quá 3 lần thì vào DLQ',
      note: (
        <>
          <p>
            Hai lớp phòng thủ. <b>Lớp 1, đọc header trước</b>: <code>DecodeConfig</code> / <code>sharp().metadata()</code> / ImageIO reader /{' '}
            <code>Image.Identify</code> / <code>into_dimensions()</code> chỉ đọc vài byte đầu, không giải nén. Quá 50 megapixel → lỗi vĩnh viễn,{' '}
            <code>rejected</code>, không bao giờ decode.
          </p>
          <p>
            <b>Lớp 2, cho những gì lớp 1 không lường trước</b> (bug trong libvips, segfault): dùng <b>quorum queue</b> với{' '}
            <code>x-delivery-limit: 3</code>. Broker đếm số lần giao (header <code>x-delivery-count</code>); lần thứ 4 nó dead-letter message sang{' '}
            <code>images.dlq</code>. Ảnh bom giờ chỉ giết 3 worker trong ~12 giây rồi bị cách ly. Cảnh báo khi DLQ &gt; 0, có công cụ redrive sau
            khi sửa lỗi.
            {ack === 'auto' ? ' Lưu ý: cả hai lớp chỉ có ý nghĩa khi chuyển sang ack sau khi xong.' : ''}
          </p>
        </>
      ),
      code: 'topology.yaml:3-16',
      log: [log.ok('im_bomb: header 30000×30000 > 50 MP → rejected (không decode)'), log.ok('delivery-count 4 > 3 → images.dlq')],
    },
    (s) => {
      ev('sau sửa', 'im_bomb: header > 50 MP → rejected', 'ok');
      ev('sau sửa', 'ca lạ: giao 3 lần → images.dlq', 'ok');
      setWorkers(s, W, () => 'busy');
      s.dlq = { sub: '1 message · cảnh báo', tone: 'danger' };
      s.flow = ['q-dlq', 'q-w'];
      s.chart = poison && ack === 'after' ? backlogChart([{ sim: fixed, label: `${W} worker, có DLQ`, tone: enough ? 'ok' : 'kernel' }, { sim: loop, label: 'poison lặp', tone: 'danger', dashed: true }]) : s.chart;
      s.stats.cap = st(`${fmt(mu)} /s`, enough ? 'ok' : 'kernel');
      s.stats.dlq = st('1 trong DLQ', 'kernel');
      s.side = {
        title: 'images.dlq',
        head: ['message', 'x-delivery-count', 'lý do'],
        rows: [
          [C('im_bomb'), C('4', 'danger'), C('delivery_limit')],
          [C('im_5e0'), C('4', 'danger'), C('hết lượt thử (S3 403)')],
        ],
        tone: 'danger',
      };
    },
  );

  /* ---------- ⑥ Autoscale ---------- */
  r.step(
    {
      title: `Autoscale theo hàng đợi (KEDA): 6 → ${kedaPeakPods} pod trong 2 phút`,
      note: (
        <>
          <p>
            CPU không phải tín hiệu tốt cho worker: worker luôn bận 100% dù hàng đợi tồn 10 hay 100.000. Tín hiệu đúng là <b>hàng đợi</b>. KEDA
            đọc RabbitMQ management API mỗi 15 giây với hai trigger: <code>MessageRate</code> 6 ảnh/giây mỗi pod (theo kịp lượng vào) và{' '}
            <code>QueueLength</code> 100 ảnh tồn mỗi pod (xả tồn). HPA lấy số lớn hơn, trong khoảng 4–40.
          </p>
          <p>
            19:00 lượng vào tăng vọt, KEDA tính cần {NEED} pod theo tốc độ; phút đầu đã tồn {fmt(keda.peak)} ảnh nên trigger độ dài hàng đợi
            đẩy lên <b>{kedaPeakPods} pod</b> để xả. Pod mới sẵn sàng sau khoảng 1 phút. Chờ lâu nhất khoảng{' '}
            {mins(keda.peak / (kedaPeakPods * PER_POD))} cho ảnh vào trong 2 phút đầu, hết tồn lúc {keda.drainAt ? hm(keda.drainAt) : '–'}, sau
            đó mỗi ảnh chờ dưới 1 giây.{' '}
            {enough ? '' : `So với ${W} pod cố định: tồn ${fmt(fixed.peak)}, chờ ${mins(maxWait(fixed, mu))}.`}
          </p>
        </>
      ),
      code: 'topology.yaml:52-71',
      log: [log.app(`19:00:15 KEDA: rate 167/s ÷ 6 → desired ${NEED}`), log.ok(`19:02 ${kedaPeakPods} pod · backlog ${fmt(keda.at(5))}`)],
    },
    (s) => {
      s.phase = '⑥ Autoscale theo độ dài hàng đợi';
      s.tl = [];
      ev('19:00:15', `KEDA: desired 6 → ${NEED}`, 'app');
      ev(`${hm(keda.peakAt)}:00`, `tồn đỉnh ${fmt(keda.peak)} → desired ${kedaPeakPods}`, 'kernel');
      ev(`${hm(keda.peakAt + 1)}:00`, `${kedaPeakPods} pod chạy, xả tồn`, 'ok');
      ev(keda.drainAt ? `${hm(keda.drainAt)}:00` : '21:00:00', `hết tồn, về ${NEED} pod`, 'ok');
      setWorkers(s, kedaPeakPods, () => 'busy');
      s.wSub = `${kedaPeakPods} pod (KEDA)`;
      s.dlq = { sub: '0 message', tone: 'hw' };
      s.q = { sub: `ready ${fmt(keda.at(10))}`, tone: 'hw' };
      s.flow = ['q-w', 'w-s3', 'w-db'];
      s.chart = backlogChart([
        { sim: fixed, label: `${W} cố định`, tone: enough ? 'muted' : 'danger', dashed: true },
        { sim: keda, label: 'KEDA 4–40', tone: 'ok' },
      ]);
      s.stats = {
        arr: st('167 /s', 'app'),
        cap: st(`${fmt(kedaPeakPods * PER_POD)} /s`, 'ok'),
        backlog: st(`đỉnh ${fmt(keda.peak)}`, 'ok'),
        wait: st(`~${mins(keda.peak / (kedaPeakPods * PER_POD))}`, 'ok'),
        lost: st('0', 'ok'),
        dlq: st('0', 'ok'),
      };
      s.side = {
        title: 'HPA image-worker (KEDA)',
        head: ['giờ', 'rate', 'tồn', 'pod'],
        rows: [
          [C('18:59'), C('33/s'), C('0'), C('6')],
          [C('19:01'), C('167/s'), C(fmt(keda.at(1)), 'kernel'), C(`6 → ${NEED}`, 'app')],
          [C('19:02'), C('167/s'), C(fmt(keda.at(2)), 'kernel'), C(String(Math.round(keda.pods[2])), 'app')],
          [C('19:10'), C('167/s'), C(fmt(keda.at(10))), C(String(Math.round(keda.pods[10])))],
          [C('20:10'), C('33/s'), C('0'), C(`${NEED} → 6`, 'ok')],
        ],
        tone: 'ok',
      };
    },
  );

  r.step(
    {
      title: `Scale xuống an toàn, và tiền: ${fmt(podHoursKeda)} thay vì ${fmt(podHoursFixed)} giờ-pod/ngày`,
      note: (
        <>
          <p>
            Scale xuống là lúc pod bị tắt giữa chừng. Worker bắt <code>SIGTERM</code>: <b>ngừng nhận việc mới</b> (basic.cancel), làm nốt tối đa 4
            ảnh đang giữ, ack, rồi thoát; <code>terminationGracePeriodSeconds: 60</code> đủ cho việc đó. Có làm không kịp thì ack sau vẫn đảm bảo
            không mất. <code>stabilizationWindowSeconds: 300</code> tránh scale lên xuống liên tục khi lượng vào dao động.
          </p>
          <p>
            Tiền: {W} pod cố định chạy cả ngày = {fmt(podHoursFixed)} giờ-pod{enough ? '' : ' (mà vẫn vỡ SLO)'}. KEDA: khoảng 6 pod suốt 22 giờ +{' '}
            {NEED}–{kedaPeakPods} pod quanh cao điểm ≈ <b>{fmt(podHoursKeda)} giờ-pod</b>. Đánh đổi: phụ thuộc thêm KEDA, pod mới mất ~1 phút để
            sẵn sàng (cần node trống hoặc cluster autoscaler), và giới hạn trên (40) phải nhỏ hơn sức chịu của S3 và Postgres.
          </p>
        </>
      ),
      code: 'worker:@shutdown',
      log: [log.app('20:10 scale 28 → 6: SIGTERM → basic.cancel → làm nốt 4 ảnh → exit 0'), log.ok(`${fmt(podHoursKeda)} giờ-pod/ngày`)],
    },
    (s) => {
      ev('20:10:00', `scale ${NEED} → 6, SIGTERM`, 'kernel');
      ev('20:10:05', 'pod cũ làm nốt 4 ảnh, ack, thoát', 'ok');
      setWorkers(s, kedaPeakPods, (i) => (i < 6 ? 'busy' : 'idle'));
      s.wSub = `${kedaPeakPods} → 6 pod`;
      s.chart = backlogChart([
        { sim: fixed, label: `${W} cố định`, tone: enough ? 'muted' : 'danger', dashed: true },
        { sim: keda, label: 'KEDA 4–40', tone: 'ok' },
      ]);
      s.side = {
        title: 'Chi phí worker mỗi ngày',
        head: ['cách', 'giờ-pod', 'SLO 30 s'],
        rows: [
          [C(`${W} pod cố định`), C(fmt(podHoursFixed)), C(enough ? 'đạt' : 'vỡ', enough ? 'ok' : 'danger')],
          [C(`${NEED + 2} pod cố định`), C(fmt((NEED + 2) * 24)), C('đạt', 'ok')],
          [C('KEDA 4–40'), C(fmt(podHoursKeda), 'ok'), C('đạt (trừ ~2 phút đầu)', 'ok')],
        ],
        tone: 'ok',
        hl: 2,
      };
    },
  );

  /* ---------- ⑦ Vận hành, so sánh ---------- */
  r.step(
    {
      title: 'Vận hành: nhìn gì, báo động khi nào',
      note: (
        <>
          <p>
            Metric quan trọng nhất của pipeline không phải CPU mà là <b>tuổi của message cũ nhất</b> (hoặc thời gian từ <code>queued_at</code> tới{' '}
            <code>ready_at</code>): nó đo trực tiếp SLO. Kèm theo: độ dài hàng đợi, tốc độ vào/ra, số unacked, số consumer, độ dài DLQ, số lần
            restart của worker, tỉ lệ ảnh <code>rejected</code>.
          </p>
          <p>
            Runbook "hàng đợi tăng mãi": (1) so tốc độ vào/ra: vào tăng hay ra giảm? (2) ra giảm: worker có CrashLoopBackOff? log lỗi gì? message
            nào đang được giao lại nhiều lần? (3) chuyển message độc sang DLQ bằng tay nếu delivery-limit chưa bật; (4) scale tay nếu KEDA chạm
            max; (5) nếu S3/DB là nút thắt thì scale worker không giúp, phải giảm concurrency.
          </p>
        </>
      ),
      code: 'topology.yaml:52-71',
      log: log.app('alert: ImageSLOBreach, QueueGrowing, DLQNotEmpty, WorkerCrashLoop'),
    },
    (s) => {
      s.phase = '⑦ Vận hành và so sánh';
      s.tl = [];
      ev('cảnh báo', 'ảnh chờ lâu nhất > 30 s trong 5 phút', 'danger');
      ev('cảnh báo', 'hàng đợi tăng liên tục 10 phút', 'kernel');
      ev('cảnh báo', 'images.dlq > 0', 'kernel');
      ev('cảnh báo', 'worker restart > 3 trong 10 phút', 'kernel');
      ev('cảnh báo', 'KEDA ở max 40 pod > 15 phút', 'kernel');
      s.side = {
        title: 'Dashboard pipeline ảnh',
        head: ['metric', 'bình thường'],
        rows: [
          [C('ready_at − queued_at p95'), C('< 30 s')],
          [C('rabbitmq_queue_messages_ready'), C('< 2.000')],
          [C('publish/s vs deliver/s'), C('ra ≥ vào')],
          [C('images.dlq messages'), C('0')],
          [C('images rejected / giờ'), C('< 0,5%')],
        ],
        tone: 'muted',
      };
    },
  );

  r.step(
    {
      title: 'So sánh các cách',
      note: (
        <>
          <p>
            Số liệu từ mô phỏng: cao điểm {LAMBDA} ảnh/giây trong 60 phút, mỗi worker {PER_POD} ảnh/giây, worker chết lúc 19:20, ảnh bom lúc 19:10.
          </p>
          <p>Ba quyết định độc lập: ack khi nào (mất hay chạy lại), xử lý lỗi thế nào (lặp mãi hay cách ly), và bao nhiêu worker (cố định hay theo hàng đợi).</p>
        </>
      ),
      log: log.app('so sánh: sync, autoAck, ack sau, ack sau + DLQ + KEDA'),
    },
    (s) => {
      s.mode = 'compare';
    },
  );

  r.step(
    {
      title: 'Chọn cái nào khi nào?',
      note: (
        <ul>
          <li>
            <b>Vài ảnh mỗi phút, nội bộ</b>: resize đồng bộ vẫn chấp nhận được nếu chạy trong pool luồng riêng có giới hạn, có timeout và giới hạn
            pixel.
          </li>
          <li>
            <b>Sản phẩm thật</b>: presigned upload + hàng đợi + worker riêng, ack sau khi xong, khoá output cố định theo ảnh, đọc header trước khi
            decode.
          </li>
          <li>
            <b>Luôn luôn</b>: phân loại lỗi tạm/vĩnh viễn, retry có backoff qua hàng đợi trễ, quorum queue + delivery-limit + DLQ có cảnh báo.
          </li>
          <li>
            <b>Tải dao động theo giờ</b>: KEDA theo tốc độ vào + độ dài hàng đợi, có cận trên tính theo sức chịu của S3/DB.
          </li>
          <li>
            Không có RabbitMQ? SQS có sẵn visibility timeout + redrive policy (maxReceiveCount); Kafka thì poison message chặn cả partition, cần
            topic retry/DLT riêng.
          </li>
        </ul>
      ),
      log: log.ok(`đã chọn: ${ACK_NAME[ack]} · ${W} worker${poison ? ' · có ảnh độc' : ''}`),
    },
    (s) => {
      s.mode = 'choose';
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const TL_MAX = 5;
const W_TONE: Record<WSt, Tone> = { idle: 'muted', busy: 'dns', crash: 'danger', backoff: 'kernel', off: 'muted' };

function Tile({ label, s }: { label: string; s: Stat }) {
  return (
    <div
      style={{
        flex: 1,
        minWidth: 0,
        border: `1.5px solid var(--c-${s.tone})`,
        background: `color-mix(in srgb, var(--c-${s.tone}) 10%, transparent)`,
        borderRadius: 10,
        padding: '4px 8px',
      }}
    >
      <div style={{ fontSize: 12.5, color: 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</div>
      <div style={{ fontSize: 16, fontWeight: 700, color: `var(--c-${s.tone})`, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
        {s.v}
      </div>
    </div>
  );
}

function Pipeline({ s }: { s: S }) {
  const on = (k: string) => s.flow.includes(k);
  const wire = (k: string, from: [number, number], to: [number, number], tone: Tone, bend = 0) => (
    <Wire key={k} from={from} to={to} tone={on(k) ? tone : 'muted'} active={on(k)} arrow="end" dashed={!on(k)} bend={bend} />
  );
  return (
    <g>
      <Box x={20} y={56} w={84} h={52} title="Người bán" sub={s.seller} tone="app" active={on('sel-api')} />
      <Box x={120} y={56} w={104} h={52} title="API ×6" sub={s.api.sub} tone={s.api.tone} active={on('sel-api')} />
      <Box x={240} y={56} w={160} h={52} title="RabbitMQ: images" sub={s.q.sub} tone={s.q.tone} dim={!s.async} />
      <Box x={416} y={56} w={144} h={52} title="S3 ảnh đã resize" sub={s.s3img} tone="hw" active={on('w-s3') || on('api-s3')} />
      <Box x={120} y={124} w={104} h={50} title="S3 ảnh gốc" sub="orig/{id}" tone="hw" dim={!s.async} />
      <Box x={120} y={186} w={104} h={50} title="Hàng đợi trễ" sub={s.retry} tone="kernel" dim={!s.async} />
      <Box x={240} y={124} w={160} h={112} title={`image-worker`} sub={s.wSub} tone="dns" dim={!s.async}>
        {s.workers.map((w, i) =>
          w === 'off' ? null : (
            <rect
              key={i}
              x={10 + (i % 10) * 14.4}
              y={50 + Math.floor(i / 10) * 14.5}
              width={11}
              height={11}
              rx={2.5}
              className={`tone-${W_TONE[w]}`}
              style={{ fill: w === 'idle' ? 'none' : 'var(--tone)', stroke: 'var(--tone)', strokeWidth: 1.2, opacity: w === 'backoff' ? 0.55 : 1 }}
            />
          ),
        )}
      </Box>
      <Box x={416} y={124} w={144} h={50} title="Postgres" sub={s.db} tone="kernel" active={on('w-db') || on('api-s3')} />
      <Box x={416} y={186} w={144} h={50} title="images.dlq" sub={s.dlq.sub} tone={s.dlq.tone} dim={!s.async} />
      {wire('sel-api', [104, 82], [120, 82], 'app')}
      {wire('api-q', [224, 82], [240, 82], 'app')}
      {wire('sel-s3o', [62, 108], [120, 150], 'hw', -10)}
      {wire('s3o-w', [224, 148], [240, 148], 'hw')}
      {wire('q-w', [320, 108], [320, 124], 'hw')}
      {wire('w-s3', [400, 132], [430, 108], 'dns')}
      {wire('w-db', [400, 160], [416, 160], 'dns')}
      {wire('w-retry', [240, 214], [224, 214], 'kernel')}
      {wire('q-dlq', [400, 222], [416, 222], 'danger')}
      {wire('api-s3', [172, 56], [488, 56], 'danger', 14)}
    </g>
  );
}

function LineChart({ c, x, y, w, h }: { c: Chart; x: number; y: number; w: number; h: number }) {
  const px0 = x + 52;
  const px1 = x + w - 18;
  const py0 = y + h - 26;
  const py1 = y + 52;
  const sx = (v: number) => px0 + (Math.min(v, c.xMax) / c.xMax) * (px1 - px0);
  const sy = (v: number) => py0 - (Math.min(v, c.yMax) / c.yMax) * (py0 - py1);
  let lx = 12;
  return (
    <g>
      <Box x={x} y={y} w={w} h={h} title={c.title} tone="muted">
        {c.series.map((s) => {
          const el = (
            <g key={s.label} className={`tone-${s.tone}`}>
              <line x1={lx} y1={34} x2={lx + 16} y2={34} style={{ stroke: 'var(--tone)', strokeWidth: 2.5, strokeDasharray: s.dashed ? '5 4' : undefined }} />
              <text x={lx + 21} y={38} fontSize={12.5} style={{ fill: 'var(--tone)' }}>
                {s.label}
              </text>
            </g>
          );
          lx += 34 + s.label.length * 6.6;
          return el;
        })}
      </Box>
      <line x1={px0} y1={py0} x2={px1} y2={py0} style={{ stroke: 'var(--line-2)' }} />
      <line x1={px0} y1={py0} x2={px0} y2={py1} style={{ stroke: 'var(--line-2)' }} />
      <text x={px0 - 6} y={py1 + 4} textAnchor="end" className="mono" fontSize={10} style={{ fill: 'var(--muted)' }}>
        {c.yTop}
      </text>
      <text x={px0 - 6} y={py0 + 4} textAnchor="end" className="mono" fontSize={10} style={{ fill: 'var(--muted)' }}>
        0
      </text>
      <text x={px0} y={py0 + 16} fontSize={12} style={{ fill: 'var(--muted)' }}>
        {c.xL}
      </text>
      <text x={px1} y={py0 + 16} textAnchor="end" fontSize={12} style={{ fill: 'var(--muted)' }}>
        {c.xR}
      </text>
      {c.vline && (
        <g className={`tone-${c.vline.tone}`}>
          <line x1={sx(c.vline.x)} y1={py0} x2={sx(c.vline.x)} y2={py1} style={{ stroke: 'var(--tone)', strokeDasharray: '6 4' }} />
          <text x={sx(c.vline.x) + 5} y={py1 + 10} fontSize={12} style={{ fill: 'var(--muted)' }}>
            {c.vline.label}
          </text>
        </g>
      )}
      {c.series.map((s) => (
        <polyline
          key={s.label}
          className={`tone-${s.tone}`}
          points={s.pts.map(([a, b]) => `${sx(a)},${sy(b)}`).join(' ')}
          style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: s.dashed ? 1.6 : 2.6, strokeDasharray: s.dashed ? '6 4' : undefined, opacity: s.dashed ? 0.8 : 1 }}
        />
      ))}
      {c.dot && <circle cx={sx(c.dot.x)} cy={sy(c.dot.y)} r={5} className={`tone-${c.dot.tone}`} style={{ fill: 'var(--tone)' }} />}
    </g>
  );
}

function Compare({ w }: { w: number }) {
  const mu = w * PER_POD;
  const fixed = simulate(() => mu);
  const keda = simKeda();
  const lost = Math.max(40, Math.round(fixed.at(T_CRASH) / w));
  const th = { textAlign: 'left' as const, padding: '4px 6px', fontWeight: 400, color: 'var(--muted)', fontSize: 13.5, whiteSpace: 'nowrap' as const };
  const td = { padding: '6px 6px', borderTop: '1px solid color-mix(in srgb, var(--c-dns) 25%, transparent)' };
  const rows: { name: string; tone: Tone; c: string[] }[] = [
    { name: 'Resize trong API', tone: 'danger', c: ['p99 4–10 s, 5xx 30%', '~2.400 upload', 'cả sàn chậm', 'thấp'] },
    { name: `Hàng đợi + autoAck`, tone: 'danger', c: ['202 trong 12 ms', `~${fmt(lost)} / pod chết`, 'mất ảnh + buffer', 'thấp'] },
    { name: 'Ack sau, chưa có DLQ', tone: 'kernel', c: ['202 trong 12 ms', '0', `vòng lặp chết, còn ~${Math.round(LOOP_CAP * 100)}% công suất`, 'vừa'] },
    { name: 'Ack sau + DLQ + đọc header', tone: 'ok', c: ['202 trong 12 ms', '0', '3 lần giao rồi cách ly', 'vừa'] },
  ];
  return (
    <div className="minitable tone-dns" style={{ padding: '4px 8px 8px' }}>
      <div style={{ fontSize: 15.5, padding: '2px 2px 4px' }}>Cách nhận và xử lý · cao điểm {LAMBDA} ảnh/giây</div>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
        <thead>
          <tr>
            <th style={th}>Cách</th>
            <th style={th}>API khi cao điểm</th>
            <th style={th}>Ảnh mất khi worker chết</th>
            <th style={th}>Ảnh độc</th>
            <th style={th}>Phức tạp</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name}>
              <td style={{ ...td, fontWeight: 700, color: `var(--c-${r.tone})`, whiteSpace: 'nowrap' }}>{r.name}</td>
              {r.c.map((x, i) => (
                <td key={i} style={td}>
                  {x}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ fontSize: 15.5, padding: '10px 2px 4px' }}>Số worker</div>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
        <thead>
          <tr>
            <th style={th}>Cách</th>
            <th style={th}>Tồn đỉnh</th>
            <th style={th}>Chờ lâu nhất</th>
            <th style={th}>Giờ-pod / ngày</th>
          </tr>
        </thead>
        <tbody>
          {[
            { name: `${w} pod cố định`, tone: (mu >= LAMBDA ? 'kernel' : 'danger') as Tone, c: [fmt(fixed.peak), mu >= LAMBDA ? '< 1 s' : mins(fixed.peak / mu), fmt(w * 24)] },
            { name: `${NEED + 2} pod cố định`, tone: 'kernel' as Tone, c: ['~0', '< 1 s', fmt((NEED + 2) * 24)] },
            {
              name: 'KEDA 4–40',
              tone: 'ok' as Tone,
              c: [fmt(keda.peak), mins(keda.peak / (Math.max(...keda.pods) * PER_POD)), fmt(Math.round(6 * 22.5 + keda.pods.slice(0, 90).reduce((a, b) => a + b, 0) / 60))],
            },
          ].map((r) => (
            <tr key={r.name}>
              <td style={{ ...td, fontWeight: 700, color: `var(--c-${r.tone})`, whiteSpace: 'nowrap' }}>{r.name}</td>
              {r.c.map((x, i) => (
                <td key={i} style={td}>
                  {x}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Choose() {
  const cards: { tone: Tone; title: string; lines: string[] }[] = [
    { tone: 'kernel', title: 'Nhận việc', lines: ['presigned PUT lên S3', 'complete → publish → 202', 'sweeper cho ảnh kẹt'] },
    { tone: 'ok', title: 'Xử lý', lines: ['ack sau, prefetch nhỏ', 'khoá output cố định', 'đọc header trước decode'] },
    { tone: 'dns', title: 'Lỗi và tải', lines: ['retry trễ 10s/60s/5m', 'delivery-limit → DLQ', 'KEDA theo hàng đợi'] },
  ];
  return (
    <>
      {cards.map((c, i) => (
        <Box key={c.title} x={20 + i * 310} y={50} w={296} h={160} title={c.title} tone={c.tone}>
          {c.lines.map((l, j) => (
            <text key={j} x={14} y={64 + j * 30} fontSize={15}>
              {l}
            </text>
          ))}
        </Box>
      ))}
      <Box x={20} y={226} w={916} h={210} title="Con số để nhớ" tone="muted">
        {[
          `Lượng vào > công suất: tồn tăng (vào − ra) mỗi giây, không tự giảm. ${LAMBDA} − 120 = 47/s → 169.000 ảnh sau 1 giờ.`,
          'autoAck bỏ qua prefetch: worker chết mang theo mọi message trong buffer của nó.',
          'Ack sau = at-least-once: việc phải chạy lại được (khoá cố định, UPDATE có điều kiện).',
          'Ảnh 30.000 × 30.000 chỉ 8 MB trên đĩa nhưng 3,6 GB khi giải nén: đọc header trước.',
        ].map((l, j) => (
          <text key={j} x={14} y={66 + j * 36} fontSize={14.5}>
            • {l}
          </text>
        ))}
      </Box>
    </>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const ack = parseAck(inputs.ack);
  const w = parseW(inputs.workers);
  const tag = `${ACK_NAME[ack]} · ${w} worker${inputs.poison !== false ? ' · ảnh độc' : ''}`;
  const tl = s.tl.slice(-TL_MAX);
  const tiles = (
    <Html x={20} y={452} w={920} h={76}>
      <div style={{ display: 'flex', gap: 8, height: '100%' }}>
        <Tile label="Ảnh vào" s={s.stats.arr} />
        <Tile label="Xử lý được" s={s.stats.cap} />
        <Tile label="Ảnh tồn" s={s.stats.backlog} />
        <Tile label="Chờ lâu nhất" s={s.stats.wait} />
        <Tile label="Ảnh bị mất" s={s.stats.lost} />
        <Tile label="Crash / DLQ" s={s.stats.dlq} />
      </div>
    </Html>
  );
  const header = (
    <>
      <Label x={20} y={30} size={18} weight={700}>
        {s.phase}
      </Label>
      <Pill x={940 - (tag.length * 6.7 + 14)} y={14} text={tag} tone="dns" />
    </>
  );

  if (s.mode !== 'sim') {
    return (
      <Stage label="So sánh các cách xử lý ảnh">
        {header}
        {s.mode === 'compare' ? (
          <Html x={20} y={44} w={920} h={396}>
            <Compare w={w} />
          </Html>
        ) : (
          <Choose />
        )}
        {tiles}
      </Stage>
    );
  }

  return (
    <Stage label="Pipeline xử lý ảnh">
      {header}
      <Pipeline s={s} />
      {s.chart ? (
        <LineChart c={s.chart} x={20} y={246} w={540} h={194} />
      ) : (
        <Box x={20} y={246} w={540} h={194} title="Biểu đồ" sub="(chưa có số liệu)" tone="muted" />
      )}
      <Html x={576} y={44} w={364} h={200}>
        <MiniTable
          title="Dòng thời gian"
          head={['giờ', 'sự kiện']}
          rows={tl.map((e) => [e.t, <span style={{ color: e.tone ? `var(--c-${e.tone})` : undefined, fontFamily: 'var(--hand)', fontSize: 13.5 }}>{e.e}</span>])}
          highlight={tl.length ? [tl.length - 1] : []}
          tone="app"
          empty="(chưa có sự kiện)"
        />
      </Html>
      <Html x={576} y={252} w={364} h={188}>
        {s.side ? (
          <MiniTable
            title={s.side.title}
            head={s.side.head}
            rows={s.side.rows.map((row) => row.map((c) => <span style={{ color: c.tone ? `var(--c-${c.tone})` : undefined }}>{c.t}</span>))}
            highlight={s.side.hl !== undefined ? [s.side.hl] : []}
            tone={s.side.tone}
          />
        ) : (
          <MiniTable title="Grafana" head={['metric', 'giá trị']} rows={[]} tone="muted" empty="(chưa có số liệu)" />
        )}
      </Html>
      {tiles}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Bài toán &amp; con số</h2>
      <p>
        Sàn thương mại điện tử, người bán upload ảnh sản phẩm (JPEG ~4 MB, 12 MP), mỗi ảnh cần 3 cỡ 320/1024/2048 px. Cao điểm 19:00–20:00 có
        10.000 ảnh/phút ≈ 167 ảnh/giây, ngoài giờ ~2.000 ảnh/phút. Hạ tầng: 6 pod API × 2 vCPU, Postgres, RabbitMQ (quorum queue), S3, Kubernetes,
        KEDA, Prometheus/Grafana. SLO: ảnh sẵn sàng trong 30 giây (p95), không mất ảnh, API khác không bị ảnh hưởng.
      </p>
      <ul>
        <li>CPU mỗi ảnh ~0,3 s (libvips) → cao điểm cần ~50 core; API chỉ có 12 core.</li>
        <li>RAM mỗi ảnh đang giải nén: 12 MP × 4 byte ≈ 48 MB.</li>
        <li>Mỗi worker pod (2 vCPU, prefetch 4) làm ~6 ảnh/giây → cần ~28 pod lúc cao điểm, ~6 pod lúc thường.</li>
      </ul>

      <h2>Vì sao code ngây thơ hỏng</h2>
      <ul>
        <li>
          <b>Việc nặng trên đường đi của request</b>: CPU của API bị resize chiếm hết, mọi endpoint khác chậm theo (không cô lập tài nguyên).
        </li>
        <li>
          <b>RAM theo số ảnh đang xử lý</b>: 30 ảnh × 48 MB = 1,4 GB mỗi pod → OOMKilled.
        </li>
        <li>
          <b>Sập dây chuyền</b>: liveness probe timeout → restart → tải dồn sang pod khác → chúng cũng restart; app mobile retry làm tải tăng thêm.
        </li>
        <li>
          Tách ra hàng đợi rồi vẫn có thể hỏng: <b>autoAck</b> làm mất message khi worker chết; <b>ack sau nhưng không đếm lần giao</b> thì một
          message độc giết lần lượt mọi worker.
        </li>
      </ul>

      <h2>Các cách giải</h2>
      <table>
        <thead>
          <tr>
            <th>Cách</th>
            <th>Đúng</th>
            <th>Thông lượng</th>
            <th>Độ phức tạp</th>
            <th>Khi nào dùng</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Resize trong API</td>
            <td>đúng khi tải nhỏ; sập dây chuyền khi tải lớn</td>
            <td>≤ 40 ảnh/s cho cả 12 core</td>
            <td>thấp</td>
            <td>công cụ nội bộ, vài ảnh/phút</td>
          </tr>
          <tr>
            <td>Hàng đợi + worker, autoAck</td>
            <td>at-most-once: worker chết là mất cả buffer</td>
            <td>cao</td>
            <td>vừa</td>
            <td>việc mất được (log, metric phụ)</td>
          </tr>
          <tr>
            <td>Hàng đợi + worker, ack sau + idempotent</td>
            <td>at-least-once, chạy lại vô hại</td>
            <td>cao, scale theo số worker</td>
            <td>vừa</td>
            <td>mặc định cho xử lý nền</td>
          </tr>
          <tr>
            <td>+ retry trễ, delivery-limit, DLQ, đọc header</td>
            <td>cách ly message độc sau 3 lần</td>
            <td>không bị poison kéo sập</td>
            <td>vừa–cao</td>
            <td>mọi pipeline nhận dữ liệu từ người dùng</td>
          </tr>
          <tr>
            <td>+ KEDA theo hàng đợi</td>
            <td>như trên</td>
            <td>theo lượng vào; trễ ~1 phút khi tăng đột ngột</td>
            <td>cao hơn (thêm KEDA)</td>
            <td>tải dao động theo giờ</td>
          </tr>
        </tbody>
      </table>
      <p>
        <b>Toán học của backlog</b>: gọi λ là lượng vào, μ là công suất. Nếu λ &gt; μ, hàng đợi dài thêm (λ − μ) mỗi giây và không bao giờ tự ngắn
        lại khi λ còn cao. 20 worker × 6 = 120 ảnh/s so với 167: tồn thêm 47/s → 169.200 ảnh sau 1 giờ; ảnh cuối chờ 169.200 / 120 ≈ 23 phút. Sau
        cao điểm, tồn rút với tốc độ μ − λ_thấp = 120 − 33 = 87/s → mất thêm ~32 phút. Hàng đợi không tạo ra công suất; nó chỉ đổi "sập" thành
        "chậm" và cho bạn thời gian.
      </p>
      <p>
        <b>Prefetch và autoAck</b>: <code>basic.qos(prefetch)</code> chỉ áp dụng cho consumer dùng manual ack. Với autoAck, broker đẩy message
        nhanh nhất có thể và coi như đã giao xong. Quorum queue đếm số lần giao trong header <code>x-delivery-count</code> và dead-letter khi vượt{' '}
        <code>x-delivery-limit</code>; dead-letter kiểu <code>at-least-once</code> cần <code>x-overflow: reject-publish</code>.
      </p>
      <p>
        Đơn giản hoá trong mô phỏng: lượng vào là bậc thang (167/s trong 60 phút, 33/s sau đó), công suất mỗi pod cố định 6 ảnh/s, KEDA phản ứng
        sau 1 phút, khi poison lặp công suất còn 35% cho tới khi on-call xoá tay message lúc 19:25.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Dùng autoAck cho nhanh, rồi mất hàng nghìn việc mỗi lần deploy worker.</li>
        <li>Prefetch quá lớn (hoặc không đặt): một worker ôm hết, worker mới scale lên không có việc; worker chết thì nhiều việc phải giao lại.</li>
        <li>
          <code>nack(requeue=true)</code> cho mọi lỗi: lỗi vĩnh viễn lặp vô hạn, lỗi tạm thời dội tải vào hệ thống đang quá tải.
        </li>
        <li>Khoá output ngẫu nhiên (UUID, timestamp): chạy lại sinh file rác; DB và S3 không khớp.</li>
        <li>Decode ảnh trước khi kiểm tra kích thước: decompression bomb giết worker. Đặt giới hạn pixel (sharp <code>limitInputPixels</code>, ImageMagick policy.xml).</li>
        <li>Có DLQ nhưng không có cảnh báo và không có công cụ redrive: DLQ thành nghĩa địa.</li>
        <li>Autoscale theo CPU: worker luôn 100% CPU nên HPA không phân biệt được tồn 10 hay 100.000.</li>
        <li>Không xử lý SIGTERM: mỗi lần scale xuống là một loạt việc bị cắt ngang và giao lại.</li>
        <li>Không có sweeper cho ảnh kẹt <code>processing</code> khi publish lỗi sau khi đã ghi DB.</li>
      </ul>

      <h2>Vận hành</h2>
      <p>Metric và cảnh báo:</p>
      <ul>
        <li>
          SLO: phân phối <code>ready_at − queued_at</code> (histogram từ worker), cảnh báo khi p95 &gt; 30 s trong 5 phút. Tuổi message cũ nhất là
          tín hiệu sớm nhất.
        </li>
        <li>
          RabbitMQ (Prometheus plugin): <code>rabbitmq_queue_messages_ready</code>, <code>rabbitmq_queue_messages_unacked</code>, tốc độ publish và
          deliver, số consumer. Cảnh báo khi ready tăng liên tục 10 phút.
        </li>
        <li>
          <code>images.dlq</code> &gt; 0; tỉ lệ <code>rejected</code> tăng bất thường (có thể là bug decode, không phải ảnh xấu).
        </li>
        <li>
          Worker: <code>kube_pod_container_status_restarts_total</code>, lý do OOMKilled, số replica so với max của KEDA.
        </li>
        <li>Trace: span upload → complete → publish → consume → resize → put → ack, gắn image_id để tìm một ảnh chậm.</li>
      </ul>
      <p>Runbook "ảnh không hiện / hàng đợi tăng":</p>
      <ol>
        <li>So publish/s và deliver/s: lượng vào tăng (cần scale) hay lượng ra giảm (worker hỏng)?</li>
        <li>Lượng ra giảm: worker có CrashLoopBackOff không? Log lỗi gì? Message nào có <code>x-delivery-count</code> cao?</li>
        <li>Message độc: chuyển sang DLQ (shovel hoặc công cụ nội bộ) nếu delivery-limit chưa bật.</li>
        <li>KEDA đã ở max: tăng max chỉ khi S3/Postgres còn chịu được; nếu chúng là nút thắt, giảm concurrency.</li>
        <li>Sau sự cố: redrive DLQ sau khi sửa lỗi; chạy sweeper cho ảnh kẹt; viết postmortem với con số.</li>
      </ol>

      <h2>Kiểm tra bằng tay</h2>
      <pre>
        <code>{`# Trạng thái hàng đợi: ready, unacked, consumer
rabbitmqctl list_queues name type messages_ready messages_unacknowledged consumers
rabbitmqctl list_consumers queue_name channel_pid prefetch_count ack_required

# Bắn 10.000 ảnh/phút bằng k6 (mỗi VU: presign → PUT → complete)
k6 run --vus 200 --duration 10m upload.js

# Giết một worker giữa chừng, xem message unacked quay lại
kubectl get pod -l app=image-worker --field-selector=status.phase=Running -o name | head -1 | xargs -r kubectl delete --wait=false
rabbitmqctl list_queues name messages_ready messages_unacknowledged

# Tạo ảnh bom 30000x30000 (PNG một màu nén rất nhỏ) để thử lớp 1 và lớp 2
vips black bomb.png 30000 30000
ls -lh bomb.png

# Xem message trong DLQ (không lấy ra)
rabbitmqadmin get queue=images.dlq ackmode=reject_requeue_true count=5

# KEDA đang tính gì
kubectl get scaledobject image-worker
kubectl get hpa keda-hpa-image-worker -w`}</code>
      </pre>
      <pre>
        <code>{`-- Ảnh kẹt: processing quá 10 phút (sweeper đẩy lại)
SELECT id, queued_at FROM images
 WHERE status = 'processing' AND queued_at < now() - interval '10 minutes'
 ORDER BY queued_at LIMIT 1000;

-- Phân phối thời gian xử lý trong 1 giờ qua
SELECT percentile_cont(ARRAY[0.5, 0.95, 0.99]) WITHIN GROUP (ORDER BY ready_at - queued_at)
  FROM images WHERE ready_at > now() - interval '1 hour';`}</code>
      </pre>

      <h2>Câu hỏi phỏng vấn</h2>
      <ol>
        <li>Thiết kế pipeline xử lý 10.000 ảnh/phút. API nhận ảnh thế nào, worker scale thế nào?</li>
        <li>autoAck và manual ack khác nhau ở đâu? Prefetch có tác dụng gì, và vì sao nó bị bỏ qua với autoAck?</li>
        <li>Worker chết sau khi đã ghi output nhưng trước khi ack. Chuyện gì xảy ra, và làm sao để không sao?</li>
        <li>Một message làm worker crash mỗi lần xử lý. Hệ thống phát hiện và cô lập nó thế nào?</li>
        <li>Lượng vào 167/s, công suất 120/s trong 1 giờ: tồn bao nhiêu, ảnh cuối chờ bao lâu, bao lâu thì hết tồn?</li>
        <li>Vì sao autoscale worker theo CPU không hiệu quả? Bạn scale theo tín hiệu gì?</li>
      </ol>

      <h2>Bài tập tự làm</h2>
      <ol>
        <li>Dựng RabbitMQ + MinIO + Postgres bằng docker compose. Viết API presign/complete và worker resize bằng sharp hoặc libvips.</li>
        <li>Chạy k6 với lượng vào lớn hơn công suất; vẽ độ dài hàng đợi theo thời gian và so với công thức (λ − μ) × t.</li>
        <li>Chuyển worker sang autoAck, giết pod giữa lúc tồn nhiều, đếm số ảnh kẹt <code>processing</code>. Chuyển lại manual ack và lặp lại.</li>
        <li>Tạo ảnh bom bằng <code>vips black</code>; quan sát vòng lặp chết; thêm kiểm tra header và quorum queue với delivery-limit 3.</li>
        <li>Thêm hàng đợi trễ 10s/60s/5m với TTL + DLX; giả lập S3 trả 503 ngẫu nhiên 5%.</li>
        <li>Cài KEDA trên kind/minikube, cấu hình ScaledObject theo QueueLength; quan sát số pod khi bắn tải.</li>
      </ol>

      <h2>Liên kết bài khác</h2>
      <ul>
        <li>
          <a href="/courses/distributed-systems/message-queue">Message queue</a>: ack, prefetch, at-least-once.
        </li>
        <li>
          <a href="/courses/infrastructure-devops/rabbitmq">RabbitMQ</a>: exchange, quorum queue, dead-letter.
        </li>
        <li>
          <a href="/courses/scalability-reliability/load-leveling">Load leveling</a>: hàng đợi làm bộ đệm cho tải đột biến.
        </li>
        <li>
          <a href="/courses/scalability-reliability/retry-backoff">Retry &amp; backoff</a>: vì sao thử lại phải giãn cách.
        </li>
        <li>
          <a href="/courses/api-security/idempotency-key">Idempotency</a>: làm cho việc chạy lại vô hại.
        </li>
        <li>
          <a href="/courses/infrastructure-devops/k8s-ingress-hpa">HPA</a>: autoscale trong Kubernetes.
        </li>
        <li>
          <a href="/courses/scalability-reliability/graceful-shutdown">Graceful shutdown</a>: SIGTERM, làm nốt việc rồi thoát.
        </li>
        <li>
          <a href="/courses/api-security/file-upload">Upload file</a>: presigned URL, giới hạn kích thước.
        </li>
        <li>
          <a href="/courses/capstone/scheduled-jobs">Gửi nhắc lịch khi chạy 3 server</a>: hàng đợi bằng bảng jobs + SKIP LOCKED.
        </li>
        <li>
          <a href="/courses/networking/backpressure">Backpressure</a>: khi bên nhận chậm hơn bên gửi.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'image-pipeline',
  section: 'capstone',
  order: 923,
  level: 'Middle',
  title: 'Pipeline xử lý ảnh: 10.000 ảnh upload mỗi phút',
  short: 'Hàng đợi, worker, retry, poison message, DLQ và autoscale theo độ dài hàng đợi',
  summary:
    'Xử lý ảnh đồng bộ làm treo API; tách ra queue + worker, ack sau khi xong, retry có backoff, ảnh hỏng thành poison message vào DLQ, idempotent theo khoá ảnh, scale worker theo backlog.',
  code: [
    { name: 'upload', lang: 'go', source: '', variants: UPLOAD, caption: 'API: resize ngây thơ; presigned upload + complete + publish' },
    { name: 'worker', lang: 'go', source: '', variants: WORKER, caption: 'Worker: prefetch, ack, đọc header, khoá cố định, retry, DLQ' },
    { name: 'topology.yaml', lang: 'yaml', source: YAML, caption: 'Quorum queue + delivery-limit, hàng đợi trễ, DLQ, Deployment, KEDA' },
  ],
  inputs: [
    {
      key: 'ack',
      label: 'Khi nào ack',
      type: 'select',
      options: [
        { value: 'auto', label: 'autoAck: ack ngay khi nhận' },
        { value: 'after', label: 'Ack sau khi xử lý xong' },
      ],
    },
    { key: 'workers', label: 'Số worker cố định', type: 'range', min: 10, max: 40, step: 5, hint: `Cần ≥ ${NEED} pod (${PER_POD} ảnh/s mỗi pod) để theo kịp 167 ảnh/s` },
    { key: 'poison', label: 'Có ảnh độc (poison message)', type: 'toggle', hint: 'Ảnh 30.000 × 30.000 px làm worker OOM khi giải nén' },
  ],
  defaults: { ack: 'after', workers: 20, poison: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Người bán, API' },
    { tone: 'hw', label: 'RabbitMQ, S3' },
    { tone: 'dns', label: 'Worker đang chạy' },
    { tone: 'kernel', label: 'Postgres, retry, backoff' },
    { tone: 'danger', label: 'Crash, mất ảnh, tồn vượt SLO' },
    { tone: 'ok', label: 'Ổn, đạt SLO' },
  ],
};

export default lesson;
