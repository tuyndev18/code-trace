import type { CSSProperties } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Mover, Pill, Slots, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Method = 'server' | 'presigned' | 'multipart';
type Lane = 'C' | 'A' | 'S' | 'W';

interface Msg {
  id: string;
  from: Lane;
  to: Lane;
  text: string;
  tone: Tone;
  lost?: boolean;
}
interface Part {
  n: number;
  st: 'todo' | 'up' | 'ok' | 'lost';
}
interface Line {
  t: string;
  tone?: Tone;
}
interface FileRow {
  id: string;
  key: string;
  size: string;
  status: string;
  tone: Tone;
}
interface S {
  msgs: Msg[];
  parts: Part[];
  prog: number;
  progTone: Tone;
  sent: number;
  wasted: number;
  api: { busy: number; queue: number; ram: string; thru: string; tone: Tone };
  file: FileRow | null;
  fileHl: boolean;
  card: { title: string; tone: Tone; lines: Line[] } | null;
  clock: string;
  verdict: { text: string; tone: Tone } | null;
}

const SIZE = 48; // MiB
const KEY = 'incoming/7/9b1e2c…';

/* ---------------- Code ---------------- */

const API: CodeFile['variants'] = {
  go: {
    file: 'api.go',
    source: `// api.go: chi + aws-sdk-go-v2, bucket "media" (rút gọn xử lý lỗi)
const MAX, PART = 2 << 30, 8 << 20 // 2 GiB; 8 MiB mỗi phần
var allowed = []string{"video/mp4", "image/jpeg", "image/png"}

func check(b NewFile) bool { return b.Size > 0 && b.Size <= MAX && slices.Contains(allowed, b.Type) }

// ❌ Cách 1: file đi XUYÊN qua app server (multipart/form-data)
app.With(requireUser).Post("/upload", func(w http.ResponseWriter, r *http.Request) { «upload1»
	r.Body = http.MaxBytesReader(w, r.Body, MAX) // vượt 2 GiB → ngắt giữa chừng «mem»
	mr, _ := r.MultipartReader()
	part, _ := mr.NextPart()   // field "file"
	data, _ := io.ReadAll(part) // xong dòng này: TOÀN BỘ file nằm trong RAM «ram»
	key := fmt.Sprintf("incoming/%d/%s", userOf(r).ID, uuid.NewString())
	s3c.PutObject(r.Context(), &s3.PutObjectInput{Bucket: aws.String("media"), Key: &key, Body: bytes.NewReader(data)}) «put1»
	db.Files.Insert(r.Context(), File{UserID: userOf(r).ID, Key: key, Size: int64(len(data)), Status: "uploaded"}) «save1»
	writeJSON(w, 201, M{"key": key}) «save1»
})

// ✅ Cách 2: server chỉ KÝ một URL, client PUT thẳng lên S3
app.With(requireUser).Post("/uploads", func(w http.ResponseWriter, r *http.Request) { «c2»
	in := decode[NewFile](r) «c2»
	if !check(in) { «c2»
		writeJSON(w, 422, M{"error": "file_rejected"}) «c2»
		return
	}
	key := fmt.Sprintf("incoming/%d/%s", userOf(r).ID, uuid.NewString()) // tên file do SERVER đặt «c2»
	f := db.Files.Insert(r.Context(), File{UserID: userOf(r).ID, Key: key, Size: in.Size, Status: "pending_upload"}) «c2»
	req, _ := presign.PresignPutObject(r.Context(), &s3.PutObjectInput{Bucket: aws.String("media"), Key: &key, «presign»
		ContentType: &in.Type}, s3.WithPresignExpires(15*time.Minute)) // ký cả Content-Type, sống 15 phút «presign,sigCT»
	writeJSON(w, 200, M{"fileId": f.ID, "url": req.URL}) «presign»
})

// ✅ Cách 3: multipart upload, mỗi phần một URL, tải tiếp được
app.With(requireUser).Post("/uploads/multipart", func(w http.ResponseWriter, r *http.Request) { «mpStart»
	in := decode[NewFile](r) «mpStart»
	if !check(in) { «mpStart»
		writeJSON(w, 422, M{"error": "file_rejected"}) «mpStart»
		return
	}
	key := fmt.Sprintf("incoming/%d/%s", userOf(r).ID, uuid.NewString()) «mpStart»
	mp, _ := s3c.CreateMultipartUpload(r.Context(), &s3.CreateMultipartUploadInput{ «mpStart»
		Bucket: aws.String("media"), Key: &key, ContentType: &in.Type}) «mpStart»
	f := db.Files.Insert(r.Context(), File{UserID: userOf(r).ID, Key: key, Size: in.Size, «mpStart»
		UploadID: *mp.UploadId, Status: "pending_upload"}) «mpStart»
	writeJSON(w, 200, M{"fileId": f.ID, "partSize": PART}) «mpStart»
})

app.With(requireOwner).Get("/uploads/{id}/parts/{n}/url", func(w http.ResponseWriter, r *http.Request) { «partUrl»
	u, n := uploadOf(r), intParam(r, "n") «partUrl»
	if n < 1 || n > int((u.Size+PART-1)/PART) { // không ký thừa «partUrl»
		w.WriteHeader(http.StatusBadRequest) «partUrl»
		return
	}
	req, _ := presign.PresignUploadPart(r.Context(), &s3.UploadPartInput{Bucket: aws.String("media"), Key: &u.Key, «partUrl»
		UploadId: &u.UploadID, PartNumber: aws.Int32(int32(n))}, s3.WithPresignExpires(15*time.Minute)) «partUrl»
	writeJSON(w, 200, M{"url": req.URL}) «partUrl»
})

app.With(requireOwner).Get("/uploads/{id}/parts", func(w http.ResponseWriter, r *http.Request) { // resume: S3 đã có phần nào?
	u := uploadOf(r)
	out, _ := s3c.ListParts(r.Context(), &s3.ListPartsInput{Bucket: aws.String("media"), Key: &u.Key, UploadId: &u.UploadID})
	writeJSON(w, 200, out.Parts) // [{PartNumber, ETag}]
})

app.With(requireOwner).Post("/uploads/{id}/complete", func(w http.ResponseWriter, r *http.Request) {
	u := uploadOf(r)
	if u.UploadID != "" { «mpComplete»
		parts := decode[[]types.CompletedPart](r) // [{ PartNumber, ETag }] «mpComplete»
		s3c.CompleteMultipartUpload(r.Context(), &s3.CompleteMultipartUploadInput{Bucket: aws.String("media"), Key: &u.Key, «mpComplete»
			UploadId: &u.UploadID, MultipartUpload: &types.CompletedMultipartUpload{Parts: parts}}) «mpComplete»
	} «mpComplete»
	head, _ := s3c.HeadObject(r.Context(), &s3.HeadObjectInput{Bucket: aws.String("media"), Key: &u.Key}) «head»
	if aws.ToInt64(head.ContentLength) != u.Size { «head»
		writeJSON(w, 422, M{"error": "size_mismatch"}) «head»
		return
	}
	db.Files.SetStatus(r.Context(), u.ID, "uploaded") // CHƯA dùng được: chờ quét «head»
	writeJSON(w, 202, M{"status": "processing"}) «head»
})
`,
  },
  node: {
    file: 'api.ts',
    source: `// api.ts: Express + AWS SDK v3, bucket "media" (rút gọn xử lý lỗi)
import { S3Client, PutObjectCommand, HeadObjectCommand, CreateMultipartUploadCommand,
  UploadPartCommand, ListPartsCommand, CompleteMultipartUploadCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import multer from "multer";
const s3 = new S3Client({ region: "ap-southeast-1" });
const MAX = 2 * 1024 ** 3;                                   // 2 GiB
const TYPES = ["video/mp4", "image/jpeg", "image/png"];
const PART = 8 * 1024 ** 2;                                  // 8 MiB mỗi phần
const check = (b: NewFile) => b.size > 0 && b.size <= MAX && TYPES.includes(b.type);

// ❌ Cách 1: file đi XUYÊN qua app server (multipart/form-data)
const mem = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX } }); «mem»
app.post("/upload", requireUser, mem.single("file"), async (req, res) => { «upload1»
  // tới được đây thì TOÀN BỘ file đã nằm trong RAM: req.file.buffer «ram»
  const key = \`incoming/\${req.user.id}/\${uuid()}\`;
  await s3.send(new PutObjectCommand({ Bucket: "media", Key: key, Body: req.file!.buffer })); «put1»
  await db.files.insert({ userId: req.user.id, key, size: req.file!.size, status: "uploaded" }); «save1»
  res.status(201).json({ key }); «save1»
});

// ✅ Cách 2: server chỉ KÝ một URL, client PUT thẳng lên S3
app.post("/uploads", requireUser, async (req, res) => { «c2»
  if (!check(req.body)) return res.status(422).json({ error: "file_rejected" }); «c2»
  const key = \`incoming/\${req.user.id}/\${uuid()}\`;           // tên file do SERVER đặt «c2»
  const f = await db.files.insert({ userId: req.user.id, key, size: req.body.size, status: "pending_upload" }); «c2»
  const url = await getSignedUrl(s3, new PutObjectCommand({ Bucket: "media", Key: key, «presign»
    ContentType: req.body.type }), { expiresIn: 900 });      // ký cả Content-Type, sống 15 phút «presign,sigCT»
  res.json({ fileId: f.id, url }); «presign»
});

// ✅ Cách 3: multipart upload, mỗi phần một URL, tải tiếp được
app.post("/uploads/multipart", requireUser, async (req, res) => { «mpStart»
  if (!check(req.body)) return res.status(422).json({ error: "file_rejected" }); «mpStart»
  const key = \`incoming/\${req.user.id}/\${uuid()}\`; «mpStart»
  const { UploadId } = await s3.send(new CreateMultipartUploadCommand({ Bucket: "media", Key: key, «mpStart»
    ContentType: req.body.type })); «mpStart»
  const f = await db.files.insert({ userId: req.user.id, key, size: req.body.size, uploadId: UploadId, «mpStart»
    status: "pending_upload" }); «mpStart»
  res.json({ fileId: f.id, partSize: PART }); «mpStart»
});

app.get("/uploads/:id/parts/:n/url", requireOwner, async (req, res) => { «partUrl»
  const n = Number(req.params.n); «partUrl»
  if (!(n >= 1 && n <= Math.ceil(req.upload.size / PART))) return res.status(400).end(); // không ký thừa «partUrl»
  const url = await getSignedUrl(s3, new UploadPartCommand({ Bucket: "media", Key: req.upload.key, «partUrl»
    UploadId: req.upload.uploadId, PartNumber: n }), { expiresIn: 900 }); «partUrl»
  res.json({ url }); «partUrl»
});

app.get("/uploads/:id/parts", requireOwner, async (req, res) => { // resume: S3 đã có phần nào?
  const out = await s3.send(new ListPartsCommand({ Bucket: "media", Key: req.upload.key,
    UploadId: req.upload.uploadId }));
  res.json((out.Parts ?? []).map((p) => ({ n: p.PartNumber, etag: p.ETag })));
});

app.post("/uploads/:id/complete", requireOwner, async (req, res) => {
  const u = req.upload;
  if (u.uploadId) await s3.send(new CompleteMultipartUploadCommand({ Bucket: "media", Key: u.key, «mpComplete»
    UploadId: u.uploadId, MultipartUpload: { Parts: req.body.parts } })); // [{ PartNumber, ETag }] «mpComplete»
  const head = await s3.send(new HeadObjectCommand({ Bucket: "media", Key: u.key })); «head»
  if (head.ContentLength !== u.size) return res.status(422).json({ error: "size_mismatch" }); «head»
  await db.files.update(u.id, { status: "uploaded" });       // CHƯA dùng được: chờ quét «head»
  res.status(202).json({ status: "processing" }); «head»
});
`,
  },
  java: {
    file: 'UploadController.java',
    source: `// UploadController.java: Spring Boot + AWS SDK v2, bucket "media" (rút gọn xử lý lỗi)
@RestController
@RequiredArgsConstructor
class UploadController {
  static final long MAX = 2L << 30, PART = 8L << 20;          // 2 GiB; 8 MiB mỗi phần
  static final Set<String> TYPES = Set.of("video/mp4", "image/jpeg", "image/png");
  private final S3Client s3;
  private final S3Presigner presigner;
  private final FileRepo files;
  static boolean check(NewFile b) { return b.size() > 0 && b.size() <= MAX && TYPES.contains(b.type()); }

  // ❌ Cách 1: file đi XUYÊN qua app server (multipart/form-data)
  // application.yml: spring.servlet.multipart.max-file-size: 2GB → vượt thì ngắt «mem»
  @PostMapping("/upload") «upload1»
  ResponseEntity<?> upload(@RequestParam MultipartFile file, @AuthenticationPrincipal AppUser user) throws IOException {
    byte[] data = file.getBytes();               // TOÀN BỘ file nằm trong RAM «ram»
    String key = "incoming/" + user.id() + "/" + UUID.randomUUID();
    s3.putObject(b -> b.bucket("media").key(key), RequestBody.fromBytes(data)); «put1»
    files.insert(new FileRow(user.id(), key, data.length, "uploaded")); «save1»
    return ResponseEntity.status(201).body(Map.of("key", key)); «save1»
  }

  // ✅ Cách 2: server chỉ KÝ một URL, client PUT thẳng lên S3
  @PostMapping("/uploads") «c2»
  ResponseEntity<?> presign(@RequestBody NewFile in, @AuthenticationPrincipal AppUser user) { «c2»
    if (!check(in)) return ResponseEntity.unprocessableEntity().body(Map.of("error", "file_rejected")); «c2»
    String key = "incoming/" + user.id() + "/" + UUID.randomUUID();     // tên file do SERVER đặt «c2»
    var f = files.insert(new FileRow(user.id(), key, in.size(), "pending_upload")); «c2»
    URL url = presigner.presignPutObject(p -> p.signatureDuration(Duration.ofMinutes(15))  // sống 15 phút «presign,sigCT»
        .putObjectRequest(o -> o.bucket("media").key(key).contentType(in.type()))).url(); // ký cả Content-Type «presign,sigCT»
    return ResponseEntity.ok(Map.of("fileId", f.id(), "url", url.toString())); «presign»
  }

  // ✅ Cách 3: multipart upload, mỗi phần một URL, tải tiếp được
  @PostMapping("/uploads/multipart") «mpStart»
  ResponseEntity<?> startMultipart(@RequestBody NewFile in, @AuthenticationPrincipal AppUser user) { «mpStart»
    if (!check(in)) return ResponseEntity.unprocessableEntity().body(Map.of("error", "file_rejected")); «mpStart»
    String key = "incoming/" + user.id() + "/" + UUID.randomUUID(); «mpStart»
    String uploadId = s3.createMultipartUpload(b -> b.bucket("media").key(key).contentType(in.type())).uploadId(); «mpStart»
    var f = files.insert(new FileRow(user.id(), key, in.size(), uploadId, "pending_upload")); «mpStart»
    return ResponseEntity.ok(Map.of("fileId", f.id(), "partSize", PART)); «mpStart»
  }

  @GetMapping("/uploads/{id}/parts/{n}/url") «partUrl»
  ResponseEntity<?> partUrl(@PathVariable long id, @PathVariable int n, @AuthenticationPrincipal AppUser user) { «partUrl»
    var u = files.ownedUpload(id, user.id());                        // requireOwner «partUrl»
    if (n < 1 || n > Math.ceilDiv(u.size(), PART)) return ResponseEntity.badRequest().build(); // không ký thừa «partUrl»
    URL url = presigner.presignUploadPart(p -> p.signatureDuration(Duration.ofMinutes(15)) «partUrl»
        .uploadPartRequest(r -> r.bucket("media").key(u.key()).uploadId(u.uploadId()).partNumber(n))).url(); «partUrl»
    return ResponseEntity.ok(Map.of("url", url.toString())); «partUrl»
  }

  @GetMapping("/uploads/{id}/parts") // resume: S3 đã có phần nào?
  List<PartDto> parts(@PathVariable long id, @AuthenticationPrincipal AppUser user) {
    var u = files.ownedUpload(id, user.id());
    return s3.listParts(b -> b.bucket("media").key(u.key()).uploadId(u.uploadId())).parts().stream()
        .map(p -> new PartDto(p.partNumber(), p.eTag())).toList();
  }

  @PostMapping("/uploads/{id}/complete")
  ResponseEntity<?> complete(@PathVariable long id, @RequestBody(required = false) List<PartDto> parts,
                             @AuthenticationPrincipal AppUser user) {
    var u = files.ownedUpload(id, user.id());
    if (u.uploadId() != null) s3.completeMultipartUpload(b -> b.bucket("media").key(u.key()).uploadId(u.uploadId()) «mpComplete»
        .multipartUpload(m -> m.parts(parts.stream().map(PartDto::toSdk).toList()))); // [{ partNumber, eTag }] «mpComplete»
    long size = s3.headObject(b -> b.bucket("media").key(u.key())).contentLength(); «head»
    if (size != u.size()) return ResponseEntity.unprocessableEntity().body(Map.of("error", "size_mismatch")); «head»
    files.updateStatus(u.id(), "uploaded");                          // CHƯA dùng được: chờ quét «head»
    return ResponseEntity.accepted().body(Map.of("status", "processing")); // 202 «head»
  }
}
`,
  },
  csharp: {
    file: 'Uploads.cs',
    source: `// Uploads.cs: ASP.NET Core minimal API + AWSSDK.S3, bucket "media" (rút gọn xử lý lỗi)
const long MAX = 2L << 30, PART = 8L << 20;                 // 2 GiB; 8 MiB mỗi phần
string[] TYPES = ["video/mp4", "image/jpeg", "image/png"];
bool Check(NewFile b) => b.Size > 0 && b.Size <= MAX && TYPES.Contains(b.Type);

// ❌ Cách 1: file đi XUYÊN qua app server (multipart/form-data)
builder.Services.Configure<FormOptions>(o => o.MultipartBodyLengthLimit = MAX); // vượt 2 GiB → ngắt «mem»
app.MapPost("/upload", async (IFormFile file, ClaimsPrincipal user, IAmazonS3 s3, FileRepo files) => «upload1»
{
    using var ram = new MemoryStream();
    await file.CopyToAsync(ram);                // TOÀN BỘ file nằm trong RAM «ram»
    var key = $"incoming/{user.UserId()}/{Guid.NewGuid()}";
    await s3.PutObjectAsync(new PutObjectRequest { BucketName = "media", Key = key, InputStream = ram }); «put1»
    await files.Insert(new FileRow(user.UserId(), key, ram.Length, "uploaded")); «save1»
    return Results.Json(new { key }, statusCode: 201); «save1»
});

// ✅ Cách 2: server chỉ KÝ một URL, client PUT thẳng lên S3
app.MapPost("/uploads", async (NewFile req, ClaimsPrincipal user, IAmazonS3 s3, FileRepo files) => «c2»
{
    if (!Check(req)) return Results.Json(new { error = "file_rejected" }, statusCode: 422); «c2»
    var key = $"incoming/{user.UserId()}/{Guid.NewGuid()}";        // tên file do SERVER đặt «c2»
    var f = await files.Insert(new FileRow(user.UserId(), key, req.Size, "pending_upload")); «c2»
    var url = await s3.GetPreSignedURLAsync(new GetPreSignedUrlRequest { BucketName = "media", Key = key, Verb = HttpVerb.PUT, «presign»
        ContentType = req.Type, Expires = DateTime.UtcNow.AddMinutes(15) }); // ký cả Content-Type, sống 15 phút «presign,sigCT»
    return Results.Ok(new { fileId = f.Id, url }); «presign»
});

// ✅ Cách 3: multipart upload, mỗi phần một URL, tải tiếp được
app.MapPost("/uploads/multipart", async (NewFile req, ClaimsPrincipal user, IAmazonS3 s3, FileRepo files) => «mpStart»
{
    if (!Check(req)) return Results.Json(new { error = "file_rejected" }, statusCode: 422); «mpStart»
    var key = $"incoming/{user.UserId()}/{Guid.NewGuid()}"; «mpStart»
    var mp = await s3.InitiateMultipartUploadAsync(new() { BucketName = "media", Key = key, ContentType = req.Type }); «mpStart»
    var f = await files.Insert(new FileRow(user.UserId(), key, req.Size, "pending_upload", mp.UploadId)); «mpStart»
    return Results.Ok(new { fileId = f.Id, partSize = PART }); «mpStart»
});

app.MapGet("/uploads/{id}/parts/{n:int}/url", async (long id, int n, ClaimsPrincipal user, IAmazonS3 s3, FileRepo files) => «partUrl»
{
    var u = await files.OwnedUpload(id, user.UserId());              // requireOwner «partUrl»
    if (n < 1 || n > (u.Size + PART - 1) / PART) return Results.BadRequest(); // không ký thừa «partUrl»
    var url = await s3.GetPreSignedURLAsync(new GetPreSignedUrlRequest { BucketName = "media", Key = u.Key, Verb = HttpVerb.PUT, «partUrl»
        UploadId = u.UploadId, PartNumber = n, Expires = DateTime.UtcNow.AddMinutes(15) }); «partUrl»
    return Results.Ok(new { url }); «partUrl»
});

app.MapGet("/uploads/{id}/parts", async (long id, ClaimsPrincipal user, IAmazonS3 s3, FileRepo files) => // resume
{
    var u = await files.OwnedUpload(id, user.UserId());
    var res = await s3.ListPartsAsync(new() { BucketName = "media", Key = u.Key, UploadId = u.UploadId });
    return res.Parts.Select(p => new { n = p.PartNumber, etag = p.ETag }); // S3 đã có phần nào?
});

app.MapPost("/uploads/{id}/complete", async (long id, List<PartETag>? parts, ClaimsPrincipal user, IAmazonS3 s3, FileRepo files) =>
{
    var u = await files.OwnedUpload(id, user.UserId());
    if (u.UploadId is not null) await s3.CompleteMultipartUploadAsync(new() { BucketName = "media", Key = u.Key, «mpComplete»
        UploadId = u.UploadId, PartETags = parts }); // [{ PartNumber, ETag }] «mpComplete»
    var head = await s3.GetObjectMetadataAsync("media", u.Key); «head»
    if (head.ContentLength != u.Size) return Results.Json(new { error = "size_mismatch" }, statusCode: 422); «head»
    await files.UpdateStatus(u.Id, "uploaded");                      // CHƯA dùng được: chờ quét «head»
    return Results.Accepted(value: new { status = "processing" });   // 202 «head»
});
`,
  },
  rust: {
    file: 'api.rs',
    source: `// api.rs: axum + aws-sdk-s3, bucket "media" (rút gọn xử lý lỗi)
const MAX: u64 = 2 << 30;  // 2 GiB
const PART: u64 = 8 << 20; // 8 MiB mỗi phần
const TYPES: [&str; 3] = ["video/mp4", "image/jpeg", "image/png"];
fn check(b: &NewFile) -> bool { b.size > 0 && b.size <= MAX && TYPES.contains(&b.mime.as_str()) }
fn ttl_15m() -> PresigningConfig { PresigningConfig::expires_in(Duration::from_secs(900)).unwrap() }

// ❌ Cách 1: file đi XUYÊN qua app server (multipart/form-data)
// .route("/upload", post(upload)).layer(DefaultBodyLimit::max(MAX as usize)) // vượt 2 GiB → ngắt «mem»
async fn upload(State(app): State<App>, user: AuthUser, mut form: Multipart) -> ApiResult<(StatusCode, Json<Value>)> { «upload1»
    let field = form.next_field().await?.ok_or(ApiError::new(400, "missing_file"))?;
    let data = field.bytes().await?;           // TOÀN BỘ file nằm trong RAM «ram»
    let (key, size) = (format!("incoming/{}/{}", user.id, Uuid::new_v4()), data.len() as u64);
    app.s3.put_object().bucket("media").key(&key).body(data.into()).send().await?; «put1»
    app.files.insert(user.id, &key, size, "uploaded").await?; «save1»
    Ok((StatusCode::CREATED, Json(json!({ "key": key })))) «save1»
}

// ✅ Cách 2: server chỉ KÝ một URL, client PUT thẳng lên S3
async fn presign_put(State(app): State<App>, user: AuthUser, Json(b): Json<NewFile>) -> ApiResult<Json<Value>> { «c2»
    if !check(&b) { return Err(ApiError::new(422, "file_rejected")); } «c2»
    let key = format!("incoming/{}/{}", user.id, Uuid::new_v4());   // tên file do SERVER đặt «c2»
    let f = app.files.insert(user.id, &key, b.size, "pending_upload").await?; «c2»
    let req = app.s3.put_object().bucket("media").key(&key) «presign»
        .content_type(&b.mime).presigned(ttl_15m()).await?;        // ký cả Content-Type, sống 15 phút «presign,sigCT»
    Ok(Json(json!({ "fileId": f.id, "url": req.uri() }))) «presign»
}

// ✅ Cách 3: multipart upload, mỗi phần một URL, tải tiếp được
async fn start_multipart(State(app): State<App>, user: AuthUser, Json(b): Json<NewFile>) -> ApiResult<Json<Value>> { «mpStart»
    if !check(&b) { return Err(ApiError::new(422, "file_rejected")); } «mpStart»
    let key = format!("incoming/{}/{}", user.id, Uuid::new_v4()); «mpStart»
    let mp = app.s3.create_multipart_upload().bucket("media").key(&key).content_type(&b.mime).send().await?; «mpStart»
    let f = app.files.insert_multipart(user.id, &key, b.size, mp.upload_id().unwrap_or_default()).await?; «mpStart»
    Ok(Json(json!({ "fileId": f.id, "partSize": PART }))) «mpStart»
}

async fn part_url(State(app): State<App>, u: OwnedUpload, Path((_, n)): Path<(i64, i32)>) -> ApiResult<Json<Value>> { «partUrl»
    if n < 1 || n as u64 > u.size.div_ceil(PART) { return Err(ApiError::new(400, "bad_part")); } // không ký thừa «partUrl»
    let req = app.s3.upload_part().bucket("media").key(&u.key).upload_id(&u.upload_id) «partUrl»
        .part_number(n).presigned(ttl_15m()).await?; «partUrl»
    Ok(Json(json!({ "url": req.uri() }))) «partUrl»
}

async fn list_parts(State(app): State<App>, u: OwnedUpload) -> ApiResult<Json<Vec<Value>>> { // resume: S3 đã có phần nào?
    let out = app.s3.list_parts().bucket("media").key(&u.key).upload_id(&u.upload_id).send().await?;
    Ok(Json(out.parts().iter().map(|p| json!({ "n": p.part_number(), "etag": p.e_tag() })).collect()))
}

async fn complete(State(app): State<App>, u: OwnedUpload, Json(parts): Json<Vec<PartDto>>) -> ApiResult<(StatusCode, Json<Value>)> {
    if !u.upload_id.is_empty() { «mpComplete»
        let done = CompletedMultipartUpload::builder().set_parts(Some(parts.into_iter().map(Into::into).collect())).build(); «mpComplete»
        app.s3.complete_multipart_upload().bucket("media").key(&u.key).upload_id(&u.upload_id) «mpComplete»
            .multipart_upload(done).send().await?; // [{ PartNumber, ETag }] «mpComplete»
    } «mpComplete»
    let head = app.s3.head_object().bucket("media").key(&u.key).send().await?; «head»
    if head.content_length() != Some(u.size as i64) { return Err(ApiError::new(422, "size_mismatch")); } «head»
    app.files.update_status(u.id, "uploaded").await?;              // CHƯA dùng được: chờ quét «head»
    Ok((StatusCode::ACCEPTED, Json(json!({ "status": "processing" })))) «head»
}
`,
  },
};

const CLIENT_JS = `// client.js: code trong trình duyệt (<input type="file">)
const f = input.files[0];                                   // trip.mp4, 48 MiB

// Cách 1: form multipart/form-data gửi tới API
const fd = new FormData();
fd.append("file", f);
await fetch("/upload", { method: "POST", body: fd });        // rớt mạng = làm lại từ byte 0

// Cách 2: xin presigned URL rồi PUT thẳng lên S3
const { fileId, url } = await api.post("/uploads", { name: f.name, size: f.size, type: f.type });
await fetch(url, { method: "PUT", body: f, headers: { "Content-Type": f.type } });
await api.post(\`/uploads/\${fileId}/complete\`);

// Cách 3: chia phần 8 MiB, 3 phần song song, tải tiếp khi rớt mạng
async function uploadMultipart(f) {
  const up = loadSaved(f) ?? (await api.post("/uploads/multipart", { name: f.name, size: f.size, type: f.type }));
  save(f, up);                                               // localStorage, khoá = tên + size + lastModified
  const total = Math.ceil(f.size / up.partSize);
  const done = await api.get(\`/uploads/\${up.fileId}/parts\`);   // ListParts: S3 đã có phần nào?
  const todo = range(1, total).filter((n) => !done.some((p) => p.n === n));
  await pool(3, todo, async (n) => {                         // tối đa 3 phần cùng lúc
    const { url } = await api.get(\`/uploads/\${up.fileId}/parts/\${n}/url\`);
    const blob = f.slice((n - 1) * up.partSize, n * up.partSize);
    const r = await retry(() => fetch(url, { method: "PUT", body: blob }));
    done.push({ n, etag: r.headers.get("ETag") });            // CORS phải ExposeHeaders: ETag
  });
  const parts = done.sort((a, b) => a.n - b.n).map((p) => ({ PartNumber: p.n, ETag: p.etag }));
  await api.post(\`/uploads/\${up.fileId}/complete\`, { parts });
  forget(f);
}
`;

const WORKER: CodeFile['variants'] = {
  go: {
    file: 'worker.go',
    source: `// worker.go: S3 ObjectCreated → SQS "media-uploaded" → worker (aws-sdk-go-v2)
func handle(ctx context.Context, msg sqstypes.Message) error { «recv»
	var ev events.S3Event «recv»
	json.Unmarshal([]byte(*msg.Body), &ev) «recv»
	rec := ev.Records[0].S3 «recv»
	key, _ := url.QueryUnescape(rec.Object.Key) // key trong event bị URL-encode «recv»
	file := db.Files.FindByKey(ctx, key) «recv»
	if file == nil || (file.Status != "pending_upload" && file.Status != "uploaded") { «recv»
		return ack(ctx, msg) // trùng / lạ «recv»
	}

	// 1) Đọc 16 byte đầu: loại file THẬT, không tin Content-Type hay đuôi .mp4
	obj, _ := s3c.GetObject(ctx, &s3.GetObjectInput{Bucket: aws.String("media"), Key: &key, Range: aws.String("bytes=0-15")}) «sniff»
	head, _ := io.ReadAll(obj.Body) «sniff»
	kind := sniff(head) // "ftyp" → mp4, FF D8 FF → jpeg «sniff»
	if !slices.Contains(allowed, kind) || rec.Object.Size > MAX { «sniff»
		return reject(ctx, file, msg, "bad_type_or_size")
	}

	// 2) Quét mã độc khi file còn trong vùng cách ly incoming/
	db.Files.SetStatus(ctx, file.ID, "scanning") «scan»
	scan, _ := clamav.ScanS3Object(ctx, "media", key) // tải về /tmp rồi clamdscan «scan»
	if scan.Infected { «scan»
		return reject(ctx, file, msg, "malware") // xoá object, báo user «scan»
	}

	// 3) Việc nặng: thumbnail / transcode, rồi chuyển sang vùng public/
	media.Thumbnail(ctx, key, fmt.Sprintf("thumbs/%d.jpg", file.ID)) «publish»
	s3c.CopyObject(ctx, &s3.CopyObjectInput{Bucket: aws.String("media"), «publish»
		Key: aws.String(strings.Replace(key, "incoming/", "public/", 1)), CopySource: aws.String("media/" + key)}) «publish»
	db.Files.SetStatus(ctx, file.ID, "clean") «publish»
	notify(ctx, file.UserID, M{"fileId": file.ID, "status": "clean"}) // WebSocket / push «publish»
	return ack(ctx, msg) // xoá message khỏi SQS «publish»
}
`,
  },
  node: {
    file: 'worker.ts',
    source: `// worker.ts: S3 ObjectCreated → SQS "media-uploaded" → worker (AWS SDK v3)
async function handle(msg: SqsMessage) { «recv»
  const rec = JSON.parse(msg.Body).Records[0].s3; «recv»
  const key = decodeURIComponent(rec.object.key.replace(/\\+/g, " ")); «recv»
  const file = await db.files.findByKey(key); «recv»
  if (!file || !["pending_upload", "uploaded"].includes(file.status)) return msg.ack(); // trùng / lạ «recv»

  // 1) Đọc 16 byte đầu: loại file THẬT, không tin Content-Type hay đuôi .mp4
  const obj = await s3.send(new GetObjectCommand({ Bucket: "media", Key: key, Range: "bytes=0-15" })); «sniff»
  const kind = sniff(await obj.Body!.transformToByteArray()); // "ftyp" → mp4, FF D8 FF → jpeg «sniff»
  if (!TYPES.includes(kind) || rec.object.size > MAX) return reject(file, msg, "bad_type_or_size"); «sniff»

  // 2) Quét mã độc khi file còn trong vùng cách ly incoming/
  await db.files.update(file.id, { status: "scanning" }); «scan»
  const scan = await clamav.scanS3Object("media", key);       // tải về /tmp rồi clamdscan «scan»
  if (scan.infected) return reject(file, msg, "malware");      // xoá object, báo user «scan»

  // 3) Việc nặng: thumbnail / transcode, rồi chuyển sang vùng public/
  await media.thumbnail(key, \`thumbs/\${file.id}.jpg\`); «publish»
  await s3.send(new CopyObjectCommand({ Bucket: "media", Key: key.replace("incoming/", "public/"), «publish»
    CopySource: \`media/\${key}\` })); «publish»
  await db.files.update(file.id, { status: "clean" }); «publish»
  await notify(file.userId, { fileId: file.id, status: "clean" }); // WebSocket / push «publish»
  await msg.ack();                                             // xoá message khỏi SQS «publish»
}
`,
  },
  java: {
    file: 'MediaWorker.java',
    source: `// MediaWorker.java: S3 ObjectCreated → SQS "media-uploaded" → worker (Spring Cloud AWS + SDK v2)
@SqsListener("media-uploaded") «recv»
void handle(S3EventNotification event) { // return bình thường = ack; ném lỗi = SQS giao lại «recv»
  var rec = event.getRecords().get(0).getS3(); «recv»
  String key = rec.getObject().getUrlDecodedKey(); «recv»
  var file = files.findByKey(key).orElse(null); «recv»
  if (file == null || !Set.of("pending_upload", "uploaded").contains(file.status())) return; // trùng / lạ «recv»

  // 1) Đọc 16 byte đầu: loại file THẬT, không tin Content-Type hay đuôi .mp4
  byte[] head = s3.getObjectAsBytes(b -> b.bucket("media").key(key).range("bytes=0-15")).asByteArray(); «sniff»
  String kind = sniff(head);                         // "ftyp" → mp4, FF D8 FF → jpeg «sniff»
  if (!TYPES.contains(kind) || rec.getObject().getSizeAsLong() > MAX) { reject(file, "bad_type_or_size"); return; } «sniff»

  // 2) Quét mã độc khi file còn trong vùng cách ly incoming/
  files.updateStatus(file.id(), "scanning"); «scan»
  var scan = clamav.scanS3Object("media", key);      // tải về /tmp rồi clamdscan «scan»
  if (scan.infected()) { reject(file, "malware"); return; } // xoá object, báo user «scan»

  // 3) Việc nặng: thumbnail / transcode, rồi chuyển sang vùng public/
  media.thumbnail(key, "thumbs/" + file.id() + ".jpg"); «publish»
  s3.copyObject(b -> b.sourceBucket("media").sourceKey(key) «publish»
      .destinationBucket("media").destinationKey(key.replace("incoming/", "public/"))); «publish»
  files.updateStatus(file.id(), "clean"); «publish»
  notifier.send(file.userId(), Map.of("fileId", file.id(), "status", "clean")); // WebSocket / push «publish»
} // return → Spring Cloud AWS xoá message khỏi SQS «publish»
`,
  },
  csharp: {
    file: 'MediaWorker.cs',
    source: `// MediaWorker.cs: S3 ObjectCreated → SQS "media-uploaded" → worker (AWSSDK.SQS + AWSSDK.S3)
async Task Handle(Message msg, CancellationToken ct) «recv»
{
    var rec = S3EventNotification.ParseJson(msg.Body).Records[0].S3; «recv»
    var key = WebUtility.UrlDecode(rec.Object.Key);      // key trong event bị URL-encode «recv»
    var file = await files.FindByKey(key); «recv»
    if (file is null || file.Status is not ("pending_upload" or "uploaded")) { await Ack(msg, ct); return; } // trùng / lạ «recv»

    // 1) Đọc 16 byte đầu: loại file THẬT, không tin Content-Type hay đuôi .mp4
    using var obj = await s3.GetObjectAsync(new GetObjectRequest { BucketName = "media", Key = key, ByteRange = new ByteRange(0, 15) }, ct); «sniff»
    var head = new byte[16];
    int n = await obj.ResponseStream.ReadAtLeastAsync(head, head.Length, throwOnEndOfStream: false, ct); «sniff»
    var kind = Sniff(head.AsSpan(0, n));                 // "ftyp" → mp4, FF D8 FF → jpeg «sniff»
    if (!TYPES.Contains(kind) || rec.Object.Size > MAX) { await Reject(file, msg, "bad_type_or_size"); return; } «sniff»

    // 2) Quét mã độc khi file còn trong vùng cách ly incoming/
    await files.UpdateStatus(file.Id, "scanning"); «scan»
    var scan = await clamav.ScanS3Object("media", key);  // tải về /tmp rồi clamdscan «scan»
    if (scan.Infected) { await Reject(file, msg, "malware"); return; } // xoá object, báo user «scan»

    // 3) Việc nặng: thumbnail / transcode, rồi chuyển sang vùng public/
    await media.Thumbnail(key, $"thumbs/{file.Id}.jpg"); «publish»
    await s3.CopyObjectAsync("media", key, "media", key.Replace("incoming/", "public/"), ct); «publish»
    await files.UpdateStatus(file.Id, "clean"); «publish»
    await notifier.Send(file.UserId, new { fileId = file.Id, status = "clean" }); // SignalR / push «publish»
    await Ack(msg, ct);                                  // DeleteMessage: xoá khỏi SQS «publish»
}
`,
  },
  rust: {
    file: 'worker.rs',
    source: `// worker.rs: S3 ObjectCreated → SQS "media-uploaded" → worker (aws-sdk-sqs + aws-sdk-s3)
async fn handle(app: &App, msg: Message) -> anyhow::Result<()> { «recv»
    let ev: S3Event = serde_json::from_str(msg.body().unwrap_or_default())?; // aws_lambda_events «recv»
    let obj = &ev.records[0].s3.object; «recv»
    let key = urlencoding::decode(&obj.key.clone().unwrap_or_default().replace('+', " "))?.into_owned(); «recv»
    let file = app.files.find_by_key(&key).await?; «recv»
    let Some(file) = file.filter(|f| ["pending_upload", "uploaded"].contains(&f.status.as_str())) else { «recv»
        return app.ack(&msg).await; // trùng / lạ «recv»
    };

    // 1) Đọc 16 byte đầu: loại file THẬT, không tin Content-Type hay đuôi .mp4
    let out = app.s3.get_object().bucket("media").key(&key).range("bytes=0-15").send().await?; «sniff»
    let kind = sniff(&out.body.collect().await?.into_bytes()); // "ftyp" → mp4, FF D8 FF → jpeg «sniff»
    if !TYPES.contains(&kind) || obj.size.unwrap_or(0) as u64 > MAX { «sniff»
        return app.reject(&file, &msg, "bad_type_or_size").await;
    }

    // 2) Quét mã độc khi file còn trong vùng cách ly incoming/
    app.files.update_status(file.id, "scanning").await?; «scan»
    let scan = app.clamav.scan_s3_object("media", &key).await?; // tải về /tmp rồi clamdscan «scan»
    if scan.infected { return app.reject(&file, &msg, "malware").await; } // xoá object, báo user «scan»

    // 3) Việc nặng: thumbnail / transcode, rồi chuyển sang vùng public/
    app.media.thumbnail(&key, &format!("thumbs/{}.jpg", file.id)).await?; «publish»
    app.s3.copy_object().bucket("media").key(key.replace("incoming/", "public/")) «publish»
        .copy_source(format!("media/{key}")).send().await?; «publish»
    app.files.update_status(file.id, "clean").await?; «publish»
    app.notify(file.user_id, json!({ "fileId": file.id, "status": "clean" })).await?; // WebSocket / push «publish»
    app.ack(&msg).await // xoá message khỏi SQS «publish»
}
`,
  },
};

const SRC: Record<string, string> = { 'client.js': CLIENT_JS };
function at(file: string, ...needles: string[]): string {
  const lines = SRC[file].split('\n');
  const nums = needles.map((n) => {
    const i = lines.findIndex((l) => l.includes(n));
    if (i < 0) throw new Error(`không thấy "${n}" trong ${file}`);
    return i + 1;
  });
  return `${file}:${nums.join(',')}`;
}
function span(file: string, a: string, b: string): string {
  const lines = SRC[file].split('\n');
  const i = lines.findIndex((l) => l.includes(a));
  const j = lines.findIndex((l, k) => k >= i && l.includes(b));
  if (i < 0 || j < 0) throw new Error(`không thấy "${a}".."${b}" trong ${file}`);
  return `${file}:${i + 1}-${j + 1}`;
}
const L = (t: string, tone?: Tone): Line => ({ t, tone });

/* ---------------- Kịch bản ---------------- */

function build(inputs: Record<string, unknown>) {
  const method: Method = inputs.method === 'server' ? 'server' : inputs.method === 'presigned' ? 'presigned' : 'multipart';
  const drop = inputs.drop === true;
  const r = recorder<S>({
    msgs: [],
    parts: [],
    prog: 0,
    progTone: 'app',
    sent: 0,
    wasted: 0,
    api: { busy: 0, queue: 0, ram: '0 MiB', thru: '0', tone: 'muted' },
    file: null,
    fileHl: false,
    card: null,
    clock: '0 s',
    verdict: null,
  });
  const s = r.state;
  let mid = 0;
  const send = (from: Lane, to: Lane, text: string, tone: Tone, lost = false) => s.msgs.push({ id: `m${mid++}`, from, to, text, tone, lost });
  const row = (status: string, tone: Tone): FileRow => ({ id: 'f_91', key: KEY, size: `${SIZE} MiB`, status, tone });
  const setParts = (st: Part['st'], ...ns: number[]) => {
    for (const n of ns) {
      const p = s.parts.find((x) => x.n === n);
      if (p) p.st = st;
    }
  };

  /* ---------- 1. Mở đầu ---------- */
  r.step(
    {
      title: 'Người dùng chọn trip.mp4 (48 MiB) trên điện thoại',
      note: (
        <>
          <p>
            Một video 48 MiB, gửi từ điện thoại đang dùng 4G. Tốc độ <b>tải lên</b> của 4G thường thấp hơn tải xuống nhiều; giả sử ổn định
            khoảng 1,6 MB/s thì mất khoảng <b>30 giây</b>. Trong 30 giây đó người dùng có thể đi vào thang máy, chuyển Wi-Fi, khoá màn hình.
          </p>
          <p>
            Bài này so sánh ba cách đưa file lên. Đang chạy:{' '}
            <b>
              {method === 'server'
                ? 'cách 1, gửi file xuyên qua app server'
                : method === 'presigned'
                  ? 'cách 2, presigned URL, PUT thẳng lên S3'
                  : 'cách 3, multipart upload chia phần, tải tiếp được'}
            </b>
            {drop ? ', và mạng sẽ rớt giữa chừng.' : ', mạng ổn định.'}
          </p>
        </>
      ),
      code: at('client.js', 'const f = input.files[0]'),
      log: log.app(`chọn file trip.mp4, ${SIZE} MiB, type=video/mp4 (trình duyệt đoán theo đuôi)`),
    },
    (s) => {
      s.card = {
        title: 'File người dùng chọn',
        tone: 'app',
        lines: [
          L('name  trip.mp4'),
          L('size  50 331 648 byte (48 MiB)'),
          L('type  video/mp4  ← trình duyệt đoán theo đuôi file', 'dns'),
          L(''),
          L('4G tải lên ≈ 1,6 MB/s → khoảng 30 giây'),
        ],
      };
    },
  );

  /* ================= Cách 1: qua app server ================= */
  if (method === 'server') {
    r.step(
      {
        title: 'POST /upload, body multipart/form-data',
        note: (
          <>
            <p>
              <code>FormData</code> đóng gói file thành body <code>multipart/form-data</code>: các phần ngăn nhau bởi một chuỗi{' '}
              <b>boundary</b>, mỗi phần có header riêng (tên field, tên file, Content-Type) rồi tới byte nhị phân của file. Toàn bộ 48 MiB
              đi trong <b>một</b> request HTTP tới API của bạn.
            </p>
            <p>
              Chú ý: <code>Content-Type: video/mp4</code> trong phần đó do <b>trình duyệt đoán theo đuôi</b> file. Đổi tên virus.exe thành
              trip.mp4 thì nó vẫn ghi video/mp4. Không bao giờ dùng giá trị này để quyết định file có an toàn không.
            </p>
          </>
        ),
        code: span('client.js', 'const fd = new FormData()', 'await fetch("/upload"'),
        log: log.net('→ POST /upload Content-Type: multipart/form-data; boundary=----X9'),
      },
      (s) => {
        send('C', 'A', 'POST /upload (48 MiB)', 'app');
        s.card = {
          title: 'Request trên dây',
          tone: 'app',
          lines: [
            L('POST /upload HTTP/1.1', 'app'),
            L('Content-Type: multipart/form-data; boundary=----X9'),
            L('Content-Length: 50331850'),
            L('------X9', 'dns'),
            L('Content-Disposition: form-data; filename="trip.mp4"'),
            L('Content-Type: video/mp4   ← đoán theo đuôi', 'dns'),
            L('<50 331 648 byte nhị phân…>  ------X9--', 'muted'),
          ],
        };
      },
    );

    r.step(
      {
        title: 'Cửa đầu tiên: giới hạn kích thước body',
        note: (
          <>
            <p>
              Trước khi tới Node, request qua nginx. nginx so <code>Content-Length</code> với <code>client_max_body_size</code>, mặc định chỉ{' '}
              <b>1 MB</b>: file 48 MiB sẽ bị trả <code>413 Request Entity Too Large</code> ngay, kể cả khi code của bạn cho phép. Đây là lỗi
              "upload chạy local được, lên server thì hỏng" kinh điển. Ở đây ta đã nâng lên 2g.
            </p>
            <p>
              Trong app cũng đặt trần body 2 GiB (multer <code>limits.fileSize</code>, Go <code>http.MaxBytesReader</code>, Spring <code>max-file-size</code>…): vượt quá thì ngắt giữa chừng. Phải giới hạn ở{' '}
              <b>mọi tầng</b> (load balancer, nginx, app), nếu không một request 50 GB đủ làm đầy đĩa.
            </p>
          </>
        ),
        code: 'api:@mem',
        log: [log.os('nginx: Content-Length 50331850 ≤ client_max_body_size 2g ✓'), log.app('app: giới hạn body = 2 GiB')],
      },
      (s) => {
        send('A', 'A', 'nginx: body ≤ 2g? ✓', 'kernel');
      },
    );

    r.step(
      {
        title: 'nginx đệm body ra đĩa, rồi mới chuyển cho Node',
        note: (
          <>
            <p>
              Mặc định (<code>proxy_request_buffering on</code>) nginx <b>nhận hết body</b>, ghi ra file tạm trên đĩa khi lớn hơn{' '}
              <code>client_body_buffer_size</code>, rồi mới gửi sang app. Việc này che cho app khỏi client chậm, nhưng nghĩa là có thêm 48 MiB
              nằm trên đĩa máy API cho mỗi upload đang chạy.
            </p>
            <p>
              Với server kiểu <b>một worker mỗi request</b> (gunicorn sync, PHP-FPM, Tomcat thread pool) không có nginx đệm, một worker bị giữ
              suốt 30 giây chỉ để chờ byte từ 4G. App không bị khoá luồng (I/O bất đồng bộ), nhưng vẫn giữ socket, buffer và bộ nhớ trong suốt thời gian đó.
            </p>
          </>
        ),
        code: 'api:@upload1',
        log: log.os('t=10 s nginx: client body → /var/cache/nginx/client_temp/0000012 (16 MiB)'),
      },
      (s) => {
        s.clock = '10 s';
        s.prog = 33;
        s.sent = 16;
        s.api = { busy: 1, queue: 0, ram: '16 MiB (đĩa tạm)', thru: '16 MiB vào', tone: 'kernel' };
        send('C', 'A', '… byte 0–16 MiB', 'app');
      },
    );

    r.step(
      {
        title: 'Đọc multipart vào bộ nhớ: cả file nằm trong RAM',
        note: (
          <>
            <p>
              Đọc multipart vào bộ nhớ (multer <code>memoryStorage()</code>, <code>io.ReadAll</code>, <code>MultipartFile.getBytes()</code>…) gom từng chunk vào
              một mảng byte. Code xử lý chỉ đi tiếp khi file đã về <b>đủ</b>, lúc đó mảng byte giữ nguyên 48 MiB trong heap. 20 người upload cùng lúc là gần 1 GB RAM, container giới hạn 512 MB
              thì bị OOM kill, và mọi request khác trên instance đó chết theo.
            </p>
            <p>
              Đổi sang <code>diskStorage</code> thì chuyển áp lực sang đĩa: file tạm phải dọn, đĩa container nhỏ, và byte bị đọc ghi thêm một
              vòng. Không giải quyết gốc vấn đề: <b>byte của file không cần đi qua app của bạn</b>.
            </p>
          </>
        ),
        code: 'api:@upload1,@ram',
        log: log.warn('t=20 s heap: +32 MiB Buffer (upload f_91 đang về)'),
      },
      (s) => {
        s.clock = '20 s';
        s.prog = 66;
        s.sent = 32;
        s.api = { busy: 1, queue: 0, ram: '32 MiB', thru: '32 MiB vào', tone: 'kernel' };
        send('C', 'A', '… byte 16–32 MiB', 'app');
      },
    );

    if (drop) {
      r.step(
        {
          title: 't = 21 s: rớt mạng ở 70%',
          note: (
            <>
              <p>
                Điện thoại vào thang máy, kết nối TCP chết. Request <code>POST /upload</code> bị huỷ, nginx/app vứt phần body dở dang. Phía
                server <b>không giữ lại gì</b>: một request HTTP là một khối, không có khái niệm "đã nhận được 34 MiB đầu, gửi tiếp đi".
              </p>
              <p>34 MiB đã gửi qua 4G (tiền dữ liệu của người dùng, pin, thời gian) đổ sông đổ biển.</p>
            </>
          ),
          code: at('client.js', 'await fetch("/upload"'),
          log: [log.warn('t=21 s client: TypeError: Failed to fetch (network changed)'), log.os('nginx: client prematurely closed connection, xoá file tạm')],
        },
        (s) => {
          s.clock = '21 s';
          s.prog = 70;
          s.progTone = 'danger';
          s.sent = 34;
          s.wasted = 34;
          s.api = { busy: 0, queue: 0, ram: '0 (đã vứt)', thru: '34 MiB vào, phí', tone: 'danger' };
          send('C', 'A', '… 34 MiB rồi ✗ mất mạng', 'danger', true);
          s.verdict = { text: 'mất 34 MiB đã gửi', tone: 'danger' };
        },
      );
      r.step(
        {
          title: 'Gửi lại từ byte 0',
          note: (
            <p>
              Có mạng lại, app chỉ còn cách gửi lại <b>toàn bộ</b> 48 MiB. Thêm 30 giây nữa, và nếu mạng chập chờn đều đặn mỗi 20 giây thì file
              30 giây <b>không bao giờ</b> lên được. Với file vài GB qua mạng di động, đây là thảm hoạ trải nghiệm.
            </p>
          ),
          code: at('client.js', 'await fetch("/upload"'),
          log: log.net('t=22 s → POST /upload (lần 2, lại từ đầu)'),
        },
        (s) => {
          s.clock = '52 s';
          s.prog = 100;
          s.progTone = 'app';
          s.sent = 82;
          s.api = { busy: 1, queue: 0, ram: '48 MiB', thru: '48 MiB vào', tone: 'kernel' };
          send('C', 'A', 'POST /upload lần 2 (48 MiB)', 'app');
          s.verdict = null;
        },
      );
    } else {
      r.step(
        {
          title: 't = 30 s: nhận đủ 48 MiB, handler mới bắt đầu chạy',
          note: (
            <p>
              Byte cuối cùng về. Chỉ tới lúc này code của bạn mới có trọn file. Suốt 30 giây, instance này giữ 48 MiB bộ nhớ (và một worker
              nếu là mô hình worker-per-request) chỉ để làm <b>ống dẫn</b> giữa điện thoại và S3.
            </p>
          ),
          code: 'api:@ram',
          log: log.app('t=30 s app: đã đọc đủ 50331648 byte vào RAM'),
        },
        (s) => {
          s.clock = '30 s';
          s.prog = 100;
          s.sent = 48;
          s.api = { busy: 1, queue: 0, ram: '48 MiB', thru: '48 MiB vào', tone: 'kernel' };
          send('C', 'A', '… byte 32–48 MiB ✓', 'app');
        },
      );
    }

    r.step(
      {
        title: 'API PutObject lên S3: 48 MiB đi thêm một vòng',
        note: (
          <>
            <p>
              Giờ API mới gửi buffer sang S3. Cùng một file đã đi <b>hai lần</b> qua card mạng của máy API: vào từ client, ra tới S3. Băng thông
              của API (và tiền NAT gateway / egress nếu đi qua đó) tính gấp đôi kích thước file.
            </p>
            <p>Trong lúc này buffer 48 MiB vẫn nằm trong RAM, chỉ được giải phóng sau khi handler xong.</p>
          </>
        ),
        code: 'api:@put1',
        log: log.net(`PUT s3://media/${KEY} (48 MiB) từ API`),
      },
      (s) => {
        s.clock = drop ? '55 s' : '33 s';
        s.api = { busy: 1, queue: 0, ram: '48 MiB', thru: '96 MiB (vào + ra)', tone: 'danger' };
        send('A', 'S', 'PutObject 48 MiB', 'kernel');
        send('S', 'A', '200 ETag', 'ok');
      },
    );

    r.step(
      {
        title: '201 Created, lưu dòng files: uploaded',
        note: (
          <p>
            API ghi một dòng vào bảng <code>files</code> với trạng thái <b>uploaded</b> và trả 201. Tên object trên S3 do <b>server</b> đặt (
            <code>incoming/7/&lt;uuid&gt;</code>), không dùng tên file người dùng gửi: tên kiểu <code>../../etc/passwd</code> hay{' '}
            <code>a.mp4.exe</code> không có cơ hội gây hại.
          </p>
        ),
        code: 'api:@save1',
        log: log.ok('← 201 {key}'),
      },
      (s) => {
        send('A', 'C', '201 Created', 'ok');
        s.file = row('uploaded', 'kernel');
        s.fileHl = true;
        s.api = { busy: 0, queue: 0, ram: '0', thru: '96 MiB (vào + ra)', tone: 'kernel' };
      },
    );

    r.step(
      {
        title: 'Nhân lên: 50 người upload cùng lúc',
        note: (
          <>
            <p>
              Một buổi tối có chương trình khuyến mãi, 50 người cùng đăng video. Mỗi upload giữ 48 MiB RAM trong 30 giây trở lên: tổng{' '}
              <b>2,4 GB</b>. Với 8 worker, 42 request phải xếp hàng, kể cả <code>GET /products</code> chẳng liên quan gì tới upload. p99 của cả
              API tăng vọt, health check timeout, load balancer rút instance ra, tải dồn sang instance khác: sập dây chuyền.
            </p>
            <p>
              Autoscale theo CPU cũng không cứu: CPU gần như rảnh, máy chỉ đang <b>chờ mạng</b>. Cách chữa thật là đưa byte ra khỏi đường đi
              của API. Đổi "Cách upload" sang presigned URL để xem.
            </p>
          </>
        ),
        code: 'api:@mem',
        log: [log.warn('50 upload song song: heap 2.4 GB, 8/8 worker bận, 42 chờ'), log.warn('GET /products p99 = 31 s, health check fail')],
      },
      (s) => {
        s.fileHl = false;
        s.api = { busy: 8, queue: 42, ram: '2.4 GB', thru: '4.8 GB (vào + ra)', tone: 'danger' };
        send('C', 'A', '×50 POST /upload', 'danger');
        send('A', 'A', '8/8 bận, 42 xếp hàng', 'danger');
        s.verdict = { text: 'API thành nút cổ chai', tone: 'danger' };
      },
    );
    r.step(
      {
        title: 'Hạ nhiệt: file vẫn phải qua bước kiểm tra',
        note: (
          <p>
            Dù upload bằng cách nào, file vừa lên vẫn <b>chưa được tin</b>: mới chỉ có Content-Type do trình duyệt đoán. Ta không kiểm loại file
            và quét virus ngay trong request upload (sẽ giữ request thêm vài giây tới vài phút) mà để S3 báo sự kiện cho một worker riêng.
          </p>
        ),
        log: log.app('files f_91: uploaded, chưa hiển thị cho ai'),
      },
      (s) => {
        s.api = { busy: 0, queue: 0, ram: '0', thru: '96 MiB (vào + ra)', tone: 'kernel' };
        s.verdict = null;
      },
    );
  }

  /* ================= Cách 2: presigned PUT ================= */
  if (method === 'presigned') {
    r.step(
      {
        title: 'POST /uploads: chỉ gửi metadata, không gửi file',
        note: (
          <>
            <p>
              Client hỏi API: "tôi muốn tải lên file tên trip.mp4, 50 331 648 byte, video/mp4". Request này chỉ vài trăm byte. API kiểm{' '}
              <b>sơ bộ</b> kích thước và loại khai báo (chặn sớm file 5 GB hay .exe khai thật), tự đặt <b>key</b> trên S3, và ghi dòng{' '}
              <code>files</code> trạng thái <b>pending_upload</b>.
            </p>
            <p>
              Đây chỉ là con số client <b>tự khai</b>: kẻ xấu khai 48 MiB rồi gửi 2 GB, khai video/mp4 rồi gửi file .exe. Kiểm tra thật nằm ở
              sau khi upload xong.
            </p>
          </>
        ),
        code: 'api:@c2',
        log: [log.net('→ POST /uploads {name, size: 50331648, type: video/mp4}'), log.app('check ✓ · INSERT files f_91 pending_upload')],
      },
      (s) => {
        send('C', 'A', 'POST /uploads {size,type}', 'app');
        s.file = row('pending_upload', 'muted');
        s.fileHl = true;
        s.api = { busy: 1, queue: 0, ram: '~1 KB', thru: '~1 KB', tone: 'app' };
      },
    );

    r.step(
      {
        title: 'Server KÝ một URL, không gọi S3 lần nào',
        note: (
          <>
            <p>
              Presigner của AWS SDK (<code>getSignedUrl</code>, <code>PresignPutObject</code>, <code>S3Presigner</code>…) tính chữ ký <b>AWS SigV4</b> ngay trong process: HMAC-SHA256 trên phương thức PUT, bucket, key, thời hạn
              và các header được ký, bằng credential của API (IAM role có quyền <code>s3:PutObject</code> trên <code>incoming/*</code>). Không có
              network call nào tới S3.
            </p>
            <p>
              URL này là một <b>giấy phép tạm</b>: ai cầm nó trong 15 phút đều được PUT đúng object đó, không cần credential AWS. S3 tự kiểm chữ
              ký khi nhận request. <code>X-Amz-SignedHeaders=content-type;host</code>: Content-Type cũng nằm trong chữ ký.
            </p>
          </>
        ),
        code: 'api:@presign',
        log: [log.app('SigV4 sign (cục bộ, ~0.1 ms), expires 900 s'), log.ok('← 200 {fileId: f_91, url}')],
      },
      (s) => {
        send('A', 'C', '200 {fileId, url}', 'ok');
        s.fileHl = false;
        s.api = { busy: 0, queue: 0, ram: '0', thru: '~2 KB', tone: 'ok' };
        s.card = {
          title: 'Presigned URL (rút gọn)',
          tone: 'dns',
          lines: [
            L('PUT https://media.s3.ap-southeast-1.amazonaws.com', 'app'),
            L('  /incoming/7/9b1e2c…', 'app'),
            L('  ?X-Amz-Algorithm=AWS4-HMAC-SHA256'),
            L('  &X-Amz-Credential=ASIA…/20261129/…/s3/aws4_request'),
            L('  &X-Amz-Expires=900          ← sống 15 phút', 'dns'),
            L('  &X-Amz-SignedHeaders=content-type;host', 'dns'),
            L('  &X-Amz-Signature=3f9a…c2    ← HMAC, sửa gì cũng sai', 'net'),
          ],
        };
      },
    );

    r.step(
      {
        title: 'Preflight CORS: S3 có cho trang này PUT không?',
        note: (
          <>
            <p>
              Trang ở <code>https://shop.vn</code> gửi PUT sang domain khác (<code>media.s3…amazonaws.com</code>) kèm header Content-Type, nên
              trình duyệt gửi <code>OPTIONS</code> trước. Bucket phải có quy tắc <b>CORS</b> cho phép origin shop.vn, method PUT, header
              content-type. Thiếu CORS là lỗi số 1 khi chuyển sang presigned URL: curl chạy được, trình duyệt thì không.
            </p>
            <p className="muted">CORS chỉ là luật của trình duyệt, không phải lớp bảo mật: chữ ký mới là thứ chặn người lạ ghi vào bucket.</p>
          </>
        ),
        code: at('client.js', 'await fetch(url, { method: "PUT", body: f'),
        log: [log.net('→ OPTIONS /incoming/7/… Origin: https://shop.vn'), log.ok('← 200 Access-Control-Allow-Methods: PUT')],
      },
      (s) => {
        send('C', 'S', 'OPTIONS (preflight)', 'muted');
        send('S', 'C', '200 CORS: PUT ok', 'ok');
      },
    );

    r.step(
      {
        title: 'PUT 48 MiB thẳng lên S3, API rảnh tay',
        note: (
          <>
            <p>
              Byte của file đi một đường duy nhất: điện thoại → S3. API không nhận byte nào, không tốn RAM, không giữ worker. S3 được thiết kế để
              nuốt băng thông kiểu này ở quy mô rất lớn; 50 hay 5 000 người upload cùng lúc thì API vẫn chỉ phải ký 50 hay 5 000 URL, mỗi cái
              dưới một mili giây.
            </p>
          </>
        ),
        code: at('client.js', 'await fetch(url, { method: "PUT", body: f'),
        log: log.net('t=1 s → PUT media.s3…/incoming/7/… (Content-Type: video/mp4, 48 MiB)'),
      },
      (s) => {
        s.clock = '12 s';
        s.prog = 40;
        s.sent = 19;
        send('C', 'S', 'PUT trip.mp4 (48 MiB)…', 'app');
      },
    );

    r.step(
      {
        title: 'Thanh tiến độ: fetch không báo, XHR thì có',
        note: (
          <p>
            Người dùng cần thấy "40%". <code>fetch</code> không có sự kiện tiến độ cho upload (stream request body chỉ chạy được trên một số trình
            duyệt và bắt buộc HTTP/2). Thực tế người ta dùng <code>XMLHttpRequest</code> với <code>xhr.upload.onprogress</code>, hoặc thư viện
            như Uppy. Code bên trái dùng fetch cho gọn, đó là một chỗ đơn giản hoá.
          </p>
        ),
        code: at('client.js', 'await fetch(url, { method: "PUT", body: f'),
        log: log.app('xhr.upload.onprogress: loaded=33554432 total=50331648 (66%)'),
      },
      (s) => {
        s.clock = '20 s';
        s.prog = 66;
        s.sent = 32;
      },
    );

    if (drop) {
      r.step(
        {
          title: 't = 21 s: rớt mạng ở 70%, S3 không giữ gì',
          note: (
            <>
              <p>
                Kết nối chết giữa chừng. Một <code>PutObject</code> là nguyên tử: hoặc object có đủ, hoặc không có gì. S3 vứt 34 MiB đã nhận,
                không có object nửa vời nào (tốt cho tính đúng đắn), nhưng cũng <b>không có cách nào gửi tiếp</b>.
              </p>
              <p>Presigned URL giải quyết áp lực lên server, nhưng không giải quyết mạng yếu. Đó là việc của multipart upload.</p>
            </>
          ),
          code: at('client.js', 'await fetch(url, { method: "PUT", body: f'),
          log: [log.warn('t=21 s client: network error'), log.os('S3: request body incomplete → huỷ, không tạo object')],
        },
        (s) => {
          s.clock = '21 s';
          s.prog = 70;
          s.progTone = 'danger';
          s.sent = 34;
          s.wasted = 34;
          send('C', 'S', '… 34 MiB ✗ mất mạng', 'danger', true);
          s.verdict = { text: 'mất 34 MiB đã gửi', tone: 'danger' };
        },
      );
      r.step(
        {
          title: 'PUT lại từ đầu (URL còn hạn)',
          note: (
            <p>
              Mạng có lại sau vài giây, URL vẫn còn trong 15 phút nên client PUT lại nguyên file. Nếu quá 15 phút, S3 trả{' '}
              <code>403 Request has expired</code> và client phải xin URL mới. Tổng cộng điện thoại gửi 82 MiB cho một file 48 MiB.
            </p>
          ),
          code: at('client.js', 'await fetch(url, { method: "PUT", body: f'),
          log: [log.net('t=22 s → PUT (lần 2, từ byte 0)'), log.ok('t=52 s ← 200 ETag: "5d41…"')],
        },
        (s) => {
          s.clock = '52 s';
          s.prog = 100;
          s.progTone = 'ok';
          s.sent = 82;
          send('C', 'S', 'PUT lần 2 (48 MiB)', 'app');
          send('S', 'C', '200 ETag "5d41…"', 'ok');
          s.verdict = null;
        },
      );
    } else {
      r.step(
        {
          title: 't = 30 s: S3 trả 200 + ETag',
          note: (
            <p>
              S3 nhận đủ byte, kiểm chữ ký, kiểm Content-Type khớp với lúc ký, lưu object và trả <code>200</code> kèm <code>ETag</code> (với
              PutObject thường là MD5 của nội dung, nhưng đừng dựa vào điều đó: với multipart hay mã hoá KMS thì không phải).
            </p>
          ),
          code: at('client.js', 'await fetch(url, { method: "PUT", body: f'),
          log: log.ok('t=30 s ← 200 ETag: "5d41…"'),
        },
        (s) => {
          s.clock = '30 s';
          s.prog = 100;
          s.progTone = 'ok';
          s.sent = 48;
          send('S', 'C', '200 ETag "5d41…"', 'ok');
        },
      );
    }

    r.step(
      {
        title: 'Thử gian lận: PUT với Content-Type: text/html',
        note: (
          <>
            <p>
              Kẻ xấu lấy được URL của chính mình và thử upload một trang HTML chứa script, hy vọng sau này link file mở ra như một trang web (XSS
              trên domain chứa file). Vì Content-Type nằm trong chữ ký, S3 tính lại chữ ký thấy không khớp:{' '}
              <code>403 SignatureDoesNotMatch</code>.
            </p>
            <p>
              Còn <b>kích thước</b> thì presigned PUT không chặn chắc chắn được. Muốn S3 tự từ chối file quá lớn, dùng <b>presigned POST</b> với
              policy <code>content-length-range</code> (xem tab Giải thích). Dù sao vẫn phải kiểm lại sau upload.
            </p>
          </>
        ),
        code: 'api:@sigCT',
        log: [log.warn('→ PUT … Content-Type: text/html'), log.ok('← 403 SignatureDoesNotMatch')],
      },
      (s) => {
        send('C', 'S', 'PUT text/html ?!', 'danger');
        send('S', 'C', '403 SignatureDoesNotMatch', 'ok');
      },
    );

    r.step(
      {
        title: 'POST /complete: server tự HeadObject, không tin client',
        note: (
          <>
            <p>
              Client báo "xong rồi". Server không tin lời: nó gọi <code>HeadObject</code> để xem object <b>có thật</b> và{' '}
              <code>ContentLength</code> đúng 50 331 648 byte như đã khai. Lệch thì 422 và xoá object. Khớp thì chuyển dòng files sang{' '}
              <b>uploaded</b>, trả <code>202 Accepted</code>: đã nhận, còn đang xử lý.
            </p>
            <p className="muted">
              Nếu client đóng tab trước khi gọi /complete, sự kiện từ S3 (bước sau) vẫn tới worker, nên không có file nào bị "kẹt" vì thiếu lời
              gọi này.
            </p>
          </>
        ),
        code: 'api:@head',
        log: [log.net('→ POST /uploads/f_91/complete'), log.app('HeadObject → ContentLength 50331648 ✓'), log.ok('← 202 processing')],
      },
      (s) => {
        send('C', 'A', 'POST /complete', 'app');
        send('A', 'S', 'HeadObject', 'kernel');
        send('S', 'A', '50331648 byte ✓', 'ok');
        send('A', 'C', '202 processing', 'ok');
        s.file = row('uploaded', 'kernel');
        s.fileHl = true;
        s.api = { busy: 0, queue: 0, ram: '0', thru: '~3 KB', tone: 'ok' };
      },
    );

    r.step(
      {
        title: 'URL bị lộ thì sao? Hạn ngắn, key duy nhất',
        note: (
          <p>
            Presigned URL là <b>bearer capability</b>: lọt vào log, analytics hay bị chia sẻ thì người khác ghi đè được object trong thời hạn
            còn lại. Vì vậy: hạn ngắn (vài phút), mỗi upload một key ngẫu nhiên mới, không log nguyên URL có chữ ký, và worker chỉ tin object
            sau khi đã kiểm. Hết 15 phút, cùng URL đó trả <code>403 Request has expired</code>.
          </p>
        ),
        log: log.warn('t=16 phút → PUT url cũ → 403 AccessDenied: Request has expired'),
      },
      (s) => {
        s.fileHl = false;
        send('C', 'S', 'PUT (URL đã 16 phút)', 'muted');
        send('S', 'C', '403 expired', 'danger');
      },
    );
  }

  /* ================= Cách 3: multipart ================= */
  if (method === 'multipart') {
    r.step(
      {
        title: 'CreateMultipartUpload: S3 cấp UploadId',
        note: (
          <>
            <p>
              Client khai metadata như cách 2. API kiểm sơ bộ, rồi gọi <code>CreateMultipartUpload</code>: S3 mở một "phiên upload" và trả{' '}
              <b>UploadId</b>. API lưu UploadId vào dòng <code>files</code> và báo client chia file thành phần <b>8 MiB</b>: 48 MiB = 6 phần.
            </p>
            <p className="muted">
              Giới hạn của S3: mỗi phần từ 5 MiB tới 5 GiB (riêng phần cuối được nhỏ hơn 5 MiB), tối đa 10 000 phần. File 48 MiB thật ra PUT
              một lần là đủ; bài dùng file nhỏ cho dễ nhìn, multipart đáng giá khi file từ khoảng 100 MB trở lên hoặc mạng yếu.
            </p>
          </>
        ),
        code: 'api:@mpStart',
        log: [log.net('→ POST /uploads/multipart {size, type}'), log.app('S3 CreateMultipartUpload → UploadId "VXBsb2Fk…"'), log.ok('← 200 {fileId: f_91, partSize: 8 MiB}')],
      },
      (s) => {
        send('C', 'A', 'POST /uploads/multipart', 'app');
        send('A', 'S', 'CreateMultipartUpload', 'kernel');
        send('S', 'A', 'UploadId VXBs…', 'ok');
        send('A', 'C', '{fileId, partSize 8 MiB}', 'ok');
        s.parts = [1, 2, 3, 4, 5, 6].map((n) => ({ n, st: 'todo' as const }));
        s.file = row('pending_upload', 'muted');
        s.fileHl = true;
        s.api = { busy: 0, queue: 0, ram: '0', thru: '~1 KB', tone: 'ok' };
        s.card = {
          title: 'Kế hoạch chia phần',
          tone: 'dns',
          lines: [
            L('UploadId  VXBsb2FkSWQ…  (lưu trong files.upload_id)', 'dns'),
            L('partSize  8 MiB → ceil(48 / 8) = 6 phần'),
            L('P1  byte        0 –  8 388 607'),
            L('P2  byte  8 388 608 – 16 777 215'),
            L('…'),
            L('P6  byte 41 943 040 – 50 331 647'),
            L('client lưu {fileId, partSize} vào localStorage', 'app'),
          ],
        };
      },
    );

    r.step(
      {
        title: 'Hỏi trước: S3 đã có phần nào chưa? (ListParts)',
        note: (
          <p>
            Trước khi gửi, client luôn hỏi <code>GET /uploads/f_91/parts</code>, API gọi <code>ListParts</code>. Lần đầu danh sách rỗng. Nghe có vẻ
            thừa, nhưng chính dòng code này làm cho việc <b>tải tiếp</b> trở nên miễn phí: cùng một hàm chạy lần đầu hay chạy lại sau khi rớt
            mạng đều đúng.
          </p>
        ),
        code: span('client.js', 'const done = await api.get', 'const todo = range(1, total)'),
        log: [log.app('ListParts(UploadId) → []'), log.app('todo = [1, 2, 3, 4, 5, 6]')],
      },
      (s) => {
        s.fileHl = false;
        send('C', 'A', 'GET /parts', 'app');
        send('A', 'S', 'ListParts', 'kernel');
        send('S', 'A', '[] (chưa có)', 'muted');
      },
    );

    r.step(
      {
        title: 'Xin URL ký riêng cho P1, P2, P3',
        note: (
          <>
            <p>
              Mỗi phần cần một presigned URL riêng cho <code>UploadPart</code>, gắn chặt với <b>UploadId</b> và <b>PartNumber</b>. API từ chối ký
              số phần lớn hơn <code>ceil(size / PART)</code> = 6, để client không tự ý đẩy thêm phần.
            </p>
            <p className="muted">Bản thật thường ký luôn một lô URL trong một request để bớt round-trip; ở đây tách ra cho dễ theo dõi.</p>
          </>
        ),
        code: 'api:@partUrl',
        log: log.app('sign UploadPart n=1,2,3 (expires 900 s)'),
      },
      (s) => {
        send('C', 'A', 'GET url P1, P2, P3', 'app');
        send('A', 'C', '3 URL đã ký', 'ok');
      },
    );

    r.step(
      {
        title: 'PUT P1–P3 song song thẳng lên S3',
        note: (
          <p>
            <code>f.slice()</code> cắt Blob mà không đọc cả file vào RAM. Client chạy tối đa 3 PUT cùng lúc. Song song không làm đường 4G rộng ra,
            nhưng che được độ trễ giữa các phần và tận dụng tốt hơn đường truyền có RTT cao. Mỗi phần là một request độc lập: hỏng phần nào chỉ
            gửi lại phần đó.
          </p>
        ),
        code: span('client.js', 'await pool(3, todo', 'const r = await retry('),
        log: log.net('→ PUT …?partNumber=1&uploadId=VXBs… (8 MiB) ×3 song song'),
      },
      (s) => {
        s.clock = '5 s';
        setParts('up', 1, 2, 3);
        s.sent = 8;
        send('C', 'S', 'PUT P1 · P2 · P3', 'app');
      },
    );

    r.step(
      {
        title: 'S3 trả ETag cho từng phần',
        note: (
          <>
            <p>
              Mỗi phần xong, S3 trả <code>200</code> với header <b>ETag</b>, "biên nhận" của phần đó. Client phải giữ ETag để lúc cuối báo S3 ghép
              những phần nào. Trình duyệt chỉ cho JS đọc header này nếu CORS của bucket có <code>ExposeHeaders: ["ETag"]</code>: thiếu dòng đó,{' '}
              <code>r.headers.get("ETag")</code> trả <code>null</code> và bước ghép thất bại.
            </p>
            <p>Các phần đã lên S3 được lưu bền vững ngay, dù chưa thành object nhìn thấy được.</p>
          </>
        ),
        code: at('client.js', 'done.push({ n, etag'),
        log: log.ok('t=15 s ← 200 ETag P1 "a1f0…", P2 "7c2e…", P3 "e93b…"'),
      },
      (s) => {
        s.clock = '15 s';
        setParts('ok', 1, 2, 3);
        s.prog = 50;
        s.sent = 24;
        send('S', 'C', 'ETag P1, P2, P3', 'ok');
        s.card = {
          title: 'Biên nhận các phần (client giữ)',
          tone: 'ok',
          lines: [L('P1  ETag "a1f0…"', 'ok'), L('P2  ETag "7c2e…"', 'ok'), L('P3  ETag "e93b…"', 'ok'), L('P4–P6  chưa gửi', 'muted')],
        };
      },
    );

    r.step(
      {
        title: 'Xin URL và PUT P4–P6',
        note: <p>Lô tiếp theo: client xin URL cho P4, P5, P6 rồi gửi song song như trước.</p>,
        code: span('client.js', 'const { url } = await api.get', 'const r = await retry('),
        log: log.net('→ PUT P4, P5, P6 (8 MiB mỗi phần)'),
      },
      (s) => {
        s.clock = '16 s';
        setParts('up', 4, 5, 6);
        send('C', 'A', 'GET url P4, P5, P6', 'app');
        send('A', 'C', '3 URL đã ký', 'ok');
        send('C', 'S', 'PUT P4 · P5 · P6', 'app');
      },
    );

    if (drop) {
      r.step(
        {
          title: 't = 22 s: rớt mạng, P4–P6 mới đi được một nửa',
          note: (
            <>
              <p>
                Vào thang máy. Ba PUT đang chạy đều hỏng (mỗi phần đi được khoảng 4 MiB). Như cách 2, S3 vứt phần dở dang: P4–P6 coi như chưa có.
                Nhưng <b>P1–P3 vẫn nằm an toàn trên S3</b>, gắn với UploadId.
              </p>
              <p>Người dùng tắt app, lát sau mở lại. Mọi biến trong bộ nhớ đã mất; chỉ còn localStorage giữ fileId.</p>
            </>
          ),
          code: at('client.js', 'const r = await retry('),
          log: [log.warn('t=22 s PUT P4/P5/P6: network error'), log.os('S3: 3 phần dở dang bị huỷ; P1–P3 vẫn còn')],
        },
        (s) => {
          s.clock = '22 s';
          setParts('lost', 4, 5, 6);
          s.progTone = 'danger';
          s.sent = 36;
          s.wasted = 12;
          send('C', 'S', '… P4–P6 ✗ mất mạng', 'danger', true);
          s.verdict = { text: 'P4–P6 hỏng, P1–P3 còn', tone: 'danger' };
          s.card = {
            title: 'S3 đang giữ cho UploadId VXBs…',
            tone: 'danger',
            lines: [L('P1  8 MiB  ETag "a1f0…"', 'ok'), L('P2  8 MiB  ETag "7c2e…"', 'ok'), L('P3  8 MiB  ETag "e93b…"', 'ok'), L('P4, P5, P6  (huỷ, mỗi phần mất ~4 MiB)', 'danger')],
          };
        },
      );

      r.step(
        {
          title: 'Mở lại app: loadSaved + ListParts',
          note: (
            <>
              <p>
                Có mạng lại. <code>loadSaved(f)</code> tìm thấy upload dở dang của đúng file này (khoá theo tên + kích thước + lastModified).
                Client chạy lại <b>cùng hàm</b>: hỏi ListParts, S3 trả về P1, P2, P3 kèm ETag. <code>todo</code> chỉ còn [4, 5, 6].
              </p>
              <p>
                S3 chính là nguồn sự thật về phần nào đã lên. Client không cần tự nhớ tiến độ chính xác, cũng không cần server ghi lại từng phần.
              </p>
            </>
          ),
          code: span('client.js', 'const up = loadSaved(f)', 'const todo = range(1, total)'),
          log: [log.app('loadSaved → f_91 (UploadId VXBs…)'), log.app('ListParts → [1, 2, 3]'), log.app('todo = [4, 5, 6]')],
        },
        (s) => {
          s.clock = '40 s';
          s.progTone = 'app';
          send('C', 'A', 'GET /parts', 'app');
          send('A', 'S', 'ListParts', 'kernel');
          send('S', 'A', 'P1, P2, P3 + ETag', 'ok');
          send('A', 'C', 'đã có [1, 2, 3]', 'ok');
          s.verdict = null;
          s.card = {
            title: 'ListParts trả về',
            tone: 'ok',
            lines: [L('[{ n: 1, etag: "a1f0…" },', 'ok'), L(' { n: 2, etag: "7c2e…" },', 'ok'), L(' { n: 3, etag: "e93b…" }]', 'ok'), L('todo = [4, 5, 6]  → chỉ gửi 24 MiB', 'app')],
          };
        },
      );

      r.step(
        {
          title: 'Chỉ gửi lại P4–P6 (24 MiB)',
          note: (
            <p>
              Xin URL mới cho P4–P6 rồi PUT. Lần này trót lọt. Tổng dữ liệu điện thoại gửi: 24 + 12 (phí) + 24 = <b>60 MiB</b>, so với 82 MiB khi
              phải gửi lại từ đầu. Với file 4 GB rớt mạng ở 90%, khác biệt là gửi thêm 400 MB hay 4 GB.
            </p>
          ),
          code: span('client.js', 'const { url } = await api.get', 'done.push({ n, etag'),
          log: [log.net('→ PUT P4, P5, P6'), log.ok('t=55 s ← ETag P4 "0b6d…", P5 "c4a1…", P6 "58f2…"')],
        },
        (s) => {
          s.clock = '55 s';
          setParts('ok', 4, 5, 6);
          s.prog = 100;
          s.progTone = 'ok';
          s.sent = 60;
          send('C', 'A', 'GET url P4–P6', 'app');
          send('C', 'S', 'PUT P4 · P5 · P6', 'app');
          send('S', 'C', 'ETag P4, P5, P6', 'ok');
        },
      );
    } else {
      r.step(
        {
          title: 't = 30 s: P4–P6 xong, đủ 6 ETag',
          note: (
            <p>
              Mạng ổn định, ba phần cuối lên trót lọt. Client có đủ 6 ETag. Nếu một phần lỗi (timeout, 5xx), <code>retry</code> chỉ gửi lại{' '}
              <b>phần đó</b>, 8 MiB, không phải cả file. Bật "Rớt mạng giữa chừng" để xem tải tiếp sau khi đóng app.
            </p>
          ),
          code: at('client.js', 'done.push({ n, etag'),
          log: log.ok('t=30 s ← ETag P4 "0b6d…", P5 "c4a1…", P6 "58f2…"'),
        },
        (s) => {
          s.clock = '30 s';
          setParts('ok', 4, 5, 6);
          s.prog = 100;
          s.progTone = 'ok';
          s.sent = 48;
          send('S', 'C', 'ETag P4, P5, P6', 'ok');
        },
      );
    }

    r.step(
      {
        title: 'CompleteMultipartUpload: S3 ghép 6 phần',
        note: (
          <>
            <p>
              Client gửi danh sách <code>[{'{ PartNumber, ETag }'}]</code> sắp theo thứ tự tăng dần. API gọi{' '}
              <code>CompleteMultipartUpload</code>: S3 ghép các phần <b>ngay bên trong S3</b>, không byte nào đi qua mạng nữa. Object{' '}
              <code>{KEY}</code> xuất hiện, ETag dạng <code>"…-6"</code> (hậu tố là số phần, không phải MD5 cả file).
            </p>
            <p>ETag sai hay thiếu một phần → <code>InvalidPart</code>; các phần đã upload nhưng không có trong danh sách sẽ bị bỏ.</p>
          </>
        ),
        code: 'api:@mpComplete',
        log: [log.net('→ POST /uploads/f_91/complete {parts: 6}'), log.ok('S3 CompleteMultipartUpload → ETag "9c3e…-6"')],
      },
      (s) => {
        send('C', 'A', 'POST /complete {6 ETag}', 'app');
        send('A', 'S', 'CompleteMultipartUpload', 'kernel');
        send('S', 'A', '200 ETag "9c3e…-6"', 'ok');
        s.card = {
          title: 'MultipartUpload.Parts',
          tone: 'dns',
          lines: [
            L('[{ PartNumber: 1, ETag: "a1f0…" },'),
            L(' { PartNumber: 2, ETag: "7c2e…" }, …'),
            L(' { PartNumber: 6, ETag: "58f2…" }]'),
            L('→ object incoming/7/9b1e2c…  48 MiB', 'ok'),
            L('→ ETag "9c3e…-6"  (6 = số phần)', 'ok'),
          ],
        };
      },
    );

    r.step(
      {
        title: 'HeadObject kiểm size, files: uploaded, 202',
        note: (
          <p>
            Như cách 2, server tự <code>HeadObject</code> để kiểm kích thước thật thay vì tin client. Đặc biệt quan trọng với multipart: mỗi phần
            được phép tới 5 GiB, nên giới hạn số phần không đủ để giới hạn kích thước. Khớp 50 331 648 byte: trạng thái <b>uploaded</b>, trả 202.
          </p>
        ),
        code: 'api:@head',
        log: [log.app('HeadObject → 50331648 ✓'), log.ok('← 202 processing')],
      },
      (s) => {
        send('A', 'S', 'HeadObject', 'kernel');
        send('S', 'A', '50331648 byte ✓', 'ok');
        send('A', 'C', '202 processing', 'ok');
        s.file = row('uploaded', 'kernel');
        s.fileHl = true;
      },
    );

    r.step(
      {
        title: 'Upload bỏ dở: các phần nằm đó và tính tiền',
        note: (
          <>
            <p>
              Nếu người dùng không bao giờ quay lại, P1–P3 vẫn nằm trên S3: <b>không thấy</b> khi <code>aws s3 ls</code>, nhưng vẫn tính tiền lưu
              trữ, mãi mãi. Hệ thống chạy vài năm có thể tích hàng TB "rác vô hình".
            </p>
            <p>
              Chữa: lifecycle rule <code>AbortIncompleteMultipartUpload</code> sau 7 ngày (S3 tự huỷ và xoá các phần), cộng một job dọn dòng{' '}
              <code>files</code> kẹt ở pending_upload.
            </p>
          </>
        ),
        log: log.app('lifecycle: AbortIncompleteMultipartUpload DaysAfterInitiation=7'),
      },
      (s) => {
        s.fileHl = false;
        s.card = {
          title: 'Lifecycle rule của bucket media',
          tone: 'kernel',
          lines: [
            L('{ "Rules": [{ "ID": "abort-mpu-7d",'),
            L('    "Status": "Enabled",'),
            L('    "Filter": { "Prefix": "incoming/" },'),
            L('    "AbortIncompleteMultipartUpload":', 'kernel'),
            L('      { "DaysAfterInitiation": 7 } }] }', 'kernel'),
          ],
        };
      },
    );
  }

  /* ================= Phần chung: xử lý sau upload ================= */
  r.step(
    {
      title: 'S3 bắn sự kiện ObjectCreated → hàng đợi SQS',
      note: (
        <>
          <p>
            Bucket được cấu hình gửi thông báo <code>s3:ObjectCreated:*</code> cho prefix <code>incoming/</code> vào queue{' '}
            <code>media-uploaded</code> (sự kiện là{' '}
            <code>{method === 'multipart' ? 'CompleteMultipartUpload' : 'Put'}</code>). Xử lý được tách khỏi request upload: người dùng không phải
            chờ quét virus, và worker chết thì message vẫn nằm trong queue chờ worker khác.
          </p>
          <p>
            Thông báo của S3 là <b>at-least-once</b>: có thể tới trùng, và không đảm bảo thứ tự. Worker phải idempotent: kiểm trạng thái trong DB
            trước khi làm (bài <a href="#/lesson/message-queue">Message queue</a>).
          </p>
        </>
      ),
      code: 'worker:@recv',
      log: [log.os(`S3 event ObjectCreated:${method === 'multipart' ? 'CompleteMultipartUpload' : 'Put'} → SQS media-uploaded`), log.app('worker: nhận message, files f_91 = uploaded → xử lý')],
    },
    (s) => {
      s.fileHl = false;
      s.verdict = null;
      send('S', 'W', 'ObjectCreated → SQS', 'dns');
      s.card = {
        title: 'Message trong SQS (rút gọn)',
        tone: 'dns',
        lines: [
          L('{ "Records": [{', 'dns'),
          L(`    "eventName": "ObjectCreated:${method === 'multipart' ? 'CompleteMultipartUpload' : 'Put'}",`, 'dns'),
          L('    "s3": { "bucket": { "name": "media" },'),
          L('            "object": { "key": "incoming/7/9b1e2c…",'),
          L('                        "size": 50331648 } } }] }'),
        ],
      };
    },
  );

  r.step(
    {
      title: 'Worker đọc 16 byte đầu: magic bytes',
      note: (
        <>
          <p>
            Loại file thật nằm ở <b>nội dung</b>, không ở đuôi tên hay Content-Type. Worker GET với <code>Range: bytes=0-15</code> (chỉ 16 byte,
            không tải cả file) và so "chữ ký" đầu file: MP4 có <code>ftyp</code> ở byte 4–7, JPEG bắt đầu <code>FF D8 FF</code>, PNG{' '}
            <code>89 50 4E 47</code>, file chạy Windows bắt đầu <code>4D 5A</code> ("MZ").
          </p>
          <p>Ở đây thấy <code>ftyp isom</code>: đúng là MP4. Kích thước 50 331 648 ≤ 2 GiB. Qua.</p>
        </>
      ),
      code: 'worker:@sniff',
      log: [log.app('GET Range bytes=0-15 → 00 00 00 20 66 74 79 70 69 73 6F 6D …'), log.ok('sniff → video/mp4 ✓, size ✓')],
    },
    (s) => {
      send('W', 'S', 'GET Range 0-15', 'kernel');
      send('S', 'W', '16 byte', 'ok');
      s.card = {
        title: '16 byte đầu của object',
        tone: 'ok',
        lines: [
          L('00 00 00 20 66 74 79 70 69 73 6F 6D 00 00 02 00', 'ok'),
          L('.  .  .  .  f  t  y  p  i  s  o  m  → MP4 ✓', 'ok'),
          L(''),
          L('nếu là virus.exe đổi tên thành trip.mp4:', 'muted'),
          L('4D 5A 90 00 …  "MZ"  → reject("bad_type")', 'danger'),
        ],
      };
    },
  );

  r.step(
    {
      title: 'Quét mã độc trong vùng cách ly incoming/',
      note: (
        <p>
          Trạng thái chuyển sang <b>scanning</b>. Worker tải object về đĩa tạm và cho <code>clamd</code> quét (hoặc dùng dịch vụ quét có sẵn của
          nhà cung cấp cloud). Trong lúc đó file nằm ở prefix <code>incoming/</code>, nơi không có quyền đọc công khai và không có CDN nào trỏ
          tới: chưa ai tải được file chưa kiểm. File nhiễm thì xoá object, đánh dấu <b>rejected</b>, báo người dùng.
        </p>
      ),
      code: 'worker:@scan',
      log: [log.app('files f_91 → scanning'), log.ok('clamdscan: OK (không phát hiện mã độc)')],
    },
    (s) => {
      s.file = row('scanning', 'dns');
      s.fileHl = true;
      send('W', 'W', 'clamdscan… OK', 'ok');
    },
  );

  r.step(
    {
      title: 'Thumbnail, chuyển sang public/, trạng thái clean',
      note: (
        <>
          <p>
            Worker tạo thumbnail (video thì thường đẩy tiếp sang hàng đợi transcode riêng vì tốn vài phút CPU), copy object sang prefix{' '}
            <code>public/</code> (phục vụ qua CDN, bài <a href="#/lesson/cdn">CDN</a>), cập nhật <b>clean</b> và báo cho app qua WebSocket/push.
            Chỉ lúc này file mới được hiển thị cho người khác.
          </p>
          <p>Cuối cùng mới <code>ack</code> message. Worker chết trước dòng này thì SQS giao lại message, và việc làm lại vẫn an toàn.</p>
        </>
      ),
      code: 'worker:@publish',
      log: [log.app('thumbs/f_91.jpg ✓ · CopyObject → public/7/9b1e2c…'), log.ok('files f_91 → clean · notify user 7')],
    },
    (s) => {
      send('W', 'S', 'thumbnail + copy public/', 'kernel');
      send('W', 'C', 'push: f_91 sẵn sàng', 'ok');
      s.file = row('clean', 'ok');
      s.verdict = { text: 'file sạch, đã sẵn sàng', tone: 'ok' };
      s.card = {
        title: 'Vòng đời một file',
        tone: 'ok',
        lines: [
          L('pending_upload → uploaded → scanning → clean', 'ok'),
          L('                                     ↘ rejected', 'danger'),
          L(''),
          L('incoming/  riêng tư, chưa kiểm, xoá sau 1 ngày'),
          L('public/    đã kiểm, phục vụ qua CDN', 'ok'),
        ],
      };
    },
  );

  const sumText: Record<Method, string> = {
    server:
      'Đi qua app server: đơn giản, nhưng mỗi upload giữ RAM/đĩa và kết nối suốt thời gian truyền, byte đi qua API hai lần, rớt mạng là làm lại từ đầu.',
    presigned:
      'Presigned URL: API chỉ ký (dưới 1 ms), byte đi thẳng điện thoại → S3. Kiểm tra thật (size, magic bytes, virus) làm sau upload. Nhưng một PUT vẫn không tải tiếp được.',
    multipart:
      'Multipart + presigned: mỗi phần một URL, S3 giữ các phần đã lên, ListParts cho biết cần gửi tiếp phần nào. Nhớ CORS ExposeHeaders ETag và lifecycle dọn upload bỏ dở.',
  };
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>{sumText[method]}</p>
          <p>
            Thử đổi <b>Cách upload</b> và bật/tắt <b>Rớt mạng giữa chừng</b> để so sánh số MiB điện thoại phải gửi và tải trên API. Quy tắc
            chung: byte lớn không đi qua app server; mọi thứ client khai (tên, size, type) chỉ là gợi ý, server kiểm lại sau khi file đã nằm
            trên storage.
          </p>
        </>
      ),
      log: log.ok(`xong: điện thoại đã gửi ${s.sent} MiB cho file ${SIZE} MiB`),
    },
    (s) => {
      s.fileHl = false;
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const LX: Record<Lane, number> = { C: 72, A: 214, S: 356, W: 482 };
const TOP = 96;
const ROW = 30;
const WIN = 12;
const mono11: CSSProperties = { fontFamily: 'var(--mono)', fontSize: 11, lineHeight: '16px', whiteSpace: 'pre', overflow: 'hidden' };

const PART_TONE: Record<Part['st'], Tone> = { todo: 'muted', up: 'app', ok: 'ok', lost: 'danger' };
const PART_MARK: Record<Part['st'], string> = { todo: '', up: ' …', ok: ' ✓', lost: ' ✗' };

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const method = inputs.method === 'server' ? 'server' : inputs.method === 'presigned' ? 'presigned' : 'multipart';
  const vis = s.msgs.slice(-WIN);
  const last = s.msgs[s.msgs.length - 1]?.id;
  const heads: { lane: Lane; title: string; sub: string; tone: Tone }[] = [
    { lane: 'C', title: 'Trình duyệt', sub: 'điện thoại, 4G', tone: 'app' },
    { lane: 'A', title: 'API server', sub: 'nginx + Node', tone: 'kernel' },
    { lane: 'S', title: 'S3 bucket', sub: 'media', tone: 'net' },
    { lane: 'W', title: 'SQS + worker', sub: 'quét, thumbnail', tone: 'dns' },
  ];
  const methodText = method === 'server' ? 'cách 1: qua app server' : method === 'presigned' ? 'cách 2: presigned PUT' : 'cách 3: multipart';
  const sentText = `điện thoại đã gửi: ${s.sent} MiB${s.wasted ? ` (phí ${s.wasted})` : ''}`;
  const cell: CSSProperties = { padding: '2px 8px', whiteSpace: 'nowrap' };
  const bar = (pct: number, tone: Tone) => (
    <div style={{ height: 10, width: 120, border: '1px solid var(--line-2)', borderRadius: 5, overflow: 'hidden', display: 'inline-block', verticalAlign: 'middle' }}>
      <div style={{ height: '100%', width: `${Math.min(100, pct)}%`, background: `var(--c-${tone})` }} />
    </div>
  );
  return (
    <Stage label="Upload file: qua server, presigned URL, multipart">
      {heads.map((h) => (
        <g key={h.lane}>
          <Box x={LX[h.lane] - 58} y={14} w={116} h={50} title={h.title} sub={h.sub} tone={h.tone} />
          <line x1={LX[h.lane]} x2={LX[h.lane]} y1={66} y2={462} style={{ stroke: 'var(--line-2)', strokeDasharray: '4 5' }} />
        </g>
      ))}

      {vis.map((m, i) => {
        const y = TOP + i * ROW;
        if (m.from === m.to) {
          const right = m.from !== 'W';
          return (
            <Mover key={m.id} x={0} y={y}>
              <circle cx={LX[m.from]} cy={8} r={4} className={`tone-${m.tone}`} style={{ fill: 'var(--tone)' }} />
              <text x={LX[m.from] + (right ? 10 : -10)} y={13} textAnchor={right ? 'start' : 'end'} className={`label tone-${m.tone} tone-text`} fontSize={13}>
                {m.text}
              </text>
            </Mover>
          );
        }
        const dir = LX[m.to] > LX[m.from] ? 1 : -1;
        return (
          <Mover key={m.id} x={0} y={y}>
            <Wire from={[LX[m.from] + dir * 4, 2]} to={[LX[m.to] - dir * 4, 14]} arrow="end" tone={m.tone} label={m.text} dashed={m.lost} active={m.id === last} />
          </Mover>
        );
      })}

      {/* Tiến độ upload */}
      <Box
        x={556}
        y={14}
        w={384}
        h={104}
        title={method === 'multipart' ? 'trip.mp4 · 48 MiB = 6 phần × 8 MiB' : 'trip.mp4 · 48 MiB · một request'}
        sub={method === 'server' ? 'điện thoại → API → S3' : 'điện thoại → S3 (không qua API)'}
        tone={s.progTone === 'danger' ? 'danger' : 'app'}
      >
        {method === 'multipart' ? (
          s.parts.length ? (
            <Slots x={14} y={48} slotW={54} slotH={26} items={s.parts.map((p) => ({ id: `p${p.n}`, text: `P${p.n}${PART_MARK[p.st]}`, tone: PART_TONE[p.st] }))} />
          ) : (
            <text x={14} y={66} className="label tone-muted tone-text" fontSize={13}>
              (chưa chia phần)
            </text>
          )
        ) : (
          <g>
            <rect x={14} y={50} width={356} height={22} rx={6} style={{ fill: 'none', stroke: 'var(--line-2)' }} />
            <rect x={14} y={50} width={(356 * s.prog) / 100} height={22} rx={6} className={`tone-${s.progTone}`} style={{ fill: 'var(--tone)', opacity: 0.45 }} />
            <text x={192} y={66} textAnchor="middle" className="label" fontSize={13}>
              {s.prog}%
            </text>
          </g>
        )}
        <text x={14} y={94} className="label" fontSize={13}>
          {sentText}
        </text>
      </Box>

      {/* Tài nguyên API */}
      <Html x={556} y={126} w={384} h={98}>
        <div className={`minitable tone-${s.api.tone}`} style={{ height: '100%' }}>
          <div className="minitable-title">API server đang gánh gì cho upload?</div>
          <table>
            <tbody>
              <tr>
                <td style={cell}>worker bận</td>
                <td style={cell}>
                  {bar((s.api.busy / 8) * 100, s.api.busy >= 8 ? 'danger' : 'kernel')} {s.api.busy}/8{s.api.queue ? ` · ${s.api.queue} chờ` : ''}
                </td>
              </tr>
              <tr>
                <td style={cell}>RAM/đĩa giữ file</td>
                <td style={cell}>{s.api.ram}</td>
              </tr>
              <tr>
                <td style={cell}>byte qua card mạng</td>
                <td style={cell}>{s.api.thru}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </Html>

      {/* Bảng files */}
      <Html x={556} y={232} w={384} h={84}>
        <MiniTable
          title="Postgres · files"
          head={['id', 'key', 'size', 'status']}
          rows={s.file ? [[s.file.id, s.file.key, s.file.size, <b key="st" style={{ color: `var(--c-${s.file.tone})` }}>{s.file.status}</b>]] : []}
          highlight={s.fileHl ? [0] : []}
          tone="kernel"
          empty="(chưa có dòng nào)"
        />
      </Html>

      {/* Thẻ chi tiết */}
      <Html x={556} y={322} w={384} h={160}>
        {s.card ? (
          <div className={`minitable tone-${s.card.tone}`} style={{ height: '100%' }}>
            <div className="minitable-title">{s.card.title}</div>
            <div style={{ padding: '3px 8px' }}>
              {s.card.lines.map((l, i) => (
                <div key={i} style={{ ...mono11, minHeight: 16, color: l.tone ? `var(--c-${l.tone})` : undefined }}>
                  {l.t}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="minitable tone-muted" style={{ height: '100%' }}>
            <div className="minitable-title">Chi tiết</div>
          </div>
        )}
      </Html>

      <Label x={20} y={502} size={16} weight={600}>
        t = {s.clock}
      </Label>
      <Pill x={110} y={488} text={sentText} tone={s.wasted ? 'danger' : 'app'} />
      <Pill x={110 + sentText.length * 6.7 + 26} y={488} text={methodText} tone="muted" />
      {s.verdict && <Pill x={940 - (s.verdict.text.length * 6.7 + 14)} y={488} text={s.verdict.text} tone={s.verdict.tone} solid />}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao upload file là chuyện riêng?</h2>
      <p>
        Một request JSON bình thường vài KB, xử lý trong vài chục mili giây. Một file upload có thể vài trăm MB, mất vài phút trên mạng di động,
        và rớt mạng giữa chừng là chuyện thường. Nếu đối xử với nó như một request bình thường, bạn gặp ba vấn đề cùng lúc:
      </p>
      <ul>
        <li>
          <b>Tài nguyên server</b>: mỗi upload giữ kết nối, bộ nhớ hoặc đĩa tạm trong suốt thời gian truyền. Vài chục upload song song là đủ làm
          API chậm cho cả những request không liên quan.
        </li>
        <li>
          <b>Mạng không tin được</b>: một request HTTP là tất cả hoặc không có gì. Rớt ở 90% là gửi lại 100%.
        </li>
        <li>
          <b>Nội dung không tin được</b>: tên file, kích thước, Content-Type đều do client khai. File có thể là mã độc, có thể là HTML chứa script,
          có thể to gấp trăm lần khai báo.
        </li>
      </ul>

      <h2>Ba cách làm</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Qua app server (multipart/form-data)</th>
            <th>Presigned PUT/POST</th>
            <th>Multipart upload + presigned</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Byte đi qua API</td>
            <td>có, 2 lần (vào + ra)</td>
            <td>không</td>
            <td>không</td>
          </tr>
          <tr>
            <td>RAM/đĩa/kết nối API</td>
            <td>tỉ lệ với số upload × thời gian</td>
            <td>gần 0 (chỉ ký URL)</td>
            <td>gần 0 (ký URL từng phần)</td>
          </tr>
          <tr>
            <td>Rớt mạng</td>
            <td>làm lại từ đầu</td>
            <td>làm lại từ đầu</td>
            <td>chỉ gửi lại phần thiếu (ListParts)</td>
          </tr>
          <tr>
            <td>Giới hạn kích thước</td>
            <td>nginx + multer</td>
            <td>POST policy content-length-range; PUT thì kiểm sau</td>
            <td>số phần ≤ ceil(size/part); kiểm sau bằng HeadObject</td>
          </tr>
          <tr>
            <td>Độ phức tạp client</td>
            <td>thấp nhất</td>
            <td>thấp, cần CORS</td>
            <td>cao hơn (hoặc dùng Uppy, tus, SDK)</td>
          </tr>
          <tr>
            <td>Hợp với</td>
            <td>file nhỏ (avatar vài trăm KB), hệ thống nội bộ</td>
            <td>ảnh, tài liệu vài MB tới vài chục MB</td>
            <td>video, backup, file từ ~100 MB, mạng di động</td>
          </tr>
        </tbody>
      </table>

      <h2>Cách hoạt động</h2>
      <h3>Presigned URL</h3>
      <p>
        API có credential AWS (IAM role). Nó tính chữ ký SigV4 cho một thao tác cụ thể (PUT, bucket, key, header, thời hạn) và đưa chữ ký đó cho
        client dưới dạng query string. S3 nhận request, tự tính lại chữ ký và so: khớp thì cho làm đúng thao tác đó, không hơn. Ký là phép tính
        cục bộ, không có network call. Cùng ý tưởng có ở GCS (signed URL) và Azure Blob (SAS token).
      </p>
      <h3>Presigned POST: giới hạn kích thước ngay tại S3</h3>
      <p>
        Presigned PUT không có cách chắc chắn để giới hạn số byte. Presigned POST (form upload) kèm một <b>policy</b> có điều kiện, và S3 từ chối
        nếu vi phạm:
      </p>
      <pre>
        <code>{`const { createPresignedPost } = require("@aws-sdk/s3-presigned-post");
const { url, fields } = await createPresignedPost(s3, {
  Bucket: "media",
  Key: \`incoming/\${userId}/\${uuid()}\`,
  Conditions: [
    ["content-length-range", 1, 20 * 1024 * 1024],   // 1 byte .. 20 MiB, S3 tự chặn
    ["starts-with", "$Content-Type", "image/"],
  ],
  Fields: { "Content-Type": "image/jpeg" },
  Expires: 300,
});
// client: FormData với mọi "fields" + field "file" (cuối cùng), POST tới url`}</code>
      </pre>
      <h3>Multipart upload</h3>
      <ol>
        <li>
          <code>CreateMultipartUpload</code> → <code>UploadId</code>.
        </li>
        <li>
          <code>UploadPart</code> cho từng phần (PartNumber 1..10 000, mỗi phần 5 MiB..5 GiB trừ phần cuối) → ETag. Có thể song song, theo thứ
          tự bất kỳ, gửi lại phần hỏng.
        </li>
        <li>
          <code>ListParts</code> bất cứ lúc nào để biết phần nào đã có (phân trang 1 000 phần mỗi lần).
        </li>
        <li>
          <code>CompleteMultipartUpload</code> với danh sách (PartNumber, ETag) tăng dần → S3 ghép thành object. Hoặc{' '}
          <code>AbortMultipartUpload</code> để huỷ và xoá các phần.
        </li>
      </ol>
      <p className="muted">
        Đơn giản hoá trong bài: tốc độ 4G cố định, file 48 MiB (thực tế PUT một lần là đủ), mỗi phần một request xin URL, bỏ qua checksum từng
        phần và phân trang của ListParts.
      </p>

      <h2>Cấu hình cần có</h2>
      <pre>
        <code>{`# CORS của bucket: cho trang PUT trực tiếp và đọc được ETag
aws s3api put-bucket-cors --bucket media --cors-configuration '{
  "CORSRules": [{
    "AllowedOrigins": ["https://shop.vn"],
    "AllowedMethods": ["PUT", "POST"],
    "AllowedHeaders": ["content-type"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600 }] }'

# Dọn upload bỏ dở + xoá file chưa kiểm quá 1 ngày
aws s3api put-bucket-lifecycle-configuration --bucket media --lifecycle-configuration '{
  "Rules": [
    { "ID": "abort-mpu", "Status": "Enabled", "Filter": { "Prefix": "" },
      "AbortIncompleteMultipartUpload": { "DaysAfterInitiation": 7 } },
    { "ID": "expire-incoming", "Status": "Enabled", "Filter": { "Prefix": "incoming/" },
      "Expiration": { "Days": 1 } } ] }'

# Gửi sự kiện upload xong vào SQS
aws s3api put-bucket-notification-configuration --bucket media --notification-configuration '{
  "QueueConfigurations": [{ "QueueArn": "arn:aws:sqs:ap-southeast-1:123456789012:media-uploaded",
    "Events": ["s3:ObjectCreated:*"],
    "Filter": { "Key": { "FilterRules": [{ "Name": "prefix", "Value": "incoming/" }] } } }] }'`}</code>
      </pre>
      <pre>
        <code>{`# nginx: nếu vẫn nhận upload qua app (file nhỏ)
client_max_body_size 10m;          # mặc định 1m → 413
client_body_timeout 30s;           # client im lặng quá lâu thì cắt
# proxy_request_buffering off;     # stream thẳng tới app, nhưng app phải chịu client chậm`}</code>
      </pre>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>413 trên production</b> dù local chạy tốt: quên <code>client_max_body_size</code> của nginx hoặc giới hạn body của ingress/load
          balancer.
        </li>
        <li>
          <b>Tin Content-Type và đuôi file</b>. Kiểm magic bytes sau upload, và khi phục vụ file thì đặt Content-Type do server quyết, kèm{' '}
          <code>Content-Disposition: attachment</code> và <code>X-Content-Type-Options: nosniff</code> cho file không phải ảnh/video.
        </li>
        <li>
          <b>Dùng tên file của người dùng làm key</b>: đè file người khác, path traversal, ký tự lạ. Key do server sinh (UUID), tên gốc lưu ở DB.
        </li>
        <li>
          <b>Thiếu CORS</b> hoặc thiếu <code>ExposeHeaders: ETag</code>: multipart lên được phần nhưng không ghép được.
        </li>
        <li>
          <b>Tin lời "xong rồi" của client</b>: không HeadObject, không kiểm size; hoặc chỉ dựa vào lời gọi /complete, client đóng tab là file
          kẹt mãi ở pending.
        </li>
        <li>
          <b>Phục vụ file ngay sau upload</b>, trước khi quét. Vùng incoming/ phải riêng tư, chỉ public sau khi clean.
        </li>
        <li>
          <b>Quên lifecycle AbortIncompleteMultipartUpload</b>: phần dở dang không hiện trong <code>ls</code> nhưng vẫn tính tiền.
        </li>
        <li>
          <b>multer memoryStorage cho file lớn</b>: OOM khi có vài upload cùng lúc.
        </li>
      </ul>

      <h2>Góc senior</h2>
      <ul>
        <li>
          <b>Bucket chứa file người dùng nên ở domain riêng</b> (vd <code>usercontent.shop.vn</code> hoặc domain S3/CDN), không chung với domain
          ứng dụng. Nếu có file HTML/SVG lọt qua, script chạy trên domain không có cookie đăng nhập.
        </li>
        <li>
          <b>Tải xuống cũng presigned</b>: file riêng tư (hoá đơn, CMND) phục vụ bằng presigned GET hạn ngắn hoặc CloudFront signed URL/cookie,
          sau khi kiểm quyền. Đừng proxy byte qua API, cùng lý do như upload.
        </li>
        <li>
          <b>Checksum đầu-cuối</b>: gửi <code>x-amz-checksum-crc32</code>/<code>sha256</code> (hoặc <code>Content-MD5</code>) cho từng phần để
          S3 từ chối dữ liệu bị hỏng trên đường. Với file quan trọng (backup), lưu checksum vào DB.
        </li>
        <li>
          <b>Giao thức tus</b> (tus.io) là chuẩn mở cho resumable upload qua HTTP (<code>PATCH</code> + <code>Upload-Offset</code>), có server
          sẵn (tusd) ghi thẳng ra S3. Hợp khi cần resumable mà không gắn chặt vào S3 API.
        </li>
        <li>
          <b>Quota và lạm dụng</b>: giới hạn số upload đang mở mỗi user, tổng dung lượng, rate limit endpoint ký URL. Presigned URL làm API rảnh
          nhưng cũng làm việc đổ tiền vào bucket rất dễ nếu không có quota.
        </li>
        <li>
          <b>Pipeline xử lý là một hệ thống riêng</b>: queue có DLQ, worker idempotent, metric "file kẹt ở scanning quá 10 phút". Transcode video
          nên tách queue riêng, scale theo độ dài hàng đợi (bài <a href="#/lesson/load-leveling">Load leveling</a>).
        </li>
        <li>
          <b>Copy trong S3 có giới hạn</b>: một <code>CopyObject</code> chỉ tới 5 GiB, lớn hơn phải dùng <code>UploadPartCopy</code>. Thay vì copy,
          có thể giữ nguyên key và chỉ đổi quyền/tag, hoặc dùng hai bucket (quarantine và clean).
        </li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>Vì sao không nên cho file lớn đi qua app server?</b> Mỗi upload giữ kết nối và bộ nhớ/đĩa suốt thời gian truyền (tính bằng phút trên
          mạng yếu), byte đi qua API hai lần, autoscale theo CPU không phản ứng. Presigned URL đẩy băng thông sang object storage.
        </li>
        <li>
          <b>Presigned URL an toàn không? Bị lộ thì sao?</b> Nó chỉ cho đúng một thao tác trên đúng một key trong thời hạn ngắn. Lộ thì người khác
          ghi đè được object đó trong thời hạn còn lại: dùng hạn ngắn, key ngẫu nhiên, và kiểm nội dung sau upload.
        </li>
        <li>
          <b>Làm sao tải tiếp file 2 GB sau khi rớt mạng?</b> Multipart upload: lưu UploadId phía client, ListParts để biết phần nào đã có, chỉ
          gửi phần còn thiếu, cuối cùng CompleteMultipartUpload với danh sách ETag.
        </li>
        <li>
          <b>Làm sao biết file người dùng gửi đúng là ảnh?</b> Không tin đuôi file hay Content-Type. Đọc magic bytes, tốt hơn nữa là decode thử
          (thư viện ảnh) và re-encode để loại metadata/payload lạ; quét mã độc; phục vụ với Content-Type do server đặt và nosniff.
        </li>
        <li>
          <b>Upload xong thì xử lý (thumbnail, quét virus) ở đâu?</b> Bất đồng bộ: sự kiện từ storage vào queue, worker idempotent cập nhật trạng
          thái file, báo client qua WebSocket/polling. Không làm trong request upload.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Tạo presigned GET bằng CLI và mở thử (CLI chỉ ký được GET; PUT dùng SDK)
aws s3 presign s3://media/public/7/9b1e2c.mp4 --expires-in 300

# Multipart bằng tay
aws s3api create-multipart-upload --bucket media --key test/big.bin
split -b 8m big.bin part-
aws s3api upload-part --bucket media --key test/big.bin --part-number 1 \\
    --body part-aa --upload-id "$UPLOAD_ID"            # ghi lại ETag
aws s3api list-parts --bucket media --key test/big.bin --upload-id "$UPLOAD_ID"
aws s3api list-multipart-uploads --bucket media      # upload bỏ dở đang tính tiền

# Xem magic bytes của file
xxd -l 16 trip.mp4        # 0000 0020 6674 7970 6973 6f6d ...  ....ftypisom
file --mime-type trip.mp4

# Xem nginx có đệm body ra đĩa không
ls -la /var/cache/nginx/client_temp/   # file tạm xuất hiện trong lúc upload`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/http-basics">HTTP cơ bản</a>, <a href="#/lesson/cdn">CDN</a>,{' '}
        <a href="#/lesson/message-queue">Message queue</a>, <a href="#/lesson/web-security">Bảo mật web</a>,{' '}
        <a href="#/lesson/file-storage">Thiết kế lưu trữ file</a>, <a href="#/lesson/idempotency-key">Idempotency key</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'file-upload',
  section: 'api',
  order: 710,
  level: 'Junior',
  title: 'Upload file: multipart, presigned URL & resumable',
  short: 'Upload file',
  summary: 'Tải file lớn không đi qua server ứng dụng: presigned URL lên object storage, chia phần và tải tiếp khi rớt mạng.',
  code: [
    { name: 'api', lang: 'go', source: '', variants: API, caption: 'API: nhận file (cách 1) hoặc chỉ ký URL (cách 2, 3)' },
    { name: 'client.js', lang: 'text', source: CLIENT_JS, caption: 'Code chạy trên trình duyệt (JavaScript): FormData, PUT presigned, multipart tải tiếp' },
    { name: 'worker', lang: 'go', source: '', variants: WORKER, caption: 'Worker: magic bytes, quét virus, thumbnail' },
  ],
  inputs: [
    {
      key: 'method',
      label: 'Cách upload',
      type: 'select',
      options: [
        { value: 'server', label: 'Qua app server (multipart/form-data)' },
        { value: 'presigned', label: 'Presigned URL, một lần PUT' },
        { value: 'multipart', label: 'Multipart upload, tải tiếp được' },
      ],
    },
    { key: 'drop', label: 'Rớt mạng giữa chừng', type: 'toggle', hint: 'Mất kết nối khi đang gửi khoảng 70% file' },
  ],
  defaults: { method: 'multipart', drop: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Trình duyệt / byte của file' },
    { tone: 'kernel', label: 'API server, lời gọi S3 API' },
    { tone: 'net', label: 'S3 (object storage)' },
    { tone: 'dns', label: 'Sự kiện, hàng đợi, worker' },
    { tone: 'ok', label: 'Thành công, phần đã lên, file sạch' },
    { tone: 'danger', label: 'Rớt mạng, quá tải, bị từ chối' },
  ],
};

export default lesson;
