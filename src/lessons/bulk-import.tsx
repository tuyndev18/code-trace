import type { CSSProperties, ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Mover, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Method = 'row' | 'batch' | 'copy';
type Panel = 'brief' | 'csv' | 'tx' | 'job' | 'sql' | 'progress' | 'errors' | 'compare' | 'rules' | 'measure' | 'patch';
type Node = 'seller' | 'api' | 's3' | 'jobs' | 'worker' | 'pg' | 'replica';
type Spot = 'up' | 'put' | 'stream' | 'write' | 'naive' | 'repl' | 'claim';

interface S {
  head: string;
  phase: { text: string; tone: Tone };
  /** Giây kể từ lúc người bán bắt đầu tải file lên. */
  t: number;
  /** Dòng của file này đã commit vào products. */
  loaded: number;
  /** Số lô đã commit. */
  lots: number;
  /** Chỉ số lô đang chạy (-1: không có). */
  inflight: number;
  /** Số lô đã ghi nhưng chưa commit (bản ngây thơ: một transaction lớn). */
  pend: number;
  /** Số lô bị rollback (tô đỏ từ ô 0). */
  rolled: number;
  /** Lô được làm lại sau khi worker chết (-1: không có). */
  redo: number;
  rate: number;
  /** Giây còn lại, -1 = không rõ. */
  eta: number;
  lag: number;
  errors: number;
  dups: number;
  ram: number;
  on: Node[];
  dead: Node[];
  file: Spot | null;
  lot: Spot | null;
  job: string;
  ckpt: number;
  panel: Panel;
  hl: number;
  caption: string;
  verdict: { text: string; tone: Tone } | null;
}

const TOTAL = 2_000_000;
const LOT = 10_000;
const RATE: Record<Method, number> = { row: 500, batch: 20_000, copy: 43_000 };
const METHOD_NAME: Record<Method, string> = {
  row: 'INSERT từng dòng, 1 transaction',
  batch: 'INSERT 1.000 dòng/câu, commit mỗi lô',
  copy: 'COPY vào staging + upsert',
};

const fmt = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const dec = (n: number, d = 1) => n.toFixed(d).replace('.', ',');
function dur(sec: number) {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s} s`;
  if (s < 600) return `${Math.floor(s / 60)} ph ${s % 60} s`;
  return `${Math.round(s / 60)} phút`;
}

/* ---------------- Code ---------------- */

const UPLOAD: CodeFile['variants'] = {
  go: {
    file: 'upload.go',
    source: `// ✗ Bản ngây thơ: làm hết trong một request
func importNaive(w http.ResponseWriter, r *http.Request) {
	rows, err := csv.NewReader(r.Body).ReadAll() // 300 MB → ~1,3 GB object trong RAM «readall»
	if err != nil { http.Error(w, err.Error(), 400); return }
	ctx := context.Background() // không gắn r.Context(): client bỏ đi vẫn chạy tiếp
	tx, _ := db.Begin(ctx) // MỘT transaction cho 2 triệu dòng «begin»
	defer tx.Rollback(ctx)
	for _, row := range rows[1:] { «loop»
		_, err := tx.Exec(ctx, "INSERT INTO products(seller_id, sku, name, price) VALUES ($1,$2,$3,$4)", seller(r), row[0], row[1], row[2]) «insert»
		if err != nil { http.Error(w, err.Error(), 400); return } // 1 dòng lỗi → mất hết «fail»
	}
	tx.Commit(ctx) «commitall»
}

// ✓ Bản đúng: client PUT file thẳng lên S3, API chỉ tạo job
func uploadURL(w http.ResponseWriter, r *http.Request) {
	key := fmt.Sprintf("imports/%d/%s.csv", seller(r), uuid.NewString())
	req, _ := presigner.PresignPutObject(r.Context(), &s3.PutObjectInput{Bucket: &bucket, Key: &key}, s3.WithPresignExpires(15*time.Minute)) «presign»
	json.NewEncoder(w).Encode(map[string]string{"key": key, "url": req.URL})
}

func createImport(w http.ResponseWriter, r *http.Request) {
	var body struct{ Key string \`json:"key"\` }
	json.NewDecoder(r.Body).Decode(&body)
	var id int64
	err := db.QueryRow(r.Context(), "INSERT INTO import_jobs(seller_id, object_key) VALUES ($1,$2) ON CONFLICT (seller_id, object_key) DO UPDATE SET object_key = EXCLUDED.object_key RETURNING id", seller(r), body.Key).Scan(&id) «createjob»
	if err != nil { http.Error(w, "db", 500); return }
	w.WriteHeader(http.StatusAccepted) «accepted»
	json.NewEncoder(w).Encode(map[string]any{"job_id": id, "status_url": fmt.Sprintf("/imports/%d", id)}) «accepted»
}
`,
  },
  node: {
    file: 'upload.ts',
    source: `// ✗ Bản ngây thơ: làm hết trong một request (express + multer + pg)
app.post("/imports/naive", upload.single("file"), async (req, res) => {
  const rows = parse(req.file!.buffer); // memoryStorage: 300 MB → ~1,3 GB object «readall»
  const client = await pool.connect();
  try {
    await client.query("BEGIN"); // MỘT transaction cho 2 triệu dòng «begin»
    for (const r of rows) { «loop»
      await client.query("INSERT INTO products(seller_id, sku, name, price) VALUES ($1,$2,$3,$4)", [req.user.sellerId, r.sku, r.name, r.price]); «insert»
    }
    await client.query("COMMIT"); «commitall»
    res.json({ imported: rows.length });
  } catch (e) {
    await client.query("ROLLBACK"); // 1 dòng lỗi → mất hết «fail»
    res.status(400).json({ error: String(e) });
  } finally { client.release(); }
});

// ✓ Bản đúng: client PUT file thẳng lên S3, API chỉ tạo job
app.post("/imports/upload-url", async (req, res) => {
  const key = \`imports/\${req.user.sellerId}/\${randomUUID()}.csv\`;
  const url = await getSignedUrl(s3, new PutObjectCommand({ Bucket: BUCKET, Key: key }), { expiresIn: 900 }); «presign»
  res.json({ key, url });
});

app.post("/imports", async (req, res) => {
  const { rows } = await pool.query(
    "INSERT INTO import_jobs(seller_id, object_key) VALUES ($1,$2) ON CONFLICT (seller_id, object_key) DO UPDATE SET object_key = EXCLUDED.object_key RETURNING id", «createjob»
    [req.user.sellerId, req.body.key]);
  res.status(202).json({ jobId: rows[0].id, statusUrl: \`/imports/\${rows[0].id}\` }); «accepted»
});
`,
  },
  java: {
    file: 'ImportController.java',
    source: `// ✗ Bản ngây thơ: làm hết trong một request (Spring Boot + JdbcTemplate)
@PostMapping("/imports/naive")
@Transactional // MỘT transaction cho 2 triệu dòng «begin»
public Map<String, Object> importNaive(@RequestParam MultipartFile file, @AuthenticationPrincipal Seller s) throws IOException {
    List<String[]> rows = parseCsv(file.getBytes()); // 300 MB → ~1,3 GB object trên heap «readall»
    for (String[] r : rows) { «loop»
        jdbc.update("INSERT INTO products(seller_id, sku, name, price) VALUES (?,?,?,?)", s.id(), r[0], r[1], new BigDecimal(r[2])); «insert,fail»
    }
    return Map.of("imported", rows.size()); // hàm trả về mới COMMIT; exception → rollback hết «commitall»
}

// ✓ Bản đúng: client PUT file thẳng lên S3, API chỉ tạo job
@PostMapping("/imports/upload-url")
public Map<String, String> uploadUrl(@AuthenticationPrincipal Seller s) {
    String key = "imports/%d/%s.csv".formatted(s.id(), UUID.randomUUID());
    var req = PutObjectPresignRequest.builder().signatureDuration(Duration.ofMinutes(15))
        .putObjectRequest(b -> b.bucket(bucket).key(key)).build();
    return Map.of("key", key, "url", presigner.presignPutObject(req).url().toString()); «presign»
}

@PostMapping("/imports")
public ResponseEntity<Map<String, Object>> create(@RequestBody CreateImport body, @AuthenticationPrincipal Seller s) {
    Long id = jdbc.queryForObject("INSERT INTO import_jobs(seller_id, object_key) VALUES (?,?) " +
        "ON CONFLICT (seller_id, object_key) DO UPDATE SET object_key = EXCLUDED.object_key RETURNING id", Long.class, s.id(), body.key()); «createjob»
    return ResponseEntity.accepted().body(Map.of("jobId", id, "statusUrl", "/imports/" + id)); «accepted»
}
`,
  },
  csharp: {
    file: 'Imports.cs',
    source: `// ✗ Bản ngây thơ: làm hết trong một request (ASP.NET Core + Npgsql)
app.MapPost("/imports/naive", async (IFormFile file, NpgsqlDataSource db, ClaimsPrincipal u) =>
{
    var rows = ParseCsv(await ReadAllAsync(file)); // 300 MB → ~1,3 GB object «readall»
    await using var conn = await db.OpenConnectionAsync();
    await using var tx = await conn.BeginTransactionAsync(); // MỘT transaction cho 2 triệu dòng «begin»
    foreach (var r in rows) «loop»
    {
        await using var cmd = new NpgsqlCommand("INSERT INTO products(seller_id, sku, name, price) VALUES ($1,$2,$3,$4)", conn, tx); «insert»
        cmd.Parameters.AddWithValue(u.SellerId()); cmd.Parameters.AddWithValue(r.Sku);
        cmd.Parameters.AddWithValue(r.Name); cmd.Parameters.AddWithValue(r.Price);
        await cmd.ExecuteNonQueryAsync(); // 1 dòng lỗi → exception → mất hết «fail»
    }
    await tx.CommitAsync(); «commitall»
    return Results.Ok(new { imported = rows.Count });
});

// ✓ Bản đúng: client PUT file thẳng lên S3, API chỉ tạo job
app.MapPost("/imports/upload-url", (IAmazonS3 s3, ClaimsPrincipal u) =>
{
    var key = $"imports/{u.SellerId()}/{Guid.NewGuid()}.csv";
    var url = s3.GetPreSignedURL(new GetPreSignedUrlRequest { BucketName = Bucket, Key = key, Verb = HttpVerb.PUT, Expires = DateTime.UtcNow.AddMinutes(15) }); «presign»
    return Results.Ok(new { key, url });
});

app.MapPost("/imports", async (CreateImport body, NpgsqlDataSource db, ClaimsPrincipal u) =>
{
    await using var cmd = db.CreateCommand("INSERT INTO import_jobs(seller_id, object_key) VALUES ($1,$2) ON CONFLICT (seller_id, object_key) DO UPDATE SET object_key = EXCLUDED.object_key RETURNING id");
    cmd.Parameters.AddWithValue(u.SellerId()); cmd.Parameters.AddWithValue(body.Key);
    var id = (long)(await cmd.ExecuteScalarAsync())!; «createjob»
    return Results.Accepted($"/imports/{id}", new { jobId = id }); «accepted»
});
`,
  },
  rust: {
    file: 'upload.rs',
    source: `// ✗ Bản ngây thơ: làm hết trong một request (axum + sqlx)
async fn import_naive(State(db): State<PgPool>, seller: Seller, body: Bytes) -> Result<Json<Value>, AppError> {
    let rows = parse_csv(&body)?; // body 300 MB + ~1 GB struct trong RAM «readall»
    let mut tx = db.begin().await?; // MỘT transaction cho 2 triệu dòng «begin»
    for r in &rows { «loop»
        sqlx::query("INSERT INTO products(seller_id, sku, name, price) VALUES ($1,$2,$3,$4)") «insert»
            .bind(seller.id).bind(&r.sku).bind(&r.name).bind(r.price)
            .execute(&mut *tx).await?; // 1 dòng lỗi → return sớm, tx bị drop → rollback hết «fail»
    }
    tx.commit().await?; «commitall»
    Ok(Json(json!({ "imported": rows.len() })))
}

// ✓ Bản đúng: client PUT file thẳng lên S3, API chỉ tạo job
async fn upload_url(State(s3): State<aws_sdk_s3::Client>, seller: Seller) -> Result<Json<Value>, AppError> {
    let key = format!("imports/{}/{}.csv", seller.id, Uuid::new_v4());
    let req = s3.put_object().bucket(BUCKET).key(&key)
        .presigned(PresigningConfig::expires_in(Duration::from_secs(900))?).await?; «presign»
    Ok(Json(json!({ "key": key, "url": req.uri() })))
}

async fn create_import(State(db): State<PgPool>, seller: Seller, Json(b): Json<CreateImport>) -> Result<(StatusCode, Json<Value>), AppError> {
    let id: i64 = sqlx::query_scalar("INSERT INTO import_jobs(seller_id, object_key) VALUES ($1,$2) ON CONFLICT (seller_id, object_key) DO UPDATE SET object_key = EXCLUDED.object_key RETURNING id") «createjob»
        .bind(seller.id).bind(&b.key).fetch_one(&db).await?;
    Ok((StatusCode::ACCEPTED, Json(json!({ "job_id": id, "status_url": format!("/imports/{id}") })))) «accepted»
}
`,
  },
};

const IMPORTER: CodeFile['variants'] = {
  go: {
    file: 'importer.go',
    source: `// Worker nền (pgx v5 + aws-sdk-go-v2)
func runImport(ctx context.Context, job Job) error {
	obj, err := s3c.GetObject(ctx, &s3.GetObjectInput{Bucket: &bucket, Key: &job.Key})
	if err != nil { return err }
	defer obj.Body.Close()
	rd := csv.NewReader(bufio.NewReaderSize(obj.Body, 1<<20)) // đọc dạng stream, RAM vài MB «stream»
	seen := make(map[uint64]struct{}, 2_000_000) // hash SKU đã gặp: 8 byte/khoá
	var line int64; batch := make([][]any, 0, 10_000); var errs []ImportErr
	for {
		rec, err := rd.Read()
		if err == io.EOF { break }
		line++
		if line <= job.CheckpointLine { seen[hashSKU(rec)] = struct{}{}; continue } // đã commit trước khi worker chết «resume»
		row, verr := validate(rec, err, seen) // định dạng, giá âm, SKU trùng trong file «validate»
		if verr != nil { errs = append(errs, ImportErr{line, verr.Error()}); continue } «report»
		batch = append(batch, []any{line, job.ID, job.SellerID, row.SKU, row.Name, row.Price})
		if len(batch) == cap(batch) { «batch»
			if err := flush(ctx, job, batch, errs, line); err != nil { return err }
			batch, errs = batch[:0], errs[:0]
		}
	}
	return flush(ctx, job, batch, errs, line)
}

func flush(ctx context.Context, job Job, batch [][]any, errs []ImportErr, line int64) error {
	waitReplicaLag(ctx, 2*time.Second) // replica trễ quá 2 s thì chờ «throttle»
	return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error { «tx»
		if _, err := tx.CopyFrom(ctx, pgx.Identifier{"import_staging"}, stagingCols, pgx.CopyFromRows(batch)); err != nil { return err } «copy»
		if _, err := tx.Exec(ctx, upsertSQL, job.ID); err != nil { return err } «upsert»
		if err := insertErrors(ctx, tx, job.ID, errs); err != nil { return err } «report»
		_, err := tx.Exec(ctx, "UPDATE import_jobs SET checkpoint_line=$2, processed=processed+$3 WHERE id=$1", job.ID, line, len(batch)) «checkpoint»
		return err // BeginFunc: nil → COMMIT, lỗi → ROLLBACK «commit»
	})
}
`,
  },
  node: {
    file: 'importer.ts',
    source: `// Worker nền (pg + pg-copy-streams + csv-parse)
import { from as copyFrom } from "pg-copy-streams";

export async function runImport(job: Job) {
  const obj = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: job.key }));
  const records = (obj.Body as Readable).pipe(parse({ from_line: 2 })); // đọc dạng stream, RAM vài MB «stream»
  const seen = new Set<string>(); let line = 1; let batch: string[] = []; let errs: ImportErr[] = [];
  for await (const rec of records) {
    line++;
    if (line <= job.checkpointLine) { seen.add(rec[0]); continue; } // đã commit trước khi worker chết «resume»
    const err = validate(rec, seen); // định dạng, giá âm, SKU trùng trong file «validate»
    if (err) { errs.push({ line, err }); continue; } «report»
    batch.push(toCopyLine(line, job, rec)); // tab-separated, đã escape
    if (batch.length === 10_000) { await flush(job, batch, errs, line); batch = []; errs = []; } «batch»
  }
  await flush(job, batch, errs, line);
}

async function flush(job: Job, batch: string[], errs: ImportErr[], line: number) {
  await waitReplicaLag(2_000); // replica trễ quá 2 s thì chờ «throttle»
  const c = await pool.connect();
  try {
    await c.query("BEGIN"); «tx»
    await pipeline(Readable.from(batch), c.query(copyFrom("COPY import_staging(line_no, job_id, seller_id, sku, name, price) FROM STDIN"))); «copy»
    await c.query(UPSERT_SQL, [job.id]); «upsert»
    await insertErrors(c, job.id, errs); «report»
    await c.query("UPDATE import_jobs SET checkpoint_line=$2, processed=processed+$3 WHERE id=$1", [job.id, line, batch.length]); «checkpoint»
    await c.query("COMMIT"); «commit»
  } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
}
`,
  },
  java: {
    file: 'ImportWorker.java',
    source: `// Worker nền (Spring + PgJDBC CopyManager + commons-csv)
public void run(Job job) throws IOException {
    try (var in = s3.getObject(b -> b.bucket(bucket).key(job.key()));
         var csv = CSVFormat.DEFAULT.builder().setHeader().setSkipHeaderRecord(true).build()
                 .parse(new InputStreamReader(in, UTF_8))) { // đọc dạng stream, RAM vài MB «stream»
        Set<String> seen = new HashSet<>(); long line = 1; int n = 0;
        var batch = new StringBuilder(); var errs = new ArrayList<ImportErr>();
        for (CSVRecord rec : csv) {
            line++;
            if (line <= job.checkpointLine()) { seen.add(rec.get(0)); continue; } // đã commit trước khi worker chết «resume»
            String err = validate(rec, seen); // định dạng, giá âm, SKU trùng trong file «validate»
            if (err != null) { errs.add(new ImportErr(line, err)); continue; } «report»
            appendCopyLine(batch, line, job, rec); n++;
            if (n == 10_000) { flush(job, batch, errs, n, line); batch.setLength(0); errs.clear(); n = 0; } «batch»
        }
        flush(job, batch, errs, n, line);
    }
}

void flush(Job job, StringBuilder batch, List<ImportErr> errs, int n, long line) {
    waitReplicaLag(Duration.ofSeconds(2)); // replica trễ quá 2 s thì chờ «throttle»
    txTemplate.executeWithoutResult(st -> jdbc.execute((ConnectionCallback<Void>) c -> { «tx»
        new CopyManager(c.unwrap(BaseConnection.class)).copyIn("COPY import_staging(line_no, job_id, seller_id, sku, name, price) FROM STDIN", new StringReader(batch.toString())); «copy»
        jdbc.update(UPSERT_SQL, job.id()); «upsert»
        insertErrors(job.id(), errs); «report»
        jdbc.update("UPDATE import_jobs SET checkpoint_line=?, processed=processed+? WHERE id=?", line, n, job.id()); «checkpoint»
        return null;
    })); // TransactionTemplate: không exception → COMMIT, có → ROLLBACK «commit»
}
`,
  },
  csharp: {
    file: 'ImportWorker.cs',
    source: `// Worker nền (Npgsql + CsvHelper)
async Task RunAsync(Job job, CancellationToken ct)
{
    using var obj = await s3.GetObjectAsync(Bucket, job.Key, ct);
    using var csv = new CsvReader(new StreamReader(obj.ResponseStream), CultureInfo.InvariantCulture); // đọc dạng stream «stream»
    var seen = new HashSet<string>(); long line = 1; var batch = new List<Row>(10_000); var errs = new List<ImportErr>();
    await csv.ReadAsync(); csv.ReadHeader();
    while (await csv.ReadAsync())
    {
        line++;
        if (line <= job.CheckpointLine) { seen.Add(csv.GetField(0)!); continue; } // đã commit trước khi worker chết «resume»
        var (row, err) = Validate(csv, line, seen); // định dạng, giá âm, SKU trùng trong file «validate»
        if (err is not null) { errs.Add(new(line, err)); continue; } «report»
        batch.Add(row!);
        if (batch.Count == 10_000) { await FlushAsync(job, batch, errs, line, ct); batch.Clear(); errs.Clear(); } «batch»
    }
    await FlushAsync(job, batch, errs, line, ct);
}

async Task FlushAsync(Job job, List<Row> batch, List<ImportErr> errs, long line, CancellationToken ct)
{
    await WaitReplicaLagAsync(TimeSpan.FromSeconds(2), ct); // replica trễ quá 2 s thì chờ «throttle»
    await using var conn = await db.OpenConnectionAsync(ct);
    await using var tx = await conn.BeginTransactionAsync(ct); «tx»
    await using (var w = await conn.BeginBinaryImportAsync("COPY import_staging(line_no, job_id, seller_id, sku, name, price) FROM STDIN (FORMAT BINARY)", ct)) «copy»
    {
        foreach (var r in batch) await w.WriteRowAsync(ct, r.Line, job.Id, job.SellerId, r.Sku, r.Name, r.Price);
        await w.CompleteAsync(ct); // thiếu dòng này thì COPY bị huỷ khi Dispose
    }
    await ExecAsync(conn, tx, UpsertSql, ct, job.Id); «upsert»
    await InsertErrorsAsync(conn, tx, job.Id, errs, ct); «report»
    await ExecAsync(conn, tx, "UPDATE import_jobs SET checkpoint_line=$2, processed=processed+$3 WHERE id=$1", ct, job.Id, line, batch.Count); «checkpoint»
    await tx.CommitAsync(ct); «commit»
}
`,
  },
  rust: {
    file: 'importer.rs',
    source: `// Worker nền (tokio + sqlx + csv-async)
async fn run_import(db: &PgPool, s3: &aws_sdk_s3::Client, job: &Job) -> anyhow::Result<()> {
    let obj = s3.get_object().bucket(BUCKET).key(&job.key).send().await?;
    let mut rd = csv_async::AsyncReader::from_reader(obj.body.into_async_read()); // đọc dạng stream «stream»
    let (mut seen, mut line) = (HashSet::new(), 1i64);
    let (mut batch, mut errs) = (Vec::with_capacity(10_000), Vec::new());
    let mut records = rd.records();
    while let Some(rec) = records.next().await {
        line += 1;
        if line <= job.checkpoint_line { seen.insert(rec?[0].to_string()); continue; } // đã commit trước khi worker chết «resume»
        match validate(rec, &mut seen) { // định dạng, giá âm, SKU trùng trong file «validate»
            Ok(row) => batch.push((line, row)),
            Err(e) => errs.push((line, e.to_string())), «report»
        }
        if batch.len() == 10_000 { flush(db, job, &mut batch, &mut errs, line).await?; } «batch»
    }
    flush(db, job, &mut batch, &mut errs, line).await
}

async fn flush(db: &PgPool, job: &Job, batch: &mut Vec<(i64, Row)>, errs: &mut Vec<(i64, String)>, line: i64) -> anyhow::Result<()> {
    wait_replica_lag(db, Duration::from_secs(2)).await?; // replica trễ quá 2 s thì chờ «throttle»
    let mut tx = db.begin().await?; «tx»
    let mut copy = tx.copy_in_raw("COPY import_staging(line_no, job_id, seller_id, sku, name, price) FROM STDIN (FORMAT csv)").await?; «copy»
    copy.send(to_csv_bytes(job, batch)).await?;
    copy.finish().await?;
    sqlx::query(UPSERT_SQL).bind(job.id).execute(&mut *tx).await?; «upsert»
    insert_errors(&mut tx, job.id, errs).await?; «report»
    sqlx::query("UPDATE import_jobs SET checkpoint_line=$2, processed=processed+$3 WHERE id=$1")
        .bind(job.id).bind(line).bind(batch.len() as i64).execute(&mut *tx).await?; «checkpoint»
    tx.commit().await?; // drop mà chưa commit → ROLLBACK «commit»
    batch.clear(); errs.clear();
    Ok(())
}
`,
  },
};

const SQL = `-- Khoá tự nhiên: chạy lại bao nhiêu lần cũng không sinh dòng trùng
CREATE UNIQUE INDEX CONCURRENTLY products_seller_sku ON products (seller_id, sku);
-- Bảng tạm UNLOGGED: không ghi WAL, không sang replica, không index
CREATE UNLOGGED TABLE import_staging (
  line_no bigint, job_id bigint, seller_id bigint, sku text, name text, price numeric(12,2)
);
CREATE TABLE import_jobs (
  id bigserial PRIMARY KEY, seller_id bigint NOT NULL, object_key text NOT NULL,
  status text NOT NULL DEFAULT 'queued',   -- queued | running | done | done_with_errors
  processed bigint NOT NULL DEFAULT 0, error_rows bigint NOT NULL DEFAULT 0,
  checkpoint_line bigint NOT NULL DEFAULT 1, locked_until timestamptz,
  UNIQUE (seller_id, object_key)
);
CREATE TABLE import_errors (job_id bigint, line_no bigint, reason text, PRIMARY KEY (job_id, line_no));

-- ✗ Ngây thơ: mỗi dòng một round trip (~2 ms)
INSERT INTO products (seller_id, sku, name, price) VALUES ($1, $2, $3, $4);
-- Theo lô: 1.000 dòng một câu lệnh, 10 câu một transaction
INSERT INTO products (seller_id, sku, name, price) VALUES ($1,$2,$3,$4), ($5,$6,$7,$8) /* … 1.000 bộ */
  ON CONFLICT (seller_id, sku) DO UPDATE SET name = EXCLUDED.name, price = EXCLUDED.price;

-- ✓ COPY: một luồng dữ liệu, không parse/plan từng dòng
COPY import_staging (line_no, job_id, seller_id, sku, name, price) FROM STDIN;
-- Upsert staging → products (cùng transaction với COPY và checkpoint)
INSERT INTO products (seller_id, sku, name, price)
SELECT DISTINCT ON (sku) seller_id, sku, name, price
  FROM import_staging WHERE job_id = $1
 ORDER BY sku, line_no                  -- phòng thủ: một SKU chỉ một lần mỗi câu
ON CONFLICT (seller_id, sku) DO UPDATE
   SET name = EXCLUDED.name, price = EXCLUDED.price, updated_at = now()
 WHERE (products.name, products.price) IS DISTINCT FROM (EXCLUDED.name, EXCLUDED.price);
DELETE FROM import_staging WHERE job_id = $1;

-- Worker nhận job; tối đa 2 worker import cho cả cụm (xem bài job-queue-db)
UPDATE import_jobs SET status = 'running', locked_until = now() + interval '60 seconds'
 WHERE id = (SELECT id FROM import_jobs
              WHERE status IN ('queued', 'running') AND coalesce(locked_until, '-infinity') < now()
              ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
RETURNING id, object_key, checkpoint_line;

-- Theo dõi
SELECT pid, now() - xact_start AS tx_age, state, left(query, 40) FROM pg_stat_activity
 WHERE xact_start < now() - interval '1 minute';
SELECT application_name, replay_lag FROM pg_stat_replication;
SELECT relid::regclass, tuples_processed, bytes_processed FROM pg_stat_progress_copy;
SELECT status, processed, error_rows FROM import_jobs WHERE id = $1;  -- GET /imports/:id và SSE
`;

/* ---------------- Mô phỏng ---------------- */

function parseMethod(v: unknown): Method {
  return v === 'row' || v === 'batch' ? v : 'copy';
}

function build(inputs: Record<string, unknown>) {
  const method = parseMethod(inputs.method);
  const errPct = String(inputs.errors ?? '2') === '0' ? 0 : 2;
  const crash = inputs.crash === true || inputs.crash === 'true';
  const e = errPct / 100;
  const naive = method === 'row';

  const r = recorder<S>({
    head: 'Import 2 triệu sản phẩm từ CSV',
    phase: { text: 'Bài toán', tone: 'app' },
    t: 0,
    loaded: 0,
    lots: 0,
    inflight: -1,
    pend: 0,
    rolled: 0,
    redo: -1,
    rate: 0,
    eta: -1,
    lag: 0,
    errors: 0,
    dups: 0,
    ram: naive ? 180 : 0,
    on: [],
    dead: [],
    file: null,
    lot: null,
    job: '',
    ckpt: 1,
    panel: 'brief',
    hl: -1,
    caption: '',
    verdict: null,
  });

  r.step(
    {
      title: 'Bài toán: người bán tải lên 2 triệu sản phẩm',
      note: (
        <>
          <p>
            Một người bán lớn đồng bộ danh mục mỗi tuần: file CSV <b>2.000.000 dòng, 300 MB</b> (sku, tên, giá). Bảng <code>products</code>{' '}
            đang có 8 triệu dòng và phục vụ <b>1.500 request đọc/giây</b> cho trang sản phẩm. Ingress cắt request sau <b>60 s</b>.
          </p>
          <p>
            Yêu cầu nghe đơn giản: “đọc file, ghi vào DB”. Cái khó nằm ở con số: 2 triệu lần làm một việc nhỏ, chỉ cần mỗi lần chậm 2 ms là
            đã thành hơn một giờ. Đang chạy cách: <b>{METHOD_NAME[method]}</b>.
          </p>
        </>
      ),
      log: log.app(`POST /imports · seller=1842 · products.csv 300 MB · 2.000.000 dòng`),
    },
    (s) => {
      s.caption = 'Mỗi ô ở khung dưới là một lô 10.000 dòng: 200 ô = cả file.';
    },
  );

  r.step(
    {
      title: 'Nhìn vào file: dữ liệu thật luôn bẩn',
      note: (
        <>
          <p>
            File do người dùng xuất từ Excel hoặc phần mềm kho. Dữ liệu thật luôn có dòng hỏng:{' '}
            {errPct ? (
              <>
                ở đây <b>2% = 40.000 dòng</b> lỗi: giá âm, giá viết kiểu <code>1.290.000đ</code>, thiếu SKU, cùng một SKU xuất hiện hai lần.
              </>
            ) : (
              <>file lần này sạch, nhưng hệ thống vẫn phải sẵn sàng cho lần sau có giá âm, giá viết kiểu “1.290.000đ”, SKU trùng.</>
            )}
          </p>
          <p>
            Câu hỏi thiết kế đầu tiên: <b>một dòng lỗi thì sao?</b> Từ chối cả file, hay nạp phần đúng và trả lại danh sách dòng sai kèm số
            dòng để người bán sửa? Với file 2 triệu dòng, chỉ cách thứ hai dùng được.
          </p>
        </>
      ),
      log: errPct ? log.warn('mẫu 10.000 dòng đầu: 204 dòng không hợp lệ (2%)') : log.app('mẫu 10.000 dòng đầu: hợp lệ'),
    },
    (s) => {
      s.panel = 'csv';
      s.hl = errPct ? 2 : -1;
      s.errors = 0;
    },
  );

  if (naive) buildNaive(r, errPct, crash);
  else buildJob(r, method, errPct, e, crash);

  r.step(
    {
      title: 'So sánh ba cách nạp',
      note: (
        <>
          <p>
            Cùng 2 triệu dòng, cùng một Postgres. <b>INSERT từng dòng</b> bị giới hạn bởi round trip: 500 dòng/s dù DB gần như rảnh.{' '}
            <b>INSERT nhiều dòng</b> gộp 1.000 dòng vào một câu, giảm round trip 1.000 lần: ~20.000 dòng/s. <b>COPY</b> gửi một luồng dữ
            liệu, server không phải parse và lập kế hoạch từng câu: vào staging không index nhanh hơn nữa, rồi upsert một lần mỗi lô:
            ~43.000 dòng/s, gấp gần 90 lần bản đầu.
          </p>
          <p>
            Nhưng tốc độ không phải điểm quan trọng nhất. Điều làm bản đúng <i>an toàn</i> là: transaction ngắn theo lô, checkpoint cùng
            transaction, khoá tự nhiên <code>(seller_id, sku)</code> + <code>ON CONFLICT</code>, lỗi theo dòng thay vì all-or-nothing.
          </p>
        </>
      ),
      log: log.app(`${METHOD_NAME[method]}: ${fmt(RATE[method])} dòng/s`),
    },
    (s) => {
      s.panel = 'compare';
      s.hl = method === 'row' ? 0 : method === 'batch' ? 1 : 2;
      s.file = null;
      s.lot = null;
      s.on = [];
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Import lớn là <b>việc nền</b>, không phải request: file lên thẳng object storage, API trả <b>202 + job id</b>, worker đọc stream,
            validate từng dòng, nạp theo lô bằng <code>COPY</code> vào staging rồi <code>INSERT … ON CONFLICT</code>, ghi lỗi và checkpoint
            trong cùng transaction của lô, báo tiến độ qua API/SSE, giới hạn số job chạy song song và tự chờ khi replica trễ.
          </p>
          <p>
            Thử đổi Inputs: <b>Cách nạp</b> = INSERT từng dòng để thấy timeout, rollback và dòng trùng; bật <b>Worker chết giữa chừng</b> để
            thấy checkpoint cứu 1,2 triệu dòng; đặt <b>Tỉ lệ dòng lỗi</b> = 2% để thấy báo cáo lỗi theo dòng.
          </p>
        </>
      ),
      log: log.ok('import: lô nhỏ · COPY · upsert · checkpoint · lỗi theo dòng'),
    },
    (s) => {
      s.panel = 'rules';
      s.hl = -1;
      s.phase = { text: 'Tổng kết', tone: 'ok' };
    },
  );

  return r.frames;
}

type Rec = ReturnType<typeof recorder<S>>;

function buildNaive(r: Rec, errPct: number, crash: boolean) {
  const t0 = 43; // upload 40 s + parse 3 s
  r.step(
    {
      title: 'Upload 300 MB qua API trong một request',
      note: (
        <>
          <p>
            Form upload gửi <code>multipart/form-data</code> tới API. Đường truyền của người bán ~60 Mbit/s: 300 MB mất khoảng{' '}
            <b>40 giây</b>, tức là đã tiêu 2/3 ngân sách timeout 60 s của ingress trước khi dòng code đầu tiên chạy.
          </p>
          <p>Trong 40 giây đó, một worker thread (hoặc một kết nối) của API bị giữ chỉ để nhận byte.</p>
        </>
      ),
      code: 'upload:@readall',
      log: log.net('POST /imports/naive · Content-Length: 314572800 · 40 s'),
    },
    (s) => {
      s.phase = { text: 'Bản ngây thơ', tone: 'danger' };
      s.panel = 'brief';
      s.hl = 5;
      s.file = 'up';
      s.on = ['seller', 'api'];
      s.t = 40;
      s.caption = 'File đi xuyên qua API: pod API giữ toàn bộ 300 MB.';
    },
  );

  r.step(
    {
      title: 'Đọc cả file vào RAM',
      note: (
        <>
          <p>
            <code>ReadAll</code> / <code>getBytes()</code> / multer memoryStorage giữ nguyên 300 MB, rồi parse thành 2 triệu object. Mỗi
            dòng thành mảng 4 chuỗi kèm header object, ~500 byte: thêm khoảng <b>1 GB</b>. Pod API giới hạn 1,5 GiB đang ở <b>1,3 GB</b>.
          </p>
          <p>
            Hai người bán import cùng lúc trên cùng pod là OOMKilled (xem bài <a href="#/lesson/oom-incident">Sự cố OOMKilled</a>). Bộ nhớ
            cần tỉ lệ với kích thước file, nên không có giới hạn nào là đủ.
          </p>
        </>
      ),
      code: 'upload:@readall',
      log: log.warn('api-7f9c: RSS 1,3 GB / limit 1,5 GiB'),
    },
    (s) => {
      s.file = null;
      s.ram = 1300;
      s.t = t0;
      s.hl = 4;
    },
  );

  r.step(
    {
      title: 'BEGIN: một transaction cho cả file',
      note: (
        <>
          <p>
            Ý định tốt: “hoặc nạp hết, hoặc không gì cả”. Nhưng transaction này sẽ mở suốt thời gian nạp. Trong lúc đó Postgres không thể dọn
            các dòng chết <i>ở mọi bảng</i> mới hơn mốc bắt đầu của nó (xmin horizon bị giữ lại), và một connection của pool bị chiếm.
          </p>
          <p>
            Code còn dùng <code>context.Background()</code>: nếu client bỏ đi, handler vẫn chạy tiếp. Node/Spring/ASP.NET mặc định cũng
            không tự huỷ câu SQL khi client ngắt kết nối.
          </p>
        </>
      ),
      code: 'upload:@begin',
      log: log.os('postgres: BEGIN (pid 48211)'),
    },
    (s) => {
      s.panel = 'tx';
      s.hl = 0;
      s.on = ['api', 'pg'];
      s.lot = 'naive';
    },
  );

  r.step(
    {
      title: 'INSERT từng dòng: 2 ms mỗi round trip',
      note: (
        <>
          <p>
            Mỗi dòng là một câu lệnh: gửi qua mạng (khác AZ ~0,5–1 ms), Postgres parse, lập kế hoạch, ghi heap, cập nhật 4 index, gửi kết
            quả về. Tổng ~<b>2 ms</b>, nên tối đa <b>500 dòng/s</b>. 2.000.000 / 500 = 4.000 s ≈ <b>67 phút</b>.
          </p>
          <p>
            Để ý: DB gần như rảnh (CPU 8%). Thời gian không nằm ở công việc mà nằm ở chờ đợi giữa hai câu lệnh. Đây là vấn đề latency, không
            phải throughput: thêm CPU cho DB không giúp gì.
          </p>
        </>
      ),
      code: 'upload:@loop,@insert',
      log: log.app('INSERT 1 dòng · 2,0 ms · 500 dòng/s · ETA 67 phút'),
    },
    (s) => {
      s.rate = 500;
      s.eta = TOTAL / 500;
      s.pend = 0;
      s.inflight = 0;
      s.on = ['api', 'pg'];
      s.caption = 'Ô vàng nhạt: đã ghi nhưng chưa commit. Chưa ai nhìn thấy những dòng này.';
    },
  );

  if (errPct) {
    r.step(
      {
        title: 'Dòng 51: giá âm → ROLLBACK cả file',
        note: (
          <>
            <p>
              Sau 0,1 giây, dòng 51 có giá <code>-15000</code> vi phạm <code>CHECK (price {'>'}= 0)</code>. Câu lệnh lỗi làm transaction hỏng,
              handler trả 400 và <b>ROLLBACK</b> 49 dòng đã ghi. Người bán nhận một thông báo về đúng <b>một</b> dòng.
            </p>
            <p>Với file có 40.000 dòng lỗi, tất cả những gì hệ thống nói được là “dòng 51 sai”.</p>
          </>
        ),
        code: 'upload:@fail',
        log: [
          log.warn('ERROR: new row for relation "products" violates check constraint "products_price_check"'),
          log.warn('DETAIL: Failing row contains (…, QJ-0114, Quần jean 32, -15000.00)'),
          log.os('postgres: ROLLBACK (pid 48211)'),
        ],
      },
      (s) => {
        s.rolled = 1;
        s.inflight = -1;
        s.rate = 0;
        s.eta = -1;
        s.t = t0 + 0.1;
        s.lot = null;
        s.panel = 'csv';
        s.hl = 2;
        s.verdict = { text: '400 · dòng 51', tone: 'danger' };
      },
    );
    r.step(
      {
        title: 'Sửa một dòng, upload lại, lỗi dòng tiếp theo',
        note: (
          <>
            <p>
              Người bán sửa dòng 51, chờ upload 40 s, nhận “dòng 97: invalid input syntax for type numeric: 1.290.000đ”. Sửa tiếp, lỗi dòng
              1.204: SKU trùng... Mỗi vòng mất ~1 phút, có <b>40.000</b> dòng lỗi: hơn <b>27 ngày</b> nếu làm liên tục.
            </p>
            <p>
              Gốc vấn đề: hệ thống để <i>database</i> phát hiện lỗi dữ liệu, mà database dừng ở lỗi đầu tiên. Phải validate từng dòng trong
              code, gom <b>mọi</b> lỗi kèm số dòng vào một báo cáo, và nạp phần hợp lệ.
            </p>
          </>
        ),
        code: 'upload:@fail',
        log: [log.warn('400: dòng 97: invalid input syntax for type numeric: "1.290.000đ"'), log.warn('400: dòng 1204: duplicate SKU')],
      },
      (s) => {
        s.panel = 'errors';
        s.hl = 1;
        s.errors = 3;
        s.t = t0 + 120;
        s.verdict = { text: '0 dòng nạp được', tone: 'danger' };
      },
    );
    r.step(
      {
        title: 'Tệ hơn: dòng lỗi nằm ở dòng 1.999.000',
        note: (
          <>
            <p>
              Giả sử người bán đã sửa hết, chỉ còn một dòng hỏng ở gần cuối file. Transaction chạy <b>66 phút</b>, ghi 1.998.998 dòng, rồi
              ROLLBACK tất cả. Toàn bộ công việc đó để lại 2 triệu dòng chết cho autovacuum dọn, và WAL đã ghi (đã gửi sang replica) cho những
              dòng không bao giờ tồn tại.
            </p>
            <p>
              All-or-nothing cho 2 triệu dòng nghĩa là xác suất “nothing” tăng theo kích thước file. Đơn vị nguyên tử hợp lý là <b>một lô</b>, không
              phải cả file.
            </p>
          </>
        ),
        code: 'upload:@fail',
        log: [log.warn('dòng 1999000: price không phải số → ERROR sau 66 phút'), log.os('postgres: ROLLBACK · 1.998.998 dead tuples')],
      },
      (s) => {
        s.rolled = 199;
        s.t = t0 + 3999;
        s.panel = 'tx';
        s.hl = 0;
        s.verdict = { text: '66 phút → 0 dòng', tone: 'danger' };
      },
    );
  } else {
    r.step(
      {
        title: '60 s: ingress trả 504, handler vẫn chạy',
        note: (
          <>
            <p>
              Giây thứ 60, ingress cắt kết nối và trả <b>504 Gateway Timeout</b>. Lúc này mới nạp được (60 − 43) × 500 ≈ 8.500 dòng. Vì
              handler không gắn context của request, vòng lặp vẫn chạy và transaction vẫn mở. Người bán thì thấy chữ “lỗi”.
            </p>
            <p>Nâng timeout lên 2 giờ không chữa được: trình duyệt, proxy công ty, mạng di động đều có timeout riêng.</p>
          </>
        ),
        code: 'upload:@loop,@insert',
        log: [log.net('ingress: upstream timed out (60s) → 504'), log.app('handler vẫn INSERT: 8.500 / 2.000.000')],
      },
      (s) => {
        s.t = 60;
        s.pend = 0;
        s.verdict = { text: '504 cho người bán', tone: 'danger' };
      },
    );
    r.step(
      {
        title: 'Người bán bấm tải lên lại',
        note: (
          <>
            <p>
              Phút thứ 3, người bán tải lên lại cùng file. Lần chạy #2 (pid 48390) bắt đầu song song, giữ thêm 1,3 GB RAM và một connection
              nữa. Hai transaction cùng ghi vào <code>products</code>; mỗi lần chạy giờ chỉ còn ~470 dòng/s.
            </p>
            <p>
              Bảng chỉ có khoá chính <code>id bigserial</code>, chưa có ràng buộc <code>UNIQUE (seller_id, sku)</code>: không gì ngăn lần chạy
              #2 ghi lại đúng những sản phẩm của lần #1.
            </p>
          </>
        ),
        code: 'upload:@begin,@insert',
        log: [log.net('POST /imports/naive (lần 2)'), log.os('postgres: BEGIN (pid 48390)')],
      },
      (s) => {
        s.t = 180;
        s.rate = 470;
        s.eta = (TOTAL - 8_500) / 470;
        s.panel = 'tx';
        s.hl = 1;
        s.ram = 2600;
        s.verdict = null;
      },
    );
    const rowsAt = (t: number) => Math.min(TOTAL, Math.round(8_500 + (t - 60) * 470));
    r.step(
      {
        title: 'Phút 20: hai transaction dài trong pg_stat_activity',
        note: (
          <>
            <p>
              DBA thấy hai transaction tuổi 20 và 17 phút. Hệ quả lan ra cả DB: autovacuum chạy nhưng không xoá được dòng chết của bảng{' '}
              <code>orders</code> (cập nhật liên tục), bảng phình dần, query bắt đầu chậm. Không ai thấy sản phẩm mới nào vì chưa commit.
            </p>
            <p>
              Replica thì ổn: 470 dòng/s là quá ít để làm nó trễ. Vấn đề của bản này không phải tải, mà là <b>thời gian giữ tài nguyên</b>.
            </p>
          </>
        ),
        code: 'import.sql:42-43',
        log: [log.warn('pg_stat_activity: pid 48211 xact_age 00:20:00 active'), log.warn('autovacuum: orders: 312.000 dead tuples not yet removable')],
      },
      (s) => {
        s.t = 1200;
        s.pend = Math.floor(rowsAt(1200) / LOT);
        s.inflight = s.pend;
        s.eta = (TOTAL - rowsAt(1200)) / 470;
        s.lag = 0.1;
        s.hl = 2;
      },
    );
    if (crash) {
      const a = rowsAt(2400);
      const b = Math.round((2400 - 223) * 470);
      r.step(
        {
          title: 'Phút 40: rolling deploy, cả hai pod khởi động lại',
          note: (
            <>
              <p>
                Đến lịch deploy, Kubernetes thay lần lượt các pod API. Kết nối DB đứt, Postgres tự <b>ROLLBACK</b> cả hai transaction:{' '}
                {fmt(a)} + {fmt(b)} dòng biến thành dòng chết, chiếm chỗ trên đĩa đến khi autovacuum dọn.
              </p>
              <p>
                Không có checkpoint, không có trạng thái job: 40 phút công việc mất sạch, và người bán chỉ còn cái 504 từ 40 phút trước. Hỏi
                “import của tôi tới đâu rồi?” thì không ai trả lời được.
              </p>
            </>
          ),
          code: 'upload:@begin',
          log: [log.os('kubelet: Killing container api (rolling update)'), log.warn('postgres: unexpected EOF on client connection with an open transaction')],
        },
        (s) => {
          s.t = 2400;
          s.rolled = Math.floor(a / LOT);
          s.pend = 0;
          s.inflight = -1;
          s.rate = 0;
          s.eta = -1;
          s.lot = null;
          s.dead = ['api'];
          s.ram = 0;
          s.verdict = { text: '0 dòng · 40 phút mất', tone: 'danger' };
        },
      );
    } else {
      r.step(
        {
          title: 'Phút 71: lần #1 COMMIT',
          note: (
            <>
              <p>
                Lần chạy #1 xong sau 71 phút. COMMIT làm 2 triệu dòng hiện ra <b>cùng một lúc</b>: cache, search index, trang người bán
                nhận một cú dội 2 triệu thay đổi. Trong 71 phút trước đó, người bán không biết gì về tiến độ.
              </p>
            </>
          ),
          code: 'upload:@commitall',
          log: log.os('postgres: COMMIT (pid 48211) · 2.000.000 rows'),
        },
        (s) => {
          s.t = 4270;
          s.pend = 0;
          s.lots = 200;
          s.loaded = TOTAL;
          s.inflight = -1;
          s.eta = 220;
          s.panel = 'tx';
          s.hl = 1;
        },
      );
      r.step(
        {
          title: 'Phút 75: lần #2 COMMIT, 2 triệu dòng trùng',
          note: (
            <>
              <p>
                Lần #2 cũng xong. Giờ mỗi sản phẩm có hai dòng: trang sản phẩm hiện hai lần, tồn kho cộng đôi, đơn hàng trỏ lung tung. Muốn
                thêm <code>UNIQUE (seller_id, sku)</code> để chặn lần sau thì phải dọn 2 triệu dòng trùng trước, nếu không tạo index sẽ lỗi.
              </p>
              <p>
                Bài học: “chạy lại” là chuyện chắc chắn xảy ra (timeout, retry, người dùng bấm lại). Import phải <b>idempotent</b>: khoá tự
                nhiên + <code>ON CONFLICT</code>, không phải hy vọng người dùng chỉ bấm một lần.
              </p>
            </>
          ),
          code: 'upload:@commitall',
          log: [log.os('postgres: COMMIT (pid 48390) · 2.000.000 rows'), log.warn('SELECT sku, count(*) … HAVING count(*) > 1 → 2.000.000')],
        },
        (s) => {
          s.t = 4490;
          s.dups = TOTAL;
          s.rate = 0;
          s.eta = -1;
          s.ram = 180;
          s.lot = null;
          s.verdict = { text: '2 triệu dòng trùng', tone: 'danger' };
        },
      );
    }
  }

  r.step(
    {
      title: 'Chẩn đoán: năm lỗi thiết kế',
      note: (
        <>
          <ol>
            <li>Làm việc dài trong request: bị timeout cắt, người dùng retry.</li>
            <li>Bộ nhớ tỉ lệ với kích thước file: 300 MB → 1,3 GB, nhiều người cùng import là OOM.</li>
            <li>Một transaction cho 2 triệu dòng: giữ connection và xmin cả giờ; hỏng ở đâu cũng mất hết.</li>
            <li>Mỗi dòng một round trip: 500 dòng/s dù DB rảnh.</li>
            <li>Không có khoá tự nhiên, không checkpoint, không trạng thái: chạy lại sinh trùng hoặc làm lại từ đầu.</li>
          </ol>
          <p>Mỗi lỗi có một cách sửa riêng, ghép lại thành kiến trúc “job import” ở các bước sau.</p>
        </>
      ),
      code: 'upload:@readall,@begin,@insert',
      log: log.app('postmortem: import trong request → chuyển sang job nền'),
    },
    (s) => {
      s.panel = 'rules';
      s.hl = -1;
      s.lot = null;
      s.phase = { text: 'Chẩn đoán', tone: 'kernel' };
      s.dead = [];
      s.caption = 'Ô đỏ: lô bị rollback. Ô xanh: đã commit.';
    },
  );

  r.step(
    {
      title: 'Chứng minh: thời gian không nằm trong DB',
      note: (
        <>
          <p>
            Chạy lại file sạch trên môi trường staging rồi đọc <code>pg_stat_statements</code> cho câu INSERT: <b>2.000.000 lần gọi, trung bình 0,09 ms</b> thực thi trong DB, tổng ~3 phút. Đồng
            hồ treo tường là 67 phút. Hơn <b>95%</b> thời gian nằm ngoài DB: mạng, driver, chờ lượt gửi câu tiếp theo.
          </p>
          <p>
            Đây là cách chứng minh thay vì đoán: so <code>total_exec_time</code> với thời gian thực. Chênh lệch lớn thì tối ưu query hay nâng cấu
            hình DB đều vô ích; phải giảm số round trip.
          </p>
        </>
      ),
      code: 'import.sql:17',
      log: log.os('pg_stat_statements: calls=2000000 mean_exec_time=0.09ms total=180s'),
    },
    (s) => {
      s.panel = 'measure';
      s.hl = 0;
    },
  );

  const patches: [string, ReactNode, string][] = [
    [
      'Vá 1: tăng timeout lên 2 giờ',
      <>
        Người bán không còn thấy 504 ngay, nhưng trình duyệt, proxy công ty, wifi điện thoại vẫn có thể cắt giữa chừng; một dòng lỗi vẫn mất
        hết; RAM vẫn 1,3 GB mỗi lần; deploy vẫn giết request đang chạy. Chỉ dời điểm hỏng đi chỗ khác.
      </>,
      'ingress: proxy-read-timeout 7200 → vẫn rollback khi deploy',
    ],
    [
      'Vá 2: thêm UNIQUE + ON CONFLICT',
      <>
        Chặn được dòng trùng khi chạy lại: đúng và cần. Nhưng vẫn 500 dòng/s, vẫn một transaction 67 phút, vẫn all-or-nothing. Ràng buộc là
        điều kiện cần cho idempotent, chưa phải lời giải.
      </>,
      'ON CONFLICT (seller_id, sku) DO UPDATE · vẫn 500 dòng/s',
    ],
    [
      'Vá 3: chạy trong thread nền, trả 202 ngay',
      <>
        <code>go importAsync(...)</code>, <code>setImmediate</code>, <code>@Async</code>, <code>Task.Run</code>, <code>tokio::spawn</code>: người bán
        nhận 202, nhưng việc vẫn sống trong bộ nhớ của pod API. Pod restart là việc biến mất không dấu vết, không ai biết tới đâu, không ai
        chạy lại. Job nền thật cần <b>trạng thái bền</b> (bảng job/queue) và worker riêng.
      </>,
      'pod api-7f9c terminated · 1 import "đang chạy" biến mất',
    ],
    [
      'Vá 4: commit mỗi 10.000 dòng ngay trong request',
      <>
        Transaction ngắn lại, lỗi ở dòng 1.999.000 không còn xoá sạch mọi thứ. Nhưng tiến độ chỉ nằm trong biến cục bộ: chết giữa chừng thì
        không biết đã tới đâu, chạy lại phải từ đầu (may có ON CONFLICT nên không trùng), và vẫn kẹt timeout, RAM. Thiếu đúng một thứ:{' '}
        <b>checkpoint được commit cùng với lô</b>.
      </>,
      'commit mỗi 10.000 dòng · chết ở 1,2 tr → không biết chạy tiếp từ đâu',
    ],
  ];
  patches.forEach(([title, body, lg], i) =>
    r.step(
      {
        title,
        note: <p>{body}</p>,
        code: i === 1 ? 'import.sql:2,20' : 'upload:@begin,@commitall',
        log: log.warn(lg),
      },
      (s) => {
        s.panel = 'patch';
        s.hl = i;
      },
    ),
  );

  r.step(
    {
      title: 'Thiết kế lại: file lên S3, API trả 202',
      note: (
        <>
          <p>
            Bản đúng tách làm ba phần: (1) trình duyệt xin <b>presigned URL</b> và PUT file thẳng lên S3, API không chạm byte nào; (2) API tạo
            bản ghi <code>import_jobs</code> và trả <b>202 Accepted</b> + job id trong ~15 ms; (3) worker nền đọc file dạng stream và nạp theo
            lô.
          </p>
          <p>
            Đổi Input <b>Cách nạp</b> sang “COPY vào staging + upsert” để chạy từng bước bản này.
          </p>
        </>
      ),
      code: 'upload:@presign,@createjob,@accepted',
      log: log.ok('PUT s3://imports/… (presigned) → POST /imports → 202 {job_id}'),
    },
    (s) => {
      s.panel = 'job';
      s.hl = -1;
      s.dead = [];
      s.on = ['seller', 's3', 'api', 'jobs', 'worker'];
      s.caption = 'Ở bản đúng, API chỉ tạo job; worker mới là nơi làm việc nặng.';
    },
  );
}

function buildJob(r: Rec, method: Method, errPct: number, e: number, crash: boolean) {
  const rate = RATE[method];
  const L = errPct ? 196 : 200;
  const lotT = LOT / rate;
  const lineAt = (k: number) => Math.min(TOTAL + 1, Math.round((k * LOT) / (1 - e)) + 1);
  const errAt = (k: number) => (k >= L ? Math.round(TOTAL * e) : Math.round((k * LOT * e) / (1 - e)));
  const T_CLAIM = 46;
  const CRASH_AT = 120;
  const tAt = (k: number) => T_CLAIM + 1 + k * lotT + (crash && k > CRASH_AT ? 64 : 0);
  const lag = method === 'copy' ? 0.9 : 0.4;
  const go = (s: S, k: number) => {
    s.lots = k;
    s.loaded = k * LOT;
    s.ckpt = lineAt(k);
    s.errors = errAt(k);
    s.t = tAt(k);
    s.inflight = k < L ? k : -1;
    s.eta = Math.max(0, (L - k) * lotT);
  };
  const isCopy = method === 'copy';

  r.step(
    {
      title: 'Xin presigned URL',
      note: (
        <>
          <p>
            Trình duyệt gọi <code>POST /imports/upload-url</code>. API ký một URL cho phép <b>PUT đúng một object</b> (
            <code>imports/1842/9f3c….csv</code>) trong 15 phút. Không có quyền nào khác: không đọc, không ghi đè object khác.
          </p>
          <p>
            API không nhận file nên không có giới hạn body, không giữ thread 40 giây, không tốn RAM. Cách cấp quyền này đã gặp ở bài{' '}
            <a href="#/lesson/file-upload">Upload file</a>.
          </p>
        </>
      ),
      code: 'upload:@presign',
      log: log.app('POST /imports/upload-url → 200 {key, url} · 4 ms'),
    },
    (s) => {
      s.phase = { text: 'Job nền', tone: 'ok' };
      s.on = ['seller', 'api'];
      s.panel = 'brief';
      s.hl = 5;
      s.caption = 'API chỉ ký URL, file không đi qua API.';
    },
  );

  r.step(
    {
      title: 'PUT 300 MB thẳng lên S3',
      note: (
        <>
          <p>
            Trình duyệt tải file lên S3 (multipart upload, mỗi phần 8–16 MB, phần nào hỏng thì gửi lại phần đó). Vẫn mất ~45 giây vì đường
            truyền của người bán, nhưng không request nào của mình phải chờ, nên không có timeout 60 s nào để chạm.
          </p>
          <p>Thanh tiến độ upload hiện ngay trên trình duyệt nhờ sự kiện progress của XHR/fetch.</p>
        </>
      ),
      log: log.net('PUT s3://imports/1842/9f3c….csv · 300 MB · 45 s · ETag "c0ffee…"'),
    },
    (s) => {
      s.file = 'put';
      s.on = ['seller', 's3'];
      s.t = 45;
    },
  );

  r.step(
    {
      title: 'POST /imports → 202 Accepted + job id',
      note: (
        <>
          <p>
            Upload xong, trình duyệt gọi <code>POST /imports {'{'}key{'}'}</code>. API chỉ ghi một dòng <code>import_jobs</code> trạng thái{' '}
            <code>queued</code> và trả <b>202 Accepted</b> kèm <code>status_url</code> trong 15 ms.
          </p>
          <p>
            <code>UNIQUE (seller_id, object_key)</code> + <code>ON CONFLICT … RETURNING id</code> làm lời gọi này idempotent: client retry
            vì mạng chập chờn thì nhận lại đúng job cũ, không sinh job thứ hai (cùng ý với <a href="#/lesson/idempotency-key">Idempotency key</a>).
          </p>
        </>
      ),
      code: 'upload:@createjob,@accepted',
      log: [log.app('INSERT import_jobs … RETURNING id → 42'), log.ok('202 Accepted · {"job_id":42,"status_url":"/imports/42"} · 15 ms')],
    },
    (s) => {
      s.file = null;
      s.on = ['seller', 'api', 'jobs'];
      s.job = '#42 queued';
      s.panel = 'job';
      s.hl = 1;
    },
  );

  r.step(
    {
      title: 'Worker nhận job bằng SKIP LOCKED',
      note: (
        <>
          <p>
            Một worker import lấy job bằng <code>FOR UPDATE SKIP LOCKED</code> và đặt <b>lease 60 s</b> (<code>locked_until</code>), gia hạn
            sau mỗi lô. Worker chết thì lease hết hạn và worker khác nhận tiếp (cơ chế ở bài <a href="#/lesson/job-queue-db">Hàng đợi job bằng
            Postgres</a>).
          </p>
          <p>
            Cả cụm chỉ chạy <b>2 worker import</b>: mười người bán cùng import thì tám người xếp hàng, thay vì mười job cùng dồn vào
            primary. Giới hạn đồng thời là cách rẻ nhất để một tính năng nền không bóp nghẹt traffic chính.
          </p>
        </>
      ),
      code: 'import.sql:35-39',
      log: log.os('worker-import-0: claimed job 42 · locked_until +60s'),
    },
    (s) => {
      s.t = T_CLAIM;
      s.on = ['jobs', 'worker'];
      s.lot = 'claim';
      s.job = '#42 running';
      s.hl = 2;
    },
  );

  r.step(
    {
      title: 'Đọc file dạng stream: RAM không phụ thuộc kích thước file',
      note: (
        <>
          <p>
            Worker mở <code>GetObject</code> và đọc qua bộ đệm 1 MB, parse CSV từng bản ghi. Bộ nhớ chỉ gồm bộ đệm + một lô 10.000 dòng (~5
            MB) + tập hash SKU đã gặp (8 byte × 2 triệu = 16 MB). File 300 MB hay 30 GB thì worker vẫn dùng <b>~40 MB</b>.
          </p>
          <p>
            Đọc bằng thư viện CSV thật (không <code>split(',')</code>): tên sản phẩm có dấu phẩy, dấu ngoặc kép, xuống dòng trong ô là
            chuyện thường. Một “dòng” ở đây là một <i>bản ghi</i> CSV.
          </p>
        </>
      ),
      code: 'importer:@stream',
      log: log.app('GET s3://imports/1842/9f3c….csv · stream · buffer 1 MiB'),
    },
    (s) => {
      s.lot = 'stream';
      s.on = ['s3', 'worker'];
      s.ram = 40;
    },
  );

  r.step(
    {
      title: 'Validate từng dòng, ghi lỗi kèm số dòng',
      note: errPct ? (
        <>
          <p>
            Mỗi bản ghi qua cùng một hàm kiểm tra: đủ cột, SKU không rỗng, giá parse được và {'>'}= 0, SKU chưa gặp trong file. Dòng sai không
            làm dừng job: nó được ghi vào <code>import_errors (job_id, line_no, reason)</code> rồi đi tiếp.
          </p>
          <p>
            Dòng 1.204 trùng SKU với dòng 3: quy ước ở đây là <b>dòng đầu thắng</b>, dòng sau báo lỗi. Quy ước nào cũng được, miễn là ghi rõ
            trong tài liệu và báo cáo cho người bán.
          </p>
        </>
      ) : (
        <>
          <p>
            Mỗi bản ghi qua cùng một hàm kiểm tra: đủ cột, SKU không rỗng, giá parse được và {'>'}= 0, SKU chưa gặp trong file. File lần này
            sạch nên mọi dòng đều qua.
          </p>
          <p>
            Lỗi nào validate được trong code thì validate trong code: database chỉ báo lỗi đầu tiên rồi huỷ cả câu lệnh (hoặc cả lô COPY).
          </p>
        </>
      ),
      code: 'importer:@validate,@report',
      log: errPct
        ? [log.warn('dòng 51: price < 0 (-15000)'), log.warn('dòng 97: price không phải số ("1.290.000đ")'), log.warn('dòng 1204: SKU TS-0002 trùng dòng 3')]
        : log.ok('dòng 2–200: hợp lệ'),
    },
    (s) => {
      s.panel = 'csv';
      s.hl = errPct ? 4 : 1;
      s.lot = null;
      s.on = ['worker'];
    },
  );

  r.step(
    {
      title: `Gom lô ${fmt(LOT)} dòng`,
      note: (
        <>
          <p>
            Dòng hợp lệ dồn vào bộ đệm, đủ 10.000 thì nạp một lô. Kích thước lô là đánh đổi: lô 100 dòng thì chi phí mỗi transaction (round
            trip, fsync WAL lúc COMMIT) chiếm phần lớn; lô 1 triệu dòng thì transaction lại dài, khoá lâu, làm lại tốn. 5.000–10.000 dòng mỗi
            lô cho transaction dưới 0,5 s.
          </p>
        </>
      ),
      code: 'importer:@batch',
      log: log.app(`batch 1: dòng 2–${fmt(lineAt(1))} · ${fmt(LOT)} hợp lệ${errPct ? ` · ${errAt(1)} lỗi` : ''}`),
    },
    (s) => {
      s.panel = 'sql';
      s.hl = -1;
      s.inflight = 0;
      s.errors = errAt(1);
    },
  );

  r.step(
    {
      title: isCopy ? 'Lô 1: BEGIN + COPY vào staging' : 'Lô 1: BEGIN + INSERT 1.000 dòng mỗi câu',
      note: isCopy ? (
        <>
          <p>
            <code>COPY … FROM STDIN</code> gửi 10.000 dòng thành một luồng liên tục: không có round trip mỗi dòng, không parse/plan mỗi dòng.
            Bảng đích là <code>import_staging</code>: <b>UNLOGGED</b> (không ghi WAL, không gửi sang replica) và không có index. 10.000 dòng mất
            ~<b>60 ms</b>.
          </p>
          <p>
            Driver nào cũng có API COPY: pgx <code>CopyFrom</code>, <code>pg-copy-streams</code>, PgJDBC <code>CopyManager</code>, Npgsql{' '}
            <code>BeginBinaryImport</code>, sqlx <code>copy_in_raw</code>.
          </p>
        </>
      ) : (
        <>
          <p>
            Mỗi câu <code>INSERT … VALUES (…), (…), …</code> mang 1.000 dòng (4.000 tham số; giới hạn của giao thức là 65.535 tham số mỗi câu).
            10 câu cho một lô, ~<b>50 ms</b> mỗi câu: round trip giảm 1.000 lần so với bản ngây thơ.
          </p>
          <p>
            Ghi thẳng vào <code>products</code> nên mỗi dòng vẫn phải cập nhật 4 index và ghi WAL ngay. Nếu một câu có hai dòng cùng SKU,{' '}
            <code>ON CONFLICT DO UPDATE</code> báo lỗi “cannot affect row a second time”: validate trùng SKU trước khi gom lô là bắt buộc.
          </p>
        </>
      ),
      code: isCopy ? 'importer:@throttle,@tx,@copy' : 'import.sql:18-20',
      log: isCopy
        ? log.os('COPY import_staging FROM STDIN · 10000 rows · 61 ms')
        : log.os('INSERT INTO products … VALUES ×1000 ON CONFLICT … · 48 ms (×10)'),
    },
    (s) => {
      s.lot = 'write';
      s.on = ['worker', 'pg'];
      s.hl = 0;
    },
  );

  r.step(
    {
      title: isCopy ? 'Upsert staging → products' : 'ON CONFLICT: chạy lại thì cập nhật, không thêm',
      note: isCopy ? (
        <>
          <p>
            Một câu <code>INSERT … SELECT … ON CONFLICT (seller_id, sku) DO UPDATE</code> chuyển cả lô vào bảng chính, ~<b>160 ms</b>. Index
            được cập nhật theo lô trong một câu lệnh. Mệnh đề <code>WHERE … IS DISTINCT FROM</code> bỏ qua dòng không đổi: tuần sau người bán
            import lại file gần giống, 95% dòng không đổi sẽ không sinh WAL, không sinh dòng chết.
          </p>
          <p>Xong thì xoá phần staging của job này. Mọi thứ vẫn nằm trong transaction của lô.</p>
        </>
      ) : (
        <>
          <p>
            Ràng buộc <code>UNIQUE (seller_id, sku)</code> là thứ biến “chạy lại” thành an toàn: dòng đã có thì cập nhật tên/giá, không thêm
            dòng mới. Bất kể worker chạy lô này một lần hay ba lần, kết quả như nhau.
          </p>
        </>
      ),
      code: isCopy ? 'import.sql:25-32' : 'import.sql:2,20',
      log: isCopy ? log.os('INSERT 0 10000 (upsert từ staging) · 158 ms') : log.os('INSERT 0 1000 · ON CONFLICT DO UPDATE'),
    },
    (s) => {
      s.hl = 1;
    },
  );

  r.step(
    {
      title: 'Lỗi + checkpoint + COMMIT trong cùng một transaction',
      note: (
        <>
          <p>
            Cuối lô, cùng transaction: ghi các dòng lỗi của lô vào <code>import_errors</code> và cập nhật <code>checkpoint_line = {fmt(lineAt(1))}</code>,{' '}
            <code>processed += 10.000</code>. Rồi COMMIT.
          </p>
          <p>
            Vì cùng transaction nên chỉ có hai khả năng: <b>cả</b> dữ liệu, lỗi và checkpoint của lô đều đã lưu, hoặc <b>không gì</b> cả. Không
            bao giờ có trạng thái “dữ liệu đã vào nhưng checkpoint chưa ghi” làm lần chạy sau nạp lại, hay ngược lại làm mất lô.
          </p>
        </>
      ),
      code: 'importer:@report,@checkpoint,@commit',
      log: log.ok(`COMMIT lô 1 · checkpoint_line=${fmt(lineAt(1))} · tx ${isCopy ? '0,23' : '0,50'} s`),
    },
    (s) => {
      go(s, 1);
      s.rate = rate;
      s.hl = 2;
      s.panel = 'job';
      s.on = ['worker', 'pg', 'jobs'];
      s.caption = 'Ô xanh: lô đã commit. Người bán đã thấy 10.000 sản phẩm đầu tiên.';
    },
  );

  const mid = 60;
  r.step(
    {
      title: `Lô 2–${mid}: nhịp đều, khoá ngắn`,
      note: (
        <>
          <p>
            Worker lặp lại cho từng lô: ~{fmt(rate)} dòng/s. Mỗi transaction chỉ dài {isCopy ? '0,23' : '0,5'} s, nên dòng nào bị khoá thì cũng
            chỉ khoá chừng ấy; request đọc trang sản phẩm không bị chặn (đọc trong Postgres không chờ khoá ghi nhờ MVCC). p99 trang sản phẩm
            vẫn 35 ms.
          </p>
          <p>
            Trước mỗi lô, worker xem <code>replay_lag</code> của replica: quá 2 s thì tạm dừng. Hiện replica trễ đỉnh <b>{dec(lag)} s</b>: người
            dùng đọc từ replica vẫn thấy dữ liệu gần như tức thời (bài <a href="#/lesson/replication">Replication</a>).
          </p>
        </>
      ),
      code: 'importer:@throttle,@batch',
      log: [log.app(`lô ${mid}: ${fmt(rate)} dòng/s · tx ${isCopy ? '0,23' : '0,50'} s`), log.os(`pg_stat_replication: replay_lag ${dec(lag)} s`)],
    },
    (s) => {
      go(s, mid);
      s.lag = lag;
      s.panel = 'sql';
      s.hl = 3;
      s.on = ['worker', 'pg', 'replica'];
      s.lot = 'repl';
      s.caption = 'Mỗi lô là một transaction ngắn: dữ liệu xuất hiện dần, không dội một cục.';
    },
  );

  r.step(
    {
      title: 'Báo tiến độ cho người bán',
      note: (
        <>
          <p>
            Trang import gọi <code>GET /imports/42</code> mỗi 2 giây hoặc nghe SSE <code>/imports/42/events</code> (bài{' '}
            <a href="#/lesson/sse-long-polling">SSE & long polling</a>). API chỉ đọc <code>processed</code>, <code>error_rows</code> của{' '}
            <code>import_jobs</code>: con số luôn khớp với dữ liệu đã commit, vì cùng transaction.
          </p>
          <p>Người bán thấy “30% · còn ~{dur((L - mid) * lotT)} · {fmt(errAt(mid))} dòng lỗi”, đóng tab cũng được, quay lại vẫn thấy.</p>
        </>
      ),
      code: 'import.sql:46',
      log: log.app(`GET /imports/42 → {"status":"running","processed":${mid * LOT},"error_rows":${errAt(mid)}}`),
    },
    (s) => {
      s.panel = 'progress';
      s.hl = -1;
      s.on = ['seller', 'api', 'jobs'];
      s.lot = null;
    },
  );

  if (crash) {
    r.step(
      {
        title: `Lô ${CRASH_AT + 1}: worker chết giữa chừng`,
        note: (
          <>
            <p>
              Node chạy worker bị thu hồi (spot instance) khi lô {CRASH_AT + 1} đang COPY. Kết nối đứt, Postgres <b>ROLLBACK</b> transaction
              dở dang của lô này. Lô 1–{CRASH_AT} đã commit và nằm yên: {fmt(CRASH_AT * LOT)} dòng không mất.
            </p>
            <p>
              Trong DB, <code>checkpoint_line = {fmt(lineAt(CRASH_AT))}</code> khớp chính xác với dữ liệu đã nạp, vì hai thứ được commit cùng
              nhau.
            </p>
          </>
        ),
        code: 'importer:@tx,@commit',
        log: [log.os('node ip-10-0-3-17: spot interruption → worker-import-0 killed'), log.warn('postgres: unexpected EOF on client connection with an open transaction')],
      },
      (s) => {
        go(s, CRASH_AT);
        s.inflight = CRASH_AT;
        s.rate = 0;
        s.eta = -1;
        s.dead = ['worker'];
        s.panel = 'job';
        s.hl = 3;
        s.on = ['pg', 'jobs'];
        s.caption = 'Lô đang chạy bị rollback; các lô đã commit vẫn còn nguyên.';
      },
    );
    r.step(
      {
        title: 'Lease hết hạn, worker khác nhận job',
        note: (
          <>
            <p>
              60 s sau, <code>locked_until</code> đã qua. Worker còn lại nhận job 42 bằng đúng câu <code>SKIP LOCKED</code> ở trên và đọc{' '}
              <code>checkpoint_line</code>.
            </p>
            <p>
              Nó đọc lại file từ đầu nhưng <b>bỏ qua</b> {fmt(lineAt(CRASH_AT) - 1)} bản ghi đầu: chỉ parse, không validate, không ghi DB, ~4 giây.
              Trong lúc bỏ qua, nó dựng lại tập SKU đã gặp để vẫn phát hiện được SKU trùng với phần đầu file.
            </p>
          </>
        ),
        code: 'importer:@resume',
        log: [log.os('worker-import-1: claimed job 42 (lease expired)'), log.app(`resume: skip tới dòng ${fmt(lineAt(CRASH_AT))} · 4,1 s`)],
      },
      (s) => {
        s.t = tAt(CRASH_AT) + 64;
        s.dead = [];
        s.on = ['jobs', 'worker', 's3'];
        s.lot = 'stream';
        s.inflight = -1;
        s.redo = CRASH_AT;
      },
    );
    r.step(
      {
        title: `Làm lại lô ${CRASH_AT + 1}: không trùng một dòng nào`,
        note: (
          <>
            <p>
              Lô {CRASH_AT + 1} chạy lại từ đầu. Lần trước nó đã rollback nên thực ra chưa có gì; nhưng kể cả một biến thể tệ hơn (ví dụ code cũ
              commit dữ liệu rồi mới ghi checkpoint) thì <code>ON CONFLICT (seller_id, sku)</code> vẫn biến lần ghi thứ hai thành cập nhật.
              Dòng trùng: <b>0</b>.
            </p>
            <p>Tổng thiệt hại của sự cố: ~64 giây và 1 lô làm lại, thay vì 40 phút và toàn bộ công việc.</p>
          </>
        ),
        code: 'importer:@copy,@upsert,@checkpoint,@commit',
        log: log.ok(`COMMIT lô ${CRASH_AT + 1} (làm lại) · dups=0`),
      },
      (s) => {
        go(s, CRASH_AT + 1);
        s.rate = rate;
        s.on = ['worker', 'pg'];
        s.lot = 'write';
        s.panel = 'job';
        s.hl = 3;
      },
    );
  } else {
    r.step(
      {
        title: `Lô ${mid + 1}–${CRASH_AT}: tiếp tục`,
        note: (
          <>
            <p>
              {fmt(CRASH_AT * LOT)} dòng đã commit. Mỗi lô gia hạn lease thêm 60 s, nên chừng nào worker còn sống thì không ai giành job. Nếu
              worker chết lúc này, lần chạy sau sẽ bắt đầu từ <code>checkpoint_line = {fmt(lineAt(CRASH_AT))}</code> (bật Input “Worker chết giữa
              chừng” để xem).
            </p>
          </>
        ),
        code: 'importer:@checkpoint,@commit',
        log: log.app(`lô ${CRASH_AT}: checkpoint_line=${fmt(lineAt(CRASH_AT))}`),
      },
      (s) => {
        go(s, CRASH_AT);
        s.inflight = CRASH_AT;
        s.panel = 'job';
        s.hl = 3;
        s.on = ['worker', 'pg', 'jobs'];
        s.lot = 'write';
      },
    );
  }

  r.step(
    {
      title: `Lô cuối: ${fmt(L * LOT)} dòng đã nạp`,
      note: (
        <>
          <p>
            Lô {L} commit lúc {dur(tAt(L))} kể từ khi bắt đầu upload (trong đó 45 s là upload). Job chuyển <code>{errPct ? 'done_with_errors' : 'done'}</code>,
            worker tạo <code>errors.csv</code> từ <code>import_errors</code>, đặt lên S3 và gửi link cho người bán.
          </p>
          <p>
            Nạp: <b>{fmt(L * LOT)}</b> dòng · lỗi: <b>{fmt(errAt(L))}</b> · trùng: <b>0</b> · RAM worker tối đa ~40 MB · transaction dài nhất{' '}
            {isCopy ? '0,25' : '0,5'} s.
          </p>
        </>
      ),
      code: 'import.sql:46',
      log: log.ok(`job 42 ${errPct ? 'done_with_errors' : 'done'} · ${fmt(L * LOT)} rows · ${fmt(errAt(L))} errors · ${dur(tAt(L))}`),
    },
    (s) => {
      go(s, L);
      s.inflight = -1;
      s.redo = -1;
      s.rate = rate;
      s.eta = 0;
      s.lag = 0.1;
      s.job = errPct ? '#42 done (lỗi)' : '#42 done';
      s.panel = 'progress';
      s.hl = -1;
      s.lot = null;
      s.on = ['jobs', 'pg'];
      s.verdict = { text: `xong sau ${dur(tAt(L))}`, tone: 'ok' };
      s.caption = 'Toàn bộ file đã nạp theo lô; lỗi nằm trong báo cáo riêng.';
    },
  );

  if (errPct) {
    r.step(
      {
        title: 'Báo cáo lỗi: 40.000 dòng, đủ số dòng và lý do',
        note: (
          <>
            <p>
              Người bán tải <code>errors.csv</code> về: mỗi dòng có số dòng gốc, lý do và giá trị bị từ chối. Họ sửa trong Excel rồi tải lên lại{' '}
              <b>cả file</b>. Nhờ upsert có <code>WHERE … IS DISTINCT FROM</code>, 1.960.000 dòng không đổi được bỏ qua gần như miễn phí, chỉ
              40.000 dòng vừa sửa được thêm vào.
            </p>
            <p>So với bản ngây thơ: một vòng sửa thay vì 40.000 vòng.</p>
          </>
        ),
        code: 'importer:@report',
        log: log.app('GET /imports/42/errors.csv · 40.000 dòng · 1,6 MB'),
      },
      (s) => {
        s.panel = 'errors';
        s.hl = 0;
      },
    );
  }

  r.step(
    {
      title: 'Người bán bấm lại? Không có gì xấu xảy ra',
      note: (
        <>
          <p>
            Gửi lại <code>POST /imports</code> cùng key: <code>ON CONFLICT (seller_id, object_key)</code> trả về job 42 cũ. Tải lên lại cùng nội
            dung thành job mới: mọi dòng đụng <code>(seller_id, sku)</code> đã có, upsert thấy không khác gì, không ghi. Dòng trùng: <b>0</b>.
          </p>
          <p>
            Đây là khác biệt lớn nhất với bản ngây thơ: an toàn khi chạy lại đến từ <b>ràng buộc trong DB</b>, không đến từ việc mong người dùng
            cẩn thận.
          </p>
        </>
      ),
      code: 'import.sql:2,12',
      log: log.ok('POST /imports (lặp) → 202 job 42 · dups=0'),
    },
    (s) => {
      s.panel = 'job';
      s.hl = 1;
      s.on = ['seller', 'api', 'jobs'];
      s.verdict = { text: 'idempotent · 0 trùng', tone: 'ok' };
    },
  );
}

/* ---------------- Hiển thị ---------------- */

const POS: Record<Node, { x: number; y: number; w: number; h: number }> = {
  seller: { x: 20, y: 58, w: 96, h: 56 },
  api: { x: 136, y: 58, w: 112, h: 56 },
  jobs: { x: 268, y: 58, w: 146, h: 56 },
  replica: { x: 434, y: 58, w: 126, h: 56 },
  s3: { x: 20, y: 140, w: 96, h: 66 },
  worker: { x: 136, y: 140, w: 112, h: 66 },
  pg: { x: 268, y: 140, w: 292, h: 66 },
};
const SPOT: Record<Spot, [number, number]> = {
  up: [126, 86],
  put: [68, 127],
  stream: [126, 173],
  write: [258, 173],
  naive: [244, 127],
  repl: [497, 127],
  claim: [258, 127],
};

const red = (t: ReactNode) => <span style={{ color: 'var(--c-danger)', fontWeight: 700 }}>{t}</span>;
const okc = (t: ReactNode) => <span style={{ color: 'var(--c-ok)', fontWeight: 700 }}>{t}</span>;
const cell: CSSProperties = { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };

function Tbl({ title, tone, head, rows, widths, hl = -1, foot }: { title: string; tone: Tone; head: string[]; rows: ReactNode[][]; widths: number[]; hl?: number; foot?: ReactNode }) {
  return (
    <Html x={576} y={48} w={364} h={356}>
      <div className={`minitable tone-${tone}`} style={{ height: '100%' }}>
        <div className="minitable-title">{title}</div>
        <table style={{ tableLayout: 'fixed' }}>
          <colgroup>
            {widths.map((w, i) => (
              <col key={i} style={w ? { width: w } : undefined} />
            ))}
          </colgroup>
          <thead>
            <tr>
              {head.map((h, i) => (
                <th key={i}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i} className={i === hl ? 'is-hl' : undefined}>
                {row.map((c, j) => (
                  <td key={j} style={cell}>
                    {c}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {foot && <div style={{ padding: '6px 10px', fontSize: 13, lineHeight: 1.45 }}>{foot}</div>}
      </div>
    </Html>
  );
}

function SidePanel({ s, method, errPct, crash }: { s: S; method: Method; errPct: number; crash: boolean }) {
  const naive = method === 'row';
  switch (s.panel) {
    case 'brief':
      return (
        <Tbl
          title="Bối cảnh"
          tone="app"
          head={['', '']}
          widths={[120, 0]}
          hl={s.hl}
          rows={[
            ['File', 'products.csv'],
            ['Kích thước', '300 MB · 2.000.000 dòng'],
            ['Bảng đích', 'products · 8 triệu dòng'],
            ['Traffic đọc', '1.500 req/s · p99 35 ms'],
            ['Pod API', 'RAM limit 1,5 GiB'],
            [naive ? 'Ingress' : 'Upload', naive ? 'timeout 60 s' : 'presigned PUT → S3'],
            ['Replica', '1 · đọc trang sản phẩm'],
          ]}
          foot={<span style={{ color: 'var(--muted)' }}>Đang chạy: {METHOD_NAME[method]}</span>}
        />
      );
    case 'csv': {
      const rows: ReactNode[][] = errPct
        ? [
            ['2', 'TS-0001', '149000', okc('✓')],
            ['3', 'TS-0002', '159000', okc('✓')],
            ['51', 'QJ-0114', '-15000', red('giá âm')],
            ['97', 'GI-0201', '1.290.000đ', red('giá không phải số')],
            ['1204', 'TS-0002', '159000', red('SKU trùng dòng 3')],
            ['8831', '', '99000', red('thiếu SKU')],
            ['8832', 'MU-0090', '99000', okc('✓')],
          ]
        : [
            ['2', 'TS-0001', '149000', okc('✓')],
            ['3', 'TS-0002', '159000', okc('✓')],
            ['4', 'QJ-0114', '459000', okc('✓')],
            ['5', 'GI-0201', '1290000', okc('✓')],
            ['6', 'MU-0090', '99000', okc('✓')],
            ['7', 'TX-0412', '219000', okc('✓')],
          ];
      return (
        <Tbl
          title="products.csv (sku, name, price)"
          tone={errPct ? 'kernel' : 'app'}
          head={['dòng', 'sku', 'price', 'kiểm tra']}
          widths={[52, 84, 104, 0]}
          hl={s.hl}
          rows={rows}
          foot={
            errPct ? (
              <>
                40.000 / 2.000.000 dòng lỗi (2%). Quy ước: <b>dòng đầu thắng</b> khi SKU trùng.
              </>
            ) : (
              <>File sạch. Validate vẫn chạy với mọi dòng.</>
            )
          }
        />
      );
    }
    case 'tx':
      return (
        <Tbl
          title="pg_stat_activity (tx > 1 phút)"
          tone={s.t >= 1200 ? 'danger' : 'kernel'}
          head={['pid', 'tuổi tx', 'state', 'query']}
          widths={[54, 70, 62, 0]}
          hl={s.hl}
          rows={[
            ['48211', dur(Math.max(0, s.t - 43)), s.dead.length ? red('đã huỷ') : 'active', 'INSERT INTO products…'],
            ...(s.t >= 180 && !errPct ? [['48390', dur(Math.max(0, s.t - 223)), s.dead.length ? red('đã huỷ') : 'active', 'INSERT INTO products…']] : []),
            ...(s.t >= 1200 ? [['—', '—', 'autovacuum', red('orders: không dọn được')]] : []),
          ]}
          foot={
            <>
              Connection bị giữ: <b>{s.t >= 180 && !errPct && !s.dead.length && s.lots < 200 ? 2 : s.dead.length || s.lots ? 0 : 1}</b> · dòng chưa
              commit: <b>{fmt(s.pend * LOT)}</b>
              <br />
              <span style={{ color: 'var(--muted)' }}>Transaction dài giữ xmin: dòng chết ở mọi bảng chưa dọn được.</span>
            </>
          }
        />
      );
    case 'job':
      return (
        <Tbl
          title={naive ? 'Bản đúng: import_jobs' : 'import_jobs WHERE id = 42'}
          tone="dns"
          head={['cột', 'giá trị']}
          widths={[140, 0]}
          hl={s.hl}
          rows={[
            ['id · seller', '42 · 1842'],
            ['object_key', 'imports/1842/9f3c….csv'],
            ['status', s.job.replace('#42 ', '') || 'queued'],
            ['checkpoint_line', fmt(s.ckpt)],
            ['processed', fmt(s.loaded)],
            ['error_rows', fmt(s.errors)],
            ['locked_until', s.dead.includes('worker') ? red('hết hạn sau 60 s') : s.lots ? 'now() + 60 s' : '—'],
          ]}
          foot={
            crash && !naive ? (
              <>Checkpoint và dữ liệu commit cùng nhau: worker chết thì chạy tiếp từ checkpoint.</>
            ) : (
              <>Một dòng trạng thái cho mỗi job: API, SSE, worker cùng đọc.</>
            )
          }
        />
      );
    case 'sql': {
      const rows: ReactNode[][] =
        method === 'copy'
          ? [
              ['COPY → staging', '10.000', '61 ms'],
              ['upsert → products', '10.000', '158 ms'],
              ['lỗi + checkpoint + COMMIT', '1', '9 ms'],
              ['tổng một lô', '', '~230 ms'],
            ]
          : [
              ['INSERT ×1000 (×10 câu)', '10.000', '480 ms'],
              ['ON CONFLICT DO UPDATE', '(trong câu)', '—'],
              ['lỗi + checkpoint + COMMIT', '1', '9 ms'],
              ['tổng một lô', '', '~500 ms'],
            ];
      return (
        <Tbl
          title={`Một lô 10.000 dòng · ${METHOD_NAME[method]}`}
          tone="kernel"
          head={['bước', 'dòng', 'thời gian']}
          widths={[0, 84, 74]}
          hl={s.hl}
          rows={rows}
          foot={
            <>
              Thông lượng: <b>{fmt(RATE[method])}</b> dòng/s · replica lag đỉnh <b>{dec(method === 'copy' ? 0.9 : 0.4)} s</b> (ngưỡng tạm dừng 2 s)
              <br />
              <span style={{ color: 'var(--muted)' }}>Khoá trên mỗi dòng chỉ giữ trong một lô.</span>
            </>
          }
        />
      );
    }
    case 'progress': {
      const pct = Math.round((s.loaded / (errPct ? 1_960_000 : TOTAL)) * 100);
      const done = s.eta === 0;
      return (
        <Html x={576} y={48} w={364} h={356}>
          <div className="minitable tone-net" style={{ height: '100%' }}>
            <div className="minitable-title">GET /imports/42 · SSE</div>
            <div style={{ padding: '8px 12px', fontSize: 13 }}>
              <div style={{ height: 16, borderRadius: 8, background: 'var(--panel-2)', border: '1px solid var(--line-2)', overflow: 'hidden' }}>
                <div style={{ width: `${pct}%`, height: '100%', background: done ? 'var(--c-ok)' : 'var(--c-net)' }} />
              </div>
              <div style={{ marginTop: 6, fontSize: 15 }}>
                <b>{pct}%</b> · {done ? 'xong' : `còn ~${dur(s.eta)}`} · {fmt(s.errors)} dòng lỗi
              </div>
              <pre style={{ fontFamily: 'var(--mono)', fontSize: 11.5, margin: '10px 0 0', lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>
                {`{
  "job_id": 42,
  "status": "${done ? (errPct ? 'done_with_errors' : 'done') : 'running'}",
  "processed": ${s.loaded},
  "error_rows": ${s.errors},
  "errors_url": ${done && errPct ? '"/imports/42/errors.csv"' : 'null'}
}

event: progress
data: {"pct":${pct},"eta_s":${Math.round(s.eta)}}`}
              </pre>
            </div>
          </div>
        </Html>
      );
    }
    case 'errors':
      return (
        <Tbl
          title={naive ? 'Lỗi người bán nhận được (từng lần)' : 'errors.csv (từ import_errors)'}
          tone="danger"
          head={['dòng', 'lý do']}
          widths={[56, 0]}
          hl={s.hl}
          rows={[
            ['51', 'price < 0: -15000'],
            ['97', 'price không phải số: "1.290.000đ"'],
            ['1204', 'SKU TS-0002 trùng dòng 3'],
            ...(naive ? [] : [['8831', 'thiếu SKU'], ['…', '…'], ['1999740', 'price không phải số: "N/A"']]),
          ]}
          foot={
            naive ? (
              <>
                Mỗi lần upload chỉ biết <b>một</b> lỗi: 40.000 lỗi = 40.000 vòng sửa.
              </>
            ) : (
              <>
                <b>40.000</b> dòng · sửa một lần, tải lên lại cả file; upsert bỏ qua dòng không đổi.
              </>
            )
          }
        />
      );
    case 'compare':
      return (
        <Tbl
          title="Cùng 2 triệu dòng, ba cách"
          tone="app"
          head={['cách', 'dòng/s', 'tx dài nhất', 'chạy lại']}
          widths={[0, 62, 82, 72]}
          hl={s.hl}
          rows={[
            ['INSERT từng dòng', '500', red('~70 phút'), red('trùng 2 tr')],
            ['INSERT 1.000/câu', '20.000', '0,5 s', okc('0 trùng')],
            ['COPY + upsert', '43.000', '0,25 s', okc('0 trùng')],
          ]}
          foot={
            <>
              Bản ngây thơ còn: hỏng giữa chừng mất hết, 1 dòng lỗi từ chối cả file, RAM 1,3 GB/lần.
              <br />
              <span style={{ color: 'var(--muted)' }}>Hai bản sau: lỗi theo dòng, checkpoint, RAM ~40 MB.</span>
            </>
          }
        />
      );
    case 'measure':
      return (
        <Tbl
          title="pg_stat_statements · INSERT INTO products"
          tone="net"
          head={['chỉ số', 'giá trị']}
          widths={[150, 0]}
          hl={s.hl}
          rows={[
            ['calls', '2.000.000'],
            ['mean_exec_time', '0,09 ms'],
            ['total_exec_time', '~180 s'],
            ['đồng hồ thật', red('~4.000 s')],
            ['thời gian ngoài DB', red('> 95%')],
            ['CPU Postgres', '8%'],
          ]}
          foot={<>Thời gian đi vào mạng và chờ đợi giữa các câu lệnh, không phải vào việc ghi.</>}
        />
      );
    case 'patch':
      return (
        <Tbl
          title="Vá từng chỗ thì còn hỏng gì?"
          tone="kernel"
          head={['vá', 'sửa được', 'còn hỏng']}
          widths={[0, 92, 112]}
          hl={s.hl}
          rows={[
            ['timeout 2 giờ', '504 sớm', red('mọi thứ khác')],
            ['UNIQUE + upsert', okc('dòng trùng'), red('chậm, 1 tx')],
            ['thread nền', '504', red('mất việc khi restart')],
            ['commit mỗi lô', 'mất hết', red('không checkpoint')],
          ]}
          foot={<>Mỗi vá chữa một triệu chứng. Kiến trúc job nền chữa cả năm lỗi cùng lúc.</>}
        />
      );
    case 'rules':
      return (
        <Tbl
          title="Checklist import lớn"
          tone="ok"
          head={['', 'nguyên tắc']}
          widths={[26, 0]}
          rows={[
            ['1', 'File → S3 bằng presigned URL'],
            ['2', 'API trả 202 + job id, worker làm'],
            ['3', 'Đọc stream, RAM cố định'],
            ['4', 'Validate từng dòng → báo cáo lỗi'],
            ['5', 'COPY → staging → upsert theo lô'],
            ['6', 'Lỗi + checkpoint cùng tx với lô'],
            ['7', 'UNIQUE (seller_id, sku) + ON CONFLICT'],
            ['8', 'Giới hạn job song song, chờ replica'],
            ['9', 'Tiến độ qua API/SSE'],
          ]}
        />
      );
  }
}

function Arch({ s, naive, method }: { s: S; naive: boolean; method: Method }) {
  const st = (n: Node) => ({
    active: s.on.includes(n),
    dim: naive && (n === 's3' || n === 'jobs' || n === 'worker') && s.panel !== 'job',
  });
  const dead = (n: Node) => s.dead.includes(n);
  const ramTone: Tone = s.ram >= 1000 ? 'danger' : 'app';
  const sub: Record<Node, string> = {
    seller: naive ? 'multipart 300 MB' : 'trình duyệt',
    api: dead('api') ? 'đang khởi động lại' : naive ? `RAM ${s.ram >= 1000 ? dec(s.ram / 1000) + ' GB' : s.ram + ' MB'}` : '202 · 15 ms',
    jobs: s.job || (naive ? 'không dùng' : 'trống'),
    replica: `lag ${dec(s.lag)} s`,
    s3: naive ? 'không dùng' : 'imports/…csv',
    worker: dead('worker') ? 'đã chết' : naive ? 'không dùng' : s.ram ? `RAM ${s.ram} MB` : 'chờ job',
    pg: '',
  };
  const box = (n: Node, title: string, tone: Tone) => {
    const p = POS[n];
    return <Box key={n} x={p.x} y={p.y} w={p.w} h={p.h} title={title} sub={sub[n] || undefined} tone={dead(n) ? 'danger' : tone} dashed={dead(n)} {...st(n)} />;
  };
  const icon = (spot: Spot | null, tone: Tone, kind: 'file' | 'lot') => {
    const [x, y] = spot ? SPOT[spot] : SPOT.claim;
    return (
      <Mover x={x} y={y} visible={!!spot}>
        <g className={`tone-${tone}`}>
          {kind === 'file' ? (
            <path d="M-7,-9 h9 l5,5 v13 h-14 z" style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.6 }} />
          ) : (
            <>
              <rect x={-8} y={-8} width={16} height={5} rx={1.5} style={{ fill: 'var(--tone)' }} />
              <rect x={-8} y={-2} width={16} height={5} rx={1.5} style={{ fill: 'var(--tone)' }} />
              <rect x={-8} y={4} width={16} height={5} rx={1.5} style={{ fill: 'var(--tone)' }} />
            </>
          )}
        </g>
      </Mover>
    );
  };
  const products = s.loaded ? `products +${dec(s.loaded / 1e6, 2)} tr` : 'products 8 tr';
  return (
    <g>
      <Wire from={[116, 86]} to={[136, 86]} tone="app" arrow="end" active={s.on.includes('api') && s.on.includes('seller')} />
      <Wire from={[68, 114]} to={[68, 140]} tone="net" arrow="end" dashed={naive} active={s.file === 'put'} />
      <Wire from={[116, 173]} to={[136, 173]} tone="net" arrow="end" dashed={naive} active={s.lot === 'stream'} />
      <Wire from={[248, 86]} to={[268, 86]} tone="dns" arrow="end" dashed={naive} />
      <Wire from={[248, 173]} to={[268, 173]} tone="kernel" arrow="end" dashed={naive} active={s.lot === 'write'} />
      {naive ? (
        <Wire from={[222, 114]} to={[300, 140]} tone="danger" arrow="end" active={s.lot === 'naive'} />
      ) : (
        <Wire from={[230, 140]} to={[290, 114]} tone="dns" arrow="start" dashed active={s.lot === 'claim'} />
      )}
      <Wire from={[497, 140]} to={[497, 114]} tone="kernel" arrow="end" active={s.lot === 'repl'} />
      {box('seller', 'Người bán', 'app')}
      {box('api', 'API', naive ? ramTone : 'app')}
      {box('jobs', 'import_jobs', 'dns')}
      {box('replica', 'Replica', s.lag >= 2 ? 'danger' : 'kernel')}
      {box('s3', 'S3', 'net')}
      {box('worker', 'Worker', 'app')}
      {box('pg', 'Postgres primary', 'kernel')}
      <Pill x={POS.pg.x + 12} y={POS.pg.y + 34} text={naive ? 'staging: không có' : method === 'batch' ? 'staging: không dùng' : 'staging (UNLOGGED)'} tone={method === 'copy' ? 'kernel' : 'muted'} />
      <Pill x={POS.pg.x + 150} y={POS.pg.y + 34} text={products} tone={s.dups ? 'danger' : s.loaded ? 'ok' : 'muted'} />
      {icon(s.file, 'net', 'file')}
      {icon(s.lot, naive ? 'danger' : 'kernel', 'lot')}
    </g>
  );
}

const GRID = { x: 20, y: 216, w: 540, h: 188 };

function LotGrid({ s, naive, errPct }: { s: S; naive: boolean; errPct: number }) {
  const L = naive || !errPct ? 200 : 196;
  const cw = 18;
  const ch = 13;
  const x0 = GRID.x + 12;
  const y0 = GRID.y + 50;
  const kind = (i: number): Tone | 'none' => {
    if (i >= L) return 'none';
    if (i < s.rolled) return 'danger';
    if (i === s.redo) return 'dns';
    if (i < s.lots) return 'ok';
    if (naive && i < s.pend) return 'kernel';
    if (i === s.inflight) return naive ? 'kernel' : 'app';
    return 'muted';
  };
  const legend: { t: Tone; text: string }[] = naive
    ? [
        { t: 'kernel', text: 'đã ghi, chưa commit' },
        { t: 'ok', text: 'đã commit' },
        { t: 'danger', text: 'rollback' },
      ]
    : [
        { t: 'ok', text: 'đã commit' },
        { t: 'app', text: 'đang nạp' },
        { t: 'dns', text: 'làm lại sau crash' },
        { t: 'muted', text: 'chưa tới' },
      ];
  return (
    <g>
      <Box x={GRID.x} y={GRID.y} w={GRID.w} h={GRID.h} title={naive ? 'File = 200 lô × 10.000 dòng · một transaction' : `File = ${L} lô × 10.000 dòng · mỗi lô một transaction`} tone="muted" />
      {legend.map((l, i) => (
        <g key={l.text} className={`tone-${l.t}`}>
          <rect x={GRID.x + 12 + i * 132} y={GRID.y + 30} width={11} height={11} rx={2} style={{ fill: l.t === 'muted' ? 'transparent' : 'var(--tone)', stroke: 'var(--tone)' }} />
          <Label x={GRID.x + 28 + i * 132} y={GRID.y + 40} size={12} tone="muted">
            {l.text}
          </Label>
        </g>
      ))}
      {Array.from({ length: 200 }).map((_, i) => {
        const k = kind(i);
        if (k === 'none') return null;
        const col = i % 25;
        const row = Math.floor(i / 25);
        const filled = k !== 'muted';
        return (
          <rect
            key={i}
            x={x0 + col * (cw + 3)}
            y={y0 + row * (ch + 3)}
            width={cw}
            height={ch}
            rx={2.5}
            className={`tone-${k}`}
            style={{
              fill: filled ? 'var(--tone)' : 'transparent',
              opacity: k === 'kernel' ? 0.45 : 1,
              stroke: 'var(--tone)',
              strokeWidth: i === s.inflight ? 2.2 : 0.9,
              transition: 'fill .3s, opacity .3s',
            }}
          />
        );
      })}
    </g>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const method = parseMethod(inputs.method);
  const errPct = String(inputs.errors ?? '2') === '0' ? 0 : 2;
  const crash = inputs.crash === true || inputs.crash === 'true';
  const naive = method === 'row';
  const tiles: { label: string; value: string; tone: Tone }[] = [
    { label: 'Đã nạp (commit)', value: fmt(s.loaded), tone: s.loaded ? 'ok' : 'muted' },
    { label: s.eta >= 0 ? `Dòng/s · còn ${dur(s.eta)}` : 'Dòng/s', value: fmt(s.rate), tone: s.rate >= 10_000 ? 'ok' : s.rate ? 'kernel' : 'muted' },
    { label: 'Thời gian', value: dur(s.t), tone: s.t > 600 ? 'danger' : 'app' },
    { label: 'Replica lag', value: `${dec(s.lag)} s`, tone: s.lag >= 2 ? 'danger' : 'kernel' },
    { label: 'Dòng lỗi', value: fmt(s.errors), tone: s.errors ? 'kernel' : 'muted' },
    { label: 'Dòng trùng', value: fmt(s.dups), tone: s.dups ? 'danger' : 'ok' },
  ];
  return (
    <Stage label="Import file CSV lớn theo lô">
      <Label x={20} y={32} size={18} weight={700}>
        {s.head}
      </Label>
      <Pill x={940 - (s.phase.text.length * 6.7 + 14)} y={16} text={s.phase.text} tone={s.phase.tone} solid />
      <Arch s={s} naive={naive} method={method} />
      <LotGrid s={s} naive={naive} errPct={errPct} />
      <SidePanel s={s} method={method} errPct={errPct} crash={crash} />
      {tiles.map((t, i) => (
        <Html key={i} x={20 + i * 155} y={414} w={147} h={60}>
          <div className={`minitable tone-${t.tone}`} style={{ height: '100%', padding: '3px 10px' }}>
            <div style={{ fontSize: 13, color: 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{t.label}</div>
            <div style={{ fontSize: 22, fontWeight: 700, color: t.tone === 'muted' ? 'var(--text)' : 'var(--tone)', whiteSpace: 'nowrap', lineHeight: 1.2 }}>{t.value}</div>
          </div>
        </Html>
      ))}
      <Label x={20} y={508} size={15} tone="muted">
        {s.caption}
      </Label>
      {s.verdict && <Pill x={940 - (s.verdict.text.length * 6.7 + 14)} y={494} text={s.verdict.text} tone={s.verdict.tone} solid />}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần</h2>
      <p>
        “Cho người dùng tải file lên để nhập dữ liệu” có mặt ở gần như mọi sản phẩm B2B: danh mục sản phẩm, danh bạ khách hàng, bảng giá, tồn kho.
        Với 500 dòng, code nào cũng chạy. Với 2 triệu dòng, mọi điểm yếu bị nhân lên 2 triệu lần: 2 ms mỗi dòng thành 67 phút, 500 byte mỗi
        dòng thành 1 GB RAM, một dòng lỗi làm mất cả file, một lần bấm lại sinh 2 triệu dòng trùng. Bài này là chiều ngược lại của{' '}
        <a href="#/lesson/data-export">Xuất dữ liệu lớn</a>: ở đó khó là đọc nhiều mà không đè DB, ở đây khó là ghi nhiều mà an toàn.
      </p>

      <h2>Cách hoạt động</h2>
      <ol>
        <li>
          <b>Upload trực tiếp lên object storage</b> bằng presigned URL (multipart cho file lớn). API không nhận byte nào. Xem{' '}
          <a href="#/lesson/file-upload">Upload file</a>.
        </li>
        <li>
          <b>Tạo job, trả 202</b>: một dòng <code>import_jobs</code>, idempotent theo <code>(seller_id, object_key)</code>.
        </li>
        <li>
          <b>Worker nhận job</b> bằng <code>FOR UPDATE SKIP LOCKED</code> + lease (bài <a href="#/lesson/job-queue-db">Hàng đợi job bằng Postgres</a>);
          số worker import cố định để giới hạn tải lên primary.
        </li>
        <li>
          <b>Đọc stream + validate từng dòng</b>; dòng lỗi vào <code>import_errors</code> kèm số dòng và lý do.
        </li>
        <li>
          <b>Mỗi lô 5.000–10.000 dòng một transaction</b>: <code>COPY</code> vào staging UNLOGGED → <code>INSERT … SELECT … ON CONFLICT DO UPDATE</code>{' '}
          vào bảng chính → ghi lỗi → cập nhật checkpoint → COMMIT (xem <a href="#/lesson/transactions-acid">Transaction & ACID</a>).
        </li>
        <li>
          <b>Tiến độ</b> đọc từ <code>import_jobs</code> qua polling hoặc SSE (<a href="#/lesson/sse-long-polling">SSE & long polling</a>); xong thì xuất{' '}
          <code>errors.csv</code>.
        </li>
      </ol>

      <h2>So sánh các cách nạp</h2>
      <table>
        <thead>
          <tr>
            <th>Cách</th>
            <th>Thông lượng điển hình</th>
            <th>Vì sao</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>INSERT từng dòng, autocommit</td>
            <td>200–500 dòng/s</td>
            <td>Round trip + fsync WAL mỗi COMMIT (trừ khi synchronous_commit=off)</td>
          </tr>
          <tr>
            <td>INSERT từng dòng, 1 transaction</td>
            <td>500–2.000 dòng/s</td>
            <td>Bỏ được fsync mỗi dòng nhưng vẫn một round trip mỗi dòng</td>
          </tr>
          <tr>
            <td>Prepared + pipeline / batch của driver</td>
            <td>10.000–30.000 dòng/s</td>
            <td>Gửi liền nhiều câu không chờ kết quả (pgx Batch, JDBC reWriteBatchedInserts)</td>
          </tr>
          <tr>
            <td>INSERT nhiều dòng (1.000/câu)</td>
            <td>15.000–30.000 dòng/s</td>
            <td>Một round trip, một lần parse/plan cho 1.000 dòng; tối đa 65.535 tham số mỗi câu</td>
          </tr>
          <tr>
            <td>COPY vào staging + upsert</td>
            <td>40.000–100.000+ dòng/s</td>
            <td>Luồng dữ liệu liên tục, định dạng text/binary, không index ở staging</td>
          </tr>
        </tbody>
      </table>
      <p>
        Con số phụ thuộc số cột, số index, độ rộng dòng và đĩa; điều không đổi là thứ tự và khoảng cách hàng chục lần giữa đầu và cuối bảng.
      </p>

      <h2>Lỗi hay gặp & hiểu nhầm</h2>
      <ul>
        <li>
          <b>“Một transaction cho chắc”.</b> Atomic cho cả file nghe an toàn, nhưng giữ connection và xmin cả giờ, chặn vacuum toàn DB, hỏng ở
          đâu cũng mất hết. Cái người dùng cần là <i>biết chính xác</i> dòng nào đã vào, không phải all-or-nothing.
        </li>
        <li>
          <b>Commit dữ liệu và checkpoint ở hai transaction.</b> Chết ở giữa là nạp lại một lô (nếu không có ON CONFLICT thì sinh trùng) hoặc
          bỏ sót một lô.
        </li>
        <li>
          <b>COPY thẳng vào bảng chính.</b> Một dòng vi phạm ràng buộc làm hỏng cả lệnh COPY; không có ON CONFLICT. Staging + upsert cho cả tốc độ
          lẫn kiểm soát. PostgreSQL 17 có <code>COPY … ON_ERROR ignore</code> nhưng chỉ bỏ qua lỗi định dạng kiểu dữ liệu, không báo số dòng cho
          người dùng và không xử lý trùng khoá.
        </li>
        <li>
          <b>Hai dòng cùng khoá trong một câu upsert</b> → “ON CONFLICT DO UPDATE command cannot affect row a second time”. Khử trùng trước
          (validate, hoặc <code>DISTINCT ON</code>).
        </li>
        <li>
          <b>Nạp hết tốc lực.</b> Replica replay một luồng nên có thể trễ hàng chục giây; người dùng đọc replica thấy dữ liệu cũ. Đo{' '}
          <code>replay_lag</code> và tự chờ (bài <a href="#/lesson/replication">Replication</a>).
        </li>
        <li>
          <b>Staging UNLOGGED bị xoá sạch sau khi Postgres crash</b> và không có trên replica: đúng ý, vì nó chỉ là bảng trung chuyển; đừng
          giữ dữ liệu cần thiết trong đó qua nhiều transaction.
        </li>
        <li>
          <b>Tách dòng bằng split(',')</b>: hỏng với tên có dấu phẩy, dấu ngoặc kép hoặc xuống dòng trong ô. Dùng thư viện CSV; chú ý BOM UTF-8
          của Excel và dấu phân cách <code>;</code> ở locale châu Âu.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <pre>
        <code>{`# Postgres: transaction dài, tiến độ COPY, độ trễ replica
SELECT pid, now()-xact_start AS age, state, left(query,60) FROM pg_stat_activity ORDER BY age DESC NULLS LAST LIMIT 5;
SELECT * FROM pg_stat_progress_copy;
SELECT application_name, replay_lag FROM pg_stat_replication;
SELECT relname, n_dead_tup, last_autovacuum FROM pg_stat_user_tables ORDER BY n_dead_tup DESC LIMIT 5;

# Thử nhanh từ máy dev: psql \\copy dùng cùng giao thức COPY FROM STDIN
\\copy import_staging(line_no, job_id, seller_id, sku, name, price) FROM 'lo1.csv' WITH (FORMAT csv)

# Đo khác biệt: pgbench với script INSERT từng dòng vs COPY 10.000 dòng`}</code>
      </pre>
      <p>
        Muốn nạp nhanh hơn nữa cho lần nạp đầu tiên vào bảng trống: tạo index sau khi nạp, tăng <code>maintenance_work_mem</code> lúc tạo index,
        cân nhắc tắt tạm trigger. Với bảng đang phục vụ traffic thì đừng: giữ index, nạp theo lô, chấp nhận chậm hơn để an toàn.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'bulk-import',
  section: 'capstone',
  order: 928,
  level: 'Middle',
  title: 'Import 2 triệu dòng từ file CSV',
  short: 'Import dữ liệu lớn',
  summary:
    'Người dùng tải lên file 2 triệu dòng: xử lý nền theo lô, COPY thay cho INSERT từng dòng, validate và báo lỗi theo dòng, chạy lại không tạo trùng, báo tiến độ và không khoá bảng đang phục vụ.',
  code: [
    { name: 'upload', lang: 'go', source: '', variants: UPLOAD, caption: 'Bản ngây thơ trong request và bản đúng: presigned URL + tạo job (202)' },
    { name: 'importer', lang: 'go', source: '', variants: IMPORTER, caption: 'Worker: stream, validate, COPY theo lô, checkpoint' },
    { name: 'import.sql', lang: 'sql', source: SQL, caption: 'Staging, upsert, bảng job, câu theo dõi' },
  ],
  inputs: [
    {
      key: 'method',
      label: 'Cách nạp',
      type: 'select',
      options: [
        { value: 'row', label: 'INSERT từng dòng (trong request)' },
        { value: 'batch', label: 'INSERT 1.000 dòng/câu theo lô (job nền)' },
        { value: 'copy', label: 'COPY vào staging + upsert (job nền)' },
      ],
    },
    {
      key: 'errors',
      label: 'Tỉ lệ dòng lỗi',
      type: 'select',
      options: [
        { value: '0', label: '0%: file sạch' },
        { value: '2', label: '2%: 40.000 dòng lỗi' },
      ],
    },
    { key: 'crash', label: 'Worker/pod chết giữa chừng', type: 'toggle' },
  ],
  defaults: { method: 'copy', errors: '2', crash: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Người bán, API, worker' },
    { tone: 'kernel', label: 'Postgres, replica' },
    { tone: 'dns', label: 'Bảng job, lô làm lại' },
    { tone: 'ok', label: 'Đã commit' },
    { tone: 'danger', label: 'Lỗi, rollback, trùng' },
  ],
};

export default lesson;
