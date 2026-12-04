import type { CSSProperties } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Packet, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Code hiển thị ---------------- */

const UPLOAD: CodeFile['variants'] = {
  go: {
    file: 'upload.go',
    source: `// upload.go: API chỉ cấp URL đã ký, byte video đi thẳng client → S3
const partSize = 64 << 20 // 64 MB mỗi phần

func StartUpload(w http.ResponseWriter, r *http.Request) {
	var req struct{ Size int64 }
	json.NewDecoder(r.Body).Decode(&req)
	id := uuid.NewString()
	key := "raw/" + id + "/source.mp4"
	up, err := s3c.CreateMultipartUpload(r.Context(), &s3.CreateMultipartUploadInput{ «create»
		Bucket: aws.String("video-raw"), Key: aws.String(key)}) «create»
	if err != nil {
		http.Error(w, "storage unavailable", 502)
		return
	}
	n := int((req.Size + partSize - 1) / partSize) // 300 MB → 5 phần «presign»
	urls := make([]string, n)
	for i := range urls { «presign»
		p, _ := presigner.PresignUploadPart(r.Context(), &s3.UploadPartInput{ «presign»
			Bucket: aws.String("video-raw"), Key: aws.String(key), «presign»
			UploadId: up.UploadId, PartNumber: aws.Int32(int32(i + 1))}, «presign»
			s3.WithPresignExpires(time.Hour)) // URL hết hạn sau 1 giờ «presign»
		urls[i] = p.URL
	}
	db.Exec(r.Context(), "INSERT INTO videos(id, s3_key, upload_id, status) VALUES ($1,$2,$3,'uploading')", id, key, *up.UploadId) «create»
	json.NewEncoder(w).Encode(map[string]any{"id": id, "uploadId": up.UploadId, "parts": urls})
}

func CompleteUpload(ctx context.Context, v Video, parts []types.CompletedPart) error {
	_, err := s3c.CompleteMultipartUpload(ctx, &s3.CompleteMultipartUploadInput{ «complete»
		Bucket: aws.String("video-raw"), Key: aws.String(v.Key), UploadId: aws.String(v.UploadID), «complete»
		MultipartUpload: &types.CompletedMultipartUpload{Parts: parts}}) // ghép theo ETag «complete»
	if err != nil {
		return err
	}
	return writer.WriteMessages(ctx, kafka.Message{ // sự kiện → hàng đợi transcode «event»
		Key: []byte(v.ID), Value: mustJSON(TranscodeJob{VideoID: v.ID, Source: v.Key})}) «event»
}
`,
  },
  node: {
    file: 'upload.ts',
    source: `// upload.ts: API chỉ cấp URL đã ký, byte video đi thẳng client → S3
const PART = 64 * 1024 * 1024; // 64 MB mỗi phần

app.post('/videos', async (req, res) => {
  const id = randomUUID();
  const key = \`raw/\${id}/source.mp4\`;
  const up = await s3.send(new CreateMultipartUploadCommand({ «create»
    Bucket: 'video-raw', Key: key })); «create»
  const n = Math.ceil(req.body.size / PART); // 300 MB → 5 phần «presign»
  const parts = await Promise.all( «presign»
    Array.from({ length: n }, (_, i) => «presign»
      getSignedUrl(s3, new UploadPartCommand({ «presign»
        Bucket: 'video-raw', Key: key, UploadId: up.UploadId, PartNumber: i + 1 }), «presign»
        { expiresIn: 3600 }))); // URL hết hạn sau 1 giờ «presign»
  await pool.query(
    "INSERT INTO videos(id, s3_key, upload_id, status) VALUES ($1,$2,$3,'uploading')", «create»
    [id, key, up.UploadId]);
  res.json({ id, uploadId: up.UploadId, parts });
});

app.post('/videos/:id/complete', async (req, res) => {
  const v = await videos.get(req.params.id);
  await s3.send(new CompleteMultipartUploadCommand({ «complete»
    Bucket: 'video-raw', Key: v.s3_key, UploadId: v.upload_id, «complete»
    MultipartUpload: { Parts: req.body.parts } })); // [{PartNumber, ETag}] «complete»
  await producer.send({ topic: 'transcode', messages: [ // sự kiện → hàng đợi «event»
    { key: v.id, value: JSON.stringify({ videoId: v.id, source: v.s3_key }) }] }); «event»
  res.status(202).json({ status: 'processing' });
});
`,
  },
  java: {
    file: 'UploadController.java',
    source: `// UploadController.java: API chỉ cấp URL đã ký, byte video đi thẳng client → S3
@RestController
@RequiredArgsConstructor
class UploadController {
  static final long PART = 64L << 20; // 64 MB mỗi phần
  private final S3Client s3;
  private final S3Presigner presigner;
  private final JdbcTemplate jdbc;
  private final KafkaTemplate<String, TranscodeJob> kafka;

  @PostMapping("/videos")
  StartResponse start(@RequestBody StartRequest req) {
    String id = UUID.randomUUID().toString(), key = "raw/" + id + "/source.mp4";
    String uploadId = s3.createMultipartUpload(b -> b.bucket("video-raw").key(key)).uploadId(); «create»
    int n = (int) ((req.size() + PART - 1) / PART); // 300 MB → 5 phần «presign»
    List<String> urls = IntStream.rangeClosed(1, n).mapToObj(p -> «presign»
        presigner.presignUploadPart(b -> b.signatureDuration(Duration.ofHours(1)) «presign»
            .uploadPartRequest(u -> u.bucket("video-raw").key(key).uploadId(uploadId).partNumber(p))) «presign»
          .url().toString()).toList(); «presign»
    jdbc.update("INSERT INTO videos(id, s3_key, upload_id, status) VALUES (?,?,?,'uploading')", id, key, uploadId); «create»
    return new StartResponse(id, uploadId, urls);
  }

  @PostMapping("/videos/{id}/complete")
  ResponseEntity<Void> complete(@PathVariable String id, @RequestBody List<CompletedPart> parts) {
    Video v = videos.get(id);
    s3.completeMultipartUpload(b -> b.bucket("video-raw").key(v.key()).uploadId(v.uploadId()) «complete»
        .multipartUpload(m -> m.parts(parts))); // ghép theo ETag «complete»
    kafka.send("transcode", v.id(), new TranscodeJob(v.id(), v.key())); // sự kiện → hàng đợi «event»
    return ResponseEntity.accepted().build();
  }
}
`,
  },
  csharp: {
    file: 'UploadEndpoints.cs',
    source: `// UploadEndpoints.cs: API chỉ cấp URL đã ký, byte video đi thẳng client → S3
const long Part = 64L << 20; // 64 MB mỗi phần

app.MapPost("/videos", async (StartRequest req, IAmazonS3 s3, NpgsqlDataSource db) =>
{
    var id = Guid.NewGuid().ToString();
    var key = $"raw/{id}/source.mp4";
    var up = await s3.InitiateMultipartUploadAsync("video-raw", key); «create»
    var n = (int)((req.Size + Part - 1) / Part); // 300 MB → 5 phần «presign»
    var urls = Enumerable.Range(1, n).Select(p => s3.GetPreSignedURL(new GetPreSignedUrlRequest «presign»
    { «presign»
        BucketName = "video-raw", Key = key, Verb = HttpVerb.PUT, «presign»
        UploadId = up.UploadId, PartNumber = p, Expires = DateTime.UtcNow.AddHours(1) «presign»
    })).ToList(); «presign»
    await using var cmd = db.CreateCommand(
        "INSERT INTO videos(id, s3_key, upload_id, status) VALUES ($1,$2,$3,'uploading')"); «create»
    cmd.Parameters.Add(new() { Value = id }); cmd.Parameters.Add(new() { Value = key });
    cmd.Parameters.Add(new() { Value = up.UploadId });
    await cmd.ExecuteNonQueryAsync();
    return Results.Ok(new { id, up.UploadId, parts = urls });
});

app.MapPost("/videos/{id}/complete", async (string id, List<PartETag> parts, IAmazonS3 s3, IProducer<string, string> kafka) =>
{
    var v = await videos.GetAsync(id);
    await s3.CompleteMultipartUploadAsync(new CompleteMultipartUploadRequest «complete»
    { BucketName = "video-raw", Key = v.Key, UploadId = v.UploadId, PartETags = parts }); «complete»
    await kafka.ProduceAsync("transcode", new Message<string, string> // sự kiện → hàng đợi «event»
    { Key = v.Id, Value = JsonSerializer.Serialize(new TranscodeJob(v.Id, v.Key)) }); «event»
    return Results.Accepted();
});
`,
  },
  rust: {
    file: 'upload.rs',
    source: `// upload.rs: API chỉ cấp URL đã ký, byte video đi thẳng client → S3
const PART: u64 = 64 << 20; // 64 MB mỗi phần

async fn start(State(st): State<AppState>, Json(req): Json<StartReq>) -> Result<Json<StartResp>, AppError> {
    let id = Uuid::new_v4().to_string();
    let key = format!("raw/{id}/source.mp4");
    let up = st.s3.create_multipart_upload().bucket("video-raw").key(&key).send().await?; «create»
    let upload_id = up.upload_id().unwrap_or_default().to_string();
    let n = req.size.div_ceil(PART) as i32; // 300 MB → 5 phần «presign»
    let mut parts = Vec::new();
    for p in 1..=n { «presign»
        let url = st.s3.upload_part().bucket("video-raw").key(&key) «presign»
            .upload_id(&upload_id).part_number(p) «presign»
            .presigned(PresigningConfig::expires_in(Duration::from_secs(3600))?).await?; «presign»
        parts.push(url.uri().to_string());
    }
    sqlx::query("INSERT INTO videos(id, s3_key, upload_id, status) VALUES ($1,$2,$3,'uploading')") «create»
        .bind(&id).bind(&key).bind(&upload_id).execute(&st.db).await?;
    Ok(Json(StartResp { id, upload_id, parts }))
}

async fn complete(State(st): State<AppState>, Path(id): Path<String>, Json(parts): Json<Vec<CompletedPart>>) -> Result<StatusCode, AppError> {
    let v = st.videos.get(&id).await?;
    st.s3.complete_multipart_upload().bucket("video-raw").key(&v.key).upload_id(&v.upload_id) «complete»
        .multipart_upload(CompletedMultipartUpload::builder().set_parts(Some(parts)).build()) «complete»
        .send().await?; // ghép theo ETag «complete»
    let job = serde_json::to_string(&TranscodeJob { video_id: v.id.clone(), source: v.key })?;
    st.producer.send(FutureRecord::to("transcode").key(&v.id).payload(&job), Duration::ZERO) // sự kiện → hàng đợi «event»
        .await.map_err(|(e, _)| e)?; «event»
    Ok(StatusCode::ACCEPTED)
}
`,
  },
};

const PIPE_TXT = `# 1) Tách file gốc tại keyframe thành các đoạn 6 giây (copy, không encode)
ffmpeg -i source.mp4 -c copy -f segment -segment_time 6 src_%03d.mp4

# 2) Task = (video, đoạn, rendition). Worker encode MỘT đoạn:
ffmpeg -i src_007.mp4 -vf scale=-2:720 -c:v libx264 -b:v 2800k \\
  -maxrate 3000k -bufsize 5600k -g 60 -keyint_min 60 -sc_threshold 0 \\
  -c:a aac -b:a 128k -f mpegts 720p/seg_007.ts
# key đầu ra cố định theo (đoạn, rendition) → chạy lại không sinh rác

# 3) master.m3u8: danh sách rendition, player tự chọn
#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=528000,RESOLUTION=426x240
240p/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=928000,RESOLUTION=640x360
360p/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1528000,RESOLUTION=854x480
480p/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2928000,RESOLUTION=1280x720
720p/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5128000,RESOLUTION=1920x1080
1080p/index.m3u8

# 4) 720p/index.m3u8: danh sách đoạn 6 giây của một rendition
#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:6
#EXT-X-PLAYLIST-TYPE:VOD
#EXTINF:6.000,
seg_000.ts
#EXTINF:6.000,
seg_001.ts
#EXT-X-ENDLIST
`;

const SRC: Record<string, string> = { 'pipeline.txt': PIPE_TXT };

/** Tìm số dòng theo nội dung. 'a..b' = khoảng từ dòng chứa a tới dòng chứa b. */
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

const LADDER = [
  { name: '240p', mbps: 0.4 },
  { name: '360p', mbps: 0.8 },
  { name: '480p', mbps: 1.4 },
  { name: '720p', mbps: 2.8 },
  { name: '1080p', mbps: 5.0 },
];

const E = (() => {
  const uploads = 500e3;
  const srcBytes = (8e6 * 300) / 8; // 5 phút @ 8 Mbps = 300 MB
  const ingestDay = uploads * srcBytes; // 150 TB
  const ingestGbps = (ingestDay * 8) / 86400 / 1e9;
  const ladder = LADDER.reduce((a, l) => a + l.mbps, 0); // 10.4 Mbps
  const outBytes = (ladder * 1e6 * 300) / 8; // 390 MB
  const outDay = uploads * outBytes; // 195 TB
  const yearPB = ((ingestDay + outDay) * 365) / 1e15;
  const views = 20e6;
  const viewBytes = (2.5e6 * 240) / 8; // 4 phút @ 2.5 Mbps = 75 MB
  const egressDay = views * viewBytes; // 1.5 PB
  const egressGbps = (egressDay * 8) / 86400 / 1e9;
  const segReq = (views * (240 / 6)) / 86400;
  const workers = (uploads * 10) / 1440; // 10 phút encode mỗi video
  const objects = uploads * (50 * 5 + 6);
  const cdnMonth = (egressDay / 1e9) * 0.01 * 30;
  const storMonth = ((outDay * 30) / 1e9) * 0.02;
  return { ingestDay, ingestGbps, outBytes, outDay, yearPB, egressDay, egressGbps, segReq, workers, objects, cdnMonth, storMonth, ladder };
})();
const num = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

const EST_ROWS = [
  { what: 'Upload', calc: '500k × 300 MB (5 phút @ 8 Mbps)', val: `${Math.round(E.ingestDay / 1e12)} TB/ngày ≈ ${Math.round(E.ingestGbps)} Gbps`, so: 'Không cho byte đi qua API: client tải thẳng lên object storage' },
  { what: 'Rendition', calc: '240p…1080p = 10.4 Mbps × 300 s', val: `${Math.round(E.outBytes / 1e6)} MB/video · ${Math.round(E.outDay / 1e12)} TB/ngày`, so: 'Đầu ra lớn hơn cả file gốc: chuyển file gốc sang kho lạnh' },
  { what: 'Tích luỹ', calc: '(150 + 195) TB × 365', val: `≈ ${Math.round(E.yearPB)} PB/năm`, so: 'Lưu trữ tăng mãi: cần vòng đời dữ liệu, xoá rendition ít xem' },
  { what: 'Lượt xem', calc: '20 tr × 4 phút × 2.5 Mbps', val: `${(E.egressDay / 1e15).toFixed(1)} PB/ngày ≈ ${Math.round(E.egressGbps)} Gbps`, so: 'Giờ cao điểm ×3 ≈ 420 Gbps: bắt buộc CDN' },
  { what: 'Request đoạn', calc: '20 tr × 40 đoạn ÷ 86 400', val: `≈ ${num(E.segReq)} req/s`, so: 'Mỗi đoạn là một file tĩnh: cache được hoàn toàn' },
  { what: 'Transcode', calc: '500k × 10 phút CPU ÷ 1440', val: `≈ ${num(E.workers)} worker chạy liên tục`, so: 'Hàng đợi + autoscale theo độ dài hàng đợi' },
  { what: 'Object', calc: '500k × (250 đoạn + 6 playlist)', val: `≈ ${Math.round(E.objects / 1e6)} triệu file/ngày`, so: 'Không liệt kê thư mục: playlist là chỉ mục' },
];

/* ---------------- Mô hình ---------------- */

type NodeK = 'up' | 'api' | 'raw' | 'queue' | 'worker' | 'hls' | 'cdn' | 'player';
const NODES: NodeK[] = ['up', 'api', 'queue', 'raw', 'worker', 'hls', 'player', 'cdn'];
const BW = 160;
const BH = 90;
const COLX = [15, 195];
const ROWY = [56, 158, 260, 362];
const POS: Record<NodeK, [number, number]> = {
  up: [0, 0],
  api: [1, 0],
  queue: [0, 1],
  raw: [1, 1],
  worker: [0, 2],
  hls: [1, 2],
  player: [0, 3],
  cdn: [1, 3],
};
const rect = (k: NodeK) => {
  const [c, r] = POS[k];
  return { x: COLX[c], y: ROWY[r], w: BW, h: BH };
};
const center = (k: NodeK): [number, number] => {
  const b = rect(k);
  return [b.x + BW / 2, b.y + 66];
};
const META: Record<NodeK, { title: string; sub: string; tone: Tone }> = {
  up: { title: 'Người tải lên', sub: 'app / trình duyệt', tone: 'app' },
  api: { title: 'Upload API', sub: 'ký URL · ghi DB', tone: 'app' },
  queue: { title: 'Hàng đợi', sub: 'Kafka: transcode', tone: 'dns' },
  raw: { title: 'Kho gốc', sub: 'S3: video-raw', tone: 'hw' },
  worker: { title: 'Transcoder', sub: 'ffmpeg × N worker', tone: 'kernel' },
  hls: { title: 'Kho HLS', sub: 'S3: vod (origin)', tone: 'hw' },
  player: { title: 'Người xem', sub: 'player HLS', tone: 'app' },
  cdn: { title: 'CDN', sub: 'edge + shield', tone: 'net' },
};
/** Cạnh nối giữa hai hộp: [từ, tới, điểm đầu, điểm cuối] */
const EDGES: { a: NodeK; b: NodeK; from: [number, number]; to: [number, number]; tone: Tone }[] = [
  { a: 'up', b: 'api', from: [175, 101], to: [195, 101], tone: 'app' },
  { a: 'up', b: 'raw', from: [150, 146], to: [215, 158], tone: 'app' },
  { a: 'raw', b: 'queue', from: [195, 203], to: [175, 203], tone: 'dns' },
  { a: 'queue', b: 'worker', from: [95, 248], to: [95, 260], tone: 'dns' },
  { a: 'worker', b: 'hls', from: [175, 305], to: [195, 305], tone: 'kernel' },
  { a: 'hls', b: 'cdn', from: [275, 350], to: [275, 362], tone: 'net' },
  { a: 'cdn', b: 'player', from: [195, 407], to: [175, 407], tone: 'net' },
];

type Cell = 'q' | 'run' | 'ok' | 'fail' | 'redo' | '';
type Panel =
  | { k: 'none' }
  | { k: 'upload'; parts: ('wait' | 'send' | 'ok' | 'fail' | 'retry')[]; done: boolean }
  | { k: 'jobs'; cells: Cell[][]; clock: string; note: string }
  | { k: 'hls'; hl: 'master' | 'media' }
  | { k: 'cdn'; step: number }
  | { k: 'abr'; rows: number }
  | { k: 'cost' };

interface Pk {
  key: string;
  at: NodeK;
  layers: PacketLayer[];
}
interface S {
  phase: number;
  view: 'req' | 'est' | 'arch';
  req: number;
  est: number;
  shown: NodeK[];
  hl: NodeK[];
  subs: Partial<Record<NodeK, string>>;
  pkts: Pk[];
  panel: Panel;
  status: { text: string; tone: Tone };
}

const PHASES = ['Yêu cầu', 'Ước lượng', 'Upload', 'Transcode', 'HLS', 'CDN', 'Phát ABR', 'Chi phí'];
const SEGS = 10; // video demo 60 giây = 10 đoạn 6 giây

type Bw = 'fast' | 'slow' | 'drop';
const BW_SERIES: Record<Bw, number[]> = {
  fast: [8, 8, 8, 8, 8, 8, 8, 8],
  slow: [1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5],
  drop: [8, 8, 8, 8, 1.2, 1.2, 1.2, 1.2],
};
interface AbrRow {
  seg: number;
  bw: number;
  est: number | null;
  pick: string;
  mbps: number;
  dl: number;
  buf: number;
  stall: number;
}
/** Mô phỏng player ABR đơn giản: chọn rendition cao nhất ≤ 80% băng thông đo ở đoạn trước. */
function abrSim(bw: Bw): AbrRow[] {
  const out: AbrRow[] = [];
  let buf = 0;
  let est: number | null = null;
  BW_SERIES[bw].forEach((b, i) => {
    const r = est == null ? LADDER[1] : [...LADDER].reverse().find((l) => l.mbps <= 0.8 * (est as number)) ?? LADDER[0];
    const dl = (r.mbps * 6) / b;
    const stall = i === 0 ? 0 : Math.max(0, dl - buf);
    buf = Math.max(0, buf - dl) + 6;
    out.push({ seg: i, bw: b, est, pick: r.name, mbps: r.mbps, dl, buf, stall });
    est = b;
  });
  return out;
}

function emptyCells(): Cell[][] {
  return LADDER.map(() => Array.from({ length: SEGS }, () => '' as Cell));
}

function build(inputs: Record<string, unknown>) {
  const bw = (String(inputs.bw ?? 'fast') as Bw) in BW_SERIES ? (String(inputs.bw ?? 'fast') as Bw) : 'fast';
  const hot = String(inputs.pop ?? 'hot') !== 'tail';
  const par = String(inputs.mode ?? 'parallel') !== 'serial';
  const abr = abrSim(bw);
  const stallTotal = abr.reduce((a, r) => a + r.stall, 0);
  const maxPick = abr.reduce((m, r) => (r.mbps > m.mbps ? r : m), abr[0]);
  const bwLabel = bw === 'fast' ? 'mạng tốt 8 Mbps' : bw === 'slow' ? 'mạng yếu 1.5 Mbps' : '8 Mbps rồi tụt còn 1.2 Mbps';

  const r = recorder<S>({
    phase: 0,
    view: 'req',
    req: 0,
    est: 0,
    shown: [],
    hl: [],
    subs: {},
    pkts: [],
    panel: { k: 'none' },
    status: { text: 'Đề bài: nền tảng video kiểu YouTube thu nhỏ', tone: 'muted' },
  });
  const s = r.state;
  const st = (text: string, tone: Tone = 'muted') => {
    s.status = { text, tone };
  };
  const arch = (shown: NodeK[], hl: NodeK[] = []) => {
    s.view = 'arch';
    s.shown = shown;
    s.hl = hl;
  };

  /* ================= 1. Yêu cầu ================= */
  r.step({
    title: 'Đề bài: upload và xem video',
    note: (
      <>
        <p>
          <i>"Thiết kế nền tảng video: mỗi ngày 500 nghìn video được tải lên, 20 triệu lượt xem, xem mượt trên cả điện thoại 3G lẫn TV 4K."</i>{' '}
          Bài này xoay quanh ba thứ đắt: <b>băng thông</b>, <b>CPU để transcode</b> và <b>dung lượng lưu trữ</b>.
        </p>
        <p>
          Bạn đang xem với: người xem <b>{bwLabel}</b>, video <b>{hot ? 'đang hot' : 'thuộc đuôi dài (ít người xem)'}</b>, transcode{' '}
          <b>{par ? 'song song theo đoạn' : 'tuần tự cả file'}</b>. Đổi trong tab Thử nghiệm.
        </p>
      </>
    ),
    log: log.app('đề bài: 500k upload/ngày, 20 triệu view/ngày'),
  });

  r.step(
    {
      title: 'Chức năng và phi chức năng',
      note: (
        <>
          <p>
            Chức năng: tải video lên (kể cả file vài GB qua mạng chập chờn), xử lý thành định dạng phát được, xem trên mọi thiết bị, tua tới bất
            kỳ đoạn nào. Ngoài phạm vi: livestream, gợi ý video, bình luận.
          </p>
          <p>
            Phi chức năng: <b>bắt đầu phát nhanh</b> (dưới 2 giây), <b>ít giật</b> (rebuffer), video sẵn sàng vài phút sau khi tải lên, không
            mất file gốc, và <b>chi phí mỗi giờ xem thấp</b>. Đọc nhiều hơn ghi rất nhiều: 40 lượt xem cho mỗi lượt upload.
          </p>
        </>
      ),
      log: log.app('phi chức năng: khởi động < 2 s, ít rebuffer, rẻ'),
    },
    () => {
      s.req = 1;
      st('Đọc ≫ ghi: tối ưu cho đường xem, chấp nhận xử lý upload bất đồng bộ', 'app');
    },
  );

  /* ================= 2. Ước lượng ================= */
  r.step(
    {
      title: 'Ước lượng: upload và lưu trữ',
      note: (
        <>
          <p>
            Video trung bình 5 phút, file gốc 8 Mbps ≈ 300 MB. 500 nghìn video → <b>{Math.round(E.ingestDay / 1e12)} TB/ngày</b>, trung bình{' '}
            {Math.round(E.ingestGbps)} Gbps đổ vào. Năm rendition 240p…1080p cộng lại 10.4 Mbps, tức {Math.round(E.outBytes / 1e6)} MB mỗi video:
            đầu ra <b>lớn hơn</b> file gốc.
          </p>
          <p>Cộng lại ~{Math.round(E.yearPB)} PB mỗi năm. Con số này quyết định ngay hai việc: byte không đi qua API server, và phải có chính sách vòng đời dữ liệu.</p>
        </>
      ),
      log: log.app(`ingest ${Math.round(E.ingestDay / 1e12)} TB/ngày, output ${Math.round(E.outDay / 1e12)} TB/ngày`),
    },
    () => {
      s.phase = 1;
      s.view = 'est';
      s.est = 3;
    },
  );

  r.step(
    {
      title: 'Ước lượng: băng thông xem',
      note: (
        <>
          <p>
            20 triệu lượt × 4 phút × 2.5 Mbps trung bình ≈ <b>{(E.egressDay / 1e15).toFixed(1)} PB/ngày</b>, trung bình {Math.round(E.egressGbps)}{' '}
            Gbps, giờ cao điểm gấp ~3 lần. Không datacenter nào nên tự phát chừng đó: phải đẩy ra <b>CDN</b> gần người xem.
          </p>
          <p>
            Mỗi lượt xem tải ~40 đoạn 6 giây → ~{num(E.segReq)} request/s. Tin tốt: đoạn video là <b>file tĩnh bất biến</b>, cache vĩnh viễn được.
          </p>
        </>
      ),
      log: log.app(`egress ${(E.egressDay / 1e15).toFixed(1)} PB/ngày ≈ ${Math.round(E.egressGbps)} Gbps`),
    },
    () => {
      s.est = 5;
    },
  );

  r.step(
    {
      title: 'Ước lượng: CPU transcode và số file',
      note: (
        <>
          <p>
            Encode 5 rendition của video 5 phút tốn ~10 phút CPU của một worker. 500k × 10 phút ÷ 1440 phút/ngày ≈ <b>{num(E.workers)} worker</b>{' '}
            chạy suốt ngày đêm (giờ cao điểm cần gấp 2–3 lần, nên autoscale theo độ dài hàng đợi).
          </p>
          <p>
            Mỗi video sinh 250 file đoạn + 6 playlist → ~{Math.round(E.objects / 1e6)} triệu object mỗi ngày. Không bao giờ "liệt kê thư mục" để
            tìm đoạn: playlist chính là chỉ mục.
          </p>
        </>
      ),
      log: log.app(`~${num(E.workers)} transcode worker, ${Math.round(E.objects / 1e6)}M object/ngày`),
    },
    () => {
      s.est = 7;
    },
  );

  /* ================= 3. Upload ================= */
  r.step(
    {
      title: 'Kiến trúc: hai đường tách biệt',
      note: (
        <>
          <p>
            <b>Đường ghi</b> (trên): người tải lên → API ký URL → file gốc vào kho gốc → sự kiện vào hàng đợi → transcoder → kho HLS.{' '}
            <b>Đường đọc</b> (dưới): người xem → CDN → kho HLS (origin).
          </p>
          <p>
            Hai đường gặp nhau duy nhất ở kho HLS. Đường ghi chậm vài phút cũng không sao; đường đọc phải nhanh từng mili giây và chịu được lượt
            xem gấp trăm lần lúc video lên xu hướng.
          </p>
        </>
      ),
      log: log.app('ghi: API → S3 → queue → worker → S3 | đọc: CDN → S3'),
    },
    () => {
      s.phase = 2;
      arch([...NODES]);
      st('Đường ghi bất đồng bộ, đường đọc toàn file tĩnh qua CDN', 'app');
    },
  );

  r.step(
    {
      title: 'Bắt đầu upload: xin URL đã ký',
      note: (
        <>
          <p>
            App gửi <code>POST /videos {'{'}size: 300 MB{'}'}</code>. API tạo một <b>multipart upload</b> trên S3, chia 300 MB thành 5 phần 64 MB
            và ký sẵn 5 <b>presigned URL</b> (mỗi URL chỉ cho phép PUT đúng phần đó, hết hạn sau 1 giờ). Ghi bản ghi{' '}
            <code>status = uploading</code> vào DB.
          </p>
          <p>API không chạm vào byte video nào. Nếu 14 Gbps upload đi qua API, bạn sẽ cần cả trăm máy chỉ để chuyển tiếp byte.</p>
        </>
      ),
      code: 'upload:@create,@presign',
      log: [log.app('POST /videos size=300MB'), log.app('CreateMultipartUpload → uploadId=7Fq…'), log.app('presign 5 part URL, exp=1h')],
    },
    () => {
      arch([...NODES], ['up', 'api']);
      s.pkts = [{ key: 'start', at: 'api', layers: ['POST', '/videos'] }];
      s.panel = { k: 'upload', parts: ['wait', 'wait', 'wait', 'wait', 'wait'], done: false };
      st('API trả về uploadId + 5 URL đã ký; byte chưa đi đâu cả');
    },
  );

  r.step(
    {
      title: 'Gửi từng phần thẳng lên kho gốc',
      note: (
        <>
          <p>
            App PUT 3 phần song song thẳng tới S3 bằng URL đã ký. S3 trả về <code>ETag</code> cho từng phần; app lưu lại. Phần 3 đang gửi thì
            mạng chập chờn và lỗi.
          </p>
          <p>
            Với upload một lần (một request 300 MB), lỗi ở 90% nghĩa là làm lại từ đầu. Chia phần thì chỉ mất đúng phần lỗi. Đây là nghĩa của{' '}
            <b>resumable upload</b>.
          </p>
        </>
      ),
      log: [log.net('PUT part 1,2 → 200 ETag'), log.warn('PUT part 3 → ECONNRESET')],
    },
    () => {
      arch([...NODES], ['up', 'raw']);
      s.pkts = [{ key: 'part', at: 'raw', layers: ['PUT', 'part 1–3'] }];
      s.panel = { k: 'upload', parts: ['ok', 'ok', 'fail', 'send', 'wait'], done: false };
      st('Phần 3 lỗi: chỉ phần 3 phải gửi lại, không phải cả 300 MB', 'danger');
    },
  );

  r.step(
    {
      title: 'Tiếp tục: chỉ gửi lại phần thiếu',
      note: (
        <>
          <p>
            Dù app bị tắt giữa chừng, lần mở sau nó gọi <code>ListParts(uploadId)</code> để biết S3 đã có phần nào, rồi chỉ gửi phần còn thiếu.
            URL hết hạn thì xin API ký lại; uploadId vẫn dùng tiếp.
          </p>
          <p>
            Nhớ đặt <b>lifecycle rule</b> xoá multipart upload dở dang sau vài ngày: phần đã gửi nằm im trong S3 vẫn tính tiền dù không ai thấy.
          </p>
        </>
      ),
      log: [log.app('ListParts → 1,2,4 đã có'), log.net('PUT part 3,5 → 200 ETag')],
    },
    () => {
      s.pkts = [{ key: 'part', at: 'raw', layers: ['PUT', 'part 3,5'] }];
      s.panel = { k: 'upload', parts: ['ok', 'ok', 'retry', 'ok', 'ok'], done: false };
      st('Đủ 5 phần, mỗi phần có ETag', 'ok');
    },
  );

  r.step(
    {
      title: 'Hoàn tất upload và phát sự kiện',
      note: (
        <>
          <p>
            App gọi <code>POST /videos/42/complete</code> kèm danh sách (số phần, ETag). API gọi <code>CompleteMultipartUpload</code>: S3 ghép
            5 phần thành một object. Sau đó API đẩy một job <code>{'{videoId, source}'}</code> vào topic <code>transcode</code> và trả{' '}
            <code>202 Accepted</code>.
          </p>
          <p>
            Nếu ghi DB và gửi Kafka là hai việc riêng, crash ở giữa sẽ để video kẹt mãi ở "uploading". Cách chắc hơn: outbox trong cùng transaction,
            hoặc dùng S3 event notification và để consumer idempotent theo videoId.
          </p>
        </>
      ),
      code: 'upload:@complete,@event',
      log: [log.app('CompleteMultipartUpload → raw/42/source.mp4'), log.app('produce transcode key=42'), log.ok('202 Accepted')],
    },
    () => {
      arch([...NODES], ['api', 'raw', 'queue']);
      s.pkts = [{ key: 'job', at: 'queue', layers: ['job', 'v42'] }];
      s.panel = { k: 'upload', parts: ['ok', 'ok', 'ok', 'ok', 'ok'], done: true };
      s.subs = { queue: 'lag: 1 job' };
      st('Người dùng thấy "đang xử lý"; phần nặng chạy nền', 'ok');
    },
  );

  /* ================= 4. Transcode ================= */
  r.step(
    {
      title: par ? 'Chia job thành task theo đoạn' : 'Một job cho cả file',
      note: par ? (
        <>
          <p>
            Bộ điều phối đọc job, tách file gốc tại keyframe thành 10 đoạn 6 giây (chỉ copy, không encode, mất vài giây), rồi sinh{' '}
            <b>10 đoạn × 5 rendition = 50 task</b> độc lập vào hàng đợi. Video demo dài 60 giây; video 5 phút sẽ là 250 task.
          </p>
          <p>Mỗi task nhỏ (vài giây CPU), nên nhiều worker cùng xử lý một video và một task lỗi chỉ làm lại phần nhỏ đó.</p>
        </>
      ) : (
        <>
          <p>
            Cách đơn giản nhất: một worker nhận cả video và encode lần lượt từng rendition, từ đầu tới cuối file. Video 60 giây ở đây; video
            5 phút sẽ chiếm worker khoảng 10 phút.
          </p>
          <p>Code ngắn, ít điều phối. Đổi lại: thời gian chờ tỉ lệ với độ dài video, và lỗi giữa chừng mất cả công đã làm.</p>
        </>
      ),
      code: at('pipeline.txt', '# 1)..segment_time'),
      log: par ? [log.app('split v42 → 10 đoạn tại keyframe'), log.app('enqueue 50 task (đoạn × rendition)')] : log.app('worker-1 nhận cả v42 (5 rendition)'),
    },
    () => {
      s.phase = 3;
      arch([...NODES], ['queue', 'worker']);
      s.pkts = [{ key: 'job', at: 'worker', layers: par ? ['50 task'] : ['job', 'v42'] }];
      s.subs = { queue: par ? 'lag: 50 task' : 'lag: 1 job', worker: par ? '50 worker rảnh' : 'worker-1 bận' };
      const cells = emptyCells();
      if (par) cells.forEach((row) => row.fill('q'));
      else cells.forEach((row) => row.fill('q'));
      s.panel = { k: 'jobs', cells, clock: 't = 0 s', note: par ? '50 task chờ, worker nào rảnh thì lấy' : 'worker-1 sẽ làm lần lượt từng hàng' };
      st(par ? '50 task nhỏ, độc lập: song song được' : 'Một job lớn: tuần tự', 'kernel');
    },
  );

  r.step(
    {
      title: 'Worker encode',
      note: par ? (
        <>
          <p>
            50 worker lấy 50 task cùng lúc, mỗi task encode một đoạn 6 giây sang một rendition. Đoạn 1080p mất ~12 giây, 240p ~3 giây. Sau ~12 giây
            phần lớn ô đã xong.
          </p>
          <p>
            Cờ <code>-g 60 -sc_threshold 0</code> ép keyframe đều mỗi 2 giây ở mọi rendition. Nhờ vậy ranh giới đoạn của 240p và 1080p trùng
            nhau và player đổi chất lượng giữa hai đoạn mà không giật hình.
          </p>
        </>
      ) : (
        <>
          <p>
            worker-1 encode xong 240p, 360p; đang ở 480p. Các worker khác rảnh nhưng không giúp được vì job không chia nhỏ. Video 60 giây mất
            ~2 phút; video 1 giờ sẽ mất ~2 giờ trước khi người dùng xem được.
          </p>
          <p>Cờ <code>-g 60 -sc_threshold 0</code> vẫn cần: keyframe đều để các rendition cắt đoạn trùng nhau.</p>
        </>
      ),
      code: at('pipeline.txt', '# 2)..key đầu ra'),
      log: par ? log.os('50 ffmpeg chạy song song, CPU 100%') : log.os('worker-1: 240p ✓ 360p ✓ 480p …'),
    },
    () => {
      const cells = emptyCells();
      if (par) {
        cells.forEach((row, ri) => row.forEach((_, si) => (row[si] = ri >= 3 && si >= 6 ? 'run' : 'ok')));
        cells[3][7] = 'fail';
      } else {
        cells.forEach((row, ri) => row.forEach((_, si) => (row[si] = ri < 2 ? 'ok' : ri === 2 && si < 5 ? 'ok' : ri === 2 && si === 5 ? 'run' : 'q')));
      }
      s.panel = { k: 'jobs', cells, clock: par ? 't = 12 s' : 't = 55 s', note: par ? '720p đoạn 7: worker chết (OOM)' : 'worker-1 đang ở 480p, đoạn 6' };
      s.subs = { queue: par ? 'lag: 0' : 'lag: 0', worker: par ? '50 bận · 1 lỗi' : 'worker-1 bận' };
      st(par ? 'Một worker chết khi đang làm 720p đoạn 7' : 'Mọi việc dồn lên một worker', par ? 'danger' : 'kernel');
    },
  );

  r.step(
    {
      title: par ? 'Task lỗi: chạy lại đúng một ô' : 'Worker chết giữa chừng',
      note: par ? (
        <>
          <p>
            Worker chết không ack, nên sau visibility timeout task <code>(42, đoạn 7, 720p)</code> quay lại hàng đợi và worker khác làm lại. Mất 12
            giây, không phải cả video.
          </p>
          <p>
            Retry an toàn vì task <b>idempotent</b>: tên file đầu ra cố định <code>720p/seg_007.ts</code>, chạy hai lần chỉ ghi đè cùng một file.
            Đừng sinh tên ngẫu nhiên; đừng đếm "số đoạn đã xong" bằng cách cộng dồn mà hãy đếm theo tập (đoạn, rendition) đã có.
          </p>
        </>
      ) : (
        <>
          <p>
            worker-1 bị OOM ở 480p. Job quay lại hàng đợi, worker-2 nhận và encode lại <b>từ đầu</b>: 240p, 360p làm lại hết. Công sức ~1 phút mất
            trắng; với video 1 giờ là mất cả tiếng.
          </p>
          <p>
            Chia theo đoạn (chọn "song song theo đoạn") biến một lỗi thành việc làm lại 12 giây. Dù chọn cách nào, đầu ra phải có tên cố định để
            chạy lại không sinh file rác.
          </p>
        </>
      ),
      log: par ? [log.warn('task 42/7/720p: visibility timeout'), log.ok('worker-31 làm lại 42/7/720p → 200')] : [log.warn('worker-1 OOM killed'), log.app('worker-2 nhận lại v42 từ đầu')],
    },
    () => {
      const cells = emptyCells();
      if (par) {
        cells.forEach((row) => row.fill('ok'));
        cells[3][7] = 'redo';
      } else {
        cells.forEach((row, ri) => row.forEach((_, si) => (row[si] = ri === 0 && si < 3 ? 'redo' : 'q')));
      }
      s.panel = { k: 'jobs', cells, clock: par ? 't = 24 s' : 't = 70 s', note: par ? 'Chỉ ô (đoạn 7, 720p) làm lại' : 'worker-2 làm lại từ 240p đoạn 1' };
      s.subs = { worker: par ? '1 task retry' : 'worker-2 bận' };
      st(par ? 'Retry nhỏ, idempotent: không mất công' : 'Mất trắng công encode trước đó', par ? 'ok' : 'danger');
    },
  );

  r.step(
    {
      title: 'Đủ 50 ô: ghi playlist, đánh dấu sẵn sàng',
      note: (
        <>
          <p>
            Khi đủ mọi (đoạn, rendition), bước cuối ghi 5 media playlist và một master playlist, rồi cập nhật <code>videos.status = ready</code>.
            Thứ tự quan trọng: playlist được ghi <b>sau cùng</b>, nên player không bao giờ thấy danh sách trỏ tới đoạn chưa có.
          </p>
          <p>
            Tổng thời gian: {par ? '~30 giây cho video 60 giây (video 5 phút cũng chỉ ~1 phút nếu đủ worker)' : '~3,5 phút vì lỗi giữa chừng (bình thường ~2 phút)'}. Tổng CPU gần như
            nhau; song song đổi lấy độ trễ thấp chứ không tiết kiệm CPU.
          </p>
        </>
      ),
      log: [log.app('write 1080p…240p/index.m3u8, master.m3u8'), log.ok('UPDATE videos SET status=ready WHERE id=42')],
    },
    () => {
      arch([...NODES], ['worker', 'hls']);
      const cells = emptyCells();
      cells.forEach((row) => row.fill('ok'));
      s.panel = { k: 'jobs', cells, clock: par ? 't ≈ 30 s' : 't ≈ 3,5 phút', note: 'master.m3u8 ghi cuối cùng → status = ready' };
      s.pkts = [{ key: 'job', at: 'hls', layers: ['m3u8', '+ 50 .ts'] }];
      s.subs = { worker: 'rảnh', queue: 'lag: 0', hls: 'v42: 56 file' };
      st('Video sẵn sàng phát', 'ok');
    },
  );

  /* ================= 5. HLS ================= */
  r.step(
    {
      title: 'HLS: master playlist',
      note: (
        <>
          <p>
            HLS chỉ là <b>file tĩnh qua HTTP</b>: không cần server streaming riêng. Player tải <code>master.m3u8</code> trước: danh sách 5 rendition
            với băng thông cần thiết và độ phân giải. Player tự chọn rendition dựa trên mạng của nó.
          </p>
          <p>DASH (<code>.mpd</code>) cùng ý tưởng. Nhiều nền tảng dùng CMAF (đoạn fMP4) để một bộ đoạn phục vụ cả HLS lẫn DASH, đỡ lưu hai lần.</p>
        </>
      ),
      code: at('pipeline.txt', '# 3)..1080p/index.m3u8'),
      log: log.net('GET /v42/master.m3u8 → 5 rendition'),
    },
    () => {
      s.phase = 4;
      arch([...NODES], ['hls']);
      s.pkts = [];
      s.panel = { k: 'hls', hl: 'master' };
      st('Master playlist: menu chất lượng cho player', 'net');
    },
  );

  r.step(
    {
      title: 'Media playlist và độ dài đoạn',
      note: (
        <>
          <p>
            Mỗi rendition có playlist riêng liệt kê từng đoạn 6 giây. Tua tới phút thứ 3 = tải đoạn thứ 30; không cần byte nào trước đó.
          </p>
          <p>
            Vì sao 4–6 giây? Đoạn <b>ngắn</b> (1–2 s): đổi chất lượng nhanh, khởi động nhanh, nhưng gấp 3–6 lần số request và file, nén kém hơn
            vì nhiều keyframe. Đoạn <b>dài</b> (10 s): ít request, nhưng phải tải xong 10 giây video mới phát được và phản ứng chậm khi mạng tụt.
          </p>
        </>
      ),
      code: at('pipeline.txt', '# 4)..#EXT-X-ENDLIST'),
      log: log.net('GET /v42/720p/index.m3u8 → 10 đoạn × 6 s'),
    },
    () => {
      s.panel = { k: 'hls', hl: 'media' };
      st('Đoạn 6 s: cân bằng giữa số request và tốc độ phản ứng');
    },
  );

  /* ================= 6. CDN ================= */
  r.step(
    {
      title: hot ? 'Xem video hot: CDN trả từ edge' : 'Xem video đuôi dài: CDN trượt cache',
      note: hot ? (
        <>
          <p>
            Người xem ở TP.HCM gọi <code>GET /v42/720p/seg_003.ts</code>. Edge HCM đã có đoạn này vì hàng nghìn người vừa xem: <b>HIT</b>, trả trong
            ~18 ms, origin không biết gì.
          </p>
          <p>Đoạn bất biến nên đặt <code>Cache-Control: public, max-age=31536000, immutable</code>. Playlist VOD cũng bất biến; chỉ livestream mới phải cache playlist vài giây.</p>
        </>
      ) : (
        <>
          <p>
            Video cũ, mỗi tuần vài lượt xem. Edge HCM không có (<b>MISS</b>), hỏi tiếp <b>origin shield</b> ở Singapore, cũng MISS, rồi mới tới
            kho HLS. Đoạn đầu mất ~210 ms; các đoạn sau người này xem tiếp sẽ HIT ở edge.
          </p>
          <p>Shield là tầng cache giữa: 50 edge trượt cùng lúc chỉ thành 1 request tới origin.</p>
        </>
      ),
      log: hot ? log.ok('edge HCM: HIT seg_003 (18 ms)') : [log.warn('edge HCM: MISS'), log.warn('shield SG: MISS'), log.net('origin S3 → 200 (210 ms)')],
    },
    () => {
      s.phase = 5;
      arch([...NODES], hot ? ['player', 'cdn'] : ['player', 'cdn', 'hls']);
      s.pkts = [{ key: 'seg', at: hot ? 'cdn' : 'hls', layers: ['GET', 'seg_003'] }];
      s.subs = { cdn: hot ? 'HIT 18 ms' : 'MISS → origin' };
      s.panel = { k: 'cdn', step: 1 };
      st(hot ? 'HIT ở edge: nhanh và origin không tốn gì' : 'MISS: chậm hơn và tốn egress origin', hot ? 'ok' : 'danger');
    },
  );

  r.step(
    {
      title: 'Tỉ lệ hit: hot và đuôi dài',
      note: (
        <>
          <p>
            Lượt xem rất lệch: ~10% video chiếm ~80% lượt xem. Video hot gần như luôn HIT (98%+), video đuôi dài thường MISS. Tổng thể hệ thống đạt
            ~95% theo byte, nghĩa là origin chỉ phát ~5% ≈ {Math.round((E.egressDay * 0.05) / 1e12)} TB/ngày.
          </p>
          <p>
            Hit ratio tụt từ 95% xuống 90% nghe nhỏ, nhưng là <b>gấp đôi</b> tải origin. Theo dõi hit ratio theo byte, không chỉ theo request.
          </p>
        </>
      ),
      log: log.app('cdn hit ratio (byte) 95% → origin 5%'),
    },
    () => {
      s.panel = { k: 'cdn', step: 2 };
      s.pkts = [];
      st('Hit 95% → 90% = tải origin gấp đôi', 'net');
    },
  );

  /* ================= 7. ABR ================= */
  r.step(
    {
      title: 'Player khởi động thấp để phát nhanh',
      note: (
        <>
          <p>
            Player chưa biết mạng mạnh hay yếu, nên tải đoạn đầu ở <b>360p</b> (nhỏ, ~0.6 MB): hình hiện nhanh. Trong lúc tải, nó đo thông lượng
            thật = byte ÷ thời gian tải.
          </p>
          <p>Ở mạng {bwLabel}, đoạn đầu mất {abr[0].dl.toFixed(1)} giây. Thời gian khởi động là chỉ số người dùng cảm nhận rõ nhất.</p>
        </>
      ),
      log: log.net(`seg 0 @360p: ${abr[0].dl.toFixed(1)} s, đo ${abr[0].bw} Mbps`),
    },
    () => {
      s.phase = 6;
      arch([...NODES], ['player', 'cdn']);
      s.pkts = [{ key: 'abr', at: 'player', layers: ['seg 0', '360p'] }];
      s.subs = { player: `buffer ${abr[0].buf.toFixed(0)} s` };
      s.panel = { k: 'abr', rows: 1 };
      st('Khởi động ở chất lượng thấp, đo mạng trong lúc tải', 'app');
    },
  );

  r.step(
    {
      title: 'Adaptive bitrate: chọn theo băng thông đo được',
      note: (
        <>
          <p>
            Quy tắc đơn giản (kiểu throughput-based): chọn rendition cao nhất có bitrate ≤ 80% thông lượng vừa đo. Chừa 20% vì mạng dao động.
          </p>
          <p>
            {bw === 'slow'
              ? 'Mạng 1.5 Mbps → ngưỡng 1.2 → 360p. 480p (1.4 Mbps) quá sát: chỉ cần mạng chậm đi 10% là buffer cạn.'
              : 'Mạng 8 Mbps → ngưỡng 6.4 → nhảy thẳng lên 1080p (5 Mbps). Mỗi đoạn tải mất 3.75 s cho 6 s video, buffer tăng dần.'}
          </p>
        </>
      ),
      log: log.app(`abr: est ${abr[1].est} Mbps → ${abr[1].pick}`),
    },
    () => {
      s.pkts = [{ key: 'abr', at: 'player', layers: ['seg 1–3', abr[3].pick] }];
      s.subs = { player: `${abr[3].pick} · buffer ${abr[3].buf.toFixed(0)} s` };
      s.panel = { k: 'abr', rows: 4 };
      st(`Đang phát ${abr[3].pick}, buffer ${abr[3].buf.toFixed(1)} s`, 'app');
    },
  );

  r.step(
    {
      title: bw === 'drop' ? 'Mạng tụt đột ngột: rebuffer' : 'Phát ổn định',
      note:
        bw === 'drop' ? (
          <>
            <p>
              Ở đoạn 4 mạng tụt từ 8 còn 1.2 Mbps (vào thang máy). Player vẫn chọn 1080p theo số đo cũ: tải 3.75 MB ở 1.2 Mbps mất 25 giây trong khi
              buffer chỉ có {abr[3].buf.toFixed(1)} giây. Hình đứng <b>{stallTotal.toFixed(1)} giây</b>.
            </p>
            <p>
              Player thật giảm thiệt hại bằng: <b>bỏ dở</b> đoạn đang tải chậm và tải lại ở chất lượng thấp, chọn theo <b>mức buffer</b> (BOLA)
              thay vì chỉ theo thông lượng, và giữ buffer mục tiêu 20–30 giây.
            </p>
          </>
        ) : (
          <>
            <p>
              Mạng ổn định, player giữ {maxPick.pick}. Buffer tăng dần tới mức mục tiêu (thường 20–30 giây) rồi player tạm ngừng tải để không lãng
              phí băng thông nếu người xem bỏ giữa chừng.
            </p>
            <p>Rebuffer: {stallTotal.toFixed(1)} giây. Thử chọn "8 Mbps rồi tụt" để xem ABR chậm phản ứng thì chuyện gì xảy ra.</p>
          </>
        ),
      log: bw === 'drop' ? [log.warn('seg 4 @1080p: 25 s ở 1.2 Mbps'), log.warn(`rebuffer ${stallTotal.toFixed(1)} s`), log.app('seg 5 → 360p')] : log.ok('không rebuffer'),
    },
    () => {
      const last = abr[abr.length - 1];
      s.pkts = [{ key: 'abr', at: 'player', layers: ['seg 4–7', last.pick] }];
      s.subs = { player: `${last.pick} · buffer ${last.buf.toFixed(0)} s` };
      s.panel = { k: 'abr', rows: 8 };
      st(stallTotal > 0 ? `Đứng hình ${stallTotal.toFixed(1)} s rồi hạ xuống ${last.pick}` : `Không giật · ${last.pick}`, stallTotal > 0 ? 'danger' : 'ok');
    },
  );

  /* ================= 8. Chi phí & sự cố ================= */
  r.step(
    {
      title: 'Chi phí: egress là khoản lớn nhất',
      note: (
        <>
          <p>
            Với giá CDN ~$0.01/GB ở quy mô lớn, {(E.egressDay / 1e15).toFixed(1)} PB/ngày ≈ <b>${num(E.cdnMonth / 1000)}k/tháng</b>. Lưu trữ tăng
            thêm ~${num(E.storMonth / 1000)}k mỗi tháng và <b>cộng dồn</b> vì không ai xoá video.
          </p>
          <p>
            Đòn bẩy: codec tốt hơn (H.265/AV1 giảm 30–50% byte, nhưng encode tốn CPU gấp nhiều lần nên chỉ đáng cho video hot), per-title encoding
            (video tĩnh như bài giảng cần bitrate thấp hơn), chuyển file gốc sang kho lạnh, và với đuôi dài chỉ giữ vài rendition.
          </p>
        </>
      ),
      log: log.app(`cdn ≈ $${num(E.cdnMonth / 1000)}k/tháng, storage +$${num(E.storMonth / 1000)}k/tháng`),
    },
    () => {
      s.phase = 7;
      arch([...NODES], ['cdn', 'hls']);
      s.pkts = [];
      s.subs = {};
      s.panel = { k: 'cost' };
      st('Tối ưu byte gửi đi trước, rồi mới tới CPU', 'net');
    },
  );

  r.step(
    {
      title: 'Sự cố: video bất ngờ viral',
      note: (
        <>
          <p>
            Một video đuôi dài được chia sẻ, 2 triệu người mở trong 10 phút. Mọi edge cùng MISS đoạn đầu → nếu không có shield và{' '}
            <b>request coalescing</b> (gộp các request trùng đang chờ thành một), origin nhận hàng chục nghìn request cùng lúc cho cùng một file.
          </p>
          <p>
            Phòng: bật collapse forwarding ở CDN, origin shield, và origin là object storage chịu tải tốt. Hàng đợi transcode cũng cần{' '}
            <b>ưu tiên</b>: video của người có nhiều follower nên xử lý trước.
          </p>
        </>
      ),
      log: [log.warn('origin req/s × 200 trong 1 phút'), log.ok('shield coalescing: 1 request / đoạn')],
    },
    () => {
      arch([...NODES], ['cdn', 'hls']);
      s.pkts = [{ key: 'seg', at: 'cdn', layers: ['GET ×50k', 'seg_000'] }];
      s.subs = { cdn: 'coalesce → 1 req' };
      st('Gộp request trùng ở shield: origin chỉ thấy 1 request mỗi đoạn', 'ok');
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Upload theo phần thẳng lên object storage bằng presigned URL → sự kiện vào hàng đợi → transcode theo đoạn song song, idempotent → HLS
            (đoạn 6 s + playlist) → CDN cache file bất biến → player ABR chọn chất lượng theo mạng.
          </p>
          <p>
            Thử đổi: băng thông người xem (xem ABR phản ứng), video hot/đuôi dài (CDN hit/miss), transcode tuần tự/song song (thời gian sẵn sàng
            và lỗi giữa chừng).
          </p>
        </>
      ),
      log: log.ok('xong: upload → transcode → HLS → CDN → ABR'),
    },
    () => {
      arch([...NODES], [...NODES]);
      s.pkts = [];
      s.subs = {};
      s.panel = { k: 'none' };
      st('Byte lớn đi đường riêng; API chỉ điều phối', 'ok');
    },
  );

  return r.frames;
}

/* ---------------- Hình vẽ ---------------- */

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
const mono: CSSProperties = { fontFamily: 'var(--mono)', fontSize: 11.5 };

function ReqView({ req }: { req: number }) {
  const ul: CSSProperties = { margin: '4px 0 0', paddingLeft: 18 };
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gap: 10 }}>
        <div style={card('dns')}>
          <b>Đề bài:</b> "Thiết kế nền tảng video: 500 nghìn video tải lên mỗi ngày, 20 triệu lượt xem, phát mượt trên điện thoại 3G lẫn TV 4K."
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 0.8fr', gap: 10 }}>
          <div style={card('app', req >= 1)}>
            <b>Chức năng</b>
            <ul style={ul}>
              <li>Upload file lớn, tiếp tục khi rớt mạng</li>
              <li>Xử lý thành nhiều chất lượng</li>
              <li>Xem trên mọi thiết bị, tua tự do</li>
              <li>Trạng thái: đang xử lý / sẵn sàng</li>
            </ul>
          </div>
          <div style={card('kernel', req >= 1)}>
            <b>Phi chức năng</b>
            <ul style={ul}>
              <li>Bắt đầu phát &lt; 2 giây</li>
              <li>Ít rebuffer (đứng hình)</li>
              <li>Sẵn sàng vài phút sau upload</li>
              <li>Không mất file gốc</li>
              <li>Chi phí mỗi giờ xem thấp</li>
            </ul>
          </div>
          <div style={card('muted', req >= 1)}>
            <b>Ngoài phạm vi</b>
            <ul style={ul}>
              <li>Livestream</li>
              <li>Gợi ý, bình luận</li>
              <li>DRM chi tiết</li>
            </ul>
          </div>
        </div>
        <div style={{ ...card('ok', req >= 1), fontSize: 14 }}>
          <b>Câu nên hỏi lại:</b> độ dài video trung bình? người xem ở đâu (một nước hay toàn cầu)? thiết bị nào chiếm đa số? video cũ có cần
          giữ đủ mọi chất lượng không? có giới hạn thời gian từ upload tới xem được không?
        </div>
      </div>
    </Html>
  );
}

function EstView({ n }: { n: number }) {
  const th: CSSProperties = { textAlign: 'left', padding: '3px 8px', color: 'var(--muted)', fontWeight: 400 };
  const td: CSSProperties = { padding: '4px 8px', borderTop: '1px solid var(--line-2)', verticalAlign: 'top' };
  const hi = n === 3 ? [0, 1, 2] : n === 5 ? [3, 4] : [5, 6];
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ ...card('dns'), padding: '6px 10px' }}>
        <div style={{ marginBottom: 4 }}>
          <b>Giả định:</b> video 5 phút · gốc 8 Mbps · 5 rendition 0.4–5 Mbps · mỗi lượt xem 4 phút ở 2.5 Mbps · đoạn 6 s
        </div>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5 }}>
          <thead>
            <tr>
              <th style={{ ...th, width: 100 }}>Đại lượng</th>
              <th style={{ ...th, width: 235 }}>Phép tính</th>
              <th style={{ ...th, width: 215 }}>Kết quả</th>
              <th style={th}>→ Hệ quả thiết kế</th>
            </tr>
          </thead>
          <tbody>
            {EST_ROWS.map((row, i) => (
              <tr
                key={row.what}
                style={{
                  opacity: i < n ? 1 : 0.15,
                  background: hi.includes(i) && i < n ? 'color-mix(in srgb, var(--c-dns) 14%, transparent)' : undefined,
                }}
              >
                <td style={td}>{row.what}</td>
                <td style={{ ...td, fontFamily: 'var(--mono)', fontSize: 11.5 }}>{row.calc}</td>
                <td style={{ ...td, fontWeight: 700 }}>{row.val}</td>
                <td style={td}>{row.so}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Html>
  );
}

const PART_TXT: Record<string, { t: string; tone: Tone }> = {
  wait: { t: 'chờ', tone: 'muted' },
  send: { t: 'đang gửi…', tone: 'app' },
  ok: { t: '200 · ETag', tone: 'ok' },
  fail: { t: '✗ ECONNRESET', tone: 'danger' },
  retry: { t: '200 · gửi lại', tone: 'ok' },
};
const CELL: Record<Cell, { t: string; tone: Tone }> = {
  '': { t: '', tone: 'muted' },
  q: { t: '·', tone: 'muted' },
  run: { t: '…', tone: 'kernel' },
  ok: { t: '✓', tone: 'ok' },
  fail: { t: '✗', tone: 'danger' },
  redo: { t: '↻', tone: 'dns' },
};

function ZoomPanel({ p, bw, hot }: { p: Panel; bw: Bw; hot: boolean }) {
  const box: CSSProperties = { ...card('dns'), height: 396, boxSizing: 'border-box', overflow: 'hidden' };
  const td: CSSProperties = { padding: '3px 6px', borderTop: '1px solid var(--line-2)' };
  const th: CSSProperties = { textAlign: 'left', padding: '2px 6px', color: 'var(--muted)', fontWeight: 400 };
  if (p.k === 'upload')
    return (
      <div style={box}>
        <b>Multipart upload</b> <span style={{ color: 'var(--muted)' }}>raw/42/source.mp4 · 300 MB</span>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14, marginTop: 6 }}>
          <thead>
            <tr>
              <th style={th}>Phần</th>
              <th style={th}>Byte</th>
              <th style={th}>Trạng thái</th>
            </tr>
          </thead>
          <tbody>
            {p.parts.map((x, i) => (
              <tr key={i}>
                <td style={td}>part {i + 1}</td>
                <td style={{ ...td, ...mono }}>{i < 4 ? '64 MB' : '44 MB'}</td>
                <td style={{ ...td, color: `var(--c-${PART_TXT[x].tone})`, fontWeight: 700 }}>{PART_TXT[x].t}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div style={{ ...mono, marginTop: 10, color: 'var(--c-app)' }}>PUT https://video-raw.s3…/raw/42/source.mp4</div>
        <div style={{ ...mono, color: 'var(--c-app)' }}>?partNumber=3&amp;uploadId=7Fq…&amp;X-Amz-Expires=3600</div>
        <div style={{ ...mono, color: 'var(--c-app)' }}>&amp;X-Amz-Signature=9c1e…</div>
        <div style={{ marginTop: 10, fontSize: 14 }}>
          {p.done ? (
            <span style={{ color: 'var(--c-ok)' }}>CompleteMultipartUpload([1:ETag, …, 5:ETag]) → một object. Job vào topic transcode.</span>
          ) : (
            <span>Mỗi phần thử lại độc lập. Người dùng đóng app thì lần sau gọi ListParts và gửi tiếp.</span>
          )}
        </div>
      </div>
    );
  if (p.k === 'jobs')
    return (
      <div style={box}>
        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
          <b>Task transcode v42</b>
          <span style={{ ...mono, fontSize: 13 }}>{p.clock}</span>
        </div>
        <table style={{ borderCollapse: 'collapse', fontSize: 14, marginTop: 6 }}>
          <thead>
            <tr>
              <th style={{ ...th, width: 56 }}></th>
              {Array.from({ length: SEGS }).map((_, i) => (
                <th key={i} style={{ ...th, width: 40, textAlign: 'center', ...mono }}>
                  s{i}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {LADDER.map((l, ri) => (
              <tr key={l.name}>
                <td style={{ padding: '3px 4px', fontWeight: 700 }}>{l.name}</td>
                {p.cells[ri].map((c, si) => (
                  <td key={si} style={{ padding: 2 }}>
                    <div
                      style={{
                        height: 28,
                        borderRadius: 6,
                        textAlign: 'center',
                        lineHeight: '28px',
                        fontWeight: 700,
                        color: `var(--c-${CELL[c].tone})`,
                        border: `1.5px solid ${c ? `var(--c-${CELL[c].tone})` : 'var(--line-2)'}`,
                        background: c && c !== 'q' ? `color-mix(in srgb, var(--c-${CELL[c].tone}) 16%, transparent)` : 'transparent',
                      }}
                    >
                      {CELL[c].t}
                    </div>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        <div style={{ marginTop: 8, fontSize: 14 }}>{p.note}</div>
        <div style={{ marginTop: 6, fontSize: 13, color: 'var(--muted)' }}>
          · chờ &nbsp; … đang chạy &nbsp; ✓ xong &nbsp; ✗ lỗi &nbsp; ↻ làm lại. Một ô = một đoạn 6 s ở một rendition.
        </div>
      </div>
    );
  if (p.k === 'hls') {
    const master = ['#EXTM3U', ...LADDER.flatMap((l) => [`#EXT-X-STREAM-INF:BANDWIDTH=${Math.round(l.mbps * 1e6 + 128000)}`, `${l.name}/index.m3u8`])];
    const media = ['#EXTM3U', '#EXT-X-TARGETDURATION:6', '#EXT-X-PLAYLIST-TYPE:VOD', '#EXTINF:6.000,', 'seg_000.ts', '#EXTINF:6.000,', 'seg_001.ts', '…  (10 đoạn)', '#EXT-X-ENDLIST'];
    const col = (title: string, lines: string[], on: boolean) => (
      <div style={{ ...card(on ? 'net' : 'muted', on), padding: '6px 8px' }}>
        <b>{title}</b>
        <div style={{ ...mono, fontSize: 11, lineHeight: 1.55, marginTop: 4, whiteSpace: 'nowrap' }}>
          {lines.map((l, i) => (
            <div key={i} style={{ color: l.startsWith('#') ? 'var(--muted)' : 'var(--c-net)' }}>
              {l}
            </div>
          ))}
        </div>
      </div>
    );
    return (
      <div style={{ ...box, display: 'grid', gridTemplateColumns: '1.25fr 1fr', gap: 8, alignContent: 'start' }}>
        {col('master.m3u8', master, p.hl === 'master')}
        {col('720p/index.m3u8', media, p.hl === 'media')}
        <div style={{ gridColumn: '1 / 3', fontSize: 14 }}>
          {p.hl === 'master' ? 'Player đọc danh sách, tự chọn rendition theo băng thông.' : 'Đoạn 6 s · tua tới phút 3 = tải seg_030.ts.'}
        </div>
      </div>
    );
  }
  if (p.k === 'cdn') {
    const rows = hot
      ? [
          ['Edge HCM', 'HIT', '18 ms'],
          ['Shield SG', '–', '–'],
          ['Origin S3', '–', '–'],
        ]
      : [
          ['Edge HCM', 'MISS', '+25 ms'],
          ['Shield SG', 'MISS', '+45 ms'],
          ['Origin S3', '200 OK', '+140 ms'],
        ];
    return (
      <div style={box}>
        <b>GET /v42/720p/seg_003.ts</b> <span style={{ color: 'var(--muted)' }}>({hot ? 'video hot' : 'video đuôi dài'})</span>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14, marginTop: 6 }}>
          <thead>
            <tr>
              <th style={th}>Tầng</th>
              <th style={th}>Kết quả</th>
              <th style={th}>Thời gian</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((rw) => (
              <tr key={rw[0]}>
                <td style={td}>{rw[0]}</td>
                <td style={{ ...td, fontWeight: 700, color: rw[1] === 'HIT' ? 'var(--c-ok)' : rw[1] === 'MISS' ? 'var(--c-danger)' : undefined }}>{rw[1]}</td>
                <td style={{ ...td, ...mono }}>{rw[2]}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {p.step >= 2 && (
          <>
            <div style={{ marginTop: 12 }}>
              <b>Tỉ lệ hit theo byte</b>
            </div>
            {[
              { l: '10% video hot (80% lượt xem)', v: 98, tone: 'ok' as Tone },
              { l: '90% video đuôi dài (20% lượt xem)', v: 83, tone: 'kernel' as Tone },
              { l: 'Toàn hệ thống', v: 95, tone: 'net' as Tone },
            ].map((b) => (
              <div key={b.l} style={{ marginTop: 6 }}>
                <div style={{ fontSize: 13.5 }}>
                  {b.l}: <b>{b.v}%</b>
                </div>
                <div style={{ height: 10, borderRadius: 5, background: 'var(--line-2)' }}>
                  <div style={{ width: `${b.v}%`, height: 10, borderRadius: 5, background: `var(--c-${b.tone})` }} />
                </div>
              </div>
            ))}
            <div style={{ marginTop: 8, fontSize: 13.5 }}>Origin phát 5% ≈ {Math.round((E.egressDay * 0.05) / 1e12)} TB/ngày thay vì 1.5 PB.</div>
          </>
        )}
      </div>
    );
  }
  if (p.k === 'abr') {
    const rows = abrSim(bw).slice(0, p.rows);
    return (
      <div style={box}>
        <b>Player ABR</b> <span style={{ color: 'var(--muted)' }}>chọn cao nhất ≤ 80% thông lượng đo được</span>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5, marginTop: 6 }}>
          <thead>
            <tr>
              <th style={th}>Đoạn</th>
              <th style={th}>Mạng</th>
              <th style={th}>Ước lượng</th>
              <th style={th}>Chọn</th>
              <th style={th}>Tải mất</th>
              <th style={th}>Buffer</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((rw) => (
              <tr key={rw.seg} style={{ background: rw.stall > 0 ? 'color-mix(in srgb, var(--c-danger) 16%, transparent)' : undefined }}>
                <td style={td}>seg {rw.seg}</td>
                <td style={{ ...td, ...mono }}>{rw.bw} Mbps</td>
                <td style={{ ...td, ...mono }}>{rw.est == null ? '?' : `${rw.est} Mbps`}</td>
                <td style={{ ...td, fontWeight: 700 }}>{rw.pick}</td>
                <td style={{ ...td, ...mono }}>{rw.dl.toFixed(2)} s</td>
                <td style={{ ...td, ...mono, color: rw.stall > 0 ? 'var(--c-danger)' : undefined }}>
                  {rw.stall > 0 ? `đứng ${rw.stall.toFixed(1)} s` : `${rw.buf.toFixed(1)} s`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div style={{ marginTop: 8, fontSize: 13.5, color: 'var(--muted)' }}>Buffer sau đoạn = buffer − thời gian tải + 6 s. Tải lâu hơn buffer → đứng hình.</div>
      </div>
    );
  }
  if (p.k === 'cost')
    return (
      <div style={box}>
        <b>Chi phí ước tính mỗi tháng</b>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14, marginTop: 6 }}>
          <tbody>
            {[
              ['Egress CDN', '45 PB × $0.01/GB', `≈ $${num(E.cdnMonth / 1000)}k`],
              ['Lưu trữ mới', '5.9 PB × $0.02/GB', `+$${num(E.storMonth / 1000)}k, cộng dồn`],
              ['Transcode', '~3 500 worker', 'tuỳ giá CPU/spot'],
            ].map((rw) => (
              <tr key={rw[0]}>
                <td style={{ ...td, fontWeight: 700 }}>{rw[0]}</td>
                <td style={{ ...td, ...mono }}>{rw[1]}</td>
                <td style={td}>{rw[2]}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div style={{ marginTop: 10 }}>
          <b>Đòn bẩy</b>
        </div>
        <ul style={{ margin: '4px 0 0', paddingLeft: 18, fontSize: 14 }}>
          <li>AV1/H.265 cho video hot: −30…50% byte</li>
          <li>Per-title encoding: bài giảng tĩnh cần ít bitrate</li>
          <li>File gốc sang kho lạnh sau khi transcode</li>
          <li>Đuôi dài: giữ ít rendition, encode lại khi hot</li>
          <li>Transcode trên spot instance (task nhỏ, retry rẻ)</li>
        </ul>
      </div>
    );
  return (
    <div style={box}>
      <b>Toàn cảnh</b>
      <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 14.5, lineHeight: 1.55 }}>
        <li>Byte upload không qua API: presigned URL, multipart</li>
        <li>Sự kiện upload xong → hàng đợi → worker</li>
        <li>Task theo (đoạn, rendition): song song, retry idempotent</li>
        <li>Keyframe đều → ranh giới đoạn khớp giữa rendition</li>
        <li>HLS = file tĩnh, playlist ghi sau cùng</li>
        <li>CDN + shield + coalescing; theo dõi hit ratio theo byte</li>
        <li>Player khởi động thấp, ABR theo thông lượng và buffer</li>
      </ul>
    </div>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const bwIn = String(inputs.bw ?? 'fast');
  const bw: Bw = bwIn === 'slow' || bwIn === 'drop' ? bwIn : 'fast';
  const hot = String(inputs.pop ?? 'hot') !== 'tail';
  const h = (k: NodeK) => s.hl.includes(k);
  const on = (k: NodeK) => s.shown.includes(k);
  return (
    <Stage label="Thiết kế hệ thống video streaming">
      <PhaseBar phase={s.phase} />
      {s.view === 'req' && <ReqView req={s.req} />}
      {s.view === 'est' && <EstView n={s.est} />}
      {s.view === 'arch' && (
        <>
          {EDGES.map((e) => (
            <Wire key={`${e.a}-${e.b}`} from={e.from} to={e.to} tone={e.tone} arrow="end" active={h(e.a) && h(e.b)} />
          ))}
          {NODES.map((k) => {
            const b = rect(k);
            const m = META[k];
            return <Box key={k} x={b.x} y={b.y} w={b.w} h={b.h} title={m.title} sub={s.subs[k] ?? m.sub} tone={m.tone} active={h(k)} dim={!on(k)} />;
          })}
          {s.pkts.map((p) => {
            const [x, y] = center(p.at);
            return <Packet key={p.key} x={x} y={y} layers={p.layers} />;
          })}
          <Html x={375} y={52} w={575} h={404}>
            <ZoomPanel p={s.panel} bw={bw} hot={hot} />
          </Html>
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
      <h2>1. Vì sao bài này khó</h2>
      <p>
        Video là loại dữ liệu <b>nặng nhất</b> mà một backend thường gặp. Một nền tảng 500 nghìn upload và 20 triệu lượt xem mỗi ngày phải xử lý
        hàng trăm TB vào, hàng PB ra mỗi ngày. Câu hỏi phỏng vấn không nằm ở CRUD metadata mà ở ba chi phí: <b>băng thông</b>, <b>CPU transcode</b>{' '}
        và <b>lưu trữ</b>, cộng với trải nghiệm: phát nhanh, ít đứng hình.
      </p>

      <h2>2. Ước lượng</h2>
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
        Cách ước lượng chung xem ở <a href="#/lesson/capacity-estimation">Ước lượng dung lượng</a>.
      </p>

      <h2>3. Cách hoạt động</h2>
      <ul>
        <li>
          <b>Upload</b>: API tạo multipart upload, ký presigned URL cho từng phần; client PUT thẳng lên object storage, thử lại từng phần, tiếp tục
          bằng <code>ListParts</code>. Xem <a href="#/lesson/file-upload">Upload file</a> và <a href="#/lesson/file-storage">Object storage</a>.
        </li>
        <li>
          <b>Sự kiện</b>: hoàn tất upload → job vào hàng đợi (<a href="#/lesson/message-queue">Message queue</a>,{' '}
          <a href="#/lesson/job-queue-db">Job queue</a>). Dùng outbox hoặc S3 event để không mất job.
        </li>
        <li>
          <b>Transcode</b>: tách file gốc tại keyframe, mỗi task = (đoạn, rendition), chạy song song, đầu ra tên cố định nên retry idempotent. Cùng
          ý tưởng với <a href="#/lesson/image-pipeline">Image pipeline</a> nhưng nặng hơn nhiều bậc.
        </li>
        <li>
          <b>Đóng gói</b>: HLS/DASH, đoạn 4–6 s, keyframe đều mọi 2 s ở mọi rendition, master playlist ghi sau cùng.
        </li>
        <li>
          <b>Phân phối</b>: <a href="#/lesson/cdn">CDN</a> cache đoạn bất biến, origin shield và request coalescing chắn origin.
        </li>
        <li>
          <b>Phát</b>: player khởi động ở chất lượng thấp, ABR chọn theo thông lượng đo được và mức buffer.
        </li>
      </ul>

      <h2>4. Bảng so sánh đánh đổi</h2>
      <table>
        <thead>
          <tr>
            <th>Lựa chọn</th>
            <th>Được</th>
            <th>Mất</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Transcode cả file / theo đoạn</td>
            <td>Đơn giản / độ trễ thấp, retry nhỏ</td>
            <td>Chậm, lỗi mất trắng / cần điều phối, ghép playlist</td>
          </tr>
          <tr>
            <td>Đoạn 2 s / 6 s / 10 s</td>
            <td>Phản ứng nhanh / cân bằng / ít request</td>
            <td>Nhiều file, nén kém / – / khởi động chậm</td>
          </tr>
          <tr>
            <td>H.264 / H.265, AV1</td>
            <td>Mọi thiết bị phát được / ít byte hơn 30–50%</td>
            <td>Nhiều byte / encode tốn CPU gấp nhiều lần</td>
          </tr>
          <tr>
            <td>Giữ đủ rendition / chỉ vài rendition cho đuôi dài</td>
            <td>Sẵn sàng mọi chất lượng / rẻ lưu trữ</td>
            <td>Tốn PB / phải encode lại khi video bất ngờ hot</td>
          </tr>
        </tbody>
      </table>

      <h2>5. Lỗi hay gặp</h2>
      <ul>
        <li>Cho file video đi qua API server: API thành nút cổ chai băng thông, timeout với file lớn.</li>
        <li>Upload một request duy nhất: rớt mạng ở 90% là làm lại từ đầu.</li>
        <li>Quên lifecycle rule cho multipart dở dang: tiền lưu trữ "ma".</li>
        <li>Keyframe không đều giữa các rendition: đổi chất lượng bị giật, đoạn lệch độ dài.</li>
        <li>Đầu ra tên ngẫu nhiên: retry sinh file rác, đếm tiến độ sai.</li>
        <li>Ghi master playlist trước khi đủ đoạn: player gặp 404 giữa chừng.</li>
        <li>Chỉ đo hit ratio theo request: một đoạn 1080p nặng gấp 12 lần 240p.</li>
        <li>ABR chỉ dựa vào thông lượng cũ: mạng tụt đột ngột là đứng hình.</li>
      </ul>

      <h2>6. Liên hệ thực tế</h2>
      <ul>
        <li>
          <code>ffprobe -show_frames -select_streams v -show_entries frame=key_frame,pts_time seg_007.ts</code>: kiểm tra keyframe đều.
        </li>
        <li>
          <code>curl -sI https://cdn…/v42/720p/seg_003.ts | grep -i -E "x-cache|age|cache-control"</code>: xem HIT/MISS và thời gian đã nằm trong
          cache.
        </li>
        <li>
          <code>aws s3api list-multipart-uploads --bucket video-raw</code>: tìm upload dở dang đang tốn tiền.
        </li>
        <li>Player web: hls.js (sự kiện <code>LEVEL_SWITCHED</code>, <code>FRAG_LOADED</code>) để log chất lượng và rebuffer về backend.</li>
        <li>Chỉ số cần theo dõi: thời gian khởi động p95, tỉ lệ rebuffer, bitrate trung bình, hit ratio theo byte, độ dài hàng đợi transcode.</li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'video-streaming',
  section: 'design',
  level: 'Senior',
  order: 769.1,
  title: 'Thiết kế hệ thống video streaming',
  short: 'Upload, transcode, HLS, CDN',
  summary: 'Từ file video người dùng tải lên tới phát mượt trên điện thoại: upload theo phần, transcode nhiều độ phân giải, chia segment HLS, CDN và adaptive bitrate.',
  code: [
    { name: 'upload', lang: 'go', source: '', variants: UPLOAD, caption: 'Multipart upload, presigned URL, phát sự kiện' },
    { name: 'pipeline.txt', lang: 'text', source: PIPE_TXT, caption: 'ffmpeg theo đoạn và playlist HLS' },
  ],
  inputs: [
    {
      key: 'bw',
      label: 'Băng thông người xem',
      type: 'select',
      options: [
        { value: 'fast', label: 'Mạng tốt 8 Mbps' },
        { value: 'slow', label: 'Mạng yếu 1.5 Mbps' },
        { value: 'drop', label: '8 Mbps rồi tụt còn 1.2 Mbps' },
      ],
    },
    {
      key: 'pop',
      label: 'Độ phổ biến của video',
      type: 'select',
      options: [
        { value: 'hot', label: 'Video hot (CDN có sẵn)' },
        { value: 'tail', label: 'Đuôi dài (ít người xem)' },
      ],
    },
    {
      key: 'mode',
      label: 'Cách transcode',
      type: 'select',
      options: [
        { value: 'parallel', label: 'Song song theo đoạn' },
        { value: 'serial', label: 'Tuần tự cả file' },
      ],
    },
  ],
  defaults: { bw: 'fast', pop: 'hot', mode: 'parallel' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Người dùng / API / request' },
    { tone: 'hw', label: 'Object storage' },
    { tone: 'dns', label: 'Hàng đợi / sự kiện' },
    { tone: 'kernel', label: 'Transcode worker' },
    { tone: 'net', label: 'CDN / phân phối' },
    { tone: 'ok', label: 'Thành công' },
    { tone: 'danger', label: 'Lỗi / cache miss / đứng hình' },
  ],
};

export default lesson;
