import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Pill, Stage } from '../viz/primitives';

/* ---------------- Mô hình ----------------
 * 2 TB log (≈ 10 tỉ dòng × 200 B) → 16.384 block 128 MB, cụm 4 worker × 16 core, 8 reducer (2 mỗi worker).
 * Map: mỗi worker đọc + parse ~1 GB/s; spill đầu ra map ~1 GB/s.
 * Shuffle + merge của một reducer: ~250 MB/s; reduce cộng dồn ~20 triệu bản ghi/s (bản ghi 20 B).
 */

type PanelKind = 'sample' | 'single' | 'metrics' | 'spark' | 'broadcast' | 'stream';
type Sq = 'todo' | 'run' | 'done' | 'lost';

interface S {
  phase: number;
  blocks: Sq[][];
  dead: boolean;
  spill: number[];
  wires: boolean;
  recvShown: boolean;
  redState: ('idle' | 'run' | 'done')[];
  redHost: number[];
  t: number;
  stage2: boolean;
  panel: PanelKind;
  sample: 'raw' | 'mapped' | 'combined';
  msg: string;
  msgTone: Tone;
}

const PHASES = ['Chia block', 'Map', 'Combine', 'Shuffle', 'Reduce', 'Ghi kết quả'];
const R = 8;
const HOT = 'p-777';
/** Hậu tố muối 0..9 của khoá nóng rơi vào reducer nào (theo hash): R2 và R5 nhận 2 hậu tố. */
const SALT_PER_RED = [1, 1, 2, 1, 1, 2, 1, 1];
const HOT_RED = 3;

interface Model {
  combiner: boolean;
  skew: boolean;
  salting: boolean;
  failure: boolean;
  mapOut: number;
  mapEnd: number;
  failAt: number;
  recv: number[];
  rt: number[];
  stage2: number;
  total: number;
  net: number;
}

function model(inputs: Record<string, unknown>): Model {
  const combiner = inputs.combiner === true;
  const skew = inputs.skew !== false;
  const salting = String(inputs.fix ?? 'none') === 'salting';
  const failure = inputs.failure === true;
  const mapOut = combiner ? 16 : 200;
  const M = 500 + mapOut / 4;
  const mapEnd = Math.round(failure ? (M * 4) / 3 : M);
  const failAt = Math.round(M * 0.6);
  let recv: number[];
  if (!skew || combiner) recv = Array(R).fill(mapOut / R);
  else if (salting) recv = SALT_PER_RED.map((k) => mapOut * (0.6 / R + 0.04 * k));
  else recv = Array.from({ length: R }, (_, j) => mapOut * (0.6 / R + (j === HOT_RED ? 0.4 : 0)));
  const rt = recv.map((g) => Math.round(g * 6.5));
  const stage2 = salting && skew ? 10 : 0;
  const total = mapEnd + Math.max(...rt) + stage2 + 5;
  return { combiner, skew, salting, failure, mapOut, mapEnd, failAt, recv, rt, stage2, total, net: mapOut * 0.75 };
}

const fmtT = (sec: number) => {
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return m ? `${m} ph ${s} s` : `${s} s`;
};
const fmtGB = (g: number) => `${g >= 10 ? Math.round(g) : g.toLocaleString('vi-VN', { maximumFractionDigits: 1 })} GB`;

/* ---------------- Code ---------------- */

const JOB: CodeFile['variants'] = {
  go: {
    file: 'product_views.go',
    source: `// product_views.go: đếm lượt xem theo sản phẩm, viết theo kiểu MapReduce
const R = 8 // số reducer «partition»

// Map: chạy song song trên từng block 128 MB, mỗi dòng log → (product_id, 1)
func Map(line string, emit func(key string, v int64)) { «map»
	ev, ok := parseAccessLog(line) «map»
	if !ok || ev.Path != "/product" { return } // không phải lượt xem «map»
	key := ev.ProductID
	if hot[key] { // khoá nóng → thêm hậu tố 0..9, cố định theo request_id «salt»
		key = fmt.Sprintf("%s#%d", key, xxhash.Sum64String(ev.RequestID)%10) «salt»
	}
	emit(key, 1) «emit»
}

// Combiner: gộp cục bộ trong map task trước khi ghi ra đĩa (giữ nguyên key)
func Combine(counts map[string]int64, key string, v int64) { counts[key] += v } «combine»

// Partition: cùng key luôn về cùng reducer, ở mọi máy
func Partition(key string) int { return int(xxhash.Sum64String(key) % R) } «partition»

// Reduce: nhận mọi giá trị của một key (đã sort/gom theo key)
func Reduce(key string, values iter.Seq[int64], emit func(string, int64)) { «reduce»
	var sum int64
	for v := range values { sum += v } «reduce»
	emit(strings.SplitN(key, "#", 2)[0], sum) // bỏ hậu tố; bước 2 cộng các phần «unsalt»
}

// Ghi kết quả: file tạm rồi rename → task chạy lại không để lại file dở
func CommitOutput(tmp, final string) error { return os.Rename(tmp, final) } «commit»
`,
  },
  node: {
    file: 'productViews.ts',
    source: `// productViews.ts: đếm lượt xem theo sản phẩm, viết theo kiểu MapReduce
import { xxh64 } from "@node-rs/xxhash";
const R = 8n; // số reducer «partition»

// Map: chạy song song trên từng block 128 MB, mỗi dòng log → (product_id, 1)
export function map(line: string, emit: (key: string, v: number) => void) { «map»
  const ev = parseAccessLog(line); «map»
  if (!ev || ev.path !== "/product") return; // không phải lượt xem «map»
  let key = ev.productId;
  if (HOT.has(key)) // khoá nóng → thêm hậu tố 0..9, cố định theo requestId «salt»
    key = \`\${key}#\${xxh64(ev.requestId) % 10n}\`; «salt»
  emit(key, 1); «emit»
}

// Combiner: gộp cục bộ trong map task trước khi ghi ra đĩa (giữ nguyên key)
export const combine = (counts: Map<string, number>, key: string, v: number) => «combine»
  counts.set(key, (counts.get(key) ?? 0) + v); «combine»

// Partition: cùng key luôn về cùng reducer, ở mọi máy
export const partition = (key: string) => Number(xxh64(key) % R); «partition»

// Reduce: nhận mọi giá trị của một key (đã sort/gom theo key)
export function reduce(key: string, values: Iterable<number>, emit: (k: string, v: number) => void) { «reduce»
  let sum = 0;
  for (const v of values) sum += v; «reduce»
  emit(key.split("#")[0], sum); // bỏ hậu tố; bước 2 cộng các phần «unsalt»
}

// Ghi kết quả: file tạm rồi rename → task chạy lại không để lại file dở
export const commitOutput = (tmp: string, final: string) => fs.promises.rename(tmp, final); «commit»
`,
  },
  java: {
    file: 'ProductViews.java',
    source: `// ProductViews.java: Hadoop MapReduce đếm lượt xem theo sản phẩm
public static class ViewMapper extends Mapper<LongWritable, Text, Text, LongWritable> { «map»
    private static final LongWritable ONE = new LongWritable(1);
    @Override protected void map(LongWritable off, Text line, Context ctx) throws IOException, InterruptedException { «map»
        AccessLog ev = AccessLog.parse(line.toString()); «map»
        if (ev == null || !"/product".equals(ev.path())) return; // không phải lượt xem «map»
        String key = ev.productId();
        if (HOT.contains(key)) // khoá nóng → thêm hậu tố 0..9, cố định theo requestId «salt»
            key = key + "#" + Math.floorMod(ev.requestId().hashCode(), 10); «salt»
        ctx.write(new Text(key), ONE); «emit»
    }
}

public static class SumReducer extends Reducer<Text, LongWritable, Text, LongWritable> { «reduce»
    @Override protected void reduce(Text key, Iterable<LongWritable> vals, Context ctx) throws IOException, InterruptedException { «reduce»
        long sum = 0;
        for (LongWritable v : vals) sum += v.get(); «reduce»
        ctx.write(new Text(key.toString().split("#")[0]), new LongWritable(sum)); // bỏ hậu tố; job 2 cộng các phần «unsalt»
    }
}

// Driver
Job job = Job.getInstance(conf, "product-views-2026-11-29");
job.setMapperClass(ViewMapper.class);
job.setCombinerClass(LongSumReducer.class); // gộp cục bộ, GIỮ nguyên key có hậu tố «combine»
job.setReducerClass(SumReducer.class);
job.setPartitionerClass(HashPartitioner.class); // (hashCode & MAX) % 8 «partition»
job.setNumReduceTasks(8); «partition»
FileOutputFormat.setOutputPath(job, new Path("/warehouse/product_views/dt=2026-11-29")); // ghi _temporary rồi commit «commit»
`,
  },
  csharp: {
    file: 'ProductViews.cs',
    source: `// ProductViews.cs: đếm lượt xem theo sản phẩm, viết theo kiểu MapReduce
const int R = 8; // số reducer «partition»

// Map: chạy song song trên từng block 128 MB, mỗi dòng log → (product_id, 1)
static IEnumerable<(string Key, long V)> Map(string line) «map»
{
    if (AccessLog.TryParse(line) is not { Path: "/product" } ev) yield break; // không phải lượt xem «map»
    var key = ev.ProductId;
    if (Hot.Contains(key)) // khoá nóng → thêm hậu tố 0..9, cố định theo RequestId «salt»
        key = $"{key}#{XxHash64.HashToUInt64(Encoding.UTF8.GetBytes(ev.RequestId)) % 10}"; «salt»
    yield return (key, 1); «emit»
}

// Combiner: gộp cục bộ trong map task trước khi ghi ra đĩa (giữ nguyên key)
static void Combine(Dictionary<string, long> counts, string key, long v) => «combine»
    CollectionsMarshal.GetValueRefOrAddDefault(counts, key, out _) += v; «combine»

// Partition: cùng key luôn về cùng reducer (KHÔNG dùng string.GetHashCode: mỗi process một seed)
static int Partition(string key) => (int)(XxHash64.HashToUInt64(Encoding.UTF8.GetBytes(key)) % R); «partition»

// Reduce: nhận mọi giá trị của một key (đã sort/gom theo key)
static (string, long) Reduce(string key, IEnumerable<long> values) => «reduce»
    (key.Split('#')[0], values.Sum()); // bỏ hậu tố; bước 2 cộng các phần «reduce,unsalt»

// Ghi kết quả: file tạm rồi rename → task chạy lại không để lại file dở
static void CommitOutput(string tmp, string final) => File.Move(tmp, final, overwrite: true); «commit»
`,
  },
  rust: {
    file: 'product_views.rs',
    source: `// product_views.rs: đếm lượt xem theo sản phẩm, viết theo kiểu MapReduce
const R: u64 = 8; // số reducer «partition»

// Map: chạy song song trên từng block 128 MB, mỗi dòng log → (product_id, 1)
fn map(line: &str, emit: &mut impl FnMut(String, u64)) { «map»
    let Some(ev) = parse_access_log(line) else { return }; «map»
    if ev.path != "/product" { return } // không phải lượt xem «map»
    let mut key = ev.product_id.to_string();
    if HOT.contains(key.as_str()) { // khoá nóng → thêm hậu tố 0..9, cố định theo request_id «salt»
        key = format!("{key}#{}", xxh3_64(ev.request_id.as_bytes()) % 10); «salt»
    }
    emit(key, 1); «emit»
}

// Combiner: gộp cục bộ trong map task trước khi ghi ra đĩa (giữ nguyên key)
fn combine(counts: &mut HashMap<String, u64>, key: String, v: u64) { «combine»
    *counts.entry(key).or_default() += v; «combine»
}

// Partition: cùng key luôn về cùng reducer (không dùng RandomState: seed ngẫu nhiên mỗi process)
fn partition(key: &str) -> u64 { xxh3_64(key.as_bytes()) % R } «partition»

// Reduce: nhận mọi giá trị của một key (đã sort/gom theo key)
fn reduce(key: &str, values: impl Iterator<Item = u64>) -> (String, u64) { «reduce»
    let base = key.split('#').next().unwrap(); // bỏ hậu tố; bước 2 cộng các phần «unsalt»
    (base.to_string(), values.sum()) «reduce»
}

// Ghi kết quả: file tạm rồi rename → task chạy lại không để lại file dở
fn commit_output(tmp: &Path, fin: &Path) -> io::Result<()> { fs::rename(tmp, fin) } «commit»
`,
  },
};

const SPARK = `# spark-job.py: cùng việc trên Spark (PySpark)
from pyspark.sql import SparkSession, functions as F

spark = (SparkSession.builder.appName("product-views-2026-11-29")
         .config("spark.sql.adaptive.enabled", "true")            # AQE, mặc định bật từ 3.2
         .config("spark.sql.adaptive.skewJoin.enabled", "true")   # tách partition lệch khi JOIN
         .getOrCreate())

logs = spark.read.json("s3a://logs/access/dt=2026-11-29/")         # ~16.384 task đọc
views = logs.where(F.col("path") == "/product")                     # narrow: không shuffle

salt = F.when(F.col("product_id").isin(HOT), F.pmod(F.xxhash64("request_id"), F.lit(10))).otherwise(0)
counts = (views.withColumn("salt", salt)                            # muối CỐ ĐỊNH, không dùng rand()
          .groupBy("product_id", "salt").count()                    # wide: shuffle #1, tự gộp ở phía map
          .groupBy("product_id").agg(F.sum("count").alias("views")))  # shuffle #2: dữ liệu đã rất nhỏ

names = spark.read.parquet("s3a://warehouse/products/")             # 200k dòng, ~20 MB
result = counts.join(F.broadcast(names), "product_id")              # broadcast join: không shuffle bảng lớn
result.write.mode("overwrite").parquet("s3a://warehouse/product_views/dt=2026-11-29/")
`;

function lineIn(src: string, needle: string, from = 1): number {
  const lines = src.split('\n');
  for (let i = from - 1; i < lines.length; i++) if (lines[i].includes(needle)) return i + 1;
  return 1;
}
const sp = (a: string, b?: string) =>
  b ? `spark-job.py:${lineIn(SPARK, a)}-${lineIn(SPARK, b, lineIn(SPARK, a))}` : `spark-job.py:${lineIn(SPARK, a)}`;

/* ---------------- Kịch bản ---------------- */

const fill = (n: number, st: Sq): Sq[] => Array.from({ length: 16 }, (_, i) => (i < n ? st : 'todo'));

function build(inputs: Record<string, unknown>) {
  const m = model(inputs);
  const { combiner, skew, salting, failure } = m;
  const r = recorder<S>({
    phase: -1,
    blocks: [0, 1, 2, 3].map(() => fill(0, 'todo')),
    dead: false,
    spill: [0, 0, 0, 0],
    wires: false,
    recvShown: false,
    redState: Array(R).fill('idle'),
    redHost: [0, 0, 1, 1, 2, 2, 3, 3],
    t: 0,
    stage2: false,
    panel: 'sample',
    sample: 'raw',
    msg: '',
    msgTone: 'muted',
  });
  const say = (s: S, msg: string, tone: Tone = 'muted') => {
    s.msg = msg;
    s.msgTone = tone;
  };
  const maxRt = Math.max(...m.rt);
  const minRt = Math.min(...m.rt);
  const straggler = skew && !combiner && !salting;
  const perWorkerSpill = m.mapOut / 4;

  r.step(
    {
      title: 'Bài toán: đếm lượt xem theo sản phẩm trên 2 TB log',
      note: (
        <>
          <p>
            Log truy cập của ngày 29/11 nặng <b>2 TB</b>, khoảng <b>10 tỉ dòng</b> × 200 B, nằm trên HDFS/S3. Nhóm kinh doanh cần{' '}
            <b>số lượt xem của từng sản phẩm</b> (khoảng 200 nghìn sản phẩm). Cụm có <b>4 worker</b>, mỗi máy 16 core, ổ NVMe, mạng 10 Gbps.
          </p>
          <p>
            Bảng bên phải là vài dòng log mẫu. Việc của mỗi dòng rất đơn giản: lấy <code>product_id</code>. Cái khó nằm ở khối lượng và ở
            chỗ cùng một sản phẩm xuất hiện rải rác trên mọi máy.
          </p>
        </>
      ),
      code: 'job:@map',
      log: log.app('input: s3a://logs/access/dt=2026-11-29/  2,0 TB, ~10.000.000.000 lines'),
    },
    (s) => say(s, '2 TB log, 4 worker × 16 core. Cần: lượt xem theo từng product_id.', 'app'),
  );

  r.step(
    {
      title: 'Một máy thì sao?',
      note: (
        <>
          <p>
            Một máy đọc + parse khoảng 1 GB/s: 2 TB mất <b>~33 phút</b> chỉ để đọc. Đếm 200 nghìn khoá bằng hash map thì vừa RAM, nên với bài
            đếm đơn giản này, một máy mạnh vẫn làm được, chỉ là chậm gấp 4.
          </p>
          <p>
            Chia nhiều máy thật sự cần khi: dữ liệu không vừa một máy (join hai bảng hàng TB, sort toàn bộ), cần xong trong cửa sổ thời gian
            cố định, hoặc muốn job <b>tự chạy tiếp khi một máy chết</b>. MapReduce (và Spark sau này) cho một khuôn chung: bạn viết hai hàm{' '}
            <code>map</code> và <code>reduce</code>, framework lo chia việc, di chuyển dữ liệu và chịu lỗi.
          </p>
        </>
      ),
      code: 'job:@map,@reduce',
      log: log.os('1 máy: 2 TB / 1 GB/s ≈ 2.000 s ≈ 33 phút chỉ để đọc'),
    },
    (s) => {
      s.panel = 'single';
      say(s, '1 máy: ~33 phút đọc. 4 máy: ~8 phút, nếu chia được việc đều.', 'muted');
    },
  );

  r.step(
    {
      title: 'Chia input thành 16.384 block 128 MB',
      note: (
        <>
          <p>
            File được chia theo block 128 MB: 2 TB / 128 MB = <b>16.384 map task</b>, mỗi worker khoảng 4.096 task, chạy 16 task cùng lúc
            (một mỗi core). Mỗi ô vuông trong hình là 256 task.
          </p>
          <p>
            Scheduler ưu tiên chạy task <b>trên máy đang giữ block đó</b> (data locality) để khỏi kéo 128 MB qua mạng. Một dòng log nằm vắt
            qua ranh giới hai block thì task trước đọc nốt sang block sau, task sau bỏ dòng đầu dở dang.
          </p>
        </>
      ),
      code: 'job:@map',
      log: log.os('InputFormat: 16384 splits × 128 MB, locality: NODE_LOCAL'),
    },
    (s) => {
      s.phase = 0;
      say(s, '16.384 map task chia đều cho 4 worker, chạy ngay trên máy giữ dữ liệu.', 'muted');
    },
  );

  r.step(
    {
      title: 'Map: mỗi dòng log thành (product_id, 1)',
      note: (
        <>
          <p>
            Mỗi map task đọc từng dòng, bỏ dòng không phải lượt xem sản phẩm, rồi phát ra cặp <code>(product_id, 1)</code>. Map không cần biết
            dòng nào khác: các task <b>độc lập</b> hoàn toàn, nên chạy song song bao nhiêu cũng được.
          </p>
          <p className="muted">Cặp phát ra ~20 B sau khi tuần tự hoá. 10 tỉ lượt xem → 10 tỉ cặp.</p>
        </>
      ),
      code: 'job:@map,@emit',
      log: log.app('map task 0001: 670k lines → emit (p-1024,1), (p-777,1), (p-3,1)…'),
    },
    (s) => {
      s.phase = 1;
      s.blocks = s.blocks.map(() => fill(1, 'run'));
      s.panel = 'sample';
      s.sample = 'mapped';
      s.t = 15;
      say(s, 'Map task độc lập: mỗi dòng → (product_id, 1).', 'app');
    },
  );

  r.step(
    {
      title: skew ? `Khoá nóng: ${HOT} chiếm 40% lượt xem` : 'Lượt xem rải đều, không có khoá nóng',
      note: skew ? (
        <>
          <p>
            Hôm 29/11 có flash sale: sản phẩm <code>{HOT}</code> (cùng một đám bot cào giá) chiếm <b>40%</b> tổng lượt xem, tức 4 tỉ cặp có
            cùng một khoá. Mọi cặp cùng khoá phải về <b>cùng một reducer</b> thì mới cộng được tổng. Đây là <b>data skew</b>.
          </p>
          {salting ? (
            <p>
              Cách <b>salting</b>: biết trước <code>{HOT}</code> nóng (từ thống kê hôm qua, hoặc lấy mẫu top-k), map thêm hậu tố 0..9 vào khoá:{' '}
              <code>{HOT}#3</code>. Hậu tố tính từ <code>hash(request_id) % 10</code>, <b>không</b> dùng số ngẫu nhiên: task chạy lại phải
              phát ra đúng các khoá cũ. Khoá nóng thành 10 khoá, rải ra nhiều reducer.
            </p>
          ) : (
            <p>Chưa xử lý gì: cứ xem chuyện gì xảy ra ở bước shuffle.</p>
          )}
        </>
      ) : (
        <>
          <p>
            Ngày thường, sản phẩm xem nhiều nhất chỉ chiếm khoảng 0,5% lượt xem. Hash các khoá ra 8 reducer thì mỗi reducer nhận gần đúng
            1/8 dữ liệu.
          </p>
          {salting && <p>Salting không có gì để làm: danh sách khoá nóng rỗng, khoá giữ nguyên.</p>}
        </>
      ),
      code: salting ? 'job:@salt' : 'job:@emit',
      log: skew ? log.warn(`top key ${HOT}: 4.000.000.000 / 10.000.000.000 (40%)`) : log.os('top key p-1024: 0,5% lượt xem'),
    },
    (s) => {
      s.blocks = s.blocks.map(() => fill(2, 'run'));
      s.t = 40;
      say(s, skew ? (salting ? `${HOT} được tách thành ${HOT}#0 … #9.` : `40% cặp có cùng khoá ${HOT}.`) : 'Không có khoá nào quá nóng.', skew ? 'danger' : 'ok');
    },
  );

  r.step(
    {
      title: combiner ? 'Combiner: gộp cục bộ trước khi ghi ra đĩa' : 'Không có combiner: mỗi lượt xem là một bản ghi',
      note: combiner ? (
        <>
          <p>
            Trong một block 670 nghìn dòng chỉ có khoảng 50 nghìn sản phẩm khác nhau. Combiner cộng dồn ngay trong map task:{' '}
            <code>({HOT}, 1) × 260.000</code> thành <code>({HOT}, 260000)</code>. Đầu ra map giảm từ 200 GB xuống khoảng <b>16 GB</b>.
          </p>
          <p>
            Dùng được vì phép cộng <b>giao hoán và kết hợp</b>: gộp trước một phần không đổi kết quả. Không dùng được cho trung vị, hay
            "danh sách user đã xem". Combiner phải <b>giữ nguyên key</b>; framework có thể chạy nó 0, 1 hay nhiều lần.
          </p>
        </>
      ) : (
        <>
          <p>
            Mỗi lượt xem ra đúng một bản ghi 20 B: 10 tỉ × 20 B = <b>200 GB</b> đầu ra map, phải ghi ra đĩa, gửi qua mạng, sort ở phía
            reducer. Toàn bộ chỉ để cộng các số 1.
          </p>
          <p className="muted">Bật tuỳ chọn Combiner để thấy 200 GB còn ~16 GB.</p>
        </>
      ),
      code: 'job:@combine',
      log: combiner ? log.ok('map task 0001: 670k records → combine → 51k records') : log.warn('map task 0001: 670k records, không combine (13 MB)'),
    },
    (s) => {
      s.phase = 2;
      s.sample = combiner ? 'combined' : 'mapped';
      say(s, combiner ? 'Combiner: đầu ra map 200 GB → ~16 GB.' : 'Không combiner: 200 GB đầu ra map.', combiner ? 'ok' : 'kernel');
    },
  );

  r.step(
    {
      title: 'Partition: hash(key) mod 8, sort rồi spill ra đĩa cục bộ',
      note: (
        <>
          <p>
            Mỗi cặp được gán reducer bằng <code>hash(key) % 8</code>. Hàm băm phải <b>giống nhau trên mọi máy</b>: dùng{' '}
            <code>string.GetHashCode</code> của .NET, <code>hash()</code> của Python hay RandomState của Rust (seed ngẫu nhiên mỗi process) thì
            cùng khoá đi về hai reducer khác nhau và kết quả sai mà không báo lỗi.
          </p>
          <p>
            Map task sort theo (partition, key) trong buffer, đầy thì <b>spill</b> ra đĩa cục bộ, cuối cùng gộp thành một file có 8 đoạn,
            mỗi đoạn cho một reducer. File này nằm trên đĩa <b>của worker</b>, không phải HDFS/S3.
          </p>
        </>
      ),
      code: 'job:@partition',
      log: log.os(`spill: sort by (partition,key), 8 segments/map task, ${fmtGB(perWorkerSpill)}/worker`),
    },
    (s) => {
      s.blocks = s.blocks.map(() => fill(3, 'run'));
      s.spill = [1, 1, 1, 1].map(() => perWorkerSpill * 0.15);
      s.t = 80;
      say(s, 'Mỗi cặp biết mình về reducer nào; đầu ra map nằm trên đĩa cục bộ.', 'kernel');
    },
  );

  const half = Math.round(m.mapEnd / (failure ? 2.2 : 2));
  r.step(
    {
      title: 'Map đi được nửa đường',
      note: (
        <>
          <p>
            Sau khoảng {fmtT(half)}, mỗi worker đã xong một nửa số map task. Tốc độ bị giới hạn bởi đọc + parse (~1 GB/s mỗi máy)
            {combiner ? '' : ' và ghi spill'}. Không task nào phải chờ task khác.
          </p>
        </>
      ),
      code: 'job:@map,@emit',
      log: log.os(`map progress 50% (8192/16384), t=${fmtT(half)}`),
    },
    (s) => {
      s.blocks = s.blocks.map(() => fill(8, 'done').map((q, i) => (i === 8 ? 'run' : q)));
      s.spill = [1, 1, 1, 1].map(() => perWorkerSpill * 0.5);
      s.t = half;
      say(s, 'Map 50%.', 'app');
    },
  );

  if (failure) {
    r.step(
      {
        title: 'W3 chết ở 60% pha map',
        note: (
          <>
            <p>
              Tại {fmtT(m.failAt)}, máy W3 mất điện. Mất hai thứ: các map task đang chạy, và cả <b>đầu ra của các map task đã xong</b>, vì
              chúng nằm trên đĩa cục bộ của W3. Reducer nào cũng cần một đoạn từ mỗi map task, nên những task "đã xong" ấy cũng phải chạy
              lại.
            </p>
            <p className="muted">Hai reducer R4, R5 vốn đặt trên W3 cũng mất chỗ chạy.</p>
          </>
        ),
        code: 'job:@map',
        log: log.warn(`t=${fmtT(m.failAt)}: worker W3 heartbeat lost`),
      },
      (s) => {
        s.dead = true;
        s.blocks = s.blocks.map((b, w) => (w === 2 ? fill(10, 'lost').map((q) => (q === 'todo' ? 'lost' : q)) : fill(9, 'done').map((q, i) => (i === 9 ? 'run' : q))));
        s.spill[2] = 0;
        s.t = m.failAt;
        say(s, 'W3 chết: mất task đang chạy và cả đầu ra map đã xong trên đĩa W3.', 'danger');
      },
    );
    r.step(
      {
        title: 'Phát hiện sau ~2 phút, chạy lại task của W3 trên 3 máy còn lại',
        note: (
          <>
            <p>
              Driver không nhận heartbeat; sau timeout (Spark mặc định <code>spark.network.timeout</code> 120 s) nó đánh dấu W3 chết và xếp
              lại toàn bộ task của W3 cho W1, W2, W4. Không cần checkpoint gì: input vẫn nằm nguyên trên HDFS/S3 (có bản sao), chỉ cần{' '}
              <b>chạy lại map</b>.
            </p>
            <p>
              Để retry và so sánh kết quả dễ kiểm soát, bài dùng task <b>deterministic</b>, muối lấy từ hash của record.
              Framework phải quản lý các task attempt và commit đầu ra, chỉ cho kết quả của attempt thắng được dùng.
              Trên object storage như S3, rename không nguyên tử như file system; cần output committer/định dạng bảng hỗ trợ nơi lưu đó.
            </p>
          </>
        ),
        code: 'job:@salt,@commit',
        log: [log.os('ExecutorLost W3 → resubmit 4096 map tasks (incl. completed)'), log.ok('W1/W2/W4 nhận thêm ~1.365 task mỗi máy')],
      },
      (s) => {
        s.redHost = [0, 0, 1, 1, 0, 3, 3, 3];
        s.t = m.failAt + 120;
        say(s, 'Task của W3 chạy lại trên W1, W2, W4; R4 → W1, R5 → W4.', 'kernel');
      },
    );
  }

  r.step(
    {
      title: `Map xong sau ${fmtT(m.mapEnd)}`,
      note: (
        <>
          <p>
            Toàn bộ 16.384 map task xong lúc <b>{fmtT(m.mapEnd)}</b>
            {failure ? ', chậm hơn khoảng 1/3 vì một phần tư việc phải làm lại trên ít máy hơn' : ''}. Đầu ra map tổng cộng{' '}
            <b>{fmtGB(m.mapOut)}</b> nằm rải trên đĩa các worker.
          </p>
          <p className="muted">Reducer chưa được chạy hàm reduce cho tới khi map cuối cùng xong: thiếu một đoạn là thiếu số liệu.</p>
        </>
      ),
      code: 'job:@partition',
      log: log.ok(`map stage done: 16384 tasks, output ${fmtGB(m.mapOut)}, t=${fmtT(m.mapEnd)}`),
    },
    (s) => {
      s.blocks = s.blocks.map((_, w) => (s.dead && w === 2 ? fill(16, 'lost') : fill(16, 'done')));
      s.spill = [0, 1, 2, 3].map((w) => (s.dead ? (w === 2 ? 0 : m.mapOut / 3) : perWorkerSpill));
      s.t = m.mapEnd;
      s.panel = 'metrics';
      say(s, `Map xong: ${fmtGB(m.mapOut)} đầu ra, t = ${fmtT(m.mapEnd)}.`, 'ok');
    },
  );

  r.step(
    {
      title: `Shuffle: ${fmtGB(m.net)} đi qua mạng`,
      note: (
        <>
          <p>
            Mỗi reducer kéo đoạn của mình từ <b>mọi</b> map task: 16.384 × 8 = 131.072 mảnh nhỏ. 1/4 nằm ngay trên máy của reducer, 3/4 phải
            qua mạng: <b>{fmtGB(m.net)}</b>.
          </p>
          <p>
            Đây là pha đắt nhất: ghi đĩa ở phía map, đọc rải rác hàng trăm nghìn mảnh, tuần tự hoá, truyền mạng, rồi merge-sort ở phía reduce.
            Tối ưu MapReduce/Spark phần lớn là <b>tối ưu shuffle</b>: combiner, ít cột hơn, lọc sớm, broadcast join.
          </p>
        </>
      ),
      code: 'job:@partition,@reduce',
      log: log.net(`shuffle: 131072 blocks, remote ${fmtGB(m.net)}, local ${fmtGB(m.mapOut - m.net)}`),
    },
    (s) => {
      s.phase = 3;
      s.wires = true;
      s.redState = Array(R).fill('run');
      s.t = m.mapEnd + 10;
      say(s, `All-to-all: mỗi reducer kéo dữ liệu từ mọi map task. ${fmtGB(m.net)} qua mạng.`, 'net');
    },
  );

  const maxRecv = Math.max(...m.recv);
  const minRecv = Math.min(...m.recv);
  r.step(
    {
      title: straggler ? `R${HOT_RED} nhận ${fmtGB(maxRecv)}, reducer khác ${fmtGB(minRecv)}` : 'Mỗi reducer nhận bao nhiêu?',
      note: straggler ? (
        <>
          <p>
            Cả 4 tỉ cặp của <code>{HOT}</code> có cùng hash nên đều về <b>R{HOT_RED}</b>: nó nhận 40% + 1/8 phần còn lại ={' '}
            <b>{fmtGB(maxRecv)}</b>, gấp {Math.round(maxRecv / minRecv)} lần các reducer khác. Thêm reducer hay thêm máy không giúp gì: một
            khoá không thể chia cho hai reducer.
          </p>
        </>
      ) : skew && combiner ? (
        <>
          <p>
            Khoá nóng vẫn ở đó, nhưng combiner đã gộp nó thành <b>một bản ghi mỗi map task</b>: 16.384 bản ghi, không đáng kể. Mỗi reducer
            nhận khoảng <b>{fmtGB(maxRecv)}</b>. Với phép cộng, combiner đã xử lý skew từ gốc.
          </p>
          <p className="muted">Skew vẫn đau với phép không gộp trước được: join theo product_id, COUNT DISTINCT user, sort.</p>
        </>
      ) : skew && salting ? (
        <>
          <p>
            10 khoá <code>{HOT}#0..9</code> rải ra 8 reducer (R2 và R5 nhận 2 hậu tố). Reducer nặng nhất nhận <b>{fmtGB(maxRecv)}</b>, nhẹ
            nhất {fmtGB(minRecv)}: lệch ~1,3 lần thay vì 6 lần.
          </p>
        </>
      ) : (
        <>
          <p>
            Không có khoá nóng nên mỗi reducer nhận gần đúng 1/8: <b>{fmtGB(maxRecv)}</b>.
          </p>
        </>
      ),
      code: 'job:@partition',
      log: straggler ? log.warn(`reducer R${HOT_RED}: ${fmtGB(maxRecv)} (others ${fmtGB(minRecv)}) → skew ×${Math.round(maxRecv / minRecv)}`) : log.os(`reducer input: max ${fmtGB(maxRecv)}, min ${fmtGB(minRecv)}`),
    },
    (s) => {
      s.recvShown = true;
      s.t = m.mapEnd + 30;
      say(s, straggler ? `R${HOT_RED} nhận gấp ${Math.round(maxRecv / minRecv)} lần reducer khác.` : `Reducer nhận từ ${fmtGB(minRecv)} tới ${fmtGB(maxRecv)}.`, straggler ? 'danger' : 'ok');
    },
  );

  r.step(
    {
      title: 'Reduce: merge các đoạn đã sort, cộng theo key',
      note: (
        <>
          <p>
            Reducer merge-sort các đoạn nhận được (đã sort sẵn ở phía map), nên mọi giá trị của cùng một key đứng liền nhau. Hàm reduce chỉ
            việc cộng. Reducer tràn RAM thì merge nhiều vòng trên đĩa: càng nhận nhiều dữ liệu càng chậm.
          </p>
        </>
      ),
      code: 'job:@reduce',
      log: log.os('reducer: merge 16384 sorted segments → reduce(key, values)'),
    },
    (s) => {
      s.phase = 4;
      s.t = m.mapEnd + Math.round(minRt / 2);
      say(s, 'Reduce đang chạy trên cả 8 reducer.', 'kernel');
    },
  );

  r.step(
    {
      title: straggler ? `7 reducer xong sau ${fmtT(minRt)}, R${HOT_RED} chạy ${fmtT(maxRt)}` : `Các reducer xong sau ${fmtT(minRt)}–${fmtT(maxRt)}`,
      note: straggler ? (
        <>
          <p>
            Job chỉ xong khi <b>task chậm nhất</b> xong. 7 reducer ngồi chơi trong khi R{HOT_RED} chạy thêm {fmtT(maxRt - minRt)}: một{' '}
            <b>straggler</b>. Spark UI hiện điều này rất rõ: ở tab Stages, max của Shuffle Read Size và Duration gấp nhiều lần median.
          </p>
          <p>
            Speculative execution (chạy thêm một bản của task chậm trên máy khác) không cứu được: bản sao nhận đúng chừng ấy dữ liệu. Nó chỉ
            giúp khi máy chậm, không giúp khi dữ liệu lệch. Cách sửa: bật Combiner, hoặc chọn Salting.
          </p>
        </>
      ) : (
        <>
          <p>
            Reducer nhanh nhất xong sau {fmtT(minRt)}, chậm nhất {fmtT(maxRt)}. Chênh nhau ít nên không ai phải chờ lâu.
          </p>
        </>
      ),
      code: 'job:@reduce',
      log: straggler ? log.warn(`stage 1: 7/8 tasks done, waiting R${HOT_RED} (${fmtT(maxRt)})`) : log.ok(`stage 1: 8/8 reducers done`),
    },
    (s) => {
      s.redState = m.rt.map((t) => (straggler && t === maxRt ? 'run' : 'done'));
      s.t = m.mapEnd + (straggler ? minRt + 30 : maxRt);
      say(s, straggler ? `Cả job chờ một mình R${HOT_RED}.` : 'Các reducer xong gần cùng lúc.', straggler ? 'danger' : 'ok');
    },
  );

  if (straggler) {
    r.step(
      {
        title: `R${HOT_RED} xong: cả job chậm theo một task`,
        note: (
          <p>
            R{HOT_RED} xong lúc {fmtT(m.mapEnd + maxRt)}. Phần lớn thời gian của pha reduce là 1/8 cụm làm việc, 7/8 cụm chờ.
          </p>
        ),
        code: 'job:@reduce',
        log: log.ok(`R${HOT_RED} done after ${fmtT(maxRt)}`),
      },
      (s) => {
        s.redState = Array(R).fill('done');
        s.t = m.mapEnd + maxRt;
        say(s, `R${HOT_RED} xong sau ${fmtT(maxRt)}.`, 'kernel');
      },
    );
  }

  if (salting && skew) {
    r.step(
      {
        title: 'Bước 2: cộng các phần của khoá đã muối',
        note: (
          <>
            <p>
              Reducer bỏ hậu tố và phát ra tối đa 10 tổng con của <code>{HOT}</code>. Một bước gộp nữa (stage thứ hai) cộng chúng lại: chỉ vài
              chục bản ghi, khoảng {m.stage2} s. Đó là cái giá của salting: thêm một lần gộp và phải biết trước khoá nào nóng.
            </p>
          </>
        ),
        code: 'job:@unsalt',
        log: log.ok(`stage 2: ${HOT}#0..9 → ${HOT} = 4.000.000.000`),
      },
      (s) => {
        s.redState = Array(R).fill('done');
        s.stage2 = true;
        s.t = m.mapEnd + maxRt + m.stage2;
        say(s, `Gộp 10 tổng con của ${HOT}: thêm ${m.stage2} s.`, 'ok');
      },
    );
  }

  r.step(
    {
      title: 'Ghi kết quả nguyên tử',
      note: (
        <>
          <p>
            Mỗi reducer ghi vào thư mục tạm <code>_temporary/attempt_…</code>; task xong thì được <b>commit</b> (rename) vào thư mục đích, job
            xong thì có file <code>_SUCCESS</code>. Job đọc tiếp theo chỉ đọc khi thấy <code>_SUCCESS</code>, nên không bao giờ thấy kết quả
            dở. Trên S3, rename không nguyên tử: dùng committer riêng (S3A magic committer) hoặc định dạng bảng như Iceberg/Delta.
          </p>
        </>
      ),
      code: 'job:@commit',
      log: log.ok('output: 200.112 rows, 8 files, _SUCCESS'),
    },
    (s) => {
      s.phase = 5;
      s.redState = Array(R).fill('done');
      s.wires = false;
      s.t = m.total;
      say(s, `Xong: ${fmtT(m.total)}.`, 'ok');
    },
  );

  r.step(
    {
      title: `Tổng: ${fmtT(m.total)}, ${fmtGB(m.net)} qua mạng`,
      note: (
        <>
          <p>
            Map {fmtT(m.mapEnd)}, shuffle + reduce {fmtT(maxRt)}
            {m.stage2 ? `, bước 2 ${m.stage2} s` : ''}. Combiner: <b>{combiner ? 'bật' : 'tắt'}</b>, khoá nóng: <b>{skew ? 'có' : 'không'}</b>,
            salting: <b>{salting ? 'có' : 'không'}</b>
            {failure ? ', có máy chết giữa chừng' : ''}.
          </p>
          <p className="muted">
            Để so: tắt combiner + có khoá nóng + không xử lý → pha reduce dài gấp ~6 lần; bật combiner → shuffle chỉ còn ~12 GB.
          </p>
        </>
      ),
      code: 'job:@reduce,@commit',
      log: log.ok(`job done in ${fmtT(m.total)}`),
    },
    (s) => say(s, `Job xong sau ${fmtT(m.total)}; ${fmtGB(m.net)} qua mạng.`, 'ok'),
  );

  r.step(
    {
      title: 'Trên Spark: stage, narrow và wide dependency',
      note: (
        <>
          <p>
            Spark chia job thành <b>stage</b> tại các chỗ cần shuffle. <code>where</code>, <code>withColumn</code> là <b>narrow</b>: mỗi
            partition đầu ra chỉ phụ thuộc một partition đầu vào, chạy liền trong cùng task. <code>groupBy</code>, <code>join</code> là{' '}
            <b>wide</b>: cần dữ liệu từ mọi partition, nên phải shuffle. <code>groupBy().count()</code> tự gộp ở phía map, tức combiner có sẵn.
          </p>
          <p>
            Bật <b>AQE</b>, Spark đo kích thước partition sau shuffle, gộp partition quá nhỏ và tự tách partition lệch khi JOIN (
            <code>skewJoin</code>). Với groupBy thì vẫn phải tự muối như trong file.
          </p>
        </>
      ),
      code: sp('spark = ', '.groupBy("product_id").agg'),
      log: log.os('Spark UI: stage 0 (16384 tasks) → shuffle → stage 1 (200) → shuffle → stage 2'),
    },
    (s) => {
      s.panel = 'spark';
      say(s, 'Spark: cùng mô hình, mỗi shuffle là ranh giới stage.', 'dns');
    },
  );

  r.step(
    {
      title: 'Broadcast join: khi một bảng nhỏ',
      note: (
        <>
          <p>
            Muốn kèm tên sản phẩm thì join với bảng <code>products</code> (200 nghìn dòng, ~20 MB). Join thường sẽ shuffle <b>cả hai</b> bảng
            theo product_id, và khoá nóng lại dồn vào một task. <b>Broadcast join</b> gửi nguyên bảng nhỏ tới mọi executor, mỗi task tra hash
            map cục bộ: bảng lớn không phải di chuyển, không có skew. Spark tự broadcast bảng dưới{' '}
            <code>spark.sql.autoBroadcastJoinThreshold</code> (mặc định 10 MB). Xem <a href="#/lesson/join-algorithms">thuật toán join</a>.
          </p>
        </>
      ),
      code: sp('names = ', 'result = '),
      log: log.os('BroadcastHashJoin: products 20 MB → 4 executors, không shuffle bảng lớn'),
    },
    (s) => {
      s.panel = 'broadcast';
      say(s, 'Bảng nhỏ đi tới mọi máy, bảng lớn đứng yên.', 'dns');
    },
  );

  r.step(
    {
      title: 'Xử lý lô hay xử lý luồng?',
      note: (
        <>
          <p>
            Job lô chạy trên dữ liệu <b>đã đủ</b> (cả ngày 29/11): đơn giản, dễ chạy lại, kết quả chính xác, nhưng trễ tới hàng giờ. Xử lý
            luồng (Flink, Kafka Streams, Spark Structured Streaming) đếm liên tục theo cửa sổ thời gian: trễ vài giây, nhưng phải lo dữ liệu
            đến muộn, watermark, state và exactly-once.
          </p>
          <p>
            Hệ thống thật thường có cả hai: luồng cho dashboard gần thời gian thực, lô chạy lại mỗi đêm làm số chuẩn để đối soát. Xem{' '}
            <a href="#/lesson/stream-processing">Stream processing</a> và <a href="#/lesson/ad-click-aggregation">đếm click quảng cáo</a>.
          </p>
        </>
      ),
      code: sp('result.write'),
      log: log.app('batch: dt=2026-11-29 xong lúc 02:15 · stream: trễ ~5 s'),
    },
    (s) => {
      s.panel = 'stream';
      say(s, 'Lô: chính xác, dễ chạy lại, trễ giờ. Luồng: trễ giây, phức tạp hơn.', 'app');
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            MapReduce: <b>map</b> độc lập trên từng block → <b>combiner</b> gộp cục bộ → <b>partition</b> theo hash(key) → <b>shuffle</b>{' '}
            (pha đắt nhất) → <b>reduce</b> → ghi nguyên tử. Job nhanh bằng task chậm nhất, nên phân bố dữ liệu giữa các reducer quan trọng
            ngang tổng khối lượng. Máy chết thì chỉ chạy lại task, nhờ task deterministic và input bất biến.
          </p>
          <p>
            Thử đổi Inputs: tắt <b>Combiner</b> + bật <b>Khoá nóng</b> để thấy straggler; giữ nguyên rồi chọn <b>Salting</b>; bật{' '}
            <b>Combiner</b> để thấy skew biến mất với phép cộng; bật <b>Worker chết</b> để xem task chạy lại.
          </p>
        </>
      ),
      code: 'job:@map,@combine,@partition,@reduce',
      log: log.ok(`combiner=${combiner} skew=${skew} salting=${salting} failure=${failure} → ${fmtT(m.total)}`),
    },
    (s) => {
      s.panel = 'metrics';
      say(s, `Kết quả: ${fmtT(m.total)}, ${fmtGB(m.net)} qua mạng.`, 'ok');
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const WX = (i: number) => 20 + i * 157;
const RX = (j: number) => 20 + j * 78;

function Panel({ s, m }: { s: S; m: Model }) {
  const wrap = (tone: Tone, title: string, body: ReactNode) => (
    <div className={`minitable tone-${tone}`} style={{ padding: '6px 10px', height: '100%', fontSize: 13.5, lineHeight: '19px' }}>
      <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 4 }}>{title}</div>
      {body}
    </div>
  );
  const mono = { fontFamily: 'var(--mono)', fontSize: 11 } as const;
  if (s.panel === 'sample') {
    const raw = [
      `GET /product?id=${HOT} 200 rid=a91f`,
      'GET /product?id=p-1024 200 rid=b03c',
      `GET /product?id=${HOT} 200 rid=c7d2`,
      'GET /cart 200 rid=d11e',
    ];
    const mapped = m.salting && m.skew ? [`(${HOT}#7, 1)`, '(p-1024, 1)', `(${HOT}#2, 1)`, '—'] : [`(${HOT}, 1)`, '(p-1024, 1)', `(${HOT}, 1)`, '—'];
    return wrap(
      'app',
      'Log mẫu → đầu ra map',
      <div style={mono}>
        {raw.map((l, i) => (
          <div key={i} style={{ borderTop: '1px dashed var(--line-2)', padding: '2px 0' }}>
            <div>{l}</div>
            {s.sample !== 'raw' && <div style={{ color: 'var(--c-app)' }}>→ {mapped[i]}</div>}
          </div>
        ))}
        {s.sample === 'combined' && (
          <div style={{ marginTop: 6, color: 'var(--c-ok)' }}>combiner: ({HOT}, 260000), (p-1024, 812)…</div>
        )}
      </div>,
    );
  }
  if (s.panel === 'single')
    return wrap(
      'muted',
      'Một máy vs 4 máy',
      <div>
        {[
          ['1 máy', '2 TB / 1 GB/s', '≈ 33 phút'],
          ['4 máy', '500 GB mỗi máy', '≈ 8 phút'],
          ['hash map', '200k khoá', 'vừa RAM'],
        ].map(([a, b, c]) => (
          <div key={a} style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1px dashed var(--line-2)', padding: '3px 0' }}>
            <span>{a}</span>
            <span style={{ color: 'var(--muted)' }}>{b}</span>
            <b>{c}</b>
          </div>
        ))}
      </div>,
    );
  if (s.panel === 'spark')
    return wrap(
      'dns',
      'Spark: stage & dependency',
      <div style={mono}>
        <div>stage 0: read → where → salt</div>
        <div style={{ color: 'var(--muted)' }}>  narrow, 16.384 task</div>
        <div style={{ color: 'var(--c-danger)' }}>══ shuffle #1 (groupBy) ══</div>
        <div>stage 1: count theo (id, salt)</div>
        <div style={{ color: 'var(--c-danger)' }}>══ shuffle #2 (nhỏ) ══</div>
        <div>stage 2: sum theo id → join → write</div>
      </div>,
    );
  if (s.panel === 'broadcast')
    return wrap(
      'dns',
      'Broadcast hash join',
      <div>
        <div>products (20 MB) → gửi tới cả 4 máy</div>
        <div style={{ marginTop: 4 }}>counts (lớn) → đứng yên, mỗi task tra hash map cục bộ</div>
        <div style={{ color: 'var(--muted)', marginTop: 6, fontSize: 12.5 }}>Join thường: shuffle cả hai bảng, khoá nóng dồn một task.</div>
      </div>,
    );
  if (s.panel === 'stream')
    return wrap(
      'app',
      'Lô vs luồng',
      <div>
        {[
          ['Dữ liệu', 'đã đủ', 'đang tới'],
          ['Độ trễ', 'giờ', 'giây'],
          ['Chạy lại', 'dễ', 'khó (state)'],
          ['Đến muộn', 'không lo', 'watermark'],
        ].map(([a, b, c]) => (
          <div key={a} style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1px dashed var(--line-2)', padding: '2px 0' }}>
            <span style={{ width: 80 }}>{a}</span>
            <span>{b}</span>
            <span style={{ color: 'var(--c-dns)' }}>{c}</span>
          </div>
        ))}
      </div>,
    );
  const rows: [string, string][] = [
    ['Input', '2 TB · 16.384 task'],
    ['Đầu ra map', fmtGB(m.mapOut)],
    ['Qua mạng', fmtGB(m.net)],
    ['Reducer max/min', `${fmtGB(Math.max(...m.recv))} / ${fmtGB(Math.min(...m.recv))}`],
    ['Tổng thời gian', fmtT(m.total)],
  ];
  return wrap(
    'net',
    'Số liệu job',
    <div>
      {rows.map(([k, v]) => (
        <div key={k} style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1px dashed var(--line-2)', padding: '2px 0' }}>
          <span>{k}</span>
          <b style={{ fontFamily: 'var(--mono)', fontSize: 12 }}>{v}</b>
        </div>
      ))}
    </div>,
  );
}

function Gantt({ s, m }: { s: S; m: Model }) {
  const x0 = 690;
  const W = 240;
  const y0 = 318;
  const sc = (t: number) => (Math.min(t, m.total) / m.total) * W;
  const lanes = [
    { label: 'Map', start: 0, end: m.mapEnd, tone: 'app' as Tone },
    ...m.rt.map((rt, j) => ({
      label: `R${j}`,
      start: m.mapEnd,
      end: m.mapEnd + rt,
      tone: (rt === Math.max(...m.rt) && Math.max(...m.rt) > Math.min(...m.rt) * 2 ? 'danger' : 'kernel') as Tone,
    })),
  ];
  return (
    <g>
      <Label x={655} y={310} size={12} tone="muted">
        Thời gian (0 → {fmtT(m.total)})
      </Label>
      {lanes.map((l, i) => {
        const y = y0 + i * 13.5;
        const end = Math.min(s.t, l.end);
        const w = end > l.start ? sc(end) - sc(l.start) : 0;
        return (
          <g key={l.label}>
            <text x={655} y={y + 10} fontSize={10} className="mono" style={{ fill: 'var(--muted)' }}>
              {l.label}
            </text>
            <rect x={x0} y={y} width={W} height={11} rx={2} style={{ fill: 'var(--panel-2)' }} />
            <rect x={x0 + sc(l.start)} y={y} width={Math.max(0, w)} height={11} rx={2} className={`tone-${l.tone}`} style={{ fill: 'var(--tone)', opacity: 0.8, transition: 'width var(--dur)' }} />
            {i === 0 && m.failure && s.dead && <rect x={x0 + sc(m.failAt)} y={y - 1} width={3} height={13} className="tone-danger" style={{ fill: 'var(--tone)' }} />}
          </g>
        );
      })}
      <line x1={x0 + sc(s.t)} x2={x0 + sc(s.t)} y1={y0 - 3} y2={y0 + 9 * 13.5} style={{ stroke: 'var(--c-danger)', strokeWidth: 1.5 }} />
    </g>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const m = model(inputs);
  const maxRecv = Math.max(...m.recv);
  const sqTone: Record<Sq, Tone> = { todo: 'muted', run: 'app', done: 'ok', lost: 'danger' };
  return (
    <Stage label="MapReduce: map, shuffle, reduce">
      {PHASES.map((p, i) => (
        <Pill key={p} x={20 + i * 108} y={12} text={p} tone={i === s.phase ? 'app' : i < s.phase ? 'ok' : 'muted'} solid={i === s.phase} />
      ))}
      <Label x={940} y={27} size={13} anchor="end" mono>
        t = {fmtT(s.t)}
      </Label>

      {[0, 1, 2, 3].map((w) => {
        const dead = s.dead && w === 2;
        return (
          <g key={w}>
            <Box x={WX(w)} y={48} w={148} h={162} title={`W${w + 1}${dead ? ' ✕' : ''}`} sub="16 core · 500 GB" tone={dead ? 'danger' : 'app'} dim={dead} />
            {s.phase >= 0 &&
              s.blocks[w].map((q, i) => (
                <rect
                  key={i}
                  x={WX(w) + 8 + (i % 8) * 17}
                  y={48 + 50 + Math.floor(i / 8) * 18}
                  width={14}
                  height={14}
                  rx={3}
                  className={`tone-${sqTone[q]}`}
                  style={{ fill: q === 'todo' ? 'var(--bg)' : 'var(--tone)', stroke: 'var(--tone)', opacity: q === 'todo' ? 0.6 : 0.85, transition: 'all var(--dur)' }}
                />
              ))}
            <rect x={WX(w) + 8} y={48 + 104} width={132} height={10} rx={3} style={{ fill: 'var(--panel-2)', stroke: 'var(--line-2)' }} />
            <rect
              x={WX(w) + 8}
              y={48 + 104}
              width={Math.max(0, 132 * Math.min(1, s.spill[w] / (m.mapOut / 3)))}
              height={10}
              rx={3}
              className="tone-kernel"
              style={{ fill: 'var(--tone)', opacity: 0.8, transition: 'width var(--dur)' }}
            />
            <Label x={WX(w) + 10} y={48 + 136} size={12} tone="muted">
              {dead ? 'mất đầu ra map' : `spill: ${fmtGB(s.spill[w])}`}
            </Label>
          </g>
        );
      })}

      {s.wires &&
        [0, 1, 2, 3].map((w) =>
          m.recv.map((g, j) => {
            const share = g / maxRecv;
            const hot = share > 0.99 && maxRecv > Math.min(...m.recv) * 2;
            return (
              <line
                key={`${w}-${j}`}
                x1={WX(w) + 74}
                y1={212}
                x2={RX(j) + 36}
                y2={290}
                className={`tone-${hot ? 'danger' : 'net'}`}
                style={{ stroke: 'var(--tone)', strokeWidth: 0.8 + 5 * share, opacity: s.dead && w === 2 ? 0.1 : 0.55 }}
              />
            );
          }),
        )}

      {Array.from({ length: R }).map((_, j) => {
        const st = s.redState[j];
        const g = m.recv[j];
        const hot = g === maxRecv && maxRecv > Math.min(...m.recv) * 2;
        const tone: Tone = st === 'done' ? 'ok' : hot && s.recvShown ? 'danger' : st === 'run' ? 'kernel' : 'muted';
        const h = s.recvShown ? Math.max(3, (g / maxRecv) * 44) : 0;
        return (
          <g key={j}>
            <Box x={RX(j)} y={292} w={72} h={100} title={`R${j}`} sub={`@W${s.redHost[j] + 1}`} tone={tone} active={st === 'run'} />
            <rect x={RX(j) + 10} y={292 + 92 - h} width={52} height={h} rx={3} className={`tone-${tone}`} style={{ fill: 'var(--tone)', opacity: 0.75, transition: 'all var(--dur)' }} />
            {s.recvShown && (
              <text x={RX(j) + 36} y={410} textAnchor="middle" fontSize={11} className="mono" style={{ fill: hot ? 'var(--c-danger)' : 'var(--muted)' }}>
                {fmtGB(g)}
              </text>
            )}
          </g>
        );
      })}
      {s.stage2 && <Pill x={20} y={420} text={`bước 2: ${HOT}#0..9 → ${HOT}`} tone="ok" solid />}

      <Html x={650} y={48} w={290} h={250}>
        <Panel s={s} m={m} />
      </Html>
      <Gantt s={s} m={m} />

      <Html x={20} y={448} w={920} h={84}>
        <div className={`minitable tone-${s.msgTone}`} style={{ padding: '8px 14px', height: '100%', fontSize: 16, lineHeight: '22px', display: 'flex', alignItems: 'center' }}>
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
      <h2>Vì sao cần xử lý lô phân tán?</h2>
      <p>
        Khi dữ liệu lên tới hàng TB, một máy mất hàng chục phút chỉ để đọc, và nhiều phép (join hai bảng lớn, sort toàn bộ, đếm distinct) cần
        nhiều RAM/đĩa hơn một máy có. MapReduce đưa ra một khuôn: bạn viết <code>map</code> và <code>reduce</code>, framework lo chia việc
        cho hàng trăm máy, di chuyển dữ liệu giữa chúng, và chạy lại phần hỏng khi máy chết. Spark, Flink batch, BigQuery hay Trino đều dựa
        trên cùng các pha này.
      </p>

      <h2>Cách hoạt động</h2>
      <ol>
        <li>
          <b>Split</b>: chia input thành block (128 MB), mỗi block một map task, ưu tiên chạy trên máy giữ block.
        </li>
        <li>
          <b>Map</b>: biến mỗi bản ghi thành cặp (key, value). Các task độc lập.
        </li>
        <li>
          <b>Combine</b> (tuỳ chọn): gộp cục bộ các cặp cùng key trong một map task. Chỉ dùng cho phép giao hoán, kết hợp (sum, count, min,
          max).
        </li>
        <li>
          <b>Partition + sort + spill</b>: <code>hash(key) % R</code> chọn reducer; sort; ghi ra đĩa cục bộ.
        </li>
        <li>
          <b>Shuffle</b>: mỗi reducer kéo đoạn của mình từ mọi map task. Pha đắt nhất: đĩa, mạng, tuần tự hoá, M × R mảnh nhỏ.
        </li>
        <li>
          <b>Reduce</b>: merge-sort, gọi reduce cho từng key, ghi kết quả vào thư mục tạm rồi commit nguyên tử.
        </li>
      </ol>

      <h2>Data skew và cách xử lý</h2>
      <table>
        <thead>
          <tr>
            <th>Cách</th>
            <th>Khi nào dùng</th>
            <th>Cái giá</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Combiner / partial aggregation</td>
            <td>sum, count, min, max: gộp trước được</td>
            <td>gần như không có; Spark tự làm với groupBy().agg</td>
          </tr>
          <tr>
            <td>Salting</td>
            <td>biết khoá nóng; phép gộp hai bước được</td>
            <td>thêm một stage, phải phát hiện khoá nóng; muối phải deterministic</td>
          </tr>
          <tr>
            <td>Broadcast join</td>
            <td>một bên join nhỏ (vài chục MB)</td>
            <td>bảng nhỏ nhân bản tới mọi executor; quá lớn thì OOM</td>
          </tr>
          <tr>
            <td>AQE skew join (Spark 3+)</td>
            <td>join có partition lệch</td>
            <td>chỉ cho join; ngưỡng mặc định có thể không bắt được skew vừa</td>
          </tr>
          <tr>
            <td>Tách riêng khoá nóng</td>
            <td>vài khoá cực nóng đã biết</td>
            <td>hai đường xử lý, gộp kết quả cuối</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp & hiểu nhầm</h2>
      <ul>
        <li>
          <b>“Thêm máy là nhanh hơn.”</b> Một khoá không chia được cho hai reducer. Skew không biến mất khi thêm máy; chỉ có máy rảnh nhiều hơn.
        </li>
        <li>
          <b>Muối ngẫu nhiên không được kiểm soát.</b> Chỉ đổi bucket muối chưa tự làm sai tổng SUM nếu mỗi record được xử lý một lần và bước
          cuối bỏ muối. Rủi ro là đầu ra shuffle thay đổi giữa các attempt hoặc side effect không idempotent. Dùng hash ổn định của record
          để dễ replay; framework vẫn phải xử lý retry/commit đúng.
        </li>
        <li>
          <b>Hàm băm có seed ngẫu nhiên theo process</b> (<code>string.GetHashCode</code> của .NET, <code>hash()</code> của Python, RandomState
          của Rust): cùng khoá đi về reducer khác nhau trên máy khác nhau, kết quả sai im lặng.
        </li>
        <li>
          <b>Combiner đổi key.</b> Ví dụ dùng chính reducer “bỏ hậu tố” làm combiner: khoá nóng mất muối trước khi partition, skew quay lại.
          Combiner phải giữ nguyên key và có thể chạy 0..n lần.
        </li>
        <li>
          <b>Trông vào speculative execution để trị skew.</b> Bản sao của task lệch nhận đúng chừng ấy dữ liệu; speculation chỉ giúp khi máy
          chậm.
        </li>
        <li>
          <b>Side effect trong task</b> (gọi API, ghi DB): task có thể chạy nhiều lần, side effect cũng lặp lại.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <ul>
        <li>
          Spark UI, tab Stages: so max và median của <i>Duration</i>, <i>Shuffle Read Size</i>; một task gấp 10 lần median là skew. Tab SQL
          xem Exchange (shuffle) và BroadcastHashJoin.
        </li>
        <li>
          Tìm khoá nóng trước khi chạy: <code>SELECT product_id, count(*) FROM logs GROUP BY 1 ORDER BY 2 DESC LIMIT 20</code> trên một mẫu,
          hoặc dùng HyperLogLog/top-k (bài <a href="#/lesson/bloom-hll">Bloom & HLL</a>).
        </li>
        <li>
          Cấu hình đáng biết: <code>spark.sql.shuffle.partitions</code> (mặc định 200), <code>spark.sql.adaptive.enabled</code>,{' '}
          <code>spark.sql.autoBroadcastJoinThreshold</code>, <code>spark.speculation</code>.
        </li>
        <li>
          Bài liên quan: <a href="#/lesson/join-algorithms">Thuật toán join</a>, <a href="#/lesson/hash-table">Hash table</a>,{' '}
          <a href="#/lesson/consistent-hashing">Consistent hashing</a>, <a href="#/lesson/olap-columnar">Column store</a>,{' '}
          <a href="#/lesson/stream-processing">Stream processing</a>, <a href="#/lesson/ad-click-aggregation">Đếm click quảng cáo</a>.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'batch-mapreduce',
  section: 'bigdata',
  order: 772,
  level: 'Middle',
  title: 'Xử lý lô: MapReduce, shuffle & data skew',
  short: 'MapReduce',
  summary:
    'Đếm sự kiện trên 2 TB log bằng nhiều máy: map, shuffle theo khoá, reduce; vì sao một khoá quá nóng làm cả job chờ một máy, và cách xử lý skew.',
  code: [
    { name: 'job', lang: 'go', source: '', variants: JOB, caption: 'Hàm map / combine / partition / reduce của job đếm lượt xem' },
    { name: 'spark-job.py', lang: 'text', source: SPARK, caption: 'Cùng job trên Spark (PySpark): stage, salting, broadcast join' },
  ],
  inputs: [
    { key: 'combiner', label: 'Combiner (gộp cục bộ)', type: 'toggle' },
    { key: 'skew', label: 'Có khoá nóng (40% lượt xem)', type: 'toggle' },
    {
      key: 'fix',
      label: 'Xử lý skew',
      type: 'select',
      options: [
        { value: 'none', label: 'Không xử lý' },
        { value: 'salting', label: 'Salting: thêm hậu tố 0..9' },
      ],
    },
    { key: 'failure', label: 'Worker W3 chết giữa pha map', type: 'toggle' },
  ],
  defaults: { combiner: false, skew: true, fix: 'none', failure: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Map task đang chạy' },
    { tone: 'ok', label: 'Đã xong' },
    { tone: 'kernel', label: 'Spill / reducer đang chạy' },
    { tone: 'net', label: 'Shuffle qua mạng' },
    { tone: 'danger', label: 'Khoá nóng / máy chết' },
    { tone: 'dns', label: 'Spark' },
  ],
};

export default lesson;
