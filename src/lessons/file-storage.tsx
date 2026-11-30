import type { CSSProperties, ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, MiniTable, Packet, Pill, Stage, Wire, textWidth, type PacketLayer } from '../viz/primitives';

/* ---------------- Code hiển thị ---------------- */

const EST: CodeFile['variants'] = {
  go: {
    file: 'estimate.go',
    source: `// estimate.go: object storage kiểu S3 cho một công ty lớn
package main

import "fmt"

func main() {
	const objects = 50e9           // 50 tỉ object «size»
	const avgSize = 2e6            // 2 MB trung bình (ảnh, video ngắn, log) «size»
	logical := objects * avgSize   // ≈ 100 PB dữ liệu người dùng «size»
	rawRep := logical * 3          // 3 bản sao      → ≈ 300 PB đĩa «size»
	rawEC := logical * (6 + 3) / 6 // RS(6,3)        → ≈ 150 PB đĩa «size»
	const disk = 20e12             // ổ 20 TB «size»
	disksRep := rawRep / disk      // ≈ 15,000 ổ «size»
	disksEC := rawEC / disk        // ≈ 7,500 ổ «size»

	const putsPerDay = 500e6 «qps»
	putQPS := putsPerDay / 86_400.0 // ≈ 5,800 PUT/s «qps»
	getQPS := putQPS * 10           // ≈ 58,000 GET/s «qps»
	ingress := putQPS * avgSize     // ≈ 12 GB/s dữ liệu đổ vào «qps»
	metaBytes := objects * 1_000    // ~1 KB metadata mỗi object ≈ 50 TB «qps»

	const afr = 0.015                  // 1.5% ổ hỏng mỗi năm «fail»
	failPerDay := disksRep * afr / 365 // ≈ 0.6 ổ chết MỖI NGÀY «fail»
	fmt.Println(disksEC, getQPS, ingress, metaBytes, failPerDay)
}
`,
  },
  node: {
    file: 'estimate.ts',
    source: `// estimate.ts: object storage kiểu S3 cho một công ty lớn
const objects = 50_000_000_000;          // 50 tỉ object «size»
const avgSize = 2_000_000;               // 2 MB trung bình (ảnh, video ngắn, log) «size»
const logical = objects * avgSize;       // ≈ 100 PB dữ liệu người dùng «size»
const rawRep = logical * 3;              // 3 bản sao      → ≈ 300 PB đĩa «size»
const rawEc = (logical * (6 + 3)) / 6;   // RS(6,3)        → ≈ 150 PB đĩa «size»
const disk = 20 * 1000 ** 4;             // ổ 20 TB «size»
const disksRep = rawRep / disk;          // ≈ 15,000 ổ «size»
const disksEc = rawEc / disk;            // ≈ 7,500 ổ «size»

const putsPerDay = 500_000_000; «qps»
const putQps = putsPerDay / 86_400;      // ≈ 5,800 PUT/s «qps»
const getQps = putQps * 10;              // ≈ 58,000 GET/s «qps»
const ingress = putQps * avgSize;        // ≈ 12 GB/s dữ liệu đổ vào «qps»
const metaBytes = objects * 1_000;       // ~1 KB metadata mỗi object ≈ 50 TB «qps»

const afr = 0.015;                       // 1.5% ổ hỏng mỗi năm «fail»
const failPerDay = (disksRep * afr) / 365; // ≈ 0.6 ổ chết MỖI NGÀY «fail»
console.log({ disksEc, getQps, ingress, metaBytes, failPerDay });
`,
  },
  java: {
    file: 'Estimate.java',
    source: `// Estimate.java: object storage kiểu S3 cho một công ty lớn
public class Estimate {
  public static void main(String[] args) {
    double objects = 50_000_000_000d;       // 50 tỉ object «size»
    double avgSize = 2_000_000;             // 2 MB trung bình (ảnh, video ngắn, log) «size»
    double logical = objects * avgSize;     // ≈ 100 PB dữ liệu người dùng «size»
    double rawRep = logical * 3;            // 3 bản sao      → ≈ 300 PB đĩa «size»
    double rawEc = logical * (6 + 3) / 6;   // RS(6,3)        → ≈ 150 PB đĩa «size»
    double disk = 20e12;                    // ổ 20 TB «size»
    double disksRep = rawRep / disk;        // ≈ 15,000 ổ «size»
    double disksEc = rawEc / disk;          // ≈ 7,500 ổ «size»

    double putsPerDay = 500_000_000; «qps»
    double putQps = putsPerDay / 86_400;    // ≈ 5,800 PUT/s «qps»
    double getQps = putQps * 10;            // ≈ 58,000 GET/s «qps»
    double ingress = putQps * avgSize;      // ≈ 12 GB/s dữ liệu đổ vào «qps»
    double metaBytes = objects * 1_000;     // ~1 KB metadata mỗi object ≈ 50 TB «qps»

    double afr = 0.015;                     // 1.5% ổ hỏng mỗi năm «fail»
    double failPerDay = disksRep * afr / 365; // ≈ 0.6 ổ chết MỖI NGÀY «fail»
    System.out.printf("%.0f %.0f %.1e %.1e %.2f%n", disksEc, getQps, ingress, metaBytes, failPerDay);
  }
}
`,
  },
  csharp: {
    file: 'Estimate.cs',
    source: `// Estimate.cs: object storage kiểu S3 cho một công ty lớn
double objects = 50_000_000_000;        // 50 tỉ object «size»
double avgSize = 2_000_000;             // 2 MB trung bình (ảnh, video ngắn, log) «size»
double logical = objects * avgSize;     // ≈ 100 PB dữ liệu người dùng «size»
double rawRep = logical * 3;            // 3 bản sao      → ≈ 300 PB đĩa «size»
double rawEc = logical * (6 + 3) / 6;   // RS(6,3)        → ≈ 150 PB đĩa «size»
double disk = 20e12;                    // ổ 20 TB «size»
double disksRep = rawRep / disk;        // ≈ 15,000 ổ «size»
double disksEc = rawEc / disk;          // ≈ 7,500 ổ «size»

double putsPerDay = 500_000_000; «qps»
double putQps = putsPerDay / 86_400;    // ≈ 5,800 PUT/s «qps»
double getQps = putQps * 10;            // ≈ 58,000 GET/s «qps»
double ingress = putQps * avgSize;      // ≈ 12 GB/s dữ liệu đổ vào «qps»
double metaBytes = objects * 1_000;     // ~1 KB metadata mỗi object ≈ 50 TB «qps»

double afr = 0.015;                     // 1.5% ổ hỏng mỗi năm «fail»
double failPerDay = disksRep * afr / 365; // ≈ 0.6 ổ chết MỖI NGÀY «fail»
Console.WriteLine($"{disksEc:N0} ổ EC, {getQps:N0} GET/s, {ingress:E1} B/s, {metaBytes:E1} B, {failPerDay:F2} ổ/ngày");
`,
  },
  rust: {
    file: 'estimate.rs',
    source: `// estimate.rs: object storage kiểu S3 cho một công ty lớn
fn main() {
    let objects = 50_000_000_000f64;        // 50 tỉ object «size»
    let avg_size = 2_000_000f64;            // 2 MB trung bình (ảnh, video ngắn, log) «size»
    let logical = objects * avg_size;       // ≈ 100 PB dữ liệu người dùng «size»
    let raw_rep = logical * 3.0;            // 3 bản sao      → ≈ 300 PB đĩa «size»
    let raw_ec = logical * (6.0 + 3.0) / 6.0; // RS(6,3)      → ≈ 150 PB đĩa «size»
    let disk = 20e12;                       // ổ 20 TB «size»
    let disks_rep = raw_rep / disk;         // ≈ 15,000 ổ «size»
    let disks_ec = raw_ec / disk;           // ≈ 7,500 ổ «size»

    let puts_per_day = 500_000_000f64; «qps»
    let put_qps = puts_per_day / 86_400.0;  // ≈ 5,800 PUT/s «qps»
    let get_qps = put_qps * 10.0;           // ≈ 58,000 GET/s «qps»
    let ingress = put_qps * avg_size;       // ≈ 12 GB/s dữ liệu đổ vào «qps»
    let meta_bytes = objects * 1_000.0;     // ~1 KB metadata mỗi object ≈ 50 TB «qps»

    let afr = 0.015;                        // 1.5% ổ hỏng mỗi năm «fail»
    let fail_per_day = disks_rep * afr / 365.0; // ≈ 0.6 ổ chết MỖI NGÀY «fail»
    println!("{disks_ec:.0} {get_qps:.0} {ingress:.1e} {meta_bytes:.1e} {fail_per_day:.2}");
}
`,
  },
};

const API_TXT = `# ---------- API (kiểu S3) ----------
PUT    /{bucket}/{key}                tải object lên (một lần, ≤ 5 GB)
GET    /{bucket}/{key}                tải về, hỗ trợ Range: bytes=0-1048575
DELETE /{bucket}/{key}
GET    /{bucket}?prefix=photos/       liệt kê theo tiền tố

# multipart cho file lớn
POST /{bucket}/{key}?uploads                   → uploadId
PUT  /{bucket}/{key}?partNumber=3&uploadId=…   mỗi part 5 MB–5 GB, song song
POST /{bucket}/{key}?uploadId=…  [ETag các part] → ghép thành 1 object

# presigned URL: app ký trước, client gọi thẳng storage
https://s3.vn/photos/cat.mp4?X-Expires=900&X-Credential=app1&X-Signature=9f3a…

# ---------- Metadata (chia shard theo bucket + key) ----------
objects(bucket, key, version, size, etag, created_at)   PK(bucket, key, version)
chunks(object_id, idx, chunk_id, size, crc32c)
placement(chunk_id, node_id, role)     -- bản sao 0..2 hoặc mảnh d0..d3, p0, p1
nodes(node_id, rack, capacity, used, last_heartbeat, state)
`;

const STORE: CodeFile['variants'] = {
  go: {
    file: 'storage.go',
    source: `// app: backend CỦA BẠN chỉ ký URL, không chạm vào byte nào của file
func Presign(bucket, key, method string, ttl time.Duration) string { «presign,api»
	exp := time.Now().Add(ttl).Unix() // hết hạn sau 15 phút «presign»
	mac := hmac.New(sha256.New, secret) «presign»
	fmt.Fprintf(mac, "%s\\n%s/%s\\n%d", method, bucket, key, exp) «presign»
	sig := hex.EncodeToString(mac.Sum(nil)) «presign»
	return fmt.Sprintf("https://s3.vn/%s/%s?X-Expires=%d&X-Signature=%s", bucket, key, exp, sig) «presign»
}

// frontend: tầng API của storage (stateless, nhiều máy)
func (s *Store) PutObject(ctx context.Context, bucket, key string, r *http.Request) (string, error) { «api,put»
	if err := verifySignature(r); err != nil { // tính lại HMAC, kiểm hạn «verify»
		return "", err
	}
	var chunks []Chunk
	for data := range split(r.Body, 8<<20) { // chia stream thành chunk 8 MB «split»
		id := newChunkID() «split»
		nodes, _ := s.meta.Place(ctx, id, s.scheme) // node khác rack, còn chỗ «split,place»
		if s.scheme == Replica {
			nodes[0].Write(ctx, id, data, nodes[1:]...) // pipeline n1 → n3 → n5 «pipeline»
		} else {
			frags, _ := s.rs.Split(data) // klauspost/reedsolomon: New(4, 2) «rsenc»
			s.rs.Encode(frags)           // 4 mảnh dữ liệu + 2 mảnh chẵn lẻ «rsenc»
			writeAll(ctx, nodes, id, frags) // errgroup: ghi 6 mảnh song song «rswrite»
		}
		chunks = append(chunks, Chunk{ID: id, Size: len(data), CRC: crc32.Checksum(data, castagnoli)}) «record»
	}
	err := s.meta.Commit(ctx, bucket, key, chunks) // object chỉ "có" sau dòng này «commit»
	return etagOf(chunks), err «commit»
}

func (s *Store) GetObject(ctx context.Context, w io.Writer, bucket, key string) error { «get»
	obj, err := s.meta.Lookup(ctx, bucket, key) // danh sách chunk + vị trí «get»
	if err != nil {
		return err
	}
	for _, c := range obj.Chunks {
		var data []byte
		if s.scheme == Replica {
			data, err = readAny(ctx, c.Replicas) // bản sao gần nhất còn sống «readany»
		} else {
			data, err = s.rsDecode(readFirst(ctx, c.Fragments, 4)) // 4 mảnh bất kỳ là đủ «decode»
		}
		if err != nil || crc32.Checksum(data, castagnoli) != c.CRC { // bit rot → đọc bản khác «crc»
			return ErrCorrupt{c.ID} «crc»
		}
		w.Write(data)
	}
	return nil
}

// metadata: phát hiện node chết và sửa chữa «loop»
func (s *Store) RepairLoop(ctx context.Context) { «loop»
	for range time.Tick(10 * time.Second) { «loop»
		for _, n := range s.meta.Nodes() { «dead»
			if time.Since(n.LastHeartbeat) > deadAfter { «dead»
				markDead(n) «dead»
			}
		}
		for _, c := range underReplicated(ctx) { // chunk thiếu bản sao / mảnh «repair»
			dst := pickNode(c.Nodes) «repair»
			if s.scheme == Replica {
				copyChunk(ctx, c.AnyAlive(), dst) // đọc 1, ghi 1 «repair»
			} else {
				dst.Write(ctx, c.Missing, s.rsRebuild(readFirst(ctx, c.Fragments, 4))) // đọc 4 «repair»
			}
		}
	}
}
`,
  },
  node: {
    file: 'storage.ts',
    source: `// app.ts: backend CỦA BẠN chỉ ký URL, không chạm vào byte nào của file
import { createHmac } from "node:crypto";

export function presign(bucket: string, key: string, method: string, ttl = 900): string { «presign,api»
  const exp = Math.floor(Date.now() / 1000) + ttl;            // hết hạn sau 15 phút «presign»
  const sig = createHmac("sha256", SECRET) «presign»
    .update(method + "\\n" + bucket + "/" + key + "\\n" + exp).digest("hex"); «presign»
  return "https://s3.vn/" + bucket + "/" + key + "?X-Expires=" + exp + "&X-Signature=" + sig; «presign»
}

// frontend.ts: tầng API của storage (stateless, nhiều máy)
export async function putObject(req: PutRequest): Promise<PutResult> { «api,put»
  verifySignature(req);                                       // tính lại HMAC, kiểm hạn «verify»
  const chunks: Chunk[] = [];
  for await (const data of split(req.body, 8 * MB)) {         // chia stream thành chunk 8 MB «split»
    const id = newChunkId(); «split»
    const nodes = await meta.place(id, SCHEME);               // node khác rack, còn chỗ «split,place»
    if (SCHEME === "replica") {
      await nodes[0].write(id, data, { pipeline: nodes.slice(1) }); // n1 → n3 → n5 «pipeline»
    } else {
      const frags = rsEncode(data, 4, 2);                     // 4 mảnh dữ liệu + 2 mảnh chẵn lẻ «rsenc»
      await Promise.all(frags.map((f, i) => nodes[i].write(id + ":" + i, f))); // ghi song song «rswrite»
    }
    chunks.push({ id, size: data.length, crc: crc32c(data) }); «record»
  }
  await meta.commit(req.bucket, req.key, chunks);             // object chỉ "có" sau dòng này «commit»
  return { status: 200, etag: etagOf(chunks) }; «commit»
}

export async function getObject(req: GetRequest, res: Writable) { «get»
  const obj = await meta.lookup(req.bucket, req.key);         // danh sách chunk + vị trí «get»
  for (const c of obj.chunks) {
    const data = SCHEME === "replica"
      ? await readAny(c.replicas)                             // bản sao gần nhất còn sống «readany»
      : rsDecode(await readFirst(c.fragments, 4));            // 4 mảnh bất kỳ là đủ «decode»
    if (crc32c(data) !== c.crc) throw new CorruptChunk(c.id); // bit rot → đọc bản khác «crc»
    res.write(data);
  }
}

// metadata.ts: phát hiện node chết và sửa chữa «loop»
setInterval(async () => { «loop»
  for (const n of nodes) if (Date.now() - n.lastHeartbeat > DEAD_AFTER) markDead(n); «dead»
  for (const c of await underReplicated()) {                  // chunk thiếu bản sao / mảnh «repair»
    const dst = pickNode({ notIn: c.nodes }); «repair»
    if (SCHEME === "replica") await copy(c.anyAlive(), dst);  // đọc 1, ghi 1 «repair»
    else await dst.write(c.missing, rsRebuild(await readFirst(c.fragments, 4))); // đọc 4 «repair»
  }
}, 10_000); «loop»
`,
  },
  java: {
    file: 'StorageService.java',
    source: `// app: backend CỦA BẠN chỉ ký URL, không chạm vào byte nào của file
String presign(String bucket, String key, String method, long ttl) throws GeneralSecurityException { «presign,api»
  long exp = Instant.now().getEpochSecond() + ttl;            // hết hạn sau 15 phút «presign»
  Mac mac = Mac.getInstance("HmacSHA256"); «presign»
  mac.init(new SecretKeySpec(secret, "HmacSHA256")); «presign»
  String sig = HexFormat.of().formatHex(mac.doFinal((method + "\\n" + bucket + "/" + key + "\\n" + exp).getBytes())); «presign»
  return "https://s3.vn/" + bucket + "/" + key + "?X-Expires=" + exp + "&X-Signature=" + sig; «presign»
}

// frontend: tầng API của storage (stateless, nhiều máy)
@PutMapping("/{bucket}/{key}")
ResponseEntity<Void> putObject(@PathVariable String bucket, @PathVariable String key, HttpServletRequest req) throws Exception { «api,put»
  verifySignature(req);                                       // tính lại HMAC, kiểm hạn «verify»
  List<Chunk> chunks = new ArrayList<>();
  for (byte[] data : split(req.getInputStream(), 8 * MB)) {   // chia stream thành chunk 8 MB «split»
    String id = newChunkId(); «split»
    List<Node> nodes = meta.place(id, scheme);                // node khác rack, còn chỗ «split,place»
    if (scheme == Scheme.REPLICA) {
      nodes.get(0).write(id, data, nodes.subList(1, nodes.size())); // pipeline n1 → n3 → n5 «pipeline»
    } else {
      byte[][] frags = rs.encode(data);                       // ReedSolomon(4, 2): 4 dữ liệu + 2 chẵn lẻ «rsenc»
      CompletableFuture.allOf(IntStream.range(0, frags.length) «rswrite»
          .mapToObj(i -> nodes.get(i).writeAsync(id + ":" + i, frags[i])) «rswrite»
          .toArray(CompletableFuture[]::new)).join();         // ghi 6 mảnh song song «rswrite»
    }
    chunks.add(new Chunk(id, data.length, crc32c(data))); «record»
  }
  meta.commit(bucket, key, chunks);                           // object chỉ "có" sau dòng này «commit»
  return ResponseEntity.ok().eTag(etagOf(chunks)).build(); «commit»
}

@GetMapping("/{bucket}/{key}")
void getObject(@PathVariable String bucket, @PathVariable String key, OutputStream out) throws IOException { «get»
  ObjectMeta obj = meta.lookup(bucket, key);                  // danh sách chunk + vị trí «get»
  for (ChunkRef c : obj.chunks()) {
    byte[] data = scheme == Scheme.REPLICA
        ? readAny(c.replicas())                               // bản sao gần nhất còn sống «readany»
        : rs.decode(readFirst(c.fragments(), 4));             // 4 mảnh bất kỳ là đủ «decode»
    if (crc32c(data) != c.crc()) throw new CorruptChunkException(c.id()); // bit rot → đọc bản khác «crc»
    out.write(data);
  }
}

// metadata: phát hiện node chết và sửa chữa «loop»
@Scheduled(fixedDelay = 10_000) «loop»
void repair() { «loop»
  nodes.stream().filter(n -> now() - n.lastHeartbeat() > DEAD_AFTER).forEach(this::markDead); «dead»
  for (ChunkRef c : underReplicated()) {                      // chunk thiếu bản sao / mảnh «repair»
    Node dst = pickNode(c.nodes()); «repair»
    if (scheme == Scheme.REPLICA) copy(c.anyAlive(), dst);   // đọc 1, ghi 1 «repair»
    else dst.write(c.missing(), rs.rebuild(readFirst(c.fragments(), 4))); // đọc 4 «repair»
  }
}
`,
  },
  csharp: {
    file: 'Storage.cs',
    source: `// app: backend CỦA BẠN chỉ ký URL, không chạm vào byte nào của file
string Presign(string bucket, string key, string method, int ttl = 900) «presign,api»
{
    var exp = DateTimeOffset.UtcNow.ToUnixTimeSeconds() + ttl;  // hết hạn sau 15 phút «presign»
    var msg = Encoding.UTF8.GetBytes($"{method}\\n{bucket}/{key}\\n{exp}"); «presign»
    var sig = Convert.ToHexString(HMACSHA256.HashData(secret, msg)).ToLowerInvariant(); «presign»
    return $"https://s3.vn/{bucket}/{key}?X-Expires={exp}&X-Signature={sig}"; «presign»
}

// frontend: tầng API của storage (stateless, nhiều máy)
app.MapPut("/{bucket}/{key}", async (string bucket, string key, HttpRequest req) => «api,put»
{
    VerifySignature(req);                                       // tính lại HMAC, kiểm hạn «verify»
    var chunks = new List<Chunk>();
    await foreach (var data in Split(req.Body, 8 * MB))         // chia stream thành chunk 8 MB «split»
    {
        var id = NewChunkId(); «split»
        var nodes = await meta.PlaceAsync(id, scheme);          // node khác rack, còn chỗ «split,place»
        if (scheme == Scheme.Replica)
            await nodes[0].WriteAsync(id, data, pipeline: nodes[1..]); // n1 → n3 → n5 «pipeline»
        else
        {
            var frags = rs.Encode(data, dataShards: 4, parityShards: 2); // 4 dữ liệu + 2 chẵn lẻ «rsenc»
            await Task.WhenAll(frags.Select((f, i) => nodes[i].WriteAsync($"{id}:{i}", f))); // ghi song song «rswrite»
        }
        chunks.Add(new Chunk(id, data.Length, Crc32C(data))); «record»
    }
    await meta.CommitAsync(bucket, key, chunks);                // object chỉ "có" sau dòng này «commit»
    return Results.Ok(new { etag = ETagOf(chunks) }); «commit»
});

app.MapGet("/{bucket}/{key}", async (string bucket, string key, HttpResponse res) => «get»
{
    var obj = await meta.LookupAsync(bucket, key);              // danh sách chunk + vị trí «get»
    foreach (var c in obj.Chunks)
    {
        var data = scheme == Scheme.Replica
            ? await ReadAnyAsync(c.Replicas)                    // bản sao gần nhất còn sống «readany»
            : rs.Decode(await ReadFirstAsync(c.Fragments, 4));  // 4 mảnh bất kỳ là đủ «decode»
        if (Crc32C(data) != c.Crc) throw new CorruptChunkException(c.Id); // bit rot → đọc bản khác «crc»
        await res.Body.WriteAsync(data);
    }
});

// metadata (BackgroundService): phát hiện node chết và sửa chữa «loop»
using var timer = new PeriodicTimer(TimeSpan.FromSeconds(10)); «loop»
while (await timer.WaitForNextTickAsync(ct)) «loop»
{
    foreach (var n in nodes.Where(n => Now() - n.LastHeartbeat > DeadAfter)) MarkDead(n); «dead»
    foreach (var c in await UnderReplicatedAsync())             // chunk thiếu bản sao / mảnh «repair»
    {
        var dst = PickNode(notIn: c.Nodes); «repair»
        if (scheme == Scheme.Replica) await CopyAsync(c.AnyAlive(), dst); // đọc 1, ghi 1 «repair»
        else await dst.WriteAsync(c.Missing, rs.Rebuild(await ReadFirstAsync(c.Fragments, 4))); // đọc 4 «repair»
    }
}
`,
  },
  rust: {
    file: 'storage.rs',
    source: `// app: backend CỦA BẠN chỉ ký URL, không chạm vào byte nào của file
fn presign(bucket: &str, key: &str, method: &str, ttl: u64) -> String { «presign,api»
    let exp = now_secs() + ttl;                                 // hết hạn sau 15 phút «presign»
    let mut mac = Hmac::<Sha256>::new_from_slice(SECRET).unwrap(); «presign»
    mac.update(format!("{method}\\n{bucket}/{key}\\n{exp}").as_bytes()); «presign»
    let sig = hex::encode(mac.finalize().into_bytes()); «presign»
    format!("https://s3.vn/{bucket}/{key}?X-Expires={exp}&X-Signature={sig}") «presign»
}

// frontend: tầng API của storage (stateless, nhiều máy)
async fn put_object(State(s): State<Store>, Path((bucket, key)): Path<(String, String)>, req: Request) -> Result<String, StoreError> { «api,put»
    verify_signature(&req)?;                                    // tính lại HMAC, kiểm hạn «verify»
    let mut chunks = Vec::new();
    let mut body = split(req.into_body(), 8 * MB);              // chia stream thành chunk 8 MB «split»
    while let Some(data) = body.try_next().await? { «split»
        let id = new_chunk_id(); «split»
        let nodes = s.meta.place(&id, s.scheme).await?;         // node khác rack, còn chỗ «split,place»
        if s.scheme == Scheme::Replica {
            nodes[0].write(&id, &data, &nodes[1..]).await?;     // pipeline n1 → n3 → n5 «pipeline»
        } else {
            let mut frags = to_shards(&data, 4, 2);             // reed-solomon-erasure: 4 dữ liệu + 2 chẵn lẻ «rsenc»
            s.rs.encode(&mut frags)?; «rsenc»
            try_join_all(frags.iter().enumerate().map(|(i, f)| nodes[i].write_frag(&id, i, f))).await?; // ghi song song «rswrite»
        }
        chunks.push(Chunk { size: data.len(), crc: crc32c::crc32c(&data), id }); «record»
    }
    s.meta.commit(&bucket, &key, &chunks).await?;               // object chỉ "có" sau dòng này «commit»
    Ok(etag_of(&chunks)) «commit»
}

async fn get_object(State(s): State<Store>, Path((bucket, key)): Path<(String, String)>) -> Result<Vec<u8>, StoreError> { «get»
    let obj = s.meta.lookup(&bucket, &key).await?;              // danh sách chunk + vị trí «get»
    let mut out = Vec::with_capacity(obj.size);
    for c in &obj.chunks {
        let data = match s.scheme {
            Scheme::Replica => read_any(&c.replicas).await?,     // bản sao gần nhất còn sống «readany»
            Scheme::Ec => s.rs_decode(read_first(&c.fragments, 4).await?)?, // 4 mảnh bất kỳ là đủ «decode»
        };
        if crc32c::crc32c(&data) != c.crc { return Err(StoreError::Corrupt(c.id.clone())); } // bit rot → đọc bản khác «crc»
        out.extend_from_slice(&data);
    }
    Ok(out)
}

// metadata: phát hiện node chết và sửa chữa «loop»
async fn repair_loop(s: Store) -> anyhow::Result<()> { «loop»
    let mut tick = tokio::time::interval(Duration::from_secs(10)); «loop»
    loop {
        tick.tick().await;
        for n in s.meta.nodes().await?.iter().filter(|n| n.last_heartbeat.elapsed() > DEAD_AFTER) { mark_dead(n).await?; } «dead»
        for c in under_replicated().await? {                    // chunk thiếu bản sao / mảnh «repair»
            let dst = pick_node(&c.nodes); «repair»
            match s.scheme {
                Scheme::Replica => copy(c.any_alive(), &dst).await?, // đọc 1, ghi 1 «repair»
                Scheme::Ec => dst.write(&c.missing, &s.rs_rebuild(read_first(&c.fragments, 4).await?)?, &[]).await?, // đọc 4 «repair»
            }
        }
    }
}
`,
  },
};

const SRC: Record<string, string> = { 'api.txt': API_TXT };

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

const E = (() => {
  const objects = 50e9;
  const logical = objects * 2e6;
  const rawRep = logical * 3;
  const rawEc = (logical * 9) / 6;
  const disk = 20e12;
  const disksRep = rawRep / disk;
  const disksEc = rawEc / disk;
  const put = 500e6 / 86400;
  const get = put * 10;
  const ingress = put * 2e6;
  const meta = objects * 1000;
  const failDay = (disksRep * 0.015) / 365;
  return { logical, rawRep, rawEc, disksRep, disksEc, put, get, ingress, meta, failDay };
})();
const pb = (n: number) => `${Math.round(n / 1e15)} PB`;
const kk = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)));
const num = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

const EST_ROWS = [
  { what: 'Dữ liệu', calc: '50 tỉ object × 2 MB', val: `≈ ${pb(E.logical)}`, so: 'Không máy nào chứa nổi: tách metadata và dữ liệu, rải trên hàng nghìn node' },
  { what: '3 bản sao', calc: `${pb(E.logical)} × 3 ÷ 20 TB/ổ`, val: `≈ ${pb(E.rawRep)} · ${num(E.disksRep)} ổ`, so: 'Đơn giản, đọc nhanh, nhưng trả gấp 3 tiền đĩa' },
  { what: 'Erasure coding', calc: `${pb(E.logical)} × 9/6 (RS 6+3)`, val: `≈ ${pb(E.rawEc)} · ${num(E.disksEc)} ổ`, so: 'Tiết kiệm một nửa đĩa, chịu được 3 ổ hỏng; đổi lại CPU và sửa chữa tốn mạng' },
  { what: 'QPS', calc: '500 triệu PUT/ngày, GET ×10', val: `≈ ${kk(E.put)} PUT/s · ${kk(E.get)} GET/s`, so: 'Front-end stateless scale ngang; metadata phải chịu ~64k tra cứu/s' },
  { what: 'Băng thông vào', calc: `${kk(E.put)}/s × 2 MB`, val: `≈ ${Math.round(E.ingress / 1e9)} GB/s (×3 nội bộ)`, so: 'Không đi qua app server: client tải thẳng lên storage (presigned URL)' },
  { what: 'Metadata', calc: '50 tỉ × ~1 KB', val: `≈ ${Math.round(E.meta / 1e12)} TB`, so: 'Một DB không đủ: chia shard theo (bucket, key)' },
  { what: 'Ổ hỏng', calc: `${num(E.disksRep)} ổ × 1.5%/năm ÷ 365`, val: `≈ ${E.failDay.toFixed(1)} ổ / ngày`, so: 'Hỏng là chuyện hằng ngày: sửa chữa phải tự động' },
];

/* ---------------- Mô hình ---------------- */

type Node = 'client' | 'app' | 'front' | 'meta' | 'data';
type NodeId = 'n1' | 'n2' | 'n3' | 'n4' | 'n5' | 'n6' | 'n7';
const NODE_IDS: NodeId[] = ['n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7'];
const RACK: Record<NodeId, string> = { n1: 'A', n2: 'A', n3: 'B', n4: 'B', n5: 'C', n6: 'C', n7: 'C' };

interface Stat {
  text: string;
  tone: Tone;
}
interface Frag {
  label: string;
  tone: Tone;
}
interface Pk {
  key: string;
  at: Node | NodeId;
  layers: PacketLayer[];
  caption?: string;
}

interface S {
  phase: number;
  view: 'req' | 'est' | 'api' | 'arch';
  req: number;
  est: number;
  apiHl: 'api' | 'meta';
  shown: Node[];
  hl: (Node | NodeId)[];
  pkts: Pk[];
  client: Stat[];
  app: Stat[];
  front: Stat[];
  nodes: Record<NodeId, Frag[]>;
  dead: NodeId[];
  meta: string[][];
  metaHl: number;
  metaState: string;
  raw: number;
  health: Stat;
  status: Stat;
}

const PHASES = ['Yêu cầu', 'Ước lượng', 'API & dữ liệu', 'Kiến trúc', 'Upload', 'Download', 'Hỏng node', 'Scale'];

/** Chunk của file demo cat.mp4 (20 MB, chunk 8 MB). */
const CHUNKS = [
  { id: 'c1', mb: 8 },
  { id: 'c2', mb: 8 },
  { id: 'c3', mb: 4 },
];
const REP: Record<string, NodeId[]> = { c1: ['n1', 'n3', 'n5'], c2: ['n2', 'n4', 'n6'], c3: ['n2', 'n3', 'n7'] };
const EC: Record<string, NodeId[]> = {
  c1: ['n1', 'n2', 'n3', 'n4', 'n5', 'n6'],
  c2: ['n2', 'n3', 'n4', 'n5', 'n6', 'n7'],
  c3: ['n3', 'n4', 'n5', 'n6', 'n7', 'n1'],
};
const FRAG = ['d0', 'd1', 'd2', 'd3', 'p0', 'p1'];
const DEAD: NodeId = 'n2';

function emptyNodes(): Record<NodeId, Frag[]> {
  return { n1: [], n2: [], n3: [], n4: [], n5: [], n6: [], n7: [] };
}

function build(inputs: Record<string, unknown>) {
  const ec = String(inputs.scheme ?? 'replica') === 'ec';
  const fail = inputs.fail === true;
  const place = ec ? EC : REP;
  const overhead = ec ? 1.5 : 3;
  const schemeName = ec ? 'erasure coding RS(4,2)' : '3 bản sao';
  const metaRow = (c: string, mb: number) => [`${c} · ${mb} MB`, ec ? `${place[c][0]}–${place[c][3]} + ${place[c].slice(4).join(' ')}` : place[c].join(' ')];

  const r = recorder<S>({
    phase: 0,
    view: 'req',
    req: 0,
    est: 0,
    apiHl: 'api',
    shown: [],
    hl: [],
    pkts: [],
    client: [],
    app: [],
    front: [],
    nodes: emptyNodes(),
    dead: [],
    meta: [],
    metaHl: -1,
    metaState: '',
    raw: 0,
    health: { text: 'đủ', tone: 'ok' },
    status: { text: 'Bắt đầu: object storage là "ổ cứng vô hạn" qua HTTP', tone: 'muted' },
  });
  const s = r.state;
  const st = (text: string, tone: Tone = 'muted') => {
    s.status = { text, tone };
  };
  const writeChunk = (c: string, mb: number) => {
    place[c].forEach((n, i) => s.nodes[n].push({ label: ec ? `${c}·${FRAG[i]}` : `${c} (${mb} MB)`, tone: ec && i >= 4 ? 'dns' : 'net' }));
    s.raw += mb * overhead;
  };

  /* ================= 1. Yêu cầu ================= */
  r.step({
    title: 'Đề bài: lưu trữ object kiểu S3',
    note: (
      <>
        <p>
          <i>"Thiết kế dịch vụ lưu file kiểu Amazon S3: tải lên, tải về qua HTTP, dung lượng không giới hạn, không bao giờ mất dữ liệu."</i>{' '}
          Đây là bài về <b>độ bền</b> (durability) và <b>chi phí đĩa</b>, không phải về độ trễ.
        </p>
        <p>
          Bạn đang xem với <b>{schemeName}</b>, {fail ? <b>có một node chết giữa chừng</b> : <b>mọi node khoẻ</b>}. Đổi trong Inputs.
        </p>
      </>
    ),
    log: log.app('đề bài: object storage'),
  });

  r.step(
    {
      title: 'Yêu cầu chức năng',
      note: (
        <>
          <p>
            Bucket chứa object, mỗi object định danh bằng <code>key</code> (chuỗi bất kỳ, dấu <code>/</code> chỉ là ký tự, không có thư mục
            thật). PUT, GET (kể cả đọc một đoạn bằng <code>Range</code>), DELETE, liệt kê theo tiền tố. File lớn tải theo nhiều phần song song
            (multipart). Cho phép người ngoài tải lên/tải về tạm thời mà không lộ khoá bí mật (presigned URL).
          </p>
          <p>Ngoài phạm vi: sửa một phần object (object là bất biến, muốn sửa thì ghi đè cả object), tìm kiếm nội dung, hệ thống file POSIX.</p>
        </>
      ),
      log: log.app('chức năng: PUT/GET/DELETE/LIST, multipart, presigned'),
    },
    () => {
      s.req = 1;
    },
  );

  r.step(
    {
      title: 'Yêu cầu phi chức năng: độ bền trên hết',
      note: (
        <>
          <p>
            <b>Không mất dữ liệu</b> (S3 công bố thiết kế cho độ bền 99.999999999%, "11 số 9"), sẵn sàng cao, mở rộng tới hàng trăm PB,{' '}
            <b>chi phí mỗi GB thấp</b>. Đọc ngay sau khi ghi phải thấy dữ liệu mới (read-after-write).
          </p>
          <p>
            Độ trễ chỉ cần "đủ tốt" (vài chục ms tới byte đầu tiên). Hai lực kéo chính: độ bền muốn nhiều bản sao, chi phí muốn ít byte trên
            đĩa. Erasure coding là cách gỡ nút thắt đó.
          </p>
        </>
      ),
      log: log.app('phi chức năng: durability 11 số 9, chi phí/GB, read-after-write'),
    },
    () => {
      s.req = 2;
      st('Độ bền ↔ chi phí đĩa: lực kéo chính của bài', 'app');
    },
  );

  /* ================= 2. Ước lượng ================= */
  r.step(
    {
      title: `Ước lượng: ${pb(E.logical)}, và giá của mỗi bản sao`,
      note: (
        <>
          <p>
            50 tỉ object × 2 MB ≈ <b>{pb(E.logical)}</b>. Nhân 3 bản sao: {pb(E.rawRep)} đĩa, ~{num(E.disksRep)} ổ 20 TB. Erasure coding RS(6,3)
            (6 mảnh dữ liệu + 3 mảnh chẵn lẻ) chỉ cần ×1.5: {pb(E.rawEc)}, ~{num(E.disksEc)} ổ.
          </p>
          <p>
            Chênh nhau ~{num(E.disksRep - E.disksEc)} ổ đĩa, cộng điện, máy chủ, rack. Ở quy mô này, hệ số lưu trữ là con số quyết định chi phí của
            cả công ty.
          </p>
        </>
      ),
      code: 'estimate:@size',
      log: log.app(`rep ${pb(E.rawRep)} vs EC ${pb(E.rawEc)}`),
    },
    () => {
      s.phase = 1;
      s.view = 'est';
      s.est = 3;
    },
  );

  r.step(
    {
      title: 'Ước lượng: QPS, băng thông, metadata',
      note: (
        <>
          <p>
            ~{kk(E.put)} PUT/s và ~{kk(E.get)} GET/s. Dữ liệu đổ vào ~{Math.round(E.ingress / 1e9)} GB/s: nếu đi qua app server của bạn thì
            app server chỉ còn làm mỗi việc chuyển byte. Vì vậy client sẽ tải <b>thẳng</b> lên storage.
          </p>
          <p>
            Metadata (tên, kích thước, chunk nằm ở đâu) ~{Math.round(E.meta / 1e12)} TB và bị hỏi ở <b>mọi</b> request: nó phải chia shard và
            tách khỏi dữ liệu.
          </p>
        </>
      ),
      code: 'estimate:@qps',
      log: log.app(`put ${kk(E.put)}/s · get ${kk(E.get)}/s · meta ${Math.round(E.meta / 1e12)} TB`),
    },
    () => {
      s.est = 6;
    },
  );

  r.step(
    {
      title: `Ước lượng: ~${E.failDay.toFixed(1)} ổ chết mỗi ngày`,
      note: (
        <p>
          Với tỉ lệ hỏng 1.5%/năm và ~{num(E.disksRep)} ổ, trung bình mỗi ngày có ~{E.failDay.toFixed(1)} ổ chết, chưa kể máy, nguồn, switch.
          Hỏng hóc không phải sự cố hiếm mà là <b>chế độ hoạt động bình thường</b>: phát hiện và sửa chữa phải hoàn toàn tự động, và phải xong
          trước khi ổ thứ hai, thứ ba cùng nhóm hỏng theo.
        </p>
      ),
      code: 'estimate:@fail',
      log: log.warn(`≈ ${E.failDay.toFixed(1)} ổ chết/ngày`),
    },
    () => {
      s.est = 7;
      st('Hỏng là chuyện hằng ngày → sửa chữa tự động', 'app');
    },
  );

  /* ================= 3. API & dữ liệu ================= */
  r.step(
    {
      title: 'API: PUT/GET, multipart, presigned URL',
      note: (
        <>
          <p>
            API kiểu S3: đường dẫn là <code>/{'{bucket}/{key}'}</code>. File lớn dùng multipart: khởi tạo lấy <code>uploadId</code>, tải các
            part song song (part hỏng thì chỉ tải lại part đó), rồi gửi danh sách ETag để ghép.
          </p>
          <p>
            Presigned URL là URL có sẵn chữ ký HMAC và hạn dùng: app của bạn ký, đưa cho client, client gọi thẳng storage. Chữ ký phủ cả
            method, bucket, key và hạn, nên không đổi được sang file khác (bài <a href="#/lesson/file-upload">Upload file</a>).
          </p>
        </>
      ),
      code: at('api.txt', 'PUT    /{bucket}/{key}..X-Signature=9f3a'),
      log: log.app('PUT/GET /{bucket}/{key}, multipart, presigned'),
    },
    () => {
      s.phase = 2;
      s.view = 'api';
      s.apiHl = 'api';
    },
  );

  r.step(
    {
      title: 'Dữ liệu: metadata tách khỏi byte',
      note: (
        <>
          <p>
            Metadata nhỏ, nhiều, cần truy vấn (liệt kê theo tiền tố, đổi version) → DB phân mảnh theo <code>(bucket, key)</code>. Byte thì to,
            không cần truy vấn, chỉ cần lưu bền → chia thành <b>chunk</b> (ở đây 8 MB) rải trên các data node.
          </p>
          <p>
            Bảng <code>placement</code> nói chunk nằm trên node nào; bảng <code>nodes</code> theo dõi heartbeat. Mỗi chunk có checksum CRC32C
            để phát hiện dữ liệu bị hỏng âm thầm (bit rot).
          </p>
        </>
      ),
      code: at('api.txt', 'objects(bucket..nodes(node_id'),
      log: log.app('objects → chunks → placement → nodes'),
    },
    () => {
      s.apiHl = 'meta';
      st('Metadata: nhỏ, cần truy vấn. Dữ liệu: to, chỉ cần bền', 'app');
    },
  );

  /* ================= 4. Kiến trúc ================= */
  r.step(
    {
      title: 'Kiến trúc: client, app backend, storage front-end',
      note: (
        <p>
          App backend của bạn (giữ khoá bí mật) chỉ ký presigned URL. Storage front-end là tầng API <b>stateless</b>: kiểm chữ ký, chia
          stream thành chunk, điều phối ghi/đọc. Thêm máy front-end khi băng thông tăng.
        </p>
      ),
      code: 'storage:@api',
      log: log.app('+ client, app backend, storage front-end'),
    },
    () => {
      s.phase = 3;
      s.view = 'arch';
      s.shown = ['client', 'app', 'front'];
      s.hl = ['client', 'app', 'front'];
    },
  );

  r.step(
    {
      title: 'Thêm metadata service',
      note: (
        <p>
          Metadata service giữ cây <code>object → chunk → node</code>, chọn node cho chunk mới (khác rack, còn chỗ), nhận heartbeat của data
          node, và điều phối sửa chữa. Phía sau là DB chia shard có replica; đây là thành phần cần nhất quán mạnh nhất cả hệ thống.
        </p>
      ),
      code: 'storage:@place',
      log: log.app('+ metadata service (placement, heartbeat, repair)'),
    },
    () => {
      s.shown.push('meta');
      s.hl = ['front', 'meta'];
    },
  );

  r.step(
    {
      title: 'Thêm 7 data node ở 3 rack',
      note: (
        <>
          <p>
            Data node chỉ biết lưu và trả các khối byte theo id, gửi heartbeat 3 giây một lần. Ở đây vẽ 7 node chia vào rack A, B, C (thực tế
            là hàng nghìn node ở nhiều zone). Đặt bản sao <b>khác rack</b> để mất nguồn hay switch của một rack không mất dữ liệu.
          </p>
          <p className="muted">
            Mô phỏng dùng RS(4,2) thay cho RS(6,3) để vừa 7 node; cả hai cùng hệ số ×1.5.
          </p>
        </>
      ),
      code: at('api.txt', 'nodes(node_id'),
      log: log.app('+ data node n1..n7 (rack A, B, C)'),
    },
    () => {
      s.shown.push('data');
      s.hl = ['meta', 'data'];
    },
  );

  r.step(
    {
      title: ec ? 'Chọn cách lưu: erasure coding RS(4,2)' : 'Chọn cách lưu: 3 bản sao',
      note: ec ? (
        <>
          <p>
            Mỗi chunk chia thành <b>4 mảnh dữ liệu</b> và tính thêm <b>2 mảnh chẵn lẻ</b> (Reed-Solomon). Từ <b>4 mảnh bất kỳ</b> trong 6 là
            dựng lại được chunk. 6 mảnh nằm trên 6 node khác nhau: chịu được 2 node chết, tốn ×1.5 dung lượng.
          </p>
          <p>
            Mã "hệ thống" (systematic): 4 mảnh dữ liệu chính là dữ liệu gốc cắt ra, nên đọc bình thường không cần giải mã. Chỉ khi thiếu mảnh
            mới phải tính toán.
          </p>
        </>
      ) : (
        <>
          <p>
            Mỗi chunk được ghi nguyên vẹn lên <b>3 node ở 3 rack khác nhau</b>. Chịu được 2 node chết, tốn ×3 dung lượng. Đọc từ bản nào cũng
            được, sửa chữa chỉ cần chép 1 bản.
          </p>
          <p>Đơn giản, nhanh, và là lựa chọn hợp lý cho dữ liệu nóng hoặc object nhỏ; còn cho dữ liệu lớn, lạnh thì quá đắt.</p>
        </>
      ),
      code: ec ? 'storage:@rsenc' : 'storage:@pipeline',
      log: log.app(ec ? 'scheme: RS(4,2), overhead ×1.5' : 'scheme: 3 replicas, overhead ×3'),
    },
    () => {
      s.hl = ['data'];
      st(ec ? 'RS(4,2): 6 mảnh, cần 4 bất kỳ, ×1.5' : '3 bản sao khác rack, ×3', 'app');
    },
  );

  /* ================= 5. Upload ================= */
  r.step(
    {
      title: 'Client xin presigned URL từ app backend',
      note: (
        <>
          <p>
            Người dùng chọn <code>cat.mp4</code> (20 MB). Client hỏi app backend; app kiểm tra quyền của người dùng, rồi ký URL cho đúng{' '}
            <code>PUT photos/cat.mp4</code>, hạn 15 phút. App <b>không nhận byte nào</b> của file.
          </p>
          <p className="muted">
            Ai có URL đều dùng được tới khi hết hạn, nên hạn phải ngắn và URL không được ghi vào log công khai.
          </p>
        </>
      ),
      code: 'storage:@presign',
      log: log.app('presign(PUT, photos/cat.mp4, ttl=900s)'),
    },
    () => {
      s.phase = 4;
      s.hl = ['client', 'app'];
      s.app = [{ text: 'ký HMAC, hạn 15 phút', tone: 'app' }];
      s.client = [{ text: 'cat.mp4 · 20 MB', tone: 'app' }];
      s.pkts = [{ key: 'u', at: 'app', layers: [{ text: 'URL', tone: 'app' }, { text: 'sig=9f3a…', tone: 'dns' }] }];
      st('Upload: app chỉ ký, không chuyển byte', 'app');
    },
  );

  r.step(
    {
      title: 'PUT thẳng tới storage: front-end kiểm chữ ký',
      note: (
        <p>
          Client PUT 20 MB tới storage. Front-end dùng cùng khoá bí mật tính lại HMAC trên method, bucket, key, hạn: khớp và chưa hết hạn thì
          nhận. Sửa một ký tự trong key là chữ ký sai. Băng thông upload đi thẳng vào hạ tầng storage, không qua app.
        </p>
      ),
      code: 'storage:@verify',
      log: log.net('PUT /photos/cat.mp4?X-Signature=… (20 MB) → chữ ký ✓'),
    },
    () => {
      s.hl = ['client', 'front'];
      s.app = [];
      s.front = [{ text: 'chữ ký ✓ · hạn ✓', tone: 'ok' }];
      s.pkts = [{ key: 'u', at: 'front', layers: [{ text: 'PUT', tone: 'app' }, { text: 'cat.mp4', tone: 'net' }], caption: '20 MB' }];
    },
  );

  r.step(
    {
      title: 'Chia thành 3 chunk, hỏi metadata chỗ đặt',
      note: (
        <>
          <p>
            Front-end đọc stream và cắt thành chunk 8 MB: <code>c1</code> 8 MB, <code>c2</code> 8 MB, <code>c3</code> 4 MB, tính CRC32C cho
            từng chunk. Không cần giữ cả file trong RAM: chunk đầy là gửi đi.
          </p>
          <p>
            Metadata service chọn node cho từng chunk theo luật: {ec ? '6 node khác nhau' : '3 rack khác nhau'}, ưu tiên node còn nhiều chỗ và
            đang rảnh.
          </p>
        </>
      ),
      code: 'storage:@split',
      log: log.app(`split 8 MB → c1, c2, c3 · place(${ec ? 'RS 4+2' : '×3'})`),
    },
    () => {
      s.hl = ['front', 'meta'];
      s.front = [
        { text: 'chữ ký ✓ · hạn ✓', tone: 'ok' },
        { text: 'chunk c1 c2 c3', tone: 'app' },
      ];
      s.meta = [['photos/cat.mp4', 'đang ghi…'], ...CHUNKS.map((c) => metaRow(c.id, c.mb))];
      s.metaHl = 1;
      s.metaState = 'chưa commit';
      s.pkts = [{ key: 'u', at: 'meta', layers: [{ text: 'place', tone: 'dns' }, { text: 'c1 c2 c3', tone: 'app' }] }];
    },
  );

  r.step(
    {
      title: ec ? 'Ghi c1: mã hoá thành 6 mảnh, ghi song song' : 'Ghi c1: pipeline n1 → n3 → n5',
      note: ec ? (
        <>
          <p>
            Front-end cắt c1 (8 MB) thành 4 mảnh 2 MB (<code>d0..d3</code>) và tính 2 mảnh chẵn lẻ (<code>p0, p1</code>, màu tím). 6 mảnh ghi{' '}
            <b>song song</b> lên n1…n6. Tổng ghi 12 MB cho 8 MB dữ liệu.
          </p>
          <p>Chỉ trả "đã ghi" khi đủ mảnh đã xuống đĩa (fsync), không phải khi mới nằm trong RAM của node.</p>
        </>
      ) : (
        <>
          <p>
            Front-end gửi c1 tới n1; n1 vừa ghi vừa chuyển tiếp tới n3, n3 chuyển tới n5 (chain/pipeline replication, như HDFS). Băng thông ra
            khỏi front-end chỉ 1 lần thay vì 3. Ghi xong cả 3 (fsync) mới báo thành công.
          </p>
          <p>Tổng ghi 24 MB cho 8 MB dữ liệu.</p>
        </>
      ),
      code: ec ? 'storage:@rsenc,@rswrite' : 'storage:@pipeline',
      log: log.app(ec ? 'c1 → d0..d3 + p0,p1 → n1..n6' : 'c1 → n1 → n3 → n5 (fsync ×3)'),
    },
    () => {
      s.hl = ['front', 'data', ...place.c1];
      writeChunk('c1', 8);
      s.metaHl = 1;
      s.pkts = ec
        ? place.c1.map((n, i) => ({ key: 'f' + i, at: n, layers: [{ text: `c1·${FRAG[i]}`, tone: (i >= 4 ? 'dns' : 'net') as Tone }] }))
        : place.c1.map((n, i) => ({ key: 'f' + i, at: n, layers: [{ text: 'c1', tone: 'net' as Tone }], caption: i ? `từ ${place.c1[i - 1]}` : 'từ front' }));
    },
  );

  r.step(
    {
      title: 'Ghi c2, c3 theo cùng cách',
      note: (
        <p>
          c2 và c3 đi cùng đường, có thể song song với c1. Kết quả: {ec ? '18 mảnh' : '9 bản sao'} trên 7 node, tổng{' '}
          <b>{20 * overhead} MB</b> đĩa cho 20 MB dữ liệu (×{overhead}). Mỗi node chỉ thấy vài khối byte rời rạc, không biết chúng thuộc file
          nào: chỉ metadata biết.
        </p>
      ),
      code: 'storage:@record',
      log: log.app(`c2, c3 xong · đĩa dùng ${20 * overhead} MB (×${overhead})`),
    },
    () => {
      writeChunk('c2', 8);
      writeChunk('c3', 4);
      s.hl = ['front', 'data'];
      s.metaHl = -1;
      s.front = [
        { text: 'chữ ký ✓ · hạn ✓', tone: 'ok' },
        { text: '3/3 chunk đã ghi', tone: 'ok' },
      ];
      s.pkts = [];
    },
  );

  r.step(
    {
      title: 'Commit metadata: object xuất hiện "một phát"',
      note: (
        <>
          <p>
            Chỉ khi mọi chunk đã bền, front-end mới ghi dòng <code>objects</code> + danh sách chunk vào metadata trong <b>một giao dịch</b>. Trước
            dòng này, GET trả 404; sau dòng này, GET thấy đủ 20 MB. Không ai thấy một object ghi dở.
          </p>
          <p>
            Nếu front-end chết giữa chừng, các chunk đã ghi thành "mồ côi" (không object nào trỏ tới); một job dọn rác quét và xoá chúng sau
            một khoảng thời gian. Trả <code>200</code> kèm ETag (MD5) để client kiểm tra.
          </p>
        </>
      ),
      code: 'storage:@commit',
      log: log.ok('commit photos/cat.mp4 v1 · 200 ETag "a41f…"'),
    },
    () => {
      s.hl = ['front', 'meta', 'client'];
      s.meta[0] = ['photos/cat.mp4 v1', '20 MB ✓'];
      s.metaHl = 0;
      s.metaState = 'đã commit';
      s.client = [{ text: '200 ETag a41f…', tone: 'ok' }];
      s.pkts = [{ key: 'u', at: 'client', layers: [{ text: '200', tone: 'ok' }, { text: 'ETag', tone: 'app' }] }];
      st('Upload xong: metadata commit là điểm "có hay không"', 'ok');
    },
  );

  r.step(
    {
      title: 'File 5 GB thì sao: multipart upload',
      note: (
        <>
          <p>
            Một PUT 5 GB qua mạng di động gần như chắc chắn đứt giữa chừng và phải làm lại từ đầu. Multipart: client xin <code>uploadId</code>,
            cắt file thành các part (vd 100 MB), tải <b>song song</b> nhiều part, part nào lỗi chỉ tải lại part đó. Mỗi part đi đúng luồng vừa
            xem.
          </p>
          <p>
            Cuối cùng gửi danh sách ETag để ghép: metadata chỉ nối danh sách chunk của các part, không chép byte nào. Upload bỏ dở được dọn bởi
            luật vòng đời (vd xoá sau 7 ngày) để không tốn đĩa âm thầm.
          </p>
        </>
      ),
      code: at('api.txt', 'POST /{bucket}/{key}?uploads..POST /{bucket}/{key}?uploadId'),
      log: log.app('multipart: init → part 1..50 song song → complete'),
    },
    () => {
      s.hl = ['client', 'front'];
      s.client = [
        { text: 'part 1 ✓  part 2 ✓', tone: 'ok' },
        { text: 'part 3 ✗ → gửi lại', tone: 'danger' },
      ];
      s.metaHl = -1;
      s.pkts = [{ key: 'mp', at: 'front', layers: [{ text: 'part 3', tone: 'app' }, { text: 'uploadId', tone: 'dns' }] }];
      st('Multipart: song song, lỗi part nào làm lại part đó', 'app');
    },
  );

  /* ================= 6. Download ================= */
  r.step(
    {
      title: 'GET: tra metadata lấy danh sách chunk',
      note: (
        <p>
          Một người xem video. Request GET (thường qua <a href="#/lesson/cdn">CDN</a> cho file công khai, hoặc presigned URL cho file riêng)
          tới front-end; front-end hỏi metadata: object có 3 chunk, nằm ở đâu, checksum bao nhiêu. Metadata nằm trên đường nóng của mọi request,
          nên nó được cache mạnh.
        </p>
      ),
      code: 'storage:@get',
      log: log.net('GET /photos/cat.mp4 → lookup 3 chunk'),
    },
    () => {
      s.phase = 5;
      s.hl = ['client', 'front', 'meta'];
      s.client = [];
      s.front = [{ text: 'lookup: 3 chunk', tone: 'app' }];
      s.metaHl = 0;
      s.pkts = [{ key: 'g', at: 'meta', layers: [{ text: 'lookup', tone: 'dns' }, { text: 'cat.mp4', tone: 'app' }] }];
      st('Download: metadata trước, byte sau', 'app');
    },
  );

  const readNodes = (c: string) => (ec ? place[c].slice(0, 4) : [place[c][0]]);
  r.step(
    {
      title: ec ? 'Đọc 4 mảnh dữ liệu mỗi chunk, ghép lại' : 'Đọc mỗi chunk từ một bản sao',
      note: ec ? (
        <p>
          Với mã hệ thống, front-end đọc 4 mảnh dữ liệu <code>d0..d3</code> của từng chunk (song song từ 4 node), nối lại, không cần giải mã.
          Mảnh chẵn lẻ không bị đọc khi mọi thứ khoẻ. Kiểm CRC rồi stream về client theo thứ tự.
        </p>
      ) : (
        <p>
          Front-end đọc mỗi chunk từ <b>một</b> bản sao (gần nhất, ít tải nhất), các chunk song song với nhau, kiểm CRC rồi stream về client.
          Nếu CRC sai (bit rot), đọc bản khác và báo để sửa bản hỏng.
        </p>
      ),
      code: ec ? 'storage:@decode,@crc' : 'storage:@readany,@crc',
      log: log.ok(ec ? 'đọc d0..d3 × 3 chunk → 20 MB' : 'đọc c1@n1, c2@n2, c3@n2 → 20 MB'),
    },
    () => {
      const ns = Array.from(new Set(CHUNKS.flatMap((c) => readNodes(c.id))));
      s.hl = ['front', 'data', ...ns];
      s.metaHl = -1;
      s.front = [
        { text: 'lookup: 3 chunk', tone: 'app' },
        { text: 'CRC ✓ → stream 20 MB', tone: 'ok' },
      ];
      s.pkts = [{ key: 'g', at: 'client', layers: [{ text: '200', tone: 'ok' }, { text: 'video/mp4', tone: 'app' }], caption: '20 MB' }];
      st('Đọc khoẻ: không cần giải mã, không cần bản dư', 'ok');
    },
  );

  /* ================= 7. Hỏng node ================= */
  if (fail) {
    r.step(
      {
        title: `${DEAD} im lặng: mất heartbeat`,
        note: (
          <>
            <p>
              Ổ đĩa của <code>{DEAD}</code> hỏng, node ngừng gửi heartbeat. Metadata service không đánh dấu chết ngay (node có thể chỉ đang khởi
              động lại); sau một khoảng chờ (vd 10 phút) mới coi là mất và bắt đầu sửa chữa. Chờ quá ngắn thì sửa chữa vô ích hàng loạt; chờ quá
              lâu thì kéo dài thời gian dữ liệu thiếu bản dư.
            </p>
            <p>
              {DEAD} đang giữ:{' '}
              {CHUNKS.filter((c) => place[c.id].includes(DEAD))
                .map((c) => (ec ? `${c.id}·${FRAG[place[c.id].indexOf(DEAD)]}` : c.id))
                .join(', ')}
              .
            </p>
          </>
        ),
        code: 'storage:@dead',
        log: log.warn(`${DEAD}: heartbeat trễ > DEAD_AFTER → dead`),
      },
      () => {
        s.phase = 6;
        s.dead = [DEAD];
        s.hl = ['meta', DEAD];
        s.front = [];
        s.pkts = [];
        s.health = { text: ec ? '2 chunk thiếu 1 mảnh' : '2 chunk còn 2 bản', tone: 'danger' };
        st(`${DEAD} chết: dữ liệu chưa mất, nhưng đã bớt một lớp bảo vệ`, 'danger');
      },
    );

    r.step(
      {
        title: ec ? 'Đọc khi thiếu mảnh: degraded read' : 'Đọc khi thiếu bản sao: đổi sang bản khác',
        note: ec ? (
          <>
            <p>
              Có người xem video đúng lúc này. c1 thiếu <code>d1</code>, c2 thiếu <code>d0</code>. Front-end đọc 4 mảnh còn lại bất kỳ (gồm cả
              mảnh chẵn lẻ) rồi <b>giải mã</b> Reed-Solomon để dựng lại dữ liệu. Vẫn đúng, nhưng tốn CPU và chậm hơn (phải chờ đủ 4 node).
            </p>
          </>
        ) : (
          <p>
            Có người xem video đúng lúc này. Bản c2, c3 trên {DEAD} không đọc được; front-end đọc từ bản khác (c2@n4, c3@n3). Người dùng không
            nhận ra gì: đọc với bản sao chỉ là đổi địa chỉ.
          </p>
        ),
        code: ec ? 'storage:@decode' : 'storage:@readany',
        log: ec ? log.warn('degraded read: c1, c2 giải mã từ 4/5 mảnh') : log.ok('đọc c2@n4, c3@n3 thay cho n2'),
      },
      () => {
        s.hl = ['front', 'data'];
        s.front = [{ text: ec ? 'giải mã RS: c1, c2' : 'đổi sang bản sao khác', tone: ec ? 'kernel' : 'ok' }];
        s.pkts = [{ key: 'g2', at: 'client', layers: [{ text: '200', tone: 'ok' }, { text: ec ? 'degraded' : 'bản khác', tone: 'kernel' }], caption: '20 MB' }];
      },
    );

    const repairs = CHUNKS.filter((c) => place[c.id].includes(DEAD)).map((c) => {
      const used = place[c.id];
      const dst = NODE_IDS.find((n) => n !== DEAD && !used.includes(n))!;
      return { c: c.id, mb: c.mb, dst, frag: ec ? FRAG[used.indexOf(DEAD)] : '' };
    });
    const traffic = repairs.reduce((a, x) => a + (ec ? (x.mb / 4) * 4 : x.mb), 0);
    r.step(
      {
        title: ec ? 'Sửa chữa: đọc 4 mảnh, dựng lại mảnh thiếu' : 'Sửa chữa: chép lại bản sao thiếu',
        note: ec ? (
          <>
            <p>
              Metadata liệt kê các chunk có mảnh trên {DEAD}, chọn node chưa giữ mảnh nào của chunk đó, rồi dựng lại:{' '}
              {repairs.map((x) => `${x.c}·${x.frag} → ${x.dst}`).join(', ')}. Mỗi mảnh 2 MB phải <b>đọc 4 mảnh</b> (8 MB) qua mạng: tổng{' '}
              {traffic} MB lưu lượng để khôi phục {repairs.length * 2} MB.
            </p>
            <p>
              Đây là cái giá ẩn của erasure coding: sửa chữa tốn mạng gấp k lần. Các hệ thống lớn dùng biến thể (LRC của Azure) để giảm số mảnh
              phải đọc.
            </p>
          </>
        ) : (
          <>
            <p>
              Metadata liệt kê chunk có bản trên {DEAD} và chép từ một bản còn sống sang node mới:{' '}
              {repairs.map((x) => `${x.c} → ${x.dst}`).join(', ')}. Đọc 1 ghi 1: tổng {traffic} MB lưu lượng. Node mới cùng rack A với node chết,
              nên mỗi chunk vẫn trải đủ 3 rack.
            </p>
            <p>
              Ở quy mô thật, một ổ 20 TB chết thì dữ liệu của nó được chép lại từ <b>hàng trăm</b> node song song, xong trong vài phút thay vì
              cả ngày.
            </p>
          </>
        ),
        code: 'storage:@repair',
        log: log.ok(`repair: ${repairs.map((x) => `${x.c}→${x.dst}`).join(', ')} · ${traffic} MB mạng`),
      },
      () => {
        for (const x of repairs) s.nodes[x.dst].push({ label: ec ? `${x.c}·${x.frag} ↺` : `${x.c} (${x.mb} MB) ↺`, tone: 'ok' });
        s.hl = ['meta', ...repairs.map((x) => x.dst)];
        s.health = { text: 'đủ (đã sửa)', tone: 'ok' };
        s.pkts = repairs.map((x, i) => ({ key: 'rp' + i, at: x.dst, layers: [{ text: ec ? 'rebuild' : 'copy', tone: 'ok' as Tone }, { text: x.c, tone: 'net' as Tone }] }));
        st('Đã khôi phục đủ lớp bảo vệ trước khi node thứ hai kịp hỏng', 'ok');
      },
    );
  } else {
    r.step(
      {
        title: 'Câu hỏi bắt buộc: một node chết thì sao?',
        note: (
          <>
            <p>
              Mỗi ngày ~{E.failDay.toFixed(1)} ổ chết, nên đây không phải câu hỏi phụ. Ba việc: phát hiện (heartbeat), đọc vẫn đúng trong lúc
              thiếu (đọc bản khác / degraded read), và sửa chữa tự động trước khi hỏng thêm.
            </p>
            <p>
              Bật <b>Node hỏng</b> trong Inputs để xem từng bước, và so sánh chi phí sửa chữa giữa 3 bản sao và erasure coding.
            </p>
          </>
        ),
        code: 'storage:@loop,@dead,@repair',
        log: log.app('bật "Node hỏng" để xem sửa chữa'),
      },
      () => {
        s.phase = 6;
        s.hl = ['meta', 'data'];
        s.pkts = [];
        s.front = [];
        st('Bật "Node hỏng" để xem phát hiện, degraded read và sửa chữa', 'app');
      },
    );
  }

  /* ================= 8. Scale ================= */
  r.step(
    {
      title: 'Đi sâu: điểm nghẽn và cách gỡ',
      note: (
        <ul>
          <li>
            <b>Metadata nóng</b>: hàng triệu key cùng tiền tố (<code>logs/2024-12-12/…</code>) dồn vào một shard. Chia shard theo khoảng key và
            tự tách khi nóng (S3 làm vậy), hoặc thêm tiền tố băm.
          </li>
          <li>
            <b>Object nhỏ</b>: 1 tỉ file 4 KB làm metadata phình và lãng phí chunk. Gom nhiều object nhỏ vào một "volume" lớn (như Haystack của
            Facebook).
          </li>
          <li>
            <b>Object nóng</b>: một video viral → CDN phía trước, cache ở front-end.
          </li>
          <li>
            <b>Bit rot</b>: job scrubbing đọc lại định kỳ mọi chunk, so CRC, sửa bản hỏng trước khi bị cần tới.
          </li>
          <li>
            <b>Phân tầng</b>: dữ liệu mới, nóng giữ 3 bản sao; dữ liệu cũ, lạnh chuyển sang erasure coding hoặc tầng lưu trữ rẻ hơn.
          </li>
        </ul>
      ),
      log: log.app('deep dive: hot prefix, small files, CDN, scrubbing, tiering'),
    },
    () => {
      s.phase = 7;
      s.pkts = [];
      s.hl = ['meta', 'data'];
      st('Mỗi điểm nghẽn một cách gỡ cụ thể', 'app');
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Yêu cầu (độ bền, chi phí/GB) → ước lượng ({pb(E.logical)}, ×3 = {pb(E.rawRep)} hay ×1.5 = {pb(E.rawEc)}, ~{E.failDay.toFixed(1)} ổ
            chết/ngày) → API kiểu S3 + presigned + multipart → tách metadata và dữ liệu → chia chunk → {schemeName} → commit metadata nguyên tử
            → đọc → sửa chữa tự động.
          </p>
          <p>
            Bạn đã xem <b>{schemeName}</b>
            {fail ? ` với ${DEAD} chết giữa chừng` : ''}. Đổi Inputs để so sánh dung lượng và chi phí sửa chữa.
          </p>
        </>
      ),
      log: log.ok('thiết kế xong: object storage'),
    },
    () => {
      s.hl = [];
      st(`Đang xem: ${schemeName}${fail ? ' + node hỏng' : ''}. Đổi Inputs để so sánh`, 'ok');
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const G: Record<Exclude<Node, 'data'>, [number, number, number, number]> = {
  client: [15, 58, 115, 90],
  app: [15, 162, 115, 92],
  front: [150, 58, 165, 196],
  meta: [335, 58, 240, 196],
};
const NX = (i: number) => 15 + i * 133;
const NODE_Y = 290;
const NODE_W = 125;
const NODE_H = 168;
const AT: Record<Node | NodeId, [number, number]> = {
  client: [72, 134],
  app: [72, 240],
  front: [232, 238],
  meta: [455, 238],
  data: [480, 280],
  n1: [NX(0) + 62, 440],
  n2: [NX(1) + 62, 440],
  n3: [NX(2) + 62, 440],
  n4: [NX(3) + 62, 440],
  n5: [NX(4) + 62, 440],
  n6: [NX(5) + 62, 440],
  n7: [NX(6) + 62, 440],
};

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
const mono: CSSProperties = { fontFamily: 'var(--mono)', fontSize: 11.5 };

function ReqView({ req }: { req: number }) {
  const ul: CSSProperties = { margin: '4px 0 0', paddingLeft: 18 };
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gap: 10 }}>
        <div style={card('dns')}>
          <b>Đề bài:</b> "Thiết kế dịch vụ lưu file kiểu S3: tải lên/tải về qua HTTP, dung lượng gần như vô hạn, không bao giờ mất dữ liệu, chi
          phí mỗi GB thấp."
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 0.8fr', gap: 10 }}>
          <div style={card('app', req >= 1)}>
            <b>Chức năng</b>
            <ul style={ul}>
              <li>Bucket + key → object (bất biến)</li>
              <li>PUT, GET (có Range), DELETE</li>
              <li>Liệt kê theo tiền tố</li>
              <li>Multipart cho file lớn</li>
              <li>Presigned URL có hạn dùng</li>
            </ul>
          </div>
          <div style={card('kernel', req >= 2)}>
            <b>Phi chức năng</b>
            <ul style={ul}>
              <li>Độ bền ~11 số 9</li>
              <li>Chi phí mỗi GB thấp</li>
              <li>Mở rộng tới hàng trăm PB</li>
              <li>Đọc ngay sau ghi thấy dữ liệu mới</li>
              <li>Độ trễ "đủ tốt" (vài chục ms)</li>
            </ul>
          </div>
          <div style={card('muted', req >= 1)}>
            <b>Ngoài phạm vi</b>
            <ul style={ul}>
              <li>Sửa một phần object</li>
              <li>Hệ thống file POSIX</li>
              <li>Tìm kiếm nội dung file</li>
            </ul>
          </div>
        </div>
        <div style={{ ...card('ok', req >= 2), fontSize: 14 }}>
          <b>Câu hỏi nên hỏi lại:</b> tổng dung lượng và kích thước object điển hình? tỉ lệ đọc/ghi? dữ liệu nóng hay lạnh? cần versioning
          không? chịu được mất cả một zone/datacenter không?
        </div>
      </div>
    </Html>
  );
}

function EstView({ n }: { n: number }) {
  const th: CSSProperties = { textAlign: 'left', padding: '3px 8px', color: 'var(--muted)', fontWeight: 400 };
  const td: CSSProperties = { padding: '4px 8px', borderTop: '1px solid var(--line-2)', verticalAlign: 'top' };
  const hi = n === 3 ? [1, 2] : n === 6 ? [3, 4, 5] : [6];
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ ...card('dns'), padding: '6px 10px' }}>
        <div style={{ marginBottom: 4 }}>
          <b>Giả định:</b> 50 tỉ object · 2 MB trung bình · 500 triệu PUT/ngày, GET gấp 10 · ổ 20 TB, hỏng 1.5%/năm
        </div>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5 }}>
          <thead>
            <tr>
              <th style={{ ...th, width: 110 }}>Đại lượng</th>
              <th style={{ ...th, width: 230 }}>Phép tính</th>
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

function ApiView({ hl }: { hl: 'api' | 'meta' }) {
  const m = (method: string, tone: Tone) => (
    <span style={{ fontFamily: 'var(--mono)', fontSize: 11.5, padding: '0 6px', borderRadius: 5, background: `var(--c-${tone})`, color: 'var(--bg)', marginRight: 6 }}>
      {method}
    </span>
  );
  const line: CSSProperties = { marginTop: 4 };
  const sub: CSSProperties = { ...mono, color: 'var(--muted)', margin: '1px 0 0 10px' };
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gridTemplateColumns: '1.1fr 1fr', gap: 12 }}>
        <div style={card('app', hl === 'api')}>
          <b>API (kiểu S3)</b>
          <div style={line}>
            {m('PUT', 'app')}
            <span style={mono}>/{'{bucket}/{key}'}</span> <span style={{ color: 'var(--muted)' }}>≤ 5 GB</span>
          </div>
          <div style={line}>
            {m('GET', 'ok')}
            <span style={mono}>/{'{bucket}/{key}'}</span> <span style={{ color: 'var(--muted)' }}>Range: bytes=…</span>
          </div>
          <div style={line}>
            {m('GET', 'ok')}
            <span style={mono}>/{'{bucket}'}?prefix=photos/</span>
          </div>
          <div style={{ marginTop: 10 }}>
            <b>Multipart</b>
          </div>
          <div style={sub}>POST ?uploads → uploadId</div>
          <div style={sub}>PUT ?partNumber=N&amp;uploadId=… (song song)</div>
          <div style={sub}>POST ?uploadId=… [ETag…] → ghép</div>
          <div style={{ marginTop: 10 }}>
            <b>Presigned URL</b>
          </div>
          <div style={{ ...sub, color: 'var(--c-dns)' }}>…/photos/cat.mp4?X-Expires=900</div>
          <div style={{ ...sub, color: 'var(--c-dns)' }}>&amp;X-Signature=HMAC(method, bucket/key, exp)</div>
          <div style={{ marginTop: 8, fontSize: 14, color: 'var(--muted)' }}>App ký, client gọi thẳng storage: byte không đi qua app.</div>
        </div>
        <div style={card('kernel', hl === 'meta')}>
          <b>Metadata</b> <span style={{ color: 'var(--muted)' }}>(DB chia shard theo bucket + key)</span>
          <div style={{ ...mono, lineHeight: 1.7, marginTop: 6 }}>
            <div>
              <b>objects</b>(bucket, key, version, size, etag)
            </div>
            <div>
              <b>chunks</b>(object_id, idx, chunk_id, crc32c)
            </div>
            <div>
              <b>placement</b>(chunk_id, node_id, role)
            </div>
            <div>
              <b>nodes</b>(node_id, rack, used, last_heartbeat)
            </div>
          </div>
          <div style={{ marginTop: 10, fontSize: 14 }}>
            object <b>→</b> chunk 8 MB <b>→</b> node. Data node chỉ biết "khối byte theo id"; chỉ metadata biết khối nào thuộc file nào.
          </div>
          <div style={{ marginTop: 8, fontSize: 14, color: 'var(--muted)' }}>role: bản sao 0..2, hoặc mảnh d0..d3 / p0, p1 khi dùng erasure coding.</div>
        </div>
      </div>
    </Html>
  );
}

function SidePanel({ s, ec }: { s: S; ec: boolean }) {
  return (
    <Html x={590} y={52} w={355} h={206}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        <MiniTable
          title="Cách lưu"
          tone="app"
          head={[]}
          rows={[
            ['scheme', ec ? 'RS(4,2)' : '×3 bản'],
            ['chunk', '8 MB'],
            ['file', '20 MB'],
          ]}
        />
        <MiniTable
          title="Đĩa đã dùng"
          tone="kernel"
          head={[]}
          rows={[
            ['dữ liệu', s.raw ? '20 MB' : '0'],
            ['trên đĩa', `${s.raw} MB`],
            ['hệ số', ec ? '×1.5' : '×3'],
          ]}
        />
        <MiniTable
          title="Chịu lỗi"
          tone="dns"
          head={[]}
          rows={[
            ['node chết', '≤ 2'],
            ['sửa 1 MB', ec ? 'đọc 4 MB' : 'đọc 1 MB'],
          ]}
        />
        <MiniTable title="Bản dư" tone={s.health.tone} head={[]} rows={[[s.health.text]]} />
      </div>
    </Html>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const ec = String(inputs.scheme ?? 'replica') === 'ec';
  const on = (n: Node) => s.shown.includes(n);
  const h = (n: Node | NodeId) => s.hl.includes(n);
  const box = (n: Exclude<Node, 'data'>, title: string, sub: string, tone: Tone, children?: ReactNode) => {
    if (!on(n)) return null;
    const [x, y, w, hh] = G[n];
    return (
      <Box key={n} x={x} y={y} w={w} h={hh} title={title} sub={sub} tone={tone} active={h(n)}>
        {children}
      </Box>
    );
  };
  const pills = (arr: Stat[], y0 = 50) => arr.map((pl, i) => <Pill key={i} x={10} y={y0 + i * 26} text={pl.text} tone={pl.tone} />);

  return (
    <Stage label="Thiết kế object storage kiểu S3">
      <PhaseBar phase={s.phase} />
      {s.view === 'req' && <ReqView req={s.req} />}
      {s.view === 'est' && <EstView n={s.est} />}
      {s.view === 'api' && <ApiView hl={s.apiHl} />}
      {s.view === 'arch' && (
        <>
          {on('app') && <Wire from={[72, 148]} to={[72, 162]} tone="app" active={h('client') && h('app')} />}
          {on('front') && <Wire from={[130, 100]} to={[150, 100]} tone="net" active={h('client') && h('front')} />}
          {on('meta') && <Wire from={[315, 130]} to={[335, 130]} tone="dns" active={h('front') && h('meta')} />}
          {on('data') && (
            <>
              <Wire from={[NX(0) + 62, 274]} to={[NX(6) + 62, 274]} tone="net" active={h('data')} />
              <Wire from={[232, 254]} to={[232, 274]} tone="net" active={h('front') && h('data')} />
              <Wire from={[455, 254]} to={[455, 274]} tone="dns" dashed active={h('meta') && h('data')} />
              {NODE_IDS.map((id, i) => (
                <Wire key={id} from={[NX(i) + 62, 274]} to={[NX(i) + 62, NODE_Y]} tone="net" active={h(id)} dashed={s.dead.includes(id)} />
              ))}
            </>
          )}
          {box('client', 'Client', 'trình duyệt / app', 'app', pills(s.client, 46))}
          {box('app', 'App backend', 'của bạn · giữ SECRET', 'app', pills(s.app, 48))}
          {box('front', 'Storage front-end', 'stateless · kiểm chữ ký', 'net', pills(s.front))}
          {box(
            'meta',
            'Metadata service',
            s.metaState ? `photos/cat.mp4 · ${s.metaState}` : 'object → chunk → node',
            'dns',
            <Html x={8} y={46} w={224} h={128}>
              {s.meta.length ? (
                <table style={{ width: '100%', borderCollapse: 'collapse', ...mono, fontSize: 11, whiteSpace: 'nowrap' }}>
                  <tbody>
                    {s.meta.map((rw, i) => (
                      <tr
                        key={i}
                        style={{
                          borderTop: '1px solid color-mix(in srgb, var(--c-dns) 30%, transparent)',
                          background: i === s.metaHl ? 'color-mix(in srgb, var(--c-dns) 22%, transparent)' : undefined,
                          fontWeight: i === 0 ? 700 : 400,
                        }}
                      >
                        <td style={{ padding: '2px 3px' }}>{rw[0]}</td>
                        <td style={{ padding: '2px 3px' }}>{rw[1]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <div style={{ ...mono, color: 'var(--muted)', lineHeight: 1.6 }}>
                  <div>placement · heartbeat</div>
                  <div>sửa chữa · dọn rác</div>
                </div>
              )}
            </Html>,
          )}
          {on('data') &&
            NODE_IDS.map((id, i) => {
              const dead = s.dead.includes(id);
              return (
                <Box
                  key={id}
                  x={NX(i)}
                  y={NODE_Y}
                  w={NODE_W}
                  h={NODE_H}
                  title={id}
                  sub={dead ? '✗ mất heartbeat' : `rack ${RACK[id]}`}
                  tone={dead ? 'danger' : 'hw'}
                  active={h(id)}
                  dashed={dead}
                  dim={dead}
                >
                  <Html x={6} y={46} w={NODE_W - 12} h={NODE_H - 52}>
                    <div style={{ ...mono, fontSize: 11, lineHeight: 1.55 }}>
                      {s.nodes[id].map((f, k) => (
                        <div
                          key={k}
                          style={{
                            whiteSpace: 'nowrap',
                            padding: '0 4px',
                            borderRadius: 4,
                            marginBottom: 2,
                            background: `color-mix(in srgb, var(--c-${dead ? 'danger' : f.tone}) 18%, transparent)`,
                            textDecoration: dead ? 'line-through' : undefined,
                          }}
                        >
                          {f.label}
                        </div>
                      ))}
                    </div>
                  </Html>
                </Box>
              );
            })}
          {s.pkts.map((p) => (
            <Packet key={p.key} x={clampX(AT[p.at][0], p.layers, p.caption)} y={AT[p.at][1]} layers={p.layers} caption={p.caption} />
          ))}
          <SidePanel s={s} ec={ec} />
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
        Object storage (S3, GCS, Azure Blob, MinIO, Ceph) là "ổ cứng vô hạn qua HTTP". Câu hỏi phỏng vấn xoay quanh hai thứ: <b>độ bền</b>{' '}
        (không bao giờ mất byte nào) và <b>chi phí mỗi GB</b>. Chốt trước:
      </p>
      <ul>
        <li>
          <b>Chức năng</b>: bucket/key, PUT/GET/DELETE/LIST, multipart, presigned URL. Object bất biến: sửa là ghi đè cả object (có thể giữ
          version cũ).
        </li>
        <li>
          <b>Phi chức năng</b>: độ bền ~11 số 9, mở rộng tới trăm PB, read-after-write, chi phí thấp; độ trễ chỉ cần vừa phải.
        </li>
        <li>
          <b>Ngoài phạm vi</b>: sửa một phần file, POSIX (rename, lock, append), tìm kiếm nội dung.
        </li>
      </ul>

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

      <h2>3. API và dữ liệu</h2>
      <pre>
        <code>{`PUT/GET/DELETE /{bucket}/{key}        GET /{bucket}?prefix=…
POST ?uploads → uploadId · PUT ?partNumber=N&uploadId=… · POST ?uploadId=… (complete)
presigned: …?X-Expires=900&X-Signature=HMAC(SECRET, method + bucket/key + exp)

objects(bucket, key, version, size, etag)  chunks(object_id, idx, chunk_id, crc32c)
placement(chunk_id, node_id, role)         nodes(node_id, rack, used, last_heartbeat)`}</code>
      </pre>

      <h2>4. Kiến trúc</h2>
      <p>
        Client → (CDN) → <b>front-end</b> stateless (xác thực, chia chunk, điều phối) → <b>metadata service</b> (DB chia shard: object → chunk →
        node, placement, heartbeat, sửa chữa) và <b>data node</b> (lưu khối byte, gửi heartbeat). App backend của bạn chỉ ký presigned URL.
        Ý tưởng cốt lõi giống GFS/HDFS: <b>tách đường điều khiển (metadata) khỏi đường dữ liệu (byte)</b>.
      </p>

      <h2>5. Đi sâu: 3 bản sao hay erasure coding</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>3 bản sao</th>
            <th>RS(4,2) / RS(6,3)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Dung lượng</td>
            <td>×3</td>
            <td>×1.5</td>
          </tr>
          <tr>
            <td>Chịu được</td>
            <td>2 node mất</td>
            <td>2 / 3 node mất</td>
          </tr>
          <tr>
            <td>Đọc bình thường</td>
            <td>1 node</td>
            <td>k node (mã hệ thống, không giải mã)</td>
          </tr>
          <tr>
            <td>Đọc khi thiếu</td>
            <td>Đổi sang bản khác</td>
            <td>Degraded read: đọc k mảnh + giải mã (CPU, chậm hơn)</td>
          </tr>
          <tr>
            <td>Sửa chữa 1 MB</td>
            <td>Đọc 1 MB</td>
            <td>Đọc k MB (LRC giảm bớt)</td>
          </tr>
          <tr>
            <td>Hợp với</td>
            <td>Dữ liệu nóng, object nhỏ, metadata</td>
            <td>Dữ liệu lớn, lạnh: phần lớn dung lượng</td>
          </tr>
        </tbody>
      </table>
      <p>
        Vì sao độ bền cao tới vậy: dữ liệu chỉ mất khi <b>đủ nhiều</b> node cùng nhóm hỏng <b>trước khi</b> sửa chữa xong. Sửa chữa song song từ
        hàng trăm node rút thời gian đó từ hàng giờ xuống vài phút, nên xác suất "hỏng chồng lên nhau" cực nhỏ. Độ bền vì vậy phụ thuộc vào{' '}
        <b>tốc độ sửa chữa</b> không kém số bản sao. Rải bản sao/mảnh qua rack và zone khác nhau để một sự cố chung (nguồn, switch) không giết
        nhiều bản cùng lúc.
      </p>

      <h2>6. Đi sâu: presigned URL và multipart</h2>
      <ul>
        <li>
          <b>Presigned URL</b>: chữ ký HMAC trên method + bucket/key + hạn. Byte đi thẳng client ↔ storage, app không thành nút thắt băng thông.
          Hạn ngắn, ký đúng method (URL GET không dùng để PUT được), không ghi URL vào log. Xem <a href="#/lesson/file-upload">Upload file</a>.
        </li>
        <li>
          <b>Multipart</b>: part song song, lỗi part nào làm lại part đó, complete chỉ nối danh sách chunk (không chép byte). Đặt lifecycle rule
          dọn upload bỏ dở, nếu không chúng âm thầm tốn tiền đĩa.
        </li>
      </ul>

      <h2>7. Đánh đổi và điểm nghẽn</h2>
      <ul>
        <li>
          <b>Nhất quán metadata</b>: commit object là một giao dịch trên metadata; sau đó GET phải thấy (S3 có read-after-write mạnh từ 2020).
        </li>
        <li>
          <b>Hot prefix</b>: chia shard metadata theo khoảng key, tự tách khi nóng.
        </li>
        <li>
          <b>Object nhỏ</b>: gom vào volume lớn (Haystack), nếu không metadata và chunk lãng phí.
        </li>
        <li>
          <b>Bit rot</b>: checksum ở mọi tầng + scrubbing định kỳ.
        </li>
        <li>
          <b>Dọn rác</b>: chunk mồ côi (upload dở, object bị xoá) được job nền xoá sau thời gian chờ.
        </li>
      </ul>

      <h2>Đơn giản hoá trong mô phỏng</h2>
      <ul>
        <li>7 node, 3 rack, RS(4,2) thay cho hàng nghìn node và RS(6,3)/(10,4) thực tế; chunk 8 MB và file 20 MB để dễ nhìn.</li>
        <li>Chỗ đặt mảnh EC không tối ưu theo rack; hệ thống thật đặt mảnh sao cho mất một rack/zone vẫn đọc được.</li>
        <li>Không mô phỏng versioning, mã hoá dữ liệu khi lưu, nhân bản liên vùng.</li>
      </ul>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"S3 có thư mục."</b> Không: <code>photos/cat.mp4</code> chỉ là một key; "thư mục" là cách giao diện nhóm theo tiền tố.
        </li>
        <li>
          <b>"Erasure coding luôn tốt hơn bản sao."</b> Rẻ hơn về đĩa nhưng tốn CPU, đọc khi thiếu chậm hơn, sửa chữa tốn mạng gấp k lần.
        </li>
        <li>
          <b>"Upload qua app server cho dễ kiểm soát."</b> App thành nút thắt băng thông và RAM; dùng presigned URL và kiểm soát bằng chữ ký,
          hạn, kích thước tối đa.
        </li>
        <li>
          <b>"3 bản sao là đủ bền."</b> Chỉ khi chúng ở các miền lỗi khác nhau và sửa chữa đủ nhanh.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Presigned URL với AWS CLI (hết hạn sau 15 phút)
aws s3 presign s3://my-bucket/photos/cat.mp4 --expires-in 900

# Multipart: CLI tự dùng khi file lớn; xem các upload bỏ dở
aws s3api list-multipart-uploads --bucket my-bucket

# MinIO local: chạy 4 ổ với erasure coding, rồi xoá một thư mục ổ để xem nó tự hồi phục
minio server /data{1...4}
mc admin heal -r local/my-bucket`}</code>
      </pre>
      <p>
        Bài liên quan: <a href="#/lesson/replication">Replication</a>, <a href="#/lesson/consistent-hashing">Consistent hashing</a>,{' '}
        <a href="#/lesson/heartbeat">Heartbeat</a>, <a href="#/lesson/cdn">CDN</a>, <a href="#/lesson/file-system">File system</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'file-storage',
  section: 'design',
  level: 'Senior',
  order: 766,
  title: 'System design: lưu trữ file kiểu S3',
  short: 'Object storage',
  summary: 'Chia file thành chunk, lưu nhiều bản sao, metadata service, presigned URL và erasure coding.',
  code: [
    { name: 'estimate', lang: 'go', source: '', variants: EST, caption: 'Ước lượng dung lượng, QPS, ổ hỏng' },
    { name: 'api.txt', lang: 'text', source: API_TXT, caption: 'API kiểu S3 và metadata' },
    { name: 'storage', lang: 'go', source: '', variants: STORE, caption: 'Presign, PUT/GET, sửa chữa' },
  ],
  inputs: [
    {
      key: 'scheme',
      label: 'Cách lưu bền',
      type: 'select',
      options: [
        { value: 'replica', label: '3 bản sao (×3)' },
        { value: 'ec', label: 'Erasure coding RS(4,2) (×1.5)' },
      ],
    },
    { key: 'fail', label: 'Một data node chết', type: 'toggle', hint: 'Xem heartbeat, degraded read và sửa chữa' },
  ],
  defaults: { scheme: 'replica', fail: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Client / app backend / request' },
    { tone: 'net', label: 'Front-end / chunk, mảnh dữ liệu' },
    { tone: 'dns', label: 'Metadata / mảnh chẵn lẻ' },
    { tone: 'hw', label: 'Data node' },
    { tone: 'ok', label: 'Thành công / bản sửa chữa' },
    { tone: 'danger', label: 'Node chết / lỗi' },
  ],
};

export default lesson;
